/**
 * Phase 2 Public-Stress Regression Suite: Clinical, Survival, ROC, Contingency & Multivariate.
 *
 * Regression coverage for all 15 confirmed bugs fixed in this slice:
 * - CLIN-BUG-01: pearsonChiSquare zero-margin rows/columns return NaN + warning (matching R chisq.test)
 * - CLIN-BUG-02: hanleyMcNeilSE directional invariance for AUC < 0.5 when nControl != nCase
 * - CLIN-BUG-03: computeDeLongComponents returns NaN SE/variance when m < 2 or n < 2 (matching R pROC)
 * - CLIN-BUG-05: kendallTauB non-null jackknife CI shrinks to 0 as |tau_b| -> 1
 * - CLIN-BUG-06: compareSurvivalCurves(log_rank_trend) validates scores.length === K consistently
 * - CLIN-BUG-07: cochranArmitageTrend validates scores.length === K & finite scores
 * - CLIN-BUG-08: woolfOrCI Haldane-Anscombe estimate/CI self-consistency on zero-cell tables
 * - CLIN-BUG-09: relativeRiskCI (Katz) zero-cell (a=0/c=0) & b=d=0 boundary consistency & non-degeneracy
 * - CLIN-BUG-10: attributableRisk Newcombe-Wilson hybrid score CI (no zero-width collapse at p1=p2=0 or 1)
 * - CLIN-BUG-11: computeRocCurve Youden J optimalCutoff includes +-Infinity endpoints & stays in-grid on ties
 * - CLIN-BUG-12: compareSurvivalCurves(log_rank_trend) guards zero-variance constant scores against 0/0 roundoff
 * - CLIN-BUG-13: runSurvivalAnalysis accepts & forwards optional trendScores
 * - CLIN-BUG-14: correlationMatrix returns null on diagonal for zero-variance constant columns
 * - CLIN-BUG-15: correlationMatrix keeps qMatrix diagonal null whenever pMatrix diagonal is null (nValid < 3)
 * - INTEROP-15: kendallTauB O(N log N) Knight/Fenwick algorithm matches exact O(N^2) to 1e-14 & runs N=15k < 100ms
 */

import { describe, expect, it } from 'vitest';
import {
  attributableRiskCI,
  cochranArmitageTrend,
  pearsonChiSquare,
  relativeRiskCI,
  runContingencyAnalysis,
  woolfOrCI,
} from '../src/stats/contingency.js';
import {
  compareRocCurvesDeLongPaired,
  compareRocCurvesDeLongUnpaired,
  computeDeLongComponents,
  computeRocCurve,
  hanleyMcNeilSE,
} from '../src/stats/roc.js';
import {
  compareSurvivalCurves,
  runSurvivalAnalysis,
  survivalHazardRatios,
} from '../src/stats/survival.js';
import {
  correlationMatrix,
  kendallTauB,
  pearsonCorrelation,
} from '../src/stats/multivariate.js';

