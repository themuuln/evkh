import { extname } from 'node:path';
import { splitWords } from './tokenizer.ts';

export type OutlineLanguage =
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'go'
  | 'rust'
  | 'c_family'
  | 'markdown'
  | 'json'
  | 'unknown';

export type SymbolKind =
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'function'
  | 'method'
  | 'const'
  | 'struct'
  | 'trait'
  | 'impl'
  | 'mod'
  | 'heading'
  | 'key';

export interface OutlineSymbol {
  kind: SymbolKind;
  name: string;
  signature: string;
  /** 1-based inclusive start line */
  startLine: number;
  /** 1-based inclusive end line */
  endLine: number;
  depth: number;
  exported: boolean;
  parent?: string;
  score?: number;
}

export interface OutlineResult {
  language: OutlineLanguage;
  filePath?: string;
  totalLines: number;
  symbols: OutlineSymbol[];
  snapshotId?: string;
  formatted: string;
  report?: string;
}

export interface OutlineOptions {
  query?: string;
  maxDepth?: number;
}

export function detectOutlineLanguage(filePath?: string, text?: string): OutlineLanguage {
  const ext = filePath ? extname(filePath).toLowerCase() : '';
  if (ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts') return 'typescript';
  if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') return 'javascript';
  if (ext === '.py' || ext === '.pyi') return 'python';
  if (ext === '.go') return 'go';
  if (ext === '.rs') return 'rust';
  if (['.java', '.cs', '.c', '.h', '.cc', '.cpp', '.hpp', '.kt', '.swift'].includes(ext)) return 'c_family';
  if (ext === '.md' || ext === '.mdx' || ext === '.markdown') return 'markdown';
  if (ext === '.json' || ext === '.jsonc') return 'json';

  if (text) {
    const sample = text.slice(0, 4096);
    if (/^\s*package\s+\w+/m.test(sample) && /^\s*func\s+/m.test(sample)) return 'go';
    if (/^\s*(?:pub\s+)?(?:fn|struct|impl|trait|enum)\s+\w+/m.test(sample)) return 'rust';
    if (/^\s*(?:async\s+)?def\s+\w+\s*\(/m.test(sample)) return 'python';
    if (/^\s*(?:export\s+)?(?:interface|type)\s+\w+/m.test(sample)) return 'typescript';
    if (/^\s*(?:export\s+)?(?:async\s+)?function\s+\w+/m.test(sample)) return 'javascript';
    if (/^#{1,6}\s+\S/m.test(sample)) return 'markdown';
    const trimmed = sample.trim();
    if (trimmed.startsWith('{') && /"\w+"\s*:/.test(trimmed)) return 'json';
  }
  return 'unknown';
}

function findBraceEndLine(lines: string[], startIdx: number, callable = false): number {
  let depth = 0;
  let opened = false;
  let inBlockComment = false;
  let inTemplate = false;
  let parenDepth = 0;
  let sawParen = false;
  let seenBodyStart = !callable;

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    let quote = '';
    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      const next = line[j + 1];
      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          j++;
        }
        continue;
      }
      if (inTemplate) {
        if (ch === '\\') {
          j++;
          continue;
        }
        if (ch === '`') inTemplate = false;
        continue;
      }
      if (quote) {
        if (ch === '\\') {
          j++;
          continue;
        }
        if (ch === quote) quote = '';
        continue;
      }
      if (ch === '/' && next === '/') break;
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        j++;
        continue;
      }
      if (ch === '`') {
        inTemplate = true;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (!seenBodyStart) {
        if (ch === '(') {
          parenDepth++;
          sawParen = true;
          continue;
        }
        if (ch === ')' && parenDepth > 0) {
          parenDepth--;
          continue;
        }
        if (sawParen && parenDepth === 0) {
          if (ch === '{') {
            // Check if this '{' is part of a TS return-type object literal followed by another '{' on the line
            // (e.g. `foo(): { ok: boolean } {`) — only treat it as body if no body '{' opens later after matching '}'.
            let k = j;
            let retDepth = 0;
            let retClose = -1;
            let innerQ = '';
            while (k < line.length) {
              const c = line[k];
              if (innerQ) {
                if (c === '\\') { k += 2; continue; }
                if (c === innerQ) innerQ = '';
                k++;
                continue;
              }
              if (c === '"' || c === "'" || c === '`') { innerQ = c; k++; continue; }
              if (c === '/' && line[k + 1] === '/') break;
              if (c === '{') retDepth++;
              else if (c === '}') {
                retDepth--;
                if (retDepth === 0) { retClose = k; break; }
              }
              k++;
            }
            if (retClose !== -1) {
              const after = line.slice(retClose + 1).trim();
              if (after.startsWith('{') || after.startsWith('|') || after.startsWith('&') || after.startsWith('[')) {
                j = retClose;
                continue;
              }
            }
            seenBodyStart = true;
            depth = 1;
            opened = true;
            continue;
          }
          if (ch === ';') return i + 1;
        }
        continue;
      }
      if (ch === '{') {
        depth++;
        opened = true;
      } else if (ch === '}' && opened) {
        depth--;
        if (depth === 0) return i + 1; // 1-based inclusive
      }
    }
    // Single-line statement without braces (e.g., type alias or arrow expr ending with ';')
    if (!opened && /;\s*$/.test(line.trim())) return i + 1;
  }
  return startIdx + 1;
}

