import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { extractOutline, type OutlineLanguage, type OutlineSymbol, type SymbolKind } from './outline.ts';
import {
  DEFAULT_EXCLUDED_DIRS,
  isBinaryBuffer,
  isSecretPath,
  resolveSafeWorkspacePath,
} from './security.ts';

export type SymbolLookupMode = 'all' | 'definitions' | 'references';

export interface SymbolDefinition {
  file: string;
  canonicalPath: string;
  language: OutlineLanguage;
  kind: SymbolKind;
  name: string;
  signature: string;
  /** 1-based inclusive start line */
  startLine: number;
  /** 1-based inclusive end line */
  endLine: number;
  exported: boolean;
  parent?: string;
  body?: string;
  bodyTruncated?: boolean;
  snapshotId?: string;
}

export interface SymbolReference {
  file: string;
  /** 1-based line number */
  line: number;
  /** 1-based column number */
  column: number;
  snippet: string;
  enclosingSymbol?: string;
}

export interface SymbolLookupOptions {
  name: string;
  mode?: SymbolLookupMode;
  path?: string;
  glob?: string;
  caseSensitive?: boolean;
  includeBody?: boolean;
  maxBodyLines?: number;
  maxResults?: number;
  maxFileBytes?: number;
}

export interface SymbolLookupResult {
  name: string;
  mode: SymbolLookupMode;
  filesScanned: number;
  definitions: SymbolDefinition[];
  references: SymbolReference[];
  truncated: boolean;
  formatted: string;
  warnings: string[];
  report?: string;
}

const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_BODY_LINES = 80;
const DEFAULT_MAX_RESULTS = 100;

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE_STAR::/g, '.*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`(?:^|/)${escaped}$`, 'i');
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPureCommentLine(trimmed: string, lang: OutlineLanguage): boolean {
  if (!trimmed) return true;
  if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return true;
  if ((lang === 'python' || lang === 'unknown') && trimmed.startsWith('#')) return true;
  return false;
}

function findEnclosingSymbol(symbols: OutlineSymbol[], lineNumber: number): string | undefined {
  let best: OutlineSymbol | undefined;
  let bestSpan = Infinity;
  for (const sym of symbols) {
    if (sym.kind === 'heading' || sym.kind === 'key') continue;
    if (lineNumber >= sym.startLine && lineNumber <= sym.endLine) {
      const span = sym.endLine - sym.startLine;
      if (span < bestSpan || (span === bestSpan && sym.depth > (best?.depth ?? -1))) {
        best = sym;
        bestSpan = span;
      }
    }
  }
  return best?.name;
}

export function formatSymbolLookup(result: Omit<SymbolLookupResult, 'formatted'>): string {
  const header = `[evkh symbol: name=${result.name} | defs=${result.definitions.length} | refs=${result.references.length} | files=${result.filesScanned}]`;
  const lines: string[] = [header];

  if (result.definitions.length === 0 && result.references.length === 0) {
    lines.push(`(no definitions or references found for "${result.name}")`);
    return lines.join('\n');
  }

  if (result.definitions.length > 0) {
    lines.push('Definitions:');
    for (const def of result.definitions) {
      const snapTag = def.snapshotId ? ` [snapshot=${def.snapshotId}]` : '';
      const parentTag = def.parent ? ` in ${def.parent}` : '';
      lines.push(`  ${def.file}:L${def.startLine}-L${def.endLine} (${def.kind}${parentTag})${snapTag}`);
      lines.push(`    ${def.signature}`);
      if (def.body !== undefined) {
        for (const bodyLine of def.body.split('\n')) {
          lines.push(`    | ${bodyLine}`);
        }
        if (def.bodyTruncated) {
          lines.push(`    | ... (body truncated; use evkh_expand to read full span)`);
        }
      }
    }
  }

  if (result.references.length > 0) {
    lines.push('References:');
    for (const ref of result.references) {
      const enc = ref.enclosingSymbol ? ` (in ${ref.enclosingSymbol})` : '';
      lines.push(`  ${ref.file}:${ref.line}${enc}: ${ref.snippet}`);
    }
  }

  if (result.truncated) {
    lines.push('(results truncated at max_results; scope with path or glob to see more)');
  }
  if (result.definitions.some(d => Boolean(d.snapshotId))) {
    lines.push('Use evkh_expand(snapshot_id, startLine, endLine) to read any definition verbatim.');
  }
  return lines.join('\n');
}

/**
 * Zero-dependency cross-file workspace symbol definition & reference lookup.
 * Respects workspace root jail, symlink safety, secret exclusions, and binary/size guards.
 */
