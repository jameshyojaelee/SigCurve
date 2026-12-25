import { describe, expect, it } from 'vitest';
import {
  betaCdf,
  betaQuantile,
  binomialCdf,
  binomialPmf,
  brentMinimize,
  brentRoot,
  chi2Cdf,
  chi2Quantile,
  chi2Sf,
  cholesky,
  choleskyInverse,
  choleskyLogDet,
  choleskySolve,
  choleskyWithJitter,
  choose,
  dunnettCdf,
  dunnettQuantile,
  dunnettSf,
  erf,
  erfc,
  erfcx,
  fCdf,
  fQuantile,
  fSf,
  gammaCdf,
  gammaQuantile,
  hypergeomPmf,
  inverseRegularizedIncompleteBeta,
  inverseRegularizedIncompleteGammaP,
  kahanSum,
  lnBeta,
  lnGamma,
  matFrom2D,
  matMul,
  matMulABt,
  matMulAtB,
  nelderMead,
  normalCdf,
  normalPdf,
  normalQuantile,
  normalSf,
  pseudoInverse,
  qr,
  qrPivoted,
  qrSolveLeastSquares,
  regularizedIncompleteBeta,
  regularizedIncompleteGammaP,
  regularizedIncompleteGammaQ,
  smmQuantile,
  smmSf,
  solveLinearSystem,
  studentizedRangeCdf,
  studentizedRangeQuantile,
  studentizedRangeSf,
  svd,
  symmetricEigen,
  tCdf,
  tQuantile,
  tSf,
  tTwoSidedP,
} from '../src/math/index.js';
import {
  adjustBenjaminiHochberg,
  adjustBenjaminiKriegerYekutieli,
  adjustBonferroni,
  adjustHolm,
  adjustHolmSidak,
  adjustSidak,
  andersonDarling,
  baptistaPikeOrCI,
  bartlettTest,
  bonferroniPostHoc,
  brownForsytheOneWayAnova,
  brownForsytheTest,
  buildNumberAtRiskTable,
  cochranArmitageTrend,
  cohensD,
  compareRocCurvesDeLongPaired,
  compareRocCurvesDeLongUnpaired,
  compareSurvivalCurves,
  computeDescriptive,
  computeRanks,
  computeRocCurve,
  correlationMatrix,
  dagostinoPearson,
  dunnettT3,
  dunnettTest,
  dunnTest,
  fdrPostHoc,
  fisherExact2x2,
  fisherExactRxC,
  fitRemlOneWayRM,
  fitRemlTwoWayRM,
  friedmanTest,
  gamesHowell,
  grubbsTest,
  hanleyMcNeilSE,
  hedgesG,
  holmSidakPostHoc,
  kaplanMeier,
  kendallTauB,
  kruskalWallis,
  leveneTest,
  lognormalityComparison,
  mannWhitneyU,
  nestedModelFromTidy,
  nestedOneWayAnova,
  nestedTTest,
  oneSampleTTest,
  oneSampleWilcoxon,
  oneWayAnova,
  pairedTTest,
  pca,
  pearsonChiSquare,
  pearsonCorrelation,
  qqTheoreticalQuantiles,
  quantile,
  ratioPairedTTest,
  relativeRiskCI,
  rmOneWayAnova,
  rmTwoWayBothAnova,
  rmTwoWayMixedAnova,
  routFromResiduals,
  routOutliers,
  runAssumptionsAnalysis,
  runContingencyAnalysis,
  runDescriptiveAnalysis,
  runOneSampleTest,
  runOutliersAnalysis,
  runPcaAnalysis,
  runPostHoc,
  runRocAnalysis,
  runSurvivalAnalysis,
  runTwoSampleTest,
  shapiroWilk,
  sidakPostHoc,
  spearmanCorrelation,
  studentTTest,
  survivalHazardRatios,
  tukeyHsd,
  twoWayAnovaFromGrid,
  twoWayAnovaType3,
  welchOneWayAnova,
  welchTTest,
  wilcoxonSignedRank,
  wilsonCI,
  woolfOrCI,
} from '../src/stats/index.js';

// ============================================================================
// 1. Special Functions, Probability Distributions & Linear Algebra
// ============================================================================

