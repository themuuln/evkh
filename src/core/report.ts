import { basename } from 'node:path';
import type { AccountingEvent, AccountingSummary, LifetimeSummary, LineRange, SavingsTier } from './types.ts';

export const DEFAULT_PRICE_PER_MTOK = 3;

export const SAVINGS_TIERS = [
  { minTokens: 0, name: 'Folder' },
  { minTokens: 10_000, name: 'Context Trimmer' },
  { minTokens: 50_000, name: 'Noise Cutter' },
  { minTokens: 250_000, name: 'Token Hoarder' },
  { minTokens: 1_000_000, name: 'Million-Token Master' },
  { minTokens: 5_000_000, name: 'Context Legend' },
] as const;

export const MILESTONE_TOKENS = [
  1_000,
  5_000,
  10_000,
  25_000,
  50_000,
  100_000,
  250_000,
  500_000,
  1_000_000,
] as const;

export interface CompoundedImpact {
  turns: number;
  cacheHitRate: number;
  tokenReadsAvoided: number;
  effectiveMultiplier: number;
  singlePassUsd: number;
  compoundedUsd: number;
  uncachedCompoundedUsd: number;
}

export interface FoldReportInput {
  tool: string;
  originalChars: number;
  outputChars: number;
  estimatedOriginalTokens: number;
  estimatedOutputTokens: number;
  cutLines?: number;
  snapshotId?: string;
  sourcePath?: string;
  parser?: string;
  exitCode?: number;
  folded?: boolean;
  pricePerMtok?: number;
}

export interface StatusLineOptions {
  color?: boolean;
  pricePerMtok?: number;
  lifetime?: LifetimeSummary;
}

/**
 * Format integer counts with exact comma separators (e.g. 482,640).
 */
export function formatExactNumber(n: number): string {
  const safe = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  return safe.toLocaleString('en-US');
}

/**
 * Format how many typical ~350-token pages of noise were skipped.
 */
export function formatPagesSkipped(tokens: number, tokensPerPage = 350): string {
  const safeTok = Number.isFinite(tokens) ? Math.max(0, tokens) : 0;
  const safePer = Number.isFinite(tokensPerPage) && tokensPerPage > 0 ? tokensPerPage : 350;
  const pages = Math.round(safeTok / safePer);
  return `~${formatExactNumber(pages)} page${pages === 1 ? '' : 's'}`;
}

/**
 * Resolve current savings tier and progress toward the next tier.
 */
export function resolveSavingsTier(tokens: number): SavingsTier {
  const safe = Number.isFinite(tokens) ? Math.max(0, Math.round(tokens)) : 0;
  let idx = 0;
  for (let i = 0; i < SAVINGS_TIERS.length; i++) {
    if (safe >= SAVINGS_TIERS[i].minTokens) idx = i;
  }
  const current = SAVINGS_TIERS[idx];
  const next = SAVINGS_TIERS[idx + 1];
  if (!next) {
    return {
      name: current.name,
      minTokens: current.minTokens,
      progressPct: 100,
    };
  }
  const span = Math.max(1, next.minTokens - current.minTokens);
  const progressPct = Math.max(0, Math.min(100, Math.round(((safe - current.minTokens) / span) * 100)));
  return {
    name: current.name,
    minTokens: current.minTokens,
    nextName: next.name,
    nextTokens: next.minTokens,
    progressPct,
  };
}

/**
 * Estimate compounded multi-turn token-read savings & modeled cost.
 * Uses the same cache-read discount model as bench/suite.ts (cached reads billed at 10%).
 */
export function estimateCompoundedImpact(
  tokens: number,
  options?: { turns?: number; cacheHitRate?: number; pricePerMtok?: number },
): CompoundedImpact {
  const safeTokens = Number.isFinite(tokens) ? Math.max(0, tokens) : 0;
  const turns = Math.max(1, Math.min(200, Math.round(options?.turns ?? 20)));
  const cacheHitRate = Math.max(0, Math.min(1, options?.cacheHitRate ?? 0.5));
  const rate = resolvePricePerMtok(options?.pricePerMtok);
  const tokenReadsAvoided = Math.round(safeTokens * turns);
  const effectiveMultiplier = Number(
    (1 + (turns - 1) * ((1 - cacheHitRate) * 1.0 + cacheHitRate * 0.1)).toFixed(2),
  );
  const singlePassUsd = (safeTokens / 1_000_000) * rate;
  const compoundedUsd = singlePassUsd * effectiveMultiplier;
  const uncachedCompoundedUsd = singlePassUsd * turns;
  return {
    turns,
    cacheHitRate,
    tokenReadsAvoided,
    effectiveMultiplier,
    singlePassUsd,
    compoundedUsd,
    uncachedCompoundedUsd,
  };
}

