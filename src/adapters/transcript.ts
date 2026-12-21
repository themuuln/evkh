import { readFileSync } from 'node:fs';
import { processAntigravityHook, processClaudeCodeHook } from './hooks.ts';
import type { EvkhEngine } from '../core/pipeline.ts';
import { estimateTokens } from '../core/tokenizer.ts';

export type TranscriptHarness = 'claude-code' | 'antigravity';

export interface TranscriptToolBreakdown {
  tool: string;
  calls: number;
  eligible: number;
  folded: number;
  bypassed: number;
  originalChars: number;
  emittedChars: number;
  reductionPct: number;
}

export interface TranscriptVerificationReport {
  harness: TranscriptHarness;
  transcriptPath: string;
  totalEvents: number;
  totalToolResults: number;
  eligibleResults: number;
  foldedResults: number;
  bypassedResults: number;
  schemaErrors: number;
  evkhToolCalls: number;
  builtinToolCalls: number;
  adoptionPct: number;
  originalChars: number;
  emittedChars: number;
  savedChars: number;
  reductionPct: number;
  estimatedSavedTokens: number;
  byTool: TranscriptToolBreakdown[];
  errors: string[];
  note: string;
}

interface ParsedToolEvent {
  toolName: string;
  toolInput?: Record<string, unknown>;
  toolResponse: unknown;
  isError: boolean;
  prompt?: string;
}

function parseJsonlRecords(raw: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        out.push(obj as Record<string, unknown>);
      }
    } catch {
      // Skip malformed line; caller counts schema errors separately when relevant.
    }
  }
  return out;
}

function textLengthOfResponse(resp: unknown): number {
  if (typeof resp === 'string') return resp.length;
  if (resp && typeof resp === 'object' && !Array.isArray(resp)) {
    const obj = resp as Record<string, unknown>;
    if (typeof obj.stdout === 'string') return obj.stdout.length;
    if (Array.isArray(obj.content)) {
      return obj.content.reduce((sum, item) => {
        if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
          return sum + (item as { text: string }).text.length;
        }
        return sum;
      }, 0);
    }
  }
  return 0;
}

function tryParseJsonString(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  const first = trimmed[0];
  if (first !== '"' && first !== '{' && first !== '[') return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function normalizeAntigravityArgs(rawArgs: unknown): Record<string, unknown> | undefined {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawArgs as Record<string, unknown>)) {
    out[k] = tryParseJsonString(v);
  }
  return out;
}

function stripAntigravityContentHeader(content: string): string {
  let text = content;
  while (/^(?:Created At|Completed At):[^\n]*\n/.test(text)) {
    text = text.slice(text.indexOf('\n') + 1);
  }
  return text;
}

function extractUserRequest(content: string): string {
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(content);
  return (m ? m[1] : content).trim();
}

const AGY_META_TOOLS = new Set(['update_steps', 'enter_plan_mode', 'exit_plan_mode', 'ask_question']);

