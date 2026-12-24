<p align="center">
  <img src="./assets/hero.svg" alt="evkh — Fold tool noise. Keep exact proof." width="100%" />
</p>

<h1 align="center">evkh</h1>

<p align="center">
  <em>From Mongolian <strong>эвхэх</strong> — "to fold."</em><br />
  Local-first, CPU-bounded, reversible context folding, structural code outlining, and exact SHA-256 evidence recovery for AI coding agents.
</p>

<p align="center">
  <a href="./README.md"><img alt="English" src="https://img.shields.io/badge/English-17181b?style=flat" /></a>
  <a href="./README.mn.md"><img alt="Монгол" src="https://img.shields.io/badge/%D0%9C%D0%BE%D0%BD%D0%B3%D0%BE%D0%BB-7f9cff?style=flat" /></a>
</p>

<p align="center">
  <a href="https://github.com/themuuln/evkh/actions/workflows/ci.yml"><img alt="CI Status" src="https://github.com/themuuln/evkh/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="./LICENSE"><img alt="License MIT" src="https://img.shields.io/badge/license-MIT-4cc38a?style=flat" /></a>
  <img alt="Runtime Node 20 or Bun" src="https://img.shields.io/badge/runtime-Node%2020%2B%20%7C%20Bun-17181b?style=flat" />
  <img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime%20deps-0-7f9cff?style=flat" />
  <img alt="Nine safe MCP tools and zero shell exec" src="https://img.shields.io/badge/MCP-9%20safe%20tools%20%7C%200%20shell%20exec-17181b?style=flat" />
  <img alt="Fourteen deterministic parsers" src="https://img.shields.io/badge/parsers-14%20deterministic-17181b?style=flat" />
</p>

`evkh` shrinks large tool outputs (builds, tests, git, npm/pnpm/pip/cargo, Docker, kubectl, Terraform, GitHub Actions, SQL/psql, cloud deploys, logs, diffs, JSON, code, and search results) before they burn context tokens — while keeping **100% of critical diagnostics, exit codes, and truncation notices**, and storing immutable SHA-256-verified snapshots inside a workspace-isolated store with an auto-sharded persistent inverted index so agents can recover exact verbatim omitted lines on demand.

- **Zero runtime dependencies** — pure TypeScript with standard Node.js / Bun built-ins only (`380.4 kB` gzipped tarball).
- **No cloud account, no private server, no model download** (line ranking is a built-in 70 KB tree model) — runs fully offline over stdio or loopback (`127.0.0.1`). Optional single-threaded reranker worker included in [`scripts/rerank_worker.py`](./scripts/rerank_worker.py).
- **Multilingual + Mongolian vowel-elision morphology + bilingual seed lexicon** — Unicode + camelCase + prefix/suffix/n-gram similarity matching Latin, **Mongolian Cyrillic agglutinative inflections & vowel elision (*эгшиг гээгдэх ёс*)** (`төлбөр` → `төлбөрийн`, `ажил` → `ажлын`, `мэдээлэл` → `мэдээллийн`, `газар` → `газрын`, `өдөр` → `өдрийн`), Mongolian stopword filtering, a compact 11-domain clean-room **Mongolian Cyrillic↔EN & EN↔EN seed lexicon** (`санах ой хэтэрсэн гацалт` → `OOMKilled` / `heap allocation`), CJK unigrams/bigrams, Arabic, and Devanagari.
- **Safe by design** — canonical workspace root jail, symlink-escape rejection, ReDoS-guarded regex compilation, full-text secret scanning (up to 5 MiB, incl. DB URLs, JWTs, API keys), binary skipping, file-locked atomic store writes, HTTP cross-origin rejection (`403`) + concurrency semaphore on `/v1/score` and `/v1/fold`, and zero shell execution tools over MCP.
- **Dual build (Node-only or Bun)** — build and run with pure Node.js (`>= 22.18`) using `stripTypeScriptTypes`, or produce compact single-file ESM bundles with Bun.

## Why `evkh` & How It Works

Naive head/tail truncation saves tokens on paper, but **drops buried errors** (`70.2%` diagnostic retention in our 23-fixture suite) and forces expensive full-file rereads. `evkh` folds repetitive noise while protecting 100% of error chains, exit codes, and diffs — and guarantees every single omitted line can be expanded verbatim by 1-based line range.

![Before vs. After Context Folding](./assets/before-after-fold.svg)

Every tool output or file read passes through a deterministic, single-threaded 4-step pipeline:

![How evkh Works — 4-Step Pipeline](./assets/how-evkh-works.svg)

