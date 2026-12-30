/**
 * Reactive Analysis DAG Evaluator (`evaluateWorkspace`).
 *
 * Resolves chained TransformNodes in topological order (with cycle detection
 * and incremental dirty-node cache reuse), extracts non-excluded effective data
 * across all 8 Prism table archetypes, dispatches statistical & nonlinear
 * regression analyses, computes contextual GuardrailDiagnostics, and generates
 * manuscript-ready Methods paragraphs.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  evaluateGuardrails,
  generateWorkspaceMethodsSection,
  getMethodSignatureForAnalysis,
} from '../guardrails/index.js';
import { SIGCURVE_ENGINE_VERSION } from '../version.js';
import {
  fSf,
  matZeros,
  normalQuantile,
  qrSolveLeastSquares,
  tQuantile,
  type Matrix,
} from '../math/index.js';
import {
  compareModels,
  compileCustomEquation,
  computeProfileLikelihoodCIs,
  demingRegression,
  fitGlobalNonlinear,
  fitNonlinear,
  interpolateUnknowns,
  interpolateYFromX,
  passingBablokRegression,
  resolveEquation,
  validateLogConcentrationX,
  type EquationDefinition,
  type GlobalDatasetInput,
  type NlregParameterConstraint,
  type NlregWeightingMode,
} from '../nlreg/index.js';
import {
  formatSignificanceStars,
  getEffectiveCellValue,
  getSummarySubcolumnLayout,
  isCellExcluded,
  isSummarySubcolumnFormat,
  type AnalysisNode,
  type AnalysisResult,
  type AnovaTableRow,
  type ColumnTable,
  type ComputedWorkspaceSnapshot,
  type ContingencyAnalysisSpec,
  type ContingencyTable,
  type CorrelationAnalysisSpec,
  type DataTable,
  type FittedParameterResult,
  type GroupedTable,
  type NestedTable,
  type NonlinearFitQualityFlags,
  type NonlinearRegressionResult,
  type NonlinearRegressionSpec,
  type NonlinearResidualPoint,
  type NonlinearSeriesFitResult,
  type OneSampleTestSpec,
  type OneWayAnovaSpec,
  type OutliersAnalysisResult,
  type OutliersAnalysisSpec,
  type OutliersGroupResult,
  type ParameterConstraint,
  type PcaAnalysisSpec,
  type PostHocResult,
  type PostHocSpec,
  type RemlMixedResult,
  type RemlMixedSpec,
  type RocAnalysisSpec,
  type SigCurveWorkspace,
  type SurvivalAnalysisSpec,
  type SurvivalTable,
  type TwoSampleTestSpec,
  type TwoWayAnovaEffect,
  type TwoWayAnovaResult,
  type TwoWayAnovaSpec,
  type XYTable,
} from '../schema/index.js';
import {
  brownForsytheOneWayAnova,
  correlationMatrix,
  fitNestedModel,
  fitRemlOneWayRM,
  fitRemlTwoWayRM,
  friedmanTest,
  grubbsTest,
  kruskalWallis,
  mannWhitneyU,
  oneWayAnova,
  pairedTTest,
  ratioPairedTTest,
  rmOneWayAnova,
  rmTwoWayBothAnova,
  rmTwoWayMixedAnova,
  routOutliers,
  runAssumptionsAnalysis,
  runContingencyAnalysis,
  runDescriptiveAnalysis,
  runOneSampleTTests,
  runOneSampleWilcoxon,
  runPcaAnalysis,
  runPostHoc,
  runRocAnalysis,
  runSurvivalAnalysis,
  studentTTest,
  twoWayAnovaType3,
  welchOneWayAnova,
  welchTTest,
  wilcoxonSignedRank,
  type GroupStatsInput,
  type NamedNumericGroup,
  type NamedVariableColumn,
  type NestedGroupInput,
  type RemlOneWayObservation,
  type RemlTwoWayObservation,
  type SurvivalArmInput,
  type TwoWayObservation,
} from '../stats/index.js';
import { withDistinctRows } from './row-levels.js';
import { applyTransformNode } from './transforms.js';

export interface EvaluateWorkspaceOptions {
  /** Previous computed snapshot to reuse clean upstream results from. */
  readonly previousSnapshot?: ComputedWorkspaceSnapshot;
  /** IDs of tables, transforms, or analyses modified since `previousSnapshot`. */
  readonly dirtyNodeIds?: readonly string[];
  /** Software/engine version stamp written to `ComputedWorkspaceSnapshot`. */
  readonly engineVersion?: string;
  /** Optional deterministic ISO-8601 timestamp override. */
  readonly now?: string;
  /** Generate per-analysis Methods paragraphs (default: true). */
  readonly generateMethods?: boolean;
}

export interface WorkspaceEvaluationResult {
  readonly snapshot: ComputedWorkspaceSnapshot;
  /** Map containing every raw table AND every resolved derived transform table. */
  readonly resolvedTables: Record<string, DataTable>;
  readonly evaluatedTransformIds: readonly string[];
  readonly evaluatedAnalysisIds: readonly string[];
  readonly skippedAnalysisIds: readonly string[];
  readonly errors: Readonly<Record<string, string>>;
}

// ============================================================================
// Table Data Extractors (Strictly Respecting Non-Destructive Exclusions)
// ============================================================================

function extractNamedNumericGroups(
  table: DataTable,
  columnIds?: readonly string[],
): NamedNumericGroup[] {
  const filter = columnIds && columnIds.length > 0 ? new Set(columnIds) : null;

  switch (table.kind) {
    case 'column':
      return table.columns
        .filter((c) => !filter || filter.has(c.id))
        .map((c) => {
          let excluded = 0;
          let missing = 0;
          const values: number[] = [];
          for (let r = 0; r < c.values.length; r++) {
            const raw = c.values[r];
            if (isCellExcluded(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r })) {
              if (raw !== null && raw !== undefined) excluded++;
              continue;
            }
            if (typeof raw === 'number' && Number.isFinite(raw)) {
              values.push(raw);
            } else {
              missing++;
            }
          }
          return { id: c.id, name: c.name, values, excluded, missing };
        });

    case 'grouped': {
      const isSummary = table.subcolumnFormat !== 'replicates';
      return table.groups
        .filter((g) => !filter || filter.has(g.id))
        .map((g) => {
          const values: number[] = [];
          let excluded = 0;
          let missing = 0;
          const maxSub = isSummary ? Math.min(1, g.subcolumns.length) : g.subcolumns.length;
          for (let sub = 0; sub < maxSub; sub++) {
            const sc = g.subcolumns[sub]!;
            const len = Math.max(table.rowLabels.length, sc.length);
            for (let r = 0; r < len; r++) {
              const raw = sc[r];
              if (isCellExcluded(table, { columnId: g.id, subcolumnIndex: sub, rowIndex: r })) {
                if (raw !== null && raw !== undefined) excluded++;
                continue;
              }
              if (typeof raw === 'number' && Number.isFinite(raw)) {
                values.push(raw);
              } else {
                missing++;
              }
            }
          }
          return { id: g.id, name: g.name, values, excluded, missing };
        });
    }

    case 'nested':
      return table.groups
        .filter((g) => !filter || filter.has(g.id))
        .map((g) => {
          const values: number[] = [];
          let excluded = 0;
          let missing = 0;
          for (let repIdx = 0; repIdx < g.replicates.length; repIdx++) {
            const rep = g.replicates[repIdx]!;
            for (let r = 0; r < rep.values.length; r++) {
              const raw = rep.values[r];
              const eff = getEffectiveCellValue(table, {
                columnId: g.id,
                subcolumnIndex: repIdx,
                rowIndex: r,
              });
              if (eff === null) {
                if (raw !== null && raw !== undefined && (typeof raw !== 'number' || Number.isFinite(raw))) {
                  excluded++;
                } else {
                  missing++;
                }
              } else if (typeof eff === 'number' && Number.isFinite(eff)) {
                values.push(eff);
              } else {
                missing++;
              }
            }
          }
          return { id: g.id, name: g.name, values, excluded, missing };
        });

    case 'xy': {
      const isSummary = table.subcolumnFormat !== 'replicates';
      return table.series
        .filter((s) => !filter || filter.has(s.id))
        .map((s) => {
          const values: number[] = [];
          let excluded = 0;
          let missing = 0;
          const maxSub = isSummary ? Math.min(1, s.subcolumns.length) : s.subcolumns.length;
          for (let sub = 0; sub < maxSub; sub++) {
            const sc = s.subcolumns[sub]!;
            const len = Math.max(table.xValues.length, sc.length);
            for (let r = 0; r < len; r++) {
              const raw = sc[r];
              const xExcluded = isCellExcluded(table, {
                columnId: '__x__',
                subcolumnIndex: 0,
                rowIndex: r,
              });
              const yExcluded = isCellExcluded(table, {
                columnId: s.id,
                subcolumnIndex: sub,
                rowIndex: r,
              });
              if (xExcluded || yExcluded) {
                if (raw !== null && raw !== undefined) excluded++;
                continue;
              }
              if (typeof raw === 'number' && Number.isFinite(raw)) {
                values.push(raw);
              } else {
                missing++;
              }
            }
          }
          return { id: s.id, name: s.name, values, excluded, missing };
        });
    }

    case 'multiple_variables':
      return table.columns
        .filter((c) => c.kind === 'numeric' && (!filter || filter.has(c.id)))
        .map((c) => {
          const values: number[] = [];
          let excluded = 0;
          let missing = 0;
          for (let r = 0; r < c.values.length; r++) {
            const raw = c.values[r];
            if (isCellExcluded(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r })) {
              if (raw !== null && raw !== undefined) excluded++;
              continue;
            }
            if (typeof raw === 'number' && Number.isFinite(raw)) {
              values.push(raw);
            } else {
              missing++;
            }
          }
          return { id: c.id, name: c.name, values, excluded, missing };
        });

    case 'parts_of_whole': {
      const values: number[] = [];
      let excluded = 0;
      let missing = 0;
      for (let r = 0; r < table.slices.length; r++) {
        const slice = table.slices[r]!;
        if (filter && !filter.has(slice.id) && !filter.has('values') && !filter.has('slices')) {
          continue;
        }
        const eff = getEffectiveCellValue(table, {
          columnId: 'values',
          subcolumnIndex: 0,
          rowIndex: r,
        });
        if (eff === null) {
          if (
            slice.value !== null &&
            slice.value !== undefined &&
            isCellExcluded(table, { columnId: 'values', subcolumnIndex: 0, rowIndex: r })
          ) {
            excluded++;
          } else {
            missing++;
          }
        } else if (typeof eff === 'number' && Number.isFinite(eff)) {
          values.push(eff);
        } else {
          missing++;
        }
      }
      return [
        {
          id: 'values',
          name: table.valueTitle || table.name || 'Values',
          values,
          excluded,
          missing,
        },
      ];
    }

    default:
      return [];
  }
}

function extractAlignedRowMatrix(
  table: ColumnTable,
  columnIds?: readonly string[],
): {
  readonly matrix: (number | null)[][];
  readonly colIds: string[];
  readonly colNames: string[];
} {
  const cols =
    columnIds && columnIds.length > 0
      ? table.columns.filter((c) => columnIds.includes(c.id))
      : table.columns;
  const maxRows = Math.max(0, ...cols.map((c) => c.values.length));
  const matrix: (number | null)[][] = [];
  for (let r = 0; r < maxRows; r++) {
    const row: (number | null)[] = cols.map((c) => {
      const v = getEffectiveCellValue(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r });
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    });
    matrix.push(row);
  }
  return {
    matrix,
    colIds: cols.map((c) => c.id),
    colNames: cols.map((c) => c.name),
  };
}

interface ExtractedXYSeriesData {
  readonly id: string;
  readonly name: string;
  readonly x: number[];
  readonly y: number[];
  readonly sd?: number[];
  readonly nReplicates?: number[];
  readonly rowIndices: number[];
  readonly subcolumnIndices: number[];
  readonly nExcluded: number;
}

interface SummaryCellStats {
  readonly mean: number;
  readonly sd: number;
  readonly hasValidSd: boolean;
  readonly sem: number;
  readonly n: number;
  readonly ciLower: number;
  readonly ciUpper: number;
}

/**
 * Extract canonical `(mean, sd, sem, n, ciLower, ciUpper)` from a single cell of a
 * pre-summarized `XYTable` or `GroupedTable`, handling:
 * - `mean_sd_n`: `[mean, sd, n]`
 * - `mean_sem_n`: `[mean, sem, n]`
 * - 3-subcolumn `mean_ci_n`: `[mean, halfwidth, n]`
 * - 4-subcolumn `mean_ci_n`: `[mean, ci_lower, ci_upper, n]` (with nullable `n`)
 *
 * Returns `null` when the mean is missing/excluded or when explicit `n <= 0`.
 */
function extractSummaryCellStats(
  table: XYTable | GroupedTable,
  columnId: string,
  subcolumnsLength: number,
  rowIndex: number,
  confidenceLevel = 0.95,
): SummaryCellStats | null {
  const meanVal = getEffectiveCellValue(table, { columnId, subcolumnIndex: 0, rowIndex });
  if (typeof meanVal !== 'number' || !Number.isFinite(meanVal)) return null;

  const layout = getSummarySubcolumnLayout(table.subcolumnFormat, subcolumnsLength);
  const rawN =
    subcolumnsLength > layout.nIndex
      ? getEffectiveCellValue(table, { columnId, subcolumnIndex: layout.nIndex, rowIndex })
      : null;

  // Explicit N <= 0 means no valid observations for this summary row
  if (typeof rawN === 'number' && (!Number.isFinite(rawN) || rawN <= 0)) {
    return null;
  }
  const n = typeof rawN === 'number' && rawN > 0 ? rawN : 1;

  let sd = Number.NaN;
  let ciLower = Number.NaN;
  let ciUpper = Number.NaN;

  if (layout.isFourColMeanCiN) {
    const loVal = getEffectiveCellValue(table, { columnId, subcolumnIndex: 1, rowIndex });
    const hiVal = getEffectiveCellValue(table, { columnId, subcolumnIndex: 2, rowIndex });
    const lo = typeof loVal === 'number' && Number.isFinite(loVal) ? loVal : null;
    const hi = typeof hiVal === 'number' && Number.isFinite(hiVal) ? hiVal : null;
    if (lo !== null && hi !== null) {
      ciLower = Math.min(lo, hi);
      ciUpper = Math.max(lo, hi);
      const halfwidth = (ciUpper - ciLower) / 2;
      if (halfwidth >= 0) {
        const crit =
          n > 1
            ? Math.max(tQuantile(0.5 + 0.5 * confidenceLevel, n - 1), 1e-6)
            : Math.max(normalQuantile(0.5 + 0.5 * confidenceLevel), 1e-6);
        sd = (halfwidth / crit) * Math.sqrt(n);
      }
    }
  } else {
    const errVal = getEffectiveCellValue(table, { columnId, subcolumnIndex: 1, rowIndex });
    const err = typeof errVal === 'number' && Number.isFinite(errVal) && errVal >= 0 ? errVal : null;
    if (err !== null) {
      if (table.subcolumnFormat === 'mean_sd_n') {
        sd = err;
      } else if (table.subcolumnFormat === 'mean_sem_n') {
        sd = n > 1 ? err * Math.sqrt(n) : err;
      } else if (table.subcolumnFormat === 'mean_ci_n') {
        const crit =
          n > 1
            ? Math.max(tQuantile(0.5 + 0.5 * confidenceLevel, n - 1), 1e-6)
            : Math.max(normalQuantile(0.5 + 0.5 * confidenceLevel), 1e-6);
        sd = (err / crit) * Math.sqrt(n);
        ciLower = meanVal - err;
        ciUpper = meanVal + err;
      }
    }
  }

  const hasValidSd = Number.isFinite(sd) && sd >= 0;
  const effSd = hasValidSd ? sd : 0;
  const sem = n > 0 ? effSd / Math.sqrt(n) : Number.NaN;
  if (!Number.isFinite(ciLower) || !Number.isFinite(ciUpper)) {
    if (n > 1 && hasValidSd) {
      const tCrit = tQuantile(0.5 + 0.5 * confidenceLevel, n - 1);
      ciLower = meanVal - tCrit * sem;
      ciUpper = meanVal + tCrit * sem;
    } else {
      ciLower = Number.NaN;
      ciUpper = Number.NaN;
    }
  }

  return {
    mean: meanVal,
    sd: effSd,
    hasValidSd,
    sem,
    n,
    ciLower,
    ciUpper,
  };
}