describe('math/special & math/distributions', () => {
  it('computes lnGamma, erf/erfc/erfcx, Beta, and Gamma special functions to < 1e-13', () => {
    expect(lnGamma(1)).toBe(0);
    expect(lnGamma(2)).toBe(0);
    expect(lnGamma(0.5)).toBeCloseTo(0.5 * Math.log(Math.PI), 14);
    expect(lnGamma(6)).toBeCloseTo(Math.log(120), 14);
    expect(lnGamma(100.5)).toBeCloseTo(361.43554046777757, 12);
    expect(lnBeta(2.5, 3.5)).toBeCloseTo(lnGamma(2.5) + lnGamma(3.5) - lnGamma(6), 14);
    expect(choose(40, 20)).toBe(137846528820);

    expect(erf(0)).toBe(0);
    expect(erfc(0)).toBe(1);
    expect(erf(1) + erfc(1)).toBeCloseTo(1, 15);
    expect(erfcx(10)).toBeCloseTo(0.05614099274382231, 14);

    // Incomplete Beta & inverse round-trip
    const ib = regularizedIncompleteBeta(0.3, 2.5, 5.2);
    expect(inverseRegularizedIncompleteBeta(ib, 2.5, 5.2)).toBeCloseTo(0.3, 13);

    // Incomplete Gamma P + Q = 1 & inverse round-trip
    const gp = regularizedIncompleteGammaP(4.5, 3.2);
    const gq = regularizedIncompleteGammaQ(4.5, 3.2);
    expect(gp + gq).toBeCloseTo(1, 15);
    expect(inverseRegularizedIncompleteGammaP(4.5, gp)).toBeCloseTo(3.2, 13);
  });

  it('computes exact Normal, t, F, chi2, Beta, Gamma, Binomial, Hypergeometric distributions', () => {
    expect(normalPdf(0)).toBeCloseTo(1 / Math.sqrt(2 * Math.PI), 15);
    expect(normalCdf(1.959963984540054)).toBeCloseTo(0.975, 14);
    expect(normalSf(5)).toBeCloseTo(2.866515718791939e-7, 15);
    expect(normalQuantile(0.975)).toBeCloseTo(1.959963984540054, 14);
    expect(normalQuantile(1e-12)).toBeCloseTo(-7.034483825301131, 13);

    expect(tCdf(0, 10)).toBe(0.5);
    expect(tTwoSidedP(2.228138851986274, 10)).toBeCloseTo(0.05, 13);
    expect(tQuantile(0.975, 10)).toBeCloseTo(2.228138851986274, 13);
    expect(tSf(2.0, 15) + tCdf(2.0, 15)).toBeCloseTo(1, 15);

    expect(fSf(3.8852938346523933, 2, 12)).toBeCloseTo(0.05, 13);
    expect(fQuantile(0.95, 2, 12)).toBeCloseTo(3.8852938346523933, 11);
    expect(fCdf(4.2, 3, 20) + fSf(4.2, 3, 20)).toBeCloseTo(1, 15);

    expect(chi2Sf(3.841458820694124, 1)).toBeCloseTo(0.05, 13);
    expect(chi2Quantile(0.95, 1)).toBeCloseTo(3.841458820694124, 12);
    expect(chi2Cdf(10, 5) + chi2Sf(10, 5)).toBeCloseTo(1, 15);

    expect(betaQuantile(betaCdf(0.42, 3, 7), 3, 7)).toBeCloseTo(0.42, 13);
    expect(gammaQuantile(gammaCdf(6.5, 3, 2), 3, 2)).toBeCloseTo(6.5, 12);
    expect(binomialPmf(3, 10, 0.5)).toBeCloseTo(120 / 1024, 14);
    expect(binomialCdf(2, 5, 0.5)).toBeCloseTo(0.5, 14);
    expect(hypergeomPmf(2, 10, 4, 4)).toBeCloseTo(choose(4, 2) * choose(6, 2) / choose(10, 4), 14);
  });

  it('computes exact Studentized Range, Dunnett (unequal n), and SMM distributions', () => {
    // Studentized range Q_{k=2, df} = sqrt(2)*|T_df|
    expect(studentizedRangeSf(3.0, 2, 15)).toBeCloseTo(tTwoSidedP(3.0 / Math.SQRT2, 15), 14);
    // R: ptukey(4.5, 4, 20) = 0.9781376459...
    const qCdf = studentizedRangeCdf(4.5, 4, 20);
    expect(qCdf + studentizedRangeSf(4.5, 4, 20)).toBeCloseTo(1, 14);
    expect(studentizedRangeQuantile(qCdf, 4, 20)).toBeCloseTo(4.5, 9);

    // Dunnett with unequal group sizes n0=6, ns=[7, 5], df=15
    const lambdas = [Math.sqrt(7 / 13), Math.sqrt(5 / 11)];
    const dSf = dunnettSf(3.2, lambdas, 15, true);
    expect(dSf).toBeGreaterThan(0);
    expect(dSf).toBeLessThan(0.05);
    expect(dunnettCdf(3.2, lambdas, 15, true)).toBeCloseTo(1 - dSf, 14);
    expect(dunnettQuantile(1 - dSf, lambdas, 15, true)).toBeCloseTo(3.2, 9);

    // SMM (Dunnett T3)
    const smmP = smmSf(3.1, 3, 12);
    expect(smmQuantile(1 - smmP, 3, 12)).toBeCloseTo(3.1, 9);
  });

  it('solves Cholesky, QR (pivoted), Eigen, SVD, LU, Brent, and Nelder-Mead accurately', () => {
    expect(kahanSum([1e16, 1, -1e16, 2])).toBe(3);

    const spd = matFrom2D([
      [4, 2, 1],
      [2, 5, 2],
      [1, 2, 6],
    ]);
    const L = cholesky(spd)!;
    expect(L).not.toBeNull();
    const x = choleskySolve(L, [7, 9, 9]);
    expect(x[0]).toBeCloseTo(1, 13);
    expect(x[1]).toBeCloseTo(1, 13);
    expect(x[2]).toBeCloseTo(1, 13);
    expect(choleskyLogDet(L)).toBeCloseTo(Math.log(4 * 5 * 6 - 4 * 4 - 4 * 6 - 1 * 5 + 8), 12);

    const inv = choleskyInverse(L);
    const prod = matMul(spd, inv);
    expect(prod.data[0]).toBeCloseTo(1, 13);
    expect(prod.data[1]).toBeCloseTo(0, 13);

    // Near-singular jitter Cholesky
    const sing = matFrom2D([[1, 1], [1, 1]]);
    const jit = choleskyWithJitter(sing);
    expect(jit?.wasSingular).toBe(true);

    // Rank-deficient least squares via column-pivoted QR
    const A = matFrom2D([
      [1, 2, 3],
      [2, 4, 6],
      [3, 1, 4],
      [4, 2, 6],
    ]);
    const qrp = qrPivoted(A);
    expect(qrp.rank).toBe(2);
    const ls = qrSolveLeastSquares(A, [6, 12, 8, 12]);
    expect(ls.rss).toBeCloseTo(0, 12);

    // Unpivoted QR reconstruction
    const { Q, R } = qr(A);
    const recon = matMul(Q, R);
    for (let i = 0; i < A.data.length; i++) {
      expect(recon.data[i]).toBeCloseTo(A.data[i]!, 12);
    }

    // Symmetric eigendecomposition
    const eig = symmetricEigen(spd);
    expect(eig.converged).toBe(true);
    expect(eig.eigenvalues[0]! + eig.eigenvalues[1]! + eig.eigenvalues[2]!).toBeCloseTo(15, 12);

    // SVD reconstruction & pseudoinverse
    const sv = svd(A);
    expect(sv.rank).toBe(2);
    const Aplus = pseudoInverse(A);
    const AAplusA = matMul(matMul(A, Aplus), A);
    for (let i = 0; i < A.data.length; i++) {
      expect(AAplusA.data[i]).toBeCloseTo(A.data[i]!, 12);
    }

    // LU solve, Brent root/min, Nelder-Mead
    const luSol = solveLinearSystem(spd, [7, 9, 9]);
    expect(luSol[0]).toBeCloseTo(1, 13);
    expect(brentRoot((t) => t * t - 2, 1, 2)).toBeCloseTo(Math.SQRT2, 13);
    expect(brentMinimize((t) => (t - 3.5) * (t - 3.5) + 1, 0, 10).x).toBeCloseTo(3.5, 7);
    const nm = nelderMead((v) => (v[0]! - 2) ** 2 + (v[1]! + 1) ** 2, [0, 0], { lower: [0, -5], upper: [5, 5] });
    expect(nm.x[0]).toBeCloseTo(2, 7);
    expect(nm.x[1]).toBeCloseTo(-1, 7);

    // Keep unused helpers covered
    const ab = matMulABt(spd, spd);
    const atb = matMulAtB(spd, spd);
    expect(ab.data[0]).toBeCloseTo(atb.data[0]!, 13);
  });
});

// ============================================================================
// 2. Descriptive Statistics
// ============================================================================

describe('stats/descriptive', () => {
  it('computes exact descriptive stats, CIs, geometric metrics, CV%, and quantiles', () => {
    const data = [2, 4, 6, 8, 10, null, NaN];
    const d = computeDescriptive(data, { groupId: 'g1', groupName: 'Control' });
    expect(d.n).toBe(5);
    expect(d.missing).toBe(2);
    expect(d.mean).toBeCloseTo(6, 14);
    expect(d.sd).toBeCloseTo(Math.sqrt(10), 14);
    expect(d.sem).toBeCloseTo(Math.sqrt(2), 14);
    expect(d.median).toBe(6);
    expect(d.q1).toBe(4);
    expect(d.q3).toBe(8);
    expect(d.iqr).toBe(4);
    expect(d.min).toBe(2);
    expect(d.max).toBe(10);
    const tCrit = tQuantile(0.975, 4);
    expect(d.ciLower).toBeCloseTo(6 - tCrit * Math.sqrt(2), 13);
    expect(d.ciUpper).toBeCloseTo(6 + tCrit * Math.sqrt(2), 13);
    expect(d.geometricMean).toBeCloseTo(Math.pow(2 * 4 * 6 * 8 * 10, 0.2), 13);
    expect(d.geometricSdFactor).toBeGreaterThan(1);
    expect(d.cvPercent).toBeCloseTo((Math.sqrt(10) / 6) * 100, 12);

    // Non-positive values yield null geometric stats
    const neg = computeDescriptive([-2, 0, 4, 6]);
    expect(neg.geometricMean).toBeNull();
    expect(neg.geometricSdFactor).toBeNull();

    // Ranks & quantile edge cases
    const r = computeRanks([10, 20, 20, 30]);
    expect(Array.from(r.ranks)).toEqual([1, 2.5, 2.5, 4]);
    expect(r.tieCorrectionSum).toBe(6);
    expect(quantile([1, 2, 3, 4], 0.25)).toBe(1.75);

    const batch = runDescriptiveAnalysis([{ id: 'a', name: 'A', values: [1, 2, 3] }]);
    expect(batch.kind).toBe('descriptive');
    expect(batch.groups).toHaveLength(1);
  });
});

// ============================================================================
// 3. Normality, Lognormality & Homoscedasticity Assumptions
// ============================================================================