- **Reversible 1-based snapshots:** Every fold stores the original output in a private workspace+session-scoped blob (`0o700`/`0o600`) with a SHA-256 digest. Calling `evkh_expand(snapshot_id, start, end)` recovers exact verbatim lines or explicitly flags `expired`, `forbidden`, `corrupted`, or `stale` snapshots.
- **Structural outlines & cross-file symbols:** Instead of reading an entire 800-line file, `evkh_outline` extracts exact 1-based symbol spans (TS/JS, Python, Go, Rust, C-family, Markdown, JSON) and `evkh_symbol` finds cross-file definitions and references with enclosing scopes.
- **Mongolian Cyrillic inflections, vowel elision & seed lexicon:** Stem/suffix stripping + consonant-skeleton keys link both direct suffixes (`төлбөр` → `төлбөрийн`, `холболт` → `холболтын`) and vowel-elision pairs (`ажил` → `ажлын`, `мэдээлэл` → `мэдээллийн`, `газар` → `газрын`, `өдөр` → `өдрийн`), while a compact 11-domain clean-room seed lexicon recalls English `OOMKilled` / `heap allocation` from pure Mongolian queries like `санах ой хэтэрсэн гацалт` — with zero neural weights.
- **Auto-sharded artifact search:** Postings stay inline in `search-index/manifest.json` under 16 snapshots (1 atomic write) and auto-promote to **16 FNV-1a lazy-loaded hash shards** at ≥16 snapshots (including Cyrillic vowel-elision skeleton keys) for sub-20ms lookup across 120+ stored outputs without rerunning commands.

## Seeing Your Savings Live (Per-Fold, All-Time & Inspector UI)

Unlike silent compressors where you have to guess if anything was saved, **`evkh` surfaces exact character and estimated token savings across 5 visibility layers** — with an honest, configurable local cost estimate (`--price-per-mtok` / `EVKH_PRICE_PER_MTOK`, `$3/M` default, `0` disables; never framed as provider-billed spend):

| Surface | Works On | What You See |
| --- | --- | --- |
| **Line-1 fold header** | Every harness, CLI, & hook | `[evkh: 35.1K→19.7K chars (-44%, ~3.8K est. tok saved) \| snap=cd46fde7 \| lines=996 \| expand via evkh_expand]` right at the top of every folded output, unchanged marker, and incremental diff. |
| **MCP first-key `"report"`** | Claude Code, Antigravity, Codex | `evkh_read`, `evkh_search`, `evkh_fold`, `evkh_outline`, and `evkh_symbol` emit `"report": "evkh · read fold.ts · 35.1K → 19.7K chars · saved ~3.8K est. toks (−44%) [████░░░░] (~$0.01 est. @ $3/M) ..."` as the **very first JSON property**, visible even in collapsed tool-result previews. |
| **Native `systemMessage` + `statusLine`** | Claude Code | `PostToolUse` emits a per-fold `systemMessage` with running session net savings, est. `$`, and crossed milestones; opt-in `--with-statusline` installs colored `evkh statusline --color` in the bottom bar with live meter and `all-time:` totals. |
| **Live terminal HUD (`evkh watch`) & receipt (`evkh stats --color`)** | Any harness / terminal pane | Run `evkh watch` in a side pane to stream every fold, `evkh_expand` recovery, and milestone banner live; run `evkh stats --color` for the boxed **All-Time Impact & Savings Receipt** (rank bar, reads avoided @ 20t, pages/lines cut, biggest folds). |
| **Live dashboard + Spotlight Inspector (`evkh dashboard --port 8742`)** | Local browser / CI | Self-contained HTML dashboard with SSE live updates, **All-Time odometer**, **Rank progress**, **Copy Savings Card**, **Multi-Turn & Annual Impact Simulator**, and a clickable **Spotlight-style Fold Inspector Modal** (synced minimap, score-heat line view, `kept by score / structure / context / cut` counts, and **"What the model saw"**). |

![evkh Live Dashboard — All-Time Impact Hero and Multi-Turn Simulator](./assets/dashboard-preview.png)

![evkh Spotlight-Style Fold Inspector Modal](./assets/spotlight-inspector.png)

![evkh Terminal Savings Receipt (evkh stats --color)](./assets/terminal-hud.png)

