import crypto from 'node:crypto';
import http from 'node:http';
import {
  generateAndSaveMcpHttpToken,
  hasDuplicateHostHeader,
  hasDuplicateOriginHeader,
  isAllowedHost,
  isAllowedOrigin,
  SecurityError,
  verifyBearerToken,
} from './security.js';
import {
  ALL_SIGCURVE_TOOL_NAMES,
  SERVER_NAME,
  SERVER_VERSION,
  SigCurveMcpEngine,
  type McpServerOptions,
} from './server.js';

export const DEFAULT_SIGCURVE_MCP_HOST = '127.0.0.1';
export const DEFAULT_SIGCURVE_MCP_PORT = 47842;

export interface HttpMcpServerOptions extends McpServerOptions {
  port?: number;
  host?: string;
  token?: string;
  /** Explicit opt-in to disable Bearer token authentication (for local test harnesses only). */
  insecureNoAuth?: boolean;
  /** Custom path to save the auto-generated `0600` Bearer token (default: `~/.sigcurve/mcp-http.token`). */
  tokenFilePath?: string;
  /** Optional explicit allowlist of browser Origins beyond Tauri (`tauri://localhost`, `http(s)://tauri.localhost`). */
  allowedOrigins?: readonly string[];
  maxBodyBytes?: number;
  maxConnections?: number;
  /** Per-session idle TTL in ms (default 15 minutes). */
  sessionTtlMs?: number;
  /** Maximum concurrent isolated MCP sessions (default 128). */
  maxSessions?: number;
}

export interface RunningHttpMcpServer {
  port: number;
  host: string;
  /** Default stateless fallback engine (each `Mcp-Session-Id` receives its own isolated engine). */
  engine: SigCurveMcpEngine;
  /** Inspect the current active session count (for diagnostics & tests). */
  getSessionCount: () => number;
  token?: string;
  tokenPath?: string;
  close: () => Promise<void>;
}

/**
 * Start Origin/Host-hardened Streamable HTTP MCP server bound strictly to loopback
 * (`127.0.0.1:47842/mcp` + `GET /health`), enforcing:
 * - Loopback-only bind host
 * - Single loopback `Host` header (DNS rebinding guard)
 * - Single allowlisted `Origin` header (rejects spoofed domains, `null`, duplicates)
 * - Optional constant-time Bearer authentication (`SIGCURVE_MCP_TOKEN`)
 * - Session ID tracking (`Mcp-Session-Id`) and 4 MiB payload cap
 */
