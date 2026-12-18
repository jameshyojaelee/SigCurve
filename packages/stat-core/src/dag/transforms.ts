/**
 * Pure-TypeScript Reactive Data Table Transform Pipeline.
 *
 * Implements all 8 canonical SigCurve transforms (`log10`, `ln`,
 * `normalize_0_100`, `baseline_subtract`, `fold_change`, `ddCt`,
 * `prune_rows`, `formula_col`) across all compatible DataTable archetypes,
 * strictly respecting non-destructive `exclusions[]` and using the safe
 * recursive-descent AST evaluator for `formula_col` (zero `eval` / `Function`).
 *
 * Zero DOM / zero Node builtins.
 */

import { evaluateAst, parseExpression } from '../nlreg/custom-ast.js';
import {
  getEffectiveCellValue,
  isCellExcluded,
  type BaselineSubtractTransformStep,
  type CellExclusion,
  type CellValue,
  type ColumnTable,
  type DataTable,
  type DdCtTransformStep,
  type FoldChangeTransformStep,
  type FormulaColTransformStep,
  type GroupedTable,
  type LnTransformStep,
  type Log10TransformStep,
  type MultipleVariablesTable,
  type NestedTable,
  type Normalize0100TransformStep,
  type PruneRowsTransformStep,
  type TransformNode,
  type TransformStep,
  type XYTable,
} from '../schema/index.js';

function cloneTable<T extends DataTable>(table: T): T {
  return structuredClone(table);
}

function safeFinite(v: number): CellValue {
  return Number.isFinite(v) ? v : null;
}

function meanOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i]!;
  return sum / values.length;
}

function matchesFilter(id: string, filter?: readonly string[]): boolean {
  return !filter || filter.length === 0 || filter.includes(id);
}

