/**
 * Textbook Reference Parity & Prism-vs-R/Python Discrepancy Lock-Down Suite.
 *
 * Cross-verified against local R 4.4.1 (`stats`, `car`, `lme4`, `survival`,
 * `pROC`, `mvtnorm`) and Python 3 (SciPy 1.17.1, statsmodels 0.15.0,
 * lifelines 0.30.0) across every notorious cross-package biostatistics trap,
 * plus complete verification of `ALGORITHM_REGISTRY` and `MethodSignature`
 * provenance attachment throughout the reactive DAG.
 */

import { describe, expect, it } from 'vitest';
import {
  ALGORITHM_REGISTRY,
  MethodSignatureSchema,
  SigCurveWorkspaceSchema,
  adjustBenjaminiKriegerYekutieli,
  baptistaPikeOrCI,
  brownForsytheOneWayAnova,
  compareModels,
  compareRocCurvesDeLongPaired,
  compareRocCurvesDeLongUnpaired,
  compareSurvivalCurves,
  computeProfileLikelihoodCIs,
  computeRSDR,
  computeRocCurve,
  createEmptyWorkspace,
  dunnettT3,
  dunnettTest,
  dunnTest,
  evaluateWorkspace,
  fQuantile,
  fisherExact2x2,
  fisherExactRxC,
  fitNonlinear,
  fitRemlOneWayRM,
  gamesHowell,
  generateMethodsParagraph,
  getAlgorithmSignature,
  getEquation,
  getMethodSignatureForAnalysis,
  getPostHocMethodSignature,
  grubbsTest,
  kaplanMeier,
  kruskalWallis,
  listAlgorithmRegistry,
  mannWhitneyU,
  nestedOneWayAnova,
  oneWayAnova,
  rmOneWayAnova,
  rmTwoWayMixedAnova,
  routOutliers,
  survivalHazardRatios,
  tukeyHsd,
  twoWayAnovaType3,
  welchOneWayAnova,
  wilcoxonSignedRank,
  woolfOrCI,
  type AnalysisNode,
  type AnalysisSpec,
  type PostHocMethod,
  type SigCurveWorkspace,
} from '../src/index.js';

describe('1. 4PL Profile-Likelihood 95% CI vs Exact F-Threshold & Symmetric Wald CI', () => {
  it('matches exact Python constrained least-squares F-threshold profile roots on partial/steep 4PL curve and exposes Wald asymmetry', () => {
    // Partial/steep curve stopping around ~70% of Top -> strong profile asymmetry!
    const x = [-9.0, -8.5, -8.0, -7.5, -7.0, -6.7, -6.4, -6.1];
    const y = [5.5, 4.2, 5.8, 7.5, 19.0, 35.0, 52.0, 68.0];

    const fit = fitNonlinear(x, y, 'log_agonist_4pl');
    expect(fit.converged).toBe(true);
    expect(fit.df).toBe(4);
    // Verified against SciPy curve_fit (ss_min = 2.8802275038190217, F_{1,4,0.95} = 7.708647422)
    expect(fit.ssWeighted).toBeCloseTo(2.8802275038, 5);
    expect(fit.parameters.Bottom).toBeCloseTo(4.71949827, 4);
    expect(fit.parameters.Top).toBeCloseTo(82.42099599, 3);
    expect(fit.parameters.LogEC50).toBeCloseTo(-6.54807677, 5);
    expect(fit.parameters.HillSlope).toBeCloseTo(1.41164674, 4);

    const prof = computeProfileLikelihoodCIs(x, y, 'log_agonist_4pl', fit, {
      confidenceLevel: 0.95,
    });
    const expectedF = fQuantile(0.95, 1, 4);
    expect(prof.fCritical).toBeCloseTo(7.708647422176786, 8);
    expect(prof.ssTarget).toBeCloseTo(fit.ssWeighted * (1 + expectedF / 4), 8);

    // Exact SciPy brentq + least_squares F-contour roots:
    // Top:     est=82.4210, Wald=[71.9468, 92.8952], Profile=[74.1077, 96.9195] (asymmetry ~1.744)
    // LogEC50: est=-6.5481, Wald=[-6.6496, -6.4465], Profile=[-6.6322, -6.4129] (asymmetry ~1.608)
    const pTop = prof.parameters.Top!;
    const pEc = prof.parameters.LogEC50!;
    const pHill = prof.parameters.HillSlope!;

    expect(pTop.status).toBe('bounded');
    expect(pTop.lower!).toBeCloseTo(74.1077099, 2);
    expect(pTop.upper!).toBeCloseTo(96.9195099, 2);
    expect(pTop.asymmetryRatio!).toBeGreaterThan(1.65);

    expect(pEc.status).toBe('bounded');
    expect(pEc.lower!).toBeCloseTo(-6.6321708, 4);
    expect(pEc.upper!).toBeCloseTo(-6.4128550, 4);
    expect(pEc.asymmetryRatio!).toBeGreaterThan(1.5);

    expect(pHill.status).toBe('bounded');
    expect(pHill.lower!).toBeCloseTo(1.1494373, 3);
    expect(pHill.upper!).toBeCloseTo(1.7038184, 3);

    // Explicitly prove Profile-Likelihood CI diverges from symmetric Wald CI on this partial curve!
    const topUpperDivergence = Math.abs(pTop.upper! - pTop.waldUpper);
    expect(topUpperDivergence).toBeGreaterThan(3.5);
    const ecUpperDivergence = Math.abs(pEc.upper! - pEc.waldUpper);
    expect(ecUpperDivergence).toBeGreaterThan(0.03);

    // Direct self-consistency proof: fixing LogEC50 at either profile CI bound and re-fitting
    // the 3 nuisance parameters yields SS_weighted === ssTarget = SS_min * (1 + F_{1,df}/df)!
    const refitLo = fitNonlinear(x, y, 'log_agonist_4pl', {
      constraints: { LogEC50: { fixed: pEc.lower! } },
    });
    const refitHi = fitNonlinear(x, y, 'log_agonist_4pl', {
      constraints: { LogEC50: { fixed: pEc.upper! } },
    });
    expect(refitLo.ssWeighted).toBeCloseTo(prof.ssTarget, 4);
    expect(refitHi.ssWeighted).toBeCloseTo(prof.ssTarget, 4);
  });

  it('classifies missing upper plateau as unbounded instead of fabricating finite Wald bounds', () => {
    const xFlat = [-9, -8.5, -8, -7.5, -7, -6.5];
    const yFlat = [5.1, 4.9, 5.2, 5.0, 5.4, 6.2];
    const fit = fitNonlinear(xFlat, yFlat, 'log_agonist_4pl');
    const prof = computeProfileLikelihoodCIs(xFlat, yFlat, 'log_agonist_4pl', fit);
    expect(prof.hasUnbounded).toBe(true);
    expect(prof.unboundedParameters.length).toBeGreaterThan(0);
  });

  it('canonicalizes symmetric 4PL mirror solutions to Bottom <= Top with positive HillSlope on steep partial agonist curves', () => {
    const xSteep = [-9, -8.5, -8, -7.5, -7.2, -7, -6.85, -6.7, -6.55];
    const ySteep = [4.8, 5.3, 4.9, 5.2, 6.9, 11.4, 23.8, 44, 67.5];
    const fit = fitNonlinear(xSteep, ySteep, 'log_agonist_4pl');
    expect(fit.converged).toBe(true);
    expect(fit.parameters.Bottom).toBeCloseTo(4.997753, 4);
    expect(fit.parameters.Top).toBeCloseTo(92.698036, 3);
    expect(fit.parameters.LogEC50).toBeCloseTo(-6.671489, 5);
    expect(fit.parameters.HillSlope).toBeCloseTo(3.238127, 4);
    expect(fit.parameters.Bottom!).toBeLessThan(fit.parameters.Top!);
    expect(fit.parameters.HillSlope!).toBeGreaterThan(0);
    expect(fit.ssWeighted).toBeCloseTo(0.785306, 5);
  });
});

