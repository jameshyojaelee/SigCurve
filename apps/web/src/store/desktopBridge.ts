/**
 * Typed Tauri v2 Desktop IPC Bridge for SigCurve.
 *
 * Mirrors the exact command surface in `apps/desktop/src-tauri/src/lib.rs`:
 * - Strict Offline Privacy Mode (`get_strict_offline` / `set_strict_offline`)
 * - Strictly allowlisted `https://api.notion.com` native proxy (`notion_api_request`)
 * - 11-client AI agent installer (`detect_agent_configs` / `install_agent_configs`)
 * - Embedded localhost `:47841` WS bridge status & broadcast (`ws_bridge_status` / `ws_bridge_broadcast`)
 * - Pinned workspace vault (`vault_get_root`, `vault_list_files`, `vault_read_workspace`, `vault_write_workspace`)
 * - OS file association listener (`sigcurve:open-file`, `get_opened_files`, `read_opened_file`)
 */

export interface OpenedFileEntry {
  path: string;
  name: string;
}

export interface PlatformInfo {
  os: string;
  arch: string;
  version: string;
  displayServer: string;
}

export interface WsBridgeStatusInfo {
  running: boolean;
  host: string;
  port: number;
  url: string;
  connectedClients: number;
  allowedOrigins: string[];
}

export type AgentTargetId =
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

export interface AgentTargetStatus {
  target: AgentTargetId;
  format: 'json' | 'toml' | 'markdown';
  configPath: string;
  exists: boolean;
  configured: boolean;
}

export interface AgentInstallReport {
  target: AgentTargetId;
  format: 'json' | 'toml' | 'markdown';
  configPath: string;
  backupPath?: string | null;
  created: boolean;
  dryRun: boolean;
}

export interface VaultFileEntry {
  relativePath: string;
  name: string;
  extension: string;
  sizeBytes: number;
  modifiedUnixMs: number;
}

export interface NotionProxyRequest {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBase64?: string;
}

export interface NotionProxyResponse {
  status: number;
  ok: boolean;
  text: string;
  headers: Record<string, string>;
  bytesBase64?: string;
}

export interface DesktopReleaseInfo {
  tagName: string;
  version: string;
  htmlUrl: string;
  downloadUrl: string;
  publishedAt: string | null;
  notes: string;
}

interface TauriGlobal {
  core: {
    invoke: <T = unknown>(command: string, args?: Record<string, unknown>) => Promise<T>;
  };
  event?: {
    listen: <T = unknown>(
      event: string,
      handler: (ev: { payload: T }) => void,
    ) => Promise<() => void>;
  };
}

declare global {
  interface Window {
    __TAURI__?: TauriGlobal;
  }
}

export function isDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI__?.core?.invoke);
}

export async function invokeDesktop<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (!isDesktopRuntime()) {
    throw new Error(`Desktop IPC command "${command}" is unavailable in Web mode`);
  }
  return window.__TAURI__!.core.invoke<T>(command, args);
}

export async function getPlatformInfo(): Promise<PlatformInfo | null> {
  if (!isDesktopRuntime()) return null;
  return invokeDesktop<PlatformInfo>('get_platform_info');
}

export async function getStrictOffline(): Promise<boolean> {
  if (!isDesktopRuntime()) return false;
  return invokeDesktop<boolean>('get_strict_offline');
}

export async function setStrictOffline(enabled: boolean): Promise<boolean> {
  if (!isDesktopRuntime()) return enabled;
  return invokeDesktop<boolean>('set_strict_offline', { enabled });
}

export async function checkLatestReleaseDesktop(): Promise<DesktopReleaseInfo> {
  return invokeDesktop<DesktopReleaseInfo>('check_latest_release');
}

export async function openReleaseUrlDesktop(url: string): Promise<boolean> {
  if (!isDesktopRuntime()) return false;
  await invokeDesktop<void>('open_release_url', { url });
  return true;
}

export async function detectAgentConfigs(): Promise<AgentTargetStatus[]> {
  if (!isDesktopRuntime()) return [];
  return invokeDesktop<AgentTargetStatus[]>('detect_agent_configs');
}

export async function installAgentConfigs(
  targets: AgentTargetId[],
  dryRun = false,
): Promise<AgentInstallReport[]> {
  return invokeDesktop<AgentInstallReport[]>('install_agent_configs', {
    targets,
    configDir: null,
    dryRun,
  });
}

export async function getWsBridgeStatus(): Promise<WsBridgeStatusInfo | null> {
  if (!isDesktopRuntime()) return null;
  return invokeDesktop<WsBridgeStatusInfo>('ws_bridge_status');
}

export async function broadcastWsBridge(payload: string): Promise<void> {
  if (!isDesktopRuntime()) return;
  await invokeDesktop<void>('ws_bridge_broadcast', { payload });
}

export async function listVaultFiles(): Promise<VaultFileEntry[]> {
  if (!isDesktopRuntime()) return [];
  return invokeDesktop<VaultFileEntry[]>('vault_list_files');
}