function getEffectiveNumericAt(
  table: DataTable,
  columnId: string,
  subcolumnIndex: number,
  rowIndex: number,
): number | null {
  const v = getEffectiveCellValue(table, { columnId, subcolumnIndex, rowIndex });
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function isSummarySubcolumnFormat(table: DataTable): boolean {
  return (
    (table.kind === 'xy' || table.kind === 'grouped') &&
    table.subcolumnFormat !== 'replicates'
  );
}

function isNestedCellExcluded(
  table: Pick<DataTable, 'exclusions'>,
  groupId: string,
  replicateId: string,
  subcolumnIndex: number,
  rowIndex: number,
): boolean {
  return (
    isCellExcluded(table, { columnId: groupId, subcolumnIndex, rowIndex }) ||
    isCellExcluded(table, { columnId: replicateId, subcolumnIndex: 0, rowIndex })
  );
}

function collectEffectiveNumbersForColumn(
  table: DataTable,
  columnId: string,
): number[] {
  const out: number[] = [];
  switch (table.kind) {
    case 'xy': {
      if (columnId === '__x__') {
        for (let r = 0; r < table.xValues.length; r++) {
          const v = getEffectiveNumericAt(table, '__x__', 0, r);
          if (v !== null) out.push(v);
        }
        return out;
      }
      const s = table.series.find((x) => x.id === columnId);
      if (!s) return out;
      const maxSub = isSummarySubcolumnFormat(table) ? Math.min(1, s.subcolumns.length) : s.subcolumns.length;
      for (let sub = 0; sub < maxSub; sub++) {
        const col = s.subcolumns[sub]!;
        for (let r = 0; r < col.length; r++) {
          const v = getEffectiveNumericAt(table, s.id, sub, r);
          if (v !== null) out.push(v);
        }
      }
      return out;
    }
    case 'column': {
      const c = table.columns.find((x) => x.id === columnId);
      if (!c) return out;
      for (let r = 0; r < c.values.length; r++) {
        const v = getEffectiveNumericAt(table, c.id, 0, r);
        if (v !== null) out.push(v);
      }
      return out;
    }
    case 'grouped': {
      const g = table.groups.find((x) => x.id === columnId);
      if (!g) return out;
      const maxSub = isSummarySubcolumnFormat(table) ? Math.min(1, g.subcolumns.length) : g.subcolumns.length;
      for (let sub = 0; sub < maxSub; sub++) {
        const col = g.subcolumns[sub]!;
        for (let r = 0; r < col.length; r++) {
          const v = getEffectiveNumericAt(table, g.id, sub, r);
          if (v !== null) out.push(v);
        }
      }
      return out;
    }
    case 'nested': {
      const g = table.groups.find((x) => x.id === columnId);
      if (!g) return out;
      for (let sub = 0; sub < g.replicates.length; sub++) {
        const rep = g.replicates[sub]!;
        for (let r = 0; r < rep.values.length; r++) {
          const v = getEffectiveNumericAt(table, g.id, sub, r);
          if (v !== null) out.push(v);
        }
      }
      return out;
    }
    case 'multiple_variables': {
      const c = table.columns.find((x) => x.id === columnId);
      if (!c || c.kind !== 'numeric') return out;
      for (let r = 0; r < c.values.length; r++) {
        const v = getEffectiveNumericAt(table, c.id, 0, r);
        if (v !== null) out.push(v);
      }
      return out;
    }
    default:
      return out;
  }
}

function collectRowMeanInColumn(
  table: DataTable,
  columnId: string,
  rowIndex: number,
): number | null {
  switch (table.kind) {
    case 'xy': {
      const s = table.series.find((x) => x.id === columnId);
      if (!s) return null;
      if (isSummarySubcolumnFormat(table)) {
        return getEffectiveNumericAt(table, s.id, 0, rowIndex);
      }
      const vals: number[] = [];
      for (let sub = 0; sub < s.subcolumns.length; sub++) {
        const v = getEffectiveNumericAt(table, s.id, sub, rowIndex);
        if (v !== null) vals.push(v);
      }
      return meanOf(vals);
    }
    case 'column':
      return getEffectiveNumericAt(table, columnId, 0, rowIndex);
    case 'grouped': {
      const g = table.groups.find((x) => x.id === columnId);
      if (!g) return null;
      if (isSummarySubcolumnFormat(table)) {
        return getEffectiveNumericAt(table, g.id, 0, rowIndex);
      }
      const vals: number[] = [];
      for (let sub = 0; sub < g.subcolumns.length; sub++) {
        const v = getEffectiveNumericAt(table, g.id, sub, rowIndex);
        if (v !== null) vals.push(v);
      }
      return meanOf(vals);
    }
    case 'nested': {
      const g = table.groups.find((x) => x.id === columnId);
      if (!g) return null;
      const vals: number[] = [];
      for (let sub = 0; sub < g.replicates.length; sub++) {
        const v = getEffectiveNumericAt(table, g.id, sub, rowIndex);
        if (v !== null) vals.push(v);
      }
      return meanOf(vals);
    }
    case 'multiple_variables':
      return getEffectiveNumericAt(table, columnId, 0, rowIndex);
    default:
      return null;
  }
}

// ============================================================================
// 1 & 2. Log10 / Ln Transform
// ============================================================================

function applyLogTransform(
  table: DataTable,
  step: Log10TransformStep | LnTransformStep,
): DataTable {
  const out = cloneTable(table);
  const mult = step.multiplier ?? 1;
  const offset = step.offset ?? 0;
  const fn = (v: number): CellValue => {
    const arg = mult * v + offset;
    if (!(arg > 0)) return null;
    return safeFinite(step.kind === 'log10' ? Math.log10(arg) : Math.log(arg));
  };

  const logBaseDenom = step.kind === 'log10' ? Math.LN10 : 1;
  const propagateErr = (err: number, origMean: CellValue | undefined): CellValue => {
    if (origMean === null || origMean === undefined || !Number.isFinite(origMean)) return null;
    const arg = mult * origMean + offset;
    if (!(arg > 0)) return null;
    return safeFinite((Math.abs(mult) * err) / (arg * logBaseDenom));
  };

  switch (out.kind) {
    case 'xy': {
      if (step.target === 'x' || step.target === 'both') {
        const origX = out.xValues.slice();
        out.xValues = out.xValues.map((v, r) => {
          if (v === null || isCellExcluded(out, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r })) {
            return v;
          }
          return fn(v);
        });
        if (out.xFormat !== 'numbers' && out.xError) {
          out.xError = out.xError.map((v, r) => {
            if (v === null || isCellExcluded(out, { columnId: '__x__', subcolumnIndex: 1, rowIndex: r })) {
              return v;
            }
            return propagateErr(v, origX[r]);
          });
        }
      }
      if (step.target === 'y' || step.target === 'both' || step.target === 'columns') {
        const isSummary = isSummarySubcolumnFormat(out);
        for (const s of out.series) {
          if (!matchesFilter(s.id, step.columnIds)) continue;
          const origMeans = s.subcolumns[0] ? s.subcolumns[0].slice() : [];
          s.subcolumns = s.subcolumns.map((sub, subIdx) =>
            sub.map((v, r) => {
              if (v === null || isCellExcluded(out, { columnId: s.id, subcolumnIndex: subIdx, rowIndex: r })) {
                return v;
              }
              if (isSummary) {
                if (subIdx === 0) return fn(v);
                if (subIdx === 1) return propagateErr(v, origMeans[r]);
                // subIdx >= 2 (N) stays untouched
                return v;
              }
              return fn(v);
            }),
          );
        }
      }
      return out;
    }
    case 'column': {
      for (const c of out.columns) {
        if (!matchesFilter(c.id, step.columnIds)) continue;
        c.values = c.values.map((v, r) => {
          if (v === null || isCellExcluded(out, { columnId: c.id, subcolumnIndex: 0, rowIndex: r })) {
            return v;
          }
          return fn(v);
        });
      }
      return out;
    }
    case 'grouped': {
      const isSummary = isSummarySubcolumnFormat(out);
      for (const g of out.groups) {
        if (!matchesFilter(g.id, step.columnIds)) continue;
        const origMeans = g.subcolumns[0] ? g.subcolumns[0].slice() : [];
        g.subcolumns = g.subcolumns.map((sub, subIdx) =>
          sub.map((v, r) => {
            if (v === null || isCellExcluded(out, { columnId: g.id, subcolumnIndex: subIdx, rowIndex: r })) {
              return v;
            }
            if (isSummary) {
              if (subIdx === 0) return fn(v);
              if (subIdx === 1) return propagateErr(v, origMeans[r]);
              return v;
            }
            return fn(v);
          }),
        );
      }
      return out;
    }
    case 'nested': {
      for (const g of out.groups) {
        if (!matchesFilter(g.id, step.columnIds)) continue;
        g.replicates = g.replicates.map((rep, subIdx) => ({
          ...rep,
          values: rep.values.map((v, r) => {
            if (v === null || isNestedCellExcluded(out, g.id, rep.id, subIdx, r)) {
              return v;
            }
            return fn(v);
          }),
        }));
      }
      return out;
    }
    case 'multiple_variables': {
      for (const c of out.columns) {
        if (c.kind !== 'numeric' || !matchesFilter(c.id, step.columnIds)) continue;
        c.values = c.values.map((v, r) => {
          if (typeof v !== 'number' || isCellExcluded(out, { columnId: c.id, subcolumnIndex: 0, rowIndex: r })) {
            return v;
          }
          return fn(v);
        });
      }
      return out;
    }
    default:
      return out;
  }
}

// ============================================================================
// 3. Normalize 0–100% (or 0–1 Fraction)
// ============================================================================

function getTableColumnIds(table: DataTable): string[] {
  switch (table.kind) {
    case 'xy':
      return table.series.map((s) => s.id);
    case 'column':
      return table.columns.map((c) => c.id);
    case 'grouped':
      return table.groups.map((g) => g.id);
    case 'nested':
      return table.groups.map((g) => g.id);
    case 'multiple_variables':
      return table.columns.filter((c) => c.kind === 'numeric').map((c) => c.id);
    default:
      return [];
  }
}