function extractXYSeriesData(
  table: XYTable,
  seriesIds?: readonly string[],
  confidenceLevel = 0.95,
): ExtractedXYSeriesData[] {
  const filter = seriesIds && seriesIds.length > 0 ? new Set(seriesIds) : null;
  const targetSeries = table.series.filter((s) => !filter || filter.has(s.id));

  return targetSeries.map((s) => {
    const xs: number[] = [];
    const ys: number[] = [];
    const sds: number[] = [];
    const nReps: number[] = [];
    const rowIndices: number[] = [];
    const subcolumnIndices: number[] = [];
    let nExcluded = 0;

    const isSummary = isSummarySubcolumnFormat(table);
    const positiveRowSds: number[] = [];
    const repRowSdSlots: Array<number | null> = [];

    for (let r = 0; r < table.xValues.length; r++) {
      const xEff = getEffectiveCellValue(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
      if (typeof xEff !== 'number' || !Number.isFinite(xEff)) {
        if (table.xValues[r] !== null && isCellExcluded(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r })) {
          nExcluded++;
        }
        continue;
      }

      if (isSummary) {
        const meanCol = s.subcolumns[0];
        const rawMean = meanCol?.[r];
        if (isCellExcluded(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r })) {
          if (rawMean !== null && rawMean !== undefined) nExcluded++;
          continue;
        }
        const summary = extractSummaryCellStats(table, s.id, s.subcolumns.length, r, confidenceLevel);
        if (!summary) continue;

        xs.push(xEff);
        ys.push(summary.mean);
        sds.push(summary.hasValidSd && summary.sd > 0 ? summary.sd : 1);
        nReps.push(summary.n);
        rowIndices.push(r);
        subcolumnIndices.push(0);
      } else {
        const rowVals: Array<{ y: number; sub: number }> = [];
        for (let sub = 0; sub < s.subcolumns.length; sub++) {
          const rawY = s.subcolumns[sub]?.[r];
          if (isCellExcluded(table, { columnId: s.id, subcolumnIndex: sub, rowIndex: r })) {
            if (rawY !== null && rawY !== undefined) nExcluded++;
            continue;
          }
          const yEff = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: sub, rowIndex: r });
          if (typeof yEff === 'number' && Number.isFinite(yEff)) {
            rowVals.push({ y: yEff, sub });
          }
        }
        if (rowVals.length === 0) continue;

        let rowSd: number | null = null;
        if (rowVals.length >= 2) {
          let sum = 0;
          for (const rv of rowVals) sum += rv.y;
          const mean = sum / rowVals.length;
          let ss = 0;
          for (const rv of rowVals) {
            const d = rv.y - mean;
            ss += d * d;
          }
          const sdVal = Math.sqrt(ss / (rowVals.length - 1));
          if (Number.isFinite(sdVal) && sdVal > 0) {
            rowSd = sdVal;
            positiveRowSds.push(sdVal);
          }
        }

        for (const rv of rowVals) {
          xs.push(xEff);
          ys.push(rv.y);
          rowIndices.push(r);
          subcolumnIndices.push(rv.sub);
          repRowSdSlots.push(rowSd);
        }
      }
    }

    let replicateSds: number[] | undefined;
    if (!isSummary && positiveRowSds.length > 0) {
      const sorted = [...positiveRowSds].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const fallbackSd =
        sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
      replicateSds = repRowSdSlots.map((sdVal) => (sdVal !== null ? sdVal : fallbackSd));
    }

    return {
      id: s.id,
      name: s.name,
      x: xs,
      y: ys,
      ...(isSummary ? { sd: sds, nReplicates: nReps } : replicateSds ? { sd: replicateSds } : {}),
      rowIndices,
      subcolumnIndices,
      nExcluded,
    };
  });
}

// ============================================================================
// Nonlinear Regression Analysis Adapter (Single, Global, Profile CI, Deming, Compare)
// ============================================================================

function convertSchemaConstraints(
  schemaConstraints?: Readonly<Record<string, ParameterConstraint>>,
): {
  readonly nlregConstraints: Record<string, NlregParameterConstraint>;
  readonly initialValues: Record<string, number>;
  readonly sharedParameters: string[];
  readonly constraintModeMap: Record<string, ParameterConstraint['mode']>;
} {
  const nlregConstraints: Record<string, NlregParameterConstraint> = {};
  const initialValues: Record<string, number> = {};
  const sharedParameters: string[] = [];
  const constraintModeMap: Record<string, ParameterConstraint['mode']> = {};

  if (!schemaConstraints) {
    return { nlregConstraints, initialValues, sharedParameters, constraintModeMap };
  }

  for (const [name, c] of Object.entries(schemaConstraints)) {
    constraintModeMap[name] = c.mode;
    if (c.initialGuess !== undefined && Number.isFinite(c.initialGuess)) {
      initialValues[name] = c.initialGuess;
    }
    if (c.mode === 'fixed' && c.value !== undefined && Number.isFinite(c.value)) {
      nlregConstraints[name] = { fixed: c.value };
    } else if (c.mode === 'bounded') {
      nlregConstraints[name] = {
        ...(c.min !== undefined ? { min: c.min } : {}),
        ...(c.max !== undefined ? { max: c.max } : {}),
      };
    } else if (c.mode === 'shared') {
      sharedParameters.push(name);
      if (c.min !== undefined || c.max !== undefined) {
        nlregConstraints[name] = {
          ...(c.min !== undefined ? { min: c.min } : {}),
          ...(c.max !== undefined ? { max: c.max } : {}),
        };
      }
    }
  }
  return { nlregConstraints, initialValues, sharedParameters, constraintModeMap };
}

function buildCurveGrid(
  xs: readonly number[],
  evalFn: (x: number) => number,
  nPoints = 120,
): Array<{ x: number; y: number }> {
  if (xs.length === 0) return [];
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const span = xMax - xMin;
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < nPoints; i++) {
    const xv = span > 0 ? xMin + (span * i) / (nPoints - 1) : xMin;
    const yv = evalFn(xv);
    if (Number.isFinite(yv)) {
      pts.push({ x: xv, y: yv });
    }
  }
  return pts;
}

function buildNonlinearFitQualityFlags(input: {
  equationId: string;
  converged: boolean;
  ambiguous: boolean;
  illConditioned: boolean;
  df: number;
  xMin: number;
  xMax: number;
  parameters: readonly FittedParameterResult[];
  derivedMetrics: NonlinearSeriesFitResult['derivedMetrics'];
}): NonlinearFitQualityFlags {
  const {
    equationId,
    converged,
    ambiguous,
    illConditioned,
    df,
    xMin,
    xMax,
    parameters,
    derivedMetrics,
  } = input;
  const nonConvergent = !converged;
  const zeroDegreesOfFreedom = df <= 0;
  const unboundedParameters: string[] = [];
  const wideCIParameters: NonlinearFitQualityFlags['wideCIParameters'] = [];
  const parametersAtBound: NonlinearFitQualityFlags['parametersAtBound'] = [];
  const warnings: string[] = [];

  const isLogDoseEq = equationId.startsWith('log_') || equationId === 'asymmetric_5pl' || equationId === 'biphasic_dose_response' || equationId === 'bell_shaped_dose_response';
  let ec50OutsideDataRange = false;

  for (const p of parameters) {
    if (p.atBound === 'min' || p.atBound === 'max') {
      parametersAtBound.push({ name: p.name, bound: p.atBound });
    }
    if (
      p.ciStatus === 'unbounded' ||
      p.ciStatus === 'lower_unbounded' ||
      p.ciStatus === 'upper_unbounded'
    ) {
      unboundedParameters.push(p.name);
    }

    const isLogPotency = /^Log(?:EC50|IC50)(?:_\d+)?$/i.test(p.name);
    const isLinearPotency = /^(?:EC50|IC50|Km|Kd|Ki)(?:_\d+)?$/i.test(p.name);

    if (isLogPotency && Number.isFinite(xMin) && Number.isFinite(xMax)) {
      if (p.value < xMin || p.value > xMax) {
        ec50OutsideDataRange = true;
      }
      if (p.ciLower !== null && p.ciUpper !== null && Number.isFinite(p.ciLower) && Number.isFinite(p.ciUpper)) {
        const span = p.ciUpper - p.ciLower;
        if (span > 2.0) {
          wideCIParameters.push({
            name: p.name,
            span,
            threshold: 2.0,
            units: 'log10',
          });
        }
      }
    } else if (!isLogDoseEq && isLinearPotency && Number.isFinite(xMin) && Number.isFinite(xMax)) {
      if (p.value < xMin || p.value > xMax) {
        ec50OutsideDataRange = true;
      }
      if (p.ciLower !== null && p.ciUpper !== null && Number.isFinite(p.ciLower) && Number.isFinite(p.ciUpper)) {
        const span = p.ciUpper - p.ciLower;
        const thresh = 10 * Math.max(Math.abs(p.value), 1e-12);
        if (span > thresh || (p.ciLower > 0 && p.ciUpper / p.ciLower > 100)) {
          wideCIParameters.push({
            name: p.name,
            span,
            threshold: thresh,
            units: 'linear',
          });
        }
      }
    } else if (
      p.constraint !== 'fixed' &&
      p.ciLower !== null &&
      p.ciUpper !== null &&
      Number.isFinite(p.ciLower) &&
      Number.isFinite(p.ciUpper)
    ) {
      const span = p.ciUpper - p.ciLower;
      const thresh = 10 * Math.max(Math.abs(p.value), 1);
      if (span > thresh) {
        wideCIParameters.push({
          name: p.name,
          span,
          threshold: thresh,
          units: 'linear',
        });
      }
    }
  }

  // Also check derived EC50 / IC50 when CI overflowed to unbounded
  if (derivedMetrics) {
    for (const [mName, metric] of Object.entries(derivedMetrics)) {
      if (
        (mName === 'EC50' || mName === 'IC50') &&
        metric.ciStatus &&
        metric.ciStatus !== 'bounded' &&
        metric.ciStatus !== 'fixed' &&
        !unboundedParameters.includes(mName)
      ) {
        unboundedParameters.push(mName);
      }
    }
  }

  if (nonConvergent) {
    warnings.push('Nonlinear optimizer did not converge to a stationary solution.');
  }
  if (zeroDegreesOfFreedom) {
    warnings.push(
      `Zero residual degrees of freedom (df = ${df}): model interpolates observations with undefined Sy.x, Adjusted R², and AICc.`,
    );
  }
  if (illConditioned) {
    warnings.push('Jacobian is ill-conditioned or rank-deficient (collinear parameters).');
  }
  if (ec50OutsideDataRange) {
    warnings.push(
      `Estimated potency parameter lies outside the observed X data range [${xMin}, ${xMax}] (extrapolated asymptote).`,
    );
  }
  if (unboundedParameters.length > 0) {
    warnings.push(
      `Unbounded 95% confidence interval(s) on: ${unboundedParameters.join(', ')}.`,
    );
  }
  if (wideCIParameters.length > 0) {
    warnings.push(
      `Wide 95% confidence interval(s) (>100-fold / >2 log10 units) on: ${wideCIParameters.map((w) => w.name).join(', ')}.`,
    );
  }
  if (parametersAtBound.length > 0) {
    warnings.push(
      `Parameter(s) hit active box constraint bound: ${parametersAtBound.map((b) => `${b.name} (${b.bound})`).join(', ')}.`,
    );
  }

  return {
    nonConvergent,
    ambiguous,
    illConditioned,
    zeroDegreesOfFreedom,
    ec50OutsideDataRange,
    unboundedParameters,
    wideCIParameters,
    parametersAtBound,
    warnings,
  };
}

