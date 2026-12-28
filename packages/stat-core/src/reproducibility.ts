/**
 * Pure-TypeScript Reproducibility, SHA-256 Digest, AI-vs-User Provenance Audit,
 * and Cross-Version Study Snapshot Locking (`@sigcurve/stat-core`).
 *
 * Zero Node builtins, zero DOM dependencies.
 * Runs in Browser, Tauri Desktop, CLI, and MCP Server, with tolerance-backed
 * cross-JS-engine numeric-equivalence verification (V8 vs JavaScriptCore).
 */

import { evaluateWorkspace } from './dag/evaluator.js';
import type {
  AnalysisResult,
  CellAnnotation,
  CellExclusion,
  ComputedWorkspaceSnapshot,
  DataTable,
  ProvenanceEntry,
  ProvenanceScope,
  ReproducibilityLock,
  SigCurveWorkspace,
} from './schema/types.js';
import { SIGCURVE_ENGINE_VERSION } from './version.js';

export { SIGCURVE_ENGINE_VERSION };

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function compareUtf16(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

// ============================================================================
// 1. Pure-TypeScript Synchronous FIPS 180-4 SHA-256
// ============================================================================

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

const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

/**
 * Compute lowercase 64-char hex SHA-256 digest synchronously over UTF-8 text or raw bytes.
 */
export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const len = bytes.length;
  const bitLenHi = Math.floor(len / 0x20000000); // floor((len * 8) / 2^32)
  const bitLenLo = (len << 3) >>> 0;

  // Pad with 0x80, zero bytes, and 64-bit big-endian bit length to multiple of 64 bytes.
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = SHA256_INIT[0]!;
  let h1 = SHA256_INIT[1]!;
  let h2 = SHA256_INIT[2]!;
  let h3 = SHA256_INIT[3]!;
  let h4 = SHA256_INIT[4]!;
  let h5 = SHA256_INIT[5]!;
  let h6 = SHA256_INIT[6]!;
  let h7 = SHA256_INIT[7]!;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = (rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)) >>> 0;
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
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

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

// ============================================================================
// 2. Canonical Deterministic JSON Serialization
// ============================================================================

export interface CanonicalJsonOptions {
  /**
   * When true, encode NaN / +Infinity / -Infinity as distinct tagged strings
   * instead of `null` so non-finite statistical outputs never collide in digests.
   */
  preserveNonFiniteTags?: boolean;
  /** Optional key filter for stripping volatile fields safely inside the circular-checked walker. */
  omitKeys?: ReadonlySet<string>;
}

function isPlainObject(obj: object): boolean {
  const proto = Object.getPrototypeOf(obj);
  return proto === Object.prototype || proto === null;
}

/**
 * Deterministic JSON serialization with UTF-16 sorted keys, `-0` normalized to `0`,
 * sparse-array safety, non-plain-object rejection, and circular reference detection.
 */
export function canonicalJsonStringify(
  value: unknown,
  options: CanonicalJsonOptions = {},
): string {
  const seen = new WeakSet<object>();
  const tagNonFinite = Boolean(options.preserveNonFiniteTags);
  const omitKeys = options.omitKeys;

  const serialize = (val: unknown): string | undefined => {
    if (val === null) return 'null';
    const t = typeof val;
    if (t === 'boolean') return val ? 'true' : 'false';
    if (t === 'number') {
      const n = val as number;
      if (!Number.isFinite(n)) {
        if (!tagNonFinite) return 'null';
        if (Number.isNaN(n)) return '"__sigcurve_NaN__"';
        return n > 0 ? '"__sigcurve_PosInf__"' : '"__sigcurve_NegInf__"';
      }
      return Object.is(n, -0) ? '0' : String(n);
    }
    if (t === 'string') return JSON.stringify(val);
    if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;
    if (t === 'bigint') {
      throw new Error('Cannot canonically serialize bigint values');
    }

    const obj = val as object;
    if (seen.has(obj)) {
      throw new Error('Cannot canonically serialize circular object structure');
    }
    seen.add(obj);
    try {
      if (Array.isArray(obj)) {
        const parts: string[] = [];
        for (let i = 0; i < obj.length; i++) {
          parts.push(i in obj ? (serialize(obj[i]) ?? 'null') : 'null');
        }
        return `[${parts.join(',')}]`;
      }
      if (!isPlainObject(obj)) {
        throw new Error(
          `Cannot canonically serialize non-plain object (${Object.prototype.toString.call(obj)})`,
        );
      }
      const rec = obj as Record<string, unknown>;
      const keys = Object.keys(rec).sort(compareUtf16);
      const entries: string[] = [];
      for (const k of keys) {
        if (omitKeys?.has(k)) continue;
        const s = serialize(rec[k]);
        if (s !== undefined) {
          entries.push(`${JSON.stringify(k)}:${s}`);
        }
      }
      return `{${entries.join(',')}}`;
    } finally {
      seen.delete(obj);
    }
  };

  return serialize(value) ?? 'null';
}

// ============================================================================
// 3. Monotonic-Severity Provenance Scope Classification & AI Integrity Audit
// ============================================================================

const SCOPE_SEVERITY: Readonly<Record<ProvenanceScope, number>> = {
  metadata: 10,
  export: 15,
  snapshot: 20,
  layout: 25,
  styling: 30,
  analysis: 40,
  unknown: 60,
  transform: 70,
  exclusion: 80,
  raw_data: 90,
};

const EXACT_RAW_DATA_ACTIONS = new Set<string>([
  'create_table',
  'edit_table',
  'update_table',
  'delete_table',
  'duplicate_table',
  'rename_table_column',
  'update_cells',
  'edit_cell',
  'set_cell',
  'paste_cells',
  'clear_table',
  'import_file',
  'import_append',
  'import_notion_table',
  'notion_import',
  'pivot_tidy_csv',
  'clone_family_template',
  'clone_empty_template',
  'receive_handoff',
  'ws_sync_data_change',
]);

const EXACT_EXCLUSION_ACTIONS = new Set<string>([
  'toggle_exclusion',
  'exclude_point',
  'exclude_cell',
  'exclude_row',
  'detect_outliers',
  'apply_rout',
  'apply_grubbs',
  'apply_rout_exclusions',
  'ws_sync_exclusion_change',
]);

const EXACT_TRANSFORM_ACTIONS = new Set<string>([
  'create_transform',
  'add_transform',
  'edit_transform',
  'update_transform',
  'delete_transform',
  'duplicate_transform',
  'apply_transform',
  'ws_sync_transform_change',
]);

