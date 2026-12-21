import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ArtifactIndex } from './index-store.ts';
import type { ContentType, ExpandResult, FoldTrace, SnapshotMeta } from './types.ts';

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024; // 32 MiB
const MAX_TOMBSTONES = 500;

interface StoreIndex {
  version: 1;
  workspaceId: string;
  sessionId: string;
  entries: SnapshotMeta[];
  tombstones: Record<string, number>; // id -> evicted/expired timestamp
}

export interface SnapshotStoreOptions {
  storeDir?: string;
  workspaceRoot: string;
  sessionId?: string;
  ttlMs?: number;
  maxEntries?: number;
  maxBytes?: number;
}

export interface SaveSnapshotInput {
  text: string;
  contentType: ContentType;
  tool?: string;
  sourcePath?: string;
  sourceDigest?: string;
  sourceMtimeMs?: number;
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeMkdir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return;
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Non-POSIX filesystems ignore chmod.
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, filePath);
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const LOCK_TIMEOUT_MS = 500;
const LOCK_STALE_MS = 5000;

export class SnapshotStore {
  readonly baseDir: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly sessionDir: string;
  readonly blobsDir: string;
  readonly indexPath: string;
  readonly ttlMs: number;
  readonly maxEntries: number;
  readonly maxBytes: number;
  private readonly searchIndex: ArtifactIndex;

  constructor(options: SnapshotStoreOptions) {
    this.baseDir =
      options.storeDir ||
      process.env.EVKH_STORE_DIR ||
      process.env.SPOTLIGHT_STORE_DIR ||
      join(tmpdir(), 'evkh-store');
    this.workspaceId = sha256Hex(options.workspaceRoot).slice(0, 16);
    this.sessionId = sha256Hex(options.sessionId || 'default').slice(0, 16);
    this.sessionDir = join(this.baseDir, this.workspaceId, this.sessionId);
    this.blobsDir = join(this.sessionDir, 'blobs');
    this.indexPath = join(this.sessionDir, 'index.json');
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.maxBytes = Math.max(1024, options.maxBytes ?? DEFAULT_MAX_BYTES);
    this.ensureDirs();
    this.searchIndex = new ArtifactIndex(this.sessionDir);
  }

  getSearchIndex(): ArtifactIndex {
    return this.searchIndex;
  }

  private ensureDirs(): void {
    safeMkdir(this.baseDir);
    safeMkdir(join(this.baseDir, this.workspaceId));
    safeMkdir(this.sessionDir);
    safeMkdir(this.blobsDir);
  }

