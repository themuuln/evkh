import type { AccountingSummary } from '../core/types.ts';
import type { BenchmarkReport } from '../bench/suite.ts';
import { EVKH_VERSION } from '../version.ts';

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderDashboardText(stats: AccountingSummary, bench?: BenchmarkReport): string {
  const lines: string[] = [
    `evkh Dashboard v${EVKH_VERSION}`,
    '='.repeat(40),
    `Total calls: ${stats.totalCalls}`,
    `Actual gross reduction: ${stats.actual.reductionPct}% (${stats.actual.grossSavedChars} chars, ~${stats.actual.estimatedGrossSavedTokens} est. tokens)`,
    `Actual net reduction (after recovery): ${stats.actual.netReductionPct}% (${stats.actual.netSavedChars} chars, ~${stats.actual.estimatedNetSavedTokens} est. tokens)`,
    `Hypothetical (shadow/holdout): ${stats.hypothetical.savedChars} chars (~${stats.hypothetical.estimatedSavedTokens} est. tokens, ${stats.hypothetical.holdoutCalls} holdout calls)`,
    `Recovery requests: ${stats.recovery.requests} (stale: ${stats.recovery.staleHits}, rate: ${(stats.recovery.recoveryRate * 100).toFixed(1)}%)`,
    `Reliability: fallbacks=${stats.reliability.fallbacks}, errors=${stats.reliability.errors}`,
    `Latency: p50=${stats.performance.p50Ms}ms, p95=${stats.performance.p95Ms}ms, max=${stats.performance.maxMs}ms, avgCpu=${stats.performance.avgCpuMs}ms, peakRss=${(stats.performance.peakRssBytes / (1024 * 1024)).toFixed(2)} MiB`,
    '',
    'By category:',
  ];
  for (const [cat, bucket] of Object.entries(stats.byCategory)) {
    lines.push(
      `  ${cat.padEnd(18)} calls=${String(bucket.count).padEnd(5)} saved=${bucket.savedChars} chars (~${bucket.estimatedSavedTokens} est. tok)`,
    );
  }
  if (bench) {
    lines.push('', `Benchmark (${bench.allGatesPassed ? 'ALL GATES PASS' : 'GATES FAILED'}):`);
    for (const g of bench.gates) {
      lines.push(`  [${g.passed ? 'PASS' : 'FAIL'}] ${g.name}: ${g.observed} (target ${g.target})`);
    }
  }
  lines.push('', stats.note);
  return lines.join('\n');
}