```bash
# Live local dashboard with odometer, simulator, and Spotlight Fold Inspector
evkh dashboard --port 8742

# Colored All-Time Impact & Savings Receipt (cross-repo totals + rank + top folds)
evkh stats --color

# Stream every fold, recovery & milestone live in a side pane
evkh watch

# Show the last 20 per-fold savings reports
evkh log --limit 20

# Single-line live savings bar (supports Claude Code statusLine JSON stdin; --color for ANSI)
evkh statusline --color

# Opt into Claude Code's hook + bottom savings bar during install
evkh install claude-code --with-hooks --with-statusline
```

> **OMP vs. external harnesses:** Oh My Pi (OMP) renders an interactive expandable fold card natively inside its TUI extension. Because Claude Code, Antigravity, and Codex control their own UI chrome, `evkh` delivers the same transparency through Line-1 headers, MCP first-key `"report"` previews, Claude Code `systemMessage` + `statusLine`, `evkh watch` / `evkh stats --color`, and the clickable Spotlight Fold Inspector in `evkh dashboard --port 8742`. *(All token counts, multi-turn read counts, and dollar figures are local script-aware estimates, not provider-billed usage.)*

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

Works on **macOS**, **Linux / WSL**, and **Windows** (requires Node.js `>= 22.18`, or Node.js `>= 20` with Bun).

### One-line install (recommended)

**macOS / Linux / WSL:**

```bash
curl -fsSL https://raw.githubusercontent.com/themuuln/evkh/main/install.sh | sh
# Uninstall:
# curl -fsSL https://raw.githubusercontent.com/themuuln/evkh/main/install.sh | sh -s -- --uninstall
```

**Homebrew (macOS & Linuxbrew):**

```bash
brew install --HEAD https://raw.githubusercontent.com/themuuln/evkh/main/Formula/evkh.rb
```

**Windows (PowerShell 5.1 & 7+):**

```powershell
irm https://raw.githubusercontent.com/themuuln/evkh/main/install.ps1 | iex
# Uninstall:
# .\install.ps1 -Uninstall
```

**Windows (Scoop):**

```powershell
scoop install https://raw.githubusercontent.com/themuuln/evkh/main/packaging/scoop/evkh.json
```

### Build from source (Node-only or Bun)

```bash
git clone https://github.com/themuuln/evkh.git && cd evkh
npm run build:node   # pure Node.js stripTypeScriptTypes (no Bun needed)
# or: npm run build  # auto-uses Bun single-file bundle when installed
node dist/cli.js --help
npm test             # Node.js test runner (81/81 passing across 21 suites)
npm run test:bun     # Bun test runner (81/81 passing across 21 suites)
npm run release:check
npm run doctor
```

### npm (once published)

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
| `fold` | Fold stdin text with deterministic parsers, learned line ranking, and snapshot storage |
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
| `install <harness>` | Install stdio MCP config (`--dry-run`, `--with-hooks`, `--hook-mode assist\|enforce`, `--with-statusline`, `--scope user\|project`) |
| `uninstall <harness>` | Cleanly remove `evkh` MCP, `PreToolUse`, `PostToolUse`, and managed `statusLine` entries |
| `doctor` | Check Node version, store writability, CLI bundle, and loopback default |
| `stats` | Print separated accounting metrics and recent per-fold savings |
| `log` | Print recent per-fold savings reports (`--limit N`, `--format text\|json`) |
| `watch` | Stream live fold & recovery savings from `ledger.jsonl` (`--interval ms`) |
| `statusline` | Print a single-line live savings bar (supports Claude Code `statusLine` JSON stdin) |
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
| **Claude Code** | Supported (`~/.claude.json` / `.mcp.json`) | Opt-in (`~/.claude/settings.json` / `.claude/settings.json`) | Opt-in (`updatedToolOutput` + `systemMessage` + `statusLine`) | `evkh install claude-code [--with-hooks] [--with-statusline]` |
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

Keep **`evkh mcp`** and hooks **local** (direct root-jailed file access, zero open ports). Use a second machine only for optional HTTP scoring/folding (`evkh serve`) — e.g., OMP clients or offloading an optional neural reranker:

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

## Research Grounding & Why Folding Beats Brute-Force Context

Why build deterministic, reversible folding instead of just dumping raw logs into a 1M-token window or paying an LLM to summarize them?