function evaluateNonlinearRegressionSpec(
  table: DataTable,
  spec: NonlinearRegressionSpec,
): NonlinearRegressionResult {
  if (table.kind !== 'xy') {
    throw new Error(`Nonlinear regression requires an XY data table (got "${table.kind}")`);
  }

  const alpha = spec.alpha ?? 0.05;
  const confidenceLevel = 1 - alpha;
  const weighting = spec.weighting ?? 'none';
  const robustLoss = spec.robustLoss ?? (spec.routQPercent !== undefined ? 'lorentzian' : 'none');
  const ciMethod = spec.ciMethod ?? 'profile_likelihood';

  const seriesData = extractXYSeriesData(table, spec.seriesIds, confidenceLevel);
  if (seriesData.length === 0) {
    throw new Error('No XY series available for nonlinear regression');
  }

  // P0-SC-7: Validate log10 concentration scale & units before fitting log-dose-response models.
  const concValidation = validateLogConcentrationX({
    equationId: spec.equationId,
    xValues: table.xValues,
    xScale: table.xScale,
    xUnits: table.xUnits,
    xTitle: table.xTitle,
    xLog10Applied: table.metadata?.xLog10Applied === true,
  });
  if (!concValidation.ok) {
    throw new Error(concValidation.error ?? `Invalid concentration scale for ${spec.equationId}`);
  }

  // Method-comparison Deming Type II or Passing-Bablok regression
  if (spec.equationId === 'deming' || spec.equationId === 'passing_bablok') {
    const isDeming = spec.equationId === 'deming';
    const fits: NonlinearSeriesFitResult[] = seriesData.map((ds): NonlinearSeriesFitResult => {
      if (isDeming) {
        const dm = demingRegression(ds.x, ds.y, {
          varianceRatio: spec.demingVarianceRatio ?? 1.0,
          confidenceLevel,
        });
        const params: FittedParameterResult[] = [
          {
            name: 'Slope',
            value: dm.slope,
            se: dm.slopeSE,
            ciLower: dm.slopeCI[0],
            ciUpper: dm.slopeCI[1],
            ciStatus: Number.isFinite(dm.slopeCI[0]) && Number.isFinite(dm.slopeCI[1]) ? 'bounded' : 'unbounded',
            constraint: 'free',
          },
          {
            name: 'YIntercept',
            value: dm.intercept,
            se: dm.interceptSE,
            ciLower: dm.interceptCI[0],
            ciUpper: dm.interceptCI[1],
            ciStatus: Number.isFinite(dm.interceptCI[0]) && Number.isFinite(dm.interceptCI[1]) ? 'bounded' : 'unbounded',
            constraint: 'free',
          },
        ];
        const residuals: NonlinearResidualPoint[] = ds.x.map((xv, i) => ({
          x: xv,
          yObserved: ds.y[i]!,
          yPredicted: dm.intercept + dm.slope * xv,
          residual: dm.residualsOrthogonal[i]!,
          weight: 1,
          rowIndex: ds.rowIndices[i]!,
          subcolumnIndex: ds.subcolumnIndices[i]!,
        }));
        const curvePoints = buildCurveGrid(ds.x, (xv) => dm.intercept + dm.slope * xv, 60);
        return {
          seriesId: ds.id,
          seriesName: ds.name,
          converged: true,
          ambiguous: false,
          iterations: 1,
          nPoints: dm.n,
          nExcluded: ds.nExcluded,
          df: dm.df,
          ssr: dm.ssWeighted,
          syx: dm.syx,
          rSquared: dm.r * dm.r,
          adjustedRSquared: dm.df > 0 ? 1 - ((1 - dm.r * dm.r) * (dm.n - 1)) / dm.df : Number.NaN,
          aicc: Number.NaN,
          parameters: params,
          derivedMetrics: {
            XIntercept: { value: dm.xIntercept },
            SigmaX: { value: dm.sigmaX },
            SigmaY: { value: dm.sigmaY },
          },
          residuals,
          curvePoints,
        };
      } else {
        const pb = passingBablokRegression(ds.x, ds.y, { confidenceLevel });
        const params: FittedParameterResult[] = [
          {
            name: 'Slope',
            value: pb.slope,
            se: null,
            ciLower: pb.slopeCI[0],
            ciUpper: pb.slopeCI[1],
            ciStatus:
              pb.slopeCI[0] !== null && pb.slopeCI[1] !== null
                ? 'bounded'
                : pb.slopeCI[0] === null && pb.slopeCI[1] === null
                  ? 'unbounded'
                  : pb.slopeCI[0] === null
                    ? 'lower_unbounded'
                    : 'upper_unbounded',
            constraint: 'free',
          },
          {
            name: 'YIntercept',
            value: pb.intercept,
            se: null,
            ciLower: pb.interceptCI[0],
            ciUpper: pb.interceptCI[1],
            ciStatus:
              pb.interceptCI[0] !== null && pb.interceptCI[1] !== null
                ? 'bounded'
                : pb.interceptCI[0] === null && pb.interceptCI[1] === null
                  ? 'unbounded'
                  : pb.interceptCI[0] === null
                    ? 'lower_unbounded'
                    : 'upper_unbounded',
            constraint: 'free',
          },
        ];
        const ssr = pb.residuals.reduce((a, r) => a + r * r, 0);
        const residuals: NonlinearResidualPoint[] = ds.x.map((xv, i) => ({
          x: xv,
          yObserved: ds.y[i]!,
          yPredicted: pb.fittedY[i]!,
          residual: pb.residuals[i]!,
          weight: 1,
          rowIndex: ds.rowIndices[i]!,
          subcolumnIndex: ds.subcolumnIndices[i]!,
        }));
        const curvePoints = buildCurveGrid(ds.x, (xv) => pb.intercept + pb.slope * xv, 60);
        return {
          seriesId: ds.id,
          seriesName: ds.name,
          converged: true,
          ambiguous: false,
          iterations: 1,
          nPoints: pb.n,
          nExcluded: ds.nExcluded,
          df: Math.max(pb.n - 2, 0),
          ssr,
          syx: pb.n > 2 ? Math.sqrt(ssr / (pb.n - 2)) : Number.NaN,
          rSquared: Number.NaN,
          adjustedRSquared: Number.NaN,
          aicc: Number.NaN,
          parameters: params,
          derivedMetrics: {
            CusumH: { value: pb.cusum.hStat },
            CusumPValue: { value: pb.cusum.pValue },
          },
          residuals,
          curvePoints,
        };
      }
    });

    return {
      kind: 'nonlinear_regression',
      equationId: spec.equationId,
      equationName: isDeming ? 'Deming Type II Linear Regression' : 'Passing-Bablok Regression',
      equationFormula: 'Y = Slope * X + YIntercept',
      weighting,
      robustLoss: 'none',
      ciMethod,
      alpha,
      isGlobalFit: false,
      fits,
    };
  }

  // Resolve standard or custom AST equation
  const eq: EquationDefinition =
    spec.equationId === 'custom'
      ? compileCustomEquation(spec.customExpression ?? '')
      : resolveEquation(spec.equationId);

  const { nlregConstraints, initialValues, sharedParameters: rawSharedParameters, constraintModeMap } =
    convertSchemaConstraints(spec.constraints);
  // Canonicalize sharedParameters in equation parameter order so JSON key sorting never alters results
  const eqParamOrder = new Map<string, number>(eq.parameters.map((p, i) => [p.name, i]));
  const sharedParameters = [...rawSharedParameters].sort((a, b) => {
    const ia = eqParamOrder.get(a);
    const ib = eqParamOrder.get(b);
    if (ia !== undefined && ib !== undefined) return ia - ib;
    if (ia !== undefined) return -1;
    if (ib !== undefined) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const routQFraction =
    spec.routQPercent !== undefined ? spec.routQPercent / 100 : undefined;

  const isGlobalFit = sharedParameters.length > 0 && seriesData.length >= 2;
  const minMaxArray = (arr: readonly number[]): [number, number] => {
    if (arr.length === 0) return [Number.NaN, Number.NaN];
    let lo = arr[0]!;
    let hi = arr[0]!;
    for (let i = 1; i < arr.length; i++) {
      const v = arr[i]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return [lo, hi];
  };
  const derivePow10Metric = (lp: FittedParameterResult, val: number) => {
    const rawLo = lp.ciLower !== null ? Math.pow(10, lp.ciLower) : null;
    const rawHi = lp.ciUpper !== null ? Math.pow(10, lp.ciUpper) : null;
    const ciLower = rawLo !== null && Number.isFinite(rawLo) ? rawLo : null;
    const ciUpper = rawHi !== null && Number.isFinite(rawHi) ? rawHi : null;
    const ciStatus =
      lp.ciStatus === 'fixed'
        ? ('fixed' as const)
        : ciLower !== null && ciUpper !== null
          ? ('bounded' as const)
          : ciLower === null && ciUpper === null
            ? ('unbounded' as const)
            : ciLower === null
              ? ('lower_unbounded' as const)
              : ('upper_unbounded' as const);
    return { value: val, ciLower, ciUpper, ciStatus };
  };

  if (isGlobalFit) {
    const globalInputs: GlobalDatasetInput[] = seriesData.map((ds) => ({
      id: ds.id,
      name: ds.name,
      x: ds.x,
      y: ds.y,
      ...(ds.sd ? { sd: ds.sd } : {}),
      ...(ds.nReplicates ? { nReplicates: ds.nReplicates } : {}),
    }));

    const gFit = fitGlobalNonlinear(globalInputs, eq, {
      sharedParameters,
      constraints: nlregConstraints,
      initialValues,
      weighting: weighting as NlregWeightingMode,
      robustLoss,
      confidenceLevel,
    });

    const fits: NonlinearSeriesFitResult[] = gFit.datasets.map((dsFit, idx) => {
      const ds = seriesData[idx]!;
      const pVec = Float64Array.from(eq.parameters.map((p) => dsFit.parameters[p.name]!));
      const parameters: FittedParameterResult[] = dsFit.parameterList.map((p) => {
        const mode = constraintModeMap[p.name] ?? (p.fixed ? 'fixed' : 'free');
        const finiteCI = Number.isFinite(p.waldLower) && Number.isFinite(p.waldUpper);
        return {
          name: p.name,
          value: p.estimate,
          se: Number.isFinite(p.se) ? p.se : null,
          ciLower: p.fixed ? p.estimate : finiteCI ? p.waldLower : null,
          ciUpper: p.fixed ? p.estimate : finiteCI ? p.waldUpper : null,
          ciStatus: p.fixed ? 'fixed' : finiteCI ? 'bounded' : 'unbounded',
          constraint: mode,
          atBound: p.atBound,
        };
      });

      const paramByName = new Map(parameters.map((p) => [p.name, p]));
      const derivedMetrics: NonNullable<NonlinearSeriesFitResult['derivedMetrics']> = {};
      for (const [k, v] of Object.entries(dsFit.derivedParameters)) {
        if (!Number.isFinite(v)) continue;
        if (k === 'EC50' && paramByName.has('LogEC50')) {
          derivedMetrics[k] = derivePow10Metric(paramByName.get('LogEC50')!, v);
        } else if (k === 'IC50' && paramByName.has('LogIC50')) {
          derivedMetrics[k] = derivePow10Metric(paramByName.get('LogIC50')!, v);
        } else {
          derivedMetrics[k] = { value: v };
        }
      }

      const residuals: NonlinearResidualPoint[] = ds.x.map((xv, i) => ({
        x: xv,
        yObserved: ds.y[i]!,
        yPredicted: dsFit.fittedY[i]!,
        residual: dsFit.residuals[i]!,
        weight: dsFit.weights[i] ?? 1,
        rowIndex: ds.rowIndices[i]!,
        subcolumnIndex: ds.subcolumnIndices[i]!,
      }));

      const curvePoints = buildCurveGrid(ds.x, (xv) => eq.evaluate(xv, pVec), 120);
      const [xMin, xMax] = minMaxArray(ds.x);
      const safeCond = Number.isFinite(gFit.conditionNumber) ? gFit.conditionNumber : null;
      const illCond = !Number.isFinite(gFit.conditionNumber) || gFit.conditionNumber > 1e6;
      const fitQualityFlags = buildNonlinearFitQualityFlags({
        equationId: spec.equationId,
        converged: gFit.converged,
        ambiguous: gFit.ambiguous,
        illConditioned: illCond,
        df: gFit.df,
        xMin,
        xMax,
        parameters,
        derivedMetrics,
      });
      if (ciMethod === 'profile_likelihood') {
        fitQualityFlags.warnings.push(
          'Global shared-parameter fit uses asymptotic Wald confidence intervals across joint datasets (ciMethod="asymptotic").',
        );
      }

      return {
        seriesId: ds.id,
        seriesName: ds.name,
        converged: gFit.converged,
        ambiguous: gFit.ambiguous,
        iterations: gFit.iterations,
        stopReason: gFit.stopReason,
        conditionNumber: safeCond,
        illConditioned: illCond,
        rank: gFit.rank,
        fitQualityFlags,
        nPoints: ds.x.length,
        nExcluded: ds.nExcluded,
        df: gFit.df,
        ssr: dsFit.ssWeighted,
        syx: gFit.syx,
        rSquared: dsFit.rSquared,
        adjustedRSquared: dsFit.adjustedRSquared,
        aicc: gFit.aicc,
        parameters,
        derivedMetrics,
        maxOffDiagCorr: gFit.maxParameterCorrelation,
        runsTest: {
          nRuns: dsFit.runsTest.nRuns,
          expectedRuns: dsFit.runsTest.expectedRuns,
          pValue: dsFit.runsTest.pValue,
          deviatesFromModel: dsFit.runsTest.deviationFromModel,
        },
        residuals,
        curvePoints,
      };
    });

    // Optional model comparison against unconstrained separate fits
    let modelComparison: NonlinearRegressionResult['modelComparison'];
    if (spec.compareWith?.mode === 'shared_parameters') {
      const sepFits = seriesData.map((ds) =>
        fitNonlinear(ds.x, ds.y, eq, {
          constraints: nlregConstraints,
          initialValues,
          weighting: weighting as NlregWeightingMode,
          ...(ds.sd ? { sd: ds.sd } : {}),
          ...(ds.nReplicates ? { nReplicates: ds.nReplicates } : {}),
          robustLoss,
          confidenceLevel,
        }),
      );
      const ssAlt = sepFits.reduce((a, f) => a + f.ssWeighted, 0);
      const dfAlt = sepFits.reduce((a, f) => a + f.df, 0);
      const nFreeAlt = sepFits.reduce((a, f) => a + f.nFreeParams, 0);
      const cmp = compareModels({
        nullModel: {
          name: `Shared (${sharedParameters.join(', ')})`,
          n: gFit.totalN,
          nFreeParams: gFit.nFreeParams,
          ssWeighted: gFit.ssWeighted,
          df: gFit.df,
        },
        altModel: {
          name: 'Unconstrained separate curves',
          n: gFit.totalN,
          nFreeParams: nFreeAlt,
          ssWeighted: ssAlt,
          df: dfAlt,
        },
        method: spec.compareWith.method,
        alpha,
      });
      modelComparison = {
        preferredModel: cmp.preferredModel,
        method: cmp.method,
        ...(cmp.fTest
          ? {
              fStatistic: cmp.fTest.fStat,
              dfNum: cmp.fTest.dfNum,
              dfDen: cmp.fTest.dfDen,
              pValue: cmp.fTest.pValue,
            }
          : {}),
        deltaAicc: cmp.deltaAicc,
        probabilityAlternative: cmp.probabilityAlternative,
        summary: cmp.summary,
      };
    }

    return {
      kind: 'nonlinear_regression',
      equationId: spec.equationId,
      equationName: eq.name,
      equationFormula: eq.formula,
      weighting,
      robustLoss,
      ciMethod: 'asymptotic',
      alpha,
      isGlobalFit: true,
      fits,
      globalFit: {
        converged: gFit.converged,
        ssr: gFit.ssWeighted,
        df: gFit.df,
        rSquared: gFit.rSquared,
        aicc: gFit.aicc,
        sharedParameters,
      },
      ...(modelComparison ? { modelComparison } : {}),
    };
  }

  // Independent per-series fits (with exact Profile-Likelihood CIs by default)
  const rawFits = seriesData.map((ds) =>
    fitNonlinear(ds.x, ds.y, eq, {
      constraints: nlregConstraints,
      initialValues,
      weighting: weighting as NlregWeightingMode,
      ...(ds.sd ? { sd: ds.sd } : {}),
      ...(ds.nReplicates ? { nReplicates: ds.nReplicates } : {}),
      robustLoss,
      ...(routQFraction !== undefined ? { routQ: routQFraction } : {}),
      confidenceLevel,
    }),
  );

  const fits: NonlinearSeriesFitResult[] = rawFits.map((fit, idx) => {
    const ds = seriesData[idx]!;
    const profileCIs =
      ciMethod === 'profile_likelihood'
        ? computeProfileLikelihoodCIs(ds.x, ds.y, eq, fit, {
            confidenceLevel,
            constraints: nlregConstraints,
          })
        : null;

    const parameters: FittedParameterResult[] = fit.parameterList.map((p) => {
      const mode = constraintModeMap[p.name] ?? (p.fixed ? 'fixed' : 'free');
      if (profileCIs && profileCIs.parameters[p.name]) {
        const pc = profileCIs.parameters[p.name]!;
        const safeLower = pc.lower !== null && Number.isFinite(pc.lower) ? pc.lower : null;
        const safeUpper = pc.upper !== null && Number.isFinite(pc.upper) ? pc.upper : null;
        let status = pc.status;
        if (status === 'bounded' && (safeLower === null || safeUpper === null)) {
          status =
            safeLower === null && safeUpper === null
              ? 'unbounded'
              : safeLower === null
                ? 'lower_unbounded'
                : 'upper_unbounded';
        }
        return {
          name: p.name,
          value: p.estimate,
          se: Number.isFinite(p.se) ? p.se : null,
          ciLower: safeLower,
          ciUpper: safeUpper,
          ciStatus: status,
          constraint: mode,
          atBound: p.atBound,
        };
      }
      const finiteCI = Number.isFinite(p.waldLower) && Number.isFinite(p.waldUpper);
      return {
        name: p.name,
        value: p.estimate,
        se: Number.isFinite(p.se) ? p.se : null,
        ciLower: p.fixed ? p.estimate : finiteCI ? p.waldLower : null,
        ciUpper: p.fixed ? p.estimate : finiteCI ? p.waldUpper : null,
        ciStatus: p.fixed ? 'fixed' : finiteCI ? 'bounded' : 'unbounded',
        constraint: mode,
        atBound: p.atBound,
      };
    });

    // Derive EC50 / IC50 CIs monotonically from LogEC50 / LogIC50 profile CIs when available (overflow-guarded)
    const paramByName = new Map(parameters.map((p) => [p.name, p]));
    const derivedMetrics: NonNullable<NonlinearSeriesFitResult['derivedMetrics']> = {};
    for (const [k, v] of Object.entries(fit.derivedParameters)) {
      if (!Number.isFinite(v)) continue;
      if (k === 'EC50' && paramByName.has('LogEC50')) {
        derivedMetrics[k] = derivePow10Metric(paramByName.get('LogEC50')!, v);
      } else if (k === 'IC50' && paramByName.has('LogIC50')) {
        derivedMetrics[k] = derivePow10Metric(paramByName.get('LogIC50')!, v);
      } else {
        derivedMetrics[k] = { value: v };
      }
    }

    const routSet = new Set(fit.routOutliers?.outlierIndices ?? []);
    const residuals: NonlinearResidualPoint[] = ds.x.map((xv, i) => ({
      x: xv,
      yObserved: ds.y[i]!,
      yPredicted: fit.fittedY[i]!,
      residual: fit.residuals[i]!,
      weight: fit.weights[i]!,
      rowIndex: ds.rowIndices[i]!,
      subcolumnIndex: ds.subcolumnIndices[i]!,
      ...(routSet.has(i) ? { outlierFlagged: true } : {}),
    }));

    // 120-point smooth fitted curve with 95% delta-method confidence band
    const [xMin, xMax] = minMaxArray(ds.x);
    const span = xMax - xMin;
    const gridX = Array.from({ length: 120 }, (_, g) =>
      span > 0 ? xMin + (span * g) / 119 : xMin,
    );
    const bandPts = interpolateYFromX(gridX, eq, fit, [xMin, xMax], confidenceLevel);
    const curvePoints = bandPts
      .filter((pt) => Number.isFinite(pt.interpolated))
      .map((pt) => ({
        x: pt.input,
        y: pt.interpolated,
        ...(Number.isFinite(pt.ciLower) ? { ciLower: pt.ciLower } : {}),
        ...(Number.isFinite(pt.ciUpper) ? { ciUpper: pt.ciUpper } : {}),
      }));

    // Optional unknowns interpolation
    let interpolated: NonlinearSeriesFitResult['interpolated'];
    if (spec.interpolateUnknowns && spec.interpolateUnknowns.values.length > 0) {
      const interp = interpolateUnknowns({
        direction: spec.interpolateUnknowns.direction,
        values: spec.interpolateUnknowns.values,
        equation: eq,
        fit,
        dataXRange: [xMin, xMax],
        confidenceLevel,
      });
      interpolated = interp.map((pt) => ({
        input: pt.input,
        output: Number.isFinite(pt.interpolated) ? pt.interpolated : null,
        ciLower: Number.isFinite(pt.ciLower) ? pt.ciLower : null,
        ciUpper: Number.isFinite(pt.ciUpper) ? pt.ciUpper : null,
      }));
    }

    const isAmbiguous = fit.ambiguous || fit.df <= 0 || (profileCIs?.hasUnbounded ?? false);
    const safeConditionNumber = Number.isFinite(fit.conditionNumber) ? fit.conditionNumber : null;
    const illConditioned = !Number.isFinite(fit.conditionNumber) || fit.conditionNumber > 1e6;
    const fitQualityFlags = buildNonlinearFitQualityFlags({
      equationId: spec.equationId,
      converged: fit.converged,
      ambiguous: isAmbiguous,
      illConditioned,
      df: fit.df,
      xMin,
      xMax,
      parameters,
      derivedMetrics,
    });

    return {
      seriesId: ds.id,
      seriesName: ds.name,
      converged: fit.converged,
      ambiguous: isAmbiguous,
      iterations: fit.iterations,
      stopReason: fit.stopReason,
      conditionNumber: safeConditionNumber,
      illConditioned,
      rank: fit.rank,
      fitQualityFlags,
      nPoints: fit.n,
      nExcluded: ds.nExcluded,
      df: fit.df,
      ssr: fit.ssWeighted,
      syx: fit.syx,
      rSquared: fit.rSquared,
      adjustedRSquared: fit.adjustedRSquared,
      aicc: fit.aicc,
      parameters,
      derivedMetrics,
      covarianceMatrix: fit.covarianceMatrix.map((row) => [...row]),
      correlationMatrix: fit.correlationMatrix.map((row) => [...row]),
      maxOffDiagCorr: fit.maxParameterCorrelation,
      runsTest: {
        nRuns: fit.runsTest.nRuns,
        expectedRuns: fit.runsTest.expectedRuns,
        pValue: fit.runsTest.pValue,
        deviatesFromModel: fit.runsTest.deviationFromModel,
      },
      residuals,
      curvePoints,
      ...(interpolated ? { interpolated } : {}),
    };
  });

  // Optional model comparison (null_equation OR shared_parameters)
  let modelComparison: NonlinearRegressionResult['modelComparison'];
  if (spec.compareWith?.mode === 'null_equation' && spec.compareWith.nullEquationId && seriesData.length > 0) {
    const nullEq = resolveEquation(spec.compareWith.nullEquationId);
    const ds0 = seriesData[0]!;
    const nullParamNames = new Set(nullEq.parameters.map((p) => p.name));
    const compatConstraints: Record<string, NlregParameterConstraint> = {};
    for (const [k, v] of Object.entries(nlregConstraints)) {
      if (nullParamNames.has(k)) compatConstraints[k] = v;
    }
    const compatInitial: Record<string, number> = {};
    for (const [k, v] of Object.entries(initialValues)) {
      if (nullParamNames.has(k)) compatInitial[k] = v;
    }
    const nullFit = fitNonlinear(ds0.x, ds0.y, nullEq, {
      constraints: compatConstraints,
      initialValues: compatInitial,
      weighting: weighting as NlregWeightingMode,
      ...(ds0.sd ? { sd: ds0.sd } : {}),
      ...(ds0.nReplicates ? { nReplicates: ds0.nReplicates } : {}),
      robustLoss,
      confidenceLevel,
    });
    const altFit = rawFits[0]!;
    const cmp = compareModels({
      nullModel: {
        name: nullEq.name,
        n: nullFit.n,
        nFreeParams: nullFit.nFreeParams,
        ssWeighted: nullFit.ssWeighted,
        df: nullFit.df,
      },
      altModel: {
        name: eq.name,
        n: altFit.n,
        nFreeParams: altFit.nFreeParams,
        ssWeighted: altFit.ssWeighted,
        df: altFit.df,
      },
      method: spec.compareWith.method,
      alpha,
    });
    modelComparison = {
      preferredModel: cmp.preferredModel,
      method: cmp.method,
      ...(cmp.fTest
        ? {
            fStatistic: cmp.fTest.fStat,
            dfNum: cmp.fTest.dfNum,
            dfDen: cmp.fTest.dfDen,
            pValue: cmp.fTest.pValue,
          }
        : {}),
      deltaAicc: cmp.deltaAicc,
      probabilityAlternative: cmp.probabilityAlternative,
      summary: cmp.summary,
    };
  } else if (
    spec.compareWith?.mode === 'shared_parameters' &&
    spec.compareWith.sharedParams &&
    spec.compareWith.sharedParams.length > 0 &&
    seriesData.length >= 2
  ) {
    const gInputs: GlobalDatasetInput[] = seriesData.map((ds) => ({
      id: ds.id,
      name: ds.name,
      x: ds.x,
      y: ds.y,
      ...(ds.sd ? { sd: ds.sd } : {}),
      ...(ds.nReplicates ? { nReplicates: ds.nReplicates } : {}),
    }));
    const nullGlobal = fitGlobalNonlinear(gInputs, eq, {
      sharedParameters: spec.compareWith.sharedParams,
      constraints: nlregConstraints,
      initialValues,
      weighting: weighting as NlregWeightingMode,
      robustLoss,
      confidenceLevel,
    });
    const ssAlt = rawFits.reduce((a, f) => a + f.ssWeighted, 0);
    const dfAlt = rawFits.reduce((a, f) => a + f.df, 0);
    const nFreeAlt = rawFits.reduce((a, f) => a + f.nFreeParams, 0);
    const cmp = compareModels({
      nullModel: {
        name: `Shared (${spec.compareWith.sharedParams.join(', ')})`,
        n: nullGlobal.totalN,
        nFreeParams: nullGlobal.nFreeParams,
        ssWeighted: nullGlobal.ssWeighted,
        df: nullGlobal.df,
      },
      altModel: {
        name: 'Separate fits per curve',
        n: nullGlobal.totalN,
        nFreeParams: nFreeAlt,
        ssWeighted: ssAlt,
        df: dfAlt,
      },
      method: spec.compareWith.method,
      alpha,
    });
    modelComparison = {
      preferredModel: cmp.preferredModel,
      method: cmp.method,
      ...(cmp.fTest
        ? {
            fStatistic: cmp.fTest.fStat,
            dfNum: cmp.fTest.dfNum,
            dfDen: cmp.fTest.dfDen,
            pValue: cmp.fTest.pValue,
          }
        : {}),
      deltaAicc: cmp.deltaAicc,
      probabilityAlternative: cmp.probabilityAlternative,
      summary: cmp.summary,
    };
  }

  return {
    kind: 'nonlinear_regression',
    equationId: spec.equationId,
    equationName: eq.name,
    equationFormula: eq.formula,
    weighting,
    robustLoss,
    ciMethod,
    alpha,
    isGlobalFit: false,
    fits,
    ...(modelComparison ? { modelComparison } : {}),
  };
}

// ============================================================================
// Statistical Analysis Dispatchers
// ============================================================================

function evaluateOneSampleSpec(table: DataTable, spec: OneSampleTestSpec): AnalysisResult {
  const groups = extractNamedNumericGroups(table, spec.columnIds);
  if (spec.method === 'wilcoxon_signed_rank') {
    return runOneSampleWilcoxon(groups, spec.hypotheticalMean, {
      alpha: spec.alpha,
      tail: spec.tail,
      continuityCorrection: spec.continuityCorrection,
      zeroHandling: spec.zeroHandling,
    });
  }
  return runOneSampleTTests(groups, spec.hypotheticalMean, {
    alpha: spec.alpha,
    tail: spec.tail,
  });
}

/** Return zero-based positions. Fill a missing side with the first group distinct from its partner. */
export function resolveTwoSampleGroupIndices(
  groups: readonly { id: string }[],
  { groupAId, groupBId }: Pick<TwoSampleTestSpec, 'groupAId' | 'groupBId'>,
): { a: number; b: number } | { error: string } {
  const a = groups.findIndex((g) => groupAId ? g.id === groupAId : g.id !== groupBId);
  const b = groups.findIndex((g) => groupBId ? g.id === groupBId : g.id !== groups[a]?.id);
  if (a < 0 && groupAId) {
    return { error: `Two-sample test group ${JSON.stringify(groupAId)} is not in this table` };
  }
  if (b < 0 && groupBId) {
    return { error: `Two-sample test group ${JSON.stringify(groupBId)} is not in this table` };
  }
  if (a < 0 || b < 0) return { error: 'Two-sample test requires at least two groups' };
  if (a === b) return { error: 'Two-sample test requires two distinct groups' };
  const duplicate = groups.find((g, i) =>
    i !== a && i !== b && (g.id === groups[a]!.id || g.id === groups[b]!.id),
  );
  if (duplicate) return { error: `Two-sample test group ${JSON.stringify(duplicate.id)} is ambiguous` };
  return { a, b };
}

function selectTwoGroups<T extends { id: string }>(
  groups: readonly T[],
  spec: TwoSampleTestSpec,
): [T, T] {
  const pair = resolveTwoSampleGroupIndices(groups, spec);
  if ('error' in pair) throw new Error(pair.error);
  return [groups[pair.a]!, groups[pair.b]!];
}

function pairedColumns(table: DataTable) {
  switch (table.kind) {
    case 'column':
    case 'multiple_variables': {
      const columns = table.kind === 'column'
        ? table.columns
        : table.columns.filter((c) => c.kind === 'numeric');
      return columns.map(({ id, name, values }) => ({ id, name, subcolumns: [values] }));
    }
    case 'xy':
    case 'grouped': {
      const groups = table.kind === 'xy' ? table.series : table.groups;
      // For summaries, only the mean is an observation.
      return table.subcolumnFormat === 'replicates'
        ? groups
        : groups.map(({ id, name, subcolumns }) => ({ id, name, subcolumns: subcolumns.slice(0, 1) }));
    }
    case 'nested':
      throw new Error('Paired tests require matched rows. Nested tables do not define pairs across groups.');
    default:
      return undefined;
  }
}

function extractTwoSampleGroups(
  table: DataTable,
  spec: TwoSampleTestSpec,
): [NamedNumericGroup, NamedNumericGroup] {
  const isPaired =
    spec.method === 'paired_t' ||
    spec.method === 'ratio_paired_t' ||
    spec.method === 'wilcoxon_signed_rank';
  const groups = isPaired ? pairedColumns(table) : undefined;
  if (!groups) return selectTwoGroups(extractNamedNumericGroups(table), spec);

  // Match original coordinates before compacting. A gap in just one group must
  // never shift later rows or pull a value from the next replicate.
  const [a, b] = selectTwoGroups(groups, spec);
  const nCols = Math.min(a.subcolumns.length, b.subcolumns.length);
  const valuesA: number[] = [];
  const valuesB: number[] = [];
  for (let sub = 0; sub < nCols; sub++) {
    const colA = a.subcolumns[sub]!;
    const colB = b.subcolumns[sub]!;
    const nRows = Math.min(colA.length, colB.length);
    for (let r = 0; r < nRows; r++) {
      const va = colA[r];
      const vb = colB[r];
      if (typeof va !== 'number' || !Number.isFinite(va)) continue;
      if (typeof vb !== 'number' || !Number.isFinite(vb)) continue;
      if (isCellExcluded(table, { columnId: a.id, subcolumnIndex: sub, rowIndex: r })) continue;
      if (isCellExcluded(table, { columnId: b.id, subcolumnIndex: sub, rowIndex: r })) continue;
      if (table.kind === 'xy' && isCellExcluded(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r })) {
        continue;
      }
      valuesA.push(va);
      valuesB.push(vb);
    }
  }
  return [
    { id: a.id, name: a.name, values: valuesA },
    { id: b.id, name: b.name, values: valuesB },
  ];
}

function evaluateTwoSampleSpec(table: DataTable, spec: TwoSampleTestSpec): AnalysisResult {
  const [gA, gB] = extractTwoSampleGroups(table, spec);
  const opts = {
    alpha: spec.alpha,
    tail: spec.tail,
    groupAId: gA.id,
    groupAName: gA.name,
    groupBId: gB.id,
    groupBName: gB.name,
  };

  switch (spec.method) {
    case 'student_t':
      return studentTTest(gA.values, gB.values, opts);
    case 'welch_t':
      return welchTTest(gA.values, gB.values, opts);
    case 'paired_t':
      return pairedTTest(gA.values, gB.values, opts);
    case 'ratio_paired_t':
      return ratioPairedTTest(gA.values, gB.values, opts);
    case 'mann_whitney':
      return mannWhitneyU(gA.values, gB.values, {
        ...opts,
        continuityCorrection: spec.continuityCorrection,
      });
    case 'wilcoxon_signed_rank':
      return wilcoxonSignedRank(gA.values, gB.values, {
        ...opts,
        continuityCorrection: spec.continuityCorrection,
        zeroHandling: spec.zeroHandling,
      });
  }
}

function evaluateOneWayAnovaSpec(table: DataTable, spec: OneWayAnovaSpec): AnalysisResult {
  if (spec.method === 'rm_one_way' || spec.method === 'friedman') {
    if (table.kind !== 'column') {
      throw new Error(`1-way RM / Friedman requires a Column table (got "${table.kind}")`);
    }
    const { matrix, colIds, colNames } = extractAlignedRowMatrix(table, spec.columnIds);
    if (spec.method === 'friedman') {
      return friedmanTest(matrix, {
        alpha: spec.alpha,
        conditionIds: colIds,
        conditionNames: colNames,
        postHoc: spec.postHoc,
      });
    }
    return rmOneWayAnova(matrix, {
      alpha: spec.alpha,
      sphericityCorrection: spec.sphericityCorrection,
      conditionIds: colIds,
      conditionNames: colNames,
      postHoc: spec.postHoc,
    });
  }

  const groups = extractNamedNumericGroups(table, spec.columnIds);
  const opts = { alpha: spec.alpha, postHoc: spec.postHoc };
  switch (spec.method) {
    case 'ordinary':
      return oneWayAnova(groups, opts);
    case 'welch':
      return welchOneWayAnova(groups, opts);
    case 'brown_forsythe':
      return brownForsytheOneWayAnova(groups, opts);
    case 'kruskal_wallis':
      return kruskalWallis(groups, opts);
  }
}

function contrSumRow(levelIdx: number, nLevels: number): Float64Array {
  const row = new Float64Array(nLevels - 1);
  if (levelIdx < nLevels - 1) {
    row[levelIdx] = 1;
  } else {
    row.fill(-1);
  }
  return row;
}

function dropMatrixColumns(m: Matrix, dropCols: ReadonlySet<number>): Matrix {
  const keepCols: number[] = [];
  for (let c = 0; c < m.cols; c++) {
    if (!dropCols.has(c)) keepCols.push(c);
  }
  const out = matZeros(m.rows, keepCols.length);
  for (let r = 0; r < m.rows; r++) {
    for (let j = 0; j < keepCols.length; j++) {
      out.data[r * keepCols.length + j] = m.data[r * m.cols + keepCols[j]!]!;
    }
  }
  return out;
}

function resolveTwoWayPostHocSpec(
  spec: PostHocSpec | undefined,
  colIds: readonly string[],
  colIdToName: ReadonlyMap<string, string>,
  rowLabels: readonly string[],
): PostHocSpec | undefined {
  if (!spec) return undefined;
  const ctrl = spec.controlGroupId;
  if (!ctrl) return spec;
  if (colIds.includes(ctrl) || rowLabels.includes(ctrl)) return spec;
  // Backwards-compatible fallback: if caller passed a unique group name instead of group id, resolve to id
  const matchingIds: string[] = [];
  for (const [id, name] of colIdToName.entries()) {
    if (name === ctrl) matchingIds.push(id);
  }
  if (matchingIds.length === 1) {
    return { ...spec, controlGroupId: matchingIds[0]! };
  }
  return spec;
}

function remapPostHocColNames(
  postHoc: PostHocResult | undefined,
  colIdToName: ReadonlyMap<string, string>,
): PostHocResult | undefined {
  if (!postHoc) return undefined;
  const remapCellName = (id: string, fallbackName: string): string => {
    const direct = colIdToName.get(id);
    if (direct !== undefined) return direct;
    const sep = id.indexOf('::');
    if (sep >= 0) {
      const rowPart = id.slice(0, sep);
      const colPart = id.slice(sep + 2);
      const mappedCol = colIdToName.get(colPart);
      if (mappedCol !== undefined) return `${rowPart} / ${mappedCol}`;
    }
    return fallbackName;
  };
  return {
    ...postHoc,
    comparisons: postHoc.comparisons.map((c) => ({
      ...c,
      groupAName: remapCellName(c.groupAId, c.groupAName),
      groupBName: remapCellName(c.groupBId, c.groupBName),
      ...(c.sliceLabel !== undefined
        ? { sliceLabel: colIdToName.get(c.sliceLabel) ?? c.sliceLabel }
        : {}),
    })),
  };
}

function remapTwoWayResultColNames(
  res: TwoWayAnovaResult,
  colIdToName: ReadonlyMap<string, string>,
): TwoWayAnovaResult {
  return {
    ...res,
    cellSummaries: res.cellSummaries.map((cs) => {
      const colName = colIdToName.get(cs.groupId) ?? cs.groupName;
      return {
        ...cs,
        groupName: colName,
        summary: {
          ...cs.summary,
          groupName: `${cs.rowLabel} / ${colName}`,
        },
      };
    }),
    ...(res.postHoc ? { postHoc: remapPostHocColNames(res.postHoc, colIdToName) } : {}),
  };
}

function computeTwoWayPostHocFromCellStats(
  cellStats: readonly (readonly (GroupStatsInput | null)[])[],
  rowLabels: readonly string[],
  colIds: readonly string[],
  colIdToName: ReadonlyMap<string, string>,
  spec: PostHocSpec,
  alpha: number,
  getErrorTerm: (family: PostHocSpec['family']) => { msError: number; dfError: number },
): PostHocResult | undefined {
  const family = spec.family ?? 'within_rows';
  const effAlpha = spec.alpha ?? alpha;
  const { msError, dfError } = getErrorTerm(family);
  if (!(dfError > 0) || !Number.isFinite(msError)) return undefined;

  const nA = rowLabels.length;
  const nB = colIds.length;

  if (family === 'within_rows') {
    const allComps = [];
    for (let a = 0; a < nA; a++) {
      const rowGroups: GroupStatsInput[] = [];
      for (let b = 0; b < nB; b++) {
        const st = cellStats[a]?.[b];
        if (st && st.n > 0) rowGroups.push(st);
      }
      if (rowGroups.length < 2) continue;
      const rowIds = new Set(rowGroups.map((g) => g.id));
      const hasSelectedPairs =
        spec.selectedPairs !== undefined && spec.selectedPairs.length > 0;
      const sliceSelectedPairs = hasSelectedPairs
        ? spec.selectedPairs!.filter(([gA, gB]) => rowIds.has(gA) && rowIds.has(gB))
        : undefined;
      if (hasSelectedPairs && (!sliceSelectedPairs || sliceSelectedPairs.length === 0)) {
        continue;
      }
      const useVsControl =
        !hasSelectedPairs && (spec.method === 'dunnett' || Boolean(spec.controlGroupId));
      if (useVsControl && spec.controlGroupId && !rowIds.has(spec.controlGroupId)) {
        continue;
      }
      const subFamily = hasSelectedPairs
        ? ('selected_pairs' as const)
        : useVsControl
          ? ('vs_control' as const)
          : ('all_pairs' as const);
      const res = runPostHoc(
        rowGroups,
        {
          ...spec,
          family: subFamily,
          ...(sliceSelectedPairs ? { selectedPairs: sliceSelectedPairs } : {}),
          alpha: effAlpha,
        },
        { msError, dfError, sliceLabel: rowLabels[a]! },
      );
      allComps.push(...res.comparisons);
    }
    return {
      method: spec.method,
      family: 'within_rows',
      alpha: effAlpha,
      comparisons: allComps,
    };
  }

  if (family === 'within_columns') {
    const allComps = [];
    for (let b = 0; b < nB; b++) {
      const colGroups: GroupStatsInput[] = [];
      for (let a = 0; a < nA; a++) {
        const st = cellStats[a]?.[b];
        if (st && st.n > 0) {
          colGroups.push({
            id: rowLabels[a]!,
            name: rowLabels[a]!,
            n: st.n,
            mean: st.mean,
            variance: st.variance,
          });
        }
      }
      if (colGroups.length < 2) continue;
      const colIdsSet = new Set(colGroups.map((g) => g.id));
      const hasSelectedPairs =
        spec.selectedPairs !== undefined && spec.selectedPairs.length > 0;
      const sliceSelectedPairs = hasSelectedPairs
        ? spec.selectedPairs!.filter(([gA, gB]) => colIdsSet.has(gA) && colIdsSet.has(gB))
        : undefined;
      if (hasSelectedPairs && (!sliceSelectedPairs || sliceSelectedPairs.length === 0)) {
        continue;
      }
      const useVsControl =
        !hasSelectedPairs && (spec.method === 'dunnett' || Boolean(spec.controlGroupId));
      if (useVsControl && spec.controlGroupId && !colIdsSet.has(spec.controlGroupId)) {
        continue;
      }
      const colName = colIdToName.get(colIds[b]!) ?? colIds[b]!;
      const subFamily = hasSelectedPairs
        ? ('selected_pairs' as const)
        : useVsControl
          ? ('vs_control' as const)
          : ('all_pairs' as const);
      const res = runPostHoc(
        colGroups,
        {
          ...spec,
          family: subFamily,
          ...(sliceSelectedPairs ? { selectedPairs: sliceSelectedPairs } : {}),
          alpha: effAlpha,
        },
        { msError, dfError, sliceLabel: colName },
      );
      allComps.push(...res.comparisons);
    }
    return {
      method: spec.method,
      family: 'within_columns',
      alpha: effAlpha,
      comparisons: allComps,
    };
  }

  const allCells: GroupStatsInput[] = [];
  for (let a = 0; a < nA; a++) {
    for (let b = 0; b < nB; b++) {
      const st = cellStats[a]?.[b];
      if (st && st.n > 0) {
        const colName = colIdToName.get(colIds[b]!) ?? colIds[b]!;
        allCells.push({
          id: `${rowLabels[a]!}::${colIds[b]!}`,
          name: `${rowLabels[a]!} / ${colName}`,
          n: st.n,
          mean: st.mean,
          variance: st.variance,
        });
      }
    }
  }
  if (allCells.length < 2) {
    return {
      method: spec.method,
      family,
      alpha: effAlpha,
      comparisons: [],
    };
  }
  return runPostHoc(
    allCells,
    { ...spec, alpha: effAlpha },
    { msError, dfError },
  );
}

function satterthwaitePooledError(
  terms: ReadonlyArray<{ ss: number; df: number; ms: number; weight?: number }>,
): { msError: number; dfError: number } {
  const valid = terms.filter((t) => t.df > 0 && Number.isFinite(t.ms) && t.ms >= 0);
  if (valid.length === 0) return { msError: Number.NaN, dfError: 0 };
  if (valid.length === 1) return { msError: valid[0]!.ms, dfError: valid[0]!.df };

  // When all weights are provided (e.g., mixed ANOVA (MS_subj + (W-1)*MS_within) / W), use weighted linear combination
  const hasWeights = valid.every((t) => t.weight !== undefined && t.weight > 0);
  if (hasWeights) {
    let wSum = 0;
    let num = 0;
    let den = 0;
    for (const t of valid) {
      const w = t.weight!;
      wSum += w;
      const wm = w * t.ms;
      num += wm;
      den += (wm * wm) / t.df;
    }
    const msError = wSum > 0 ? num / wSum : Number.NaN;
    const dfError = den > 0 ? (num * num) / den : valid.reduce((a, t) => a + t.df, 0);
    return { msError, dfError };
  }

  let ssTot = 0;
  let dfTot = 0;
  for (const t of valid) {
    ssTot += t.ss;
    dfTot += t.df;
  }
  return { msError: dfTot > 0 ? ssTot / dfTot : Number.NaN, dfError: dfTot };
}

/**
 * Exact Type III (with Type II fallback on missing cells) 2-way ordinary ANOVA
 * evaluated directly from cell summary statistics `(Mean, SD/SEM/CI, N)`.
 */
function evaluateSummaryTwoWayAnovaType3(
  grpTable: GroupedTable,
  spec: TwoWayAnovaSpec,
): TwoWayAnovaResult {
  const alpha = spec.alpha ?? 0.05;
  const confidenceLevel = 1 - alpha;
  const rowLabels = grpTable.rowLabels;
  const colIds = grpTable.groups.map((g) => g.id);
  const colIdToName = new Map(grpTable.groups.map((g) => [g.id, g.name]));
  const rowFactorName = grpTable.rowFactorName ?? 'Row Factor';
  const colFactorName = grpTable.columnFactorName ?? 'Column Factor';
  const nA = rowLabels.length;
  const nB = colIds.length;

  const populatedCells: Array<{ ai: number; bi: number; stats: SummaryCellStats }> = [];
  const cellStatsGrid: (GroupStatsInput | null)[][] = Array.from({ length: nA }, () =>
    Array.from({ length: nB }, () => null),
  );
  const cellSummaries: TwoWayAnovaResult['cellSummaries'] = [];
  let missingCells = 0;
  let totalN = 0;
  let ssRes = 0;

  for (let a = 0; a < nA; a++) {
    for (let b = 0; b < nB; b++) {
      const g = grpTable.groups[b]!;
      const st = extractSummaryCellStats(grpTable, g.id, g.subcolumns.length, a, confidenceLevel);
      if (!st) {
        missingCells++;
        cellSummaries.push({
          rowLabel: rowLabels[a]!,
          groupId: g.id,
          groupName: g.name,
          summary: {
            groupId: `${rowLabels[a]!}::${g.id}`,
            groupName: `${rowLabels[a]!} / ${g.name}`,
            n: 0,
            missing: 1,
            excluded: isCellExcluded(grpTable, { columnId: g.id, subcolumnIndex: 0, rowIndex: a }) ? 1 : 0,
            mean: Number.NaN,
            sd: Number.NaN,
            sem: Number.NaN,
            median: Number.NaN,
            q1: Number.NaN,
            q3: Number.NaN,
            iqr: Number.NaN,
            min: Number.NaN,
            max: Number.NaN,
            ciLower: Number.NaN,
            ciUpper: Number.NaN,
          },
        });
        continue;
      }
      populatedCells.push({ ai: a, bi: b, stats: st });
      totalN += st.n;
      if (st.n > 1) {
        ssRes += (st.n - 1) * st.sd * st.sd;
      }
      cellStatsGrid[a]![b] = {
        id: g.id,
        name: g.name,
        n: st.n,
        mean: st.mean,
        variance: st.sd * st.sd,
      };
      cellSummaries.push({
        rowLabel: rowLabels[a]!,
        groupId: g.id,
        groupName: g.name,
        summary: {
          groupId: `${rowLabels[a]!}::${g.id}`,
          groupName: `${rowLabels[a]!} / ${g.name}`,
          n: st.n,
          missing: 0,
          excluded: 0,
          mean: st.mean,
          sd: st.sd,
          sem: st.sem,
          median: Number.NaN,
          q1: Number.NaN,
          q3: Number.NaN,
          iqr: Number.NaN,
          min: Number.NaN,
          max: Number.NaN,
          ciLower: st.ciLower,
          ciUpper: st.ciUpper,
        },
      });
    }
  }

  const dfAExpected = nA - 1;
  const dfBExpected = nB - 1;
  const dfABExpected = dfAExpected * dfBExpected;
  const pCols = 1 + dfAExpected + dfBExpected + dfABExpected;
  const K = populatedCells.length;

  if (nA < 2 || nB < 2 || K < 2 || totalN <= 2) {
    return {
      kind: 'two_way_anova',
      method: 'ordinary_type3',
      alpha,
      ssType: 'III',
      table: [],
      effects: [],
      cellSummaries,
    };
  }

  // Weighted cell-means design matrix Z = diag(sqrt(n_c)) * X_cell and w = sqrt(n_c) * mean_c
  const Z = matZeros(K, pCols);
  const wVec = new Float64Array(K);
  const aStart = 1;
  const bStart = 1 + dfAExpected;
  const abStart = bStart + dfBExpected;
  const colsA = new Set<number>();
  const colsB = new Set<number>();
  const colsAB = new Set<number>();
  for (let i = 0; i < dfAExpected; i++) colsA.add(aStart + i);
  for (let j = 0; j < dfBExpected; j++) colsB.add(bStart + j);
  for (let k = 0; k < dfABExpected; k++) colsAB.add(abStart + k);

  for (let k = 0; k < K; k++) {
    const cell = populatedCells[k]!;
    const wt = Math.sqrt(cell.stats.n);
    wVec[k] = wt * cell.stats.mean;
    const rowOff = k * pCols;
    Z.data[rowOff] = wt;
    const ca = contrSumRow(cell.ai, nA);
    const cb = contrSumRow(cell.bi, nB);
    for (let i = 0; i < dfAExpected; i++) Z.data[rowOff + aStart + i] = wt * ca[i]!;
    for (let j = 0; j < dfBExpected; j++) Z.data[rowOff + bStart + j] = wt * cb[j]!;
    let abIdx = 0;
    for (let i = 0; i < dfAExpected; i++) {
      for (let j = 0; j < dfBExpected; j++) {
        Z.data[rowOff + abStart + abIdx] = wt * ca[i]! * cb[j]!;
        abIdx++;
      }
    }
  }

  const fullFit = qrSolveLeastSquares(Z, wVec);
  const dfRes = totalN - fullFit.rank;
  if (dfRes < 1) {
    return {
      kind: 'two_way_anova',
      method: 'ordinary_type3',
      alpha,
      ssType: 'III',
      table: [],
      effects: [],
      cellSummaries,
    };
  }
  const msRes = ssRes / dfRes;

  const fitNoAB = qrSolveLeastSquares(dropMatrixColumns(Z, colsAB), wVec);
  const dfAB = Math.max(0, fullFit.rank - fitNoAB.rank);
  const ssAB = dfAB > 0 ? Math.max(0, fitNoAB.rss - fullFit.rss) : 0;
  const msAB = dfAB > 0 ? ssAB / dfAB : Number.NaN;
  const fAB = dfAB > 0 ? (msRes > 0 ? msAB / msRes : msAB === 0 ? 0 : Infinity) : Number.NaN;
  const pAB =
    dfAB > 0 && dfRes > 0
      ? Number.isFinite(fAB)
        ? fSf(fAB, dfAB, dfRes)
        : fAB === Infinity
          ? 0
          : 1
      : Number.NaN;

  const isRankDeficient = fullFit.rank < pCols;

  let dfA: number;
  let ssA: number;
  let dfB: number;
  let ssB: number;

  if (!isRankDeficient) {
    const fitNoA = qrSolveLeastSquares(dropMatrixColumns(Z, colsA), wVec);
    const fitNoB = qrSolveLeastSquares(dropMatrixColumns(Z, colsB), wVec);
    dfA = Math.max(0, fullFit.rank - fitNoA.rank);
    ssA = dfA > 0 ? Math.max(0, fitNoA.rss - fullFit.rss) : 0;
    dfB = Math.max(0, fullFit.rank - fitNoB.rank);
    ssB = dfB > 0 ? Math.max(0, fitNoB.rss - fullFit.rss) : 0;
  } else {
    const fitOnlyB = qrSolveLeastSquares(dropMatrixColumns(Z, new Set([...colsA, ...colsAB])), wVec);
    const fitOnlyA = qrSolveLeastSquares(dropMatrixColumns(Z, new Set([...colsB, ...colsAB])), wVec);
    dfA = Math.max(0, fitNoAB.rank - fitOnlyB.rank);
    ssA = dfA > 0 ? Math.max(0, fitOnlyB.rss - fitNoAB.rss) : 0;
    dfB = Math.max(0, fitNoAB.rank - fitOnlyA.rank);
    ssB = dfB > 0 ? Math.max(0, fitOnlyA.rss - fitNoAB.rss) : 0;
  }

  const msA = dfA > 0 ? ssA / dfA : Number.NaN;
  const fA = dfA > 0 ? (msRes > 0 ? msA / msRes : msA === 0 ? 0 : Infinity) : Number.NaN;
  const pA =
    dfA > 0 && dfRes > 0
      ? Number.isFinite(fA)
        ? fSf(fA, dfA, dfRes)
        : fA === Infinity
          ? 0
          : 1
      : Number.NaN;

  const msB = dfB > 0 ? ssB / dfB : Number.NaN;
  const fB = dfB > 0 ? (msRes > 0 ? msB / msRes : msB === 0 ? 0 : Infinity) : Number.NaN;
  const pB =
    dfB > 0 && dfRes > 0
      ? Number.isFinite(fB)
        ? fSf(fB, dfB, dfRes)
        : fB === Infinity
          ? 0
          : 1
      : Number.NaN;

  const effects: TwoWayAnovaEffect[] = [
    {
      source: 'interaction',
      label: `${rowFactorName} × ${colFactorName}`,
      ss: ssAB,
      df: dfAB,
      ms: msAB,
      f: fAB,
      pValue: pAB,
      partialEtaSquared: dfAB > 0 ? (ssAB + ssRes > 0 ? ssAB / (ssAB + ssRes) : 0) : Number.NaN,
      significant: Number.isFinite(pAB) && pAB < alpha,
      stars: formatSignificanceStars(pAB),
    },
    {
      source: 'row_factor',
      label: rowFactorName,
      ss: ssA,
      df: dfA,
      ms: msA,
      f: fA,
      pValue: pA,
      partialEtaSquared: dfA > 0 ? (ssA + ssRes > 0 ? ssA / (ssA + ssRes) : 0) : Number.NaN,
      significant: Number.isFinite(pA) && pA < alpha,
      stars: formatSignificanceStars(pA),
    },
    {
      source: 'column_factor',
      label: colFactorName,
      ss: ssB,
      df: dfB,
      ms: msB,
      f: fB,
      pValue: pB,
      partialEtaSquared: dfB > 0 ? (ssB + ssRes > 0 ? ssB / (ssB + ssRes) : 0) : Number.NaN,
      significant: Number.isFinite(pB) && pB < alpha,
      stars: formatSignificanceStars(pB),
    },
    {
      source: 'residual',
      label: 'Residual',
      ss: ssRes,
      df: dfRes,
      ms: msRes,
    },
  ];

  const table: AnovaTableRow[] = effects.map((e) => ({
    source: e.label,
    ss: e.ss,
    df: e.df,
    ms: e.ms,
    f: e.f,
    pValue: e.pValue,
  }));

  const resolvedPostHoc = resolveTwoWayPostHocSpec(spec.postHoc, colIds, colIdToName, rowLabels);
  const postHoc = resolvedPostHoc
    ? computeTwoWayPostHocFromCellStats(
        cellStatsGrid,
        rowLabels,
        colIds,
        colIdToName,
        resolvedPostHoc,
        alpha,
        () => ({ msError: msRes, dfError: dfRes }),
      )
    : undefined;

  return {
    kind: 'two_way_anova',
    method: 'ordinary_type3',
    alpha,
    ssType: 'III',
    table,
    effects,
    cellSummaries,
    ...(postHoc ? { postHoc } : {}),
  };
}

function buildCellStatsFromAnovaResult(
  res: TwoWayAnovaResult,
  rowLabels: readonly string[],
  colIds: readonly string[],
  colIdToName: ReadonlyMap<string, string>,
): (GroupStatsInput | null)[][] {
  const nA = rowLabels.length;
  const nB = colIds.length;
  const rowIdx = new Map(rowLabels.map((lbl, i) => [lbl, i]));
  const colIdx = new Map(colIds.map((id, i) => [id, i]));
  const grid: (GroupStatsInput | null)[][] = Array.from({ length: nA }, () =>
    Array.from({ length: nB }, () => null),
  );
  for (const cs of res.cellSummaries) {
    const a = rowIdx.get(cs.rowLabel);
    const b = colIdx.get(cs.groupId);
    if (a === undefined || b === undefined || cs.summary.n <= 0) continue;
    const sd = Number.isFinite(cs.summary.sd) ? cs.summary.sd : 0;
    grid[a]![b] = {
      id: cs.groupId,
      name: colIdToName.get(cs.groupId) ?? cs.groupName,
      n: cs.summary.n,
      mean: cs.summary.mean,
      variance: sd * sd,
    };
  }
  return grid;
}

function evaluateTwoWayAnovaSpec(table: DataTable, spec: TwoWayAnovaSpec): AnalysisResult {
  if (table.kind !== 'grouped') {
    throw new Error(`2-way ANOVA requires a Grouped table (got "${table.kind}")`);
  }
  const grpTable = withDistinctRows(table as GroupedTable);
  const isSummary = isSummarySubcolumnFormat(grpTable);

  if (isSummary) {
    if (spec.method !== 'ordinary_type3') {
      throw new Error(
        `2-way repeated-measures ANOVA (${spec.method}) requires replicate subcolumns (raw subject profiles), not pre-summarized "${grpTable.subcolumnFormat}" data.`,
      );
    }
    return evaluateSummaryTwoWayAnovaType3(grpTable, spec);
  }

  const alpha = spec.alpha ?? 0.05;
  const rowLabels = grpTable.rowLabels;
  const colIds = grpTable.groups.map((g) => g.id);
  const colIdToName = new Map(grpTable.groups.map((g) => [g.id, g.name]));
  const resolvedPostHoc = resolveTwoWayPostHocSpec(spec.postHoc, colIds, colIdToName, rowLabels);

  if (spec.method === 'ordinary_type3') {
    const obs: TwoWayObservation[] = [];
    for (let r = 0; r < rowLabels.length; r++) {
      for (const g of grpTable.groups) {
        for (let sub = 0; sub < g.subcolumns.length; sub++) {
          const v = getEffectiveCellValue(grpTable, {
            columnId: g.id,
            subcolumnIndex: sub,
            rowIndex: r,
          });
          if (typeof v === 'number' && Number.isFinite(v)) {
            obs.push({ y: v, row: rowLabels[r]!, col: g.id });
          }
        }
      }
    }
    const rawRes = twoWayAnovaType3(obs, {
      alpha: spec.alpha,
      rowFactorName: grpTable.rowFactorName,
      colFactorName: grpTable.columnFactorName,
      rowLevels: rowLabels,
      colLevels: colIds,
      postHoc: resolvedPostHoc,
    });
    return remapTwoWayResultColNames(rawRes, colIdToName);
  }

  if (spec.method === 'rm_row') {
    // Each subcolumn within each group is a subject measured repeatedly across all rows
    const subjects: Array<{ subjectId: string; betweenGroup: string; withinValues: number[] }> = [];
    for (const g of grpTable.groups) {
      for (let sub = 0; sub < g.subcolumns.length; sub++) {
        const vals: number[] = [];
        let ok = true;
        for (let r = 0; r < rowLabels.length; r++) {
          const v = getEffectiveCellValue(grpTable, {
            columnId: g.id,
            subcolumnIndex: sub,
            rowIndex: r,
          });
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            ok = false;
            break;
          }
          vals.push(v);
        }
        if (ok) {
          subjects.push({
            subjectId: `${g.id}::S${sub + 1}`,
            betweenGroup: g.id,
            withinValues: vals,
          });
        }
      }
    }
    const rawRes = rmTwoWayMixedAnova({
      subjects,
      betweenLevels: colIds,
      withinLevels: rowLabels,
      method: 'rm_row',
      betweenFactorName: grpTable.columnFactorName,
      withinFactorName: grpTable.rowFactorName,
      sphericityCorrection: spec.sphericityCorrection,
      alpha: spec.alpha,
    });
    let postHoc: PostHocResult | undefined;
    if (resolvedPostHoc && rawRes.effects.length > 0) {
      const subjEff = rawRes.effects.find((e) => e.source === 'subject');
      const residEff = rawRes.effects.find((e) => e.source === 'residual');
      const W = Math.max(1, rowLabels.length);
      const cellStats = buildCellStatsFromAnovaResult(rawRes, rowLabels, colIds, colIdToName);
      postHoc = computeTwoWayPostHocFromCellStats(
        cellStats,
        rowLabels,
        colIds,
        colIdToName,
        resolvedPostHoc,
        alpha,
        (family) => {
          if (family === 'within_columns' && residEff) {
            return { msError: residEff.ms, dfError: residEff.df };
          }
          if (subjEff && residEff) {
            return satterthwaitePooledError([
              { ss: subjEff.ss, df: subjEff.df, ms: subjEff.ms, weight: 1 },
              { ss: residEff.ss, df: residEff.df, ms: residEff.ms, weight: Math.max(1, W - 1) },
            ]);
          }
          return residEff ? { msError: residEff.ms, dfError: residEff.df } : { msError: Number.NaN, dfError: 0 };
        },
      );
    }
    return remapTwoWayResultColNames(
      postHoc ? { ...rawRes, postHoc } : rawRes,
      colIdToName,
    );
  }

  if (spec.method === 'rm_column') {
    // Each subcolumn within each row is a subject measured repeatedly across all columns
    const maxSub = Math.max(0, ...grpTable.groups.map((g) => g.subcolumns.length));
    const subjects: Array<{ subjectId: string; betweenGroup: string; withinValues: number[] }> = [];
    for (let r = 0; r < rowLabels.length; r++) {
      for (let sub = 0; sub < maxSub; sub++) {
        const vals: number[] = [];
        let ok = true;
        for (const g of grpTable.groups) {
          const v = getEffectiveCellValue(grpTable, {
            columnId: g.id,
            subcolumnIndex: sub,
            rowIndex: r,
          });
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            ok = false;
            break;
          }
          vals.push(v);
        }
        if (ok) {
          subjects.push({
            subjectId: `${rowLabels[r]!}::S${sub + 1}`,
            betweenGroup: rowLabels[r]!,
            withinValues: vals,
          });
        }
      }
    }
    const rawRes = rmTwoWayMixedAnova({
      subjects,
      betweenLevels: rowLabels,
      withinLevels: colIds,
      method: 'rm_column',
      betweenFactorName: grpTable.rowFactorName,
      withinFactorName: grpTable.columnFactorName,
      sphericityCorrection: spec.sphericityCorrection,
      alpha: spec.alpha,
    });
    let postHoc: PostHocResult | undefined;
    if (resolvedPostHoc && rawRes.effects.length > 0) {
      const subjEff = rawRes.effects.find((e) => e.source === 'subject');
      const residEff = rawRes.effects.find((e) => e.source === 'residual');
      const W = Math.max(1, colIds.length);
      const cellStats = buildCellStatsFromAnovaResult(rawRes, rowLabels, colIds, colIdToName);
      postHoc = computeTwoWayPostHocFromCellStats(
        cellStats,
        rowLabels,
        colIds,
        colIdToName,
        resolvedPostHoc,
        alpha,
        (family) => {
          if (family === 'within_rows' && residEff) {
            return { msError: residEff.ms, dfError: residEff.df };
          }
          if (subjEff && residEff) {
            return satterthwaitePooledError([
              { ss: subjEff.ss, df: subjEff.df, ms: subjEff.ms, weight: 1 },
              { ss: residEff.ss, df: residEff.df, ms: residEff.ms, weight: Math.max(1, W - 1) },
            ]);
          }
          return residEff ? { msError: residEff.ms, dfError: residEff.df } : { msError: Number.NaN, dfError: 0 };
        },
      );
    }
    return remapTwoWayResultColNames(
      postHoc ? { ...rawRes, postHoc } : rawRes,
      colIdToName,
    );
  }

  // Doubly RM ('rm_both'): each subcolumn index is a subject across every (row, col) cell
  const maxSub = Math.max(0, ...grpTable.groups.map((g) => g.subcolumns.length));
  const subjects: number[][][] = [];
  for (let sub = 0; sub < maxSub; sub++) {
    const tensor: number[][] = [];
    let ok = true;
    for (let r = 0; r < rowLabels.length; r++) {
      const rowVals: number[] = [];
      for (const g of grpTable.groups) {
        const v = getEffectiveCellValue(grpTable, {
          columnId: g.id,
          subcolumnIndex: sub,
          rowIndex: r,
        });
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          ok = false;
          break;
        }
        rowVals.push(v);
      }
      if (!ok) break;
      tensor.push(rowVals);
    }
    if (ok) subjects.push(tensor);
  }
  const rawRes = rmTwoWayBothAnova({
    subjects,
    rowLevels: rowLabels,
    colLevels: colIds,
    rowFactorName: grpTable.rowFactorName,
    colFactorName: grpTable.columnFactorName,
    sphericityCorrection: spec.sphericityCorrection,
    alpha: spec.alpha,
  });
  let postHoc: PostHocResult | undefined;
  if (resolvedPostHoc && rawRes.effects.length > 0) {
    // Table layout from rmTwoWayBothAnova: [inter, errInter, row, errRow, col, errCol, subj]
    const errInter = rawRes.table[1];
    const errRow = rawRes.table[3];
    const errCol = rawRes.table[5];
    const R = Math.max(1, rowLabels.length);
    const C = Math.max(1, colIds.length);
    const cellStats = buildCellStatsFromAnovaResult(rawRes, rowLabels, colIds, colIdToName);
    postHoc = computeTwoWayPostHocFromCellStats(
      cellStats,
      rowLabels,
      colIds,
      colIdToName,
      resolvedPostHoc,
      alpha,
      (family) => {
        if (family === 'within_rows' && errCol && errInter) {
          return satterthwaitePooledError([
            { ss: errCol.ss, df: errCol.df, ms: errCol.ms, weight: 1 },
            { ss: errInter.ss, df: errInter.df, ms: errInter.ms, weight: Math.max(1, R - 1) },
          ]);
        }
        if (family === 'within_columns' && errRow && errInter) {
          return satterthwaitePooledError([
            { ss: errRow.ss, df: errRow.df, ms: errRow.ms, weight: 1 },
            { ss: errInter.ss, df: errInter.df, ms: errInter.ms, weight: Math.max(1, C - 1) },
          ]);
        }
        if (errRow && errCol && errInter) {
          return satterthwaitePooledError([
            { ss: errRow.ss, df: errRow.df, ms: errRow.ms },
            { ss: errCol.ss, df: errCol.df, ms: errCol.ms },
            { ss: errInter.ss, df: errInter.df, ms: errInter.ms },
          ]);
        }
        return errInter ? { msError: errInter.ms, dfError: errInter.df } : { msError: Number.NaN, dfError: 0 };
      },
    );
  }
  return remapTwoWayResultColNames(
    postHoc ? { ...rawRes, postHoc } : rawRes,
    colIdToName,
  );
}

