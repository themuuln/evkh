import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FoldMode } from '../core/types.ts';

export interface BenchFixture {
  id: string;
  label: string;
  tool: string;
  query: string;
  mode: FoldMode;
  eligibleForReduction: boolean;
  /** Exact substrings that MUST survive folding (critical diagnostics, exit codes, assertions) */
  criticalDiagnostics: string[];
  /** Query-relevant answer evidence lines (used for recall and follow-up expand simulation) */
  evidenceNeedles: string[];
  /** Primary text input */
  text: string;
  /** Optional second version for repeated/incremental read benchmarks */
  updatedText?: string;
}

function makeFailingTsc(): BenchFixture {
  const lines: string[] = ['> tsc --noEmit -p tsconfig.json'];
  for (let i = 1; i <= 95; i++) {
    lines.push(`Checking src/modules/feature_${i}/index.ts ... ok (${10 + (i % 7)}ms)`);
  }
  lines.push("src/payments/checkout.ts(142,19): error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.");
  lines.push("  Type 'undefined' is not assignable to type 'string'.");
  lines.push('    142   chargeCustomer(req.customerId, amount);');
  lines.push('                         ~~~~~~~~~~~~~~');
  for (let i = 96; i <= 165; i++) {
    lines.push(`Checking src/modules/feature_${i}/handler.ts ... ok (${8 + (i % 5)}ms)`);
  }
  lines.push("src/auth/token.ts(88,7): error TS2322: Type 'number' is not assignable to type 'string'.");
  lines.push('Found 2 errors in 2 files.');
  lines.push('Process exited with code 2');
  return {
    id: 'failing_tsc',
    label: 'Failing tsc build',
    tool: 'build',
    query: 'fix checkout TS2345 type error',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['error TS2345', 'src/payments/checkout.ts(142,19)', 'error TS2322', 'Found 2 errors', 'Process exited with code 2'],
    evidenceNeedles: ['chargeCustomer(req.customerId, amount)', 'error TS2345'],
    text: lines.join('\n'),
  };
}

function makeFailingTests(): BenchFixture {
  const lines: string[] = ['RUN v2.1.0 /repo', ''];
  for (let i = 1; i <= 110; i++) {
    lines.push(` ✓ tests/unit/service_${i}.test.ts (12 tests) 14ms`);
  }
  lines.push(' ❯ tests/integration/billing.test.ts (4 tests | 1 failed) 184ms');
  lines.push('   × calculates proration invoice on plan upgrade');
  lines.push('     AssertionError: expected 1999 to equal 2499');
  lines.push('     Expected: 2499');
  lines.push('     Received: 1999');
  lines.push('     at tests/integration/billing.test.ts:74:28');
  for (let i = 111; i <= 160; i++) {
    lines.push(` ✓ tests/unit/worker_${i}.test.ts (8 tests) 9ms`);
  }
  lines.push('');
  lines.push(' Test Files  1 failed | 160 passed (161)');
  lines.push('      Tests  1 failed | 1723 passed (1724)');
  lines.push('   Duration  4.82s');
  lines.push('exit code 1');
  return {
    id: 'failing_tests',
    label: 'Failing test suite',
    tool: 'test',
    query: 'proration invoice billing test failure',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['AssertionError: expected 1999 to equal 2499', 'Expected: 2499', 'Received: 1999', 'Test Files  1 failed', 'exit code 1'],
    evidenceNeedles: ['calculates proration invoice', 'billing.test.ts:74:28'],
    text: lines.join('\n'),
  };
}

function makeVerboseBuild(): BenchFixture {
  const lines: string[] = ['> vite build', 'vite v6.0.1 building for production...'];
  for (let i = 1; i <= 140; i++) {
    lines.push(`Transforming src/components/ui/Widget${i}.tsx ... ok`);
    lines.push(`dist/assets/chunk-${i}.js   ${(12.4 + (i % 9) * 1.3).toFixed(2)} kB │ gzip: ${(3.2 + (i % 4)).toFixed(2)} kB`);
  }
  lines.push('built in 3.42s');
  lines.push('exit code 0');
  return {
    id: 'verbose_build',
    label: 'Verbose passing build',
    tool: 'build',
    query: 'build duration chunk summary',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['built in 3.42s', 'exit code 0'],
    evidenceNeedles: ['built in 3.42s'],
    text: lines.join('\n'),
  };
}

