/**
 * Contextual Methodological Guardrails & Diagnostic Badge Engine.
 *
 * Inspects tables, analyses, results, and plots in a SigCurveWorkspace and emits
 * actionable, citation-backed GuardrailDiagnostics with 1-click quick-fix payloads:
 *  - Weissgerber small-n bar-only chart guard (`n <= 20` -> `points_mean_sd`)
 *  - SEM vs SD error-bar caution
 *  - Suspected pseudoreplication -> Nested table + SuperPlot recommendation
 *  - Normality (Shapiro-Wilk / D'Agostino / AD) & Homoscedasticity (BF / Levene / Bartlett / F-test) guards
 *  - Unbounded nonlinear profile-likelihood CI, collinearity (|r| > 0.99), & ambiguous fits
 *  - Singular REML / Nested boundary variance detection
 *  - ROUT / Grubbs outlier detection & active non-destructive exclusion audit trail
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  countActiveExclusions,
  getEffectiveCellValue,
  getEffectiveNumericValues,
  getSummarySubcolumnLayout,
  isSummarySubcolumnFormat,
  summarizeCellAnnotations,
  type AnalysisNode,
  type AnalysisResult,
  type AssumptionsAnalysisResult,
  type ColumnTable,
  type DataTable,
  type GuardrailDiagnostic,
  type NestedModelResult,
  type NonlinearRegressionResult,
  type OneWayAnovaResult,
  type OutliersAnalysisResult,
  type PlotSpec,
  type RemlMixedResult,
  type SigCurveWorkspace,
  type TwoSampleTestResult,
} from '../schema/index.js';
import {
  bartlettTest,
  brownForsytheTest,
  dagostinoPearson,
  leveneTest,
  shapiroWilk,
} from '../stats/assumptions.js';
import { validateLogConcentrationX } from '../nlreg/equations.js';

export interface EvaluateGuardrailsInput {
  readonly workspace: SigCurveWorkspace;
  readonly resolvedTables: Readonly<Record<string, DataTable>>;
  readonly results: Readonly<Record<string, AnalysisResult>>;
}

function getGroupSampleSizes(table: DataTable): number[] {
  switch (table.kind) {
    case 'column':
      return table.columns.map((c) => getEffectiveNumericValues(table, c.id, 0).length);
    case 'grouped': {
      const counts: number[] = [];
      const isSummary = isSummarySubcolumnFormat(table);
      const nRows = Math.max(
        table.rowLabels.length,
        ...table.groups.flatMap((g) => g.subcolumns.map((sc) => sc.length)),
      );
      for (const g of table.groups) {
        if (isSummary) {
          const layout = getSummarySubcolumnLayout(table.subcolumnFormat, g.subcolumns.length);
          for (let r = 0; r < nRows; r++) {
            const meanVal = getEffectiveCellValue(table, { columnId: g.id, subcolumnIndex: 0, rowIndex: r });
            if (typeof meanVal !== 'number' || !Number.isFinite(meanVal)) continue;
            const rawN =
              g.subcolumns.length > layout.nIndex
                ? getEffectiveCellValue(table, { columnId: g.id, subcolumnIndex: layout.nIndex, rowIndex: r })
                : null;
            if (typeof rawN === 'number' && (!Number.isFinite(rawN) || rawN <= 0)) continue;
            counts.push(typeof rawN === 'number' && rawN > 0 ? rawN : 1);
          }
        } else {
          for (let r = 0; r < nRows; r++) {
            let cellN = 0;
            for (let sub = 0; sub < g.subcolumns.length; sub++) {
              const v = getEffectiveCellValue(table, { columnId: g.id, subcolumnIndex: sub, rowIndex: r });
              if (typeof v === 'number' && Number.isFinite(v)) cellN++;
            }
            if (cellN > 0) counts.push(cellN);
          }
        }
      }
      return counts;
    }
    case 'nested':
      return table.groups.map((g) => g.replicates.length);
    case 'xy': {
      const counts: number[] = [];
      const isSummary = isSummarySubcolumnFormat(table);
      for (const s of table.series) {
        if (isSummary) {
          const layout = getSummarySubcolumnLayout(table.subcolumnFormat, s.subcolumns.length);
          for (let r = 0; r < table.xValues.length; r++) {
            const xVal = getEffectiveCellValue(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
            if (typeof xVal !== 'number' || !Number.isFinite(xVal)) continue;
            const meanVal = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r });
            if (typeof meanVal !== 'number' || !Number.isFinite(meanVal)) continue;
            const rawN =
              s.subcolumns.length > layout.nIndex
                ? getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: layout.nIndex, rowIndex: r })
                : null;
            if (typeof rawN === 'number' && (!Number.isFinite(rawN) || rawN <= 0)) continue;
            counts.push(typeof rawN === 'number' && rawN > 0 ? rawN : 1);
          }
        } else {
          let total = 0;
          for (let r = 0; r < table.xValues.length; r++) {
            const xVal = getEffectiveCellValue(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
            if (typeof xVal !== 'number' || !Number.isFinite(xVal)) continue;
            for (let sub = 0; sub < s.subcolumns.length; sub++) {
              const v = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: sub, rowIndex: r });
              if (typeof v === 'number' && Number.isFinite(v)) total++;
            }
          }
          counts.push(total);
        }
      }
      return counts;
    }
    default:
      return [];
  }
}

/**
 * Heuristic detector for suspected pseudoreplication in flat Column tables:
 * triggers when (a) metadata/notes signal pooled cells/technical replicates/plates,
 * OR (b) columns with n >= 30 exhibit genuine sequential block clustering (F > 6)
 * not explained by simple monotonic sorting of an independent numeric table.
 */
