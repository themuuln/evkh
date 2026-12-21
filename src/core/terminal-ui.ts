import { basename } from 'node:path';
import {
  estimateCompoundedImpact,
  formatCompactCount,
  formatContextWindowsSaved,
  formatEstUsd,
  formatExactNumber,
  formatPagesSkipped,
  formatSavingsBar,
  resolvePricePerMtok,
  resolveSavingsTier,
} from './report.ts';
import type { AccountingEvent, AccountingSummary, LifetimeSummary, RecoveryEvent } from './types.ts';

export interface ColorOptions {
  color?: boolean;
  noColor?: boolean;
  isTTY?: boolean;
}

export interface TerminalUiOptions {
  color: boolean;
  pricePerMtok?: number;
  lifetime?: LifetimeSummary;
}

const ANSI_ESC = /\u001b\[[0-9;]*m/g;

function paint(color: boolean, code: string, text: string): string {
  return color ? `\u001b[${code}m${text}\u001b[0m` : text;
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESC, '');
}

function padVisible(text: string, width: number): string {
  const len = stripAnsi(text).length;
  return len >= width ? text : text + ' '.repeat(width - len);
}

function isFoldedCategory(cat: AccountingEvent['category']): boolean {
  return cat === 'scored' || cat === 'deterministic' || cat === 'lexical' || cat === 'incremental';
}

function countFoldedCalls(summary: AccountingSummary): number {
  const c = summary.byCategory;
  return c.scored.count + c.deterministic.count + c.lexical.count + c.incremental.count;
}

function formatRateLabel(rate: number): string {
  if (Number.isInteger(rate)) return String(rate);
  return rate.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function coloredBar(color: boolean, pct: number, width: number): string {
  if (!color) return formatSavingsBar(pct, width);
  const clamped = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  const filled = Math.round((clamped / 100) * width);
  const barColor = clamped >= 70 ? '38;5;78' : clamped >= 40 ? '38;5;214' : '38;5;111';
  return paint(true, barColor, '█'.repeat(filled)) + paint(true, '38;5;238', '░'.repeat(width - filled));
}

function formatUsdVal(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0.0005) return '$0.00';
  return usd < 0.01 ? `~$${usd.toFixed(3)}` : `~$${usd.toFixed(2)}`;
}

/**
 * Determine whether ANSI colors should be emitted, honoring NO_COLOR / FORCE_COLOR / TTY.
 */
export function shouldUseColor(options: ColorOptions = {}): boolean {
  if (options.noColor) return false;
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '') return false;
  if (options.color === true) return true;
  if (options.color === false) return false;
  if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== '' && process.env.FORCE_COLOR !== '0') {
    return true;
  }
  if (options.isTTY !== undefined) return options.isTTY;
  return Boolean(process.stdout.isTTY);
}

/**
 * Boxed sticky header for `evkh watch`.
 */
export function renderWatchBanner(
  ledgerPath: string,
  summary: AccountingSummary,
  options: TerminalUiOptions,
): string {
  const { color } = options;
  const rate = resolvePricePerMtok(options.pricePerMtok);
  const netTok = Math.max(0, summary.actual.estimatedNetSavedTokens);
  const lt = options.lifetime;
  const allTimeTok = lt && lt.netSavedTokens >= netTok ? lt.netSavedTokens : netTok;
  const tier = lt?.tier ?? resolveSavingsTier(allTimeTok);
  const impact = estimateCompoundedImpact(allTimeTok, { turns: 20, cacheHitRate: 0.5, pricePerMtok: rate });
  const usd = formatEstUsd(netTok, rate);
  const ctx = formatContextWindowsSaved(allTimeTok);
  const folds = countFoldedCalls(summary);
  const bar = coloredBar(color, summary.actual.netReductionPct, 12);
  const tierBar = coloredBar(color, tier.progressPct, 10);
  const width = 68;
  const border = (s: string) => paint(color, '38;5;240', s);
  const row = (content: string) =>
    `${border('│')} ${padVisible(content, width - 4)} ${border('│')}`;

  const shortPath = ledgerPath.length > 50 ? `…${ledgerPath.slice(-49)}` : ledgerPath;
  const lines = [
    border(`╭${'─'.repeat(width - 2)}╮`),
    row(
      `${paint(color, '38;5;214;1', '★')} ${paint(color, '1', 'evkh watch')} ${paint(color, '2', '· live savings HUD')}  ${paint(color, '38;5;214;1', tier.name)}`,
    ),
    row(
      `session  ${paint(color, '38;5;78;1', `${formatExactNumber(netTok)} est. toks`)}` +
        (usd ? ` ${paint(color, '38;5;78', `(${usd})`)}` : '') +
        `  ${bar} ${paint(color, '38;5;78', `${summary.actual.netReductionPct}%`)}`,
    ),
    row(
      `all-time ${paint(color, '38;5;214;1', `${formatExactNumber(allTimeTok)} est. toks`)}` +
        ` ${paint(color, '2', `· ${formatExactNumber(impact.tokenReadsAvoided)} reads @ 20t`)}`,
    ),
    row(
      `rank     ${tierBar} ${paint(color, '2', tier.nextName ? `${tier.progressPct}% → ${tier.nextName}` : 'MAX TIER')}`,
    ),
    row(
      paint(
        color,
        '2',
        `${folds} fold${folds === 1 ? '' : 's'} · ${ctx} 200K ctx reclaimed` +
          (lt && lt.totalLinesCut > 0 ? ` · ${formatExactNumber(lt.totalLinesCut)} lines cut` : ''),
      ),
    ),
    row(paint(color, '2', `ledger: ${shortPath}`)),
    row(
      `${paint(color, '2', 'inspector: ')}${paint(color, '38;5;111', 'evkh dashboard --port 8742')}`,
    ),
    border(`╰${'─'.repeat(width - 2)}╯`),
  ];
  return lines.join('\n');
}