/**
 * Format a shareable Markdown trophy receipt card for clipboard/PR/chat sharing.
 */
export function formatTrophyCardText(
  session: AccountingSummary,
  lifetime?: LifetimeSummary,
  options?: { pricePerMtok?: number; turns?: number },
): string {
  const rate = resolvePricePerMtok(options?.pricePerMtok);
  const turns = options?.turns ?? 20;
  const baseTok =
    lifetime && lifetime.netSavedTokens >= session.actual.estimatedNetSavedTokens
      ? lifetime.netSavedTokens
      : Math.max(0, session.actual.estimatedNetSavedTokens);
  const isAllTime = Boolean(lifetime && lifetime.netSavedTokens >= session.actual.estimatedNetSavedTokens);
  const tier = lifetime?.tier ?? resolveSavingsTier(baseTok);
  const impact = estimateCompoundedImpact(baseTok, { turns, cacheHitRate: 0.5, pricePerMtok: rate });
  const pct = isAllTime && lifetime ? lifetime.netReductionPct : session.actual.netReductionPct;
  const usdStr = rate > 0 ? `~$${impact.compoundedUsd < 0.01 ? impact.compoundedUsd.toFixed(3) : impact.compoundedUsd.toFixed(2)} est.` : 'n/a';
  const lines = [
    `### ★ evkh Context Savings Card (${isAllTime ? 'All-Time' : 'Session'})`,
    `- **Rank:** ${tier.name}${tier.nextName ? ` (${tier.progressPct}% → ${tier.nextName})` : ''}`,
    `- **Net tokens saved:** **~${formatExactNumber(baseTok)} est. toks** (${pct}% net reduction)`,
    `- **Token-reads avoided (${turns}t):** **~${formatExactNumber(impact.tokenReadsAvoided)} input reads** (${formatPagesSkipped(baseTok)} of noise skipped)`,
    `- **Context reclaimed:** ${formatContextWindowsSaved(baseTok)} of a 200K context window`,
  ];
  if (lifetime && lifetime.totalLinesCut > 0) {
    lines.push(`- **Lines cut:** ${formatExactNumber(lifetime.totalLinesCut)} lines across ${lifetime.workspacesCount} repo${lifetime.workspacesCount === 1 ? '' : 's'} (${lifetime.totalFolds} folds)`);
  }
  if (rate > 0) {
    lines.push(`- **Modeled multi-turn value (${turns}t, 50% cache):** ${usdStr} @ $${formatRateLabel(rate)}/Mtok`);
  }
  lines.push(`- _Local script-aware estimate (not provider-billed usage)._`);
  return lines.join('\n');
}

/**
 * Format integer counts compactly (e.g. 465, 1.2K, 14.8K, 1.1M).
 */
export function formatCompactCount(n: number): string {
  const safe = Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
  if (safe < 1000) return String(safe);
  if (safe < 1_000_000) {
    const val = safe / 1000;
    return val >= 100 ? `${Math.round(val)}K` : `${val.toFixed(1).replace(/\.0$/, '')}K`;
  }
  const val = safe / 1_000_000;
  return val >= 100 ? `${Math.round(val)}M` : `${val.toFixed(1).replace(/\.0$/, '')}M`;
}

/**
 * Resolve price per 1M tokens from override, EVKH_PRICE_PER_MTOK env var, or default ($3/M).
 * Explicitly setting 0 disables estimated dollar display.
 */
