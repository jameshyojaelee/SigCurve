/**
 * Standalone Reproducible Python Script Ejector
 * (`numpy` + `pandas` + `scipy` + `matplotlib` + optional `statsmodels` / `lifelines`).
 *
 * Compiles any `SigCurveWorkspace` into a clean, executable scientific Python script
 * honoring non-destructive exclusions, exact physical `mm` `figsize=(W/25.4, H/25.4)`,
 * publication Arial/Helvetica typography, `points_mean_sd` defaults, exact hex palettes,
 * verified `MethodSignature` provenance headers, and self-contained exact biostatistics
 * helpers (F-threshold profile-likelihood CIs, true LogEC50 5PL, Pratt Wilcoxon, Type III
 * ANOVA, Baptista-Pike OR CI, exact Dunnett quadrature, DeLong ROC SE, and Mantel-Haenszel
 * + Log-rank Hazard Ratios with Greenwood/log-log KM CIs).
 */

import {
  computeRawDataSha256,
  distinctLabels,
  getMethodSignatureForAnalysis,
  parseRichTextRuns,
  SIGCURVE_ENGINE_VERSION,
  stripRichTextMarkup,
  type AnalysisResult,
  type MethodSignature,
} from '@sigcurve/stat-core';
import {
  isCellExcluded,
  summarizeCellAnnotations,
  type AnalysisNode,
  type ColumnTable,
  type DataTable,
  type PlotSpec,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core/schema';
import { getPalette } from '../catalogs/palettes.js';
import {
  disambiguateScriptLabels,
  resolveScriptSource,
  scriptColumnLabels,
  scriptColumnPair,
  scriptComparison,
  scriptPostHoc,
  toSchemaEquationId,
  withDistinctLevels,
} from './script-source.js';

export interface PythonParitySupport {
  supported: boolean;
  reason?: string;
  normalizedEquationId?: string;
  minPointsPerSeries?: number;
}

const PYTHON_SUPPORTED_EQUATIONS_MIN_PTS: Readonly<Record<string, number>> = {
  linear: 2,
  deming: 3,
  passing_bablok: 3,
  quadratic: 3,
  cubic: 4,
  michaelis_menten: 3,
  one_site_specific: 3,
  one_phase_decay: 4,
  one_phase_association: 4,
  exponential_growth: 3,
  gaussian_peak: 4,
  log_inhibitor_4pl: 4,
  log_agonist_4pl: 4,
  log_inhibitor_3pl: 3,
  log_agonist_3pl: 3,
  log_inhibitor_4pl_norm: 3,
  log_agonist_4pl_norm: 3,
  log_inhibitor_3pl_norm: 2,
  log_agonist_3pl_norm: 2,
  agonist_4pl: 4,
  inhibitor_4pl: 4,
  asymmetric_5pl: 5,
};

/**
 * Single source of truth indicating whether `ejectToPythonScript` emits a verifiable
 * `SIGCURVE_PARITY_JSON` summary matching `@sigcurve/stat-core` for `(table, analysis, result)`.
 */
export function getPythonParitySupport(
  table: DataTable,
  analysis: AnalysisNode | undefined,
  result: AnalysisResult | undefined,
): PythonParitySupport {
  if (!analysis || !result) {
    return { supported: false, reason: 'No enabled analysis linked to the selected table' };
  }
  const spec = analysis.spec;
  switch (table.kind) {
    case 'xy': {
      if (spec.kind !== 'nonlinear_regression' || result.kind !== 'nonlinear_regression') {
        return {
          supported: false,
          reason: `XY table analysis kind "${spec.kind}" is plotted without standalone curve-fit parity`,
        };
      }
      if (result.isGlobalFit) {
        return {
          supported: false,
          reason: 'Global shared-parameter nonlinear fits are not yet verified in standalone Python parity',
        };
      }
      const normEq = toSchemaEquationId(spec.equationId);
      const minPts = PYTHON_SUPPORTED_EQUATIONS_MIN_PTS[normEq];
      if (!minPts) {
        return {
          supported: false,
          reason: `Equation "${spec.equationId}" is plotted only in standalone Python export`,
        };
      }
      const verifiableFits = result.fits.filter((f) => f.converged && f.nPoints >= minPts);
      if (verifiableFits.length === 0) {
        return {
          supported: false,
          reason: `No converged series has at least ${minPts} points for "${normEq}"`,
        };
      }
      return { supported: true, normalizedEquationId: normEq, minPointsPerSeries: minPts };
    }

    case 'contingency': {
      if (spec.kind !== 'contingency' || result.kind !== 'contingency') {
        return {
          supported: false,
          reason: `Contingency table analysis "${spec.kind}" has no Python parity target`,
        };
      }
      if (result.method === 'fisher_exact' && !result.exact) {
        return {
          supported: false,
          reason: 'Monte Carlo RxC Fisher exact test differs from Python chi-square fallback',
        };
      }
      if (result.method === 'chi_square_trend' && result.rows !== 2 && result.cols !== 2) {
        return {
          supported: false,
          reason: 'Cochran-Armitage trend test requires a 2xK or Rx2 table',
        };
      }
      return { supported: true };
    }

    case 'survival': {
      if (spec.kind !== 'survival' || result.kind !== 'survival') {
        return { supported: false, reason: `Survival table analysis "${spec.kind}" has no parity target` };
      }
      if (!result.comparison || result.curves.length < 2) {
        return {
          supported: false,
          reason: 'Single-arm survival curve has no multi-arm log-rank comparison statistic to verify',
        };
      }
      return { supported: true };
    }

    case 'nested': {
      if (spec.kind !== 'nested_model' || result.kind !== 'nested_model') {
        return { supported: false, reason: `Nested table analysis "${spec.kind}" has no parity target` };
      }
      const validGroups = result.groupSummaries.filter((g) => g.bioMeans.length > 0);
      const totalBio = validGroups.reduce((acc, g) => acc + g.bioMeans.length, 0);
      if (validGroups.length < 2 || totalBio <= validGroups.length) {
        return {
          supported: false,
          reason: 'Insufficient biological replicates for nested bio-mean ANOVA parity check',
        };
      }
      return { supported: true };
    }

    case 'grouped': {
      const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
      if (isSummary) {
        return {
          supported: false,
          reason: `Pre-summarized grouped table (${table.subcolumnFormat}) is plotted without Python parity`,
        };
      }
      if (spec.kind === 'reml_mixed' && result.kind === 'reml_mixed') {
        if (result.design === 'two_way_rm_both') {
          return {
            supported: false,
            reason: 'Two-way crossed RM REML (subject + subject×row + subject×col) is not modeled by statsmodels single-intercept MixedLM',
          };
        }
        return { supported: true };
      }
      if (spec.kind === 'two_way_anova' && result.kind === 'two_way_anova') {
        if (result.cellSummaries.some((c) => c.summary.n === 0)) {
          return {
            supported: false,
            reason: 'Two-way ANOVA with empty design cells is excluded from standalone Python parity',
          };
        }
        const totalN = result.cellSummaries.reduce((acc, c) => acc + c.summary.n, 0);
        if (totalN <= result.cellSummaries.length) {
          return {
            supported: false,
            reason: 'Two-way ANOVA with 1 replicate per cell has zero residual df in standalone OLS',
          };
        }
        return { supported: true };
      }
      return {
        supported: false,
        reason: `Grouped table analysis "${spec.kind}" has no standalone Python parity target`,
      };
    }

    case 'multiple_variables': {
      if (
        (spec.kind === 'correlation' && result.kind === 'correlation') ||
        (spec.kind === 'pca' && result.kind === 'pca') ||
        (spec.kind === 'outliers' && result.kind === 'outliers')
      ) {
        return { supported: true };
      }
      return {
        supported: false,
        reason: `Multiple-variables analysis "${spec.kind}" has no standalone Python parity target`,
      };
    }

    case 'column': {
      if (spec.kind === 'two_sample_test' && result.kind === 'two_sample_test') {
        if (!Number.isFinite(result.pValue)) {
          return { supported: false, reason: 'Two-sample test produced non-finite p-value' };
        }
        return { supported: true };
      }
      if (spec.kind === 'one_sample_test' && result.kind === 'one_sample_test') {
        const hasFinite = result.results.some((r) => Number.isFinite(r.pValue));
        return hasFinite
          ? { supported: true }
          : { supported: false, reason: 'One-sample test had no groups with finite p-values' };
      }
      if (spec.kind === 'one_way_anova' && result.kind === 'one_way_anova') {
        if (result.method === 'friedman' || result.method === 'brown_forsythe') {
          return {
            supported: false,
            reason: `One-way ANOVA method "${result.method}" is not supported by standalone Python parity`,
          };
        }
        if (!Number.isFinite(result.omnibus.pValue)) {
          return { supported: false, reason: 'One-way ANOVA produced non-finite omnibus p-value' };
        }
        return { supported: true };
      }
      if (spec.kind === 'reml_mixed' && result.kind === 'reml_mixed') {
        return { supported: true };
      }
      if (spec.kind === 'roc' && result.kind === 'roc') {
        return result.curves.length > 0
          ? { supported: true }
          : { supported: false, reason: 'ROC analysis produced no curves' };
      }
      if (spec.kind === 'outliers' && result.kind === 'outliers') {
        return result.perGroup.length > 0
          ? { supported: true }
          : { supported: false, reason: 'Outliers analysis produced no groups' };
      }
      return {
        supported: false,
        reason: `Column table analysis "${spec.kind}" has no standalone Python parity target`,
      };
    }

    default:
      return {
        supported: false,
        reason: `Table kind "${table.kind}" is plotted without standalone Python parity`,
      };
  }
}

export interface EjectPythonOptions {
  tableId?: string;
  analysisId?: string;
  plotId?: string;
  defaultOutputFile?: string;
}

/** Characters Matplotlib mathtext cannot render literally inside a `_{}` / `^{}` group. */
const MATHTEXT_UNSUPPORTED = /[#\\~^"`]/;

/**
 * Convert SigCurve rich text (`OD_{600}`, `10<sup>-6</sup>`) and Unicode subscripts into Matplotlib
 * mathtext, escaping literal `$` so Matplotlib never throws ParseFatalException.
 */
function toMathtext(s: string): string {
  return parseRichTextRuns(s)
    .map(({ kind, text }) => {
      if (kind !== 'plain' && !MATHTEXT_UNSUPPORTED.test(text)) {
        const body = text
          .replace(/[₀₁₂]/g, (ch) => String('₀₁₂'.indexOf(ch)))
          .replace(/[$%{}_ ]/g, '\\$&');
        return `$${kind === 'sub' ? '_' : '^'}{${body}}$`;
      }
      return text
        .replaceAll('$', '\\$')
        .replaceAll('₁₀', '$_{10}$')
        .replaceAll('₂', '$_2$')
        .replaceAll('₀', '$_0$')
        .replaceAll('₁', '$_1$');
    })
    .join('');
}

function pyLabelStr(s: string): string {
  return JSON.stringify(toMathtext(s.replace(/[\r\n\u2028\u2029\x00]+/g, ' ')));
}

function formatCiPctPy(alpha: number | undefined): string {
  const a = typeof alpha === 'number' && Number.isFinite(alpha) && alpha > 0 && alpha < 1 ? alpha : 0.05;
  const pct = Math.round((1 - a) * 10000) / 100;
  return Number.isInteger(pct) ? String(pct) : String(pct);
}

/**
 * Suffix repeated labels (`X`, `X (2)`) without ever colliding with another source label.
 * @internal Shared by the Python, R and Repro Bundle exporters so parity keys always agree.
 */
export function disambiguateFrameLabels(labels: readonly string[]): string[] {
  return distinctLabels(labels.map((raw) => raw || 'Unnamed'));
}

type MultipleVariablesTable = Extract<DataTable, { kind: 'multiple_variables' }>;

/** @internal Data-frame column names, in source order, for a multiple-variables table. */
export function multipleVariablesFrameLabels(table: MultipleVariablesTable): string[] {
  return disambiguateFrameLabels(table.columns.map((col, idx) => col.name || `col_${idx + 1}`));
}

/** @internal Frame names of the selected numeric columns (all numeric columns when unfiltered). */
export function selectedNumericFrameLabels(
  table: MultipleVariablesTable,
  columnIds: readonly string[] | undefined,
): string[] {
  const labels = multipleVariablesFrameLabels(table);
  const filter = columnIds && columnIds.length > 0 ? new Set(columnIds) : null;
  return labels.filter((_, idx) => {
    const col = table.columns[idx]!;
    return col.kind === 'numeric' && (!filter || filter.has(col.id));
  });
}

/** @internal Raw data-frame labels that can appear as tick or legend text in an ejected figure. */
export function scriptTickLabels(table: DataTable, analysis: AnalysisNode | undefined): string[] {
  const spec = analysis?.spec;
  switch (table.kind) {
    case 'xy':
      return disambiguateScriptLabels(table.series.map((s) => s.name));
    case 'column': {
      const labels = scriptColumnLabels(table, analysis);
      if (spec?.kind !== 'roc') return labels;
      if (spec.curves && spec.curves.length > 0) return spec.curves.map((c) => c.name);
      const labelOf = (id: string | undefined, fallbackIdx: number): string => {
        const idx = id ? table.columns.findIndex((c) => c.id === id) : -1;
        return labels[idx >= 0 ? idx : fallbackIdx] ?? '';
      };
      return [`${labelOf(spec.caseColumnId, 1)} vs ${labelOf(spec.controlColumnId, 0)}`];
    }
    case 'grouped':
      return [...table.rowLabels, ...table.groups.map((g) => g.name)];
    case 'nested':
      return table.groups.flatMap((g) => [g.name, ...g.replicates.map((r) => r.batchId ?? r.name)]);
    case 'survival':
      return disambiguateScriptLabels(table.arms.map((a) => a.name));
    case 'contingency':
      return [
        ...disambiguateFrameLabels(table.rowLabels),
        ...disambiguateFrameLabels(table.columns.map((c) => c.name)),
      ];
    case 'parts_of_whole':
      return table.slices.map((s) => s.label);
    case 'multiple_variables': {
      const groupCol =
        spec?.kind === 'pca' && spec.groupColumnId
          ? table.columns.find((c) => c.id === spec.groupColumnId)
          : undefined;
      const groupValues = new Set<string>();
      for (const v of groupCol?.values ?? []) {
        if (v !== null && v !== undefined) groupValues.add(String(v));
      }
      return [...multipleVariablesFrameLabels(table), ...groupValues];
    }
    default:
      return [];
  }
}

/** Append without argument spreading, which throws RangeError on large row arrays. */
function pushLines(target: string[], rows: readonly string[]): void {
  for (const row of rows) target.push(row);
}

function isPartsOfWholeSliceExcludedPy(
  table: Extract<DataTable, { kind: 'parts_of_whole' }>,
  rowIndex: number,
): boolean {
  const slice = table.slices[rowIndex];
  if (!slice) return false;
  return (
    isCellExcluded(table, { columnId: 'values', subcolumnIndex: 0, rowIndex }) ||
    isCellExcluded(table, { columnId: 'slices', subcolumnIndex: 0, rowIndex }) ||
    isCellExcluded(table, { columnId: slice.id, subcolumnIndex: 0, rowIndex: 0 }) ||
    isCellExcluded(table, { columnId: slice.id, subcolumnIndex: 0, rowIndex })
  );
}

/** Strictly sanitize any text placed inside a Python `#` comment (zero newline code injection). */
function pyComment(s: string): string {
  return String(s).replace(/[\r\n\u2028\u2029\x00]+/g, ' ').trim();
}

function pyStr(s: string): string {
  return JSON.stringify(s);
}

function pyNum(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'np.nan';
  return String(v);
}

function uniqueStrings(arr: readonly string[]): string[] {
  return Array.from(new Set(arr));
}

function mapTailToPython(tail: string | undefined): string {
  if (tail === 'greater') return 'greater';
  if (tail === 'less') return 'less';
  return 'two-sided';
}

function resolveProvenanceFromWorkspace(
  workspace: SigCurveWorkspace,
  analysis: AnalysisNode,
): MethodSignature {
  const res = workspace.computedSnapshot?.results[analysis.id];
  return res?.methodSignature ?? getMethodSignatureForAnalysis(analysis.spec, res);
}

function buildMethodProvenanceHeaderPython(
  workspace: SigCurveWorkspace,
  analyses: readonly AnalysisNode[],
): string[] {
  if (analyses.length === 0) return [];
  const lines: string[] = [
    '# -----------------------------------------------------------------------------',
    '# Method Provenance & Parity',
  ];
  for (const an of analyses) {
    const sig = resolveProvenanceFromWorkspace(workspace, an);
    lines.push(
      `# Analysis: ${pyComment(an.name)} (${pyComment(an.spec.kind)})`,
      `#   Method: ${pyComment(sig.displayName)} [${pyComment(sig.algorithmId)}]`,
      `#   Variant: ${pyComment(sig.variant)}`,
      `#   Citation: ${pyComment(sig.citation)}`,
      `#   Prism Parity: ${pyComment(sig.prismParityStatus)} — ${pyComment(sig.prismParityNote)}`,
    );
    if (sig.knownDivergences.length > 0) {
      lines.push('#   Known Divergences:');
      for (const div of sig.knownDivergences) {
        lines.push(`#     - ${pyComment(div)}`);
      }
    }
  }
  lines.push('# -----------------------------------------------------------------------------');
  return lines;
}

function buildInlineDataPython(table: DataTable, analysis?: AnalysisNode): string[] {
  const lines: string[] = [];
  switch (table.kind) {
    case 'xy': {
      const seriesLabels = disambiguateScriptLabels(table.series.map((s) => s.name));
      const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
      if (isSummary) {
        const isAsymCi =
          table.subcolumnFormat === 'mean_ci_n' &&
          table.series.some((s) => s.subcolumns.length >= 4);
        const records: string[] = [];
        for (let si = 0; si < table.series.length; si++) {
          const s = table.series[si]!;
          const sLabel = seriesLabels[si]!;
          for (let r = 0; r < table.xValues.length; r++) {
            const x = table.xValues[r];
            const mean = s.subcolumns[0]?.[r];
            if (x === null || mean === null || mean === undefined) continue;
            const ex =
              isCellExcluded(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ||
              isCellExcluded(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r });
            if (isAsymCi) {
              records.push(
                `    {"x": ${pyNum(x)}, "y": ${pyNum(mean)}, "ci_lower": ${pyNum(s.subcolumns[1]?.[r])}, "ci_upper": ${pyNum(s.subcolumns[2]?.[r])}, "n": ${pyNum(s.subcolumns[3]?.[r])}, "series": ${pyStr(sLabel)}, "excluded": ${ex ? 'True' : 'False'}},`,
              );
            } else {
              records.push(
                `    {"x": ${pyNum(x)}, "y": ${pyNum(mean)}, "err": ${pyNum(s.subcolumns[1]?.[r])}, "n": ${pyNum(s.subcolumns[2]?.[r])}, "series": ${pyStr(sLabel)}, "excluded": ${ex ? 'True' : 'False'}},`,
              );
            }
          }
        }
        const cols = isAsymCi
          ? '["x", "y", "ci_lower", "ci_upper", "n", "series", "excluded"]'
          : '["x", "y", "err", "n", "series", "excluded"]';
        lines.push(
          `# Pre-summarized XY table (${table.subcolumnFormat})`,
          'df_raw = pd.DataFrame([',
        );
        pushLines(lines, records);
        lines.push(
          `], columns=${cols})`,
          ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
          'df = df_raw[~df_raw["excluded"]].copy()',
          `series_order = [${uniqueStrings(seriesLabels).map(pyStr).join(', ')}]`,
        );
        break;
      }

      const records: string[] = [];
      for (let si = 0; si < table.series.length; si++) {
        const s = table.series[si]!;
        const sLabel = seriesLabels[si]!;
        for (let sc = 0; sc < s.subcolumns.length; sc++) {
          const vals = s.subcolumns[sc];
          for (let r = 0; r < table.xValues.length; r++) {
            const x = table.xValues[r];
            const y = vals[r];
            if (x === null || y === null || y === undefined) continue;
            const ex =
              isCellExcluded(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ||
              isCellExcluded(table, { columnId: s.id, subcolumnIndex: sc, rowIndex: r });
            records.push(
              `    {"x": ${pyNum(x)}, "y": ${pyNum(y)}, "series": ${pyStr(sLabel)}, "replicate": ${sc + 1}, "excluded": ${ex ? 'True' : 'False'}},`,
            );
          }
        }
      }
      lines.push(
        'df_raw = pd.DataFrame([',
      );
      pushLines(lines, records);
      lines.push(
        '], columns=["x", "y", "series", "replicate", "excluded"])',
        ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
        'df = df_raw[~df_raw["excluded"]].copy()',
        `series_order = [${uniqueStrings(seriesLabels).map(pyStr).join(', ')}]`,
      );
      break;
    }

    case 'column': {
      const labels = scriptColumnLabels(table, analysis);
      const columnIndices: number[] | undefined = analysis?.spec.kind === 'two_sample_test' ? [] : undefined;
      const records: string[] = [];
      for (const [i, col] of table.columns.entries()) {
        for (let r = 0; r < col.values.length; r++) {
          const v = col.values[r];
          if (v === null || v === undefined) continue;
          const ex = isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r });
          columnIndices?.push(i + 1);
          records.push(
            `    {"group": ${pyStr(labels[i]!)}, "value": ${pyNum(v)}, "subject": ${r + 1}, "excluded": ${ex ? 'True' : 'False'}},`,
          );
        }
      }
      lines.push(
        'df_raw = pd.DataFrame([',
      );
      pushLines(lines, records);
      lines.push(
        '], columns=["group", "value", "subject", "excluded"])',
        ...(columnIndices ? [`df_raw["column_index"] = [${columnIndices.join(', ')}]`] : []),
        ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
        'df = df_raw[~df_raw["excluded"]].copy()',
        `group_order = [${uniqueStrings(labels).map(pyStr).join(', ')}]`,
      );
      break;
    }

    case 'grouped': {
      const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
      if (isSummary) {
        const isAsymCi =
          table.subcolumnFormat === 'mean_ci_n' &&
          table.groups.some((g) => g.subcolumns.length >= 4);
        const records: string[] = [];
        for (const g of table.groups) {
          for (let r = 0; r < table.rowLabels.length; r++) {
            const mean = g.subcolumns[0]?.[r];
            if (mean === null || mean === undefined) continue;
            const ex = isCellExcluded(table, { columnId: g.id, subcolumnIndex: 0, rowIndex: r });
            if (isAsymCi) {
              records.push(
                `    {"row_factor": ${pyStr(table.rowLabels[r])}, "col_factor": ${pyStr(g.name)}, "value": ${pyNum(mean)}, "ci_lower": ${pyNum(g.subcolumns[1]?.[r])}, "ci_upper": ${pyNum(g.subcolumns[2]?.[r])}, "n": ${pyNum(g.subcolumns[3]?.[r])}, "excluded": ${ex ? 'True' : 'False'}},`,
              );
            } else {
              records.push(
                `    {"row_factor": ${pyStr(table.rowLabels[r])}, "col_factor": ${pyStr(g.name)}, "value": ${pyNum(mean)}, "err": ${pyNum(g.subcolumns[1]?.[r])}, "n": ${pyNum(g.subcolumns[2]?.[r])}, "excluded": ${ex ? 'True' : 'False'}},`,
              );
            }
          }
        }
        const cols = isAsymCi
          ? '["row_factor", "col_factor", "value", "ci_lower", "ci_upper", "n", "excluded"]'
          : '["row_factor", "col_factor", "value", "err", "n", "excluded"]';
        lines.push(
          `# Pre-summarized Grouped table (${table.subcolumnFormat})`,
          'df_raw = pd.DataFrame([',
        );
        pushLines(lines, records);
        lines.push(
          `], columns=${cols})`,
          ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
          'df = df_raw[~df_raw["excluded"]].copy()',
          `row_order = [${uniqueStrings(table.rowLabels).map(pyStr).join(', ')}]`,
          `col_order = [${uniqueStrings(table.groups.map((g) => g.name)).map(pyStr).join(', ')}]`,
        );
        break;
      }

      const records: string[] = [];
      for (const g of table.groups) {
        for (let sc = 0; sc < g.subcolumns.length; sc++) {
          for (let r = 0; r < table.rowLabels.length; r++) {
            const v = g.subcolumns[sc]?.[r];
            if (v === null || v === undefined) continue;
            const ex = isCellExcluded(table, { columnId: g.id, subcolumnIndex: sc, rowIndex: r });
            records.push(
              `    {"row_factor": ${pyStr(table.rowLabels[r])}, "col_factor": ${pyStr(g.name)}, "subject": ${pyStr(`${g.id}_S${sc + 1}`)}, "value": ${pyNum(v)}, "excluded": ${ex ? 'True' : 'False'}},`,
            );
          }
        }
      }
      lines.push(
        'df_raw = pd.DataFrame([',
      );
      pushLines(lines, records);
      lines.push(
        '], columns=["row_factor", "col_factor", "subject", "value", "excluded"])',
        ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
        'df = df_raw[~df_raw["excluded"]].copy()',
        `row_order = [${uniqueStrings(table.rowLabels).map(pyStr).join(', ')}]`,
        `col_order = [${uniqueStrings(table.groups.map((g) => g.name)).map(pyStr).join(', ')}]`,
      );
      break;
    }

    case 'nested': {
      const records: string[] = [];
      for (const g of table.groups) {
        for (let ri = 0; ri < g.replicates.length; ri++) {
          const rep = g.replicates[ri];
          const repKey = rep.id || `${g.id}_rep${ri + 1}`;
          const batchLabel = rep.batchId ?? rep.name;
          for (let r = 0; r < rep.values.length; r++) {
            const v = rep.values[r];
            if (v === null || v === undefined) continue;
            const ex =
              isCellExcluded(table, { columnId: g.id, subcolumnIndex: ri, rowIndex: r }) ||
              isCellExcluded(table, { columnId: rep.id, subcolumnIndex: 0, rowIndex: r });
            records.push(
              `    {"condition": ${pyStr(g.name)}, "bio_replicate": ${pyStr(repKey)}, "batch": ${pyStr(batchLabel)}, "value": ${pyNum(v)}, "excluded": ${ex ? 'True' : 'False'}},`,
            );
          }
        }
      }
      lines.push(
        'df_raw = pd.DataFrame([',
      );
      pushLines(lines, records);
      lines.push(
        '], columns=["condition", "bio_replicate", "batch", "value", "excluded"])',
        ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
        'df = df_raw[~df_raw["excluded"]].copy()',
        `condition_order = [${uniqueStrings(table.groups.map((g) => g.name)).map(pyStr).join(', ')}]`,
      );
      break;
    }

    case 'survival': {
      const armLabels = disambiguateScriptLabels(table.arms.map((a) => a.name));
      const records: string[] = [];
      for (let ai = 0; ai < table.arms.length; ai++) {
        const arm = table.arms[ai]!;
        const armLabel = armLabels[ai]!;
        const len = Math.min(arm.times.length, arm.status.length);
        for (let r = 0; r < len; r++) {
          if (arm.times[r] === null || arm.status[r] === null) continue;
          if (
            isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r }) ||
            isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 1, rowIndex: r })
          ) {
            continue;
          }
          records.push(
            `    {"arm": ${pyStr(armLabel)}, "time": ${pyNum(arm.times[r])}, "status": ${pyNum(arm.status[r])}},`,
          );
        }
      }
      lines.push(
        'df = pd.DataFrame([',
      );
      pushLines(lines, records);
      lines.push(
        '], columns=["arm", "time", "status"])',
        `arm_order = [${uniqueStrings(armLabels).map(pyStr).join(', ')}]`,
      );
      break;
    }

    case 'contingency': {
      const uniqueRowLabels = disambiguateFrameLabels(table.rowLabels);
      const uniqueColLabels = disambiguateFrameLabels(table.columns.map((c) => c.name));
      const records: string[] = [];
      const matRows: string[] = [];
      for (let r = 0; r < table.rowLabels.length; r++) {
        const rowVals: number[] = [];
        for (let cIdx = 0; cIdx < table.columns.length; cIdx++) {
          const col = table.columns[cIdx]!;
          const rawC = col.counts[r];
          const ex = isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r });
          const eff = !ex && typeof rawC === 'number' && Number.isFinite(rawC) ? rawC : 0;
          rowVals.push(eff);
          if (rawC === null || rawC === undefined) continue;
          records.push(
            `    {"outcome": ${pyStr(uniqueRowLabels[r]!)}, "group": ${pyStr(uniqueColLabels[cIdx]!)}, "count": ${pyNum(rawC)}, "excluded": ${ex ? 'True' : 'False'}},`,
          );
        }
        matRows.push(`    [${rowVals.join(', ')}],`);
      }
      lines.push(
        'df_raw = pd.DataFrame([',
      );
      pushLines(lines, records);
      lines.push(
        '], columns=["outcome", "group", "count", "excluded"])',
        ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
        'df = df_raw[~df_raw["excluded"]].copy()',
        `outcome_order = [${uniqueRowLabels.map(pyStr).join(', ')}]`,
        `group_order = [${uniqueColLabels.map(pyStr).join(', ')}]`,
        'ct_full = pd.DataFrame([',
      );
      pushLines(lines, matRows);
      lines.push(
        '], index=outcome_order, columns=group_order, dtype=float)',
        'ct = ct_full.loc[ct_full.sum(axis=1) > 0, ct_full.sum(axis=0) > 0].copy()',
        'outcome_order = ct.index.tolist()',
        'group_order = ct.columns.tolist()',
      );
      break;
    }

    case 'parts_of_whole': {
      const records = table.slices.map((s, r) => {
        const ex = isPartsOfWholeSliceExcludedPy(table, r);
        return `    {"slice": ${pyStr(s.label)}, "value": ${pyNum(s.value)}, "excluded": ${ex ? 'True' : 'False'}},`;
      });
      lines.push(
        'df_raw = pd.DataFrame([',
      );
      pushLines(lines, records);
      lines.push(
        '], columns=["slice", "value", "excluded"])',
        ...(records.length === 0 ? ['df_raw["excluded"] = df_raw["excluded"].astype(bool)'] : []),
        'df = df_raw[~df_raw["excluded"]].copy()',
      );
      break;
    }

    case 'multiple_variables': {
      const nRows = table.columns.reduce((m, c) => Math.max(m, c.values.length), 0);
      const colNames = multipleVariablesFrameLabels(table);
      const records: string[] = [];
      for (let r = 0; r < nRows; r++) {
        const fields = table.columns.map((col, idx) => {
          const ex = isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r });
          const v = ex ? null : col.values[r];
          const formatted =
            v === null || v === undefined
              ? 'None'
              : typeof v === 'number'
                ? pyNum(v)
                : pyStr(String(v));
          return `${pyStr(colNames[idx]!)}: ${formatted}`;
        });
        records.push(`    {${fields.join(', ')}},`);
      }
      const cols = `[${colNames.map(pyStr).join(', ')}]`;
      lines.push('df = pd.DataFrame([');
      pushLines(lines, records);
      lines.push(`], columns=${cols})`);
      break;
    }

    default:
      lines.push('df = pd.DataFrame()');
      break;
  }
  return lines;
}

