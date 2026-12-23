import { useEffect, useMemo, useState } from 'react';
import {
  compareModels,
  compileCustomEquation,
  fitGlobalNonlinear,
  fitNonlinear,
  describeTwoSampleDirection,
  generateMethodsParagraph,
  getEffectiveCellValue,
  getEquation,
  getMethodSignatureForAnalysis,
  interpolateUnknowns,
  isCellExcluded,
  listEquations,
  resolveEquation,
  runAssumptionsAnalysis,
  runOutliersAnalysis,
  tQuantile,
  type AnalysisNode,
  type AnalysisResult,
  type AssumptionsAnalysisResult,
  type CellRef,
  type ConfidenceIntervalMethod,
  type DataTable,
  type EquationCategory,
  type EquationDefinition,
  type GlobalDatasetInput,
  type InterpolatedPoint,
  type MethodSignature,
  type NlregParameterConstraint,
  type NlregWeightingMode,
  type NonlinearFitResult,
  type NonlinearRegressionResult,
  type NonlinearRegressionSpec,
  type NonlinearSeriesFitResult,
  type OutliersAnalysisResult,
  type ParameterConstraint,
  type ParameterConstraintMode,
  type ParityStatus,
  type PostHocFamily,
  type PostHocMethod,
  type PostHocResult,
  type RobustLossMode,
  type SignificanceStars,
  type SphericityCorrection,
  type TailDirection,
  type UnifiedModelComparisonResult,
  type WeightingMode,
  type XYTable,
} from '@sigcurve/stat-core';
import { useStudio } from '../store/workspaceStore';
import {
  describeTwoSampleGroupProblem,
  listTwoSampleGroups,
  shownTwoSampleGroupIds,
  TwoSampleGroupPicker,
  type TwoSampleGroupOption,
} from './TwoSampleGroupPicker';
import { copyToClipboard, fmtNum, fmtP, Icon } from './UI';
import {
  ColumnChips,
  ColumnSelect,
  listSelectableColumns,
  minColumnsForSpec,
  pickColumnPair,
  resolveColumnPair,
  type ColumnPair,
  type ColumnSubsetSpec,
} from './modals/AnalyzeAndTableModals';

type AnalysisSubTab = 'results' | 'diagnostics' | 'settings';

interface KpiItem {
  id: string;
  label: string;
  value: string;
  badge?: { text: string; tone?: 'success' | 'accent' | 'warn' | 'error' | 'neutral' };
  sub?: string;
  tone?: 'success' | 'accent' | 'fit' | 'warn' | 'neutral';
  onClick?: () => void;
}

interface DiagnosticGroupEntry {
  id: string;
  name: string;
  values: number[];
  refs: CellRef[];
}

const EQUATION_CATEGORY_LABELS: Record<EquationCategory, string> = {
  dose_response: 'Dose–Response (IC50 / EC50)',
  enzyme_kinetics: 'Enzyme Kinetics',
  receptor_binding: 'Receptor Binding',
  exponential_growth: 'Exponential & Growth',
  peaks: 'Peaks & Bell Curves',
  linear_polynomial: 'Linear & Polynomial',
  custom: 'Custom Equation',
};

const EQUATION_CATEGORY_ORDER: readonly EquationCategory[] = [
  'dose_response',
  'enzyme_kinetics',
  'receptor_binding',
  'exponential_growth',
  'peaks',
  'linear_polynomial',
  'custom',
];

const ANALYSIS_KIND_LABELS: Record<AnalysisNode['spec']['kind'], string> = {
  nonlinear_regression: 'Curve Fitting',
  two_sample_test: '2-Group Comparison',
  one_sample_test: '1-Sample Test',
  one_way_anova: '1-Way ANOVA',
  two_way_anova: '2-Way ANOVA',
  reml_mixed: 'Mixed-Effects (REML)',
  nested_model: 'Nested / SuperPlot',
  survival: 'Survival',
  roc: 'ROC Diagnostic',
  outliers: 'Outlier Scan',
  assumptions: 'Assumptions',
  descriptive: 'Descriptive',
  contingency: 'Contingency',
  correlation: 'Correlation',
  pca: 'PCA (SVD)',
};

function badgeToneClass(tone?: 'success' | 'accent' | 'warn' | 'error' | 'neutral'): string {
  switch (tone) {
    case 'success':
      return 'sc-badge-success';
    case 'accent':
      return 'sc-badge-accent';
    case 'warn':
      return 'sc-badge-warn';
    case 'error':
      return 'sc-badge-error';
    default:
      return '';
  }
}

function fmtDf(v: number | undefined | null): string {
  if (v === undefined || v === null || !Number.isFinite(v)) return '—';
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function SigPill({ significant, stars }: { significant?: boolean; stars?: SignificanceStars }) {
  const label = stars ?? (significant ? '*' : 'ns');
  const isSig = significant ?? (label !== 'ns');
  return (
    <span className={`sc-badge sc-badge-pill ${isSig ? 'sc-badge-success' : ''}`} style={{ fontWeight: 600 }}>
      {label}
    </span>
  );
}

/**
 * Converts a log10 value (e.g., LogIC50 = -7.12) into antilog concentration units.
 * Only applies SI molar prefixes (fM–M) when `xUnits` explicitly declares Molar (M / mol/L);
 * NEVER assumes Molar when `xUnits` is blank (renders clean unitless value instead).
 */
function formatConcentrationFromLog10(log10Val: number, xUnits?: string): string {
  if (!Number.isFinite(log10Val)) return '—';
  const raw = Math.pow(10, log10Val);
  if (!Number.isFinite(raw) || raw <= 0) return '—';
  const strippedUnit = (xUnits ?? '')
    .trim()
    .replace(/^log(?:10|₁₀)?\s*/i, '')
    .replace(/^[([ ]+|[)\]]+$/g, '')
    .trim();
  const lower = strippedUnit.toLowerCase();
  const isMolar = strippedUnit === 'M' || lower === 'mol/l' || lower === 'molar';

  if (isMolar && log10Val <= 1 && log10Val >= -16) {
    if (raw >= 1) return `${fmtNum(raw, 3)} M`;
    if (raw >= 1e-3) return `${fmtNum(raw * 1e3, 3)} mM`;
    if (raw >= 1e-6) return `${fmtNum(raw * 1e6, 3)} µM`;
    if (raw >= 1e-9) return `${fmtNum(raw * 1e9, 3)} nM`;
    if (raw >= 1e-12) return `${fmtNum(raw * 1e12, 3)} pM`;
    return `${fmtNum(raw * 1e15, 3)} fM`;
  }

  return `${fmtNum(raw, 3)}${strippedUnit ? ` ${strippedUnit}` : ''}`;
}

function computeGroupSpreadFromTable(
  table: DataTable | undefined,
  groupId: string,
): { sd: number; sem: number } | null {
  if (!table) return null;
  const vals: number[] = [];
  if (table.kind === 'column') {
    const col = table.columns.find((c) => c.id === groupId);
    if (!col) return null;
    for (let r = 0; r < col.values.length; r++) {
      const eff = getEffectiveCellValue(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r });
      if (typeof eff === 'number' && Number.isFinite(eff)) vals.push(eff);
    }
  } else if (table.kind === 'grouped') {
    const grp = table.groups.find((g) => g.id === groupId);
    if (!grp) return null;
    for (let sc = 0; sc < grp.subcolumns.length; sc++) {
      const arr = grp.subcolumns[sc] ?? [];
      for (let r = 0; r < arr.length; r++) {
        const eff = getEffectiveCellValue(table, { columnId: grp.id, subcolumnIndex: sc, rowIndex: r });
        if (typeof eff === 'number' && Number.isFinite(eff)) vals.push(eff);
      }
    }
  } else if (table.kind === 'nested') {
    const grp = table.groups.find((g) => g.id === groupId);
    if (!grp) return null;
    for (let repIdx = 0; repIdx < grp.replicates.length; repIdx++) {
      const rep = grp.replicates[repIdx]!;
      for (let r = 0; r < rep.values.length; r++) {
        const eff = getEffectiveCellValue(table, { columnId: grp.id, subcolumnIndex: repIdx, rowIndex: r });
        if (typeof eff === 'number' && Number.isFinite(eff)) vals.push(eff);
      }
    }
  } else if (table.kind === 'xy') {
    const ser = table.series.find((sr) => sr.id === groupId);
    if (!ser) return null;
    for (let sc = 0; sc < ser.subcolumns.length; sc++) {
      const arr = ser.subcolumns[sc] ?? [];
      for (let r = 0; r < arr.length; r++) {
        const eff = getEffectiveCellValue(table, { columnId: ser.id, subcolumnIndex: sc, rowIndex: r });
        if (typeof eff === 'number' && Number.isFinite(eff)) vals.push(eff);
      }
    }
  }
  if (vals.length < 2) return null;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const variance = vals.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / (vals.length - 1);
  const sd = Math.sqrt(Math.max(0, variance));
  return { sd, sem: sd / Math.sqrt(vals.length) };
}

function inferConcUnit(xUnits?: string, xTitle?: string): string {
  const cleanedUnits = (xUnits ?? '')
    .trim()
    .replace(/^log(?:10|₁₀)?\s*/i, '')
    .replace(/^[([ ]+|[)\]]+$/g, '')
    .trim();
  if (cleanedUnits && !/^log/i.test(cleanedUnits)) return cleanedUnits;
  if (xTitle) {
    const match = xTitle.match(/\b(pg\/mL|ng\/mL|[µu]g\/mL|mg\/mL|fM|pM|nM|[µu]M|mM|IU\/mL|U\/mL)\b/i);
    if (match) return match[1]!;
  }
  return '';
}

function isLogXCurve(result: NonlinearRegressionResult, sourceTable?: DataTable): boolean {
  if (result.fits.some((f) => f.parameters.some((p) => /^log/i.test(p.name)))) return true;
  if (/log|4pl|5pl|five_pl|asymmetric_5pl/i.test(result.equationId)) return true;
  if (sourceTable?.kind === 'xy' && /\blog\b|log10|log₁₀/i.test(`${sourceTable.xTitle ?? ''} ${sourceTable.xUnits ?? ''}`)) {
    return true;
  }
  return false;
}

function resolveNlregEquation(spec: NonlinearRegressionSpec): EquationDefinition | null {
  if (spec.equationId === 'deming' || spec.equationId === 'passing_bablok') return null;
  try {
    return spec.equationId === 'custom'
      ? compileCustomEquation(spec.customExpression ?? '')
      : resolveEquation(spec.equationId);
  } catch {
    return null;
  }
}

interface ExtractedNlregDataset {
  id: string;
  name: string;
  x: number[];
  y: number[];
  sd?: number[];
  nReplicates?: number[];
}