function makeLargeGrep(): BenchFixture {
  const lines: string[] = [];
  for (let i = 1; i <= 130; i++) {
    lines.push(`src/legacy/module_${i}.ts:${i}:  const timeoutMs = defaultConfig.timeoutMs;`);
  }
  lines.push('src/network/retryPolicy.ts:88:  export const exponentialBackoffJitter = (attempt: number) => Math.min(30000, 250 * 2 ** attempt);');
  for (let i = 131; i <= 220; i++) {
    lines.push(`src/legacy/adapter_${i}.ts:${i}:  return client.request({ timeoutMs: 5000 });`);
  }
  lines.push('Found 221 matches across 221 files.');
  return {
    id: 'large_grep',
    label: 'Large grep with deep hit',
    tool: 'grep',
    query: 'exponentialBackoffJitter retryPolicy',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['Found 221 matches across 221 files.'],
    evidenceNeedles: ['exponentialBackoffJitter'],
    text: lines.join('\n'),
  };
}

function makeLargeTsFile(): BenchFixture {
  const lines: string[] = ['import type { RequestContext } from "./types.ts";', ''];
  for (let i = 1; i <= 28; i++) {
    lines.push(`export function helperRoutine${i}(input: number): number {`);
    lines.push(`  const base = input * ${i + 1};`);
    lines.push(`  const offset = base + ${i * 3};`);
    lines.push(`  const result = offset - ${i};`);
    lines.push(`  return result;`);
    lines.push('}');
    lines.push('');
  }
  lines.push('export function reconcileLedgerBalance(ctx: RequestContext, entries: number[]): number {');
  lines.push('  const startingCents = ctx.openingBalanceCents ?? 0;');
  lines.push('  const deltaCents = entries.reduce((sum, item) => sum + item, 0);');
  lines.push('  const driftGuard = Math.abs(deltaCents) > ctx.maxDriftCents;');
  lines.push('  if (driftGuard) throw new Error("LEDGER_DRIFT_LIMIT_EXCEEDED");');
  lines.push('  return startingCents + deltaCents;');
  lines.push('}');
  lines.push('');
  for (let i = 29; i <= 50; i++) {
    lines.push(`export function helperRoutine${i}(input: number): number {`);
    lines.push(`  const value = input + ${i * 5};`);
    lines.push(`  return value * 2;`);
    lines.push('}');
    lines.push('');
  }
  return {
    id: 'large_ts',
    label: 'Large TypeScript file (deep scope)',
    tool: 'read',
    query: 'reconcileLedgerBalance driftGuard',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['LEDGER_DRIFT_LIMIT_EXCEEDED'],
    evidenceNeedles: ['reconcileLedgerBalance', 'driftGuard'],
    text: lines.join('\n'),
  };
}

function makeLargePythonFile(): BenchFixture {
  const lines: string[] = ['import math', 'from typing import List', ''];
  for (let i = 1; i <= 32; i++) {
    lines.push(`def transform_batch_${i}(values: List[float]) -> float:`);
    lines.push(`    scaled = [v * ${i + 1}.0 for v in values]`);
    lines.push(`    total = sum(scaled)`);
    lines.push(`    return total / max(1, len(scaled))`);
    lines.push('');
  }
  lines.push('def compute_weighted_entropy(probabilities: List[float]) -> float:');
  lines.push('    clipped = [p for p in probabilities if p > 1e-12]');
  lines.push('    entropy_sum = -sum(p * math.log2(p) for p in clipped)');
  lines.push('    return round(entropy_sum, 6)');
  lines.push('');
  for (let i = 33; i <= 55; i++) {
    lines.push(`def finalize_batch_${i}(items: List[int]) -> int:`);
    lines.push(`    return sum(items) + ${i}`);
    lines.push('');
  }
  return {
    id: 'large_py',
    label: 'Large Python file (deep scope)',
    tool: 'read',
    query: 'compute_weighted_entropy clipped',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: [],
    evidenceNeedles: ['compute_weighted_entropy', 'math.log2'],
    text: lines.join('\n'),
  };
}

