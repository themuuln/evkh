# Benchmarks & Release Gates

All numbers below are reproducible locally with:

```bash
node dist/cli.js bench --format markdown --compare-external
node dist/cli.js eval-session --format markdown
```

## Test Environment

- **Version:** `evkh` v1.0.0
- **Date:** 2026-12-21
- **Runtime:** Node.js `v24.21.0` (`darwin/arm64`)
- **Fixtures:** 23 (22 eligible + 1 short-bypass control, including a real codebase self-read of `src/core/pipeline.ts` and zero-word-overlap Mongolian→English `OOMKilled` recall)
- **External competitors:** Probed via `--compare-external`; RTK, Headroom, and Repomix are not installed on PATH in this environment, so no third-party numbers are fabricated.

## Fixture Suite (23 Fixtures)

Defined in [`src/bench/fixtures.ts`](../src/bench/fixtures.ts):

| Fixture ID | Workload | Eligible | Critical diagnostics checked |
| --- | --- | --- | --- |
| `failing_tsc` | Verbose TypeScript build with 2 errors | Yes | `error TS2345`, file/line, `error TS2322`, `Found 2 errors`, `Process exited with code 2` |
| `failing_tests` | 161-file test run with 1 assertion failure | Yes | `AssertionError`, `Expected: 2499`, `Received: 1999`, `Test Files  1 failed`, `exit code 1` |
| `verbose_build` | Passing Vite bundle output (140 chunks) | Yes | `built in 3.42s`, `exit code 0` |
| `large_grep` | 221-match grep with target buried at line 131 | Yes | `Found 221 matches across 221 files.` |
| `large_ts` | Multi-function TypeScript file (deep scope) | Yes | `LEDGER_DRIFT_LIMIT_EXCEEDED` |
| `large_py` | Multi-function Python file (deep indented scope) | Yes | Query recall on `compute_weighted_entropy`, `math.log2` |
| `repeated_read` | Repeated read after a 1-line edit (incremental diff) | Yes | Query recall on `item-73-hotfix` |
| `large_json` | 90-entry JSON payload with deep failure at index 57 | Yes | `DEADLOCK_DETECTED_ON_TABLE_LEDGER`, `1 job failed` |
| `multilingual` | Mixed Mongolian Cyrillic + CJK + English logs | Yes | `数据库连接池超时`, `支付网关签名验证失败`, `төлбөрийн баталгаажуулалт амжилтгүй` |
| `traceback_diff` | Mixed Python traceback chain + unified git diff | Yes | `Traceback`, `ConnectionResetError`, `Caused by: TimeoutError`, `+    return send(item, timeout=15)`, `exit code 1` |
| `short_bypass` | Short `git status` output (must pass through untouched) | No | `On branch main`, `nothing to commit` |
| `git_status_noisy` | 140 untracked paths + merge conflict `UU` | Yes | `UU src/payments/webhook.ts`, `modified:   src/api/server.ts` |
| `npm_install_fail` | Verbose npm fetches + `ERESOLVE` peer dep conflict | Yes | `ERESOLVE unable to resolve dependency tree`, `peer react@"^19.0.0"`, `exit code 1` |
| `docker_build_fail` | 110 BuildKit `CACHED` layers + failed `RUN` step | Yes | `ERROR: Module not found`, `did not complete successfully: exit code: 1` |
| `kubectl_pods_crash` | 140 healthy `Running` pods + 2 crashing pods | Yes | `payments-cron-9b7f4d`, `CrashLoopBackOff`, `ledger-sync-6c8a2e`, `OOMKilled` |
| `mongolian_inflected` | Query `төлбөр холболт` vs inflected Mongolian text | Yes | Recall on `төлбөрийн баталгаажуулалтын холболтын` |
| `minified_json_error` | Single-line minified JSON API payload with buried error | Yes | `QUOTA_EXCEEDED_REGION_LIMIT`, `1 record failed` |
| `real_codebase_self_read` | Real source read of `src/core/pipeline.ts` | Yes | Recall on `buildHeader`, `processText` |
| `terraform_plan_fail` | 90 `Refreshing state...` lines + resource changes + plan error | Yes | `Plan: 1 to add, 1 to change, 0 to destroy.`, `│ Error: Provider produced inconsistent final plan`, `exit code 1` |
| `gh_actions_ci_fail` | Verbose `##[group]` cache steps + failing CI billing job | Yes | `##[error]Process completed with exit code 1.`, `::error file=tests/billing.test.ts,line=92`, `fail\tintegration-billing`, `exit code 1` |
| `psql_query_and_error` | 110-row `psql` ASCII table dump + deadlock error chain | Yes | `ERROR: deadlock detected`, `DETAIL: Process 14201 waits for ShareLock`, `HINT: See server log`, `(110 rows)` |
| `cloud_deploy_fail` | 95 `CREATE_COMPLETE` ticks + `UPDATE_FAILED` + rollback | Yes | `UPDATE_FAILED AWS::IAM::Policy WorkerPolicy`, `Error: AccessDenied`, `ROLLBACK_IN_PROGRESS`, `https://prod-api.example.workers.dev`, `exit code 1` |
| `cross_lingual_synonym` | Query `санах ой хэтэрсэн гацалт` vs English `OOMKilled` log | Yes | `OOMKilled`, `heap allocation limit exceeded 4096MiB` |