export async function readOpenedDesktopFile(entry: OpenedFileEntry): Promise<{
  name: string;
  bytes: Uint8Array;
}> {
  const raw = await invokeDesktop<number[] | ArrayBuffer>('read_opened_file', {
    path: entry.path,
  });
  return { name: entry.name, bytes: new Uint8Array(raw) };
}

export function watchDesktopOpenedFiles(
  onLoad: (entries: OpenedFileEntry[]) => void,
  onWarn: (message: string) => void,
): () => void {
  if (!isDesktopRuntime()) return () => {};
  const native = window.__TAURI__!;
  let disposed = false;
  let unlisten: (() => void) | undefined;
  let timer = 0;
  const pending = new Map<string, OpenedFileEntry>();

  const queue = (entries: OpenedFileEntry[]) => {
    for (const entry of entries) pending.set(entry.path, entry);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!disposed && pending.size > 0) {
        onLoad([...pending.values()]);
      }
      pending.clear();
    }, 100);
  };

  void (async () => {
    if (native.event) {
      unlisten = await native.event.listen<OpenedFileEntry>('sigcurve:open-file', ({ payload }) => {
        queue([payload]);
      });
    }
    if (disposed) {
      unlisten?.();
      return;
    }
    const existing = await invokeDesktop<OpenedFileEntry[]>('get_opened_files');
    if (existing && existing.length > 0) {
      queue(existing);
    }
  })().catch((err) => onWarn(String(err)));

  return () => {
    disposed = true;
    unlisten?.();
    window.clearTimeout(timer);
  };
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Open the native OS "Save As..." dialog via Tauri Desktop IPC (`save_file_with_dialog`),
 * remembering the user's last export directory. Returns the saved file path or `null` if cancelled.
 */
export async function saveFileWithDesktopDialog(
  filename: string,
  bytes: Uint8Array,
  mimeType: string,
): Promise<string | null> {
  if (!isDesktopRuntime()) return null;
  return invokeDesktop<string | null>('save_file_with_dialog', {
    suggestedFilename: filename,
    mimeType,
    base64Content: uint8ToBase64(bytes),
  });
}

/**
 * Creates a standards-compatible `fetch` adapter that routes `https://api.notion.com`
 * requests through the Tauri native Rust `notion_api_request` proxy (honoring Strict
 * Offline Mode, HTTPS-only host allowlist, and multipart FormData PNG uploads).
 */
export function createDesktopNotionFetch(): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};

    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((v, k) => {
        headers[k] = v;
      });
    }

    let body: string | undefined;
    let bodyBase64: string | undefined;

    if (init?.body !== undefined && init?.body !== null) {
      if (typeof init.body === 'string') {
        body = init.body;
      } else if (init.body instanceof FormData) {
        // Serialize FormData via native Response to capture exact multipart boundary + binary PNG bytes
        const tempReq = new Response(init.body);
        const ct = tempReq.headers.get('content-type');
        if (ct) headers['Content-Type'] = ct;
        const buf = new Uint8Array(await tempReq.arrayBuffer());
        bodyBase64 = uint8ToBase64(buf);
      } else if (init.body instanceof Uint8Array) {
        bodyBase64 = uint8ToBase64(init.body);
      } else if (init.body instanceof ArrayBuffer) {
        bodyBase64 = uint8ToBase64(new Uint8Array(init.body));
      } else if (init.body instanceof Blob) {
        if (init.body.type && !headers['Content-Type']) {
          headers['Content-Type'] = init.body.type;
        }
        bodyBase64 = uint8ToBase64(new Uint8Array(await init.body.arrayBuffer()));
      } else {
        body = String(init.body);
      }
    }

    const res = await invokeDesktop<NotionProxyResponse>('notion_api_request', {
      req: {
        url,
        method,
        headers,
        body,
        bodyBase64,
      } satisfies NotionProxyRequest,
    });

    return new Response(res.text, {
      status: res.status,
      headers: res.headers,
    });
  }) as typeof fetch;
}

export type LocalAiCliId = 'claude' | 'codex' | 'gemini';

export interface LocalAiCliInfo {
  id: LocalAiCliId;
  label: string;
  available: boolean;
  path?: string | null;
}

export interface LocalCliPromptResult {
  ok: boolean;
  cliId: LocalAiCliId;
  stdout: string;
  stderr: string;
  exitCode?: number | null;
}

export async function detectLocalAiClis(): Promise<LocalAiCliInfo[]> {
  if (!isDesktopRuntime()) return [];
  return invokeDesktop<LocalAiCliInfo[]>('detect_local_ai_clis');
}

export interface LocalCliPromptOptions {
  model?: string;
  effort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

export async function runLocalCliPrompt(
  cliId: LocalAiCliId,
  prompt: string,
  options?: LocalCliPromptOptions,
): Promise<LocalCliPromptResult> {
  if (!isDesktopRuntime()) {
    throw new Error('Local AI CLI runner is only available in SigCurve Desktop.');
  }
  const payload: Record<string, unknown> = {
    cliId,
    prompt,
  };
  if (options?.model?.trim()) {
    payload.model = options.model.trim();
  }
  if (options?.effort) {
    payload.effort = options.effort;
  }
  return invokeDesktop<LocalCliPromptResult>('run_local_cli_prompt', payload);
}
