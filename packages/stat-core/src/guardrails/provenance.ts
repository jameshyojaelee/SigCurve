/**
 * Machine-Readable Algorithm Provenance & Cross-Platform Parity Registry.
 *
 * Eliminates "black-box statistics" by recording the EXACT formula, degrees of
 * freedom, tie/zero handling, weighting target, literature citation, R 4.4 and
 * Python equivalents, GraphPad Prism 10 parity status, and known cross-package
 * divergence traps for every statistical algorithm implemented in
 * `@sigcurve/stat-core`.
 *
 * Every entry below is verified directly against the TypeScript implementation
 * in `packages/stat-core/src/{stats,nlreg,math}/`.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import type {
  AnalysisResult,
  AnalysisSpec,
  MethodSignature,
  ParityStatus,
  PostHocMethod,
} from '../schema/types.js';

export type { MethodSignature, ParityStatus };

export type AlgorithmId =
  | 'descriptive'
  | 'shapiro_wilk'
  | 'dagostino_pearson'
  | 'anderson_darling'
  | 'homoscedasticity'
  | 'lognormality'
  | 'rout_outliers'
  | 'grubbs_outliers'
  | 'unpaired_t'
  | 'welch_t'
  | 'paired_t'
  | 'ratio_paired_t'
  | 'one_sample_t'
  | 'mann_whitney'
  | 'wilcoxon_signed_rank'
  | 'one_sample_wilcoxon'
  | 'one_way_anova'
  | 'welch_anova'
  | 'brown_forsythe_anova'
  | 'kruskal_wallis'
  | 'rm_one_way_anova'
  | 'friedman'
  | 'two_way_anova'
  | 'reml_mixed_effects'
  | 'nested_t_anova'
  | 'tukey_hsd'
  | 'dunnett'
  | 'sidak'
  | 'holm_sidak'
  | 'bonferroni'
  | 'bh_fdr'
  | 'bky_fdr'
  | 'dunn'
  | 'games_howell'
  | 'dunnett_t3'
  | 'fisher_exact'
  | 'chi_square'
  | 'baptista_pike_or'
  | 'roc_delong'
  | 'kaplan_meier'
  | 'log_rank'
  | 'gehan_breslow'
  | 'nlreg_4pl_5pl'
  | 'nlreg_profile_ci'
  | 'nlreg_model_compare'
  | 'deming_passing_bablok'
  | 'pearson_spearman_kendall'
  | 'pca'
  | 'power';

function cloneSignature(sig: MethodSignature): MethodSignature {
  return {
    ...sig,
    knownDivergences: [...sig.knownDivergences],
  };
}

/**
 * Canonical registry of verified algorithm provenance and cross-platform parity
 * records across all statistical families in `@sigcurve/stat-core`.
 */
