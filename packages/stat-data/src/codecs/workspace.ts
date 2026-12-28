/**
 * Canonical `.sigcurve.json` v1.0.0 Deterministic Codec & Semantic Workspace Diff Engine.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Features:
 * - Deterministic lexicographically sorted JSON keys for clean Git version control
 * - Optional stripping of `computedSnapshot` (`--no-cache`) for pure raw-data commits
 * - Zod-validated deserialization via `@sigcurve/stat-core/schema`
 * - `diffWorkspaces(before, after)` producing human- and machine-readable semantic diffs
 *   (cell edits, exclusion toggles, analysis/parameter/p-value deltas, plot/layout changes)
 */

import {
  getCellAnnotation,
  parseWorkspace,
  safeParseWorkspace,
  type AnalysisResult,
  type CellExclusion,
  type CellRef,
  type DataTable,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core/schema';

export interface SerializeWorkspaceOptions {
  /** Pretty-print with 2-space indentation. Default: true. */
  pretty?: boolean;
  /** Strip cached `computedSnapshot` for ultra-clean Git diffs. Default: false. */
  stripComputedSnapshot?: boolean;
}

/** Recursively sort object keys deterministically and normalize `-0` / non-finite floats. */
export function canonicalizeJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  if (typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(src).sort();
    for (const k of keys) {
      if (src[k] === undefined) continue;
      sorted[k] = canonicalizeJsonValue(src[k]);
    }
    return sorted;
  }
  return null;
}

/**
 * Deterministically serialize a `SigCurveWorkspace` to canonical sorted-key `.sigcurve.json`.
 */
export function serializeWorkspace(
  workspace: SigCurveWorkspace,
  options: SerializeWorkspaceOptions = {},
): string {
  const pretty = options.pretty ?? true;
  const payload: SigCurveWorkspace = options.stripComputedSnapshot
    ? (() => {
        const { computedSnapshot: _omit, ...rest } = workspace;
        return rest;
      })()
    : workspace;
  const canonical = canonicalizeJsonValue(payload);
  return (pretty ? JSON.stringify(canonical, null, 2) : JSON.stringify(canonical)) + '\n';
}

function repairSerializedSnapshotNonFinite(raw: unknown): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const ws = raw as Record<string, unknown>;
  const snap = ws.computedSnapshot;
  if (!snap || typeof snap !== 'object' || Array.isArray(snap)) return;
  const results = (snap as Record<string, unknown>).results;
  if (!results || typeof results !== 'object' || Array.isArray(results)) return;

  for (const res of Object.values(results as Record<string, unknown>)) {
    if (!res || typeof res !== 'object' || Array.isArray(res)) continue;
    const r = res as Record<string, unknown>;
    if (r.kind === 'roc' && Array.isArray(r.curves)) {
      for (const curve of r.curves) {
        if (!curve || typeof curve !== 'object') continue;
        const c = curve as Record<string, unknown>;
        if (c.optimalCutoff && typeof c.optimalCutoff === 'object') {
          const oc = c.optimalCutoff as Record<string, unknown>;
          if (oc.threshold === null) oc.threshold = Number.POSITIVE_INFINITY;
        }
        if (Array.isArray(c.points)) {
          for (let i = 0; i < c.points.length; i++) {
            const pt = c.points[i];
            if (!pt || typeof pt !== 'object') continue;
            const p = pt as Record<string, unknown>;
            if (p.threshold === null) {
              // Restore +Infinity at upper sensitivity=0 boundary and -Infinity at lower sensitivity=1 boundary
              p.threshold =
                typeof p.sensitivity === 'number' && p.sensitivity >= 0.5
                  ? Number.NEGATIVE_INFINITY
                  : Number.POSITIVE_INFINITY;
            }
          }
        }
      }
    }
  }
}

/**
 * Parse and strictly Zod-validate a `.sigcurve.json` string into a `SigCurveWorkspace`.
 */
export function deserializeWorkspace(jsonText: string): SigCurveWorkspace {
  const cleaned = jsonText.charCodeAt(0) === 0xfeff ? jsonText.slice(1) : jsonText;
  let raw: unknown;
  try {
    raw = JSON.parse(cleaned);
  } catch (err) {
    throw new Error(`Invalid .sigcurve.json syntax: ${err instanceof Error ? err.message : String(err)}`);
  }
  repairSerializedSnapshotNonFinite(raw);
  return parseWorkspace(raw);
}

