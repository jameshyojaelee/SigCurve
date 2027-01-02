/**
 * Localhost Live Canvas WebSocket Client (`ws://127.0.0.1:47841`).
 *
 * Connects to the SigCurve Desktop Rust WS bridge or MCP server WS relay
 * so AI agent mutations (`sigcurve-mcp` / `sigcurve` CLI) appear live on the
 * open studio canvas in real time with zero polling.
 */

import { safeParseWorkspace, SIGCURVE_ENGINE_VERSION, type SigCurveWorkspace } from '@sigcurve/stat-core';
import {
  assertLoopbackOsiUrl,
  MIN_OSI_HMAC_SECRET_BYTES,
  OSI_LIVE_V2_PORTS,
  OSI_LIVE_V2_PROTOCOL,
  OsiLiveError,
  OsiReplayGuard,
  signOsiEnvelope,
  SuiteHandoffPayloadSchema,
  verifyOsiEnvelope,
  type OsiLiveAppId,
  type OsiSignedEnvelopeV2,
  type SigCurveDoseResponseSyncV2,
  type SigCurveOsiLivePayloadV2,
  type SigCurveSuperPlotSyncV2,
  type SuiteHandoffPayload,
} from '@sigcurve/stat-data';

export const DEFAULT_WS_BRIDGE_URL = `ws://127.0.0.1:${OSI_LIVE_V2_PORTS.sigcurve}`;

export type WsSyncState = 'disconnected' | 'connecting' | 'connected';

export interface WsSyncLogEntry {
  id: string;
  timestamp: string;
  direction: 'in' | 'out' | 'system';
  eventType: string;
  summary: string;
}

export interface ConnectedMcpAgent {
  clientId: string;
  clientName: string;
  displayName: string;
  clientVersion?: string;
  lastSeenAt: string;
}

export interface AgentPresenceEvent {
  clientId: string;
  clientName: string;
  displayName: string;
  clientVersion?: string;
  state: 'connected' | 'disconnected';
  timestamp: string;
}

export interface AgentActivityEvent {
  tool: string;
  summary: string;
  timestamp: string;
  clientName?: string;
  clientDisplayName?: string;
}

export interface WsSyncCallbacks {
  onStatusChange: (state: WsSyncState) => void;
  onWorkspaceReceived: (workspace: SigCurveWorkspace, source: string) => void;
  onSuiteHandoff?: (payload: SuiteHandoffPayload) => void;
  onOsiLiveEnvelope?: (envelope: OsiSignedEnvelopeV2<SigCurveOsiLivePayloadV2>) => void;
  onOsiSuperPlotSync?: (
    payload: SigCurveSuperPlotSyncV2,
    envelope: OsiSignedEnvelopeV2<SigCurveSuperPlotSyncV2>,
  ) => void;
  onOsiDoseResponseSync?: (
    payload: SigCurveDoseResponseSyncV2,
    envelope: OsiSignedEnvelopeV2<SigCurveDoseResponseSyncV2>,
  ) => void;
  onAgentPresence?: (event: AgentPresenceEvent) => void;
  onAgentActivity?: (event: AgentActivityEvent) => void;
  onSelectNode?: (target: { section?: string; id?: string }) => void;
  onLog?: (entry: WsSyncLogEntry) => void;
}

export interface WsSyncOptions {
  autoReconnect?: boolean;
  authToken?: string | null;
  osiLiveSecret?: string | null;
  osiReplayGuard?: OsiReplayGuard;
}

