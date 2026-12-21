import { createInterface } from 'node:readline';
import type { EvkhEngine } from '../core/pipeline.ts';
import type { FoldMode } from '../core/types.ts';
import { EVKH_VERSION } from '../version.ts';

interface JsonRpcRequest {
  jsonrpc: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'evkh_read',
    description:
      'Read a workspace file with reversible context folding, incremental diff-on-reread, secret/binary blocking, and snapshot recovery references. Never executes shell commands.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute path inside the configured workspace root.' },
        query: { type: 'string', description: 'Optional intent or query to prioritize relevant lines.' },
        mode: { type: 'string', enum: ['conservative', 'balanced', 'aggressive'] },
        budget: { type: 'number', minimum: 0.15, maximum: 0.9, description: 'Target output fraction of original characters.' },
        full: { type: 'boolean', description: 'Bypass folding and incremental diff to return full file verbatim.' },
        stable_prefix_lines: { type: 'integer', minimum: 0, description: 'Lock leading lines untouched for prompt-cache stability.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'evkh_search',
    description:
      'Search workspace files (literal or regex) respecting root jail, symlink safety, secret exclusions, and budget folding. Marks truncated or filtered results explicitly as non-exhaustive.',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Literal text or regex pattern to search.' },
        query: { type: 'string', description: 'Optional ranking intent query.' },
        path: { type: 'string', description: 'Optional workspace-relative subdirectory or file to scope search.' },
        glob: { type: 'string', description: 'Optional glob filter (e.g. "**/*.ts").' },
        regex: { type: 'boolean' },
        case_sensitive: { type: 'boolean' },
        max_matches: { type: 'integer', minimum: 1, maximum: 2000 },
        mode: { type: 'string', enum: ['conservative', 'balanced', 'aggressive'] },
        budget: { type: 'number', minimum: 0.15, maximum: 0.9 },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
  },
  {
    name: 'evkh_expand',
    description:
      'Recover exact verbatim lines (1-based inclusive) from an immutable evkh snapshot. Explicitly reports expired, forbidden, corrupted, out-of-range, or stale snapshots.',
    inputSchema: {
      type: 'object',
      properties: {
        snapshot_id: { type: 'string', description: 'Snapshot identifier returned in an evkh header.' },
        start_line: { type: 'integer', minimum: 1 },
        end_line: { type: 'integer', minimum: 1 },
        reject_stale: { type: 'boolean', description: 'If true, fail when the underlying file changed on disk since snapshot.' },
      },
      required: ['snapshot_id', 'start_line', 'end_line'],
      additionalProperties: false,
    },
  },
  {
    name: 'evkh_search_artifacts',
    description:
      'Search previously stored workspace/session snapshots (BM25 or regex) without rerunning commands or rereading excluded lines.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        snapshot_id: { type: 'string' },
        regex: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'evkh_fold',
    description:
      'Deterministically fold arbitrary text (logs, builds, tests, diffs, JSON, code) while preserving diagnostics, exit status, truncation notices, and storing a recoverable snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        query: { type: 'string' },
        tool: { type: 'string' },
        mode: { type: 'string', enum: ['conservative', 'balanced', 'aggressive'] },
        budget: { type: 'number', minimum: 0.15, maximum: 0.9 },
        exit_code: { type: 'integer' },
        source_path: { type: 'string' },
        stable_prefix_lines: { type: 'integer', minimum: 0 },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'evkh_stats',
    description:
      'Report separated evkh accounting metrics (scored, deterministic, lexical, incremental, unranked_bypass, held_out, failed_bypass), actual net vs hypothetical savings, recovery rate, and resource usage.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'evkh_store_manage',
    description:
      'List, delete, prune expired entries, or clear the current workspace/session snapshot store.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'delete', 'prune', 'clear'] },
        snapshot_id: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'evkh_outline',
    description:
      'Extract structural code/document symbols (TS/JS, Python, Go, Rust, C-family, Markdown, JSON) with exact 1-based line ranges and save a snapshot for targeted evkh_expand reads.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute path inside the workspace root.' },
        query: { type: 'string', description: 'Optional symbol/intent query to rank symbols.' },
        max_depth: { type: 'integer', minimum: 0, maximum: 6 },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'evkh_symbol',
    description:
      'Cross-file workspace symbol definition and reference lookup (TS/JS, Python, Go, Rust, C-family, Markdown, JSON) respecting root jail, symlink safety, and secret exclusions. Saves snapshots for matched definitions for exact evkh_expand reads. Never executes shell commands.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Exact symbol identifier to find across workspace files.' },
        mode: { type: 'string', enum: ['all', 'definitions', 'references'] },
        path: { type: 'string', description: 'Optional workspace-relative subdirectory or file to scope search.' },
        glob: { type: 'string', description: 'Optional glob filter (e.g. "**/*.ts").' },
        case_sensitive: { type: 'boolean' },
        include_body: { type: 'boolean', description: 'Include verbatim definition body lines (capped by max_body_lines).' },
        max_body_lines: { type: 'integer', minimum: 1, maximum: 400 },
        max_results: { type: 'integer', minimum: 1, maximum: 500 },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
];

