<p align="center">
  <img src="./assets/hero.svg" alt="evkh — Fold the noise. Keep every exact line." width="100%" />
</p>

<h1 align="center">evkh</h1>

<p align="center">
  <em>From Mongolian <strong>эвхэх</strong> — "to fold."</em><br />
  Local-first, CPU-bounded, reversible context folding, structural code outlining, and exact SHA-256 evidence recovery for AI coding agents.
</p>

<p align="center">
  <a href="https://github.com/themuuln/evkh/actions/workflows/ci.yml"><img alt="CI Status" src="https://github.com/themuuln/evkh/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="./LICENSE"><img alt="License MIT" src="https://img.shields.io/badge/license-MIT-34c174?style=flat" /></a>
  <img alt="Runtime Node 20 or Bun" src="https://img.shields.io/badge/runtime-Node%2020%2B%20%7C%20Bun-1f2937?style=flat" />
  <img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime%20deps-0-1ba6e0?style=flat" />
  <img alt="Nine safe MCP tools and zero shell exec" src="https://img.shields.io/badge/MCP-9%20safe%20tools%20%7C%200%20shell%20exec-1f2937?style=flat" />
  <img alt="Fourteen deterministic parsers" src="https://img.shields.io/badge/parsers-14%20deterministic-1f2937?style=flat" />
</p>

`evkh` shrinks large tool outputs (builds, tests, git, npm/pnpm/pip/cargo, Docker, kubectl, Terraform, GitHub Actions, SQL/psql, cloud deploys, logs, diffs, JSON, code, and search results) before they burn context tokens — while keeping **100% of critical diagnostics, exit codes, and truncation notices**, and storing immutable SHA-256-verified snapshots inside a workspace-isolated store with an auto-sharded persistent inverted index so agents can recover exact verbatim omitted lines on demand.

- **Zero runtime dependencies** — pure TypeScript with standard Node.js / Bun built-ins only (`186.9 kB` gzipped tarball).
- **No cloud account, no private server, no bundled model weights** — runs fully offline over stdio or loopback (`127.0.0.1`). Optional single-threaded reranker worker included in [`scripts/rerank_worker.py`](./scripts/rerank_worker.py).
- **Multilingual + morphological + bilingual concept recall** — Unicode + camelCase + prefix/n-gram similarity matching Latin, **Mongolian Cyrillic agglutinative inflections** (`төлбөр` → `төлбөрийн`, `холболт` → `холболтын`), zero-word-overlap **Mongolian Cyrillic↔EN & EN↔EN engineering concept expansion** (`санах ой хэтэрсэн гацалт` → `OOMKilled` / `heap allocation`), CJK unigrams/bigrams, Arabic, and Devanagari.
- **Safe by design** — canonical workspace root jail, symlink-escape rejection, secret path & content blocking, binary skipping, and zero shell execution tools over MCP.
- **Dual build (Node-only or Bun)** — build and run with pure Node.js (`>= 22.18`) using `stripTypeScriptTypes`, or produce compact single-file ESM bundles with Bun.

## Why `evkh` & How It Works

Naive head/tail truncation saves tokens on paper, but **drops buried errors** (`70.2%` diagnostic retention in our 23-fixture suite) and forces expensive full-file rereads. `evkh` folds repetitive noise while protecting 100% of error chains, exit codes, and diffs — and guarantees every single omitted line can be expanded verbatim by 1-based line range.

![Before vs. After Context Folding](./assets/before-after-fold.svg)

Every tool output or file read passes through a deterministic, single-threaded 4-step pipeline:

![How evkh Works — 4-Step Pipeline](./assets/how-evkh-works.svg)

