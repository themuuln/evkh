# evkh competitive analysis

Reviewed 2026-12-21. **Benchmark before building a standalone product.** The strongest reason to build is a local tool that limits CPU use and lets agents recover exact evidence. Hybrid ranking alone is not unique. Headroom and Token Optimizer MCP already cover much of the proposed product.

Related docs: [Architecture](./architecture.md) · [Benchmarks & release gates](./benchmarks.md) · [Distribution rights](./distribution-rights.md) · [Security policy](../SECURITY.md)

## What exists today

Updated 2026-12-21 after shipping standalone **`evkh` v1.0.0** (*эвхэх* — "to fold").

- **Standalone core, CLI & stdio MCP (`src/`, `dist/`):** zero-dependency TypeScript core compiled to `dist/cli.js` and `dist/index.js`. Ships 14 deterministic format parsers (`test`, `build`, `git`, `pkg`, `docker`, `k8s`, `terraform`, `gh`, `sql`, `cloud`, `log`, `diff`, `json` pretty+minified, `markdown`), multilingual BM25/morphological (incl. Mongolian Cyrillic vowel elision & stopwords) + compact 11-domain seed lexicon (MN↔EN, EN↔EN, CJK), multi-language outlines and cross-file symbol lookup (`evkh_symbol`), immutable workspace/session SHA-256 snapshot storage with exact 1-based range recovery, incremental diff-on-reread, auto-sharded persistent inverted index, workspace root/symlink/ReDoS/secret isolation, file-locked atomic store writes, separated accounting ledger, loopback HTTP server (`127.0.0.1:8741`), opt-in harness adapters (`PreToolUse`/`PostToolUse`), transcript verifier (incl. native Antigravity `transcript.jsonl`), 23-fixture benchmark suite, multi-turn `eval-session`, and self-contained HTML dashboard. Verified with passing tests on Node.js v24.21.0.
- **Legacy private prototype scorer:** an earlier private prototype neural scorer remains separate and is **not** exposed or defaulted anywhere in `evkh` (`local.ts` defaults `evkhClient()` to `http://127.0.0.1:8741/v1/score` and `spotlightClient()` to `http://127.0.0.1:8741/v1/spotlight`).
- **OMP host:** native shaping, paging, experiment journals and holdouts remain OMP host features; `evkh` keeps the `POST /v1/spotlight` HTTP alias for compatibility.
- **Optional OMP extension:** requires `OMP_SPOTLIGHT=1`, imports cleanly from `local.ts` and `fold.ts`, and falls back to local lexical folding when HTTP is offline (verified in `test/extension.test.ts` when sibling extension is present).

## Comparison matrix

External competitor rows describe documented upstream capabilities, not results from running competing products locally. `?` means unverified, not absent. `—` means outside this adapter. `*` marks an inferred generic route, not a tested integration. A rules file can encourage tool use but does not guarantee interception.

### Scope and selection