function getColumnRowCount(table: DataTable, columnId: string): number {
  switch (table.kind) {
    case 'xy': {
      const s = table.series.find((x) => x.id === columnId);
      return s ? Math.max(0, ...s.subcolumns.map((sc) => sc.length)) : 0;
    }
    case 'column':
      return table.columns.find((c) => c.id === columnId)?.values.length ?? 0;
    case 'grouped': {
      const g = table.groups.find((x) => x.id === columnId);
      return g ? Math.max(table.rowLabels.length, ...g.subcolumns.map((sc) => sc.length)) : 0;
    }
    case 'nested': {
      const g = table.groups.find((x) => x.id === columnId);
      return g ? Math.max(0, ...g.replicates.map((r) => r.values.length)) : 0;
    }
    case 'multiple_variables':
      return table.columns.find((c) => c.id === columnId)?.values.length ?? 0;
    default:
      return 0;
  }
}

function mapTableNumericValues(
  table: DataTable,
  columnIdsFilter: readonly string[] | undefined,
  transformCell: (
    columnId: string,
    subcolumnIndex: number,
    rowIndex: number,
    value: number,
  ) => CellValue,
  transformSummaryError?: (
    columnId: string,
    rowIndex: number,
    errorValue: number,
    rawMean: number | null,
  ) => CellValue,
): DataTable {
  const out = cloneTable(table);
  const isSummary = isSummarySubcolumnFormat(out);
  switch (out.kind) {
    case 'xy':
      for (const s of out.series) {
        if (!matchesFilter(s.id, columnIdsFilter)) continue;
        const origMeans = s.subcolumns[0] ? s.subcolumns[0].slice() : [];
        s.subcolumns = s.subcolumns.map((sub, subIdx) =>
          sub.map((v, r) => {
            if (v === null || isCellExcluded(out, { columnId: s.id, subcolumnIndex: subIdx, rowIndex: r })) {
              return v;
            }
            if (isSummary) {
              if (subIdx === 0) return transformCell(s.id, 0, r, v);
              if (subIdx === 1) {
                const rawMean = typeof origMeans[r] === 'number' ? origMeans[r]! : null;
                return transformSummaryError ? transformSummaryError(s.id, r, v, rawMean) : v;
              }
              return v;
            }
            return transformCell(s.id, subIdx, r, v);
          }),
        );
      }
      return out;
    case 'column':
      for (const c of out.columns) {
        if (!matchesFilter(c.id, columnIdsFilter)) continue;
        c.values = c.values.map((v, r) => {
          if (v === null || isCellExcluded(out, { columnId: c.id, subcolumnIndex: 0, rowIndex: r })) {
            return v;
          }
          return transformCell(c.id, 0, r, v);
        });
      }
      return out;
    case 'grouped':
      for (const g of out.groups) {
        if (!matchesFilter(g.id, columnIdsFilter)) continue;
        const origMeans = g.subcolumns[0] ? g.subcolumns[0].slice() : [];
        g.subcolumns = g.subcolumns.map((sub, subIdx) =>
          sub.map((v, r) => {
            if (v === null || isCellExcluded(out, { columnId: g.id, subcolumnIndex: subIdx, rowIndex: r })) {
              return v;
            }
            if (isSummary) {
              if (subIdx === 0) return transformCell(g.id, 0, r, v);
              if (subIdx === 1) {
                const rawMean = typeof origMeans[r] === 'number' ? origMeans[r]! : null;
                return transformSummaryError ? transformSummaryError(g.id, r, v, rawMean) : v;
              }
              return v;
            }
            return transformCell(g.id, subIdx, r, v);
          }),
        );
      }
      return out;
    case 'nested':
      for (const g of out.groups) {
        if (!matchesFilter(g.id, columnIdsFilter)) continue;
        g.replicates = g.replicates.map((rep, subIdx) => ({
          ...rep,
          values: rep.values.map((v, r) => {
            if (v === null || isNestedCellExcluded(out, g.id, rep.id, subIdx, r)) {
              return v;
            }
            return transformCell(g.id, subIdx, r, v);
          }),
        }));
      }
      return out;
    case 'multiple_variables':
      for (const c of out.columns) {
        if (c.kind !== 'numeric' || !matchesFilter(c.id, columnIdsFilter)) continue;
        c.values = c.values.map((v, r) => {
          if (typeof v !== 'number' || isCellExcluded(out, { columnId: c.id, subcolumnIndex: 0, rowIndex: r })) {
            return v;
          }
          return transformCell(c.id, 0, r, v);
        });
      }
      return out;
    default:
      return out;
  }
}

function applyNormalize0100(
  table: DataTable,
  step: Normalize0100TransformStep,
): DataTable {
  const targetCols = getTableColumnIds(table).filter((id) => matchesFilter(id, step.columnIds));
  if (targetCols.length === 0) return cloneTable(table);

  // Global min/max across all target columns
  let overallMin = Infinity;
  let overallMax = -Infinity;
  const colValues = new Map<string, number[]>();
  for (const colId of targetCols) {
    const vals = collectEffectiveNumbersForColumn(table, colId);
    colValues.set(colId, vals);
    for (const v of vals) {
      if (v < overallMin) overallMin = v;
      if (v > overallMax) overallMax = v;
    }
  }

  const resolveAnchor = (
    def: Normalize0100TransformStep['zeroDef'] | Normalize0100TransformStep['hundredDef'],
    colId: string,
    constantVal?: number,
    anchorColId?: string,
  ): number | null => {
    const vals = colValues.get(colId) ?? [];
    switch (def) {
      case 'smallest_in_series':
        return vals.length > 0 ? Math.min(...vals) : null;
      case 'largest_in_series':
        return vals.length > 0 ? Math.max(...vals) : null;
      case 'smallest_overall':
        return Number.isFinite(overallMin) ? overallMin : null;
      case 'largest_overall':
        return Number.isFinite(overallMax) ? overallMax : null;
      case 'first_row': {
        const nRows = getColumnRowCount(table, colId);
        for (let r = 0; r < nRows; r++) {
          const m = collectRowMeanInColumn(table, colId, r);
          if (m !== null) return m;
        }
        return null;
      }
      case 'last_row': {
        const nRows = getColumnRowCount(table, colId);
        for (let r = nRows - 1; r >= 0; r--) {
          const m = collectRowMeanInColumn(table, colId, r);
          if (m !== null) return m;
        }
        return null;
      }
      case 'column_mean': {
        const refId = anchorColId ?? colId;
        const refVals = collectEffectiveNumbersForColumn(table, refId);
        return meanOf(refVals);
      }
      case 'constant':
        return constantVal !== undefined && Number.isFinite(constantVal) ? constantVal : null;
    }
  };

  const scale = step.outputScale === 'fraction' ? 1 : 100;
  const anchors = new Map<string, { z0: number; span: number } | null>();
  for (const colId of targetCols) {
    const z0 = resolveAnchor(step.zeroDef, colId, step.zeroValue, step.zeroColumnId);
    const z100 = resolveAnchor(step.hundredDef, colId, step.hundredValue, step.hundredColumnId);
    if (z0 === null || z100 === null || Math.abs(z100 - z0) <= 1e-300) {
      anchors.set(colId, null);
    } else {
      anchors.set(colId, { z0, span: z100 - z0 });
    }
  }

  return mapTableNumericValues(
    table,
    step.columnIds,
    (colId, _sub, _row, v) => {
      const anchor = anchors.get(colId);
      if (!anchor) return null;
      return safeFinite((scale * (v - anchor.z0)) / anchor.span);
    },
    (colId, _row, err) => {
      const anchor = anchors.get(colId);
      if (!anchor) return null;
      return safeFinite((scale * err) / Math.abs(anchor.span));
    },
  );
}