function extractNlregDatasets(
  sourceTable: DataTable | undefined,
  result: NonlinearRegressionResult,
  spec: NonlinearRegressionSpec,
): ExtractedNlregDataset[] {
  const confidenceLevel = 1 - (spec.alpha ?? 0.05);
  if (sourceTable?.kind === 'xy') {
    const xy: XYTable = sourceTable;
    const filter = spec.seriesIds && spec.seriesIds.length > 0 ? new Set(spec.seriesIds) : null;
    const isSummary = xy.subcolumnFormat !== 'replicates';
    return xy.series
      .filter((s) => !filter || filter.has(s.id))
      .map((s) => {
        const xs: number[] = [];
        const ys: number[] = [];
        const sds: number[] = [];
        const nReps: number[] = [];
        for (let r = 0; r < xy.xValues.length; r++) {
          const xEff = getEffectiveCellValue(xy, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
          if (typeof xEff !== 'number' || !Number.isFinite(xEff)) continue;
          if (isSummary) {
            const meanVal = getEffectiveCellValue(xy, { columnId: s.id, subcolumnIndex: 0, rowIndex: r });
            if (typeof meanVal !== 'number' || !Number.isFinite(meanVal)) continue;
            const isFourColCi =
              xy.subcolumnFormat === 'mean_ci_n' &&
              (xy.subcolumnCount === 4 || s.subcolumns.length >= 4);
            let errVal: unknown;
            let nVal: unknown;
            if (isFourColCi) {
              const ciLo = getEffectiveCellValue(xy, { columnId: s.id, subcolumnIndex: 1, rowIndex: r });
              const ciHi = getEffectiveCellValue(xy, { columnId: s.id, subcolumnIndex: 2, rowIndex: r });
              nVal = getEffectiveCellValue(xy, { columnId: s.id, subcolumnIndex: 3, rowIndex: r });
              if (
                typeof ciLo === 'number' &&
                Number.isFinite(ciLo) &&
                typeof ciHi === 'number' &&
                Number.isFinite(ciHi)
              ) {
                errVal = Math.abs(ciHi - ciLo) / 2;
              }
            } else {
              errVal = getEffectiveCellValue(xy, { columnId: s.id, subcolumnIndex: 1, rowIndex: r });
              nVal = getEffectiveCellValue(xy, { columnId: s.id, subcolumnIndex: 2, rowIndex: r });
            }
            if (typeof nVal === 'number' && nVal <= 0) continue;
            const nRep = typeof nVal === 'number' && nVal >= 1 ? nVal : 1;
            let sd = typeof errVal === 'number' && errVal > 0 ? errVal : 1;
            if (xy.subcolumnFormat === 'mean_sem_n' && nRep > 1) sd *= Math.sqrt(nRep);
            else if (xy.subcolumnFormat === 'mean_ci_n' && nRep > 1) {
              const tc = tQuantile(0.5 + 0.5 * confidenceLevel, nRep - 1);
              sd = (sd / Math.max(tc, 1e-6)) * Math.sqrt(nRep);
            }
            xs.push(xEff);
            ys.push(meanVal);
            sds.push(sd);
            nReps.push(nRep);
          } else {
            for (let sub = 0; sub < s.subcolumns.length; sub++) {
              const yEff = getEffectiveCellValue(xy, { columnId: s.id, subcolumnIndex: sub, rowIndex: r });
              if (typeof yEff === 'number' && Number.isFinite(yEff)) {
                xs.push(xEff);
                ys.push(yEff);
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
        };
      });
  }
  return result.fits.map((f) => ({
    id: f.seriesId,
    name: f.seriesName,
    x: f.residuals.map((r) => r.x),
    y: f.residuals.map((r) => r.yObserved),
  }));
}

function convertSpecConstraints(spec: NonlinearRegressionSpec): {
  nlregConstraints: Record<string, NlregParameterConstraint>;
  initialValues: Record<string, number>;
} {
  const nlregConstraints: Record<string, NlregParameterConstraint> = {};
  const initialValues: Record<string, number> = {};
  if (!spec.constraints) return { nlregConstraints, initialValues };
  for (const [name, c] of Object.entries(spec.constraints)) {
    if (c.initialGuess !== undefined && Number.isFinite(c.initialGuess)) {
      initialValues[name] = c.initialGuess;
    }
    if (c.mode === 'fixed' && c.value !== undefined && Number.isFinite(c.value)) {
      nlregConstraints[name] = { fixed: c.value };
    } else if (c.mode === 'bounded' || c.mode === 'shared') {
      if (c.min !== undefined || c.max !== undefined) {
        nlregConstraints[name] = {
          ...(c.min !== undefined ? { min: c.min } : {}),
          ...(c.max !== undefined ? { max: c.max } : {}),
        };
      }
    }
  }
  return { nlregConstraints, initialValues };
}

function buildFitAdapterForInterpolation(
  fit: NonlinearSeriesFitResult,
  eq: EquationDefinition,
  confidenceLevel: number,
  dataset: ExtractedNlregDataset | undefined,
  spec: NonlinearRegressionSpec,
): NonlinearFitResult | null {
  const paramRecord: Record<string, number> = {};
  for (const p of fit.parameters) {
    paramRecord[p.name] = p.value;
  }
  const freeNames = fit.parameters.filter((p) => p.constraint !== 'fixed').map((p) => p.name);
  if (fit.covarianceMatrix && fit.covarianceMatrix.length === freeNames.length) {
    return {
      equationId: eq.id,
      equationName: eq.name,
      formula: eq.formula,
      converged: fit.converged,
      iterations: fit.iterations,
      stopReason: 'Cached',
      parameters: paramRecord,
      parameterList: fit.parameters.map((p) => ({
        name: p.name,
        estimate: p.value,
        se: p.se ?? Number.NaN,
        waldLower: p.ciLower ?? Number.NaN,
        waldUpper: p.ciUpper ?? Number.NaN,
        tStat: Number.NaN,
        pValue: Number.NaN,
        fixed: p.constraint === 'fixed',
        atBound: 'none',
      })),
      derivedParameters: {},
      freeParameterNames: freeNames,
      covarianceMatrix: fit.covarianceMatrix,
      correlationMatrix: fit.correlationMatrix ?? [],
      maxParameterCorrelation: fit.maxOffDiagCorr ?? 0,
      collinearPairs: [],
      conditionNumber: 1,
      rank: freeNames.length,
      ambiguous: fit.ambiguous,
      n: fit.nPoints,
      nFreeParams: freeNames.length,
      df: fit.df,
      ssWeighted: fit.ssr,
      ssUnweighted: fit.ssr,
      ssTotal: fit.ssr,
      rSquared: fit.rSquared,
      adjustedRSquared: fit.adjustedRSquared,
      syx: fit.syx,
      aic: fit.aicc,
      aicc: fit.aicc,
      bic: fit.aicc,
      weighting: (spec.weighting ?? 'none') as NlregWeightingMode,
      robustLoss: spec.robustLoss ?? 'none',
      confidenceLevel,
      fittedY: fit.residuals.map((r) => r.yPredicted),
      residuals: fit.residuals.map((r) => r.residual),
      weightedResiduals: fit.residuals.map((r) => r.residual),
      weights: fit.residuals.map((r) => r.weight),
      runsTest: {
        nAbove: 0,
        nBelow: 0,
        nRuns: fit.runsTest?.nRuns ?? 0,
        expectedRuns: fit.runsTest?.expectedRuns ?? 0,
        pValue: fit.runsTest?.pValue ?? 1,
        deviationFromModel: fit.runsTest?.deviatesFromModel ?? false,
      },
    };
  }
  if (!dataset || dataset.x.length < 2) return null;
  try {
    const { nlregConstraints, initialValues } = convertSpecConstraints(spec);
    return fitNonlinear(dataset.x, dataset.y, eq, {
      constraints: nlregConstraints,
      initialValues,
      weighting: (spec.weighting ?? 'none') as NlregWeightingMode,
      ...(dataset.sd ? { sd: dataset.sd } : {}),
      ...(dataset.nReplicates ? { nReplicates: dataset.nReplicates } : {}),
      robustLoss: spec.robustLoss ?? 'none',
      confidenceLevel,
    });
  } catch {
    return null;
  }
}

function parseUnknownValues(raw: string): number[] {
  const tokens = raw.split(/[\s,;]+/);
  const nums: number[] = [];
  for (const tok of tokens) {
    const trimmed = tok.trim();
    if (!trimmed) continue;
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) continue;
    const val = Number(trimmed);
    if (Number.isFinite(val)) nums.push(val);
  }
  return nums;
}

function computeMidCurveSample(fit: NonlinearSeriesFitResult | undefined, direction: 'x_from_y' | 'y_from_x'): string {
  if (!fit) return '50, 75, 25';
  const vals =
    direction === 'x_from_y'
      ? fit.curvePoints.length > 0
        ? fit.curvePoints.map((p) => p.y)
        : fit.residuals.map((r) => r.yObserved)
      : fit.curvePoints.length > 0
        ? fit.curvePoints.map((p) => p.x)
        : fit.residuals.map((r) => r.x);
  const finite = vals.filter(Number.isFinite);
  if (finite.length < 2) return direction === 'x_from_y' ? '50, 75, 25' : '-8, -7, -6';
  const lo = Math.min(...finite);
  const hi = Math.max(...finite);
  const span = hi - lo;
  if (!(span > 0)) return String(Number(lo.toPrecision(3)));
  const picks = [lo + 0.5 * span, lo + 0.75 * span, lo + 0.25 * span].map((v) =>
    Math.abs(v) >= 10 ? String(Math.round(v)) : Number(v.toPrecision(3)).toString(),
  );
  return picks.join(', ');
}

function pickDefaultCompareParam(eq: EquationDefinition | null, fit: NonlinearSeriesFitResult | undefined): string {
  const params = eq?.parameters.map((p) => p.name) ?? fit?.parameters.map((p) => p.name) ?? [];
  const fixedSet = new Set(fit?.parameters.filter((p) => p.constraint === 'fixed').map((p) => p.name) ?? []);
  const free = params.filter((name) => !fixedSet.has(name));
  return (
    free.find((name) => /^(log)?(ic50|ec50|ki|kd)$/i.test(name)) ??
    free.find((name) => /^(km|k|halflife|vmax|bmax)$/i.test(name)) ??
    free[0] ??
    '__all__'
  );
}

function extractDiagnosticGroups(table: DataTable | undefined): DiagnosticGroupEntry[] {
  if (!table) return [];
  switch (table.kind) {
    case 'column':
      return table.columns.map((col) => {
        const values: number[] = [];
        const refs: CellRef[] = [];
        col.values.forEach((v, r) => {
          const ref: CellRef = { columnId: col.id, subcolumnIndex: 0, rowIndex: r };
          if (typeof v === 'number' && Number.isFinite(v) && !isCellExcluded(table, ref)) {
            values.push(v);
            refs.push(ref);
          }
        });
        return { id: col.id, name: col.name, values, refs };
      });
    case 'grouped':
      return table.groups.map((grp) => {
        const values: number[] = [];
        const refs: CellRef[] = [];
        grp.subcolumns.forEach((sub, sIdx) => {
          sub.forEach((v, r) => {
            const ref: CellRef = { columnId: grp.id, subcolumnIndex: sIdx, rowIndex: r };
            if (typeof v === 'number' && Number.isFinite(v) && !isCellExcluded(table, ref)) {
              values.push(v);
              refs.push(ref);
            }
          });
        });
        return { id: grp.id, name: grp.name, values, refs };
      });
    case 'nested':
      return table.groups.map((grp) => {
        const values: number[] = [];
        const refs: CellRef[] = [];
        grp.replicates.forEach((rep, bIdx) => {
          rep.values.forEach((v, r) => {
            const ref: CellRef = { columnId: grp.id, subcolumnIndex: bIdx, rowIndex: r };
            if (typeof v === 'number' && Number.isFinite(v) && !isCellExcluded(table, ref)) {
              values.push(v);
              refs.push(ref);
            }
          });
        });
        return { id: grp.id, name: grp.name, values, refs };
      });
    case 'multiple_variables':
      return table.columns
        .filter((c) => c.kind === 'numeric')
        .map((col) => {
          const values: number[] = [];
          const refs: CellRef[] = [];
          col.values.forEach((v, r) => {
            const ref: CellRef = { columnId: col.id, subcolumnIndex: 0, rowIndex: r };
            if (typeof v === 'number' && Number.isFinite(v) && !isCellExcluded(table, ref)) {
              values.push(v);
              refs.push(ref);
            }
          });
          return { id: col.id, name: col.name, values, refs };
        });
    default:
      return [];
  }
}

interface LiveDiagnosticsSummary {
  assumptions: AssumptionsAnalysisResult | null;
  outliers: OutliersAnalysisResult | null;
  groupEntries: DiagnosticGroupEntry[];
  normalityPassed: boolean | null;
  variancePassed: boolean | null;
  flaggedOutlierCount: number;
  activeExclusionCount: number;
  issueCount: number;
}

function summarizeAssumptionBadge(diag: LiveDiagnosticsSummary): {
  statusText: string;
  tone: 'success' | 'warn' | 'neutral';
  sub: string;
} {
  if (diag.normalityPassed === null && diag.variancePassed === null) {
    return {
      statusText: 'Insufficient n',
      tone: 'neutral',
      sub: 'Need ≥ 3 points/group for normality',
    };
  }
  const normOk = diag.normalityPassed !== false;
  const varOk = diag.variancePassed !== false;
  if (normOk && varOk) {
    return {
      statusText: 'Normality OK',
      tone: 'success',
      sub: diag.flaggedOutlierCount > 0 ? `${diag.flaggedOutlierCount} ROUT outlier(s) flagged` : 'Shapiro–Wilk & variance passed',
    };
  }
  const reasons: string[] = [];
  if (!normOk) reasons.push('non-normal');
  if (!varOk) reasons.push('unequal variance');
  return {
    statusText: 'Check Assumptions',
    tone: 'warn',
    sub: `${reasons.join(' · ')} → view Diagnostics`,
  };
}

function PostHocTable({ postHoc }: { postHoc: PostHocResult }) {
  if (postHoc.comparisons.length === 0) return null;
  const hasSlice = postHoc.comparisons.some((c) => c.sliceLabel);
  const sigCount = postHoc.comparisons.filter((c) => c.significant).length;
  return (
    <div className="sc-card">
      <div className="sc-card-head">
        <span className="sc-card-title">
          Post-Hoc Multiple Comparisons · {postHoc.method.replaceAll('_', ' ').toUpperCase()} (α = {postHoc.alpha})
        </span>
        <div className="sc-row" style={{ gap: 6 }}>
          {sigCount > 0 && <span className="sc-badge sc-badge-success">{sigCount} significant</span>}
          <span className="sc-badge">{postHoc.comparisons.length} contrast(s)</span>
        </div>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="sc-stat-table">
          <thead>
            <tr>
              <th>Comparison</th>
              {hasSlice && <th>Slice</th>}
              <th className="num">Mean Diff</th>
              <th className="num">95% CI</th>
              <th className="num">Stat</th>
              <th className="num">Adj. p / q</th>
              <th>Sig.</th>
            </tr>
          </thead>
          <tbody>
            {postHoc.comparisons.map((cmp) => (
              <tr key={cmp.id}>
                <td style={{ fontWeight: cmp.significant ? 600 : 400 }}>
                  {cmp.groupAName} vs. {cmp.groupBName}
                </td>
                {hasSlice && <td>{cmp.sliceLabel ?? '—'}</td>}
                <td className="num">{fmtNum(cmp.meanDiff, 4)}</td>
                <td className="num">
                  {cmp.ciLower !== undefined && cmp.ciUpper !== undefined
                    ? `[${fmtNum(cmp.ciLower, 4)}, ${fmtNum(cmp.ciUpper, 4)}]`
                    : '—'}
                </td>
                <td className="num">
                  {cmp.statisticName} = {fmtNum(cmp.statistic, 3)}
                </td>
                <td className="num" style={{ fontWeight: cmp.significant ? 600 : 400 }}>
                  {fmtP(cmp.adjustedPValue)}
                </td>
                <td>
                  <SigPill significant={cmp.significant} stars={cmp.stars} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function buildHeroKpis(
  result: AnalysisResult,
  sourceTable: DataTable | undefined,
  diag: LiveDiagnosticsSummary,
  selectedFitIndex: number,
  openDiagnostics: () => void,
): KpiItem[] {
  const xUnits =
    sourceTable?.kind === 'xy' ? inferConcUnit(sourceTable.xUnits, sourceTable.xTitle) : undefined;
  const timeUnits = sourceTable?.kind === 'survival' ? sourceTable.timeUnits : undefined;
  const assumptionMeta = summarizeAssumptionBadge(diag);

  switch (result.kind) {
    case 'nonlinear_regression': {
      const fit = result.fits[selectedFitIndex] ?? result.fits[0];
      if (!fit) return [];

      const logPotencyParam = fit.parameters.find((p) => /^(log)?(ic50|ec50|ki|kd)$/i.test(p.name) && /^log/i.test(p.name));
      const linearPotencyParam = fit.parameters.find((p) => /^(ic50|ec50|km|kd|ki|halflife)$/i.test(p.name));
      const hillParam = fit.parameters.find((p) => /hill|slope|h$/i.test(p.name));
      const secondaryParam = hillParam ?? fit.parameters.find((p) => p.name !== logPotencyParam?.name && p.name !== linearPotencyParam?.name);
      const primaryParam = logPotencyParam ?? linearPotencyParam ?? fit.parameters[0];

      const isPrimaryUnbounded =
        primaryParam !== undefined &&
        (primaryParam.ciStatus === 'unbounded' ||
          primaryParam.ciStatus === 'lower_unbounded' ||
          primaryParam.ciStatus === 'upper_unbounded');

      const anyUnbounded = fit.parameters.some(
        (p) => p.ciStatus === 'unbounded' || p.ciStatus === 'lower_unbounded' || p.ciStatus === 'upper_unbounded',
      );

      let kpi1Label = primaryParam ? primaryParam.name : 'Primary Param';
      let kpi1Value = primaryParam ? fmtNum(primaryParam.value, 4) : '—';
      let kpi1Sub = fit.seriesName;

      if (logPotencyParam) {
        const cleanName = logPotencyParam.name.replace(/^log/i, '');
        kpi1Label = `${cleanName} (${fit.seriesName})`;
        kpi1Value = formatConcentrationFromLog10(logPotencyParam.value, xUnits);
        kpi1Sub = `${logPotencyParam.name} = ${fmtNum(logPotencyParam.value, 4)}`;
      } else if (fit.derivedMetrics) {
        const firstDerived = Object.entries(fit.derivedMetrics)[0];
        if (firstDerived) {
          kpi1Label = `${firstDerived[0]} (${fit.seriesName})`;
          kpi1Value = `${fmtNum(firstDerived[1].value, 4)}${firstDerived[1].units ? ` ${firstDerived[1].units}` : ''}`;
          kpi1Sub = primaryParam ? `${primaryParam.name} = ${fmtNum(primaryParam.value, 4)}` : fit.seriesName;
        }
      }

      let ciValue = '—';
      if (primaryParam) {
        if (logPotencyParam && primaryParam.ciLower !== null && primaryParam.ciUpper !== null) {
          ciValue = `${formatConcentrationFromLog10(primaryParam.ciLower, xUnits)} – ${formatConcentrationFromLog10(primaryParam.ciUpper, xUnits)}`;
        } else {
          const lo = primaryParam.ciLower !== null ? fmtNum(primaryParam.ciLower, 4) : '−∞';
          const hi = primaryParam.ciUpper !== null ? fmtNum(primaryParam.ciUpper, 4) : '+∞';
          ciValue = `[${lo}, ${hi}]`;
        }
      }

      const ciLabel = result.ciMethod === 'profile_likelihood' ? '95% Profile-Likelihood CI' : '95% Asymptotic CI';

      return [
        {
          id: 'nlreg-potency',
          label: kpi1Label,
          value: kpi1Value,
          badge: fit.ambiguous
            ? { text: 'Ambiguous', tone: 'warn' }
            : fit.converged
              ? { text: 'Converged', tone: 'success' }
              : { text: 'No Conv.', tone: 'error' },
          sub: kpi1Sub,
          tone: 'fit',
        },
        {
          id: 'nlreg-ci',
          label: ciLabel,
          value: isPrimaryUnbounded ? 'Unbounded' : ciValue,
          badge: isPrimaryUnbounded || anyUnbounded ? { text: 'Unbounded', tone: 'warn' } : { text: 'Bounded', tone: 'success' },
          sub:
            logPotencyParam && !isPrimaryUnbounded && logPotencyParam.ciLower !== null && logPotencyParam.ciUpper !== null
              ? `${logPotencyParam.name} [${fmtNum(logPotencyParam.ciLower, 3)}, ${fmtNum(logPotencyParam.ciUpper, 3)}]`
              : result.ciMethod === 'profile_likelihood'
                ? 'Profile-Likelihood 95% CI'
                : 'Asymptotic Wald 95% CI',
          tone: isPrimaryUnbounded || anyUnbounded ? 'warn' : 'neutral',
        },
        {
          id: 'nlreg-hill',
          label: secondaryParam ? secondaryParam.name : 'Shape Parameter',
          value: secondaryParam ? fmtNum(secondaryParam.value, 3) : '—',
          badge:
            secondaryParam && secondaryParam.constraint !== 'free'
              ? { text: secondaryParam.constraint, tone: 'neutral' }
              : undefined,
          sub:
            secondaryParam && secondaryParam.ciLower !== null && secondaryParam.ciUpper !== null
              ? `95% CI [${fmtNum(secondaryParam.ciLower, 3)}, ${fmtNum(secondaryParam.ciUpper, 3)}]`
              : secondaryParam
                ? `SE = ${fmtNum(secondaryParam.se, 3)}`
                : undefined,
        },
        {
          id: 'nlreg-fit',
          label: 'Goodness of Fit (R² / Sy.x)',
          value: `R² = ${fmtNum(fit.rSquared, 4)}`,
          sub: `Sy.x = ${fmtNum(fit.syx, 3)} · n = ${fit.nPoints}${fit.nExcluded > 0 ? ` (${fit.nExcluded} excl.)` : ''}`,
          onClick: openDiagnostics,
        },
      ];
    }

    case 'two_sample_test': {
      const { alternative } = describeTwoSampleDirection(result.method, result.tail, result.groupAName, result.groupBName);
      const effectVal =
        result.effectSize.hedgesG !== undefined
          ? `g = ${fmtNum(result.effectSize.hedgesG, 3)}`
          : result.effectSize.rankBiserialR !== undefined
            ? `r = ${fmtNum(result.effectSize.rankBiserialR, 3)}`
            : result.effectSize.cohensD !== undefined
              ? `d = ${fmtNum(result.effectSize.cohensD, 3)}`
              : '—';
      const effectLabel =
        result.effectSize.hedgesG !== undefined
          ? "Primary Effect (Hedges' g)"
          : result.effectSize.rankBiserialR !== undefined
            ? 'Effect Size (Rank-Biserial r)'
            : "Primary Effect (Cohen's d)";
      return [
        {
          id: 'twosample-p',
          label: `p-value (${result.tail.replace('_', '-')})`,
          value: fmtP(result.pValue),
          badge: { text: result.stars, tone: result.significant ? 'success' : 'neutral' },
          sub: `${alternative ? `${alternative} · ` : ''}${result.statisticName} = ${fmtNum(result.statistic, 3)}${result.df !== undefined ? ` · df = ${fmtDf(result.df)}` : ''}`,
          tone: result.significant ? 'success' : 'neutral',
        },
        {
          id: 'twosample-effect',
          label: effectLabel,
          value: effectVal,
          sub: `Δ = ${fmtNum(result.difference, 3)} · 95% CI [${fmtNum(result.ciLower, 3)}, ${fmtNum(result.ciUpper, 3)}]`,
        },
        {
          id: 'twosample-n',
          label: 'Sample Size (n)',
          value: `n = ${result.nA + result.nB}`,
          sub: `${result.groupAName} (${result.nA}) vs. ${result.groupBName} (${result.nB})`,
        },
        {
          id: 'twosample-assumptions',
          label: 'Assumption Status',
          value: assumptionMeta.statusText,
          badge: { text: assumptionMeta.tone === 'success' ? 'Pass' : 'Review', tone: assumptionMeta.tone },
          sub: assumptionMeta.sub,
          tone: assumptionMeta.tone,
          onClick: openDiagnostics,
        },
      ];
    }

    case 'one_way_anova': {
      const totalN = result.groupSummaries.reduce((acc, g) => acc + g.n, 0);
      const effValue =
        result.effectSize?.etaSquared !== undefined
          ? `η² = ${fmtNum(result.effectSize.etaSquared, 3)}`
          : result.effectSize?.epsilonSquared !== undefined
            ? `ε² = ${fmtNum(result.effectSize.epsilonSquared, 3)}`
            : result.effectSize?.kendallW !== undefined
              ? `W = ${fmtNum(result.effectSize.kendallW, 3)}`
              : '—';
      const sigPairs = result.postHoc?.comparisons.filter((c) => c.significant).length ?? 0;
      const totalPairs = result.postHoc?.comparisons.length ?? 0;
      return [
        {
          id: 'anova1-p',
          label: 'Omnibus p-value',
          value: fmtP(result.omnibus.pValue),
          badge: { text: result.omnibus.stars, tone: result.omnibus.significant ? 'success' : 'neutral' },
          sub: `${result.omnibus.statisticName}(${fmtDf(result.omnibus.df1)}${result.omnibus.df2 !== undefined ? `, ${fmtDf(result.omnibus.df2)}` : ''}) = ${fmtNum(result.omnibus.statistic, 3)}`,
          tone: result.omnibus.significant ? 'success' : 'neutral',
        },
        {
          id: 'anova1-eff',
          label: 'Primary Effect Size',
          value: effValue,
          sub:
            result.effectSize?.omegaSquared !== undefined
              ? `ω² = ${fmtNum(result.effectSize.omegaSquared, 3)}${totalPairs > 0 ? ` · ${sigPairs}/${totalPairs} pairs sig.` : ''}`
              : totalPairs > 0
                ? `${sigPairs} of ${totalPairs} post-hoc contrasts sig.`
                : result.method.replaceAll('_', ' '),
        },
        {
          id: 'anova1-n',
          label: 'Sample Size (n)',
          value: `N = ${totalN}`,
          sub: `${result.groupSummaries.length} groups`,
        },
        {
          id: 'anova1-assumptions',
          label: 'Assumption Status',
          value: assumptionMeta.statusText,
          badge: { text: assumptionMeta.tone === 'success' ? 'Pass' : 'Review', tone: assumptionMeta.tone },
          sub: assumptionMeta.sub,
          tone: assumptionMeta.tone,
          onClick: openDiagnostics,
        },
      ];
    }

    case 'two_way_anova': {
      const tested = result.effects.filter((e) => e.pValue !== undefined);
      const interaction = tested.find((e) => e.source === 'interaction');
      const strongest =
        tested.slice().sort((a, b) => (a.pValue ?? 1) - (b.pValue ?? 1))[0] ?? interaction;
      const headline = interaction && interaction.significant ? interaction : strongest;
      const totalN = result.cellSummaries.reduce((acc, c) => acc + c.summary.n, 0);
      const sigEffects = tested.filter((e) => e.significant).length;
      return [
        {
          id: 'anova2-p',
          label: headline ? `p-value · ${headline.label}` : 'Omnibus p-value',
          value: headline?.pValue !== undefined ? fmtP(headline.pValue) : '—',
          badge: headline?.stars
            ? { text: headline.stars, tone: headline.significant ? 'success' : 'neutral' }
            : undefined,
          sub: headline?.f !== undefined ? `F = ${fmtNum(headline.f, 3)} · ${sigEffects}/${tested.length} effects sig.` : `Type ${result.ssType} SS`,
          tone: headline?.significant ? 'success' : 'neutral',
        },
        {
          id: 'anova2-eff',
          label: 'Primary Effect Size (η²p)',
          value: headline?.partialEtaSquared !== undefined ? fmtNum(headline.partialEtaSquared, 3) : '—',
          sub: headline ? `Partial η² for ${headline.label}` : `Type ${result.ssType} SS`,
        },
        {
          id: 'anova2-n',
          label: 'Sample Size (n)',
          value: `N = ${totalN}`,
          sub: `${result.cellSummaries.length} design cells · Type ${result.ssType} SS`,
        },
        {
          id: 'anova2-assumptions',
          label: 'Assumption Status',
          value: assumptionMeta.statusText,
          badge: { text: assumptionMeta.tone === 'success' ? 'Pass' : 'Review', tone: assumptionMeta.tone },
          sub: assumptionMeta.sub,
          tone: assumptionMeta.tone,
          onClick: openDiagnostics,
        },
      ];
    }

    case 'reml_mixed': {
      const strongest =
        result.fixedEffects.slice().sort((a, b) => a.pValue - b.pValue)[0] ?? result.fixedEffects[0];
      const randomVc =
        result.varianceComponents.find((v) => !/resid/i.test(v.name)) ?? result.varianceComponents[0];
      const totalSig = result.fixedEffects.filter((f) => f.significant).length;
      return [
        {
          id: 'reml-p',
          label: strongest ? `Fixed Effect · ${strongest.source}` : 'Fixed Effect p-value',
          value: strongest ? fmtP(strongest.pValue) : '—',
          badge: strongest
            ? { text: strongest.stars, tone: strongest.significant ? 'success' : 'neutral' }
            : undefined,
          sub: strongest
            ? `F(${fmtDf(strongest.dfNum)}, ${fmtDf(strongest.dfDen)}) = ${fmtNum(strongest.f, 3)} · ${totalSig}/${result.fixedEffects.length} sig.`
            : undefined,
          tone: strongest?.significant ? 'success' : 'neutral',
        },
        {
          id: 'reml-vc',
          label: 'REML Variance Components',
          value: randomVc ? `${randomVc.percentOfTotal.toFixed(1)}%` : '—',
          badge: result.singularBoundary
            ? { text: 'Boundary', tone: 'warn' }
            : { text: 'Interior', tone: 'success' },
          sub: randomVc ? `${randomVc.name} σ² = ${fmtNum(randomVc.variance, 3)} → Diagnostics` : undefined,
          tone: result.singularBoundary ? 'warn' : 'neutral',
          onClick: openDiagnostics,
        },
        {
          id: 'reml-fit',
          label: 'Model Fit (AIC / logLik)',
          value: fmtNum(result.aic, 4),
          badge: { text: result.converged ? 'Converged' : 'No Conv.', tone: result.converged ? 'success' : 'warn' },
          sub: `logLik = ${fmtNum(result.remlLogLik, 4)} · ${result.dfMethod} df`,
        },
        {
          id: 'reml-assumptions',
          label: 'Assumption Status',
          value: result.singularBoundary ? 'Check Assumptions' : assumptionMeta.statusText,
          badge: {
            text: result.singularBoundary || assumptionMeta.tone === 'warn' ? 'Review' : 'Pass',
            tone: result.singularBoundary ? 'warn' : assumptionMeta.tone,
          },
          sub: result.singularBoundary ? 'Singular random-effect boundary' : assumptionMeta.sub,
          tone: result.singularBoundary ? 'warn' : assumptionMeta.tone,
          onClick: openDiagnostics,
        },
      ];
    }

    case 'nested_model': {
      const totalBio = result.groupSummaries.reduce((acc, g) => acc + g.nBioReplicates, 0);
      const totalTech = result.groupSummaries.reduce((acc, g) => acc + g.nTechTotal, 0);
      return [
        {
          id: 'nested-p',
          label: 'Fixed Effect p-value',
          value: fmtP(result.fixedEffect.pValue),
          badge: { text: result.fixedEffect.stars, tone: result.fixedEffect.significant ? 'success' : 'neutral' },
          sub: `${result.fixedEffect.statisticName} = ${fmtNum(result.fixedEffect.statistic, 3)}`,
          tone: result.fixedEffect.significant ? 'success' : 'neutral',
        },
        {
          id: 'nested-icc',
          label: 'Intraclass Correlation (ICC)',
          value: fmtNum(result.icc, 3),
          sub: `Bio σ² = ${fmtNum(result.betweenBioVariance, 3)} · Tech σ² = ${fmtNum(result.withinTechVariance, 3)}`,
          onClick: openDiagnostics,
        },
        {
          id: 'nested-df',
          label: 'Biological-Level df',
          value: `(${fmtDf(result.fixedEffect.dfNum)}, ${fmtDf(result.fixedEffect.dfDen)})`,
          sub: `Never pseudoreplicated · ${totalBio} bio / ${totalTech} tech`,
        },
        {
          id: 'nested-assumptions',
          label: 'Assumption Status',
          value: assumptionMeta.statusText,
          badge: { text: assumptionMeta.tone === 'success' ? 'Pass' : 'Review', tone: assumptionMeta.tone },
          sub: assumptionMeta.sub,
          tone: assumptionMeta.tone,
          onClick: openDiagnostics,
        },
      ];
    }

    case 'survival': {
      const totalEvents = result.curves.reduce((acc, c) => acc + c.nEvents, 0);
      const totalCensored = result.curves.reduce((acc, c) => acc + c.nCensored, 0);
      const totalSubjects = result.curves.reduce((acc, c) => acc + c.nTotal, 0);
      const medianSummary = result.curves
        .slice(0, 2)
        .map((c) => (c.medianSurvival !== null ? fmtNum(c.medianSurvival, 3) : 'NR'))
        .join(' vs. ');
      const armNames = result.curves
        .slice(0, 2)
        .map((c) => c.armName)
        .join(' vs. ');
      const unitSuffix = timeUnits ? ` ${timeUnits}` : '';
      return [
        {
          id: 'surv-median',
          label: 'Median Survival',
          value: `${medianSummary}${unitSuffix}`,
          sub: armNames || `${result.curves.length} arms`,
          tone: 'accent',
        },
        {
          id: 'surv-p',
          label: 'Log-Rank p-value',
          value: result.comparison ? fmtP(result.comparison.pValue) : '—',
          badge: result.comparison
            ? { text: result.comparison.stars, tone: result.comparison.significant ? 'success' : 'neutral' }
            : undefined,
          sub: result.comparison
            ? `${result.comparison.test.replaceAll('_', ' ')} · χ² = ${fmtNum(result.comparison.chi2, 3)}`
            : 'Single cohort arm',
          tone: result.comparison?.significant ? 'success' : 'neutral',
        },
        {
          id: 'surv-hr',
          label: 'Mantel-Haenszel HR',
          value: result.hazardRatio ? fmtNum(result.hazardRatio.mantelHaenszel.hr, 3) : '—',
          sub: result.hazardRatio
            ? `95% CI [${fmtNum(result.hazardRatio.mantelHaenszel.ciLower, 3)}, ${fmtNum(result.hazardRatio.mantelHaenszel.ciUpper, 3)}]`
            : 'Requires 2 cohort arms',
        },
        {
          id: 'surv-events',
          label: 'Events / Censored',
          value: `${totalEvents} / ${totalCensored}`,
          sub: `${totalSubjects} subjects across ${result.curves.length} arm(s)`,
        },
      ];
    }

    case 'roc': {
      const primary = result.curves[0];
      if (!primary) return [];
      const seLabel = result.seMethod === 'delong' ? 'DeLong' : 'Hanley–McNeil';
      return [
        {
          id: 'roc-auc',
          label: `AUC (95% ${seLabel} CI)`,
          value: fmtNum(primary.auc, 4),
          badge: {
            text: primary.auc >= 0.9 ? 'Excellent' : primary.auc >= 0.8 ? 'Strong' : primary.auc >= 0.7 ? 'Fair' : 'Weak',
            tone: primary.auc >= 0.8 ? 'success' : primary.auc >= 0.7 ? 'accent' : 'warn',
          },
          sub: `95% CI [${fmtNum(primary.ciLower, 4)}, ${fmtNum(primary.ciUpper, 4)}] · p = ${fmtP(primary.pValue)}`,
          tone: primary.auc >= 0.8 ? 'success' : 'accent',
        },
        {
          id: 'roc-cutoff',
          label: 'Optimal Youden Cutoff',
          value: fmtNum(primary.optimalCutoff.threshold, 4),
          sub: `Youden J = ${fmtNum(primary.optimalCutoff.youdenJ, 3)}`,
        },
        {
          id: 'roc-sens-spec',
          label: 'Sensitivity / Specificity',
          value: `${(primary.optimalCutoff.sensitivity * 100).toFixed(1)}% / ${(primary.optimalCutoff.specificity * 100).toFixed(1)}%`,
          sub: `At cutoff ${fmtNum(primary.optimalCutoff.threshold, 3)}`,
        },
        {
          id: 'roc-n',
          label: 'Cohort Sample Size',
          value: `${primary.nCase} Case / ${primary.nControl} Ctrl`,
          sub: result.comparison
            ? `DeLong ΔAUC = ${fmtNum(result.comparison.aucDiff, 3)} (p = ${fmtP(result.comparison.pValue)})`
            : `${result.curves.length} biomarker curve(s)`,
        },
      ];
    }

    case 'outliers': {
      const flagged = result.perGroup.reduce((acc, g) => acc + g.detected.filter((d) => d.flagged).length, 0);
      const totalObs = result.perGroup.reduce((acc, g) => acc + g.n, 0);
      return [
        {
          id: 'out-flagged',
          label: 'Flagged Outliers',
          value: String(flagged),
          badge: flagged > 0 ? { text: 'Review', tone: 'warn' } : { text: 'Clean', tone: 'success' },
          sub: `Across ${result.perGroup.length} group(s)`,
          tone: flagged > 0 ? 'warn' : 'success',
        },
        {
          id: 'out-method',
          label: 'Detection Method',
          value: result.method.toUpperCase(),
          sub: result.qPercent !== undefined ? `FDR Q = ${result.qPercent}%` : `α = ${result.alpha ?? 0.05}`,
        },
        {
          id: 'out-n',
          label: 'Observations Scanned',
          value: `N = ${totalObs}`,
          sub: `${diag.activeExclusionCount} excluded non-destructively`,
        },
      ];
    }

    case 'assumptions': {
      const swGroups = result.perGroup.filter((g) => g.shapiroWilk);
      const swPass = swGroups.filter((g) => g.shapiroWilk?.passed).length;
      const bf = result.homoscedasticity?.brownForsythe;
      const logPref = result.perGroup.filter((g) => g.lognormality?.preferred === 'lognormal').length;
      return [
        {
          id: 'assump-norm',
          label: 'Normality (Shapiro–Wilk)',
          value: swGroups.length > 0 ? `${swPass} / ${swGroups.length} Passed` : '—',
          badge:
            swGroups.length > 0
              ? { text: swPass === swGroups.length ? 'Normality OK' : 'Skewed', tone: swPass === swGroups.length ? 'success' : 'warn' }
              : undefined,
          sub: `α = ${result.alpha}`,
          tone: swPass === swGroups.length ? 'success' : 'warn',
        },
        {
          id: 'assump-var',
          label: 'Variance Homogeneity',
          value: bf ? `p = ${fmtP(bf.pValue)}` : '—',
          badge: bf ? { text: bf.passed ? 'Equal Var' : 'Unequal Var', tone: bf.passed ? 'success' : 'warn' } : undefined,
          sub: bf ? `Brown–Forsythe F = ${fmtNum(bf.f, 3)}` : 'Need ≥ 2 groups',
        },
        {
          id: 'assump-log',
          label: 'Distribution Preference',
          value: logPref > 0 ? `${logPref} Lognormal` : 'Normal',
          sub: 'AICc normal vs. lognormal check',
        },
        {
          id: 'assump-n',
          label: 'Groups Inspected',
          value: `${result.perGroup.length} Groups`,
          sub: `Total N = ${result.perGroup.reduce((a, g) => a + g.n, 0)}`,
        },
      ];
    }

    case 'descriptive': {
      const totalN = result.groups.reduce((a, g) => a + g.n, 0);
      const totalExcl = result.groups.reduce((a, g) => a + g.excluded, 0);
      const means = result.groups.map((g) => g.mean).filter(Number.isFinite);
      const minMean = means.length > 0 ? Math.min(...means) : NaN;
      const maxMean = means.length > 0 ? Math.max(...means) : NaN;
      const maxCv = result.groups.reduce((m, g) => Math.max(m, g.cvPercent ?? 0), 0);
      return [
        {
          id: 'desc-groups',
          label: 'Groups Summarized',
          value: String(result.groups.length),
          sub: `${(result.ciLevel * 100).toFixed(0)}% confidence intervals`,
        },
        {
          id: 'desc-n',
          label: 'Sample Size (n)',
          value: `N = ${totalN}`,
          sub: totalExcl > 0 ? `${totalExcl} excluded non-destructively` : '0 exclusions',
        },
        {
          id: 'desc-range',
          label: 'Group Mean Range',
          value: Number.isFinite(minMean) ? `${fmtNum(minMean, 3)} – ${fmtNum(maxMean, 3)}` : '—',
          sub: maxCv > 0 ? `Max CV = ${fmtNum(maxCv, 3)}%` : undefined,
        },
        {
          id: 'desc-assump',
          label: 'Assumption Status',
          value: assumptionMeta.statusText,
          badge: { text: assumptionMeta.tone === 'success' ? 'Pass' : 'Review', tone: assumptionMeta.tone },
          sub: assumptionMeta.sub,
          tone: assumptionMeta.tone,
          onClick: openDiagnostics,
        },
      ];
    }

    case 'one_sample_test': {
      const strongest = result.results.slice().sort((a, b) => a.pValue - b.pValue)[0];
      const sigCount = result.results.filter((r) => r.significant).length;
      const totalN = result.results.reduce((a, r) => a + r.n, 0);
      return [
        {
          id: 'onesamp-p',
          label: strongest ? `Headline p (${strongest.groupName})` : 'p-value',
          value: strongest ? fmtP(strongest.pValue) : '—',
          badge: strongest ? { text: strongest.stars, tone: strongest.significant ? 'success' : 'neutral' } : undefined,
          sub: `${sigCount} of ${result.results.length} group(s) significant`,
          tone: strongest?.significant ? 'success' : 'neutral',
        },
        {
          id: 'onesamp-hyp',
          label: 'Hypothetical Reference',
          value: strongest ? fmtNum(strongest.hypotheticalMean, 4) : '—',
          sub: `${result.method.replaceAll('_', ' ')} · ${result.tail.replace('_', '-')}`,
        },
        {
          id: 'onesamp-n',
          label: 'Sample Size (n)',
          value: `N = ${totalN}`,
          sub: `${result.results.length} group(s)`,
        },
        {
          id: 'onesamp-assump',
          label: 'Assumption Status',
          value: assumptionMeta.statusText,
          badge: { text: assumptionMeta.tone === 'success' ? 'Pass' : 'Review', tone: assumptionMeta.tone },
          sub: assumptionMeta.sub,
          tone: assumptionMeta.tone,
          onClick: openDiagnostics,
        },
      ];
    }

    case 'contingency': {
      return [
        {
          id: 'cont-p',
          label: 'Association p-value',
          value: fmtP(result.pValue),
          badge: { text: result.stars, tone: result.significant ? 'success' : 'neutral' },
          sub: `${result.method.replaceAll('_', ' ')} (${result.exact ? 'Exact' : 'Asymptotic'})`,
          tone: result.significant ? 'success' : 'neutral',
        },
        {
          id: 'cont-or',
          label: 'Odds Ratio',
          value: result.effectSizes?.oddsRatio ? fmtNum(result.effectSizes.oddsRatio.estimate, 3) : '—',
          sub: result.effectSizes?.oddsRatio
            ? `95% CI [${fmtNum(result.effectSizes.oddsRatio.ciLower, 3)}, ${fmtNum(result.effectSizes.oddsRatio.ciUpper, 3)}]`
            : '2×2 tables only',
        },
        {
          id: 'cont-rr',
          label: 'Relative Risk',
          value: result.effectSizes?.relativeRisk ? fmtNum(result.effectSizes.relativeRisk.estimate, 3) : '—',
          sub: result.effectSizes?.relativeRisk
            ? `95% CI [${fmtNum(result.effectSizes.relativeRisk.ciLower, 3)}, ${fmtNum(result.effectSizes.relativeRisk.ciUpper, 3)}]`
            : '2×2 tables only',
        },
        {
          id: 'cont-n',
          label: 'Total Count (N)',
          value: `N = ${result.totalN}`,
          sub: `${result.rows} × ${result.cols} contingency grid`,
        },
      ];
    }

    case 'correlation': {
      const strongest = result.pairs.slice().sort((a, b) => Math.abs(b.r) - Math.abs(a.r))[0];
      const sigPairs = result.pairs.filter((p) => p.significant).length;
      return [
        {
          id: 'corr-top',
          label: strongest ? `Strongest (${strongest.varAName} × ${strongest.varBName})` : 'Strongest Correlation',
          value: strongest ? `r = ${fmtNum(strongest.r, 3)}` : '—',
          badge: strongest ? { text: strongest.stars, tone: strongest.significant ? 'success' : 'neutral' } : undefined,
          sub: strongest ? `p = ${fmtP(strongest.pValue)}${strongest.qValue !== undefined ? ` · q = ${fmtP(strongest.qValue)}` : ''}` : undefined,
          tone: strongest?.significant ? 'success' : 'neutral',
        },
        {
          id: 'corr-sig',
          label: 'Significant Pairs',
          value: `${sigPairs} / ${result.pairs.length}`,
          sub: `α = ${result.alpha}`,
        },
        {
          id: 'corr-method',
          label: 'Method',
          value: result.method.charAt(0).toUpperCase() + result.method.slice(1),
          sub: `${result.variableIds.length} variables`,
        },
      ];
    }

    case 'pca': {
      const pc1 = (result.varianceExplained[0] ?? 0) * 100;
      const pc12 = (result.cumulativeVariance[1] ?? result.cumulativeVariance[0] ?? 0) * 100;
      return [
        {
          id: 'pca-pc1',
          label: 'PC1 Variance Explained',
          value: `${pc1.toFixed(1)}%`,
          sub: `Eigenvalue = ${fmtNum(result.eigenvalues[0], 3)}`,
          tone: 'accent',
        },
        {
          id: 'pca-pc12',
          label: 'PC1 + PC2 Cumulative',
          value: `${pc12.toFixed(1)}%`,
          sub: `${result.eigenvalues.length} components retained`,
        },
        {
          id: 'pca-dim',
          label: 'Matrix Dimensions',
          value: `${result.nSamples} × ${result.nVariables}`,
          sub: result.standardize ? 'Standardized SVD (z-score)' : 'Centered SVD',
        },
      ];
    }
  }
}

function parityPillStatusLabel(status: ParityStatus): string {
  switch (status) {
    case 'exact':
      return 'R/SciPy verified';
    case 'documented_variant':
      return 'Documented variant';
    case 'sigcurve_enhanced':
      return 'SigCurve enhanced';
  }
}

function parityBadgeMeta(status: ParityStatus): { label: string; className: string } {
  switch (status) {
    case 'exact':
      return { label: 'R / SciPy Verified', className: 'sc-badge sc-badge-pill sc-badge-success' };
    case 'documented_variant':
      return { label: 'Documented Variant', className: 'sc-badge sc-badge-pill sc-badge-accent' };
    case 'sigcurve_enhanced':
      return { label: 'SigCurve Enhanced', className: 'sc-badge sc-badge-pill sc-badge-fit' };
  }
}

function AnalysisProvenancePanel({
  id,
  signature,
  onClose,
}: {
  id: string;
  signature: MethodSignature;
  onClose: () => void;
}) {
  const s = useStudio();
  const badge = parityBadgeMeta(signature.prismParityStatus);

  const handleCopySnippet = async (label: string, text: string) => {
    const ok = await copyToClipboard(text);
    s.notify(ok ? `Copied ${label} equivalent` : `Could not copy ${label}`);
  };

  return (
    <div
      id={id}
      className="sc-provenance-panel"
      data-testid="analysis-provenance-detail"
      role="region"
      aria-label="Algorithm formula and cross-software parity details"
    >
      <div className="sc-provenance-head">
        <div className="sc-row" style={{ gap: 7, flexWrap: 'wrap', minWidth: 0 }}>
          <Icon name="shield-check" size={14} />
          <strong style={{ fontSize: 12.5, color: 'var(--ink)' }}>{signature.displayName}</strong>
          <span className="sc-badge sc-mono">{signature.algorithmId}</span>
        </div>
        <div className="sc-row" style={{ gap: 6, flexShrink: 0 }}>
          <span className={badge.className}>{badge.label}</span>
          <button
            type="button"
            className="sc-btn sc-btn-ghost sc-btn-sm sc-btn-icon"
            aria-label="Close formula and parity panel"
            title="Collapse provenance details"
            onClick={onClose}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      </div>

      <div className="sc-provenance-body">
        <div className="sc-provenance-grid">
          <div className="sc-provenance-field">
            <span className="sc-provenance-k">Exact Algorithm Variant</span>
            <span className="sc-provenance-v">{signature.variant}</span>
          </div>
          <div className="sc-provenance-field">
            <span className="sc-provenance-k">Literature Citation</span>
            <span className="sc-provenance-v">{signature.citation}</span>
          </div>
        </div>

        <div className="sc-provenance-field">
          <span className="sc-provenance-k">Formula Summary</span>
          <pre className="sc-provenance-code">{signature.formulaSummary}</pre>
        </div>

        <div className="sc-provenance-grid">
          <div className="sc-provenance-field">
            <span className="sc-provenance-k">R 4.4 Equivalent</span>
            <div className="sc-provenance-code-row">
              <pre className="sc-provenance-code">{signature.rEquivalent}</pre>
              <button
                type="button"
                className="sc-btn sc-btn-sm sc-btn-icon"
                title="Copy R 4.4 call"
                aria-label="Copy R 4.4 equivalent"
                onClick={() => void handleCopySnippet('R 4.4', signature.rEquivalent)}
              >
                <Icon name="copy" size={11} />
              </button>
            </div>
          </div>

          <div className="sc-provenance-field">
            <span className="sc-provenance-k">Python Equivalent</span>
            <div className="sc-provenance-code-row">
              <pre className="sc-provenance-code">{signature.pythonEquivalent}</pre>
              <button
                type="button"
                className="sc-btn sc-btn-sm sc-btn-icon"
                title="Copy Python call"
                aria-label="Copy Python equivalent"
                onClick={() => void handleCopySnippet('Python', signature.pythonEquivalent)}
              >
                <Icon name="copy" size={11} />
              </button>
            </div>
          </div>
        </div>

        <div className="sc-provenance-note">
          <strong style={{ color: 'var(--ink)' }}>GraphPad Prism 10 Parity (Published Spec): </strong>
          {signature.prismParityNote}
        </div>

        <div
          className="sc-provenance-scope"
          data-testid="analysis-provenance-scope"
          style={{ fontSize: 11, color: 'var(--mute)', lineHeight: 1.45 }}
        >
          <strong style={{ color: 'var(--text)' }}>Verification scope: </strong>
          Machine-verified against R 4.4, Python (SciPy/statsmodels/lifelines), and NIST StRD. Prism comparisons reflect
          GraphPad&rsquo;s published guides&mdash;SigCurve does not reverse-engineer or execute proprietary Prism
          binaries, so iterative or heuristic edge cases may differ slightly.
        </div>

        {signature.knownDivergences.length > 0 && (
          <div className="sc-provenance-divergences">
            <div className="sc-provenance-divergences-title">
              <Icon name="info" size={12} />
              <span>Known Prism / R / Python Divergence Notes</span>
            </div>
            <ul className="sc-provenance-divergences-list">
              {signature.knownDivergences.map((note, idx) => (
                <li key={idx}>{note}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

export function AnalysisView({ analysis }: { analysis: AnalysisNode }) {
  const s = useStudio();
  const result: AnalysisResult | undefined = s.snapshot.results[analysis.id];
  const sourceTable = s.resolvedTables[analysis.sourceId] ?? s.workspace.tables.find((t) => t.id === analysis.sourceId);
  const rawTable = s.workspace.tables.find((t) => t.id === analysis.sourceId);
  const equations = useMemo(() => listEquations(), []);

  const [activeTab, setActiveTab] = useState<AnalysisSubTab>('results');
  const [selectedFitIndex, setSelectedFitIndex] = useState(0);
  const [provenanceOpen, setProvenanceOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);

  useEffect(() => {
    setActiveTab('results');
    setSelectedFitIndex(0);
    setProvenanceOpen(false);
    setColumnsOpen(false);
  }, [analysis.id]);

  const { spec } = analysis;
  const selectableCols = useMemo(() => listSelectableColumns(sourceTable, spec.kind), [sourceTable, spec.kind]);

  // Control and case columns of a single-curve ROC. Two-sample tests use TwoSampleGroupPicker.
  const columnPair = useMemo<ColumnPair | null>(() => {
    if (spec.kind !== 'roc' || selectableCols.length < 2) return null;
    // Explicit curves take priority over the column IDs. One pair of pickers cannot edit several curves.
    if ((spec.curves?.length ?? 0) > 1) return null;
    const target = spec.curves?.[0] ?? spec;
    return resolveColumnPair(selectableCols, target.controlColumnId, target.caseColumnId);
  }, [selectableCols, spec]);

  const changeColumnPair = (side: 'a' | 'b', id: string) => {
    if (!columnPair) return;
    const next = pickColumnPair(columnPair, side, id);
    const nameOf = (colId: string) => selectableCols.find((c) => c.id === colId)?.name ?? colId;
    s.updateAnalysis(
      analysis.id,
      (a) =>
        a.spec.kind === 'roc'
          ? { ...a, spec: { ...a.spec, controlColumnId: next.a, caseColumnId: next.b, curves: undefined } }
          : a,
      `Compared ${nameOf(next.a)} vs ${nameOf(next.b)}`,
    );
  };

  const minColumns = minColumnsForSpec(spec.kind);
  const subsetIds = minColumns !== null ? (spec as ColumnSubsetSpec).columnIds : undefined;
  const includedColumns = useMemo(
    () =>
      new Set(
        selectableCols.filter((c) => !subsetIds?.length || subsetIds.includes(c.id)).map((c) => c.id),
      ),
    [selectableCols, subsetIds],
  );
  const showColumnToggle = minColumns !== null && (selectableCols.length >= 3 || Boolean(subsetIds?.length));

  // The control only matters to post-hoc tests that compare against it. Tukey always compares all pairs.
  const postHoc = spec.kind === 'one_way_anova' ? spec.postHoc : undefined;
  const postHocControlId =
    postHoc?.method === 'dunnett' || (postHoc?.family === 'vs_control' && postHoc.method !== 'tukey')
      ? postHoc.controlGroupId
      : undefined;

  const changeColumns = (columnIds: string[] | undefined) =>
    s.updateAnalysis(
      analysis.id,
      (a) =>
        minColumnsForSpec(a.spec.kind) !== null
          ? { ...a, spec: { ...a.spec, columnIds } as ColumnSubsetSpec }
          : a,
      columnIds
        ? `Analyzed ${columnIds.length} of ${selectableCols.length} columns`
        : 'Analyzed all columns',
    );

  const methodSignature = useMemo<MethodSignature | null>(() => {
    if (!result) return null;
    return result.methodSignature ?? getMethodSignatureForAnalysis(analysis.spec, result);
  }, [analysis.spec, result]);

  // Grouped equations by human category
  const groupedEquations = useMemo(() => {
    const byCat = new Map<EquationCategory, EquationDefinition[]>();
    for (const eq of equations) {
      const list = byCat.get(eq.category) ?? [];
      list.push(eq);
      byCat.set(eq.category, list);
    }
    return EQUATION_CATEGORY_ORDER.filter((cat) => (byCat.get(cat)?.length ?? 0) > 0).map((cat) => ({
      category: cat,
      label: EQUATION_CATEGORY_LABELS[cat],
      items: byCat.get(cat)!,
    }));
  }, [equations]);

  // Live diagnostics (normality, homoscedasticity, ROUT outliers) computed on the source table
  const liveDiagnostics = useMemo<LiveDiagnosticsSummary>(() => {
    // Only check the columns this analysis uses, so an unused column cannot raise a warning.
    const usedIds =
      result?.kind === 'two_sample_test'
        ? [result.groupAId, result.groupBId]
        : columnPair
          ? [columnPair.a, columnPair.b]
          : subsetIds?.length
            ? subsetIds
            : null;
    const groupEntries = extractDiagnosticGroups(sourceTable).filter((g) => !usedIds || usedIds.includes(g.id));
    // An excluded X value drops the whole row, so it counts for every series.
    const activeExclusionCount =
      rawTable?.exclusions.filter(
        (e) =>
          e.active && (!usedIds || e.cellRef.columnId === '__x__' || usedIds.includes(e.cellRef.columnId)),
      ).length ?? 0;

    if (result?.kind === 'assumptions') {
      const sw = result.perGroup.filter((g) => g.shapiroWilk);
      const normalityPassed = sw.length > 0 ? sw.every((g) => g.shapiroWilk!.passed) : null;
      const bf = result.homoscedasticity?.brownForsythe;
      const variancePassed = bf ? bf.passed : null;
      const outliers =
        groupEntries.length > 0
          ? runOutliersAnalysis(
              groupEntries.map((g) => ({ id: g.id, name: g.name, values: g.values })),
              { method: 'rout', qPercent: 1.0 },
            )
          : null;
      const flaggedOutlierCount = outliers
        ? outliers.perGroup.reduce((a, g) => a + g.detected.filter((d) => d.flagged).length, 0)
        : 0;
      const issueCount =
        (normalityPassed === false ? 1 : 0) + (variancePassed === false ? 1 : 0) + flaggedOutlierCount;
      return {
        assumptions: result,
        outliers,
        groupEntries,
        normalityPassed,
        variancePassed,
        flaggedOutlierCount,
        activeExclusionCount,
        issueCount,
      };
    }

    if (groupEntries.length === 0) {
      const nlregFlagged =
        result?.kind === 'nonlinear_regression'
          ? result.fits.reduce((a, f) => a + f.residuals.filter((r) => r.outlierFlagged).length, 0)
          : 0;
      const nlregRunsDev =
        result?.kind === 'nonlinear_regression'
          ? result.fits.filter((f) => f.runsTest?.deviatesFromModel || f.ambiguous || !f.converged).length
          : 0;
      return {
        assumptions: null,
        outliers: null,
        groupEntries: [],
        normalityPassed: null,
        variancePassed: null,
        flaggedOutlierCount: nlregFlagged,
        activeExclusionCount,
        issueCount: nlregFlagged + nlregRunsDev,
      };
    }

    const namedGroups = groupEntries.map((g) => ({ id: g.id, name: g.name, values: g.values }));
    const assumptions = runAssumptionsAnalysis(namedGroups, { alpha: 0.05 });
    const outliers =
      result?.kind === 'outliers'
        ? result
        : runOutliersAnalysis(namedGroups, { method: 'rout', qPercent: 1.0 });

    const sw = assumptions.perGroup.filter((g) => g.shapiroWilk);
    const normalityPassed = sw.length > 0 ? sw.every((g) => g.shapiroWilk!.passed) : null;
    const bf = assumptions.homoscedasticity?.brownForsythe;
    const variancePassed = bf ? bf.passed : null;
    const flaggedOutlierCount = outliers.perGroup.reduce(
      (a, g) => a + g.detected.filter((d) => d.flagged).length,
      0,
    );
    const singularBonus = result?.kind === 'reml_mixed' && result.singularBoundary ? 1 : 0;
    const issueCount =
      (normalityPassed === false ? 1 : 0) +
      (variancePassed === false ? 1 : 0) +
      flaggedOutlierCount +
      singularBonus;

    return {
      assumptions,
      outliers,
      groupEntries,
      normalityPassed,
      variancePassed,
      flaggedOutlierCount,
      activeExclusionCount,
      issueCount,
    };
  }, [sourceTable, rawTable, result, columnPair, subsetIds]);

  const heroKpis = useMemo(
    () =>
      result
        ? buildHeroKpis(result, sourceTable, liveDiagnostics, selectedFitIndex, () => setActiveTab('diagnostics'))
        : [],
    [result, sourceTable, liveDiagnostics, selectedFitIndex],
  );

  const handleCopyMethods = async () => {
    if (!result) return;
    const text = generateMethodsParagraph(analysis, result, { table: sourceTable });
    const ok = await copyToClipboard(text);
    s.notify(ok ? 'Copied Methods paragraph to clipboard' : 'Opened Methods modal');
    if (!ok) s.setActiveModal('methods');
  };

  const twoSampleGroups = useMemo(() => listTwoSampleGroups(sourceTable), [sourceTable]);
  const twoSampleGroupProblem =
    analysis.spec.kind === 'two_sample_test' && twoSampleGroups.length > 0
      ? describeTwoSampleGroupProblem(twoSampleGroups, analysis.spec)
      : null;

  const canonicalEqId =
    analysis.spec.kind === 'nonlinear_regression'
      ? (getEquation(analysis.spec.equationId)?.id ?? analysis.spec.equationId)
      : undefined;

  return (
    <div className="sc-analysis-wrap" data-testid="analysis-view">
      {/* 1. Clean Top Header + Primary Next Actions */}
      <div className="sc-analysis-bar">
        <div className="sc-row" style={{ gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
          <span className="sc-badge sc-badge-fit">{ANALYSIS_KIND_LABELS[analysis.spec.kind]}</span>
          <strong style={{ color: 'var(--ink)', fontSize: 13, fontWeight: 600 }}>{analysis.name}</strong>

          {/* Primary Model / Test Selector */}
          {analysis.spec.kind === 'nonlinear_regression' && canonicalEqId && (
            <select
              className="sc-select"
              aria-label="Nonlinear curve equation"
              value={canonicalEqId}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) =>
                    a.spec.kind === 'nonlinear_regression'
                      ? { ...a, spec: { ...a.spec, equationId: e.target.value as NonlinearRegressionSpec['equationId'] } }
                      : a,
                  `Switched equation to ${getEquation(e.target.value)?.name ?? e.target.value}`,
                )
              }
            >
              {groupedEquations.map((grp) => (
                <optgroup key={grp.category} label={grp.label}>
                  {grp.items.map((eq) => (
                    <option key={eq.id} value={eq.id}>
                      {eq.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          )}

          {(analysis.spec.kind === 'one_way_anova' ||
            analysis.spec.kind === 'two_way_anova' ||
            analysis.spec.kind === 'reml_mixed' ||
            analysis.spec.kind === 'nested_model') && (
            <select
              className="sc-select"
              aria-label="Post-hoc correction"
              value={analysis.spec.postHoc?.method ?? 'tukey'}
              onChange={(e) => {
                const method = e.target.value as PostHocMethod;
                s.updateAnalysis(
                  analysis.id,
                  (a) => {
                    if (
                      a.spec.kind === 'one_way_anova' ||
                      a.spec.kind === 'two_way_anova' ||
                      a.spec.kind === 'reml_mixed' ||
                      a.spec.kind === 'nested_model'
                    ) {
                      return {
                        ...a,
                        spec: {
                          ...a.spec,
                          postHoc: { ...(a.spec.postHoc ?? { family: 'all_pairs', alpha: 0.05 }), method },
                        },
                      };
                    }
                    return a;
                  },
                  `Changed post-hoc test to ${method}`,
                );
              }}
            >
              <optgroup label="Pairwise Comparisons">
                <option value="tukey">Tukey HSD</option>
                <option value="sidak">Šídák</option>
                <option value="holm_sidak">Holm–Šídák</option>
                <option value="bonferroni">Bonferroni</option>
                <option value="games_howell">Games–Howell (unequal var)</option>
                <option value="dunn">Dunn&apos;s (nonparametric)</option>
              </optgroup>
              <optgroup label="vs. Control">
                <option value="dunnett">Dunnett</option>
                <option value="dunnett_t3">Dunnett T3</option>
              </optgroup>
              <optgroup label="False Discovery Rate">
                <option value="bh_fdr">Benjamini–Hochberg FDR</option>
                <option value="bky_fdr">BKY Two-Stage FDR</option>
              </optgroup>
            </select>
          )}

          {analysis.spec.kind === 'two_sample_test' && (
            <select
              className="sc-select"
              aria-label="Two-sample test method"
              value={analysis.spec.method}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) =>
                    a.spec.kind === 'two_sample_test'
                      ? { ...a, spec: { ...a.spec, method: e.target.value as typeof a.spec.method } }
                      : a,
                  `Switched test to ${e.target.value}`,
                )
              }
            >
              <optgroup label="Parametric">
                <option value="welch_t">Welch&apos;s t-test (unequal var)</option>
                <option value="student_t">Student&apos;s t-test</option>
                <option value="paired_t">Paired t-test</option>
                <option value="ratio_paired_t">Ratio Paired t-test</option>
              </optgroup>
              <optgroup label="Nonparametric">
                <option value="mann_whitney">Mann–Whitney U</option>
                <option value="wilcoxon_signed_rank">Wilcoxon Signed-Rank</option>
              </optgroup>
            </select>
          )}

          {analysis.spec.kind === 'two_sample_test' && (
            <TwoSampleGroupPicker
              spec={analysis.spec}
              groups={twoSampleGroups}
              onChange={(spec, description) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) => (a.spec.kind === 'two_sample_test' ? { ...a, spec } : a),
                  description,
                )
              }
            />
          )}

          {analysis.spec.kind === 'survival' && (
            <select
              className="sc-select"
              aria-label="Survival comparison test"
              value={analysis.spec.comparisonTest ?? 'log_rank'}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) =>
                    a.spec.kind === 'survival'
                      ? { ...a, spec: { ...a.spec, comparisonTest: e.target.value as typeof a.spec.comparisonTest } }
                      : a,
                  `Switched survival test to ${e.target.value}`,
                )
              }
            >
              <option value="log_rank">Log-Rank (Mantel–Cox)</option>
              <option value="gehan_breslow_wilcoxon">Gehan–Breslow–Wilcoxon</option>
              <option value="log_rank_trend">Log-Rank Test for Trend</option>
            </select>
          )}

          {analysis.spec.kind === 'roc' && (
            <select
              className="sc-select"
              aria-label="ROC standard error method"
              value={analysis.spec.seMethod ?? 'delong'}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) =>
                    a.spec.kind === 'roc'
                      ? { ...a, spec: { ...a.spec, seMethod: e.target.value as 'delong' | 'hanley_mcneil' } }
                      : a,
                  `Switched ROC SE method to ${e.target.value}`,
                )
              }
            >
              <option value="delong">DeLong 95% CI</option>
              <option value="hanley_mcneil">Hanley–McNeil 95% CI</option>
            </select>
          )}

          {analysis.spec.kind === 'correlation' && (
            <select
              className="sc-select"
              aria-label="Correlation method"
              value={analysis.spec.method}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) =>
                    a.spec.kind === 'correlation'
                      ? { ...a, spec: { ...a.spec, method: e.target.value as typeof a.spec.method } }
                      : a,
                  `Switched correlation to ${e.target.value}`,
                )
              }
            >
              <option value="pearson">Pearson r</option>
              <option value="spearman">Spearman ρ</option>
              <option value="kendall">Kendall τ</option>
            </select>
          )}

          {/* Live ROC column pickers: control vs case */}
          {columnPair && (
            <div className="sc-row" style={{ gap: 6, minWidth: 0 }}>
              <ColumnSelect
                cols={selectableCols}
                value={columnPair.a}
                label="Control Column"
                testId="analysis-roc-control-select"
                onChange={(id) => changeColumnPair('a', id)}
              />
              <span className="sc-section-muted">vs</span>
              <ColumnSelect
                cols={selectableCols}
                value={columnPair.b}
                label="Case Column"
                testId="analysis-roc-case-select"
                onChange={(id) => changeColumnPair('b', id)}
              />
            </div>
          )}

          {showColumnToggle && (
            <button
              type="button"
              className={`sc-btn sc-btn-sm ${columnsOpen ? 'sc-btn-active' : ''}`}
              data-testid="analysis-columns-toggle"
              aria-expanded={columnsOpen}
              title="Choose which columns this analysis uses"
              onClick={() => setColumnsOpen((v) => !v)}
            >
              Columns ({includedColumns.size}/{selectableCols.length})
            </button>
          )}
        </div>

        {/* Clean Action Buttons: Methods, R / Python, Plot Results → */}
        <div className="sc-row" style={{ gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            data-testid="analysis-copy-methods"
            title="Copy manuscript-ready statistical Methods paragraph to clipboard"
            disabled={!result}
            onClick={() => void handleCopyMethods()}
          >
            <Icon name="copy" size={12} />
            <span>Methods</span>
          </button>

          <button
            type="button"
            className="sc-btn sc-btn-sm"
            data-testid="analysis-eject-code"
            title="Inspect or export reproducible R and Python analysis code"
            onClick={() => s.setActiveModal('code-eject')}
          >
            <Icon name="code" size={12} />
            <span>R / Python</span>
          </button>

          <button
            type="button"
            className="sc-btn sc-btn-primary sc-btn-sm"
            data-testid="analysis-plot-results"
            title="Create a linked publication graph from this analysis"
            onClick={() => s.addPlot(analysis.sourceId, { analysisId: analysis.id, name: `${analysis.name} Plot` })}
          >
            <Icon name="graph" size={12} />
            <span>Plot Results →</span>
          </button>
        </div>
      </div>

      {showColumnToggle && columnsOpen && (
        <div className="sc-analysis-bar" data-testid="analysis-columns-strip" style={{ flexWrap: 'nowrap' }}>
          <ColumnChips
            cols={selectableCols}
            selected={includedColumns}
            min={minColumns ?? 1}
            testIdPrefix="analysis"
            lockedId={postHocControlId}
            onChange={changeColumns}
          />
        </div>
      )}

      {/* Main Scrollable Dashboard Body */}
      <div className="sc-analysis-body">
        {!result ? (
          <div className="sc-empty-state">
            <div className="sc-empty-state-title">Analysis Pending</div>
            <div className="sc-empty-state-sub">
              {twoSampleGroupProblem ??
                'Source table is empty or incompatible with the selected statistical model.'}
            </div>
          </div>
        ) : (
          <>
            {/* Optional Multi-Series Chip Switcher for Hero KPI Focus on Curve Fits */}
            {result.kind === 'nonlinear_regression' && result.fits.length > 1 && (
              <div className="sc-spread" style={{ gap: 8, flexWrap: 'wrap' }}>
                <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <span className="sc-section-muted">Headline Series</span>
                  {result.fits.map((fit, idx) => (
                    <button
                      key={fit.seriesId}
                      type="button"
                      className={`sc-chip ${selectedFitIndex === idx ? 'active' : ''}`}
                      onClick={() => setSelectedFitIndex(idx)}
                    >
                      {fit.seriesName}
                    </button>
                  ))}
                </div>
                <span className="sc-badge sc-badge-pill sc-badge-fit">
                  {result.ciMethod === 'profile_likelihood' ? 'Profile-Likelihood 95% CI' : 'Asymptotic 95% CI'}
                </span>
              </div>
            )}

            {/* 2. Hero KPI Summary Strip */}
            {heroKpis.length > 0 && (
              <div className="sc-kpi-grid" data-testid="analysis-kpi-strip">
                {heroKpis.map((kpi) => {
                  const toneColor =
                    kpi.tone === 'success'
                      ? 'var(--success)'
                      : kpi.tone === 'warn'
                        ? 'var(--amber)'
                        : kpi.tone === 'fit'
                          ? 'var(--fit)'
                          : kpi.tone === 'accent'
                            ? 'var(--accent)'
                            : 'var(--ink)';
                  const toneClass = kpi.tone && kpi.tone !== 'neutral' ? kpi.tone : '';
                  return (
                    <div
                      key={kpi.id}
                      className={`sc-kpi-card ${toneClass}`.trim()}
                      data-testid={`analysis-kpi-${kpi.id}`}
                      onClick={kpi.onClick}
                      onKeyDown={
                        kpi.onClick
                          ? (e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                kpi.onClick?.();
                              }
                            }
                          : undefined
                      }
                      role={kpi.onClick ? 'button' : undefined}
                      tabIndex={kpi.onClick ? 0 : undefined}
                      style={kpi.onClick ? { cursor: 'pointer' } : undefined}
                    >
                      <div className="sc-kpi-label">
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {kpi.label}
                        </span>
                        {kpi.badge && (
                          <span className={`sc-badge sc-badge-pill ${badgeToneClass(kpi.badge.tone)}`}>
                            {kpi.badge.text}
                          </span>
                        )}
                      </div>
                      <div
                        className="sc-kpi-value"
                        style={{
                          color: toneColor,
                          fontVariantNumeric: 'lining-nums tabular-nums',
                        }}
                        title={kpi.value}
                      >
                        {kpi.value}
                      </div>
                      {kpi.sub && (
                        <div className="sc-kpi-sub" title={kpi.sub}>
                          {kpi.sub}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* 3. Clean 3-Tab Segmented Control */}
            <div className="sc-analysis-subbar">
              <div
                className="sc-subtabs"
                role="tablist"
                aria-label="Analysis sections"
                data-testid="analysis-subtabs"
                data-active-index={activeTab === 'results' ? 0 : activeTab === 'diagnostics' ? 1 : 2}
                style={{
                  ['--seg-index' as string]: activeTab === 'results' ? 0 : activeTab === 'diagnostics' ? 1 : 2,
                  ['--seg-count' as string]: 3,
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'results'}
                  className={`sc-subtab ${activeTab === 'results' ? 'active' : ''}`}
                  data-testid="analysis-tab-results"
                  title="Best-fit parameters, p-values, unknowns interpolation, and curve comparisons"
                  onClick={() => setActiveTab('results')}
                >
                  <span>Results</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'diagnostics'}
                  className={`sc-subtab ${activeTab === 'diagnostics' ? 'active' : ''}`}
                  data-testid="analysis-tab-diagnostics"
                  title="Normality, variance, runs test, and ROUT outlier flags"
                  onClick={() => setActiveTab('diagnostics')}
                >
                  <span>Diagnostics &amp; Assumptions</span>
                  {liveDiagnostics.issueCount > 0 && (
                    <span className="sc-badge sc-badge-pill sc-badge-warn" style={{ marginLeft: 2 }}>
                      {liveDiagnostics.issueCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'settings'}
                  className={`sc-subtab ${activeTab === 'settings' ? 'active' : ''}`}
                  data-testid="analysis-tab-settings"
                  title="Model constraints, weighting, confidence intervals, and test options"
                  onClick={() => setActiveTab('settings')}
                >
                  <Icon name="sliders" size={12} />
                  <span>Settings</span>
                </button>
              </div>

              {methodSignature && (
                <button
                  type="button"
                  className="sc-provenance-pill"
                  data-testid="analysis-provenance-pill"
                  aria-expanded={provenanceOpen}
                  aria-controls={`provenance-detail-${analysis.id}`}
                  title="Inspect exact mathematical formula, literature citation, R/Python equivalents, and Prism parity notes"
                  onClick={() => setProvenanceOpen((v) => !v)}
                >
                  <span className={`sc-provenance-dot ${methodSignature.prismParityStatus}`} aria-hidden="true" />
                  <span className="sc-provenance-pill-label">Formula &amp; Parity</span>
                  <span className="sc-provenance-pill-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="sc-provenance-pill-status">
                    {parityPillStatusLabel(methodSignature.prismParityStatus)}
                  </span>
                  <Icon name={provenanceOpen ? 'chevron-down' : 'chevron-right'} size={12} />
                </button>
              )}
            </div>

            {provenanceOpen && methodSignature && (
              <AnalysisProvenancePanel
                id={`provenance-detail-${analysis.id}`}
                signature={methodSignature}
                onClose={() => setProvenanceOpen(false)}
              />
            )}

            {/* Tab Panel Body with smooth spring entrance */}
            <div key={activeTab} className="sc-view-enter">
              {activeTab === 'results' && (
                <ResultsTabPanel
                  analysis={analysis}
                  result={result}
                  sourceTable={sourceTable}
                  rawTable={rawTable}
                  selectedFitIndex={selectedFitIndex}
                  xUnits={sourceTable?.kind === 'xy' ? sourceTable.xUnits : undefined}
                />
              )}

              {activeTab === 'diagnostics' && (
                <DiagnosticsTabPanel
                  analysis={analysis}
                  result={result}
                  rawTable={rawTable}
                  diag={liveDiagnostics}
                />
              )}

              {activeTab === 'settings' && (
                <SettingsTabPanel analysis={analysis} groupedEquations={groupedEquations} twoSampleGroups={twoSampleGroups} />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
 * Tab 1: Results (Scannable Tables, Parameters, Post-Hoc Contrasts)
 * ============================================================================ */

function InterpolateUnknownsCard({
  analysis,
  result,
  sourceTable,
  selectedFitIndex,
  xUnits,
}: {
  analysis: AnalysisNode;
  result: NonlinearRegressionResult;
  sourceTable: DataTable | undefined;
  selectedFitIndex: number;
  xUnits?: string;
}) {
  const s = useStudio();
  const spec = analysis.spec.kind === 'nonlinear_regression' ? analysis.spec : null;
  const savedInterp = spec?.interpolateUnknowns;
  const [open, setOpen] = useState(() => Boolean(savedInterp && savedInterp.values.length > 0));
  const [seriesIdx, setSeriesIdx] = useState(selectedFitIndex);
  const [direction, setDirection] = useState<'x_from_y' | 'y_from_x'>(
    () => savedInterp?.direction ?? 'x_from_y',
  );
  const [rawInput, setRawInput] = useState(() =>
    savedInterp && savedInterp.values.length > 0 ? savedInterp.values.join(', ') : '',
  );
  const [initializedForId, setInitializedForId] = useState<string | null>(() =>
    savedInterp && savedInterp.values.length > 0 ? analysis.id : null,
  );

  useEffect(() => {
    setSeriesIdx(Math.min(selectedFitIndex, Math.max(0, result.fits.length - 1)));
  }, [selectedFitIndex, result.fits.length]);

  useEffect(() => {
    const nextSaved =
      analysis.spec.kind === 'nonlinear_regression' ? analysis.spec.interpolateUnknowns : undefined;
    if (nextSaved && nextSaved.values.length > 0) {
      setOpen(true);
      setDirection(nextSaved.direction);
      setRawInput(nextSaved.values.join(', '));
      setInitializedForId(analysis.id);
    } else {
      setOpen(false);
      setDirection('x_from_y');
      setRawInput('');
      setInitializedForId(null);
    }
  }, [analysis.id]);

  const activeFit = result.fits[seriesIdx] ?? result.fits[0];
  const eq = useMemo(() => (spec ? resolveNlregEquation(spec) : null), [spec]);
  const logX = useMemo(() => isLogXCurve(result, sourceTable), [result, sourceTable]);
  const concUnit = useMemo(
    () => inferConcUnit(xUnits, sourceTable?.kind === 'xy' ? sourceTable.xTitle : undefined),
    [xUnits, sourceTable],
  );

  const persistInterpolation = (nextDir: 'x_from_y' | 'y_from_x', nextRaw: string) => {
    if (!spec) return;
    const nextVals = parseUnknownValues(nextRaw);
    const prev = spec.interpolateUnknowns;
    const sameValues =
      prev !== undefined &&
      prev.direction === nextDir &&
      prev.values.length === nextVals.length &&
      prev.values.every((v, idx) => v === nextVals[idx]);
    if (nextVals.length === 0 && !prev) return;
    if (sameValues) return;

    s.updateAnalysisSpec(
      analysis.id,
      (cur) =>
        cur.kind === 'nonlinear_regression'
          ? {
              ...cur,
              interpolateUnknowns:
                nextVals.length > 0 ? { direction: nextDir, values: nextVals } : undefined,
            }
          : cur,
      nextVals.length > 0
        ? `Updated unknown interpolation (${nextVals.length} value${nextVals.length === 1 ? '' : 's'})`
        : 'Cleared unknown interpolation',
    );
  };

  const handleToggle = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next && initializedForId !== analysis.id && rawInput.trim() === '') {
        const sample = computeMidCurveSample(activeFit, direction);
        setRawInput(sample);
        setInitializedForId(analysis.id);
        persistInterpolation(direction, sample);
      }
      return next;
    });
  };

  const parsedValues = useMemo(() => (open ? parseUnknownValues(rawInput) : []), [open, rawInput]);

  const interpolatedRows = useMemo<InterpolatedPoint[]>(() => {
    if (!open || !activeFit || !spec || parsedValues.length === 0) return [];
    const xs = activeFit.residuals.map((r) => r.x).filter(Number.isFinite);
    const curveXs = activeFit.curvePoints.map((p) => p.x).filter(Number.isFinite);
    const allXs = xs.length > 0 ? xs : curveXs;
    const dataXRange: [number, number] =
      allXs.length >= 2 ? [Math.min(...allXs), Math.max(...allXs)] : [-12, 12];
    const confidenceLevel = 1 - (spec.alpha ?? 0.05);

    if (!eq) {
      // Linear Deming / Passing-Bablok fallback
      const slope = activeFit.parameters.find((p) => p.name === 'Slope')?.value;
      const intercept = activeFit.parameters.find((p) => p.name === 'YIntercept')?.value;
      if (slope === undefined || intercept === undefined || !Number.isFinite(slope) || !Number.isFinite(intercept)) {
        return [];
      }
      return parsedValues.map((val) => {
        const out = direction === 'x_from_y' ? (Math.abs(slope) > 1e-15 ? (val - intercept) / slope : Number.NaN) : slope * val + intercept;
        const xCheck = direction === 'x_from_y' ? out : val;
        return {
          input: val,
          interpolated: out,
          se: Number.NaN,
          ciLower: Number.NaN,
          ciUpper: Number.NaN,
          extrapolated: Number.isFinite(xCheck) ? xCheck < dataXRange[0] || xCheck > dataXRange[1] : true,
        };
      });
    }

    const datasets = extractNlregDatasets(sourceTable, result, spec);
    const ds = datasets.find((d) => d.id === activeFit.seriesId) ?? datasets[seriesIdx];
    const fitAdapter = buildFitAdapterForInterpolation(activeFit, eq, confidenceLevel, ds, spec);
    if (!fitAdapter) return [];
    try {
      return interpolateUnknowns({
        direction,
        values: parsedValues,
        equation: eq,
        fit: fitAdapter,
        dataXRange,
        confidenceLevel,
      });
    } catch {
      return [];
    }
  }, [open, activeFit, spec, eq, parsedValues, direction, sourceTable, result, seriesIdx]);

  const handleCopyCsv = async () => {
    if (interpolatedRows.length === 0) return;
    const isXFromY = direction === 'x_from_y';
    const headers = isXFromY
      ? logX
        ? ['Unknown_Y', 'Interpolated_X', 'CI95_Lower_X', 'CI95_Upper_X', 'Antilog_Conc', 'Antilog_CI95_Lower', 'Antilog_CI95_Upper', 'Status']
        : ['Unknown_Y', 'Interpolated_X', 'CI95_Lower_X', 'CI95_Upper_X', 'Status']
      : ['Input_X', 'Predicted_Y', 'CI95_Lower_Y', 'CI95_Upper_Y', 'Status'];

    const lines = [headers.join(',')];
    for (const pt of interpolatedRows) {
      const ok = Number.isFinite(pt.interpolated);
      const status = !ok ? 'out_of_range' : pt.extrapolated ? 'extrapolated' : 'in_range';
      const cols: string[] = [
        String(pt.input),
        ok ? fmtNum(pt.interpolated, 5) : '',
        Number.isFinite(pt.ciLower) ? fmtNum(pt.ciLower, 5) : '',
        Number.isFinite(pt.ciUpper) ? fmtNum(pt.ciUpper, 5) : '',
      ];
      if (isXFromY && logX) {
        cols.push(
          ok ? `"${formatConcentrationFromLog10(pt.interpolated, concUnit)}"` : '',
          Number.isFinite(pt.ciLower) ? `"${formatConcentrationFromLog10(pt.ciLower, concUnit)}"` : '',
          Number.isFinite(pt.ciUpper) ? `"${formatConcentrationFromLog10(pt.ciUpper, concUnit)}"` : '',
        );
      }
      cols.push(status);
      lines.push(cols.join(','));
    }
    const ok = await copyToClipboard(lines.join('\n'));
    s.notify(ok ? `Copied ${interpolatedRows.length} interpolated value(s) as CSV` : 'Could not access clipboard');
  };

  const showAntilog = direction === 'x_from_y' && logX;

  return (
    <div className="sc-card" data-testid="analysis-interpolate-card">
      <div
        className="sc-card-head"
        style={!open ? { borderBottom: 'none', paddingTop: 7, paddingBottom: 7 } : undefined}
      >
        <div className="sc-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`sc-chip ${open ? 'active' : ''}`}
            data-testid="analysis-interpolate-toggle"
            aria-expanded={open}
            title="Paste unknown ELISA, BCA, or qPCR Y readings to interpolate X and concentration with 95% CI"
            onClick={handleToggle}
          >
            <Icon name="flask" size={12} />
            <span>Interpolate Unknowns</span>
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
          </button>
          {!open && (
            <span style={{ fontSize: 11.5, color: 'var(--mute)' }}>
              ELISA · BCA · qPCR standard curve{logX ? ' (with 10^X concentration)' : ''}
            </span>
          )}
        </div>

        {open && (
          <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {result.fits.length > 1 && (
              <select
                className="sc-select"
                aria-label="Standard curve series"
                title="Select which fitted standard curve to interpolate against"
                style={{ height: 24, fontSize: 11.5 }}
                value={String(seriesIdx)}
                onChange={(e) => setSeriesIdx(Number(e.target.value))}
              >
                {result.fits.map((f, idx) => (
                  <option key={f.seriesId} value={idx}>
                    {f.seriesName}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className={`sc-chip ${direction === 'x_from_y' ? 'active' : ''}`}
              title="Interpolate unknown X concentration from measured Y response"
              onClick={() => {
                if (direction !== 'x_from_y') {
                  let nextRaw = rawInput;
                  if (rawInput.trim() === '' || rawInput === computeMidCurveSample(activeFit, 'y_from_x')) {
                    nextRaw = computeMidCurveSample(activeFit, 'x_from_y');
                    setRawInput(nextRaw);
                  }
                  setDirection('x_from_y');
                  persistInterpolation('x_from_y', nextRaw);
                }
              }}
            >
              X from Y
            </button>
            <button
              type="button"
              className={`sc-chip ${direction === 'y_from_x' ? 'active' : ''}`}
              title="Predict Y response from given X values"
              onClick={() => {
                if (direction !== 'y_from_x') {
                  let nextRaw = rawInput;
                  if (rawInput.trim() === '' || rawInput === computeMidCurveSample(activeFit, 'x_from_y')) {
                    nextRaw = computeMidCurveSample(activeFit, 'y_from_x');
                    setRawInput(nextRaw);
                  }
                  setDirection('y_from_x');
                  persistInterpolation('y_from_x', nextRaw);
                }
              }}
            >
              Y from X
            </button>
            <button
              type="button"
              className="sc-btn sc-btn-sm"
              data-testid="analysis-interp-copy-csv"
              title="Copy interpolated values and 95% confidence intervals as CSV"
              disabled={interpolatedRows.length === 0}
              onClick={() => void handleCopyCsv()}
            >
              <Icon name="copy" size={12} />
              <span>Copy CSV</span>
            </button>
          </div>
        )}
      </div>

      {open && (
        <div
          className="sc-card-body sc-interp-panel sc-view-enter"
          style={{ border: 0, borderRadius: 0 }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="sc-spread" style={{ gap: 8, flexWrap: 'wrap' }}>
              <label htmlFor={`interp-input-${analysis.id}`} style={{ fontSize: 11.5, color: 'var(--mute)' }}>
                {direction === 'x_from_y'
                  ? 'Paste unknown Y values (comma, space, or newline separated)'
                  : 'Paste X values to predict Y (comma, space, or newline separated)'}
              </label>
              <div className="sc-row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="sc-chip"
                  title="Fill three mid-curve sample readings to preview interpolation"
                  onClick={() => {
                    const sample = computeMidCurveSample(activeFit, direction);
                    setRawInput(sample);
                    persistInterpolation(direction, sample);
                  }}
                >
                  Mid-curve sample
                </button>
                {rawInput.trim() !== '' && (
                  <button
                    type="button"
                    className="sc-chip"
                    title="Clear all pasted unknown readings"
                    onClick={() => {
                      setRawInput('');
                      persistInterpolation(direction, '');
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
            <textarea
              id={`interp-input-${analysis.id}`}
              className="sc-textarea sc-mono"
              rows={2}
              data-testid="analysis-interp-input"
              aria-label="Unknown values to interpolate"
              placeholder={direction === 'x_from_y' ? '50, 75, 25' : '-8, -7, -6'}
              value={rawInput}
              onChange={(e) => {
                const nextRaw = e.target.value;
                setRawInput(nextRaw);
                persistInterpolation(direction, nextRaw);
              }}
              onBlur={() => persistInterpolation(direction, rawInput)}
            />
          </div>

          {interpolatedRows.length > 0 ? (
            <div style={{ overflowX: 'auto' }}>
              <table className="sc-stat-table" data-testid="analysis-interp-table">
                <thead>
                  <tr>
                    <th className="num">{direction === 'x_from_y' ? 'Unknown Y' : 'Input X'}</th>
                    <th className="num">{direction === 'x_from_y' ? 'Interpolated X' : 'Predicted Y'}</th>
                    <th className="num">95% CI</th>
                    {showAntilog && <th className="num">Concentration (10^X)</th>}
                    {showAntilog && <th className="num">95% CI (Conc.)</th>}
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {interpolatedRows.map((pt, idx) => {
                    const valid = Number.isFinite(pt.interpolated);
                    const hasCi = Number.isFinite(pt.ciLower) && Number.isFinite(pt.ciUpper);
                    return (
                      <tr key={`${idx}-${pt.input}`}>
                        <td className="num sc-mono">{fmtNum(pt.input, 4)}</td>
                        <td className="num sc-mono" style={{ fontWeight: 600 }}>
                          {valid ? fmtNum(pt.interpolated, 4) : '—'}
                        </td>
                        <td className="num sc-mono">
                          {valid && hasCi ? `[${fmtNum(pt.ciLower, 4)}, ${fmtNum(pt.ciUpper, 4)}]` : '—'}
                        </td>
                        {showAntilog && (
                          <td className="num sc-mono" style={{ fontWeight: 600, color: 'var(--fit)' }}>
                            {valid ? formatConcentrationFromLog10(pt.interpolated, concUnit) : '—'}
                          </td>
                        )}
                        {showAntilog && (
                          <td className="num sc-mono">
                            {valid && hasCi
                              ? `${formatConcentrationFromLog10(pt.ciLower, concUnit)} – ${formatConcentrationFromLog10(pt.ciUpper, concUnit)}`
                              : '—'}
                          </td>
                        )}
                        <td>
                          {!valid ? (
                            <span className="sc-badge sc-badge-warn">Out of range</span>
                          ) : pt.extrapolated ? (
                            <span className="sc-badge sc-badge-warn">Extrapolated</span>
                          ) : (
                            <span className="sc-badge sc-badge-success">In range</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div style={{ fontSize: 11.5, color: 'var(--mute)' }}>
              Enter one or more numeric {direction === 'x_from_y' ? 'Y' : 'X'} values above to compute live interpolated estimates with 95% confidence intervals.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CompareFitsCard({
  analysis,
  result,
  sourceTable,
}: {
  analysis: AnalysisNode;
  result: NonlinearRegressionResult;
  sourceTable: DataTable | undefined;
}) {
  const s = useStudio();
  const spec = analysis.spec.kind === 'nonlinear_regression' ? analysis.spec : null;
  const eq = useMemo(() => (spec ? resolveNlregEquation(spec) : null), [spec]);
  const defaultParam = useMemo(() => {
    if (spec?.compareWith?.mode === 'shared_parameters' && spec.compareWith.sharedParams?.length) {
      if (spec.compareWith.sharedParams.length === 1) return spec.compareWith.sharedParams[0]!;
      return '__all__';
    }
    return pickDefaultCompareParam(eq, result.fits[0]);
  }, [spec, eq, result.fits]);
  const [selectedParam, setSelectedParam] = useState<string>(defaultParam);
  const [liveResult, setLiveResult] = useState<{
    sharedLabel: string;
    comparison: UnifiedModelComparisonResult;
  } | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedParam(defaultParam);
    setLiveResult(null);
    setCompareError(null);
  }, [analysis.id, result.equationId, defaultParam]);

  const freeParamNames = useMemo(() => {
    const fixedSet = new Set(result.fits[0]?.parameters.filter((p) => p.constraint === 'fixed').map((p) => p.name) ?? []);
    const names = eq ? eq.parameters.map((p) => p.name) : result.fits[0]?.parameters.map((p) => p.name) ?? [];
    return names.filter((n) => !fixedSet.has(n));
  }, [eq, result.fits]);

  const handleRunCompare = () => {
    if (!spec || !eq || result.fits.length < 2) return;
    try {
      const datasets = extractNlregDatasets(sourceTable, result, spec).filter((d) => d.x.length >= 2);
      if (datasets.length < 2) {
        setCompareError('Need at least 2 series with finite points to compare curves.');
        return;
      }
      const alpha = spec.alpha ?? 0.05;
      const confidenceLevel = 1 - alpha;
      const weighting = (spec.weighting ?? 'none') as NlregWeightingMode;
      const robustLoss = spec.robustLoss ?? 'none';
      const { nlregConstraints, initialValues } = convertSpecConstraints(spec);

      const targetShared = selectedParam === '__all__' ? freeParamNames : [selectedParam];
      if (targetShared.length === 0) {
        setCompareError('No free parameters available to compare across curves.');
        return;
      }

      const gInputs: GlobalDatasetInput[] = datasets.map((d) => ({
        id: d.id,
        name: d.name,
        x: d.x,
        y: d.y,
        ...(d.sd ? { sd: d.sd } : {}),
        ...(d.nReplicates ? { nReplicates: d.nReplicates } : {}),
      }));

      const nullGlobal = fitGlobalNonlinear(gInputs, eq, {
        sharedParameters: targetShared,
        constraints: nlregConstraints,
        initialValues,
        weighting,
        robustLoss,
        confidenceLevel,
      });

      const sepFits = datasets.map((d) =>
        fitNonlinear(d.x, d.y, eq, {
          constraints: nlregConstraints,
          initialValues,
          weighting,
          ...(d.sd ? { sd: d.sd } : {}),
          ...(d.nReplicates ? { nReplicates: d.nReplicates } : {}),
          robustLoss,
          confidenceLevel,
        }),
      );

      const ssAlt = sepFits.reduce((acc, f) => acc + f.ssWeighted, 0);
      const dfAlt = sepFits.reduce((acc, f) => acc + f.df, 0);
      const nFreeAlt = sepFits.reduce((acc, f) => acc + f.nFreeParams, 0);

      const sharedLabel = selectedParam === '__all__' ? 'all parameters' : selectedParam;
      const cmp = compareModels({
        nullModel: {
          name: `Shared ${sharedLabel}`,
          n: nullGlobal.totalN,
          nFreeParams: nullGlobal.nFreeParams,
          ssWeighted: nullGlobal.ssWeighted,
          df: nullGlobal.df,
        },
        altModel: {
          name: 'Individual curves',
          n: nullGlobal.totalN,
          nFreeParams: nFreeAlt,
          ssWeighted: ssAlt,
          df: dfAlt,
        },
        method: 'extra_ss_f',
        alpha,
      });

      setLiveResult({ sharedLabel, comparison: cmp });
      setCompareError(null);
      s.updateAnalysisSpec(
        analysis.id,
        (cur) =>
          cur.kind === 'nonlinear_regression'
            ? {
                ...cur,
                compareWith: {
                  mode: 'shared_parameters',
                  sharedParams: targetShared,
                  method: 'extra_ss_f',
                },
              }
            : cur,
        `Compare curves (shared ${sharedLabel})`,
      );
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : String(err));
    }
  };

  // Unify live F-test/AICc run with pre-computed DAG modelComparison (e.g., dose-response-4pl fixture)
  const displayCmp = liveResult
    ? {
        preferredModel: liveResult.comparison.preferredModel,
        fStatistic: liveResult.comparison.fTest?.fStat,
        dfNum: liveResult.comparison.fTest?.dfNum,
        dfDen: liveResult.comparison.fTest?.dfDen,
        pValue: liveResult.comparison.fTest?.pValue,
        deltaAicc: liveResult.comparison.deltaAicc,
        probabilityAlternative: liveResult.comparison.probabilityAlternative,
        sharedLabel: liveResult.sharedLabel,
      }
    : result.modelComparison
      ? {
          preferredModel: result.modelComparison.preferredModel,
          fStatistic: result.modelComparison.fStatistic,
          dfNum: result.modelComparison.dfNum,
          dfDen: result.modelComparison.dfDen,
          pValue: result.modelComparison.pValue,
          deltaAicc: result.modelComparison.deltaAicc,
          probabilityAlternative: result.modelComparison.probabilityAlternative,
          sharedLabel:
            spec?.compareWith?.mode === 'shared_parameters' && spec.compareWith.sharedParams?.length
              ? spec.compareWith.sharedParams.join(', ')
              : selectedParam === '__all__'
                ? 'all parameters'
                : selectedParam,
        }
      : null;

  const differs = displayCmp?.preferredModel === 'alternative';
  const verdictLine = displayCmp
    ? displayCmp.fStatistic !== undefined && displayCmp.pValue !== undefined
      ? `${differs ? 'Curves differ significantly' : 'Curves do not differ significantly'} (${displayCmp.sharedLabel}): Extra sum-of-squares F(${fmtDf(displayCmp.dfNum)}, ${fmtDf(displayCmp.dfDen)}) = ${fmtNum(displayCmp.fStatistic, 3)}, p = ${fmtP(displayCmp.pValue)}, ΔAICc = ${fmtNum(displayCmp.deltaAicc, 2)}`
      : `${differs ? 'Individual curves preferred' : `Shared ${displayCmp.sharedLabel} preferred`}: ΔAICc = ${fmtNum(displayCmp.deltaAicc, 2)}, P(Alt) = ${(displayCmp.probabilityAlternative * 100).toFixed(1)}%`
    : null;

  return (
    <div className="sc-card" data-testid="analysis-compare-fits-card">
      <div className="sc-card-head" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div className="sc-row" style={{ gap: 8 }}>
          <span className="sc-card-title">Compare Fits (F-test / AICc) · Model Comparison</span>
          {displayCmp && (
            <span className={`sc-badge ${differs ? 'sc-badge-success' : 'sc-badge-accent'}`}>
              {differs ? 'Curves Differ' : 'Shared Fit Preferred'}
            </span>
          )}
        </div>

        {eq && (
          <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <select
              className="sc-select"
              data-testid="analysis-compare-param-select"
              aria-label="Parameter to share in curve comparison"
              title="Choose which parameter to hold equal across curves under the null model"
              style={{ height: 24, fontSize: 11.5 }}
              value={selectedParam}
              onChange={(e) => setSelectedParam(e.target.value)}
            >
              {freeParamNames.map((name) => (
                <option key={name} value={name}>
                  Shared {name}
                </option>
              ))}
              <option value="__all__">All parameters (1 curve)</option>
            </select>
            <button
              type="button"
              className="sc-btn sc-btn-sm sc-btn-fit"
              data-testid="analysis-compare-fits-btn"
              title="Run extra sum-of-squares F-test and AICc comparison across fitted curves"
              onClick={handleRunCompare}
            >
              <Icon name="activity" size={12} />
              <span>Compare Curves</span>
            </button>
          </div>
        )}
      </div>

      <div className="sc-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {compareError && <div className="sc-badge sc-badge-error">{compareError}</div>}

        {verdictLine && displayCmp ? (
          <>
            <div
              className="sc-compare-verdict"
              data-testid="analysis-compare-verdict"
              style={{ fontWeight: 500, color: 'var(--ink)' }}
            >
              {verdictLine}
            </div>
            <div className="sc-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {displayCmp.fStatistic !== undefined && (
                <span className="sc-badge">
                  F({fmtDf(displayCmp.dfNum)}, {fmtDf(displayCmp.dfDen)}) = {fmtNum(displayCmp.fStatistic, 4)}
                </span>
              )}
              {displayCmp.pValue !== undefined && (
                <span className={`sc-badge ${displayCmp.pValue < (spec?.alpha ?? 0.05) ? 'sc-badge-success' : ''}`}>
                  p = {fmtP(displayCmp.pValue)}
                </span>
              )}
              <span className="sc-badge">ΔAICc = {fmtNum(displayCmp.deltaAicc, 3)}</span>
              <span className="sc-badge">
                P(Alt) = {(displayCmp.probabilityAlternative * 100).toFixed(1)}%
              </span>
            </div>
          </>
        ) : (
          <div style={{ fontSize: 12, color: 'var(--mute)' }}>
            Compare shared <strong style={{ color: 'var(--ink)' }}>{selectedParam === '__all__' ? 'all parameters' : selectedParam}</strong> vs. individual curve fits across all {result.fits.length} series via extra sum-of-squares F-test &amp; AICc.
          </div>
        )}
      </div>
    </div>
  );
}

function ResultsTabPanel({
  analysis,
  result,
  sourceTable,
  rawTable,
  selectedFitIndex,
  xUnits,
}: {
  analysis: AnalysisNode;
  result: AnalysisResult;
  sourceTable: DataTable | undefined;
  rawTable: DataTable | undefined;
  selectedFitIndex: number;
  xUnits?: string;
}) {
  const s = useStudio();

  switch (result.kind) {
    case 'nonlinear_regression':
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="sc-card">
            <div className="sc-card-head">
              <span className="sc-card-title">
                {result.equationName} · <code className="sc-mono">{result.equationFormula}</code>
              </span>
              <div className="sc-row" style={{ gap: 6 }}>
                <span className="sc-badge sc-badge-fit">
                  {result.ciMethod === 'profile_likelihood' ? 'Profile-Likelihood 95% CI' : 'Asymptotic 95% CI'}
                </span>
                {result.isGlobalFit && <span className="sc-badge sc-badge-accent">Global Shared Fit</span>}
              </div>
            </div>
            <div className="sc-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {result.fits.map((fit) => (
                <div key={fit.seriesId} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 6 }}>
                    <strong style={{ color: 'var(--ink)', fontSize: 13 }}>{fit.seriesName}</strong>
                    <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <span
                        className={`sc-badge ${fit.converged && !fit.ambiguous ? 'sc-badge-success' : 'sc-badge-warn'}`}
                      >
                        {fit.ambiguous ? 'Ambiguous Fit' : fit.converged ? 'Converged' : 'Not Converged'}
                      </span>
                      <span className="sc-badge">R² = {fmtNum(fit.rSquared, 4)}</span>
                      <span className="sc-badge">Sy.x = {fmtNum(fit.syx, 4)}</span>
                      <span className="sc-badge">AICc = {fmtNum(fit.aicc, 3)}</span>
                      <span className="sc-badge">
                        n = {fit.nPoints} (df = {fit.df}
                        {fit.nExcluded > 0 ? `, ${fit.nExcluded} excl.` : ''})
                      </span>
                    </div>
                  </div>

                  <div style={{ overflowX: 'auto' }}>
                    <table className="sc-stat-table">
                      <thead>
                        <tr>
                          <th>Parameter</th>
                          <th className="num">Best-Fit</th>
                          <th className="num">SE</th>
                          <th className="num">95% CI Lower</th>
                          <th className="num">95% CI Upper</th>
                          <th>CI Status</th>
                          <th>Constraint</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fit.parameters.map((p) => {
                          const isUnbounded =
                            p.ciStatus === 'unbounded' ||
                            p.ciStatus === 'lower_unbounded' ||
                            p.ciStatus === 'upper_unbounded';
                          const isLogPotency = /^log(ic50|ec50|ki|kd)$/i.test(p.name);
                          const concUnit = inferConcUnit(
                            xUnits,
                            sourceTable?.kind === 'xy' ? sourceTable.xTitle : undefined,
                          );
                          return (
                            <tr key={p.name}>
                              <td className="sc-mono" style={{ fontWeight: 600 }}>
                                {p.name}
                                {isLogPotency && (
                                  <span style={{ marginLeft: 6, fontWeight: 400, color: 'var(--mute)', fontFamily: 'var(--font-sans)' }}>
                                    ({formatConcentrationFromLog10(p.value, concUnit)})
                                  </span>
                                )}
                              </td>
                              <td className="num" style={{ fontWeight: 600 }}>
                                {fmtNum(p.value, 5)}
                              </td>
                              <td className="num">{fmtNum(p.se, 4)}</td>
                              <td className="num">{p.ciLower !== null ? fmtNum(p.ciLower, 5) : '−∞'}</td>
                              <td className="num">{p.ciUpper !== null ? fmtNum(p.ciUpper, 5) : '+∞'}</td>
                              <td>
                                <span
                                  className={`sc-badge ${isUnbounded ? 'sc-badge-warn' : p.ciStatus === 'fixed' ? '' : 'sc-badge-success'}`}
                                  data-testid={isUnbounded ? `unbounded-badge-${p.name}` : undefined}
                                >
                                  {isUnbounded ? 'Unbounded' : p.ciStatus}
                                </span>
                              </td>
                              <td>{p.constraint}</td>
                            </tr>
                          );
                        })}
                        {(() => {
                          const concUnit = inferConcUnit(
                            xUnits,
                            sourceTable?.kind === 'xy' ? sourceTable.xTitle : undefined,
                          );
                          const logPot = fit.parameters.find((p) => /^log(ic50|ec50|ki|kd)$/i.test(p.name));
                          const antilogName = logPot ? logPot.name.replace(/^log/i, '') : null;
                          const hasExplicitAntilog =
                            antilogName !== null &&
                            fit.parameters.some((p) => p.name.toLowerCase() === antilogName.toLowerCase());
                          const topParam = fit.parameters.find((p) => p.name === 'Top');
                          const bottomParam = fit.parameters.find((p) => p.name === 'Bottom');
                          const hasExplicitSpan = fit.parameters.some((p) => p.name.toLowerCase() === 'span');
                          const spanVal =
                            topParam && bottomParam ? topParam.value - bottomParam.value : null;
                          const spanSe =
                            topParam?.se !== null &&
                            topParam?.se !== undefined &&
                            bottomParam?.se !== null &&
                            bottomParam?.se !== undefined &&
                            Number.isFinite(topParam.se) &&
                            Number.isFinite(bottomParam.se)
                              ? Math.hypot(topParam.se, bottomParam.se)
                              : null;
                          const spanHalfCi =
                            spanSe !== null && fit.df > 0
                              ? tQuantile(1 - (result.alpha ?? 0.05) / 2, fit.df) * spanSe
                              : null;

                          return (
                            <>
                              {logPot && antilogName && !hasExplicitAntilog && (
                                <tr key={`derived-${antilogName}`} data-testid={`derived-row-${antilogName.toLowerCase()}`}>
                                  <td className="sc-mono" style={{ fontWeight: 600, color: 'var(--fit)' }}>
                                    {antilogName}
                                    <span style={{ marginLeft: 6, fontWeight: 400, color: 'var(--mute)', fontFamily: 'var(--font-sans)' }}>
                                      (10^{logPot.name})
                                    </span>
                                  </td>
                                  <td className="num sc-mono" style={{ fontWeight: 600, color: 'var(--fit)' }}>
                                    {formatConcentrationFromLog10(logPot.value, concUnit)}
                                  </td>
                                  <td className="num">—</td>
                                  <td className="num sc-mono">
                                    {logPot.ciLower !== null
                                      ? formatConcentrationFromLog10(logPot.ciLower, concUnit)
                                      : '−∞'}
                                  </td>
                                  <td className="num sc-mono">
                                    {logPot.ciUpper !== null
                                      ? formatConcentrationFromLog10(logPot.ciUpper, concUnit)
                                      : '+∞'}
                                  </td>
                                  <td>
                                    <span
                                      className={`sc-badge ${
                                        logPot.ciStatus === 'unbounded' ||
                                        logPot.ciStatus === 'lower_unbounded' ||
                                        logPot.ciStatus === 'upper_unbounded'
                                          ? 'sc-badge-warn'
                                          : 'sc-badge-fit'
                                      }`}
                                    >
                                      {logPot.ciStatus === 'unbounded' ||
                                      logPot.ciStatus === 'lower_unbounded' ||
                                      logPot.ciStatus === 'upper_unbounded'
                                        ? 'Unbounded'
                                        : 'derived'}
                                    </span>
                                  </td>
                                  <td>derived</td>
                                </tr>
                              )}
                              {spanVal !== null && !hasExplicitSpan && (
                                <tr key="derived-span" data-testid="derived-row-span">
                                  <td className="sc-mono" style={{ fontWeight: 600 }}>
                                    Span
                                    <span style={{ marginLeft: 6, fontWeight: 400, color: 'var(--mute)', fontFamily: 'var(--font-sans)' }}>
                                      (Top − Bottom)
                                    </span>
                                  </td>
                                  <td className="num" style={{ fontWeight: 600 }}>
                                    {fmtNum(spanVal, 5)}
                                  </td>
                                  <td className="num">{spanSe !== null ? fmtNum(spanSe, 4) : '—'}</td>
                                  <td className="num">
                                    {spanHalfCi !== null ? fmtNum(spanVal - spanHalfCi, 5) : '—'}
                                  </td>
                                  <td className="num">
                                    {spanHalfCi !== null ? fmtNum(spanVal + spanHalfCi, 5) : '—'}
                                  </td>
                                  <td>
                                    <span className="sc-badge">derived</span>
                                  </td>
                                  <td>derived</td>
                                </tr>
                              )}
                            </>
                          );
                        })()}
                      </tbody>
                    </table>
                  </div>

                  {fit.derivedMetrics && Object.keys(fit.derivedMetrics).length > 0 && (
                    <div className="sc-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      {Object.entries(fit.derivedMetrics).map(([k, m]) => (
                        <span key={k} className="sc-badge">
                          <strong style={{ color: 'var(--ink)' }}>{k}:</strong> {fmtNum(m.value, 4)} {m.units ?? ''}
                          {m.ciLower !== undefined && m.ciUpper !== undefined
                            ? ` [${fmtNum(m.ciLower, 3)}, ${fmtNum(m.ciUpper, 3)}]`
                            : ''}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <InterpolateUnknownsCard
            analysis={analysis}
            result={result}
            sourceTable={sourceTable}
            selectedFitIndex={selectedFitIndex}
            xUnits={xUnits}
          />

          {result.fits.length >= 2 ? (
            <CompareFitsCard analysis={analysis} result={result} sourceTable={sourceTable} />
          ) : (
            result.modelComparison && (
              <div className="sc-card">
                <div className="sc-card-head">
                  <span className="sc-card-title">Model Comparison ({result.modelComparison.method.toUpperCase()})</span>
                  <span className="sc-badge sc-badge-accent">Preferred: {result.modelComparison.preferredModel}</span>
                </div>
                <div className="sc-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ fontSize: 12, color: 'var(--text)' }}>{result.modelComparison.summary}</div>
                  <div className="sc-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    {result.modelComparison.fStatistic !== undefined && (
                      <span className="sc-badge">
                        F({fmtDf(result.modelComparison.dfNum)}, {fmtDf(result.modelComparison.dfDen)}) ={' '}
                        {fmtNum(result.modelComparison.fStatistic, 4)}
                      </span>
                    )}
                    {result.modelComparison.pValue !== undefined && (
                      <span
                        className={`sc-badge ${result.modelComparison.pValue < 0.05 ? 'sc-badge-success' : ''}`}
                      >
                        p = {fmtP(result.modelComparison.pValue)}
                      </span>
                    )}
                    <span className="sc-badge">ΔAICc = {fmtNum(result.modelComparison.deltaAicc, 3)}</span>
                    <span className="sc-badge">
                      P(Alt) = {(result.modelComparison.probabilityAlternative * 100).toFixed(1)}%
                    </span>
                  </div>
                </div>
              </div>
            )
          )}
        </div>
      );

    case 'two_sample_test': {
      const spreadA = computeGroupSpreadFromTable(sourceTable, result.groupAId);
      const spreadB = computeGroupSpreadFromTable(sourceTable, result.groupBId);
      return (
        <div className="sc-card">
          <div className="sc-card-head">
            <span className="sc-card-title">
              {result.method.replaceAll('_', ' ').toUpperCase()} · {result.groupAName} vs. {result.groupBName}
            </span>
            <SigPill significant={result.significant} stars={result.stars} />
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="sc-stat-table">
              <thead>
                <tr>
                  <th>Group</th>
                  <th className="num">n</th>
                  <th className="num">Estimate</th>
                  <th className="num">SD</th>
                  <th className="num">SEM</th>
                  <th className="num">{result.differenceLabel}</th>
                  <th className="num">95% CI</th>
                  <th className="num">df</th>
                  <th className="num">Test Stat</th>
                  <th className="num">p-value</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td style={{ fontWeight: 600 }}>{result.groupAName}</td>
                  <td className="num">{result.nA}</td>
                  <td className="num">{fmtNum(result.estimateA, 4)}</td>
                  <td className="num">{spreadA ? fmtNum(spreadA.sd, 4) : '—'}</td>
                  <td className="num">{spreadA ? fmtNum(spreadA.sem, 4) : '—'}</td>
                  <td className="num" rowSpan={2}>
                    {fmtNum(result.difference, 4)}
                  </td>
                  <td className="num" rowSpan={2}>
                    [{fmtNum(result.ciLower, 4)}, {fmtNum(result.ciUpper, 4)}]
                  </td>
                  <td className="num" rowSpan={2}>
                    {fmtDf(result.df)}
                  </td>
                  <td className="num" rowSpan={2}>
                    {result.statisticName} = {fmtNum(result.statistic, 4)}
                  </td>
                  <td className="num" rowSpan={2} style={{ fontWeight: 600 }}>
                    {fmtP(result.pValue)}
                  </td>
                </tr>
                <tr>
                  <td style={{ fontWeight: 600 }}>{result.groupBName}</td>
                  <td className="num">{result.nB}</td>
                  <td className="num">{fmtNum(result.estimateB, 4)}</td>
                  <td className="num">{spreadB ? fmtNum(spreadB.sd, 4) : '—'}</td>
                  <td className="num">{spreadB ? fmtNum(spreadB.sem, 4) : '—'}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      );
    }

    case 'one_way_anova':
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="sc-card">
            <div className="sc-card-head">
              <span className="sc-card-title">1-Way ANOVA · {result.method.replaceAll('_', ' ')}</span>
              <div className="sc-row" style={{ gap: 6 }}>
                <span className="sc-badge">
                  {result.omnibus.statisticName} = {fmtNum(result.omnibus.statistic, 4)}
                </span>
                <SigPill significant={result.omnibus.significant} stars={result.omnibus.stars} />
              </div>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="sc-stat-table">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th className="num">SS</th>
                    <th className="num">df</th>
                    <th className="num">MS</th>
                    <th className="num">F</th>
                    <th className="num">p-value</th>
                  </tr>
                </thead>
                <tbody>
                  {result.table.map((row) => (
                    <tr key={row.source}>
                      <td style={{ fontWeight: 500 }}>{row.source}</td>
                      <td className="num">{fmtNum(row.ss, 4)}</td>
                      <td className="num">{fmtNum(row.df, 4)}</td>
                      <td className="num">{fmtNum(row.ms, 4)}</td>
                      <td className="num">{fmtNum(row.f, 4)}</td>
                      <td className="num">{fmtP(row.pValue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {result.postHoc && <PostHocTable postHoc={result.postHoc} />}
        </div>
      );

    case 'two_way_anova':
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="sc-card">
            <div className="sc-card-head">
              <span className="sc-card-title">2-Way ANOVA (Type {result.ssType} SS · {result.method})</span>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="sc-stat-table">
                <thead>
                  <tr>
                    <th>Effect</th>
                    <th className="num">SS</th>
                    <th className="num">df</th>
                    <th className="num">MS</th>
                    <th className="num">F</th>
                    <th className="num">η²p</th>
                    <th className="num">p-value</th>
                    <th>Sig.</th>
                  </tr>
                </thead>
                <tbody>
                  {result.effects.map((ef) => (
                    <tr key={ef.source}>
                      <td style={{ fontWeight: ef.significant ? 600 : 400 }}>{ef.label}</td>
                      <td className="num">{fmtNum(ef.ss, 4)}</td>
                      <td className="num">{fmtNum(ef.df, 4)}</td>
                      <td className="num">{fmtNum(ef.ms, 4)}</td>
                      <td className="num">{fmtNum(ef.f, 4)}</td>
                      <td className="num">{fmtNum(ef.partialEtaSquared, 3)}</td>
                      <td className="num">{fmtP(ef.pValue)}</td>
                      <td>{ef.stars ? <SigPill significant={ef.significant} stars={ef.stars} /> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {result.postHoc && <PostHocTable postHoc={result.postHoc} />}
        </div>
      );

    case 'reml_mixed':
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="sc-card">
            <div className="sc-card-head">
              <span className="sc-card-title">
                REML Mixed-Effects Model ({result.design.replaceAll('_', ' ')} · {result.dfMethod} df)
              </span>
              <div className="sc-row" style={{ gap: 6 }}>
                <span className={`sc-badge ${result.converged ? 'sc-badge-success' : 'sc-badge-warn'}`}>
                  {result.converged ? 'Converged' : 'Did Not Converge'}
                </span>
                {result.singularBoundary && <span className="sc-badge sc-badge-warn">Singular Boundary</span>}
              </div>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="sc-stat-table">
                <thead>
                  <tr>
                    <th>Fixed Effect (Type III)</th>
                    <th className="num">F</th>
                    <th className="num">df1</th>
                    <th className="num">df2 (Satterthwaite)</th>
                    <th className="num">p-value</th>
                    <th>Sig.</th>
                  </tr>
                </thead>
                <tbody>
                  {result.fixedEffects.map((fe) => (
                    <tr key={fe.source}>
                      <td style={{ fontWeight: fe.significant ? 600 : 400 }}>{fe.source}</td>
                      <td className="num">{fmtNum(fe.f, 4)}</td>
                      <td className="num">{fmtNum(fe.dfNum, 3)}</td>
                      <td className="num">{fmtNum(fe.dfDen, 3)}</td>
                      <td className="num">{fmtP(fe.pValue)}</td>
                      <td>
                        <SigPill significant={fe.significant} stars={fe.stars} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {result.marginalMeans.length > 0 && (
            <div className="sc-card">
              <div className="sc-card-head">
                <span className="sc-card-title">Estimated Marginal Means</span>
                <span className="sc-badge">{result.marginalMeans.length} level(s)</span>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="sc-stat-table">
                  <thead>
                    <tr>
                      <th>Level</th>
                      <th className="num">Estimate</th>
                      <th className="num">SE</th>
                      <th className="num">df</th>
                      <th className="num">95% CI</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.marginalMeans.map((mm) => (
                      <tr key={mm.id}>
                        <td>{mm.label}</td>
                        <td className="num">{fmtNum(mm.estimate, 4)}</td>
                        <td className="num">{fmtNum(mm.se, 4)}</td>
                        <td className="num">{fmtDf(mm.df)}</td>
                        <td className="num">
                          [{fmtNum(mm.ciLower, 4)}, {fmtNum(mm.ciUpper, 4)}]
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {result.postHoc && <PostHocTable postHoc={result.postHoc} />}
        </div>
      );

    case 'nested_model':
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="sc-card">
            <div className="sc-card-head">
              <span className="sc-card-title">
                Hierarchical Nested Model ({result.method.replaceAll('_', ' ')})
              </span>
              <div className="sc-row" style={{ gap: 6 }}>
                <span className="sc-badge">
                  {result.fixedEffect.statisticName} = {fmtNum(result.fixedEffect.statistic, 4)}
                </span>
                <SigPill significant={result.fixedEffect.significant} stars={result.fixedEffect.stars} />
              </div>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="sc-stat-table">
                <thead>
                  <tr>
                    <th>Condition</th>
                    <th className="num">Bio N</th>
                    <th className="num">Tech n</th>
                    <th className="num">Grand Mean</th>
                    <th className="num">SE</th>
                    <th className="num">95% CI</th>
                  </tr>
                </thead>
                <tbody>
                  {result.groupSummaries.map((g) => (
                    <tr key={g.groupId}>
                      <td style={{ fontWeight: 500 }}>{g.groupName}</td>
                      <td className="num">{g.nBioReplicates}</td>
                      <td className="num">{g.nTechTotal}</td>
                      <td className="num" style={{ fontWeight: 600 }}>
                        {fmtNum(g.grandMean, 4)}
                      </td>
                      <td className="num">{fmtNum(g.se, 4)}</td>
                      <td className="num">
                        [{fmtNum(g.ciLower, 4)}, {fmtNum(g.ciUpper, 4)}]
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {result.postHoc && <PostHocTable postHoc={result.postHoc} />}
        </div>
      );

    case 'survival':
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="sc-card">
            <div className="sc-card-head">
              <span className="sc-card-title">Kaplan–Meier Survival Analysis</span>
              {result.comparison && <SigPill significant={result.comparison.significant} stars={result.comparison.stars} />}
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="sc-stat-table">
                <thead>
                  <tr>
                    <th>Cohort Arm</th>
                    <th className="num">Total</th>
                    <th className="num">Events</th>
                    <th className="num">Censored</th>
                    <th className="num">Median Survival</th>
                    <th className="num">Brookmeyer-Crowley 95% CI</th>
                  </tr>
                </thead>
                <tbody>
                  {result.curves.map((c) => (
                    <tr key={c.armId}>
                      <td style={{ fontWeight: 500 }}>{c.armName}</td>
                      <td className="num">{c.nTotal}</td>
                      <td className="num">{c.nEvents}</td>
                      <td className="num">{c.nCensored}</td>
                      <td className="num" style={{ fontWeight: 600 }}>
                        {c.medianSurvival !== null ? fmtNum(c.medianSurvival, 4) : 'Not reached'}
                      </td>
                      <td className="num">
                        [{c.medianCiLower !== null ? fmtNum(c.medianCiLower, 4) : '—'},{' '}
                        {c.medianCiUpper !== null ? fmtNum(c.medianCiUpper, 4) : '—'}]
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {result.hazardRatio && (
            <div className="sc-card">
              <div className="sc-card-head">
                <span className="sc-card-title">Hazard Ratio Comparison</span>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="sc-stat-table">
                  <thead>
                    <tr>
                      <th>Estimator</th>
                      <th className="num">Hazard Ratio</th>
                      <th className="num">95% CI</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Mantel-Haenszel HR</td>
                      <td className="num" style={{ fontWeight: 600 }}>
                        {fmtNum(result.hazardRatio.mantelHaenszel.hr, 3)}
                      </td>
                      <td className="num">
                        [{fmtNum(result.hazardRatio.mantelHaenszel.ciLower, 3)},{' '}
                        {fmtNum(result.hazardRatio.mantelHaenszel.ciUpper, 3)}]
                      </td>
                    </tr>
                    <tr>
                      <td>Log-Rank HR</td>
                      <td className="num" style={{ fontWeight: 600 }}>
                        {fmtNum(result.hazardRatio.logRank.hr, 3)}
                      </td>
                      <td className="num">
                        [{fmtNum(result.hazardRatio.logRank.ciLower, 3)},{' '}
                        {fmtNum(result.hazardRatio.logRank.ciUpper, 3)}]
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      );

    case 'roc':
      return (
        <div className="sc-card">
          <div className="sc-card-head">
            <span className="sc-card-title">ROC Diagnostic Performance ({result.seMethod.toUpperCase()} SE)</span>
            {result.comparison && (
              <span className={`sc-badge ${result.comparison.significant ? 'sc-badge-success' : ''}`}>
                DeLong ΔAUC = {fmtNum(result.comparison.aucDiff, 3)}, p = {fmtP(result.comparison.pValue)}
              </span>
            )}
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="sc-stat-table">
              <thead>
                <tr>
                  <th>Biomarker Curve</th>
                  <th className="num">Ctrl / Case</th>
                  <th className="num">AUC</th>
                  <th className="num">SE</th>
                  <th className="num">95% CI</th>
                  <th className="num">p (vs 0.5)</th>
                  <th className="num">Youden J Cutoff</th>
                  <th className="num">Sens / Spec</th>
                </tr>
              </thead>
              <tbody>
                {result.curves.map((c) => (
                  <tr key={c.id}>
                    <td style={{ fontWeight: 500 }}>{c.name}</td>
                    <td className="num">
                      {c.nControl} / {c.nCase}
                    </td>
                    <td className="num" style={{ fontWeight: 600 }}>
                      {fmtNum(c.auc, 4)}
                    </td>
                    <td className="num">{fmtNum(c.se, 4)}</td>
                    <td className="num">
                      [{fmtNum(c.ciLower, 4)}, {fmtNum(c.ciUpper, 4)}]
                    </td>
                    <td className="num">{fmtP(c.pValue)}</td>
                    <td className="num">
                      {fmtNum(c.optimalCutoff.threshold, 4)} (J = {fmtNum(c.optimalCutoff.youdenJ, 3)})
                    </td>
                    <td className="num">
                      {(c.optimalCutoff.sensitivity * 100).toFixed(1)}% / {(c.optimalCutoff.specificity * 100).toFixed(1)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );

    case 'outliers':
      return <OutliersCard analysisName={analysis.name} outliers={result} rawTable={rawTable} />;

    case 'assumptions':
      return <AssumptionsCard assumptions={result} />;

    case 'descriptive':
      return (
        <div className="sc-card">
          <div className="sc-card-head">
            <span className="sc-card-title">Descriptive Statistics ({(result.ciLevel * 100).toFixed(0)}% CI)</span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="sc-stat-table">
              <thead>
                <tr>
                  <th>Group</th>
                  <th className="num">n (Excl)</th>
                  <th className="num">Mean</th>
                  <th className="num">SD</th>
                  <th className="num">SEM</th>
                  <th className="num">95% CI</th>
                  <th className="num">Median (IQR)</th>
                  <th className="num">CV%</th>
                </tr>
              </thead>
              <tbody>
                {result.groups.map((g) => (
                  <tr key={g.groupId}>
                    <td style={{ fontWeight: 500 }}>{g.groupName}</td>
                    <td className="num">
                      {g.n} {g.excluded > 0 ? `(${g.excluded}×)` : ''}
                    </td>
                    <td className="num" style={{ fontWeight: 600 }}>
                      {fmtNum(g.mean, 4)}
                    </td>
                    <td className="num">{fmtNum(g.sd, 4)}</td>
                    <td className="num">{fmtNum(g.sem, 4)}</td>
                    <td className="num">
                      [{fmtNum(g.ciLower, 4)}, {fmtNum(g.ciUpper, 4)}]
                    </td>
                    <td className="num">
                      {fmtNum(g.median, 4)} ({fmtNum(g.iqr, 3)})
                    </td>
                    <td className="num">
                      {g.cvPercent !== null && g.cvPercent !== undefined ? `${fmtNum(g.cvPercent, 3)}%` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );

    case 'one_sample_test':
      return (
        <div className="sc-card">
          <div className="sc-card-head">
            <span className="sc-card-title">One-Sample Test ({result.method.replaceAll('_', ' ')})</span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="sc-stat-table">
              <thead>
                <tr>
                  <th>Group</th>
                  <th className="num">n</th>
                  <th className="num">Estimate</th>
                  <th className="num">Diff vs Hyp.</th>
                  <th className="num">95% CI</th>
                  <th className="num">Stat</th>
                  <th className="num">p-value</th>
                  <th>Sig.</th>
                </tr>
              </thead>
              <tbody>
                {result.results.map((r) => (
                  <tr key={r.groupId}>
                    <td style={{ fontWeight: r.significant ? 600 : 400 }}>{r.groupName}</td>
                    <td className="num">{r.n}</td>
                    <td className="num">{fmtNum(r.sampleEstimate, 4)}</td>
                    <td className="num">{fmtNum(r.difference, 4)}</td>
                    <td className="num">
                      [{fmtNum(r.ciLower, 4)}, {fmtNum(r.ciUpper, 4)}]
                    </td>
                    <td className="num">
                      {r.statisticName} = {fmtNum(r.statistic, 4)}
                    </td>
                    <td className="num">{fmtP(r.pValue)}</td>
                    <td>
                      <SigPill significant={r.significant} stars={r.stars} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );

    case 'contingency':
      return (
        <div className="sc-card">
          <div className="sc-card-head">
            <span className="sc-card-title">
              Contingency Table Analysis ({result.rows}×{result.cols} · {result.method.replaceAll('_', ' ')})
            </span>
            <SigPill significant={result.significant} stars={result.stars} />
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="sc-stat-table">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th className="num">Estimate</th>
                  <th className="num">95% CI</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Total Observations (N)</td>
                  <td className="num">{result.totalN}</td>
                  <td className="num">—</td>
                </tr>
                {result.effectSizes?.oddsRatio && (
                  <tr>
                    <td>Odds Ratio ({result.effectSizes.oddsRatio.method})</td>
                    <td className="num" style={{ fontWeight: 600 }}>
                      {fmtNum(result.effectSizes.oddsRatio.estimate, 4)}
                    </td>
                    <td className="num">
                      [{fmtNum(result.effectSizes.oddsRatio.ciLower, 3)}, {fmtNum(result.effectSizes.oddsRatio.ciUpper, 3)}]
                    </td>
                  </tr>
                )}
                {result.effectSizes?.relativeRisk && (
                  <tr>
                    <td>Relative Risk</td>
                    <td className="num" style={{ fontWeight: 600 }}>
                      {fmtNum(result.effectSizes.relativeRisk.estimate, 4)}
                    </td>
                    <td className="num">
                      [{fmtNum(result.effectSizes.relativeRisk.ciLower, 3)}, {fmtNum(result.effectSizes.relativeRisk.ciUpper, 3)}]
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      );

    case 'correlation':
      return (
        <div className="sc-card">
          <div className="sc-card-head">
            <span className="sc-card-title">Correlation Pairs ({result.method.toUpperCase()})</span>
            <span className="sc-badge">{result.pairs.length} pair(s)</span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="sc-stat-table">
              <thead>
                <tr>
                  <th>Variable Pair</th>
                  <th className="num">n</th>
                  <th className="num">r / ρ / τ</th>
                  <th className="num">p-value</th>
                  <th className="num">FDR q</th>
                  <th>Sig.</th>
                </tr>
              </thead>
              <tbody>
                {result.pairs.map((p) => (
                  <tr key={`${p.varAId}-${p.varBId}`}>
                    <td style={{ fontWeight: p.significant ? 600 : 400 }}>
                      {p.varAName} × {p.varBName}
                    </td>
                    <td className="num">{p.n}</td>
                    <td className="num" style={{ fontWeight: 600 }}>
                      {fmtNum(p.r, 4)}
                    </td>
                    <td className="num">{fmtP(p.pValue)}</td>
                    <td className="num">{p.qValue !== undefined ? fmtP(p.qValue) : '—'}</td>
                    <td>
                      <SigPill significant={p.significant} stars={p.stars} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );

    case 'pca':
      return (
        <div className="sc-card">
          <div className="sc-card-head">
            <span className="sc-card-title">
              Principal Component Analysis ({result.standardize ? 'Standardized SVD' : 'Centered SVD'})
            </span>
            <span className="sc-badge">
              {result.nSamples} samples × {result.nVariables} vars
            </span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="sc-stat-table">
              <thead>
                <tr>
                  <th>Component</th>
                  <th className="num">Eigenvalue</th>
                  <th className="num">% Variance</th>
                  <th className="num">Cumulative %</th>
                </tr>
              </thead>
              <tbody>
                {result.eigenvalues.map((ev, i) => (
                  <tr key={`pc-${i}`}>
                    <td style={{ fontWeight: i < 2 ? 600 : 400 }}>PC{i + 1}</td>
                    <td className="num">{fmtNum(ev, 4)}</td>
                    <td className="num">{(result.varianceExplained[i] * 100).toFixed(2)}%</td>
                    <td className="num">{(result.cumulativeVariance[i] * 100).toFixed(2)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );
  }
  void s;
}

/* ============================================================================
 * Tab 2: Diagnostics & Assumptions (Normality, Variance, REML VC, ROUT Chips)
 * ============================================================================ */

function AssumptionsCard({ assumptions }: { assumptions: AssumptionsAnalysisResult }) {
  return (
    <div className="sc-card">
      <div className="sc-card-head">
        <span className="sc-card-title">Normality &amp; Homoscedasticity Diagnostics (α = {assumptions.alpha})</span>
        <span className="sc-badge">{assumptions.perGroup.length} group(s)</span>
      </div>
      <div className="sc-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ overflowX: 'auto' }}>
          <table className="sc-stat-table">
            <thead>
              <tr>
                <th>Group</th>
                <th className="num">n</th>
                <th className="num">Shapiro–Wilk W (p)</th>
                <th className="num">D&apos;Agostino K² (p)</th>
                <th className="num">Anderson–Darling A² (p)</th>
                <th>Preferred Dist.</th>
              </tr>
            </thead>
            <tbody>
              {assumptions.perGroup.map((g) => (
                <tr key={g.groupId}>
                  <td style={{ fontWeight: 500 }}>{g.groupName}</td>
                  <td className="num">{g.n}</td>
                  <td className="num">
                    {g.shapiroWilk ? (
                      <span className={`sc-badge ${g.shapiroWilk.passed ? 'sc-badge-success' : 'sc-badge-warn'}`}>
                        {fmtNum(g.shapiroWilk.w, 4)} (p={fmtP(g.shapiroWilk.pValue)})
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="num">
                    {g.dagostinoPearson
                      ? `${fmtNum(g.dagostinoPearson.k2, 3)} (p=${fmtP(g.dagostinoPearson.pValue)})`
                      : '—'}
                  </td>
                  <td className="num">
                    {g.andersonDarling
                      ? `${fmtNum(g.andersonDarling.a2, 3)} (p=${fmtP(g.andersonDarling.pValue)})`
                      : '—'}
                  </td>
                  <td>
                    {g.lognormality ? (
                      <span className={`sc-badge ${g.lognormality.preferred === 'lognormal' ? 'sc-badge-warn' : ''}`}>
                        {g.lognormality.preferred}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {assumptions.homoscedasticity && (
          <div className="sc-kpi-grid">
            {assumptions.homoscedasticity.brownForsythe && (
              <div className="sc-kpi sc-kpi-card">
                <div className="sc-spread">
                  <div className="sc-kpi-label">Brown–Forsythe Variance</div>
                  <span
                    className={`sc-badge ${assumptions.homoscedasticity.brownForsythe.passed ? 'sc-badge-success' : 'sc-badge-warn'}`}
                  >
                    {assumptions.homoscedasticity.brownForsythe.passed ? 'Equal Var' : 'Heteroscedastic'}
                  </span>
                </div>
                <div className="sc-kpi-value">F = {fmtNum(assumptions.homoscedasticity.brownForsythe.f, 4)}</div>
                <div className="sc-kpi-sub">p = {fmtP(assumptions.homoscedasticity.brownForsythe.pValue)}</div>
              </div>
            )}
            {assumptions.homoscedasticity.levene && (
              <div className="sc-kpi sc-kpi-card">
                <div className="sc-kpi-label">Levene Variance Test</div>
                <div className="sc-kpi-value">F = {fmtNum(assumptions.homoscedasticity.levene.f, 4)}</div>
                <div className="sc-kpi-sub">p = {fmtP(assumptions.homoscedasticity.levene.pValue)}</div>
              </div>
            )}
            {assumptions.homoscedasticity.bartlett && (
              <div className="sc-kpi sc-kpi-card">
                <div className="sc-kpi-label">Bartlett χ² Test</div>
                <div className="sc-kpi-value">χ² = {fmtNum(assumptions.homoscedasticity.bartlett.chi2, 4)}</div>
                <div className="sc-kpi-sub">p = {fmtP(assumptions.homoscedasticity.bartlett.pValue)}</div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function OutliersCard({
  analysisName,
  outliers,
  rawTable,
  groupEntries,
}: {
  analysisName: string;
  outliers: OutliersAnalysisResult;
  rawTable: DataTable | undefined;
  groupEntries?: DiagnosticGroupEntry[];
}) {
  const s = useStudio();
  const totalFlagged = outliers.perGroup.reduce((a, g) => a + g.detected.filter((d) => d.flagged).length, 0);

  return (
    <div className="sc-card">
      <div className="sc-card-head">
        <span className="sc-card-title">
          ROUT / Outlier Flags · {outliers.method.toUpperCase()}
          {outliers.qPercent !== undefined ? ` (Q = ${outliers.qPercent}%)` : ''}
        </span>
        <span className={`sc-badge ${totalFlagged > 0 ? 'sc-badge-warn' : 'sc-badge-success'}`}>
          {totalFlagged > 0 ? `${totalFlagged} flagged` : 'No outliers flagged'}
        </span>
      </div>
      <div className="sc-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {outliers.perGroup.map((grp) => {
          const flagged = grp.detected.filter((d) => d.flagged);
          const entry = groupEntries?.find((e) => e.id === grp.groupId);
          return (
            <div key={grp.groupId}>
              <div className="sc-spread" style={{ marginBottom: 6 }}>
                <strong style={{ color: 'var(--ink)' }}>{grp.groupName}</strong>
                <span className="sc-badge">
                  n = {grp.n}
                  {grp.rsdr !== undefined ? ` · RSDR = ${fmtNum(grp.rsdr, 4)}` : ''}
                </span>
              </div>
              {flagged.length === 0 ? (
                <div className="sc-helper-tip" style={{ fontSize: 12, color: 'var(--mute)' }}>
                  No outliers flagged.
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="sc-stat-table">
                    <thead>
                      <tr>
                        <th>Row</th>
                        <th className="num">Value</th>
                        <th className="num">Score</th>
                        <th className="num">p / q</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {flagged.map((det) => {
                        const resolvedRef: CellRef = entry?.refs[det.rowIndex] ?? {
                          columnId: grp.groupId,
                          subcolumnIndex: det.subcolumnIndex,
                          rowIndex: det.rowIndex,
                        };
                        const excluded = rawTable ? isCellExcluded(rawTable, resolvedRef) : false;
                        return (
                          <tr key={`${grp.groupId}-${resolvedRef.subcolumnIndex}-${resolvedRef.rowIndex}`}>
                            <td>Row {resolvedRef.rowIndex + 1}</td>
                            <td className="num">{fmtNum(det.value, 4)}</td>
                            <td className="num">{fmtNum(det.score, 4)}</td>
                            <td className="num">{fmtP(det.qValue ?? det.pValue)}</td>
                            <td>
                              {rawTable && (
                                <button
                                  type="button"
                                  className={`sc-btn sc-btn-sm ${excluded ? 'sc-badge-warn' : ''}`}
                                  data-testid={`rout-toggle-${grp.groupId}-${resolvedRef.rowIndex}`}
                                  onClick={() =>
                                    s.toggleCellExclusion(
                                      rawTable.id,
                                      resolvedRef,
                                      `Flagged by ${outliers.method.toUpperCase()} (${analysisName})`,
                                      outliers.method,
                                      `score = ${fmtNum(det.score, 3)}, p = ${fmtP(det.pValue)}`,
                                    )
                                  }
                                >
                                  {excluded ? 'Restore' : 'Exclude'}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function DiagnosticsTabPanel({
  analysis,
  result,
  rawTable,
  diag,
}: {
  analysis: AnalysisNode;
  result: AnalysisResult;
  rawTable: DataTable | undefined;
  diag: LiveDiagnosticsSummary;
}) {
  const s = useStudio();
  const activeExclusions = rawTable ? rawTable.exclusions.filter((e) => e.active) : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* REML Variance Components */}
      {result.kind === 'reml_mixed' && (
        <div className="sc-card">
          <div className="sc-card-head">
            <span className="sc-card-title">REML Variance Components</span>
            <div className="sc-row" style={{ gap: 6 }}>
              <span className="sc-badge">Iterations: {result.iterations}</span>
              <span className="sc-badge">BIC = {fmtNum(result.bic, 3)}</span>
            </div>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="sc-stat-table">
              <thead>
                <tr>
                  <th>Component</th>
                  <th className="num">Variance (σ²)</th>
                  <th className="num">SD</th>
                  <th className="num">% Total</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {result.varianceComponents.map((vc) => (
                  <tr key={vc.name}>
                    <td style={{ fontWeight: 500 }}>{vc.name}</td>
                    <td className="num">{fmtNum(vc.variance, 4)}</td>
                    <td className="num">{fmtNum(vc.sd, 4)}</td>
                    <td className="num">{vc.percentOfTotal.toFixed(1)}%</td>
                    <td>
                      {vc.atBoundary ? (
                        <span className="sc-badge sc-badge-warn">Boundary (0)</span>
                      ) : (
                        <span className="sc-badge sc-badge-success">Interior</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Nested Variance Decomposition */}
      {result.kind === 'nested_model' && (
        <div className="sc-card">
          <div className="sc-card-head">
            <span className="sc-card-title">Hierarchical Variance Decomposition</span>
            <span className="sc-badge sc-badge-fit">ICC = {fmtNum(result.icc, 3)}</span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="sc-stat-table">
              <thead>
                <tr>
                  <th>Variance Source</th>
                  <th className="num">Variance (σ²)</th>
                  <th className="num">SD</th>
                  <th className="num">% Total</th>
                </tr>
              </thead>
              <tbody>
                {(() => {
                  const total = Math.max(result.betweenBioVariance + result.withinTechVariance, 1e-12);
                  return (
                    <>
                      <tr>
                        <td>Between Biological Replicates</td>
                        <td className="num">{fmtNum(result.betweenBioVariance, 4)}</td>
                        <td className="num">{fmtNum(Math.sqrt(Math.max(0, result.betweenBioVariance)), 4)}</td>
                        <td className="num">{((result.betweenBioVariance / total) * 100).toFixed(1)}%</td>
                      </tr>
                      <tr>
                        <td>Within Technical Replicates (Residual)</td>
                        <td className="num">{fmtNum(result.withinTechVariance, 4)}</td>
                        <td className="num">{fmtNum(Math.sqrt(Math.max(0, result.withinTechVariance)), 4)}</td>
                        <td className="num">{((result.withinTechVariance / total) * 100).toFixed(1)}%</td>
                      </tr>
                    </>
                  );
                })()}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Sphericity for RM ANOVA */}
      {result.kind === 'one_way_anova' && result.sphericity && (
        <div className="sc-card">
          <div className="sc-card-head">
            <span className="sc-card-title">Sphericity Diagnostics</span>
            <span className="sc-badge">Applied: {result.sphericity.appliedCorrection.replaceAll('_', ' ')}</span>
          </div>
          <div className="sc-card-body">
            <div className="sc-kpi-grid">
              <div className="sc-kpi sc-kpi-card">
                <div className="sc-kpi-label">Geisser–Greenhouse ε</div>
                <div className="sc-kpi-value">{fmtNum(result.sphericity.epsilonGG, 4)}</div>
              </div>
              <div className="sc-kpi sc-kpi-card">
                <div className="sc-kpi-label">Huynh–Feldt ε</div>
                <div className="sc-kpi-value">{fmtNum(result.sphericity.epsilonHF, 4)}</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Curve Fit Residual & Runs Test Diagnostics */}
      {result.kind === 'nonlinear_regression' && (
        <NonlinearDiagnosticsCard analysisName={analysis.name} result={result} rawTable={rawTable} />
      )}

      {/* Normality & Homoscedasticity */}
      {diag.assumptions && <AssumptionsCard assumptions={diag.assumptions} />}

      {/* ROUT Outliers with 1-Click Exclude / Restore Chips */}
      {diag.outliers && (
        <OutliersCard
          analysisName={analysis.name}
          outliers={diag.outliers}
          rawTable={rawTable}
          groupEntries={diag.groupEntries}
        />
      )}

      {/* Active Non-Destructive Exclusions Audit Chip List */}
      {rawTable && activeExclusions.length > 0 && (
        <div className="sc-card">
          <div className="sc-card-head">
            <span className="sc-card-title">Active Non-Destructive Exclusions</span>
            <span className="sc-badge sc-badge-warn">{activeExclusions.length} excluded</span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="sc-stat-table">
              <thead>
                <tr>
                  <th>Cell Location</th>
                  <th>Source</th>
                  <th>Reason</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {activeExclusions.map((ex) => (
                  <tr key={ex.id}>
                    <td className="sc-mono">
                      {ex.cellRef.columnId} · R{ex.cellRef.rowIndex + 1} (sub {ex.cellRef.subcolumnIndex + 1})
                    </td>
                    <td>
                      <span className="sc-badge sc-badge-warn">{ex.source.toUpperCase()}</span>
                    </td>
                    <td>{ex.reason}</td>
                    <td>
                      <button
                        type="button"
                        className="sc-btn sc-btn-sm"
                        onClick={() => s.toggleCellExclusion(rawTable.id, ex.cellRef, 'Restored from Diagnostics')}
                      >
                        Restore
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!diag.assumptions && !diag.outliers && result.kind !== 'nonlinear_regression' && result.kind !== 'reml_mixed' && result.kind !== 'nested_model' && (
        <div className="sc-card">
          <div className="sc-card-body" style={{ color: 'var(--mute)', fontSize: 12 }}>
            No additional parametric assumption tests apply to this model type.
          </div>
        </div>
      )}
    </div>
  );
}

function NonlinearDiagnosticsCard({
  analysisName,
  result,
  rawTable,
}: {
  analysisName: string;
  result: NonlinearRegressionResult;
  rawTable: DataTable | undefined;
}) {
  const s = useStudio();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="sc-card">
        <div className="sc-card-head">
          <span className="sc-card-title">Curve Fit Diagnostics &amp; Runs Test</span>
          <span className="sc-badge">{result.fits.length} series</span>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="sc-stat-table">
            <thead>
              <tr>
                <th>Series</th>
                <th className="num">SSR</th>
                <th className="num">Sy.x</th>
                <th className="num">AICc</th>
                <th className="num">Runs (Exp.)</th>
                <th className="num">Runs p</th>
                <th>Model Adequacy</th>
              </tr>
            </thead>
            <tbody>
              {result.fits.map((fit) => (
                <tr key={fit.seriesId}>
                  <td style={{ fontWeight: 500 }}>{fit.seriesName}</td>
                  <td className="num">{fmtNum(fit.ssr, 3)}</td>
                  <td className="num">{fmtNum(fit.syx, 4)}</td>
                  <td className="num">{fmtNum(fit.aicc, 3)}</td>
                  <td className="num">
                    {fit.runsTest ? `${fit.runsTest.nRuns} (${fmtNum(fit.runsTest.expectedRuns, 3)})` : '—'}
                  </td>
                  <td className="num">{fit.runsTest ? fmtP(fit.runsTest.pValue) : '—'}</td>
                  <td>
                    {fit.runsTest ? (
                      <span
                        className={`sc-badge ${fit.runsTest.deviatesFromModel ? 'sc-badge-warn' : 'sc-badge-success'}`}
                      >
                        {fit.runsTest.deviatesFromModel ? 'Deviates from model' : 'No systematic bias'}
                      </span>
                    ) : (
                      <span className="sc-badge">n/a</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Flagged Residual Outliers with 1-Click Exclude / Restore */}
      {(() => {
        const flaggedPoints = result.fits.flatMap((fit) =>
          fit.residuals
            .filter((r) => r.outlierFlagged)
            .map((r) => ({ seriesId: fit.seriesId, seriesName: fit.seriesName, pt: r })),
        );
        if (flaggedPoints.length === 0) return null;
        return (
          <div className="sc-card">
            <div className="sc-card-head">
              <span className="sc-card-title">ROUT Residual Outlier Flags</span>
              <span className="sc-badge sc-badge-warn">{flaggedPoints.length} flagged</span>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="sc-stat-table">
                <thead>
                  <tr>
                    <th>Series / Row</th>
                    <th className="num">X</th>
                    <th className="num">Observed Y</th>
                    <th className="num">Residual</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {flaggedPoints.map(({ seriesId, seriesName, pt }) => {
                    const ref: CellRef = {
                      columnId: seriesId,
                      subcolumnIndex: pt.subcolumnIndex,
                      rowIndex: pt.rowIndex,
                    };
                    const excluded = rawTable ? isCellExcluded(rawTable, ref) : false;
                    return (
                      <tr key={`${seriesId}-${pt.subcolumnIndex}-${pt.rowIndex}`}>
                        <td>
                          {seriesName} · Row {pt.rowIndex + 1}
                        </td>
                        <td className="num">{fmtNum(pt.x, 4)}</td>
                        <td className="num">{fmtNum(pt.yObserved, 4)}</td>
                        <td className="num">{fmtNum(pt.residual, 4)}</td>
                        <td>
                          {rawTable && (
                            <button
                              type="button"
                              className={`sc-btn sc-btn-sm ${excluded ? 'sc-badge-warn' : ''}`}
                              data-testid={`rout-toggle-${seriesId}-${pt.rowIndex}`}
                              onClick={() =>
                                s.toggleCellExclusion(
                                  rawTable.id,
                                  ref,
                                  `Residual outlier flagged in ${analysisName}`,
                                  'rout',
                                  `residual = ${fmtNum(pt.residual, 3)}`,
                                )
                              }
                            >
                              {excluded ? 'Restore' : 'Exclude'}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

/* ============================================================================
 * Tab 3: Settings (Grouped Fit / Test Options, Constraints, Weighting, CI)
 * ============================================================================ */

function SettingsTabPanel({
  analysis,
  groupedEquations,
  twoSampleGroups,
}: {
  analysis: AnalysisNode;
  groupedEquations: Array<{ category: EquationCategory; label: string; items: EquationDefinition[] }>;
  twoSampleGroups: readonly TwoSampleGroupOption[];
}) {
  const s = useStudio();
  const spec = analysis.spec;

  // "Greater" and "Less" in words the reader can check. Which side is which depends on the method.
  const tailMeaning = (tail: 'greater' | 'less') => {
    if (spec.kind === 'one_sample_test') return ` than ${spec.hypotheticalMean}`;
    if (spec.kind !== 'two_sample_test' || describeTwoSampleGroupProblem(twoSampleGroups, spec)) return '';
    const shown = shownTwoSampleGroupIds(twoSampleGroups, spec);
    const [a, b] = [shown.A, shown.B].map((id) => twoSampleGroups.find((g) => g.id === id)?.label ?? id);
    return `: ${describeTwoSampleDirection(spec.method, tail, a!, b!).alternative}`;
  };

  if (spec.kind === 'nonlinear_regression') {
    const eqDef = getEquation(spec.equationId);
    const canonicalId = eqDef?.id ?? spec.equationId;

    const updateConstraint = (paramName: string, patch: Partial<ParameterConstraint>) => {
      s.updateAnalysis(
        analysis.id,
        (a) => {
          if (a.spec.kind !== 'nonlinear_regression') return a;
          const prev = a.spec.constraints?.[paramName] ?? { mode: 'free' as ParameterConstraintMode };
          const next: ParameterConstraint = { ...prev, ...patch };
          return {
            ...a,
            spec: {
              ...a.spec,
              constraints: { ...(a.spec.constraints ?? {}), [paramName]: next },
            },
          };
        },
        `Updated constraint for ${paramName}`,
      );
    };

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="sc-card">
          <div className="sc-card-head">
            <span className="sc-card-title">Fit &amp; Confidence Interval Options</span>
          </div>
          <div
            className="sc-card-body"
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}
          >
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="sc-field-label">Model Equation</span>
              <select
                className="sc-select"
                aria-label="Settings curve equation"
                value={canonicalId}
                onChange={(e) =>
                  s.updateAnalysis(
                    analysis.id,
                    (a) =>
                      a.spec.kind === 'nonlinear_regression'
                        ? { ...a, spec: { ...a.spec, equationId: e.target.value as NonlinearRegressionSpec['equationId'] } }
                        : a,
                    `Switched equation to ${e.target.value}`,
                  )
                }
              >
                {groupedEquations.map((grp) => (
                  <optgroup key={grp.category} label={grp.label}>
                    {grp.items.map((eq) => (
                      <option key={eq.id} value={eq.id}>
                        {eq.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="sc-field-label">Confidence Interval Method</span>
              <select
                className="sc-select"
                aria-label="Confidence interval method"
                value={spec.ciMethod ?? 'profile_likelihood'}
                onChange={(e) =>
                  s.updateAnalysis(
                    analysis.id,
                    (a) =>
                      a.spec.kind === 'nonlinear_regression'
                        ? { ...a, spec: { ...a.spec, ciMethod: e.target.value as ConfidenceIntervalMethod } }
                        : a,
                    `Switched CI method to ${e.target.value}`,
                  )
                }
              >
                <option value="profile_likelihood">Profile-Likelihood 95% CI</option>
                <option value="asymptotic">Asymptotic Wald 95% CI</option>
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="sc-field-label">Residual Weighting</span>
              <select
                className="sc-select"
                aria-label="Residual weighting"
                value={spec.weighting ?? 'none'}
                onChange={(e) =>
                  s.updateAnalysis(
                    analysis.id,
                    (a) =>
                      a.spec.kind === 'nonlinear_regression'
                        ? { ...a, spec: { ...a.spec, weighting: e.target.value as WeightingMode } }
                        : a,
                    `Changed weighting to ${e.target.value}`,
                  )
                }
              >
                <option value="none">None (equal weights)</option>
                <option value="1/Y">1 / Y</option>
                <option value="1/Y2">1 / Y² (relative error)</option>
                <option value="1/X">1 / X</option>
                <option value="1/X2">1 / X²</option>
                <option value="1/SD2">1 / SD² (replicate variance)</option>
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="sc-field-label">Robust Regression Loss</span>
              <select
                className="sc-select"
                aria-label="Robust regression loss"
                value={spec.robustLoss ?? 'none'}
                onChange={(e) =>
                  s.updateAnalysis(
                    analysis.id,
                    (a) =>
                      a.spec.kind === 'nonlinear_regression'
                        ? { ...a, spec: { ...a.spec, robustLoss: e.target.value as RobustLossMode } }
                        : a,
                    `Changed robust loss to ${e.target.value}`,
                  )
                }
              >
                <option value="none">Least Squares (OLS)</option>
                <option value="lorentzian">Lorentzian (ROUT robust)</option>
                <option value="huber">Huber</option>
                <option value="tukey">Tukey Biweight</option>
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="sc-field-label">ROUT Outlier Q (%)</span>
              <select
                className="sc-select"
                aria-label="ROUT Q percent"
                value={String(spec.routQPercent ?? 1)}
                onChange={(e) =>
                  s.updateAnalysis(
                    analysis.id,
                    (a) =>
                      a.spec.kind === 'nonlinear_regression'
                        ? { ...a, spec: { ...a.spec, routQPercent: Number(e.target.value) } }
                        : a,
                    `Set ROUT Q = ${e.target.value}%`,
                  )
                }
              >
                <option value="0.1">0.1% (Strict)</option>
                <option value="0.5">0.5%</option>
                <option value="1">1.0% (Recommended)</option>
                <option value="2">2.0%</option>
                <option value="5">5.0% (Aggressive)</option>
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="sc-field-label">Significance Level (α)</span>
              <select
                className="sc-select"
                aria-label="Significance level alpha"
                value={String(spec.alpha ?? 0.05)}
                onChange={(e) =>
                  s.updateAnalysis(
                    analysis.id,
                    (a) =>
                      a.spec.kind === 'nonlinear_regression'
                        ? { ...a, spec: { ...a.spec, alpha: Number(e.target.value) } }
                        : a,
                    `Set α = ${e.target.value}`,
                  )
                }
              >
                <option value="0.05">0.05 (95% CI)</option>
                <option value="0.01">0.01 (99% CI)</option>
                <option value="0.001">0.001 (99.9% CI)</option>
              </select>
            </label>
          </div>
        </div>

        {/* Parameter Constraints Card */}
        {eqDef && eqDef.parameters.length > 0 && (
          <div className="sc-card">
            <div className="sc-card-head">
              <span className="sc-card-title">Parameter Constraints ({eqDef.name})</span>
              <span className="sc-badge">{eqDef.parameters.length} parameters</span>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="sc-stat-table">
                <thead>
                  <tr>
                    <th>Parameter</th>
                    <th>Mode</th>
                    <th className="num">Fixed Value</th>
                    <th className="num">Min Bound</th>
                    <th className="num">Max Bound</th>
                  </tr>
                </thead>
                <tbody>
                  {eqDef.parameters.map((param) => {
                    const c = spec.constraints?.[param.name] ?? { mode: 'free' as ParameterConstraintMode };
                    return (
                      <tr key={param.name}>
                        <td className="sc-mono" style={{ fontWeight: 600 }}>
                          {param.name}
                        </td>
                        <td>
                          <select
                            className="sc-select"
                            aria-label={`Constraint mode for ${param.name}`}
                            value={c.mode}
                            onChange={(e) =>
                              updateConstraint(param.name, { mode: e.target.value as ParameterConstraintMode })
                            }
                          >
                            <option value="free">Free</option>
                            <option value="fixed">Fixed constant</option>
                            <option value="shared">Shared (Global)</option>
                            <option value="bounded">Bounded [min, max]</option>
                          </select>
                        </td>
                        <td className="num">
                          <input
                            type="number"
                            step="any"
                            className="sc-input"
                            style={{ width: 88, textAlign: 'right' }}
                            disabled={c.mode !== 'fixed'}
                            placeholder="auto"
                            value={c.value ?? ''}
                            aria-label={`Fixed value for ${param.name}`}
                            onChange={(e) =>
                              updateConstraint(param.name, {
                                value: e.target.value === '' ? undefined : Number(e.target.value),
                              })
                            }
                          />
                        </td>
                        <td className="num">
                          <input
                            type="number"
                            step="any"
                            className="sc-input"
                            style={{ width: 88, textAlign: 'right' }}
                            disabled={c.mode !== 'bounded'}
                            placeholder="−∞"
                            value={c.min ?? ''}
                            aria-label={`Min bound for ${param.name}`}
                            onChange={(e) =>
                              updateConstraint(param.name, {
                                min: e.target.value === '' ? undefined : Number(e.target.value),
                              })
                            }
                          />
                        </td>
                        <td className="num">
                          <input
                            type="number"
                            step="any"
                            className="sc-input"
                            style={{ width: 88, textAlign: 'right' }}
                            disabled={c.mode !== 'bounded'}
                            placeholder="+∞"
                            value={c.max ?? ''}
                            aria-label={`Max bound for ${param.name}`}
                            onChange={(e) =>
                              updateConstraint(param.name, {
                                max: e.target.value === '' ? undefined : Number(e.target.value),
                              })
                            }
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Settings for ANOVA / REML / Nested / Hypothesis tests / Survival / ROC / Outliers / PCA / Correlation
  return (
    <div className="sc-card">
      <div className="sc-card-head">
        <span className="sc-card-title">Test Configuration</span>
        <span className="sc-badge">{ANALYSIS_KIND_LABELS[spec.kind]}</span>
      </div>
      <div
        className="sc-card-body"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}
      >
        {/* Alpha control for all specs that support alpha */}
        {'alpha' in spec && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="sc-field-label">Significance Level (α)</span>
            <select
              className="sc-select"
              aria-label="Significance level alpha"
              value={String(spec.alpha ?? 0.05)}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) => ({ ...a, spec: { ...a.spec, alpha: Number(e.target.value) } as typeof a.spec }),
                  `Set α = ${e.target.value}`,
                )
              }
            >
              <option value="0.05">0.05 (95% CI)</option>
              <option value="0.01">0.01 (99% CI)</option>
              <option value="0.001">0.001 (99.9% CI)</option>
            </select>
          </label>
        )}

        {/* 1-Way ANOVA method & sphericity */}
        {spec.kind === 'one_way_anova' && (
          <>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="sc-field-label">ANOVA Variant</span>
              <select
                className="sc-select"
                aria-label="1-Way ANOVA method"
                value={spec.method}
                onChange={(e) =>
                  s.updateAnalysis(
                    analysis.id,
                    (a) =>
                      a.spec.kind === 'one_way_anova'
                        ? { ...a, spec: { ...a.spec, method: e.target.value as typeof a.spec.method } }
                        : a,
                    `Switched 1-Way ANOVA to ${e.target.value}`,
                  )
                }
              >
                <option value="ordinary">Ordinary 1-Way ANOVA</option>
                <option value="welch">Welch&apos;s ANOVA (unequal variance)</option>
                <option value="brown_forsythe">Brown–Forsythe ANOVA</option>
                <option value="rm_one_way">Repeated Measures 1-Way ANOVA</option>
                <option value="kruskal_wallis">Kruskal–Wallis (nonparametric)</option>
                <option value="friedman">Friedman Test (RM nonparametric)</option>
              </select>
            </label>
            {spec.method === 'rm_one_way' && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="sc-field-label">Sphericity Correction</span>
                <select
                  className="sc-select"
                  aria-label="Sphericity correction"
                  value={spec.sphericityCorrection ?? 'geisser_greenhouse'}
                  onChange={(e) =>
                    s.updateAnalysis(
                      analysis.id,
                      (a) =>
                        a.spec.kind === 'one_way_anova'
                          ? { ...a, spec: { ...a.spec, sphericityCorrection: e.target.value as SphericityCorrection } }
                          : a,
                      `Set sphericity correction to ${e.target.value}`,
                    )
                  }
                >
                  <option value="geisser_greenhouse">Geisser–Greenhouse (Recommended)</option>
                  <option value="huynh_feldt">Huynh–Feldt</option>
                  <option value="none">Assume Sphericity (None)</option>
                </select>
              </label>
            )}
          </>
        )}

        {/* Post-hoc family for ANOVA / REML / Nested */}
        {(spec.kind === 'one_way_anova' ||
          spec.kind === 'two_way_anova' ||
          spec.kind === 'reml_mixed' ||
          spec.kind === 'nested_model') && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="sc-field-label">Post-Hoc Comparison Family</span>
            <select
              className="sc-select"
              aria-label="Post-hoc family"
              value={spec.postHoc?.family ?? 'all_pairs'}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) => {
                    if (
                      a.spec.kind === 'one_way_anova' ||
                      a.spec.kind === 'two_way_anova' ||
                      a.spec.kind === 'reml_mixed' ||
                      a.spec.kind === 'nested_model'
                    ) {
                      return {
                        ...a,
                        spec: {
                          ...a.spec,
                          postHoc: {
                            ...(a.spec.postHoc ?? { method: 'tukey', alpha: 0.05 }),
                            family: e.target.value as PostHocFamily,
                          },
                        },
                      };
                    }
                    return a;
                  },
                  `Changed post-hoc family to ${e.target.value}`,
                )
              }
            >
              <option value="all_pairs">All Pairs</option>
              <option value="vs_control">Each vs. Control</option>
              <option value="within_rows">Within Each Row</option>
              <option value="within_columns">Within Each Column</option>
            </select>
          </label>
        )}

        {/* REML df method */}
        {spec.kind === 'reml_mixed' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="sc-field-label">Degrees of Freedom Method</span>
            <select
              className="sc-select"
              aria-label="REML df method"
              value={spec.dfMethod ?? 'satterthwaite'}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) =>
                    a.spec.kind === 'reml_mixed'
                      ? { ...a, spec: { ...a.spec, dfMethod: e.target.value as 'satterthwaite' | 'geisser_greenhouse' } }
                      : a,
                  `Changed REML df method to ${e.target.value}`,
                )
              }
            >
              <option value="satterthwaite">Satterthwaite</option>
              <option value="geisser_greenhouse">Geisser–Greenhouse</option>
            </select>
          </label>
        )}

        {/* Tail direction for 1-sample / 2-sample */}
        {(spec.kind === 'two_sample_test' || spec.kind === 'one_sample_test') && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="sc-field-label">Tail Direction</span>
            <select
              className="sc-select"
              aria-label="Tail direction"
              value={spec.tail ?? 'two_sided'}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) =>
                    a.spec.kind === 'two_sample_test' || a.spec.kind === 'one_sample_test'
                      ? { ...a, spec: { ...a.spec, tail: e.target.value as TailDirection } }
                      : a,
                  `Changed tail direction to ${e.target.value}`,
                )
              }
            >
              <option value="two_sided">Two-sided</option>
              <option value="greater">One-sided (Greater{tailMeaning('greater')})</option>
              <option value="less">One-sided (Less{tailMeaning('less')})</option>
            </select>
          </label>
        )}

        {spec.kind === 'one_sample_test' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="sc-field-label">Hypothetical Reference Value</span>
            <input
              type="number"
              step="any"
              className="sc-input"
              aria-label="Hypothetical mean"
              value={spec.hypotheticalMean}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) =>
                    a.spec.kind === 'one_sample_test'
                      ? { ...a, spec: { ...a.spec, hypotheticalMean: Number(e.target.value) || 0 } }
                      : a,
                  `Updated hypothetical mean`,
                )
              }
            />
          </label>
        )}

        {spec.kind === 'survival' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="sc-field-label">Survival Curve CI Transform</span>
            <select
              className="sc-select"
              aria-label="Survival CI type"
              value={spec.ciType ?? 'log_log'}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) =>
                    a.spec.kind === 'survival'
                      ? { ...a, spec: { ...a.spec, ciType: e.target.value as 'log_log' | 'asymptotic' } }
                      : a,
                  `Changed survival CI type to ${e.target.value}`,
                )
              }
            >
              <option value="log_log">Log–Log (Kalbfleisch–Prentice)</option>
              <option value="asymptotic">Asymptotic Greenwood</option>
            </select>
          </label>
        )}

        {spec.kind === 'roc' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="sc-field-label">Positive Test Direction</span>
            <select
              className="sc-select"
              aria-label="ROC direction"
              value={spec.direction ?? 'auto'}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) =>
                    a.spec.kind === 'roc'
                      ? {
                          ...a,
                          spec: {
                            ...a.spec,
                            direction: e.target.value as 'auto' | 'higher_is_positive' | 'lower_is_positive',
                          },
                        }
                      : a,
                  `Changed ROC direction to ${e.target.value}`,
                )
              }
            >
              <option value="auto">Auto-detect</option>
              <option value="higher_is_positive">Higher values indicate case</option>
              <option value="lower_is_positive">Lower values indicate case</option>
            </select>
          </label>
        )}

        {spec.kind === 'outliers' && (
          <>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="sc-field-label">Outlier Method</span>
              <select
                className="sc-select"
                aria-label="Outlier method"
                value={spec.method}
                onChange={(e) =>
                  s.updateAnalysis(
                    analysis.id,
                    (a) =>
                      a.spec.kind === 'outliers'
                        ? { ...a, spec: { ...a.spec, method: e.target.value as 'rout' | 'grubbs' } }
                        : a,
                    `Switched outlier method to ${e.target.value}`,
                  )
                }
              >
                <option value="rout">ROUT (Robust + FDR)</option>
                <option value="grubbs">Grubbs&apos; ESD</option>
              </select>
            </label>
            {spec.method === 'rout' && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="sc-field-label">ROUT Q (%)</span>
                <select
                  className="sc-select"
                  aria-label="ROUT Q percent"
                  value={String(spec.qPercent ?? 1)}
                  onChange={(e) =>
                    s.updateAnalysis(
                      analysis.id,
                      (a) =>
                        a.spec.kind === 'outliers'
                          ? { ...a, spec: { ...a.spec, qPercent: Number(e.target.value) } }
                          : a,
                      `Set ROUT Q = ${e.target.value}%`,
                    )
                  }
                >
                  <option value="0.1">0.1% (Strict)</option>
                  <option value="0.5">0.5%</option>
                  <option value="1">1.0% (Recommended)</option>
                  <option value="2">2.0%</option>
                  <option value="5">5.0%</option>
                </select>
              </label>
            )}
          </>
        )}

        {spec.kind === 'correlation' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="sc-field-label">Multiple Testing Correction</span>
            <select
              className="sc-select"
              aria-label="Correlation FDR adjust"
              value={spec.fdrAdjust ? 'bh' : 'none'}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) =>
                    a.spec.kind === 'correlation'
                      ? { ...a, spec: { ...a.spec, fdrAdjust: e.target.value === 'bh' } }
                      : a,
                  `Updated FDR adjustment`,
                )
              }
            >
              <option value="bh">Benjamini–Hochberg FDR</option>
              <option value="none">Unadjusted p-values</option>
            </select>
          </label>
        )}

        {spec.kind === 'pca' && (
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="sc-field-label">Variable Scaling</span>
            <select
              className="sc-select"
              aria-label="PCA scaling"
              value={spec.standardize !== false ? 'standardize' : 'center'}
              onChange={(e) =>
                s.updateAnalysis(
                  analysis.id,
                  (a) =>
                    a.spec.kind === 'pca'
                      ? { ...a, spec: { ...a.spec, standardize: e.target.value === 'standardize' } }
                      : a,
                  `Changed PCA scaling`,
                )
              }
            >
              <option value="standardize">Standardize (z-score / correlation matrix)</option>
              <option value="center">Center only (covariance matrix)</option>
            </select>
          </label>
        )}
      </div>
    </div>
  );
}
