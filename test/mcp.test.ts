import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, beforeEach, describe, it } from 'node:test';

const CLI_PATH = resolve(process.cwd(), 'dist/cli.js');

describe('MCP stdio server (end-to-end spawned process)', () => {
  let ws: string;
  let storeDir: string;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'spotlight-mcp-ws-'));
    storeDir = mkdtempSync(join(tmpdir(), 'spotlight-mcp-store-'));
    const lines = Array.from(
      { length: 120 },
      (_, i) => `export const entry${i} = ${i === 77 ? '"deepMcpNeedle"' : i};`,
    );
    lines.push('export function mcpSymbolTarget(x: number) { return x + 1; }');
    lines.push('const mcpCallSite = mcpSymbolTarget(7);');
    writeFileSync(join(ws, 'sample.ts'), lines.join('\n'), 'utf8');
    writeFileSync(join(ws, '.env'), 'SECRET=nope\n', 'utf8');
  });

  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  });

  it('speaks clean JSON-RPC 2.0 on stdout with all 9 safe tools and zero shell execution', async () => {
    const child = spawn(process.execPath, [CLI_PATH, 'mcp', '--workspace', ws, '--store-dir', storeDir, '--session', 'mcp-e2e'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stderrChunks: string[] = [];
    child.stderr.on('data', d => stderrChunks.push(d.toString()));

    const rl = createInterface({ input: child.stdout });
    const pending = new Map<number, (msg: any) => void>();
    const rawLines: string[] = [];
    rl.on('line', line => {
      rawLines.push(line);
      const parsed = JSON.parse(line); // Must strictly be valid JSON-RPC on every stdout line.
      if (typeof parsed.id === 'number' && pending.has(parsed.id)) {
        const resolveFn = pending.get(parsed.id)!;
        pending.delete(parsed.id);
        resolveFn(parsed);
      }
    });

    let nextId = 1;
    const rpc = (method: string, params?: Record<string, unknown>) =>
      new Promise<any>(resolveFn => {
        const id = nextId++;
        pending.set(id, resolveFn);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    try {
      const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });
      assert.equal(init.result.serverInfo.name, 'evkh');

      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      const ping = await rpc('ping');
      assert.deepEqual(ping.result, {});

      const list = await rpc('tools/list');
      const names = list.result.tools.map((t: { name: string }) => t.name);
      assert.deepEqual(names, [
        'evkh_read',
        'evkh_search',
        'evkh_expand',
        'evkh_search_artifacts',
        'evkh_fold',
        'evkh_stats',
        'evkh_store_manage',
        'evkh_outline',
        'evkh_symbol',
      ]);
      // Ensure NO arbitrary shell execution tool exists.
      assert.equal(names.some((n: string) => /exec|shell|bash|run/i.test(n)), false);

      // Read file -> folded with snapshotId
      const readRes = await rpc('tools/call', {
        name: 'evkh_read',
        arguments: { path: 'sample.ts', query: 'deepMcpNeedle' },
      });
      assert.equal(readRes.result.isError, false);
      const readPayload = JSON.parse(readRes.result.content[0].text);
      assert.equal(readPayload.folded, true);
      assert.ok(readPayload.snapshotId);
      assert.match(readPayload.output, /deepMcpNeedle/);

      // Expand omitted range verbatim
      const range = readPayload.omittedRanges[0];
      const expRes = await rpc('tools/call', {
        name: 'evkh_expand',
        arguments: { snapshot_id: readPayload.snapshotId, start_line: range.start, end_line: range.end },
      });
      assert.equal(expRes.result.isError, false);
      const expPayload = JSON.parse(expRes.result.content[0].text);
      assert.equal(expPayload.ok, true);
      assert.match(expPayload.text, new RegExp(`entry${range.start - 1}`));

      // Search workspace
      const searchRes = await rpc('tools/call', {
        name: 'evkh_search',
        arguments: { pattern: 'deepMcpNeedle' },
      });
      assert.equal(searchRes.result.isError, false);
      assert.match(JSON.parse(searchRes.result.content[0].text).output, /sample\.ts:78:/);

      // Search artifacts
      const artRes = await rpc('tools/call', {
        name: 'evkh_search_artifacts',
        arguments: { query: 'deepMcpNeedle' },
      });
      assert.equal(artRes.result.isError, false);
      assert.ok(JSON.parse(artRes.result.content[0].text).totalMatches >= 1);

      // Fold arbitrary text
      const foldRes = await rpc('tools/call', {
        name: 'evkh_fold',
        arguments: { text: Array.from({ length: 100 }, (_, i) => `row ${i}: ok`).join('\n') + '\nERROR fatal boom\nexit code 1', tool: 'log' },
      });
      assert.equal(foldRes.result.isError, false);
      assert.match(JSON.parse(foldRes.result.content[0].text).output, /ERROR fatal boom/);

      // Security block on secret file
      const secRes = await rpc('tools/call', { name: 'evkh_read', arguments: { path: '.env' } });
      assert.equal(secRes.result.isError, true);
      assert.equal(JSON.parse(secRes.result.content[0].text).code, 'secret_path');

      // Invalid params -> JSON-RPC -32602
      const badParams = await rpc('tools/call', { name: 'evkh_expand', arguments: { snapshot_id: 'abc' } });
      assert.equal(badParams.error.code, -32602);

      // Stats
      const statsRes = await rpc('tools/call', { name: 'evkh_stats', arguments: {} });
      assert.equal(statsRes.result.isError, false);
      const stats = JSON.parse(statsRes.result.content[0].text);
      assert.ok(stats.totalCalls >= 3);
      assert.equal(stats.recovery.requests, 1);

      // Outline -> expand round-trip
      const outRes = await rpc('tools/call', {
        name: 'evkh_outline',
        arguments: { path: 'sample.ts', query: 'entry77' },
      });
      assert.equal(outRes.result.isError, false);
      const outPayload = JSON.parse(outRes.result.content[0].text);
      assert.ok(outPayload.snapshotId);
      assert.match(outPayload.formatted, /evkh outline:/);

      // Cross-file symbol lookup -> definition + reference + snapshot
      const symRes = await rpc('tools/call', {
        name: 'evkh_symbol',
        arguments: { name: 'mcpSymbolTarget', mode: 'all' },
      });
      assert.equal(symRes.result.isError, false);
      const symPayload = JSON.parse(symRes.result.content[0].text);
      assert.equal(symPayload.definitions.length, 1);
      assert.equal(symPayload.references.length, 1);
      assert.ok(symPayload.definitions[0].snapshotId);

      // Store manage list + clear
      const storeList = await rpc('tools/call', { name: 'evkh_store_manage', arguments: { action: 'list' } });
      assert.ok(JSON.parse(storeList.result.content[0].text).entries.length >= 1);
      const storeClear = await rpc('tools/call', { name: 'evkh_store_manage', arguments: { action: 'clear' } });
      assert.ok(JSON.parse(storeClear.result.content[0].text).removed >= 1);

      assert.ok(rawLines.length >= 10);
      assert.equal(stderrChunks.join(''), '');
    } finally {
      rl.close();
      child.stdin.end();
      child.kill();
    }
  });
});
