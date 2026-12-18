import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class SecurityError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 403) {
    super(message);
    this.name = 'SecurityError';
    this.statusCode = statusCode;
  }
}

function getEnvAllowedOrigins(): string[] {
  const raw = process.env.SIGCURVE_ALLOWED_ORIGINS;
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => {
      if (!s || s.includes('*') || /[\x00-\x1f\x7f\s,@\\?#]/.test(s)) return false;
      return s.startsWith('http://') || s.startsWith('https://') || s.startsWith('tauri://');
    });
}

/**
 * Strictly validate an HTTP/WebSocket `Origin` header.
 * Allows ONLY:
 * - Missing Origin (non-browser CLI / MCP / native clients)
 * - `tauri://localhost`
 * - `http://tauri.localhost` (Tauri v2 Windows default WebView2 origin)
 * - `https://tauri.localhost`
 * - Exact origins explicitly listed in `extraAllowedOrigins` or `SIGCURVE_ALLOWED_ORIGINS`
 *
 * Wildcard `http://localhost:<any-port>` / `http://127.0.0.1:<any-port>` origins are REJECTED
 * by default to prevent cross-origin reflection from unrelated local dev servers.
 */
export function isAllowedOrigin(
  rawOrigin: string | string[] | undefined,
  extraAllowedOrigins?: readonly string[],
): boolean {
  if (rawOrigin === undefined) return true;
  if (Array.isArray(rawOrigin)) {
    if (rawOrigin.length === 0) return true;
    if (rawOrigin.length > 1) return false;
    return isAllowedOrigin(rawOrigin[0], extraAllowedOrigins);
  }
  const trimmed = rawOrigin.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'null') return false;
  if (/[\x00-\x1f\x7f\s,@\\?#]/.test(trimmed)) return false;

  const lower = trimmed.toLowerCase();
  if (
    lower === 'tauri://localhost' ||
    lower === 'https://tauri.localhost' ||
    lower === 'http://tauri.localhost'
  ) {
    return true;
  }

  const configured = [...(extraAllowedOrigins ?? []), ...getEnvAllowedOrigins()];
  for (const allowed of configured) {
    const clean = allowed.trim().toLowerCase();
    if (!clean || clean.includes('*')) continue;
    if (clean === lower) {
      return true;
    }
  }

  return false;
}

/**
 * Strictly validate HTTP `Host` header against loopback addresses
 * (`localhost`, `127.0.0.1`, `[::1]`) to prevent DNS rebinding attacks.
 */
export function isAllowedHost(
  rawHost: string | string[] | undefined,
  expectedPort?: number,
): boolean {
  if (!rawHost) return false;
  if (Array.isArray(rawHost)) {
    if (rawHost.length !== 1) return false;
    return isAllowedHost(rawHost[0], expectedPort);
  }
  if (/[\x00-\x1f\x7f]/.test(rawHost)) return false;
  const host = rawHost.trim().toLowerCase();
  if (!host || /[\s/@?#\\]/.test(host)) return false;

  let hostname: string;
  let portStr: string | undefined;

  if (host.startsWith('[')) {
    const closeIdx = host.indexOf(']');
    if (closeIdx < 0) return false;
    const inside = host.slice(1, closeIdx);
    const rest = host.slice(closeIdx + 1);
    if (rest.length > 0) {
      if (!rest.startsWith(':')) return false;
      portStr = rest.slice(1);
    }
    try {
      const parsed = new URL(`http://[${inside}]`);
      hostname = parsed.hostname.replace(/^\[|\]$/g, '');
    } catch {
      return false;
    }
  } else {
    const colonIdx = host.indexOf(':');
    if (colonIdx >= 0) {
      if (host.indexOf(':', colonIdx + 1) >= 0) return false;
      hostname = host.slice(0, colonIdx);
      portStr = host.slice(colonIdx + 1);
    } else {
      hostname = host;
    }
  }

  if (hostname !== 'localhost' && hostname !== '127.0.0.1' && hostname !== '::1') {
    return false;
  }

  let parsedPort: number | undefined;
  if (portStr !== undefined) {
    if (!/^[1-9]\d{0,4}$/.test(portStr)) return false;
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
    parsedPort = port;
  }

  if (expectedPort !== undefined) {
    if (parsedPort !== undefined) {
      return parsedPort === expectedPort;
    }
    return expectedPort === 80;
  }

  return true;
}

/** Check raw HTTP headers array (`req.rawHeaders`) for duplicate `Origin` headers. */
export function hasDuplicateOriginHeader(rawHeaders: readonly string[]): boolean {
  let count = 0;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i].toLowerCase() === 'origin') {
      count++;
      if (count > 1) return true;
    }
  }
  return false;
}

/** Check raw HTTP headers array (`req.rawHeaders`) for duplicate `Host` headers. */
export function hasDuplicateHostHeader(rawHeaders: readonly string[]): boolean {
  let count = 0;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i].toLowerCase() === 'host') {
      count++;
      if (count > 1) return true;
    }
  }
  return false;
}

