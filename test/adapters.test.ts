import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    assert.equal(agy.configPath, join(tmpHome, '.gemini', 'config', 'mcp_config.json'));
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

    // Claude Code: secret path bypassed without caching
    const ccSec = await processClaudeCodeHook({ tool_name: 'Read', tool_input: { file_path: '.env.local' }, tool_response: big }, engine);
    assert.equal(ccSec.folded, false);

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
    assert.equal(inst.settingsPath, join(tmpHome, '.claude', 'settings.json'));
    const afterInstall = JSON.parse(readFileSync(claudeCfg, 'utf8'));
    assert.equal(afterInstall.customKey, 42);
    assert.ok(afterInstall.mcpServers.other);
    assert.ok(afterInstall.mcpServers.evkh);
    assert.equal(afterInstall.hooks, undefined, 'hooks must live in settings.json, not .claude.json');
    const afterSettings = JSON.parse(readFileSync(inst.settingsPath!, 'utf8'));
    assert.ok(Array.isArray(afterSettings.hooks.PostToolUse));
    assert.ok(Array.isArray(afterSettings.hooks.PreToolUse));

    const uninst = uninstallHarness({ harness: 'claude-code', targetDir: tmpHome });
    assert.equal(uninst.changed, true);
    const afterUninst = JSON.parse(readFileSync(claudeCfg, 'utf8'));
    assert.equal(afterUninst.mcpServers.evkh, undefined);
    assert.ok(afterUninst.mcpServers.other);
    const afterSettingsUninst = JSON.parse(readFileSync(inst.settingsPath!, 'utf8'));
    assert.equal(afterSettingsUninst.hooks.PostToolUse.length, 0);
    assert.equal(afterSettingsUninst.hooks.PreToolUse.length, 0);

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

    // Antigravity installs to .gemini/config/mcp_config.json and preserves existing servers
    const agyCfg = join(tmpHome, '.gemini', 'config', 'mcp_config.json');
    mkdirSync(join(tmpHome, '.gemini', 'config'), { recursive: true });
    writeFileSync(agyCfg, JSON.stringify({ mcpServers: { other: { command: 'echo' } } }, null, 2));
    const agyInst = installHarness({
      harness: 'antigravity',
      targetDir: tmpHome,
      cliPath: '/abs/dist/cli.js',
    });
    assert.equal(agyInst.configPath, agyCfg);
    assert.equal(agyInst.changed, true);
    const agyAfter = JSON.parse(readFileSync(agyCfg, 'utf8'));
    assert.ok(agyAfter.mcpServers.other);
    assert.deepEqual(agyAfter.mcpServers.evkh.args, ['/abs/dist/cli.js', 'mcp']);
    const agyUninst = uninstallHarness({ harness: 'antigravity', targetDir: tmpHome });
    assert.equal(agyUninst.changed, true);
    const agyAfterUninst = JSON.parse(readFileSync(agyCfg, 'utf8'));
    assert.equal(agyAfterUninst.mcpServers.evkh, undefined);
    assert.ok(agyAfterUninst.mcpServers.other);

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
      const userSettings = JSON.parse(readFileSync(userInst.settingsPath!, 'utf8'));
      assert.deepEqual(userCfg.mcpServers.evkh.args, ['/abs/dist/cli.js', 'mcp']);
      assert.equal(userCfg.hooks, undefined);
      assert.doesNotMatch(JSON.stringify(userSettings.hooks), /--workspace/);

      const userUninst = uninstallHarness({ harness: 'claude-code', scope: 'user', targetDir: userHome });
      assert.equal(userUninst.changed, true);
      const afterUser = JSON.parse(readFileSync(userInst.configPath, 'utf8'));
      const afterUserSettings = JSON.parse(readFileSync(userInst.settingsPath!, 'utf8'));
      assert.equal(afterUser.mcpServers.evkh, undefined);
      assert.equal(afterUserSettings.hooks.PreToolUse.length, 0);
      assert.equal(afterUserSettings.hooks.PostToolUse.length, 0);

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
