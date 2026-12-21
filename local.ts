import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type {
  EvkhCallContext,
  EvkhHealth,
  EvkhHttpClient,
  SpotlightCallContext,
  SpotlightHealth,
  SpotlightHttpClient,
  ThinkingLevel,
} from './src/core/types.ts';

export type {
  EvkhCallContext,
  EvkhHealth,
  EvkhHttpClient,
  SpotlightCallContext,
  SpotlightHealth,
  SpotlightHttpClient,
  ThinkingLevel,
};

export const runtime = join(homedir(), '.local/share/omp-spotlight');
export const source = join(homedir(), '.omp/spotlight');
type Reply = { scores: number[][]; tokens: number; ms: number; baseline?: string };

export interface EvkhClientOptions {
  url?: string;
  thinking?: ThinkingLevel;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** @deprecated Use EvkhClientOptions */
export type SpotlightClientOptions = EvkhClientOptions;

function buildHttpClient(defaultUrl: string, options: EvkhClientOptions = {}): EvkhHttpClient {
  const rawUrl = options.url ?? defaultUrl;
  const url = rawUrl.replace(/\/+$/, '');
  const baseUrl = url.replace(/\/v1\/(?:score|spotlight)$/, '');
  const defaultThinking = options.thinking ?? 'med';
  const timeoutMs = options.timeoutMs ?? 1500;
  const fetchImpl = options.fetchImpl ?? fetch;
  let closed = false;

  return {
    url,
    async health(): Promise<EvkhHealth | undefined> {
      if (closed) return undefined;
      try {
        const res = await fetchImpl(`${baseUrl}/health`, {
          method: 'GET',
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return undefined;
        const json = (await res.json()) as Partial<EvkhHealth>;
        if (typeof json !== 'object' || json === null || typeof json.backend !== 'string') return undefined;
        return {
          ok: json.ok !== false,
          backend: json.backend,
          model: typeof json.model === 'string' ? json.model : 'unknown',
          requests: typeof json.requests === 'number' ? json.requests : 0,
          p50_ms: typeof json.p50_ms === 'number' ? json.p50_ms : null,
          p95_ms: typeof json.p95_ms === 'number' ? json.p95_ms : null,
          rss_bytes: typeof json.rss_bytes === 'number' ? json.rss_bytes : undefined,
          cache_entries: typeof json.cache_entries === 'number' ? json.cache_entries : undefined,
          uptime_s: typeof json.uptime_s === 'number' ? json.uptime_s : undefined,
        };
      } catch {
        return undefined;
      }
    },
    async rank(
      items: string[],
      context: EvkhCallContext,
      thinking: ThinkingLevel = defaultThinking,
    ) {
      if (closed || !Array.isArray(items) || items.length === 0) return undefined;
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items, context, thinking }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return undefined;
        const json = (await res.json()) as {
          scores?: unknown;
          backend?: unknown;
          model?: unknown;
          cached?: unknown;
          ms?: unknown;
        };
        if (
          !Array.isArray(json.scores) ||
          json.scores.length !== items.length ||
          !json.scores.every((v): v is number => typeof v === 'number' && Number.isFinite(v))
        ) {
          return undefined;
        }
        return {
          scores: json.scores,
          backend: typeof json.backend === 'string' ? json.backend : undefined,
          model: typeof json.model === 'string' ? json.model : undefined,
          cached: typeof json.cached === 'boolean' ? json.cached : undefined,
          ms: typeof json.ms === 'number' ? json.ms : undefined,
        };
      } catch {
        return undefined;
      }
    },
    close() {
      closed = true;
    },
  };
}

/**
 * HTTP client for the local loopback evkh server (default /v1/score).
 */
export function evkhClient(options: EvkhClientOptions = {}): EvkhHttpClient {
  const defaultUrl =
    process.env.EVKH_URL ?? process.env.SPOTLIGHT_URL ?? 'http://127.0.0.1:8741/v1/score';
  return buildHttpClient(defaultUrl, options);
}

/**
 * OMP-compatible HTTP client alias (defaults to /v1/spotlight).
 * Never falls back to a hardcoded private remote address.
 */
export function spotlightClient(options: SpotlightClientOptions = {}): SpotlightHttpClient {
  const defaultUrl =
    process.env.EVKH_URL ?? process.env.SPOTLIGHT_URL ?? 'http://127.0.0.1:8741/v1/spotlight';
  return buildHttpClient(defaultUrl, options);
}

export function localWorker(model: string, timeout = 300) {
  const child = spawn(join(runtime, 'env/bin/python'), ['-u', join(source, 'score.py'), model], {
    cwd: runtime,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: {
      ...process.env,
      HF_HUB_OFFLINE: '1',
      OMP_NUM_THREADS: '1',
      OPENBLAS_NUM_THREADS: '1',
      MKL_NUM_THREADS: '1',
      VECLIB_MAXIMUM_THREADS: '1',
      TOKENIZERS_PARALLELISM: 'false',
    },
  });
  const lines = createInterface({ input: child.stdout });
  const cache = new Map<string, Reply>();
  let pending: ((result?: Reply) => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    pending?.();
    pending = undefined;
    cache.clear();
    child.kill();
  }

  child.on('error', close);
  child.stdin.on('error', close);
  lines.on('close', close);
  lines.on('line', (line: string) => {
    try {
      const reply = JSON.parse(line) as Reply;
      clearTimeout(timer);
      pending?.(reply);
      pending = undefined;
      timer = setTimeout(close, 60000).unref();
    } catch {
      close();
    }
  });

  return {
    close,
    get closed() {
      return closed;
    },
    async request(text: string, query: string, head: string, budget?: number) {
      if (closed) return;
      const body = JSON.stringify({ text, query, head, budget });
      const key = createHash('sha256').update(body).digest('hex');
      const cached = cache.get(key);
      if (cached) return cached;
      if (pending) return;
      const { promise, resolve } = Promise.withResolvers<Reply | undefined>();
      pending = resolve;
      clearTimeout(timer);
      timer = setTimeout(close, timeout);
      child.stdin.write(body + '\n');
      const reply = await promise;
      if (!reply) return;
      if (head === 'count') return Number.isSafeInteger(reply.tokens) ? reply : undefined;
      if (!Array.isArray(reply.scores)) return;
      const rows =
        head === 'context' || head === 'all' ? reply.scores : [reply.scores as unknown as number[]];
      const n = text.split('\n').length;
      if (
        rows.length !== (head === 'context' ? 12 : head === 'all' ? 5 : 1) ||
        !rows.every(row => Array.isArray(row) && row.length === n && row.every(Number.isFinite))
      ) {
        return;
      }
      const result = { ...reply, scores: rows };
      if (cache.size >= 4) cache.delete(cache.keys().next().value!);
      cache.set(key, result);
      return result;
    },
  };
}

export function contextual(rows: number[][], heads: number[][]) {
  return rows.map((row, i) => {
    const result = row.slice();
    for (const head of heads) result.push(head[i], Math.max(head[i - 1] ?? -4, head[i + 1] ?? -4));
    return result;
  });
}
