import { morphMatchScore, splitWords } from './tokenizer.ts';

/**
 * Compact 11-domain clean-room engineering seed lexicon supporting EN↔EN
 * paraphrases and Mongolian Cyrillic↔EN (+ key CJK) cross-lingual recall.
 * Deterministic and zero-weight; pair with an optional local neural reranker
 * (`EVKH_SCORER_URL` / `scripts/rerank_worker.py`) for open-vocabulary recall.
 */
export const CONCEPT_CLUSTERS: ReadonlyArray<readonly string[]> = [
  [
    'алдаа', 'сүйрэл', 'гацалт', 'гацах',
    'crash', 'panic', 'exception', 'failure', 'fatal', 'error', 'abort', 'segfault',
    '错误', '报错',
  ],
  [
    'санах', 'ой', 'хэтэрсэн',
    'memory', 'heap', 'rss', 'oom', 'oomkilled', 'allocation', 'leak',
    '内存',
  ],
  [
    'баталгаажуулалт', 'нэвтрэлт', 'эрх', 'нууц',
    'auth', 'authentication', 'authorization', 'jwt', 'oauth', 'token', 'signature',
    'verify', 'unauthorized', 'forbidden', '401', '403',
    '认证',
  ],
  [
    'төлбөр', 'нэхэмжлэх', 'гүйлгээ',
    'payment', 'billing', 'invoice', 'checkout', 'charge', 'refund', 'proration',
    'ledger', 'webhook',
    '支付',
  ],
  [
    'өгөгдөл', 'сан', 'хүснэгт',
    'database', 'postgres', 'psql', 'mysql', 'sqlite', 'sql', 'deadlock',
    'migration', 'schema', 'transaction', 'pool',
    '数据库',
  ],
  [
    'холболт', 'сүлжээ', 'хугацаа',
    'connection', 'socket', 'timeout', 'timed', 'econnrefused', 'econnreset',
    'retry', 'backoff', 'upstream', '502', '503', '504',
    '超时',
  ],
  [
    'гүйцэтгэл', 'хурд', 'удаан', 'ачаалал',
    'performance', 'perf', 'latency', 'slow', 'cpu', 'bottleneck', 'throughput', 'p95', 'p99',
  ],
  [
    'байршуулалт', 'контейнер', 'сервер',
    'deploy', 'deployment', 'docker', 'kubernetes', 'k8s', 'pod', 'container',
    'terraform', 'rollback', 'pipeline',
  ],
  [
    'тест', 'шалгалт', 'угсралт',
    'test', 'spec', 'assertion', 'compile', 'build', 'lint', 'typecheck', 'bundle',
  ],
  [
    'кэш', 'хадгалалт',
    'cache', 'redis', 'ttl', 'evict', 'lru', 'snapshot', 'blob', 'disk',
  ],
  [
    'хязгаар', 'квот',
    'ratelimit', 'throttle', 'throttling', 'quota', '429', 'exceeded',
  ],
];

export interface SemanticExpandOptions {
  maxTerms?: number;
  weight?: number;
}

const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

// Pre-split cluster members so compound tokens (like "oomkilled" or "ratelimit") match cleanly.
const PRECOMPUTED_CLUSTERS: ReadonlyArray<{
  members: readonly string[];
  exactSet: Set<string>;
}> = CONCEPT_CLUSTERS.map(members => {
  const normalized = members.map(m => m.toLowerCase());
  return { members: normalized, exactSet: new Set(normalized) };
});

function tokenMatchesMember(token: string, member: string): boolean {
  if (token === member) return true;
  if (CJK_CHAR_RE.test(token) || CJK_CHAR_RE.test(member)) {
    return member.length >= 2 && token === member;
  }
  if (token.length >= 4 && member.length >= 4) {
    return morphMatchScore(token, member) >= 0.72;
  }
  return false;
}

/**
 * Expand a query into related concept terms not already present in baseTerms.
 * Unknown/random tokens return an empty map so no_signal bypasses stay exact.
 */
export function expandSemanticTerms(
  query: string,
  baseTerms?: Set<string>,
  options: SemanticExpandOptions = {},
): Map<string, number> {
  const expanded = new Map<string, number>();
  if (!query || !query.trim()) return expanded;

  const maxTerms = Math.max(0, options.maxTerms ?? 16);
  const weight = options.weight ?? 0.38;
  if (maxTerms === 0) return expanded;

  const tokens = splitWords(query);
  if (tokens.length === 0) return expanded;

  const existing = baseTerms ?? new Set(tokens);
  const matchedClusterIndices: number[] = [];

  for (let c = 0; c < PRECOMPUTED_CLUSTERS.length; c++) {
    const cluster = PRECOMPUTED_CLUSTERS[c];
    let matched = false;
    for (const tok of tokens) {
      if (tok.length < 2 && !CJK_CHAR_RE.test(tok)) continue;
      if (cluster.exactSet.has(tok)) {
        matched = true;
        break;
      }
      if (tok.length >= 4) {
        for (const member of cluster.members) {
          if (tokenMatchesMember(tok, member)) {
            matched = true;
            break;
          }
        }
        if (matched) break;
      }
    }
    if (matched) matchedClusterIndices.push(c);
  }

  if (matchedClusterIndices.length === 0) return expanded;

  // Interleave terms round-robin across matched clusters so multi-concept queries
  // (e.g. "санах ой хэтэрсэн гацалт") keep high-signal terms from every cluster.
  const maxLen = Math.max(...matchedClusterIndices.map(idx => PRECOMPUTED_CLUSTERS[idx].members.length));
  // Prefer ASCII/English operational terms first within each cluster, since most logs/code
  // are English, while still keeping non-ASCII cross-lingual terms available.
  const orderedLists = matchedClusterIndices.map(idx => {
    const list = PRECOMPUTED_CLUSTERS[idx].members.slice();
    list.sort((a, b) => {
      const aAscii = /^[\x00-\x7f]+$/.test(a) ? 0 : 1;
      const bAscii = /^[\x00-\x7f]+$/.test(b) ? 0 : 1;
      return aAscii - bAscii;
    });
    return list;
  });

  for (let pos = 0; pos < maxLen && expanded.size < maxTerms; pos++) {
    for (const list of orderedLists) {
      if (expanded.size >= maxTerms) break;
      if (pos >= list.length) continue;
      const candidate = list[pos];
      if (existing.has(candidate) || expanded.has(candidate)) continue;
      // Avoid polluting with single non-CJK chars or already-matched short stopwords.
      if (candidate.length < 2 && !CJK_CHAR_RE.test(candidate)) continue;
      expanded.set(candidate, weight);
    }
  }

  return expanded;
}