1. **JetBrains Research & TUM (2025) — *The Complexity Trap: Simple Observation Masking Is as Efficient as LLM Summarization for Agent Context Management* ([arXiv:2508.21433](https://arxiv.org/abs/2508.21433)):** Tool observations make up **~84% of all tokens** in coding-agent trajectories. Simple deterministic masking **halved instance cost** and matched or beat expensive LLM-based summarization on *SWE-bench Verified* with zero extra LLM calls.
2. **Stanford (TACL 2024) — *Lost in the Middle* ([arXiv:2307.03172](https://arxiv.org/abs/2307.03172)):** LLMs show a steep **U-shaped accuracy curve** — strong recall at prompt boundaries, sharp degradation for errors buried in the middle. That is why raw log dumps hurt reasoning and naive head/tail truncation drops buried failures (`70.2%` retention).
3. **NVIDIA (COLM 2024) — *RULER* ([arXiv:2404.06654](https://arxiv.org/abs/2404.06654)) & Chroma Research (2025) — *Context Rot*:** Advertised context capacity ≠ effective context capacity. Across 18 frontier models, reasoning degrades continuously as noise accumulates long before the window fills up.
4. **University of Oxford (NeurIPS 2023) — *Language Model Tokenizers Introduce Unfairness Between Languages* ([arXiv:2305.15425](https://arxiv.org/abs/2305.15425)):** BPE tokenizers trained on English-dominant corpora can cost up to **15× more tokens** for non-English scripts. Mongolian Cyrillic carries a heavy token fertility tax (`~1.8 chars/tok` vs `~4 chars/tok` for English) — meaning folding Mongolian docs and logs saves proportionally **more** real tokens and latency per character.
5. **Princeton (NeurIPS 2024) — *SWE-agent: Agent-Computer Interfaces (ACI)* ([arXiv:2405.15793](https://arxiv.org/abs/2405.15793)):** Purpose-built bounded views, structural navigation, and concise error feedback dramatically outperform raw shell dumps. `evkh`'s 9 MCP tools provide a portable, harness-agnostic ACI.
6. **Prompt-Cache-Safe vs. Alternatives — *Context-Folding* ([arXiv:2510.11967](https://arxiv.org/abs/2510.11967)) & *LLMLingua-2* ([arXiv:2403.12968](https://arxiv.org/abs/2403.12968)):**
   - *LLMLingua-2* uses a neural classifier to drop individual tokens (lossy, breaks exact code syntax/line numbers, requires model weights).
   - *Context-Folding (FoldGRPO)* trains custom RL models to branch/collapse sub-trajectories (requires fine-tuning).
   - **`evkh`** folds **at the tool-return boundary before tokens enter the KV cache** (never mutating historical prefix turns), works with **any** off-the-shelf model today, and guarantees **lossless 1-based SHA-256 recovery** via `evkh_expand`.

## Known Trade-offs (What `evkh` Is Not)

- **Not a full AST / LSP server:** `evkh_outline` and `evkh_symbol` use zero-dependency brace/indentation/signature scanners (fast, offline, 8 languages) — they do not perform cross-module type resolution like `tsserver`, `gopls`, or `rust-analyzer`.
- **Not an open-vocabulary neural embedder by default:** `semantic-lite.ts` is a compact **11-domain clean-room engineering seed lexicon** (MN↔EN & EN↔EN). For open-vocabulary semantic reranking, attach your own local scorer via `--scorer-url` / `scripts/rerank_worker.py`.
- **Synthetic regression suite vs. live sessions:** The 23-fixture suite below is a **deterministic local regression benchmark** (22 synthetic workloads + 1 real codebase read of `src/core/pipeline.ts`), **not** a provider-billed invoice audit. Measure your own real sessions with `evkh verify-transcript <claude-code|antigravity> <path>`.

## Measured Benchmarks & Estimated Token Savings (`v1.0.0`, 23 Fixtures, Node.js `v24.21.0` `darwin/arm64`)

![Measured Benchmarks & Multi-Turn Break-Even](./assets/benchmark-chart.svg)

Full methodology and all 23 fixture definitions live in [`docs/benchmarks.md`](./docs/benchmarks.md).

### 1. 5-Strategy Comparison (23 Fixtures, Measured Locally)

| Strategy | Gross reduction | Net reduction | Diag retention | Evidence recall | Exact recovery | Det p95 | Peak RSS | Modeled $/1k calls* |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `raw` | 0% | 0% | 100% | 100% | 100% | 0 ms | 72.39 MiB | $3.7629 |
| `unranked_head_tail` | 81.41% | 50.01% | 70.18% | 41.67% | 8.7% | 0 ms | 112.17 MiB | $1.8186 |
| `lexical_only` | 61.35% | 61.35% | 100% | 100% | 13.04% | 0 ms | 151.56 MiB | $1.4196 |
| **`evkh_auto`** | **70.2%** | **70.2%** | **100%** | **100%** | **100%** | **4.811 ms** | **112.17 MiB** | **$1.097** |
| `evkh_hybrid_sim` *(oracle sim)* | 70.33% | 70.33% | 100% | 100% | 100% | 4.709 ms | 153.38 MiB | $1.0925 |

### 2. Multi-Turn Workflow Token Savings & Break-Even (`evkh eval-session`)

MCP tool-schema overhead is charged honestly on turn 1 (**9 tools = 5,767 chars, ~1,442 est. tokens**; cached at 10% on subsequent turns), summing **every turn's** cache-adjusted billed input:

| Workflow | Turns | Raw est. tok | `evkh`+schema est. tok | Est. tokens saved | Net savings | Cache-adj. savings | Break-even turn |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `bug_fix_workflow` | 6 | 12,723 | 4,111 | ~8,612 | **67.69%** | **63.82%** | Turn 2 |
| `incident_triage_workflow` | 5 | 9,995 | 2,378 | ~7,617 | **76.21%** | **74.72%** | Turn 1 |
| `bilingual_infra_workflow` | 5 | 9,770 | 2,437 | ~7,333 | **75.06%** | **73.43%** | Turn 1 |
| **Overall** | **16** | **32,488** | **8,926** | **~23,562** | **72.53%** | **70.01%** | **Turn 1–2** |

### 3. Illustrative Token & Cost Savings Estimations

Extrapolated from `evkh_auto`'s measured reduction across the 22 eligible fixtures (**~$2.70 saved per 1,000 eligible calls** at `$3/MTok` input with 50% cache hit at 10% rate, equivalent to `~1.71M` est. tokens saved per 1,000 eligible calls before cache discounting):

| Eligible folded calls | Est. tokens saved (uncached equiv.) | Est. saved @ `$3/MTok` (50% cache hit)* | Est. saved @ `$3/MTok` (no cache) | Est. saved @ `$15/MTok` (no cache) |
| ---: | ---: | ---: | ---: | ---: |
| 100 calls (light day) | ~171K est. tok | ~$0.27 | ~$0.51 | ~$2.57 |
| 1,000 calls (heavy week) | ~1.71M est. tok | ~$2.70 | ~$5.14 | ~$25.68 |
| 10,000 calls (team / month) | ~17.1M est. tok | ~$27.02 | ~$51.37 | ~$256.83 |

*\*Illustrative local script-aware estimates (`~1.5 chars/tok` CJK, `~1.8 chars/tok` Cyrillic/Mongolian, `~4 chars/tok` other), **not** provider-billed API invoices. `evkh_hybrid_sim` is an in-process oracle score-blending ceiling (not a real neural model). Actual savings depend on prompt caching, tool output sizes, and how often omitted lines are expanded. Measure your own real sessions with `evkh verify-transcript <claude-code|antigravity> <path>` or `evkh log` / `evkh watch`.*

### 4. Release Gates (`evkh_auto`)

| Gate | Target | Observed (`evkh_auto`) | Status |
| --- | --- | --- | --- |
| Critical diagnostic retention | 100% | 100% | PASS |
| Exact SHA-256 snapshot recovery | 100% | 100% | PASS |
| Short-result bypass latency | <5 ms | 0.014 ms | PASS |
| Deterministic path p95 latency | <20 ms | 4.811 ms | PASS |
| Full pipeline p95 latency | <200 ms | 7.713 ms | PASS |
| Peak RSS memory footprint | <150 MiB | 112.17 MiB | PASS |
| Eligible output reduction | 50–80%+ | 70.2% (net 70.2%) | PASS |

External competitors (RTK, Context Mode, Headroom, Token Optimizer MCP) were probed via `--compare-external` and reported honestly as `not_installed` in this environment; no third-party numbers are fabricated.

## Documentation & Licensing

- [Монгол хувилбар (README.mn.md)](./README.mn.md)
- [Agent setup & prompt playbook](./docs/agent-setup.md)
- [AGENTS.md](./AGENTS.md)
- [llms.txt](./llms.txt) · [llms-full.txt](./llms-full.txt)
- [Architecture](./docs/architecture.md)
- [Benchmarks & release gates](./docs/benchmarks.md)
- [Competitive analysis](./docs/competitive-analysis.md)
- [Optional local neural reranker](./docs/neural-reranker.md)
- [Distribution rights & license checklist](./docs/distribution-rights.md)
- [Contributing](./CONTRIBUTING.md)
- [Code of conduct](./CODE_OF_CONDUCT.md)
- [Security policy](./SECURITY.md)
- [Third-party licenses](./THIRD_PARTY_LICENSES.md)
- [Changelog](./CHANGELOG.md)
- [MIT License](./LICENSE)