function extractEvents(harness: TranscriptHarness, records: Array<Record<string, unknown>>): {
  events: ParsedToolEvent[];
  evkhToolCalls: number;
  builtinToolCalls: number;
} {
  const events: ParsedToolEvent[] = [];
  let evkhToolCalls = 0;
  let builtinToolCalls = 0;
  let lastPrompt: string | undefined;
  const pendingAgyCalls: Array<{ name: string; args?: Record<string, unknown> }> = [];

  for (const rec of records) {
    if (harness === 'claude-code') {
      // Support both flat hook-capture JSONL and Claude Code message transcript JSONL.
      if (typeof rec.prompt === 'string') lastPrompt = rec.prompt;
      if (rec.type === 'user' && rec.message && typeof rec.message === 'object') {
        const msg = rec.message as { content?: unknown };
        if (typeof msg.content === 'string') lastPrompt = msg.content;
      }

      if (typeof rec.tool_name === 'string' && 'tool_response' in rec) {
        if (rec.tool_name.startsWith('mcp__evkh__') || rec.tool_name.startsWith('evkh_')) evkhToolCalls++;
        else builtinToolCalls++;
        events.push({
          toolName: rec.tool_name,
          toolInput: (rec.tool_input as Record<string, unknown>) ?? undefined,
          toolResponse: rec.tool_response,
          isError: Boolean(rec.is_error),
          prompt: lastPrompt,
        });
        continue;
      }

      if (rec.message && typeof rec.message === 'object') {
        const msg = rec.message as { role?: string; content?: unknown };
        if (Array.isArray(msg.content)) {
          for (const part of msg.content) {
            if (!part || typeof part !== 'object') continue;
            const p = part as Record<string, unknown>;
            if (p.type === 'tool_use' && typeof p.name === 'string') {
              if (p.name.startsWith('mcp__evkh__') || p.name.startsWith('evkh_')) evkhToolCalls++;
              else builtinToolCalls++;
            } else if (p.type === 'tool_result') {
              events.push({
                toolName: typeof p.name === 'string' ? p.name : 'Read',
                toolResponse: p.content,
                isError: Boolean(p.is_error),
                prompt: lastPrompt,
              });
            }
          }
        }
      }
    } else {
      // Antigravity format 1: hook-event capture JSONL.
      if (typeof rec.lastUserInput === 'string') lastPrompt = rec.lastUserInput;
      if (typeof rec.toolName === 'string') {
        if (rec.toolName.startsWith('evkh_') || rec.toolName.includes('evkh')) evkhToolCalls++;
        else builtinToolCalls++;
        if (typeof rec.toolResult === 'string') {
          events.push({
            toolName: rec.toolName,
            toolInput: (rec.toolInput as Record<string, unknown>) ?? undefined,
            toolResponse: rec.toolResult,
            isError: Boolean(rec.isError),
            prompt: lastPrompt,
          });
        }
        continue;
      }

      // Antigravity format 2: native CLI transcript.jsonl (USER_INPUT / PLANNER_RESPONSE / GENERIC).
      if (rec.type === 'USER_INPUT' && typeof rec.content === 'string') {
        lastPrompt = extractUserRequest(rec.content);
        continue;
      }
      if (rec.type === 'PLANNER_RESPONSE' && Array.isArray(rec.tool_calls)) {
        for (const call of rec.tool_calls) {
          if (!call || typeof call !== 'object') continue;
          const c = call as { name?: unknown; args?: unknown };
          if (typeof c.name !== 'string' || !c.name) continue;
          pendingAgyCalls.push({
            name: c.name,
            args: normalizeAntigravityArgs(c.args),
          });
        }
        continue;
      }
      if (rec.type === 'GENERIC' && typeof rec.content === 'string' && pendingAgyCalls.length > 0) {
        const call = pendingAgyCalls.shift()!;
        if (call.name.startsWith('evkh_') || call.name.includes('evkh')) evkhToolCalls++;
        else if (!AGY_META_TOOLS.has(call.name)) builtinToolCalls++;
        if (AGY_META_TOOLS.has(call.name)) continue;
        const cleaned = stripAntigravityContentHeader(rec.content);
        if (!cleaned.length) continue;
        const isErr =
          rec.status === 'ERROR' ||
          (typeof rec.exit_code === 'number' && rec.exit_code !== 0);
        events.push({
          toolName: call.name,
          toolInput: call.args,
          toolResponse: cleaned,
          isError: isErr,
          prompt: lastPrompt,
        });
      }
    }
  }

  return { events, evkhToolCalls, builtinToolCalls };
}