describe('Contingency regressions (CLIN-BUG-01, 07, 08, 09, 10)', () => {
  it('CLIN-BUG-01: pearsonChiSquare returns NaN chi2/pValue with warning on zero-margin tables (matching R chisq.test)', () => {
    // datasets::Titanic Child Class x Survived 4x2 (all-zero Crew row)
    const titanicChild = [
      [0, 6],
      [0, 24],
      [52, 27],
      [0, 0],
    ];
    const res4x2 = pearsonChiSquare(titanicChild);
    expect(Number.isNaN(res4x2.chi2)).toBe(true);
    expect(Number.isNaN(res4x2.pValue)).toBe(true);
    expect(res4x2.df).toBe(3);
    expect(res4x2.warning).toBeDefined();

    // 2x2 all-zero row (Titanic Crew Age x Survived) & all-zero column (1st Class Child)
    const zeroRow = pearsonChiSquare([[0, 0], [885, 212]]);
    expect(Number.isNaN(zeroRow.chi2)).toBe(true);
    expect(Number.isNaN(zeroRow.pValue)).toBe(true);
    expect(zeroRow.warning).toBeDefined();

    const zeroCol = pearsonChiSquare([[0, 5], [0, 1]], { yatesCorrection: true });
    expect(Number.isNaN(zeroCol.chi2)).toBe(true);
    expect(Number.isNaN(zeroCol.pValue)).toBe(true);
    expect(zeroCol.warning).toBeDefined();

    // Active 3x2 subtable (without zero Crew row) still matches exact R chisq.test df=2
    const active3x2 = pearsonChiSquare([[0, 6], [0, 24], [52, 27]]);
    expect(active3x2.df).toBe(2);
    expect(active3x2.chi2).toBeCloseTo(37.761492338441045, 10);
    expect(active3x2.pValue).toBeCloseTo(6.312423e-9, 13);
    expect(active3x2.warning).toBeUndefined();

    // runContingencyAnalysis propagates NaN cleanly without significant=true
    const full = runContingencyAnalysis(titanicChild, { method: 'chi_square' });
    expect(Number.isNaN(full.pValue)).toBe(true);
    expect(full.significant).toBe(false);
    expect(full.stars).toBe('ns');
  });

  it('CLIN-BUG-07: cochranArmitageTrend throws validation error on scores.length !== K or non-finite scores', () => {
    // datasets::esoph alcgp 2x4
    const esophAlc = [
      [29, 75, 51, 45],
      [386, 280, 87, 22],
    ];
    expect(() => cochranArmitageTrend(esophAlc, [1, 2])).toThrow(/scores length/i);
    expect(() => cochranArmitageTrend(esophAlc, [1, 2, 3, 4, 5])).toThrow(/scores length/i);
    expect(() => cochranArmitageTrend(esophAlc, [1, NaN, 3, 4])).toThrow(/finite/i);

    // Valid custom scores still work cleanly
    const ok = cochranArmitageTrend(esophAlc, [20, 60, 100, 140]);
    expect(Number.isFinite(ok.chi2)).toBe(true);
    expect(ok.pValue).toBeLessThan(1e-10);

    // Constant scores cleanly return chi2 = 0, pValue = 1
    const constant = cochranArmitageTrend(esophAlc, [5, 5, 5, 5]);
    expect(constant.chi2).toBe(0);
    expect(constant.z).toBe(0);
    expect(constant.pValue).toBe(1);
  });

  it('CLIN-BUG-08: woolfOrCI places Haldane-Anscombe adjusted estimate strictly inside its own CI on zero-cell tables', () => {
    // Titanic 2nd Class Female Age x Survived [[0, 13], [13, 80]]
    const w1 = woolfOrCI(0, 13, 13, 80, 0.05);
    expect(w1.estimate).toBeCloseTo((0.5 * 80.5) / (13.5 * 13.5), 12);
    expect(w1.ciLower).toBeLessThan(w1.estimate);
    expect(w1.estimate).toBeLessThan(w1.ciUpper);

    // esoph 25-34 high alcohol [[1, 4], [0, 111]]
    const w2 = woolfOrCI(1, 4, 0, 111, 0.05);
    expect(w2.estimate).toBeCloseTo((1.5 * 111.5) / (4.5 * 0.5), 12);
    expect(w2.ciLower).toBeLessThan(w2.estimate);
    expect(w2.estimate).toBeLessThan(w2.ciUpper);

    // Non-zero table stays exact unadjusted
    const w3 = woolfOrCI(12, 5, 4, 15, 0.05);
    expect(w3.estimate).toBeCloseTo(9, 14);
    expect(w3.ciLower).toBeLessThan(w3.estimate);
    expect(w3.estimate).toBeLessThan(w3.ciUpper);
  });

  it('CLIN-BUG-09: relativeRiskCI handles a=0, c=0, and b=d=0 boundaries with consistent non-degenerate CIs', () => {
    // Titanic 2nd Female Age [[0, 13], [13, 80]] (a = 0)
    const rrA0 = relativeRiskCI(0, 13, 13, 80, 0.05);
    expect(Number.isFinite(rrA0.estimate)).toBe(true);
    expect(rrA0.ciLower).toBeLessThan(rrA0.estimate);
    expect(rrA0.estimate).toBeLessThan(rrA0.ciUpper);

    // esoph 25-34 [[1, 4], [0, 111]] (c = 0)
    const rrC0 = relativeRiskCI(1, 4, 0, 111, 0.05);
    expect(Number.isFinite(rrC0.estimate)).toBe(true);
    expect(rrC0.ciLower).toBeLessThan(rrC0.estimate);
    expect(rrC0.estimate).toBeLessThan(rrC0.ciUpper);

    // Titanic 1st Class Child transposed [[5, 0], [1, 0]] (b = d = 0, 100% in both arms)
    const rrBD0 = relativeRiskCI(5, 0, 1, 0, 0.05);
    expect(Number.isFinite(rrBD0.estimate)).toBe(true);
    expect(rrBD0.ciUpper).toBeGreaterThan(rrBD0.ciLower);
    expect(rrBD0.ciLower).toBeLessThan(rrBD0.estimate);
    expect(rrBD0.estimate).toBeLessThan(rrBD0.ciUpper);

    // Symmetric 100% vs 100% [[5, 0], [5, 0]]
    const rrSym = relativeRiskCI(5, 0, 5, 0, 0.05);
    expect(rrSym.estimate).toBeCloseTo(1, 14);
    expect(rrSym.ciLower).toBeLessThan(1);
    expect(rrSym.ciUpper).toBeGreaterThan(1);

    // Non-zero table stays exact unadjusted Katz
    const rrStd = relativeRiskCI(12, 5, 4, 15, 0.05);
    expect(rrStd.estimate).toBeCloseTo((12 / 17) / (4 / 19), 14);
  });

  it('CLIN-BUG-10: attributableRisk uses Newcombe-Wilson hybrid score CI and stays non-degenerate at p1=p2=0 and p1=p2=1', () => {
    // Titanic 1st Class Child Sex x Survived [[0, 5], [0, 1]] -> p1 = p2 = 0
    const full0 = runContingencyAnalysis([[0, 5], [0, 1]], { method: 'fisher_exact' });
    const ar0 = full0.effectSizes!.attributableRisk!;
    expect(ar0.method).toBe('newcombe_wilson');
    expect(ar0.estimate).toBe(0);
    expect(ar0.ciLower).toBeLessThan(0);
    expect(ar0.ciUpper).toBeGreaterThan(0);
    expect(ar0.ciLower).toBeGreaterThanOrEqual(-1);
    expect(ar0.ciUpper).toBeLessThanOrEqual(1);
    // Exact Newcombe Method 10 at p1=p2=0: ciLower = -u2, ciUpper = +u1
    // z_0.975^2 = 3.84145882..., u1 = z^2/(5+z^2) = 0.43448..., u2 = z^2/(1+z^2) = 0.79345...
    expect(ar0.ciUpper).toBeCloseTo(0.434482491, 6);
    expect(ar0.ciLower).toBeCloseTo(-0.793451096, 6);

    // Mirror case p1 = p2 = 1: [[5, 0], [1, 0]]
    const ar1 = attributableRiskCI(5, 0, 1, 0, 0.05);
    expect(ar1.estimate).toBe(0);
    expect(ar1.ciLower).toBeCloseTo(-ar0.ciUpper, 12);
    expect(ar1.ciUpper).toBeCloseTo(-ar0.ciLower, 12);

    // Interior case: estimate strictly inside [-1, 1] and [ciLower, ciUpper]
    const arMid = attributableRiskCI(12, 5, 4, 15, 0.05);
    expect(arMid.estimate).toBeCloseTo(12 / 17 - 4 / 19, 14);
    expect(arMid.ciLower).toBeLessThan(arMid.estimate);
    expect(arMid.estimate).toBeLessThan(arMid.ciUpper);
  });
});

