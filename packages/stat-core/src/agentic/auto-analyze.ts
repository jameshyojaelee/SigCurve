/**
 * Deterministic Local Auto-Analyze Engine (`autoAnalyzeTable`).
 *
 * Inspects table structure, replicate counts, missingness, Shapiro-Wilk normality,
 * Brown-Forsythe variance homogeneity, ROUT outliers, and AICc model selection to
 * choose the statistically optimal analysis + publication PlotSpec across all 8
 * Prism-compatible table archetypes — returning an atomic `applyToWorkspace(ws)`
 * callback for both 1-click UI execution and MCP/CLI agents.
 *
 * Pure TypeScript (zero DOM, zero Node builtins, zero `eval`).
 */

import { evaluateAnalysisNode, evaluateWorkspace } from '../dag/index.js';
import { generateMethodsParagraph } from '../guardrails/index.js';
import {
  compareModelsAICc,
  fitNonlinear,
  resolveEquation,
  type NonlinearFitResult,
} from '../nlreg/index.js';
import {
  countActiveExclusions,
  createDefaultPlotSpec,
  getEffectiveCellValue,
  getEffectiveNumericValues,
  getSummarySubcolumnLayout,
  isCellExcluded,
  isSummarySubcolumnFormat,
  type AnalysisNode,
  type AnalysisResult,
  type AnalysisSpec,
  type ColumnTable,
  type ContingencyTable,
  type CorrelationAnalysisResult,
  type DataTable,
  type EquationId,
  type GroupedTable,
  type JournalPresetId,
  type MultipleVariablesTable,
  type NestedTable,
  type NonlinearRegressionResult,
  type OneWayAnovaResult,
  type PartsOfWholeTable,
  type PcaAnalysisResult,
  type PlotSpec,
  type RemlMixedResult,
  type RocAnalysisResult,
  type SigCurveWorkspace,
  type SurvivalAnalysisResult,
  type SurvivalTable,
  type TableKind,
  type TwoSampleTestResult,
  type TwoWayAnovaResult,
  type XYTable,
} from '../schema/index.js';
import { BUILTIN_JOURNAL_ARTBOARDS } from '../scene/multi-panel.js';
import {
  brownForsytheTest,
  routOutliers,
  shapiroWilk,
} from '../stats/index.js';

export interface AutoAnalyzeOptions {
  /** Significance level alpha (default: 0.05). */
  readonly alpha?: number;
  /** Prefer nonparametric rank tests when normality is uncertain. */
  readonly preferNonparametric?: boolean;
  /** Optional analysis intent hint (defaults to automatic detection). */
  readonly intent?: 'auto' | 'roc' | 'dose_response' | 'regression' | 'pca' | 'correlation';
  /** ROUT FDR threshold Q% for outlier screening (default: 1.0). */
  readonly routQPercent?: number;
  /** Publication journal preset for the generated PlotSpec (default: 'nature-1col'). */
  readonly journalPreset?: JournalPresetId;
  /** Optional deterministic ISO-8601 timestamp override. */
  readonly now?: string;
}

export interface RejectedAlternative {
  readonly method: string;
  readonly reason: string;
  readonly metric?: string;
}

export interface AutoAnalyzeInspection {
  readonly tableId: string;
  readonly tableName: string;
  readonly tableKind: TableKind;
  readonly groupCount: number;
  readonly replicateCounts: readonly number[];
  readonly minReplicates: number;
  readonly maxReplicates: number;
  readonly totalObservations: number;
  readonly missingCount: number;
  readonly activeExclusions: number;
  readonly hasMissingCells: boolean;
  readonly matchedOrRepeated: boolean;
  readonly normalityPassed: boolean | null;
  readonly normalityDetails: readonly { groupName: string; n: number; w: number; pValue: number; passed: boolean }[];
  readonly homoscedasticityPassed: boolean | null;
  readonly brownForsytheP: number | null;
  readonly routOutlierCount: number;
  readonly suspectedPseudoreplication: boolean;
}

export interface AutoAnalyzeResult {
  readonly tableId: string;
  readonly tableKind: TableKind;
  readonly analysisName: string;
  readonly chosenSpec: AnalysisSpec;
  readonly analysisNode: AnalysisNode;
  readonly companionAnalyses: readonly AnalysisNode[];
  readonly rationale: readonly string[];
  readonly rejectedAlternatives: readonly RejectedAlternative[];
  readonly optimalPlotSpec: PlotSpec;
  readonly companionPlots: readonly PlotSpec[];
  readonly evaluatedResult: AnalysisResult;
  readonly companionResults: readonly AnalysisResult[];
  readonly inspection: AutoAnalyzeInspection;
  readonly headlineSummary: string;
  readonly findings: readonly string[];
  readonly warnings: readonly string[];
  readonly methodsParagraph: string;
  readonly recommendedNextSteps: readonly string[];
  readonly applyToWorkspace: (ws: SigCurveWorkspace) => SigCurveWorkspace;
}

function fmtP(p: number): string {
  if (!Number.isFinite(p)) return 'N/A';
  if (p < 0.0001) return '< 0.0001';
  if (p < 0.001) return `= ${p.toExponential(2)}`;
  return `= ${p.toFixed(4)}`;
}

function fmtNum(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return 'N/A';
  const av = Math.abs(v);
  if (av !== 0 && (av < 1e-3 || av >= 1e5)) return v.toExponential(digits);
  return Number(v.toPrecision(digits + 1)).toString();
}

function sampleVariance(vals: readonly number[]): number {
  if (vals.length < 2) return 0;
  let sum = 0;
  for (const v of vals) sum += v;
  const mean = sum / vals.length;
  let ss = 0;
  for (const v of vals) {
    const d = v - mean;
    ss += d * d;
  }
  return ss / (vals.length - 1);
}

function detectFlatPseudoreplication(table: ColumnTable): boolean {
  if (table.columns.length < 2) return false;
  const meta = table.metadata ?? {};
  const plateCount = typeof meta.plateCount === 'number' ? meta.plateCount : 0;
  const bioReplicates = typeof meta.bioReplicates === 'number' ? meta.bioReplicates : 0;
  const techPerBio = typeof meta.technicalReplicates === 'number' ? meta.technicalReplicates : 0;
  if (plateCount > 1 || (bioReplicates >= 2 && techPerBio >= 2)) return true;

  const groupArrays = table.columns.map((c) => getEffectiveNumericValues(table, c.id, 0));
  const maxN = Math.max(0, ...groupArrays.map((a) => a.length));
  const minN = Math.min(...groupArrays.map((a) => a.length));
  const notesText = `${table.name} ${table.notes ?? ''}`.toLowerCase();
  if (
    maxN >= 20 &&
    /\b(cells?|nuclei|fields?\s+of\s+view|fov|technical\s+replicates?|wells?\s+per|roi|rois|donors?|batches?|superplot)\b/.test(
      notesText,
    )
  ) {
    return true;
  }
  if (minN >= 60) return true;
  return false;
}

function inspectContinuousGroups(
  groups: ReadonlyArray<{ name: string; values: readonly number[] }>,
  alpha: number,
  routQPercent: number,
): {
  normalityPassed: boolean | null;
  normalityDetails: Array<{ groupName: string; n: number; w: number; pValue: number; passed: boolean }>;
  homoscedasticityPassed: boolean | null;
  brownForsytheP: number | null;
  routOutlierCount: number;
  maxVarianceRatio: number;
} {
  const normalityDetails: Array<{ groupName: string; n: number; w: number; pValue: number; passed: boolean }> = [];
  let routOutlierCount = 0;

  for (const g of groups) {
    if (g.values.length >= 3 && g.values.length <= 5000) {
      const sw = shapiroWilk(g.values, alpha);
      if (Number.isFinite(sw.pValue)) {
        normalityDetails.push({
          groupName: g.name,
          n: g.values.length,
          w: sw.w,
          pValue: sw.pValue,
          passed: sw.passed,
        });
      }
    }
    if (g.values.length >= 4) {
      const rout = routOutliers(g.values, routQPercent);
      routOutlierCount += rout.outlierIndices.length;
    }
  }

  const normalityPassed =
    normalityDetails.length > 0 ? normalityDetails.every((d) => d.passed) : null;

  let homoscedasticityPassed: boolean | null = null;
  let brownForsytheP: number | null = null;
  let maxVarianceRatio = 1;

  const nonEmpty = groups.filter((g) => g.values.length >= 2);
  if (nonEmpty.length >= 2) {
    const bf = brownForsytheTest(
      nonEmpty.map((g) => g.values),
      alpha,
    );
    if (Number.isFinite(bf.pValue)) {
      brownForsytheP = bf.pValue;
      homoscedasticityPassed = bf.passed;
    }
    const vars = nonEmpty.map((g) => sampleVariance(g.values)).filter((v) => v > 1e-12);
    if (vars.length >= 2) {
      maxVarianceRatio = Math.max(...vars) / Math.min(...vars);
    }
  }

  return {
    normalityPassed,
    normalityDetails,
    homoscedasticityPassed,
    brownForsytheP,
    routOutlierCount,
    maxVarianceRatio,
  };
}

function getJournalDims(
  preset: JournalPresetId,
  fallbackW = 89,
  fallbackH = 65,
): { widthMm: number; heightMm: number } {
  const info = BUILTIN_JOURNAL_ARTBOARDS[preset];
  return info
    ? { widthMm: info.widthMm, heightMm: info.heightMm }
    : { widthMm: fallbackW, heightMm: fallbackH };
}

function extractXYPoints(table: XYTable): {
  primaryX: number[];
  primaryY: number[];
  uniqueX: number[];
  totalObs: number;
  missingCount: number;
} {
  const primaryX: number[] = [];
  const primaryY: number[] = [];
  const uniqueXSet = new Set<number>();
  let totalObs = 0;
  let missingCount = 0;

  const isSummary = isSummarySubcolumnFormat(table);
  for (let sIdx = 0; sIdx < table.series.length; sIdx++) {
    const s = table.series[sIdx]!;
    const layout = getSummarySubcolumnLayout(table.subcolumnFormat, s.subcolumns.length);
    for (let r = 0; r < table.xValues.length; r++) {
      const xv = getEffectiveCellValue(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
      if (typeof xv !== 'number' || !Number.isFinite(xv)) continue;
      uniqueXSet.add(xv);
      if (isSummary) {
        const yv = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r });
        const nVal =
          s.subcolumns.length > layout.nIndex
            ? getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: layout.nIndex, rowIndex: r })
            : null;
        if (typeof nVal === 'number' && (!Number.isFinite(nVal) || nVal <= 0)) {
          continue;
        }
        if (typeof yv === 'number' && Number.isFinite(yv)) {
          totalObs += typeof nVal === 'number' && nVal > 0 ? nVal : 1;
          if (sIdx === 0) {
            primaryX.push(xv);
            primaryY.push(yv);
          }
        } else if (!isCellExcluded(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r })) {
          missingCount++;
        }
      } else {
        for (let sub = 0; sub < s.subcolumns.length; sub++) {
          const yv = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: sub, rowIndex: r });
          if (typeof yv === 'number' && Number.isFinite(yv)) {
            totalObs++;
            if (sIdx === 0) {
              primaryX.push(xv);
              primaryY.push(yv);
            }
          } else if (!isCellExcluded(table, { columnId: s.id, subcolumnIndex: sub, rowIndex: r })) {
            missingCount++;
          }
        }
      }
    }
  }

  return {
    primaryX,
    primaryY,
    uniqueX: Array.from(uniqueXSet).sort((a, b) => a - b),
    totalObs,
    missingCount,
  };
}

function safeFitCandidate(
  x: readonly number[],
  y: readonly number[],
  equationId: EquationId,
  robust = false,
  routQ?: number,
): NonlinearFitResult | null {
  try {
    const eq = resolveEquation(equationId);
    const fit = fitNonlinear(x, y, eq, {
      robustLoss: robust ? 'lorentzian' : 'none',
      ...(routQ !== undefined ? { routQ } : {}),
    });
    if (!Number.isFinite(fit.ssWeighted) || fit.n <= fit.nFreeParams) return null;
    return fit;
  } catch {
    return null;
  }
}