export function renderDashboardHtml(stats: AccountingSummary, bench?: BenchmarkReport): string {
  const catRows = Object.entries(stats.byCategory)
    .map(
      ([cat, b]) =>
        `<tr><td><code>${esc(cat)}</code></td><td class="num">${b.count}</td><td class="num">${b.originalChars}</td><td class="num">${b.outputChars}</td><td class="num">${b.savedChars}</td><td class="num">${b.estimatedSavedTokens}</td></tr>`,
    )
    .join('\n');

  const benchSection = bench
    ? `
    <section class="card">
      <h2>Benchmark &amp; Release Gates <span class="badge ${bench.allGatesPassed ? 'ok' : 'fail'}">${bench.allGatesPassed ? 'ALL PASS' : 'FAIL'}</span></h2>
      <p class="muted">${esc(bench.timestamp)} · ${esc(bench.runtime)} (${esc(bench.platform)}/${esc(bench.arch)})</p>
      <table>
        <thead><tr><th>Strategy</th><th class="num">Gross</th><th class="num">Net</th><th class="num">Diag</th><th class="num">Recall</th><th class="num">Recovery</th><th class="num">Det p95</th><th class="num">Full p95</th><th class="num">Peak RSS</th></tr></thead>
        <tbody>
          ${bench.strategies
            .map(
              s =>
                `<tr><td><code>${esc(s.strategy)}</code></td><td class="num">${s.eligibleAvgReductionPct}%</td><td class="num">${s.eligibleNetReductionPct}%</td><td class="num">${s.criticalDiagnosticRetentionPct}%</td><td class="num">${s.evidenceRecallPct}%</td><td class="num">${s.exactRecoveryPct}%</td><td class="num">${s.deterministicP95Ms} ms</td><td class="num">${s.fullP95Ms} ms</td><td class="num">${s.peakRssMiB} MiB</td></tr>`,
            )
            .join('\n')}
        </tbody>
      </table>
      <h3>Gate Checks</h3>
      <table>
        <thead><tr><th>Gate</th><th>Target</th><th>Observed</th><th>Status</th></tr></thead>
        <tbody>
          ${bench.gates
            .map(
              g =>
                `<tr><td>${esc(g.name)}</td><td>${esc(g.target)}</td><td>${esc(g.observed)}</td><td><span class="badge ${g.passed ? 'ok' : 'fail'}">${g.passed ? 'PASS' : 'FAIL'}</span></td></tr>`,
            )
            .join('\n')}
        </tbody>
      </table>
      <p class="muted">${esc(bench.competitorsNote)}</p>
    </section>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>evkh v${esc(EVKH_VERSION)} Dashboard</title>
  <style>
    :root { color-scheme: light dark; --bg: #f6f7f9; --card: #ffffff; --fg: #111827; --muted: #4b5563; --border: #e5e7eb; --ok: #047857; --ok-bg: #d1fae5; --fail: #b91c1c; --fail-bg: #fee2e2; }
    @media (prefers-color-scheme: dark) {
      :root { --bg: #0f1115; --card: #181b22; --fg: #f3f4f6; --muted: #9ca3af; --border: #2a2f3a; --ok: #6ee7b7; --ok-bg: #064e3b; --fail: #fca5a5; --fail-bg: #7f1d1d; }
    }
    body { margin: 0; font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--fg); padding: 24px; }
    main { max-width: 1040px; margin: 0 auto; display: grid; gap: 16px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 18px 20px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; }
    .kpi { border: 1px solid var(--border); border-radius: 8px; padding: 12px; }
    .kpi .label { font-size: 12px; color: var(--muted); }
    .kpi .val { font-size: 20px; font-weight: 600; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 13px; }
    th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border); }
    th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }
    .badge.ok { background: var(--ok-bg); color: var(--ok); }
    .badge.fail { background: var(--fail-bg); color: var(--fail); }
    .muted { color: var(--muted); font-size: 12px; }
    h1 { margin: 0 0 4px; font-size: 22px; }
    h2 { margin: 0 0 8px; font-size: 16px; }
    h3 { margin: 14px 0 6px; font-size: 14px; }
  </style>
</head>
<body>
  <main>
    <section class="card">
      <h1>evkh Dashboard <span class="muted">v${esc(EVKH_VERSION)}</span></h1>
      <p class="muted">${esc(stats.note)}</p>
      <div class="grid">
        <div class="kpi"><div class="label">Total Calls</div><div class="val">${stats.totalCalls}</div></div>
        <div class="kpi"><div class="label">Actual Net Reduction</div><div class="val">${stats.actual.netReductionPct}%</div></div>
        <div class="kpi"><div class="label">Actual Gross Reduction</div><div class="val">${stats.actual.reductionPct}%</div></div>
        <div class="kpi"><div class="label">Hypothetical (Holdout)</div><div class="val">${stats.hypothetical.estimatedSavedTokens} est. tok</div></div>
        <div class="kpi"><div class="label">Recovery Requests</div><div class="val">${stats.recovery.requests} (${stats.recovery.staleHits} stale)</div></div>
        <div class="kpi"><div class="label">Latency p95</div><div class="val">${stats.performance.p95Ms} ms</div></div>
      </div>
    </section>
    <section class="card">
      <h2>Separated Accounting by Category</h2>
      <table>
        <thead><tr><th>Category</th><th class="num">Calls</th><th class="num">Orig Chars</th><th class="num">Out Chars</th><th class="num">Saved Chars</th><th class="num">Est. Saved Tokens</th></tr></thead>
        <tbody>${catRows}</tbody>
      </table>
    </section>
    ${benchSection}
  </main>
</body>
</html>
`;
}
