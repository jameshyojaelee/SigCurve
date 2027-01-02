import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  assertLoopbackOsiUrl,
  MIN_OSI_HMAC_SECRET_BYTES,
  OSI_LIVE_V2_PORTS,
  OSI_LIVE_V2_PROTOCOL,
  OsiLiveError,
  OsiReplayGuard,
  verifyOsiEnvelope,
  type OsiSignedEnvelopeV2,
  type SigCurveOsiLivePayloadV2,
} from '@sigcurve/stat-data';
import {
  generateAndSaveMcpHttpToken,
  hasDuplicateHostHeader,
  hasDuplicateOriginHeader,
  isAllowedHost,
  isAllowedOrigin,
  SecurityError,
  verifyBearerToken,
} from './security.js';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const DEFAULT_SIGCURVE_WS_HOST = '127.0.0.1';
export const DEFAULT_SIGCURVE_WS_PORT = OSI_LIVE_V2_PORTS.sigcurve;

export type WsBridgeEventType =
  | 'workspace:update'
  | 'table:update'
  | 'analysis:complete'
  | 'curve:fit'
  | 'exclusion:toggle'
  | 'plot:update'
  | 'layout:update'
  | 'agent_activity'
  | 'agent_presence'
  | 'suite_handoff'
  | 'suite_handoff_ack'
  | 'osi_live_v2'
  | 'osi_live_v2_ack'
  | 'ping'
  | 'ack'
  | 'error';

export interface AgentPresencePayload {
  clientId: string;
  clientName: string;
  displayName: string;
  clientVersion?: string;
  state: 'connected' | 'disconnected';
  timestamp: string;
}

export interface AgentActivityPayload {
  tool: string;
  summary: string;
  timestamp: string;
  tableId?: string;
  plotId?: string;
  agentAction?: string;
  clientName?: string;
  clientDisplayName?: string;
}

const KNOWN_MCP_CLIENT_LABELS: ReadonlyArray<readonly [RegExp, string]> = [
  [/claude[-_\s]?desktop|claude[-_\s]?ai/i, 'Claude Desktop'],
  [/claude[-_\s]?code/i, 'Claude Code'],
  [/cursor/i, 'Cursor'],
  [/windsurf|codeium/i, 'Windsurf'],
  [/antigravity|agy/i, 'Antigravity'],
  [/codex/i, 'Codex CLI'],
  [/gemini[-_\s]?cli|^gemini$/i, 'Gemini CLI'],
  [/cline/i, 'Cline'],
  [/continue/i, 'Continue'],
  [/vscode|visual[-_\s]?studio[-_\s]?code/i, 'VS Code'],
  [/chatgpt|openai/i, 'ChatGPT'],
];

/**
 * Convert an MCP `initialize.params.clientInfo.name` identifier into a clean user-facing label.
 */
export function formatMcpClientDisplayName(rawName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) return 'MCP Client';
  for (const [pattern, label] of KNOWN_MCP_CLIENT_LABELS) {
    if (pattern.test(trimmed)) return label;
  }
  return trimmed
    .replace(/[-_]+/g, ' ')
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
    .slice(0, 48);
}

export interface WsBridgeMessage {
  type: WsBridgeEventType;
  id?: string;
  event?: string;
  status?: string;
  timestamp?: string;
  payload?: unknown;
}

export interface WsBridgeBroadcaster {
  broadcast(msg: WsBridgeMessage, excludeClientId?: string): number;
  flush?: () => Promise<void>;
  stop?: () => Promise<void>;
}

export interface WsBridgeEndpoint {
  host: string;
  port: number;
  url: string;
}

function normalizeLoopbackHost(rawHost: string): string {
  const unbracketed = rawHost.trim().replace(/^\[|\]$/g, '');
  if (unbracketed.includes(':')) {
    try {
      const u = new URL(`http://[${unbracketed}]`);
      return u.hostname.replace(/^\[|\]$/g, '');
    } catch {
      return unbracketed;
    }
  }
  return unbracketed;
}

function formatHostForAuthority(host: string): string {
  const clean = host.replace(/^\[|\]$/g, '');
  return clean.includes(':') ? `[${clean}]` : clean;
}

function isLoopbackHost(host: string): boolean {
  const lower = normalizeLoopbackHost(host).toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1';
}

/**
 * Resolve the SigCurve WS bridge endpoint from explicit options, `SIGCURVE_WS_URL`,
 * and `SIGCURVE_WS_PORT` environment variables (defaulting to `ws://127.0.0.1:47841`).
 */
