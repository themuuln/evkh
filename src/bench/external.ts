import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BenchFixture } from './fixtures.ts';

export interface ExternalToolProbe {
  name: string;
  binary: string;
  status: 'measured' | 'not_installed' | 'error';
  binaryPath?: string;
  version?: string;
  avgReductionPct?: number;
  avgLatencyMs?: number;
  fixturesRun?: number;
  installHint: string;
  note: string;
}

export interface ExternalComparisonReport {
  timestamp: string;
  tools: ExternalToolProbe[];
  note: string;
}

const TOOL_DEFS: Array<{
  name: string;
  binary: string;
  installHint: string;
  runArgs: (fixturePath: string, fixture: BenchFixture) => string[] | undefined;
}> = [
  {
    name: 'RTK',
    binary: 'rtk',
    installHint: 'brew install rtk-ai/tap/rtk  (or see https://github.com/rtk-ai/rtk)',
    runArgs: () => undefined, // RTK filters live shell commands rather than static fixture files.
  },
  {
    name: 'Headroom',
    binary: 'headroom',
    installHint: 'pip install headroom-ai  (see https://github.com/headroomlabs-ai/headroom)',
    runArgs: () => undefined,
  },
  {
    name: 'Repomix',
    binary: 'repomix',
    installHint: 'npm install -g repomix  (see https://github.com/yamadashy/repomix)',
    runArgs: fixturePath => ['--stdout', '--include', fixturePath],
  },
];

function whichBinary(bin: string): string | undefined {
  const res = spawnSync('which', [bin], { encoding: 'utf8', timeout: 2000 });
  if (res.status === 0 && res.stdout.trim()) return res.stdout.trim().split('\n')[0];
  return undefined;
}

function readVersion(bin: string): string | undefined {
  const res = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 3000 });
  if (res.status === 0) return (res.stdout || res.stderr).trim().split('\n')[0] || undefined;
  return undefined;
}

/**
 * Probe optional external competitor binaries and run safe local replay ONLY
 * for tools actually installed in this environment. Never fabricates numbers.
 */
export function runExternalComparison(fixtures: BenchFixture[]): ExternalComparisonReport {
  const tmpDir = mkdtempSync(join(tmpdir(), 'evkh-ext-bench-'));
  const tools: ExternalToolProbe[] = [];

  try {
    const eligible = fixtures.filter(f => f.eligibleForReduction);
    for (const def of TOOL_DEFS) {
      const binaryPath = whichBinary(def.binary);
      if (!binaryPath) {
        tools.push({
          name: def.name,
          binary: def.binary,
          status: 'not_installed',
          installHint: def.installHint,
          note: `${def.binary} not found on PATH; skipped honestly without fabricating metrics.`,
        });
        continue;
      }

      const version = readVersion(binaryPath);
      const sample = eligible[0];
      if (!sample || !def.runArgs(join(tmpDir, 'probe.txt'), sample)) {
        tools.push({
          name: def.name,
          binary: def.binary,
          binaryPath,
          version,
          status: 'measured',
          fixturesRun: 0,
          installHint: def.installHint,
          note: `Installed (${version ?? 'unknown version'}); requires interactive command/proxy harness for apples-to-apples replay.`,
        });
        continue;
      }

      let origTotal = 0;
      let outTotal = 0;
      let latencyTotal = 0;
      let ran = 0;
      let errorMsg: string | undefined;

      for (const f of eligible.slice(0, 3)) {
        const filePath = join(tmpDir, `${f.id}.txt`);
        writeFileSync(filePath, f.text, 'utf8');
        const args = def.runArgs(filePath, f);
        if (!args) continue;
        const t0 = performance.now();
        const res = spawnSync(binaryPath, args, { encoding: 'utf8', timeout: 10000, cwd: tmpDir });
        const ms = performance.now() - t0;
        if (res.status !== 0) {
          errorMsg = (res.stderr || res.error?.message || `exit ${res.status}`).slice(0, 160);
          continue;
        }
        origTotal += f.text.length;
        outTotal += res.stdout.length;
        latencyTotal += ms;
        ran++;
      }

      if (ran === 0) {
        tools.push({
          name: def.name,
          binary: def.binary,
          binaryPath,
          version,
          status: 'error',
          fixturesRun: 0,
          installHint: def.installHint,
          note: errorMsg ?? 'No fixture executions completed.',
        });
      } else {
        tools.push({
          name: def.name,
          binary: def.binary,
          binaryPath,
          version,
          status: 'measured',
          fixturesRun: ran,
          avgReductionPct: origTotal > 0 ? Number((((origTotal - outTotal) / origTotal) * 100).toFixed(2)) : 0,
          avgLatencyMs: Number((latencyTotal / ran).toFixed(2)),
          installHint: def.installHint,
          note: `Executed ${ran} local fixture(s) via ${binaryPath}.`,
        });
      }
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  return {
    timestamp: new Date().toISOString(),
    tools,
    note: 'External competitor comparison only measures binaries actually installed on PATH; missing tools are reported honestly as not_installed.',
  };
}