export function resolvePricePerMtok(override?: number): number {
  if (override !== undefined) {
    if (Number.isFinite(override) && override >= 0) return override;
    return DEFAULT_PRICE_PER_MTOK;
  }
  const envVal = process.env.EVKH_PRICE_PER_MTOK;
  if (envVal !== undefined && envVal.trim() !== '') {
    const parsed = Number(envVal.trim());
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return DEFAULT_PRICE_PER_MTOK;
}

function formatRateLabel(rate: number): string {
  if (Number.isInteger(rate)) return String(rate);
  return rate.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * Format estimated USD saved for local token estimate (never provider-billed spend).
 * Returns undefined when rate is 0 or amount rounds below $0.0005.
 */
export function formatEstUsd(tokens: number, pricePerMtok?: number): string | undefined {
  const rate = resolvePricePerMtok(pricePerMtok);
  if (rate <= 0) return undefined;
  const safeTokens = Number.isFinite(tokens) ? Math.max(0, tokens) : 0;
  const usd = (safeTokens / 1_000_000) * rate;
  if (usd < 0.0005) return undefined;
  if (usd < 0.01) return `~$${usd.toFixed(3)}`;
  return `~$${usd.toFixed(2)}`;
}

/**
 * Unicode compression meter (e.g. ██████░░ for 75%).
 */
export function formatSavingsBar(pct: number, width = 8): string {
  const safeWidth = Math.max(2, Math.floor(width));
  const clamped = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  const filled = Math.round((clamped / 100) * safeWidth);
  return '█'.repeat(filled) + '░'.repeat(safeWidth - filled);
}

/**
 * Format how many full context windows the estimated saved tokens represent.
 */
export function formatContextWindowsSaved(tokens: number, windowSize = 200_000): string {
  const safeTok = Number.isFinite(tokens) ? Math.max(0, tokens) : 0;
  const safeWin = Number.isFinite(windowSize) && windowSize > 0 ? windowSize : 200_000;
  const ratio = safeTok / safeWin;
  if (ratio === 0) return '0×';
  if (ratio < 0.01) return '<0.01×';
  if (ratio < 10) return `${ratio.toFixed(2).replace(/\.?0+$/, '')}×`;
  return `${ratio.toFixed(1).replace(/\.0$/, '')}×`;
}

/**
 * Return the highest milestone crossed when net saved tokens advance from prevTokens to nextTokens.
 */
export function findCrossedMilestone(prevTokens: number, nextTokens: number): number | undefined {
  const prev = Number.isFinite(prevTokens) ? Math.max(0, prevTokens) : 0;
  const next = Number.isFinite(nextTokens) ? Math.max(0, nextTokens) : 0;
  if (next <= prev) return undefined;
  let crossed: number | undefined;
  for (const milestone of MILESTONE_TOKENS) {
    if (prev < milestone && next >= milestone) crossed = milestone;
  }
  return crossed;
}

/**
 * Count omitted lines across 1-based inclusive ranges, falling back to line delta.
 */
export function countOmittedLines(
  ranges: LineRange[] | undefined,
  originalLines?: number,
  outputLines?: number,
): number {
  if (ranges && ranges.length > 0) {
    let total = 0;
    for (const r of ranges) {
      if (Number.isFinite(r.start) && Number.isFinite(r.end) && r.end >= r.start) {
        total += r.end - r.start + 1;
      }
    }
    if (total > 0) return total;
  }
  if (originalLines !== undefined && outputLines !== undefined) {
    return Math.max(0, originalLines - outputLines);
  }
  return 0;
}

/**
 * Build a compact single-line OMP-inspired savings report for a single fold.
 * Never contains ANSI escapes so it stays clean inside MCP JSON & LLM headers.
 */
export function formatFoldReport(input: FoldReportInput): string {
  const tool = (input.tool || 'text').trim();
  if (input.folded === false) {
    return `evkh · ${tool} · passthrough (${formatCompactCount(input.originalChars)} chars)`;
  }
  const origChars = Math.max(0, input.originalChars);
  const outChars = Math.max(0, input.outputChars);
  const savedTokens = Math.max(0, input.estimatedOriginalTokens - input.estimatedOutputTokens);
  const pct = origChars > 0 ? Math.round(((origChars - outChars) / origChars) * 100) : 0;
  const bar = formatSavingsBar(pct, 8);
  const rate = resolvePricePerMtok(input.pricePerMtok);
  const usd = formatEstUsd(savedTokens, rate);
  const usdSuffix = usd ? ` (${usd} est. @ $${formatRateLabel(rate)}/M)` : '';

  let sourceSuffix = '';
  if (input.sourcePath) {
    const base = basename(input.sourcePath);
    if (base && base.length <= 36) sourceSuffix = ` ${base}`;
  }
  const cutSuffix = input.cutLines && input.cutLines > 0 ? ` · cut ${input.cutLines} lines` : '';
  const exitSuffix = input.exitCode !== undefined && input.exitCode !== 0 ? ` · exit ${input.exitCode}` : '';
  const snapSuffix = input.snapshotId ? ` · snap ${input.snapshotId}` : '';

  return (
    `evkh · ${tool}${sourceSuffix} · ${formatCompactCount(origChars)} → ${formatCompactCount(outChars)} chars` +
    ` · saved ~${formatCompactCount(savedTokens)} est. toks (−${pct}%) [${bar}]${usdSuffix}${cutSuffix}${exitSuffix}${snapSuffix}`
  );
}

/**
 * Build a single-line live status bar summary (e.g. for Claude Code statusLine).
 */
export function formatSessionStatusLine(
  summary: AccountingSummary,
  lastEvent?: AccountingEvent,
  contextUsedPct?: number,
  options?: StatusLineOptions,
): string {
  const color = Boolean(options?.color);
  const rate = resolvePricePerMtok(options?.pricePerMtok);
  const byCat = summary.byCategory;
  const foldedCalls =
    byCat.scored.count + byCat.deterministic.count + byCat.lexical.count + byCat.incremental.count;

  const paint = (code: string, text: string) => (color ? `\u001b[${code}m${text}\u001b[0m` : text);
  const ctxText =
    contextUsedPct !== undefined && Number.isFinite(contextUsedPct) ? `ctx ${Math.round(contextUsedPct)}%` : '';

  if (foldedCalls === 0) {
    const base = `evkh · ready (0 folds)`;
    if (!color) return ctxText ? `${base} · ${ctxText}` : base;
    const styled = `${paint('38;5;111;1', 'evkh')} ${paint('2', '· ready (0 folds)')}`;
    return ctxText ? `${styled} ${paint('2', `· ${ctxText}`)}` : styled;
  }

  const netSavedTok = Math.max(0, summary.actual.estimatedNetSavedTokens);
  const pct = summary.actual.netReductionPct;
  const bar = formatSavingsBar(pct, 8);
  const usd = formatEstUsd(netSavedTok, rate);
  const usdSuffix = usd ? ` (${usd} est.)` : '';

  let lastText = '';
  if (lastEvent) {
    const lastSavedTok = Math.max(0, lastEvent.estimatedOriginalTokens - lastEvent.estimatedOutputTokens);
    if (lastSavedTok > 0) {
      lastText = `last: ${lastEvent.tool} −${formatCompactCount(lastSavedTok)} tok`;
    }
  }

  const allTimeSuffix =
    options?.lifetime && options.lifetime.netSavedTokens > netSavedTok
      ? `all-time: ${formatCompactCount(options.lifetime.netSavedTokens)} tok`
      : '';

  if (!color) {
    const parts = [
      `evkh`,
      `${foldedCalls} fold${foldedCalls === 1 ? '' : 's'}`,
      `saved ~${formatCompactCount(netSavedTok)} est. toks (${pct}% net) [${bar}]${usdSuffix}`,
    ];
    if (allTimeSuffix) parts.push(allTimeSuffix);
    if (lastText) parts.push(lastText);
    if (ctxText) parts.push(ctxText);
    return parts.join(' · ');
  }

  const sep = paint('2', ' · ');
  const barFilled = Math.round((Math.max(0, Math.min(100, pct)) / 100) * 8);
  const coloredBar =
    paint('38;5;78', '█'.repeat(barFilled)) + paint('38;5;238', '░'.repeat(8 - barFilled));
  const savedLabel = paint(
    '38;5;78;1',
    `−${formatCompactCount(netSavedTok)} est. toks${usd ? ` ${usd}` : ''}`,
  );
  const parts = [
    paint('38;5;111;1', 'evkh'),
    paint('2', `${foldedCalls} fold${foldedCalls === 1 ? '' : 's'}`),
    `${savedLabel} ${coloredBar} ${paint('38;5;78', `${pct}%`)}`,
  ];
  if (allTimeSuffix) parts.push(paint('38;5;214', allTimeSuffix));
  if (lastText) parts.push(paint('2', lastText));
  if (ctxText) parts.push(paint('2', ctxText));
  return parts.join(sep);
}

/**
 * Format a single ledger event for `evkh log` and `evkh watch` (plain text).
 */
export function formatLiveEventRow(event: AccountingEvent, summary?: AccountingSummary): string {
  const isFolded =
    event.category === 'scored' ||
    event.category === 'deterministic' ||
    event.category === 'lexical' ||
    event.category === 'incremental';
  const line = `★ ${formatFoldReport({
    tool: event.tool,
    originalChars: event.originalChars,
    outputChars: event.outputChars,
    estimatedOriginalTokens: event.estimatedOriginalTokens,
    estimatedOutputTokens: event.estimatedOutputTokens,
    cutLines: event.cutLines,
    snapshotId: event.snapshotId,
    sourcePath: event.sourcePath,
    exitCode: event.exitCode,
    folded: isFolded,
  })}`;
  if (!summary) return line;
  const byCat = summary.byCategory;
  const foldedCalls =
    byCat.scored.count + byCat.deterministic.count + byCat.lexical.count + byCat.incremental.count;
  const netSavedTok = Math.max(0, summary.actual.estimatedNetSavedTokens);
  const usd = formatEstUsd(netSavedTok);
  const usdSuffix = usd ? ` (${usd} est.)` : '';
  return (
    `${line}\n` +
    `  session net: ~${formatCompactCount(netSavedTok)} est. toks saved (${summary.actual.netReductionPct}%)${usdSuffix}` +
    ` · ${foldedCalls} fold${foldedCalls === 1 ? '' : 's'} · ${summary.recovery.requests} expand${summary.recovery.requests === 1 ? '' : 's'}`
  );
}
