import {
  estimateCompoundedImpact,
  formatCompactCount,
  formatContextWindowsSaved,
  formatEstUsd,
  formatExactNumber,
  formatLiveEventRow,
  formatPagesSkipped,
  formatSavingsBar,
  MILESTONE_TOKENS,
  resolvePricePerMtok,
  resolveSavingsTier,
} from '../core/report.ts';
import type { AccountingEvent, AccountingSummary, FoldTrace, LifetimeSummary } from '../core/types.ts';
import type { BenchmarkReport } from '../bench/suite.ts';
import { EVKH_VERSION } from '../version.ts';

export interface EmbeddedTracePayload {
  lines: string[];
  trace: FoldTrace;
  truncatedLines?: number;
}

export interface DashboardRenderOptions {
  live?: boolean;
  pricePerMtok?: number;
  embeddedTraces?: Record<string, EmbeddedTracePayload>;
  lifetime?: LifetimeSummary;
}

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function formatTimeShort(ts: number): string {
  try {
    return new Date(ts).toISOString().slice(11, 19);
  } catch {
    return '—';
  }
}

function isFoldedCategory(cat: AccountingEvent['category']): boolean {
  return cat === 'scored' || cat === 'deterministic' || cat === 'lexical' || cat === 'incremental';
}

function formatRateLabel(rate: number): string {
  if (Number.isInteger(rate)) return String(rate);
  return rate.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function formatUsdNum(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0.0005) return '$0.00';
  return usd < 0.01 ? `~$${usd.toFixed(3)}` : `~$${usd.toFixed(2)}`;
}

