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
import { tQuantile } from '../math/index.js';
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
  type EquationDefinition,
  type GlobalDatasetInput,
  type NlregParameterConstraint,
  type NlregWeightingMode,
} from '../nlreg/index.js';
import {
  getEffectiveCellValue,
  getEffectiveNumericValues,
  isCellExcluded,
  type AnalysisNode,
  type AnalysisResult,
  type ColumnTable,
  type ComputedWorkspaceSnapshot,
  type ContingencyAnalysisSpec,
  type ContingencyTable,
  type CorrelationAnalysisSpec,
  type DataTable,
  type FittedParameterResult,
  type GroupedTable,
  type NestedTable,
  type NonlinearRegressionResult,
  type NonlinearRegressionSpec,
  type NonlinearResidualPoint,
  type NonlinearSeriesFitResult,
  type OneSampleTestSpec,
  type OneWayAnovaSpec,
  type ParameterConstraint,
  type PcaAnalysisSpec,
  type RemlMixedSpec,
  type RocAnalysisSpec,
  type SigCurveWorkspace,
  type SurvivalAnalysisSpec,
  type SurvivalTable,
  type TwoSampleTestSpec,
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
  kruskalWallis,
  mannWhitneyU,
  oneWayAnova,
  pairedTTest,
  ratioPairedTTest,
  rmOneWayAnova,
  rmTwoWayBothAnova,
  rmTwoWayMixedAnova,
  runAssumptionsAnalysis,
  runContingencyAnalysis,
  runDescriptiveAnalysis,
  runOneSampleTTests,
  runOneSampleWilcoxon,
  runOutliersAnalysis,
  runPcaAnalysis,
  runRocAnalysis,
  runSurvivalAnalysis,
  studentTTest,
  twoWayAnovaType3,
  welchOneWayAnova,
  welchTTest,
  wilcoxonSignedRank,
  type NamedNumericGroup,
  type NamedVariableColumn,
  type NestedGroupInput,
  type RemlOneWayObservation,
  type RemlTwoWayObservation,
  type SurvivalArmInput,
  type TwoWayObservation,
} from '../stats/index.js';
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
          const maxSub = isSummary ? Math.min(1, g.subcolumns.length) : g.subcolumns.length;
          for (let sub = 0; sub < maxSub; sub++) {
            const sc = g.subcolumns[sub]!;
            for (let r = 0; r < sc.length; r++) {
              if (isCellExcluded(table, { columnId: g.id, subcolumnIndex: sub, rowIndex: r })) {
                if (sc[r] !== null && sc[r] !== undefined) excluded++;
                continue;
              }
              const v = sc[r];
              if (typeof v === 'number' && Number.isFinite(v)) values.push(v);
            }
          }
          return { id: g.id, name: g.name, values, excluded };
        });
    }

    case 'nested':
      return table.groups
        .filter((g) => !filter || filter.has(g.id))
        .map((g) => {
          const values: number[] = [];
          let excluded = 0;
          for (let repIdx = 0; repIdx < g.replicates.length; repIdx++) {
            const rep = g.replicates[repIdx]!;
            for (let r = 0; r < rep.values.length; r++) {
              const eff = getEffectiveCellValue(table, {
                columnId: g.id,
                subcolumnIndex: repIdx,
                rowIndex: r,
              });
              if (eff === null && rep.values[r] !== null && rep.values[r] !== undefined) {
                excluded++;
              } else if (typeof eff === 'number' && Number.isFinite(eff)) {
                values.push(eff);
              }
            }
          }
          return { id: g.id, name: g.name, values, excluded };
        });

    case 'xy': {
      const isSummary = table.subcolumnFormat !== 'replicates';
      return table.series
        .filter((s) => !filter || filter.has(s.id))
        .map((s) => {
          const values: number[] = [];
          let excluded = 0;
          const maxSub = isSummary ? Math.min(1, s.subcolumns.length) : s.subcolumns.length;
          for (let sub = 0; sub < maxSub; sub++) {
            const sc = s.subcolumns[sub]!;
            for (let r = 0; r < sc.length; r++) {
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
              }
            }
          }
          return { id: s.id, name: s.name, values, excluded };
        });
    }

    case 'multiple_variables':
      return table.columns
        .filter((c) => c.kind === 'numeric' && (!filter || filter.has(c.id)))
        .map((c) => ({
          id: c.id,
          name: c.name,
          values: getEffectiveNumericValues(table, c.id, 0),
        }));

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

    const isSummary = table.subcolumnFormat !== 'replicates';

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
        const meanVal = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r });
        if (typeof meanVal !== 'number' || !Number.isFinite(meanVal)) continue;

        const errVal = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: 1, rowIndex: r });
        const nVal = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: 2, rowIndex: r });
        const nRep = typeof nVal === 'number' && nVal >= 1 ? nVal : 1;
        let sd = typeof errVal === 'number' && errVal > 0 ? errVal : 1;
        if (table.subcolumnFormat === 'mean_sem_n' && nRep > 1) {
          sd = sd * Math.sqrt(nRep);
        } else if (table.subcolumnFormat === 'mean_ci_n' && nRep > 1) {
          const tCrit = tQuantile(0.5 + 0.5 * confidenceLevel, nRep - 1);
          sd = (sd / Math.max(tCrit, 1e-6)) * Math.sqrt(nRep);
        }

        xs.push(xEff);
        ys.push(meanVal);
        sds.push(sd);
        nReps.push(nRep);
        rowIndices.push(r);
        subcolumnIndices.push(0);
      } else {
        for (let sub = 0; sub < s.subcolumns.length; sub++) {
          const rawY = s.subcolumns[sub]?.[r];
          if (isCellExcluded(table, { columnId: s.id, subcolumnIndex: sub, rowIndex: r })) {
            if (rawY !== null && rawY !== undefined) nExcluded++;
            continue;
          }
          const yEff = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: sub, rowIndex: r });
          if (typeof yEff === 'number' && Number.isFinite(yEff)) {
            xs.push(xEff);
            ys.push(yEff);
            rowIndices.push(r);
            subcolumnIndices.push(sub);
          }
        }
      }
    }

    return {
      id: s.id,
      name: s.name,
      x: xs,
      y: ys,
      ...(isSummary ? { sd: sds, nReplicates: nReps } : {}),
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

  const { nlregConstraints, initialValues, sharedParameters, constraintModeMap } =
    convertSchemaConstraints(spec.constraints);
  const routQFraction =
    spec.routQPercent !== undefined ? spec.routQPercent / 100 : undefined;

  const isGlobalFit = sharedParameters.length > 0 && seriesData.length >= 2;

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
        };
      });

      const derivedMetrics: NonlinearSeriesFitResult['derivedMetrics'] = {};
      for (const [k, v] of Object.entries(dsFit.derivedParameters)) {
        if (Number.isFinite(v)) derivedMetrics[k] = { value: v };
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

      return {
        seriesId: ds.id,
        seriesName: ds.name,
        converged: gFit.converged,
        ambiguous: gFit.ambiguous,
        iterations: gFit.iterations,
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
        return {
          name: p.name,
          value: p.estimate,
          se: Number.isFinite(p.se) ? p.se : null,
          ciLower: pc.lower,
          ciUpper: pc.upper,
          ciStatus: pc.status,
          constraint: mode,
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
      };
    });

    // Derive EC50 / IC50 CIs monotonically from LogEC50 / LogIC50 profile CIs when available
    const paramByName = new Map(parameters.map((p) => [p.name, p]));
    const derivedMetrics: NonNullable<NonlinearSeriesFitResult['derivedMetrics']> = {};
    for (const [k, v] of Object.entries(fit.derivedParameters)) {
      if (!Number.isFinite(v)) continue;
      if (k === 'EC50' && paramByName.has('LogEC50')) {
        const lp = paramByName.get('LogEC50')!;
        derivedMetrics[k] = {
          value: v,
          ciLower: lp.ciLower !== null ? Math.pow(10, lp.ciLower) : null,
          ciUpper: lp.ciUpper !== null ? Math.pow(10, lp.ciUpper) : null,
        };
      } else if (k === 'IC50' && paramByName.has('LogIC50')) {
        const lp = paramByName.get('LogIC50')!;
        derivedMetrics[k] = {
          value: v,
          ciLower: lp.ciLower !== null ? Math.pow(10, lp.ciLower) : null,
          ciUpper: lp.ciUpper !== null ? Math.pow(10, lp.ciUpper) : null,
        };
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
    const xMin = Math.min(...ds.x);
    const xMax = Math.max(...ds.x);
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

    return {
      seriesId: ds.id,
      seriesName: ds.name,
      converged: fit.converged,
      ambiguous: fit.ambiguous || (profileCIs?.hasUnbounded ?? false),
      iterations: fit.iterations,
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

function evaluateTwoWayAnovaSpec(table: DataTable, spec: TwoWayAnovaSpec): AnalysisResult {
  if (table.kind !== 'grouped') {
    throw new Error(`2-way ANOVA requires a Grouped table (got "${table.kind}")`);
  }
  const grpTable = table as GroupedTable;
  const rowLabels = grpTable.rowLabels;
  const colNames = grpTable.groups.map((g) => g.name);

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
            obs.push({ y: v, row: rowLabels[r]!, col: g.name });
          }
        }
      }
    }
    return twoWayAnovaType3(obs, {
      alpha: spec.alpha,
      rowFactorName: grpTable.rowFactorName,
      colFactorName: grpTable.columnFactorName,
      rowLevels: rowLabels,
      colLevels: colNames,
      postHoc: spec.postHoc,
    });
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
            betweenGroup: g.name,
            withinValues: vals,
          });
        }
      }
    }
    return rmTwoWayMixedAnova({
      subjects,
      betweenLevels: colNames,
      withinLevels: rowLabels,
      method: 'rm_row',
      betweenFactorName: grpTable.columnFactorName,
      withinFactorName: grpTable.rowFactorName,
      sphericityCorrection: spec.sphericityCorrection,
      alpha: spec.alpha,
    });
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
    return rmTwoWayMixedAnova({
      subjects,
      betweenLevels: rowLabels,
      withinLevels: colNames,
      method: 'rm_column',
      betweenFactorName: grpTable.rowFactorName,
      withinFactorName: grpTable.columnFactorName,
      sphericityCorrection: spec.sphericityCorrection,
      alpha: spec.alpha,
    });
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
  return rmTwoWayBothAnova({
    subjects,
    rowLevels: rowLabels,
    colLevels: colNames,
    rowFactorName: grpTable.rowFactorName,
    colFactorName: grpTable.columnFactorName,
    sphericityCorrection: spec.sphericityCorrection,
    alpha: spec.alpha,
  });
}

