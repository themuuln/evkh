import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { SnapshotStore } from '../src/core/store.ts';

describe('SnapshotStore', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'spotlight-store-test-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('saves immutable snapshots and expands exact 1-based inclusive ranges', () => {
    const store = new SnapshotStore({ storeDir: dir, workspaceRoot: '/ws/one', sessionId: 's1' });
    const text = Array.from({ length: 20 }, (_, i) => `line-${i + 1}`).join('\n');
    const meta = store.save({ text, contentType: 'text' });

    const exp = store.expand(meta.id, 5, 8);
    assert.equal(exp.ok, true);
    assert.equal(exp.status, 'ok');
    assert.equal(exp.text, 'line-5\nline-6\nline-7\nline-8');
    assert.equal(exp.digest, meta.digest);

    const bad = store.expand(meta.id, 15, 25);
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 'invalid_range');
  });

  it('detects tampered blobs via SHA-256 digest verification', () => {
    const store = new SnapshotStore({ storeDir: dir, workspaceRoot: '/ws/one', sessionId: 's1' });
    const meta = store.save({ text: 'alpha\nbeta\ngamma', contentType: 'text' });
    writeFileSync(join(store.blobsDir, `${meta.id}.blob`), 'alpha\nTAMPERED\ngamma', 'utf8');

    const exp = store.expand(meta.id, 1, 3);
    assert.equal(exp.ok, false);
    assert.equal(exp.status, 'corrupted');
  });

  it('isolates snapshots across workspaces and sessions', () => {
    const s1 = new SnapshotStore({ storeDir: dir, workspaceRoot: '/ws/alpha', sessionId: 'a' });
    const s2 = new SnapshotStore({ storeDir: dir, workspaceRoot: '/ws/alpha', sessionId: 'b' });
    const otherWs = new SnapshotStore({ storeDir: dir, workspaceRoot: '/ws/beta', sessionId: 'a' });

    const meta = s1.save({ text: 'secret-scoped-data', contentType: 'text' });
    assert.equal(s2.expand(meta.id, 1, 1).status, 'forbidden');
    assert.equal(otherWs.expand(meta.id, 1, 1).status, 'forbidden');
    assert.equal(s1.expand(meta.id, 1, 1).ok, true);
  });

  it('reports expired tombstones after TTL expiry or LRU eviction', async () => {
    const shortTtl = new SnapshotStore({ storeDir: dir, workspaceRoot: '/ws/ttl', sessionId: 's', ttlMs: 15 });
    const m1 = shortTtl.save({ text: 'will expire soon', contentType: 'text' });
    await new Promise(r => setTimeout(r, 30));
    const exp = shortTtl.expand(m1.id, 1, 1);
    assert.equal(exp.ok, false);
    assert.equal(exp.status, 'expired');

    const capped = new SnapshotStore({ storeDir: dir, workspaceRoot: '/ws/cap', sessionId: 's', maxEntries: 2 });
    const a = capped.save({ text: 'entry A', contentType: 'text' });
    capped.save({ text: 'entry B', contentType: 'text' });
    capped.save({ text: 'entry C', contentType: 'text' });
    assert.equal(capped.expand(a.id, 1, 1).status, 'expired');
    assert.equal(capped.list().length, 2);
  });

  it('detects stale snapshots when on-disk source file changes and honors rejectStale', () => {
    const src = join(dir, 'sample.ts');
    writeFileSync(src, 'line 1\nline 2\nline 3\n', 'utf8');
    const store = new SnapshotStore({ storeDir: join(dir, 'store'), workspaceRoot: dir, sessionId: 's' });
    const meta = store.save({ text: readFileSync(src, 'utf8'), contentType: 'code', sourcePath: src });

    writeFileSync(src, 'line 1\nMODIFIED\nline 3\n', 'utf8');
    const warnExp = store.expand(meta.id, 1, 3);
    assert.equal(warnExp.ok, true);
    assert.equal(warnExp.stale, true);
    assert.equal(warnExp.text, 'line 1\nline 2\nline 3');
    assert.ok(warnExp.warnings?.some(w => /changed on disk/i.test(w)));

    const rejExp = store.expand(meta.id, 1, 3, { rejectStale: true });
    assert.equal(rejExp.ok, false);
    assert.equal(rejExp.status, 'stale_rejected');
  });

  it('supports delete, prune, clearSession, and purgeWorkspace', () => {
    const store = new SnapshotStore({ storeDir: dir, workspaceRoot: '/ws/del', sessionId: 's' });
    const m1 = store.save({ text: 'one', contentType: 'text' });
    const m2 = store.save({ text: 'two', contentType: 'text' });
    assert.equal(store.delete(m1.id), true);
    assert.equal(store.expand(m1.id, 1, 1).status, 'expired');
    assert.equal(store.clearSession(), 1);
    assert.equal(store.expand(m2.id, 1, 1).status, 'expired');
    assert.equal(store.list().length, 0);
    store.purgeWorkspace();
    assert.equal(store.list().length, 0);
  });
});
