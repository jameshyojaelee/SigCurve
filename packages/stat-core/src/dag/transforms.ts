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
  getSummarySubcolumnLayout,
  isCellExcluded,
  isSummarySubcolumnFormat,
  type BaselineSubtractTransformStep,
  type CellAnnotation,
  type CellExclusion,
  type CellValue,
  type CensoredSubstitutionRule,
  type ColumnTable,
  type DataTable,
  type DdCtTransformStep,
  type FoldChangeTransformStep,
  type FormulaColTransformStep,
  type GroupedTable,
  type HandleCensoredTransformStep,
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

function isSummaryRowActive(
  table: XYTable | GroupedTable,
  columnId: string,
  subcolumnsLength: number,
  rowIndex: number,
): boolean {
  const layout = getSummarySubcolumnLayout(table.subcolumnFormat, subcolumnsLength);
  if (subcolumnsLength <= layout.nIndex) return true;
  const nVal = getEffectiveNumericAt(table, columnId, layout.nIndex, rowIndex);
  return nVal === null || nVal > 0;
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
      const isSummary = isSummarySubcolumnFormat(table);
      const maxSub = isSummary ? Math.min(1, s.subcolumns.length) : s.subcolumns.length;
      for (let sub = 0; sub < maxSub; sub++) {
        const col = s.subcolumns[sub]!;
        for (let r = 0; r < col.length; r++) {
          // Honor __x__ exclusions and missing X rows consistently with evaluator
          if (getEffectiveNumericAt(table, '__x__', 0, r) === null) continue;
          if (isSummary && !isSummaryRowActive(table, s.id, s.subcolumns.length, r)) continue;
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
      const isSummary = isSummarySubcolumnFormat(table);
      const maxSub = isSummary ? Math.min(1, g.subcolumns.length) : g.subcolumns.length;
      for (let sub = 0; sub < maxSub; sub++) {
        const col = g.subcolumns[sub]!;
        for (let r = 0; r < col.length; r++) {
          if (isSummary && !isSummaryRowActive(table, g.id, g.subcolumns.length, r)) continue;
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
      if (getEffectiveNumericAt(table, '__x__', 0, rowIndex) === null) return null;
      const s = table.series.find((x) => x.id === columnId);
      if (!s) return null;
      if (isSummarySubcolumnFormat(table)) {
        if (!isSummaryRowActive(table, s.id, s.subcolumns.length, rowIndex)) return null;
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
        if (!isSummaryRowActive(table, g.id, g.subcolumns.length, rowIndex)) return null;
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

function collectFirstEffectiveRowMeanInColumn(
  table: DataTable,
  columnId: string,
): number | null {
  const nRows = getColumnRowCount(table, columnId);
  for (let r = 0; r < nRows; r++) {
    const m = collectRowMeanInColumn(table, columnId, r);
    if (m !== null) return m;
  }
  return null;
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
        if (
          step.kind === 'log10' &&
          (out.xScale === 'log10' || out.metadata?.xLog10Applied === true)
        ) {
          throw new Error(
            `Double-log10 transform refused on XY table "${out.name}": X values are already on a log10 scale.`,
          );
        }
        const origX = out.xValues.map((v, r) =>
          isCellExcluded(out, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ? null : v,
        );
        let zeroVehicleControlsIsolated = 0;
        out.xValues = out.xValues.map((v, r) => {
          if (v === null || isCellExcluded(out, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r })) {
            return v;
          }
          if (v === 0 && offset === 0) {
            zeroVehicleControlsIsolated += 1;
          }
          return fn(v);
        });
        if (step.kind === 'log10') {
          const prevScale = out.xScale ?? 'linear';
          out.xScale = 'log10';
          out.metadata = {
            ...(out.metadata ?? {}),
            xLog10Applied: true,
            originalXScale: prevScale,
            originalXUnits: out.xUnits ?? null,
            zeroVehicleControlsIsolated,
          };
        }
        if (out.xFormat !== 'numbers' && out.xError) {
          out.xError = out.xError.map((v, r) => {
            if (
              v === null ||
              isCellExcluded(out, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ||
              isCellExcluded(out, { columnId: '__x__', subcolumnIndex: 1, rowIndex: r })
            ) {
              return v;
            }
            return propagateErr(v, origX[r]);
          });
        }
        if (out.xFormat !== 'numbers' && out.xErrorUpper) {
          out.xErrorUpper = out.xErrorUpper.map((v, r) => {
            if (
              v === null ||
              isCellExcluded(out, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ||
              isCellExcluded(out, { columnId: '__x__', subcolumnIndex: 2, rowIndex: r })
            ) {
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
          const layout = getSummarySubcolumnLayout(out.subcolumnFormat, s.subcolumns.length);
          const origMeans = s.subcolumns[0]
            ? s.subcolumns[0].map((v, r) =>
                isCellExcluded(out, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ||
                isCellExcluded(out, { columnId: s.id, subcolumnIndex: 0, rowIndex: r })
                  ? null
                  : v,
              )
            : [];
          const origSub1 = s.subcolumns[1] ? s.subcolumns[1].slice() : [];
          const origSub2 = s.subcolumns[2] ? s.subcolumns[2].slice() : [];
          s.subcolumns = s.subcolumns.map((sub, subIdx) =>
            sub.map((v, r) => {
              const xExcl = isCellExcluded(out, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
              if (
                v === null ||
                xExcl ||
                isCellExcluded(out, { columnId: s.id, subcolumnIndex: subIdx, rowIndex: r })
              ) {
                return v;
              }
              if (isSummary) {
                const meanExcl = isCellExcluded(out, { columnId: s.id, subcolumnIndex: 0, rowIndex: r });
                if (subIdx === 0) return fn(v);
                if (layout.isFourColMeanCiN) {
                  if (subIdx === 1 || subIdx === 2) {
                    if (meanExcl) return v;
                    if (mult < 0) {
                      const partner = subIdx === 1 ? origSub2[r] : origSub1[r];
                      return typeof partner === 'number' ? fn(partner) : fn(v);
                    }
                    return fn(v);
                  }
                  return v;
                }
                if (subIdx === 1) {
                  if (meanExcl) return v;
                  return propagateErr(v, origMeans[r]);
                }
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
        const layout = getSummarySubcolumnLayout(out.subcolumnFormat, g.subcolumns.length);
        const origMeans = g.subcolumns[0]
          ? g.subcolumns[0].map((v, r) =>
              isCellExcluded(out, { columnId: g.id, subcolumnIndex: 0, rowIndex: r }) ? null : v,
            )
          : [];
        const origSub1 = g.subcolumns[1] ? g.subcolumns[1].slice() : [];
        const origSub2 = g.subcolumns[2] ? g.subcolumns[2].slice() : [];
        g.subcolumns = g.subcolumns.map((sub, subIdx) =>
          sub.map((v, r) => {
            if (v === null || isCellExcluded(out, { columnId: g.id, subcolumnIndex: subIdx, rowIndex: r })) {
              return v;
            }
            if (isSummary) {
              const meanExcl = isCellExcluded(out, { columnId: g.id, subcolumnIndex: 0, rowIndex: r });
              if (subIdx === 0) return fn(v);
              if (layout.isFourColMeanCiN) {
                if (subIdx === 1 || subIdx === 2) {
                  if (meanExcl) return v;
                  if (mult < 0) {
                    const partner = subIdx === 1 ? origSub2[r] : origSub1[r];
                    return typeof partner === 'number' ? fn(partner) : fn(v);
                  }
                  return fn(v);
                }
                return v;
              }
              if (subIdx === 1) {
                if (meanExcl) return v;
                return propagateErr(v, origMeans[r]);
              }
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
        const layout = getSummarySubcolumnLayout(out.subcolumnFormat, s.subcolumns.length);
        const origMeans = s.subcolumns[0]
          ? s.subcolumns[0].map((v, r) =>
              isCellExcluded(out, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ||
              isCellExcluded(out, { columnId: s.id, subcolumnIndex: 0, rowIndex: r })
                ? null
                : v,
            )
          : [];
        const origLo = s.subcolumns[1] ? s.subcolumns[1].slice() : [];
        const origHi = s.subcolumns[2] ? s.subcolumns[2].slice() : [];
        s.subcolumns = s.subcolumns.map((sub, subIdx) =>
          sub.map((v, r) => {
            const xExcl = isCellExcluded(out, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
            if (
              v === null ||
              xExcl ||
              isCellExcluded(out, { columnId: s.id, subcolumnIndex: subIdx, rowIndex: r })
            ) {
              return v;
            }
            if (isSummary) {
              const meanExcl = isCellExcluded(out, { columnId: s.id, subcolumnIndex: 0, rowIndex: r });
              if (subIdx === 0) return transformCell(s.id, 0, r, v);
              if (layout.isFourColMeanCiN) {
                if (subIdx === 1 || subIdx === 2) {
                  if (meanExcl) return v;
                  const loRaw = origLo[r];
                  const hiRaw = origHi[r];
                  const tLo = typeof loRaw === 'number' ? transformCell(s.id, 1, r, loRaw) : null;
                  const tHi = typeof hiRaw === 'number' ? transformCell(s.id, 2, r, hiRaw) : null;
                  if (tLo !== null && tHi !== null) {
                    return subIdx === 1 ? Math.min(tLo, tHi) : Math.max(tLo, tHi);
                  }
                  return transformCell(s.id, subIdx, r, v);
                }
                return v;
              }
              if (subIdx === 1) {
                if (meanExcl) return v;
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
        const layout = getSummarySubcolumnLayout(out.subcolumnFormat, g.subcolumns.length);
        const origMeans = g.subcolumns[0]
          ? g.subcolumns[0].map((v, r) =>
              isCellExcluded(out, { columnId: g.id, subcolumnIndex: 0, rowIndex: r }) ? null : v,
            )
          : [];
        const origLo = g.subcolumns[1] ? g.subcolumns[1].slice() : [];
        const origHi = g.subcolumns[2] ? g.subcolumns[2].slice() : [];
        g.subcolumns = g.subcolumns.map((sub, subIdx) =>
          sub.map((v, r) => {
            if (v === null || isCellExcluded(out, { columnId: g.id, subcolumnIndex: subIdx, rowIndex: r })) {
              return v;
            }
            if (isSummary) {
              const meanExcl = isCellExcluded(out, { columnId: g.id, subcolumnIndex: 0, rowIndex: r });
              if (subIdx === 0) return transformCell(g.id, 0, r, v);
              if (layout.isFourColMeanCiN) {
                if (subIdx === 1 || subIdx === 2) {
                  if (meanExcl) return v;
                  const loRaw = origLo[r];
                  const hiRaw = origHi[r];
                  const tLo = typeof loRaw === 'number' ? transformCell(g.id, 1, r, loRaw) : null;
                  const tHi = typeof hiRaw === 'number' ? transformCell(g.id, 2, r, hiRaw) : null;
                  if (tLo !== null && tHi !== null) {
                    return subIdx === 1 ? Math.min(tLo, tHi) : Math.max(tLo, tHi);
                  }
                  return transformCell(g.id, subIdx, r, v);
                }
                return v;
              }
              if (subIdx === 1) {
                if (meanExcl) return v;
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
      case 'first_row':
        return collectFirstEffectiveRowMeanInColumn(table, colId);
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
        base = collectFirstEffectiveRowMeanInColumn(table, colId);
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
      perColControl.set(colId, collectFirstEffectiveRowMeanInColumn(table, colId));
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
    const explicitRef = step.referenceGeneRowLabel?.trim();
    const refRowIdx = explicitRef
      ? table.rowLabels.findIndex((lbl) => lbl.trim().toLowerCase() === explicitRef.toLowerCase())
      : 0;
    if (refRowIdx < 0) {
      throw new Error(
        `ddCt reference gene row "${step.referenceGeneRowLabel}" was not found in table "${table.name}".`,
      );
    }

    const calGroupIdx = step.calibratorColumnId
      ? table.groups.findIndex((g) => g.id === step.calibratorColumnId)
      : step.calibratorGroupName
        ? table.groups.findIndex(
            (g) => g.name.trim().toLowerCase() === step.calibratorGroupName!.trim().toLowerCase(),
          )
        : 0;
    const calGroup = calGroupIdx >= 0 ? table.groups[calGroupIdx] : undefined;

    const nGroups = table.groups.length;
    const nRows = table.rowLabels.length;

    if (isSummarySubcolumnFormat(table)) {
      // Summary GroupedTable: compute ΔCt / ΔΔCt strictly on Mean (sub 0),
      // propagate error subcolumn(s) cleanly, and leave N untouched.
      const deltaCtMeans: (number | null)[][] = [];
      for (let gIdx = 0; gIdx < nGroups; gIdx++) {
        const grp = table.groups[gIdx]!;
        const refVal = getEffectiveNumericAt(table, grp.id, 0, refRowIdx);
        const rowDeltas: (number | null)[] = [];
        for (let r = 0; r < nRows; r++) {
          const val = getEffectiveNumericAt(table, grp.id, 0, r);
          rowDeltas.push(val !== null && refVal !== null ? val - refVal : null);
        }
        deltaCtMeans.push(rowDeltas);
      }

      const calDeltaMeans: (number | null)[] = new Array<number | null>(nRows).fill(null);
      if (calGroup && calGroupIdx >= 0) {
        for (let r = 0; r < nRows; r++) {
          calDeltaMeans[r] = deltaCtMeans[calGroupIdx]?.[r] ?? null;
        }
      }

      const lnBase = Math.log(ampBase);
      const log2Base = Math.log2(ampBase);

      for (let gIdx = 0; gIdx < nGroups; gIdx++) {
        const grp = out.groups[gIdx]!;
        const layout = getSummarySubcolumnLayout(out.subcolumnFormat, grp.subcolumns.length);
        const origErr1 = grp.subcolumns[1] ? grp.subcolumns[1].slice() : [];
        const origErr2 = grp.subcolumns[2] ? grp.subcolumns[2].slice() : [];

        const readHalfwidth = (r: number): number | null => {
          if (layout.isFourColMeanCiN) {
            const lo = getEffectiveNumericAt(table, grp.id, 1, r);
            const hi = getEffectiveNumericAt(table, grp.id, 2, r);
            return lo !== null && hi !== null ? Math.abs(hi - lo) / 2 : null;
          }
          const e = getEffectiveNumericAt(table, grp.id, 1, r);
          return e !== null ? Math.abs(e) : null;
        };

        const refErr = readHalfwidth(refRowIdx);
        const meanLen = grp.subcolumns[0]?.length ?? 0;

        for (let r = 0; r < meanLen; r++) {
          if (isCellExcluded(out, { columnId: grp.id, subcolumnIndex: 0, rowIndex: r })) {
            continue;
          }
          const dCt = deltaCtMeans[gIdx]?.[r] ?? null;
          const calD = calDeltaMeans[r] ?? null;
          const outMean = dCt !== null ? formatDdCtValue(dCt, calD, ampBase, mode) : null;
          grp.subcolumns[0]![r] = outMean;

          const errGene = readHalfwidth(r);
          const errDeltaCt =
            r === refRowIdx
              ? 0
              : errGene !== null
                ? refErr !== null
                  ? Math.hypot(errGene, refErr)
                  : errGene
                : null;

          if (layout.isFourColMeanCiN) {
            const loExcl = isCellExcluded(out, { columnId: grp.id, subcolumnIndex: 1, rowIndex: r });
            const hiExcl = isCellExcluded(out, { columnId: grp.id, subcolumnIndex: 2, rowIndex: r });
            let outLo: CellValue = null;
            let outHi: CellValue = null;
            if (outMean !== null && errDeltaCt !== null && dCt !== null) {
              if (mode === 'fold_change' && calD !== null) {
                const ddCt = dCt - calD;
                outLo = safeFinite(Math.pow(ampBase, -(ddCt + errDeltaCt)));
                outHi = safeFinite(Math.pow(ampBase, -(ddCt - errDeltaCt)));
              } else if (mode === 'log2_fold_change') {
                const hw = errDeltaCt * log2Base;
                outLo = safeFinite(outMean - hw);
                outHi = safeFinite(outMean + hw);
              } else {
                outLo = safeFinite(outMean - errDeltaCt);
                outHi = safeFinite(outMean + errDeltaCt);
              }
            }
            if (!loExcl && grp.subcolumns[1] && r < origErr1.length) {
              grp.subcolumns[1]![r] = outLo;
            }
            if (!hiExcl && grp.subcolumns[2] && r < origErr2.length) {
              grp.subcolumns[2]![r] = outHi;
            }
          } else if (grp.subcolumns[1] && r < origErr1.length) {
            if (!isCellExcluded(out, { columnId: grp.id, subcolumnIndex: 1, rowIndex: r })) {
              let outErr: CellValue = null;
              if (outMean !== null && errDeltaCt !== null) {
                if (mode === 'fold_change') {
                  outErr = safeFinite(Math.abs(outMean) * lnBase * errDeltaCt);
                } else if (mode === 'log2_fold_change') {
                  outErr = safeFinite(errDeltaCt * log2Base);
                } else {
                  outErr = safeFinite(errDeltaCt);
                }
              }
              grp.subcolumns[1]![r] = outErr;
            }
          }
          // N subcolumn (layout.nIndex) remains completely untouched.
        }
      }
      return out;
    }

    // Replicate GroupedTable: compute deltaCt[groupIdx][subIdx][rowIdx]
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
    const explicitRefId = step.referenceGeneColumnId?.trim();
    const refCol = explicitRefId
      ? table.columns.find((c) => c.id === explicitRefId)
      : undefined;
    if (explicitRefId && !refCol) {
      throw new Error(
        `ddCt reference gene column "${step.referenceGeneColumnId}" was not found in table "${table.name}".`,
      );
    }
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
    const explicitRefId = step.referenceGeneColumnId?.trim();
    const refCol = explicitRefId
      ? numericCols.find((c) => c.id === explicitRefId)
      : undefined;
    if (explicitRefId && !refCol) {
      throw new Error(
        `ddCt reference gene column "${step.referenceGeneColumnId}" was not found in table "${table.name}".`,
      );
    }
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
        // Slice-ID-keyed exclusions address { columnId: slice.id, subcolumnIndex: 0, rowIndex: 0 | origIdx }
        const origIdx = table.slices.findIndex((s) => s.id === ex.cellRef.columnId);
        if (ex.cellRef.rowIndex === 0 || ex.cellRef.rowIndex === origIdx) {
          out.push({
            ...ex,
            cellRef: {
              ...ex.cellRef,
              rowIndex: 0,
            },
          });
        }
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
      const isSummary = isSummarySubcolumnFormat(table);
      for (const s of table.series) {
        if (isSummary) {
          if (
            getEffectiveNumericAt(table, s.id, 0, r) !== null &&
            isSummaryRowActive(table, s.id, s.subcolumns.length, r)
          ) {
            return true;
          }
        } else {
          for (let sub = 0; sub < s.subcolumns.length; sub++) {
            if (getEffectiveNumericAt(table, s.id, sub, r) !== null) return true;
          }
        }
      }
      return false;
    }
    case 'column':
      return table.columns.some((c) => getEffectiveNumericAt(table, c.id, 0, r) !== null);
    case 'grouped': {
      const isSummary = isSummarySubcolumnFormat(table);
      if (isSummary) {
        return table.groups.some(
          (g) =>
            getEffectiveNumericAt(table, g.id, 0, r) !== null &&
            isSummaryRowActive(table, g.id, g.subcolumns.length, r),
        );
      }
      return table.groups.some((g) =>
        g.subcolumns.some((_, sub) => getEffectiveNumericAt(table, g.id, sub, r) !== null),
      );
    }
    case 'nested':
      return table.groups.some((g) =>
        g.replicates.some((_, sub) => getEffectiveNumericAt(table, g.id, sub, r) !== null),
      );
    case 'multiple_variables':
      return table.columns.some(
        (c) => getEffectiveCellValue(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r }) !== null,
      );
    case 'survival':
      return table.arms.some((a) => {
        const t = getEffectiveNumericAt(table, a.id, 0, r);
        const st = getEffectiveCellValue(table, { columnId: a.id, subcolumnIndex: 1, rowIndex: r });
        return t !== null && (st === 0 || st === 1);
      });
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
  if (table.cellAnnotations && table.cellAnnotations.length > 0) {
    const remapped = remapCellAnnotations(table, keptIndices, oldToNew);
    if (remapped.length > 0) {
      out.cellAnnotations = remapped;
    } else {
      delete out.cellAnnotations;
    }
  }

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
      if (out.cellAnnotations) {
        const nextAnns = out.cellAnnotations.filter((ann) => ann.cellRef.columnId !== colId);
        if (nextAnns.length > 0) out.cellAnnotations = nextAnns;
        else delete out.cellAnnotations;
      }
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
      if (out.cellAnnotations) {
        const nextAnns = out.cellAnnotations.filter((ann) => ann.cellRef.columnId !== colId);
        if (nextAnns.length > 0) out.cellAnnotations = nextAnns;
        else delete out.cellAnnotations;
      }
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

    if (isSummarySubcolumnFormat(xyTable)) {
      const layout = getSummarySubcolumnLayout(xyTable.subcolumnFormat, nSub);
      for (let r = 0; r < nRows; r++) {
        const xVal = getEffectiveNumericAt(table, '__x__', 0, r);
        const xNum = xVal !== null ? xVal : Number.NaN;
        const env = createNullEnv({ x: xNum, X: xNum, row: r, ROW: r, subcolumn: 0 });
        const aliasesBySource = new Map<string, { aliases: string[]; mean: number | null; err: number | null; n: number | null }>();

        const addAlias = (sourceKey: string, alias: string, mean: number | null, err: number | null, n: number | null) => {
          let entry = aliasesBySource.get(sourceKey);
          if (!entry) {
            entry = { aliases: [], mean, err, n };
            aliasesBySource.set(sourceKey, entry);
          }
          if (!entry.aliases.includes(alias)) entry.aliases.push(alias);
        };

        const xErrVal =
          xyTable.xFormat !== 'numbers'
            ? getEffectiveNumericAt(table, '__x__', 1, r)
            : null;
        addAlias('__x__', 'x', xVal, xErrVal !== null ? Math.abs(xErrVal) : null, null);
        addAlias('__x__', 'X', xVal, xErrVal !== null ? Math.abs(xErrVal) : null, null);

        for (const s of xyTable.series) {
          const sLayout = getSummarySubcolumnLayout(xyTable.subcolumnFormat, s.subcolumns.length);
          const m = getEffectiveNumericAt(table, s.id, 0, r);
          const num = m !== null ? m : Number.NaN;
          env[s.id] = num;
          env[sanitizeVarName(s.name)] = num;
          let err: number | null = null;
          if (sLayout.isFourColMeanCiN) {
            const lo = getEffectiveNumericAt(table, s.id, 1, r);
            const hi = getEffectiveNumericAt(table, s.id, 2, r);
            err = lo !== null && hi !== null ? Math.abs(hi - lo) / 2 : null;
          } else {
            const e = getEffectiveNumericAt(table, s.id, 1, r);
            err = e !== null ? Math.abs(e) : null;
          }
          const nVal = s.subcolumns.length > sLayout.nIndex
            ? getEffectiveNumericAt(table, s.id, sLayout.nIndex, r)
            : null;
          addAlias(s.id, s.id, m, err, nVal);
          addAlias(s.id, sanitizeVarName(s.name), m, err, nVal);
        }
        if (xyTable.series.length > 0) {
          const s0 = xyTable.series[0]!;
          const y0 = getEffectiveNumericAt(table, s0.id, 0, r);
          const y0Num = y0 !== null ? y0 : Number.NaN;
          env.y = y0Num;
          env.Y = y0Num;
          const s0Entry = aliasesBySource.get(s0.id);
          if (s0Entry) {
            if (!s0Entry.aliases.includes('y')) s0Entry.aliases.push('y');
            if (!s0Entry.aliases.includes('Y')) s0Entry.aliases.push('Y');
          }
        }
        for (const [alias, sourceColId] of Object.entries(varMap)) {
          const v =
            sourceColId === '__x__'
              ? xVal
              : getEffectiveNumericAt(table, sourceColId, 0, r);
          env[alias] = v !== null ? v : Number.NaN;
          const entry = aliasesBySource.get(sourceColId);
          if (entry && !entry.aliases.includes(alias)) entry.aliases.push(alias);
        }

        const f0 = evalWithEnv(env);
        subcolumns[0]![r] = f0;
        if (f0 === null) continue;

        let varSum = 0;
        let missingContribErr = false;
        const contribNs: number[] = [];
        for (const [sourceKey, info] of aliasesBySource.entries()) {
          if (info.mean === null) continue;
          const h = Math.max(1e-6 * Math.abs(info.mean), 1e-7);
          const envPlus = createNullEnv(env);
          const envMinus = createNullEnv(env);
          for (const a of info.aliases) {
            envPlus[a] = info.mean + h;
            envMinus[a] = info.mean - h;
          }
          const fPlus = evalWithEnv(envPlus);
          const fMinus = evalWithEnv(envMinus);
          if (fPlus === null || fMinus === null) {
            if (sourceKey !== '__x__') missingContribErr = true;
            continue;
          }
          const deriv = (fPlus - fMinus) / (2 * h);
          if (Math.abs(deriv) > 1e-14) {
            if (sourceKey !== '__x__') {
              if (info.n !== null && info.n > 0) contribNs.push(info.n);
              if (info.err === null) {
                missingContribErr = true;
              } else {
                varSum += (deriv * info.err) * (deriv * info.err);
              }
            } else if (info.err !== null) {
              varSum += (deriv * info.err) * (deriv * info.err);
            }
          }
        }

        const propErr = !missingContribErr ? safeFinite(Math.sqrt(Math.max(0, varSum))) : null;
        if (layout.isFourColMeanCiN) {
          if (subcolumns[1]) subcolumns[1]![r] = propErr !== null ? safeFinite(f0 - propErr) : null;
          if (subcolumns[2]) subcolumns[2]![r] = propErr !== null ? safeFinite(f0 + propErr) : null;
        } else if (subcolumns[1]) {
          subcolumns[1]![r] = propErr;
        }
        if (subcolumns[layout.nIndex]) {
          if (contribNs.length > 0) {
            subcolumns[layout.nIndex]![r] = Math.min(...contribNs);
          } else if (xyTable.series.length > 0) {
            const s0 = xyTable.series[0]!;
            const s0Layout = getSummarySubcolumnLayout(xyTable.subcolumnFormat, s0.subcolumns.length);
            const fallbackN = s0.subcolumns.length > s0Layout.nIndex
              ? getEffectiveNumericAt(table, s0.id, s0Layout.nIndex, r)
              : null;
            subcolumns[layout.nIndex]![r] = fallbackN;
          }
        }
      }
    } else {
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
    }

    const existing = out.series.find((s) => s.id === colId);
    if (existing) {
      existing.name = step.outputColumnName;
      existing.subcolumns = subcolumns;
      out.exclusions = out.exclusions.filter((ex) => ex.cellRef.columnId !== colId);
      if (out.cellAnnotations) {
        const nextAnns = out.cellAnnotations.filter((ann) => ann.cellRef.columnId !== colId);
        if (nextAnns.length > 0) out.cellAnnotations = nextAnns;
        else delete out.cellAnnotations;
      }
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

    if (isSummarySubcolumnFormat(grpTable)) {
      const layout = getSummarySubcolumnLayout(grpTable.subcolumnFormat, nSub);
      for (let r = 0; r < nRows; r++) {
        const env = createNullEnv({ row: r, ROW: r, subcolumn: 0 });
        const aliasesBySource = new Map<string, { aliases: string[]; mean: number | null; err: number | null; n: number | null }>();

        const addAlias = (sourceKey: string, alias: string, mean: number | null, err: number | null, n: number | null) => {
          let entry = aliasesBySource.get(sourceKey);
          if (!entry) {
            entry = { aliases: [], mean, err, n };
            aliasesBySource.set(sourceKey, entry);
          }
          if (!entry.aliases.includes(alias)) entry.aliases.push(alias);
        };

        for (const g of grpTable.groups) {
          const gLayout = getSummarySubcolumnLayout(grpTable.subcolumnFormat, g.subcolumns.length);
          const m = getEffectiveNumericAt(table, g.id, 0, r);
          const num = m !== null ? m : Number.NaN;
          env[g.id] = num;
          env[sanitizeVarName(g.name)] = num;
          let err: number | null = null;
          if (gLayout.isFourColMeanCiN) {
            const lo = getEffectiveNumericAt(table, g.id, 1, r);
            const hi = getEffectiveNumericAt(table, g.id, 2, r);
            err = lo !== null && hi !== null ? Math.abs(hi - lo) / 2 : null;
          } else {
            const e = getEffectiveNumericAt(table, g.id, 1, r);
            err = e !== null ? Math.abs(e) : null;
          }
          const nVal = g.subcolumns.length > gLayout.nIndex
            ? getEffectiveNumericAt(table, g.id, gLayout.nIndex, r)
            : null;
          addAlias(g.id, g.id, m, err, nVal);
          addAlias(g.id, sanitizeVarName(g.name), m, err, nVal);
        }
        for (const [alias, sourceColId] of Object.entries(varMap)) {
          const v = getEffectiveNumericAt(table, sourceColId, 0, r);
          env[alias] = v !== null ? v : Number.NaN;
          const entry = aliasesBySource.get(sourceColId);
          if (entry && !entry.aliases.includes(alias)) entry.aliases.push(alias);
        }

        const f0 = evalWithEnv(env);
        subcolumns[0]![r] = f0;
        if (f0 === null) continue;

        let varSum = 0;
        let missingContribErr = false;
        const contribNs: number[] = [];
        for (const [, info] of aliasesBySource.entries()) {
          if (info.mean === null) continue;
          const h = Math.max(1e-6 * Math.abs(info.mean), 1e-7);
          const envPlus = createNullEnv(env);
          const envMinus = createNullEnv(env);
          for (const a of info.aliases) {
            envPlus[a] = info.mean + h;
            envMinus[a] = info.mean - h;
          }
          const fPlus = evalWithEnv(envPlus);
          const fMinus = evalWithEnv(envMinus);
          if (fPlus === null || fMinus === null) {
            missingContribErr = true;
            continue;
          }
          const deriv = (fPlus - fMinus) / (2 * h);
          if (Math.abs(deriv) > 1e-14) {
            if (info.n !== null && info.n > 0) contribNs.push(info.n);
            if (info.err === null) {
              missingContribErr = true;
            } else {
              varSum += (deriv * info.err) * (deriv * info.err);
            }
          }
        }

        const propErr = !missingContribErr ? safeFinite(Math.sqrt(Math.max(0, varSum))) : null;
        if (layout.isFourColMeanCiN) {
          if (subcolumns[1]) subcolumns[1]![r] = propErr !== null ? safeFinite(f0 - propErr) : null;
          if (subcolumns[2]) subcolumns[2]![r] = propErr !== null ? safeFinite(f0 + propErr) : null;
        } else if (subcolumns[1]) {
          subcolumns[1]![r] = propErr;
        }
        if (subcolumns[layout.nIndex]) {
          if (contribNs.length > 0) {
            subcolumns[layout.nIndex]![r] = Math.min(...contribNs);
          } else if (grpTable.groups.length > 0) {
            const g0 = grpTable.groups[0]!;
            const g0Layout = getSummarySubcolumnLayout(grpTable.subcolumnFormat, g0.subcolumns.length);
            const fallbackN = g0.subcolumns.length > g0Layout.nIndex
              ? getEffectiveNumericAt(table, g0.id, g0Layout.nIndex, r)
              : null;
            subcolumns[layout.nIndex]![r] = fallbackN;
          }
        }
      }
    } else {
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
    }

    const existing = out.groups.find((g) => g.id === colId);
    if (existing) {
      existing.name = step.outputColumnName;
      existing.subcolumns = subcolumns;
      out.exclusions = out.exclusions.filter((ex) => ex.cellRef.columnId !== colId);
      if (out.cellAnnotations) {
        const nextAnns = out.cellAnnotations.filter((ann) => ann.cellRef.columnId !== colId);
        if (nextAnns.length > 0) out.cellAnnotations = nextAnns;
        else delete out.cellAnnotations;
      }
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
      if (out.cellAnnotations) {
        const nextAnns = out.cellAnnotations.filter(
          (ann) => ann.cellRef.columnId !== colId && !oldRepIds.has(ann.cellRef.columnId),
        );
        if (nextAnns.length > 0) out.cellAnnotations = nextAnns;
        else delete out.cellAnnotations;
      }
    } else {
      out.groups.push({ id: colId, name: step.outputColumnName, replicates });
    }
    return out;
  }

  return out;
}

// ============================================================================
// 9. Handle Censored / BLQ Values (Opt-In Auditable Substitution)
// ============================================================================

function remapCellAnnotations(
  table: DataTable,
  keptIndices: readonly number[],
  oldToNewRow: ReadonlyMap<number, number>,
): CellAnnotation[] {
  const annotations = table.cellAnnotations;
  if (!annotations || annotations.length === 0) return [];
  const out: CellAnnotation[] = [];
  if (table.kind === 'parts_of_whole') {
    const keptSliceIds = new Set<string>();
    for (const r of keptIndices) {
      const sl = table.slices[r];
      if (sl) keptSliceIds.add(sl.id);
    }
    for (const ann of annotations) {
      if (ann.cellRef.columnId === 'values' || ann.cellRef.columnId === 'slices') {
        const nextRow = oldToNewRow.get(ann.cellRef.rowIndex);
        if (nextRow !== undefined) {
          out.push({
            ...ann,
            cellRef: { ...ann.cellRef, rowIndex: nextRow },
          });
        }
      } else if (keptSliceIds.has(ann.cellRef.columnId)) {
        const origIdx = table.slices.findIndex((s) => s.id === ann.cellRef.columnId);
        if (ann.cellRef.rowIndex === 0 || ann.cellRef.rowIndex === origIdx) {
          out.push({
            ...ann,
            cellRef: { ...ann.cellRef, rowIndex: 0 },
          });
        }
      }
    }
    return out;
  }

  for (const ann of annotations) {
    const nextRow = oldToNewRow.get(ann.cellRef.rowIndex);
    if (nextRow !== undefined) {
      out.push({
        ...ann,
        cellRef: { ...ann.cellRef, rowIndex: nextRow },
      });
    }
  }
  return out;
}

function resolveCensoredSubstitutionValue(
  rule: CensoredSubstitutionRule,
  inlineLimit: number | undefined,
  fallbackLimit: number | undefined,
): number | null {
  switch (rule) {
    case 'exclude':
      return null;
    case 'zero':
      return 0;
    case 'constant':
      return fallbackLimit !== undefined && Number.isFinite(fallbackLimit) ? fallbackLimit : null;
    case 'half_limit': {
      const limit =
        inlineLimit !== undefined && Number.isFinite(inlineLimit)
          ? inlineLimit
          : fallbackLimit !== undefined && Number.isFinite(fallbackLimit)
            ? fallbackLimit
            : null;
      return limit !== null ? safeFinite(limit / 2) : null;
    }
    case 'limit_div_sqrt2': {
      const limit =
        inlineLimit !== undefined && Number.isFinite(inlineLimit)
          ? inlineLimit
          : fallbackLimit !== undefined && Number.isFinite(fallbackLimit)
            ? fallbackLimit
            : null;
      return limit !== null ? safeFinite(limit / Math.SQRT2) : null;
    }
    case 'limit': {
      const limit =
        inlineLimit !== undefined && Number.isFinite(inlineLimit)
          ? inlineLimit
          : fallbackLimit !== undefined && Number.isFinite(fallbackLimit)
            ? fallbackLimit
            : null;
      return limit !== null ? safeFinite(limit) : null;
    }
  }
}

function assignNumericAtCellRef(
  table: DataTable,
  ann: CellAnnotation,
  val: number,
  includeX: boolean,
  columnIdsFilter: readonly string[] | undefined,
): boolean {
  const { columnId, subcolumnIndex, rowIndex } = ann.cellRef;
  if (!Number.isInteger(rowIndex) || rowIndex < 0 || !Number.isInteger(subcolumnIndex) || subcolumnIndex < 0) {
    return false;
  }

  const writePadded = (arr: CellValue[], idx: number, value: number) => {
    while (arr.length <= idx) arr.push(null);
    arr[idx] = value;
  };

  switch (table.kind) {
    case 'xy': {
      if (columnId === '__x__') {
        if (!includeX) return false;
        if (subcolumnIndex === 0) {
          writePadded(table.xValues, rowIndex, val);
          return true;
        }
        if (subcolumnIndex === 1 && table.xError) {
          writePadded(table.xError, rowIndex, val);
          return true;
        }
        if (subcolumnIndex === 2 && table.xErrorUpper) {
          writePadded(table.xErrorUpper, rowIndex, val);
          return true;
        }
        return false;
      }
      if (!matchesFilter(columnId, columnIdsFilter)) return false;
      const series = table.series.find((s) => s.id === columnId);
      if (!series || subcolumnIndex >= series.subcolumns.length) return false;
      writePadded(series.subcolumns[subcolumnIndex]!, rowIndex, val);
      return true;
    }
    case 'column': {
      if (subcolumnIndex !== 0 || !matchesFilter(columnId, columnIdsFilter)) return false;
      const col = table.columns.find((c) => c.id === columnId);
      if (!col) return false;
      writePadded(col.values, rowIndex, val);
      return true;
    }
    case 'grouped': {
      if (!matchesFilter(columnId, columnIdsFilter)) return false;
      const grp = table.groups.find((g) => g.id === columnId);
      if (!grp || subcolumnIndex >= grp.subcolumns.length) return false;
      writePadded(grp.subcolumns[subcolumnIndex]!, rowIndex, val);
      return true;
    }
    case 'nested': {
      const grpById = table.groups.find((g) => g.id === columnId);
      if (grpById) {
        if (!matchesFilter(grpById.id, columnIdsFilter)) return false;
        const rep = grpById.replicates[subcolumnIndex];
        if (!rep) return false;
        if (isNestedCellExcluded(table, grpById.id, rep.id, subcolumnIndex, rowIndex)) return false;
        writePadded(rep.values, rowIndex, val);
        return true;
      }
      if (subcolumnIndex === 0) {
        for (const g of table.groups) {
          const repIdx = g.replicates.findIndex((r) => r.id === columnId);
          if (repIdx !== -1) {
            if (!matchesFilter(g.id, columnIdsFilter)) return false;
            const rep = g.replicates[repIdx]!;
            if (isNestedCellExcluded(table, g.id, rep.id, repIdx, rowIndex)) return false;
            writePadded(rep.values, rowIndex, val);
            return true;
          }
        }
      }
      return false;
    }
    case 'contingency': {
      if (subcolumnIndex !== 0 || !matchesFilter(columnId, columnIdsFilter)) return false;
      const col = table.columns.find((c) => c.id === columnId);
      if (!col) return false;
      writePadded(col.counts, rowIndex, val);
      return true;
    }
    case 'survival': {
      // Never substitute continuous limits into the 0/1 event status subcolumn
      if (subcolumnIndex !== 0 || !matchesFilter(columnId, columnIdsFilter)) return false;
      const arm = table.arms.find((a) => a.id === columnId);
      if (!arm) return false;
      writePadded(arm.times, rowIndex, val);
      return true;
    }
    case 'parts_of_whole': {
      if (subcolumnIndex !== 0) return false;
      let sliceIdx = -1;
      if (columnId === 'values' || columnId === 'slices') {
        sliceIdx = rowIndex;
      } else {
        const idx = table.slices.findIndex((s) => s.id === columnId);
        if (idx !== -1 && (rowIndex === 0 || rowIndex === idx)) sliceIdx = idx;
      }
      if (sliceIdx < 0 || sliceIdx >= table.slices.length) return false;
      if (columnIdsFilter && columnIdsFilter.length > 0 && !columnIdsFilter.includes(table.slices[sliceIdx]!.id)) {
        return false;
      }
      table.slices[sliceIdx]!.value = val;
      return true;
    }
    case 'multiple_variables': {
      if (subcolumnIndex !== 0 || !matchesFilter(columnId, columnIdsFilter)) return false;
      const col = table.columns.find((c) => c.id === columnId);
      if (!col || col.kind !== 'numeric') return false;
      while (col.values.length <= rowIndex) col.values.push(null);
      col.values[rowIndex] = val;
      return true;
    }
  }
}

function applyHandleCensored(
  table: DataTable,
  step: HandleCensoredTransformStep,
): DataTable {
  const out = cloneTable(table);
  const annotations = out.cellAnnotations;
  if (!annotations || annotations.length === 0) return out;

  const leftRule = step.leftRule;
  const rightRule = step.rightRule ?? 'exclude';
  const includeX = Boolean(step.includeX);

  const remaining: CellAnnotation[] = [];
  let leftSubstituted = 0;
  let rightSubstituted = 0;

  for (const ann of annotations) {
    if (isCellExcluded(out, ann.cellRef)) {
      remaining.push(ann);
      continue;
    }

    let replacement: number | null = null;
    if (ann.kind === 'left_censored') {
      replacement = resolveCensoredSubstitutionValue(leftRule, ann.limit, step.leftFallbackLimit);
    } else if (ann.kind === 'right_censored') {
      replacement = resolveCensoredSubstitutionValue(rightRule, ann.limit, step.rightFallbackLimit);
    }

    if (replacement === null) {
      remaining.push(ann);
      continue;
    }

    const assigned = assignNumericAtCellRef(out, ann, replacement, includeX, step.columnIds);
    if (assigned) {
      if (ann.kind === 'left_censored') leftSubstituted++;
      else if (ann.kind === 'right_censored') rightSubstituted++;
    } else {
      remaining.push(ann);
    }
  }

  if (remaining.length > 0) {
    out.cellAnnotations = remaining;
  } else {
    delete out.cellAnnotations;
  }

  const totalSubstituted = leftSubstituted + rightSubstituted;
  if (totalSubstituted > 0) {
    const prevTotal =
      typeof out.metadata?.censoredSubstitutedCount === 'number'
        ? out.metadata.censoredSubstitutedCount
        : 0;
    const prevLeft =
      typeof out.metadata?.censoredLeftSubstitutedCount === 'number'
        ? out.metadata.censoredLeftSubstitutedCount
        : 0;
    const prevRight =
      typeof out.metadata?.censoredRightSubstitutedCount === 'number'
        ? out.metadata.censoredRightSubstitutedCount
        : 0;
    const prevLeftRule =
      typeof out.metadata?.censoredLeftRule === 'string' ? out.metadata.censoredLeftRule : undefined;
    const prevRightRule =
      typeof out.metadata?.censoredRightRule === 'string' ? out.metadata.censoredRightRule : undefined;
    out.metadata = {
      ...(out.metadata ?? {}),
      censoredSubstitutedCount: prevTotal + totalSubstituted,
      censoredLeftSubstitutedCount: prevLeft + leftSubstituted,
      censoredRightSubstitutedCount: prevRight + rightSubstituted,
      censoredLeftRule: leftSubstituted > 0 ? leftRule : (prevLeftRule ?? leftRule),
      censoredRightRule: rightSubstituted > 0 ? rightRule : (prevRightRule ?? rightRule),
      ...(step.leftFallbackLimit !== undefined ? { censoredLeftFallbackLimit: step.leftFallbackLimit } : {}),
      ...(step.rightFallbackLimit !== undefined ? { censoredRightFallbackLimit: step.rightFallbackLimit } : {}),
    };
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
    case 'handle_censored':
      return applyHandleCensored(table, step);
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
