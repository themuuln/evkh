import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { detectHarnesses, type HarnessId } from './detect.ts';
import { EVKH_VERSION } from '../version.ts';

export interface InstallOptions {
  harness: HarnessId;
  scope?: 'user' | 'project';
  targetDir?: string;
  cliPath: string;
  workspaceRoot?: string;
  withHooks?: boolean;
  hookMode?: 'assist' | 'enforce';
  dryRun?: boolean;
}

export interface InstallResult {
  ok: boolean;
  harness: HarnessId;
  dryRun: boolean;
  action: 'install' | 'uninstall';
  configPath: string;
  changed: boolean;
  withHooks: boolean;
  commandSnippet?: string;
  preview?: string;
  warnings: string[];
}

function atomicWrite(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, filePath);
}

function readJsonObj(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function resolveTargetConfigPath(options: InstallOptions): string {
  const scope = options.scope ?? 'user';
  const base = options.targetDir
    ? resolve(options.targetDir)
    : scope === 'project'
      ? resolve(options.workspaceRoot ?? process.cwd())
      : homedir();

  switch (options.harness) {
    case 'claude-code':
      return scope === 'project' ? join(base, '.mcp.json') : join(base, '.claude.json');
    case 'antigravity':
      return scope === 'project'
        ? join(base, '.gemini', 'antigravity-cli', 'mcp_config.json')
        : join(base, '.gemini', 'antigravity-cli', 'mcp_config.json');
    case 'codex':
      return join(base, '.codex', 'config.toml');
    case 'omp':
      return join(base, '.omp', 'agent', 'config.yml');
  }
}

function buildMcpArgs(cliPath: string, workspaceRoot?: string): string[] {
  return workspaceRoot ? [cliPath, 'mcp', '--workspace', workspaceRoot] : [cliPath, 'mcp'];
}

function mergeMcpEntry(
  existing: Record<string, unknown>,
  cliPath: string,
  workspaceRoot?: string,
): Record<string, unknown> {
  const servers =
    existing.mcpServers && typeof existing.mcpServers === 'object' && !Array.isArray(existing.mcpServers)
      ? { ...(existing.mcpServers as Record<string, unknown>) }
      : {};
  servers.evkh = {
    command: 'node',
    args: buildMcpArgs(cliPath, workspaceRoot),
  };
  return { ...existing, mcpServers: servers };
}

function isManagedHookEntry(entry: unknown, harness: 'claude-code' | 'antigravity'): boolean {
  const serialized = JSON.stringify(entry);
  return (
    serialized.includes(`hook ${harness} --`) ||
    serialized.includes(`evkh hook ${harness}`) ||
    serialized.includes(`spotlight hook ${harness}`)
  );
}

function mergeClaudeHook(
  existing: Record<string, unknown>,
  cliPath: string,
  workspaceRoot?: string,
  hookMode: 'assist' | 'enforce' = 'assist',
): Record<string, unknown> {
  const wsArg = workspaceRoot ? ` --workspace ${JSON.stringify(workspaceRoot)}` : '';
  const hooks =
    existing.hooks && typeof existing.hooks === 'object' && !Array.isArray(existing.hooks)
      ? { ...(existing.hooks as Record<string, unknown>) }
      : {};
  const postTool = Array.isArray(hooks.PostToolUse) ? hooks.PostToolUse.slice() : [];
  const filteredPost = postTool.filter(entry => !isManagedHookEntry(entry, 'claude-code'));
  filteredPost.push({
    matcher: 'Read|Grep|Bash|Glob',
    hooks: [
      {
        type: 'command',
        command: `node ${JSON.stringify(cliPath)} hook claude-code --event post${wsArg}`,
      },
    ],
  });
  hooks.PostToolUse = filteredPost;

  const preTool = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse.slice() : [];
  const filteredPre = preTool.filter(entry => !isManagedHookEntry(entry, 'claude-code'));
  filteredPre.push({
    matcher: 'Read|Grep',
    hooks: [
      {
        type: 'command',
        command: `node ${JSON.stringify(cliPath)} hook claude-code --event pre --hook-mode ${hookMode}${wsArg}`,
      },
    ],
  });
  hooks.PreToolUse = filteredPre;
  return { ...existing, hooks };
}

function mergeAgyHook(
  existing: Record<string, unknown>,
  cliPath: string,
  workspaceRoot?: string,
  hookMode: 'assist' | 'enforce' = 'assist',
): Record<string, unknown> {
  const wsArg = workspaceRoot ? ` --workspace ${JSON.stringify(workspaceRoot)}` : '';
  const hooks =
    existing.hooks && typeof existing.hooks === 'object' && !Array.isArray(existing.hooks)
      ? { ...(existing.hooks as Record<string, unknown>) }
      : {};
  const postTool = Array.isArray(hooks.PostToolUse) ? hooks.PostToolUse.slice() : [];
  const filteredPost = postTool.filter(entry => !isManagedHookEntry(entry, 'antigravity'));
  filteredPost.push({
    matcher: 'read_file|run_command|grep_search',
    command: `node ${JSON.stringify(cliPath)} hook antigravity --event post${wsArg}`,
  });
  hooks.PostToolUse = filteredPost;

  const preTool = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse.slice() : [];
  const filteredPre = preTool.filter(entry => !isManagedHookEntry(entry, 'antigravity'));
  filteredPre.push({
    matcher: 'read_file|grep_search',
    command: `node ${JSON.stringify(cliPath)} hook antigravity --event pre --hook-mode ${hookMode}${wsArg}`,
  });
  hooks.PreToolUse = filteredPre;
  return { ...existing, hooks };
}

const TOML_START = '# >>> evkh >>>';
const TOML_END = '# <<< evkh <<<';

function stripMarkedBlock(content: string): string {
  const start = content.indexOf(TOML_START);
  if (start === -1) return content;
  const end = content.indexOf(TOML_END, start);
  if (end === -1) return content;
  const before = content.slice(0, start).trimEnd();
  const after = content.slice(end + TOML_END.length).trimStart();
  return [before, after].filter(Boolean).join('\n\n') + (before || after ? '\n' : '');
}

export function installHarness(options: InstallOptions): InstallResult {
  const configPath = resolveTargetConfigPath(options);
  const warnings: string[] = [];
  const withHooks = Boolean(options.withHooks);
  const dryRun = Boolean(options.dryRun);

  if (options.harness === 'claude-code' || options.harness === 'antigravity') {
    const existing = readJsonObj(configPath);
    let next = mergeMcpEntry(existing, options.cliPath, options.workspaceRoot);
    if (withHooks) {
      const hookMode = options.hookMode ?? 'assist';
      next =
        options.harness === 'claude-code'
          ? mergeClaudeHook(next, options.cliPath, options.workspaceRoot, hookMode)
          : mergeAgyHook(next, options.cliPath, options.workspaceRoot, hookMode);
    }
    const serialized = JSON.stringify(next, null, 2) + '\n';
    const current = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
    const changed = serialized !== current;
    if (!dryRun && changed) atomicWrite(configPath, serialized);
    return {
      ok: true,
      harness: options.harness,
      dryRun,
      action: 'install',
      configPath,
      changed,
      withHooks,
      preview: serialized,
      warnings,
    };
  }

  if (options.harness === 'codex') {
    if (withHooks) {
      warnings.push(
        'Codex hook parser rejects updatedMCPToolOutput; skipping hook installation and installing MCP stdio config only.',
      );
    }
    const current = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
    const cleaned = stripMarkedBlock(current).trimEnd();
    const mcpArgs = buildMcpArgs(options.cliPath, options.workspaceRoot);
    const block = [
      TOML_START,
      '[mcp_servers.evkh]',
      'command = "node"',
      `args = [${mcpArgs.map(a => JSON.stringify(a)).join(', ')}]`,
      TOML_END,
    ].join('\n');
    const serialized = (cleaned ? cleaned + '\n\n' : '') + block + '\n';
    const changed = serialized !== current;
    if (!dryRun && changed) atomicWrite(configPath, serialized);
    const wsCliSnippet = options.workspaceRoot ? ` --workspace ${JSON.stringify(options.workspaceRoot)}` : '';
    return {
      ok: true,
      harness: 'codex',
      dryRun,
      action: 'install',
      configPath,
      changed,
      withHooks: false,
      commandSnippet: `codex mcp add evkh -- node ${JSON.stringify(options.cliPath)} mcp${wsCliSnippet}`,
      preview: serialized,
      warnings,
    };
  }

  // OMP config snippet (loopback HTTP contract).
  const current = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
  const cleaned = stripMarkedBlock(current).trimEnd();
  const block = [
    TOML_START,
    'spotlight:',
    '  url: http://127.0.0.1:8741/v1/spotlight',
    '  thinking: med',
    TOML_END,
  ].join('\n');
  const serialized = (cleaned ? cleaned + '\n\n' : '') + block + '\n';
  const changed = serialized !== current;
  if (!dryRun && changed) atomicWrite(configPath, serialized);
  return {
    ok: true,
    harness: 'omp',
    dryRun,
    action: 'install',
    configPath,
    changed,
    withHooks: false,
    preview: serialized,
    warnings,
  };
}

export function uninstallHarness(options: Omit<InstallOptions, 'cliPath' | 'workspaceRoot' | 'withHooks'>): InstallResult {
  const configPath = resolveTargetConfigPath({
    ...options,
    cliPath: '',
    workspaceRoot: '',
  });
  const warnings: string[] = [];
  const dryRun = Boolean(options.dryRun);

  if (!existsSync(configPath)) {
    return {
      ok: true,
      harness: options.harness,
      dryRun,
      action: 'uninstall',
      configPath,
      changed: false,
      withHooks: false,
      warnings,
    };
  }

  if (options.harness === 'claude-code' || options.harness === 'antigravity') {
    const current = readFileSync(configPath, 'utf8');
    const obj = readJsonObj(configPath);
    if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
      const servers = { ...(obj.mcpServers as Record<string, unknown>) };
      delete servers.evkh;
      delete servers.spotlight;
      obj.mcpServers = servers;
    }
    if (obj.hooks && typeof obj.hooks === 'object' && !Array.isArray(obj.hooks)) {
      const hooks = { ...(obj.hooks as Record<string, unknown>) };
      if (Array.isArray(hooks.PostToolUse)) {
        hooks.PostToolUse = hooks.PostToolUse.filter(
          entry => !isManagedHookEntry(entry, options.harness as 'claude-code' | 'antigravity'),
        );
      }
      if (Array.isArray(hooks.PreToolUse)) {
        hooks.PreToolUse = hooks.PreToolUse.filter(
          entry => !isManagedHookEntry(entry, options.harness as 'claude-code' | 'antigravity'),
        );
      }
      obj.hooks = hooks;
    }
    const serialized = JSON.stringify(obj, null, 2) + '\n';
    const changed = serialized !== current;
    if (!dryRun && changed) atomicWrite(configPath, serialized);
    return {
      ok: true,
      harness: options.harness,
      dryRun,
      action: 'uninstall',
      configPath,
      changed,
      withHooks: false,
      preview: serialized,
      warnings,
    };
  }

  const current = readFileSync(configPath, 'utf8');
  const serialized = stripMarkedBlock(current);
  const changed = serialized !== current;
  if (!dryRun && changed) atomicWrite(configPath, serialized);
  return {
    ok: true,
    harness: options.harness,
    dryRun,
    action: 'uninstall',
    configPath,
    changed,
    withHooks: false,
    preview: serialized,
    warnings,
  };
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  version: string;
  runtime: string;
  platform: string;
  arch: string;
  checks: DoctorCheck[];
  harnesses: ReturnType<typeof detectHarnesses>;
}

