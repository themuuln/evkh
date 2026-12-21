import { readFileSync, statSync } from 'node:fs';
import { isAlreadyFoldedText } from '../core/fold.ts';
import type { EvkhEngine } from '../core/pipeline.ts';
import {
  countOmittedLines,
  findCrossedMilestone,
  formatCompactCount,
  formatEstUsd,
  formatFoldReport,
} from '../core/report.ts';
import { isSecretPath, resolveSafeWorkspacePath } from '../core/security.ts';
import type { FoldResult } from '../core/types.ts';

function inferQuery(input: Record<string, unknown> | undefined, fallback?: string): string {
  const parts: string[] = [];
  if (fallback && fallback.trim()) parts.push(fallback.trim());
  if (input) {
    for (const key of ['query', 'pattern', 'command', 'path', 'file_path', 'intent']) {
      const val = input[key];
      if (typeof val === 'string' && val.trim()) parts.push(val.trim().slice(0, 240));
    }
  }
  return parts.join(' ').trim();
}

function normalizeToolName(toolName: string | undefined): string {
  const lower = (toolName ?? '').toLowerCase();
  if (lower.includes('bash') || lower.includes('shell') || lower.includes('exec') || lower.includes('command')) {
    return 'bash';
  }
  if (lower.includes('grep') || lower.includes('search') || lower.includes('rg')) return 'grep';
  if (lower.includes('find') || lower.includes('glob')) return 'find';
  if (lower.includes('read') || lower.includes('view')) return 'read';
  return lower || 'text';
}

export interface ClaudeCodeHookPayload {
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_response?: unknown;
  is_error?: boolean;
  prompt?: string;
}

export interface ClaudeCodeHookResponse {
  updatedToolOutput?: unknown;
  systemMessage?: string;
  report?: string;
  note?: string;
  folded: boolean;
}

function buildHookNotice(folded: FoldResult, engine: EvkhEngine, tool: string, exitCode?: number): {
  report: string;
  systemMessage: string;
} {
  const report =
    folded.report ??
    formatFoldReport({
      tool,
      originalChars: folded.originalChars,
      outputChars: folded.outputChars,
      estimatedOriginalTokens: folded.estimatedOriginalTokens,
      estimatedOutputTokens: folded.estimatedOutputTokens,
      cutLines: countOmittedLines(folded.omittedRanges, folded.originalLines, folded.outputLines),
      snapshotId: folded.snapshotId,
      exitCode,
      folded: true,
    });
  const summary = engine.getStats();
  const netTok = Math.max(0, summary.actual.estimatedNetSavedTokens);
  const thisSavedTok = Math.max(0, folded.estimatedOriginalTokens - folded.estimatedOutputTokens);
  const usd = formatEstUsd(netTok);
  const usdSuffix = usd ? ` (${usd} est.)` : '';
  const milestone = findCrossedMilestone(Math.max(0, netTok - thisSavedTok), netTok);
  const milestoneSuffix = milestone
    ? ` · ★ milestone: ${formatCompactCount(milestone)} est. toks saved!`
    : '';
  const systemMessage =
    `${report} (session net: ~${formatCompactCount(netTok)} est. toks${usdSuffix}, ${summary.actual.netReductionPct}%)${milestoneSuffix}`;
  return { report, systemMessage };
}

/**
 * Claude Code PostToolUse hook adapter.
 * Emits shape-compatible `updatedToolOutput` ONLY for known string or
 * `{ type: 'text', text: string }` single-item arrays when folding reduced output.
 */
