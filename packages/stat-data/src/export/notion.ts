/**
 * Notion Electronic Lab Notebook (ELN) Exporter, Database Row Publisher,
 * Self-Contained Live Embed Codec & Notion Table Importer.
 *
 * Pure TypeScript (zero Node builtins; standard Web `fetch` + `FormData` + `Blob` + `fflate`).
 * Features:
 * - `exportNotionMarkdown(input)`: Notion-pasteable Markdown + LaTeX equations (`$$...$$`)
 * - `buildNotionPagePayload(input, options)`: Notion API v1 page blocks w/ 100-block pagination
 * - `buildNotionDatabaseRowPayload(workspace, options)`: Structured Experiment Database properties
 *   (`Name`, `Assay Type`, `Headline Metric`, `Primary p-value`, `Sample Size (n)`,
 *   `Integrity / Assumptions`, `Software`, `Date`) + headline callout, stat tables, Methods callout,
 *   collapsible R & Python reproducible code toggles, and multipart PNG image placeholders
 * - `publishWorkspaceToNotion(...)` & `publishNotionDatabaseRow(...)`: Two-step `/v1/file_uploads`
 *   multipart PNG uploader + strict `https://api.notion.com` origin guard + token redaction
 * - `encodeNotionEmbedPayload(workspace, plotId)` & `decodeNotionEmbedPayload(encoded)`:
 *   Pure-TS `fflate` deflateSync + base64url codec (<= 32 KB cap, inflate-bomb guarded) for
 *   zero-server live `?embed=notion&payload=...` custom figure embeds
 * - `importFromNotionTable(input)`: Parses pasted Notion Markdown pipe-tables OR Notion Database
 *   Query JSON (`results[].properties`) directly into a schema-valid SigCurve `DataTable`
 */

import { deflateSync, Inflate, strFromU8, strToU8 } from 'fflate';
import {
  evaluateWorkspace,
  generateWorkspaceMethodsSection,
  SIGCURVE_ENGINE_VERSION,
} from '@sigcurve/stat-core';
import {
  countActiveExclusions,
  getEffectiveCellValue,
  safeParseWorkspace,
  type AnalysisNode,
  type AnalysisResult,
  type ColumnTable,
  type DataTable,
  type GuardrailDiagnostic,
  type MultiVarColumn,
  type MultipleVariablesTable,
  type PlotSpec,
  type SigCurveWorkspace,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import { ejectToRScript } from './eject-r.js';
import { ejectToPythonScript } from './eject-python.js';
import { resolveScriptSource } from './script-source.js';

export const NOTION_API_VERSION = '2022-06-28';
export const MAX_NOTION_EMBED_PAYLOAD_BYTES = 32 * 1024; // 32 KB safe URL cap
const MAX_BLOCKS_PER_REQUEST = 100;
const MAX_RICH_TEXT_SEGMENT_CHARS = 1950;
const MAX_RICH_TEXT_SEGMENTS_PER_BLOCK = 50;
const MAX_INFLATED_EMBED_BYTES = 2 * 1024 * 1024; // 2 MB zip-bomb ceiling
const EMBED_PAYLOAD_PREFIX = 'sc1.';
const PLACEHOLDER_NOTION_UUID = '00000000-0000-0000-0000-000000000000';

export interface NotionReportInput {
  workspace: SigCurveWorkspace;
  title?: string;
  notes?: string;
  methodsParagraph?: string;
  embedUrl?: string;
  createdAt?: string;
  plotId?: string;
  tableId?: string;
  analysisId?: string;
}

export interface NotionBlock {
  object: 'block';
  type: string;
  [key: string]: unknown;
}

export interface NotionPlotAttachment {
  filename: string;
  caption?: string;
  pngBytes?: Uint8Array;
  externalUrl?: string;
}

export interface NotionPublishOptions {
  token: string;
  parentPageId?: string;
  databaseId?: string;
  appendToPageId?: string;
  plots?: NotionPlotAttachment[];
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface NotionPublishResult {
  pageId: string;
  url?: string;
  targetType: 'parent_page' | 'database' | 'append_page';
  uploadedFileIds: string[];
  totalBlocks: number;
  warnings: string[];
}

export interface WorkspaceAnalysisSummaryRow {
  analysisId: string;
  analysis: string;
  kind: string;
  headline: string;
  pValue: number | null;
  latex?: string;
}

export interface WorkspaceExperimentSummary {
  title: string;
  assayType: string;
  headlineMetric: string;
  primaryPValue: number | null;
  sampleSize: number;
  activeExclusions: number;
  criticalCount: number;
  warningCount: number;
  integrityStatus: 'Verified' | 'Caution' | 'Needs Review';
  integrityLabel: string;
  software: string;
  softwareVersion: string;
  dateIso: string;
  methodsParagraph: string;
  analysisRows: WorkspaceAnalysisSummaryRow[];
  diagnostics: readonly GuardrailDiagnostic[];
  evaluatedWorkspace: SigCurveWorkspace;
  resolvedTables: Record<string, DataTable>;
  /** Resolved target table (including TransformNode derived tables) when scoped or available. */
  selectedTable?: DataTable;
  /** Resolved target plot when scoped or available. */
  selectedPlot?: PlotSpec;
  /** Resolved primary analysis when scoped or available. */
  selectedAnalysis?: AnalysisNode;
  /** Scoped table list (single target table when explicitly scoped, otherwise all workspace tables). */
  scopedTables?: readonly DataTable[];
  /** Scoped analysis IDs (target-linked analyses when explicitly scoped, otherwise all enabled analyses). */
  scopedAnalysisIds?: readonly string[];
}

export interface NotionDatabaseRowOptions {
  /** Target Notion database UUID (validated when provided; preview fallback UUID used when omitted). */
  databaseId?: string;
  title?: string;
  notes?: string;
  methodsParagraph?: string;
  embedUrl?: string;
  createdAt?: string;
  software?: string;
  plotId?: string;
  tableId?: string;
  analysisId?: string;
  /** Override the Notion database title column name. Default: `'Name'`. */
  titlePropertyName?: string;
  /** Include collapsible R & Python reproducible code toggle blocks. Default: `true`. */
  includeCodeToggles?: boolean;
  /** Include multipart PNG image placeholder blocks when no `uploadedImages` are supplied. Default: `true`. */
  includeImagePlaceholders?: boolean;
  /** Extra Notion database properties to merge onto the row payload. */
  extraProperties?: Record<string, unknown>;
  /** Already-uploaded Notion file_upload IDs or external HTTPS image URLs. */
  uploadedImages?: ReadonlyArray<{ fileUploadId?: string; externalUrl?: string; caption?: string }>;
}

export interface NotionDatabaseRowPropertiesPreview {
  name: string;
  assayType: string;
  headlineMetric: string;
  primaryPValue: number | null;
  sampleSize: number;
  integrityAssumptions: string;
  software: string;
  date: string;
}

export interface NotionDatabaseRowPayloadResult {
  payload: {
    parent: { type: 'database_id'; database_id: string };
    properties: Record<string, unknown>;
    children: NotionBlock[];
  };
  propertiesPreview: NotionDatabaseRowPropertiesPreview;
  imagePlaceholders: Array<{ plotId: string; filename: string; caption: string }>;
  remainingChunks: NotionBlock[][];
  totalBlocks: number;
}

export interface PublishNotionDatabaseRowOptions
  extends Omit<NotionDatabaseRowOptions, 'uploadedImages' | 'databaseId'> {
  token: string;
  databaseId: string;
  plots?: NotionPlotAttachment[];
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface NotionDatabaseRowPublishResult extends NotionPublishResult {
  targetType: 'database';
  propertiesPreview: NotionDatabaseRowPropertiesPreview;
}

export interface DecodedNotionEmbedPayload {
  version: 1;
  workspace: SigCurveWorkspace;
  plotId?: string;
  layoutId?: string;
}

export interface ImportNotionTableOptions {
  tableName?: string;
  tableId?: string;
  preferredKind?: 'auto' | 'xy' | 'column' | 'multiple_variables';
}

function redactToken(msg: string, token: string): string {
  if (!token) return msg;
  return msg.replaceAll(token, '[REDACTED]');
}

function slugifyId(raw: string, fallback: string): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean || fallback;
}

function formatPShort(p: number): string {
  if (!Number.isFinite(p)) return 'NA';
  if (p < 0.0001) return p.toExponential(2);
  if (p < 0.001) return p.toFixed(4);
  return p.toPrecision(3);
}

/** Validate and normalize a 32-hex Notion page/database UUID. */
export function validateNotionId(raw: string): string {
  const trimmed = raw.trim();
  const clean = trimmed.replaceAll('-', '');
  if (!/^[0-9a-fA-F]{32}$/.test(clean)) {
    throw new Error(`Invalid Notion ID "${trimmed}": expected 32 hexadecimal characters`);
  }
  if (
    trimmed.includes('-') &&
    !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(trimmed)
  ) {
    throw new Error(`Invalid Notion UUID hyphenation: "${trimmed}"`);
  }
  const lo = clean.toLowerCase();
  return `${lo.slice(0, 8)}-${lo.slice(8, 12)}-${lo.slice(12, 16)}-${lo.slice(16, 20)}-${lo.slice(20)}`;
}

/** Build a shareable Notion `/embed` URL for live interactive SigCurve studio embeds. */
export function buildNotionEmbedUrl(
  baseUrl: string,
  params: {
    fixture?: string;
    plotId?: string;
    layoutId?: string;
    theme?: 'light' | 'dark';
    payload?: string;
  } = {},
): string {
  const url = new URL(baseUrl);
  url.searchParams.set('embed', 'notion');
  if (params.payload) {
    url.searchParams.set('payload', params.payload);
  } else if (params.fixture) {
    url.searchParams.set('fixture', params.fixture);
  }
  if (params.plotId) url.searchParams.set('plot', params.plotId);
  if (params.layoutId) url.searchParams.set('layout', params.layoutId);
  if (params.theme) url.searchParams.set('theme', params.theme);
  return url.toString();
}

// ============================================================================
// Pure-TS Base64URL + Self-Contained Compressed Notion Embed Payload Codec
// ============================================================================

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_LOOKUP = (() => {
  const lut = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64URL_ALPHABET.length; i += 1) {
    lut[B64URL_ALPHABET.charCodeAt(i)] = i;
  }
  return lut;
})();

function uint8ToBase64Url(bytes: Uint8Array): string {
  let out = '';
  const len = bytes.length;
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      B64URL_ALPHABET[(n >>> 18) & 63] +
      B64URL_ALPHABET[(n >>> 12) & 63] +
      B64URL_ALPHABET[(n >>> 6) & 63] +
      B64URL_ALPHABET[n & 63];
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    out += B64URL_ALPHABET[(n >>> 18) & 63] + B64URL_ALPHABET[(n >>> 12) & 63];
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out +=
      B64URL_ALPHABET[(n >>> 18) & 63] +
      B64URL_ALPHABET[(n >>> 12) & 63] +
      B64URL_ALPHABET[(n >>> 6) & 63];
  }
  return out;
}

