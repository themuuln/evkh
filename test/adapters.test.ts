import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { detectHarnesses } from '../src/adapters/detect.ts';
import { processAntigravityHook, processClaudeCodeHook, processCodexHook } from '../src/adapters/hooks.ts';
import { installHarness, runDoctor, uninstallHarness } from '../src/adapters/installer.ts';
import { EvkhEngine } from '../src/core/pipeline.ts';

describe('harness adapters, detect, installer, uninstall, and doctor', () => {
  let tmpHome: string;
  let ws: string;
  let storeDir: string;

  beforeEach(() => {
    tmpHome = mkdtempSync(join(tmpdir(), 'spotlight-home-'));
    ws = mkdtempSync(join(tmpdir(), 'spotlight-ad-ws-'));
    storeDir = mkdtempSync(join(tmpdir(), 'spotlight-ad-store-'));
  });

  afterEach(() => {
    rmSync(tmpHome, { recursive: true, force: true });
    rmSync(ws, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  });

  it('detects harnesses and reports exact verified hook capabilities', () => {
    const detected = detectHarnesses({
      homeDir: tmpHome,
      which: bin => (bin === 'claude' || bin === 'agy' || bin === 'codex' ? `/usr/bin/${bin}` : undefined),
      readVersion: bin => (bin.endsWith('agy') ? '1.5.22' : '1.0.0'),
    });
    const claude = detected.find(d => d.id === 'claude-code')!;
    const agy = detected.find(d => d.id === 'antigravity')!;
    const codex = detected.find(d => d.id === 'codex')!;
    assert.equal(claude.hookField, 'updatedToolOutput');
    assert.equal(agy.hookField, 'overwriteResult');
    assert.equal(agy.hookRewriteSupported, true);
    assert.equal(agy.lastUserInputSupported, true);
    assert.equal(codex.hookRewriteSupported, false);
  });

  it('processes Claude Code, Antigravity, and Codex hook transcripts safely', async () => {
    const engine = new EvkhEngine({ workspaceRoots: [ws], storeDir });
    const big = Array.from({ length: 120 }, (_, i) => `item ${i}: ${i === 65 ? 'hookNeedleValue' : 'routine output text'}`).join('\n');

    // Claude Code: plain string shape
    const cc1 = await processClaudeCodeHook({ tool_name: 'Read', tool_input: { path: 'a.ts' }, tool_response: big, prompt: 'hookNeedleValue' }, engine);
    assert.equal(cc1.folded, true);
    assert.equal(typeof cc1.updatedToolOutput, 'string');
    assert.match(cc1.updatedToolOutput as string, /hookNeedleValue/);

    // Claude Code: already folded bypass
    const ccAgain = await processClaudeCodeHook({ tool_name: 'Read', tool_response: cc1.updatedToolOutput }, engine);
    assert.equal(ccAgain.folded, false);

    // Claude Code: content array shape
    const ccArr = await processClaudeCodeHook(
      { tool_name: 'Grep', tool_input: { pattern: 'hookNeedleValue' }, tool_response: { content: [{ type: 'text', text: big }] } },
      engine,
    );
    assert.equal(ccArr.folded, true);
    assert.ok(Array.isArray((ccArr.updatedToolOutput as any).content));

    // Claude Code: unknown schema & non-bash error bypass
    assert.equal((await processClaudeCodeHook({ tool_name: 'Read', tool_response: { weird: 123 } }, engine)).folded, false);
    assert.equal((await processClaudeCodeHook({ tool_name: 'Read', is_error: true, tool_response: big }, engine)).folded, false);

    // Antigravity: overwriteResult without lastUserInput (CLI 1.5.21 compat)
    const agy1 = await processAntigravityHook({ toolName: 'read_file', toolInput: { query: 'hookNeedleValue' }, toolResult: big }, engine);
    assert.equal(agy1.folded, true);
    assert.match(agy1.overwriteResult!, /hookNeedleValue/);

    // Codex: intentional pass-through
    const cx = processCodexHook({ tool_response: big });
    assert.equal(cx.folded, false);
    assert.equal(cx.supported, false);
  });

  it('installs (dry-run + real), preserves existing config entries, and cleanly uninstalls in temp home', () => {
    const claudeCfg = join(tmpHome, '.claude.json');
    writeFileSync(claudeCfg, JSON.stringify({ mcpServers: { other: { command: 'echo' } }, customKey: 42 }, null, 2));

    const dry = installHarness({
      harness: 'claude-code',
      targetDir: tmpHome,
      cliPath: '/abs/dist/cli.js',
      workspaceRoot: ws,
      withHooks: true,
      dryRun: true,
    });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.changed, true);
    assert.equal(JSON.parse(readFileSync(claudeCfg, 'utf8')).mcpServers.evkh, undefined);

    const inst = installHarness({
      harness: 'claude-code',
      targetDir: tmpHome,
      cliPath: '/abs/dist/cli.js',
      workspaceRoot: ws,
      withHooks: true,
    });
    assert.equal(inst.changed, true);
    const afterInstall = JSON.parse(readFileSync(claudeCfg, 'utf8'));
    assert.equal(afterInstall.customKey, 42);
    assert.ok(afterInstall.mcpServers.other);
    assert.ok(afterInstall.mcpServers.evkh);
    assert.ok(Array.isArray(afterInstall.hooks.PostToolUse));

    const uninst = uninstallHarness({ harness: 'claude-code', targetDir: tmpHome });
    assert.equal(uninst.changed, true);
    const afterUninst = JSON.parse(readFileSync(claudeCfg, 'utf8'));
    assert.equal(afterUninst.mcpServers.evkh, undefined);
    assert.ok(afterUninst.mcpServers.other);
    assert.equal(afterUninst.hooks.PostToolUse.length, 0);

    // Codex skips hooks with warning and uninstalls cleanly
    const codexInst = installHarness({
      harness: 'codex',
      targetDir: tmpHome,
      cliPath: '/abs/dist/cli.js',
      workspaceRoot: ws,
      withHooks: true,
    });
    assert.equal(codexInst.withHooks, false);
    assert.ok(codexInst.warnings.length > 0);
    assert.equal(existsSync(codexInst.configPath), true);
    const codexUninst = uninstallHarness({ harness: 'codex', targetDir: tmpHome });
    assert.equal(codexUninst.changed, true);
    assert.doesNotMatch(readFileSync(codexInst.configPath, 'utf8'), /mcp_servers\.evkh/);

    // Doctor passes cleanly in temp store
    const doc = runDoctor({ storeDir, homeDir: tmpHome, cliPath: join(process.cwd(), 'dist/cli.js') });
    assert.equal(doc.ok, true);
  });

  it('omits fixed --workspace in global user scope for multi-repo use, and pins it in project scope', () => {
    const userHome = mkdtempSync(join(tmpdir(), 'evkh-user-scope-'));
    const projDir = mkdtempSync(join(tmpdir(), 'evkh-proj-scope-'));
    try {
      const userInst = installHarness({
        harness: 'claude-code',
        scope: 'user',
        targetDir: userHome,
        cliPath: '/abs/dist/cli.js',
        withHooks: true,
      });
      const userCfg = JSON.parse(readFileSync(userInst.configPath, 'utf8'));
      assert.deepEqual(userCfg.mcpServers.evkh.args, ['/abs/dist/cli.js', 'mcp']);
      assert.doesNotMatch(JSON.stringify(userCfg.hooks), /--workspace/);

      const userUninst = uninstallHarness({ harness: 'claude-code', scope: 'user', targetDir: userHome });
      assert.equal(userUninst.changed, true);
      const afterUser = JSON.parse(readFileSync(userInst.configPath, 'utf8'));
      assert.equal(afterUser.mcpServers.evkh, undefined);
      assert.equal(afterUser.hooks.PreToolUse.length, 0);
      assert.equal(afterUser.hooks.PostToolUse.length, 0);

      const projInst = installHarness({
        harness: 'claude-code',
        scope: 'project',
        targetDir: projDir,
        cliPath: '/abs/dist/cli.js',
        workspaceRoot: ws,
      });
      const projCfg = JSON.parse(readFileSync(projInst.configPath, 'utf8'));
      assert.deepEqual(projCfg.mcpServers.evkh.args, ['/abs/dist/cli.js', 'mcp', '--workspace', ws]);
    } finally {
      rmSync(userHome, { recursive: true, force: true });
      rmSync(projDir, { recursive: true, force: true });
    }
  });
});
