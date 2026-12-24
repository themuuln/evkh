declare namespace NodeJS {
  interface Timeout {
    unref(): this;
    ref(): this;
    hasRef(): boolean;
    [Symbol.toPrimitive](): number;
  }

  interface CpuUsage {
    user: number;
    system: number;
  }

  interface MemoryUsage {
    rss: number;
    heapTotal: number;
    heapUsed: number;
    external: number;
    arrayBuffers: number;
  }

  interface ProcessEnv {
    [key: string]: string | undefined;
  }

  interface ReadableStream {
    setEncoding(encoding: string): this;
    on(event: string, listener: (...args: any[]) => void): this;
    once(event: string, listener: (...args: any[]) => void): this;
    removeListener(event: string, listener: (...args: any[]) => void): this;
    resume(): this;
    pause(): this;
    read(): any;
    pipe<T>(dest: T): T;
    destroy(err?: Error): this;
    [Symbol.asyncIterator](): AsyncIterableIterator<string | Buffer>;
  }

  interface WritableStream {
    write(chunk: string | Uint8Array, cb?: (err?: Error | null) => void): boolean;
    end(chunk?: string | Uint8Array, cb?: () => void): this;
    on(event: string, listener: (...args: any[]) => void): this;
    once(event: string, listener: (...args: any[]) => void): this;
    destroy(err?: Error): this;
  }

  interface Process {
    argv: string[];
    env: ProcessEnv;
    platform: string;
    arch: string;
    version: string;
    versions: Record<string, string | undefined>;
    pid: number;
    execPath: string;
    exitCode?: number | string;
    stdin: ReadableStream;
    stdout: WritableStream & { isTTY?: boolean };
    stderr: WritableStream & { isTTY?: boolean };
    cwd(): string;
    chdir(dir: string): void;
    exit(code?: number): never;
    kill(pid: number, signal?: string | number): boolean;
    cpuUsage(previousValue?: CpuUsage): CpuUsage;
    memoryUsage(): MemoryUsage;
    uptime(): number;
    on(event: string, listener: (...args: any[]) => void): this;
    once(event: string, listener: (...args: any[]) => void): this;
    off(event: string, listener: (...args: any[]) => void): this;
  }
}

declare const process: NodeJS.Process;

interface Buffer extends Uint8Array {
  toString(encoding?: string, start?: number, end?: number): string;
  equals(other: Uint8Array): boolean;
  subarray(start?: number, end?: number): Buffer;
  indexOf(value: string | number | Uint8Array, byteOffset?: number): number;
  includes(value: string | number | Uint8Array, byteOffset?: number): boolean;
  readUInt8(offset: number): number;
}

interface BufferConstructor {
  from(value: string, encoding?: string): Buffer;
  from(value: ArrayLike<number> | Uint8Array | ArrayBuffer): Buffer;
  alloc(size: number, fill?: number | string): Buffer;
  allocUnsafe(size: number): Buffer;
  concat(list: ReadonlyArray<Uint8Array>, totalLength?: number): Buffer;
  byteLength(string: string | Uint8Array, encoding?: string): number;
  isBuffer(obj: unknown): obj is Buffer;
}

declare const Buffer: BufferConstructor;

declare function setTimeout(callback: (...args: any[]) => void, ms?: number, ...args: any[]): NodeJS.Timeout;
declare function clearTimeout(timeoutId: NodeJS.Timeout | undefined | number): void;
declare function setInterval(callback: (...args: any[]) => void, ms?: number, ...args: any[]): NodeJS.Timeout;
declare function clearInterval(intervalId: NodeJS.Timeout | undefined | number): void;

declare module 'node:fs' {
  export interface Stats {
    size: number;
    mtimeMs: number;
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
    mode: number;
  }
  export interface Dirent {
    name: string;
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  }
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function readFileSync(path: string): Buffer;
  export function writeFileSync(path: string, data: string | Uint8Array, options?: string | { encoding?: string; mode?: number }): void;
  export function appendFileSync(path: string, data: string | Uint8Array, options?: string | { encoding?: string; mode?: number }): void;
  export function mkdirSync(path: string, options?: { recursive?: boolean; mode?: number }): string | undefined;
  export function readdirSync(path: string): string[];
  export function readdirSync(path: string, options: { withFileTypes: true }): Dirent[];
  export function statSync(path: string): Stats;
  export function lstatSync(path: string): Stats;
  export function realpathSync(path: string): string;
  export function renameSync(oldPath: string, newPath: string): void;
  export function unlinkSync(path: string): void;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function chmodSync(path: string, mode: number): void;
  export function symlinkSync(target: string, path: string, type?: string): void;
  export function mkdtempSync(prefix: string): string;
  export function accessSync(path: string, mode?: number): void;
  export function openSync(path: string, flags: string, mode?: number): number;
  export function readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null): number;
  export function closeSync(fd: number): void;
  export const constants: { R_OK: number; W_OK: number; X_OK: number; F_OK: number };
}