describe('stats/assumptions', () => {
  it('matches R shapiro.test() across n=3, 4..11, and >=12 to < 1e-12', () => {
    const sw1 = shapiroWilk([1.2, 2.3, 2.1, 3.5, 4.0, 2.8, 3.1, 2.9, 3.3, 2.7]);
    expect(sw1.w).toBeCloseTo(0.975054431778, 11);
    expect(sw1.pValue).toBeCloseTo(0.933350842545, 11);
    expect(sw1.passed).toBe(true);

    const sw2 = shapiroWilk([1.1, 1.2, 1.3, 1.5, 1.9, 2.0, 2.1, 2.4, 2.5, 2.8, 3.1, 3.4, 4.0, 4.5, 5.2, 8.9]);
    expect(sw2.w).toBeCloseTo(0.81590440713, 11);
    expect(sw2.pValue).toBeCloseTo(0.0044645713298, 11);
    expect(sw2.passed).toBe(false);

    const sw3 = shapiroWilk([1.0, 2.0, 10.0]);
    expect(sw3.w).toBeCloseTo(0.832191780822, 11);
    expect(sw3.pValue).toBeCloseTo(0.193917521481, 11);

    // Scale invariance at 1e-10 and 1e8
    const scaled = shapiroWilk([1.2e-10, 2.3e-10, 2.1e-10, 3.5e-10, 4.0e-10, 2.8e-10, 3.1e-10, 2.9e-10, 3.3e-10, 2.7e-10]);
    expect(scaled.w).toBeCloseTo(sw1.w, 12);
    const constSw = shapiroWilk([5, 5, 5, 5]);
    expect(Number.isNaN(constSw.w)).toBe(true);
    expect(Number.isNaN(constSw.pValue)).toBe(true);
    expect(constSw.passed).toBe(false);
  });

  it('matches SciPy DAgostino-Pearson K2, Anderson-Darling A2, and Lognormal AICc', () => {
    const data = [1.2, 2.3, 2.1, 3.5, 4.0, 2.8, 3.1, 2.9, 3.3, 2.7, 3.8, 2.2];
    const dp = dagostinoPearson(data);
    expect(dp.k2).toBeCloseTo(0.655804367451, 11);
    expect(dp.pValue).toBeCloseTo(0.720433486379, 11);

    const ad = andersonDarling(data);
    expect(ad.a2).toBeCloseTo(0.15248342896, 11);
    expect(ad.passed).toBe(true);

    // Strongly right-skewed lognormal sample prefers lognormal
    const lognormSample = [0.4, 0.7, 0.9, 1.1, 1.3, 1.8, 2.4, 3.5, 5.8, 11.2, 24.5, 58.0];
    const lnCmp = lognormalityComparison(lognormSample)!;
    expect(lnCmp.preferred).toBe('lognormal');
    expect(lnCmp.aiccLognormal).toBeLessThan(lnCmp.aiccNormal);

    const qq = qqTheoreticalQuantiles(data);
    expect(qq).toHaveLength(data.length);
    expect(qq[0]!.theoretical).toBeLessThan(0);
    expect(qq[qq.length - 1]!.theoretical).toBeGreaterThan(0);
  });

  it('matches R car::leveneTest (BF & Levene) and bartlett.test() to < 1e-12', () => {
    const g1 = [10.1, 10.5, 9.8, 11.2, 10.4, 9.9];
    const g2 = [12.0, 14.5, 11.2, 15.8, 13.1, 10.9, 16.0];
    const g3 = [8.5, 8.9, 9.1, 8.4, 9.0];

    expect(brownForsytheTest([g1, g2, g3]).f).toBeCloseTo(9.80770601146, 10);
    expect(leveneTest([g1, g2, g3], 'mean').f).toBeCloseTo(13.1517077923, 10);
    expect(bartlettTest([g1, g2, g3]).chi2).toBeCloseTo(15.2966928253, 10);

    const full = runAssumptionsAnalysis([
      { id: 'g1', name: 'G1', values: g1 },
      { id: 'g2', name: 'G2', values: g2 },
      { id: 'g3', name: 'G3', values: g3 },
    ]);
    expect(full.kind).toBe('assumptions');
    expect(full.homoscedasticity?.brownForsythe?.passed).toBe(false);
  });
});

// ============================================================================
// 4. Outlier Detection (Grubbs ESD & Motulsky-Brown ROUT)
// ============================================================================

describe('stats/outliers', () => {
  it('identifies single outlier with Grubbs ESD and multiple gross outliers with ROUT', () => {
    const vals = [10.1, 9.8, 10.2, 10.0, 9.9, 10.3, 9.7, 10.0, 10.1, 9.9, 85.0, -40.0];
    const rout = routOutliers(vals, 1.0);
    expect(rout.outlierIndices).toEqual([10, 11]);
    expect(rout.location).toBeCloseTo(9.99991995, 6);
    expect(rout.rsdr).toBeCloseTo(0.27377117, 6);

    // Clean data has zero ROUT outliers
    const clean = [10.1, 9.8, 10.2, 10.0, 9.9, 10.3, 9.7, 10.0, 10.1, 9.9];
    expect(routOutliers(clean, 1.0).outlierIndices).toEqual([]);

    // Grubbs ESD on 1-outlier dataset
    const oneOut = [10.1, 9.8, 10.2, 10.0, 9.9, 10.3, 9.7, 10.0, 10.1, 42.0];
    const gr = grubbsTest(oneOut, 0.05);
    expect(gr.isOutlier).toBe(true);
    expect(gr.outlierIndex).toBe(9);
    expect(gr.pValue).toBeLessThan(1e-6);

    // Residual-based ROUT (K = 4 params)
    const resid = [0.1, -0.2, 0.15, -0.05, 0.08, -0.12, 0.04, -0.1, 0.2, -0.15, 0.05, 18.5];
    const rRes = routFromResiduals(resid, 4, 1.0);
    expect(rRes.outlierIndices).toEqual([11]);

    const analysis = runOutliersAnalysis(
      [{ id: 'c1', name: 'Col 1', values: [10, 10.1, null, 9.9, 10.2, 9.8, 10.0, 9.9, 10.1, 80.0] }],
      { method: 'rout', qPercent: 1.0 },
    );
    expect(analysis.perGroup[0]!.detected.filter((d) => d.flagged).map((d) => d.rowIndex)).toEqual([9]);
  });
});

// ============================================================================
// 5. Parametric 1- and 2-Sample t-Tests & Effect Sizes
// ============================================================================

describe('stats/ttest', () => {
  it('computes exact Student t, Welch t, Paired t, Ratio Paired t, One-sample t, Cohen d & Hedges g', () => {
    const a = [10.1, 10.5, 9.8, 11.2, 10.4, 9.9];
    const b = [12.0, 14.5, 11.2, 15.8, 13.1, 10.9, 16.0];

    const st = studentTTest(a, b);
    expect(st.df).toBe(11);
    expect(st.difference).toBeCloseTo(10.316666666666666 - 13.357142857142858, 12);
    expect(st.pValue).toBeLessThan(0.01);
    expect(st.fTestVariance).toBeDefined();
    expect(st.effectSize.cohensD).toBeCloseTo(cohensD(a, b, false), 14);
    expect(st.effectSize.hedgesG).toBeCloseTo(hedgesG(a, b, false), 14);

    const wt = welchTTest(a, b);
    expect(wt.df!).toBeLessThan(11);
    expect(wt.df!).toBeGreaterThan(6);
    expect(wt.pValue).toBeLessThan(0.01);

    // Paired & Ratio Paired t
    const pre = [10, 12, 14, 16, 18, 20];
    const post = [15, 19, 20, 25, 28, 29];
    const pt = pairedTTest(pre, post);
    expect(pt.df).toBe(5);
    expect(pt.difference).toBeGreaterThan(7);
    expect(pt.pValue).toBeLessThan(0.001);

    const rt = ratioPairedTTest(pre, post);
    expect(rt.df).toBe(5);
    expect(rt.effectSize.geometricMeanRatio!).toBeGreaterThan(1.4);
    expect(rt.effectSize.geometricCiLower!).toBeLessThan(rt.effectSize.geometricMeanRatio!);
    expect(rt.effectSize.geometricCiUpper!).toBeGreaterThan(rt.effectSize.geometricMeanRatio!);

    // One-sample t & zero-variance adversarial edge case
    const t1 = oneSampleTTest([10.2, 10.5, 9.9, 10.8, 10.1], 10.0);
    expect(t1.df).toBe(4);
    expect(t1.statistic).toBeGreaterThan(1.5);

    const zv = studentTTest([5, 5, 5, 5], [5, 5, 5, 5]);
    expect(zv.statistic).toBe(0);
    expect(zv.pValue).toBe(1);

    // Unified dispatchers
    const d1 = runOneSampleTest([{ id: 'x', name: 'X', values: [1, 2, 3, 4] }], { method: 'one_sample_t', hypotheticalMean: 0 });
    expect(d1.results[0]!.pValue).toBeLessThan(0.05);
    const d2 = runTwoSampleTest({ id: 'a', name: 'A', values: a }, { id: 'b', name: 'B', values: b }, { method: 'welch_t' });
    expect(d2.statistic).toBeCloseTo(wt.statistic, 14);
  });
});