function evaluateRemlMixedSpec(table: DataTable, spec: RemlMixedSpec): AnalysisResult {
  if (spec.design === 'one_way_rm') {
    if (table.kind !== 'column') {
      throw new Error(`1-way RM REML requires a Column table (got "${table.kind}")`);
    }
    const colTable = table as ColumnTable;
    const obs: RemlOneWayObservation[] = [];
    const maxRows = Math.max(0, ...colTable.columns.map((c) => c.values.length));

    // Disambiguate non-unique rowTitles by row index so distinct subjects never collapse
    const titleCounts = new Map<string, number>();
    for (let r = 0; r < maxRows; r++) {
      const rawTitle = colTable.rowTitles?.[r]?.trim();
      if (rawTitle) {
        titleCounts.set(rawTitle, (titleCounts.get(rawTitle) ?? 0) + 1);
      }
    }
    const usedSubjectIds = new Set<string>();

    for (let r = 0; r < maxRows; r++) {
      const rawTitle = colTable.rowTitles?.[r]?.trim();
      let subjId = rawTitle
        ? (titleCounts.get(rawTitle) ?? 0) > 1
          ? `${rawTitle} (#${r + 1})`
          : rawTitle
        : `Subj-${r + 1}`;
      if (usedSubjectIds.has(subjId)) {
        subjId = `${subjId} (#${r + 1})`;
      }
      usedSubjectIds.add(subjId);

      for (const c of colTable.columns) {
        const v = getEffectiveCellValue(colTable, { columnId: c.id, subcolumnIndex: 0, rowIndex: r });
        if (typeof v === 'number' && Number.isFinite(v)) {
          obs.push({ y: v, subject: subjId, condition: c.id });
        }
      }
    }
    return fitRemlOneWayRM(obs, {
      conditionLevels: colTable.columns.map((c) => c.id),
      conditionNames: colTable.columns.map((c) => c.name),
      dfMethod: spec.dfMethod,
      alpha: spec.alpha,
      postHoc: spec.postHoc,
    });
  }

  if (table.kind !== 'grouped') {
    throw new Error(`2-way RM REML requires a Grouped table (got "${table.kind}")`);
  }
  const grpTable = withDistinctRows(table as GroupedTable);
  if (isSummarySubcolumnFormat(grpTable)) {
    throw new Error(
      `REML mixed-effects (${spec.design}) requires replicate subcolumns (raw subject profiles), not pre-summarized "${grpTable.subcolumnFormat}" data.`,
    );
  }

  const colIds = grpTable.groups.map((g) => g.id);
  const colIdToName = new Map(grpTable.groups.map((g) => [g.id, g.name]));
  const resolvedPostHoc = resolveTwoWayPostHocSpec(
    spec.postHoc,
    colIds,
    colIdToName,
    grpTable.rowLabels,
  );

  const obs: RemlTwoWayObservation[] = [];
  for (let r = 0; r < grpTable.rowLabels.length; r++) {
    const rowLabel = grpTable.rowLabels[r]!;
    for (const g of grpTable.groups) {
      for (let sub = 0; sub < g.subcolumns.length; sub++) {
        const v = getEffectiveCellValue(grpTable, {
          columnId: g.id,
          subcolumnIndex: sub,
          rowIndex: r,
        });
        if (typeof v === 'number' && Number.isFinite(v)) {
          const subject =
            spec.design === 'two_way_rm_row'
              ? `${g.id}::S${sub + 1}`
              : spec.design === 'two_way_rm_column'
                ? `${rowLabel}::S${sub + 1}`
                : `S${sub + 1}`;
          obs.push({ y: v, subject, row: rowLabel, col: g.id });
        }
      }
    }
  }
  const rawRes: RemlMixedResult = fitRemlTwoWayRM(obs, {
    design: spec.design,
    rowLevels: grpTable.rowLabels,
    colLevels: colIds,
    rowFactorName: grpTable.rowFactorName,
    colFactorName: grpTable.columnFactorName,
    dfMethod: spec.dfMethod,
    alpha: spec.alpha,
    postHoc: resolvedPostHoc,
  });

  return {
    ...rawRes,
    marginalMeans: rawRes.marginalMeans.map((mm) => {
      const sep = mm.id.indexOf('::');
      if (sep >= 0) {
        const rowPart = mm.id.slice(0, sep);
        const colPart = mm.id.slice(sep + 2);
        const colName = colIdToName.get(colPart);
        if (colName !== undefined) {
          return { ...mm, label: `${rowPart} / ${colName}` };
        }
      }
      return mm;
    }),
    ...(rawRes.postHoc ? { postHoc: remapPostHocColNames(rawRes.postHoc, colIdToName) } : {}),
  };
}