function isMonotonicallySortedContinuous(vals: readonly number[]): boolean {
  if (vals.length < 12) return false;
  let inc = 0;
  let dec = 0;
  const distinct = new Set<number>();
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i]!;
    if (distinct.size < 16) distinct.add(v);
    if (i > 0) {
      const prev = vals[i - 1]!;
      if (v > prev) inc++;
      else if (v < prev) dec++;
    }
  }
  const minDistinctForSorted = Math.min(12, Math.floor(vals.length / 3));
  if (distinct.size < minDistinctForSorted) return false;
  const strictChanges = inc + dec;
  if (strictChanges === 0) return false;
  return Math.max(inc, dec) / strictChanges >= 0.95;
}

function detectSuspectedPseudoreplication(table: ColumnTable): {
  suspected: boolean;
  reason: string;
} {
  if (table.columns.length < 2) return { suspected: false, reason: '' };

  const meta = table.metadata ?? {};
  const plateCount = typeof meta.plateCount === 'number' ? meta.plateCount : 0;
  const bioReplicates = typeof meta.bioReplicates === 'number' ? meta.bioReplicates : 0;
  const techPerBio = typeof meta.technicalReplicates === 'number' ? meta.technicalReplicates : 0;

  if (plateCount > 1 || (bioReplicates >= 2 && techPerBio >= 2)) {
    return {
      suspected: true,
      reason: `Table metadata indicates hierarchical replicates (${plateCount > 1 ? `${plateCount} plates` : `${bioReplicates} biological × ${techPerBio} technical`}) stored in a flat Column table.`,
    };
  }

  const notesText = `${table.name} ${table.notes ?? ''}`.toLowerCase();
  const groupArrays = table.columns.map((c) => getEffectiveNumericValues(table, c.id, 0));
  const maxN = Math.max(0, ...groupArrays.map((a) => a.length));

  const hierarchicalKeywords =
    /\b(cells?|nuclei|fields?\s+of\s+view|fov|technical\s+replicates?|wells?\s+per|roi|rois|donors?|batches?|superplot)\b/;
  if (maxN >= 20 && hierarchicalKeywords.test(notesText)) {
    return {
      suspected: true,
      reason: `Large flat column counts (up to n = ${maxN}) with cell/FOV/technical-replicate context suggest nested biological replicates.`,
    };
  }

  // Evaluate sequential block clustering per column with n >= 30 (supports unbalanced tables
  // where some groups have n < 30 without firing false positives on independent large-N tables).
  let eligibleCols = 0;
  let clusteredCols = 0;
  let maxClusteredN = 0;

  for (const vals of groupArrays) {
    if (vals.length < 30) continue;
    eligibleCols++;
    if (isMonotonicallySortedContinuous(vals)) continue;

    // Split into 3 equal contiguous blocks and test if between-block variance >> within-block variance
    const k = 3;
    const chunkLen = Math.floor(vals.length / k);
    if (chunkLen < 8) continue;
    let grandSum = 0;
    for (const v of vals) grandSum += v;
    const grandMean = grandSum / vals.length;

    let ssBetween = 0;
    let ssWithin = 0;
    for (let b = 0; b < k; b++) {
      const start = b * chunkLen;
      const end = b === k - 1 ? vals.length : (b + 1) * chunkLen;
      const nB = end - start;
      let sumB = 0;
      for (let i = start; i < end; i++) sumB += vals[i]!;
      const meanB = sumB / nB;
      ssBetween += nB * (meanB - grandMean) * (meanB - grandMean);
      for (let i = start; i < end; i++) {
        const d = vals[i]! - meanB;
        ssWithin += d * d;
      }
    }
    const msBetween = ssBetween / (k - 1);
    const msWithin = ssWithin / Math.max(1, vals.length - k);
    if (msWithin > 0 && msBetween / msWithin > 6.0) {
      clusteredCols++;
      if (vals.length > maxClusteredN) maxClusteredN = vals.length;
    }
  }

  if (eligibleCols > 0 && clusteredCols >= Math.ceil(eligibleCols / 2)) {
    return {
      suspected: true,
      reason: `Flat Column groups (${clusteredCols}/${eligibleCols} groups with n >= 30, up to n = ${maxClusteredN}) exhibit strong block-level clustering (F > 6 across contiguous blocks), characteristic of pooled biological replicates or imaging fields.`,
    };
  }

  return { suspected: false, reason: '' };
}

