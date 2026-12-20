/**
 * Journal-Ready Manuscript Methods Paragraph Generator.
 *
 * Compiles exact, accurate statistical methodology prose from live AnalysisNodes,
 * computed AnalysisResults, source DataTables (including non-destructive exclusion
 * audit logs), and PlotSpecs — zero hand-wavy boilerplate, every number and method
 * name pulled directly from the computed DAG.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  countActiveExclusions,
  type AnalysisNode,
  type AnalysisResult,
  type DataTable,
  type PlotSpec,
  type PostHocMethod,
  type SigCurveWorkspace,
} from '../schema/index.js';
import { getMethodSignatureForAnalysis } from './provenance.js';

export interface MethodsProseOptions {
  readonly softwareVersion?: string;
  readonly includeDataPresentation?: boolean;
  readonly includeExclusions?: boolean;
  readonly includeMethodProvenance?: boolean;
}

const POST_HOC_LABELS: Readonly<Record<PostHocMethod, string>> = {
  tukey: "Tukey's honestly significant difference (HSD)",
  dunnett: "Dunnett's multiple-comparisons",
  sidak: 'Šídák',
  holm_sidak: 'Holm-Šídák',
  bonferroni: 'Bonferroni',
  games_howell: 'Games-Howell',
  dunnett_t3: "Dunnett's T3",
  dunn: "Dunn's rank-sum",
  bh_fdr: 'Benjamini-Hochberg false discovery rate (FDR)',
  bky_fdr: 'two-stage Benjamini-Krieger-Yekutieli adaptive FDR',
};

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

function describeExclusions(table?: DataTable): string | null {
  if (!table) return null;
  const active = table.exclusions.filter((e) => e.active);
  if (active.length === 0) return null;

  let rout = 0;
  let grubbs = 0;
  let manual = 0;
  const rules = new Set<string>();
  for (const ex of active) {
    if (ex.source === 'rout') rout++;
    else if (ex.source === 'grubbs') grubbs++;
    else manual++;
    if (ex.ruleDetail) rules.add(ex.ruleDetail);
  }

  const parts: string[] = [];
  if (rout > 0) parts.push(`${rout} identified by ROUT`);
  if (grubbs > 0) parts.push(`${grubbs} identified by Grubbs' test`);
  if (manual > 0) parts.push(`${manual} manually flagged`);

  const n = active.length;
  const ruleSuffix = rules.size > 0 && rules.size <= 2 ? ` (${Array.from(rules).join('; ')})` : '';
  return `${n} observation${n === 1 ? ' was' : 's were'} excluded non-destructively prior to analysis (${parts.join(', ')}${ruleSuffix}), preserving all raw source values in the audit trail.`;
}

function describePlotPresentation(plots: readonly PlotSpec[], table?: DataTable): string | null {
  if (plots.length === 0) return null;
  const primary = plots[0]!;
  if (primary.kind === 'superplot' || primary.representation === 'superplot') {
    return 'Data are presented as SuperPlots showing color-coded technical observations overlaid with biological replicate means and grand mean ± SD.';
  }
  if (primary.kind === 'survival') {
    return 'Survival curves are displayed as Kaplan-Meier product-limit estimates with right-censoring ticks, asymmetric log-log 95% confidence bands, and aligned number-at-risk tables.';
  }
  if (primary.kind === 'xy') {
    if (table?.kind !== 'xy' || table.id !== primary.sourceId) return null;
    const format = table.subcolumnFormat;
    if (format !== 'replicates') {
      if (primary.errorBar === 'none') return 'XY plots show the table means without error bars.';
      // The renderer uses the supplied half-width directly, regardless of the selected error style.
      const errors = {
        mean_sd_n: 'standard deviations',
        mean_sem_n: 'standard errors',
        mean_ci_n: 'confidence intervals',
      };
      return `XY plots show the means and ${errors[format]} from the plotted table.`;
    }
    if (primary.errorBar === 'none') return 'XY plots show individual observations without error bars.';
    if (primary.errorBar === 'range') return 'XY replicates are summarized by the mean with min–max range.';
  }
  const errMap: Record<PlotSpec['errorBar'], string> = {
    sd: 'mean ± SD',
    sem: 'mean ± SEM',
    ci95: 'mean with 95% confidence interval',
    iqr: 'median with interquartile range (IQR)',
    range: 'median with min–max range',
    none: 'summary centers without error bars',
  };
  if (primary.kind === 'xy') return `XY replicates are summarized by the ${errMap[primary.errorBar ?? 'sd']}.`;
  const showsPoints =
    primary.representation === 'points_mean_sd' ||
    primary.representation === 'points_mean_sem' ||
    primary.representation === 'points_median_iqr' ||
    primary.representation === 'bar_points_sd' ||
    primary.representation === 'bar_points_sem' ||
    primary.representation === 'box_points' ||
    primary.representation === 'violin_points' ||
    primary.representation === 'raincloud';

  if (showsPoints) {
    return `Continuous data are plotted as individual observations overlaid with ${errMap[primary.errorBar]}.`;
  }
  return `Summary values are plotted as ${errMap[primary.errorBar]}.`;
}

/**
 * Generate a publication-ready Methods paragraph for a single AnalysisNode & AnalysisResult.
 */