export const ALGORITHM_REGISTRY: Readonly<Record<AlgorithmId, MethodSignature>> = Object.freeze({
  // ==========================================================================
  // 1. Descriptive Statistics & Assumptions
  // ==========================================================================
  descriptive: {
    algorithmId: 'descriptive',
    displayName: 'Descriptive Statistics',
    variant:
      'Welford unbiased variance (ddof = 1), R type-7 linear-interpolation quantiles h = (n - 1)p, exact Student-t mean CI, Kahan geometric mean/SD factor, adjusted Fisher-Pearson skewness (G1) & excess kurtosis (G2)',
    formulaSummary:
      's² = Σ(x_i - x̄)²/(n - 1); CI = x̄ ± t_{1-α/2, n-1}·s/√n; Q(p) linearly interpolates sorted x at index (n - 1)p',
    citation:
      'Welford (1962), Technometrics 4(3):419-420; Hyndman & Fan (1996), Am. Stat. 50(4):361-365 (Type 7)',
    rEquivalent:
      'mean(x); sd(x); quantile(x, c(0.25, 0.5, 0.75), type = 7); t.test(x)$conf.int',
    pythonEquivalent:
      'np.mean(x); np.std(x, ddof=1); np.quantile(x, [0.25, 0.5, 0.75], method="linear"); scipy.stats.skew(x, bias=False)',
    prismParityStatus: 'documented_variant',
    prismParityNote:
      'Mean, SD, SEM, mean CI, geometric mean/SD factor, skewness, and kurtosis match GraphPad Prism 10 identically. Quartiles (Q1, Q3, IQR) use R Type 7 / NumPy default (n - 1)p, whereas Prism 10 uses Weibull / R Type 6 (n + 1)p - 1, producing slightly wider IQRs on small samples.',
    knownDivergences: [
      'Quartiles/IQR: SigCurve/R/NumPy default to Hyndman-Fan Type 7 ((n - 1)p), whereas GraphPad Prism 10 defaults to Type 6 ((n + 1)p - 1).',
      'NumPy np.std(x) defaults to ddof=0 (population SD); always pass ddof=1 to match sample SD in SigCurve, R, and Prism.',
      'scipy.stats.skew / kurtosis default to bias=True; pass bias=False to match SigCurve G1/G2 and Prism.',
    ],
  },

  shapiro_wilk: {
    algorithmId: 'shapiro_wilk',
    displayName: 'Shapiro-Wilk Normality Test',
    variant:
      'Royston (1995) Algorithm AS R94 (3 <= n <= 5000) with [0, 1] scale normalization and cancellation-free w1 = 1 - W',
    formulaSummary:
      'W = (Σ a_i x_(i))² / Σ(x_i - x̄)²; p-value via Royston AS R94 normal transformation of ln(1 - W)',
    citation: 'Royston (1995), Applied Statistics 44(4):547-551 (Algorithm AS R94)',
    rEquivalent: 'stats::shapiro.test(x)',
    pythonEquivalent: 'scipy.stats.shapiro(x)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to R stats::shapiro.test(), scipy.stats.shapiro(), and GraphPad Prism 10 across 3 <= n <= 5000.',
    knownDivergences: [
      'Undefined for n < 3 or n > 5000 (returns NaN in SigCurve and errors in R shapiro.test).',
      'All-identical observations return W = 1, p = 1 in SigCurve rather than throwing an error as in R.',
    ],
  },

  dagostino_pearson: {
    algorithmId: 'dagostino_pearson',
    displayName: "D'Agostino-Pearson K² Omnibus Normality Test",
    variant:
      "D'Agostino (1970) skewness Z1 + Anscombe & Glynn (1983) kurtosis Z2, K² = Z1² + Z2² ~ chi²(df = 2) for n >= 8",
    formulaSummary:
      'K² = Z_1(b_1)² + Z_2(b_2)², where b_1 = m_3/m_2^{3/2}, b_2 = m_4/m_2², p = P(χ²_2 >= K²)',
    citation:
      "D'Agostino & Pearson (1973), Biometrika 60(3):613-622; Anscombe & Glynn (1983), Biometrika 70(1):227-234",
    rEquivalent: 'fBasics::dagoTest(x) # or moments::agostino.test + anscombe.test',
    pythonEquivalent: 'scipy.stats.normaltest(x)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to scipy.stats.normaltest() and GraphPad Prism 10 for n >= 8.',
    knownDivergences: [
      'Requires n >= 8 (returns NaN for n < 8); SciPy emits a kurtosis warning for 8 <= n < 20 while still computing the same Anscombe-Glynn formula.',
      'Uses population moments (divided by n) internally per D’Agostino-Pearson / SciPy, not sample-bias-corrected G1/G2.',
    ],
  },

  anderson_darling: {
    algorithmId: 'anderson_darling',
    displayName: 'Anderson-Darling Normality Test',
    variant:
      'Composite-normal A² with underflow-free erfcx log-tail CDFs, Stephens (1986) modified A*² = A²(1 + 0.75/n + 2.25/n²), and Table 4.9 piecewise exponential p-value (n >= 3)',
    formulaSummary:
      'A² = -n - (1/n)Σ(2i - 1)[ln Φ(z_(i)) + ln(1 - Φ(z_(n+1-i)))]; A*² = A²(1 + 0.75/n + 2.25/n²)',
    citation:
      "Anderson & Darling (1954), JASA 49:765-769; D'Agostino & Stephens (1986), Goodness-of-Fit Techniques, Table 4.9",
    rEquivalent: 'nortest::ad.test(x)',
    pythonEquivalent:
      'scipy.stats.anderson(x, dist="norm") # raw A^2 only; apply Stephens (1986) A*^2 transform for p-value',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to R nortest::ad.test() and GraphPad Prism 10 for both A² and Stephens modified A*² p-value.',
    knownDivergences: [
      'scipy.stats.anderson() returns raw A² and discrete critical-value tables (15%, 10%, 5%, 2.5%, 1%) rather than a continuous Stephens p-value unless explicitly converted.',
      'Standardization uses sample SD (ddof = 1) per Stephens (1986), R nortest, and Prism.',
    ],
  },

  homoscedasticity: {
    algorithmId: 'homoscedasticity',
    displayName: 'Homogeneity of Variance Tests (Brown-Forsythe / Levene / Bartlett)',
    variant:
      'Brown-Forsythe median-centered absolute deviations ANOVA (default), Levene mean-centered ANOVA, and Bartlett chi² with small-sample bias divisor',
    formulaSummary:
      'Brown-Forsythe/Levene: 1-way ANOVA F on z_ij = |x_ij - center_i|; Bartlett: χ² = [(N-k)ln(s_p²) - Σ(n_i-1)ln(s_i²)] / C',
    citation:
      'Brown & Forsythe (1974), JASA 69(346):364-367; Levene (1960); Bartlett (1937), Proc. R. Soc. A 160:268-282',
    rEquivalent:
      'car::leveneTest(y ~ g, center = median); car::leveneTest(y ~ g, center = mean); stats::bartlett.test(y ~ g)',
    pythonEquivalent:
      'scipy.stats.levene(*groups, center="median"); scipy.stats.levene(*groups, center="mean"); scipy.stats.bartlett(*groups)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to R car::leveneTest / stats::bartlett.test, SciPy levene / bartlett, and GraphPad Prism 10.',
    knownDivergences: [
      'Do not confuse Brown-Forsythe homoscedasticity test (median-centered Levene test on variances) with Brown-Forsythe 1-way ANOVA F* (heteroscedastic test of group means).',
      'Bartlett test is sensitive to non-normality; prefer Brown-Forsythe (median-centered) when distributions are skewed.',
    ],
  },

  lognormality: {
    algorithmId: 'lognormality',
    displayName: 'Normal vs. Lognormal Likelihood Comparison (AICc)',
    variant:
      'Exact Gaussian vs. Lognormal MLE log-likelihood on original X scale (including exact Jacobian -Σ ln(x_i)) with small-sample AICc (K = 2, n >= 4, all x_i > 0)',
    formulaSummary:
      'AICc = -2·ℓ_MLE + 2K + 2K(K+1)/(n-K-1) with K = 2 and ℓ_lognorm = ℓ_norm(ln x) - Σ ln(x_i)',
    citation: 'Burnham & Anderson (2002), Model Selection and Multimodel Inference (2nd ed.)',
    rEquivalent:
      '# Compare Gaussian MLE vs Lognormal MLE (with -sum(log(x)) Jacobian) via AICc with K = 2',
    pythonEquivalent:
      '# Compare scipy.stats.norm.logpdf vs scipy.stats.lognorm.logpdf MLE with AICc penalty 4 + 12/(n - 3)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Matches GraphPad Prism 10 "Compare Normal vs. Lognormal" AICc likelihood comparison (Jacobian-adjusted on original X scale).',
    knownDivergences: [
      'Omitting the Jacobian term -Σ ln(x_i) when comparing log-likelihood of ln(X) against X produces invalid AICc differences.',
      'Requires strictly positive values (x_i > 0) and n >= 4; reports "indeterminate" when |ΔAICc| < 2.',
    ],
  },

  // ==========================================================================
  // 2. Outlier Detection
  // ==========================================================================
  rout_outliers: {
    algorithmId: 'rout_outliers',
    displayName: 'ROUT Outlier Detection (Motulsky & Brown)',
    variant:
      '1D column ROUT (stats/outliers.ts): Lorentzian location minimizing Σ ln(1 + ((x_i - μ)/s)²) with s = MAD/0.67449, RSDR = P_68.27(|r|)·N/(N-1) using R type-7 quantile, BH step-up FDR on upper 30% residuals (df = N - 1). Curve ROUT (nlreg/optimizer.ts): IRLS Lorentzian LM with RSDR using Weibull/R type-6 quantile q(N+1)-1 (df = N - K).',
    formulaSummary:
      'RSDR = P_{68.27}(|r_i|)·N/(N - K); t_i = |r_i|/RSDR; p_i = 2·P(T_{N-K} > t_i); BH FDR at Q% over top 30% of |r_i|',
    citation: 'Motulsky & Brown (2006), BMC Bioinformatics 7:123',
    rEquivalent:
      '# No base R function; self-contained Lorentzian fit + RSDR = quantile(|r|, 0.6826895)*N/(N-K) + top-30% BH FDR',
    pythonEquivalent:
      '# No SciPy built-in; self-contained Lorentzian IRLS + RSDR = percentile(|r|, 68.26895)*N/(N-K) + top-30% BH FDR',
    prismParityStatus: 'documented_variant',
    prismParityNote:
      'Curve ROUT (nlreg/optimizer.ts) implements Motulsky & Brown (2006) Weibull/Type-6 P_68.27 RSDR per published literature. 1D column ROUT (stats/outliers.ts) uses R Type-7 linear interpolation for P_68.27 and MAD/0.67449 fixed Lorentzian scale. Note: Prism’s closed-source internal ROUT seeding, convergence, and tie edge cases are unpublished, so borderline outlier calls can differ slightly vs. Prism—export R/Python to cross-check.',
    knownDivergences: [
      'Neither base R nor SciPy ships ROUT; naive z-score or IQR fences do not control FDR across multiple simultaneous outliers.',
      'ROUT restricts the Benjamini-Hochberg step-up scan to the largest 30% of |residuals| (Motulsky & Brown 2006) to avoid masking.',
      '1D routOutliers uses R Type-7 quantile for P_68.27, whereas curve-fit computeRSDR uses Weibull/Prism Type-6 quantile q(N + 1) - 1.',
    ],
  },

  grubbs_outliers: {
    algorithmId: 'grubbs_outliers',
    displayName: "Grubbs' Extreme Studentized Deviate (ESD) Outlier Test",
    variant:
      'Exact two-sided single-outlier Grubbs G = max|x_i - x̄|/s with Bonferroni-inverted exact Student-t p-value (df = n - 2, n >= 3)',
    formulaSummary:
      'G = max_i |x_i - x̄|/s; G_crit = ((n-1)/√n)·√(t²/(n-2+t²)), t = t_{1-α/(2n), n-2}; p = min(1, 2n·P(T_{n-2} > t_obs))',
    citation: 'Grubbs (1969), Technometrics 11(1):1-21',
    rEquivalent: 'outliers::grubbs.test(x, type = 10, two.sided = TRUE)',
    pythonEquivalent:
      '# Compute G = max|x - mean(x)|/std(x, ddof=1) and invert t_obs = sqrt((n-2)*G^2 / ((n-1)^2/n - G^2)) via 2*n*scipy.stats.t.sf(t_obs, n-2)',
    prismParityStatus: 'exact',
    prismParityNote:
      "Exact match to GraphPad Prism 10 Grubbs' test and R outliers::grubbs.test(two.sided = TRUE).",
    knownDivergences: [
      "Grubbs' test detects only a single most-extreme outlier and suffers from masking when >= 2 outliers exist; use ROUT for multiple outliers.",
      'Some tables list one-sided critical values (alpha/n instead of alpha/(2n)); SigCurve and Prism use two-sided alpha/(2n).',
    ],
  },

  // ==========================================================================
  // 3. One-Sample & Two-Sample Parametric and Nonparametric Tests
  // ==========================================================================
  unpaired_t: {
    algorithmId: 'unpaired_t',
    displayName: "Unpaired Student's t-Test (Equal Variances)",
    variant:
      "Pooled-variance two-sample Student's t-test (difference = mean(A) - mean(B)), exact df = nA + nB - 2, Cohen's d, exact-Gamma Hedges' g, and two-sided variance-ratio F-test",
    formulaSummary:
      't = (x̄_A - x̄_B) / (s_p·√(1/n_A + 1/n_B)), s_p² = (SS_A + SS_B)/(n_A + n_B - 2), df = n_A + n_B - 2',
    citation: 'Student (1908), Biometrika 6(1):1-25; Hedges (1981), J. Educ. Stat. 6(2):107-128',
    rEquivalent: 'stats::t.test(a, b, var.equal = TRUE)',
    pythonEquivalent: 'scipy.stats.ttest_ind(a, b, equal_var = True)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match on |t|, df, two-sided p-value, SE, and CI width. Note sign convention: SigCurve, R, and SciPy compute mean(A) - mean(B), whereas Prism defaults to mean(B) - mean(A).',
    knownDivergences: [
      'Sign convention: SigCurve/R/SciPy report A - B, whereas GraphPad Prism defaults to Column B - Column A (opposite sign on t and mean difference, identical two-sided p).',
      'R t.test() defaults to var.equal = FALSE (Welch), whereas scipy.stats.ttest_ind() defaults to equal_var = True (Student).',
    ],
  },

  welch_t: {
    algorithmId: 'welch_t',
    displayName: "Unpaired Welch's t-Test (Unequal Variances)",
    variant:
      "Heteroscedastic Welch's t-test (difference = mean(A) - mean(B)), exact Welch-Satterthwaite fractional df, Bonett/Delacre average-variance Cohen's d, and Hedges' g",
    formulaSummary:
      't = (x̄_A - x̄_B)/√(v_A + v_B), v_i = s_i²/n_i; df = (v_A + v_B)² / [v_A²/(n_A - 1) + v_B²/(n_B - 1)]',
    citation: 'Welch (1947), Biometrika 34(1-2):28-35',
    rEquivalent: 'stats::t.test(a, b, var.equal = FALSE)',
    pythonEquivalent: 'scipy.stats.ttest_ind(a, b, equal_var = False)',
    prismParityStatus: 'exact',
    prismParityNote:
      "Exact match to R stats::t.test(var.equal = FALSE), scipy.stats.ttest_ind(equal_var = False), and GraphPad Prism 10 Welch's t-test (with A - B sign convention).",
    knownDivergences: [
      'scipy.stats.ttest_ind() defaults to equal_var = True; forgetting equal_var = False silently runs pooled Student t instead of Welch t.',
      'Effect size Cohen d under unequal variances uses average variance sqrt((s_A² + s_B²)/2) (Delacre et al. 2017) rather than pooled SD.',
    ],
  },

  paired_t: {
    algorithmId: 'paired_t',
    displayName: "Paired Student's t-Test",
    variant:
      "Matched-pairs Student's t-test on d_i = B_i - A_i (listwise complete pairs), df = n - 1, paired Cohen's d_z = d̄/s_d, and exact-Gamma Hedges' g",
    formulaSummary: 'd_i = B_i - A_i; t = d̄ / (s_d / √n); df = n - 1; CI = d̄ ± t_{1-α/2, n-1}·s_d/√n',
    citation: 'Student (1908), Biometrika 6(1):1-25',
    rEquivalent: 'stats::t.test(b, a, paired = TRUE)',
    pythonEquivalent: 'scipy.stats.ttest_rel(b, a)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to GraphPad Prism 10 (including B - A sign convention), R stats::t.test(b, a, paired = TRUE), and scipy.stats.ttest_rel(b, a).',
    knownDivergences: [
      'Order of arguments matters for sign: SigCurve and Prism compute B - A, so pass (b, a) to R t.test(b, a, paired=TRUE) and scipy.stats.ttest_rel(b, a) to match sign.',
      'Pairs where either A_i or B_i is missing/excluded are dropped listwise before computing differences.',
    ],
  },

  ratio_paired_t: {
    algorithmId: 'ratio_paired_t',
    displayName: 'Ratio Paired t-Test',
    variant:
      'Paired Student t-test on natural-log ratios d_i = ln(B_i / A_i) for strictly positive complete pairs, reporting geometric mean ratio exp(d̄) and exact asymmetric geometric CI',
    formulaSummary:
      'd_i = ln(B_i) - ln(A_i); t = d̄/(s_d/√n), df = n - 1; GMR = exp(d̄); CI_GMR = [exp(d̄ - t_crit·SE), exp(d̄ + t_crit·SE)]',
    citation: 'Motulsky (2018), Intuitive Biostatistics (4th ed.), Ch. 31 (Ratio Paired t-Test)',
    rEquivalent: 'stats::t.test(log(b), log(a), paired = TRUE) # exp(estimate) & exp(conf.int)',
    pythonEquivalent:
      'res = scipy.stats.ttest_rel(np.log(b), np.log(a)) # GMR = np.exp(np.mean(np.log(b/a)))',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to GraphPad Prism 10 Ratio Paired t-test on t, df, p-value, geometric mean ratio, and asymmetric 95% CI (base-e vs base-10 logs are scale-invariant for t, p, and back-transformed GMR/CI).',
    knownDivergences: [
      'Log-space difference field reports mean(ln(B/A)), whereas Prism displays mean(log10(B/A)) alongside the identical back-transformed geometric mean ratio.',
      'Requires strictly positive paired values (A_i > 0 and B_i > 0); non-positive pairs are omitted.',
    ],
  },

  one_sample_t: {
    algorithmId: 'one_sample_t',
    displayName: "One-Sample Student's t-Test",
    variant:
      "One-sample t-test against hypothetical mean μ_0, df = n - 1, CI of sample mean x̄ ± t_crit·SEM, Cohen's d = (x̄ - μ_0)/s, and Hedges' g",
    formulaSummary: 't = (x̄ - μ_0) / (s / √n); df = n - 1; CI_mean = x̄ ± t_{1-α/2, n-1}·s/√n',
    citation: 'Student (1908), Biometrika 6(1):1-25',
    rEquivalent: 'stats::t.test(x, mu = mu0)',
    pythonEquivalent: 'scipy.stats.ttest_1samp(x, popmean = mu0)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match on t, df, and p-value vs R, SciPy, and Prism 10. Note: ciLower/ciUpper report the CI of the sample mean (matching R t.test$conf.int), whereas Prism reports the CI of the discrepancy (x̄ - μ_0).',
    knownDivergences: [
      'CI target: SigCurve and R return the CI for the sample mean x̄, whereas GraphPad Prism reports the CI for the discrepancy (x̄ - μ_0) = CI_mean - μ_0.',
    ],
  },

  mann_whitney: {
    algorithmId: 'mann_whitney',
    displayName: 'Mann-Whitney U Test (Wilcoxon Rank-Sum)',
    variant:
      'Exact permutation DP when tie-free and nA, nB <= 20; tie-corrected asymptotic normal with 0.5 continuity correction (default) when ties exist or n > 20; exact Hodges-Lehmann shift & CI; rank-biserial r',
    formulaSummary:
      'U_1 = R_A - n_A(n_A+1)/2; Var(U) = (n_A n_B / 12)[N + 1 - Σ(t_j³ - t_j)/(N(N - 1))]; z = (|U_1 - n_A n_B/2| - 0.5)/√Var(U)',
    citation:
      'Mann & Whitney (1947), Ann. Math. Stat. 18(1):50-60; Hodges & Lehmann (1963), Ann. Math. Stat. 34:598-611',
    rEquivalent: 'stats::wilcox.test(a, b, conf.int = TRUE, correct = TRUE)',
    pythonEquivalent: 'scipy.stats.mannwhitneyu(a, b, use_continuity = True, method = "auto")',
    prismParityStatus: 'documented_variant',
    prismParityNote:
      'Exact match to R wilcox.test() and SciPy mannwhitneyu(). Differs from GraphPad Prism 10 when ties are present in small samples (Prism computes exact permutation with ties via shift algorithm, whereas SigCurve/R/SciPy use tie-corrected normal approximation) and on large-sample continuity correction (SigCurve/R/SciPy default ON; Prism defaults OFF).',
    knownDivergences: [
      'With ties on small n: R, SciPy, and SigCurve fall back to tie-corrected normal approximation, whereas Prism uses exact permutation.',
      'Continuity correction: SigCurve defaults to continuityCorrection = true (matching R & SciPy); Prism asymptotic mode omits the 0.5 continuity correction.',
      'Statistic convention: SigCurve/R/SciPy report U_1 = R_A - n_A(n_A+1)/2, whereas Prism displays min(U_1, U_2).',
    ],
  },

  wilcoxon_signed_rank: {
    algorithmId: 'wilcoxon_signed_rank',
    displayName: 'Wilcoxon Matched-Pairs Signed-Rank Test',
    variant:
      'Paired differences d_i = B_i - A_i, statistic W = W+; supports classic Wilcoxon zero-drop (default, matching R/SciPy) and Pratt (1959) zero-ranking (zeroHandling: "pratt", matching Prism 10); exact DP for n_r <= 20 without zeros/ties, else tie-corrected normal with 0.5 continuity correction (default)',
    formulaSummary:
      'Wilcoxon: drop d_i=0, rank |d_i|, Var = n_r(n_r+1)(2n_r+1)/24 - Σ(t³-t)/48. Pratt: rank all |d_i| incl. n_0 zeros, μ = [N(N+1)-n_0(n_0+1)]/4, Var = [N(N+1)(2N+1)-n_0(n_0+1)(2n_0+1)]/24 - Σ_{nz}(t³-t)/48',
    citation:
      'Wilcoxon (1945), Biometrics Bull. 1(6):80-83; Pratt (1959), JASA 54(287):655-667',
    rEquivalent:
      'stats::wilcox.test(b, a, paired = TRUE, correct = TRUE) # coin::wilcoxsign_test(..., zero.method = "Pratt") for Pratt',
    pythonEquivalent:
      'scipy.stats.wilcoxon(b - a, zero_method = "wilcox", correction = True) # pass zero_method="pratt" for Pratt mode',
    prismParityStatus: 'documented_variant',
    prismParityNote:
      'Default zeroHandling is "wilcoxon" (dropping exact zeros, matching R wilcox.test and SciPy default). Setting zeroHandling: "pratt" matches GraphPad Prism 10’s Pratt (1959) zero-handling and scipy.stats.wilcoxon(zero_method="pratt"). Note also that SigCurve uses tie-corrected asymptotic normal with 0.5 continuity correction when zeros or ties occur, whereas Prism computes exact permutation for small tied samples.',
    knownDivergences: [
      'Zero differences (d_i = 0): GraphPad Prism 10 defaults to Pratt (1959) zero-ranking, whereas R stats::wilcox.test() and scipy.stats.wilcoxon() default to dropping zeros ("wilcox"). SigCurve explicitly supports both via zeroHandling.',
      'Continuity correction: SigCurve and R default to 0.5 continuity correction on the asymptotic normal z, whereas scipy.stats.wilcoxon() defaults to correction = False!',
      'Statistic W: SigCurve and R report W+ (positive rank sum); SciPy reports min(W+, W-); Prism reports W = W+ - W-.',
    ],
  },

  one_sample_wilcoxon: {
    algorithmId: 'one_sample_wilcoxon',
    displayName: 'One-Sample Wilcoxon Signed-Rank Test',
    variant:
      'Signed-rank test on d_i = x_i - μ_0 using exact DP (no zeros/ties, n_r <= 20) or tie-corrected asymptotic normal with 0.5 continuity correction; supports Wilcoxon (default) and Pratt zero-handling; Hodges-Lehmann pseudomedian & CI',
    formulaSummary:
      'd_i = x_i - μ_0; W = Σ_{d_i > 0} rank(|d_i|); Hodges-Lehmann estimator = median_{(i<=j)} (x_i + x_j)/2',
    citation: 'Wilcoxon (1945), Biometrics Bull. 1(6):80-83; Pratt (1959), JASA 54(287):655-667',
    rEquivalent: 'stats::wilcox.test(x, mu = mu0, conf.int = TRUE, correct = TRUE)',
    pythonEquivalent:
      'scipy.stats.wilcoxon(np.asarray(x) - mu0, zero_method = "wilcox", correction = True)',
    prismParityStatus: 'documented_variant',
    prismParityNote:
      'Matches R stats::wilcox.test(x, mu = mu0) identically. Same documented Prism differences as paired Wilcoxon: default zero-drop vs Prism Pratt zero-ranking, and tie-corrected asymptotic normal vs Prism exact tied permutation.',
    knownDivergences: [
      'Zero handling: Prism defaults to Pratt when x_i == μ_0; R and SigCurve default to dropping exact zeros (Pratt available via zeroHandling: "pratt").',
      'scipy.stats.wilcoxon() defaults to correction = False, while SigCurve and R default to continuityCorrection = true.',
    ],
  },

  // ==========================================================================
  // 4. ANOVA, Repeated Measures, REML Mixed-Effects & Nested Models
  // ==========================================================================
  one_way_anova: {
    algorithmId: 'one_way_anova',
    displayName: 'Ordinary One-Way ANOVA',
    variant:
      'Classical OLS one-way ANOVA assuming equal group variances, reporting F(k - 1, N - k), η², partial η², and unbiased ω²',
    formulaSummary:
      'F = MS_between / MS_within = [SS_B/(k - 1)] / [SS_W/(N - k)]; ω² = max(0, (SS_B - (k-1)MS_W)/(SS_T + MS_W))',
    citation: 'Fisher (1925), Statistical Methods for Research Workers',
    rEquivalent: 'summary(stats::aov(y ~ group))',
    pythonEquivalent: 'scipy.stats.f_oneway(*groups)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to R stats::aov(), scipy.stats.f_oneway(), and GraphPad Prism 10 Ordinary One-Way ANOVA.',
    knownDivergences: [
      'Assumes homoscedasticity; when group variances differ sharply with unequal n, use Welch ANOVA or Brown-Forsythe ANOVA instead.',
    ],
  },

  welch_anova: {
    algorithmId: 'welch_anova',
    displayName: "Welch's One-Way ANOVA (Unequal Variances)",
    variant:
      'Welch (1951) inverse-variance-weighted one-way ANOVA with exact Welch-Satterthwaite denominator df2',
    formulaSummary:
      'w_i = n_i/s_i²; F_W = [Σ w_i(x̄_i - x̄_w)²/(k-1)] / [1 + 2(k-2)/(k²-1)·Λ]; df_2 = (k²-1)/(3Λ), Λ = Σ(1 - w_i/Σw)²/(n_i-1)',
    citation: 'Welch (1951), Biometrika 38(3-4):330-336',
    rEquivalent: 'stats::oneway.test(y ~ group, var.equal = FALSE)',
    pythonEquivalent: 'statsmodels.stats.oneway.anova_oneway(groups, use_var = "unequal")',
    prismParityStatus: 'exact',
    prismParityNote:
      "Exact match to R stats::oneway.test(var.equal = FALSE), statsmodels anova_oneway(use_var='unequal'), and GraphPad Prism 10 Welch's ANOVA.",
    knownDivergences: [
      'Undefined when any group has zero variance (s_i² = 0 -> w_i = ∞); returns NaN matching R oneway.test().',
      'scipy.stats has no built-in Welch 1-way ANOVA; use statsmodels.stats.oneway.anova_oneway(use_var="unequal").',
    ],
  },

  brown_forsythe_anova: {
    algorithmId: 'brown_forsythe_anova',
    displayName: 'Brown-Forsythe One-Way ANOVA (F*)',
    variant:
      'Classic Brown & Forsythe (1974) heteroscedastic F* test of group means with df1 = k - 1 and Satterthwaite denominator df2',
    formulaSummary:
      'F* = Σ n_i(x̄_i - x̄)² / Σ(1 - n_i/N)s_i²; df_1 = k - 1; df_2 = [Σ c_i²/(n_i - 1)]^{-1}, c_i = (1 - n_i/N)s_i² / Σ_j(1 - n_j/N)s_j²',
    citation: 'Brown & Forsythe (1974), Technometrics 16(1):129-132',
    rEquivalent: 'onewaytests::bf.test(y ~ group, data = df)',
    pythonEquivalent:
      'res = statsmodels.stats.oneway.anova_oneway(groups, use_var = "bf"); res.statistic, res.pvalue2 # .pvalue2 uses classic df1 = k - 1 (.pvalue uses Mehrotra 1997 df_num!)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to GraphPad Prism 10 Brown-Forsythe ANOVA, R onewaytests::bf.test(), and statsmodels anova_oneway(use_var="bf").pvalue2 (classic df1 = k - 1).',
    knownDivergences: [
      'FAMOUS PYTHON TRAP: statsmodels anova_oneway(use_var="bf").pvalue uses Mehrotra (1997) modified fractional numerator df_num, NOT classic Brown & Forsythe (1974) df1 = k - 1; read res.pvalue2 (and res.df2) in statsmodels to match Prism 10, R onewaytests::bf.test, and SigCurve!',
      'Naming trap: Brown-Forsythe ANOVA (F* for unequal-variance means) is distinct from the Brown-Forsythe variance-homogeneity test (median-centered Levene test).',
      'Not present in base R or SciPy; requires onewaytests::bf.test in R or statsmodels in Python.',
    ],
  },

  kruskal_wallis: {
    algorithmId: 'kruskal_wallis',
    displayName: 'Kruskal-Wallis Nonparametric One-Way ANOVA',
    variant:
      'Tie-corrected Kruskal-Wallis H statistic evaluated against asymptotic chi²(df = k - 1), with epsilon-squared effect size',
    formulaSummary:
      'H = [(12/(N(N+1)))Σ R_i²/n_i - 3(N+1)] / [1 - Σ(t_j³ - t_j)/(N(N² - 1))]; p = P(χ²_{k-1} >= H)',
    citation: 'Kruskal & Wallis (1952), JASA 47(260):583-621',
    rEquivalent: 'stats::kruskal.test(y ~ group)',
    pythonEquivalent: 'scipy.stats.kruskal(*groups)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to R stats::kruskal.test(), scipy.stats.kruskal(), and GraphPad Prism 10 for tie-corrected H and chi² p-value (Prism uses exact permutation only for tiny k = 3, n_i <= 5 tables).',
    knownDivergences: [
      'For tiny 3-group designs with n_i <= 5, GraphPad Prism computes exact permutation p-values while R, SciPy, and SigCurve use the asymptotic chi²_{k-1} distribution.',
    ],
  },

  rm_one_way_anova: {
    algorithmId: 'rm_one_way_anova',
    displayName: 'One-Way Repeated-Measures ANOVA',
    variant:
      'Complete-case within-subject ANOVA with orthonormal Helmert contrast SSP matrix, exact Geisser-Greenhouse ε_GG (default) and Lecoutre (1991) unbiased Huynh-Feldt ε_HF sphericity corrections',
    formulaSummary:
      'ε_GG = (tr E)² / [(k - 1)·tr(E²)]; ε_HF = [(df_s + 1)(k - 1)ε_GG - 2] / [(k - 1)(df_s - (k - 1)ε_GG)], df_s = n - 1; F_corr ~ F(ε(k-1), ε(n-1)(k-1))',
    citation:
      'Geisser & Greenhouse (1958), Ann. Math. Stat. 29:885-891; Lecoutre (1991), J. Educ. Stat. 16(4):371-372',
    rEquivalent: 'car::Anova(lm(Y ~ 1), idata = idata, idesign = ~ cond, type = 3)',
    pythonEquivalent:
      'pingouin.rm_anova(dv="y", within="cond", subject="subj", data=df, correction=True) # or statsmodels AnovaRM (uncorrected)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Omnibus F, Geisser-Greenhouse ε_GG, Lecoutre Huynh-Feldt ε_HF, and sphericity-adjusted p-values match GraphPad Prism 10 and R car::Anova() identically.',
    knownDivergences: [
      'Missing values: complete-case RM-ANOVA drops subjects with any missing timepoint; switch to REML Mixed-Effects (reml_mixed) when values are missing.',
      'statsmodels AnovaRM reports only uncorrected F p-values (no GG/HF ε correction).',
      'Post-hoc SE under RM-ANOVA: SigCurve uses pooled within-subject MS_err/df2, whereas Prism 10 with GG active computes pairwise-difference SEs per pair.',
    ],
  },

  friedman: {
    algorithmId: 'friedman',
    displayName: 'Friedman Repeated-Measures Rank Test',
    variant:
      'Complete-case row-ranked Friedman Q with exact within-subject tie correction, chi²(df = k - 1) p-value, and Kendall W effect size',
    formulaSummary:
      'Q = 12·Σ_j(R_j - n(k+1)/2)² / [n·k(k+1) - Σ_i Σ_l(t_{il}³ - t_{il})/(k - 1)]; W = Q / (n(k - 1))',
    citation: 'Friedman (1937), JASA 32(200):675-701',
    rEquivalent: 'stats::friedman.test(y_matrix)',
    pythonEquivalent: 'scipy.stats.friedmanchisquare(*condition_columns)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to R stats::friedman.test(), scipy.stats.friedmanchisquare(), and GraphPad Prism 10 asymptotic chi² Friedman test.',
    knownDivergences: [
      'For very small n and k without ties, Prism reports exact permutation p-values whereas R, SciPy, and SigCurve evaluate chi²_{k-1}.',
      'Requires complete matched rows; subjects with any missing condition are excluded listwise.',
    ],
  },

  two_way_anova: {
    algorithmId: 'two_way_anova',
    displayName: 'Two-Way ANOVA (Type III SS & Mixed/Doubly RM)',
    variant:
      'Exact Type III Sums of Squares via sum-to-zero (contr.sum) QR projection for ordinary unbalanced 2-way ANOVA; multivariate orthonormal Helmert/Kronecker contrast projections with GG & Lecoutre (1991) HF ε for mixed (rm_row/rm_column) and doubly RM (rm_both) designs',
    formulaSummary:
      'Type III SS_effect = RSS(full \\ effect) - RSS(full) under contr.sum coding; Lecoutre ε_HF uses df_err = N - G (mixed) or N - 1 (doubly RM)',
    citation:
      'Maxwell, Delaney & Kelley (2018), Designing Experiments and Analyzing Data (3rd ed.); Lecoutre (1991), J. Educ. Stat. 16:371-372',
    rEquivalent:
      'options(contrasts = c("contr.sum", "contr.poly")); car::Anova(lm(y ~ row * col), type = 3)',
    pythonEquivalent:
      'sm.stats.anova_lm(ols("y ~ C(row, Sum) * C(col, Sum)", data=df).fit(), typ = 3)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Machine-verified exact match to R car::Anova(..., type = 3) for unbalanced full-rank 2-way ANOVA, mixed split-plot RM, and doubly RM (including Lecoutre 1991 Huynh-Feldt ε), matching GraphPad Prism 10’s published Type III / Lecoutre specifications. On missing-cell / rank-deficient designs, SigCurve reports estimable additive-reduced Type II main effects with explicit aliasing warnings (Prism’s unpublished missing-cell heuristics may differ).',
    knownDivergences: [
      'R base anova(lm(y ~ A * B)) computes sequential Type I SS, which depends on factor order and diverges sharply from Prism/SigCurve Type III SS on unbalanced designs.',
      'In statsmodels, calling anova_lm(model, typ=3) with default treatment coding (instead of C(..., Sum)) gives WRONG main-effect Type III SS!',
      'Classic Huynh-Feldt (1976) uses N instead of N - G in mixed 2-way RM, diverging from Lecoutre (1991) used by SigCurve, R car::Anova, and Prism 10.',
    ],
  },

  reml_mixed_effects: {
    algorithmId: 'reml_mixed_effects',
    displayName: 'REML Linear Mixed-Effects Model',
    variant:
      'Exact profiled REML log-likelihood; Sherman-Morrison O(N) block algebra + exact analytical score-root polish + analytical 2×2 REML Fisher info & Fai-Cornelius (1996) Satterthwaite df for 1-way RM & mixed 2-way RM; block-Cholesky + bounded Nelder-Mead with subject-level df for doubly RM (two_way_rm_both)',
    formulaSummary:
      'ℓ_REML(θ) = -0.5[(N-p)ln(2π) + ln|V(θ)| + ln|X^T V⁻¹ X| + (N-p)ln σ̂_e²(θ) + (N-p)]; Wald F with Fai-Cornelius Satterthwaite df_den',
    citation:
      'Patterson & Thompson (1971), Biometrika 58(3):545-554; Fai & Cornelius (1996), J. Stat. Comput. Simul. 54:363-378',
    rEquivalent:
      'm <- lme4::lmer(y ~ factor + (1 | subject), REML = TRUE); lmerTest::anova(m, type = 3, ddf = "Satterthwaite")',
    pythonEquivalent:
      'statsmodels.formula.api.mixedlm("y ~ C(factor, Sum)", df, groups=df["subject"]).fit(reml = True) # Wald chi2 only; no Satterthwaite df',
    prismParityStatus: 'documented_variant',
    prismParityNote:
      'Machine-verified against R lme4::lmer(..., REML=TRUE) + lmerTest/Fai-Cornelius Satterthwaite variance components, REML log-likelihood, marginal means, and F-statistics (including 3-VC doubly RM Satterthwaite df). Differs from GraphPad Prism 10 default mixed-effects when Prism applies Geisser-Greenhouse df scaling instead of compound-symmetry Satterthwaite df (opt-in via dfMethod="geisser_greenhouse"); note Prism’s proprietary REML solver tolerances and boundary rules are unpublished, so small edge-case differences vs. Prism are possible.',
    knownDivergences: [
      'statsmodels MixedLM reports asymptotic Wald z/chi² tests without Satterthwaite denominator df, overstating significance on small biological sample sizes.',
      'GraphPad Prism 10 mixed-effects defaults to applying Geisser-Greenhouse correction unless compound symmetry is assumed; SigCurve uses compound-symmetry REML with Fai-Cornelius Satterthwaite df (matching lme4/lmerTest) for 1-way & mixed 2-way RM, and subject-level bounded df for doubly RM.',
      'When σ̂_u² converges at 0 (singular boundary), SigCurve retains the random effect and flags singularBoundary = true rather than silently dropping it.',
    ],
  },

  nested_t_anova: {
    algorithmId: 'nested_t_anova',
    displayName: 'Hierarchical Nested t-Test & Nested One-Way ANOVA',
    variant:
      '2-level REML random-intercept model y_ijk = μ_i + b_ij + ε_ijk solved via Sherman-Morrison profiled REML + Fai-Cornelius (1996) Satterthwaite df at biological-replicate level, reporting σ²_bio, σ²_tech, and ICC',
    formulaSummary:
      'y_{ijk} = μ_i + b_{ij} + ε_{ijk}, b_{ij} ~ N(0, σ²_bio), ε_{ijk} ~ N(0, σ²_tech); ICC = σ²_bio / (σ²_bio + σ²_tech)',
    citation:
      'Lazic (2010), BMC Neurosci. 11:5; Lord et al. (2020), J. Cell Biol. 219(6):e202001064 (SuperPlots)',
    rEquivalent:
      'm <- lme4::lmer(y ~ group + (1 | group:bio_rep), REML = TRUE); lmerTest::anova(m, ddf = "Satterthwaite")',
    pythonEquivalent:
      'statsmodels.formula.api.mixedlm("y ~ C(group)", df, groups=df["bio_rep"]).fit(reml = True) # lacks Satterthwaite df',
    prismParityStatus: 'exact',
    prismParityNote:
      'Machine-verified exact match to R lme4/lmerTest Satterthwaite REML variance components and biological-level df, matching GraphPad Prism 10’s published Nested t-test / Nested 1-way ANOVA specification (on singular σ²_bio = 0 boundaries SigCurve retains the random effect and flags singularBoundary; Prism’s closed-source boundary heuristics are unpublished).',
    knownDivergences: [
      'Treating technical replicates as independent in an ordinary t-test/ANOVA (pseudoreplication) severely inflates Type I error by using N_tech - k df instead of biological-level Satterthwaite df.',
      'statsmodels MixedLM matches REML variance components but lacks Satterthwaite df for small numbers of biological replicates.',
    ],
  },

  // ==========================================================================
  // 5. Post-Hoc Multiple Comparisons & Multiplicity Adjustments (All 10)
  // ==========================================================================
  tukey_hsd: {
    algorithmId: 'tukey_hsd',
    displayName: "Tukey's Honestly Significant Difference (Tukey-Kramer HSD)",
    variant:
      'Tukey-Kramer all-pairs test using exact Studentized range distribution Q_{k, df} via Copenhaver-Holland (1988) + cancellation-free composite Gauss-Legendre upper-tail quadrature (< 1e-11)',
    formulaSummary:
      'q_{ij} = |x̄_i - x̄_j| / √[(MS_W/2)(1/n_i + 1/n_j)]; p_adj = P(Q_{k, df_W} > q_{ij}); CI = (x̄_i - x̄_j) ± q_{1-α, k, df_W}·SE_q',
    citation:
      'Tukey (1949); Kramer (1956), Biometrics 12(3):307-310; Copenhaver & Holland (1988), J. Stat. Comput. Simul. 30:1-15',
    rEquivalent: 'stats::TukeyHSD(stats::aov(y ~ group))',
    pythonEquivalent: 'scipy.stats.tukey_hsd(*groups)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to R stats::TukeyHSD(), scipy.stats.tukey_hsd(), and GraphPad Prism 10 Tukey multiple comparisons (< 1e-9).',
    knownDivergences: [
      'statsmodels pairwise_tukeyhsd uses an older approximation for Studentized range p-values on extreme tails; prefer scipy.stats.tukey_hsd() for exact parity with SigCurve and R.',
    ],
  },

  dunnett: {
    algorithmId: 'dunnett',
    displayName: "Dunnett's Many-to-One Multiple Comparisons",
    variant:
      'Exact two-sided multivariate-t quadrature supporting arbitrary unequal group sizes via correlation factors λ_i = √(n_i / (n_0 + n_i)) (zero Monte Carlo noise, < 1e-10)',
    formulaSummary:
      't_i = (x̄_i - x̄_0) / √[MS_W(1/n_i + 1/n_0)]; Corr(T_i, T_j) = λ_i λ_j; p_adj = P(max_r |T_r| > |t_i|)',
    citation: 'Dunnett (1955), JASA 50(272):1096-1121; Dunnett (1964), Biometrics 20(3):482-491',
    rEquivalent:
      'multcomp::glht(aov(y ~ group), linfct = multcomp::mcp(group = "Dunnett")) # or emmeans::contrast(em, "trt.vs.ctrl")',
    pythonEquivalent: 'scipy.stats.dunnett(*treatments, control = ctrl)',
    prismParityStatus: 'exact',
    prismParityNote:
      "Exact match to R multcomp/mvtnorm, scipy.stats.dunnett(), and GraphPad Prism 10 Dunnett's test for both balanced and unbalanced group sizes.",
    knownDivergences: [
      'scipy.stats.dunnett() uses randomized quasi-Monte Carlo (QMC) integration by default, causing small run-to-run jitter unless random_state is pinned; SigCurve uses deterministic quadrature accurate to < 1e-10.',
      'Requires pooled ANOVA MS_within; for unequal variances use Dunnett T3 instead.',
    ],
  },

  sidak: {
    algorithmId: 'sidak',
    displayName: 'Šídák Multiple Comparisons Adjustment',
    variant:
      'Cancellation-free single-step Šídák p_adj = -expm1(m·log1p(-p)) on pooled-t pairwise p-values with simultaneous CIs at α_pair = 1 - (1 - α)^(1/m)',
    formulaSummary:
      'p_adj = 1 - (1 - p_i)^m; α_pair = 1 - (1 - α)^{1/m}; CI = (x̄_i - x̄_j) ± t_{1-α_pair/2, df}·SE',
    citation: 'Šídák (1967), JASA 62(318):626-633',
    rEquivalent: '1 - (1 - raw_p)^m # or emmeans::pairs(em, adjust = "sidak")',
    pythonEquivalent: 'statsmodels.stats.multitest.multipletests(raw_p, method = "sidak")[1]',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to statsmodels multipletests(method="sidak"), R emmeans(adjust="sidak"), and GraphPad Prism 10 Šídák post-hoc test.',
    knownDivergences: [
      'Naive 1 - (1 - p)^m loses precision for p < 1e-12; SigCurve uses -expm1(m * log1p(-p)) to stay accurate into extreme tails.',
    ],
  },

  holm_sidak: {
    algorithmId: 'holm_sidak',
    displayName: 'Holm-Šídák Step-Down Multiple Comparisons',
    variant:
      'Step-down Holm-Šídák monotonicity-enforced adjusted p-values on sorted raw p-values; reports unadjusted (1 - α) pairwise t CIs (matching Prism 10)',
    formulaSummary:
      'Sort p_(1) <= ... <= p_(m); p_adj,(i) = max_{j<=i} [1 - (1 - p_(j))^{m - j + 1}]',
    citation: 'Holm (1979), Scand. J. Stat. 6(2):65-70; Šídák (1967), JASA 62:626-633',
    rEquivalent:
      '# Step-down cummax(1 - (1 - sort(p))^(m:1)) (base R p.adjust only offers Holm-Bonferroni "holm")',
    pythonEquivalent: 'statsmodels.stats.multitest.multipletests(raw_p, method = "holm-sidak")[1]',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to statsmodels multipletests(method="holm-sidak") and GraphPad Prism 10 Holm-Šídák adjusted p-values (with unadjusted CIs since step-down procedures have no simultaneous CI).',
    knownDivergences: [
      'Base R p.adjust(..., method="holm") implements Holm-Bonferroni, NOT Holm-Šídák; Holm-Šídák is slightly more powerful.',
      'Step-down procedures cannot invert into simultaneous CIs; Prism omits CIs while SigCurve reports unadjusted pairwise CIs alongside Holm-Šídák p-values.',
    ],
  },

  bonferroni: {
    algorithmId: 'bonferroni',
    displayName: 'Bonferroni Multiple Comparisons Adjustment',
    variant:
      'Single-step Bonferroni p_adj = min(1, m·p_i) on pooled-t pairwise p-values with simultaneous CIs at α/m',
    formulaSummary: 'p_adj = min(1, m·p_i); CI = (x̄_i - x̄_j) ± t_{1 - α/(2m), df}·SE',
    citation: 'Dunn (1961), JASA 56(293):52-64',
    rEquivalent: 'stats::p.adjust(raw_p, method = "bonferroni")',
    pythonEquivalent: 'statsmodels.stats.multitest.multipletests(raw_p, method = "bonferroni")[1]',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to R p.adjust(method="bonferroni"), statsmodels, and GraphPad Prism 10 Bonferroni post-hoc test.',
    knownDivergences: [
      'Pairwise t-tests inside ANOVA post-hoc use pooled MS_within and df_within, NOT standalone unpooled two-sample t-tests (which use smaller df and different SEs).',
    ],
  },

  bh_fdr: {
    algorithmId: 'bh_fdr',
    displayName: 'Benjamini-Hochberg (BH) False Discovery Rate',
    variant:
      'Benjamini & Hochberg (1995) linear step-up monotonicity-enforced FDR q-values over finite p-values',
    formulaSummary: 'Sort p_(1) <= ... <= p_(m); q_(i) = min(1, min_{j >= i} (m / j)·p_(j))',
    citation: 'Benjamini & Hochberg (1995), J. R. Stat. Soc. B 57(1):289-300',
    rEquivalent: 'stats::p.adjust(raw_p, method = "BH")',
    pythonEquivalent: 'scipy.stats.false_discovery_control(raw_p, method = "bh")',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to R p.adjust(method="BH"), scipy.stats.false_discovery_control(method="bh"), statsmodels fdr_bh, and GraphPad Prism 10 BH FDR.',
    knownDivergences: [
      'Controls expected False Discovery Rate (FDR <= Q), NOT family-wise error rate (FWER); q-values are generally smaller than Bonferroni/Holm adjusted p-values.',
    ],
  },

  bky_fdr: {
    algorithmId: 'bky_fdr',
    displayName: 'Benjamini-Krieger-Yekutieli (BKY) Two-Stage Adaptive FDR',
    variant:
      'Two-stage linear step-up adaptive FDR: Stage 1 BH at q\' = q/(1 + q) estimates m_0 = m - r_1; Stage 2 scales BH q-values by (m_0/m)(1 + q) (discoveries where q_i <= q)',
    formulaSummary:
      'r_1 = max{i : p_(i) <= (i/m)·q/(1+q)}; m̂_0 = m - r_1; q_BKY,i = min(1, q_BH,i · (m̂_0/m)(1 + q))',
    citation: 'Benjamini, Krieger & Yekutieli (2006), Biometrika 93(3):491-507',
    rEquivalent:
      'mutoss::TSBKY(raw_p, alpha = q) # base R p.adjust does not include two-stage BKY',
    pythonEquivalent:
      'statsmodels.stats.multitest.multipletests(raw_p, alpha = q, method = "fdr_tsbky")',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to GraphPad Prism 10’s recommended two-stage linear step-up BKY FDR discovery decisions and statsmodels fdr_tsbky.',
    knownDivergences: [
      'BKY q-values depend explicitly on target Q (via Stage 1 threshold q/(1 + q)), unlike BH q-values which are threshold-independent.',
      'Not available in base R p.adjust() or scipy.stats.false_discovery_control(); requires statsmodels fdr_tsbky in Python.',
    ],
  },

  dunn: {
    algorithmId: 'dunn',
    displayName: "Dunn's Nonparametric Rank-Sum Post-Hoc Test",
    variant:
      'Tie-corrected pooled-rank SE for Kruskal-Wallis (and within-subject tie-corrected rank-sum SE for Friedman) with two-sided normal z and Bonferroni adjustment (default)',
    formulaSummary:
      'KW: SE_{ij} = √[(N(N+1)/12 - Σ(t³-t)/(12(N-1)))·(1/n_i + 1/n_j)]; z_{ij} = (R̄_i - R̄_j)/SE_{ij}; p_adj = min(1, m·2Φ(-|z_{ij}|))',
    citation: 'Dunn (1964), Technometrics 6(3):241-252',
    rEquivalent: 'FSA::dunnTest(y ~ g, method = "bonferroni") # or dunn.test::dunn.test(y, g, method = "bonferroni", altp = TRUE)',
    pythonEquivalent: 'scikit_posthocs.posthoc_dunn(groups, p_adjust = "bonferroni")',
    prismParityStatus: 'exact',
    prismParityNote:
      "Exact match to GraphPad Prism 10 Dunn's post-hoc test for both Kruskal-Wallis and Friedman (including tie correction and Bonferroni multiplicity adjustment).",
    knownDivergences: [
      'dunn.test::dunn.test() in R reports ONE-sided p-values by default unless altp = TRUE is passed, and defaults to method = "none" (unadjusted)!',
      'scikit_posthocs.posthoc_dunn() defaults to p_adjust = None (unadjusted) and FSA::dunnTest() defaults to Holm rather than Bonferroni.',
      'Omitting the tie-correction term Σ(t³ - t)/(12(N - 1)) inflates SE and yields overly conservative p-values on tied data.',
    ],
  },

  games_howell: {
    algorithmId: 'games_howell',
    displayName: 'Games-Howell Unequal-Variance Post-Hoc Test',
    variant:
      'Pairwise Welch-Satterthwaite df_ij + exact Studentized range distribution Q_{k, df_ij} (k = total groups) via composite Gauss-Legendre quadrature',
    formulaSummary:
      'q_{ij} = |x̄_i - x̄_j|/√((v_i + v_j)/2), v_i = s_i²/n_i; df_{ij} = (v_i+v_j)²/[v_i²/(n_i-1)+v_j²/(n_j-1)]; p_adj = P(Q_{k, df_ij} > q_{ij})',
    citation: 'Games & Howell (1976), J. Educ. Stat. 1(2):113-125',
    rEquivalent: 'rstatix::games_howell_test(df, y ~ group) # or PMCMRplus::gamesHowellTest',
    pythonEquivalent: 'pingouin.pairwise_gameshowell(dv = "y", between = "group", data = df)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to GraphPad Prism 10 Games-Howell post-hoc test (recommended after Welch/Brown-Forsythe ANOVA when n_i > 50 or unequal variances), R rstatix, and pingouin.',
    knownDivergences: [
      'Uses pairwise unpooled variances and individual Welch-Satterthwaite df_ij rather than pooled ANOVA MS_within.',
      'Not included in base R or SciPy; requires rstatix/PMCMRplus in R or pingouin in Python.',
    ],
  },

  dunnett_t3: {
    algorithmId: 'dunnett_t3',
    displayName: "Dunnett's T3 Unequal-Variance Post-Hoc Test",
    variant:
      'Pairwise Welch-Satterthwaite df_ij + exact Studentized Maximum Modulus (SMM) distribution with m = number of comparisons in family (ρ = 0, 24-pt composite Gauss-Legendre radial quadrature)',
    formulaSummary:
      't_{ij} = (x̄_i - x̄_j)/√(v_i + v_j); df_{ij} = Welch-Satterthwaite; p_adj = P(max_{1<=r<=m} |T_r| > |t_{ij}|) under ρ = 0',
    citation: 'Dunnett (1980), JASA 75(372):796-800',
    rEquivalent: 'PMCMRplus::dunnettT3Test(y ~ group)',
    pythonEquivalent:
      '# No SciPy/statsmodels built-in; integrate Studentized Maximum Modulus P(max_{1<=r<=m}|Z_r/S| > |t|) over radial chi_df density',
    prismParityStatus: 'exact',
    prismParityNote:
      "Exact match to GraphPad Prism 10 Dunnett's T3 (Prism's recommended post-hoc after Welch/Brown-Forsythe ANOVA for n_i < 50) and R PMCMRplus::dunnettT3Test().",
    knownDivergences: [
      'Dunnett T3 is NOT Dunnett many-to-one test: T3 uses Studentized Maximum Modulus (SMM, ρ = 0) with pairwise Welch df for unequal variances across all pairs (or selected family).',
      'Absent from SciPy and statsmodels; requires numerical SMM quadrature.',
    ],
  },

  // ==========================================================================
  // 6. Contingency Tables, ROC & Survival Analysis
  // ==========================================================================
  fisher_exact: {
    algorithmId: 'fisher_exact',
    displayName: "Fisher's Exact Test (2×2 & R×C Fisher-Freeman-Halton)",
    variant:
      '2×2 normalized adjacent hypergeometric weights with exact comparisons for ambiguous ties (P(k) <= P_obs). R×C uses Mehta-Patel column-wise network branch-and-bound (2M node budget, deterministic 50k Fisher-Yates MC fallback).',
    formulaSummary:
      '2×2: p = Σ_{k : P(k) <= P(a)} C(r_1, k)C(r_2, c_1 - k) / C(N, c_1); R×C: Σ_{T : P(T) <= P(T_obs)} P(T | row & col margins)',
    citation:
      'Fisher (1922), J. R. Stat. Soc. 85:87-94; Mehta & Patel (1983), JASA 78(382):427-434',
    rEquivalent: 'stats::fisher.test(mat)',
    pythonEquivalent: 'scipy.stats.fisher_exact(mat) # 2×2, two-sided',
    prismParityStatus: 'documented_variant',
    prismParityNote:
      'Uses the default two-sided probability ordering. Numerical agreement on near ties depends on how probabilities are compared.',
    knownDivergences: [
      'For 2×2 tables R stats::fisher.test includes probabilities up to 1 + 1e-7 times the observed probability. SigCurve excludes strictly more probable tables even within this tolerance.',
      'Prism offers a legacy "double the one-sided p-value" option that differs from sum-of-small-probabilities on asymmetric tables; SigCurve, R, SciPy, and Prism default all use sum-of-small-probabilities.',
      'For R×C tables SigCurve uses Fisher-Freeman-Halton with a sampling fallback when the search budget is exceeded.',
    ],
  },

  chi_square: {
    algorithmId: 'chi_square',
    displayName: "Pearson's Chi-Square & Cochran-Armitage Trend Test",
    variant:
      'Pearson χ² without Yates continuity correction by default (optional Yates 0.5 correction on 2×2); Cochran-Armitage linear-score trend test (df = 1) on 2×C or R×2 tables',
    formulaSummary:
      'χ² = Σ (|O_ij - E_ij| - c)² / E_ij (c = 0 default, 0.5 if Yates on 2×2), df = (R-1)(C-1); Trend: z = Σ(x_j - n_j p̂)(s_j - s̄) / √[p̂(1-p̂)Σ n_j(s_j - s̄)²]',
    citation:
      'Pearson (1900), Philos. Mag. 50:157-175; Armitage (1955), Biometrics 11(3):375-386',
    rEquivalent:
      'stats::chisq.test(mat, correct = FALSE) # stats::prop.trend.test(x, n) for Cochran-Armitage trend',
    pythonEquivalent:
      'scipy.stats.chi2_contingency(mat, correction = False) # statsmodels.stats.contingency_tables.Table.test_ordinal_association for trend',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to GraphPad Prism 10 Chi-square (default without Yates correction) and Chi-square test for trend, as well as R chisq.test(correct = FALSE) and prop.trend.test().',
    knownDivergences: [
      'CRITICAL DEFAULT TRAP: Both R chisq.test() and scipy.stats.chi2_contingency() default to Yates continuity correction ON for 2×2 tables (correct=TRUE / correction=True), whereas SigCurve and GraphPad Prism default to OFF (pass correct=FALSE / correction=False to match).',
    ],
  },

  baptista_pike_or: {
    algorithmId: 'baptista_pike_or',
    displayName: 'Baptista-Pike Exact Conditional Odds Ratio 95% CI',
    variant:
      'Exact two-sided minimum-likelihood (sum-of-small-probabilities) inversion under Fisher noncentral hypergeometric distribution in log-space (also supports Woolf logit CI with +0.5 Haldane-Anscombe zero adjustment)',
    formulaSummary:
      'Find θ_L, θ_U solving P_minlike(A = a | θ) = α under P(k | θ) ∝ C(n_1, k)C(n_2, m_1 - k)·θ^k (no +0.5 zero hack needed)',
    citation: 'Baptista & Pike (1977), Applied Statistics 26(2):214-220 (Algorithm AS 115)',
    rEquivalent:
      'exact2x2::exact2x2(mat, tsmethod = "minlike", conf.int = TRUE)$conf.int # NOT base fisher.test()$conf.int (Cornfield)',
    pythonEquivalent:
      '# No SciPy built-in for Baptista-Pike minlike CI (scipy odds_ratio uses Cornfield equal-tailed or Woolf); requires noncentral hypergeometric minlike root-finding',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to GraphPad Prism 10 recommended Baptista-Pike exact conditional Odds Ratio 95% CI (handles zero cells cleanly without +0.5 adjustment).',
    knownDivergences: [
      'R stats::fisher.test()$conf.int and scipy.stats.contingency.odds_ratio(kind="conditional").confidence_interval() compute Cornfield (1956) equal-tailed conditional CIs (P(X>=a)=α/2, P(X<=a)=α/2), which are wider than Baptista-Pike minlike CIs!',
      'Woolf logit CI (scipy odds_ratio(kind="sample")) relies on asymptotic normality and fails on zero cells without Haldane-Anscombe +0.5 adjustment, diverging severely on small counts.',
      'Point estimate reported is sample OR = (a·d)/(b·c), whereas R fisher.test()$estimate reports the conditional MLE of OR.',
    ],
  },

  roc_delong: {
    algorithmId: 'roc_delong',
    displayName: 'ROC Curve & Exact DeLong AUC Variance / Comparison',
    variant:
      'Exact trapezoidal AUC (= U/(mn)), O((m+n)log(m+n)) exact DeLong (1988) / Sun & Xu (2014) midrank structural-component SE (optional Hanley-McNeil SE), Wilson 95% CIs for sensitivity/specificity, Youden J cutoff, tie-corrected Mann-Whitney null p-value vs AUC = 0.5, and exact paired/unpaired 2-curve DeLong z-test',
    formulaSummary:
      'AUC = (1/m)Σ V_{10,i}; Var_DeLong(AUC) = S_{10}/m + S_{01}/n; CI = [max(0, AUC - z·SE), min(1, AUC + z·SE)]; 2-curve z = (AUC_A - AUC_B)/√(Var_A + Var_B - 2·Cov_AB)',
    citation:
      'DeLong, DeLong & Clarke-Pearson (1988), Biometrics 44(3):837-845; Sun & Xu (2014), IEEE Signal Process. Lett. 21(11):1389-1393',
    rEquivalent:
      'r1 <- pROC::roc(y, s1); pROC::auc(r1); sqrt(pROC::var(r1, method = "delong")); pROC::roc.test(r1, r2, method = "delong")',
    pythonEquivalent:
      'sklearn.metrics.roc_auc_score(y, s) # AUC only; SciPy/scikit-learn lack DeLong SE & 2-curve test — requires Sun-Xu placement helper',
    prismParityStatus: 'sigcurve_enhanced',
    prismParityNote:
      'AUC, midpoint thresholds, and Wilson sensitivity/specificity CIs match Prism 10 and R pROC. SigCurve upgrades default AUC SE to exact DeLong (1988) (matching R pROC to < 1e-13) and adds exact 2-curve paired/unpaired DeLong comparison (Prism defaults to Wilson/Brown or Hanley-McNeil SE and lacks 2-curve DeLong testing; Hanley-McNeil SE remains selectable via seMethod: "hanley_mcneil").',
    knownDivergences: [
      'GraphPad Prism 10 defaults to Wilson/Brown CI (and previously Hanley-McNeil SE), which differs from exact nonparametric DeLong SE (matched to R pROC).',
      'Null p-value against AUC = 0.5 uses exact tie-corrected Mann-Whitney null SE rather than alternative-hypothesis DeLong/Hanley-McNeil SE (which can collapse to 0 when AUC = 1.0).',
      'For unpaired 2-curve DeLong comparison, SigCurve evaluates the standard normal z = (AUC_A - AUC_B)/sqrt(Var_A + Var_B) per DeLong (1988), whereas R pROC::roc.test(..., paired=FALSE) applies a Welch-Satterthwaite t df approximation to the same test statistic (paired 2-curve DeLong matches R pROC to < 1e-12).',
      'scikit-learn computes ROC AUC but provides no DeLong SE, CI, or 2-curve DeLong test.',
    ],
  },

  kaplan_meier: {
    algorithmId: 'kaplan_meier',
    displayName: 'Kaplan-Meier Product-Limit Survival Estimator',
    variant:
      'Product-limit Ŝ(t) with Greenwood SE, asymmetric log-log 95% confidence bands (default; optional linear Greenwood), R survfit midpoint median rule when Ŝ(t) = 0.5 exactly, and Brookmeyer-Crowley (1982) median 95% CI',
    formulaSummary:
      'Ŝ(t) = Π_{t_i<=t}(1 - d_i/n_i); SE_GW = Ŝ(t)√(Σ d_i/(n_i(n_i - d_i))); CI_loglog = Ŝ(t)^{exp(±z·SE_{ln S}/|ln Ŝ(t)|)}',
    citation:
      'Kaplan & Meier (1958), JASA 53(282):457-481; Greenwood (1926); Brookmeyer & Crowley (1982), Biometrics 38(1):29-41',
    rEquivalent: 'survival::survfit(survival::Surv(time, status) ~ 1, conf.type = "log-log")',
    pythonEquivalent: 'lifelines.KaplanMeierFitter().fit(time, event_observed = status)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to R survival::survfit(conf.type="log-log"), Python lifelines KaplanMeierFitter, and GraphPad Prism 10 Ŝ(t), Greenwood SE, and asymmetric log-log 95% CIs. When Ŝ(t) hits 0.5000 exactly, SigCurve matches R survfit’s midpoint rule 0.5(t_i + t_{i+1}) (Prism reports t_i).',
    knownDivergences: [
      'R survival::survfit() defaults to conf.type = "log", NOT "log-log"; always pass conf.type = "log-log" to match SigCurve, lifelines, and GraphPad Prism 10.',
      'Exact-0.5 median tie: when Ŝ(t_i) = 0.5000 exactly, R survfit and SigCurve take the midpoint 0.5(t_i + t_{next drop}), whereas Prism reports t_i.',
      'Brookmeyer-Crowley median CI skips points where Ŝ(t) = 0 (undefined Greenwood SE), matching R survfit.',
    ],
  },

  log_rank: {
    algorithmId: 'log_rank',
    displayName: 'Mantel-Cox Log-Rank Test & Survival Hazard Ratios',
    variant:
      'Exact K-arm hypergeometric-variance Mantel-Cox log-rank (w_i = 1) & linear-score trend test (df = 1), plus 2-arm Mantel-Haenszel (Peto) HR = exp((O_A - E_A)/V) and Log-rank HR = (O_A/E_A)/(O_B/E_B) with 95% CIs',
    formulaSummary:
      'χ² = U^T V⁺ U (K-1 df); HR_MH = exp((O_A - E_A)/V), SE = 1/√V; HR_LR = (O_A/E_A)/(O_B/E_B), SE = √(1/E_A + 1/E_B)',
    citation: 'Mantel (1966), Cancer Chemother. Rep. 50(3):163-170; Peto et al. (1977), Br. J. Cancer 35:1-39',
    rEquivalent: 'survival::survdiff(survival::Surv(time, status) ~ group, rho = 0)',
    pythonEquivalent:
      'lifelines.statistics.logrank_test(tA, tB, eA, eB) # lifelines does not emit Mantel-Haenszel or Log-rank HR directly',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to R survival::survdiff(rho = 0), lifelines logrank_test, and GraphPad Prism 10 for χ², df, p-value, Mantel-Haenszel HR + CI, and Log-rank HR + CI (< 1e-12).',
    knownDivergences: [
      'Hazard Ratio mismatch: Cox proportional hazards (survival::coxph / lifelines CoxPHFitter) estimates partial-likelihood HR, which differs from both Mantel-Haenszel (Peto) HR and Log-rank HR reported by SigCurve and Prism when HR is far from 1.',
      'R survdiff() does not compute HR or CI; Prism and SigCurve report both Mantel-Haenszel and Log-rank HRs.',
    ],
  },

  gehan_breslow: {
    algorithmId: 'gehan_breslow',
    displayName: 'Gehan-Breslow-Wilcoxon Survival Test',
    variant:
      'Risk-set-weighted survival comparison (w_i = N_i, total subjects at risk at event time t_i) with exact hypergeometric variance matrix',
    formulaSummary:
      'U_g = Σ_i N_i (d_{ig} - e_{ig}); V_{ab} = Σ_i N_i² · [D_i(N_i - D_i)/(N_i²(N_i - 1))]·n_{ia}(δ_{ab}N_i - n_{ib}); χ² = U^T V⁺ U',
    citation: 'Gehan (1965), Biometrika 52:203-223; Breslow (1970), Biometrika 57(3):579-594',
    rEquivalent:
      'coin::logrank_test(Surv(time, status) ~ factor(group), type = "Gehan-Breslow") # NOT survdiff(rho = 1), which is Peto-Peto!',
    pythonEquivalent: 'lifelines.statistics.logrank_test(tA, tB, eA, eB, weightings = "wilcoxon")',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to GraphPad Prism 10 Gehan-Breslow-Wilcoxon test and lifelines logrank_test(weightings = "wilcoxon") (< 1e-12).',
    knownDivergences: [
      'FAMOUS R TRAP: survival::survdiff(..., rho = 1) implements the Peto & Peto modification (weights = Ŝ(t_i)), NOT true Gehan-Breslow-Wilcoxon (weights = N_i)! They diverge whenever censoring occurs.',
      'Weights early timepoints more heavily than late timepoints and depends on the censoring pattern.',
    ],
  },

  // ==========================================================================
  // 7. Nonlinear Regression, Profile CIs, Model Comparison & Method Comparison
  // ==========================================================================
  nlreg_4pl_5pl: {
    algorithmId: 'nlreg_4pl_5pl',
    displayName: 'Nonlinear Regression (4PL / 5PL & 43-Equation Catalog)',
    variant:
      'Column-scaled stacked Householder QR Levenberg-Marquardt with Nielsen damping, deterministic multi-start seeds, box constraints, true LogEC50 5PL parameterization (LogXb = LogEC50 + log10(2^(1/S)-1)/H), fixed observed-data weighting (1/Y, 1/Y², 1/X, 1/X², 1/SD²), and IRLS robust losses (Lorentzian/ROUT, Huber, Tukey)',
    formulaSummary:
      '4PL: Y = Bottom + (Top - Bottom)/(1 + 10^{(LogEC50 - X)·H}); 5PL: LogXb = LogEC50 + log10(2^{1/S}-1)/H, Y = Bottom + (Top - Bottom)/(1 + 10^{(LogXb - X)·H})^S',
    citation:
      'Motulsky & Christopoulos (2004), Fitting Models to Biological Data Using Linear and Nonlinear Regression; Moré (1978), Lect. Notes Math. 630:105-116',
    rEquivalent:
      'stats::nls(y ~ Bottom + (Top - Bottom)/(1 + 10^((LogEC50 - x)*HillSlope)), algorithm = "port") # drc::LL.5() uses LogXb, NOT LogEC50!',
    pythonEquivalent:
      'scipy.optimize.curve_fit(f_4pl_or_5pl_logec50, x, y, sigma = y_if_1_over_Y2, absolute_sigma = False) # use shifted LogXb formula for 5PL!',
    prismParityStatus: 'documented_variant',
    prismParityNote:
      'Machine-verified against NIST StRD (27/27 nonlinear datasets), R stats::nls, and SciPy for unweighted OLS 4PL, true-LogEC50 5PL, global shared-parameter fits, and Lorentzian robust regression. For 1/Y² weighting, SigCurve uses fixed observation weights 1/max(|Y_i|, y_floor)² (matching scipy.curve_fit(sigma=y), NOT iterative predicted-value 1/Ŷ² weighting). Note: Prism’s closed-source LM initial-guess seeding, stopping criteria, and "Ambiguous" cutoffs are unpublished, so poorly conditioned or partial curves may trigger different heuristic flags vs. Prism.',
    knownDivergences: [
      '5PL LogEC50 vs LogXb trap: naive 5PL equations and R drc::LL.5() fit the inflection point X_b (where f(X_b) != (Bottom+Top)/2 when S != 1); SigCurve and Prism parameterize directly in LogEC50 via LogXb = LogEC50 + log10(2^(1/S)-1)/H so f(LogEC50) = (Bottom+Top)/2 identically.',
      '1/Y² weighting: SigCurve uses fixed observed-Y weights 1/max(|Y_i|, y_floor)² (matching Prism classic 1/Y² and curve_fit sigma=y), NOT iteratively reweighted 1/Ŷ².',
      'scipy.optimize.curve_fit() returns symmetric Wald CIs from pcov, NOT profile-likelihood CIs (see nlreg_profile_ci).',
    ],
  },

  nlreg_profile_ci: {
    algorithmId: 'nlreg_profile_ci',
    displayName: 'Asymmetrical Profile-Likelihood 95% Confidence Intervals',
    variant:
      'Exact F-threshold likelihood-profile root finding: fixes θ_j = v, re-optimizes all nuisance θ_{-j} via damped LM, traces outward with warm-started continuation + safeguarded Brent refinement (relTol = 1e-8), explicitly classifying unbounded plateaus (single-series default; global shared fits use asymptotic Wald CIs)',
    formulaSummary:
      'Solve SS_profile(θ_j) = min_{θ_{-j}} SS(θ_j, θ_{-j}) = SS_min · (1 + F_{1, df, 1 - α} / df) for lower and upper roots',
    citation:
      'Bates & Watts (1988), Nonlinear Regression Analysis and Its Applications, Ch. 6; Motulsky & Christopoulos (2004)',
    rEquivalent: 'MASS::confint.nls(fit, level = 0.95) # exact F-profile likelihood CI',
    pythonEquivalent:
      '# NOT in scipy.optimize.curve_fit (which gives symmetric Wald CI ± t*sqrt(diag(pcov))); use constrained least_squares + brentq on SS_min*(1 + f.ppf(0.95, 1, df)/df)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Machine-verified against R confint(nls_fit) and independent Python constrained F-contour root finding on single-series fits, matching GraphPad Prism 10’s published "Asymmetrical (profile-likelihood)" F-threshold specification (global multi-curve shared fits report asymptotic Wald CIs). Note: Prism’s internal bracketing and "???" unbounded cutoff heuristics are unpublished, so weakly identified ridges may classify slightly differently vs. Prism.',
    knownDivergences: [
      'FAMOUS PYTHON TRAP: scipy.optimize.curve_fit() pcov yields symmetric Wald intervals θ̂ ± t·SE that severely understate upper/lower uncertainty or cross physical boundaries on partial or steep sigmoid curves.',
      'Unbounded plateaus (missing Top/Bottom asymptote) are explicitly reported as lower_unbounded / upper_unbounded / unbounded and flag ambiguous = true rather than printing fake finite Wald intervals.',
    ],
  },

  nlreg_model_compare: {
    algorithmId: 'nlreg_model_compare',
    displayName: 'Nonlinear Model Comparison (Extra-SS F-Test & AICc)',
    variant:
      'Extra sum-of-squares F-test for nested models (df_null > df_alt > 0) and Burnham-Anderson small-sample AICc with K = nFreeParams + 1 (including σ²) and normalized Akaike weights',
    formulaSummary:
      'F = [(SS_null - SS_alt)/(df_null - df_alt)] / (SS_alt / df_alt); AICc = N·ln(SS/N) + 2K + 2K(K+1)/(N - K - 1), K = p_free + 1; w_i = exp(-0.5·Δ_i)/Σ exp(-0.5·Δ_j)',
    citation:
      'Burnham & Anderson (2002), Model Selection and Multimodel Inference (2nd ed.); Motulsky & Christopoulos (2004)',
    rEquivalent:
      'stats::anova(fit_null, fit_alt) # AICc: ΔAICc matches MuMIn::AICc(fit_null, fit_alt) identically',
    pythonEquivalent:
      'F = ((ss0 - ss1)/(df0 - df1)) / (ss1/df1); p = scipy.stats.f.sf(F, df0 - df1, df1); aicc = n*np.log(ss/n) + 2*K + 2*K*(K+1)/(n-K-1)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to GraphPad Prism 10 Compare tab for Extra-SS F-test, raw AICc, ΔAICc, and Akaike probability of preferred model.',
    knownDivergences: [
      'R AIC() / MuMIn::AICc() includes the Gaussian constant N(ln(2π) + 1) in raw AICc values, whereas Prism and SigCurve omit it; ΔAICc and Akaike weights are mathematically identical.',
      'Forgetting to count σ² in K (using K = p_free instead of p_free + 1) corrupts the small-sample 2K(K+1)/(N-K-1) penalty.',
    ],
  },

  deming_passing_bablok: {
    algorithmId: 'deming_passing_bablok',
    displayName: 'Method Comparison (Deming Type II & Passing-Bablok Regression)',
    variant:
      'Deming Type II closed-form cancellation-free slope (variance ratio λ = σ_y²/σ_x²) with Linnet (1990) leave-one-out jackknife SE & t_{n-2} CI; Passing-Bablok (1983) shifted-median pairwise slope (omitting S_ij = -1) with nonparametric rank CI & Kolmogorov-Smirnov CUSUM linearity test',
    formulaSummary:
      'Deming: min Σ[(x_i-x̂_i)² + (y_i-a-b x̂_i)²/λ], jackknife SE; Passing-Bablok: b = shifted median of (y_j-y_i)/(x_j-x_i), a = median(y_i - b x_i)',
    citation:
      'Linnet (1990), Clin. Chem. 36(6):884-888; Passing & Bablok (1983), J. Clin. Chem. Clin. Biochem. 21(11):709-720',
    rEquivalent:
      'mcr::mcreg(x, y, method.reg = "Deming", method.ci = "jackknife", error.ratio = lambda); mcr::mcreg(x, y, method.reg = "PaBa")',
    pythonEquivalent:
      'scipy.odr.ODR(...) # Deming slope matches for fixed λ, but ODR uses asymptotic SE instead of Linnet jackknife SE; Passing-Bablok has no SciPy built-in',
    prismParityStatus: 'exact',
    prismParityNote:
      'Deming slope, intercept, and Linnet leave-one-out jackknife SEs/CIs match GraphPad Prism 10 and R mcr::mcreg() identically. Passing-Bablok matches R mcr::mcreg(method.reg="PaBa") (not built into Prism 10).',
    knownDivergences: [
      'scipy.odr computes asymptotic Fisher-information SEs rather than Linnet (1990) leave-one-out jackknife SEs used by SigCurve, Prism 10, and clinical chemistry R package mcr.',
      'Ordinary least squares (OLS) attenuates slope toward 0 whenever X has measurement error.',
    ],
  },

  // ==========================================================================
  // 8. Correlation, PCA & Sample-Size / Power Screening
  // ==========================================================================
  pearson_spearman_kendall: {
    algorithmId: 'pearson_spearman_kendall',
    displayName: 'Correlation Analysis (Pearson r, Spearman ρ, Kendall τ_b)',
    variant:
      'Pearson r (exact Student-t df = n - 2, Fisher-z CI); Spearman ρ (midranks, Student-t df = n - 2, Fieller-Hartley-Pearson/Bonett-Wright CI); Kendall τ_b (exact tie-corrected asymptotic variance, no continuity correction); optional matrix BH-FDR q-values',
    formulaSummary:
      'Pearson/Spearman: t = r√((n-2)/(1-r²)), df = n - 2; Kendall τ_b = (C - D)/√((n_0 - t_x)(n_0 - t_y)), z = (C - D)/√Var_tie(S)',
    citation:
      'Pearson (1895); Spearman (1904); Kendall (1945), Biometrika 33:239-251; Bonett & Wright (2000), Psychometrika 65:23-28',
    rEquivalent:
      'stats::cor.test(x, y, method = "pearson"); stats::cor.test(x, y, method = "spearman", exact = FALSE); stats::cor.test(x, y, method = "kendall", exact = FALSE)',
    pythonEquivalent:
      'scipy.stats.pearsonr(x, y); scipy.stats.spearmanr(x, y); scipy.stats.kendalltau(x, y, method = "asymptotic")',
    prismParityStatus: 'documented_variant',
    prismParityNote:
      'Pearson r, t, p, and Fisher-z CI match R, SciPy, and Prism 10 identically. Spearman ρ and Student-t p match R (exact=FALSE) and SciPy identically (Prism uses exact permutation for n <= 17 without ties and basic Fisher-z CI without the Bonett-Wright √(1 + ρ²/2) factor). Kendall τ_b matches R (exact=FALSE) and SciPy asymptotic mode identically.',
    knownDivergences: [
      'Spearman CI: SigCurve uses the more accurate Bonett-Wright / Fieller SE √((1 + ρ²/2)/(n - 3)), whereas Prism uses basic Fisher-z SE 1/√(n - 3).',
      'Small-n exact p-values: R cor.test(method="spearman"/"kendall") and Prism default to exact permutation on small tie-free samples, while SigCurve and scipy.stats.spearmanr use the tie-safe Student-t / asymptotic normal approximation.',
    ],
  },

  pca: {
    algorithmId: 'pca',
    displayName: 'Principal Component Analysis (PCA)',
    variant:
      'Complete-case listwise rows, mean-centered and z-standardized with sample SD (ddof = 1, default standardize = true), Thin SVD X_c = U Σ V^T, eigenvalues λ_k = σ_k² / (n - 1), deterministic sign convention (largest-magnitude loading per PC is positive)',
    formulaSummary:
      'X_c = U Σ V^T (scaled by s_j with ddof = 1); λ_k = σ_k² / (n - 1); Scores = U Σ; Loadings = V',
    citation: 'Jolliffe (2002), Principal Component Analysis (2nd ed.), Springer',
    rEquivalent: 'stats::prcomp(mat, center = TRUE, scale. = standardize)',
    pythonEquivalent:
      'from sklearn.decomposition import PCA; X_std = (X - X.mean(0)) / X.std(0, ddof=1); PCA().fit(X_std)',
    prismParityStatus: 'exact',
    prismParityNote:
      'Exact match to R stats::prcomp(center = TRUE, scale. = standardize) and GraphPad Prism 10 standardized PCA on eigenvalues, proportion of variance, scores, and loadings (up to deterministic sign convention).',
    knownDivergences: [
      'FAMOUS PYTHON TRAP: sklearn.preprocessing.StandardScaler divides by population SD (ddof = 0), which scales PCA eigenvalues by (n - 1)/n relative to R prcomp(), Prism 10, and SigCurve (ddof = 1)!',
      'Principal component sign (+/-) is arbitrary across SVD implementations; SigCurve enforces a deterministic sign where the largest-magnitude loading in each PC is positive.',
    ],
  },

  power: {
    algorithmId: 'power',
    displayName: 'Sample-Size & Power Adequacy Guardrail (Prospective Power Not Yet an Analysis Node)',
    variant:
      'Implemented in guardrails/diagnostics.ts & agentic/peer-review.ts as minimum biological sample-size screening (`low_sample_size` warning when any group has n < 3 biological replicates). Prospective/post-hoc statistical power & sample-size calculation is NOT currently implemented as a standalone AnalysisSpec node in @sigcurve/stat-core.',
    formulaSummary:
      'Guardrail rule: flag warning when min_g(n_g) < 3 biological replicates (prospective power requires external noncentral t/F calculation)',
    citation: 'Cohen (1988), Statistical Power Analysis for the Behavioral Sciences (2nd ed.)',
    rEquivalent:
      'pwr::pwr.t.test(d = d, sig.level = 0.05, power = 0.80, type = "two.sample") # external R package for prospective power',
    pythonEquivalent:
      'statsmodels.stats.power.TTestIndPower().solve_power(effect_size = d, alpha = 0.05, power = 0.80) # external helper for prospective power',
    prismParityStatus: 'documented_variant',
    prismParityNote:
      'GraphPad Prism 10 also does not include prospective power/sample-size calculation (GraphPad sells StatMate separately). SigCurve provides automatic low-n (< 3) peer-review guardrails and explicitly directs users to R pwr / statsmodels.stats.power for prospective sample-size planning.',
    knownDivergences: [
      'SigCurve does not compute post-hoc "observed power" (which is a redundant 1-to-1 transform of the p-value; Hoenig & Heisey 2001).',
      'For prospective power calculations, use R pwr::pwr.t.test / pwr.anova.test or Python statsmodels.stats.power.',
    ],
  },
});

