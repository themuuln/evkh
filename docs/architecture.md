# evkh Architecture

## Module Map

```text
src/
  version.ts             Package version constant (EVKH_VERSION + SPOTLIGHT_VERSION alias)
  index.ts               Public library exports (+ legacy Spotlight* aliases)
  cli.ts                 CLI entry point (#!/usr/bin/env node, dist/cli.js)
  core/
    types.ts             Shared strict TypeScript contracts
    tokenizer.ts         Unicode + camelCase + Mongolian suffix/vowel-elision/stopwords + Cyrillic/CJK token estimator
    limits.ts            Semaphore (concurrency + queue + timeout), LRU cache, timing
    fold.ts              Folding engine, diagnostic/diff/scope protection, anchored-header idempotency
    outline.ts             Multi-language structural symbol extractor (TS/JS, Py, Go, Rust, C, MD, JSON)
    symbols.ts             Cross-file workspace symbol definition & reference lookup
    semantic-lite.ts       Compact 11-domain clean-room engineering seed lexicon (MN↔EN, EN↔EN)
    index-store.ts         Auto-sharded bounded persistent inverted index (search-index/)
    router.ts              Content classifier (18 types incl. git/pkg/docker/k8s/terraform/gh/sql/cloud)
    parsers.ts             14 zero-inference deterministic parsers with exact line masks
    line-model.ts          Learned line ranking: per-line features + in-process gradient-boosted trees
    line-model-data.ts     Generated tree thresholds and leaf values (no text)
    scorer.ts              Line-model scoring, BM25 for multi-line passages, neural shortlister
    security.ts            Workspace root jail, symlink escape, ReDoS regex guard, full-text secret/binary guards
    store.ts               File-locked workspace/session immutable SHA-256 snapshot store + tombstones + index
    incremental.ts         LCS unified diff generator & unchanged/diff-on-reread handler
    artifacts.ts           Inverted-index BM25, regex & cross-lingual search across snapshots
    accounting.ts          Separated ledger (actual gross/net vs hypothetical shadow/holdout)
    pipeline.ts            EvkhEngine orchestrating the 4-step pipeline, outlineFile & findSymbol
  mcp/
    server.ts              JSON-RPC 2.0 stdio MCP server (9 safe tools, no shell exec)
  server/
    http.ts                Loopback-only HTTP server (/v1/score + OMP /v1/spotlight alias)
  adapters/
    detect.ts              Harness detection & verified capability matrix
    hooks.ts               Opt-in PreToolUse (assist/enforce) & PostToolUse hook adapters
    installer.ts           Dry-run/install/uninstall/doctor managing Pre + Post hooks
    transcript.ts          JSONL verifier (Claude Code, Antigravity hooks & native transcript.jsonl)
  bench/
    fixtures.ts            23 benchmark fixtures (incl. terraform/gh/sql/cloud/MN→EN/self-read)
    suite.ts               5-strategy runner & automated release gate checker
    session-eval.ts        Multi-turn workflow replay (MCP schema overhead + cache-adjusted savings)
    external.ts            Safe external competitor binary probe (--compare-external)
  dashboard/
    render.ts            Text, JSON, and self-contained HTML dashboard renderer
```

## 4-Step Processing Pipeline

```text
input text / file read / workspace search
  │
  ├─► 1. Bypass & incremental check
  │       • short input, full requested, non-bash error, already folded ──► pass through verbatim
  │       • prior snapshot digest matches ──► [evkh: unchanged ...]
  │       • small edit vs prior snapshot ──► LCS unified diff (<70% of full size)
  │
  ├─► 2. Content router & deterministic parsers (zero neural inference)
  │       • routes (18 types, 14 parsers): diff | test | build | git | pkg | docker | k8s | terraform | gh | sql | cloud | json (pretty + minified) | log | markdown | grep | find | code | text
  │       • preserves diagnostics, tracebacks, exit codes, truncation notices, and +/- hunks
  │
  ├─► 3. Lexical / optional hybrid neural folding
  │       • BM25 + exact identifier/path + multilingual tokenization + scope protection
  │       • optional single-threaded neural rerank over lexical shortlist (automatic fallback on error/timeout)
  │       • prompt-cache-friendly stablePrefixLines + strict idempotency ([evkh: and [Spotlight:)
  │
  └─► 4. Immutable snapshot & separated accounting
          • secret content check (never caches high-confidence secrets)
          • saves SHA-256-verified blob (mode 0600) with TTL/LRU retention & tombstones
          • prepends [evkh: snapshot=<id> | ...] header for exact 1-based expand
          • logs actual gross/net vs hypothetical shadow/holdout metrics separately
```

## Snapshot Storage Format

```text
<storeDir>/                         (mode 0700)
  <workspaceId = sha256(root)[:16]>/
    <sessionId = sha256(sess)[:16]>/
      index.json                    (atomic temp+rename, mode 0600, entries + tombstones)
      search-index/
        manifest.json               (version 2; inline postings <16 docs, sharded metadata >=16 docs)
        shard-0.json..shard-f.json  (16 lazy-loaded FNV-1a hash shards, mode 0600, auto-healed)
      ledger.jsonl                  (optional append-only accounting log, mode 0600)
      blobs/
        <snapshotId>.blob           (immutable UTF-8 payload, SHA-256 verified on read, mode 0600)
```

