# Changelog

All notable changes to `evkh` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Built-in learned line ranking replaces BM25 for folding and `/v1/score`: more of the essential lines survive at about the same output size (see [`docs/neural-reranker.md`](./docs/neural-reranker.md#built-in-line-ranking)).
- `/v1/spotlight` accepts keyed questions and zstd bodies, and `--scorer-url` can point at a Spotlight server.

### Changed
- Secrets are masked before lines are sent to an external scorer.
- When an external scorer fails, results say why, and the fallback ranking is no longer cached.

## [1.0.0] - 2026-12-21

Production-ready public release of **`evkh`** (*эвхэх* — "to fold").

### Added
- **Zero-dependency TypeScript core, CLI, and library** (`src/cli.ts`, `src/index.ts`, `types/node-builtins.d.ts`) with **dual build script** (`scripts/build.mjs`: pure Node.js `stripTypeScriptTypes` build via `npm run build:node`, or compact single-file Bun bundle via `npm run build:bun`).
- **Structural code outline & symbol navigation** (`src/core/outline.ts`, `EvkhEngine.outlineFile`, CLI `evkh outline`, MCP tool #8 `evkh_outline`): extracts exact 1-based symbol line ranges for TypeScript/JavaScript, Python, Go, Rust, Java/C#/C/C++, Markdown, and JSON, saving an immutable snapshot for targeted `evkh_expand` reads.
- **Cross-file symbol definition & reference lookup** (`src/core/symbols.ts`, `EvkhEngine.findSymbol`, CLI `evkh symbol`, MCP tool #9 `evkh_symbol`): locates exact definitions (with optional bounded body) and workspace references with innermost enclosing symbol across TS/JS, Python, Go, Rust, C-family, Markdown, and JSON while respecting root jail, symlink, secret, binary, and size guards; saves immutable snapshots for verbatim `evkh_expand` recovery.
- **14 deterministic zero-inference format parsers** (`src/core/router.ts`, `src/core/parsers.ts`): `test`, `build`, `git` (`status`/`log`/merge conflicts), `pkg` (`npm`/`pnpm`/`yarn`/`bun`/`pip`/`cargo`), `docker` (BuildKit), `k8s` (`kubectl`/`helm`), `terraform` (`plan`/`apply`/diagnostics), `gh` (GitHub CLI & Actions CI logs), `sql` (`psql`/ASCII tables/migrations/deadlocks), `cloud` (`aws`/`gcloud`/`wrangler`/`fly`/`vercel` rollbacks & URLs), `log`, `diff`, `json` (pretty multi-line + single-line minified), and `markdown`.
- **Zero-dependency bilingual semantic / concept expansion** (`src/core/semantic-lite.ts`): clean-room MIT engineering concept clusters wired into `foldDetailed`, `scoreLinesLexical`, and `ArtifactIndex` for EN↔EN paraphrases and zero-word-overlap Mongolian Cyrillic↔EN (+ key CJK) queries (e.g. `санах ой хэтэрсэн гацалт` → `OOMKilled` / `heap allocation`), keeping unknown queries empty so `no_signal` bypass stays exact.
- **Enhanced folding engine & morphological matching** (`src/core/fold.ts`, `src/core/tokenizer.ts`, `src/core/scorer.ts`): diagnostic chains, exit codes, truncation notices, assertion failures, unified diff hunks, brace/Python scopes, `stablePrefixLines`, non-exhaustive notices, strict idempotency (`[evkh:` and legacy `[Spotlight:`), CJK unigrams/bigrams, and prefix/character n-gram morphological matching for agglutinative languages (e.g. Mongolian Cyrillic `төлбөр` → `төлбөрийн`, `холболт` → `холболтын`).
- **Auto-sharded bounded persistent inverted index** (`src/core/index-store.ts`): stores inline postings in `<sessionDir>/search-index/manifest.json` below 16 snapshots (1 atomic write) and automatically promotes to 16 FNV-1a lazy-loaded hash shards (`shard-0.json`..`shard-f.json`, mode `0o600`, bounded `maxTermsPerDoc`/`maxLinesPerTermPerDoc`) with self-healing on manifest or shard corruption and sub-20ms lookup across 120 snapshots.
- **Immutable snapshot store & incremental diff-on-reread** (`src/core/store.ts`, `src/core/incremental.ts`): workspace/session-scoped SHA-256-verified blobs, TTL/LRU eviction, `expired` tombstones, `forbidden` cross-scope isolation, tamper detection (`corrupted`), staleness detection (`rejectStale`), unchanged reread markers, and pure-TS LCS unified diffs.
- **Separated accounting ledger** (`src/core/accounting.ts`): 7 categories (`scored`, `deterministic`, `lexical`, `incremental`, `unranked_bypass`, `held_out`, `failed_bypass`) separating actual net savings (subtracting recovery bytes/tokens) from hypothetical shadow/holdout savings.
- **Stdio MCP server** (`src/mcp/server.ts`): clean newline-delimited JSON-RPC 2.0 exposing **9 safe tools** (`evkh_read`, `evkh_outline`, `evkh_symbol`, `evkh_search`, `evkh_expand`, `evkh_search_artifacts`, `evkh_fold`, `evkh_stats`, `evkh_store_manage`) with zero shell execution.
- **Loopback HTTP server** (`src/server/http.ts`): `GET`/`POST /v1/score` (plus OMP-compatible `/v1/spotlight` alias), `POST /v1/fold`, `GET /health`, and `GET /metrics`.
- **PreToolUse assist/enforce hooks & native Antigravity transcript verifier** (`src/adapters/hooks.ts`, `src/adapters/installer.ts`, `src/adapters/transcript.ts`): opt-in `PreToolUse` and `PostToolUse` hooks for Claude Code and Google Antigravity, explicit Codex pass-through, and `evkh verify-transcript` supporting Claude Code JSONL, Antigravity hook JSONL, and native Antigravity CLI `transcript.jsonl` (`USER_INPUT` + `PLANNER_RESPONSE.tool_calls` + paired `GENERIC`).
- **Optional local single-threaded reranker worker** (`scripts/rerank_worker.py`, `docs/neural-reranker.md`): zero bundled weights, JSONL stdin/stdout contract, graceful lexical fallback.
- **23-fixture benchmark suite, multi-turn session eval & external competitor probe** (`src/bench/fixtures.ts`, `src/bench/suite.ts`, `src/bench/session-eval.ts`, `src/bench/external.ts`): adds `terraform_plan_fail`, `gh_actions_ci_fail`, `psql_query_and_error`, `cloud_deploy_fail`, and `cross_lingual_synonym` fixtures; `evkh eval-session` replays 3 multi-turn workflows charging MCP schema overhead honestly on turn 1; `--compare-external` probes installed competitor binaries without fabricating numbers.
- **Pre-publish release gate, CI & community docs**: `scripts/release-check.mjs` (`npm run release:check`), `.github/workflows/ci.yml` (Ubuntu/macOS/Windows × Node 22/24 + Bun + `eval-session` + `release:check` + `npm pack --dry-run`), `.github/workflows/release.yml` (provenance publish on `v*` tags), `llms.txt`, `llms-full.txt`, `AGENTS.md`, `docs/agent-setup.md` (1-prompt EN/MN agent setup playbook, project-only & remote-host prompts, `AGENTS.md`/`CLAUDE.md` rules, and local vs. remote-host SSH/Tailscale guide), `CONTRIBUTING.md`, `SECURITY.md`, MIT `LICENSE`, `THIRD_PARTY_LICENSES.md`, `docs/architecture.md`, `docs/benchmarks.md`, `docs/competitive-analysis.md`, `docs/distribution-rights.md`, and `docs/neural-reranker.md`.
- **Multi-repo installer & optional `--scorer-url` CLI flag** (`src/adapters/installer.ts`, `src/cli.ts`): global `--scope user` installs omit `--workspace` so `evkh mcp` and hooks automatically follow each harness's active `cwd` across repositories (while `--scope project` or explicit `--workspace` pins a repo), and `--scorer-url` / `EVKH_SCORER_URL` wires an optional local/tunneled HTTP scorer with graceful lexical fallback.
- **Per-fold & live token savings reporting** (`src/core/report.ts`, `src/core/pipeline.ts`, `src/core/incremental.ts`, `src/mcp/server.ts`, `src/adapters/hooks.ts`, `src/adapters/installer.ts`, `src/dashboard/render.ts`, `src/cli.ts`): Line-1 `[evkh: <orig>→<out> chars (-X%, ~Y est. tok saved) | snap=...]` headers on folds/unchanged/diffs, MCP first-key `"report"` preview, Claude Code `PostToolUse` `systemMessage` + opt-in `--with-statusline` (`evkh statusline`), `evkh log`, `evkh watch` live ledger stream, and self-contained HTML dashboard with a Recent Folds table.

### Changed
- Renamed public package, CLI, MCP server/tools, snapshot headers, env vars (`EVKH_STORE_DIR`, `EVKH_URL`), and classes (`EvkhEngine`, `EvkhMcpServer`, `createEvkhHttpServer`, `evkhClient`) to **`evkh`**, retaining OMP compatibility aliases (`Spotlight*`, `/v1/spotlight`, `SPOTLIGHT_STORE_DIR`, `SPOTLIGHT_URL`, `[Spotlight:` idempotency detection).
- `local.ts` defaults `evkhClient()` to `http://127.0.0.1:8741/v1/score` (`spotlightClient()` to `/v1/spotlight`) with single-threaded worker env vars.

### Fixed
- Minified JSON array summarizer (`src/core/parsers.ts`) now reserves critical error/warning items and scores query matches instead of letting generic field matches fill the cap first (restored 100% critical diagnostic retention on `minified_json_error`).
- `classifyContent` (`src/core/router.ts`) now matches `http fetch GET` and `> npm/pnpm/yarn/bun install` lines for accurate `pkg` routing.
- `isManagedHookEntry` (`src/adapters/installer.ts`) now matches both `--event pre` and `--event post` managed entries so `uninstall` removes PreToolUse + PostToolUse cleanly.
- `buildProtectedMask` inside `parseDiffOutput` preserves tracebacks and exit codes in mixed bash+diff outputs.
- Exported `evkhClient`/`spotlightClient` and types from `local.ts`; removed hardcoded remote IP fallback; removed redundant `ensureDirs()` syscalls in `SnapshotStore.loadIndex()`.
- Peak RSS gate transparently checks `<150 MiB` on Node.js (and incremental `<60 MiB` delta over Bun's ~116 MiB baseline when run under Bun).

### Security
- Canonical `realpath` workspace root jail blocking `..` traversal, leaf symlinks, and parent-directory symlink escapes.
- Secret path blocking (allowing `.env.example`/`.sample`/`.template`/`.dist`) and high-confidence secret content non-caching.
- Loopback-only default HTTP binding (`127.0.0.1`), `0o700`/`0o600` store permissions, 2 MiB max HTTP body, zero shell execution over MCP.

### Verification
- `npm run build:node`: built 31 ESM modules cleanly; `node dist/cli.js doctor` 4/4 PASS.
- `npm run build:bun`: single-file `dist/cli.js` (327.8 kB) + `dist/index.js` (308.2 kB).
- `npm run typecheck`: 0 errors.
- `npm test` (Node.js v26.15.0): **62/62 passed** across 19/19 suites.
- `bun test` (Bun 1.3.10): **62/62 passed** across 19/19 suites.
- `node dist/cli.js bench --format markdown`: **7/7 release gates PASS** across all 23 fixtures (**71.52%** gross/net eligible reduction, **100%** diagnostic retention, **100%** exact recovery, **0.282 ms** short bypass, **5.858 ms** deterministic p95, **18.684 ms** full p95, **67.08 MiB** peak RSS).
- `node dist/cli.js eval-session --format markdown`: **72.67%** net savings (incl. 9-tool MCP schema = ~1,442 est. tokens on turn 1), **84.35%** cache-adjusted savings, break-even at turn 1–2, **100%** diagnostic retention, **100%** exact recovery.
- `npm run release:check`: all hard gates PASS (53/53 relative markdown links verified, 45 files hygiene-clean; advisory warning only for pre-publish `repository`/`homepage`/`bugs` URLs).
- `scripts/rerank_worker.py` smoke test: valid JSONL lexical fallback output.
- `npm pack --dry-run`: 19 clean files, 186.9 kB gzipped tarball (741.7 kB unpacked).