export function renderDashboardText(
  stats: AccountingSummary,
  bench?: BenchmarkReport,
  events?: AccountingEvent[],
  options?: { pricePerMtok?: number; lifetime?: LifetimeSummary },
): string {
  const rate = resolvePricePerMtok(options?.pricePerMtok);
  const netTok = Math.max(0, stats.actual.estimatedNetSavedTokens);
  const usd = formatEstUsd(netTok, rate) ?? '$0.00';
  const ctx = formatContextWindowsSaved(netTok);
  const lines: string[] = [
    `evkh Dashboard v${EVKH_VERSION}`,
    '='.repeat(40),
  ];

  const lt = options?.lifetime;
  if (lt && lt.totalFolds > 0) {
    const impact = estimateCompoundedImpact(lt.netSavedTokens, { turns: 20, cacheHitRate: 0.5, pricePerMtok: rate });
    const annual = estimateCompoundedImpact(lt.projectedAnnualTokens, { turns: 20, cacheHitRate: 0.5, pricePerMtok: rate });
    lines.push(
      `All-time lifetime: ${formatExactNumber(lt.netSavedTokens)} est. tokens saved (${lt.workspacesCount} repo${lt.workspacesCount === 1 ? '' : 's'}, ${lt.totalFolds} folds, ${formatExactNumber(lt.totalLinesCut)} lines cut, ${formatPagesSkipped(lt.netSavedTokens)} skipped) · Rank: ${lt.tier.name}${lt.tier.nextName ? ` (${lt.tier.progressPct}% → ${lt.tier.nextName})` : ''}`,
      `Multi-turn impact (20t, 50% cache): ${formatExactNumber(impact.tokenReadsAvoided)} input reads avoided (${formatUsdNum(impact.compoundedUsd)} est.) · Pace: ~${formatExactNumber(lt.projectedAnnualTokens)} tok/yr (${formatUsdNum(annual.compoundedUsd)} est. @ 250d)`,
      '',
    );
  }

  lines.push(
    `Total calls: ${stats.totalCalls}`,
    `Actual gross reduction: ${stats.actual.reductionPct}% (${stats.actual.grossSavedChars} chars, ~${stats.actual.estimatedGrossSavedTokens} est. tokens)`,
    `Actual net reduction (after recovery): ${stats.actual.netReductionPct}% (${stats.actual.netSavedChars} chars, ~${stats.actual.estimatedNetSavedTokens} est. tokens) [${formatSavingsBar(stats.actual.netReductionPct, 12)}]`,
    `Est. value saved: ${usd} est. (@ $${formatRateLabel(rate)}/Mtok; local estimate, not provider-billed)`,
    `Context reclaimed: ~${ctx} 200K context window`,
    `Hypothetical (shadow/holdout): ${stats.hypothetical.savedChars} chars (~${stats.hypothetical.estimatedSavedTokens} est. tokens, ${stats.hypothetical.holdoutCalls} holdout calls)`,
    `Recovery requests: ${stats.recovery.requests} (stale: ${stats.recovery.staleHits}, rate: ${(stats.recovery.recoveryRate * 100).toFixed(1)}%)`,
    `Reliability: fallbacks=${stats.reliability.fallbacks}, errors=${stats.reliability.errors}`,
    `Latency: p50=${stats.performance.p50Ms}ms, p95=${stats.performance.p95Ms}ms, max=${stats.performance.maxMs}ms, avgCpu=${stats.performance.avgCpuMs}ms, peakRss=${(stats.performance.peakRssBytes / (1024 * 1024)).toFixed(2)} MiB`,
    '',
    'By category:',
  );
  for (const [cat, bucket] of Object.entries(stats.byCategory)) {
    lines.push(
      `  ${cat.padEnd(18)} calls=${String(bucket.count).padEnd(5)} saved=${bucket.savedChars} chars (~${bucket.estimatedSavedTokens} est. tok)`,
    );
  }
  if (events && events.length > 0) {
    const topFolds = events
      .filter(e => isFoldedCategory(e.category))
      .map(e => ({
        ev: e,
        savedTok: Math.max(0, e.estimatedOriginalTokens - e.estimatedOutputTokens),
        pct: e.originalChars > 0 ? Math.round(((e.originalChars - e.outputChars) / e.originalChars) * 100) : 0,
      }))
      .filter(x => x.savedTok > 0)
      .sort((a, b) => b.savedTok - a.savedTok)
      .slice(0, 3);
    if (topFolds.length > 0) {
      lines.push('', 'Top folds:');
      for (const item of topFolds) {
        const itemUsd = formatEstUsd(item.savedTok, rate);
        lines.push(
          `  ★ ${item.ev.tool}${item.ev.sourcePath ? ` (${item.ev.sourcePath})` : ''}: −${formatCompactCount(item.savedTok)} est. tok (−${item.pct}%${itemUsd ? `, ${itemUsd} est.` : ''})`,
        );
      }
    }
    lines.push('', 'Recent Folds (Per-Call Savings):');
    for (const ev of events.slice(-25).reverse()) {
      lines.push(`  ${formatLiveEventRow(ev)}`);
    }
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

export function renderDashboardHtml(
  stats: AccountingSummary,
  bench?: BenchmarkReport,
  events?: AccountingEvent[],
  options: DashboardRenderOptions = {},
): string {
  const live = Boolean(options.live);
  const defaultRate = resolvePricePerMtok(options.pricePerMtok);
  const embeddedTraces = options.embeddedTraces ?? {};
  const netTok = Math.max(0, stats.actual.estimatedNetSavedTokens);
  const lifetime: LifetimeSummary =
    options.lifetime && options.lifetime.netSavedTokens >= netTok
      ? options.lifetime
      : {
          totalCalls: stats.totalCalls,
          totalFolds:
            stats.byCategory.scored.count +
            stats.byCategory.deterministic.count +
            stats.byCategory.lexical.count +
            stats.byCategory.incremental.count,
          workspacesCount: 1,
          sessionsCount: 1,
          netSavedTokens: netTok,
          grossSavedTokens: Math.max(0, stats.actual.estimatedGrossSavedTokens),
          recoveredTokens: Math.max(0, stats.actual.estimatedRecoveredTokens),
          netSavedChars: Math.max(0, stats.actual.netSavedChars),
          totalLinesCut: (events ?? []).reduce((sum, e) => sum + (e.cutLines ?? 0), 0),
          netReductionPct: stats.actual.netReductionPct,
          activeDays: 1,
          avgDailyTokens: netTok,
          projectedAnnualTokens: netTok * 250,
          tier: resolveSavingsTier(netTok),
        };

  const initImpact = estimateCompoundedImpact(lifetime.netSavedTokens, {
    turns: 20,
    cacheHitRate: 0.5,
    pricePerMtok: defaultRate,
  });
  const initAnnual = estimateCompoundedImpact(lifetime.projectedAnnualTokens, {
    turns: 20,
    cacheHitRate: 0.5,
    pricePerMtok: defaultRate,
  });
  const initUsd = formatEstUsd(netTok, defaultRate) ?? '$0.00';
  const initCtx = formatContextWindowsSaved(netTok);
  const initPct = Math.max(0, Math.min(100, stats.actual.netReductionPct));

  const recentEvents = (events ?? []).slice(-40).reverse();

  const catRows = Object.entries(stats.byCategory)
    .map(
      ([cat, b]) =>
        `<tr><td><code>${esc(cat)}</code></td><td class="num">${b.count}</td><td class="num">${b.originalChars}</td><td class="num">${b.outputChars}</td><td class="num">${b.savedChars}</td><td class="num">${b.estimatedSavedTokens}</td></tr>`,
    )
    .join('\n');

  const recentRowsHtml = recentEvents
    .map(ev => {
      const savedTok = Math.max(0, ev.estimatedOriginalTokens - ev.estimatedOutputTokens);
      const pct =
        ev.originalChars > 0
          ? Math.max(0, Math.round(((ev.originalChars - ev.outputChars) / ev.originalChars) * 100))
          : 0;
      const usd = formatEstUsd(savedTok, defaultRate) ?? '—';
      const hasSnap = Boolean(ev.snapshotId && (live || embeddedTraces[ev.snapshotId]));
      const snapAttr = ev.snapshotId ? ` data-snap="${esc(ev.snapshotId)}"` : '';
      const rowCls = hasSnap ? 'inspectable' : '';
      const pctCls = pct >= 70 ? 'pct-high' : pct >= 35 ? 'pct-mid' : 'pct-low';
      return `<tr class="${rowCls}"${snapAttr}>
        <td class="mono muted">${esc(formatTimeShort(ev.timestamp))}</td>
        <td><code class="tool-pill">${esc(ev.tool)}</code></td>
        <td class="muted">${esc(ev.category)}</td>
        <td class="num mono">${esc(formatCompactCount(ev.originalChars))} → ${esc(formatCompactCount(ev.outputChars))}</td>
        <td class="meter-cell"><span class="mini-bar"><span class="mini-fill" style="width:${pct}%"></span></span><span class="pct-pill ${pctCls}">${pct > 0 ? `−${pct}%` : '0%'}</span></td>
        <td class="num mono saved-tok">${savedTok > 0 ? `−${esc(formatExactNumber(savedTok))}` : '0'}</td>
        <td class="num mono muted est-usd-cell" data-tok="${savedTok}">${esc(usd)}</td>
        <td class="action-cell">${
          ev.snapshotId
            ? `<button type="button" class="inspect-btn" data-snap="${esc(ev.snapshotId)}"${hasSnap ? '' : ' disabled title="Trace not embedded in static export"'}>Inspect</button>`
            : '<span class="muted">—</span>'
        }</td>
      </tr>`;
    })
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

  const bootState = {
    live,
    defaultRate,
    stats,
    lifetime,
    events: recentEvents,
    milestones: MILESTONE_TOKENS,
    embeddedTraces,
  };

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>evkh v${esc(EVKH_VERSION)} Dashboard</title>
  <style>
    /* Semantic light/dark tokens */
    :root {
      color-scheme: light dark;
      --bg: #f6f4ee;
      --card: #fffdf8;
      --well: #f3efe6;
      --fg: #17161a;
      --muted: #585658;
      --border: #e4ddd1;
      --primary: #2d4fd8;
      --ok: #1d7049;
      --ok-bg: rgba(29, 112, 73, 0.10);
      --ok-bd: rgba(29, 112, 73, 0.35);
      --fail: #c2352a;
      --fail-bg: rgba(194, 53, 42, 0.10);
      --fail-bd: rgba(194, 53, 42, 0.35);
      --score: #d96b27;
      --struct: #5b72e8;
      --ctx: #0284c7;
      --cut: #94a3b8;
      --gold: #b45309;
      --gold-bg: rgba(245, 185, 66, 0.16);
      --gold-bd: rgba(245, 185, 66, 0.45);
      --modal-bg: #161514;
      --modal-panel: #1f1d1b;
      --modal-border: #332f2b;
      --modal-fg: #ebe6df;
      --modal-muted: #9a9188;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #09090b;
        --card: #111214;
        --well: #17181b;
        --fg: #ededee;
        --muted: #8c8c8e;
        --border: #1c1d20;
        --primary: #7f9cff;
        --ok: #4cc38a;
        --ok-bg: rgba(76, 195, 138, 0.12);
        --ok-bd: rgba(76, 195, 138, 0.38);
        --fail: #ff6b5e;
        --fail-bg: rgba(255, 107, 94, 0.10);
        --fail-bd: rgba(255, 107, 94, 0.40);
        --score: #e07b39;
        --struct: #7f9cff;
        --ctx: #38bdf8;
        --cut: #52525b;
        --gold: #f5b942;
        --gold-bg: rgba(245, 185, 66, 0.12);
        --gold-bd: rgba(245, 185, 66, 0.40);
      }
    }
    * { box-sizing: border-box; }
    body { margin: 0; font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--fg); padding: 24px; }
    main { max-width: 1120px; margin: 0 auto; display: grid; gap: 16px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 20px 22px; box-shadow: inset 0 0.5px 0 rgba(255,255,255,0.06); }
    .impact-hero { border-color: var(--gold-bd); background: linear-gradient(135deg, var(--gold-bg), var(--card) 52%, var(--ok-bg)); position: relative; overflow: hidden; }
    .hero-top { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .hero-controls { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .odometer-wrap { position: relative; display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; margin: 12px 0 6px; }
    .odometer { font-size: clamp(36px, 5.5vw, 54px); font-weight: 800; letter-spacing: -0.04em; line-height: 1.05; font-variant-numeric: tabular-nums; color: var(--ok); }
    .odometer-label { font: 600 13px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--fg); text-transform: uppercase; letter-spacing: 0.06em; }
    .delta-float { position: absolute; top: -8px; left: 0; font: 700 14px/1 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--gold); pointer-events: none; opacity: 0; transform: translateY(0); }
    @keyframes floatUp { 0% { opacity: 1; transform: translateY(0) scale(1); } 100% { opacity: 0; transform: translateY(-28px) scale(1.06); } }
    .delta-float.pop { animation: floatUp 1.5s cubic-bezier(0.22, 1, 0.36, 1) forwards; }
    .impact-sub { display: flex; flex-wrap: wrap; gap: 8px 18px; font: 12.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted); margin-bottom: 14px; }
    .impact-sub strong { color: var(--fg); }
    .tier-box { background: var(--well); border: 1px solid var(--border); border-radius: 10px; padding: 10px 14px; }
    .tier-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; font: 600 12px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; margin-bottom: 7px; flex-wrap: wrap; }
    .tier-name { color: var(--gold); }
    .tier-bar { height: 7px; width: 100%; border-radius: 999px; background: var(--border); overflow: hidden; }
    .tier-bar > span { display: block; height: 100%; border-radius: 999px; background: linear-gradient(90deg, var(--gold), var(--ok)); transition: width 600ms cubic-bezier(0.22, 1, 0.36, 1); }
    .copy-btn { background: var(--card); color: var(--fg); border: 1px solid var(--gold-bd); border-radius: 8px; padding: 6px 12px; font: 600 12px/1.2 ui-sans-serif, system-ui, sans-serif; cursor: pointer; transition: background 140ms ease, border-color 140ms ease; }
    .copy-btn:hover { background: var(--gold-bg); }
    .sim-controls { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; margin-top: 8px; padding: 10px 12px; border-radius: 10px; background: var(--well); border: 1px solid var(--border); }
    .sim-field { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); }
    .rate-select { background: var(--card); color: var(--fg); border: 1px solid var(--border); border-radius: 8px; padding: 5px 9px; font: 12px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; cursor: pointer; }
    .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 14px; }
    @media (max-width: 760px) { .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .kpi { background: var(--well); border: 1px solid var(--border); border-radius: 10px; padding: 13px 15px; position: relative; overflow: hidden; }
    .kpi.hero { border-color: var(--ok-bd); background: linear-gradient(135deg, var(--ok-bg), var(--well) 65%); }
    .kpi.gold { border-color: var(--gold-bd); background: linear-gradient(135deg, var(--gold-bg), var(--well) 68%); }
    .kpi .label { font: 10px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); }
    .kpi .val { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; margin-top: 4px; color: var(--fg); }
    .kpi .val.ok { color: var(--ok); }
    .kpi .val.gold-val { color: var(--gold); }
    .kpi .val.accent { color: var(--primary); }
    .kpi .sub { font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted); margin-top: 4px; }
    .kpi-bar { height: 5px; width: 100%; border-radius: 999px; background: var(--border); overflow: hidden; margin-top: 8px; }
    .kpi-bar > span { display: block; height: 100%; border-radius: 999px; background: linear-gradient(90deg, var(--ok), var(--primary)); transition: width 400ms cubic-bezier(0.22, 1, 0.36, 1); }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 13px; }
    th, td { text-align: left; padding: 9px 8px; border-bottom: 1px solid var(--border); vertical-align: middle; }
    th { font: 10px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); white-space: nowrap; }
    th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
    tr.inspectable { cursor: pointer; transition: background 140ms ease; }
    tr.inspectable:hover { background: var(--well); }
    @keyframes rowFlash { 0% { background: var(--ok-bg); } 100% { background: transparent; } }
    tr.row-new { animation: rowFlash 1.4s ease-out; }
    .tool-pill { background: var(--well); border: 1px solid var(--border); padding: 2px 6px; border-radius: 6px; font-size: 11.5px; }
    .meter-cell { white-space: nowrap; }
    .mini-bar { display: inline-block; width: 52px; height: 6px; border-radius: 999px; background: var(--border); overflow: hidden; vertical-align: middle; margin-right: 7px; }
    .mini-fill { display: block; height: 100%; border-radius: 999px; background: var(--ok); }
    .pct-pill { display: inline-block; padding: 1px 6px; border-radius: 999px; font: 600 10.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; }
    .pct-high { background: var(--ok-bg); color: var(--ok); }
    .pct-mid { background: rgba(224, 123, 57, 0.14); color: var(--score); }
    .pct-low { background: var(--well); color: var(--muted); }
    .saved-tok { color: var(--ok); font-weight: 600; }
    .action-cell { text-align: right; white-space: nowrap; }
    .inspect-btn { background: var(--well); color: var(--fg); border: 1px solid var(--border); border-radius: 7px; padding: 4px 9px; font: 600 11px/1.2 ui-sans-serif, system-ui, sans-serif; cursor: pointer; transition: border-color 120ms ease, background 120ms ease; }
    .inspect-btn:hover:not(:disabled) { border-color: var(--primary); color: var(--primary); }
    .inspect-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .badge { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; border-radius: 999px; font: 600 10.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.04em; border: 1px solid transparent; }
    .badge.ok { background: var(--ok-bg); color: var(--ok); border-color: var(--ok-bd); }
    .badge.gold { background: var(--gold-bg); color: var(--gold); border-color: var(--gold-bd); }
    .badge.fail { background: var(--fail-bg); color: var(--fail); border-color: var(--fail-bd); }
    .badge.muted-badge { background: var(--well); color: var(--muted); border-color: var(--border); }
    .dot-live { width: 6px; height: 6px; border-radius: 999px; background: var(--ok); box-shadow: 0 0 0 3px var(--ok-bg); animation: pulse 2s ease-in-out infinite; }
    @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
    .muted { color: var(--muted); font-size: 12px; }
    .brand { font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); }
    .brand a { color: var(--primary); text-decoration: none; }
    h1 { margin: 4px 0; font-size: 22px; letter-spacing: -0.025em; }
    h2 { margin: 0 0 8px; font-size: 15px; letter-spacing: -0.015em; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    h3 { margin: 14px 0 6px; font-size: 13px; }
    .empty { padding: 22px; text-align: center; color: var(--muted); font-size: 13px; }

    /* Milestone toast */
    .toast { position: fixed; bottom: 20px; right: 20px; background: #171614; color: #f6f1ea; border: 1px solid #f5b942; border-radius: 12px; padding: 12px 16px; font: 600 13px/1.4 ui-sans-serif, system-ui, sans-serif; box-shadow: 0 12px 32px rgba(0,0,0,0.35); transform: translateY(20px); opacity: 0; pointer-events: none; transition: transform 240ms cubic-bezier(0.22,1,0.36,1), opacity 240ms ease; z-index: 60; }
    .toast.show { transform: translateY(0); opacity: 1; }

    /* Spotlight-style Fold Inspector Modal */
    .modal-backdrop { position: fixed; inset: 0; background: rgba(9, 9, 11, 0.78); backdrop-filter: blur(6px); display: none; align-items: center; justify-content: center; padding: 18px; z-index: 50; }
    .modal-backdrop.open { display: flex; }
    .modal { width: min(1240px, 100%); height: min(88vh, 860px); background: var(--modal-bg); color: var(--modal-fg); border: 1px solid var(--modal-border); border-radius: 14px; display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 28px 80px rgba(0,0,0,0.6); }
    .modal-header { padding: 12px 18px; border-bottom: 1px solid var(--modal-border); display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .modal-title { font: 600 14px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .star { color: #f5b942; }
    .usd-pill { background: rgba(76, 195, 138, 0.14); color: #4cc38a; border: 1px solid rgba(76, 195, 138, 0.35); padding: 2px 8px; border-radius: 999px; font: 600 11px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; }
    .legend-bar { padding: 8px 18px; border-bottom: 1px solid var(--modal-border); display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; font: 11.5px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--modal-muted); background: var(--modal-panel); }
    .legend-items { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
    .sw { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 5px; }
    .sw-score { background: #e07b39; }
    .sw-struct { background: #7f9cff; }
    .sw-ctx { background: #38bdf8; }
    .sw-cut { background: #52525b; }
    .minimap-wrap { padding: 10px 18px; border-bottom: 1px solid var(--modal-border); background: #121110; }
    .minimap { position: relative; height: 34px; width: 100%; border-radius: 6px; overflow: hidden; background: #1b1917; border: 1px solid var(--modal-border); cursor: pointer; user-select: none; }
    .minimap canvas { display: block; width: 100%; height: 100%; }
    .minimap-viewport { position: absolute; top: 0; bottom: 0; left: 0; width: 20%; background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 255, 255, 0.45); border-radius: 4px; pointer-events: none; }
    .filter-bar { padding: 6px 18px; border-bottom: 1px solid var(--modal-border); display: flex; align-items: center; justify-content: space-between; gap: 10px; font: 11.5px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; }
    .filter-pills { display: flex; gap: 6px; }
    .fpill { background: transparent; color: var(--modal-muted); border: 1px solid var(--modal-border); border-radius: 999px; padding: 3px 10px; font: 11px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; cursor: pointer; }
    .fpill.active { background: #2c2824; color: #f6f1ea; border-color: #6b5f52; }
    .source-pane { flex: 1 1 auto; overflow: auto; font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; background: #161514; }
    .sline { display: flex; padding: 0 14px; white-space: pre; min-height: 18px; border-left: 3px solid transparent; }
    .sline .ln { width: 52px; flex: 0 0 52px; text-align: right; padding-right: 12px; color: #6e6760; user-select: none; }
    .sline .tx { flex: 1 1 auto; color: #ebe6df; }
    .sline.r-score { border-left-color: #e07b39; }
    .sline.r-struct { border-left-color: #7f9cff; background: rgba(127, 156, 255, 0.11); }
    .sline.r-ctx { border-left-color: #38bdf8; background: rgba(56, 189, 248, 0.08); }
    .sline.r-cut { opacity: 0.42; }
    .model-pane { flex: 0 0 175px; border-top: 1px solid var(--modal-border); background: #11100f; display: flex; flex-direction: column; overflow: hidden; }
    .model-head { padding: 6px 18px; font: 11px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--modal-muted); border-bottom: 1px solid #262320; display: flex; justify-content: space-between; }
    .model-body { padding: 10px 18px; overflow: auto; margin: 0; font: 11.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; color: #d6cfc7; white-space: pre-wrap; word-break: break-word; }
    .model-hdr { color: #f5b942; }
    .model-omit { color: #7f9cff; }
    .modal-footer { padding: 9px 18px; border-top: 1px solid var(--modal-border); display: flex; align-items: center; justify-content: space-between; gap: 12px; background: var(--modal-panel); font: 11px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--modal-muted); }
    .heat-strip { display: inline-block; width: 90px; height: 7px; border-radius: 999px; background: linear-gradient(90deg, rgba(224,123,57,0.08), rgba(224,123,57,0.45)); vertical-align: middle; margin-right: 8px; border: 1px solid #3a3128; }
    .close-btn { background: #ebe6df; color: #161514; border: 0; border-radius: 7px; padding: 5px 14px; font: 600 12px/1.2 ui-sans-serif, system-ui, sans-serif; cursor: pointer; }
    .close-btn:hover { background: #ffffff; }
  </style>
</head>
<body>
  <main>
    <section class="card impact-hero">
      <div class="hero-top">
        <div>
          <div class="brand">evkh · local context folding</div>
          <h1>evkh Dashboard <span class="muted">v${esc(EVKH_VERSION)}</span></h1>
        </div>
        <div class="hero-controls">
          <span class="badge ${live ? 'ok' : 'muted-badge'}" id="live-badge">${
            live ? '<span class="dot-live"></span> Live SSE' : 'Static snapshot'
          }</span>
          <button type="button" class="copy-btn" id="copy-card-btn">★ Copy Savings Card</button>
        </div>
      </div>

      <div class="odometer-wrap">
        <span class="odometer" id="hero-odometer">${esc(formatExactNumber(lifetime.netSavedTokens))}</span>
        <span class="odometer-label">est. tokens saved all-time</span>
        <span class="delta-float" id="delta-float"></span>
      </div>

      <div class="impact-sub">
        <span><strong id="hero-repos">${lifetime.workspacesCount}</strong> repo${lifetime.workspacesCount === 1 ? '' : 's'} · <strong id="hero-folds">${formatExactNumber(lifetime.totalFolds)}</strong> folds</span>
        <span><strong id="hero-lines">${formatExactNumber(lifetime.totalLinesCut)}</strong> lines cut</span>
        <span><strong id="hero-pages">${esc(formatPagesSkipped(lifetime.netSavedTokens))}</strong> of noise skipped</span>
        <span><strong id="hero-ctx">${esc(formatContextWindowsSaved(lifetime.netSavedTokens))}</strong> 200K context windows reclaimed</span>
      </div>

      <div class="tier-box">
        <div class="tier-head">
          <span>Rank: <span class="tier-name" id="tier-name">★ ${esc(lifetime.tier.name)}</span></span>
          <span class="muted" id="tier-next">${
            lifetime.tier.nextName && lifetime.tier.nextTokens
              ? `${lifetime.tier.progressPct}% → ${esc(lifetime.tier.nextName)} (${esc(formatExactNumber(lifetime.tier.nextTokens))} tokens)`
              : 'Max tier reached!'
          }</span>
        </div>
        <div class="tier-bar"><span id="tier-fill" style="width:${lifetime.tier.progressPct}%"></span></div>
      </div>
    </section>

    <section class="card">
      <h2>Multi-Turn &amp; Annual Impact Simulator <span class="badge gold">Modeled from real folds</span></h2>
      <div class="sim-controls">
        <label class="sim-field" for="rate-select">Model rate
          <select id="rate-select" class="rate-select" aria-label="Estimated token rate">
            <option value="3"${defaultRate === 3 ? ' selected' : ''}>$3/M · Sonnet</option>
            <option value="15"${defaultRate === 15 ? ' selected' : ''}>$15/M · Opus</option>
            <option value="2.5"${defaultRate === 2.5 ? ' selected' : ''}>$2.50/M · GPT</option>
            <option value="1.25"${defaultRate === 1.25 ? ' selected' : ''}>$1.25/M · Gemini</option>
            <option value="0"${defaultRate === 0 ? ' selected' : ''}>Hide $</option>
          </select>
        </label>
        <label class="sim-field" for="turns-select">Avg session length
          <select id="turns-select" class="rate-select" aria-label="Average turns per session">
            <option value="1">1× single-pass</option>
            <option value="10">10 turns</option>
            <option value="20" selected>20 turns</option>
            <option value="40">40 turns</option>
          </select>
        </label>
        <label class="sim-field" for="cache-select">Prompt cache hit
          <select id="cache-select" class="rate-select" aria-label="Prompt cache hit rate">
            <option value="0">0% uncached</option>
            <option value="0.5" selected>50% mixed</option>
            <option value="0.9">90% cached</option>
          </select>
        </label>
      </div>
      <div class="grid">
        <div class="kpi gold">
          <div class="label">Input Token-Reads Avoided</div>
          <div class="val gold-val" id="sim-reads">${esc(formatExactNumber(initImpact.tokenReadsAvoided))}</div>
          <div class="sub" id="sim-reads-sub">across 20-turn sessions (re-read multiplier)</div>
        </div>
        <div class="kpi hero">
          <div class="label">Modeled Multi-Turn Value</div>
          <div class="val ok" id="sim-usd">${defaultRate > 0 ? esc(formatUsdNum(initImpact.compoundedUsd)) : 'Hidden'}</div>
          <div class="sub" id="sim-usd-sub">${initImpact.effectiveMultiplier}× effective rate · 50% cache</div>
        </div>
        <div class="kpi">
          <div class="label">Annualized Pace (250d/yr)</div>
          <div class="val accent" id="sim-annual">${esc(formatCompactCount(lifetime.projectedAnnualTokens))} tok</div>
          <div class="sub" id="sim-annual-sub">${defaultRate > 0 ? `${esc(formatUsdNum(initAnnual.compoundedUsd))} est./yr @ 20t` : `${esc(formatExactNumber(lifetime.avgDailyTokens))} tok/day observed`}</div>
        </div>
      </div>
      <p class="muted" style="margin:10px 0 0">Modeled from your real recorded folds across local sessions; local estimates, not provider-billed spend.</p>
    </section>

    <section class="card">
      <h2>Current Session <span class="muted">${esc(stats.note)}</span></h2>
      <div class="grid">
        <div class="kpi hero">
          <div class="label">Est. Net Tokens Saved</div>
          <div class="val ok" id="kpi-net-tok">${esc(formatExactNumber(netTok))}</div>
          <div class="kpi-bar"><span id="kpi-net-bar" style="width:${initPct}%"></span></div>
          <div class="sub" id="kpi-net-sub">${stats.actual.netReductionPct}% net reduction (${stats.actual.reductionPct}% gross)</div>
        </div>
        <div class="kpi hero">
          <div class="label">Single-Pass Est. Value</div>
          <div class="val ok" id="kpi-usd">${esc(initUsd)}</div>
          <div class="sub" id="kpi-usd-sub">est. @ $${esc(formatRateLabel(defaultRate))}/Mtok (not billed)</div>
        </div>
        <div class="kpi">
          <div class="label">Context Reclaimed</div>
          <div class="val accent" id="kpi-ctx">${esc(initCtx)}</div>
          <div class="sub">of a 200K context window</div>
        </div>
        <div class="kpi">
          <div class="label">Total Calls</div>
          <div class="val" id="kpi-calls">${stats.totalCalls}</div>
          <div class="sub" id="kpi-hyp">Holdout: ${stats.hypothetical.estimatedSavedTokens} est. tok</div>
        </div>
        <div class="kpi">
          <div class="label">Recovery Requests</div>
          <div class="val" id="kpi-rec">${stats.recovery.requests}</div>
          <div class="sub" id="kpi-rec-sub">${stats.recovery.staleHits} stale · ${(stats.recovery.recoveryRate * 100).toFixed(1)}% rate</div>
        </div>
        <div class="kpi">
          <div class="label">Latency p95</div>
          <div class="val" id="kpi-p95">${stats.performance.p95Ms} ms</div>
          <div class="sub" id="kpi-p50">p50 ${stats.performance.p50Ms} ms · peak ${(stats.performance.peakRssBytes / (1024 * 1024)).toFixed(1)} MiB</div>
        </div>
      </div>
    </section>

    <section class="card">
      <h2>Recent Folds <span class="muted">Per-Call Savings · click a row to open Spotlight Inspector</span></h2>
      <div class="table-wrap">
        <table id="recent-table">
          <thead>
            <tr>
              <th>Time (UTC)</th>
              <th>Tool</th>
              <th>Category</th>
              <th class="num">Orig → Out</th>
              <th>Reduction</th>
              <th class="num">Est. Saved</th>
              <th class="num">Est. $</th>
              <th class="num">Inspector</th>
            </tr>
          </thead>
          <tbody id="recent-tbody">
            ${recentRowsHtml || '<tr><td colspan="8" class="empty">No folds recorded yet. Run a tool call through evkh to watch live savings roll in.</td></tr>'}
          </tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <h2>Separated Accounting by Category</h2>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Category</th><th class="num">Calls</th><th class="num">Orig Chars</th><th class="num">Out Chars</th><th class="num">Saved Chars</th><th class="num">Est. Saved Tokens</th></tr></thead>
          <tbody id="cat-tbody">${catRows}</tbody>
        </table>
      </div>
    </section>
    ${benchSection}
  </main>

  <div id="milestone-toast" class="toast" role="status" aria-live="polite"></div>

  <div id="inspector-backdrop" class="modal-backdrop" role="dialog" aria-modal="true" aria-label="Spotlight Fold Inspector">
    <div class="modal">
      <div class="modal-header">
        <div class="modal-title" id="modal-title"><span class="star">★</span> evkh · inspector</div>
        <span class="usd-pill" id="modal-usd"></span>
      </div>
      <div class="legend-bar">
        <div class="legend-items">
          <span><span class="sw sw-score"></span>kept by score <strong id="cnt-score">0</strong></span>
          <span><span class="sw sw-struct"></span>kept as structure <strong id="cnt-struct">0</strong></span>
          <span><span class="sw sw-ctx"></span>kept as context <strong id="cnt-ctx">0</strong></span>
          <span><span class="sw sw-cut"></span>cut <strong id="cnt-cut">0</strong></span>
        </div>
        <div id="budget-meta">budget —</div>
      </div>
      <div class="minimap-wrap">
        <div class="minimap" id="minimap" title="Click or drag to jump">
          <canvas id="minimap-canvas"></canvas>
          <div class="minimap-viewport" id="minimap-viewport"></div>
        </div>
      </div>
      <div class="filter-bar">
        <div class="filter-pills">
          <button type="button" class="fpill active" data-filter="all">All</button>
          <button type="button" class="fpill" data-filter="kept">Kept</button>
          <button type="button" class="fpill" data-filter="cut">Cut</button>
        </div>
        <span id="modal-source-note" style="color:var(--modal-muted)"></span>
      </div>
      <div class="source-pane" id="source-pane"></div>
      <div class="model-pane">
        <div class="model-head"><span>What the model saw</span><span id="model-lines"></span></div>
        <pre class="model-body" id="model-body"></pre>
      </div>
      <div class="modal-footer">
        <div><span class="heat-strip"></span>row tint: score heat · hover any line for reason &amp; score</div>
        <button type="button" class="close-btn" id="modal-close">Close</button>
      </div>
    </div>
  </div>

  <script>
  (function () {
    const state = ${safeJsonForScript(bootState)};
    let currentRate = state.defaultRate;
    let currentTurns = 20;
    let currentCache = 0.5;
    let activeTrace = null;
    let activeFilter = 'all';
    let lastNetTok = Math.max(0, state.stats.actual.estimatedNetSavedTokens);
    let shownOdometer = 0;

    function fmtExact(n) {
      const safe = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
      return safe.toLocaleString('en-US');
    }

    function fmtCompact(n) {
      const safe = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
      if (safe < 1000) return String(safe);
      if (safe < 1000000) {
        const v = safe / 1000;
        return v >= 100 ? Math.round(v) + 'K' : v.toFixed(1).replace(/\\.0$/, '') + 'K';
      }
      const v = safe / 1000000;
      return v >= 100 ? Math.round(v) + 'M' : v.toFixed(1).replace(/\\.0$/, '') + 'M';
    }

    function fmtUsd(tokens, rate) {
      if (!rate || rate <= 0) return '—';
      const usd = (Math.max(0, tokens) / 1000000) * rate;
      if (usd < 0.0005) return '—';
      return usd < 0.01 ? '~$' + usd.toFixed(3) : '~$' + usd.toFixed(2);
    }

    function fmtUsdVal(usd) {
      if (!Number.isFinite(usd) || usd < 0.0005) return '$0.00';
      return usd < 0.01 ? '~$' + usd.toFixed(3) : '~$' + usd.toFixed(2);
    }

    function fmtCtx(tokens) {
      const r = Math.max(0, tokens) / 200000;
      if (r === 0) return '0×';
      if (r < 0.01) return '<0.01×';
      return r < 10 ? r.toFixed(2).replace(/\\.?0+$/, '') + '×' : r.toFixed(1).replace(/\\.0$/, '') + '×';
    }

    function fmtPages(tokens) {
      const p = Math.round(Math.max(0, tokens) / 350);
      return '~' + fmtExact(p) + ' page' + (p === 1 ? '' : 's');
    }

    function fmtTime(ts) {
      try { return new Date(ts).toISOString().slice(11, 19); } catch { return '—'; }
    }

    function rateLabel(r) {
      return String(r);
    }

    function animateOdometer(target, delta) {
      const el = document.getElementById('hero-odometer');
      if (!el) return;
      const from = shownOdometer;
      const to = Math.max(0, Math.round(target));
      shownOdometer = to;
      if (delta && delta > 0) {
        const fl = document.getElementById('delta-float');
        if (fl) {
          fl.textContent = '+' + fmtExact(delta) + ' est. tok!';
          fl.classList.remove('pop');
          void fl.offsetWidth;
          fl.classList.add('pop');
        }
      }
      if (from === to || typeof requestAnimationFrame === 'undefined') {
        el.textContent = fmtExact(to);
        return;
      }
      const start = performance.now();
      const dur = Math.min(700, Math.max(260, Math.abs(to - from) < 5000 ? 350 : 650));
      function tick(now) {
        const t = Math.min(1, (now - start) / dur);
        const eased = 1 - Math.pow(1 - t, 3);
        el.textContent = fmtExact(from + (to - from) * eased);
        if (t < 1) requestAnimationFrame(tick);
        else el.textContent = fmtExact(to);
      }
      requestAnimationFrame(tick);
    }

    function calcImpact(tokens) {
      const mult = 1 + (currentTurns - 1) * ((1 - currentCache) * 1.0 + currentCache * 0.1);
      const reads = Math.round(Math.max(0, tokens) * currentTurns);
      const usd = (Math.max(0, tokens) / 1000000) * currentRate * mult;
      return { mult: Number(mult.toFixed(2)), reads, usd };
    }

    function refreshSimulator() {
      const lt = state.lifetime;
      const baseTok = Math.max(lt ? lt.netSavedTokens : 0, Math.max(0, state.stats.actual.estimatedNetSavedTokens));
      const imp = calcImpact(baseTok);
      const annTok = lt ? lt.projectedAnnualTokens : baseTok * 250;
      const annImp = calcImpact(annTok);
      document.getElementById('sim-reads').textContent = fmtExact(imp.reads);
      document.getElementById('sim-reads-sub').textContent = 'across ' + currentTurns + '-turn sessions (re-read multiplier)';
      document.getElementById('sim-usd').textContent = currentRate <= 0 ? 'Hidden' : fmtUsdVal(imp.usd);
      document.getElementById('sim-usd-sub').textContent = imp.mult + '× effective rate · ' + Math.round(currentCache * 100) + '% cache';
      document.getElementById('sim-annual').textContent = fmtCompact(annTok) + ' tok';
      document.getElementById('sim-annual-sub').textContent =
        currentRate <= 0
          ? fmtExact(lt ? lt.avgDailyTokens : baseTok) + ' tok/day observed'
          : fmtUsdVal(annImp.usd) + ' est./yr @ ' + currentTurns + 't';
      refreshUsdCells();
    }

    function refreshUsdCells() {
      const net = Math.max(0, state.stats.actual.estimatedNetSavedTokens);
      const usdEl = document.getElementById('kpi-usd');
      const usdSub = document.getElementById('kpi-usd-sub');
      if (currentRate <= 0) {
        usdEl.textContent = 'Hidden';
        usdSub.textContent = 'Select a model rate to estimate value';
      } else {
        const u = fmtUsd(net, currentRate);
        usdEl.textContent = u === '—' ? '$0.00' : u;
        usdSub.textContent = 'est. @ $' + rateLabel(currentRate) + '/Mtok (not billed)';
      }
      document.querySelectorAll('.est-usd-cell').forEach(td => {
        const tok = Number(td.getAttribute('data-tok') || '0');
        td.textContent = fmtUsd(tok, currentRate);
      });
      if (activeTrace) {
        const savedTok = Math.max(0, activeTrace.trace.estimatedOriginalTokens - activeTrace.trace.estimatedOutputTokens);
        const pill = document.getElementById('modal-usd');
        const u = fmtUsd(savedTok, currentRate);
        pill.textContent = u === '—' ? '' : u + ' est. @ $' + rateLabel(currentRate) + '/M';
        pill.style.display = u === '—' ? 'none' : 'inline-block';
      }
    }

    const rateSelect = document.getElementById('rate-select');
    if (rateSelect) rateSelect.addEventListener('change', () => { currentRate = Number(rateSelect.value); refreshSimulator(); });
    const turnsSelect = document.getElementById('turns-select');
    if (turnsSelect) turnsSelect.addEventListener('change', () => { currentTurns = Number(turnsSelect.value); refreshSimulator(); });
    const cacheSelect = document.getElementById('cache-select');
    if (cacheSelect) cacheSelect.addEventListener('change', () => { currentCache = Number(cacheSelect.value); refreshSimulator(); });

    const copyBtn = document.getElementById('copy-card-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const lt = state.lifetime;
        const baseTok = Math.max(lt.netSavedTokens || 0, Math.max(0, state.stats.actual.estimatedNetSavedTokens));
        const imp = calcImpact(baseTok);
        const md = [
          '### ★ evkh Context Savings Card (All-Time)',
          '- **Rank:** ' + lt.tier.name + (lt.tier.nextName ? ' (' + lt.tier.progressPct + '% → ' + lt.tier.nextName + ')' : ''),
          '- **Net tokens saved:** **~' + fmtExact(baseTok) + ' est. toks** (' + lt.netReductionPct + '% net)',
          '- **Token-reads avoided (' + currentTurns + 't):** **~' + fmtExact(imp.reads) + ' input reads** (' + fmtPages(baseTok) + ' skipped)',
          '- **Context reclaimed:** ' + fmtCtx(baseTok) + ' of a 200K context window',
          currentRate > 0 ? '- **Modeled multi-turn value (' + currentTurns + 't):** ' + fmtUsdVal(imp.usd) + ' est. @ $' + rateLabel(currentRate) + '/Mtok' : '',
          '- _Local script-aware estimate (not provider-billed usage)._',
        ].filter(Boolean).join('\\n');
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(md);
          }
          const prev = copyBtn.textContent;
          copyBtn.textContent = '✓ Copied!';
          setTimeout(() => { copyBtn.textContent = prev; }, 1800);
        } catch {
          showToast('Copy failed — clipboard unavailable');
        }
      });
    }

    function showToast(msg) {
      const el = document.getElementById('milestone-toast');
      el.textContent = msg;
      el.classList.add('show');
      setTimeout(() => el.classList.remove('show'), 4500);
    }

    function updateLifetime(lt, delta) {
      if (!lt) return;
      state.lifetime = lt;
      animateOdometer(lt.netSavedTokens, delta);
      document.getElementById('hero-repos').textContent = String(lt.workspacesCount);
      document.getElementById('hero-folds').textContent = fmtExact(lt.totalFolds);
      document.getElementById('hero-lines').textContent = fmtExact(lt.totalLinesCut);
      document.getElementById('hero-pages').textContent = fmtPages(lt.netSavedTokens);
      document.getElementById('hero-ctx').textContent = fmtCtx(lt.netSavedTokens);
      document.getElementById('tier-name').textContent = '★ ' + lt.tier.name;
      document.getElementById('tier-fill').style.width = lt.tier.progressPct + '%';
      document.getElementById('tier-next').textContent =
        lt.tier.nextName && lt.tier.nextTokens
          ? lt.tier.progressPct + '% → ' + lt.tier.nextName + ' (' + fmtExact(lt.tier.nextTokens) + ' tokens)'
          : 'Max tier reached!';
      refreshSimulator();
    }

    function updateSummary(stats, deltaTok) {
      state.stats = stats;
      const net = Math.max(0, stats.actual.estimatedNetSavedTokens);
      const pct = Math.max(0, Math.min(100, stats.actual.netReductionPct));
      document.getElementById('kpi-net-tok').textContent = fmtExact(net);
      document.getElementById('kpi-net-bar').style.width = pct + '%';
      document.getElementById('kpi-net-sub').textContent = stats.actual.netReductionPct + '% net reduction (' + stats.actual.reductionPct + '% gross)';
      document.getElementById('kpi-ctx').textContent = fmtCtx(net);
      document.getElementById('kpi-calls').textContent = String(stats.totalCalls);
      document.getElementById('kpi-hyp').textContent = 'Holdout: ' + stats.hypothetical.estimatedSavedTokens + ' est. tok';
      document.getElementById('kpi-rec').textContent = String(stats.recovery.requests);
      document.getElementById('kpi-rec-sub').textContent = stats.recovery.staleHits + ' stale · ' + (stats.recovery.recoveryRate * 100).toFixed(1) + '% rate';
      document.getElementById('kpi-p95').textContent = stats.performance.p95Ms + ' ms';
      document.getElementById('kpi-p50').textContent = 'p50 ' + stats.performance.p50Ms + ' ms · peak ' + (stats.performance.peakRssBytes / (1024 * 1024)).toFixed(1) + ' MiB';
      refreshSimulator();

      const catBody = document.getElementById('cat-tbody');
      catBody.innerHTML = '';
      Object.entries(stats.byCategory).forEach(([cat, b]) => {
        const tr = document.createElement('tr');
        const c1 = document.createElement('td');
        const code = document.createElement('code');
        code.textContent = cat;
        c1.appendChild(code);
        tr.appendChild(c1);
        [b.count, b.originalChars, b.outputChars, b.savedChars, b.estimatedSavedTokens].forEach(val => {
          const td = document.createElement('td');
          td.className = 'num';
          td.textContent = String(val);
          tr.appendChild(td);
        });
        catBody.appendChild(tr);
      });

      let crossed = null;
      for (const m of state.milestones) {
        if (lastNetTok < m && net >= m) crossed = m;
      }
      if (crossed !== null) {
        const u = fmtUsd(net, currentRate);
        showToast('★ Milestone: ' + fmtExact(crossed) + ' est. tokens saved' + (u !== '—' ? ' (' + u + ' est.)' : '') + ' · ' + fmtCtx(net) + ' ctx reclaimed!');
      }
      lastNetTok = net;
      if (deltaTok && !state.lifetime) animateOdometer(net, deltaTok);
    }

    function buildRow(ev, flash) {
      const savedTok = Math.max(0, ev.estimatedOriginalTokens - ev.estimatedOutputTokens);
      const pct = ev.originalChars > 0 ? Math.max(0, Math.round(((ev.originalChars - ev.outputChars) / ev.originalChars) * 100)) : 0;
      const hasSnap = Boolean(ev.snapshotId && (state.live || state.embeddedTraces[ev.snapshotId]));
      const tr = document.createElement('tr');
      if (hasSnap) {
        tr.className = 'inspectable' + (flash ? ' row-new' : '');
        tr.setAttribute('data-snap', ev.snapshotId);
      } else if (flash) {
        tr.className = 'row-new';
      }

      const tdTime = document.createElement('td'); tdTime.className = 'mono muted'; tdTime.textContent = fmtTime(ev.timestamp);
      const tdTool = document.createElement('td'); const tp = document.createElement('code'); tp.className = 'tool-pill'; tp.textContent = ev.tool; tdTool.appendChild(tp);
      const tdCat = document.createElement('td'); tdCat.className = 'muted'; tdCat.textContent = ev.category;
      const tdChars = document.createElement('td'); tdChars.className = 'num mono'; tdChars.textContent = fmtCompact(ev.originalChars) + ' → ' + fmtCompact(ev.outputChars);
      const tdMeter = document.createElement('td'); tdMeter.className = 'meter-cell';
      const bar = document.createElement('span'); bar.className = 'mini-bar';
      const fill = document.createElement('span'); fill.className = 'mini-fill'; fill.style.width = pct + '%'; bar.appendChild(fill);
      const pill = document.createElement('span'); pill.className = 'pct-pill ' + (pct >= 70 ? 'pct-high' : pct >= 35 ? 'pct-mid' : 'pct-low'); pill.textContent = pct > 0 ? '−' + pct + '%' : '0%';
      tdMeter.appendChild(bar); tdMeter.appendChild(pill);
      const tdTok = document.createElement('td'); tdTok.className = 'num mono saved-tok'; tdTok.textContent = savedTok > 0 ? '−' + fmtExact(savedTok) : '0';
      const tdUsd = document.createElement('td'); tdUsd.className = 'num mono muted est-usd-cell'; tdUsd.setAttribute('data-tok', String(savedTok)); tdUsd.textContent = fmtUsd(savedTok, currentRate);
      const tdAct = document.createElement('td'); tdAct.className = 'action-cell';
      if (ev.snapshotId) {
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'inspect-btn'; btn.setAttribute('data-snap', ev.snapshotId); btn.textContent = 'Inspect';
        if (!hasSnap) btn.disabled = true;
        tdAct.appendChild(btn);
      } else {
        const sp = document.createElement('span'); sp.className = 'muted'; sp.textContent = '—'; tdAct.appendChild(sp);
      }
      tr.append(tdTime, tdTool, tdCat, tdChars, tdMeter, tdTok, tdUsd, tdAct);
      return tr;
    }

    // Inspector modal logic
    const backdrop = document.getElementById('inspector-backdrop');
    const sourcePane = document.getElementById('source-pane');
    const minimap = document.getElementById('minimap');
    const minimapCanvas = document.getElementById('minimap-canvas');
    const minimapViewport = document.getElementById('minimap-viewport');

    function syncMinimapViewport() {
      const sh = sourcePane.scrollHeight;
      const ch = sourcePane.clientHeight;
      if (!sh || sh <= ch) {
        minimapViewport.style.left = '0%';
        minimapViewport.style.width = '100%';
        return;
      }
      const frac = ch / sh;
      const start = sourcePane.scrollTop / sh;
      minimapViewport.style.left = (start * 100).toFixed(2) + '%';
      minimapViewport.style.width = Math.max(3, frac * 100).toFixed(2) + '%';
    }

    function drawMinimap(trace) {
      const rect = minimap.getBoundingClientRect();
      const w = Math.max(120, Math.floor(rect.width || 600));
      const h = Math.max(24, Math.floor(rect.height || 34));
      minimapCanvas.width = w;
      minimapCanvas.height = h;
      const ctx = minimapCanvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      const reasons = trace.reasons || '';
      const n = reasons.length || 1;
      const scores = trace.scores;
      for (let x = 0; x < w; x++) {
        const idx = Math.min(n - 1, Math.floor((x / w) * n));
        const r = reasons[idx];
        if (r === '0') {
          ctx.fillStyle = '#2a2623';
          ctx.fillRect(x, h * 0.45, 1, h * 0.1);
        } else if (r === '2') {
          ctx.fillStyle = '#7f9cff';
          ctx.fillRect(x, 2, 1, h - 4);
        } else if (r === '3') {
          ctx.fillStyle = '#38bdf8';
          ctx.fillRect(x, h * 0.25, 1, h * 0.5);
        } else {
          const s = scores ? (scores[idx] || 0) / 100 : 0.7;
          ctx.fillStyle = 'rgba(224,123,57,' + (0.4 + 0.6 * s).toFixed(2) + ')';
          const barH = Math.max(6, Math.round(h * (0.35 + 0.65 * s)));
          ctx.fillRect(x, h - barH, 1, barH);
        }
      }
      syncMinimapViewport();
    }

    function renderSourceLines(payload) {
      const { lines, trace } = payload;
      const reasons = trace.reasons || '';
      const scores = trace.scores;
      const frag = document.createDocumentFragment();
      for (let i = 0; i < lines.length; i++) {
        const r = reasons[i] || '1';
        const isCut = r === '0';
        if (activeFilter === 'kept' && isCut) continue;
        if (activeFilter === 'cut' && !isCut) continue;
        const div = document.createElement('div');
        div.className = 'sline ' + (r === '1' ? 'r-score' : r === '2' ? 'r-struct' : r === '3' ? 'r-ctx' : 'r-cut');
        const scoreVal = scores ? scores[i] : null;
        if (r === '1') {
          const norm = scoreVal !== null ? scoreVal / 100 : 0.7;
          div.style.background = 'rgba(224,123,57,' + (0.06 + 0.24 * norm).toFixed(3) + ')';
        }
        const reasonName = r === '1' ? 'kept by score' : r === '2' ? 'kept as structure' : r === '3' ? 'kept as context' : 'cut';
        div.title = 'L' + (i + 1) + ' · ' + reasonName + (scoreVal !== null ? ' · score ' + (scoreVal / 100).toFixed(2) : '');
        const ln = document.createElement('span'); ln.className = 'ln'; ln.textContent = String(i + 1);
        const tx = document.createElement('span'); tx.className = 'tx'; tx.textContent = lines[i];
        div.append(ln, tx);
        frag.appendChild(div);
      }
      sourcePane.innerHTML = '';
      sourcePane.appendChild(frag);
      sourcePane.scrollTop = 0;
      syncMinimapViewport();
    }

    function renderModelOutput(text) {
      const body = document.getElementById('model-body');
      body.innerHTML = '';
      const lines = (text || '').split('\\n');
      document.getElementById('model-lines').textContent = lines.length + ' lines';
      const frag = document.createDocumentFragment();
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const span = document.createElement('span');
        if (/^\\[evkh:/.test(line)) span.className = 'model-hdr';
        else if (/^\\[omitted output lines /.test(line)) span.className = 'model-omit';
        span.textContent = line + (i < lines.length - 1 ? '\\n' : '');
        frag.appendChild(span);
      }
      body.appendChild(frag);
    }

    async function openInspector(snapId) {
      let payload = state.embeddedTraces[snapId];
      if (!payload && state.live) {
        try {
          const res = await fetch('/api/snapshot/' + encodeURIComponent(snapId));
          if (!res.ok) { showToast('Snapshot unavailable (' + res.status + ')'); return; }
          payload = await res.json();
        } catch (err) {
          showToast('Failed to load snapshot');
          return;
        }
      }
      if (!payload) { showToast('Trace not embedded for this snapshot'); return; }
      activeTrace = payload;
      activeFilter = 'all';
      document.querySelectorAll('.fpill').forEach(b => b.classList.toggle('active', b.getAttribute('data-filter') === 'all'));

      const tr = payload.trace;
      const savedTok = Math.max(0, tr.estimatedOriginalTokens - tr.estimatedOutputTokens);
      const pct = tr.originalChars > 0 ? Math.max(0, Math.round(((tr.originalChars - tr.outputChars) / tr.originalChars) * 100)) : 0;
      document.getElementById('modal-title').innerHTML = '';
      const star = document.createElement('span'); star.className = 'star'; star.textContent = '★';
      const ttl = document.createElement('span');
      ttl.textContent = ' evkh · ' + tr.tool + ' · ' + fmtCompact(tr.originalChars) + ' → ' + fmtCompact(tr.outputChars) + ' chars · saved ~' + fmtExact(savedTok) + ' est. toks (−' + pct + '%)';
      document.getElementById('modal-title').append(star, ttl);
      document.getElementById('cnt-score').textContent = String(tr.counts.score);
      document.getElementById('cnt-struct').textContent = String(tr.counts.structure);
      document.getElementById('cnt-ctx').textContent = String(tr.counts.context);
      document.getElementById('cnt-cut').textContent = String(tr.counts.cut);
      document.getElementById('budget-meta').textContent =
        'budget ' + tr.budgetUsedChars.toLocaleString() + ' of ' + tr.budgetTargetChars.toLocaleString() + ' chars · cutoff ' + Number(tr.cutoff || 0).toFixed(2);
      document.getElementById('modal-source-note').textContent =
        (tr.sourcePath ? tr.sourcePath + ' · ' : '') + (payload.truncatedLines ? 'showing first ' + payload.lines.length + ' lines (+' + payload.truncatedLines + ' more)' : payload.lines.length + ' lines');

      backdrop.classList.add('open');
      refreshUsdCells();
      renderSourceLines(payload);
      renderModelOutput(tr.foldedOutput);
      requestAnimationFrame(() => drawMinimap(tr));
    }

    function closeInspector() {
      backdrop.classList.remove('open');
      activeTrace = null;
    }

    document.getElementById('recent-tbody').addEventListener('click', (e) => {
      const target = e.target;
      const btn = target.closest('.inspect-btn');
      if (btn && !btn.disabled) {
        openInspector(btn.getAttribute('data-snap'));
        return;
      }
      const row = target.closest('tr.inspectable');
      if (row) openInspector(row.getAttribute('data-snap'));
    });

    document.getElementById('modal-close').addEventListener('click', closeInspector);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeInspector(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeInspector(); });

    document.querySelectorAll('.fpill').forEach(btn => {
      btn.addEventListener('click', () => {
        activeFilter = btn.getAttribute('data-filter') || 'all';
        document.querySelectorAll('.fpill').forEach(b => b.classList.toggle('active', b === btn));
        if (activeTrace) renderSourceLines(activeTrace);
      });
    });

    sourcePane.addEventListener('scroll', syncMinimapViewport);
    let dragging = false;
    function jumpMinimap(clientX) {
      const rect = minimap.getBoundingClientRect();
      if (!rect.width) return;
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      sourcePane.scrollTop = Math.max(0, frac * sourcePane.scrollHeight - sourcePane.clientHeight / 2);
    }
    minimap.addEventListener('mousedown', (e) => { dragging = true; jumpMinimap(e.clientX); });
    window.addEventListener('mousemove', (e) => { if (dragging) jumpMinimap(e.clientX); });
    window.addEventListener('mouseup', () => { dragging = false; });
    window.addEventListener('resize', () => { if (activeTrace) drawMinimap(activeTrace.trace); });

    // Initial odometer roll-up
    animateOdometer(state.lifetime.netSavedTokens, 0);

    if (state.live && typeof EventSource !== 'undefined') {
      const es = new EventSource('/events');
      es.addEventListener('fold', (msg) => {
        try {
          const data = JSON.parse(msg.data);
          const deltaTok = data.event ? Math.max(0, (data.event.estimatedOriginalTokens || 0) - (data.event.estimatedOutputTokens || 0)) : 0;
          if (data.summary) updateSummary(data.summary, deltaTok);
          if (data.lifetime) updateLifetime(data.lifetime, deltaTok);
          if (data.event) {
            const tbody = document.getElementById('recent-tbody');
            const empty = tbody.querySelector('.empty');
            if (empty) empty.closest('tr').remove();
            tbody.insertBefore(buildRow(data.event, true), tbody.firstChild);
            while (tbody.children.length > 50) tbody.removeChild(tbody.lastChild);
          }
        } catch {}
      });
      es.addEventListener('recovery', (msg) => {
        try {
          const data = JSON.parse(msg.data);
          if (data.summary) updateSummary(data.summary, 0);
          if (data.lifetime) updateLifetime(data.lifetime, 0);
        } catch {}
      });
      es.onerror = () => {
        const badge = document.getElementById('live-badge');
        badge.className = 'badge muted-badge';
        badge.textContent = 'Reconnecting…';
      };
      es.onopen = () => {
        const badge = document.getElementById('live-badge');
        badge.className = 'badge ok';
        badge.innerHTML = '<span class="dot-live"></span> Live SSE';
      };
    }
  })();
  </script>
</body>
</html>
`;
}