/**
 * Colored 2-line fold card for `evkh watch` and TTY `evkh log`.
 */
export function renderWatchEvent(
  event: AccountingEvent,
  summary: AccountingSummary,
  options: TerminalUiOptions,
): string {
  const { color } = options;
  const rate = resolvePricePerMtok(options.pricePerMtok);
  const folded = isFoldedCategory(event.category);
  const savedTok = Math.max(0, event.estimatedOriginalTokens - event.estimatedOutputTokens);
  const pct =
    event.originalChars > 0
      ? Math.round(((event.originalChars - event.outputChars) / event.originalChars) * 100)
      : 0;
  const isBigWin = folded && (pct >= 75 || savedTok >= 2000);

  if (!folded) {
    return (
      `${paint(color, '2', '·')} ${paint(color, '38;5;245', event.tool)} ` +
      paint(color, '2', `passthrough (${formatCompactCount(event.originalChars)} chars)`)
    );
  }

  const star = isBigWin
    ? paint(color, '38;5;214;1', '★')
    : paint(color, '38;5;78', '●');
  const toolPill = paint(color, '38;5;111;1', `[${event.tool}]`);
  const sourceBase = event.sourcePath ? basename(event.sourcePath) : '';
  const sourceLabel = sourceBase && sourceBase.length <= 28 ? ` ${paint(color, '2', sourceBase)}` : '';
  const charsDelta = `${formatCompactCount(event.originalChars)} → ${formatCompactCount(event.outputChars)}`;
  const bar = coloredBar(color, pct, 8);
  const usd = formatEstUsd(savedTok, rate);
  const tokLabel = paint(
    color,
    isBigWin ? '38;5;78;1' : '38;5;78',
    `−${formatExactNumber(savedTok)} est. tok${usd ? ` (${usd})` : ''}`,
  );
  const pctLabel = paint(color, isBigWin ? '38;5;214;1' : '38;5;78', `−${pct}%`);
  const cutLabel =
    event.cutLines && event.cutLines > 0 ? paint(color, '2', ` · cut ${event.cutLines}L`) : '';
  const snapLabel = event.snapshotId ? paint(color, '2', ` · snap ${event.snapshotId.slice(0, 8)}`) : '';

  const line1 = `${star} ${toolPill}${sourceLabel} ${charsDelta} ${bar} ${pctLabel} · ${tokLabel}${cutLabel}${snapLabel}`;

  const netTok = Math.max(0, summary.actual.estimatedNetSavedTokens);
  const netUsd = formatEstUsd(netTok, rate);
  const folds = countFoldedCalls(summary);
  const replayNote =
    savedTok >= 500
      ? ` · ≈ ${formatExactNumber(savedTok * 20)} reads avoided @ 20t`
      : '';
  const line2 = paint(
    color,
    '2',
    `  session net: ${formatExactNumber(netTok)} est. toks` +
      (netUsd ? ` (${netUsd} est.)` : '') +
      ` · ${summary.actual.netReductionPct}% net · ${folds} fold${folds === 1 ? '' : 's'}${replayNote}`,
  );
  return `${line1}\n${line2}`;
}