function evaluateNestedSpec(
  table: DataTable,
  method: 'nested_t' | 'nested_one_way_anova',
  alpha?: number,
  postHoc?: import('../schema/types.js').PostHocSpec,
): AnalysisResult {
  if (table.kind !== 'nested') {
    throw new Error(`Nested model requires a Nested table (got "${table.kind}")`);
  }
  const nst = table as NestedTable;
  const groups: NestedGroupInput[] = nst.groups.map((g) => ({
    id: g.id,
    name: g.name,
    replicates: g.replicates.map((rep, repIdx) => ({
      id: rep.id,
      name: rep.name,
      batchId: rep.batchId,
      values: rep.values.map((_, rowIdx) => {
        const v = getEffectiveCellValue(nst, {
          columnId: g.id,
          subcolumnIndex: repIdx,
          rowIndex: rowIdx,
        });
        return typeof v === 'number' && Number.isFinite(v) ? v : null;
      }),
    })),
  }));
  return fitNestedModel(groups, method, { alpha, postHoc });
}

function evaluateContingencySpec(table: DataTable, spec: ContingencyAnalysisSpec): AnalysisResult {
  if (table.kind !== 'contingency') {
    throw new Error(`Contingency analysis requires a Contingency table (got "${table.kind}")`);
  }
  const ct = table as ContingencyTable;
  const nRows = Math.max(ct.rowLabels.length, ...ct.columns.map((c) => c.counts.length));
  const rawMatrix: number[][] = [];
  for (let r = 0; r < nRows; r++) {
    const row: number[] = [];
    for (const c of ct.columns) {
      const v = getEffectiveCellValue(ct, { columnId: c.id, subcolumnIndex: 0, rowIndex: r });
      row.push(typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
    }
    rawMatrix.push(row);
  }

  // Drop all-zero (fully excluded/empty) rows and columns so chi-square avoids 0/0 NaN
  // and effective 2x2 tables retain exact Fisher/Chi-square effectSizes.
  const keptRows: number[] = [];
  for (let r = 0; r < rawMatrix.length; r++) {
    if (rawMatrix[r]!.some((v) => v > 0)) keptRows.push(r);
  }
  const nCols = ct.columns.length;
  const keptCols: number[] = [];
  for (let c = 0; c < nCols; c++) {
    if (keptRows.some((r) => rawMatrix[r]![c]! > 0)) keptCols.push(c);
  }
  const matrix =
    keptRows.length > 0 && keptCols.length > 0
      ? keptRows.map((r) => keptCols.map((c) => rawMatrix[r]![c]!))
      : rawMatrix;

  return runContingencyAnalysis(matrix, {
    method: spec.method,
    yatesCorrection: spec.yatesCorrection,
    ciMethod: spec.ciMethod,
    alpha: spec.alpha,
  });
}

function evaluateSurvivalSpec(table: DataTable, spec: SurvivalAnalysisSpec): AnalysisResult {
  if (table.kind !== 'survival') {
    throw new Error(`Survival analysis requires a Survival table (got "${table.kind}")`);
  }
  const st = table as SurvivalTable;
  const arms: SurvivalArmInput[] = st.arms.map((arm) => {
    const times: number[] = [];
    const status: (0 | 1)[] = [];
    const len = Math.min(arm.times.length, arm.status.length);
    for (let r = 0; r < len; r++) {
      const tEff = getEffectiveCellValue(st, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r });
      const sEff = getEffectiveCellValue(st, { columnId: arm.id, subcolumnIndex: 1, rowIndex: r });
      if (typeof tEff === 'number' && Number.isFinite(tEff) && (sEff === 0 || sEff === 1)) {
        times.push(tEff);
        status.push(sEff);
      }
    }
    return { id: arm.id, name: arm.name, times, status };
  });
  return runSurvivalAnalysis(arms, {
    comparisonTest: spec.comparisonTest,
    ciType: spec.ciType,
    alpha: spec.alpha,
    riskTableTimes: spec.riskTableTimes,
    trendScores: spec.trendScores,
  });
}