export function resolveWsBridgeEndpoint(
  options: { host?: string; port?: number; wsUrl?: string; env?: NodeJS.ProcessEnv } = {},
): WsBridgeEndpoint {
  const env = options.env ?? process.env;
  let host = DEFAULT_SIGCURVE_WS_HOST;
  let port = DEFAULT_SIGCURVE_WS_PORT;

  const rawUrl = options.wsUrl ?? env.SIGCURVE_WS_URL;
  if (rawUrl && rawUrl.trim().length > 0) {
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.hostname) {
        host = normalizeLoopbackHost(parsed.hostname);
      }
      if (parsed.port) {
        const parsedPort = Number.parseInt(parsed.port, 10);
        if (Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535) {
          port = parsedPort;
        }
      }
    } catch {
      // Ignore malformed SIGCURVE_WS_URL and fall back to SIGCURVE_WS_PORT / defaults
    }
  }

  if (env.SIGCURVE_WS_PORT && !options.wsUrl && !env.SIGCURVE_WS_URL) {
    const envPort = Number.parseInt(env.SIGCURVE_WS_PORT, 10);
    if (Number.isInteger(envPort) && envPort >= 0 && envPort <= 65535) {
      port = envPort;
    }
  } else if (env.SIGCURVE_WS_PORT && options.port === undefined) {
    const raw = (options.wsUrl ?? env.SIGCURVE_WS_URL ?? '').trim();
    let urlHadPort = false;
    try {
      urlHadPort = raw.length > 0 && new URL(raw).port !== '';
    } catch {
      urlHadPort = false;
    }
    if (!urlHadPort) {
      const envPort = Number.parseInt(env.SIGCURVE_WS_PORT, 10);
      if (Number.isInteger(envPort) && envPort >= 0 && envPort <= 65535) {
        port = envPort;
      }
    }
  }

  if (options.host !== undefined && options.host.trim().length > 0) {
    host = normalizeLoopbackHost(options.host);
  }
  if (
    options.port !== undefined &&
    Number.isInteger(options.port) &&
    options.port >= 0 &&
    options.port <= 65535
  ) {
    port = options.port;
  }

  if (!isLoopbackHost(host)) {
    throw new Error(`Refusing non-loopback WS bridge host: "${host}"`);
  }

  return { host, port, url: `ws://${formatHostForAuthority(host)}:${port}` };
}

export interface CanvasWsBridgeOptions {
  port?: number;
  host?: string;
  wsUrl?: string;
  maxPayloadBytes?: number;
  maxClients?: number;
  allowedOrigins?: readonly string[];
  /** Explicit per-launch Bearer/query token (auto-generated 32-byte hex when omitted unless `insecureNoAuth` is true). */
  authToken?: string;
  /** Optional `0600` file path where the per-launch WS token is persisted. */
  tokenFilePath?: string;
  /** Explicit opt-in for isolated test harnesses only; disables WS upgrade token check. */
  insecureNoAuth?: boolean;
  /** Optional custom path to Desktop runtime discovery file (`~/.sigcurve/desktop-runtime.json`) for relay auth verification. */
  desktopRuntimePath?: string;
  /** Optional explicit HMAC-SHA256 secret for `osi-live-v2` envelopes (defaults to `authToken` when >= 16 bytes). */
  osiLiveSecret?: string;
  /** Optional shared replay-nonce guard for `osi-live-v2` envelopes. */
  osiReplayGuard?: OsiReplayGuard;
  /** Callback invoked after cryptographic verification of an inbound `osi-live-v2` envelope. */
  onOsiLiveEnvelope?: (envelope: OsiSignedEnvelopeV2<SigCurveOsiLivePayloadV2>) => void;
  onMessage?: (msg: WsBridgeMessage) => void;
}

export interface VerifiedDesktopRuntimeInfo {
  version: string;
  pid: number;
  wsUrl: string;
  handoffToken: string;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

/**
 * Safely read and verify `~/.sigcurve/desktop-runtime.json` (non-symlink, regular file,
 * owner-only `0600` permissions on Unix, live PID, valid loopback wsUrl + 64-hex token).
 */
export function readVerifiedDesktopRuntimeFile(
  runtimePath?: string,
): VerifiedDesktopRuntimeInfo | null {
  const target =
    runtimePath ?? path.join(os.homedir(), '.sigcurve', 'desktop-runtime.json');
  try {
    const st = fs.lstatSync(target);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) {
      return null;
    }
    const raw = fs.readFileSync(target, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed.version !== 'string' ||
      typeof parsed.pid !== 'number' ||
      typeof parsed.wsUrl !== 'string' ||
      typeof parsed.handoffToken !== 'string'
    ) {
      return null;
    }
    if (!/^[0-9a-f]{32,128}$/i.test(parsed.handoffToken)) return null;
    if (!isProcessAlive(parsed.pid)) return null;
    const ep = resolveWsBridgeEndpoint({ wsUrl: parsed.wsUrl });
    if (!isLoopbackHost(ep.host)) return null;
    return {
      version: parsed.version,
      pid: parsed.pid,
      wsUrl: parsed.wsUrl,
      handoffToken: parsed.handoffToken,
    };
  } catch {
    return null;
  }
}