/**
 * Sky-blue recovery row for `evkh watch`.
 */
export function renderRecoveryEvent(event: RecoveryEvent, options: { color: boolean }): string {
  const { color } = options;
  const arrow = paint(color, '38;5;75;1', '↩');
  const tool = paint(color, '38;5;75', 'evkh_expand');
  const tok = paint(color, '38;5;214', `+${formatExactNumber(event.estimatedRecoveredTokens)} est. toks`);
  const stale = event.stale ? paint(color, '38;5;203', ' (stale)') : '';
  return `${arrow} ${tool} ${paint(color, '2', `· snap ${event.snapshotId.slice(0, 8)} ·`)} ${tok} recovered${stale}`;
}

/**
 * Crisp gold/emerald callout when cumulative net saved tokens cross a milestone.
 */
export function renderMilestoneBanner(
  milestoneTokens: number,
  totalTokens: number,
  options: TerminalUiOptions,
): string {
  const { color } = options;
  const rate = resolvePricePerMtok(options.pricePerMtok);
  const usd = formatEstUsd(totalTokens, rate);
  const ctx = formatContextWindowsSaved(totalTokens);
  const reads = formatExactNumber(totalTokens * 20);
  const body =
    `✦ MILESTONE · ${formatExactNumber(milestoneTokens)} est. tokens saved` +
    ` (${usd ? `${usd} est. · ` : ''}${reads} reads @ 20t · ${ctx} 200K ctx)`;
  if (!color) return `=== ${body} ===`;
  return `\n${paint(color, '38;5;214;1', `┏${'━'.repeat(body.length + 2)}┓`)}\n` +
    `${paint(color, '38;5;214;1', '┃')} ${paint(color, '38;5;78;1', body)} ${paint(color, '38;5;214;1', '┃')}\n` +
    `${paint(color, '38;5;214;1', `┗${'━'.repeat(body.length + 2)}┛`)}`;
}

/**
 * Scannable Unicode "Savings Receipt" for TTY `evkh stats`.
 */