function makeRepeatedRead(): BenchFixture {
  const baseLines: string[] = [];
  for (let i = 1; i <= 140; i++) {
    baseLines.push(`export const CONFIG_ITEM_${i} = { id: ${i}, enabled: ${i % 2 === 0}, label: "item-${i}" };`);
  }
  const updated = baseLines.slice();
  updated[72] = 'export const CONFIG_ITEM_73 = { id: 73, enabled: true, label: "item-73-hotfix" };';
  return {
    id: 'repeated_read',
    label: 'Repeated file reread (incremental diff)',
    tool: 'read',
    query: 'CONFIG_ITEM_73 hotfix',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: [],
    evidenceNeedles: ['item-73-hotfix'],
    text: baseLines.join('\n'),
    updatedText: updated.join('\n'),
  };
}

function makeLargeJson(): BenchFixture {
  const items: Array<Record<string, unknown>> = [];
  for (let i = 1; i <= 90; i++) {
    items.push({
      id: `job-${i}`,
      worker: `node-${(i % 6) + 1}`,
      durationMs: 120 + i,
      payload: `routine-sync-record-${i}`,
    });
  }
  items[57] = {
    id: 'job-58',
    worker: 'node-4',
    status: 'failed',
    error: 'DEADLOCK_DETECTED_ON_TABLE_LEDGER',
    durationMs: 9123,
  };
  const payload = {
    runId: 'run-2026-12-21',
    total: items.length,
    summary: '1 job failed during nightly sync',
    jobs: items,
  };
  return {
    id: 'large_json',
    label: 'Large JSON payload with deep error',
    tool: 'json',
    query: 'DEADLOCK_DETECTED_ON_TABLE_LEDGER job-58',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['DEADLOCK_DETECTED_ON_TABLE_LEDGER', '1 job failed'],
    evidenceNeedles: ['job-58', 'DEADLOCK_DETECTED_ON_TABLE_LEDGER'],
    text: JSON.stringify(payload, null, 2),
  };
}

function makeMultilingual(): BenchFixture {
  const lines: string[] = [];
  for (let i = 1; i <= 80; i++) {
    lines.push(`2026-12-21T06:00:${String(i % 60).padStart(2, '0')}Z INFO routine heartbeat worker=${i} 状态正常 хэвийн`);
  }
  lines.push('2026-12-21T06:01:22Z WARN 数据库连接池超时 холболтын хугацаа дууслаа retry=3');
  lines.push('2026-12-21T06:01:23Z ERROR 支付网关签名验证失败 төлбөрийн баталгаажуулалт амжилтгүй');
  for (let i = 81; i <= 160; i++) {
    lines.push(`2026-12-21T06:02:${String(i % 60).padStart(2, '0')}Z INFO metric flush count=${i} 状态正常 хэвийн`);
  }
  return {
    id: 'multilingual',
    label: 'Multilingual logs (CJK + Cyrillic/Mongolian + EN)',
    tool: 'log',
    query: '数据库连接池超时 төлбөрийн баталгаажуулалт',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['数据库连接池超时', '支付网关签名验证失败', 'төлбөрийн баталгаажуулалт амжилтгүй'],
    evidenceNeedles: ['数据库连接池超时', 'төлбөрийн баталгаажуулалт'],
    text: lines.join('\n'),
  };
}

