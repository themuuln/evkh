import { LINE_MODEL_DATA } from './line-model-data.ts';
import { expandSemanticTerms } from './semantic-lite.ts';

/**
 * Learned line ranking: gradient-boosted trees over cheap per-line features, evaluated in-process.
 * Feature order and arithmetic must match training; test/line-model.test.ts pins them to LightGBM's output.
 */

const STOP = new Set(
  (
    'the a an and or of to in on for with is are be by from at as it this that how what where which when into ' +
    'all any its each their not no if vs via get see find check show list read look line key'
  ).split(' '),
);
const LINE_PATTERNS: RegExp[] = [
  /\b(error|fatal|panic|exception|traceback|fail(ed|ure|s)?)\b|(?<![\p{L}\p{N}_])алдаа(?![\p{L}\p{N}_])|✖|✗/iu,
  /\b(warn(ing)?|deprecated|skip(ped)?)\b/i,
  /\b(ok|pass(ed)?|success)\b|✓|✔/i,
  /^\s*(\d+[:|\-\s]\s*)?(export |default |async |pub(lic)? |private |static )*(func|function|class|interface|type|enum|struct|trait|fn|def|impl)\b/,
  /^\s*(\d+[:|\-\s]\s*)?(import|from|package|use|require|#include)\b/,
  /^\s*(\d+[:|\-\s]\s*)?(\/\/|#|\*|\/\*|--|<!--)/,
  /^\+(?!\+\+)/,
  /^-(?!--)/,
  /^(@@|diff --git|\+\+\+|--- )/,
  /^\S+?[:-]\d+[:-]/,
  /^\s*\d+[:|]/,
  /^\s*\d+-/,
  /^\s*(={2,}|-{3,}|#{1,6} |\*{3,})/,
  /^\s*[\])}>;,]+\s*$/,
  /https?:\/\//,
  /\b(return|throw|raise)\b/,
  /\b(if|else|switch|case|for|while)\b/,
  /(:=|=>|[^=!<>]=[^=])/,
  /\b(CREATE|SELECT|INSERT|UPDATE|ALTER|JOIN|WHERE)\b/,
  /^\s*["']?[\p{L}\p{N}_.-]+["']?\s*:\s*\S/u,
  /\|.*\|/,
  /\bexit(ed)?\b.{0,12}\d/i,
  /^\s+at |\.(go|ts|py|js):\d+/,
  /^\/|^[\p{L}\p{N}_.-]+\/[\p{L}\p{N}_./-]+$/u,
  /\b(TODO|FIXME|NOTE|must|never|required)\b/i,
];
/** Patterns whose neighbourhood density and share of the whole output are features too. */
const DENSITY_PATTERNS = [0, 3, 6, 9, 10, 12];
const QUERY_KINDS = [
  ['error', 'fail', 'why'],
  ['test'],
  ['defin', 'signature', 'where'],
  ['how', 'pattern', 'example'],
  ['status', 'check', 'confirm', 'verify'],
];
const FEATURE_COUNT = 63;
const MAX_LINE_CHARS = 1000;
const LENGTH_POWER = 0.25;
const NON_ASCII = /[^\x00-\x7f]/;

/** Lower-cased word stems of any script; identifiers also split at case and underscore boundaries. */
function stems(text: string): string[] {
  const out: string[] = [];
  for (const word of text.match(/[\p{L}\p{N}]+/gu) ?? []) {
    const parts = word.split(/(?<=[a-z0-9])(?=[A-Z])/);
    if (parts.length > 1) parts.unshift(word);
    for (const part of parts) {
      const p = part.toLowerCase();
      if (p.length < 2) continue;
      if (p.length > 6 && NON_ASCII.test(p)) out.push(p.slice(0, 6));
      else out.push(p.length > 4 && p.endsWith('s') ? p.slice(0, -1) : p);
    }
  }
  return out;
}

function countOf(map: Map<string, number>, key: string): number {
  return map.get(key) ?? 0;
}

function tally(keys: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, countOf(counts, key) + 1);
  return counts;
}

function smooth(values: Float64Array, radius: number): Float64Array {
  const n = values.length;
  const sums = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sums[i + 1] = sums[i] + values[i];
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(i - radius, 0);
    const hi = Math.min(i + radius + 1, n);
    out[i] = (sums[hi] - sums[lo]) / (hi - lo);
  }
  return out;
}

function letterShare(line: string): number {
  if (!line) return 0;
  let letters = 0;
  if (NON_ASCII.test(line)) {
    letters = line.match(/\p{L}/gu)?.length ?? 0;
  } else {
    for (let i = 0; i < line.length; i++) {
      const c = line.charCodeAt(i) | 32;
      if (c >= 97 && c <= 122) letters++;
    }
  }
  return letters / line.length;
}