// ============================================================================
// 4. Baseline Subtract / Ratio / Percent Change
// ============================================================================

function applyBaselineSubtract(
  table: DataTable,
  step: BaselineSubtractTransformStep,
): DataTable {
  const targetCols = getTableColumnIds(table).filter((id) => matchesFilter(id, step.columnIds));
  const baselines = new Map<string, number | null>();

  for (const colId of targetCols) {
    let base: number | null = null;
    switch (step.baselineSource) {
      case 'first_row':
        base = collectRowMeanInColumn(table, colId, 0);
        break;
      case 'row_index':
        base = collectRowMeanInColumn(table, colId, step.baselineRowIndex ?? 0);
        break;
      case 'column_mean': {
        const refId = step.baselineColumnId ?? colId;
        base = meanOf(collectEffectiveNumbersForColumn(table, refId));
        break;
      }
      case 'constant':
        base =
          step.baselineValue !== undefined && Number.isFinite(step.baselineValue)
            ? step.baselineValue
            : null;
        break;
    }
    baselines.set(colId, base);
  }

  return mapTableNumericValues(
    table,
    step.columnIds,
    (colId, _sub, _row, v) => {
      const b = baselines.get(colId) ?? null;
      if (b === null) return null;
      switch (step.mode) {
        case 'subtract':
          return safeFinite(v - b);
        case 'ratio':
          return Math.abs(b) > 1e-300 ? safeFinite(v / b) : null;
        case 'percent_change':
          return Math.abs(b) > 1e-300 ? safeFinite((100 * (v - b)) / b) : null;
      }
    },
    (colId, _row, err) => {
      const b = baselines.get(colId) ?? null;
      if (b === null) return null;
      switch (step.mode) {
        case 'subtract':
          return safeFinite(err);
        case 'ratio':
          return Math.abs(b) > 1e-300 ? safeFinite(err / Math.abs(b)) : null;
        case 'percent_change':
          return Math.abs(b) > 1e-300 ? safeFinite((100 * err) / Math.abs(b)) : null;
      }
    },
  );
}

// ============================================================================
// 5. Fold Change (Optional log2 Output)
// ============================================================================

function applyFoldChange(
  table: DataTable,
  step: FoldChangeTransformStep,
): DataTable {
  const allCols = getTableColumnIds(table);
  const targetCols = allCols.filter((id) => matchesFilter(id, step.columnIds));

  let globalControl: number | null = null;
  if (step.controlSource === 'constant') {
    globalControl =
      step.controlValue !== undefined && Number.isFinite(step.controlValue)
        ? step.controlValue
        : null;
  } else if (step.controlSource === 'first_column' && allCols.length > 0) {
    globalControl = meanOf(collectEffectiveNumbersForColumn(table, allCols[0]!));
  } else if (step.controlSource === 'column_id' && step.controlColumnId) {
    globalControl = meanOf(collectEffectiveNumbersForColumn(table, step.controlColumnId));
  }

  const perColControl = new Map<string, number | null>();
  for (const colId of targetCols) {
    if (step.controlSource === 'first_row') {
      perColControl.set(colId, collectRowMeanInColumn(table, colId, 0));
    } else {
      perColControl.set(colId, globalControl);
    }
  }

  return mapTableNumericValues(
    table,
    step.columnIds,
    (colId, _sub, _row, v) => {
      const ctrl = perColControl.get(colId) ?? null;
      if (ctrl === null || Math.abs(ctrl) <= 1e-300) return null;
      const fc = v / ctrl;
      if (step.log2Output) {
        return fc > 0 ? safeFinite(Math.log2(fc)) : null;
      }
      return safeFinite(fc);
    },
    (colId, _row, err, rawMean) => {
      const ctrl = perColControl.get(colId) ?? null;
      if (ctrl === null || Math.abs(ctrl) <= 1e-300) return null;
      if (step.log2Output) {
        if (rawMean === null || rawMean / ctrl <= 0) return null;
        return safeFinite(err / (Math.abs(rawMean) * Math.LN2));
      }
      return safeFinite(err / Math.abs(ctrl));
    },
  );
}

// ============================================================================
// 6. qPCR Delta-Delta Ct (Livak & Schmittgen 2001 / Pfaffl)
// ============================================================================

function formatDdCtValue(
  deltaCt: number,
  calibratorDeltaCt: number | null,
  ampBase: number,
  mode: NonNullable<DdCtTransformStep['outputMode']>,
): CellValue {
  if (mode === 'delta_ct') {
    return safeFinite(deltaCt);
  }
  if (calibratorDeltaCt === null) return null;
  const ddCt = deltaCt - calibratorDeltaCt;
  switch (mode) {
    case 'delta_delta_ct':
      return safeFinite(ddCt);
    case 'log2_fold_change':
      return safeFinite(-ddCt * Math.log2(ampBase));
    case 'fold_change':
      return safeFinite(Math.pow(ampBase, -ddCt));
  }
}

