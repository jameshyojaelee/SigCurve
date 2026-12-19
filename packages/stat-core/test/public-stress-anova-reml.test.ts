/**
 * Phase 2 Public-Stress Regression Suite: ANOVA, Post-Hoc, REML & Nested Models
 *
 * Locks down all 9 confirmed bugs from Phase 1 public-dataset stress verification:
 * - STAT-BUG-03: 1-way ordinary ANOVA shifted grand-mean precision (NIST StRD SmLs07-09)
 * - STAT-BUG-14: Welch & Brown-Forsythe 1-way ANOVA shifted group/grand means (SmLs07-09)
 * - STAT-BUG-05: Rank-deficient / missing-cell 2-way ANOVA estimable effects & aliasing warning
 * - STAT-BUG-06: 2-way & direct post-hoc empty-cell filtering (zero NaN/Inf, exact Tukey k)
 * - STAT-BUG-13: Lecoutre (1991) Huynh-Feldt clamp to 1.0 when hfDen <= 0 && hfNum > 0
 * - STAT-BUG-11: BKY (2006) Def. 6 / statsmodels fdr_tsbky q-values when m0Hat === 0 (r1 === m)
 * - STAT-BUG-07: True 4-VC expected Fisher Info + Fai-Cornelius Satterthwaite df for 3-VC doubly RM REML
 * - STAT-BUG-08: Empty-group & Cholesky singularity guards in fitNestedModel & fitRemlRandomIntercept
 * - STAT-BUG-12: Active Geisser-Greenhouse df scaling when dfMethod === 'geisser_greenhouse' in REML
 */

import { describe, expect, it } from 'vitest';
import {
  adjustBenjaminiKriegerYekutieli,
  brownForsytheOneWayAnova,
  computeSphericityFromSSP,
  dunnettTest,
  fSf,
  fdrPostHoc,
  fitRemlOneWayRM,
  fitRemlRandomIntercept,
  fitRemlTwoWayRM,
  matZeros,
  nestedOneWayAnova,
  nestedTTest,
  oneWayAnova,
  rmOneWayAnova,
  rmTwoWayBothAnova,
  rmTwoWayMixedAnova,
  tukeyHsd,
  twoWayAnovaType3,
  welchOneWayAnova,
  type NamedNumericGroup,
  type TwoWayObservation,
} from '../src/index.js';

/**
 * Generates exact NIST StRD Simon & Lesage (1989) SmLs07 (m=10, n=21),
 * SmLs08 (m=100, n=201), and SmLs09 (m=1000, n=2001) high-offset datasets
 * using exact decimal literals matching the official NIST .dat files (13 constant leading digits).
 * Certified exact values: F = 2*m + 1 (21, 201, 2001), SS_B = 0.08*n, MS_W = 0.01.
 */
function generateNistSmLs(m: number, highOffset = true): NamedNumericGroup[] {
  const triples: Array<[number, number, number]> = highOffset
    ? [
        [1000000000000.4, 1000000000000.3, 1000000000000.5],
        [1000000000000.6, 1000000000000.5, 1000000000000.7],
        [1000000000000.4, 1000000000000.3, 1000000000000.5],
        [1000000000000.6, 1000000000000.5, 1000000000000.7],
        [1000000000000.5, 1000000000000.4, 1000000000000.6],
        [1000000000000.4, 1000000000000.3, 1000000000000.5],
        [1000000000000.6, 1000000000000.5, 1000000000000.7],
        [1000000000000.4, 1000000000000.3, 1000000000000.5],
        [1000000000000.6, 1000000000000.5, 1000000000000.7],
      ]
    : [
        [0.4, 0.3, 0.5],
        [0.6, 0.5, 0.7],
        [0.4, 0.3, 0.5],
        [0.6, 0.5, 0.7],
        [0.5, 0.4, 0.6],
        [0.4, 0.3, 0.5],
        [0.6, 0.5, 0.7],
        [0.4, 0.3, 0.5],
        [0.6, 0.5, 0.7],
      ];

  return triples.map(([mid, lo, hi], idx) => {
    const vals: number[] = [mid];
    for (let i = 0; i < m; i++) {
      vals.push(lo, hi);
    }
    return { id: `T${idx + 1}`, name: `T${idx + 1}`, values: vals };
  });
}