export async function processClaudeCodeHook(
  payload: ClaudeCodeHookPayload,
  engine: EvkhEngine,
): Promise<ClaudeCodeHookResponse> {
  if (!payload || typeof payload !== 'object') {
    return { folded: false, note: 'Invalid hook payload; bypassed.' };
  }
  const tool = normalizeToolName(payload.tool_name);
  if (payload.is_error && tool !== 'bash') {
    return { folded: false, note: 'Non-bash error preserved verbatim.' };
  }
  const inputPath = payload.tool_input?.file_path ?? payload.tool_input?.path ?? payload.tool_input?.Path;
  if (typeof inputPath === 'string' && isSecretPath(inputPath)) {
    return { folded: false, note: 'Secret-bearing path bypassed without caching.' };
  }

  const response = payload.tool_response;
  const query = inferQuery(payload.tool_input, payload.prompt);
  const exitCode =
    typeof (response as { exit_code?: unknown })?.exit_code === 'number'
      ? ((response as { exit_code: number }).exit_code)
      : undefined;

  // Shape 1: plain string
  if (typeof response === 'string') {
    if (isAlreadyFoldedText(response)) return { folded: false, note: 'Already folded; bypassed.' };
    const folded = await engine.processText(response, { tool, query, exitCode, isError: payload.is_error });
    if (!folded.folded) return { folded: false, note: folded.bypassReason ?? 'Unchanged.' };
    const notice = buildHookNotice(folded, engine, tool, exitCode);
    return { folded: true, updatedToolOutput: folded.output, ...notice };
  }

  // Shape 2: { stdout: string, stderr?: string, exit_code?: number }
  if (
    response &&
    typeof response === 'object' &&
    !Array.isArray(response) &&
    typeof (response as { stdout?: unknown }).stdout === 'string'
  ) {
    const obj = response as Record<string, unknown>;
    const stdout = obj.stdout as string;
    if (isAlreadyFoldedText(stdout)) return { folded: false, note: 'Already folded; bypassed.' };
    const folded = await engine.processText(stdout, { tool, query, exitCode, isError: payload.is_error });
    if (!folded.folded) return { folded: false, note: folded.bypassReason ?? 'Unchanged.' };
    const notice = buildHookNotice(folded, engine, tool, exitCode);
    return { folded: true, updatedToolOutput: { ...obj, stdout: folded.output }, ...notice };
  }

  // Shape 3: { content: [{ type: 'text', text: string }] }
  if (
    response &&
    typeof response === 'object' &&
    !Array.isArray(response) &&
    Array.isArray((response as { content?: unknown }).content)
  ) {
    const obj = response as { content: Array<{ type?: string; text?: string }> } & Record<string, unknown>;
    if (obj.content.length !== 1 || obj.content[0]?.type !== 'text' || typeof obj.content[0].text !== 'string') {
      return { folded: false, note: 'Unknown content schema; bypassed.' };
    }
    const text = obj.content[0].text;
    if (isAlreadyFoldedText(text)) return { folded: false, note: 'Already folded; bypassed.' };
    const folded = await engine.processText(text, { tool, query, exitCode, isError: payload.is_error });
    if (!folded.folded) return { folded: false, note: folded.bypassReason ?? 'Unchanged.' };
    const notice = buildHookNotice(folded, engine, tool, exitCode);
    return {
      folded: true,
      updatedToolOutput: {
        ...obj,
        content: [{ ...obj.content[0], text: folded.output }],
      },
      ...notice,
    };
  }

  return { folded: false, note: 'Unknown tool_response schema; bypassed safely.' };
}

export interface AntigravityHookPayload {
  /** Legacy / synthetic hook shape */
  toolName?: string;
  toolInput?: Record<string, unknown>;
  toolResult?: string;
  isError?: boolean;
  /** Official Antigravity hooks.json protojson stdin shape */
  toolCall?: {
    id?: string;
    name?: string;
    args?: Record<string, unknown>;
  };
  cwd?: string;
  workspacePaths?: string[];
  error?: string;
  lastUserInput?: string;
}

export interface AntigravityHookResponse {
  overwriteResult?: string;
  note?: string;
  folded: boolean;
}

/**
 * Format a PreToolUse decision strictly per Antigravity protojson schema (no unknown keys).
 */
export function formatAntigravityPreHookStdout(decision: PreHookDecision): Record<string, unknown> {
  if (decision.decision === 'deny') {
    return {
      decision: 'deny',
      ...(decision.reason ? { reason: decision.reason } : {}),
    };
  }
  return {};
}

/**
 * Format a PostToolUse result strictly per Antigravity protojson schema (no unknown keys).
 */
export function formatAntigravityPostHookStdout(res: AntigravityHookResponse): Record<string, unknown> {
  if (res.folded && typeof res.overwriteResult === 'string') {
    return { overwriteResult: res.overwriteResult };
  }
  return {};
}