function constantTimeTokenMatch(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function verifyWsUpgradeAuth(
  req: http.IncomingMessage,
  expectedToken: string | undefined,
): boolean {
  if (expectedToken === undefined) return true;
  if (verifyBearerToken(req.headers.authorization, expectedToken)) {
    return true;
  }
  try {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const qTok = parsedUrl.searchParams.get('token') ?? undefined;
    if (constantTimeTokenMatch(qTok, expectedToken)) {
      return true;
    }
  } catch {
    // malformed URL
  }
  return false;
}

interface WsClient {
  id: string;
  socket: net.Socket;
  rxChunks: Buffer[];
  rxBytes: number;
  closed: boolean;
  fragmentOpcode: number | null;
  fragmentChunks: Buffer[];
  fragmentBytes: number;
}

const MAX_FRAGMENT_FRAMES = 256;

function encodeServerFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodeClientFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  const maskKey = crypto.randomBytes(4);
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, maskKey, masked]);
}

function encodeCloseFrame(code: number, reason = ''): Buffer {
  const reasonBuf = Buffer.from(reason, 'utf8');
  const payload = Buffer.alloc(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  return encodeServerFrame(0x8, payload);
}

/**
 * Localhost RFC 6455 WebSocket bridge (`127.0.0.1:47841`) connecting SigCurve CLI (`--sync`),
 * MCP server, and Desktop/Web Studio with strict Origin/Host enforcement and payload limits.
 */
export class CanvasWsBridge implements WsBridgeBroadcaster {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly maxPayloadBytes: number;
  private readonly maxOutboundBytes: number;
  private readonly maxClients: number;
  private readonly allowedOrigins?: readonly string[];
  private readonly authToken?: string;
  private readonly tokenPath?: string;
  private readonly osiLiveSecret?: string;
  private readonly osiReplayGuard: OsiReplayGuard;
  private readonly onOsiLiveEnvelope?: (
    envelope: OsiSignedEnvelopeV2<SigCurveOsiLivePayloadV2>,
  ) => void;
  private readonly onMessage?: (msg: WsBridgeMessage) => void;
  private server: http.Server | null = null;
  private clients = new Set<WsClient>();
  private actualPort = 0;

  constructor(options: CanvasWsBridgeOptions = {}) {
    const endpoint = resolveWsBridgeEndpoint({
      host: options.host,
      port: options.port,
      wsUrl: options.wsUrl,
    });
    this.host = endpoint.host;
    this.requestedPort = options.port !== undefined ? options.port : endpoint.port;
    this.maxPayloadBytes = options.maxPayloadBytes ?? 2 * 1024 * 1024; // 2 MiB
    this.maxOutboundBytes = 4 * this.maxPayloadBytes;
    this.maxClients = options.maxClients ?? 16;
    this.allowedOrigins = options.allowedOrigins;
    this.onMessage = options.onMessage;
    this.onOsiLiveEnvelope = options.onOsiLiveEnvelope;
    this.osiReplayGuard = options.osiReplayGuard ?? new OsiReplayGuard();
    if (options.insecureNoAuth) {
      this.authToken = undefined;
    } else if (options.authToken !== undefined) {
      if (options.authToken.trim().length === 0) {
        throw new SecurityError('WS bridge authToken must not be empty', 400);
      }
      this.authToken = options.authToken.trim();
    } else if (options.tokenFilePath) {
      const saved = generateAndSaveMcpHttpToken(options.tokenFilePath);
      this.authToken = saved.token;
      this.tokenPath = saved.tokenPath;
    } else {
      this.authToken = crypto.randomBytes(32).toString('hex');
    }
    this.osiLiveSecret =
      options.osiLiveSecret !== undefined
        ? options.osiLiveSecret
        : this.authToken && this.authToken.length >= MIN_OSI_HMAC_SECRET_BYTES
          ? this.authToken
          : undefined;
  }

  get token(): string | undefined {
    return this.authToken;
  }

  get tokenFilePath(): string | undefined {
    return this.tokenPath;
  }

  get port(): number {
    return this.actualPort;
  }

  get clientCount(): number {
    return this.clients.size;
  }

  async start(): Promise<number> {
    if (this.server) return this.actualPort;

    const server = http.createServer((req, res) => {
      if (
        hasDuplicateOriginHeader(req.rawHeaders) ||
        hasDuplicateHostHeader(req.rawHeaders) ||
        !isAllowedOrigin(req.headers.origin, this.allowedOrigins) ||
        !isAllowedHost(req.headers.host, this.actualPort || undefined)
      ) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden Origin or Host');
        return;
      }
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            bridge: 'sigcurve-ws-bridge',
            port: this.actualPort,
            clients: this.clients.size,
          }),
        );
        return;
      }
      res.writeHead(426, { 'Content-Type': 'text/plain' });
      res.end('Upgrade Required: connect via WebSocket');
    });
    server.headersTimeout = 5000;
    server.requestTimeout = 10000;

    server.on('upgrade', (req, socket: net.Socket, head) => {
      if (
        hasDuplicateOriginHeader(req.rawHeaders) ||
        hasDuplicateHostHeader(req.rawHeaders) ||
        !isAllowedOrigin(req.headers.origin, this.allowedOrigins) ||
        !isAllowedHost(req.headers.host, this.actualPort || undefined)
      ) {
        socket.write(
          'HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nForbidden Origin or Host',
        );
        socket.destroy();
        return;
      }

      if (!verifyWsUpgradeAuth(req, this.authToken)) {
        socket.write(
          'HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nUnauthorized: missing or invalid WS bridge token',
        );
        socket.destroy();
        return;
      }

      if (this.clients.size >= this.maxClients) {
        socket.write(
          'HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nToo many WS bridge clients',
        );
        socket.destroy();
        return;
      }

      const key = req.headers['sec-websocket-key'];
      const upgrade = (req.headers.upgrade ?? '').toLowerCase();
      if (!key || upgrade !== 'websocket') {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nBad WebSocket Upgrade');
        socket.destroy();
        return;
      }

      const accept = crypto
        .createHash('sha1')
        .update(key + WS_MAGIC_GUID)
        .digest('base64');

      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '\r\n',
        ].join('\r\n'),
      );

      const initialHead = head && head.length > 0 ? Buffer.from(head) : null;
      const client: WsClient = {
        id: crypto.randomUUID(),
        socket,
        rxChunks: initialHead ? [initialHead] : [],
        rxBytes: initialHead ? initialHead.length : 0,
        closed: false,
        fragmentOpcode: null,
        fragmentChunks: [],
        fragmentBytes: 0,
      };
      this.clients.add(client);

      socket.setTimeout(300_000, () => {
        this.closeClient(client, 1001, 'Idle timeout');
      });

      socket.on('data', (chunk: Buffer) => {
        if (client.closed) return;
        client.rxChunks.push(chunk);
        client.rxBytes += chunk.length;
        this.drainClientFrames(client);
        if (!client.closed && client.rxBytes > this.maxPayloadBytes + 64) {
          this.closeClient(client, 1009, 'Payload exceeds maximum limit');
        }
      });

      const cleanup = () => {
        client.closed = true;
        client.rxChunks = [];
        client.rxBytes = 0;
        this.clients.delete(client);
      };
      socket.on('close', cleanup);
      socket.on('error', cleanup);

      if (client.rxBytes > 0) {
        this.drainClientFrames(client);
        if (!client.closed && client.rxBytes > this.maxPayloadBytes + 64) {
          this.closeClient(client, 1009, 'Payload exceeds maximum limit');
        }
      }
    });

    this.server = server;

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.requestedPort, this.host.replace(/^\[|\]$/g, ''), () => {
        server.off('error', reject);
        const addr = server.address();
        this.actualPort = typeof addr === 'object' && addr ? addr.port : this.requestedPort;
        resolve();
      });
    });

    return this.actualPort;
  }

  private peekBytes(client: WsClient, count: number): Buffer {
    if (client.rxChunks.length === 1) return client.rxChunks[0];
    const combined = Buffer.concat(client.rxChunks, client.rxBytes);
    client.rxChunks = [combined];
    return combined.subarray(0, Math.min(count, combined.length));
  }

  private consumeBytes(client: WsClient, count: number): Buffer {
    const combined =
      client.rxChunks.length === 1
        ? client.rxChunks[0]
        : Buffer.concat(client.rxChunks, client.rxBytes);
    const slice = combined.subarray(0, count);
    const rest = combined.subarray(count);
    client.rxChunks = rest.length > 0 ? [rest] : [];
    client.rxBytes = rest.length;
    return slice;
  }

  private drainClientFrames(client: WsClient): void {
    while (!client.closed && client.rxBytes >= 2) {
      const headerProbe = this.peekBytes(client, 10);
      const b0 = headerProbe[0];
      const b1 = headerProbe[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      if (!masked) {
        this.closeClient(client, 1002, 'Client frames must be masked');
        return;
      }
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (client.rxBytes < 4) return;
        payloadLen = headerProbe.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (client.rxBytes < 10) return;
        const bigLen = headerProbe.readBigUInt64BE(2);
        if (bigLen > BigInt(this.maxPayloadBytes)) {
          this.closeClient(client, 1009, 'Payload exceeds maximum limit');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > this.maxPayloadBytes) {
        this.closeClient(client, 1009, 'Payload exceeds maximum limit');
        return;
      }

      // RFC 6455 Section 5.5: Control frames (0x8, 0x9, 0xa) MUST have FIN=1 and payload <= 125 bytes.
      const isControlFrame = (opcode & 0x08) !== 0;
      if (isControlFrame) {
        if (!fin || payloadLen > 125 || (opcode !== 0x8 && opcode !== 0x9 && opcode !== 0xa)) {
          this.closeClient(client, 1002, 'Invalid WebSocket control frame');
          return;
        }
      } else if (opcode !== 0x0 && opcode !== 0x1 && opcode !== 0x2) {
        this.closeClient(client, 1002, 'Unsupported WebSocket opcode');
        return;
      }

      const maskLen = 4;
      const totalFrameLen = offset + maskLen + payloadLen;
      if (client.rxBytes < totalFrameLen) {
        return;
      }

      const frame = this.consumeBytes(client, totalFrameLen);
      const maskKey = frame.subarray(offset, offset + 4);
      const payloadStart = offset + maskLen;
      const payload = Buffer.from(frame.subarray(payloadStart, totalFrameLen));
      for (let i = 0; i < payload.length; i++) {
        payload[i] ^= maskKey[i & 3];
      }

      if (opcode === 0x8) {
        this.closeClient(client, 1000, 'Normal closure');
        return;
      }
      if (opcode === 0x9) {
        if (!client.closed) {
          this.writeFrameWithBackpressure(client, encodeServerFrame(0xa, payload));
        }
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (client.fragmentOpcode !== null) {
          this.closeClient(client, 1002, 'Unexpected data frame during fragmented message');
          return;
        }
        if (fin) {
          if (opcode === 0x1) {
            this.handleTextMessage(client, payload.toString('utf8'));
          }
        } else {
          client.fragmentOpcode = opcode;
          client.fragmentChunks = [payload];
          client.fragmentBytes = payload.length;
        }
        continue;
      }

      if (opcode === 0x0) {
        if (client.fragmentOpcode === null) {
          this.closeClient(client, 1002, 'Unexpected continuation frame');
          return;
        }
        if (
          client.fragmentChunks.length >= MAX_FRAGMENT_FRAMES ||
          client.fragmentBytes + payload.length > this.maxPayloadBytes
        ) {
          client.fragmentOpcode = null;
          client.fragmentChunks = [];
          client.fragmentBytes = 0;
          this.closeClient(client, 1009, 'Payload exceeds maximum limit');
          return;
        }
        client.fragmentChunks.push(payload);
        client.fragmentBytes += payload.length;
        if (fin) {
          const full = Buffer.concat(client.fragmentChunks, client.fragmentBytes);
          const originalOpcode = client.fragmentOpcode;
          client.fragmentOpcode = null;
          client.fragmentChunks = [];
          client.fragmentBytes = 0;
          if (originalOpcode === 0x1) {
            this.handleTextMessage(client, full.toString('utf8'));
          }
        }
      }
    }
  }

  private handleTextMessage(sender: WsClient, text: string): void {
    let rawObj: Record<string, unknown>;
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Expected JSON object');
      }
      rawObj = parsed as Record<string, unknown>;
    } catch {
      this.sendToClient(sender, {
        type: 'error',
        payload: { message: 'Invalid JSON bridge message' },
      });
      return;
    }

    // Handle raw or wrapped `osi-live-v2` HMAC-SHA256 signed envelopes
    if (rawObj.protocol === OSI_LIVE_V2_PROTOCOL) {
      void this.handleOsiLiveV2Message(sender, rawObj);
      return;
    }

    if (typeof rawObj.type !== 'string' || rawObj.type.trim().length === 0) {
      this.sendToClient(sender, {
        type: 'error',
        payload: { message: 'Invalid JSON bridge message' },
      });
      return;
    }

    if (rawObj.type.trim().toLowerCase() === 'osi_live_v2') {
      const candidate =
        rawObj.envelope && typeof rawObj.envelope === 'object'
          ? rawObj.envelope
          : rawObj.payload && typeof rawObj.payload === 'object'
            ? rawObj.payload
            : rawObj;
      void this.handleOsiLiveV2Message(sender, candidate);
      return;
    }

    const msg = rawObj as unknown as WsBridgeMessage;

    if (msg.type === 'ping') {
      this.sendToClient(sender, {
        type: 'ack',
        event: 'ping',
        status: 'ok',
        id: msg.id,
        timestamp: new Date().toISOString(),
        payload: { pong: true },
      });
      return;
    }

    // Strip any embedded token before broadcasting so secrets never leak to connected peers
    const { token: _stripToken, ...sanitized } = msg as WsBridgeMessage & { token?: unknown };
    const enriched: WsBridgeMessage = {
      ...sanitized,
      id: sanitized.id ?? crypto.randomUUID(),
      timestamp: sanitized.timestamp ?? new Date().toISOString(),
    };

    const notified = this.broadcast(enriched, sender.id);
    this.onMessage?.(enriched);
    this.sendToClient(sender, {
      type: 'ack',
      event: enriched.type,
      status: 'ok',
      id: enriched.id,
      timestamp: new Date().toISOString(),
      payload: { accepted: true, clientsNotified: notified },
    });
  }

  private async handleOsiLiveV2Message(sender: WsClient, candidate: unknown): Promise<void> {
    if (!this.osiLiveSecret) {
      this.sendToClient(sender, {
        type: 'osi_live_v2_ack',
        status: 'error',
        timestamp: new Date().toISOString(),
        payload: {
          ok: false,
          error: 'OSI_WEAK_SECRET',
          message: 'No osi-live-v2 HMAC secret is configured on this bridge.',
        },
      });
      return;
    }

    try {
      const verified = await verifyOsiEnvelope(candidate, this.osiLiveSecret, {
        replayGuard: this.osiReplayGuard,
        originUrl: `ws://${formatHostForAuthority(this.host)}:${this.actualPort || this.requestedPort}`,
      });
      const forwarded: WsBridgeMessage = {
        type: 'osi_live_v2',
        id: verified.envelope.envelopeId,
        timestamp: verified.envelope.sentAtIso,
        payload: verified.envelope,
      };
      const notified = this.broadcast(forwarded, sender.id);
      this.onOsiLiveEnvelope?.(verified.envelope);
      this.onMessage?.(forwarded);
      this.sendToClient(sender, {
        type: 'osi_live_v2_ack',
        event: 'osi_live_v2',
        status: 'ok',
        id: verified.envelope.envelopeId,
        timestamp: new Date().toISOString(),
        payload: {
          ok: true,
          envelopeId: verified.envelope.envelopeId,
          messageType: verified.envelope.messageType,
          clientsNotified: notified,
        },
      });
    } catch (err) {
      const code = err instanceof OsiLiveError ? err.code : 'OSI_INVALID_ENVELOPE';
      const message = err instanceof Error ? err.message : String(err);
      this.sendToClient(sender, {
        type: 'osi_live_v2_ack',
        event: 'osi_live_v2',
        status: 'error',
        timestamp: new Date().toISOString(),
        payload: {
          ok: false,
          error: code,
          message,
        },
      });
    }
  }

  private writeFrameWithBackpressure(client: WsClient, frame: Buffer): boolean {
    if (client.closed || client.socket.destroyed) return false;
    if (client.socket.writableLength + frame.length > this.maxOutboundBytes) {
      this.closeClient(client, 1008, 'Slow consumer backpressure limit exceeded');
      return false;
    }
    client.socket.write(frame);
    return true;
  }

  private sendToClient(client: WsClient, msg: WsBridgeMessage): void {
    if (client.closed || client.socket.destroyed) return;
    const frame = encodeServerFrame(0x1, Buffer.from(JSON.stringify(msg), 'utf8'));
    this.writeFrameWithBackpressure(client, frame);
  }

  private closeClient(client: WsClient, code: number, reason: string): void {
    if (client.closed) return;
    client.closed = true;
    this.clients.delete(client);
    if (!client.socket.destroyed) {
      client.socket.write(encodeCloseFrame(code, reason));
      client.socket.end();
    }
  }

  broadcast(msg: WsBridgeMessage, excludeClientId?: string): number {
    const enriched: WsBridgeMessage = {
      ...msg,
      id: msg.id ?? crypto.randomUUID(),
      timestamp: msg.timestamp ?? new Date().toISOString(),
    };
    const frame = encodeServerFrame(0x1, Buffer.from(JSON.stringify(enriched), 'utf8'));
    let count = 0;
    for (const c of [...this.clients]) {
      if (excludeClientId && c.id === excludeClientId) continue;
      if (this.writeFrameWithBackpressure(c, frame)) {
        count++;
      }
    }
    return count;
  }

  async stop(): Promise<void> {
    for (const c of [...this.clients]) {
      this.closeClient(c, 1001, 'Server shutting down');
    }
    this.clients.clear();
    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
}