| Project | Scope | Primary input | Selection method |
| --- | --- | --- | --- |
| **`evkh` v1.0.0 (standalone)** | **Direct** | **Reads, outlines, symbols, searches, git/pkg/docker/k8s/terraform/gh/sql/cloud, logs, builds, tests, diffs, JSON, code** | **Bypass + incremental diff + 14 deterministic parsers + multilingual BM25/morphology + bilingual concept expansion + cross-file symbols + optional neural worker** |
| Legacy prototype ranker | Scorer | Items + questions | BM25 + MARCO attention + structural prior |
| OMP setup (host) | Integrated | Read, grep, shell, find | Native shaping + configured ranker |
| Optional OMP extension | Adapter | Read, grep, bash, find | Adaptive budgets; protect diagnostics and diffs |
| [RTK](https://github.com/rtk-ai/rtk) | Direct | Shell, tests, builds, logs | Command-specific filters; optional pipelines |
| [Context Mode](https://github.com/mksglu/context-mode) | Direct | Commands, files, large results | Sandbox + local SQLite search |
| [Headroom](https://github.com/headroomlabs-ai/headroom) | Direct | API context, tools, code, JSON, prose | Content router + specialized compressors |
| [Token Optimizer MCP](https://github.com/ooples/token-optimizer-mcp) | Direct | Reads, searches, repeated output | Bounded replacements, diff on reread |
| [LLMLingua](https://github.com/microsoft/LLMLingua) | Adjacent | Prompt text | Model token classification (v2) |
| [Serena](https://github.com/oraios/serena) | Adjacent | Source code | Symbols and relationships |
| [Claude-Mem](https://github.com/thedotmack/claude-mem) | Adjacent | Session history | Capture, summarize, retrieve observations |
| [Repomix](https://github.com/yamadashy/repomix) | Adjacent | Repository snapshots | Tree-sitter extraction |
| [claudegrep](https://github.com/lbbstarry/claudegrep) | Adjacent | Past conversation turns | BM25 + vectors + optional reranker |
| [OMP + Stencil](https://github.com/can1357/oh-my-pi/blob/main/docs/settings.md) | Host baseline | Tool results and find | Native shaping + remote scoring |

### Distribution and harness support

| Project | Entry point | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- | --- |
| **`evkh` v1.0.0 (standalone)** | **CLI, stdio MCP (9 tools), loopback HTTP** | **MCP + opt-in PreToolUse (`assist`/`enforce`) + PostToolUse `updatedToolOutput`** | **MCP only (`updatedMCPToolOutput` unsupported)** | **MCP + opt-in PreToolUse (`assist`/`enforce`) + PostToolUse `overwriteResult`** |
| Legacy prototype ranker | HTTP | ? | ? | ? |
| OMP setup (host) | OMP native | — | — | — |
| Optional OMP extension | `OMP_SPOTLIGHT=1` | — | — | — |
| [RTK](https://github.com/rtk-ai/rtk) | CLI, hooks, proxy | Hook + optional pipeline | Hook | Rules |
| [Context Mode](https://github.com/mksglu/context-mode) | Plugin, MCP tools | Plugin | Plugin | ? |
| [Headroom](https://github.com/headroomlabs-ai/headroom) | Proxy, SDK, MCP, wrapper | Wrapper | Wrapper | ? |
| [Token Optimizer MCP](https://github.com/ooples/token-optimizer-mcp) | Hooks, proxy, MCP | Plugin | Plugin/hooks | CLI hooks + MCP + rules |
| [LLMLingua](https://github.com/microsoft/LLMLingua) | Python library | ? | ? | ? |
| [Serena](https://github.com/oraios/serena) | MCP | MCP* | MCP* | MCP* |
| [Claude-Mem](https://github.com/thedotmack/claude-mem) | Plugins, SDK | Plugin | Plugin | ? |
| [Repomix](https://github.com/yamadashy/repomix) | CLI | CLI* | CLI* | CLI* |
| [claudegrep](https://github.com/lbbstarry/claudegrep) | CLI | CLI* | CLI* | CLI* |
| [OMP + Stencil](https://github.com/can1357/oh-my-pi/blob/main/docs/settings.md) | OMP native | — | — | — |

MCP exposes named tools; it does not automatically replace built-in results. [Claude Code](https://code.claude.com/docs/en/hooks) supports shape-compatible `updatedToolOutput`. [Antigravity](https://antigravity.google/docs/hooks/) supports `overwriteResult` on App 2.38.0+ and CLI 1.5.21+. The inspected [Codex parser](https://github.com/openai/codex/blob/main/codex-rs/hooks/src/engine/output_parser.rs) rejects `updatedMCPToolOutput`. A Codex hook or plugin is not proof of native output replacement. Recheck each target release.

### Recovery, measurement and gaps

| Project | Recovery / continuity | Observability | Key lesson or missing capability |
| --- | --- | --- | --- |
| **`evkh` v1.0.0 (standalone)** | **Immutable SHA-256 blobs, exact 1-based `expand`, incremental diff, auto-sharded inverted index** | **7-category ledger, actual net vs hypothetical, transcript verifier (incl. native Antigravity), multi-turn `eval-session`, 23-fixture gates** | **Live billed LLM runs & external tools not installed locally** |
| Legacy prototype ranker | 32-entry score cache default; not original content | Health, metrics, input tokens | Needs a portable consumer of scores (now solved by v1.0.0) |
| OMP setup (host) | Host-dependent rereads | Experiment journal, failures, holdouts | Host features are not portable |
| Optional OMP extension | Tracks recovery; local temp-file fallback | Trial counters | Reuse formatter; not proven enabled by default |
| [RTK](https://github.com/rtk-ai/rtk) | ? | rtk gain | Cheap deterministic fast path; rules ≠ interception |
| [Context Mode](https://github.com/mksglu/context-mode) | Full indexed output | ctx_stats | Retrieve omitted evidence without rerunning |
| [Headroom](https://github.com/headroomlabs-ai/headroom) | CCR original retrieval | Dashboard, MCP stats | Closest broad competitor; cache-aware compression |
| [Token Optimizer MCP](https://github.com/ooples/token-optimizer-mcp) | Cached reread/diff | Measured vs modeled savings | Closest distribution competitor; assist/enforce modes |
| [LLMLingua](https://github.com/microsoft/LLMLingua) | ? | Target tokens or ratio | Budget baseline; not source-line recovery |
| [Serena](https://github.com/oraios/serena) | Query symbols again | ? | Avoid large reads entirely |
| [Claude-Mem](https://github.com/thedotmack/claude-mem) | Cross-session memory | Observation feed | Memory is a separate problem |
| [Repomix](https://github.com/yamadashy/repomix) | Reopen repo | File and repo token counts | Structural baseline for code |
| [claudegrep](https://github.com/lbbstarry/claudegrep) | Prior turn search | ? | Hybrid ranking alone is not unique |
| [OMP + Stencil](https://github.com/can1357/oh-my-pi/blob/main/docs/settings.md) | Host paging | Journal + holdouts | Compare unranked rules as well as full output |

## Direct competitors: what to borrow

| Project | Established approach | What `evkh` adopted / should test |
| --- | --- | --- |
| RTK | Command-specific filters for tests, builds, logs and diffs; optional pipelines and proxy | Adopted zero-inference deterministic fast paths (`src/core/parsers.ts`). Still worth comparing head-to-head. |
| Context Mode | Run commands in a sandbox and query indexed results instead of sending everything to the model | Adopted artifact search across stored snapshots (`src/core/artifacts.ts`) without rerunning commands. |
| Headroom | Content-specific compressors, prompt-cache alignment and reversible compression (CCR) | Adopted content routing, `stablePrefixLines` prefix preservation, and SHA-256 exact expansion. |
| Token Optimizer MCP | Bounded reads, diff-on-reread, assist/enforce modes, measured versus modeled savings | Adopted unchanged/diff-on-reread (`src/core/incremental.ts`) and actual net vs hypothetical accounting. |

## Missing capabilities and priorities

Status updated for `evkh` v1.0.0 (all P0 and P1 deliverables shipped and tested; P2 intentionally deferred until demonstrated demand).

| Priority | Deliverable | Status | Evidence / acceptance verification |
| --- | --- | --- | --- |
| P0 | Standalone core, CLI and stdio MCP | **Shipped** | `src/cli.ts`, `src/mcp/server.ts`, `src/server/http.ts`, `dist/cli.js`; verified by `test/cli.test.ts`, `test/mcp.test.ts`, `test/http.test.ts` |
| P0 | Reversible compression | **Shipped** | `src/core/store.ts`, `src/core/fold.ts`; immutable SHA-256 blobs, 1-based range expansion, tamper/expired/stale reporting (`test/store.test.ts`, 100% exact recovery gate) |
| P0 | Workspace isolation | **Shipped** | `src/core/security.ts`; root jail, symlink-escape rejection, secret path/content blocking, binary/size limits, no shell exec in MCP (`test/security.test.ts`, `test/mcp.test.ts`) |
| P0 | CPU controls and fast paths | **Shipped** | `src/core/limits.ts`, `src/core/parsers.ts`, `local.ts`; short bypass, deterministic parsers, semaphore, single-thread worker env vars (`test/parsers.test.ts`, `test/bench.test.ts`) |
| P0 | Accounting and failure handling | **Shipped** | `src/core/accounting.ts`, `src/core/pipeline.ts`; 7 separated categories, actual net vs hypothetical, fail-safe bypass (`test/accounting.test.ts`) |
| P0 | Distribution rights | **Shipped** | MIT [`LICENSE`](../LICENSE), [`THIRD_PARTY_LICENSES.md`](../THIRD_PARTY_LICENSES.md), [`docs/distribution-rights.md`](./distribution-rights.md); zero bundled deps or third-party weights |
| P1 | Incremental reads and artifact search | **Shipped** | `src/core/incremental.ts`, `src/core/artifacts.ts`; unchanged marker, unified diff-on-reread, BM25/regex snapshot search (`test/incremental.test.ts`) |
| P1 | Content and cache awareness | **Shipped** | `src/core/router.ts`, `src/core/fold.ts`; routes 18 content types (14 deterministic parsers), `stablePrefixLines`, strict anchored-header idempotency (`test/fold.test.ts`, `test/parsers.test.ts`) |
| P1 | Harness adapters and installation | **Shipped** | `src/adapters/{detect,hooks,installer}.ts`; opt-in Claude Code (`settings.json` hooks/statusLine + `.claude.json`/`.mcp.json` MCP) / Antigravity hooks, Codex pass-through, dry-run/install/uninstall/doctor (`test/adapters.test.ts`) |
| P1 | Benchmark suite and dashboard | **Shipped** | `src/bench/{fixtures,suite,session-eval}.ts`, `src/dashboard/render.ts`; 23 fixtures, 5 strategies, 3 multi-turn workflows, text/JSON/HTML dashboards (`test/bench.test.ts`, `test/session-eval.test.ts`) |
| P2 | API proxy, shared memory or hosting | Deferred | Intentionally out of scope until local tools/hooks prove insufficient; private scorer is not exposed |

## Proposed processing order

1. Pass through short results. For known prior versions, return only relevant changes.
2. Use deterministic parsers for recognized commands. Otherwise shortlist with BM25 and invoke neural ranking only when needed.
3. Preserve diagnostic chains, source order, exit status and recovery references. Respect the output budget without claiming partial searches are exhaustive.
4. Return selected evidence and allow exact expansion from a workspace-scoped snapshot.

## Measurements and verified results

Earlier private prototype neural samples used five uncached synthetic requests (1,227–2,454 tokens each, peak 229% CPU, 76–78 MiB RSS, 89–159 ms). Below are the locally measured `evkh` v1.0.0 results from `node dist/cli.js bench --format markdown` (Node.js `v24.21.0`, `darwin/arm64`, 2026-12-21, 23 fixtures, `evkh_auto` strategy). See [Benchmarks & release gates](./benchmarks.md) for the full 5-strategy table, multi-turn `eval-session` results, and caveats.

| Metric | Target | Earlier private neural prototype | Measured `evkh_auto` v1.0.0 | Gate |
| --- | --- | --- | --- | --- |
| Active CPU per request | ≤100% | 92–197% | 93.1% (1 core bounded, avg across 23 fixtures) | PASS |
| Peak CPU | ≤120% | 229% | Bounded to 1 logical core (single-threaded JS) | PASS |
| Memory footprint | <150 MiB | 76–78 MiB | 112.17 MiB peak RSS | PASS |
| Short-result bypass | <5 ms | Not measured | 0.014 ms | PASS |
| Deterministic path p95 | <20 ms | Not measured | 4.811 ms | PASS |
| Full pipeline p95 latency | <200 ms | 89–159 ms | 7.713 ms | PASS |
| Tool-output reduction | 50–80%+ on eligible outputs | Incremental benefit unknown | 70.2% gross / 70.2% net | PASS |
| Critical diagnostic retention | 100% | Not measured | 100% | PASS |
| Exact recovery | 100% within retention window | Host-dependent | 100% (SHA-256 verified) | PASS |

External competitor runs (RTK, Context Mode, Headroom, Token Optimizer MCP) remain unexecuted in this environment; no third-party numbers are claimed.

## Build versus adopt

Compare raw output, unranked rules, lexical-only selection, the hybrid path, RTK, Context Mode, Headroom and Token Optimizer MCP. Use the same repository snapshot, tasks, model, harness and budget where supported. Separate cold and warm runs and record tool adoption. Include failing builds, large searches, repeated reads, multilingual queries and cases where the answer lies outside the first excerpt.

Measure task correctness and missed diagnostics first, then total model-visible input including follow-up reads, cache-adjusted cost, CPU-seconds, peak footprint and p95 latency. Keep estimated and billed savings separate. Do not compare vendor percentages from unrelated workloads.

**Decision rule:** adopt an existing tool if it meets the correctness, privacy and CPU requirements. Test a backend integration if only ranking is missing. Build a standalone product only if it improves resource use or evidence recovery without reducing task success.