function evaluateRocSpec(table: DataTable, spec: RocAnalysisSpec): AnalysisResult {
  const groups = extractNamedNumericGroups(table);
  const byId = new Map(groups.map((g) => [g.id, g]));

  const curveInputs: Array<{ id: string; name: string; controls: number[]; cases: number[] }> = [];
  if (spec.curves && spec.curves.length > 0) {
    for (const target of spec.curves) {
      const ctrl = byId.get(target.controlColumnId);
      const cas = byId.get(target.caseColumnId);
      if (ctrl && cas) {
        curveInputs.push({
          id: target.id,
          name: target.name,
          controls: Array.from(ctrl.values as ArrayLike<number>),
          cases: Array.from(cas.values as ArrayLike<number>),
        });
      }
    }
  } else {
    const ctrl = spec.controlColumnId ? byId.get(spec.controlColumnId) : groups[0];
    const cas = spec.caseColumnId
      ? byId.get(spec.caseColumnId)
      : groups.find((g) => g.id !== ctrl?.id);
    if (ctrl && cas) {
      curveInputs.push({
        id: `${ctrl.id}_vs_${cas.id}`,
        name: `${cas.name} vs ${ctrl.name}`,
        controls: Array.from(ctrl.values as ArrayLike<number>),
        cases: Array.from(cas.values as ArrayLike<number>),
      });
    }
  }

  if (curveInputs.length === 0) {
    throw new Error('ROC analysis requires at least one control and case column pair');
  }

  return runRocAnalysis(curveInputs, {
    seMethod: spec.seMethod,
    direction: spec.direction,
    alpha: spec.alpha,
  });
}

