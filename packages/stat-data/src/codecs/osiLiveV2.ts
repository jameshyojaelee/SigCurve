/**
 * Open Science Infra Live Bidirectional IPC Protocol (`osi-live-v2`) for SigCurve.
 *
 * Wire-compatible with Pixelogy's canonical `osi-live-v2` contract:
 * - Strict loopback-only URL validation (`127.0.0.1`, `localhost`, `::1`)
 * - RFC 8785 (JCS) canonical JSON + HMAC-SHA256 signing & constant-time verification
 * - Replay-protection nonce cache recorded only after cryptographic verification
 * - Port mapping: FlowCyto :47831, SigCurve :47841, Pixelogy :47851, pStash :47861,
 *   FigSmith :47871, OpenScienceInfra-iOS :47881
 * - Inbound `SigCurveSuperPlotSyncV2` -> replicate-grouped `NestedTable` + SuperPlot +
 *   Nested REML workspace (strictly blocking pseudoreplication when < 2 bio-replicates)
 * - Inbound `SigCurveDoseResponseSyncV2` -> Cell Painting `XYTable` + 4PL Hill `EC50`
 *   fit (`@sigcurve/stat-core`) + cytotoxicity viability `IC50` check + signed `osi-live-v2`
 *   round-trip reply envelope back to Pixelogy.
 *
 * Pure TypeScript (zero DOM — runs identically in Browser, Tauri WebView, Node.js,
 * CLI, MCP server, and Web Workers).
 */

import { z } from 'zod';
import {
  computeProfileLikelihoodCIs,
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  fitNonlinear,
  type AnalysisNode,
  type CellValue,
  type NestedBioReplicate,
  type NestedGroupColumn,
  type NestedTable,
  type NonlinearFitResult,
  type PlotSpec,
  type SigCurveWorkspace,
  type WorkspaceNote,
  type XYTable,
} from '@sigcurve/stat-core';

// ===========================================================================
// 1. Protocol Constants, Peer Allowlist, Ports & Typed Errors
// ===========================================================================

export const OSI_LIVE_V2_PROTOCOL = 'osi-live-v2' as const;

export const OSI_LIVE_V2_APPS = [
  'pixelogy',
  'flowcyto',
  'pstash',
  'figsmith',
  'sigcurve',
  'openscienceinfra-ios',
] as const;

export const OsiLiveAppIdSchema = z.enum(OSI_LIVE_V2_APPS);
export type OsiLiveAppId = z.infer<typeof OsiLiveAppIdSchema>;

export const OSI_LIVE_V2_PORTS: Readonly<Record<OsiLiveAppId, number>> = {
  flowcyto: 47831,
  sigcurve: 47841,
  pixelogy: 47851,
  pstash: 47861,
  figsmith: 47871,
  'openscienceinfra-ios': 47881,
};

export const MIN_OSI_HMAC_SECRET_BYTES = 16;
export const DEFAULT_OSI_MAX_AGE_MS = 5 * 60 * 1000;
export const DEFAULT_OSI_MAX_FUTURE_SKEW_MS = 30 * 1000;
export const DEFAULT_OSI_REPLAY_CACHE_MAX = 10_000;

export type OsiLiveErrorCode =
  | 'OSI_NON_LOOPBACK_HOST'
  | 'OSI_INVALID_ENVELOPE'
  | 'OSI_INVALID_SIGNATURE'
  | 'OSI_REPLAY_DETECTED'
  | 'OSI_EXPIRED_ENVELOPE'
  | 'OSI_FUTURE_TIMESTAMP'
  | 'OSI_WEAK_SECRET'
  | 'OSI_APP_MISMATCH'
  | 'OSI_IMAGE_MISMATCH'
  | 'OSI_RECEIPT_MISMATCH'
  | 'OSI_PSEUDOREPLICATION_BLOCKED'
  | 'OSI_PAIRING_EXPIRED'
  | 'OSI_PAIRING_MISMATCH'
  | 'OSI_THUMBNAIL_DIGEST_MISMATCH';

export class OsiLiveError extends Error {
  readonly code: OsiLiveErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: OsiLiveErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'OsiLiveError';
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{16,128}$/;
const textEncoder = new TextEncoder();

// ===========================================================================
// 2. Pure-TS NIST FIPS 180-4 SHA-256 & RFC 8785 (JCS) Canonical JSON
// ===========================================================================

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_H_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

function rotr32(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Bytes(input: string | Uint8Array): Uint8Array {
  const data = typeof input === 'string' ? textEncoder.encode(input) : input;
  const bitLenHi = Math.floor((data.length * 8) / 0x100000000);
  const bitLenLo = (data.length * 8) >>> 0;

  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[data.length] = 0x80;

  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  const H = new Uint32Array(SHA256_H_INIT);
  const W = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      W[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = W[i - 15]!;
      const w2 = W[i - 2]!;
      const s0 = rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10);
      W[i] = (W[i - 16]! + s0 + W[i - 7]! + s1) >>> 0;
    }

    let a = H[0]!;
    let b = H[1]!;
    let c = H[2]!;
    let d = H[3]!;
    let e = H[4]!;
    let f = H[5]!;
    let g = H[6]!;
    let h = H[7]!;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + W[i]!) >>> 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0]! + a) >>> 0;
    H[1] = (H[1]! + b) >>> 0;
    H[2] = (H[2]! + c) >>> 0;
    H[3] = (H[3]! + d) >>> 0;
    H[4] = (H[4]! + e) >>> 0;
    H[5] = (H[5]! + f) >>> 0;
    H[6] = (H[6]! + g) >>> 0;
    H[7] = (H[7]! + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) {
    outView.setUint32(i * 4, H[i]!, false);
  }
  return out;
}

export function sha256Hex(input: string | Uint8Array): string {
  return bytesToHex(sha256Bytes(input));
}

function hasLoneUtf16Surrogate(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/**
 * Deterministic RFC 8785 (JCS) canonical JSON stringification with UTF-16 code-unit
 * sorted object keys, `-0 -> 0`, and strict rejection of non-finite numbers and lone surrogates.
 * Matches Pixelogy's `canonicalJson` byte-for-byte.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('RFC 8785 canonicalJson forbids NaN and Infinity.');
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'string') {
    if (hasLoneUtf16Surrogate(value)) {
      throw new Error('RFC 8785 canonicalJson forbids unpaired UTF-16 surrogates.');
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = new Array<string>(value.length);
    for (let i = 0; i < value.length; i += 1) {
      if (value[i] === undefined) {
        throw new Error(`RFC 8785 canonicalJson forbids undefined array element at index ${i}.`);
      }
      items[i] = canonicalJson(value[i]);
    }
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const parts: string[] = [];
    for (const key of keys) {
      if (hasLoneUtf16Surrogate(key)) {
        throw new Error('RFC 8785 canonicalJson forbids unpaired UTF-16 surrogates in object keys.');
      }
      const v = obj[key];
      if (v === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJson(v)}`);
    }
    return `{${parts.join(',')}}`;
  }
  throw new Error(`RFC 8785 canonicalJson cannot serialize value of type "${typeof value}".`);
}

// ===========================================================================
// 3. Strict Loopback-Only URL Validator (`127.0.0.1` / `localhost` / `::1`)
// ===========================================================================

export type LoopbackProtocol = 'ws:' | 'wss:' | 'http:' | 'https:';

export interface LoopbackUrlValidationOptions {
  allowedProtocols?: ReadonlyArray<LoopbackProtocol>;
  requirePort?: boolean;
}

export interface ValidatedLoopbackOsiUrl {
  url: URL;
  protocol: LoopbackProtocol;
  host: '127.0.0.1' | '::1' | 'localhost';
  port: number | null;
}

const DEFAULT_LOOPBACK_PROTOCOLS: ReadonlyArray<LoopbackProtocol> = [
  'ws:',
  'wss:',
  'http:',
  'https:',
];

const STRICT_RAW_LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])$/i;

/**
 * Strictly validates that a URL targets ONLY a local loopback endpoint
 * (`127.0.0.1`, `::1`, or `localhost`), rejecting all external hosts, LAN IPs,
 * IPv4-mapped IPv6 bypasses, octal/decimal/shortened IPv4 encodings, trailing dots,
 * embedded credentials (`user@host`), port `:0`, and non-HTTP/WS schemes.
 */
export function parseLoopbackOsiUrl(
  rawUrl: string,
  options?: LoopbackUrlValidationOptions,
): ValidatedLoopbackOsiUrl | null {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048) {
    return null;
  }
  if (/[\s\x00-\x1f\x7f]/.test(rawUrl)) {
    return null;
  }

  const allowedProtocols = options?.allowedProtocols ?? DEFAULT_LOOPBACK_PROTOCOLS;

  const schemeMatch = rawUrl.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:)\/\//);
  if (!schemeMatch) {
    return null;
  }
  const rawScheme = schemeMatch[1]!.toLowerCase() as LoopbackProtocol;
  if (!allowedProtocols.includes(rawScheme)) {
    return null;
  }

  const afterScheme = rawUrl.slice(schemeMatch[0].length);
  const authority = afterScheme.split(/[/?#]/)[0] ?? '';
  if (authority.length === 0 || authority.includes('@') || authority.includes('\\')) {
    return null;
  }

  let rawHostPart = authority;
  let rawPortPart: string | null = null;
  if (authority.startsWith('[')) {
    const closeBracket = authority.indexOf(']');
    if (closeBracket < 0) return null;
    rawHostPart = authority.slice(0, closeBracket + 1);
    const rest = authority.slice(closeBracket + 1);
    if (rest.length > 0) {
      if (!rest.startsWith(':')) return null;
      rawPortPart = rest.slice(1);
    }
  } else {
    const firstColon = authority.indexOf(':');
    if (firstColon >= 0) {
      if (authority.indexOf(':', firstColon + 1) >= 0) return null;
      rawHostPart = authority.slice(0, firstColon);
      rawPortPart = authority.slice(firstColon + 1);
    }
  }

  if (!STRICT_RAW_LOOPBACK_HOST_RE.test(rawHostPart)) {
    return null;
  }

  let validatedPort: number | null = null;
  if (rawPortPart !== null) {
    if (!/^\d{1,5}$/.test(rawPortPart)) {
      return null;
    }
    const portNum = Number(rawPortPart);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return null;
    }
    validatedPort = portNum;
  } else if (options?.requirePort) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (!allowedProtocols.includes(parsed.protocol as LoopbackProtocol)) {
    return null;
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return null;
  }

  const parsedHost = parsed.hostname.toLowerCase();
  let normalizedHost: '127.0.0.1' | '::1' | 'localhost';
  if (parsedHost === '127.0.0.1') {
    normalizedHost = '127.0.0.1';
  } else if (parsedHost === 'localhost') {
    normalizedHost = 'localhost';
  } else if (parsedHost === '::1' || parsedHost === '[::1]') {
    normalizedHost = '::1';
  } else {
    return null;
  }

  return {
    url: parsed,
    protocol: parsed.protocol as LoopbackProtocol,
    host: normalizedHost,
    port: validatedPort,
  };
}