/**
 * Google Antigravity PostToolUse hook adapter (App >= 2.38.0, CLI >= 1.5.21).
 * Handles missing `lastUserInput` (CLI < 1.5.22) and official `hooks.json` payloads
 * without `toolResult` cleanly without failing.
 */
export async function processAntigravityHook(
  payload: AntigravityHookPayload,
  engine: EvkhEngine,
): Promise<AntigravityHookResponse> {
  if (!payload || typeof payload !== 'object' || typeof payload.toolResult !== 'string') {
    return { folded: false, note: 'Unsupported or non-text toolResult; bypassed.' };
  }
  const tool = normalizeToolName(payload.toolCall?.name ?? payload.toolName);
  const input = payload.toolCall?.args ?? payload.toolInput;
  const isError = Boolean(payload.isError || payload.error);
  if (isError && tool !== 'bash') {
    return { folded: false, note: 'Non-bash error preserved verbatim.' };
  }
  const inputPath = input?.Path ?? input?.path ?? input?.file_path;
  if (typeof inputPath === 'string' && isSecretPath(inputPath)) {
    return { folded: false, note: 'Secret-bearing path bypassed without caching.' };
  }
  if (isAlreadyFoldedText(payload.toolResult)) {
    return { folded: false, note: 'Already folded; bypassed.' };
  }
  const query = inferQuery(input, payload.lastUserInput);
  const folded = await engine.processText(payload.toolResult, { tool, query, isError });
  if (!folded.folded) return { folded: false, note: folded.bypassReason ?? 'Unchanged.' };
  return { folded: true, overwriteResult: folded.output };
}

export interface CodexHookResponse {
  folded: false;
  supported: false;
  note: string;
}

/**
 * OpenAI Codex PostToolUse hook adapter.
 * Intentionally a safe pass-through: the inspected Codex hook parser rejects
 * `updatedMCPToolOutput`. Use Codex stdio MCP tools instead.
 */
export function processCodexHook(_payload: unknown): CodexHookResponse {
  return {
    folded: false,
    supported: false,
    note: 'Codex hook parser does not support updatedMCPToolOutput replacement. Pass-through only; use evkh MCP tools instead.',
  };
}

export interface PreHookOptions {
  mode?: 'assist' | 'enforce';
  workspaceRoots: string[];
  maxDirectBytes?: number;
  maxDirectLines?: number;
}

export interface PreHookDecision {
  decision: 'allow' | 'deny';
  mode: 'assist' | 'enforce';
  reason?: string;
  additionalContext?: string;
  suggestedTool?: string;
}

function inspectFileForPreHook(
  rawPath: unknown,
  input: Record<string, unknown> | undefined,
  options: PreHookOptions,
): PreHookDecision | undefined {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return undefined;
  const mode = options.mode ?? 'assist';
  const maxBytes = options.maxDirectBytes ?? 4096;
  const maxLines = options.maxDirectLines ?? 100;

  // Bounded explicit range reads are always allowed.
  const hasRange =
    (typeof input?.offset === 'number' && typeof input?.limit === 'number' && input.limit <= maxLines) ||
    (typeof input?.StartLine === 'number' &&
      typeof input?.EndLine === 'number' &&
      input.EndLine - input.StartLine + 1 <= maxLines);
  if (hasRange) {
    return { decision: 'allow', mode, reason: 'Bounded line range read allowed.' };
  }

  let resolved;
  try {
    resolved = resolveSafeWorkspacePath(rawPath, options.workspaceRoots);
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'secret_path' || isSecretPath(rawPath)) {
      if (mode === 'enforce') {
        return {
          decision: 'deny',
          mode,
          reason: `Blocked direct read of secret-bearing path (${rawPath}).`,
        };
      }
      return {
        decision: 'allow',
        mode,
        additionalContext: `Warning: "${rawPath}" appears to be a secret-bearing path; avoid exposing secrets in model context.`,
      };
    }
    return undefined; // Fail open on missing/outside paths.
  }

  try {
    const st = statSync(resolved.canonicalPath);
    if (!st.isFile()) return undefined;
    if (st.size < maxBytes) {
      return { decision: 'allow', mode, reason: 'Small file allowed directly.' };
    }
    const content = readFileSync(resolved.canonicalPath, 'utf8');
    const lines = content.split('\n').length;
    if (lines < maxLines && st.size < maxBytes) {
      return { decision: 'allow', mode, reason: 'Small file allowed directly.' };
    }
    const suggestion = `evkh_outline(path="${resolved.relativePath}") or evkh_read(path="${resolved.relativePath}", query="...")`;
    if (mode === 'enforce') {
      return {
        decision: 'deny',
        mode,
        suggestedTool: 'evkh_outline',
        reason: `Unbounded read of large file (${resolved.relativePath}: ${lines} lines, ${st.size} bytes). Use ${suggestion} and then evkh_expand for exact ranges.`,
      };
    }
    return {
      decision: 'allow',
      mode,
      suggestedTool: 'evkh_outline',
      additionalContext: `Tip: ${resolved.relativePath} is ${lines} lines (${st.size} bytes). Prefer ${suggestion} to save context tokens while keeping exact 1-based line recovery.`,
    };
  } catch {
    return undefined;
  }
}