describe('STAT-BUG-03 & STAT-BUG-14: High-Offset 1-Way ANOVA (NIST StRD SmLs07-09)', () => {
  it('matches NIST certified F and R^2 on SmLs07, SmLs08, and SmLs09 without 2^53 grandSum overflow', () => {
    const cases = [
      { name: 'SmLs07', m: 10, certF: 21.0, certR2: 1.68 / (1.68 + 1.8), certSsB: 1.68 },
      { name: 'SmLs08', m: 100, certF: 201.0, certR2: 16.08 / (16.08 + 18.0), certSsB: 16.08 },
      { name: 'SmLs09', m: 1000, certF: 2001.0, certR2: 160.08 / (160.08 + 180.0), certSsB: 160.08 },
    ];

    for (const c of cases) {
      const groups = generateNistSmLs(c.m, true);
      const res = oneWayAnova(groups);
      // Matches NIST certified values within IEEE-754 float64 input quantization ceiling
      expect(Math.abs(res.omnibus.statistic - c.certF) / c.certF).toBeLessThan(2e-4);
      expect(Math.abs(res.effectSize!.etaSquared! - c.certR2) / c.certR2).toBeLessThan(2e-4);
      expect(Math.abs(res.table[0]!.ss - c.certSsB) / c.certSsB).toBeLessThan(6e-4);

      // Exact translation invariance to < 1e-12 against pre-shifted float64 inputs
      const preShifted = groups.map((g) => ({
        ...g,
        values: g.values.map((v) => v - 1000000000000.0),
      }));
      const refShifted = oneWayAnova(preShifted);
      expect(res.omnibus.statistic).toBeCloseTo(refShifted.omnibus.statistic, 10);
      expect(res.table[0]!.ss).toBeCloseTo(refShifted.table[0]!.ss, 10);
      expect(res.effectSize!.etaSquared!).toBeCloseTo(refShifted.effectSize!.etaSquared!, 12);

      // Exact match to certified values at 0-offset (relErr < 1e-12)
      const zeroOffset = generateNistSmLs(c.m, false);
      const refZero = oneWayAnova(zeroOffset);
      expect(refZero.omnibus.statistic).toBeCloseTo(c.certF, 9);
      expect(refZero.effectSize!.etaSquared!).toBeCloseTo(c.certR2, 12);
    }
  });

  it('recovers full shifted-float64 precision in Welch and Brown-Forsythe ANOVA on SmLs07-09', () => {
    const cases = [
      { m: 10, shiftedWelch: 19.769298119182892, shiftedBf: 21.000811887818774 },
      { m: 100, shiftedWelch: 199.756443892888, shiftedBf: 201.01300409594847 },
      { m: 1000, shiftedWelch: 1999.7549319356833, shiftedBf: 2001.134926220951 },
    ];

    for (const c of cases) {
      const groups = generateNistSmLs(c.m, true);
      const w = welchOneWayAnova(groups);
      const bf = brownForsytheOneWayAnova(groups);

      // Matches shifted-float64 ceiling (previously lost ~6e-4 relative error on SmLs07-09)
      expect(Math.abs(w.omnibus.statistic - c.shiftedWelch) / c.shiftedWelch).toBeLessThan(1e-4);
      expect(Math.abs(bf.omnibus.statistic - c.shiftedBf) / c.shiftedBf).toBeLessThan(1e-4);
    }
  });
});