describe('ROC regressions (CLIN-BUG-02, 03, 11)', () => {
  it('CLIN-BUG-02: hanleyMcNeilSE preserves directional invariance SE(1 - AUC) === SE(AUC) for AUC < 0.5', () => {
    // UCI Cleveland grade-4 thalach: nControl=164, nCase=13, AUC=0.2584428
    const seBelow = hanleyMcNeilSE(0.2584428, 164, 13);
    const seAbove = hanleyMcNeilSE(1 - 0.2584428, 164, 13);
    expect(seBelow).toBeCloseTo(seAbove, 15);
    expect(seBelow).toBeCloseTo(0.080934, 5);

    // ILPD ag_ratio: nControl=165, nCase=414, AUC=0.3800
    expect(hanleyMcNeilSE(0.38, 165, 414)).toBeCloseTo(hanleyMcNeilSE(0.62, 165, 414), 15);

    // computeRocCurve higher_is_positive vs lower_is_positive gives identical Hanley-McNeil SE
    const ctrl = [10, 12, 14, 15, 16, 17, 18, 19, 20, 22, 24, 25];
    const cases = [5, 7, 11, 13];
    const rHi = computeRocCurve(ctrl, cases, { seMethod: 'hanley_mcneil', direction: 'higher_is_positive' });
    const rLo = computeRocCurve(ctrl, cases, { seMethod: 'hanley_mcneil', direction: 'lower_is_positive' });
    expect(rHi.auc).toBeLessThan(0.5);
    expect(rHi.auc + rLo.auc).toBeCloseTo(1, 14);
    expect(rHi.se).toBeCloseTo(rLo.se, 14);
  });

  it('CLIN-BUG-03: computeDeLongComponents returns NaN variance/SE when m < 2 or n < 2 (matching R pROC)', () => {
    // survival::pbc stage==1 style: m = 1 case, n = 19 controls
    const controls = [40, 42, 44, 45, 47, 48, 50, 51, 52, 54, 55, 56, 58, 60, 62, 63, 65, 68, 70];
    const singleCase = [57];
    const dl1 = computeDeLongComponents(controls, singleCase);
    expect(dl1.auc).toBeCloseTo(12 / 19, 14);
    expect(Number.isNaN(dl1.variance)).toBe(true);
    expect(Number.isNaN(dl1.se)).toBe(true);

    // Symmetric n = 1 control, m = 5 cases
    const dl2 = computeDeLongComponents([50], [40, 45, 55, 60, 65]);
    expect(dl2.auc).toBeCloseTo(3 / 5, 14);
    expect(Number.isNaN(dl2.variance)).toBe(true);
    expect(Number.isNaN(dl2.se)).toBe(true);

    // computeRocCurve propagates NaN SE & CI for DeLong, while Hanley-McNeil remains finite
    const rocDl = computeRocCurve(controls, singleCase, { seMethod: 'delong' });
    expect(Number.isNaN(rocDl.se)).toBe(true);
    expect(Number.isNaN(rocDl.ciLower)).toBe(true);
    expect(Number.isNaN(rocDl.ciUpper)).toBe(true);
    expect(Number.isFinite(rocDl.pValue)).toBe(true);

    const rocHm = computeRocCurve(controls, singleCase, { seMethod: 'hanley_mcneil' });
    expect(Number.isFinite(rocHm.se)).toBe(true);

    // Paired & unpaired DeLong comparisons propagate NaN cleanly on m=1
    const labels = [...new Array(19).fill(0), 1];
    const paired = compareRocCurvesDeLongPaired(labels, [...controls, 57], [...controls, 55]);
    expect(Number.isNaN(paired.seDiff)).toBe(true);
    expect(Number.isNaN(paired.pValue)).toBe(true);

    const unpaired = compareRocCurvesDeLongUnpaired(controls, singleCase, controls, [55, 60]);
    expect(Number.isNaN(unpaired.seDiff)).toBe(true);
    expect(Number.isNaN(unpaired.pValue)).toBe(true);
  });

  it('CLIN-BUG-11: Youden J optimalCutoff includes +-Infinity for strictly sub-chance markers and stays in-grid on all-tied data', () => {
    // Strictly sub-chance marker (AUC = 0, every finite threshold has J < 0, like pROC::aSAH gos6)
    const subChance = computeRocCurve([4, 5, 5, 5], [1, 1, 2, 2], {
      direction: 'higher_is_positive',
    });
    expect(subChance.auc).toBe(0);
    expect(subChance.optimalCutoff.youdenJ).toBe(0);
    expect(subChance.points.some((pt) => pt.threshold === subChance.optimalCutoff.threshold)).toBe(true);

    // All-tied marker (like UCI mammographic density == 3)
    const allTied = computeRocCurve([3, 3, 3, 3, 3], [3, 3, 3, 3], {
      direction: 'higher_is_positive',
    });
    expect(allTied.auc).toBe(0.5);
    expect(allTied.optimalCutoff.youdenJ).toBe(0);
    expect(allTied.points.some((pt) => pt.threshold === allTied.optimalCutoff.threshold)).toBe(true);

    // Normal above-chance marker still picks finite optimal threshold
    const normal = computeRocCurve([1, 2, 3, 4], [5, 6, 7, 8]);
    expect(Number.isFinite(normal.optimalCutoff.threshold)).toBe(true);
    expect(normal.optimalCutoff.youdenJ).toBe(1);
  });

  it('Paired DeLong comparison computes difference-vector variance without catastrophic cancellation (exact seDiff=0 on identical curves)', () => {
    // Non-trivial continuous marker with ties (reproduces aSAH s100b vs s100b identical-curve cancellation)
    const labels = [
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    ];
    const scores = [
      0.04, 0.07, 0.08, 0.09, 0.11, 0.12, 0.12, 0.15, 0.18, 0.21, 0.24, 0.28, 0.31, 0.45, 0.52,
      0.11, 0.16, 0.22, 0.29, 0.35, 0.41, 0.48, 0.55, 0.63, 0.72, 0.89, 1.15,
    ];

    const identical = compareRocCurvesDeLongPaired(labels, scores, scores);
    expect(identical.aucDiff).toBe(0);
    expect(identical.seDiff).toBe(0);
    expect(identical.z).toBe(0);
    expect(identical.pValue).toBe(1);

    // Strictly monotone rescaling also yields exact seDiff = 0
    const scaled = compareRocCurvesDeLongPaired(labels, scores, scores.map((v) => v * 3.7 + 10));
    expect(scaled.aucDiff).toBe(0);
    expect(scaled.seDiff).toBe(0);
    expect(scaled.z).toBe(0);
    expect(scaled.pValue).toBe(1);
  });
});

