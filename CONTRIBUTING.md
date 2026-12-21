# Contributing to `evkh`

Thank you for contributing to `evkh` (*эвхэх* — "to fold").

## Core Constraints

Before opening a PR, please keep these design invariants intact:

1. **Zero runtime npm dependencies** — use Node.js / Bun built-ins only.
2. **Zero bundled model weights or datasets** — optional neural rerankers live strictly behind the pluggable scorer interface or `scripts/rerank_worker.py`.
3. **Zero shell execution over MCP** — `evkh mcp` exposes read/outline/symbol/search/expand/fold/stats/store tools only.
4. **1-based exact recovery invariant** — every omission marker `[omitted output lines start-end]` must map 1-to-1 to original snapshot lines so `evkh_expand` always recovers verbatim text.
5. **Erasable TypeScript syntax** — avoid `enum`, `namespace`, and parameter properties; use `import type` and explicit `.ts` relative extensions so Node.js type stripping, Bun, and `tsc --noEmit` all work seamlessly.
6. **Honest measurements** — never fabricate third-party competitor numbers or present local token estimates as provider-billed usage.

## Local Development

### Pure Node.js workflow (no Bun needed)

```bash
node --version          # >= 22.18 (Node 24+ recommended)
npm run build:node      # strips types into dist/ using node:module stripTypeScriptTypes
npm test                # runs all Node.js test suites
node dist/cli.js doctor
node dist/cli.js bench --format markdown
npm run eval:session
npm run release:check
```

### Bun bundle workflow (produces compact single-file `dist/cli.js` + `dist/index.js`)

```bash
npm run typecheck       # strict tsc --noEmit (uses types/node-builtins.d.ts offline)
npm run build:bun       # builds single-file ESM bundles
npm test
npm run test:bun
npm pack --dry-run
```

## Pull Request Checklist

- [ ] `npm run typecheck` passes with 0 errors.
- [ ] `npm run build:node` AND `npm run build:bun` succeed (when Bun is installed).
- [ ] `npm test` (and `npm run test:bun`) pass 100% with zero skipped failures.
- [ ] `node dist/cli.js bench --format markdown` passes all 7 release gates.
- [ ] `npm run eval:session` and `npm run release:check` pass with zero failures.
- [ ] New format parsers preserve 100% of error lines, exit codes, and truncation notices.
- [ ] Security-sensitive changes include traversal, symlink, or secret-blocking regression tests.
- [ ] Documentation links resolve cleanly with zero broken relative paths.