describe('STAT-BUG-05 & STAT-BUG-06: Missing-Cell 2-Way ANOVA & Post-Hoc Empty-Cell Filtering', () => {
  it('computes estimable additive main effects with explicit aliasing warning on 2x2 missing-cell design', () => {
    // 2x2 design with missing cell (R2, C2), analogous to MASS::birthwt (ui * ht)
    const obs: TwoWayObservation[] = [
      // (R1, C1): mean = 10
      { y: 9.5, row: 'R1', col: 'C1' }, { y: 10.0, row: 'R1', col: 'C1' },
      { y: 10.5, row: 'R1', col: 'C1' }, { y: 10.0, row: 'R1', col: 'C1' },
      // (R1, C2): mean = 15 (col effect = +5)
      { y: 14.5, row: 'R1', col: 'C2' }, { y: 15.0, row: 'R1', col: 'C2' },
      { y: 15.5, row: 'R1', col: 'C2' }, { y: 15.0, row: 'R1', col: 'C2' },
      // (R2, C1): mean = 18 (row effect = +8)
      { y: 17.5, row: 'R2', col: 'C1' }, { y: 18.0, row: 'R2', col: 'C1' },
      { y: 18.5, row: 'R2', col: 'C1' }, { y: 18.0, row: 'R2', col: 'C1' },
      // (R2, C2): MISSING!
    ];

    const res = twoWayAnovaType3(obs, {
      rowLevels: ['R1', 'R2'],
      colLevels: ['C1', 'C2'],
      postHoc: { method: 'tukey', family: 'within_rows', alpha: 0.05 },
    });

    expect(res.rankDeficient).toBe(true);
    expect(res.missingCells).toBe(1);
    expect(res.aliasedParameters).toBe(1);
    expect(res.warnings && res.warnings.length).toBeGreaterThan(0);

    const effRow = res.effects.find((e) => e.source === 'row_factor')!;
    const effCol = res.effects.find((e) => e.source === 'column_factor')!;
    const effInt = res.effects.find((e) => e.source === 'interaction')!;
    const effRes = res.effects.find((e) => e.source === 'residual')!;

    // Interaction has 0 df (not estimable), but main effects MUST NOT collapse to df=0/SS=0!
    expect(effInt.df).toBe(0);
    expect(effInt.ss).toBe(0);
    expect(Number.isNaN(effInt.pValue!)).toBe(true);

    // Exact additive SS(R|C) = n*(18-10)^2 / 2 = 4*64/2 = 128; SS(C|R) = 4*25/2 = 50; SS_res = 3*0.5 = 1.5
    expect(effRow.df).toBe(1);
    expect(effRow.ss).toBeCloseTo(128.0, 10);
    expect(effRow.pValue!).toBeLessThan(1e-8);

    expect(effCol.df).toBe(1);
    expect(effCol.ss).toBeCloseTo(50.0, 10);
    expect(effCol.pValue!).toBeLessThan(1e-6);

    expect(effRes.df).toBe(9);
    expect(effRes.ss).toBeCloseTo(1.5, 10);

    // Post-hoc within_rows: R1 has 2 occupied cells -> 1 comparison; R2 has only 1 occupied cell -> skipped!
    expect(res.postHoc!.comparisons).toHaveLength(1);
    const comp = res.postHoc!.comparisons[0]!;
    expect(comp.sliceLabel).toBe('R1');
    expect(Number.isFinite(comp.meanDiff)).toBe(true);
    expect(Number.isFinite(comp.se!)).toBe(true);
    expect(Number.isFinite(comp.adjustedPValue)).toBe(true);
  });

  it('produces level-order-invariant Type II main effects and exact interaction on 2x4 missing-cell design', () => {
    const obs: TwoWayObservation[] = [
      { y: 10, row: 'A1', col: 'B1' }, { y: 11, row: 'A1', col: 'B1' }, { y: 12, row: 'A1', col: 'B1' },
      { y: 14, row: 'A1', col: 'B2' }, { y: 15, row: 'A1', col: 'B2' },
      { y: 18, row: 'A1', col: 'B3' }, { y: 19, row: 'A1', col: 'B3' }, { y: 20, row: 'A1', col: 'B3' },
      { y: 22, row: 'A1', col: 'B4' }, { y: 24, row: 'A1', col: 'B4' },
      { y: 15, row: 'A2', col: 'B1' }, { y: 16, row: 'A2', col: 'B1' },
      { y: 19, row: 'A2', col: 'B2' }, { y: 21, row: 'A2', col: 'B2' }, { y: 20, row: 'A2', col: 'B2' },
      { y: 24, row: 'A2', col: 'B3' }, { y: 25, row: 'A2', col: 'B3' },
      // (A2, B4) MISSING!
    ];

    const res1 = twoWayAnovaType3(obs, { rowLevels: ['A1', 'A2'], colLevels: ['B1', 'B2', 'B3', 'B4'] });
    const res2 = twoWayAnovaType3(obs, { rowLevels: ['A2', 'A1'], colLevels: ['B4', 'B2', 'B1', 'B3'] });

    expect(res1.rankDeficient).toBe(true);
    expect(res1.missingCells).toBe(1);

    for (const src of ['row_factor', 'column_factor', 'interaction', 'residual'] as const) {
      const e1 = res1.effects.find((e) => e.source === src)!;
      const e2 = res2.effects.find((e) => e.source === src)!;
      expect(e1.df).toBe(e2.df);
      expect(e1.ss).toBeCloseTo(e2.ss, 10);
      if (e1.pValue !== undefined) {
        expect(e1.pValue).toBeCloseTo(e2.pValue!, 10);
      }
    }
    expect(res1.effects.find((e) => e.source === 'row_factor')!.df).toBe(1);
    expect(res1.effects.find((e) => e.source === 'column_factor')!.df).toBe(3);
    expect(res1.effects.find((e) => e.source === 'interaction')!.df).toBe(2);
  });

  it('filters empty cells in 2-way post-hoc and direct tukeyHsd so Tukey k reflects only populated groups', () => {
    // 2x3 design where Row "Europe" has only 2 occupied cols (oecd, other; africa is empty!)
    // and Row "Africa" has only 1 occupied col (africa; oecd, other are empty!)
    const obs: TwoWayObservation[] = [
      { y: 4.5, row: 'Europe', col: 'oecd' }, { y: 5.0, row: 'Europe', col: 'oecd' }, { y: 5.5, row: 'Europe', col: 'oecd' },
      { y: 9.0, row: 'Europe', col: 'other' }, { y: 10.0, row: 'Europe', col: 'other' }, { y: 11.0, row: 'Europe', col: 'other' },
      { y: 40.0, row: 'Africa', col: 'africa' }, { y: 42.0, row: 'Africa', col: 'africa' }, { y: 44.0, row: 'Africa', col: 'africa' },
      { y: 12.0, row: 'Asia', col: 'oecd' }, { y: 13.0, row: 'Asia', col: 'oecd' },
      { y: 20.0, row: 'Asia', col: 'other' }, { y: 22.0, row: 'Asia', col: 'other' },
    ];

    const res = twoWayAnovaType3(obs, {
      rowLevels: ['Europe', 'Africa', 'Asia'],
      colLevels: ['oecd', 'other', 'africa'],
      postHoc: { method: 'tukey', family: 'within_rows', alpha: 0.05 },
    });

    const comps = res.postHoc!.comparisons;
    // Europe (1 pair) + Asia (1 pair); Africa (1 occupied cell) skipped; ZERO NaN/Inf!
    expect(comps).toHaveLength(2);
    for (const c of comps) {
      expect(Number.isFinite(c.meanDiff)).toBe(true);
      expect(Number.isFinite(c.se!)).toBe(true);
      expect(Number.isFinite(c.adjustedPValue)).toBe(true);
    }

    // Europe comparison must use k = 2 (matches direct 2-group Tukey with same msError/dfError)
    const euComp = comps.find((c) => c.sliceLabel === 'Europe')!;
    const msRes = res.effects.find((e) => e.source === 'residual')!.ms;
    const dfRes = res.effects.find((e) => e.source === 'residual')!.df;
    const directK2 = tukeyHsd(
      [
        { id: 'oecd', name: 'oecd', values: [4.5, 5.0, 5.5] },
        { id: 'other', name: 'other', values: [9.0, 10.0, 11.0] },
      ],
      { context: { msError: msRes, dfError: dfRes } },
    );
    expect(euComp.adjustedPValue).toBeCloseTo(directK2.comparisons[0]!.adjustedPValue, 12);

    // Direct tukeyHsd / dunnettTest with an empty group must also filter it out cleanly
    const directWithEmpty = tukeyHsd(
      [
        { id: 'oecd', name: 'oecd', values: [4.5, 5.0, 5.5] },
        { id: 'other', name: 'other', values: [9.0, 10.0, 11.0] },
        { id: 'africa', name: 'africa', values: [] },
      ],
      { context: { msError: msRes, dfError: dfRes } },
    );
    expect(directWithEmpty.comparisons).toHaveLength(1);
    expect(directWithEmpty.comparisons[0]!.adjustedPValue).toBeCloseTo(
      directK2.comparisons[0]!.adjustedPValue,
      12,
    );

    const dunWithEmpty = dunnettTest(
      [
        { id: 'ctrl', name: 'ctrl', values: [4.5, 5.0, 5.5] },
        { id: 'trt', name: 'trt', values: [9.0, 10.0, 11.0] },
        { id: 'empty', name: 'empty', values: [] },
      ],
      'ctrl',
    );
    expect(dunWithEmpty.comparisons).toHaveLength(1);
    expect(Number.isFinite(dunWithEmpty.comparisons[0]!.adjustedPValue)).toBe(true);
  });
});