function base64UrlToUint8(encoded: string): Uint8Array | null {
  const clean = encoded.replace(/=+$/, '');
  if (clean.length === 0 || clean.length % 4 === 1) return null;
  const outLen = Math.floor((clean.length * 3) / 4);
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  let i = 0;
  for (; i + 3 < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = clean.charCodeAt(i + 2);
    const c3 = clean.charCodeAt(i + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;
    const v0 = B64URL_LOOKUP[c0];
    const v1 = B64URL_LOOKUP[c1];
    const v2 = B64URL_LOOKUP[c2];
    const v3 = B64URL_LOOKUP[c3];
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIdx++] = (n >>> 16) & 255;
    out[outIdx++] = (n >>> 8) & 255;
    out[outIdx++] = n & 255;
  }

  const rem = clean.length - i;
  if (rem === 2) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    if (c0 >= 128 || c1 >= 128) return null;
    const v0 = B64URL_LOOKUP[c0];
    const v1 = B64URL_LOOKUP[c1];
    if (v0 < 0 || v1 < 0) return null;
    out[outIdx++] = ((v0 << 2) | (v1 >>> 4)) & 255;
  } else if (rem === 3) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = clean.charCodeAt(i + 2);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128) return null;
    const v0 = B64URL_LOOKUP[c0];
    const v1 = B64URL_LOOKUP[c1];
    const v2 = B64URL_LOOKUP[c2];
    if (v0 < 0 || v1 < 0 || v2 < 0) return null;
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6);
    out[outIdx++] = (n >>> 16) & 255;
    out[outIdx++] = (n >>> 8) & 255;
  }

  return out;
}

function safeInflateBounded(compressed: Uint8Array, maxBytes: number): Uint8Array | null {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let exceeded = false;
  let failed = false;

  try {
    const inflator = new Inflate((chunk) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        exceeded = true;
        throw new Error('Inflated embed payload exceeds safety limit');
      }
      chunks.push(chunk);
    });
    inflator.push(compressed, true);
  } catch {
    failed = true;
  }
  if (exceeded || failed) return null;

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

function stripWorkspaceForEmbed(workspace: SigCurveWorkspace): SigCurveWorkspace {
  const {
    computedSnapshot: _omitSnap,
    notes: _omitNotes,
    reproducibilityLock: _omitLock,
    ...rest
  } = workspace;
  return {
    ...rest,
    provenance: [],
  };
}

function scopeWorkspaceToPlotForEmbed(
  workspace: SigCurveWorkspace,
  plotId?: string,
): SigCurveWorkspace {
  const stripped = stripWorkspaceForEmbed(workspace);
  const targetPlot =
    (plotId ? stripped.plots.find((p) => p.id === plotId) : undefined) ?? stripped.plots[0];
  if (!targetPlot) return stripped;

  const neededTransformIds = new Set<string>();
  const neededTableIds = new Set<string>();
  const collectUpstream = (sourceId: string) => {
    const visited = new Set<string>();
    let cur: string | undefined = sourceId;
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      const tf = stripped.transforms.find((t) => t.id === cur);
      if (tf) {
        neededTransformIds.add(tf.id);
        cur = tf.sourceId;
        continue;
      }
      if (stripped.tables.some((t) => t.id === cur)) {
        neededTableIds.add(cur);
      }
      break;
    }
  };

  collectUpstream(targetPlot.sourceId);
  const linkedAnalyses = stripped.analyses.filter(
    (a) => targetPlot.analysisIds.includes(a.id) || a.sourceId === targetPlot.sourceId,
  );
  for (const an of linkedAnalyses) {
    collectUpstream(an.sourceId);
  }

  return {
    ...stripped,
    tables: stripped.tables.filter((t) => neededTableIds.has(t.id)),
    transforms: stripped.transforms.filter((t) => neededTransformIds.has(t.id)),
    analyses: linkedAnalyses,
    plots: [targetPlot],
    layouts: [],
  };
}

/**
 * Compress a SigCurve workspace + selected plot into a zero-server base64url payload
 * (`sc1.<deflate+base64url>`, capped safely <= 32 KB) for `?embed=notion&payload=...`.
 */
export function encodeNotionEmbedPayload(
  workspace: SigCurveWorkspace,
  plotId?: string,
): string {
  const resolvedPlotId =
    (plotId && workspace.plots.some((p) => p.id === plotId) ? plotId : undefined) ??
    workspace.plots[0]?.id;

  const encodeCandidate = (wsCandidate: SigCurveWorkspace): string => {
    const envelope = {
      v: 1 as const,
      ...(resolvedPlotId ? { plotId: resolvedPlotId } : {}),
      workspace: wsCandidate,
    };
    const rawBytes = strToU8(JSON.stringify(envelope));
    const compressed = deflateSync(rawBytes, { level: 9 });
    return `${EMBED_PAYLOAD_PREFIX}${uint8ToBase64Url(compressed)}`;
  };

  const fullEncoded = encodeCandidate(stripWorkspaceForEmbed(workspace));
  if (fullEncoded.length <= MAX_NOTION_EMBED_PAYLOAD_BYTES) {
    return fullEncoded;
  }

  const scopedEncoded = encodeCandidate(scopeWorkspaceToPlotForEmbed(workspace, resolvedPlotId));
  if (scopedEncoded.length <= MAX_NOTION_EMBED_PAYLOAD_BYTES) {
    return scopedEncoded;
  }

  throw new Error(
    `Notion embed payload exceeds ${MAX_NOTION_EMBED_PAYLOAD_BYTES} byte limit (${scopedEncoded.length} bytes). Export a PNG or publish directly to Notion instead.`,
  );
}

/**
 * Decode and strictly Zod-validate a self-contained `?embed=notion&payload=...` token.
 * Returns `null` if malformed, truncated, oversized (> 32 KB), or schema-invalid.
 */
export function decodeNotionEmbedPayload(encoded: string): DecodedNotionEmbedPayload | null {
  if (typeof encoded !== 'string') return null;
  let token = encoded.trim();
  if (!token) return null;

  // Gracefully unwrap if caller passed a full embed URL or query fragment
  if (/^https?:\/\//i.test(token) || token.includes('payload=')) {
    try {
      const parsedUrl = /^https?:\/\//i.test(token)
        ? new URL(token)
        : new URL(`https://sigcurve.local/?${token.replace(/^[?#]/, '')}`);
      const q = parsedUrl.searchParams.get('payload');
      if (!q) return null;
      token = q.trim();
    } catch {
      return null;
    }
  }

  if (
    !token.startsWith(EMBED_PAYLOAD_PREFIX) ||
    token.length > MAX_NOTION_EMBED_PAYLOAD_BYTES
  ) {
    return null;
  }

  const body = token.slice(EMBED_PAYLOAD_PREFIX.length);
  if (!/^[A-Za-z0-9\-_]+$/.test(body)) {
    return null;
  }

  const compressed = base64UrlToUint8(body);
  if (!compressed || compressed.byteLength === 0) return null;

  const inflated = safeInflateBounded(compressed, MAX_INFLATED_EMBED_BYTES);
  if (!inflated) return null;

  try {
    const parsed = JSON.parse(strFromU8(inflated)) as {
      v?: unknown;
      plotId?: unknown;
      layoutId?: unknown;
      workspace?: unknown;
    };
    if (!parsed || parsed.v !== 1 || !parsed.workspace) return null;
    const validated = safeParseWorkspace(parsed.workspace);
    if (!validated.success) return null;
    return {
      version: 1,
      workspace: validated.data,
      ...(typeof parsed.plotId === 'string' && parsed.plotId ? { plotId: parsed.plotId } : {}),
      ...(typeof parsed.layoutId === 'string' && parsed.layoutId
        ? { layoutId: parsed.layoutId }
        : {}),
    };
  } catch {
    return null;
  }
}

// ============================================================================
// Workspace Scientific Summary Extraction (Shared by Notion & Multi-ELN)
// ============================================================================

function countEffectiveTableSampleSize(table: DataTable): number {
  let count = 0;
  switch (table.kind) {
    case 'xy':
      for (const s of table.series) {
        for (let sc = 0; sc < s.subcolumns.length; sc += 1) {
          for (let r = 0; r < table.xValues.length; r += 1) {
            const x = getEffectiveCellValue(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
            const y = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: sc, rowIndex: r });
            if (typeof x === 'number' && typeof y === 'number') count += 1;
          }
        }
      }
      return count;

    case 'column':
      for (const col of table.columns) {
        for (let r = 0; r < col.values.length; r += 1) {
          const v = getEffectiveCellValue(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r });
          if (typeof v === 'number') count += 1;
        }
      }
      return count;

    case 'grouped':
      for (const g of table.groups) {
        for (let sc = 0; sc < g.subcolumns.length; sc += 1) {
          const col = g.subcolumns[sc] ?? [];
          for (let r = 0; r < col.length; r += 1) {
            const v = getEffectiveCellValue(table, { columnId: g.id, subcolumnIndex: sc, rowIndex: r });
            if (typeof v === 'number') count += 1;
          }
        }
      }
      return count;

    case 'nested':
      for (const g of table.groups) {
        for (let ri = 0; ri < g.replicates.length; ri += 1) {
          const rep = g.replicates[ri];
          for (let r = 0; r < rep.values.length; r += 1) {
            const v = getEffectiveCellValue(table, { columnId: g.id, subcolumnIndex: ri, rowIndex: r });
            if (typeof v === 'number') count += 1;
          }
        }
      }
      return count;

    case 'contingency':
      for (const col of table.columns) {
        for (let r = 0; r < col.counts.length; r += 1) {
          const v = getEffectiveCellValue(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r });
          if (typeof v === 'number' && v > 0) count += Math.round(v);
        }
      }
      return count;

    case 'survival':
      for (const arm of table.arms) {
        const len = Math.min(arm.times.length, arm.status.length);
        for (let r = 0; r < len; r += 1) {
          const t = getEffectiveCellValue(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r });
          const st = getEffectiveCellValue(table, { columnId: arm.id, subcolumnIndex: 1, rowIndex: r });
          if (typeof t === 'number' && (st === 0 || st === 1)) count += 1;
        }
      }
      return count;

    case 'parts_of_whole':
      for (let r = 0; r < table.slices.length; r += 1) {
        const v = getEffectiveCellValue(table, { columnId: 'values', subcolumnIndex: 0, rowIndex: r });
        if (typeof v === 'number') count += 1;
      }
      return count;

    case 'multiple_variables': {
      const maxRows = Math.max(0, ...table.columns.map((c) => c.values.length));
      for (let r = 0; r < maxRows; r += 1) {
        const hasVal = table.columns.some(
          (c) => getEffectiveCellValue(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r }) !== null,
        );
        if (hasVal) count += 1;
      }
      return count;
    }
  }
}

