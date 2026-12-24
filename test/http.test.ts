import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import * as zlib from 'node:zlib';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { evkhClient, spotlightClient } from '../local.ts';
import { EvkhEngine } from '../src/core/pipeline.ts';
import {
  createEvkhHttpServer,
  createHttpState,
  handleHttpRequest,
  isLoopbackHost,
} from '../src/server/http.ts';

async function dispatch(
  engine: EvkhEngine,
  state: ReturnType<typeof createHttpState>,
  method: string,
  url: string,
  body?: string | Buffer,
  extraHeaders?: Record<string, string>,
): Promise<{ statusCode: number; headers: Record<string, unknown>; body: any }> {
  const req = new PassThrough();
  req.method = method;
  req.url = url;
  req.headers = {
    ...(body ? { 'content-type': 'application/json' } : {}),
    ...(extraHeaders ?? {}),
  };

  const res = new PassThrough();
  const headers: Record<string, unknown> = {};
  const chunks: Buffer[] = [];
  res.statusCode = 200;
  res.writeHead = (code: number, h?: Record<string, unknown>) => {
    res.statusCode = code;
    if (h) Object.assign(headers, h);
    return res;
  };
  res.setHeader = (name: string, val: unknown) => {
    headers[name.toLowerCase()] = val;
    return res;
  };
  res.getHeader = (name: string) => headers[name.toLowerCase()] as any;
  const origWrite = res.write.bind(res);
  res.write = (chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
    return origWrite(chunk);
  };
  const done = new Promise<void>(resolve => {
    const origEnd = res.end.bind(res);
    res.end = (chunk?: string | Uint8Array) => {
      if (chunk) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
      origEnd(chunk);
      resolve();
      return res;
    };
  });

  const handlerPromise = handleHttpRequest(req as any, res as any, engine, state);
  if (body !== undefined) req.end(body);
  else req.end();
  await Promise.all([handlerPromise, done]);

  const raw = Buffer.concat(chunks).toString('utf8');
  return { statusCode: res.statusCode, headers, body: raw ? JSON.parse(raw) : undefined };
}

