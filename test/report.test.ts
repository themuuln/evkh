import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { processClaudeCodeHook } from '../src/adapters/hooks.ts';
import { installHarness, uninstallHarness } from '../src/adapters/installer.ts';
import { isAlreadyFoldedText } from '../src/core/fold.ts';
import { EvkhEngine } from '../src/core/pipeline.ts';
import {
  countOmittedLines,
  formatCompactCount,
  formatFoldReport,
  formatLiveEventRow,
  formatSessionStatusLine,
} from '../src/core/report.ts';
import { renderDashboardHtml, renderDashboardText } from '../src/dashboard/render.ts';
import { EvkhMcpServer } from '../src/mcp/server.ts';

const CLI = resolve(process.cwd(), 'dist/cli.js');

describe('per-fold savings reports, MCP preview, statusline, log, and dashboard', () => {
  let ws: string;
  let storeDir: string;
  let homeDir: string;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'evkh-rep-ws-'));
    storeDir = mkdtempSync(join(tmpdir(), 'evkh-rep-store-'));
    homeDir = mkdtempSync(join(tmpdir(), 'evkh-rep-home-'));
  });

  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
    rmSync(homeDir, { recursive: true, force: true });
  });

  it('formats compact counts, single-line fold reports, statusline, and live rows', () => {
    assert.equal(formatCompactCount(465), '465');
    assert.equal(formatCompactCount(1200), '1.2K');
    assert.equal(formatCompactCount(14800), '14.8K');
    assert.equal(formatCompactCount(1100000), '1.1M');
    assert.equal(countOmittedLines([{ start: 3, end: 11 }, { start: 20, end: 24 }]), 14);

    const rep = formatFoldReport({
      tool: 'bash',
      originalChars: 1200,
      outputChars: 465,
      estimatedOriginalTokens: 300,
      estimatedOutputTokens: 116,
      cutLines: 9,
      snapshotId: 'abc123',
      exitCode: 2,
      folded: true,
    });
    assert.match(rep, /^evkh · bash · 1\.2K → 465 chars · saved ~184 est\. toks \(−61%\)/);
    assert.match(rep, /cut 9 lines/);
    assert.match(rep, /exit 2/);
    assert.match(rep, /snap abc123/);

    const passthrough = formatFoldReport({
      tool: 'read',
      originalChars: 120,
      outputChars: 120,
      estimatedOriginalTokens: 30,
      estimatedOutputTokens: 30,
      folded: false,
    });
    assert.equal(passthrough, 'evkh · read · passthrough (120 chars)');
  });

  it('emits line-1 savings headers in processText and incremental readFile while keeping idempotency', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'hdr' });
    const bigLog =
      Array.from({ length: 120 }, (_, i) => `2026-12-21T01:00:${String(i % 60).padStart(2, '0')}Z INFO ok item=${i}`).join('\n') +
      '\n2026-12-21T01:02:00Z ERROR boomFailure\nexit code 1';

    const folded = await engine.processText(bigLog, { tool: 'bash', query: 'boomFailure', exitCode: 1 });
    assert.equal(folded.folded, true);
    assert.ok(folded.report);
    const firstLine = folded.output.split('\n')[0];
    assert.match(firstLine, /^\[evkh: .*→.* chars \(-\d+%, ~.* est\. tok saved\) \| snap=/);
    assert.equal(isAlreadyFoldedText(folded.output), true);

    const filePath = join(ws, 'items.ts');
    const lines = Array.from({ length: 120 }, (_, i) => `export const ITEM_${i} = ${i};`);
    writeFileSync(filePath, lines.join('\n'), 'utf8');

    const r1 = await engine.readFile('items.ts', { query: 'ITEM_80' });
    assert.equal(r1.folded, true);
    const r2 = await engine.readFile('items.ts', { query: 'ITEM_80' });
    assert.match(r2.output, /unchanged since snapshot=/);
    assert.match(r2.output, /est\. tok saved/);
    assert.ok(r2.report);

    lines[40] = 'export const ITEM_40 = 999999;';
    writeFileSync(filePath, lines.join('\n'), 'utf8');
    const r3 = await engine.readFile('items.ts', { query: 'ITEM_40' });
    assert.match(r3.output, /^\[evkh: diff \(-\d+%, ~.* est\. tok saved\) vs prior snapshot=/);
    assert.ok(r3.report);
  });

  it('returns systemMessage and report from Claude Code PostToolUse hook only when folded', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'hook-rep' });
    const big = Array.from({ length: 120 }, (_, i) => `line ${i}: ${i === 70 ? 'targetHookValue' : 'routine output text'}`).join('\n');

    const folded = await processClaudeCodeHook(
      {
        tool_name: 'Bash',
        tool_input: { command: 'npm test' },
        prompt: 'targetHookValue',
        tool_response: { stdout: big, exit_code: 0 },
      },
      engine,
    );
    assert.equal(folded.folded, true);
    assert.ok(folded.report);
    assert.match(folded.systemMessage ?? '', /^evkh · bash · .*est\. toks.*session net:/);

    const skipped = await processClaudeCodeHook(
      { tool_name: 'Bash', tool_response: 'tiny ok' },
      engine,
    );
    assert.equal(skipped.folded, false);
    assert.equal(skipped.systemMessage, undefined);
  });

  it('places report as the first key in MCP tool JSON payloads', async () => {
    const filePath = join(ws, 'sample.ts');
    const lines = Array.from({ length: 120 }, (_, i) => `export const val${i} = ${i === 60 ? '"mcpRepNeedle"' : i};`);
    lines.push('export function mcpRepFn(x: number) { return x + 1; }');
    writeFileSync(filePath, lines.join('\n'), 'utf8');

    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'mcp-rep' });
    const server = new EvkhMcpServer(engine);

    const checks: Array<{ name: string; args: Record<string, unknown> }> = [
      { name: 'evkh_read', args: { path: 'sample.ts', query: 'mcpRepNeedle' } },
      { name: 'evkh_fold', args: { text: lines.join('\n'), tool: 'bash', query: 'mcpRepNeedle' } },
      { name: 'evkh_outline', args: { path: 'sample.ts', query: 'mcpRepFn' } },
      { name: 'evkh_symbol', args: { name: 'mcpRepFn', mode: 'definitions' } },
    ];

    for (const c of checks) {
      const resp = await server.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: c.name, arguments: c.args },
      });
      const text = ((resp?.result as any)?.content?.[0]?.text ?? '') as string;
      const parsed = JSON.parse(text) as Record<string, unknown>;
      assert.equal(Object.keys(parsed)[0], 'report', `${c.name} should emit report as first key`);
      assert.match(String(parsed.report), /^evkh · /);
    }
  });

  it('supports CLI log, statusline (with stdin JSON), install --with-statusline, and dashboard recent folds', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'default', persistLedger: true });
    const big = Array.from({ length: 120 }, (_, i) => `INFO row ${i}: ordinary output payload`).join('\n') + '\nERROR failHere\nexit code 1';
    await engine.processText(big, { tool: 'bash', query: 'failHere', exitCode: 1 });

    // Formatters check
    const stats = engine.getStats();
    const events = engine.ledger.getEvents();
    assert.match(formatSessionStatusLine(stats, events[0], 42.4), /^evkh · 1 fold · saved ~.*ctx 42%$/);
    assert.match(formatLiveEventRow(events[0], stats), /^★ evkh · bash · .*\n  session net:/);

    // Dashboard text + HTML include Recent Folds
    const txt = renderDashboardText(stats, undefined, events);
    assert.match(txt, /Recent Folds \(Per-Call Savings\):/);
    const html = renderDashboardHtml(stats, undefined, events);
    assert.match(html, /Recent Folds/);
    assert.match(html, /evkh · local context folding/);
    assert.match(html, /--bg: #09090b/);

    // CLI log
    const logRes = spawnSync(
      process.execPath,
      [CLI, 'log', '--workspace', ws, '--store-dir', storeDir, '--limit', '5'],
      { encoding: 'utf8', timeout: 10000 },
    );
    assert.equal(logRes.status, 0);
    assert.match(logRes.stdout, /★ evkh · bash/);

    // CLI statusline with Claude Code UUID session_id (falls back to default ledger seamlessly)
    const statusRes = spawnSync(
      process.execPath,
      [CLI, 'statusline', '--store-dir', storeDir],
      {
        encoding: 'utf8',
        input: JSON.stringify({
          session_id: 'uuid-from-claude-code',
          workspace: { current_dir: ws },
          context_window: { used_percentage: 37.8 },
        }),
        timeout: 10000,
      },
    );
    assert.equal(statusRes.status, 0);
    assert.match(statusRes.stdout.trim(), /^evkh · 1 fold · saved ~.* · ctx 38%$/);

    // Install --with-statusline writes statusLine to .claude/settings.json and uninstalls cleanly
    const inst = installHarness({
      harness: 'claude-code',
      scope: 'user',
      targetDir: homeDir,
      cliPath: '/abs/dist/cli.js',
      withStatusLine: true,
    });
    assert.equal(inst.withStatusLine, true);
    assert.equal(inst.settingsPath, join(homeDir, '.claude', 'settings.json'));
    const afterInst = JSON.parse(readFileSync(inst.settingsPath!, 'utf8'));
    assert.equal(afterInst.statusLine.type, 'command');
    assert.match(afterInst.statusLine.command, /statusline/);
    assert.equal(JSON.parse(readFileSync(inst.configPath, 'utf8')).statusLine, undefined);

    uninstallHarness({ harness: 'claude-code', scope: 'user', targetDir: homeDir });
    const afterUninst = JSON.parse(readFileSync(inst.settingsPath!, 'utf8'));
    assert.equal(afterUninst.statusLine, undefined);

    // Custom non-evkh statusLine must be preserved on uninstall
    const customCfg = { statusLine: { type: 'command', command: '/usr/local/bin/my-custom-bar.sh' } };
    writeFileSync(inst.settingsPath!, JSON.stringify(customCfg, null, 2), 'utf8');
    uninstallHarness({ harness: 'claude-code', scope: 'user', targetDir: homeDir });
    assert.deepEqual(JSON.parse(readFileSync(inst.settingsPath!, 'utf8')).statusLine, customCfg.statusLine);
  });
});