function applyDdCtTransform(
  table: DataTable,
  step: DdCtTransformStep,
): DataTable {
  const rawEff = step.efficiency ?? 2.0;
  // Support both amplification factor (2.0 = 100%) and fractional efficiency (1.0 = 100%, 0.95 = 95%)
  const ampBase = rawEff > 1 ? rawEff : rawEff > 0 ? 1 + rawEff : 2.0;
  const mode = step.outputMode ?? 'fold_change';

  if (table.kind === 'grouped') {
    const out = cloneTable(table) as GroupedTable;
    const refRowIdx = step.referenceGeneRowLabel
      ? table.rowLabels.findIndex(
          (lbl) => lbl.trim().toLowerCase() === step.referenceGeneRowLabel!.trim().toLowerCase(),
        )
      : 0;
    if (refRowIdx < 0) return out;

    const calGroupIdx = step.calibratorColumnId
      ? table.groups.findIndex((g) => g.id === step.calibratorColumnId)
      : step.calibratorGroupName
        ? table.groups.findIndex(
            (g) => g.name.trim().toLowerCase() === step.calibratorGroupName!.trim().toLowerCase(),
          )
        : 0;
    const calGroup = calGroupIdx >= 0 ? table.groups[calGroupIdx] : undefined;

    // Compute deltaCt[groupIdx][subIdx][rowIdx]
    const nGroups = table.groups.length;
    const nRows = table.rowLabels.length;
    const deltaCtGrid: (number | null)[][][] = [];

    for (let gIdx = 0; gIdx < nGroups; gIdx++) {
      const grp = table.groups[gIdx]!;
      const refMeanForGroup = collectRowMeanInColumn(table, grp.id, refRowIdx);
      const grpDelta: (number | null)[][] = [];
      for (let sub = 0; sub < grp.subcolumns.length; sub++) {
        const refVal = getEffectiveNumericAt(table, grp.id, sub, refRowIdx) ?? refMeanForGroup;
        const subDelta: (number | null)[] = [];
        for (let r = 0; r < nRows; r++) {
          const val = getEffectiveNumericAt(table, grp.id, sub, r);
          subDelta.push(val !== null && refVal !== null ? val - refVal : null);
        }
        grpDelta.push(subDelta);
      }
      deltaCtGrid.push(grpDelta);
    }

    // Calibrator mean deltaCt per gene row
    const calDeltaMeans: (number | null)[] = new Array<number | null>(nRows).fill(null);
    if (calGroup && calGroupIdx >= 0) {
      for (let r = 0; r < nRows; r++) {
        const vals: number[] = [];
        for (let sub = 0; sub < calGroup.subcolumns.length; sub++) {
          const v = deltaCtGrid[calGroupIdx]?.[sub]?.[r] ?? null;
          if (v !== null) vals.push(v);
        }
        calDeltaMeans[r] = meanOf(vals);
      }
    }

    for (let gIdx = 0; gIdx < nGroups; gIdx++) {
      const grp = out.groups[gIdx]!;
      for (let sub = 0; sub < grp.subcolumns.length; sub++) {
        for (let r = 0; r < grp.subcolumns[sub]!.length; r++) {
          if (isCellExcluded(out, { columnId: grp.id, subcolumnIndex: sub, rowIndex: r })) {
            continue;
          }
          const dCt = deltaCtGrid[gIdx]?.[sub]?.[r] ?? null;
          grp.subcolumns[sub]![r] =
            dCt !== null
              ? formatDdCtValue(dCt, calDeltaMeans[r] ?? null, ampBase, mode)
              : null;
        }
      }
    }
    return out;
  }

  if (table.kind === 'column') {
    const out = cloneTable(table) as ColumnTable;
    const refCol = step.referenceGeneColumnId
      ? table.columns.find((c) => c.id === step.referenceGeneColumnId)
      : undefined;
    const refMean = refCol ? meanOf(collectEffectiveNumbersForColumn(table, refCol.id)) : 0;

    // Compute deltaCt per column and row
    const deltaMap = new Map<string, (number | null)[]>();
    for (const col of table.columns) {
      const arr: (number | null)[] = [];
      for (let r = 0; r < col.values.length; r++) {
        const v = getEffectiveNumericAt(table, col.id, 0, r);
        if (v === null) {
          arr.push(null);
        } else if (refCol) {
          const refR = getEffectiveNumericAt(table, refCol.id, 0, r) ?? refMean;
          arr.push(refR !== null ? v - refR : null);
        } else {
          arr.push(v);
        }
      }
      deltaMap.set(col.id, arr);
    }

    const calCol = step.calibratorColumnId
      ? table.columns.find((c) => c.id === step.calibratorColumnId)
      : step.calibratorGroupName
        ? table.columns.find(
            (c) => c.name.trim().toLowerCase() === step.calibratorGroupName!.trim().toLowerCase(),
          )
        : table.columns.find((c) => c.id !== refCol?.id) ?? table.columns[0];

    const calVals = calCol
      ? (deltaMap.get(calCol.id) ?? []).filter((x): x is number => x !== null)
      : [];
    const calDeltaMean = meanOf(calVals);

    for (const col of out.columns) {
      const dArr = deltaMap.get(col.id) ?? [];
      col.values = col.values.map((orig, r) => {
        if (isCellExcluded(out, { columnId: col.id, subcolumnIndex: 0, rowIndex: r })) {
          return orig;
        }
        const dCt = dArr[r] ?? null;
        return dCt !== null ? formatDdCtValue(dCt, calDeltaMean, ampBase, mode) : null;
      });
    }
    return out;
  }

  if (table.kind === 'multiple_variables') {
    const out = cloneTable(table) as MultipleVariablesTable;
    const numericCols = table.columns.filter((c) => c.kind === 'numeric');
    const refCol = step.referenceGeneColumnId
      ? numericCols.find((c) => c.id === step.referenceGeneColumnId)
      : undefined;
    const refMean = refCol ? meanOf(collectEffectiveNumbersForColumn(table, refCol.id)) : 0;

    const deltaMap = new Map<string, (number | null)[]>();
    for (const col of numericCols) {
      const arr: (number | null)[] = [];
      for (let r = 0; r < col.values.length; r++) {
        const v = getEffectiveNumericAt(table, col.id, 0, r);
        if (v === null) {
          arr.push(null);
        } else if (refCol) {
          const refR = getEffectiveNumericAt(table, refCol.id, 0, r) ?? refMean;
          arr.push(refR !== null ? v - refR : null);
        } else {
          arr.push(v);
        }
      }
      deltaMap.set(col.id, arr);
    }

    const calCol = step.calibratorColumnId
      ? numericCols.find((c) => c.id === step.calibratorColumnId)
      : step.calibratorGroupName
        ? numericCols.find(
            (c) => c.name.trim().toLowerCase() === step.calibratorGroupName!.trim().toLowerCase(),
          )
        : numericCols.find((c) => c.id !== refCol?.id) ?? numericCols[0];
    const calDeltaMean = calCol
      ? meanOf((deltaMap.get(calCol.id) ?? []).filter((x): x is number => x !== null))
      : null;

    for (const col of out.columns) {
      if (col.kind !== 'numeric') continue;
      const dArr = deltaMap.get(col.id) ?? [];
      col.values = col.values.map((orig, r) => {
        if (isCellExcluded(out, { columnId: col.id, subcolumnIndex: 0, rowIndex: r })) {
          return orig;
        }
        const dCt = dArr[r] ?? null;
        return dCt !== null ? formatDdCtValue(dCt, calDeltaMean, ampBase, mode) : null;
      });
    }
    return out;
  }

  return cloneTable(table);
}