- **Reversible 1-based snapshots:** Every fold stores the original output in a private workspace+session-scoped blob (`0o700`/`0o600`) with a SHA-256 digest. Calling `evkh_expand(snapshot_id, start, end)` recovers exact verbatim lines or explicitly flags `expired`, `forbidden`, `corrupted`, or `stale` snapshots.
- **Structural outlines & cross-file symbols:** Instead of reading an entire 800-line file, `evkh_outline` extracts exact 1-based symbol spans (TS/JS, Python, Go, Rust, C-family, Markdown, JSON) and `evkh_symbol` finds cross-file definitions and references with enclosing scopes.
- **Mongolian Cyrillic inflections & cross-lingual concepts:** Stem/prefix + character n-gram matching links agglutinative forms (`төлбөр` → `төлбөрийн`, `холболт` → `холболтын`), while clean-room bilingual concept clusters recall English `OOMKilled` / `heap allocation` from pure Mongolian queries like `санах ой хэтэрсэн гацалт` — with zero neural weights.
- **Auto-sharded artifact search:** Postings stay inline in `search-index/manifest.json` under 16 snapshots (1 atomic write) and auto-promote to **16 FNV-1a lazy-loaded hash shards** at ≥16 snapshots for sub-20ms lookup across 120+ stored outputs without rerunning commands.

## Setup in 1 Prompt (Paste to Your AI Agent)

Paste one of these prompts directly into **Claude Code**, **Google Antigravity**, **OpenAI Codex**, or **OMP / Oh My Pi**. Full playbook: [`docs/agent-setup.md`](./docs/agent-setup.md) · Machine-readable agent docs: [`llms.txt`](./llms.txt) / [`llms-full.txt`](./llms-full.txt).

**English:**

```text
Set up `evkh` for this coding agent: check `node --version`, locate `evkh` (or build `./dist/cli.js` with `npm run build`), run `evkh detect`, preview `evkh install <harness> --dry-run` (omit `--workspace` in user scope so it works across repos; ask before adding `--with-hooks` on Claude Code/Antigravity, never add hooks on Codex), wait for my confirmation before writing config, then verify with `evkh doctor` and ask if I want the `evkh` rules added to `AGENTS.md` / `CLAUDE.md`.
```

**Монгол:**

```text
Энэ AI coding agent дээр `evkh` тохируулж өгөөч: `node --version` шалгаад `evkh` (эсвэл `./dist/cli.js`) олоорой, `evkh detect` ажиллуулж `evkh install <harness> --dry-run` preview-г харуул (user scope дээр `--workspace` бүү бэхлэ; Claude Code/Antigravity дээр `--with-hooks` нэмэхээс өмнө асуу; Codex дээр hook бүү нэм), миний зөвшөөрлөөр суулгаад `evkh doctor`-оор шалга, дараа нь `AGENTS.md` / `CLAUDE.md`-д товч дүрэм нэмэх эсэхийг асуу.
```

<details>
<summary>More prompts: Project-Only Setup &amp; Second-Machine / Remote Scorer</summary>

**Project-only setup (no global home edits):**

```text
Set up `evkh` ONLY for this repository (`--scope project`):
1. Locate `evkh` (or `dist/cli.js` in the evkh checkout).
2. Run `evkh detect` and preview `evkh install <harness> --scope project --dry-run`.
3. Show me the exact project config file (e.g. `.mcp.json`) and wait for confirmation.
4. After confirmation, install with `--scope project`, verify with `evkh doctor`, and do not modify my global home directory configs.
```

**Second-machine / remote scorer setup (SSH tunnel or Tailscale):**

