import { estimateTokens, morphMatchScore, splitWords } from './tokenizer.ts';
import {
  ANSI_RE,
  EXIT_OR_TRUNCATION_RE,
  buildProtectedMask,
  buildTraceDraftFromKeepMask,
  isAlreadyFoldedText,
  renderFromKeepMask,
  stripLinePrefix,
  templateOf,
} from './fold.ts';
import type { ContentType, FoldOptions, FoldResult } from './types.ts';

function buildQuerySet(query?: string): Set<string> {
  if (!query || !query.trim()) return new Set();
  return new Set(splitWords(query).filter(t => t.length >= 2));
}

function lineMatchesQuery(line: string, terms: Set<string>): boolean {
  if (!terms.size) return false;
  const lower = line.toLowerCase();
  const toks = splitWords(line);
  for (const term of terms) {
    if (lower.includes(term)) return true;
    for (const tok of toks) {
      if (morphMatchScore(term, tok) >= 0.7) return true;
    }
  }
  return false;
}

function finalizeKeepMask(
  text: string,
  rawLines: string[],
  keep: Uint8Array,
  contentType: ContentType,
  parserName: string,
  diagnosticsProtected: number,
  options: FoldOptions,
  extraWarnings: string[] = [],
  protectedMask?: Uint8Array,
): FoldResult | undefined {
  const stablePrefix = Math.max(0, Math.min(rawLines.length, Math.floor(options.stablePrefixLines ?? 0)));
  for (let i = 0; i < stablePrefix; i++) keep[i] = 1;
  if (options.forceKeepLines) {
    for (const idx of options.forceKeepLines) {
      if (idx >= 0 && idx < rawLines.length) keep[idx] = 1;
    }
  }
  const rendered = renderFromKeepMask(rawLines, keep, text.includes('\r\n'));
  const maxRatio = options.maxOutputRatio ?? 0.85;
  if (!rendered.omittedLines || rendered.output.length >= text.length * maxRatio) {
    return undefined;
  }
  const trace = buildTraceDraftFromKeepMask(
    rawLines,
    keep,
    protectedMask,
    Math.round(text.length * maxRatio),
  );
  const warnings = extraWarnings.slice();
  const partial = Boolean(options.nonExhaustive);
  if (partial) warnings.push('Filtered view is not exhaustive; expand omitted ranges for full detail.');
  return {
    folded: true,
    output: rendered.output,
    originalChars: text.length,
    outputChars: rendered.output.length,
    originalLines: rawLines.length,
    outputLines: rendered.outputLines,
    estimatedOriginalTokens: estimateTokens(text),
    estimatedOutputTokens: estimateTokens(rendered.output),
    keptRanges: rendered.keptRanges,
    omittedRanges: rendered.omittedRanges,
    diagnosticsProtected,
    partial,
    warnings,
    contentType,
    category: 'deterministic',
    parser: parserName,
    trace,
  };
}

function parseTestOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const clean = rawLines.map(r => stripLinePrefix(r.replace(/\r$/, '').replace(ANSI_RE, '')));
  const entries = clean.map(t => ({ text: t }));
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(entries);
  const queryTerms = buildQuerySet(options.query);
  const keep = new Uint8Array(rawLines.length);

  // Keep header & summary lines.
  const headKeep = Math.min(3, rawLines.length);
  const tailKeep = Math.min(6, rawLines.length);
  for (let i = 0; i < headKeep; i++) keep[i] = 1;
  for (let i = rawLines.length - tailKeep; i < rawLines.length; i++) keep[i] = 1;

  const summaryRe =
    /(?:^\s*(?:Test Files|Tests|Suites|Passed|Failed|Skipped|Duration|Time|Ran \d+ tests?|OK|FAILED|test result:|ℹ\s*(?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)|# (?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms))\b|^(?:PASS|ok)\s+\S+\s+\d|^\s*TOTAL\b)/i;

  for (let i = 0; i < rawLines.length; i++) {
    const line = clean[i];
    if (protectedMask[i] || EXIT_OR_TRUNCATION_RE.test(line) || summaryRe.test(line)) {
      keep[i] = 1;
      // Preserve 1 line of context around failures.
      if (protectedMask[i]) {
        if (i > 0) keep[i - 1] = 1;
        if (i + 1 < rawLines.length) keep[i + 1] = 1;
      }
      continue;
    }
    if (lineMatchesQuery(line, queryTerms)) {
      keep[i] = 1;
    }
  }

  // Never keep standalone passing test lines unless queried.
  return finalizeKeepMask(text, rawLines, keep, 'test', 'deterministic:test', diagnosticsProtected, options, [], protectedMask);
}

function parseBuildOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const clean = rawLines.map(r => stripLinePrefix(r.replace(/\r$/, '').replace(ANSI_RE, '')));
  const entries = clean.map(t => ({ text: t }));
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(entries);
  const queryTerms = buildQuerySet(options.query);
  const keep = new Uint8Array(rawLines.length);

  const headKeep = Math.min(2, rawLines.length);
  const tailKeep = Math.min(5, rawLines.length);
  for (let i = 0; i < headKeep; i++) keep[i] = 1;
  for (let i = rawLines.length - tailKeep; i < rawLines.length; i++) keep[i] = 1;

  const summaryRe =
    /(?:found \d+ error|compiled successfully|build succeeded|built in \d|finished\b.*\bprofile|total errors|warnings?\b|error summary|\d+ errors?, \d+ warnings?|\d+ passed)/i;
  const noisyProgressRe =
    /^\s*(?:Compiling|Checking|Downloading|Downloaded|Fetching|Resolving|Generating|Copying|Bundling|Transforming|Emitting|✓|ok\b|✔)\s+/i;

  for (let i = 0; i < rawLines.length; i++) {
    const line = clean[i];
    if (protectedMask[i] || EXIT_OR_TRUNCATION_RE.test(line) || summaryRe.test(line)) {
      keep[i] = 1;
      if (protectedMask[i] && i + 1 < rawLines.length && /^\s*(?:\d+\s*\||~|\^)/.test(clean[i + 1])) {
        keep[i + 1] = 1;
      }
      continue;
    }
    if (lineMatchesQuery(line, queryTerms)) {
      keep[i] = 1;
      continue;
    }
    if (noisyProgressRe.test(line)) {
      continue;
    }
  }

  return finalizeKeepMask(text, rawLines, keep, 'build', 'deterministic:build', diagnosticsProtected, options, [], protectedMask);
}

function parseLogOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const clean = rawLines.map(r => stripLinePrefix(r.replace(/\r$/, '').replace(ANSI_RE, '')));
  const entries = clean.map(t => ({ text: t }));
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(entries);
  const queryTerms = buildQuerySet(options.query);
  const keep = new Uint8Array(rawLines.length);

  const headKeep = Math.min(2, rawLines.length);
  const tailKeep = Math.min(3, rawLines.length);
  for (let i = 0; i < headKeep; i++) keep[i] = 1;
  for (let i = rawLines.length - tailKeep; i < rawLines.length; i++) keep[i] = 1;

  const templateCounts = new Map<string, number>();
  const templates = clean.map(t => {
    const tmpl = templateOf(t.replace(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s*/, ''));
    if (tmpl) templateCounts.set(tmpl, (templateCounts.get(tmpl) ?? 0) + 1);
    return tmpl;
  });
  const templateKept = new Map<string, number>();
  const maxPerTemplate = options.mode === 'conservative' ? 2 : options.mode === 'aggressive' ? 0 : 1;

  for (let i = 0; i < rawLines.length; i++) {
    const line = clean[i];
    if (protectedMask[i] || EXIT_OR_TRUNCATION_RE.test(line)) {
      keep[i] = 1;
      continue;
    }
    if (lineMatchesQuery(line, queryTerms)) {
      keep[i] = 1;
      continue;
    }
    const isNoiseLevel = /\b(?:INFO|DEBUG|TRACE)\b|\blevel=(?:info|debug|trace)\b/i.test(line);
    if (isNoiseLevel) {
      const tmpl = templates[i];
      if (tmpl && (templateCounts.get(tmpl) ?? 0) >= 3) {
        const kept = templateKept.get(tmpl) ?? 0;
        if (kept < maxPerTemplate) {
          keep[i] = 1;
          templateKept.set(tmpl, kept + 1);
        }
        continue;
      }
      if (options.mode === 'aggressive') continue;
      continue;
    }
    // Keep non-noise unmatched lines only if template is rare.
    const tmpl = templates[i];
    if (tmpl && (templateCounts.get(tmpl) ?? 0) <= 2) {
      keep[i] = 1;
    }
  }

  return finalizeKeepMask(text, rawLines, keep, 'log', 'deterministic:log', diagnosticsProtected, options, [], protectedMask);
}

function parseDiffOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const clean = rawLines.map(r => stripLinePrefix(r.replace(/\r$/, '').replace(ANSI_RE, '')));
  const { mask: protectedMask } = buildProtectedMask(clean.map(t => ({ text: t })));
  const keep = new Uint8Array(rawLines.length);
  const contextLines = options.mode === 'aggressive' ? 1 : options.mode === 'conservative' ? 3 : 2;
  const isMetaOrChange = (line: string) =>
    /^(?:diff --git |diff -u |diff -r |diff --cc |index |new file mode |deleted file mode |rename |copy |similarity |Binary files |--- |\+\+\+ |@@ |\+|-|\\)/.test(
      line,
    );

  let diagnosticsProtected = 0;
  for (let i = 0; i < rawLines.length; i++) {
    if (protectedMask[i]) {
      keep[i] = 1;
      diagnosticsProtected++;
    }
    if (isMetaOrChange(rawLines[i]) || EXIT_OR_TRUNCATION_RE.test(rawLines[i])) {
      keep[i] = 1;
      if (rawLines[i].startsWith('+') || rawLines[i].startsWith('-') || rawLines[i].startsWith('@@')) {
        diagnosticsProtected++;
      }
      for (let d = 1; d <= contextLines; d++) {
        if (i - d >= 0) keep[i - d] = 1;
        if (i + d < rawLines.length) keep[i + d] = 1;
      }
    }
  }
  return finalizeKeepMask(text, rawLines, keep, 'diff', 'deterministic:diff', diagnosticsProtected, options, [], protectedMask);
}

function summarizeJsonValue(value: unknown, queryTerms: Set<string>, depth = 0, maxDepth = 3): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const criticalRe = /(?:error|fail|warn|fatal|exception|panic)/i;
    const keptIndices = new Set<number>();
    const criticalIndices: number[] = [];
    const scoredMatches: Array<{ idx: number; score: number }> = [];

    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      const serialized = typeof item === 'string' ? item : JSON.stringify(item);
      if (criticalRe.test(serialized)) {
        criticalIndices.push(i);
        continue;
      }
      if (queryTerms.size) {
        const low = serialized.toLowerCase();
        let hits = 0;
        for (const t of queryTerms) if (low.includes(t)) hits++;
        if (hits > 0) scoredMatches.push({ idx: i, score: hits });
      }
    }

    // Always keep head (0, 1), tail, and critical error/warning items (capped at 50).
    if (value.length > 0) keptIndices.add(0);
    if (value.length > 1) keptIndices.add(1);
    if (value.length > 2) keptIndices.add(value.length - 1);
    for (const idx of criticalIndices.slice(0, 50)) keptIndices.add(idx);

    scoredMatches.sort((a, b) => b.score - a.score || a.idx - b.idx);
    for (const m of scoredMatches) {
      if (keptIndices.size >= 10 && criticalIndices.length < 10) break;
      if (keptIndices.size >= 53) break;
      if (m.score >= Math.max(1, Math.min(2, queryTerms.size))) keptIndices.add(m.idx);
    }

    const sorted = [...keptIndices].sort((a, b) => a - b);
    const keepItems = sorted.map(idx => {
      const item = value[idx];
      return depth >= maxDepth ? '[...]' : summarizeJsonValue(item, queryTerms, depth + 1, maxDepth);
    });
    const omitted = value.length - sorted.length;
    if (omitted > 0) keepItems.push(`[omitted ${omitted} array items]`);
    return keepItems;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  const out: Record<string, unknown> = {};
  let omittedKeys = 0;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const val = obj[key];
    const valStr = typeof val === 'string' ? val : JSON.stringify(val);
    const interesting =
      i < 4 ||
      /(?:error|err|fail|warn|status|code|message|msg|id|name|type|summary|total|exit|truncated)/i.test(key) ||
      /(?:error|fail|warn|fatal|exception)/i.test(valStr) ||
      lineMatchesQuery(key + ' ' + valStr, queryTerms);
    if (interesting) {
      out[key] = depth >= maxDepth ? (Array.isArray(val) ? `[array(${val.length})]` : typeof val === 'object' && val !== null ? '{...}' : val) : summarizeJsonValue(val, queryTerms, depth + 1, maxDepth);
    } else {
      omittedKeys++;
    }
  }
  if (omittedKeys > 0) out['__evkh_omitted_keys__'] = omittedKeys;
  return out;
}

function parseJsonOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const queryTerms = buildQuerySet(options.query);

  // Single-line minified JSON fast path.
  if (rawLines.length <= 3 && text.length >= 256) {
    try {
      const parsed = JSON.parse(text);
      const summarized = JSON.stringify(summarizeJsonValue(parsed, queryTerms), null, 2);
      const maxRatio = options.maxOutputRatio ?? 0.85;
      if (summarized.length < text.length * maxRatio) {
        return {
          folded: true,
          output: summarized,
          originalChars: text.length,
          outputChars: summarized.length,
          originalLines: rawLines.length,
          outputLines: summarized.split('\n').length,
          estimatedOriginalTokens: estimateTokens(text),
          estimatedOutputTokens: estimateTokens(summarized),
          keptRanges: [],
          omittedRanges: [{ start: 1, end: rawLines.length }],
          diagnosticsProtected: 0,
          partial: true,
          warnings: [
            'Minified JSON was structurally summarized; call evkh_expand(snapshot_id, 1, ' +
              rawLines.length +
              ') to recover verbatim JSON.',
          ],
          contentType: 'json',
          category: 'deterministic',
          parser: 'deterministic:json-minified',
        };
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  // Multi-line JSON or NDJSON: use 1-based line-mask so exact range expansion works verbatim.
  const keep = new Uint8Array(rawLines.length);
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(
    rawLines.map(t => ({ text: t })),
  );
  const headKeep = Math.min(3, rawLines.length);
  const tailKeep = Math.min(3, rawLines.length);
  for (let i = 0; i < headKeep; i++) keep[i] = 1;
  for (let i = rawLines.length - tailKeep; i < rawLines.length; i++) keep[i] = 1;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (
      protectedMask[i] ||
      EXIT_OR_TRUNCATION_RE.test(line) ||
      /"(?:error|errors|err|failed|failure|warning|warnings|status|exitCode|exit_code|message|summary|total|truncated)"\s*:/i.test(
        line,
      ) ||
      lineMatchesQuery(line, queryTerms)
    ) {
      keep[i] = 1;
      if (i > 0) keep[i - 1] = 1;
      if (i + 1 < rawLines.length) keep[i + 1] = 1;
    }
  }

  return finalizeKeepMask(text, rawLines, keep, 'json', 'deterministic:json', diagnosticsProtected, options, [], protectedMask);
}

function parseMarkdownOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const queryTerms = buildQuerySet(options.query);
  const keep = new Uint8Array(rawLines.length);
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(
    rawLines.map(t => ({ text: t })),
  );

  for (let i = 0; i < Math.min(3, rawLines.length); i++) keep[i] = 1;
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (/^#{1,6}\s+\S/.test(line) || protectedMask[i] || /^\s*>\s*\[!(?:WARNING|CAUTION|IMPORTANT)/i.test(line)) {
      keep[i] = 1;
      continue;
    }
    if (lineMatchesQuery(line, queryTerms)) {
      keep[i] = 1;
      if (i > 0) keep[i - 1] = 1;
      if (i + 1 < rawLines.length) keep[i + 1] = 1;
    }
  }

  return finalizeKeepMask(
    text,
    rawLines,
    keep,
    'markdown',
    'deterministic:markdown',
    diagnosticsProtected,
    options,
    [],
    protectedMask,
  );
}

function parseGitOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const clean = rawLines.map(r => stripLinePrefix(r.replace(/\r$/, '').replace(ANSI_RE, '')));
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(
    clean.map(t => ({ text: t })),
  );
  const queryTerms = buildQuerySet(options.query);
  const keep = new Uint8Array(rawLines.length);

  let inUntracked = false;
  let untrackedKept = 0;
  const maxUntracked = options.mode === 'conservative' ? 12 : options.mode === 'aggressive' ? 3 : 5;
  const isLogFormat = clean.filter(l => /^commit [a-f0-9]{7,40}\b/.test(l.trim())).length >= 2;

  for (let i = 0; i < Math.min(3, rawLines.length); i++) keep[i] = 1;
  for (let i = Math.max(0, rawLines.length - 2); i < rawLines.length; i++) keep[i] = 1;

  for (let i = 0; i < rawLines.length; i++) {
    const line = clean[i];
    const trimmed = line.trim();
    if (protectedMask[i] || EXIT_OR_TRUNCATION_RE.test(line) || lineMatchesQuery(line, queryTerms)) {
      keep[i] = 1;
      continue;
    }
    if (/^On branch |^Your branch |^Changes (?:to be committed|not staged)|^Unmerged paths:|^\s*(?:UU|AA|DD|DU|UD|AU|UA)\s+|\bboth (?:modified|added|deleted):|\bconflict\b/i.test(trimmed)) {
      keep[i] = 1;
      inUntracked = false;
      continue;
    }
    if (/^Untracked files:/i.test(trimmed)) {
      keep[i] = 1;
      inUntracked = true;
      continue;
    }
    if (inUntracked) {
      if (!trimmed || /^\(use "git add/.test(trimmed)) {
        keep[i] = 1;
        continue;
      }
      if (untrackedKept < maxUntracked) {
        keep[i] = 1;
        untrackedKept++;
      }
      continue;
    }
    if (isLogFormat) {
      // Keep commit hash, Author, Date, and first non-empty subject line.
      if (/^(?:commit [a-f0-9]{7,40}|Author:|Date:|Merge:)/.test(trimmed)) {
        keep[i] = 1;
        if (/^Date:/.test(trimmed)) {
          let next = i + 1;
          while (next < rawLines.length && !clean[next].trim()) next++;
          if (next < rawLines.length) keep[next] = 1;
        }
      }
      continue;
    }
    // Keep staged/modified entries in git status.
    if (/^(?:modified|new file|deleted|renamed|copied|typechange):/i.test(trimmed) || /^[MADRCU?]{1,2}\s+\S/.test(line)) {
      keep[i] = 1;
    }
  }

  return finalizeKeepMask(text, rawLines, keep, 'git', 'deterministic:git', diagnosticsProtected, options, [], protectedMask);
}

function parsePkgOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const clean = rawLines.map(r => stripLinePrefix(r.replace(/\r$/, '').replace(ANSI_RE, '')));
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(
    clean.map(t => ({ text: t })),
  );
  const queryTerms = buildQuerySet(options.query);
  const keep = new Uint8Array(rawLines.length);

  for (let i = 0; i < Math.min(2, rawLines.length); i++) keep[i] = 1;
  for (let i = Math.max(0, rawLines.length - 5); i < rawLines.length; i++) keep[i] = 1;

  const keepRe =
    /(?:ERR!|ERESOLVE|EACCES|ENOENT|ETIMEDOUT|peer dep|conflict|vulnerabilit|\baudit\b|\badded \d+ package|\bremoved \d+ package|\bchanged \d+ package|\bup to date\b|Successfully installed|Lockfile|deprecated|\bWARN\b|\bwarning\b|\berror\b|Could not resolve)/i;
  const noiseRe =
    /^\s*(?:Downloading|Fetching|Extracting|Collecting|Using cached|Progress:|Resolving deltas|http fetch GET \d+|timing |sill |verb |idealTree|reify:)/i;

  for (let i = 0; i < rawLines.length; i++) {
    const line = clean[i];
    if (protectedMask[i] || EXIT_OR_TRUNCATION_RE.test(line) || keepRe.test(line) || lineMatchesQuery(line, queryTerms)) {
      keep[i] = 1;
      continue;
    }
    if (noiseRe.test(line)) continue;
  }

  return finalizeKeepMask(text, rawLines, keep, 'pkg', 'deterministic:pkg', diagnosticsProtected, options, [], protectedMask);
}

function parseDockerOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const clean = rawLines.map(r => stripLinePrefix(r.replace(/\r$/, '').replace(ANSI_RE, '')));
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(
    clean.map(t => ({ text: t })),
  );
  const queryTerms = buildQuerySet(options.query);
  const keep = new Uint8Array(rawLines.length);

  for (let i = 0; i < Math.min(2, rawLines.length); i++) keep[i] = 1;
  for (let i = Math.max(0, rawLines.length - 5); i < rawLines.length; i++) keep[i] = 1;

  const keepRe =
    /(?:\bERROR\b|\bFAILED\b|did not complete successfully|exit code:?\s*\d+|naming to |writing image sha256:|Successfully (?:built|tagged)|exporting manifest)/i;
  const noiseRe =
    /(?:\bCACHED\b|\btransferring context\b|\btransferring dockerfile\b|\bDownloading\b|\bExtracting\b|\bPulling fs layer\b|\bWaiting\b|\bVerifying Checksum\b|\bDownload complete\b|\bPull complete\b|\bDONE \d+\.\d+s)/i;

  for (let i = 0; i < rawLines.length; i++) {
    const line = clean[i];
    if (protectedMask[i] || EXIT_OR_TRUNCATION_RE.test(line) || keepRe.test(line) || lineMatchesQuery(line, queryTerms)) {
      keep[i] = 1;
      if (/(?:\bERROR\b|\bFAILED\b|did not complete successfully)/i.test(line) && i > 0) keep[i - 1] = 1;
      continue;
    }
    if (noiseRe.test(line)) continue;
  }

  return finalizeKeepMask(text, rawLines, keep, 'docker', 'deterministic:docker', diagnosticsProtected, options, [], protectedMask);
}

function parseK8sOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const clean = rawLines.map(r => stripLinePrefix(r.replace(/\r$/, '').replace(ANSI_RE, '')));
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(
    clean.map(t => ({ text: t })),
  );
  const queryTerms = buildQuerySet(options.query);
  const keep = new Uint8Array(rawLines.length);

  // Preserve table header row.
  for (let i = 0; i < Math.min(2, rawLines.length); i++) keep[i] = 1;
  for (let i = Math.max(0, rawLines.length - 2); i < rawLines.length; i++) keep[i] = 1;

  const unhealthyRe =
    /\b(?:CrashLoopBackOff|ImagePullBackOff|ErrImagePull|OOMKilled|Error|Evicted|Failed|Pending|Unknown|Terminating|Init:\d+\/\d+|CreateContainerConfigError|Warning|BackOff|Unhealthy|NotReady|FailedScheduling|FailedMount)\b/;
  const healthyRe = /\b(?:Running|Completed|Succeeded|Normal|Ready)\b/;

  for (let i = 0; i < rawLines.length; i++) {
    const line = clean[i];
    if (
      protectedMask[i] ||
      EXIT_OR_TRUNCATION_RE.test(line) ||
      unhealthyRe.test(line) ||
      lineMatchesQuery(line, queryTerms)
    ) {
      keep[i] = 1;
      continue;
    }
    if (healthyRe.test(line)) continue;
  }

  return finalizeKeepMask(text, rawLines, keep, 'k8s', 'deterministic:k8s', diagnosticsProtected, options, [], protectedMask);
}

function parseTerraformOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const clean = rawLines.map(r => stripLinePrefix(r.replace(/\r$/, '').replace(ANSI_RE, '')));
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(
    clean.map(t => ({ text: t })),
  );
  const queryTerms = buildQuerySet(options.query);
  const keep = new Uint8Array(rawLines.length);

  for (let i = 0; i < Math.min(2, rawLines.length); i++) keep[i] = 1;
  for (let i = Math.max(0, rawLines.length - 5); i < rawLines.length; i++) keep[i] = 1;

  const keepRe =
    /^(?:#\s+\S+\s+(?:will be (?:created|updated|destroyed|replaced)|must be replaced)|[~+-]\s|-\/\+|<=|Plan:|Apply complete!|Destroy complete!|Error:|Warning:|[╷│╵])|\bmust be replaced\b/i;
  const noiseRe = /^(?:Refreshing state\.\.\.|Reading\.\.\.|Read complete after|Acquiring state lock\.|Releasing state lock\.|\.\.\.)/i;

  for (let i = 0; i < rawLines.length; i++) {
    const line = clean[i];
    const trimmed = line.trim();
    if (protectedMask[i] || EXIT_OR_TRUNCATION_RE.test(line) || keepRe.test(trimmed) || lineMatchesQuery(line, queryTerms)) {
      keep[i] = 1;
      continue;
    }
    if (noiseRe.test(trimmed)) continue;
  }

  return finalizeKeepMask(text, rawLines, keep, 'terraform', 'deterministic:terraform', diagnosticsProtected, options, [], protectedMask);
}

function parseGhOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const clean = rawLines.map(r => stripLinePrefix(r.replace(/\r$/, '').replace(ANSI_RE, '')));
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(
    clean.map(t => ({ text: t })),
  );
  const queryTerms = buildQuerySet(options.query);
  const keep = new Uint8Array(rawLines.length);

  for (let i = 0; i < Math.min(3, rawLines.length); i++) keep[i] = 1;
  for (let i = Math.max(0, rawLines.length - 4); i < rawLines.length; i++) keep[i] = 1;

  const keepRe =
    /(?:^##\[(?:error|warning)\]|^::(?:error|warning)\b|\bfail(?:ed|ure)?\b|✗|×|\bERROR\b|^(?:title|state|url|mergeable|checks?):|^X\s+)/i;
  const noiseRe = /(?:^##\[(?:group|endgroup)\]|^pass\t|^skipping\t|^Run actions\/checkout|^Post job cleanup)/i;

  for (let i = 0; i < rawLines.length; i++) {
    const line = clean[i];
    const trimmed = line.trim();
    if (protectedMask[i] || EXIT_OR_TRUNCATION_RE.test(line) || keepRe.test(trimmed) || lineMatchesQuery(line, queryTerms)) {
      keep[i] = 1;
      continue;
    }
    if (noiseRe.test(trimmed)) continue;
  }

  return finalizeKeepMask(text, rawLines, keep, 'gh', 'deterministic:gh', diagnosticsProtected, options, [], protectedMask);
}

function parseSqlOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const clean = rawLines.map(r => stripLinePrefix(r.replace(/\r$/, '').replace(ANSI_RE, '')));
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(
    clean.map(t => ({ text: t })),
  );
  const queryTerms = buildQuerySet(options.query);
  const keep = new Uint8Array(rawLines.length);

  const isAsciiTable = clean.length >= 3 && /\|/.test(clean[0]) && /^[-+]+\+[-+]+$/.test(clean[1].trim());
  const headKeep = Math.min(isAsciiTable ? 3 : 2, rawLines.length);
  for (let i = 0; i < headKeep; i++) keep[i] = 1;
  for (let i = Math.max(0, rawLines.length - 4); i < rawLines.length; i++) keep[i] = 1;

  const keepRe =
    /^(?:ERROR:|FATAL:|WARNING:|DETAIL:|HINT:|LINE \d+:|CONTEXT:|STATEMENT:|ALTER TABLE\b|CREATE (?:TABLE|INDEX|VIEW|FUNCTION)\b|DROP \w+|Migration\b|\(\d+ rows?\)$)/i;

  for (let i = 0; i < rawLines.length; i++) {
    const line = clean[i];
    const trimmed = line.trim();
    if (protectedMask[i] || EXIT_OR_TRUNCATION_RE.test(line) || keepRe.test(trimmed) || lineMatchesQuery(line, queryTerms)) {
      keep[i] = 1;
    }
  }

  return finalizeKeepMask(text, rawLines, keep, 'sql', 'deterministic:sql', diagnosticsProtected, options, [], protectedMask);
}

