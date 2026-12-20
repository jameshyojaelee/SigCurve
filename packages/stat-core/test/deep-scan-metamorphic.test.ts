/**
 * Deep-Scan Probe 3: Metamorphic Invariance, Symmetry & Edge-Case Regression Suite.
 *
 * Covers all 15 verified Probe 3 defects (C1–C3, H1–H7, M1–M4, L1):
 *  - C1: fisherExact2x2 & fisherExactRxC Infinity/NaN/negative validation (no infinite loop / p=0)
 *  - C2: Constant non-dyadic & high-offset data in rmOneWayAnova, rmTwoWayMixedAnova,
 *        rmTwoWayBothAnova, fitRemlOneWayRM, fitRemlTwoWayRM (F = 0, p = 1, never F = Inf / ****)
 *  - C3: Single-source NaN-safe special functions in nlreg/optimizer.ts & compareModelsFTest(NaN)
 *  - H1: Passing-Bablok posCor='auto' X<->Y swap & y->-y sign-flip symmetry for slopes in (-1, 0)
 *  - H2: D'Agostino-Pearson kurtosis Z-score pole/sign-inversion guard on platykurtic b2 < 5/3
 *  - H3: compareSurvivalCurves(log_rank_trend) shift invariance under scores -> scores + c
 *  - H4: runsTest tied-X replicate grouping for strict row-permutation invariance
 *  - H5: Data-scaled IRLS & 1/X / 1/X^2 prediction weight floors on femtomolar (1e-15) data
 *  - H6: Orthonormal Helmert REML & Nested contrasts for level/row/group permutation invariance
 *  - H7: Strict (0, 1) alpha / confidenceLevel validation across stats & nlreg (no inverted/zero-width CIs)
 *  - M1: NaN handling in sortedCopy, quantile, median, computeRanks
 *  - M2: Contingency validation for negative/NaN/zero-margin counts in woolfOrCI, pearsonChiSquare,
 *        cochranArmitageTrend, baptistaPikeOrCI, relativeRiskCI, attributableRiskCI
 *  - M3: ROUT tie-extension across the 30% candidate boundary in routOutliers & detectCurveOutliersROUT
 *  - M4: Constant-X (sxx === 0) NaN propagation in fitSimpleLinearRegression & compareLinearSlopesAncova
 *  - L1: 6 minor scale/boundary guards (reml atBoundary, survival risk-table tolerance,
 *        descriptive n=1, ttest n=0 df + ratioPairedTTest dropped warning,
 *        interpolateXFromY reversed dataXRange, adjustBenjaminiKriegerYekutieli q validation)
 */

import { describe, expect, it } from 'vitest';
import {
  adjustBenjaminiKriegerYekutieli,
  attributableRiskCI,
  baptistaPikeOrCI,
  buildNumberAtRiskTable,
  cochranArmitageTrend,
  compareLinearSlopesAncova,
  compareModelsFTest,
  compareSurvivalCurves,
  computeDescriptive,
  computeProfileLikelihoodCIs,
  computeRanks,
  correlationMatrix,
  dagostinoPearson,
  detectCurveOutliersROUT,
  fisherExact2x2,
  fisherExactRxC,
  fitGlobalNonlinear,
  fitNonlinear,
  fitRemlOneWayRM,
  fitRemlTwoWayRM,
  fitSimpleLinearRegression,
  grubbsTest,
  interpolateXFromY,
  interpolateYFromX,
  kaplanMeier,
  kendallTauB,
  mannWhitneyU,
  median,
  nestedOneWayAnova,
  oneSampleTTest,
  pairedTTest,
  passingBablokRegression,
  pearsonChiSquare,
  pearsonCorrelation,
  quantile,
  ratioPairedTTest,
  relativeRiskCI,
  rmOneWayAnova,
  rmTwoWayBothAnova,
  rmTwoWayMixedAnova,
  routOutliers,
  runsTest,
  sampleSd,
  sortedCopy,
  spearmanCorrelation,
  studentTTest,
  survivalHazardRatios,
  welchTTest,
  wilcoxonSignedRank,
  woolfOrCI,
} from '../src/index.js';
import {
  fCdf as nlregFCdf,
  fQuantile as nlregFQuantile,
  fSurvival as nlregFSurvival,
  inverseRegularizedBeta as nlregInvBeta,
  normalCdf as nlregNormalCdf,
  studentTQuantile as nlregStudentTQuantile,
} from '../src/nlreg/optimizer.js';