function indentOf(line: string): number {
  let w = 0;
  for (const ch of line) {
    if (ch === ' ') w++;
    else if (ch === '\t') w += 4;
    else break;
  }
  return w;
}

function findIndentEndLine(lines: string[], startIdx: number): number {
  const baseIndent = indentOf(lines[startIdx]);
  let last = startIdx;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    if (indentOf(raw) <= baseIndent) break;
    last = i;
  }
  return last + 1;
}

function scanMethodHeaderOpensBrace(lines: string[], startIdx: number, maxLookahead = 15): boolean {
  let parenDepth = 0;
  let sawParen = false;
  let inBlockComment = false;
  const end = Math.min(lines.length, startIdx + maxLookahead);
  for (let i = startIdx; i < end; i++) {
    const line = lines[i];
    let quote = '';
    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      const next = line[j + 1];
      if (inBlockComment) {
        if (ch === '*' && next === '/') { inBlockComment = false; j++; }
        continue;
      }
      if (quote) {
        if (ch === '\\') { j++; continue; }
        if (ch === quote) quote = '';
        continue;
      }
      if (ch === '/' && next === '/') break;
      if (ch === '/' && next === '*') { inBlockComment = true; j++; continue; }
      if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
      if (ch === '(') {
        parenDepth++;
        sawParen = true;
        continue;
      }
      if (ch === ')') {
        if (parenDepth === 0) return false;
        parenDepth--;
        continue;
      }
      if (sawParen && parenDepth === 0) {
        if (ch === '{') return true;
        if (ch === ';') return false;
        if (ch === '=' && next === '>') return false;
        if (ch === '.' || ch === ',') return false;
      }
    }
  }
  return false;
}