export function lookupWorkspaceSymbols(
  workspaceRoots: string[],
  options: SymbolLookupOptions,
): SymbolLookupResult {
  const name = (options.name ?? '').trim();
  if (!name) {
    throw new Error('Symbol name is required.');
  }

  const mode: SymbolLookupMode = options.mode ?? 'all';
  const caseSensitive = Boolean(options.caseSensitive);
  const includeBody = Boolean(options.includeBody);
  const maxBodyLines = Math.max(1, Math.min(400, Math.floor(options.maxBodyLines ?? DEFAULT_MAX_BODY_LINES)));
  const maxResults = Math.max(1, Math.min(500, Math.floor(options.maxResults ?? DEFAULT_MAX_RESULTS)));
  const maxFileBytes = Math.max(1024, options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);

  const baseDir = options.path
    ? resolveSafeWorkspacePath(options.path, workspaceRoots).canonicalPath
    : workspaceRoots[0];
  const globRe = options.glob ? globToRegExp(options.glob) : undefined;
  const nameTarget = caseSensitive ? name : name.toLowerCase();
  const refRe = new RegExp(`(?<![\\p{L}\\p{N}_$])${escapeRegExp(name)}(?![\\p{L}\\p{N}_$])`, caseSensitive ? 'u' : 'iu');

  const definitions: SymbolDefinition[] = [];
  const references: SymbolReference[] = [];
  const warnings: string[] = [];
  let filesScanned = 0;
  let truncated = false;

  const inspectFile = (fullPath: string): void => {
    if (truncated) return;
    let safe;
    try {
      safe = resolveSafeWorkspacePath(fullPath, workspaceRoots);
    } catch {
      return;
    }
    if (isSecretPath(safe.relativePath)) return;
    if (globRe && !globRe.test(safe.relativePath)) return;

    let st;
    try {
      st = statSync(safe.canonicalPath);
    } catch {
      return;
    }
    if (!st.isFile() || st.size > maxFileBytes) return;

    let buf: Buffer;
    try {
      buf = readFileSync(safe.canonicalPath);
    } catch {
      return;
    }
    if (isBinaryBuffer(buf)) return;

    filesScanned++;
    const text = buf.toString('utf8');
    const lines = text.split('\n');
    const outline = extractOutline(text, safe.relativePath, { maxDepth: 4 });
    const defStartLines = new Set<number>();

    if (mode === 'all' || mode === 'definitions') {
      for (const sym of outline.symbols) {
        const cmpName = caseSensitive ? sym.name : sym.name.toLowerCase();
        // Rust impl/trait names may carry module qualifiers (e.g. Foo::bar); match exact or tail.
        if (cmpName !== nameTarget) continue;
        if (definitions.length + references.length >= maxResults) {
          truncated = true;
          warnings.push(`Symbol lookup truncated at max_results (${maxResults}).`);
          return;
        }
        defStartLines.add(sym.startLine);
        let body: string | undefined;
        let bodyTruncated = false;
        if (includeBody) {
          const endIdx = Math.min(sym.endLine, sym.startLine + maxBodyLines - 1);
          body = lines.slice(sym.startLine - 1, endIdx).join('\n');
          bodyTruncated = endIdx < sym.endLine;
        }
        definitions.push({
          file: safe.relativePath,
          canonicalPath: safe.canonicalPath,
          language: outline.language,
          kind: sym.kind,
          name: sym.name,
          signature: sym.signature,
          startLine: sym.startLine,
          endLine: sym.endLine,
          exported: sym.exported,
          parent: sym.parent,
          body,
          bodyTruncated: includeBody ? bodyTruncated : undefined,
        });
      }
    } else {
      // Even in references-only mode, skip exact definition declaration lines.
      for (const sym of outline.symbols) {
        const cmpName = caseSensitive ? sym.name : sym.name.toLowerCase();
        if (cmpName === nameTarget) defStartLines.add(sym.startLine);
      }
    }

    if (mode === 'all' || mode === 'references') {
      for (let i = 0; i < lines.length; i++) {
        const lineNum = i + 1;
        if (defStartLines.has(lineNum)) continue;
        const raw = lines[i];
        const trimmed = raw.trim();
        if (isPureCommentLine(trimmed, outline.language)) continue;
        const m = refRe.exec(raw);
        if (!m) continue;
        if (definitions.length + references.length >= maxResults) {
          truncated = true;
          warnings.push(`Symbol lookup truncated at max_results (${maxResults}).`);
          return;
        }
        references.push({
          file: safe.relativePath,
          line: lineNum,
          column: m.index + 1,
          snippet: trimmed.slice(0, 180),
          enclosingSymbol: findEnclosingSymbol(outline.symbols, lineNum),
        });
      }
    }
  };

  const visit = (dir: string): void => {
    if (truncated) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      if (entry.isSymbolicLink()) continue; // Never follow symlinks during traversal.
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (DEFAULT_EXCLUDED_DIRS.has(entry.name)) continue;
        visit(full);
        continue;
      }
      if (entry.isFile()) inspectFile(full);
    }
  };

  const st = statSync(baseDir);
  if (st.isFile()) inspectFile(baseDir);
  else visit(baseDir);

  const base: Omit<SymbolLookupResult, 'formatted'> = {
    name,
    mode,
    filesScanned,
    definitions,
    references,
    truncated,
    warnings,
  };
  return {
    ...base,
    formatted: formatSymbolLookup(base),
  };
}
