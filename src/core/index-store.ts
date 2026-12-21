import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expandSemanticTerms } from './semantic-lite.ts';
import { buildQueryTerms, cyrillicConsonantKey, mongolianStem, morphPrefix, splitWords } from './tokenizer.ts';
import type { SnapshotMeta } from './types.ts';

interface IndexDocMeta {
  lineCount: number;
  digest: string;
}

type PostingsMap = Record<string, Array<[string, number[]]>>;

interface PersistedManifestV2 {
  version: 2;
  sharded: boolean;
  shardCount: number;
  docs: Record<string, IndexDocMeta>;
  /** Populated only when sharded === false (single atomic write for small sessions). */
  postings?: PostingsMap;
}

export interface ArtifactIndexOptions {
  shardThreshold?: number;
  maxTermsPerDoc?: number;
  maxLinesPerTermPerDoc?: number;
}

const DEFAULT_SHARD_COUNT = 16;
const DEFAULT_SHARD_THRESHOLD = 16;
const DEFAULT_MAX_TERMS_PER_DOC = 4096;
const DEFAULT_MAX_LINES_PER_TERM_PER_DOC = 512;
const HEX_NOISE_RE = /^[0-9a-f]{12,}$/;

function toNullProtoMap(raw?: PostingsMap): PostingsMap {
  const out = Object.create(null) as PostingsMap;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const key of Object.keys(raw)) {
      if (Array.isArray(raw[key])) out[key] = raw[key];
    }
  }
  return out;
}

function fnv1aHash(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(join(filePath, '..'), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, filePath);
}

/**
 * Persistent auto-sharded bounded inverted index for fast O(matched postings)
 * snapshot artifact search across both small sessions (1 atomic write) and
 * large sessions (16 FNV-1a lazy-loaded hash shards with self-healing).
 */
export class ArtifactIndex {
  readonly indexDir: string;
  readonly indexPath: string;
  readonly legacyIndexPath: string;
  readonly shardCount: number;
  readonly shardThreshold: number;
  readonly maxTermsPerDoc: number;
  readonly maxLinesPerTermPerDoc: number;

  private manifest: PersistedManifestV2;
  private loaded = false;
  private inlinePostings: PostingsMap = toNullProtoMap();
  private shardCache = new Map<number, PostingsMap>();
  private dirtyShards = new Set<number>();
  private shardsVerified = false;
  private corrupt = false;

  constructor(sessionDir: string, options: ArtifactIndexOptions = {}) {
    this.indexDir = join(sessionDir, 'search-index');
    this.indexPath = join(this.indexDir, 'manifest.json');
    this.legacyIndexPath = join(sessionDir, 'search-index.json');
    this.shardCount = DEFAULT_SHARD_COUNT;
    this.shardThreshold = Math.max(1, options.shardThreshold ?? DEFAULT_SHARD_THRESHOLD);
    this.maxTermsPerDoc = Math.max(64, options.maxTermsPerDoc ?? DEFAULT_MAX_TERMS_PER_DOC);
    this.maxLinesPerTermPerDoc = Math.max(16, options.maxLinesPerTermPerDoc ?? DEFAULT_MAX_LINES_PER_TERM_PER_DOC);
    this.manifest = {
      version: 2,
      sharded: false,
      shardCount: this.shardCount,
      docs: {},
      postings: toNullProtoMap(),
    };
  }

  shardPath(bucket: number): string {
    return join(this.indexDir, `shard-${bucket.toString(16)}.json`);
  }

  get isSharded(): boolean {
    this.ensureLoaded();
    return this.manifest.sharded;
  }