/**
 * Pure-Node RFC 6455 client helper to push a single event to `ws://127.0.0.1:47841`
 * and wait for the server's `ack` frame (used by CLI `--sync` and MCP client relay).
 */
export async function pushWsBridgeEvent(
  event: WsBridgeMessage,
  options: {
    host?: string;
    port?: number;
    wsUrl?: string;
    origin?: string;
    token?: string;
    timeoutMs?: number;
  } = {},
): Promise<{ ok: boolean; statusCode?: number; ack?: WsBridgeMessage; error?: string }> {
  const endpoint = resolveWsBridgeEndpoint({
    host: options.host,
    port: options.port,
    wsUrl: options.wsUrl,
  });
  const host = endpoint.host.replace(/^\[|\]$/g, '');
  const hostHeader = formatHostForAuthority(host);
  const port = endpoint.port;
  const timeoutMs = options.timeoutMs ?? 2000;
  const effectiveToken =
    options.token ??
    (() => {
      const rt = readVerifiedDesktopRuntimeFile();
      if (!rt) return undefined;
      try {
        const rtEp = resolveWsBridgeEndpoint({ wsUrl: rt.wsUrl });
        if (rtEp.port === port && rtEp.host === endpoint.host) {
          return rt.handoffToken;
        }
      } catch {
        // ignore
      }
      return undefined;
    })();

  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    let upgraded = false;
    let rxBuf = Buffer.alloc(0);

    const done = (result: {
      ok: boolean;
      statusCode?: number;
      ack?: WsBridgeMessage;
      error?: string;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };

    const timer = setTimeout(() => done({ ok: false, error: 'WebSocket bridge timeout' }), timeoutMs);

    socket.on('error', (err) => done({ ok: false, error: err.message }));

    socket.on('connect', () => {
      const key = crypto.randomBytes(16).toString('base64');
      const headers = [
        'GET / HTTP/1.1',
        `Host: ${hostHeader}:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
      ];
      if (effectiveToken) {
        headers.push(`Authorization: Bearer ${effectiveToken}`);
      }
      if (options.origin !== undefined) {
        headers.push(`Origin: ${options.origin}`);
      }
      socket.write(headers.join('\r\n') + '\r\n\r\n');
    });

    socket.on('data', (chunk: Buffer) => {
      rxBuf = Buffer.concat([rxBuf, chunk]);
      if (!upgraded) {
        const headerEnd = rxBuf.indexOf('\r\n\r\n');
        if (headerEnd < 0) return;
        const headerStr = rxBuf.subarray(0, headerEnd).toString('utf8');
        const statusLine = headerStr.split('\r\n')[0] ?? '';
        const statusMatch = /^HTTP\/1\.1\s+(\d+)/.exec(statusLine);
        const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
        if (statusCode !== 101) {
          done({ ok: false, statusCode, error: statusLine });
          return;
        }
        upgraded = true;
        rxBuf = rxBuf.subarray(headerEnd + 4);
        const payload = Buffer.from(JSON.stringify(event), 'utf8');
        socket.write(encodeClientFrame(0x1, payload));
      }

      while (upgraded && rxBuf.length >= 2) {
        const opcode = rxBuf[0] & 0x0f;
        const masked = (rxBuf[1] & 0x80) !== 0;
        let len = rxBuf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (rxBuf.length < 4) break;
          len = rxBuf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (rxBuf.length < 10) break;
          len = Number(rxBuf.readBigUInt64BE(2));
          off = 10;
        }
        if (!Number.isSafeInteger(len) || len < 0) {
          done({ ok: false, error: 'Invalid WebSocket frame length' });
          return;
        }
        const maskBytes = masked ? 4 : 0;
        if (rxBuf.length < off + maskBytes + len) break;
        const body = Buffer.from(rxBuf.subarray(off + maskBytes, off + maskBytes + len));
        if (masked) {
          const maskKey = rxBuf.subarray(off, off + 4);
          for (let i = 0; i < body.length; i++) {
            body[i] ^= maskKey[i & 3];
          }
        }
        rxBuf = rxBuf.subarray(off + maskBytes + len);

        if (opcode === 0x8) {
          const code = body.length >= 2 ? body.readUInt16BE(0) : 1000;
          done({ ok: false, statusCode: code, error: `Closed with code ${code}` });
          return;
        }
        if (opcode === 0x9) {
          if (!socket.destroyed) {
            socket.write(encodeClientFrame(0xa, body));
          }
          continue;
        }
        if (opcode === 0xa) {
          continue;
        }
        if (opcode === 0x1) {
          let parsedMsg: WsBridgeMessage | undefined;
          try {
            parsedMsg = JSON.parse(body.toString('utf8')) as WsBridgeMessage;
          } catch {
            continue;
          }
          if (parsedMsg && (parsedMsg.type === 'ack' || parsedMsg.type === 'osi_live_v2_ack')) {
            const ackOk =
              parsedMsg.type === 'ack' ||
              parsedMsg.status === 'ok' ||
              Boolean(
                parsedMsg.payload &&
                  typeof parsedMsg.payload === 'object' &&
                  (parsedMsg.payload as Record<string, unknown>).ok === true,
              );
            done({
              ok: ackOk,
              statusCode: 101,
              ack: parsedMsg,
              ...(ackOk
                ? {}
                : {
                    error: String(
                      (parsedMsg.payload as Record<string, unknown> | undefined)?.message ??
                        (parsedMsg.payload as Record<string, unknown> | undefined)?.error ??
                        'osi_live_v2 rejected',
                    ),
                  }),
            });
            return;
          }
        }
      }
    });
  });
}

/**
 * Client-mode relay used when `:47841` is already hosted by SigCurve Desktop.
 * Forwards every `broadcast()` directly into the running WS bridge.
 */
export class WsBridgeClientRelay implements WsBridgeBroadcaster {
  readonly host: string;
  readonly port: number;
  private readonly token?: string;
  private readonly timeoutMs: number;
  private readonly pending = new Set<Promise<void>>();
  private queue: Promise<void> = Promise.resolve();

  constructor(
    options: { host?: string; port?: number; wsUrl?: string; token?: string; timeoutMs?: number } = {},
  ) {
    const endpoint = resolveWsBridgeEndpoint(options);
    this.host = endpoint.host;
    this.port = endpoint.port;
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? 2000;
  }

  broadcast(msg: WsBridgeMessage): number {
    const enriched: WsBridgeMessage = {
      ...msg,
      id: msg.id ?? crypto.randomUUID(),
      timestamp: msg.timestamp ?? new Date().toISOString(),
    };
    const p = this.queue.then(() =>
      pushWsBridgeEvent(enriched, {
        host: this.host,
        port: this.port,
        token: this.token,
        timeoutMs: this.timeoutMs,
      })
        .then(() => undefined)
        .catch(() => undefined),
    );
    this.queue = p;
    this.pending.add(p);
    void p.finally(() => {
      this.pending.delete(p);
    });
    return 1;
  }

  async flush(): Promise<void> {
    await this.queue;
    if (this.pending.size === 0) return;
    await Promise.all([...this.pending]);
  }

  async stop(): Promise<void> {
    await this.flush();
  }
}

/**
 * Start an authenticated local WS bridge server on `host:port`.
 *
 * P0-SC-3 Port-Squat Defense: If the port is already bound (`EADDRINUSE`), we ONLY enter
 * client-relay mode when we hold a verified per-launch token (explicit `authToken` or verified
 * `0600` `~/.sigcurve/desktop-runtime.json` matching the endpoint + live PID) AND an authenticated
 * `ping` handshake succeeds. Otherwise we fail closed instead of leaking workspace data to a
 * local port squatter.
 */
export async function createWsBridgeOrRelay(
  options: CanvasWsBridgeOptions = {},
): Promise<{
  mode: 'server' | 'relay';
  host: string;
  port: number;
  token?: string;
  bridge: WsBridgeBroadcaster;
}> {
  const endpoint = resolveWsBridgeEndpoint({
    host: options.host,
    port: options.port,
    wsUrl: options.wsUrl,
  });
  const server = new CanvasWsBridge(options);
  try {
    const boundPort = await server.start();
    return {
      mode: 'server',
      host: endpoint.host,
      port: boundPort,
      token: server.token,
      bridge: server,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EADDRINUSE' && endpoint.port > 0) {
      let relayToken = options.authToken?.trim() || undefined;
      if (!relayToken) {
        const rt = readVerifiedDesktopRuntimeFile(options.desktopRuntimePath);
        if (rt) {
          try {
            const rtEp = resolveWsBridgeEndpoint({ wsUrl: rt.wsUrl });
            if (rtEp.port === endpoint.port && rtEp.host === endpoint.host) {
              relayToken = rt.handoffToken;
            }
          } catch {
            // ignore malformed runtime URL
          }
        }
      }

      if (!relayToken) {
        throw new SecurityError(
          `WS bridge port ${endpoint.host}:${endpoint.port} is already occupied and no verified per-launch auth token is available; refusing unauthenticated port-squat relay`,
          401,
        );
      }

      const probe = await pushWsBridgeEvent(
        { type: 'ping' },
        {
          host: endpoint.host,
          port: endpoint.port,
          token: relayToken,
          timeoutMs: 1500,
        },
      );
      if (!probe.ok || probe.ack?.type !== 'ack') {
        throw new SecurityError(
          `WS bridge listener on ${endpoint.host}:${endpoint.port} failed authenticated handshake (${probe.error ?? `status ${probe.statusCode ?? 'unknown'}`}); refusing relay`,
          401,
        );
      }

      const relay = new WsBridgeClientRelay({
        host: endpoint.host,
        port: endpoint.port,
        token: relayToken,
      });
      return {
        mode: 'relay',
        host: endpoint.host,
        port: endpoint.port,
        token: relayToken,
        bridge: relay,
      };
    }
    throw err;
  }
}

/**
 * Push a signed `osi-live-v2` envelope to a strict loopback peer WebSocket endpoint
 * (defaulting to `OSI_LIVE_V2_PORTS[envelope.targetApp]`, e.g., Pixelogy `:47851` or SigCurve `:47841`).
 */
export async function pushOsiLiveEnvelopeV2(
  envelope: OsiSignedEnvelopeV2<SigCurveOsiLivePayloadV2>,
  options: {
    host?: string;
    port?: number;
    wsUrl?: string;
    origin?: string;
    token?: string;
    timeoutMs?: number;
  } = {},
): Promise<{ ok: boolean; statusCode?: number; ack?: WsBridgeMessage; error?: string }> {
  const defaultPort = OSI_LIVE_V2_PORTS[envelope.targetApp];
  const targetUrl =
    options.wsUrl ??
    `ws://${formatHostForAuthority(options.host ?? DEFAULT_SIGCURVE_WS_HOST)}:${options.port ?? defaultPort}`;
  assertLoopbackOsiUrl(targetUrl, { allowedProtocols: ['ws:', 'wss:'], requirePort: true });

  return pushWsBridgeEvent(
    {
      type: 'osi_live_v2',
      id: envelope.envelopeId,
      timestamp: envelope.sentAtIso,
      payload: envelope,
    },
    {
      wsUrl: targetUrl,
      origin: options.origin,
      token: options.token,
      timeoutMs: options.timeoutMs,
    },
  );
}