## Strategy Comparison (Measured Locally)

| Strategy | Gross reduction | Net reduction | Diag retention | Evidence recall | Exact recovery | Short bypass | Det p95 | Full p95 | Active CPU | Peak RSS | Modeled $/1k calls* |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `raw` | 0% | 0% | 100% | 100% | 100% | 0.002 ms | 0 ms | 0.004 ms | 85.5% | 71.41 MiB | $3.7629 |
| `unranked_head_tail` | 81.41% | 50.01% | 70.18% | 41.67% | 8.7% | 0.001 ms | 0 ms | 0.012 ms | 96.8% | 108.31 MiB | $1.8186 |
| `lexical_only` | 63.86% | 63.86% | 100% | 100% | 13.04% | 0.003 ms | 0 ms | 3.432 ms | 100% | 124.94 MiB | $1.3296 |
| `evkh_auto` | 71.23% | 71.23% | 100% | 100% | 100% | 0.014 ms | 5.57 ms | 7.18 ms | 93.1% | 108.3 MiB | $1.0605 |
| `evkh_hybrid_sim` *(oracle sim)* | 71.7% | 71.7% | 100% | 100% | 100% | 0.007 ms | 4.521 ms | 5.043 ms | 100% | 146.67 MiB | $1.0436 |

## Release Gates (`evkh_auto`)

| Gate | Target | Observed | Status |
| --- | --- | --- | --- |
| Critical diagnostic retention | 100% | 100% | PASS |
| Exact SHA-256 snapshot recovery | 100% | 100% | PASS |
| Short-result bypass latency | <5 ms | 0.014 ms | PASS |
| Deterministic path p95 latency | <20 ms | 5.57 ms | PASS |
| Full pipeline p95 latency | <200 ms | 7.18 ms | PASS |
| Peak RSS memory footprint | <150 MiB | 108.3 MiB | PASS |
| Eligible output reduction | 50–80%+ | 71.23% (net 71.23%) | PASS |

## Multi-Turn Session Evaluation (`evkh eval-session`)

MCP tool-schema overhead charged honestly on turn 1: **9 tools = 5,767 chars (~1,442 est. tokens; cached at 10% on subsequent turns)**, summing every turn's cache-adjusted billed input:

| Workflow | Turns | Raw est. tok | `evkh`+schema est. tok | Net savings | Cache-adj. savings | Break-even turn | Diag retention | Exact recovery |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `bug_fix_workflow` | 6 | 12,723 | 4,111 | 67.69% | 63.82% | 2 | 100% | 100% |
| `incident_triage_workflow` | 5 | 9,995 | 2,378 | 76.21% | 74.72% | 1 | 100% | 100% |
| `bilingual_infra_workflow` | 5 | 9,770 | 2,437 | 75.06% | 73.43% | 1 | 100% | 100% |

**Overall:** **72.53%** net savings (incl. MCP schema) · **70.01%** cache-adjusted savings · **100%** diagnostic retention · **100%** exact recovery.

## External Competitor Probe (`--compare-external`)

| Tool | Status | Fixtures | Avg reduction | Avg latency | Notes |
| --- | --- | ---: | ---: | ---: | --- |
| RTK | `not_installed` | 0 | — | — | `rtk` not found on PATH; skipped honestly without fabricating metrics. |
| Headroom | `not_installed` | 0 | — | — | `headroom` not found on PATH; skipped honestly without fabricating metrics. |
| Repomix | `not_installed` | 0 | — | — | `repomix` not found on PATH; skipped honestly without fabricating metrics. |

## Methodology Caveats

- \*Modeled cost is an illustrative estimate using script-aware local token estimates (`$3/MTok` uncached input, 50% cache hit at 10% rate), **not** provider-billed usage.
- Token counts are local script-aware estimates (~1.5 chars/token for CJK, ~1.8 chars/token for Cyrillic/Mongolian reflecting BPE fertility disparity per Petrov et al., NeurIPS 2023, and ~4 chars/token for other scripts), not exact tokenizer output from any single LLM vendor.
- Net reduction adds simulated follow-up expansion bytes whenever an evidence needle is omitted (25% of original when a snapshot exists, 50% when no snapshot exists).
- Warm latency uses symmetric median-of-3 measurement across all 5 strategies.
- `evkh_hybrid_sim` is an in-process **oracle score-blending ceiling** (peeks at ground-truth needles to measure blending overhead), **not** a real neural model's accuracy.
- Multi-turn `eval-session` sums every turn's cache-adjusted billed input (`turnRaw = prior * 0.1 + current`), not just the final turn.
- Live billed LLM agent sessions (Claude Code / Codex / Antigravity) remain separate from this local fixture suite; use `evkh verify-transcript <harness> <path>` to measure real exported JSONL transcripts.
