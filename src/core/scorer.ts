import { createHash } from 'node:crypto';
import { buildQueryTerms, estimateTokens, morphMatchScore, splitWords } from './tokenizer.ts';
import { rankLines } from './line-model.ts';
import { expandSemanticTerms } from './semantic-lite.ts';
import { DIAG_START, EXIT_OR_TRUNCATION_RE, stripLinePrefix, templateOf } from './fold.ts';
import { LruCache, Semaphore } from './limits.ts';

export interface LexicalScoreOutput {
  /** One score row per question (length === questions.length, each length === items.length) */
  scores: number[][];
  /** Aggregated single score per item (max across questions) */
  itemScores: number[];
  /** Estimated input tokens */
  tokens: number;
}

const DEF_LINE_RE =
  /^(?:export\s+|default\s+|async\s+|public\s+|private\s+|protected\s+|static\s+|abstract\s+)*(?:function|class|interface|type|enum|struct|impl|trait|fn|def|func)\b/;

/**
 * Portable hybrid lexical + structural scorer (BM25 + coverage + structural prior).
 * Mirrors the scoring contract of POST /v1/score (and OMP alias POST /v1/spotlight) without requiring neural weights.
 */
export function scoreLinesLexical(
  items: string[],
  questions: string[],
  source?: string,
  options?: { expandSynonyms?: boolean },
): LexicalScoreOutput {
  const n = items.length;
  const effectiveQuestions = questions.length ? questions : [''];
  const tokens = estimateTokens(items.join('\n')) + estimateTokens(effectiveQuestions.join(' '));
  if (n === 0) {
    return {
      scores: effectiveQuestions.map(() => []),
      itemScores: [],
      tokens,
    };
  }

  const cleanLines = items.map(line => stripLinePrefix(line.replace(/\r$/, '')));
  const tokenized = cleanLines.map(splitWords);
  const templateCounts = new Map<string, number>();
  const templates = cleanLines.map(line => {
    const t = templateOf(line);
    if (t) templateCounts.set(t, (templateCounts.get(t) ?? 0) + 1);
    return t;
  });

  const df = new Map<string, number>();
  let totalTerms = 0;
  for (const row of tokenized) {
    totalTerms += row.length;
    const seen = new Set<string>();
    for (const tok of row) {
      if (seen.has(tok)) continue;
      seen.add(tok);
      df.set(tok, (df.get(tok) ?? 0) + 1);
    }
  }
  const avgLen = totalTerms / Math.max(1, n);
  const sourceTerms = source ? buildQueryTerms(source) : new Map<string, number>();

  const rows: number[][] = [];
  for (const question of effectiveQuestions) {
    const qTerms = buildQueryTerms(question);
    const mergedTerms = new Map<string, number>(qTerms);
    if (options?.expandSynonyms !== false && qTerms.size > 0) {
      const synonyms = expandSemanticTerms(question, new Set(qTerms.keys()), { weight: 0.38 });
      for (const [term, w] of synonyms) {
        if (!mergedTerms.has(term)) mergedTerms.set(term, w);
      }
    }
    for (const [term, w] of sourceTerms) {
      if (!mergedTerms.has(term)) mergedTerms.set(term, w * 0.25);
    }
    const rowScores: number[] = new Array(n);
    const lowerQ = question.toLowerCase();

    for (let i = 0; i < n; i++) {
      const toks = tokenized[i];
      const line = cleanLines[i];
      const lowerLine = line.toLowerCase();

      let bm25 = 0;
      let matched = 0;
      if (mergedTerms.size) {
        const tf = new Map<string, number>();
        for (const tok of toks) {
          if (mergedTerms.has(tok)) {
            tf.set(tok, (tf.get(tok) ?? 0) + 1);
            continue;
          }
          if (tok.length >= 4) {
            for (const qTerm of mergedTerms.keys()) {
              const sim = morphMatchScore(qTerm, tok);
              if (sim >= 0.65) {
                tf.set(qTerm, (tf.get(qTerm) ?? 0) + sim);
              }
            }
          }
        }
        for (const [term, qw] of mergedTerms) {
          const freq = tf.get(term) ?? 0;
          if (!freq) continue;
          matched++;
          const docFreq = df.get(term) ?? 0;
          const idf = Math.log(1 + (n - docFreq + 0.5) / (docFreq + 0.5));
          bm25 += (qw * idf * (freq * 2.2)) / (freq + 1.2 * (0.25 + (0.75 * toks.length) / (avgLen || 1)));
        }
      }
      const coverage = qTerms.size ? matched / qTerms.size : 0;
      let structural = 0;
      if (DIAG_START.test(line) || EXIT_OR_TRUNCATION_RE.test(line)) structural += 1.6;
      if (DEF_LINE_RE.test(line) && matched > 0) structural += 0.9;
      if (lowerQ.length >= 4 && lowerLine.includes(lowerQ.slice(0, 48))) structural += 1.2;
      const pos = i / Math.max(1, n - 1);
      structural += 0.25 * (Math.exp(-10 * pos) + Math.exp(-10 * (1 - pos)));

      const tCount = templates[i] ? (templateCounts.get(templates[i]) ?? 1) : 1;
      const repeatPenalty = tCount >= 3 ? Math.log2(tCount) * (matched ? 0.15 : 0.6) : 0;

      rowScores[i] = Number(Math.max(0, bm25 + coverage * 1.5 + structural - repeatPenalty).toFixed(6));
    }
    rows.push(rowScores);
  }

  const itemScores: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    let best = 0;
    for (let q = 0; q < rows.length; q++) {
      if (rows[q][i] > best) best = rows[q][i];
    }
    itemScores[i] = best;
  }

  return { scores: rows, itemScores, tokens };
}

