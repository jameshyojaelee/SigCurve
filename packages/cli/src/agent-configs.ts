import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SIGCURVE_WS_PORT = '47841';
export const SIGCURVE_WS_URL = 'ws://127.0.0.1:47841';
export const SIGCURVE_MCP_URL = 'http://127.0.0.1:47842/mcp';

const MD_START_MARKER = '<!-- sigcurve:start -->';
const MD_END_MARKER = '<!-- sigcurve:end -->';

export type AgentTarget =
  | 'claude-code'
  | 'claude-desktop'
  | 'cursor'
  | 'windsurf'
  | 'cline'
  | 'continue'
  | 'codex'
  | 'antigravity'
  | 'vscode'
  | 'gemini-cli'
  | 'chatgpt';

export const ALL_AGENT_TARGETS: readonly AgentTarget[] = [
  'claude-code',
  'claude-desktop',
  'cursor',
  'windsurf',
  'cline',
  'continue',
  'codex',
  'antigravity',
  'vscode',
  'gemini-cli',
  'chatgpt',
] as const;

export interface InstallAgentFileResult {
  target: AgentTarget;
  configPath: string;
  backupPath?: string;
  action: 'created' | 'updated' | 'dry-run';
  format: 'json' | 'toml' | 'markdown';
}

function timestampSlug(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function assertNotSymlink(filePath: string): fs.Stats | null {
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to operate on symbolic link: "${filePath}"`);
    }
    if (!st.isFile()) {
      throw new Error(`Target config path is not a regular file: "${filePath}"`);
    }
    return st;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
}

function ensureNoSymlinkSubdirs(rootDir: string, targetPath: string): void {
  const root = path.resolve(rootDir);
  const parent = path.dirname(path.resolve(targetPath));
  const rel = path.relative(root, parent);
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return;
  }
  const parts = rel.split(path.sep).filter(Boolean);
  let cur = root;
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) {
        throw new Error(`Refusing to traverse symbolic link directory: "${cur}"`);
      }
      if (!st.isDirectory()) {
        throw new Error(`Expected directory at "${cur}"`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') break;
      throw err;
    }
  }
}

function assertWritableIfExists(filePath: string, st: fs.Stats | null): void {
  if (!st) return;
  if (process.platform !== 'win32' && (st.mode & 0o222) === 0) {
    throw new Error(`Refusing to overwrite read-only config file: "${filePath}"`);
  }
  fs.accessSync(filePath, fs.constants.W_OK);
}

function atomicWrite(filePath: string, content: string, mode = 0o600): void {
  const existingStat = assertNotSymlink(filePath);
  assertWritableIfExists(filePath, existingStat);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${filePath}.${process.pid}.${rand}.tmp`;
  try {
    const fd = fs.openSync(tmpPath, 'wx', mode);
    try {
      fs.writeFileSync(fd, content, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (process.platform !== 'win32') {
      fs.chmodSync(tmpPath, mode);
    }
    // Re-check target is not a symlink right before atomic rename.
    const latestStat = assertNotSymlink(filePath);
    assertWritableIfExists(filePath, latestStat);
    fs.renameSync(tmpPath, filePath);
    if (process.platform !== 'win32') {
      fs.chmodSync(filePath, mode);
    }
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

function backupIfExists(filePath: string): string | undefined {
  const st = assertNotSymlink(filePath);
  if (!st) return undefined;
  assertWritableIfExists(filePath, st);
  fs.accessSync(path.dirname(filePath), fs.constants.W_OK);
  const data = fs.readFileSync(filePath);

  for (let attempt = 0; attempt < 32; attempt++) {
    const rand = crypto.randomBytes(4).toString('hex');
    const bak = `${filePath}.${timestampSlug()}.${rand}.bak`;
    try {
      fs.lstatSync(bak);
      continue;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    }
    try {
      fs.writeFileSync(bak, data, { flag: 'wx', mode: 0o600 });
      if (process.platform !== 'win32') {
        fs.chmodSync(bak, 0o600);
      }
      return bak;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') continue;
      throw err;
    }
  }
  throw new Error(`Could not allocate unique backup file for "${filePath}"`);
}

function resolveTargetRootAndPath(
  target: AgentTarget,
  configDirOverride?: string,
): { rootDir: string; configPath: string } {
  if (configDirOverride) {
    const base = path.resolve(configDirOverride);
    switch (target) {
      case 'claude-code':
        return { rootDir: base, configPath: path.join(base, 'claude-code', '.claude.json') };
      case 'claude-desktop':
        return {
          rootDir: base,
          configPath: path.join(base, 'claude-desktop', 'claude_desktop_config.json'),
        };
      case 'cursor':
        return { rootDir: base, configPath: path.join(base, 'cursor', 'mcp.json') };
      case 'windsurf':
        return { rootDir: base, configPath: path.join(base, 'windsurf', 'mcp_config.json') };
      case 'cline':
        return { rootDir: base, configPath: path.join(base, 'cline', 'cline_mcp_settings.json') };
      case 'continue':
        return { rootDir: base, configPath: path.join(base, 'continue', 'config.json') };
      case 'codex':
        return { rootDir: base, configPath: path.join(base, 'codex', 'config.toml') };
      case 'antigravity':
        return { rootDir: base, configPath: path.join(base, 'antigravity', 'mcp_config.json') };
      case 'vscode':
        return { rootDir: base, configPath: path.join(base, 'vscode', 'mcp.json') };
      case 'gemini-cli':
        return { rootDir: base, configPath: path.join(base, 'gemini-cli', 'settings.json') };
      case 'chatgpt':
        return { rootDir: base, configPath: path.join(base, 'chatgpt', 'SIGCURVE_CHATGPT.md') };
    }
  }

  const home = os.homedir();
  const platform = process.platform;
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const appConfigBase =
    platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : platform === 'win32'
        ? (process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'))
        : xdgConfig;
  const appConfigRoot = platform === 'darwin' ? home : appConfigBase;

  switch (target) {
    case 'claude-code':
      return { rootDir: home, configPath: path.join(home, '.claude.json') };
    case 'claude-desktop':
      return {
        rootDir: appConfigRoot,
        configPath: path.join(appConfigBase, 'Claude', 'claude_desktop_config.json'),
      };
    case 'cursor':
      return { rootDir: home, configPath: path.join(home, '.cursor', 'mcp.json') };
    case 'windsurf':
      return {
        rootDir: home,
        configPath: path.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
      };
    case 'cline':
      return {
        rootDir: appConfigRoot,
        configPath: path.join(
          appConfigBase,
          'Code',
          'User',
          'globalStorage',
          'saoudrizwan.claude-dev',
          'settings',
          'cline_mcp_settings.json',
        ),
      };
    case 'continue':
      return { rootDir: home, configPath: path.join(home, '.continue', 'config.json') };
    case 'codex': {
      const codexHomeRaw = process.env.CODEX_HOME?.trim();
      if (codexHomeRaw) {
        const codexHome = path.resolve(codexHomeRaw);
        return { rootDir: codexHome, configPath: path.join(codexHome, 'config.toml') };
      }
      return { rootDir: home, configPath: path.join(home, '.codex', 'config.toml') };
    }
    case 'antigravity':
      return {
        rootDir: home,
        configPath: path.join(home, '.gemini', 'antigravity', 'mcp_config.json'),
      };
    case 'vscode':
      return {
        rootDir: appConfigRoot,
        configPath: path.join(appConfigBase, 'Code', 'User', 'mcp.json'),
      };
    case 'gemini-cli':
      return { rootDir: home, configPath: path.join(home, '.gemini', 'settings.json') };
    case 'chatgpt':
      return {
        rootDir: home,
        configPath: path.join(home, '.sigcurve', 'SIGCURVE_CHATGPT.md'),
      };
  }
}

export interface ResolvedMcpLaunchSpec {
  command: string;
  args: string[];
  workspaceRoot: string;
}

export function defaultAgentVaultRoot(): string {
  const envVault = process.env.OSI_VAULT_ROOT?.trim();
  if (envVault) return path.resolve(envVault);
  return path.join(os.homedir(), 'OSI-Vault');
}

function canonicalizeExistingPrefix(targetPath: string): string {
  let cur = path.resolve(targetPath);
  const tail: string[] = [];
  while (true) {
    try {
      const lstat = fs.lstatSync(cur);
      if (lstat.isSymbolicLink() && tail.length === 0) {
        throw new Error(`Refusing symbolic link workspace root: "${targetPath}"`);
      }
      const real = fs.realpathSync(cur);
      return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw err;
      }
      const parent = path.dirname(cur);
      if (parent === cur) {
        return path.resolve(targetPath);
      }
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

export function validateAgentWorkspaceRoot(rawWorkspaceRoot?: string): string {
  const candidateRaw =
    rawWorkspaceRoot !== undefined ? rawWorkspaceRoot.trim() : defaultAgentVaultRoot();
  if (!candidateRaw || candidateRaw.includes('\0')) {
    throw new Error('workspaceRoot must be a non-empty path without NUL bytes');
  }
  const resolved = canonicalizeExistingPrefix(candidateRaw);
  const normCmp =
    process.platform === 'win32'
      ? resolved.replace(/\\+$/, '').toLowerCase()
      : resolved === '/'
        ? '/'
        : resolved.replace(/\/+$/, '');

  const homeRaw = os.homedir();
  const homeCanon = (() => {
    try {
      return fs.realpathSync(homeRaw);
    } catch {
      return path.resolve(homeRaw);
    }
  })();
  const normPath = (p: string) =>
    process.platform === 'win32'
      ? p.replace(/\\+$/, '').toLowerCase()
      : p === '/'
        ? '/'
        : p.replace(/\/+$/, '');

  const forbiddenExact = new Set<string>([
    '/',
    normPath(homeRaw),
    normPath(homeCanon),
    normPath(os.tmpdir()),
    '/tmp',
    '/private/tmp',
    '/var',
    '/private/var',
    '/etc',
    '/private/etc',
    '/System',
    '/Users',
    '/home',
    '/root',
    '/bin',
    '/sbin',
    '/usr',
    '/opt',
    'c:',
    'c:\\windows',
    'c:\\users',
  ]);
  try {
    forbiddenExact.add(normPath(fs.realpathSync(os.tmpdir())));
  } catch {
    // ignore
  }
  if (forbiddenExact.has(normCmp) || /^[a-z]:$/i.test(normCmp)) {
    throw new Error(
      `Refusing overly broad or system directory as MCP --workspace-root: "${candidateRaw}" (choose a dedicated project vault such as ~/OSI-Vault)`,
    );
  }

  const forbiddenSubtrees = [
    path.join(homeCanon, '.ssh'),
    path.join(homeCanon, '.aws'),
    path.join(homeCanon, '.gnupg'),
    path.join(homeCanon, '.kube'),
    '/etc',
    '/private/etc',
    '/System',
  ].map(normPath);
  for (const sub of forbiddenSubtrees) {
    if (normCmp === sub || normCmp.startsWith(`${sub}${path.sep}`)) {
      throw new Error(`Refusing sensitive credential/system directory as MCP --workspace-root: "${candidateRaw}"`);
    }
  }

  return resolved;
}

function findExecutableOnPath(binName: string): string | null {
  const pathEnv = process.env.PATH ?? '';
  const dirs = [
    ...pathEnv.split(path.delimiter).filter(Boolean),
    ...(process.platform !== 'win32' ? ['/opt/homebrew/bin', '/usr/local/bin'] : []),
  ];
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  for (const d of dirs) {
    for (const ext of exts) {
      const candidate = path.join(d, `${binName}${ext}`);
      try {
        const st = fs.statSync(candidate);
        if (!st.isFile()) continue;
        if (process.platform !== 'win32') {
          fs.accessSync(candidate, fs.constants.X_OK);
        }
        return candidate;
      } catch {
        // continue
      }
    }
  }
  return null;
}

export function resolveSigCurveMcpLaunchSpec(options?: {
  workspaceRoot?: string;
  mcpCommand?: string;
  mcpScriptPath?: string;
}): ResolvedMcpLaunchSpec {
  const workspaceRoot = validateAgentWorkspaceRoot(options?.workspaceRoot);
  if (options?.mcpCommand) {
    const baseArgs = options.mcpScriptPath ? [options.mcpScriptPath] : [];
    return {
      command: options.mcpCommand,
      args: [...baseArgs, '--workspace-root', workspaceRoot],
      workspaceRoot,
    };
  }
  if (options?.mcpScriptPath) {
    return {
      command: process.execPath,
      args: [path.resolve(options.mcpScriptPath), '--workspace-root', workspaceRoot],
      workspaceRoot,
    };
  }

  try {
    const hereDir = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(hereDir, '../../mcp-server/dist/index.js'),
      path.resolve(hereDir, '../mcp/index.mjs'),
    ];
    for (const cand of candidates) {
      try {
        if (fs.statSync(cand).isFile()) {
          return {
            command: process.execPath,
            args: [fs.realpathSync(cand), '--workspace-root', workspaceRoot],
            workspaceRoot,
          };
        }
      } catch {
        // continue
      }
    }
  } catch {
    // fallback to PATH
  }

  const foundBin = findExecutableOnPath('sigcurve-mcp');
  return {
    command: foundBin ?? 'sigcurve-mcp',
    args: ['--workspace-root', workspaceRoot],
    workspaceRoot,
  };
}

function sigcurveEnv(): Record<string, string> {
  return {
    SIGCURVE_WS_PORT,
    SIGCURVE_WS_URL,
    SIGCURVE_MCP_URL,
  };
}

/**
 * Strip UTF-8 BOM, `//` line comments, `/* ... *\/` block comments, and trailing commas
 * outside double-quoted JSON strings so JSONC config files (VS Code, Cursor, Continue) merge cleanly.
 */
export function stripJsonCommentsAndTrailingCommas(input: string): string {
  const src = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  let noComments = '';
  let inString = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (inString) {
      noComments += ch;
      if (ch === '\\' && i + 1 < src.length) {
        noComments += src[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      noComments += ch;
      i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2);
      if (close < 0) {
        throw new SyntaxError('Unterminated /* block comment in JSON config');
      }
      for (let k = i + 2; k < close; k++) {
        if (src[k] === '\n' || src[k] === '\r') noComments += src[k];
      }
      i = close + 2;
      continue;
    }
    noComments += ch;
    i++;
  }

  let out = '';
  inString = false;
  i = 0;
  while (i < noComments.length) {
    const ch = noComments[i]!;
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < noComments.length) {
        out += noComments[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (
        j < noComments.length &&
        (noComments[j] === ' ' ||
          noComments[j] === '\t' ||
          noComments[j] === '\n' ||
          noComments[j] === '\r')
      ) {
        j++;
      }
      if (j < noComments.length && (noComments[j] === '}' || noComments[j] === ']')) {
        i++;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function parseJsonObject(existingContent: string | null): Record<string, unknown> {
  if (existingContent === null) {
    return {};
  }
  const cleaned = stripJsonCommentsAndTrailingCommas(existingContent);
  if (cleaned.trim().length === 0) {
    return {};
  }
  const parsed: unknown = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Existing JSON config root must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function mergeJsonMcpConfig(
  existingContent: string | null,
  launch: ResolvedMcpLaunchSpec,
): string {
  const obj = parseJsonObject(existingContent);
  if (
    obj.mcpServers !== undefined &&
    (!obj.mcpServers || typeof obj.mcpServers !== 'object' || Array.isArray(obj.mcpServers))
  ) {
    throw new Error('Existing JSON config has non-object "mcpServers" field');
  }
  const existingServers = (obj.mcpServers as Record<string, unknown> | undefined) ?? {};
  obj.mcpServers = {
    ...existingServers,
    sigcurve: {
      command: launch.command,
      args: [...launch.args],
      env: sigcurveEnv(),
    },
  };
  return JSON.stringify(obj, null, 2) + '\n';
}

function mergeVsCodeMcpConfig(
  existingContent: string | null,
  launch: ResolvedMcpLaunchSpec,
): string {
  const obj = parseJsonObject(existingContent);
  if (
    obj.servers !== undefined &&
    (!obj.servers || typeof obj.servers !== 'object' || Array.isArray(obj.servers))
  ) {
    throw new Error('Existing JSON config has non-object "servers" field');
  }
  const existingServers = (obj.servers as Record<string, unknown> | undefined) ?? {};
  obj.servers = {
    ...existingServers,
    sigcurve: {
      type: 'stdio',
      command: launch.command,
      args: [...launch.args],
      env: sigcurveEnv(),
    },
  };
  return JSON.stringify(obj, null, 2) + '\n';
}

function mergeClineMcpConfig(
  existingContent: string | null,
  launch: ResolvedMcpLaunchSpec,
): string {
  const obj = parseJsonObject(existingContent);
  if (
    obj.mcpServers !== undefined &&
    (!obj.mcpServers || typeof obj.mcpServers !== 'object' || Array.isArray(obj.mcpServers))
  ) {
    throw new Error('Existing Cline config has non-object "mcpServers" field');
  }
  const existingServers = (obj.mcpServers as Record<string, unknown> | undefined) ?? {};
  obj.mcpServers = {
    ...existingServers,
    sigcurve: {
      command: launch.command,
      args: [...launch.args],
      env: sigcurveEnv(),
      disabled: false,
      autoApprove: [],
    },
  };
  return JSON.stringify(obj, null, 2) + '\n';
}

function mergeContinueMcpConfig(
  existingContent: string | null,
  launch: ResolvedMcpLaunchSpec,
): string {
  const obj = parseJsonObject(existingContent);
  const entry = {
    name: 'sigcurve',
    command: launch.command,
    args: [...launch.args],
    env: sigcurveEnv(),
  };

  if (obj.mcpServers === undefined) {
    obj.mcpServers = [entry];
  } else if (Array.isArray(obj.mcpServers)) {
    const arr = [...obj.mcpServers];
    const idx = arr.findIndex(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof (item as { name?: unknown }).name === 'string' &&
        (item as { name: string }).name.toLowerCase() === 'sigcurve',
    );
    if (idx >= 0) arr[idx] = entry;
    else arr.push(entry);
    obj.mcpServers = arr;
  } else if (typeof obj.mcpServers === 'object' && obj.mcpServers !== null) {
    obj.mcpServers = {
      ...(obj.mcpServers as Record<string, unknown>),
      sigcurve: {
        command: launch.command,
        args: [...launch.args],
        env: sigcurveEnv(),
      },
    };
  } else {
    throw new Error('Existing Continue config has invalid "mcpServers" field');
  }
  return JSON.stringify(obj, null, 2) + '\n';
}

function splitTomlPathKeys(headerInner: string): string[] {
  const keys: string[] = [];
  let i = 0;
  const n = headerInner.length;
  while (i < n) {
    while (i < n && (headerInner[i] === ' ' || headerInner[i] === '\t')) i++;
    if (i >= n) break;
    const ch = headerInner[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let val = '';
      while (i < n && headerInner[i] !== quote) {
        if (quote === '"' && headerInner[i] === '\\' && i + 1 < n) {
          i++;
          val += headerInner[i]!;
        } else {
          val += headerInner[i]!;
        }
        i++;
      }
      if (i < n && headerInner[i] === quote) i++;
      keys.push(val);
    } else {
      const start = i;
      while (i < n && headerInner[i] !== '.' && headerInner[i] !== ' ' && headerInner[i] !== '\t') {
        i++;
      }
      keys.push(headerInner.slice(start, i));
    }
    while (i < n && (headerInner[i] === ' ' || headerInner[i] === '\t')) i++;
    if (i < n && headerInner[i] === '.') i++;
  }
  return keys;
}

function parseTomlHeaderLine(trimmed: string): { isArrayTable: boolean; keys: string[] } | null {
  if (!trimmed.startsWith('[')) return null;
  const isArrayTable = trimmed.startsWith('[[');
  const openLen = isArrayTable ? 2 : 1;
  const closeToken = isArrayTable ? ']]' : ']';
  let inDouble = false;
  let inSingle = false;
  let closeIdx = -1;
  for (let i = openLen; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (inDouble) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (trimmed.startsWith(closeToken, i)) {
      closeIdx = i;
      break;
    }
  }
  if (closeIdx < 0) return null;
  const trailing = trimmed.slice(closeIdx + closeToken.length).trim();
  if (trailing.length > 0 && !trailing.startsWith('#')) return null;
  const inner = trimmed.slice(openLen, closeIdx).trim();
  if (!inner) return null;
  return { isArrayTable, keys: splitTomlPathKeys(inner) };
}

function scanTomlLineState(
  line: string,
  state: { multilineQuote: '"""' | "'''" | null; bracketDepth: number },
): { multilineQuote: '"""' | "'''" | null; bracketDepth: number } {
  let multilineQuote = state.multilineQuote;
  let bracketDepth = state.bracketDepth;
  let i = 0;
  let inDouble = false;
  let inSingle = false;

  while (i < line.length) {
    if (multilineQuote) {
      if (multilineQuote === '"""' && line[i] === '\\') {
        i += 2;
        continue;
      }
      if (line.startsWith(multilineQuote, i)) {
        // Per TOML v1.0, 3 to 5 consecutive quotes at the end of a multiline string close it
        // (up to 2 extra quotes belong to the string tail and must NOT reopen a single-line string).
        const qChar = multilineQuote[0]!;
        let run = 3;
        while (run < 5 && i + run < line.length && line[i + run] === qChar) {
          run++;
        }
        multilineQuote = null;
        i += run;
        continue;
      }
      i++;
      continue;
    }
    const ch = line[i]!;
    if (inDouble) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (ch === '#') break;
    if (line.startsWith('"""', i)) {
      multilineQuote = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      multilineQuote = "'''";
      i += 3;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      i++;
      continue;
    }
    if (ch === '[' || ch === '{') bracketDepth++;
    else if (ch === ']' || ch === '}') bracketDepth = Math.max(0, bracketDepth - 1);
    i++;
  }
  return { multilineQuote, bracketDepth };
}

function extractAssignmentKeyPath(line: string): string[] | null {
  let inDouble = false;
  let inSingle = false;
  let eqIdx = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inDouble) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '#' || ch === '[' || ch === '{') break;
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '=') {
      eqIdx = i;
      break;
    }
  }
  if (eqIdx <= 0) return null;
  const lhs = line.slice(0, eqIdx).trim();
  if (!lhs) return null;
  return splitTomlPathKeys(lhs);
}

export function mergeCodexTomlConfig(
  existingContent: string | null,
  launchSpec?: ResolvedMcpLaunchSpec,
): string {
  const launch = launchSpec ?? resolveSigCurveMcpLaunchSpec();
  const tomlArgs = `[${launch.args.map((a) => JSON.stringify(a)).join(', ')}]`;
  const block = [
    '[mcp_servers.sigcurve]',
    `command = ${JSON.stringify(launch.command)}`,
    `args = ${tomlArgs}`,
    '',
    '[mcp_servers.sigcurve.env]',
    `SIGCURVE_WS_PORT = "${SIGCURVE_WS_PORT}"`,
    `SIGCURVE_WS_URL = "${SIGCURVE_WS_URL}"`,
    `SIGCURVE_MCP_URL = "${SIGCURVE_MCP_URL}"`,
  ].join('\n');

  if (!existingContent || existingContent.trim().length === 0) {
    return `${block}\n`;
  }

  // Strip any existing bare/quoted [mcp_servers.sigcurve*], inline `sigcurve = { ... }` under [mcp_servers],
  // or top-level dotted `mcp_servers.sigcurve.* = ...` entries without misparsing multi-line arrays/strings.
  const lines = existingContent.split(/\r?\n/);
  const kept: string[] = [];
  let currentSection: string[] = [];
  let skippingSection = false;
  let skippingInlineValue = false;
  let parseState: { multilineQuote: '"""' | "'''" | null; bracketDepth: number } = {
    multilineQuote: null,
    bracketDepth: 0,
  };

  for (const line of lines) {
    const atTopOfStatement = parseState.multilineQuote === null && parseState.bracketDepth === 0;
    const trimmed = line.trim();

    if (atTopOfStatement) {
      skippingInlineValue = false;
      const header = parseTomlHeaderLine(trimmed);
      if (header) {
        currentSection = header.keys;
        skippingSection =
          header.keys.length >= 2 &&
          header.keys[0] === 'mcp_servers' &&
          header.keys[1] === 'sigcurve';
        parseState = scanTomlLineState('', { multilineQuote: null, bracketDepth: 0 });
        if (!skippingSection) {
          kept.push(line);
        }
        continue;
      }

      if (!skippingSection && trimmed.length > 0 && !trimmed.startsWith('#')) {
        const keyPath = extractAssignmentKeyPath(trimmed);
        if (keyPath) {
          if (currentSection.length === 0 && keyPath.length === 1 && keyPath[0] === 'mcp_servers') {
            throw new Error(
              'Existing TOML config defines top-level "mcp_servers = ..."; convert [mcp_servers] to a standard TOML table section before merging to avoid duplicate TOML keys',
            );
          }
          const isInlineUnderMcpServers =
            currentSection.length === 1 &&
            currentSection[0] === 'mcp_servers' &&
            keyPath.length >= 1 &&
            keyPath[0] === 'sigcurve';
          const isTopLevelDottedSigcurve =
            currentSection.length === 0 &&
            keyPath.length >= 2 &&
            keyPath[0] === 'mcp_servers' &&
            keyPath[1] === 'sigcurve';
          if (isInlineUnderMcpServers || isTopLevelDottedSigcurve) {
            parseState = scanTomlLineState(line, parseState);
            if (parseState.multilineQuote !== null || parseState.bracketDepth > 0) {
              skippingInlineValue = true;
            }
            continue;
          }
        }
      }
    }

    parseState = scanTomlLineState(line, parseState);
    if (!skippingSection && !skippingInlineValue) {
      kept.push(line);
    }
  }

  const base = kept.join('\n').trimEnd();
  return base.length > 0 ? `${base}\n\n${block}\n` : `${block}\n`;
}

function mergeChatgptMarkdownConfig(existingContent: string | null): string {
  const section = [
    MD_START_MARKER,
    '## SigCurve Local MCP & CLI Connector',
    '',
    `- **Streamable HTTP MCP Endpoint**: \`${SIGCURVE_MCP_URL}\` (Bearer token required; auto-generated at \`~/.sigcurve/mcp-http.token\` or set \`SIGCURVE_MCP_TOKEN\`)`,
    '- **Start MCP HTTP Server**: `sigcurve mcp --http --port 47842` (or `node <SigCurve-app>/resources/cli/index.mjs mcp --http --port 47842`)',
    `- **Live Canvas Bridge**: \`${SIGCURVE_WS_URL}\` (\`SIGCURVE_WS_PORT=${SIGCURVE_WS_PORT}\`, localhost-only, strict Origin/Host validation)`,
    '- **CLI Quickstart**: `sigcurve inspect <file.sigcurve.json> --json`',
    MD_END_MARKER,
  ].join('\n');

  if (!existingContent || existingContent.trim().length === 0) {
    return `${section}\n`;
  }

  const startIdx = existingContent.indexOf(MD_START_MARKER);
  const endIdx = existingContent.indexOf(MD_END_MARKER);
  if (startIdx >= 0 && endIdx >= startIdx) {
    const afterEnd = endIdx + MD_END_MARKER.length;
    let combined = existingContent.slice(0, startIdx) + section + existingContent.slice(afterEnd);
    if (!combined.endsWith('\n')) combined += '\n';
    return combined;
  }

  return `${existingContent.trimEnd()}\n\n${section}\n`;
}

export function targetFormat(target: AgentTarget): 'json' | 'toml' | 'markdown' {
  if (target === 'codex') return 'toml';
  if (target === 'chatgpt') return 'markdown';
  return 'json';
}

export function installAgentConfigs(options: {
  targets: readonly AgentTarget[];
  dryRun?: boolean;
  configDir?: string;
  workspaceRoot?: string;
  mcpCommand?: string;
  mcpScriptPath?: string;
}): InstallAgentFileResult[] {
  if (options.targets.length === 0) {
    throw new Error('At least one agent target must be specified');
  }

  const launch = resolveSigCurveMcpLaunchSpec({
    workspaceRoot: options.workspaceRoot,
    mcpCommand: options.mcpCommand,
    mcpScriptPath: options.mcpScriptPath,
  });
  const dryRun = Boolean(options.dryRun);
  const results: InstallAgentFileResult[] = [];

  for (const target of options.targets) {
    const { rootDir, configPath } = resolveTargetRootAndPath(target, options.configDir);
    ensureNoSymlinkSubdirs(rootDir, configPath);
    const existingStat = assertNotSymlink(configPath);
    const existingContent = existingStat ? fs.readFileSync(configPath, 'utf8') : null;

    const format = targetFormat(target);
    let merged: string;
    switch (target) {
      case 'vscode':
        merged = mergeVsCodeMcpConfig(existingContent, launch);
        break;
      case 'cline':
        merged = mergeClineMcpConfig(existingContent, launch);
        break;
      case 'continue':
        merged = mergeContinueMcpConfig(existingContent, launch);
        break;
      case 'codex':
        merged = mergeCodexTomlConfig(existingContent, launch);
        break;
      case 'chatgpt':
        merged = mergeChatgptMarkdownConfig(existingContent);
        break;
      default:
        merged = mergeJsonMcpConfig(existingContent, launch);
        break;
    }

    if (dryRun) {
      results.push({
        target,
        configPath,
        action: 'dry-run',
        format,
      });
      continue;
    }

    ensureNoSymlinkSubdirs(rootDir, configPath);
    fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
    const backupPath = existingStat ? backupIfExists(configPath) : undefined;
    atomicWrite(configPath, merged);

    results.push({
      target,
      configPath,
      ...(backupPath ? { backupPath } : {}),
      action: existingStat ? 'updated' : 'created',
      format,
    });
  }

  return results;
}

/**
 * Configure Git semantic diff driver for `.sigcurve.json`, `.sigcurve`, `.pzfx`, and `.prism` files.
 */
export function runGitInit(targetDir: string): {
  dir: string;
  gitattributesPath: string;
  gitConfigUpdated: boolean;
} {
  const absDir = path.resolve(targetDir);
  fs.mkdirSync(absDir, { recursive: true });
  const attrPath = path.join(absDir, '.gitattributes');
  const existing = fs.existsSync(attrPath) ? fs.readFileSync(attrPath, 'utf8') : '';
  const rules = [
    '*.sigcurve.json diff=sigcurve',
    '*.sigcurve diff=sigcurve',
    '*.pzfx diff=sigcurve',
    '*.prism diff=sigcurve',
  ];
  const lines = existing ? existing.split(/\r?\n/) : [];
  let changed = false;
  for (const rule of rules) {
    if (!lines.includes(rule)) {
      lines.push(rule);
      changed = true;
    }
  }
  if (changed || !fs.existsSync(attrPath)) {
    const content = lines.filter((l, i, arr) => i < arr.length - 1 || l.length > 0).join('\n') + '\n';
    atomicWrite(attrPath, content, 0o644);
  }

  let gitConfigUpdated = false;
  const gitDir = path.join(absDir, '.git');
  const gitConfigPath = path.join(gitDir, 'config');
  if (fs.existsSync(gitDir)) {
    const gitDirStat = fs.lstatSync(gitDir);
    if (gitDirStat.isSymbolicLink()) {
      throw new Error(`Refusing to operate on symbolic link .git directory: "${gitDir}"`);
    }
    if (gitDirStat.isDirectory()) {
      ensureNoSymlinkSubdirs(absDir, gitConfigPath);
      const gitCfgStat = assertNotSymlink(gitConfigPath);
      if (gitCfgStat && gitCfgStat.isFile()) {
        const cfg = fs.readFileSync(gitConfigPath, 'utf8');
        if (!cfg.includes('[diff "sigcurve"]')) {
          const driverBlock = '\n[diff "sigcurve"]\n\tcommand = sigcurve diff\n';
          atomicWrite(gitConfigPath, cfg.trimEnd() + '\n' + driverBlock, 0o644);
          gitConfigUpdated = true;
        }
      }
    }
  }

  return { dir: absDir, gitattributesPath: attrPath, gitConfigUpdated };
}
