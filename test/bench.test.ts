import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatBenchmarkMarkdown, runBenchmarkSuite } from '../src/bench/suite.ts';

describe('benchmark suite & release gates', () => {
  it('passes every P0/P1 release gate across all 23 fixtures', async () => {
    const report = await runBenchmarkSuite();
    assert.equal(report.strategies[0].fixtures.length, 23);
    const md = formatBenchmarkMarkdown(report);
    assert.match(md, /evkh Benchmark Report/);

    const failures = report.gates.filter(g => !g.passed);
    assert.deepEqual(
      failures,
      [],
      `Release gates failed:\n${failures.map(f => `  - ${f.name}: observed=${f.observed}, target=${f.target}`).join('\n')}\n\n${md}`,
    );
    assert.equal(report.allGatesPassed, true);

    const auto = report.strategies.find(s => s.strategy === 'evkh_auto')!;
    const raw = report.strategies.find(s => s.strategy === 'raw')!;
    assert.equal(auto.criticalDiagnosticRetentionPct, 100);
    assert.equal(auto.exactRecoveryPct, 100);
    assert.equal(raw.criticalDiagnosticRetentionPct, 100);
    assert.ok(auto.eligibleAvgReductionPct >= 50);
  });
});