/** The model was trained on single lines; multi-line passages stay with BM25. */
function scoreLocally(items: string[], questions: string[], source?: string): LexicalScoreOutput {
  if (items.some((item) => item.includes('\n'))) return scoreLinesLexical(items, questions, source);
  const scores = (questions.length ? questions : ['']).map((question) => rankLines(items, question));
  return {
    scores,
    itemScores: items.map((_, i) => Math.max(...scores.map((row) => row[i]))),
    tokens: estimateTokens(items.join('\n')),
  };
}

/**
 * Shortlist top lexical candidates plus boundary/diagnostic anchors so optional
 * neural ranking never wastes CPU scoring thousands of noise lines.
 */
export function shortlistForNeural(
  items: string[],
  lexicalScores: number[],
  maxCandidates = 128,
): number[] {
  const n = items.length;
  if (n <= maxCandidates) {
    return Array.from({ length: n }, (_, i) => i);
  }
  const chosen = new Set<number>();
  // Reserve boundary anchors.
  for (let i = 0; i < Math.min(4, n); i++) chosen.add(i);
  for (let i = Math.max(0, n - 4); i < n; i++) chosen.add(i);
  // Reserve diagnostic anchors.
  for (let i = 0; i < n && chosen.size < Math.floor(maxCandidates * 0.4); i++) {
    if (DIAG_START.test(items[i]) || EXIT_OR_TRUNCATION_RE.test(items[i])) chosen.add(i);
  }
  // Fill remaining slots with highest lexical scores.
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => (lexicalScores[b] ?? 0) - (lexicalScores[a] ?? 0) || a - b,
  );
  for (const idx of order) {
    if (chosen.size >= maxCandidates) break;
    chosen.add(idx);
  }
  return [...chosen].sort((a, b) => a - b);
}

export interface HybridScorerOptions {
  mode?: 'lexical' | 'hybrid';
  maxNeuralConcurrency?: number;
  neuralTimeoutMs?: number;
  cacheEntries?: number;
  neuralThresholdLines?: number;
  /** Most lines sent to the neural scorer; longer inputs are shortlisted lexically first. */
  neuralMaxLines?: number;
  neuralFn?: (items: string[], questions: string[], source?: string) => Promise<number[][] | undefined>;
}