function toolJson(payload: unknown, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError,
  };
}

function withReportFirst<T extends { report?: string; trace?: unknown }>(payload: T): Omit<T, 'trace'> {
  const { trace: _trace, report, ...rest } = payload;
  if (!report) return rest as Omit<T, 'trace'>;
  return { report, ...rest } as Omit<T, 'trace'>;
}

function asMode(value: unknown): FoldMode | undefined {
  if (value === undefined) return undefined;
  if (value === 'conservative' || value === 'balanced' || value === 'aggressive') return value;
  throw new Error(`Invalid mode: ${String(value)}`);
}

export class EvkhMcpServer {
  private readonly engine: EvkhEngine;

  constructor(engine: EvkhEngine) {
    this.engine = engine;
  }

  async handleMessage(msg: JsonRpcRequest): Promise<JsonRpcResponse | undefined> {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: msg && 'id' in msg ? (msg.id ?? null) : null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
      };
    }

    const isNotification = msg.id === undefined;
    const id = msg.id ?? null;

    if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') {
      return undefined;
    }

    try {
      switch (msg.method) {
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: { name: 'evkh', version: EVKH_VERSION },
            },
          };

        case 'ping':
          return { jsonrpc: '2.0', id, result: {} };

        case 'tools/list':
          return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };

        case 'tools/call': {
          const params = msg.params ?? {};
          const name = params.name;
          const args = (params.arguments ?? {}) as Record<string, unknown>;
          if (typeof name !== 'string' || !name) {
            return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing tool name' } };
          }
          if (typeof args !== 'object' || args === null || Array.isArray(args)) {
            return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Tool arguments must be an object' } };
          }
          const result = await this.callTool(name, args);
          return isNotification ? undefined : { jsonrpc: '2.0', id, result };
        }

        default:
          if (isNotification) return undefined;
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${msg.method}` },
          };
      }
    } catch (err) {
      if (isNotification) return undefined;
      const code = err instanceof InvalidParamsError ? -32602 : -32603;
      return {
        jsonrpc: '2.0',
        id,
        error: { code, message: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  private async callTool(name: string, args: Record<string, unknown>) {
    try {
      switch (name) {
        case 'evkh_read': {
          if (typeof args.path !== 'string' || !args.path.trim()) {
            throw new InvalidParamsError('evkh_read requires non-empty string "path"');
          }
          const res = await this.engine.readFile(args.path, {
            query: typeof args.query === 'string' ? args.query : undefined,
            mode: asMode(args.mode),
            budget: typeof args.budget === 'number' ? args.budget : undefined,
            full: typeof args.full === 'boolean' ? args.full : undefined,
            stablePrefixLines:
              typeof args.stable_prefix_lines === 'number' ? args.stable_prefix_lines : undefined,
          });
          return toolJson(withReportFirst(res));
        }

        case 'evkh_search': {
          if (typeof args.pattern !== 'string' || !args.pattern.length) {
            throw new InvalidParamsError('evkh_search requires non-empty string "pattern"');
          }
          const res = await this.engine.searchWorkspace({
            pattern: args.pattern,
            query: typeof args.query === 'string' ? args.query : undefined,
            path: typeof args.path === 'string' ? args.path : undefined,
            glob: typeof args.glob === 'string' ? args.glob : undefined,
            regex: typeof args.regex === 'boolean' ? args.regex : undefined,
            caseSensitive: typeof args.case_sensitive === 'boolean' ? args.case_sensitive : undefined,
            maxMatches: typeof args.max_matches === 'number' ? args.max_matches : undefined,
            mode: asMode(args.mode),
            budget: typeof args.budget === 'number' ? args.budget : undefined,
          });
          return toolJson(withReportFirst(res));
        }

        case 'evkh_expand': {
          if (
            typeof args.snapshot_id !== 'string' ||
            typeof args.start_line !== 'number' ||
            typeof args.end_line !== 'number'
          ) {
            throw new InvalidParamsError('evkh_expand requires snapshot_id, start_line, and end_line');
          }
          const res = this.engine.expand(args.snapshot_id, args.start_line, args.end_line, {
            rejectStale: typeof args.reject_stale === 'boolean' ? args.reject_stale : undefined,
          });
          return toolJson(res, !res.ok);
        }

        case 'evkh_search_artifacts': {
          if (typeof args.query !== 'string' || !args.query.trim()) {
            throw new InvalidParamsError('evkh_search_artifacts requires non-empty string "query"');
          }
          const res = this.engine.searchArtifacts(args.query, {
            snapshotId: typeof args.snapshot_id === 'string' ? args.snapshot_id : undefined,
            regex: typeof args.regex === 'boolean' ? args.regex : undefined,
            limit: typeof args.limit === 'number' ? args.limit : undefined,
          });
          return toolJson(res);
        }

        case 'evkh_fold': {
          if (typeof args.text !== 'string') {
            throw new InvalidParamsError('evkh_fold requires string "text"');
          }
          const res = await this.engine.processText(args.text, {
            query: typeof args.query === 'string' ? args.query : undefined,
            tool: typeof args.tool === 'string' ? args.tool : undefined,
            mode: asMode(args.mode),
            budget: typeof args.budget === 'number' ? args.budget : undefined,
            exitCode: typeof args.exit_code === 'number' ? args.exit_code : undefined,
            sourcePath: typeof args.source_path === 'string' ? args.source_path : undefined,
            stablePrefixLines:
              typeof args.stable_prefix_lines === 'number' ? args.stable_prefix_lines : undefined,
          });
          return toolJson(withReportFirst(res));
        }

        case 'evkh_stats':
          return toolJson(this.engine.getStats());

        case 'evkh_store_manage': {
          const action = args.action;
          if (action !== 'list' && action !== 'delete' && action !== 'prune' && action !== 'clear') {
            throw new InvalidParamsError('action must be one of list, delete, prune, clear');
          }
          const res = this.engine.manageStore(
            action,
            typeof args.snapshot_id === 'string' ? args.snapshot_id : undefined,
          );
          return toolJson(res, !res.ok);
        }

        case 'evkh_outline': {
          if (typeof args.path !== 'string' || !args.path.trim()) {
            throw new InvalidParamsError('evkh_outline requires non-empty string "path"');
          }
          const res = await this.engine.outlineFile(args.path, {
            query: typeof args.query === 'string' ? args.query : undefined,
            maxDepth: typeof args.max_depth === 'number' ? args.max_depth : undefined,
          });
          return toolJson(withReportFirst(res));
        }

        case 'evkh_symbol': {
          if (typeof args.name !== 'string' || !args.name.trim()) {
            throw new InvalidParamsError('evkh_symbol requires non-empty string "name"');
          }
          const modeRaw = args.mode;
          if (modeRaw !== undefined && modeRaw !== 'all' && modeRaw !== 'definitions' && modeRaw !== 'references') {
            throw new InvalidParamsError('mode must be one of all, definitions, references');
          }
          const res = await this.engine.findSymbol({
            name: args.name,
            mode: modeRaw,
            path: typeof args.path === 'string' ? args.path : undefined,
            glob: typeof args.glob === 'string' ? args.glob : undefined,
            caseSensitive: typeof args.case_sensitive === 'boolean' ? args.case_sensitive : undefined,
            includeBody: typeof args.include_body === 'boolean' ? args.include_body : undefined,
            maxBodyLines: typeof args.max_body_lines === 'number' ? args.max_body_lines : undefined,
            maxResults: typeof args.max_results === 'number' ? args.max_results : undefined,
          });
          return toolJson(withReportFirst(res));
        }

        default:
          throw new InvalidParamsError(`Unknown tool: ${name}`);
      }
    } catch (err) {
      if (err instanceof InvalidParamsError) throw err;
      const code = (err as { code?: string })?.code;
      return toolJson(
        {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          code,
        },
        true,
      );
    }
  }
}

class InvalidParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidParamsError';
  }
}

/**
 * Run newline-delimited JSON-RPC 2.0 MCP server strictly over stdio.
 * Never writes logs or banners to stdout.
 */
export function serveMcpStdio(
  engine: EvkhEngine,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<void> {
  const server = new EvkhMcpServer(engine);
  const rl = createInterface({ input, crlfDelay: Infinity });
  let chain = Promise.resolve();

  return new Promise<void>(resolve => {
    rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      chain = chain.then(async () => {
        let parsed: JsonRpcRequest;
        try {
          parsed = JSON.parse(trimmed) as JsonRpcRequest;
        } catch {
          const errResp: JsonRpcResponse = {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' },
          };
          output.write(JSON.stringify(errResp) + '\n');
          return;
        }
        const reply = await server.handleMessage(parsed);
        if (reply !== undefined) {
          output.write(JSON.stringify(reply) + '\n');
        }
      });
    });

    rl.on('close', () => {
      chain.then(() => resolve());
    });
  });
}

/** @deprecated Use EvkhMcpServer */
export { EvkhMcpServer as SpotlightMcpServer };