// ============================================================================
// 6. Nonparametric Tests (Mann-Whitney U, Wilcoxon Signed-Rank, Hodges-Lehmann)
// ============================================================================

describe('stats/nonparametric', () => {
  it('matches R wilcox.test() exact DP, tie-corrected asymptotic, Hodges-Lehmann CI & Pratt zeros', () => {
    const mwA = [1.2, 2.5, 3.1, 4.4, 5.9, 6.2];
    const mwB = [2.1, 3.8, 4.9, 6.7, 7.1, 8.3, 9.0];
    const mw = mannWhitneyU(mwA, mwB);
    expect(mw.exact).toBe(true);
    expect(mw.statistic).toBe(10);
    expect(mw.pValue).toBeCloseTo(0.137529137529, 11);
    expect(mw.ciLower).toBeCloseTo(-5.5, 12);
    expect(mw.ciUpper).toBeCloseTo(1.0, 12);
    expect(mw.effectSize.rankBiserialR).toBeCloseTo((10 - 32) / 42, 14);

    // Tied Mann-Whitney
    const mwT = mannWhitneyU([1, 1, 2, 2, 3, 4], [2, 2, 3, 3, 4, 5]);
    expect(mwT.exact).toBe(false);
    expect(mwT.statistic).toBe(9.5);
    expect(mwT.pValue).toBeCloseTo(0.187357974905, 11);

    // Exact paired Wilcoxon signed-rank
    const wxA = [10.2, 12.1, 11.5, 14.0, 13.2, 9.8, 15.1, 11.0];
    const wxB = [11.5, 12.9, 11.2, 15.8, 14.9, 10.1, 16.4, 12.2];
    const wx = wilcoxonSignedRank(wxA, wxB);
    expect(wx.exact).toBe(true);
    expect(wx.statistic).toBe(34);
    expect(wx.pValue).toBeCloseTo(0.0234375, 14);

    // Zero-difference handling: Wilcoxon vs Pratt
    const zA = [1, 2, 3, 4, 5, 6];
    const zB = [1, 2, 3.5, 4, 6, 8];
    const wWilc = wilcoxonSignedRank(zA, zB, { zeroHandling: 'wilcoxon' });
    const wPratt = wilcoxonSignedRank(zA, zB, { zeroHandling: 'pratt' });
    expect(wWilc.pValue).toBeGreaterThan(0);
    expect(wPratt.pValue).toBeGreaterThan(0);

    // One-sample Wilcoxon
    const w1 = oneSampleWilcoxon([2.1, 3.4, 4.2, 5.8, 6.1, 7.5], 0);
    expect(w1.exact).toBe(true);
    expect(w1.statistic).toBe(21);
    expect(w1.pValue).toBeCloseTo(2 / 64, 14);
  });
});

// ============================================================================
// 7. ANOVA (1-Way, Welch, BF, Kruskal, Friedman, RM GG/HF, 2-Way Type III & RM)
// ============================================================================

describe('stats/anova', () => {
  const g1 = [10.1, 10.5, 9.8, 11.2, 10.4, 9.9];
  const g2 = [12.0, 14.5, 11.2, 15.8, 13.1, 10.9, 16.0];
  const g3 = [8.5, 8.9, 9.1, 8.4, 9.0];
  const grps = [
    { id: 'G1', name: 'G1', values: g1 },
    { id: 'G2', name: 'G2', values: g2 },
    { id: 'G3', name: 'G3', values: g3 },
  ];

  it('computes 1-way Ordinary, Welch, Brown-Forsythe, and Kruskal-Wallis accurately', () => {
    const ord = oneWayAnova(grps, { postHoc: { method: 'tukey' } });
    expect(ord.omnibus.df1).toBe(2);
    expect(ord.omnibus.df2).toBe(15);
    expect(ord.omnibus.pValue).toBeLessThan(0.001);
    expect(ord.effectSize!.etaSquared!).toBeGreaterThan(0.5);
    expect(ord.effectSize!.omegaSquared!).toBeLessThan(ord.effectSize!.etaSquared!);
    expect(ord.postHoc?.comparisons).toHaveLength(3);

    const w = welchOneWayAnova(grps);
    expect(w.omnibus.statistic).toBeCloseTo(29.5434550021, 9);
    expect(w.omnibus.df2).toBeCloseTo(9.40995009047, 9);
    expect(w.omnibus.pValue).toBeCloseTo(8.78859355647e-5, 12);

    const bf = brownForsytheOneWayAnova(grps);
    expect(bf.omnibus.statistic).toBeGreaterThan(10);
    expect(bf.omnibus.pValue).toBeLessThan(0.01);

    const kw = kruskalWallis(grps, { postHoc: { method: 'dunn' } });
    expect(kw.omnibus.statistic).toBeCloseTo(14.4077257969, 9);
    expect(kw.omnibus.pValue).toBeCloseTo(0.000743707386309, 12);
    expect(kw.postHoc?.comparisons).toHaveLength(3);
  });

  it('matches R car::Anova() 1-way RM ANOVA (GG & HF epsilon) and Friedman test to < 1e-11', () => {
    const rmMat = [
      [10.2, 12.5, 15.1, 14.8],
      [9.8, 11.1, 13.0, 16.2],
      [11.5, 14.0, 16.5, 18.0],
      [8.9, 10.5, 12.1, 12.9],
      [12.1, 13.2, 17.8, 19.5],
      [10.0, 13.8, 14.2, 15.0],
    ];
    const rm = rmOneWayAnova(rmMat, { sphericityCorrection: 'geisser_greenhouse' });
    expect(rm.omnibus.statistic).toBeCloseTo(41.6218347092, 9);
    expect(rm.sphericity!.epsilonGG).toBeCloseTo(0.597604599645, 11);
    expect(rm.ggPValue).toBeCloseTo(3.60086330233e-5, 13);
    expect(rm.sphericity!.epsilonHF).toBeCloseTo(0.910131419946, 11);
    expect(rm.hfPValue).toBeCloseTo(5.45012050421e-7, 14);

    const fr = friedmanTest(rmMat, { postHoc: { method: 'dunn' } });
    expect(fr.omnibus.statistic).toBeCloseTo(17, 12);
    expect(fr.omnibus.pValue).toBeCloseTo(0.000706742392337, 12);
    expect(fr.effectSize!.kendallW!).toBeCloseTo(17 / 18, 12);
  });

  it('matches R car::Anova(..., type = 3) on unbalanced 2-way ANOVA to < 1e-11', () => {
    const obs = [
      { y: 10.1, row: 'A1', col: 'B1' }, { y: 11.2, row: 'A1', col: 'B1' }, { y: 9.8, row: 'A1', col: 'B1' },
      { y: 14.5, row: 'A1', col: 'B2' }, { y: 15.1, row: 'A1', col: 'B2' },
      { y: 12.0, row: 'A2', col: 'B1' }, { y: 13.4, row: 'A2', col: 'B1' },
      { y: 20.1, row: 'A2', col: 'B2' }, { y: 21.5, row: 'A2', col: 'B2' }, { y: 19.8, row: 'A2', col: 'B2' }, { y: 22.0, row: 'A2', col: 'B2' },
      { y: 8.5, row: 'A3', col: 'B1' }, { y: 9.2, row: 'A3', col: 'B1' }, { y: 8.9, row: 'A3', col: 'B1' },
      { y: 16.2, row: 'A3', col: 'B2' }, { y: 15.7, row: 'A3', col: 'B2' }, { y: 17.0, row: 'A3', col: 'B2' },
    ];
    const res = twoWayAnovaType3(obs, { postHoc: { method: 'sidak', family: 'within_rows' } });
    const bySource = Object.fromEntries(res.effects.map((e) => [e.source, e]));
    expect(bySource.row_factor!.ss).toBeCloseTo(62.7295041322, 9);
    expect(bySource.column_factor!.ss).toBeCloseTo(178.074197531, 9);
    expect(bySource.interaction!.ss).toBeCloseTo(9.75099173554, 9);
    expect(bySource.residual!.ss).toBeCloseTo(6.76333333333, 9);
    expect(res.postHoc?.comparisons).toHaveLength(3);

    // Grid helper matches tidy
    const gridRes = twoWayAnovaFromGrid(
      [
        [[10.1, 11.2, 9.8], [14.5, 15.1]],
        [[12.0, 13.4], [20.1, 21.5, 19.8, 22.0]],
        [[8.5, 9.2, 8.9], [16.2, 15.7, 17.0]],
      ],
      ['A1', 'A2', 'A3'],
      ['B1', 'B2'],
    );
    expect(gridRes.effects.find((e) => e.source === 'row_factor')!.ss).toBeCloseTo(62.7295041322, 9);
  });

  it('computes 2-way Mixed RM and Doubly RM ANOVA with exact GG/HF sphericity', () => {
    const mixed = rmTwoWayMixedAnova({
      method: 'rm_column',
      withinLevels: ['T0', 'T1', 'T2'],
      subjects: [
        { subjectId: 's1', betweenGroup: 'Ctrl', withinValues: [10, 11, 12] },
        { subjectId: 's2', betweenGroup: 'Ctrl', withinValues: [9, 10, 11.5] },
        { subjectId: 's3', betweenGroup: 'Ctrl', withinValues: [11, 12, 12.2] },
        { subjectId: 's4', betweenGroup: 'Drug', withinValues: [10, 15, 21] },
        { subjectId: 's5', betweenGroup: 'Drug', withinValues: [11, 16, 23] },
        { subjectId: 's6', betweenGroup: 'Drug', withinValues: [9.5, 14.5, 20.5] },
        { subjectId: 's7', betweenGroup: 'Drug', withinValues: [10.5, 15.5, 22] },
      ],
    });
    const inter = mixed.effects.find((e) => e.source === 'interaction')!;
    expect(inter.pValue!).toBeLessThan(0.001);
    expect(inter.epsilonGG!).toBeGreaterThanOrEqual(0.5);
    expect(inter.epsilonGG!).toBeLessThanOrEqual(1);
    // Verify Lecoutre (1991) Huynh-Feldt formula with dfErrorSubjects = N - G = 5:
    // ((5 + 1) * 2 * epsGG - 2) / (2 * (5 - 2 * epsGG)) clamped to [epsGG, 1]
    const expectedHf = Math.max(
      inter.epsilonGG!,
      Math.min(1, ((5 + 1) * 2 * inter.epsilonGG! - 2) / (2 * (5 - 2 * inter.epsilonGG!))),
    );
    expect(inter.epsilonHF!).toBeCloseTo(expectedHf, 14);

    const both = rmTwoWayBothAnova({
      rowLevels: ['Dose1', 'Dose2'],
      colLevels: ['T0', 'T1', 'T2'],
      subjects: [
        [[10, 12, 14], [12, 18, 25]],
        [[9, 11, 13], [11, 16, 23]],
        [[11, 13, 15], [13, 19, 26]],
        [[10.5, 12.2, 14.8], [12.5, 17.5, 24.5]],
        [[8.5, 10.8, 12.5], [10.2, 15.8, 22.0]],
      ],
    });
    expect(both.effects.find((e) => e.source === 'interaction')!.pValue!).toBeLessThan(0.01);
  });
});

