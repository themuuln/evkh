import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { percentile } from './limits.ts';
import type {
  AccountingCategory,
  AccountingEvent,
  AccountingSummary,
  CategoryStats,
  RecoveryEvent,
} from './types.ts';

const ALL_CATEGORIES: AccountingCategory[] = [
  'scored',
  'deterministic',
  'lexical',
  'incremental',
  'unranked_bypass',
  'held_out',
  'failed_bypass',
];

function emptyCategoryStats(): CategoryStats {
  return {
    count: 0,
    originalChars: 0,
    outputChars: 0,
    savedChars: 0,
    estimatedOriginalTokens: 0,
    estimatedOutputTokens: 0,
    estimatedSavedTokens: 0,
  };
}

type StoredLine =
  | { kind: 'call'; event: AccountingEvent }
  | { kind: 'recovery'; event: RecoveryEvent };

export class AccountingLedger {
  private readonly calls: AccountingEvent[] = [];
  private readonly recoveries: RecoveryEvent[] = [];
  private readonly ledgerPath?: string;

  constructor(ledgerPath?: string) {
    this.ledgerPath = ledgerPath;
    if (ledgerPath && existsSync(ledgerPath)) {
      this.loadFromDisk(ledgerPath);
    }
  }

  private loadFromDisk(path: string): void {
    try {
      const content = readFileSync(path, 'utf8');
      for (const line of content.split('\n')) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as StoredLine;
          if (parsed.kind === 'call' && parsed.event) this.calls.push(parsed.event);
          else if (parsed.kind === 'recovery' && parsed.event) this.recoveries.push(parsed.event);
        } catch {
          // Skip malformed ledger line.
        }
      }
    } catch {
      // Non-fatal.
    }
  }

  private persist(entry: StoredLine): void {
    if (!this.ledgerPath) return;
    try {
      mkdirSync(dirname(this.ledgerPath), { recursive: true, mode: 0o700 });
      appendFileSync(this.ledgerPath, JSON.stringify(entry) + '\n', { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Never break runtime calls if ledger write fails.
    }
  }

  record(event: AccountingEvent): void {
    this.calls.push(event);
    this.persist({ kind: 'call', event });
  }

  recordRecovery(event: RecoveryEvent): void {
    this.recoveries.push(event);
    this.persist({ kind: 'recovery', event });
  }

  getEvents(): AccountingEvent[] {
    return this.calls.slice();
  }

  summarize(): AccountingSummary {
    const byCategory = {} as Record<AccountingCategory, CategoryStats>;
    for (const cat of ALL_CATEGORIES) byCategory[cat] = emptyCategoryStats();

    let actualOriginalChars = 0;
    let actualOutputChars = 0;
    let actualOrigTokens = 0;
    let actualOutTokens = 0;
    let hypSavedChars = 0;
    let hypSavedTokens = 0;
    let holdoutCalls = 0;
    let fallbacks = 0;
    let errors = 0;
    const latencies: number[] = [];
    let totalCpuMs = 0;
    let peakRssBytes = 0;

    for (const ev of this.calls) {
      const bucket = byCategory[ev.category];
      bucket.count++;
      bucket.originalChars += ev.originalChars;
      bucket.outputChars += ev.outputChars;
      const deltaChars = Math.max(0, ev.originalChars - ev.outputChars);
      const deltaTokens = Math.max(0, ev.estimatedOriginalTokens - ev.estimatedOutputTokens);
      bucket.savedChars += deltaChars;
      bucket.estimatedOriginalTokens += ev.estimatedOriginalTokens;
      bucket.estimatedOutputTokens += ev.estimatedOutputTokens;
      bucket.estimatedSavedTokens += deltaTokens;

      actualOriginalChars += ev.originalChars;
      actualOutputChars += ev.outputChars;
      actualOrigTokens += ev.estimatedOriginalTokens;
      actualOutTokens += ev.estimatedOutputTokens;

      if (ev.hypotheticalSavedChars > 0) {
        hypSavedChars += ev.hypotheticalSavedChars;
        hypSavedTokens += ev.hypotheticalSavedTokens;
      }
      if (ev.category === 'held_out') holdoutCalls++;
      if (ev.fallback) fallbacks++;
      if (ev.error || ev.category === 'failed_bypass') errors++;

      latencies.push(ev.latencyMs);
      totalCpuMs += ev.cpuMs;
      if (ev.rssBytes > peakRssBytes) peakRssBytes = ev.rssBytes;
    }

    let recoveredChars = 0;
    let recoveredTokens = 0;
    let staleHits = 0;
    for (const rec of this.recoveries) {
      recoveredChars += rec.recoveredChars;
      recoveredTokens += rec.estimatedRecoveredTokens;
      if (rec.stale) staleHits++;
    }

    const grossSavedChars = actualOriginalChars - actualOutputChars;
    const netSavedChars = grossSavedChars - recoveredChars;
    const estGrossSavedTokens = actualOrigTokens - actualOutTokens;
    const estNetSavedTokens = estGrossSavedTokens - recoveredTokens;
    const foldedCalls =
      byCategory.scored.count +
      byCategory.deterministic.count +
      byCategory.lexical.count +
      byCategory.incremental.count;

    const reductionPct = actualOriginalChars > 0 ? Number(((grossSavedChars / actualOriginalChars) * 100).toFixed(2)) : 0;
    const netReductionPct = actualOriginalChars > 0 ? Number(((netSavedChars / actualOriginalChars) * 100).toFixed(2)) : 0;

    return {
      totalCalls: this.calls.length,
      byCategory,
      actual: {
        originalChars: actualOriginalChars,
        outputChars: actualOutputChars,
        grossSavedChars,
        recoveredChars,
        netSavedChars,
        estimatedGrossSavedTokens: estGrossSavedTokens,
        estimatedRecoveredTokens: recoveredTokens,
        estimatedNetSavedTokens: estNetSavedTokens,
        reductionPct,
        netReductionPct,
      },
      hypothetical: {
        savedChars: hypSavedChars,
        estimatedSavedTokens: hypSavedTokens,
        holdoutCalls,
      },
      recovery: {
        requests: this.recoveries.length,
        staleHits,
        recoveryRate: foldedCalls > 0 ? Number((this.recoveries.length / foldedCalls).toFixed(4)) : 0,
      },
      reliability: {
        fallbacks,
        errors,
      },
      performance: {
        p50Ms: Number(percentile(latencies, 50).toFixed(3)),
        p95Ms: Number(percentile(latencies, 95).toFixed(3)),
        maxMs: Number((latencies.length ? Math.max(...latencies) : 0).toFixed(3)),
        avgCpuMs: Number((this.calls.length ? totalCpuMs / this.calls.length : 0).toFixed(3)),
        totalCpuMs: Number(totalCpuMs.toFixed(3)),
        peakRssBytes,
      },
      note: 'Token counts are local script-aware estimates (not provider-billed usage). Actual savings subtract recovered bytes/tokens; hypothetical shadow/holdout savings are reported separately.',
    };
  }
}
