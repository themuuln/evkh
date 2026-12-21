import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  formatAntigravityPostHookStdout,
  formatAntigravityPreHookStdout,
  processAntigravityPreHook,
  processClaudeCodePreHook,
} from '../src/adapters/hooks.ts';
import { installHarness, uninstallHarness } from '../src/adapters/installer.ts';

describe('PreToolUse assist/enforce hooks & installer lifecycle', () => {
  let ws: string;
  let tmpHome: string;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'evkh-prehook-ws-'));
    tmpHome = mkdtempSync(join(tmpdir(), 'evkh-prehook-home-'));
    writeFileSync(join(ws, 'small.ts'), 'export const x = 1;\n', 'utf8');
    writeFileSync(
      join(ws, 'large.ts'),
      Array.from({ length: 180 }, (_, i) => `export const valueItem${i} = "padding-data-${i}";`).join('\n'),
      'utf8',
    );
    writeFileSync(join(ws, '.env'), 'SECRET=1\n', 'utf8');
  });

  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
    rmSync(tmpHome, { recursive: true, force: true });
  });

  it('allows small files, bounded reads, and missing files; assists or enforces on large/secret reads', () => {
    // Small file always allowed
    assert.equal(
      processClaudeCodePreHook({ tool_name: 'Read', tool_input: { file_path: 'small.ts' } }, { mode: 'enforce', workspaceRoots: [ws] }).decision,
      'allow',
    );
    // Bounded range read always allowed
    assert.equal(
      processClaudeCodePreHook({ tool_name: 'Read', tool_input: { file_path: 'large.ts', offset: 1, limit: 40 } }, { mode: 'enforce', workspaceRoots: [ws] }).decision,
      'allow',
    );
    // Missing file fails open
    assert.equal(
      processClaudeCodePreHook({ tool_name: 'Read', tool_input: { file_path: 'missing.ts' } }, { mode: 'enforce', workspaceRoots: [ws] }).decision,
      'allow',
    );
    // Large file in assist mode allows with recommendation
    const assist = processClaudeCodePreHook({ tool_name: 'Read', tool_input: { file_path: 'large.ts' } }, { mode: 'assist', workspaceRoots: [ws] });
    assert.equal(assist.decision, 'allow');
    assert.match(assist.additionalContext ?? '', /evkh_outline/);
    // Large file in enforce mode denies with suggested evkh_outline
    const enforce = processClaudeCodePreHook({ tool_name: 'Read', tool_input: { file_path: 'large.ts' } }, { mode: 'enforce', workspaceRoots: [ws] });
    assert.equal(enforce.decision, 'deny');
    assert.equal(enforce.suggestedTool, 'evkh_outline');
    // Secret file in enforce mode denies
    const secEnforce = processAntigravityPreHook({ toolName: 'read_file', toolInput: { Path: '.env' } }, { mode: 'enforce', workspaceRoots: [ws] });
    assert.equal(secEnforce.decision, 'deny');
    // Antigravity bounded read allowed
    assert.equal(
      processAntigravityPreHook({ toolName: 'read_file', toolInput: { Path: 'large.ts', StartLine: 10, EndLine: 50 } }, { mode: 'enforce', workspaceRoots: [ws] }).decision,
      'allow',
    );
    // Broad grep in enforce mode denies
    const grepDeny = processClaudeCodePreHook({ tool_name: 'Grep', tool_input: { pattern: 'a' } }, { mode: 'enforce', workspaceRoots: [ws] });
    assert.equal(grepDeny.decision, 'deny');
    assert.equal(grepDeny.suggestedTool, 'evkh_search');
  });

  it('installs and cleanly uninstalls both PreToolUse and PostToolUse managed hooks', () => {
    const inst = installHarness({
      harness: 'claude-code',
      targetDir: tmpHome,
      cliPath: '/abs/dist/cli.js',
      workspaceRoot: ws,
      withHooks: true,
      hookMode: 'enforce',
    });
    assert.equal(inst.settingsPath, join(tmpHome, '.claude', 'settings.json'));
    const cfg = JSON.parse(readFileSync(inst.settingsPath!, 'utf8'));
    assert.equal(cfg.hooks.PreToolUse.length, 1);
    assert.equal(cfg.hooks.PostToolUse.length, 1);
    assert.match(JSON.stringify(cfg.hooks.PreToolUse), /--hook-mode enforce/);

    uninstallHarness({ harness: 'claude-code', targetDir: tmpHome });
    const after = JSON.parse(readFileSync(inst.settingsPath!, 'utf8'));
    assert.equal(after.hooks.PreToolUse.length, 0);
    assert.equal(after.hooks.PostToolUse.length, 0);
  });

  it('installs Antigravity hooks.json preserving existing hooks and handles protojson payloads strictly', () => {
    const agyDir = join(tmpHome, '.gemini', 'config');
    const agyMcp = join(agyDir, 'mcp_config.json');
    const agyHooks = join(agyDir, 'hooks.json');
    writeFileSync(join(ws, 'keep.txt'), 'ok', 'utf8');
    const inst0 = installHarness({ harness: 'antigravity', targetDir: tmpHome, cliPath: '/abs/dist/cli.js' });
    assert.equal(inst0.configPath, agyMcp);
    writeFileSync(
      agyHooks,
      JSON.stringify({ 'secret-read-guard': { PreToolUse: [{ matcher: 'read_file', hooks: [{ type: 'command', command: './keep.sh' }] }] } }, null, 2),
    );

    const inst = installHarness({
      harness: 'antigravity',
      targetDir: tmpHome,
      cliPath: '/abs/dist/cli.js',
      withHooks: true,
      hookMode: 'enforce',
    });
    assert.equal(inst.settingsPath, agyHooks);
    const hooksCfg = JSON.parse(readFileSync(agyHooks, 'utf8'));
    assert.ok(hooksCfg['secret-read-guard'], 'existing hook must be preserved');
    assert.ok(hooksCfg.evkh.PreToolUse);
    assert.ok(hooksCfg.evkh.PostToolUse);
    assert.match(hooksCfg.evkh.PreToolUse[0].hooks[0].command, /--hook-mode enforce/);
    assert.equal(JSON.parse(readFileSync(agyMcp, 'utf8')).hooks, undefined, 'hooks must live in hooks.json, not mcp_config.json');

    // Official protojson { toolCall: { name, args }, cwd, workspacePaths }
    const denyDecision = processAntigravityPreHook(
      { toolCall: { id: 't1', name: 'read_file', args: { Path: 'large.ts' } }, cwd: ws, workspacePaths: [ws] },
      { mode: 'enforce', workspaceRoots: [ws] },
    );
    assert.equal(denyDecision.decision, 'deny');
    assert.deepEqual(Object.keys(formatAntigravityPreHookStdout(denyDecision)).sort(), ['decision', 'reason']);

    const allowDecision = processAntigravityPreHook(
      { toolCall: { id: 't2', name: 'read_file', args: { Path: 'small.ts' } }, cwd: ws, workspacePaths: [ws] },
      { mode: 'enforce', workspaceRoots: [ws] },
    );
    assert.deepEqual(formatAntigravityPreHookStdout(allowDecision), {});
    assert.deepEqual(formatAntigravityPostHookStdout({ folded: false, note: 'no toolResult' }), {});
    assert.deepEqual(formatAntigravityPostHookStdout({ folded: true, overwriteResult: 'folded' }), { overwriteResult: 'folded' });

    // Clean uninstall removes evkh from hooks.json while preserving secret-read-guard
    uninstallHarness({ harness: 'antigravity', targetDir: tmpHome });
    const afterHooks = JSON.parse(readFileSync(agyHooks, 'utf8'));
    assert.equal(afterHooks.evkh, undefined);
    assert.ok(afterHooks['secret-read-guard']);
  });
});