describe('STAT-BUG-13: Lecoutre (1991) Huynh-Feldt Non-Positive Denominator Clamping', () => {
  it('clamps epsilonHF to 1.0 when hfDen <= 0 and hfNum > 0 (near-spherical small df)', () => {
    const E = matZeros(6, 6);
    const diag = [1.4, 1.2, 1.1, 1.0, 0.8, 0.5];
    for (let i = 0; i < 6; i++) E.data[i * 6 + i] = diag[i]!;

    const { epsilonGG, epsilonHF } = computeSphericityFromSSP(E, 6, 5);
    expect(epsilonGG).toBeCloseTo(36 / (6 * 6.5), 12);
    expect(epsilonGG).toBeLessThan(1);
    // q * epsilonGG = 5.538 > dfErrorSubjects = 5 => hfDen < 0, hfNum > 0 => must clamp to 1.0!
    expect(epsilonHF).toBe(1.0);
  });
});

describe('STAT-BUG-11: BKY (2006) Two-Stage Adaptive FDR when m0Hat === 0 (r1 === m)', () => {
  it('matches BKY (2006) Def. 6 & statsmodels fdr_tsbky when all hypotheses pass Stage 1', () => {
    // Exact values from carData::Salaries (salary ~ rank) verified against statsmodels 0.15.0
    const pVals = [1e-10, 1e-6, 0.001636];
    const res = adjustBenjaminiKriegerYekutieli(pVals, 0.05);

    expect(res.m0Hat).toBe(0);
    expect(res.discoveries).toEqual([true, true, true]);
    // Stage 1 stops at r1 === m: q_i = min(1, bh_i * (1 + q))
    expect(res.qValues[0]).toBeCloseTo(3.15e-10, 16);
    expect(res.qValues[1]).toBeCloseTo(1.575e-6, 13);
    expect(res.qValues[2]).toBeCloseTo(0.0017178, 10);
    // Must NOT hardcode qValue === 0!
    expect(res.qValues[0]).toBeGreaterThan(0);
    expect(res.qValues[2]).toBeGreaterThan(0.001);
  });

  it('propagates non-zero BKY q-values through fdrPostHoc when all pairs are strongly separated', () => {
    const groups: NamedNumericGroup[] = [
      { id: 'A', name: 'A', values: [1.0, 1.1, 0.9, 1.05, 0.95, 1.02] },
      { id: 'B', name: 'B', values: [5.0, 5.1, 4.9, 5.05, 4.95, 5.02] },
      { id: 'C', name: 'C', values: [9.0, 9.1, 8.9, 9.05, 8.95, 9.02] },
    ];
    const res = fdrPostHoc(groups, 'bky_fdr', { alpha: 0.05, fdrQ: 0.05 });
    expect(res.comparisons).toHaveLength(3);
    for (const c of res.comparisons) {
      expect(c.significant).toBe(true);
      expect(c.adjustedPValue).toBeGreaterThan(0);
      expect(c.adjustedPValue).toBeLessThan(0.05);
    }
  });
});