function extractAlignedNumericVariables(
  table: DataTable,
  columnIds?: readonly string[],
): {
  readonly variables: NamedVariableColumn[];
  readonly sampleLabels: string[];
  readonly sampleGroups?: (string | null)[];
} {
  const filter = columnIds && columnIds.length > 0 ? new Set(columnIds) : null;

  if (table.kind === 'multiple_variables') {
    const numCols = table.columns.filter(
      (c) => c.kind === 'numeric' && (!filter || filter.has(c.id)),
    );
    const nRows = Math.max(0, ...table.columns.map((c) => c.values.length));
    const variables: NamedVariableColumn[] = numCols.map((c) => {
      const values: (number | null)[] = [];
      for (let r = 0; r < nRows; r++) {
        const v = getEffectiveCellValue(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r });
        values.push(typeof v === 'number' && Number.isFinite(v) ? v : null);
      }
      return { id: c.id, name: c.name, values };
    });
    const idCol = table.columns.find((c) => c.kind === 'id');
    const sampleLabels = Array.from({ length: nRows }, (_, r) => {
      const raw = idCol?.values[r] ?? table.rowTitles?.[r];
      return raw !== null && raw !== undefined && String(raw).length > 0
        ? String(raw)
        : `Sample ${r + 1}`;
    });
    return { variables, sampleLabels };
  }

  if (table.kind === 'column') {
    const cols = table.columns.filter((c) => !filter || filter.has(c.id));
    const nRows = Math.max(0, ...cols.map((c) => c.values.length));
    const variables: NamedVariableColumn[] = cols.map((c) => {
      const values: (number | null)[] = [];
      for (let r = 0; r < nRows; r++) {
        const v = getEffectiveCellValue(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r });
        values.push(typeof v === 'number' && Number.isFinite(v) ? v : null);
      }
      return { id: c.id, name: c.name, values };
    });
    const sampleLabels = Array.from(
      { length: nRows },
      (_, r) => table.rowTitles?.[r] || `Sample ${r + 1}`,
    );
    return { variables, sampleLabels };
  }

  if (table.kind === 'xy') {
    const isSummary = isSummarySubcolumnFormat(table);
    const nRows = Math.max(
      table.xValues.length,
      ...table.series.flatMap((s) => s.subcolumns.map((sc) => sc.length)),
    );
    const maxSub = isSummary
      ? 1
      : Math.max(1, ...table.series.map((s) => s.subcolumns.length));
    const variables: NamedVariableColumn[] = [];
    const sampleLabels: string[] = [];

    for (let r = 0; r < nRows; r++) {
      const rowLabel = table.rowTitles?.[r] || `Row ${r + 1}`;
      for (let sub = 0; sub < maxSub; sub++) {
        sampleLabels.push(maxSub > 1 ? `${rowLabel} (Rep ${sub + 1})` : rowLabel);
      }
    }

    if (!filter || filter.has('__x__')) {
      const xVals: (number | null)[] = [];
      for (let r = 0; r < nRows; r++) {
        const xv = getEffectiveCellValue(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
        const val = typeof xv === 'number' && Number.isFinite(xv) ? xv : null;
        for (let sub = 0; sub < maxSub; sub++) {
          xVals.push(val);
        }
      }
      variables.push({
        id: '__x__',
        name: table.xTitle || 'X',
        values: xVals,
      });
    }

    for (const s of table.series) {
      if (filter && !filter.has(s.id)) continue;
      const vals: (number | null)[] = [];
      for (let r = 0; r < nRows; r++) {
        const xExcluded = isCellExcluded(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
        for (let sub = 0; sub < maxSub; sub++) {
          if (xExcluded) {
            vals.push(null);
            continue;
          }
          if (isSummary) {
            const st = extractSummaryCellStats(table, s.id, s.subcolumns.length, r);
            vals.push(st ? st.mean : null);
          } else {
            const v = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: sub, rowIndex: r });
            vals.push(typeof v === 'number' && Number.isFinite(v) ? v : null);
          }
        }
      }
      variables.push({ id: s.id, name: s.name, values: vals });
    }
    return { variables, sampleLabels };
  }

  if (table.kind === 'grouped') {
    const isSummary = isSummarySubcolumnFormat(table);
    const groups = table.groups.filter((g) => !filter || filter.has(g.id));
    const nRows = Math.max(
      table.rowLabels.length,
      ...groups.flatMap((g) => g.subcolumns.map((sc) => sc.length)),
    );
    const maxSub = isSummary
      ? 1
      : Math.max(1, ...groups.map((g) => g.subcolumns.length));
    const sampleLabels: string[] = [];
    for (let r = 0; r < nRows; r++) {
      const rowLabel = table.rowLabels[r] || table.rowTitles?.[r] || `Row ${r + 1}`;
      for (let sub = 0; sub < maxSub; sub++) {
        sampleLabels.push(maxSub > 1 ? `${rowLabel} (Rep ${sub + 1})` : rowLabel);
      }
    }
    const variables: NamedVariableColumn[] = groups.map((g) => {
      const values: (number | null)[] = [];
      for (let r = 0; r < nRows; r++) {
        for (let sub = 0; sub < maxSub; sub++) {
          if (isSummary) {
            const st = extractSummaryCellStats(table, g.id, g.subcolumns.length, r);
            values.push(st ? st.mean : null);
          } else {
            const v = getEffectiveCellValue(table, { columnId: g.id, subcolumnIndex: sub, rowIndex: r });
            values.push(typeof v === 'number' && Number.isFinite(v) ? v : null);
          }
        }
      }
      return { id: g.id, name: g.name, values };
    });
    return { variables, sampleLabels };
  }

  if (table.kind === 'nested') {
    const groups = table.groups.filter((g) => !filter || filter.has(g.id));
    const maxReps = Math.max(0, ...groups.map((g) => g.replicates.length));
    const sampleLabels: string[] = [];
    const perGroupVals: (number | null)[][] = groups.map(() => []);

    for (let repIdx = 0; repIdx < maxReps; repIdx++) {
      const maxRows = Math.max(0, ...groups.map((g) => g.replicates[repIdx]?.values.length ?? 0));
      for (let r = 0; r < maxRows; r++) {
        sampleLabels.push(`Rep ${repIdx + 1} / Row ${r + 1}`);
        for (let gIdx = 0; gIdx < groups.length; gIdx++) {
          const g = groups[gIdx]!;
          if (repIdx >= g.replicates.length) {
            perGroupVals[gIdx]!.push(null);
          } else {
            const v = getEffectiveCellValue(table, {
              columnId: g.id,
              subcolumnIndex: repIdx,
              rowIndex: r,
            });
            perGroupVals[gIdx]!.push(typeof v === 'number' && Number.isFinite(v) ? v : null);
          }
        }
      }
    }

    const variables: NamedVariableColumn[] = groups.map((g, gIdx) => ({
      id: g.id,
      name: g.name,
      values: perGroupVals[gIdx]!,
    }));
    return { variables, sampleLabels };
  }

  const fallback = extractNamedNumericGroups(table, columnIds);
  const maxLen = Math.max(0, ...fallback.map((g) => g.values.length));
  return {
    variables: fallback.map((g) => ({ id: g.id, name: g.name, values: g.values })),
    sampleLabels: Array.from({ length: maxLen }, (_, r) => `Sample ${r + 1}`),
  };
}