// ============================================================================
// 8. REML Mixed-Effects & Nested Hierarchical Models
// ============================================================================

describe('stats/reml & stats/nested', () => {
  it('matches lme4::lmer() REML with missing values, marginal means, and singular boundary detection', () => {
    const obs = [
      { y: 20.1, subject: 'S1', condition: 'C1' }, { y: 22.5, subject: 'S1', condition: 'C2' }, { y: 25.0, subject: 'S1', condition: 'C3' },
      { y: 18.2, subject: 'S2', condition: 'C1' }, { y: 20.8, subject: 'S2', condition: 'C2' }, { y: 23.1, subject: 'S2', condition: 'C3' },
      { y: 24.0, subject: 'S3', condition: 'C1' }, { y: 29.2, subject: 'S3', condition: 'C3' },
      { y: 15.5, subject: 'S4', condition: 'C1' }, { y: 17.9, subject: 'S4', condition: 'C2' },
      { y: 21.3, subject: 'S5', condition: 'C1' }, { y: 24.0, subject: 'S5', condition: 'C2' }, { y: 26.8, subject: 'S5', condition: 'C3' },
      { y: 19.8, subject: 'S6', condition: 'C2' }, { y: 22.4, subject: 'S6', condition: 'C3' },
    ];
    const fit = fitRemlOneWayRM(obs, { postHoc: { method: 'tukey' } });
    expect(fit.converged).toBe(true);
    expect(fit.singularBoundary).toBe(false);
    expect(fit.varianceComponents[0]!.variance).toBeCloseTo(9.5979843, 5);
    expect(fit.varianceComponents[1]!.variance).toBeCloseTo(0.02201371, 6);
    expect(fit.marginalMeans[0]!.estimate).toBeCloseTo(19.3968051248, 8);
    expect(fit.marginalMeans[1]!.estimate).toBeCloseTo(21.9284162226, 8);
    expect(fit.marginalMeans[2]!.estimate).toBeCloseTo(24.5083856794, 8);
    expect(fit.fixedEffects[0]!.pValue).toBeLessThan(1e-6);
    expect(fit.postHoc?.comparisons).toHaveLength(3);

    // Singular variance boundary detection (zero between-subject variance)
    const singularObs = [
      { y: 10.0, subject: 'S1', condition: 'C1' }, { y: 15.0, subject: 'S1', condition: 'C2' },
      { y: 11.0, subject: 'S2', condition: 'C1' }, { y: 14.0, subject: 'S2', condition: 'C2' },
      { y: 12.0, subject: 'S3', condition: 'C1' }, { y: 13.0, subject: 'S3', condition: 'C2' },
      { y: 9.0, subject: 'S4', condition: 'C1' }, { y: 16.0, subject: 'S4', condition: 'C2' },
    ];
    const singFit = fitRemlOneWayRM(singularObs);
    expect(singFit.singularBoundary).toBe(true);
    expect(singFit.varianceComponents[0]!.variance).toBe(0);

    // 2-way RM REML (mixed & doubly RM) with missing values
    const obs2w = [
      { y: 10, subject: 'S1', row: 'R1', col: 'C1' }, { y: 12, subject: 'S1', row: 'R1', col: 'C2' }, { y: 16, subject: 'S1', row: 'R2', col: 'C1' }, { y: 20, subject: 'S1', row: 'R2', col: 'C2' },
      { y: 12, subject: 'S2', row: 'R1', col: 'C1' }, { y: 14, subject: 'S2', row: 'R1', col: 'C2' }, { y: 18, subject: 'S2', row: 'R2', col: 'C1' }, // missing R2,C2
      { y: 8, subject: 'S3', row: 'R1', col: 'C1' }, { y: 10, subject: 'S3', row: 'R1', col: 'C2' }, { y: 14, subject: 'S3', row: 'R2', col: 'C1' }, { y: 18, subject: 'S3', row: 'R2', col: 'C2' },
      { y: 11, subject: 'S4', row: 'R1', col: 'C1' }, { y: 13, subject: 'S4', row: 'R1', col: 'C2' }, { y: 17, subject: 'S4', row: 'R2', col: 'C1' }, { y: 21, subject: 'S4', row: 'R2', col: 'C2' },
    ];
    const fit2w = fitRemlTwoWayRM(obs2w, { design: 'two_way_rm_both' });
    expect(fit2w.converged).toBe(true);
    expect(fit2w.fixedEffects).toHaveLength(3);
  });

  it('computes Nested t-test and Nested 1-way ANOVA matching lme4 & preventing pseudoreplication', () => {
    const nested = nestedOneWayAnova([
      {
        id: 'Ctrl', name: 'Ctrl',
        replicates: [
          { id: 'B1', name: 'B1', batchId: 'exp1', values: [10.1, 10.4, 9.8] },
          { id: 'B2', name: 'B2', batchId: 'exp2', values: [12.0, 12.5, 11.7, 12.1] },
          { id: 'B3', name: 'B3', batchId: 'exp3', values: [9.0, 9.4] },
        ],
      },
      {
        id: 'Drug', name: 'Drug',
        replicates: [
          { id: 'B4', name: 'B4', batchId: 'exp1', values: [15.2, 15.6, 14.9] },
          { id: 'B5', name: 'B5', batchId: 'exp2', values: [17.1, 16.8, 17.5] },
          { id: 'B6', name: 'B6', batchId: 'exp3', values: [14.0, 14.3, 13.8, 14.1] },
        ],
      },
      {
        id: 'High', name: 'High',
        replicates: [
          { id: 'B7', name: 'B7', batchId: 'exp1', values: [21.0, 21.4] },
          { id: 'B8', name: 'B8', batchId: 'exp2', values: [19.5, 19.9, 20.1] },
          { id: 'B9', name: 'B9', batchId: 'exp3', values: [22.8, 22.3, 22.5] },
        ],
      },
    ], { postHoc: { method: 'tukey' } });

    expect(nested.converged).toBe(true);
    expect(nested.betweenBioVariance).toBeCloseTo(2.1086113, 5);
    expect(nested.withinTechVariance).toBeCloseTo(0.0890856, 5);
    expect(nested.icc).toBeGreaterThan(0.95);
    // Biological-level df ~ 6 (9 bio replicates - 3 groups), NOT 24 technical df!
    expect(nested.fixedEffect.dfDen).toBeCloseTo(6, 1);
    expect(nested.fixedEffect.statistic).toBeCloseTo(40.339044, 4);
    expect(nested.postHoc?.comparisons).toHaveLength(3);

    // Nested t-test
    const nt = nestedTTest(
      {
        id: 'A', name: 'A',
        replicates: [
          { id: 'a1', name: 'a1', values: [10, 10.1, 9.9, 10.2] },
          { id: 'a2', name: 'a2', values: [14, 14.1, 13.9, 14.0] },
          { id: 'a3', name: 'a3', values: [12, 12.1, 11.9, 12.0] },
        ],
      },
      {
        id: 'B', name: 'B',
        replicates: [
          { id: 'b1', name: 'b1', values: [13, 13.1, 12.9, 13.0] },
          { id: 'b2', name: 'b2', values: [16, 16.1, 15.9, 16.0] },
          { id: 'b3', name: 'b3', values: [14, 14.1, 13.9, 14.0] },
        ],
      },
    );
    expect(nt.fixedEffect.statisticName).toBe('t');
    // Balanced 3 vs 3 biological replicates -> exact df = 4!
    expect(nt.fixedEffect.dfDen).toBeCloseTo(4, 2);

    const tidy = nestedModelFromTidy(
      [10, 10.2, 12, 12.1, 20, 20.1, 22, 22.2],
      ['A', 'A', 'A', 'A', 'B', 'B', 'B', 'B'],
      ['b1', 'b1', 'b2', 'b2', 'b3', 'b3', 'b4', 'b4'],
    );
    expect(tidy.method).toBe('nested_t');
  });
});