function makeTracebackAndDiff(): BenchFixture {
  const lines: string[] = [];
  for (let i = 1; i <= 60; i++) {
    lines.push(`2026-12-21T05:00:${String(i % 60).padStart(2, '0')}Z DEBUG processing chunk ${i} of 60`);
  }
  lines.push('Traceback (most recent call last):');
  lines.push('  File "app/worker.py", line 44, in run_job');
  lines.push('    dispatch_record(item)');
  lines.push('  File "app/dispatch.py", line 91, in dispatch_record');
  lines.push('    raise ConnectionResetError("Upstream closed socket")');
  lines.push('ConnectionResetError: Upstream closed socket');
  lines.push('Caused by: TimeoutError: read timed out');
  lines.push('diff --git a/app/dispatch.py b/app/dispatch.py');
  lines.push('--- a/app/dispatch.py');
  lines.push('+++ b/app/dispatch.py');
  lines.push('@@ -88,3 +88,4 @@');
  lines.push(' def dispatch_record(item):');
  lines.push('-    return send(item)');
  lines.push('+    return send(item, timeout=15)');
  lines.push('exit code 1');
  for (let i = 61; i <= 140; i++) {
    lines.push(`2026-12-21T05:02:${String(i % 60).padStart(2, '0')}Z DEBUG cleanup temp handle ${i}`);
  }
  return {
    id: 'traceback_diff',
    label: 'Python traceback chain + git diff',
    tool: 'bash',
    query: 'dispatch_record ConnectionResetError',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: [
      'Traceback (most recent call last):',
      'ConnectionResetError: Upstream closed socket',
      'Caused by: TimeoutError: read timed out',
      '+    return send(item, timeout=15)',
      'exit code 1',
    ],
    evidenceNeedles: ['dispatch.py', 'timeout=15'],
    text: lines.join('\n'),
  };
}

function makeShortBypass(): BenchFixture {
  return {
    id: 'short_bypass',
    label: 'Short result bypass',
    tool: 'bash',
    query: 'git status',
    mode: 'balanced',
    eligibleForReduction: false,
    criticalDiagnostics: ['On branch main', 'nothing to commit'],
    evidenceNeedles: ['On branch main'],
    text: 'On branch main\nnothing to commit, working tree clean\n',
  };
}

function makeGitStatusNoisy(): BenchFixture {
  const lines: string[] = [
    'On branch feature/payments',
    'You have unmerged paths.',
    'Unmerged paths:',
    '  (use "git add <file>..." to mark resolution)',
    '\tUU src/payments/webhook.ts',
    'Changes not staged for commit:',
    '\tmodified:   src/api/server.ts',
    'Untracked files:',
    '  (use "git add <file>..." to include in what will be committed)',
  ];
  for (let i = 1; i <= 140; i++) {
    lines.push(`\ttmp/cache/artifact_${i}.log`);
  }
  return {
    id: 'git_status_noisy',
    label: 'Noisy git status with merge conflict',
    tool: 'git',
    query: 'webhook merge conflict',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['UU src/payments/webhook.ts', 'modified:   src/api/server.ts'],
    evidenceNeedles: ['src/payments/webhook.ts'],
    text: lines.join('\n'),
  };
}

function makeNpmInstallFail(): BenchFixture {
  const lines: string[] = ['> npm install'];
  for (let i = 1; i <= 120; i++) {
    lines.push(`http fetch GET 200 https://registry.npmjs.org/pkg-${i}/-/${i}.tgz ${12 + (i % 9)}ms`);
  }
  lines.push('npm error code ERESOLVE');
  lines.push('npm error ERESOLVE unable to resolve dependency tree');
  lines.push('npm error Found: react@18.3.1');
  lines.push('npm error Could not resolve dependency: peer react@"^19.0.0" from some-ui@2.0.0');
  lines.push('exit code 1');
  return {
    id: 'npm_install_fail',
    label: 'npm install ERESOLVE failure',
    tool: 'pkg',
    query: 'ERESOLVE peer dependency',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['ERESOLVE unable to resolve dependency tree', 'peer react@"^19.0.0"', 'exit code 1'],
    evidenceNeedles: ['some-ui@2.0.0'],
    text: lines.join('\n'),
  };
}