export async function startHttpMcpServer(
  options: HttpMcpServerOptions = {},
): Promise<RunningHttpMcpServer> {
  const rawHost = (options.host ?? DEFAULT_SIGCURVE_MCP_HOST).trim();
  const host = rawHost.replace(/^\[|\]$/g, '');
  const lowerHost = host.toLowerCase();
  if (lowerHost !== '127.0.0.1' && lowerHost !== 'localhost' && lowerHost !== '::1') {
    throw new SecurityError(`Refusing non-loopback HTTP MCP host: "${options.host}"`, 400);
  }

  const envPort = process.env.SIGCURVE_MCP_PORT
    ? Number.parseInt(process.env.SIGCURVE_MCP_PORT, 10)
    : undefined;
  const requestedPort =
    options.port !== undefined
      ? options.port
      : envPort !== undefined && Number.isInteger(envPort)
        ? envPort
        : DEFAULT_SIGCURVE_MCP_PORT;

  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new SecurityError(`Invalid HTTP MCP port: ${String(requestedPort)}`, 400);
  }

  const maxBodyBytes = options.maxBodyBytes ?? 4_194_304;
  const maxConnections = options.maxConnections ?? 64;
  const allowedOrigins = options.allowedOrigins;
  const hasEnvToken = Object.prototype.hasOwnProperty.call(process.env, 'SIGCURVE_MCP_TOKEN');
  let expectedToken =
    options.token !== undefined
      ? options.token
      : hasEnvToken
        ? process.env.SIGCURVE_MCP_TOKEN
        : undefined;
  let tokenPath: string | undefined;

  if (expectedToken !== undefined && expectedToken.trim().length === 0) {
    throw new SecurityError('SIGCURVE_MCP_TOKEN must not be empty', 400);
  }
  if (expectedToken === undefined && !options.insecureNoAuth) {
    const generated = generateAndSaveMcpHttpToken(options.tokenFilePath);
    expectedToken = generated.token;
    tokenPath = generated.tokenPath;
  }

  // P0-SC-4: Per-Mcp-Session-Id isolated engines with TTL sweeper and max-session cap so
  // concurrent HTTP agents never share or corrupt each other's active workspace.
  const defaultEngine = new SigCurveMcpEngine(options);
  const sessionTtlMs = options.sessionTtlMs ?? 15 * 60 * 1000;
  const maxSessions = options.maxSessions ?? 128;

  interface HttpMcpSessionEntry {
    engine: SigCurveMcpEngine;
    lastActiveAt: number;
    dispatchQueue: Promise<void>;
  }

  const sessions = new Map<string, HttpMcpSessionEntry>();
  let boundPort = requestedPort;
  let defaultDispatchQueue: Promise<void> = Promise.resolve();

  const evictExpiredSessions = (now = Date.now()): void => {
    for (const [sid, entry] of sessions.entries()) {
      if (now - entry.lastActiveAt > sessionTtlMs) {
        entry.engine.disconnectClient();
        sessions.delete(sid);
      }
    }
  };

  const sweepIntervalMs = Math.max(50, Math.min(60_000, Math.floor(sessionTtlMs / 2)));
  const sessionSweeper = setInterval(() => evictExpiredSessions(), sweepIntervalMs);
  sessionSweeper.unref?.();

  const enqueueSessionDispatch = <T>(
    entry: HttpMcpSessionEntry | null,
    fn: () => Promise<T>,
  ): Promise<T> => {
    if (!entry) {
      const next = defaultDispatchQueue.then(fn, fn);
      defaultDispatchQueue = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    }
    const next = entry.dispatchQueue.then(fn, fn);
    entry.dispatchQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const server = http.createServer((req, res) => {
    // 1. Strict Host & Origin checks (mitigate DNS rebinding & cross-site requests)
    if (
      hasDuplicateOriginHeader(req.rawHeaders) ||
      hasDuplicateHostHeader(req.rawHeaders) ||
      !isAllowedOrigin(req.headers.origin, allowedOrigins) ||
      !isAllowedHost(req.headers.host, boundPort || undefined)
    ) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden Origin or Host header' }));
      return;
    }

    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version',
      );
      res.setHeader('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
      res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    let urlPath = '/';
    try {
      urlPath = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Malformed request URL' }));
      return;
    }

    // 2. Health endpoint
    if (req.method === 'GET' && urlPath === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'ok',
          server: SERVER_NAME,
          version: SERVER_VERSION,
          tools: ALL_SIGCURVE_TOOL_NAMES.length,
        }),
      );
      return;
    }

    if (urlPath !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found: use POST /mcp, DELETE /mcp, or GET /health' }));
      return;
    }

    // 3. Optional Bearer token verification
    if (!verifyBearerToken(req.headers.authorization, expectedToken)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized: invalid or missing Bearer token' }));
      return;
    }

    if (req.method === 'DELETE') {
      evictExpiredSessions();
      const incomingSession = req.headers['mcp-session-id'];
      if (typeof incomingSession !== 'string' || incomingSession.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing Mcp-Session-Id header' }));
        return;
      }
      const existing = sessions.get(incomingSession);
      if (!existing) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unknown or expired Mcp-Session-Id' }));
        return;
      }
      existing.engine.disconnectClient();
      sessions.delete(incomingSession);
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method Not Allowed: use POST or DELETE /mcp' }));
      return;
    }

    const contentType = req.headers['content-type'];
    if (
      typeof contentType !== 'string' ||
      !contentType.toLowerCase().includes('application/json')
    ) {
      res.writeHead(415, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unsupported Media Type: expected application/json' }));
      return;
    }

    evictExpiredSessions();
    const incomingSession = req.headers['mcp-session-id'];
    let boundSessionEntry: HttpMcpSessionEntry | null = null;
    if (incomingSession !== undefined) {
      if (typeof incomingSession !== 'string' || !sessions.has(incomingSession)) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unknown or expired Mcp-Session-Id' }));
        return;
      }
      boundSessionEntry = sessions.get(incomingSession)!;
      boundSessionEntry.lastActiveAt = Date.now();
    }

    const rawContentLength = req.headers['content-length'];
    if (rawContentLength !== undefined) {
      if (typeof rawContentLength !== 'string' || !/^\d+$/.test(rawContentLength.trim())) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid Content-Length header' }));
        return;
      }
      const declaredBytes = Number.parseInt(rawContentLength.trim(), 10);
      if (!Number.isSafeInteger(declaredBytes) || declaredBytes > maxBodyBytes) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Payload exceeds ${maxBodyBytes} byte limit` }));
        return;
      }
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let aborted = false;

    req.on('error', () => {
      aborted = true;
    });

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBodyBytes) {
        aborted = true;
        if (!res.headersSent) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Payload exceeds ${maxBodyBytes} byte limit` }));
        }
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      void (async () => {
        try {
          if (aborted || res.writableEnded || res.destroyed) return;
          const bodyStr = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown;
          try {
            parsed = JSON.parse(bodyStr);
          } catch {
            if (!res.headersSent && !res.writableEnded) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: null,
                  error: { code: -32700, message: 'Parse error: invalid JSON' },
                }),
              );
            }
            return;
          }

          const isNewInitialize =
            !boundSessionEntry &&
            parsed &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            (parsed as { jsonrpc?: unknown }).jsonrpc === '2.0' &&
            (parsed as { method?: unknown }).method === 'initialize' &&
            Object.prototype.hasOwnProperty.call(parsed, 'id') &&
            (parsed as { id?: unknown }).id !== undefined;

          let targetEntry: HttpMcpSessionEntry | null = boundSessionEntry;
          let createdSessionId: string | undefined;
          if (isNewInitialize) {
            evictExpiredSessions();
            if (sessions.size >= maxSessions) {
              // Evict least-recently-active session to honor hard session cap cleanly
              let oldestSid: string | undefined;
              let oldestTs = Infinity;
              for (const [sid, entry] of sessions.entries()) {
                if (entry.lastActiveAt < oldestTs) {
                  oldestTs = entry.lastActiveAt;
                  oldestSid = sid;
                }
              }
              if (oldestSid !== undefined) {
                sessions.get(oldestSid)?.engine.disconnectClient();
                sessions.delete(oldestSid);
              }
            }
            createdSessionId = crypto.randomUUID();
            targetEntry = {
              engine: new SigCurveMcpEngine(options),
              lastActiveAt: Date.now(),
              dispatchQueue: Promise.resolve(),
            };
          }

          const targetEngine = targetEntry ? targetEntry.engine : defaultEngine;
          const resp = await enqueueSessionDispatch(targetEntry, () =>
            targetEngine.handleRequestAsync(parsed),
          );
          if (aborted || res.writableEnded || res.destroyed) return;

          let activeSession = typeof incomingSession === 'string' ? incomingSession : undefined;
          if (isNewInitialize && createdSessionId && targetEntry && resp && !resp.error) {
            targetEntry.lastActiveAt = Date.now();
            sessions.set(createdSessionId, targetEntry);
            activeSession = createdSessionId;
          } else if (boundSessionEntry) {
            boundSessionEntry.lastActiveAt = Date.now();
          }
          const headers: Record<string, string> = {};
          if (resp) headers['Content-Type'] = 'application/json';
          if (activeSession) headers['Mcp-Session-Id'] = activeSession;
          res.writeHead(resp ? 200 : 202, headers);
          res.end(resp ? JSON.stringify(resp) : '');
        } catch {
          if (!res.headersSent && !res.writableEnded && !res.destroyed) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32603, message: 'Internal server error' },
              }),
            );
          }
        }
      })();
    });
  });

  server.maxConnections = maxConnections;
  server.headersTimeout = 5000;
  server.requestTimeout = 30_000;

  boundPort = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      server.off('error', reject);
      const addr = server.address();
      resolve(typeof addr === 'object' && addr ? addr.port : requestedPort);
    });
  });

  return {
    port: boundPort,
    host,
    engine: defaultEngine,
    getSessionCount: () => {
      evictExpiredSessions();
      return sessions.size;
    },
    ...(expectedToken !== undefined ? { token: expectedToken } : {}),
    ...(tokenPath !== undefined ? { tokenPath } : {}),
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(sessionSweeper);
        for (const entry of sessions.values()) {
          entry.engine.disconnectClient();
        }
        sessions.clear();
        defaultEngine.disconnectClient();
        server.close(() => resolve());
      }),
  };
}