describe('HTTP server contract & spotlightClient', () => {
  let ws: string;
  let storeDir: string;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'spotlight-http-ws-'));
    storeDir = mkdtempSync(join(tmpdir(), 'spotlight-http-store-'));
  });

  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  });

  it('enforces loopback host binding by default and binds 127.0.0.1:0 cleanly', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir });
    assert.equal(isLoopbackHost('127.0.0.1'), true);
    assert.equal(isLoopbackHost('localhost'), true);
    assert.equal(isLoopbackHost('::1'), true);
    assert.equal(isLoopbackHost('0.0.0.0'), false);

    assert.throws(() => createEvkhHttpServer({ engine, host: '0.0.0.0', port: 0 }), /Refusing to bind/);

    const { server } = createEvkhHttpServer({ engine, host: '127.0.0.1', port: 0 });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object' && addr.port > 0);
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('speaks the omp wire contract on /v1/spotlight, including zstd bodies', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir });
    const items = ['noise one', 'const targetToken = 1;', 'noise two'];
    const body = JSON.stringify({ items, state: { intent: 'targetToken' }, questions: { line: 'targetToken' } });
    const plain = await dispatch(engine, createHttpState(), 'POST', '/v1/spotlight', body);
    assert.equal(plain.statusCode, 200);
    const scores: number[] = plain.body.answers.line.scores;
    assert.equal(scores.length, items.length);
    assert.equal(scores.indexOf(Math.max(...scores)), 1);
    assert.ok(plain.body.usage.input_tokens > 0);

    if (typeof zlib.zstdCompressSync === 'function') {
      const headers = { 'content-encoding': 'zstd' };
      const packed = await dispatch(engine, createHttpState(), 'POST', '/v1/spotlight', zlib.zstdCompressSync(body), headers);
      assert.deepEqual(packed.body.answers, plain.body.answers);
      const bomb = zlib.zstdCompressSync(Buffer.alloc(3 * 1024 * 1024, 32));
      assert.equal((await dispatch(engine, createHttpState(), 'POST', '/v1/spotlight', bomb, headers)).statusCode, 413);
      assert.equal((await dispatch(engine, createHttpState(), 'POST', '/v1/spotlight', 'junk', headers)).statusCode, 400);
    }
    assert.equal(
      (await dispatch(engine, createHttpState(), 'POST', '/v1/spotlight', body, { 'content-encoding': 'br' })).statusCode,
      415,
    );
  });

  it('ranks through a spotlight server, masks secrets, and recovers after an outage', async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `row ${i} plain`);
    lines[150] = 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345';
    const sent: { items: string[]; questions: Record<string, string> }[] = [];
    let down = true;
    const engine = new EvkhEngine({
      workspaceRoots: [ws],
      storeDir,
      scorerMode: 'hybrid',
      scorerUrl: 'http://scorer.test/v1/spotlight',
      fetchImpl: (async (_url: string, init: RequestInit) => {
        if (down) return new Response('busy', { status: 503 });
        const req = JSON.parse(String(init.body)) as (typeof sent)[number];
        sent.push(req);
        return Response.json({ answers: { q0: { scores: req.items.map((_, i) => (i === 77 ? 1 : 0)) } } });
      }) as typeof fetch,
    });
    const failed = await engine.scoreItems(lines, ['which row matters']);
    assert.equal(failed.fallback, true);
    assert.match(failed.fallbackReason ?? '', /HTTP 503/);

    down = false;
    const ranked = await engine.scoreItems(lines, ['which row matters']);
    assert.equal(ranked.backend, 'hybrid');
    assert.equal(ranked.itemScores.indexOf(Math.max(...ranked.itemScores)), 77);
    assert.equal(sent[0].items.length, lines.length);
    assert.deepEqual(sent[0].questions, { q0: 'which row matters' });
    assert.equal(sent[0].items[150], '[REDACTED]');
  });

  it('serves GET/POST /v1/score and OMP alias /v1/spotlight (both shapes), /v1/fold, /health, /metrics, and error codes', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir });
    const state = createHttpState();

    const getScore = await dispatch(engine, state, 'GET', '/v1/score');
    assert.equal(getScore.statusCode, 200);
    assert.equal(getScore.body.ok, true);

    const getSp = await dispatch(engine, state, 'GET', '/v1/spotlight');
    assert.equal(getSp.statusCode, 200);
    assert.equal(getSp.body.ok, true);

    const items = ['alpha filler line', 'beta targetToken line', 'gamma routine line'];
    const scoreRes = await dispatch(
      engine,
      state,
      'POST',
      '/v1/score',
      JSON.stringify({ items, questions: ['targetToken'], source: 'read demo.ts' }),
    );
    assert.equal(scoreRes.statusCode, 200);
    assert.equal(scoreRes.body.scores.length, 1);
    assert.equal(scoreRes.body.scores[0].length, 3);
    assert.ok(scoreRes.body.scores[0][1] > scoreRes.body.scores[0][0]);
    assert.equal(scoreRes.body.cached, false);

    // Repeat identical request via OMP /v1/spotlight alias -> cached!
    const ompCached = await dispatch(
      engine,
      state,
      'POST',
      '/v1/spotlight',
      JSON.stringify({ items, questions: ['targetToken'], source: 'read demo.ts' }),
    );
    assert.equal(ompCached.statusCode, 200);
    assert.equal(ompCached.body.cached, true);

    // CallContext shape
    const ctxRes = await dispatch(
      engine,
      state,
      'POST',
      '/v1/spotlight',
      JSON.stringify({ items, context: { task: 'find targetToken', intent: 'targetToken' } }),
    );
    assert.equal(ctxRes.statusCode, 200);
    assert.equal(ctxRes.body.scores.length, 3);
    assert.ok(ctxRes.body.scores[1] > ctxRes.body.scores[0]);

    // Fold endpoint
    const foldBody = Array.from({ length: 80 }, (_, i) => `info row ${i}`).join('\n') + '\nERROR kaboom\nexit code 1';
    const foldRes = await dispatch(
      engine,
      state,
      'POST',
      '/v1/fold',
      JSON.stringify({ text: foldBody, tool: 'log', query: 'kaboom' }),
    );
    assert.equal(foldRes.statusCode, 200);
    assert.equal(foldRes.body.folded, true);
    assert.match(foldRes.body.output, /ERROR kaboom/);

    // Health & metrics
    const health = await dispatch(engine, state, 'GET', '/health');
    assert.equal(health.statusCode, 200);
    assert.equal(health.body.ok, true);
    assert.ok(health.body.requests >= 3);

    const metrics = await dispatch(engine, state, 'GET', '/metrics');
    assert.equal(metrics.statusCode, 200);
    assert.ok(metrics.body.accounting.totalCalls >= 1);

    // Error codes
    assert.equal((await dispatch(engine, state, 'POST', '/v1/spotlight', '{bad json')).statusCode, 400);
    assert.equal((await dispatch(engine, state, 'DELETE', '/health')).statusCode, 405);
    assert.equal((await dispatch(engine, state, 'GET', '/unknown')).statusCode, 404);
    assert.equal((await dispatch(engine, state, 'POST', '/v1/spotlight', 'x'.repeat(2 * 1024 * 1024 + 10))).statusCode, 413);
    assert.equal((await dispatch(engine, state, 'GET', '/health', undefined, { origin: 'https://evil.example' })).statusCode, 403);
    assert.equal((await dispatch(engine, state, 'GET', '/health', undefined, { origin: 'http://127.0.0.1:8741' })).statusCode, 200);
  });

  it('evkhClient defaults to /v1/score, spotlightClient alias defaults to /v1/spotlight, and both return undefined on errors', async () => {
    const defaultEvkh = evkhClient();
    assert.match(defaultEvkh.url, /^http:\/\/127\.0\.0\.1:8741\/v1\/score$/);
    const defaultClient = spotlightClient();
    assert.match(defaultClient.url, /^http:\/\/127\.0\.0\.1:8741\/v1\/spotlight$/);
    assert.doesNotMatch(defaultClient.url, /100\.91\.71\.27/);

    const mockClient = spotlightClient({
      url: 'http://127.0.0.1:8741/v1/spotlight',
      fetchImpl: async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.endsWith('/health')) {
          return new Response(JSON.stringify({ ok: true, backend: 'lexical', model: 'bm25', requests: 7, p50_ms: 1.2 }), { status: 200 });
        }
        return new Response(JSON.stringify({ scores: [0.1, 0.9, 0.2], backend: 'lexical', cached: true }), { status: 200 });
      },
    });
    const health = await mockClient.health();
    assert.equal(health?.requests, 7);
    const ranked = await mockClient.rank(['a', 'b', 'c'], { task: 'find b' });
    assert.deepEqual(ranked?.scores, [0.1, 0.9, 0.2]);
    assert.equal(ranked?.cached, true);

    const offlineClient = spotlightClient({
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    assert.equal(await offlineClient.health(), undefined);
    assert.equal(await offlineClient.rank(['a'], { task: 'x' }), undefined);
    offlineClient.close();
  });
});