export async function verifyTranscript(
  harness: TranscriptHarness,
  transcriptPath: string,
  engine: EvkhEngine,
): Promise<TranscriptVerificationReport> {
  const raw = readFileSync(transcriptPath, 'utf8');
  const records = parseJsonlRecords(raw);
  const { events, evkhToolCalls, builtinToolCalls } = extractEvents(harness, records);

  const toolMap = new Map<string, TranscriptToolBreakdown>();
  let eligibleResults = 0;
  let foldedResults = 0;
  let bypassedResults = 0;
  let schemaErrors = 0;
  let originalChars = 0;
  let emittedChars = 0;
  let estSavedTokens = 0;
  const errors: string[] = [];

  for (const ev of events) {
    const origLen = textLengthOfResponse(ev.toolResponse);
    let bucket = toolMap.get(ev.toolName);
    if (!bucket) {
      bucket = {
        tool: ev.toolName,
        calls: 0,
        eligible: 0,
        folded: 0,
        bypassed: 0,
        originalChars: 0,
        emittedChars: 0,
        reductionPct: 0,
      };
      toolMap.set(ev.toolName, bucket);
    }
    bucket.calls++;
    bucket.originalChars += origLen;
    originalChars += origLen;

    const isEligible = origLen >= 512;
    if (isEligible) {
      eligibleResults++;
      bucket.eligible++;
    }

    try {
      if (harness === 'claude-code') {
        const res = await processClaudeCodeHook(
          {
            tool_name: ev.toolName,
            tool_input: ev.toolInput,
            tool_response: ev.toolResponse,
            is_error: ev.isError,
            prompt: ev.prompt,
          },
          engine,
        );
        if (res.folded && res.updatedToolOutput !== undefined) {
          // Verify returned shape matches original response shape.
          const origIsStr = typeof ev.toolResponse === 'string';
          const outIsStr = typeof res.updatedToolOutput === 'string';
          if (origIsStr !== outIsStr) {
            schemaErrors++;
            errors.push(`Shape mismatch on ${ev.toolName}: expected ${origIsStr ? 'string' : 'object'}`);
          }
          const outLen = textLengthOfResponse(res.updatedToolOutput);
          foldedResults++;
          bucket.folded++;
          bucket.emittedChars += outLen;
          emittedChars += outLen;
          estSavedTokens += Math.max(0, estimateTokens('x'.repeat(origLen)) - estimateTokens('x'.repeat(outLen)));
        } else {
          bypassedResults++;
          bucket.bypassed++;
          bucket.emittedChars += origLen;
          emittedChars += origLen;
        }
      } else {
        const res = await processAntigravityHook(
          {
            toolName: ev.toolName,
            toolInput: ev.toolInput,
            toolResult: typeof ev.toolResponse === 'string' ? ev.toolResponse : undefined,
            isError: ev.isError,
            lastUserInput: ev.prompt,
          },
          engine,
        );
        if (res.folded && typeof res.overwriteResult === 'string') {
          const outLen = res.overwriteResult.length;
          foldedResults++;
          bucket.folded++;
          bucket.emittedChars += outLen;
          emittedChars += outLen;
          estSavedTokens += Math.max(0, estimateTokens('x'.repeat(origLen)) - estimateTokens('x'.repeat(outLen)));
        } else {
          bypassedResults++;
          bucket.bypassed++;
          bucket.emittedChars += origLen;
          emittedChars += origLen;
        }
      }
    } catch (err) {
      schemaErrors++;
      errors.push(err instanceof Error ? err.message : String(err));
      bypassedResults++;
      bucket.bypassed++;
      bucket.emittedChars += origLen;
      emittedChars += origLen;
    }
  }

  for (const b of toolMap.values()) {
    b.reductionPct =
      b.originalChars > 0 ? Number((((b.originalChars - b.emittedChars) / b.originalChars) * 100).toFixed(2)) : 0;
  }

  const totalCalls = evkhToolCalls + builtinToolCalls;
  const savedChars = originalChars - emittedChars;

  return {
    harness,
    transcriptPath,
    totalEvents: records.length,
    totalToolResults: events.length,
    eligibleResults,
    foldedResults,
    bypassedResults,
    schemaErrors,
    evkhToolCalls,
    builtinToolCalls,
    adoptionPct: totalCalls > 0 ? Number(((evkhToolCalls / totalCalls) * 100).toFixed(1)) : 0,
    originalChars,
    emittedChars,
    savedChars,
    reductionPct: originalChars > 0 ? Number(((savedChars / originalChars) * 100).toFixed(2)) : 0,
    estimatedSavedTokens: estSavedTokens,
    byTool: [...toolMap.values()].sort((a, b) => b.originalChars - a.originalChars),
    errors,
    note: 'Transcript replay measures hook schema compatibility and local character/estimated-token delta. It does not measure provider-billed usage.',
  };
}
