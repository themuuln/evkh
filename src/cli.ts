#!/usr/bin/env node
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { detectHarnesses, type HarnessId } from './adapters/detect.ts';
import {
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
import { EvkhEngine } from './core/pipeline.ts';
import type { FoldMode } from './core/types.ts';
import { renderDashboardHtml, renderDashboardText } from './dashboard/render.ts';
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
  install <harness>        Install MCP (and opt-in --with-hooks [--hook-mode assist|enforce])
  uninstall <harness>      Remove evkh config cleanly
  doctor                   Run environment and storage diagnostics
  stats                    Print separated accounting metrics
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
      'hook-mode': { type: 'string' },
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
          process.stdout.write(
            JSON.stringify(processAntigravityPreHook(payload, { mode: hookMode, workspaceRoots: [workspace] })) + '\n',
          );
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
        process.stdout.write(JSON.stringify(res) + '\n');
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
      if (format === 'json') process.stdout.write(JSON.stringify(stats, null, 2) + '\n');
      else process.stdout.write(renderDashboardText(stats) + '\n');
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
      const bench = v['with-bench'] ? await runBenchmarkSuite() : undefined;
      if (v.once || !v.port) {
        if (format === 'json') process.stdout.write(JSON.stringify({ stats, bench }, null, 2) + '\n');
        else if (format === 'html') process.stdout.write(renderDashboardHtml(stats, bench));
        else process.stdout.write(renderDashboardText(stats, bench) + '\n');
        return;
      }
      const host = typeof v.host === 'string' ? v.host : '127.0.0.1';
      if (!isLoopbackHost(host)) {
        throw new Error(`Refusing to bind dashboard server to non-loopback host "${host}".`);
      }
      const port = Number(v.port);
      const html = renderDashboardHtml(stats, bench);
      const server = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
      });
      server.listen(port, host, () => {
        process.stderr.write(`evkh dashboard listening on http://${host}:${port}\n`);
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