export class SigCurveWsSyncClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private backoffMs = 1500;
  private disposed = false;
  private hasConnectedOnce = false;
  private autoReconnect: boolean;
  private authToken: string | null;
  private osiLiveSecret: string | null;
  private readonly osiReplayGuard: OsiReplayGuard;
  private seq = 0;

  constructor(
    private readonly url: string,
    private readonly callbacks: WsSyncCallbacks,
    options: WsSyncOptions = {},
  ) {
    assertLoopbackOsiUrl(url, { allowedProtocols: ['ws:', 'wss:'] });
    this.autoReconnect = options.autoReconnect ?? true;
    this.authToken = options.authToken ?? null;
    this.osiLiveSecret = options.osiLiveSecret ?? null;
    this.osiReplayGuard = options.osiReplayGuard ?? new OsiReplayGuard();
  }

  setAuthToken(token: string | null): void {
    this.authToken = token;
  }

  setOsiLiveSecret(secret: string | null): void {
    this.osiLiveSecret = secret;
  }

  private resolveOsiLiveSecret(): string | null {
    if (this.osiLiveSecret && this.osiLiveSecret.length >= MIN_OSI_HMAC_SECRET_BYTES) {
      return this.osiLiveSecret;
    }
    if (this.authToken && this.authToken.length >= MIN_OSI_HMAC_SECRET_BYTES) {
      return this.authToken;
    }
    return null;
  }

  private buildConnectUrl(): string {
    if (!this.authToken) return this.url;
    try {
      const u = new URL(this.url);
      u.searchParams.set('token', this.authToken);
      return u.toString();
    } catch {
      const sep = this.url.includes('?') ? '&' : '?';
      return `${this.url}${sep}token=${encodeURIComponent(this.authToken)}`;
    }
  }

  private log(direction: WsSyncLogEntry['direction'], eventType: string, summary: string): void {
    this.callbacks.onLog?.({
      id: `ws-${Date.now()}-${this.seq++}`,
      timestamp: new Date().toISOString(),
      direction,
      eventType,
      summary,
    });
  }

  connect(): void {
    if (this.disposed || typeof WebSocket === 'undefined') return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.callbacks.onStatusChange('connecting');
    try {
      const ws = new WebSocket(this.buildConnectUrl());
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws || this.disposed) return;
        this.hasConnectedOnce = true;
        this.backoffMs = 1500;
        this.callbacks.onStatusChange('connected');
        this.log('system', 'connected', `Live canvas bridge online at ${this.url}`);
        this.send({ type: 'hello', client: 'sigcurve-web-studio', version: SIGCURVE_ENGINE_VERSION });
      };

      ws.onmessage = (ev) => {
        if (this.ws !== ws || this.disposed) return;
        if (typeof ev.data !== 'string') return;
        this.handleMessage(ev.data);
      };

      ws.onerror = () => {
        if (this.ws !== ws || this.disposed) return;
        // Silence noisy console errors when desktop/MCP bridge is not running
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.callbacks.onStatusChange('disconnected');
        if (!this.disposed && (this.autoReconnect || this.hasConnectedOnce)) {
          this.scheduleReconnect();
        }
      };
    } catch {
      this.callbacks.onStatusChange('disconnected');
      if (!this.disposed && (this.autoReconnect || this.hasConnectedOnce)) {
        this.scheduleReconnect();
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null || this.disposed) return;
    const wait = this.backoffMs;
    this.backoffMs = Math.min(15_000, Math.round(this.backoffMs * 1.6));
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, wait);
  }

  private handleMessage(raw: string): void {
    let parsed: Record<string, unknown>;
    try {
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object') return;
      parsed = obj as Record<string, unknown>;
    } catch {
      return;
    }

    if (parsed.protocol === OSI_LIVE_V2_PROTOCOL) {
      void this.handleOsiLiveEnvelope(parsed);
      return;
    }

    if (typeof parsed.type !== 'string' || parsed.type.length === 0) {
      this.log('in', 'invalid_frame', 'Rejected bridge message with non-string type');
      return;
    }
    const type = parsed.type;
    if (type === 'ack' || type === 'pong' || type === 'hello' || type === 'osi_live_v2_ack') {
      return;
    }

    if (type === 'osi_live_v2') {
      const candidate =
        parsed.envelope && typeof parsed.envelope === 'object'
          ? parsed.envelope
          : parsed.payload && typeof parsed.payload === 'object'
            ? parsed.payload
            : parsed;
      void this.handleOsiLiveEnvelope(candidate);
      return;
    }

    if (type === 'ping') {
      this.send({ type: 'pong', timestamp: new Date().toISOString() });
      return;
    }

    // Handle MCP AI client presence handshake / disconnect events
    if (type === 'agent_presence') {
      const payload =
        parsed.payload && typeof parsed.payload === 'object'
          ? (parsed.payload as Record<string, unknown>)
          : parsed;
      const clientId = typeof payload.clientId === 'string' ? payload.clientId.trim() : '';
      const clientName = typeof payload.clientName === 'string' ? payload.clientName.trim() : 'mcp-client';
      const displayName =
        typeof payload.displayName === 'string' && payload.displayName.trim()
          ? payload.displayName.trim()
          : clientName;
      const clientVersion =
        typeof payload.clientVersion === 'string' && payload.clientVersion.trim()
          ? payload.clientVersion.trim()
          : undefined;
      const state = payload.state === 'disconnected' ? 'disconnected' : 'connected';
      const timestamp =
        typeof payload.timestamp === 'string' ? payload.timestamp : new Date().toISOString();
      if (clientId || displayName) {
        const resolvedId = clientId || displayName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
        this.log(
          'in',
          'agent_presence',
          state === 'connected'
            ? `${displayName}${clientVersion ? ` v${clientVersion}` : ''} connected via MCP`
            : `${displayName} disconnected`,
        );
        this.callbacks.onAgentPresence?.({
          clientId: resolvedId,
          clientName,
          displayName,
          ...(clientVersion ? { clientVersion } : {}),
          state,
          timestamp,
        });
      }
      return;
    }

    // Handle live MCP tool execution activity events
    if (type === 'agent_activity') {
      const payload =
        parsed.payload && typeof parsed.payload === 'object'
          ? (parsed.payload as Record<string, unknown>)
          : parsed;
      const tool = typeof payload.tool === 'string' ? payload.tool : 'mcp_tool';
      const summary = typeof payload.summary === 'string' ? payload.summary : `Ran ${tool}`;
      const timestamp =
        typeof payload.timestamp === 'string' ? payload.timestamp : new Date().toISOString();
      const clientName = typeof payload.clientName === 'string' ? payload.clientName : undefined;
      const clientDisplayName =
        typeof payload.clientDisplayName === 'string' ? payload.clientDisplayName : undefined;
      this.log(
        'in',
        'agent_activity',
        clientDisplayName ? `[${clientDisplayName}] ${summary}` : summary,
      );
      this.callbacks.onAgentActivity?.({
        tool,
        summary,
        timestamp,
        ...(clientName ? { clientName } : {}),
        ...(clientDisplayName ? { clientDisplayName } : {}),
      });
      return;
    }

    // Handle authenticated BioSuite live handoff (e.g. FlowCyto -> SigCurve)
    if (type === 'suite_handoff') {
      const candidate =
        parsed.payload && typeof parsed.payload === 'object' ? parsed.payload : parsed;
      const checked = SuiteHandoffPayloadSchema.safeParse(candidate);
      if (checked.success) {
        const count = checked.data.tables.length;
        this.log(
          'in',
          'suite_handoff',
          `Received live handoff from ${checked.data.sourceApp} ("${checked.data.studyTitle}", ${count} table${count === 1 ? '' : 's'})`,
        );
        this.callbacks.onSuiteHandoff?.(checked.data);
      } else {
        this.log('in', 'suite_handoff_invalid', 'Rejected malformed suite_handoff payload');
      }
      return;
    }

    // Handle full workspace push from MCP server or CLI `--sync`
    const maybeWs =
      parsed.workspace ??
      (parsed.payload && typeof parsed.payload === 'object'
        ? (parsed.payload as Record<string, unknown>).workspace
        : undefined);

    if (maybeWs && typeof maybeWs === 'object') {
      const checked = safeParseWorkspace(maybeWs);
      if (checked.success) {
        const source = String(parsed.source ?? parsed.client ?? 'mcp-agent');
        this.log(
          'in',
          type,
          `Received workspace "${checked.data.name}" (${checked.data.tables.length} tables, ${checked.data.analyses.length} analyses)`,
        );
        this.callbacks.onWorkspaceReceived(checked.data, source);
        return;
      }
    }

    if (type === 'select' || type === 'select_node') {
      const section = typeof parsed.section === 'string' ? parsed.section : undefined;
      const id = typeof parsed.id === 'string' ? parsed.id : undefined;
      this.log('in', type, `Focus ${section ?? 'node'} ${id ?? ''}`);
      this.callbacks.onSelectNode?.({ section, id });
      return;
    }

    this.log('in', type, `Event: ${type}`);
  }

  private async handleOsiLiveEnvelope(candidate: unknown): Promise<void> {
    const secret = this.resolveOsiLiveSecret();
    if (!secret) {
      this.log(
        'in',
        'osi_live_v2_rejected',
        'Rejected osi-live-v2 envelope: no HMAC secret configured',
      );
      return;
    }

    try {
      const verified = await verifyOsiEnvelope(candidate, secret, {
        replayGuard: this.osiReplayGuard,
        expectedTargetApp: 'sigcurve',
        originUrl: this.url,
      });
      if (this.disposed) return;

      const { envelope } = verified;
      this.log(
        'in',
        'osi_live_v2',
        `Verified ${envelope.messageType} from ${envelope.sourceApp} (${envelope.envelopeId})`,
      );
      this.callbacks.onOsiLiveEnvelope?.(envelope);
      if (envelope.payload.kind === 'sigcurve.superplot_sync.v2') {
        this.callbacks.onOsiSuperPlotSync?.(
          envelope.payload,
          envelope as OsiSignedEnvelopeV2<SigCurveSuperPlotSyncV2>,
        );
      } else if (envelope.payload.kind === 'sigcurve.dose_response_sync.v2') {
        this.callbacks.onOsiDoseResponseSync?.(
          envelope.payload,
          envelope as OsiSignedEnvelopeV2<SigCurveDoseResponseSyncV2>,
        );
      }
    } catch (err) {
      const reason =
        err instanceof OsiLiveError
          ? `${err.code}: ${err.message}`
          : err instanceof Error
            ? err.message
            : String(err);
      this.log('in', 'osi_live_v2_rejected', `Rejected osi-live-v2 envelope (${reason})`);
    }
  }

  async sendOsiLiveEnvelope<TPayload extends SigCurveOsiLivePayloadV2>(
    payload: TPayload,
    options?: { targetApp?: OsiLiveAppId; secret?: string | Uint8Array; seq?: number },
  ): Promise<OsiSignedEnvelopeV2<TPayload> | null> {
    const secret = options?.secret ?? this.resolveOsiLiveSecret();
    if (!secret) {
      this.log('out', 'osi_live_v2_error', 'Cannot send osi-live-v2 envelope without HMAC secret');
      return null;
    }
    const targetApp = options?.targetApp ?? 'pixelogy';
    const envelope = await signOsiEnvelope(
      {
        sourceApp: 'sigcurve',
        targetApp,
        payload,
        seq: options?.seq,
      },
      secret,
    );
    const ok = this.send({
      type: 'osi_live_v2',
      envelope,
    });
    if (ok) {
      this.log('out', 'osi_live_v2', `Sent ${envelope.messageType} to ${targetApp}`);
    }
    return ok ? envelope : null;
  }

  send(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  broadcastWorkspace(workspace: SigCurveWorkspace): boolean {
    const ok = this.send({
      type: 'workspace_sync',
      source: 'sigcurve-web-studio',
      timestamp: new Date().toISOString(),
      workspace,
    });
    if (ok) {
      this.log('out', 'workspace_sync', `Synced "${workspace.name}" to :47841`);
    }
    return ok;
  }

  private detachAndClose(ws: WebSocket): void {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      // Ignore errors when closing already-closed sockets
    }
  }

  reconnectNow(): void {
    if (this.disposed) return;
    this.backoffMs = 1500;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const prev = this.ws;
      this.ws = null;
      this.detachAndClose(prev);
    }
    this.connect();
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const prev = this.ws;
      this.ws = null;
      this.detachAndClose(prev);
    }
  }
}
