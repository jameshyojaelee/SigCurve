import crypto from 'node:crypto';
import http from 'node:http';
import {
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
  maxBodyBytes?: number;
}

export interface RunningHttpMcpServer {
  port: number;
  host: string;
  engine: SigCurveMcpEngine;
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
  const hasEnvToken = Object.prototype.hasOwnProperty.call(process.env, 'SIGCURVE_MCP_TOKEN');
  const expectedToken =
    options.token !== undefined
      ? options.token
      : hasEnvToken
        ? process.env.SIGCURVE_MCP_TOKEN
        : undefined;
  if (expectedToken !== undefined && expectedToken.trim().length === 0) {
    throw new SecurityError('SIGCURVE_MCP_TOKEN must not be empty', 400);
  }

  const engine = new SigCurveMcpEngine(options);
  const MAX_ISSUED_SESSIONS = 1024;
  const issuedSessions = new Set<string>();
  let boundPort = requestedPort;

  const server = http.createServer((req, res) => {
    // 1. Strict Host & Origin checks (mitigate DNS rebinding & cross-site requests)
    if (
      hasDuplicateOriginHeader(req.rawHeaders) ||
      hasDuplicateHostHeader(req.rawHeaders) ||
      !isAllowedOrigin(req.headers.origin) ||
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
      const incomingSession = req.headers['mcp-session-id'];
      if (typeof incomingSession !== 'string' || incomingSession.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing Mcp-Session-Id header' }));
        return;
      }
      if (!issuedSessions.has(incomingSession)) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unknown or expired Mcp-Session-Id' }));
        return;
      }
      issuedSessions.delete(incomingSession);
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

    const incomingSession = req.headers['mcp-session-id'];
    if (incomingSession !== undefined) {
      if (typeof incomingSession !== 'string' || !issuedSessions.has(incomingSession)) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unknown or expired Mcp-Session-Id' }));
        return;
      }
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

    req.on('end', async () => {
      if (aborted || res.writableEnded) return;
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyStr);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error: invalid JSON' },
          }),
        );
        return;
      }

      const resp = await engine.handleRequestAsync(parsed);
      let activeSession = typeof incomingSession === 'string' ? incomingSession : undefined;
      if (
        !activeSession &&
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        (parsed as { jsonrpc?: unknown }).jsonrpc === '2.0' &&
        (parsed as { method?: unknown }).method === 'initialize' &&
        Object.prototype.hasOwnProperty.call(parsed, 'id') &&
        (parsed as { id?: unknown }).id !== undefined &&
        resp &&
        !resp.error
      ) {
        activeSession = crypto.randomUUID();
        if (issuedSessions.size >= MAX_ISSUED_SESSIONS) {
          const oldest = issuedSessions.values().next().value;
          if (oldest !== undefined) issuedSessions.delete(oldest);
        }
        issuedSessions.add(activeSession);
      }
      const headers: Record<string, string> = {};
      if (resp) headers['Content-Type'] = 'application/json';
      if (activeSession) headers['Mcp-Session-Id'] = activeSession;
      res.writeHead(resp ? 200 : 202, headers);
      res.end(resp ? JSON.stringify(resp) : '');
    });
  });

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
    engine,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