const EXACT_ANALYSIS_ACTIONS = new Set<string>([
  'create_analysis',
  'add_analysis',
  'edit_analysis',
  'update_analysis',
  'delete_analysis',
  'duplicate_analysis',
  'run_analysis',
  'auto_analyze',
  'auto_analyze_study',
  'run_auto_analyze',
  'run_fit',
  'fit_nonlinear',
  'fit_curve',
  'run_statistical_test',
  'compare_models',
  'compare_fits',
  'interpolate',
  'verify_math',
  'audit_peer_review',
  'reviewer_fix',
  'reviewer_fix_all_safe',
  'apply_safe_fixes',
  'apply_safe_integrity_fixes',
]);

const EXACT_STYLING_ACTIONS = new Set<string>([
  'create_plot',
  'edit_plot',
  'update_plot',
  'delete_plot',
  'duplicate_plot',
  'configure_plot',
  'style_copy',
  'copy_graph_style',
  'toggle_brackets',
  'apply_critique_fixes',
  'critique_and_fix_figure',
  'move_bracket',
  'move_legend',
  'set_journal_preset',
  'set_palette',
  'set_plot_style',
  'set_error_bar',
  'set_title',
  'set_axis_label',
  'set_theme',
]);

const EXACT_LAYOUT_ACTIONS = new Set<string>([
  'create_layout',
  'add_layout',
  'edit_layout',
  'update_layout',
  'delete_layout',
  'duplicate_layout',
  'arrange_layout',
  'compose_layout',
]);

const EXACT_SNAPSHOT_ACTIONS = new Set<string>([
  'lock_reproducibility_snapshot',
  'unlock_reproducibility_snapshot',
]);

const EXACT_EXPORT_ACTIONS = new Set<string>([
  'export_repro_bundle',
  'export_figure',
  'export_file',
  'eject_code',
  'notion_publish',
  'eln_export',
]);

const EXACT_METADATA_ACTIONS = new Set<string>([
  'create_workspace',
  'init_workspace',
  'rename_workspace',
  'rename_entity',
  'update_workspace',
  'add_note',
  'update_note',
  'delete_note',
  'undo',
  'redo',
]);

const SAFE_STYLING_AI_PATCH_OPS = new Set<string>([
  'set_journal_preset',
  'set_palette',
  'set_plot_style',
  'set_error_bar',
  'set_title',
  'set_axis_label',
  'toggle_brackets',
  'update_plot',
  'set_theme',
]);

const SAFE_ANALYSIS_AI_PATCH_OPS = new Set<string>([
  'auto_analyze',
  'run_auto_analyze',
  'run_fit',
  'fit_nonlinear',
  'add_analysis',
  'apply_safe_fixes',
]);

// Word-bounded fallback regexes (avoiding substring false alarms like `color` matching `col` or `arrow` matching `row`)
const FALLBACK_RAW_DATA_RE =
  /(?:^|[:_-])(cell|cells|table|tables|values?|rows?|cols?|columns?|csv|tsv|xlsx|pzfx|prism|import|paste|handoff)(?:$|[:_-])/i;
const FALLBACK_EXCLUSION_RE = /(?:^|[:_-])(exclu[a-z]*|outliers?|rout|grubbs)(?:$|[:_-])/i;
const FALLBACK_TRANSFORM_RE = /(?:^|[:_-])(transforms?|prune_rows|formula_col)(?:$|[:_-])/i;

function inferScopeFromActionString(rawAction: string): ProvenanceScope {
  const a = rawAction.trim().toLowerCase();
  if (!a) return 'unknown';

  // Check exact action sets first
  if (EXACT_SNAPSHOT_ACTIONS.has(a)) return 'snapshot';
  if (EXACT_EXCLUSION_ACTIONS.has(a)) return 'exclusion';
  if (EXACT_RAW_DATA_ACTIONS.has(a)) return 'raw_data';
  if (EXACT_TRANSFORM_ACTIONS.has(a)) return 'transform';
  if (EXACT_ANALYSIS_ACTIONS.has(a)) return 'analysis';
  if (EXACT_STYLING_ACTIONS.has(a)) return 'styling';
  if (EXACT_LAYOUT_ACTIONS.has(a)) return 'layout';
  if (EXACT_EXPORT_ACTIONS.has(a)) return 'export';
  if (EXACT_METADATA_ACTIONS.has(a)) return 'metadata';

  // High-risk keyword guards MUST take priority over prefix shortcuts (e.g. `guardrail:exclude_points`, `plot:edit_cells`)
  if (FALLBACK_EXCLUSION_RE.test(a)) return 'exclusion';
  if (FALLBACK_RAW_DATA_RE.test(a)) return 'raw_data';
  if (FALLBACK_TRANSFORM_RE.test(a)) return 'transform';

  if (a.startsWith('guardrail:')) return 'analysis';
  if (a.startsWith('plot:')) return 'styling';
  if (a.startsWith('layout:')) return 'layout';
  if (a.startsWith('export_') || a.startsWith('eject_')) return 'export';

  return 'unknown';
}

/**
 * Classifies a provenance entry's mutation scope defensively with monotonic severity.
 * An explicit `entry.scope` can only RAISE severity (e.g. flagging a custom action as `raw_data`),
 * never LOWER an `unknown`, `transform`, `exclusion`, or `raw_data` action into harmless `styling`.
 */
export function classifyProvenanceEntry(entry: ProvenanceEntry): ProvenanceScope {
  const actionLower = entry.action.trim().toLowerCase();

  let inferred: ProvenanceScope;
  if (actionLower === 'apply_ai_patch') {
    const rawOps = entry.details?.ops;
    if (!Array.isArray(rawOps) || rawOps.length === 0) {
      inferred = 'unknown';
    } else {
      const ops = rawOps.filter((x): x is string => typeof x === 'string').map((s) => s.trim().toLowerCase());
      if (ops.length !== rawOps.length) {
        inferred = 'unknown';
      } else if (ops.some((op) => EXACT_RAW_DATA_ACTIONS.has(op) || FALLBACK_RAW_DATA_RE.test(op))) {
        inferred = 'raw_data';
      } else if (ops.some((op) => EXACT_EXCLUSION_ACTIONS.has(op) || FALLBACK_EXCLUSION_RE.test(op))) {
        inferred = 'exclusion';
      } else if (ops.some((op) => EXACT_TRANSFORM_ACTIONS.has(op) || FALLBACK_TRANSFORM_RE.test(op))) {
        inferred = 'transform';
      } else if (ops.every((op) => SAFE_STYLING_AI_PATCH_OPS.has(op) || SAFE_ANALYSIS_AI_PATCH_OPS.has(op))) {
        inferred = ops.some((op) => SAFE_ANALYSIS_AI_PATCH_OPS.has(op)) ? 'analysis' : 'styling';
      } else {
        inferred = 'unknown';
      }
    }
  } else {
    inferred = inferScopeFromActionString(actionLower);
  }

  // Monotonic severity: explicit scope may only escalate, never downgrade
  if (entry.scope && SCOPE_SEVERITY[entry.scope] > SCOPE_SEVERITY[inferred]) {
    return entry.scope;
  }
  return inferred;
}

