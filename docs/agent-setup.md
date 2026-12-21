# `evkh` Agent Setup & Prompt Playbook

You can set up **`evkh`** (*эвхэх* — "to fold") simply by pasting one prompt below into your AI coding agent (**Claude Code**, **Google Antigravity**, **OpenAI Codex**, or **OMP / Oh My Pi**).

Related docs: [README](../README.md) · [Architecture](./architecture.md) · [Optional neural reranker](./neural-reranker.md) · [Security policy](../SECURITY.md)

---

## 1. Copy-Paste Setup Prompts for Users

### Standard Local Setup (English — Recommended)

Paste this to Claude Code, Antigravity, Codex, or OMP:

```text
Set up `evkh` (local-first, reversible context folding MCP server) for this coding agent:
1. Confirm `node --version` (>= 20; >= 22.18 to build without Bun) and locate `evkh` (`command -v evkh` or `./dist/cli.js`). If not installed yet and we have a repo clone, run `npm run build` (or install globally with `npm i -g evkh` once published).
2. Run `evkh detect` (or `node dist/cli.js detect`) and tell me which harness I am using and whether it supports MCP and PostToolUse rewriting.
3. Run `evkh install <detected-harness> --dry-run` (for Claude Code or Antigravity, ask me before adding `--with-hooks`; never add hooks on Codex because Codex rejects `updatedMCPToolOutput`). Keep user scope multi-repo (omit `--workspace` so it follows my active cwd).
4. Show me the exact config file path and preview diff, and wait for my confirmation before writing.
5. After I confirm, run the install command, then run `evkh doctor` and verify that the MCP server responds cleanly (`evkh_read` / `evkh_outline` / `evkh_symbol`).
6. Ask if I want to append the concise `evkh` usage rules to `AGENTS.md` or `CLAUDE.md`.
```

### Энгийн локал тохиргоо (Монгол хэлээр)

Claude Code, Antigravity, Codex эсвэл OMP дээрээ доорх промптийг шууд хуулж явуулна уу:

```text
Энэ AI coding agent дээр `evkh` (эвхэх — локал, буцаан сэргээгддэг context folding MCP сервер) тохируулж өгөөч:
1. `node --version` (>= 20; Bun-гүй build хийх бол >= 22.18) шалгаад `evkh` байгаа эсэхийг (`command -v evkh` эсвэл `./dist/cli.js`) олоорой. Байхгүй бол repo дотор `npm run build` ажиллуул (эсвэл npm дээр гарсны дараа `npm i -g evkh`).
2. `evkh detect` ажиллуулаад миний ашиглаж буй harness (claude-code / antigravity / codex / omp), MCP болон PostToolUse hook дэмждэг эсэхийг харуул.
3. `evkh install <harness> --dry-run` ажиллуулаад config файлын зам болон өөрчлөлтийн preview-г харуулаад надаас баталгаажуулалт ав. (Claude Code / Antigravity дээр `--with-hooks` нэмэх эсэхийг асуу; Codex дээр hook бүү нэм.) Олон repo-д ажиллах тул user scope дээр `--workspace` бүү бэхлээрэй.
4. Би зөвшөөрсний дараа суулгаж, `evkh doctor` ажиллуулан шалгаад MCP хэрэгслүүд (`evkh_read`, `evkh_outline`, `evkh_symbol`) хэвийн ажиллаж байгааг баталгаажуул.
5. Хэрэв би хүсвэл `AGENTS.md` эсвэл `CLAUDE.md` файлд `evkh` ашиглах товч дүрмийг нэмж өг.
```

### Project-Only Setup (No Global Home Edits)

Use this when you only want `evkh` enabled inside one repository:

```text
Set up `evkh` ONLY for this repository (`--scope project`):
1. Locate `evkh` (or `dist/cli.js` in the evkh checkout).
2. Run `evkh detect` and preview `evkh install <harness> --scope project --dry-run`.
3. Show me the exact project config file (e.g. `.mcp.json`) and wait for confirmation.
4. After confirmation, install with `--scope project`, verify with `evkh doctor`, and do not modify my global home directory configs.
```

### Second-Machine / Remote Scorer Setup (SSH Tunnel or Tailscale)

Use this when a heavier machine (e.g. an Apple Silicon desktop or home server) runs `evkh serve` or an optional neural reranker while your laptop runs the agent:

```text
Keep `evkh mcp` running LOCALLY on this laptop (for fast root-jailed file access), and point scoring to my remote host running `evkh serve`:
- Prefer an SSH tunnel (`ssh -L 8741:127.0.0.1:8741 <host>`) so the remote server stays bound to `127.0.0.1:8741`.
- If using private Tailscale instead, bind the remote server to the Tailscale IP only (`evkh serve --host <tailscale-ip> --port 8741 --allow-non-loopback`), never `0.0.0.0`.
- Set `EVKH_SCORER_URL="http://127.0.0.1:8741/v1/score"` (or `http://<tailscale-ip>:8741/v1/score`) for `evkh` CLI/MCP, and `SPOTLIGHT_URL="http://.../v1/spotlight"` for OMP.
- Verify `curl http://127.0.0.1:8741/health` returns `"ok": true`, and confirm graceful lexical fallback if the remote host is offline.
```

---

## 2. Deterministic Protocol for Agents Executing Setup

If you are an AI agent asked to install `evkh`, follow these exact steps:

1. **Detect environment:** check `node --version`, locate `evkh` (`command -v evkh`) or built `dist/cli.js`, and run `evkh detect --format json`.
2. **Respect harness capabilities:**

   | Harness | `install` command | MCP stdio | `PreToolUse` / `PostToolUse` hooks |
   | --- | --- | --- | --- |
   | `claude-code` | `evkh install claude-code` *(opt-in `--with-hooks`, `--with-statusline`)* | Yes (`~/.claude.json` or `.mcp.json`) | Opt-in in `~/.claude/settings.json` or `.claude/settings.json` (`updatedToolOutput` + `systemMessage` + live `statusLine`) |
   | `antigravity` | `evkh install antigravity` *(opt-in `--with-hooks`)* | Yes (`mcp_config.json`) | Opt-in (`overwriteResult`, App ≥ 2.38.0 / CLI ≥ 1.5.21) |
   | `codex` | `evkh install codex` | Yes (`~/.codex/config.toml`) | **No** (parser rejects `updatedMCPToolOutput`) |
   | `omp` | `evkh install omp` | Optional | Loopback HTTP (`http://127.0.0.1:8741/v1/spotlight`) + optional `OMP_SPOTLIGHT=1` |

3. **Dry-run first:** always run `evkh install <harness> --dry-run` (without `--workspace` in `--scope user` so global config follows active `cwd` across repositories). Show the exact `configPath` and `preview` to the user and wait for explicit approval before editing any config file.
4. **Apply & verify:** after approval, run the install command, run `evkh doctor`, and smoke-test a read-only call (e.g. `evkh outline README.md` or calling `evkh_stats`).
5. **Undo cleanly if asked:** run `evkh uninstall <harness>` (preserves all non-`evkh` MCP servers and hooks).

---

## 3. Copy-Paste Agent Rules (`AGENTS.md` / `CLAUDE.md`)

Add this compact block to your project or user instructions so your agent actually adopts `evkh` tools instead of always reading entire files:

```markdown
## Context Folding (`evkh`)
- For files larger than ~150 lines, prefer `evkh_outline(path, query)` or `evkh_symbol(name, mode)` before full reads.
- Use `evkh_read(path, query)` for focused reads and incremental diff-on-reread.
- When output contains `[omitted output lines start-end]` and a header `[evkh: snapshot=<id> ...]`, call `evkh_expand(snapshot_id, start, end)` to inspect exact verbatim lines before making assumptions.
- Before rerunning a build/test/search command to find a line you saw earlier, check `evkh_search_artifacts(query)`.
- Never claim a folded or truncated search view is exhaustive; inspect omitted ranges or refine the query when completeness matters.
```

---

## 4. Local vs. Remote Host Guide

| Component | Recommended placement | Why |
| --- | --- | --- |
| `evkh mcp` (9 stdio tools) | **Local** (same machine as your repo) | Direct root-jailed file access, ~5.6 ms deterministic p95, zero open ports |
| `PreToolUse` / `PostToolUse` hooks | **Local** | Must intercept harness tool calls on the client machine |
| Snapshot store & `search-index/` | **Local** | Mode `0o700`/`0o600` per workspace+session |
| `evkh serve` HTTP scorer/folder | **Local or optional remote host** | Useful for OMP clients or offloading an optional neural reranker to a stronger desktop/server |

### Option A: SSH Tunnel (Safest — Zero Exposed Ports)

On the host machine (keeps strict loopback bind):

```bash
evkh serve --host 127.0.0.1 --port 8741
```

On your laptop:

```bash
ssh -N -L 8741:127.0.0.1:8741 <user>@<remote-host>
export EVKH_SCORER_URL="http://127.0.0.1:8741/v1/score"
# For OMP:
export SPOTLIGHT_URL="http://127.0.0.1:8741/v1/spotlight"
```

### Option B: Private Tailscale IP (No Tunnel)

On the host machine:

```bash
evkh serve --host <remote-tailscale-ip> --port 8741 --allow-non-loopback
```

On your laptop:

```bash
export EVKH_SCORER_URL="http://<remote-tailscale-ip>:8741/v1/score"
# For OMP:
export SPOTLIGHT_URL="http://<remote-tailscale-ip>:8741/v1/spotlight"
```

> **Security notice:** `evkh serve` ships without built-in authentication or TLS. Never bind `--host 0.0.0.0` on a public or untrusted network; stick to SSH tunneling, `tailscale serve`, or a private Tailscale IP behind a firewall. If the remote scorer is unreachable, `evkh` automatically falls back to local lexical folding.