declare module 'node:fs/promises' {
  import type { Stats } from 'node:fs';
  export function readFile(path: string, encoding: 'utf8'): Promise<string>;
  export function readFile(path: string): Promise<Buffer>;
  export function writeFile(path: string, data: string | Uint8Array, options?: { encoding?: string; mode?: number }): Promise<void>;
  export function appendFile(path: string, data: string | Uint8Array, options?: { encoding?: string; mode?: number }): Promise<void>;
  export function mkdir(path: string, options?: { recursive?: boolean; mode?: number }): Promise<string | undefined>;
  export function mkdtemp(prefix: string): Promise<string>;
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  export function stat(path: string): Promise<Stats>;
  export function readdir(path: string): Promise<string[]>;
  export function rename(oldPath: string, newPath: string): Promise<void>;
  export function unlink(path: string): Promise<void>;
}

declare module 'node:path' {
  export const sep: string;
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
  export function dirname(p: string): string;
  export function basename(p: string, suffix?: string): string;
  export function extname(p: string): string;
  export function relative(from: string, to: string): string;
  export function isAbsolute(p: string): boolean;
  export function normalize(p: string): string;
}

declare module 'node:os' {
  export function homedir(): string;
  export function tmpdir(): string;
  export function cpus(): Array<{ model: string; speed: number }>;
  export function totalmem(): number;
  export function freemem(): number;
  export function platform(): string;
  export function arch(): string;
}

declare module 'node:crypto' {
  export interface Hash {
    update(data: string | Uint8Array): Hash;
    digest(encoding: 'hex' | 'base64'): string;
    digest(): Buffer;
  }
  export function createHash(algorithm: string): Hash;
  export function randomBytes(size: number): Buffer;
  export function randomUUID(): string;
}

declare module 'node:zlib' {
  /** Absent before Node 22.15. */
  export const zstdCompressSync: ((data: string | Uint8Array) => Buffer) | undefined;
  /** Absent before Node 22.15. */
  export const zstdDecompressSync:
    | ((data: Uint8Array, options?: { maxOutputLength?: number }) => Buffer)
    | undefined;
}

declare module 'node:readline' {
  export interface Interface {
    on(event: 'line', listener: (line: string) => void): this;
    on(event: 'close', listener: () => void): this;
    on(event: string, listener: (...args: any[]) => void): this;
    close(): void;
  }
  export function createInterface(options: {
    input: NodeJS.ReadableStream;
    output?: NodeJS.WritableStream;
    terminal?: boolean;
    crlfDelay?: number;
  }): Interface;
}

declare module 'node:child_process' {
  export interface ChildProcess {
    stdin: NodeJS.WritableStream;
    stdout: NodeJS.ReadableStream;
    stderr: NodeJS.ReadableStream;
    pid?: number;
    exitCode: number | null;
    killed: boolean;
    on(event: string, listener: (...args: any[]) => void): this;
    once(event: string, listener: (...args: any[]) => void): this;
    kill(signal?: string | number): boolean;
  }
  export function spawn(
    command: string,
    args?: ReadonlyArray<string>,
    options?: {
      cwd?: string;
      env?: NodeJS.ProcessEnv;
      stdio?: unknown;
      shell?: boolean;
    },
  ): ChildProcess;
  export function spawnSync(
    command: string,
    args?: ReadonlyArray<string>,
    options?: {
      cwd?: string;
      env?: NodeJS.ProcessEnv;
      encoding?: 'utf8';
      input?: string | Uint8Array;
      timeout?: number;
      maxBuffer?: number;
    },
  ): {
    status: number | null;
    signal: string | null;
    stdout: string;
    stderr: string;
    error?: Error;
  };
}

