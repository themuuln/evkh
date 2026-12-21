import { existsSync, readFileSync } from 'node:fs';
import { scoreLinesLexical } from './scorer.ts';
import { compileSafeRegExp } from './security.ts';
import { sha256Hex, type SnapshotStore } from './store.ts';
import type { ArtifactSearchHit, ArtifactSearchResult } from './types.ts';

export interface ArtifactSearchOptions {
  snapshotId?: string;
  regex?: boolean;
  caseSensitive?: boolean;
  contextLines?: number;
  limit?: number;
}

/**
 * Extract simple literal anchor tokens from a regex so the inverted index
 * can safely narrow candidates (returns undefined for non-literal patterns).
 */
function extractRegexAnchor(pattern: string): string | undefined {
  const cleaned = pattern.replace(/\\./g, ' ').replace(/\[[^\]]*\]/g, ' ');
  const literals = cleaned.match(/[\p{L}\p{N}_]{4,}/gu);
  if (!literals || literals.length === 0) return undefined;
  // Refuse anchors adjacent to alternation '|' at top level.
  if (cleaned.includes('|')) return undefined;
  return literals.sort((a, b) => b.length - a.length)[0];
}

export function searchArtifacts(
  store: SnapshotStore,
  query: string,
  options: ArtifactSearchOptions = {},
): ArtifactSearchResult {
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 20)));
  const contextLines = Math.max(0, Math.min(5, Math.floor(options.contextLines ?? 1)));
  const warnings: string[] = [];

  if (!query || !query.trim()) {
    return {
      query,
      hits: [],
      totalMatches: 0,
      truncated: false,
      snapshotsSearched: 0,
      warnings: ['Empty query; no artifact search executed.'],
    };
  }

  let pattern: RegExp | undefined;
  if (options.regex) {
    try {
      pattern = compileSafeRegExp(query, options.caseSensitive ? '' : 'i');
    } catch (err) {
      return {
        query,
        hits: [],
        totalMatches: 0,
        truncated: false,
        snapshotsSearched: 0,
        warnings: [`Invalid regex pattern: ${err instanceof Error ? err.message : String(err)}`],
      };
    }
  }

  const allMetas = options.snapshotId
    ? (() => {
        const m = store.inspect(options.snapshotId!);
        return m ? [m] : [];
      })()
    : store.list();

  if (options.snapshotId && allMetas.length === 0) {
    warnings.push(`Snapshot ${options.snapshotId} not found or expired.`);
  }

  // Keep persistent inverted index synced and use it to prune snapshots/lines.
  const searchIndex = store.getSearchIndex();
  if (!options.snapshotId) {
    searchIndex.ensureSynced(allMetas, id => store.readRawText(id)?.text);
  } else if (allMetas.length === 1) {
    const raw = store.readRawText(allMetas[0].id)?.text;
    if (raw !== undefined) searchIndex.upsert(allMetas[0].id, allMetas[0].digest, raw);
  }

  let candidateMap: Map<string, Set<number>> | undefined;
  if (!pattern) {
    candidateMap = searchIndex.queryCandidates(query);
  } else {
    const anchor = extractRegexAnchor(query);
    if (anchor) {
      candidateMap = searchIndex.queryCandidates(anchor);
    }
  }

  const metas = candidateMap
    ? allMetas.filter(m => candidateMap!.has(m.id))
    : allMetas;

  const allHits: ArtifactSearchHit[] = [];
  let snapshotsSearched = 0;

  for (const meta of metas) {
    const loaded = store.readRawText(meta.id);
    if (!loaded) continue;
    snapshotsSearched++;

    let stale = false;
    if (meta.sourcePath) {
      if (!existsSync(meta.sourcePath)) stale = true;
      else if (meta.sourceDigest) {
        try {
          if (sha256Hex(readFileSync(meta.sourcePath, 'utf8')) !== meta.sourceDigest) stale = true;
        } catch {
          stale = true;
        }
      }
    }

    const lines = loaded.text.split('\n');
    if (pattern) {
      const candidateLines = candidateMap?.get(meta.id);
      const indices = candidateLines
        ? [...candidateLines].sort((a, b) => a - b)
        : Array.from({ length: lines.length }, (_, i) => i);
      for (const i of indices) {
        if (i < 0 || i >= lines.length || !pattern.test(lines[i])) continue;
        const start = Math.max(0, i - contextLines);
        const end = Math.min(lines.length, i + contextLines + 1);
        allHits.push({
          snapshotId: meta.id,
          sourcePath: meta.sourcePath,
          line: i + 1,
          snippet: lines.slice(start, end).join('\n'),
          score: 1,
          stale,
        });
      }
    } else {
      const scored = scoreLinesLexical(lines, [query], meta.sourcePath);
      const qLower = options.caseSensitive ? query : query.toLowerCase();
      const candidateLines = candidateMap?.get(meta.id);
      const indices = candidateLines
        ? [...candidateLines].sort((a, b) => a - b)
        : Array.from({ length: lines.length }, (_, i) => i);
      for (const i of indices) {
        if (i < 0 || i >= lines.length) continue;
        const lineCmp = options.caseSensitive ? lines[i] : lines[i].toLowerCase();
        const exact = lineCmp.includes(qLower);
        const s = scored.itemScores[i];
        if (!exact && s < 1.0) continue;
        const start = Math.max(0, i - contextLines);
        const end = Math.min(lines.length, i + contextLines + 1);
        allHits.push({
          snapshotId: meta.id,
          sourcePath: meta.sourcePath,
          line: i + 1,
          snippet: lines.slice(start, end).join('\n'),
          score: exact ? s + 5 : s,
          stale,
        });
      }
    }
  }

  allHits.sort((a, b) => b.score - a.score || a.snapshotId.localeCompare(b.snapshotId) || a.line - b.line);
  const totalMatches = allHits.length;
  const truncated = totalMatches > limit;
  if (truncated) {
    warnings.push(`Showing top ${limit} of ${totalMatches} matches; refine query or raise limit.`);
  }

  return {
    query,
    hits: allHits.slice(0, limit),
    totalMatches,
    truncated,
    snapshotsSearched,
    warnings,
  };
}