// ============================================================================
// 7. Prune Rows (Preserving & Remapping Exclusions and Row Titles)
// ============================================================================

function remapExclusions(
  table: DataTable,
  keptIndices: readonly number[],
  oldToNewRow: ReadonlyMap<number, number>,
): CellExclusion[] {
  const out: CellExclusion[] = [];
  if (table.kind === 'parts_of_whole') {
    const keptSliceIds = new Set<string>();
    for (const r of keptIndices) {
      const sl = table.slices[r];
      if (sl) keptSliceIds.add(sl.id);
    }
    for (const ex of table.exclusions) {
      if (ex.cellRef.columnId === 'values' || ex.cellRef.columnId === 'slices') {
        const nextRow = oldToNewRow.get(ex.cellRef.rowIndex);
        if (nextRow !== undefined) {
          out.push({
            ...ex,
            cellRef: {
              ...ex.cellRef,
              rowIndex: nextRow,
            },
          });
        }
      } else if (keptSliceIds.has(ex.cellRef.columnId)) {
        // Slice-ID-keyed exclusions address { columnId: slice.id, subcolumnIndex: 0, rowIndex: 0 }
        out.push({
          ...ex,
          cellRef: {
            ...ex.cellRef,
            rowIndex: 0,
          },
        });
      }
    }
    return out;
  }

  for (const ex of table.exclusions) {
    const nextRow = oldToNewRow.get(ex.cellRef.rowIndex);
    if (nextRow !== undefined) {
      out.push({
        ...ex,
        cellRef: {
          ...ex.cellRef,
          rowIndex: nextRow,
        },
      });
    }
  }
  return out;
}

function getRowCountForTable(table: DataTable): number {
  switch (table.kind) {
    case 'xy':
      return Math.max(
        table.xValues.length,
        ...table.series.flatMap((s) => s.subcolumns.map((sc) => sc.length)),
      );
    case 'column':
      return Math.max(0, ...table.columns.map((c) => c.values.length));
    case 'grouped':
      return Math.max(
        table.rowLabels.length,
        ...table.groups.flatMap((g) => g.subcolumns.map((sc) => sc.length)),
      );
    case 'nested':
      return Math.max(0, ...table.groups.flatMap((g) => g.replicates.map((r) => r.values.length)));
    case 'contingency':
      return Math.max(table.rowLabels.length, ...table.columns.map((c) => c.counts.length));
    case 'survival':
      return Math.max(0, ...table.arms.map((a) => Math.max(a.times.length, a.status.length)));
    case 'parts_of_whole':
      return table.slices.length;
    case 'multiple_variables':
      return Math.max(0, ...table.columns.map((c) => c.values.length));
  }
}

function rowHasEffectiveData(table: DataTable, r: number): boolean {
  switch (table.kind) {
    case 'xy': {
      const x = getEffectiveNumericAt(table, '__x__', 0, r);
      if (x === null) return false;
      for (const s of table.series) {
        for (let sub = 0; sub < s.subcolumns.length; sub++) {
          if (getEffectiveNumericAt(table, s.id, sub, r) !== null) return true;
        }
      }
      return false;
    }
    case 'column':
      return table.columns.some((c) => getEffectiveNumericAt(table, c.id, 0, r) !== null);
    case 'grouped':
      return table.groups.some((g) =>
        g.subcolumns.some((_, sub) => getEffectiveNumericAt(table, g.id, sub, r) !== null),
      );
    case 'nested':
      return table.groups.some((g) =>
        g.replicates.some((_, sub) => getEffectiveNumericAt(table, g.id, sub, r) !== null),
      );
    case 'multiple_variables':
      return table.columns.some(
        (c) => getEffectiveCellValue(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r }) !== null,
      );
    case 'survival':
      return table.arms.some(
        (a) =>
          getEffectiveCellValue(table, { columnId: a.id, subcolumnIndex: 0, rowIndex: r }) !== null,
      );
    case 'contingency':
      return table.columns.some((c) => getEffectiveNumericAt(table, c.id, 0, r) !== null);
    case 'parts_of_whole': {
      const slice = table.slices[r];
      if (!slice) return false;
      return (
        getEffectiveCellValue(table, { columnId: 'values', subcolumnIndex: 0, rowIndex: r }) !==
        null
      );
    }
  }
}