function isRocCandidateColumnTable(table: ColumnTable, intent: AutoAnalyzeOptions['intent']): boolean {
  if (intent === 'roc') return table.columns.length >= 2;
  if (table.columns.length < 2) return false;
  const text = `${table.name} ${table.notes ?? ''}`.toLowerCase();
  if (/\b(roc|auc|diagnostic|biomarker|classifier|receiver\s+operating)\b/.test(text)) {
    return true;
  }
  return false;
}

function buildFindingsAndHeadline(
  table: DataTable,
  analysisName: string,
  result: AnalysisResult,
  companionResults: readonly AnalysisResult[],
): { headlineSummary: string; findings: string[] } {
  const findings: string[] = [];
  let headlineSummary = `${analysisName} completed for "${table.name}".`;

  switch (result.kind) {
    case 'two_sample_test': {
      const r = result as TwoSampleTestResult;
      const eff =
        r.effectSize.hedgesG !== undefined && Number.isFinite(r.effectSize.hedgesG)
          ? `, Hedges' g = ${fmtNum(r.effectSize.hedgesG, 2)}`
          : r.effectSize.rankBiserialR !== undefined && Number.isFinite(r.effectSize.rankBiserialR)
            ? `, rank-biserial r = ${fmtNum(r.effectSize.rankBiserialR, 2)}`
            : '';
      headlineSummary = `${analysisName}: ${r.groupBName} vs ${r.groupAName} — Δ = ${fmtNum(r.difference, 3)} (95% CI ${fmtNum(r.ciLower, 3)} to ${fmtNum(r.ciUpper, 3)}), p ${fmtP(r.pValue)} (${r.stars})${eff}.`;
      findings.push(
        `${r.groupAName} (n = ${r.nA}): center = ${fmtNum(r.estimateA, 3)}; ${r.groupBName} (n = ${r.nB}): center = ${fmtNum(r.estimateB, 3)}.`,
      );
      findings.push(
        `${r.differenceLabel} = ${fmtNum(r.difference, 3)} (95% CI [${fmtNum(r.ciLower, 3)}, ${fmtNum(r.ciUpper, 3)}]), ${r.statisticName}${r.df !== undefined ? `(${fmtNum(r.df, 1)})` : ''} = ${fmtNum(r.statistic, 3)}, p ${fmtP(r.pValue)}.`,
      );
      break;
    }

    case 'one_way_anova': {
      const r = result as OneWayAnovaResult;
      const sigPairs = r.postHoc?.comparisons.filter((c) => c.significant) ?? [];
      const eff =
        r.effectSize?.etaSquared !== undefined
          ? `, η² = ${r.effectSize.etaSquared.toFixed(3)}`
          : '';
      headlineSummary = `${analysisName}: omnibus ${r.omnibus.statisticName} = ${fmtNum(r.omnibus.statistic, 3)}, p ${fmtP(r.omnibus.pValue)} (${r.omnibus.stars})${eff}; ${sigPairs.length} significant pairwise contrast${sigPairs.length === 1 ? '' : 's'}.`;
      findings.push(
        `Omnibus test across ${r.groupSummaries.length} groups: ${r.omnibus.statisticName}(${fmtNum(r.omnibus.df1, 1)}${r.omnibus.df2 !== undefined ? `, ${fmtNum(r.omnibus.df2, 1)}` : ''}) = ${fmtNum(r.omnibus.statistic, 3)}, p ${fmtP(r.omnibus.pValue)}.`,
      );
      for (const pair of sigPairs.slice(0, 3)) {
        findings.push(
          `${pair.groupAName} vs ${pair.groupBName}: Δ = ${fmtNum(pair.meanDiff, 3)}, adjusted p ${fmtP(pair.adjustedPValue)} (${pair.stars}).`,
        );
      }
      break;
    }

    case 'two_way_anova': {
      const r = result as TwoWayAnovaResult;
      const inter = r.effects.find((e) => e.source === 'interaction');
      const sigEffects = r.effects.filter((e) => e.significant);
      headlineSummary = `${analysisName}: ${sigEffects.length} significant effect${sigEffects.length === 1 ? '' : 's'}${inter?.pValue !== undefined ? `; interaction p ${fmtP(inter.pValue)} (${inter.stars ?? 'ns'})` : ''}.`;
      for (const eff of r.effects) {
        if (eff.f !== undefined && eff.pValue !== undefined) {
          findings.push(
            `${eff.label}: F(${fmtNum(eff.df, 1)}) = ${fmtNum(eff.f, 3)}, p ${fmtP(eff.pValue)} (${eff.stars ?? 'ns'}).`,
          );
        }
      }
      break;
    }

    case 'reml_mixed': {
      const r = result as RemlMixedResult;
      const sigFx = r.fixedEffects.filter((e) => e.significant);
      headlineSummary = `${analysisName} (${r.converged ? 'converged' : 'non-converged'}): ${sigFx.length}/${r.fixedEffects.length} significant fixed effect${sigFx.length === 1 ? '' : 's'} with ${r.dfMethod} df.`;
      for (const fx of r.fixedEffects) {
        findings.push(
          `${fx.source}: F(${fmtNum(fx.dfNum, 1)}, ${fmtNum(fx.dfDen, 1)}) = ${fmtNum(fx.f, 3)}, p ${fmtP(fx.pValue)} (${fx.stars}).`,
        );
      }
      break;
    }

    case 'nested_model': {
      const nBio = result.groupSummaries.reduce((a, g) => a + g.nBioReplicates, 0);
      const nTech = result.groupSummaries.reduce((a, g) => a + g.nTechTotal, 0);
      headlineSummary = `${analysisName} (${nBio} biological replicates, ${nTech} technical obs): ${result.fixedEffect.statisticName}(${fmtNum(result.fixedEffect.dfNum, 1)}, ${fmtNum(result.fixedEffect.dfDen, 1)}) = ${fmtNum(result.fixedEffect.statistic, 3)}, p ${fmtP(result.fixedEffect.pValue)} (${result.fixedEffect.stars}), ICC = ${(result.icc * 100).toFixed(1)}%.`;
      findings.push(
        `Variance partitioning: ICC = ${(result.icc * 100).toFixed(1)}% (between-replicate σ² = ${fmtNum(result.betweenBioVariance, 3)}, within-replicate σ² = ${fmtNum(result.withinTechVariance, 3)}).`,
      );
      const sigPairs = result.postHoc?.comparisons.filter((c) => c.significant) ?? [];
      for (const pair of sigPairs.slice(0, 3)) {
        findings.push(
          `${pair.groupAName} vs ${pair.groupBName}: Δ = ${fmtNum(pair.meanDiff, 3)}, adjusted p ${fmtP(pair.adjustedPValue)} (${pair.stars}).`,
        );
      }
      break;
    }

    case 'nonlinear_regression': {
      const r = result as NonlinearRegressionResult;
      const fit0 = r.fits[0];
      if (fit0) {
        const ic50 = fit0.derivedMetrics?.IC50 ?? fit0.derivedMetrics?.EC50;
        const icLabel = fit0.derivedMetrics?.IC50 ? 'IC50' : fit0.derivedMetrics?.EC50 ? 'EC50' : null;
        if (ic50 && icLabel) {
          headlineSummary = `${r.equationName}: ${fit0.seriesName} ${icLabel} = ${fmtNum(ic50.value, 3)}${ic50.ciLower != null && ic50.ciUpper != null ? ` (95% profile CI ${fmtNum(ic50.ciLower, 3)}–${fmtNum(ic50.ciUpper, 3)})` : ''}, R² = ${fit0.rSquared.toFixed(4)}.`;
        } else {
          headlineSummary = `${r.equationName} fit across ${r.fits.length} series (primary R² = ${Number.isFinite(fit0.rSquared) ? fit0.rSquared.toFixed(4) : 'N/A'}, AICc = ${Number.isFinite(fit0.aicc) ? fit0.aicc.toFixed(2) : 'N/A'}).`;
        }
        for (const f of r.fits) {
          const derived = f.derivedMetrics?.IC50
            ? `, IC50 = ${fmtNum(f.derivedMetrics.IC50.value, 3)}`
            : f.derivedMetrics?.EC50
              ? `, EC50 = ${fmtNum(f.derivedMetrics.EC50.value, 3)}`
              : f.derivedMetrics?.HalfLife
                ? `, t½ = ${fmtNum(f.derivedMetrics.HalfLife.value, 3)}`
                : '';
          findings.push(
            `${f.seriesName}: R² = ${Number.isFinite(f.rSquared) ? f.rSquared.toFixed(4) : 'N/A'}, Sy.x = ${fmtNum(f.syx, 3)}${derived} (${f.converged ? 'converged' : 'did not converge'}).`,
          );
        }
        if (r.modelComparison) {
          findings.push(`Model comparison: ${r.modelComparison.summary}`);
        }
      }
      break;
    }

    case 'survival': {
      const r = result as SurvivalAnalysisResult;
      const pText = r.comparison ? `Log-rank p ${fmtP(r.comparison.pValue)} (${r.comparison.stars})` : 'Single-arm Kaplan-Meier estimate';
      const hrText = r.hazardRatio
        ? `, MH HR = ${fmtNum(r.hazardRatio.mantelHaenszel.hr, 2)} (95% CI ${fmtNum(r.hazardRatio.mantelHaenszel.ciLower, 2)}–${fmtNum(r.hazardRatio.mantelHaenszel.ciUpper, 2)})`
        : '';
      headlineSummary = `Kaplan-Meier Survival (${r.curves.length} arm${r.curves.length === 1 ? '' : 's'}): ${pText}${hrText}.`;
      for (const c of r.curves) {
        findings.push(
          `${c.armName}: n = ${c.nTotal} (${c.nEvents} events, ${c.nCensored} censored), median survival = ${c.medianSurvival !== null ? fmtNum(c.medianSurvival, 3) : 'Not reached'}.`,
        );
      }
      break;
    }

    case 'roc': {
      const r = result as RocAnalysisResult;
      const c0 = r.curves[0];
      if (c0) {
        headlineSummary = `ROC Diagnostic Analysis (DeLong): ${c0.name} AUC = ${c0.auc.toFixed(3)} (95% CI ${c0.ciLower.toFixed(3)}–${c0.ciUpper.toFixed(3)}), p ${fmtP(c0.pValue)}.`;
      }
      for (const c of r.curves) {
        findings.push(
          `${c.name}: AUC = ${c.auc.toFixed(3)} (95% CI ${c.ciLower.toFixed(3)}–${c.ciUpper.toFixed(3)}), Youden J = ${c.optimalCutoff.youdenJ.toFixed(3)} at cutoff ${fmtNum(c.optimalCutoff.threshold, 3)} (Sens ${(c.optimalCutoff.sensitivity * 100).toFixed(1)}%, Spec ${(c.optimalCutoff.specificity * 100).toFixed(1)}%).`,
        );
      }
      if (r.comparison) {
        findings.push(
          `Unpaired DeLong AUC comparison: ΔAUC = ${r.comparison.aucDiff.toFixed(3)}, z = ${r.comparison.z.toFixed(2)}, p ${fmtP(r.comparison.pValue)} (${r.comparison.stars}).`,
        );
      }
      break;
    }

    case 'contingency': {
      const or = result.effectSizes?.oddsRatio;
      const orText = or
        ? `, OR = ${fmtNum(or.estimate, 3)} (95% CI ${fmtNum(or.ciLower, 3)}–${fmtNum(or.ciUpper, 3)})`
        : '';
      headlineSummary = `${analysisName} (${result.rows}×${result.cols}, N = ${result.totalN}): p ${fmtP(result.pValue)} (${result.stars})${orText}.`;
      findings.push(
        `Association test p ${fmtP(result.pValue)} (${result.exact ? 'exact' : 'asymptotic'}).`,
      );
      if (result.effectSizes?.relativeRisk) {
        const rr = result.effectSizes.relativeRisk;
        findings.push(
          `Relative risk = ${fmtNum(rr.estimate, 3)} (95% CI ${fmtNum(rr.ciLower, 3)}–${fmtNum(rr.ciUpper, 3)}).`,
        );
      }
      break;
    }

    case 'pca': {
      const r = result as PcaAnalysisResult;
      const pc1 = (r.varianceExplained[0] ?? 0) * 100;
      const pc2 = (r.varianceExplained[1] ?? 0) * 100;
      headlineSummary = `PCA (${r.nSamples} samples × ${r.nVariables} standardized variables): PC1 explains ${pc1.toFixed(1)}%, PC2 explains ${pc2.toFixed(1)}% (${(pc1 + pc2).toFixed(1)}% cumulative).`;
      findings.push(
        `Top 2 principal components capture ${(pc1 + pc2).toFixed(1)}% of total variance across ${r.nVariables} numeric features.`,
      );
      const corrComp = companionResults.find(
        (c): c is CorrelationAnalysisResult => c.kind === 'correlation',
      );
      if (corrComp) {
        const sigPairs = corrComp.pairs
          .filter((p) => p.significant)
          .sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
        findings.push(
          `Companion ${corrComp.method} correlation matrix identified ${sigPairs.length}/${corrComp.pairs.length} FDR-significant variable pairs.`,
        );
        if (sigPairs[0]) {
          findings.push(
            `Strongest pair: ${sigPairs[0].varAName} vs ${sigPairs[0].varBName} (r = ${sigPairs[0].r.toFixed(3)}, q ${fmtP(sigPairs[0].qValue ?? sigPairs[0].pValue)}).`,
          );
        }
      }
      break;
    }

    case 'correlation': {
      const r = result as CorrelationAnalysisResult;
      const sigPairs = r.pairs
        .filter((p) => p.significant)
        .sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
      headlineSummary = `${analysisName} (${r.variableIds.length} variables): ${sigPairs.length}/${r.pairs.length} significant correlation pair${sigPairs.length === 1 ? '' : 's'}.`;
      for (const pair of sigPairs.slice(0, 3)) {
        findings.push(
          `${pair.varAName} vs ${pair.varBName}: r = ${pair.r.toFixed(3)}, ${pair.qValue !== undefined ? `q ${fmtP(pair.qValue)}` : `p ${fmtP(pair.pValue)}`} (${pair.stars}).`,
        );
      }
      break;
    }

    case 'descriptive': {
      if (table.kind === 'parts_of_whole') {
        const pow = table as PartsOfWholeTable;
        const activeSlices = pow.slices
          .map((s) => ({
            label: s.label,
            val: getEffectiveCellValue(pow, { columnId: s.id, subcolumnIndex: 0, rowIndex: 0 }),
          }))
          .filter((x): x is { label: string; val: number } => typeof x.val === 'number' && Number.isFinite(x.val) && x.val > 0);
        const total = activeSlices.reduce((a, b) => a + b.val, 0);
        const sorted = [...activeSlices].sort((a, b) => b.val - a.val);
        const top = sorted[0];
        headlineSummary = top && total > 0
          ? `Parts-of-Whole Composition (${activeSlices.length} categories, total = ${fmtNum(total, 3)}): largest fraction is ${top.label} (${((top.val / total) * 100).toFixed(1)}%).`
          : `Parts-of-Whole summary for "${table.name}".`;
        for (const sl of sorted.slice(0, 4)) {
          findings.push(
            `${sl.label}: ${fmtNum(sl.val, 3)} (${total > 0 ? ((sl.val / total) * 100).toFixed(1) : '0.0'}%).`,
          );
        }
      } else {
        headlineSummary = `Descriptive statistics computed across ${result.groups.length} group${result.groups.length === 1 ? '' : 's'}.`;
        for (const g of result.groups.slice(0, 4)) {
          findings.push(
            `${g.groupName} (n = ${g.n}): mean = ${fmtNum(g.mean, 3)} ± ${fmtNum(g.sd, 3)} SD, median = ${fmtNum(g.median, 3)} (IQR ${fmtNum(g.iqr, 3)}).`,
          );
        }
      }
      break;
    }

    default:
      break;
  }

  return { headlineSummary, findings };
}

