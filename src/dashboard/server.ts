import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { BenchmarkReport } from '../bench/suite.ts';
import { AccountingLedger, loadLifetimeSummary } from '../core/accounting.ts';
import { resolveWorkspaceRoots } from '../core/security.ts';
import { SnapshotStore } from '../core/store.ts';
import { estimateTokens } from '../core/tokenizer.ts';
import type { AccountingEvent, FoldTrace, RecoveryEvent } from '../core/types.ts';
import { isLoopbackHost } from '../server/http.ts';
import { renderDashboardHtml } from './render.ts';

const MAX_SNAPSHOT_LINES = 8000;
const SSE_POLL_MS = 400;
const SSE_KEEPALIVE_MS = 15_000;
const SNAPSHOT_ID_RE = /^[a-f0-9]{12,64}$/;

export interface DashboardServerOptions {
  host?: string;
  workspaceRoot: string;
  sessionId?: string;
  storeDir?: string;
  ledgerPath?: string;
  bench?: BenchmarkReport;
  pricePerMtok?: number;
}

function isAllowedOrigin(req: IncomingMessage): boolean {
  const rawOrigin = req.headers.origin;
  const origin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function resolveLedgerPath(store: SnapshotStore, explicit?: string): string {
  if (explicit) return explicit;
  return join(store.sessionDir, 'ledger.jsonl');
}

function loadFreshLedger(store: SnapshotStore, explicit?: string): { ledger: AccountingLedger; path: string } {
  const path = resolveLedgerPath(store, explicit);
  return { ledger: new AccountingLedger(path), path };
}

function synthesizeFallbackTrace(
  snapshotId: string,
  text: string,
  meta: { tool?: string; sourcePath?: string; contentType: string; createdAt: number },
): FoldTrace {
  const lines = text ? text.split('\n') : [];
  const estTok = estimateTokens(text);
  return {
    version: 1,
    snapshotId,
    tool: meta.tool || meta.contentType || 'read',
    category: 'unranked_bypass',
    sourcePath: meta.sourcePath,
    originalChars: text.length,
    outputChars: text.length,
    estimatedOriginalTokens: estTok,
    estimatedOutputTokens: estTok,
    originalLines: lines.length,
    outputLines: lines.length,
    budgetTargetChars: text.length,
    budgetUsedChars: text.length,
    cutoff: 0,
    counts: { score: 0, structure: lines.length, context: 0, cut: 0 },
    reasons: '2'.repeat(lines.length),
    foldedOutput: '[No fold trace sidecar recorded for this snapshot — showing full verbatim snapshot]\n' + text.slice(0, 6000),
    createdAt: meta.createdAt,
  };
}

export function createDashboardHandler(options: DashboardServerOptions): {
  handleRequest: (req: IncomingMessage, res: ServerResponse) => void;
  close: () => void;
} {
  const host = options.host ?? '127.0.0.1';
  if (!isLoopbackHost(host)) {
    throw new Error(`Refusing to bind dashboard server to non-loopback host "${host}".`);
  }

  const canonicalRoot = resolveWorkspaceRoots([options.workspaceRoot])[0];
  const store = new SnapshotStore({
    storeDir: options.storeDir,
    workspaceRoot: canonicalRoot,
    sessionId: options.sessionId ?? 'default',
  });
  const ledgerPath = resolveLedgerPath(store, options.ledgerPath);
  const sseClients = new Set<ServerResponse>();

  // In-memory ledger copy for SSE tailing — never writes back to ledger.jsonl.
  const initialLedger = new AccountingLedger(ledgerPath);
  const liveLedger = new AccountingLedger();
  for (const ev of initialLedger.getEvents()) liveLedger.record(ev);

  let offset = 0;
  let remainder = '';
  try {
    if (existsSync(ledgerPath)) offset = statSync(ledgerPath).size;
  } catch {
    offset = 0;
  }

  const broadcast = (eventName: string, data: unknown): void => {
    const chunk = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(chunk);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const pollTimer = setInterval(() => {
    if (sseClients.size === 0) return;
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
            const lifetime = loadLifetimeSummary(options.storeDir);
            broadcast('fold', { event: parsed.event, summary: liveLedger.summarize(), lifetime });
          } else if (parsed.kind === 'recovery' && parsed.event) {
            liveLedger.recordRecovery(parsed.event);
            const lifetime = loadLifetimeSummary(options.storeDir);
            broadcast('recovery', { event: parsed.event, summary: liveLedger.summarize(), lifetime });
          }
        } catch {
          // Skip malformed/partial line.
        }
      }
    } catch {
      // Non-fatal tail error.
    }
  }, SSE_POLL_MS);
  pollTimer.unref?.();

  const keepaliveTimer = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(': keepalive\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, SSE_KEEPALIVE_MS);
  keepaliveTimer.unref?.();

  const handleRequest = (req: IncomingMessage, res: ServerResponse): void => {
    if (!isAllowedOrigin(req)) {
      sendJson(res, 403, { error: 'Forbidden cross-origin request' });
      return;
    }

    const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host || host}`);
    const pathname = reqUrl.pathname;

    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    if (pathname === '/') {
      const { ledger } = loadFreshLedger(store, options.ledgerPath);
      const lifetime = loadLifetimeSummary(options.storeDir);
      const html = renderDashboardHtml(ledger.summarize(), options.bench, ledger.getEvents(), {
        live: true,
        pricePerMtok: options.pricePerMtok,
        lifetime,
      });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    if (pathname === '/api/state') {
      const { ledger } = loadFreshLedger(store, options.ledgerPath);
      const lifetime = loadLifetimeSummary(options.storeDir);
      sendJson(res, 200, {
        stats: ledger.summarize(),
        lifetime,
        events: ledger.getEvents(),
        bench: options.bench,
        pricePerMtok: options.pricePerMtok,
      });
      return;
    }

    if (pathname.startsWith('/api/snapshot/')) {
      const id = decodeURIComponent(pathname.slice('/api/snapshot/'.length));
      if (!SNAPSHOT_ID_RE.test(id)) {
        sendJson(res, 400, { error: 'Invalid snapshot id format' });
        return;
      }
      const raw = store.readRawText(id);
      if (!raw) {
        sendJson(res, 404, { error: 'Snapshot not found or expired' });
        return;
      }
      const allLines = raw.text ? raw.text.split('\n') : [];
      const truncatedLines = allLines.length > MAX_SNAPSHOT_LINES ? allLines.length - MAX_SNAPSHOT_LINES : 0;
      const lines = truncatedLines > 0 ? allLines.slice(0, MAX_SNAPSHOT_LINES) : allLines;
      const trace = store.readTrace(id) ?? synthesizeFallbackTrace(id, raw.text, raw.meta);
      sendJson(res, 200, {
        lines,
        trace,
        ...(truncatedLines > 0 ? { truncatedLines } : {}),
      });
      return;
    }

    if (pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  };

  const close = (): void => {
    clearInterval(pollTimer);
    clearInterval(keepaliveTimer);
    for (const res of sseClients) {
      try {
        res.end();
      } catch {
        // Ignore already-closed stream.
      }
    }
    sseClients.clear();
  };

  return { handleRequest, close };
}

export function createDashboardServer(options: DashboardServerOptions): { server: Server; close: () => void } {
  const handler = createDashboardHandler(options);
  const server = createServer(handler.handleRequest);
  const close = (): void => {
    handler.close();
    server.close();
  };
  return { server, close };
}