function isImportOrExportBlockStart(trimmed: string): boolean {
  return /^(?:import|export\s+type|export\s*\{)/.test(trimmed) && !/\b(?:function|class|interface|enum|const|let|var)\b/.test(trimmed);
}

function extractTsJs(lines: string[], maxDepth: number): OutlineSymbol[] {
  const symbols: OutlineSymbol[] = [];
  const stack: Array<{ name: string; endLine: number; depth: number }> = [];
  let inImportExport = false;
  let importBraceDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    while (stack.length && lineNum > stack[stack.length - 1].endLine) stack.pop();

    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;

    // Skip single-line and multi-line import / re-export statements so `type Foo,` inside
    // `import { type Foo } from './x.ts'` is never mistaken for a type declaration.
    if (inImportExport || isImportOrExportBlockStart(trimmed)) {
      if (!inImportExport && /^export\s+type\s+[A-Za-z_$][\w$]*\s*(?:<[^>]*>)?\s*=/.test(trimmed)) {
        // Real `export type Foo = ...` declaration — fall through to normal parsing.
      } else {
        for (const ch of trimmed) {
          if (ch === '{') importBraceDepth++;
          else if (ch === '}') importBraceDepth = Math.max(0, importBraceDepth - 1);
        }
        if (trimmed.endsWith(';') && importBraceDepth === 0) {
          inImportExport = false;
        } else if (importBraceDepth === 0 && /\bfrom\s+['"][^'"]+['"]/.test(trimmed)) {
          inImportExport = false;
        } else {
          inImportExport = true;
        }
        continue;
      }
    }

    const depth = stack.length;
    if (depth > maxDepth) continue;
    const parent = stack.length ? stack[stack.length - 1].name : undefined;

    const decl =
      /^(export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(class|interface|type|enum|function)\s+([A-Za-z_$][\w$]*)/.exec(
        trimmed,
      );
    if (decl) {
      const exported = Boolean(decl[1]);
      const kind = decl[2] as SymbolKind;
      const name = decl[3];
      const endLine = findBraceEndLine(lines, i, kind === 'function');
      symbols.push({
        kind,
        name,
        signature: trimmed.slice(0, 120),
        startLine: lineNum,
        endLine,
        depth,
        exported,
        parent,
      });
      if (kind === 'class' || kind === 'interface' || kind === 'enum') {
        stack.push({ name, endLine, depth });
      }
      continue;
    }

    const constFn =
      /^(export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(
        trimmed,
      );
    if (constFn && depth === 0) {
      const endLine = findBraceEndLine(lines, i, true);
      symbols.push({
        kind: 'const',
        name: constFn[2],
        signature: trimmed.slice(0, 120),
        startLine: lineNum,
        endLine,
        depth,
        exported: Boolean(constFn[1]),
        parent,
      });
      continue;
    }

    // Class methods inside top-level class/interface (including multi-line signatures)
    if (stack.length && (stack[stack.length - 1].depth === 0 || depth <= maxDepth)) {
      const method =
        /^(?:public\s+|private\s+|protected\s+|static\s+|readonly\s+|async\s+|override\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]+>)?\s*\(/.exec(
          trimmed,
        );
      if (
        method &&
        ![
          'if', 'for', 'while', 'switch', 'catch', 'return', 'function',
          'new', 'throw', 'await', 'typeof', 'super', 'import', 'export',
        ].includes(method[1]) &&
        scanMethodHeaderOpensBrace(lines, i)
      ) {
        const endLine = findBraceEndLine(lines, i, true);
        symbols.push({
          kind: 'method',
          name: method[1],
          signature: trimmed.slice(0, 120),
          startLine: lineNum,
          endLine,
          depth,
          exported: !/^\s*(?:private|protected)\s+/.test(trimmed),
          parent,
        });
      }
    }
  }
  return symbols;
}

function extractPython(lines: string[], maxDepth: number): OutlineSymbol[] {
  const symbols: OutlineSymbol[] = [];
  const stack: Array<{ name: string; endLine: number; indent: number }> = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    while (stack.length && lineNum > stack[stack.length - 1].endLine) stack.pop();

    const m = /^(?:(async)\s+)?(class|def)\s+([A-Za-z_][\w]*)\s*(?:\(([^)]*)\))?/.exec(trimmed);
    if (!m) continue;

    const indent = indentOf(raw);
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();
    const depth = stack.length;
    if (depth > maxDepth) continue;

    // Include leading decorators on immediately preceding lines.
    let startIdx = i;
    while (startIdx > 0 && lines[startIdx - 1].trim().startsWith('@')) startIdx--;
    const endLine = findIndentEndLine(lines, i);
    const kind: SymbolKind = m[2] === 'class' ? 'class' : depth > 0 ? 'method' : 'function';
    const name = m[3];
    symbols.push({
      kind,
      name,
      signature: trimmed.slice(0, 120),
      startLine: startIdx + 1,
      endLine,
      depth,
      exported: !name.startsWith('_'),
      parent: stack.length ? stack[stack.length - 1].name : undefined,
    });
    if (m[2] === 'class' || m[2] === 'def') {
      stack.push({ name, endLine, indent });
    }
  }
  return symbols;
}

function extractGo(lines: string[], maxDepth: number): OutlineSymbol[] {
  const symbols: OutlineSymbol[] = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('//')) continue;

    const typeMatch = /^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/.exec(trimmed);
    if (typeMatch) {
      const name = typeMatch[1];
      const kind: SymbolKind = typeMatch[2] === 'struct' ? 'struct' : 'interface';
      symbols.push({
        kind,
        name,
        signature: trimmed.slice(0, 120),
        startLine: i + 1,
        endLine: findBraceEndLine(lines, i),
        depth: 0,
        exported: /^[A-Z]/.test(name),
      });
      continue;
    }

    const funcMatch = /^func\s+(?:\([^)]*\s+\*?([A-Za-z_]\w*)\)\s+)?([A-Za-z_]\w*)\s*\(/.exec(trimmed);
    if (funcMatch) {
      const parent = funcMatch[1];
      const name = funcMatch[2];
      const depth = parent ? 1 : 0;
      if (depth > maxDepth) continue;
      symbols.push({
        kind: parent ? 'method' : 'function',
        name,
        signature: trimmed.slice(0, 120),
        startLine: i + 1,
        endLine: findBraceEndLine(lines, i),
        depth,
        exported: /^[A-Z]/.test(name),
        parent,
      });
    }
  }
  return symbols;
}