function makeDockerBuildFail(): BenchFixture {
  const lines: string[] = ['#0 building with "default" instance using docker driver'];
  for (let i = 1; i <= 110; i++) {
    lines.push(`#${i} [stage-${i % 4} ${i}/12] CACHED`);
  }
  lines.push('#112 [builder 8/9] RUN npm run build');
  lines.push('#112 3.41 ERROR: Module not found: Can\'t resolve "./missing.ts"');
  lines.push('ERROR: failed to solve: process "/bin/sh -c npm run build" did not complete successfully: exit code: 1');
  lines.push('exit code 1');
  return {
    id: 'docker_build_fail',
    label: 'Docker BuildKit failure',
    tool: 'docker',
    query: 'missing.ts build failure',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['ERROR: Module not found', 'did not complete successfully: exit code: 1'],
    evidenceNeedles: ['missing.ts'],
    text: lines.join('\n'),
  };
}

function makeKubectlPodsCrash(): BenchFixture {
  const lines: string[] = ['NAMESPACE   NAME                           READY   STATUS             RESTARTS   AGE'];
  for (let i = 1; i <= 140; i++) {
    lines.push(`prod        api-worker-${String(i).padStart(3, '0')}                 1/1     Running            0          4d`);
  }
  lines.push('prod        payments-cron-9b7f4d           0/1     CrashLoopBackOff   14         2h');
  lines.push('prod        ledger-sync-6c8a2e             0/1     OOMKilled          7          45m');
  return {
    id: 'kubectl_pods_crash',
    label: 'kubectl get pods with crashes',
    tool: 'k8s',
    query: 'CrashLoopBackOff OOMKilled',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['payments-cron-9b7f4d', 'CrashLoopBackOff', 'ledger-sync-6c8a2e', 'OOMKilled'],
    evidenceNeedles: ['payments-cron-9b7f4d', 'ledger-sync-6c8a2e'],
    text: lines.join('\n'),
  };
}

function makeMongolianInflected(): BenchFixture {
  const lines: string[] = [];
  for (let i = 1; i <= 130; i++) {
    lines.push(`Системийн ердийн бичлэг дугаар ${i}: үйлчилгээ хэвийн ажиллаж байна.`);
  }
  lines[68] = 'Анхааруулга: төлбөрийн баталгаажуулалтын холболтын хугацаа дууссан байна.';
  return {
    id: 'mongolian_inflected',
    label: 'Mongolian Cyrillic agglutinative inflection recall',
    tool: 'read',
    query: 'төлбөр холболт',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: [],
    evidenceNeedles: ['төлбөрийн баталгаажуулалтын холболтын'],
    text: lines.join('\n'),
  };
}

function makeMinifiedJsonError(): BenchFixture {
  const records = Array.from({ length: 120 }, (_, i) => ({
    id: `rec-${i}`,
    region: `ap-east-${(i % 3) + 1}`,
    detail: `normal-telemetry-record-payload-padding-${i}`,
    ...(i === 83 ? { status: 'error', error: 'QUOTA_EXCEEDED_REGION_LIMIT' } : {}),
  }));
  const minified = JSON.stringify({ total: records.length, ok: false, error: '1 record failed', items: records });
  return {
    id: 'minified_json_error',
    label: 'Single-line minified JSON with buried error',
    tool: 'json',
    query: 'QUOTA_EXCEEDED_REGION_LIMIT',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['QUOTA_EXCEEDED_REGION_LIMIT', '1 record failed'],
    evidenceNeedles: ['QUOTA_EXCEEDED_REGION_LIMIT'],
    text: minified,
  };
}