/** Self-contained exact F-threshold profile-likelihood CI helper (matching SigCurve & Prism). */
function emitProfileLikelihoodHelperPython(): string[] {
  return [
    '',
    'def _compute_weights(x, y, mode="none", sub_df=None, subcol_fmt="replicates"):',
    '    x = np.asarray(x, dtype=float)',
    '    y = np.asarray(y, dtype=float)',
    '    if mode == "none":',
    '        return np.ones_like(y)',
    '    if mode in ("1/Y", "1/Y2", "1/Y^2"):',
    '        ay = np.abs(y)',
    '        pos = ay[ay > float(np.max(ay)) * 1e-12] if len(ay) > 0 else np.array([])',
    '        floor = float(np.min(pos)) if len(pos) > 0 else 1e-12',
    '        denom = np.maximum(ay, floor)',
    '        return 1.0 / (denom ** 2 if "2" in mode else denom)',
    '    if mode in ("1/X", "1/X2", "1/X^2"):',
    '        ax = np.abs(x)',
    '        pos = ax[ax > float(np.max(ax)) * 1e-12] if len(ax) > 0 else np.array([])',
    '        floor = float(np.min(pos)) if len(pos) > 0 else 1e-12',
    '        denom = np.maximum(ax, floor)',
    '        return 1.0 / (denom ** 2 if "2" in mode else denom)',
    '    if mode in ("1/SD2", "1/SD^2"):',
    '        n_obs = len(y)',
    '        sd_vec = np.ones(n_obs, dtype=float)',
    '        n_vec = np.ones(n_obs, dtype=float)',
    '        if sub_df is not None and subcol_fmt != "replicates":',
    '            if "n" in sub_df.columns:',
    '                nv = pd.to_numeric(sub_df["n"], errors="coerce").to_numpy(dtype=float)',
    '                n_vec = np.where(np.isfinite(nv) & (nv >= 1.0), nv, 1.0)',
    '            if subcol_fmt == "mean_sd_n" and "err" in sub_df.columns:',
    '                sd_vec = np.abs(pd.to_numeric(sub_df["err"], errors="coerce").to_numpy(dtype=float))',
    '            elif subcol_fmt == "mean_sem_n" and "err" in sub_df.columns:',
    '                sd_vec = np.abs(pd.to_numeric(sub_df["err"], errors="coerce").to_numpy(dtype=float)) * np.sqrt(n_vec)',
    '            elif subcol_fmt == "mean_ci_n":',
    '                if "ci_lower" in sub_df.columns and "ci_upper" in sub_df.columns:',
    '                    hw = 0.5 * np.abs(pd.to_numeric(sub_df["ci_upper"], errors="coerce").to_numpy(dtype=float) - pd.to_numeric(sub_df["ci_lower"], errors="coerce").to_numpy(dtype=float))',
    '                elif "err" in sub_df.columns:',
    '                    hw = np.abs(pd.to_numeric(sub_df["err"], errors="coerce").to_numpy(dtype=float))',
    '                else:',
    '                    hw = np.ones(n_obs, dtype=float)',
    '                t_q = np.where(n_vec > 1.0, stats.t.ppf(0.975, np.maximum(1.0, n_vec - 1.0)), 1.959963984540054)',
    '                sd_vec = (hw / t_q) * np.sqrt(n_vec)',
    '        else:',
    '            sd_vec = np.full(n_obs, np.nan, dtype=float)',
    '            pos_sds = []',
    '            for xv in np.unique(x):',
    '                idx = np.where(x == xv)[0]',
    '                if len(idx) >= 2:',
    '                    sx = float(np.std(y[idx], ddof=1))',
    '                    if np.isfinite(sx) and sx > 0.0:',
    '                        sd_vec[idx] = sx',
    '                        pos_sds.append(sx)',
    '            fallback_sd = float(np.median(pos_sds)) if len(pos_sds) > 0 else 1.0',
    '            sd_vec = np.where(np.isfinite(sd_vec) & (sd_vec > 0.0), sd_vec, fallback_sd)',
    '        safe_sd = np.maximum(np.where(np.isfinite(sd_vec) & (sd_vec > 0.0), sd_vec, 1.0), 1e-30)',
    '        return n_vec / (safe_sd ** 2)',
    '    return np.ones_like(y)',
    '',
    'def _estimate_x_cross(x, y):',
    '    order = np.argsort(x)',
    '    xs, ys = x[order], y[order]',
    '    uniq_x = np.unique(xs)',
    '    by = np.array([np.mean(ys[xs == ux]) for ux in uniq_x], dtype=float)',
    '    y_mid = 0.5 * (float(np.min(ys)) + float(np.max(ys)))',
    '    for k in range(len(uniq_x) - 1):',
    '        y0, y1 = by[k], by[k + 1]',
    '        if (y0 - y_mid) * (y1 - y_mid) <= 0 and y0 != y1:',
    '            return float(uniq_x[k] + ((y_mid - y0) / (y1 - y0)) * (uniq_x[k + 1] - uniq_x[k]))',
    '    return float(uniq_x[int(np.argmin(np.abs(by - y_mid)))])',
    '',
    'def _fit_curve_multistart(model_fn, x, y, p0_list, bounds=(-np.inf, np.inf), weights=None, fixed_vals=None, robust_loss="none"):',
    '    x = np.asarray(x, dtype=float)',
    '    y = np.asarray(y, dtype=float)',
    '    w = np.ones_like(y) if weights is None else np.asarray(weights, dtype=float)',
    '    p_total = len(p0_list[0])',
    '    lb = np.full(p_total, bounds[0], dtype=float) if np.isscalar(bounds[0]) else np.asarray(bounds[0], dtype=float)',
    '    ub = np.full(p_total, bounds[1], dtype=float) if np.isscalar(bounds[1]) else np.asarray(bounds[1], dtype=float)',
    '    fvals = np.full(p_total, np.nan, dtype=float) if fixed_vals is None else np.asarray(fixed_vals, dtype=float)',
    '    free_idx = [i for i in range(p_total) if not np.isfinite(fvals[i])]',
    '    def expand(free_p):',
    '        full = fvals.copy()',
    '        for k, idx_ in enumerate(free_idx):',
    '            full[idx_] = free_p[k]',
    '        return full',
    '    if len(free_idx) == 0:',
    '        return fvals.copy(), np.zeros((p_total, p_total), dtype=float), w',
    '    lb_f, ub_f = lb[free_idx], ub[free_idx]',
    '    def reduced_model(xv, *free_p):',
    '        return model_fn(xv, *expand(free_p))',
    '    def run_weighted(w_cur, seeds):',
    '        sigma = 1.0 / np.sqrt(np.maximum(w_cur, 1e-300))',
    '        best_p, best_c, best_ss = None, None, np.inf',
    '        for p0_full in seeds:',
    '            p0_arr = np.asarray(p0_full, dtype=float)[free_idx]',
    '            p0_arr = np.clip(p0_arr, lb_f + 1e-12 * np.where(np.isfinite(lb_f), np.maximum(np.abs(lb_f), 1.0), 0.0), ub_f - 1e-12 * np.where(np.isfinite(ub_f), np.maximum(np.abs(ub_f), 1.0), 0.0))',
    '            try:',
    '                popt_f, pcov_f = optimize.curve_fit(',
    '                    reduced_model, x, y, p0=p0_arr, sigma=sigma, absolute_sigma=False,',
    '                    bounds=(lb_f, ub_f), maxfev=15000',
    '                )',
    '                pred = model_fn(x, *expand(popt_f))',
    '                ss = float(np.sum(w_cur * (y - pred) ** 2))',
    '                if np.isfinite(ss) and ss < best_ss:',
    '                    best_p, best_c, best_ss = popt_f, pcov_f, ss',
    '            except Exception:',
    '                continue',
    '        return best_p, best_c',
    '    best_p, best_c = run_weighted(w, p0_list)',
    '    if best_p is None:',
    '        raise RuntimeError("Nonlinear curve_fit did not converge from any initial seed")',
    '    eff_w = w.copy()',
    '    if robust_loss in ("lorentzian", "huber", "tukey") and len(y) > len(free_idx):',
    '        cur_full = expand(best_p)',
    '        n_obs = len(y)',
    '        df_r = max(1, n_obs - len(free_idx))',
    '        y_scale = float(np.max(np.abs(y) * np.sqrt(np.maximum(w, 0.0)))) if n_obs > 0 else 1.0',
    '        for _outer in range(20):',
    '            res_w = np.abs((y - model_fn(x, *cur_full)) * np.sqrt(np.maximum(w, 0.0)))',
    '            p68 = float(np.quantile(res_w, 0.6826894921370858))',
    '            rsdr = p68 * (n_obs / df_r)',
    '            sc = max(rsdr, max(1e-300, max(y_scale, float(np.max(res_w))) * 1e-12))',
    '            u = res_w / sc',
    '            if robust_loss == "lorentzian":',
    '                w_rob = 1.0 / (1.0 + u * u)',
    '            elif robust_loss == "huber":',
    '                w_rob = np.where(u <= 1.345, 1.0, 1.345 / u)',
    '            else:',
    '                w_rob = np.where(u >= 4.685, 1e-12, np.maximum((1.0 - (u / 4.685) ** 2) ** 2, 1e-12))',
    '            eff_w = w * w_rob',
    '            np_f, nc_f = run_weighted(eff_w, [cur_full])',
    '            if np_f is None:',
    '                break',
    '            next_full = expand(np_f)',
    '            rel_chg = float(np.max(np.abs(next_full - cur_full) / np.maximum(np.abs(cur_full), 1.0)))',
    '            cur_full, best_p, best_c = next_full, np_f, nc_f',
    '            if rel_chg < 1e-9:',
    '                break',
    '    full_popt = expand(best_p)',
    '    full_pcov = np.full((p_total, p_total), np.nan, dtype=float)',
    '    if best_c is not None and best_c.shape == (len(free_idx), len(free_idx)):',
    '        for r_k, ri in enumerate(free_idx):',
    '            for c_k, ci in enumerate(free_idx):',
    '                full_pcov[ri, ci] = best_c[r_k, c_k]',
    '    return full_popt, full_pcov, eff_w',
    '',
    'def _profile_likelihood_ci(model_fn, x, y, popt, pcov, param_idx, alpha=0.05, bounds=(-np.inf, np.inf), weights=None, fixed_vals=None):',
    '    """',
    '    Exact asymmetrical F-threshold profile-likelihood CI (matching SigCurve & Prism):',
    '      SS_profile(theta_j) = SS_min * (1 + F_{1, df, 1 - alpha} / df)',
    '    """',
    '    x = np.asarray(x, dtype=float)',
    '    y = np.asarray(y, dtype=float)',
    '    w = np.ones_like(y) if weights is None else np.asarray(weights, dtype=float)',
    '    sw = np.sqrt(w)',
    '    popt = np.asarray(popt, dtype=float)',
    '    n, p_all = len(x), len(popt)',
    '    fvals = np.full(p_all, np.nan, dtype=float) if fixed_vals is None else np.asarray(fixed_vals, dtype=float)',
    '    est = float(popt[param_idx])',
    '    if np.isfinite(fvals[param_idx]):',
    '        return est, est, (est, est)',
    '    free_all = [i for i in range(p_all) if not np.isfinite(fvals[i])]',
    '    p = len(free_all)',
    '    df = n - p',
    '    lb = np.full(p_all, bounds[0], dtype=float) if np.isscalar(bounds[0]) else np.asarray(bounds[0], dtype=float)',
    '    ub = np.full(p_all, bounds[1], dtype=float) if np.isscalar(bounds[1]) else np.asarray(bounds[1], dtype=float)',
    '    se = float(np.sqrt(pcov[param_idx, param_idx])) if (pcov is not None and np.isfinite(pcov[param_idx, param_idx]) and pcov[param_idx, param_idx] >= 0) else np.nan',
    '    t_crit = float(stats.t.ppf(1.0 - alpha / 2.0, df)) if df > 0 else np.nan',
    '    wald = (est - t_crit * se, est + t_crit * se) if (np.isfinite(se) and np.isfinite(t_crit)) else (None, None)',
    '    ss_min = float(np.sum(w * (y - model_fn(x, *popt)) ** 2))',
    '    if df <= 0 or not np.isfinite(ss_min):',
    '        return None, None, wald',
    '    if ss_min <= 1e-30:',
    '        return est, est, (est, est)',
    '    f_crit = float(stats.f.ppf(1.0 - alpha, 1, df))',
    '    ss_target = ss_min * (1.0 + f_crit / df)',
    '    nuis_idx = [i for i in free_all if i != param_idx]',
    '    nuis_lb, nuis_ub = lb[nuis_idx], ub[nuis_idx]',
    '    best_nuis = popt[nuis_idx].copy()',
    '',
    '    def eval_profile(val, warm):',
    '        if len(nuis_idx) == 0:',
    '            full = popt.copy()',
    '            full[param_idx] = val',
    '            pred = model_fn(x, *full)',
    '            ss = float(np.sum(w * (y - pred) ** 2))',
    '            return (ss, warm) if np.isfinite(ss) else (np.inf, warm)',
    '        def resid(nuis):',
    '            full = popt.copy()',
    '            full[param_idx] = val',
    '            full[nuis_idx] = nuis',
    '            return sw * (y - model_fn(x, *full))',
    '        best_s, best_x = np.inf, best_nuis',
    '        for start in (warm, best_nuis):',
    '            if start is None:',
    '                continue',
    '            try:',
    '                sol = optimize.least_squares(',
    '                    resid, np.clip(start, nuis_lb, nuis_ub),',
    '                    bounds=(nuis_lb, nuis_ub), ftol=1e-11, xtol=1e-11, gtol=1e-11, max_nfev=300',
    '                )',
    '                ss = float(np.sum(sol.fun ** 2))',
    '                if np.isfinite(ss) and ss < best_s:',
    '                    best_s, best_x = ss, sol.x',
    '            except Exception:',
    '                continue',
    '        return (best_s, best_x) if np.isfinite(best_s) else (np.inf, warm)',
    '',
    '    scale = max(abs(est), se if (np.isfinite(se) and se > 0) else 0.0, 1e-6)',
    '    init_step = min(max(0.35 * se, 1e-6 * scale), 5.0 * scale) if (np.isfinite(se) and se > 0) else 0.2 * scale',
    '    max_excursion = max(1e5 * scale, 500.0 * se if (np.isfinite(se) and se > 0) else 1e5 * scale)',
    '    delta_ss = max(ss_target - ss_min, 1e-30)',
    '',
    '    def trace(direction):',
    '        hard = lb[param_idx] if direction < 0 else ub[param_idx]',
    '        if np.isfinite(hard) and direction * (hard - est) <= 1e-12 * max(abs(hard), scale):',
    '            return None',
    '        prev_v, prev_ss, prev_nuis = est, ss_min, best_nuis.copy()',
    '        step, flat = init_step, 0',
    '        for _ in range(40):',
    '            trial_v = prev_v + direction * step',
    '            hit_bound = False',
    '            if np.isfinite(hard) and direction * (trial_v - hard) >= 0:',
    '                trial_v = float(hard)',
    '                hit_bound = True',
    '            if abs(trial_v - est) > max_excursion:',
    '                trial_v = est + direction * max_excursion',
    '            ss_t, nuis_t = eval_profile(trial_v, prev_nuis)',
    '            if not np.isfinite(ss_t):',
    '                sub_step = 0.5 * (trial_v - prev_v)',
    '                recovered = False',
    '                for _bt in range(10):',
    '                    cand_v = prev_v + sub_step',
    '                    ss_sub, nuis_sub = eval_profile(cand_v, prev_nuis)',
    '                    if np.isfinite(ss_sub):',
    '                        trial_v, ss_t, nuis_t, hit_bound, recovered = cand_v, ss_sub, nuis_sub, False, True',
    '                        break',
    '                    sub_step *= 0.5',
    '                if not recovered:',
    '                    return None',
    '            if ss_t >= ss_target:',
    '                lo_v, hi_v = (prev_v, trial_v) if prev_v < trial_v else (trial_v, prev_v)',
    '                anchor_nuis = prev_nuis.copy()',
    '                def obj(v):',
    '                    s, _ = eval_profile(v, anchor_nuis)',
    '                    return s - ss_target',
    '                try:',
    '                    return float(optimize.brentq(obj, lo_v, hi_v, xtol=1e-8, rtol=1e-8, maxiter=50))',
    '                except Exception:',
    '                    return 0.5 * (lo_v + hi_v)',
    '            if hit_bound or abs(trial_v - est) >= max_excursion * (1.0 - 1e-9):',
    '                return None',
    '            if abs(trial_v - est) > 20.0 * scale and (ss_t - prev_ss) / delta_ss < 1e-6:',
    '                flat += 1',
    '                if flat >= 4:',
    '                    return None',
    '            else:',
    '                flat = 0',
    '            prev_v, prev_ss, prev_nuis = trial_v, ss_t, nuis_t',
    '            step *= 1.8',
    '        return None',
    '',
    '    return trace(-1), trace(1), wald',
  ];
}

/** Self-contained exact Baptista-Pike conditional OR CI & Woolf logit OR CI helpers. */
function emitBaptistaPikeHelperPython(): string[] {
  return [
    '',
    'def _baptista_pike_or_ci(a, b, c, d, alpha=0.05):',
    '    """Exact Baptista-Pike (1977) conditional Odds Ratio CI via noncentral hypergeometric inversion (Prism default)."""',
    '    a, b, c, d = int(round(a)), int(round(b)), int(round(c)), int(round(d))',
    '    n1, n2, m1 = a + b, c + d, a + c',
    '    lo_k, hi_k = max(0, m1 - n2), min(n1, m1)',
    '    ks = np.arange(lo_k, hi_k + 1, dtype=float)',
    '    log_comb = (',
    '        special.gammaln(n1 + 1) - special.gammaln(ks + 1) - special.gammaln(n1 - ks + 1)',
    '        + special.gammaln(n2 + 1) - special.gammaln(m1 - ks + 1) - special.gammaln(n2 - (m1 - ks) + 1)',
    '    )',
    '    a_idx = a - lo_k',
    '',
    '    def two_sided_p(log_psi):',
    '        lw = log_comb + ks * log_psi',
    '        lw -= np.max(lw)',
    '        probs = np.exp(lw)',
    '        probs /= np.sum(probs)',
    '        p_obs = probs[a_idx]',
    '        return float(np.sum(probs[probs <= p_obs * (1.0 + 1e-12)]))',
    '',
    '    or_anchor = (a * d) / (b * c) if (a > 0 and b > 0 and c > 0 and d > 0) else 1.0',
    '    anchor = float(np.log(max(or_anchor, 1e-12)))',
    '',
    '    if a <= lo_k:',
    '        ci_lo = 0.0',
    '    else:',
    '        hi_lp = anchor',
    '        while two_sided_p(hi_lp) < alpha and hi_lp < 60.0:',
    '            hi_lp += 1.0',
    '        lo_lp = hi_lp - 1.0',
    '        while two_sided_p(lo_lp) > alpha and lo_lp > -60.0:',
    '            lo_lp -= 2.0',
    '        if two_sided_p(lo_lp) > alpha:',
    '            ci_lo = 0.0',
    '        else:',
    '            for _ in range(80):',
    '                mid = 0.5 * (lo_lp + hi_lp)',
    '                if two_sided_p(mid) < alpha:',
    '                    lo_lp = mid',
    '                else:',
    '                    hi_lp = mid',
    '            ci_lo = float(np.exp(0.5 * (lo_lp + hi_lp)))',
    '',
    '    if a >= hi_k:',
    '        ci_hi = float("inf")',
    '    else:',
    '        lo_lp = anchor',
    '        while two_sided_p(lo_lp) < alpha and lo_lp > -60.0:',
    '            lo_lp -= 1.0',
    '        hi_lp = lo_lp + 1.0',
    '        while two_sided_p(hi_lp) > alpha and hi_lp < 60.0:',
    '            hi_lp += 2.0',
    '        if two_sided_p(hi_lp) > alpha:',
    '            ci_hi = float("inf")',
    '        else:',
    '            for _ in range(80):',
    '                mid = 0.5 * (lo_lp + hi_lp)',
    '                if two_sided_p(mid) < alpha:',
    '                    hi_lp = mid',
    '                else:',
    '                    lo_lp = mid',
    '            ci_hi = float(np.exp(0.5 * (lo_lp + hi_lp)))',
    '    return ci_lo, ci_hi',
    '',
    'def _woolf_or_ci(a, b, c, d, alpha=0.05):',
    '    """Asymptotic Woolf logit Odds Ratio CI (with +0.5 Haldane-Anscombe adjustment if any cell is 0)."""',
    '    adj = 0.5 if (a == 0 or b == 0 or c == 0 or d == 0) else 0.0',
    '    aa, bb, cc, dd = a + adj, b + adj, c + adj, d + adj',
    '    log_or = np.log((aa * dd) / (bb * cc))',
    '    se = np.sqrt(1.0 / aa + 1.0 / bb + 1.0 / cc + 1.0 / dd)',
    '    z = float(stats.norm.ppf(1.0 - alpha / 2.0))',
    '    return float(np.exp(log_or - z * se)), float(np.exp(log_or + z * se))',
    '',
    'def _fisher_exact_rxc(mat, max_nodes=500000):',
    '    """Exact R x C Fisher-Freeman-Halton p-value (matches R fisher.test() & SigCurve fisherExactRxC)."""',
    '    arr = np.rint(np.asarray(mat, dtype=float)).astype(int)',
    '    arr = arr[arr.sum(axis=1) > 0][:, arr.sum(axis=0) > 0]',
    '    if arr.shape[0] <= 1 or arr.shape[1] <= 1:',
    '        return 1.0, True',
    '    if arr.shape[0] > arr.shape[1]:',
    '        arr = arr.T',
    '    R, C = arr.shape',
    '    row_sums = arr.sum(axis=1).tolist()',
    '    col_sums = arr.sum(axis=0).tolist()',
    '    N = int(arr.sum())',
    '    ln_f = special.gammaln(np.arange(N + 1) + 1.0)',
    '    ln_num = float(np.sum(ln_f[row_sums]) + np.sum(ln_f[col_sums]) - ln_f[N])',
    '    ln_obs = float(np.sum(ln_f[arr]))',
    '    order = np.argsort(col_sums)',
    '    c_sorted = [int(col_sums[j]) for j in order]',
    '    thresh = ln_obs - 1e-11',
    '    rem = list(row_sums)',
    '    p_acc = [0.0]',
    '    nodes = [0]',
    '    exceeded = [False]',
    '    def fill_row(col_idx, row_idx, rem_col, cur_ln):',
    '        if exceeded[0]:',
    '            return',
    '        if row_idx == R - 1:',
    '            if 0 <= rem_col <= rem[row_idx]:',
    '                rem[row_idx] -= rem_col',
    '                dfs_col(col_idx + 1, cur_ln + float(ln_f[rem_col]))',
    '                rem[row_idx] += rem_col',
    '            return',
    '        max_other = sum(rem[row_idx + 1:])',
    '        lo, hi = max(0, rem_col - max_other), min(rem_col, rem[row_idx])',
    '        for x in range(lo, hi + 1):',
    '            rem[row_idx] -= x',
    '            fill_row(col_idx, row_idx + 1, rem_col - x, cur_ln + float(ln_f[x]))',
    '            rem[row_idx] += x',
    '            if exceeded[0]:',
    '                return',
    '    def dfs_col(col_idx, cur_ln):',
    '        if exceeded[0]:',
    '            return',
    '        nodes[0] += 1',
    '        if nodes[0] > max_nodes:',
    '            exceeded[0] = True',
    '            return',
    '        if col_idx == C - 1:',
    '            fin = cur_ln + sum(float(ln_f[r]) for r in rem)',
    '            if fin >= thresh:',
    '                p_acc[0] += float(np.exp(ln_num - fin))',
    '            return',
    '        fill_row(col_idx, 0, c_sorted[col_idx], cur_ln)',
    '    dfs_col(0, 0.0)',
    '    return (min(1.0, p_acc[0]), True) if not exceeded[0] else (None, False)',
  ];
}

/** Self-contained exact DeLong (1988) / Sun & Xu (2014) ROC AUC & SE helper. */
function emitDeLongRocHelperPython(): string[] {
  return [
    '',
    'def _delong_roc_auc_se(controls, cases, direction="higher_is_positive", se_method="delong", alpha=0.05):',
    '    """Exact DeLong (1988) / Sun & Xu (2014) O((m+n)log(m+n)) ROC AUC, SE & placement vectors (matches R pROC)."""',
    '    neg = np.asarray(controls, dtype=float)',
    '    pos = np.asarray(cases, dtype=float)',
    '    neg = neg[np.isfinite(neg)]',
    '    pos = pos[np.isfinite(pos)]',
    '    m, n = len(pos), len(neg)',
    '    if m == 0 or n == 0:',
    '        return {"auc": np.nan, "se": np.nan, "variance": np.nan, "ciLower": np.nan, "ciUpper": np.nan, "fpr": np.array([]), "tpr": np.array([]), "v10": np.array([]), "v01": np.array([])}',
    '    def _components(c_arr, p_arr):',
    '        comb = np.concatenate([p_arr, c_arr])',
    '        r_all = stats.rankdata(comb, method="average")',
    '        r_pos = stats.rankdata(p_arr, method="average")',
    '        r_neg = stats.rankdata(c_arr, method="average")',
    '        v10 = (r_all[:len(p_arr)] - r_pos) / len(c_arr)',
    '        v01 = 1.0 - (r_all[len(p_arr):] - r_neg) / len(p_arr)',
    '        auc_v = float(np.mean(v10))',
    '        s10 = float(np.var(v10, ddof=1)) if len(p_arr) > 1 else 0.0',
    '        s01 = float(np.var(v01, ddof=1)) if len(c_arr) > 1 else 0.0',
    '        var_v = max(0.0, s10 / len(p_arr) + s01 / len(c_arr))',
    '        return auc_v, float(np.sqrt(var_v)), var_v, v10, v01',
    '    flip = direction == "lower_is_positive"',
    '    if direction == "auto":',
    '        pre_auc, *_ = _components(neg, pos)',
    '        flip = pre_auc < 0.5',
    '    neg_s = -neg if flip else neg',
    '    pos_s = -pos if flip else pos',
    '    auc, se_dl, var_dl, v10, v01 = _components(neg_s, pos_s)',
    '    if se_method == "hanley_mcneil":',
    '        q1 = auc / (2.0 - auc)',
    '        q2 = (2.0 * auc * auc) / (1.0 + auc)',
    '        se = float(np.sqrt(max(0.0, (auc * (1.0 - auc) + (m - 1) * (q1 - auc * auc) + (n - 1) * (q2 - auc * auc)) / (m * n))))',
    '    else:',
    '        se = se_dl',
    '    z = float(stats.norm.ppf(1.0 - alpha / 2.0))',
    '    ci_lo, ci_hi = max(0.0, auc - z * se), min(1.0, auc + z * se)',
    '    uniq = np.sort(np.unique(np.concatenate([neg_s, pos_s])))',
    '    thrs = np.concatenate([[np.inf], 0.5 * (uniq[1:] + uniq[:-1])[::-1], [-np.inf]])',
    '    tpr = np.array([np.mean(pos_s >= t) for t in thrs], dtype=float)',
    '    fpr = np.array([np.mean(neg_s >= t) for t in thrs], dtype=float)',
    '    return {"auc": auc, "se": se, "variance": var_dl, "ciLower": ci_lo, "ciUpper": ci_hi, "fpr": fpr, "tpr": tpr, "v10": v10, "v01": v01}',
    '',
    'def _compare_roc_delong(dl_a, dl_b, paired=False):',
    '    """Exact 2-curve DeLong AUC comparison (unpaired or paired on shared subjects)."""',
    '    auc_diff = float(dl_a["auc"] - dl_b["auc"])',
    '    cov_ab = 0.0',
    '    if paired and len(dl_a["v10"]) == len(dl_b["v10"]) and len(dl_a["v01"]) == len(dl_b["v01"]):',
    '        m, n = len(dl_a["v10"]), len(dl_a["v01"])',
    '        c10 = float(np.sum((dl_a["v10"] - dl_a["auc"]) * (dl_b["v10"] - dl_b["auc"])) / (m - 1)) if m > 1 else 0.0',
    '        c01 = float(np.sum((dl_a["v01"] - dl_a["auc"]) * (dl_b["v01"] - dl_b["auc"])) / (n - 1)) if n > 1 else 0.0',
    '        cov_ab = (c10 / m if m > 0 else 0.0) + (c01 / n if n > 0 else 0.0)',
    '    se_diff = float(np.sqrt(max(0.0, dl_a["variance"] + dl_b["variance"] - 2.0 * cov_ab)))',
    '    z = auc_diff / se_diff if se_diff > 0 else (0.0 if auc_diff == 0 else float(np.sign(auc_diff) * np.inf))',
    '    p_val = float(min(1.0, 2.0 * stats.norm.sf(abs(z)))) if np.isfinite(z) else (1.0 if z == 0 else 0.0)',
    '    return {"aucDiff": auc_diff, "seDiff": se_diff, "z": float(z), "pValue": p_val, "paired": bool(paired)}',
  ];
}

/** Self-contained exact deterministic Dunnett multivariate-t p-value helper (zero QMC jitter). */
function emitDunnettHelperPython(): string[] {
  return [
    '',
    'def _dunnett_exact_pvalue(t_abs, lambdas, df):',
    '    """',
    '    Exact deterministic two-sided Dunnett multivariate-t p-value for arbitrary unequal group sizes.',
    '    NOTE: scipy.stats.dunnett uses randomized QMC integration (~1-5% jitter on small p-values);',
    '    this deterministic quadrature matches SigCurve & R mvtnorm to < 1e-10.',
    '    """',
    '    lam = np.asarray(lambdas, dtype=float)',
    '    rt = np.sqrt(1.0 - lam ** 2)',
    '    xh, wh = np.polynomial.hermite.hermgauss(64)',
    '    z = np.sqrt(2.0) * xh[:, None]',
    '    wz = wh / np.sqrt(np.pi)',
    '    log_c = 0.5 * df * np.log(0.5 * df) - special.gammaln(0.5 * df)',
    '    def integrand(s):',
    '        if s <= 0.0:',
    '            return 0.0',
    '        hi = (t_abs * s + lam[None, :] * z) / rt[None, :]',
    '        lo = (-t_abs * s + lam[None, :] * z) / rt[None, :]',
    '        q = np.clip(special.ndtr(-hi) + special.ndtr(lo), 0.0, 1.0 - 1e-15)',
    '        tail = -np.expm1(np.sum(np.log1p(-q), axis=1))',
    '        log_pdf = np.log(2.0) + log_c + (df - 1.0) * np.log(s) - 0.5 * df * s * s',
    '        return float(np.dot(tail, wz)) * float(np.exp(log_pdf))',
    '    p, _ = integrate.quad(integrand, 0.0, np.inf, epsabs=1e-14, epsrel=1e-10)',
    '    return float(np.clip(p, 0.0, 1.0))',
  ];
}