Every omission marker `[omitted output lines start-end]` maps 1-to-1 to the original 1-based inclusive line numbers in `<snapshotId>.blob`. On `expand(snapshotId, start, end)`:

1. Rejects malformed IDs (`not_found`) and tombstoned/TTL-expired IDs (`expired`).
2. Checks other workspace/session directories to report cross-scope lookups as `forbidden`.
3. Verifies `sha256(blob) === meta.digest` (`corrupted` on tamper).
4. Validates `1 <= start <= end <= lineCount` (`invalid_range`).
5. Re-checks on-disk `sourcePath` digest when applicable (`stale: true` warning, or `stale_rejected` if `rejectStale: true`).

## Protocol Contracts

### MCP (`evkh mcp`)

- Transport: newline-delimited JSON-RPC 2.0 over `stdin`/`stdout` (zero non-protocol bytes on `stdout`, compact single-line JSON tool responses with `"report"` as key #1).
- Methods: `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`.
- Tools: `evkh_read`, `evkh_outline`, `evkh_symbol`, `evkh_search`, `evkh_expand`, `evkh_search_artifacts`, `evkh_fold`, `evkh_stats`, `evkh_store_manage`.

Example `tools/call` request:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "evkh_expand",
    "arguments": {
      "snapshot_id": "a1b2c3d4e5f67890",
      "start_line": 40,
      "end_line": 90,
      "reject_stale": false
    }
  }
}
```

### HTTP (`evkh serve`, default `127.0.0.1:8741`)

- `GET /v1/score` (OMP alias: `GET /v1/spotlight`) — lightweight capability/access check.
- `POST /v1/score` (OMP alias: `POST /v1/spotlight`) — supports both `questions` shape and `CallContext` shape.
- `POST /v1/fold` — invokes `EvkhEngine.processText`.
- `GET /health` — backend, model, requests, p50/p95 latency, RSS, cache entries, uptime.
- `GET /metrics` — HTTP stats plus full separated accounting summary.
- Guards: loopback Origin check (`403` on non-loopback `Origin`), 2 MiB max body (`413`), invalid JSON (`400`), method check (`405`), unknown path (`404`), concurrency limit (`429`) on `/v1/score`, `/v1/spotlight`, and `/v1/fold`, loopback bind default.

`POST /v1/score` (`questions` shape):

```json
// Request
{
  "items": ["line 1", "error TS2345 in checkout.ts", "line 3"],
  "questions": ["checkout TS2345"],
  "source": "build tsc"
}

// Response (200)
{
  "scores": [[0.05, 4.12, 0.05]],
  "item_scores": [0.05, 4.12, 0.05],
  "backend": "lexical",
  "model": "line-gbdt",
  "tokens": 18,
  "ms": 0.42,
  "cached": false,
  "fallback": false
}
```

`POST /v1/score` (`context` shape):

```json
// Request
{
  "items": ["line 1", "error TS2345 in checkout.ts", "line 3"],
  "context": {
    "task": "Fix checkout type error",
    "intent": "TS2345",
    "source": "build tsc"
  },
  "thinking": "med"
}

// Response (200)
{
  "scores": [0.05, 4.12, 0.05],
  "backend": "lexical",
  "model": "line-gbdt",
  "tokens": 21,
  "ms": 0.31,
  "cached": false,
  "fallback": false
}
```

`GET /health`:

```json
{
  "ok": true,
  "version": "1.0.0",
  "backend": "lexical",
  "model": "line-gbdt",
  "requests": 12,
  "p50_ms": 0.4,
  "p95_ms": 1.2,
  "rss_bytes": 46387200,
  "cache_entries": 4,
  "uptime_s": 18.5
}
```

## Backward Compatibility

- Root `fold.ts` re-exports `fold`, `foldDetailed`, and helpers from `src/core/fold.ts`.
- Root `local.ts` exports `evkhClient` (default `http://127.0.0.1:8741/v1/score`), OMP alias `spotlightClient` (default `http://127.0.0.1:8741/v1/spotlight`), `runtime`, `source`, `localWorker` (single-threaded env vars `OMP_NUM_THREADS=1`, `OPENBLAS_NUM_THREADS=1`, `MKL_NUM_THREADS=1`, `VECLIB_MAXIMUM_THREADS=1`, `TOKENIZERS_PARALLELISM=false`), and `contextual`.
- `src/index.ts` exports `EvkhEngine`, `EvkhMcpServer`, `createEvkhHttpServer`, `EVKH_VERSION`, plus backward-compat `Spotlight*` aliases.
- Optional OMP extensions import cleanly from `local.ts` and `fold.ts` and fall back to local lexical folding when the loopback HTTP server is offline.
