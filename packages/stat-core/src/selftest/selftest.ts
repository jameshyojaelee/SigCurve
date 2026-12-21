/**
 * In-App Scientific Self-Test & Verification Certificate Engine.
 *
 * Runs a deterministic, zero-network verification battery directly on the active
 * `@sigcurve/stat-core` engine in < 500 ms covering:
 *  - Official NIST StRD certified nonlinear regression benchmarks
 *    (`Misra1a`, `Chwirut2`, `DanWood`, `Gauss1`, `Lanczos3`, `Hahn1`, `Thurber`)
 *  - Pharmacology 4PL / 5PL, Global Shared Fits, Asymmetrical Profile-Likelihood CIs,
 *    Deming Type II, Passing-Bablok, Safe Custom AST, and Motulsky-Brown (2006) ROUT
 *  - High-precision special functions & exact probability distributions
 *    (lnGamma, Incomplete Beta, Student t, F, Chi-square, Studentized Range, Dunnett)
 *  - R 4.4.1 & SciPy certified biostatistics golden checks
 *
 * Formats audit-ready Markdown and JSON verification certificates for manuscript
 * supplementary materials and regulated lab notebooks.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  chi2Sf,
  dunnettSf,
  fQuantile,
  lnGamma,
  regularizedIncompleteBeta,
  studentizedRangeSf,
  tQuantile,
} from '../math/index.js';
import { SIGCURVE_ENGINE_VERSION, SIGCURVE_SCHEMA_VERSION_CONST } from '../version.js';
import {
  compileCustomEquation,
  compareModels,
  computeProfileLikelihoodCIs,
  demingRegression,
  fitGlobalNonlinear,
  fitNonlinear,
  passingBablokRegression,
} from '../nlreg/index.js';
import {
  baptistaPikeOrCI,
  compareSurvivalCurves,
  computeRocCurve,
  fisherExact2x2,
  fitRemlOneWayRM,
  kaplanMeier,
  kruskalWallis,
  mannWhitneyU,
  oneWayAnova,
  pearsonCorrelation,
  routOutliers,
  shapiroWilk,
  studentTTest,
  twoWayAnovaType3,
  welchTTest,
} from '../stats/index.js';
import { NIST_STRD_BENCHMARKS } from './nist-benchmarks.js';

export type SelfTestCategory =
  | 'nist_strd'
  | 'nlreg_pharma'
  | 'math_distributions'
  | 'biostatistics';

export interface SelfTestCheckResult {
  readonly id: string;
  readonly name: string;
  readonly category: SelfTestCategory;
  readonly referenceSource: string;
  readonly metric: string;
  readonly expected: number;
  readonly actual: number;
  readonly error: number;
  readonly tolerance: number;
  readonly passed: boolean;
  readonly elapsedMs: number;
  readonly detail?: string;
}

export interface ScientificSelfTestReport {
  readonly engineName: 'SigCurve @sigcurve/stat-core';
  readonly engineVersion: string;
  readonly schemaVersion: string;
  readonly timestamp: string;
  readonly passed: boolean;
  readonly totalChecks: number;
  readonly passedChecks: number;
  readonly failedChecks: number;
  readonly totalElapsedMs: number;
  readonly maxErrorByCategory: Readonly<Record<string, number>>;
  readonly checks: readonly SelfTestCheckResult[];
}

export interface RunSelfTestOptions {
  readonly engineVersion?: string;
  readonly includeExtendedStats?: boolean;
  readonly now?: string;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function relOrAbsError(actual: number, expected: number): number {
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) {
    return Number.isNaN(actual) && Number.isNaN(expected) ? 0 : Infinity;
  }
  const denom = Math.max(1, Math.abs(expected), Math.abs(actual));
  return Math.abs(actual - expected) / denom;
}

function relError(actual: number, expected: number): number {
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) return Infinity;
  const denom = Math.max(1e-15, Math.abs(expected));
  return Math.abs(actual - expected) / denom;
}

/**
 * Execute the full deterministic scientific self-test suite (< 500 ms).
 */