export function generateMethodsParagraph(
  node: AnalysisNode,
  result: AnalysisResult,
  context: {
    readonly table?: DataTable;
    readonly linkedPlots?: readonly PlotSpec[];
    readonly plotTable?: DataTable;
    readonly options?: MethodsProseOptions;
  } = {},
): string {
  const version = context.options?.softwareVersion ?? '0.2.0';
  const includeExclusions = context.options?.includeExclusions ?? true;
  const includePresentation = context.options?.includeDataPresentation ?? true;
  const includeMethodProvenance = context.options?.includeMethodProvenance ?? true;

  const sentences: string[] = [];
  sentences.push(
    `Statistical analysis ("${node.name}") was performed using SigCurve (v${version}).`,
  );

  switch (result.kind) {
    case 'descriptive': {
      const nList = result.groups.map((g) => `${g.groupName} (n = ${g.n})`).join(', ');
      sentences.push(
        `Descriptive statistics including mean, SD, SEM, median, IQR, and ${(result.ciLevel * 100).toFixed(0)}% confidence intervals were computed for ${nList}.`,
      );
      break;
    }

    case 'assumptions': {
      const testsUsed: string[] = [];
      if (result.perGroup.some((g) => g.shapiroWilk)) testsUsed.push('Shapiro-Wilk');
      if (result.perGroup.some((g) => g.dagostinoPearson)) testsUsed.push("D'Agostino-Pearson K²");
      if (result.perGroup.some((g) => g.andersonDarling)) testsUsed.push('Anderson-Darling');
      if (testsUsed.length > 0) {
        sentences.push(
          `Normality was evaluated per group using the ${testsUsed.join(', ')} test${testsUsed.length > 1 ? 's' : ''} (alpha = ${result.alpha}).`,
        );
      }
      const varTests: string[] = [];
      if (result.homoscedasticity?.brownForsythe) varTests.push('Brown-Forsythe');
      if (result.homoscedasticity?.levene) varTests.push('Levene');
      if (result.homoscedasticity?.bartlett) varTests.push("Bartlett's");
      if (varTests.length > 0) {
        sentences.push(
          `Homogeneity of variances across groups was assessed via ${varTests.join(' and ')} test${varTests.length > 1 ? 's' : ''}.`,
        );
      }
      break;
    }

    case 'outliers': {
      const totalFlagged = result.perGroup.reduce(
        (acc, g) => acc + g.detected.filter((d) => d.flagged).length,
        0,
      );
      if (result.method === 'rout') {
        sentences.push(
          `Potential outliers were screened using the ROUT method (Motulsky & Brown, 2006) with Lorentzian robust fitting and a false discovery rate threshold of Q = ${result.qPercent ?? 1}%, identifying ${totalFlagged} candidate outlier${totalFlagged === 1 ? '' : 's'}.`,
        );
      } else {
        sentences.push(
          `Outlier screening was conducted using Grubbs' extreme Studentized deviate test (two-sided alpha = ${result.alpha ?? 0.05}), identifying ${totalFlagged} candidate outlier${totalFlagged === 1 ? '' : 's'}.`,
        );
      }
      break;
    }

    case 'one_sample_test': {
      const methodLabel =
        result.method === 'one_sample_t'
          ? 'one-sample Student t-test'
          : 'one-sample Wilcoxon signed-rank test';
      const tailLabel = result.tail === 'two_sided' ? 'two-sided' : `one-sided (${result.tail})`;
      sentences.push(
        `Group distributions were compared against the hypothetical value using a ${tailLabel} ${methodLabel} (alpha = ${result.alpha}).`,
      );
      break;
    }

    case 'two_sample_test': {
      const methodNames: Record<typeof result.method, string> = {
        student_t: "unpaired two-sample Student's t-test (assuming equal variances)",
        welch_t: "unpaired Welch's t-test (not assuming equal variances; Welch-Satterthwaite degrees of freedom)",
        paired_t: 'paired Student t-test',
        ratio_paired_t: 'ratio paired t-test on log-transformed pairs (reporting geometric mean ratio)',
        mann_whitney: 'nonparametric Mann-Whitney U test with Hodges-Lehmann shift estimate',
        wilcoxon_signed_rank: 'nonparametric Wilcoxon matched-pairs signed-rank test',
      };
      const tailLabel = result.tail === 'two_sided' ? 'two-sided' : `one-sided (${result.tail})`;
      const effectParts: string[] = [];
      if (result.effectSize.hedgesG !== undefined && Number.isFinite(result.effectSize.hedgesG)) {
        effectParts.push(`Hedges' g = ${fmtNum(result.effectSize.hedgesG, 2)}`);
      } else if (result.effectSize.cohensD !== undefined && Number.isFinite(result.effectSize.cohensD)) {
        effectParts.push(`Cohen's d = ${fmtNum(result.effectSize.cohensD, 2)}`);
      }
      if (result.effectSize.rankBiserialR !== undefined && Number.isFinite(result.effectSize.rankBiserialR)) {
        effectParts.push(`rank-biserial r = ${fmtNum(result.effectSize.rankBiserialR, 2)}`);
      }
      if (result.effectSize.geometricMeanRatio !== undefined && Number.isFinite(result.effectSize.geometricMeanRatio)) {
        effectParts.push(`geometric mean ratio = ${fmtNum(result.effectSize.geometricMeanRatio, 3)}`);
      }
      const statStr =
        result.df !== undefined
          ? `${result.statisticName}(${fmtNum(result.df, 2)}) = ${fmtNum(result.statistic, 3)}`
          : `${result.statisticName} = ${fmtNum(result.statistic, 3)}`;
      sentences.push(
        `Comparison between ${result.groupAName} (n = ${result.nA}) and ${result.groupBName} (n = ${result.nB}) used a ${tailLabel} ${methodNames[result.method]} (alpha = ${result.alpha}), yielding ${statStr}, p ${fmtP(result.pValue)}${effectParts.length > 0 ? ` (${effectParts.join(', ')})` : ''}.`,
      );
      break;
    }

    case 'one_way_anova': {
      const methodNames: Record<typeof result.method, string> = {
        ordinary: 'ordinary one-way ANOVA',
        welch: "Welch's one-way ANOVA",
        brown_forsythe: 'Brown-Forsythe one-way ANOVA',
        rm_one_way: 'one-way repeated-measures ANOVA',
        kruskal_wallis: 'nonparametric Kruskal-Wallis test',
        friedman: 'nonparametric Friedman repeated-measures test',
      };
      const k = result.groupSummaries.length;
      const nRange = result.groupSummaries.map((g) => g.n);
      const minN = Math.min(...nRange);
      const maxN = Math.max(...nRange);
      const nDesc = minN === maxN ? `n = ${minN} per group` : `n = ${minN}–${maxN} per group`;

      let sphDesc = '';
      if (result.sphericity && result.sphericity.appliedCorrection !== 'none') {
        const label =
          result.sphericity.appliedCorrection === 'geisser_greenhouse'
            ? `Geisser-Greenhouse correction (epsilon = ${result.sphericity.epsilonGG.toFixed(3)})`
            : `Huynh-Feldt correction (epsilon = ${result.sphericity.epsilonHF.toFixed(3)})`;
        sphDesc = ` with ${label}`;
      }

      const dfStr =
        result.omnibus.df2 !== undefined
          ? `(${fmtNum(result.omnibus.df1, 2)}, ${fmtNum(result.omnibus.df2, 2)})`
          : `(${fmtNum(result.omnibus.df1, 2)})`;
      const effStr =
        result.effectSize?.etaSquared !== undefined
          ? `, eta² = ${result.effectSize.etaSquared.toFixed(3)}`
          : '';
      sentences.push(
        `Differences across ${k} groups (${nDesc}) were analyzed by ${methodNames[result.method]}${sphDesc} (${result.omnibus.statisticName}${dfStr} = ${fmtNum(result.omnibus.statistic, 3)}, p ${fmtP(result.omnibus.pValue)}${effStr}; alpha = ${result.alpha}).`,
      );
      if (result.postHoc) {
        sentences.push(
          `Post-hoc multiple comparisons were adjusted using ${POST_HOC_LABELS[result.postHoc.method]} correction (family-wise alpha = ${result.postHoc.alpha}).`,
        );
      }
      break;
    }

    case 'two_way_anova': {
      const modeDesc =
        result.method === 'ordinary_type3'
          ? 'ordinary two-way ANOVA using Type III sums of squares'
          : `two-way repeated-measures ANOVA (${result.method.replace('_', ' ')}) with Type III sums of squares`;
      const interaction = result.effects.find((e) => e.source === 'interaction');
      const interDesc =
        interaction && interaction.f !== undefined && interaction.pValue !== undefined
          ? ` (interaction F = ${fmtNum(interaction.f, 3)}, p ${fmtP(interaction.pValue)})`
          : '';
      sentences.push(
        `Two-factor comparisons were evaluated via ${modeDesc}${interDesc} at alpha = ${result.alpha}.`,
      );
      if (result.postHoc) {
        sentences.push(
          `Simple-effect pairwise contrasts were controlled for multiplicity using ${POST_HOC_LABELS[result.postHoc.method]}.`,
        );
      }
      break;
    }

    case 'reml_mixed': {
      const dfLabel =
        result.dfMethod === 'satterthwaite'
          ? 'Satterthwaite denominator degrees of freedom'
          : 'Geisser-Greenhouse degrees of freedom';
      sentences.push(
        `Repeated-measures data (accommodating missing observations) were analyzed by restricted maximum likelihood (REML) linear mixed-effects modeling (${result.design.replace(/_/g, ' ')}) with subject random effects and ${dfLabel} (alpha = ${result.alpha}).`,
      );
      if (result.singularBoundary) {
        sentences.push(
          'Random-effect variance converged at the zero boundary (singular fit), which was retained without dropping the random-effect specification.',
        );
      }
      if (result.postHoc) {
        sentences.push(
          `Estimated marginal means were contrasted with ${POST_HOC_LABELS[result.postHoc.method]} multiplicity adjustment.`,
        );
      }
      break;
    }

    case 'nested_model': {
      const testLabel =
        result.method === 'nested_t' ? 'hierarchical nested t-test' : 'hierarchical nested one-way ANOVA';
      const nBioTotal = result.groupSummaries.reduce((a, g) => a + g.nBioReplicates, 0);
      const nTechTotal = result.groupSummaries.reduce((a, g) => a + g.nTechTotal, 0);
      sentences.push(
        `To avoid pseudoreplication, nested observations (${nTechTotal} technical measurements across ${nBioTotal} biological replicates in ${result.groupSummaries.length} groups) were analyzed with a REML ${testLabel} (ICC = ${(result.icc * 100).toFixed(1)}%, ${result.fixedEffect.statisticName}(${fmtNum(result.fixedEffect.dfNum, 1)}, ${fmtNum(result.fixedEffect.dfDen, 1)}) = ${fmtNum(result.fixedEffect.statistic, 3)}, p ${fmtP(result.fixedEffect.pValue)}; alpha = ${result.alpha}).`,
      );
      if (result.postHoc) {
        sentences.push(
          `Between-group contrasts were adjusted with ${POST_HOC_LABELS[result.postHoc.method]}.`,
        );
      }
      break;
    }

    case 'contingency': {
      const methodLabel =
        result.method === 'fisher_exact'
          ? "Fisher's exact test"
          : result.method === 'chi_square_trend'
            ? 'Cochran-Armitage chi-square test for trend'
            : "Pearson's chi-square test";
      const orDesc = result.effectSizes?.oddsRatio
        ? ` (OR = ${fmtNum(result.effectSizes.oddsRatio.estimate, 3)}, 95% CI [${fmtNum(result.effectSizes.oddsRatio.ciLower, 3)}, ${fmtNum(result.effectSizes.oddsRatio.ciUpper, 3)}] via ${result.effectSizes.oddsRatio.method === 'baptista_pike' ? 'Baptista-Pike exact conditional' : 'Woolf logit'} method)`
        : '';
      sentences.push(
        `Categorical associations in the ${result.rows}×${result.cols} contingency table (N = ${result.totalN}) were tested using ${methodLabel} (p ${fmtP(result.pValue)}, alpha = ${result.alpha})${orDesc}.`,
      );
      break;
    }

    case 'survival': {
      const testLabel =
        result.comparisonTest === 'gehan_breslow_wilcoxon'
          ? 'Gehan-Breslow-Wilcoxon test'
          : result.comparisonTest === 'log_rank_trend'
            ? 'log-rank test for trend'
            : 'Mantel-Cox log-rank test';
      const armDesc = result.curves
        .map((c) => `${c.armName} (n = ${c.nTotal}, ${c.nEvents} events)`)
        .join(' vs. ');
      let compStr = '';
      if (result.comparison) {
        compStr = ` Groups were compared via the ${testLabel} (chi² = ${fmtNum(result.comparison.chi2, 3)}, df = ${result.comparison.df}, p ${fmtP(result.comparison.pValue)}).`;
      }
      let hrStr = '';
      if (result.hazardRatio) {
        const mh = result.hazardRatio.mantelHaenszel;
        hrStr = ` The Mantel-Haenszel hazard ratio was ${fmtNum(mh.hr, 3)} (95% CI ${fmtNum(mh.ciLower, 3)}–${fmtNum(mh.ciUpper, 3)}).`;
      }
      sentences.push(
        `Time-to-event outcomes for ${armDesc} were estimated by the Kaplan-Meier product-limit method with Greenwood standard errors and asymmetric log-log 95% confidence bands.${compStr}${hrStr}`,
      );
      break;
    }

    case 'roc': {
      const seLabel = result.seMethod === 'delong' ? 'DeLong' : 'Hanley-McNeil';
      const curveSummary = result.curves
        .map(
          (c) =>
            `${c.name} (AUC = ${c.auc.toFixed(3)}, 95% CI ${c.ciLower.toFixed(3)}–${c.ciUpper.toFixed(3)}, n_control = ${c.nControl}, n_case = ${c.nCase})`,
        )
        .join('; ');
      let cmp = '';
      if (result.comparison) {
        cmp = ` Paired AUC comparison used the two-sided DeLong test (z = ${fmtNum(result.comparison.z, 3)}, p ${fmtP(result.comparison.pValue)}).`;
      }
      sentences.push(
        `Diagnostic discrimination was quantified by receiver operating characteristic (ROC) analysis using ${seLabel} standard errors and Youden's J optimal threshold: ${curveSummary}.${cmp}`,
      );
      break;
    }

    case 'correlation': {
      const methodLabel =
        result.method === 'pearson'
          ? 'Pearson product-moment correlation (r)'
          : result.method === 'spearman'
            ? 'Spearman rank-order correlation (rho)'
            : "Kendall's rank correlation (tau-b)";
      const fdrNote = result.qMatrix
        ? ' with Benjamini-Hochberg FDR adjustment for multiple pairs'
        : '';
      sentences.push(
        `Pairwise associations across ${result.variableIds.length} variables were evaluated using ${methodLabel}${fdrNote} (alpha = ${result.alpha}).`,
      );
      break;
    }

    case 'pca': {
      const prep = result.standardize
        ? 'z-standardized (mean-centered and unit-variance scaled)'
        : 'mean-centered';
      const pc1 = result.varianceExplained[0] !== undefined ? (result.varianceExplained[0] * 100).toFixed(1) : 'N/A';
      const pc2 = result.varianceExplained[1] !== undefined ? (result.varianceExplained[1] * 100).toFixed(1) : 'N/A';
      sentences.push(
        `Principal component analysis (PCA) was performed via singular value decomposition on ${prep} variables (${result.nSamples} samples × ${result.nVariables} variables), with PC1 and PC2 explaining ${pc1}% and ${pc2}% of total variance, respectively.`,
      );
      break;
    }

    case 'nonlinear_regression': {
      const ciLabel =
        result.ciMethod === 'profile_likelihood'
          ? 'asymmetrical profile-likelihood'
          : 'asymptotic Wald';
      const weightNote =
        result.weighting !== 'none' ? ` with ${result.weighting} weighting` : '';
      const robustNote =
        result.robustLoss !== 'none'
          ? ` using iteratively reweighted ${result.robustLoss} robust regression`
          : '';
      const globalNote =
        result.isGlobalFit && result.globalFit && result.globalFit.sharedParameters.length > 0
          ? ` Curves were fit globally with shared ${result.globalFit.sharedParameters.join(', ')} parameters.`
          : '';
      const compNote = result.modelComparison
        ? ` Model selection via ${result.modelComparison.method === 'extra_ss_f' ? 'extra sum-of-squares F-test' : 'corrected Akaike information criterion (AICc)'} favored the ${result.modelComparison.preferredModel} model (Delta AICc = ${result.modelComparison.deltaAicc.toFixed(2)}${result.modelComparison.pValue !== undefined ? `, p ${fmtP(result.modelComparison.pValue)}` : ''}).`
        : '';
      const r2Vals = result.fits.map((f) => f.rSquared).filter(Number.isFinite);
      const r2Note =
        r2Vals.length === 1
          ? ` (R² = ${r2Vals[0]!.toFixed(4)}, n = ${result.fits[0]!.nPoints})`
          : r2Vals.length > 1
            ? ` (R² range ${Math.min(...r2Vals).toFixed(4)}–${Math.max(...r2Vals).toFixed(4)} across ${r2Vals.length} curves)`
            : '';

      if (result.equationId === 'deming' || result.equationId === 'passing_bablok') {
        const regLabel =
          result.equationId === 'deming'
            ? 'Deming Type II linear regression accounting for measurement error in both X and Y'
            : 'Passing-Bablok nonparametric regression with CUSUM linearity testing';
        sentences.push(
          `Method comparison was performed by ${regLabel} (${((1 - result.alpha) * 100).toFixed(0)}% confidence intervals; alpha = ${result.alpha}).`,
        );
      } else {
        sentences.push(
          `Nonlinear curve fitting was performed using damped Levenberg-Marquardt optimization to the ${result.equationName} model (${result.equationFormula})${weightNote}${robustNote}, with ${((1 - result.alpha) * 100).toFixed(0)}% ${ciLabel} confidence intervals${r2Note}.${globalNote}${compNote}`,
        );
      }
      break;
    }
  }

  if (includeMethodProvenance) {
    const sig = result.methodSignature ?? getMethodSignatureForAnalysis(node.spec, result);
    const variantClean = sig.variant.replace(/\.+$/, '');
    const citationClean = sig.citation.replace(/\.+$/, '');
    sentences.push(`Method specification: ${variantClean} (${citationClean}).`);
  }

  if (includeExclusions) {
    const exclText = describeExclusions(context.table);
    if (exclText) sentences.push(exclText);
  }

  if (includePresentation && context.linkedPlots && context.linkedPlots.length > 0) {
    const pres = describePlotPresentation(context.linkedPlots, context.plotTable ?? context.table);
    if (pres) sentences.push(pres);
  }

  return sentences.join(' ');
}

