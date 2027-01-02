/**
 * BioSuite 1-Click Live Handoff Codec (`sigcurve-handoff-v1`).
 *
 * Pure TypeScript (zero DOM, zero Node builtins — runs identically in Browser,
 * Tauri WebView, CLI, MCP server, and Web Workers).
 *
 * Supports:
 * - Strict Zod validation (`SuiteHandoffPayloadSchema`) with table/row/col caps
 * - `encodeSuiteHandoffHash` / `decodeSuiteHandoffHash` (`z1.<deflate+base64url>`)
 *   with pre-inflate & streaming post-inflate bomb protection (<= 128 KB encoded,
 *   <= 2 MiB decoded JSON, <= 50x compression ratio)
 * - `importSuiteHandoffToWorkspace(payload, existingWorkspace?)` with Smart Biological Mode:
 *   1. Condition + Donor (>= 2 conditions & >= 2 donors): NestedTable + SuperPlot + Nested REML/ANOVA
 *      for primary metric (% Parent), plus ColumnTable + points_mean_sd for secondary metrics (MFI)
 *   2. Condition-grouped (>= 2 conditions): Condition-pivoted ColumnTables + points_mean_sd +
 *      Welch's t-test (2 conditions) or 1-way ANOVA + Tukey (3+ conditions)
 *   3. Direct populations: Clean ColumnTables + points_mean_sd + descriptive/Welch/ANOVA
 * - Automatic 2-panel Nature 2-col (183 mm) Layout when >= 2 plots exist
 * - In-place live re-sync preserving 100% of user plot styles, palettes, axis ranges,
 *   manual significance brackets, annotations, and multi-panel Layouts
 */

import { deflateSync, Inflate, strFromU8, strToU8 } from 'fflate';
import { z } from 'zod';
import {
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  normalizePaletteId,
  StudyDesignSchema,
  type AnalysisNode,
  type CellValue,
  type ColumnTable,
  type DataTable,
  type NestedBioReplicate,
  type NestedGroupColumn,
  type NestedTable,
  type NumericDataColumn,
  type PaletteId,
  type PlotSpec,
  type SigCurveWorkspace,
  type StudyDesign,
  type WorkspaceNote,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import {
  importOsiLiveV2PayloadToWorkspace,
  OSI_LIVE_V2_PROTOCOL,
  verifyOsiEnvelope,
  type ImportOsiLiveDoseResponseResult,
  type ImportOsiLiveSuperPlotResult,
  type OsiSignedEnvelopeV2,
  type SigCurveOsiLivePayloadV2,
  type VerifyOsiEnvelopeOptions,
} from './osiLiveV2.js';

// ---------------------------------------------------------------------------
// Shared Protocol Constants & Limits
// ---------------------------------------------------------------------------

export const SUITE_HANDOFF_PROTOCOL = 'sigcurve-handoff-v1' as const;
export const OSI_HANDOFF_V2_PROTOCOL = 'osi-handoff-v2' as const;
export const BIOSUITE_BROADCAST_CHANNEL = 'biosuite-handoff-v1' as const;
export const SUITE_HANDOFF_HASH_PREFIX = 'z1.' as const;

export const OSI_HANDOFF_V2_PAYLOAD_CONTRACTS = [
  'osi.panel.svg/1',
  'osi.panel.svg-raster/1',
  'osi.panel.png/1',
  'osi.table/1',
  'osi.plate/1',
  'osi.roi/1',
  'osi.design/1',
] as const;

export type OsiHandoffV2PayloadContract = (typeof OSI_HANDOFF_V2_PAYLOAD_CONTRACTS)[number];

export const MAX_HANDOFF_TABLES = 24;
export const MAX_HANDOFF_ROWS = 5000;
export const MAX_HANDOFF_COLS = 256;
export const MAX_HANDOFF_ENCODED_BYTES = 128 * 1024; // 128 KB
export const MAX_HANDOFF_DECODED_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_HANDOFF_COMPRESSION_RATIO = 200;
export const HANDOFF_RATIO_FLOOR_BYTES = 64 * 1024; // 64 KiB floor so small valid tokens are never rejected

function computeHandoffRatioCap(
  compressedByteLength: number,
  maxRatio = MAX_HANDOFF_COMPRESSION_RATIO,
): number {
  return Math.max(HANDOFF_RATIO_FLOOR_BYTES, compressedByteLength * maxRatio);
}

const HANDOFF_NOTE_ID = 'note-suite-handoff';

// ---------------------------------------------------------------------------
// Strict Zod Schemas
// ---------------------------------------------------------------------------

const FiniteNumberOrNullSchema = z
  .number()
  .refine((v) => Number.isFinite(v), { message: 'Cell values must be finite numbers or null' })
  .nullable();

export const SuiteHandoffColumnSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(200),
    values: z.array(FiniteNumberOrNullSchema).max(MAX_HANDOFF_ROWS),
  })
  .strict();

export const SuiteHandoffTableSchema = z
  .object({
    id: z.string().min(1).max(128),
    title: z.string().min(1).max(200),
    yTitle: z.string().max(200),
    yUnits: z
      .string()
      .max(64)
      .nullable()
      .optional()
      .transform((v) => (v === null ? undefined : v)),
    xTitle: z.string().max(200).optional(),
    xUnits: z
      .string()
      .max(64)
      .nullable()
      .optional()
      .transform((v) => (v === null ? undefined : v)),
    xScale: z.enum(['linear', 'log10']).optional(),
    xValues: z.array(FiniteNumberOrNullSchema).max(MAX_HANDOFF_ROWS).optional(),
    kind: z.enum(['column', 'xy']),
    rowTitles: z.array(z.string().max(200)).max(MAX_HANDOFF_ROWS),
    columns: z.array(SuiteHandoffColumnSchema).min(1).max(MAX_HANDOFF_COLS),
  })
  .strict();

export const SuiteHandoffConditionAssignmentSchema = z
  .object({
    sampleName: z.string().min(1).max(200),
    condition: z.string().min(1).max(128),
    donor: z.string().max(128).nullable().optional().transform((v) => (v === null ? undefined : v)),
    biologicalReplicateId: z.string().max(128).nullable().optional().transform((v) => (v === null ? undefined : v)),
    unitId: z.string().max(128).nullable().optional().transform((v) => (v === null ? undefined : v)),
    technicalReplicateId: z.string().max(128).nullable().optional().transform((v) => (v === null ? undefined : v)),
    batch: z.string().max(128).nullable().optional().transform((v) => (v === null ? undefined : v)),
    timepoint: z.string().max(128).nullable().optional().transform((v) => (v === null ? undefined : v)),
  })
  .strict();

export const OsiHandoffV2SampleMetadataSchema = z
  .object({
    sampleId: z.string().min(1).max(200),
    unitId: z.string().max(128).nullable().optional().transform((v) => (v === null || v === '' ? undefined : v)),
    biologicalReplicateId: z
      .string()
      .max(128)
      .nullable()
      .optional()
      .transform((v) => (v === null || v === '' ? undefined : v)),
    biological_replicate_id: z
      .string()
      .max(128)
      .nullable()
      .optional()
      .transform((v) => (v === null || v === '' ? undefined : v)),
    technicalReplicateId: z
      .string()
      .max(128)
      .nullable()
      .optional()
      .transform((v) => (v === null || v === '' ? undefined : v)),
    technical_replicate_id: z
      .string()
      .max(128)
      .nullable()
      .optional()
      .transform((v) => (v === null || v === '' ? undefined : v)),
    donor: z.string().max(128).nullable().optional().transform((v) => (v === null || v === '' ? undefined : v)),
    condition: z.string().min(1).max(128),
    batch: z.string().max(128).nullable().optional().transform((v) => (v === null ? undefined : v)),
    cage: z.string().max(128).nullable().optional().transform((v) => (v === null ? undefined : v)),
    timepoint: z.string().max(128).nullable().optional().transform((v) => (v === null ? undefined : v)),
    technicalRepOf: z.string().max(128).nullable().optional().transform((v) => (v === null ? undefined : v)),
    qcPassed: z.boolean().optional(),
    role: z
      .enum([
        'test',
        'control_baseline',
        'control_treatment',
        'fmo',
        'unstained',
        'qc_anchor',
        'excluded',
      ])
      .optional(),
  })
  .strict();

export const OsiHandoffV2VisualAssetSchema = z
  .object({
    artifactId: z.string().min(1).max(128).optional(),
    payloadContract: z.enum(OSI_HANDOFF_V2_PAYLOAD_CONTRACTS),
    label: z.string().min(1).max(256),
    vaultUri: z.string().min(1).max(512).optional(),
    fileName: z.string().min(1).max(256).optional(),
    mimeType: z.string().min(1).max(128),
    rawSha256: z.string().regex(/^[0-9a-f]{64}$/),
    cleanSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    widthMm: z.number().positive().optional(),
    heightMm: z.number().positive().optional(),
  })
  .strict();

export const OsiHandoffV2ProvenanceSchema = z
  .object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    sourceSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    sourceUri: z.string().max(512).optional(),
    sourceRev: z.string().max(128).optional(),
    appVersion: z.string().max(64).optional(),
    recipeSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    rawInputSha256s: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(1024).optional(),
    attachedFiles: z.array(z.string().max(256)).max(256).optional(),
    reproScriptSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    runId: z.string().max(128).optional(),
    designRef: z.string().max(256).optional(),
  })
  .strict();

export const SuiteHandoffStyleContractSchema = z
  .object({
    paletteId: z.string().min(1).max(64).default('okabe-ito'),
    fontFloorPt: z.number().min(5).max(36).optional(),
    journalPreset: z.string().max(64).optional(),
  })
  .strict();

export const OsiHandoffV2StyleContractSchema = z
  .object({
    paletteId: z.string().min(1).max(64).default('okabe-ito'),
    fontFloorPt: z.number().min(7).max(36).default(7),
    journalPreset: z.string().min(1).max(64).optional(),
  })
  .strict();

const OSI_APP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const OSI_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OSI_UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OSI_MIME_BASE_RE =
  /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/;
// Printable ASCII [0x20..0x7E] excluding ';' (0x3B) — linear O(N) per ';'-split segment with zero backtracking.
const OSI_MIME_PARAM_RE = /^ *[A-Za-z0-9_.-]+=[ !#-<>-~]+$/;
const OSI_ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export function isValidOsiMimeType(mime: string): boolean {
  if (mime.length < 3 || mime.length > 256) return false;
  const parts = mime.split(';');
  if (!OSI_MIME_BASE_RE.test(parts[0]!)) return false;
  for (let i = 1; i < parts.length; i++) {
    if (!OSI_MIME_PARAM_RE.test(parts[i]!)) return false;
  }
  return true;
}

export function isValidOsiSafeFileName(name: string): boolean {
  if (name.length < 1 || name.length > 255) return false;
  if (name.startsWith('.') || name.endsWith('.')) return false;
  if (name.trim() !== name) return false;
  if (/[\\/:]/.test(name)) return false;
  if (/[\x00-\x1f\x7f-\x9f]/.test(name)) return false;
  if (hasLoneUtf16Surrogate(name) || name !== name.normalize('NFC')) return false;
  const lower = name.toLowerCase();
  if (lower === 'envelope.json' || lower === 'handoff.json') return false;
  return true;
}

/**
 * Checks whether any string inside a JSON value contains an absolute or home-relative
 * host path token (matching `osi-core/src/handoff.rs::has_absolute`).
 */
export function hasOsiAbsolutePathToken(value: unknown): boolean {
  if (typeof value === 'string') {
    if (value.includes('\\')) return true;
    const words = value.trim().split(/\s+/);
    for (const w of words) {
      if (!w) continue;
      if (
        w.startsWith('/') ||
        w.startsWith('~/') ||
        (w.length >= 3 && w[1] === ':' && w[2] === '/') ||
        w.slice(0, 5).toLowerCase() === 'file:'
      ) {
        return true;
      }
    }
    return false;
  }
  if (Array.isArray(value)) {
    return value.some(hasOsiAbsolutePathToken);
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(hasOsiAbsolutePathToken);
  }
  return false;
}

/**
 * Pure-TS RFC 9562 UUIDv7 generator (48-bit Unix ms timestamp + CSPRNG/Math.random tail).
 */
export function generateOsiUuidV7(nowMs = Date.now()): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const ts = BigInt(Math.max(0, Math.trunc(nowMs)));
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70; // version 7
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 4122 variant 10xx

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Pure-TS RFC 8785 JSON Canonicalization Scheme (JCS):
 * - UTF-16 code-unit lexicographic key ordering
 * - ES6 `Number.prototype.toString()` formatting (rejects `NaN`/`Infinity`, normalizes `-0` -> `0`)
 * - Compact zero-whitespace JSON serialization
 */
function hasLoneUtf16Surrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
      } else {
        return true;
      }
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function rfc8785CanonicalJson(value: unknown): string {
  if (value === null) return 'null';
  const t = typeof value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(`RFC 8785 JCS forbids non-finite number: ${String(value)}`);
    }
    return Object.is(value, -0) ? '0' : Number(value).toString();
  }
  if (typeof value === 'string') {
    if (hasLoneUtf16Surrogate(value)) {
      throw new TypeError('RFC 8785 JCS forbids lone UTF-16 surrogates');
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => rfc8785CanonicalJson(item === undefined ? null : item));
    return `[${items.join(',')}]`;
  }
  if (t === 'object') {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec)
      .filter((k) => rec[k] !== undefined)
      .sort();
    const props = keys.map((k) => {
      if (hasLoneUtf16Surrogate(k)) {
        throw new TypeError('RFC 8785 JCS forbids lone UTF-16 surrogates in object keys');
      }
      return `${JSON.stringify(k)}:${rfc8785CanonicalJson(rec[k])}`;
    });
    return `{${props.join(',')}}`;
  }
  throw new TypeError(`Unsupported value type in RFC 8785 JCS: ${t}`);
}

