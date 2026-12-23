#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SIGCURVE_MCP_PORT, startHttpMcpServer } from './http-server.js';
import { startStdioMcpServer } from './server.js';
import {
  createWsBridgeOrRelay,
  resolveWsBridgeEndpoint,
  type WsBridgeBroadcaster,
} from './ws-bridge.js';

export * from './security.js';
export * from './ws-bridge.js';
export * from './resources.js';
export * from './prompts.js';
export * from './server.js';
export * from './http-server.js';

function resolveRealPathSafe(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function parsePortFlag(raw: string, flagName: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid port for ${flagName}: "${raw}"`);
  }
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`Port for ${flagName} must be between 1 and 65535, got "${raw}"`);
  }
  return n;
}

function formatUrlHost(host: string): string {
  const clean = host.replace(/^\[|\]$/g, '');
  return clean.includes(':') ? `[${clean}]` : clean;
}

export async function runMcpCli(argv: string[]): Promise<void> {
  const valueFlags = new Set([
    '--token',
    '--port',
    '--ws-port',
    '--ws-url',
    '--ws-token',
    '--workspace-root',
    '--allowed-origin',
    '--privacy',
  ]);
  const flagValues = new Map<string, string>();
  const boolFlags = new Set<string>();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (!arg.startsWith('--')) continue;
    const eqIdx = arg.indexOf('=');
    if (eqIdx > 2) {
      const flag = arg.slice(0, eqIdx);
      const val = arg.slice(eqIdx + 1);
      if (valueFlags.has(flag)) {
        flagValues.set(flag, val);
      }
      continue;
    }
    if (valueFlags.has(arg)) {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        throw new Error(`Missing value for ${arg}`);
      }
      flagValues.set(arg, argv[++i]);
      continue;
    }
    boolFlags.add(arg);
  }

  const rawToken = flagValues.get('--token');
  if (rawToken !== undefined && rawToken.trim().length === 0) {
    throw new Error('--token must not be empty');
  }

  const isHttp = boolFlags.has('--http');
  const rawPort = flagValues.get('--port');
  const port =
    rawPort !== undefined ? parsePortFlag(rawPort, '--port') : DEFAULT_SIGCURVE_MCP_PORT;
  const rawWsPort = flagValues.get('--ws-port');
  const wsPort = rawWsPort !== undefined ? parsePortFlag(rawWsPort, '--ws-port') : undefined;
  const rawWsUrl = flagValues.get('--ws-url');
  if (rawWsUrl !== undefined && rawWsUrl.trim().length === 0) {
    throw new Error('--ws-url must not be empty');
  }
  const rawWorkspaceRoot = flagValues.get('--workspace-root');
  if (rawWorkspaceRoot !== undefined && rawWorkspaceRoot.trim().length === 0) {
    throw new Error('--workspace-root must not be empty');
  }

  const rawWsToken = flagValues.get('--ws-token');
  if (rawWsToken !== undefined && rawWsToken.trim().length === 0) {
    throw new Error('--ws-token must not be empty');
  }
  const wsToken =
    rawWsToken ??
    (process.env.SIGCURVE_WS_TOKEN && process.env.SIGCURVE_WS_TOKEN.trim().length > 0
      ? process.env.SIGCURVE_WS_TOKEN.trim()
      : undefined);

  const rawPrivacy = (
    flagValues.get('--privacy') ??
    process.env.SIGCURVE_PRIVACY_TIER ??
    'summary_only'
  )
    .trim()
    .toLowerCase();
  if (
    rawPrivacy !== 'summary_only' &&
    rawPrivacy !== 'open_local_default' &&
    rawPrivacy !== 'strict_offline'
  ) {
    throw new Error(
      `Invalid --privacy value "${rawPrivacy}": expected summary_only, open_local_default, or strict_offline`,
    );
  }
  const privacyTier = rawPrivacy as 'summary_only' | 'open_local_default' | 'strict_offline';

  const wsEndpoint = resolveWsBridgeEndpoint({
    port: wsPort,
    wsUrl: rawWsUrl,
  });
  const workspaceRoot = rawWorkspaceRoot ?? process.cwd();
  const hasEnvToken = Object.prototype.hasOwnProperty.call(process.env, 'SIGCURVE_MCP_TOKEN');
  const token = rawToken ?? (hasEnvToken ? process.env.SIGCURVE_MCP_TOKEN : undefined);
  const insecureNoAuth = boolFlags.has('--insecure-no-auth');
  const rawAllowedOrigin = flagValues.get('--allowed-origin');
  const allowedOrigins = rawAllowedOrigin
    ? rawAllowedOrigin
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
  const noWs = boolFlags.has('--no-ws');
  const explicitDemo = boolFlags.has('--demo');
  const noFixtures =
    boolFlags.has('--no-fixtures') ||
    process.env.SIGCURVE_NO_FIXTURES === '1' ||
    process.env.SIGCURVE_NO_FIXTURES === 'true';
  // P0-SC-6: Never preload demo fixtures by default; require explicit `--demo` (and honor `--no-fixtures`).
  const preloadStarterFixture = explicitDemo && !noFixtures;

  if (isHttp && token !== undefined && token.trim().length === 0) {
    throw new Error('SIGCURVE_MCP_TOKEN must not be empty');
  }

  let wsBridge: WsBridgeBroadcaster | undefined;
  if (!noWs) {
    try {
      const resolved = await createWsBridgeOrRelay({
        host: wsEndpoint.host,
        port: wsEndpoint.port,
        ...(wsToken ? { authToken: wsToken } : {}),
      });
      wsBridge = resolved.bridge;
      const wsDisplayHost = formatUrlHost(resolved.host);
      if (resolved.mode === 'server') {
        process.stderr.write(
          `[sigcurve-mcp] Authenticated Canvas WS bridge listening on ws://${wsDisplayHost}:${resolved.port}\n`,
        );
      } else {
        process.stderr.write(
          `[sigcurve-mcp] Verified Canvas WS bridge on ws://${wsDisplayHost}:${resolved.port}; relaying authenticated live updates\n`,
        );
      }
    } catch (err) {
      process.stderr.write(
        `[sigcurve-mcp] WS bridge unavailable: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      wsBridge = undefined;
    }
  }

  const shutdownBridge = async () => {
    try {
      await wsBridge?.flush?.();
    } catch {
      // ignore flush errors during shutdown
    }
    try {
      await wsBridge?.stop?.();
    } catch {
      // ignore stop errors during shutdown
    }
  };

  if (isHttp) {
    const srv = await startHttpMcpServer({
      port,
      workspaceRoot,
      token,
      insecureNoAuth,
      allowedOrigins,
      wsBridge,
      preloadStarterFixture,
      privacyTier,
    });
    const onSignal = () => {
      void srv.close().finally(() => shutdownBridge()).finally(() => process.exit(0));
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    process.stderr.write(
      `[sigcurve-mcp] Streamable HTTP MCP listening on http://${formatUrlHost(srv.host)}:${srv.port}/mcp\n`,
    );
    if (srv.tokenPath) {
      process.stderr.write(
        `[sigcurve-mcp] Bearer auth enabled (0600 token saved to ${srv.tokenPath})\n`,
      );
    } else if (insecureNoAuth) {
      process.stderr.write(
        `[sigcurve-mcp] WARNING: running with --insecure-no-auth (Bearer auth disabled)\n`,
      );
    }
  } else {
    const onSignal = () => {
      void shutdownBridge().finally(() => process.exit(0));
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    startStdioMcpServer({
      workspaceRoot,
      wsBridge,
      preloadStarterFixture,
      privacyTier,
      onClose: shutdownBridge,
    });
  }
}

function isDirectEntrypoint(): boolean {
  return (
    Boolean(process.argv[1]) &&
    resolveRealPathSafe(process.argv[1]) === resolveRealPathSafe(fileURLToPath(import.meta.url))
  );
}

if (isDirectEntrypoint()) {
  runMcpCli(process.argv.slice(2)).catch((err) => {
    process.stderr.write(
      `[sigcurve-mcp] fatal: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