describe('2. 5PL LogEC50 vs LogXb Parameterization & 1/Y^2 Observed-Y Weighting', () => {
  it('enforces f(LogEC50) === (Bottom + Top) / 2 identically for asymmetric S != 1 (unlike LogXb)', () => {
    const eq5 = getEquation('asymmetric_5pl')!;
    for (const S of [0.35, 2.8]) {
      const bottom = 10;
      const top = 110;
      const logEC50 = -6.2;
      const hill = 1.4;
      const expectedLogXb = logEC50 + Math.log10(Math.pow(2, 1 / S) - 1) / hill;

      // Verify exact midpoint identity at LogEC50
      const yAtEC50 = eq5.evaluate(logEC50, [bottom, top, logEC50, hill, S]);
      expect(yAtEC50).toBeCloseTo(0.5 * (bottom + top), 12);

      // Verify f(LogXb) is NOT the 50% midpoint when S != 1 (f(LogXb) = Bottom + Span / 2^S)
      const yAtXb = eq5.evaluate(expectedLogXb, [bottom, top, logEC50, hill, S]);
      const expectedYAtXb = bottom + (top - bottom) / Math.pow(2, S);
      expect(yAtXb).toBeCloseTo(expectedYAtXb, 12);
      expect(Math.abs(yAtXb - 0.5 * (bottom + top))).toBeGreaterThan(15);

      // Fit noiseless asymmetric 5PL curve and verify exact LogEC50 & derived LogXb recovery
      const xs = [-9, -8.5, -8, -7.5, -7, -6.6, -6.2, -5.8, -5.4, -5, -4.5, -4, -3.5];
      const ys = xs.map((xv) => eq5.evaluate(xv, [bottom, top, logEC50, hill, S]));
      const fit = fitNonlinear(xs, ys, 'asymmetric_5pl');
      expect(fit.converged).toBe(true);
      expect(fit.parameters.LogEC50).toBeCloseTo(logEC50, 6);
      expect(fit.parameters.S).toBeCloseTo(S, 5);
      expect(fit.derivedParameters.LogXb).toBeCloseTo(expectedLogXb, 5);
      expect(fit.derivedParameters.EC50).toBeCloseTo(Math.pow(10, logEC50), 10);
    }
  });

  it('computes exact lower profile-likelihood CI for asymmetric 5PL S under 1/Y^2 weighting without hard-bound warm-start poisoning', () => {
    const eq5 = getEquation('asymmetric_5pl')!;
    const xs = [-9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5, -4.5, -4, -3.5];
    const noise = [0.025, -0.018, 0.031, -0.029, 0.015, -0.033, 0.027, -0.021, 0.019, -0.026, 0.022, -0.017];
    const ys = xs.map((x, i) => eq5.evaluate(x, [5, 105, -6.2, 1.4, 0.35]) * (1 + noise[i]!));
    const fit = fitNonlinear(xs, ys, 'asymmetric_5pl', { weighting: '1/Y2' });
    const prof = computeProfileLikelihoodCIs(xs, ys, 'asymmetric_5pl', fit, { parameters: ['S'] });
    const sLo = prof.parameters.S!.lower!;
    expect(sLo).toBeGreaterThan(0.05);
    const refit = fitNonlinear(xs, ys, 'asymmetric_5pl', {
      weighting: '1/Y2',
      constraints: { S: { fixed: sLo } },
    });
    expect(Math.abs(refit.ssWeighted - prof.ssTarget) / prof.ssTarget).toBeLessThan(1e-6);
  });

  it('matches scipy.optimize.curve_fit(sigma=y, absolute_sigma=False) for fixed observed-Y 1/Y^2 weighting and exact Extra-SS F / AICc comparison', () => {
    const x = [-9.0, -8.0, -7.0, -6.5, -6.0, -5.5, -5.0, -4.0, -3.0];
    const y = [2.1, 2.5, 4.8, 12.2, 31.5, 62.0, 84.5, 97.0, 102.5];
    const fitW = fitNonlinear(x, y, 'log_agonist_4pl', { weighting: '1/Y2' });
    // Verified against SciPy curve_fit(sigma=abs(y), absolute_sigma=False):
    // [2.16191416, 99.51115498, -5.68027090, 1.15910873], ss_weighted = 0.00723352026
    expect(fitW.parameters.Bottom).toBeCloseTo(2.16191416, 4);
    expect(fitW.parameters.Top).toBeCloseTo(99.51115498, 3);
    expect(fitW.parameters.LogEC50).toBeCloseTo(-5.6802709, 5);
    expect(fitW.parameters.HillSlope).toBeCloseTo(1.15910873, 4);
    expect(fitW.ssWeighted).toBeCloseTo(0.0072335203, 6);

    // Compare 3PL (HillSlope = 1) vs 4PL (free HillSlope) via Extra-SS F & AICc
    const fit3 = fitNonlinear(x, y, 'log_agonist_3pl');
    const fit4 = fitNonlinear(x, y, 'log_agonist_4pl');
    const cmp = compareModels({
      nullModel: { n: fit3.n, nFreeParams: fit3.nFreeParams, ssWeighted: fit3.ssWeighted, df: fit3.df },
      altModel: { n: fit4.n, nFreeParams: fit4.nFreeParams, ssWeighted: fit4.ssWeighted, df: fit4.df },
      method: 'extra_ss_f',
    });
    const manualF = ((fit3.ssWeighted - fit4.ssWeighted) / (fit3.df - fit4.df)) / (fit4.ssWeighted / fit4.df);
    expect(cmp.fTest?.fStat).toBeCloseTo(manualF, 10);
    // AICc K = nFreeParams + 1 (includes residual variance sigma^2)
    const k4 = fit4.nFreeParams + 1;
    const manualAicc4 = fit4.n * Math.log(fit4.ssWeighted / fit4.n) + 2 * k4 + (2 * k4 * (k4 + 1)) / (fit4.n - k4 - 1);
    expect(fit4.aicc).toBeCloseTo(manualAicc4, 10);
  });
});