  private bucketFor(term: string): number {
    return fnv1aHash(term) % this.shardCount;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    this.shardCache.clear();
    this.dirtyShards.clear();
    this.corrupt = false;
    this.shardsVerified = false;

    if (!existsSync(this.indexPath)) {
      this.manifest = {
        version: 2,
        sharded: false,
        shardCount: this.shardCount,
        docs: {},
        postings: toNullProtoMap(),
      };
      this.inlinePostings = toNullProtoMap();
      return;
    }

    try {
      const parsed = JSON.parse(readFileSync(this.indexPath, 'utf8')) as PersistedManifestV2;
      if (
        parsed &&
        parsed.version === 2 &&
        typeof parsed.sharded === 'boolean' &&
        parsed.docs &&
        typeof parsed.docs === 'object'
      ) {
        const inline = parsed.sharded ? toNullProtoMap() : toNullProtoMap(parsed.postings);
        this.manifest = {
          version: 2,
          sharded: parsed.sharded,
          shardCount: parsed.shardCount === this.shardCount ? parsed.shardCount : this.shardCount,
          docs: parsed.docs,
          postings: parsed.sharded ? undefined : inline,
        };
        this.inlinePostings = inline;
        if (!parsed.sharded) this.shardsVerified = true;
        return;
      }
    } catch {
      // Corrupt manifest; self-heal on next ensureSynced.
    }

    this.corrupt = true;
    this.manifest = {
      version: 2,
      sharded: false,
      shardCount: this.shardCount,
      docs: {},
      postings: toNullProtoMap(),
    };
    this.inlinePostings = toNullProtoMap();
  }