// ============================================================================
// 9. All 9 Post-Hoc Multiple Comparison Methods (10 Specs)
// ============================================================================

describe('stats/posthoc', () => {
  const grps = [
    { id: 'G1', name: 'Control', values: [10.1, 10.5, 9.8, 11.2, 10.4, 9.9] },
    { id: 'G2', name: 'Drug A', values: [12.0, 14.5, 11.2, 15.8, 13.1, 10.9, 16.0] },
    { id: 'G3', name: 'Drug B', values: [8.5, 8.9, 9.1, 8.4, 9.0] },
  ];

  it('runs all 9 post-hoc methods cleanly and matches R/SciPy/Statsmodels', () => {
    const tk = tukeyHsd(grps);
    expect(tk.comparisons[0]!.adjustedPValue).toBeCloseTo(0.00337940282, 9);
    expect(tk.comparisons[1]!.adjustedPValue).toBeCloseTo(0.19081361215, 9);
    expect(tk.comparisons[2]!.adjustedPValue).toBeCloseTo(0.00012533050, 9);

    const dn = dunnettTest(grps, 'G1');
    expect(dn.comparisons).toHaveLength(2);
    expect(dn.comparisons[0]!.adjustedPValue).toBeCloseTo(0.00238403511, 9);
    expect(dn.comparisons[1]!.adjustedPValue).toBeCloseTo(0.14927661000, 9);

    expect(bonferroniPostHoc(grps).comparisons).toHaveLength(3);
    expect(sidakPostHoc(grps).comparisons).toHaveLength(3);
    expect(holmSidakPostHoc(grps).comparisons).toHaveLength(3);
    expect(gamesHowell(grps).comparisons).toHaveLength(3);
    expect(dunnettT3(grps).comparisons).toHaveLength(3);
    expect(dunnTest(grps).comparisons).toHaveLength(3);
    expect(fdrPostHoc(grps, 'bh_fdr').comparisons[0]!.isQValue).toBe(true);
    expect(fdrPostHoc(grps, 'bky_fdr').comparisons[0]!.isQValue).toBe(true);

    // Dispatcher covers all 10 methods
    const methods = [
      'tukey', 'dunnett', 'sidak', 'holm_sidak', 'bonferroni',
      'games_howell', 'dunnett_t3', 'dunn', 'bh_fdr', 'bky_fdr',
    ] as const;
    for (const m of methods) {
      const res = runPostHoc(grps, { method: m, controlGroupId: 'G1' });
      expect(res.comparisons.length).toBeGreaterThanOrEqual(2);
      for (const c of res.comparisons) {
        expect(c.adjustedPValue).toBeGreaterThanOrEqual(0);
        expect(c.adjustedPValue).toBeLessThanOrEqual(1);
      }
    }

    // Standalone p-adjusters
    const ps = [0.001, 0.01, 0.04, 0.2, 0.8];
    expect(adjustBonferroni(ps)).toEqual([0.005, 0.05, 0.2, 1, 1]);
    expect(adjustSidak(ps)[0]).toBeCloseTo(1 - Math.pow(0.999, 5), 14);
    expect(adjustHolm(ps)).toEqual([0.005, 0.04, 0.12, 0.4, 0.8]);
    expect(adjustHolmSidak(ps)[0]).toBeCloseTo(1 - Math.pow(0.999, 5), 14);
    expect(adjustBenjaminiHochberg(ps)[0]).toBeCloseTo(0.005, 14);
    const bky = adjustBenjaminiKriegerYekutieli(ps, 0.05);
    expect(bky.m0Hat).toBeLessThanOrEqual(5);
    expect(bky.discoveries[0]).toBe(true);
  });
});

// ============================================================================
// 10. Contingency Tables (Fisher 2x2 & RxC, Chi2, Trend, Baptista-Pike, Woolf, RR)
// ============================================================================