describe('Deep-Scan Probe 3 — Metamorphic Invariance, Symmetry & Edge Cases', () => {
  // =========================================================================
  // C1: Fisher Exact 2x2 & RxC Infinity/NaN/negative validation
  // =========================================================================
  describe('C1: fisherExact2x2 & fisherExactRxC input validation', () => {
    it('throws immediately on Infinity, NaN, and negative counts without hanging or returning p=0', () => {
      expect(() => fisherExact2x2(Infinity, 5, 3, 4)).toThrow();
      expect(() => fisherExact2x2(NaN, 5, 3, 4)).toThrow();
      expect(() => fisherExact2x2(-1, 5, 3, 4)).toThrow();

      expect(() => fisherExactRxC([[Infinity, 5], [3, 4]])).toThrow();
      expect(() => fisherExactRxC([[NaN, 5], [3, 4]])).toThrow();
      expect(() => fisherExactRxC([[-1, 5], [3, 4]])).toThrow();
      expect(() =>
        fisherExactRxC([
          [1, NaN, 2],
          [3, 4, 5],
        ]),
      ).toThrow();
      expect(() =>
        fisherExactRxC([
          [1, Infinity, 2],
          [3, 4, 5],
        ]),
      ).toThrow();
    });
  });

  // =========================================================================
  // C2: Constant non-dyadic & high-offset data in RM-ANOVAs & REML
  // =========================================================================
  describe('C2: Constant non-dyadic and high-offset RM-ANOVA & REML invariance', () => {
    it('returns F = 0, pValue = 1, significant = false on constant non-dyadic data in all 3 RM-ANOVAs', () => {
      for (const c of [0.1, 0.2, 0.3, 0.6, 0.7, 1e12 + 0.3]) {
        // 1-way RM ANOVA
        const mat1 = Array.from({ length: 5 }, () => [c, c, c]);
        const r1 = rmOneWayAnova(mat1);
        expect(r1.omnibus.statistic).toBe(0);
        expect(r1.omnibus.pValue).toBe(1);
        expect(r1.omnibus.significant).toBe(false);
        expect(r1.omnibus.stars).toBe('ns');

        // 2-way Mixed RM ANOVA
        const subjectsMixed = [
          { betweenGroup: 'G1', withinValues: [c, c, c, c, c, c] },
          { betweenGroup: 'G1', withinValues: [c, c, c, c, c, c] },
          { betweenGroup: 'G1', withinValues: [c, c, c, c, c, c] },
          { betweenGroup: 'G2', withinValues: [c, c, c, c, c, c] },
          { betweenGroup: 'G2', withinValues: [c, c, c, c, c, c] },
        ];
        const rMixed = rmTwoWayMixedAnova({
          method: 'rm_row',
          subjects: subjectsMixed,
          betweenLevels: ['G1', 'G2'],
          withinLevels: ['W1', 'W2', 'W3', 'W4', 'W5', 'W6'],
        });
        for (const eff of rMixed.effects) {
          if (eff.f !== undefined) {
            expect(eff.f).toBe(0);
            expect(eff.pValue).toBe(1);
            expect(eff.significant).toBe(false);
            expect(eff.stars).toBe('ns');
          }
        }

        // 2-way Doubly RM ANOVA
        const subjectsBoth = Array.from({ length: 5 }, () => [
          [c, c, c],
          [c, c, c],
          [c, c, c],
        ]);
        const rBoth = rmTwoWayBothAnova({
          subjects: subjectsBoth,
          rowLevels: ['R1', 'R2', 'R3'],
          colLevels: ['C1', 'C2', 'C3'],
        });
        for (const eff of rBoth.effects) {
          if (eff.f !== undefined) {
            expect(eff.f).toBe(0);
            expect(eff.pValue).toBe(1);
            expect(eff.significant).toBe(false);
            expect(eff.stars).toBe('ns');
          }
        }
      }
    });

    it('returns F = 0, pValue = 1, varE = 0 in fitRemlOneWayRM and fitRemlTwoWayRM on constant 1e12 + 0.3', () => {
      const c = 1e12 + 0.3;
      const obs1 = [];
      for (let s = 0; s < 5; s++) {
        for (const cond of ['A', 'B', 'C']) {
          obs1.push({ subject: `S${s}`, condition: cond, y: c });
        }
      }
      const fit1 = fitRemlOneWayRM(obs1, { conditionLevels: ['A', 'B', 'C'] });
      expect(fit1.fixedEffects[0]!.f).toBe(0);
      expect(fit1.fixedEffects[0]!.pValue).toBe(1);
      expect(fit1.fixedEffects[0]!.significant).toBe(false);
      expect(fit1.varianceComponents[1]!.variance).toBe(0);
      expect(fit1.marginalMeans[0]!.estimate).toBeCloseTo(c, 3);

      const obs2 = [];
      for (let s = 0; s < 4; s++) {
        for (const row of ['R1', 'R2']) {
          for (const col of ['C1', 'C2']) {
            obs2.push({ subject: `S${s}`, row, col, y: c });
          }
        }
      }
      const fit2 = fitRemlTwoWayRM(obs2, {
        design: 'two_way_rm_both',
        rowLevels: ['R1', 'R2'],
        colLevels: ['C1', 'C2'],
      });
      for (const fe of fit2.fixedEffects) {
        expect(fe.f).toBe(0);
        expect(fe.pValue).toBe(1);
        expect(fe.significant).toBe(false);
      }
      const resVc = fit2.varianceComponents.find((v) => v.name === 'Residual')!;
      expect(resVc.variance).toBe(0);
    });
  });

  // =========================================================================
  // C3: Authoritative NaN-safe special functions & compareModelsFTest
  // =========================================================================
  describe('C3: NaN propagation in nlreg special functions & compareModelsFTest', () => {
    it('returns NaN across all nlreg distribution/quantile functions on NaN input', () => {
      expect(Number.isNaN(nlregNormalCdf(NaN))).toBe(true);
      expect(Number.isNaN(nlregFCdf(NaN, 2, 8))).toBe(true);
      expect(Number.isNaN(nlregFSurvival(NaN, 2, 8))).toBe(true);
      expect(Number.isNaN(nlregInvBeta(NaN, 2, 3))).toBe(true);
      expect(Number.isNaN(nlregStudentTQuantile(NaN, 6))).toBe(true);
      expect(Number.isNaN(nlregFQuantile(NaN, 1, 6))).toBe(true);
    });

    it('compareModelsFTest returns pValue: NaN and never rejects null when SS is NaN', () => {
      const cmp1 = compareModelsFTest({ ssWeighted: NaN, df: 10 }, { ssWeighted: 5, df: 8 });
      expect(Number.isNaN(cmp1.fStat)).toBe(true);
      expect(Number.isNaN(cmp1.pValue)).toBe(true);
      expect(cmp1.preferredModel).toBe('null');
      expect(cmp1.conclusion).not.toMatch(/Reject simpler model/i);

      const cmp2 = compareModelsFTest({ ssWeighted: 10, df: 10 }, { ssWeighted: NaN, df: 8 });
      expect(Number.isNaN(cmp2.fStat)).toBe(true);
      expect(Number.isNaN(cmp2.pValue)).toBe(true);
      expect(cmp2.preferredModel).toBe('null');
    });
  });

  // =========================================================================
  // H1: Passing-Bablok swap & sign-flip symmetry
  // =========================================================================
  describe('H1: passingBablokRegression posCor="auto" swap & sign-flip symmetry', () => {
    it('restores exact X<->Y swap and y->-y sign-flip symmetry on negative-slope (-1, 0) data', () => {
      const x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
      const y = [10.0, 8.2, 8.5, 6.4, 6.8, 4.9, 5.1, 3.2, 3.6, 1.5, 2.0, 0.2];

      const pbAuto = passingBablokRegression(x, y);
      const pbExplicitNeg = passingBablokRegression(x, y, { posCor: false });
      const pbSwapped = passingBablokRegression(y, x);
      const pbFlippedY = passingBablokRegression(x, y.map((v) => -v));

      expect(pbAuto.slope).toBeCloseTo(pbExplicitNeg.slope, 12);
      expect(pbAuto.slopeCI[0]!).toBeCloseTo(pbExplicitNeg.slopeCI[0]!, 12);
      expect(pbAuto.slopeCI[1]!).toBeCloseTo(pbExplicitNeg.slopeCI[1]!, 12);
      expect(pbAuto.slopeCI[1]!).toBeLessThan(0);

      // Exact swap symmetry: b(y, x) === 1 / b(x, y)
      expect(1 / pbSwapped.slope).toBeCloseTo(pbAuto.slope, 12);
      // Exact sign-flip symmetry: b(x, -y) === -b(x, y)
      expect(-pbFlippedY.slope).toBeCloseTo(pbAuto.slope, 12);

      // Second reproducer from audit (r = -0.9749)
      const x2 = [1, 1.8, 2, 2.8, 3, 3.8, 4, 4.8, 5, 5.8];
      const y2 = [10, 8.3, 8.9, 7.2, 7.8, 6.1, 6.7, 5.0, 5.6, 3.9];
      const pb2 = passingBablokRegression(x2, y2);
      const pb2Swap = passingBablokRegression(y2, x2);
      const pb2Flip = passingBablokRegression(x2, y2.map((v) => -v));
      expect(1 / pb2Swap.slope).toBeCloseTo(pb2.slope, 12);
      expect(-pb2Flip.slope).toBeCloseTo(pb2.slope, 12);
    });

    it('holds swap & sign-flip symmetry across 50 deterministic negative-slope datasets', () => {
      let state = 0x12345678;
      const rand = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296 - 0.5;
      };
      for (let trial = 0; trial < 50; trial++) {
        const slopeTrue = -(0.2 + 0.7 * (trial / 50)); // in (-0.9, -0.2)
        const x = Array.from({ length: 14 }, (_, i) => i + 1 + rand() * 0.4);
        const y = x.map((xi) => 20 + slopeTrue * xi + rand() * 1.2);
        const pb = passingBablokRegression(x, y);
        const pbSwap = passingBablokRegression(y, x);
        const pbFlip = passingBablokRegression(x, y.map((v) => -v));
        expect(1 / pbSwap.slope).toBeCloseTo(pb.slope, 10);
        expect(-pbFlip.slope).toBeCloseTo(pb.slope, 10);
      }
    });
  });

  // =========================================================================
  // H2: D'Agostino-Pearson kurtosis Z-score on platykurtic b2 < 5/3
  // =========================================================================
  describe('H2: dagostinoPearson platykurtic kurtosis Z-score pole guard', () => {
    it('keeps zKurt strictly negative, finite, and monotone across b2 < 5/3 and bimodal samples', () => {
      for (const nHalf of [18, 25, 50, 100]) {
        const bimodal = [
          ...Array.from({ length: nHalf }, () => 0),
          ...Array.from({ length: nHalf }, () => 1),
        ];
        const res = dagostinoPearson(bimodal);
        expect(Number.isFinite(res.zKurt)).toBe(true);
        expect(res.zKurt).toBeLessThan(-10);
        expect(res.passed).toBe(false);
        expect(res.pValue).toBeLessThan(1e-6);
      }

      // Monotone sweep crossing denomK = 0 pole (v = 0.30..0.55 on n = 50)
      const vs = [0.25, 0.32, 0.36, 0.38, 0.40, 0.44, 0.50, 0.60, 0.80, 1.0];
      let prevZ = Infinity;
      for (const v of vs) {
        const arr = [
          ...Array.from({ length: 20 }, () => -1),
          ...Array.from({ length: 20 }, () => 1),
          ...Array.from({ length: 5 }, () => -v),
          ...Array.from({ length: 5 }, () => v),
        ];
        const res = dagostinoPearson(arr);
        expect(Number.isFinite(res.zKurt)).toBe(true);
        expect(res.zKurt).toBeLessThan(0);
        // As v increases toward 1, distribution becomes more bimodal (lower b2), so zKurt must strictly decrease
        expect(res.zKurt).toBeLessThan(prevZ);
        prevZ = res.zKurt;
      }
    });
  });

  // =========================================================================
  // H3: compareSurvivalCurves(log_rank_trend) score shift invariance
  // =========================================================================
  describe('H3: compareSurvivalCurves log_rank_trend score shift invariance', () => {
    it('gives identical chi2 and pValue under large location shifts of trend scores', () => {
      const arms = [
        { id: 'a', name: 'A', times: [1, 2, 3, 4, 5, 6, 7, 8], status: [1, 1, 1, 1, 1, 1, 1, 1] },
        { id: 'b', name: 'B', times: [6, 7, 8, 9, 10, 11, 12, 13], status: [1, 1, 1, 1, 1, 1, 1, 1] },
        { id: 'c', name: 'C', times: [12, 14, 16, 18, 20, 22, 24, 26], status: [1, 1, 1, 1, 1, 1, 1, 1] },
      ];
      const base = compareSurvivalCurves(arms, { test: 'log_rank_trend', scores: [1, 2, 3] });
      const shifted1 = compareSurvivalCurves(arms, {
        test: 'log_rank_trend',
        scores: [1e7 + 1, 1e7 + 2, 1e7 + 3],
      });
      const shifted2 = compareSurvivalCurves(arms, {
        test: 'log_rank_trend',
        scores: [-1e9 + 1, -1e9 + 2, -1e9 + 3],
      });

      expect(base.chi2).toBeGreaterThan(25);
      expect(base.significant).toBe(true);
      expect(shifted1.chi2).toBeCloseTo(base.chi2, 10);
      expect(shifted1.pValue).toBeCloseTo(base.pValue, 12);
      expect(shifted1.significant).toBe(true);
      expect(shifted2.chi2).toBeCloseTo(base.chi2, 8);
      expect(shifted2.pValue).toBeCloseTo(base.pValue, 10);
    });
  });

  // =========================================================================
  // H4: runsTest tied-X row permutation invariance
  // =========================================================================
  describe('H4: runsTest tied-X replicate grouping & permutation invariance', () => {
    it('yields identical runsTest under arbitrary permutations of replicates at identical X', () => {
      const x = [1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4];
      const yA = [3, 3, 1, 1, 3, 3, 5, 5, 7, 7, 5, 5, 7, 7, 9, 9];
      const yB = [3, 1, 3, 1, 5, 3, 5, 3, 7, 5, 7, 5, 9, 7, 9, 7];

      const fitA = fitSimpleLinearRegression(x, yA);
      const fitB = fitSimpleLinearRegression(x, yB);
      expect(fitA.runsTest).toEqual(fitB.runsTest);
      expect(fitA.runsTest.deviationFromModel).toBe(false);

      // Non-zero mean residuals at tied X must also be permutation-invariant
      const x2 = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6];
      const r2A = [1.0, 0.2, 0.8, 0.4, -0.9, -0.1, -0.7, -0.3, 0.5, 0.3, -0.4, -0.2];
      const r2B = [0.2, 1.0, 0.4, 0.8, -0.1, -0.9, -0.3, -0.7, 0.3, 0.5, -0.2, -0.4];
      expect(runsTest(x2, r2A)).toEqual(runsTest(x2, r2B));
    });
  });

  // =========================================================================
  // H5: Scale invariance on femtomolar (1e-15) data for IRLS & 1/X^2 PI
  // =========================================================================
  describe('H5: Data-scaled floors for robust IRLS and 1/X, 1/X^2 prediction intervals', () => {
    it('preserves robust Lorentzian 4PL fit under y * 1e-15 scaling', () => {
      const x = [-9, -8, -7, -6, -5, -4, -3, -2];
      const y = [5.1, 9.8, 24.5, 59.2, 87.4, 96.1, 99.0, 350.0];
      const scale = 1e-15;
      const yScaled = y.map((v) => v * scale);

      const fitBase = fitNonlinear(x, y, 'dose_response_4pl_log_agonist', {
        robustLoss: 'lorentzian',
        routQ: 0.01,
      });
      const fitScaled = fitNonlinear(x, yScaled, 'dose_response_4pl_log_agonist', {
        robustLoss: 'lorentzian',
        routQ: 0.01,
      });

      expect(fitScaled.parameters.LogEC50!).toBeCloseTo(fitBase.parameters.LogEC50!, 3);
      expect(fitScaled.parameters.Top! / scale).toBeCloseTo(fitBase.parameters.Top!, 1);
      expect(fitScaled.parameters.Bottom! / scale).toBeCloseTo(fitBase.parameters.Bottom!, 1);
      expect(fitScaled.robustScale! / scale).toBeCloseTo(fitBase.robustScale!, 2);
    });

    it('preserves 1/X^2 prediction interval width under femtomolar X scaling', () => {
      const xTiny = [1e-15, 3e-15, 1e-14, 3e-14, 1e-13, 3e-13];
      const xUnit = xTiny.map((v) => v * 1e15);
      const y = [10, 25, 50, 75, 90, 96];

      const fitTiny = fitNonlinear(xTiny, y, 'michaelis_menten', { weighting: '1/X^2' });
      const fitUnit = fitNonlinear(xUnit, y, 'michaelis_menten', { weighting: '1/X^2' });

      const pTiny = interpolateYFromX([1e-14], 'michaelis_menten', fitTiny)[0]!;
      const pUnit = interpolateYFromX([10], 'michaelis_menten', fitUnit)[0]!;

      const widthTiny = pTiny.predUpper! - pTiny.predLower!;
      const widthUnit = pUnit.predUpper! - pUnit.predLower!;
      expect(widthTiny).toBeCloseTo(widthUnit, 3);
    });
  });

  // =========================================================================
  // H6: REML & Nested level/row/group permutation invariance (orthonormal Helmert)
  // =========================================================================
  describe('H6: REML & Nested Satterthwaite dfDen and pValue permutation invariance', () => {
    it('gives identical F, dfDen, and pValue in fitRemlOneWayRM across all level permutations', () => {
      const obs: Array<{ subject: string; condition: string; y: number }> = [];
      // Unbalanced bridge design (12 subjects A&B, 3 subjects C, 1 bridge subject A&B&C)
      for (let i = 1; i <= 12; i++) {
        const u = ((i % 5) - 2) * 1.5;
        obs.push({ subject: `AB_${i}`, condition: 'A', y: 10 + u + (i % 3) * 0.2 });
        obs.push({ subject: `AB_${i}`, condition: 'B', y: 12.5 + u - (i % 2) * 0.3 });
      }
      for (let i = 1; i <= 3; i++) {
        const u = (i - 2) * 2.0;
        obs.push({ subject: `C_${i}`, condition: 'C', y: 15.0 + u + i * 0.1 });
      }
      obs.push({ subject: 'S0', condition: 'A', y: 10.1 });
      obs.push({ subject: 'S0', condition: 'B', y: 12.7 });
      obs.push({ subject: 'S0', condition: 'C', y: 15.4 });

      const fABC = fitRemlOneWayRM(obs, { conditionLevels: ['A', 'B', 'C'] });
      const fCAB = fitRemlOneWayRM(obs, { conditionLevels: ['C', 'A', 'B'] });
      const fBCA = fitRemlOneWayRM(obs, { conditionLevels: ['B', 'C', 'A'] });
      const fShuffled = fitRemlOneWayRM([...obs].reverse());

      for (const other of [fCAB, fBCA, fShuffled]) {
        expect(Math.abs(other.fixedEffects[0]!.f - fABC.fixedEffects[0]!.f) / fABC.fixedEffects[0]!.f).toBeLessThan(1e-6);
        expect(other.fixedEffects[0]!.dfDen).toBeCloseTo(fABC.fixedEffects[0]!.dfDen, 6);
        expect(Math.abs(other.fixedEffects[0]!.pValue - fABC.fixedEffects[0]!.pValue) / Math.max(fABC.fixedEffects[0]!.pValue, 1e-300)).toBeLessThan(1e-5);
      }
    });

    it('gives identical F, dfDen, and pValue in fitRemlTwoWayRM across row/col permutations', () => {
      const obs: Array<{ subject: string; row: string; col: string; y: number }> = [];
      const rows = ['R1', 'R2', 'R3'];
      const cols = ['C1', 'C2', 'C3'];
      for (let s = 0; s < 8; s++) {
        for (let r = 0; r < 3; r++) {
          for (let c = 0; c < 3; c++) {
            // Introduce structured unbalanced missingness
            if (s < 3 && r === 2 && c === 2) continue;
            if (s === 7 && r === 0 && c === 1) continue;
            obs.push({
              subject: `S${s}`,
              row: rows[r]!,
              col: cols[c]!,
              y: 10 + s * 0.9 + r * 2.1 + c * 1.4 + r * c * 0.6 + ((s * 7 + r * 3 + c) % 5) * 0.15,
            });
          }
        }
      }

      const fitA = fitRemlTwoWayRM(obs, {
        design: 'two_way_rm_row',
        rowLevels: ['R1', 'R2', 'R3'],
        colLevels: ['C1', 'C2', 'C3'],
      });
      const fitB = fitRemlTwoWayRM([...obs].reverse(), {
        design: 'two_way_rm_row',
        rowLevels: ['R3', 'R1', 'R2'],
        colLevels: ['C2', 'C3', 'C1'],
      });

      for (let i = 0; i < 3; i++) {
        expect(Math.abs(fitB.fixedEffects[i]!.f - fitA.fixedEffects[i]!.f) / Math.max(fitA.fixedEffects[i]!.f, 1)).toBeLessThan(1e-6);
        expect(fitB.fixedEffects[i]!.dfDen).toBeCloseTo(fitA.fixedEffects[i]!.dfDen, 5);
        expect(Math.abs(fitB.fixedEffects[i]!.pValue - fitA.fixedEffects[i]!.pValue) / Math.max(fitA.fixedEffects[i]!.pValue, 1e-300)).toBeLessThan(1e-5);
      }
    });

    it('gives identical F, dfDen, and pValue in nestedOneWayAnova across group reorderings', () => {
      const gA = {
        id: 'A',
        name: 'A',
        replicates: [
          { id: 'a1', name: 'a1', values: [10.1, 10.4, 9.9] },
          { id: 'a2', name: 'a2', values: [11.2, 11.5] },
          { id: 'a3', name: 'a3', values: [9.5, 9.8, 10.0, 9.7] },
        ],
      };
      const gB = {
        id: 'B',
        name: 'B',
        replicates: [
          { id: 'b1', name: 'b1', values: [13.0, 13.4] },
          { id: 'b2', name: 'b2', values: [12.1, 12.5, 12.3] },
        ],
      };
      const gC = {
        id: 'C',
        name: 'C',
        replicates: [
          { id: 'c1', name: 'c1', values: [15.0, 15.2, 15.6, 15.1] },
          { id: 'c2', name: 'c2', values: [16.3, 16.0] },
          { id: 'c3', name: 'c3', values: [14.8, 15.1, 14.9] },
          { id: 'c4', name: 'c4', values: [15.5, 15.9] },
        ],
      };

      const nABC = nestedOneWayAnova([gA, gB, gC]);
      const nCAB = nestedOneWayAnova([gC, gA, gB]);
      const nBCA = nestedOneWayAnova([gB, gC, gA]);

      for (const other of [nCAB, nBCA]) {
        expect(Math.abs(other.fixedEffect.statistic - nABC.fixedEffect.statistic) / nABC.fixedEffect.statistic).toBeLessThan(1e-6);
        expect(other.fixedEffect.dfDen).toBeCloseTo(nABC.fixedEffect.dfDen, 6);
        expect(Math.abs(other.fixedEffect.pValue - nABC.fixedEffect.pValue) / Math.max(nABC.fixedEffect.pValue, 1e-300)).toBeLessThan(1e-5);
      }
    });
  });

  // =========================================================================
  // H7: alpha & confidenceLevel (0, 1) validation everywhere
  // =========================================================================
  describe('H7: alpha and confidenceLevel strict (0, 1) validation', () => {
    it('rejects <= 0, >= 1, and NaN confidenceLevel/alpha across stats & nlreg', () => {
      const badLevels = [0, 1, -0.1, 1.5, NaN, Infinity, -Infinity];
      const xLin = [1, 2, 3, 4, 5];
      const yLin = [2.1, 3.9, 6.2, 7.8, 10.1];
      const validFit = fitNonlinear(xLin, yLin, 'simple_linear');

      for (const bad of badLevels) {
        // NLReg & Profile CI
        expect(() =>
          computeProfileLikelihoodCIs(xLin, yLin, 'simple_linear', validFit, {
            confidenceLevel: bad,
          }),
        ).toThrow(RangeError);
        expect(() =>
          fitNonlinear(xLin, yLin, 'simple_linear', { confidenceLevel: bad }),
        ).toThrow(RangeError);
        expect(() =>
          fitGlobalNonlinear([{ id: 'd1', x: xLin, y: yLin }], 'simple_linear', {
            sharedParameters: ['Slope'],
            confidenceLevel: bad,
          }),
        ).toThrow(RangeError);
        expect(() => fitSimpleLinearRegression(xLin, yLin, bad)).toThrow(RangeError);
        expect(() =>
          compareModelsFTest({ ssWeighted: 10, df: 5 }, { ssWeighted: 5, df: 3 }, bad),
        ).toThrow(RangeError);
        expect(() =>
          compareLinearSlopesAncova(
            [
              { id: 'a', x: xLin, y: yLin },
              { id: 'b', x: xLin, y: yLin.map((v) => v + 2) },
            ],
            bad,
          ),
        ).toThrow(RangeError);
        expect(() =>
          interpolateYFromX([2.5], 'simple_linear', validFit, [1, 5], bad),
        ).toThrow(RangeError);
        expect(() =>
          interpolateXFromY([5], 'simple_linear', validFit, [1, 5], bad),
        ).toThrow(RangeError);

        // Stats
        expect(() => computeDescriptive([1, 2, 3, 4, 5], { alpha: bad })).toThrow(RangeError);
        expect(() => computeDescriptive([1, 2, 3, 4, 5], { ciLevel: bad })).toThrow(RangeError);
        expect(() => oneSampleTTest([1, 2, 3, 4], 0, { alpha: bad })).toThrow(RangeError);
        expect(() => studentTTest([1, 2, 3], [4, 5, 6], { alpha: bad })).toThrow(RangeError);
        expect(() => welchTTest([1, 2, 3], [4, 5, 6], { alpha: bad })).toThrow(RangeError);
        expect(() => pairedTTest([1, 2, 3], [4, 5, 6], { alpha: bad })).toThrow(RangeError);
        expect(() => ratioPairedTTest([1, 2, 3], [4, 5, 6], { alpha: bad })).toThrow(RangeError);
        expect(() => baptistaPikeOrCI(10, 5, 4, 12, bad)).toThrow(RangeError);
        expect(() => woolfOrCI(10, 5, 4, 12, bad)).toThrow(RangeError);
        expect(() => relativeRiskCI(10, 5, 4, 12, bad)).toThrow(RangeError);
        expect(() => attributableRiskCI(10, 5, 4, 12, bad)).toThrow(RangeError);
        expect(() => kaplanMeier([1, 2, 3], [1, 1, 0], { alpha: bad })).toThrow(RangeError);
        expect(() =>
          survivalHazardRatios(
            { id: 'a', name: 'a', times: [1, 2, 3], status: [1, 1, 1] },
            { id: 'b', name: 'b', times: [2, 3, 4], status: [1, 1, 1] },
            bad,
          ),
        ).toThrow(RangeError);
        expect(() => pearsonCorrelation(xLin, yLin, bad)).toThrow(RangeError);
        expect(() => spearmanCorrelation(xLin, yLin, bad)).toThrow(RangeError);
        expect(() => kendallTauB(xLin, yLin, bad)).toThrow(RangeError);
        expect(() =>
          correlationMatrix(
            [
              { id: 'x', name: 'x', values: xLin },
              { id: 'y', name: 'y', values: yLin },
            ],
            { alpha: bad },
          ),
        ).toThrow(RangeError);
        expect(() => grubbsTest([1, 1, 1, 1, 1, 100], bad)).toThrow(RangeError);
        expect(() => mannWhitneyU([1, 2, 3], [4, 5, 6], { alpha: bad })).toThrow(RangeError);
        expect(() => wilcoxonSignedRank([1, 2, 3], [4, 5, 6], { alpha: bad })).toThrow(RangeError);
      }
    });
  });

  // =========================================================================
  // M1: NaN handling in sortedCopy, quantile, median, computeRanks
  // =========================================================================
  describe('M1: NaN handling in descriptive sorting, quantiles, and ranks', () => {
    it('filters NaN in sortedCopy, quantile, and median without treating NaN as +Infinity', () => {
      const arr = [1, 2, 3, 4, 5, NaN];
      expect(Array.from(sortedCopy(arr))).toEqual([1, 2, 3, 4, 5]);
      expect(median(arr)).toBe(3);
      expect(quantile(arr, 0.25)).toBe(2);
      expect(quantile(arr, 0.75)).toBe(4);
      expect(Number.isNaN(median([NaN, NaN]))).toBe(true);
    });

    it('preserves strictly monotone finite ranks and assigns NaN ranks to NaN entries', () => {
      const vals = [10, 1, NaN, 5, 2, NaN, 3, 8, 4, 9, 7, 6, 11, 0, 12];
      const { ranks, hasTies } = computeRanks(vals);
      expect(hasTies).toBe(false);
      expect(Number.isNaN(ranks[2]!)).toBe(true);
      expect(Number.isNaN(ranks[5]!)).toBe(true);
      // Finite values are 0..12, so rank(v) === v + 1 for every finite entry
      for (let i = 0; i < vals.length; i++) {
        if (!Number.isNaN(vals[i]!)) {
          expect(ranks[i]).toBe(vals[i]! + 1);
        }
      }
    });
  });

  // =========================================================================
  // M2: Contingency negative / NaN / zero-margin guards
  // =========================================================================
  describe('M2: Contingency table non-negative finite & non-degenerate margin validation', () => {
    it('rejects negative/NaN counts and never fabricates OR = 1 on zero-total or zero-margin tables', () => {
      // Zero-total & zero-margin tables must return NaN estimates/CIs
      for (const tbl of [
        [0, 0, 0, 0],
        [0, 0, 5, 5],
        [5, 0, 5, 0],
      ] as const) {
        const [a, b, c, d] = tbl;
        const w = woolfOrCI(a, b, c, d);
        expect(Number.isNaN(w.estimate)).toBe(true);
        expect(Number.isNaN(w.ciLower)).toBe(true);
        expect(Number.isNaN(w.ciUpper)).toBe(true);

        const bp = baptistaPikeOrCI(a, b, c, d);
        expect(Number.isNaN(bp.estimate)).toBe(true);
        expect(Number.isNaN(bp.ciLower)).toBe(true);
        expect(Number.isNaN(bp.ciUpper)).toBe(true);
      }

      // Negative / NaN cells return NaN in CI functions
      for (const badCell of [-2, NaN, Infinity]) {
        expect(Number.isNaN(woolfOrCI(badCell, 5, 3, 4).estimate)).toBe(true);
        expect(Number.isNaN(baptistaPikeOrCI(badCell, 5, 3, 4).estimate)).toBe(true);
        expect(Number.isNaN(relativeRiskCI(badCell, 5, 3, 4).estimate)).toBe(true);
        expect(Number.isNaN(attributableRiskCI(badCell, 5, 3, 4).estimate)).toBe(true);
      }

      // Pearson chi-square & Cochran-Armitage throw on negative or NaN counts
      expect(() => pearsonChiSquare([[-1, 5], [3, 4]])).toThrow();
      expect(() => pearsonChiSquare([[NaN, 5], [3, 4]])).toThrow();
      expect(() => cochranArmitageTrend([[-5, 5, 10], [10, 5, 2]])).toThrow();
      expect(() => cochranArmitageTrend([[NaN, 5, 10], [10, 5, 2]])).toThrow();
    });
  });

  // =========================================================================
  // M3: ROUT tie extension across 30% candidate boundary
  // =========================================================================
  describe('M3: ROUT tie extension across 30% cutoff (permutation invariance)', () => {
    it('flags tied residuals identically in routOutliers and detectCurveOutliersROUT', () => {
      const arr = Array.from({ length: 100 }, (_, i) => {
        if (i < 69) return ((i % 7) - 3) * 0.03;
        if (i === 69 || i === 70) return 50; // identical pair straddling the 30% cutoff!
        return 100 + i * 0.01;
      });
      const rFwd = routOutliers(arr, 1.0);
      expect(rFwd.points[69]!.flagged).toBe(rFwd.points[70]!.flagged);
      expect(rFwd.points[69]!.flagged).toBe(true);

      // Reversing the array must flag the exact same multiset of outlier values
      const rev = [...arr].reverse();
      const rRev = routOutliers(rev, 1.0);
      expect(rRev.outlierIndices.length).toBe(rFwd.outlierIndices.length);
      const fwdVals = rFwd.outlierIndices.map((idx) => arr[idx]!).sort((a, b) => a - b);
      const revVals = rRev.outlierIndices.map((idx) => rev[idx]!).sort((a, b) => a - b);
      expect(revVals).toEqual(fwdVals);

      // detectCurveOutliersROUT must also flag BOTH identical y=50 points
      const x100 = Array.from({ length: 100 }, (_, i) => i + 1);
      const cFwd = detectCurveOutliersROUT(x100, arr, arr, 1, 0.01);
      expect(cFwd.outlierIndices).toContain(69);
      expect(cFwd.outlierIndices).toContain(70);

      const cRev = detectCurveOutliersROUT([...x100].reverse(), rev, rev, 1, 0.01);
      expect(cRev.outlierIndices.length).toBe(cFwd.outlierIndices.length);
    });
  });

  // =========================================================================
  // M4: Constant-X (sxx === 0) NaN propagation in Linear Regression & ANCOVA
  // =========================================================================
  describe('M4: Constant-X (sxx === 0) NaN handling in linear regression & ANCOVA', () => {
    it('returns NaN slope/intercept/fStat/pValue on constant X and propagates NaN into ANCOVA', () => {
      const lin = fitSimpleLinearRegression([5, 5, 5, 5], [1, 2, 3, 4]);
      expect(Number.isNaN(lin.slope)).toBe(true);
      expect(Number.isNaN(lin.intercept)).toBe(true);
      expect(Number.isNaN(lin.fStat)).toBe(true);
      expect(Number.isNaN(lin.pValue)).toBe(true);
      expect(Number.isNaN(lin.rSquared)).toBe(true);

      const anc = compareLinearSlopesAncova([
        { id: 'A', x: [5, 5, 5, 5], y: [1, 2, 3, 4] },
        { id: 'B', x: [1, 2, 3, 4], y: [2, 4, 6, 8] },
      ]);
      expect(Number.isNaN(anc.slopeTest.fStat)).toBe(true);
      expect(Number.isNaN(anc.slopeTest.pValue)).toBe(true);
      expect(anc.slopeTest.slopesDiffer).toBe(false);
      expect(Number.isNaN(anc.interceptTest.pooledSlope)).toBe(true);
      expect(Number.isNaN(anc.interceptTest.fStat)).toBe(true);
      expect(Number.isNaN(anc.interceptTest.pValue)).toBe(true);
      expect(anc.interceptTest.interceptsDiffer).toBe(false);
    });
  });

  // =========================================================================
  // L1: 6 minor scale & boundary guards
  // =========================================================================
  describe('L1: Scale-invariance and boundary guards across 6 modules', () => {
    it('L1.1 (reml.ts): Residual atBoundary is scale-invariant under y * 1e-6', () => {
      const obsBase = [
        { subject: 'S1', condition: 'A', y: 10 },
        { subject: 'S1', condition: 'B', y: 12 },
        { subject: 'S2', condition: 'A', y: 14 },
        { subject: 'S2', condition: 'B', y: 17 },
        { subject: 'S3', condition: 'A', y: 11 },
        { subject: 'S3', condition: 'B', y: 12.5 },
        { subject: 'S4', condition: 'A', y: 15 },
        { subject: 'S4', condition: 'B', y: 18.2 },
      ];
      const obsTiny = obsBase.map((o) => ({ ...o, y: o.y * 1e-6 }));
      const fBase = fitRemlOneWayRM(obsBase);
      const fTiny = fitRemlOneWayRM(obsTiny);
      expect(fBase.varianceComponents[1]!.atBoundary).toBe(false);
      expect(fTiny.varianceComponents[1]!.atBoundary).toBe(false);
    });

    it('L1.2 (survival.ts): buildNumberAtRiskTable uses relative tolerance on sub-nanosecond times', () => {
      const rt = buildNumberAtRiskTable([
        { id: 'a', name: 'A', times: [1e-11, 5e-11, 1e-10], status: [1, 1, 1] },
      ]);
      expect(rt.times.length).toBeLessThanOrEqual(7);
      expect(rt.times[rt.times.length - 1]!).toBeLessThanOrEqual(1e-10 * (1 + 1e-6));
    });

    it('L1.3 (descriptive.ts): n = 1 reports NaN sd/sem/CI and null geometricSdFactor consistent with sampleSd', () => {
      const d1 = computeDescriptive([5]);
      expect(d1.n).toBe(1);
      expect(d1.mean).toBe(5);
      expect(Number.isNaN(sampleSd([5]))).toBe(true);
      expect(Number.isNaN(d1.sd)).toBe(true);
      expect(Number.isNaN(d1.sem)).toBe(true);
      expect(Number.isNaN(d1.ciLower)).toBe(true);
      expect(Number.isNaN(d1.ciUpper)).toBe(true);
      expect(d1.geometricSdFactor).toBeNull();
    });

    it('L1.4 (ttest.ts): n = 0 returns non-negative df and ratioPairedTTest warns on dropped non-positive pairs', () => {
      expect(oneSampleTTest([], 0).df).toBeGreaterThanOrEqual(0);
      expect(studentTTest([], []).df).toBeGreaterThanOrEqual(0);
      expect(pairedTTest([], []).df).toBeGreaterThanOrEqual(0);
      expect(ratioPairedTTest([-1, 0], [5, 5]).df).toBeGreaterThanOrEqual(0);

      const rp = ratioPairedTTest([-5, 0, 2, 4, 8], [10, 5, 4, 8, 16]);
      expect(rp.nA).toBe(3);
      expect(rp.droppedNonPositivePairs).toBe(2);
      expect(rp.warning).toMatch(/Dropped 2 pair/i);
    });

    it('L1.5 (nlreg/optimizer.ts): interpolateXFromY normalizes reversed dataXRange [max, min]', () => {
      const x = [0, 2, 4, 6, 8, 10];
      const y = x.map((xi) => 3 * xi + 2);
      const fit = fitNonlinear(x, y, 'simple_linear');
      const forward = interpolateXFromY([17], 'simple_linear', fit, [0, 10])[0]!;
      const reversed = interpolateXFromY([17], 'simple_linear', fit, [10, 0])[0]!;
      expect(forward.interpolated).toBeCloseTo(5, 6);
      expect(reversed.interpolated).toBeCloseTo(5, 6);
      expect(reversed.extrapolated).toBe(false);
    });

    it('L1.6 (posthoc.ts): adjustBenjaminiKriegerYekutieli rejects invalid q outside (0, 1)', () => {
      for (const badQ of [-1, 0, 1, 1.5, NaN, Infinity]) {
        expect(() => adjustBenjaminiKriegerYekutieli([0.01, 0.04, 0.5], badQ)).toThrow(RangeError);
      }
    });
  });
});
