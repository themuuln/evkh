import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { loadLifetimeSummary } from '../src/core/accounting.ts';
import { foldDetailed } from '../src/core/fold.ts';
import { EvkhEngine } from '../src/core/pipeline.ts';
import {
  estimateCompoundedImpact,
  findCrossedMilestone,
  formatContextWindowsSaved,
  formatEstUsd,
  formatExactNumber,
  formatFoldReport,
  formatPagesSkipped,
  formatSavingsBar,
  formatSessionStatusLine,
  formatTrophyCardText,
  resolvePricePerMtok,
  resolveSavingsTier,
} from '../src/core/report.ts';
import {
  renderMilestoneBanner,
  renderRecoveryEvent,
  renderStatsReceipt,
  renderWatchBanner,
  renderWatchEvent,
  shouldUseColor,
} from '../src/core/terminal-ui.ts';
import { renderDashboardHtml, renderDashboardText } from '../src/dashboard/render.ts';
import { createDashboardHandler } from '../src/dashboard/server.ts';
import { EvkhMcpServer } from '../src/mcp/server.ts';

function dispatch(
  handleRequest: (req: any, res: any) => void,
  method: string,
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise(resolve => {
    const req = new PassThrough() as any;
    req.method = method;
    req.url = url;
    req.headers = { host: '127.0.0.1:8742', ...headers };

    const res = new PassThrough() as any;
    const resHeaders: Record<string, unknown> = {};
    const chunks: Buffer[] = [];
    res.statusCode = 200;
    res.writeHead = (code: number, h?: Record<string, unknown>) => {
      res.statusCode = code;
      if (h) Object.assign(resHeaders, h);
      return res;
    };
    res.setHeader = (k: string, v: unknown) => {
      resHeaders[k.toLowerCase()] = v;
      return res;
    };
    res.write = (chunk: string | Buffer) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
      return true;
    };
    res.end = (chunk?: string | Buffer) => {
      if (chunk) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
      resolve({
        status: res.statusCode,
        headers: resHeaders,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      return res;
    };

    handleRequest(req, res);
    req.end();
  });
}

describe('dopamine savings UX, compounded impact, fold traces, terminal HUD, and live dashboard inspector', () => {
  let ws: string;
  let ws2: string;
  let storeDir: string;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'evkh-ui-ws-'));
    ws2 = mkdtempSync(join(tmpdir(), 'evkh-ui-ws2-'));
    storeDir = mkdtempSync(join(tmpdir(), 'evkh-ui-store-'));
  });

  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
    rmSync(ws2, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  });

  it('formats bars, exact counts, pages, tiers, compounded multi-turn math, milestones, and trophy cards', () => {
    assert.equal(formatSavingsBar(0, 8), '░░░░░░░░');
    assert.equal(formatSavingsBar(50, 8), '████░░░░');
    assert.equal(formatSavingsBar(100, 8), '████████');
    assert.equal(formatExactNumber(482640), '482,640');
    assert.equal(formatPagesSkipped(3500), '~10 pages');

    const t0 = resolveSavingsTier(500);
    assert.equal(t0.name, 'Folder');
    assert.equal(t0.nextName, 'Context Trimmer');
    assert.equal(t0.progressPct, 5);
    const t3 = resolveSavingsTier(1_000_000);
    assert.equal(t3.name, 'Million-Token Master');
    const tMax = resolveSavingsTier(9_000_000);
    assert.equal(tMax.name, 'Context Legend');
    assert.equal(tMax.progressPct, 100);

    const impact = estimateCompoundedImpact(10_000, { turns: 20, cacheHitRate: 0.5, pricePerMtok: 3 });
    assert.equal(impact.tokenReadsAvoided, 200_000);
    assert.equal(impact.effectiveMultiplier, 11.45);
    assert.ok(impact.compoundedUsd > impact.singlePassUsd);

    assert.equal(resolvePricePerMtok(0), 0);
    assert.equal(resolvePricePerMtok(15), 15);
    assert.equal(resolvePricePerMtok(-5), 3);

    assert.equal(formatEstUsd(100, 3), undefined);
    assert.equal(formatEstUsd(1000, 3), '~$0.003');
    assert.equal(formatEstUsd(10000, 3), '~$0.03');
    assert.equal(formatEstUsd(100000, 0), undefined);

    assert.equal(formatContextWindowsSaved(0), '0×');
    assert.equal(formatContextWindowsSaved(500), '<0.01×');
    assert.equal(formatContextWindowsSaved(50_000), '0.25×');
    assert.equal(formatContextWindowsSaved(400_000), '2×');

    assert.equal(findCrossedMilestone(0, 500), undefined);
    assert.equal(findCrossedMilestone(900, 1200), 1000);
    assert.equal(findCrossedMilestone(800, 12_000), 10_000);
    assert.equal(findCrossedMilestone(12_000, 14_000), undefined);

    const rep = formatFoldReport({
      tool: 'bash',
      originalChars: 6900,
      outputChars: 2100,
      estimatedOriginalTokens: 1725,
      estimatedOutputTokens: 525,
      cutLines: 210,
      snapshotId: 'deadbeef12345678',
      folded: true,
      pricePerMtok: 3,
    });
    assert.match(rep, /\[██████░░\]/);
    assert.match(rep, /\(~\$0\.004 est\. @ \$3\/M\)/);
    assert.doesNotMatch(rep, /\u001b\[/);
  });

  it('aggregates cross-workspace lifetime totals and generates trophy cards honestly', async () => {
    const e1 = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'default', persistLedger: true });
    const e2 = new EvkhEngine({ workspaceRoots: [ws2], storeDir, sessionId: 'sess-b', persistLedger: true });

    const big1 =
      Array.from({ length: 140 }, (_, i) => `INFO repo1 row ${i}: routine noisy log line padding`).join('\n') +
      '\nERROR fail1\nexit code 1';
    const big2 =
      Array.from({ length: 180 }, (_, i) => `INFO repo2 row ${i}: routine noisy log line padding`).join('\n') +
      '\nERROR fail2\nexit code 1';

    await e1.processText(big1, { tool: 'bash', query: 'fail1', exitCode: 1 });
    await e2.processText(big2, { tool: 'bash', query: 'fail2', exitCode: 1 });

    const lt = loadLifetimeSummary(storeDir);
    assert.equal(lt.workspacesCount, 2);
    assert.equal(lt.sessionsCount, 2);
    assert.equal(lt.totalFolds, 2);
    assert.ok(lt.netSavedTokens > 1000);
    assert.ok(lt.totalLinesCut > 200);
    assert.equal(lt.activeDays, 1);
    assert.equal(lt.projectedAnnualTokens, lt.avgDailyTokens * 250);

    const card = formatTrophyCardText(e1.getStats(), lt, { pricePerMtok: 3, turns: 20 });
    assert.match(card, /All-Time/);
    assert.match(card, /Token-reads avoided \(20t\)/);
    assert.match(card, /not provider-billed usage/);

    // Statusline shows all-time when lifetime > current session
    const statusWithLt = formatSessionStatusLine(e1.getStats(), undefined, 40, {
      color: true,
      pricePerMtok: 3,
      lifetime: lt,
    });
    assert.match(statusWithLt, /all-time:/);
  });

  it('produces per-line fold traces for lexical and deterministic folds and cleans them up with snapshots', async () => {
    const plainLines = Array.from(
      { length: 90 },
      (_, i) => `item row ${i}: ${i === 45 ? 'uniqueTraceNeedle' : 'ordinary routine message payload'}`,
    ).join('\n');
    const lex = foldDetailed(plainLines, { tool: 'read', query: 'uniqueTraceNeedle' });
    assert.equal(lex.folded, true);
    assert.ok(lex.trace);
    assert.equal(lex.trace.reasons.length, 90);
    assert.equal(
      lex.trace.counts.score + lex.trace.counts.structure + lex.trace.counts.context + lex.trace.counts.cut,
      90,
    );
    assert.ok(lex.trace.counts.cut > 0);
    assert.ok(Array.isArray(lex.trace.scores) && lex.trace.scores.length === 90);

    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'default', persistLedger: true });
    const logLines =
      Array.from({ length: 120 }, (_, i) => `2026-12-21T01:00:${String(i % 60).padStart(2, '0')}Z INFO routine ${i}`).join('\n') +
      '\n2026-12-21T01:02:00Z ERROR traceBoomFailure\nexit code 1';
    const folded = await engine.processText(logLines, { tool: 'bash', query: 'traceBoomFailure', exitCode: 1 });
    assert.equal(folded.folded, true);
    assert.equal((folded as { trace?: unknown }).trace, undefined, 'processText must strip trace from returned FoldResult');
    assert.ok(folded.snapshotId);

    const sidecarPath = join(engine.store.blobsDir, `${folded.snapshotId}.trace.json`);
    assert.equal(existsSync(sidecarPath), true);
    const saved = engine.store.readTrace(folded.snapshotId);
    assert.ok(saved);
    assert.equal(saved.snapshotId, folded.snapshotId);
    assert.equal(saved.reasons.length, saved.originalLines);
    assert.equal(saved.foldedOutput, folded.output);

    // Ensure MCP never leaks trace arrays into tool JSON
    const server = new EvkhMcpServer(engine);
    const mcpResp = await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'evkh_fold', arguments: { text: logLines, tool: 'bash', query: 'traceBoomFailure' } },
    });
    const payload = JSON.parse(((mcpResp?.result as any)?.content?.[0]?.text ?? '{}') as string);
    assert.equal('trace' in payload, false);

    // Deleting snapshot must also clean up its .trace.json sidecar
    assert.equal(engine.store.delete(folded.snapshotId), true);
    assert.equal(existsSync(sidecarPath), false);
    assert.equal(engine.store.readTrace(folded.snapshotId), undefined);
  });

  it('renders ANSI terminal HUD, colored statusline, milestones, and stats receipt', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'default', persistLedger: true });
    const big =
      Array.from({ length: 160 }, (_, i) => `INFO row ${i}: repetitive verbose log entry padding for test`).join('\n') +
      '\nERROR hudBoom\nexit code 1';
    await engine.processText(big, { tool: 'bash', query: 'hudBoom', exitCode: 1 });
    const stats = engine.getStats();
    const events = engine.ledger.getEvents();
    const lifetime = loadLifetimeSummary(storeDir);

    assert.equal(shouldUseColor({ noColor: true, color: true }), false);
    assert.equal(shouldUseColor({ color: true, isTTY: false }), true);

    const statusAnsi = formatSessionStatusLine(stats, events[0], 55, { color: true, pricePerMtok: 3, lifetime });
    assert.match(statusAnsi, /\u001b\[/);
    assert.match(statusAnsi, /evkh/);
    assert.match(statusAnsi, /ctx 55%/);

    const banner = renderWatchBanner('/tmp/ledger.jsonl', stats, { color: true, pricePerMtok: 3, lifetime });
    assert.match(banner, /evkh watch/);
    assert.match(banner, /all-time/);
    assert.match(banner, /reads @ 20t/);
    assert.match(banner, /evkh dashboard --port 8742/);

    const row = renderWatchEvent(events[0], stats, { color: true, pricePerMtok: 3, lifetime });
    assert.match(row, /\[bash\]/);
    assert.match(row, /session net:/);
    assert.match(row, /reads avoided @ 20t/);

    const rec = renderRecoveryEvent(
      {
        timestamp: Date.now(),
        workspaceId: 'w',
        sessionId: 's',
        snapshotId: 'abcdef1234567890',
        recoveredChars: 800,
        estimatedRecoveredTokens: 200,
        stale: false,
      },
      { color: true },
    );
    assert.match(rec, /evkh_expand/);

    const ms = renderMilestoneBanner(50_000, 52_000, { color: true, pricePerMtok: 3 });
    assert.match(ms, /MILESTONE/);
    assert.match(ms, /50,000/);

    const receipt = renderStatsReceipt(stats, events, { color: true, pricePerMtok: 3, lifetime });
    assert.match(receipt, /All-Time Impact & Savings Receipt/);
    assert.match(receipt, /Reads @20t:/);
    assert.match(receipt, /Biggest folds/);
    assert.match(receipt, /not provider-billed/);

    const txtDash = renderDashboardText(stats, undefined, events, { pricePerMtok: 3, lifetime });
    assert.match(txtDash, /All-time lifetime:/);
    assert.match(txtDash, /Multi-turn impact/);
    assert.match(txtDash, /Est\. value saved:/);
    assert.match(txtDash, /Context reclaimed:/);
    assert.match(txtDash, /Top folds:/);
  });

  it('dispatches live dashboard HTML, /api/state, /api/snapshot/:id, origin guard, and SSE /events in-process', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir, sessionId: 'default', persistLedger: true });
    const filePath = join(ws, 'app.ts');
    const fileLines = Array.from({ length: 120 }, (_, i) => `export const v${i} = ${i === 60 ? '"inspectorNeedle"' : i};`);
    writeFileSync(filePath, fileLines.join('\n'), 'utf8');

    const first = await engine.readFile('app.ts', { query: 'inspectorNeedle' });
    assert.equal(first.folded, true);
    assert.ok(first.snapshotId);

    const outline = await engine.outlineFile('app.ts', { query: 'v60' });
    assert.ok(outline.snapshotId);

    const lifetime = loadLifetimeSummary(storeDir);

    // Static HTML includes All-Time Hero, Tier bar, Multi-Turn Simulator, Copy Card, and Spotlight Modal
    const staticHtml = renderDashboardHtml(engine.getStats(), undefined, engine.ledger.getEvents(), {
      live: false,
      lifetime,
      embeddedTraces: {
        [first.snapshotId]: {
          lines: fileLines,
          trace: engine.store.readTrace(first.snapshotId)!,
        },
      },
    });
    assert.match(staticHtml, /est\. tokens saved all-time/);
    assert.match(staticHtml, /Multi-Turn &amp; Annual Impact Simulator/);
    assert.match(staticHtml, /Copy Savings Card/);
    assert.match(staticHtml, /Spotlight Fold Inspector/);
    assert.match(staticHtml, /What the model saw/);
    assert.match(staticHtml, /--bg: #09090b/);
    assert.match(staticHtml, /evkh · local context folding/);

    const { handleRequest, close } = createDashboardHandler({
      host: '127.0.0.1',
      workspaceRoot: ws,
      sessionId: 'default',
      storeDir,
      pricePerMtok: 3,
    });

    try {
      // Cross-origin rejection
      const evil = await dispatch(handleRequest, 'GET', '/api/state', { origin: 'https://evil.example' });
      assert.equal(evil.status, 403);

      // GET /
      const home = await dispatch(handleRequest, 'GET', '/');
      assert.equal(home.status, 200);
      assert.match(home.body, /Live SSE/);
      assert.match(home.body, /hero-odometer/);
      assert.match(home.body, /Spotlight Fold Inspector/);

      // GET /api/state
      const state = await dispatch(handleRequest, 'GET', '/api/state');
      assert.equal(state.status, 200);
      const stateJson = JSON.parse(state.body);
      assert.ok(stateJson.stats.totalCalls >= 2);
      assert.ok(stateJson.lifetime && stateJson.lifetime.totalFolds >= 1);

      // GET /api/snapshot/:id (real trace)
      const snap = await dispatch(handleRequest, 'GET', `/api/snapshot/${first.snapshotId}`);
      assert.equal(snap.status, 200);
      const snapJson = JSON.parse(snap.body);
      assert.equal(snapJson.lines.length, 120);
      assert.equal(snapJson.trace.snapshotId, first.snapshotId);
      assert.ok(snapJson.trace.counts.cut > 0);

      // GET /api/snapshot/:id (synthesized fallback trace when .trace.json absent)
      if (!engine.store.readTrace(outline.snapshotId)) {
        const fb = await dispatch(handleRequest, 'GET', `/api/snapshot/${outline.snapshotId}`);
        assert.equal(fb.status, 200);
        const fbJson = JSON.parse(fb.body);
        assert.equal(fbJson.trace.snapshotId, outline.snapshotId);
        assert.equal(fbJson.trace.counts.structure, fbJson.lines.length);
      }

      // Invalid & missing IDs
      const bad = await dispatch(handleRequest, 'GET', '/api/snapshot/not-a-valid-id');
      assert.equal(bad.status, 400);
      const missing = await dispatch(handleRequest, 'GET', '/api/snapshot/0000000000000000');
      assert.equal(missing.status, 404);

      // SSE /events streams fold event with both summary and lifetime
      const reqSse = new PassThrough() as any;
      reqSse.method = 'GET';
      reqSse.url = '/events';
      reqSse.headers = { host: '127.0.0.1:8742' };

      const resSse = new PassThrough() as any;
      resSse.statusCode = 200;
      resSse.writeHead = (code: number) => {
        resSse.statusCode = code;
        return resSse;
      };

      const ssePromise = new Promise<string>((resolve, reject) => {
        let buf = '';
        const timer = setTimeout(() => reject(new Error(`SSE timeout; got: ${buf}`)), 3000);
        resSse.write = (chunk: string | Buffer) => {
          buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
          if (buf.includes('event: fold')) {
            clearTimeout(timer);
            resolve(buf);
          }
          return true;
        };
        resSse.end = () => resSse;
      });

      handleRequest(reqSse, resSse);
      const logText =
        Array.from({ length: 100 }, (_, i) => `INFO sse row ${i}: normal line`).join('\n') +
        '\nERROR sseBoom\nexit code 1';
      await engine.processText(logText, { tool: 'bash', query: 'sseBoom', exitCode: 1 });

      const sseData = await ssePromise;
      reqSse.emit('close');
      assert.match(sseData, /event: fold/);
      assert.match(sseData, /"tool":"bash"/);
      assert.match(sseData, /"lifetime":/);
    } finally {
      close();
    }
  });
});