interface CoordinateNumericEntry {
  readonly value: number;
  readonly rowIndex: number;
  readonly subcolumnIndex: number;
}

interface CoordinateNumericGroup {
  readonly id: string;
  readonly name: string;
  readonly entries: CoordinateNumericEntry[];
}

function extractCoordinateNumericGroups(
  table: DataTable,
  columnIds?: readonly string[],
): CoordinateNumericGroup[] {
  const filter = columnIds && columnIds.length > 0 ? new Set(columnIds) : null;

  switch (table.kind) {
    case 'column':
      return table.columns
        .filter((c) => !filter || filter.has(c.id))
        .map((c) => {
          const entries: CoordinateNumericEntry[] = [];
          for (let r = 0; r < c.values.length; r++) {
            const eff = getEffectiveCellValue(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r });
            if (typeof eff === 'number' && Number.isFinite(eff)) {
              entries.push({ value: eff, rowIndex: r, subcolumnIndex: 0 });
            }
          }
          return { id: c.id, name: c.name, entries };
        });

    case 'multiple_variables':
      return table.columns
        .filter((c) => c.kind === 'numeric' && (!filter || filter.has(c.id)))
        .map((c) => {
          const entries: CoordinateNumericEntry[] = [];
          for (let r = 0; r < c.values.length; r++) {
            const eff = getEffectiveCellValue(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r });
            if (typeof eff === 'number' && Number.isFinite(eff)) {
              entries.push({ value: eff, rowIndex: r, subcolumnIndex: 0 });
            }
          }
          return { id: c.id, name: c.name, entries };
        });

    case 'grouped': {
      const isSummary = isSummarySubcolumnFormat(table);
      return table.groups
        .filter((g) => !filter || filter.has(g.id))
        .map((g) => {
          const entries: CoordinateNumericEntry[] = [];
          const maxSub = isSummary ? Math.min(1, g.subcolumns.length) : g.subcolumns.length;
          for (let sub = 0; sub < maxSub; sub++) {
            const sc = g.subcolumns[sub]!;
            for (let r = 0; r < sc.length; r++) {
              const eff = getEffectiveCellValue(table, { columnId: g.id, subcolumnIndex: sub, rowIndex: r });
              if (typeof eff === 'number' && Number.isFinite(eff)) {
                entries.push({ value: eff, rowIndex: r, subcolumnIndex: sub });
              }
            }
          }
          return { id: g.id, name: g.name, entries };
        });
    }

    case 'xy': {
      const isSummary = isSummarySubcolumnFormat(table);
      return table.series
        .filter((s) => !filter || filter.has(s.id))
        .map((s) => {
          const entries: CoordinateNumericEntry[] = [];
          const maxSub = isSummary ? Math.min(1, s.subcolumns.length) : s.subcolumns.length;
          for (let sub = 0; sub < maxSub; sub++) {
            const sc = s.subcolumns[sub]!;
            for (let r = 0; r < sc.length; r++) {
              if (isCellExcluded(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r })) {
                continue;
              }
              const eff = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: sub, rowIndex: r });
              if (typeof eff === 'number' && Number.isFinite(eff)) {
                entries.push({ value: eff, rowIndex: r, subcolumnIndex: sub });
              }
            }
          }
          return { id: s.id, name: s.name, entries };
        });
    }

    case 'nested':
      return table.groups
        .filter((g) => !filter || filter.has(g.id))
        .map((g) => {
          const entries: CoordinateNumericEntry[] = [];
          for (let repIdx = 0; repIdx < g.replicates.length; repIdx++) {
            const rep = g.replicates[repIdx]!;
            for (let r = 0; r < rep.values.length; r++) {
              const eff = getEffectiveCellValue(table, {
                columnId: g.id,
                subcolumnIndex: repIdx,
                rowIndex: r,
              });
              if (typeof eff === 'number' && Number.isFinite(eff)) {
                entries.push({ value: eff, rowIndex: r, subcolumnIndex: repIdx });
              }
            }
          }
          return { id: g.id, name: g.name, entries };
        });

    case 'parts_of_whole': {
      const entries: CoordinateNumericEntry[] = [];
      for (let r = 0; r < table.slices.length; r++) {
        const slice = table.slices[r]!;
        if (filter && !filter.has(slice.id) && !filter.has('values') && !filter.has('slices')) {
          continue;
        }
        const eff = getEffectiveCellValue(table, { columnId: 'values', subcolumnIndex: 0, rowIndex: r });
        if (typeof eff === 'number' && Number.isFinite(eff)) {
          entries.push({ value: eff, rowIndex: r, subcolumnIndex: 0 });
        }
      }
      return [{ id: 'values', name: table.valueTitle || table.name || 'Values', entries }];
    }

    default:
      return [];
  }
}

function evaluateOutliersSpec(
  table: DataTable,
  spec: OutliersAnalysisSpec,
): OutliersAnalysisResult {
  const method = spec.method;
  const qPercent = spec.qPercent ?? 1.0;
  const alpha = spec.alpha ?? 0.05;
  const groups = extractCoordinateNumericGroups(table, spec.columnIds);

  const perGroup: OutliersGroupResult[] = groups.map((g) => {
    const arr = Float64Array.from(g.entries.map((e) => e.value));

    if (method === 'rout') {
      const res = routOutliers(arr, qPercent);
      return {
        groupId: g.id,
        groupName: g.name,
        n: arr.length,
        robustMean: res.location,
        rsdr: res.rsdr,
        detected: res.points.map((pt) => {
          const coord = g.entries[pt.index]!;
          return {
            rowIndex: coord.rowIndex,
            subcolumnIndex: coord.subcolumnIndex,
            value: pt.value,
            score: pt.tScore,
            pValue: pt.pValue,
            qValue: pt.qValue,
            flagged: pt.flagged,
          };
        }),
      };
    }

    const res = grubbsTest(arr, alpha);
    const detected: OutliersGroupResult['detected'] = [];
    if (res.outlierIndex >= 0) {
      const coord = g.entries[res.outlierIndex]!;
      detected.push({
        rowIndex: coord.rowIndex,
        subcolumnIndex: coord.subcolumnIndex,
        value: res.outlierValue,
        score: res.g,
        pValue: res.pValue,
        flagged: res.isOutlier,
      });
    }
    return {
      groupId: g.id,
      groupName: g.name,
      n: arr.length,
      detected,
    };
  });

  return {
    kind: 'outliers',
    method,
    qPercent: method === 'rout' ? qPercent : undefined,
    alpha: method === 'grubbs' ? alpha : undefined,
    perGroup,
  };
}

function evaluateCorrelationSpec(table: DataTable, spec: CorrelationAnalysisSpec): AnalysisResult {
  const { variables } = extractAlignedNumericVariables(table, spec.columnIds);
  return correlationMatrix(variables, {
    method: spec.method,
    fdrAdjust: spec.fdrAdjust,
    alpha: spec.alpha,
  });
}

function evaluatePcaSpec(table: DataTable, spec: PcaAnalysisSpec): AnalysisResult {
  const { variables, sampleLabels } = extractAlignedNumericVariables(table, spec.columnIds);
  let sampleGroups: (string | null)[] | undefined;
  if (spec.groupColumnId && table.kind === 'multiple_variables') {
    const grpCol = table.columns.find((c) => c.id === spec.groupColumnId);
    if (grpCol) {
      sampleGroups = grpCol.values.map((_, r) => {
        const eff = getEffectiveCellValue(table, {
          columnId: grpCol.id,
          subcolumnIndex: 0,
          rowIndex: r,
        });
        return eff === null ? null : String(eff);
      });
    }
  }
  return runPcaAnalysis(variables, {
    standardize: spec.standardize,
    maxComponents: spec.maxComponents,
    sampleLabels,
    ...(sampleGroups ? { sampleGroups } : {}),
  });
}

/**
 * Evaluate a single AnalysisNode against its resolved source DataTable,
 * automatically attaching a verified `MethodSignature` provenance record.
 */
export function evaluateAnalysisNode(
  node: AnalysisNode,
  sourceTable: DataTable,
): AnalysisResult {
  const spec = node.spec;
  let result: AnalysisResult;
  switch (spec.kind) {
    case 'descriptive':
      result = runDescriptiveAnalysis(extractNamedNumericGroups(sourceTable, spec.columnIds), {
        alpha: spec.alpha,
        ciLevel: spec.ciLevel,
      });
      break;

    case 'assumptions':
      result = runAssumptionsAnalysis(extractNamedNumericGroups(sourceTable, spec.columnIds), {
        alpha: spec.alpha,
        tests: spec.tests,
      });
      break;

    case 'outliers':
      result = evaluateOutliersSpec(sourceTable, spec);
      break;

    case 'one_sample_test':
      result = evaluateOneSampleSpec(sourceTable, spec);
      break;

    case 'two_sample_test':
      result = evaluateTwoSampleSpec(sourceTable, spec);
      break;

    case 'one_way_anova':
      result = evaluateOneWayAnovaSpec(sourceTable, spec);
      break;

    case 'two_way_anova':
      result = evaluateTwoWayAnovaSpec(sourceTable, spec);
      break;

    case 'reml_mixed':
      result = evaluateRemlMixedSpec(sourceTable, spec);
      break;

    case 'nested_model':
      result = evaluateNestedSpec(sourceTable, spec.method, spec.alpha, spec.postHoc);
      break;

    case 'contingency':
      result = evaluateContingencySpec(sourceTable, spec);
      break;

    case 'survival':
      result = evaluateSurvivalSpec(sourceTable, spec);
      break;

    case 'roc':
      result = evaluateRocSpec(sourceTable, spec);
      break;

    case 'correlation':
      result = evaluateCorrelationSpec(sourceTable, spec);
      break;

    case 'pca':
      result = evaluatePcaSpec(sourceTable, spec);
      break;

    case 'nonlinear_regression':
      result = evaluateNonlinearRegressionSpec(sourceTable, spec);
      break;
  }

  return {
    ...result,
    methodSignature: getMethodSignatureForAnalysis(spec, result),
  };
}

// ============================================================================
// Topological Transform Ordering & Dirty-Node Propagation
// ============================================================================

function topologicallySortTransforms(
  transforms: readonly SigCurveWorkspace['transforms'][number][],
): SigCurveWorkspace['transforms'][number][] {
  const byId = new Map(transforms.map((t) => [t.id, t]));
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const ordered: SigCurveWorkspace['transforms'][number][] = [];

  const visit = (id: string): void => {
    const st = state.get(id) ?? 0;
    if (st === 2) return;
    if (st === 1) {
      throw new Error(`Circular dependency detected in TransformNode "${id}"`);
    }
    state.set(id, 1);
    const node = byId.get(id);
    if (node) {
      if (byId.has(node.sourceId)) {
        visit(node.sourceId);
      }
      ordered.push(node);
    }
    state.set(id, 2);
  };

  for (const t of transforms) {
    visit(t.id);
  }
  return ordered;
}

function computeDirtyClosure(
  workspace: SigCurveWorkspace,
  initialDirtyIds: readonly string[],
): Set<string> {
  const dirty = new Set<string>(initialDirtyIds);
  const children = new Map<string, string[]>();

  const addEdge = (parent: string, child: string) => {
    let list = children.get(parent);
    if (!list) {
      list = [];
      children.set(parent, list);
    }
    list.push(child);
  };

  for (const t of workspace.transforms) {
    addEdge(t.sourceId, t.id);
  }
  for (const a of workspace.analyses) {
    addEdge(a.sourceId, a.id);
  }

  const queue = [...initialDirtyIds];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const nexts = children.get(cur);
    if (!nexts) continue;
    for (const nxt of nexts) {
      if (!dirty.has(nxt)) {
        dirty.add(nxt);
        queue.push(nxt);
      }
    }
  }
  return dirty;
}

/**
 * Evaluate the complete reactive DAG of a SigCurveWorkspace.
 *
 * When `options.previousSnapshot` and `options.dirtyNodeIds` are supplied, clean
 * upstream transform tables and downstream analysis results are reused without
 * recomputation; otherwise a full deterministic pass executes.
 */
export function evaluateWorkspace(
  workspace: SigCurveWorkspace,
  options: EvaluateWorkspaceOptions = {},
): WorkspaceEvaluationResult {
  const targetEngineVersion = options.engineVersion ?? SIGCURVE_ENGINE_VERSION;
  const hasIncrementalCache =
    options.previousSnapshot !== undefined &&
    options.dirtyNodeIds !== undefined &&
    options.previousSnapshot.engineVersion === targetEngineVersion;
  const dirtySet = hasIncrementalCache
    ? computeDirtyClosure(workspace, options.dirtyNodeIds!)
    : null;

  const resolvedTables: Record<string, DataTable> = {};
  for (const table of workspace.tables) {
    resolvedTables[table.id] = structuredClone(table);
  }

  const derivedTables: Record<string, DataTable> = {};
  const evaluatedTransformIds: string[] = [];
  const errors: Record<string, string> = {};

  // 1. Evaluate transforms in topological order
  const orderedTransforms = topologicallySortTransforms(workspace.transforms);
  for (const tNode of orderedTransforms) {
    if (
      dirtySet &&
      !dirtySet.has(tNode.id) &&
      options.previousSnapshot?.derivedTables[tNode.id]
    ) {
      const cached = structuredClone(options.previousSnapshot.derivedTables[tNode.id]!);
      derivedTables[tNode.id] = cached;
      resolvedTables[tNode.id] = cached;
      continue;
    }

    const upstream = resolvedTables[tNode.sourceId];
    if (!upstream) {
      errors[tNode.id] = `Missing upstream source "${tNode.sourceId}" for transform "${tNode.name}"`;
      continue;
    }
    try {
      const derived = applyTransformNode(upstream, tNode);
      derivedTables[tNode.id] = derived;
      resolvedTables[tNode.id] = derived;
      evaluatedTransformIds.push(tNode.id);
    } catch (err) {
      errors[tNode.id] = err instanceof Error ? err.message : String(err);
    }
  }

  // 2. Evaluate enabled analyses
  const results: Record<string, AnalysisResult> = {};
  const evaluatedAnalysisIds: string[] = [];
  const skippedAnalysisIds: string[] = [];

  for (const aNode of workspace.analyses) {
    if (!aNode.enabled) continue;

    if (
      dirtySet &&
      !dirtySet.has(aNode.id) &&
      options.previousSnapshot?.results[aNode.id]
    ) {
      const cached = structuredClone(options.previousSnapshot.results[aNode.id]!);
      if (!cached.methodSignature) {
        cached.methodSignature = getMethodSignatureForAnalysis(aNode.spec, cached);
      }
      results[aNode.id] = cached;
      skippedAnalysisIds.push(aNode.id);
      continue;
    }

    const sourceTable = resolvedTables[aNode.sourceId];
    if (!sourceTable) {
      errors[aNode.id] = `Missing upstream source "${aNode.sourceId}" for analysis "${aNode.name}"`;
      continue;
    }

    try {
      results[aNode.id] = evaluateAnalysisNode(aNode, sourceTable);
      evaluatedAnalysisIds.push(aNode.id);
    } catch (err) {
      errors[aNode.id] = err instanceof Error ? err.message : String(err);
    }
  }

  // 3. Evaluate contextual methodological guardrails
  const diagnostics = evaluateGuardrails({
    workspace,
    resolvedTables,
    results,
  });

  // 4. Generate publication-ready Methods paragraphs
  const methodsParagraphs =
    options.generateMethods !== false
      ? generateWorkspaceMethodsSection(workspace, results, resolvedTables, {
          softwareVersion: targetEngineVersion,
        }).perAnalysis
      : undefined;

  const snapshot: ComputedWorkspaceSnapshot = {
    evaluatedAt: options.now ?? new Date().toISOString(),
    engineVersion: targetEngineVersion,
    derivedTables,
    results,
    diagnostics,
    ...(methodsParagraphs ? { methodsParagraphs } : {}),
  };

  return {
    snapshot,
    resolvedTables,
    evaluatedTransformIds,
    evaluatedAnalysisIds,
    skippedAnalysisIds,
    errors,
  };
}
