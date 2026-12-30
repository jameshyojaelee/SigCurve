/**
 * Typed Tauri v2 Desktop & OpenScienceInfra-iOS Bridge for SigCurve.
 *
 * - Standalone Desktop (`apps/desktop/src-tauri/src/lib.rs`): calls unprefixed commands (`invoke(cmd, args)`).
 * - Unified OpenScienceInfra-iOS Host (`window.__OSI_HOST__`):
 *   - Automatically prefixes SigCurve studio commands with `plugin:sigcurve|`
 *   - Routes native file picking, Share Sheet export, cross-studio handoffs, and haptics
 *     through `plugin:osi-platform|*`
 *   - Disables desktop-only local CLI spawners, MCP Agent Hub installers, localhost WS bridge,
 *     and desktop release update checks.
 */

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type OsiHostPlatform = 'macos' | 'windows' | 'linux' | 'ios' | 'ipados';

export interface OsiHostContext {
  readonly schemaVersion: 1;
  readonly hostVersion: string;
  readonly platform: OsiHostPlatform;
  readonly studioSlug: string;
  readonly vaultRoot: string;
  readonly safeAreaInsets: SafeAreaInsets;
  readonly applePencilConnected: boolean;
  readonly pendingOpenFile?: string | null;
  readonly pendingHandoffId?: string | null;
  readonly returnToHub: () => void;
  readonly openStudio: (
    slug: string,
    options?: { handoffId?: string; filePath?: string },
  ) => Promise<void>;
}

export interface OsiPickedFile {
  path: string;
  name: string;
  extension: string;
  sizeBytes: number;
}

export interface OsiHandoffStyleContract {
  paletteId: string;
  fontFloorPt: number;
  journalPreset?: string;
}

export interface OsiHandoffCalibration {
  status: 'measured' | 'bound' | 'refused';
  umPerPx: number | null;
  renderedWidthPx?: number;
  renderedHeightPx?: number;
  umPerExportedPx?: number;
}

export interface OsiHandoffAttachedFile {
  path: string;
  name: string;
  mimeType: string;
  sha256: string;
  sizeBytes: number;
}

export interface OsiHandoffPayload {
  schemaVersion?: string;
  handoffId: string;
  fromStudio: string;
  toStudio: string;
  fromApp?: string;
  toApp?: string;
  payloadContract?: string;
  artifactId?: string;
  mimeType: string;
  label: string;
  fileName: string;
  filePath: string;
  createdAtIso: string;
  rawSha256?: string;
  cleanSha256?: string;
  styleContract?: OsiHandoffStyleContract;
  calibration?: OsiHandoffCalibration;
  provenance?: {
    sourceSha256: string;
    rawInputSha256s: string[];
    reproScriptSha256?: string;
    runId?: string;
    designRef?: string;
  };
  metadata?: Record<string, unknown>;
}

export interface OsiOpenFileEvent {
  path: string;
  extension?: string;
  targetStudio?: string | null;
}

export interface OsiHandoffReceivedEvent {
  handoffId: string;
  fromStudio: string;
  toStudio: string;
  mimeType: string;
  filePath?: string;
  label?: string;
}

export type OsiHapticStyle = 'light' | 'medium' | 'heavy' | 'selection' | 'success' | 'warning';

export const SIGCURVE_PLUGIN_SLUG = 'sigcurve';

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
    __OSI_HOST__?: OsiHostContext;
    __TAURI__?: TauriGlobal;
    __TAURI_INTERNALS__?: {
      invoke?: <T = unknown>(command: string, args?: Record<string, unknown>) => Promise<T>;
    };
  }
}

export function getOsiHost(): OsiHostContext | null {
  if (typeof window === 'undefined') return null;
  return window.__OSI_HOST__ ?? null;
}

export function isOsiHost(): boolean {
  return getOsiHost() !== null;
}

export function isOsiDesktopHost(): boolean {
  const host = getOsiHost();
  return (
    host !== null &&
    (host.platform === 'macos' || host.platform === 'windows' || host.platform === 'linux')
  );
}

export function isOsiMobileHost(): boolean {
  const host = getOsiHost();
  return host !== null && (host.platform === 'ios' || host.platform === 'ipados');
}

