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
  summarizeCellAnnotations,
  type AnalysisNode,
  type AnalysisResult,
  type AnalysisSpec,
  type CensoredSubstitutionRule,
  type DataTable,
  type PlotSpec,
  type PostHocMethod,
  type SigCurveWorkspace,
  type TransformNode,
  type TransformStep,
} from '../schema/index.js';
import { getMethodSignatureForAnalysis } from './provenance.js';
import { stripRichTextMarkup } from '../scene/rich-text.js';
import { describeTwoSampleDirection } from '../stats/direction.js';
import { SIGCURVE_ENGINE_VERSION } from '../version.js';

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

/** Join display names for prose, without rich-text markup: `A`, `A and B`, `A, B, and C`. */
function joinNames(names: readonly string[]): string {
  const clean = names.map(stripRichTextMarkup);
  if (clean.length <= 2) return clean.join(' and ');
  return `${clean.slice(0, -1).join(', ')}, and ${clean[clean.length - 1]}`;
}

function fmtCiPct(alpha: number): string {
  const safeAlpha = Number.isFinite(alpha) && alpha > 0 && alpha < 1 ? alpha : 0.05;
  const pct = (1 - safeAlpha) * 100;
  const rounded = Math.round(pct * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : Number(pct.toPrecision(4)).toString();
}

function formatCensoredRuleProse(
  rule: CensoredSubstitutionRule | string | undefined,
  fallbackLimit?: number,
): string {
  switch (rule) {
    case 'half_limit':
      return 'LOD/2';
    case 'limit_div_sqrt2':
      return 'LOD/√2';
    case 'limit':
      return 'the detection/quantitation limit';
    case 'zero':
      return '0';
    case 'constant':
      return fallbackLimit !== undefined && Number.isFinite(fallbackLimit)
        ? String(fallbackLimit)
        : 'a constant';
    case 'exclude':
    default:
      return 'exclusion (NA)';
  }
}

function describeTransformStepKind(step: TransformStep): string {
  switch (step.kind) {
    case 'log10':
      return 'log10';
    case 'ln':
      return 'ln';
    case 'normalize_0_100':
      return '0–100% normalization';
    case 'baseline_subtract':
      return 'baseline subtraction';
    case 'fold_change':
      return 'fold-change';
    case 'ddCt':
      return 'ΔΔCt';
    case 'formula_col':
      return 'formula';
    case 'prune_rows':
      return 'row pruning';
    case 'handle_censored': {
      const parts: string[] = [];
      if (step.leftRule !== 'exclude') {
        parts.push(`left-censored → ${formatCensoredRuleProse(step.leftRule, step.leftFallbackLimit)}`);
      }
      if (step.rightRule && step.rightRule !== 'exclude') {
        parts.push(`right-censored → ${formatCensoredRuleProse(step.rightRule, step.rightFallbackLimit)}`);
      }
      return parts.length > 0
        ? `censored-value substitution (${parts.join('; ')})`
        : 'censored-value handling (excluded)';
    }
    default:
      return String((step as { kind?: string }).kind ?? 'custom');
  }
}

function describeTransformChain(
  workspace: SigCurveWorkspace,
  sourceId: string,
): string | null {
  const chain: TransformNode[] = [];
  const visited = new Set<string>();
  let curId: string | undefined = sourceId;
  while (curId && !visited.has(curId)) {
    visited.add(curId);
    const tr = workspace.transforms.find((t) => t.enabled && t.id === curId);
    if (!tr) break;
    if (tr.steps.length > 0) {
      chain.unshift(tr);
    }
    curId = tr.sourceId;
  }
  if (chain.length === 0) return null;
  if (chain.length === 1) {
    const transform = chain[0]!;
    if (transform.steps.length === 1) {
      const kind = describeTransformStepKind(transform.steps[0]!);
      return `The analysis used the ${kind} transform “${stripRichTextMarkup(transform.name)}”.`;
    }
    const stepSummary = transform.steps.map(describeTransformStepKind).join(', ');
    return `The analysis used the transform “${stripRichTextMarkup(transform.name)}” (${stepSummary}).`;
  }
  const parts = chain.map((tr) => {
    const stepSummary = tr.steps.map(describeTransformStepKind).join(', ');
    return `“${stripRichTextMarkup(tr.name)}” (${stepSummary})`;
  });
  return `The analysis used upstream transforms ${parts.join(' → ')}.`;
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

function describeCensoredHandling(table?: DataTable): string | null {
  if (!table) return null;
  const sentences: string[] = [];

  const meta = table.metadata;
  const subTotal =
    typeof meta?.censoredSubstitutedCount === 'number' ? meta.censoredSubstitutedCount : 0;
  if (subTotal > 0) {
    const leftCount =
      typeof meta?.censoredLeftSubstitutedCount === 'number'
        ? meta.censoredLeftSubstitutedCount
        : 0;
    const rightCount =
      typeof meta?.censoredRightSubstitutedCount === 'number'
        ? meta.censoredRightSubstitutedCount
        : 0;
    const leftRule = typeof meta?.censoredLeftRule === 'string' ? meta.censoredLeftRule : undefined;
    const rightRule = typeof meta?.censoredRightRule === 'string' ? meta.censoredRightRule : undefined;
    const leftFallback =
      typeof meta?.censoredLeftFallbackLimit === 'number' ? meta.censoredLeftFallbackLimit : undefined;
    const rightFallback =
      typeof meta?.censoredRightFallbackLimit === 'number' ? meta.censoredRightFallbackLimit : undefined;

    const clauses: string[] = [];
    if (leftCount > 0) {
      clauses.push(
        `${leftCount} left-censored observation${leftCount === 1 ? '' : 's'} substituted with ${formatCensoredRuleProse(leftRule, leftFallback)}`,
      );
    }
    if (rightCount > 0) {
      clauses.push(
        `${rightCount} right-censored observation${rightCount === 1 ? '' : 's'} substituted with ${formatCensoredRuleProse(rightRule, rightFallback)}`,
      );
    }
    if (clauses.length > 0) {
      sentences.push(
        `Censored values were handled explicitly prior to analysis (${clauses.join('; ')}), while preserving original censored annotations in the raw source table.`,
      );
    }
  }

  const ann = summarizeCellAnnotations(table);
  if (ann.total > 0) {
    const kindParts: string[] = [];
    if (ann.leftCensored > 0) {
      kindParts.push(`${ann.leftCensored} left-censored`);
    }
    if (ann.rightCensored > 0) {
      kindParts.push(`${ann.rightCensored} right-censored`);
    }
    if (ann.nonNumeric > 0) {
      kindParts.push(`${ann.nonNumeric} non-numeric`);
    }
    const sampleNote =
      ann.samples.length > 0 ? ` (e.g., ${ann.samples.join(', ')})` : '';
    sentences.push(
      `${ann.total} ${kindParts.join(', ')} cell annotation${ann.total === 1 ? ' was' : 's were'} preserved verbatim${sampleNote} and omitted from numeric calculations.`,
    );
  }

  return sentences.length > 0 ? sentences.join(' ') : null;
}

function describePlotPresentation(
  plots: readonly PlotSpec[],
  table?: DataTable,
  analysisSpec?: AnalysisSpec,
  analysisResult?: AnalysisResult,
): string | null {
  if (plots.length === 0) return null;
  const primary = plots[0]!;

  // Non-continuous specialized plot kinds must NEVER emit "mean ± SD" continuous-data prose!
  if (primary.kind === 'roc') {
    return 'Diagnostic performance is displayed as ROC curves with optimal Youden J thresholds.';
  }
  if (primary.kind === 'contingency') {
    return 'Categorical counts are plotted as grouped frequency bars.';
  }
  if (primary.kind === 'parts_of_whole') {
    return 'Proportions are displayed as a parts-of-whole donut chart.';
  }
  if (primary.kind === 'heatmap') {
    return 'Pairwise correlations are displayed as a diverging-color heatmap.';
  }
  if (primary.kind === 'pca_biplot') {
    return 'Principal component scores and variable loading vectors are displayed as a PCA biplot.';
  }
  if (primary.kind === 'qq') {
    return 'Observed versus theoretical normal quantiles are displayed as Q–Q plots.';
  }

  if (primary.kind === 'superplot' || primary.representation === 'superplot') {
    const superErrMap: Record<PlotSpec['errorBar'], string> = {
      sd: 'grand mean ± SD',
      sem: 'grand mean ± SEM',
      ci95: 'grand mean with 95% confidence interval',
      iqr: 'grand median with interquartile range (IQR)',
      range: 'grand median with min–max range',
      none: 'grand mean without nested error bars',
    };
    const techPrefix =
      primary.superplot?.showTechDots === false
        ? 'biological replicate means'
        : 'color-coded technical observations overlaid with biological replicate means';
    return `Data are presented as SuperPlots showing ${techPrefix} and ${superErrMap[primary.errorBar ?? 'sd']}.`;
  }

  if (primary.kind === 'survival') {
    const survOpts = primary.survival;
    const ciType = analysisSpec?.kind === 'survival' ? (analysisSpec.ciType ?? 'log_log') : 'log_log';
    const alpha =
      analysisResult?.kind === 'survival'
        ? analysisResult.alpha
        : analysisSpec?.kind === 'survival'
          ? (analysisSpec.alpha ?? 0.05)
          : 0.05;
    const ciPct = fmtCiPct(alpha);
    const features: string[] = [];
    if (survOpts?.showCensorTicks !== false) {
      features.push('right-censoring ticks');
    }
    if (survOpts?.showConfidenceBand !== false && primary.showConfidenceBands !== false) {
      features.push(
        `${ciType === 'asymptotic' ? 'linear Greenwood' : 'asymmetric log-log'} ${ciPct}% confidence bands`,
      );
    }
    if (survOpts?.showMedianLines === true) {
      features.push('median survival drop-lines');
    }
    if (survOpts?.showRiskTable !== false) {
      features.push('aligned number-at-risk tables');
    }
    if (features.length === 0) {
      return 'Survival curves are displayed as Kaplan-Meier product-limit estimates.';
    }
    const featureStr =
      features.length === 1
        ? features[0]!
        : features.length === 2
          ? `${features[0]} and ${features[1]}`
          : `${features.slice(0, -1).join(', ')}, and ${features[features.length - 1]}`;
    return `Survival curves are displayed as Kaplan-Meier product-limit estimates with ${featureStr}.`;
  }

  if (primary.kind === 'xy') {
    if (table?.kind !== 'xy' || table.id !== primary.sourceId) return null;
    const format = table.subcolumnFormat;
    if (format !== 'replicates') {
      if (primary.errorBar === 'none') return 'XY plots show the table means without error bars.';
      // Keep wording synced with xy-intervals.test.ts expectations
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

  // Representation-accurate prose for Column / Grouped plots
  if (primary.representation === 'before_after') {
    return 'Paired observations are plotted as individual points connected across conditions.';
  }
  if (primary.representation === 'box_points') {
    return 'Continuous data are plotted as individual observations overlaid on box-and-whisker plots (median, IQR, and 1.5×IQR Tukey whiskers).';
  }
  if (primary.representation === 'violin_points') {
    return 'Continuous data are plotted as individual observations overlaid on violin density distributions with medians.';
  }
  if (primary.representation === 'raincloud') {
    return 'Continuous data are plotted as raincloud distributions combining half-violin densities, box-and-whisker summaries, and individual observations.';
  }

  const rawErr = primary.errorBar ?? 'sd';
  const effError: PlotSpec['errorBar'] =
    primary.representation === 'points_mean_sem' || primary.representation === 'bar_points_sem'
      ? rawErr !== 'sd'
        ? rawErr
        : 'sem'
      : primary.representation === 'points_median_iqr'
        ? rawErr !== 'sd'
          ? rawErr
          : 'iqr'
        : rawErr;

  const showsPoints =
    primary.representation === 'points_mean_sd' ||
    primary.representation === 'points_mean_sem' ||
    primary.representation === 'points_median_iqr' ||
    primary.representation === 'bar_points_sd' ||
    primary.representation === 'bar_points_sem';

  if (showsPoints) {
    return `Continuous data are plotted as individual observations overlaid with ${errMap[effError]}.`;
  }
  return `Summary values are plotted as ${errMap[effError]}.`;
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
  const version = context.options?.softwareVersion ?? SIGCURVE_ENGINE_VERSION;
  const includeExclusions = context.options?.includeExclusions ?? true;
  const includePresentation = context.options?.includeDataPresentation ?? true;
  const includeMethodProvenance = context.options?.includeMethodProvenance ?? true;

  // An explicit column selection must be named, or the prose reads as if every column was analyzed.
  const hasSelection =
    'columnIds' in node.spec && Array.isArray(node.spec.columnIds) && node.spec.columnIds.length > 0;

  const sentences: string[] = [];
  sentences.push(
    `Statistical analysis ("${stripRichTextMarkup(node.name)}") was performed using SigCurve (v${version}).`,
  );

  switch (result.kind) {
    case 'descriptive': {
      const nList = result.groups.map((g) => `${stripRichTextMarkup(g.groupName)} (n = ${g.n})`).join(', ');
      sentences.push(
        `Descriptive statistics including mean, SD, SEM, median, IQR, and ${(result.ciLevel * 100).toFixed(0)}% confidence intervals were computed for ${nList}.`,
      );
      break;
    }

    case 'assumptions': {
      if (hasSelection) {
        sentences.push(
          `Assumption checks were restricted to the selected columns: ${joinNames(result.perGroup.map((g) => g.groupName))}.`,
        );
      }
      const testsUsed: string[] = [];
      if (result.perGroup.some((g) => g.shapiroWilk)) testsUsed.push('Shapiro-Wilk');
      if (result.perGroup.some((g) => g.dagostinoPearson)) testsUsed.push("D'Agostino-Pearson K²");
      if (result.perGroup.some((g) => g.andersonDarling)) testsUsed.push('Anderson-Darling');
      if (testsUsed.length > 0) {
        sentences.push(
          `Normality was evaluated per group using the ${testsUsed.join(', ')} test${testsUsed.length > 1 ? 's' : ''} (alpha = ${result.alpha}).`,
        );
      }
      if (result.perGroup.some((g) => g.lognormality)) {
        sentences.push(
          'Normal versus lognormal distributional fit was compared per group using corrected Akaike information criterion (AICc) relative likelihood.',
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
      const names = hasSelection ? joinNames(result.perGroup.map((g) => g.groupName)) : '';
      if (result.method === 'rout') {
        sentences.push(
          `Potential outliers${names ? ` in ${names}` : ''} were screened using the ROUT method (Motulsky & Brown, 2006) with Lorentzian robust fitting and a false discovery rate threshold of Q = ${result.qPercent ?? 1}%, identifying ${totalFlagged} candidate outlier${totalFlagged === 1 ? '' : 's'}.`,
        );
      } else {
        sentences.push(
          `Outlier screening${names ? ` of ${names}` : ''} was conducted using Grubbs' extreme Studentized deviate test (two-sided alpha = ${result.alpha ?? 0.05}), identifying ${totalFlagged} candidate outlier${totalFlagged === 1 ? '' : 's'}.`,
        );
      }
      break;
    }

    case 'one_sample_test': {
      const methodLabel =
        result.method === 'one_sample_t'
          ? 'one-sample Student t-test'
          : 'one-sample Wilcoxon signed-rank test';
      // Every group is tested against the same value, so any result can supply it.
      const reference = result.results[0]?.hypotheticalMean;
      const against = reference === undefined ? 'the hypothetical value' : `the hypothetical value of ${reference}`;
      const tailLabel =
        result.tail === 'two_sided' ? 'two-sided' : `one-sided (${result.tail} than ${reference ?? 'the hypothetical value'})`;
      sentences.push(
        `Group distributions${hasSelection ? ` (${joinNames(result.results.map((r) => r.groupName))})` : ''} were compared against ${against} using a ${tailLabel} ${methodLabel} (alpha = ${result.alpha}).`,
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
      const { alternative } = describeTwoSampleDirection(
        result.method,
        result.tail,
        stripRichTextMarkup(result.groupAName),
        stripRichTextMarkup(result.groupBName),
      );
      const tailLabel = alternative === null ? 'two-sided' : `one-sided (${result.tail}, ${alternative})`;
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
        `Comparison between ${stripRichTextMarkup(result.groupAName)} (n = ${result.nA}) and ${stripRichTextMarkup(result.groupBName)} (n = ${result.nB}) used a ${tailLabel} ${methodNames[result.method]} (alpha = ${result.alpha}), yielding ${statStr}, p ${fmtP(result.pValue)}${effectParts.length > 0 ? ` (${effectParts.join(', ')})` : ''}.`,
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
        `Differences across ${k} groups (${hasSelection ? `${joinNames(result.groupSummaries.map((g) => g.groupName))}; ` : ''}${nDesc}) were analyzed by ${methodNames[result.method]}${sphDesc} (${result.omnibus.statisticName}${dfStr} = ${fmtNum(result.omnibus.statistic, 3)}, p ${fmtP(result.omnibus.pValue)}${effStr}; alpha = ${result.alpha}).`,
      );
      if (result.postHoc) {
        const isFdr =
          result.postHoc.method === 'bh_fdr' || result.postHoc.method === 'bky_fdr';
        const thresholdDesc = isFdr
          ? `false discovery rate Q = ${result.postHoc.alpha}`
          : `family-wise alpha = ${result.postHoc.alpha}`;
        sentences.push(
          `Post-hoc multiple comparisons were adjusted using ${POST_HOC_LABELS[result.postHoc.method]} correction (${thresholdDesc}).`,
        );
      }
      break;
    }

    case 'two_way_anova': {
      const ssLabel = result.ssType === 'II' ? 'Type II' : 'Type III';
      const modeDesc =
        result.method === 'ordinary_type3'
          ? `ordinary two-way ANOVA using ${ssLabel} sums of squares`
          : `two-way repeated-measures ANOVA (${result.method.replace('_', ' ')}) with ${ssLabel} sums of squares`;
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
      const statNotation =
        result.method === 'nested_t' || result.fixedEffect.statisticName === 't'
          ? `t(${fmtNum(result.fixedEffect.dfDen, 1)}) = ${fmtNum(result.fixedEffect.statistic, 3)}`
          : `${result.fixedEffect.statisticName}(${fmtNum(result.fixedEffect.dfNum, 1)}, ${fmtNum(result.fixedEffect.dfDen, 1)}) = ${fmtNum(result.fixedEffect.statistic, 3)}`;
      sentences.push(
        `To avoid pseudoreplication, nested observations (${nTechTotal} technical measurements across ${nBioTotal} biological replicates in ${result.groupSummaries.length} groups) were analyzed with a REML ${testLabel} (ICC = ${(result.icc * 100).toFixed(1)}%, ${statNotation}, p ${fmtP(result.fixedEffect.pValue)}; alpha = ${result.alpha}).`,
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
      const ciPct = fmtCiPct(result.alpha);
      const orDesc = result.effectSizes?.oddsRatio
        ? ` (OR = ${fmtNum(result.effectSizes.oddsRatio.estimate, 3)}, ${ciPct}% CI [${fmtNum(result.effectSizes.oddsRatio.ciLower, 3)}, ${fmtNum(result.effectSizes.oddsRatio.ciUpper, 3)}] via ${result.effectSizes.oddsRatio.method === 'baptista_pike' ? 'Baptista-Pike exact conditional' : 'Woolf logit'} method)`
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
      const ciType = node.spec.kind === 'survival' ? (node.spec.ciType ?? 'log_log') : 'log_log';
      const ciBandLabel =
        ciType === 'asymptotic' ? 'linear asymptotic Greenwood' : 'asymmetric log-log';
      const ciPct = fmtCiPct(result.alpha);
      const armDesc = result.curves
        .map((c) => `${stripRichTextMarkup(c.armName)} (n = ${c.nTotal}, ${c.nEvents} events)`)
        .join(' vs. ');
      let compStr = '';
      if (result.comparison) {
        compStr = ` Groups were compared via the ${testLabel} (chi² = ${fmtNum(result.comparison.chi2, 3)}, df = ${result.comparison.df}, p ${fmtP(result.comparison.pValue)}).`;
      }
      let hrStr = '';
      if (result.hazardRatio && Number.isFinite(result.hazardRatio.mantelHaenszel.hr)) {
        const mh = result.hazardRatio.mantelHaenszel;
        hrStr = ` The Mantel-Haenszel hazard ratio was ${fmtNum(mh.hr, 3)} (${ciPct}% CI ${fmtNum(mh.ciLower, 3)}–${fmtNum(mh.ciUpper, 3)}).`;
      }
      sentences.push(
        `Time-to-event outcomes for ${armDesc} were estimated by the Kaplan-Meier product-limit method with Greenwood standard errors and ${ciBandLabel} ${ciPct}% confidence bands.${compStr}${hrStr}`,
      );
      break;
    }

    case 'roc': {
      const seLabel = result.seMethod === 'delong' ? 'DeLong' : 'Hanley-McNeil';
      const ciPct = fmtCiPct(result.alpha);
      const curveSummary = result.curves
        .map(
          (c) =>
            `${stripRichTextMarkup(c.name)} (AUC = ${c.auc.toFixed(3)}, ${ciPct}% CI ${c.ciLower.toFixed(3)}–${c.ciUpper.toFixed(3)}, n_control = ${c.nControl}, n_case = ${c.nCase})`,
        )
        .join('; ');
      let cmp = '';
      if (result.comparison) {
        const pairedFlag = (result.comparison as { paired?: boolean }).paired === true;
        cmp = ` ${pairedFlag ? 'Paired' : 'Unpaired'} AUC comparison used the two-sided DeLong test (z = ${fmtNum(result.comparison.z, 3)}, p ${fmtP(result.comparison.pValue)}).`;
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
        `Pairwise associations across ${result.variableIds.length} variables${hasSelection ? ` (${joinNames(result.variableNames)})` : ''} were evaluated using ${methodLabel}${fdrNote} (alpha = ${result.alpha}).`,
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
        `Principal component analysis (PCA) was performed via singular value decomposition on ${prep} variables (${hasSelection ? `${joinNames(result.variableNames)}; ` : ''}${result.nSamples} samples × ${result.nVariables} variables), with PC1 and PC2 explaining ${pc1}% and ${pc2}% of total variance, respectively.`,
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
    const censText = describeCensoredHandling(context.table);
    if (censText) sentences.push(censText);
  }

  if (includePresentation && context.linkedPlots && context.linkedPlots.length > 0) {
    const pres = describePlotPresentation(
      context.linkedPlots,
      context.plotTable ?? context.table,
      node.spec,
      result,
    );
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
    const transformSentence = describeTransformChain(workspace, node.sourceId);
    if (transformSentence) {
      para += ` ${transformSentence}`;
    }
    perAnalysis[node.id] = para;
    paragraphs.push(para);
  }

  // If no analyses ran yet, still report table exclusions & figure conventions cleanly
  if (paragraphs.length === 0) {
    const version = options.softwareVersion ?? SIGCURVE_ENGINE_VERSION;
    const fallback: string[] = [
      `Data organization and visualization for "${stripRichTextMarkup(workspace.name)}" were performed using SigCurve (v${version}).`,
    ];
    const totalExcl = workspace.tables.reduce((acc, t) => acc + countActiveExclusions(t), 0);
    if (totalExcl > 0) {
      fallback.push(
        `${totalExcl} cell observation${totalExcl === 1 ? ' was' : 's were'} excluded non-destructively while preserving all raw source values.`,
      );
    }
    const totalAnns = workspace.tables.reduce(
      (acc, t) => acc + summarizeCellAnnotations(t).total,
      0,
    );
    if (totalAnns > 0) {
      fallback.push(
        `${totalAnns} censored or non-numeric cell annotation${totalAnns === 1 ? ' was' : 's were'} preserved verbatim in the source tables.`,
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