// ============================================================================
// 4. Canonical Scientific Digests, Numeric Summaries & Snapshot Lock / Verify
// ============================================================================

function canonicalizeActiveExclusions(exclusions: readonly CellExclusion[]) {
  return exclusions
    .filter((ex) => ex.active)
    .map((ex) => ({
      cellRef: ex.cellRef,
      source: ex.source,
      reason: ex.reason,
      ...(ex.ruleDetail ? { ruleDetail: ex.ruleDetail } : {}),
    }))
    .sort((a, b) => compareUtf16(canonicalJsonStringify(a), canonicalJsonStringify(b)));
}

function canonicalizeCellAnnotations(annotations: readonly CellAnnotation[]) {
  return annotations
    .map((ann) => ({
      cellRef: ann.cellRef,
      rawText: ann.rawText,
      kind: ann.kind,
      ...(ann.operator !== undefined ? { operator: ann.operator } : {}),
      ...(ann.limit !== undefined ? { limit: ann.limit } : {}),
    }))
    .sort((a, b) => compareUtf16(canonicalJsonStringify(a), canonicalJsonStringify(b)));
}

function canonicalizeScientificTable(tbl: DataTable): Record<string, unknown> {
  const base = {
    id: tbl.id,
    kind: tbl.kind,
    exclusions: canonicalizeActiveExclusions(tbl.exclusions),
    ...(tbl.cellAnnotations && tbl.cellAnnotations.length > 0
      ? { cellAnnotations: canonicalizeCellAnnotations(tbl.cellAnnotations) }
      : {}),
  };

  switch (tbl.kind) {
    case 'xy':
      return {
        ...base,
        xFormat: tbl.xFormat,
        xValues: tbl.xValues,
        subcolumnFormat: tbl.subcolumnFormat,
        subcolumnCount: tbl.subcolumnCount,
        series: tbl.series.map((s) => ({
          id: s.id,
          name: s.name,
          subcolumns: s.subcolumns,
          ...(s.subcolumnLabels ? { subcolumnLabels: s.subcolumnLabels } : {}),
        })),
      };
    case 'column':
      return {
        ...base,
        ...(tbl.matchedRows !== undefined ? { matchedRows: tbl.matchedRows } : {}),
        columns: tbl.columns.map((c) => ({
          id: c.id,
          name: c.name,
          values: c.values,
        })),
      };
    case 'grouped':
      return {
        ...base,
        rowLabels: tbl.rowLabels,
        subcolumnFormat: tbl.subcolumnFormat,
        subcolumnCount: tbl.subcolumnCount,
        ...(tbl.repeatedMeasures ? { repeatedMeasures: tbl.repeatedMeasures } : {}),
        groups: tbl.groups.map((g) => ({
          id: g.id,
          name: g.name,
          subcolumns: g.subcolumns,
          ...(g.subcolumnLabels ? { subcolumnLabels: g.subcolumnLabels } : {}),
        })),
      };
    case 'nested':
      return {
        ...base,
        groups: tbl.groups.map((g) => ({
          id: g.id,
          name: g.name,
          replicates: g.replicates.map((r) => ({
            id: r.id,
            name: r.name,
            ...(r.batchId ? { batchId: r.batchId } : {}),
            values: r.values,
          })),
        })),
      };
    case 'survival':
      return {
        ...base,
        arms: tbl.arms.map((a) => ({
          id: a.id,
          name: a.name,
          times: a.times,
          status: a.status,
        })),
      };
    case 'contingency':
      return {
        ...base,
        rowLabels: tbl.rowLabels,
        columns: tbl.columns.map((c) => ({
          id: c.id,
          name: c.name,
          counts: c.counts,
        })),
      };
    case 'parts_of_whole':
      return {
        ...base,
        slices: tbl.slices.map((s) => ({
          id: s.id,
          label: s.label,
          value: s.value,
        })),
      };
    case 'multiple_variables':
      return {
        ...base,
        columns: tbl.columns.map((c) => ({
          id: c.id,
          name: c.name,
          kind: c.kind,
          ...(c.levels ? { levels: c.levels } : {}),
          values: c.values,
        })),
      };
  }
}

/**
 * SHA-256 hex digest over canonicalized scientific table data and active exclusions
 * (locale-independent, sorted by table ID, ignoring cosmetic UI colors/notes and exclusion timestamps).
 */
export function computeRawDataSha256(workspace: SigCurveWorkspace): string {
  const canonicalTables = [...workspace.tables]
    .sort((a, b) => compareUtf16(a.id, b.id))
    .map(canonicalizeScientificTable);
  return sha256Hex(canonicalJsonStringify(canonicalTables));
}

/**
 * SHA-256 hex digest over canonicalized TransformNodes (`id`, `sourceId`, `enabled`, `steps`).
 */
export function computeTransformsSha256(workspace: SigCurveWorkspace): string {
  const canonicalTransforms = [...workspace.transforms]
    .sort((a, b) => compareUtf16(a.id, b.id))
    .map((t) => ({
      id: t.id,
      sourceId: t.sourceId,
      enabled: t.enabled,
      steps: t.steps,
    }));
  return sha256Hex(canonicalJsonStringify(canonicalTransforms));
}

/**
 * SHA-256 hex digests over canonicalized AnalysisNode specs (`id`, `sourceId`, `enabled`, `spec`).
 */
export function computeAnalysisSpecsDigests(workspace: SigCurveWorkspace): {
  analysisSpecsSha256: string;
  analysisSpecDigests: Record<string, string>;
} {
  const sorted = [...workspace.analyses].sort((a, b) => compareUtf16(a.id, b.id));
  const digests: Record<string, string> = Object.create(null);
  const canonicalAll: unknown[] = [];
  for (const an of sorted) {
    if (RESERVED_KEYS.has(an.id)) continue;
    const specCore = {
      id: an.id,
      sourceId: an.sourceId,
      enabled: an.enabled,
      spec: an.spec,
    };
    canonicalAll.push(specCore);
    digests[an.id] = sha256Hex(canonicalJsonStringify(specCore));
  }
  return {
    analysisSpecsSha256: sha256Hex(canonicalJsonStringify(canonicalAll)),
    analysisSpecDigests: { ...digests },
  };
}

