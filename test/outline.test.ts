import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { extractOutline } from '../src/core/outline.ts';
import { EvkhEngine } from '../src/core/pipeline.ts';

describe('structural code outline & symbol navigation', () => {
  let ws: string;
  let storeDir: string;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'evkh-outline-ws-'));
    storeDir = mkdtempSync(join(tmpdir(), 'evkh-outline-store-'));
  });

  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  });

  it('extracts TypeScript classes, methods, interfaces, functions, and exact line ranges', () => {
    const code = [
      'export interface LedgerEntry {',
      '  id: string;',
      '  cents: number;',
      '}',
      '',
      'export class LedgerService {',
      '  reconcile(items: LedgerEntry[]): number {',
      '    return items.reduce((s, x) => s + x.cents, 0);',
      '  }',
      '}',
      '',
      'export function formatCents(cents: number): string {',
      '  return `$${(cents / 100).toFixed(2)}`;',
      '}',
    ].join('\n');

    const res = extractOutline(code, 'ledger.ts', { query: 'reconcile' });
    assert.equal(res.language, 'typescript');
    assert.ok(res.symbols.length >= 4);
    assert.equal(res.symbols[0].name, 'reconcile');
    assert.equal(res.symbols[0].parent, 'LedgerService');
    assert.equal(res.symbols[0].startLine, 7);
    assert.equal(res.symbols[0].endLine, 9);
  });

  it('extracts Python, Go, Rust, Markdown, and JSON outlines', () => {
    const py = extractOutline(
      '@decorator\ndef compute(x):\n    return x + 1\n\nclass Worker:\n    def run(self):\n        pass\n',
      'worker.py',
    );
    assert.equal(py.language, 'python');
    assert.equal(py.symbols[0].name, 'compute');
    assert.equal(py.symbols[0].startLine, 1);
    assert.equal(py.symbols[0].endLine, 3);
    assert.ok(py.symbols.some(s => s.name === 'Worker' && s.kind === 'class'));

    const go = extractOutline(
      'package main\n\ntype Server struct {\n  port int\n}\n\nfunc (s *Server) Start() error {\n  return nil\n}\n',
      'server.go',
    );
    assert.equal(go.language, 'go');
    assert.ok(go.symbols.some(s => s.name === 'Server' && s.kind === 'struct'));
    assert.ok(go.symbols.some(s => s.name === 'Start' && s.parent === 'Server'));

    const rs = extractOutline(
      'pub struct Engine {\n  id: u32,\n}\n\nimpl Engine {\n  pub fn run(&self) -> u32 {\n    self.id\n  }\n}\n',
      'lib.rs',
    );
    assert.equal(rs.language, 'rust');
    assert.ok(rs.symbols.some(s => s.name === 'Engine' && s.kind === 'struct'));
    assert.ok(rs.symbols.some(s => s.name === 'run' && s.kind === 'method'));

    const md = extractOutline('# Title\nintro\n## Setup\nsteps\n## Usage\ndemo\n', 'README.md');
    assert.equal(md.language, 'markdown');
    assert.equal(md.symbols.length, 3);
    assert.equal(md.symbols[1].endLine, 4);

    const js = extractOutline('{\n  "name": "evkh",\n  "scripts": {\n    "test": "node --test"\n  }\n}', 'package.json');
    assert.equal(js.language, 'json');
    assert.ok(js.symbols.some(s => s.name === 'name'));
    assert.ok(js.symbols.some(s => s.name === 'scripts' && s.endLine === 5));
  });

  it('saves immutable snapshot in EvkhEngine.outlineFile for verbatim evkh_expand round-trip', async () => {
    const file = join(ws, 'service.ts');
    const source = [
      'export function alpha(x: number): number {',
      '  return x * 2;',
      '}',
      'export function betaTarget(y: number): number {',
      '  const adjusted = y + 42;',
      '  return adjusted;',
      '}',
    ].join('\n');
    writeFileSync(file, source, 'utf8');

    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'out' });
    const out = await engine.outlineFile('service.ts', { query: 'betaTarget' });
    assert.ok(out.snapshotId);
    assert.equal(out.symbols[0].name, 'betaTarget');
    assert.match(out.formatted, /evkh outline:/);

    const exp = engine.expand(out.snapshotId!, out.symbols[0].startLine, out.symbols[0].endLine);
    assert.equal(exp.ok, true);
    assert.equal(exp.text, 'export function betaTarget(y: number): number {\n  const adjusted = y + 42;\n  return adjusted;\n}');
  });

  it('skips import type statements, handles default object params, multi-line method headers, and JSON string braces', () => {
    const tsCode = [
      'import {',
      '  type FooOptions,',
      '  type BarResult,',
      '} from "./types.ts";',
      '',
      'export class Service {',
      '  constructor(opts: FooOptions = {}) {',
      '    this.init(opts);',
      '  }',
      '',
      '  private buildHeader(',
      '    id: string,',
      '    label: string,',
      '  ): string {',
      '    return `[evkh: ${id} {${label}}]`;',
      '  }',
      '',
      '  async run(input: string, opts: FooOptions = {}): Promise<BarResult> {',
      '    const msg = `hello\n    world {not: a_brace}`;',
      '    return { msg, ok: Boolean(input && opts) };',
      '  }',
      '}',
    ].join('\n');

    const res = extractOutline(tsCode, 'svc.ts');
    assert.equal(res.symbols.some(s => s.name === 'FooOptions'), false, 'import type must not appear as symbol');
    assert.equal(res.symbols.some(s => s.name === 'BarResult'), false, 'import type must not appear as symbol');
    const ctor = res.symbols.find(s => s.name === 'constructor');
    assert.ok(ctor);
    assert.equal(ctor.startLine, 7);
    assert.equal(ctor.endLine, 9);
    const hdr = res.symbols.find(s => s.name === 'buildHeader');
    assert.ok(hdr);
    assert.equal(hdr.startLine, 11);
    assert.equal(hdr.endLine, 16);
    const run = res.symbols.find(s => s.name === 'run');
    assert.ok(run);
    assert.equal(run.startLine, 18);
    assert.equal(run.endLine, 22);

    // Real src/core/pipeline.ts regression check
    const pipelineText = readFileSync(join(process.cwd(), 'src/core/pipeline.ts'), 'utf8');
    const pipeOut = extractOutline(pipelineText, 'src/core/pipeline.ts');
    assert.equal(pipeOut.symbols.some(s => s.name === 'SymbolLookupOptions' && s.kind === 'type'), false);
    const processText = pipeOut.symbols.find(s => s.name === 'processText');
    assert.ok(processText && processText.endLine - processText.startLine > 150, `processText span too short: ${JSON.stringify(processText)}`);
    assert.ok(pipeOut.symbols.some(s => s.name === 'buildHeader'));

    // JSON with braces in string value and array value
    const jsonCode = [
      '{',
      '  "pattern": "{unclosed",',
      '  "items": [',
      '    "a",',
      '    "b"',
      '  ],',
      '  "tail": true',
      '}',
    ].join('\n');
    const jOut = extractOutline(jsonCode, 'demo.json');
    assert.ok(jOut.symbols.some(s => s.name === 'items' && s.startLine === 3 && s.endLine === 6));
    assert.ok(jOut.symbols.some(s => s.name === 'tail' && s.startLine === 7));
  });

  it('does not treat an outline snapshot as a prior read in incremental reread detection', async () => {
    const file = join(ws, 'large-service.ts');
    const lines = Array.from({ length: 120 }, (_, i) => `export function step_${i}(x: number) { return x + ${i}; }`);
    lines[70] = 'export function targetOperation(x: number) { return x * 99; }';
    writeFileSync(file, lines.join('\n'), 'utf8');

    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'out-read' });
    const out = await engine.outlineFile('large-service.ts', { query: 'targetOperation' });
    assert.ok(out.snapshotId);

    const firstRead = await engine.readFile('large-service.ts', { query: 'targetOperation' });
    assert.notEqual(firstRead.parser, 'incremental:unchanged', 'first read after outline must return actual content');
    assert.match(firstRead.output, /targetOperation/);

    const secondRead = await engine.readFile('large-service.ts', { query: 'targetOperation' });
    assert.equal(secondRead.parser, 'incremental:unchanged');
  });
});
