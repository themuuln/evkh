import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type HarnessId = 'claude-code' | 'antigravity' | 'codex' | 'omp';

export interface HarnessDetection {
  id: HarnessId;
  name: string;
  installed: boolean;
  binary?: string;
  version?: string;
  configPath: string;
  configExists: boolean;
  mcpSupported: boolean;
  hookRewriteSupported: boolean;
  hookField?: 'updatedToolOutput' | 'overwriteResult';
  lastUserInputSupported?: boolean;
  notes: string[];
}

export interface DetectProbes {
  homeDir?: string;
  which?: (bin: string) => string | undefined;
  readVersion?: (bin: string) => string | undefined;
}

function defaultWhich(bin: string): string | undefined {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  const res = spawnSync(cmd, [bin], { encoding: 'utf8', timeout: 2000 });
  if (res.status === 0 && res.stdout.trim()) return res.stdout.trim().split(/\r?\n/)[0];
  return undefined;
}

function defaultReadVersion(bin: string): string | undefined {
  const res = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 2000 });
  if (res.status === 0) {
    const out = (res.stdout || res.stderr).trim().split('\n')[0];
    return out || undefined;
  }
  return undefined;
}

export function compareSemver(a: string | undefined, b: string): number {
  if (!a) return -1;
  const parse = (s: string) => {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(s);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
  };
  const va = parse(a);
  const vb = parse(b);
  if (!va || !vb) return -1;
  for (let i = 0; i < 3; i++) {
    if (va[i] !== vb[i]) return va[i] > vb[i] ? 1 : -1;
  }
  return 0;
}

export function detectHarnesses(probes: DetectProbes = {}): HarnessDetection[] {
  const home = probes.homeDir ?? homedir();
  const which = probes.which ?? defaultWhich;
  const readVersion = probes.readVersion ?? defaultReadVersion;

  const claudeBin = which('claude');
  const claudeCfg = join(home, '.claude.json');
  const agyBin = which('agy');
  const agyCfg = join(home, '.gemini', 'config', 'mcp_config.json');
  const agyVer = agyBin ? readVersion(agyBin) : undefined;
  const agyHookOk = agyVer ? compareSemver(agyVer, '1.5.21') >= 0 : false;
  const agyIntentOk = agyVer ? compareSemver(agyVer, '1.5.22') >= 0 : false;

  const codexBin = which('codex');
  const codexCfg = join(home, '.codex', 'config.toml');
  const ompBin = which('omp');
  const ompCfg = join(home, '.omp', 'agent', 'config.yml');

  return [
    {
      id: 'claude-code',
      name: 'Claude Code',
      installed: Boolean(claudeBin || existsSync(claudeCfg)),
      binary: claudeBin,
      version: claudeBin ? readVersion(claudeBin) : undefined,
      configPath: claudeCfg,
      configExists: existsSync(claudeCfg),
      mcpSupported: true,
      hookRewriteSupported: true,
      hookField: 'updatedToolOutput',
      notes: [
        'Supports local stdio MCP.',
        'Opt-in PostToolUse hook uses shape-compatible updatedToolOutput (never updatedMCPToolOutput).',
      ],
    },
    {
      id: 'antigravity',
      name: 'Google Antigravity',
      installed: Boolean(
        agyBin ||
          existsSync(agyCfg) ||
          existsSync(join(home, '.gemini', 'config')) ||
          existsSync(join(home, '.gemini', 'antigravity-cli')),
      ),
      binary: agyBin,
      version: agyVer,
      configPath: agyCfg,
      configExists: existsSync(agyCfg),
      mcpSupported: true,
      hookRewriteSupported: agyVer ? agyHookOk : true,
      hookField: 'overwriteResult',
      lastUserInputSupported: agyVer ? agyIntentOk : false,
      notes: [
        'Supports local stdio MCP via mcp_config.json.',
        'PostToolUse overwriteResult requires App >= 2.38.0 or CLI >= 1.5.21.',
        'lastUserInput requires CLI >= 1.5.22; hook degrades safely when missing.',
      ],
    },
    {
      id: 'codex',
      name: 'OpenAI Codex',
      installed: Boolean(codexBin || existsSync(codexCfg)),
      binary: codexBin,
      version: codexBin ? readVersion(codexBin) : undefined,
      configPath: codexCfg,
      configExists: existsSync(codexCfg),
      mcpSupported: true,
      hookRewriteSupported: false,
      notes: [
        'Supports local stdio MCP (codex mcp add evkh -- node <cli.js> mcp).',
        'Inspected Codex hook parser rejects updatedMCPToolOutput; native output rewriting is NOT enabled.',
      ],
    },
    {
      id: 'omp',
      name: 'Oh My Pi (OMP)',
      installed: Boolean(ompBin || existsSync(ompCfg)),
      binary: ompBin,
      version: ompBin ? readVersion(ompBin) : undefined,
      configPath: ompCfg,
      configExists: existsSync(ompCfg),
      mcpSupported: true,
      hookRewriteSupported: true,
      notes: [
        'Compatible with POST /v1/score and OMP alias POST /v1/spotlight (http://127.0.0.1:8741/v1/spotlight).',
        'Optional extension loads when OMP_SPOTLIGHT=1.',
      ],
    },
  ];
}