/** Constant-time Bearer token check for Streamable HTTP MCP endpoints. */
export function verifyBearerToken(
  authHeader: string | string[] | undefined,
  expectedToken: string | undefined,
): boolean {
  if (expectedToken === undefined) return true;
  if (expectedToken.trim().length === 0) return false;
  if (!authHeader || Array.isArray(authHeader)) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1], 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

/**
 * Resolve a path to its canonical realpath, walking up to the nearest existing ancestor
 * when the leaf path does not yet exist.
 */
export function resolveCanonicalPath(targetPath: string): string {
  const raw = path.resolve(targetPath);
  if (fs.existsSync(raw)) {
    return fs.realpathSync(raw);
  }
  let cur = path.dirname(raw);
  const tail: string[] = [path.basename(raw)];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  const realAncestor = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
  return path.join(realAncestor, ...tail);
}

/**
 * Resolve a user-supplied file path safely inside `rootDir`, preventing directory traversal (`..`),
 * NUL bytes, external absolute paths, live symlinks escaping `rootDir`, and dangling symlinks.
 */
export function resolveSafeWorkspacePath(rootDir: string, userPath: string): string {
  if (!userPath || userPath.includes('\0')) {
    throw new SecurityError('Invalid file path: empty or contains NUL byte', 400);
  }
  const rawRoot = path.resolve(rootDir);
  const canonicalRoot = resolveCanonicalPath(rawRoot);

  let candidate = path.isAbsolute(userPath)
    ? path.resolve(userPath)
    : path.resolve(canonicalRoot, userPath);

  const isInside = (target: string): boolean =>
    target === canonicalRoot || target.startsWith(canonicalRoot + path.sep);

  if (
    !isInside(candidate) &&
    path.isAbsolute(userPath) &&
    rawRoot !== canonicalRoot &&
    (candidate === rawRoot || candidate.startsWith(rawRoot + path.sep))
  ) {
    candidate = path.join(canonicalRoot, path.relative(rawRoot, candidate));
  }

  if (!isInside(candidate)) {
    throw new SecurityError(
      `Path traversal blocked: "${userPath}" resolves outside workspace root`,
      403,
    );
  }

  const assertNoDotSegments = (resolvedPath: string): void => {
    const rel = path.relative(canonicalRoot, resolvedPath);
    if (!rel || rel === '.') return;
    const parts = rel.split(/[\\/]/).filter(Boolean);
    for (const part of parts) {
      if (part.startsWith('.')) {
        throw new SecurityError(
          `Hidden dotfile/dotdir access blocked: "${userPath}" (segment "${part}")`,
          403,
        );
      }
    }
  };
  assertNoDotSegments(candidate);

  let lstat: fs.Stats | null = null;
  try {
    lstat = fs.lstatSync(candidate);
  } catch {
    lstat = null;
  }

  if (lstat !== null) {
    if (lstat.isSymbolicLink() && !fs.existsSync(candidate)) {
      const linkTarget = fs.readlinkSync(candidate);
      const resolvedLink = path.resolve(path.dirname(candidate), linkTarget);
      if (!isInside(resolvedLink)) {
        throw new SecurityError(
          `Dangling symlink escape blocked: "${userPath}" points outside workspace root`,
          403,
        );
      }
      throw new SecurityError(
        `Dangling symlink blocked: "${userPath}" target does not exist`,
        403,
      );
    }
    const realTarget = fs.realpathSync(candidate);
    if (!isInside(realTarget)) {
      throw new SecurityError(
        `Symlink escape blocked: "${userPath}" points outside workspace root`,
        403,
      );
    }
    assertNoDotSegments(realTarget);
    return realTarget;
  }

  // For non-existent write targets, resolve nearest existing ancestor to block symlinked directories.
  let cur = path.dirname(candidate);
  const tail: string[] = [path.basename(candidate)];
  while (!fs.existsSync(cur)) {
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) {
        throw new SecurityError(`Dangling symlink ancestor blocked: "${userPath}"`, 403);
      }
    } catch (err) {
      if (err instanceof SecurityError) throw err;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  const realAncestor = fs.existsSync(cur) ? fs.realpathSync(cur) : path.resolve(cur);
  const resolved = path.join(realAncestor, ...tail);
  if (!isInside(resolved)) {
    throw new SecurityError(
      `Path traversal blocked: "${userPath}" ancestor escapes workspace root`,
      403,
    );
  }
  assertNoDotSegments(resolved);
  return resolved;
}

