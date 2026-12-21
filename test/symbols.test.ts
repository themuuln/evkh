import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { EvkhEngine } from '../src/core/pipeline.ts';
import { lookupWorkspaceSymbols } from '../src/core/symbols.ts';

describe('cross-file workspace symbol lookup & references', () => {
  let ws: string;
  let outside: string;
  let storeDir: string;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'evkh-sym-ws-'));
    outside = mkdtempSync(join(tmpdir(), 'evkh-sym-out-'));
    storeDir = mkdtempSync(join(tmpdir(), 'evkh-sym-store-'));

    mkdirSync(join(ws, 'src'), { recursive: true });
    mkdirSync(join(ws, 'py'), { recursive: true });
    mkdirSync(join(ws, 'go'), { recursive: true });
    mkdirSync(join(ws, 'node_modules', 'pkg'), { recursive: true });

    writeFileSync(
      join(ws, 'src', 'billing.ts'),
      [
        'export function chargeCustomer(id: string, cents: number): string {',
        '  const note = "charged";',
        '  const result = `${note}:${id}:${cents}`;',
        '  return result;',
        '}',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(ws, 'src', 'checkout.ts'),
      [
        'import { chargeCustomer } from "./billing.ts";',
        '// chargeCustomer comment must be skipped as pure comment',
        'export function handleOrder(id: string): string {',
        '  return chargeCustomer(id, 4200);',
        '}',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(ws, 'py', 'worker.py'),
      [
        'def process_invoice(amount: int) -> int:',
        '    return amount * 2',
        '',
        'def run_job():',
        '    return process_invoice(50)',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(ws, 'go', 'ledger.go'),
      [
        'package ledger',
        '',
        'func ReconcileTotals(a int, b int) int {',
        '  return a + b',
        '}',
      ].join('\n'),
      'utf8',
    );
    // Secret, excluded dir, and symlink escape must never leak.
    writeFileSync(join(ws, '.env'), 'chargeCustomer=SECRET_TOKEN\n', 'utf8');
    writeFileSync(join(ws, 'node_modules', 'pkg', 'ignored.ts'), 'export function chargeCustomer() {}\n', 'utf8');
    writeFileSync(join(outside, 'escape.ts'), 'export function chargeCustomer() { return "leak"; }\n', 'utf8');
    try {
      symlinkSync(join(outside, 'escape.ts'), join(ws, 'src', 'link.ts'));
    } catch {
      // Ignore platforms without symlink permission.
    }
  });

  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  });

  it('finds exact TS/Python/Go definitions, bodies, and references with enclosing symbols', () => {
    const tsRes = lookupWorkspaceSymbols([ws], {
      name: 'chargeCustomer',
      mode: 'all',
      includeBody: true,
      maxBodyLines: 3,
    });
    assert.equal(tsRes.definitions.length, 1);
    assert.equal(tsRes.definitions[0].file, 'src/billing.ts');
    assert.equal(tsRes.definitions[0].startLine, 1);
    assert.equal(tsRes.definitions[0].endLine, 5);
    assert.equal(tsRes.definitions[0].bodyTruncated, true);
    assert.ok(tsRes.definitions[0].body && tsRes.definitions[0].body.split('\n').length === 3);

    // Pure comment line skipped; import + call site inside handleOrder returned.
    assert.equal(tsRes.references.some(r => r.snippet.startsWith('//')), false);
    const callRef = tsRes.references.find(r => r.file === 'src/checkout.ts' && r.line === 4);
    assert.ok(callRef);
    assert.equal(callRef.enclosingSymbol, 'handleOrder');
    // Secret, excluded dir, and symlink escape excluded.
    assert.equal(tsRes.references.some(r => r.file === '.env'), false);
    assert.equal(tsRes.definitions.some(d => d.file.includes('node_modules') || d.file.includes('link.ts')), false);

    const pyRes = lookupWorkspaceSymbols([ws], { name: 'process_invoice' });
    assert.equal(pyRes.definitions.length, 1);
    assert.equal(pyRes.definitions[0].file, 'py/worker.py');
    assert.equal(pyRes.references.some(r => r.enclosingSymbol === 'run_job'), true);

    const goRes = lookupWorkspaceSymbols([ws], { name: 'ReconcileTotals' });
    assert.equal(goRes.definitions.length, 1);
    assert.equal(goRes.definitions[0].file, 'go/ledger.go');
  });

  it('saves snapshots via EvkhEngine.findSymbol for exact evkh_expand round-trip', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'sym-s1' });
    const res = await engine.findSymbol({ name: 'chargeCustomer', mode: 'all' });
    assert.equal(res.definitions.length, 1);
    const def = res.definitions[0];
    assert.ok(def.snapshotId);
    assert.match(res.formatted, /\[evkh symbol:/);
    assert.match(res.formatted, new RegExp(def.snapshotId!));

    const exp = engine.expand(def.snapshotId!, def.startLine, def.endLine);
    assert.equal(exp.ok, true);
    assert.match(exp.text!, /export function chargeCustomer/);
    assert.match(exp.text!, /return result;/);
  });
});