function summarizeAnalysisRows(workspace: SigCurveWorkspace): WorkspaceAnalysisSummaryRow[] {
  const results = workspace.computedSnapshot?.results ?? {};
  const rows: WorkspaceAnalysisSummaryRow[] = [];

  for (const an of workspace.analyses) {
    const res: AnalysisResult | undefined = results[an.id];
    if (!res) {
      rows.push({
        analysisId: an.id,
        analysis: an.name,
        kind: an.spec.kind,
        headline: 'Pending evaluation',
        pValue: null,
      });
      continue;
    }

    switch (res.kind) {
      case 'two_sample_test':
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: res.method,
          headline: `${res.statisticName} = ${res.statistic.toFixed(3)}, p = ${formatPShort(res.pValue)} (${res.stars}), Δ = ${res.difference.toPrecision(4)} [95% CI ${res.ciLower.toPrecision(4)}, ${res.ciUpper.toPrecision(4)}]`,
          pValue: Number.isFinite(res.pValue) ? res.pValue : null,
          latex: `${res.statisticName} = ${res.statistic.toFixed(3)},\\; p = ${formatPShort(res.pValue)}`,
        });
        break;

      case 'one_sample_test': {
        const g0 = res.results[0];
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: res.method,
          headline: g0
            ? `${g0.groupName}: ${g0.statisticName} = ${g0.statistic.toFixed(3)}, p = ${formatPShort(g0.pValue)} (${g0.stars})`
            : `${res.results.length} group(s)`,
          pValue: g0 && Number.isFinite(g0.pValue) ? g0.pValue : null,
          latex: g0
            ? `${g0.statisticName} = ${g0.statistic.toFixed(3)},\\; p = ${formatPShort(g0.pValue)}`
            : undefined,
        });
        break;
      }

      case 'one_way_anova':
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: res.method,
          headline: `${res.omnibus.statisticName}(${res.omnibus.df1}${res.omnibus.df2 !== undefined ? `, ${res.omnibus.df2.toFixed(1)}` : ''}) = ${res.omnibus.statistic.toFixed(3)}, p = ${formatPShort(res.omnibus.pValue)} (${res.omnibus.stars})`,
          pValue: Number.isFinite(res.omnibus.pValue) ? res.omnibus.pValue : null,
          latex: `${res.omnibus.statisticName} = ${res.omnibus.statistic.toFixed(3)},\\; p = ${formatPShort(res.omnibus.pValue)}`,
        });
        break;

      case 'two_way_anova': {
        const tested = res.effects.filter(
          (e) => e.source !== 'residual' && e.source !== 'subject' && e.pValue !== undefined,
        );
        const strongest = [...tested].sort((a, b) => (a.pValue ?? 1) - (b.pValue ?? 1))[0];
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: res.method,
          headline: strongest
            ? `${strongest.label}: F = ${(strongest.f ?? 0).toFixed(3)}, p = ${formatPShort(strongest.pValue ?? 1)} (${strongest.stars ?? 'ns'})`
            : 'Two-Way ANOVA computed',
          pValue: strongest?.pValue !== undefined && Number.isFinite(strongest.pValue) ? strongest.pValue : null,
          latex: strongest
            ? `F = ${(strongest.f ?? 0).toFixed(3)},\\; p = ${formatPShort(strongest.pValue ?? 1)}`
            : undefined,
        });
        break;
      }

      case 'reml_mixed': {
        const strongest = [...res.fixedEffects].sort((a, b) => a.pValue - b.pValue)[0];
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: `REML (${res.design})`,
          headline: strongest
            ? `${strongest.source}: F(${strongest.dfNum}, ${strongest.dfDen.toFixed(1)}) = ${strongest.f.toFixed(3)}, p = ${formatPShort(strongest.pValue)} (${strongest.stars})`
            : `REML logLik = ${res.remlLogLik.toFixed(2)}`,
          pValue: strongest && Number.isFinite(strongest.pValue) ? strongest.pValue : null,
          latex: strongest
            ? `F(${strongest.dfNum}, ${strongest.dfDen.toFixed(1)}) = ${strongest.f.toFixed(3)},\\; p = ${formatPShort(strongest.pValue)}`
            : undefined,
        });
        break;
      }

      case 'nested_model':
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: res.method,
          headline: `${res.fixedEffect.statisticName} = ${res.fixedEffect.statistic.toFixed(3)}, df = ${res.fixedEffect.dfDen.toFixed(1)}, p = ${formatPShort(res.fixedEffect.pValue)} (${res.fixedEffect.stars}), ICC = ${res.icc.toFixed(3)}`,
          pValue: Number.isFinite(res.fixedEffect.pValue) ? res.fixedEffect.pValue : null,
          latex: `\\text{ICC} = ${res.icc.toFixed(3)},\\; p = ${formatPShort(res.fixedEffect.pValue)}`,
        });
        break;

      case 'survival':
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: res.comparisonTest,
          headline: res.comparison
            ? `χ² = ${res.comparison.chi2.toFixed(3)}, p = ${formatPShort(res.comparison.pValue)} (${res.comparison.stars})${res.hazardRatio ? `, HR = ${res.hazardRatio.mantelHaenszel.hr.toFixed(2)}` : ''}`
            : `${res.curves.length} survival arm(s)`,
          pValue:
            res.comparison && Number.isFinite(res.comparison.pValue)
              ? res.comparison.pValue
              : null,
          latex: res.comparison
            ? `\\chi^2 = ${res.comparison.chi2.toFixed(3)},\\; p = ${formatPShort(res.comparison.pValue)}`
            : undefined,
        });
        break;

      case 'roc': {
        const c0 = res.curves[0];
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: `ROC (${res.seMethod})`,
          headline: c0
            ? `AUC = ${c0.auc.toFixed(3)} (95% CI ${c0.ciLower.toFixed(3)}–${c0.ciUpper.toFixed(3)}), p = ${formatPShort(c0.pValue)}, Youden J = ${c0.optimalCutoff.youdenJ.toFixed(3)}`
            : 'ROC computed',
          pValue: c0 && Number.isFinite(c0.pValue) ? c0.pValue : null,
          latex: c0 ? `\\text{AUC} = ${c0.auc.toFixed(3)} \\pm ${c0.se.toFixed(3)}` : undefined,
        });
        break;
      }

      case 'contingency':
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: res.method,
          headline: `p = ${formatPShort(res.pValue)} (${res.stars}), N = ${res.totalN}${res.effectSizes?.oddsRatio ? `, OR = ${res.effectSizes.oddsRatio.estimate.toFixed(2)}` : ''}`,
          pValue: Number.isFinite(res.pValue) ? res.pValue : null,
          latex: `p = ${formatPShort(res.pValue)}${res.effectSizes?.oddsRatio ? `,\\; \\text{OR} = ${res.effectSizes.oddsRatio.estimate.toFixed(2)}` : ''}`,
        });
        break;

      case 'correlation': {
        const strongest = [...res.pairs].sort((a, b) => Math.abs(b.r) - Math.abs(a.r))[0];
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: `${res.method} correlation`,
          headline: strongest
            ? `${strongest.varAName} vs ${strongest.varBName}: r = ${strongest.r.toFixed(3)}, p = ${formatPShort(strongest.pValue)}`
            : `${res.variableNames.length}×${res.variableNames.length} matrix`,
          pValue: strongest && Number.isFinite(strongest.pValue) ? strongest.pValue : null,
          latex: strongest
            ? `r = ${strongest.r.toFixed(3)},\\; p = ${formatPShort(strongest.pValue)}`
            : undefined,
        });
        break;
      }

      case 'pca':
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: 'PCA',
          headline:
            res.varianceExplained.length >= 2
              ? `PC1 = ${(res.varianceExplained[0] * 100).toFixed(1)}%, PC2 = ${(res.varianceExplained[1] * 100).toFixed(1)}% (${res.nSamples} samples, ${res.nVariables} vars)`
              : `${res.nSamples} samples, ${res.nVariables} vars`,
          pValue: null,
        });
        break;

      case 'nonlinear_regression': {
        const f0 = res.fits[0];
        const paramsStr = f0
          ? f0.parameters
              .map((p) => `${p.name}=${Number.isFinite(p.value) ? p.value.toPrecision(4) : '—'}`)
              .join(', ')
          : '';
        const pVal =
          res.modelComparison?.pValue ??
          (f0?.runsTest && Number.isFinite(f0.runsTest.pValue) ? f0.runsTest.pValue : null);
        const r2Part = f0 && Number.isFinite(f0.rSquared) ? `R² = ${f0.rSquared.toFixed(4)}` : '';
        const headline = f0
          ? r2Part
            ? `${r2Part} (${paramsStr})`
            : paramsStr || res.equationName
          : res.equationName;
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: res.equationName,
          headline,
          pValue: pVal !== undefined && pVal !== null && Number.isFinite(pVal) ? pVal : null,
          latex: res.equationFormula,
        });
        break;
      }

      case 'descriptive': {
        const g0 = res.groups[0];
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: 'descriptive',
          headline: g0
            ? `${res.groups.length} group(s); ${g0.groupName}: mean = ${g0.mean.toPrecision(4)} ± ${g0.sd.toPrecision(3)} (n = ${g0.n})`
            : 'Descriptive statistics computed',
          pValue: null,
        });
        break;
      }

      case 'assumptions': {
        const failedNorm = res.perGroup.filter((g) => g.shapiroWilk && !g.shapiroWilk.passed).length;
        const firstP =
          res.homoscedasticity?.brownForsythe?.pValue ??
          res.perGroup[0]?.shapiroWilk?.pValue ??
          null;
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: 'assumptions',
          headline: `${res.perGroup.length} group(s) checked (${failedNorm} non-normal)`,
          pValue: firstP !== null && Number.isFinite(firstP) ? firstP : null,
        });
        break;
      }

      case 'outliers': {
        const flagged = res.perGroup.reduce(
          (acc, g) => acc + g.detected.filter((d) => d.flagged).length,
          0,
        );
        rows.push({
          analysisId: an.id,
          analysis: an.name,
          kind: `outliers (${res.method})`,
          headline: `${flagged} outlier(s) flagged across ${res.perGroup.length} group(s)`,
          pValue: null,
        });
        break;
      }
    }
  }
  return rows;
}

function inferAssayType(workspace: SigCurveWorkspace, primaryRes?: AnalysisResult): string {
  if (primaryRes) {
    switch (primaryRes.kind) {
      case 'nonlinear_regression':
        if (primaryRes.equationId.includes('5pl')) return 'Dose-Response (5PL)';
        if (primaryRes.equationId.includes('inhibitor') || primaryRes.equationId.includes('agonist')) {
          return 'Dose-Response (4PL)';
        }
        if (primaryRes.equationId.includes('michaelis') || primaryRes.equationId.includes('inhibition')) {
          return 'Enzyme Kinetics';
        }
        if (primaryRes.equationId.includes('site') || primaryRes.equationId.includes('kinetics')) {
          return 'Receptor Binding';
        }
        return `Curve Fit (${primaryRes.equationName})`;
      case 'survival':
        return 'Kaplan-Meier Survival';
      case 'nested_model':
        return 'Nested / SuperPlot';
      case 'reml_mixed':
        return 'REML Mixed-Effects';
      case 'two_way_anova':
        return 'Two-Way ANOVA';
      case 'one_way_anova':
        return 'One-Way ANOVA';
      case 'two_sample_test':
        return 'Two-Sample Comparison';
      case 'one_sample_test':
        return 'One-Sample Test';
      case 'roc':
        return 'ROC Diagnostic';
      case 'contingency':
        return 'Contingency Analysis';
      case 'correlation':
        return 'Correlation Matrix';
      case 'pca':
        return 'PCA Multivariate';
      case 'descriptive':
        return 'Descriptive Statistics';
      case 'assumptions':
        return 'Assumption Checks';
      case 'outliers':
        return 'Outlier Screening';
    }
  }

  const firstKind = workspace.tables[0]?.kind;
  switch (firstKind) {
    case 'xy':
      return 'XY Curve Assay';
    case 'column':
      return 'Column Comparison';
    case 'grouped':
      return 'Grouped Factorial Assay';
    case 'nested':
      return 'Nested Replicates';
    case 'survival':
      return 'Survival Cohort';
    case 'contingency':
      return 'Contingency Table';
    case 'parts_of_whole':
      return 'Parts of Whole';
    case 'multiple_variables':
      return 'Multivariate Panel';
    default:
      return 'Biostatistics Study';
  }
}