/**
 * Enforce an explicit output file-extension allowlist on MCP export tools.
 */
export function assertAllowedOutputExtension(
  filePath: string,
  allowedExtensions: readonly string[],
  toolName: string,
): void {
  const lower = path.basename(filePath).toLowerCase();
  const matched = allowedExtensions.some((ext) => lower.endsWith(ext.toLowerCase()));
  if (!matched) {
    throw new SecurityError(
      `Disallowed output file extension for ${toolName}: "${path.basename(filePath)}". Allowed extensions: ${allowedExtensions.join(', ')}`,
      400,
    );
  }
}

/**
 * Generate a cryptographically random 32-byte hex Bearer token and save it atomically with
 * `0600` permissions to `~/.sigcurve/mcp-http.token` (or a custom path). Refuses symlinks.
 */
export function generateAndSaveMcpHttpToken(tokenFilePath?: string): {
  token: string;
  tokenPath: string;
} {
  const tokenPath =
    tokenFilePath ?? path.join(os.homedir(), '.sigcurve', 'mcp-http.token');
  const parentDir = path.dirname(tokenPath);

  // Refuse symlink on parent dir if it exists
  try {
    const parentStat = fs.lstatSync(parentDir);
    if (parentStat.isSymbolicLink()) {
      throw new SecurityError(`Refusing to store MCP token in symlink directory: "${parentDir}"`, 403);
    }
  } catch (err) {
    if (err instanceof SecurityError) throw err;
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  }

  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(parentDir, 0o700);
    } catch {
      // ignore if directory permissions cannot be tightened (e.g. tmpdir)
    }
  }

  try {
    const st = fs.lstatSync(tokenPath);
    if (st.isSymbolicLink()) {
      throw new SecurityError(`Refusing to overwrite symlink MCP token file: "${tokenPath}"`, 403);
    }
    if (st.isDirectory()) {
      throw new SecurityError(`MCP token path is a directory: "${tokenPath}"`, 400);
    }
  } catch (err) {
    if (err instanceof SecurityError) throw err;
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
  }

  const token = crypto.randomBytes(32).toString('hex');
  const tmpPath = `${tokenPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, `${token}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    if (process.platform !== 'win32') {
      fs.chmodSync(tmpPath, 0o600);
    }
    fs.renameSync(tmpPath, tokenPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }

  return { token, tokenPath };
}

/** Atomically write bytes to a contained workspace path (refusing symlinks at target). */
export function writeFileAtomicSafe(targetPath: string, data: Uint8Array | string): void {
  try {
    const st = fs.lstatSync(targetPath);
    if (st.isSymbolicLink()) {
      throw new SecurityError(`Refusing to overwrite symlink: "${targetPath}"`, 403);
    }
    if (st.isDirectory()) {
      throw new SecurityError(`Refusing to overwrite directory: "${targetPath}"`, 400);
    }
  } catch (err) {
    if (err instanceof SecurityError) throw err;
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, data, { flag: 'wx' });
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}
