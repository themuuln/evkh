import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { EvkhEngine } from '../src/core/pipeline.ts';

describe('accounting, holdouts, and failure handling', () => {
  let ws: string;
  let storeDir: string;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'spotlight-acc-ws-'));
    storeDir = mkdtempSync(join(tmpdir(), 'spotlight-acc-store-'));
  });

  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  });

  it('separates deterministic, lexical, unranked_bypass, held_out, and recovery accounting', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'acc', persistLedger: true });

    // Short bypass -> unranked_bypass
    await engine.processText('short output', { tool: 'bash', query: 'status' });

    // Test suite -> deterministic
    const testLines = ['RUN v2.1.0'];
    for (let i = 0; i < 80; i++) testLines.push(` ✓ t_${i}.test.ts (2 tests) 2ms`);
    testLines.push(' × failed assertion');
    testLines.push(' AssertionError: bad');
    testLines.push('exit code 1');
    const det = await engine.processText(testLines.join('\n'), { tool: 'test', query: 'failed' });
    assert.equal(det.category, 'deterministic');

    // Code read -> lexical
    const codeLines = Array.from({ length: 120 }, (_, i) => `export const lineVar${i} = ${i === 60 ? '"needleXYZ"' : i};`);
    const lex = await engine.processText(codeLines.join('\n'), { tool: 'read', query: 'needleXYZ' });
    assert.equal(lex.category, 'lexical');
    assert.ok(lex.snapshotId);

    // Recover omitted range -> actual net savings subtract recovered chars!
    const beforeExpand = engine.getStats();
    assert.equal(beforeExpand.actual.recoveredChars, 0);
    const exp = engine.expand(lex.snapshotId!, lex.omittedRanges[0].start, lex.omittedRanges[0].end);
    assert.equal(exp.ok, true);

    const afterExpand = engine.getStats();
    assert.equal(afterExpand.byCategory.unranked_bypass.count, 1);
    assert.equal(afterExpand.byCategory.deterministic.count, 1);
    assert.equal(afterExpand.byCategory.lexical.count, 1);
    assert.equal(afterExpand.recovery.requests, 1);
    assert.ok(afterExpand.actual.recoveredChars > 0);
    assert.equal(
      afterExpand.actual.netSavedChars,
      afterExpand.actual.grossSavedChars - afterExpand.actual.recoveredChars,
    );
  });

  it('records shadow/holdout savings as hypothetical only (never actual)', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'shadow', shadow: true });
    const lines = Array.from({ length: 120 }, (_, i) => `log line ${i}: ${i === 55 ? 'targetHit' : 'routine info message'}`);
    const raw = lines.join('\n');
    const res = await engine.processText(raw, { tool: 'read', query: 'targetHit' });

    assert.equal(res.folded, false);
    assert.equal(res.category, 'held_out');
    assert.equal(res.output, raw);

    const stats = engine.getStats();
    assert.equal(stats.byCategory.held_out.count, 1);
    assert.equal(stats.actual.grossSavedChars, 0);
    assert.ok(stats.hypothetical.savedChars > 0);
  });

  it('falls back gracefully to lexical when hybrid neural scorer throws or times out', async () => {
    const engine = new EvkhEngine({
      workspaceRoots: [ws],
      storeDir,
      sessionId: 'fallback',
      scorerMode: 'hybrid',
      neuralThresholdLines: 10,
      scorerFn: async () => {
        throw new Error('neural worker crashed');
      },
    });
    const lines = Array.from({ length: 120 }, (_, i) => `const item_${i} = ${i === 70 ? '"targetVal"' : i};`);
    const res = await engine.processText(lines.join('\n'), { tool: 'read', query: 'targetVal' });
    assert.equal(res.folded, true);
    assert.equal(res.category, 'lexical');
    assert.match(res.output, /targetVal/);
    assert.equal(engine.getStats().reliability.fallbacks, 1);
  });

  it('persists ledger and reloads cleanly in a new engine instance', async () => {
    const ledgerPath = join(storeDir, 'ledger.jsonl');
    const e1 = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'persist', ledgerPath });
    await e1.processText('short', { tool: 'bash' });
    const e2 = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'persist', ledgerPath });
    assert.equal(e2.getStats().totalCalls, 1);
  });
});