```text
Keep `evkh mcp` running LOCALLY on this laptop (for fast root-jailed file access), and point scoring to my remote host running `evkh serve`:
- Prefer an SSH tunnel (`ssh -L 8741:127.0.0.1:8741 <host>`) so the remote server stays bound to `127.0.0.1:8741`.
- If using private Tailscale instead, bind the remote server to the Tailscale IP only (`evkh serve --host <tailscale-ip> --port 8741 --allow-non-loopback`), never `0.0.0.0`.
- Set `EVKH_SCORER_URL="http://127.0.0.1:8741/v1/score"` (or `http://<tailscale-ip>:8741/v1/score`) for `evkh` CLI/MCP, and `SPOTLIGHT_URL="http://.../v1/spotlight"` for OMP.
- Verify `curl http://127.0.0.1:8741/health` returns `"ok": true`, and confirm graceful lexical fallback if the remote host is offline.
```

</details>

## Install & Run

### Option 1: Pure Node.js (no Bun required)

```bash
npm run build:node   # builds dist/ using Node.js stripTypeScriptTypes
node dist/cli.js --help
npm test             # Node.js test runner (62/62 passing across 19 suites)
npm run doctor
```

### Option 2: Compact single-file Bun bundle (auto-detected by `npm run build`)

```bash
npm run typecheck    # strict offline tsc --noEmit
npm run build        # uses Bun if available, else falls back to Node build
npm test
npm run test:bun     # Bun test runner (62/62 passing across 19 suites)
npm run release:check
```

### Option 3: After publishing to npm

```bash
npm install -g evkh
# or run without global install:
npx evkh --help
```

## Quickstart

```bash
# Fold command output via stdin while preserving the real exit code
output=$(npm test 2>&1); code=$?
printf '%s' "$output" | node dist/cli.js fold --tool test --query "failure" --exit-code "$code"

# Inspect a structural symbol outline (TS/JS/Py/Go/Rust/C-family/MD/JSON) + snapshot
node dist/cli.js outline src/core/pipeline.ts --query "processText"

# Find cross-file symbol definitions & references + snapshot
node dist/cli.js symbol EvkhEngine --kind all

# Read a workspace file with reversible folding & incremental diff-on-reread
node dist/cli.js read src/core/pipeline.ts --query "processText"

# Recover exact 1-based verbatim lines from a snapshot header
node dist/cli.js expand <snapshot_id> 40 90

# Search previously stored snapshots via auto-sharded persistent inverted index
node dist/cli.js artifacts search "төлбөр холболт"

# Replay a Claude Code or Antigravity JSONL transcript (incl. native CLI transcript.jsonl)
node dist/cli.js verify-transcript claude-code session.jsonl

# Run the 23-fixture benchmark suite (+ optional external tool probe)
node dist/cli.js bench --format markdown --compare-external

# Replay 3 multi-turn workflows (including MCP tool-schema overhead & break-even turns)
node dist/cli.js eval-session --format markdown