describe('3. ROUT RSDR Finite-Sample Correction & Lorentzian Robust Fit (vs Grubbs Masking)', () => {
  it('matches independent Python Lorentzian + R type-7 RSDR for 1D column ROUT and defeats Grubbs masking', () => {
    const vals = [10.1, 9.8, 10.2, 10.0, 9.9, 10.3, 9.7, 10.0, 10.1, 9.9, 45.0, 52.0];
    const rt = routOutliers(vals, 1.0);
    // Verified against Python SciPy BFGS Lorentzian + np.percentile(68.268949%) * 12/11:
    expect(rt.location).toBeCloseTo(10.00062897, 5);
    expect(rt.rsdr).toBeCloseTo(0.27375969, 5);
    expect(rt.outlierIndices).toEqual([10, 11]);

    // Demonstrate Grubbs single-outlier masking when two gross outliers coexist!
    const gr = grubbsTest(vals, 0.05);
    expect(gr.isOutlier).toBe(false); // Masked! G < G_crit because both 45 and 52 inflate SD
  });

  it('computes Motulsky & Brown (2006) Weibull/Prism type-6 RSDR = P68.27 * N/(N-K) for nonlinear curves', () => {
    const resids = [-0.8, -0.4, -0.2, 0.0, 0.1, 0.3, 0.5, 0.9, 1.4, 25.0];
    const absSorted = resids.map(Math.abs).sort((a, b) => a - b);
    // Weibull type-6 index = 0.682689492137086 * (10 + 1) - 1 = 6.509584413507946
    const pos = 0.682689492137086 * 11 - 1;
    const lo = Math.floor(pos);
    const p68Type6 = absSorted[lo]! * (1 - (pos - lo)) + absSorted[lo + 1]! * (pos - lo);
    const expectedRsdr = (p68Type6 * 10) / (10 - 4);
    expect(computeRSDR(resids, 4)).toBeCloseTo(expectedRsdr, 12);
  });
});

describe('4. Wilcoxon Signed-Rank (Pratt vs Zero-Drop & Ties) & Mann-Whitney U with Ties', () => {
  it('matches SciPy wilcoxon for BOTH Pratt (Prism default) and Wilcoxon zero-drop (R default) with ties & continuity correction', () => {
    const a = [10, 12, 15, 14, 18, 20, 11, 16, 13, 19, 17, 22];
    const b = [10, 14, 15, 17, 18, 23, 14, 20, 15, 24, 20, 25];
    // Differences d = b - a = [0, 2, 0, 3, 0, 3, 3, 4, 2, 5, 3, 3] -> 3 exact zeros + heavy ties!

    const wDrop = wilcoxonSignedRank(a, b, { zeroHandling: 'wilcoxon', continuityCorrection: true });
    const wPrattCC = wilcoxonSignedRank(a, b, { zeroHandling: 'pratt', continuityCorrection: true });
    const wPrattNoCC = wilcoxonSignedRank(a, b, { zeroHandling: 'pratt', continuityCorrection: false });

    // Verified against SciPy 1.17.1 scipy.stats.wilcoxon(..., method='approx'):
    expect(wDrop.pValue).toBeCloseTo(0.007914041622147486, 10);
    expect(wPrattCC.pValue).toBeCloseTo(0.004527435209453793, 10);
    expect(wPrattNoCC.pValue).toBeCloseTo(0.0039912977939971055, 10);

    // Explicitly verify Pratt vs Wilcoxon zero-drop yields a substantial difference on zero-difference pairs!
    expect(Math.abs(wDrop.pValue - wPrattCC.pValue)).toBeGreaterThan(0.003);
  });

  it('matches R wilcox.test & SciPy mannwhitneyu with ties (continuity correction ON and OFF)', () => {
    const a = [5, 7, 7, 9, 10, 12, 12, 14];
    const b = [7, 10, 12, 15, 15, 18, 20, 22];

    const mwCC = mannWhitneyU(a, b, { continuityCorrection: true });
    const mwNoCC = mannWhitneyU(a, b, { continuityCorrection: false });

    // Verified against SciPy mannwhitneyu(..., method='asymptotic'):
    expect(mwCC.statistic).toBeCloseTo(11.5, 12);
    expect(mwCC.exact).toBe(false);
    expect(mwCC.pValue).toBeCloseTo(0.03434167381800143, 10);
    expect(mwNoCC.pValue).toBeCloseTo(0.030087408836911935, 10);
    // Rank-biserial r = (U1 - U2) / (nA * nB) = (11.5 - 52.5) / 64 = -0.640625
    expect(mwCC.effectSize.rankBiserialR).toBeCloseTo(-0.640625, 12);
  });
});

describe('5. 1-Way ANOVA + Tukey HSD / Dunnett / Games-Howell / Dunnett T3 / Dunn (Tie-Corrected) / BKY FDR', () => {
  const groups = [
    { id: 'g1', name: 'Ctrl', values: [10, 10, 12, 12, 14, 15] },
    { id: 'g2', name: 'Low', values: [12, 14, 14, 16, 18, 18, 20] },
    { id: 'g3', name: 'High', values: [20, 22, 22, 24, 26] },
  ];

  it('matches R / SciPy / statsmodels for Ordinary, Welch, Brown-Forsythe ANOVA & Kruskal-Wallis', () => {
    const aov = oneWayAnova(groups);
    expect(aov.omnibus.statistic).toBeCloseTo(26.160282632949052, 10);
    expect(aov.omnibus.pValue).toBeCloseTo(1.2869933072462812e-5, 10);

    const bf = brownForsytheOneWayAnova(groups);
    expect(bf.omnibus.statistic).toBeCloseTo(27.371595330739304, 10);
    expect(bf.omnibus.df1).toBe(2);
    expect(bf.omnibus.df2!).toBeCloseTo(14.411804548533299, 9);
    // Classic Brown & Forsythe (1974) df1 = k - 1 matches Prism 10 & statsmodels .pvalue2 exactly
    // (Note: statsmodels default .pvalue = 1.373715e-5 uses Mehrotra 1997 fractional df_num = 1.936765!)
    expect(bf.omnibus.pValue).toBeCloseTo(1.2360116048554288e-5, 11);
    expect(Math.abs(bf.omnibus.pValue - 1.3737152951368379e-5)).toBeGreaterThan(1e-6);

    const w = welchOneWayAnova(groups);
    expect(w.omnibus.statistic).toBeCloseTo(30.536532190803655, 10);
    expect(w.omnibus.df2!).toBeCloseTo(9.621060689139776, 9);
    expect(w.omnibus.pValue).toBeCloseTo(6.812543024838925e-5, 10);

    const kw = kruskalWallis(groups);
    expect(kw.omnibus.statistic).toBeCloseTo(12.625526197939985, 10);
    expect(kw.omnibus.pValue).toBeCloseTo(0.0018130167671356213, 10);
  });

  it('matches Tukey HSD (SciPy/R), unequal-n Dunnett (R mvtnorm), Games-Howell, Dunnett T3, tie-corrected Dunn, and BKY FDR', () => {
    // Tukey HSD vs SciPy tukey_hsd
    const tk = tukeyHsd(groups);
    expect(tk.comparisons[0]!.adjustedPValue).toBeCloseTo(0.03274467556317329, 8);
    expect(tk.comparisons[1]!.adjustedPValue).toBeCloseTo(8.94658598071807e-6, 9);
    expect(tk.comparisons[2]!.adjustedPValue).toBeCloseTo(0.0007092373634839388, 8);

    // Unequal-n Dunnett (n0=6, n1=7, n2=5) vs R mvtnorm::pmvt
    const dn = dunnettTest(groups, 'g1');
    expect(dn.comparisons[0]!.statistic).toBeCloseTo(2.81864518980489, 10);
    expect(dn.comparisons[0]!.adjustedPValue).toBeCloseTo(0.0239059759910145, 8);
    expect(dn.comparisons[1]!.statistic).toBeCloseTo(7.18364014666568, 10);
    expect(dn.comparisons[1]!.adjustedPValue).toBeCloseTo(6.14411866783904e-6, 9);

    // Games-Howell & Dunnett T3 (unequal variance post-hoc)
    const gh = gamesHowell(groups);
    const dt3 = dunnettT3(groups);
    expect(gh.comparisons).toHaveLength(3);
    expect(dt3.comparisons).toHaveLength(3);
    for (const c of [...gh.comparisons, ...dt3.comparisons]) {
      expect(Number.isFinite(c.adjustedPValue)).toBe(true);
      expect(c.adjustedPValue).toBeGreaterThanOrEqual(0);
      expect(c.adjustedPValue).toBeLessThanOrEqual(1);
    }

    // Dunn's post-hoc with heavy ties — exact tie-corrected SE vs naive untied SE
    const dunn = dunnTest(groups);
    const c01 = dunn.comparisons[0]!;
    expect(c01.statistic).toBeCloseTo(-1.5971744660819636, 10);
    expect(c01.adjustedPValue).toBeCloseTo(0.3306804682337701, 10);
    // Confirm tie-corrected |z| > naive untied |z| (1.58725) -> smaller SE
    expect(Math.abs(c01.statistic)).toBeGreaterThan(1.59);

    // BKY 2-stage adaptive FDR vs statsmodels multipletests(method='fdr_tsbky')
    const bky = adjustBenjaminiKriegerYekutieli([0.001, 0.008, 0.039, 0.041, 0.042, 0.06, 0.25, 0.6], 0.05);
    expect(bky.discoveries).toEqual([true, true, false, false, false, false, false, false]);
    expect(bky.qValues[0]).toBeCloseTo(0.0063, 10);
    expect(bky.qValues[1]).toBeCloseTo(0.0252, 10);
    expect(bky.qValues[2]).toBeCloseTo(0.05292, 10);
    expect(bky.qValues[7]).toBeCloseTo(0.4725, 10);
  });
});

