## Summary

<!-- Describe what this PR changes and why. -->

## Core Invariants Checklist

- [ ] **Zero runtime npm dependencies** (Node.js / Bun built-ins only)
- [ ] **Zero bundled model weights or datasets**
- [ ] **Zero shell execution tools exposed over MCP**
- [ ] **1-based exact recovery invariant** preserved (`[omitted output lines start-end]` maps 1-to-1 to snapshot lines)
- [ ] **Erasable TypeScript syntax** (`import type`, explicit `.ts` relative extensions; no `enum`/`namespace`/parameter properties)
- [ ] **Honest measurements** (no fabricated competitor numbers; local estimates clearly labeled)

## Verification

- [ ] `npm run typecheck`
- [ ] `npm run build:node && npm test`
- [ ] `npm run build && npm run test:bun`
- [ ] `npm run release:check`