function extractRust(lines: string[], maxDepth: number): OutlineSymbol[] {
  const symbols: OutlineSymbol[] = [];
  const stack: Array<{ name: string; endLine: number }> = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    while (stack.length && lineNum > stack[stack.length - 1].endLine) stack.pop();

    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('//')) continue;

    const m =
      /^(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(fn|struct|enum|trait|impl|mod)\s+(?:<[^>]+>\s+)?([A-Za-z_]\w*(?:::\w+)?)/.exec(
        trimmed,
      );
    if (!m) continue;
    const depth = stack.length;
    if (depth > maxDepth) continue;
    const rawKind = m[2];
    const kind = (rawKind === 'fn' && stack.length ? 'method' : rawKind === 'fn' ? 'function' : rawKind) as SymbolKind;
    const name = m[3];
    const endLine = findBraceEndLine(lines, i);
    symbols.push({
      kind,
      name,
      signature: trimmed.slice(0, 120),
      startLine: lineNum,
      endLine,
      depth,
      exported: Boolean(m[1]),
      parent: stack.length ? stack[stack.length - 1].name : undefined,
    });
    if (kind === 'impl' || kind === 'trait' || kind === 'mod') {
      stack.push({ name, endLine });
    }
  }
  return symbols;
}

function extractCFamily(lines: string[], maxDepth: number): OutlineSymbol[] {
  const symbols: OutlineSymbol[] = [];
  const stack: Array<{ name: string; endLine: number }> = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    while (stack.length && lineNum > stack[stack.length - 1].endLine) stack.pop();
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

    const depth = stack.length;
    if (depth > maxDepth) continue;
    const typeM = /^(?:public\s+|private\s+|protected\s+|final\s+|abstract\s+|static\s+)*(class|interface|struct|enum)\s+([A-Za-z_]\w*)/.exec(
      trimmed,
    );
    if (typeM) {
      const endLine = findBraceEndLine(lines, i);
      symbols.push({
        kind: typeM[1] as SymbolKind,
        name: typeM[2],
        signature: trimmed.slice(0, 120),
        startLine: lineNum,
        endLine,
        depth,
        exported: !trimmed.startsWith('private'),
        parent: stack.length ? stack[stack.length - 1].name : undefined,
      });
      stack.push({ name: typeM[2], endLine });
      continue;
    }

    const fnM = /^(?:[A-Za-z_][\w:<>,\[\]]*\s+)+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?\{/.exec(trimmed);
    if (fnM && !['if', 'for', 'while', 'switch', 'catch'].includes(fnM[1])) {
      const endLine = findBraceEndLine(lines, i);
      symbols.push({
        kind: stack.length ? 'method' : 'function',
        name: fnM[1],
        signature: trimmed.slice(0, 120),
        startLine: lineNum,
        endLine,
        depth,
        exported: !trimmed.startsWith('private'),
        parent: stack.length ? stack[stack.length - 1].name : undefined,
      });
    }
  }
  return symbols;
}

function extractMarkdown(lines: string[], maxDepth: number): OutlineSymbol[] {
  const symbols: OutlineSymbol[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{1,6})\s+(.+?)\s*$/.exec(lines[i]);
    if (!m) continue;
    const level = m[1].length;
    const depth = level - 1;
    if (depth > maxDepth) continue;
    // Close previous headings of equal or deeper level.
    for (let j = symbols.length - 1; j >= 0; j--) {
      if (symbols[j].depth >= depth && symbols[j].endLine === lines.length) {
        symbols[j].endLine = i;
      }
    }
    symbols.push({
      kind: 'heading',
      name: m[2],
      signature: lines[i].slice(0, 120),
      startLine: i + 1,
      endLine: lines.length,
      depth,
      exported: true,
    });
  }
  return symbols;
}