export function renderStatsReceipt(
  summary: AccountingSummary,
  events: AccountingEvent[],
  options: TerminalUiOptions,
): string {
  const { color } = options;
  const rate = resolvePricePerMtok(options.pricePerMtok);
  const netTok = Math.max(0, summary.actual.estimatedNetSavedTokens);
  const grossTok = Math.max(0, summary.actual.estimatedGrossSavedTokens);
  const lt = options.lifetime;
  const allTimeTok = lt && lt.netSavedTokens >= netTok ? lt.netSavedTokens : netTok;
  const tier = lt?.tier ?? resolveSavingsTier(allTimeTok);
  const impact = estimateCompoundedImpact(allTimeTok, { turns: 20, cacheHitRate: 0.5, pricePerMtok: rate });
  const annualImpact = estimateCompoundedImpact(
    lt ? lt.projectedAnnualTokens : allTimeTok * 250,
    { turns: 20, cacheHitRate: 0.5, pricePerMtok: rate },
  );
  const usd = formatEstUsd(netTok, rate) ?? '$0.00 est.';
  const ctx = formatContextWindowsSaved(allTimeTok);
  const bar = coloredBar(color, summary.actual.netReductionPct, 14);
  const tierBar = coloredBar(color, tier.progressPct, 12);
  const folds = countFoldedCalls(summary);
  const width = 68;
  const border = (s: string) => paint(color, '38;5;240', s);
  const row = (content: string) =>
    `${border('│')} ${padVisible(content, width - 4)} ${border('│')}`;

  const lines: string[] = [
    border(`╭${'─'.repeat(width - 2)}╮`),
    row(
      `${paint(color, '38;5;214;1', '★')} ${paint(color, '1', 'evkh All-Time Impact & Savings Receipt')}`,
    ),
    border(`├${'─'.repeat(width - 2)}┤`),
    row(
      `All-time:  ${paint(color, '38;5;214;1', `${formatExactNumber(allTimeTok)} est. toks saved`)}` +
        (lt ? paint(color, '2', ` (${lt.workspacesCount} repo${lt.workspacesCount === 1 ? '' : 's'}, ${lt.totalFolds} folds)`) : ''),
    ),
    row(
      `Reads @20t:${paint(color, '38;5;78;1', ` ${formatExactNumber(impact.tokenReadsAvoided)} input reads avoided`)}` +
        (rate > 0 ? paint(color, '38;5;78', ` (${formatUsdVal(impact.compoundedUsd)} est.)`) : ''),
    ),
    row(
      `Skipped:   ${paint(color, '38;5;111', `${formatPagesSkipped(allTimeTok)}`)}` +
        (lt && lt.totalLinesCut > 0 ? ` · ${formatExactNumber(lt.totalLinesCut)} lines cut` : '') +
        ` · ${ctx} 200K ctx`,
    ),
    row(
      `Pace/yr:   ${paint(color, '2', `~${formatCompactCount(lt ? lt.projectedAnnualTokens : allTimeTok * 250)} tok/yr`)}` +
        (rate > 0 ? paint(color, '2', ` (${formatUsdVal(annualImpact.compoundedUsd)} est. @ 20t, 250d)`) : ''),
    ),
    row(
      `Rank:      ${paint(color, '38;5;214;1', tier.name)} ${tierBar} ` +
        paint(color, '2', tier.nextName ? `${tier.progressPct}% → ${tier.nextName}` : 'MAX'),
    ),
    border(`├${'─'.repeat(width - 2)}┤`),
    row(
      `Session:   ${paint(color, '38;5;78;1', `${formatExactNumber(netTok)} est. toks`)} ` +
        paint(color, '38;5;78', `(${usd} @ $${formatRateLabel(rate)}/M)`),
    ),
    row(
      `Reduction: ${bar} ${paint(color, '38;5;78;1', `${summary.actual.netReductionPct}% net`)} ` +
        paint(color, '2', `(${summary.actual.reductionPct}% gross · ${folds} folds)`),
    ),
    row(
      paint(
        color,
        '2',
        `Gross: ${formatExactNumber(grossTok)} tok · Recovered: ${summary.recovery.requests} req (${(summary.recovery.recoveryRate * 100).toFixed(1)}%) · p95 ${summary.performance.p95Ms}ms`,
      ),
    ),
  ];

  const topFolds = events
    .filter(e => isFoldedCategory(e.category))
    .map(e => ({
      event: e,
      savedTok: Math.max(0, e.estimatedOriginalTokens - e.estimatedOutputTokens),
      pct: e.originalChars > 0 ? Math.round(((e.originalChars - e.outputChars) / e.originalChars) * 100) : 0,
    }))
    .filter(x => x.savedTok > 0)
    .sort((a, b) => b.savedTok - a.savedTok)
    .slice(0, 3);

  if (topFolds.length > 0) {
    lines.push(border(`├${'─'.repeat(width - 2)}┤`));
    lines.push(row(paint(color, '1', 'Biggest folds')));
    for (const item of topFolds) {
      const label = item.event.sourcePath ? basename(item.event.sourcePath) : item.event.tool;
      const truncated = label.length > 22 ? `${label.slice(0, 21)}…` : label;
      const itemUsd = formatEstUsd(item.savedTok, rate);
      lines.push(
        row(
          `${paint(color, '38;5;214', '★')} ${padVisible(truncated, 23)} ` +
            `${paint(color, '38;5;78;1', `−${formatExactNumber(item.savedTok)} tok`)} ` +
            `${paint(color, '2', `(−${item.pct}%${itemUsd ? `, ${itemUsd}` : ''})`)}`,
        ),
      );
    }
  }

  lines.push(border(`├${'─'.repeat(width - 2)}┤`));
  lines.push(row(paint(color, '1', 'By category')));
  for (const [cat, bucket] of Object.entries(summary.byCategory)) {
    if (bucket.count === 0) continue;
    lines.push(
      row(
        `${paint(color, '38;5;111', cat.padEnd(16))} ` +
          `${String(bucket.count).padStart(4)} calls  ` +
          `${paint(color, '38;5;78', `~${formatCompactCount(bucket.estimatedSavedTokens)} tok`)} saved`,
      ),
    );
  }

  lines.push(border(`╰${'─'.repeat(width - 2)}╯`));
  lines.push(
    paint(color, '2', `Local script-aware estimate @ $${formatRateLabel(rate)}/Mtok (not provider-billed usage).`),
  );

  if (events.length > 0) {
    lines.push('', paint(color, '1', 'Recent Folds'));
    for (const ev of events.slice(-8).reverse()) {
      lines.push(renderWatchEvent(ev, summary, options));
    }
  }

  return lines.join('\n');
}