/**
 * Extract structured scientific properties, headline metrics, sample size, integrity status,
 * and manuscript Methods text from any `SigCurveWorkspace` (evaluating lazily if needed).
 */
export function extractWorkspaceExperimentSummary(
  workspace: SigCurveWorkspace,
  options: {
    title?: string;
    methodsParagraph?: string;
    createdAt?: string;
    software?: string;
    plotId?: string;
    tableId?: string;
    analysisId?: string;
  } = {},
): WorkspaceExperimentSummary {
  let evaluatedWorkspace = workspace;
  let resolvedTables: Record<string, DataTable> = {};
  for (const t of workspace.tables) {
    resolvedTables[t.id] = t;
  }

  // Always re-evaluate fresh rather than trusting a potentially stale computedSnapshot
  if (workspace.analyses.length > 0 || workspace.transforms.length > 0) {
    try {
      const freshInput: SigCurveWorkspace = { ...workspace, computedSnapshot: undefined };
      const evaluated = evaluateWorkspace(freshInput, { generateMethods: true });
      evaluatedWorkspace = { ...workspace, computedSnapshot: evaluated.snapshot };
      resolvedTables = { ...evaluated.resolvedTables };
    } catch {
      if (workspace.computedSnapshot) {
        for (const [id, tbl] of Object.entries(workspace.computedSnapshot.derivedTables ?? {})) {
          resolvedTables[id] = tbl;
        }
      }
    }
  } else if (workspace.computedSnapshot) {
    for (const [id, tbl] of Object.entries(workspace.computedSnapshot.derivedTables ?? {})) {
      resolvedTables[id] = tbl;
    }
  }

  const snapshot = evaluatedWorkspace.computedSnapshot;
  const hasExplicitSelection = Boolean(options.plotId || options.tableId || options.analysisId);
  let selectedTable: DataTable | undefined;
  let selectedPlot: PlotSpec | undefined;
  let selectedAnalysis: AnalysisNode | undefined;
  let scopedWorkspace: SigCurveWorkspace = evaluatedWorkspace;

  if (hasExplicitSelection) {
    const derivedOnly = Object.values(resolvedTables).filter(
      (rt) => !evaluatedWorkspace.tables.some((raw) => raw.id === rt.id),
    );
    const lookupWs: SigCurveWorkspace =
      derivedOnly.length > 0
        ? { ...evaluatedWorkspace, tables: [...evaluatedWorkspace.tables, ...derivedOnly] }
        : evaluatedWorkspace;
    const sel = resolveScriptSource(lookupWs, {
      plotId: options.plotId,
      tableId: options.tableId,
      analysisId: options.analysisId,
    });
    selectedTable = sel.table;
    selectedPlot = sel.plot;
    selectedAnalysis = sel.analysis;

    const scopedAnalyses = options.analysisId
      ? (sel.analysis ? [sel.analysis] : [])
      : sel.relevantAnalyses;
    scopedWorkspace = {
      ...evaluatedWorkspace,
      tables: [sel.table],
      plots: sel.plot ? [sel.plot] : [],
      analyses: scopedAnalyses,
    };
  } else if (evaluatedWorkspace.tables.length > 0) {
    try {
      const derivedOnly = Object.values(resolvedTables).filter(
        (rt) => !evaluatedWorkspace.tables.some((raw) => raw.id === rt.id),
      );
      const lookupWs: SigCurveWorkspace =
        derivedOnly.length > 0
          ? { ...evaluatedWorkspace, tables: [...evaluatedWorkspace.tables, ...derivedOnly] }
          : evaluatedWorkspace;
      const sel = resolveScriptSource(lookupWs, {});
      selectedTable = sel.table;
      selectedPlot = sel.plot;
      selectedAnalysis = sel.analysis;
    } catch {
      selectedTable = evaluatedWorkspace.tables[0];
      selectedPlot = evaluatedWorkspace.plots[0];
    }
  }

  const analysisRows = summarizeAnalysisRows(scopedWorkspace);
  const primaryAn = hasExplicitSelection
    ? selectedAnalysis
    : (scopedWorkspace.analyses.find((a) => a.enabled) ?? scopedWorkspace.analyses[0]);
  const primaryRes = primaryAn ? snapshot?.results[primaryAn.id] : undefined;
  const primaryRow =
    (primaryAn ? analysisRows.find((r) => r.analysisId === primaryAn.id) : undefined) ??
    analysisRows[0];

  const primaryPValue =
    primaryRow?.pValue ??
    analysisRows.find((r) => r.pValue !== null)?.pValue ??
    null;

  const assayType = inferAssayType(scopedWorkspace, primaryRes);
  const scopedTables = hasExplicitSelection && selectedTable ? [selectedTable] : evaluatedWorkspace.tables;
  const sampleSize = scopedTables.reduce(
    (sum, t) => sum + countEffectiveTableSampleSize(t),
    0,
  );
  const activeExclusions = scopedTables.reduce(
    (acc, t) => acc + countActiveExclusions(t),
    0,
  );
  const allDiagnostics: readonly GuardrailDiagnostic[] = snapshot?.diagnostics ?? [];
  const allowedNodeIds = hasExplicitSelection
    ? new Set<string>([
        ...(selectedTable ? [selectedTable.id] : []),
        ...(selectedPlot ? [selectedPlot.id, selectedPlot.sourceId] : []),
        ...scopedWorkspace.analyses.map((a) => a.id),
      ])
    : null;
  const diagnostics: readonly GuardrailDiagnostic[] = allowedNodeIds
    ? allDiagnostics.filter((d) => d.targetType === 'workspace' || allowedNodeIds.has(d.targetId))
    : allDiagnostics;
  const criticalCount = diagnostics.filter((d) => d.severity === 'critical').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;

  let integrityStatus: WorkspaceExperimentSummary['integrityStatus'] = 'Verified';
  let integrityLabel = 'Passed (0 critical, 0 warnings)';
  if (criticalCount > 0) {
    integrityStatus = 'Needs Review';
    integrityLabel = `${criticalCount} critical, ${warningCount} warning(s)`;
  } else if (warningCount > 0) {
    integrityStatus = 'Caution';
    integrityLabel = `Passed w/ ${warningCount} warning(s)`;
  } else if (activeExclusions > 0) {
    integrityLabel = `Verified (${activeExclusions} documented exclusion${activeExclusions === 1 ? '' : 's'})`;
  }

  const softwareVersion = snapshot?.engineVersion ?? SIGCURVE_ENGINE_VERSION;
  const software = options.software ?? `SigCurve v${softwareVersion}`;
  const dateIso = (options.createdAt ?? evaluatedWorkspace.updatedAt ?? new Date().toISOString()).slice(
    0,
    10,
  );

  let methodsParagraph = options.methodsParagraph?.trim() ?? '';
  if (!methodsParagraph && !hasExplicitSelection && snapshot?.methodsParagraphs) {
    methodsParagraph = Object.values(snapshot.methodsParagraphs).filter(Boolean).join('\n\n').trim();
  }
  if (!methodsParagraph) {
    try {
      methodsParagraph = generateWorkspaceMethodsSection(
        scopedWorkspace,
        snapshot?.results ?? {},
        resolvedTables,
      ).fullText.trim();
    } catch {
      methodsParagraph = `Data were analyzed and visualized using ${software}.`;
    }
  }

  return {
    title: options.title ?? evaluatedWorkspace.name,
    assayType,
    headlineMetric:
      primaryRow?.headline ??
      `${scopedTables.length} table(s), n = ${sampleSize}`,
    primaryPValue,
    sampleSize,
    activeExclusions,
    criticalCount,
    warningCount,
    integrityStatus,
    integrityLabel,
    software,
    softwareVersion,
    dateIso,
    methodsParagraph,
    analysisRows,
    diagnostics,
    evaluatedWorkspace,
    resolvedTables,
    selectedTable,
    selectedPlot,
    selectedAnalysis,
    scopedTables,
    scopedAnalysisIds: scopedWorkspace.analyses.map((a) => a.id),
  };
}

const MAX_NOTION_EMBED_URL_CHARS = 2000;

function escapeNotionMdCell(raw: string): string {
  return raw.replace(/[\r\n]+/g, ' ').replaceAll('|', '\\|').trim();
}

/**
 * Strictly validate an external Notion URL (`https://` only, no whitespace or ASCII control chars).
 */
function assertSafeHttpsUrl(raw: string, label: string): string {
  // eslint-disable-next-line no-control-regex
  if (!raw || /[\s\x00-\x1F\x7F]/.test(raw)) {
    throw new Error(`Invalid Notion ${label}: URL must not contain whitespace or control characters`);
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid Notion ${label}: malformed URL`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Invalid Notion ${label}: only https:// URLs are allowed (got "${parsed.protocol}")`);
  }
  return raw;
}

function escapeMarkdownLinkTarget(url: string): string {
  return url.replaceAll('(', '%28').replaceAll(')', '%29');
}

/**
 * Export a Notion-pasteable Markdown + LaTeX Electronic Lab Notebook report.
 */
export function exportNotionMarkdown(input: NotionReportInput): string {
  const summary = extractWorkspaceExperimentSummary(input.workspace, {
    title: input.title,
    methodsParagraph: input.methodsParagraph,
    createdAt: input.createdAt,
    plotId: input.plotId,
    tableId: input.tableId,
    analysisId: input.analysisId,
  });
  const ws = summary.evaluatedWorkspace;
  const scopedTables = summary.scopedTables ?? ws.tables;
  const title = summary.title;
  const dateIso = summary.dateIso;
  const totalExclusions = scopedTables.reduce((acc, t) => acc + countActiveExclusions(t), 0);
  const diagnostics: readonly GuardrailDiagnostic[] = summary.diagnostics;
  const scopedPlotCount =
    input.plotId || input.tableId || input.analysisId ? (summary.selectedPlot ? 1 : 0) : ws.plots.length;

  const lines: string[] = [
    `# ${title}`,
    '',
    `> **SigCurve Biostatistics Report** · ${dateIso} · ${scopedTables.length} table(s) · ${summary.analysisRows.length} analysis node(s) · ${scopedPlotCount} figure(s) · ${totalExclusions} active exclusion(s)`,
    '',
  ];

  if (input.notes || ws.description) {
    lines.push(input.notes ?? ws.description ?? '', '');
  }

  lines.push(
    '## Data Tables',
    '',
    '| Table | Archetype | Active Exclusions |',
    '| :--- | :--- | ---: |',
  );
  for (const t of scopedTables) {
    lines.push(`| ${escapeNotionMdCell(t.name)} | \`${t.kind}\` | ${countActiveExclusions(t)} |`);
  }

  const analysisRows = summary.analysisRows;
  if (analysisRows.length > 0) {
    lines.push(
      '',
      '## Statistical Analyses',
      '',
      '| Analysis | Method | Summary |',
      '| :--- | :--- | :--- |',
    );
    for (const row of analysisRows) {
      lines.push(
        `| ${escapeNotionMdCell(row.analysis)} | \`${row.kind}\` | ${escapeNotionMdCell(row.headline)} |`,
      );
    }
    const equations = analysisRows.filter((r) => r.latex);
    if (equations.length > 0) {
      lines.push('', '### Equations & Key Statistics', '');
      for (const eq of equations) {
        lines.push(`**${eq.analysis}**`, '', '$$', eq.latex!, '$$', '');
      }
    }
  }

  // Non-destructive exclusion audit table
  const exEntries = scopedTables.flatMap((t) =>
    t.exclusions.filter((e) => e.active).map((e) => ({ table: t.name, ex: e })),
  );
  if (exEntries.length > 0) {
    lines.push(
      '## Non-Destructive Exclusion Audit Trail',
      '',
      '| Table | Cell | Source | Reason |',
      '| :--- | :--- | :--- | :--- |',
    );
    for (const { table, ex } of exEntries) {
      lines.push(
        `| ${escapeNotionMdCell(table)} | ${escapeNotionMdCell(ex.cellRef.columnId)}[${ex.cellRef.subcolumnIndex}, ${ex.cellRef.rowIndex}] | \`${ex.source}\` | ${escapeNotionMdCell(ex.reason)} |`,
      );
    }
    lines.push('');
  }

  if (diagnostics.length > 0) {
    lines.push('## Methodological Guardrails', '');
    for (const d of diagnostics) {
      lines.push(`- **[${d.severity.toUpperCase()}] ${d.title}**: ${d.message}`);
    }
    lines.push('');
  }

  const methods = summary.methodsParagraph;
  if (methods) {
    lines.push('## Methods Paragraph', '', methods, '');
  }

  if (input.embedUrl) {
    const safeUrl = assertSafeHttpsUrl(input.embedUrl, 'embedUrl');
    lines.push(
      '## Interactive Figure Embed',
      '',
      `[Open Live SigCurve Embed](${escapeMarkdownLinkTarget(safeUrl)})`,
      '',
    );
  }

  return lines.join('\n');
}