function findJsonValueEndLine(lines: string[], startIdx: number): number {
  let depth = 0;
  let opened = false;
  let inString = false;
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      if (inString) {
        if (ch === '\\') { j++; continue; }
        if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{' || ch === '[') { depth++; opened = true; }
      else if ((ch === '}' || ch === ']') && opened) {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
  }
  return startIdx + 1;
}

function extractJsonKeys(lines: string[]): OutlineSymbol[] {
  const symbols: OutlineSymbol[] = [];
  let braceDepth = 0;
  let inString = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (braceDepth === 1 && !inString) {
      const m = /^"([^"]+)"\s*:/.exec(trimmed);
      if (m) {
        const endLine = trimmed.endsWith('{') || trimmed.endsWith('[') ? findJsonValueEndLine(lines, i) : i + 1;
        symbols.push({
          kind: 'key',
          name: m[1],
          signature: trimmed.slice(0, 120),
          startLine: i + 1,
          endLine,
          depth: 0,
          exported: true,
        });
      }
    }
    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      if (inString) {
        if (ch === '\\') { j++; continue; }
        if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{' || ch === '[') braceDepth++;
      else if (ch === '}' || ch === ']') braceDepth = Math.max(0, braceDepth - 1);
    }
  }
  return symbols;
}

function scoreSymbolsByQuery(symbols: OutlineSymbol[], query?: string): void {
  if (!query || !query.trim()) return;
  const qTerms = new Set(splitWords(query));
  const qLower = query.trim().toLowerCase();
  for (const sym of symbols) {
    let score = 0;
    const nameLower = sym.name.toLowerCase();
    const sigLower = sym.signature.toLowerCase();
    if (nameLower === qLower) score += 10;
    else if (nameLower.includes(qLower)) score += 6;
    const symTerms = new Set([...splitWords(sym.name), ...splitWords(sym.signature)]);
    for (const t of qTerms) {
      if (symTerms.has(t)) score += 2;
      else if (sigLower.includes(t)) score += 0.5;
    }
    sym.score = Number(score.toFixed(2));
  }
}

export function formatOutline(result: Omit<OutlineResult, 'formatted'>, snapshotId?: string): string {
  const headerParts = [`evkh outline: lang=${result.language}`, `lines=${result.totalLines}`, `symbols=${result.symbols.length}`];
  if (snapshotId) headerParts.push(`snapshot=${snapshotId}`);
  const lines = [`[${headerParts.join(' | ')}]`];
  if (result.symbols.length === 0) {
    lines.push('(no structural symbols detected)');
    return lines.join('\n');
  }
  for (const sym of result.symbols) {
    const pad = '  '.repeat(sym.depth);
    const scoreTag = sym.score !== undefined && sym.score > 0 ? ` [score=${sym.score}]` : '';
    const parentTag = sym.parent ? ` (${sym.parent})` : '';
    lines.push(`${pad}${sym.kind} ${sym.name}${parentTag} — L${sym.startLine}-${sym.endLine}${scoreTag}`);
  }
  if (snapshotId) {
    lines.push('Use evkh_expand(snapshot_id, startLine, endLine) to read any symbol verbatim.');
  }
  return lines.join('\n');
}

export function extractOutline(
  text: string,
  filePath?: string,
  options: OutlineOptions = {},
): OutlineResult {
  const lines = text ? text.split('\n') : [];
  const language = detectOutlineLanguage(filePath, text);
  const maxDepth = Math.max(0, Math.min(6, Math.floor(options.maxDepth ?? 3)));

  let symbols: OutlineSymbol[];
  switch (language) {
    case 'typescript':
    case 'javascript':
      symbols = extractTsJs(lines, maxDepth);
      break;
    case 'python':
      symbols = extractPython(lines, maxDepth);
      break;
    case 'go':
      symbols = extractGo(lines, maxDepth);
      break;
    case 'rust':
      symbols = extractRust(lines, maxDepth);
      break;
    case 'c_family':
      symbols = extractCFamily(lines, maxDepth);
      break;
    case 'markdown':
      symbols = extractMarkdown(lines, maxDepth);
      break;
    case 'json':
      symbols = extractJsonKeys(lines);
      break;
    default:
      symbols = [];
  }

  if (options.query && options.query.trim()) {
    scoreSymbolsByQuery(symbols, options.query);
    symbols.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.startLine - b.startLine);
  }

  const base = {
    language,
    filePath,
    totalLines: lines.length,
    symbols,
  };
  return {
    ...base,
    formatted: formatOutline(base),
  };
}
