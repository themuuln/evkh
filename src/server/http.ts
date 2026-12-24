import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import * as zlib from 'node:zlib';
import { Semaphore, SemaphoreLimitError, percentile } from '../core/limits.ts';
import type { EvkhEngine } from '../core/pipeline.ts';
import type { EvkhCallContext } from '../core/types.ts';
import { EVKH_VERSION } from '../version.ts';

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
}

const LOOPBACK_ORIGIN_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

export interface HttpServerState {
  startedAt: number;
  requests: number;
  latenciesMs: number[];
  semaphore: Semaphore;
}

export function createHttpState(maxConcurrency = 8): HttpServerState {
  return {
    startedAt: Date.now(),
    requests: 0,
    latenciesMs: [],
    semaphore: new Semaphore(maxConcurrency, 16),
  };
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

function readJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_BODY_BYTES,
): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;

    const finish = (res: { ok: true; data: unknown } | { ok: false; status: number; error: string }) => {
      if (done) return;
      done = true;
      resolve(res);
    };

    req.on('data', (chunk: string | Buffer) => {
      if (done) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buf.length;
      if (total > maxBytes) {
        finish({ ok: false, status: 413, error: `Request body exceeds ${maxBytes} bytes.` });
        req.destroy?.();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (done) return;
      let bytes: Buffer = Buffer.concat(chunks);
      const encoding = req.headers?.['content-encoding'];
      if (encoding && encoding !== 'identity') {
        // zstd needs Node 22.15+; older runtimes answer 415 and the client falls back.
        if (encoding !== 'zstd' || typeof zlib.zstdDecompressSync !== 'function') {
          finish({ ok: false, status: 415, error: `Unsupported Content-Encoding: ${encoding}` });
          return;
        }
        try {
          bytes = zlib.zstdDecompressSync(bytes, { maxOutputLength: maxBytes });
        } catch (err) {
          const tooLarge = err instanceof Error && 'code' in err && err.code === 'ERR_BUFFER_TOO_LARGE';
          finish(
            tooLarge
              ? { ok: false, status: 413, error: `Request body exceeds ${maxBytes} bytes.` }
              : { ok: false, status: 400, error: 'Invalid zstd body.' },
          );
          return;
        }
      }
      const raw = bytes.toString('utf8');
      if (!raw.trim()) {
        finish({ ok: false, status: 400, error: 'Empty JSON body.' });
        return;
      }
      try {
        finish({ ok: true, data: JSON.parse(raw) });
      } catch {
        finish({ ok: false, status: 400, error: 'Invalid JSON body.' });
      }
    });

    req.on('error', err => {
      finish({ ok: false, status: 400, error: err instanceof Error ? err.message : 'Request stream error.' });
    });
  });
}

function buildQuestionsFromContext(context: EvkhCallContext): string[] {
  const qs: string[] = [];
  if (context.intent && context.intent.trim()) qs.push(context.intent.trim());
  if (context.task && context.task.trim() && context.task.trim() !== context.intent?.trim()) {
    qs.push(context.task.trim());
  }
  if (context.said && context.said.trim()) qs.push(context.said.trim());
  return qs.length ? qs : [''];
}

