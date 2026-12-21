export class SemaphoreLimitError extends Error {
  readonly code: 'queue_full' | 'timeout';
  constructor(code: 'queue_full' | 'timeout', message: string) {
    super(message);
    this.name = 'SemaphoreLimitError';
    this.code = code;
  }
}

interface Waiter {
  grant: () => void;
  cancel: (err: Error) => void;
  timer?: NodeJS.Timeout;
}

export class Semaphore {
  private active = 0;
  private readonly maxConcurrency: number;
  private readonly maxQueue: number;
  private readonly queue: Waiter[] = [];

  constructor(maxConcurrency: number, maxQueue = 16) {
    this.maxConcurrency = Math.max(1, Math.floor(maxConcurrency));
    this.maxQueue = Math.max(0, Math.floor(maxQueue));
  }

  get inFlight(): number {
    return this.active;
  }

  get queued(): number {
    return this.queue.length;
  }

  async run<T>(fn: () => Promise<T> | T, timeoutMs = 5000): Promise<T> {
    await this.acquire(timeoutMs);
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(timeoutMs: number): Promise<void> {
    if (this.active < this.maxConcurrency) {
      this.active++;
      return Promise.resolve();
    }
    if (this.queue.length >= this.maxQueue) {
      return Promise.reject(
        new SemaphoreLimitError('queue_full', `Concurrency limit (${this.maxConcurrency}) and queue (${this.maxQueue}) saturated`),
      );
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        grant: () => {
          if (waiter.timer) clearTimeout(waiter.timer);
          resolve();
        },
        cancel: err => {
          if (waiter.timer) clearTimeout(waiter.timer);
          reject(err);
        },
      };
      if (timeoutMs > 0) {
        waiter.timer = setTimeout(() => {
          const idx = this.queue.indexOf(waiter);
          if (idx !== -1) this.queue.splice(idx, 1);
          waiter.cancel(new SemaphoreLimitError('timeout', `Timed out waiting for concurrency slot after ${timeoutMs}ms`));
        }, timeoutMs);
        waiter.timer.unref?.();
      }
      this.queue.push(waiter);
    });
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) {
      next.grant();
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }
}

export class LruCache<K, V> {
  private readonly maxEntries: number;
  private readonly map = new Map<K, V>();
  hits = 0;
  misses = 0;

  constructor(maxEntries = 128) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  get size(): number {
    return this.map.size;
  }

  get(key: K): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) {
      this.misses++;
      return undefined;
    }
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, value);
    this.hits++;
    return value;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, value);
  }

  delete(key: K): boolean {
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

export interface ExecutionMeasurement<T> {
  value: T;
  latencyMs: number;
  cpuMs: number;
  rssBytes: number;
}

export async function measureExecution<T>(fn: () => Promise<T> | T): Promise<ExecutionMeasurement<T>> {
  const startWall = performance.now();
  const startCpu = process.cpuUsage();
  const value = await fn();
  const cpuDiff = process.cpuUsage(startCpu);
  const latencyMs = Math.max(0, performance.now() - startWall);
  const cpuMs = Math.max(0, (cpuDiff.user + cpuDiff.system) / 1000);
  const rssBytes = process.memoryUsage().rss;
  return { value, latencyMs, cpuMs, rssBytes };
}

export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}