describe('Survival regressions (CLIN-BUG-06, 12, 13)', () => {
  const arm1 = { id: 'a1', name: 'Arm 1', times: [1, 2, 3, 4, 5, 6, 8, 10], status: [1, 1, 1, 0, 1, 1, 1, 0] };
  const arm2 = { id: 'a2', name: 'Arm 2', times: [2, 4, 6, 8, 10, 12, 14, 16], status: [1, 0, 1, 1, 0, 1, 1, 0] };
  const arm3 = { id: 'a3', name: 'Arm 3', times: [5, 7, 9, 12, 15, 18, 21, 24], status: [0, 1, 0, 1, 0, 1, 0, 0] };

  it('keeps subjects censored at an event time in that risk set, even for unsorted arms', () => {
    const a = { id: 'a', name: 'A', times: [3, 1, 2, 1], status: [1, 1, 0, 0] };
    const b = { id: 'b', name: 'B', times: [2, 1, 4], status: [1, 0, 1] };
    // One event at each time, with risk sets (4,3), (2,2), (1,1), (0,1).
    const cmp = compareSurvivalCurves([a, b]);
    expect(cmp.observed).toEqual([2, 2]);
    expect(cmp.expected[0]).toBeCloseTo(11 / 7, 14);
    expect(cmp.expected[1]).toBeCloseTo(17 / 7, 14);
    expect(cmp.chi2).toBeCloseTo(18 / 73, 14);
    const hr = survivalHazardRatios(a, b);
    expect(hr.mantelHaenszel.hr).toBeCloseTo(Math.exp(42 / 73), 14);
    expect(hr.logRank.hr).toBeCloseTo(17 / 11, 14);
  });

  it('handles 25,000 distinct event times without rescanning both arms for every time', () => {
    const n = 25_000;
    const times = Float64Array.from({ length: n }, (_, i) => n - i);
    const status = new Uint8Array(n).fill(1);
    const a = { id: 'a', name: 'A', times, status };
    const b = { id: 'b', name: 'B', times, status };
    const start = performance.now();
    const cmp = compareSurvivalCurves([a, b]);
    const hr = survivalHazardRatios(a, b);
    const elapsed = performance.now() - start;
    expect(cmp.expected).toEqual([n, n]);
    expect(cmp.chi2).toBe(0);
    expect(hr.logRank.hr).toBe(1);
    expect(hr.mantelHaenszel.hr).toBe(1);
    expect(elapsed).toBeLessThan(2_000);
  });

  it('CLIN-BUG-06: log_rank_trend validates scores.length === K consistently for both < K and > K', () => {
    const shortScores = compareSurvivalCurves([arm1, arm2, arm3], {
      test: 'log_rank_trend',
      scores: [1, 2],
    });
    expect(Number.isNaN(shortScores.chi2)).toBe(true);
    expect(Number.isNaN(shortScores.pValue)).toBe(true);
    expect(shortScores.significant).toBe(false);

    const longScores = compareSurvivalCurves([arm1, arm2, arm3], {
      test: 'log_rank_trend',
      scores: [1, 2, 3, 99],
    });
    expect(Number.isNaN(longScores.chi2)).toBe(true);
    expect(Number.isNaN(longScores.pValue)).toBe(true);

    const nanScores = compareSurvivalCurves([arm1, arm2, arm3], {
      test: 'log_rank_trend',
      scores: [1, NaN, 3],
    });
    expect(Number.isNaN(nanScores.chi2)).toBe(true);
    expect(Number.isNaN(nanScores.pValue)).toBe(true);
  });

  it('CLIN-BUG-12: log_rank_trend returns exact chi2=0, pValue=1 with zero 0/0 roundoff for constant scores', () => {
    // 10-arm scenario similar to flchain deciles where float64 cancellation previously leaked chi2 ~ 8e-12
    const arms10 = Array.from({ length: 10 }, (_, g) => ({
      id: `d${g + 1}`,
      name: `Decile ${g + 1}`,
      times: Array.from({ length: 30 }, (_, i) => (i + 1) * (1 + g * 0.15)),
      status: Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? 0 : 1)),
    }));
    const constRes = compareSurvivalCurves(arms10, {
      test: 'log_rank_trend',
      scores: Array(10).fill(5),
    });
    expect(constRes.chi2).toBe(0);
    expect(constRes.pValue).toBe(1);
    expect(constRes.significant).toBe(false);
  });

  it('CLIN-BUG-13: runSurvivalAnalysis accepts optional trendScores and forwards them to log_rank_trend', () => {
    const customScores = [0, 1, 10];
    const direct = compareSurvivalCurves([arm1, arm2, arm3], {
      test: 'log_rank_trend',
      scores: customScores,
    });
    const defaultTrend = compareSurvivalCurves([arm1, arm2, arm3], {
      test: 'log_rank_trend',
    });
    const highLevel = runSurvivalAnalysis([arm1, arm2, arm3], {
      comparisonTest: 'log_rank_trend',
      trendScores: customScores,
    });

    expect(highLevel.comparison).toBeDefined();
    expect(highLevel.comparison!.chi2).toBeCloseTo(direct.chi2, 14);
    expect(highLevel.comparison!.pValue).toBeCloseTo(direct.pValue, 14);
    expect(Math.abs(highLevel.comparison!.chi2 - defaultTrend.chi2)).toBeGreaterThan(1e-3);
  });
});