function applyPruneRows(table: DataTable, step: PruneRowsTransformStep): DataTable {
  const nRows = getRowCountForTable(table);
  const keptIndices: number[] = [];

  for (let r = 0; r < nRows; r++) {
    let keep = true;
    switch (step.mode) {
      case 'every_kth': {
        const k = Math.max(1, Math.floor(step.step ?? 2));
        keep = r % k === 0;
        break;
      }
      case 'range': {
        const start = step.startRow ?? 0;
        const end = step.endRow ?? nRows - 1;
        keep = r >= start && r <= end;
        break;
      }
      case 'drop_missing':
        keep = rowHasEffectiveData(table, r);
        break;
      case 'x_range': {
        if (table.kind === 'xy') {
          const x = getEffectiveNumericAt(table, '__x__', 0, r);
          keep =
            x !== null &&
            (step.minX === undefined || x >= step.minX) &&
            (step.maxX === undefined || x <= step.maxX);
        }
        break;
      }
    }
    if (keep) keptIndices.push(r);
  }

  const oldToNew = new Map<number, number>();
  keptIndices.forEach((oldIdx, newIdx) => oldToNew.set(oldIdx, newIdx));

  const out = cloneTable(table);
  if (out.rowTitles) {
    out.rowTitles = keptIndices.map((r) => out.rowTitles![r] ?? '');
  }
  out.exclusions = remapExclusions(table, keptIndices, oldToNew);

  switch (out.kind) {
    case 'xy':
      out.xValues = keptIndices.map((r) => out.xValues[r] ?? null);
      if (out.xError) out.xError = keptIndices.map((r) => out.xError![r] ?? null);
      if (out.xErrorUpper) out.xErrorUpper = keptIndices.map((r) => out.xErrorUpper![r] ?? null);
      for (const s of out.series) {
        s.subcolumns = s.subcolumns.map((sub) => keptIndices.map((r) => sub[r] ?? null));
      }
      return out;
    case 'column':
      for (const c of out.columns) {
        c.values = keptIndices.map((r) => c.values[r] ?? null);
      }
      return out;
    case 'grouped':
      out.rowLabels = keptIndices.map((r) => out.rowLabels[r] ?? `Row ${r + 1}`);
      for (const g of out.groups) {
        g.subcolumns = g.subcolumns.map((sub) => keptIndices.map((r) => sub[r] ?? null));
      }
      return out;
    case 'nested':
      for (const g of out.groups) {
        g.replicates = g.replicates.map((rep) => ({
          ...rep,
          values: keptIndices.map((r) => rep.values[r] ?? null),
        }));
      }
      return out;
    case 'contingency':
      out.rowLabels = keptIndices.map((r) => out.rowLabels[r] ?? `Row ${r + 1}`);
      for (const c of out.columns) {
        c.counts = keptIndices.map((r) => c.counts[r] ?? null);
      }
      return out;
    case 'survival':
      for (const a of out.arms) {
        a.times = keptIndices.map((r) => a.times[r] ?? null);
        a.status = keptIndices.map((r) => a.status[r] ?? null);
      }
      return out;
    case 'parts_of_whole':
      out.slices = keptIndices.map((r) => out.slices[r]!).filter(Boolean);
      return out;
    case 'multiple_variables':
      for (const c of out.columns) {
        c.values = keptIndices.map((r) => c.values[r] ?? null);
      }
      return out;
  }
}

// ============================================================================
// 8. Formula Column (Safe Recursive-Descent AST — Zero eval / Function)
// ============================================================================

function sanitizeVarName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, '_');
}

function createNullEnv(initial: Record<string, number>): Record<string, number> {
  return Object.assign(Object.create(null) as Record<string, number>, initial);
}