// ============================================================================
// Notion API v1 Block Builders (Safe UTF-16 Splitting & 100-Block Pagination)
// ============================================================================

function safeCodePointEnd(str: string, start: number, maxLen: number): number {
  let end = Math.min(str.length, start + maxLen);
  if (end < str.length && end > start) {
    const prev = str.charCodeAt(end - 1);
    const next = str.charCodeAt(end);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      end -= 1;
    }
    if (end === start) {
      end = Math.min(str.length, start + 2);
    }
  }
  return end;
}

function richText(content: string, bold = false): Array<Record<string, unknown>> {
  if (!content) {
    return [
      {
        type: 'text',
        text: { content: '' },
        annotations: { bold },
      },
    ];
  }
  const segments: Array<Record<string, unknown>> = [];
  let offset = 0;
  while (offset < content.length && segments.length < MAX_RICH_TEXT_SEGMENTS_PER_BLOCK) {
    const end = safeCodePointEnd(content, offset, MAX_RICH_TEXT_SEGMENT_CHARS);
    segments.push({
      type: 'text',
      text: { content: content.slice(offset, end) },
      annotations: { bold },
    });
    offset = end;
  }
  return segments;
}

function makeHeading(level: 1 | 2 | 3, text: string): NotionBlock {
  const type = `heading_${level}`;
  return { object: 'block', type, [type]: { rich_text: richText(text) } };
}

function makeParagraph(text: string): NotionBlock {
  return { object: 'block', type: 'paragraph', paragraph: { rich_text: richText(text) } };
}

function makeBullet(text: string): NotionBlock {
  return {
    object: 'block',
    type: 'bulleted_list_item',
    bulleted_list_item: { rich_text: richText(text) },
  };
}

function makeCallout(text: string, emoji = '📈'): NotionBlock {
  return {
    object: 'block',
    type: 'callout',
    callout: {
      rich_text: richText(text),
      icon: { type: 'emoji', emoji },
    },
  };
}

function makeEquationBlock(expression: string): NotionBlock {
  return { object: 'block', type: 'equation', equation: { expression: expression.slice(0, 950) } };
}

function makeCodeBlock(code: string, language: 'r' | 'python' | 'plain text' | 'latex' | 'json'): NotionBlock {
  return {
    object: 'block',
    type: 'code',
    code: {
      rich_text: richText(code),
      language,
    },
  };
}

function makeToggleBlock(label: string, children: NotionBlock[]): NotionBlock {
  return {
    object: 'block',
    type: 'toggle',
    toggle: {
      rich_text: richText(label, true),
      children,
    },
  };
}

function makeTableBlock(headers: string[], rows: string[][]): NotionBlock {
  const width = headers.length;
  const makeRow = (cells: string[], isHeader: boolean) => ({
    object: 'block',
    type: 'table_row',
    table_row: {
      cells: Array.from({ length: width }, (_, i) => richText(cells[i] ?? '', isHeader)),
    },
  });
  return {
    object: 'block',
    type: 'table',
    table: {
      table_width: width,
      has_column_header: true,
      has_row_header: false,
      children: [makeRow(headers, true), ...rows.slice(0, 80).map((r) => makeRow(r, false))],
    },
  };
}

function makeImageBlock(img: { fileUploadId?: string; externalUrl?: string; caption?: string }): NotionBlock {
  const caption = img.caption ? richText(img.caption) : [];
  if (img.fileUploadId) {
    return {
      object: 'block',
      type: 'image',
      image: {
        type: 'file_upload',
        file_upload: { id: img.fileUploadId },
        caption,
      },
    };
  }
  const safeExternalUrl = assertSafeHttpsUrl(img.externalUrl ?? '', 'image.external.url');
  return {
    object: 'block',
    type: 'image',
    image: {
      type: 'external',
      external: { url: safeExternalUrl },
      caption,
    },
  };
}

function paginateNotionBlocks(allBlocks: NotionBlock[]): {
  firstChunk: NotionBlock[];
  remainingChunks: NotionBlock[][];
} {
  const firstChunk = allBlocks.slice(0, MAX_BLOCKS_PER_REQUEST);
  const remainingChunks: NotionBlock[][] = [];
  for (let i = MAX_BLOCKS_PER_REQUEST; i < allBlocks.length; i += MAX_BLOCKS_PER_REQUEST) {
    remainingChunks.push(allBlocks.slice(i, i + MAX_BLOCKS_PER_REQUEST));
  }
  return { firstChunk, remainingChunks };
}

/** Build Notion API v1 blocks for a SigCurve workspace report. */
export function buildNotionBlocks(
  input: NotionReportInput,
  uploadedImages: ReadonlyArray<{ fileUploadId?: string; externalUrl?: string; caption?: string }> = [],
): NotionBlock[] {
  const ws = input.workspace;
  const totalExclusions = ws.tables.reduce((acc, t) => acc + countActiveExclusions(t), 0);
  const blocks: NotionBlock[] = [
    makeCallout(
      `SigCurve Biostatistics Report · ${ws.tables.length} table(s) · ${ws.analyses.length} analysis node(s) · ${ws.plots.length} figure(s) · ${totalExclusions} active exclusion(s)`,
    ),
  ];

  if (input.notes || ws.description) {
    blocks.push(makeParagraph(input.notes ?? ws.description ?? ''));
  }

  for (const img of uploadedImages) {
    if (img.fileUploadId || img.externalUrl) {
      blocks.push(makeImageBlock(img));
    }
  }

  if (ws.tables.length > 0) {
    blocks.push(
      makeHeading(2, 'Data Tables'),
      makeTableBlock(
        ['Table', 'Archetype', 'Exclusions'],
        ws.tables.map((t) => [t.name, t.kind, String(countActiveExclusions(t))]),
      ),
    );
  }

  const analysisRows = summarizeAnalysisRows(ws);
  if (analysisRows.length > 0) {
    blocks.push(
      makeHeading(2, 'Statistical Results'),
      makeTableBlock(
        ['Analysis', 'Method', 'Summary'],
        analysisRows.map((r) => [r.analysis, r.kind, r.headline]),
      ),
    );
    for (const r of analysisRows) {
      if (r.latex) blocks.push(makeEquationBlock(r.latex));
    }
  }

  const methods =
    input.methodsParagraph ??
    Object.values(ws.computedSnapshot?.methodsParagraphs ?? {}).join('\n\n');
  if (methods) {
    blocks.push(makeHeading(2, 'Methods Paragraph'), makeParagraph(methods));
  }

  if (input.embedUrl) {
    const safeEmbedUrl = assertSafeHttpsUrl(input.embedUrl, 'embedUrl');
    if (safeEmbedUrl.length <= MAX_NOTION_EMBED_URL_CHARS) {
      blocks.push(
        makeHeading(2, 'Interactive Figure'),
        { object: 'block', type: 'embed', embed: { url: safeEmbedUrl } },
      );
    } else {
      blocks.push(
        makeCallout(
          `Interactive SigCurve embed URL omitted (${safeEmbedUrl.length} chars exceeds Notion API's ${MAX_NOTION_EMBED_URL_CHARS}-character embed.url limit).`,
          'ℹ️',
        ),
      );
    }
  }

  return blocks;
}

/** Build a paginated Notion API `/v1/pages` payload (`<= 100` blocks per chunk). */
export function buildNotionPagePayload(
  input: NotionReportInput,
  options: {
    parentPageId?: string;
    databaseId?: string;
    uploadedImages?: ReadonlyArray<{ fileUploadId?: string; externalUrl?: string; caption?: string }>;
  },
): {
  payload: Record<string, unknown>;
  remainingChunks: NotionBlock[][];
  totalBlocks: number;
} {
  const title = input.title ?? input.workspace.name;
  const allBlocks = buildNotionBlocks(input, options.uploadedImages);
  const { firstChunk, remainingChunks } = paginateNotionBlocks(allBlocks);

  if (options.databaseId) {
    const dbId = validateNotionId(options.databaseId);
    return {
      payload: {
        parent: { type: 'database_id', database_id: dbId },
        properties: { Name: { title: richText(title) } },
        children: firstChunk,
      },
      remainingChunks,
      totalBlocks: allBlocks.length,
    };
  }

  const pageId = validateNotionId(options.parentPageId ?? '');
  return {
    payload: {
      parent: { type: 'page_id', page_id: pageId },
      properties: { title: { title: richText(title) } },
      children: firstChunk,
    },
    remainingChunks,
    totalBlocks: allBlocks.length,
  };
}

/**
 * Build a rich Notion Experiment Database Row `/v1/pages` payload with structured scientific
 * properties (`Name`, `Assay Type`, `Headline Metric`, `Primary p-value`, `Sample Size (n)`,
 * `Integrity / Assumptions`, `Software`, `Date`) + headline callout, statistical tables,
 * Methods callout, collapsible R & Python reproducible code toggle blocks, and multipart PNG
 * image blocks / placeholders.
 */
