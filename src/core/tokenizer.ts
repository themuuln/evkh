const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_RUN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

export const STOPWORDS = new Set([
  'a', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'can', 'could', 'did', 'do',
  'does', 'for', 'from', 'had', 'has', 'have', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its',
  'me', 'my', 'no', 'not', 'of', 'on', 'or', 'our', 'please', 'should', 'so', 'some', 'than', 'that',
  'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'to', 'too', 'us', 'use',
  'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'would', 'you',
  'your',
]);

/**
 * Split text into lowercase searchable tokens across Latin, Cyrillic/Mongolian,
 * Arabic, Devanagari, and CJK scripts.
 * CJK runs emit character unigrams and bigrams so unsegmented queries match.
 */
export function splitWords(input: string): string[] {
  if (!input) return [];
  const expanded = input
    .replace(/([\p{Ll}\p{N}])([\p{Lu}])/gu, '$1 $2')
    .replace(/([\p{Lu}]+)([\p{Lu}][\p{Ll}])/gu, '$1 $2')
    .toLowerCase();
  const base = expanded.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!CJK_RE.test(expanded)) return base;

  const out: string[] = [];
  for (const token of base) {
    if (!CJK_RE.test(token)) {
      out.push(token);
      continue;
    }
    let last = 0;
    CJK_RUN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CJK_RUN_RE.exec(token)) !== null) {
      if (m.index > last) {
        const before = token.slice(last, m.index);
        if (before) out.push(before);
      }
      const run = m[0];
      for (let i = 0; i < run.length; i++) {
        out.push(run[i]);
        if (i + 1 < run.length) out.push(run.slice(i, i + 2));
      }
      last = m.index + run.length;
    }
    if (last < token.length) {
      const tail = token.slice(last);
      if (tail) out.push(tail);
    }
  }
  return out;
}

/**
 * Compute morphological stem prefix + character 4-gram similarity helpers
 * for agglutinative languages (e.g. Mongolian Cyrillic inflections like
 * "төлбөр" -> "төлбөрийн", "холболт" -> "холболтын") and English stems
 * ("retry" -> "retrying", "retries") with zero model weights.
 */
export function morphPrefix(word: string): string {
  if (!word || CJK_RE.test(word) || word.length < 4) return word;
  // Use conservative leading stem prefix (min 4 chars, strip common trailing vowel/suffixes).
  if (word.length >= 7) return word.slice(0, Math.max(5, word.length - 3));
  if (word.length >= 5) return word.slice(0, word.length - 1);
  return word;
}

export function charNgrams(word: string, n = 4): Set<string> {
  const grams = new Set<string>();
  if (!word || CJK_RE.test(word) || word.length < n) return grams;
  for (let i = 0; i <= word.length - n; i++) {
    grams.add(word.slice(i, i + n));
  }
  return grams;
}

/**
 * Return morphological match strength in [0, 1] between a query term and a candidate token.
 * Exact match returns 1.0; strong prefix/stem match (e.g. төлбөр <-> төлбөрийн) returns 0.75-0.85.
 */
export function morphMatchScore(queryTerm: string, token: string): number {
  if (queryTerm === token) return 1.0;
  if (CJK_RE.test(queryTerm) || CJK_RE.test(token)) return 0;
  if (queryTerm.length < 4 || token.length < 4) return 0;
  // Direct prefix containment for agglutinative suffixes (e.g. төлбөр in төлбөрийн, холболт in холболтын).
  if (token.startsWith(queryTerm) && token.length - queryTerm.length <= 8) return 0.85;
  if (queryTerm.startsWith(token) && queryTerm.length - token.length <= 6) return 0.75;
  const qp = morphPrefix(queryTerm);
  const tp = morphPrefix(token);
  if (qp.length >= 4 && qp === tp) return 0.7;
  // Fallback 3-gram / 4-gram Jaccard for close inflection variants (retry <-> retries).
  const n = Math.min(queryTerm.length, token.length) >= 6 ? 4 : 3;
  const a = charNgrams(queryTerm, n);
  const b = charNgrams(token, n);
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  const union = a.size + b.size - inter;
  const jaccard = union > 0 ? inter / union : 0;
  return jaccard >= 0.45 ? Number((jaccard * 0.75).toFixed(3)) : 0;
}

export function rawTokens(input: string): string[] {
  if (!input) return [];
  return input.match(/[\p{L}\p{N}_$@.+\\/-]+/gu) ?? [];
}

/**
 * Script-aware token count ESTIMATE (never billed token truth).
 * CJK chars are estimated at ~1.5 chars/token; other scripts at ~4 chars/token.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkChars = 0;
  let otherChars = 0;
  for (const ch of text) {
    if (CJK_RE.test(ch)) cjkChars++;
    else otherChars++;
  }
  return Math.max(1, Math.ceil(cjkChars / 1.5 + otherChars / 4));
}

export function buildQueryTerms(query: string): Map<string, number> {
  const all = splitWords(query);
  const terms = all.filter(term => {
    if (STOPWORDS.has(term)) return false;
    if (CJK_RE.test(term)) return true;
    return term.length > 1 || /\d/.test(term);
  });
  const chosen = terms.length ? terms : all;
  const counts = new Map<string, number>();
  for (const term of chosen) {
    // Give CJK bigrams higher precision weight than single CJK chars.
    const isCjkUni = term.length === 1 && CJK_RE.test(term);
    const weight = isCjkUni ? 0.5 : 1;
    counts.set(term, Math.min(3, (counts.get(term) ?? 0) + weight));
  }
  return counts;
}