/** Row-major matrix, FEATURE_COUNT per line; f32 as in training so thresholds split identically. */
function lineFeatures(items: string[], query: string): Float32Array {
  const n = items.length;
  const x = new Float32Array(n * FEATURE_COUNT);
  let column = 0;
  const put = (valueAt: (i: number) => number): void => {
    for (let i = 0; i < n; i++) x[i * FEATURE_COUNT + column] = valueAt(i);
    column++;
  };

  const lines = items.map((item) => (item.length > MAX_LINE_CHARS ? item.slice(0, MAX_LINE_CHARS) : item));
  const tokenCount = new Float64Array(n);
  const frequencies: Map<string, number>[] = [];
  const documents = new Map<string, number>();
  let tokenTotal = 0;
  for (let i = 0; i < n; i++) {
    const tokens = stems(lines[i]);
    tokenCount[i] = tokens.length;
    tokenTotal += tokens.length;
    const tf = tally(tokens);
    frequencies.push(tf);
    for (const word of tf.keys()) documents.set(word, countOf(documents, word) + 1);
  }
  const idf = new Map<string, number>();
  for (const [word, count] of documents) idf.set(word, Math.log(1 + (n - count + 0.5) / (count + 0.5)));

  const wanted = new Set(stems(query).filter((word) => !STOP.has(word)));
  const bm = new Float64Array(n);
  const coverage = new Float64Array(n);
  const rarest = new Float64Array(n);
  const novelty = new Float64Array(n);
  const meanTokens = tokenTotal / n || 1;
  let best = 0;
  let matching = 0;
  for (let i = 0; i < n; i++) {
    const norm = 1.2 * (0.25 + (0.75 * tokenCount[i]) / meanTokens);
    let hits = 0;
    let idfSum = 0;
    for (const [word, count] of frequencies[i]) {
      const weight = countOf(idf, word);
      idfSum += weight;
      if (!wanted.has(word)) continue;
      hits++;
      bm[i] += (weight * count * 2.2) / (count + norm);
      rarest[i] = Math.max(rarest[i], weight);
    }
    if (hits) coverage[i] = hits / wanted.size;
    if (frequencies[i].size) novelty[i] = idfSum / frequencies[i].size;
    if (bm[i] > 0) matching++;
    best = Math.max(best, bm[i]);
  }
  const scale = best || 1;
  const bmNear = smooth(bm, 2);
  const bmWide = smooth(bm, 8);
  put((i) => bm[i]);
  put((i) => bm[i] / scale);
  put((i) => coverage[i]);
  put((i) => rarest[i]);
  put((i) => bmNear[i] / scale);
  put((i) => bmWide[i] / scale);
  put((i) => {
    let max = 0;
    for (let j = Math.max(0, i - 4); j <= Math.min(n - 1, i + 4); j++) max = Math.max(max, bm[j]);
    return max / scale;
  });
  put(() => matching / n);

  const logLength = Float64Array.from(items, (item) => Math.log1p(item.length));
  const nearLength = smooth(logLength, 3);
  const trimmed = lines.map((line) => line.trim());
  const shapes = trimmed.map((line) => line.replace(/\d+/g, '0').slice(0, 80));
  const shapeCounts = tally(shapes);
  const heads = trimmed.map((line) => line.slice(0, 12));
  const headCounts = tally(heads);
  const totalChars = items.reduce((sum, item) => sum + item.length, 0);
  put((i) => logLength[i]);
  put((i) => nearLength[i]);
  put((i) => tokenCount[i]);
  put((i) => lines[i].length - lines[i].trimStart().length);
  put((i) => letterShare(lines[i]));
  put((i) => novelty[i]);
  put((i) => Math.log(countOf(shapeCounts, shapes[i])));
  put((i) => Math.log(countOf(headCounts, heads[i])));
  put((i) => i);
  put((i) => n - i);
  put((i) => i / Math.max(1, n - 1));
  put(() => Math.log(n));
  put(() => Math.log1p(totalChars));

  const flags = LINE_PATTERNS.map((pattern) => Float64Array.from(lines, (line) => (pattern.test(line) ? 1 : 0)));
  for (const flag of flags) put((i) => flag[i]);
  for (const j of DENSITY_PATTERNS) {
    const near = smooth(flags[j], 3);
    const share = flags[j].reduce((sum, value) => sum + value, 0) / n;
    put((i) => near[i]);
    put(() => share);
  }

  const lowered = query.toLowerCase();
  for (const words of QUERY_KINDS) {
    const asked = words.some((word) => lowered.includes(word)) ? 1 : 0;
    put(() => asked);
  }
  return x;
}

interface Trees {
  roots: Int16Array;
  feature: Uint8Array;
  threshold: Float32Array;
  /** Two per split, [greater, less-or-equal]; negative values are ~leaf. */
  next: Int16Array;
  leaf: Float32Array;
}

let trees: Trees | undefined;

function loadTrees(): Trees {
  const bytes = (base64: string): Uint8Array => Uint8Array.from(Buffer.from(base64, 'base64'));
  return {
    roots: new Int16Array(bytes(LINE_MODEL_DATA.roots).buffer as ArrayBuffer),
    feature: bytes(LINE_MODEL_DATA.feature),
    threshold: new Float32Array(bytes(LINE_MODEL_DATA.threshold).buffer as ArrayBuffer),
    next: new Int16Array(bytes(LINE_MODEL_DATA.next).buffer as ArrayBuffer),
    leaf: new Float32Array(bytes(LINE_MODEL_DATA.leaf).buffer as ArrayBuffer),
  };
}

/** Probability, per line, that the line is essential to the query. */
export function predictLines(items: string[], query: string): Float64Array {
  const { roots, feature, threshold, next, leaf } = (trees ??= loadTrees());
  const x = lineFeatures(items, query);
  const out = new Float64Array(items.length);
  for (let i = 0; i < items.length; i++) {
    const row = i * FEATURE_COUNT;
    let sum = 0;
    for (let t = 0; t < roots.length; t++) {
      let node = roots[t];
      while (node >= 0) node = next[2 * node + (x[row + feature[node]] <= threshold[node] ? 1 : 0)];
      sum += leaf[~node];
    }
    out[i] = 1 / (1 + Math.exp(-sum));
  }
  return out;
}

/** Ranking scores for a character budget: between equally useful lines the shorter one goes first. */
export function rankLines(items: string[], query: string): number[] {
  // Tool output is mostly English, so a Mongolian or CJK query also looks for its English terms.
  const words = NON_ASCII.test(query) ? [query, ...expandSemanticTerms(query).keys()].join(' ') : query;
  const p = predictLines(items, words);
  return Array.from(p, (value, i) => value / (items[i].length + 1) ** LENGTH_POWER);
}