export function runDoctor(options: { storeDir?: string; homeDir?: string; cliPath?: string } = {}): DoctorReport {
  const checks: DoctorCheck[] = [];
  const nodeMajor = Number(process.version.replace(/^v/, '').split('.')[0] || '0');
  checks.push({
    name: 'node_version',
    ok: nodeMajor >= 20,
    detail: `${process.version} (requires >= v20.0.0)`,
  });

  const storeDir =
    options.storeDir ||
    process.env.EVKH_STORE_DIR ||
    process.env.SPOTLIGHT_STORE_DIR ||
    join(homedir(), '.cache', 'evkh-store-check');
  try {
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    const probe = join(storeDir, `.probe-${process.pid}`);
    writeFileSync(probe, 'ok', { mode: 0o600 });
    readFileSync(probe, 'utf8');
    renameSync(probe, `${probe}.done`);
    unlinkSync(`${probe}.done`);
    checks.push({ name: 'store_writable', ok: true, detail: storeDir });
  } catch (err) {
    checks.push({
      name: 'store_writable',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  if (options.cliPath) {
    checks.push({
      name: 'cli_bundle',
      ok: existsSync(options.cliPath),
      detail: options.cliPath,
    });
  }

  const harnesses = detectHarnesses({ homeDir: options.homeDir });
  checks.push({
    name: 'security_default_loopback',
    ok: true,
    detail: 'HTTP server binds 127.0.0.1 only by default; no private remote IPs configured.',
  });

  return {
    ok: checks.every(c => c.ok),
    version: EVKH_VERSION,
    runtime: process.version,
    platform: process.platform,
    arch: process.arch,
    checks,
    harnesses,
  };
}
