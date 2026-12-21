import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { processAntigravityPreHook, processClaudeCodePreHook } from '../src/adapters/hooks.ts';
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
    const cfg = JSON.parse(readFileSync(inst.configPath, 'utf8'));
    assert.equal(cfg.hooks.PreToolUse.length, 1);
    assert.equal(cfg.hooks.PostToolUse.length, 1);
    assert.match(JSON.stringify(cfg.hooks.PreToolUse), /--hook-mode enforce/);

    uninstallHarness({ harness: 'claude-code', targetDir: tmpHome });
    const after = JSON.parse(readFileSync(inst.configPath, 'utf8'));
    assert.equal(after.hooks.PreToolUse.length, 0);
    assert.equal(after.hooks.PostToolUse.length, 0);
  });
});