function makeRealCodebaseSelfRead(): BenchFixture {
  let content = '';
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidate = join(here, '..', 'core', 'pipeline.ts');
    if (existsSync(candidate)) content = readFileSync(candidate, 'utf8');
  } catch {
    // Fallback if bundled in a location without source tree.
  }
  if (!content) {
    content = Array.from(
      { length: 220 },
      (_, i) => `export function pipelineStep${i}(x: number) { return ${i === 120 ? 'processText(x)' : 'x + ' + i}; }`,
    ).join('\n');
  }
  const hasReal = content.includes('buildHeader');
  return {
    id: 'real_codebase_self_read',
    label: 'Real codebase source read (pipeline.ts)',
    tool: 'read',
    query: hasReal ? 'processText buildHeader' : 'processText',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: [],
    evidenceNeedles: hasReal ? ['buildHeader', 'processText'] : ['processText'],
    text: content,
  };
}

function makeTerraformPlanFail(): BenchFixture {
  const lines: string[] = ['Initializing provider plugins...'];
  for (let i = 1; i <= 90; i++) {
    lines.push(`aws_subnet.private_${i}: Refreshing state... [id=subnet-0a1b2c3d${String(i).padStart(4, '0')}]`);
  }
  lines.push('Terraform will perform the following actions:');
  lines.push('  # aws_iam_role.worker will be created');
  lines.push('  + resource "aws_iam_role" "worker" {');
  lines.push('      + name = "evkh-worker-role"');
  lines.push('    }');
  lines.push('  # aws_rds_cluster.ledger will be updated in-place');
  lines.push('  ~ resource "aws_rds_cluster" "ledger" {');
  lines.push('      ~ backup_retention_period = 7 -> 14');
  lines.push('    }');
  lines.push('Plan: 1 to add, 1 to change, 0 to destroy.');
  lines.push('╷');
  lines.push('│ Error: Provider produced inconsistent final plan');
  lines.push('│   with aws_rds_cluster.ledger,');
  lines.push('│   on database.tf line 42, in resource "aws_rds_cluster" "ledger":');
  lines.push('╵');
  lines.push('exit code 1');
  return {
    id: 'terraform_plan_fail',
    label: 'Terraform plan with inconsistent plan error',
    tool: 'terraform',
    query: 'aws_rds_cluster ledger plan error',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: [
      'Plan: 1 to add, 1 to change, 0 to destroy.',
      '│ Error: Provider produced inconsistent final plan',
      'exit code 1',
    ],
    evidenceNeedles: ['aws_iam_role.worker', 'backup_retention_period = 7 -> 14'],
    text: lines.join('\n'),
  };
}

function makeGhActionsCiFail(): BenchFixture {
  const lines: string[] = ['##[group]Run actions/checkout@v4', 'Syncing repository: org/service'];
  for (let i = 1; i <= 75; i++) {
    lines.push(`##[group]Step ${i} cache restore`);
    lines.push(`Restored cache chunk ${i}/75 (routine artifact metadata)`);
    lines.push('##[endgroup]');
  }
  lines.push('pass\tunit-core\t12s');
  lines.push('pass\tunit-api\t18s');
  lines.push('fail\tintegration-billing\t44s');
  lines.push('##[error]Process completed with exit code 1.');
  lines.push('::error file=tests/billing.test.ts,line=92::Expected invoice status paid');
  lines.push('exit code 1');
  return {
    id: 'gh_actions_ci_fail',
    label: 'GitHub Actions CI failure log',
    tool: 'gh',
    query: 'integration-billing failure invoice',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: [
      '##[error]Process completed with exit code 1.',
      '::error file=tests/billing.test.ts,line=92::Expected invoice status paid',
      'fail\tintegration-billing\t44s',
      'exit code 1',
    ],
    evidenceNeedles: ['tests/billing.test.ts', 'Expected invoice status paid'],
    text: lines.join('\n'),
  };
}

