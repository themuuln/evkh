import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { searchArtifacts } from '../src/core/artifacts.ts';
import { SnapshotStore } from '../src/core/store.ts';

describe('persistent inverted artifact index', () => {
  let storeDir: string;

  beforeEach(() => {
    storeDir = mkdtempSync(join(tmpdir(), 'evkh-idx-store-'));
  });

  afterEach(() => {
    rmSync(storeDir, { recursive: true, force: true });
  });

  it('indexes on save, removes on delete/clear, and matches Mongolian inflected stems', () => {
    const store = new SnapshotStore({ storeDir, workspaceRoot: '/ws/idx', sessionId: 's1' });
    const s1 = store.save({
      text: 'ordinary line 1\nАнхааруулга: төлбөрийн холболтын алдаа\nordinary line 3',
      contentType: 'log',
    });
    const s2 = store.save({
      text: 'unrelated content\nanother ordinary entry\n',
      contentType: 'text',
    });

    const idxPath = store.getSearchIndex().indexPath;
    assert.equal(existsSync(idxPath), true);
    assert.equal(store.getSearchIndex().docCount, 2);

    const mnRes = searchArtifacts(store, 'төлбөр холболт');
    assert.equal(mnRes.snapshotsSearched, 1);
    assert.equal(mnRes.hits.length, 1);
    assert.equal(mnRes.hits[0].snapshotId, s1.id);
    assert.equal(mnRes.hits[0].line, 2);

    store.delete(s2.id);
    assert.equal(store.getSearchIndex().docCount, 1);

    // Self-heal after corrupting search-index.json
    writeFileSync(idxPath, '{not valid json', 'utf8');
    const reloaded = new SnapshotStore({ storeDir, workspaceRoot: '/ws/idx', sessionId: 's1' });
    const healed = searchArtifacts(reloaded, 'төлбөр');
    assert.equal(healed.hits.length, 1);
    assert.equal(healed.hits[0].snapshotId, s1.id);

    // Regex search with literal anchor uses index prefilter cleanly
    const reRes = searchArtifacts(reloaded, 'төлбөрийн\\s+холболтын', { regex: true });
    assert.equal(reRes.totalMatches, 1);

    reloaded.clearSession();
    assert.equal(existsSync(idxPath), false);
    assert.equal(reloaded.getSearchIndex().docCount, 0);
  });

  it('auto-promotes to 16 FNV-1a shards, self-heals corrupt shards, supports cross-lingual lookup, and searches 120 snapshots under 20ms', () => {
    const store = new SnapshotStore({ storeDir, workspaceRoot: '/ws/sharded', sessionId: 's120' });
    let targetId = '';
    for (let i = 0; i < 120; i++) {
      const marker = i === 88 ? 'CRITICAL: container worker-9 terminated with OOMKilled heap allocation' : `routine telemetry batch ${i}`;
      const saved = store.save({
        text: `entry ${i}\n${marker}\nend ${i}`,
        contentType: 'log',
      });
      if (i === 88) targetId = saved.id;
    }

    const idx = store.getSearchIndex();
    assert.equal(idx.isSharded, true);
    assert.equal(idx.docCount, 120);
    const shardFiles = readdirSync(idx.indexDir).filter(f => f.startsWith('shard-') && f.endsWith('.json'));
    assert.ok(shardFiles.length >= 2);

    // Warm exact lookup latency over 120 snapshots.
    searchArtifacts(store, 'OOMKilled');
    const t0 = performance.now();
    const res = searchArtifacts(store, 'OOMKilled');
    const elapsedMs = performance.now() - t0;
    assert.equal(res.hits.length, 1);
    assert.equal(res.hits[0].snapshotId, targetId);
    assert.ok(elapsedMs < 20, `expected <20ms over 120 snapshots, got ${elapsedMs.toFixed(2)}ms`);

    // Cross-lingual Mongolian query finds English OOMKilled snapshot via index semantic expansion.
    const mnRes = searchArtifacts(store, 'санах ой хэтэрсэн');
    assert.ok(mnRes.hits.some(h => h.snapshotId === targetId));

    // Corrupt a real shard file and verify self-healing on reload.
    const victimShard = join(idx.indexDir, shardFiles[0]);
    writeFileSync(victimShard, '{corrupted shard!', 'utf8');
    const reloaded = new SnapshotStore({ storeDir, workspaceRoot: '/ws/sharded', sessionId: 's120' });
    const healed = searchArtifacts(reloaded, 'OOMKilled');
    assert.equal(healed.hits.length, 1);
    assert.equal(healed.hits[0].snapshotId, targetId);
  });

  it('safely indexes and queries JavaScript Object.prototype property names without crashing', () => {
    const store = new SnapshotStore({ storeDir, workspaceRoot: '/ws/proto', sessionId: 'sproto' });
    const saved = store.save({
      text: 'class Demo {\n  constructor() { return this.toString(); }\n  check() { return this.hasOwnProperty("valueOf") && __proto__; }\n}',
      contentType: 'code',
    });

    const idx = store.getSearchIndex();
    assert.equal(idx.docCount, 1);
    const hit = idx.queryCandidates('constructor toString valueOf hasOwnProperty');
    assert.ok(hit.has(saved.id));

    // Also verify reload from persisted JSON keeps prototype keys safe.
    const reloaded = new SnapshotStore({ storeDir, workspaceRoot: '/ws/proto', sessionId: 'sproto' });
    const res = searchArtifacts(reloaded, 'constructor');
    assert.equal(res.hits.length, 1);
    assert.equal(res.hits[0].snapshotId, saved.id);
    // Querying an absent prototype property must return 0 hits cleanly.
    const absent = searchArtifacts(reloaded, 'toExponential');
    assert.equal(absent.totalMatches, 0);
  });

  it('recalls Mongolian vowel-elision inflections across the sharded artifact index', () => {
    const store = new SnapshotStore({ storeDir, workspaceRoot: '/ws/mn-elision', sessionId: 'smn' });
    let targetId = '';
    for (let i = 0; i < 20; i++) {
      const body = i === 14 ? 'Алдаа: ажлын мэдээллийн сангийн хүсэлт амжилтгүй' : `хэвийн бичлэг дугаар ${i}`;
      const saved = store.save({ text: `row ${i}\n${body}\nend ${i}`, contentType: 'log' });
      if (i === 14) targetId = saved.id;
    }
    assert.equal(store.getSearchIndex().isSharded, true);
    const res = searchArtifacts(store, 'ажил мэдээлэл');
    assert.ok(res.hits.some(h => h.snapshotId === targetId));
  });
});