export function buildNotionDatabaseRowPayload(
  workspace: SigCurveWorkspace,
  options: NotionDatabaseRowOptions = {},
): NotionDatabaseRowPayloadResult {
  const dbId = options.databaseId?.trim()
    ? validateNotionId(options.databaseId)
    : PLACEHOLDER_NOTION_UUID;

  const summary = extractWorkspaceExperimentSummary(workspace, {
    title: options.title,
    methodsParagraph: options.methodsParagraph,
    createdAt: options.createdAt,
    software: options.software,
    plotId: options.plotId,
    tableId: options.tableId,
    analysisId: options.analysisId,
  });
  const evalWs = summary.evaluatedWorkspace;
  const scopedTables = summary.scopedTables ?? evalWs.tables;
  const isScoped = Boolean(options.plotId || options.tableId || options.analysisId);
  const scopedPlots = isScoped
    ? (summary.selectedPlot ? [summary.selectedPlot] : [])
    : evalWs.plots;
  const titlePropName = options.titlePropertyName?.trim() || 'Name';

  const propertiesPreview: NotionDatabaseRowPropertiesPreview = {
    name: summary.title,
    assayType: summary.assayType,
    headlineMetric: summary.headlineMetric,
    primaryPValue: summary.primaryPValue,
    sampleSize: summary.sampleSize,
    integrityAssumptions: summary.integrityLabel,
    software: summary.software,
    date: summary.dateIso,
  };

  const properties: Record<string, unknown> = {
    [titlePropName]: { title: richText(propertiesPreview.name) },
    'Assay Type': {
      select: { name: propertiesPreview.assayType.replace(/,/g, ';').slice(0, 100) },
    },
    'Headline Metric': { rich_text: richText(propertiesPreview.headlineMetric) },
    'Primary p-value': {
      number:
        propertiesPreview.primaryPValue !== null &&
        Number.isFinite(propertiesPreview.primaryPValue)
          ? Number(propertiesPreview.primaryPValue.toPrecision(6))
          : null,
    },
    'Sample Size (n)': { number: propertiesPreview.sampleSize },
    'Integrity / Assumptions': { rich_text: richText(propertiesPreview.integrityAssumptions) },
    Software: { rich_text: richText(propertiesPreview.software) },
    Date: { date: { start: propertiesPreview.date } },
    ...(options.extraProperties ?? {}),
  };

  const blocks: NotionBlock[] = [];

  // 1. Headline callout
  const pSnippet =
    summary.primaryPValue !== null ? ` · p = ${formatPShort(summary.primaryPValue)}` : '';
  blocks.push(
    makeCallout(
      `${summary.assayType} · ${summary.headlineMetric}${pSnippet} · n = ${summary.sampleSize} · ${summary.integrityLabel}`,
      '🧪',
    ),
  );

  if (options.notes || evalWs.description) {
    blocks.push(makeParagraph(options.notes ?? evalWs.description ?? ''));
  }

  // 2. Uploaded PNG images OR multipart PNG upload placeholders
  const uploadedImages = options.uploadedImages ?? [];
  const imagePlaceholders: Array<{ plotId: string; filename: string; caption: string }> = [];

  if (uploadedImages.length > 0) {
    for (const img of uploadedImages) {
      if (img.fileUploadId || img.externalUrl) {
        blocks.push(makeImageBlock(img));
      }
    }
  } else if (options.includeImagePlaceholders !== false && scopedPlots.length > 0) {
    for (const plot of scopedPlots.slice(0, 4)) {
      const filename = `${slugifyId(plot.name, plot.id)}.png`;
      const caption = `${plot.title ?? plot.name} (${plot.widthMm}×${plot.heightMm} mm)`;
      imagePlaceholders.push({ plotId: plot.id, filename, caption });
      blocks.push(
        makeCallout(
          `[PNG Figure Placeholder: ${filename}] ${caption} — attach rendered PNG via multipart upload.`,
          '🖼️',
        ),
      );
    }
  }

  // 3. Data Tables & Statistical Results tables
  if (scopedTables.length > 0) {
    blocks.push(
      makeHeading(2, 'Data Tables'),
      makeTableBlock(
        ['Table', 'Archetype', 'Sample Size (n)', 'Active Exclusions'],
        scopedTables.map((t) => [
          t.name,
          t.kind,
          String(countEffectiveTableSampleSize(t)),
          String(countActiveExclusions(t)),
        ]),
      ),
    );
  }

  if (summary.analysisRows.length > 0) {
    blocks.push(
      makeHeading(2, 'Statistical Results'),
      makeTableBlock(
        ['Analysis', 'Method', 'Headline Metric', 'p-value'],
        summary.analysisRows.map((r) => [
          r.analysis,
          r.kind,
          r.headline,
          r.pValue !== null ? formatPShort(r.pValue) : '—',
        ]),
      ),
    );
    for (const r of summary.analysisRows) {
      if (r.latex) blocks.push(makeEquationBlock(r.latex));
    }
  }

  // Non-destructive exclusion audit table
  const exEntries = scopedTables.flatMap((t) =>
    t.exclusions.filter((e) => e.active).map((e) => ({ table: t.name, ex: e })),
  );
  if (exEntries.length > 0) {
    blocks.push(
      makeHeading(2, 'Non-Destructive Exclusion Audit Trail'),
      makeTableBlock(
        ['Table', 'Cell', 'Source', 'Reason'],
        exEntries.map(({ table, ex }) => [
          table,
          `${ex.cellRef.columnId}[${ex.cellRef.subcolumnIndex}, ${ex.cellRef.rowIndex}]`,
          ex.source,
          ex.reason,
        ]),
      ),
    );
  }

  // Methodological guardrails
  if (summary.diagnostics.length > 0) {
    blocks.push(makeHeading(2, 'Integrity & Assumptions'));
    for (const d of summary.diagnostics) {
      blocks.push(makeBullet(`[${d.severity.toUpperCase()}] ${d.title}: ${d.message}`));
    }
  }

  // 4. Methods callout
  if (summary.methodsParagraph) {
    blocks.push(
      makeHeading(2, 'Methods'),
      makeCallout(summary.methodsParagraph, '📋'),
    );
  }

  // 5. Collapsible R & Python reproducible code toggle blocks
  if (options.includeCodeToggles !== false && evalWs.tables.length > 0) {
    const codeToggles: NotionBlock[] = [];
    const scriptOpts = {
      plotId: options.plotId,
      tableId: options.tableId,
      analysisId: options.analysisId,
    };
    try {
      const rCode = ejectToRScript(evalWs, scriptOpts);
      codeToggles.push(
        makeToggleBlock('Reproducible R Script (ggplot2 + ggprism)', [makeCodeBlock(rCode, 'r')]),
      );
    } catch {
      // Skip if workspace table cannot be ejected
    }
    try {
      const pyCode = ejectToPythonScript(evalWs, scriptOpts);
      codeToggles.push(
        makeToggleBlock('Reproducible Python Script (scipy + matplotlib)', [
          makeCodeBlock(pyCode, 'python'),
        ]),
      );
    } catch {
      // Skip if workspace table cannot be ejected
    }
    if (codeToggles.length > 0) {
      blocks.push(makeHeading(2, 'Reproducible Code'), ...codeToggles);
    }
  }

  // 6. Optional live interactive embed (Notion API v2022-06-28 enforces embed.url <= 2000 chars)
  if (options.embedUrl) {
    const safeEmbedUrl = assertSafeHttpsUrl(options.embedUrl, 'embedUrl');
    if (safeEmbedUrl.length <= MAX_NOTION_EMBED_URL_CHARS) {
      blocks.push(
        makeHeading(2, 'Interactive Figure'),
        { object: 'block', type: 'embed', embed: { url: safeEmbedUrl } },
      );
    } else {
      blocks.push(
        makeCallout(
          `Interactive SigCurve embed URL omitted (${safeEmbedUrl.length} chars exceeds Notion API's ${MAX_NOTION_EMBED_URL_CHARS}-character embed.url limit).`,
          'ℹ️',
        ),
      );
    }
  }

  const { firstChunk, remainingChunks } = paginateNotionBlocks(blocks);
  return {
    payload: {
      parent: { type: 'database_id', database_id: dbId },
      properties,
      children: firstChunk,
    },
    propertiesPreview,
    imagePlaceholders,
    remainingChunks,
    totalBlocks: blocks.length,
  };
}

// ============================================================================
// Live Notion REST API Transport & Publishers
// ============================================================================

function assertSafeNotionApiBase(apiBaseUrl?: string, hasInjectedFetch?: boolean): string {
  const base = (apiBaseUrl ?? 'https://api.notion.com').replace(/\/+$/, '');
  const parsed = new URL(base);
  if (!hasInjectedFetch && parsed.origin !== 'https://api.notion.com') {
    throw new Error(`Refusing untrusted Notion API origin "${parsed.origin}"`);
  }
  return base;
}

/** Upload PNG bytes via Notion's two-step multipart File Upload API (`/v1/file_uploads`). */
export async function uploadPngToNotion(options: {
  token: string;
  filename: string;
  pngBytes: Uint8Array;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ fileUploadId: string }> {
  const token = options.token.trim();
  if (!token) throw new Error('Notion integration token is required');
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error('Global fetch() is unavailable in this runtime');
  }
  const base = assertSafeNotionApiBase(options.apiBaseUrl, Boolean(options.fetchImpl));
  const safeName = options.filename.replace(/[^a-zA-Z0-9._-]/g, '_') || 'sigcurve-figure.png';

  const createRes = await fetchFn(`${base}/v1/file_uploads`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${token}`,
      'Notion-Version': NOTION_API_VERSION,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      mode: 'single_part',
      filename: safeName,
      content_type: 'image/png',
    }),
  });
  if (!createRes.ok) {
    const errText = redactToken(await createRes.text().catch(() => ''), token);
    throw new Error(`Notion file upload create failed (${createRes.status}): ${errText.slice(0, 240)}`);
  }
  const created = (await createRes.json()) as { id?: string };
  if (!created.id) {
    throw new Error('Notion file upload response omitted upload id');
  }

  const form = new FormData();
  const copy = new Uint8Array(options.pngBytes.byteLength);
  copy.set(options.pngBytes);
  form.append('file', new Blob([copy.buffer], { type: 'image/png' }), safeName);

  const sendRes = await fetchFn(`${base}/v1/file_uploads/${encodeURIComponent(created.id)}/send`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${token}`,
      'Notion-Version': NOTION_API_VERSION,
    },
    body: form,
  });
  if (!sendRes.ok) {
    const errText = redactToken(await sendRes.text().catch(() => ''), token);
    throw new Error(`Notion file upload send failed (${sendRes.status}): ${errText.slice(0, 240)}`);
  }

  return { fileUploadId: created.id };
}

async function uploadPlotAttachments(
  plots: ReadonlyArray<NotionPlotAttachment> | undefined,
  ctx: { token: string; base: string; fetchFn: typeof fetch },
): Promise<{
  uploadedFileIds: string[];
  uploadedImages: Array<{ fileUploadId?: string; externalUrl?: string; caption?: string }>;
  warnings: string[];
}> {
  const warnings: string[] = [];
  const uploadedFileIds: string[] = [];
  const uploadedImages: Array<{ fileUploadId?: string; externalUrl?: string; caption?: string }> = [];

  for (const plot of (plots ?? []).slice(0, 8)) {
    if (plot.pngBytes && plot.pngBytes.byteLength > 0) {
      try {
        const up = await uploadPngToNotion({
          token: ctx.token,
          filename: plot.filename,
          pngBytes: plot.pngBytes,
          apiBaseUrl: ctx.base,
          fetchImpl: ctx.fetchFn,
        });
        uploadedFileIds.push(up.fileUploadId);
        uploadedImages.push({ fileUploadId: up.fileUploadId, caption: plot.caption });
      } catch (err) {
        warnings.push(
          `Skipped PNG upload for ${plot.filename}: ${redactToken(err instanceof Error ? err.message : String(err), ctx.token)}`,
        );
      }
    } else if (plot.externalUrl && plot.externalUrl.startsWith('https://')) {
      uploadedImages.push({ externalUrl: plot.externalUrl, caption: plot.caption });
    }
  }

  return { uploadedFileIds, uploadedImages, warnings };
}