export interface ScoreResult {
  scores: number[][];
  itemScores: number[];
  tokens: number;
  backend: 'lexical' | 'hybrid';
  cached: boolean;
  fallback: boolean;
  fallbackReason?: string;
}

export class HybridScorer {
  readonly mode: 'lexical' | 'hybrid';
  private readonly semaphore: Semaphore;
  private readonly timeoutMs: number;
  private readonly thresholdLines: number;
  private readonly maxLines: number;
  private readonly cache: LruCache<string, Omit<ScoreResult, 'cached'>>;
  private readonly neuralFn?: (items: string[], questions: string[], source?: string) => Promise<number[][] | undefined>;

  constructor(options: HybridScorerOptions = {}) {
    this.mode = options.mode ?? 'lexical';
    this.semaphore = new Semaphore(options.maxNeuralConcurrency ?? 1, 8);
    this.timeoutMs = options.neuralTimeoutMs ?? 1500;
    this.thresholdLines = options.neuralThresholdLines ?? 40;
    this.maxLines = options.neuralMaxLines ?? 128;
    this.cache = new LruCache(options.cacheEntries ?? 128);
    this.neuralFn = options.neuralFn;
  }

  get cacheSize(): number {
    return this.cache.size;
  }

  clearCache(): void {
    this.cache.clear();
  }

  async score(items: string[], questions: string[], source?: string): Promise<ScoreResult> {
    const key = createHash('sha256')
      .update(this.mode + '\0' + (source ?? '') + '\0' + questions.join('\u001f') + '\0' + items.join('\n'))
      .digest('hex');

    const cached = this.cache.get(key);
    if (cached) {
      return { ...cached, cached: true };
    }

    const lex = scoreLocally(items, questions, source);
    let result: Omit<ScoreResult, 'cached'> = {
      ...lex,
      backend: 'lexical',
      fallback: false,
    };

    if (this.mode === 'hybrid' && this.neuralFn && items.length >= this.thresholdLines) {
      const shortlist = shortlistForNeural(items, lex.itemScores, this.maxLines);
      const shortlistedItems = shortlist.map(idx => items[idx]);
      try {
        const neuralRows = await this.semaphore.run(
          () => this.neuralFn!(shortlistedItems, questions, source),
          this.timeoutMs,
        );
        if (
          Array.isArray(neuralRows) &&
          neuralRows.length === Math.max(1, questions.length) &&
          neuralRows.every(r => Array.isArray(r) && r.length === shortlistedItems.length && r.every(Number.isFinite))
        ) {
          const blended: number[][] = lex.scores.map((lexRow, q) => {
            const out = lexRow.slice();
            const nRow = neuralRows[q];
            let min = Infinity;
            let max = -Infinity;
            for (const v of nRow) {
              if (v < min) min = v;
              if (v > max) max = v;
            }
            const spread = max - min;
            if (spread > 1e-9) {
              const lexMax = Math.max(1e-6, ...lexRow);
              for (let k = 0; k < shortlist.length; k++) {
                const origIdx = shortlist[k];
                const normNeural = (nRow[k] - min) / spread;
                out[origIdx] = Number((0.45 * (lexRow[origIdx] / lexMax) + 0.55 * normNeural).toFixed(6));
              }
            }
            return out;
          });
          const itemScores = items.map((_, i) => Math.max(...blended.map(r => r[i])));
          result = {
            scores: blended,
            itemScores,
            tokens: lex.tokens,
            backend: 'hybrid',
            fallback: false,
          };
        } else {
          result.fallback = true;
          result.fallbackReason = 'invalid_neural_response';
        }
      } catch (err) {
        result.fallback = true;
        result.fallbackReason = err instanceof Error ? err.message : 'neural_error';
      }
    }

    // A fallback is a transient outage: caching it would pin this input to lexical ranking.
    if (!result.fallback) this.cache.set(key, result);
    return { ...result, cached: false };
  }
}