describe('STAT-BUG-07: True Fai-Cornelius Satterthwaite df for 3-VC Doubly RM REML', () => {
  it('computes exact Satterthwaite cell & omnibus df on complete doubly RM design (not hardcoded dfIntDen)', () => {
    // 6 subjects x 3 rows x 4 cols with non-zero Subject and Subject:Row VCs
    const rowEff = [0, 6, -4];
    const colEff = [0, 10, 22, 35];
    const subjEff = [-12, -5, 2, 7, 15, -7];
    const subjRowEff = [
      [3, -2, -1], [-4, 5, -1], [2, 1, -3],
      [-2, -3, 5], [4, -1, -3], [-3, 0, 3],
    ];
    const obs: Array<{ y: number; subject: string; row: string; col: string }> = [];
    for (let s = 0; s < 6; s++) {
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 4; c++) {
          const eps = ((s * 7 + r * 3 + c * 5) % 5 - 2) * 0.4;
          obs.push({
            y: 80 + rowEff[r]! + colEff[c]! + subjEff[s]! + subjRowEff[s]![r]! + eps,
            subject: `B${s + 1}`,
            row: `V${r + 1}`,
            col: `N${c + 1}`,
          });
        }
      }
    }

    const fit = fitRemlTwoWayRM(obs, {
      design: 'two_way_rm_both',
      rowLevels: ['V1', 'V2', 'V3'],
      colLevels: ['N1', 'N2', 'N3', 'N4'],
    });
    expect(fit.converged).toBe(true);

    // Balanced omnibus Satterthwaite df reflects exact 4-VC Fisher Info (~10, 15, 30)
    const feInt = fit.fixedEffects[0]!;
    const feRow = fit.fixedEffects[1]!;
    const feCol = fit.fixedEffects[2]!;
    expect(feRow.dfDen).toBeGreaterThan(9.5);
    expect(feRow.dfDen).toBeLessThan(11.0);
    expect(feCol.dfDen).toBeCloseTo(15, 0);
    expect(feInt.dfDen).toBeCloseTo(30, 0);

    // Cell marginal mean df reflects composite subject + subject:row + residual variance (~5..18),
    // NOT hardcoded dfIntDen = 30!
    expect(fit.marginalMeans[0]!.df).toBeLessThan(20);
    expect(fit.marginalMeans[0]!.df).toBeGreaterThan(4);
  });

  it('reduces Satterthwaite denominator df appropriately under heavy missing cells (~40% missing)', () => {
    // 10 subjects x 2 rows x 6 cols with ~40% missing observations (analogous to nlme::Pixel)
    const obs: Array<{ y: number; subject: string; row: string; col: string }> = [];
    const subjEff = [-18, -11, -6, -2, 1, 5, 9, 14, 19, -11];
    for (let s = 0; s < 10; s++) {
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 6; c++) {
          // Drop ~40% of cells systematically while keeping every (r, c) cell populated across subjects
          if ((s + c) % 5 >= 3 && s >= 2) continue;
          const sr = ((s + 1) * (r === 0 ? 1 : -1)) * 1.1;
          const sc = (((s * 3 + c * 2) % 7) - 3) * 1.4;
          const eps = (((s * 5 + r * 11 + c * 3) % 9) - 4) * 0.6;
          obs.push({
            y: 100 + subjEff[s]! + r * 3 + c * 4.5 + sr + sc + eps,
            subject: `D${s + 1}`,
            row: `S${r + 1}`,
            col: `T${c + 1}`,
          });
        }
      }
    }

    const fit = fitRemlTwoWayRM(obs, {
      design: 'two_way_rm_both',
      rowLevels: ['S1', 'S2'],
      colLevels: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'],
    });
    expect(fit.converged).toBe(true);

    // Complete-design hardcoded df would be (6-1)*(10-1) = 45; with ~40% missing cells,
    // true Satterthwaite df for col and interaction MUST be substantially smaller than 45!
    const feInt = fit.fixedEffects[0]!;
    const feCol = fit.fixedEffects[2]!;
    expect(feCol.dfDen).toBeLessThan(35);
    expect(feCol.dfDen).toBeGreaterThan(8);
    expect(feInt.dfDen).toBeLessThan(35);
    expect(feInt.dfDen).toBeGreaterThan(8);
  });
});