export function runScientificSelfTest(
  options: RunSelfTestOptions = {},
): ScientificSelfTestReport {
  const tStart = nowMs();
  const checks: SelfTestCheckResult[] = [];

  const record = (
    id: string,
    name: string,
    category: SelfTestCategory,
    referenceSource: string,
    metric: string,
    expected: number,
    actual: number,
    tolerance: number,
    elapsedMs: number,
    useRelative = false,
    detail?: string,
  ): void => {
    const error = useRelative ? relError(actual, expected) : relOrAbsError(actual, expected);
    checks.push({
      id,
      name,
      category,
      referenceSource,
      metric,
      expected,
      actual,
      error,
      tolerance,
      passed: Number.isFinite(error) && error <= tolerance,
      elapsedMs,
      ...(detail ? { detail } : {}),
    });
  };

  // ==========================================================================
  // 1. Official NIST StRD Certified Nonlinear Benchmarks (7 datasets)
  // ==========================================================================
  for (const bench of NIST_STRD_BENCHMARKS) {
    const t0 = nowMs();
    const initMap: Record<string, number> = {};
    for (let i = 0; i < bench.equation.parameters.length; i++) {
      initMap[bench.equation.parameters[i]!.name] = bench.start2[i]!;
    }
    const fit = fitNonlinear(bench.x, bench.y, bench.equation, {
      initialValues: initMap,
      multiStart: false,
      useDefaultBounds: false,
      maxIterations: 800,
      tolerance: 1e-12,
    });
    const elapsed = nowMs() - t0;

    let maxParamRelErr = 0;
    for (let i = 0; i < bench.equation.parameters.length; i++) {
      const pName = bench.equation.parameters[i]!.name;
      const e = relError(fit.parameters[pName]!, bench.certifiedParams[i]!);
      if (e > maxParamRelErr) maxParamRelErr = e;
    }

    record(
      `nist_${bench.id.toLowerCase()}_rss`,
      `NIST StRD ${bench.id} (${bench.difficulty}) — RSS`,
      'nist_strd',
      `NIST StRD ${bench.id} (128-bit certified)`,
      'RSS',
      bench.certifiedRSS,
      fit.ssWeighted,
      1e-6,
      elapsed,
      true,
      `converged=${fit.converged}, iter=${fit.iterations}, maxParamRelErr=${maxParamRelErr.toExponential(2)}`,
    );

    record(
      `nist_${bench.id.toLowerCase()}_params`,
      `NIST StRD ${bench.id} (${bench.difficulty}) — Certified Parameters`,
      'nist_strd',
      `NIST StRD ${bench.id} (128-bit certified)`,
      'max_rel_param_err',
      0,
      maxParamRelErr,
      1e-5,
      0,
      false,
    );
  }

  // ==========================================================================
  // 2. Pharmacology NLReg, Global Fits, Profile CIs, Deming, Custom AST, ROUT
  // ==========================================================================
  {
    // 2a. 4PL Log-Agonist + Asymmetrical Profile-Likelihood CI
    const t0 = nowMs();
    const xs = [-9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5, -4.5, -4, -3.5];
    const trueFn = (xv: number) => 5.0 + 95.0 / (1 + Math.pow(10, (-6.05 - xv) * 1.15));
    const ysExact = xs.map(trueFn);
    const fitExact = fitNonlinear(xs, ysExact, 'log_agonist_4pl');
    const ysNoisy = xs.map((xv, i) => trueFn(xv) + (i % 2 === 0 ? 0.6 : -0.6));
    const fitNoisy = fitNonlinear(xs, ysNoisy, 'log_agonist_4pl');
    const prof = computeProfileLikelihoodCIs(xs, ysNoisy, 'log_agonist_4pl', fitNoisy, {
      parameters: ['LogEC50'],
    });
    const elapsed = nowMs() - t0;

    record(
      'nlreg_4pl_logec50',
      '4PL Dose-Response LogEC50 Exact Recovery',
      'nlreg_pharma',
      'Exact 4PL (Bottom=5, Top=100, LogEC50=-6.05, HillSlope=1.15)',
      'LogEC50',
      -6.05,
      fitExact.parameters.LogEC50!,
      1e-8,
      elapsed,
      false,
      `R²=${fitExact.rSquared.toFixed(6)}, noisyProfileCI=[${prof.parameters.LogEC50?.lower?.toFixed(4)}, ${prof.parameters.LogEC50?.upper?.toFixed(4)}]`,
    );

    const lo = prof.parameters.LogEC50?.lower ?? Number.NaN;
    const hi = prof.parameters.LogEC50?.upper ?? Number.NaN;
    const profValid =
      prof.parameters.LogEC50?.status === 'bounded' &&
      lo < fitNoisy.parameters.LogEC50! &&
      hi > fitNoisy.parameters.LogEC50!
        ? 1
        : 0;
    record(
      'nlreg_profile_ci_bracket',
      'Asymmetrical Profile-Likelihood 95% CI Contour Validity',
      'nlreg_pharma',
      'Exact F_{1,df,0.95} contour',
      'valid_bracket',
      1,
      profValid,
      0,
      0,
    );
  }

  {
    // 2b. Global Shared-Parameter 4PL Fit + Extra Sum-of-Squares F-test
    const t0 = nowMs();
    const x = [-9, -8, -7, -6.5, -6, -5.5, -5, -4, -3];
    const eval4 = (xv: number, ec: number) => 5 + 95 / (1 + Math.pow(10, (ec - xv) * 1.2));
    const yA = x.map((xv) => eval4(xv, -6.8));
    const yB = x.map((xv) => eval4(xv, -5.2));
    const fitSharedAll = fitGlobalNonlinear(
      [
        { id: 'A', x, y: yA },
        { id: 'B', x, y: yB },
      ],
      'log_agonist_4pl',
      { sharedParameters: ['Bottom', 'Top', 'HillSlope', 'LogEC50'] },
    );
    const fitDistinctEC = fitGlobalNonlinear(
      [
        { id: 'A', x, y: yA },
        { id: 'B', x, y: yB },
      ],
      'log_agonist_4pl',
      { sharedParameters: ['Bottom', 'Top', 'HillSlope'] },
    );
    const cmp = compareModels({
      nullModel: {
        n: fitSharedAll.totalN,
        nFreeParams: fitSharedAll.nFreeParams,
        ssWeighted: fitSharedAll.ssWeighted,
        df: fitSharedAll.df,
      },
      altModel: {
        n: fitDistinctEC.totalN,
        nFreeParams: fitDistinctEC.nFreeParams,
        ssWeighted: fitDistinctEC.ssWeighted,
        df: fitDistinctEC.df,
      },
      method: 'extra_ss_f',
    });
    const elapsed = nowMs() - t0;
    const ecShift =
      fitDistinctEC.datasets[1]!.parameters.LogEC50! -
      fitDistinctEC.datasets[0]!.parameters.LogEC50!;
    record(
      'nlreg_global_ec50_shift',
      'Global Shared-Parameter 4PL EC50 Shift + F-Test',
      'nlreg_pharma',
      'Exact delta LogEC50 = 1.60',
      'delta_LogEC50',
      1.6,
      ecShift,
      1e-6,
      elapsed,
      false,
      `preferred=${cmp.preferredModel}, p=${cmp.fTest?.pValue.toExponential(2)}`,
    );
  }

  {
    // 2c. Deming Type II Regression & Passing-Bablok
    const t0 = nowMs();
    const x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const y = [3.0, 5.0, 7.0, 9.0, 11.0, 13.0, 15.0, 17.0, 19.0, 21.0];
    const dm = demingRegression(x, y, { varianceRatio: 2.0 });
    const pb = passingBablokRegression(x, y);
    const elapsed = nowMs() - t0;
    record(
      'nlreg_deming_exact',
      'Deming Type II Regression (lambda = 2.0)',
      'nlreg_pharma',
      'Exact linear y = 2x + 1',
      'slope',
      2.0,
      dm.slope,
      1e-12,
      elapsed,
    );
    record(
      'nlreg_passing_bablok_exact',
      'Passing-Bablok Nonparametric Regression',
      'nlreg_pharma',
      'Exact linear y = 2x + 1',
      'slope',
      2.0,
      pb.slope,
      1e-12,
      0,
    );
  }

  {
    // 2d. Safe Custom AST Equation (zero eval / Function)
    const t0 = nowMs();
    const eq = compileCustomEquation('Y = A * exp(-k * X) + C');
    const xs = [0, 1, 2, 3, 4, 5, 6, 8, 10];
    const ys = xs.map((xv) => 50 * Math.exp(-0.35 * xv) + 10);
    const fit = fitNonlinear(xs, ys, eq, { initialValues: { A: 40, k: 0.2, C: 5 } });
    const elapsed = nowMs() - t0;
    record(
      'nlreg_custom_ast_fit',
      'Safe Recursive-Descent AST Custom Equation Fit',
      'nlreg_pharma',
      'Exact A=50, k=0.35, C=10',
      'k',
      0.35,
      fit.parameters.k!,
      1e-8,
      elapsed,
    );
  }

  {
    // 2e. Motulsky & Brown (2006) ROUT Outlier Detection
    const t0 = nowMs();
    const vals = [10.1, 9.8, 10.2, 10.0, 9.9, 10.3, 9.7, 10.0, 10.1, 9.9, 85.0, -40.0];
    const rout = routOutliers(vals, 1.0);
    const elapsed = nowMs() - t0;
    const exactMatch =
      rout.outlierIndices.length === 2 &&
      rout.outlierIndices[0] === 10 &&
      rout.outlierIndices[1] === 11
        ? 1
        : 0;
    record(
      'stats_rout_motulsky',
      'Motulsky & Brown (2006) ROUT Outlier Detection (Q = 1%)',
      'biostatistics',
      'Injected 2 gross outliers at indices [10, 11]',
      'exact_detection',
      1,
      exactMatch,
      0,
      elapsed,
      false,
      `detected=[${rout.outlierIndices.join(',')}]`,
    );
  }

  // ==========================================================================
  // 3. Special Functions & Exact Distributions (R 4.4.1 / SciPy certified)
  // ==========================================================================
  {
    const t0 = nowMs();
    const v = lnGamma(10.5);
    record(
      'math_lngamma',
      'Lanczos lnGamma(10.5)',
      'math_distributions',
      'SciPy special.gammaln(10.5)',
      'lnGamma',
      13.940625219403763,
      v,
      1e-13,
      nowMs() - t0,
    );
  }
  {
    const t0 = nowMs();
    const v = regularizedIncompleteBeta(0.4, 3.5, 5.2);
    record(
      'math_betainc',
      'Regularized Incomplete Beta I_0.4(3.5, 5.2)',
      'math_distributions',
      'SciPy special.betainc(3.5, 5.2, 0.4)',
      'I_x(a,b)',
      0.5128692355879673,
      v,
      1e-12,
      nowMs() - t0,
    );
  }
  {
    const t0 = nowMs();
    const v = tQuantile(0.975, 12);
    record(
      'math_t_quantile',
      "Student's t Quantile t_{0.975, df=12}",
      'math_distributions',
      'R qt(0.975, 12) / SciPy t.ppf',
      't_crit',
      2.1788128296672284,
      v,
      1e-12,
      nowMs() - t0,
    );
  }
  {
    const t0 = nowMs();
    const v = fQuantile(0.95, 3, 24);
    record(
      'math_f_quantile',
      'Snedecor F Quantile F_{0.95}(3, 24)',
      'math_distributions',
      'R qf(0.95, 3, 24) / SciPy f.ppf',
      'F_crit',
      3.0087865704473598,
      v,
      1e-11,
      nowMs() - t0,
    );
  }
  {
    const t0 = nowMs();
    const v = chi2Sf(11.34486673, 3);
    record(
      'math_chi2_sf',
      'Chi-Square Survival P(chi2_3 > 11.34486673)',
      'math_distributions',
      'SciPy chi2.sf(11.34486673, 3)',
      'p_value',
      0.010000000000667246,
      v,
      1e-12,
      nowMs() - t0,
    );
  }
  {
    const t0 = nowMs();
    const v = studentizedRangeSf(4.5, 4, 20);
    record(
      'math_ptukey_sf',
      'Exact Studentized Range Survival P(Q_{4,20} > 4.5)',
      'math_distributions',
      'SciPy studentized_range.sf(4.5, 4, 20)',
      'tukey_p',
      0.02233715793982416,
      v,
      1e-9,
      nowMs() - t0,
    );
  }
  {
    const t0 = nowMs();
    const n0 = 8;
    const lambdas = [6, 8, 10].map((ni) => Math.sqrt(ni / (n0 + ni)));
    const v = dunnettSf(2.8, lambdas, 28, true);
    record(
      'math_dunnett_sf',
      'Exact Unequal-n Dunnett Multivariate-t Survival',
      'math_distributions',
      'Exact 80-pt Gauss-Hermite + radial chi quadrature',
      'dunnett_p',
      0.02447794802798118,
      v,
      1e-9,
      nowMs() - t0,
    );
  }

  // ==========================================================================
  // 4. R 4.4.1 / SciPy Certified Classical Biostatistics Checks
  // ==========================================================================
  {
    const t0 = nowMs();
    const sw = shapiroWilk([10.2, 11.5, 9.8, 12.1, 10.9, 11.3, 9.5, 10.7, 11.8, 10.4]);
    const elapsed = nowMs() - t0;
    record(
      'stats_shapiro_wilk',
      'Shapiro-Wilk Normality Test (Royston AS R94)',
      'biostatistics',
      'R shapiro.test() / SciPy stats.shapiro()',
      'W',
      0.9744734505604928,
      sw.w,
      1e-6,
      elapsed,
    );
  }
  {
    const t0 = nowMs();
    const a = [12.4, 13.1, 11.8, 14.2, 12.9, 13.5];
    const b = [16.1, 15.8, 17.4, 16.9, 15.2, 18.0];
    const ts = studentTTest(a, b);
    const tw = welchTTest(a, b);
    const mw = mannWhitneyU(a, b);
    const elapsed = nowMs() - t0;
    record(
      'stats_student_t',
      "Unpaired Student's t-Test",
      'biostatistics',
      'R t.test(var.equal=TRUE) / SciPy ttest_ind',
      't_stat',
      -6.527149962728353,
      ts.statistic,
      1e-10,
      elapsed,
    );
    record(
      'stats_welch_t_df',
      "Welch's t-Test (Welch-Satterthwaite df)",
      'biostatistics',
      'R t.test(var.equal=FALSE) / SciPy ttest_ind',
      'welch_df',
      9.52236316544714,
      tw.df ?? Number.NaN,
      1e-10,
      0,
    );
    record(
      'stats_mann_whitney_exact',
      'Exact Mann-Whitney U Test (Dynamic Programming)',
      'biostatistics',
      'R wilcox.test(exact=TRUE) / SciPy mannwhitneyu',
      'p_value',
      0.0021645021645021645,
      mw.pValue,
      1e-12,
      0,
    );
  }

  {
    // 4b. 1-Way ANOVA & Kruskal-Wallis
    const t0 = nowMs();
    const groups = [
      { id: 'g1', name: 'G1', values: [10.1, 11.2, 9.8, 10.5, 11.0] },
      { id: 'g2', name: 'G2', values: [14.2, 13.8, 15.1, 14.5, 13.9] },
      { id: 'g3', name: 'G3', values: [18.5, 19.2, 17.8, 18.9, 19.6] },
    ];
    const aov = oneWayAnova(groups);
    const kw = kruskalWallis(groups);
    const elapsed = nowMs() - t0;
    record(
      'stats_oneway_anova',
      '1-Way Ordinary ANOVA F-Statistic',
      'biostatistics',
      'R aov() / SciPy stats.f_oneway()',
      'F_stat',
      234.95168641750044,
      aov.omnibus.statistic,
      1e-10,
      elapsed,
    );
    record(
      'stats_kruskal_wallis',
      'Kruskal-Wallis H Statistic',
      'biostatistics',
      'R kruskal.test() / SciPy stats.kruskal()',
      'H_stat',
      12.5,
      kw.omnibus.statistic,
      1e-10,
      0,
    );
  }

  {
    // 4c. 2-Way Unbalanced Type III ANOVA (vs R car::Anova type=3)
    const t0 = nowMs();
    const obs = [
      { y: 10.2, row: 'A1', col: 'B1' },
      { y: 11.1, row: 'A1', col: 'B1' },
      { y: 10.8, row: 'A1', col: 'B1' },
      { y: 14.1, row: 'A1', col: 'B2' },
      { y: 15.2, row: 'A1', col: 'B2' },
      { y: 12.0, row: 'A2', col: 'B1' },
      { y: 12.5, row: 'A2', col: 'B1' },
      { y: 12.9, row: 'A2', col: 'B1' },
      { y: 13.1, row: 'A2', col: 'B1' },
      { y: 18.4, row: 'A2', col: 'B2' },
      { y: 19.1, row: 'A2', col: 'B2' },
      { y: 18.9, row: 'A2', col: 'B2' },
    ];
    const res = twoWayAnovaType3(obs, { rowLevels: ['A1', 'A2'], colLevels: ['B1', 'B2'] });
    const elapsed = nowMs() - t0;
    const effA = res.effects.find((e) => e.source === 'row_factor');
    const effInt = res.effects.find((e) => e.source === 'interaction');
    record(
      'stats_twoway_type3_ss_a',
      'Unbalanced 2-Way ANOVA Type III SS (Factor A)',
      'biostatistics',
      'R car::Anova(lm(y ~ A * B), type = 3)',
      'SS_A',
      26.0510294117647,
      effA?.ss ?? Number.NaN,
      1e-10,
      elapsed,
    );
    record(
      'stats_twoway_type3_ss_ab',
      'Unbalanced 2-Way ANOVA Type III SS (Interaction A×B)',
      'biostatistics',
      'R car::Anova(lm(y ~ A * B), type = 3)',
      'SS_AB',
      3.49455882352943,
      effInt?.ss ?? Number.NaN,
      1e-10,
      0,
    );
  }

  {
    // 4d. REML Mixed-Effects with Missing RM Observations (vs R lme4::lmer)
    const t0 = nowMs();
    const obs = [
      { y: 10.1, subject: 'S1', condition: 'C1' },
      { y: 12.3, subject: 'S1', condition: 'C2' },
      { y: 15.4, subject: 'S1', condition: 'C3' },
      { y: 11.2, subject: 'S2', condition: 'C1' },
      { y: 13.5, subject: 'S2', condition: 'C2' },
      { y: 16.8, subject: 'S2', condition: 'C3' },
      { y: 9.4, subject: 'S3', condition: 'C1' },
      { y: 11.8, subject: 'S3', condition: 'C2' }, // S3 missing C3
      { y: 12.0, subject: 'S4', condition: 'C1' },
      { y: 17.2, subject: 'S4', condition: 'C3' }, // S4 missing C2
      { y: 10.8, subject: 'S5', condition: 'C1' },
      { y: 13.1, subject: 'S5', condition: 'C2' },
      { y: 16.1, subject: 'S5', condition: 'C3' },
      { y: 11.5, subject: 'S6', condition: 'C1' },
      { y: 13.9, subject: 'S6', condition: 'C2' },
      { y: 17.0, subject: 'S6', condition: 'C3' },
    ];
    const reml = fitRemlOneWayRM(obs, { conditionLevels: ['C1', 'C2', 'C3'] });
    const elapsed = nowMs() - t0;
    record(
      'stats_reml_missing_rm_var_u',
      'REML Mixed-Effects Subject Variance (Missing RM Cells)',
      'biostatistics',
      'R lme4::lmer(y ~ cond + (1 | subj), REML = TRUE)',
      'var_subject',
      0.881999339937504,
      reml.varianceComponents[0]?.variance ?? Number.NaN,
      1e-5,
      elapsed,
    );
    record(
      'stats_reml_missing_rm_var_e',
      'REML Mixed-Effects Residual Variance (Missing RM Cells)',
      'biostatistics',
      'R lme4::lmer(y ~ cond + (1 | subj), REML = TRUE)',
      'var_residual',
      0.00891887015816306,
      reml.varianceComponents[1]?.variance ?? Number.NaN,
      1e-5,
      0,
    );
  }

  {
    // 4e. Fisher 2x2 Exact + Baptista-Pike OR CI
    const t0 = nowMs();
    const fe = fisherExact2x2(12, 3, 4, 15);
    const bp = baptistaPikeOrCI(12, 3, 4, 15);
    const elapsed = nowMs() - t0;
    record(
      'stats_fisher_2x2',
      "2×2 Fisher's Exact Test & Baptista-Pike OR",
      'biostatistics',
      'R fisher.test() / SciPy stats.fisher_exact()',
      'p_value',
      0.0014283180990150083,
      fe.pValue,
      1e-10,
      elapsed,
      false,
      `OR=${bp.estimate.toFixed(2)}, BP 95% CI=[${bp.ciLower.toFixed(3)}, ${bp.ciUpper.toFixed(3)}]`,
    );
  }

  {
    // 4f. DeLong ROC AUC & Exact SE (vs R pROC)
    const t0 = nowMs();
    const roc = computeRocCurve(
      [1.2, 2.3, 1.8, 3.1, 2.5, 3.8],
      [3.4, 4.2, 5.1, 4.8, 6.0, 3.9],
      { seMethod: 'delong', direction: 'higher_is_positive' },
    );
    const elapsed = nowMs() - t0;
    record(
      'stats_roc_delong_auc',
      'ROC Trapezoidal AUC (DeLong)',
      'biostatistics',
      'R pROC::roc() / pROC::auc()',
      'AUC',
      0.972222222222222,
      roc.auc,
      1e-12,
      elapsed,
    );
    record(
      'stats_roc_delong_se',
      'Exact DeLong Structural-Component ROC SE',
      'biostatistics',
      'R sqrt(pROC::var(..., method="delong"))',
      'DeLong_SE',
      0.0392837100659193,
      roc.se,
      1e-10,
      0,
    );
  }

  {
    // 4g. Kaplan-Meier Greenwood SE + Asymmetric Log-Log CI + Mantel-Cox Log-Rank (vs R survival)
    const t0 = nowMs();
    const km = kaplanMeier([2, 4, 6, 8, 10, 12], [1, 1, 0, 1, 1, 0], { ciType: 'log_log' });
    const lr = compareSurvivalCurves(
      [
        { id: 'A', name: 'TrtA', times: [2, 4, 6, 8, 10, 12], status: [1, 1, 0, 1, 1, 0] },
        { id: 'B', name: 'TrtB', times: [5, 9, 12, 15, 18, 20], status: [1, 0, 1, 0, 1, 0] },
      ],
      { test: 'log_rank' },
    );
    const pt8 = km.points.find((p) => p.time === 8);
    const elapsed = nowMs() - t0;
    record(
      'stats_km_greenwood_se',
      'Kaplan-Meier Greenwood SE at t = 8',
      'biostatistics',
      'R survival::survfit(conf.type="log-log")',
      'greenwood_SE',
      0.222222222222222,
      pt8?.se ?? Number.NaN,
      1e-10,
      elapsed,
    );
    record(
      'stats_km_loglog_lower',
      'Kaplan-Meier Asymmetric Log-Log 95% Lower Band at t = 8',
      'biostatistics',
      'R survival::survfit(conf.type="log-log")',
      'ci_lower',
      0.0661867531464125,
      pt8?.ciLower ?? Number.NaN,
      1e-10,
      0,
    );
    record(
      'stats_logrank_chi2',
      'Mantel-Cox Log-Rank Chi-Square Statistic',
      'biostatistics',
      'R survival::survdiff(rho = 0)',
      'chi2',
      2.22777468238046,
      lr.chi2,
      1e-10,
      0,
    );
  }

  {
    // 4h. Pearson Correlation
    const t0 = nowMs();
    const pr = pearsonCorrelation(
      [1, 2, 3, 4, 5, 6, 7, 8],
      [2.1, 3.9, 6.2, 7.8, 10.5, 11.9, 14.2, 15.6],
    );
    const elapsed = nowMs() - t0;
    record(
      'stats_pearson_r',
      'Pearson Product-Moment Correlation r',
      'biostatistics',
      'R cor.test() / SciPy stats.pearsonr()',
      'r',
      0.9983959890879126,
      pr.r,
      1e-12,
      elapsed,
    );
  }

  const totalElapsedMs = nowMs() - tStart;
  const maxErrorByCategory: Record<string, number> = {};
  let passedChecks = 0;
  for (const c of checks) {
    if (c.passed) passedChecks++;
    const prev = maxErrorByCategory[c.category] ?? 0;
    if (Number.isFinite(c.error) && c.error > prev) {
      maxErrorByCategory[c.category] = c.error;
    }
  }

  return {
    engineName: 'SigCurve @sigcurve/stat-core',
    engineVersion: options.engineVersion ?? SIGCURVE_ENGINE_VERSION,
    schemaVersion: SIGCURVE_SCHEMA_VERSION_CONST,
    timestamp: options.now ?? new Date().toISOString(),
    passed: passedChecks === checks.length,
    totalChecks: checks.length,
    passedChecks,
    failedChecks: checks.length - passedChecks,
    totalElapsedMs,
    maxErrorByCategory,
    checks,
  };
}