function extractInlineGroupArrays(
  table: DataTable,
  columnIds?: readonly string[],
): Array<{ groupId: string; groupName: string; values: number[] }> {
  const filter = columnIds && columnIds.length > 0 ? new Set(columnIds) : null;
  switch (table.kind) {
    case 'column':
      return table.columns
        .filter((c) => !filter || filter.has(c.id))
        .map((c) => ({
          groupId: c.id,
          groupName: c.name,
          values: getEffectiveNumericValues(table, c.id, 0),
        }));
    case 'grouped':
      if (isSummarySubcolumnFormat(table)) return [];
      return table.groups
        .filter((g) => !filter || filter.has(g.id))
        .map((g) => {
          const vals: number[] = [];
          for (let sub = 0; sub < g.subcolumns.length; sub++) {
            vals.push(...getEffectiveNumericValues(table, g.id, sub));
          }
          return { groupId: g.id, groupName: g.name, values: vals };
        });
    case 'nested':
      return table.groups
        .filter((g) => !filter || filter.has(g.id))
        .map((g) => {
          const vals: number[] = [];
          for (let r = 0; r < g.replicates.length; r++) {
            vals.push(...getEffectiveNumericValues(table, g.id, r));
          }
          return { groupId: g.id, groupName: g.name, values: vals };
        });
    case 'multiple_variables':
      return table.columns
        .filter((c) => c.kind === 'numeric' && (!filter || filter.has(c.id)))
        .map((c) => ({
          groupId: c.id,
          groupName: c.name,
          values: getEffectiveNumericValues(table, c.id, 0),
        }));
    default:
      return [];
  }
}

function computeInlineAnovaAssumptions(
  table: DataTable,
  columnIds: readonly string[] | undefined,
  alpha: number,
): AssumptionsAnalysisResult | undefined {
  const groups = extractInlineGroupArrays(table, columnIds);
  if (groups.length < 2) return undefined;

  const perGroup = groups.map((g) => {
    const n = g.values.length;
    const entry: AssumptionsAnalysisResult['perGroup'][number] = {
      groupId: g.groupId,
      groupName: g.groupName,
      n,
      qqPoints: [],
    };
    if (n >= 3 && n <= 5000) {
      entry.shapiroWilk = shapiroWilk(g.values, alpha);
    }
    if (n >= 8) {
      const dp = dagostinoPearson(g.values, alpha);
      entry.dagostinoPearson = {
        k2: dp.k2,
        pValue: dp.pValue,
        passed: dp.passed,
      };
    }
    return entry;
  });

  const nonEmpty = groups.filter((g) => g.values.length >= 2).map((g) => g.values);
  let homoscedasticity: AssumptionsAnalysisResult['homoscedasticity'];
  if (nonEmpty.length >= 2) {
    const allNormal = perGroup.every(
      (g) =>
        (!g.shapiroWilk || g.shapiroWilk.passed) &&
        (!g.dagostinoPearson || g.dagostinoPearson.passed),
    );
    homoscedasticity = {
      brownForsythe: brownForsytheTest(nonEmpty, alpha),
      levene: leveneTest(nonEmpty, 'mean', alpha),
      ...(allNormal ? { bartlett: bartlettTest(nonEmpty, alpha) } : {}),
    };
  }

  return {
    kind: 'assumptions',
    alpha,
    perGroup,
    homoscedasticity,
  };
}

function findAssumptionsForSource(
  sourceId: string,
  analyses: readonly AnalysisNode[],
  results: Readonly<Record<string, AnalysisResult>>,
): AssumptionsAnalysisResult | undefined {
  for (const node of analyses) {
    if (!node.enabled || node.sourceId !== sourceId) continue;
    const res = results[node.id];
    if (res && res.kind === 'assumptions') {
      return res;
    }
  }
  return undefined;
}

function suggestSimplerEquation(equationId: string): { nextId: string; label: string } | null {
  switch (equationId) {
    case 'asymmetric_5pl':
      return { nextId: 'log_agonist_4pl', label: 'Switch to 4PL (S = 1)' };
    case 'log_agonist_4pl':
      return { nextId: 'log_agonist_3pl', label: 'Switch to 3PL (HillSlope = +1)' };
    case 'log_inhibitor_4pl':
      return { nextId: 'log_inhibitor_3pl', label: 'Switch to 3PL (HillSlope = -1)' };
    case 'two_phase_decay':
      return { nextId: 'one_phase_decay', label: 'Switch to One-Phase Decay' };
    case 'two_phase_association':
      return { nextId: 'one_phase_association', label: 'Switch to One-Phase Association' };
    case 'two_site_specific':
      return { nextId: 'one_site_specific', label: 'Switch to One-Site Specific Binding' };
    case 'cubic':
      return { nextId: 'quadratic', label: 'Switch to Quadratic Polynomial' };
    default:
      return null;
  }
}

/**
 * Evaluate all contextual methodological guardrails across tables, analyses, and plots.
 */