describe('STAT-BUG-08: Empty-Group & Cholesky Singularity Guards in Nested & Random-Intercept REML', () => {
  it('returns converged=false and structured warning when nestedOneWayAnova receives an empty biological group', () => {
    const res = nestedOneWayAnova([
      {
        id: 'Ctrl',
        name: 'Control',
        replicates: [
          { id: 'c1', name: 'c1', values: [5.9, 6.1, 6.0] },
          { id: 'c2', name: 'c2', values: [6.4, 6.6, 6.5] },
          { id: 'c3', name: 'c3', values: [5.5, 5.7, 5.6] },
        ],
      },
      {
        id: 'High',
        name: 'High',
        replicates: [
          { id: 'h1', name: 'h1', values: [5.4, 5.6, 5.5] },
          { id: 'h2', name: 'h2', values: [5.8, 6.0, 5.9] },
          { id: 'h3', name: 'h3', values: [5.1, 5.3, 5.2] },
        ],
      },
      {
        id: 'EmptyArm',
        name: 'EmptyArm',
        replicates: [],
      },
    ]);

    expect(res.converged).toBe(false);
    expect(res.singularBoundary).toBe(true);
    expect(Number.isNaN(res.fixedEffect.statistic)).toBe(true);
    expect(Number.isNaN(res.fixedEffect.pValue)).toBe(true);
    expect(res.groupSummaries[2]!.nBioReplicates).toBe(0);
    expect(Number.isNaN(res.groupSummaries[2]!.se)).toBe(true);
    expect(res.warnings && res.warnings.length).toBeGreaterThan(0);
    expect(res.warnings![0]).toContain('EmptyArm');
  });

  it('returns converged=false for nestedTTest when one group has only empty/NaN replicates', () => {
    const res = nestedTTest(
      {
        id: 'A',
        name: 'A',
        replicates: [
          { id: 'a1', name: 'a1', values: [10, 10.2, 9.8] },
          { id: 'a2', name: 'a2', values: [11, 11.2, 10.8] },
        ],
      },
      {
        id: 'B',
        name: 'B',
        replicates: [{ id: 'b1', name: 'b1', values: [NaN, null] }],
      },
    );
    expect(res.converged).toBe(false);
    expect(Number.isNaN(res.fixedEffect.statistic)).toBe(true);
    expect(res.warnings && res.warnings.length).toBeGreaterThan(0);
  });

  it('marks fitRemlRandomIntercept converged=false when design matrix X is singular (zero column)', () => {
    const y = new Float64Array([10, 11, 12, 14, 15, 16, 18, 19]);
    // 3rd column is identically zero -> XtViX is singular
    const X = matZeros(8, 3);
    for (let i = 0; i < 4; i++) X.data[i * 3 + 0] = 1;
    for (let i = 4; i < 8; i++) X.data[i * 3 + 1] = 1;
    const groups = ['g1', 'g1', 'g2', 'g2', 'g3', 'g3', 'g4', 'g4'];

    const fit = fitRemlRandomIntercept(y, X, groups);
    expect(fit.converged).toBe(false);
  });
});