export async function handleHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  engine: EvkhEngine,
  state: HttpServerState,
): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  const rawUrl = req.url ?? '/';
  const pathname = rawUrl.split('?')[0];

  // Block cross-origin browser requests (CSRF / DNS-rebinding defense for local server).
  const originHeader = req.headers?.origin;
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  if (typeof origin === 'string' && origin.trim() && !LOOPBACK_ORIGIN_RE.test(origin.trim())) {
    writeJson(res, 403, { error: 'Forbidden cross-origin request.' });
    return;
  }

  if (pathname === '/health') {
    if (method !== 'GET') {
      writeJson(res, 405, { error: 'Method not allowed' });
      return;
    }
    writeJson(res, 200, {
      ok: true,
      version: EVKH_VERSION,
      backend: engine.scorer.mode,
      model: engine.scorer.mode === 'hybrid' ? 'hybrid-bm25-neural' : 'line-gbdt',
      requests: state.requests,
      p50_ms: state.latenciesMs.length ? Number(percentile(state.latenciesMs, 50).toFixed(2)) : null,
      p95_ms: state.latenciesMs.length ? Number(percentile(state.latenciesMs, 95).toFixed(2)) : null,
      rss_bytes: process.memoryUsage().rss,
      cache_entries: engine.scorer.cacheSize,
      uptime_s: Number(((Date.now() - state.startedAt) / 1000).toFixed(1)),
    });
    return;
  }

  if (pathname === '/metrics') {
    if (method !== 'GET') {
      writeJson(res, 405, { error: 'Method not allowed' });
      return;
    }
    writeJson(res, 200, {
      ok: true,
      version: EVKH_VERSION,
      http: {
        requests: state.requests,
        p50_ms: state.latenciesMs.length ? Number(percentile(state.latenciesMs, 50).toFixed(2)) : null,
        p95_ms: state.latenciesMs.length ? Number(percentile(state.latenciesMs, 95).toFixed(2)) : null,
        cache_entries: engine.scorer.cacheSize,
        uptime_s: Number(((Date.now() - state.startedAt) / 1000).toFixed(1)),
      },
      accounting: engine.getStats(),
    });
    return;
  }

  if (pathname === '/v1/score' || pathname === '/v1/spotlight') {
    if (method === 'GET') {
      writeJson(res, 200, {
        ok: true,
        version: EVKH_VERSION,
        backend: engine.scorer.mode,
        model: engine.scorer.mode === 'hybrid' ? 'hybrid-bm25-neural' : 'line-gbdt',
        mode: engine.mode,
      });
      return;
    }
    if (method !== 'POST') {
      writeJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    const body = await readJsonBody(req);
    if (!body.ok) {
      writeJson(res, body.status, { error: body.error });
      return;
    }
    const payload = body.data as Record<string, unknown>;
    if (
      !payload ||
      typeof payload !== 'object' ||
      !Array.isArray(payload.items) ||
      !payload.items.every(i => typeof i === 'string')
    ) {
      writeJson(res, 400, { error: 'Expected JSON object with string array "items".' });
      return;
    }

    const items = payload.items as string[];
    const hasContext = payload.context && typeof payload.context === 'object' && !Array.isArray(payload.context);
    const keyed =
      payload.questions && typeof payload.questions === 'object' && !Array.isArray(payload.questions)
        ? Object.entries(payload.questions)
        : undefined;
    const questionList = keyed ? keyed.map(([, q]) => q) : payload.questions;
    const hasQuestions =
      Array.isArray(questionList) &&
      (!keyed || keyed.length > 0) &&
      questionList.every((q): q is string => typeof q === 'string');

    if (!hasContext && !hasQuestions) {
      writeJson(res, 400, {
        error:
          'Expected "questions" (string[] or { id: string }) or "context" ({ task, intent?, said?, source? }).',
      });
      return;
    }

    const start = performance.now();
    try {
      const result = await state.semaphore.run(async () => {
        const questions = hasQuestions
          ? (questionList as string[])
          : buildQuestionsFromContext(payload.context as EvkhCallContext);
        const source =
          typeof payload.source === 'string'
            ? payload.source
            : hasContext
              ? (payload.context as EvkhCallContext).source
              : undefined;
        return engine.scoreItems(items, questions, source);
      }, 2000);

      const ms = Number((performance.now() - start).toFixed(2));
      state.requests++;
      state.latenciesMs.push(ms);
      if (state.latenciesMs.length > 500) state.latenciesMs.shift();

      if (keyed) {
        writeJson(res, 200, {
          answers: Object.fromEntries(keyed.map(([id], i) => [id, { scores: result.scores[i] }])),
          usage: { input_tokens: result.tokens },
          backend: result.backend,
          ms,
          cached: result.cached,
          fallback: result.fallback,
        });
      } else if (hasContext && !hasQuestions) {
        writeJson(res, 200, {
          scores: result.itemScores,
          backend: result.backend,
          model: result.backend === 'hybrid' ? 'hybrid-bm25-neural' : 'line-gbdt',
          tokens: result.tokens,
          ms,
          cached: result.cached,
          fallback: result.fallback,
        });
      } else {
        writeJson(res, 200, {
          scores: result.scores,
          item_scores: result.itemScores,
          backend: result.backend,
          model: result.backend === 'hybrid' ? 'hybrid-bm25-neural' : 'line-gbdt',
          tokens: result.tokens,
          ms,
          cached: result.cached,
          fallback: result.fallback,
        });
      }
    } catch (err) {
      if (err instanceof SemaphoreLimitError) {
        writeJson(res, 429, { error: err.message });
      } else {
        writeJson(res, 500, { error: err instanceof Error ? err.message : 'Internal server error' });
      }
    }
    return;
  }

  if (pathname === '/v1/fold') {
    if (method !== 'POST') {
      writeJson(res, 405, { error: 'Method not allowed' });
      return;
    }
    const body = await readJsonBody(req);
    if (!body.ok) {
      writeJson(res, body.status, { error: body.error });
      return;
    }
    const payload = body.data as Record<string, unknown>;
    if (!payload || typeof payload !== 'object' || typeof payload.text !== 'string') {
      writeJson(res, 400, { error: 'Expected JSON object with string "text".' });
      return;
    }
    try {
      const folded = await state.semaphore.run(
        () =>
          engine.processText(payload.text as string, {
            query: typeof payload.query === 'string' ? payload.query : undefined,
            tool: typeof payload.tool === 'string' ? payload.tool : undefined,
            mode:
              payload.mode === 'conservative' || payload.mode === 'balanced' || payload.mode === 'aggressive'
                ? payload.mode
                : undefined,
            budget: typeof payload.budget === 'number' ? payload.budget : undefined,
            exitCode: typeof payload.exit_code === 'number' ? payload.exit_code : undefined,
            sourcePath: typeof payload.source_path === 'string' ? payload.source_path : undefined,
            stablePrefixLines:
              typeof payload.stable_prefix_lines === 'number' ? payload.stable_prefix_lines : undefined,
          }),
        2000,
      );
      state.requests++;
      writeJson(res, 200, folded);
    } catch (err) {
      if (err instanceof SemaphoreLimitError) {
        writeJson(res, 429, { error: err.message });
      } else {
        writeJson(res, 500, { error: err instanceof Error ? err.message : 'Internal server error' });
      }
    }
    return;
  }

  writeJson(res, 404, { error: `Not found: ${pathname}` });
}

export interface CreateHttpServerOptions {
  engine: EvkhEngine;
  host?: string;
  port?: number;
  allowNonLoopback?: boolean;
  maxConcurrency?: number;
}

export function createEvkhHttpServer(options: CreateHttpServerOptions): {
  server: Server;
  host: string;
  port: number;
  state: HttpServerState;
} {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 8741;
  if (!options.allowNonLoopback && !isLoopbackHost(host)) {
    throw new Error(
      `Refusing to bind evkh HTTP server to non-loopback host "${host}". Pass allowNonLoopback: true only if you intentionally manage network access and authentication.`,
    );
  }
  const state = createHttpState(options.maxConcurrency ?? 8);
  const server = createServer((req, res) => {
    void handleHttpRequest(req, res, options.engine, state);
  });
  return { server, host, port, state };
}

/** @deprecated Use createEvkhHttpServer */
export { createEvkhHttpServer as createSpotlightHttpServer };