const POST_HOC_TO_ALGORITHM_ID: Readonly<Record<PostHocMethod, AlgorithmId>> = {
  tukey: 'tukey_hsd',
  dunnett: 'dunnett',
  sidak: 'sidak',
  holm_sidak: 'holm_sidak',
  bonferroni: 'bonferroni',
  games_howell: 'games_howell',
  dunnett_t3: 'dunnett_t3',
  dunn: 'dunn',
  bh_fdr: 'bh_fdr',
  bky_fdr: 'bky_fdr',
};

/**
 * Retrieve a single entry from `ALGORITHM_REGISTRY` by algorithmId (returns a safe copy).
 */
export function getAlgorithmSignature(algorithmId: string): MethodSignature | undefined {
  if (!Object.prototype.hasOwnProperty.call(ALGORITHM_REGISTRY, algorithmId)) {
    return undefined;
  }
  return cloneSignature(ALGORITHM_REGISTRY[algorithmId as AlgorithmId]);
}

/**
 * Retrieve the `MethodSignature` for any PostHocMethod.
 */
export function getPostHocMethodSignature(method: PostHocMethod): MethodSignature {
  return cloneSignature(ALGORITHM_REGISTRY[POST_HOC_TO_ALGORITHM_ID[method]]);
}

/**
 * Return all entries in `ALGORITHM_REGISTRY` in canonical deterministic order.
 */