/** Self-contained exact Greenwood/log-log KM + midpoint median + Mantel-Haenszel & Log-rank HR helpers. */
function emitSurvivalHelpersPython(): string[] {
  return [
    '',
    'def _km_greenwood_loglog(times, status, alpha=0.05, ci_type="log_log"):',
    '    """Exact Kaplan-Meier with Greenwood SE, log-log or asymptotic CIs, and R/SigCurve midpoint median survival."""',
    '    t = np.asarray(times, dtype=float)',
    '    e = np.asarray(status, dtype=int)',
    '    order = np.argsort(t, kind="mergesort")',
    '    t, e = t[order], e[order]',
    '    z = float(stats.norm.ppf(1.0 - alpha / 2.0))',
    '    n_total = len(t)',
    '    at_risk = n_total',
    '    surv, gw_sum = 1.0, 0.0',
    '    pts = []',
    '    i = 0',
    '    while i < n_total:',
    '        cur_t = float(t[i])',
    '        d_ev, c_ev = 0, 0',
    '        while i < n_total and t[i] == cur_t:',
    '            if e[i] == 1:',
    '                d_ev += 1',
    '            else:',
    '                c_ev += 1',
    '            i += 1',
    '        if d_ev > 0:',
    '            surv *= (at_risk - d_ev) / at_risk',
    '            gw_sum = gw_sum + d_ev / (at_risk * (at_risk - d_ev)) if at_risk > d_ev else np.inf',
    '        se = surv * np.sqrt(gw_sum) if (surv > 0.0 and np.isfinite(gw_sum)) else 0.0',
    '        if surv == 1.0:',
    '            ci_lo, ci_hi = 1.0, 1.0',
    '        elif surv <= 0.0 or not np.isfinite(gw_sum):',
    '            ci_lo, ci_hi = 0.0, 0.0',
    '        elif ci_type == "asymptotic":',
    '            ci_lo = float(max(0.0, surv - z * se))',
    '            ci_hi = float(min(1.0, surv + z * se))',
    '        else:',
    '            se_ll = np.sqrt(gw_sum) / abs(np.log(surv))',
    '            ci_lo = float(surv ** np.exp(z * se_ll))',
    '            ci_hi = float(surv ** np.exp(-z * se_ll))',
    '        pts.append({"time": cur_t, "survival": float(surv), "se": float(se), "ciLower": ci_lo, "ciUpper": ci_hi})',
    '        at_risk -= (d_ev + c_ev)',
    '    # Midpoint median rule when S(t) hits 0.5 exactly (matches R survival::survfit & SigCurve; lifelines uses left endpoint)',
    '    med = None',
    '    for idx_p, pt in enumerate(pts):',
    '        if abs(pt["survival"] - 0.5) <= 1e-14:',
    '            nxt = next((pts[j]["time"] for j in range(idx_p + 1, len(pts)) if pts[j]["survival"] < 0.5 - 1e-14), None)',
    '            med = 0.5 * (pt["time"] + nxt) if nxt is not None else pt["time"]',
    '            break',
    '        if pt["survival"] < 0.5:',
    '            med = pt["time"]',
    '            break',
    '    med_lo, med_hi = None, None',
    '    for pt in pts:',
    '        if pt["survival"] <= 0.0:',
    '            continue',
    '        if med_lo is None and pt["ciLower"] <= 0.5 + 1e-14:',
    '            med_lo = pt["time"]',
    '        if med_hi is None and pt["ciUpper"] <= 0.5 + 1e-14:',
    '            med_hi = pt["time"]',
    '    return {"n": int(n_total), "events": int(np.sum(e == 1)), "medianSurvival": med, "medianCiLower": med_lo, "medianCiUpper": med_hi, "curve": pts}',
    '',
    'def _survival_hazard_ratios(t_a, e_a, t_b, e_b, alpha=0.05):',
    '    """Exact Mantel-Haenszel (Peto) and Log-rank Hazard Ratios with 95% CIs (matches SigCurve & Prism)."""',
    '    t_a, e_a = np.asarray(t_a, dtype=float), np.asarray(e_a, dtype=int)',
    '    t_b, e_b = np.asarray(t_b, dtype=float), np.asarray(e_b, dtype=int)',
    '    z = float(stats.norm.ppf(1.0 - alpha / 2.0))',
    '    ev_times = np.sort(np.unique(np.concatenate([t_a[e_a == 1], t_b[e_b == 1]])))',
    '    o_a = o_b = e_exp_a = e_exp_b = v_sum = 0.0',
    '    for et in ev_times:',
    '        na, da = int(np.sum(t_a >= et)), int(np.sum((t_a == et) & (e_a == 1)))',
    '        nb, db = int(np.sum(t_b >= et)), int(np.sum((t_b == et) & (e_b == 1)))',
    '        n_tot, d_tot = na + nb, da + db',
    '        if n_tot == 0 or d_tot == 0:',
    '            continue',
    '        o_a += da; o_b += db',
    '        e_exp_a += (na * d_tot) / n_tot',
    '        e_exp_b += (nb * d_tot) / n_tot',
    '        if n_tot > 1:',
    '            v_sum += (na * nb * d_tot * (n_tot - d_tot)) / (n_tot * n_tot * (n_tot - 1))',
    '    if v_sum > 0.0:',
    '        log_mh = (o_a - e_exp_a) / v_sum',
    '        se_mh = 1.0 / np.sqrt(v_sum)',
    '        mh = {"hr": float(np.exp(log_mh)), "ciLower": float(np.exp(log_mh - z * se_mh)), "ciUpper": float(np.exp(log_mh + z * se_mh))}',
    '    else:',
    '        mh = {"hr": None, "ciLower": None, "ciUpper": None}',
    '    if e_exp_a > 0.0 and e_exp_b > 0.0 and o_a > 0.0 and o_b > 0.0:',
    '        lr_hr = (o_a / e_exp_a) / (o_b / e_exp_b)',
    '        se_lr = np.sqrt(1.0 / e_exp_a + 1.0 / e_exp_b)',
    '        lr = {"hr": float(lr_hr), "ciLower": float(np.exp(np.log(lr_hr) - z * se_lr)), "ciUpper": float(np.exp(np.log(lr_hr) + z * se_lr))}',
    '    else:',
    '        lr = {"hr": None, "ciLower": None, "ciUpper": None}',
    '    return {"mantelHaenszel": mh, "logRank": lr}',
  ];
}

/** Self-contained exact Deming Type II regression helper with Linnet (1990) jackknife SEs. */
function emitDemingHelperPython(): string[] {
  return [
    '',
    'def _deming_core(x, y, lam):',
    '    mx, my = float(np.mean(x)), float(np.mean(y))',
    '    dx, dy = x - mx, y - my',
    '    sxx = float(np.sum(dx * dx))',
    '    syy = float(np.sum(dy * dy))',
    '    sxy = float(np.sum(dx * dy))',
    '    d = syy - lam * sxx',
    '    if abs(sxy) <= 1e-300:',
    '        slope = np.inf if d > 0.0 else 0.0',
    '    else:',
    '        disc = float(np.sqrt(d * d + 4.0 * lam * sxy * sxy))',
    '        slope = (d + disc) / (2.0 * sxy) if d >= 0.0 else (2.0 * lam * sxy) / (disc - d)',
    '    intercept = (my - slope * mx) if np.isfinite(slope) else np.nan',
    '    ss_w = max(0.0, (syy - 2.0 * slope * sxy + slope * slope * sxx) / (slope * slope + lam)) if np.isfinite(slope) else np.nan',
    '    return float(slope), float(intercept), sxx, syy, sxy, float(ss_w)',
    '',
    'def _deming_regression(x, y, lam=1.0, alpha=0.05):',
    '    """Exact Deming Type II linear regression with Linnet (1990) leave-one-out jackknife SEs (matches SigCurve & Prism)."""',
    '    x = np.asarray(x, dtype=float)',
    '    y = np.asarray(y, dtype=float)',
    '    mask = np.isfinite(x) & np.isfinite(y)',
    '    x, y = x[mask], y[mask]',
    '    n = len(x)',
    '    df_val = n - 2',
    '    slope, intercept, sxx, syy, sxy, ss_w = _deming_core(x, y, lam)',
    '    denom = slope * slope + lam',
    '    sigma_x = float(np.sqrt(max(0.0, ss_w / df_val))) if df_val > 0 else np.nan',
    '    sigma_y = float(np.sqrt(max(0.0, lam * ss_w / df_val))) if df_val > 0 else np.nan',
    '    syx = float(np.sqrt(max(0.0, (ss_w * denom) / df_val))) if df_val > 0 else np.nan',
    '    r_val = float(sxy / np.sqrt(sxx * syy)) if (sxx > 0.0 and syy > 0.0) else 0.0',
    '    j_slopes = np.empty(n, dtype=float)',
    '    j_ints = np.empty(n, dtype=float)',
    '    for leave in range(n):',
    '        js, ji, *_ = _deming_core(np.delete(x, leave), np.delete(y, leave), lam)',
    '        j_slopes[leave] = js',
    '        j_ints[leave] = ji',
    '    factor = (n - 1.0) / n',
    '    slope_se = float(np.sqrt(max(0.0, factor * float(np.sum((j_slopes - np.mean(j_slopes)) ** 2)))))',
    '    int_se = float(np.sqrt(max(0.0, factor * float(np.sum((j_ints - np.mean(j_ints)) ** 2)))))',
    '    t_crit = float(stats.t.ppf(1.0 - 0.5 * alpha, df_val)) if df_val > 0 else np.nan',
    '    slope_ci = (slope - t_crit * slope_se, slope + t_crit * slope_se)',
    '    int_ci = (intercept - t_crit * int_se, intercept + t_crit * int_se)',
    '    return {',
    '        "n": int(n), "df": int(df_val), "lambda": float(lam),',
    '        "slope": slope, "slopeSE": slope_se, "slopeCI": slope_ci,',
    '        "intercept": intercept, "interceptSE": int_se, "interceptCI": int_ci,',
    '        "xIntercept": float(-intercept / slope) if abs(slope) > 1e-15 else None,',
    '        "sigmaX": sigma_x, "sigmaY": sigma_y, "ssWeighted": ss_w, "syx": syx,',
    '        "rSquared": float(r_val * r_val),',
    '    }',
  ];
}

/** Self-contained exact Passing-Bablok (1983) nonparametric regression & CUSUM linearity test helper. */
function emitPassingBablokHelperPython(): string[] {
  return [
    '',
    'def _kolmogorov_survival(x):',
    '    if not (x > 0.0):',
    '        return 1.0',
    '    if x > 5.0:',
    '        return 0.0',
    '    s_val = 0.0',
    '    x2 = x * x',
    '    for k in range(1, 101):',
    '        term = float(np.exp(-2.0 * k * k * x2))',
    '        s_val += term if (k % 2 == 1) else -term',
    '        if term < 1e-15:',
    '            break',
    '    return float(max(0.0, min(1.0, 2.0 * s_val)))',
    '',
    'def _passing_bablok_regression(x, y, alpha=0.05):',
    '    """Exact Passing-Bablok (1983) shifted-median regression, nonparametric CI & CUSUM linearity test."""',
    '    x = np.asarray(x, dtype=float)',
    '    y = np.asarray(y, dtype=float)',
    '    mask = np.isfinite(x) & np.isfinite(y)',
    '    x, y = x[mask], y[mask]',
    '    n = len(x)',
    '    order = np.lexsort((y, x))',
    '    xs, ys = x[order], y[order]',
    '    ii, jj = np.triu_indices(n, k=1)',
    '    dx = xs[jj] - xs[ii]',
    '    dy = ys[jj] - ys[ii]',
    '    non_ident = ~((dx == 0.0) & (dy == 0.0))',
    '    dx, dy = dx[non_ident], dy[non_ident]',
    '    with np.errstate(divide="ignore", invalid="ignore"):',
    '        slopes = np.where(dx == 0.0, np.where(dy > 0.0, np.inf, -np.inf), dy / dx)',
    '    slopes = slopes[slopes != -1.0]',
    '    offset_k = int(np.sum(slopes < -1.0))',
    '    slopes = np.sort(slopes)',
    '    N = len(slopes)',
    '    if N % 2 == 1:',
    '        idx = min(N - 1, max(0, (N - 1) // 2 + offset_k))',
    '        slope = float(slopes[idx])',
    '    else:',
    '        idx1 = min(N - 1, max(0, N // 2 - 1 + offset_k))',
    '        idx2 = min(N - 1, max(0, N // 2 + offset_k))',
    '        slope = float(0.5 * (slopes[idx1] + slopes[idx2]))',
    '    z_crit = float(stats.norm.ppf(1.0 - 0.5 * alpha))',
    '    c_gamma = z_crit * float(np.sqrt((n * (n - 1) * (2 * n + 5)) / 18.0))',
    '    m1 = int(np.floor((N - c_gamma) / 2.0 + 0.5))',
    '    m2 = N - m1 + 1',
    '    idx_lo = m1 + offset_k - 1',
    '    idx_hi = m2 + offset_k - 1',
    '    slope_lo = float(slopes[idx_lo]) if (0 <= idx_lo < N and np.isfinite(slopes[idx_lo])) else None',
    '    slope_hi = float(slopes[idx_hi]) if (0 <= idx_hi < N and np.isfinite(slopes[idx_hi])) else None',
    '    intercept = float(np.median(y - slope * x))',
    '    if slope_lo is not None and slope_hi is not None:',
    '        a1 = float(np.median(y - slope_hi * x))',
    '        a2 = float(np.median(y - slope_lo * x))',
    '        int_lo, int_hi = min(a1, a2), max(a1, a2)',
    '    else:',
    '        int_lo, int_hi = None, None',
    '    fitted_y = intercept + slope * x',
    '    resids = y - fitted_y',
    '    ssr = float(np.sum(resids ** 2))',
    '    syx = float(np.sqrt(ssr / (n - 2))) if n > 2 else np.nan',
    '    eps_line = 1e-12 * max(1.0, abs(intercept))',
    '    n_above = int(np.sum(resids > eps_line))',
    '    n_below = int(np.sum(resids < -eps_line))',
    '    h_stat, cusum_p = 0.0, 1.0',
    '    if n_above > 0 and n_below > 0 and np.isfinite(slope) and abs(slope) > 1e-15:',
    '        pos_sc = float(np.sqrt(n_below / n_above))',
    '        neg_sc = -float(np.sqrt(n_above / n_below))',
    '        scores = np.where(resids > eps_line, pos_sc, np.where(resids < -eps_line, neg_sc, 0.0))',
    '        denom_d = float(np.sqrt(1.0 + 1.0 / (slope * slope)))',
    '        dist = (y + x / slope - intercept) / denom_d',
    '        ord_d = np.argsort(dist, kind="mergesort")',
    '        cum = np.cumsum(scores[ord_d])',
    '        h_stat = float(np.max(np.abs(cum)) / np.sqrt(n_above + n_below))',
    '        cusum_p = _kolmogorov_survival(h_stat)',
    '    return {',
    '        "n": int(n), "df": int(max(n - 2, 0)), "validSlopeCount": int(N), "offsetK": int(offset_k),',
    '        "slope": slope, "slopeCI": (slope_lo, slope_hi),',
    '        "intercept": intercept, "interceptCI": (int_lo, int_hi),',
    '        "ssr": ssr, "syx": syx, "cusumH": h_stat, "cusumPValue": cusum_p,',
    '    }',
  ];
}

/** Self-contained exact ROUT (Motulsky & Brown 2006) & Grubbs ESD outlier detection helpers. */
function emitOutliersHelpersPython(): string[] {
  return [
    '',
    'def _fit_lorentzian_location(x, init_mu, scale):',
    '    inv_scale = 1.0 / scale',
    '    def eval_loss(m):',
    '        r = (x - m) * inv_scale',
    '        return float(np.sum(np.log1p(r * r)))',
    '    mu = float(init_mu)',
    '    loss = eval_loss(mu)',
    '    for _ in range(60):',
    '        r = (x - mu) * inv_scale',
    '        w = 1.0 / (1.0 + r * r)',
    '        w_sum = float(np.sum(w))',
    '        if w_sum <= 0.0:',
    '            break',
    '        next_mu = float(np.sum(w * x) / w_sum)',
    '        next_loss = eval_loss(next_mu)',
    '        diff = abs(next_mu - mu)',
    '        if next_loss <= loss:',
    '            mu, loss = next_mu, next_loss',
    '        if diff <= 1e-13 * max(1.0, abs(mu)):',
    '            break',
    '    for _ in range(30):',
    '        r = (x - mu) * inv_scale',
    '        d = 1.0 + r * r',
    '        grad = float(np.sum((-2.0 * r * inv_scale) / d))',
    '        hess = float(np.sum((2.0 * (1.0 - r * r) * inv_scale * inv_scale) / (d * d)))',
    '        if abs(grad) <= 1e-14 * inv_scale * len(x) or hess <= 1e-12 * inv_scale * inv_scale:',
    '            break',
    '        step = -grad / hess',
    '        accepted = False',
    '        for _ls in range(12):',
    '            cand = mu + step',
    '            cand_loss = eval_loss(cand)',
    '            if cand_loss <= loss:',
    '                mu, loss, accepted = cand, cand_loss, True',
    '                break',
    '            step *= 0.5',
    '        if (not accepted) or abs(step) <= 1e-14 * max(1.0, abs(mu)):',
    '            break',
    '    return mu',
    '',
    'def _rout_outliers(values, q_percent=1.0):',
    '    """Exact Motulsky & Brown (2006) ROUT outlier detection (Lorentzian + RSDR + BH FDR)."""',
    '    P6827 = 0.6826894921370858',
    '    MAD_TO_SD = 0.6744897501960817',
    '    x = np.asarray(values, dtype=float)',
    '    x = x[np.isfinite(x)]',
    '    n = len(x)',
    '    df_val = n - 1',
    '    if n < 3 or df_val < 1:',
    '        loc = float(np.median(x)) if n > 0 else np.nan',
    '        pts = [{"rowIndex": i, "value": float(x[i]), "score": 0.0, "pValue": 1.0, "qValue": 1.0, "flagged": False} for i in range(n)]',
    '        return {"n": int(n), "robustMean": loc, "rsdr": 0.0, "outlierCount": 0, "outlierIndices": [], "outlierValues": [], "detected": pts}',
    '    med = float(np.median(x))',
    '    mad = float(np.median(np.abs(x - med)))',
    '    sd = float(np.std(x, ddof=1))',
    '    scale = (mad / MAD_TO_SD) if mad > 0.0 else sd',
    '    loc = _fit_lorentzian_location(x, med, scale) if scale > 0.0 else med',
    '    resids = x - loc',
    '    abs_res = np.abs(resids)',
    '    p68 = float(np.quantile(abs_res, P6827))',
    '    rsdr = p68 * (n / df_val)',
    '    max_abs_res = float(np.max(abs_res))',
    '    max_abs_data = max(max_abs_res, float(np.max(np.abs(x))))',
    '    scale_floor = max(1e-300, max_abs_data * 1e-12)',
    '    if max_abs_res <= scale_floor:',
    '        pts = [{"rowIndex": i, "value": float(x[i]), "score": 0.0, "pValue": 1.0, "qValue": 1.0, "flagged": False} for i in range(n)]',
    '        return {"n": int(n), "robustMean": loc, "rsdr": float(rsdr), "outlierCount": 0, "outlierIndices": [], "outlierValues": [], "detected": pts}',
    '    eff_rsdr = max(rsdr, scale_floor)',
    '    t_scores = abs_res / eff_rsdr',
    '    p_vals = np.minimum(1.0, 2.0 * stats.t.sf(t_scores, df_val))',
    '    order = np.argsort(abs_res, kind="mergesort")',
    '    q_vals = np.ones(n, dtype=float)',
    '    min_q = 1.0',
    '    for pos in range(n):',
    '        idx = int(order[pos])',
    '        rank_from_top = n - pos',
    '        q_raw = float(p_vals[idx]) * n / rank_from_top',
    '        if q_raw < min_q:',
    '            min_q = q_raw',
    '        q_vals[idx] = min(1.0, min_q)',
    '    q_frac = q_percent / 100.0',
    '    start_idx = max(0, int(np.floor(0.7 * n)))',
    '    first_out = -1',
    '    for pos in range(n - 1, start_idx - 1, -1):',
    '        rank_from_top = n - pos',
    '        alpha_i = (q_frac * rank_from_top) / n',
    '        if float(p_vals[int(order[pos])]) <= alpha_i:',
    '            first_out = pos',
    '    flagged = set()',
    '    if first_out != -1:',
    '        for pos in range(first_out, n):',
    '            flagged.add(int(order[pos]))',
    '    out_idx = sorted(flagged)',
    '    pts = [',
    '        {',
    '            "rowIndex": i,',
    '            "value": float(x[i]),',
    '            "score": float(t_scores[i]),',
    '            "pValue": float(p_vals[i]),',
    '            "qValue": float(q_vals[i]),',
    '            "flagged": i in flagged,',
    '        }',
    '        for i in range(n)',
    '    ]',
    '    return {',
    '        "n": int(n), "robustMean": loc, "rsdr": float(rsdr),',
    '        "outlierCount": len(out_idx), "outlierIndices": out_idx,',
    '        "outlierValues": [float(x[i]) for i in out_idx], "detected": pts,',
    '    }',
    '',
    'def _grubbs_test(values, alpha=0.05):',
    '    """Exact two-sided Grubbs ESD test for a single most-extreme outlier."""',
    '    x = np.asarray(values, dtype=float)',
    '    x = x[np.isfinite(x)]',
    '    n = len(x)',
    '    if n < 3:',
    '        return {"n": int(n), "mean": float(np.mean(x)) if n > 0 else None, "sd": None, "g": 0.0, "gCrit": None, "pValue": 1.0, "isOutlier": False, "outlierCount": 0, "outlierIndices": [], "outlierValues": [], "detected": []}',
    '    mean_x = float(np.mean(x))',
    '    sd_x = float(np.std(x, ddof=1))',
    '    if sd_x == 0.0:',
    '        return {"n": int(n), "mean": mean_x, "sd": 0.0, "g": 0.0, "gCrit": None, "pValue": 1.0, "isOutlier": False, "outlierCount": 0, "outlierIndices": [], "outlierValues": [], "detected": []}',
    '    devs = np.abs(x - mean_x)',
    '    idx = int(np.argmax(devs))',
    '    g_stat = float(devs[idx] / sd_x)',
    '    t_crit = float(stats.t.ppf(1.0 - alpha / (2.0 * n), n - 2))',
    '    g_crit = float(((n - 1) / np.sqrt(n)) * np.sqrt((t_crit * t_crit) / (n - 2 + t_crit * t_crit)))',
    '    max_g2 = ((n - 1) ** 2) / n',
    '    denom = max(1e-300, max_g2 - g_stat * g_stat)',
    '    t_obs = float(np.sqrt(max(0.0, ((n - 2) * g_stat * g_stat) / denom)))',
    '    p_val = float(min(1.0, 2.0 * n * stats.t.sf(t_obs, n - 2)))',
    '    is_out = bool(g_stat > g_crit)',
    '    det = [{"rowIndex": idx, "value": float(x[idx]), "score": g_stat, "pValue": p_val, "flagged": is_out}]',
    '    return {',
    '        "n": int(n), "mean": mean_x, "sd": sd_x,',
    '        "g": g_stat, "gCrit": g_crit, "pValue": p_val, "isOutlier": is_out,',
    '        "outlierCount": 1 if is_out else 0,',
    '        "outlierIndices": [idx] if is_out else [],',
    '        "outlierValues": [float(x[idx])] if is_out else [],',
    '        "detected": det,',
    '    }',
  ];
}

function buildNlConstraintPatchPy(
  paramNames: readonly string[],
  constraints: Record<string, { mode: string; value?: number; min?: number; max?: number; initialGuess?: number }> | undefined,
  indent = '        ',
): string[] {
  const p = paramNames.length;
  const fixedArr: string[] = Array.from({ length: p }, () => 'np.nan');
  const patchLines: string[] = [];
  if (constraints) {
    for (let i = 0; i < p; i++) {
      const c = constraints[paramNames[i]!];
      if (!c) continue;
      if (c.mode === 'fixed' && typeof c.value === 'number' && Number.isFinite(c.value)) {
        fixedArr[i] = String(c.value);
        patchLines.push(`${indent}lb_arr[${i}] = ${c.value}; ub_arr[${i}] = ${c.value}`);
      } else if (c.mode === 'bounded') {
        if (typeof c.min === 'number' && Number.isFinite(c.min)) {
          patchLines.push(`${indent}lb_arr[${i}] = max(lb_arr[${i}], ${c.min})`);
        }
        if (typeof c.max === 'number' && Number.isFinite(c.max)) {
          patchLines.push(`${indent}ub_arr[${i}] = min(ub_arr[${i}], ${c.max})`);
        }
      }
      if (typeof c.initialGuess === 'number' && Number.isFinite(c.initialGuess)) {
        patchLines.push(`${indent}p0_list = [[${c.initialGuess} if k == ${i} else v for k, v in enumerate(seed)] for seed in p0_list]`);
      }
    }
  }
  return [
    `${indent}fixed_vals = np.array([${fixedArr.join(', ')}], dtype=float)`,
    ...patchLines,
    `${indent}fit_bounds = (lb_arr, ub_arr)`,
  ];
}