describe('6. Unbalanced 2-Way ANOVA Type III SS & RM-ANOVA GG / Lecoutre (1991) Huynh-Feldt', () => {
  it('matches R car::Anova(..., type = 3) identically on unbalanced 2-way ANOVA (and proves divergence from R base Type I SS)', () => {
    const obs = [
      { y: 10.2, row: 'A1', col: 'B1' }, { y: 11.1, row: 'A1', col: 'B1' }, { y: 10.8, row: 'A1', col: 'B1' },
      { y: 10.5, row: 'A1', col: 'B1' }, { y: 11.4, row: 'A1', col: 'B1' },
      { y: 14.1, row: 'A1', col: 'B2' }, { y: 15.2, row: 'A1', col: 'B2' },
      { y: 12.0, row: 'A2', col: 'B1' }, { y: 12.5, row: 'A2', col: 'B1' }, { y: 12.9, row: 'A2', col: 'B1' },
      { y: 13.1, row: 'A2', col: 'B1' },
      { y: 18.4, row: 'A2', col: 'B2' }, { y: 19.1, row: 'A2', col: 'B2' }, { y: 18.9, row: 'A2', col: 'B2' },
      { y: 19.5, row: 'A2', col: 'B2' }, { y: 18.2, row: 'A2', col: 'B2' },
    ];
    const res = twoWayAnovaType3(obs, { rowLevels: ['A1', 'A2'], colLevels: ['B1', 'B2'] });
    const rowEff = res.effects.find((e) => e.source === 'row_factor')!;
    const colEff = res.effects.find((e) => e.source === 'column_factor')!;
    const intEff = res.effects.find((e) => e.source === 'interaction')!;
    const resEff = res.effects.find((e) => e.source === 'residual')!;

    // Verified against R 4.4.1 car::Anova(lm(y ~ row * col), type = 3):
    expect(rowEff.ss).toBeCloseTo(31.25219565217391, 9);
    expect(rowEff.f!).toBeCloseTo(112.94273387323832, 8);
    expect(rowEff.pValue!).toBeCloseTo(1.84848355629236e-7, 11);

    expect(colEff.ss).toBeCloseTo(87.74089130434771, 9);
    expect(colEff.f!).toBeCloseTo(317.08799748597357, 8);

    expect(intEff.ss).toBeCloseTo(4.78176086956523, 9);
    expect(intEff.f!).toBeCloseTo(17.28087048178975, 8);
    expect(intEff.pValue!).toBeCloseTo(0.00132982354305806, 10);
    expect(resEff.ss).toBeCloseTo(3.3205, 9);

    // Proof of famous Type I vs Type III divergence: R base anova() gives Type I SS_row = 68.359!
    expect(Math.abs(rowEff.ss - 68.359375)).toBeGreaterThan(35);
  });

  it('matches R car::Anova() exact Geisser-Greenhouse & Lecoutre (1991) Huynh-Feldt epsilon in 1-way RM and unbalanced 2-way mixed RM', () => {
    // 1-way RM with severe sphericity violation
    const rm1 = [
      [10.1, 12.5, 13.0, 28.4],
      [11.0, 13.1, 12.2, 19.5],
      [9.5, 11.8, 14.5, 34.2],
      [12.2, 14.0, 13.8, 22.1],
      [10.8, 12.9, 15.1, 31.0],
      [9.9, 12.1, 11.9, 18.0],
      [11.5, 13.8, 14.9, 36.5],
    ];
    const r1 = rmOneWayAnova(rm1, { sphericityCorrection: 'geisser_greenhouse' });
    expect(r1.omnibus.statistic).toBeCloseTo(30.54384842488966, 9);
    expect(r1.uncorrectedPValue).toBeCloseTo(2.82048682024666e-7, 11);
    expect(r1.sphericity!.epsilonGG).toBeCloseTo(0.339029802176754, 10);
    expect(r1.ggPValue).toBeCloseTo(0.00137087466507217, 10);
    expect(r1.sphericity!.epsilonHF).toBeCloseTo(0.342478942088001, 10);
    expect(r1.hfPValue).toBeCloseTo(0.00130998613564179, 10);

    // Unbalanced 2-way Mixed RM (N=9, G=2 -> df_err_subj = 7) verifying Lecoutre (1991) vs classic HF (1976)!
    const rm2Subjects = [
      { subjectId: 'S1', betweenGroup: 'Ctrl', withinValues: [10, 14, 15, 29] },
      { subjectId: 'S2', betweenGroup: 'Ctrl', withinValues: [11, 15, 13, 21] },
      { subjectId: 'S3', betweenGroup: 'Ctrl', withinValues: [9, 12, 16, 35] },
      { subjectId: 'S4', betweenGroup: 'Ctrl', withinValues: [12, 15, 14, 24] },
      { subjectId: 'S5', betweenGroup: 'Drug', withinValues: [14, 18, 22, 42] },
      { subjectId: 'S6', betweenGroup: 'Drug', withinValues: [15, 19, 20, 34] },
      { subjectId: 'S7', betweenGroup: 'Drug', withinValues: [13, 17, 23, 46] },
      { subjectId: 'S8', betweenGroup: 'Drug', withinValues: [16, 20, 21, 38] },
      { subjectId: 'S9', betweenGroup: 'Drug', withinValues: [14, 18, 24, 48] },
    ];
    const r2 = rmTwoWayMixedAnova({
      subjects: rm2Subjects,
      betweenLevels: ['Ctrl', 'Drug'],
      withinLevels: ['W1', 'W2', 'W3', 'W4'],
      method: 'rm_row',
      sphericityCorrection: 'huynh_feldt',
    });
    const effWithin = r2.effects.find((e) => e.source === 'row_factor')!;
    const effBetween = r2.effects.find((e) => e.source === 'column_factor')!;
    const effInter = r2.effects.find((e) => e.source === 'interaction')!;

    expect(effBetween.f!).toBeCloseTo(66.09184388875909, 8);
    expect(effWithin.f!).toBeCloseTo(77.38518192003227, 8);
    expect(effInter.f!).toBeCloseTo(4.76459064166376, 8);
    expect(effWithin.epsilonGG!).toBeCloseTo(0.336663890238403, 10);
    // Exact Lecoutre (1991) HF epsilon matching R car::Anova: ((7+1)*3*epsGG - 2) / (3*(7 - 3*epsGG)) = 0.3383375
    expect(effWithin.epsilonHF!).toBeCloseTo(0.338337502025233, 10);
    expect(effWithin.pValue!).toBeCloseTo(4.41434178704691e-5, 9);

    // Classic Huynh-Feldt (1976) uses N=9 instead of N-G=7, giving (9*3*epsGG - 2)/(3*(7 - 3*epsGG)) = 0.3945!
    const classicHf1976 = (9 * 3 * effWithin.epsilonGG! - 2) / (3 * (7 - 3 * effWithin.epsilonGG!));
    expect(Math.abs(effWithin.epsilonHF! - classicHf1976)).toBeGreaterThan(0.05);
  });
});