/**
 * Format a ScientificSelfTestReport as an audit-ready Markdown Verification Certificate.
 */
export function formatSelfTestCertificateMarkdown(report: ScientificSelfTestReport): string {
  const lines: string[] = [
    '# SigCurve Scientific Verification Certificate',
    '',
    `- **Engine:** ${report.engineName} v${report.engineVersion} (schema v${report.schemaVersion})`,
    `- **Verified At:** ${report.timestamp}`,
    `- **Status:** ${report.passed ? 'PASS' : 'FAIL'} (${report.passedChecks}/${report.totalChecks} checks passed in ${report.totalElapsedMs.toFixed(1)} ms)`,
    '',
    '## Category Max Numerical Deviations',
    '',
    '| Category | Max Error |',
    '| :--- | :---: |',
  ];

  for (const [cat, err] of Object.entries(report.maxErrorByCategory)) {
    lines.push(`| \`${cat}\` | \`${err.toExponential(2)}\` |`);
  }

  lines.push(
    '',
    '## Certified Benchmark Details',
    '',
    '| Status | Benchmark | Metric | Expected | Computed | Error | Tolerance | Reference |',
    '| :---: | :--- | :--- | :---: | :---: | :---: | :---: | :--- |',
  );

  for (const c of report.checks) {
    lines.push(
      `| ${c.passed ? 'PASS' : 'FAIL'} | ${c.name} | \`${c.metric}\` | \`${c.expected.toPrecision(8)}\` | \`${c.actual.toPrecision(8)}\` | \`${c.error.toExponential(2)}\` | \`${c.tolerance.toExponential(1)}\` | ${c.referenceSource} |`,
    );
  }

  lines.push('');
  return lines.join('\n');
}

/**
 * Format a ScientificSelfTestReport as canonical pretty-printed JSON.
 */
export function formatSelfTestCertificateJson(report: ScientificSelfTestReport): string {
  return JSON.stringify(report, null, 2);
}