/**
 * Generate a complete manuscript Statistical Methods section covering all
 * enabled analyses, exclusion audits, and figures in a workspace.
 */
export function generateWorkspaceMethodsSection(
  workspace: SigCurveWorkspace,
  results: Readonly<Record<string, AnalysisResult>>,
  resolvedTables: Readonly<Record<string, DataTable>>,
  options: MethodsProseOptions = {},
): {
  readonly fullText: string;
  readonly perAnalysis: Record<string, string>;
} {
  const perAnalysis: Record<string, string> = {};
  const paragraphs: string[] = [];
  const tableFor = (id: string) => resolvedTables[id] ?? workspace.tables.find((t) => t.id === id);

  for (const node of workspace.analyses) {
    if (!node.enabled) continue;
    const res = results[node.id];
    if (!res) continue;
    const table = tableFor(node.sourceId);
    const linkedPlots = workspace.plots.filter((p) => p.analysisIds.includes(node.id));
    const plotTable = linkedPlots[0] && tableFor(linkedPlots[0].sourceId);
    let para = generateMethodsParagraph(node, res, {
      ...(table ? { table } : {}),
      ...(plotTable ? { plotTable } : {}),
      linkedPlots,
      options,
    });
    if (table?.kind === 'xy') {
      const transform = workspace.transforms.find((t) => t.enabled && t.id === node.sourceId);
      if (transform?.steps.length) {
        const step = transform.steps.length === 1 ? transform.steps[0] : undefined;
        const kind = step?.kind === 'log10' || step?.kind === 'ln' ? step.kind + ' ' : '';
        para += ` The analysis used the ${kind}transform “${transform.name}”.`;
      }
    }
    perAnalysis[node.id] = para;
    paragraphs.push(para);
  }

  // If no analyses ran yet, still report table exclusions & figure conventions cleanly
  if (paragraphs.length === 0) {
    const version = options.softwareVersion ?? '0.2.0';
    const fallback: string[] = [
      `Data organization and visualization for "${workspace.name}" were performed using SigCurve (v${version}).`,
    ];
    const totalExcl = workspace.tables.reduce((acc, t) => acc + countActiveExclusions(t), 0);
    if (totalExcl > 0) {
      fallback.push(
        `${totalExcl} cell observation${totalExcl === 1 ? ' was' : 's were'} excluded non-destructively while preserving all raw source values.`,
      );
    }
    const sourceId = workspace.plots[0]?.sourceId;
    const table = sourceId ? tableFor(sourceId) : undefined;
    const pres = describePlotPresentation(workspace.plots, table);
    if (pres) fallback.push(pres);
    paragraphs.push(fallback.join(' '));
  }

  return {
    fullText: paragraphs.join('\n\n'),
    perAnalysis,
  };
}