function applyFormulaCol(table: DataTable, step: FormulaColTransformStep): DataTable {
  const parsed = parseExpression(step.expression);
  const out = cloneTable(table);
  const varMap = step.variables ?? {};
  const colId = step.targetColumnId ?? `formula_${step.id}`;

  const evalWithEnv = (env: Record<string, number>): CellValue => {
    const val = evaluateAst(parsed.ast, env);
    return Number.isFinite(val) ? val : null;
  };

  if (out.kind === 'column') {
    const colTable = table as ColumnTable;
    const nRows = getRowCountForTable(table);
    const values: CellValue[] = new Array<CellValue>(nRows).fill(null);

    for (let r = 0; r < nRows; r++) {
      const env = createNullEnv({ row: r, ROW: r, index: r + 1 });
      for (const c of colTable.columns) {
        const v = getEffectiveNumericAt(table, c.id, 0, r);
        const num = v !== null ? v : Number.NaN;
        env[c.id] = num;
        env[sanitizeVarName(c.name)] = num;
      }
      for (const [alias, sourceColId] of Object.entries(varMap)) {
        const v = getEffectiveNumericAt(table, sourceColId, 0, r);
        env[alias] = v !== null ? v : Number.NaN;
      }
      values[r] = evalWithEnv(env);
    }

    const existing = out.columns.find((c) => c.id === colId);
    if (existing) {
      existing.name = step.outputColumnName;
      existing.values = values;
      out.exclusions = out.exclusions.filter((ex) => ex.cellRef.columnId !== colId);
    } else {
      out.columns.push({ id: colId, name: step.outputColumnName, values });
    }
    return out;
  }

  if (out.kind === 'multiple_variables') {
    const mvTable = table as MultipleVariablesTable;
    const nRows = getRowCountForTable(table);
    const values: CellValue[] = new Array<CellValue>(nRows).fill(null);

    for (let r = 0; r < nRows; r++) {
      const env = createNullEnv({ row: r, ROW: r, index: r + 1 });
      for (const c of mvTable.columns) {
        if (c.kind !== 'numeric') continue;
        const v = getEffectiveNumericAt(table, c.id, 0, r);
        const num = v !== null ? v : Number.NaN;
        env[c.id] = num;
        env[sanitizeVarName(c.name)] = num;
      }
      for (const [alias, sourceColId] of Object.entries(varMap)) {
        const v = getEffectiveNumericAt(table, sourceColId, 0, r);
        env[alias] = v !== null ? v : Number.NaN;
      }
      values[r] = evalWithEnv(env);
    }

    const existing = out.columns.find((c) => c.id === colId);
    if (existing) {
      existing.name = step.outputColumnName;
      existing.kind = 'numeric';
      existing.values = values;
      out.exclusions = out.exclusions.filter((ex) => ex.cellRef.columnId !== colId);
    } else {
      out.columns.push({
        id: colId,
        name: step.outputColumnName,
        kind: 'numeric',
        values,
      });
    }
    return out;
  }

  if (out.kind === 'xy') {
    const xyTable = table as XYTable;
    const nRows = getRowCountForTable(table);
    const nSub = Math.max(1, xyTable.subcolumnCount);
    const subcolumns: CellValue[][] = Array.from({ length: nSub }, () =>
      new Array<CellValue>(nRows).fill(null),
    );

    for (let sub = 0; sub < nSub; sub++) {
      for (let r = 0; r < nRows; r++) {
        const xVal = getEffectiveNumericAt(table, '__x__', 0, r);
        const xNum = xVal !== null ? xVal : Number.NaN;
        const env = createNullEnv({
          x: xNum,
          X: xNum,
          row: r,
          ROW: r,
          subcolumn: sub,
        });
        for (const s of xyTable.series) {
          const v = getEffectiveNumericAt(table, s.id, sub, r);
          const num = v !== null ? v : Number.NaN;
          env[s.id] = num;
          env[sanitizeVarName(s.name)] = num;
        }
        if (xyTable.series.length > 0) {
          const y0 = getEffectiveNumericAt(table, xyTable.series[0]!.id, sub, r);
          const y0Num = y0 !== null ? y0 : Number.NaN;
          env.y = y0Num;
          env.Y = y0Num;
        }
        for (const [alias, sourceColId] of Object.entries(varMap)) {
          const v =
            sourceColId === '__x__'
              ? xVal
              : getEffectiveNumericAt(table, sourceColId, sub, r);
          env[alias] = v !== null ? v : Number.NaN;
        }
        subcolumns[sub]![r] = evalWithEnv(env);
      }
    }

    const existing = out.series.find((s) => s.id === colId);
    if (existing) {
      existing.name = step.outputColumnName;
      existing.subcolumns = subcolumns;
      out.exclusions = out.exclusions.filter((ex) => ex.cellRef.columnId !== colId);
    } else {
      out.series.push({ id: colId, name: step.outputColumnName, subcolumns });
    }
    return out;
  }

  if (out.kind === 'grouped') {
    const grpTable = table as GroupedTable;
    const nRows = getRowCountForTable(table);
    const nSub = Math.max(1, grpTable.subcolumnCount);
    const subcolumns: CellValue[][] = Array.from({ length: nSub }, () =>
      new Array<CellValue>(nRows).fill(null),
    );

    for (let sub = 0; sub < nSub; sub++) {
      for (let r = 0; r < nRows; r++) {
        const env = createNullEnv({ row: r, ROW: r, subcolumn: sub });
        for (const g of grpTable.groups) {
          const v = getEffectiveNumericAt(table, g.id, sub, r);
          const num = v !== null ? v : Number.NaN;
          env[g.id] = num;
          env[sanitizeVarName(g.name)] = num;
        }
        for (const [alias, sourceColId] of Object.entries(varMap)) {
          const v = getEffectiveNumericAt(table, sourceColId, sub, r);
          env[alias] = v !== null ? v : Number.NaN;
        }
        subcolumns[sub]![r] = evalWithEnv(env);
      }
    }

    const existing = out.groups.find((g) => g.id === colId);
    if (existing) {
      existing.name = step.outputColumnName;
      existing.subcolumns = subcolumns;
      out.exclusions = out.exclusions.filter((ex) => ex.cellRef.columnId !== colId);
    } else {
      out.groups.push({ id: colId, name: step.outputColumnName, subcolumns });
    }
    return out;
  }

  if (out.kind === 'nested') {
    const nstTable = table as NestedTable;
    const nRows = getRowCountForTable(table);
    const maxReps = Math.max(1, ...nstTable.groups.map((g) => g.replicates.length));
    const replicates = Array.from({ length: maxReps }, (_, repIdx) => {
      const values: CellValue[] = new Array<CellValue>(nRows).fill(null);
      for (let r = 0; r < nRows; r++) {
        const env = createNullEnv({ row: r, ROW: r, replicate: repIdx });
        for (const g of nstTable.groups) {
          const v = getEffectiveNumericAt(table, g.id, repIdx, r);
          const num = v !== null ? v : Number.NaN;
          env[g.id] = num;
          env[sanitizeVarName(g.name)] = num;
        }
        for (const [alias, sourceColId] of Object.entries(varMap)) {
          const v = getEffectiveNumericAt(table, sourceColId, repIdx, r);
          env[alias] = v !== null ? v : Number.NaN;
        }
        values[r] = evalWithEnv(env);
      }
      return {
        id: `${colId}_rep${repIdx + 1}`,
        name: `Rep ${repIdx + 1}`,
        values,
      };
    });

    const existing = out.groups.find((g) => g.id === colId);
    if (existing) {
      const oldRepIds = new Set(existing.replicates.map((rep) => rep.id));
      existing.name = step.outputColumnName;
      existing.replicates = replicates;
      out.exclusions = out.exclusions.filter(
        (ex) => ex.cellRef.columnId !== colId && !oldRepIds.has(ex.cellRef.columnId),
      );
    } else {
      out.groups.push({ id: colId, name: step.outputColumnName, replicates });
    }
    return out;
  }

  return out;
}

// ============================================================================
// Public Entrypoints
// ============================================================================

/**
 * Apply a single TransformStep immutably to a DataTable, respecting exclusions.
 */
export function applyTransformStep(table: DataTable, step: TransformStep): DataTable {
  switch (step.kind) {
    case 'log10':
    case 'ln':
      return applyLogTransform(table, step);
    case 'normalize_0_100':
      return applyNormalize0100(table, step);
    case 'baseline_subtract':
      return applyBaselineSubtract(table, step);
    case 'fold_change':
      return applyFoldChange(table, step);
    case 'ddCt':
      return applyDdCtTransform(table, step);
    case 'prune_rows':
      return applyPruneRows(table, step);
    case 'formula_col':
      return applyFormulaCol(table, step);
  }
}

/**
 * Apply all steps in a TransformNode sequentially, returning a derived DataTable
 * tagged with the TransformNode's `id` and `name`.
 */
export function applyTransformNode(sourceTable: DataTable, node: TransformNode): DataTable {
  let current = cloneTable(sourceTable);
  if (node.enabled) {
    for (const step of node.steps) {
      current = applyTransformStep(current, step);
    }
  }
  current.id = node.id;
  current.name = node.name;
  return current;
}
