import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

const CLI = resolve(process.cwd(), 'dist/cli.js');

function runCli(args: string[], input?: string) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    input,
    timeout: 15000,
  });
}

describe('CLI end-to-end', () => {
  let ws: string;
  let storeDir: string;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'spotlight-cli-ws-'));
    storeDir = mkdtempSync(join(tmpdir(), 'spotlight-cli-store-'));
    const lines = Array.from({ length: 120 }, (_, i) => `export const k${i} = ${i === 80 ? '"cliNeedle"' : i};`);
    lines.push('export function cliSymbolTarget(n: number) { return n * 2; }');
    lines.push('const cliCallSite = cliSymbolTarget(21);');
    writeFileSync(join(ws, 'code.ts'), lines.join('\n'), 'utf8');
  });

  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  });

  it('supports --help, --version, fold, read, expand, search, outline, symbol, artifacts, store, stats, hook, and verify-transcript', () => {
    const help = runCli(['--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /evkh v1\.0\.0/);

    const ver = runCli(['--version']);
    assert.equal(ver.status, 0);
    assert.equal(ver.stdout.trim(), '1.0.0');

    const base = ['--workspace', ws, '--store-dir', storeDir, '--session', 'cli-test'];

    // fold stdin
    const stdinText = Array.from({ length: 100 }, (_, i) => `2026-12-21T00:00:${String(i % 60).padStart(2, '0')}Z INFO routine ok ${i}`).join('\n') + '\n2026-12-21T00:02:00Z ERROR cliBoom\nexit code 1\n';
    const folded = runCli(['fold', ...base, '--tool', 'log', '--format', 'json'], stdinText);
    assert.equal(folded.status, 0);
    const foldJson = JSON.parse(folded.stdout);
    assert.equal(foldJson.folded, true);
    assert.match(foldJson.output, /ERROR cliBoom/);

    // read
    const read = runCli(['read', 'code.ts', ...base, '--query', 'cliNeedle', '--format', 'json']);
    assert.equal(read.status, 0);
    const readJson = JSON.parse(read.stdout);
    assert.equal(readJson.folded, true);

    // expand
    const r = readJson.omittedRanges[0];
    const exp = runCli(['expand', readJson.snapshotId, String(r.start), String(r.end), ...base]);
    assert.equal(exp.status, 0);
    assert.match(exp.stdout, new RegExp(`export const k${r.start - 1} =`));

    // search
    const search = runCli(['search', 'cliNeedle', ...base, '--format', 'json']);
    assert.equal(search.status, 0);
    assert.match(JSON.parse(search.stdout).output, /code\.ts:81:/);

    // artifacts search
    const art = runCli(['artifacts', 'search', 'cliBoom', ...base]);
    assert.equal(art.status, 0);
    assert.ok(JSON.parse(art.stdout).totalMatches >= 1);

    // store list & clear
    const list = runCli(['store', 'list', ...base]);
    assert.equal(list.status, 0);
    assert.ok(JSON.parse(list.stdout).entries.length >= 2);
    const cleared = runCli(['store', 'clear', ...base]);
    assert.equal(cleared.status, 0);

    // stats
    const stats = runCli(['stats', ...base, '--format', 'json']);
    assert.equal(stats.status, 0);
    assert.ok(JSON.parse(stats.stdout).totalCalls >= 3);

    // outline
    const outline = runCli(['outline', 'code.ts', ...base, '--query', 'k80', '--format', 'json']);
    assert.equal(outline.status, 0);
    assert.equal(JSON.parse(outline.stdout).language, 'typescript');

    // symbol
    const sym = runCli(['symbol', 'cliSymbolTarget', ...base, '--kind', 'all', '--format', 'json']);
    assert.equal(sym.status, 0);
    const symJson = JSON.parse(sym.stdout);
    assert.equal(symJson.definitions.length, 1);
    assert.equal(symJson.references.length, 1);

    // hook --event pre
    const pre = runCli(
      ['hook', 'claude-code', '--event', 'pre', '--hook-mode', 'assist', ...base],
      JSON.stringify({ tool_name: 'Read', tool_input: { file_path: 'code.ts' } }),
    );
    assert.equal(pre.status, 0);
    assert.equal(JSON.parse(pre.stdout).decision, 'allow');

    // verify-transcript
    const trPath = join(ws, 'tr.jsonl');
    writeFileSync(trPath, JSON.stringify({ tool_name: 'Read', tool_response: 'small' }) + '\n', 'utf8');
    const tr = runCli(['verify-transcript', 'claude-code', trPath, ...base, '--format', 'json']);
    assert.equal(tr.status, 0);
    assert.equal(JSON.parse(tr.stdout).schemaErrors, 0);
  });

  it('supports detect, doctor, dashboard, eval-session, --scorer-url fallback, and bench --compare-external', () => {
    const base = ['--workspace', ws, '--store-dir', storeDir, '--session', 'cli-test-2'];

    const detect = runCli(['detect', '--format', 'json']);
    assert.equal(detect.status, 0);
    assert.equal(JSON.parse(detect.stdout).length, 4);

    const doctor = runCli(['doctor', '--store-dir', storeDir, '--format', 'json']);
    assert.equal(doctor.status, 0);
    assert.equal(JSON.parse(doctor.stdout).ok, true);

    // dashboard HTML
    const dash = runCli(['dashboard', '--once', '--format', 'html', ...base]);
    assert.equal(dash.status, 0);
    assert.match(dash.stdout, /<!doctype html>/i);
    assert.match(dash.stdout, /evkh Dashboard/);

    // eval-session
    const evalSess = runCli(['eval-session', '--format', 'json']);
    assert.equal(evalSess.status, 0);
    const evalJson = JSON.parse(evalSess.stdout);
    assert.equal(evalJson.diagnosticsRetainedPct, 100);
    assert.equal(evalJson.exactRecoveryPct, 100);

    // fold with unreachable --scorer-url falls back cleanly to lexical folding
    const plainLines = Array.from(
      { length: 80 },
      (_, i) => `entry number ${i}: ordinary background note ${i === 52 ? 'scorerFallbackNeedle' : 'filler'}`,
    ).join('\n');
    const fallbackFold = runCli(
      ['fold', ...base, '--tool', 'read', '--query', 'scorerFallbackNeedle', '--scorer-url', 'http://127.0.0.1:1/v1/score', '--format', 'json'],
      plainLines,
    );
    assert.equal(fallbackFold.status, 0);
    const fbJson = JSON.parse(fallbackFold.stdout);
    assert.equal(fbJson.folded, true);
    assert.match(fbJson.output, /scorerFallbackNeedle/);
    assert.match(fbJson.warnings.join('\n'), /Neural scorer unavailable/);

    // bench JSON + --compare-external (assert structural & safety invariants here;
    // strict wall-clock latency/RSS gates are enforced by test/bench.test.ts and release:check).
    const bench = runCli(['bench', '--format', 'json', '--compare-external']);
    assert.ok(bench.stdout.trim().startsWith('{'), `expected JSON bench output, got stderr=${bench.stderr}`);
    const benchJson = JSON.parse(bench.stdout);
    assert.equal(benchJson.strategies.length, 5);
    assert.ok(Array.isArray(benchJson.gates));
    const auto = benchJson.strategies.find((s: { strategy: string }) => s.strategy === 'evkh_auto');
    assert.equal(auto.criticalDiagnosticRetentionPct, 100);
    assert.equal(auto.exactRecoveryPct, 100);
    assert.ok(auto.eligibleAvgReductionPct >= 50);
    assert.ok(benchJson.external && Array.isArray(benchJson.external.tools));
  });
});