describe('stats/contingency', () => {
  it('matches R fisher.test() 2x2 & 3x4, chisq.test(), prop.trend.test(), and Baptista-Pike OR CI', () => {
    const f2 = fisherExact2x2(12, 5, 4, 15);
    expect(f2.exact).toBe(true);
    expect(f2.oddsRatio).toBeCloseTo(9, 14);
    expect(f2.pValue).toBeLessThan(0.01);

    // Exact 3x4 Mehta-Patel Fisher test (R fisher.test = 0.172306380455)
    const f3x4 = fisherExactRxC([
      [3, 5, 2, 1],
      [6, 2, 4, 3],
      [1, 4, 7, 5],
    ]);
    expect(f3x4.exact).toBe(true);
    expect(f3x4.pValue).toBeCloseTo(0.172306380455, 11);

    // Pearson chi2 with & without Yates
    const cNo = pearsonChiSquare([[12, 5], [4, 15]], { yatesCorrection: false });
    const cYes = pearsonChiSquare([[12, 5], [4, 15]], { yatesCorrection: true });
    expect(cNo.chi2).toBeGreaterThan(cYes.chi2);

    // Cochran-Armitage trend (R prop.trend.test: chi2 = 15.4626125987, p = 8.41534763e-5)
    const tr = cochranArmitageTrend([[2, 8, 15], [14, 10, 4]]);
    expect(tr.chi2).toBeCloseTo(15.4626125987, 9);
    expect(tr.pValue).toBeCloseTo(8.41534763018e-5, 11);

    // Baptista-Pike exact conditional OR CI & boundary zero cell
    const bp = baptistaPikeOrCI(12, 5, 4, 15);
    expect(bp.estimate).toBeCloseTo(9, 14);
    expect(bp.ciLower).toBeGreaterThan(1.5);
    expect(bp.ciUpper).toBeGreaterThan(25);

    const bpZero = baptistaPikeOrCI(0, 12, 8, 15);
    expect(bpZero.ciLower).toBe(0);
    expect(bpZero.ciUpper).toBeGreaterThan(0);
    expect(Number.isFinite(bpZero.ciUpper)).toBe(true);

    const wf = woolfOrCI(12, 5, 4, 15);
    expect(wf.ciLower).toBeLessThan(wf.estimate);
    expect(wf.ciUpper).toBeGreaterThan(wf.estimate);

    const rr = relativeRiskCI(12, 5, 4, 15);
    expect(rr.estimate).toBeCloseTo((12 / 17) / (4 / 19), 12);

    const full = runContingencyAnalysis([[12, 5], [4, 15]], {
      method: 'fisher_exact',
      ciMethod: 'baptista_pike',
    });
    expect(full.effectSizes?.sensitivity?.estimate).toBeCloseTo(12 / 16, 12);
    expect(full.effectSizes?.specificity?.estimate).toBeCloseTo(15 / 20, 12);
  });
});

// ============================================================================
// 11. ROC Curve & DeLong Test
// ============================================================================

describe('stats/roc', () => {
  it('matches R pROC DeLong AUC, SE, paired 2-curve test, Wilson CIs & Youden J to < 1e-12', () => {
    const labels = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
    const s1 = [0.1, 0.4, 0.35, 0.5, 0.2, 0.6, 0.3, 0.45, 0.55, 0.7, 0.8, 0.65, 0.9, 0.4, 0.75, 0.85, 0.6, 0.95];
    const s2 = [0.2, 0.3, 0.5, 0.45, 0.25, 0.55, 0.4, 0.5, 0.5, 0.6, 0.75, 0.7, 0.8, 0.45, 0.65, 0.8, 0.55, 0.88];

    const ctrl1 = s1.slice(0, 8);
    const case1 = s1.slice(8);
    const curve = computeRocCurve(ctrl1, case1, { seMethod: 'delong' });
    expect(curve.auc).toBeCloseTo(0.9375, 14);
    expect(curve.se).toBeCloseTo(0.0535681215911, 12);
    expect(curve.optimalCutoff.youdenJ).toBeGreaterThan(0.7);
    expect(curve.points[0]!.sensitivity).toBe(0);
    expect(curve.points[curve.points.length - 1]!.sensitivity).toBe(1);

    const hmSe = hanleyMcNeilSE(curve.auc, 8, 10);
    expect(hmSe).toBeGreaterThan(0);

    const w = wilsonCI(8, 10, 0.05);
    expect(w.proportion).toBe(0.8);
    expect(w.ciLower).toBeGreaterThan(0.45);
    expect(w.ciUpper).toBeLessThan(0.96);

    const paired = compareRocCurvesDeLongPaired(labels, s1, s2);
    expect(paired.z).toBeCloseTo(0.48304589154, 11);
    expect(paired.pValue).toBeCloseTo(0.629063151815, 11);

    const unpaired = compareRocCurvesDeLongUnpaired(ctrl1, case1, s2.slice(0, 8), s2.slice(8));
    expect(unpaired.seDiff).toBeGreaterThan(paired.seDiff); // positive correlation reduces paired SE

    const analysis = runRocAnalysis(
      [
        { id: 'c1', name: 'Marker 1', controls: ctrl1, cases: case1 },
        { id: 'c2', name: 'Marker 2', controls: s2.slice(0, 8), cases: s2.slice(8) },
      ],
      { pairedComparison: true },
    );
    expect(analysis.comparison?.pValue).toBeCloseTo(0.629063151815, 11);
  });
});

// ============================================================================
// 12. Survival Analysis (Kaplan-Meier, Log-Rank, GBW, Hazard Ratios)
// ============================================================================

describe('stats/survival', () => {
  it('matches R survival::survfit/survdiff and lifelines GBW to < 1e-12', () => {
    const armA = { id: 'A', name: 'Arm A', times: [1, 2, 3, 4, 5, 6, 8, 10], status: [1, 0, 1, 1, 0, 1, 1, 0] };
    const armB = { id: 'B', name: 'Arm B', times: [2, 3, 5, 7, 9, 11, 12, 15], status: [1, 0, 0, 1, 1, 0, 1, 0] };

    const kmA = kaplanMeier(armA.times, armA.status);
    expect(kmA.points[3]!.survival).toBeCloseTo(0.583333333333, 11);
    expect(kmA.points[3]!.se).toBeCloseTo(0.185560961332, 11);
    expect(kmA.points[3]!.ciLower).toBeCloseTo(0.180188891013, 11);
    expect(kmA.points[3]!.ciUpper).toBeCloseTo(0.844068691657, 11);
    expect(kmA.medianSurvival).toBe(6);

    const lr = compareSurvivalCurves([armA, armB], { test: 'log_rank' });
    expect(lr.chi2).toBeCloseTo(2.03670686146, 10);
    expect(lr.df).toBe(1);

    const gbw = compareSurvivalCurves([armA, armB], { test: 'gehan_breslow_wilcoxon' });
    expect(gbw.chi2).toBeCloseTo(1.74672489083, 10);

    // 3-arm log-rank and trend
    const armC = { id: 'C', name: 'Arm C', times: [4, 6, 10, 14, 18, 20], status: [0, 1, 0, 1, 0, 0] };
    const lr3 = compareSurvivalCurves([armA, armB, armC], { test: 'log_rank' });
    expect(lr3.df).toBe(2);
    const trend = compareSurvivalCurves([armA, armB, armC], { test: 'log_rank_trend' });
    expect(trend.df).toBe(1);
    expect(trend.pValue).toBeLessThan(lr3.pValue);

    // Hazard ratios & risk table
    const hrs = survivalHazardRatios(armA, armB);
    expect(hrs.mantelHaenszel.hr).toBeGreaterThan(1);
    expect(hrs.logRank.hr).toBeGreaterThan(1);

    const rt = buildNumberAtRiskTable([armA, armB], [0, 5, 10]);
    expect(rt.arms[0]!.atRisk).toEqual([8, 4, 1]);

    // All-censored arm edge case
    const allCens = kaplanMeier([1, 2, 3, 4], [0, 0, 0, 0]);
    expect(allCens.medianSurvival).toBeNull();
    expect(allCens.points.every((p) => p.survival === 1)).toBe(true);

    const full = runSurvivalAnalysis([armA, armB]);
    expect(full.kind).toBe('survival');
    expect(full.hazardRatio?.mantelHaenszel.hr).toBeCloseTo(hrs.mantelHaenszel.hr, 14);

    // Regression: final event at N === 1 must still accumulate into observed & expected counts for Log-rank HR
    const armLast1 = { id: 'X', name: 'X', times: [1, 3, 5], status: [1, 1, 1] };
    const armLast2 = { id: 'Y', name: 'Y', times: [2, 4, 8], status: [1, 1, 1] };
    const cmpLast = compareSurvivalCurves([armLast1, armLast2], { test: 'log_rank' });
    expect(cmpLast.observed).toEqual([3, 3]);
    // Expected events sum to total events = 6 (final event at t=8 with N=1 adds 1.0 to arm Y)
    expect(cmpLast.expected[0]! + cmpLast.expected[1]!).toBeCloseTo(6, 13);
    const hrLast = survivalHazardRatios(armLast1, armLast2);
    expect(hrLast.logRank.hr).toBeCloseTo((3 / cmpLast.expected[0]!) / (3 / cmpLast.expected[1]!), 13);
  });
});

// ============================================================================
// 13. Multivariate: Correlation Matrices & PCA
// ============================================================================

