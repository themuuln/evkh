# AGENTS.md

Instructions for AI coding agents installing, using, or contributing to **`evkh`** (*эвхэх* — "to fold"). For full machine-readable docs, see [`llms.txt`](./llms.txt) and [`llms-full.txt`](./llms-full.txt).

## Installing `evkh` for a User

1. Check `node --version` (`>= 20`; `>= 22.18` to build without Bun) and locate `evkh` (`command -v evkh` or `./dist/cli.js`).
2. Run `evkh detect` (or `node dist/cli.js detect`) to identify installed harnesses and verified capabilities.
3. Run `evkh install <harness> --dry-run`, show the exact config path and preview, and wait for user approval before writing.
   - Omit `--workspace` in `--scope user` so `evkh` follows active `cwd` across multiple repositories.
   - Ask before enabling `--with-hooks` on `claude-code` or `antigravity`.
   - Never enable hooks on `codex` (Codex rejects `updatedMCPToolOutput`; MCP stdio only).
4. After approval, apply the install, verify with `evkh doctor`, and ask if the user wants the `evkh` usage rules from [`docs/agent-setup.md`](./docs/agent-setup.md) added to their `AGENTS.md` or `CLAUDE.md`.

## Using `evkh` Tools When Enabled

- For files larger than ~150 lines, prefer `evkh_outline(path, query)` or `evkh_symbol(name, mode)` before full reads.
- Use `evkh_read(path, query)` for focused reads and incremental diff-on-reread.
- When output contains `[omitted output lines start-end]` and `[evkh: snapshot=<id> ...]`, call `evkh_expand(snapshot_id, start, end)` to inspect exact verbatim lines before guessing.
- Check `evkh_search_artifacts(query)` before rerunning a build/test/search command to locate earlier output.
- Never claim folded or truncated search views are exhaustive.

## Contributing to This Repository

Keep these invariants intact:

1. **Zero runtime npm dependencies** — Node.js / Bun built-ins only.
2. **No third-party model weights, no datasets** — the only bundled model is our own line ranker (`src/core/line-model-data.ts`, generated: never edit by hand); its features in `src/core/line-model.ts` must match training. Optional rerankers sit strictly behind `--scorer-url` / `EVKH_SCORER_URL` or `scripts/rerank_worker.py`.
3. **Zero shell execution over MCP** — `evkh mcp` exposes only read/outline/symbol/search/expand/fold/stats/store tools.
4. **1-based exact recovery invariant** — `[omitted output lines start-end]` must map 1-to-1 to original snapshot lines.
5. **Erasable TypeScript syntax** — use `import type` and explicit `.ts` relative extensions; avoid `enum`, `namespace`, and parameter properties.
6. **Verify before finishing:** `npm run typecheck`, `npm run build` (and `npm run build:node`), `npm test` (and `npm run test:bun`), `npm run release:check`.
7. **Honest measurements** — never fabricate competitor metrics or present local token estimates as provider-billed usage.
