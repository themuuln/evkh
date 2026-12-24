import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AccountingLedger } from './accounting.ts';
import { searchArtifacts, type ArtifactSearchOptions } from './artifacts.ts';
import { foldDetailed, isAlreadyFoldedText, passthroughResult } from './fold.ts';
import { tryIncrementalRead } from './incremental.ts';
import { Semaphore, measureExecution } from './limits.ts';
import { extractOutline, formatOutline, type OutlineOptions, type OutlineResult } from './outline.ts';
import { parseDeterministic } from './parsers.ts';
import { classifyContent } from './router.ts';
import { HybridScorer } from './scorer.ts';
import {
  DEFAULT_EXCLUDED_DIRS,
  WorkspaceSecurityError,
  compileSafeRegExp,
  detectSecretContent,
  isBinaryBuffer,
  isSecretPath,
  maskSecretItems,
  resolveSafeWorkspacePath,
  resolveWorkspaceRoots,
} from './security.ts';
import { SnapshotStore, sha256Hex } from './store.ts';
import {
  formatSymbolLookup,
  lookupWorkspaceSymbols,
  type SymbolLookupOptions,
  type SymbolLookupResult,
} from './symbols.ts';
import { countOmittedLines, formatCompactCount, formatFoldReport } from './report.ts';
import { estimateTokens } from './tokenizer.ts';
import type {
  AccountingSummary,
  ArtifactSearchResult,
  ContentType,
  ExpandResult,
  FoldMode,
  FoldResult,
  PipelineOptions,
  ProcessTextOptions,
  ReadFileOptions,
  SearchWorkspaceOptions,
  SnapshotMeta,
} from './types.ts';

const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB
const DEFAULT_SHORT_CHARS = 512;
const DEFAULT_SHORT_LINES = 12;

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE_STAR::/g, '.*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`(?:^|/)${escaped}$`, 'i');
}

function deterministicHoldoutPick(text: string, rate: number): boolean {
  if (rate <= 0) return false;
  if (rate >= 1) return true;
  const hash = sha256Hex(text).slice(0, 8);
  const ratio = parseInt(hash, 16) / 0xffffffff;
  return ratio < rate;
}

export class EvkhEngine {
  readonly workspaceRoots: string[];
  readonly sessionId: string;
  readonly mode: FoldMode;
  readonly store: SnapshotStore;
  readonly ledger: AccountingLedger;
  readonly scorer: HybridScorer;
  private readonly pipelineSemaphore: Semaphore;
  private readonly maxFileBytes: number;
  private readonly holdoutRate: number;
  private readonly shadow: boolean;
  private readonly allowSecretCaching: boolean;
  private readonly minShortBypassChars: number;
  private readonly minShortBypassLines: number;
  private readonly incrementalEnabled: boolean;