function buildAnalysisAndPlotPython(
  table: DataTable,
  analysis: AnalysisNode | undefined,
  plot: PlotSpec | undefined,
  paletteHex: readonly string[],
  defaultOutFile: string,
): string[] {
  const widthMm = plot?.widthMm ?? 89;
  const heightMm = plot?.heightMm ?? 65;
  const title = plot?.title ?? table.name;
  const xLabel =
    plot?.xAxis?.title ||
    (table.kind === 'xy' ? (table.xTitle ?? 'X') : table.kind === 'survival' ? (table.timeTitle ?? 'Time') : '');
  const yLabel =
    plot?.yAxis?.title ||
    ('yTitle' in table && table.yTitle ? table.yTitle : table.kind === 'survival' ? 'Survival (%)' : 'Value');

  // Tick/legend text is converted only where it is drawn: frame values and parity keys stay raw.
  const displayLabels = uniqueStrings(scriptTickLabels(table, analysis)).filter(
    (label) => label.includes('$') || stripRichTextMarkup(label) !== label,
  );
  const disp = (expr: string): string => (displayLabels.length > 0 ? `_disp(${expr})` : expr);
  const dispList = (expr: string): string =>
    displayLabels.length > 0 ? `[_disp(v) for v in ${expr}]` : expr;

  const lines: string[] = [
    '',
    `PALETTE = [${paletteHex.map(pyStr).join(', ')}]`,
    `WIDTH_MM = ${widthMm}`,
    `HEIGHT_MM = ${heightMm}`,
    'parity_summary = {}',
    '',
    'plt.rcParams.update({',
    '    "font.family": "sans-serif",',
    '    "font.sans-serif": ["Arial", "Helvetica", "DejaVu Sans"],',
    '    "font.size": 7,',
    '    "axes.titlesize": 9,',
    '    "axes.labelsize": 8,',
    '    "xtick.labelsize": 7,',
    '    "ytick.labelsize": 7,',
    '    "legend.fontsize": 7,',
    '    "axes.linewidth": 0.625,',
    '    "axes.spines.top": False,',
    '    "axes.spines.right": False,',
    '    "mathtext.default": "regular",',
    '})',
    ...(displayLabels.length > 0
      ? [
          '',
          '# Display text for labels with sub/superscript markup (data frame values stay raw)',
          'DISPLAY_LABELS = {',
          ...displayLabels.map((label) => `    ${pyStr(label)}: ${pyStr(toMathtext(label))},`),
          '}',
          '',
          'def _disp(label):',
          '    return DISPLAY_LABELS.get(str(label), str(label))',
        ]
      : []),
    '',
    'fig, ax = plt.subplots(figsize=(WIDTH_MM / 25.4, HEIGHT_MM / 25.4), dpi=300)',
  ];

  const spec = analysis?.spec;

  if (table.kind === 'xy') {
    const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
    const isAsymCi =
      table.subcolumnFormat === 'mean_ci_n' &&
      table.series.some((s) => s.subcolumns.length >= 4);
    const subcolFmt = table.subcolumnFormat ?? 'replicates';
    const plotPointLines = isSummary
      ? isAsymCi
        ? [
            '    yerr_low = np.clip(sub["y"] - sub["ci_lower"].fillna(sub["y"]), 0, None)',
            '    yerr_high = np.clip(sub["ci_upper"].fillna(sub["y"]) - sub["y"], 0, None)',
            '    ax.errorbar(sub["x"], sub["y"], yerr=[yerr_low, yerr_high],',
            `                fmt="o", color=color, markersize=3.5, elinewidth=0.75, capsize=2.5, label=${disp('name')})`,
          ]
        : [
            '    ax.errorbar(sub["x"], sub["y"], yerr=sub["err"].fillna(0),',
            `                fmt="o", color=color, markersize=3.5, elinewidth=0.75, capsize=2.5, label=${disp('name')})`,
          ]
      : [
          '    summary = sub.groupby("x")["y"].agg(["mean", "std"]).reset_index()',
          '    ax.errorbar(summary["x"], summary["mean"], yerr=summary["std"].fillna(0),',
          `                fmt="o", color=color, markersize=3.5, elinewidth=0.75, capsize=2.5, label=${disp('name')})`,
        ];

    if (!spec || spec.kind !== 'nonlinear_regression') {
      lines.push(
        '',
        !spec
          ? 'print("No analysis exported for this XY table. Plot only.", file=sys.stderr)'
          : `print(${pyStr(`XY analysis (${spec.kind}) is not fitted as a curve by the Python exporter. Plot only.`)}, file=sys.stderr)`,
        'for idx, name in enumerate(series_order):',
        '    sub = df[df["series"] == name]',
        '    if len(sub) == 0:',
        '        continue',
        '    color = PALETTE[idx % len(PALETTE)]',
        ...plotPointLines,
        '',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if len(df) > 0:',
        '    ax.legend(frameon=False)',
      );
    } else {
    const eqId = toSchemaEquationId(spec.equationId);
    const alpha = spec.alpha ?? 0.05;
    const ciPct = formatCiPctPy(alpha);
    const weighting = spec.weighting ?? 'none';
    const robustLoss = spec.robustLoss ?? (spec.routQPercent !== undefined ? 'lorentzian' : 'none');
    const constraints = spec.constraints;
    const hasFixedOrBounded = Boolean(
      constraints &&
        Object.values(constraints).some((c) => c && (c.mode === 'fixed' || c.mode === 'bounded')),
    );

    const isLinearFamily = eqId === 'deming' || eqId === 'passing_bablok';
    const demingLambda = spec.demingVarianceRatio ?? 1.0;

    if (!isLinearFamily) {
      lines.push(...emitProfileLikelihoodHelperPython());
    }

    if (eqId === 'linear') {
      lines.push(
        '',
        'fit_records = []',
        'for idx, name in enumerate(series_order):',
        '    sub = df[df["series"] == name]',
        '    if len(sub) == 0:',
        '        continue',
        '    color = PALETTE[idx % len(PALETTE)]',
        ...(isSummary
          ? plotPointLines
          : [
              `    ax.scatter(sub["x"], sub["y"], color=color, s=16, alpha=0.85, edgecolors="white", linewidths=0.3, label=${disp('name')})`,
            ]),
        '    if len(sub) >= 2:',
        '        sub_f = sub[np.isfinite(sub["x"]) & np.isfinite(sub["y"])].copy()',
        '        xv = sub_f["x"].to_numpy(dtype=float)',
        '        yv = sub_f["y"].to_numpy(dtype=float)',
        '        n_pts = len(xv)',
        '        df_fit = n_pts - 2',
        ...(hasFixedOrBounded || robustLoss !== 'none'
          ? [
              '        def model_linear(x, slope_p, int_p):',
              '            return slope_p * x + int_p',
              `        w = _compute_weights(xv, yv, ${pyStr(weighting)}, sub_df=sub_f, subcol_fmt=${pyStr(subcolFmt)})`,
              '        lr0 = stats.linregress(xv, yv)',
              '        p0_list = [[float(lr0.slope) if np.isfinite(lr0.slope) else 0.0, float(lr0.intercept) if np.isfinite(lr0.intercept) else float(np.mean(yv))]]',
              '        lb_arr = np.array([-np.inf, -np.inf], dtype=float); ub_arr = np.array([np.inf, np.inf], dtype=float)',
              ...buildNlConstraintPatchPy(['Slope', 'YIntercept'], constraints),
              `        popt, pcov, w_eff = _fit_curve_multistart(model_linear, xv, yv, p0_list, bounds=fit_bounds, weights=w, fixed_vals=fixed_vals, robust_loss=${pyStr(robustLoss)})`,
              '        slope, intercept = float(popt[0]), float(popt[1])',
              '        se_slope = float(np.sqrt(pcov[0, 0])) if np.isfinite(pcov[0, 0]) else np.nan',
              '        se_int = float(np.sqrt(pcov[1, 1])) if np.isfinite(pcov[1, 1]) else np.nan',
              '        ssr = float(np.sum(w_eff * (yv - model_linear(xv, *popt)) ** 2))',
              '        y_bar_w = float(np.sum(w_eff * yv) / np.sum(w_eff))',
              '        sst = float(np.sum(w_eff * (yv - y_bar_w) ** 2))',
              '        r2 = 1.0 - ssr / sst if sst > 0.0 else (1.0 if ssr == 0.0 else 0.0)',
              '        df_eff = max(0, n_pts - int(np.sum(~np.isfinite(fixed_vals))))',
              '        syx = float(np.sqrt(ssr / df_eff)) if df_eff > 0 else np.nan',
              `        sl_lo, sl_hi, _ = _profile_likelihood_ci(model_linear, xv, yv, popt, pcov, 0, alpha=${alpha}, bounds=fit_bounds, weights=w_eff, fixed_vals=fixed_vals)`,
              `        in_lo, in_hi, _ = _profile_likelihood_ci(model_linear, xv, yv, popt, pcov, 1, alpha=${alpha}, bounds=fit_bounds, weights=w_eff, fixed_vals=fixed_vals)`,
              '        x_int = float(-intercept / slope) if abs(slope) > 1e-15 else None',
              '        params_out = {',
              '            "Slope": {"value": slope, "se": se_slope, "ciLower": sl_lo, "ciUpper": sl_hi, "profileCiLower": sl_lo, "profileCiUpper": sl_hi},',
              '            "YIntercept": {"value": intercept, "se": se_int, "ciLower": in_lo, "ciUpper": in_hi, "profileCiLower": in_lo, "profileCiUpper": in_hi},',
              '        }',
              '        fit_records.append({"series": name, "n": int(n_pts), "df": int(df_eff), "rSquared": r2, "ssr": ssr, "syx": syx, "xIntercept": x_int, "parameters": params_out})',
              '        print(f"{name} (Linear): Slope={slope:.4f}, YIntercept={intercept:.4f}, R2={r2:.5f}")',
              '        x_fit = np.linspace(xv.min(), xv.max(), 200)',
              '        ax.plot(x_fit, slope * x_fit + intercept, color=color, linewidth=1.5)',
            ]
          : [
              ...(weighting === 'none'
                ? [
                    '        lr = stats.linregress(xv, yv)',
                    '        slope, intercept = float(lr.slope), float(lr.intercept)',
                    '        se_slope = float(lr.stderr) if np.isfinite(lr.stderr) else np.nan',
                    '        se_int = float(lr.intercept_stderr) if np.isfinite(lr.intercept_stderr) else np.nan',
                    '        y_hat = slope * xv + intercept',
                    '        ssr = float(np.sum((yv - y_hat) ** 2))',
                    '        r2 = float(lr.rvalue ** 2) if np.isfinite(lr.rvalue) else (1.0 if ssr == 0.0 else 0.0)',
                    '        p_slope = float(lr.pvalue) if np.isfinite(lr.pvalue) else np.nan',
                  ]
                : [
                    `        w = _compute_weights(xv, yv, ${pyStr(weighting)}, sub_df=sub_f, subcol_fmt=${pyStr(subcolFmt)})`,
                    '        sw = np.sqrt(w)',
                    '        X_mat = np.column_stack([xv, np.ones_like(xv)])',
                    '        beta, *_ = np.linalg.lstsq(X_mat * sw[:, None], yv * sw, rcond=None)',
                    '        slope, intercept = float(beta[0]), float(beta[1])',
                    '        y_hat = slope * xv + intercept',
                    '        ssr = float(np.sum(w * (yv - y_hat) ** 2))',
                    '        y_bar_w = float(np.sum(w * yv) / np.sum(w))',
                    '        sst = float(np.sum(w * (yv - y_bar_w) ** 2))',
                    '        r2 = 1.0 - ssr / sst if sst > 0.0 else (1.0 if ssr == 0.0 else 0.0)',
                    '        cov_b = (ssr / df_fit) * np.linalg.pinv(X_mat.T @ (w[:, None] * X_mat)) if df_fit > 0 else np.full((2, 2), np.nan)',
                    '        se_slope = float(np.sqrt(max(0.0, cov_b[0, 0]))) if np.isfinite(cov_b[0, 0]) else np.nan',
                    '        se_int = float(np.sqrt(max(0.0, cov_b[1, 1]))) if np.isfinite(cov_b[1, 1]) else np.nan',
                    '        p_slope = float(2.0 * stats.t.sf(abs(slope / se_slope), df_fit)) if (df_fit > 0 and np.isfinite(se_slope) and se_slope > 0.0) else np.nan',
                  ]),
              '        syx = float(np.sqrt(ssr / df_fit)) if df_fit > 0 else np.nan',
              `        t_crit = float(stats.t.ppf(1.0 - ${alpha} / 2.0, df_fit)) if df_fit > 0 else np.nan`,
              '        slope_lo = (slope - t_crit * se_slope) if (np.isfinite(t_crit) and np.isfinite(se_slope)) else None',
              '        slope_hi = (slope + t_crit * se_slope) if (np.isfinite(t_crit) and np.isfinite(se_slope)) else None',
              '        int_lo = (intercept - t_crit * se_int) if (np.isfinite(t_crit) and np.isfinite(se_int)) else None',
              '        int_hi = (intercept + t_crit * se_int) if (np.isfinite(t_crit) and np.isfinite(se_int)) else None',
              '        x_int = float(-intercept / slope) if abs(slope) > 1e-15 else None',
              '        params_out = {',
              '            "Slope": {"value": slope, "se": se_slope, "ciLower": slope_lo, "ciUpper": slope_hi, "profileCiLower": slope_lo, "profileCiUpper": slope_hi, "waldCiLower": slope_lo, "waldCiUpper": slope_hi},',
              '            "YIntercept": {"value": intercept, "se": se_int, "ciLower": int_lo, "ciUpper": int_hi, "profileCiLower": int_lo, "profileCiUpper": int_hi, "waldCiLower": int_lo, "waldCiUpper": int_hi},',
              '        }',
              '        fit_records.append({"series": name, "n": int(n_pts), "df": int(df_fit), "rSquared": r2, "ssr": ssr, "syx": syx, "pValue": p_slope, "xIntercept": x_int, "parameters": params_out})',
              '        print(f"{name} (Linear): Slope={slope:.4f} (SE={se_slope:.4f}), YIntercept={intercept:.4f} (SE={se_int:.4f}), R2={r2:.5f}, p={p_slope:.6g}")',
              '        x_fit = np.linspace(xv.min(), xv.max(), 200)',
              '        y_fit = slope * x_fit + intercept',
              '        ax.plot(x_fit, y_fit, color=color, linewidth=1.5)',
              ...(weighting === 'none'
                ? [
                    '        sxx_lin = float(np.sum((xv - np.mean(xv)) ** 2))',
                    '        if df_fit > 0 and sxx_lin > 0.0 and np.isfinite(syx) and np.isfinite(t_crit):',
                    '            se_band = syx * np.sqrt(1.0 / n_pts + ((x_fit - float(np.mean(xv))) ** 2) / sxx_lin)',
                    '            ax.fill_between(x_fit, y_fit - t_crit * se_band, y_fit + t_crit * se_band, color=color, alpha=0.14, linewidth=0)',
                  ]
                : []),
            ]),
        'parity_summary = {"analysisKind": "nonlinear_regression", "equationId": "linear", "fits": fit_records}',
        '',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if len(df) > 0:',
        '    ax.legend(frameon=False)',
      );
    } else if (eqId === 'deming') {
      lines.push(
        ...emitDemingHelperPython(),
        '',
        'fit_records = []',
        'for idx, name in enumerate(series_order):',
        '    sub = df[df["series"] == name]',
        '    if len(sub) == 0:',
        '        continue',
        '    color = PALETTE[idx % len(PALETTE)]',
        ...(isSummary
          ? plotPointLines
          : [
              `    ax.scatter(sub["x"], sub["y"], color=color, s=16, alpha=0.85, edgecolors="white", linewidths=0.3, label=${disp('name')})`,
            ]),
        '    if len(sub) >= 3:',
        '        xv = sub["x"].to_numpy(dtype=float)',
        '        yv = sub["y"].to_numpy(dtype=float)',
        `        dm = _deming_regression(xv, yv, lam=${demingLambda}, alpha=${alpha})`,
        '        params_out = {',
        '            "Slope": {"value": dm["slope"], "se": dm["slopeSE"], "ciLower": dm["slopeCI"][0], "ciUpper": dm["slopeCI"][1]},',
        '            "YIntercept": {"value": dm["intercept"], "se": dm["interceptSE"], "ciLower": dm["interceptCI"][0], "ciUpper": dm["interceptCI"][1]},',
        '        }',
        '        fit_records.append({"series": name, "n": dm["n"], "df": dm["df"], "lambda": dm["lambda"], "rSquared": dm["rSquared"], "ssr": dm["ssWeighted"], "syx": dm["syx"], "sigmaX": dm["sigmaX"], "sigmaY": dm["sigmaY"], "xIntercept": dm["xIntercept"], "parameters": params_out})',
        `        print(f"{name} (Deming, lambda={dm['lambda']}): Slope={dm['slope']:.4f} (jackknife SE={dm['slopeSE']:.4f}, ${ciPct}% CI: [{dm['slopeCI'][0]:.4g}, {dm['slopeCI'][1]:.4g}]), YIntercept={dm['intercept']:.4f} (SE={dm['interceptSE']:.4f})")`,
        '        x_fit = np.linspace(xv.min(), xv.max(), 200)',
        '        ax.plot(x_fit, dm["intercept"] + dm["slope"] * x_fit, color=color, linewidth=1.5)',
        'parity_summary = {"analysisKind": "nonlinear_regression", "equationId": "deming", "fits": fit_records}',
        '',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if len(df) > 0:',
        '    ax.legend(frameon=False)',
      );
    } else if (eqId === 'passing_bablok') {
      lines.push(
        ...emitPassingBablokHelperPython(),
        '',
        'fit_records = []',
        'for idx, name in enumerate(series_order):',
        '    sub = df[df["series"] == name]',
        '    if len(sub) == 0:',
        '        continue',
        '    color = PALETTE[idx % len(PALETTE)]',
        ...(isSummary
          ? plotPointLines
          : [
              `    ax.scatter(sub["x"], sub["y"], color=color, s=16, alpha=0.85, edgecolors="white", linewidths=0.3, label=${disp('name')})`,
            ]),
        '    if len(sub) >= 3:',
        '        xv = sub["x"].to_numpy(dtype=float)',
        '        yv = sub["y"].to_numpy(dtype=float)',
        `        pb = _passing_bablok_regression(xv, yv, alpha=${alpha})`,
        '        params_out = {',
        '            "Slope": {"value": pb["slope"], "ciLower": pb["slopeCI"][0], "ciUpper": pb["slopeCI"][1]},',
        '            "YIntercept": {"value": pb["intercept"], "ciLower": pb["interceptCI"][0], "ciUpper": pb["interceptCI"][1]},',
        '        }',
        '        fit_records.append({"series": name, "n": pb["n"], "df": pb["df"], "validSlopeCount": pb["validSlopeCount"], "offsetK": pb["offsetK"], "ssr": pb["ssr"], "syx": pb["syx"], "cusumH": pb["cusumH"], "cusumPValue": pb["cusumPValue"], "parameters": params_out})',
        `        print(f"{name} (Passing-Bablok): Slope={pb['slope']:.4f} (${ciPct}% CI: [{pb['slopeCI'][0]}, {pb['slopeCI'][1]}]), YIntercept={pb['intercept']:.4f}, CUSUM H={pb['cusumH']:.4f} (p={pb['cusumPValue']:.6g})")`,
        '        x_fit = np.linspace(xv.min(), xv.max(), 200)',
        '        ax.plot(x_fit, pb["intercept"] + pb["slope"] * x_fit, color=color, linewidth=1.5)',
        'parity_summary = {"analysisKind": "nonlinear_regression", "equationId": "passing_bablok", "fits": fit_records}',
        '',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if len(df) > 0:',
        '    ax.legend(frameon=False)',
      );
    } else if (eqId === 'quadratic' || eqId === 'cubic') {
      const isCubic = eqId === 'cubic';
      const pNames = isCubic ? ['B0', 'B1', 'B2', 'B3'] : ['B0', 'B1', 'B2'];
      const minPts = isCubic ? 4 : 3;
      lines.push(
        '',
        isCubic
          ? 'def model_poly(x, b0, b1, b2, b3): return b0 + b1 * x + b2 * (x ** 2) + b3 * (x ** 3)'
          : 'def model_poly(x, b0, b1, b2): return b0 + b1 * x + b2 * (x ** 2)',
        '',
        'fit_records = []',
        'for idx, name in enumerate(series_order):',
        '    sub = df[df["series"] == name]',
        '    if len(sub) == 0:',
        '        continue',
        '    color = PALETTE[idx % len(PALETTE)]',
        ...plotPointLines,
        `    if len(sub) >= ${minPts}:`,
        '        xv = sub["x"].to_numpy(dtype=float)',
        '        yv = sub["y"].to_numpy(dtype=float)',
        `        w = _compute_weights(xv, yv, ${pyStr(weighting)}, sub_df=sub, subcol_fmt=${pyStr(subcolFmt)})`,
        `        deg = ${isCubic ? 3 : 2}`,
        '        c_init = np.polyfit(xv, yv, deg)[::-1].tolist()',
        '        p0_list = [c_init]',
        `        lb_arr = np.full(${pNames.length}, -np.inf, dtype=float); ub_arr = np.full(${pNames.length}, np.inf, dtype=float)`,
        ...buildNlConstraintPatchPy(pNames, constraints),
        `        popt, pcov, w_eff = _fit_curve_multistart(model_poly, xv, yv, p0_list, bounds=fit_bounds, weights=w, fixed_vals=fixed_vals, robust_loss=${pyStr(robustLoss)})`,
        '        y_bar_w = float(np.sum(w_eff * yv) / np.sum(w_eff))',
        '        ssr = float(np.sum(w_eff * (yv - model_poly(xv, *popt)) ** 2))',
        '        sst = float(np.sum(w_eff * (yv - y_bar_w) ** 2))',
        '        r2 = 1.0 - ssr / sst if sst > 0 else (1.0 if ssr == 0 else 0.0)',
        `        param_names = [${pNames.map(pyStr).join(', ')}]`,
        '        params_out = {}',
        '        for pidx, pname in enumerate(param_names):',
        `            plo, phi, wald = _profile_likelihood_ci(model_poly, xv, yv, popt, pcov, pidx, alpha=${alpha}, bounds=fit_bounds, weights=w_eff, fixed_vals=fixed_vals)`,
        '            params_out[pname] = {"value": float(popt[pidx]), "profileCiLower": plo, "profileCiUpper": phi, "waldCiLower": wald[0], "waldCiUpper": wald[1]}',
        '        fit_records.append({"series": name, "rSquared": r2, "ssr": ssr, "df": int(max(0, len(xv) - int(np.sum(~np.isfinite(fixed_vals))))), "parameters": params_out})',
        `        print(f"{name} (${eqId}): R2={r2:.5f}")`,
        '        x_fit = np.linspace(xv.min(), xv.max(), 200)',
        '        ax.plot(x_fit, model_poly(x_fit, *popt), color=color, linewidth=1.5)',
        `parity_summary = {"analysisKind": "nonlinear_regression", "equationId": ${pyStr(eqId)}, "fits": fit_records}`,
        '',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if len(df) > 0:',
        '    ax.legend(frameon=False)',
      );
    } else if (eqId === 'michaelis_menten' || eqId === 'one_site_specific') {
      const p1 = eqId === 'michaelis_menten' ? 'Vmax' : 'Bmax';
      const p2 = eqId === 'michaelis_menten' ? 'Km' : 'Kd';
      lines.push(
        '',
        `def model_hyperbola(x, ${p1.toLowerCase()}, ${p2.toLowerCase()}):`,
        `    return (${p1.toLowerCase()} * x) / (${p2.toLowerCase()} + x)`,
        '',
        'fit_records = []',
        'for idx, name in enumerate(series_order):',
        '    sub = df[df["series"] == name]',
        '    if len(sub) == 0:',
        '        continue',
        '    color = PALETTE[idx % len(PALETTE)]',
        ...plotPointLines,
        '    if len(sub) >= 2:',
        '        xv = sub["x"].to_numpy(dtype=float)',
        '        yv = sub["y"].to_numpy(dtype=float)',
        `        w = _compute_weights(xv, yv, ${pyStr(weighting)}, sub_df=sub, subcol_fmt=${pyStr(subcolFmt)})`,
        '        pos_x = xv[xv > 0]',
        '        km0 = float(np.median(pos_x)) if len(pos_x) > 0 else 1.0',
        '        vmax0 = max(float(np.max(yv)) * 1.1, 1e-6)',
        '        p0_list = [[vmax0, km0], [vmax0, max(km0 * 0.25, 1e-6)], [vmax0, km0 * 3.0]]',
        '        lb_arr = np.array([0.0, 0.0], dtype=float); ub_arr = np.array([np.inf, np.inf], dtype=float)',
        ...buildNlConstraintPatchPy([p1, p2], constraints),
        `        popt, pcov, w_eff = _fit_curve_multistart(model_hyperbola, xv, yv, p0_list, bounds=fit_bounds, weights=w, fixed_vals=fixed_vals, robust_loss=${pyStr(robustLoss)})`,
        '        y_bar_w = float(np.sum(w_eff * yv) / np.sum(w_eff))',
        '        ssr = float(np.sum(w_eff * (yv - model_hyperbola(xv, *popt)) ** 2))',
        '        sst = float(np.sum(w_eff * (yv - y_bar_w) ** 2))',
        '        r2 = 1.0 - ssr / sst if sst > 0 else (1.0 if ssr == 0 else 0.0)',
        `        param_names = [${pyStr(p1)}, ${pyStr(p2)}]`,
        '        params_out = {}',
        '        for pidx, pname in enumerate(param_names):',
        `            plo, phi, wald = _profile_likelihood_ci(model_hyperbola, xv, yv, popt, pcov, pidx, alpha=${alpha}, bounds=fit_bounds, weights=w_eff, fixed_vals=fixed_vals)`,
        '            params_out[pname] = {"value": float(popt[pidx]), "profileCiLower": plo, "profileCiUpper": phi, "waldCiLower": wald[0], "waldCiUpper": wald[1]}',
        '        fit_records.append({"series": name, "rSquared": r2, "ssr": ssr, "df": int(max(0, len(xv) - int(np.sum(~np.isfinite(fixed_vals))))), "parameters": params_out})',
        `        print(f"{name}: ${p1}={popt[0]:.3f}, ${p2}={popt[1]:.4f}, R2={r2:.5f}")`,
        '        x_fit = np.linspace(xv.min(), xv.max(), 200)',
        '        ax.plot(x_fit, model_hyperbola(x_fit, *popt), color=color, linewidth=1.5)',
        `parity_summary = {"analysisKind": "nonlinear_regression", "equationId": ${pyStr(eqId)}, "fits": fit_records}`,
        '',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if len(df) > 0:',
        '    ax.legend(frameon=False)',
      );
    } else if (eqId === 'one_phase_decay' || eqId === 'one_phase_association') {
      const isAssoc = eqId === 'one_phase_association';
      lines.push(
        '',
        'def model_exp(x, y0, plateau, k):',
        isAssoc
          ? '    return y0 + (plateau - y0) * (1.0 - np.exp(-k * x))'
          : '    return (y0 - plateau) * np.exp(-k * x) + plateau',
        '',
        'fit_records = []',
        'for idx, name in enumerate(series_order):',
        '    sub = df[df["series"] == name]',
        '    if len(sub) == 0:',
        '        continue',
        '    color = PALETTE[idx % len(PALETTE)]',
        ...plotPointLines,
        '    if len(sub) >= 3:',
        '        xv = sub["x"].to_numpy(dtype=float)',
        '        yv = sub["y"].to_numpy(dtype=float)',
        `        w = _compute_weights(xv, yv, ${pyStr(weighting)}, sub_df=sub, subcol_fmt=${pyStr(subcolFmt)})`,
        '        k0 = np.log(2.0) / max(1e-6, float(np.median(np.abs(xv))))',
        isAssoc
          ? '        p0_list = [[float(np.min(yv)), float(np.max(yv)), k0], [float(np.min(yv)), float(np.max(yv)), k0 * 0.3], [float(np.min(yv)), float(np.max(yv)), k0 * 3.0]]'
          : '        p0_list = [[float(np.max(yv)), float(np.min(yv)), k0], [float(np.max(yv)), float(np.min(yv)), k0 * 0.3], [float(np.max(yv)), float(np.min(yv)), k0 * 3.0]]',
        '        lb_arr = np.array([-np.inf, -np.inf, 0.0], dtype=float); ub_arr = np.array([np.inf, np.inf, np.inf], dtype=float)',
        ...buildNlConstraintPatchPy(['Y0', 'Plateau', 'K'], constraints),
        `        popt, pcov, w_eff = _fit_curve_multistart(model_exp, xv, yv, p0_list, bounds=fit_bounds, weights=w, fixed_vals=fixed_vals, robust_loss=${pyStr(robustLoss)})`,
        '        y_bar_w = float(np.sum(w_eff * yv) / np.sum(w_eff))',
        '        ssr = float(np.sum(w_eff * (yv - model_exp(xv, *popt)) ** 2))',
        '        sst = float(np.sum(w_eff * (yv - y_bar_w) ** 2))',
        '        r2 = 1.0 - ssr / sst if sst > 0 else (1.0 if ssr == 0 else 0.0)',
        '        params_out = {}',
        '        for pidx, pname in enumerate(["Y0", "Plateau", "K"]):',
        `            plo, phi, wald = _profile_likelihood_ci(model_exp, xv, yv, popt, pcov, pidx, alpha=${alpha}, bounds=fit_bounds, weights=w_eff, fixed_vals=fixed_vals)`,
        '            params_out[pname] = {"value": float(popt[pidx]), "profileCiLower": plo, "profileCiUpper": phi, "waldCiLower": wald[0], "waldCiUpper": wald[1]}',
        '        fit_records.append({"series": name, "rSquared": r2, "ssr": ssr, "df": int(max(0, len(xv) - int(np.sum(~np.isfinite(fixed_vals))))), "parameters": params_out})',
        '        print(f"{name}: Y0={popt[0]:.2f}, Plateau={popt[1]:.2f}, K={popt[2]:.4f}, HalfLife={np.log(2) / popt[2]:.3f}, R2={r2:.5f}")',
        '        x_fit = np.linspace(xv.min(), xv.max(), 200)',
        '        ax.plot(x_fit, model_exp(x_fit, *popt), color=color, linewidth=1.5)',
        `parity_summary = {"analysisKind": "nonlinear_regression", "equationId": ${pyStr(eqId)}, "fits": fit_records}`,
        '',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if len(df) > 0:',
        '    ax.legend(frameon=False)',
      );
    } else if (eqId === 'exponential_growth' || eqId === 'gaussian_peak') {
      const isGauss = eqId === 'gaussian_peak';
      const pNames = isGauss ? ['Amplitude', 'Mean', 'SD'] : ['Y0', 'k'];
      const minPts = isGauss ? 3 : 2;
      lines.push(
        '',
        isGauss
          ? 'def model_aux(x, amp, mean_p, sd_p): return amp * np.exp(-0.5 * ((x - mean_p) / sd_p) ** 2)'
          : 'def model_aux(x, y0, k): return y0 * np.exp(np.clip(k * x, -700.0, 700.0))',
        '',
        'fit_records = []',
        'for idx, name in enumerate(series_order):',
        '    sub = df[df["series"] == name]',
        '    if len(sub) == 0:',
        '        continue',
        '    color = PALETTE[idx % len(PALETTE)]',
        ...plotPointLines,
        `    if len(sub) >= ${minPts}:`,
        '        xv = sub["x"].to_numpy(dtype=float)',
        '        yv = sub["y"].to_numpy(dtype=float)',
        `        w = _compute_weights(xv, yv, ${pyStr(weighting)}, sub_df=sub, subcol_fmt=${pyStr(subcolFmt)})`,
        ...(isGauss
          ? [
              '        pk_i = int(np.argmax(yv))',
              '        amp0, mu0, sd0 = float(yv[pk_i]), float(xv[pk_i]), max(1e-6, float(np.std(xv, ddof=1)) * 0.5)',
              '        p0_list = [[amp0, mu0, sd0], [amp0, mu0, sd0 * 0.4], [amp0, mu0, sd0 * 2.0]]',
              '        lb_arr = np.array([-np.inf, -np.inf, 1e-9], dtype=float); ub_arr = np.array([np.inf, np.inf, np.inf], dtype=float)',
            ]
          : [
              '        pos_y = yv > 0',
              '        if np.sum(pos_y) >= 2:',
              '            sl0, in0 = np.polyfit(xv[pos_y], np.log(yv[pos_y]), 1)',
              '            y0_est, k0 = float(np.exp(in0)), float(sl0)',
              '        else:',
              '            y0_est, k0 = max(float(np.min(yv)), 1e-6), 0.1',
              '        p0_list = [[y0_est, k0], [max(abs(y0_est), 1e-6), 0.1]]',
              '        lb_arr = np.array([-np.inf, -np.inf], dtype=float); ub_arr = np.array([np.inf, np.inf], dtype=float)',
            ]),
        ...buildNlConstraintPatchPy(pNames, constraints),
        `        popt, pcov, w_eff = _fit_curve_multistart(model_aux, xv, yv, p0_list, bounds=fit_bounds, weights=w, fixed_vals=fixed_vals, robust_loss=${pyStr(robustLoss)})`,
        '        y_bar_w = float(np.sum(w_eff * yv) / np.sum(w_eff))',
        '        ssr = float(np.sum(w_eff * (yv - model_aux(xv, *popt)) ** 2))',
        '        sst = float(np.sum(w_eff * (yv - y_bar_w) ** 2))',
        '        r2 = 1.0 - ssr / sst if sst > 0 else (1.0 if ssr == 0 else 0.0)',
        `        param_names = [${pNames.map(pyStr).join(', ')}]`,
        '        params_out = {}',
        '        for pidx, pname in enumerate(param_names):',
        `            plo, phi, wald = _profile_likelihood_ci(model_aux, xv, yv, popt, pcov, pidx, alpha=${alpha}, bounds=fit_bounds, weights=w_eff, fixed_vals=fixed_vals)`,
        '            params_out[pname] = {"value": float(popt[pidx]), "profileCiLower": plo, "profileCiUpper": phi, "waldCiLower": wald[0], "waldCiUpper": wald[1]}',
        '        fit_records.append({"series": name, "rSquared": r2, "ssr": ssr, "df": int(max(0, len(xv) - int(np.sum(~np.isfinite(fixed_vals))))), "parameters": params_out})',
        `        print(f"{name} (${eqId}): R2={r2:.5f}")`,
        '        x_fit = np.linspace(xv.min(), xv.max(), 200)',
        '        ax.plot(x_fit, model_aux(x_fit, *popt), color=color, linewidth=1.5)',
        `parity_summary = {"analysisKind": "nonlinear_regression", "equationId": ${pyStr(eqId)}, "fits": fit_records}`,
        '',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if len(df) > 0:',
        '    ax.legend(frameon=False)',
      );
    } else {
      const SUPPORTED_DR_EQS = new Set([
        'log_inhibitor_4pl',
        'log_agonist_4pl',
        'log_inhibitor_3pl',
        'log_agonist_3pl',
        'log_inhibitor_4pl_norm',
        'log_agonist_4pl_norm',
        'log_inhibitor_3pl_norm',
        'log_agonist_3pl_norm',
        'agonist_4pl',
        'inhibitor_4pl',
        'asymmetric_5pl',
      ]);

      if (!SUPPORTED_DR_EQS.has(eqId)) {
        lines.push(
          '',
          `# Equation "${pyComment(eqId)}" is not supported by the standalone Python exporter.`,
          '# Observed data are plotted without fabricating a 4PL curve fit.',
          `print(${pyStr(`Equation "${eqId}" is not supported by the Python exporter; plotting observed data without fabricating a 4PL fit.`)}, file=sys.stderr)`,
          'for idx, name in enumerate(series_order):',
          '    sub = df[df["series"] == name]',
          '    if len(sub) == 0:',
          '        continue',
          '    color = PALETTE[idx % len(PALETTE)]',
          ...plotPointLines,
          '',
          `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
          `ax.set_xlabel(${pyLabelStr(xLabel)})`,
          `ax.set_ylabel(${pyLabelStr(yLabel)})`,
          'if len(df) > 0:',
          '    ax.legend(frameon=False)',
        );
      } else {
      const isLinearConc4pl = eqId === 'agonist_4pl' || eqId === 'inhibitor_4pl';
      const is5pl = eqId === 'asymmetric_5pl';
      const isAgonist =
        eqId === 'log_agonist_4pl' ||
        eqId === 'log_agonist_3pl' ||
        eqId === 'log_agonist_4pl_norm' ||
        eqId === 'log_agonist_3pl_norm' ||
        eqId === 'agonist_4pl' ||
        is5pl;
      const midpointName = isLinearConc4pl ? (isAgonist ? 'EC50' : 'IC50') : (isAgonist ? 'LogEC50' : 'LogIC50');
      const derivedMidName = isAgonist ? 'EC50' : 'IC50';
      const is3pl = eqId === 'log_inhibitor_3pl' || eqId === 'log_agonist_3pl';
      const isNorm4pl = eqId === 'log_inhibitor_4pl_norm' || eqId === 'log_agonist_4pl_norm';
      const isNorm3pl = eqId === 'log_inhibitor_3pl_norm' || eqId === 'log_agonist_3pl_norm';

      if (is5pl) {
        lines.push(
          '',
          'def _log10_2_pow_inv_s_minus_1(s):',
          '    t = np.log(2.0) / s',
          '    return t / np.log(10.0) if t > 35.0 else np.log10(np.expm1(t))',
          '',
          'def model_5pl(x, bottom, top, log_ec50, hill, asym):',
          '    """Exact LogEC50-parameterized 5PL (matching SigCurve & Prism; NOT LogXb!)."""',
          '    if asym <= 0.0 or abs(hill) < 1e-12:',
          '        return np.full_like(np.asarray(x, dtype=float), np.nan)',
          '    log_xb = log_ec50 + _log10_2_pow_inv_s_minus_1(asym) / hill',
          '    t = (log_xb - np.asarray(x, dtype=float)) * hill * np.log(10.0)',
          '    log1p_exp = np.logaddexp(0.0, t)',
          '    return bottom + (top - bottom) * np.exp(-asym * log1p_exp)',
        );
      } else if (isLinearConc4pl) {
        lines.push(
          '',
          'def model_lin_4pl(x, bottom, top, mid_c, hill):',
          '    xa = np.asarray(x, dtype=float)',
          '    if mid_c <= 0.0 or hill <= 0.0:',
          '        return np.full_like(xa, np.nan)',
          '    pos = xa > 0.0',
          `    out = np.full_like(xa, ${isAgonist ? 'bottom' : 'top'}, dtype=float)`,
          isAgonist
            ? '    t = np.clip((np.log(mid_c) - np.log(xa[pos])) * hill, -700.0, 700.0)'
            : '    t = np.clip((np.log(xa[pos]) - np.log(mid_c)) * hill, -700.0, 700.0)',
          '    out[pos] = bottom + (top - bottom) / (1.0 + np.exp(t))',
          '    return out',
        );
      } else if (is3pl) {
        const fixedHill = isAgonist ? 1.0 : -1.0;
        lines.push(
          '',
          'def model_3pl(x, bottom, top, log_mid):',
          `    t = np.clip((log_mid - np.asarray(x, dtype=float)) * (${fixedHill}) * np.log(10.0), -700.0, 700.0)`,
          '    return bottom + (top - bottom) / (1.0 + np.exp(t))',
        );
      } else if (isNorm4pl) {
        lines.push(
          '',
          'def model_4pl_norm(x, log_mid, hill):',
          '    t = np.clip((log_mid - np.asarray(x, dtype=float)) * hill * np.log(10.0), -700.0, 700.0)',
          '    return 100.0 / (1.0 + np.exp(t))',
        );
      } else if (isNorm3pl) {
        const fixedHill = isAgonist ? 1.0 : -1.0;
        lines.push(
          '',
          'def model_3pl_norm(x, log_mid):',
          `    t = np.clip((log_mid - np.asarray(x, dtype=float)) * (${fixedHill}) * np.log(10.0), -700.0, 700.0)`,
          '    return 100.0 / (1.0 + np.exp(t))',
        );
      } else {
        lines.push(
          '',
          'def model_4pl(x, bottom, top, log_ic50, hill):',
          '    t = np.clip((log_ic50 - np.asarray(x, dtype=float)) * hill * np.log(10.0), -700.0, 700.0)',
          '    return bottom + (top - bottom) / (1.0 + np.exp(t))',
        );
      }

      const fnName = is5pl
        ? 'model_5pl'
        : isLinearConc4pl
          ? 'model_lin_4pl'
          : is3pl
            ? 'model_3pl'
            : isNorm4pl
              ? 'model_4pl_norm'
              : isNorm3pl
                ? 'model_3pl_norm'
                : 'model_4pl';
      const minPts = is5pl ? 5 : is3pl ? 3 : isNorm4pl ? 2 : isNorm3pl ? 1 : 4;
      const paramNames = is5pl
        ? ['Bottom', 'Top', 'LogEC50', 'HillSlope', 'S']
        : is3pl
          ? ['Bottom', 'Top', midpointName]
          : isNorm4pl
            ? [midpointName, 'HillSlope']
            : isNorm3pl
              ? [midpointName]
              : ['Bottom', 'Top', midpointName, 'HillSlope'];
      const midIdx = paramNames.indexOf(midpointName);

      lines.push(
        '',
        'fit_records = []',
        'for idx, name in enumerate(series_order):',
        '    sub = df[df["series"] == name]',
        '    if len(sub) == 0:',
        '        continue',
        '    color = PALETTE[idx % len(PALETTE)]',
        ...plotPointLines,
        `    if len(sub) >= ${minPts}:`,
        '        xv = sub["x"].to_numpy(dtype=float)',
        '        yv = sub["y"].to_numpy(dtype=float)',
        `        w = _compute_weights(xv, yv, ${pyStr(weighting)}, sub_df=sub, subcol_fmt=${pyStr(subcolFmt)})`,
        '        order_x = np.argsort(xv)',
        '        edge_n = max(1, min(3, int(np.ceil(len(xv) * 0.15))))',
        '        y_low_x = float(np.mean(yv[order_x[:edge_n]]))',
        '        y_high_x = float(np.mean(yv[order_x[-edge_n:]]))',
        '        sign_h = 1.0 if y_high_x >= y_low_x else -1.0',
        '        x_cross = _estimate_x_cross(xv, yv)',
        '        x_q25, x_med, x_q75 = [float(np.percentile(xv, q)) for q in (25, 50, 75)]',
        '        y_min, y_max = float(np.min(yv)), float(np.max(yv))',
        ...(is5pl
          ? [
              '        p0_list = [[y_min, y_max, xc, h, s] for xc in (x_cross, x_q25, x_med, x_q75) for s in (0.35, 1.0, 2.8) for h in (1.0 * sign_h, 2.5 * sign_h)]',
              '        lb_arr = np.array([-np.inf, -np.inf, -np.inf, -np.inf, 1e-4], dtype=float); ub_arr = np.array([np.inf, np.inf, np.inf, np.inf, 1e4], dtype=float)',
            ]
          : isLinearConc4pl
            ? [
                '        pos_x = xv[xv > 0]',
                '        xc_pos = max(x_cross if x_cross > 0 else (float(np.median(pos_x)) if len(pos_x) > 0 else 1.0), 1e-12)',
                '        p0_list = [[y_min, y_max, max(xc, 1e-12), h] for xc in (xc_pos, x_q25, x_med, x_q75) for h in (0.7, 1.2, 2.5)]',
                '        lb_arr = np.array([-np.inf, -np.inf, 1e-15, 1e-6], dtype=float); ub_arr = np.array([np.inf, np.inf, np.inf, np.inf], dtype=float)',
              ]
            : is3pl
              ? [
                  '        p0_list = [[y_min, y_max, xc] for xc in (x_cross, x_q25, x_med, x_q75)]',
                  '        lb_arr = np.full(3, -np.inf, dtype=float); ub_arr = np.full(3, np.inf, dtype=float)',
                ]
              : isNorm4pl
                ? [
                    '        p0_list = [[xc, h] for xc in (x_cross, x_q25, x_med, x_q75) for h in (0.6 * sign_h, 1.5 * sign_h, 3.0 * sign_h)]',
                    '        lb_arr = np.full(2, -np.inf, dtype=float); ub_arr = np.full(2, np.inf, dtype=float)',
                  ]
                : isNorm3pl
                  ? [
                      '        p0_list = [[xc] for xc in (x_cross, x_q25, x_med, x_q75)]',
                      '        lb_arr = np.full(1, -np.inf, dtype=float); ub_arr = np.full(1, np.inf, dtype=float)',
                    ]
                  : [
                      '        p0_list = [[y_min, y_max, xc, h] for xc in (x_cross, x_q25, x_med, x_q75) for h in (0.6 * sign_h, 1.5 * sign_h, 3.0 * sign_h)]',
                      '        lb_arr = np.full(4, -np.inf, dtype=float); ub_arr = np.full(4, np.inf, dtype=float)',
                    ]),
        ...buildNlConstraintPatchPy(paramNames, constraints),
        `        popt, pcov, w_eff = _fit_curve_multistart(${fnName}, xv, yv, p0_list, bounds=fit_bounds, weights=w, fixed_vals=fixed_vals, robust_loss=${pyStr(robustLoss)})`,
        ...(!is5pl && !is3pl && !isNorm4pl && !isNorm3pl && !isLinearConc4pl && !hasFixedOrBounded
          ? [
              '        # Canonicalize unconstrained symmetric 4PL mirror basin so Bottom <= Top',
              '        if popt[0] > popt[1]:',
              '            popt = np.array([popt[1], popt[0], popt[2], -popt[3]], dtype=float)',
              '            if pcov is not None and pcov.shape == (4, 4):',
              '                perm = [1, 0, 2, 3]',
              '                pcov = pcov[np.ix_(perm, perm)].copy()',
              '                pcov[3, :] *= -1.0; pcov[:, 3] *= -1.0',
            ]
          : []),
        '        y_bar_w = float(np.sum(w_eff * yv) / np.sum(w_eff))',
        `        ssr = float(np.sum(w_eff * (yv - ${fnName}(xv, *popt)) ** 2))`,
        '        sst = float(np.sum(w_eff * (yv - y_bar_w) ** 2))',
        '        r2 = 1.0 - ssr / sst if sst > 0 else (1.0 if ssr == 0 else 0.0)',
        `        param_names = [${paramNames.map(pyStr).join(', ')}]`,
        '        params_out = {}',
        '        for pidx, pname in enumerate(param_names):',
        `            plo, phi, wald = _profile_likelihood_ci(${fnName}, xv, yv, popt, pcov, pidx, alpha=${alpha}, bounds=fit_bounds, weights=w_eff, fixed_vals=fixed_vals)`,
        '            params_out[pname] = {"value": float(popt[pidx]), "profileCiLower": plo, "profileCiUpper": phi, "waldCiLower": wald[0], "waldCiUpper": wald[1]}',
        '        fit_records.append({"series": name, "rSquared": r2, "ssr": ssr, "df": int(max(0, len(xv) - int(np.sum(~np.isfinite(fixed_vals))))), "parameters": params_out})',
        `        mid_ci = params_out[${pyStr(midpointName)}]`,
        ...(is5pl
          ? [
              '        print(f"{name}: Bottom={popt[0]:.2f}, Top={popt[1]:.2f}, LogEC50={popt[2]:.4f}, EC50={10**popt[2]:.3e}, Hill={popt[3]:.3f}, S={popt[4]:.3f}, R2={r2:.5f}")',
              `        print(f"  Profile-Likelihood ${ciPct}% CI (LogEC50): [{mid_ci['profileCiLower']}, {mid_ci['profileCiUpper']}] vs symmetric Wald [{mid_ci['waldCiLower']}, {mid_ci['waldCiUpper']}]")`,
            ]
          : isLinearConc4pl
            ? [
                `        print(f"{name}: Bottom={popt[0]:.2f}, Top={popt[1]:.2f}, ${midpointName}={popt[2]:.4g}, Hill={popt[3]:.3f}, R2={r2:.5f}")`,
                `        print(f"  Profile-Likelihood ${ciPct}% CI (${midpointName}): [{mid_ci['profileCiLower']}, {mid_ci['profileCiUpper']}] vs symmetric Wald [{mid_ci['waldCiLower']}, {mid_ci['waldCiUpper']}]")`,
              ]
            : is3pl
              ? [
                  `        print(f"{name}: Bottom={popt[0]:.2f}, Top={popt[1]:.2f}, ${midpointName}={popt[2]:.4f}, ${derivedMidName}={10**popt[2]:.3e}, R2={r2:.5f}")`,
                  `        print(f"  Profile-Likelihood ${ciPct}% CI (${midpointName}): [{mid_ci['profileCiLower']}, {mid_ci['profileCiUpper']}] vs symmetric Wald [{mid_ci['waldCiLower']}, {mid_ci['waldCiUpper']}]")`,
                ]
              : isNorm4pl
                ? [
                    `        print(f"{name}: ${midpointName}={popt[0]:.4f}, ${derivedMidName}={10**popt[0]:.3e}, Hill={popt[1]:.3f}, R2={r2:.5f}")`,
                    `        print(f"  Profile-Likelihood ${ciPct}% CI (${midpointName}): [{mid_ci['profileCiLower']}, {mid_ci['profileCiUpper']}] vs symmetric Wald [{mid_ci['waldCiLower']}, {mid_ci['waldCiUpper']}]")`,
                  ]
                : isNorm3pl
                  ? [
                      `        print(f"{name}: ${midpointName}={popt[0]:.4f}, ${derivedMidName}={10**popt[0]:.3e}, R2={r2:.5f}")`,
                      `        print(f"  Profile-Likelihood ${ciPct}% CI (${midpointName}): [{mid_ci['profileCiLower']}, {mid_ci['profileCiUpper']}] vs symmetric Wald [{mid_ci['waldCiLower']}, {mid_ci['waldCiUpper']}]")`,
                    ]
                  : [
                      `        print(f"{name}: Bottom={popt[0]:.2f}, Top={popt[1]:.2f}, ${midpointName}={popt[${midIdx}]:.4f}, ${derivedMidName}={10**popt[${midIdx}]:.3e}, Hill={popt[3]:.3f}, R2={r2:.5f}")`,
                      `        print(f"  Profile-Likelihood ${ciPct}% CI (${midpointName}): [{mid_ci['profileCiLower']}, {mid_ci['profileCiUpper']}] vs symmetric Wald [{mid_ci['waldCiLower']}, {mid_ci['waldCiUpper']}]")`,
                    ]),
        '        x_fit = np.linspace(xv.min(), xv.max(), 200)',
        `        ax.plot(x_fit, ${fnName}(x_fit, *popt), color=color, linewidth=1.5)`,
        `parity_summary = {"analysisKind": "nonlinear_regression", "equationId": ${pyStr(eqId)}, "fits": fit_records}`,
        '',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if len(df) > 0:',
        '    ax.legend(frameon=False)',
      );
      }
    }
    }
  } else if (table.kind === 'contingency') {
    const method = spec?.kind === 'contingency' ? spec.method : 'fisher_exact';
    const alpha = spec?.kind === 'contingency' ? (spec.alpha ?? 0.05) : 0.05;
    const ciPct = formatCiPctPy(alpha);
    const yates = spec?.kind === 'contingency' ? Boolean(spec.yatesCorrection) : false;

    lines.push(
      ...emitBaptistaPikeHelperPython(),
      ...(method === 'chi_square_trend'
        ? [
            '',
            'def _cochran_armitage_trend(mat):',
            '    arr = np.asarray(mat, dtype=float)',
            '    R, C = arr.shape',
            '    if R == 2:',
            '        x_row = arr[0, :]; n_col = arr[0, :] + arr[1, :]',
            '    elif C == 2:',
            '        x_row = arr[:, 0]; n_col = arr[:, 0] + arr[:, 1]',
            '    else:',
            '        raise ValueError("Cochran-Armitage trend test requires a 2xC or Rx2 contingency table")',
            '    K = len(x_row); s = np.arange(1, K + 1, dtype=float)',
            '    N = float(np.sum(n_col)); X = float(np.sum(x_row))',
            '    if N <= 0.0 or X == 0.0 or X == N or K < 2:',
            '        return 0.0, 0.0, 1, 1.0',
            '    p_hat = X / N; s_bar = float(np.sum(n_col * s) / N)',
            '    ds = s - s_bar',
            '    num = float(np.sum((x_row - n_col * p_hat) * ds))',
            '    denom = p_hat * (1.0 - p_hat) * float(np.sum(n_col * ds * ds))',
            '    z_val = num / float(np.sqrt(denom)) if denom > 0.0 else 0.0',
            '    chi2_val = z_val * z_val',
            '    return float(chi2_val), float(z_val), 1, float(stats.chi2.sf(chi2_val, 1))',
          ]
        : []),
      '',
      'print(ct)',
      'mat = ct.to_numpy(dtype=float)',
      ...(method === 'chi_square_trend'
        ? [
            'chi2_t, z_t, dof_t, p_t = _cochran_armitage_trend(mat)',
            'print(f"Cochran-Armitage chi-square for trend: chi2 = {chi2_t:.4f}, z = {z_t:.4f}, df = {dof_t}, p = {p_t:.6g}")',
            'parity_summary = {"analysisKind": "contingency", "method": "chi_square_trend", "chi2": chi2_t, "z": z_t, "df": dof_t, "pValue": p_t}',
          ]
        : [
            'if ct.shape == (2, 2):',
            '    a, b, c, d = float(mat[0, 0]), float(mat[0, 1]), float(mat[1, 0]), float(mat[1, 1])',
            '    odds_ratio, p_fisher = stats.fisher_exact(mat)',
            ...(spec?.kind === 'contingency' && spec.ciMethod === 'woolf'
              ? [
                  '    if a == 0 or b == 0 or c == 0 or d == 0:',
                  '        odds_ratio = ((a + 0.5) * (d + 0.5)) / ((b + 0.5) * (c + 0.5))',
                ]
              : []),
            `    bp_lo, bp_hi = _baptista_pike_or_ci(a, b, c, d, alpha=${alpha})`,
            `    woolf_lo, woolf_hi = _woolf_or_ci(a, b, c, d, alpha=${alpha})`,
            '    print(f"Fisher exact test: OR = {odds_ratio:.4f}, p = {p_fisher:.6g}")',
            `    print(f"  Baptista-Pike exact ${ciPct}% CI: [{bp_lo:.4f}, {bp_hi:.4f}] (vs Woolf logit CI: [{woolf_lo:.4f}, {woolf_hi:.4f}])")`,
            ...(method === 'chi_square'
              ? [
                  `    chi2, p_val, dof, _ = stats.chi2_contingency(mat, correction=${yates ? 'True' : 'False'})`,
                  '    print(f"Chi-square test: chi2 = {chi2:.4f}, df = {dof}, p = {p_val:.6g}")',
                  '    parity_summary = {"analysisKind": "contingency", "method": "chi_square", "chi2": float(chi2), "df": int(dof), "pValue": float(p_val), "oddsRatio": float(odds_ratio), "baptistaPikeCi": [bp_lo, bp_hi], "woolfCi": [woolf_lo, woolf_hi]}',
                ]
              : [
                  `    parity_summary = {"analysisKind": "contingency", "method": ${pyStr(method)}, "pValue": float(p_fisher), "oddsRatio": float(odds_ratio), "baptistaPikeCi": [bp_lo, bp_hi], "woolfCi": [woolf_lo, woolf_hi]}`,
                ]),
            'else:',
            ...(method === 'fisher_exact'
              ? [
                  '    p_rxc, is_exact = _fisher_exact_rxc(mat)',
                  '    if p_rxc is not None:',
                  '        print(f"Fisher-Freeman-Halton exact test (R x C): p = {p_rxc:.6g}")',
                  '        parity_summary = {"analysisKind": "contingency", "method": "fisher_exact", "exact": True, "pValue": float(p_rxc)}',
                  '    else:',
                  '        chi2, p_val, dof, _ = stats.chi2_contingency(mat, correction=False)',
                  '        print(f"Chi-square fallback (R x C table exceeded exact node budget): chi2 = {chi2:.4f}, df = {dof}, p = {p_val:.6g}")',
                  '        parity_summary = {"analysisKind": "contingency", "method": "chi_square_fallback", "exact": False, "chi2": float(chi2), "df": int(dof), "pValue": float(p_val)}',
                ]
              : [
                  '    chi2, p_val, dof, _ = stats.chi2_contingency(mat, correction=False)',
                  '    print(f"Chi-square test: chi2 = {chi2:.4f}, df = {dof}, p = {p_val:.6g}")',
                  `    parity_summary = {"analysisKind": "contingency", "method": ${pyStr(method)}, "chi2": float(chi2), "df": int(dof), "pValue": float(p_val)}`,
                ]),
          ]),
      '',
      'bottom = np.zeros(len(group_order))',
      'for oi, outcome_name in enumerate(outcome_order):',
      '    vals = ct.loc[outcome_name].to_numpy(dtype=float)',
      `    ax.bar(range(len(group_order)), vals, bottom=bottom, color=PALETTE[oi % len(PALETTE)], width=0.55, label=${disp('outcome_name')})`,
      '    bottom += vals',
      'ax.set_xticks(range(len(group_order)))',
      `ax.set_xticklabels(${dispList('group_order')})`,
      `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      'ax.set_ylabel("Count")',
      'ax.legend(frameon=False)',
    );
  } else if (table.kind === 'survival') {
    const cmpTest = spec?.kind === 'survival' ? (spec.comparisonTest ?? 'log_rank') : 'log_rank';
    const ciType = spec?.kind === 'survival' ? (spec.ciType ?? 'log_log') : 'log_log';
    const alpha = spec?.kind === 'survival' ? (spec.alpha ?? 0.05) : 0.05;
    const ciPct = formatCiPctPy(alpha);
    const isGehan = cmpTest === 'gehan_breslow_wilcoxon';
    const isTrend = cmpTest === 'log_rank_trend';
    const trendScoresExpr =
      spec?.kind === 'survival' && spec.trendScores && spec.trendScores.length > 0
        ? `[${spec.trendScores.join(', ')}]`
        : 'None';
    lines.push(
      '',
      'from lifelines import KaplanMeierFitter',
      'from lifelines.statistics import multivariate_logrank_test',
      ...emitSurvivalHelpersPython(),
      ...(isTrend
        ? [
            '',
            'def _log_rank_trend(arm_arrays_in, scores=None):',
            '    """Exact mean-centered Log-rank test for trend (df = 1, matches SigCurve & Prism)."""',
            '    K = len(arm_arrays_in)',
            '    sc = np.asarray(scores, dtype=float) if (scores is not None and len(scores) == K) else np.arange(1, K + 1, dtype=float)',
            '    ev_times = np.sort(np.unique(np.concatenate([t[e == 1] for _, t, e in arm_arrays_in])))',
            '    U = np.zeros(K, dtype=float)',
            '    V = np.zeros((K, K), dtype=float)',
            '    for et in ev_times:',
            '        ng = np.array([int(np.sum(t >= et)) for _, t, _ in arm_arrays_in], dtype=float)',
            '        dg = np.array([int(np.sum((t == et) & (e == 1))) for _, t, e in arm_arrays_in], dtype=float)',
            '        N = float(np.sum(ng)); D = float(np.sum(dg))',
            '        if N == 0.0 or D == 0.0:',
            '            continue',
            '        U += dg - ng * (D / N)',
            '        if N > 1.0:',
            '            fac = (D * (N - D)) / (N * N * (N - 1.0))',
            '            for a in range(K):',
            '                for b in range(K):',
            '                    V[a, b] += fac * ng[a] * ((N if a == b else 0.0) - ng[b])',
            '    if float(np.max(sc) - np.min(sc)) <= 0.0:',
            '        return {"chi2": 0.0, "df": 1, "pValue": 1.0}',
            '    s0 = sc[0]',
            '    sc_c = (sc - s0) - float(np.mean(sc - s0))',
            '    num = float(np.dot(sc_c, U))',
            '    den = float(sc_c @ V @ sc_c)',
            '    eps = max(1e-15, 1e-12 * float(np.sum((sc_c ** 2) * np.abs(np.diag(V)))))',
            '    chi2_v = (num * num) / den if den > eps else 0.0',
            '    return {"chi2": float(chi2_v), "df": 1, "pValue": float(stats.chi2.sf(chi2_v, 1))}',
          ]
        : []),
      '',
      'arms_summary = []',
      'arm_arrays = []',
      'for idx, arm_name in enumerate(arm_order):',
      '    sub = df[df["arm"] == arm_name]',
      '    if len(sub) == 0:',
      '        continue',
      '    color = PALETTE[idx % len(PALETTE)]',
      '    t_arr = sub["time"].to_numpy(dtype=float)',
      '    e_arr = sub["status"].to_numpy(dtype=int)',
      '    arm_arrays.append((arm_name, t_arr, e_arr))',
      '    kmf = KaplanMeierFitter()',
      `    kmf.fit(t_arr, event_observed=e_arr, label=arm_name, alpha=${alpha})`,
      '    sf = kmf.survival_function_[arm_name] * 100.0',
      '    ci = kmf.confidence_interval_ * 100.0',
      `    ax.step(sf.index, sf.values, where="post", color=color, linewidth=1.5, label=${disp('arm_name')})`,
      '    ax.fill_between(ci.index, ci.iloc[:, 0], ci.iloc[:, 1], step="post", color=color, alpha=0.15)',
      `    km_exact = _km_greenwood_loglog(t_arr, e_arr, alpha=${alpha}, ci_type=${pyStr(ciType)})`,
      '    km_exact["arm"] = arm_name',
      '    arms_summary.append(km_exact)',
      `    print(f"{arm_name}: median survival = {km_exact['medianSurvival']} (${ciPct}% CI: [{km_exact['medianCiLower']}, {km_exact['medianCiUpper']}])")`,
      '',
      'comparison_out = None',
      'hr_out = None',
      'if df["arm"].dropna().nunique() >= 2:',
      ...(isTrend
        ? [
            `    comparison_out = _log_rank_trend(arm_arrays, scores=${trendScoresExpr})`,
            '    print(f"Log-rank test for trend: chi2 = {comparison_out[\'chi2\']:.4f}, df = 1, p = {comparison_out[\'pValue\']:.6g}")',
          ]
        : isGehan
          ? [
              '    lr = multivariate_logrank_test(df["time"], df["arm"], df["status"], weightings="wilcoxon")',
              '    comparison_out = {"chi2": float(lr.test_statistic), "df": int(lr.degrees_of_freedom), "pValue": float(lr.p_value)}',
              '    print(f"Gehan-Breslow-Wilcoxon test: chi2 = {lr.test_statistic:.4f}, df = {lr.degrees_of_freedom}, p = {lr.p_value:.6g}")',
            ]
          : [
              '    lr = multivariate_logrank_test(df["time"], df["arm"], df["status"])',
              '    comparison_out = {"chi2": float(lr.test_statistic), "df": int(lr.degrees_of_freedom), "pValue": float(lr.p_value)}',
              '    print(f"Log-rank test: chi2 = {lr.test_statistic:.4f}, df = {lr.degrees_of_freedom}, p = {lr.p_value:.6g}")',
            ]),
      '    if len(arm_arrays) == 2:',
      `        hr_out = _survival_hazard_ratios(arm_arrays[0][1], arm_arrays[0][2], arm_arrays[1][1], arm_arrays[1][2], alpha=${alpha})`,
      '        _fmt_hr = lambda v: f"{v:.4f}" if (v is not None and np.isfinite(v)) else "NA"',
      '        print(f"Mantel-Haenszel HR ({arm_arrays[0][0]} / {arm_arrays[1][0]}): {_fmt_hr(hr_out[\'mantelHaenszel\'][\'hr\'])}; Log-rank HR: {_fmt_hr(hr_out[\'logRank\'][\'hr\'])}")',
      `parity_summary = {"analysisKind": "survival", "comparisonTest": ${pyStr(cmpTest)}, "ciType": ${pyStr(ciType)}, "arms": arms_summary, "comparison": comparison_out, "hazardRatio": hr_out}`,
      'ax.set_ylim(0, 102)',
      `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      `ax.set_xlabel(${pyLabelStr(xLabel || 'Time')})`,
      'ax.set_ylabel("Survival (%)")',
      'if len(df) > 0:',
      '    ax.legend(frameon=False)',
    );
  } else if (table.kind === 'nested') {
    lines.push(
      '',
      'bio_means = df.groupby(["condition", "bio_replicate", "batch"], as_index=False)["value"].mean()',
      'bio_groups = [bio_means[bio_means["condition"] == c]["value"].to_numpy() for c in condition_order]',
      'bio_groups_valid = [g for g in bio_groups if len(g) > 0]',
      'if len(bio_groups_valid) >= 2:',
      '    f_stat, p_val = stats.f_oneway(*bio_groups_valid)',
      '    df_den_bio = int(sum(len(g) for g in bio_groups_valid) - len(bio_groups_valid))',
      '    print(f"Biological-replicate 1-way ANOVA: F = {f_stat:.4f}, df_den = {df_den_bio}, p = {p_val:.4g}")',
      '    parity_summary = {"analysisKind": "nested_model", "bioAnovaF": float(f_stat), "bioAnovaDenDf": df_den_bio, "bioAnovaPValue": float(p_val)}',
      '',
      'batches = list(dict.fromkeys(df["batch"]))',
      'rng = np.random.default_rng(42)',
      'labeled_batches = set()',
      'for ci, cond in enumerate(condition_order):',
      '    sub = df[df["condition"] == cond]',
      '    sub_bm = bio_means[bio_means["condition"] == cond]',
      '    for bi, b_name in enumerate(batches):',
      '        color = PALETTE[bi % len(PALETTE)]',
      '        bsub = sub[sub["batch"] == b_name]["value"].to_numpy()',
      '        if len(bsub) > 0:',
      '            jitter = rng.uniform(-0.18, 0.18, size=len(bsub))',
      '            ax.scatter(ci + jitter, bsub, color=color, alpha=0.30, s=12, edgecolors="none")',
      '        bm_b = sub_bm[sub_bm["batch"] == b_name]["value"].to_numpy()',
      '        if len(bm_b) > 0:',
      `            lbl = ${disp('b_name')} if b_name not in labeled_batches else None`,
      '            if lbl is not None:',
      '                labeled_batches.add(b_name)',
      '            ax.scatter(np.full(len(bm_b), ci), bm_b, color=color, s=36, edgecolors="white", linewidths=0.75, zorder=5, label=lbl)',
      '    bm = sub_bm["value"].to_numpy()',
      '    if len(bm) > 0:',
      '        ax.hlines(np.mean(bm), ci - 0.22, ci + 0.22, color="#111114", linewidth=1.2, zorder=6)',
      '    if len(bm) > 1:',
      '        ax.errorbar(ci, np.mean(bm), yerr=np.std(bm, ddof=1), color="#111114", elinewidth=0.9, capsize=3, zorder=6)',
      '',
      'ax.set_xticks(range(len(condition_order)))',
      `ax.set_xticklabels(${dispList('condition_order')})`,
      `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      `ax.set_ylabel(${pyLabelStr(yLabel)})`,
      'if len(labeled_batches) > 0:',
      '    ax.legend(frameon=False)',
    );
  } else if (table.kind === 'grouped') {
    const isSummary = Boolean(table.subcolumnFormat && table.subcolumnFormat !== 'replicates');
    const isAsymCi =
      table.subcolumnFormat === 'mean_ci_n' &&
      table.groups.some((g) => g.subcolumns.length >= 4);
    if (!isSummary && spec?.kind === 'reml_mixed') {
      const design = spec.design;
      lines.push(
        '',
        'if len(df) > 0 and df["row_factor"].nunique() >= 2 and df["col_factor"].nunique() >= 2:',
        '    try:',
        '        import statsmodels.formula.api as smf',
        '        df_reml = df.copy()',
        '        df_reml["cell"] = df_reml["row_factor"].astype(str) + "::" + df_reml["col_factor"].astype(str)',
        ...(design === 'two_way_rm_column'
          ? ['        df_reml["reml_subj"] = df_reml["row_factor"].astype(str) + "::" + df_reml["subject"].astype(str).str.split("_").str[-1]']
          : design === 'two_way_rm_both'
            ? ['        df_reml["reml_subj"] = df_reml["subject"].astype(str).str.split("_").str[-1]']
            : ['        df_reml["reml_subj"] = df_reml["subject"].astype(str)']),
        '        # Cell-means parameterization (0 + C(cell)) matches SigCurve / lme4 REML logLik identically',
        '        reml_fit = smf.mixedlm("value ~ 0 + C(cell)", df_reml, groups=df_reml["reml_subj"]).fit(reml=True)',
        '        var_subj = float(reml_fit.cov_re.iloc[0, 0])',
        '        var_res = float(reml_fit.scale)',
        '        print(reml_fit.summary())',
        '        parity_summary = {"analysisKind": "reml_mixed", "design": ' + pyStr(design) + ', "converged": bool(reml_fit.converged), "logLik": float(reml_fit.llf), "varSubject": var_subj, "varResidual": var_res}',
        '    except Exception as exc:',
        '        print(f"REML mixed model skipped: {exc}")',
      );
    } else if (
      !isSummary &&
      spec?.kind === 'two_way_anova' &&
      (spec.method === 'rm_row' || spec.method === 'rm_column' || spec.method === 'rm_both')
    ) {
      const rmMethod = spec.method;
      const sphCorr = spec.sphericityCorrection ?? 'geisser_greenhouse';
      lines.push(
        '',
        `# Exact 2-Way Repeated-Measures ANOVA (${rmMethod}, Type III Helmert multivariate formulation + GG/HF sphericity)`,
        'def _helmert_ortho(k):',
        '    q = k - 1',
        '    C = np.zeros((q, k), dtype=float)',
        '    for ri in range(q):',
        '        nrm = float(np.sqrt((ri + 1) * (ri + 2)))',
        '        C[ri, :ri + 1] = 1.0 / nrm',
        '        C[ri, ri + 1] = -(ri + 1) / nrm',
        '    return C',
        '',
        'def _sphericity_from_ssp(E, df_err):',
        '    q = E.shape[0]',
        '    if q <= 1:',
        '        return 1.0, 1.0',
        '    tr_e = float(np.trace(E)); tr2 = float(np.sum(E * E))',
        '    eps_gg = max(1.0 / q, min(1.0, (tr_e * tr_e) / (q * tr2) if tr2 > 0.0 else 1.0))',
        '    hf_den = q * (df_err - q * eps_gg)',
        '    eps_hf = max(eps_gg, min(1.0, ((df_err + 1) * q * eps_gg - 2.0) / hf_den if hf_den > 0.0 else eps_gg))',
        '    return float(eps_gg), float(eps_hf)',
        '',
        `sph_corr = ${pyStr(sphCorr)}`,
        'R_n, C_n = len(row_order), len(col_order)',
        ...(rmMethod === 'rm_both'
          ? [
              'df_rm = df.copy()',
              'df_rm["subj_idx"] = df_rm["subject"].astype(str).str.split("_").str[-1]',
              'Y_rows = []',
              'for sid in dict.fromkeys(df_rm["subj_idx"]):',
              '    sub_s = df_rm[df_rm["subj_idx"] == sid]',
              '    vec = []; ok = True',
              '    for rl in row_order:',
              '        for cl in col_order:',
              '            vals = sub_s[(sub_s["row_factor"] == rl) & (sub_s["col_factor"] == cl)]["value"].dropna().to_numpy(dtype=float)',
              '            if len(vals) != 1:',
              '                ok = False; break',
              '            vec.append(float(vals[0]))',
              '        if not ok:',
              '            break',
              '    if ok:',
              '        Y_rows.append(vec)',
              'N_s = len(Y_rows)',
              'if N_s >= 2 and R_n >= 2 and C_n >= 2:',
              '    Y = np.asarray(Y_rows, dtype=float)',
              '    Y = Y - Y[0, 0]',
              '    CR, CC = _helmert_ortho(R_n), _helmert_ortho(C_n)',
              '    uR, uC = np.full((1, R_n), 1.0 / np.sqrt(R_n)), np.full((1, C_n), 1.0 / np.sqrt(C_n))',
              '    def _eval_eff(M):',
              '        Z = Y @ M.T; q = M.shape[0]',
              '        zm = np.mean(Z, axis=0); ss_e = float(N_s * np.sum(zm ** 2))',
              '        Zc = Z - zm[None, :]; E = Zc.T @ Zc; ss_r = float(np.trace(E))',
              '        df1, df2 = q, q * (N_s - 1)',
              '        fv = (ss_e / df1) / (ss_r / df2) if ss_r > 0.0 else (0.0 if ss_e == 0.0 else np.inf)',
              '        eps_gg, eps_hf = _sphericity_from_ssp(E, N_s - 1)',
              '        ae = eps_gg if sph_corr == "geisser_greenhouse" else (eps_hf if sph_corr == "huynh_feldt" else 1.0)',
              '        pv = float(stats.f.sf(fv, df1 * ae, df2 * ae)) if np.isfinite(fv) else (0.0 if fv == np.inf else 1.0)',
              '        return {"ss": ss_e, "df": float(df1 * ae), "dfRaw": int(df1), "dfError": float(df2 * ae), "f": float(fv), "pValue": pv, "epsilonGG": eps_gg, "epsilonHF": eps_hf}',
              '    eff_row = _eval_eff(np.kron(CR, uC))',
              '    eff_col = _eval_eff(np.kron(uR, CC))',
              '    eff_int = _eval_eff(np.kron(CR, CC))',
              '    print(f"2-Way RM ANOVA (rm_both, n={N_s}): Row F={eff_row[\'f\']:.4f} (p={eff_row[\'pValue\']:.6g}), Col F={eff_col[\'f\']:.4f} (p={eff_col[\'pValue\']:.6g}), Int F={eff_int[\'f\']:.4f} (p={eff_int[\'pValue\']:.6g})")',
              '    parity_summary = {"analysisKind": "two_way_anova", "method": "rm_both", "ssType": "III", "effects": {"row_factor": eff_row, "column_factor": eff_col, "interaction": eff_int}}',
            ]
          : [
              'df_rm = df.copy()',
              ...(rmMethod === 'rm_row'
                ? [
                    'within_lvls, between_lvls = list(row_order), list(col_order)',
                    'df_rm["rm_subj"] = df_rm["subject"].astype(str)',
                    'df_rm["within_f"] = df_rm["row_factor"].astype(str)',
                    'df_rm["between_f"] = df_rm["col_factor"].astype(str)',
                  ]
                : [
                    'within_lvls, between_lvls = list(col_order), list(row_order)',
                    'df_rm["rm_subj"] = df_rm["row_factor"].astype(str) + "::" + df_rm["subject"].astype(str).str.split("_").str[-1]',
                    'df_rm["within_f"] = df_rm["col_factor"].astype(str)',
                    'df_rm["between_f"] = df_rm["row_factor"].astype(str)',
                  ]),
              'W_n, G_n = len(within_lvls), len(between_lvls)',
              'Y_rows, bg_list = [], []',
              'for sid in dict.fromkeys(df_rm["rm_subj"]):',
              '    sub_s = df_rm[df_rm["rm_subj"] == sid].dropna(subset=["value"])',
              '    if len(sub_s) != W_n:',
              '        continue',
              '    bgs = sub_s["between_f"].unique()',
              '    if len(bgs) != 1 or bgs[0] not in between_lvls:',
              '        continue',
              '    w_map = dict(zip(sub_s["within_f"], sub_s["value"]))',
              '    if not all(wl in w_map for wl in within_lvls):',
              '        continue',
              '    Y_rows.append([float(w_map[wl]) for wl in within_lvls])',
              '    bg_list.append(bgs[0])',
              'N_s = len(Y_rows)',
              'if N_s > G_n and G_n >= 2 and W_n >= 2:',
              '    Y = np.asarray(Y_rows, dtype=float)',
              '    Y = Y - Y[0, 0]',
              '    XB = np.zeros((N_s, G_n), dtype=float)',
              '    XB[:, 0] = 1.0',
              '    bg_map = {lv: i for i, lv in enumerate(between_lvls)}',
              '    for i, bg in enumerate(bg_list):',
              '        gi = bg_map[bg]',
              '        if gi < G_n - 1:',
              '            XB[i, 1 + gi] = 1.0',
              '        else:',
              '            XB[i, 1:] = -1.0',
              '    XtX_inv = np.linalg.inv(XB.T @ XB)',
              '    df_subj, df_bet = N_s - G_n, G_n - 1',
              '    y_proj = np.mean(Y, axis=1) * np.sqrt(W_n)',
              '    b_bet, *_ = np.linalg.lstsq(XB, y_proj, rcond=None)',
              '    ss_subj = float(np.sum((y_proj - XB @ b_bet) ** 2))',
              '    b_red, *_ = np.linalg.lstsq(XB[:, :1], y_proj, rcond=None)',
              '    ss_bet = max(0.0, float(np.sum((y_proj - XB[:, :1] @ b_red) ** 2)) - ss_subj)',
              '    f_bet = (ss_bet / df_bet) / (ss_subj / df_subj) if ss_subj > 0.0 else (0.0 if ss_bet == 0.0 else np.inf)',
              '    p_bet = float(stats.f.sf(f_bet, df_bet, df_subj)) if np.isfinite(f_bet) else (0.0 if f_bet == np.inf else 1.0)',
              '    C_h = _helmert_ortho(W_n); q_w = W_n - 1',
              '    Z = Y @ C_h.T',
              '    Bhat = XtX_inv @ (XB.T @ Z)',
              '    Resid = Z - XB @ Bhat',
              '    E_ssp = Resid.T @ Resid',
              '    ss_werr = float(np.trace(E_ssp)); df_werr = q_w * df_subj; ms_werr = ss_werr / df_werr',
              '    ss_w = float(np.sum(Bhat[0, :] ** 2) / XtX_inv[0, 0])',
              '    covG_inv = np.linalg.inv(XtX_inv[1:, 1:])',
              '    BG = Bhat[1:, :]',
              '    ss_int = max(0.0, float(np.trace(BG.T @ covG_inv @ BG)))',
              '    df_w, df_int = q_w, (G_n - 1) * q_w',
              '    f_w = (ss_w / df_w) / ms_werr if ms_werr > 0.0 else (0.0 if ss_w == 0.0 else np.inf)',
              '    f_int = (ss_int / df_int) / ms_werr if ms_werr > 0.0 else (0.0 if ss_int == 0.0 else np.inf)',
              '    eps_gg, eps_hf = _sphericity_from_ssp(E_ssp, df_subj)',
              '    ae = eps_gg if sph_corr == "geisser_greenhouse" else (eps_hf if sph_corr == "huynh_feldt" else 1.0)',
              '    p_w = float(stats.f.sf(f_w, df_w * ae, df_werr * ae)) if np.isfinite(f_w) else (0.0 if f_w == np.inf else 1.0)',
              '    p_int = float(stats.f.sf(f_int, df_int * ae, df_werr * ae)) if np.isfinite(f_int) else (0.0 if f_int == np.inf else 1.0)',
              '    eff_bet = {"ss": ss_bet, "df": float(df_bet), "dfError": float(df_subj), "f": float(f_bet), "pValue": p_bet}',
              '    eff_w = {"ss": ss_w, "df": float(df_w * ae), "dfRaw": int(df_w), "dfError": float(df_werr * ae), "f": float(f_w), "pValue": p_w, "epsilonGG": eps_gg, "epsilonHF": eps_hf}',
              '    eff_int = {"ss": ss_int, "df": float(df_int * ae), "dfRaw": int(df_int), "dfError": float(df_werr * ae), "f": float(f_int), "pValue": p_int, "epsilonGG": eps_gg, "epsilonHF": eps_hf}',
              ...(rmMethod === 'rm_row'
                ? [
                    '    print(f"2-Way RM ANOVA (rm_row, n={N_s}): Row(within) F={f_w:.4f} (p={p_w:.6g}), Col(between) F={f_bet:.4f} (p={p_bet:.6g}), Int F={f_int:.4f} (p={p_int:.6g})")',
                    '    parity_summary = {"analysisKind": "two_way_anova", "method": "rm_row", "ssType": "III", "effects": {"row_factor": eff_w, "column_factor": eff_bet, "interaction": eff_int}}',
                  ]
                : [
                    '    print(f"2-Way RM ANOVA (rm_column, n={N_s}): Row(between) F={f_bet:.4f} (p={p_bet:.6g}), Col(within) F={f_w:.4f} (p={p_w:.6g}), Int F={f_int:.4f} (p={p_int:.6g})")',
                    '    parity_summary = {"analysisKind": "two_way_anova", "method": "rm_column", "ssType": "III", "effects": {"row_factor": eff_bet, "column_factor": eff_w, "interaction": eff_int}}',
                  ]),
            ]),
      );
    } else if (!isSummary && (!spec || spec.kind === 'two_way_anova')) {
      lines.push(
        '',
        '# Exact Type III Sums of Squares 2-Way ANOVA using sum-to-zero contrasts (matches SigCurve, Prism & R car::Anova(type=3))',
        '# NOTE: Default treatment coding or Type I sequential SS diverges from Prism/R on unbalanced designs!',
        'if len(df) > 0 and df["row_factor"].nunique() >= 2 and df["col_factor"].nunique() >= 2:',
        '    import statsmodels.api as sm',
        '    import statsmodels.formula.api as smf',
        '    ols_fit = smf.ols("value ~ C(row_factor, Sum) * C(col_factor, Sum)", data=df).fit()',
        '    if ols_fit.df_resid > 0:',
        '        aov3 = sm.stats.anova_lm(ols_fit, typ=3)',
        '        print("2-Way ANOVA (Type III SS, sum-to-zero contrasts):")',
        '        print(aov3)',
        '        def _row_dict(key):',
        '            r = aov3.loc[key]',
        '            return {"ss": float(r["sum_sq"]), "df": float(r["df"]), "f": float(r["F"]) if np.isfinite(r["F"]) else None, "pValue": float(r["PR(>F)"]) if np.isfinite(r["PR(>F)"]) else None}',
        '        parity_summary = {',
        '            "analysisKind": "two_way_anova",',
        '            "method": "ordinary_type3",',
        '            "ssType": "III",',
        '            "effects": {',
        '                "row_factor": _row_dict("C(row_factor, Sum)"),',
        '                "column_factor": _row_dict("C(col_factor, Sum)"),',
        '                "interaction": _row_dict("C(row_factor, Sum):C(col_factor, Sum)"),',
        '                "residual": {"ss": float(aov3.loc["Residual", "sum_sq"]), "df": float(aov3.loc["Residual", "df"])},',
        '            },',
        '        }',
      );
    }

    lines.push(
      '',
      'n_cols = len(col_order)',
      'rng = np.random.default_rng(42)',
      'for ci, c_name in enumerate(col_order):',
      '    color = PALETTE[ci % len(PALETTE)]',
      '    offset = (ci - (n_cols - 1) / 2.0) * (0.65 / max(1, n_cols))',
      '    for ri, r_name in enumerate(row_order):',
      '        sub = df[(df["row_factor"] == r_name) & (df["col_factor"] == c_name)]',
      '        if len(sub) == 0:',
      '            continue',
      '        x_pos = ri + offset',
      ...(isSummary
        ? isAsymCi
          ? [
              '        y_v = float(sub["value"].iloc[0])',
              '        lo_v = float(sub["ci_lower"].iloc[0]) if np.isfinite(sub["ci_lower"].iloc[0]) else y_v',
              '        hi_v = float(sub["ci_upper"].iloc[0]) if np.isfinite(sub["ci_upper"].iloc[0]) else y_v',
              '        ax.errorbar(x_pos, y_v, yerr=[[max(0.0, y_v - lo_v)], [max(0.0, hi_v - y_v)]],',
              `                    fmt="o", color=color, markersize=4.5, elinewidth=0.85, capsize=2.5, label=${disp('c_name')} if ri == 0 else None)`,
            ]
          : [
              '        ax.errorbar(x_pos, sub["value"].iloc[0], yerr=float(sub["err"].fillna(0).iloc[0]),',
              `                    fmt="o", color=color, markersize=4.5, elinewidth=0.85, capsize=2.5, label=${disp('c_name')} if ri == 0 else None)`,
            ]
        : [
            '        vals = sub["value"].to_numpy()',
            '        jitter = rng.uniform(-0.06, 0.06, size=len(vals))',
            `        ax.scatter(x_pos + jitter, vals, color=color, alpha=0.85, s=14, edgecolors="white", linewidths=0.3, label=${disp('c_name')} if ri == 0 else None)`,
            '        ax.hlines(np.mean(vals), x_pos - 0.1, x_pos + 0.1, color="#111114", linewidth=1.0)',
            '        if len(vals) > 1:',
            '            ax.errorbar(x_pos, np.mean(vals), yerr=np.std(vals, ddof=1), color="#111114", elinewidth=0.75, capsize=2)',
          ]),
      '',
      'ax.set_xticks(range(len(row_order)))',
      `ax.set_xticklabels(${dispList('row_order')})`,
      `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      `ax.set_xlabel(${pyLabelStr(xLabel || table.rowFactorName || '')})`,
      `ax.set_ylabel(${pyLabelStr(yLabel)})`,
      'if len(df) > 0:',
      '    ax.legend(frameon=False)',
    );
  } else if (table.kind === 'parts_of_whole') {
    const valLabel = table.valueTitle || yLabel || 'Value';
    lines.push(
      '',
      'colors = [PALETTE[i % len(PALETTE)] for i in range(len(df))]',
      'ax.bar(range(len(df)), df["value"].fillna(0).to_numpy(dtype=float), color=colors, width=0.6)',
      'ax.set_xticks(range(len(df)))',
      `ax.set_xticklabels(${dispList('df["slice"].astype(str).tolist()')})`,
      `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      `ax.set_ylabel(${pyLabelStr(valLabel)})`,
    );
  } else if (table.kind === 'multiple_variables') {
    const selectedVarNames = (colIds: readonly string[] | undefined): string[] =>
      selectedNumericFrameLabels(table, colIds);
    if (spec?.kind === 'correlation') {
      const corrMethod = spec.method ?? 'pearson';
      const fdrAdjust = spec.fdrAdjust ?? true;
      const alpha = spec.alpha ?? 0.05;
      const varNames = selectedVarNames(spec.columnIds);
      lines.push(
        '',
        `var_names = [${varNames.map(pyStr).join(', ')}]`,
        'if len(var_names) == 0:',
        '    var_names = [c for c in df.columns if pd.api.types.is_numeric_dtype(df[c])]',
        'p_vars = len(var_names)',
        'r_mat = np.full((p_vars, p_vars), np.nan, dtype=float)',
        'p_mat = np.full((p_vars, p_vars), np.nan, dtype=float)',
        'q_mat = np.full((p_vars, p_vars), np.nan, dtype=float)',
        'n_mat = np.zeros((p_vars, p_vars), dtype=int)',
        'pair_records = []',
        'pair_ij = []',
        `corr_method = ${pyStr(corrMethod)}`,
        `corr_alpha = ${alpha}`,
        `fdr_adjust = ${fdrAdjust ? 'True' : 'False'}`,
        'z_crit = float(stats.norm.ppf(1.0 - corr_alpha / 2.0))',
        'col_arrays = [pd.to_numeric(df[c], errors="coerce").to_numpy(dtype=float) for c in var_names]',
        'for i in range(p_vars):',
        '    valid_i = col_arrays[i][np.isfinite(col_arrays[i])]',
        '    n_valid = int(len(valid_i))',
        '    has_var_i = n_valid >= 2 and float(np.std(valid_i)) > 0.0',
        '    n_mat[i, i] = n_valid',
        '    r_mat[i, i] = 1.0 if has_var_i else np.nan',
        '    p_mat[i, i] = 0.0 if (has_var_i and n_valid >= 3) else np.nan',
        '    q_mat[i, i] = (0.0 if (has_var_i and n_valid >= 3) else np.nan) if fdr_adjust else np.nan',
        '    for j in range(i + 1, p_vars):',
        '        xi, xj = col_arrays[i], col_arrays[j]',
        '        mask = np.isfinite(xi) & np.isfinite(xj)',
        '        xc, yc = xi[mask], xj[mask]',
        '        n_pair = int(len(xc))',
        '        n_mat[i, j] = n_mat[j, i] = n_pair',
        '        r_val, p_val, ci_lo, ci_hi = np.nan, np.nan, None, None',
        '        if n_pair >= 2 and np.std(xc) > 0.0 and np.std(yc) > 0.0:',
        '            if corr_method == "spearman":',
        '                if n_pair >= 3:',
        '                    res_c = stats.spearmanr(xc, yc)',
        '                    r_val, p_val = float(res_c.statistic), float(res_c.pvalue)',
        '                else:',
        '                    r_val = float(np.corrcoef(stats.rankdata(xc), stats.rankdata(yc))[0, 1])',
        '                if n_pair >= 4 and np.isfinite(r_val):',
        '                    if abs(r_val) >= 1.0:',
        '                        ci_lo, ci_hi = r_val, r_val',
        '                    else:',
        '                        z_r = float(np.arctanh(r_val))',
        '                        se_r = float(np.sqrt((1.0 + 0.5 * r_val * r_val) / (n_pair - 3)))',
        '                        ci_lo, ci_hi = float(np.tanh(z_r - z_crit * se_r)), float(np.tanh(z_r + z_crit * se_r))',
        '            elif corr_method == "kendall":',
        '                res_c = stats.kendalltau(xc, yc, variant="b", method="asymptotic")',
        '                r_val, p_val = float(res_c.statistic), float(res_c.pvalue)',
        '            else:',
        '                if n_pair >= 3:',
        '                    res_c = stats.pearsonr(xc, yc)',
        '                    r_val, p_val = float(res_c.statistic), float(res_c.pvalue)',
        '                else:',
        '                    r_val = float(np.corrcoef(xc, yc)[0, 1])',
        '                if n_pair >= 4 and np.isfinite(r_val):',
        '                    if abs(r_val) >= 1.0:',
        '                        ci_lo, ci_hi = r_val, r_val',
        '                    else:',
        '                        z_r = float(np.arctanh(r_val))',
        '                        half = z_crit / float(np.sqrt(n_pair - 3))',
        '                        ci_lo, ci_hi = float(np.tanh(z_r - half)), float(np.tanh(z_r + half))',
        '        r_mat[i, j] = r_mat[j, i] = r_val',
        '        p_mat[i, j] = p_mat[j, i] = p_val',
        '        pair_ij.append((i, j))',
        '        pair_records.append({',
        '            "varA": var_names[i], "varB": var_names[j], "n": n_pair,',
        '            "r": float(r_val) if np.isfinite(r_val) else None,',
        '            "rSquared": float(r_val * r_val) if np.isfinite(r_val) else None,',
        '            "pValue": float(p_val) if np.isfinite(p_val) else None,',
        '            "qValue": None, "ciLower": ci_lo, "ciUpper": ci_hi,',
        '        })',
        'if fdr_adjust and len(pair_records) > 0:',
        '    finite_idx = [k for k, pm in enumerate(pair_records) if pm["pValue"] is not None]',
        '    m_f = len(finite_idx)',
        '    if m_f > 0:',
        '        ord_f = sorted(finite_idx, key=lambda k: pair_records[k]["pValue"])',
        '        run_min = 1.0',
        '        for rank_i in range(m_f - 1, -1, -1):',
        '            k_idx = ord_f[rank_i]',
        '            run_min = min(run_min, pair_records[k_idx]["pValue"] * m_f / (rank_i + 1))',
        '            qv = float(min(1.0, max(0.0, run_min)))',
        '            pair_records[k_idx]["qValue"] = qv',
        '            ii, jj = pair_ij[k_idx]',
        '            q_mat[ii, jj] = q_mat[jj, ii] = qv',
        'print(f"Correlation Matrix ({corr_method}, {len(pair_records)} pairs):")',
        'for pm in pair_records:',
        '    _r_s = f"{pm[\'r\']:.4f}" if pm["r"] is not None else "NA"',
        '    _p_s = f"{pm[\'pValue\']:.6g}" if pm["pValue"] is not None else "NA"',
        '    print(f"  {pm[\'varA\']} vs {pm[\'varB\']}: n={pm[\'n\']}, r={_r_s}, p={_p_s}")',
        'parity_summary = {',
        '    "analysisKind": "correlation",',
        '    "method": corr_method,',
        '    "alpha": corr_alpha,',
        '    "variables": var_names,',
        '    "rMatrix": r_mat.tolist(),',
        '    "pMatrix": p_mat.tolist(),',
        '    "qMatrix": q_mat.tolist() if fdr_adjust else None,',
        '    "nMatrix": n_mat.tolist(),',
        '    "pairs": pair_records,',
        '}',
        'if p_vars >= 2:',
        '    im = ax.imshow(r_mat, cmap="RdBu_r", vmin=-1.0, vmax=1.0, aspect="auto")',
        '    cbar = fig.colorbar(im, ax=ax, fraction=0.046, pad=0.04)',
        '    cbar.set_label(f"{corr_method.capitalize()} r")',
        '    ax.set_xticks(range(p_vars))',
        '    ax.set_yticks(range(p_vars))',
        `    ax.set_xticklabels(${dispList('var_names')}, rotation=35, ha="right")`,
        `    ax.set_yticklabels(${dispList('var_names')})`,
        '    if p_vars <= 10:',
        '        for i in range(p_vars):',
        '            for j in range(p_vars):',
        '                rv = r_mat[i, j]',
        '                if np.isfinite(rv):',
        '                    txt_col = "white" if abs(rv) > 0.55 else "#111114"',
        '                    ax.text(j, i, f"{rv:.2f}", ha="center", va="center", color=txt_col, fontsize=6.5)',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      );
    } else if (spec?.kind === 'pca') {
      const standardize = spec.standardize ?? true;
      const maxComp = spec.maxComponents;
      const pcaVarNames = selectedVarNames(spec.columnIds);
      const grpColName = spec.groupColumnId
        ? multipleVariablesFrameLabels(table)[
            table.columns.findIndex((c) => c.id === spec.groupColumnId)
          ]
        : undefined;
      lines.push(
        '',
        `pca_cols = [${pcaVarNames.map(pyStr).join(', ')}]`,
        'if len(pca_cols) == 0:',
        '    pca_cols = [c for c in df.columns if pd.api.types.is_numeric_dtype(df[c])]',
        `standardize = ${standardize ? 'True' : 'False'}`,
        `max_components = ${maxComp !== undefined ? String(maxComp) : 'None'}`,
        `group_col = ${grpColName ? pyStr(grpColName) : 'None'}`,
        'X_df = df[pca_cols].apply(pd.to_numeric, errors="coerce")',
        'valid_mask = X_df.notna().all(axis=1)',
        'X = X_df.loc[valid_mask].to_numpy(dtype=float)',
        'n_samples, n_vars = X.shape',
        'if n_samples >= 2 and n_vars >= 1:',
        '    means = np.mean(X, axis=0)',
        '    if standardize:',
        '        sds = np.std(X, axis=0, ddof=1)',
        '        inv_scale = np.where(sds > 0.0, 1.0 / sds, 0.0)',
        '        Xc = (X - means) * inv_scale',
        '    else:',
        '        Xc = X - means',
        '    U, S, Vt = np.linalg.svd(Xc, full_matrices=False)',
        '    V = Vt.T',
        '    max_k = min(n_samples, n_vars)',
        '    n_comp = max(1, min(max_k, int(max_components))) if max_components is not None else max_k',
        '    # Deterministic sign convention matching SigCurve TS: largest-magnitude loading per PC is positive',
        '    signs = np.ones(n_comp, dtype=float)',
        '    for c in range(n_comp):',
        '        idx_max = int(np.argmax(np.abs(V[:, c])))',
        '        signs[c] = 1.0 if V[idx_max, c] >= 0.0 else -1.0',
        '    all_eigs = (S ** 2) / (n_samples - 1)',
        '    total_var = float(np.sum(all_eigs))',
        '    eigenvalues = [float(all_eigs[c]) for c in range(n_comp)]',
        '    var_explained = [(float(ev) / total_var if total_var > 0.0 else 0.0) for ev in eigenvalues]',
        '    cum_var = [float(min(1.0, v)) for v in np.cumsum(var_explained)]',
        '    scores_arr = U[:, :n_comp] * S[:n_comp] * signs',
        '    loadings_arr = V[:, :n_comp] * signs',
        '    print(f"PCA (n={n_samples}, p={n_vars}, standardize={standardize}):")',
        '    for c in range(n_comp):',
        '        print(f"  PC{c + 1}: eigenvalue={eigenvalues[c]:.4f}, var={var_explained[c] * 100:.2f}%, cum={cum_var[c] * 100:.2f}%")',
        '    parity_summary = {',
        '        "analysisKind": "pca",',
        '        "standardize": bool(standardize),',
        '        "nSamples": int(n_samples),',
        '        "nVariables": int(n_vars),',
        '        "variables": pca_cols,',
        '        "eigenvalues": eigenvalues,',
        '        "varianceExplained": var_explained,',
        '        "cumulativeVariance": cum_var,',
        '        "loadings": loadings_arr.tolist(),',
        '        "scores": scores_arr.tolist(),',
        '    }',
        '    if n_comp >= 2:',
        '        ax.axhline(0.0, color="#D1D5DB", linewidth=0.6, linestyle="--", zorder=1)',
        '        ax.axvline(0.0, color="#D1D5DB", linewidth=0.6, linestyle="--", zorder=1)',
        '        if group_col is not None and group_col in df.columns:',
        '            grp_series = df.loc[valid_mask, group_col]',
        '            valid_grp_mask = grp_series.notna().to_numpy()',
        '            grp_vals = grp_series.where(grp_series.notna(), None).to_numpy()',
        '            uniq_grps = [str(g) for g in dict.fromkeys(grp_series.dropna().astype(str))]',
        '            for gi, gv in enumerate(uniq_grps):',
        '                gm = np.array([bool(valid_grp_mask[i]) and str(grp_vals[i]) == gv for i in range(len(grp_vals))], dtype=bool)',
        `                ax.scatter(scores_arr[gm, 0], scores_arr[gm, 1], color=PALETTE[gi % len(PALETTE)], s=18, alpha=0.85, edgecolors="white", linewidths=0.3, label=${disp('gv')}, zorder=3)`,
        '            if np.any(~valid_grp_mask):',
        '                um = ~valid_grp_mask',
        '                ax.scatter(scores_arr[um, 0], scores_arr[um, 1], color="#9CA3AF", s=18, alpha=0.65, edgecolors="white", linewidths=0.3, zorder=3)',
        '            if len(uniq_grps) > 0:',
        `                ax.legend(frameon=False, title=${disp('group_col')})`,
        '        else:',
        '            ax.scatter(scores_arr[:, 0], scores_arr[:, 1], color=PALETTE[0], s=18, alpha=0.85, edgecolors="white", linewidths=0.3, zorder=3)',
        '        # Overlay scaled loading vectors (biplot)',
        '        score_span = max(float(np.max(np.abs(scores_arr[:, :2]))), 1e-6)',
        '        load_span = max(float(np.max(np.abs(loadings_arr[:, :2]))), 1e-6)',
        '        arrow_scale = 0.72 * score_span / load_span',
        '        for j, vname in enumerate(pca_cols):',
        '            lx, ly = float(loadings_arr[j, 0]) * arrow_scale, float(loadings_arr[j, 1]) * arrow_scale',
        '            ax.annotate("", xy=(lx, ly), xytext=(0.0, 0.0), arrowprops={"arrowstyle": "->", "color": "#374151", "lw": 0.9}, zorder=4)',
        `            ax.text(lx * 1.07, ly * 1.07, ${disp('vname')}, fontsize=6.5, color="#111114", ha="center", va="center", zorder=5)`,
        '        ax.set_xlabel(f"PC1 ({var_explained[0] * 100:.1f}%)")',
        '        ax.set_ylabel(f"PC2 ({var_explained[1] * 100:.1f}%)")',
        '    else:',
        '        ax.bar([f"PC{c + 1}" for c in range(n_comp)], [v * 100.0 for v in var_explained], color=PALETTE[0], width=0.5)',
        '        ax.set_ylabel("Variance Explained (%)")',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      );
    } else if (spec?.kind === 'outliers') {
      const outMethod = spec.method ?? 'rout';
      const qPercent = spec.qPercent ?? 1.0;
      const alpha = spec.alpha ?? 0.05;
      const outVarNames = selectedVarNames(spec.columnIds);
      lines.push(
        ...emitOutliersHelpersPython(),
        '',
        `out_cols = [${outVarNames.map(pyStr).join(', ')}]`,
        'if len(out_cols) == 0:',
        '    out_cols = [c for c in df.columns if pd.api.types.is_numeric_dtype(df[c])]',
        `outlier_method = ${pyStr(outMethod)}`,
        'per_group_out = []',
        'rng = np.random.default_rng(42)',
        'labeled_outlier = False',
        'for gi, cname in enumerate(out_cols):',
        '    vals = pd.to_numeric(df[cname], errors="coerce").dropna().to_numpy(dtype=float)',
        ...(outMethod === 'rout'
          ? [
              `    res_o = _rout_outliers(vals, q_percent=${qPercent})`,
              '    res_o["groupName"] = cname',
              '    per_group_out.append(res_o)',
              '    print(f"ROUT ({cname}, Q=' + String(qPercent) + '%): n={res_o[\'n\']}, robustMean={res_o[\'robustMean\']:.4f}, RSDR={res_o[\'rsdr\']:.4f}, outliers={res_o[\'outlierCount\']} {res_o[\'outlierValues\']}")',
            ]
          : [
              `    res_o = _grubbs_test(vals, alpha=${alpha})`,
              '    res_o["groupName"] = cname',
              '    per_group_out.append(res_o)',
              '    print(f"Grubbs ({cname}, alpha=' + String(alpha) + '): n={res_o[\'n\']}, G={res_o[\'g\']:.4f}, p={res_o[\'pValue\']:.6g}, outliers={res_o[\'outlierCount\']} {res_o[\'outlierValues\']}")',
            ]),
        '    out_set = set(res_o["outlierIndices"])',
        '    inliers = np.array([vals[i] for i in range(len(vals)) if i not in out_set], dtype=float)',
        '    outliers = np.array([vals[i] for i in range(len(vals)) if i in out_set], dtype=float)',
        '    color = PALETTE[gi % len(PALETTE)]',
        '    if len(inliers) > 0:',
        '        ax.scatter(gi + rng.uniform(-0.14, 0.14, size=len(inliers)), inliers, color=color, alpha=0.85, s=18, edgecolors="white", linewidths=0.3, zorder=3)',
        '    if len(outliers) > 0:',
        '        ax.scatter(gi + rng.uniform(-0.08, 0.08, size=len(outliers)), outliers, color="#DC2626", marker="D", s=26, edgecolors="#111114", linewidths=0.5, zorder=6, label="Outlier" if not labeled_outlier else None)',
        '        labeled_outlier = True',
        `parity_summary = {"analysisKind": "outliers", "method": outlier_method, "qPercent": ${outMethod === 'rout' ? qPercent : 'None'}, "alpha": ${outMethod === 'grubbs' ? alpha : 'None'}, "perGroup": per_group_out}`,
        'ax.set_xticks(range(len(out_cols)))',
        `ax.set_xticklabels(${dispList('out_cols')})`,
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if labeled_outlier:',
        '    ax.legend(frameon=False)',
      );
    } else {
      lines.push(
        '',
        'num_cols = [c for c in df.columns if pd.api.types.is_numeric_dtype(df[c])]',
        'if len(num_cols) >= 2 and len(df) > 0:',
        '    ax.scatter(df[num_cols[0]], df[num_cols[1]], color=PALETTE[0], s=18, alpha=0.85)',
        `    ax.set_xlabel(${disp('str(num_cols[0])')})`,
        `    ax.set_ylabel(${disp('str(num_cols[1])')})`,
        'elif len(num_cols) == 1 and len(df) > 0:',
        '    ax.scatter(range(len(df)), df[num_cols[0]], color=PALETTE[0], s=18, alpha=0.85)',
        '    ax.set_xlabel("Observation")',
        `    ax.set_ylabel(${disp('str(num_cols[0])')})`,
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
      );
    }
  } else {
    // Column table: ROC, two-sample tests, one-sample tests, or 1-way ANOVA + Post-hoc
    const colTable = table as ColumnTable;
    const colLabels = scriptColumnLabels(colTable, analysis);
    const findColName = (id: string | undefined, fallbackIdx: number): string => {
      if (id) {
        const idx = colTable.columns.findIndex((c) => c.id === id);
        if (idx >= 0) return colLabels[idx] ?? colTable.columns[idx]!.name;
      }
      return colLabels[fallbackIdx] ?? colTable.columns[fallbackIdx]?.name ?? '';
    };
    const selectColLabels = (columnIds?: readonly string[]): string[] =>
      columnIds && columnIds.length > 0
        ? colTable.columns
            .map((c, idx) => (columnIds.includes(c.id) ? colLabels[idx]! : null))
            .filter((v): v is string => v !== null)
        : uniqueStrings(colLabels);

    if (spec?.kind === 'roc') {
      const seMethod = spec.seMethod ?? 'delong';
      const direction = spec.direction ?? 'higher_is_positive';
      const alpha = spec.alpha ?? 0.05;
      const targets =
        spec.curves && spec.curves.length > 0
          ? spec.curves.map((c) => ({
              name: c.name,
              ctrl: findColName(c.controlColumnId, 0),
              cas: findColName(c.caseColumnId, 1),
            }))
          : [
              {
                name: `${findColName(spec.caseColumnId, 1)} vs ${findColName(spec.controlColumnId, 0)}`,
                ctrl: findColName(spec.controlColumnId, 0),
                cas: findColName(spec.caseColumnId, 1),
              },
            ];

      lines.push(
        ...emitDeLongRocHelperPython(),
        '',
        `roc_targets = [${targets.map((t) => `(${pyStr(t.name)}, ${pyStr(t.ctrl)}, ${pyStr(t.cas)})`).join(', ')}]`,
        'roc_curves_out = []',
        'roc_dl_list = []',
        'for idx, (cname, ctrl_name, case_name) in enumerate(roc_targets):',
        '    ctrl_vals = df[df["group"] == ctrl_name]["value"].to_numpy(dtype=float)',
        '    case_vals = df[df["group"] == case_name]["value"].to_numpy(dtype=float)',
        '    if len(ctrl_vals) == 0 or len(case_vals) == 0:',
        '        continue',
        `    dl = _delong_roc_auc_se(ctrl_vals, case_vals, direction=${pyStr(direction)}, se_method=${pyStr(seMethod)}, alpha=${alpha})`,
        '    roc_dl_list.append(dl)',
        '    roc_curves_out.append({"name": cname, "auc": dl["auc"], "se": dl["se"], "ciLower": dl["ciLower"], "ciUpper": dl["ciUpper"]})',
        `    print(f"ROC ({cname}): AUC = {dl['auc']:.4f}, DeLong SE = {dl['se']:.4f}, ${formatCiPctPy(alpha)}% CI = [{dl['ciLower']:.4f}, {dl['ciUpper']:.4f}]")`,
        `    ax.plot(dl["fpr"], dl["tpr"], color=PALETTE[idx % len(PALETTE)], linewidth=1.5, label=f"{${disp('cname')}} (AUC={dl['auc']:.3f})")`,
        'roc_cmp_out = None',
        'roc_paired_cmp_out = None',
        'if len(roc_dl_list) >= 2:',
        '    roc_cmp_out = _compare_roc_delong(roc_dl_list[0], roc_dl_list[1], paired=False)',
        '    print(f"2-Curve DeLong comparison (unpaired): diff = {roc_cmp_out[\'aucDiff\']:.4f}, SE = {roc_cmp_out[\'seDiff\']:.4f}, z = {roc_cmp_out[\'z\']:.4f}, p = {roc_cmp_out[\'pValue\']:.6g}")',
        '    if len(roc_dl_list[0]["v10"]) == len(roc_dl_list[1]["v10"]) and len(roc_dl_list[0]["v01"]) == len(roc_dl_list[1]["v01"]):',
        '        roc_paired_cmp_out = _compare_roc_delong(roc_dl_list[0], roc_dl_list[1], paired=True)',
        '        print(f"2-Curve DeLong comparison (paired):   diff = {roc_paired_cmp_out[\'aucDiff\']:.4f}, SE = {roc_paired_cmp_out[\'seDiff\']:.4f}, z = {roc_paired_cmp_out[\'z\']:.4f}, p = {roc_paired_cmp_out[\'pValue\']:.6g}")',
        'ax.plot([0, 1], [0, 1], linestyle="--", color="#9CA3AF", linewidth=0.8)',
        'ax.set_xlim(0, 1)',
        'ax.set_ylim(0, 1.02)',
        'ax.set_xlabel("1 - Specificity (FPR)")',
        'ax.set_ylabel("Sensitivity (TPR)")',
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        'if len(roc_curves_out) > 0:',
        '    ax.legend(frameon=False, loc="lower right")',
        `parity_summary = {"analysisKind": "roc", "seMethod": ${pyStr(seMethod)}, "curves": roc_curves_out, "comparison": roc_cmp_out, "pairedComparison": roc_paired_cmp_out}`,
      );
    } else if (spec?.kind === 'outliers') {
      const outMethod = spec.method ?? 'rout';
      const qPercent = spec.qPercent ?? 1.0;
      const alpha = spec.alpha ?? 0.05;
      const targetGroups = selectColLabels(spec.columnIds);
      lines.push(
        ...emitOutliersHelpersPython(),
        '',
        `out_groups = [${targetGroups.map(pyStr).join(', ')}]`,
        `outlier_method = ${pyStr(outMethod)}`,
        'per_group_out = []',
        'rng = np.random.default_rng(42)',
        'labeled_outlier = False',
        'for gi, g_name in enumerate(out_groups):',
        '    vals = df[df["group"] == g_name]["value"].to_numpy(dtype=float)',
        '    vals = vals[np.isfinite(vals)]',
        ...(outMethod === 'rout'
          ? [
              `    res_o = _rout_outliers(vals, q_percent=${qPercent})`,
              '    res_o["groupName"] = g_name',
              '    per_group_out.append(res_o)',
              `    print(f"ROUT ({g_name}, Q=${qPercent}%): n={res_o['n']}, robustMean={res_o['robustMean']:.4f}, RSDR={res_o['rsdr']:.4f}, outliers={res_o['outlierCount']} {res_o['outlierValues']}")`,
              '    center_y = res_o["robustMean"]',
              '    spread_y = res_o["rsdr"]',
            ]
          : [
              `    res_o = _grubbs_test(vals, alpha=${alpha})`,
              '    res_o["groupName"] = g_name',
              '    per_group_out.append(res_o)',
              `    print(f"Grubbs ({g_name}, alpha=${alpha}): n={res_o['n']}, G={res_o['g']:.4f}, Gcrit={res_o['gCrit']}, p={res_o['pValue']:.6g}, outliers={res_o['outlierCount']} {res_o['outlierValues']}")`,
              '    center_y = res_o["mean"]',
              '    spread_y = res_o["sd"]',
            ]),
        '    out_set = set(res_o["outlierIndices"])',
        '    inliers = np.array([vals[i] for i in range(len(vals)) if i not in out_set], dtype=float)',
        '    outliers = np.array([vals[i] for i in range(len(vals)) if i in out_set], dtype=float)',
        '    color = PALETTE[gi % len(PALETTE)]',
        '    if len(inliers) > 0:',
        '        ax.scatter(gi + rng.uniform(-0.14, 0.14, size=len(inliers)), inliers, color=color, alpha=0.85, s=18, edgecolors="white", linewidths=0.3, zorder=3)',
        '    if len(outliers) > 0:',
        '        ax.scatter(gi + rng.uniform(-0.08, 0.08, size=len(outliers)), outliers, color="#DC2626", marker="D", s=26, edgecolors="#111114", linewidths=0.5, zorder=6, label="Outlier" if not labeled_outlier else None)',
        '        labeled_outlier = True',
        '    if center_y is not None and np.isfinite(center_y):',
        '        ax.hlines(center_y, gi - 0.22, gi + 0.22, color="#111114", linewidth=1.1, zorder=4)',
        '        if spread_y is not None and np.isfinite(spread_y) and spread_y > 0.0:',
        '            ax.errorbar(gi, center_y, yerr=spread_y, color="#111114", elinewidth=0.8, capsize=3, zorder=4)',
        `parity_summary = {"analysisKind": "outliers", "method": outlier_method, "qPercent": ${outMethod === 'rout' ? qPercent : 'None'}, "alpha": ${outMethod === 'grubbs' ? alpha : 'None'}, "perGroup": per_group_out}`,
        'ax.set_xticks(range(len(out_groups)))',
        `ax.set_xticklabels(${dispList('out_groups')})`,
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
        'if labeled_outlier:',
        '    ax.legend(frameon=False)',
      );
    } else {
      const isBeforeAfter = plot?.representation === 'before_after';
      // Connect the pair compared by the linked two-sample test, else the first two columns.
      const beforeAfterPair =
        spec?.kind === 'two_sample_test' ? scriptColumnPair(colTable, spec) : { a: 1, b: 2 };
      lines.push(
        '',
        'groups_data = [df[df["group"] == g]["value"].to_numpy(dtype=float) for g in group_order]',
      );

      if (spec?.kind === 'one_sample_test') {
        const method = spec.method;
        const mu0 = spec.hypotheticalMean;
        const alpha = spec.alpha ?? 0.05;
        const ciPct = formatCiPctPy(alpha);
        const tail = spec.tail ?? 'two_sided';
        const alt = mapTailToPython(tail);
        const cc = spec.continuityCorrection !== false;
        const zh = spec.zeroHandling ?? 'wilcoxon';
        const targetGroups = selectColLabels(spec.columnIds);

        lines.push(
          `os_groups = [${targetGroups.map(pyStr).join(', ')}]`,
          'os_results = []',
          'for g_name in os_groups:',
          '    vals = df[df["group"] == g_name]["value"].to_numpy(dtype=float)',
          '    vals = vals[np.isfinite(vals)]',
          ...(method === 'one_sample_t'
            ? [
                '    if len(vals) >= 2:',
                `        res_os = stats.ttest_1samp(vals, ${mu0}, alternative=${pyStr(alt)})`,
                '        t_stat, p_val = float(res_os.statistic), float(res_os.pvalue)',
                '        df_val = float(len(vals) - 1)',
                '        mean_v = float(np.mean(vals))',
                '        se_v = float(np.std(vals, ddof=1) / np.sqrt(len(vals)))',
                ...(tail === 'greater'
                  ? [
                      `        t_crit = float(stats.t.ppf(1.0 - ${alpha}, df_val))`,
                      '        ci_lo, ci_hi = mean_v - t_crit * se_v, float("inf")',
                    ]
                  : tail === 'less'
                    ? [
                        `        t_crit = float(stats.t.ppf(1.0 - ${alpha}, df_val))`,
                        '        ci_lo, ci_hi = float("-inf"), mean_v + t_crit * se_v',
                      ]
                    : [
                        `        t_crit = float(stats.t.ppf(1.0 - ${alpha} / 2.0, df_val))`,
                        '        ci_lo, ci_hi = mean_v - t_crit * se_v, mean_v + t_crit * se_v',
                      ]),
                `        print(f"One-sample t-test [{g_name} vs ${mu0}]: mean = {mean_v:.4f}, t = {t_stat:.4f}, df = {df_val:.0f}, p = {p_val:.6g}, ${ciPct}% CI = [{ci_lo:.4f}, {ci_hi:.4f}]")`,
                '        os_results.append({"group": g_name, "n": int(len(vals)), "mean": mean_v, "t": t_stat, "df": df_val, "pValue": p_val, "ciLower": ci_lo, "ciUpper": ci_hi})',
              ]
            : [
                '    if len(vals) >= 1:',
                `        diffs = vals - ${mu0}`,
                '        nz = diffs[diffs != 0.0]',
                '        if len(nz) == 0:',
                '            w_plus, p_val = 0.0, 1.0',
                ...(zh === 'pratt'
                  ? [
                      '        else:',
                      `            res_w = stats.wilcoxon(diffs, zero_method="pratt", correction=${cc ? 'True' : 'False'}, alternative=${pyStr(alt)}, method="approx")`,
                      '            ranks_all = stats.rankdata(np.abs(diffs), method="average")',
                      '            w_plus = float(np.sum(ranks_all[diffs > 0.0]))',
                      '            p_val = float(res_w.pvalue)',
                    ]
                  : [
                      '        else:',
                      '            has_ties = len(np.unique(np.abs(nz))) < len(nz)',
                      '            use_exact = (len(nz) == len(diffs)) and (not has_ties) and (len(nz) <= 20)',
                      `            res_w = stats.wilcoxon(diffs, zero_method="wilcox", correction=${cc ? 'True' : 'False'}, alternative=${pyStr(alt)}, method="exact" if use_exact else "approx")`,
                      '            ranks_nz = stats.rankdata(np.abs(nz), method="average")',
                      '            w_plus = float(np.sum(ranks_nz[nz > 0.0]))',
                      '            p_val = float(res_w.pvalue)',
                    ]),
                `        print(f"One-sample Wilcoxon [{g_name} vs ${mu0}]: W+ = {w_plus:.1f}, p = {p_val:.6g}")`,
                '        os_results.append({"group": g_name, "n": int(len(vals)), "median": float(np.median(vals)), "statistic": w_plus, "pValue": p_val})',
              ]),
          `parity_summary = {"analysisKind": "one_sample_test", "method": ${pyStr(method)}, "hypotheticalMean": ${mu0}, "perGroup": os_results}`,
        );
      } else if (spec?.kind === 'two_sample_test') {
        const pair = scriptColumnPair(colTable, spec);
        const tail = spec.tail ?? 'two_sided';
        const alt = mapTailToPython(tail);
        const alpha = spec.alpha ?? 0.05;
        const cc = spec.continuityCorrection !== false;
        const ciLines = (estExpr: string, seExpr: string): string[] =>
          tail === 'greater'
            ? [
                `    t_crit = float(stats.t.ppf(1.0 - ${alpha}, df_val))`,
                `    ci_lo, ci_hi = ${estExpr} - t_crit * ${seExpr}, float("inf")`,
              ]
            : tail === 'less'
              ? [
                  `    t_crit = float(stats.t.ppf(1.0 - ${alpha}, df_val))`,
                  `    ci_lo, ci_hi = float("-inf"), ${estExpr} + t_crit * ${seExpr}`,
                ]
              : [
                  `    t_crit = float(stats.t.ppf(1.0 - ${alpha} / 2.0, df_val))`,
                  `    ci_lo, ci_hi = ${estExpr} - t_crit * ${seExpr}, ${estExpr} + t_crit * ${seExpr}`,
                ];

        if (!('error' in pair)) lines.push(`print(${pyStr(scriptComparison(colTable, spec, pair))})`);
        if ('error' in pair) {
          const reason = `Two-sample comparison not exported: ${pair.error}`;
          lines.push(`print(${pyStr(reason)}, file=sys.stderr)`);
        } else if (spec.method === 'ratio_paired_t') {
          lines.push(
            `g_a = df[df["column_index"] == ${pair.a}][["subject", "value"]]`,
            `g_b = df[df["column_index"] == ${pair.b}][["subject", "value"]]`,
            'paired = pd.merge(g_a, g_b, on="subject", suffixes=("_a", "_b"))',
            'paired = paired[(paired["value_a"] > 0) & (paired["value_b"] > 0)]',
            'if len(paired) >= 2:',
            '    log_diff = np.log(paired["value_b"].to_numpy(dtype=float)) - np.log(paired["value_a"].to_numpy(dtype=float))',
            `    res_t = stats.ttest_1samp(log_diff, 0.0, alternative=${pyStr(alt)})`,
            '    t_stat, p_val, df_val = float(res_t.statistic), float(res_t.pvalue), float(len(log_diff) - 1)',
            '    mean_ld = float(np.mean(log_diff))',
            '    se_ld = float(np.std(log_diff, ddof=1) / np.sqrt(len(log_diff)))',
            ...ciLines('mean_ld', 'se_ld'),
            '    print(f"Ratio paired t-test: geom. mean ratio = {np.exp(mean_ld):.4f}, t = {t_stat:.4f}, df = {df_val:.0f}, p = {p_val:.6g}")',
            '    parity_summary = {"analysisKind": "two_sample_test", "method": "ratio_paired_t", "t": t_stat, "df": df_val, "pValue": p_val, "meanDiff": mean_ld, "ciLower": ci_lo, "ciUpper": ci_hi, "geometricMeanRatio": float(np.exp(mean_ld))}',
          );
        } else if (spec.method === 'paired_t') {
          lines.push(
            `g_a = df[df["column_index"] == ${pair.a}][["subject", "value"]]`,
            `g_b = df[df["column_index"] == ${pair.b}][["subject", "value"]]`,
            'paired = pd.merge(g_a, g_b, on="subject", suffixes=("_a", "_b"))',
            'if len(paired) >= 2:',
            '    va = paired["value_a"].to_numpy(dtype=float)',
            '    vb = paired["value_b"].to_numpy(dtype=float)',
            '    diffs = vb - va',
            `    res_t = stats.ttest_rel(vb, va, alternative=${pyStr(alt)})`,
            '    t_stat, p_val, df_val = float(res_t.statistic), float(res_t.pvalue), float(len(diffs) - 1)',
            '    mean_diff = float(np.mean(diffs))',
            '    se_d = float(np.std(diffs, ddof=1) / np.sqrt(len(diffs)))',
            ...ciLines('mean_diff', 'se_d'),
            '    print(f"Paired t-test: diff = {mean_diff:.4f}, t = {t_stat:.4f}, df = {df_val:.0f}, p = {p_val:.6g}")',
            '    parity_summary = {"analysisKind": "two_sample_test", "method": "paired_t", "t": t_stat, "df": df_val, "pValue": p_val, "meanDiff": mean_diff, "ciLower": ci_lo, "ciUpper": ci_hi}',
          );
        } else if (spec.method === 'wilcoxon_signed_rank') {
          const zh = spec.zeroHandling ?? 'wilcoxon';
          lines.push(
            `g_a = df[df["column_index"] == ${pair.a}][["subject", "value"]]`,
            `g_b = df[df["column_index"] == ${pair.b}][["subject", "value"]]`,
            'paired = pd.merge(g_a, g_b, on="subject", suffixes=("_a", "_b"))',
            'if len(paired) >= 1:',
            '    diffs = paired["value_b"].to_numpy(dtype=float) - paired["value_a"].to_numpy(dtype=float)',
            '    nz = diffs[diffs != 0.0]',
            '    if len(nz) == 0:',
            '        w_plus, p_val = 0.0, 1.0',
            ...(zh === 'pratt'
              ? [
                  '    else:',
                  '        # Pratt (1959) zero-handling: ranks zeros before dropping (matches SigCurve/Prism Pratt mode; differs from default drop-zeros!)',
                  `        res_w = stats.wilcoxon(diffs, zero_method="pratt", correction=${cc ? 'True' : 'False'}, alternative=${pyStr(alt)}, method="approx")`,
                  '        ranks_all = stats.rankdata(np.abs(diffs), method="average")',
                  '        w_plus = float(np.sum(ranks_all[diffs > 0.0]))',
                  '        p_val = float(res_w.pvalue)',
                ]
              : [
                  '    else:',
                  '        has_ties = len(np.unique(np.abs(nz))) < len(nz)',
                  '        use_exact = (len(nz) == len(diffs)) and (not has_ties) and (len(nz) <= 20)',
                  `        res_w = stats.wilcoxon(diffs, zero_method="wilcox", correction=${cc ? 'True' : 'False'}, alternative=${pyStr(alt)}, method="exact" if use_exact else "approx")`,
                  '        ranks_nz = stats.rankdata(np.abs(nz), method="average")',
                  '        w_plus = float(np.sum(ranks_nz[nz > 0.0]))',
                  '        p_val = float(res_w.pvalue)',
                ]),
            `    print(f"Wilcoxon signed-rank (zero_method=${zh}): W+ = {w_plus:.1f}, p = {p_val:.6g}")`,
            `    parity_summary = {"analysisKind": "two_sample_test", "method": "wilcoxon_signed_rank", "zeroHandling": ${pyStr(zh)}, "statistic": w_plus, "pValue": p_val}`,
          );
        } else if (spec.method === 'mann_whitney') {
          lines.push(
            `va = df[df["column_index"] == ${pair.a}]["value"].to_numpy(dtype=float)`,
            `vb = df[df["column_index"] == ${pair.b}]["value"].to_numpy(dtype=float)`,
            'if len(va) >= 1 and len(vb) >= 1:',
            '    comb = np.concatenate([va, vb])',
            '    has_ties = len(np.unique(comb)) < len(comb)',
            '    use_exact = (not has_ties) and len(va) <= 20 and len(vb) <= 20',
            `    res_u = stats.mannwhitneyu(va, vb, alternative=${pyStr(alt)}, use_continuity=${cc ? 'True' : 'False'}, method="exact" if use_exact else "asymptotic")`,
            '    u_stat, p_val = float(res_u.statistic), float(res_u.pvalue)',
            '    print(f"Mann-Whitney U test: U = {u_stat:.1f}, p = {p_val:.6g}")',
            '    parity_summary = {"analysisKind": "two_sample_test", "method": "mann_whitney", "statistic": u_stat, "pValue": p_val}',
          );
        } else if (spec.method === 'student_t') {
          lines.push(
            `va = df[df["column_index"] == ${pair.a}]["value"].to_numpy(dtype=float)`,
            `vb = df[df["column_index"] == ${pair.b}]["value"].to_numpy(dtype=float)`,
            'if len(va) >= 2 and len(vb) >= 2:',
            `    res_t = stats.ttest_ind(va, vb, equal_var=True, alternative=${pyStr(alt)})`,
            '    t_stat, p_val = float(res_t.statistic), float(res_t.pvalue)',
            '    df_val = float(len(va) + len(vb) - 2)',
            '    mean_diff = float(np.mean(va) - np.mean(vb))',
            '    sp2 = ((len(va) - 1) * np.var(va, ddof=1) + (len(vb) - 1) * np.var(vb, ddof=1)) / df_val',
            '    se = float(np.sqrt(sp2 * (1.0 / len(va) + 1.0 / len(vb))))',
            ...ciLines('mean_diff', 'se'),
            '    print(f"Student t-test (equal_var=True): diff = {mean_diff:.4f}, t = {t_stat:.4f}, df = {df_val:.0f}, p = {p_val:.6g}")',
            '    parity_summary = {"analysisKind": "two_sample_test", "method": "student_t", "t": t_stat, "df": df_val, "pValue": p_val, "meanDiff": mean_diff, "ciLower": ci_lo, "ciUpper": ci_hi}',
          );
        } else {
          // welch_t
          lines.push(
            `va = df[df["column_index"] == ${pair.a}]["value"].to_numpy(dtype=float)`,
            `vb = df[df["column_index"] == ${pair.b}]["value"].to_numpy(dtype=float)`,
            'if len(va) >= 2 and len(vb) >= 2:',
            `    res_t = stats.ttest_ind(va, vb, equal_var=False, alternative=${pyStr(alt)})`,
            '    t_stat, p_val = float(res_t.statistic), float(res_t.pvalue)',
            '    v_a, v_b = float(np.var(va, ddof=1) / len(va)), float(np.var(vb, ddof=1) / len(vb))',
            '    se2 = v_a + v_b',
            '    df_val = float((se2 ** 2) / ((v_a ** 2) / (len(va) - 1) + (v_b ** 2) / (len(vb) - 1))) if se2 > 0 else float(len(va) + len(vb) - 2)',
            '    mean_diff = float(np.mean(va) - np.mean(vb))',
            '    se = float(np.sqrt(se2))',
            ...ciLines('mean_diff', 'se'),
            '    print(f"Welch t-test (equal_var=False): diff = {mean_diff:.4f}, t = {t_stat:.4f}, df = {df_val:.3f}, p = {p_val:.6g}")',
            '    parity_summary = {"analysisKind": "two_sample_test", "method": "welch_t", "t": t_stat, "df": df_val, "pValue": p_val, "meanDiff": mean_diff, "ciLower": ci_lo, "ciUpper": ci_hi}',
          );
        }
      } else if (spec?.kind === 'reml_mixed') {
        lines.push(
          'if len(df) > 0 and df["group"].nunique() >= 2:',
          '    try:',
          '        import statsmodels.formula.api as smf',
          '        # Cell-means parameterization (0 + C(group)) matches SigCurve / lme4 REML logLik identically',
          '        reml_fit = smf.mixedlm("value ~ 0 + C(group)", df, groups=df["subject"]).fit(reml=True)',
          '        k_grp = int(df["group"].nunique())',
          '        beta = reml_fit.fe_params.to_numpy(dtype=float)',
          '        cov_b = reml_fit.cov_params().iloc[:k_grp, :k_grp].to_numpy(dtype=float)',
          '        L = np.zeros((k_grp - 1, k_grp), dtype=float)',
          '        for idx_c in range(k_grp - 1):',
          '            L[idx_c, 0] = -1.0; L[idx_c, idx_c + 1] = 1.0',
          '        Lb = L @ beta',
          '        f_val = float(Lb @ np.linalg.solve(L @ cov_b @ L.T, Lb)) / (k_grp - 1)',
          '        var_subj = float(reml_fit.cov_re.iloc[0, 0])',
          '        var_res = float(reml_fit.scale)',
          '        df_num = k_grp - 1',
          '        df_den = max(1.0, float(len(df) - k_grp - (df["subject"].nunique() - 1)))',
          '        p_val = float(stats.f.sf(f_val, df_num, df_den))',
          '        print(f"1-Way RM REML Mixed Model: F({df_num}, {df_den:.1f}) = {f_val:.4f}, p = {p_val:.6g}, varSubject = {var_subj:.4f}, varResidual = {var_res:.4f}, logLik = {reml_fit.llf:.4f}")',
          '        parity_summary = {"analysisKind": "reml_mixed", "design": "one_way_rm", "converged": bool(reml_fit.converged), "f": f_val, "dfNum": int(df_num), "dfDen": df_den, "pValue": p_val, "logLik": float(reml_fit.llf), "varSubject": var_subj, "varResidual": var_res}',
          '    except Exception as exc:',
          '        print(f"1-Way RM REML mixed model skipped: {exc}")',
        );
      } else if (
        spec?.kind === 'one_way_anova' &&
        (spec.method === 'ordinary' || spec.method === 'welch' ||
          spec.method === 'kruskal_wallis' || spec.method === 'rm_one_way')
      ) {
        const { method: postHocMethod, omitted } = scriptPostHoc(spec);
        if (omitted) lines.push(`print(${pyStr(omitted)}, file=sys.stderr)`);
        const postHocFamily = spec.postHoc?.family ?? (postHocMethod === 'dunnett' ? 'vs_control' : 'all_pairs');
        const alpha = spec.alpha ?? 0.05;
        const fdrQ = spec.postHoc?.fdrQ ?? alpha;
        const selectedAnovaCols = selectColLabels(spec.columnIds);
        if (spec.method === 'kruskal_wallis') {
          const ctrlName = spec.postHoc?.controlGroupId
            ? findColName(spec.postHoc.controlGroupId, 0)
            : (selectedAnovaCols[0] ?? '');
          lines.push(
            `kw_cols = [${selectedAnovaCols.map(pyStr).join(', ')}]`,
            'valid_pairs = [(g, df[df["group"] == g]["value"].to_numpy(dtype=float)) for g in kw_cols]',
            'valid_pairs = [(g, v) for g, v in valid_pairs if len(v) > 0]',
            'if len(valid_pairs) >= 2:',
            '    v_names = [g for g, _ in valid_pairs]',
            '    v_arrs = [v for _, v in valid_pairs]',
            '    h_stat, p_val = stats.kruskal(*v_arrs)',
            '    df1 = len(valid_pairs) - 1',
            '    print(f"Kruskal-Wallis H test: H = {h_stat:.4f}, df = {df1}, p = {p_val:.6g}")',
            ...(postHocMethod === 'dunn'
              ? [
                  '    comb = np.concatenate(v_arrs)',
                  '    ranks = stats.rankdata(comb, method="average")',
                  '    _, counts_t = np.unique(comb, return_counts=True)',
                  '    tie_sum = float(np.sum(counts_t.astype(float) ** 3 - counts_t.astype(float)))',
                  '    N_tot = len(comb)',
                  '    base_var = (N_tot * (N_tot + 1.0)) / 12.0 - tie_sum / (12.0 * (N_tot - 1.0))',
                  '    mean_ranks, off = [], 0',
                  '    for v in v_arrs:',
                  '        mean_ranks.append(float(np.mean(ranks[off:off + len(v)]))); off += len(v)',
                  `    ctrl_name = ${pyStr(ctrlName)}`,
                  '    ctrl_idx = v_names.index(ctrl_name) if ctrl_name in v_names else 0',
                  postHocFamily === 'vs_control'
                    ? '    pairs_ij = [(i, ctrl_idx) for i in range(len(v_arrs)) if i != ctrl_idx]'
                    : '    pairs_ij = [(i, j) for i in range(len(v_arrs)) for j in range(i + 1, len(v_arrs))]',
                  '    m_cmp = len(pairs_ij)',
                  '    posthoc_out = []',
                  '    for i, j in pairs_ij:',
                  '        diff_r = mean_ranks[i] - mean_ranks[j]',
                  '        se_r = float(np.sqrt(max(0.0, base_var * (1.0 / len(v_arrs[i]) + 1.0 / len(v_arrs[j])))))',
                  '        z_r = diff_r / se_r if se_r > 0 else 0.0',
                  '        raw_p = float(min(1.0, 2.0 * stats.norm.sf(abs(z_r))))',
                  '        adj_p = float(min(1.0, m_cmp * raw_p))',
                  '        posthoc_out.append({"groupA": v_names[i], "groupB": v_names[j], "meanDiff": diff_r, "statistic": z_r, "rawPValue": raw_p, "adjustedPValue": adj_p})',
                  '    parity_summary = {"analysisKind": "one_way_anova", "method": "kruskal_wallis", "statistic": float(h_stat), "df1": int(df1), "pValue": float(p_val), "postHocMethod": "dunn", "postHoc": posthoc_out}',
                ]
              : [
                  '    parity_summary = {"analysisKind": "one_way_anova", "method": "kruskal_wallis", "statistic": float(h_stat), "df1": int(df1), "pValue": float(p_val)}',
                ]),
          );
        } else if (spec.method === 'welch') {
          lines.push(
            `welch_cols = [${selectedAnovaCols.map(pyStr).join(', ')}]`,
            'valid_pairs = [(g, df[df["group"] == g]["value"].to_numpy(dtype=float)) for g in welch_cols]',
            'valid_pairs = [(g, v) for g, v in valid_pairs if len(v) >= 2]',
            'if len(valid_pairs) >= 2:',
            '    v_names = [g for g, _ in valid_pairs]',
            '    v_arrs = [v for _, v in valid_pairs]',
            '    k_grp = len(v_arrs)',
            '    ns = np.array([len(v) for v in v_arrs], dtype=float)',
            '    means = np.array([np.mean(v) for v in v_arrs], dtype=float)',
            '    vars_ = np.array([np.var(v, ddof=1) for v in v_arrs], dtype=float)',
            '    w_i = ns / vars_',
            '    sum_w = float(np.sum(w_i))',
            '    grand_w = float(np.sum(w_i * means) / sum_w)',
            '    df1 = k_grp - 1',
            '    lam = float(np.sum(((1.0 - w_i / sum_w) ** 2) / (ns - 1.0)))',
            '    f_stat = float((np.sum(w_i * (means - grand_w) ** 2) / df1) / (1.0 + (2.0 * (k_grp - 2.0) / (k_grp * k_grp - 1.0)) * lam))',
            '    df2 = float((k_grp * k_grp - 1.0) / (3.0 * lam))',
            '    p_val = float(stats.f.sf(f_stat, df1, df2))',
            '    print(f"Welch 1-Way ANOVA: W({df1}, {df2:.3f}) = {f_stat:.4f}, p = {p_val:.6g}")',
            ...(postHocMethod === 'games_howell'
              ? [
                  '    posthoc_out = []',
                  '    for i in range(k_grp):',
                  '        for j in range(i + 1, k_grp):',
                  '            diff = float(np.mean(v_arrs[i]) - np.mean(v_arrs[j]))',
                  '            va, vb = float(np.var(v_arrs[i], ddof=1) / len(v_arrs[i])), float(np.var(v_arrs[j], ddof=1) / len(v_arrs[j]))',
                  '            se2 = va + vb',
                  '            df_ij = (se2 ** 2) / ((va ** 2) / (len(v_arrs[i]) - 1) + (vb ** 2) / (len(v_arrs[j]) - 1)) if se2 > 0 else float(len(v_arrs[i]) + len(v_arrs[j]) - 2)',
                  '            q_val = abs(diff) / np.sqrt(0.5 * se2) if se2 > 0 else 0.0',
                  '            adj_p = float(stats.studentized_range.sf(q_val, k_grp, df_ij))',
                  '            posthoc_out.append({"groupA": v_names[i], "groupB": v_names[j], "meanDiff": diff, "statistic": float(q_val), "df": float(df_ij), "adjustedPValue": adj_p})',
                  '    parity_summary = {"analysisKind": "one_way_anova", "method": "welch", "f": f_stat, "df1": int(df1), "df2": df2, "pValue": p_val, "postHocMethod": "games_howell", "postHoc": posthoc_out}',
                ]
              : [
                  '    parity_summary = {"analysisKind": "one_way_anova", "method": "welch", "f": f_stat, "df1": int(df1), "df2": df2, "pValue": p_val}',
                ]),
          );
        } else if (spec.method === 'rm_one_way') {
          const appliedCorr = spec.sphericityCorrection ?? 'geisser_greenhouse';
          const rmCols = selectedAnovaCols;
          if (postHocMethod === 'dunnett') lines.push(...emitDunnettHelperPython());
          const ctrlName = spec.postHoc?.controlGroupId
            ? findColName(spec.postHoc.controlGroupId, 0)
            : (rmCols[0] ?? '');
          lines.push(
            `rm_cols = [${rmCols.map(pyStr).join(', ')}]`,
            `applied_corr = ${pyStr(appliedCorr)}`,
            'wide_rm = df.pivot(index="subject", columns="group", values="value").reindex(columns=rm_cols).dropna()',
            'mat_rm = wide_rm.to_numpy(dtype=float)',
            'n_subj, k_cond = mat_rm.shape',
            'df1 = k_cond - 1',
            'df2 = (n_subj - 1) * (k_cond - 1)',
            'if n_subj >= 2 and k_cond >= 2 and df2 >= 1:',
            '    grand_mean = float(np.mean(mat_rm))',
            '    subj_means = np.mean(mat_rm, axis=1)',
            '    cond_means = np.mean(mat_rm, axis=0)',
            '    ss_cond = float(n_subj * np.sum((cond_means - grand_mean) ** 2))',
            '    ss_subj = float(k_cond * np.sum((subj_means - grand_mean) ** 2))',
            '    resid_rm = mat_rm - subj_means[:, None] - cond_means[None, :] + grand_mean',
            '    ss_err = float(np.sum(resid_rm ** 2))',
            '    ss_tot = ss_cond + ss_subj + ss_err',
            '    ms_cond = ss_cond / df1',
            '    ms_subj = ss_subj / (n_subj - 1)',
            '    ms_err = ss_err / df2',
            '    f_stat = float(ms_cond / ms_err) if ms_err > 0.0 else (0.0 if ss_cond == 0.0 else np.inf)',
            '    # Orthonormal Helmert contrast matrix C ((k-1) x k) & error SSP E for exact GG & Lecoutre (1991) HF sphericity',
            '    q_sp = k_cond - 1',
            '    if q_sp <= 1:',
            '        eps_gg, eps_hf = 1.0, 1.0',
            '    else:',
            '        C_h = np.zeros((q_sp, k_cond), dtype=float)',
            '        for ci in range(q_sp):',
            '            norm_h = float(np.sqrt((ci + 1) * (ci + 2)))',
            '            C_h[ci, :ci + 1] = 1.0 / norm_h',
            '            C_h[ci, ci + 1] = -(ci + 1) / norm_h',
            '        Yc = mat_rm - cond_means[None, :]',
            '        Z_h = Yc @ C_h.T',
            '        E_ssp = Z_h.T @ Z_h',
            '        tr_e = float(np.trace(E_ssp))',
            '        tr2_e = float(np.sum(E_ssp * E_ssp))',
            '        raw_gg = (tr_e * tr_e) / (q_sp * tr2_e) if tr2_e > 0.0 else 1.0',
            '        eps_gg = float(max(1.0 / q_sp, min(1.0, raw_gg)))',
            '        df_err_s = n_subj - 1',
            '        hf_num = (df_err_s + 1) * q_sp * eps_gg - 2.0',
            '        hf_den = q_sp * (df_err_s - q_sp * eps_gg)',
            '        raw_hf = hf_num / hf_den if hf_den > 0.0 else eps_gg',
            '        eps_hf = float(max(eps_gg, min(1.0, raw_hf)))',
            '    p_uncorr = float(stats.f.sf(f_stat, df1, df2)) if np.isfinite(f_stat) else (0.0 if f_stat == np.inf else 1.0)',
            '    p_gg = float(stats.f.sf(f_stat, df1 * eps_gg, df2 * eps_gg)) if np.isfinite(f_stat) else (0.0 if f_stat == np.inf else 1.0)',
            '    p_hf = float(stats.f.sf(f_stat, df1 * eps_hf, df2 * eps_hf)) if np.isfinite(f_stat) else (0.0 if f_stat == np.inf else 1.0)',
            '    active_eps = eps_gg if applied_corr == "geisser_greenhouse" else (eps_hf if applied_corr == "huynh_feldt" else 1.0)',
            '    active_p = p_gg if applied_corr == "geisser_greenhouse" else (p_hf if applied_corr == "huynh_feldt" else p_uncorr)',
            '    print(f"1-Way RM ANOVA (n={n_subj} subjects, k={k_cond}): F({df1 * active_eps:.3f}, {df2 * active_eps:.3f}) = {f_stat:.4f}, p({applied_corr}) = {active_p:.6g}, eps_GG = {eps_gg:.4f}, eps_HF = {eps_hf:.4f}")',
            ...(postHocMethod
              ? [
                  `    ph_method = ${pyStr(postHocMethod)}`,
                  `    ctrl_name = ${pyStr(ctrlName)}`,
                  '    ctrl_idx = rm_cols.index(ctrl_name) if ctrl_name in rm_cols else 0',
                  postHocFamily === 'vs_control'
                    ? '    pairs_ij = [(i, ctrl_idx) for i in range(k_cond) if i != ctrl_idx]'
                    : '    pairs_ij = [(i, j) for i in range(k_cond) for j in range(i + 1, k_cond)]',
                  '    se_rm = float(np.sqrt(ms_err * (2.0 / n_subj)))',
                  '    raw_ps, pair_meta = [], []',
                  '    for i, j in pairs_ij:',
                  '        diff = float(cond_means[i] - cond_means[j])',
                  '        if ph_method == "tukey":',
                  '            q_v = abs(diff) / float(np.sqrt(ms_err / n_subj)) if ms_err > 0.0 else 0.0',
                  '            rp = float(stats.studentized_range.sf(q_v, k_cond, df2))',
                  '            raw_ps.append(rp); pair_meta.append((i, j, diff, float(q_v), rp))',
                  '        else:',
                  '            t_v = diff / se_rm if se_rm > 0.0 else 0.0',
                  '            rp = float(min(1.0, 2.0 * stats.t.sf(abs(t_v), df2)))',
                  '            raw_ps.append(rp); pair_meta.append((i, j, diff, float(t_v), rp))',
                  '    m_cmp = len(raw_ps)',
                  '    adj_ps = list(raw_ps)',
                  ...(postHocMethod === 'dunnett'
                    ? ['    adj_ps = [_dunnett_exact_pvalue(abs(meta[3]), [np.sqrt(0.5)] * m_cmp, df2) for meta in pair_meta]']
                    : []),
                  '    if ph_method == "bonferroni":',
                  '        adj_ps = [float(min(1.0, m_cmp * p)) for p in raw_ps]',
                  '    elif ph_method == "sidak":',
                  '        adj_ps = [float(min(1.0, max(0.0, -np.expm1(m_cmp * np.log1p(-p))))) if p < 1.0 else 1.0 for p in raw_ps]',
                  '    elif ph_method == "holm_sidak":',
                  '        ord_idx = sorted(range(m_cmp), key=lambda idx_: raw_ps[idx_])',
                  '        run_max = 0.0',
                  '        for rank_i, idx_ in enumerate(ord_idx):',
                  '            p = raw_ps[idx_]',
                  '            val = 1.0 if p >= 1.0 else (0.0 if p <= 0.0 else float(min(1.0, -np.expm1((m_cmp - rank_i) * np.log1p(-p)))))',
                  '            run_max = max(run_max, val); adj_ps[idx_] = run_max',
                  '    elif ph_method in ("bh_fdr", "bky_fdr"):',
                  '        ord_idx = sorted(range(m_cmp), key=lambda idx_: raw_ps[idx_])',
                  '        bh = [1.0] * m_cmp; run_min = 1.0',
                  '        for rank_i in range(m_cmp - 1, -1, -1):',
                  '            idx_ = ord_idx[rank_i]',
                  '            run_min = min(run_min, raw_ps[idx_] * m_cmp / (rank_i + 1))',
                  '            bh[idx_] = float(min(1.0, max(0.0, run_min)))',
                  '        if ph_method == "bh_fdr":',
                  '            adj_ps = bh',
                  '        else:',
                  `            q_tgt = ${fdrQ}`,
                  '            q_prime = q_tgt / (1.0 + q_tgt)',
                  '            r1 = max([rank_i + 1 for rank_i, idx_ in enumerate(ord_idx) if raw_ps[idx_] <= ((rank_i + 1) / m_cmp) * q_prime], default=0)',
                  '            m0 = m_cmp - r1',
                  '            adj_ps = [float(min(1.0, bh[idx_] * ((m0 or m_cmp) / m_cmp) * (1.0 + q_tgt))) for idx_ in range(m_cmp)]',
                  '    posthoc_out = [{"groupA": rm_cols[i], "groupB": rm_cols[j], "meanDiff": diff, "statistic": st_v, "rawPValue": rp, "adjustedPValue": adj_ps[idx_]} for idx_, (i, j, diff, st_v, rp) in enumerate(pair_meta)]',
                  '    parity_summary = {',
                  '        "analysisKind": "one_way_anova", "method": "rm_one_way",',
                  '        "f": float(f_stat), "df1": float(df1 * active_eps), "df2": float(df2 * active_eps),',
                  '        "uncorrectedDf1": int(df1), "uncorrectedDf2": int(df2),',
                  '        "pValue": float(active_p), "uncorrectedPValue": float(p_uncorr), "ggPValue": float(p_gg), "hfPValue": float(p_hf),',
                  '        "sphericity": {"epsilonGG": eps_gg, "epsilonHF": eps_hf, "appliedCorrection": applied_corr},',
                  '        "nSubjects": int(n_subj), "ssTreatment": ss_cond, "ssSubject": ss_subj, "ssResidual": ss_err,',
                  '        "etaSquared": float(ss_cond / ss_tot) if ss_tot > 0.0 else 0.0,',
                  '        "partialEtaSquared": float(ss_cond / (ss_cond + ss_err)) if (ss_cond + ss_err) > 0.0 else 0.0,',
                  '        "postHocMethod": ph_method, "postHoc": posthoc_out,',
                  '    }',
                ]
              : [
                  '    parity_summary = {',
                  '        "analysisKind": "one_way_anova",',
                  '        "method": "rm_one_way",',
                  '        "f": float(f_stat),',
                  '        "df1": float(df1 * active_eps),',
                  '        "df2": float(df2 * active_eps),',
                  '        "uncorrectedDf1": int(df1),',
                  '        "uncorrectedDf2": int(df2),',
                  '        "pValue": float(active_p),',
                  '        "uncorrectedPValue": float(p_uncorr),',
                  '        "ggPValue": float(p_gg),',
                  '        "hfPValue": float(p_hf),',
                  '        "sphericity": {"epsilonGG": eps_gg, "epsilonHF": eps_hf, "appliedCorrection": applied_corr},',
                  '        "nSubjects": int(n_subj),',
                  '        "ssTreatment": ss_cond,',
                  '        "ssSubject": ss_subj,',
                  '        "ssResidual": ss_err,',
                  '        "etaSquared": float(ss_cond / ss_tot) if ss_tot > 0.0 else 0.0,',
                  '        "partialEtaSquared": float(ss_cond / (ss_cond + ss_err)) if (ss_cond + ss_err) > 0.0 else 0.0,',
                  '    }',
                ]),
          );
        } else {
          // Ordinary 1-way ANOVA + exact Post-hoc dispatch (Tukey, Dunnett, Games-Howell, Bonferroni, Sidak, Holm-Sidak, BH/BKY FDR)
          if (postHocMethod === 'dunnett') {
            lines.push(...emitDunnettHelperPython());
          }
          const ctrlName = spec.postHoc?.controlGroupId
            ? findColName(spec.postHoc.controlGroupId, 0)
            : (selectedAnovaCols[0] ?? '');
          const effPostHoc = omitted ? undefined : (postHocMethod ?? 'tukey');
          lines.push(
            `aov_cols = [${selectedAnovaCols.map(pyStr).join(', ')}]`,
            'valid_pairs = [(g, df[df["group"] == g]["value"].to_numpy(dtype=float)) for g in aov_cols]',
            'valid_pairs = [(g, v) for g, v in valid_pairs if len(v) > 0]',
            'if len(valid_pairs) >= 2 and sum(len(v) for _, v in valid_pairs) > len(valid_pairs):',
            '    v_names = [g for g, _ in valid_pairs]',
            '    v_arrs = [v for _, v in valid_pairs]',
            '    f_stat, p_val = stats.f_oneway(*v_arrs)',
            '    k_grp = len(v_arrs)',
            '    df1 = k_grp - 1',
            '    df2 = sum(len(v) for v in v_arrs) - k_grp',
            '    ss_within = sum(float(np.sum((v - np.mean(v)) ** 2)) for v in v_arrs)',
            '    mse = ss_within / df2',
            '    print(f"1-Way ANOVA: F({df1}, {df2}) = {f_stat:.4f}, p = {p_val:.6g}")',
            '    posthoc_out = []',
            ...(!effPostHoc
              ? [
                  '    parity_summary = {"analysisKind": "one_way_anova", "method": "ordinary", "f": float(f_stat), "df1": int(df1), "df2": int(df2), "pValue": float(p_val)}',
                ]
              : effPostHoc === 'dunnett'
              ? [
                  `    ctrl_name = ${pyStr(ctrlName)}`,
                  '    ctrl_idx = v_names.index(ctrl_name) if ctrl_name in v_names else 0',
                  '    n_ctrl = len(v_arrs[ctrl_idx])',
                  '    trt_indices = [i for i in range(k_grp) if i != ctrl_idx]',
                  '    lambdas = [np.sqrt(len(v_arrs[i]) / (n_ctrl + len(v_arrs[i]))) for i in trt_indices]',
                  '    for i in trt_indices:',
                  '        diff = float(np.mean(v_arrs[i]) - np.mean(v_arrs[ctrl_idx]))',
                  '        se = float(np.sqrt(mse * (1.0 / len(v_arrs[i]) + 1.0 / n_ctrl)))',
                  '        t_val = diff / se if se > 0 else (0.0 if diff == 0 else np.sign(diff) * np.inf)',
                  '        adj_p = _dunnett_exact_pvalue(abs(t_val), lambdas, df2) if np.isfinite(t_val) else (1.0 if diff == 0 else 0.0)',
                  '        posthoc_out.append({"groupA": v_names[i], "groupB": v_names[ctrl_idx], "meanDiff": diff, "statistic": float(t_val), "adjustedPValue": adj_p})',
                  '        print(f"  Dunnett {v_names[i]} vs {v_names[ctrl_idx]}: diff = {diff:.4f}, t = {t_val:.4f}, adj.p = {adj_p:.6g}")',
                  '    parity_summary = {"analysisKind": "one_way_anova", "method": "ordinary", "f": float(f_stat), "df1": int(df1), "df2": int(df2), "pValue": float(p_val), "postHocMethod": "dunnett", "postHoc": posthoc_out}',
                ]
              : effPostHoc === 'tukey'
                ? [
                    '    if all(len(v) >= 2 for v in v_arrs):',
                    '        tk = stats.tukey_hsd(*v_arrs)',
                    '        for i in range(k_grp):',
                    '            for j in range(i + 1, k_grp):',
                    '                diff = float(np.mean(v_arrs[i]) - np.mean(v_arrs[j]))',
                    '                adj_p = float(tk.pvalue[i, j])',
                    '                posthoc_out.append({"groupA": v_names[i], "groupB": v_names[j], "meanDiff": diff, "adjustedPValue": adj_p})',
                    '                print(f"  Tukey HSD {v_names[i]} vs {v_names[j]}: diff = {diff:.4f}, adj.p = {adj_p:.6g}")',
                    `    parity_summary = {"analysisKind": "one_way_anova", "method": "ordinary", "f": float(f_stat), "df1": int(df1), "df2": int(df2), "pValue": float(p_val), "postHocMethod": "tukey", "alpha": ${alpha}, "postHoc": posthoc_out}`,
                  ]
                : effPostHoc === 'games_howell'
                  ? [
                      '    for i in range(k_grp):',
                      '        for j in range(i + 1, k_grp):',
                      '            diff = float(np.mean(v_arrs[i]) - np.mean(v_arrs[j]))',
                      '            va, vb = float(np.var(v_arrs[i], ddof=1) / len(v_arrs[i])), float(np.var(v_arrs[j], ddof=1) / len(v_arrs[j]))',
                      '            se2 = va + vb',
                      '            df_ij = (se2 ** 2) / ((va ** 2) / (len(v_arrs[i]) - 1) + (vb ** 2) / (len(v_arrs[j]) - 1)) if se2 > 0 else float(len(v_arrs[i]) + len(v_arrs[j]) - 2)',
                      '            q_val = abs(diff) / np.sqrt(0.5 * se2) if se2 > 0 else 0.0',
                      '            adj_p = float(stats.studentized_range.sf(q_val, k_grp, df_ij))',
                      '            posthoc_out.append({"groupA": v_names[i], "groupB": v_names[j], "meanDiff": diff, "statistic": float(q_val), "df": float(df_ij), "adjustedPValue": adj_p})',
                      '            print(f"  Games-Howell {v_names[i]} vs {v_names[j]}: diff = {diff:.4f}, q = {q_val:.4f}, adj.p = {adj_p:.6g}")',
                      `    parity_summary = {"analysisKind": "one_way_anova", "method": "ordinary", "f": float(f_stat), "df1": int(df1), "df2": int(df2), "pValue": float(p_val), "postHocMethod": "games_howell", "alpha": ${alpha}, "postHoc": posthoc_out}`,
                    ]
                  : [
                      // Pooled-MSE pairwise t-tests with exact Bonferroni / Sidak / Holm-Sidak / BH-FDR / BKY-FDR adjustment
                      `    ph_method = ${pyStr(effPostHoc)}`,
                      `    ctrl_name = ${pyStr(ctrlName)}`,
                      '    ctrl_idx = v_names.index(ctrl_name) if ctrl_name in v_names else 0',
                      postHocFamily === 'vs_control'
                        ? '    pairs_ij = [(i, ctrl_idx) for i in range(k_grp) if i != ctrl_idx]'
                        : '    pairs_ij = [(i, j) for i in range(k_grp) for j in range(i + 1, k_grp)]',
                      '    raw_ps, pair_meta = [], []',
                      '    for i, j in pairs_ij:',
                      '        diff = float(np.mean(v_arrs[i]) - np.mean(v_arrs[j]))',
                      '        se = float(np.sqrt(mse * (1.0 / len(v_arrs[i]) + 1.0 / len(v_arrs[j]))))',
                      '        t_val = diff / se if se > 0 else (0.0 if diff == 0 else float(np.sign(diff) * np.inf))',
                      '        rp = float(min(1.0, 2.0 * stats.t.sf(abs(t_val), df2))) if np.isfinite(t_val) else (1.0 if diff == 0 else 0.0)',
                      '        raw_ps.append(rp); pair_meta.append((i, j, diff, t_val, rp))',
                      '    m_cmp = len(raw_ps)',
                      '    adj_ps = [1.0] * m_cmp',
                      '    if ph_method == "bonferroni":',
                      '        adj_ps = [float(min(1.0, m_cmp * p)) for p in raw_ps]',
                      '    elif ph_method == "sidak":',
                      '        adj_ps = [float(min(1.0, max(0.0, -np.expm1(m_cmp * np.log1p(-p))))) if p < 1.0 else 1.0 for p in raw_ps]',
                      '    elif ph_method == "holm_sidak":',
                      '        ord_idx = sorted(range(m_cmp), key=lambda idx_: raw_ps[idx_])',
                      '        run_max = 0.0',
                      '        for rank_i, idx_ in enumerate(ord_idx):',
                      '            p = raw_ps[idx_]',
                      '            val = 1.0 if p >= 1.0 else (0.0 if p <= 0.0 else float(min(1.0, -np.expm1((m_cmp - rank_i) * np.log1p(-p)))))',
                      '            run_max = max(run_max, val); adj_ps[idx_] = run_max',
                      '    elif ph_method in ("bh_fdr", "bky_fdr"):',
                      '        ord_idx = sorted(range(m_cmp), key=lambda idx_: raw_ps[idx_])',
                      '        bh = [1.0] * m_cmp; run_min = 1.0',
                      '        for rank_i in range(m_cmp - 1, -1, -1):',
                      '            idx_ = ord_idx[rank_i]',
                      '            run_min = min(run_min, raw_ps[idx_] * m_cmp / (rank_i + 1))',
                      '            bh[idx_] = float(min(1.0, max(0.0, run_min)))',
                      '        if ph_method == "bh_fdr":',
                      '            adj_ps = bh',
                      '        else:',
                      `            q_tgt = ${fdrQ}`,
                      '            q_prime = q_tgt / (1.0 + q_tgt)',
                      '            r1 = max([rank_i + 1 for rank_i, idx_ in enumerate(ord_idx) if raw_ps[idx_] <= ((rank_i + 1) / m_cmp) * q_prime], default=0)',
                      '            m0 = m_cmp - r1',
                      '            adj_ps = [float(min(1.0, bh[idx_] * ((m0 or m_cmp) / m_cmp) * (1.0 + q_tgt))) for idx_ in range(m_cmp)]',
                      '    for idx_, (i, j, diff, t_val, rp) in enumerate(pair_meta):',
                      '        posthoc_out.append({"groupA": v_names[i], "groupB": v_names[j], "meanDiff": diff, "statistic": float(t_val), "rawPValue": rp, "adjustedPValue": adj_ps[idx_]})',
                      '        print(f"  {ph_method} {v_names[i]} vs {v_names[j]}: diff = {diff:.4f}, t = {t_val:.4f}, adj.p = {adj_ps[idx_]:.6g}")',
                      `    parity_summary = {"analysisKind": "one_way_anova", "method": "ordinary", "f": float(f_stat), "df1": int(df1), "df2": int(df2), "pValue": float(p_val), "postHocMethod": ph_method, "alpha": ${alpha}, "postHoc": posthoc_out}`,
                    ]),
          );
        }
      } else {
        lines.push(spec
          ? 'print("This column analysis is not supported by the Python exporter. Plot only.", file=sys.stderr)'
          : 'print("No analysis exported for this column table. Plot only.", file=sys.stderr)');
      }

      lines.push(
        '',
        ...(isBeforeAfter
          ? [
              ...('error' in beforeAfterPair
                ? []
                : [
                    `pair_xi = [${beforeAfterPair.a - 1}, ${beforeAfterPair.b - 1}]`,
                    'if len(group_order) > max(pair_xi):',
                    '    pair_a, pair_b = [df[df["group"] == group_order[xi]][["subject", "value"]] for xi in pair_xi]',
                    '    for _, pr in pd.merge(pair_a, pair_b, on="subject", suffixes=("_a", "_b")).iterrows():',
                    '        ax.plot(pair_xi, [pr["value_a"], pr["value_b"]], color="#9CA3AF", linewidth=0.8, alpha=0.75, zorder=2)',
                  ]),
              'for gi, g_name in enumerate(group_order):',
              '    vals = groups_data[gi]',
              '    color = PALETTE[gi % len(PALETTE)]',
              '    ax.scatter(np.full(len(vals), gi), vals, color=color, alpha=0.9, s=22, edgecolors="white", linewidths=0.4, zorder=4)',
            ]
          : [
              'rng = np.random.default_rng(42)',
              'for gi, g_name in enumerate(group_order):',
              '    vals = groups_data[gi]',
              '    color = PALETTE[gi % len(PALETTE)]',
              '    jitter = rng.uniform(-0.16, 0.16, size=len(vals))',
              '    ax.scatter(gi + jitter, vals, color=color, alpha=0.85, s=16, edgecolors="white", linewidths=0.3)',
              '    if len(vals) > 0:',
              '        ax.hlines(np.mean(vals), gi - 0.22, gi + 0.22, color="#111114", linewidth=1.0)',
              '    if len(vals) > 1:',
              '        ax.errorbar(gi, np.mean(vals), yerr=np.std(vals, ddof=1), color="#111114", elinewidth=0.75, capsize=3)',
            ]),
        '',
        'ax.set_xticks(range(len(group_order)))',
        `ax.set_xticklabels(${dispList('group_order')})`,
        `ax.set_title(${pyLabelStr(title)}, fontweight="bold")`,
        `ax.set_xlabel(${pyLabelStr(xLabel)})`,
        `ax.set_ylabel(${pyLabelStr(yLabel)})`,
      );
    }
  }

  lines.push(
    '',
    'fig.tight_layout()',
    `out_path = sys.argv[1] if len(sys.argv) >= 2 else ${pyStr(defaultOutFile)}`,
    'fig.savefig(out_path)',
    'print(f"Saved figure to {out_path} ({WIDTH_MM} x {HEIGHT_MM} mm)")',
    'print(f"Versions: Python {sys.version.split()[0]}, numpy {np.__version__}, pandas {pd.__version__}, scipy {scipy.__version__}, matplotlib {matplotlib.__version__}")',
    '',
    '# --- SigCurve Parity Summary ---',
    'def _clean_json(obj):',
    '    if isinstance(obj, dict):',
    '        return {str(k): _clean_json(v) for k, v in obj.items()}',
    '    if isinstance(obj, (list, tuple)):',
    '        return [_clean_json(v) for v in obj]',
    '    if isinstance(obj, (np.bool_, bool)):',
    '        return bool(obj)',
    '    if isinstance(obj, (np.floating, float)):',
    '        return float(obj) if np.isfinite(obj) else None',
    '    if isinstance(obj, (np.integer, int)):',
    '        return int(obj)',
    '    return obj',
    '',
    'if parity_summary:',
    '    print("SIGCURVE_PARITY_JSON: " + json.dumps(_clean_json(parity_summary), allow_nan=False))',
  );
  return lines;
}

/**
 * Compile a `SigCurveWorkspace` into a standalone reproducible Python script.
 */
export function ejectToPythonScript(
  workspace: SigCurveWorkspace,
  options: EjectPythonOptions = {},
): string {
  const { table: source, plot, analysis, relevantAnalyses, input } = resolveScriptSource(workspace, options);
  const table = withDistinctLevels(source);
  const pal = getPalette(plot?.palette ?? 'okabe_ito');
  const activeExclusions = table.exclusions.filter((e) => e.active);
  const annSummary = summarizeCellAnnotations(table);
  const censSubCount =
    typeof table.metadata?.censoredSubstitutedCount === 'number'
      ? table.metadata.censoredSubstitutedCount
      : 0;
  const censCommentLines: string[] = [];
  if (censSubCount > 0) {
    const leftRule = typeof table.metadata?.censoredLeftRule === 'string' ? table.metadata.censoredLeftRule : 'exclude';
    const rightRule = typeof table.metadata?.censoredRightRule === 'string' ? table.metadata.censoredRightRule : 'exclude';
    censCommentLines.push(
      `# Censored values substituted prior to analysis (${censSubCount} cell(s); left=${pyComment(leftRule)}, right=${pyComment(rightRule)}).`,
    );
  }
  if (annSummary.total > 0) {
    const sampleStr = annSummary.samples.length > 0 ? ` (${annSummary.samples.map(pyComment).join(', ')})` : '';
    censCommentLines.push(
      `# Preserved censored/non-numeric annotations omitted from numeric stats: ${annSummary.total}${sampleStr}`,
    );
  }
  const isGroupedNonSummary =
    table.kind === 'grouped' && (!table.subcolumnFormat || table.subcolumnFormat === 'replicates');
  const needsStatsmodels = isGroupedNonSummary || analysis?.spec.kind === 'reml_mixed';
  const pipPackages =
    table.kind === 'survival'
      ? ['numpy', 'pandas', 'scipy', 'matplotlib', 'lifelines']
      : needsStatsmodels
        ? ['numpy', 'pandas', 'scipy', 'matplotlib', 'statsmodels']
        : ['numpy', 'pandas', 'scipy', 'matplotlib'];

  const needsIntegrateSpecial =
    table.kind === 'contingency' ||
    (analysis?.spec.kind === 'one_way_anova' && analysis.spec.postHoc?.method === 'dunnett');

  const dataDigestShort = computeRawDataSha256(workspace).slice(0, 12);
  const header: string[] = [
    '#!/usr/bin/env python3',
    '# =============================================================================',
    `# SigCurve Reproducible Python Script — ${pyComment(workspace.name)}`,
    `# Engine: SigCurve v${SIGCURVE_ENGINE_VERSION} | Canonical Table Digest: ${dataDigestShort}`,
    `# Table: ${pyComment(table.name)} (${table.kind})`,
    ...(input ? [`# Transformed from: ${pyComment(input.name)}`] : []),
    ...(analysis ? [`# Analysis: ${pyComment(analysis.name)} (${analysis.spec.kind})`] : []),
    `# Palette: ${pyComment(pal.name)} | Physical Size: ${plot?.widthMm ?? 89} x ${plot?.heightMm ?? 65} mm`,
    `# pip install ${pipPackages.join(' ')}`,
    `# Run: python3 analysis.py [${pyComment(options.defaultOutputFile ?? 'sigcurve_figure.svg')}]`,
    ...(activeExclusions.length > 0
      ? [`# Non-destructive exclusions (${activeExclusions.length}) documented and filtered cleanly.`]
      : ['# Active exclusions: none']),
    ...censCommentLines,
    '# =============================================================================',
    ...buildMethodProvenanceHeaderPython(workspace, relevantAnalyses),
    '',
    'import json',
    'import sys',
    'import numpy as np',
    'import pandas as pd',
    'import scipy',
    needsIntegrateSpecial
      ? 'from scipy import integrate, optimize, special, stats'
      : 'from scipy import optimize, stats',
    'import matplotlib',
    'matplotlib.use("Agg")',
    'import matplotlib.pyplot as plt',
    '',
    '# Group names may hold characters the output encoding lacks (e.g. Greek on Windows)',
    'if hasattr(sys.stdout, "reconfigure"):',
    '    sys.stdout.reconfigure(errors="backslashreplace")',
    '',
  ];

  const dataBlock = buildInlineDataPython(table, analysis);
  const analysisPlotBlock = buildAnalysisAndPlotPython(
    table,
    analysis,
    plot,
    pal.colors,
    options.defaultOutputFile ?? 'sigcurve_figure.svg',
  );

  return [...header, ...dataBlock, ...analysisPlotBlock, ''].join('\n');
}
