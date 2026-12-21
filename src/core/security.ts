import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export type SecurityErrorCode =
  | 'outside_root'
  | 'symlink_escape'
  | 'secret_path'
  | 'secret_content'
  | 'binary_file'
  | 'file_too_large'
  | 'invalid_path';

export class WorkspaceSecurityError extends Error {
  readonly code: SecurityErrorCode;
  readonly targetPath?: string;

  constructor(code: SecurityErrorCode, message: string, targetPath?: string) {
    super(message);
    this.name = 'WorkspaceSecurityError';
    this.code = code;
    this.targetPath = targetPath;
  }
}

export const DEFAULT_EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'target',
  '.next',
  '.venv',
  'venv',
  '__pycache__',
  '.evkh-store',
  '.spotlight-store',
  '.cache',
]);

const ALLOWED_ENV_EXAMPLES = new Set(['.env.example', '.env.sample', '.env.template', '.env.dist']);

const SECRET_FILE_PATTERNS: RegExp[] = [
  /^\.env(?:\..+)?$/i,
  /\.(?:pem|key|p12|pfx|jks|keystore|age|gpg)$/i,
  /^(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\.pub)?$/i,
  /^(?:\.npmrc|\.netrc|\.pypirc|\.pgpass|\.htpasswd)$/i,
  /^auth.*\.token$/i,
  /^credentials\.json$/i,
  /^service[-_]?account.*\.json$/i,
  /^\.aws\/credentials$/i,
  /^\.kube\/config$/i,
  /^\.git\/config$/i,
  /^.*secret.*\.(?:json|ya?ml|toml|txt|key|token)$/i,
];

const SECRET_CONTENT_PATTERNS: RegExp[] = [
  /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bASIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{24,}\b/,
  /\bAuthorization:\s*Bearer\s+[A-Za-z0-9._-]{24,}/i,
];

export function resolveWorkspaceRoots(roots?: string[]): string[] {
  const raw = roots && roots.length ? roots : [process.cwd()];
  const out: string[] = [];
  for (const root of raw) {
    if (!root || typeof root !== 'string' || root.includes('\0')) continue;
    const abs = resolve(root);
    try {
      out.push(realpathSync(abs));
    } catch {
      out.push(abs);
    }
  }
  if (!out.length) {
    throw new WorkspaceSecurityError('invalid_path', 'At least one valid workspace root is required');
  }
  return [...new Set(out)];
}

export function isWithinRoot(candidatePath: string, rootPath: string): boolean {
  const normalizedRoot = rootPath.endsWith(sep) ? rootPath.slice(0, -1) : rootPath;
  if (normalizedRoot === '') return candidatePath.startsWith(sep);
  return candidatePath === normalizedRoot || candidatePath.startsWith(normalizedRoot + sep);
}

export function isSecretPath(relOrAbsPath: string): boolean {
  const normalized = relOrAbsPath.replace(/\\/g, '/');
  const base = basename(normalized);
  const lowerBase = base.toLowerCase();

  if (ALLOWED_ENV_EXAMPLES.has(lowerBase)) return false;

  for (const re of SECRET_FILE_PATTERNS) {
    if (re.test(base) || re.test(normalized.replace(/^\.\//, ''))) return true;
  }
  // Check path segments for sensitive directories.
  const segments = normalized.split('/').filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i].toLowerCase();
    if (seg === '.ssh' || seg === '.gnupg') return true;
    if (seg === '.aws' && segments[i + 1]?.toLowerCase() === 'credentials') return true;
    if (seg === '.kube' && segments[i + 1]?.toLowerCase() === 'config') return true;
  }
  return false;
}

export function detectSecretContent(text: string): boolean {
  if (!text) return false;
  const sample = text.length > 262144 ? text.slice(0, 262144) : text;
  for (const re of SECRET_CONTENT_PATTERNS) {
    if (re.test(sample)) return true;
  }
  return false;
}

export function isBinaryBuffer(buf: Uint8Array): boolean {
  const limit = Math.min(buf.length, 8192);
  if (limit === 0) return false;
  let controlCount = 0;
  for (let i = 0; i < limit; i++) {
    const byte = buf[i];
    if (byte === 0) return true;
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20)) controlCount++;
  }
  return controlCount / limit > 0.1;
}