/**
 * Mark document root with `osi-mobile-host` class when running inside OpenScienceInfra-iOS,
 * and annotate `data-osi-studio` on both Desktop and Mobile unified OSI hosts.
 */
export function initOsiMobileDocument(): OsiHostContext | null {
  const host = getOsiHost();
  if (host && typeof document !== 'undefined') {
    if (host.platform === 'ios' || host.platform === 'ipados') {
      document.documentElement.classList.add('osi-mobile-host');
      document.body?.classList.add('osi-mobile-host');
    }
    document.documentElement.dataset.osiStudio = SIGCURVE_PLUGIN_SLUG;
  }
  return host;
}

function getRawTauriInvoke():
  | (<T = unknown>(command: string, args?: Record<string, unknown>) => Promise<T>)
  | null {
  if (typeof window === 'undefined') return null;
  return window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke ?? null;
}

export function isDesktopRuntime(): boolean {
  return getRawTauriInvoke() !== null;
}

export function isStandaloneDesktopRuntime(): boolean {
  return isDesktopRuntime() && !isOsiHost();
}

/**
 * Invokes a SigCurve Tauri command:
 * - Standalone Desktop: `invoke(command, args)` (unchanged)
 * - Unified OSI Host (`window.__OSI_HOST__` on Desktop or iOS/iPadOS): `invoke("plugin:sigcurve|<command>", args)`
 */
export async function invokeDesktop<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const rawInvoke = getRawTauriInvoke();
  if (!rawInvoke) {
    throw new Error(`Desktop IPC command "${command}" is unavailable in Web mode`);
  }
  const qualified =
    isOsiHost() && !command.startsWith('plugin:')
      ? `plugin:${SIGCURVE_PLUGIN_SLUG}|${command}`
      : command;
  return rawInvoke<T>(qualified, args);
}

/**
 * Invokes a shared OpenScienceInfra-iOS platform command (`plugin:osi-platform|<command>`).
 */
export async function invokeOsiPlatform<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const rawInvoke = getRawTauriInvoke();
  if (!rawInvoke) {
    throw new Error(`OSI platform IPC command "${command}" is unavailable outside native host`);
  }
  return rawInvoke<T>(`plugin:osi-platform|${command}`, args);
}