/**
 * Deterministically inspect a table in a SigCurveWorkspace, select and execute
 * the statistically optimal analysis + companion analyses, generate a publication-ready
 * PlotSpec and Methods paragraph, and return an atomic `applyToWorkspace(ws)` callback.
 */
export function autoAnalyzeTable(
  workspace: SigCurveWorkspace,
  tableId: string,
  options: AutoAnalyzeOptions = {},
): AutoAnalyzeResult {
  const alpha = options.alpha ?? 0.05;
  const routQPercent = options.routQPercent ?? 1.0;
  const journalPreset: JournalPresetId = options.journalPreset ?? 'nature-1col';
  const intent = options.intent ?? 'auto';
  const now = options.now ?? new Date().toISOString();

  // Resolve raw table or derived transform table
  let table: DataTable | undefined = workspace.tables.find((t) => t.id === tableId);
  if (!table && workspace.transforms.some((t) => t.id === tableId)) {
    const ev = evaluateWorkspace(workspace, { generateMethods: false });
    table = ev.resolvedTables[tableId];
  }
  if (!table) {
    throw new Error(`Table or transform "${tableId}" not found in workspace "${workspace.name}"`);
  }

  const activeExclusions = countActiveExclusions(table);
  const rationale: string[] = [];
  const rejectedAlternatives: RejectedAlternative[] = [];
  const warnings: string[] = [];
  const recommendedNextSteps: string[] = [];
  const companionSpecs: Array<{ idSuffix: string; name: string; spec: AnalysisSpec }> = [];
  const companionPlots: PlotSpec[] = [];

  let chosenSpec: AnalysisSpec;
  let analysisName = 'Auto Analysis';
  let optimalPlotSpec: PlotSpec;

  const primaryAnalysisId = `an-auto-${table.id}`;
  const primaryPlotId = `plot-auto-${table.id}`;
  const dims = getJournalDims(journalPreset);

  let groupCount = 0;
  let replicateCounts: number[] = [];
  let totalObservations = 0;
  let missingCount = 0;
  let hasMissingCells = false;
  let matchedOrRepeated = false;
  let normalityPassed: boolean | null = null;
  let normalityDetails: AutoAnalyzeInspection['normalityDetails'] = [];
  let homoscedasticityPassed: boolean | null = null;
  let brownForsytheP: number | null = null;
  let routOutlierCount = 0;
  let suspectedPseudoreplication = false;

  switch (table.kind) {
    // ------------------------------------------------------------------------
    // 1. Nested Table -> Nested REML t-test / Nested 1-Way ANOVA + SuperPlot
    // ------------------------------------------------------------------------
    case 'nested': {
      const nt = table as NestedTable;
      groupCount = nt.groups.length;
      replicateCounts = nt.groups.map((g) => g.replicates.length);
      const bioMeanGroups: Array<{ name: string; values: number[] }> = [];
      const techGroups: Array<{ name: string; values: number[] }> = [];

      const batchIds = new Set<string>();
      for (const g of nt.groups) {
        const bioMeans: number[] = [];
        const techVals: number[] = [];
        for (let rIdx = 0; rIdx < g.replicates.length; rIdx++) {
          const rep = g.replicates[rIdx]!;
          if (rep.batchId) batchIds.add(rep.batchId);
          const vals: number[] = [];
          for (let row = 0; row < rep.values.length; row++) {
            const v = getEffectiveCellValue(nt, { columnId: g.id, subcolumnIndex: rIdx, rowIndex: row });
            if (typeof v === 'number' && Number.isFinite(v)) {
              vals.push(v);
              techVals.push(v);
              totalObservations++;
            } else if (!isCellExcluded(nt, { columnId: g.id, subcolumnIndex: rIdx, rowIndex: row })) {
              missingCount++;
            }
          }
          if (vals.length > 0) {
            bioMeans.push(vals.reduce((a, b) => a + b, 0) / vals.length);
          }
        }
        bioMeanGroups.push({ name: g.name, values: bioMeans });
        techGroups.push({ name: g.name, values: techVals });
      }

      const diag = inspectContinuousGroups(bioMeanGroups, alpha, routQPercent);
      const techDiag = inspectContinuousGroups(techGroups, alpha, routQPercent);
      normalityPassed = diag.normalityPassed;
      normalityDetails = diag.normalityDetails;
      homoscedasticityPassed = diag.homoscedasticityPassed;
      brownForsytheP = diag.brownForsytheP;
      routOutlierCount = techDiag.routOutlierCount;

      if (groupCount === 2) {
        chosenSpec = { kind: 'nested_model', method: 'nested_t', alpha };
        analysisName = 'Nested t-test (REML)';
        rationale.push(
          `Detected hierarchical Nested table with 2 groups (${replicateCounts.join(' vs ')} biological replicates; ${totalObservations} total technical measurements).`,
        );
        rationale.push(
          'Selected REML Nested t-test to model random biological-replicate variance and prevent pseudoreplication.',
        );
        rejectedAlternatives.push({
          method: "Flat Student's / Welch's t-test on pooled cells",
          reason: 'Treating technical observations as independent inflates degrees of freedom and false-positive rate (Lord et al., JCB 2020).',
        });
      } else if (groupCount >= 3) {
        chosenSpec = {
          kind: 'nested_model',
          method: 'nested_one_way_anova',
          postHoc: { method: 'tukey', family: 'all_pairs', alpha },
          alpha,
        };
        analysisName = 'Nested 1-Way ANOVA (REML + Tukey)';
        rationale.push(
          `Detected hierarchical Nested table with ${groupCount} groups (${Math.min(...replicateCounts)}–${Math.max(...replicateCounts)} biological replicates per group; ${totalObservations} technical observations).`,
        );
        rationale.push(
          'Selected REML Nested 1-Way ANOVA with Tukey HSD post-hoc comparisons to properly partition biological vs technical variance (ICC).',
        );
        rejectedAlternatives.push({
          method: 'Ordinary 1-Way ANOVA on pooled technical observations',
          reason: 'Violates independence assumption via pseudoreplication; dramatically underestimates p-values when ICC > 0.',
        });
      } else {
        chosenSpec = { kind: 'descriptive', alpha };
        analysisName = 'Descriptive Summary';
        rationale.push('Only 1 nested group detected; computed descriptive summary statistics.');
      }

      if (Math.min(...replicateCounts) < 3) {
        warnings.push(
          `Low biological replicate count (min n_bio = ${Math.min(...replicateCounts)}); at least 3 biological replicates per group are recommended for reliable nested REML variance estimation.`,
        );
      }

      optimalPlotSpec = createDefaultPlotSpec({
        id: primaryPlotId,
        name: `${nt.name} — SuperPlot`,
        title: nt.name,
        sourceId: nt.id,
        kind: 'superplot',
        representation: 'superplot',
        analysisIds: [primaryAnalysisId],
        errorBar: 'sd',
        palette: 'okabe_ito',
        journalPreset,
        widthMm: dims.widthMm,
        heightMm: Math.max(dims.heightMm, 68),
        xTitle: nt.groupFactorName ?? 'Condition',
        yTitle: nt.yTitle ? (nt.yUnits ? `${nt.yTitle} (${nt.yUnits})` : nt.yTitle) : 'Value',
      });
      optimalPlotSpec.legend = { visible: true, position: 'outside_right', frame: false };
      optimalPlotSpec.superplot = {
        showTechDots: true,
        techDotOpacity: 0.35,
        techDotSizePt: 2.5,
        bioMeanSizePt: 5.5,
        colorBy: 'batch',
        showConnectingLines: batchIds.size >= 2 && groupCount >= 2,
      };
      recommendedNextSteps.push('Verify biological replicate batch IDs are consistent across groups for matched SuperPlot coloring.');
      break;
    }

    // ------------------------------------------------------------------------
    // 2. Grouped Table -> REML Mixed-Effects (if RM + missing) or 2-Way ANOVA
    // ------------------------------------------------------------------------
    case 'grouped': {
      const gt = table as GroupedTable;
      const isSummary = isSummarySubcolumnFormat(gt);
      groupCount = gt.groups.length;
      const nRows = gt.rowLabels.length;
      const rmRow = Boolean(gt.repeatedMeasures?.rowFactor);
      const rmCol = Boolean(gt.repeatedMeasures?.columnFactor);
      matchedOrRepeated = rmRow || rmCol;

      if (isSummary) {
        for (const g of gt.groups) {
          const layout = getSummarySubcolumnLayout(gt.subcolumnFormat, g.subcolumns.length);
          const cellNs: number[] = [];
          for (let r = 0; r < nRows; r++) {
            const meanVal = getEffectiveCellValue(gt, { columnId: g.id, subcolumnIndex: 0, rowIndex: r });
            const rawN =
              g.subcolumns.length > layout.nIndex
                ? getEffectiveCellValue(gt, { columnId: g.id, subcolumnIndex: layout.nIndex, rowIndex: r })
                : null;
            if (typeof rawN === 'number' && (!Number.isFinite(rawN) || rawN <= 0)) {
              missingCount++;
              hasMissingCells = true;
              continue;
            }
            if (typeof meanVal === 'number' && Number.isFinite(meanVal)) {
              const nCell = typeof rawN === 'number' && rawN > 0 ? rawN : 1;
              cellNs.push(nCell);
              totalObservations += nCell;
            } else {
              missingCount++;
              hasMissingCells = true;
            }
          }
          replicateCounts.push(cellNs.length > 0 ? Math.min(...cellNs) : 0);
        }
        // Raw observations are unavailable in pre-summarized tables; skip raw normality/ROUT screening
        normalityPassed = null;
        normalityDetails = [];
        homoscedasticityPassed = null;
        brownForsytheP = null;
        routOutlierCount = 0;
      } else {
        const flatGroups: Array<{ name: string; values: number[] }> = [];
        for (const g of gt.groups) {
          const vals: number[] = [];
          let expectedPerGroup = 0;
          for (let sub = 0; sub < g.subcolumns.length; sub++) {
            for (let r = 0; r < nRows; r++) {
              expectedPerGroup++;
              const v = getEffectiveCellValue(gt, { columnId: g.id, subcolumnIndex: sub, rowIndex: r });
              if (typeof v === 'number' && Number.isFinite(v)) {
                vals.push(v);
                totalObservations++;
              } else {
                missingCount++;
                hasMissingCells = true;
              }
            }
          }
          replicateCounts.push(g.subcolumns.length);
          flatGroups.push({ name: g.name, values: vals });
          if (vals.length < expectedPerGroup) hasMissingCells = true;
        }

        const diag = inspectContinuousGroups(flatGroups, alpha, routQPercent);
        normalityPassed = diag.normalityPassed;
        normalityDetails = diag.normalityDetails;
        homoscedasticityPassed = diag.homoscedasticityPassed;
        brownForsytheP = diag.brownForsytheP;
        routOutlierCount = diag.routOutlierCount;
      }

      if (groupCount >= 2 && nRows >= 2) {
        if (isSummary) {
          chosenSpec = {
            kind: 'two_way_anova',
            method: 'ordinary_type3',
            postHoc: { method: 'tukey', family: 'within_rows', alpha },
            alpha,
          };
          analysisName = '2-Way Ordinary ANOVA from Summary Data (Type III SS + Tukey)';
          rationale.push(
            `Detected pre-summarized (${gt.subcolumnFormat}) 2-way factorial Grouped table (${nRows} row levels × ${groupCount} column groups).`,
          );
          rationale.push(
            'Evaluated exact Type III 2-Way ANOVA directly from cell summary statistics (Mean, SD/SEM/CI, N) with Tukey simple-effect post-hoc comparisons.',
          );
          if (matchedOrRepeated) {
            warnings.push(
              `Table "${gt.name}" is tagged for repeated measures, but pre-summarized "${gt.subcolumnFormat}" tables lack raw subject profiles required for RM ANOVA / REML; evaluated as independent-groups 2-Way ANOVA from cell summaries.`,
            );
          }
        } else if (matchedOrRepeated && hasMissingCells) {
          const design =
            rmRow && rmCol
              ? 'two_way_rm_both'
              : rmRow
                ? 'two_way_rm_row'
                : 'two_way_rm_column';
          chosenSpec = {
            kind: 'reml_mixed',
            design,
            dfMethod: 'satterthwaite',
            postHoc: {
              method: 'sidak',
              family: rmCol && !rmRow ? 'within_columns' : 'within_rows',
              alpha,
            },
            alpha,
          };
          analysisName = 'REML Mixed-Effects Model (2-Way RM)';
          rationale.push(
            `Detected 2-way repeated-measures Grouped table (${nRows} × ${groupCount}) with ${missingCount} missing cell${missingCount === 1 ? '' : 's'}.`,
          );
          rationale.push(
            'Selected REML Linear Mixed-Effects with Satterthwaite degrees of freedom and Šídák multiplicity-adjusted simple contrasts, retaining incomplete subjects without listwise deletion.',
          );
          rejectedAlternatives.push({
            method: 'Classic 2-Way RM ANOVA',
            reason: 'Requires complete balanced subject profiles; listwise deletion drops subjects with any missing timepoint, losing power and biasing dropout curves.',
          });
        } else if (matchedOrRepeated) {
          const method = rmRow && rmCol ? 'rm_both' : rmRow ? 'rm_row' : 'rm_column';
          chosenSpec = {
            kind: 'two_way_anova',
            method,
            sphericityCorrection: 'geisser_greenhouse',
            postHoc: {
              method: 'sidak',
              family: rmCol && !rmRow ? 'within_columns' : 'within_rows',
              alpha,
            },
            alpha,
          };
          analysisName = '2-Way Repeated-Measures ANOVA (Geisser-Greenhouse)';
          rationale.push(
            `Detected complete 2-way repeated-measures Grouped table (${nRows} × ${groupCount}) with no missing cells.`,
          );
          rationale.push(
            'Selected 2-Way RM ANOVA with Geisser-Greenhouse sphericity correction and Šídák post-hoc comparisons.',
          );
          rejectedAlternatives.push({
            method: 'Uncorrected RM ANOVA (assuming sphericity)',
            reason: 'Violations of sphericity inflate Type I error; Geisser-Greenhouse epsilon adjustment is the modern journal default.',
          });
        } else {
          chosenSpec = {
            kind: 'two_way_anova',
            method: 'ordinary_type3',
            postHoc: { method: 'tukey', family: 'within_rows', alpha },
            alpha,
          };
          analysisName = '2-Way Ordinary ANOVA (Type III SS + Tukey)';
          rationale.push(
            `Detected independent-groups 2-way factorial design (${nRows} row levels × ${groupCount} column groups).`,
          );
          rationale.push(
            'Selected Type III sums-of-squares 2-Way ANOVA (robust to unequal cell sizes) with Tukey post-hoc simple-effect comparisons.',
          );
          rejectedAlternatives.push({
            method: 'Sequential Type I ANOVA',
            reason: 'Type I SS depends on factor entry order under unbalanced cell counts; Type III SS tests main effects and interaction symmetrically.',
          });
        }
      } else {
        chosenSpec = { kind: 'descriptive', alpha };
        analysisName = 'Descriptive Summary';
        rationale.push('Fewer than 2 rows or 2 column groups present; computed descriptive statistics.');
      }

      optimalPlotSpec = createDefaultPlotSpec({
        id: primaryPlotId,
        name: `${gt.name} — Grouped Plot`,
        title: gt.name,
        sourceId: gt.id,
        kind: 'grouped',
        representation: 'points_mean_sd',
        analysisIds: [primaryAnalysisId],
        errorBar: 'sd',
        palette: 'okabe_ito',
        journalPreset,
        widthMm: Math.max(dims.widthMm, groupCount * nRows >= 8 ? 120 : dims.widthMm),
        heightMm: dims.heightMm,
        xTitle: gt.rowFactorName ?? 'Factor',
        yTitle: gt.yTitle ? (gt.yUnits ? `${gt.yTitle} (${gt.yUnits})` : gt.yTitle) : 'Response',
      });
      optimalPlotSpec.legend = { visible: true, position: 'outside_top', frame: false };
      break;
    }

    // ------------------------------------------------------------------------
    // 3. Column Table -> ROC | 2-Group (Student/Welch/Paired/MW/Wilcoxon) | 3+ Group ANOVA/KW/RM/REML
    // ------------------------------------------------------------------------
    case 'column': {
      const ct = table as ColumnTable;
      groupCount = ct.columns.length;
      matchedOrRepeated = Boolean(ct.matchedRows);
      suspectedPseudoreplication = detectFlatPseudoreplication(ct);

      const groupList = ct.columns.map((c) => {
        const vals = getEffectiveNumericValues(ct, c.id, 0);
        const rawNulls = c.values.filter(
          (v, rIdx) =>
            (v === null || v === undefined || !Number.isFinite(v)) &&
            !isCellExcluded(ct, { columnId: c.id, subcolumnIndex: 0, rowIndex: rIdx }),
        ).length;
        missingCount += rawNulls;
        totalObservations += vals.length;
        return { id: c.id, name: c.name, values: vals };
      });
      replicateCounts = groupList.map((g) => g.values.length);
      const maxRowLen = Math.max(0, ...ct.columns.map((c) => c.values.length));
      if (matchedOrRepeated) {
        for (let r = 0; r < maxRowLen; r++) {
          let nonNull = 0;
          for (const c of ct.columns) {
            const v = getEffectiveCellValue(ct, { columnId: c.id, subcolumnIndex: 0, rowIndex: r });
            if (typeof v === 'number' && Number.isFinite(v)) nonNull++;
          }
          if (nonNull > 0 && nonNull < ct.columns.length) {
            hasMissingCells = true;
          }
        }
      }

      const diag = inspectContinuousGroups(groupList, alpha, routQPercent);
      normalityPassed = diag.normalityPassed;
      normalityDetails = diag.normalityDetails;
      homoscedasticityPassed = diag.homoscedasticityPassed;
      brownForsytheP = diag.brownForsytheP;
      routOutlierCount = diag.routOutlierCount;

      if (suspectedPseudoreplication) {
        warnings.push(
          'Suspected pseudoreplication: high per-group counts or technical-replicate metadata detected in a flat Column table. Consider converting to a Nested table + SuperPlot.',
        );
        recommendedNextSteps.push('Structure biological vs technical replicates in a Nested table to avoid pseudoreplication.');
      }

      if (isRocCandidateColumnTable(ct, intent)) {
        const curves =
          ct.columns.length >= 4 && ct.columns.length % 2 === 0
            ? Array.from({ length: ct.columns.length / 2 }, (_, i) => ({
                id: `roc-${i + 1}`,
                name: `${ct.columns[2 * i + 1]!.name} vs ${ct.columns[2 * i]!.name}`,
                controlColumnId: ct.columns[2 * i]!.id,
                caseColumnId: ct.columns[2 * i + 1]!.id,
              }))
            : undefined;
        chosenSpec = curves
          ? { kind: 'roc', curves, seMethod: 'delong', direction: 'auto', alpha }
          : {
              kind: 'roc',
              controlColumnId: ct.columns[0]!.id,
              caseColumnId: ct.columns[1]!.id,
              seMethod: 'delong',
              direction: 'auto',
              alpha,
            };
        analysisName = 'ROC Curve Analysis (DeLong Exact SE)';
        rationale.push(
          `Detected diagnostic biomarker table "${ct.name}" (${ct.columns.length} columns); selected nonparametric DeLong ROC curve analysis with Youden's J optimal cutoff.`,
        );
        rejectedAlternatives.push({
          method: 'Hanley-McNeil parametric SE approximation',
          reason: 'DeLong U-statistic variance is exact, nonparametric, and enables exact DeLong AUC comparisons across biomarkers.',
        });
        optimalPlotSpec = createDefaultPlotSpec({
          id: primaryPlotId,
          name: `${ct.name} — ROC Curve`,
          title: ct.name,
          sourceId: ct.id,
          kind: 'roc',
          analysisIds: [primaryAnalysisId],
          palette: 'okabe_ito',
          journalPreset,
          widthMm: dims.widthMm,
          heightMm: Math.max(dims.heightMm, 72),
          xTitle: '1 − Specificity (False Positive Rate)',
          yTitle: 'Sensitivity (True Positive Rate)',
        });
      } else if (groupCount === 1) {
        chosenSpec = { kind: 'descriptive', alpha };
        analysisName = 'Descriptive Summary';
        rationale.push(`Single-column dataset (n = ${replicateCounts[0] ?? 0}); computed descriptive statistics and 95% CI.`);
        optimalPlotSpec = createDefaultPlotSpec({
          id: primaryPlotId,
          name: `${ct.name} — Distribution`,
          title: ct.name,
          sourceId: ct.id,
          kind: 'column',
          representation: 'points_mean_sd',
          analysisIds: [primaryAnalysisId],
          errorBar: 'sd',
          palette: 'okabe_ito',
          journalPreset,
          widthMm: dims.widthMm,
          heightMm: dims.heightMm,
          yTitle: ct.yTitle ? (ct.yUnits ? `${ct.yTitle} (${ct.yUnits})` : ct.yTitle) : 'Value',
        });
      } else if (groupCount === 2) {
        const gA = groupList[0]!;
        const gB = groupList[1]!;
        if (matchedOrRepeated) {
          // Inspect normality of paired differences
          const diffs: number[] = [];
          for (let r = 0; r < maxRowLen; r++) {
            const va = getEffectiveCellValue(ct, { columnId: gA.id, subcolumnIndex: 0, rowIndex: r });
            const vb = getEffectiveCellValue(ct, { columnId: gB.id, subcolumnIndex: 0, rowIndex: r });
            if (typeof va === 'number' && Number.isFinite(va) && typeof vb === 'number' && Number.isFinite(vb)) {
              diffs.push(vb - va);
            }
          }
          const diffSw = diffs.length >= 3 ? shapiroWilk(diffs, alpha) : null;
          const diffNormal = diffSw ? diffSw.passed : true;
          if (!diffNormal || options.preferNonparametric) {
            chosenSpec = {
              kind: 'two_sample_test',
              method: 'wilcoxon_signed_rank',
              groupAId: gA.id,
              groupBId: gB.id,
              alpha,
            };
            analysisName = 'Wilcoxon Matched-Pairs Signed-Rank Test';
            rationale.push(
              `Matched 2-group design (${diffs.length} complete pairs); paired differences failed Shapiro-Wilk normality${diffSw ? ` (W = ${diffSw.w.toFixed(3)}, p ${fmtP(diffSw.pValue)})` : ''}.`,
            );
            rejectedAlternatives.push({
              method: 'Paired Student t-test',
              reason: 'Paired differences deviate from Gaussian distribution; Wilcoxon signed-rank preserves validity without normality.',
            });
          } else {
            chosenSpec = {
              kind: 'two_sample_test',
              method: 'paired_t',
              groupAId: gA.id,
              groupBId: gB.id,
              alpha,
            };
            analysisName = 'Paired Student t-test';
            rationale.push(
              `Matched 2-group design (${diffs.length} complete pairs); paired differences passed Shapiro-Wilk normality${diffSw ? ` (W = ${diffSw.w.toFixed(3)}, p ${fmtP(diffSw.pValue)})` : ''}.`,
            );
            rejectedAlternatives.push({
              method: "Unpaired Welch's t-test",
              reason: 'Ignores subject matching and sacrifices within-subject statistical power.',
            });
          }
          optimalPlotSpec = createDefaultPlotSpec({
            id: primaryPlotId,
            name: `${ct.name} — Before-After Plot`,
            title: ct.name,
            sourceId: ct.id,
            kind: 'column',
            representation: 'before_after',
            analysisIds: [primaryAnalysisId],
            errorBar: 'sd',
            palette: 'okabe_ito',
            journalPreset,
            widthMm: dims.widthMm,
            heightMm: dims.heightMm,
            yTitle: ct.yTitle ? (ct.yUnits ? `${ct.yTitle} (${ct.yUnits})` : ct.yTitle) : 'Value',
          });
        } else {
          // Independent 2-group comparison
          const nonNormal = normalityPassed === false || Boolean(options.preferNonparametric);
          const unequalVar =
            homoscedasticityPassed === false ||
            diag.maxVarianceRatio > 2.0 ||
            (gA.values.length !== gB.values.length && diag.maxVarianceRatio > 1.5);

          if (nonNormal) {
            chosenSpec = {
              kind: 'two_sample_test',
              method: 'mann_whitney',
              groupAId: gA.id,
              groupBId: gB.id,
              alpha,
            };
            analysisName = 'Mann-Whitney U Test';
            const failedNames = normalityDetails
              .filter((d) => !d.passed)
              .map((d) => `${d.groupName} (p ${fmtP(d.pValue)})`)
              .join(', ');
            rationale.push(
              options.preferNonparametric
                ? 'Nonparametric rank-sum comparison requested.'
                : `Shapiro-Wilk normality rejected for ${failedNames || 'one or more groups'} (alpha = ${alpha}).`,
            );
            rationale.push(
              'Selected exact/tie-corrected Mann-Whitney U test with Hodges-Lehmann shift estimate and rank-biserial r.',
            );
            rejectedAlternatives.push({
              method: "Welch's / Student's t-test",
              reason: 'Non-Gaussian / skewed sample distribution risks biased parametric inference at small-to-moderate n.',
            });
            optimalPlotSpec = createDefaultPlotSpec({
              id: primaryPlotId,
              name: `${ct.name} — Points + Median/IQR`,
              title: ct.name,
              sourceId: ct.id,
              kind: 'column',
              representation: 'points_median_iqr',
              analysisIds: [primaryAnalysisId],
              errorBar: 'iqr',
              palette: 'okabe_ito',
              journalPreset,
              widthMm: dims.widthMm,
              heightMm: dims.heightMm,
              yTitle: ct.yTitle ? (ct.yUnits ? `${ct.yTitle} (${ct.yUnits})` : ct.yTitle) : 'Value',
            });
          } else if (unequalVar) {
            chosenSpec = {
              kind: 'two_sample_test',
              method: 'welch_t',
              groupAId: gA.id,
              groupBId: gB.id,
              alpha,
            };
            analysisName = "Welch's Unpaired t-test";
            rationale.push(
              `Both groups passed Shapiro-Wilk normality, but variances differ (variance ratio = ${diag.maxVarianceRatio.toFixed(2)}${brownForsytheP !== null ? `, Brown-Forsythe p ${fmtP(brownForsytheP)}` : ''}).`,
            );
            rationale.push(
              "Selected Welch's t-test with Welch-Satterthwaite degrees of freedom (Delacre, Lakens & Leys, 2017).",
            );
            rejectedAlternatives.push({
              method: "Equal-variance Student's t-test",
              reason: 'Heteroscedasticity across groups inflates Type I error under pooled-variance Student t-test.',
            });
            rejectedAlternatives.push({
              method: 'Mann-Whitney U test',
              reason: 'Normality holds; parametric Welch test retains higher power and directly estimates mean difference with 95% CI.',
            });
            optimalPlotSpec = createDefaultPlotSpec({
              id: primaryPlotId,
              name: `${ct.name} — Points + Mean ± SD`,
              title: ct.name,
              sourceId: ct.id,
              kind: 'column',
              representation: 'points_mean_sd',
              analysisIds: [primaryAnalysisId],
              errorBar: 'sd',
              palette: 'okabe_ito',
              journalPreset,
              widthMm: dims.widthMm,
              heightMm: dims.heightMm,
              yTitle: ct.yTitle ? (ct.yUnits ? `${ct.yTitle} (${ct.yUnits})` : ct.yTitle) : 'Value',
            });
          } else {
            chosenSpec = {
              kind: 'two_sample_test',
              method: 'student_t',
              groupAId: gA.id,
              groupBId: gB.id,
              alpha,
            };
            analysisName = "Student's Unpaired t-test";
            rationale.push(
              `Both groups passed Shapiro-Wilk normality and Brown-Forsythe homoscedasticity (${brownForsytheP !== null ? `p ${fmtP(brownForsytheP)}, ` : ''}variance ratio = ${diag.maxVarianceRatio.toFixed(2)}).`,
            );
            rationale.push("Selected Student's two-sample t-test with Hedges' g effect size and 95% CI.");
            rejectedAlternatives.push({
              method: 'Mann-Whitney U test',
              reason: 'Gaussian and homoscedastic data favor parametric Student t-test for optimal statistical efficiency.',
            });
            optimalPlotSpec = createDefaultPlotSpec({
              id: primaryPlotId,
              name: `${ct.name} — Points + Mean ± SD`,
              title: ct.name,
              sourceId: ct.id,
              kind: 'column',
              representation: 'points_mean_sd',
              analysisIds: [primaryAnalysisId],
              errorBar: 'sd',
              palette: 'okabe_ito',
              journalPreset,
              widthMm: dims.widthMm,
              heightMm: dims.heightMm,
              yTitle: ct.yTitle ? (ct.yUnits ? `${ct.yTitle} (${ct.yUnits})` : ct.yTitle) : 'Value',
            });
          }
        }
      } else {
        // 3+ groups
        if (matchedOrRepeated) {
          if (hasMissingCells) {
            chosenSpec = {
              kind: 'reml_mixed',
              design: 'one_way_rm',
              dfMethod: 'satterthwaite',
              postHoc: { method: 'tukey', family: 'all_pairs', alpha },
              alpha,
            };
            analysisName = '1-Way RM REML Mixed-Effects (+ Tukey)';
            rationale.push(
              `Matched ${groupCount}-condition design contains missing subject observations; selected REML Mixed-Effects with Satterthwaite df.`,
            );
            rejectedAlternatives.push({
              method: '1-Way RM ANOVA',
              reason: 'Drops entire subjects containing any missing measurement.',
            });
          } else if (normalityPassed === false || options.preferNonparametric) {
            chosenSpec = {
              kind: 'one_way_anova',
              method: 'friedman',
              postHoc: { method: 'dunn', family: 'all_pairs', alpha },
              alpha,
            };
            analysisName = "Friedman RM Test (+ Dunn's Post-Hoc)";
            rationale.push(
              `Complete matched ${groupCount}-condition design with non-normal distributions; selected nonparametric Friedman test + Dunn's post-hoc.`,
            );
            rejectedAlternatives.push({
              method: 'Parametric 1-Way RM ANOVA',
              reason: 'Shapiro-Wilk rejected Gaussianity in one or more conditions.',
            });
          } else {
            chosenSpec = {
              kind: 'one_way_anova',
              method: 'rm_one_way',
              sphericityCorrection: 'geisser_greenhouse',
              postHoc: { method: 'tukey', family: 'all_pairs', alpha },
              alpha,
            };
            analysisName = '1-Way RM ANOVA (Geisser-Greenhouse + Tukey)';
            rationale.push(
              `Complete matched ${groupCount}-condition Gaussian design; selected 1-Way RM ANOVA with Geisser-Greenhouse correction + Tukey HSD.`,
            );
            rejectedAlternatives.push({
              method: 'Ordinary 1-Way ANOVA',
              reason: 'Fails to account for within-subject correlation across repeated measurements.',
            });
          }
          optimalPlotSpec = createDefaultPlotSpec({
            id: primaryPlotId,
            name: `${ct.name} — Repeated-Measures Plot`,
            title: ct.name,
            sourceId: ct.id,
            kind: 'column',
            representation: groupCount <= 4 ? 'before_after' : 'points_mean_sd',
            analysisIds: [primaryAnalysisId],
            errorBar: 'sd',
            palette: 'okabe_ito',
            journalPreset,
            widthMm: dims.widthMm,
            heightMm: dims.heightMm,
            yTitle: ct.yTitle ? (ct.yUnits ? `${ct.yTitle} (${ct.yUnits})` : ct.yTitle) : 'Value',
          });
        } else if (normalityPassed === false || options.preferNonparametric) {
          chosenSpec = {
            kind: 'one_way_anova',
            method: 'kruskal_wallis',
            postHoc: { method: 'dunn', family: 'all_pairs', alpha },
            alpha,
          };
          analysisName = "Kruskal-Wallis Test (+ Dunn's Post-Hoc)";
          rationale.push(
            `Independent ${groupCount}-group table failed Shapiro-Wilk normality (alpha = ${alpha}); selected Kruskal-Wallis rank-sum ANOVA with Dunn's multiplicity-adjusted pairwise comparisons.`,
          );
          rejectedAlternatives.push({
            method: 'Ordinary 1-Way ANOVA + Tukey HSD',
            reason: 'Normality assumption violated across groups.',
          });
          optimalPlotSpec = createDefaultPlotSpec({
            id: primaryPlotId,
            name: `${ct.name} — Points + Median/IQR`,
            title: ct.name,
            sourceId: ct.id,
            kind: 'column',
            representation: 'points_median_iqr',
            analysisIds: [primaryAnalysisId],
            errorBar: 'iqr',
            palette: 'okabe_ito',
            journalPreset,
            widthMm: dims.widthMm,
            heightMm: dims.heightMm,
            yTitle: ct.yTitle ? (ct.yUnits ? `${ct.yTitle} (${ct.yUnits})` : ct.yTitle) : 'Value',
          });
        } else if (homoscedasticityPassed === false) {
          chosenSpec = {
            kind: 'one_way_anova',
            method: 'welch',
            postHoc: { method: 'games_howell', family: 'all_pairs', alpha },
            alpha,
          };
          analysisName = "Welch's 1-Way ANOVA (+ Games-Howell)";
          rationale.push(
            `Groups passed Shapiro-Wilk normality, but Brown-Forsythe rejected equal variances (p ${fmtP(brownForsytheP ?? NaN)}).`,
          );
          rationale.push(
            "Selected Welch's heteroscedastic 1-Way ANOVA with Games-Howell pairwise comparisons.",
          );
          rejectedAlternatives.push({
            method: 'Ordinary 1-Way ANOVA + Tukey HSD',
            reason: 'Pooled-variance F-test and Tukey HSD inflate Type I error under unequal group variances.',
          });
          optimalPlotSpec = createDefaultPlotSpec({
            id: primaryPlotId,
            name: `${ct.name} — Points + Mean ± SD`,
            title: ct.name,
            sourceId: ct.id,
            kind: 'column',
            representation: 'points_mean_sd',
            analysisIds: [primaryAnalysisId],
            errorBar: 'sd',
            palette: 'okabe_ito',
            journalPreset,
            widthMm: dims.widthMm,
            heightMm: dims.heightMm,
            yTitle: ct.yTitle ? (ct.yUnits ? `${ct.yTitle} (${ct.yUnits})` : ct.yTitle) : 'Value',
          });
        } else {
          chosenSpec = {
            kind: 'one_way_anova',
            method: 'ordinary',
            postHoc: { method: 'tukey', family: 'all_pairs', alpha },
            alpha,
          };
          analysisName = 'Ordinary 1-Way ANOVA (+ Tukey HSD)';
          rationale.push(
            `Independent ${groupCount}-group table passed Shapiro-Wilk normality and Brown-Forsythe variance homogeneity${brownForsytheP !== null ? ` (p ${fmtP(brownForsytheP)})` : ''}.`,
          );
          rationale.push('Selected Ordinary 1-Way ANOVA with Tukey HSD all-pairs multiplicity correction.');
          rejectedAlternatives.push({
            method: 'Multiple uncorrected pairwise t-tests',
            reason: `Testing ${(groupCount * (groupCount - 1)) / 2} pairs without correction inflates family-wise Type I error.`,
          });
          optimalPlotSpec = createDefaultPlotSpec({
            id: primaryPlotId,
            name: `${ct.name} — Points + Mean ± SD`,
            title: ct.name,
            sourceId: ct.id,
            kind: 'column',
            representation: 'points_mean_sd',
            analysisIds: [primaryAnalysisId],
            errorBar: 'sd',
            palette: 'okabe_ito',
            journalPreset,
            widthMm: dims.widthMm,
            heightMm: dims.heightMm,
            yTitle: ct.yTitle ? (ct.yUnits ? `${ct.yTitle} (${ct.yUnits})` : ct.yTitle) : 'Value',
          });
        }
      }
      break;
    }

    // ------------------------------------------------------------------------
    // 4. XY Table -> 4PL vs 5PL AICc Sigmoidal | Michaelis-Menten | Decay | Linear
    // ------------------------------------------------------------------------
    case 'xy': {
      const xy = table as XYTable;
      const isSummaryXy = isSummarySubcolumnFormat(xy);
      groupCount = xy.series.length;
      const xyInfo = extractXYPoints(xy);
      totalObservations = xyInfo.totalObs;
      missingCount = xyInfo.missingCount;
      replicateCounts = xy.series.map((s) => {
        if (isSummaryXy) {
          const layout = getSummarySubcolumnLayout(xy.subcolumnFormat, s.subcolumns.length);
          const cellNs: number[] = [];
          let validRows = 0;
          for (let r = 0; r < xy.xValues.length; r++) {
            const xv = getEffectiveCellValue(xy, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
            if (typeof xv !== 'number' || !Number.isFinite(xv)) continue;
            const yv = getEffectiveCellValue(xy, { columnId: s.id, subcolumnIndex: 0, rowIndex: r });
            if (typeof yv !== 'number' || !Number.isFinite(yv)) continue;
            const rawN =
              s.subcolumns.length > layout.nIndex
                ? getEffectiveCellValue(xy, { columnId: s.id, subcolumnIndex: layout.nIndex, rowIndex: r })
                : null;
            if (typeof rawN === 'number' && (!Number.isFinite(rawN) || rawN <= 0)) continue;
            validRows++;
            if (typeof rawN === 'number' && rawN > 0) cellNs.push(rawN);
          }
          return cellNs.length > 0 ? Math.min(...cellNs) : validRows;
        }
        let validObs = 0;
        for (let r = 0; r < xy.xValues.length; r++) {
          const xv = getEffectiveCellValue(xy, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
          if (typeof xv !== 'number' || !Number.isFinite(xv)) continue;
          for (let sub = 0; sub < s.subcolumns.length; sub++) {
            const yv = getEffectiveCellValue(xy, { columnId: s.id, subcolumnIndex: sub, rowIndex: r });
            if (typeof yv === 'number' && Number.isFinite(yv)) validObs++;
          }
        }
        return validObs;
      });

      const x = xyInfo.primaryX;
      const y = xyInfo.primaryY;
      const nUniqueX = xyInfo.uniqueX.length;
      const titleBlob = `${xy.name} ${xy.xTitle ?? ''} ${xy.xUnits ?? ''} ${xy.yTitle ?? ''} ${xy.notes ?? ''}`.toLowerCase();

      const minX = xyInfo.uniqueX[0] ?? 0;
      const maxX = xyInfo.uniqueX[xyInfo.uniqueX.length - 1] ?? 1;
      const allXPos = minX > 0;
      const xIsLogScale =
        minX < 0 || /\b(log|log10|log₁₀|pic50|pec50)\b/.test(titleBlob);
      const isEnzymeHint = /\b(michaelis|menten|enzyme|substrate|velocity|km|vmax|kcat)\b/.test(titleBlob);
      const isDecayHint = /\b(decay|half[- ]?life|clearance|washout|dissociation|kinetics|time|min|sec|hour)\b/.test(titleBlob);
      const isDoseHint =
        intent === 'dose_response' ||
        /\b(ic50|ec50|dose|inhibitor|agonist|drug|compound|viability|potency|conc|concentration|molar|nm|µm|um)\b/.test(
          titleBlob,
        );

      // Trend direction (low X quartile mean vs high X quartile mean)
      const pairs = x.map((xv, i) => ({ x: xv, y: y[i]! })).sort((a, b) => a.x - b.x);
      const qLen = Math.max(1, Math.floor(pairs.length / 4));
      const yLowMean = pairs.slice(0, qLen).reduce((a, p) => a + p.y, 0) / qLen;
      const yHighMean = pairs.slice(-qLen).reduce((a, p) => a + p.y, 0) / qLen;
      const isDecreasing = yLowMean > yHighMean;

      let chosenEq: EquationId = 'linear';
      let compareWith: AnalysisSpec extends never ? never : import('../schema/types.js').NonlinearModelComparisonSpec | undefined;
      let useLogXAxis = false;

      if (x.length >= 5 && nUniqueX >= 4) {
        const candidate4pl: EquationId = xIsLogScale
          ? isDecreasing
            ? 'log_inhibitor_4pl'
            : 'log_agonist_4pl'
          : allXPos
            ? isDecreasing
              ? 'inhibitor_4pl'
              : 'agonist_4pl'
            : isDecreasing
              ? 'log_inhibitor_4pl'
              : 'log_agonist_4pl';

        const fitLinear = safeFitCandidate(x, y, 'linear');
        const fit4pl = nUniqueX >= 5 ? safeFitCandidate(x, y, candidate4pl) : null;
        const fit5pl =
          xIsLogScale && x.length >= 8 && nUniqueX >= 6
            ? safeFitCandidate(x, y, 'asymmetric_5pl')
            : null;
        const fitMm =
          allXPos && !isDecreasing && minX >= 0 && (isEnzymeHint || !isDoseHint)
            ? safeFitCandidate(x, y, 'michaelis_menten')
            : null;
        const fitDecay =
          minX >= 0 && isDecreasing && isDecayHint
            ? safeFitCandidate(x, y, 'one_phase_decay')
            : null;

        // Check curve ROUT outliers on primary candidate
        const routProbe = safeFitCandidate(x, y, fit4pl ? candidate4pl : 'linear', true, routQPercent / 100);
        if (routProbe?.routOutliers) {
          routOutlierCount = routProbe.routOutliers.outlierIndices.length;
        }

        // Decide among model families using domain cues + AICc!
        if (isEnzymeHint && fitMm && fitMm.converged && (!fitLinear || fitMm.aicc < fitLinear.aicc - 2)) {
          chosenEq = 'michaelis_menten';
          rationale.push(
            `Detected enzyme kinetics XY dataset (n = ${x.length}); Michaelis-Menten hyperbola strongly outperforms linear regression (AICc ${fitMm.aicc.toFixed(1)}${fitLinear ? ` vs ${fitLinear.aicc.toFixed(1)}` : ''}).`,
          );
          if (fitLinear) {
            rejectedAlternatives.push({
              method: 'Linear regression',
              reason: 'Misses hyperbolic saturation (Vmax / Km).',
              metric: `ΔAICc = +${(fitLinear.aicc - fitMm.aicc).toFixed(2)}`,
            });
          }
        } else if (isDecayHint && fitDecay && fitDecay.converged && (!fitLinear || fitDecay.aicc < fitLinear.aicc - 2)) {
          chosenEq = 'one_phase_decay';
          rationale.push(
            `Detected exponential decay time-course (n = ${x.length}); One-Phase Decay beats linear fit (AICc ${fitDecay.aicc.toFixed(1)}${fitLinear ? ` vs ${fitLinear.aicc.toFixed(1)}` : ''}).`,
          );
          if (fitLinear) {
            rejectedAlternatives.push({
              method: 'Linear regression',
              reason: 'Exponential decay curves deviate systematically from linearity.',
              metric: `ΔAICc = +${(fitLinear.aicc - fitDecay.aicc).toFixed(2)}`,
            });
          }
        } else if (
          fit4pl &&
          fit4pl.converged &&
          (isDoseHint || !fitLinear || fit4pl.aicc < fitLinear.aicc - 4.0)
        ) {
          // Compare 4PL vs 5PL via AICc!
          if (fit5pl && fit5pl.converged && !fit5pl.ambiguous) {
            const cmp = compareModelsAICc([
              { id: '4pl', name: '4PL', n: fit4pl.n, nFreeParams: fit4pl.nFreeParams, ssWeighted: fit4pl.ssWeighted },
              { id: '5pl', name: '5PL', n: fit5pl.n, nFreeParams: fit5pl.nFreeParams, ssWeighted: fit5pl.ssWeighted },
            ]);
            const m4 = cmp.models[0]!;
            const m5 = cmp.models[1]!;
            const delta5vs4 = m5.aicc - m4.aicc;
            if (delta5vs4 < -2.0) {
              chosenEq = 'asymmetric_5pl';
              compareWith = {
                mode: 'null_equation',
                nullEquationId: candidate4pl,
                method: 'aicc',
              };
              rationale.push(
                `Sigmoidal dose-response detected (${isDecreasing ? 'inhibitor' : 'agonist'}); 5PL asymmetric curve significantly improves AICc over symmetric 4PL (ΔAICc = ${delta5vs4.toFixed(2)}, Akaike weight = ${(m5.akaikeWeight * 100).toFixed(1)}%).`,
              );
              rejectedAlternatives.push({
                method: `${resolveEquation(candidate4pl).name} (4PL)`,
                reason: 'Symmetric 4PL leaves asymmetric residual curvature at upper/lower inflection.',
                metric: `ΔAICc = +${Math.abs(delta5vs4).toFixed(2)}`,
              });
            } else {
              chosenEq = candidate4pl;
              rationale.push(
                `Sigmoidal dose-response detected (${isDecreasing ? 'inhibitor' : 'agonist'}, ${nUniqueX} concentrations); 4PL preferred over 5PL by AICc parsimony (ΔAICc 5PL−4PL = ${delta5vs4 >= 0 ? '+' : ''}${delta5vs4.toFixed(2)}, 4PL Akaike weight = ${(m4.akaikeWeight * 100).toFixed(1)}%).`,
              );
              rejectedAlternatives.push({
                method: 'Asymmetric 5PL Sigmoidal',
                reason: 'Extra asymmetry parameter S does not improve AICc enough to justify added complexity.',
                metric: `ΔAICc = ${delta5vs4 >= 0 ? '+' : ''}${delta5vs4.toFixed(2)}`,
              });
            }
          } else {
            chosenEq = candidate4pl;
            rationale.push(
              `Sigmoidal dose-response detected (${isDecreasing ? 'inhibitor' : 'agonist'}); selected ${resolveEquation(candidate4pl).name} with exact asymmetrical profile-likelihood 95% CIs.`,
            );
          }

          if (chosenEq === 'inhibitor_4pl' || chosenEq === 'agonist_4pl') {
            if (allXPos && maxX / Math.max(1e-30, minX) >= 50) {
              useLogXAxis = true;
            }
          }
          if (fitLinear) {
            rejectedAlternatives.push({
              method: 'Simple Linear Regression',
              reason: 'Dose-response follows a bounded Hill sigmoidal relationship rather than a straight line.',
              metric: `ΔAICc = +${(fitLinear.aicc - fit4pl.aicc).toFixed(2)}`,
            });
          }

          // When 2+ curves and 4PL chosen without null_equation comparison, add shared EC50/IC50 F-test
          if (!compareWith && xy.series.length >= 2) {
            const ecParam =
              chosenEq === 'log_inhibitor_4pl'
                ? 'LogIC50'
                : chosenEq === 'log_agonist_4pl'
                  ? 'LogEC50'
                  : chosenEq === 'inhibitor_4pl'
                    ? 'IC50'
                    : 'EC50';
            compareWith = {
              mode: 'shared_parameters',
              sharedParams: [ecParam],
              method: 'extra_ss_f',
            };
            rationale.push(
              `Multiple series (${xy.series.length}) detected: added Extra Sum-of-Squares F-test comparing shared vs independent ${ecParam}.`,
            );
          }
        } else {
          chosenEq = 'linear';
          rationale.push(
            `Continuous XY relationship (n = ${x.length}); selected linear regression (best AICc parsimony).`,
          );
          if (fit4pl) {
            rejectedAlternatives.push({
              method: '4PL Sigmoidal Fit',
              reason: 'Linear model fits more parsimoniously by AICc.',
              metric: `ΔAICc = +${(fit4pl.aicc - (fitLinear?.aicc ?? 0)).toFixed(2)}`,
            });
          }
        }
      } else {
        chosenEq = 'linear';
        rationale.push(`Limited XY points (n = ${x.length}); defaulted to simple linear regression.`);
      }

      const eqDef = resolveEquation(chosenEq);
      analysisName = `${eqDef.name} (Profile-Likelihood CIs)`;
      chosenSpec = {
        kind: 'nonlinear_regression',
        equationId: chosenEq,
        ciMethod: 'profile_likelihood',
        weighting: 'none',
        robustLoss: 'none',
        alpha,
        ...(compareWith ? { compareWith } : {}),
      };

      if (routOutlierCount > 0) {
        warnings.push(
          `ROUT curve screening (Q = ${routQPercent}%) flagged ${routOutlierCount} candidate outlier observation${routOutlierCount === 1 ? '' : 's'} in "${xy.name}". Inspect residuals and consider non-destructive exclusion or Lorentzian robust fitting.`,
        );
        recommendedNextSteps.push('Review ROUT-flagged curve outliers and apply non-destructive exclusions with documented well rationale.');
      }

      optimalPlotSpec = createDefaultPlotSpec({
        id: primaryPlotId,
        name: `${xy.name} — Curve Fit`,
        title: xy.name,
        sourceId: xy.id,
        kind: 'xy',
        analysisIds: [primaryAnalysisId],
        errorBar: 'sd',
        palette: 'okabe_ito',
        journalPreset,
        widthMm: dims.widthMm,
        heightMm: dims.heightMm,
        xTitle: xy.xTitle ? (xy.xUnits ? `${xy.xTitle} (${xy.xUnits})` : xy.xTitle) : 'X',
        yTitle: xy.yTitle ? (xy.yUnits ? `${xy.yTitle} (${xy.yUnits})` : xy.yTitle) : 'Y',
      });
      optimalPlotSpec.showConfidenceBands = true;
      optimalPlotSpec.legend = { visible: xy.series.length > 1, position: 'top_right', frame: false };
      if (useLogXAxis) {
        optimalPlotSpec.xAxis.scale = 'log10';
      }
      break;
    }

    // ------------------------------------------------------------------------
    // 5. Survival Table -> Kaplan-Meier + Log-Rank + Mantel-Haenszel HR
    // ------------------------------------------------------------------------
    case 'survival': {
      const st = table as SurvivalTable;
      groupCount = st.arms.length;
      replicateCounts = st.arms.map((arm) => {
        let count = 0;
        const len = Math.min(arm.times.length, arm.status.length);
        for (let r = 0; r < len; r++) {
          const t = getEffectiveCellValue(st, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r });
          const s = getEffectiveCellValue(st, { columnId: arm.id, subcolumnIndex: 1, rowIndex: r });
          if (typeof t === 'number' && Number.isFinite(t) && (s === 0 || s === 1)) {
            count++;
            totalObservations++;
          } else {
            missingCount++;
          }
        }
        return count;
      });

      chosenSpec = {
        kind: 'survival',
        comparisonTest: 'log_rank',
        ciType: 'log_log',
        alpha,
      };
      analysisName = 'Kaplan-Meier Survival (Log-Rank + MH HR)';
      rationale.push(
        `Detected time-to-event Survival table with ${groupCount} arm${groupCount === 1 ? '' : 's'} (total n = ${totalObservations}).`,
      );
      rationale.push(
        'Selected Kaplan-Meier product-limit estimator with asymmetric log-log 95% confidence bands, Mantel-Cox log-rank test, and Mantel-Haenszel hazard ratio.',
      );
      rejectedAlternatives.push({
        method: 'Gehan-Breslow-Wilcoxon test',
        reason: 'Weights early events disproportionately; Mantel-Cox log-rank is optimal under proportional hazards and standard for survival reporting.',
      });
      rejectedAlternatives.push({
        method: 'Symmetric asymptotic Greenwood CI',
        reason: 'Symmetric CIs can cross [0, 1] boundaries; log-log transformation guarantees valid probability bounds.',
      });

      optimalPlotSpec = createDefaultPlotSpec({
        id: primaryPlotId,
        name: `${st.name} — Kaplan-Meier Plot`,
        title: st.name,
        sourceId: st.id,
        kind: 'survival',
        analysisIds: [primaryAnalysisId],
        palette: 'okabe_ito',
        journalPreset,
        widthMm: Math.max(dims.widthMm, 95),
        heightMm: Math.max(dims.heightMm, 78),
        xTitle: st.timeTitle ? (st.timeUnits ? `${st.timeTitle} (${st.timeUnits})` : st.timeTitle) : 'Time',
        yTitle: 'Survival (%)',
      });
      optimalPlotSpec.survival = {
        showCensorTicks: true,
        showConfidenceBand: true,
        showRiskTable: true,
        showMedianLines: true,
        showLogRankP: true,
        showHazardRatio: groupCount === 2,
      };
      optimalPlotSpec.legend = { visible: true, position: 'top_right', frame: false };
      break;
    }

    // ------------------------------------------------------------------------
    // 6. Contingency Table -> Fisher's Exact (2x2) or Pearson Chi-Square (R x C)
    // ------------------------------------------------------------------------
    case 'contingency': {
      const ct = table as ContingencyTable;
      const nRows = Math.max(ct.rowLabels.length, ...ct.columns.map((c) => c.counts.length));
      const nCols = ct.columns.length;
      groupCount = nCols;
      const rawMat: number[][] = [];
      let totalN = 0;
      for (let r = 0; r < nRows; r++) {
        const row: number[] = [];
        for (const c of ct.columns) {
          const v = getEffectiveCellValue(ct, { columnId: c.id, subcolumnIndex: 0, rowIndex: r });
          const num = typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
          row.push(num);
          totalN += num;
        }
        rawMat.push(row);
      }
      const keptRows: number[] = [];
      for (let r = 0; r < rawMat.length; r++) {
        if (rawMat[r]!.some((v) => v > 0)) keptRows.push(r);
      }
      const keptCols: number[] = [];
      for (let c = 0; c < nCols; c++) {
        if (keptRows.some((r) => rawMat[r]![c]! > 0)) keptCols.push(c);
      }
      const mat =
        keptRows.length > 0 && keptCols.length > 0
          ? keptRows.map((r) => keptCols.map((c) => rawMat[r]![c]!))
          : rawMat;
      const effRows = mat.length;
      const effCols = mat[0]?.length ?? 0;

      totalObservations = totalN;
      replicateCounts = Array.from({ length: effCols }, (_, ci) =>
        mat.reduce((acc, row) => acc + (row[ci] ?? 0), 0),
      );

      // Compute minimum expected cell count
      const rowSums = mat.map((r) => r.reduce((a, b) => a + b, 0));
      const colSums = Array.from({ length: effCols }, (_, ci) =>
        mat.reduce((acc, r) => acc + (r[ci] ?? 0), 0),
      );
      let minExpected = Infinity;
      let cellsBelow5 = 0;
      for (let r = 0; r < effRows; r++) {
        for (let c = 0; c < effCols; c++) {
          const exp = totalN > 0 ? (rowSums[r]! * colSums[c]!) / totalN : 0;
          if (exp < minExpected) minExpected = exp;
          if (exp < 5) cellsBelow5++;
        }
      }

      if (effRows === 2 && effCols === 2 && (totalN <= 1000 || minExpected < 5)) {
        chosenSpec = {
          kind: 'contingency',
          method: 'fisher_exact',
          ciMethod: 'baptista_pike',
          alpha,
        };
        analysisName = "Fisher's Exact Test (Baptista-Pike OR CI)";
        rationale.push(
          `Detected 2×2 contingency table (N = ${totalN}, min expected count = ${Number.isFinite(minExpected) ? minExpected.toFixed(1) : '0'}).`,
        );
        rationale.push(
          "Selected exact two-sided Fisher's exact test with Baptista-Pike exact conditional odds-ratio confidence intervals.",
        );
        rejectedAlternatives.push({
          method: "Pearson's Chi-square with Yates' correction",
          reason: "Asymptotic approximation is less accurate than exact hypergeometric probabilities, and Yates' correction is overly conservative.",
        });
      } else {
        chosenSpec = {
          kind: 'contingency',
          method: 'chi_square',
          yatesCorrection: false,
          ciMethod: 'baptista_pike',
          alpha,
        };
        analysisName = "Pearson's Chi-Square Test";
        rationale.push(
          `Detected ${effRows}×${effCols} contingency table (N = ${totalN}); selected Pearson's chi-square test of independence.`,
        );
        if (cellsBelow5 > 0.2 * effRows * effCols) {
          warnings.push(
            `${cellsBelow5}/${effRows * effCols} contingency cells have expected count < 5; asymptotic chi-square p-value should be interpreted cautiously.`,
          );
        }
        rejectedAlternatives.push({
          method: "Yates' continuity-corrected Chi-square",
          reason: "Yates' correction is only defined for 2×2 tables and over-penalizes power.",
        });
      }

      optimalPlotSpec = createDefaultPlotSpec({
        id: primaryPlotId,
        name: `${ct.name} — Contingency Plot`,
        title: ct.name,
        sourceId: ct.id,
        kind: 'contingency',
        analysisIds: [primaryAnalysisId],
        palette: 'okabe_ito',
        journalPreset,
        widthMm: dims.widthMm,
        heightMm: dims.heightMm,
        xTitle: ct.rowFactorName ?? 'Category',
        yTitle: 'Count',
      });
      optimalPlotSpec.legend = { visible: true, position: 'outside_top', frame: false };
      break;
    }

    // ------------------------------------------------------------------------
    // 7. Parts of Whole Table -> Composition Summary + Parts-of-Whole Plot
    // ------------------------------------------------------------------------
    case 'parts_of_whole': {
      const pow = table as PartsOfWholeTable;
      groupCount = pow.slices.length;
      replicateCounts = pow.slices.map((s) => {
        const v = getEffectiveCellValue(pow, { columnId: s.id, subcolumnIndex: 0, rowIndex: 0 });
        if (typeof v === 'number' && Number.isFinite(v)) {
          totalObservations++;
          return 1;
        }
        missingCount++;
        return 0;
      });
      chosenSpec = { kind: 'descriptive', alpha };
      analysisName = 'Parts-of-Whole Composition Summary';
      rationale.push(
        `Detected Parts-of-Whole proportional table with ${pow.slices.length} slices; computed compositional fractions and publication chart.`,
      );
      rejectedAlternatives.push({
        method: 'Parametric mean comparison',
        reason: 'Single compositional proportions lack replicate variance; compare categorical counts with a Contingency table if group comparisons are needed.',
      });
      optimalPlotSpec = createDefaultPlotSpec({
        id: primaryPlotId,
        name: `${pow.name} — Composition`,
        title: pow.name,
        sourceId: pow.id,
        kind: 'parts_of_whole',
        analysisIds: [primaryAnalysisId],
        palette: 'okabe_ito',
        journalPreset,
        widthMm: dims.widthMm,
        heightMm: dims.heightMm,
      });
      optimalPlotSpec.legend = { visible: true, position: 'outside_right', frame: false };
      break;
    }

    // ------------------------------------------------------------------------
    // 8. Multiple Variables Table -> PCA + FDR-Adjusted Correlation Matrix
    // ------------------------------------------------------------------------
    case 'multiple_variables': {
      const mv = table as MultipleVariablesTable;
      const numCols = mv.columns.filter((c) => c.kind === 'numeric');
      const catCols = mv.columns.filter((c) => c.kind === 'categorical' || c.kind === 'ordinal');
      groupCount = numCols.length;
      const numGroups = numCols.map((c) => {
        const vals = getEffectiveNumericValues(mv, c.id, 0);
        totalObservations += vals.length;
        const nRows = c.values.length;
        missingCount += Math.max(0, nRows - vals.length);
        return { id: c.id, name: c.name, values: vals };
      });
      replicateCounts = numGroups.map((g) => g.values.length);
      const maxRowLen = Math.max(0, ...numCols.map((c) => c.values.length));
      let completeRows = 0;
      if (numCols.length > 0) {
        for (let r = 0; r < maxRowLen; r++) {
          let allFinite = true;
          for (const c of numCols) {
            const v = getEffectiveCellValue(mv, { columnId: c.id, subcolumnIndex: 0, rowIndex: r });
            if (typeof v !== 'number' || !Number.isFinite(v)) {
              allFinite = false;
              break;
            }
          }
          if (allFinite) completeRows++;
        }
      }

      const diag = inspectContinuousGroups(numGroups, alpha, routQPercent);
      normalityPassed = diag.normalityPassed;
      normalityDetails = diag.normalityDetails;
      routOutlierCount = diag.routOutlierCount;

      const corrMethod: 'pearson' | 'spearman' =
        normalityPassed === false || options.preferNonparametric ? 'spearman' : 'pearson';

      if (numCols.length >= 3 && completeRows >= 3 && intent !== 'correlation') {
        chosenSpec = {
          kind: 'pca',
          columnIds: numCols.map((c) => c.id),
          standardize: true,
          ...(catCols[0] ? { groupColumnId: catCols[0].id } : {}),
        };
        analysisName = 'Principal Component Analysis (Standardized SVD)';
        rationale.push(
          `Detected multivariate matrix (${completeRows} complete samples × ${numCols.length} numeric features${catCols[0] ? `, grouped by "${catCols[0].name}"` : ''}).`,
        );
        rationale.push(
          `Selected z-standardized PCA plus companion ${corrMethod === 'pearson' ? 'Pearson' : 'Spearman'} correlation matrix with Benjamini-Hochberg FDR multiplicity adjustment.`,
        );
        rejectedAlternatives.push({
          method: 'Unstandardized covariance PCA',
          reason: 'Variables on different physical scales would dominate PC1; z-standardization weights all features equally.',
        });
        rejectedAlternatives.push({
          method: 'Uncorrected pairwise correlations',
          reason: `Testing ${(numCols.length * (numCols.length - 1)) / 2} variable pairs without FDR adjustment inflates false discoveries.`,
        });

        const corrId = `an-auto-corr-${mv.id}`;
        companionSpecs.push({
          idSuffix: 'corr',
          name: `${corrMethod === 'pearson' ? 'Pearson' : 'Spearman'} Correlation Matrix (BH-FDR)`,
          spec: {
            kind: 'correlation',
            method: corrMethod,
            columnIds: numCols.map((c) => c.id),
            fdrAdjust: true,
            alpha,
          },
        });

        optimalPlotSpec = createDefaultPlotSpec({
          id: primaryPlotId,
          name: `${mv.name} — PCA Biplot`,
          title: `${mv.name} (PCA)`,
          sourceId: mv.id,
          kind: 'pca_biplot',
          analysisIds: [primaryAnalysisId],
          palette: 'okabe_ito',
          journalPreset,
          widthMm: dims.widthMm,
          heightMm: Math.max(dims.heightMm, 72),
          xTitle: 'PC1',
          yTitle: 'PC2',
        });

        companionPlots.push(
          createDefaultPlotSpec({
            id: `plot-auto-corr-${mv.id}`,
            name: `${mv.name} — Correlation Heatmap`,
            title: `${mv.name} (${corrMethod === 'pearson' ? 'Pearson r' : 'Spearman ρ'})`,
            sourceId: mv.id,
            kind: 'heatmap',
            analysisIds: [corrId],
            palette: 'okabe_ito',
            journalPreset,
            widthMm: dims.widthMm,
            heightMm: Math.max(dims.heightMm, 74),
          }),
        );
      } else if (numCols.length >= 2) {
        chosenSpec = {
          kind: 'correlation',
          method: corrMethod,
          columnIds: numCols.map((c) => c.id),
          fdrAdjust: true,
          alpha,
        };
        analysisName = `${corrMethod === 'pearson' ? 'Pearson' : 'Spearman'} Correlation Matrix (BH-FDR)`;
        rationale.push(
          `Selected ${corrMethod} correlation with Benjamini-Hochberg FDR adjustment based on Shapiro-Wilk normality screening.`,
        );
        optimalPlotSpec = createDefaultPlotSpec({
          id: primaryPlotId,
          name: `${mv.name} — Correlation Heatmap`,
          title: mv.name,
          sourceId: mv.id,
          kind: 'heatmap',
          analysisIds: [primaryAnalysisId],
          palette: 'okabe_ito',
          journalPreset,
          widthMm: dims.widthMm,
          heightMm: Math.max(dims.heightMm, 74),
        });
      } else {
        chosenSpec = { kind: 'descriptive', alpha };
        analysisName = 'Descriptive Summary';
        rationale.push('Fewer than 2 numeric columns available; computed descriptive summary.');
        optimalPlotSpec = createDefaultPlotSpec({
          id: primaryPlotId,
          name: `${mv.name} — Summary Plot`,
          title: mv.name,
          sourceId: mv.id,
          kind: 'column',
          representation: 'points_mean_sd',
          analysisIds: [primaryAnalysisId],
          errorBar: 'sd',
          palette: 'okabe_ito',
          journalPreset,
          widthMm: dims.widthMm,
          heightMm: dims.heightMm,
        });
      }
      break;
    }
  }

  // Construct primary & companion AnalysisNodes and evaluate immediately
  const analysisNode: AnalysisNode = {
    id: primaryAnalysisId,
    name: analysisName,
    sourceId: table.id,
    spec: chosenSpec,
    enabled: true,
  };

  const companionAnalyses: AnalysisNode[] = companionSpecs.map((cs) => ({
    id: `an-auto-${cs.idSuffix}-${table.id}`,
    name: cs.name,
    sourceId: table.id,
    spec: cs.spec,
    enabled: true,
  }));

  const evaluatedResult = evaluateAnalysisNode(analysisNode, table);
  const companionResults: AnalysisResult[] = companionAnalyses.map((node) =>
    evaluateAnalysisNode(node, table),
  );

  // Additional general warnings from inspection
  if (
    table.kind !== 'parts_of_whole' &&
    table.kind !== 'contingency' &&
    replicateCounts.length > 0 &&
    Math.min(...replicateCounts) > 0 &&
    Math.min(...replicateCounts) < 3
  ) {
    warnings.push(
      `Underpowered sample size: smallest group has n = ${Math.min(...replicateCounts)} (< 3). Increase biological replicates before publication.`,
    );
  }
  if (routOutlierCount > 0 && table.kind !== 'xy') {
    warnings.push(
      `ROUT (Q = ${routQPercent}%) flagged ${routOutlierCount} candidate outlier${routOutlierCount === 1 ? '' : 's'} in "${table.name}". Review raw observations before applying non-destructive exclusions.`,
    );
  }

  const methodsParagraph = generateMethodsParagraph(analysisNode, evaluatedResult, {
    table,
    linkedPlots: [optimalPlotSpec],
  });

  const { headlineSummary, findings } = buildFindingsAndHeadline(
    table,
    analysisName,
    evaluatedResult,
    companionResults,
  );

  if (recommendedNextSteps.length === 0) {
    recommendedNextSteps.push('Run Reviewer #2 Integrity Audit before exporting manuscript figures.');
    recommendedNextSteps.push('Export results & reproducible R/Python code via Multi-ELN Hub (Notion, Obsidian, Benchling, .eln RO-Crate, or Overleaf LaTeX).');
  }

  const inspection: AutoAnalyzeInspection = {
    tableId: table.id,
    tableName: table.name,
    tableKind: table.kind,
    groupCount,
    replicateCounts,
    minReplicates: replicateCounts.length > 0 ? Math.min(...replicateCounts) : 0,
    maxReplicates: replicateCounts.length > 0 ? Math.max(...replicateCounts) : 0,
    totalObservations,
    missingCount,
    activeExclusions,
    hasMissingCells,
    matchedOrRepeated,
    normalityPassed,
    normalityDetails,
    homoscedasticityPassed,
    brownForsytheP,
    routOutlierCount,
    suspectedPseudoreplication,
  };

  const applyToWorkspace = (ws: SigCurveWorkspace): SigCurveWorkspace => {
    const nodesToUpsert = [analysisNode, ...companionAnalyses];
    const upsertIds = new Set(nodesToUpsert.map((n) => n.id));
    const nextAnalyses = [
      ...ws.analyses.filter((a) => !upsertIds.has(a.id)),
      ...nodesToUpsert,
    ];

    const plotsToUpsert = [optimalPlotSpec, ...companionPlots];
    const plotIds = new Set(plotsToUpsert.map((p) => p.id));
    const nextPlots = [
      ...ws.plots.filter((p) => !plotIds.has(p.id)),
      ...plotsToUpsert,
    ];

    const nextWs: SigCurveWorkspace = {
      ...ws,
      updatedAt: now,
      analyses: nextAnalyses,
      plots: nextPlots,
      provenance: [
        ...ws.provenance,
        {
          id: `prov-auto-${table.id}-${ws.provenance.length + 1}`,
          timestamp: now,
          actor: 'system',
          action: 'auto_analyze',
          scope: 'analysis',
          channel: 'auto-analyze',
          targetId: table.id,
          summary: headlineSummary,
          details: {
            analysisId: analysisNode.id,
            analysisKind: chosenSpec.kind,
            plotId: optimalPlotSpec.id,
            companionAnalysisIds: companionAnalyses.map((a) => a.id),
          },
        },
      ],
    };

    const evalRes = evaluateWorkspace(nextWs, { now });
    return {
      ...nextWs,
      computedSnapshot: evalRes.snapshot,
    };
  };

  return {
    tableId: table.id,
    tableKind: table.kind,
    analysisName,
    chosenSpec,
    analysisNode,
    companionAnalyses,
    rationale,
    rejectedAlternatives,
    optimalPlotSpec,
    companionPlots,
    evaluatedResult,
    companionResults,
    inspection,
    headlineSummary,
    findings,
    warnings,
    methodsParagraph,
    recommendedNextSteps,
    applyToWorkspace,
  };
}
