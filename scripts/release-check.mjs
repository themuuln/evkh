#!/usr/bin/env node
/**
 * Pre-publish release gate for evkh:
 * Verifies typecheck, dist bundles, Node test suite, doctor, benchmark gates,
 * multi-turn session eval, relative markdown links, privacy/hygiene scan, and
 * package.json metadata.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
let hasFailure = false;

function record(name, ok, detail, advisory = false) {
  results.push({ name, ok, detail, advisory });
  if (!ok && !advisory) hasFailure = true;
}

function runCmd(cmd, args, opts = {}) {
  return spawnSync(cmd, args, {
    cwd: rootDir,
    encoding: 'utf8',
    timeout: opts.timeout ?? 120000,
    maxBuffer: 16 * 1024 * 1024,
  });
}

// 1. TypeScript strict typecheck (if tsc is installed and runnable).
{
  const tscCheck = runCmd('tsc', ['--noEmit']);
  const errCode = tscCheck.error && tscCheck.error.code;
  if (errCode === 'ENOENT' || errCode === 'EPERM') {
    record('typecheck', true, `tsc skipped in this environment (${errCode}; advisory)`, true);
  } else {
    const out = `${tscCheck.stdout ?? ''}${tscCheck.stderr ?? ''}`.trim();
    record(
      'typecheck',
      tscCheck.status === 0,
      tscCheck.status === 0 ? 'tsc --noEmit passed (0 errors)' : out || String(tscCheck.error ?? `exit ${tscCheck.status}`).slice(0, 400),
    );
  }
}

// 2. dist/ bundle integrity & CLI shebang.
{
  const cliPath = join(rootDir, 'dist', 'cli.js');
  const idxPath = join(rootDir, 'dist', 'index.js');
  const cliOk = existsSync(cliPath) && readFileSync(cliPath, 'utf8').startsWith('#!/usr/bin/env node');
  const idxOk = existsSync(idxPath);
  record('dist_bundles', cliOk && idxOk, cliOk && idxOk ? 'dist/cli.js (shebang ok) and dist/index.js present' : 'missing or invalid dist bundles');
}

// 3. Node.js test suite.
{
  const testFiles = readdirSync(join(rootDir, 'test')).filter(f => f.endsWith('.test.ts')).sort().map(f => join('test', f));
  const testRes = runCmd(process.execPath, ['--test', ...testFiles]);
  const summaryMatch = (testRes.stdout + testRes.stderr).match(/[ℹ#]\s*pass\s+(\d+)[\s\S]*?[ℹ#]\s*fail\s+(\d+)/);
  const detail = summaryMatch ? `${summaryMatch[1]} passed, ${summaryMatch[2]} failed across ${testFiles.length} suites` : `exit ${testRes.status}`;
  record('node_tests', testRes.status === 0, detail);
}

// 4. Doctor check.
{
  const docRes = runCmd(process.execPath, ['dist/cli.js', 'doctor', '--format', 'json']);
  let ok = docRes.status === 0;
  let detail = `exit ${docRes.status}`;
  if (ok) {
    const parsed = JSON.parse(docRes.stdout);
    ok = Boolean(parsed.ok);
    detail = `${parsed.checks.filter(c => c.ok).length}/${parsed.checks.length} doctor checks passed`;
  }
  record('doctor', ok, detail);
}

// 5. Benchmark release gates.
{
  const benchRes = runCmd(process.execPath, ['dist/cli.js', 'bench', '--format', 'json']);
  let ok = benchRes.status === 0;
  let detail = `exit ${benchRes.status}`;
  if (ok) {
    const parsed = JSON.parse(benchRes.stdout);
    const auto = parsed.strategies.find(s => s.strategy === 'evkh_auto');
    ok = Boolean(parsed.allGatesPassed);
    detail = `${parsed.gates.filter(g => g.passed).length}/${parsed.gates.length} gates passed (reduction=${auto?.eligibleAvgReductionPct}%, diag=${auto?.criticalDiagnosticRetentionPct}%, rss=${auto?.peakRssMiB} MiB)`;
  }
  record('bench_gates', ok, detail);
}

// 6. Multi-turn session evaluation.
{
  const evalRes = runCmd(process.execPath, ['dist/cli.js', 'eval-session', '--format', 'json']);
  let ok = evalRes.status === 0;
  let detail = `exit ${evalRes.status}`;
  if (ok) {
    const parsed = JSON.parse(evalRes.stdout);
    const allBreakEven = parsed.workflows.every(w => w.breakEvenTurn !== null);
    ok = parsed.diagnosticsRetainedPct === 100 && parsed.exactRecoveryPct === 100 && allBreakEven;
    detail = `net=${parsed.overallNetSavingsPct}%, cache-adj=${parsed.overallCacheAdjustedSavingsPct}%, diag=${parsed.diagnosticsRetainedPct}%, recovery=${parsed.exactRecoveryPct}%, allBreakEven=${allBreakEven}`;
  }
  record('session_eval', ok, detail);
}

// 7. Relative markdown link check.
{
  const docFiles = ['README.md', 'README.mn.md', 'AGENTS.md', 'llms.txt', 'llms-full.txt', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md'];
  const docsDir = join(rootDir, 'docs');
  if (existsSync(docsDir)) {
    for (const f of readdirSync(docsDir)) {
      if (f.endsWith('.md')) docFiles.push(join('docs', f));
    }
  }
  const broken = [];
  let checked = 0;
  const linkRe = /\[[^\]]+\]\(([^)#]+)(?:#[^)]*)?\)/g;
  for (const rel of docFiles) {
    const full = join(rootDir, rel);
    if (!existsSync(full)) continue;
    const text = readFileSync(full, 'utf8');
    let m;
    while ((m = linkRe.exec(text)) !== null) {
      const target = m[1].trim();
      if (/^(?:https?:|mailto:|file:)/.test(target)) continue;
      checked++;
      const resolved = resolve(dirname(full), target);
      if (!existsSync(resolved)) broken.push(`${rel} -> ${target}`);
    }
  }
  record('markdown_links', broken.length === 0, broken.length === 0 ? `${checked} relative links verified (0 broken)` : `broken: ${broken.join(', ')}`);
}

// 8. Privacy & hygiene scan.
{
  const scanFiles = ['README.md', 'README.mn.md', 'AGENTS.md', 'llms.txt', 'llms-full.txt', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'package.json'];
  const docsDir = join(rootDir, 'docs');
  if (existsSync(docsDir)) {
    for (const f of readdirSync(docsDir)) if (f.endsWith('.md')) scanFiles.push(join('docs', f));
  }
  const assetsDir = join(rootDir, 'assets');
  if (existsSync(assetsDir)) {
    for (const f of readdirSync(assetsDir)) if (f.endsWith('.svg')) scanFiles.push(join('assets', f));
  }
  const walkSrc = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walkSrc(full);
      else if (entry.name.endsWith('.ts')) scanFiles.push(full.slice(rootDir.length + 1));
    }
  };
  walkSrc(join(rootDir, 'src'));

  const forbidden = [
    { name: 'private_ip', re: /100\.91\.71\.27/ },
    { name: 'local_user_path', re: /\/Users\// },
    { name: 'dead_parent_link', re: /\(\.\.\/\.\.\// },
  ];
  const hits = [];
  for (const rel of scanFiles) {
    const text = readFileSync(join(rootDir, rel), 'utf8');
    for (const rule of forbidden) {
      if (rule.re.test(text)) hits.push(`${rel} (${rule.name})`);
    }
  }
  record('privacy_hygiene', hits.length === 0, hits.length === 0 ? `${scanFiles.length} files clean` : hits.join(', '));
}

// 9. package.json metadata audit.
{
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const required = ['name', 'version', 'license', 'bin', 'exports', 'files'];
  const missingReq = required.filter(k => !pkg[k]);
  record('package_required_fields', missingReq.length === 0, missingReq.length === 0 ? `${pkg.name}@${pkg.version} (${pkg.license})` : `missing: ${missingReq.join(', ')}`);

  const optionalPub = ['repository', 'homepage', 'bugs'].filter(k => !pkg[k]);
  if (optionalPub.length > 0) {
    record('package_publish_urls', false, `fill before npm publish: ${optionalPub.join(', ')}`, true);
  } else {
    record('package_publish_urls', true, 'repository/homepage/bugs configured', true);
  }
}

process.stdout.write('\nevkh release-check summary:\n');
for (const r of results) {
  const tag = r.ok ? 'PASS' : r.advisory ? 'WARN' : 'FAIL';
  process.stdout.write(`  [${tag}] ${r.name}: ${r.detail}\n`);
}
if (hasFailure) {
  process.exit(1);
}
