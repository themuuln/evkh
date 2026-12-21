import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { computeUnifiedDiff } from '../src/core/incremental.ts';
import { EvkhEngine } from '../src/core/pipeline.ts';

describe('incremental reads & artifact search', () => {
  let ws: string;
  let storeDir: string;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'spotlight-inc-ws-'));
    storeDir = mkdtempSync(join(tmpdir(), 'spotlight-inc-store-'));
  });

  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  });

  it('computes accurate unified diffs', () => {
    const oldText = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
    const newText = oldText.replace('line 10', 'line 10 MODIFIED');
    const diff = computeUnifiedDiff(oldText, newText, 'demo.ts', 2);
    assert.match(diff, /--- a\/demo\.ts/);
    assert.match(diff, /\+\+\+ b\/demo\.ts/);
    assert.match(diff, /-line 10/);
    assert.match(diff, /\+line 10 MODIFIED/);
  });

  it('returns unchanged marker on identical reread and diff on small edit', async () => {
    const file = join(ws, 'config.ts');
    const lines = Array.from({ length: 120 }, (_, i) => `export const ITEM_${i} = { value: ${i} };`);
    writeFileSync(file, lines.join('\n'), 'utf8');

    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'inc' });
    const first = await engine.readFile('config.ts', { query: 'ITEM_90' });
    assert.equal(first.folded, true);

    const second = await engine.readFile('config.ts', { query: 'ITEM_90' });
    assert.equal(second.folded, true);
    assert.equal(second.category, 'incremental');
    assert.equal(second.parser, 'incremental:unchanged');
    assert.match(second.output, /unchanged since snapshot=/);

    const updated = lines.slice();
    updated[55] = 'export const ITEM_55 = { value: 99999 };';
    writeFileSync(file, updated.join('\n'), 'utf8');

    const third = await engine.readFile('config.ts', { query: 'ITEM_55' });
    assert.equal(third.folded, true);
    assert.equal(third.category, 'incremental');
    assert.equal(third.parser, 'incremental:diff');
    assert.match(third.output, /\+export const ITEM_55 = \{ value: 99999 \};/);

    const full = await engine.readFile('config.ts', { full: true });
    assert.equal(full.folded, false);
    assert.equal(full.output, updated.join('\n'));
  });

  it('searches stored snapshots via BM25 and regex with truncation notice', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'art' });
    const lines = Array.from(
      { length: 140 },
      (_, i) => `log row ${i}: ${i === 42 || i === 88 ? 'specialArtifactToken=alpha' : 'routine noise entry'}`,
    );
    const folded = await engine.processText(lines.join('\n'), { tool: 'read', query: 'routine' });
    assert.ok(folded.snapshotId);

    const bm25 = engine.searchArtifacts('specialArtifactToken', { limit: 1 });
    assert.equal(bm25.totalMatches, 2);
    assert.equal(bm25.truncated, true);
    assert.equal(bm25.hits.length, 1);
    assert.equal(bm25.hits[0].snapshotId, folded.snapshotId);
    assert.ok(bm25.warnings.some(w => /Showing top 1 of 2/i.test(w)));

    const re = engine.searchArtifacts('specialArtifactToken=alpha', { regex: true });
    assert.equal(re.totalMatches, 2);
    assert.equal(re.hits[0].line, 43);
  });
});