export function isLoopbackOsiUrl(
  rawUrl: string,
  options?: LoopbackUrlValidationOptions,
): boolean {
  return parseLoopbackOsiUrl(rawUrl, options) !== null;
}

export function assertLoopbackOsiUrl(
  rawUrl: string,
  options?: LoopbackUrlValidationOptions,
): ValidatedLoopbackOsiUrl {
  const validated = parseLoopbackOsiUrl(rawUrl, options);
  if (!validated) {
    throw new OsiLiveError(
      'OSI_NON_LOOPBACK_HOST',
      `Rejected non-loopback or malformed OSI endpoint URL "${rawUrl}". Only strict loopback hosts (127.0.0.1, ::1, localhost) are permitted.`,
      { url: rawUrl },
    );
  }
  return validated;
}

export const LoopbackOsiUrlSchema = z.string().refine((value) => isLoopbackOsiUrl(value), {
  message:
    'Endpoint must be a strict loopback URL (127.0.0.1, ::1, or localhost); non-loopback hosts are forbidden.',
});

// ===========================================================================
// 4. Cryptographic Helpers (Web Crypto / Pure-TS RFC 2104 HMAC-SHA256)
// ===========================================================================

function toSecretBytes(secret: string | Uint8Array): Uint8Array {
  const bytes = typeof secret === 'string' ? textEncoder.encode(secret) : secret;
  if (bytes.byteLength < MIN_OSI_HMAC_SECRET_BYTES) {
    throw new OsiLiveError(
      'OSI_WEAK_SECRET',
      `OSI HMAC secret must be at least ${MIN_OSI_HMAC_SECRET_BYTES} bytes; received ${bytes.byteLength} bytes.`,
    );
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      alphabet[(n >>> 18) & 63]! +
      alphabet[(n >>> 12) & 63]! +
      alphabet[(n >>> 6) & 63]! +
      alphabet[n & 63]!;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i]!;
    out += alphabet[(n >>> 2) & 63]! + alphabet[(n << 4) & 63]!;
  } else if (rem === 2) {
    const n = (bytes[i]! << 8) | bytes[i + 1]!;
    out +=
      alphabet[(n >>> 10) & 63]! +
      alphabet[(n >>> 4) & 63]! +
      alphabet[(n << 2) & 63]!;
  }
  return out;
}

/**
 * Generates a cryptographically random URL-safe replay-protection nonce.
 */
export function generateOsiNonce(byteLength = 24): string {
  const len = Math.max(12, Math.min(64, Math.floor(byteLength)));
  const bytes = new Uint8Array(len);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
    return bytesToBase64Url(bytes);
  }
  const fallback = sha256Bytes(`osi-live-v2-nonce:${Date.now()}:${Math.random()}`);
  return bytesToBase64Url(fallback.subarray(0, len));
}

/**
 * Constant-time byte-buffer equality check (zero early exits on byte mismatch).
 */
export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

/**
 * Pure-TS RFC 2104 HMAC-SHA256 fallback (zero Node builtins, zero DOM).
 */
function hmacSha256SyncBytes(secretBytes: Uint8Array, messageBytes: Uint8Array): Uint8Array {
  const blockSize = 64;
  const keyBlock = new Uint8Array(blockSize);
  if (secretBytes.byteLength > blockSize) {
    keyBlock.set(sha256Bytes(secretBytes));
  } else {
    keyBlock.set(secretBytes);
  }

  const inner = new Uint8Array(blockSize + messageBytes.byteLength);
  const outer = new Uint8Array(blockSize + 32);
  for (let i = 0; i < blockSize; i += 1) {
    inner[i] = keyBlock[i]! ^ 0x36;
    outer[i] = keyBlock[i]! ^ 0x5c;
  }
  inner.set(messageBytes, blockSize);
  outer.set(sha256Bytes(inner), blockSize);
  return sha256Bytes(outer);
}

async function computeHmacSha256Bytes(
  secretBytes: Uint8Array,
  messageBytes: Uint8Array,
): Promise<Uint8Array> {
  if (typeof globalThis.crypto?.subtle?.importKey === 'function') {
    const keyCopy = new Uint8Array(secretBytes.byteLength);
    keyCopy.set(secretBytes);
    const msgCopy = new Uint8Array(messageBytes.byteLength);
    msgCopy.set(messageBytes);
    const key = await globalThis.crypto.subtle.importKey(
      'raw',
      keyCopy,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sigBuf = await globalThis.crypto.subtle.sign('HMAC', key, msgCopy);
    return new Uint8Array(sigBuf);
  }
  return hmacSha256SyncBytes(secretBytes, messageBytes);
}

// ===========================================================================
// 5. Bidirectional Typed Schemas (`osi-live-v2` Pixelogy <-> SigCurve)
// ===========================================================================

export const SuperPlotObservationV2Schema = z.object({
  condition: z.string().min(1),
  biologicalReplicateId: z.string().min(1),
  technicalReplicateId: z.string().min(1).optional(),
  objectId: z.string().min(1).optional(),
  value: z.number().finite(),
});
export type SuperPlotObservationV2 = z.infer<typeof SuperPlotObservationV2Schema>;

export const SuperPlotReplicateSummaryV2Schema = z.object({
  condition: z.string().min(1),
  biologicalReplicateId: z.string().min(1),
  nObjects: z.number().int().positive(),
  mean: z.number().finite(),
  median: z.number().finite(),
  sd: z.number().finite().nonnegative(),
});
export type SuperPlotReplicateSummaryV2 = z.infer<typeof SuperPlotReplicateSummaryV2Schema>;

export const NestedLmeResultV2Schema = z.object({
  modelFormula: z.string().min(1),
  fixedEffectCondition: z.string().min(1),
  referenceCondition: z.string().min(1),
  randomEffectGroup: z.string().min(1),
  estimate: z.number().finite(),
  stdError: z.number().finite().positive(),
  df: z.number().finite().positive(),
  tStatistic: z.number().finite(),
  pValue: z.number().finite().min(0).max(1),
  adjustedPValue: z.number().finite().min(0).max(1).optional(),
  multipleTestingMethod: z.enum(['BH', 'Bonferroni', 'Holm', 'none']).default('BH'),
  nBiologicalReplicates: z.number().int().min(2),
  nTotalObjects: z.number().int().min(2),
  icc: z.number().finite().min(0).max(1).optional(),
});
export type NestedLmeResultV2 = z.infer<typeof NestedLmeResultV2Schema>;

export const SigCurveSuperPlotSyncV2Schema = z.object({
  kind: z.literal('sigcurve.superplot_sync.v2'),
  studyId: z.string().min(1),
  studyTitle: z.string().min(1),
  metricName: z.string().min(1),
  metricUnits: z.string().min(1).optional(),
  sourceSha256: z.string().regex(SHA256_HEX_RE),
  observations: z.array(SuperPlotObservationV2Schema).min(2),
  replicateSummaries: z.array(SuperPlotReplicateSummaryV2Schema).min(2),
  nestedLme: NestedLmeResultV2Schema,
});
export type SigCurveSuperPlotSyncV2 = z.infer<typeof SigCurveSuperPlotSyncV2Schema>;

export const DoseResponsePointV2Schema = z.object({
  concentration: z.number().finite().nonnegative(),
  biologicalReplicateId: z.string().min(1),
  wellId: z.string().min(1).optional(),
  phenotypicDistance: z.number().finite().nonnegative(),
  viabilityPct: z.number().finite().min(0).max(200),
  cellCount: z.number().int().nonnegative(),
  qcPass: z.boolean().default(true),
});
export type DoseResponsePointV2 = z.infer<typeof DoseResponsePointV2Schema>;

export const FourPlEc50FitV2Schema = z.object({
  ec50: z.number().finite().positive(),
  ec50Ci95: z.tuple([z.number().finite().positive(), z.number().finite().positive()]).optional(),
  hillSlope: z.number().finite(),
  bottom: z.number().finite(),
  top: z.number().finite(),
  rSquared: z.number().finite().min(0).max(1),
  converged: z.boolean(),
  cytotoxicityFlagged: z.boolean(),
  viabilityIc50: z.number().finite().positive().optional(),
});
export type FourPlEc50FitV2 = z.infer<typeof FourPlEc50FitV2Schema>;

export const SigCurveDoseResponseSyncV2Schema = z.object({
  kind: z.literal('sigcurve.dose_response_sync.v2'),
  studyId: z.string().min(1),
  compoundId: z.string().min(1),
  compoundName: z.string().min(1),
  concentrationUnit: z.enum(['pM', 'nM', 'uM', 'mM']),
  distanceMetric: z.enum(['mahalanobis', 'cosine', 'euclidean', 'grit']),
  controlLabel: z.string().min(1).default('DMSO'),
  sourceSha256: z.string().regex(SHA256_HEX_RE),
  points: z.array(DoseResponsePointV2Schema).min(4),
  fourPlFit: FourPlEc50FitV2Schema.optional(),
});
export type SigCurveDoseResponseSyncV2 = z.infer<typeof SigCurveDoseResponseSyncV2Schema>;

export const SigCurveOsiLivePayloadV2Schema = z.discriminatedUnion('kind', [
  SigCurveSuperPlotSyncV2Schema,
  SigCurveDoseResponseSyncV2Schema,
]);
export type SigCurveOsiLivePayloadV2 = z.infer<typeof SigCurveOsiLivePayloadV2Schema>;
export type SigCurveOsiLiveMessageKind = SigCurveOsiLivePayloadV2['kind'];

export const OsiSignedEnvelopeV2Schema = z
  .object({
    protocol: z.literal(OSI_LIVE_V2_PROTOCOL),
    envelopeId: z.string().min(1).max(128),
    sourceApp: OsiLiveAppIdSchema,
    targetApp: OsiLiveAppIdSchema,
    messageType: z.string().min(1),
    sentAtIso: z.string().datetime({ offset: true }),
    nonce: z.string().regex(NONCE_RE),
    seq: z.number().int().nonnegative().optional(),
    payload: SigCurveOsiLivePayloadV2Schema,
    hmacAlg: z.literal('HMAC-SHA256'),
    hmacSha256: z.string().regex(SHA256_HEX_RE),
  })
  .superRefine((env, ctx) => {
    if (env.sourceApp === env.targetApp) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['targetApp'],
        message: 'sourceApp and targetApp must differ to prevent reflection attacks.',
      });
    }
    if (env.messageType !== env.payload.kind) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['messageType'],
        message: `messageType "${env.messageType}" does not match payload.kind "${env.payload.kind}".`,
      });
    }
  });

