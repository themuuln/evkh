const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_RUN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const CYRILLIC_RE = /\p{Script=Cyrillic}/u;
const MN_VOWEL_ELISION_RE = /[аэиоуөүяеёюыьъ]/gu;

const MN_SUFFIXES: readonly string[] = [
  'чууд', 'чүүд', 'нууд', 'нүүд', 'ууд', 'үүд',
  'ийн', 'ын', 'ний', 'ны', 'ийг', 'ыг',
  'аас', 'ээс', 'оос', 'өөс',
  'аар', 'ээр', 'оор', 'өөр',
  'тай', 'тэй', 'той',
  'аа', 'ээ', 'оо', 'өө',
  'д', 'т', 'г', 'н',
];

export const STOPWORDS = new Set([
  'a', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'can', 'could', 'did', 'do',
  'does', 'for', 'from', 'had', 'has', 'have', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its',
  'me', 'my', 'no', 'not', 'of', 'on', 'or', 'our', 'please', 'should', 'so', 'some', 'than', 'that',
  'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'to', 'too', 'us', 'use',
  'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'would', 'you',
  'your',
  // Common Mongolian Cyrillic function words
  'нь', 'ба', 'бөгөөд', 'бол', 'болсон', 'болно', 'гэж', 'гэх', 'байна', 'байгаа', 'байсан', 'байх',
  'юм', 'дээр', 'дотор', 'үед', 'тул', 'мөн', 'энэ', 'тэр', 'эдгээр', 'тэдгээр', 'зэрэг', 'бүх',
  'маш', 'одоо', 'шиг', 'руу', 'рүү', 'луу', 'лүү', 'хамт', 'учир', 'харин', 'эсвэл', 'гэхдээ',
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
 * Strip common Mongolian Cyrillic inflectional suffixes while keeping a >= 3 char stem.
 */
export function mongolianStem(word: string): string {
  if (!word || !CYRILLIC_RE.test(word) || word.length < 4) return word;
  let stem = word;
  // Allow up to two passes for stacked agglutinative suffixes (e.g. -ууд-ын, -нууд-аас).
  for (let pass = 0; pass < 2; pass++) {
    let stripped = false;
    for (const suf of MN_SUFFIXES) {
      if (stem.endsWith(suf) && stem.length - suf.length >= 3) {
        stem = stem.slice(0, stem.length - suf.length);
        stripped = true;
        break;
      }
    }
    if (!stripped) break;
  }
  return stem;
}

/**
 * Consonant skeleton helper for Mongolian vowel-elision ("эгшиг гээгдэх ёс") pairs
 * such as "ажил" <-> "ажлын", "мэдээлэл" <-> "мэдээллийн", "газар" <-> "газрын",
 * "өдөр" <-> "өдрийн", "утас" <-> "утсаар".
 */
export function cyrillicConsonantKey(word: string): string {
  if (!word || !CYRILLIC_RE.test(word) || word.length < 4) return '';
  const stem = mongolianStem(word);
  if (stem.length < 3) return '';
  const head = stem[0];
  const tail = stem.slice(1).replace(MN_VOWEL_ELISION_RE, '');
  // Collapse doubled consonants caused by suffixation (e.g. мэдээлл -> мдл).
  let key = head;
  for (const ch of tail) {
    if (ch !== key[key.length - 1]) key += ch;
  }
  return key.length >= 3 ? key : '';
}

/**
 * Return morphological match strength in [0, 1] between a query term and a candidate token.
 * Exact match returns 1.0; strong prefix/stem match (e.g. төлбөр <-> төлбөрийн) and
 * Mongolian vowel-elision skeleton matches (e.g. ажил <-> ажлын) return 0.75-0.85.
 */
export function morphMatchScore(queryTerm: string, token: string): number {
  if (queryTerm === token) return 1.0;
  const qLen = queryTerm.length;
  const tLen = token.length;
  if (qLen < 4 || tLen < 4) return 0;
  // Fast-reject unrelated tokens before regex/stem/n-gram work (huge speedup & zero Set allocs in hot loops).
  const firstQ = queryTerm.charCodeAt(0);
  const firstT = token.charCodeAt(0);
  if (firstQ !== firstT) return 0;
  if (tLen - qLen > 8 || qLen - tLen > 6) return 0;
  if (firstQ >= 0x2e80 && (CJK_RE.test(queryTerm) || CJK_RE.test(token))) return 0;
  // Direct prefix containment for agglutinative suffixes (e.g. төлбөр in төлбөрийн, холболт in холболтын).
  if (token.startsWith(queryTerm)) return 0.85;
  if (queryTerm.startsWith(token)) return 0.75;
  // Mongolian Cyrillic suffix stripping + vowel-elision consonant skeleton (skip regex for pure ASCII).
  if (firstQ >= 0x0400 && firstQ <= 0x052f && CYRILLIC_RE.test(queryTerm) && CYRILLIC_RE.test(token)) {
    const qs = mongolianStem(queryTerm);
    const ts = mongolianStem(token);
    if (qs.length >= 3 && qs === ts) return 0.85;
    if (queryTerm.charCodeAt(1) === token.charCodeAt(1)) {
      const qk = cyrillicConsonantKey(queryTerm);
      const tk = cyrillicConsonantKey(token);
      if (qk.length >= 3 && tk.length >= 3) {
        if (qk === tk) return 0.82;
        if ((tk.startsWith(qk) && tk.length - qk.length <= 2) || (qk.startsWith(tk) && qk.length - tk.length <= 1)) {
          return 0.75;
        }
      }
    }
  }
  const qp = morphPrefix(queryTerm);
  const tp = morphPrefix(token);
  if (qp.length >= 4 && qp === tp) return 0.7;
  // Fast inline n-gram Jaccard fallback for close inflection variants (no dual-Set allocation).
  if (Math.abs(qLen - tLen) > 4) return 0;
  const n = Math.min(qLen, tLen) >= 6 ? 4 : 3;
  const qGrams = qLen - n + 1;
  const tGrams = tLen - n + 1;
  if (qGrams <= 0 || tGrams <= 0) return 0;
  let inter = 0;
  for (let i = 0; i < qGrams; i++) {
    const g = queryTerm.slice(i, i + n);
    if (token.includes(g)) inter++;
  }
  const union = qGrams + tGrams - inter;
  const jaccard = union > 0 ? inter / union : 0;
  return jaccard >= 0.45 ? Number((jaccard * 0.75).toFixed(3)) : 0;
}

export function rawTokens(input: string): string[] {
  if (!input) return [];
  return input.match(/[\p{L}\p{N}_$@.+\\/-]+/gu) ?? [];
}

/**
 * Script-aware token count ESTIMATE (never billed token truth).
 * CJK chars are estimated at ~1.5 chars/token, Cyrillic/Mongolian at ~1.8 chars/token
 * (reflecting BPE fertility disparity documented by Petrov et al., NeurIPS 2023),
 * and other scripts at ~4 chars/token.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkChars = 0;
  let cyrillicChars = 0;
  let otherChars = 0;
  for (const ch of text) {
    if (CJK_RE.test(ch)) cjkChars++;
    else if (CYRILLIC_RE.test(ch)) cyrillicChars++;
    else otherChars++;
  }
  return Math.max(1, Math.ceil(cjkChars / 1.5 + cyrillicChars / 1.8 + otherChars / 4));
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