/** Publish or append a SigCurve workspace report (with optional multipart PNG uploads) to Notion. */
export async function publishWorkspaceToNotion(
  input: NotionReportInput,
  options: NotionPublishOptions,
): Promise<NotionPublishResult> {
  const token = options.token.trim();
  if (!token) {
    throw new Error('Notion integration token is missing (set NOTION_TOKEN or SIGCURVE_NOTION_TOKEN)');
  }
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error('Global fetch() is unavailable in this runtime');
  }
  const base = assertSafeNotionApiBase(options.apiBaseUrl, Boolean(options.fetchImpl));

  const targets = [options.parentPageId, options.databaseId, options.appendToPageId].filter(
    (v): v is string => typeof v === 'string' && v.trim().length > 0,
  );
  if (targets.length !== 1) {
    throw new Error('Specify exactly one target: parentPageId, databaseId, or appendToPageId');
  }

  const { uploadedFileIds, uploadedImages, warnings } = await uploadPlotAttachments(options.plots, {
    token,
    base,
    fetchFn,
  });

  if (input.embedUrl && input.embedUrl.length > MAX_NOTION_EMBED_URL_CHARS) {
    warnings.push(
      `Omitted Notion embed block: embedUrl (${input.embedUrl.length} chars) exceeds Notion's ${MAX_NOTION_EMBED_URL_CHARS}-character limit.`,
    );
  }

  const jsonHeaders = {
    Authorization: `Bearer ${token}`,
    'Notion-Version': NOTION_API_VERSION,
    'Content-Type': 'application/json',
  };

  let pageId: string;
  let url: string | undefined;
  let targetType: NotionPublishResult['targetType'];
  let remainingChunks: NotionBlock[][] = [];
  let totalBlocks = 0;

  if (options.appendToPageId) {
    targetType = 'append_page';
    pageId = validateNotionId(options.appendToPageId);
    const allBlocks = buildNotionBlocks(input, uploadedImages);
    totalBlocks = allBlocks.length;
    for (let i = 0; i < allBlocks.length; i += MAX_BLOCKS_PER_REQUEST) {
      remainingChunks.push(allBlocks.slice(i, i + MAX_BLOCKS_PER_REQUEST));
    }
  } else {
    targetType = options.databaseId ? 'database' : 'parent_page';
    const built = buildNotionPagePayload(input, {
      parentPageId: options.parentPageId,
      databaseId: options.databaseId,
      uploadedImages,
    });
    totalBlocks = built.totalBlocks;
    remainingChunks = built.remainingChunks;

    const res = await fetchFn(`${base}/v1/pages`, {
      method: 'POST',
      redirect: 'error',
      headers: jsonHeaders,
      body: JSON.stringify(built.payload),
    });
    if (!res.ok) {
      const errText = redactToken(await res.text().catch(() => ''), token);
      throw new Error(`Notion page creation failed (${res.status}): ${errText.slice(0, 240)}`);
    }
    const created = (await res.json()) as { id?: string; url?: string };
    pageId = created.id ?? '';
    url = created.url;
  }

  // Append remaining chunks (or all chunks in append mode)
  for (const chunk of remainingChunks) {
    const patchRes = await fetchFn(`${base}/v1/blocks/${encodeURIComponent(pageId)}/children`, {
      method: 'PATCH',
      redirect: 'error',
      headers: jsonHeaders,
      body: JSON.stringify({ children: chunk }),
    });
    if (!patchRes.ok) {
      const errText = redactToken(await patchRes.text().catch(() => ''), token);
      throw new Error(`Notion block append failed (${patchRes.status}): ${errText.slice(0, 240)}`);
    }
  }

  return {
    pageId,
    url,
    targetType,
    uploadedFileIds,
    totalBlocks,
    warnings,
  };
}

/**
 * Publish a rich structured SigCurve Experiment Database Row (with properties, statistical tables,
 * Methods callout, collapsible R/Python code toggles, and optional multipart PNG uploads) to a Notion Database.
 */
export async function publishNotionDatabaseRow(
  workspace: SigCurveWorkspace,
  options: PublishNotionDatabaseRowOptions,
): Promise<NotionDatabaseRowPublishResult> {
  const token = options.token.trim();
  if (!token) {
    throw new Error('Notion integration token is missing (set NOTION_TOKEN or SIGCURVE_NOTION_TOKEN)');
  }
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error('Global fetch() is unavailable in this runtime');
  }
  const base = assertSafeNotionApiBase(options.apiBaseUrl, Boolean(options.fetchImpl));
  const databaseId = validateNotionId(options.databaseId);

  const { uploadedFileIds, uploadedImages, warnings } = await uploadPlotAttachments(options.plots, {
    token,
    base,
    fetchFn,
  });

  const built = buildNotionDatabaseRowPayload(workspace, {
    databaseId,
    title: options.title,
    notes: options.notes,
    methodsParagraph: options.methodsParagraph,
    embedUrl: options.embedUrl,
    createdAt: options.createdAt,
    software: options.software,
    titlePropertyName: options.titlePropertyName,
    includeCodeToggles: options.includeCodeToggles,
    includeImagePlaceholders:
      uploadedImages.length > 0 ? false : (options.includeImagePlaceholders ?? false),
    extraProperties: options.extraProperties,
    uploadedImages,
  });

  if (options.embedUrl && options.embedUrl.length > MAX_NOTION_EMBED_URL_CHARS) {
    warnings.push(
      `Omitted Notion embed block: embedUrl (${options.embedUrl.length} chars) exceeds Notion's ${MAX_NOTION_EMBED_URL_CHARS}-character limit.`,
    );
  }

  const jsonHeaders = {
    Authorization: `Bearer ${token}`,
    'Notion-Version': NOTION_API_VERSION,
    'Content-Type': 'application/json',
  };

  const res = await fetchFn(`${base}/v1/pages`, {
    method: 'POST',
    redirect: 'error',
    headers: jsonHeaders,
    body: JSON.stringify(built.payload),
  });
  if (!res.ok) {
    const errText = redactToken(await res.text().catch(() => ''), token);
    throw new Error(`Notion database row creation failed (${res.status}): ${errText.slice(0, 240)}`);
  }
  const created = (await res.json()) as { id?: string; url?: string };
  const pageId = created.id ?? '';

  for (const chunk of built.remainingChunks) {
    const patchRes = await fetchFn(`${base}/v1/blocks/${encodeURIComponent(pageId)}/children`, {
      method: 'PATCH',
      redirect: 'error',
      headers: jsonHeaders,
      body: JSON.stringify({ children: chunk }),
    });
    if (!patchRes.ok) {
      const errText = redactToken(await patchRes.text().catch(() => ''), token);
      throw new Error(`Notion block append failed (${patchRes.status}): ${errText.slice(0, 240)}`);
    }
  }

  return {
    pageId,
    url: created.url,
    targetType: 'database',
    uploadedFileIds,
    totalBlocks: built.totalBlocks,
    warnings,
    propertiesPreview: built.propertiesPreview,
  };
}

// ============================================================================
// Notion Table Importer (Markdown Pipe-Tables OR Notion Database Query JSON)
// ============================================================================

const XY_FIRST_HEADER_RE =
  /^(?:x|x\b|time|day|days|hour|hours|hr|hrs|min|mins|minute|minutes|sec|secs|second|seconds|week|weeks|month|months|conc|concentration|dose|log\d*|log₁₀|log10|dilution|wavelength|nm|temp|temperature|substrate|\[.+\])/i;

function stripMarkdownDecorations(raw: string): string {
  return raw
    .trim()
    .replace(/^`(.*)`$/, '$1')
    .replace(/^\*\*(.*)\*\*$/, '$1')
    .replace(/^__(.*)__$/, '$1')
    .replace(/^\*(.*)\*$/, '$1')
    .replace(/^_(.*)_$/, '$1')
    .replace(/^\$(.*)\$$/, '$1')
    .trim();
}

function isMissingCellToken(raw: string | number | boolean | null | undefined): boolean {
  if (raw === null || raw === undefined) return true;
  if (typeof raw === 'number') return !Number.isFinite(raw);
  if (typeof raw === 'boolean') return false;
  const cleaned = stripMarkdownDecorations(raw).trim();
  return !cleaned || /^(?:na|n\/a|null|none|nan|missing|nd|—|--|-)$/i.test(cleaned);
}

function parseTableNumericCell(raw: string | number | boolean | null | undefined): number | null {
  if (isMissingCellToken(raw) || typeof raw === 'boolean') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;

  const cleaned = stripMarkdownDecorations(String(raw))
    .replaceAll('\u2212', '-') // Unicode minus
    .replaceAll('\u2013', '-') // en-dash
    .trim();

  // Strip thousands commas (e.g. "1,234.56") but preserve simple numeric syntax
  const normalized = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(cleaned)
    ? cleaned.replaceAll(',', '')
    : cleaned;

  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(normalized)) {
    return null;
  }
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

function extractNotionPropertyValue(prop: unknown): string | number | null {
  if (prop === null || prop === undefined) return null;
  if (typeof prop === 'number') return Number.isFinite(prop) ? prop : null;
  if (typeof prop === 'string') return prop.trim() || null;
  if (typeof prop === 'boolean') return prop ? 'true' : 'false';
  if (typeof prop !== 'object') return null;

  const obj = prop as Record<string, unknown>;
  const type = typeof obj.type === 'string' ? obj.type : undefined;

  const joinRichText = (arr: unknown): string | null => {
    if (!Array.isArray(arr)) return null;
    const text = arr
      .map((seg) => {
        if (!seg || typeof seg !== 'object') return '';
        const s = seg as Record<string, unknown>;
        if (typeof s.plain_text === 'string') return s.plain_text;
        const txt = s.text as Record<string, unknown> | undefined;
        return typeof txt?.content === 'string' ? txt.content : '';
      })
      .join('')
      .trim();
    return text || null;
  };

  if (type === 'number' || ('number' in obj && !type)) {
    return typeof obj.number === 'number' && Number.isFinite(obj.number) ? obj.number : null;
  }
  if (type === 'title' || Array.isArray(obj.title)) {
    return joinRichText(obj.title);
  }
  if (type === 'rich_text' || Array.isArray(obj.rich_text)) {
    return joinRichText(obj.rich_text);
  }
  if (type === 'select' || (obj.select && typeof obj.select === 'object')) {
    const sel = obj.select as Record<string, unknown> | null;
    return typeof sel?.name === 'string' ? sel.name : null;
  }
  if (type === 'status' || (obj.status && typeof obj.status === 'object')) {
    const st = obj.status as Record<string, unknown> | null;
    return typeof st?.name === 'string' ? st.name : null;
  }
  if (type === 'multi_select' || Array.isArray(obj.multi_select)) {
    const arr = obj.multi_select as Array<Record<string, unknown>>;
    const names = arr
      .map((item) => (typeof item?.name === 'string' ? item.name : ''))
      .filter(Boolean);
    return names.length > 0 ? names.join('; ') : null;
  }
  if (type === 'checkbox') {
    return typeof obj.checkbox === 'boolean' ? (obj.checkbox ? 'true' : 'false') : null;
  }
  if (type === 'date' || (obj.date && typeof obj.date === 'object')) {
    const d = obj.date as Record<string, unknown> | null;
    return typeof d?.start === 'string' ? d.start : null;
  }
  if (type === 'formula' && obj.formula && typeof obj.formula === 'object') {
    const f = obj.formula as Record<string, unknown>;
    if (typeof f.number === 'number' && Number.isFinite(f.number)) return f.number;
    if (typeof f.string === 'string') return f.string.trim() || null;
    if (typeof f.boolean === 'boolean') return f.boolean ? 'true' : 'false';
    const fd = f.date as Record<string, unknown> | null | undefined;
    return typeof fd?.start === 'string' ? fd.start : null;
  }
  if (type === 'rollup' && obj.rollup && typeof obj.rollup === 'object') {
    const r = obj.rollup as Record<string, unknown>;
    if (typeof r.number === 'number' && Number.isFinite(r.number)) return r.number;
    const rd = r.date as Record<string, unknown> | null | undefined;
    return typeof rd?.start === 'string' ? rd.start : null;
  }
  if (type === 'unique_id' && obj.unique_id && typeof obj.unique_id === 'object') {
    const u = obj.unique_id as Record<string, unknown>;
    if (typeof u.number === 'number') {
      return typeof u.prefix === 'string' && u.prefix ? `${u.prefix}-${u.number}` : String(u.number);
    }
  }
  if (type === 'url' && typeof obj.url === 'string') return obj.url;
  if (type === 'email' && typeof obj.email === 'string') return obj.email;
  if (type === 'phone_number' && typeof obj.phone_number === 'string') return obj.phone_number;

  return null;
}

