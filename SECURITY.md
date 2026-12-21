# Security Policy

`evkh` is designed to run strictly locally inside a user-controlled workspace with minimal attack surface.

## Security Model & Guarantees

| Boundary | Enforcement | Implementation |
| --- | --- | --- |
| **Workspace root jail** | Canonical `realpath` validation blocks `..` traversal, leaf symlinks, and parent-directory symlinks pointing outside configured workspace roots | `src/core/security.ts` (`resolveSafeWorkspacePath`) |
| **Secret path exclusion** | Blocks `.env` and `.env.*` (allows `.env.example`, `.env.sample`, `.env.template`, `.env.dist`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.age`, `*.gpg`, SSH keys (`id_rsa`, `id_ed25519`, `id_ecdsa`, `id_dsa`), `.npmrc`, `.netrc`, `.pypirc`, `.pgpass`, `.htpasswd`, `auth*.token`, `credentials.json`, `service-account*.json`, `.aws/credentials`, `.kube/config`, `.git/config`, `.ssh/`, `.gnupg/`, and `*secret*` key/config files | `src/core/security.ts` (`isSecretPath`) |
| **Secret content non-caching** | Scans full payloads up to 5 MiB (in overlapping 256 KiB chunks) for private keys, AWS/Google/Stripe/GitHub/Slack/API keys, DB URLs with embedded credentials, JWTs, and Bearer headers; refuses to persist matching payloads to disk and passes them through verbatim without caching. PostToolUse hooks also skip secret-bearing `file_path` inputs | `src/core/security.ts` (`detectSecretContent`), `src/core/pipeline.ts`, `src/adapters/hooks.ts` |
| **ReDoS regex guard** | Rejects empty patterns, patterns > 256 chars, and nested-quantifier / catastrophic-backtracking regex shapes in workspace and artifact searches | `src/core/security.ts` (`compileSafeRegExp`), `src/core/pipeline.ts`, `src/core/artifacts.ts` |
| **Binary & size guards** | Skips files containing NUL bytes or excessive control characters and enforces `maxFileBytes` (default 5 MiB) | `src/core/security.ts`, `src/core/pipeline.ts` |
| **No shell execution over MCP** | `evkh mcp` exposes only 9 file/symbol/text tools (`evkh_read`, `evkh_outline`, `evkh_symbol`, `evkh_search`, `evkh_expand`, `evkh_search_artifacts`, `evkh_fold`, `evkh_stats`, `evkh_store_manage`). It provides zero shell, command, or code-execution tools | `src/mcp/server.ts` |
| **Loopback-only HTTP default** | `evkh serve` and `evkh dashboard` bind `127.0.0.1` by default and throw on non-loopback hosts unless `--allow-non-loopback` (`allowNonLoopback: true`) is explicitly passed | `src/server/http.ts`, `src/cli.ts` |
| **HTTP request hardening** | Rejects non-loopback browser `Origin` headers (`403`), enforces 2 MiB max request body (`413`), strict JSON validation (`400`), method checks (`405`), concurrency limits (`429`) on `/v1/score`, `/v1/spotlight`, and `/v1/fold`, `Cache-Control: no-store`, and `X-Content-Type-Options: nosniff` | `src/server/http.ts` |
| **Private local storage** | Snapshot directories use mode `0o700`; blobs, `index.json`, and `ledger.jsonl` use mode `0o600` with `index.lock` exclusive file locking and atomic temp+rename writes. Cross-workspace and cross-session snapshot lookups return `forbidden` | `src/core/store.ts` |
| **Data integrity** | Every snapshot stores a SHA-256 digest and verifies it on every `expand` call, returning `corrupted` on mismatch. Supports explicit `store delete`, `store prune`, `store clear`, and `store purge` | `src/core/store.ts` |
| **No telemetry or cloud calls** | Zero outbound network calls by default, zero bundled third-party dependencies, and zero bundled model weights | `package.json`, `THIRD_PARTY_LICENSES.md` |

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.0.x` | Yes |

## Reporting a Vulnerability

If you discover a security issue (such as a workspace root escape, symlink bypass, secret caching leak, cross-session snapshot disclosure, or HTTP request vulnerability):

1. **Do not** open a public issue or post exploit details in a public community forum.
2. Contact the maintainer privately through GitHub private security advisories: `https://github.com/themuuln/evkh/security/advisories/new`.
3. Include the `evkh` version, Node.js/Bun version, OS, reproduction steps, and expected vs. observed behavior.

## Out of Scope / User Responsibilities

- Passing `--allow-non-loopback` to `evkh serve` disables the loopback safety guard; place authentication and TLS in front of any non-loopback deployment.
- Optional user-supplied HTTP or Python neural scorers configured via `EVKH_URL`/`SPOTLIGHT_URL` or `localWorker` are outside `evkh`'s zero-dependency core boundary; verify their security and licenses separately.
- `evkh fold` operates on whatever text a caller pipes to `stdin`; avoid piping raw secrets into untrusted environments (`evkh` automatically suppresses snapshot caching when high-confidence secret patterns are detected).