/**
 * SHA-256 hex digest over canonicalized scientific workspace content (excluding lock, snapshot,
 * timestamps, and provenance log, with deterministically normalized tables).
 */
export function computeWorkspaceContentSha256(workspace: SigCurveWorkspace): string {
  const canonicalCore = {
    schemaVersion: workspace.schemaVersion,
    id: workspace.id,
    name: workspace.name,
    ...(workspace.description ? { description: workspace.description } : {}),
    tables: [...workspace.tables]
      .sort((a, b) => compareUtf16(a.id, b.id))
      .map(canonicalizeScientificTable),
    transforms: [...workspace.transforms].sort((a, b) => compareUtf16(a.id, b.id)),
    analyses: [...workspace.analyses].sort((a, b) => compareUtf16(a.id, b.id)),
    plots: [...workspace.plots].sort((a, b) => compareUtf16(a.id, b.id)),
    layouts: [...workspace.layouts].sort((a, b) => compareUtf16(a.id, b.id)),
  };
  return sha256Hex(canonicalJsonStringify(canonicalCore));
}

/**
 * SHA-256 hex digest of a provenance log prefix `[0, count)` for detecting deleted or altered
 * pre-lock audit records while permitting append-only entries after lock.
 */
export function computeProvenancePrefixSha256(
  provenance: readonly ProvenanceEntry[],
  count: number,
): string {
  const slice = provenance.slice(0, Math.max(0, count));
  return sha256Hex(canonicalJsonStringify(slice));
}

const VOLATILE_RESULT_KEYS = new Set<string>([
  'evaluatedAt',
  'computedAt',
  'elapsedMs',
  'iterations',
  'residuals',
  'curvePoints',
  'methodSignature',
]);