export const OsiHandoffV2EnvelopeSchema = z
  .object({
    schemaVersion: z.literal(OSI_HANDOFF_V2_PROTOCOL),
    handoffId: z.string().regex(OSI_UUID_RE, {
      message: 'handoffId must be a lowercase canonical UUID',
    }),
    fromApp: z.string().regex(OSI_APP_SLUG_RE),
    toApp: z.string().regex(OSI_APP_SLUG_RE),
    payloadContract: z.enum(OSI_HANDOFF_V2_PAYLOAD_CONTRACTS),
    mimeType: z.string().min(1).max(256).refine(isValidOsiMimeType, {
      message: 'mimeType must be a valid RFC 2045 media type without control characters',
    }),
    label: z
      .string()
      .max(512)
      .refine(
        (s) =>
          !/[\x00-\x1f\x7f-\x9f]/.test(s) &&
          !hasLoneUtf16Surrogate(s) &&
          s === s.normalize('NFC'),
        {
          message:
            'label must be NFC-normalized and contain no C0/C1 control characters or lone surrogates',
        },
      ),
    artifactId: z.string().regex(OSI_UUID_V7_RE, {
      message: 'artifactId must be a lowercase canonical UUIDv7',
    }),
    fileName: z
      .string()
      .min(1)
      .max(255)
      .refine(isValidOsiSafeFileName, {
        message:
          'fileName must be an NFC-normalized safe relative filename (no leading/trailing dot or space, slash, backslash, colon, C0/C1 control chars, or envelope.json/handoff.json)',
      }),
    sizeBytes: z.number().int().min(0).max(512 * 1024 * 1024),
    rawSha256: z.string().regex(SHA256_RE),
    cleanSha256: z.string().regex(SHA256_RE).optional(),
    calibration: z
      .object({
        umPerPx: z.number().positive().nullable(),
        status: z.enum(['measured', 'bound', 'refused']),
        renderedWidthPx: z.number().int().positive().optional(),
        renderedHeightPx: z.number().int().positive().optional(),
        umPerExportedPx: z.number().positive().optional(),
      })
      .strict()
      .superRefine((cal, ctx) => {
        if (
          (cal.status === 'measured' || cal.status === 'bound') &&
          (cal.umPerPx === null || !Number.isFinite(cal.umPerPx) || !(cal.umPerPx > 0))
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `calibration.status="${cal.status}" requires positive finite umPerPx`,
            path: ['umPerPx'],
          });
        }
        if (cal.status === 'refused') {
          if (cal.umPerPx !== null) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: 'calibration.status="refused" requires umPerPx=null',
              path: ['umPerPx'],
            });
          }
          if (cal.umPerExportedPx !== undefined) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: 'calibration.status="refused" forbids umPerExportedPx',
              path: ['umPerExportedPx'],
            });
          }
        }
      })
      .optional(),
    styleContract: OsiHandoffV2StyleContractSchema.optional(),
    provenance: z
      .object({
        sourceSha256: z.string().regex(SHA256_RE),
        rawInputSha256s: z.array(z.string().regex(SHA256_RE)),
        reproScriptSha256: z.string().regex(SHA256_RE).optional(),
        runId: z.string().min(1).max(128).optional(),
        designRef: z.string().min(1).max(256).optional(),
      })
      .strict(),
    createdAtIso: z.string().regex(OSI_ISO_DATETIME_RE),
    consumedAtIso: z.string().regex(OSI_ISO_DATETIME_RE).optional(),
  })
  .strict()
  .superRefine((env, ctx) => {
    const isSvg = env.payloadContract.startsWith('osi.panel.svg');
    const baseMime = env.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
    if (isSvg !== (baseMime === 'image/svg+xml')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'SVG payloadContract and image/svg+xml mimeType must match',
        path: ['mimeType'],
      });
    }
    if (isSvg !== env.fileName.toLowerCase().endsWith('.svg')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'SVG payloadContract requires a .svg fileName and non-SVG contracts forbid .svg',
        path: ['fileName'],
      });
    }
    if (isSvg && !env.cleanSha256) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'cleanSha256 is required for osi.panel.svg/* contracts',
        path: ['cleanSha256'],
      });
    }
    if (!isSvg && env.cleanSha256 !== undefined && env.cleanSha256 !== env.rawSha256) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'cleanSha256 on non-SVG payloads must match rawSha256 when provided',
        path: ['cleanSha256'],
      });
    }
    if (hasOsiAbsolutePathToken(env)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'osi-handoff-v2 envelope must not contain absolute or home-relative host paths',
      });
    }
  });

export const SuiteHandoffPayloadSchema = z
  .object({
    protocol: z.enum([SUITE_HANDOFF_PROTOCOL, OSI_HANDOFF_V2_PROTOCOL]),
    sourceApp: z.string().min(1).max(64),
    sourceVersion: z.string().max(32).optional(),
    handoffId: z.string().min(1).max(128),
    sentAt: z.string().max(64),
    studyTitle: z.string().min(1).max(200),
    metricChannel: z.string().max(120).optional(),
    payloadContract: z.enum(OSI_HANDOFF_V2_PAYLOAD_CONTRACTS).optional(),
    tables: z.array(SuiteHandoffTableSchema).min(1).max(MAX_HANDOFF_TABLES),
    conditionAssignments: z
      .array(SuiteHandoffConditionAssignmentSchema)
      .max(MAX_HANDOFF_ROWS)
      .optional(),
    sampleMetadata: z.array(OsiHandoffV2SampleMetadataSchema).max(MAX_HANDOFF_ROWS).optional(),
    design: StudyDesignSchema.optional(),
    designEligible: z.boolean().optional(),
    provenance: OsiHandoffV2ProvenanceSchema.optional(),
    visualAssets: z.array(OsiHandoffV2VisualAssetSchema).max(64).optional(),
    styleContract: SuiteHandoffStyleContractSchema.optional(),
    pzfxXml: z.string().max(MAX_HANDOFF_DECODED_BYTES).optional(),
  })
  .strict();

export type SuiteHandoffColumn = z.infer<typeof SuiteHandoffColumnSchema>;
export type SuiteHandoffTable = z.infer<typeof SuiteHandoffTableSchema>;
export type SuiteHandoffConditionAssignment = z.infer<
  typeof SuiteHandoffConditionAssignmentSchema
>;
export type OsiHandoffV2SampleMetadata = z.infer<typeof OsiHandoffV2SampleMetadataSchema>;
export type OsiHandoffV2VisualAsset = z.infer<typeof OsiHandoffV2VisualAssetSchema>;
export type OsiHandoffV2Provenance = z.infer<typeof OsiHandoffV2ProvenanceSchema>;
export type OsiHandoffV2StyleContract = z.infer<typeof OsiHandoffV2StyleContractSchema>;
export type OsiHandoffV2Envelope = z.infer<typeof OsiHandoffV2EnvelopeSchema>;
export type SuiteHandoffPayload = z.infer<typeof SuiteHandoffPayloadSchema>;

export type HandoffBiologicalMode = 'superplot' | 'paired_crossed' | 'condition_grouped' | 'direct';

export interface WorkspaceHandoffMeta {
  protocol:
    | typeof SUITE_HANDOFF_PROTOCOL
    | typeof OSI_HANDOFF_V2_PROTOCOL
    | typeof OSI_LIVE_V2_PROTOCOL;
  handoffId: string;
  sourceApp: string;
  sourceVersion?: string;
  lastSyncedAt: string;
  studyTitle?: string;
  metricChannel?: string;
  mode?: HandoffBiologicalMode;
}

export interface ImportSuiteHandoffResult {
  workspace: SigCurveWorkspace;
  mode: 'created' | 'updated';
  biologicalMode: HandoffBiologicalMode;
  handoffId: string;
  sourceApp: string;
  summary: string;
  tablesCount: number;
  plotsCount: number;
}

// ---------------------------------------------------------------------------
// Pure-TS URL-Safe Base64 & Deflate Bomb-Guarded Hash Codec (`z1.`)
// ---------------------------------------------------------------------------

const B64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const B64URL_LOOKUP: Int16Array = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64URL_ALPHABET.length; i += 1) {
    table[B64URL_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

function uint8ToBase64Url(bytes: Uint8Array): string {
  const len = bytes.length;
  let out = '';
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      B64URL_ALPHABET[(n >>> 18) & 63]! +
      B64URL_ALPHABET[(n >>> 12) & 63]! +
      B64URL_ALPHABET[(n >>> 6) & 63]! +
      B64URL_ALPHABET[n & 63]!;
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i]!;
    out += B64URL_ALPHABET[(n >>> 2) & 63]! + B64URL_ALPHABET[(n << 4) & 63]!;
  } else if (rem === 2) {
    const n = (bytes[i]! << 8) | bytes[i + 1]!;
    out +=
      B64URL_ALPHABET[(n >>> 10) & 63]! +
      B64URL_ALPHABET[(n >>> 4) & 63]! +
      B64URL_ALPHABET[(n << 2) & 63]!;
  }
  return out;
}

function base64UrlToUint8(input: string): Uint8Array | null {
  const clean = input.replace(/=+$/, '');
  if (clean.length === 0 || clean.length % 4 === 1) return null;

  const fullQuads = Math.floor(clean.length / 4);
  const rem = clean.length % 4;
  const outLen = fullQuads * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
  const out = new Uint8Array(outLen);

  let outIdx = 0;
  let i = 0;
  for (; i + 3 < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = clean.charCodeAt(i + 2);
    const c3 = clean.charCodeAt(i + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;
    const v0 = B64URL_LOOKUP[c0]!;
    const v1 = B64URL_LOOKUP[c1]!;
    const v2 = B64URL_LOOKUP[c2]!;
    const v3 = B64URL_LOOKUP[c3]!;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIdx++] = (n >>> 16) & 255;
    out[outIdx++] = (n >>> 8) & 255;
    out[outIdx++] = n & 255;
  }

  if (rem === 2) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    if (c0 >= 128 || c1 >= 128) return null;
    const v0 = B64URL_LOOKUP[c0]!;
    const v1 = B64URL_LOOKUP[c1]!;
    if (v0 < 0 || v1 < 0) return null;
    out[outIdx++] = ((v0 << 2) | (v1 >>> 4)) & 255;
  } else if (rem === 3) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = clean.charCodeAt(i + 2);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128) return null;
    const v0 = B64URL_LOOKUP[c0]!;
    const v1 = B64URL_LOOKUP[c1]!;
    const v2 = B64URL_LOOKUP[c2]!;
    if (v0 < 0 || v1 < 0 || v2 < 0) return null;
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6);
    out[outIdx++] = (n >>> 16) & 255;
    out[outIdx++] = (n >>> 8) & 255;
  }

  return out;
}