function splitMarkdownPipeRow(line: string): string[] {
  const trimmed = line.trim();
  let inner = trimmed;
  if (inner.startsWith('|')) inner = inner.slice(1);
  if (inner.endsWith('|') && !inner.endsWith('\\|')) inner = inner.slice(0, -1);

  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] === '\\' && inner[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (inner[i] === '|') {
      cells.push(stripMarkdownDecorations(cur));
      cur = '';
    } else {
      cur += inner[i];
    }
  }
  cells.push(stripMarkdownDecorations(cur));
  return cells;
}

function isMarkdownSeparatorLine(line: string): boolean {
  const cells = splitMarkdownPipeRow(line);
  return cells.length >= 1 && cells.every((c) => /^:?-{2,}:?$/.test(c.trim()));
}

function parseNotionMarkdownPipeTable(text: string): {
  title?: string;
  headers: string[];
  rows: Array<Array<string | number | null>>;
} | null {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  let headingTitle: string | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (/^#{1,3}\s+/.test(line)) {
      headingTitle = line.replace(/^#{1,3}\s+/, '').trim();
      continue;
    }

    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      lines[i + 1].includes('|') &&
      isMarkdownSeparatorLine(lines[i + 1])
    ) {
      const headers = splitMarkdownPipeRow(line).map((h, idx) => h || `Column ${idx + 1}`);
      const rows: Array<Array<string | number | null>> = [];
      let j = i + 2;
      while (j < lines.length) {
        const rowLine = lines[j].trim();
        if (!rowLine || !rowLine.includes('|')) break;
        const rawCells = splitMarkdownPipeRow(rowLine);
        const padded: Array<string | number | null> = Array.from(
          { length: headers.length },
          (_, ci) => {
            const val = rawCells[ci] ?? '';
            return val.trim() === '' ? null : val;
          },
        );
        rows.push(padded);
        j += 1;
      }
      if (headers.length > 0 && rows.length > 0) {
        return { title: headingTitle, headers, rows };
      }
    }
  }
  return null;
}

function parseNotionDatabaseQueryJson(rawObj: unknown): {
  title?: string;
  headers: string[];
  rows: Array<Array<string | number | null>>;
} | null {
  if (!rawObj || typeof rawObj !== 'object') return null;

  let records: unknown[] | null = null;
  let dbTitle: string | undefined;

  if (Array.isArray(rawObj)) {
    records = rawObj;
  } else {
    const obj = rawObj as Record<string, unknown>;
    if (Array.isArray(obj.results)) {
      records = obj.results;
      if (typeof obj.title === 'string' && obj.title.trim()) {
        dbTitle = obj.title.trim();
      }
    } else if (obj.properties && typeof obj.properties === 'object') {
      records = [obj];
    }
  }

  if (!records || records.length === 0) return null;

  const propMaps: Array<Record<string, unknown>> = [];
  let titleColName: string | undefined;
  const colOrder: string[] = [];
  const colSeen = new Set<string>();

  for (const item of records) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const props =
      rec.properties && typeof rec.properties === 'object' && !Array.isArray(rec.properties)
        ? (rec.properties as Record<string, unknown>)
        : rec;

    propMaps.push(props);
    for (const [k, v] of Object.entries(props)) {
      if (!colSeen.has(k)) {
        colSeen.add(k);
        colOrder.push(k);
      }
      if (
        !titleColName &&
        v &&
        typeof v === 'object' &&
        ((v as Record<string, unknown>).type === 'title' ||
          Array.isArray((v as Record<string, unknown>).title))
      ) {
        titleColName = k;
      }
    }
  }

  if (colOrder.length === 0 || propMaps.length === 0) return null;

  // Put title column first for readability when present
  const headers = titleColName
    ? [titleColName, ...colOrder.filter((c) => c !== titleColName)]
    : colOrder;

  const rows = propMaps.map((props) => headers.map((h) => extractNotionPropertyValue(props[h])));
  return { title: dbTitle, headers, rows };
}

function buildDataTableFromGrid(
  headers: string[],
  rows: Array<Array<string | number | null>>,
  options: ImportNotionTableOptions,
  detectedTitle?: string,
): DataTable {
  const tableName = options.tableName?.trim() || detectedTitle || 'Notion Imported Table';
  const tableId = options.tableId?.trim() || `tbl-${slugifyId(tableName, 'notion-import')}`;
  const preferred = options.preferredKind ?? 'auto';

  // Classify each column by numeric parseability
  const colStats = headers.map((name, ci) => {
    let nonEmpty = 0;
    let numericCount = 0;
    const parsedNums: Array<number | null> = [];
    const rawVals: Array<string | number | null> = [];

    for (const row of rows) {
      const cell = row[ci] ?? null;
      if (isMissingCellToken(cell)) {
        parsedNums.push(null);
        rawVals.push(null);
        continue;
      }
      const num = parseTableNumericCell(cell);
      parsedNums.push(num);
      nonEmpty += 1;
      if (num !== null) {
        numericCount += 1;
        rawVals.push(num);
      } else {
        rawVals.push(typeof cell === 'string' ? stripMarkdownDecorations(cell) : String(cell));
      }
    }
    const isNumeric = nonEmpty > 0 && numericCount === nonEmpty;
    return { name, isNumeric, nonEmpty, parsedNums, rawVals };
  });

  const allNumeric = colStats.length > 0 && colStats.every((c) => c.isNumeric);
  const firstIsLabelRestNumeric =
    colStats.length >= 2 &&
    !colStats[0].isNumeric &&
    colStats.slice(1).every((c) => c.isNumeric);

  const uniqueId = (name: string, idx: number, used: Set<string>): string => {
    const base = slugifyId(name, `col-${idx + 1}`);
    let candidate = base;
    let n = 2;
    while (used.has(candidate)) {
      candidate = `${base}-${n++}`;
    }
    used.add(candidate);
    return candidate;
  };

  // 1. XY Table (explicit preference OR all numeric with X/Dose/Time/Log first column)
  if (
    preferred === 'xy' ||
    (preferred === 'auto' &&
      allNumeric &&
      colStats.length >= 2 &&
      XY_FIRST_HEADER_RE.test(colStats[0].name.trim()))
  ) {
    const usedIds = new Set<string>(['__x__']);
    const xyTable: XYTable = {
      id: tableId,
      name: tableName,
      kind: 'xy',
      xTitle: colStats[0].name,
      xFormat: 'numbers',
      xValues: colStats[0].parsedNums,
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: colStats.slice(1).map((col, idx) => ({
        id: uniqueId(col.name, idx, usedIds),
        name: col.name,
        subcolumns: [col.parsedNums],
      })),
      exclusions: [],
    };
    return xyTable;
  }

  // 2. Column Table (all numeric columns OR first column row titles + remaining numeric)
  if (
    preferred === 'column' ||
    (preferred === 'auto' && (allNumeric || firstIsLabelRestNumeric))
  ) {
    const usedIds = new Set<string>();
    const hasRowTitles = firstIsLabelRestNumeric && (preferred === 'auto' || preferred === 'column');
    const numericCols = hasRowTitles ? colStats.slice(1) : colStats;
    const colTable: ColumnTable = {
      id: tableId,
      name: tableName,
      kind: 'column',
      ...(hasRowTitles
        ? {
            rowTitles: colStats[0].rawVals.map((v, idx) =>
              v === null ? `Row ${idx + 1}` : String(v),
            ),
          }
        : {}),
      columns: numericCols.map((col, idx) => ({
        id: uniqueId(col.name, idx, usedIds),
        name: col.name,
        values: col.parsedNums,
      })),
      exclusions: [],
    };
    return colTable;
  }

  // 3. Multiple Variables Table (mixed numeric + categorical/ID columns, e.g. Notion Databases)
  const usedIds = new Set<string>();
  const mvCols: MultiVarColumn[] = colStats.map((col, idx) => {
    const colId = uniqueId(col.name, idx, usedIds);
    if (col.isNumeric) {
      return {
        id: colId,
        name: col.name,
        kind: 'numeric',
        values: col.parsedNums,
      };
    }
    const nonNullStrings = col.rawVals
      .filter((v): v is string | number => v !== null)
      .map(String);
    const uniqueStrings = Array.from(new Set(nonNullStrings));
    const looksLikeId =
      idx === 0 &&
      uniqueStrings.length === nonNullStrings.length &&
      /^(?:id|name|sample|subject|patient|experiment|construct|well|title)$/i.test(col.name.trim());
    return {
      id: colId,
      name: col.name,
      kind: looksLikeId ? 'id' : 'categorical',
      values: col.rawVals,
      ...(looksLikeId ? {} : { levels: uniqueStrings }),
    };
  });

  const mvTable: MultipleVariablesTable = {
    id: tableId,
    name: tableName,
    kind: 'multiple_variables',
    columns: mvCols,
    exclusions: [],
  };
  return mvTable;
}

/**
 * Parse a pasted Notion Markdown pipe-table OR Notion Database Query JSON (`results[].properties`)
 * directly into a clean, schema-valid SigCurve `DataTable` (`xy`, `column`, or `multiple_variables`).
 */
export function importFromNotionTable(
  input: string | Record<string, unknown>,
  options: ImportNotionTableOptions = {},
): DataTable {
  if (typeof input === 'object' && input !== null) {
    const parsed = parseNotionDatabaseQueryJson(input);
    if (!parsed) {
      throw new Error(
        'Could not parse Notion Database JSON: expected `{ results: [{ properties: ... }] }` with at least one row.',
      );
    }
    return buildDataTableFromGrid(parsed.headers, parsed.rows, options, parsed.title);
  }

  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('Notion table input is empty.');
  }

  const trimmed = input.trim();

  // Attempt Notion Database Query JSON first when input begins with `{` or `[`
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const jsonObj = JSON.parse(trimmed) as unknown;
      const parsed = parseNotionDatabaseQueryJson(jsonObj);
      if (parsed) {
        return buildDataTableFromGrid(parsed.headers, parsed.rows, options, parsed.title);
      }
    } catch {
      // Fall through to Markdown pipe-table parser
    }
  }

  const parsedMd = parseNotionMarkdownPipeTable(trimmed);
  if (parsedMd) {
    return buildDataTableFromGrid(parsedMd.headers, parsedMd.rows, options, parsedMd.title);
  }

  throw new Error(
    'Unrecognized Notion table input: provide a Notion Markdown pipe-table (`| Col A | Col B |`) or Notion Database Query JSON (`{ "results": [{ "properties": ... }] }`).',
  );
}