# Render a self-contained HTML dashboard
node dist/cli.js dashboard --once --format html --with-bench > dashboard.html
```

## CLI Commands

| Command | Description |
| --- | --- |
| `fold` | Fold stdin text with deterministic parsers, BM25/morphological ranking, and snapshot storage |
| `read <path>` | Read a workspace file (root-jailed) with incremental unchanged/diff-on-reread |
| `outline <path>` | Extract structural symbols with exact 1-based line ranges + snapshot for `evkh_expand` |
| `symbol <name>` | Cross-file symbol definition & reference lookup (`--kind all\|definitions\|references`, `--include-body`) |
| `search <pattern>` | Search workspace files (literal/regex/glob) with non-exhaustive notices |
| `expand <id> <start> <end>` | Recover exact 1-based inclusive lines from a snapshot (`--reject-stale` optional) |
| `artifacts search <query>` | Fast auto-sharded inverted-index BM25/regex/cross-lingual search across stored snapshots |
| `store <list\|inspect\|delete\|prune\|clear\|purge>` | Inspect or manage snapshot retention and deletion |
| `serve` | Run loopback HTTP server (`/v1/score` + OMP `/v1/spotlight` alias; `127.0.0.1:8741` default) |
| `mcp` | Run clean newline-delimited JSON-RPC 2.0 stdio MCP server (9 safe tools) |
| `hook <claude-code\|antigravity\|codex>` | Process `--event pre\|post` (`--hook-mode assist\|enforce`) hook payloads from stdin |
| `verify-transcript <claude-code\|antigravity> <path>` | Replay JSONL transcripts (incl. native Antigravity CLI `transcript.jsonl`) to audit schema safety and adoption |
| `detect` | Detect installed harnesses and verified rewriting capabilities |
| `install <harness>` | Install stdio MCP config (`--dry-run`, `--with-hooks`, `--hook-mode assist\|enforce`, `--scope user\|project`) |
| `uninstall <harness>` | Cleanly remove `evkh` MCP, `PreToolUse`, and `PostToolUse` entries |
| `doctor` | Check Node version, store writability, CLI bundle, and loopback default |
| `stats` | Print separated accounting metrics (actual net vs hypothetical) |
| `bench` | Run the 23-fixture benchmark suite (`--compare-external` probes installed competitors) |
| `eval-session` | Replay 3 multi-turn workflows charging MCP tool-schema overhead honestly on turn 1 |
| `dashboard` | Render text, JSON, or self-contained HTML dashboard (or serve on loopback) |

## MCP Integration (stdio)

`evkh mcp` exposes **9 safe tools** with **zero shell execution tools**:

1. `evkh_read` — workspace-jailed file read with reversible folding & incremental diff
2. `evkh_outline` — multi-language structural symbol outline with 1-based line ranges + snapshot
3. `evkh_symbol` — cross-file definition & reference lookup with enclosing symbols + snapshot
4. `evkh_search` — workspace literal/regex/glob search with non-exhaustive notices
5. `evkh_expand` — exact verbatim 1-based snapshot range recovery (`expired`/`forbidden`/`corrupted`/`stale`)
6. `evkh_search_artifacts` — auto-sharded inverted-index search across stored snapshots
7. `evkh_fold` — 14 deterministic format parsers + lexical/concept folding + recoverable snapshot
8. `evkh_stats` — 7-category separated accounting (actual net vs hypothetical)
9. `evkh_store_manage` — list, delete, prune, or clear session snapshots

### Harness Compatibility

| Harness | MCP stdio | PreToolUse assist/enforce | PostToolUse rewrite | Setup |
| --- | --- | --- | --- | --- |
| **Claude Code** | Supported | Opt-in (`--hook-mode assist\|enforce`) | Opt-in (`updatedToolOutput`) | `evkh install claude-code [--with-hooks]` |
| **Google Antigravity** | Supported | Opt-in (`--hook-mode assist\|enforce`) | Opt-in (`overwriteResult`, App >= 2.38.0 / CLI >= 1.5.21) | `evkh install antigravity [--with-hooks]` |
| **OpenAI Codex** | Supported | Pass-through | **Not supported** (parser rejects `updatedMCPToolOutput`) | `evkh install codex` |
| **Oh My Pi (OMP)** | Optional | Host-native | HTTP (`POST /v1/score` & `/v1/spotlight` alias) + extension | `evkh serve` (binds `127.0.0.1:8741`) |

#### Claude Code (`.mcp.json`)

```json
{
  "mcpServers": {
    "evkh": {
      "command": "node",
      "args": ["/abs/path/to/dist/cli.js", "mcp", "--workspace", "/abs/path/to/repo"]
    }
  }
}
```

#### Google Antigravity (`mcp_config.json`)

```json
{
  "mcpServers": {
    "evkh": {
      "command": "node",
      "args": ["/abs/path/to/dist/cli.js", "mcp", "--workspace", "/abs/path/to/repo"]
    }
  }
}
```

#### OpenAI Codex

```bash
codex mcp add evkh -- node /abs/path/to/dist/cli.js mcp --workspace /abs/path/to/repo
```

PreToolUse hooks always allow small files (`<4 KiB` / `<100` lines), explicit bounded line-range reads, and fail open on errors or missing files. PostToolUse hooks skip already-folded outputs (including legacy `[Spotlight:` markers) and preserve non-bash errors verbatim.

**Multi-repo behavior:** global `--scope user` installs omit `--workspace` so `evkh mcp` and hooks automatically follow each harness's active working directory across repositories. Use `--scope project` (or explicit `--workspace <dir>`) to pin a single repository.

### Copy-Paste Agent Rules (`AGENTS.md` / `CLAUDE.md`)

```markdown
## Context Folding (`evkh`)
- For files larger than ~150 lines, prefer `evkh_outline(path, query)` or `evkh_symbol(name, mode)` before full reads.
- Use `evkh_read(path, query)` for focused reads and incremental diff-on-reread.
- When output contains `[omitted output lines start-end]` and `[evkh: snapshot=<id> ...]`, call `evkh_expand(snapshot_id, start, end)` to inspect exact verbatim lines before guessing.
- Check `evkh_search_artifacts(query)` before rerunning a build/test/search command to find earlier output.
- Never claim folded or truncated search views are exhaustive.
```

### Local vs. Remote Host (Second Machine / SSH Tunnel / Tailscale)

![Deployment Topology — Local MCP vs. Optional Remote Scorer](./assets/deployment-topology.svg)

Keep **`evkh mcp`** and hooks **local** (direct root-jailed file access, zero open ports, ~67 MiB RSS). Use a second machine only for optional HTTP scoring/folding (`evkh serve`) — e.g., OMP clients or offloading an optional neural reranker:

```bash
# Recommended: SSH tunnel (remote keeps strict 127.0.0.1 bind)
# Remote host: evkh serve --host 127.0.0.1 --port 8741
ssh -N -L 8741:127.0.0.1:8741 <user>@<remote-host>
export EVKH_SCORER_URL="http://127.0.0.1:8741/v1/score"

# Alternative: private Tailscale IP (never bind 0.0.0.0 on untrusted networks)
# Remote host: evkh serve --host <tailscale-ip> --port 8741 --allow-non-loopback
export EVKH_SCORER_URL="http://<tailscale-ip>:8741/v1/score"
export SPOTLIGHT_URL="http://<tailscale-ip>:8741/v1/spotlight" # OMP
```

See [`docs/agent-setup.md`](./docs/agent-setup.md) for the full remote-host guide and security notice.

## Programmatic API

```ts
import { EvkhEngine, extractOutline, fold, foldDetailed } from './dist/index.js';

// Structural symbol outline
const outline = extractOutline(tsSource, 'pipeline.ts', { query: 'processText' });

// Full detail with morphological recall, kept/omitted 1-based ranges, and warnings
const detail = foldDetailed(largeLogText, {
  query: 'төлбөр холболт timeout',
  tool: 'log',
  mode: 'balanced',
  stablePrefixLines: 4,
});

// Full engine with workspace isolation, inverted-indexed snapshots, incremental diffs, and accounting
const engine = new EvkhEngine({ workspaceRoots: [process.cwd()], sessionId: 'demo' });
const symView = await engine.outlineFile('src/core/pipeline.ts', { query: 'processText' });
const first = symView.symbols[0];
if (symView.snapshotId && first) {
  const exact = engine.expand(symView.snapshotId, first.startLine, first.endLine);
}
```

## Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `EVKH_STORE_DIR` | `<tmpdir>/evkh-store` | Override snapshot store root directory (falls back to `SPOTLIGHT_STORE_DIR`) |
| `EVKH_URL` | `http://127.0.0.1:8741/v1/score` | Override loopback HTTP endpoint used by `evkhClient()` (falls back to `SPOTLIGHT_URL`) |
| `EVKH_SCORER_URL` | unset | Optional HTTP scorer URL used by CLI/MCP `--scorer-url` (falls back cleanly to lexical scoring) |
| `EVKH_RERANK_MODEL` | unset | Optional local model path for `scripts/rerank_worker.py` |
| `OMP_SPOTLIGHT` | unset | Set to `1` to enable the optional OMP compatibility extension |
| `OMP_SPOTLIGHT_POLICY` | `mlx` | Extension scoring/folding policy |
| `OMP_SPOTLIGHT_LEVEL` | `balanced` | Extension mode (`conservative`, `balanced`, `aggressive`) |
| `OMP_SPOTLIGHT_THINKING` | `med` | Reasoning/thinking level sent to `/v1/spotlight` (`low`, `med`, `high`, `max`) |
| `OMP_SPOTLIGHT_TOOLS` | `read,grep,bash,find` | Comma-separated tool names handled by the OMP extension |

## Processing Order

1. **Bypass & incremental fast path** — pass through short inputs, already-folded outputs (no double compression), and full/error requests; return compact unchanged markers or unified diffs on rereads when a prior version is known.
2. **Content router & deterministic parsers** — zero-inference parsers for `test`, `build`, `git`, `pkg`, `docker`, `k8s`, `terraform`, `gh`, `sql`, `cloud`, `log`, `diff`, `json` (pretty + minified), and `markdown`.
3. **Hybrid / lexical selection** — BM25 + exact identifier/path + morphological stem/n-gram + zero-dependency bilingual concept expansion (`semantic-lite.ts`) + CJK/Cyrillic tokenization + diagnostic-chain/diff/scope protection; optional single-threaded neural reranking over a lexical shortlist with automatic fallback on error, timeout, or saturation.
4. **Immutable snapshot, auto-sharded inverted index & honest accounting** — save SHA-256-verified blobs (`0o700`/`0o600`), update `search-index/` (inline below 16 docs, auto-promoted to 16 FNV-1a shards above 16 docs), and log separate `scored`, `deterministic`, `lexical`, `incremental`, `unranked_bypass`, `held_out`, and `failed_bypass` metrics.

## Measured Local Benchmark (`v1.0.0`, 23 Fixtures, Node.js `v26.15.0` `darwin/arm64`)

![Measured Benchmarks & Multi-Turn Break-Even](./assets/benchmark-chart.svg)

Full 5-strategy table, fixture list, multi-turn `eval-session` results, and caveats live in [`docs/benchmarks.md`](./docs/benchmarks.md).

| Gate | Target | Observed (`evkh_auto`) | Status |
| --- | --- | --- | --- |
| Critical diagnostic retention | 100% | 100% | PASS |
| Exact SHA-256 snapshot recovery | 100% | 100% | PASS |
| Short-result bypass latency | <5 ms | 0.282 ms | PASS |
| Deterministic path p95 latency | <20 ms | 5.858 ms | PASS |
| Full pipeline p95 latency | <200 ms | 18.684 ms | PASS |
| Peak RSS memory footprint | <150 MiB | 67.08 MiB | PASS |
| Eligible output reduction | 50–80%+ | 71.52% (net 71.52%) | PASS |

**Multi-turn session replay (`evkh eval-session`, charging 9 MCP tool schemas = ~1,442 est. tokens on turn 1):** **72.67%** net savings · **84.35%** cache-adjusted savings · break-even at **turn 1–2** · **100%** diagnostic retention · **100%** exact recovery.

External competitors (RTK, Headroom, Repomix) were probed via `--compare-external` and reported honestly as `not_installed` in this environment; no third-party numbers are fabricated. Token counts are script-aware local estimates, not provider-billed usage.

## Documentation & Licensing

- [Agent setup & prompt playbook](./docs/agent-setup.md)
- [AGENTS.md](./AGENTS.md)
- [llms.txt](./llms.txt) · [llms-full.txt](./llms-full.txt)
- [Architecture](./docs/architecture.md)
- [Benchmarks & release gates](./docs/benchmarks.md)
- [Competitive analysis](./docs/competitive-analysis.md)
- [Optional local neural reranker](./docs/neural-reranker.md)
- [Distribution rights & license checklist](./docs/distribution-rights.md)
- [Contributing](./CONTRIBUTING.md)
- [Security policy](./SECURITY.md)
- [Third-party licenses](./THIRD_PARTY_LICENSES.md)
- [Changelog](./CHANGELOG.md)
- [MIT License](./LICENSE)