function extractHandoffToken(rawHashOrParam: string): string {
  const trimmed = rawHashOrParam.trim();
  if (!trimmed) {
    throw new Error('Handoff hash parameter is empty');
  }

  if (trimmed.startsWith(SUITE_HANDOFF_HASH_PREFIX)) {
    return trimmed;
  }

  // Handle full URLs (`https://...#handoff=z1...` or `?handoff=z1...`)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      throw new Error('Malformed handoff URL');
    }
    const fromHash = extractParamFromQueryLike(parsedUrl.hash.replace(/^#/, ''));
    if (fromHash) return fromHash;
    const fromSearch = parsedUrl.searchParams.get('handoff');
    if (fromSearch) return fromSearch.trim();
    throw new Error('URL does not contain a handoff= parameter');
  }

  // Handle `#handoff=z1...`, `?handoff=z1...`, `handoff=z1...`, or `foo=1&handoff=z1...`
  const stripped = trimmed.replace(/^[?#]+/, '');
  const extracted = extractParamFromQueryLike(stripped);
  if (extracted) {
    return extracted;
  }

  throw new Error('Expected handoff token prefixed with "z1." or a handoff= query/hash parameter');
}

function extractParamFromQueryLike(segment: string): string | null {
  if (!segment) return null;
  if (segment.startsWith(SUITE_HANDOFF_HASH_PREFIX)) return segment;
  const parts = segment.split('&');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === 'handoff') {
      const rawVal = part.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}

function safeInflateWithGuards(
  compressed: Uint8Array,
  maxDecodedBytes: number,
  maxRatio: number,
): Uint8Array {
  if (compressed.byteLength === 0) {
    throw new Error('Compressed handoff payload is empty');
  }

  const ratioCap = computeHandoffRatioCap(compressed.byteLength, maxRatio);
  const effectiveCap = Math.min(maxDecodedBytes, ratioCap);

  const chunks: Uint8Array[] = [];
  let total = 0;
  let failureReason: string | null = null;

  try {
    const inflator = new Inflate((chunk) => {
      total += chunk.byteLength;
      if (total > maxDecodedBytes) {
        failureReason = `Decoded handoff payload exceeds ${maxDecodedBytes} byte safety limit`;
        throw new Error(failureReason);
      }
      if (total > ratioCap) {
        failureReason = `Decoded handoff payload exceeds ${maxRatio}x compression ratio safety limit`;
        throw new Error(failureReason);
      }
      if (total > effectiveCap) {
        failureReason = 'Decoded handoff payload exceeds safety cap';
        throw new Error(failureReason);
      }
      chunks.push(chunk);
    });
    inflator.push(compressed, true);
  } catch (err) {
    if (failureReason) {
      throw new Error(failureReason);
    }
    throw new Error(
      `Failed to inflate handoff payload: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (total === 0) {
    throw new Error('Inflated handoff payload is empty');
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

/**
 * Validate and compress a `SuiteHandoffPayload` into a URL-safe `z1.<deflate+base64url>` token.
 * Enforces the 2 MiB raw JSON cap, 128 KB encoded token cap, and decoder compression-ratio cap
 * so `encodeSuiteHandoffHash` never emits a token that `decodeSuiteHandoffHash` would reject.
 */
export function encodeSuiteHandoffHash(payload: SuiteHandoffPayload): string {
  const validated = SuiteHandoffPayloadSchema.parse(payload);

  const encodeObject = (
    obj: SuiteHandoffPayload,
    level: 0 | 1 | 6 | 9 = 9,
  ): { token: string; rawByteLen: number; compressedByteLen: number } => {
    const jsonBytes = strToU8(JSON.stringify(obj));
    if (jsonBytes.byteLength > MAX_HANDOFF_DECODED_BYTES) {
      throw new Error(
        `Handoff payload JSON (${jsonBytes.byteLength} bytes) exceeds ${MAX_HANDOFF_DECODED_BYTES} byte limit`,
      );
    }
    const compressed = deflateSync(jsonBytes, { level });
    const token = `${SUITE_HANDOFF_HASH_PREFIX}${uint8ToBase64Url(compressed)}`;
    return { token, rawByteLen: jsonBytes.byteLength, compressedByteLen: compressed.byteLength };
  };

  const fitsDecoderGuards = (res: { token: string; rawByteLen: number; compressedByteLen: number }) =>
    res.token.length <= MAX_HANDOFF_ENCODED_BYTES &&
    res.rawByteLen <= computeHandoffRatioCap(res.compressedByteLen);

  let encoded = encodeObject(validated, 9);

  // If optional pzfxXml pushes the URL hash over 128 KB or exceeds the ratio guard, retry without pzfxXml.
  if (!fitsDecoderGuards(encoded) && validated.pzfxXml !== undefined) {
    const { pzfxXml: _omitPzfx, ...compact } = validated;
    encoded = encodeObject(compact, 9);
  }

  // If a highly repetitive valid payload still exceeds the compression ratio guard at level 9,
  // try a lighter deflate level so the encoded token stays safely decodable within 128 KB.
  if (
    encoded.token.length <= MAX_HANDOFF_ENCODED_BYTES &&
    encoded.rawByteLen > computeHandoffRatioCap(encoded.compressedByteLen)
  ) {
    const targetObj =
      validated.pzfxXml !== undefined &&
      encodeObject(validated, 9).rawByteLen > computeHandoffRatioCap(encodeObject(validated, 9).compressedByteLen)
        ? (() => {
            const { pzfxXml: _omit, ...rest } = validated;
            return rest;
          })()
        : validated;
    for (const lvl of [1, 0] as const) {
      const candidate = encodeObject(targetObj, lvl);
      if (fitsDecoderGuards(candidate)) {
        encoded = candidate;
        break;
      }
    }
  }

  if (encoded.token.length > MAX_HANDOFF_ENCODED_BYTES) {
    throw new Error(
      `Encoded handoff hash (${encoded.token.length} bytes) exceeds ${MAX_HANDOFF_ENCODED_BYTES} byte limit`,
    );
  }

  if (encoded.rawByteLen > computeHandoffRatioCap(encoded.compressedByteLen)) {
    throw new Error(
      `Encoded handoff payload exceeds ${MAX_HANDOFF_COMPRESSION_RATIO}x compression ratio safety limit`,
    );
  }

  return encoded.token;
}

/**
 * Decode, inflate (with strict size & compression-ratio bomb guards), and strictly
 * Zod-validate a `sigcurve-handoff-v1` URL hash/query/raw `z1.` token.
 *
 * Accepts `#handoff=z1....`, `?handoff=z1....`, full URLs, or raw `z1....`.
 * Throws a descriptive Error if malformed, oversized, ratio-capped, or schema-invalid.
 */
export function decodeSuiteHandoffHash(rawHashOrParam: string): SuiteHandoffPayload {
  if (typeof rawHashOrParam !== 'string') {
    throw new Error('Handoff hash input must be a string');
  }

  // Pre-extraction guard against absurdly huge URL strings
  if (rawHashOrParam.length > MAX_HANDOFF_ENCODED_BYTES + 4096) {
    throw new Error(
      `Handoff input exceeds maximum allowed encoded length (${MAX_HANDOFF_ENCODED_BYTES} bytes)`,
    );
  }

  const token = extractHandoffToken(rawHashOrParam);
  if (!token.startsWith(SUITE_HANDOFF_HASH_PREFIX)) {
    throw new Error(`Unsupported handoff encoding prefix (expected "${SUITE_HANDOFF_HASH_PREFIX}")`);
  }
  if (token.length > MAX_HANDOFF_ENCODED_BYTES) {
    throw new Error(
      `Encoded handoff token (${token.length} bytes) exceeds ${MAX_HANDOFF_ENCODED_BYTES} byte limit`,
    );
  }

  const body = token.slice(SUITE_HANDOFF_HASH_PREFIX.length);
  if (!/^[A-Za-z0-9\-_]+$/.test(body)) {
    throw new Error('Encoded handoff token contains invalid base64url characters');
  }

  const compressed = base64UrlToUint8(body);
  if (!compressed || compressed.byteLength === 0) {
    throw new Error('Invalid base64url encoding in handoff token');
  }

  const inflated = safeInflateWithGuards(
    compressed,
    MAX_HANDOFF_DECODED_BYTES,
    MAX_HANDOFF_COMPRESSION_RATIO,
  );

  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(inflated));
  } catch (err) {
    throw new Error(
      `Invalid JSON inside handoff payload: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return SuiteHandoffPayloadSchema.parse(parsed);
}

/**
 * Non-throwing wrapper around `decodeSuiteHandoffHash`.
 */
export function safeDecodeSuiteHandoffHash(
  rawHashOrParam: string,
): { ok: true; payload: SuiteHandoffPayload } | { ok: false; error: string } {
  try {
    return { ok: true, payload: decodeSuiteHandoffHash(rawHashOrParam) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ---------------------------------------------------------------------------
// Provenance / Metadata Helpers
// ---------------------------------------------------------------------------

/**
 * Extract structured BioSuite handoff provenance metadata from a `SigCurveWorkspace`,
 * reading from `workspace.metadata` first and falling back to the structured handoff note.
 */
export function getWorkspaceHandoffMeta(
  ws: SigCurveWorkspace | null | undefined,
): WorkspaceHandoffMeta | null {
  if (!ws) return null;

  const meta = ws.metadata;
  const metaProtocol =
    meta?.suiteHandoffProtocol === SUITE_HANDOFF_PROTOCOL ||
    meta?.suiteHandoffProtocol === OSI_HANDOFF_V2_PROTOCOL ||
    meta?.suiteHandoffProtocol === OSI_LIVE_V2_PROTOCOL
      ? meta.suiteHandoffProtocol
      : null;
  if (
    meta &&
    metaProtocol &&
    typeof meta.suiteHandoffId === 'string' &&
    meta.suiteHandoffId.length > 0 &&
    typeof meta.suiteHandoffSourceApp === 'string' &&
    meta.suiteHandoffSourceApp.length > 0
  ) {
    const modeVal = meta.suiteHandoffMode;
    const mode: HandoffBiologicalMode | undefined =
      modeVal === 'superplot' ||
      modeVal === 'paired_crossed' ||
      modeVal === 'condition_grouped' ||
      modeVal === 'direct'
        ? modeVal
        : undefined;
    return {
      protocol: metaProtocol,
      handoffId: meta.suiteHandoffId,
      sourceApp: meta.suiteHandoffSourceApp,
      ...(typeof meta.suiteHandoffSourceVersion === 'string' &&
      meta.suiteHandoffSourceVersion.length > 0
        ? { sourceVersion: meta.suiteHandoffSourceVersion }
        : {}),
      lastSyncedAt:
        typeof meta.suiteHandoffLastSyncedAt === 'string' &&
        meta.suiteHandoffLastSyncedAt.length > 0
          ? meta.suiteHandoffLastSyncedAt
          : ws.updatedAt,
      ...(typeof meta.suiteHandoffStudyTitle === 'string' &&
      meta.suiteHandoffStudyTitle.length > 0
        ? { studyTitle: meta.suiteHandoffStudyTitle }
        : {}),
      ...(typeof meta.suiteHandoffMetricChannel === 'string' &&
      meta.suiteHandoffMetricChannel.length > 0
        ? { metricChannel: meta.suiteHandoffMetricChannel }
        : {}),
      ...(mode ? { mode } : {}),
    };
  }

  const note = ws.notes?.find((n) => n.id === HANDOFF_NOTE_ID);
  const constants = note?.constants;
  const noteProtocol =
    constants?.protocol === SUITE_HANDOFF_PROTOCOL ||
    constants?.protocol === OSI_HANDOFF_V2_PROTOCOL ||
    constants?.protocol === OSI_LIVE_V2_PROTOCOL
      ? constants.protocol
      : null;
  if (
    constants &&
    noteProtocol &&
    typeof constants.handoffId === 'string' &&
    constants.handoffId.length > 0 &&
    typeof constants.sourceApp === 'string' &&
    constants.sourceApp.length > 0
  ) {
    const modeVal = constants.mode;
    const mode: HandoffBiologicalMode | undefined =
      modeVal === 'superplot' ||
      modeVal === 'paired_crossed' ||
      modeVal === 'condition_grouped' ||
      modeVal === 'direct'
        ? modeVal
        : undefined;
    return {
      protocol: noteProtocol,
      handoffId: constants.handoffId,
      sourceApp: constants.sourceApp,
      ...(constants.sourceVersion ? { sourceVersion: constants.sourceVersion } : {}),
      lastSyncedAt: constants.lastSyncedAt || ws.updatedAt,
      ...(constants.studyTitle ? { studyTitle: constants.studyTitle } : {}),
      ...(constants.metricChannel ? { metricChannel: constants.metricChannel } : {}),
      ...(mode ? { mode } : {}),
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Smart Biological Workspace Importer & In-Place Live Re-Sync
// ---------------------------------------------------------------------------

function slugifyId(raw: string, fallback: string): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean || fallback;
}

function makeUniqueId(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${base}-${suffix}`;
  used.add(unique);
  return unique;
}

function formatYAxisTitle(yTitle: string, yUnits?: string): string {
  const title = yTitle.trim();
  const units = yUnits?.trim();
  if (!title) return units ?? '';
  if (!units) return title;
  if (title.includes(`(${units})`) || title.endsWith(units)) return title;
  return `${title} (${units})`;
}

interface NormalizedAssignment {
  condition: string;
  donor?: string;
}

function stripSampleExtension(name: string): string {
  return name.replace(/\.(fcs|lmd|csv|tsv)$/i, '').trim();
}

function buildAssignmentLookup(
  payload: SuiteHandoffPayload,
): Map<string, NormalizedAssignment> {
  const map = new Map<string, NormalizedAssignment>();
  const excludedKeys = new Set<string>();

  const keyForms = (sampleName: string): string[] => {
    const exact = sampleName.trim();
    if (!exact) return [];
    const lower = exact.toLowerCase();
    const noExt = stripSampleExtension(exact).toLowerCase();
    return noExt && noExt !== lower ? [exact, lower, noExt] : [exact, lower];
  };

  const markExcluded = (sampleName: string) => {
    for (const k of keyForms(sampleName)) excludedKeys.add(k);
  };

  const isExcluded = (sampleName: string): boolean =>
    keyForms(sampleName).some((k) => excludedKeys.has(k));

  // Collect ALL excluded / QC-failed sample keys across both `design.samples`
  // and `sampleMetadata` BEFORE registering any assignment, so neither `design.samples` nor
  // `conditionAssignments` can leak excluded or `qcPassed === false` samples into inference.
  if (payload.design?.samples) {
    for (const s of payload.design.samples) {
      if (s.role === 'excluded') markExcluded(s.sampleId);
    }
  }
  if (payload.sampleMetadata) {
    for (const s of payload.sampleMetadata) {
      if (s.role === 'excluded' || s.qcPassed === false) markExcluded(s.sampleId);
    }
  }

  const register = (sampleName: string, condition: string, donor?: string) => {
    if (isExcluded(sampleName)) return;
    const cleanCond = condition.trim();
    if (!cleanCond) return;
    const cleanDonor = donor?.trim() || undefined;
    const norm: NormalizedAssignment = cleanDonor ? { condition: cleanCond, donor: cleanDonor } : { condition: cleanCond };
    for (const k of keyForms(sampleName)) {
      if (!map.has(k)) map.set(k, norm);
    }
  };

  if (payload.design?.samples) {
    for (const s of payload.design.samples) {
      if (s.role === 'excluded') continue;
      register(s.sampleId, s.condition, s.unitId);
    }
  }
  if (payload.sampleMetadata) {
    for (const s of payload.sampleMetadata) {
      if (s.role === 'excluded' || s.qcPassed === false) continue;
      const unit = s.unitId ?? s.biologicalReplicateId ?? s.biological_replicate_id ?? s.donor;
      register(s.sampleId, s.condition, unit);
    }
  }
  if (payload.conditionAssignments) {
    for (const item of payload.conditionAssignments) {
      const unit = item.donor ?? item.biologicalReplicateId ?? item.unitId;
      register(item.sampleName, item.condition, unit);
    }
  }
  return map;
}

function isHeterogeneousRawHandoffTable(
  tbl: Pick<SuiteHandoffTable, 'columns'>,
  sourceApp?: string,
): boolean {
  if (sourceApp && sourceApp.trim().toLowerCase() === 'pstash') {
    return true;
  }
  const names = tbl.columns.map((c) => c.name.trim().toLowerCase());
  if (names.length < 2) return false;
  const hasCoord = names.some((n) => /\b(start|end|position|coord)\b/.test(n));
  const hasStrandOrLength = names.some((n) => /\b(strand|length|bp|gc|tm|mw)\b/.test(n));
  return hasCoord && hasStrandOrLength;
}

function lookupSampleAssignment(
  sampleName: string | undefined,
  lookup: Map<string, NormalizedAssignment>,
): NormalizedAssignment | undefined {
  if (!sampleName) return undefined;
  const trimmed = sampleName.trim();
  if (!trimmed) return undefined;
  return (
    lookup.get(trimmed) ??
    lookup.get(trimmed.toLowerCase()) ??
    lookup.get(stripSampleExtension(trimmed).toLowerCase())
  );
}

function detectBiologicalMode(
  payload: SuiteHandoffPayload,
  lookup: Map<string, NormalizedAssignment>,
): { mode: HandoffBiologicalMode; conditions: string[]; donors: string[] } {
  // Never upgrade non-statistical descriptor tables (`pStash` plasmid coords/strand)
  // or payloads explicitly marked `designEligible: false` into paired/SuperPlot Nested REML inference.
  if (
    payload.designEligible === false ||
    payload.sourceApp.trim().toLowerCase() === 'pstash' ||
    (payload.tables.length > 0 &&
      payload.tables.every((t) => isHeterogeneousRawHandoffTable(t, payload.sourceApp)))
  ) {
    return { mode: 'direct', conditions: [], donors: [] };
  }

  if (lookup.size === 0) {
    return { mode: 'direct', conditions: [], donors: [] };
  }

  const conditionSet = new Set<string>();
  const donorSet = new Set<string>();
  const matchedConditions = new Set<string>();
  const matchedDonors = new Set<string>();
  const condsPerDonor = new Map<string, Set<string>>();
  const primaryTblIdx = selectPrimaryTableIndex(payload.tables);
  const primaryTbl = payload.tables[primaryTblIdx];
  const obsPerDonorCond = new Map<string, number>();

  for (const val of lookup.values()) {
    conditionSet.add(val.condition);
    if (val.donor) donorSet.add(val.donor);
  }

  // Verify assignments match actual rows across payload tables
  for (const tbl of payload.tables) {
    if (tbl.kind === 'xy') continue;
    for (const rowTitle of tbl.rowTitles) {
      const hit = lookupSampleAssignment(rowTitle, lookup);
      if (hit) {
        matchedConditions.add(hit.condition);
        if (hit.donor) {
          matchedDonors.add(hit.donor);
          let set = condsPerDonor.get(hit.donor);
          if (!set) {
            set = new Set<string>();
            condsPerDonor.set(hit.donor, set);
          }
          set.add(hit.condition);
          if (tbl === primaryTbl) {
            const key = `${hit.donor}\u0000${hit.condition}`;
            obsPerDonorCond.set(key, (obsPerDonorCond.get(key) ?? 0) + 1);
          }
        }
      }
    }
  }

  const effectiveConditions = matchedConditions.size >= 2 ? [...matchedConditions] : [];
  const effectiveDonors = matchedDonors.size >= 2 ? [...matchedDonors] : [];

  let maxObsPerDonorCond = 0;
  for (const c of obsPerDonorCond.values()) {
    if (c > maxObsPerDonorCond) maxObsPerDonorCond = c;
  }
  let crossedDonorCount = 0;
  for (const conds of condsPerDonor.values()) {
    if (conds.size >= 2) crossedDonorCount += 1;
  }

  // Preserve cross-condition donor pairing whenever the same donors appear
  // in >= 2 conditions (even with technical replicates per donor×condition), unless the
  // study design explicitly declares unitVsCondition === 'nested'.
  const explicitNested = payload.design?.unitVsCondition === 'nested';
  if (
    effectiveConditions.length >= 2 &&
    effectiveDonors.length >= 2 &&
    (payload.design?.unitVsCondition === 'crossed' ||
      (!explicitNested && crossedDonorCount >= 2))
  ) {
    return {
      mode: 'paired_crossed',
      conditions: effectiveConditions,
      donors: effectiveDonors,
    };
  }

  if (
    effectiveConditions.length >= 2 &&
    effectiveDonors.length >= 2 &&
    (Boolean(payload.design) || maxObsPerDonorCond >= 2)
  ) {
    return {
      mode: 'superplot',
      conditions: effectiveConditions,
      donors: effectiveDonors,
    };
  }
  if (effectiveConditions.length >= 2) {
    return {
      mode: 'condition_grouped',
      conditions: effectiveConditions,
      donors: [...donorSet],
    };
  }
  return { mode: 'direct', conditions: [...conditionSet], donors: [...donorSet] };
}

function isPrimaryPercentParentTable(tbl: SuiteHandoffTable): boolean {
  const haystack = `${tbl.id} ${tbl.title} ${tbl.yTitle} ${tbl.yUnits ?? ''}`.toLowerCase();
  return /%\s*parent|pct[-_\s]?parent|percent|frequency|freq\b/.test(haystack);
}

function selectPrimaryTableIndex(tables: readonly SuiteHandoffTable[]): number {
  const idx = tables.findIndex(isPrimaryPercentParentTable);
  return idx >= 0 ? idx : 0;
}

function pickPrimaryPopulationColumn(tbl: SuiteHandoffTable): SuiteHandoffColumn {
  for (const col of tbl.columns) {
    if (col.values.some((v) => typeof v === 'number' && Number.isFinite(v))) {
      return col;
    }
  }
  return tbl.columns[0]!;
}

function buildTableDisplayName(tbl: SuiteHandoffTable, primaryCol?: SuiteHandoffColumn): string {
  const base = tbl.title.trim() || tbl.id;
  if (!primaryCol) return base;
  const colName = primaryCol.name.trim();
  if (!colName) return base;
  if (base.toLowerCase().includes(colName.toLowerCase())) return base;
  return `${base} — ${colName}`;
}

function buildNestedTableForHandoff(
  tbl: SuiteHandoffTable,
  tableId: string,
  primaryCol: SuiteHandoffColumn,
  lookup: Map<string, NormalizedAssignment>,
  conditionOrder: readonly string[],
  donorOrder: readonly string[],
): NestedTable {
  // condition -> donor -> values[]
  const bucket = new Map<string, Map<string, CellValue[]>>();
  for (const cond of conditionOrder) {
    bucket.set(cond, new Map<string, CellValue[]>());
  }

  const rowCount = Math.max(tbl.rowTitles.length, primaryCol.values.length);
  for (let r = 0; r < rowCount; r += 1) {
    const val = primaryCol.values[r] ?? null;
    if (val === null || !Number.isFinite(val)) continue;
    const sample = tbl.rowTitles[r];
    const assigned = lookupSampleAssignment(sample, lookup);
    if (!assigned) continue;

    let donorMap = bucket.get(assigned.condition);
    if (!donorMap) {
      donorMap = new Map<string, CellValue[]>();
      bucket.set(assigned.condition, donorMap);
    }
    const donorKey = assigned.donor ?? 'Unassigned';
    let vals = donorMap.get(donorKey);
    if (!vals) {
      vals = [];
      donorMap.set(donorKey, vals);
    }
    vals.push(val);
  }

  const usedGroupIds = new Set<string>();
  const usedRepIds = new Set<string>();
  const groups: NestedGroupColumn[] = [];

  for (const [condName, donorMap] of bucket.entries()) {
    const grpId = makeUniqueId(`grp-${slugifyId(condName, 'cond')}`, usedGroupIds);
    const orderedDonors: string[] = [];
    for (const d of donorOrder) {
      if (donorMap.has(d)) orderedDonors.push(d);
    }
    for (const d of donorMap.keys()) {
      if (!orderedDonors.includes(d)) orderedDonors.push(d);
    }

    const replicates: NestedBioReplicate[] = [];
    for (const donorName of orderedDonors) {
      const vals = donorMap.get(donorName) ?? [];
      if (vals.length === 0) continue;
      const repId = makeUniqueId(
        `${grpId}-${slugifyId(donorName, 'donor')}`,
        usedRepIds,
      );
      replicates.push({
        id: repId,
        name: donorName,
        batchId: donorName,
        values: vals,
      });
    }

    if (replicates.length > 0) {
      groups.push({
        id: grpId,
        name: condName,
        replicates,
      });
    }
  }

  return {
    id: tableId,
    name: buildTableDisplayName(tbl, primaryCol),
    kind: 'nested',
    groupFactorName: 'Condition',
    bioReplicateLabel: 'Donor',
    yTitle: tbl.yTitle,
    ...(tbl.yUnits ? { yUnits: tbl.yUnits } : {}),
    groups,
    exclusions: [],
    metadata: {
      handoffSourceTableId: tbl.id,
      handoffColumnId: primaryCol.id,
      handoffColumnName: primaryCol.name,
      handoffMode: 'superplot',
    },
  };
}

function buildConditionPivotedColumnTable(
  tbl: SuiteHandoffTable,
  tableId: string,
  primaryCol: SuiteHandoffColumn,
  lookup: Map<string, NormalizedAssignment>,
  conditionOrder: readonly string[],
): ColumnTable {
  const condValues = new Map<string, CellValue[]>();
  for (const cond of conditionOrder) {
    condValues.set(cond, []);
  }

  const rowCount = Math.max(tbl.rowTitles.length, primaryCol.values.length);
  for (let r = 0; r < rowCount; r += 1) {
    const val = primaryCol.values[r] ?? null;
    const sample = tbl.rowTitles[r];
    const assigned = lookupSampleAssignment(sample, lookup);
    if (!assigned) continue;
    let list = condValues.get(assigned.condition);
    if (!list) {
      list = [];
      condValues.set(assigned.condition, list);
    }
    list.push(val !== null && Number.isFinite(val) ? val : null);
  }

  const usedColIds = new Set<string>();
  const columns: NumericDataColumn[] = [];
  let maxRows = 0;

  for (const [condName, values] of condValues.entries()) {
    if (values.length === 0) continue;
    const colId = makeUniqueId(`col-${slugifyId(condName, 'cond')}`, usedColIds);
    columns.push({
      id: colId,
      name: condName,
      values,
    });
    if (values.length > maxRows) maxRows = values.length;
  }

  const rowTitles = Array.from({ length: maxRows }, (_, idx) => `Sample ${idx + 1}`);

  return {
    id: tableId,
    name: buildTableDisplayName(tbl, primaryCol),
    kind: 'column',
    yTitle: tbl.yTitle,
    ...(tbl.yUnits ? { yUnits: tbl.yUnits } : {}),
    rowTitles,
    columns,
    exclusions: [],
    metadata: {
      handoffSourceTableId: tbl.id,
      handoffColumnId: primaryCol.id,
      handoffColumnName: primaryCol.name,
      handoffMode: 'condition_grouped',
    },
  };
}

function buildAggregatedCrossedDesign(
  design: StudyDesign,
  activeDonors: readonly string[],
  conditionOrder: readonly string[],
  donorMap: Map<string, Map<string, number[]>>,
): StudyDesign {
  const sampleMetaByUnitCond = new Map<string, StudyDesign['samples'][number]>();
  for (const s of design.samples) {
    if (s.role === 'excluded') continue;
    const key = `${s.unitId}\u0000${s.condition}`;
    if (!sampleMetaByUnitCond.has(key)) {
      sampleMetaByUnitCond.set(key, s);
    }
  }

  const collapsedSamples: StudyDesign['samples'] = [];
  for (const donor of activeDonors) {
    const cm = donorMap.get(donor);
    if (!cm) continue;
    for (const condName of conditionOrder) {
      const vals = cm.get(condName);
      if (!vals || vals.length === 0) continue;
      const meta = sampleMetaByUnitCond.get(`${donor}\u0000${condName}`);
      collapsedSamples.push({
        sampleId: `${donor}__${condName}`,
        unitId: donor,
        condition: condName,
        ...(meta?.role ? { role: meta.role } : {}),
        ...(meta?.batch ? { batch: meta.batch } : {}),
        ...(meta?.cage ? { cage: meta.cage } : {}),
        ...(meta?.timepoint ? { timepoint: meta.timepoint } : {}),
      });
    }
  }

  return {
    schemaVersion: design.schemaVersion,
    experimentalUnit: design.experimentalUnit,
    unitVsCondition: 'crossed',
    source: design.source,
    samples: collapsedSamples,
  };
}

function buildCrossedPairedColumnTable(
  tbl: SuiteHandoffTable,
  tableId: string,
  primaryCol: SuiteHandoffColumn,
  lookup: Map<string, NormalizedAssignment>,
  conditionOrder: readonly string[],
  donorOrder: readonly string[],
  design?: StudyDesign,
): ColumnTable {
  // donor -> condition -> values[] (if multiple technical obs per donor×condition, average them to biological unit mean!)
  const donorMap = new Map<string, Map<string, number[]>>();
  const orderedDonors: string[] = [];
  for (const d of donorOrder) {
    donorMap.set(d, new Map());
    orderedDonors.push(d);
  }

  const rowCount = Math.max(tbl.rowTitles.length, primaryCol.values.length);
  for (let r = 0; r < rowCount; r += 1) {
    const val = primaryCol.values[r] ?? null;
    if (val === null || !Number.isFinite(val)) continue;
    const assigned = lookupSampleAssignment(tbl.rowTitles[r], lookup);
    if (!assigned?.donor) continue;
    let condMap = donorMap.get(assigned.donor);
    if (!condMap) {
      condMap = new Map();
      donorMap.set(assigned.donor, condMap);
      orderedDonors.push(assigned.donor);
    }
    let list = condMap.get(assigned.condition);
    if (!list) {
      list = [];
      condMap.set(assigned.condition, list);
    }
    list.push(val);
  }

  const activeDonors = orderedDonors.filter((d) => {
    const cm = donorMap.get(d);
    return cm && cm.size > 0;
  });

  let maxCellCount = 0;
  for (const d of activeDonors) {
    const cm = donorMap.get(d);
    if (!cm) continue;
    for (const condName of conditionOrder) {
      const len = cm.get(condName)?.length ?? 0;
      if (len > maxCellCount) maxCellCount = len;
    }
  }

  const designHadTechReps = Boolean(
    design?.samples.some((s) => Boolean(s.technicalRepOf)) ||
      (() => {
        if (!design) return false;
        const seen = new Set<string>();
        for (const s of design.samples) {
          if (s.role === 'excluded') continue;
          const k = `${s.unitId}\u0000${s.condition}`;
          if (seen.has(k)) return true;
          seen.add(k);
        }
        return false;
      })(),
  );
  const aggregatedTechReps = maxCellCount > 1 || designHadTechReps;

  const usedColIds = new Set<string>();
  const columns: NumericDataColumn[] = conditionOrder.map((condName) => {
    const colId = makeUniqueId(`col-${slugifyId(condName, 'cond')}`, usedColIds);
    const values: CellValue[] = activeDonors.map((d) => {
      const list = donorMap.get(d)?.get(condName);
      if (!list || list.length === 0) return null;
      if (list.length === 1) return list[0]!;
      return list.reduce((a, b) => a + b, 0) / list.length;
    });
    return {
      id: colId,
      name: condName,
      values,
    };
  });

  const effectiveDesign =
    design && aggregatedTechReps
      ? buildAggregatedCrossedDesign(design, activeDonors, conditionOrder, donorMap)
      : design;

  return {
    id: tableId,
    name: buildTableDisplayName(tbl, primaryCol),
    kind: 'column',
    matchedRows: true,
    yTitle: tbl.yTitle,
    ...(tbl.yUnits ? { yUnits: tbl.yUnits } : {}),
    rowTitles: activeDonors,
    columns,
    exclusions: [],
    ...(effectiveDesign ? { design: effectiveDesign } : {}),
    metadata: {
      handoffSourceTableId: tbl.id,
      handoffColumnId: primaryCol.id,
      handoffColumnName: primaryCol.name,
      handoffMode: 'paired_crossed',
      ...(aggregatedTechReps
        ? {
            technicalReplicatesAggregated: 'true',
            maxTechnicalReplicatesPerCell: String(Math.max(2, maxCellCount)),
            aggregationMethod: 'biological_unit_mean',
            aggregationWarning: `Aggregated up to ${Math.max(2, maxCellCount)} technical replicates per (${design?.experimentalUnit ?? 'donor'} x condition) cell to biological-unit means to preserve cross-condition donor pairing without pseudoreplication.`,
          }
        : {}),
    },
  };
}

function buildDirectXYTable(
  tbl: SuiteHandoffTable,
  tableId: string,
  design?: StudyDesign,
): XYTable {
  const usedSerIds = new Set<string>();
  const xVals: CellValue[] =
    tbl.xValues && tbl.xValues.length > 0
      ? tbl.xValues.map((v) => (v !== null && Number.isFinite(v) ? v : null))
      : Array.from(
          { length: Math.max(0, ...tbl.columns.map((c) => c.values.length)) },
          (_, i) => i,
        );
  const series = tbl.columns.map((col, idx) => ({
    id: makeUniqueId(slugifyId(col.id, `ser-${idx + 1}`), usedSerIds),
    name: col.name,
    subcolumns: [col.values.map((v) => (v !== null && Number.isFinite(v) ? v : null))],
  }));
  return {
    id: tableId,
    name: tbl.title,
    kind: 'xy',
    xTitle: tbl.xTitle ?? 'X',
    ...(tbl.xUnits ? { xUnits: tbl.xUnits } : {}),
    ...(tbl.xScale ? { xScale: tbl.xScale } : {}),
    xFormat: 'numbers',
    xValues: xVals,
    yTitle: tbl.yTitle,
    ...(tbl.yUnits ? { yUnits: tbl.yUnits } : {}),
    subcolumnFormat: 'replicates',
    subcolumnCount: 1,
    series,
    ...(tbl.rowTitles.length > 0 ? { rowTitles: [...tbl.rowTitles] } : {}),
    exclusions: [],
    ...(design ? { design } : {}),
    metadata: {
      handoffSourceTableId: tbl.id,
      handoffMode: 'direct',
    },
  };
}

function buildDirectColumnTable(
  tbl: SuiteHandoffTable,
  tableId: string,
  design?: StudyDesign,
): ColumnTable {
  const usedColIds = new Set<string>();
  const columns: NumericDataColumn[] = tbl.columns.map((col, idx) => {
    const baseId = slugifyId(col.id, `col-${idx + 1}`);
    const colId = makeUniqueId(baseId, usedColIds);
    return {
      id: colId,
      name: col.name,
      values: col.values.map((v) => (v !== null && Number.isFinite(v) ? v : null)),
    };
  });

  return {
    id: tableId,
    name: tbl.title,
    kind: 'column',
    yTitle: tbl.yTitle,
    ...(tbl.yUnits ? { yUnits: tbl.yUnits } : {}),
    rowTitles: [...tbl.rowTitles],
    columns,
    exclusions: [],
    ...(design ? { design } : {}),
    metadata: {
      handoffSourceTableId: tbl.id,
      handoffMode: 'direct',
    },
  };
}

function isHeterogeneousDescriptorTable(table: ColumnTable, sourceApp?: string): boolean {
  if (sourceApp && sourceApp.trim().toLowerCase() === 'pstash') {
    return true;
  }
  const names = table.columns.map((c) => c.name.trim().toLowerCase());
  if (names.length < 2) return false;
  const hasCoord = names.some((n) => /\b(start|end|position|coord)\b/.test(n));
  const hasStrandOrLength = names.some((n) => /\b(strand|length|bp|gc|tm|mw)\b/.test(n));
  return hasCoord && hasStrandOrLength;
}

function buildDefaultAnalysisForTable(
  table: DataTable,
  analysisId: string,
  biologicalMode: HandoffBiologicalMode,
  sourceApp?: string,
): AnalysisNode {
  if (table.kind === 'nested') {
    const groupCount = table.groups.length;
    const method = groupCount === 2 ? 'nested_t' : 'nested_one_way_anova';
    return {
      id: analysisId,
      name:
        method === 'nested_t'
          ? `Nested t-Test (REML) — ${table.name}`
          : `Nested 1-Way ANOVA (REML) — ${table.name}`,
      sourceId: table.id,
      spec: {
        kind: 'nested_model',
        method,
        ...(groupCount >= 3
          ? { postHoc: { method: 'tukey' as const, family: 'all_pairs' as const, alpha: 0.05 } }
          : {}),
        alpha: 0.05,
      },
      enabled: true,
    };
  }

  if (table.kind === 'column') {
    const colCount = table.columns.length;
    if (biologicalMode === 'paired_crossed' || table.matchedRows) {
      if (colCount === 2) {
        return {
          id: analysisId,
          name: `Paired t-Test — ${table.name}`,
          sourceId: table.id,
          spec: {
            kind: 'two_sample_test',
            method: 'paired_t',
            groupAId: table.columns[0]!.id,
            groupBId: table.columns[1]!.id,
            alpha: 0.05,
            tail: 'two_sided',
          },
          enabled: true,
        };
      }
      if (colCount >= 3) {
        return {
          id: analysisId,
          name: `1-Way RM ANOVA — ${table.name}`,
          sourceId: table.id,
          spec: {
            kind: 'one_way_anova',
            method: 'rm_one_way',
            sphericityCorrection: 'geisser_greenhouse',
            postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
            alpha: 0.05,
          },
          enabled: true,
        };
      }
    }
    if (biologicalMode === 'condition_grouped' || biologicalMode === 'superplot') {
      if (colCount === 2) {
        return {
          id: analysisId,
          name: `Welch's t-Test — ${table.name}`,
          sourceId: table.id,
          spec: {
            kind: 'two_sample_test',
            method: 'welch_t',
            groupAId: table.columns[0]!.id,
            groupBId: table.columns[1]!.id,
            alpha: 0.05,
            tail: 'two_sided',
          },
          enabled: true,
        };
      }
      if (colCount >= 3) {
        return {
          id: analysisId,
          name: `1-Way ANOVA + Tukey — ${table.name}`,
          sourceId: table.id,
          spec: {
            kind: 'one_way_anova',
            method: 'ordinary',
            postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
            alpha: 0.05,
          },
          enabled: true,
        };
      }
    } else if (!isHeterogeneousDescriptorTable(table, sourceApp)) {
      // Direct mode: 1-way ANOVA + Tukey when >= 3 columns, Welch's t-test when 2 columns, descriptive when 1 column
      // (Heterogeneous descriptor tables like plasmid Start/End/Length/Strand default to descriptive.)
      if (colCount >= 3) {
        return {
          id: analysisId,
          name: `1-Way ANOVA + Tukey — ${table.name}`,
          sourceId: table.id,
          spec: {
            kind: 'one_way_anova',
            method: 'ordinary',
            postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
            alpha: 0.05,
          },
          enabled: true,
        };
      }
      if (colCount === 2) {
        return {
          id: analysisId,
          name: `Descriptive & Welch's t-Test — ${table.name}`,
          sourceId: table.id,
          spec: {
            kind: 'two_sample_test',
            method: 'welch_t',
            groupAId: table.columns[0]!.id,
            groupBId: table.columns[1]!.id,
            alpha: 0.05,
            tail: 'two_sided',
          },
          enabled: true,
        };
      }
    }
  }

  return {
    id: analysisId,
    name: `Descriptive Statistics — ${table.name}`,
    sourceId: table.id,
    spec: {
      kind: 'descriptive',
      alpha: 0.05,
      ciLevel: 0.95,
    },
    enabled: true,
  };
}

function buildDefaultPlotForTable(
  table: DataTable,
  plotId: string,
  analysisId: string,
  biologicalMode: HandoffBiologicalMode,
  paletteOverride?: PaletteId,
): PlotSpec {
  const palette: PaletteId = paletteOverride ?? 'okabe_ito';
  const yTitle =
    table.kind === 'nested' || table.kind === 'column' || table.kind === 'xy'
      ? formatYAxisTitle(table.yTitle ?? '', table.yUnits)
      : '';

  if (table.kind === 'xy') {
    return createDefaultPlotSpec({
      id: plotId,
      name: table.name,
      title: table.name,
      sourceId: table.id,
      kind: 'xy',
      analysisIds: [analysisId],
      xTitle: formatYAxisTitle(table.xTitle ?? 'X', table.xUnits),
      yTitle,
      journalPreset: 'nature-1col',
      widthMm: 86,
      heightMm: 65,
      palette,
    });
  }

  if (table.kind === 'nested') {
    return createDefaultPlotSpec({
      id: plotId,
      name: `${table.name} SuperPlot`,
      title: table.name,
      sourceId: table.id,
      kind: 'superplot',
      representation: 'superplot',
      analysisIds: [analysisId],
      xTitle: 'Condition',
      yTitle,
      journalPreset: 'nature-1col',
      widthMm: 86,
      heightMm: 65,
      palette,
    });
  }

  return createDefaultPlotSpec({
    id: plotId,
    name: table.name,
    title: table.name,
    sourceId: table.id,
    kind: 'column',
    representation: biologicalMode === 'paired_crossed' ? 'before_after' : 'points_mean_sd',
    analysisIds: [analysisId],
    xTitle: biologicalMode === 'direct' ? 'Population' : 'Condition',
    yTitle,
    journalPreset: 'nature-1col',
    widthMm: 86,
    heightMm: 65,
    palette,
  });
}

function buildTwoPanelNatureLayout(studyTitle: string, plots: readonly PlotSpec[]) {
  const panelWidth = 86;
  const panelHeight = 65;
  const colsPerRow = 2;
  const rows = Math.ceil(plots.length / colsPerRow);
  const topMargin = 5;
  const rowGap = 4;
  const bottomMargin = 6;
  const totalHeight = topMargin + rows * panelHeight + (rows - 1) * rowGap + bottomMargin;

  const layout = createDefaultLayoutSpec({
    id: 'layout-handoff-fig1',
    name: `${studyTitle} — Figure 1`,
    journalPreset: 'nature-2col',
    widthMm: 183,
    heightMm: totalHeight,
  });

  plots.forEach((plot, idx) => {
    const colIdx = idx % colsPerRow;
    const rowIdx = Math.floor(idx / colsPerRow);
    const xMm = colIdx === 0 ? 4 : 93;
    const yMm = topMargin + rowIdx * (panelHeight + rowGap);
    layout.panels.push({
      id: `panel-${String.fromCharCode(97 + (idx % 26))}${idx >= 26 ? Math.floor(idx / 26) : ''}`,
      plotId: plot.id,
      xMm,
      yMm,
      widthMm: panelWidth,
      heightMm: panelHeight,
    });
  });

  return layout;
}

interface GeneratedTableBundle {
  sourceTableId: string;
  sourceColumnId?: string;
  table: DataTable;
  analysis: AnalysisNode;
  plot: PlotSpec;
}

function buildIncomingBundles(
  payload: SuiteHandoffPayload,
  lookup: Map<string, NormalizedAssignment>,
  biologicalMode: HandoffBiologicalMode,
  conditions: readonly string[],
  donors: readonly string[],
): GeneratedTableBundle[] {
  const usedTableIds = new Set<string>();
  const usedAnalysisIds = new Set<string>();
  const usedPlotIds = new Set<string>();
  const bundles: GeneratedTableBundle[] = [];

  const paletteOverride = normalizePaletteId(payload.styleContract?.paletteId);
  for (let idx = 0; idx < payload.tables.length; idx += 1) {
    const srcTbl = payload.tables[idx]!;
    const slug = slugifyId(srcTbl.id, `table-${idx + 1}`);

    if (srcTbl.kind === 'xy') {
      const tableId = makeUniqueId(`tbl-handoff-${slug}`, usedTableIds);
      const analysisId = makeUniqueId(`an-handoff-${slug}`, usedAnalysisIds);
      const plotId = makeUniqueId(`plot-handoff-${slug}`, usedPlotIds);
      const table = buildDirectXYTable(srcTbl, tableId, payload.design);
      const analysis = buildDefaultAnalysisForTable(table, analysisId, 'direct', payload.sourceApp);
      const plot = buildDefaultPlotForTable(table, plotId, analysisId, 'direct', paletteOverride);
      bundles.push({ sourceTableId: srcTbl.id, table, analysis, plot });
      continue;
    }

    if (biologicalMode === 'paired_crossed') {
      const primaryCol = pickPrimaryPopulationColumn(srcTbl);
      const orderedCols: SuiteHandoffColumn[] = [
        primaryCol,
        ...srcTbl.columns.filter((c) => c !== primaryCol),
      ];
      orderedCols.forEach((col, cIdx) => {
        const suffix =
          cIdx === 0 ? '' : `-${slugifyId(col.id || col.name, `col-${cIdx + 1}`)}`;
        const tableId = makeUniqueId(`tbl-handoff-${slug}${suffix}`, usedTableIds);
        const analysisId = makeUniqueId(`an-handoff-${slug}${suffix}`, usedAnalysisIds);
        const plotId = makeUniqueId(`plot-handoff-${slug}${suffix}`, usedPlotIds);
        const table = buildCrossedPairedColumnTable(
          srcTbl,
          tableId,
          col,
          lookup,
          conditions,
          donors,
          payload.design,
        );
        const analysis = buildDefaultAnalysisForTable(table, analysisId, biologicalMode, payload.sourceApp);
        const plot = buildDefaultPlotForTable(table, plotId, analysisId, biologicalMode, paletteOverride);
        bundles.push({
          sourceTableId: srcTbl.id,
          sourceColumnId: col.id,
          table,
          analysis,
          plot,
        });
      });
      continue;
    }

    if (biologicalMode === 'condition_grouped') {
      // Preserve ALL population columns (primary first, followed by secondary columns)
      const primaryCol = pickPrimaryPopulationColumn(srcTbl);
      const orderedCols: SuiteHandoffColumn[] = [
        primaryCol,
        ...srcTbl.columns.filter((c) => c !== primaryCol),
      ];
      orderedCols.forEach((col, cIdx) => {
        const suffix =
          cIdx === 0 ? '' : `-${slugifyId(col.id || col.name, `col-${cIdx + 1}`)}`;
        const tableId = makeUniqueId(`tbl-handoff-${slug}${suffix}`, usedTableIds);
        const analysisId = makeUniqueId(`an-handoff-${slug}${suffix}`, usedAnalysisIds);
        const plotId = makeUniqueId(`plot-handoff-${slug}${suffix}`, usedPlotIds);
        const table = buildConditionPivotedColumnTable(
          srcTbl,
          tableId,
          col,
          lookup,
          conditions,
        );
        if (payload.design) table.design = payload.design;
        const analysis = buildDefaultAnalysisForTable(table, analysisId, biologicalMode, payload.sourceApp);
        const plot = buildDefaultPlotForTable(table, plotId, analysisId, biologicalMode, paletteOverride);
        bundles.push({
          sourceTableId: srcTbl.id,
          sourceColumnId: col.id,
          table,
          analysis,
          plot,
        });
      });
      continue;
    }

    if (biologicalMode === 'superplot') {
      // P0-SC-11-3: Preserve ALL population columns across ALL tables (both primary % Parent
      // and secondary metric tables like MFI) as NestedTables + SuperPlots + Nested REML
      // so secondary columns are never dropped and secondary tables never pseudoreplicate.
      const primaryCol = pickPrimaryPopulationColumn(srcTbl);
      const orderedCols: SuiteHandoffColumn[] = [
        primaryCol,
        ...srcTbl.columns.filter((c) => c !== primaryCol),
      ];
      orderedCols.forEach((col, cIdx) => {
        const suffix =
          cIdx === 0 ? '' : `-${slugifyId(col.id || col.name, `col-${cIdx + 1}`)}`;
        const colTableId = makeUniqueId(`tbl-handoff-${slug}${suffix}`, usedTableIds);
        const colAnId = makeUniqueId(`an-handoff-${slug}${suffix}`, usedAnalysisIds);
        const colPlotId = makeUniqueId(`plot-handoff-${slug}${suffix}`, usedPlotIds);
        const nestedTable = buildNestedTableForHandoff(
          srcTbl,
          colTableId,
          col,
          lookup,
          conditions,
          donors,
        );
        if (payload.design) nestedTable.design = payload.design;
        const nestedAnalysis = buildDefaultAnalysisForTable(
          nestedTable,
          colAnId,
          biologicalMode,
          payload.sourceApp,
        );
        const nestedPlot = buildDefaultPlotForTable(
          nestedTable,
          colPlotId,
          colAnId,
          biologicalMode,
          paletteOverride,
        );
        bundles.push({
          sourceTableId: srcTbl.id,
          sourceColumnId: col.id,
          table: nestedTable,
          analysis: nestedAnalysis,
          plot: nestedPlot,
        });
      });
      continue;
    }

    const tableId = makeUniqueId(`tbl-handoff-${slug}`, usedTableIds);
    const analysisId = makeUniqueId(`an-handoff-${slug}`, usedAnalysisIds);
    const plotId = makeUniqueId(`plot-handoff-${slug}`, usedPlotIds);
    const table = buildDirectColumnTable(srcTbl, tableId, payload.design);
    const analysis = buildDefaultAnalysisForTable(table, analysisId, biologicalMode, payload.sourceApp);
    const plot = buildDefaultPlotForTable(table, plotId, analysisId, biologicalMode, paletteOverride);
    bundles.push({
      sourceTableId: srcTbl.id,
      table,
      analysis,
      plot,
    });
  }

  return bundles;
}

/**
 * Rebind or update analyses and plots referencing `mergedTable` after an in-place re-sync
 * when the table archetype (e.g. `column` <-> `nested`), group count, or column IDs changed.
 * Preserves all user plot customizations (palette, title, axes, brackets, annotations, styles).
 */
function rebindWorkspaceNodesForMergedTable(
  ws: SigCurveWorkspace,
  prevTable: DataTable,
  mergedTable: DataTable,
  biologicalMode: HandoffBiologicalMode,
  defaultPlot: PlotSpec,
): void {
  const kindChanged = prevTable.kind !== mergedTable.kind;

  // 1. Rebind analyses targeting mergedTable
  for (let i = 0; i < ws.analyses.length; i += 1) {
    const an = ws.analyses[i]!;
    if (an.sourceId !== mergedTable.id) continue;

    if (mergedTable.kind === 'nested') {
      const nGroups = mergedTable.groups.length;
      if (kindChanged || an.spec.kind !== 'nested_model') {
        const rebuilt = buildDefaultAnalysisForTable(mergedTable, an.id, biologicalMode);
        ws.analyses[i] = { ...an, name: rebuilt.name, spec: rebuilt.spec };
      } else if (an.spec.kind === 'nested_model') {
        if (nGroups === 2 && an.spec.method === 'nested_one_way_anova') {
          const { postHoc: _omit, ...restSpec } = an.spec;
          ws.analyses[i] = {
            ...an,
            spec: { ...restSpec, method: 'nested_t' },
          };
        } else if (nGroups >= 3 && an.spec.method === 'nested_t') {
          ws.analyses[i] = {
            ...an,
            spec: {
              ...an.spec,
              method: 'nested_one_way_anova',
              postHoc: an.spec.postHoc ?? { method: 'tukey', family: 'all_pairs', alpha: an.spec.alpha ?? 0.05 },
            },
          };
        }
      }
      continue;
    }

    if (mergedTable.kind === 'column') {
      const validColIds = new Set(mergedTable.columns.map((c) => c.id));
      const nCols = mergedTable.columns.length;
      if (kindChanged && an.spec.kind === 'nested_model') {
        const rebuilt = buildDefaultAnalysisForTable(mergedTable, an.id, biologicalMode);
        ws.analyses[i] = { ...an, name: rebuilt.name, spec: rebuilt.spec };
      } else if (an.spec.kind === 'two_sample_test') {
        const aValid = Boolean(an.spec.groupAId && validColIds.has(an.spec.groupAId));
        const bValid = Boolean(an.spec.groupBId && validColIds.has(an.spec.groupBId));
        const wantsPaired = biologicalMode === 'paired_crossed' || mergedTable.matchedRows === true;
        if (nCols === 2) {
          const nextMethod = wantsPaired && an.spec.method === 'welch_t' ? 'paired_t' : an.spec.method;
          if (!aValid || !bValid || an.spec.groupAId === an.spec.groupBId || nextMethod !== an.spec.method) {
            ws.analyses[i] = {
              ...an,
              spec: {
                ...an.spec,
                method: nextMethod,
                groupAId: aValid ? an.spec.groupAId : mergedTable.columns[0]!.id,
                groupBId: bValid && an.spec.groupBId !== (aValid ? an.spec.groupAId : mergedTable.columns[0]!.id)
                  ? an.spec.groupBId
                  : mergedTable.columns[1]!.id,
              },
            };
          }
        } else if (!aValid || !bValid || nCols < 2) {
          const rebuilt = buildDefaultAnalysisForTable(mergedTable, an.id, biologicalMode);
          ws.analyses[i] = { ...an, name: rebuilt.name, spec: rebuilt.spec };
        }
      } else if (an.spec.kind === 'one_way_anova') {
        if (nCols < 3) {
          const rebuilt = buildDefaultAnalysisForTable(mergedTable, an.id, biologicalMode);
          ws.analyses[i] = { ...an, name: rebuilt.name, spec: rebuilt.spec };
        } else {
          let nextSpec = an.spec;
          if (nextSpec.columnIds && nextSpec.columnIds.some((id) => !validColIds.has(id))) {
            const filtered = nextSpec.columnIds.filter((id) => validColIds.has(id));
            nextSpec = {
              ...nextSpec,
              columnIds: filtered.length >= 2 ? filtered : undefined,
            };
          }
          if (nextSpec.postHoc?.controlGroupId && !validColIds.has(nextSpec.postHoc.controlGroupId)) {
            nextSpec = {
              ...nextSpec,
              postHoc: { ...nextSpec.postHoc, controlGroupId: mergedTable.columns[0]!.id },
            };
          }
          if (nextSpec !== an.spec) {
            ws.analyses[i] = { ...an, spec: nextSpec };
          }
        }
      }
    }
  }

  // 2. Rebind plots targeting mergedTable when archetype changed (preserving user styles!)
  if (kindChanged) {
    for (let i = 0; i < ws.plots.length; i += 1) {
      const plot = ws.plots[i]!;
      if (plot.sourceId !== mergedTable.id) continue;

      if (mergedTable.kind === 'nested' && plot.kind !== 'superplot') {
        ws.plots[i] = {
          ...plot,
          kind: 'superplot',
          representation: 'superplot',
          superplot: plot.superplot ?? defaultPlot.superplot,
        };
      } else if (mergedTable.kind === 'column' && plot.kind === 'superplot') {
        const { superplot: _omit, ...restPlot } = plot;
        ws.plots[i] = {
          ...restPlot,
          kind: 'column',
          representation: 'points_mean_sd',
        };
      }
    }
  }
}

/**
 * Extract deduplicated lowercase 64-hex upstream `rawInputSha256s` recorded in workspace
 * handoff metadata so 3-studio hops (`FlowCyto`/`pStash` -> `SigCurve` -> `FigSmith`)
 * preserve the end-to-end cryptographic provenance chain.
 */
export function extractWorkspaceRawInputSha256s(
  metadata?: Readonly<Record<string, unknown>> | null,
): string[] {
  if (!metadata) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: unknown) => {
    if (typeof raw !== 'string' || !raw) return;
    for (const part of raw.split(',')) {
      const clean = part.trim().toLowerCase();
      if (SHA256_RE.test(clean) && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  };
  add(metadata.suiteHandoffRawInputSha256s);
  add(metadata.suiteHandoffSourceSha256);
  return out;
}

function buildHandoffMetadata(
  payload: SuiteHandoffPayload,
  biologicalMode: HandoffBiologicalMode,
  syncedAt: string,
): Record<string, string> {
  const rawInputSet = new Set<string>();
  for (const h of payload.provenance?.rawInputSha256s ?? []) {
    const clean = h.trim().toLowerCase();
    if (SHA256_RE.test(clean)) rawInputSet.add(clean);
  }
  const sourceSha = (payload.provenance?.sourceSha256 ?? payload.provenance?.sha256)?.trim().toLowerCase();
  const validSourceSha = sourceSha && SHA256_RE.test(sourceSha) ? sourceSha : undefined;
  const rawInputList = [...rawInputSet];

  return {
    suiteHandoffProtocol: payload.protocol,
    suiteHandoffId: payload.handoffId,
    suiteHandoffSourceApp: payload.sourceApp,
    ...(payload.sourceVersion ? { suiteHandoffSourceVersion: payload.sourceVersion } : {}),
    suiteHandoffLastSyncedAt: syncedAt,
    suiteHandoffStudyTitle: payload.studyTitle,
    suiteHandoffMode: biologicalMode,
    ...(payload.metricChannel ? { suiteHandoffMetricChannel: payload.metricChannel } : {}),
    ...(payload.provenance?.recipeSha256
      ? { suiteHandoffRecipeSha256: payload.provenance.recipeSha256 }
      : {}),
    ...(payload.provenance?.sourceUri
      ? { suiteHandoffSourceUri: payload.provenance.sourceUri }
      : {}),
    ...(validSourceSha ? { suiteHandoffSourceSha256: validSourceSha } : {}),
    ...(rawInputList.length > 0 ? { suiteHandoffRawInputSha256s: rawInputList.join(',') } : {}),
  };
}

function buildHandoffNote(
  payload: SuiteHandoffPayload,
  biologicalMode: HandoffBiologicalMode,
  syncedAt: string,
): WorkspaceNote {
  const assetSummary =
    payload.visualAssets && payload.visualAssets.length > 0
      ? ` Attached visual assets: ${payload.visualAssets.map((a) => `${a.label} (${a.payloadContract})`).join(', ')}.`
      : '';
  return {
    id: HANDOFF_NOTE_ID,
    title: `Live Handoff: ${payload.sourceApp}`,
    body: `Linked to ${payload.sourceApp}${payload.sourceVersion ? ` v${payload.sourceVersion}` : ''} study "${payload.studyTitle}" (protocol: ${payload.protocol}, mode: ${biologicalMode}). Last synced at ${syncedAt}.${assetSummary}`,
    constants: {
      protocol: payload.protocol,
      handoffId: payload.handoffId,
      sourceApp: payload.sourceApp,
      ...(payload.sourceVersion ? { sourceVersion: payload.sourceVersion } : {}),
      lastSyncedAt: syncedAt,
      studyTitle: payload.studyTitle,
      mode: biologicalMode,
      ...(payload.metricChannel ? { metricChannel: payload.metricChannel } : {}),
      ...(payload.provenance?.recipeSha256 ? { recipeSha256: payload.provenance.recipeSha256 } : {}),
      ...(payload.provenance?.sourceUri ? { sourceUri: payload.provenance.sourceUri } : {}),
    },
  };
}

function cloneWorkspace(ws: SigCurveWorkspace): SigCurveWorkspace {
  return JSON.parse(JSON.stringify(ws)) as SigCurveWorkspace;
}

/**
 * Merge updated data into an existing table in place while preserving existing IDs
 * (table ID, matching column/group/replicate IDs, exclusions, notes) so all user
 * plot styles, seriesStyles, brackets, annotations, and analyses remain seamlessly bound.
 */
function mergeTableInPlace(existing: DataTable, incoming: DataTable): DataTable {
  if (existing.kind === 'column' && incoming.kind === 'column') {
    const existingById = new Map(existing.columns.map((c) => [c.id, c]));
    const existingByName = new Map(
      existing.columns.map((c) => [c.name.trim().toLowerCase(), c]),
    );
    const usedColIds = new Set<string>();

    const mergedColumns: NumericDataColumn[] = incoming.columns.map((inCol) => {
      const prev =
        existingById.get(inCol.id) ??
        existingByName.get(inCol.name.trim().toLowerCase());
      const resolvedId = makeUniqueId(prev ? prev.id : inCol.id, usedColIds);
      return {
        ...(prev?.color ? { color: prev.color } : {}),
        id: resolvedId,
        name: inCol.name,
        values: [...inCol.values],
      };
    });

    return {
      ...existing,
      ...(incoming.matchedRows !== undefined ? { matchedRows: incoming.matchedRows } : {}),
      ...(incoming.design ? { design: incoming.design } : {}),
      yTitle: incoming.yTitle ?? existing.yTitle,
      ...(incoming.yUnits !== undefined ? { yUnits: incoming.yUnits } : {}),
      rowTitles: incoming.rowTitles ? [...incoming.rowTitles] : existing.rowTitles,
      columns: mergedColumns,
      metadata: {
        ...(existing.metadata ?? {}),
        ...(incoming.metadata ?? {}),
      },
    };
  }

  if (existing.kind === 'nested' && incoming.kind === 'nested') {
    const existingGrpById = new Map(existing.groups.map((g) => [g.id, g]));
    const existingGrpByName = new Map(
      existing.groups.map((g) => [g.name.trim().toLowerCase(), g]),
    );
    const usedGrpIds = new Set<string>();
    const usedRepIds = new Set<string>();

    const mergedGroups: NestedGroupColumn[] = incoming.groups.map((inGrp) => {
      const prevGrp =
        existingGrpById.get(inGrp.id) ??
        existingGrpByName.get(inGrp.name.trim().toLowerCase());
      const resolvedGrpId = makeUniqueId(prevGrp ? prevGrp.id : inGrp.id, usedGrpIds);

      const prevRepById = new Map((prevGrp?.replicates ?? []).map((r) => [r.id, r]));
      const prevRepByName = new Map(
        (prevGrp?.replicates ?? []).map((r) => [r.name.trim().toLowerCase(), r]),
      );

      const mergedReps: NestedBioReplicate[] = inGrp.replicates.map((inRep) => {
        const prevRep =
          prevRepById.get(inRep.id) ??
          prevRepByName.get(inRep.name.trim().toLowerCase());
        const resolvedRepId = makeUniqueId(prevRep ? prevRep.id : inRep.id, usedRepIds);
        return {
          id: resolvedRepId,
          name: inRep.name,
          ...(inRep.batchId ? { batchId: inRep.batchId } : {}),
          values: [...inRep.values],
        };
      });

      return {
        ...(prevGrp?.color ? { color: prevGrp.color } : {}),
        id: resolvedGrpId,
        name: inGrp.name,
        replicates: mergedReps,
      };
    });

    return {
      ...existing,
      yTitle: incoming.yTitle ?? existing.yTitle,
      ...(incoming.yUnits !== undefined ? { yUnits: incoming.yUnits } : {}),
      groups: mergedGroups,
      metadata: {
        ...(existing.metadata ?? {}),
        ...(incoming.metadata ?? {}),
      },
    };
  }

  // Fallback if table archetype changed between syncs: preserve table ID & exclusions
  return {
    ...incoming,
    id: existing.id,
    exclusions: existing.exclusions,
    ...(existing.notes ? { notes: existing.notes } : {}),
    metadata: {
      ...(existing.metadata ?? {}),
      ...(incoming.metadata ?? {}),
    },
  };
}

/**
 * Import a validated `sigcurve-handoff-v1` payload into a publication-ready
 * `SigCurveWorkspace`, OR update an existing workspace in place when its
 * linked `handoffId` matches `payload.handoffId`.
 */
export function importSuiteHandoffToWorkspace(
  payload: SuiteHandoffPayload,
  existingWorkspace?: SigCurveWorkspace,
): ImportSuiteHandoffResult {
  const validated = SuiteHandoffPayloadSchema.parse(payload);
  const syncedAt = validated.sentAt || new Date().toISOString();

  const existingMeta = getWorkspaceHandoffMeta(existingWorkspace);
  const shouldUpdateInPlace =
    existingWorkspace !== undefined &&
    existingMeta !== null &&
    existingMeta.handoffId === validated.handoffId;

  const lookup = buildAssignmentLookup(validated);
  const { mode: biologicalMode, conditions, donors } = detectBiologicalMode(validated, lookup);
  const bundles = buildIncomingBundles(
    validated,
    lookup,
    biologicalMode,
    conditions,
    donors,
  );

  if (shouldUpdateInPlace) {
    const nextWs = cloneWorkspace(existingWorkspace);
    delete nextWs.computedSnapshot;
    nextWs.updatedAt = syncedAt;

    let updatedTablesCount = 0;
    let addedTablesCount = 0;
    const matchedIndices = new Set<number>();

    for (const bundle of bundles) {
      let matchIdx = -1;
      if (bundle.sourceColumnId !== undefined) {
        matchIdx = nextWs.tables.findIndex(
          (t, i) =>
            !matchedIndices.has(i) &&
            t.metadata?.handoffSourceTableId === bundle.sourceTableId &&
            t.metadata?.handoffColumnId === bundle.sourceColumnId,
        );
      }
      if (matchIdx < 0) {
        matchIdx = nextWs.tables.findIndex(
          (t, i) =>
            !matchedIndices.has(i) &&
            ((t.metadata?.handoffSourceTableId === bundle.sourceTableId &&
              (t.metadata?.handoffColumnId === undefined || bundle.sourceColumnId === undefined)) ||
              t.id === bundle.table.id),
        );
      }

      if (matchIdx >= 0) {
        matchedIndices.add(matchIdx);
        const currentTable = nextWs.tables[matchIdx]!;
        const mergedTable = mergeTableInPlace(currentTable, bundle.table);
        nextWs.tables[matchIdx] = mergedTable;
        rebindWorkspaceNodesForMergedTable(
          nextWs,
          currentTable,
          mergedTable,
          biologicalMode,
          bundle.plot,
        );
        updatedTablesCount += 1;
      } else {
        // Brand-new table arrived on re-sync: append without altering existing plots/layouts
        const existingTableIds = new Set(nextWs.tables.map((t) => t.id));
        const existingAnIds = new Set(nextWs.analyses.map((a) => a.id));
        const existingPlotIds = new Set(nextWs.plots.map((p) => p.id));

        const newTableId = makeUniqueId(bundle.table.id, existingTableIds);
        const newAnId = makeUniqueId(bundle.analysis.id, existingAnIds);
        const newPlotId = makeUniqueId(bundle.plot.id, existingPlotIds);

        nextWs.tables.push({ ...bundle.table, id: newTableId });
        nextWs.analyses.push({ ...bundle.analysis, id: newAnId, sourceId: newTableId });
        nextWs.plots.push({
          ...bundle.plot,
          id: newPlotId,
          sourceId: newTableId,
          analysisIds: [newAnId],
        });
        addedTablesCount += 1;
      }
    }

    nextWs.metadata = {
      ...(nextWs.metadata ?? {}),
      ...buildHandoffMetadata(validated, biologicalMode, syncedAt),
    };

    const handoffNote = buildHandoffNote(validated, biologicalMode, syncedAt);
    const existingNotes = nextWs.notes ? [...nextWs.notes] : [];
    const noteIdx = existingNotes.findIndex((n) => n.id === HANDOFF_NOTE_ID);
    if (noteIdx >= 0) {
      existingNotes[noteIdx] = handoffNote;
    } else {
      existingNotes.push(handoffNote);
    }
    nextWs.notes = existingNotes;

    nextWs.provenance.push({
      id: `prov-handoff-sync-${nextWs.provenance.length + 1}`,
      timestamp: syncedAt,
      actor: 'importer',
      action: 'suite_handoff_sync',
      summary: `Synced live update from ${validated.sourceApp} (${updatedTablesCount} updated${addedTablesCount > 0 ? `, ${addedTablesCount} added` : ''}; plot styles preserved)`,
      details: {
        protocol: validated.protocol,
        handoffId: validated.handoffId,
        sourceApp: validated.sourceApp,
        biologicalMode,
      },
    });

    return {
      workspace: nextWs,
      mode: 'updated',
      biologicalMode,
      handoffId: validated.handoffId,
      sourceApp: validated.sourceApp,
      summary: `Synced live from ${validated.sourceApp} (${updatedTablesCount} table${updatedTablesCount === 1 ? '' : 's'} updated, plot styles preserved)`,
      tablesCount: nextWs.tables.length,
      plotsCount: nextWs.plots.length,
    };
  }

  // Fresh import (`mode: 'created'`)
  const ws = createEmptyWorkspace({
    id: `ws-handoff-${slugifyId(validated.handoffId, 'study')}`,
    name: validated.studyTitle,
    description: `Live handoff from ${validated.sourceApp}${validated.sourceVersion ? ` v${validated.sourceVersion}` : ''}${validated.metricChannel ? ` (${validated.metricChannel})` : ''}.`,
    now: syncedAt,
  });

  for (const bundle of bundles) {
    ws.tables.push(bundle.table);
    ws.analyses.push(bundle.analysis);
    ws.plots.push(bundle.plot);
  }

  if (ws.plots.length >= 2) {
    ws.layouts.push(buildTwoPanelNatureLayout(validated.studyTitle, ws.plots));
  }

  ws.metadata = {
    ...(ws.metadata ?? {}),
    ...buildHandoffMetadata(validated, biologicalMode, syncedAt),
  };
  ws.notes = [buildHandoffNote(validated, biologicalMode, syncedAt)];

  const modeLabel =
    biologicalMode === 'superplot'
      ? 'SuperPlot + Nested REML'
      : biologicalMode === 'paired_crossed'
        ? 'Paired Crossed Donors'
        : biologicalMode === 'condition_grouped'
          ? 'Condition-Grouped'
          : 'Direct Populations';

  ws.provenance.push({
    id: 'prov-handoff-import',
    timestamp: syncedAt,
    actor: 'importer',
    action: 'suite_handoff_import',
    summary: `Imported ${ws.tables.length} table${ws.tables.length === 1 ? '' : 's'} from ${validated.sourceApp} (${modeLabel})`,
    details: {
      protocol: validated.protocol,
      handoffId: validated.handoffId,
      sourceApp: validated.sourceApp,
      biologicalMode,
      ...(validated.provenance ? { provenance: validated.provenance } : {}),
    },
  });

  return {
    workspace: ws,
    mode: 'created',
    biologicalMode,
    handoffId: validated.handoffId,
    sourceApp: validated.sourceApp,
    summary: `Received live handoff from ${validated.sourceApp} — ${ws.tables.length} table${ws.tables.length === 1 ? '' : 's'} plotted (${modeLabel})`,
    tablesCount: ws.tables.length,
    plotsCount: ws.plots.length,
  };
}

/**
 * Build a strictly validated `osi-handoff-v2` Vault envelope (`<Vault>/Handoff/<uuid>/envelope.json`)
 * with zero absolute paths, open app slugs, closed payload contracts, and SHA-256 provenance.
 */
export function buildOsiHandoffV2Envelope(
  input: Omit<OsiHandoffV2Envelope, 'schemaVersion' | 'createdAtIso' | 'artifactId'> & {
    artifactId?: string;
    createdAtIso?: string;
  },
): OsiHandoffV2Envelope {
  return OsiHandoffV2EnvelopeSchema.parse({
    ...input,
    label: input.label ?? '',
    artifactId: input.artifactId ?? generateOsiUuidV7(),
    schemaVersion: OSI_HANDOFF_V2_PROTOCOL,
    createdAtIso: input.createdAtIso ?? new Date().toISOString(),
  });
}

// ---------------------------------------------------------------------------
// Native `osi.table/1` (OsiTableV1Document) Adapter -> SuiteHandoffPayload
// ---------------------------------------------------------------------------

export const OSI_TABLE_V1_CONTRACT = 'osi.table/1' as const;

const OsiTableV1ColumnSpecSchema = z.union([
  z.string().min(1).max(200),
  z
    .object({
      name: z.string().min(1).max(200),
      type: z.string().max(32).optional(),
      unit: z.string().max(64).nullable().optional(),
      nullable: z.boolean().optional(),
    })
    .passthrough(),
]);

export const OsiTableV1DocumentSchema = z
  .object({
    schemaVersion: z.enum([OSI_TABLE_V1_CONTRACT, 'osi.table.measurements/1']),
    sourceApp: z.string().min(1).max(64).optional(),
    sourceVersion: z.string().max(64).optional(),
    handoffId: z.string().min(1).max(128).optional(),
    sentAt: z.string().max(64).optional(),
    createdAtIso: z.string().max(64).optional(),
    studyTitle: z.string().min(1).max(200).optional(),
    title: z.string().min(1).max(200).optional(),
    label: z.string().min(1).max(200).optional(),
    metricChannel: z.string().max(128).optional(),
    design: z.unknown().optional(),
    styleContract: SuiteHandoffStyleContractSchema.optional(),
    provenance: OsiHandoffV2ProvenanceSchema.optional(),
    columns: z.array(OsiTableV1ColumnSpecSchema).max(MAX_HANDOFF_COLS).optional(),
    rows: z.array(z.union([z.record(z.unknown()), z.array(z.unknown())])).max(MAX_HANDOFF_ROWS * 16).optional(),
    sigcurveTables: z.array(SuiteHandoffTableSchema).max(MAX_HANDOFF_TABLES).optional(),
  })
  .passthrough();

export type OsiTableV1Document = z.infer<typeof OsiTableV1DocumentSchema>;

function asFiniteNumberOrNull(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asNonEmptyString(v: unknown): string | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t.length > 0 ? t : undefined;
}

function normalizeOsiTableColKey(name: string): string {
  return name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toLowerCase();
}

const OSI_TABLE_META_COL_NAMES = new Set([
  'sample_id',
  'raw_sample_id',
  'sample_name',
  'sample',
  'unit_id',
  'biological_replicate_id',
  'bio_rep',
  'donor',
  'donor_id',
  'subject',
  'subject_id',
  'patient',
  'patient_id',
  'mouse',
  'mouse_id',
  'animal',
  'animal_id',
  'condition',
  'group',
  'treatment',
  'arm',
  'cohort',
  'role',
  'batch',
  'cage',
  'timepoint',
  'time_point',
  'well',
  'technical_rep_of',
  'technical_replicate_id',
  'tech_rep',
  'qc_passed',
  'gate_id',
  'population',
  'gate_name',
  'gatename',
  'parent_id',
  'estimable',
  'mask_digest',
  'id',
  'row',
  'label',
  'name',
  'roi',
  'roi_id',
  'lane',
  'lane_id',
  'band',
  'band_id',
  'file',
  'filename',
  'file_name',
]);

/**
 * Inspect a parsed JSON value and convert a canonical `osi.table/1` document
 * (or a flat `osi-handoff-v2` CLI wrapper containing `{ table: { schemaVersion: 'osi.table/1' } }`)
 * into a strictly validated `SuiteHandoffPayload` ready for `importSuiteHandoffToWorkspace`.
 *
 * Returns `null` if `raw` is not an `osi.table/1` document.
 * Throws a descriptive Error if `raw` declares `osi.table/1` but contains invalid or empty table data.
 */
export function parseOsiTableV1ToSuiteHandoff(raw: unknown): SuiteHandoffPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  let tableObj: Record<string, unknown> = obj;
  let wrapperEnvelope: Record<string, unknown> | undefined;

  if (
    obj.format === OSI_HANDOFF_V2_PROTOCOL &&
    obj.table &&
    typeof obj.table === 'object' &&
    !Array.isArray(obj.table)
  ) {
    tableObj = obj.table as Record<string, unknown>;
    if (obj.envelope && typeof obj.envelope === 'object' && !Array.isArray(obj.envelope)) {
      wrapperEnvelope = obj.envelope as Record<string, unknown>;
    }
  }

  const sv = tableObj.schemaVersion;
  if (sv !== OSI_TABLE_V1_CONTRACT && sv !== 'osi.table.measurements/1') {
    return null;
  }

  const parsedDoc = OsiTableV1DocumentSchema.parse(tableObj);
  const sourceApp =
    parsedDoc.sourceApp ??
    asNonEmptyString(wrapperEnvelope?.fromApp) ??
    'osi-studio';
  const studyTitle =
    parsedDoc.studyTitle ??
    parsedDoc.title ??
    parsedDoc.label ??
    asNonEmptyString(wrapperEnvelope?.label) ??
    `${sourceApp} OSI Table`;
  const handoffId =
    parsedDoc.handoffId ??
    asNonEmptyString(wrapperEnvelope?.handoffId) ??
    `osi-table-${slugifyId(studyTitle, 'study')}`;
  const sentAt =
    parsedDoc.sentAt ??
    parsedDoc.createdAtIso ??
    asNonEmptyString(wrapperEnvelope?.createdAtIso) ??
    new Date().toISOString();

  const parsedDesign =
    parsedDoc.design !== undefined ? StudyDesignSchema.safeParse(parsedDoc.design) : undefined;
  const design = parsedDesign?.success ? parsedDesign.data : undefined;

  const sampleMetaByKey = new Map<string, OsiHandoffV2SampleMetadata>();
  const registerMeta = (entry: OsiHandoffV2SampleMetadata) => {
    const key = entry.sampleId.trim().toLowerCase();
    if (!key || sampleMetaByKey.has(key)) return;
    sampleMetaByKey.set(key, entry);
  };

  // Extract normalized object rows
  const colSpecs = (parsedDoc.columns ?? []).map((c) =>
    typeof c === 'string' ? { name: c, type: undefined, unit: undefined } : c,
  );
  const objectRows: Array<Record<string, unknown>> = (parsedDoc.rows ?? []).map((row) => {
    if (Array.isArray(row)) {
      const rec: Record<string, unknown> = {};
      colSpecs.forEach((col, i) => {
        rec[col.name] = row[i];
      });
      return rec;
    }
    return row;
  });

  // Collect sampleMetadata from rows (handles both camelCase FlowCyto OsiTableV1 rows and snake_case generic rows)
  for (const r of objectRows) {
    const sampleName =
      asNonEmptyString(r.sampleName) ??
      asNonEmptyString(r.sample_name) ??
      asNonEmptyString(r.sampleId) ??
      asNonEmptyString(r.sample_id);
    const condition =
      asNonEmptyString(r.condition) ??
      asNonEmptyString(r.group) ??
      asNonEmptyString(r.treatment);
    if (sampleName && condition) {
      const unitId =
        asNonEmptyString(r.unitId) ??
        asNonEmptyString(r.unit_id) ??
        asNonEmptyString(r.biologicalReplicateId) ??
        asNonEmptyString(r.biological_replicate_id) ??
        asNonEmptyString(r.donor) ??
        asNonEmptyString(r.subject);
      const batch = asNonEmptyString(r.batch);
      const cage = asNonEmptyString(r.cage);
      const timepoint = asNonEmptyString(r.timepoint) ?? asNonEmptyString(r.time_point);
      const technicalRepOf =
        asNonEmptyString(r.technicalRepOf) ?? asNonEmptyString(r.technical_rep_of);
      const qcPassed =
        typeof r.qcPassed === 'boolean'
          ? r.qcPassed
          : typeof r.qc_passed === 'boolean'
            ? r.qc_passed
            : undefined;
      const rawRole = asNonEmptyString(r.role);
      const validRole =
        rawRole === 'test' ||
        rawRole === 'control_baseline' ||
        rawRole === 'control_treatment' ||
        rawRole === 'fmo' ||
        rawRole === 'unstained' ||
        rawRole === 'qc_anchor' ||
        rawRole === 'excluded'
          ? rawRole
          : undefined;
      registerMeta({
        sampleId: sampleName,
        condition,
        ...(unitId ? { unitId } : {}),
        ...(batch ? { batch } : {}),
        ...(cage ? { cage } : {}),
        ...(timepoint ? { timepoint } : {}),
        ...(technicalRepOf ? { technicalRepOf } : {}),
        ...(qcPassed !== undefined ? { qcPassed } : {}),
        ...(validRole ? { role: validRole } : {}),
      });
    }
  }

  let tables: SuiteHandoffTable[] = [];

  if (parsedDoc.sigcurveTables && parsedDoc.sigcurveTables.length > 0) {
    tables = parsedDoc.sigcurveTables;
  } else if (objectRows.length > 0) {
    // Check if rows are FlowCyto-style tidy population rows (gateId/gateName/population + pctParent/pct_parent)
    const isFlowTidyRows = objectRows.some(
      (r) =>
        (r.gateId !== undefined || r.gate_id !== undefined || r.population !== undefined) &&
        (r.pctParent !== undefined || r.pct_parent !== undefined),
    );

    if (isFlowTidyRows) {
      const sampleOrder: string[] = [];
      const sampleSeen = new Set<string>();
      const gateOrder: Array<{ id: string; name: string }> = [];
      const gateSeen = new Set<string>();
      const pctBySampleGate = new Map<string, number | null>();

      for (const r of objectRows) {
        const sName =
          asNonEmptyString(r.sampleName) ??
          asNonEmptyString(r.sample_name) ??
          asNonEmptyString(r.sampleId) ??
          asNonEmptyString(r.sample_id) ??
          `Sample ${sampleOrder.length + 1}`;
        if (!sampleSeen.has(sName)) {
          sampleSeen.add(sName);
          sampleOrder.push(sName);
        }
        const gId =
          asNonEmptyString(r.gateId) ??
          asNonEmptyString(r.gate_id) ??
          asNonEmptyString(r.population) ??
          asNonEmptyString(r.gateName) ??
          'pop-1';
        const gName =
          asNonEmptyString(r.gateName) ?? asNonEmptyString(r.population) ?? gId;
        if (!gateSeen.has(gId)) {
          gateSeen.add(gId);
          gateOrder.push({ id: gId, name: gName });
        }
        const pct = asFiniteNumberOrNull(r.pctParent ?? r.pct_parent);
        pctBySampleGate.set(`${sName}\u0000${gId}`, pct);
      }

      const cappedSamples = sampleOrder.slice(0, MAX_HANDOFF_ROWS);
      const usedColIds = new Set<string>();
      const pctCols: SuiteHandoffColumn[] = gateOrder
        .map((g, gi) => ({
          id: makeUniqueId(slugifyId(g.id, `pop-${gi + 1}`), usedColIds),
          name: g.name,
          values: cappedSamples.map((s) => pctBySampleGate.get(`${s}\u0000${g.id}`) ?? null),
        }))
        .filter((c) => c.values.some((v) => v !== null));

      if (pctCols.length > 0) {
        tables.push({
          id: 'osi-pct-parent',
          title: `${studyTitle} — % Parent`,
          yTitle: '% of Parent',
          yUnits: '%',
          kind: 'column',
          rowTitles: cappedSamples,
          columns: pctCols.slice(0, MAX_HANDOFF_COLS),
        });
      }
    } else {
      // Generic `osi.table/1` tabular document: infer row labels and numeric measurement columns
      // supporting both camelCase (`sampleId`, `unitId`, `technicalRepOf`, `qcPassed`) and snake_case.
      const allKeys: Array<{ name: string; type?: string; unit?: string | null }> =
        colSpecs.length > 0
          ? colSpecs
          : Object.keys(objectRows[0]!).map((k) => ({ name: k }));

      const findMetaCol = (pattern: RegExp) =>
        allKeys.find((c) => pattern.test(normalizeOsiTableColKey(c.name)));

      const labelCol =
        findMetaCol(/^(sample_name|sample_id|sample)$/) ??
        findMetaCol(/^(donor|donor_id|subject|subject_id|patient|patient_id|mouse|mouse_id|animal|animal_id|label|name|roi|roi_id|lane|lane_id|band|band_id|id|row)$/);

      const numericCols = allKeys.filter((c) => {
        const normKey = normalizeOsiTableColKey(c.name);
        if (OSI_TABLE_META_COL_NAMES.has(normKey)) return false;
        if (c.type === 'number' || c.type === 'integer') return true;
        if (c.type === 'string' || c.type === 'boolean') return false;
        let hasNumeric = false;
        for (const r of objectRows) {
          const val = r[c.name];
          if (val === null || val === undefined || val === '') continue;
          if (asFiniteNumberOrNull(val) === null) return false;
          hasNumeric = true;
        }
        return hasNumeric;
      });

      if (numericCols.length > 0) {
        const cappedRows = objectRows.slice(0, MAX_HANDOFF_ROWS);
        const condCol = findMetaCol(/^(condition|group|treatment|arm|cohort)$/);
        const unitCol = findMetaCol(
          /^(unit_id|biological_replicate_id|bio_rep|donor|donor_id|subject|subject_id|patient|patient_id|mouse|mouse_id|animal|animal_id)$/,
        );
        const techRepOfCol = findMetaCol(/^(technical_rep_of)$/);
        const techRepIdCol = findMetaCol(/^(technical_replicate_id|tech_rep)$/);
        const batchCol = findMetaCol(/^(batch)$/);
        const cageCol = findMetaCol(/^(cage)$/);
        const timepointCol = findMetaCol(/^(timepoint|time_point)$/);
        const qcCol = findMetaCol(/^(qc_passed)$/);
        const roleCol = findMetaCol(/^(role)$/);

        const rawLabels = cappedRows.map((r, idx) => {
          const rawLabel = labelCol ? r[labelCol.name] : undefined;
          const str = asNonEmptyString(rawLabel) ?? '';
          return str || `Row ${idx + 1}`;
        });
        const hasDuplicateLabels = new Set(rawLabels.map((l) => l.toLowerCase())).size < rawLabels.length;
        const usedRowLabels = new Set<string>();
        const rowTitles = rawLabels.map((base, idx) => {
          const cond = condCol ? asNonEmptyString(cappedRows[idx]![condCol.name]) : undefined;
          let candidate = hasDuplicateLabels && cond ? `${base} (${cond})` : base;
          let key = candidate.toLowerCase();
          if (usedRowLabels.has(key)) {
            let n = 2;
            while (usedRowLabels.has(`${candidate} #${n}`.toLowerCase())) n += 1;
            candidate = `${candidate} #${n}`;
            key = candidate.toLowerCase();
          }
          usedRowLabels.add(key);
          return candidate;
        });

        // Rebuild sampleMetadata strictly keyed by exact `rowTitles` (no mismatched orphan entries)
        sampleMetaByKey.clear();
        if (condCol) {
          cappedRows.forEach((r, idx) => {
            const cond = asNonEmptyString(r[condCol.name]);
            if (!cond) return;
            const unit = unitCol ? asNonEmptyString(r[unitCol.name]) : undefined;
            const technicalRepOf = techRepOfCol ? asNonEmptyString(r[techRepOfCol.name]) : undefined;
            const technicalReplicateId = techRepIdCol ? asNonEmptyString(r[techRepIdCol.name]) : undefined;
            const batch = batchCol ? asNonEmptyString(r[batchCol.name]) : undefined;
            const cage = cageCol ? asNonEmptyString(r[cageCol.name]) : undefined;
            const timepoint = timepointCol ? asNonEmptyString(r[timepointCol.name]) : undefined;
            const rawQc = qcCol ? r[qcCol.name] : undefined;
            const qcPassed = typeof rawQc === 'boolean' ? rawQc : undefined;
            const rawRole = roleCol ? asNonEmptyString(r[roleCol.name]) : undefined;
            const validRole =
              rawRole === 'test' ||
              rawRole === 'control_baseline' ||
              rawRole === 'control_treatment' ||
              rawRole === 'fmo' ||
              rawRole === 'unstained' ||
              rawRole === 'qc_anchor' ||
              rawRole === 'excluded'
                ? rawRole
                : undefined;
            registerMeta({
              sampleId: rowTitles[idx]!,
              condition: cond,
              ...(unit ? { unitId: unit } : {}),
              ...(technicalRepOf ? { technicalRepOf } : {}),
              ...(technicalReplicateId ? { technicalReplicateId } : {}),
              ...(batch ? { batch } : {}),
              ...(cage ? { cage } : {}),
              ...(timepoint ? { timepoint } : {}),
              ...(qcPassed !== undefined ? { qcPassed } : {}),
              ...(validRole ? { role: validRole } : {}),
            });
          });
        }

        const usedColIds = new Set<string>();
        const handoffCols: SuiteHandoffColumn[] = numericCols
          .slice(0, MAX_HANDOFF_COLS)
          .map((c, idx) => ({
            id: makeUniqueId(slugifyId(c.name, `col-${idx + 1}`), usedColIds),
            name: c.name,
            values: cappedRows.map((r) => asFiniteNumberOrNull(r[c.name])),
          }));

        const units = new Set(
          numericCols.map((c) => c.unit?.trim()).filter((u): u is string => Boolean(u)),
        );
        const sharedUnit = units.size === 1 ? [...units][0] : undefined;

        tables.push({
          id: `osi-table-${slugifyId(studyTitle, 'data')}`,
          title: studyTitle,
          yTitle: handoffCols.length === 1 ? handoffCols[0]!.name : 'Value',
          ...(sharedUnit ? { yUnits: sharedUnit } : {}),
          kind: 'column',
          rowTitles,
          columns: handoffCols,
        });
      }
    }
  }

  if (tables.length === 0) {
    throw new Error('Invalid osi.table/1 document: contains no numeric measurement tables or columns');
  }

  const sampleMetadata = [...sampleMetaByKey.values()];

  return SuiteHandoffPayloadSchema.parse({
    protocol: OSI_HANDOFF_V2_PROTOCOL,
    sourceApp,
    ...(parsedDoc.sourceVersion ? { sourceVersion: parsedDoc.sourceVersion } : {}),
    handoffId,
    sentAt,
    studyTitle,
    ...(parsedDoc.metricChannel ? { metricChannel: parsedDoc.metricChannel } : {}),
    payloadContract: OSI_TABLE_V1_CONTRACT,
    ...(design ? { design } : {}),
    ...(sampleMetadata.length > 0 ? { sampleMetadata } : {}),
    ...(parsedDoc.styleContract ? { styleContract: parsedDoc.styleContract } : {}),
    ...(parsedDoc.provenance ? { provenance: parsedDoc.provenance } : {}),
    tables,
  });
}

/**
 * Verify an inbound signed `osi-live-v2` envelope (HMAC-SHA256, loopback origin, TTL/skew,
 * and replay-nonce cache) and import its SuperPlot or Cell Painting Dose-Response payload
 * directly into a `SigCurveWorkspace`, preserving 100% compatibility with legacy
 * `sigcurve-handoff-v1` and `osi-handoff-v2` handoffs.
 */
export async function importVerifiedOsiLiveV2EnvelopeToWorkspace(
  rawEnvelope: unknown,
  secret: string | Uint8Array,
  existingWorkspace?: SigCurveWorkspace,
  options?: VerifyOsiEnvelopeOptions & { viabilityCutoffPct?: number },
): Promise<{
  envelope: OsiSignedEnvelopeV2<SigCurveOsiLivePayloadV2>;
  result:
    | ({ kind: 'sigcurve.superplot_sync.v2' } & ImportOsiLiveSuperPlotResult)
    | ({ kind: 'sigcurve.dose_response_sync.v2' } & ImportOsiLiveDoseResponseResult);
}> {
  const verified = await verifyOsiEnvelope(rawEnvelope, secret, {
    ...options,
    expectedTargetApp: options?.expectedTargetApp ?? 'sigcurve',
  });
  const result = importOsiLiveV2PayloadToWorkspace(verified.envelope.payload, existingWorkspace, {
    sourceApp: verified.envelope.sourceApp,
    syncedAtIso: verified.envelope.sentAtIso,
    viabilityCutoffPct: options?.viabilityCutoffPct,
  });
  return {
    envelope: verified.envelope,
    result,
  };
}