export function listAlgorithmRegistry(): MethodSignature[] {
  return Object.values(ALGORITHM_REGISTRY).map(cloneSignature);
}

function appendPostHocMetadata(
  base: MethodSignature,
  postHocMethod?: PostHocMethod,
): MethodSignature {
  if (!postHocMethod) return base;
  const ph = ALGORITHM_REGISTRY[POST_HOC_TO_ALGORITHM_ID[postHocMethod]];
  return {
    ...base,
    variant: `${base.variant}; Post-hoc: ${ph.displayName}`,
    citation: `${base.citation}; Post-hoc: ${ph.citation}`,
    knownDivergences: [...base.knownDivergences, ...ph.knownDivergences],
  };
}

/**
 * Resolve the exact, option-aware `MethodSignature` for any `AnalysisSpec`
 * (and optional computed `AnalysisResult`).
 *
 * Guarantees that every evaluated `AnalysisResult` carries truthful provenance
 * matching its exact runtime options (e.g. Pratt vs. Wilcoxon zero-handling,
 * Yates correction on/off, Baptista-Pike vs. Woolf OR CI, GG vs. HF sphericity,
 * profile-likelihood vs. Wald CIs, 1/Y² weighting, and post-hoc multiplicity).
 */
export function getMethodSignatureForAnalysis(
  spec: AnalysisSpec,
  result?: AnalysisResult,
): MethodSignature {
  switch (spec.kind) {
    case 'descriptive':
      return cloneSignature(ALGORITHM_REGISTRY.descriptive);

    case 'assumptions': {
      const tests = spec.tests;
      if (tests && tests.length === 1) {
        const only = tests[0]!;
        if (only === 'shapiro_wilk') return cloneSignature(ALGORITHM_REGISTRY.shapiro_wilk);
        if (only === 'dagostino_pearson') return cloneSignature(ALGORITHM_REGISTRY.dagostino_pearson);
        if (only === 'anderson_darling') return cloneSignature(ALGORITHM_REGISTRY.anderson_darling);
        if (only === 'lognormality') return cloneSignature(ALGORITHM_REGISTRY.lognormality);
        return cloneSignature(ALGORITHM_REGISTRY.homoscedasticity);
      }
      const activeNames: string[] = [];
      const resA = result?.kind === 'assumptions' ? result : undefined;
      const hasSW = resA
        ? resA.perGroup.some((g) => g.shapiroWilk !== undefined)
        : !tests || tests.includes('shapiro_wilk');
      const hasDP = resA
        ? resA.perGroup.some((g) => g.dagostinoPearson !== undefined)
        : !tests || tests.includes('dagostino_pearson');
      const hasAD = resA
        ? resA.perGroup.some((g) => g.andersonDarling !== undefined)
        : !tests || tests.includes('anderson_darling');
      const hasLN = resA
        ? resA.perGroup.some((g) => g.lognormality !== undefined)
        : !tests || tests.includes('lognormality');
      const hasVar = resA
        ? resA.homoscedasticity !== undefined
        : !tests ||
          tests.includes('brown_forsythe') ||
          tests.includes('levene') ||
          tests.includes('bartlett');
      if (hasSW) activeNames.push('Shapiro-Wilk (Royston AS R94)');
      if (hasDP) activeNames.push("D'Agostino-Pearson K²");
      if (hasAD) activeNames.push('Anderson-Darling (Stephens A*²)');
      if (hasLN) activeNames.push('Normal vs. Lognormal AICc');
      if (hasVar) activeNames.push('Brown-Forsythe / Levene / Bartlett variance tests');
      const base = cloneSignature(ALGORITHM_REGISTRY.shapiro_wilk);
      return {
        ...base,
        displayName: 'Normality & Homoscedasticity Assumptions Suite',
        variant:
          activeNames.length > 0
            ? activeNames.join('; ')
            : base.variant,
        rEquivalent:
          'stats::shapiro.test(x); nortest::ad.test(x); car::leveneTest(y ~ g, center = median); stats::bartlett.test(y ~ g)',
        pythonEquivalent:
          'scipy.stats.shapiro(x); scipy.stats.normaltest(x); scipy.stats.levene(*groups, center="median"); scipy.stats.bartlett(*groups)',
      };
    }

    case 'outliers':
      return cloneSignature(
        spec.method === 'grubbs'
          ? ALGORITHM_REGISTRY.grubbs_outliers
          : ALGORITHM_REGISTRY.rout_outliers,
      );

    case 'one_sample_test': {
      if (spec.method !== 'wilcoxon_signed_rank') {
        return cloneSignature(ALGORITHM_REGISTRY.one_sample_t);
      }
      const sig = cloneSignature(ALGORITHM_REGISTRY.one_sample_wilcoxon);
      const zeroMode = spec.zeroHandling ?? 'wilcoxon';
      const cc = spec.continuityCorrection ?? true;
      if (zeroMode === 'pratt') {
        sig.variant = `One-sample Wilcoxon signed-rank on d_i = x_i - μ_0 using Pratt (1959) zero-ranking (zeroHandling = "pratt"), W = W+, tie-corrected asymptotic normal (${cc ? 'with 0.5 continuity correction' : 'no continuity correction'}), Hodges-Lehmann pseudomedian & CI`;
        sig.rEquivalent = 'coin::wilcoxsign_test(x ~ rep(mu0, length(x)), zero.method = "Pratt")';
        sig.pythonEquivalent = `scipy.stats.wilcoxon(np.asarray(x) - mu0, zero_method = "pratt", correction = ${cc ? 'True' : 'False'}, method = "approx")`;
        sig.prismParityNote =
          'Pratt (1959) zero-handling matches GraphPad Prism 10 default zero-handling and scipy.stats.wilcoxon(zero_method="pratt") (note: SigCurve uses tie-corrected asymptotic normal when zeros/ties occur, while Prism uses exact permutation on small tied samples).';
      } else if (!cc) {
        sig.rEquivalent = 'stats::wilcox.test(x, mu = mu0, conf.int = TRUE, correct = FALSE)';
        sig.pythonEquivalent =
          'scipy.stats.wilcoxon(np.asarray(x) - mu0, zero_method = "wilcox", correction = False)';
      }
      return sig;
    }

    case 'two_sample_test': {
      switch (spec.method) {
        case 'student_t':
          return cloneSignature(ALGORITHM_REGISTRY.unpaired_t);
        case 'welch_t':
          return cloneSignature(ALGORITHM_REGISTRY.welch_t);
        case 'paired_t':
          return cloneSignature(ALGORITHM_REGISTRY.paired_t);
        case 'ratio_paired_t':
          return cloneSignature(ALGORITHM_REGISTRY.ratio_paired_t);
        case 'mann_whitney': {
          const sig = cloneSignature(ALGORITHM_REGISTRY.mann_whitney);
          const cc = spec.continuityCorrection ?? true;
          if (!cc) {
            sig.variant = sig.variant.replace(
              'with 0.5 continuity correction (default)',
              'without continuity correction (continuityCorrection = false)',
            );
            sig.rEquivalent = 'stats::wilcox.test(a, b, conf.int = TRUE, correct = FALSE)';
            sig.pythonEquivalent =
              'scipy.stats.mannwhitneyu(a, b, use_continuity = False, method = "auto")';
          }
          return sig;
        }
        case 'wilcoxon_signed_rank': {
          const sig = cloneSignature(ALGORITHM_REGISTRY.wilcoxon_signed_rank);
          const zeroMode = spec.zeroHandling ?? 'wilcoxon';
          const cc = spec.continuityCorrection ?? true;
          if (zeroMode === 'pratt') {
            sig.variant = `Pratt (1959) zero-ranking mode (zeroHandling = "pratt") on d_i = B_i - A_i, W = W+, tie-corrected asymptotic normal (${cc ? 'with 0.5 continuity correction' : 'no continuity correction'})`;
            sig.rEquivalent = `coin::wilcoxsign_test(b ~ a, zero.method = "Pratt") # exact Pratt z-variance`;
            sig.pythonEquivalent = `scipy.stats.wilcoxon(b - a, zero_method = "pratt", correction = ${cc ? 'True' : 'False'}, method = "approx")`;
            sig.prismParityNote =
              'Pratt (1959) zero-handling matches GraphPad Prism 10 default zero-handling and scipy.stats.wilcoxon(zero_method="pratt") (note: SigCurve uses tie-corrected asymptotic normal when zeros/ties occur, while Prism uses exact permutation on small tied datasets).';
          } else if (!cc) {
            sig.rEquivalent = 'stats::wilcox.test(b, a, paired = TRUE, correct = FALSE)';
            sig.pythonEquivalent =
              'scipy.stats.wilcoxon(b - a, zero_method = "wilcox", correction = False)';
          }
          return sig;
        }
      }
      // Exhaustive fallback
      return cloneSignature(ALGORITHM_REGISTRY.welch_t);
    }

    case 'one_way_anova': {
      let base: MethodSignature;
      switch (spec.method) {
        case 'ordinary':
          base = cloneSignature(ALGORITHM_REGISTRY.one_way_anova);
          break;
        case 'welch':
          base = cloneSignature(ALGORITHM_REGISTRY.welch_anova);
          break;
        case 'brown_forsythe':
          base = cloneSignature(ALGORITHM_REGISTRY.brown_forsythe_anova);
          break;
        case 'kruskal_wallis':
          base = cloneSignature(ALGORITHM_REGISTRY.kruskal_wallis);
          break;
        case 'rm_one_way': {
          base = cloneSignature(ALGORITHM_REGISTRY.rm_one_way_anova);
          const sph =
            (result?.kind === 'one_way_anova' ? result.sphericity?.appliedCorrection : undefined) ??
            spec.sphericityCorrection ??
            'geisser_greenhouse';
          const sphLabel =
            sph === 'geisser_greenhouse'
              ? 'Geisser-Greenhouse ε_GG applied'
              : sph === 'huynh_feldt'
                ? 'Lecoutre (1991) Huynh-Feldt ε_HF applied'
                : 'Uncorrected (sphericity assumed)';
          base.variant = `${base.variant} [active: ${sphLabel}]`;
          break;
        }
        case 'friedman':
          base = cloneSignature(ALGORITHM_REGISTRY.friedman);
          break;
      }
      const postHocMethod =
        (result?.kind === 'one_way_anova' ? result.postHoc?.method : undefined) ??
        spec.postHoc?.method;
      return appendPostHocMetadata(base, postHocMethod);
    }

    case 'two_way_anova': {
      const base = cloneSignature(ALGORITHM_REGISTRY.two_way_anova);
      const sph = spec.sphericityCorrection ?? 'geisser_greenhouse';
      if (spec.method === 'ordinary_type3') {
        base.variant =
          'Ordinary Two-Way ANOVA with exact Type III Sums of Squares via sum-to-zero (contr.sum) QR projection';
      } else if (spec.method === 'rm_both') {
        base.variant = `Doubly Repeated-Measures Two-Way ANOVA (rm_both) via Kronecker orthonormal contrasts with ${sph === 'huynh_feldt' ? 'Lecoutre Huynh-Feldt ε_HF' : sph === 'geisser_greenhouse' ? 'Geisser-Greenhouse ε_GG' : 'uncorrected'} sphericity`;
      } else {
        base.variant = `Mixed Split-Plot Two-Way RM ANOVA (${spec.method}) via sum-to-zero multivariate Helmert contrasts (Type III SS) with ${sph === 'huynh_feldt' ? 'Lecoutre (1991) Huynh-Feldt ε_HF' : sph === 'geisser_greenhouse' ? 'Geisser-Greenhouse ε_GG' : 'uncorrected'} sphericity`;
      }
      const postHocMethod =
        (result?.kind === 'two_way_anova' ? result.postHoc?.method : undefined) ??
        spec.postHoc?.method;
      return appendPostHocMetadata(base, postHocMethod);
    }

    case 'reml_mixed': {
      const base = cloneSignature(ALGORITHM_REGISTRY.reml_mixed_effects);
      const dfMethod =
        (result?.kind === 'reml_mixed' ? result.dfMethod : undefined) ??
        spec.dfMethod ??
        'satterthwaite';
      if (spec.design === 'two_way_rm_both') {
        base.variant =
          'Doubly RM 2-way profiled REML (Subject + Subject×Row + Subject×Col) via block-diagonal Cholesky & multi-start bounded Nelder-Mead with subject-level bounded denominator df';
      } else {
        const dfDesc =
          dfMethod === 'geisser_greenhouse'
            ? 'Geisser-Greenhouse degrees of freedom'
            : 'Fai-Cornelius (1996) Satterthwaite denominator df';
        base.variant = `Profiled REML random-intercept mixed model (${spec.design}) via Sherman-Morrison O(N) block algebra, exact analytical score-root polish, and ${dfDesc}`;
      }
      const postHocMethod =
        (result?.kind === 'reml_mixed' ? result.postHoc?.method : undefined) ??
        spec.postHoc?.method;
      return appendPostHocMetadata(base, postHocMethod);
    }

    case 'nested_model': {
      const base = cloneSignature(ALGORITHM_REGISTRY.nested_t_anova);
      base.displayName =
        spec.method === 'nested_t'
          ? 'Hierarchical Nested t-Test (REML)'
          : 'Hierarchical Nested One-Way ANOVA (REML)';
      const postHocMethod =
        (result?.kind === 'nested_model' ? result.postHoc?.method : undefined) ??
        spec.postHoc?.method;
      return appendPostHocMetadata(base, postHocMethod);
    }

    case 'contingency': {
      const ciMethod = spec.ciMethod ?? 'baptista_pike';
      const resC = result?.kind === 'contingency' ? result : undefined;
      const is2x2 = resC ? resC.rows === 2 && resC.cols === 2 : spec.method !== 'chi_square_trend';
      const attachBpDivergences = (sig: MethodSignature): MethodSignature => {
        if (!is2x2) return sig;
        if (ciMethod === 'baptista_pike') {
          sig.variant = `${sig.variant}; 2×2 OR CI: Baptista-Pike (1977) exact conditional minlike inversion`;
          sig.citation = `${sig.citation}; ${ALGORITHM_REGISTRY.baptista_pike_or.citation}`;
          sig.knownDivergences = Array.from(
            new Set([
              ...sig.knownDivergences,
              ...ALGORITHM_REGISTRY.baptista_pike_or.knownDivergences,
            ]),
          );
        } else {
          sig.variant = `${sig.variant}; 2×2 OR CI: Woolf logit (+0.5 Haldane-Anscombe on zero cells)`;
        }
        return sig;
      };

      if (spec.method === 'fisher_exact') {
        return attachBpDivergences(cloneSignature(ALGORITHM_REGISTRY.fisher_exact));
      }
      const base = cloneSignature(ALGORITHM_REGISTRY.chi_square);
      if (spec.method === 'chi_square_trend') {
        base.displayName = 'Cochran-Armitage Chi-Square Test for Trend';
        base.variant =
          'Cochran-Armitage linear-score trend test (scores 1..K, df = 1) on 2×C or R×2 table';
        base.rEquivalent = 'stats::prop.trend.test(x, n)';
        return base;
      }
      if (spec.yatesCorrection) {
        base.variant =
          "Pearson's chi-square test with Yates' 0.5 continuity correction on 2×2 table";
        base.rEquivalent = 'stats::chisq.test(mat, correct = TRUE)';
        base.pythonEquivalent = 'scipy.stats.chi2_contingency(mat, correction = True)';
      }
      return attachBpDivergences(base);
    }

    case 'survival': {
      const resS = result?.kind === 'survival' ? result : undefined;
      const compTest = resS?.comparisonTest ?? spec.comparisonTest ?? 'log_rank';
      const ciType = spec.ciType ?? 'log_log';
      const effAlpha = resS?.alpha ?? spec.alpha ?? 0.05;
      const ciPctNum = Math.round((1 - effAlpha) * 10000) / 100;
      const ciPct = Number.isInteger(ciPctNum) ? String(ciPctNum) : Number(((1 - effAlpha) * 100).toPrecision(4)).toString();
      const singleArm = resS ? resS.curves.length < 2 : false;
      if (singleArm) {
        const km = cloneSignature(ALGORITHM_REGISTRY.kaplan_meier);
        if (ciType === 'asymptotic') {
          km.variant = km.variant.replace(
            'asymmetric log-log 95% confidence bands (default; optional linear Greenwood)',
            `linear asymptotic Greenwood ${ciPct}% confidence bands (ciType = "asymptotic")`,
          );
          km.rEquivalent =
            'survival::survfit(survival::Surv(time, status) ~ 1, conf.type = "plain")';
        } else if (ciPct !== '95') {
          km.variant = km.variant.replace('95% confidence bands', `${ciPct}% confidence bands`);
        }
        return km;
      }
      const base = cloneSignature(
        compTest === 'gehan_breslow_wilcoxon'
          ? ALGORITHM_REGISTRY.gehan_breslow
          : ALGORITHM_REGISTRY.log_rank,
      );
      const compDesc = (
        compTest === 'log_rank_trend'
          ? 'Log-rank test for trend (weighted linear scores across ordered arms, df = 1)'
          : base.variant
      ).replace(/95%/g, `${ciPct}%`);
      base.variant = `Kaplan-Meier (Greenwood SE, ${ciType === 'log_log' ? 'asymmetric log-log' : 'linear Greenwood'} ${ciPct}% CI, Brookmeyer-Crowley median CI) + ${compDesc}`;
      return base;
    }

    case 'roc': {
      const base = cloneSignature(ALGORITHM_REGISTRY.roc_delong);
      const resR = result?.kind === 'roc' ? result : undefined;
      const seMethod = resR?.seMethod ?? spec.seMethod ?? 'delong';
      const effAlpha = resR?.alpha ?? spec.alpha ?? 0.05;
      const ciPctNum = Math.round((1 - effAlpha) * 10000) / 100;
      const ciPct = Number.isInteger(ciPctNum) ? String(ciPctNum) : Number(((1 - effAlpha) * 100).toPrecision(4)).toString();
      if (seMethod === 'hanley_mcneil') {
        base.displayName = 'ROC Curve Analysis (Hanley-McNeil SE)';
        base.variant =
          `Exact trapezoidal AUC (= U/(mn)), Hanley & McNeil (1982) parametric SE, Wilson ${ciPct}% CIs for sensitivity/specificity, Youden J cutoff, tie-corrected Mann-Whitney null p-value`;
        base.citation =
          'Hanley & McNeil (1982), Radiology 143(1):29-36; DeLong et al. (1988), Biometrics 44(3):837-845';
        base.prismParityStatus = 'exact';
        base.prismParityNote =
          'Hanley-McNeil SE matches classic GraphPad Prism ROC SE (with Wilson sensitivity/specificity CIs).';
      } else if (ciPct !== '95') {
        base.variant = base.variant.replace(/95%/g, `${ciPct}%`);
      }
      return base;
    }

    case 'correlation': {
      const base = cloneSignature(ALGORITHM_REGISTRY.pearson_spearman_kendall);
      const resCorr = result?.kind === 'correlation' ? result : undefined;
      const effAlpha = resCorr?.alpha ?? spec.alpha ?? 0.05;
      const ciPctNum = Math.round((1 - effAlpha) * 10000) / 100;
      const ciPct = Number.isInteger(ciPctNum) ? String(ciPctNum) : Number(((1 - effAlpha) * 100).toPrecision(4)).toString();
      const fdrSuffix = spec.fdrAdjust !== false ? ' with BH-FDR matrix q-values' : '';
      if (spec.method === 'pearson') {
        base.displayName = 'Pearson Product-Moment Correlation (r)';
        base.variant = `Pearson r, exact Student-t p-value (df = n - 2), Fisher-z ${ciPct}% CI${fdrSuffix}`;
        base.rEquivalent = 'stats::cor.test(x, y, method = "pearson")';
        base.pythonEquivalent = 'scipy.stats.pearsonr(x, y)';
        base.prismParityStatus = 'exact';
      } else if (spec.method === 'spearman') {
        base.displayName = 'Spearman Rank Correlation (ρ)';
        base.variant = `Spearman midrank ρ, Student-t p-value (df = n - 2), Bonett-Wright/Fieller ${ciPct}% CI${fdrSuffix}`;
        base.rEquivalent = 'stats::cor.test(x, y, method = "spearman", exact = FALSE)';
        base.pythonEquivalent = 'scipy.stats.spearmanr(x, y)';
      } else {
        base.displayName = "Kendall's Rank Correlation (τ_b)";
        base.variant = `Kendall τ_b with exact tie-corrected asymptotic normal variance (no continuity correction)${fdrSuffix}`;
        base.rEquivalent = 'stats::cor.test(x, y, method = "kendall", exact = FALSE)';
        base.pythonEquivalent = 'scipy.stats.kendalltau(x, y, method = "asymptotic")';
      }
      return base;
    }

    case 'pca': {
      const base = cloneSignature(ALGORITHM_REGISTRY.pca);
      const std = spec.standardize ?? true;
      if (!std) {
        base.variant =
          'Complete-case listwise rows, mean-centered only (unstandardized covariance PCA), Thin SVD X_c = U Σ V^T, eigenvalues λ_k = σ_k²/(n - 1)';
        base.rEquivalent = 'stats::prcomp(mat, center = TRUE, scale. = FALSE)';
        base.pythonEquivalent = 'sklearn.decomposition.PCA().fit(X - X.mean(0))';
      }
      return base;
    }

    case 'nonlinear_regression': {
      if (spec.equationId === 'deming' || spec.equationId === 'passing_bablok') {
        const base = cloneSignature(ALGORITHM_REGISTRY.deming_passing_bablok);
        if (spec.equationId === 'deming') {
          base.displayName = 'Deming Type II Linear Regression';
          base.variant = `Deming Type II regression (λ = ${spec.demingVarianceRatio ?? 1}) with Linnet (1990) leave-one-out jackknife SE & t_{n-2} CI`;
          base.rEquivalent = `mcr::mcreg(x, y, method.reg = "Deming", method.ci = "jackknife", error.ratio = ${spec.demingVarianceRatio ?? 1})`;
        } else {
          base.displayName = 'Passing-Bablok Nonparametric Regression';
          base.variant =
            'Passing-Bablok (1983) shifted-median pairwise slope (omitting S_ij = -1), nonparametric rank CI, and Kolmogorov-Smirnov CUSUM linearity test';
          base.rEquivalent = 'mcr::mcreg(x, y, method.reg = "PaBa")';
        }
        return base;
      }

      const resNL = result?.kind === 'nonlinear_regression' ? result : undefined;
      const base = cloneSignature(ALGORITHM_REGISTRY.nlreg_4pl_5pl);
      const eqLabel = resNL?.equationName ?? spec.equationId;
      const weighting = resNL?.weighting ?? spec.weighting ?? 'none';
      const robustLoss =
        resNL?.robustLoss ?? spec.robustLoss ?? (spec.routQPercent !== undefined ? 'lorentzian' : 'none');
      const isGlobal =
        resNL?.isGlobalFit ??
        Object.values(spec.constraints ?? {}).some((c) => c.mode === 'shared');
      const ciMethod =
        resNL?.ciMethod ?? (isGlobal ? 'asymptotic' : (spec.ciMethod ?? 'profile_likelihood'));

      const parts: string[] = [
        `Damped Householder-QR Levenberg-Marquardt (${eqLabel})`,
      ];
      if (spec.equationId === 'asymmetric_5pl') {
        parts.push('exact LogEC50 parameterization (LogXb = LogEC50 + log10(2^(1/S)-1)/H)');
      }
      if (weighting !== 'none') {
        parts.push(`fixed observed-data weighting (${weighting})`);
      } else {
        parts.push('unweighted OLS');
      }
      if (robustLoss !== 'none') {
        if (robustLoss === 'lorentzian') {
          if (isGlobal) {
            parts.push('IRLS Lorentzian robust fit (scale = Weibull type-6 RSDR)');
          } else {
            // Single-series fitNonlinear() automatically runs ROUT outlier detection whenever
            // robustLoss === 'lorentzian' (defaulting Q = 1%) OR spec.routQPercent is set.
            parts.push(
              `IRLS Lorentzian robust fit + ROUT outlier detection (Weibull type-6 RSDR, Q = ${spec.routQPercent ?? 1}%)`,
            );
          }
        } else {
          parts.push(
            !isGlobal && spec.routQPercent !== undefined
              ? `IRLS ${robustLoss} robust regression + ROUT outlier detection (Weibull type-6 RSDR, Q = ${spec.routQPercent}%)`
              : `IRLS ${robustLoss} robust regression`,
          );
        }
      }
      if (isGlobal) {
        parts.push('global shared-parameter fit');
      }
      parts.push(
        ciMethod === 'profile_likelihood'
          ? 'asymmetrical profile-likelihood CIs (F_{1, df, 1-α} contour)'
          : 'asymptotic Wald CIs (± t_crit·SE)',
      );
      if (spec.compareWith) {
        parts.push(
          spec.compareWith.method === 'aicc'
            ? 'AICc model comparison (K = p_free + 1)'
            : 'Extra sum-of-squares F-test & AICc model comparison',
        );
      }

      const divs = [...base.knownDivergences];
      if (ciMethod === 'profile_likelihood') {
        divs.push(...ALGORITHM_REGISTRY.nlreg_profile_ci.knownDivergences);
      } else if (isGlobal) {
        divs.push(
          'Global shared-parameter fits in SigCurve emit symmetrical asymptotic Wald CIs (± t_crit·SE) rather than asymmetrical profile-likelihood CIs.',
        );
      }
      if (spec.compareWith) {
        divs.push(...ALGORITHM_REGISTRY.nlreg_model_compare.knownDivergences);
      }

      const isExactPrism =
        !isGlobal && weighting === 'none' && robustLoss !== 'huber' && robustLoss !== 'tukey';
      const prismParityNote = isGlobal
        ? `Global shared-parameter estimates and SSR match GraphPad Prism 10, but SigCurve currently emits symmetrical asymptotic Wald CIs (± t_crit·SE) for global shared fits rather than Prism 10 default profile-likelihood CIs.${weighting !== 'none' ? ` Weighting (${weighting}) uses fixed observed-data weights.` : ''}`
        : base.prismParityNote;

      return {
        ...base,
        displayName: `Nonlinear Regression — ${eqLabel}`,
        variant: parts.join('; '),
        citation:
          ciMethod === 'profile_likelihood'
            ? `${base.citation}; ${ALGORITHM_REGISTRY.nlreg_profile_ci.citation}`
            : base.citation,
        prismParityStatus: isExactPrism ? 'exact' : 'documented_variant',
        prismParityNote,
        knownDivergences: Array.from(new Set(divs)),
      };
    }
  }
}
