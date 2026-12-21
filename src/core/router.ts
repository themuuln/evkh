import type { ContentType } from './types.ts';

export interface RouteHint {
  tool?: string;
  sourcePath?: string;
  command?: string;
}

const CODE_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|c|h|cc|cpp|hpp|cs|rb|php|swift|scala|sql|sh|zsh)$/i;
const MD_EXT_RE = /\.(?:md|mdx|markdown)$/i;
const JSON_EXT_RE = /\.(?:json|jsonc|ndjson|jsonl)$/i;
const LOG_EXT_RE = /\.(?:log|out)$/i;
const DIFF_EXT_RE = /\.(?:diff|patch)$/i;

export function classifyContent(text: string, hint: RouteHint = {}): ContentType {
  const tool = (hint.tool ?? '').toLowerCase().trim();
  const path = (hint.sourcePath ?? '').toLowerCase().trim();
  const cmd = (hint.command ?? '').toLowerCase().trim();

  if (tool === 'find' || tool === 'glob' || tool === 'fd' || tool.startsWith('find_') || tool.startsWith('glob_')) {
    return 'find';
  }
  if (tool === 'grep' || tool === 'rg' || tool === 'ripgrep' || tool === 'search' || tool.startsWith('grep_')) {
    return 'grep';
  }
  if (tool === 'test' || tool === 'pytest' || tool === 'vitest' || tool === 'jest') return 'test';
  if (tool === 'build' || tool === 'tsc' || tool === 'lint' || tool === 'compile') return 'build';
  if (tool === 'git') return 'git';
  if (tool === 'pkg' || tool === 'npm' || tool === 'pnpm' || tool === 'yarn' || tool === 'pip' || tool === 'cargo') return 'pkg';
  if (tool === 'docker' || tool === 'buildkit' || tool === 'podman') return 'docker';
  if (tool === 'k8s' || tool === 'kubectl' || tool === 'helm') return 'k8s';
  if (tool === 'terraform' || tool === 'tofu' || tool === 'tf') return 'terraform';
  if (tool === 'gh' || tool === 'github' || tool === 'actions' || tool === 'ci') return 'gh';
  if (tool === 'sql' || tool === 'psql' || tool === 'mysql' || tool === 'sqlite' || tool === 'db') return 'sql';
  if (tool === 'cloud' || tool === 'aws' || tool === 'gcloud' || tool === 'wrangler' || tool === 'fly' || tool === 'flyctl' || tool === 'vercel') return 'cloud';
  if (tool === 'diff' || tool === 'patch') return 'diff';
  if (tool === 'json' || tool === 'ndjson') return 'json';
  if (tool === 'log' || tool === 'logs') return 'log';
  if (tool === 'markdown' || tool === 'md') return 'markdown';

  const sample = text.slice(0, 8192);
  const lines = sample.split('\n').slice(0, 80);

  // Explicit diff detection first (high confidence).
  if (
    DIFF_EXT_RE.test(path) ||
    lines.some(l => /^diff --git /.test(l)) ||
    (lines.some(l => /^--- /.test(l)) && lines.some(l => /^\+\+\+ /.test(l)) && lines.some(l => /^@@ -\d+/.test(l)))
  ) {
    return 'diff';
  }

  // Git status / git log detection.
  if (
    /\bgit\s+(?:status|log|branch|stash)\b/.test(cmd) ||
    lines.some(l => /^On branch \S|^Changes (?:to be committed|not staged for commit):|^Untracked files:/.test(l.trim())) ||
    lines.filter(l => /^commit [a-f0-9]{7,40}\b/.test(l.trim())).length >= 2
  ) {
    return 'git';
  }

  // Package manager install/audit logs (npm/pnpm/yarn/bun/pip/cargo).
  if (
    /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add|update|audit)\b|\bpip(?:3)?\s+install\b|\bcargo\s+(?:fetch|add|update)\b/.test(cmd) ||
    lines.some(l => /^>\s*(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add|update|audit)\b/.test(l.trim())) ||
    lines.filter(l => /^(?:npm (?:warn|WARN|ERR!|error)|ERESOLVE\b|added \d+ packages|Downloading \S+|Collecting \S+|Resolving deltas|Progress: resolved|Lockfile is up to date|Successfully installed |http fetch GET \d+)/.test(l.trim())).length >= 2
  ) {
    return 'pkg';
  }

  // Docker / BuildKit build output detection.
  if (
    /\b(?:docker|podman)\s+(?:build|buildx|compose build)\b/.test(cmd) ||
    lines.filter(l => /^(?:#\d+\s+(?:\[|DONE|CACHED|ERROR|transferring|resolve|exporting)|Step \d+\/\d+\s*:|---> (?:Using cache|Running in|[0-9a-f]{12}))/.test(l.trim())).length >= 2
  ) {
    return 'docker';
  }

  // Kubernetes / kubectl / helm output detection.
  if (
    /\b(?:kubectl|helm|k9s)\b/.test(cmd) ||
    (lines.length >= 2 && /^(?:NAMESPACE\s+)?NAME\s+READY\s+STATUS\s+RESTARTS\s+AGE/.test(lines[0].trim())) ||
    lines.filter(l => /\b(?:CrashLoopBackOff|ImagePullBackOff|OOMKilled|ErrImagePull|ContainerCreating|Evicted)\b/.test(l)).length >= 1
  ) {
    return 'k8s';
  }

  // Test suite output detection.
  if (
    /\b(?:pytest|vitest|jest|mocha|go test|cargo test|bun test|node --test|rspec|phpunit)\b/.test(cmd) ||
    lines.some(l => /^(?:PASS|FAIL)\s+\S+\.(?:test|spec)\.|^---\s+(?:PASS|FAIL):|^running \d+ tests?$|^test result:|^TAP version \d+|^ℹ\s+(?:tests|pass|fail)\b|^(?:ok|FAIL)\s+\S+\s+\d+\.\d+s/.test(l.trim()))
  ) {
    return 'test';
  }

  // Build / compiler / linter output detection.
  if (
    /\b(?:tsc|cargo build|cargo check|go build|go vet|eslint|biome|ruff|webpack|vite build|next build|esbuild|make|javac|rustc|gcc|clang)\b/.test(cmd) ||
    lines.filter(l => /\berror\s+TS\d+:|\berror\[E\d+\]:|\bwarning\[|\bCompiling\s+\S+|\bChecking\s+\S+|\bBuilding\s+|\bvite v\d|\bdist\/\S+\s+\d+\.\d+\s*kB|^[^\s]+:\d+:\d+\s*-\s*(?:error|warning)\b/.test(l)).length >= 2
  ) {
    return 'build';
  }

  // Terraform / OpenTofu plan & apply output detection.
  if (
    /\b(?:terraform|tofu)\s+(?:plan|apply|destroy|validate|refresh|init)\b/.test(cmd) ||
    lines.some(l => /^Plan:\s+\d+\s+to add,\s+\d+\s+to change,\s+\d+\s+to destroy|^(?:Terraform|OpenTofu) will perform the following actions:|^Apply complete!\s+Resources:/.test(l.trim())) ||
    lines.filter(l => /^(?:#\s+\S+\s+will be (?:created|updated|destroyed|replaced)|Refreshing state\.\.\.|Reading\.\.\.|Read complete after|│\s*Error:|╷)/.test(l.trim())).length >= 2
  ) {
    return 'terraform';
  }

  // GitHub CLI / GitHub Actions CI logs detection.
  if (
    /\bgh\s+(?:run|pr|issue|workflow|release)\b/.test(cmd) ||
    lines.filter(l => /^(?:##\[(?:group|endgroup|error|warning|notice)\]|::(?:error|warning)\b|(?:pass|fail|skipping)\t\S+\t)/.test(l.trim())).length >= 2
  ) {
    return 'gh';
  }

  // SQL / psql / DB migration output detection.
  if (
    /\b(?:psql|mysql|sqlite3|pg_dump|drizzle-kit|prisma migrate|golang-migrate)\b/.test(cmd) ||
    (lines.length >= 3 && /\|/.test(lines[0]) && /^[-+]+\+[-+]+$/.test(lines[1].trim())) ||
    lines.filter(l => /^(?:ERROR:\s+|FATAL:\s+|DETAIL:\s+|HINT:\s+|LINE \d+:|STATEMENT:\s+|\(\d+ rows?\)$|ALTER TABLE\b|CREATE (?:TABLE|INDEX)\b)/.test(l.trim())).length >= 2
  ) {
    return 'sql';
  }

  // JSON / NDJSON detection.
  const trimmed = text.trim();

  // Cloud CLI (aws / gcloud / wrangler / fly / vercel) deployment & error output.
  if (
    !trimmed.startsWith('{') &&
    !trimmed.startsWith('[') &&
    (/\b(?:aws|gcloud|wrangler|fly|flyctl|vercel)\s+/.test(cmd) ||
      lines.filter(l => /\b(?:ROLLBACK_IN_PROGRESS|CREATE_FAILED|UPDATE_FAILED|DELETE_FAILED|CREATE_COMPLETE|UPDATE_COMPLETE|AccessDenied|ThrottlingException|ClientError|workers\.dev|fly\.dev|vercel\.app)\b/.test(l)).length >= 2)
  ) {
    return 'cloud';
  }

  if (
    JSON_EXT_RE.test(path) ||
    ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']')))
  ) {
    return 'json';
  }
  const nonEmpty = lines.filter(l => l.trim().length > 0).slice(0, 10);
  if (nonEmpty.length >= 4 && nonEmpty.every(l => l.trim().startsWith('{') && l.trim().endsWith('}'))) {
    return 'json';
  }

  // Markdown detection.
  if (MD_EXT_RE.test(path)) return 'markdown';
  if (lines.filter(l => /^#{1,6}\s+\S/.test(l)).length >= 3) return 'markdown';

  // Structured log detection.
  if (
    LOG_EXT_RE.test(path) ||
    lines.filter(l =>
      /(?:^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}|\b(?:INFO|DEBUG|TRACE|WARN|WARNING|ERROR|FATAL|CRITICAL|PANIC)\b|\blevel=(?:info|debug|warn|error|fatal))/.test(
        l,
      ),
    ).length >= Math.min(4, Math.max(2, Math.floor(nonEmpty.length * 0.4)))
  ) {
    return 'log';
  }

  // Grep output heuristic when tool hint wasn't given.
  if (nonEmpty.length >= 5 && nonEmpty.filter(l => /^[^\s:]+:\d+(?::\d+)?:/.test(l)).length >= Math.floor(nonEmpty.length * 0.7)) {
    return 'grep';
  }

  // Source code detection.
  if (
    CODE_EXT_RE.test(path) ||
    lines.filter(l =>
      /^\s*(?:export\s+|import\s+|from\s+\S+\s+import\b|package\s+\w+|func\s+|fn\s+|def\s+|class\s+|interface\s+|type\s+\w+\s*=|const\s+|let\s+|pub\s+(?:fn|struct|enum)|async\s+function\b)/.test(
        l,
      ),
    ).length >= 3
  ) {
    return 'code';
  }

  return 'text';
}
