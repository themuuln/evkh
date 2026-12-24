import { buildQueryTerms, estimateTokens, morphMatchScore, rawTokens, splitWords, STOPWORDS } from './tokenizer.ts';
import { rankLines } from './line-model.ts';
import { expandSemanticTerms } from './semantic-lite.ts';
import type { ContentType, FoldMode, FoldOptions, FoldResult, FoldTraceCounts, FoldTraceDraft, LineRange } from './types.ts';

const MAX_TRACE_SCORE_LINES = 25_000;

/**
 * Build a compact per-line FoldTraceDraft from a keep mask (used by deterministic parsers).
 * Reason digits: '0'=cut, '1'=score, '2'=structure, '3'=context.
 */
export function buildTraceDraftFromKeepMask(
  rawLines: string[],
  keep: Uint8Array,
  protectedMask: Uint8Array | undefined,
  targetChars: number,
): FoldTraceDraft {
  const lineCount = rawLines.length;
  const includeScores = lineCount <= MAX_TRACE_SCORE_LINES;
  const scores: number[] | undefined = includeScores ? new Array<number>(lineCount) : undefined;
  const reasonChars = new Array<string>(lineCount);
  const counts: FoldTraceCounts = { score: 0, structure: 0, context: 0, cut: 0 };
  let budgetUsedChars = 0;

  for (let i = 0; i < lineCount; i++) {
    if (!keep[i]) {
      reasonChars[i] = '0';
      counts.cut++;
      if (scores) scores[i] = 0;
      continue;
    }
    budgetUsedChars += rawLines[i].length + 1;
    if (protectedMask && protectedMask[i]) {
      reasonChars[i] = '2';
      counts.structure++;
      if (scores) scores[i] = 100;
    } else if (i < 3 || i >= lineCount - 6) {
      reasonChars[i] = '3';
      counts.context++;
      if (scores) scores[i] = 45;
    } else {
      reasonChars[i] = '1';
      counts.score++;
      if (scores) scores[i] = 100;
    }
  }

  return {
    budgetTargetChars: Math.max(0, Math.round(targetChars)),
    budgetUsedChars,
    cutoff: 0,
    counts,
    reasons: reasonChars.join(''),
    ...(scores ? { scores } : {}),
  };
}

type ModeSettings = {
  budget: number;
  boundary: number;
  radius: number;
  templates: number;
  semantic: number;
};

type Scope = {
  open: number;
  close: number;
};

type LineInfo = {
  raw: string;
  text: string;
  lower: string;
  tokens: string[];
  template: string;
  templateCount: number;
};

export const MODE_SETTINGS: Record<FoldMode, ModeSettings> = {
  conservative: { budget: 0.72, boundary: 0.11, radius: 2, templates: 3, semantic: 0.42 },
  balanced: { budget: 0.50, boundary: 0.08, radius: 1, templates: 2, semantic: 0.55 },
  aggressive: { budget: 0.34, boundary: 0.05, radius: 0, templates: 1, semantic: 0.65 },
};

export const ALREADY_FOLDED_RE =
  /^\s*\[(?:omitted output lines \d+-\d+|same as output line \d+|evkh:[^\]]*|Spotlight:[^\]]*)\]\s*$/;
export const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const GAP_RE = /^\s*\[omitted output lines \d+-\d+\]\s*$/;

export const DIAG_START = new RegExp(
  '(?:\\b(?:error|errors|fatal|panic|exception|traceback|failed|failure|warning|warnings|warn|critical|assertionerror)\\b' +
    '|\\b\\w+(?:Error|Exception|Failure)\\b' +
    '|^commit [a-f0-9]{7,}' +
    '|^Traceback\\b' +
    '|^(?:FAIL|FAILED|ERROR|FATAL|PANIC)\\b' +
    '|^\\s*(?:TS|E|W)\\d{2,5}\\b' +
    '|error\\[E\\d+\\]' +
    '|error\\s+TS\\d+' +
    '|:\\s*(?:error|warning|fatal):' +
    '|^\\s*(?:✗|×|✖)\\s+' +
    '|^\\s*(?:Expected|Received|Assertion):' +
    '|\\bpermission denied\\b' +
    '|\\bno such file or directory\\b' +
    '|\\bnot a directory\\b' +
    '|\\bexit(?:ed with)? (?:code|status)\\s*[:=]?\\s*\\d+' +
    '|\\bcommand failed\\b' +
    '|\\bprocess exited\\b)',
  'i',
);

export const EXIT_OR_TRUNCATION_RE = new RegExp(
  '(?:\\bexit(?:ed with)? (?:code|status)\\s*[:=]?\\s*\\d+' +
    '|\\bprocess exited\\b' +
    '|\\bcommand failed\\b' +
    '|\\btruncat(?:ed|ing)\\b' +
    '|\\bshowing first \\d+' +
    '|\\bmax[_ ]?matches\\b' +
    '|\\bresults? omitted\\b' +
    '|\\boutput capped\\b)',
  'i',
);