function evaluateRemlMixedSpec(table: DataTable, spec: RemlMixedSpec): AnalysisResult {
  if (spec.design === 'one_way_rm') {
    if (table.kind !== 'column') {
      throw new Error(`1-way RM REML requires a Column table (got "${table.kind}")`);
    }
    const colTable = table as ColumnTable;
    const obs: RemlOneWayObservation[] = [];
    const maxRows = Math.max(0, ...colTable.columns.map((c) => c.values.length));
    for (let r = 0; r < maxRows; r++) {
      const subjId = colTable.rowTitles?.[r] || `Subj-${r + 1}`;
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
  const grpTable = table as GroupedTable;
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
          obs.push({ y: v, subject, row: rowLabel, col: g.name });
        }
      }
    }
  }
  return fitRemlTwoWayRM(obs, {
    design: spec.design,
    rowLevels: grpTable.rowLabels,
    colLevels: grpTable.groups.map((g) => g.name),
    rowFactorName: grpTable.rowFactorName,
    colFactorName: grpTable.columnFactorName,
    dfMethod: spec.dfMethod,
    alpha: spec.alpha,
    postHoc: spec.postHoc,
  });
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
  const matrix: number[][] = [];
  for (let r = 0; r < nRows; r++) {
    const row: number[] = [];
    for (const c of ct.columns) {
      const v = getEffectiveCellValue(ct, { columnId: c.id, subcolumnIndex: 0, rowIndex: r });
      row.push(typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
    }
    matrix.push(row);
  }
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
    const nRows = table.xValues.length;
    const variables: NamedVariableColumn[] = [];
    if (!filter || filter.has('__x__')) {
      variables.push({
        id: '__x__',
        name: table.xTitle || 'X',
        values: Array.from({ length: nRows }, (_, r) => {
          const v = getEffectiveCellValue(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
          return typeof v === 'number' && Number.isFinite(v) ? v : null;
        }),
      });
    }
    for (const s of table.series) {
      if (filter && !filter.has(s.id)) continue;
      variables.push({
        id: s.id,
        name: s.name,
        values: Array.from({ length: nRows }, (_, r) => {
          const v = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r });
          return typeof v === 'number' && Number.isFinite(v) ? v : null;
        }),
      });
    }
    const sampleLabels = Array.from(
      { length: nRows },
      (_, r) => table.rowTitles?.[r] || `Row ${r + 1}`,
    );
    return { variables, sampleLabels };
  }

  const fallback = extractNamedNumericGroups(table, columnIds);
  const maxLen = Math.max(0, ...fallback.map((g) => g.values.length));
  return {
    variables: fallback.map((g) => ({ id: g.id, name: g.name, values: g.values })),
    sampleLabels: Array.from({ length: maxLen }, (_, r) => `Sample ${r + 1}`),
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

    case 'outliers': {
      const groups = extractNamedNumericGroups(sourceTable, spec.columnIds);
      result = runOutliersAnalysis(groups, {
        method: spec.method,
        qPercent: spec.qPercent,
        alpha: spec.alpha,
      });
      break;
    }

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
  const hasIncrementalCache =
    options.previousSnapshot !== undefined && options.dirtyNodeIds !== undefined;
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
          softwareVersion: options.engineVersion ?? '0.2.0',
        }).perAnalysis
      : undefined;

  const snapshot: ComputedWorkspaceSnapshot = {
    evaluatedAt: options.now ?? new Date().toISOString(),
    engineVersion: options.engineVersion ?? '0.2.0',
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