function makePsqlQueryAndError(): BenchFixture {
  const lines: string[] = [
    '  id  |     account     | amount_cents | status',
    '------+-----------------+--------------+---------',
  ];
  for (let i = 1; i <= 110; i++) {
    lines.push(` ${String(i).padStart(4)} | acct_routine_${String(i).padStart(3, '0')} |       ${1000 + i} | settled`);
  }
  lines.push('(110 rows)');
  lines.push('ERROR: deadlock detected');
  lines.push('DETAIL: Process 14201 waits for ShareLock on transaction 99812; blocked by process 14198.');
  lines.push('HINT: See server log for query details.');
  lines.push('STATEMENT: UPDATE ledger_entries SET status = \'settled\' WHERE id = 42;');
  lines.push('exit code 1');
  return {
    id: 'psql_query_and_error',
    label: 'PostgreSQL psql dump with deadlock error',
    tool: 'sql',
    query: 'deadlock ShareLock ledger_entries',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: [
      'ERROR: deadlock detected',
      'DETAIL: Process 14201 waits for ShareLock',
      'HINT: See server log for query details.',
      '(110 rows)',
    ],
    evidenceNeedles: ['ledger_entries', 'Process 14201'],
    text: lines.join('\n'),
  };
}

function makeCloudDeployFail(): BenchFixture {
  const lines: string[] = ['Deploying stack prod-api via cloud CLI...'];
  for (let i = 1; i <= 95; i++) {
    lines.push(`2026-12-21T07:00:${String(i % 60).padStart(2, '0')}Z CREATE_COMPLETE AWS::Lambda::LayerVersion AssetLayer${i}`);
  }
  lines.push('deployment id: dep-8f92c1ab');
  lines.push('Preview URL: https://prod-api.example.workers.dev');
  lines.push('2026-12-21T07:02:11Z UPDATE_FAILED AWS::IAM::Policy WorkerPolicy');
  lines.push('Error: AccessDenied: User is not authorized to perform iam:PutRolePolicy');
  lines.push('2026-12-21T07:02:12Z ROLLBACK_IN_PROGRESS stack prod-api');
  lines.push('exit code 1');
  return {
    id: 'cloud_deploy_fail',
    label: 'Cloud deploy failure with rollback and AccessDenied',
    tool: 'cloud',
    query: 'AccessDenied WorkerPolicy rollback',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: [
      'UPDATE_FAILED AWS::IAM::Policy WorkerPolicy',
      'Error: AccessDenied',
      'ROLLBACK_IN_PROGRESS',
      'https://prod-api.example.workers.dev',
      'exit code 1',
    ],
    evidenceNeedles: ['WorkerPolicy', 'dep-8f92c1ab'],
    text: lines.join('\n'),
  };
}

function makeCrossLingualSynonym(): BenchFixture {
  const lines: string[] = [];
  for (let i = 1; i <= 120; i++) {
    lines.push(`worker-${i % 8} status=healthy jobs_processed=${100 + i} queue_depth=0`);
  }
  lines[64] = 'CRITICAL: container worker-9 terminated with OOMKilled (heap allocation limit exceeded 4096MiB)';
  return {
    id: 'cross_lingual_synonym',
    label: 'Zero-word-overlap Mongolian query vs English OOM log',
    tool: 'read',
    query: 'санах ой хэтэрсэн гацалт',
    mode: 'balanced',
    eligibleForReduction: true,
    criticalDiagnostics: ['OOMKilled', 'heap allocation limit exceeded 4096MiB'],
    evidenceNeedles: ['OOMKilled', 'heap allocation'],
    text: lines.join('\n'),
  };
}

export const BENCH_FIXTURES: BenchFixture[] = [
  makeFailingTsc(),
  makeFailingTests(),
  makeVerboseBuild(),
  makeLargeGrep(),
  makeLargeTsFile(),
  makeLargePythonFile(),
  makeRepeatedRead(),
  makeLargeJson(),
  makeMultilingual(),
  makeTracebackAndDiff(),
  makeShortBypass(),
  makeGitStatusNoisy(),
  makeNpmInstallFail(),
  makeDockerBuildFail(),
  makeKubectlPodsCrash(),
  makeMongolianInflected(),
  makeMinifiedJsonError(),
  makeRealCodebaseSelfRead(),
  makeTerraformPlanFail(),
  makeGhActionsCiFail(),
  makePsqlQueryAndError(),
  makeCloudDeployFail(),
  makeCrossLingualSynonym(),
];