/**
 * Claude Code PreToolUse hook adapter (assist or enforce).
 * Always fails open (allow) on missing files, bounded reads, small files, or errors.
 */
export function processClaudeCodePreHook(
  payload: { tool_name?: string; tool_input?: Record<string, unknown> },
  options: PreHookOptions,
): PreHookDecision {
  const mode = options.mode ?? 'assist';
  if (!payload || typeof payload !== 'object') {
    return { decision: 'allow', mode };
  }
  const tool = normalizeToolName(payload.tool_name);
  if (tool === 'read') {
    const p = payload.tool_input?.file_path ?? payload.tool_input?.path;
    const hit = inspectFileForPreHook(p, payload.tool_input, options);
    if (hit) return hit;
  } else if (tool === 'grep') {
    const pattern = payload.tool_input?.pattern;
    if (typeof pattern === 'string' && pattern.length <= 2) {
      const suggestion = `evkh_search(pattern="${pattern}", max_matches=50)`;
      if (mode === 'enforce') {
        return {
          decision: 'deny',
          mode,
          suggestedTool: 'evkh_search',
          reason: `Very broad grep pattern "${pattern}". Use ${suggestion} for bounded, recoverable results.`,
        };
      }
      return {
        decision: 'allow',
        mode,
        suggestedTool: 'evkh_search',
        additionalContext: `Tip: broad grep "${pattern}" may return large output. Consider ${suggestion}.`,
      };
    }
  }
  return { decision: 'allow', mode };
}

/**
 * Google Antigravity PreToolUse hook adapter (assist or enforce).
 * Always fails open (allow) on missing files, bounded reads, small files, or errors.
 */
export function processAntigravityPreHook(
  payload: AntigravityHookPayload,
  options: PreHookOptions,
): PreHookDecision {
  const mode = options.mode ?? 'assist';
  if (!payload || typeof payload !== 'object') {
    return { decision: 'allow', mode };
  }
  const tool = normalizeToolName(payload.toolCall?.name ?? payload.toolName);
  const input = payload.toolCall?.args ?? payload.toolInput;
  if (tool === 'read') {
    const p = input?.Path ?? input?.path ?? input?.file_path;
    const hit = inspectFileForPreHook(p, input, options);
    if (hit) return hit;
  } else if (tool === 'grep') {
    const pattern = input?.pattern ?? input?.Query;
    if (typeof pattern === 'string' && pattern.length <= 2) {
      const suggestion = `evkh_search(pattern="${pattern}", max_matches=50)`;
      if (mode === 'enforce') {
        return {
          decision: 'deny',
          mode,
          suggestedTool: 'evkh_search',
          reason: `Very broad search "${pattern}". Use ${suggestion}.`,
        };
      }
      return {
        decision: 'allow',
        mode,
        suggestedTool: 'evkh_search',
        additionalContext: `Tip: broad search "${pattern}" may return large output. Consider ${suggestion}.`,
      };
    }
  }
  return { decision: 'allow', mode };
}
