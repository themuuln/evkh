#!/usr/bin/env node
/**
 * Dual-engine build script for evkh:
 *   --engine=auto  (default) Uses Bun bundler when available (single-file dist/cli.js + dist/index.js),
 *                  falling back to pure Node.js stripTypeScriptTypes compilation when Bun is absent.
 *   --engine=bun   Forces single-file Bun bundling (uses clean /tmp mirror if parent dir is unreadable in sandbox).
 *   --engine=node  Pure Node.js (>=22.18 / 24+) build with zero external tools (emits dist/**.js preserving structure).
 */

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(rootDir, 'src');
const distDir = join(rootDir, 'dist');

const engineArg = process.argv.find(a => a.startsWith('--engine='))?.split('=')[1] ?? 'auto';
if (!['auto', 'bun', 'node'].includes(engineArg)) {
  process.stderr.write(`Unknown --engine=${engineArg}. Expected auto, bun, or node.\n`);
  process.exit(1);
}

function hasBun() {
  const res = spawnSync('bun', ['--version'], { encoding: 'utf8', timeout: 3000 });
  return !res.error && res.status === 0;
}

function runBunBuild() {
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });

  const cliOut = join(distDir, 'cli.js');
  const idxOut = join(distDir, 'index.js');

  const directCli = spawnSync(
    'bun',
    ['build', 'src/cli.ts', '--target=node', '--format=esm', `--outfile=${cliOut}`],
    { cwd: rootDir, encoding: 'utf8' },
  );

  if (directCli.status === 0) {
    const directIdx = spawnSync(
      'bun',
      ['build', 'src/index.ts', '--target=node', '--format=esm', `--outfile=${idxOut}`],
      { cwd: rootDir, encoding: 'utf8' },
    );
    if (directIdx.status !== 0) {
      process.stderr.write(directIdx.stderr || directIdx.stdout || String(directIdx.error ?? `exit ${directIdx.status}`) + '\n');
      process.exit(directIdx.status ?? 1);
    }
    chmodSync(cliOut, 0o755);
    process.stdout.write(`Built single-file bundles with Bun -> dist/cli.js, dist/index.js\n`);
    return;
  }

  // Fallback for sandboxed environments where parent directory listing above rootDir is denied.
  const mirrorBase = process.platform === 'win32' ? tmpdir() : existsSync('/tmp') ? '/tmp' : tmpdir();
  const tmpMirror = join(mirrorBase, `evkh-bun-build-${process.pid}`);
  try {
    rmSync(tmpMirror, { recursive: true, force: true });
    mkdirSync(tmpMirror, { recursive: true });
    for (const entry of ['src', 'types', 'package.json', 'tsconfig.json', 'fold.ts', 'local.ts']) {
      const from = join(rootDir, entry);
      if (existsSync(from)) cpSync(from, join(tmpMirror, entry), { recursive: true });
    }
    const r1 = spawnSync(
      'bun',
      ['build', 'src/cli.ts', '--target=node', '--format=esm', `--outfile=${cliOut}`],
      { cwd: tmpMirror, encoding: 'utf8' },
    );
    if (r1.status !== 0) {
      process.stderr.write(r1.stderr || r1.stdout || String(r1.error ?? `exit ${r1.status}`) + '\n');
      process.exit(r1.status ?? 1);
    }
    const r2 = spawnSync(
      'bun',
      ['build', 'src/index.ts', '--target=node', '--format=esm', `--outfile=${idxOut}`],
      { cwd: tmpMirror, encoding: 'utf8' },
    );
    if (r2.status !== 0) {
      process.stderr.write(r2.stderr || r2.stdout || String(r2.error ?? `exit ${r2.status}`) + '\n');
      process.exit(r2.status ?? 1);
    }
    chmodSync(cliOut, 0o755);
    process.stdout.write(`Built single-file bundles with Bun (via temp mirror) -> dist/cli.js, dist/index.js\n`);
  } finally {
    rmSync(tmpMirror, { recursive: true, force: true });
  }
}

function walkTsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function rewriteTsSpecifiers(jsCode) {
  return jsCode
    .replace(/(\bfrom\s+['"])(\.[^'"]+)\.ts(['"])/g, '$1$2.js$3')
    .replace(/(\bimport\s*\(\s*['"])(\.[^'"]+)\.ts(['"]\s*\))/g, '$1$2.js$3')
    .replace(/(\bexport\s+(?:\*|\{[^}]*\})\s+from\s+['"])(\.[^'"]+)\.ts(['"])/g, '$1$2.js$3');
}

function runNodeBuild() {
  if (typeof stripTypeScriptTypes !== 'function') {
    process.stderr.write(
      `Node.js ${process.version} does not expose module.stripTypeScriptTypes. Upgrade to Node >= 22.18 or install Bun.\n`,
    );
    process.exit(1);
  }

  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });

  const files = walkTsFiles(srcDir);
  for (const file of files) {
    const rel = relative(srcDir, file).replace(/\.ts$/, '.js');
    const outPath = join(distDir, rel);
    mkdirSync(dirname(outPath), { recursive: true });

    const source = readFileSync(file, 'utf8');
    const shebang = source.startsWith('#!') ? source.slice(0, source.indexOf('\n') + 1) : '';
    const body = shebang ? source.slice(shebang.length) : source;
    const stripped = stripTypeScriptTypes(body, { mode: 'strip', sourceUrl: rel });
    const rewritten = rewriteTsSpecifiers(stripped);
    writeFileSync(outPath, shebang + rewritten, 'utf8');
  }

  const cliPath = join(distDir, 'cli.js');
  if (existsSync(cliPath)) chmodSync(cliPath, 0o755);
  process.stdout.write(`Built ${files.length} ESM modules with Node.js stripTypeScriptTypes -> dist/\n`);
}

if (engineArg === 'bun') {
  runBunBuild();
} else if (engineArg === 'node') {
  runNodeBuild();
} else if (hasBun()) {
  runBunBuild();
} else {
  runNodeBuild();
}
