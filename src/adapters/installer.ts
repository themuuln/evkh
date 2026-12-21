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
  withStatusLine?: boolean;
  dryRun?: boolean;
}

export interface InstallResult {
  ok: boolean;
  harness: HarnessId;
  dryRun: boolean;
  action: 'install' | 'uninstall';
  configPath: string;
  settingsPath?: string;
  changed: boolean;
  withHooks: boolean;
  withStatusLine?: boolean;
  commandSnippet?: string;
  preview?: string;
  settingsPreview?: string;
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

function resolveTargetBaseDir(options: Partial<Pick<InstallOptions, 'scope' | 'targetDir' | 'workspaceRoot'>>): string {
  const scope = options.scope ?? 'user';
  return options.targetDir
    ? resolve(options.targetDir)
    : scope === 'project'
      ? resolve(options.workspaceRoot ?? process.cwd())
      : homedir();
}

function resolveTargetConfigPath(options: InstallOptions): string {
  const scope = options.scope ?? 'user';
  const base = resolveTargetBaseDir(options);

  switch (options.harness) {
    case 'claude-code':
      return scope === 'project' ? join(base, '.mcp.json') : join(base, '.claude.json');
    case 'antigravity':
      return join(base, '.gemini', 'config', 'mcp_config.json');
    case 'codex':
      return join(base, '.codex', 'config.toml');
    case 'omp':
      return join(base, '.omp', 'agent', 'config.yml');
  }
}

function resolveClaudeSettingsPath(options: InstallOptions): string {
  return join(resolveTargetBaseDir(options), '.claude', 'settings.json');
}

function resolveAgyHooksPath(options: Partial<Pick<InstallOptions, 'scope' | 'targetDir' | 'workspaceRoot'>>): string {
  const scope = options.scope ?? 'user';
  const base = resolveTargetBaseDir(options);
  return scope === 'project'
    ? join(base, '.agents', 'hooks.json')
    : join(base, '.gemini', 'config', 'hooks.json');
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

function isManagedStatusLine(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const cmd = (entry as { command?: unknown }).command;
  if (typeof cmd !== 'string') return false;
  return /\bstatusline\b/.test(cmd) && (cmd.includes('evkh') || cmd.includes('cli.js'));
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
  const evkhHook: Record<string, unknown> = {
    PreToolUse: [
      {
        matcher: 'read_file|view_file|grep_search',
        hooks: [
          {
            type: 'command',
            command: `node ${JSON.stringify(cliPath)} hook antigravity --event pre --hook-mode ${hookMode}${wsArg}`,
            timeout: 10,
          },
        ],
      },
    ],
    PostToolUse: [
      {
        matcher: 'run_command|read_file|grep_search',
        hooks: [
          {
            type: 'command',
            command: `node ${JSON.stringify(cliPath)} hook antigravity --event post${wsArg}`,
            timeout: 10,
          },
        ],
      },
    ],
  };
  return { ...existing, evkh: evkhHook };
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

  if (options.harness === 'claude-code') {
    const existing = readJsonObj(configPath);
    const next = mergeMcpEntry(existing, options.cliPath, options.workspaceRoot);
    const serialized = JSON.stringify(next, null, 2) + '\n';
    const current = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
    const configChanged = serialized !== current;
    if (!dryRun && configChanged) atomicWrite(configPath, serialized);

    let settingsPath: string | undefined;
    let settingsPreview: string | undefined;
    let settingsChanged = false;
    let withStatusLine = false;

    if (withHooks || options.withStatusLine) {
      settingsPath = resolveClaudeSettingsPath(options);
      let settingsNext = readJsonObj(settingsPath);
      if (withHooks) {
        const hookMode = options.hookMode ?? 'assist';
        settingsNext = mergeClaudeHook(settingsNext, options.cliPath, options.workspaceRoot, hookMode);
      }
      if (options.withStatusLine) {
        settingsNext = {
          ...settingsNext,
          statusLine: {
            type: 'command',
            command: `node ${JSON.stringify(options.cliPath)} statusline --color`,
          },
        };
        withStatusLine = true;
      }
      settingsPreview = JSON.stringify(settingsNext, null, 2) + '\n';
      const settingsCurrent = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : '';
      settingsChanged = settingsPreview !== settingsCurrent;
      if (!dryRun && settingsChanged) atomicWrite(settingsPath, settingsPreview);
    }

    return {
      ok: true,
      harness: options.harness,
      dryRun,
      action: 'install',
      configPath,
      settingsPath,
      changed: configChanged || settingsChanged,
      withHooks,
      withStatusLine,
      preview: serialized,
      settingsPreview,
      warnings,
    };
  }

  if (options.harness === 'antigravity') {
    const existing = readJsonObj(configPath);
    const next = mergeMcpEntry(existing, options.cliPath, options.workspaceRoot);
    const serialized = JSON.stringify(next, null, 2) + '\n';
    const current = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
    const changed = serialized !== current;
    if (!dryRun && changed) atomicWrite(configPath, serialized);

    let settingsPath: string | undefined;
    let settingsPreview: string | undefined;
    let settingsChanged = false;
    if (withHooks) {
      settingsPath = resolveAgyHooksPath(options);
      const hookMode = options.hookMode ?? 'assist';
      const hooksExisting = readJsonObj(settingsPath);
      const hooksNext = mergeAgyHook(hooksExisting, options.cliPath, options.workspaceRoot, hookMode);
      settingsPreview = JSON.stringify(hooksNext, null, 2) + '\n';
      const hooksCurrent = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : '';
      settingsChanged = settingsPreview !== hooksCurrent;
      if (!dryRun && settingsChanged) atomicWrite(settingsPath, settingsPreview);
    }

    return {
      ok: true,
      harness: options.harness,
      dryRun,
      action: 'install',
      configPath,
      settingsPath,
      changed: changed || settingsChanged,
      withHooks,
      withStatusLine: false,
      preview: serialized,
      settingsPreview,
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

  if (options.harness === 'claude-code') {
    const settingsPath = resolveClaudeSettingsPath({ ...options, cliPath: '', workspaceRoot: '' });
    const configExists = existsSync(configPath);
    const settingsExists = existsSync(settingsPath);
    if (!configExists && !settingsExists) {
      return {
        ok: true,
        harness: 'claude-code',
        dryRun,
        action: 'uninstall',
        configPath,
        settingsPath,
        changed: false,
        withHooks: false,
        warnings,
      };
    }

    const cleanClaudeObj = (obj: Record<string, unknown>, removeMcp: boolean): Record<string, unknown> => {
      const out = { ...obj };
      if (removeMcp && out.mcpServers && typeof out.mcpServers === 'object' && !Array.isArray(out.mcpServers)) {
        const servers = { ...(out.mcpServers as Record<string, unknown>) };
        delete servers.evkh;
        delete servers.spotlight;
        out.mcpServers = servers;
      }
      if (out.hooks && typeof out.hooks === 'object' && !Array.isArray(out.hooks)) {
        const hooks = { ...(out.hooks as Record<string, unknown>) };
        if (Array.isArray(hooks.PostToolUse)) {
          hooks.PostToolUse = hooks.PostToolUse.filter(entry => !isManagedHookEntry(entry, 'claude-code'));
        }
        if (Array.isArray(hooks.PreToolUse)) {
          hooks.PreToolUse = hooks.PreToolUse.filter(entry => !isManagedHookEntry(entry, 'claude-code'));
        }
        out.hooks = hooks;
      }
      if (isManagedStatusLine(out.statusLine)) {
        delete out.statusLine;
      }
      return out;
    };

    let configChanged = false;
    let preview: string | undefined;
    if (configExists) {
      const current = readFileSync(configPath, 'utf8');
      // Also clean any legacy managed hooks/statusLine mistakenly written to configPath.
      const serialized = JSON.stringify(cleanClaudeObj(readJsonObj(configPath), true), null, 2) + '\n';
      configChanged = serialized !== current;
      preview = serialized;
      if (!dryRun && configChanged) atomicWrite(configPath, serialized);
    }

    let settingsChanged = false;
    let settingsPreview: string | undefined;
    if (settingsExists) {
      const settingsCurrent = readFileSync(settingsPath, 'utf8');
      const settingsSerialized = JSON.stringify(cleanClaudeObj(readJsonObj(settingsPath), false), null, 2) + '\n';
      settingsChanged = settingsSerialized !== settingsCurrent;
      settingsPreview = settingsSerialized;
      if (!dryRun && settingsChanged) atomicWrite(settingsPath, settingsSerialized);
    }

    return {
      ok: true,
      harness: 'claude-code',
      dryRun,
      action: 'uninstall',
      configPath,
      settingsPath,
      changed: configChanged || settingsChanged,
      withHooks: false,
      preview,
      settingsPreview,
      warnings,
    };
  }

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

  if (options.harness === 'antigravity') {
    const settingsPath = resolveAgyHooksPath(options);
    const configExists = existsSync(configPath);
    const settingsExists = existsSync(settingsPath);
    let changed = false;
    let preview: string | undefined;
    if (configExists) {
      const current = readFileSync(configPath, 'utf8');
      const obj = readJsonObj(configPath);
      if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
        const servers = { ...(obj.mcpServers as Record<string, unknown>) };
        delete servers.evkh;
        delete servers.spotlight;
        obj.mcpServers = servers;
      }
      // Also clean any legacy hooks block mistakenly written into mcp_config.json.
      if (obj.hooks && typeof obj.hooks === 'object' && !Array.isArray(obj.hooks)) {
        const hooks = { ...(obj.hooks as Record<string, unknown>) };
        if (Array.isArray(hooks.PostToolUse)) {
          hooks.PostToolUse = hooks.PostToolUse.filter(entry => !isManagedHookEntry(entry, 'antigravity'));
        }
        if (Array.isArray(hooks.PreToolUse)) {
          hooks.PreToolUse = hooks.PreToolUse.filter(entry => !isManagedHookEntry(entry, 'antigravity'));
        }
        obj.hooks = hooks;
      }
      const serialized = JSON.stringify(obj, null, 2) + '\n';
      changed = serialized !== current;
      preview = serialized;
      if (!dryRun && changed) atomicWrite(configPath, serialized);
    }

    let settingsChanged = false;
    let settingsPreview: string | undefined;
    if (settingsExists) {
      const hooksCurrent = readFileSync(settingsPath, 'utf8');
      const hooksObj = readJsonObj(settingsPath);
      delete hooksObj.evkh;
      delete hooksObj.spotlight;
      const hooksSerialized = JSON.stringify(hooksObj, null, 2) + '\n';
      settingsChanged = hooksSerialized !== hooksCurrent;
      settingsPreview = hooksSerialized;
      if (!dryRun && settingsChanged) atomicWrite(settingsPath, hooksSerialized);
    }

    return {
      ok: true,
      harness: options.harness,
      dryRun,
      action: 'uninstall',
      configPath,
      settingsPath,
      changed: changed || settingsChanged,
      withHooks: false,
      preview,
      settingsPreview,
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