  constructor(options: PipelineOptions = {}) {
    this.workspaceRoots = resolveWorkspaceRoots(options.workspaceRoots);
    this.sessionId = options.sessionId || 'default';
    this.mode = options.mode ?? 'balanced';
    this.store = new SnapshotStore({
      storeDir: options.storeDir,
      workspaceRoot: this.workspaceRoots[0],
      sessionId: this.sessionId,
      ttlMs: options.ttlMs,
      maxEntries: options.maxStoreEntries,
      maxBytes: options.maxStoreBytes,
    });
    const ledgerPath = options.persistLedger ? (options.ledgerPath ?? join(this.store.sessionDir, 'ledger.jsonl')) : options.ledgerPath;
    this.ledger = new AccountingLedger(ledgerPath);

    // `/v1/spotlight` speaks the omp contract: keyed questions in, keyed answers out.
    const spotlightContract = /\/v1\/spotlight\/?(?:\?|$)/.test(options.scorerUrl ?? '');
    let neuralFn = options.scorerFn;
    if (!neuralFn && options.scorerMode === 'hybrid' && options.scorerUrl) {
      const fetchFn = options.fetchImpl ?? fetch;
      const url = options.scorerUrl;
      neuralFn = async (items, questions, source) => {
        const res = await fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            spotlightContract
              ? {
                  items,
                  questions: Object.fromEntries(questions.map((q, i) => [`q${i}`, q])),
                  state: { intent: questions[0] },
                  source,
                }
              : { items, questions, source },
          ),
          signal: AbortSignal.timeout(options.neuralTimeoutMs ?? 1500),
        });
        if (!res.ok) throw new Error(`scorer returned HTTP ${res.status}`);
        const json = (await res.json()) as {
          scores?: number[][];
          answers?: Record<string, { scores?: number[] }>;
        };
        if (!spotlightContract) return json.scores;
        return questions.map((_, i) => json.answers?.[`q${i}`]?.scores ?? []);
      };
    }
    if (neuralFn) {
      const send = neuralFn;
      neuralFn = (items, questions, source) =>
        send(maskSecretItems(items), maskSecretItems(questions), source && maskSecretItems([source])[0]);
    }

    this.scorer = new HybridScorer({
      mode: options.scorerMode ?? 'lexical',
      maxNeuralConcurrency: options.maxNeuralConcurrency ?? 1,
      neuralTimeoutMs: options.neuralTimeoutMs ?? 1500,
      neuralThresholdLines: options.neuralThresholdLines ?? 40,
      // Spotlight servers rank a line in the context of the whole output, so they need every line.
      neuralMaxLines: spotlightContract ? Infinity : undefined,
      neuralFn,
    });
    this.pipelineSemaphore = new Semaphore(options.maxPipelineConcurrency ?? 8, 16);
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.holdoutRate = Math.max(0, Math.min(1, options.holdoutRate ?? 0));
    this.shadow = Boolean(options.shadow);
    this.allowSecretCaching = Boolean(options.allowSecretCaching);
    this.minShortBypassChars = options.minShortBypassChars ?? DEFAULT_SHORT_CHARS;
    this.minShortBypassLines = options.minShortBypassLines ?? DEFAULT_SHORT_LINES;
    this.incrementalEnabled = options.incremental ?? true;
  }

  private buildHeader(
    snapshotId: string,
    result: FoldResult,
    sourceLabel?: string,
    exitCode?: number,
    finalOutputChars?: number,
    finalEstTokens?: number,
  ): string {
    const parts: string[] = [];
    if (finalOutputChars !== undefined && finalEstTokens !== undefined) {
      const pct =
        result.originalChars > 0
          ? Math.round(((result.originalChars - finalOutputChars) / result.originalChars) * 100)
          : 0;
      const savedTok = Math.max(0, result.estimatedOriginalTokens - finalEstTokens);
      parts.push(
        `evkh: ${formatCompactCount(result.originalChars)}→${formatCompactCount(finalOutputChars)} chars (-${pct}%, ~${formatCompactCount(savedTok)} est. tok saved)`,
      );
      parts.push(`snap=${snapshotId}`);
    } else {
      parts.push(`evkh: snapshot=${snapshotId}`);
    }
    if (sourceLabel) parts.push(`source=${sourceLabel}`);
    parts.push(`lines=${result.originalLines}`);
    if (exitCode !== undefined) parts.push(`exit=${exitCode}`);
    if (result.partial) parts.push('partial=true');
    if (result.omittedRanges.length) {
      parts.push('expand via evkh_expand');
    }
    return `[${parts.join(' | ')}]`;
  }

  private recordResult(
    result: FoldResult,
    tool: string,
    latencyMs: number,
    cpuMs: number,
    rssBytes: number,
    extras: {
      hypChars?: number;
      hypTokens?: number;
      fallback?: boolean;
      error?: string;
      exitCode?: number;
      sourcePath?: string;
      cutLines?: number;
    } = {},
  ): void {
    this.ledger.record({
      timestamp: Date.now(),
      workspaceId: this.store.workspaceId,
      sessionId: this.store.sessionId,
      category: result.category,
      contentType: result.contentType,
      tool,
      originalChars: result.originalChars,
      outputChars: result.outputChars,
      estimatedOriginalTokens: result.estimatedOriginalTokens,
      estimatedOutputTokens: result.estimatedOutputTokens,
      hypotheticalSavedChars: extras.hypChars ?? 0,
      hypotheticalSavedTokens: extras.hypTokens ?? 0,
      latencyMs,
      cpuMs,
      rssBytes,
      bypassReason: result.bypassReason,
      fallback: extras.fallback,
      error: extras.error,
      snapshotId: result.snapshotId,
      exitCode: extras.exitCode,
      sourcePath: extras.sourcePath,
      cutLines: extras.cutLines,
    });
  }

  async processText(text: string, options: ProcessTextOptions = {}): Promise<FoldResult> {
    const tool = options.tool ?? 'text';
    const contentTypeHint: ContentType = classifyContent(text ?? '', {
      tool,
      sourcePath: options.sourcePath,
      command: options.query,
    });

    const measured = await measureExecution<{
      result: FoldResult;
      fallback: boolean;
      hypChars?: number;
      hypTokens?: number;
      error?: string;
    }>(async () => {
      if (typeof text !== 'string') {
        return {
          result: passthroughResult('', contentTypeHint, 'invalid_input', 'failed_bypass', ['Input must be a string.']),
          fallback: false,
        };
      }
      if (options.full) {
        return { result: passthroughResult(text, contentTypeHint, 'full_requested'), fallback: false };
      }
      if (options.isError && tool !== 'bash' && tool !== 'shell' && tool !== 'test' && tool !== 'build') {
        return { result: passthroughResult(text, contentTypeHint, 'non_bash_error'), fallback: false };
      }
      if (isAlreadyFoldedText(text)) {
        return {
          result: passthroughResult(text, contentTypeHint, 'already_folded', 'unranked_bypass', [
            'Already folded; skipped to prevent double compression.',
          ]),
          fallback: false,
        };
      }
      const lineCount = text ? text.split('\n').length : 0;
      const minChars = options.minChars ?? this.minShortBypassChars;
      const minLines = options.minLines ?? this.minShortBypassLines;
      const isMinifiedJson = contentTypeHint === 'json' && lineCount <= 3 && text.length >= Math.max(256, minChars);
      if (!isMinifiedJson && (text.length < minChars || lineCount < minLines)) {
        return { result: passthroughResult(text, contentTypeHint, 'short_input'), fallback: false };
      }

      const secretDetected = detectSecretContent(text);
      const canCache = options.allowCache !== false && (!secretDetected || this.allowSecretCaching);

      try {
        return await this.pipelineSemaphore.run(async () => {
          const mode = options.mode ?? this.mode;
          const foldOpts = { ...options, mode, minChars: 1, minLines: 1 };

          // Step 2: Deterministic fast-path parser for known formats.
          let candidate = parseDeterministic(text, contentTypeHint, foldOpts);
          let fallback = false;
          let fallbackReason: string | undefined;

          // Step 3: Lexical / optional hybrid neural scoring when deterministic parser skipped.
          if (!candidate) {
            let semantic = options.semantic;
            let usedNeural = false;
            if (!semantic && this.scorer.mode === 'hybrid' && options.query && options.query.trim()) {
              const scored = await this.scorer.score(text.split('\n'), [options.query], options.sourcePath);
              fallback = scored.fallback;
              fallbackReason = scored.fallbackReason;
              if (scored.backend === 'hybrid') {
                semantic = scored.itemScores;
                usedNeural = true;
              }
            }
            const folded = foldDetailed(text, { ...foldOpts, semantic });
            if (fallbackReason) {
              folded.warnings = [...folded.warnings, `Neural scorer unavailable (${fallbackReason}); used lexical ranking.`];
            }
            if (folded.folded) {
              candidate = {
                ...folded,
                contentType: contentTypeHint,
                category: usedNeural ? 'scored' : folded.category,
              };
            } else {
              return {
                result: { ...folded, contentType: contentTypeHint },
                fallback,
                error: fallbackReason,
              };
            }
          }

          if (!candidate || !candidate.folded) {
            return {
              result: passthroughResult(text, contentTypeHint, 'insufficient_savings'),
              fallback,
            };
          }

          // Holdout / shadow evaluation: return raw output, record hypothetical savings separately.
          if (this.shadow || deterministicHoldoutPick(text, this.holdoutRate)) {
            const hypChars = Math.max(0, candidate.originalChars - candidate.outputChars);
            const hypTokens = Math.max(0, candidate.estimatedOriginalTokens - candidate.estimatedOutputTokens);
            return {
              result: passthroughResult(
                text,
                contentTypeHint,
                'holdout',
                'held_out',
                this.shadow ? ['Shadow mode: raw output returned; hypothetical savings recorded separately.'] : [],
                candidate.diagnosticsProtected,
              ),
              hypChars,
              hypTokens,
              fallback,
            };
          }

          // Ensure header + immutable snapshot persistence so omitted ranges are always recoverable.
          if (secretDetected && !this.allowSecretCaching) {
            return {
              result: passthroughResult(
                text,
                contentTypeHint,
                'secret_content',
                'unranked_bypass',
                ['Potential secret detected; skipped snapshot caching and passed output through verbatim.'],
              ),
              fallback,
            };
          }

          let snapshotId: string | undefined;
          let header: string | undefined;
          if (canCache) {
            const meta = this.store.save({
              text,
              contentType: contentTypeHint,
              tool,
              sourcePath: options.sourcePath,
            });
            snapshotId = meta.id;
            const provisionalHeader = this.buildHeader(
              snapshotId,
              candidate,
              options.sourcePath,
              options.exitCode,
              candidate.output.length + 120,
              estimateTokens(candidate.output) + 30,
            );
            const provisionalText = `${provisionalHeader}\n${candidate.output}`;
            header = this.buildHeader(
              snapshotId,
              candidate,
              options.sourcePath,
              options.exitCode,
              provisionalText.length,
              estimateTokens(provisionalText),
            );
          } else if (options.exitCode !== undefined) {
            header = `[evkh: exit=${options.exitCode}]`;
          }

          const finalOutput = header ? `${header}\n${candidate.output}` : candidate.output;
          if (finalOutput.length >= text.length) {
            return {
              result: passthroughResult(text, contentTypeHint, 'insufficient_savings', 'unranked_bypass', [], candidate.diagnosticsProtected),
              fallback,
            };
          }

          const finalOutputLines = finalOutput.split('\n').length;
          const finalEstTokens = estimateTokens(finalOutput);
          const cutLines = countOmittedLines(candidate.omittedRanges, candidate.originalLines, finalOutputLines);
          if (snapshotId && candidate.trace) {
            this.store.saveTrace(snapshotId, {
              version: 1,
              snapshotId,
              tool,
              category: candidate.category,
              parser: candidate.parser,
              sourcePath: options.sourcePath,
              query: options.query,
              originalChars: candidate.originalChars,
              outputChars: finalOutput.length,
              estimatedOriginalTokens: candidate.estimatedOriginalTokens,
              estimatedOutputTokens: finalEstTokens,
              originalLines: candidate.originalLines,
              outputLines: finalOutputLines,
              ...candidate.trace,
              foldedOutput: finalOutput,
              createdAt: Date.now(),
            });
          }
          const report = formatFoldReport({
            tool,
            originalChars: candidate.originalChars,
            outputChars: finalOutput.length,
            estimatedOriginalTokens: candidate.estimatedOriginalTokens,
            estimatedOutputTokens: finalEstTokens,
            cutLines,
            snapshotId,
            sourcePath: options.sourcePath,
            parser: candidate.parser,
            exitCode: options.exitCode,
            folded: true,
          });
          const { trace: _trace, ...cleanCandidate } = candidate;

          return {
            result: {
              ...cleanCandidate,
              output: finalOutput,
              outputChars: finalOutput.length,
              outputLines: finalOutputLines,
              estimatedOutputTokens: finalEstTokens,
              snapshotId,
              header,
              report,
            },
            fallback,
            error: fallbackReason,
          };
        }, options.exitCode !== undefined ? 2000 : 1500);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isLimit = err instanceof Error && err.name === 'SemaphoreLimitError';
        return {
          result: passthroughResult(
            text,
            contentTypeHint,
            isLimit ? 'concurrency_limit' : 'internal_error',
            'failed_bypass',
            [`evkh bypassed on failure: ${msg}`],
          ),
          fallback: true,
          error: msg,
        };
      }
    });

    const out = measured.value;
    const cutLines = out.result.folded
      ? countOmittedLines(out.result.omittedRanges, out.result.originalLines, out.result.outputLines)
      : 0;
    this.recordResult(out.result, tool, measured.latencyMs, measured.cpuMs, measured.rssBytes, {
      hypChars: out.hypChars,
      hypTokens: out.hypTokens,
      fallback: out.fallback,
      error: out.error,
      exitCode: options.exitCode,
      sourcePath: options.sourcePath,
      cutLines,
    });
    return out.result;
  }

  async readFile(targetPath: string, options: ReadFileOptions = {}): Promise<FoldResult> {
    const resolved = resolveSafeWorkspacePath(targetPath, this.workspaceRoots);
    const stat = statSync(resolved.canonicalPath);
    if (!stat.isFile()) {
      throw new WorkspaceSecurityError('invalid_path', `Not a regular file: ${resolved.relativePath}`, resolved.relativePath);
    }
    if (stat.size > this.maxFileBytes) {
      throw new WorkspaceSecurityError(
        'file_too_large',
        `File exceeds maxFileBytes (${stat.size} > ${this.maxFileBytes}): ${resolved.relativePath}`,
        resolved.relativePath,
      );
    }
    const buf = readFileSync(resolved.canonicalPath);
    if (isBinaryBuffer(buf)) {
      throw new WorkspaceSecurityError(
        'binary_file',
        `Binary file skipped: ${resolved.relativePath}`,
        resolved.relativePath,
      );
    }

    const text = buf.toString('utf8');
    const digest = sha256Hex(text);
    const contentType = classifyContent(text, { tool: 'read', sourcePath: resolved.relativePath });

    // Full read bypasses folding & incremental diff, but still snapshots for future diffs unless secret.
    if (options.full) {
      const measured = await measureExecution(() => {
        if (!detectSecretContent(text) || this.allowSecretCaching) {
          this.store.save({
            text,
            contentType,
            tool: 'read',
            sourcePath: resolved.canonicalPath,
            sourceDigest: digest,
            sourceMtimeMs: stat.mtimeMs,
          });
        }
        return passthroughResult(text, contentType, 'full_requested');
      });
      this.recordResult(measured.value, 'read', measured.latencyMs, measured.cpuMs, measured.rssBytes);
      return measured.value;
    }

    // Incremental read / diff-on-reread when prior snapshot exists.
    if ((options.incremental ?? this.incrementalEnabled) && !this.shadow) {
      const measured = await measureExecution(() =>
        tryIncrementalRead(
          this.store,
          resolved.canonicalPath,
          resolved.relativePath,
          text,
          digest,
          stat.mtimeMs,
          contentType,
        ),
      );
      if (measured.value) {
        const inc = measured.value;
        this.recordResult(inc, 'read', measured.latencyMs, measured.cpuMs, measured.rssBytes, {
          sourcePath: resolved.relativePath,
          cutLines: countOmittedLines(inc.omittedRanges, inc.originalLines, inc.outputLines),
        });
        return inc;
      }
    }

    const result = await this.processText(text, {
      tool: 'read',
      query: options.query ?? resolved.relativePath,
      mode: options.mode ?? this.mode,
      budget: options.budget,
      stablePrefixLines: options.stablePrefixLines,
      sourcePath: resolved.canonicalPath,
    });

    // Save baseline snapshot even on short/unfolded reads so subsequent rereads can detect unchanged/diff.
    if (!result.snapshotId && !detectSecretContent(text) && !this.shadow) {
      const meta = this.store.save({
        text,
        contentType,
        tool: 'read',
        sourcePath: resolved.canonicalPath,
        sourceDigest: digest,
        sourceMtimeMs: stat.mtimeMs,
      });
      result.snapshotId = meta.id;
    }
    return result;
  }

  async searchWorkspace(options: SearchWorkspaceOptions): Promise<FoldResult> {
    if (!options.pattern) {
      throw new Error('Search pattern is required.');
    }
    const maxMatches = Math.max(1, Math.min(2000, Math.floor(options.maxMatches ?? 200)));
    const contextLines = Math.max(0, Math.min(5, Math.floor(options.contextLines ?? 0)));
    const baseDir = options.path
      ? resolveSafeWorkspacePath(options.path, this.workspaceRoots).canonicalPath
      : this.workspaceRoots[0];

    let matcher: RegExp;
    if (options.regex) {
      matcher = compileSafeRegExp(options.pattern, options.caseSensitive ? '' : 'i');
    } else {
      const escaped = options.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      matcher = new RegExp(escaped, options.caseSensitive ? '' : 'i');
    }
    const globRe = options.glob ? globToRegExp(options.glob) : undefined;
    const outputLines: string[] = [];
    let matchCount = 0;
    let truncated = false;
    let filesScanned = 0;

    const visit = (dir: string): void => {
      if (truncated) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (truncated) return;
        const full = join(dir, entry.name);
        if (entry.isSymbolicLink()) continue; // Never follow symlinks during search traversal.
        if (entry.isDirectory()) {
          if (DEFAULT_EXCLUDED_DIRS.has(entry.name)) continue;
          visit(full);
          continue;
        }
        if (!entry.isFile()) continue;

        let safe;
        try {
          safe = resolveSafeWorkspacePath(full, this.workspaceRoots);
        } catch {
          continue;
        }
        if (isSecretPath(safe.relativePath)) continue;
        if (globRe && !globRe.test(safe.relativePath)) continue;

        let st;
        try {
          st = statSync(safe.canonicalPath);
        } catch {
          continue;
        }
        if (st.size > this.maxFileBytes) continue;
        let buf;
        try {
          buf = readFileSync(safe.canonicalPath);
        } catch {
          continue;
        }
        if (isBinaryBuffer(buf)) continue;
        filesScanned++;

        const text = buf.toString('utf8');
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (!matcher.test(lines[i])) continue;
          matchCount++;
          if (contextLines > 0) {
            const start = Math.max(0, i - contextLines);
            const end = Math.min(lines.length - 1, i + contextLines);
            for (let j = start; j <= end; j++) {
              const sepChar = j === i ? ':' : '-';
              outputLines.push(`${safe.relativePath}${sepChar}${j + 1}${sepChar}${lines[j]}`);
            }
          } else {
            outputLines.push(`${safe.relativePath}:${i + 1}:${lines[i]}`);
          }
          if (matchCount >= maxMatches) {
            truncated = true;
            break;
          }
        }
      }
    };

    const st = statSync(baseDir);
    if (st.isFile()) {
      const safe = resolveSafeWorkspacePath(baseDir, this.workspaceRoots);
      const buf = readFileSync(safe.canonicalPath);
      if (!isBinaryBuffer(buf)) {
        const lines = buf.toString('utf8').split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (!matcher.test(lines[i])) continue;
          matchCount++;
          outputLines.push(`${safe.relativePath}:${i + 1}:${lines[i]}`);
          if (matchCount >= maxMatches) {
            truncated = true;
            break;
          }
        }
      }
    } else {
      visit(baseDir);
    }

    if (matchCount === 0) {
      return passthroughResult(`No matches found for "${options.pattern}" across ${filesScanned} files.`, 'grep', 'short_input');
    }
    if (truncated) {
      outputLines.push(`(truncated: showing first ${maxMatches} matches; output capped by max_matches)`);
    } else {
      outputLines.push(`Found ${matchCount} matches across ${filesScanned} files.`);
    }

    const raw = outputLines.join('\n');
    const result = await this.processText(raw, {
      tool: 'grep',
      query: options.query ?? options.pattern,
      mode: options.mode ?? this.mode,
      budget: options.budget,
      nonExhaustive: truncated,
    });
    if (truncated && !result.partial) {
      result.partial = true;
      result.warnings.push('Search results were truncated at max_matches; refine pattern or raise max_matches.');
    }
    return result;
  }

  async outlineFile(targetPath: string, options: OutlineOptions = {}): Promise<OutlineResult> {
    const resolved = resolveSafeWorkspacePath(targetPath, this.workspaceRoots);
    const stat = statSync(resolved.canonicalPath);
    if (!stat.isFile()) {
      throw new WorkspaceSecurityError('invalid_path', `Not a regular file: ${resolved.relativePath}`, resolved.relativePath);
    }
    if (stat.size > this.maxFileBytes) {
      throw new WorkspaceSecurityError(
        'file_too_large',
        `File exceeds maxFileBytes (${stat.size} > ${this.maxFileBytes}): ${resolved.relativePath}`,
        resolved.relativePath,
      );
    }
    const buf = readFileSync(resolved.canonicalPath);
    if (isBinaryBuffer(buf)) {
      throw new WorkspaceSecurityError(
        'binary_file',
        `Binary file skipped: ${resolved.relativePath}`,
        resolved.relativePath,
      );
    }
    const text = buf.toString('utf8');
    const digest = sha256Hex(text);
    const contentType = classifyContent(text, { tool: 'read', sourcePath: resolved.relativePath });

    const measured = await measureExecution(() => {
      const result = extractOutline(text, resolved.relativePath, options);
      let snapshotId: string | undefined;
      if (!detectSecretContent(text) || this.allowSecretCaching) {
        const meta = this.store.save({
          text,
          contentType,
          tool: 'outline',
          sourcePath: resolved.canonicalPath,
          sourceDigest: digest,
          sourceMtimeMs: stat.mtimeMs,
        });
        snapshotId = meta.id;
      }
      const formatted = formatOutline(result, snapshotId);
      const origTok = estimateTokens(text);
      const outTok = estimateTokens(formatted);
      const outLines = formatted.split('\n').length;
      const report = formatFoldReport({
        tool: 'outline',
        originalChars: text.length,
        outputChars: formatted.length,
        estimatedOriginalTokens: origTok,
        estimatedOutputTokens: outTok,
        cutLines: Math.max(0, result.totalLines - outLines),
        snapshotId,
        sourcePath: resolved.relativePath,
        folded: formatted.length < text.length,
      });
      return { ...result, snapshotId, formatted, report };
    });

    const out = measured.value;
    const outLines = out.formatted.split('\n').length;
    this.ledger.record({
      timestamp: Date.now(),
      workspaceId: this.store.workspaceId,
      sessionId: this.store.sessionId,
      category: 'deterministic',
      contentType,
      tool: 'outline',
      originalChars: text.length,
      outputChars: out.formatted.length,
      estimatedOriginalTokens: estimateTokens(text),
      estimatedOutputTokens: estimateTokens(out.formatted),
      hypotheticalSavedChars: 0,
      hypotheticalSavedTokens: 0,
      latencyMs: measured.latencyMs,
      cpuMs: measured.cpuMs,
      rssBytes: measured.rssBytes,
      snapshotId: out.snapshotId,
      sourcePath: resolved.relativePath,
      cutLines: Math.max(0, out.totalLines - outLines),
    });
    return out;
  }

  async findSymbol(options: SymbolLookupOptions): Promise<SymbolLookupResult> {
    const measured = await measureExecution(() => {
      const result = lookupWorkspaceSymbols(this.workspaceRoots, options);
      const snapByPath = new Map<string, string>();
      let originalChars = 0;

      for (const def of result.definitions) {
        if (snapByPath.has(def.canonicalPath)) {
          def.snapshotId = snapByPath.get(def.canonicalPath);
          continue;
        }
        try {
          const buf = readFileSync(def.canonicalPath);
          if (isBinaryBuffer(buf)) continue;
          const text = buf.toString('utf8');
          originalChars += text.length;
          if (!detectSecretContent(text) || this.allowSecretCaching) {
            const st = statSync(def.canonicalPath);
            const meta = this.store.save({
              text,
              contentType: classifyContent(text, { tool: 'read', sourcePath: def.file }),
              tool: 'symbol',
              sourcePath: def.canonicalPath,
              sourceDigest: sha256Hex(text),
              sourceMtimeMs: st.mtimeMs,
            });
            snapByPath.set(def.canonicalPath, meta.id);
            def.snapshotId = meta.id;
          }
        } catch {
          // Ignore transient read errors while attaching snapshots.
        }
      }

      const formatted = formatSymbolLookup(result);
      const origChars = originalChars || formatted.length;
      const origTok = estimateTokens('x'.repeat(origChars));
      const outTok = estimateTokens(formatted);
      const primarySnap = result.definitions.find(d => Boolean(d.snapshotId))?.snapshotId;
      const report = formatFoldReport({
        tool: 'symbol',
        originalChars: origChars,
        outputChars: formatted.length,
        estimatedOriginalTokens: origTok,
        estimatedOutputTokens: outTok,
        snapshotId: primarySnap,
        sourcePath: options.name,
        folded: formatted.length < origChars,
      });
      return {
        result: { ...result, formatted, report },
        originalChars: origChars,
      };
    });

    const out = measured.value.result;
    this.ledger.record({
      timestamp: Date.now(),
      workspaceId: this.store.workspaceId,
      sessionId: this.store.sessionId,
      category: 'deterministic',
      contentType: 'code',
      tool: 'symbol',
      originalChars: measured.value.originalChars,
      outputChars: out.formatted.length,
      estimatedOriginalTokens: estimateTokens('x'.repeat(measured.value.originalChars)),
      estimatedOutputTokens: estimateTokens(out.formatted),
      hypotheticalSavedChars: 0,
      hypotheticalSavedTokens: 0,
      latencyMs: measured.latencyMs,
      cpuMs: measured.cpuMs,
      rssBytes: measured.rssBytes,
      snapshotId: out.definitions.find(d => Boolean(d.snapshotId))?.snapshotId,
      sourcePath: options.name,
    });
    return out;
  }

  expand(
    snapshotId: string,
    startLine: number,
    endLine: number,
    options: { rejectStale?: boolean } = {},
  ): ExpandResult {
    const res = this.store.expand(snapshotId, startLine, endLine, options);
    if (res.ok && res.text !== undefined) {
      this.ledger.recordRecovery({
        timestamp: Date.now(),
        workspaceId: this.store.workspaceId,
        sessionId: this.store.sessionId,
        snapshotId,
        recoveredChars: res.text.length,
        estimatedRecoveredTokens: estimateTokens(res.text),
        stale: Boolean(res.stale),
      });
    }
    return res;
  }

  searchArtifacts(query: string, options?: ArtifactSearchOptions): ArtifactSearchResult {
    return searchArtifacts(this.store, query, options);
  }

  getStats(): AccountingSummary {
    return this.ledger.summarize();
  }

  manageStore(action: 'list' | 'inspect' | 'delete' | 'prune' | 'clear' | 'purge', snapshotId?: string): {
    ok: boolean;
    action: string;
    entries?: SnapshotMeta[];
    entry?: SnapshotMeta;
    deleted?: boolean;
    removed?: number;
    error?: string;
  } {
    switch (action) {
      case 'list':
        return { ok: true, action, entries: this.store.list() };
      case 'inspect':
        if (!snapshotId) return { ok: false, action, error: 'snapshot_id is required for inspect.' };
        return { ok: true, action, entry: this.store.inspect(snapshotId) };
      case 'delete':
        if (!snapshotId) return { ok: false, action, error: 'snapshot_id is required for delete.' };
        return { ok: true, action, deleted: this.store.delete(snapshotId) };
      case 'prune':
        return { ok: true, action, removed: this.store.prune() };
      case 'clear':
        return { ok: true, action, removed: this.store.clearSession() };
      case 'purge':
        this.store.purgeWorkspace();
        return { ok: true, action };
      default:
        return { ok: false, action, error: `Unknown store action: ${String(action)}` };
    }
  }

  async scoreItems(items: string[], questions: string[], source?: string) {
    return this.scorer.score(items, questions, source);
  }
}

/** @deprecated Use EvkhEngine */
export { EvkhEngine as SpotlightEngine };