function parseCloudOutput(text: string, rawLines: string[], options: FoldOptions): FoldResult | undefined {
  const clean = rawLines.map(r => stripLinePrefix(r.replace(/\r$/, '').replace(ANSI_RE, '')));
  const { mask: protectedMask, count: diagnosticsProtected } = buildProtectedMask(
    clean.map(t => ({ text: t })),
  );
  const queryTerms = buildQuerySet(options.query);
  const keep = new Uint8Array(rawLines.length);

  for (let i = 0; i < Math.min(2, rawLines.length); i++) keep[i] = 1;
  for (let i = Math.max(0, rawLines.length - 5); i < rawLines.length; i++) keep[i] = 1;

  const keepRe =
    /(?:\bERROR\b|\bFAILED\b|\bROLLBACK_\w+|\b\w+_FAILED\b|\bAccessDenied\b|\bThrottlingException\b|\bClientError\b|\bWarning\b|https?:\/\/\S+|\b(?:deployment|version|revision)\s*(?:id)?\s*[:=]\s*\S+)/i;
  const noiseRe = /(?:\bCREATE_COMPLETE\b|\bUPDATE_COMPLETE\b|\bDELETE_COMPLETE\b|\bUPLOAD(?:ING|ED)\b|\bPreparing\b|\bPushing layer\b)/i;

  for (let i = 0; i < rawLines.length; i++) {
    const line = clean[i];
    if (protectedMask[i] || EXIT_OR_TRUNCATION_RE.test(line) || keepRe.test(line) || lineMatchesQuery(line, queryTerms)) {
      keep[i] = 1;
      continue;
    }
    if (noiseRe.test(line)) continue;
  }

  return finalizeKeepMask(text, rawLines, keep, 'cloud', 'deterministic:cloud', diagnosticsProtected, options, [], protectedMask);
}

/**
 * Attempt a fast, deterministic, zero-inference format-specific fold.
 * Returns undefined if the content type has no deterministic parser or
 * if the parser did not reduce output enough.
 */
export function parseDeterministic(
  text: string,
  contentType: ContentType,
  options: FoldOptions = {},
): FoldResult | undefined {
  if (!text || isAlreadyFoldedText(text)) return undefined;
  const rawLines = text.split('\n');
  if (rawLines.length < (options.minLines ?? 6) && contentType !== 'json') return undefined;

  switch (contentType) {
    case 'test':
      return parseTestOutput(text, rawLines, options);
    case 'build':
      return parseBuildOutput(text, rawLines, options);
    case 'git':
      return parseGitOutput(text, rawLines, options);
    case 'pkg':
      return parsePkgOutput(text, rawLines, options);
    case 'docker':
      return parseDockerOutput(text, rawLines, options);
    case 'k8s':
      return parseK8sOutput(text, rawLines, options);
    case 'terraform':
      return parseTerraformOutput(text, rawLines, options);
    case 'gh':
      return parseGhOutput(text, rawLines, options);
    case 'sql':
      return parseSqlOutput(text, rawLines, options);
    case 'cloud':
      return parseCloudOutput(text, rawLines, options);
    case 'log':
      return parseLogOutput(text, rawLines, options);
    case 'diff':
      return parseDiffOutput(text, rawLines, options);
    case 'json':
      return parseJsonOutput(text, rawLines, options);
    case 'markdown':
      return parseMarkdownOutput(text, rawLines, options);
    default:
      return undefined;
  }
}
