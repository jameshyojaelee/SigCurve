import { describe, expect, it } from 'vitest';
import {
  andersonDarling,
  bartlettTest,
  brownForsytheTest,
  compareRocCurvesDeLongPaired,
  compareRocCurvesDeLongUnpaired,
  compareSurvivalCurves,
  computeRocCurve,
  dagostinoPearson,
  hanleyMcNeilSE,
  kaplanMeier,
  leveneTest,
  lognormalityComparison,
  runAssumptionsAnalysis,
  runRocAnalysis,
  shapiroWilk,
  wilsonCI,
} from '../src/index.js';

describe('Loop 11 @sigcurve/stat-core Scientific & Numerical Hardening', () => {
  it('P0-SC-11-1: log_rank_trend is strictly shift- and scale-invariant across picomolar, nanomolar, and extreme finite dose scores', () => {
    const arms = [
      { id: 'ctrl', name: 'Ctrl', times: [1, 2, 3, 4, 5, 6, 7, 8], status: [1, 1, 1, 1, 1, 1, 1, 1] },
      { id: 'low', name: 'Low', times: [4, 5, 6, 7, 8, 9, 10, 11], status: [1, 1, 1, 1, 1, 1, 1, 1] },
      { id: 'high', name: 'High', times: [10, 12, 14, 16, 18, 20, 22, 24], status: [1, 1, 1, 1, 1, 1, 1, 1] },
    ];

    const ref = compareSurvivalCurves(arms, { test: 'log_rank_trend', scores: [0, 1, 2] });
    expect(ref.chi2).toBeCloseTo(24.2870116, 5);
    expect(ref.pValue).toBeCloseTo(8.2997e-7, 10);
    expect(ref.significant).toBe(true);
    expect(ref.stars).toBe('****');

    for (const k of [1e-18, 1e-12, 1e-9, 1, 1e9, 1e160]) {
      const scaled = compareSurvivalCurves(arms, {
        test: 'log_rank_trend',
        scores: [0, k, 2 * k],
      });
      expect(Math.abs(scaled.chi2 - ref.chi2)).toBeLessThan(1e-12);
      expect(Math.abs(scaled.pValue - ref.pValue)).toBeLessThan(1e-12);
      expect(scaled.significant).toBe(true);
      expect(scaled.stars).toBe('****');
    }

    // Combined affine transformation k * scores + b
    const affine = compareSurvivalCurves(arms, {
      test: 'log_rank_trend',
      scores: [10 + 0, 10 + 1e-9, 10 + 2e-9],
    });
    expect(Math.abs(affine.chi2 - ref.chi2)).toBeLessThan(1e-6);
    expect(affine.significant).toBe(true);

    // Extreme finite span where maxS - minS overflows IEEE 754 (> 1.79e308)
    const extremeSpan = compareSurvivalCurves(arms, {
      test: 'log_rank_trend',
      scores: [-1e308, 0, 1e308],
    });
    expect(Math.abs(extremeSpan.chi2 - ref.chi2)).toBeLessThan(1e-12);
    expect(extremeSpan.significant).toBe(true);
  });

  it('P1-SC-11-4: runRocAnalysis pairedComparison performs listwise deletion BEFORE direction="auto", exposes paired flag, and throws on unequal lengths', () => {
    const m1 = {
      id: 'm1',
      name: 'Marker 1',
      controls: [100, 100, 100, 100, 1, 2, 3],
      cases: [4, 5, 6, 7],
    };
    const m2 = {
      id: 'm2',
      name: 'Marker 2',
      controls: [Number.NaN, Number.NaN, Number.NaN, Number.NaN, 1, 2, 3],
      cases: [4, 5, 6, 7],
    };

    const res = runRocAnalysis([m1, m2], {
      pairedComparison: true,
      direction: 'auto',
    });
    expect(res.comparison).toBeDefined();
    expect(res.comparison!.paired).toBe(true);
    expect(res.comparison!.aucDiff).toBe(0);
    expect(res.comparison!.seDiff).toBe(0);
    expect(res.comparison!.z).toBe(0);
    expect(res.comparison!.pValue).toBe(1);
    expect(res.comparison!.significant).toBe(false);
    expect(res.comparison!.stars).toBe('ns');

    // Unpaired comparison explicitly reports paired: false
    const unpaired = runRocAnalysis(
      [
        { id: 'a', name: 'A', controls: [1, 2, 3, 4], cases: [5, 6, 7] },
        { id: 'b', name: 'B', controls: [1, 2, 3], cases: [5, 6, 7, 8] },
      ],
      { pairedComparison: false },
    );
    expect(unpaired.comparison!.paired).toBe(false);

    // Unequal lengths with pairedComparison: true MUST throw RangeError instead of silently downgrading
    expect(() =>
      runRocAnalysis(
        [
          { id: 'a', name: 'A', controls: [1, 2, 3, 4], cases: [5, 6, 7] },
          { id: 'b', name: 'B', controls: [1, 2, 3], cases: [5, 6, 7] },
        ],
        { pairedComparison: true },
      ),
    ).toThrow(RangeError);
  });

  it('P1-SC-11-5 & P2-SC-11-9: ROC midpoints avoid overflow, alpha/bounds are validated, and zero-variance seDiff refuses p=0', () => {
    // Large finite scores (~1e308) must not overflow midpoints to Infinity
    const bigRoc = computeRocCurve([1e308, 1.1e308], [1.2e308, 1.3e308]);
    expect(bigRoc.auc).toBe(1);
    expect(Number.isFinite(bigRoc.optimalCutoff.threshold)).toBe(true);
    expect(bigRoc.optimalCutoff.threshold).toBeCloseTo(1.15e308, -300);
    expect(bigRoc.optimalCutoff.sensitivity).toBe(1);
    expect(bigRoc.optimalCutoff.specificity).toBe(1);
    expect(bigRoc.optimalCutoff.youdenJ).toBe(1);
    const interiorPoints = bigRoc.points.slice(1, -1);
    expect(interiorPoints.every((pt) => Number.isFinite(pt.threshold))).toBe(true);

    // alpha validation across all ROC & Wilson entry points
    for (const badAlpha of [-0.1, 0, 1, 1.5, Number.NaN, Infinity]) {
      expect(() => wilsonCI(5, 10, badAlpha)).toThrow(RangeError);
      expect(() => computeRocCurve([1, 2], [3, 4], { alpha: badAlpha })).toThrow(RangeError);
      expect(() =>
        compareRocCurvesDeLongPaired([0, 0, 1, 1], [1, 2, 3, 4], [1, 2, 3, 5], badAlpha),
      ).toThrow(RangeError);
      expect(() =>
        compareRocCurvesDeLongUnpaired([1, 2], [3, 4], [1, 2], [3, 5], badAlpha),
      ).toThrow(RangeError);
      expect(() =>
        runRocAnalysis([{ id: 'a', name: 'A', controls: [1, 2], cases: [3, 4] }], { alpha: badAlpha }),
      ).toThrow(RangeError);
    }

    // wilsonCI & hanleyMcNeilSE domain bounds
    expect(Number.isNaN(wilsonCI(12, 10, 0.05).proportion)).toBe(true);
    expect(Number.isNaN(wilsonCI(-1, 10, 0.05).proportion)).toBe(true);
    expect(Number.isNaN(hanleyMcNeilSE(1.5, 10, 10))).toBe(true);
    expect(Number.isNaN(hanleyMcNeilSE(-0.2, 10, 10))).toBe(true);

    // P2-SC-11-9: Degenerate seDiff === 0 with aucDiff !== 0 refuses fabricating p = 0 ****
    const degPaired = compareRocCurvesDeLongPaired(
      [0, 0, 1, 1],
      [1, 2, 10, 11],
      [5, 5, 5, 5],
    );
    expect(degPaired.aucDiff).toBeCloseTo(0.5, 12);
    expect(degPaired.seDiff).toBe(0);
    expect(Number.isNaN(degPaired.z)).toBe(true);
    expect(Number.isNaN(degPaired.pValue)).toBe(true);
    expect(degPaired.significant).toBe(false);
    expect(degPaired.stars).toBe('ns');

    const degUnpaired = compareRocCurvesDeLongUnpaired([1, 2], [10, 11], [5, 5], [5, 5]);
    expect(degUnpaired.seDiff).toBe(0);
    expect(Number.isNaN(degUnpaired.z)).toBe(true);
    expect(Number.isNaN(degUnpaired.pValue)).toBe(true);
    expect(degUnpaired.significant).toBe(false);
    expect(degUnpaired.stars).toBe('ns');
  });

  it('P1-SC-11-6 & P2-SC-11-9: normality tests reject zero-variance & n<8 AD, lognormalityComparison scales to 1e200, and alpha is validated', () => {
    const constant10 = Array.from({ length: 10 }, () => 5);
    const sw = shapiroWilk(constant10);
    expect(Number.isNaN(sw.w)).toBe(true);
    expect(Number.isNaN(sw.pValue)).toBe(true);
    expect(sw.passed).toBe(false);

    const dp = dagostinoPearson(constant10);
    expect(Number.isNaN(dp.k2)).toBe(true);
    expect(Number.isNaN(dp.zSkew)).toBe(true);
    expect(Number.isNaN(dp.zKurt)).toBe(true);
    expect(Number.isNaN(dp.pValue)).toBe(true);
    expect(dp.passed).toBe(false);

    const ad = andersonDarling(constant10);
    expect(Number.isNaN(ad.a2)).toBe(true);
    expect(Number.isNaN(ad.a2Star)).toBe(true);
    expect(Number.isNaN(ad.pValue)).toBe(true);
    expect(ad.passed).toBe(false);

    // Small-sample Anderson-Darling (n < 8) returns NaN / passed: false (matching R nortest::ad.test)
    const adSmall = andersonDarling([1, 2, 3, 4, 5, 6, 7]);
    expect(Number.isNaN(adSmall.a2)).toBe(true);
    expect(Number.isNaN(adSmall.pValue)).toBe(true);
    expect(adSmall.passed).toBe(false);

    // lognormalityComparison is overflow-free and scale-invariant at 1e200 and 1e-200
    const baseData = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
    const baseLn = lognormalityComparison(baseData)!;
    expect(baseLn.preferred).toBe('indeterminate');

    const hugeLn = lognormalityComparison(baseData.map((v) => v * 1e200))!;
    expect(hugeLn).toBeDefined();
    expect(Number.isFinite(hugeLn.aiccNormal)).toBe(true);
    expect(Number.isFinite(hugeLn.aiccLognormal)).toBe(true);
    expect(Number.isFinite(hugeLn.deltaAicc)).toBe(true);
    expect(hugeLn.deltaAicc).toBeCloseTo(baseLn.deltaAicc, 10);
    expect(hugeLn.preferred).toBe(baseLn.preferred);

    const tinyLn = lognormalityComparison(baseData.map((v) => v * 1e-200))!;
    expect(tinyLn).toBeDefined();
    expect(tinyLn.deltaAicc).toBeCloseTo(baseLn.deltaAicc, 10);
    expect(tinyLn.preferred).toBe(baseLn.preferred);

    // alpha validation across all assumptions functions
    for (const badAlpha of [-1, 0, 1, Number.NaN, Infinity]) {
      expect(() => shapiroWilk(baseData, badAlpha)).toThrow(RangeError);
      expect(() => dagostinoPearson(baseData, badAlpha)).toThrow(RangeError);
      expect(() => andersonDarling(baseData, badAlpha)).toThrow(RangeError);
      expect(() => leveneTest([baseData, baseData], 'mean', badAlpha)).toThrow(RangeError);
      expect(() => brownForsytheTest([baseData, baseData], badAlpha)).toThrow(RangeError);
      expect(() => bartlettTest([baseData, baseData], badAlpha)).toThrow(RangeError);
      expect(() =>
        runAssumptionsAnalysis([{ id: 'g1', name: 'G1', values: baseData }], { alpha: badAlpha }),
      ).toThrow(RangeError);
    }
  });

  it('P1-SC-11-7: kaplanMeier returns null median on censored S(t)=0.5 plateau and throws on mismatched/malformed inputs', () => {
    // S(2) = 0.5 and remaining 2 subjects censored at t = 10 -> median not reached (null, matching R survfit NA)
    const kmPlateau = kaplanMeier([1, 2, 10, 10], [1, 1, 0, 0]);
    expect(kmPlateau.medianSurvival).toBeNull();

    // When S(t) hits 0.5 at t=2 and drops below 0.5 at t=5 -> midpoint 3.5
    const kmDrop = kaplanMeier([1, 2, 3, 5], [1, 1, 0, 1]);
    expect(kmDrop.medianSurvival).toBeCloseTo(3.5, 12);

    // Mismatched lengths, negative times, and invalid status values throw RangeError
    expect(() => kaplanMeier([1, 2, 3, 4], [1, 1, 0])).toThrow(RangeError);
    expect(() => kaplanMeier([-5, 1, 2, 3], [1, 1, 0, 0])).toThrow(RangeError);
    expect(() => kaplanMeier([1, 2, 3], [1, 2, 0])).toThrow(RangeError);
    expect(() => kaplanMeier([Infinity, 2], [1, 0])).toThrow(RangeError);
  });
});