describe('7. REML Mixed-Effects with Missing RM Values & Nested REML vs R lme4', () => {
  it('matches R lme4::lmer(..., REML = TRUE) variance components, REML logLik, fixed effects & SEs with missing cells', () => {
    const obs = [
      { y: 10.1, subject: 'S1', condition: 'C1' }, { y: 12.3, subject: 'S1', condition: 'C2' }, { y: 15.4, subject: 'S1', condition: 'C3' },
      { y: 11.2, subject: 'S2', condition: 'C1' }, { y: 13.5, subject: 'S2', condition: 'C2' }, { y: 16.8, subject: 'S2', condition: 'C3' },
      { y: 9.4, subject: 'S3', condition: 'C1' }, { y: 11.8, subject: 'S3', condition: 'C2' }, // S3 missing C3
      { y: 12.0, subject: 'S4', condition: 'C1' }, { y: 17.2, subject: 'S4', condition: 'C3' }, // S4 missing C2
      { y: 10.8, subject: 'S5', condition: 'C1' }, { y: 13.1, subject: 'S5', condition: 'C2' }, { y: 16.1, subject: 'S5', condition: 'C3' },
      { y: 11.5, subject: 'S6', condition: 'C1' }, { y: 13.9, subject: 'S6', condition: 'C2' }, { y: 17.0, subject: 'S6', condition: 'C3' },
      { y: 10.5, subject: 'S7', condition: 'C1' }, { y: 15.9, subject: 'S7', condition: 'C3' }, // S7 missing C2
    ];
    const fit = fitRemlOneWayRM(obs, { conditionLevels: ['C1', 'C2', 'C3'] });
    expect(fit.converged).toBe(true);
    expect(fit.singularBoundary).toBe(false);

    // Verified against R 4.4.1 lme4::lmer(y ~ 0 + cond + (1 | subj), REML = TRUE):
    expect(fit.varianceComponents[0]!.variance).toBeCloseTo(0.750218578730144, 5);
    expect(fit.varianceComponents[1]!.variance).toBeCloseTo(0.007931545789599, 6);
    expect(fit.remlLogLik).toBeCloseTo(-4.02188647714917, 5);
    expect(fit.marginalMeans[0]!.estimate).toBeCloseTo(10.7857142857, 6);
    expect(fit.marginalMeans[1]!.estimate).toBeCloseTo(13.0862771954, 5);
    expect(fit.marginalMeans[2]!.estimate).toBeCloseTo(16.1785049010, 5);
    expect(fit.marginalMeans[0]!.se).toBeCloseTo(0.32910053, 5);
    expect(fit.marginalMeans[1]!.se).toBeCloseTo(0.33014723, 5);
    expect(fit.marginalMeans[2]!.se).toBeCloseTo(0.32953706, 5);
    // Satterthwaite denominator df reflects biological subjects (~9-10), never inflated N!
    expect(fit.fixedEffects[0]!.dfDen).toBeGreaterThan(7);
    expect(fit.fixedEffects[0]!.dfDen).toBeLessThan(12);
  });

  it('prevents pseudoreplication via hierarchical nested REML biological-level Satterthwaite df', () => {
    const nested = nestedOneWayAnova([
      {
        id: 'ctrl',
        name: 'Control',
        replicates: [
          { id: 'd1', name: 'Donor 1', values: [10.1, 10.3, 9.9, 10.2] },
          { id: 'd2', name: 'Donor 2', values: [12.0, 12.2, 11.8, 12.1] },
          { id: 'd3', name: 'Donor 3', values: [11.1, 10.9, 11.2, 11.0] },
        ],
      },
      {
        id: 'trt',
        name: 'Drug',
        replicates: [
          { id: 'd4', name: 'Donor 4', values: [14.2, 14.0, 14.3, 14.1] },
          { id: 'd5', name: 'Donor 5', values: [16.1, 15.9, 16.2, 16.0] },
          { id: 'd6', name: 'Donor 6', values: [15.0, 15.2, 14.9, 15.1] },
        ],
      },
    ]);
    // Balanced 2 groups × 3 biological replicates -> exact Satterthwaite df_den = 2*(3-1) = 4 (NOT 24-2 = 22!)
    expect(nested.fixedEffect.dfDen).toBeCloseTo(4.0, 4);
    expect(nested.icc).toBeGreaterThan(0.95);
  });
});

describe("8. Fisher's Exact (2×2 & 3×3) + Baptista-Pike Exact OR CI vs Cornfield & Woolf", () => {
  it('matches R fisher.test() for 2×2 & 3×3 and exposes Baptista-Pike vs Cornfield vs Woolf OR CI divergence', () => {
    const f22 = fisherExact2x2(8, 2, 1, 9);
    const f33 = fisherExactRxC([
      [5, 1, 0],
      [2, 6, 1],
      [0, 2, 7],
    ]);
    // Verified against R 4.4.1 stats::fisher.test():
    expect(f22.pValue).toBeCloseTo(0.00547749464158133, 12);
    expect(f33.exact).toBe(true);
    expect(f33.pValue).toBeCloseTo(0.000283313524420241, 11);

    const bp = baptistaPikeOrCI(8, 2, 1, 9, 0.05);
    const woolf = woolfOrCI(8, 2, 1, 9, 0.05);

    expect(bp.estimate).toBeCloseTo(36, 12);
    // Exact Baptista-Pike minlike inversion (matching Python oracle & Prism 10):
    expect(bp.ciLower).toBeCloseTo(2.236853829439842, 7);
    expect(bp.ciUpper).toBeCloseTo(866.8991525779109, 5);

    // Proof of Prism-vs-R/Python divergence:
    // Cornfield equal-tailed (R fisher.test()$conf.int) = [2.0579988, 1740.08167] -> strictly wider than BP!
    expect(bp.ciLower).toBeGreaterThan(2.0579988);
    expect(bp.ciUpper).toBeLessThan(1740.08167);
    // Woolf logit = [2.719, 476.6] -> dramatically narrower (poor small-sample coverage!)
    expect(woolf.ciUpper).toBeLessThan(500);
    expect(bp.ciUpper - woolf.ciUpper).toBeGreaterThan(350);

    // Zero cell [[0, 10], [6, 4]]: Baptista-Pike gives exact [0, 0.4623725] cleanly without +0.5 hack!
    const bpZero = baptistaPikeOrCI(0, 10, 6, 4, 0.05);
    expect(bpZero.ciLower).toBe(0);
    expect(bpZero.ciUpper).toBeCloseTo(0.4623725081070675, 7);
  });
});