function normalizeResultForDigest(result: AnalysisResult): Record<string, unknown> {
  const rec = result as unknown as Record<string, unknown>;
  const algId =
    rec.methodSignature &&
    typeof rec.methodSignature === 'object' &&
    typeof (rec.methodSignature as Record<string, unknown>).algorithmId === 'string'
      ? (rec.methodSignature as Record<string, unknown>).algorithmId
      : undefined;
  return {
    ...rec,
    ...(algId ? { __algorithmId: algId } : {}),
  };
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Extract compact canonical numeric metrics from an AnalysisResult for cross-JS-engine
 * tolerance verification (e.g. V8 vs JavaScriptCore transcendental math ULP differences).
 */
export function extractAnalysisNumericSummary(result: AnalysisResult): Record<string, number | null> {
  const m: Record<string, number | null> = Object.create(null);
  switch (result.kind) {
    case 'two_sample_test':
      m.statistic = finiteOrNull(result.statistic);
      if (result.df !== undefined) m.df = finiteOrNull(result.df);
      m.pValue = finiteOrNull(result.pValue);
      m.difference = finiteOrNull(result.difference);
      m.ciLower = finiteOrNull(result.ciLower);
      m.ciUpper = finiteOrNull(result.ciUpper);
      break;
    case 'one_way_anova':
      m.statistic = finiteOrNull(result.omnibus.statistic);
      m.df1 = finiteOrNull(result.omnibus.df1);
      if (result.omnibus.df2 !== undefined) m.df2 = finiteOrNull(result.omnibus.df2);
      m.pValue = finiteOrNull(result.omnibus.pValue);
      if (result.sphericity) {
        m.epsilonGG = finiteOrNull(result.sphericity.epsilonGG);
        m.epsilonHF = finiteOrNull(result.sphericity.epsilonHF);
      }
      if (result.postHoc) {
        result.postHoc.comparisons.forEach((c, idx) => {
          m[`postHoc.${idx}.pValue`] = finiteOrNull(c.adjustedPValue);
          m[`postHoc.${idx}.diff`] = finiteOrNull(c.meanDiff);
        });
      }
      break;
    case 'two_way_anova':
      for (const eff of result.effects) {
        if (eff.f !== undefined) m[`effect.${eff.source}.f`] = finiteOrNull(eff.f);
        if (eff.pValue !== undefined) m[`effect.${eff.source}.pValue`] = finiteOrNull(eff.pValue);
      }
      break;
    case 'nonlinear_regression':
      result.fits.forEach((fit, idx) => {
        m[`fit.${idx}.rSquared`] = finiteOrNull(fit.rSquared);
        m[`fit.${idx}.ssr`] = finiteOrNull(fit.ssr);
        for (const p of fit.parameters) {
          if (!p.derived) {
            m[`fit.${idx}.param.${p.name}`] = finiteOrNull(p.value);
          }
        }
      });
      if (result.globalFit) {
        m['global.rSquared'] = finiteOrNull(result.globalFit.rSquared);
        m['global.ssr'] = finiteOrNull(result.globalFit.ssr);
      }
      break;
    case 'contingency':
      m.pValue = finiteOrNull(result.pValue);
      if (result.statistic !== undefined) m.statistic = finiteOrNull(result.statistic);
      if (result.effectSizes?.oddsRatio) {
        m.oddsRatio = finiteOrNull(result.effectSizes.oddsRatio.estimate);
      }
      break;
    case 'survival':
      result.curves.forEach((c, idx) => {
        m[`curve.${idx}.nEvents`] = c.nEvents;
        m[`curve.${idx}.medianSurvival`] = finiteOrNull(c.medianSurvival);
      });
      if (result.comparison) {
        m['comparison.chi2'] = finiteOrNull(result.comparison.chi2);
        m['comparison.pValue'] = finiteOrNull(result.comparison.pValue);
      }
      break;
    case 'nested_model':
      m.statistic = finiteOrNull(result.fixedEffect.statistic);
      m.pValue = finiteOrNull(result.fixedEffect.pValue);
      m.betweenBioVariance = finiteOrNull(result.betweenBioVariance);
      m.withinTechVariance = finiteOrNull(result.withinTechVariance);
      m.icc = finiteOrNull(result.icc);
      break;
    case 'reml_mixed':
      m.remlLogLik = finiteOrNull(result.remlLogLik);
      result.fixedEffects.forEach((fe, idx) => {
        m[`fixed.${idx}.f`] = finiteOrNull(fe.f);
        m[`fixed.${idx}.pValue`] = finiteOrNull(fe.pValue);
      });
      break;
    case 'roc':
      result.curves.forEach((c, idx) => {
        m[`curve.${idx}.auc`] = finiteOrNull(c.auc);
        m[`curve.${idx}.pValue`] = finiteOrNull(c.pValue);
      });
      if (result.comparison) {
        m['comparison.pValue'] = finiteOrNull(result.comparison.pValue);
      }
      break;
    case 'correlation':
      result.pairs.forEach((p, idx) => {
        m[`pair.${idx}.r`] = finiteOrNull(p.r);
        m[`pair.${idx}.pValue`] = finiteOrNull(p.pValue);
      });
      break;
    case 'pca':
      result.eigenvalues.forEach((ev, idx) => {
        m[`eig.${idx}`] = finiteOrNull(ev);
      });
      result.varianceExplained.forEach((ve, idx) => {
        m[`varExp.${idx}`] = finiteOrNull(ve);
      });
      break;
    case 'one_sample_test':
      result.results.forEach((r, idx) => {
        m[`group.${idx}.statistic`] = finiteOrNull(r.statistic);
        m[`group.${idx}.pValue`] = finiteOrNull(r.pValue);
      });
      break;
    case 'outliers':
      result.perGroup.forEach((g, idx) => {
        m[`group.${idx}.flaggedCount`] = g.detected.filter((d) => d.flagged).length;
      });
      break;
    case 'descriptive':
      result.groups.forEach((g, idx) => {
        m[`group.${idx}.mean`] = finiteOrNull(g.mean);
        m[`group.${idx}.sd`] = finiteOrNull(g.sd);
        m[`group.${idx}.n`] = g.n;
      });
      break;
    case 'assumptions':
      result.perGroup.forEach((g, idx) => {
        if (g.shapiroWilk) m[`group.${idx}.shapiroPValue`] = finiteOrNull(g.shapiroWilk.pValue);
      });
      break;
  }
  return { ...m };
}

function numericSummariesEquivalent(
  locked: Record<string, number | null>,
  current: Record<string, number | null>,
): boolean {
  const lockedKeys = Object.keys(locked).sort(compareUtf16);
  const currentKeys = Object.keys(current).sort(compareUtf16);
  if (lockedKeys.length !== currentKeys.length) return false;
  if (lockedKeys.length === 0) return true;

  for (let i = 0; i < lockedKeys.length; i++) {
    const k = lockedKeys[i]!;
    if (k !== currentKeys[i]) return false;
    const lv = locked[k];
    const cv = current[k];
    if (lv === null && cv === null) continue;
    if (lv === null || cv === null || typeof lv !== 'number' || typeof cv !== 'number') return false;
    if (!Number.isFinite(lv) || !Number.isFinite(cv)) return false;

    const isPValue = /(?:^|\.)pValue$/i.test(k);
    if (isPValue) {
      if (lv <= 1e-15 && cv <= 1e-15) continue;
      const diff = Math.abs(cv - lv);
      const rel = diff / Math.max(Math.abs(lv), 1e-300);
      if (rel <= 1e-3) continue;
      if (lv > 0 && cv > 0 && Math.abs(Math.log10(cv) - Math.log10(lv)) <= 0.05) continue;
      return false;
    }

    const scale = Math.max(Math.abs(lv), Math.abs(cv));
    if (scale <= 1e-12) {
      if (Math.abs(cv - lv) > 1e-9) return false;
    } else if (Math.abs(cv - lv) > 1e-4 * scale) {
      return false;
    }
  }
  return true;
}

export function computeResultsDigests(snapshot: ComputedWorkspaceSnapshot): {
  resultsSha256: string;
  analysisDigests: Record<string, string>;
  numericSummaries: Record<string, Record<string, number | null>>;
} {
  const analysisDigests: Record<string, string> = Object.create(null);
  const numericSummaries: Record<string, Record<string, number | null>> = Object.create(null);
  const sortedIds = Object.keys(snapshot.results)
    .filter((id) => !RESERVED_KEYS.has(id))
    .sort(compareUtf16);
  const canonicalResults: Record<string, unknown> = Object.create(null);

  for (const id of sortedIds) {
    const raw = snapshot.results[id];
    if (!raw) continue;
    const norm = normalizeResultForDigest(raw);
    canonicalResults[id] = norm;
    analysisDigests[id] = sha256Hex(
      canonicalJsonStringify(norm, {
        preserveNonFiniteTags: true,
        omitKeys: VOLATILE_RESULT_KEYS,
      }),
    );
    numericSummaries[id] = extractAnalysisNumericSummary(raw);
  }

  return {
    resultsSha256: sha256Hex(
      canonicalJsonStringify(canonicalResults, {
        preserveNonFiniteTags: true,
        omitKeys: VOLATILE_RESULT_KEYS,
      }),
    ),
    analysisDigests: { ...analysisDigests },
    numericSummaries: { ...numericSummaries },
  };
}

export type ReproducibilityLockStatus =
  | 'unlocked'
  | 'verified'
  | 'verified_numeric'
  | 'data_modified'
  | 'analysis_modified'
  | 'results_drifted'
  | 'invalid_lock';

export interface ReproducibilityLockVerification {
  status: ReproducibilityLockStatus;
  locked: boolean;
  lockedAt?: string;
  lockedEngineVersion?: string;
  currentEngineVersion: string;
  note?: string;
  dataMatches: boolean;
  transformsMatch: boolean;
  specsMatch: boolean;
  resultsMatch: boolean;
  numericEquivalent: boolean;
  provenanceIntact: boolean;
  currentRawDataSha256: string;
  currentTransformsSha256: string;
  currentAnalysisSpecsSha256: string;
  currentResultsSha256: string;
  lockedRawDataSha256?: string;
  lockedResultsSha256?: string;
  driftedAnalysisIds: string[];
  missingAnalysisIds: string[];
  addedAnalysisIds: string[];
  erroredAnalysisIds: string[];
  summary: string;
}

export interface WorkspaceReproducibilitySummary {
  engineVersion: string;
  rawDataSha256: string;
  transformsSha256: string;
  analysisSpecsSha256: string;
  workspaceContentSha256: string;
  resultsSha256: string;
  analysisDigests: Record<string, string>;
  totalProvenanceEntries: number;
  actorCounts: Record<'user' | 'agent' | 'system' | 'importer', number>;
  aiDataMutations: ProvenanceEntry[];
  aiExclusionMutations: ProvenanceEntry[];
  aiTransformMutations: ProvenanceEntry[];
  aiUnclassifiedActions: ProvenanceEntry[];
  aiSafeActions: ProvenanceEntry[];
  activeExclusions: Array<{
    tableId: string;
    tableName: string;
    source: string;
    reason: string;
  }>;
  activeExclusionsWithReasonCount: number;
  activeExclusionsWithoutReasonCount: number;
  lockVerification: ReproducibilityLockVerification;
  disclosureStatement: string;
}

function resolveEvaluation(
  workspace: SigCurveWorkspace,
  snapshotOverride?: ComputedWorkspaceSnapshot,
  errorsOverride?: Record<string, string>,
): { snapshot: ComputedWorkspaceSnapshot; errors: Record<string, string> } {
  if (snapshotOverride) {
    return { snapshot: snapshotOverride, errors: errorsOverride ?? {} };
  }
  const ev = evaluateWorkspace(workspace);
  return { snapshot: ev.snapshot, errors: ev.errors };
}

export function verifyWorkspaceLock(
  workspace: SigCurveWorkspace,
  snapshotOverride?: ComputedWorkspaceSnapshot,
  errorsOverride?: Record<string, string>,
): ReproducibilityLockVerification {
  const { snapshot, errors } = resolveEvaluation(workspace, snapshotOverride, errorsOverride);
  const currentRawDataSha256 = computeRawDataSha256(workspace);
  const currentTransformsSha256 = computeTransformsSha256(workspace);
  const { analysisSpecsSha256: currentAnalysisSpecsSha256 } = computeAnalysisSpecsDigests(workspace);
  const {
    resultsSha256: currentResultsSha256,
    analysisDigests,
    numericSummaries: currentNumericSummaries,
  } = computeResultsDigests(snapshot);
  const currentEngineVersion = snapshot.engineVersion || SIGCURVE_ENGINE_VERSION;
  const erroredAnalysisIds = Object.keys(errors)
    .filter((id) => workspace.analyses.some((a) => a.id === id))
    .sort(compareUtf16);

  const lock = workspace.reproducibilityLock;
  if (!lock) {
    return {
      status: 'unlocked',
      locked: false,
      currentEngineVersion,
      dataMatches: false,
      transformsMatch: false,
      specsMatch: false,
      resultsMatch: false,
      numericEquivalent: false,
      provenanceIntact: true,
      currentRawDataSha256,
      currentTransformsSha256,
      currentAnalysisSpecsSha256,
      currentResultsSha256,
      driftedAnalysisIds: [],
      missingAnalysisIds: [],
      addedAnalysisIds: [],
      erroredAnalysisIds,
      summary:
        'Snapshot not locked yet. Lock the study snapshot to record unsigned SHA-256 digests of data, transforms, analysis specs, and results.',
    };
  }

  const dataMatches = lock.rawDataSha256 === currentRawDataSha256;
  const transformsMatch =
    !lock.transformsSha256 || lock.transformsSha256 === currentTransformsSha256;
  const specsMatch =
    !lock.analysisSpecsSha256 || lock.analysisSpecsSha256 === currentAnalysisSpecsSha256;

  const driftedAnalysisIds: string[] = [];
  const missingAnalysisIds: string[] = [];
  const addedAnalysisIds: string[] = [];

  for (const aid of Object.keys(lock.analysisDigests).sort(compareUtf16)) {
    if (RESERVED_KEYS.has(aid)) continue;
    const lockedDigest = lock.analysisDigests[aid];
    if (!hasOwn(analysisDigests, aid)) {
      missingAnalysisIds.push(aid);
    } else if (analysisDigests[aid] !== lockedDigest) {
      driftedAnalysisIds.push(aid);
    }
  }
  for (const aid of Object.keys(analysisDigests).sort(compareUtf16)) {
    if (RESERVED_KEYS.has(aid)) continue;
    if (!hasOwn(lock.analysisDigests, aid)) {
      addedAnalysisIds.push(aid);
    }
  }

  const lockedErrored = [...(lock.erroredAnalysisIds ?? [])].sort(compareUtf16);
  const errorsMatch =
    lockedErrored.length === erroredAnalysisIds.length &&
    lockedErrored.every((id, i) => id === erroredAnalysisIds[i]);

  const topHashMatches = lock.resultsSha256 === currentResultsSha256;
  const perAnalysisExact =
    driftedAnalysisIds.length === 0 &&
    missingAnalysisIds.length === 0 &&
    addedAnalysisIds.length === 0;

  // Detect inconsistent/corrupted lock where top-level resultsSha256 contradicts per-analysis digests
  const lockInternallyInconsistent = topHashMatches && !perAnalysisExact;
  const resultsMatch = topHashMatches && perAnalysisExact && errorsMatch;

  // Cross-JS-engine numeric-equivalence check (e.g. V8 vs JavaScriptCore transcendental ULP differences)
  let numericEquivalent = false;
  if (
    !resultsMatch &&
    !lockInternallyInconsistent &&
    dataMatches &&
    transformsMatch &&
    specsMatch &&
    errorsMatch &&
    missingAnalysisIds.length === 0 &&
    addedAnalysisIds.length === 0 &&
    lock.numericSummaries
  ) {
    const lockedIds = Object.keys(lock.analysisDigests)
      .filter((id) => !RESERVED_KEYS.has(id))
      .sort(compareUtf16);
    if (lockedIds.length > 0) {
      numericEquivalent = lockedIds.every((aid) => {
        if (!hasOwn(lock.numericSummaries!, aid) || !hasOwn(currentNumericSummaries, aid)) {
          return false;
        }
        return numericSummariesEquivalent(
          lock.numericSummaries![aid]!,
          currentNumericSummaries[aid]!,
        );
      });
    }
  }

  // Provenance prefix integrity check (catches deleted/edited pre-lock provenance entries)
  let provenanceIntact = true;
  if (
    typeof lock.provenanceCountAtLock === 'number' &&
    lock.provenancePrefixSha256
  ) {
    if (workspace.provenance.length < lock.provenanceCountAtLock) {
      provenanceIntact = false;
    } else {
      const currentPrefix = computeProvenancePrefixSha256(
        workspace.provenance,
        lock.provenanceCountAtLock,
      );
      provenanceIntact = currentPrefix === lock.provenancePrefixSha256;
    }
  }

  const provWarning = provenanceIntact
    ? ''
    : ' WARNING: Pre-lock provenance entries were modified or removed.';

  let status: ReproducibilityLockStatus;
  let summary: string;
  const nLocked = Object.keys(lock.analysisDigests).length;

  if (lockInternallyInconsistent) {
    status = 'invalid_lock';
    summary = `Snapshot lock is internally inconsistent (top-level results digest conflicts with per-analysis digests). Re-lock the snapshot.${provWarning}`;
  } else if (dataMatches && transformsMatch && specsMatch && resultsMatch) {
    status = 'verified';
    if (nLocked === 0) {
      summary = `Table data matches locked v${lock.engineVersion} snapshot (${erroredAnalysisIds.length > 0 ? `${erroredAnalysisIds.length} errored, ` : ''}0 active analysis digests to verify; plot styling and titles are not covered; lock is unsigned).${provWarning}`;
    } else {
      summary = `Table data, transforms, analysis specs, and computed results match locked v${lock.engineVersion} snapshot (${nLocked} analysis digest${nLocked === 1 ? '' : 's'}; plot styling and titles are not covered; lock is unsigned).${provWarning}`;
    }
  } else if (dataMatches && transformsMatch && specsMatch && numericEquivalent) {
    status = 'verified_numeric';
    summary = `Numerically equivalent to locked v${lock.engineVersion} snapshot within floating-point tolerance (${nLocked} analysis summary${nLocked === 1 ? '' : 'ies'} matched across JS engines; exact hashes differed due to transcendental ULP rounding; lock is unsigned).${provWarning}`;
  } else if (!dataMatches) {
    status = 'data_modified';
    const extraChanges: string[] = [];
    if (!transformsMatch) extraChanges.push('transforms changed');
    if (!specsMatch) extraChanges.push('analysis specs changed');
    const extraText = extraChanges.length > 0 ? `; also ${extraChanges.join(' & ')}` : '';
    summary = `Scientific table data or active exclusions changed since locked v${lock.engineVersion} snapshot (${driftedAnalysisIds.length} analysis result${driftedAnalysisIds.length === 1 ? '' : 's'} updated${extraText}).${provWarning}`;
  } else if (!transformsMatch || !specsMatch) {
    status = 'analysis_modified';
    const parts: string[] = [];
    if (!transformsMatch) parts.push('transforms');
    if (!specsMatch) parts.push('analysis specifications');
    summary = `Raw table data matches locked v${lock.engineVersion} snapshot, but ${parts.join(' and ')} were modified (${driftedAnalysisIds.length} updated, ${missingAnalysisIds.length} removed, ${addedAnalysisIds.length} added).${provWarning}`;
  } else {
    status = 'results_drifted';
    const engineNote =
      lock.engineVersion === currentEngineVersion
        ? `same engine v${currentEngineVersion}`
        : `locked v${lock.engineVersion} vs current v${currentEngineVersion}`;
    summary = `Raw data, transforms, and analysis specs match locked snapshot (${engineNote}), but computed results differ (${driftedAnalysisIds.length} drifted, ${missingAnalysisIds.length} missing, ${addedAnalysisIds.length} added, ${erroredAnalysisIds.length} errored).${provWarning}`;
  }

  return {
    status,
    locked: true,
    lockedAt: lock.lockedAt,
    lockedEngineVersion: lock.engineVersion,
    currentEngineVersion,
    note: lock.note,
    dataMatches,
    transformsMatch,
    specsMatch,
    resultsMatch,
    numericEquivalent,
    provenanceIntact,
    currentRawDataSha256,
    currentTransformsSha256,
    currentAnalysisSpecsSha256,
    currentResultsSha256,
    lockedRawDataSha256: lock.rawDataSha256,
    lockedResultsSha256: lock.resultsSha256,
    driftedAnalysisIds,
    missingAnalysisIds,
    addedAnalysisIds,
    erroredAnalysisIds,
    summary,
  };
}

function makeLockProvenanceId(prefix: string, nowIso: string): string {
  const tsPart = Date.parse(nowIso);
  const ts36 = Number.isFinite(tsPart) ? tsPart.toString(36) : '0';
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(36)
    .padStart(6, '0')
    .slice(0, 6);
  return `${prefix}-${ts36}-${rand}`;
}

export function lockWorkspaceSnapshot(
  workspace: SigCurveWorkspace,
  options: {
    note?: string;
    now?: string;
    engineVersion?: string;
    snapshotOverride?: ComputedWorkspaceSnapshot;
    errorsOverride?: Record<string, string>;
    channel?: ProvenanceEntry['channel'];
  } = {},
): {
  workspace: SigCurveWorkspace;
  lock: ReproducibilityLock;
  verification: ReproducibilityLockVerification;
} {
  const { snapshot, errors } = resolveEvaluation(
    workspace,
    options.snapshotOverride,
    options.errorsOverride,
  );
  const now = options.now ?? new Date().toISOString();
  const engineVersion = options.engineVersion ?? snapshot.engineVersion ?? SIGCURVE_ENGINE_VERSION;
  const rawDataSha256 = computeRawDataSha256(workspace);
  const transformsSha256 = computeTransformsSha256(workspace);
  const { analysisSpecsSha256, analysisSpecDigests } = computeAnalysisSpecsDigests(workspace);
  const { resultsSha256, analysisDigests, numericSummaries } = computeResultsDigests(snapshot);

  const erroredAnalysisIds = Object.keys(errors)
    .filter((id) => workspace.analyses.some((a) => a.id === id))
    .sort(compareUtf16);
  const disabledAnalysisIds = workspace.analyses
    .filter((a) => !a.enabled)
    .map((a) => a.id)
    .sort(compareUtf16);

  const provenanceCountAtLock = workspace.provenance.length;
  const provenancePrefixSha256 = computeProvenancePrefixSha256(
    workspace.provenance,
    provenanceCountAtLock,
  );
  const cleanNote = options.note?.trim().slice(0, 500);

  const lock: ReproducibilityLock = {
    schemaVersion: 'sigcurve-repro-lock-v1',
    lockedAt: now,
    engineVersion,
    rawDataSha256,
    transformsSha256,
    analysisSpecsSha256,
    analysisSpecDigests,
    resultsSha256,
    analysisDigests,
    numericSummaries,
    ...(erroredAnalysisIds.length > 0 ? { erroredAnalysisIds } : {}),
    ...(disabledAnalysisIds.length > 0 ? { disabledAnalysisIds } : {}),
    provenanceCountAtLock,
    provenancePrefixSha256,
    ...(cleanNote ? { note: cleanNote } : {}),
  };

  const entry: ProvenanceEntry = {
    id: makeLockProvenanceId('prov-lock', now),
    timestamp: now,
    actor: 'user',
    action: 'lock_reproducibility_snapshot',
    scope: 'snapshot',
    channel: options.channel ?? 'ui',
    summary: `Locked reproducibility snapshot (v${engineVersion}, data ${rawDataSha256.slice(0, 12)}, results ${resultsSha256.slice(0, 12)})`,
    details: {
      engineVersion,
      rawDataSha256,
      transformsSha256,
      analysisSpecsSha256,
      resultsSha256,
      analysisCount: Object.keys(analysisDigests).length,
      ...(erroredAnalysisIds.length > 0 ? { erroredAnalysisIds } : {}),
      ...(lock.note ? { note: lock.note } : {}),
    },
  };

  // Deliberately omit `computedSnapshot` so subsequent edits never carry a stale cached snapshot
  const { computedSnapshot: _omitSnap, ...restWorkspace } = workspace;
  const nextWorkspace: SigCurveWorkspace = {
    ...restWorkspace,
    updatedAt: now,
    reproducibilityLock: lock,
    provenance: [...workspace.provenance, entry],
  };

  const verification = verifyWorkspaceLock(nextWorkspace, snapshot, errors);
  return { workspace: nextWorkspace, lock, verification };
}

export function unlockWorkspaceSnapshot(
  workspace: SigCurveWorkspace,
  options: { now?: string; channel?: ProvenanceEntry['channel'] } = {},
): SigCurveWorkspace {
  if (!workspace.reproducibilityLock) return workspace;
  const now = options.now ?? new Date().toISOString();
  const { reproducibilityLock: _removed, computedSnapshot: _omitSnap, ...rest } = workspace;
  const entry: ProvenanceEntry = {
    id: makeLockProvenanceId('prov-unlock', now),
    timestamp: now,
    actor: 'user',
    action: 'unlock_reproducibility_snapshot',
    scope: 'snapshot',
    channel: options.channel ?? 'ui',
    summary: 'Unlocked reproducibility snapshot',
  };
  return {
    ...rest,
    updatedAt: now,
    provenance: [...workspace.provenance, entry],
  };
}

export function summarizeWorkspaceReproducibility(
  workspace: SigCurveWorkspace,
  snapshotOverride?: ComputedWorkspaceSnapshot,
  errorsOverride?: Record<string, string>,
): WorkspaceReproducibilitySummary {
  const { snapshot, errors } = resolveEvaluation(workspace, snapshotOverride, errorsOverride);
  const engineVersion = snapshot.engineVersion || SIGCURVE_ENGINE_VERSION;
  const rawDataSha256 = computeRawDataSha256(workspace);
  const transformsSha256 = computeTransformsSha256(workspace);
  const { analysisSpecsSha256 } = computeAnalysisSpecsDigests(workspace);
  const workspaceContentSha256 = computeWorkspaceContentSha256(workspace);
  const { resultsSha256, analysisDigests } = computeResultsDigests(snapshot);

  const actorCounts: Record<'user' | 'agent' | 'system' | 'importer', number> = {
    user: 0,
    agent: 0,
    system: 0,
    importer: 0,
  };
  const aiDataMutations: ProvenanceEntry[] = [];
  const aiExclusionMutations: ProvenanceEntry[] = [];
  const aiTransformMutations: ProvenanceEntry[] = [];
  const aiUnclassifiedActions: ProvenanceEntry[] = [];
  const aiSafeActions: ProvenanceEntry[] = [];

  for (const entry of workspace.provenance) {
    actorCounts[entry.actor] = (actorCounts[entry.actor] ?? 0) + 1;
    if (entry.actor === 'agent') {
      const scope = classifyProvenanceEntry(entry);
      if (scope === 'raw_data') {
        aiDataMutations.push(entry);
      } else if (scope === 'exclusion') {
        aiExclusionMutations.push(entry);
      } else if (scope === 'transform') {
        aiTransformMutations.push(entry);
      } else if (scope === 'unknown') {
        aiUnclassifiedActions.push(entry);
      } else {
        aiSafeActions.push(entry);
      }
    }
  }

  const activeExclusions: WorkspaceReproducibilitySummary['activeExclusions'] = [];
  let activeExclusionsWithReasonCount = 0;
  let activeExclusionsWithoutReasonCount = 0;
  for (const table of workspace.tables) {
    for (const ex of table.exclusions) {
      if (ex.active) {
        const trimmedReason = ex.reason.trim();
        if (trimmedReason.length > 0) activeExclusionsWithReasonCount++;
        else activeExclusionsWithoutReasonCount++;
        activeExclusions.push({
          tableId: table.id,
          tableName: table.name,
          source: ex.source,
          reason: ex.reason,
        });
      }
    }
  }

  const lockVerification = verifyWorkspaceLock(workspace, snapshot, errors);

  const totalAiEntries =
    aiDataMutations.length +
    aiExclusionMutations.length +
    aiTransformMutations.length +
    aiSafeActions.length +
    aiUnclassifiedActions.length;

  const aiClause =
    workspace.provenance.length === 0
      ? 'workspace activity log is empty (history unknown)'
      : totalAiEntries === 0
        ? '0 AI-attributed entries logged'
        : `${totalAiEntries} AI-attributed entr${totalAiEntries === 1 ? 'y' : 'ies'} logged (${aiDataMutations.length} data, ${aiExclusionMutations.length} exclusion, ${aiTransformMutations.length} transform, ${aiSafeActions.length} analysis/styling, ${aiUnclassifiedActions.length} unclassified)`;

  const exclusionClause =
    activeExclusions.length === 0
      ? '0 active exclusions'
      : `${activeExclusions.length} active non-destructive exclusion${activeExclusions.length === 1 ? '' : 's'} (${activeExclusionsWithReasonCount} with recorded reason${activeExclusionsWithoutReasonCount > 0 ? `, ${activeExclusionsWithoutReasonCount} without reason` : ''})`;

  const disclosureStatement = `Statistics were computed deterministically by SigCurve stat-core v${engineVersion} (rule-based numerical code; no LLM computes statistical results). Per the workspace's self-reported, unsigned activity log: ${aiClause}; ${exclusionClause}. Canonical table digest: ${rawDataSha256.slice(0, 12)}. Note: workspace logs are unsigned and cannot detect pasted AI-generated inputs or edits made outside SigCurve.`;

  return {
    engineVersion,
    rawDataSha256,
    transformsSha256,
    analysisSpecsSha256,
    workspaceContentSha256,
    resultsSha256,
    analysisDigests,
    totalProvenanceEntries: workspace.provenance.length,
    actorCounts,
    aiDataMutations,
    aiExclusionMutations,
    aiTransformMutations,
    aiUnclassifiedActions,
    aiSafeActions,
    activeExclusions,
    activeExclusionsWithReasonCount,
    activeExclusionsWithoutReasonCount,
    lockVerification,
    disclosureStatement,
  };
}
