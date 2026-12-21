import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseDeterministic } from '../src/core/parsers.ts';
import { classifyContent } from '../src/core/router.ts';

describe('content router & deterministic parsers', () => {
  it('classifies all supported content types accurately', () => {
    assert.equal(classifyContent('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n-a\n+b'), 'diff');
    assert.equal(classifyContent('PASS tests/a.test.ts\nTest Files 1 passed\n', { command: 'vitest' }), 'test');
    assert.equal(classifyContent('src/a.ts:1:1 - error TS2322: nope\nsrc/b.ts:2:1 - error TS2345: bad'), 'build');
    assert.equal(classifyContent('{"a":1,"b":2,"c":3}'), 'json');
    assert.equal(
      classifyContent(
        Array.from({ length: 6 }, (_, i) => `2026-12-21T00:00:0${i}Z INFO ok`).join('\n'),
      ),
      'log',
    );
    assert.equal(classifyContent('# Title\n\n## One\n\n## Two\n\n## Three'), 'markdown');
    assert.equal(classifyContent('export function foo() { return 1; }', { sourcePath: 'src/foo.ts' }), 'code');
  });

  it('parses failing test suite keeping 100% of failures and exit code under 20ms', () => {
    const lines = ['RUN v2.1.0'];
    for (let i = 0; i < 120; i++) lines.push(` ✓ tests/ok_${i}.test.ts (5 tests) 4ms`);
    lines.push(' × fails on overflow');
    lines.push('   AssertionError: expected 10 to equal 20');
    lines.push('   Expected: 20');
    lines.push('   Received: 10');
    lines.push(' Test Files  1 failed | 120 passed (121)');
    lines.push('exit code 1');
    const text = lines.join('\n');

    // Warm up regex/JIT state once before measuring steady-state deterministic latency.
    parseDeterministic(text, 'test', { query: 'overflow' });

    const t0 = performance.now();
    const res = parseDeterministic(text, 'test', { query: 'overflow' });
    const ms = performance.now() - t0;

    assert.ok(res && res.folded);
    assert.equal(res.category, 'deterministic');
    assert.equal(res.parser, 'deterministic:test');
    assert.ok(ms < 20, `expected <20ms, got ${ms.toFixed(2)}ms`);
    assert.match(res.output, /AssertionError: expected 10 to equal 20/);
    assert.match(res.output, /exit code 1/);
    assert.ok(res.output.length < text.length * 0.4);
  });

  it('parses build output preserving TS errors and summary', () => {
    const lines = ['> tsc --noEmit'];
    for (let i = 0; i < 100; i++) lines.push(`Checking src/file_${i}.ts ... ok`);
    lines.push('src/pay.ts(10,5): error TS2345: wrong arg');
    lines.push('Found 1 error.');
    lines.push('Process exited with code 2');
    const res = parseDeterministic(lines.join('\n'), 'build', {});
    assert.ok(res && res.folded);
    assert.match(res.output, /error TS2345/);
    assert.match(res.output, /Found 1 error/);
    assert.match(res.output, /Process exited with code 2/);
  });

  it('parses structured logs collapsing repeated INFO while keeping ERROR chains', () => {
    const lines: string[] = [];
    for (let i = 0; i < 80; i++) lines.push(`2026-12-21T01:00:${String(i % 60).padStart(2, '0')}Z INFO heartbeat worker=${i}`);
    lines.push('2026-12-21T01:01:00Z ERROR database pool exhausted');
    lines.push('  Caused by: timeout waiting for slot');
    for (let i = 80; i < 160; i++) lines.push(`2026-12-21T01:02:${String(i % 60).padStart(2, '0')}Z INFO heartbeat worker=${i}`);
    const res = parseDeterministic(lines.join('\n'), 'log', { mode: 'balanced' });
    assert.ok(res && res.folded);
    assert.match(res.output, /ERROR database pool exhausted/);
    assert.match(res.output, /Caused by: timeout waiting for slot/);
    assert.ok(res.output.length < lines.join('\n').length * 0.4);
  });

  it('folds large git diff unchanged context while preserving every +/- line', () => {
    const lines: string[] = ['diff --git a/app.ts b/app.ts', '--- a/app.ts', '+++ b/app.ts', '@@ -1,50 +1,50 @@'];
    for (let i = 0; i < 20; i++) lines.push(` unchanged context line ${i}`);
    lines.push('-oldValue = 1;');
    lines.push('+newValue = 2;');
    for (let i = 20; i < 60; i++) lines.push(` trailing unchanged line ${i}`);
    const res = parseDeterministic(lines.join('\n'), 'diff', { mode: 'balanced' });
    assert.ok(res && res.folded);
    assert.match(res.output, /-oldValue = 1;/);
    assert.match(res.output, /\+newValue = 2;/);
    assert.match(res.output, /@@ -1,50 \+1,50 @@/);
  });

  it('handles both pretty multi-line JSON and single-line minified JSON', () => {
    const arr = Array.from({ length: 60 }, (_, i) => ({
      id: `item-${i}`,
      detail: `verbose routine entry payload number ${i}`,
      ...(i === 35 ? { status: 'failed', error: 'BOOM_ERR' } : {}),
    }));
    const pretty = JSON.stringify({ total: 60, items: arr }, null, 2);
    const prettyRes = parseDeterministic(pretty, 'json', { query: 'BOOM_ERR' });
    assert.ok(prettyRes && prettyRes.folded);
    assert.equal(prettyRes.parser, 'deterministic:json');
    assert.match(prettyRes.output, /BOOM_ERR/);

    const minified = JSON.stringify({ total: 60, items: arr });
    const minRes = parseDeterministic(minified, 'json', { query: 'BOOM_ERR' });
    assert.ok(minRes && minRes.folded);
    assert.equal(minRes.parser, 'deterministic:json-minified');
    assert.match(minRes.output, /BOOM_ERR/);
    assert.match(minRes.output, /omitted/);
  });

  it('parses markdown keeping headings and queried paragraphs', () => {
    const lines = ['# Doc', ''];
    for (let i = 1; i <= 25; i++) {
      lines.push(`## Section ${i}`);
      lines.push(`Routine background paragraph ${i} discussing general setup.`);
      if (i === 18) lines.push('Important detail: enableTokenRotation must be configured.');
      lines.push('Extra filler text line to pad section length.');
      lines.push('');
    }
    const res = parseDeterministic(lines.join('\n'), 'markdown', { query: 'enableTokenRotation' });
    assert.ok(res && res.folded);
    assert.match(res.output, /## Section 18/);
    assert.match(res.output, /enableTokenRotation/);
  });

  it('parses git, pkg, docker, and k8s outputs keeping 100% of errors/conflicts/unhealthy rows', () => {
    const gitText = [
      'On branch main',
      'Unmerged paths:',
      '\tUU src/pay.ts',
      'Changes not staged for commit:',
      '\tmodified:   src/app.ts',
      'Untracked files:',
      ...Array.from({ length: 60 }, (_, i) => `\ttmp/noise_${i}.log`),
    ].join('\n');
    assert.equal(classifyContent(gitText), 'git');
    const gitRes = parseDeterministic(gitText, 'git', {});
    assert.ok(gitRes && gitRes.folded);
    assert.match(gitRes.output, /UU src\/pay\.ts/);
    assert.match(gitRes.output, /modified:\s+src\/app\.ts/);

    const pkgText = [
      '> npm install',
      ...Array.from({ length: 80 }, (_, i) => `http fetch GET 200 https://registry.npmjs.org/p${i}/-/${i}.tgz 10ms`),
      'npm error ERESOLVE unable to resolve dependency tree',
      'exit code 1',
    ].join('\n');
    assert.equal(classifyContent(pkgText), 'pkg');
    const pkgRes = parseDeterministic(pkgText, 'pkg', {});
    assert.ok(pkgRes && pkgRes.folded);
    assert.match(pkgRes.output, /ERESOLVE/);
    assert.match(pkgRes.output, /exit code 1/);

    const dockerText = [
      '#0 building with "default" instance',
      ...Array.from({ length: 80 }, (_, i) => `#${i} [stage 1/2] CACHED`),
      '#81 ERROR: process "/bin/sh -c make" did not complete successfully: exit code: 2',
    ].join('\n');
    assert.equal(classifyContent(dockerText), 'docker');
    const dockerRes = parseDeterministic(dockerText, 'docker', {});
    assert.ok(dockerRes && dockerRes.folded);
    assert.match(dockerRes.output, /ERROR: process/);

    const k8sText = [
      'NAMESPACE NAME READY STATUS RESTARTS AGE',
      ...Array.from({ length: 80 }, (_, i) => `prod worker-${i} 1/1 Running 0 2d`),
      'prod billing-cron 0/1 CrashLoopBackOff 9 1h',
    ].join('\n');
    assert.equal(classifyContent(k8sText), 'k8s');
    const k8sRes = parseDeterministic(k8sText, 'k8s', {});
    assert.ok(k8sRes && k8sRes.folded);
    assert.match(k8sRes.output, /billing-cron/);
    assert.match(k8sRes.output, /CrashLoopBackOff/);
  });

  it('parses terraform, gh, sql, and cloud outputs preserving 100% of diagnostics and exit codes', () => {
    const tfText = [
      'Initializing provider plugins...',
      ...Array.from({ length: 70 }, (_, i) => `aws_subnet.priv_${i}: Refreshing state... [id=subnet-${i}]`),
      'Terraform will perform the following actions:',
      '  # aws_iam_role.worker will be created',
      '  + resource "aws_iam_role" "worker" {}',
      'Plan: 1 to add, 0 to change, 0 to destroy.',
      '│ Error: Provider produced inconsistent final plan',
      'exit code 1',
    ].join('\n');
    assert.equal(classifyContent(tfText), 'terraform');
    const tfRes = parseDeterministic(tfText, 'terraform', {});
    assert.ok(tfRes && tfRes.folded);
    assert.equal(tfRes.parser, 'deterministic:terraform');
    assert.match(tfRes.output, /aws_iam_role\.worker/);
    assert.match(tfRes.output, /Plan: 1 to add/);
    assert.match(tfRes.output, /inconsistent final plan/);
    assert.match(tfRes.output, /exit code 1/);

    const ghText = [
      '##[group]Run actions/checkout@v4',
      ...Array.from({ length: 60 }, (_, i) => `##[group]Step ${i}\nroutine metadata ${i}\n##[endgroup]`),
      'pass\tunit-tests\t10s',
      'fail\tintegration-api\t22s',
      '##[error]Process completed with exit code 1.',
      '::error file=src/api.ts,line=14::Timeout failure',
      'exit code 1',
    ].join('\n');
    assert.equal(classifyContent(ghText), 'gh');
    const ghRes = parseDeterministic(ghText, 'gh', {});
    assert.ok(ghRes && ghRes.folded);
    assert.equal(ghRes.parser, 'deterministic:gh');
    assert.match(ghRes.output, /fail\tintegration-api/);
    assert.match(ghRes.output, /##\[error\]Process completed with exit code 1\./);
    assert.match(ghRes.output, /::error file=src\/api\.ts/);

    const sqlText = [
      ' id | account | status',
      '----+---------+--------',
      ...Array.from({ length: 80 }, (_, i) => ` ${i} | acct_${i} | ok`),
      '(80 rows)',
      'ERROR: deadlock detected',
      'DETAIL: Process 101 waits for ShareLock',
      'HINT: See server log for query details.',
      'exit code 1',
    ].join('\n');
    assert.equal(classifyContent(sqlText), 'sql');
    const sqlRes = parseDeterministic(sqlText, 'sql', {});
    assert.ok(sqlRes && sqlRes.folded);
    assert.equal(sqlRes.parser, 'deterministic:sql');
    assert.match(sqlRes.output, /ERROR: deadlock detected/);
    assert.match(sqlRes.output, /DETAIL: Process 101/);
    assert.match(sqlRes.output, /\(80 rows\)/);

    const cloudText = [
      'Deploying stack prod-api...',
      ...Array.from({ length: 70 }, (_, i) => `CREATE_COMPLETE AWS::Lambda::LayerVersion Layer${i}`),
      'Preview URL: https://prod-api.example.workers.dev',
      'UPDATE_FAILED AWS::IAM::Policy WorkerPolicy',
      'Error: AccessDenied: not authorized',
      'ROLLBACK_IN_PROGRESS stack prod-api',
      'exit code 1',
    ].join('\n');
    assert.equal(classifyContent(cloudText), 'cloud');
    const cloudRes = parseDeterministic(cloudText, 'cloud', {});
    assert.ok(cloudRes && cloudRes.folded);
    assert.equal(cloudRes.parser, 'deterministic:cloud');
    assert.match(cloudRes.output, /UPDATE_FAILED AWS::IAM::Policy WorkerPolicy/);
    assert.match(cloudRes.output, /AccessDenied/);
    assert.match(cloudRes.output, /ROLLBACK_IN_PROGRESS/);
    assert.match(cloudRes.output, /workers\.dev/);
  });
});