export const DIAG_CHAIN_START =
  /^\s*(?:Caused by:|During handling of the above exception|The above exception was the direct cause)/;
const DEF_RE =
  /^(?:export\s+|default\s+|async\s+|public\s+|private\s+|protected\s+|static\s+|abstract\s+)*(?:function|class|interface|type|enum|namespace|module|struct|impl|trait|fn|def|func|const|let|var|import|from|require)\b/;
const DIFF_START_RE = /^(?:diff --git |diff --cc |diff --combined |diff -u |diff -r )/;
const DIFF_META_RE =
  /^(?:index [0-9a-f]+\.\.[0-9a-f]+|new file mode |deleted file mode |old mode |new mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to |Binary files |GIT binary patch|literal \d+$|delta \d+$)/;
const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function isAlreadyFoldedLine(rawLine: string): boolean {
  const trimmed = rawLine.trim();
  if (ALREADY_FOLDED_RE.test(trimmed)) return true;
  if (trimmed.startsWith('[evkh:') || trimmed.startsWith('[Spotlight:')) return true;
  const withoutCr = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
  return GAP_RE.test(stripLinePrefix(withoutCr.replace(ANSI_RE, '')).trim());
}

const HEADER_LINE_RE = /^\[(?:evkh|Spotlight):[^\]]+\]$/;
const SAME_AS_LINE_RE = /^\s*\[same as output line \d+\]\s*$/;

export function isAlreadyFoldedText(text: string): boolean {
  if (!text) return false;
  const lines = text.split('\n');
  // Check only the first non-empty line for an anchored [evkh:...] or [Spotlight:...] header
  // so source code or docs that merely mention `[evkh:` in a string literal are still foldable.
  for (const rawLine of lines) {
    const cleaned = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const stripped = cleaned.replace(ANSI_RE, '').trim();
    if (!stripped) continue;
    if (HEADER_LINE_RE.test(stripped)) return true;
    break;
  }
  for (const rawLine of lines) {
    const withoutCr = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const content = stripLinePrefix(withoutCr.replace(ANSI_RE, '')).trim();
    if (GAP_RE.test(content) || SAME_AS_LINE_RE.test(content)) return true;
  }
  return false;
}

export function stripLinePrefix(s: string): string {
  const match = /^(\s*)(\d+)([:|→\t]| )\s?/.exec(s);
  if (!match) return s;
  const delimiter = match[3];
  const rest = s.slice(match[0].length);
  if (delimiter === ':' && /^\d/.test(rest)) return s;
  if (delimiter === ' ' && /^\d{4}\b/.test(s)) return s;
  return rest;
}

type RawQuery = { lower: string; path: boolean; weight: number };

function buildRawQuery(query: string): RawQuery[] {
  const unique = new Map<string, RawQuery>();
  for (const token of rawTokens(query)) {
    const original = token.replace(/[.,;:!?]+$/g, '');
    const lower = original.toLowerCase();
    if (lower.length < 2 || STOPWORDS.has(lower) || /^[\\./+-]+$/.test(lower)) continue;
    const path = /[\\/]/.test(original) || /\.[\p{L}\d]{1,8}$/u.test(original) || /^\.\w/u.test(original);
    const identifier =
      /[A-Z]/.test(original) || /[_$]/.test(original) || (/[A-Za-z]/.test(original) && /\d/.test(original));
    if (!path && !identifier && lower.length < 3) continue;
    const weight = path ? 5 : identifier ? 4 : 1.2;
    const previous = unique.get(lower);
    if (!previous || previous.weight < weight) unique.set(lower, { lower, path, weight });
  }
  return [...unique.values()];
}

function pathIncludes(haystack: string, needle: string): boolean {
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    const before = index === 0 ? '' : haystack[index - 1];
    const after = haystack[index + needle.length] ?? '';
    const boundaryBefore = before === '' || !/[\p{L}\p{N}_$]/u.test(before);
    const boundaryAfter = after === '' || !/[\p{L}\p{N}_$]/u.test(after);
    if (boundaryBefore && boundaryAfter) return true;
    index = haystack.indexOf(needle, index + 1);
  }
  return false;
}