describe('Multivariate regressions (CLIN-BUG-05, 14, 15, INTEROP-15)', () => {
  /** Exact O(N^2) brute-force oracle for Kendall's tau-b and leave-one-out jackknife SE. */
  function bruteForceKendallTauB(x: number[], y: number[]): { tau: number; jackSe: number } {
    const computeTau = (xs: number[], ys: number[]): number => {
      const n = xs.length;
      let c = 0;
      let d = 0;
      let tx = 0;
      let ty = 0;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const dx = xs[i]! - xs[j]!;
          const dy = ys[i]! - ys[j]!;
          if (dx === 0) tx++;
          if (dy === 0) ty++;
          if (dx * dy > 0) c++;
          else if (dx * dy < 0) d++;
        }
      }
      const n0 = (n * (n - 1)) / 2;
      return (c - d) / Math.sqrt((n0 - tx) * (n0 - ty));
    };

    const n = x.length;
    const tau = computeTau(x, y);
    const jTaus = new Float64Array(n);
    let mean = 0;
    for (let leave = 0; leave < n; leave++) {
      const sx: number[] = [];
      const sy: number[] = [];
      for (let i = 0; i < n; i++) {
        if (i !== leave) {
          sx.push(x[i]!);
          sy.push(y[i]!);
        }
      }
      jTaus[leave] = computeTau(sx, sy);
      mean += jTaus[leave]!;
    }
    mean /= n;
    let ss = 0;
    for (let i = 0; i < n; i++) ss += (jTaus[i]! - mean) ** 2;
    return { tau, jackSe: Math.sqrt(((n - 1) / n) * ss) };
  }

  it('CLIN-BUG-05 & INTEROP-15: O(N log N) kendallTauB matches exact O(N^2) tau-b and non-null jackknife CI to 1e-13 across ties & strong correlation', () => {
    // Strongly correlated tied data (analogous to MASS::crabs CL vs CW, tau ~ 0.945)
    let state = 1234567;
    const rand = (): number => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 4294967296;
    };
    const n = 80;
    const x: number[] = [];
    const y: number[] = [];
    for (let i = 0; i < n; i++) {
      // Introduce both unique values and realistic measurement ties
      const base = Math.round((10 + i * 0.4 + (rand() - 0.5) * 2) * 2) / 2;
      x.push(base);
      y.push(Math.round((base * 1.15 + (rand() - 0.5) * 1.2) * 2) / 2);
    }

    const res = kendallTauB(x, y, 0.05);
    const oracle = bruteForceKendallTauB(x, y);
    const z95 = 1.959963984540054;

    expect(res.r).toBeCloseTo(oracle.tau, 14);
    expect(res.ciLower).toBeCloseTo(Math.max(-1, oracle.tau - z95 * oracle.jackSe), 12);
    expect(res.ciUpper).toBeCloseTo(Math.min(1, oracle.tau + z95 * oracle.jackSe), 12);

    // Identical columns with heavy ties (like mtcars::cyl): CI must collapse cleanly to [1, 1]
    const cyl = [6, 6, 4, 6, 8, 6, 8, 4, 4, 6, 6, 8, 8, 8, 8, 8, 8, 4, 4, 4, 4, 8, 8, 8, 8, 4, 4, 4, 8, 6, 8, 4];
    const ident = kendallTauB(cyl, cyl, 0.05);
    expect(ident.r).toBeCloseTo(1, 14);
    expect(ident.ciLower).toBeCloseTo(1, 14);
    expect(ident.ciUpper).toBeCloseTo(1, 14);

    // Perfectly negated columns with ties: CI collapses cleanly to [-1, -1]
    const neg = kendallTauB(cyl, cyl.map((v) => -v), 0.05);
    expect(neg.r).toBeCloseTo(-1, 14);
    expect(neg.ciLower).toBeCloseTo(-1, 14);
    expect(neg.ciUpper).toBeCloseTo(-1, 14);

    // Heavy joint ties (both x and y tied at same pairs)
    const hx = [1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4];
    const hy = [2, 2, 1, 2, 3, 3, 3, 2, 4, 4, 4, 3];
    const hRes = kendallTauB(hx, hy, 0.05);
    const hOracle = bruteForceKendallTauB(hx, hy);
    expect(hRes.r).toBeCloseTo(hOracle.tau, 14);
    expect(hRes.ciLower).toBeCloseTo(Math.max(-1, hOracle.tau - z95 * hOracle.jackSe), 12);
    expect(hRes.ciUpper).toBeCloseTo(Math.min(1, hOracle.tau + z95 * hOracle.jackSe), 12);

    // Leave-one-out collapse fallback (x = [0, 0, 0, 1], y = [0, 0, 0, 1])
    const edge = kendallTauB([0, 0, 0, 1], [0, 0, 0, 1], 0.05);
    expect(edge.r).toBeCloseTo(1, 14);
    expect(edge.ciLower).toBeCloseTo(1, 14);
    expect(edge.ciUpper).toBeCloseTo(1, 14);
  });

  it('INTEROP-15: kendallTauB runs N=15,000 in < 100ms via O(N log N) algorithm', () => {
    const N = 15_000;
    const x = new Float64Array(N);
    const y = new Float64Array(N);
    let s = 42;
    for (let i = 0; i < N; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const u = (s >>> 0) / 4294967296;
      s = (s * 1664525 + 1013904223) >>> 0;
      const v = (s >>> 0) / 4294967296;
      // Realistic discretized measurements with ties (like diamonds carat/price)
      x[i] = Math.round(u * 500) / 100;
      y[i] = Math.round((0.85 * u + 0.15 * v) * 10_000);
    }

    const t0 = performance.now();
    const res = kendallTauB(x, y, 0.05);
    const elapsedMs = performance.now() - t0;

    expect(res.n).toBe(N);
    expect(res.r).toBeGreaterThan(0.75);
    expect(res.r).toBeLessThan(0.95);
    expect(res.ciUpper - res.ciLower).toBeLessThan(0.02);
    expect(res.ciLower).toBeLessThan(res.r);
    expect(res.r).toBeLessThan(res.ciUpper);
    expect(elapsedMs).toBeLessThan(100);
  });

  it('CLIN-BUG-14 & CLIN-BUG-15: correlationMatrix returns null diagonal for constant columns and nValid < 3 in r/p/q matrices', () => {
    // Constant column (like MASS::fgl type=='Tabl' K/Ba/Fe = 0) + sparse column with nValid = 2 (airquality slice)
    const vars = [
      { id: 'constCol', name: 'Const', values: [0, 0, 0, 0, 0, 0] },
      { id: 'sparse2', name: 'Sparse2', values: [10, 20, null, null, null, null] },
      { id: 'normal', name: 'Normal', values: [1, 2, 3, 4, 5, 6] },
    ];

    for (const method of ['pearson', 'spearman', 'kendall'] as const) {
      const cm = correlationMatrix(vars, { method, fdrAdjust: true });

      // Constant column: diagonal must be null in rMatrix, pMatrix, qMatrix (matching pearsonCorrelation(x,x) -> NaN)
      const direct = pearsonCorrelation(vars[0]!.values, vars[0]!.values);
      expect(Number.isNaN(direct.r)).toBe(true);
      expect(cm.rMatrix[0]![0]).toBeNull();
      expect(cm.pMatrix[0]![0]).toBeNull();
      expect(cm.qMatrix![0]![0]).toBeNull();

      // Sparse nValid = 2 column: rMatrix[1][1] = 1, pMatrix[1][1] = null, qMatrix[1][1] = null
      expect(cm.nMatrix[1]![1]).toBe(2);
      expect(cm.rMatrix[1]![1]).toBe(1);
      expect(cm.pMatrix[1]![1]).toBeNull();
      expect(cm.qMatrix![1]![1]).toBeNull();

      // Normal varying column with nValid >= 3: r = 1, p = 0, q = 0
      expect(cm.nMatrix[2]![2]).toBe(6);
      expect(cm.rMatrix[2]![2]).toBe(1);
      expect(cm.pMatrix[2]![2]).toBe(0);
      expect(cm.qMatrix![2]![2]).toBe(0);
    }
  });
});