/** Safely deserialize without throwing. */
export function safeDeserializeWorkspace(jsonText: string) {
  const cleaned = jsonText.charCodeAt(0) === 0xfeff ? jsonText.slice(1) : jsonText;
  try {
    const raw: unknown = JSON.parse(cleaned);
    repairSerializedSnapshotNonFinite(raw);
    return safeParseWorkspace(raw);
  } catch (err) {
    return {
      success: false as const,
      error: new Error(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`),
    };
  }
}

// ---------------------------------------------------------------------------
// Semantic Workspace Diff Engine
// ---------------------------------------------------------------------------

export interface CellChange {
  tableId: string;
  tableName: string;
  cellRef: CellRef;
  before: number | string | null;
  after: number | string | null;
}

export interface ExclusionChange {
  tableId: string;
  tableName: string;
  action: 'added' | 'removed' | 'toggled' | 'modified';
  exclusionId: string;
  cellRef: CellRef;
  beforeActive?: boolean;
  afterActive?: boolean;
  source: CellExclusion['source'];
  reason: string;
}

export interface AnalysisDelta {
  analysisId: string;
  analysisName: string;
  action: 'added' | 'removed' | 'spec_changed' | 'result_changed';
  details: string[];
}

export interface PlotDelta {
  plotId: string;
  plotName: string;
  action: 'added' | 'removed' | 'modified';
  changedFields: string[];
}

export interface TableStructureDelta {
  tableId: string;
  tableName: string;
  changedFields: string[];
  details: string[];
}

export interface WorkspaceSemanticDiff {
  identical: boolean;
  metadataChanged: string[];
  tablesAdded: Array<{ id: string; name: string; kind: DataTable['kind'] }>;
  tablesRemoved: Array<{ id: string; name: string; kind: DataTable['kind'] }>;
  tablesModified: TableStructureDelta[];
  cellChanges: CellChange[];
  exclusionChanges: ExclusionChange[];
  transformsChanged: Array<{ id: string; name: string; action: 'added' | 'removed' | 'modified' }>;
  analysisDeltas: AnalysisDelta[];
  plotDeltas: PlotDelta[];
  layoutsChanged: Array<{ id: string; name: string; action: 'added' | 'removed' | 'modified' }>;
  reproducibilityLockChanged?: 'added' | 'removed' | 'modified';
  provenanceDelta?: { beforeCount: number; afterCount: number };
  summaryLines: string[];
}

function extractFlatCells(table: DataTable): Map<string, { ref: CellRef; value: number | string | null }> {
  const map = new Map<string, { ref: CellRef; value: number | string | null }>();
  const put = (columnId: string, subcolumnIndex: number, rowIndex: number, value: number | string | null | undefined) => {
    const ref: CellRef = { columnId, subcolumnIndex, rowIndex };
    const norm =
      value === undefined || value === null
        ? (getCellAnnotation(table, ref)?.rawText ?? null)
        : value;
    const key = `${columnId}::${subcolumnIndex}::${rowIndex}`;
    map.set(key, { ref, value: norm });
  };

  switch (table.kind) {
    case 'xy':
      table.xValues.forEach((v, r) => put('__x__', 0, r, v));
      table.xError?.forEach((v, r) => put('__x__', 1, r, v));
      table.xErrorUpper?.forEach((v, r) => put('__x__', 2, r, v));
      for (const s of table.series) {
        s.subcolumns.forEach((sc, sci) => sc.forEach((v, r) => put(s.id, sci, r, v)));
      }
      break;
    case 'column':
      for (const c of table.columns) {
        c.values.forEach((v, r) => put(c.id, 0, r, v));
      }
      break;
    case 'grouped':
      for (const g of table.groups) {
        g.subcolumns.forEach((sc, sci) => sc.forEach((v, r) => put(g.id, sci, r, v)));
      }
      break;
    case 'nested':
      for (const g of table.groups) {
        g.replicates.forEach((rep, ri) => rep.values.forEach((v, r) => put(g.id, ri, r, v)));
      }
      break;
    case 'contingency':
      for (const c of table.columns) {
        c.counts.forEach((v, r) => put(c.id, 0, r, v));
      }
      break;
    case 'survival':
      for (const arm of table.arms) {
        arm.times.forEach((v, r) => put(arm.id, 0, r, v));
        arm.status.forEach((v, r) => put(arm.id, 1, r, v));
      }
      break;
    case 'parts_of_whole':
      table.slices.forEach((sl, r) => put(sl.id, 0, r, sl.value));
      break;
    case 'multiple_variables':
      for (const c of table.columns) {
        c.values.forEach((v, r) => put(c.id, 0, r, v));
      }
      break;
  }
  for (const ann of table.cellAnnotations ?? []) {
    const key = `${ann.cellRef.columnId}::${ann.cellRef.subcolumnIndex}::${ann.cellRef.rowIndex}`;
    if (!map.has(key) || map.get(key)?.value === null) {
      map.set(key, { ref: ann.cellRef, value: ann.rawText });
    }
  }
  return map;
}

function summarizeResultDelta(before: AnalysisResult | undefined, after: AnalysisResult | undefined): string[] {
  if (!before && !after) return [];
  if (!before && after) return [`Computed result (${after.kind})`];
  if (before && !after) return [`Cleared cached result (${before.kind})`];
  if (!before || !after) return [];
  if (before.kind !== after.kind) return [`Result kind changed: ${before.kind} -> ${after.kind}`];

  const notes: string[] = [];
  if (before.kind === 'two_sample_test' && after.kind === 'two_sample_test') {
    if (Math.abs(before.pValue - after.pValue) > 1e-12) {
      notes.push(`p-value: ${before.pValue.toPrecision(4)} -> ${after.pValue.toPrecision(4)}`);
    }
    if (Math.abs(before.difference - after.difference) > 1e-12) {
      notes.push(`difference: ${before.difference.toPrecision(4)} -> ${after.difference.toPrecision(4)}`);
    }
  } else if (before.kind === 'one_way_anova' && after.kind === 'one_way_anova') {
    if (Math.abs(before.omnibus.pValue - after.omnibus.pValue) > 1e-12) {
      notes.push(`omnibus p: ${before.omnibus.pValue.toPrecision(4)} -> ${after.omnibus.pValue.toPrecision(4)}`);
    }
  } else if (before.kind === 'nonlinear_regression' && after.kind === 'nonlinear_regression') {
    for (const af of after.fits) {
      const bf = before.fits.find((f) => f.seriesId === af.seriesId);
      if (!bf) continue;
      for (const ap of af.parameters) {
        const bp = bf.parameters.find((p) => p.name === ap.name);
        if (bp && Math.abs(bp.value - ap.value) > 1e-9) {
          notes.push(`${af.seriesName} ${ap.name}: ${bp.value.toPrecision(4)} -> ${ap.value.toPrecision(4)}`);
        }
      }
    }
  } else if (before.kind === 'survival' && after.kind === 'survival') {
    if (
      before.comparison &&
      after.comparison &&
      Math.abs(before.comparison.pValue - after.comparison.pValue) > 1e-12
    ) {
      notes.push(`log-rank p: ${before.comparison.pValue.toPrecision(4)} -> ${after.comparison.pValue.toPrecision(4)}`);
    }
  } else if (JSON.stringify(canonicalizeJsonValue(before)) !== JSON.stringify(canonicalizeJsonValue(after))) {
    notes.push(`Updated ${after.kind} result`);
  }
  return notes;
}

function extractTableStructureSignature(table: DataTable): Record<string, unknown> {
  const base: Record<string, unknown> = {
    kind: table.kind,
    name: table.name,
    rowTitles: table.rowTitles ?? null,
  };

  switch (table.kind) {
    case 'xy':
      return {
        ...base,
        xFormat: table.xFormat,
        xTitle: table.xTitle ?? null,
        xUnits: table.xUnits ?? null,
        yTitle: table.yTitle ?? null,
        yUnits: table.yUnits ?? null,
        subcolumnFormat: table.subcolumnFormat,
        subcolumnCount: table.subcolumnCount,
        series: table.series.map((s) => ({
          id: s.id,
          name: s.name,
          subcolumnLabels: s.subcolumnLabels ?? null,
        })),
      };
    case 'column':
      return {
        ...base,
        yTitle: table.yTitle ?? null,
        yUnits: table.yUnits ?? null,
        matchedRows: Boolean(table.matchedRows),
        columns: table.columns.map((c) => ({ id: c.id, name: c.name })),
      };
    case 'grouped':
      return {
        ...base,
        rowFactorName: table.rowFactorName ?? null,
        columnFactorName: table.columnFactorName ?? null,
        yTitle: table.yTitle ?? null,
        yUnits: table.yUnits ?? null,
        rowLabels: table.rowLabels,
        subcolumnFormat: table.subcolumnFormat,
        subcolumnCount: table.subcolumnCount,
        repeatedMeasures: table.repeatedMeasures ?? null,
        groups: table.groups.map((g) => ({
          id: g.id,
          name: g.name,
          subcolumnLabels: g.subcolumnLabels ?? null,
        })),
      };
    case 'nested':
      return {
        ...base,
        yTitle: table.yTitle ?? null,
        yUnits: table.yUnits ?? null,
        groupFactorName: table.groupFactorName ?? null,
        bioReplicateLabel: table.bioReplicateLabel ?? null,
        groups: table.groups.map((g) => ({
          id: g.id,
          name: g.name,
          replicates: g.replicates.map((r) => ({
            id: r.id,
            name: r.name,
            batchId: r.batchId ?? null,
          })),
        })),
      };
    case 'contingency':
      return {
        ...base,
        rowFactorName: table.rowFactorName ?? null,
        columnFactorName: table.columnFactorName ?? null,
        rowLabels: table.rowLabels,
        columns: table.columns.map((c) => ({ id: c.id, name: c.name })),
      };
    case 'survival':
      return {
        ...base,
        timeTitle: table.timeTitle ?? null,
        timeUnits: table.timeUnits ?? null,
        arms: table.arms.map((a) => ({ id: a.id, name: a.name })),
      };
    case 'parts_of_whole':
      return {
        ...base,
        valueTitle: table.valueTitle ?? null,
        valueUnits: table.valueUnits ?? null,
        slices: table.slices.map((s) => ({ id: s.id, label: s.label })),
      };
    case 'multiple_variables':
      return {
        ...base,
        columns: table.columns.map((c) => ({
          id: c.id,
          name: c.name,
          kind: c.kind,
          units: c.units ?? null,
          levels: c.levels ?? null,
        })),
      };
  }
}

function diffTableStructure(before: DataTable, after: DataTable): TableStructureDelta | null {
  const bSig = extractTableStructureSignature(before);
  const aSig = extractTableStructureSignature(after);
  const keys = Array.from(new Set([...Object.keys(bSig), ...Object.keys(aSig)]));
  const changedFields: string[] = [];
  const details: string[] = [];

  for (const key of keys) {
    const bv = bSig[key] ?? null;
    const av = aSig[key] ?? null;
    if (JSON.stringify(canonicalizeJsonValue(bv)) !== JSON.stringify(canonicalizeJsonValue(av))) {
      changedFields.push(key);
      if (
        (typeof bv === 'string' || typeof bv === 'boolean' || typeof bv === 'number' || bv === null) &&
        (typeof av === 'string' || typeof av === 'boolean' || typeof av === 'number' || av === null)
      ) {
        details.push(`${key}: ${JSON.stringify(bv)} -> ${JSON.stringify(av)}`);
      } else {
        details.push(`${key} modified`);
      }
    }
  }

  if (changedFields.length === 0) return null;
  return {
    tableId: after.id,
    tableName: after.name,
    changedFields,
    details,
  };
}

/**
 * Compute a rich semantic diff between two `SigCurveWorkspace` revisions.
 */
export function diffWorkspaces(
  before: SigCurveWorkspace,
  after: SigCurveWorkspace,
): WorkspaceSemanticDiff {
  const metadataChanged: string[] = [];
  if (before.name !== after.name) metadataChanged.push(`name: "${before.name}" -> "${after.name}"`);
  if ((before.description ?? '') !== (after.description ?? '')) metadataChanged.push('description updated');

  const tablesAdded: WorkspaceSemanticDiff['tablesAdded'] = [];
  const tablesRemoved: WorkspaceSemanticDiff['tablesRemoved'] = [];
  const tablesModified: TableStructureDelta[] = [];
  const cellChanges: CellChange[] = [];
  const exclusionChanges: ExclusionChange[] = [];

  const beforeTables = new Map(before.tables.map((t) => [t.id, t]));
  const afterTables = new Map(after.tables.map((t) => [t.id, t]));

  for (const [id, at] of afterTables) {
    const bt = beforeTables.get(id);
    if (!bt) {
      tablesAdded.push({ id: at.id, name: at.name, kind: at.kind });
      continue;
    }

    // Diff structural table fields (name, formats, labels, column/series/group names, etc.)
    const structDelta = diffTableStructure(bt, at);
    if (structDelta) {
      tablesModified.push(structDelta);
    }

    // Diff cell values
    const bCells = extractFlatCells(bt);
    const aCells = extractFlatCells(at);
    const allKeys = new Set([...bCells.keys(), ...aCells.keys()]);
    for (const key of allKeys) {
      const bc = bCells.get(key);
      const ac = aCells.get(key);
      const bv = bc?.value ?? null;
      const av = ac?.value ?? null;
      const same =
        typeof bv === 'number' && typeof av === 'number'
          ? Math.abs(bv - av) <= 1e-12
          : bv === av;
      if (!same) {
        cellChanges.push({
          tableId: at.id,
          tableName: at.name,
          cellRef: (ac ?? bc)!.ref,
          before: bv,
          after: av,
        });
      }
    }

    // Diff non-destructive exclusions
    const bEx = new Map(bt.exclusions.map((e) => [e.id, e]));
    const aEx = new Map(at.exclusions.map((e) => [e.id, e]));
    for (const [eid, ae] of aEx) {
      const be = bEx.get(eid);
      if (!be) {
        exclusionChanges.push({
          tableId: at.id,
          tableName: at.name,
          action: 'added',
          exclusionId: eid,
          cellRef: ae.cellRef,
          afterActive: ae.active,
          source: ae.source,
          reason: ae.reason,
        });
      } else if (be.active !== ae.active) {
        exclusionChanges.push({
          tableId: at.id,
          tableName: at.name,
          action: 'toggled',
          exclusionId: eid,
          cellRef: ae.cellRef,
          beforeActive: be.active,
          afterActive: ae.active,
          source: ae.source,
          reason: ae.reason,
        });
      } else if (be.reason !== ae.reason) {
        exclusionChanges.push({
          tableId: at.id,
          tableName: at.name,
          action: 'modified',
          exclusionId: eid,
          cellRef: ae.cellRef,
          beforeActive: be.active,
          afterActive: ae.active,
          source: ae.source,
          reason: ae.reason,
        });
      }
    }
    for (const [eid, be] of bEx) {
      if (!aEx.has(eid)) {
        exclusionChanges.push({
          tableId: bt.id,
          tableName: bt.name,
          action: 'removed',
          exclusionId: eid,
          cellRef: be.cellRef,
          beforeActive: be.active,
          source: be.source,
          reason: be.reason,
        });
      }
    }
  }
  for (const [id, bt] of beforeTables) {
    if (!afterTables.has(id)) {
      tablesRemoved.push({ id: bt.id, name: bt.name, kind: bt.kind });
    }
  }

  // Diff transforms
  const transformsChanged: WorkspaceSemanticDiff['transformsChanged'] = [];
  const bTrans = new Map(before.transforms.map((t) => [t.id, t]));
  const aTrans = new Map(after.transforms.map((t) => [t.id, t]));
  for (const [id, at] of aTrans) {
    const bt = bTrans.get(id);
    if (!bt) transformsChanged.push({ id, name: at.name, action: 'added' });
    else if (JSON.stringify(canonicalizeJsonValue(bt)) !== JSON.stringify(canonicalizeJsonValue(at))) {
      transformsChanged.push({ id, name: at.name, action: 'modified' });
    }
  }
  for (const [id, bt] of bTrans) {
    if (!aTrans.has(id)) transformsChanged.push({ id, name: bt.name, action: 'removed' });
  }

  // Diff analyses (spec + computed snapshot results)
  const analysisDeltas: AnalysisDelta[] = [];
  const bAn = new Map(before.analyses.map((a) => [a.id, a]));
  const aAn = new Map(after.analyses.map((a) => [a.id, a]));
  for (const [id, aa] of aAn) {
    const ba = bAn.get(id);
    if (!ba) {
      analysisDeltas.push({ analysisId: id, analysisName: aa.name, action: 'added', details: [`Added ${aa.spec.kind}`] });
      continue;
    }
    const specDiff = JSON.stringify(canonicalizeJsonValue(ba)) !== JSON.stringify(canonicalizeJsonValue(aa));
    const resNotes = summarizeResultDelta(
      before.computedSnapshot?.results?.[id],
      after.computedSnapshot?.results?.[id],
    );
    if (specDiff) {
      analysisDeltas.push({
        analysisId: id,
        analysisName: aa.name,
        action: 'spec_changed',
        details: ['Analysis specification modified', ...resNotes],
      });
    } else if (resNotes.length > 0) {
      analysisDeltas.push({
        analysisId: id,
        analysisName: aa.name,
        action: 'result_changed',
        details: resNotes,
      });
    }
  }
  for (const [id, ba] of bAn) {
    if (!aAn.has(id)) {
      analysisDeltas.push({ analysisId: id, analysisName: ba.name, action: 'removed', details: [`Removed ${ba.spec.kind}`] });
    }
  }

  // Diff plots
  const plotDeltas: PlotDelta[] = [];
  const bPlots = new Map(before.plots.map((p) => [p.id, p]));
  const aPlots = new Map(after.plots.map((p) => [p.id, p]));
  const trackedPlotKeys = [
    'title',
    'kind',
    'representation',
    'errorBar',
    'palette',
    'journalPreset',
    'widthMm',
    'heightMm',
    'xAxis',
    'yAxis',
    'brackets',
    'legend',
    'annotations',
    'seriesStyles',
  ] as const;
  for (const [id, ap] of aPlots) {
    const bp = bPlots.get(id);
    if (!bp) {
      plotDeltas.push({ plotId: id, plotName: ap.name, action: 'added', changedFields: [] });
      continue;
    }
    const changed: string[] = [];
    for (const key of trackedPlotKeys) {
      if (JSON.stringify(canonicalizeJsonValue(bp[key])) !== JSON.stringify(canonicalizeJsonValue(ap[key]))) {
        changed.push(key);
      }
    }
    if (changed.length > 0) {
      plotDeltas.push({ plotId: id, plotName: ap.name, action: 'modified', changedFields: changed });
    }
  }
  for (const [id, bp] of bPlots) {
    if (!aPlots.has(id)) {
      plotDeltas.push({ plotId: id, plotName: bp.name, action: 'removed', changedFields: [] });
    }
  }

  // Diff layouts
  const layoutsChanged: WorkspaceSemanticDiff['layoutsChanged'] = [];
  const bLay = new Map(before.layouts.map((l) => [l.id, l]));
  const aLay = new Map(after.layouts.map((l) => [l.id, l]));
  for (const [id, al] of aLay) {
    const bl = bLay.get(id);
    if (!bl) layoutsChanged.push({ id, name: al.name, action: 'added' });
    else if (JSON.stringify(canonicalizeJsonValue(bl)) !== JSON.stringify(canonicalizeJsonValue(al))) {
      layoutsChanged.push({ id, name: al.name, action: 'modified' });
    }
  }
  for (const [id, bl] of bLay) {
    if (!aLay.has(id)) layoutsChanged.push({ id, name: bl.name, action: 'removed' });
  }

  const summaryLines: string[] = [];
  if (metadataChanged.length > 0) summaryLines.push(`Metadata: ${metadataChanged.join('; ')}`);
  if (tablesAdded.length > 0) summaryLines.push(`Tables added: ${tablesAdded.map((t) => t.name).join(', ')}`);
  if (tablesRemoved.length > 0) summaryLines.push(`Tables removed: ${tablesRemoved.map((t) => t.name).join(', ')}`);
  if (tablesModified.length > 0) {
    summaryLines.push(
      `Tables structurally modified: ${tablesModified.map((t) => `${t.tableName} (${t.changedFields.join(', ')})`).join('; ')}`,
    );
  }
  if (cellChanges.length > 0) summaryLines.push(`Data cells modified: ${cellChanges.length}`);
  if (exclusionChanges.length > 0) summaryLines.push(`Outlier exclusions changed: ${exclusionChanges.length}`);
  if (transformsChanged.length > 0) summaryLines.push(`Transforms changed: ${transformsChanged.length}`);
  if (analysisDeltas.length > 0) summaryLines.push(`Analyses changed: ${analysisDeltas.length}`);
  if (plotDeltas.length > 0) summaryLines.push(`Plots changed: ${plotDeltas.length}`);
  if (layoutsChanged.length > 0) summaryLines.push(`Layouts changed: ${layoutsChanged.length}`);

  let reproducibilityLockChanged: WorkspaceSemanticDiff['reproducibilityLockChanged'];
  const beforeLockJson = before.reproducibilityLock
    ? JSON.stringify(canonicalizeJsonValue(before.reproducibilityLock))
    : null;
  const afterLockJson = after.reproducibilityLock
    ? JSON.stringify(canonicalizeJsonValue(after.reproducibilityLock))
    : null;
  if (beforeLockJson !== afterLockJson) {
    reproducibilityLockChanged = !beforeLockJson
      ? 'added'
      : !afterLockJson
        ? 'removed'
        : 'modified';
    summaryLines.push(`Reproducibility lock ${reproducibilityLockChanged}`);
  }

  let provenanceDelta: WorkspaceSemanticDiff['provenanceDelta'];
  const beforeProvJson = JSON.stringify(canonicalizeJsonValue(before.provenance));
  const afterProvJson = JSON.stringify(canonicalizeJsonValue(after.provenance));
  if (beforeProvJson !== afterProvJson) {
    provenanceDelta = {
      beforeCount: before.provenance.length,
      afterCount: after.provenance.length,
    };
    summaryLines.push(
      `Provenance log changed (${before.provenance.length} -> ${after.provenance.length} entries)`,
    );
  }

  const identical =
    metadataChanged.length === 0 &&
    tablesAdded.length === 0 &&
    tablesRemoved.length === 0 &&
    tablesModified.length === 0 &&
    cellChanges.length === 0 &&
    exclusionChanges.length === 0 &&
    transformsChanged.length === 0 &&
    analysisDeltas.length === 0 &&
    plotDeltas.length === 0 &&
    layoutsChanged.length === 0 &&
    reproducibilityLockChanged === undefined &&
    provenanceDelta === undefined;

  return {
    identical,
    metadataChanged,
    tablesAdded,
    tablesRemoved,
    tablesModified,
    cellChanges,
    exclusionChanges,
    transformsChanged,
    analysisDeltas,
    plotDeltas,
    layoutsChanged,
    ...(reproducibilityLockChanged ? { reproducibilityLockChanged } : {}),
    ...(provenanceDelta ? { provenanceDelta } : {}),
    summaryLines: identical ? ['No semantic differences.'] : summaryLines,
  };
}

/** Format a `WorkspaceSemanticDiff` as crisp Markdown for CLI `sigcurve diff` and PR reviews. */
export function formatWorkspaceDiffMarkdown(diff: WorkspaceSemanticDiff): string {
  if (diff.identical) return 'No semantic differences.\n';
  const lines: string[] = ['# SigCurve Semantic Diff', ''];
  for (const s of diff.summaryLines) lines.push(`- ${s}`);
  if (diff.tablesModified.length > 0) {
    lines.push('', '## Table Structure Changes', '');
    for (const t of diff.tablesModified) {
      lines.push(`- **${t.tableName}**: ${t.details.join('; ')}`);
    }
  }
  if (diff.cellChanges.length > 0) {
    lines.push('', '## Cell Edits', '');
    for (const c of diff.cellChanges.slice(0, 50)) {
      lines.push(
        `- **${c.tableName}** [${c.cellRef.columnId}, sub ${c.cellRef.subcolumnIndex}, row ${c.cellRef.rowIndex}]: \`${String(c.before)}\` → \`${String(c.after)}\``,
      );
    }
    if (diff.cellChanges.length > 50) {
      lines.push(`- _…and ${diff.cellChanges.length - 50} more cell changes_`);
    }
  }
  if (diff.exclusionChanges.length > 0) {
    lines.push('', '## Exclusion Audit Trail', '');
    for (const e of diff.exclusionChanges) {
      lines.push(
        `- **${e.tableName}** (${e.action}, ${e.source}): [${e.cellRef.columnId}, sub ${e.cellRef.subcolumnIndex}, row ${e.cellRef.rowIndex}] — ${e.reason}`,
      );
    }
  }
  if (diff.analysisDeltas.length > 0) {
    lines.push('', '## Analysis Changes', '');
    for (const a of diff.analysisDeltas) {
      lines.push(`- **${a.analysisName}** (${a.action}): ${a.details.join('; ')}`);
    }
  }
  if (diff.plotDeltas.length > 0) {
    lines.push('', '## Plot Changes', '');
    for (const p of diff.plotDeltas) {
      lines.push(
        `- **${p.plotName}** (${p.action})${p.changedFields.length ? `: ${p.changedFields.join(', ')}` : ''}`,
      );
    }
  }
  return lines.join('\n') + '\n';
}