describe('STAT-BUG-12: Geisser-Greenhouse df Scaling in fitRemlOneWayRM & fitRemlTwoWayRM', () => {
  it('applies exact Geisser-Greenhouse epsilon scaling in fitRemlOneWayRM matching rmOneWayAnova on complete data', () => {
    // Non-spherical 1-way RM matrix (severe sphericity violation -> epsGG ~ 0.34)
    const mat = [
      [10.1, 12.5, 13.0, 28.4],
      [11.0, 13.1, 12.2, 19.5],
      [9.5, 11.8, 14.5, 34.2],
      [12.2, 14.0, 13.8, 22.1],
      [10.8, 12.9, 15.1, 31.0],
      [9.9, 12.1, 11.9, 18.0],
      [11.5, 13.8, 14.9, 36.5],
    ];
    const conds = ['T1', 'T2', 'T3', 'T4'];
    const obs = mat.flatMap((row, s) =>
      row.map((y, c) => ({ y, subject: `S${s + 1}`, condition: conds[c]! })),
    );

    const rmRef = rmOneWayAnova(mat, { sphericityCorrection: 'geisser_greenhouse' });
    const remlSat = fitRemlOneWayRM(obs, { conditionLevels: conds, dfMethod: 'satterthwaite' });
    const remlGG = fitRemlOneWayRM(obs, { conditionLevels: conds, dfMethod: 'geisser_greenhouse' });

    const feSat = remlSat.fixedEffects[0]!;
    const feGG = remlGG.fixedEffects[0]!;

    expect(remlGG.dfMethod).toBe('geisser_greenhouse');
    // Must match rmOneWayAnova GG-adjusted dfNum, dfDen, and p-value accurately!
    expect(feGG.dfNum).toBeCloseTo(3 * rmRef.sphericity!.epsilonGG, 8);
    expect(feGG.dfDen).toBeCloseTo(18 * rmRef.sphericity!.epsilonGG, 8);
    expect(feGG.pValue).toBeCloseTo(rmRef.ggPValue, 8);
    // Must differ dramatically from unadjusted Satterthwaite p-value!
    expect(feGG.pValue).toBeGreaterThan(feSat.pValue * 100);
  });

  it('applies GG scaling only to within-subject and interaction effects in 2-way mixed REML', () => {
    const subjects = [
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
    const withinLevels = ['W1', 'W2', 'W3', 'W4'];
    const rmMix = rmTwoWayMixedAnova({
      subjects,
      betweenLevels: ['Ctrl', 'Drug'],
      withinLevels,
      method: 'rm_column',
      sphericityCorrection: 'geisser_greenhouse',
    });
    const obs = subjects.flatMap((s) =>
      s.withinValues.map((y, w) => ({
        y,
        subject: s.subjectId,
        row: s.betweenGroup,
        col: withinLevels[w]!,
      })),
    );
    const remlSat = fitRemlTwoWayRM(obs, {
      design: 'two_way_rm_column',
      rowLevels: ['Ctrl', 'Drug'],
      colLevels: withinLevels,
      dfMethod: 'satterthwaite',
    });
    const remlGG = fitRemlTwoWayRM(obs, {
      design: 'two_way_rm_column',
      rowLevels: ['Ctrl', 'Drug'],
      colLevels: withinLevels,
      dfMethod: 'geisser_greenhouse',
    });

    const epsGG = rmMix.effects.find((e) => e.source === 'column_factor')!.epsilonGG!;
    expect(epsGG).toBeLessThan(0.5);
    // Between-subjects effect (Row) is unchanged
    expect(remlGG.fixedEffects[1]!.dfNum).toBe(remlSat.fixedEffects[1]!.dfNum);
    expect(remlGG.fixedEffects[1]!.pValue).toBeCloseTo(remlSat.fixedEffects[1]!.pValue, 12);

    // Within-subjects effect (Col) & Interaction are scaled by exact epsGG!
    expect(remlGG.fixedEffects[2]!.dfNum).toBeCloseTo(3 * epsGG, 6);
    expect(remlGG.fixedEffects[2]!.dfDen).toBeCloseTo(remlSat.fixedEffects[2]!.dfDen * epsGG, 6);
    expect(remlGG.fixedEffects[0]!.dfNum).toBeCloseTo(3 * epsGG, 6);
    expect(remlGG.fixedEffects[0]!.dfDen).toBeCloseTo(remlSat.fixedEffects[0]!.dfDen * epsGG, 6);
    expect(remlGG.fixedEffects[2]!.pValue).toBeCloseTo(
      fSf(
        remlSat.fixedEffects[2]!.f,
        remlSat.fixedEffects[2]!.dfNum * epsGG,
        remlSat.fixedEffects[2]!.dfDen * epsGG,
      ),
      12,
    );
    expect(remlGG.fixedEffects[2]!.pValue).toBeGreaterThan(remlSat.fixedEffects[2]!.pValue * 100);
  });

  it('applies per-effect Kronecker GG scaling in 2-way doubly RM REML', () => {
    const tensor = [
      [[10, 12, 26], [12, 18, 35]],
      [[9, 11, 18], [11, 16, 25]],
      [[11, 13, 30], [13, 19, 40]],
      [[10.5, 12.2, 20], [12.5, 17.5, 28]],
      [[8.5, 10.8, 28], [10.2, 15.8, 38]],
    ];
    const rowLevels = ['D1', 'D2'];
    const colLevels = ['T0', 'T1', 'T2'];
    const rmBoth = rmTwoWayBothAnova({
      subjects: tensor,
      rowLevels,
      colLevels,
      sphericityCorrection: 'geisser_greenhouse',
    });
    const obs = tensor.flatMap((sMat, s) =>
      sMat.flatMap((rArr, r) =>
        rArr.map((y, c) => ({
          y,
          subject: `S${s + 1}`,
          row: rowLevels[r]!,
          col: colLevels[c]!,
        })),
      ),
    );
    const remlGG = fitRemlTwoWayRM(obs, {
      design: 'two_way_rm_both',
      rowLevels,
      colLevels,
      dfMethod: 'geisser_greenhouse',
    });
    const epsCol = rmBoth.effects.find((e) => e.source === 'column_factor')!.epsilonGG!;
    const epsInt = rmBoth.effects.find((e) => e.source === 'interaction')!.epsilonGG!;
    // Row has R=2 -> df=1 -> eps=1; Col & Interaction have df=2 -> scaled by epsCol, epsInt < 1
    expect(remlGG.fixedEffects[1]!.dfNum).toBeCloseTo(1, 12);
    expect(remlGG.fixedEffects[2]!.dfNum).toBeCloseTo(2 * epsCol, 6);
    expect(remlGG.fixedEffects[0]!.dfNum).toBeCloseTo(2 * epsInt, 6);
  });
});