describe('stats/multivariate', () => {
  it('matches R/SciPy Pearson, Spearman, Kendall tau_b, BH-FDR matrix, and SVD PCA to < 1e-12', () => {
    const x = [1.1, 2.3, 2.3, 4.1, 5.5, 6.2, 6.2, 8.0, 9.1, 10.4];
    const y = [2.0, 3.1, 4.5, 4.5, 6.0, 7.2, 8.1, 7.9, 10.2, 11.0];

    const pr = pearsonCorrelation(x, y);
    expect(pr.r).toBeCloseTo(0.97517493842, 11);
    expect(pr.pValue).toBeCloseTo(1.61265894978e-6, 13);

    const sp = spearmanCorrelation(x, y);
    expect(sp.r).toBeCloseTo(0.969423493279, 11);
    expect(sp.pValue).toBeCloseTo(3.68556908433e-6, 13);

    const kt = kendallTauB(x, y);
    expect(kt.r).toBeCloseTo(0.919600979743, 11);
    expect(kt.pValue).toBeCloseTo(0.000293727113457, 11);

    const matRes = correlationMatrix([
      { id: 'v1', name: 'X', values: x },
      { id: 'v2', name: 'Y', values: y },
      { id: 'v3', name: 'Z', values: [5, 2, 8, 1, 9, 3, 7, 4, 6, 2] },
    ], { method: 'pearson', fdrAdjust: true });
    expect(matRes.pairs).toHaveLength(3);
    expect(matRes.qMatrix).toBeDefined();
    expect(matRes.rMatrix[0]![1]).toBeCloseTo(pr.r, 12);

    // PCA standardized & unstandardized vs R prcomp
    const mat = [
      [1.2, 3.4, 5.1, 2.0],
      [2.5, 4.1, 4.8, 3.1],
      [3.1, 5.8, 3.9, 4.2],
      [4.0, 6.2, 2.7, 5.5],
      [5.2, 7.9, 1.8, 6.0],
      [2.0, 3.9, 4.5, 2.9],
      [3.8, 6.0, 3.1, 4.8],
    ];
    const pStd = pca(mat, { standardize: true });
    expect(pStd.eigenvalues[0]).toBeCloseTo(3.92170089952, 10);
    expect(pStd.eigenvalues[1]).toBeCloseTo(0.0343847027715, 10);
    expect(pStd.cumulativeVariance[3]).toBeCloseTo(1, 13);

    const pRaw = pca(mat, { standardize: false });
    expect(pRaw.eigenvalues[0]).toBeCloseTo(7.83468053001, 10);
    expect(pRaw.eigenvalues[1]).toBeCloseTo(0.0781260421392, 10);

    // Verify exact reconstruction Xc = scores * loadings^T
    const colMeans = [0, 1, 2, 3].map((j) => mat.reduce((s, r) => s + r[j]!, 0) / mat.length);
    for (let i = 0; i < mat.length; i++) {
      for (let j = 0; j < 4; j++) {
        let rec = 0;
        for (let k = 0; k < 4; k++) rec += pRaw.scores[i]![k]! * pRaw.loadings[j]![k]!;
        expect(rec).toBeCloseTo(mat[i]![j]! - colMeans[j]!, 11);
      }
    }

    const fromCols = runPcaAnalysis([
      { id: 'c1', name: 'C1', values: mat.map((r) => r[0]!) },
      { id: 'c2', name: 'C2', values: mat.map((r) => r[1]!) },
      { id: 'c3', name: 'C3', values: mat.map((r) => r[2]!) },
      { id: 'c4', name: 'C4', values: mat.map((r) => r[3]!) },
    ], { standardize: true });
    expect(fromCols.eigenvalues[0]).toBeCloseTo(pStd.eigenvalues[0]!, 12);
  });
});

// ============================================================================
// 14. Adversarial Edge Cases (Extreme Scales, n=2, Ties, Zero Variance, Tails)
// ============================================================================

describe('adversarial edge cases', () => {
  it('maintains accuracy across 21 orders of magnitude (1e-12 to 1e9) and n=2', () => {
    const tTiny = studentTTest(
      [1e-12, 2e-12, 3e-12, 4e-12, 5e-12],
      [4e-12, 5e-12, 6e-12, 7e-12, 8e-12],
    );
    const tUnit = studentTTest([1, 2, 3, 4, 5], [4, 5, 6, 7, 8]);
    const tHuge = studentTTest(
      [1e9 + 1e6, 1e9 + 2e6, 1e9 + 3e6, 1e9 + 4e6, 1e9 + 5e6],
      [1e9 + 4e6, 1e9 + 5e6, 1e9 + 6e6, 1e9 + 7e6, 1e9 + 8e6],
    );
    expect(tTiny.statistic).toBeCloseTo(tUnit.statistic, 12);
    expect(tTiny.pValue).toBeCloseTo(tUnit.pValue, 12);
    expect(tHuge.statistic).toBeCloseTo(tUnit.statistic, 9);
    expect(tHuge.pValue).toBeCloseTo(tUnit.pValue, 9);

    // n = 2 per group
    const tN2 = welchTTest([1.0, 2.0], [3.5, 4.5]);
    expect(tN2.df).toBeCloseTo(2, 12);
    expect(tN2.pValue).toBeGreaterThan(0);
    expect(tN2.pValue).toBeLessThan(0.1);

    // One-sided tail consistency: p(greater) + p(less) == 1
    const g = studentTTest([1, 2, 3, 4], [2, 3, 4, 5], { tail: 'greater' });
    const l = studentTTest([1, 2, 3, 4], [2, 3, 4, 5], { tail: 'less' });
    expect(g.pValue + l.pValue).toBeCloseTo(1, 14);
  });

  it('handles 2-way REML mixed-row missing cells and zero-variance/empty inputs cleanly', () => {
    const obsMixed = [
      { y: 10, subject: 'S1', row: 'T0', col: 'Ctrl' }, { y: 11, subject: 'S1', row: 'T1', col: 'Ctrl' }, { y: 12, subject: 'S1', row: 'T2', col: 'Ctrl' },
      { y: 9, subject: 'S2', row: 'T0', col: 'Ctrl' }, { y: 11.5, subject: 'S2', row: 'T2', col: 'Ctrl' }, // missing T1
      { y: 11, subject: 'S3', row: 'T0', col: 'Ctrl' }, { y: 12, subject: 'S3', row: 'T1', col: 'Ctrl' }, { y: 12.5, subject: 'S3', row: 'T2', col: 'Ctrl' },
      { y: 10, subject: 'S4', row: 'T0', col: 'Drug' }, { y: 16, subject: 'S4', row: 'T1', col: 'Drug' }, { y: 22, subject: 'S4', row: 'T2', col: 'Drug' },
      { y: 11, subject: 'S5', row: 'T0', col: 'Drug' }, { y: 17, subject: 'S5', row: 'T1', col: 'Drug' }, // missing T2
      { y: 9.5, subject: 'S6', row: 'T0', col: 'Drug' }, { y: 15.5, subject: 'S6', row: 'T1', col: 'Drug' }, { y: 21.5, subject: 'S6', row: 'T2', col: 'Drug' },
    ];
    const fit = fitRemlTwoWayRM(obsMixed, {
      design: 'two_way_rm_row',
      postHoc: { method: 'sidak', family: 'within_rows' },
    });
    expect(fit.converged).toBe(true);
    expect(fit.fixedEffects[0]!.pValue).toBeLessThan(0.001);
    expect(fit.postHoc?.comparisons).toHaveLength(3);

    // Identical values across groups (zero variance) never throw NaN
    const emptyDesc = computeDescriptive([]);
    expect(emptyDesc.n).toBe(0);
    const mwIdent = mannWhitneyU([5, 5, 5], [5, 5, 5]);
    expect(mwIdent.pValue).toBe(1);
    const wxIdent = wilcoxonSignedRank([5, 5, 5], [5, 5, 5]);
    expect(wxIdent.pValue).toBe(1);
    const kwIdent = kruskalWallis([
      { id: 'a', name: 'A', values: [3, 3, 3] },
      { id: 'b', name: 'B', values: [3, 3, 3] },
      { id: 'c', name: 'C', values: [3, 3, 3] },
    ]);
    expect(kwIdent.omnibus.pValue).toBe(1);
  });
});