export type OsiSignedEnvelopeV2<
  TPayload extends SigCurveOsiLivePayloadV2 = SigCurveOsiLivePayloadV2,
> = Omit<z.infer<typeof OsiSignedEnvelopeV2Schema>, 'payload' | 'messageType'> & {
  messageType: TPayload['kind'];
  payload: TPayload;
};

// ===========================================================================
// 6. Replay Guard & HMAC-SHA256 Envelope Signing / Verification
// ===========================================================================

export class OsiReplayGuard {
  private readonly seen = new Map<string, number>();
  private readonly maxAgeMs: number;
  private readonly maxEntries: number;

  constructor(options?: { maxAgeMs?: number; maxEntries?: number }) {
    this.maxAgeMs = options?.maxAgeMs ?? DEFAULT_OSI_MAX_AGE_MS;
    this.maxEntries = options?.maxEntries ?? DEFAULT_OSI_REPLAY_CACHE_MAX;
  }

  get size(): number {
    return this.seen.size;
  }

  prune(nowMs = Date.now()): number {
    let removed = 0;
    for (const [key, expiresAt] of this.seen.entries()) {
      if (expiresAt <= nowMs) {
        this.seen.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  hasSeen(sourceApp: OsiLiveAppId, nonce: string, nowMs = Date.now()): boolean {
    const key = `${sourceApp}:${nonce}`;
    const expiresAt = this.seen.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt <= nowMs) {
      this.seen.delete(key);
      return false;
    }
    return true;
  }

  record(sourceApp: OsiLiveAppId, nonce: string, nowMs = Date.now()): void {
    this.prune(nowMs);
    const key = `${sourceApp}:${nonce}`;
    const existing = this.seen.get(key);
    if (existing !== undefined && existing > nowMs) {
      throw new OsiLiveError(
        'OSI_REPLAY_DETECTED',
        `Replayed OSI nonce detected for sourceApp="${sourceApp}".`,
        { sourceApp, nonce },
      );
    }
    while (this.seen.size >= this.maxEntries) {
      const oldestKey = this.seen.keys().next().value;
      if (oldestKey === undefined) break;
      this.seen.delete(oldestKey);
    }
    this.seen.set(key, nowMs + this.maxAgeMs);
  }

  clear(): void {
    this.seen.clear();
  }
}

export interface SignOsiEnvelopeInput<TPayload extends SigCurveOsiLivePayloadV2> {
  sourceApp: OsiLiveAppId;
  targetApp: OsiLiveAppId;
  payload: TPayload;
  envelopeId?: string;
  sentAtIso?: string;
  nonce?: string;
  seq?: number;
}

function buildEnvelopeSigningInput(unsigned: {
  protocol: typeof OSI_LIVE_V2_PROTOCOL;
  envelopeId: string;
  sourceApp: OsiLiveAppId;
  targetApp: OsiLiveAppId;
  messageType: string;
  sentAtIso: string;
  nonce: string;
  seq?: number;
  payload: SigCurveOsiLivePayloadV2;
}): Uint8Array {
  const canonical = canonicalJson(unsigned);
  return textEncoder.encode(`${OSI_LIVE_V2_PROTOCOL}\n${canonical}`);
}

/**
 * Signs a typed `osi-live-v2` payload with HMAC-SHA256 over its RFC 8785 canonical JSON
 * representation, attaching a replay-protection nonce and ISO-8601 timestamp.
 */
export async function signOsiEnvelope<TPayload extends SigCurveOsiLivePayloadV2>(
  input: SignOsiEnvelopeInput<TPayload>,
  secret: string | Uint8Array,
): Promise<OsiSignedEnvelopeV2<TPayload>> {
  const secretBytes = toSecretBytes(secret);
  const sourceApp = OsiLiveAppIdSchema.parse(input.sourceApp);
  const targetApp = OsiLiveAppIdSchema.parse(input.targetApp);
  if (sourceApp === targetApp) {
    throw new OsiLiveError(
      'OSI_APP_MISMATCH',
      `sourceApp and targetApp must differ; both were "${sourceApp}".`,
    );
  }

  const parsedPayload = SigCurveOsiLivePayloadV2Schema.parse(input.payload) as TPayload;
  const nonce = input.nonce ?? generateOsiNonce(24);
  if (!NONCE_RE.test(nonce)) {
    throw new OsiLiveError(
      'OSI_INVALID_ENVELOPE',
      'OSI nonce must be 16..128 URL-safe base64/alphanumeric characters.',
    );
  }
  const sentAtIso = input.sentAtIso ?? new Date().toISOString();
  const envelopeId = input.envelopeId ?? `osi_${Date.now().toString(36)}_${generateOsiNonce(12)}`;

  const unsigned = {
    protocol: OSI_LIVE_V2_PROTOCOL,
    envelopeId,
    sourceApp,
    targetApp,
    messageType: parsedPayload.kind,
    sentAtIso,
    nonce,
    ...(input.seq !== undefined ? { seq: input.seq } : {}),
    payload: parsedPayload,
  };

  const signingBytes = buildEnvelopeSigningInput(unsigned);
  const macBytes = await computeHmacSha256Bytes(secretBytes, signingBytes);
  const hmacSha256 = bytesToHex(macBytes);

  const signed = OsiSignedEnvelopeV2Schema.parse({
    ...unsigned,
    hmacAlg: 'HMAC-SHA256',
    hmacSha256,
  });

  return signed as OsiSignedEnvelopeV2<TPayload>;
}

export interface VerifyOsiEnvelopeOptions {
  replayGuard?: OsiReplayGuard;
  nowMs?: number;
  maxAgeMs?: number;
  maxFutureSkewMs?: number;
  expectedSourceApp?: OsiLiveAppId;
  expectedTargetApp?: OsiLiveAppId;
  originUrl?: string;
}

export interface VerifiedOsiEnvelopeResult<
  TPayload extends SigCurveOsiLivePayloadV2 = SigCurveOsiLivePayloadV2,
> {
  valid: true;
  envelope: OsiSignedEnvelopeV2<TPayload>;
  verifiedAtMs: number;
}

/**
 * Verifies an inbound `osi-live-v2` signed envelope using constant-time HMAC-SHA256
 * comparison, clock-skew / TTL bounds, optional loopback origin check, and replay-nonce
 * rejection. Nonces are recorded ONLY after cryptographic authentication succeeds.
 */
export async function verifyOsiEnvelope<
  TPayload extends SigCurveOsiLivePayloadV2 = SigCurveOsiLivePayloadV2,
>(
  rawEnvelope: unknown,
  secret: string | Uint8Array,
  options?: VerifyOsiEnvelopeOptions,
): Promise<VerifiedOsiEnvelopeResult<TPayload>> {
  const secretBytes = toSecretBytes(secret);

  if (options?.originUrl !== undefined) {
    assertLoopbackOsiUrl(options.originUrl);
  }

  const parsedResult = OsiSignedEnvelopeV2Schema.safeParse(rawEnvelope);
  if (!parsedResult.success) {
    throw new OsiLiveError(
      'OSI_INVALID_ENVELOPE',
      `Invalid osi-live-v2 envelope: ${parsedResult.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`,
    );
  }
  const envelope = parsedResult.data;

  if (options?.expectedSourceApp && envelope.sourceApp !== options.expectedSourceApp) {
    throw new OsiLiveError(
      'OSI_APP_MISMATCH',
      `Expected sourceApp="${options.expectedSourceApp}", received "${envelope.sourceApp}".`,
    );
  }
  if (options?.expectedTargetApp && envelope.targetApp !== options.expectedTargetApp) {
    throw new OsiLiveError(
      'OSI_APP_MISMATCH',
      `Expected targetApp="${options.expectedTargetApp}", received "${envelope.targetApp}".`,
    );
  }

  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_OSI_MAX_AGE_MS;
  const maxFutureSkewMs = options?.maxFutureSkewMs ?? DEFAULT_OSI_MAX_FUTURE_SKEW_MS;
  const sentAtMs = Date.parse(envelope.sentAtIso);
  if (!Number.isFinite(sentAtMs)) {
    throw new OsiLiveError(
      'OSI_INVALID_ENVELOPE',
      `Invalid sentAtIso timestamp "${envelope.sentAtIso}".`,
    );
  }
  if (nowMs - sentAtMs > maxAgeMs) {
    throw new OsiLiveError(
      'OSI_EXPIRED_ENVELOPE',
      `OSI envelope expired (${Math.round((nowMs - sentAtMs) / 1000)}s old; limit ${Math.round(maxAgeMs / 1000)}s).`,
    );
  }
  if (sentAtMs - nowMs > maxFutureSkewMs) {
    throw new OsiLiveError(
      'OSI_FUTURE_TIMESTAMP',
      `OSI envelope timestamp is ${Math.round((sentAtMs - nowMs) / 1000)}s in the future (limit ${Math.round(maxFutureSkewMs / 1000)}s).`,
    );
  }

  const unsigned = {
    protocol: envelope.protocol,
    envelopeId: envelope.envelopeId,
    sourceApp: envelope.sourceApp,
    targetApp: envelope.targetApp,
    messageType: envelope.messageType,
    sentAtIso: envelope.sentAtIso,
    nonce: envelope.nonce,
    ...(envelope.seq !== undefined ? { seq: envelope.seq } : {}),
    payload: envelope.payload,
  };
  const signingBytes = buildEnvelopeSigningInput(unsigned);
  const expectedMacBytes = await computeHmacSha256Bytes(secretBytes, signingBytes);
  const providedMacBytes = hexToBytes(envelope.hmacSha256);

  if (!providedMacBytes || !constantTimeEqualBytes(expectedMacBytes, providedMacBytes)) {
    throw new OsiLiveError(
      'OSI_INVALID_SIGNATURE',
      'HMAC-SHA256 verification failed: envelope payload or metadata was tampered or signed with the wrong secret.',
    );
  }

  // Record nonce strictly after cryptographic verification so forged frames cannot poison cache.
  if (options?.replayGuard) {
    options.replayGuard.record(envelope.sourceApp, envelope.nonce, nowMs);
  }

  return {
    valid: true,
    envelope: envelope as OsiSignedEnvelopeV2<TPayload>,
    verifiedAtMs: nowMs,
  };
}

// ===========================================================================
// 7. SuperPlot Sync (`SigCurveSuperPlotSyncV2` -> NestedTable & Workspace)
// ===========================================================================

function slugify(raw: string, fallback: string): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean || fallback;
}

function uniqueId(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  const id = `${base}-${suffix}`;
  used.add(id);
  return id;
}

function formatAxisTitle(title: string, units?: string): string {
  const t = title.trim();
  const u = units?.trim();
  if (!t) return u ?? '';
  if (!u) return t;
  if (t.includes(`(${u})`) || t.endsWith(u)) return t;
  return `${t} (${u})`;
}

export interface SuperPlotConversionResult {
  table: NestedTable;
  analysis: AnalysisNode;
  plot: PlotSpec;
  conditions: string[];
  biologicalReplicateIds: string[];
}

/**
 * Converts an inbound `SigCurveSuperPlotSyncV2` payload into a replicate-grouped
 * SigCurve `NestedTable` + `superplot` `PlotSpec` + Nested REML `AnalysisNode`.
 *
 * Strictly preserves `biologicalReplicateId` on every `NestedBioReplicate` (`name` & `batchId`)
 * and rejects any condition with `< 2` independent biological replicates so pseudoreplication
 * is structurally impossible.
 */
export function convertSuperPlotSyncV2ToDataset(
  rawPayload: SigCurveSuperPlotSyncV2,
  options?: { tableId?: string; analysisId?: string; plotId?: string },
): SuperPlotConversionResult {
  const payload = SigCurveSuperPlotSyncV2Schema.parse(rawPayload);

  const byCondRep = new Map<string, Map<string, CellValue[]>>();
  const condOrder: string[] = [];
  const allBioReps: string[] = [];
  const seenBioReps = new Set<string>();

  for (const obs of payload.observations) {
    let repMap = byCondRep.get(obs.condition);
    if (!repMap) {
      repMap = new Map<string, CellValue[]>();
      byCondRep.set(obs.condition, repMap);
      condOrder.push(obs.condition);
    }
    let vals = repMap.get(obs.biologicalReplicateId);
    if (!vals) {
      vals = [];
      repMap.set(obs.biologicalReplicateId, vals);
    }
    vals.push(obs.value);
    if (!seenBioReps.has(obs.biologicalReplicateId)) {
      seenBioReps.add(obs.biologicalReplicateId);
      allBioReps.push(obs.biologicalReplicateId);
    }
  }

  if (condOrder.length < 2) {
    throw new OsiLiveError(
      'OSI_INVALID_ENVELOPE',
      `SigCurveSuperPlotSyncV2 requires at least 2 distinct conditions; received ${condOrder.length}.`,
    );
  }

  for (const cond of condOrder) {
    const repMap = byCondRep.get(cond)!;
    if (repMap.size < 2) {
      throw new OsiLiveError(
        'OSI_PSEUDOREPLICATION_BLOCKED',
        `Condition "${cond}" has only ${repMap.size} biological replicate(s); at least 2 independent biological replicates are required to prevent pseudoreplication.`,
        { condition: cond, replicateCount: repMap.size },
      );
    }
  }

  const studySlug = slugify(payload.studyId, 'superplot');
  const tableId = options?.tableId ?? `tbl-osi-superplot-${studySlug}`;
  const analysisId = options?.analysisId ?? `an-osi-superplot-${studySlug}`;
  const plotId = options?.plotId ?? `plot-osi-superplot-${studySlug}`;

  const usedGrpIds = new Set<string>();
  const usedRepIds = new Set<string>();
  const groups: NestedGroupColumn[] = condOrder.map((condName, cIdx) => {
    const grpId = uniqueId(`grp-${slugify(condName, `cond-${cIdx + 1}`)}`, usedGrpIds);
    const repMap = byCondRep.get(condName)!;
    const replicates: NestedBioReplicate[] = [];
    let rIdx = 0;
    for (const [bioRepId, values] of repMap.entries()) {
      rIdx += 1;
      const repNodeId = uniqueId(
        `rep-${slugify(condName, `c${cIdx + 1}`)}-${slugify(bioRepId, `r${rIdx}`)}`,
        usedRepIds,
      );
      replicates.push({
        id: repNodeId,
        name: bioRepId,
        batchId: bioRepId,
        values: [...values],
      });
    }
    return {
      id: grpId,
      name: condName,
      replicates,
    };
  });

  const table: NestedTable = {
    id: tableId,
    name: `${payload.studyTitle} — ${payload.metricName}`,
    kind: 'nested',
    groupFactorName: 'Condition',
    bioReplicateLabel: 'Biological Replicate',
    yTitle: payload.metricName,
    ...(payload.metricUnits ? { yUnits: payload.metricUnits } : {}),
    groups,
    exclusions: [],
    metadata: {
      handoffSourceTableId: `osi-superplot-${payload.studyId}`,
      osiLiveV2Protocol: OSI_LIVE_V2_PROTOCOL,
      osiLiveV2Kind: payload.kind,
      osiLiveV2StudyId: payload.studyId,
      osiLiveV2SourceSha256: payload.sourceSha256,
      osiLiveV2LmeFormula: payload.nestedLme.modelFormula,
      osiLiveV2LmePValue: String(payload.nestedLme.pValue),
      osiLiveV2LmeMethod: payload.nestedLme.multipleTestingMethod,
      osiLiveV2BioReplicateCount: String(allBioReps.length),
    },
  };

  const method = groups.length === 2 ? 'nested_t' : 'nested_one_way_anova';
  const analysis: AnalysisNode = {
    id: analysisId,
    name:
      method === 'nested_t'
        ? `Nested t-Test (REML) — ${payload.metricName}`
        : `Nested 1-Way ANOVA (REML) — ${payload.metricName}`,
    sourceId: tableId,
    spec: {
      kind: 'nested_model',
      method,
      ...(groups.length >= 3
        ? { postHoc: { method: 'tukey' as const, family: 'all_pairs' as const, alpha: 0.05 } }
        : {}),
      alpha: 0.05,
    },
    enabled: true,
  };

  const plot: PlotSpec = createDefaultPlotSpec({
    id: plotId,
    name: `${payload.metricName} SuperPlot`,
    title: `${payload.studyTitle} — ${payload.metricName}`,
    sourceId: tableId,
    kind: 'superplot',
    representation: 'superplot',
    analysisIds: [analysisId],
    xTitle: 'Condition',
    yTitle: formatAxisTitle(payload.metricName, payload.metricUnits),
    journalPreset: 'nature-1col',
    widthMm: 86,
    heightMm: 65,
    palette: 'okabe_ito',
  });

  return {
    table,
    analysis,
    plot,
    conditions: condOrder,
    biologicalReplicateIds: allBioReps,
  };
}

export interface ImportOsiLiveSuperPlotResult {
  workspace: SigCurveWorkspace;
  mode: 'created' | 'updated';
  table: NestedTable;
  analysis: AnalysisNode;
  plot: PlotSpec;
  conditions: string[];
  biologicalReplicateIds: string[];
  summary: string;
}

/**
 * Imports a `SigCurveSuperPlotSyncV2` message into a publication-ready `SigCurveWorkspace`,
 * or updates an existing workspace in place when linked to the same `studyId`, preserving
 * user plot styles, palettes, axis bounds, brackets, annotations, and layouts.
 */
export function importSuperPlotSyncV2ToWorkspace(
  rawPayload: SigCurveSuperPlotSyncV2,
  existingWorkspace?: SigCurveWorkspace,
  options?: { sourceApp?: OsiLiveAppId; syncedAtIso?: string },
): ImportOsiLiveSuperPlotResult {
  const payload = SigCurveSuperPlotSyncV2Schema.parse(rawPayload);
  const sourceApp = options?.sourceApp ?? 'pixelogy';
  const syncedAt = options?.syncedAtIso ?? new Date().toISOString();
  const converted = convertSuperPlotSyncV2ToDataset(payload);

  const lme = payload.nestedLme;
  const note: WorkspaceNote = {
    id: 'note-suite-handoff',
    title: `Live osi-live-v2 SuperPlot: ${sourceApp}`,
    body:
      `Synced hierarchical SuperPlot "${payload.studyTitle}" (${payload.metricName}) from ${sourceApp} ` +
      `with ${converted.biologicalReplicateIds.length} biological replicates and ${payload.observations.length} total objects. ` +
      `Inbound nested LME (${lme.modelFormula}): estimate=${lme.estimate}, SE=${lme.stdError}, df=${lme.df}, ` +
      `t=${lme.tStatistic}, p=${lme.pValue}${lme.adjustedPValue !== undefined ? `, adj-p=${lme.adjustedPValue}` : ''} (${lme.multipleTestingMethod}).`,
    constants: {
      protocol: OSI_LIVE_V2_PROTOCOL,
      handoffId: payload.studyId,
      sourceApp,
      lastSyncedAt: syncedAt,
      studyTitle: payload.studyTitle,
      mode: 'superplot',
      sourceSha256: payload.sourceSha256,
      lmeFormula: lme.modelFormula,
      lmePValue: String(lme.pValue),
    },
  };

  const canUpdateInPlace =
    existingWorkspace !== undefined &&
    existingWorkspace.metadata?.suiteHandoffId === payload.studyId &&
    existingWorkspace.metadata?.suiteHandoffProtocol === OSI_LIVE_V2_PROTOCOL;

  if (canUpdateInPlace) {
    const nextWs = JSON.parse(JSON.stringify(existingWorkspace)) as SigCurveWorkspace;
    delete nextWs.computedSnapshot;
    nextWs.updatedAt = syncedAt;

    const matchIdx = nextWs.tables.findIndex(
      (t) =>
        t.metadata?.osiLiveV2StudyId === payload.studyId ||
        t.id === converted.table.id,
    );
    if (matchIdx >= 0) {
      const prevTbl = nextWs.tables[matchIdx]!;
      nextWs.tables[matchIdx] = {
        ...converted.table,
        id: prevTbl.id,
        exclusions: prevTbl.exclusions,
      };
    } else {
      nextWs.tables.push(converted.table);
      nextWs.analyses.push(converted.analysis);
      nextWs.plots.push(converted.plot);
    }

    nextWs.metadata = {
      ...(nextWs.metadata ?? {}),
      suiteHandoffProtocol: OSI_LIVE_V2_PROTOCOL,
      suiteHandoffId: payload.studyId,
      suiteHandoffSourceApp: sourceApp,
      suiteHandoffLastSyncedAt: syncedAt,
      suiteHandoffStudyTitle: payload.studyTitle,
      suiteHandoffMode: 'superplot',
    };

    const notes = nextWs.notes ? [...nextWs.notes] : [];
    const nIdx = notes.findIndex((n) => n.id === note.id);
    if (nIdx >= 0) notes[nIdx] = note;
    else notes.push(note);
    nextWs.notes = notes;

    nextWs.provenance.push({
      id: `prov-osi-live-v2-${nextWs.provenance.length + 1}`,
      timestamp: syncedAt,
      actor: 'importer',
      action: 'osi_live_v2_superplot_sync',
      summary: `Synced live SuperPlot update from ${sourceApp} (${converted.biologicalReplicateIds.length} bio-replicates; plot styles preserved)`,
      details: {
        protocol: OSI_LIVE_V2_PROTOCOL,
        kind: payload.kind,
        studyId: payload.studyId,
        sourceSha256: payload.sourceSha256,
      },
    });

    return {
      workspace: nextWs,
      mode: 'updated',
      ...converted,
      summary: `Synced live SuperPlot from ${sourceApp} (${converted.biologicalReplicateIds.length} biological replicates)`,
    };
  }

  const ws = createEmptyWorkspace({
    id: `ws-osi-superplot-${slugify(payload.studyId, 'study')}`,
    name: payload.studyTitle,
    description: `Live osi-live-v2 SuperPlot from ${sourceApp} (${payload.metricName}).`,
    now: syncedAt,
  });

  ws.tables.push(converted.table);
  ws.analyses.push(converted.analysis);
  ws.plots.push(converted.plot);
  ws.metadata = {
    suiteHandoffProtocol: OSI_LIVE_V2_PROTOCOL,
    suiteHandoffId: payload.studyId,
    suiteHandoffSourceApp: sourceApp,
    suiteHandoffLastSyncedAt: syncedAt,
    suiteHandoffStudyTitle: payload.studyTitle,
    suiteHandoffMode: 'superplot',
  };
  ws.notes = [note];
  ws.provenance.push({
    id: 'prov-osi-live-v2-superplot-import',
    timestamp: syncedAt,
    actor: 'importer',
    action: 'osi_live_v2_superplot_import',
    summary: `Imported hierarchical SuperPlot "${payload.studyTitle}" from ${sourceApp} (${converted.conditions.length} conditions, ${converted.biologicalReplicateIds.length} biological replicates)`,
    details: {
      protocol: OSI_LIVE_V2_PROTOCOL,
      kind: payload.kind,
      studyId: payload.studyId,
      sourceSha256: payload.sourceSha256,
    },
  });

  return {
    workspace: ws,
    mode: 'created',
    ...converted,
    summary: `Imported live SuperPlot from ${sourceApp} (${converted.conditions.length} conditions, ${converted.biologicalReplicateIds.length} biological replicates)`,
  };
}

// ===========================================================================
// 8. Cell Painting Dose-Response (`SigCurveDoseResponseSyncV2` -> 4PL EC50 Loop)
// ===========================================================================

export interface DoseResponseDatasetResult {
  table: XYTable;
  analysis: AnalysisNode;
  viabilityAnalysis: AnalysisNode;
  plot: PlotSpec;
  viabilityPlot: PlotSpec;
  distinctConcentrations: number[];
  biologicalReplicateIds: string[];
  qcPassedCount: number;
  qcExcludedCount: number;
}

/**
 * Converts an inbound Cell Painting `SigCurveDoseResponseSyncV2` payload into a
 * SigCurve 4PL Hill `EC50` `XYTable` (preserving biological replicates as subcolumns),
 * linked 4PL nonlinear regression analysis nodes (phenotypic distance `agonist_4pl` +
 * viability `inhibitor_4pl`), and dual `XY` plot specs.
 */
export function convertDoseResponseSyncV2ToDataset(
  rawPayload: SigCurveDoseResponseSyncV2,
  options?: { tableId?: string; analysisId?: string; plotId?: string },
): DoseResponseDatasetResult {
  const payload = SigCurveDoseResponseSyncV2Schema.parse(rawPayload);

  const qcPoints = payload.points.filter((p) => p.qcPass);
  const qcExcludedCount = payload.points.length - qcPoints.length;

  // Group QC-passed points by concentration and biological replicate
  const byConc = new Map<number, Map<string, { dist: number[]; viab: number[] }>>();
  const bioRepOrder: string[] = [];
  const seenBioRep = new Set<string>();

  for (const pt of qcPoints) {
    if (!seenBioRep.has(pt.biologicalReplicateId)) {
      seenBioRep.add(pt.biologicalReplicateId);
      bioRepOrder.push(pt.biologicalReplicateId);
    }
    let repMap = byConc.get(pt.concentration);
    if (!repMap) {
      repMap = new Map();
      byConc.set(pt.concentration, repMap);
    }
    let bucket = repMap.get(pt.biologicalReplicateId);
    if (!bucket) {
      bucket = { dist: [], viab: [] };
      repMap.set(pt.biologicalReplicateId, bucket);
    }
    bucket.dist.push(pt.phenotypicDistance);
    bucket.viab.push(pt.viabilityPct);
  }

  const sortedConcs = [...byConc.keys()].sort((a, b) => a - b);
  if (sortedConcs.length < 4) {
    throw new OsiLiveError(
      'OSI_INVALID_ENVELOPE',
      `4PL EC50 dose-response conversion requires at least 4 distinct QC-passed concentrations; found ${sortedConcs.length}.`,
    );
  }

  const subcolumnCount = Math.max(1, bioRepOrder.length);
  const distSubcolumns: CellValue[][] = Array.from({ length: subcolumnCount }, () =>
    new Array<CellValue>(sortedConcs.length).fill(null),
  );
  const viabSubcolumns: CellValue[][] = Array.from({ length: subcolumnCount }, () =>
    new Array<CellValue>(sortedConcs.length).fill(null),
  );

  for (let rowIdx = 0; rowIdx < sortedConcs.length; rowIdx += 1) {
    const conc = sortedConcs[rowIdx]!;
    const repMap = byConc.get(conc)!;
    for (let repIdx = 0; repIdx < bioRepOrder.length; repIdx += 1) {
      const bioRepId = bioRepOrder[repIdx]!;
      const bucket = repMap.get(bioRepId);
      if (!bucket) continue;
      distSubcolumns[repIdx]![rowIdx] =
        bucket.dist.reduce((a, b) => a + b, 0) / bucket.dist.length;
      viabSubcolumns[repIdx]![rowIdx] =
        bucket.viab.reduce((a, b) => a + b, 0) / bucket.viab.length;
    }
  }

  const rowTitles = sortedConcs.map((c) =>
    c === 0 ? payload.controlLabel : `${c} ${payload.concentrationUnit}`,
  );

  const studySlug = slugify(`${payload.studyId}-${payload.compoundId}`, 'dose-response');
  const tableId = options?.tableId ?? `tbl-osi-dr-${studySlug}`;
  const analysisId = options?.analysisId ?? `an-osi-4pl-${studySlug}`;
  const viabilityAnalysisId = `${analysisId}-viability`;
  const plotId = options?.plotId ?? `plot-osi-4pl-${studySlug}`;
  const viabilityPlotId = `${plotId}-viability`;

  const metricLabel = `Phenotypic Distance (${payload.distanceMetric})`;

  const table: XYTable = {
    id: tableId,
    name: `${payload.compoundName} — Cell Painting Dose-Response`,
    kind: 'xy',
    xTitle: `${payload.compoundName} Concentration`,
    xUnits: payload.concentrationUnit,
    xScale: 'linear',
    xFormat: 'numbers',
    xValues: sortedConcs,
    yTitle: metricLabel,
    subcolumnFormat: 'replicates',
    subcolumnCount,
    rowTitles,
    series: [
      {
        id: 'ser-phenotypic-distance',
        name: `${payload.compoundName} (${payload.distanceMetric})`,
        subcolumns: distSubcolumns,
        subcolumnLabels: [...bioRepOrder],
      },
      {
        id: 'ser-viability',
        name: `${payload.compoundName} Viability (%)`,
        subcolumns: viabSubcolumns,
        subcolumnLabels: [...bioRepOrder],
      },
    ],
    exclusions: [],
    metadata: {
      handoffSourceTableId: `osi-dr-${payload.studyId}-${payload.compoundId}`,
      osiLiveV2Protocol: OSI_LIVE_V2_PROTOCOL,
      osiLiveV2Kind: payload.kind,
      osiLiveV2StudyId: payload.studyId,
      osiLiveV2CompoundId: payload.compoundId,
      osiLiveV2CompoundName: payload.compoundName,
      osiLiveV2ConcentrationUnit: payload.concentrationUnit,
      osiLiveV2DistanceMetric: payload.distanceMetric,
      osiLiveV2SourceSha256: payload.sourceSha256,
    },
  };

  const analysis: AnalysisNode = {
    id: analysisId,
    name: `4PL Hill EC50 — ${payload.compoundName}`,
    sourceId: tableId,
    spec: {
      kind: 'nonlinear_regression',
      equationId: 'agonist_4pl',
      seriesIds: ['ser-phenotypic-distance'],
      ciMethod: 'profile_likelihood',
      alpha: 0.05,
    },
    enabled: true,
  };

  const viabilityAnalysis: AnalysisNode = {
    id: viabilityAnalysisId,
    name: `4PL Cytotoxicity Viability IC50 — ${payload.compoundName}`,
    sourceId: tableId,
    spec: {
      kind: 'nonlinear_regression',
      equationId: 'inhibitor_4pl',
      seriesIds: ['ser-viability'],
      ciMethod: 'profile_likelihood',
      alpha: 0.05,
    },
    enabled: true,
  };

  const plot: PlotSpec = createDefaultPlotSpec({
    id: plotId,
    name: `${payload.compoundName} Morphological EC50`,
    title: `${payload.compoundName} — Cell Painting 4PL EC50`,
    sourceId: tableId,
    kind: 'xy',
    analysisIds: [analysisId],
    xTitle: `${payload.compoundName} (${payload.concentrationUnit})`,
    yTitle: metricLabel,
    journalPreset: 'nature-1col',
    widthMm: 86,
    heightMm: 65,
    palette: 'okabe_ito',
  });

  const viabilityPlot: PlotSpec = createDefaultPlotSpec({
    id: viabilityPlotId,
    name: `${payload.compoundName} Viability`,
    title: `${payload.compoundName} — Viability (%)`,
    sourceId: tableId,
    kind: 'xy',
    analysisIds: [viabilityAnalysisId],
    xTitle: `${payload.compoundName} (${payload.concentrationUnit})`,
    yTitle: 'Viability (%)',
    journalPreset: 'nature-1col',
    widthMm: 86,
    heightMm: 65,
    palette: 'okabe_ito',
  });

  return {
    table,
    analysis,
    viabilityAnalysis,
    plot,
    viabilityPlot,
    distinctConcentrations: sortedConcs,
    biologicalReplicateIds: bioRepOrder,
    qcPassedCount: qcPoints.length,
    qcExcludedCount,
  };
}

function extractEc50CiFromFit(
  fit: NonlinearFitResult,
  xs: number[],
  ys: number[],
  mode: 'linear' | 'log10',
): [number, number] | undefined {
  const paramName = mode === 'log10' ? 'LogEC50' : 'EC50';
  const param = fit.parameterList.find((p) => p.name === paramName);
  if (!param) return undefined;

  // Prefer asymmetric profile-likelihood 95% CI when well-bounded
  try {
    const prof = computeProfileLikelihoodCIs(
      xs,
      ys,
      mode === 'log10' ? 'log_agonist_4pl' : 'agonist_4pl',
      fit,
      { confidenceLevel: 0.95 },
    );
    const pCi = prof.parameters[paramName];
    if (
      pCi &&
      pCi.lower !== null &&
      pCi.upper !== null &&
      Number.isFinite(pCi.lower) &&
      Number.isFinite(pCi.upper)
    ) {
      const lo = mode === 'log10' ? Math.pow(10, pCi.lower) : pCi.lower;
      const hi = mode === 'log10' ? Math.pow(10, pCi.upper) : pCi.upper;
      if (Number.isFinite(lo) && Number.isFinite(hi) && lo > 0 && hi > lo) {
        return [lo, hi];
      }
    }
  } catch {
    // Fall back to Wald CI
  }

  if (Number.isFinite(param.waldLower) && Number.isFinite(param.waldUpper)) {
    const lo = mode === 'log10' ? Math.pow(10, param.waldLower) : param.waldLower;
    const hi = mode === 'log10' ? Math.pow(10, param.waldUpper) : param.waldUpper;
    if (Number.isFinite(lo) && Number.isFinite(hi) && lo > 0 && hi > lo) {
      return [lo, hi];
    }
  }
  return undefined;
}

/**
 * Fits a 4PL Hill `EC50` curve on Cell Painting phenotypic distance vs concentration
 * using `@sigcurve/stat-core`'s Levenberg-Marquardt optimizer (`agonist_4pl` / `log_agonist_4pl`),
 * computes asymmetric 95% CI when identifiable, and checks viability for cytotoxicity (`viabilityIc50`).
 */
export function fitDoseResponse4plEc50V2(
  rawPayload: SigCurveDoseResponseSyncV2,
  options?: { viabilityCutoffPct?: number },
): FourPlEc50FitV2 {
  const payload = SigCurveDoseResponseSyncV2Schema.parse(rawPayload);
  const cutoff = options?.viabilityCutoffPct ?? 50;

  const qcPoints = payload.points.filter((p) => p.qcPass);
  // Collapse multiple technical wells within the same (concentration, biologicalReplicateId)
  // to biological-replicate means so technical pseudoreplication does not artificially shrink SEs.
  const repCollapsed = new Map<string, { conc: number; dists: number[]; viabs: number[] }>();
  const distinctConcs = new Set<number>();

  for (const pt of qcPoints) {
    distinctConcs.add(pt.concentration);
    const key = `${pt.concentration}::${pt.biologicalReplicateId}`;
    let entry = repCollapsed.get(key);
    if (!entry) {
      entry = { conc: pt.concentration, dists: [], viabs: [] };
      repCollapsed.set(key, entry);
    }
    entry.dists.push(pt.phenotypicDistance);
    entry.viabs.push(pt.viabilityPct);
  }

  if (distinctConcs.size < 4) {
    throw new OsiLiveError(
      'OSI_INVALID_ENVELOPE',
      `4PL EC50 fit requires at least 4 distinct QC-passed concentrations; found ${distinctConcs.size}.`,
    );
  }

  const allX: number[] = [];
  const allY: number[] = [];
  const allViab: number[] = [];
  const posLogX: number[] = [];
  const posY: number[] = [];
  const posViab: number[] = [];
  const viabByConc = new Map<number, number[]>();

  for (const entry of repCollapsed.values()) {
    const meanDist = entry.dists.reduce((a, b) => a + b, 0) / entry.dists.length;
    const meanViab = entry.viabs.reduce((a, b) => a + b, 0) / entry.viabs.length;
    allX.push(entry.conc);
    allY.push(meanDist);
    allViab.push(meanViab);
    let vList = viabByConc.get(entry.conc);
    if (!vList) {
      vList = [];
      viabByConc.set(entry.conc, vList);
    }
    vList.push(meanViab);
    if (entry.conc > 0) {
      posLogX.push(Math.log10(entry.conc));
      posY.push(meanDist);
      posViab.push(meanViab);
    }
  }

  const positiveConcCount = new Set(posLogX).size;

  // Fit direct linear-concentration 4PL (handles X = 0 DMSO natively)
  let linearFit: NonlinearFitResult | null = null;
  try {
    linearFit = fitNonlinear(allX, allY, 'agonist_4pl', { multiStart: true });
  } catch {
    linearFit = null;
  }

  // Also fit log10-concentration 4PL when >= 4 strictly positive concentrations exist
  // (superior numerical conditioning across multi-decade dilutions + strictly positive EC50 CI)
  let logFit: NonlinearFitResult | null = null;
  if (positiveConcCount >= 4) {
    try {
      logFit = fitNonlinear(posLogX, posY, 'log_agonist_4pl', { multiStart: true });
    } catch {
      logFit = null;
    }
  }

  const clampR2 = (r2: number): number =>
    Number.isFinite(r2) ? Math.max(0, Math.min(1, r2)) : 0;

  let ec50: number;
  let hillSlope: number;
  let bottom: number;
  let top: number;
  let rSquared: number;
  let converged: boolean;
  let ec50Ci95: [number, number] | undefined;

  const linearValid =
    linearFit !== null &&
    Number.isFinite(linearFit.parameters.EC50) &&
    linearFit.parameters.EC50! > 0;
  const logValid =
    logFit !== null &&
    Number.isFinite(logFit.parameters.LogEC50) &&
    Math.pow(10, logFit.parameters.LogEC50!) > 0 &&
    Number.isFinite(Math.pow(10, logFit.parameters.LogEC50!));

  const chooseLog =
    logValid &&
    (!linearValid ||
      (!linearFit!.converged && logFit!.converged) ||
      (logFit!.converged && clampR2(logFit!.rSquared) > clampR2(linearFit!.rSquared) + 1e-4));

  if (chooseLog && logFit) {
    ec50 = Math.pow(10, logFit.parameters.LogEC50!);
    hillSlope = logFit.parameters.HillSlope!;
    bottom = logFit.parameters.Bottom!;
    top = logFit.parameters.Top!;
    rSquared = clampR2(logFit.rSquared);
    converged = logFit.converged;
    ec50Ci95 = extractEc50CiFromFit(logFit, posLogX, posY, 'log10');
  } else if (linearValid && linearFit) {
    ec50 = linearFit.parameters.EC50!;
    hillSlope = linearFit.parameters.HillSlope!;
    bottom = linearFit.parameters.Bottom!;
    top = linearFit.parameters.Top!;
    rSquared = clampR2(linearFit.rSquared);
    converged = linearFit.converged;
    ec50Ci95 = extractEc50CiFromFit(linearFit, allX, allY, 'linear');
    if (!ec50Ci95 && logValid && logFit) {
      ec50Ci95 = extractEc50CiFromFit(logFit, posLogX, posY, 'log10');
    }
  } else {
    throw new OsiLiveError(
      'OSI_INVALID_ENVELOPE',
      'Unable to fit 4PL Hill EC50 model to supplied dose-response dataset.',
    );
  }

  // Check cytotoxicity across concentrations & estimate viability IC50 when cytotoxicity is present
  const concMeanViabs = [...viabByConc.values()].map(
    (vs) => vs.reduce((a, b) => a + b, 0) / vs.length,
  );
  const cytotoxicityFlagged = concMeanViabs.some((v) => v < cutoff);
  const viabSpan = Math.max(...concMeanViabs) - Math.min(...concMeanViabs);

  let viabilityIc50: number | undefined;
  if (cytotoxicityFlagged || viabSpan >= 25) {
    try {
      const vFit = fitNonlinear(allX, allViab, 'inhibitor_4pl', { multiStart: true });
      const ic50 = vFit.parameters.IC50;
      if (vFit.converged && ic50 !== undefined && Number.isFinite(ic50) && ic50 > 0) {
        viabilityIc50 = ic50;
      }
    } catch {
      // Try log-space inhibitor fit as fallback
      if (positiveConcCount >= 4) {
        try {
          const vLogFit = fitNonlinear(posLogX, posViab, 'log_inhibitor_4pl', { multiStart: true });
          const logIc50 = vLogFit.parameters.LogIC50;
          if (vLogFit.converged && logIc50 !== undefined && Number.isFinite(logIc50)) {
            const ic50 = Math.pow(10, logIc50);
            if (Number.isFinite(ic50) && ic50 > 0) {
              viabilityIc50 = ic50;
            }
          }
        } catch {
          // Non-cytotoxic / flat viability curve
        }
      }
    }
  }

  return FourPlEc50FitV2Schema.parse({
    ec50,
    ...(ec50Ci95 ? { ec50Ci95 } : {}),
    hillSlope,
    bottom,
    top,
    rSquared,
    converged,
    cytotoxicityFlagged,
    ...(viabilityIc50 !== undefined ? { viabilityIc50 } : {}),
  });
}

export interface ImportOsiLiveDoseResponseResult {
  workspace: SigCurveWorkspace;
  mode: 'created' | 'updated';
  dataset: DoseResponseDatasetResult;
  fourPlFit: FourPlEc50FitV2;
  enrichedPayload: SigCurveDoseResponseSyncV2;
  summary: string;
}

/**
 * Imports a Cell Painting `SigCurveDoseResponseSyncV2` payload into a `SigCurveWorkspace`,
 * builds the 4PL Hill `EC50` XY dataset + 2-panel Nature 2-col layout (Phenotypic Distance +
 * Viability), runs `@sigcurve/stat-core`'s 4PL nonlinear regression, and produces the
 * enriched `SigCurveDoseResponseSyncV2` payload carrying `fourPlFit`.
 */
export function importDoseResponseSyncV2ToWorkspace(
  rawPayload: SigCurveDoseResponseSyncV2,
  existingWorkspace?: SigCurveWorkspace,
  options?: { sourceApp?: OsiLiveAppId; syncedAtIso?: string; viabilityCutoffPct?: number },
): ImportOsiLiveDoseResponseResult {
  const payload = SigCurveDoseResponseSyncV2Schema.parse(rawPayload);
  const sourceApp = options?.sourceApp ?? 'pixelogy';
  const syncedAt = options?.syncedAtIso ?? new Date().toISOString();

  const dataset = convertDoseResponseSyncV2ToDataset(payload);
  const fourPlFit = fitDoseResponse4plEc50V2(payload, {
    viabilityCutoffPct: options?.viabilityCutoffPct,
  });

  const enrichedPayload: SigCurveDoseResponseSyncV2 = SigCurveDoseResponseSyncV2Schema.parse({
    ...payload,
    fourPlFit,
  });

  const handoffId = `${payload.studyId}:${payload.compoundId}`;
  const note: WorkspaceNote = {
    id: 'note-suite-handoff',
    title: `Live osi-live-v2 Dose-Response: ${payload.compoundName}`,
    body:
      `Cell Painting morphological EC50 loop from ${sourceApp} for "${payload.compoundName}" ` +
      `(${dataset.distinctConcentrations.length} concentrations, ${dataset.biologicalReplicateIds.length} bio-replicates). ` +
      `4PL Hill fit: EC50 = ${fourPlFit.ec50.toPrecision(4)} ${payload.concentrationUnit}, ` +
      `HillSlope = ${fourPlFit.hillSlope.toFixed(3)}, R² = ${fourPlFit.rSquared.toFixed(4)}, ` +
      `cytotoxicityFlagged = ${fourPlFit.cytotoxicityFlagged}` +
      `${fourPlFit.viabilityIc50 !== undefined ? `, viability IC50 = ${fourPlFit.viabilityIc50.toPrecision(4)} ${payload.concentrationUnit}` : ''}.`,
    constants: {
      protocol: OSI_LIVE_V2_PROTOCOL,
      handoffId,
      sourceApp,
      lastSyncedAt: syncedAt,
      studyTitle: `${payload.compoundName} Dose-Response`,
      mode: 'direct',
      sourceSha256: payload.sourceSha256,
      ec50: String(fourPlFit.ec50),
      hillSlope: String(fourPlFit.hillSlope),
      rSquared: String(fourPlFit.rSquared),
      cytotoxicityFlagged: String(fourPlFit.cytotoxicityFlagged),
    },
  };

  const canUpdateInPlace =
    existingWorkspace !== undefined &&
    existingWorkspace.metadata?.suiteHandoffId === handoffId &&
    existingWorkspace.metadata?.suiteHandoffProtocol === OSI_LIVE_V2_PROTOCOL;

  if (canUpdateInPlace) {
    const nextWs = JSON.parse(JSON.stringify(existingWorkspace)) as SigCurveWorkspace;
    delete nextWs.computedSnapshot;
    nextWs.updatedAt = syncedAt;

    const matchIdx = nextWs.tables.findIndex(
      (t) =>
        (t.metadata?.osiLiveV2StudyId === payload.studyId &&
          t.metadata?.osiLiveV2CompoundId === payload.compoundId) ||
        t.id === dataset.table.id,
    );
    if (matchIdx >= 0) {
      const prevTbl = nextWs.tables[matchIdx]!;
      nextWs.tables[matchIdx] = {
        ...dataset.table,
        id: prevTbl.id,
        exclusions: prevTbl.exclusions,
      };
    } else {
      nextWs.tables.push(dataset.table);
      nextWs.analyses.push(dataset.analysis, dataset.viabilityAnalysis);
      nextWs.plots.push(dataset.plot, dataset.viabilityPlot);
    }

    nextWs.metadata = {
      ...(nextWs.metadata ?? {}),
      suiteHandoffProtocol: OSI_LIVE_V2_PROTOCOL,
      suiteHandoffId: handoffId,
      suiteHandoffSourceApp: sourceApp,
      suiteHandoffLastSyncedAt: syncedAt,
      suiteHandoffStudyTitle: `${payload.compoundName} Dose-Response`,
      suiteHandoffMode: 'direct',
    };

    const notes = nextWs.notes ? [...nextWs.notes] : [];
    const nIdx = notes.findIndex((n) => n.id === note.id);
    if (nIdx >= 0) notes[nIdx] = note;
    else notes.push(note);
    nextWs.notes = notes;

    nextWs.provenance.push({
      id: `prov-osi-live-v2-dr-${nextWs.provenance.length + 1}`,
      timestamp: syncedAt,
      actor: 'importer',
      action: 'osi_live_v2_dose_response_sync',
      summary: `Synced Cell Painting dose-response for ${payload.compoundName} (EC50 = ${fourPlFit.ec50.toPrecision(4)} ${payload.concentrationUnit})`,
      details: {
        protocol: OSI_LIVE_V2_PROTOCOL,
        kind: payload.kind,
        studyId: payload.studyId,
        compoundId: payload.compoundId,
        ec50: fourPlFit.ec50,
        rSquared: fourPlFit.rSquared,
      },
    });

    return {
      workspace: nextWs,
      mode: 'updated',
      dataset,
      fourPlFit,
      enrichedPayload,
      summary: `Updated 4PL EC50 for ${payload.compoundName}: EC50 = ${fourPlFit.ec50.toPrecision(4)} ${payload.concentrationUnit} (R² = ${fourPlFit.rSquared.toFixed(3)})`,
    };
  }

  const ws = createEmptyWorkspace({
    id: `ws-osi-dr-${slugify(`${payload.studyId}-${payload.compoundId}`, 'study')}`,
    name: `${payload.compoundName} — Morphological EC50`,
    description: `Live osi-live-v2 Cell Painting dose-response from ${sourceApp} (${payload.distanceMetric}).`,
    now: syncedAt,
  });

  ws.tables.push(dataset.table);
  ws.analyses.push(dataset.analysis, dataset.viabilityAnalysis);
  ws.plots.push(dataset.plot, dataset.viabilityPlot);

  const layout = createDefaultLayoutSpec({
    id: 'layout-osi-dr-fig1',
    name: `${payload.compoundName} — Dose-Response & Viability`,
    journalPreset: 'nature-2col',
    widthMm: 183,
    heightMm: 76,
  });
  layout.panels.push(
    { id: 'panel-a', plotId: dataset.plot.id, xMm: 4, yMm: 5, widthMm: 86, heightMm: 65 },
    { id: 'panel-b', plotId: dataset.viabilityPlot.id, xMm: 93, yMm: 5, widthMm: 86, heightMm: 65 },
  );
  ws.layouts.push(layout);

  ws.metadata = {
    suiteHandoffProtocol: OSI_LIVE_V2_PROTOCOL,
    suiteHandoffId: handoffId,
    suiteHandoffSourceApp: sourceApp,
    suiteHandoffLastSyncedAt: syncedAt,
    suiteHandoffStudyTitle: `${payload.compoundName} Dose-Response`,
    suiteHandoffMode: 'direct',
  };
  ws.notes = [note];
  ws.provenance.push({
    id: 'prov-osi-live-v2-dr-import',
    timestamp: syncedAt,
    actor: 'importer',
    action: 'osi_live_v2_dose_response_import',
    summary: `Imported Cell Painting dose-response for ${payload.compoundName} (4PL EC50 = ${fourPlFit.ec50.toPrecision(4)} ${payload.concentrationUnit}, R² = ${fourPlFit.rSquared.toFixed(3)})`,
    details: {
      protocol: OSI_LIVE_V2_PROTOCOL,
      kind: payload.kind,
      studyId: payload.studyId,
      compoundId: payload.compoundId,
      ec50: fourPlFit.ec50,
      hillSlope: fourPlFit.hillSlope,
      rSquared: fourPlFit.rSquared,
      cytotoxicityFlagged: fourPlFit.cytotoxicityFlagged,
    },
  });

  return {
    workspace: ws,
    mode: 'created',
    dataset,
    fourPlFit,
    enrichedPayload,
    summary: `Fitted 4PL EC50 for ${payload.compoundName}: EC50 = ${fourPlFit.ec50.toPrecision(4)} ${payload.concentrationUnit} (R² = ${fourPlFit.rSquared.toFixed(3)})`,
  };
}

/**
 * Complete bidirectional Cell Painting round-trip helper:
 * imports an inbound `SigCurveDoseResponseSyncV2`, computes the 4PL Hill `EC50` +
 * cytotoxicity viability `IC50` fit in SigCurve, and signs the outbound `osi-live-v2`
 * reply envelope (`sourceApp: 'sigcurve'`, `targetApp: 'pixelogy'`) ready to push back
 * to Pixelogy (`ws://127.0.0.1:47851`).
 */
export async function fitAndBuildDoseResponseReplyEnvelopeV2(
  rawPayload: SigCurveDoseResponseSyncV2,
  secret: string | Uint8Array,
  options?: {
    existingWorkspace?: SigCurveWorkspace;
    targetApp?: OsiLiveAppId;
    sourceApp?: OsiLiveAppId;
    viabilityCutoffPct?: number;
    sentAtIso?: string;
    seq?: number;
  },
): Promise<{
  importResult: ImportOsiLiveDoseResponseResult;
  replyEnvelope: OsiSignedEnvelopeV2<SigCurveDoseResponseSyncV2>;
  targetWsUrl: string;
}> {
  const targetApp = options?.targetApp ?? 'pixelogy';
  const importResult = importDoseResponseSyncV2ToWorkspace(
    rawPayload,
    options?.existingWorkspace,
    {
      sourceApp: targetApp,
      syncedAtIso: options?.sentAtIso,
      viabilityCutoffPct: options?.viabilityCutoffPct,
    },
  );

  const replyEnvelope = await signOsiEnvelope(
    {
      sourceApp: options?.sourceApp ?? 'sigcurve',
      targetApp,
      payload: importResult.enrichedPayload,
      sentAtIso: options?.sentAtIso,
      seq: options?.seq,
    },
    secret,
  );

  const targetPort = OSI_LIVE_V2_PORTS[targetApp];
  return {
    importResult,
    replyEnvelope,
    targetWsUrl: `ws://127.0.0.1:${targetPort}`,
  };
}

/**
 * Unified dispatcher importing either `SigCurveSuperPlotSyncV2` or
 * `SigCurveDoseResponseSyncV2` into a `SigCurveWorkspace`.
 */
export function importOsiLiveV2PayloadToWorkspace(
  payload: SigCurveOsiLivePayloadV2,
  existingWorkspace?: SigCurveWorkspace,
  options?: { sourceApp?: OsiLiveAppId; syncedAtIso?: string; viabilityCutoffPct?: number },
):
  | ({ kind: 'sigcurve.superplot_sync.v2' } & ImportOsiLiveSuperPlotResult)
  | ({ kind: 'sigcurve.dose_response_sync.v2' } & ImportOsiLiveDoseResponseResult) {
  const parsed = SigCurveOsiLivePayloadV2Schema.parse(payload);
  if (parsed.kind === 'sigcurve.superplot_sync.v2') {
    return {
      kind: 'sigcurve.superplot_sync.v2',
      ...importSuperPlotSyncV2ToWorkspace(parsed, existingWorkspace, options),
    };
  }
  return {
    kind: 'sigcurve.dose_response_sync.v2',
    ...importDoseResponseSyncV2ToWorkspace(parsed, existingWorkspace, options),
  };
}