export async function listenOsiEvent<T = unknown>(
  eventName: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  if (typeof window === 'undefined') return () => {};
  const tauriListen = window.__TAURI__?.event?.listen;
  const domHandler = (ev: Event) => {
    handler((ev as CustomEvent<T>).detail);
  };
  window.addEventListener(eventName, domHandler);
  let unlistenTauri: (() => void) | undefined;
  if (tauriListen) {
    try {
      unlistenTauri = await tauriListen<T>(eventName, ({ payload }) => handler(payload));
    } catch {
      // Fallback to DOM CustomEvent listener
    }
  }
  return () => {
    window.removeEventListener(eventName, domHandler);
    unlistenTauri?.();
  };
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToUint8(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function pickOsiFiles(
  extensions: string[],
  multiple = true,
): Promise<OsiPickedFile[]> {
  if (!isOsiMobileHost()) return [];
  return invokeOsiPlatform<OsiPickedFile[]>('pick_files', { extensions, multiple });
}

export async function readOsiVaultBytes(path: string): Promise<Uint8Array> {
  const res = await invokeOsiPlatform<{ bytesBase64: string; sizeBytes: number }>(
    'vault_read_bytes',
    { path },
  );
  return base64ToUint8(res.bytesBase64);
}

export async function saveOrShareFileOsi(
  suggestedName: string,
  bytes: Uint8Array,
  mimeType = 'application/octet-stream',
): Promise<{ path: string; shared: boolean }> {
  return invokeOsiPlatform<{ path: string; shared: boolean }>('save_or_share_file', {
    suggestedName,
    bytesBase64: uint8ToBase64(bytes),
    mimeType,
    anchorRect: null,
  });
}

export interface CreateOsiHandoffInput {
  fromStudio: string;
  toStudio: string;
  mimeType: string;
  label: string;
  fileName: string;
  bytes: Uint8Array;
  payloadContract?: string;
  cleanSha256?: string;
  sourceSha256?: string;
  sourceUri?: string;
  sourceRev?: string;
  appVersion?: string;
  recipeSha256?: string;
  rawInputSha256s?: string[];
  runId?: string;
  designRef?: string;
  calibration?: OsiHandoffCalibration;
  styleContract?: OsiHandoffStyleContract;
  attachedFiles?: OsiHandoffAttachedFile[];
  metadata?: Record<string, unknown>;
}

export async function createOsiHandoff(
  input: CreateOsiHandoffInput,
): Promise<OsiHandoffPayload> {
  return invokeOsiPlatform<OsiHandoffPayload>('create_handoff', {
    input: {
      fromStudio: input.fromStudio,
      toStudio: input.toStudio,
      mimeType: input.mimeType,
      label: input.label,
      fileName: input.fileName,
      bytesBase64: uint8ToBase64(input.bytes),
      ...(input.payloadContract !== undefined ? { payloadContract: input.payloadContract } : {}),
      ...(input.cleanSha256 !== undefined ? { cleanSha256: input.cleanSha256 } : {}),
      ...(input.sourceSha256 !== undefined ? { sourceSha256: input.sourceSha256 } : {}),
      ...(input.sourceUri !== undefined ? { sourceUri: input.sourceUri } : {}),
      ...(input.sourceRev !== undefined ? { sourceRev: input.sourceRev } : {}),
      ...(input.appVersion !== undefined ? { appVersion: input.appVersion } : {}),
      ...(input.recipeSha256 !== undefined ? { recipeSha256: input.recipeSha256 } : {}),
      ...(input.rawInputSha256s !== undefined ? { rawInputSha256s: input.rawInputSha256s } : {}),
      ...(input.runId !== undefined ? { runId: input.runId } : {}),
      ...(input.designRef !== undefined ? { designRef: input.designRef } : {}),
      ...(input.calibration !== undefined ? { calibration: input.calibration } : {}),
      ...(input.styleContract !== undefined ? { styleContract: input.styleContract } : {}),
      ...(input.attachedFiles !== undefined ? { attachedFiles: input.attachedFiles } : {}),
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    },
  });
}

export async function consumeOsiHandoff(
  handoffId: string,
): Promise<{ payload: OsiHandoffPayload; bytes: Uint8Array }> {
  const res = await invokeOsiPlatform<{ payload: OsiHandoffPayload; bytesBase64: string }>(
    'consume_handoff',
    { handoffId },
  );
  return {
    payload: res.payload,
    bytes: base64ToUint8(res.bytesBase64),
  };
}

export async function listOsiHandoffs(toStudio?: string): Promise<OsiHandoffPayload[]> {
  if (!isOsiMobileHost()) return [];
  return invokeOsiPlatform<OsiHandoffPayload[]>('list_handoffs', {
    toStudio: toStudio ?? null,
  });
}

export async function triggerOsiHaptic(style: OsiHapticStyle = 'light'): Promise<void> {
  if (!isOsiMobileHost()) return;
  try {
    await invokeOsiPlatform<void>('trigger_haptic', { style });
  } catch {
    // Non-fatal on simulators or web previews
  }
}

export async function setOsiPlatformStrictOffline(enabled: boolean): Promise<void> {
  if (!isOsiMobileHost()) return;
  try {
    await invokeOsiPlatform<boolean>('set_strict_offline', { enabled });
  } catch {
    // Non-fatal if host plugin has not mounted osi-platform yet
  }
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
  if (isOsiMobileHost()) {
    throw new Error('Desktop release update checks are disabled inside OpenScienceInfra-iOS.');
  }
  return invokeDesktop<DesktopReleaseInfo>('check_latest_release');
}

export async function openReleaseUrlDesktop(url: string): Promise<boolean> {
  if (!isStandaloneDesktopRuntime()) return false;
  await invokeDesktop<void>('open_release_url', { url });
  return true;
}

export async function installSignedUpdateDesktop(): Promise<
  'installed' | 'fallback' | 'up-to-date'
> {
  if (!isStandaloneDesktopRuntime()) return 'fallback';
  try {
    await invokeDesktop<void>('install_signed_update');
    return 'installed';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('NO_SIGNED_MANIFEST:')) return 'fallback';
    if (msg.startsWith('UP_TO_DATE:')) return 'up-to-date';
    throw err instanceof Error ? err : new Error(msg);
  }
}

export async function detectAgentConfigs(): Promise<AgentTargetStatus[]> {
  if (!isStandaloneDesktopRuntime()) return [];
  return invokeDesktop<AgentTargetStatus[]>('detect_agent_configs');
}

export async function installAgentConfigs(
  targets: AgentTargetId[],
  dryRun = false,
): Promise<AgentInstallReport[]> {
  if (!isStandaloneDesktopRuntime()) return [];
  return invokeDesktop<AgentInstallReport[]>('install_agent_configs', {
    targets,
    configDir: null,
    dryRun,
  });
}

export async function getWsBridgeStatus(): Promise<WsBridgeStatusInfo | null> {
  if (!isStandaloneDesktopRuntime()) return null;
  return invokeDesktop<WsBridgeStatusInfo>('ws_bridge_status');
}

export async function getWsBridgeAuthToken(): Promise<string | null> {
  if (!isStandaloneDesktopRuntime()) return null;
  try {
    return await invokeDesktop<string | null>('get_ws_bridge_auth_token');
  } catch {
    return null;
  }
}

export interface DesktopVaultHandoffResult {
  handoffId: string;
  envelopePath: string;
  payloadPath: string;
  rawSha256: string;
}

export async function writeOsiHandoffToDesktopVault(input: {
  toApp: string;
  payloadContract: string;
  mimeType: string;
  label: string;
  fileName: string;
  bytes: Uint8Array;
  widthMm?: number;
  heightMm?: number;
  paletteId?: string;
  rawInputSha256s?: string[];
}): Promise<DesktopVaultHandoffResult> {
  return invokeDesktop<DesktopVaultHandoffResult>('write_osi_handoff_to_vault', {
    input: {
      toApp: input.toApp,
      payloadContract: input.payloadContract,
      mimeType: input.mimeType,
      label: input.label,
      fileName: input.fileName,
      bytesBase64: uint8ToBase64(input.bytes),
      widthMm: input.widthMm ?? null,
      heightMm: input.heightMm ?? null,
      paletteId: input.paletteId ?? 'okabe-ito',
      rawInputSha256s: input.rawInputSha256s ?? [],
    },
  });
}

export async function broadcastWsBridge(payload: string): Promise<void> {
  if (!isStandaloneDesktopRuntime()) return;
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

/**
 * Open the native OS "Save As..." dialog via Tauri Desktop IPC (`save_file_with_dialog`),
 * remembering the user's last export directory. Returns the saved file path or `null` if cancelled.
 * Under OpenScienceInfra-iOS, delegates to `plugin:osi-platform|save_or_share_file`.
 */
export async function saveFileWithDesktopDialog(
  filename: string,
  bytes: Uint8Array,
  mimeType: string,
): Promise<string | null> {
  if (isOsiMobileHost()) {
    const res = await saveOrShareFileOsi(filename, bytes, mimeType);
    return res.path || filename;
  }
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
  if (!isStandaloneDesktopRuntime()) return [];
  return invokeDesktop<LocalAiCliInfo[]>('detect_local_ai_clis');
}

export interface LocalCliPromptOptions {
  model?: string;
  effort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  requestId?: string;
}

export interface LocalCliStreamEvent {
  requestId: string;
  kind: 'status' | 'tool_start' | 'delta' | 'done' | 'error';
  phase?: string | null;
  tool?: string | null;
  text?: string | null;
}

export async function listenLocalCliStream(
  handler: (event: LocalCliStreamEvent) => void,
): Promise<() => void> {
  if (!isStandaloneDesktopRuntime()) return () => {};
  return listenOsiEvent<LocalCliStreamEvent>('sigcurve://local-cli-stream', handler);
}

export async function runLocalCliPrompt(
  cliId: LocalAiCliId,
  prompt: string,
  options?: LocalCliPromptOptions,
): Promise<LocalCliPromptResult> {
  if (!isStandaloneDesktopRuntime()) {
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
  if (options?.requestId?.trim()) {
    payload.requestId = options.requestId.trim();
  }
  return invokeDesktop<LocalCliPromptResult>('run_local_cli_prompt', payload);
}