declare module 'node:http' {
  export interface IncomingMessage extends NodeJS.ReadableStream {
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string };
  }
  export interface ServerResponse extends NodeJS.WritableStream {
    statusCode: number;
    headersSent: boolean;
    writableEnded: boolean;
    setHeader(name: string, value: string | number | ReadonlyArray<string>): this;
    getHeader(name: string): string | number | string[] | undefined;
    writeHead(statusCode: number, headers?: Record<string, string | number | ReadonlyArray<string>>): this;
    end(chunk?: string | Uint8Array, cb?: () => void): this;
  }
  export interface AddressInfo {
    address: string;
    family: string;
    port: number;
  }
  export interface Server {
    listen(port: number, host?: string, callback?: () => void): this;
    close(callback?: (err?: Error) => void): this;
    address(): AddressInfo | string | null;
    on(event: string, listener: (...args: any[]) => void): this;
    emit(event: string, ...args: any[]): boolean;
  }
  export function createServer(
    requestListener?: (req: IncomingMessage, res: ServerResponse) => void,
  ): Server;
}

declare module 'node:stream' {
  export class PassThrough {
    writableEnded: boolean;
    destroyed: boolean;
    headers: Record<string, string | string[] | undefined>;
    method?: string;
    url?: string;
    statusCode: number;
    headersSent: boolean;
    constructor();
    write(chunk: string | Uint8Array): boolean;
    end(chunk?: string | Uint8Array): this;
    on(event: string, listener: (...args: any[]) => void): this;
    once(event: string, listener: (...args: any[]) => void): this;
    removeListener(event: string, listener: (...args: any[]) => void): this;
    setEncoding(encoding: string): this;
    read(): any;
    destroy(err?: Error): this;
    setHeader(name: string, value: string | number | ReadonlyArray<string>): this;
    getHeader(name: string): string | number | string[] | undefined;
    writeHead(statusCode: number, headers?: Record<string, string | number | ReadonlyArray<string>>): this;
  }
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string;
  export function pathToFileURL(path: string): URL;
}

declare module 'node:util' {
  export interface ParseArgsOptionConfig {
    type: 'boolean' | 'string';
    short?: string;
    multiple?: boolean;
    default?: boolean | string | string[];
  }
  export function parseArgs(config: {
    args?: string[];
    options?: Record<string, ParseArgsOptionConfig>;
    allowPositionals?: boolean;
    strict?: boolean;
  }): {
    values: Record<string, string | boolean | Array<string | boolean> | undefined>;
    positionals: string[];
  };
}

declare module 'node:test' {
  export interface TestContext {
    test(name: string, fn: (t: TestContext) => void | Promise<void>): Promise<void>;
    diagnostic(msg: string): void;
  }
  export function describe(name: string, fn: () => void | Promise<void>): void;
  export function it(name: string, fn: (t: TestContext) => void | Promise<void>): void;
  export function test(name: string, fn: (t: TestContext) => void | Promise<void>): void;
  export function beforeEach(fn: () => void | Promise<void>): void;
  export function afterEach(fn: () => void | Promise<void>): void;
  export function before(fn: () => void | Promise<void>): void;
  export function after(fn: () => void | Promise<void>): void;
}

declare module 'node:assert/strict' {
  export function ok(value: unknown, message?: string | Error): asserts value;
  export function equal<T>(actual: T, expected: T, message?: string | Error): void;
  export function notEqual<T>(actual: T, expected: T, message?: string | Error): void;
  export function strictEqual<T>(actual: T, expected: T, message?: string | Error): void;
  export function deepEqual<T>(actual: T, expected: T, message?: string | Error): void;
  export function deepStrictEqual<T>(actual: T, expected: T, message?: string | Error): void;
  export function match(value: string, regExp: RegExp, message?: string | Error): void;
  export function doesNotMatch(value: string, regExp: RegExp, message?: string | Error): void;
  export function throws(fn: () => unknown, error?: RegExp | (new (...args: any[]) => Error) | ((err: unknown) => boolean), message?: string): void;
  export function rejects(fn: (() => Promise<unknown>) | Promise<unknown>, error?: RegExp | (new (...args: any[]) => Error) | ((err: unknown) => boolean), message?: string): Promise<void>;
  export function fail(message?: string | Error): never;
  const assertDefault: {
    ok: typeof ok;
    equal: typeof equal;
    notEqual: typeof notEqual;
    strictEqual: typeof strictEqual;
    deepEqual: typeof deepEqual;
    deepStrictEqual: typeof deepStrictEqual;
    match: typeof match;
    doesNotMatch: typeof doesNotMatch;
    throws: typeof throws;
    rejects: typeof rejects;
    fail: typeof fail;
  };
  export default assertDefault;
}