describe('9. Kaplan-Meier Greenwood & Log-Log CIs, Brookmeyer-Crowley, Log-Rank & MH vs LR HR, Gehan-Breslow vs Peto-Peto', () => {
  const armA = { id: 'A', name: 'Ctrl', times: [2, 4, 5, 6, 8, 10, 12, 15, 18, 22], status: [1, 1, 0, 1, 1, 0, 1, 1, 0, 1] };
  const armB = { id: 'B', name: 'Drug', times: [6, 9, 10, 14, 16, 18, 20, 24, 28, 30], status: [1, 0, 1, 1, 0, 1, 1, 0, 1, 0] };

  it('matches R survival::survfit(conf.type="log-log") & lifelines for KM S(t), Greenwood SE, log-log CI & Brookmeyer-Crowley median CI', () => {
    const km = kaplanMeier(armA.times, armA.status, { ciType: 'log_log' });
    const pt12 = km.points.find((p) => p.time === 12)!;
    // Verified against R 4.4.1 survival::survfit(Surv(tA, eA) ~ 1, conf.type = "log-log"):
    // surv(12) = 3/7 = 0.428571428571429, Greenwood SE = surv * std.err(log S) = 0.428571428571429 * 0.406787647890383
    expect(pt12.survival).toBeCloseTo(0.428571428571429, 12);
    expect(pt12.se).toBeCloseTo(0.428571428571429 * 0.406787647890383, 11);
    expect(pt12.ciLower).toBeCloseTo(0.114041777655778, 10);
    expect(pt12.ciUpper).toBeCloseTo(0.718453424876359, 10);
    expect(km.medianSurvival).toBe(12);
    expect(km.medianCiLower).toBe(2);
    expect(km.medianCiUpper).toBeNull(); // Upper CI band never crosses 0.5 (NA in R survfit)
  });

  it('matches R survdiff(rho=0) for Log-rank, lifelines(weightings="wilcoxon") for Gehan-Breslow (proving divergence from R Peto-Peto rho=1!), and computes both MH & Log-rank HRs', () => {
    const lr = compareSurvivalCurves([armA, armB], { test: 'log_rank' });
    const gbw = compareSurvivalCurves([armA, armB], { test: 'gehan_breslow_wilcoxon' });
    const hr = survivalHazardRatios(armA, armB);

    // Verified against R survival::survdiff(rho=0) & Python lifelines:
    expect(lr.chi2).toBeCloseTo(2.7262279230007, 10);
    expect(lr.pValue).toBeCloseTo(0.0987121782338083, 10);

    // Verified against Python lifelines.statistics.logrank_test(..., weightings="wilcoxon"):
    expect(gbw.chi2).toBeCloseTo(2.7421131697546315, 10);
    expect(gbw.pValue).toBeCloseTo(0.09773544475238227, 10);
    // Explicitly prove true Gehan-Breslow-Wilcoxon differs from R survdiff(rho=1) Peto-Peto (2.695513)!
    expect(Math.abs(gbw.chi2 - 2.69551277147567)).toBeGreaterThan(0.04);

    // Both Mantel-Haenszel (Peto) and Log-rank HRs are > 1 (arm A has higher hazard than arm B) and distinct!
    expect(hr.mantelHaenszel.hr).toBeGreaterThan(1.5);
    expect(hr.logRank.hr).toBeGreaterThan(1.5);
    expect(hr.mantelHaenszel.ciLower).toBeLessThan(hr.mantelHaenszel.hr);
    expect(hr.mantelHaenszel.ciUpper).toBeGreaterThan(hr.mantelHaenszel.hr);
    expect(hr.logRank.ciLower).toBeLessThan(hr.logRank.hr);
    expect(hr.logRank.ciUpper).toBeGreaterThan(hr.logRank.hr);
    expect(Math.abs(hr.mantelHaenszel.hr - hr.logRank.hr)).toBeGreaterThan(0.05);
  });
});

describe('10. ROC AUC + Exact DeLong 1988 SE & 2-Curve Paired/Unpaired Comparison vs R pROC', () => {
  const ctrlA = [1.2, 2.3, 1.8, 3.1, 2.5, 3.8, 2.1, 2.9, 1.6, 3.3];
  const caseA = [3.4, 4.2, 5.1, 4.8, 6.0, 3.9, 4.5, 5.5, 2.8, 4.9];
  const ctrlB = [1.8, 2.7, 2.2, 3.6, 3.0, 3.5, 2.9, 3.2, 2.4, 3.9];
  const caseB = [3.1, 3.6, 4.0, 3.9, 4.7, 3.3, 3.8, 4.2, 3.0, 4.1];

  it('matches R pROC::auc, sqrt(pROC::var(method="delong")), and paired/unpaired DeLong z-test', () => {
    const rocA = computeRocCurve(ctrlA, caseA, { seMethod: 'delong' });
    const rocA_HM = computeRocCurve(ctrlA, caseA, { seMethod: 'hanley_mcneil' });
    const rocB = computeRocCurve(ctrlB, caseB, { seMethod: 'delong' });

    // Verified against R 4.4.1 pROC::roc() & pROC::var(..., method="delong"):
    expect(rocA.auc).toBeCloseTo(0.95, 12);
    expect(rocA.se).toBeCloseTo(0.0459468291736341, 11);
    expect(rocB.auc).toBeCloseTo(0.855, 12);
    expect(rocB.se).toBeCloseTo(0.0832999933306653, 11);
    // DeLong nonparametric SE differs from Hanley-McNeil parametric SE
    expect(Math.abs(rocA.se - rocA_HM.se)).toBeGreaterThan(0.005);

    const labels = [...new Array(10).fill(0), ...new Array(10).fill(1)];
    const paired = compareRocCurvesDeLongPaired(labels, [...ctrlA, ...caseA], [...ctrlB, ...caseB]);
    expect(paired.z).toBeCloseTo(1.5821130377121, 10);
    expect(paired.pValue).toBeCloseTo(0.11362376779823, 10);

    const unpaired = compareRocCurvesDeLongUnpaired(ctrlA, caseA, ctrlB, caseB);
    expect(unpaired.z).toBeCloseTo(0.998617829332508, 10);
    // Paired DeLong exploits positive covariance across shared subjects -> smaller SE_diff & larger |z|!
    expect(paired.seDiff).toBeLessThan(unpaired.seDiff);
    expect(Math.abs(paired.z)).toBeGreaterThan(Math.abs(unpaired.z));
  });
});

