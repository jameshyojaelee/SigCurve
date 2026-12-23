import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${filePath}.${process.pid}.${rand}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', flag: 'wx', mode });
    if (process.platform !== 'win32') {
      fs.chmodSync(tmpPath, mode);
    }
    // Re-check target is not a symlink right before atomic rename.
    const latestStat = assertNotSymlink(filePath);
    assertWritableIfExists(filePath, latestStat);
    fs.renameSync(tmpPath, filePath);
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
    case 'codex':
      return { rootDir: home, configPath: path.join(home, '.codex', 'config.toml') };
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

function sigcurveEnv(): Record<string, string> {
  return {
    SIGCURVE_WS_PORT,
    SIGCURVE_WS_URL,
    SIGCURVE_MCP_URL,
  };
}

function parseJsonObject(existingContent: string | null): Record<string, unknown> {
  if (existingContent === null || existingContent.trim().length === 0) {
    return {};
  }
  const parsed: unknown = JSON.parse(existingContent);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Existing JSON config root must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function mergeJsonMcpConfig(existingContent: string | null): string {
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
      command: 'sigcurve-mcp',
      args: [],
      env: sigcurveEnv(),
    },
  };
  return JSON.stringify(obj, null, 2) + '\n';
}

function mergeVsCodeMcpConfig(existingContent: string | null): string {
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
      command: 'sigcurve-mcp',
      args: [],
      env: sigcurveEnv(),
    },
  };
  return JSON.stringify(obj, null, 2) + '\n';
}

function mergeClineMcpConfig(existingContent: string | null): string {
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
      command: 'sigcurve-mcp',
      args: [],
      env: sigcurveEnv(),
      disabled: false,
      autoApprove: [],
    },
  };
  return JSON.stringify(obj, null, 2) + '\n';
}

function mergeContinueMcpConfig(existingContent: string | null): string {
  const obj = parseJsonObject(existingContent);
  const entry = {
    name: 'sigcurve',
    command: 'sigcurve-mcp',
    args: [],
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
        command: 'sigcurve-mcp',
        args: [],
        env: sigcurveEnv(),
      },
    };
  } else {
    throw new Error('Existing Continue config has invalid "mcpServers" field');
  }
  return JSON.stringify(obj, null, 2) + '\n';
}

function mergeCodexTomlConfig(existingContent: string | null): string {
  const block = [
    '[mcp_servers.sigcurve]',
    'command = "sigcurve-mcp"',
    'args = []',
    '',
    '[mcp_servers.sigcurve.env]',
    `SIGCURVE_WS_PORT = "${SIGCURVE_WS_PORT}"`,
    `SIGCURVE_WS_URL = "${SIGCURVE_WS_URL}"`,
    `SIGCURVE_MCP_URL = "${SIGCURVE_MCP_URL}"`,
  ].join('\n');

  if (!existingContent || existingContent.trim().length === 0) {
    return `${block}\n`;
  }

  // Strip any existing [mcp_servers.sigcurve] and [mcp_servers.sigcurve.*] sections cleanly
  const lines = existingContent.split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[/.test(trimmed)) {
      if (/^\[mcp_servers\.sigcurve(?:\.|\])/.test(trimmed)) {
        skipping = true;
        continue;
      }
      skipping = false;
    }
    if (!skipping) {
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
}): InstallAgentFileResult[] {
  if (options.targets.length === 0) {
    throw new Error('At least one agent target must be specified');
  }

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
        merged = mergeVsCodeMcpConfig(existingContent);
        break;
      case 'cline':
        merged = mergeClineMcpConfig(existingContent);
        break;
      case 'continue':
        merged = mergeContinueMcpConfig(existingContent);
        break;
      case 'codex':
        merged = mergeCodexTomlConfig(existingContent);
        break;
      case 'chatgpt':
        merged = mergeChatgptMarkdownConfig(existingContent);
        break;
      default:
        merged = mergeJsonMcpConfig(existingContent);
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
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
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