  private loadIndex(): StoreIndex {
    if (!existsSync(this.blobsDir)) this.ensureDirs();
    if (!existsSync(this.indexPath)) {
      return {
        version: 1,
        workspaceId: this.workspaceId,
        sessionId: this.sessionId,
        entries: [],
        tombstones: {},
      };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.indexPath, 'utf8')) as StoreIndex;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.entries)) {
        return {
          version: 1,
          workspaceId: this.workspaceId,
          sessionId: this.sessionId,
          entries: parsed.entries,
          tombstones: parsed.tombstones && typeof parsed.tombstones === 'object' ? parsed.tombstones : {},
        };
      }
    } catch {
      // Recover cleanly from corrupt index.
    }
    return {
      version: 1,
      workspaceId: this.workspaceId,
      sessionId: this.sessionId,
      entries: [],
      tombstones: {},
    };
  }

  private saveIndex(index: StoreIndex): void {
    // Bound tombstones size.
    const keys = Object.keys(index.tombstones);
    if (keys.length > MAX_TOMBSTONES) {
      keys.sort((a, b) => (index.tombstones[a] ?? 0) - (index.tombstones[b] ?? 0));
      for (const oldKey of keys.slice(0, keys.length - MAX_TOMBSTONES)) {
        delete index.tombstones[oldKey];
      }
    }
    atomicWriteJson(this.indexPath, index);
  }

  private blobPath(id: string): string {
    if (!/^[a-f0-9]{12,64}$/.test(id)) {
      throw new Error(`Invalid snapshot id: ${id}`);
    }
    return join(this.blobsDir, `${id}.blob`);
  }

  private tracePath(id: string): string {
    if (!/^[a-f0-9]{12,64}$/.test(id)) {
      throw new Error(`Invalid snapshot id: ${id}`);
    }
    return join(this.blobsDir, `${id}.trace.json`);
  }

  private removeBlobQuietly(id: string): void {
    try {
      unlinkSync(this.blobPath(id));
    } catch {
      // Already removed.
    }
    try {
      unlinkSync(this.tracePath(id));
    } catch {
      // No trace sidecar or already removed.
    }
  }

  saveTrace(snapshotId: string, trace: FoldTrace): void {
    try {
      const target = this.tracePath(snapshotId);
      const tmpPath = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmpPath, JSON.stringify(trace), { encoding: 'utf8', mode: 0o600 });
      renameSync(tmpPath, target);
    } catch {
      // Trace sidecars are best-effort UI metadata; never break folding.
    }
  }

  readTrace(snapshotId: string): FoldTrace | undefined {
    try {
      const target = this.tracePath(snapshotId);
      if (!existsSync(target)) return undefined;
      const parsed = JSON.parse(readFileSync(target, 'utf8')) as FoldTrace;
      if (parsed && parsed.version === 1 && parsed.snapshotId === snapshotId && typeof parsed.reasons === 'string') {
        return parsed;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  private existsInOtherScope(id: string): boolean {
    if (!/^[a-f0-9]{12,64}$/.test(id)) return false;
    try {
      if (!existsSync(this.baseDir)) return false;
      for (const ws of readdirSync(this.baseDir)) {
        const wsPath = join(this.baseDir, ws);
        let sessions: string[] = [];
        try {
          sessions = readdirSync(wsPath);
        } catch {
          continue;
        }
        for (const sess of sessions) {
          if (ws === this.workspaceId && sess === this.sessionId) continue;
          const otherBlob = join(wsPath, sess, 'blobs', `${id}.blob`);
          if (existsSync(otherBlob)) return true;
        }
      }
    } catch {
      return false;
    }
    return false;
  }

  private pruneIndex(index: StoreIndex, now = Date.now()): number {
    let removed = 0;
    const kept: SnapshotMeta[] = [];
    for (const meta of index.entries) {
      if (now > meta.expiresAt) {
        this.removeBlobQuietly(meta.id);
        this.searchIndex.remove(meta.id, false);
        index.tombstones[meta.id] = now;
        removed++;
      } else {
        kept.push(meta);
      }
    }
    // Enforce maxEntries & maxBytes using LRU eviction (oldest lastAccessedAt first).
    kept.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt || a.createdAt - b.createdAt);
    let totalBytes = kept.reduce((sum, e) => sum + e.byteLength, 0);
    while (kept.length > this.maxEntries || totalBytes > this.maxBytes) {
      const victim = kept.shift();
      if (!victim) break;
      this.removeBlobQuietly(victim.id);
      this.searchIndex.remove(victim.id, false);
      index.tombstones[victim.id] = now;
      totalBytes -= victim.byteLength;
      removed++;
    }
    index.entries = kept;
    return removed;
  }

  private withIndexLock<T>(fn: () => T): T {
    this.ensureDirs();
    const lockPath = join(this.sessionDir, 'index.lock');
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    let fd: number | undefined;
    while (fd === undefined) {
      try {
        fd = openSync(lockPath, 'wx', 0o600);
        break;
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code !== 'EEXIST') break;
        try {
          const st = statSync(lockPath);
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
            unlinkSync(lockPath);
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() >= deadline) break;
        sleepSync(5);
      }
    }
    try {
      return fn();
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd); } catch { /* ignore */ }
        try { unlinkSync(lockPath); } catch { /* ignore */ }
      }
    }
  }

  save(input: SaveSnapshotInput): SnapshotMeta {
    // Fast read-only dedup path avoids creating/unlinking index.lock on repeated identical saves.
    const now = Date.now();
    const digest = sha256Hex(input.text);
    const fastIndex = this.loadIndex();
    const fastHit = fastIndex.entries.find(
      e => e.digest === digest && e.sourcePath === input.sourcePath && e.expiresAt > now,
    );
    if (fastHit && existsSync(this.blobPath(fastHit.id))) {
      const mtimeUnchanged = input.sourceMtimeMs === undefined || fastHit.sourceMtimeMs === input.sourceMtimeMs;
      const needsToolPromotion = input.tool === 'read' && fastHit.tool !== 'read';
      if (!needsToolPromotion && now - fastHit.lastAccessedAt < 1000 && mtimeUnchanged) {
        return fastHit;
      }
    }
    return this.withIndexLock(() => this.saveUnlocked(input, digest));
  }

  private saveUnlocked(input: SaveSnapshotInput, precomputedDigest?: string): SnapshotMeta {
    const now = Date.now();
    const index = this.loadIndex();
    const digest = precomputedDigest ?? sha256Hex(input.text);
    const buf = Buffer.from(input.text, 'utf8');
    const lineCount = input.text ? input.text.split('\n').length : 0;

    // Deduplicate identical immutable snapshot in same scope when source metadata matches.
    const existing = index.entries.find(
      e =>
        e.digest === digest &&
        e.sourcePath === input.sourcePath &&
        e.expiresAt > now,
    );
    if (existing && existsSync(this.blobPath(existing.id))) {
      const mtimeUnchanged = input.sourceMtimeMs === undefined || existing.sourceMtimeMs === input.sourceMtimeMs;
      // Promote non-read snapshots (e.g. outline/symbol) to 'read' once an actual read occurs,
      // so subsequent readFile calls correctly detect unchanged/diff without duplicating blobs.
      const needsToolPromotion = input.tool === 'read' && existing.tool !== 'read';
      if (!needsToolPromotion && now - existing.lastAccessedAt < 1000 && mtimeUnchanged) {
        return existing;
      }
      if (needsToolPromotion) existing.tool = 'read';
      existing.lastAccessedAt = now;
      existing.expiresAt = now + this.ttlMs;
      if (input.sourceMtimeMs !== undefined) existing.sourceMtimeMs = input.sourceMtimeMs;
      this.saveIndex(index);
      return existing;
    }

    // Include workspace+session+digest+salt so IDs are collision-free across scopes.
    const id = sha256Hex(`${this.workspaceId}:${this.sessionId}:${digest}:${input.sourcePath ?? ''}:${now}:${randomBytes(4).toString('hex')}`).slice(0, 16);
    const meta: SnapshotMeta = {
      id,
      workspaceId: this.workspaceId,
      sessionId: this.sessionId,
      digest,
      sourcePath: input.sourcePath,
      sourceDigest: input.sourceDigest ?? (input.sourcePath ? digest : undefined),
      sourceMtimeMs: input.sourceMtimeMs,
      tool: input.tool,
      contentType: input.contentType,
      lineCount,
      byteLength: buf.length,
      createdAt: now,
      lastAccessedAt: now,
      expiresAt: now + this.ttlMs,
    };

    const target = this.blobPath(id);
    const tmpTarget = `${target}.${process.pid}.tmp`;
    writeFileSync(tmpTarget, buf, { mode: 0o600 });
    renameSync(tmpTarget, target);

    index.entries.push(meta);
    this.pruneIndex(index, now);
    this.saveIndex(index);
    this.searchIndex.upsert(meta.id, meta.digest, input.text);
    return meta;
  }

  inspect(snapshotId: string): SnapshotMeta | undefined {
    const index = this.loadIndex();
    const meta = index.entries.find(e => e.id === snapshotId);
    if (!meta) return undefined;
    if (Date.now() > meta.expiresAt) return undefined;
    return meta;
  }

  readRawText(snapshotId: string): { meta: SnapshotMeta; text: string } | undefined {
    const index = this.loadIndex();
    const meta = index.entries.find(e => e.id === snapshotId);
    if (!meta || Date.now() > meta.expiresAt) return undefined;
    const p = this.blobPath(snapshotId);
    if (!existsSync(p)) return undefined;
    const text = readFileSync(p, 'utf8');
    if (sha256Hex(text) !== meta.digest) return undefined;
    return { meta, text };
  }

  findLatestBySourcePath(
    canonicalPath: string,
    options?: { tools?: string[] },
  ): { meta: SnapshotMeta; text: string } | undefined {
    const now = Date.now();
    const index = this.loadIndex();
    const toolFilter = options?.tools?.length ? new Set(options.tools) : undefined;
    const matches = index.entries
      .filter(
        e =>
          e.sourcePath === canonicalPath &&
          e.expiresAt > now &&
          (!toolFilter || (e.tool !== undefined && toolFilter.has(e.tool))),
      )
      .sort((a, b) => b.createdAt - a.createdAt);
    for (const meta of matches) {
      const p = this.blobPath(meta.id);
      if (!existsSync(p)) continue;
      const text = readFileSync(p, 'utf8');
      if (sha256Hex(text) !== meta.digest) continue;
      return { meta, text };
    }
    return undefined;
  }

  expand(
    snapshotId: string,
    startLine: number,
    endLine: number,
    options: { rejectStale?: boolean } = {},
  ): ExpandResult {
    if (!/^[a-f0-9]{12,64}$/.test(snapshotId)) {
      return {
        ok: false,
        status: 'not_found',
        snapshotId,
        error: `Invalid snapshot ID format: ${snapshotId}`,
      };
    }

    const now = Date.now();
    const index = this.loadIndex();
    const idx = index.entries.findIndex(e => e.id === snapshotId);

    if (idx === -1) {
      if (index.tombstones[snapshotId] !== undefined) {
        return {
          ok: false,
          status: 'expired',
          snapshotId,
          error: `Snapshot ${snapshotId} expired or was evicted by retention policy.`,
        };
      }
      if (this.existsInOtherScope(snapshotId)) {
        return {
          ok: false,
          status: 'forbidden',
          snapshotId,
          error: `Snapshot ${snapshotId} belongs to a different workspace or session scope.`,
        };
      }
      return {
        ok: false,
        status: 'not_found',
        snapshotId,
        error: `Snapshot ${snapshotId} was not found.`,
      };
    }

    const meta = index.entries[idx];
    if (now > meta.expiresAt) {
      this.removeBlobQuietly(meta.id);
      index.entries.splice(idx, 1);
      index.tombstones[meta.id] = now;
      this.saveIndex(index);
      return {
        ok: false,
        status: 'expired',
        snapshotId,
        sourcePath: meta.sourcePath,
        error: `Snapshot ${snapshotId} has expired.`,
      };
    }

    const path = this.blobPath(meta.id);
    if (!existsSync(path)) {
      return {
        ok: false,
        status: 'corrupted',
        snapshotId,
        sourcePath: meta.sourcePath,
        error: `Snapshot blob missing on disk for ${snapshotId}.`,
      };
    }

    const text = readFileSync(path, 'utf8');
    const actualDigest = sha256Hex(text);
    if (actualDigest !== meta.digest) {
      return {
        ok: false,
        status: 'corrupted',
        snapshotId,
        sourcePath: meta.sourcePath,
        digest: actualDigest,
        error: `Snapshot integrity check failed (expected ${meta.digest.slice(0, 12)}, got ${actualDigest.slice(0, 12)}).`,
      };
    }

    if (
      !Number.isInteger(startLine) ||
      !Number.isInteger(endLine) ||
      startLine < 1 ||
      endLine < startLine ||
      endLine > meta.lineCount
    ) {
      return {
        ok: false,
        status: 'invalid_range',
        snapshotId,
        sourcePath: meta.sourcePath,
        totalLines: meta.lineCount,
        error: `Requested line range ${startLine}-${endLine} is out of bounds (valid: 1-${meta.lineCount}).`,
      };
    }

    // Check staleness if snapshot originated from a real file path.
    let stale = false;
    let currentDigest: string | undefined;
    const warnings: string[] = [];
    if (meta.sourcePath) {
      try {
        if (!existsSync(meta.sourcePath)) {
          stale = true;
          warnings.push(`Source file no longer exists on disk (${meta.sourcePath}); returning immutable snapshot.`);
        } else {
          const diskText = readFileSync(meta.sourcePath, 'utf8');
          currentDigest = sha256Hex(diskText);
          if (meta.sourceDigest && currentDigest !== meta.sourceDigest) {
            stale = true;
            warnings.push(
              `Source file changed on disk since snapshot (snapshot=${meta.sourceDigest.slice(0, 12)}, current=${currentDigest.slice(0, 12)}); returning immutable snapshot.`,
            );
          }
        }
      } catch {
        stale = true;
        warnings.push(`Unable to re-read source file (${meta.sourcePath}) to verify freshness.`);
      }
    }

    if (stale && options.rejectStale) {
      return {
        ok: false,
        status: 'stale_rejected',
        snapshotId,
        sourcePath: meta.sourcePath,
        stale: true,
        currentDigest,
        digest: meta.digest,
        totalLines: meta.lineCount,
        warnings,
        error: `Snapshot ${snapshotId} is stale because source file changed or was removed.`,
      };
    }

    meta.lastAccessedAt = now;
    this.withIndexLock(() => {
      const fresh = this.loadIndex();
      const target = fresh.entries.find(e => e.id === meta.id);
      if (target) {
        target.lastAccessedAt = now;
        this.saveIndex(fresh);
      }
    });

    const lines = text.split('\n');
    const slice = lines.slice(startLine - 1, endLine).join('\n');
    return {
      ok: true,
      status: 'ok',
      snapshotId,
      sourcePath: meta.sourcePath,
      startLine,
      endLine,
      totalLines: meta.lineCount,
      text: slice,
      digest: meta.digest,
      stale,
      currentDigest,
      warnings: warnings.length ? warnings : undefined,
    };
  }

  list(): SnapshotMeta[] {
    const now = Date.now();
    const index = this.loadIndex();
    const removed = this.pruneIndex(index, now);
    if (removed > 0) this.saveIndex(index);
    return index.entries.slice().sort((a, b) => b.createdAt - a.createdAt);
  }

  delete(snapshotId: string): boolean {
    return this.withIndexLock(() => {
      const index = this.loadIndex();
      const idx = index.entries.findIndex(e => e.id === snapshotId);
      if (idx === -1) return false;
      this.removeBlobQuietly(snapshotId);
      this.searchIndex.remove(snapshotId);
      index.entries.splice(idx, 1);
      index.tombstones[snapshotId] = Date.now();
      this.saveIndex(index);
      return true;
    });
  }

  prune(): number {
    return this.withIndexLock(() => {
      const index = this.loadIndex();
      const removed = this.pruneIndex(index, Date.now());
      this.saveIndex(index);
      return removed;
    });
  }

  clearSession(): number {
    return this.withIndexLock(() => {
      const index = this.loadIndex();
      const count = index.entries.length;
      for (const meta of index.entries) {
        this.removeBlobQuietly(meta.id);
        index.tombstones[meta.id] = Date.now();
      }
      index.entries = [];
      this.saveIndex(index);
      this.searchIndex.clear();
      return count;
    });
  }

  purgeWorkspace(): void {
    rmSync(join(this.baseDir, this.workspaceId), { recursive: true, force: true });
    this.ensureDirs();
    this.searchIndex.clear();
  }
}
