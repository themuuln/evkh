#!/usr/bin/env node
import { existsSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { detectHarnesses, type HarnessId } from './adapters/detect.ts';
import {
  formatAntigravityPostHookStdout,
  formatAntigravityPreHookStdout,
  processAntigravityHook,
  processAntigravityPreHook,
  processClaudeCodeHook,
  processClaudeCodePreHook,
  processCodexHook,
} from './adapters/hooks.ts';
import { installHarness, runDoctor, uninstallHarness } from './adapters/installer.ts';
import { verifyTranscript } from './adapters/transcript.ts';
import { runExternalComparison } from './bench/external.ts';
import { BENCH_FIXTURES } from './bench/fixtures.ts';
import { formatSessionEvalMarkdown, runSessionEvaluation } from './bench/session-eval.ts';
import { formatBenchmarkMarkdown, runBenchmarkSuite } from './bench/suite.ts';
import { AccountingLedger, loadLifetimeSummary } from './core/accounting.ts';
import { EvkhEngine } from './core/pipeline.ts';
import {
  findCrossedMilestone,
  formatLiveEventRow,
  formatSessionStatusLine,
  resolvePricePerMtok,
} from './core/report.ts';
import { resolveWorkspaceRoots } from './core/security.ts';
import { SnapshotStore } from './core/store.ts';
import {
  renderMilestoneBanner,
  renderRecoveryEvent,
  renderStatsReceipt,
  renderWatchBanner,
  renderWatchEvent,
  shouldUseColor,
} from './core/terminal-ui.ts';
import type { AccountingEvent, FoldMode, RecoveryEvent } from './core/types.ts';
import {
  renderDashboardHtml,
  renderDashboardText,
  type EmbeddedTracePayload,
} from './dashboard/render.ts';
import { createDashboardServer } from './dashboard/server.ts';
import { serveMcpStdio } from './mcp/server.ts';
import { createEvkhHttpServer, isLoopbackHost } from './server/http.ts';
import { EVKH_VERSION } from './version.ts';

const HELP = `evkh v${EVKH_VERSION} — Local-first, CPU-bounded, reversible context folding (эвхэх)

Usage:
  evkh <command> [options]

Commands:
  fold                     Fold stdin text (deterministic parsers + BM25 + snapshot)
  read <path>              Read a workspace file with reversible folding / incremental diff
  outline <path>           Extract structural symbols (TS/JS/Py/Go/Rust/C/MD/JSON) + snapshot
  symbol <name>            Cross-file definition & reference lookup (+ snapshot for expand)
  search <pattern>         Search workspace files with budget folding
  expand <id> <start> <end> Expand exact 1-based verbatim lines from a snapshot
  artifacts search <query> Search stored snapshots via auto-sharded inverted index
  store <list|inspect|delete|prune|clear|purge> [id]
  serve                    Run loopback HTTP server (/v1/score + OMP /v1/spotlight alias; 127.0.0.1:8741)
  mcp                      Run stdio JSON-RPC 2.0 MCP server (9 safe tools, no shell execution)
  hook <claude-code|antigravity|codex> [--event pre|post] [--hook-mode assist|enforce]
  verify-transcript <claude-code|antigravity> <path>
  detect                   Detect installed harnesses and verified capabilities
  install <harness>        Install MCP (and opt-in --with-hooks [--hook-mode assist|enforce] [--with-statusline])
  uninstall <harness>      Remove evkh config cleanly
  doctor                   Run environment and storage diagnostics
  stats                    Print separated accounting metrics + recent folds
  log                      Print recent per-fold savings reports (--limit N)
  watch                    Stream live fold & recovery savings from ledger.jsonl (--interval ms)
  statusline               Print single-line live savings bar (supports Claude Code statusLine JSON stdin)
  bench                    Run 23-fixture benchmark suite (--compare-external optional)
  eval-session             Replay 3 multi-turn workflows (incl. MCP schema overhead)
  dashboard                Render terminal/HTML dashboard or serve locally

Global options:
  --workspace <dir>        Workspace root (default: cwd)
  --session <id>           Session scope ID (default: default)
  --store-dir <dir>        Snapshot store directory
  --scorer-url <url>       Optional remote/local HTTP scorer URL (or EVKH_SCORER_URL; falls back to lexical)
  --mode <conservative|balanced|aggressive>
  --format <text|json|markdown|html>
  --price-per-mtok <usd>   Estimated $/1M tokens for savings display (or EVKH_PRICE_PER_MTOK; 0 disables)
  --color                  Force ANSI colored terminal output
  --no-color               Disable ANSI colored terminal output
  --help, -h               Show help
  --version, -v            Show version
`;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseMode(val: unknown): FoldMode {
  if (val === 'conservative' || val === 'balanced' || val === 'aggressive') return val;
  return 'balanced';
}

function isHarnessId(val: string | undefined): val is HarnessId {
  return val === 'claude-code' || val === 'antigravity' || val === 'codex' || val === 'omp';
}

function loadWorkspaceLedger(
  workspace: string,
  sessionId: string,
  storeDir?: string,
  explicitLedgerPath?: string,
): { ledger: AccountingLedger; path: string } {
  if (explicitLedgerPath) {
    return { ledger: new AccountingLedger(explicitLedgerPath), path: explicitLedgerPath };
  }
  const root = resolveWorkspaceRoots([workspace])[0];
  const primaryStore = new SnapshotStore({ storeDir, workspaceRoot: root, sessionId });
  const primaryPath = join(primaryStore.sessionDir, 'ledger.jsonl');
  if (existsSync(primaryPath) || sessionId === 'default') {
    return { ledger: new AccountingLedger(primaryPath), path: primaryPath };
  }
  const fallbackStore = new SnapshotStore({ storeDir, workspaceRoot: root, sessionId: 'default' });
  const fallbackPath = join(fallbackStore.sessionDir, 'ledger.jsonl');
  if (existsSync(fallbackPath)) {
    return { ledger: new AccountingLedger(fallbackPath), path: fallbackPath };
  }
  return { ledger: new AccountingLedger(primaryPath), path: primaryPath };
}

function isFoldedCategory(cat: AccountingEvent['category']): boolean {
  return cat === 'scored' || cat === 'deterministic' || cat === 'lexical' || cat === 'incremental';
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  if (!rawArgs.length || rawArgs[0] === '--help' || rawArgs[0] === '-h') {
    process.stdout.write(HELP);
    return;
  }
  if (rawArgs[0] === '--version' || rawArgs[0] === '-v') {
    process.stdout.write(`${EVKH_VERSION}\n`);
    return;
  }

  const parsed = parseArgs({
    args: rawArgs,
    allowPositionals: true,
    strict: false,
    options: {
      workspace: { type: 'string' },
      session: { type: 'string' },
      'store-dir': { type: 'string' },
      'scorer-url': { type: 'string' },
      'ledger-path': { type: 'string' },
      'persist-ledger': { type: 'boolean' },
      query: { type: 'string', short: 'q' },
      tool: { type: 'string' },
      mode: { type: 'string' },
      budget: { type: 'string' },
      path: { type: 'string' },
      glob: { type: 'string' },
      regex: { type: 'boolean' },
      'case-sensitive': { type: 'boolean' },
      'max-matches': { type: 'string' },
      limit: { type: 'string' },
      snapshot: { type: 'string' },
      'exit-code': { type: 'string' },
      'reject-stale': { type: 'boolean' },
      full: { type: 'boolean' },
      'stable-prefix-lines': { type: 'string' },
      host: { type: 'string' },
      port: { type: 'string' },
      'allow-non-loopback': { type: 'boolean' },
      'with-hooks': { type: 'boolean' },
      'with-statusline': { type: 'boolean' },
      'hook-mode': { type: 'string' },
      interval: { type: 'string' },
      event: { type: 'string' },
      'max-depth': { type: 'string' },
      kind: { type: 'string' },
      'include-body': { type: 'boolean' },
      'max-body-lines': { type: 'string' },
      'compare-external': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      scope: { type: 'string' },
      'target-dir': { type: 'string' },
      format: { type: 'string' },
      once: { type: 'boolean' },
      'with-bench': { type: 'boolean' },
      color: { type: 'boolean' },
      'no-color': { type: 'boolean' },
      'price-per-mtok': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });

  const v = parsed.values;
  const pos = parsed.positionals;
  if (v.help) {
    process.stdout.write(HELP);
    return;
  }
  if (v.version) {
    process.stdout.write(`${EVKH_VERSION}\n`);
    return;
  }

  const cmd = pos[0];
  const workspace = typeof v.workspace === 'string' ? v.workspace : process.cwd();
  const sessionId = typeof v.session === 'string' ? v.session : 'default';
  const storeDir = typeof v['store-dir'] === 'string' ? v['store-dir'] : undefined;
  const format = typeof v.format === 'string' ? v.format.toLowerCase() : 'text';
  const cliPath = fileURLToPath(import.meta.url);

  const makeEngine = (persistDefault = true) => {
    const scorerUrl =
      typeof v['scorer-url'] === 'string' && v['scorer-url'].trim()
        ? v['scorer-url'].trim()
        : process.env.EVKH_SCORER_URL?.trim() || undefined;
    return new EvkhEngine({
      workspaceRoots: [workspace],
      sessionId,
      storeDir,
      ledgerPath: typeof v['ledger-path'] === 'string' ? v['ledger-path'] : undefined,
      persistLedger: typeof v['persist-ledger'] === 'boolean' ? v['persist-ledger'] : persistDefault,
      mode: parseMode(v.mode),
      ...(scorerUrl ? { scorerMode: 'hybrid' as const, scorerUrl } : {}),
    });
  };

  switch (cmd) {
    case 'fold': {
      const text = await readStdin();
      const engine = makeEngine(true);
      const res = await engine.processText(text, {
        query: typeof v.query === 'string' ? v.query : undefined,
        tool: typeof v.tool === 'string' ? v.tool : undefined,
        mode: parseMode(v.mode),
        budget: typeof v.budget === 'string' ? Number(v.budget) : undefined,
        exitCode: typeof v['exit-code'] === 'string' ? Number(v['exit-code']) : undefined,
        stablePrefixLines:
          typeof v['stable-prefix-lines'] === 'string' ? Number(v['stable-prefix-lines']) : undefined,
      });
      if (format === 'json') {
        process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      } else {
        for (const warning of res.warnings) process.stderr.write(`evkh: ${warning}\n`);
        process.stdout.write(res.output + (res.output.endsWith('\n') ? '' : '\n'));
      }
      return;
    }

    case 'read': {
      const target = pos[1];
      if (!target) throw new Error('Usage: evkh read <path>');
      const engine = makeEngine(true);
      const res = await engine.readFile(target, {
        query: typeof v.query === 'string' ? v.query : undefined,
        mode: parseMode(v.mode),
        budget: typeof v.budget === 'string' ? Number(v.budget) : undefined,
        full: Boolean(v.full),
        stablePrefixLines:
          typeof v['stable-prefix-lines'] === 'string' ? Number(v['stable-prefix-lines']) : undefined,
      });
      if (format === 'json') process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      else process.stdout.write(res.output + (res.output.endsWith('\n') ? '' : '\n'));
      return;
    }

    case 'outline': {
      const target = pos[1];
      if (!target) throw new Error('Usage: evkh outline <path> [--query <q>] [--max-depth <n>]');
      const engine = makeEngine(true);
      const res = await engine.outlineFile(target, {
        query: typeof v.query === 'string' ? v.query : undefined,
        maxDepth: typeof v['max-depth'] === 'string' ? Number(v['max-depth']) : undefined,
      });
      if (format === 'json') process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      else process.stdout.write(res.formatted + '\n');
      return;
    }

    case 'symbol': {
      const name = pos[1];
      if (!name) throw new Error('Usage: evkh symbol <name> [--kind all|definitions|references] [--path <dir>] [--glob <g>]');
      const rawKind = typeof v.kind === 'string' ? v.kind.toLowerCase() : 'all';
      const symMode =
        rawKind === 'def' || rawKind === 'defs' || rawKind === 'definitions'
          ? 'definitions'
          : rawKind === 'ref' || rawKind === 'refs' || rawKind === 'references'
            ? 'references'
            : 'all';
      const engine = makeEngine(true);
      const res = await engine.findSymbol({
        name,
        mode: symMode,
        path: typeof v.path === 'string' ? v.path : undefined,
        glob: typeof v.glob === 'string' ? v.glob : undefined,
        caseSensitive: Boolean(v['case-sensitive']),
        includeBody: Boolean(v['include-body']),
        maxBodyLines: typeof v['max-body-lines'] === 'string' ? Number(v['max-body-lines']) : undefined,
        maxResults: typeof v['max-matches'] === 'string' ? Number(v['max-matches']) : undefined,
      });
      if (format === 'json') process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      else process.stdout.write(res.formatted + '\n');
      return;
    }

    case 'search': {
      const pattern = pos[1];
      if (!pattern) throw new Error('Usage: evkh search <pattern>');
      const engine = makeEngine(true);
      const res = await engine.searchWorkspace({
        pattern,
        query: typeof v.query === 'string' ? v.query : undefined,
        path: typeof v.path === 'string' ? v.path : undefined,
        glob: typeof v.glob === 'string' ? v.glob : undefined,
        regex: Boolean(v.regex),
        caseSensitive: Boolean(v['case-sensitive']),
        maxMatches: typeof v['max-matches'] === 'string' ? Number(v['max-matches']) : undefined,
        mode: parseMode(v.mode),
        budget: typeof v.budget === 'string' ? Number(v.budget) : undefined,
      });
      if (format === 'json') process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      else process.stdout.write(res.output + (res.output.endsWith('\n') ? '' : '\n'));
      return;
    }

    case 'expand': {
      const id = pos[1];
      const start = Number(pos[2]);
      const end = Number(pos[3]);
      if (!id || !Number.isInteger(start) || !Number.isInteger(end)) {
        throw new Error('Usage: evkh expand <snapshot_id> <start_line> <end_line>');
      }
      const engine = makeEngine(true);
      const res = engine.expand(id, start, end, { rejectStale: Boolean(v['reject-stale']) });
      if (format === 'json') {
        process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      } else if (res.ok && res.text !== undefined) {
        process.stdout.write(res.text + (res.text.endsWith('\n') ? '' : '\n'));
      } else {
        process.stderr.write(`${res.status}: ${res.error ?? 'expand failed'}\n`);
        process.exitCode = 1;
      }
      return;
    }

    case 'artifacts': {
      const sub = pos[1];
      const query = pos.slice(2).join(' ');
      if (sub !== 'search' || !query) {
        throw new Error('Usage: evkh artifacts search <query>');
      }
      const engine = makeEngine(true);
      const res = engine.searchArtifacts(query, {
        snapshotId: typeof v.snapshot === 'string' ? v.snapshot : undefined,
        regex: Boolean(v.regex),
        limit: typeof v.limit === 'string' ? Number(v.limit) : undefined,
      });
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      return;
    }

    case 'store': {
      const action = pos[1] as 'list' | 'inspect' | 'delete' | 'prune' | 'clear' | 'purge' | undefined;
      if (!action || !['list', 'inspect', 'delete', 'prune', 'clear', 'purge'].includes(action)) {
        throw new Error('Usage: evkh store <list|inspect|delete|prune|clear|purge> [snapshot_id]');
      }
      const engine = makeEngine(true);
      const res = engine.manageStore(action, pos[2]);
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      if (!res.ok) process.exitCode = 1;
      return;
    }

    case 'mcp': {
      const engine = makeEngine(true);
      await serveMcpStdio(engine);
      return;
    }

    case 'serve': {
      const engine = makeEngine(true);
      const host = typeof v.host === 'string' ? v.host : '127.0.0.1';
      const port = typeof v.port === 'string' ? Number(v.port) : 8741;
      const { server } = createEvkhHttpServer({
        engine,
        host,
        port,
        allowNonLoopback: Boolean(v['allow-non-loopback']),
      });
      await new Promise<void>((resolve, reject) => {
        server.on('error', reject);
        server.listen(port, host, () => {
          process.stderr.write(`evkh HTTP server listening on http://${host}:${port}\n`);
          resolve();
        });
      });
      const shutdown = () => {
        server.close(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      return;
    }

    case 'hook': {
      const target = pos[1];
      const event = typeof v.event === 'string' ? v.event.toLowerCase() : 'post';
      const hookMode = v['hook-mode'] === 'enforce' ? 'enforce' : 'assist';
      const raw = await readStdin();
      const payload = raw.trim() ? JSON.parse(raw) : {};
      if (event === 'pre') {
        if (target === 'claude-code') {
          process.stdout.write(
            JSON.stringify(processClaudeCodePreHook(payload, { mode: hookMode, workspaceRoots: [workspace] })) + '\n',
          );
        } else if (target === 'antigravity') {
          const agyRoots =
            typeof v.workspace === 'string'
              ? [workspace]
              : Array.isArray(payload?.workspacePaths) && payload.workspacePaths.length > 0
                ? payload.workspacePaths.filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0)
                : typeof payload?.cwd === 'string' && payload.cwd.trim()
                  ? [payload.cwd.trim()]
                  : [workspace];
          const decision = processAntigravityPreHook(payload, { mode: hookMode, workspaceRoots: agyRoots });
          process.stdout.write(JSON.stringify(formatAntigravityPreHookStdout(decision)) + '\n');
        } else if (target === 'codex') {
          process.stdout.write(JSON.stringify(processCodexHook(payload)) + '\n');
        } else {
          throw new Error('Usage: evkh hook <claude-code|antigravity|codex> [--event pre|post] [--hook-mode assist|enforce]');
        }
        return;
      }
      const engine = makeEngine(true);
      if (target === 'claude-code') {
        const res = await processClaudeCodeHook(payload, engine);
        process.stdout.write(JSON.stringify(res) + '\n');
      } else if (target === 'antigravity') {
        const res = await processAntigravityHook(payload, engine);
        process.stdout.write(JSON.stringify(formatAntigravityPostHookStdout(res)) + '\n');
      } else if (target === 'codex') {
        process.stdout.write(JSON.stringify(processCodexHook(payload)) + '\n');
      } else {
        throw new Error('Usage: evkh hook <claude-code|antigravity|codex>');
      }
      return;
    }

    case 'verify-transcript': {
      const harness = pos[1];
      const transcriptPath = pos[2];
      if ((harness !== 'claude-code' && harness !== 'antigravity') || !transcriptPath) {
        throw new Error('Usage: evkh verify-transcript <claude-code|antigravity> <path>');
      }
      const engine = makeEngine(false);
      const report = await verifyTranscript(harness, transcriptPath, engine);
      if (format === 'json') {
        process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      } else {
        process.stdout.write(
          `Transcript verification (${report.harness}): ${report.transcriptPath}\n` +
            `  events=${report.totalEvents} toolResults=${report.totalToolResults} eligible=${report.eligibleResults} folded=${report.foldedResults} bypassed=${report.bypassedResults} schemaErrors=${report.schemaErrors}\n` +
            `  adoption=${report.adoptionPct}% (${report.evkhToolCalls} evkh / ${report.builtinToolCalls} builtin)\n` +
            `  reduction=${report.reductionPct}% (${report.savedChars} chars, ~${report.estimatedSavedTokens} est. tokens)\n`,
        );
      }
      if (report.schemaErrors > 0) process.exitCode = 1;
      return;
    }

    case 'detect': {
      const list = detectHarnesses({
        homeDir: typeof v['target-dir'] === 'string' ? v['target-dir'] : undefined,
      });
      if (format === 'json') {
        process.stdout.write(JSON.stringify(list, null, 2) + '\n');
      } else {
        for (const h of list) {
          process.stdout.write(
            `${h.installed ? '[installed]' : '[absent]   '} ${h.name} (${h.id})${h.version ? ` v${h.version}` : ''}\n` +
              `            MCP=${h.mcpSupported} HookRewrite=${h.hookRewriteSupported}${h.hookField ? ` (${h.hookField})` : ''}\n` +
              `            Config: ${h.configPath}${h.configExists ? ' (exists)' : ''}\n`,
          );
        }
      }
      return;
    }

    case 'install': {
      const harness = pos[1];
      if (!isHarnessId(harness)) {
        throw new Error('Usage: evkh install <claude-code|antigravity|codex|omp> [--dry-run] [--with-hooks]');
      }
      const scope = v.scope === 'project' ? 'project' : 'user';
      const pinnedWorkspace =
        typeof v.workspace === 'string'
          ? v.workspace
          : scope === 'project'
            ? workspace
            : undefined;
      const res = installHarness({
        harness,
        scope,
        targetDir: typeof v['target-dir'] === 'string' ? v['target-dir'] : undefined,
        cliPath,
        workspaceRoot: pinnedWorkspace,
        withHooks: Boolean(v['with-hooks']),
        hookMode: v['hook-mode'] === 'enforce' ? 'enforce' : 'assist',
        withStatusLine: Boolean(v['with-statusline']),
        dryRun: Boolean(v['dry-run']),
      });
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      return;
    }

    case 'uninstall': {
      const harness = pos[1];
      if (!isHarnessId(harness)) {
        throw new Error('Usage: evkh uninstall <claude-code|antigravity|codex|omp> [--dry-run]');
      }
      const res = uninstallHarness({
        harness,
        scope: v.scope === 'project' ? 'project' : 'user',
        targetDir: typeof v['target-dir'] === 'string' ? v['target-dir'] : undefined,
        dryRun: Boolean(v['dry-run']),
      });
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      return;
    }

    case 'doctor': {
      const report = runDoctor({
        storeDir,
        homeDir: typeof v['target-dir'] === 'string' ? v['target-dir'] : undefined,
        cliPath,
      });
      if (format === 'json') {
        process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      } else {
        process.stdout.write(`evkh Doctor v${report.version} (${report.runtime} ${report.platform}/${report.arch})\n`);
        for (const c of report.checks) {
          process.stdout.write(`  [${c.ok ? 'PASS' : 'FAIL'}] ${c.name}: ${c.detail}\n`);
        }
      }
      if (!report.ok) process.exitCode = 1;
      return;
    }

    case 'stats': {
      const engine = makeEngine(true);
      const stats = engine.getStats();
      const events = engine.ledger.getEvents();
      const lifetime = loadLifetimeSummary(storeDir);
      const pricePerMtok =
        typeof v['price-per-mtok'] === 'string' ? resolvePricePerMtok(Number(v['price-per-mtok'])) : undefined;
      if (format === 'json') {
        process.stdout.write(JSON.stringify({ ...stats, lifetime }, null, 2) + '\n');
      } else {
        const useColor = shouldUseColor({
          color: v.color === true ? true : undefined,
          noColor: Boolean(v['no-color']),
          isTTY: Boolean(process.stdout.isTTY),
        });
        if (useColor) {
          process.stdout.write(renderStatsReceipt(stats, events, { color: true, pricePerMtok, lifetime }) + '\n');
        } else {
          process.stdout.write(renderDashboardText(stats, undefined, events, { pricePerMtok, lifetime }) + '\n');
        }
      }
      return;
    }

    case 'log': {
      const explicitLedger = typeof v['ledger-path'] === 'string' ? v['ledger-path'] : undefined;
      const { ledger, path: ledgerPath } = loadWorkspaceLedger(workspace, sessionId, storeDir, explicitLedger);
      const limitRaw = typeof v.limit === 'string' ? Number(v.limit) : 20;
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(500, Math.floor(limitRaw)) : 20;
      const events = ledger.getEvents().slice(-limit);
      const summary = ledger.summarize();
      const lifetime = loadLifetimeSummary(storeDir);
      const pricePerMtok =
        typeof v['price-per-mtok'] === 'string' ? resolvePricePerMtok(Number(v['price-per-mtok'])) : undefined;
      if (format === 'json') {
        process.stdout.write(JSON.stringify({ ledgerPath, events, summary, lifetime }, null, 2) + '\n');
        return;
      }
      if (events.length === 0) {
        process.stdout.write(`evkh log — no events recorded yet (${ledgerPath})\n`);
        return;
      }
      const useColor = shouldUseColor({
        color: v.color === true ? true : undefined,
        noColor: Boolean(v['no-color']),
        isTTY: Boolean(process.stdout.isTTY),
      });
      for (const ev of events) {
        if (useColor) {
          process.stdout.write(renderWatchEvent(ev, summary, { color: true, pricePerMtok, lifetime }) + '\n');
        } else {
          process.stdout.write(formatLiveEventRow(ev) + '\n');
        }
      }
      process.stdout.write(
        `${formatSessionStatusLine(
          summary,
          [...events].reverse().find(e => isFoldedCategory(e.category)),
          undefined,
          { color: useColor, pricePerMtok, lifetime },
        )}\n`,
      );
      return;
    }

    case 'statusline': {
      let wsDir = workspace;
      let sessId = sessionId;
      let ctxPct: number | undefined;
      const pricePerMtok =
        typeof v['price-per-mtok'] === 'string' ? resolvePricePerMtok(Number(v['price-per-mtok'])) : undefined;
      if (!(process.stdin as { isTTY?: boolean }).isTTY) {
        try {
          const raw = await readStdin();
          if (raw.trim()) {
            const payload = JSON.parse(raw) as {
              workspace?: { current_dir?: string; project_dir?: string };
              session_id?: string;
              context_window?: { used_percentage?: number };
            };
            if (typeof v.workspace !== 'string') {
              const fromPayload = payload.workspace?.current_dir ?? payload.workspace?.project_dir;
              if (typeof fromPayload === 'string' && fromPayload.trim()) wsDir = fromPayload.trim();
            }
            if (typeof v.session !== 'string' && typeof payload.session_id === 'string' && payload.session_id.trim()) {
              sessId = payload.session_id.trim();
            }
            if (typeof payload.context_window?.used_percentage === 'number') {
              ctxPct = payload.context_window.used_percentage;
            }
          }
        } catch {
          // Ignore malformed stdin JSON; fall back to CLI flags/defaults.
        }
      }
      const explicitLedger = typeof v['ledger-path'] === 'string' ? v['ledger-path'] : undefined;
      const { ledger } = loadWorkspaceLedger(wsDir, sessId, storeDir, explicitLedger);
      const summary = ledger.summarize();
      const events = ledger.getEvents();
      const lastFold = [...events].reverse().find(e => isFoldedCategory(e.category));
      const lifetime = loadLifetimeSummary(storeDir);
      const useColor = shouldUseColor({
        color: v.color === true ? true : undefined,
        noColor: Boolean(v['no-color']),
        isTTY: Boolean(process.stdout.isTTY),
      });
      process.stdout.write(
        formatSessionStatusLine(summary, lastFold, ctxPct, { color: useColor, pricePerMtok, lifetime }) + '\n',
      );
      return;
    }

    case 'watch': {
      const explicitLedger = typeof v['ledger-path'] === 'string' ? v['ledger-path'] : undefined;
      const { ledger: initialLedger, path: ledgerPath } = loadWorkspaceLedger(workspace, sessionId, storeDir, explicitLedger);
      // Use an in-memory ledger copy so watch never writes back to ledger.jsonl!
      const liveLedger = new AccountingLedger();
      for (const ev of initialLedger.getEvents()) liveLedger.record(ev);
      const intervalRaw = typeof v.interval === 'string' ? Number(v.interval) : 500;
      const intervalMs = Number.isFinite(intervalRaw) && intervalRaw >= 100 ? Math.floor(intervalRaw) : 500;
      const pricePerMtok =
        typeof v['price-per-mtok'] === 'string' ? resolvePricePerMtok(Number(v['price-per-mtok'])) : undefined;
      const useColor = shouldUseColor({
        color: v.color === true ? true : undefined,
        noColor: Boolean(v['no-color']),
        isTTY: Boolean(process.stdout.isTTY),
      });

      const initialSummary = liveLedger.summarize();
      const initialLifetime = loadLifetimeSummary(storeDir);
      let prevNetTok = Math.max(0, initialSummary.actual.estimatedNetSavedTokens);
      process.stdout.write(
        renderWatchBanner(ledgerPath, initialSummary, { color: useColor, pricePerMtok, lifetime: initialLifetime }) + '\n',
      );
      const existing = liveLedger.getEvents().slice(-5);
      for (const ev of existing) {
        process.stdout.write(
          renderWatchEvent(ev, initialSummary, { color: useColor, pricePerMtok, lifetime: initialLifetime }) + '\n',
        );
      }

      let offset = 0;
      let remainder = '';
      try {
        if (existsSync(ledgerPath)) offset = statSync(ledgerPath).size;
      } catch {
        offset = 0;
      }

      const timer = setInterval(() => {
        try {
          if (!existsSync(ledgerPath)) return;
          const size = statSync(ledgerPath).size;
          if (size < offset) {
            offset = 0;
            remainder = '';
          }
          if (size === offset) return;
          const delta = size - offset;
          const fd = openSync(ledgerPath, 'r');
          const buf = Buffer.alloc(delta);
          try {
            readSync(fd, buf, 0, delta, offset);
          } finally {
            closeSync(fd);
          }
          offset = size;
          const chunk = remainder + buf.toString('utf8');
          const lines = chunk.split('\n');
          remainder = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const parsed = JSON.parse(line) as
                | { kind: 'call'; event: AccountingEvent }
                | { kind: 'recovery'; event: RecoveryEvent };
              if (parsed.kind === 'call' && parsed.event) {
                liveLedger.record(parsed.event);
                const nextSummary = liveLedger.summarize();
                process.stdout.write(
                  renderWatchEvent(parsed.event, nextSummary, { color: useColor, pricePerMtok }) + '\n',
                );
                const nextNetTok = Math.max(0, nextSummary.actual.estimatedNetSavedTokens);
                const milestone = findCrossedMilestone(prevNetTok, nextNetTok);
                if (milestone) {
                  process.stdout.write(
                    renderMilestoneBanner(milestone, nextNetTok, { color: useColor, pricePerMtok }) + '\n',
                  );
                }
                prevNetTok = nextNetTok;
              } else if (parsed.kind === 'recovery' && parsed.event) {
                liveLedger.recordRecovery(parsed.event);
                prevNetTok = Math.max(0, liveLedger.summarize().actual.estimatedNetSavedTokens);
                process.stdout.write(renderRecoveryEvent(parsed.event, { color: useColor }) + '\n');
              }
            } catch {
              // Skip partial/malformed line.
            }
          }
        } catch {
          // Non-fatal poll error.
        }
      }, intervalMs);

      await new Promise<void>(resolve => {
        const stop = () => {
          clearInterval(timer);
          resolve();
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
      return;
    }

    case 'bench': {
      const report = await runBenchmarkSuite();
      const external = v['compare-external'] ? runExternalComparison(BENCH_FIXTURES) : undefined;
      if (format === 'json') {
        process.stdout.write(JSON.stringify(external ? { ...report, external } : report, null, 2) + '\n');
      } else if (format === 'html') {
        process.stdout.write(renderDashboardHtml(makeEngine(false).getStats(), report));
      } else {
        let md = formatBenchmarkMarkdown(report);
        if (external) {
          md += '\n\n## External competitor probe\n\n| Tool | Status | Fixtures | Avg reduction | Avg latency | Notes |\n| --- | --- | ---: | ---: | ---: | --- |\n';
          for (const t of external.tools) {
            md += `| ${t.name} | \`${t.status}\` | ${t.fixturesRun ?? 0} | ${t.avgReductionPct !== undefined ? `${t.avgReductionPct}%` : '—'} | ${t.avgLatencyMs !== undefined ? `${t.avgLatencyMs} ms` : '—'} | ${t.note} |\n`;
          }
        }
        process.stdout.write(md + '\n');
      }
      if (!report.allGatesPassed) process.exitCode = 1;
      return;
    }

    case 'eval-session': {
      const report = await runSessionEvaluation();
      if (format === 'json') {
        process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      } else {
        process.stdout.write(formatSessionEvalMarkdown(report) + '\n');
      }
      return;
    }

    case 'dashboard': {
      const engine = makeEngine(true);
      const stats = engine.getStats();
      const events = engine.ledger.getEvents();
      const lifetime = loadLifetimeSummary(storeDir);
      const bench = v['with-bench'] ? await runBenchmarkSuite() : undefined;
      const pricePerMtok =
        typeof v['price-per-mtok'] === 'string' ? resolvePricePerMtok(Number(v['price-per-mtok'])) : undefined;
      if (v.once || !v.port) {
        if (format === 'json') {
          process.stdout.write(JSON.stringify({ stats, lifetime, bench, events }, null, 2) + '\n');
        } else if (format === 'html') {
          // Embed up to 10 recent snapshot traces (capped ~200 KiB total) so static exports are inspectable.
          const embeddedTraces: Record<string, EmbeddedTracePayload> = {};
          let embeddedBytes = 0;
          const seen = new Set<string>();
          for (const ev of [...events].reverse()) {
            if (seen.size >= 10 || embeddedBytes >= 200_000) break;
            if (!ev.snapshotId || seen.has(ev.snapshotId)) continue;
            seen.add(ev.snapshotId);
            const trace = engine.store.readTrace(ev.snapshotId);
            const raw = trace ? engine.store.readRawText(ev.snapshotId) : undefined;
            if (!trace || !raw) continue;
            const estBytes = raw.text.length + trace.foldedOutput.length;
            if (embeddedBytes + estBytes > 200_000) continue;
            const allLines = raw.text ? raw.text.split('\n') : [];
            const maxLines = 1500;
            const truncatedLines = allLines.length > maxLines ? allLines.length - maxLines : 0;
            embeddedTraces[ev.snapshotId] = {
              lines: truncatedLines > 0 ? allLines.slice(0, maxLines) : allLines,
              trace,
              ...(truncatedLines > 0 ? { truncatedLines } : {}),
            };
            embeddedBytes += estBytes;
          }
          process.stdout.write(
            renderDashboardHtml(stats, bench, events, { live: false, pricePerMtok, embeddedTraces, lifetime }),
          );
        } else {
          process.stdout.write(renderDashboardText(stats, bench, events, { pricePerMtok, lifetime }) + '\n');
        }
        return;
      }
      const host = typeof v.host === 'string' ? v.host : '127.0.0.1';
      if (!isLoopbackHost(host)) {
        throw new Error(`Refusing to bind dashboard server to non-loopback host "${host}".`);
      }
      const port = Number(v.port);
      const { server, close } = createDashboardServer({
        host,
        workspaceRoot: resolveWorkspaceRoots([workspace])[0],
        sessionId,
        storeDir,
        ledgerPath: typeof v['ledger-path'] === 'string' ? v['ledger-path'] : undefined,
        bench,
        pricePerMtok,
      });
      server.listen(port, host, () => {
        process.stderr.write(`evkh dashboard listening on http://${host}:${port}\n`);
      });
      await new Promise<void>(resolve => {
        const stop = () => {
          close();
          resolve();
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
      return;
    }

    default:
      process.stderr.write(`Unknown command: ${cmd}\n\n${HELP}`);
      process.exitCode = 1;
  }
}

main().catch(err => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