export interface SafePathResolution {
  canonicalPath: string;
  rootPath: string;
  relativePath: string;
}

/**
 * Resolve a user-supplied path strictly within workspace roots.
 * Blocks null bytes, `..` escapes, and symlink escapes (both leaf symlinks and
 * parent directory symlinks pointing outside the allowed roots).
 */
export function resolveSafeWorkspacePath(
  targetPath: string,
  roots: string[],
  options: { allowMissing?: boolean; allowSecret?: boolean } = {},
): SafePathResolution {
  if (!targetPath || typeof targetPath !== 'string' || targetPath.includes('\0')) {
    throw new WorkspaceSecurityError('invalid_path', 'Invalid or empty path', targetPath);
  }
  const canonicalRoots = resolveWorkspaceRoots(roots);
  const primaryRoot = canonicalRoots[0];
  const candidate = isAbsolute(targetPath) ? resolve(targetPath) : resolve(primaryRoot, targetPath);

  let resolvedReal: string;
  let hadSymlink = false;
  if (existsSync(candidate)) {
    try {
      const lstat = lstatSync(candidate);
      hadSymlink = lstat.isSymbolicLink();
    } catch {
      // Ignore lstat failure; realpath below will handle.
    }
    try {
      resolvedReal = realpathSync(candidate);
    } catch (err) {
      throw new WorkspaceSecurityError(
        'invalid_path',
        `Unable to resolve path: ${err instanceof Error ? err.message : String(err)}`,
        targetPath,
      );
    }
  } else if (options.allowMissing) {
    // Walk up until an existing parent is found, canonicalize it, and re-append missing tail.
    const missingParts: string[] = [];
    let cursor = candidate;
    while (!existsSync(cursor)) {
      const parent = dirname(cursor);
      if (parent === cursor) break;
      missingParts.unshift(basename(cursor));
      cursor = parent;
    }
    let parentReal = cursor;
    try {
      parentReal = realpathSync(cursor);
    } catch {
      // keep cursor
    }
    resolvedReal = join(parentReal, ...missingParts);
    hadSymlink = parentReal !== cursor;
  } else {
    // Still check if any existing parent symlink escapes outside workspace roots.
    const missingParts: string[] = [];
    let cursor = candidate;
    while (!existsSync(cursor)) {
      const parent = dirname(cursor);
      if (parent === cursor) break;
      missingParts.unshift(basename(cursor));
      cursor = parent;
    }
    let parentReal = cursor;
    try {
      parentReal = realpathSync(cursor);
    } catch {
      // ignore
    }
    const candidateReal = join(parentReal, ...missingParts);
    const parentMatched = canonicalRoots.find(r => isWithinRoot(candidateReal, r));
    if (!parentMatched) {
      throw new WorkspaceSecurityError(
        parentReal !== cursor ? 'symlink_escape' : 'outside_root',
        `Path escapes workspace root: ${targetPath}`,
        targetPath,
      );
    }
    throw new WorkspaceSecurityError('invalid_path', `Path does not exist: ${targetPath}`, targetPath);
  }

  const matchedRoot = canonicalRoots.find(r => isWithinRoot(resolvedReal, r));
  if (!matchedRoot) {
    // Detect symlink escape even when an ancestor directory is the symlink.
    const lexicalInside = canonicalRoots.some(r => isWithinRoot(candidate, r));
    throw new WorkspaceSecurityError(
      hadSymlink || lexicalInside ? 'symlink_escape' : 'outside_root',
      `Path escapes allowed workspace roots: ${targetPath}`,
      targetPath,
    );
  }

  const rel = relative(matchedRoot, resolvedReal) || '.';
  if (!options.allowSecret && (isSecretPath(rel) || isSecretPath(candidate))) {
    throw new WorkspaceSecurityError(
      'secret_path',
      `Access to secret-bearing path is blocked: ${rel}`,
      rel,
    );
  }

  return {
    canonicalPath: resolvedReal,
    rootPath: matchedRoot,
    relativePath: rel.replace(/\\/g, '/'),
  };
}
