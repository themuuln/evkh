import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { EvkhEngine } from '../src/core/pipeline.ts';
import {
  WorkspaceSecurityError,
  compileSafeRegExp,
  detectSecretContent,
  isBinaryBuffer,
  isSecretPath,
  resolveSafeWorkspacePath,
} from '../src/core/security.ts';

describe('workspace security & isolation', () => {
  let root: string;
  let outside: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'spotlight-sec-ws-'));
    outside = mkdtempSync(join(tmpdir(), 'spotlight-sec-out-'));
    writeFileSync(join(outside, 'secret.txt'), 'top-secret', 'utf8');
    mkdirSync(join(root, 'sub'), { recursive: true });
    writeFileSync(join(root, 'sub', 'safe.ts'), 'export const ok = true;\n', 'utf8');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('allows valid files inside workspace and blocks .. traversal', () => {
    const ok = resolveSafeWorkspacePath('sub/safe.ts', [root]);
    assert.equal(ok.relativePath, 'sub/safe.ts');

    assert.throws(
      () => resolveSafeWorkspacePath('../' + outside.split('/').pop() + '/secret.txt', [root]),
      (err: unknown) => err instanceof WorkspaceSecurityError && err.code === 'outside_root',
    );
  });

  it('blocks file symlinks and parent-dir symlinks escaping workspace root', () => {
    symlinkSync(join(outside, 'secret.txt'), join(root, 'link.txt'));
    assert.throws(
      () => resolveSafeWorkspacePath('link.txt', [root]),
      (err: unknown) => err instanceof WorkspaceSecurityError && err.code === 'symlink_escape',
    );

    symlinkSync(outside, join(root, 'escape-dir'));
    assert.throws(
      () => resolveSafeWorkspacePath('escape-dir/secret.txt', [root]),
      (err: unknown) => err instanceof WorkspaceSecurityError && err.code === 'symlink_escape',
    );
  });

  it('blocks secret paths while allowing .env.example', () => {
    for (const p of ['.env', '.env.local', 'keys/server.pem', 'id_rsa', '.npmrc', 'credentials.json', 'auth.token']) {
      assert.equal(isSecretPath(p), true, `expected secret path blocked: ${p}`);
    }
    assert.equal(isSecretPath('.env.example'), false);
    assert.equal(isSecretPath('.env.sample'), false);
  });

  it('detects secret content and refuses to cache it in snapshot store', async () => {
    const fakeKey = '-----BEGIN ' + 'PRIVATE KEY-----\n' + 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n'.repeat(20) + '-----END ' + 'PRIVATE KEY-----';
    assert.equal(detectSecretContent(fakeKey), true);
    const engine = new EvkhEngine({
      workspaceRoots: [root],
      storeDir: join(root, '.store'),
      sessionId: 'sec',
    });
    const res = await engine.processText(fakeKey, { tool: 'read', query: 'PRIVATE KEY' });
    assert.equal(res.folded, false);
    assert.equal(res.bypassReason, 'secret_content');
    assert.equal(res.snapshotId, undefined);
    assert.equal(engine.store.list().length, 0);
  });

  it('detects binary files and rejects oversized files', async () => {
    assert.equal(isBinaryBuffer(Buffer.from([0x41, 0x00, 0x42])), true);
    assert.equal(isBinaryBuffer(Buffer.from('hello world\n')), false);

    const binPath = join(root, 'data.bin');
    writeFileSync(binPath, Buffer.from([1, 2, 0, 3, 4]));
    const engine = new EvkhEngine({
      workspaceRoots: [root],
      storeDir: join(root, '.store'),
      maxFileBytes: 1024,
    });
    await assert.rejects(
      () => engine.readFile('data.bin'),
      (err: unknown) => err instanceof WorkspaceSecurityError && err.code === 'binary_file',
    );

    const bigPath = join(root, 'big.txt');
    writeFileSync(bigPath, 'a'.repeat(2048), 'utf8');
    await assert.rejects(
      () => engine.readFile('big.txt'),
      (err: unknown) => err instanceof WorkspaceSecurityError && err.code === 'file_too_large',
    );
  });

  it('rejects ReDoS patterns and detects secrets past 256 KiB as well as DB URLs and JWTs', () => {
    assert.throws(() => compileSafeRegExp('(a+)+$'), /ReDoS/);
    assert.throws(() => compileSafeRegExp('([a-z]+)*b'), /ReDoS/);
    assert.throws(() => compileSafeRegExp('a'.repeat(300)), /256/);
    assert.ok(compileSafeRegExp('error\\s+TS\\d+').test('error TS2345'));

    const fakeDbUrl = ['postgres', '://admin:supersecret', '@db.internal:5432/app'].join('');
    const lateSecret = 'x'.repeat(310_000) + `\n${fakeDbUrl}\n`;
    assert.equal(detectSecretContent(lateSecret), true);
    const fakeJwt = [
      'eyJ' + 'hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      'eyJ' + 'zdWIiOiIxMjM0NTY3ODkwIn0',
      'dGVzdF9zaWduYXR1cmVfZHVtbXlfMTIz',
    ].join('.');
    assert.equal(detectSecretContent(`token=${fakeJwt}`), true);
  });
});