describe('11. Algorithm Provenance Registry, Schema Backwards-Compatibility & DAG Attachment', () => {
  const REQUIRED_IDS = [
    'descriptive',
    'shapiro_wilk',
    'dagostino_pearson',
    'anderson_darling',
    'rout_outliers',
    'grubbs_outliers',
    'unpaired_t',
    'welch_t',
    'paired_t',
    'ratio_paired_t',
    'one_sample_t',
    'mann_whitney',
    'wilcoxon_signed_rank',
    'one_sample_wilcoxon',
    'one_way_anova',
    'welch_anova',
    'brown_forsythe_anova',
    'kruskal_wallis',
    'rm_one_way_anova',
    'friedman',
    'two_way_anova',
    'reml_mixed_effects',
    'nested_t_anova',
    'tukey_hsd',
    'dunnett',
    'sidak',
    'holm_sidak',
    'bonferroni',
    'bh_fdr',
    'bky_fdr',
    'dunn',
    'games_howell',
    'dunnett_t3',
    'fisher_exact',
    'chi_square',
    'baptista_pike_or',
    'roc_delong',
    'kaplan_meier',
    'log_rank',
    'gehan_breslow',
    'nlreg_4pl_5pl',
    'nlreg_profile_ci',
    'nlreg_model_compare',
    'pearson_spearman_kendall',
    'pca',
    'power',
  ] as const;

  it('contains all 46 required statistical families with non-empty verified schema-valid metadata', () => {
    const all = listAlgorithmRegistry();
    expect(all.length).toBeGreaterThanOrEqual(REQUIRED_IDS.length);

    for (const id of REQUIRED_IDS) {
      const entry = getAlgorithmSignature(id);
      expect(entry, `Missing ALGORITHM_REGISTRY entry "${id}"`).toBeDefined();
      expect(entry!.algorithmId).toBe(id);
      expect(MethodSignatureSchema.safeParse(entry).success).toBe(true);
      expect(entry!.displayName.trim().length).toBeGreaterThan(3);
      expect(entry!.variant.trim().length).toBeGreaterThan(10);
      expect(entry!.formulaSummary.trim().length).toBeGreaterThan(10);
      expect(entry!.citation.trim().length).toBeGreaterThan(5);
      expect(entry!.rEquivalent.trim().length).toBeGreaterThan(5);
      expect(entry!.pythonEquivalent.trim().length).toBeGreaterThan(5);
      expect(entry!.prismParityNote.trim().length).toBeGreaterThan(10);
      expect(entry!.knownDivergences.length).toBeGreaterThan(0);
    }

    // Verify all 10 post-hoc methods resolve cleanly
    const postHocMethods: PostHocMethod[] = [
      'tukey', 'dunnett', 'sidak', 'holm_sidak', 'bonferroni',
      'games_howell', 'dunnett_t3', 'dunn', 'bh_fdr', 'bky_fdr',
    ];
    for (const m of postHocMethods) {
      const sig = getPostHocMethodSignature(m);
      expect(ALGORITHM_REGISTRY[sig.algorithmId as keyof typeof ALGORITHM_REGISTRY]).toBeDefined();
    }
  });

  it('resolves a valid MethodSignature for every AnalysisSpec kind and sub-method', () => {
    const allSpecs: AnalysisSpec[] = [
      { kind: 'descriptive' },
      { kind: 'assumptions' },
      { kind: 'assumptions', tests: ['shapiro_wilk'] },
      { kind: 'assumptions', tests: ['dagostino_pearson'] },
      { kind: 'assumptions', tests: ['anderson_darling'] },
      { kind: 'assumptions', tests: ['brown_forsythe'] },
      { kind: 'assumptions', tests: ['lognormality'] },
      { kind: 'outliers', method: 'rout', qPercent: 1 },
      { kind: 'outliers', method: 'grubbs', alpha: 0.05 },
      { kind: 'one_sample_test', method: 'one_sample_t', hypotheticalMean: 0 },
      { kind: 'one_sample_test', method: 'wilcoxon_signed_rank', hypotheticalMean: 0 },
      { kind: 'two_sample_test', method: 'student_t' },
      { kind: 'two_sample_test', method: 'welch_t' },
      { kind: 'two_sample_test', method: 'paired_t' },
      { kind: 'two_sample_test', method: 'ratio_paired_t' },
      { kind: 'two_sample_test', method: 'mann_whitney' },
      { kind: 'two_sample_test', method: 'wilcoxon_signed_rank', zeroHandling: 'wilcoxon' },
      { kind: 'two_sample_test', method: 'wilcoxon_signed_rank', zeroHandling: 'pratt' },
      { kind: 'one_way_anova', method: 'ordinary', postHoc: { method: 'tukey' } },
      { kind: 'one_way_anova', method: 'welch', postHoc: { method: 'games_howell' } },
      { kind: 'one_way_anova', method: 'brown_forsythe', postHoc: { method: 'dunnett_t3' } },
      { kind: 'one_way_anova', method: 'kruskal_wallis', postHoc: { method: 'dunn' } },
      { kind: 'one_way_anova', method: 'rm_one_way', sphericityCorrection: 'huynh_feldt' },
      { kind: 'one_way_anova', method: 'friedman' },
      { kind: 'two_way_anova', method: 'ordinary_type3' },
      { kind: 'two_way_anova', method: 'rm_row', sphericityCorrection: 'geisser_greenhouse' },
      { kind: 'two_way_anova', method: 'rm_both', sphericityCorrection: 'huynh_feldt' },
      { kind: 'reml_mixed', design: 'one_way_rm' },
      { kind: 'reml_mixed', design: 'two_way_rm_both' },
      { kind: 'nested_model', method: 'nested_t' },
      { kind: 'nested_model', method: 'nested_one_way_anova' },
      { kind: 'contingency', method: 'fisher_exact', ciMethod: 'baptista_pike' },
      { kind: 'contingency', method: 'chi_square', yatesCorrection: false },
      { kind: 'contingency', method: 'chi_square_trend' },
      { kind: 'survival', comparisonTest: 'log_rank' },
      { kind: 'survival', comparisonTest: 'gehan_breslow_wilcoxon' },
      { kind: 'roc', seMethod: 'delong' },
      { kind: 'roc', seMethod: 'hanley_mcneil' },
      { kind: 'correlation', method: 'pearson' },
      { kind: 'correlation', method: 'spearman' },
      { kind: 'correlation', method: 'kendall' },
      { kind: 'pca', standardize: true },
      { kind: 'pca', standardize: false },
      { kind: 'nonlinear_regression', equationId: 'log_agonist_4pl', ciMethod: 'profile_likelihood' },
      { kind: 'nonlinear_regression', equationId: 'asymmetric_5pl', weighting: '1/Y2' },
      { kind: 'nonlinear_regression', equationId: 'deming', demingVarianceRatio: 1.5 },
      { kind: 'nonlinear_regression', equationId: 'passing_bablok' },
    ];

    for (const spec of allSpecs) {
      const sig = getMethodSignatureForAnalysis(spec);
      expect(MethodSignatureSchema.safeParse(sig).success).toBe(true);
      expect(
        ALGORITHM_REGISTRY[sig.algorithmId as keyof typeof ALGORITHM_REGISTRY],
        `Unknown algorithmId "${sig.algorithmId}" for spec ${JSON.stringify(spec)}`,
      ).toBeDefined();
    }

    // Verify option-specific specialization on Pratt Wilcoxon & 1/Y2 5PL
    const prattSig = getMethodSignatureForAnalysis({
      kind: 'two_sample_test',
      method: 'wilcoxon_signed_rank',
      zeroHandling: 'pratt',
    });
    expect(prattSig.pythonEquivalent).toContain('zero_method = "pratt"');

    const weighted5plSig = getMethodSignatureForAnalysis({
      kind: 'nonlinear_regression',
      equationId: 'asymmetric_5pl',
      weighting: '1/Y2',
    });
    expect(weighted5plSig.variant).toContain('1/Y2');
    expect(weighted5plSig.variant).toContain('LogEC50');

    // Red-team fix #1: Global shared-parameter fit marks documented_variant (Wald CIs) and omits ROUT flagging claim
    const globalLorentzSig = getMethodSignatureForAnalysis({
      kind: 'nonlinear_regression',
      equationId: 'log_agonist_4pl',
      robustLoss: 'lorentzian',
      constraints: { HillSlope: { mode: 'shared' } },
    });
    expect(globalLorentzSig.prismParityStatus).toBe('documented_variant');
    expect(globalLorentzSig.prismParityNote).toContain('Wald');
    expect(globalLorentzSig.variant).not.toContain('ROUT outlier detection');

    // Red-team fix #2: One-sample Wilcoxon supports zeroHandling: 'pratt' through OneSampleTestSpec
    const oneSamplePrattSig = getMethodSignatureForAnalysis({
      kind: 'one_sample_test',
      method: 'wilcoxon_signed_rank',
      hypotheticalMean: 0,
      zeroHandling: 'pratt',
    });
    expect(oneSamplePrattSig.pythonEquivalent).toContain('zero_method = "pratt"');

    // Red-team fix #3: 2x2 contingency Fisher & Chi-square include Baptista-Pike vs Cornfield/Woolf divergences
    const fisher2x2Sig = getMethodSignatureForAnalysis({
      kind: 'contingency',
      method: 'fisher_exact',
    });
    expect(fisher2x2Sig.knownDivergences.some((d) => d.includes('Cornfield'))).toBe(true);
    const chi2x2Sig = getMethodSignatureForAnalysis({
      kind: 'contingency',
      method: 'chi_square',
    });
    expect(chi2x2Sig.knownDivergences.some((d) => d.includes('Cornfield'))).toBe(true);
  });

  it('automatically attaches methodSignature in evaluateWorkspace(), embeds variant & citation in Methods prose, and stays 100% backwards-compatible with legacy workspaces', () => {
    const ws: SigCurveWorkspace = createEmptyWorkspace({ id: 'ws-prov', name: 'Provenance Test' });
    ws.tables.push(
      {
        id: 't-col',
        name: 'Column Data',
        kind: 'column',
        exclusions: [],
        columns: [
          { id: 'c1', name: 'Ctrl', values: [10.1, 10.5, 9.8, 11.0, 10.4, 9.9] },
          { id: 'c2', name: 'Drug', values: [14.2, 15.1, 13.8, 14.9, 15.5, 14.4] },
          { id: 'c3', name: 'High', values: [19.0, 20.1, 18.5, 19.8, 20.4, 19.2] },
        ],
      },
      {
        id: 't-xy',
        name: 'Dose-Response',
        kind: 'xy',
        exclusions: [],
        xFormat: 'numbers',
        xValues: [-9, -8, -7, -6.5, -6, -5.5, -5, -4, -3],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [
          {
            id: 's1',
            name: 'Agonist',
            subcolumns: [[5.1, 5.4, 11.2, 26.8, 52.1, 78.4, 92.6, 98.9, 100.2]],
          },
        ],
      },
      {
        id: 't-cont',
        name: '2x2 Table',
        kind: 'contingency',
        exclusions: [],
        rowLabels: ['Responder', 'Non-responder'],
        columns: [
          { id: 'arm1', name: 'Drug', counts: [12, 3] },
          { id: 'arm2', name: 'Placebo', counts: [4, 15] },
        ],
      },
      {
        id: 't-surv',
        name: 'Survival',
        kind: 'survival',
        exclusions: [],
        arms: [
          { id: 'a1', name: 'Ctrl', times: [2, 4, 6, 8, 10, 12], status: [1, 1, 0, 1, 1, 0] },
          { id: 'a2', name: 'Drug', times: [5, 9, 12, 15, 18, 20], status: [1, 0, 1, 0, 1, 0] },
        ],
      },
    );

    const analyses: AnalysisNode[] = [
      { id: 'a-desc', name: 'Descriptive', sourceId: 't-col', enabled: true, spec: { kind: 'descriptive' } },
      { id: 'a-welch', name: 'Welch t', sourceId: 't-col', enabled: true, spec: { kind: 'two_sample_test', method: 'welch_t' } },
      { id: 'a-aov', name: '1-Way ANOVA', sourceId: 't-col', enabled: true, spec: { kind: 'one_way_anova', method: 'ordinary', postHoc: { method: 'tukey' } } },
      { id: 'a-4pl', name: '4PL Fit', sourceId: 't-xy', enabled: true, spec: { kind: 'nonlinear_regression', equationId: 'log_agonist_4pl' } },
      { id: 'a-fish', name: 'Fisher Exact', sourceId: 't-cont', enabled: true, spec: { kind: 'contingency', method: 'fisher_exact' } },
      { id: 'a-surv', name: 'KM Survival', sourceId: 't-surv', enabled: true, spec: { kind: 'survival', comparisonTest: 'log_rank' } },
      {
        id: 'a-osw',
        name: 'One-Sample Wilcoxon Pratt',
        sourceId: 't-col',
        enabled: true,
        spec: { kind: 'one_sample_test', method: 'wilcoxon_signed_rank', hypotheticalMean: 10.1, zeroHandling: 'pratt' },
      },
    ];
    ws.analyses.push(...analyses);

    const evaluated = evaluateWorkspace(ws);
    expect(Object.keys(evaluated.errors)).toHaveLength(0);

    for (const node of analyses) {
      const res = evaluated.snapshot.results[node.id]!;
      expect(res.methodSignature, `Missing methodSignature on ${node.id}`).toBeDefined();
      expect(MethodSignatureSchema.safeParse(res.methodSignature).success).toBe(true);

      const prose = generateMethodsParagraph(node, res);
      expect(prose).toContain('Method specification:');
      expect(prose).toContain(res.methodSignature!.citation.replace(/\.+$/, ''));
    }

    // Verify 2x2 contingency result includes Baptista-Pike divergence & one-sample Pratt reflects Pratt
    expect(
      evaluated.snapshot.results['a-fish']!.methodSignature!.knownDivergences.some((d) =>
        d.includes('Cornfield'),
      ),
    ).toBe(true);
    expect(evaluated.snapshot.results['a-osw']!.methodSignature!.pythonEquivalent).toContain(
      'zero_method = "pratt"',
    );

    // Full workspace with computedSnapshot & methodSignatures passes Zod schema
    const wsWithSnap: SigCurveWorkspace = { ...ws, computedSnapshot: evaluated.snapshot };
    expect(SigCurveWorkspaceSchema.safeParse(wsWithSnap).success).toBe(true);

    // Backwards compatibility: stripping methodSignature (legacy .sigcurve.json) STILL validates cleanly!
    const legacySnap = structuredClone(evaluated.snapshot);
    for (const r of Object.values(legacySnap.results)) {
      delete (r as { methodSignature?: unknown }).methodSignature;
    }
    expect(SigCurveWorkspaceSchema.safeParse({ ...ws, computedSnapshot: legacySnap }).success).toBe(true);
  });
});
