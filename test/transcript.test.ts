import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { verifyTranscript } from '../src/adapters/transcript.ts';
import { runExternalComparison } from '../src/bench/external.ts';
import { BENCH_FIXTURES } from '../src/bench/fixtures.ts';
import { EvkhEngine } from '../src/core/pipeline.ts';

describe('transcript verifier & external competitor probe', () => {
  let ws: string;
  let storeDir: string;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'evkh-tr-ws-'));
    storeDir = mkdtempSync(join(tmpdir(), 'evkh-tr-store-'));
  });

  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  });

  it('replays Claude Code and Antigravity JSONL transcripts with 0 schema errors and tracks adoption', async () => {
    const bigLog =
      Array.from({ length: 120 }, (_, i) => `2026-12-21T01:00:${String(i % 60).padStart(2, '0')}Z INFO ok item=${i}`).join('\n') +
      '\n2026-12-21T01:03:00Z ERROR needleFailure boom\nexit code 1';

    const ccPath = join(ws, 'claude.jsonl');
    writeFileSync(
      ccPath,
      [
        JSON.stringify({ prompt: 'find needleFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { stdout: bigLog, exit_code: 1 }, is_error: true }),
        JSON.stringify({ tool_name: 'mcp__evkh__evkh_expand', tool_input: {}, tool_response: 'expanded line' }),
      ].join('\n'),
      'utf8',
    );
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir });
    const ccReport = await verifyTranscript('claude-code', ccPath, engine);
    assert.equal(ccReport.schemaErrors, 0);
    assert.equal(ccReport.foldedResults, 1);
    assert.equal(ccReport.adoptionPct, 50);
    assert.ok(ccReport.reductionPct > 50);

    const agyPath = join(ws, 'agy.jsonl');
    writeFileSync(
      agyPath,
      [
        JSON.stringify({ lastUserInput: 'find needleFailure', toolName: 'run_command', toolInput: { command: 'npm test' }, toolResult: bigLog }),
        JSON.stringify({ toolName: 'read_file', toolResult: 'tiny output' }),
      ].join('\n'),
      'utf8',
    );
    const agyReport = await verifyTranscript('antigravity', agyPath, engine);
    assert.equal(agyReport.schemaErrors, 0);
    assert.equal(agyReport.foldedResults, 1);
    assert.equal(agyReport.bypassedResults, 1);
    assert.ok(agyReport.reductionPct > 50);

    // Native Antigravity CLI transcript.jsonl format (USER_INPUT + PLANNER_RESPONSE.tool_calls + GENERIC)
    const nativePath = join(ws, 'agy-native.jsonl');
    writeFileSync(
      nativePath,
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          content: '<USER_REQUEST>\nfind needleFailure\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          tool_calls: [
            { name: 'update_steps', args: { steps: '"[]"' } },
            { name: 'run_command', args: { CommandLine: '"npm test"' } },
            { name: 'evkh_expand', args: { snapshot_id: '"abc123"' } },
          ],
        }),
        JSON.stringify({ step_index: 2, type: 'GENERIC', content: 'Created At: 2026-12-21T00:00:00Z\nOK' }),
        JSON.stringify({
          step_index: 3,
          type: 'GENERIC',
          content: `Created At: 2026-12-21T00:00:01Z\nCompleted At: 2026-12-21T00:00:02Z\n${bigLog}`,
        }),
        JSON.stringify({ step_index: 4, type: 'GENERIC', content: 'Created At: 2026-12-21T00:00:03Z\nline 1' }),
      ].join('\n'),
      'utf8',
    );
    const nativeReport = await verifyTranscript('antigravity', nativePath, engine);
    assert.equal(nativeReport.schemaErrors, 0);
    assert.equal(nativeReport.totalToolResults, 2);
    assert.equal(nativeReport.foldedResults, 1);
    assert.equal(nativeReport.evkhToolCalls, 1);
    assert.equal(nativeReport.builtinToolCalls, 1);
    assert.equal(nativeReport.adoptionPct, 50);
  });

  it('probes external competitors honestly without fabricating metrics', () => {
    const ext = runExternalComparison(BENCH_FIXTURES);
    assert.ok(ext.tools.length >= 3);
    for (const tool of ext.tools) {
      assert.ok(['measured', 'not_installed', 'error'].includes(tool.status));
      if (tool.status === 'not_installed') {
        assert.equal(tool.avgReductionPct, undefined);
      }
    }
  });
});