  private loadShard(bucket: number): PostingsMap {
    const cached = this.shardCache.get(bucket);
    if (cached) return cached;
    const p = this.shardPath(bucket);
    if (!existsSync(p)) {
      const empty = toNullProtoMap();
      this.shardCache.set(bucket, empty);
      return empty;
    }
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8')) as PostingsMap;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const safe = toNullProtoMap(parsed);
        this.shardCache.set(bucket, safe);
        return safe;
      }
    } catch {
      // Corrupt shard detected.
    }
    this.corrupt = true;
    const empty = toNullProtoMap();
    this.shardCache.set(bucket, empty);
    return empty;
  }

  private verifyShardsIfNeeded(): boolean {
    if (!this.manifest.sharded || this.shardsVerified) return true;
    this.shardsVerified = true;
    for (let b = 0; b < this.shardCount; b++) {
      const p = this.shardPath(b);
      if (!existsSync(p)) continue;
      this.loadShard(b);
      if (this.corrupt) return false;
    }
    return true;
  }

  private persist(writeAllShards = false): void {
    mkdirSync(this.indexDir, { recursive: true, mode: 0o700 });
    if (this.manifest.sharded) {
      const buckets = writeAllShards
        ? Array.from({ length: this.shardCount }, (_, i) => i)
        : [...this.dirtyShards];
      for (const b of buckets) {
        const data = this.shardCache.get(b);
        if (!data) continue;
        if (Object.keys(data).length === 0) {
          try {
            if (existsSync(this.shardPath(b))) unlinkSync(this.shardPath(b));
          } catch {
            // Ignore cleanup failure.
          }
        } else {
          atomicWriteJson(this.shardPath(b), data);
        }
      }
      this.dirtyShards.clear();
      atomicWriteJson(this.indexPath, {
        version: 2,
        sharded: true,
        shardCount: this.shardCount,
        docs: this.manifest.docs,
      });
    } else {
      atomicWriteJson(this.indexPath, {
        version: 2,
        sharded: false,
        shardCount: this.shardCount,
        docs: this.manifest.docs,
        postings: this.inlinePostings,
      });
    }
  }

  private promoteToSharded(): void {
    if (this.manifest.sharded) return;
    this.manifest.sharded = true;
    this.manifest.postings = undefined;
    this.shardCache.clear();
    this.dirtyShards.clear();

    for (const [term, entries] of Object.entries(this.inlinePostings)) {
      const b = this.bucketFor(term);
      let shard = this.shardCache.get(b);
      if (!shard) {
        shard = toNullProtoMap();
        this.shardCache.set(b, shard);
      }
      shard[term] = entries;
      this.dirtyShards.add(b);
    }
    this.inlinePostings = toNullProtoMap();
    this.shardsVerified = true;
  }

  private extractTermsByLine(text: string): Map<string, number[]> {
    const byTerm = new Map<string, number[]>();
    const lines = text ? text.split('\n') : [];
    for (let i = 0; i < lines.length; i++) {
      const seen = new Set<string>();
      for (const tok of splitWords(lines[i])) {
        if (tok.length < 2 && !/\d/.test(tok)) continue;
        seen.add(tok);
        if (tok.length >= 4 && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(tok)) {
          const stem = morphPrefix(tok);
          if (stem && stem.length >= 4 && stem !== tok) seen.add(`~${stem}`);
          if (tok.length >= 5) seen.add(`~${tok.slice(0, 5)}`);
          if (tok.length >= 4 && tok.length <= 9) seen.add(`~${tok.slice(0, 4)}`);
          const mnStem = mongolianStem(tok);
          if (mnStem && mnStem.length >= 3 && mnStem !== tok) seen.add(`~${mnStem}`);
          const cKey = cyrillicConsonantKey(tok);
          if (cKey.length >= 3) seen.add(`~c:${cKey}`);
        }
      }
      for (const term of seen) {
        let arr = byTerm.get(term);
        if (!arr) {
          arr = [];
          byTerm.set(term, arr);
        }
        if (arr.length < this.maxLinesPerTermPerDoc) {
          arr.push(i);
        }
      }
    }

    if (byTerm.size <= this.maxTermsPerDoc) return byTerm;

    // Prioritize non-hex meaningful terms over high-cardinality hex/UUID noise.
    const ranked = [...byTerm.entries()].sort(([ta, la], [tb, lb]) => {
      const aHex = HEX_NOISE_RE.test(ta.replace(/^~/, '')) ? 1 : 0;
      const bHex = HEX_NOISE_RE.test(tb.replace(/^~/, '')) ? 1 : 0;
      if (aHex !== bHex) return aHex - bHex;
      return lb.length - la.length || ta.localeCompare(tb);
    });
    const capped = new Map<string, number[]>();
    for (let i = 0; i < this.maxTermsPerDoc; i++) {
      capped.set(ranked[i][0], ranked[i][1]);
    }
    return capped;
  }

  private removeFromPostingsMap(map: PostingsMap, snapshotId: string): boolean {
    let changed = false;
    for (const term of Object.keys(map)) {
      const entries = map[term];
      const next = entries.filter(pair => pair[0] !== snapshotId);
      if (next.length === 0) {
        delete map[term];
        changed = true;
      } else if (next.length !== entries.length) {
        map[term] = next;
        changed = true;
      }
    }
    return changed;
  }

  private removeFromPostings(snapshotId: string): void {
    if (!this.manifest.sharded) {
      this.removeFromPostingsMap(this.inlinePostings, snapshotId);
      return;
    }
    for (let b = 0; b < this.shardCount; b++) {
      if (!existsSync(this.shardPath(b)) && !this.shardCache.has(b)) continue;
      const shard = this.loadShard(b);
      if (this.removeFromPostingsMap(shard, snapshotId)) {
        this.dirtyShards.add(b);
      }
    }
  }

  upsert(snapshotId: string, digest: string, text: string, flush = true): void {
    this.ensureLoaded();
    const existing = this.manifest.docs[snapshotId];
    if (existing && existing.digest === digest) return;

    if (existing) this.removeFromPostings(snapshotId);
    const nextDocCount = Object.keys(this.manifest.docs).length + (existing ? 0 : 1);
    const promoted = !this.manifest.sharded && nextDocCount >= this.shardThreshold;
    if (promoted) this.promoteToSharded();

    const byTerm = this.extractTermsByLine(text);
    for (const [term, lineIndices] of byTerm) {
      if (this.manifest.sharded) {
        const b = this.bucketFor(term);
        const shard = this.loadShard(b);
        let arr = Object.hasOwn(shard, term) && Array.isArray(shard[term]) ? shard[term] : undefined;
        if (!arr) {
          arr = [];
          shard[term] = arr;
        }
        arr.push([snapshotId, lineIndices]);
        this.dirtyShards.add(b);
      } else {
        let arr =
          Object.hasOwn(this.inlinePostings, term) && Array.isArray(this.inlinePostings[term])
            ? this.inlinePostings[term]
            : undefined;
        if (!arr) {
          arr = [];
          this.inlinePostings[term] = arr;
        }
        arr.push([snapshotId, lineIndices]);
      }
    }

    this.manifest.docs[snapshotId] = {
      lineCount: text ? text.split('\n').length : 0,
      digest,
    };
    if (flush) this.persist(promoted);
  }

  remove(snapshotId: string, flush = true): void {
    this.ensureLoaded();
    if (!this.manifest.docs[snapshotId]) return;
    delete this.manifest.docs[snapshotId];
    this.removeFromPostings(snapshotId);
    if (flush) this.persist();
  }

  clear(): void {
    this.loaded = true;
    this.corrupt = false;
    this.shardsVerified = true;
    this.inlinePostings = toNullProtoMap();
    this.shardCache.clear();
    this.dirtyShards.clear();
    this.manifest = {
      version: 2,
      sharded: false,
      shardCount: this.shardCount,
      docs: {},
      postings: toNullProtoMap(),
    };
    try {
      if (existsSync(this.indexDir)) rmSync(this.indexDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failure.
    }
    try {
      if (existsSync(this.legacyIndexPath)) unlinkSync(this.legacyIndexPath);
    } catch {
      // Ignore cleanup failure.
    }
  }

  get docCount(): number {
    this.ensureLoaded();
    return Object.keys(this.manifest.docs).length;
  }

  /**
   * Ensure the persisted index matches the live snapshot metadata list.
   * Automatically rebuilds missing/corrupted/stale entries and removes deleted/evicted ones.
   */
  ensureSynced(
    metas: SnapshotMeta[],
    readBlob: (snapshotId: string) => string | undefined,
  ): void {
    this.ensureLoaded();
    if (this.manifest.sharded && !this.verifyShardsIfNeeded()) {
      // Corrupt shard detected: reset and rebuild cleanly from live blobs.
      this.clear();
      this.loaded = true;
    } else if (this.corrupt) {
      this.clear();
      this.loaded = true;
    }

    const liveIds = new Set(metas.map(m => m.id));
    let dirty = false;

    for (const indexedId of Object.keys(this.manifest.docs)) {
      if (!liveIds.has(indexedId)) {
        this.remove(indexedId, false);
        dirty = true;
      }
    }

    for (const meta of metas) {
      const existing = this.manifest.docs[meta.id];
      if (existing && existing.digest === meta.digest) continue;
      const text = readBlob(meta.id);
      if (text === undefined) continue;
      this.upsert(meta.id, meta.digest, text, false);
      dirty = true;
    }

    if (dirty || (metas.length > 0 && !existsSync(this.indexPath))) {
      this.persist(this.manifest.sharded && this.dirtyShards.size > 0);
    }
  }

  private lookupPostingsKey(key: string): Array<[string, number[]]> | undefined {
    const map = this.manifest.sharded ? this.loadShard(this.bucketFor(key)) : this.inlinePostings;
    if (!Object.hasOwn(map, key)) return undefined;
    const val = map[key];
    return Array.isArray(val) ? val : undefined;
  }

  private addTermsToCandidates(terms: Iterable<string>, candidates: Map<string, Set<number>>): void {
    const addKey = (key: string): void => {
      const list = this.lookupPostingsKey(key);
      if (!list) return;
      for (const [snapId, lineNums] of list) {
        let set = candidates.get(snapId);
        if (!set) {
          set = new Set<number>();
          candidates.set(snapId, set);
        }
        for (const ln of lineNums) set.add(ln);
      }
    };

    for (const term of terms) {
      addKey(term);
      if (term.length >= 4 && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(term)) {
        addKey(`~${term}`);
        const stem = morphPrefix(term);
        if (stem && stem.length >= 4) addKey(`~${stem}`);
        if (term.length >= 5) addKey(`~${term.slice(0, 5)}`);
        if (term.length >= 4 && term.length <= 9) addKey(`~${term.slice(0, 4)}`);
        const mnStem = mongolianStem(term);
        if (mnStem && mnStem.length >= 3) addKey(`~${mnStem}`);
        const cKey = cyrillicConsonantKey(term);
        if (cKey.length >= 3) addKey(`~c:${cKey}`);
      }
    }
  }

  /**
   * Look up candidate (snapshotId -> Set of 0-based line indices) in O(query terms)
   * shard reads, matching exact tokens, morphological prefixes, and (when few
   * direct hits exist) bilingual semantic concept expansions.
   */
  queryCandidates(query: string): Map<string, Set<number>> {
    this.ensureLoaded();
    const qTerms = buildQueryTerms(query);
    const candidates = new Map<string, Set<number>>();
    if (!qTerms.size) return candidates;

    this.addTermsToCandidates(qTerms.keys(), candidates);
    if (candidates.size < 5) {
      const expanded = expandSemanticTerms(query, new Set(qTerms.keys()));
      if (expanded.size > 0) {
        this.addTermsToCandidates(expanded.keys(), candidates);
      }
    }
    return candidates;
  }
}