export function evaluateGuardrails(input: EvaluateGuardrailsInput): GuardrailDiagnostic[] {
  const { workspace, resolvedTables, results } = input;
  const diagnostics: GuardrailDiagnostic[] = [];
  let seq = 0;
  const nextId = (prefix: string) => `diag-${prefix}-${++seq}`;

  // --------------------------------------------------------------------------
  // 1. Table-Level Guardrails (Exclusions Audit & Suspected Pseudoreplication)
  // --------------------------------------------------------------------------
  for (const table of workspace.tables) {
    const activeCount = countActiveExclusions(table);
    if (activeCount > 0) {
      let manual = 0;
      let rout = 0;
      let grubbs = 0;
      for (const ex of table.exclusions) {
        if (!ex.active) continue;
        if (ex.source === 'manual') manual++;
        else if (ex.source === 'rout') rout++;
        else if (ex.source === 'grubbs') grubbs++;
      }
      const parts: string[] = [];
      if (rout > 0) parts.push(`${rout} ROUT`);
      if (grubbs > 0) parts.push(`${grubbs} Grubbs`);
      if (manual > 0) parts.push(`${manual} manual`);

      diagnostics.push({
        id: nextId('excl'),
        code: 'exclusions_active',
        severity: 'info',
        targetType: 'table',
        targetId: table.id,
        title: `${activeCount} non-destructive exclusion${activeCount === 1 ? '' : 's'} active`,
        message: `Table "${table.name}" has ${activeCount} masked cell${activeCount === 1 ? '' : 's'} (${parts.join(', ')}). Raw values remain preserved and will be documented in the Methods paragraph.`,
      });
    }

    const annSummary = summarizeCellAnnotations(table);
    if (annSummary.total > 0) {
      const kindParts: string[] = [];
      if (annSummary.leftCensored > 0) kindParts.push(`${annSummary.leftCensored} left-censored`);
      if (annSummary.rightCensored > 0) kindParts.push(`${annSummary.rightCensored} right-censored`);
      if (annSummary.nonNumeric > 0) kindParts.push(`${annSummary.nonNumeric} non-numeric`);
      const sampleSuffix =
        annSummary.samples.length > 0
          ? ` (e.g., ${annSummary.samples.map((s) => `"${s}"`).join(', ')})`
          : '';
      diagnostics.push({
        id: nextId('cens'),
        code: 'censored_values_present',
        severity: 'info',
        targetType: 'table',
        targetId: table.id,
        title: `${annSummary.total} censored/non-numeric cell${annSummary.total === 1 ? '' : 's'} preserved`,
        message: `Table "${table.name}" contains ${annSummary.total} preserved cell annotation${annSummary.total === 1 ? '' : 's'} (${kindParts.join(', ')})${sampleSuffix}. They are excluded from numeric analyses by default; add a "Handle Censored / BLQ" transform to substitute them explicitly (e.g., LOD/2 or LOD/√2) with Methods disclosure.`,
        citation: 'Hornung & Reed (1990) Appl Occup Environ Hyg 5(1):46–51; FDA Bioanalytical Method Validation Guidance (2018)',
      });
    }

    if (table.kind === 'column') {
      const pseudo = detectSuspectedPseudoreplication(table);
      if (pseudo.suspected) {
        diagnostics.push({
          id: nextId('pseudo'),
          code: 'suspected_pseudoreplication',
          severity: 'warning',
          targetType: 'table',
          targetId: table.id,
          title: 'Suspected pseudoreplication in flat Column table',
          message: `${pseudo.reason} Consider structuring biological replicates in a Nested table with Nested t-test / Nested ANOVA and a SuperPlot.`,
          citation: 'Lord et al. (2020) J Cell Biol 219(6):e202001064; Lazic (2010) BMC Neurosci 11:5',
          quickFix: {
            id: `fix-nested-${table.id}`,
            label: 'Convert to Nested Table + SuperPlot',
            actionType: 'convert_to_nested_superplot',
            payload: { tableId: table.id },
          },
        });
      }
    }
  }

  // --------------------------------------------------------------------------
  // 2. Plot-Level Guardrails (Weissgerber Small-n Bar Chart & SEM Caution)
  // --------------------------------------------------------------------------
  for (const plot of workspace.plots) {
    const sourceTable = resolvedTables[plot.sourceId];
    const groupSizes = sourceTable ? getGroupSampleSizes(sourceTable) : [];
    const positiveSizes = groupSizes.filter((n) => n > 0);
    const maxGroupN = positiveSizes.length > 0 ? Math.max(...positiveSizes) : 0;
    const minGroupN = positiveSizes.length > 0 ? Math.min(...positiveSizes) : 0;

    // Weissgerber bar-only warning on continuous data with n <= 20
    if (
      plot.representation === 'bar_only' &&
      (plot.kind === 'column' || plot.kind === 'grouped') &&
      (positiveSizes.length === 0 || maxGroupN <= 20 || minGroupN <= 20)
    ) {
      const nSummary =
        positiveSizes.length > 0
          ? minGroupN === maxGroupN
            ? `n = ${maxGroupN}`
            : `n = ${minGroupN}–${maxGroupN}`
          : 'small sample sizes';
      diagnostics.push({
        id: nextId('bar'),
        code: 'small_n_bar_hides_points',
        severity: 'warning',
        targetType: 'plot',
        targetId: plot.id,
        title: 'Bar-only chart hides continuous data distribution',
        message: `Plot "${plot.name}" uses bar-only representation for continuous data (${nSummary} <= 20). Many distinct distributions share identical bar heights; overlay individual observations with Mean ± SD.`,
        citation: 'Weissgerber et al. (2015) PLOS Biology 13(4):e1002128',
        quickFix: {
          id: `fix-points-${plot.id}`,
          label: 'Overlay Individual Data Points (Mean ± SD)',
          actionType: 'set_plot_style',
          payload: {
            plotId: plot.id,
            representation: 'points_mean_sd',
            errorBar: 'sd',
          },
        },
      });
    }

    // SEM vs SD caution
    if (
      plot.errorBar === 'sem' ||
      plot.representation === 'points_mean_sem' ||
      plot.representation === 'bar_points_sem'
    ) {
      diagnostics.push({
        id: nextId('sem'),
        code: 'sem_vs_sd_caution',
        severity: 'info',
        targetType: 'plot',
        targetId: plot.id,
        title: 'SEM error bars shown instead of SD',
        message: `Plot "${plot.name}" displays SEM, which quantifies precision of the mean rather than sample dispersion. Most biomedical journals (Nature, eLife, PLOS) recommend SD or 95% CI alongside individual points.`,
        citation: 'Cumming, Fidler & Vaux (2007) J Cell Biol 177(1):7-11',
        quickFix: {
          id: `fix-sd-${plot.id}`,
          label: 'Switch Error Bars to SD',
          actionType: 'switch_error_bars',
          payload: {
            plotId: plot.id,
            errorBar: 'sd',
            representation:
              plot.representation === 'bar_points_sem' ? 'bar_points_sd' : 'points_mean_sd',
          },
        },
      });
    }
  }

  // --------------------------------------------------------------------------
  // 3. Analysis-Level Guardrails
  // --------------------------------------------------------------------------
  for (const node of workspace.analyses) {
    if (!node.enabled) continue;
    const res = results[node.id];
    if (!res) continue;

    // 3a. Assumptions analysis itself -> highlight failed normality / variance
    if (res.kind === 'assumptions') {
      const failedNorm = res.perGroup.filter(
        (g) =>
          (g.shapiroWilk && !g.shapiroWilk.passed) ||
          (g.dagostinoPearson && !g.dagostinoPearson.passed) ||
          (g.andersonDarling && !g.andersonDarling.passed),
      );
      if (failedNorm.length > 0) {
        const names = failedNorm.map((g) => g.groupName).join(', ');
        diagnostics.push({
          id: nextId('norm-assump'),
          code: 'normality_violation',
          severity: 'warning',
          targetType: 'analysis',
          targetId: node.id,
          title: `Normality rejected in ${failedNorm.length} group${failedNorm.length === 1 ? '' : 's'}`,
          message: `Normality test failed (p < ${res.alpha}) for ${names}. Consider a nonparametric test (Mann-Whitney / Wilcoxon / Kruskal-Wallis) or log-transformation if data are lognormally distributed.`,
        });
      }
      const bfFail = res.homoscedasticity?.brownForsythe && !res.homoscedasticity.brownForsythe.passed;
      const levFail = res.homoscedasticity?.levene && !res.homoscedasticity.levene.passed;
      const bartFail = res.homoscedasticity?.bartlett && !res.homoscedasticity.bartlett.passed;
      if (bfFail || levFail || bartFail) {
        diagnostics.push({
          id: nextId('homo-assump'),
          code: 'homoscedasticity_violation',
          severity: 'warning',
          targetType: 'analysis',
          targetId: node.id,
          title: 'Unequal variances detected across groups',
          message: `Homogeneity-of-variance test rejected equal variances (p < ${res.alpha}). Prefer Welch's t-test or Welch / Brown-Forsythe ANOVA with Games-Howell or Dunnett T3 post-hoc comparisons.`,
        });
      }
    }

    // 3b. Two-sample parametric test assumption guards & low-n check
    if (res.kind === 'two_sample_test') {
      const r2 = res as TwoSampleTestResult;
      if (r2.nA < 3 || r2.nB < 3) {
        diagnostics.push({
          id: nextId('lown'),
          code: 'low_sample_size',
          severity: 'warning',
          targetType: 'analysis',
          targetId: node.id,
          title: 'Very small sample size (n < 3)',
          message: `Analysis "${node.name}" has n = ${r2.nA} and n = ${r2.nB}. Statistical power and normality diagnostics are severely limited with fewer than 3 observations per group.`,
        });
      }

      const linkedAssump = findAssumptionsForSource(node.sourceId, workspace.analyses, results);
      const isParametric =
        r2.method === 'student_t' ||
        r2.method === 'welch_t' ||
        r2.method === 'paired_t' ||
        r2.method === 'ratio_paired_t';

      if (isParametric && linkedAssump) {
        const failedNorm = linkedAssump.perGroup.filter(
          (g) =>
            (g.groupId === r2.groupAId || g.groupId === r2.groupBId) &&
            ((g.shapiroWilk && !g.shapiroWilk.passed) ||
              (g.dagostinoPearson && !g.dagostinoPearson.passed) ||
              (g.andersonDarling && !g.andersonDarling.passed)),
        );
        if (failedNorm.length > 0) {
          const nextMethod =
            r2.method === 'paired_t' || r2.method === 'ratio_paired_t'
              ? 'wilcoxon_signed_rank'
              : 'mann_whitney';
          const nextLabel =
            nextMethod === 'wilcoxon_signed_rank'
              ? 'Switch to Wilcoxon Signed-Rank Test'
              : 'Switch to Mann-Whitney U Test';
          diagnostics.push({
            id: nextId('norm-2s'),
            code: 'normality_violation',
            severity: 'warning',
            targetType: 'analysis',
            targetId: node.id,
            title: 'Normality assumption violated for parametric t-test',
            message: `Normality was rejected for ${failedNorm.map((g) => g.groupName).join(', ')} in "${node.name}". Consider switching to a rank-based nonparametric test.`,
            quickFix: {
              id: `fix-nonparam-${node.id}`,
              label: nextLabel,
              actionType: 'switch_analysis_method',
              payload: { analysisId: node.id, method: nextMethod },
            },
          });
        }
      }

      if (r2.method === 'student_t') {
        const fFail = r2.fTestVariance !== undefined && r2.fTestVariance.pValue < r2.alpha;
        const assumpVarFail =
          linkedAssump?.homoscedasticity?.brownForsythe?.passed === false ||
          linkedAssump?.homoscedasticity?.levene?.passed === false;
        if (fFail || assumpVarFail) {
          diagnostics.push({
            id: nextId('homo-2s'),
            code: 'homoscedasticity_violation',
            severity: 'warning',
            targetType: 'analysis',
            targetId: node.id,
            title: "Unequal group variances — consider Welch's t-test",
            message: `Equal-variance Student's t-test is active on "${node.name}", but group variances differ significantly (${fFail ? `F-test p = ${r2.fTestVariance!.pValue.toExponential(2)}` : 'Brown-Forsythe/Levene p < 0.05'}).`,
            citation: 'Delacre, Lakens & Leys (2017) Int Rev Soc Psychol 30(1):92-101',
            quickFix: {
              id: `fix-welch-${node.id}`,
              label: "Switch to Welch's t-test",
              actionType: 'switch_analysis_method',
              payload: { analysisId: node.id, method: 'welch_t' },
            },
          });
        }
      }
    }

    // 3c. One-way ANOVA assumption guards
    if (res.kind === 'one_way_anova') {
      const rAov = res as OneWayAnovaResult;
      const smallGroups = rAov.groupSummaries.filter((g) => g.n < 3);
      if (smallGroups.length > 0) {
        diagnostics.push({
          id: nextId('lown-aov'),
          code: 'low_sample_size',
          severity: 'warning',
          targetType: 'analysis',
          targetId: node.id,
          title: 'Low sample size in ANOVA group(s)',
          message: `${smallGroups.map((g) => `${g.groupName} (n=${g.n})`).join(', ')} have fewer than 3 observations.`,
        });
      }

      const linkedAssump =
        findAssumptionsForSource(node.sourceId, workspace.analyses, results) ??
        ((rAov.method === 'ordinary' || rAov.method === 'rm_one_way') && resolvedTables[node.sourceId]
          ? computeInlineAnovaAssumptions(
              resolvedTables[node.sourceId]!,
              node.spec.kind === 'one_way_anova' ? node.spec.columnIds : undefined,
              rAov.alpha ?? (node.spec.kind === 'one_way_anova' ? node.spec.alpha : undefined) ?? 0.05,
            )
          : undefined);
      if (linkedAssump && (rAov.method === 'ordinary' || rAov.method === 'rm_one_way')) {
        const failedNorm = linkedAssump.perGroup.filter(
          (g) =>
            (g.shapiroWilk && !g.shapiroWilk.passed) ||
            (g.dagostinoPearson && !g.dagostinoPearson.passed) ||
            (g.andersonDarling && !g.andersonDarling.passed),
        );
        if (failedNorm.length > 0) {
          const nextMethod = rAov.method === 'rm_one_way' ? 'friedman' : 'kruskal_wallis';
          diagnostics.push({
            id: nextId('norm-aov'),
            code: 'normality_violation',
            severity: 'warning',
            targetType: 'analysis',
            targetId: node.id,
            title: 'Normality assumption violated for parametric ANOVA',
            message: `Normality test failed in ${failedNorm.map((g) => g.groupName).join(', ')} for "${node.name}". Consider switching to ${nextMethod === 'friedman' ? 'Friedman test' : 'Kruskal-Wallis test with Dunn post-hoc'}.`,
            quickFix: {
              id: `fix-kw-${node.id}`,
              label:
                nextMethod === 'friedman'
                  ? 'Switch to Friedman Test'
                  : 'Switch to Kruskal-Wallis + Dunn Post-Hoc',
              actionType: 'switch_analysis_method',
              payload: {
                analysisId: node.id,
                method: nextMethod,
                postHocMethod: 'dunn',
              },
            },
          });
        }

        if (rAov.method === 'ordinary') {
          const homoFail =
            linkedAssump.homoscedasticity?.brownForsythe?.passed === false ||
            linkedAssump.homoscedasticity?.levene?.passed === false ||
            linkedAssump.homoscedasticity?.bartlett?.passed === false;
          if (homoFail) {
            diagnostics.push({
              id: nextId('homo-aov'),
              code: 'homoscedasticity_violation',
              severity: 'warning',
              targetType: 'analysis',
              targetId: node.id,
              title: 'Unequal variances in 1-way ANOVA — consider Welch ANOVA',
              message: `Homoscedasticity test failed on "${node.name}". Ordinary 1-way ANOVA can inflate Type I error under heteroscedasticity.`,
              quickFix: {
                id: `fix-welch-aov-${node.id}`,
                label: 'Switch to Welch 1-Way ANOVA + Games-Howell',
                actionType: 'switch_analysis_method',
                payload: {
                  analysisId: node.id,
                  method: 'welch',
                  postHocMethod: 'games_howell',
                },
              },
            });
          }
        }
      }
    }

    // 3d. Outliers Analysis (ROUT / Grubbs)
    if (res.kind === 'outliers') {
      const rOut = res as OutliersAnalysisResult;
      const flaggedList = rOut.perGroup.flatMap((g) =>
        g.detected
          .filter((d) => d.flagged)
          .map((d) => ({ groupId: g.groupId, groupName: g.groupName, ...d })),
      );
      if (flaggedList.length > 0) {
        const label =
          rOut.method === 'rout'
            ? `ROUT (Q = ${rOut.qPercent ?? 1}%)`
            : `Grubbs' ESD (alpha = ${rOut.alpha ?? 0.05})`;
        diagnostics.push({
          id: nextId('rout'),
          code: 'rout_outliers_detected',
          severity: 'warning',
          targetType: 'analysis',
          targetId: node.id,
          title: `${flaggedList.length} candidate outlier${flaggedList.length === 1 ? '' : 's'} detected by ${label}`,
          message: `${label} flagged ${flaggedList.length} observation${flaggedList.length === 1 ? '' : 's'} across ${new Set(flaggedList.map((f) => f.groupName)).size} group(s). Review before applying non-destructive exclusions so raw data stay auditable.`,
          citation: 'Motulsky & Brown (2006) BMC Bioinformatics 7:123',
          quickFix: {
            id: `fix-rout-${node.id}`,
            label: `Apply ${flaggedList.length} Non-Destructive Exclusion${flaggedList.length === 1 ? '' : 's'}`,
            actionType: 'apply_rout_exclusions',
            payload: {
              tableId: node.sourceId,
              analysisId: node.id,
              method: rOut.method,
              outliers: flaggedList.map((f) => ({
                columnId: f.groupId,
                subcolumnIndex: f.subcolumnIndex,
                rowIndex: f.rowIndex,
                value: f.value,
                score: f.score,
              })),
            },
          },
        });
      }
    }

    // 3e. REML Mixed-Effects & Nested Model Singular Boundary Guard
    if (res.kind === 'reml_mixed') {
      const rReml = res as RemlMixedResult;
      if (rReml.singularBoundary) {
        diagnostics.push({
          id: nextId('reml-sing'),
          code: 'singular_reml_boundary',
          severity: 'warning',
          targetType: 'analysis',
          targetId: node.id,
          title: 'REML random-effect variance hit zero boundary (singular fit)',
          message: `In "${node.name}", one or more random-effect variance components converged to 0. Fixed-effect estimates remain valid, but subject matching contributed negligible between-subject variance.`,
        });
      }
    }

    if (res.kind === 'nested_model') {
      const rNest = res as NestedModelResult;
      if (rNest.singularBoundary) {
        diagnostics.push({
          id: nextId('nest-sing'),
          code: 'singular_reml_boundary',
          severity: 'info',
          targetType: 'analysis',
          targetId: node.id,
          title: 'Nested REML between-replicate variance estimated at boundary (0)',
          message: `In "${node.name}", between-biological-replicate variance converged near 0 (ICC = ${(rNest.icc * 100).toFixed(1)}%). Technical replicates vary as much as biological replicates.`,
        });
      }
    }

    // 3f. Nonlinear Regression Guardrails (Unbounded Profile CI, Collinearity, Ambiguity, ROUT)
    if (res.kind === 'nonlinear_regression') {
      const rNl = res as NonlinearRegressionResult;
      const unboundedParams: Array<{ seriesName: string; paramName: string; status: string }> = [];
      let maxCorr = 0;
      let ambiguousCount = 0;
      let flaggedResiduals = 0;

      for (const fit of rNl.fits) {
        if (fit.ambiguous || !fit.converged) ambiguousCount++;
        if (fit.maxOffDiagCorr !== undefined && fit.maxOffDiagCorr > maxCorr) {
          maxCorr = fit.maxOffDiagCorr;
        }
        for (const p of fit.parameters) {
          if (
            p.ciStatus === 'unbounded' ||
            p.ciStatus === 'lower_unbounded' ||
            p.ciStatus === 'upper_unbounded'
          ) {
            unboundedParams.push({
              seriesName: fit.seriesName,
              paramName: p.name,
              status: p.ciStatus,
            });
          }
        }
        for (const pt of fit.residuals) {
          if (pt.outlierFlagged) flaggedResiduals++;
        }
      }

      if (unboundedParams.length > 0) {
        const preview = unboundedParams
          .slice(0, 4)
          .map((u) => `${u.paramName} (${u.seriesName})`)
          .join(', ');
        const hasBottom = unboundedParams.some((u) => u.paramName === 'Bottom' || u.paramName === 'Plateau');
        const simpler = suggestSimplerEquation(rNl.equationId);
        const quickFix = hasBottom
          ? {
              id: `fix-constrain-bottom-${node.id}`,
              label: 'Constrain Bottom = 0',
              actionType: 'constrain_parameter' as const,
              payload: {
                analysisId: node.id,
                parameterName: unboundedParams.find(
                  (u) => u.paramName === 'Bottom' || u.paramName === 'Plateau',
                )!.paramName,
                constraint: { mode: 'fixed', value: 0 },
              },
            }
          : simpler
            ? {
                id: `fix-eq-${node.id}`,
                label: simpler.label,
                actionType: 'switch_equation' as const,
                payload: { analysisId: node.id, equationId: simpler.nextId },
              }
            : undefined;

        diagnostics.push({
          id: nextId('nl-unbounded'),
          code: 'unbounded_profile_ci',
          severity: 'warning',
          targetType: 'analysis',
          targetId: node.id,
          title: `Unbounded profile-likelihood CI on ${unboundedParams.length} parameter${unboundedParams.length === 1 ? '' : 's'}`,
          message: `The data in "${node.name}" do not adequately constrain ${preview}${unboundedParams.length > 4 ? ', ...' : ''} (profile-likelihood contour never reached the 95% F-ratio threshold). Consider constraining a known plateau (e.g. Bottom = 0) or using a simpler model.`,
          citation: 'Motulsky & Christopoulos (2004) Fitting Models to Biological Data Using Linear and Nonlinear Regression',
          ...(quickFix ? { quickFix } : {}),
        });
      }

      if (maxCorr > 0.99) {
        const simpler = suggestSimplerEquation(rNl.equationId);
        diagnostics.push({
          id: nextId('nl-collinear'),
          code: 'collinear_parameters',
          severity: 'warning',
          targetType: 'analysis',
          targetId: node.id,
          title: `Highly collinear nonlinear parameters (|r| = ${maxCorr.toFixed(4)})`,
          message: `Parameter covariance matrix in "${node.name}" shows strong collinearity (|r| > 0.99), indicating over-parameterization or missing asymptote coverage.`,
          ...(simpler
            ? {
                quickFix: {
                  id: `fix-collinear-${node.id}`,
                  label: simpler.label,
                  actionType: 'switch_equation' as const,
                  payload: { analysisId: node.id, equationId: simpler.nextId },
                },
              }
            : {}),
        });
      }

      if (ambiguousCount > 0) {
        diagnostics.push({
          id: nextId('nl-ambig'),
          code: 'ambiguous_fit',
          severity: 'critical',
          targetType: 'analysis',
          targetId: node.id,
          title: `Ambiguous or non-converged curve fit (${ambiguousCount}/${rNl.fits.length} series)`,
          message: `One or more series in "${node.name}" produced a rank-deficient or ill-conditioned Jacobian. Inspect parameter constraints, initial guesses, and profile-likelihood CIs before reporting EC50/IC50 values.`,
        });
      }

      if (flaggedResiduals > 0) {
        diagnostics.push({
          id: nextId('nl-rout'),
          code: 'rout_outliers_detected',
          severity: 'warning',
          targetType: 'analysis',
          targetId: node.id,
          title: `${flaggedResiduals} curve outlier${flaggedResiduals === 1 ? '' : 's'} flagged by ROUT`,
          message: `Robust Lorentzian regression in "${node.name}" identified ${flaggedResiduals} outlying observation${flaggedResiduals === 1 ? '' : 's'} relative to the fitted curve.`,
          citation: 'Motulsky & Brown (2006) BMC Bioinformatics 7:123',
        });
      }

      const nlSourceTable = resolvedTables[node.sourceId];
      if (nlSourceTable && nlSourceTable.kind === 'xy') {
        const concCheck = validateLogConcentrationX({
          equationId: rNl.equationId,
          xValues: nlSourceTable.xValues,
          xScale: nlSourceTable.xScale,
          xUnits: nlSourceTable.xUnits,
          xTitle: nlSourceTable.xTitle,
          xLog10Applied: nlSourceTable.metadata?.xLog10Applied === true,
        });
        if (concCheck.suspectedLinearX) {
          diagnostics.push({
            id: nextId('nl-conc-scale'),
            code: 'concentration_scale_warning',
            severity: 'warning',
            targetType: 'analysis',
            targetId: node.id,
            title: 'Suspected linear concentration axis on log10 dose-response model',
            message:
              concCheck.warnings[0] ??
              `Verify that X values in "${nlSourceTable.name}" are log10-transformed concentrations.`,
          });
        }
      }
    }
  }

  return diagnostics;
}