export function templateOf(s: string): string {
  const trimmed = s.trim();
  if (trimmed.length < 8) return '';
  return trimmed
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, 'q')
    .replace(/\b[0-9a-f]{8,}\b/gi, '#')
    .replace(/\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isDiagContinuation(text: string): boolean {
  if (!text.trim()) return false;
  if (/^\s+\S/.test(text)) return true;
  if (
    /^\s*(?:at\s|File\s+"|Traceback\b|Caused by\b|During handling\b|The above exception\b|-->|= (?:note|help|warning|error)\b|note:|help:|warning:|error:|raise\s|goroutine\s|created by\s|\.\.\.\s*\d+|Expected:|Received:|-\s|\+\s)/i.test(
      text,
    )
  ) {
    return true;
  }
  if (/^\s*\|/.test(text)) return true;
  if (/^[~^|\s_-]*[\^~][~^|\s_-]*$/.test(text)) return true;
  if (/^\s*\d+\s*[|:]\s?/.test(text)) return true;
  if (/^\s*(?:\/|[A-Za-z]:\\)\S+:\d+/.test(text)) return true;
  if (/^[\w./*()-]+\([^)]*\)\s*$/.test(text) && /^[\w.]+\./.test(text)) return true;
  return false;
}

function braceEvents(text: string, state: { blockComment: boolean }): ('{' | '}')[] {
  const events: ('{' | '}')[] = [];
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (state.blockComment) {
      if (ch === '*' && text[i + 1] === '/') {
        state.blockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') break;
    if (ch === '/' && text[i + 1] === '*') {
      state.blockComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{' || ch === '}') events.push(ch);
  }
  return events;
}

function indentWidth(s: string): number {
  const match = /^[ \t]*/.exec(s);
  let width = 0;
  for (const ch of match?.[0] ?? '') width += ch === '\t' ? 4 : 1;
  return width;
}

function analyzePathish(value: string): { parts: Set<string>; base: string; stem: string } | undefined {
  const trimmed = value.trim().replace(/^["'`\[]+|["'`\]]+$/g, '');
  if (!trimmed) return undefined;
  const path = trimmed.split(/\s+(?:->|=>)\s+/)[0];
  const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '');
  const segments = normalized.split('/').filter(Boolean);
  if (!segments.length) return undefined;
  const base = segments[segments.length - 1].toLowerCase();
  const stem = base.replace(/\.[^.]{1,10}$/, '');
  const parts = new Set<string>();
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    if (!lower) continue;
    parts.add(lower);
    const segmentStem = lower.replace(/\.[^.]*$/, '');
    if (segmentStem) parts.add(segmentStem);
    for (const word of splitWords(segment)) parts.add(word);
  }
  return { parts, base, stem };
}

function grepHit(value: string): { path: string; hit: boolean } | undefined {
  const hit = /^(.+?):(\d+)(?::\d+)?:/.exec(value);
  if (hit) return { path: hit[1], hit: true };
  const context = /^(.+?)-(\d+)-/.exec(value);
  if (context) return { path: context[1], hit: false };
  return undefined;
}

/**
 * Mark diagnostic lines, continuation chains, exit status lines, truncation
 * notices, and unified diff hunks in a 0-based byte mask.
 */
export function buildProtectedMask(entries: Array<{ text: string }>, isGrep = false): {
  mask: Uint8Array;
  count: number;
} {
  const lineCount = entries.length;
  const protectedLine = new Uint8Array(lineCount);
  let inDiagnostic = false;

  for (let i = 0; i < lineCount; i++) {
    const value = entries[i].text;
    if (EXIT_OR_TRUNCATION_RE.test(value)) {
      protectedLine[i] = 1;
    }
    if (DIAG_START.test(value) || DIAG_CHAIN_START.test(value)) {
      protectedLine[i] = 1;
      inDiagnostic = true;
      continue;
    }
    if (inDiagnostic && isDiagContinuation(value)) {
      protectedLine[i] = 1;
      continue;
    }
    if (!value.trim()) {
      if (inDiagnostic) {
        let next = i + 1;
        while (next < lineCount && !entries[next].text.trim()) next++;
        if (
          next < lineCount &&
          (DIAG_CHAIN_START.test(entries[next].text) || isDiagContinuation(entries[next].text))
        ) {
          protectedLine[i] = 1;
          continue;
        }
      }
      inDiagnostic = false;
      continue;
    }
    inDiagnostic = false;
  }

  let inDiff = false;
  let oldRemaining = 0;
  let newRemaining = 0;
  for (let i = 0; i < lineCount; i++) {
    const value = entries[i].text;
    const next = i + 1 < lineCount ? entries[i + 1].text : '';
    if (DIFF_START_RE.test(value)) {
      protectedLine[i] = 1;
      inDiff = true;
      oldRemaining = 0;
      newRemaining = 0;
      continue;
    }
    if (inDiff && value.startsWith('\\')) {
      protectedLine[i] = 1;
      continue;
    }
    if (oldRemaining > 0 || newRemaining > 0) {
      if (value.startsWith('+')) {
        protectedLine[i] = 1;
        newRemaining = Math.max(0, newRemaining - 1);
        continue;
      }
      if (value.startsWith('-')) {
        protectedLine[i] = 1;
        oldRemaining = Math.max(0, oldRemaining - 1);
        continue;
      }
      if (value.startsWith(' ') || value === '') {
        protectedLine[i] = 1;
        oldRemaining = Math.max(0, oldRemaining - 1);
        newRemaining = Math.max(0, newRemaining - 1);
        continue;
      }
      oldRemaining = 0;
      newRemaining = 0;
    }
    const hunk = HUNK_RE.exec(value);
    if (hunk) {
      protectedLine[i] = 1;
      inDiff = true;
      oldRemaining = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newRemaining = hunk[4] === undefined ? 1 : Number(hunk[4]);
      continue;
    }
    if (/^--- /.test(value) && /^\+\+\+ /.test(next)) {
      protectedLine[i] = 1;
      protectedLine[i + 1] = 1;
      inDiff = true;
      oldRemaining = 0;
      newRemaining = 0;
      i++;
      continue;
    }
    if (inDiff && (DIFF_META_RE.test(value) || /^(?:--- |\+\+\+ )/.test(value))) {
      protectedLine[i] = 1;
      continue;
    }
    if (inDiff) {
      inDiff = false;
      oldRemaining = 0;
      newRemaining = 0;
    }
  }

  if (isGrep) {
    for (let i = 0; i < lineCount; i++) {
      if (/^(?:Binary file .* matches|No matches found|Found \d+ match(?:es)?)/i.test(entries[i].text.trim())) {
        protectedLine[i] = 1;
      }
    }
  }

  let count = 0;
  for (let i = 0; i < lineCount; i++) if (protectedLine[i]) count++;
  return { mask: protectedLine, count };
}

/**
 * Render a 0-based line keep mask into folded output with exact 1-based inclusive
 * omission markers and sorted, merged kept/omitted ranges.
 */
export function renderFromKeepMask(
  rawLines: string[],
  keep: Uint8Array,
  useCrlfMarker: boolean,
): {
  output: string;
  keptRanges: LineRange[];
  omittedRanges: LineRange[];
  omittedLines: number;
  outputLines: number;
} {
  const lineCount = rawLines.length;
  const output: string[] = [];
  const keptRanges: LineRange[] = [];
  const omittedRanges: LineRange[] = [];
  const markerCr = useCrlfMarker ? '\r' : '';
  let omittedLines = 0;

  for (let i = 0; i < lineCount; ) {
    if (keep[i]) {
      const start = i;
      while (i < lineCount && keep[i]) {
        output.push(rawLines[i]);
        i++;
      }
      keptRanges.push({ start: start + 1, end: i });
      continue;
    }
    const start = i;
    while (i < lineCount && !keep[i]) i++;
    output.push(`[omitted output lines ${start + 1}-${i}]${markerCr}`);
    omittedRanges.push({ start: start + 1, end: i });
    omittedLines += i - start;
  }

  return {
    output: output.join('\n'),
    keptRanges,
    omittedRanges,
    omittedLines,
    outputLines: output.length,
  };
}

export function mergeRanges(ranges: LineRange[]): LineRange[] {
  if (ranges.length <= 1) return ranges.slice();
  const sorted = ranges.slice().sort((a, b) => a.start - b.start || a.end - b.end);
  const out: LineRange[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const prev = out[out.length - 1];
    const curr = sorted[i];
    if (curr.start <= prev.end + 1) {
      if (curr.end > prev.end) prev.end = curr.end;
    } else {
      out.push({ ...curr });
    }
  }
  return out;
}

export function passthroughResult(
  text: string,
  contentType: ContentType,
  bypassReason: FoldResult['bypassReason'],
  category: FoldResult['category'] = 'unranked_bypass',
  warnings: string[] = [],
  diagnosticsProtected = 0,
): FoldResult {
  const lineCount = text ? text.split('\n').length : 0;
  const est = estimateTokens(text);
  return {
    folded: false,
    output: text,
    originalChars: text.length,
    outputChars: text.length,
    originalLines: lineCount,
    outputLines: lineCount,
    estimatedOriginalTokens: est,
    estimatedOutputTokens: est,
    keptRanges: lineCount ? [{ start: 1, end: lineCount }] : [],
    omittedRanges: [],
    diagnosticsProtected,
    partial: false,
    warnings,
    contentType,
    category,
    bypassReason,
  };
}

function defaultContentTypeForTool(toolName: string): ContentType {
  if (toolName === 'find' || toolName === 'glob' || toolName.startsWith('find_') || toolName.startsWith('glob_') || toolName === 'fd') {
    return 'find';
  }
  if (toolName === 'grep' || toolName === 'rg' || toolName === 'ripgrep' || toolName === 'search' || toolName.startsWith('grep_')) {
    return 'grep';
  }
  return 'text';
}

export function foldDetailed(text: string, options: FoldOptions = {}): FoldResult {
  const toolName = String(options.tool ?? '').toLowerCase().trim();
  const contentType = defaultContentTypeForTool(toolName);
  const minLines = options.minLines ?? 6;
  const minChars = options.minChars ?? 64;
  const maxOutputRatio = options.maxOutputRatio ?? 0.85;

  if (typeof text !== 'string' || !text) {
    return passthroughResult(typeof text === 'string' ? text : '', contentType, 'invalid_input');
  }
  const rawLines = text.split('\n');
  const lineCount = rawLines.length;
  if (lineCount < minLines || text.length < minChars) {
    return passthroughResult(text, contentType, 'short_input');
  }
  if (isAlreadyFoldedText(text)) {
    return passthroughResult(text, contentType, 'already_folded', 'unranked_bypass', [
      'Input already contains omission or evkh markers; skipped to avoid double compression.',
    ]);
  }

  const semantic = options.semantic;
  if (semantic !== undefined) {
    if (!Array.isArray(semantic) || semantic.length !== lineCount || !semantic.every(Number.isFinite)) {
      return passthroughResult(text, contentType, 'invalid_input', 'failed_bypass', [
        'Semantic score array length or values did not match input lines.',
      ]);
    }
  }
  const queryText = typeof options.query === 'string' ? options.query : '';
  if (!queryText.trim() && semantic === undefined) {
    return passthroughResult(text, contentType, 'no_signal');
  }

  const isFind = contentType === 'find';
  const isGrep = contentType === 'grep';
  const isRead = toolName === 'read' || toolName === 'view';
  const mode: FoldMode = options.mode && options.mode in MODE_SETTINGS ? options.mode : 'balanced';
  const settings = MODE_SETTINGS[mode];

  const entries: LineInfo[] = rawLines.map(raw => {
    let value = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    value = value.replace(ANSI_RE, '');
    const content = stripLinePrefix(value);
    return {
      raw,
      text: content,
      lower: content.toLowerCase(),
      tokens: splitWords(content),
      template: templateOf(content),
      templateCount: 0,
    };
  });

  const templateCounts = new Map<string, number>();
  for (const entry of entries) {
    if (!entry.template) continue;
    templateCounts.set(entry.template, (templateCounts.get(entry.template) ?? 0) + 1);
  }
  let templateOccurrences = 0;
  for (const entry of entries) {
    if (!entry.template) continue;
    entry.templateCount = templateCounts.get(entry.template) ?? 0;
    templateOccurrences++;
  }
  const repeatedShare = templateOccurrences
    ? [...templateCounts.values()].reduce((sum, count) => sum + Math.max(0, count - 1), 0) / templateOccurrences
    : 0;

  const { mask: protectedLine, count: diagnosticsProtected } = buildProtectedMask(entries, isGrep);
  if (options.forceKeepLines) {
    for (const idx of options.forceKeepLines) {
      if (idx >= 0 && idx < lineCount) protectedLine[idx] = 1;
    }
  }

  // Code scopes: brace blocks plus indentation-delimited Python blocks.
  const scopes: Scope[] = [];
  const braceStack: number[] = [];
  const braceState = { blockComment: false };
  for (let i = 0; i < lineCount; i++) {
    if (protectedLine[i]) continue;
    const events = braceEvents(entries[i].text, braceState);
    for (const event of events) {
      if (event === '{') {
        const id = scopes.length;
        scopes.push({ open: i, close: -1 });
        braceStack.push(id);
      } else if (braceStack.length) {
        const id = braceStack.pop()!;
        scopes[id].close = i;
      }
    }
  }
  for (let i = 0; i < lineCount; i++) {
    if (protectedLine[i]) continue;
    const value = entries[i].text;
    if (
      !/^\s*(?:(?:async\s+)?def|class|if|elif|else|for|while|try|except|finally|with|match|case)\b.*:\s*$/.test(
        value,
      )
    ) {
      continue;
    }
    const indent = indentWidth(value);
    let last = i;
    for (let j = i + 1; j < lineCount; j++) {
      const candidate = entries[j].text;
      if (!candidate.trim()) continue;
      if (indentWidth(candidate) <= indent) break;
      last = j;
    }
    if (last <= i) continue;
    scopes.push({ open: i, close: last });
  }

  const baseQueryTerms = buildQueryTerms(queryText);
  const queryTerms = new Map<string, number>(baseQueryTerms);
  const synonymTerms =
    options.expandSynonyms !== false && baseQueryTerms.size > 0
      ? expandSemanticTerms(queryText, new Set(baseQueryTerms.keys()), { weight: 0.35 })
      : new Map<string, number>();
  for (const [term, w] of synonymTerms) {
    if (!queryTerms.has(term)) queryTerms.set(term, w);
  }
  const rawQuery = buildRawQuery(queryText);
  const df = new Map<string, number>();
  let totalTokens = 0;
  for (const entry of entries) {
    totalTokens += entry.tokens.length;
    if (!queryTerms.size) continue;
    const seen = new Set<string>();
    for (const token of entry.tokens) {
      if (queryTerms.has(token) && !seen.has(token)) {
        seen.add(token);
        df.set(token, (df.get(token) ?? 0) + 1);
      }
    }
  }
  const avgLength = lineCount ? totalTokens / lineCount : 1;
  const lexical = new Float64Array(lineCount);
  const exactSignals = new Float64Array(lineCount);
  const evidence = new Uint8Array(lineCount);
  const hasQueryTerms = queryTerms.size > 0 || rawQuery.length > 0;
  let hasLexicalSignal = false;

  for (let i = 0; i < lineCount; i++) {
    const entry = entries[i];
    const lower = entry.lower;
    let bm25 = 0;
    let matchedTerms = 0;
    let matchedExactTerms = 0;
    let matchedSynonymTerms = 0;
    if (queryTerms.size) {
      const tf = new Map<string, number>();
      for (const token of entry.tokens) {
        if (queryTerms.has(token)) {
          tf.set(token, (tf.get(token) ?? 0) + 1);
          continue;
        }
        // Agglutinative / inflectional morphological matching (e.g. Mongolian төлбөр <-> төлбөрийн).
        if (token.length >= 4) {
          for (const qTerm of queryTerms.keys()) {
            const sim = morphMatchScore(qTerm, token);
            if (sim >= 0.65) {
              tf.set(qTerm, (tf.get(qTerm) ?? 0) + sim);
            }
          }
        }
      }
      for (const [term, queryWeight] of queryTerms) {
        const frequency = tf.get(term) ?? 0;
        if (!frequency) continue;
        matchedTerms++;
        if (baseQueryTerms.has(term)) matchedExactTerms++;
        else matchedSynonymTerms++;
        const documentFrequency = df.get(term) ?? 0;
        const idf = Math.log(1 + (lineCount - documentFrequency + 0.5) / (documentFrequency + 0.5));
        bm25 +=
          (queryWeight * idf * (frequency * 2.2)) /
          (frequency + 1.2 * (0.25 + (0.75 * entry.tokens.length) / (avgLength || 1)));
      }
    }
    const exactCoverage = baseQueryTerms.size ? matchedExactTerms / baseQueryTerms.size : 0;
    const synonymCoverage =
      matchedExactTerms === 0 && synonymTerms.size > 0
        ? Math.min(1, matchedSynonymTerms / Math.min(3, synonymTerms.size))
        : 0;
    const coverageBoost = exactCoverage > 0 ? exactCoverage * 2.2 : synonymCoverage * 1.1;

    let exactBoost = 0;
    let exactHit = false;
    if (rawQuery.length) {
      const lineRaw = new Set<string>();
      for (const token of rawTokens(lower)) {
        const normalized = token.replace(/[.,;:!?]+$/g, '');
        if (!normalized) continue;
        lineRaw.add(normalized);
        if (/[./\\]/.test(normalized)) {
          for (const part of normalized.split(/[./\\]+/)) if (part) lineRaw.add(part);
        }
      }
      for (const candidate of rawQuery) {
        let hit = lineRaw.has(candidate.lower);
        if (!hit && candidate.path) hit = pathIncludes(lower, candidate.lower);
        if (!hit && candidate.lower.length >= 2) {
          // Allow direct substring match for non-ASCII / CJK tokens.
          if (/[^\x00-\x7f]/.test(candidate.lower) && lower.includes(candidate.lower)) hit = true;
        }
        if (!hit) continue;
        exactBoost += candidate.weight;
        exactHit = true;
      }
    }
    exactSignals[i] = exactBoost;

    let toolBoost = 0;
    if (isFind) {
      if (entry.text.trim() && !/^(?:find:|\[\w+\])/i.test(entry.text.trim())) {
        const info = analyzePathish(entry.text);
        if (info) {
          toolBoost += 0.3;
          if (/[\\/]\s*$/.test(entry.text.trim())) toolBoost += 0.2;
          for (const term of queryTerms.keys()) {
            if (info.base === term || info.stem === term) toolBoost += 2;
            else if (info.parts.has(term)) toolBoost += 0.7;
          }
        }
      }
    } else if (isGrep) {
      const hit = grepHit(entry.text);
      if (hit) {
        toolBoost += hit.hit ? 0.5 : 0.15;
        const info = analyzePathish(hit.path);
        if (info) {
          for (const term of queryTerms.keys()) {
            if (info.base === term || info.stem === term) toolBoost += 1.8;
            else if (info.parts.has(term)) toolBoost += 0.6;
          }
        }
      } else if (entry.text.trim() === '--') {
        toolBoost += 0.15;
      } else if (/^(?:Binary file .* matches|No matches found|Found \d+ match(?:es)?)/i.test(entry.text.trim())) {
        toolBoost += 0.5;
      }
    }
    if (DEF_RE.test(entry.text) && matchedTerms > 0) toolBoost += 1.1;

    const matched = matchedTerms > 0 || exactHit;
    if (matched) {
      evidence[i] = 1;
      hasLexicalSignal = true;
    }
    const penalty = entry.templateCount >= 2 ? Math.log2(entry.templateCount) * (matched ? 0.2 : 0.7) : 0;
    const rawScore = bm25 + coverageBoost + exactBoost + toolBoost - penalty;
    lexical[i] = Math.max(0, rawScore);
  }

  let maxLexical = 0;
  for (let i = 0; i < lineCount; i++) if (lexical[i] > maxLexical) maxLexical = lexical[i];
  let maxExact = 0;
  for (let i = 0; i < lineCount; i++) if (exactSignals[i] > maxExact) maxExact = exactSignals[i];

  let semanticNormalized: Float64Array | undefined;
  let hasSemanticSignal = false;
  if (semantic !== undefined) {
    let min = Infinity;
    let max = -Infinity;
    for (const value of semantic) {
      if (value < min) min = value;
      if (value > max) max = value;
    }
    const spread = max - min;
    if (spread > 1e-9) {
      hasSemanticSignal = true;
      semanticNormalized = new Float64Array(lineCount);
      for (let i = 0; i < lineCount; i++) semanticNormalized[i] = (semantic[i] - min) / spread;
    } else {
      semanticNormalized = new Float64Array(lineCount).fill(0.5);
    }
  }
  if (!hasLexicalSignal && !hasSemanticSignal) {
    return passthroughResult(text, contentType, 'no_signal', 'unranked_bypass', [], diagnosticsProtected);
  }
  if (!hasQueryTerms && !semanticNormalized) {
    return passthroughResult(text, contentType, 'no_signal', 'unranked_bypass', [], diagnosticsProtected);
  }

  const scores = new Float64Array(lineCount);
  const strongEvidence = new Uint8Array(lineCount);
  // Without caller-supplied scores the trained model ranks alone: mixing BM25 back in lowered recall.
  const learned = semanticNormalized ? undefined : rankLines(rawLines, queryText);
  const maxLearned = learned?.reduce((max, value) => Math.max(max, value), 0) || 1;
  for (let i = 0; i < lineCount; i++) {
    const lexicalNormalized = maxLexical > 0 ? lexical[i] / maxLexical : 0;
    const relevance = learned ? learned[i] / maxLearned : semanticNormalized![i];
    const score = learned ? relevance : lexicalNormalized * (1 - settings.semantic) + relevance * settings.semantic;
    scores[i] = maxExact > 0 ? score + 0.1 * (exactSignals[i] / maxExact) : score;
    if (evidence[i] || relevance >= 0.6) strongEvidence[i] = 1;
  }

  const keep = new Uint8Array(lineCount);
  const reasons = new Uint8Array(lineCount); // 0=cut, 1=score, 2=structure, 3=context
  let size = 0;
  function include(index: number, reason: 1 | 2 | 3 = 3, override = false): void {
    if (index < 0 || index >= lineCount) return;
    if (keep[index]) {
      if (override) reasons[index] = reason;
      return;
    }
    keep[index] = 1;
    reasons[index] = reason;
    size += rawLines[index].length + 1;
  }

  // Prompt-cache awareness: lock stable prefix lines untouched if requested.
  const stablePrefix = Math.max(0, Math.min(lineCount, Math.floor(options.stablePrefixLines ?? 0)));
  for (let i = 0; i < stablePrefix; i++) include(i, 3);

  const boundaryFraction = settings.boundary * (isFind || isGrep ? 0.7 : 1);
  const boundaryChars = text.length * boundaryFraction;
  const maxBoundaryLines = Math.max(1, Math.floor(lineCount * 0.2));
  let boundarySeen = 0;
  for (let i = 0, count = 0; i < lineCount && count < maxBoundaryLines && boundarySeen < boundaryChars; i++, count++) {
    include(i, 3);
    boundarySeen += rawLines[i].length + 1;
  }
  boundarySeen = 0;
  for (
    let i = lineCount - 1, count = 0;
    i >= 0 && count < maxBoundaryLines && boundarySeen < boundaryChars;
    i--, count++
  ) {
    include(i, 3);
    boundarySeen += rawLines[i].length + 1;
  }

  for (let i = 0; i < lineCount; i++) if (protectedLine[i]) include(i, 2, true);

  const requestedBudget =
    typeof options.budget === 'number' && Number.isFinite(options.budget)
      ? Math.max(0.15, Math.min(0.9, options.budget))
      : settings.budget;
  const adaptedBudget = Math.max(0.2, Math.min(0.82, requestedBudget - 0.18 * repeatedShare));
  const target = text.length * adaptedBudget;
  // The model already scores neighbours, so fixed context would only take room from better lines.
  let radius = learned ? 0 : settings.radius;
  if (isFind) radius = 0;
  else if (isGrep || isRead) radius = Math.max(1, radius);

  const order = Array.from({ length: lineCount }, (_, i) => i);
  order.sort((a, b) => scores[b] - scores[a] || a - b);
  let maxScore = 0;
  for (let i = 0; i < lineCount; i++) if (scores[i] > maxScore) maxScore = scores[i];

  const templateKept = new Map<string, number>();
  let minKeptNormScore = Infinity;
  const addSelected = (index: number, reason: 1 | 3): void => {
    if (keep[index]) return;
    include(index, reason);
    if (reason === 1) {
      const norm = maxScore > 0 ? Math.min(1, Math.max(0, scores[index] / maxScore)) : 0;
      if (norm < minKeptNormScore) minKeptNormScore = norm;
    }
    const entry = entries[index];
    if (entry.template && entry.templateCount >= 3 && !strongEvidence[index]) {
      templateKept.set(entry.template, (templateKept.get(entry.template) ?? 0) + 1);
    }
  };

  for (const index of order) {
    if (size >= target) break;
    if (keep[index]) continue;
    const entry = entries[index];
    if (entry.template && entry.templateCount >= 3 && !strongEvidence[index]) {
      if ((templateKept.get(entry.template) ?? 0) >= settings.templates) continue;
    }
    const start = Math.max(0, index - radius);
    const end = Math.min(lineCount - 1, index + radius);
    for (let i = start; i <= end; i++) addSelected(i, i === index ? 1 : 3);
  }

  // Keep enclosing scope boundaries for retained code lines so folds never leave dangling scopes.
  const prefix = new Int32Array(lineCount + 1);
  for (let i = 0; i < lineCount; i++) prefix[i + 1] = prefix[i] + (keep[i] ? 1 : 0);
  for (const scope of scopes) {
    if (scope.open === scope.close) continue;
    const end = scope.close < 0 ? lineCount - 1 : scope.close;
    if (scope.open + 1 > end) continue;
    const countInside = prefix[end + 1] - prefix[scope.open + 1];
    if (countInside > 0) {
      include(scope.open, 2);
      for (let i = scope.open - 1; i >= 0 && /^\s*@\w/.test(entries[i].text); i--) include(i, 2);
      if (scope.close >= 0) include(scope.close, 2);
    }
  }

  const rendered = renderFromKeepMask(rawLines, keep, text.includes('\r\n'));
  if (!rendered.omittedLines || rendered.output.length >= text.length * maxOutputRatio) {
    return passthroughResult(text, contentType, 'insufficient_savings', 'unranked_bypass', [], diagnosticsProtected);
  }

  const counts: FoldTraceCounts = { score: 0, structure: 0, context: 0, cut: 0 };
  const reasonChars = new Array<string>(lineCount);
  const quantizedScores = lineCount <= MAX_TRACE_SCORE_LINES ? new Array<number>(lineCount) : undefined;
  for (let i = 0; i < lineCount; i++) {
    const r = keep[i] ? reasons[i] : 0;
    reasonChars[i] = String(r);
    if (r === 1) counts.score++;
    else if (r === 2) counts.structure++;
    else if (r === 3) counts.context++;
    else counts.cut++;
    if (quantizedScores) {
      const norm = maxScore > 0 ? Math.min(1, Math.max(0, scores[i] / maxScore)) : 0;
      quantizedScores[i] = Math.round(norm * 100);
    }
  }
  const cutoff = Number.isFinite(minKeptNormScore) ? Number(minKeptNormScore.toFixed(2)) : 0;
  const trace: FoldTraceDraft = {
    budgetTargetChars: Math.round(target),
    budgetUsedChars: size,
    cutoff,
    counts,
    reasons: reasonChars.join(''),
    ...(quantizedScores ? { scores: quantizedScores } : {}),
  };

  const warnings: string[] = [];
  const partial = Boolean(options.nonExhaustive || isFind || isGrep);
  if (partial) {
    warnings.push('Filtered search view is not exhaustive; expand omitted ranges or refine query.');
  }

  return {
    folded: true,
    output: rendered.output,
    originalChars: text.length,
    outputChars: rendered.output.length,
    originalLines: lineCount,
    outputLines: rendered.outputLines,
    estimatedOriginalTokens: estimateTokens(text),
    estimatedOutputTokens: estimateTokens(rendered.output),
    keptRanges: rendered.keptRanges,
    omittedRanges: rendered.omittedRanges,
    diagnosticsProtected,
    partial,
    warnings,
    contentType,
    category: hasSemanticSignal ? 'scored' : 'lexical',
    trace,
  };
}

/**
 * Backward-compatible fold() API used by OMP extensions and scripts.
 * Returns undefined when the input is already folded, has too little signal, or
 * cannot be shortened enough.
 */
export function fold(
  text: string,
  query: string,
  tool: string,
  mode: 'conservative' | 'balanced' | 'aggressive',
  semantic?: number[],
): string | undefined {
  const result = foldDetailed(text, { query, tool, mode, semantic });
  return result.folded ? result.output : undefined;
}
