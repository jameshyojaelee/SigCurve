import { describe, expect, it } from 'vitest';
import {
  brownForsytheOneWayAnova,
  computeProfileLikelihoodCIs,
  evaluateWorkspace,
  fisherExactRxC,
  fitNonlinear,
  routFromResiduals,
  routOutliers,
  survivalHazardRatios,
  twoWayAnovaType3,
  fitRemlTwoWayRM,
  welchOneWayAnova,
  createEmptyWorkspace,
} from '../src/index.js';

describe('Loop 9 @sigcurve/stat-core Scientific & Numerical Hardening', () => {
  it('P0-SC2-3: fitRemlTwoWayRM games_howell and dunnett_t3 use REML marginal-mean covariance SE + Satterthwaite df, and honor selectedPairs / controlGroupId', () => {
    const obs2 = [
      { subject: 'S1', row: 'G1', col: 'T0', y: 10 },
      { subject: 'S1', row: 'G1', col: 'T1', y: 11 },
      { subject: 'S2', row: 'G1', col: 'T0', y: 20 },
      { subject: 'S2', row: 'G1', col: 'T1', y: 21 },
      { subject: 'S3', row: 'G1', col: 'T0', y: 30 },
      { subject: 'S3', row: 'G1', col: 'T1', y: 31 },
      { subject: 'S4', row: 'G2', col: 'T0', y: 15 },
      { subject: 'S4', row: 'G2', col: 'T1', y: 16 },
      { subject: 'S5', row: 'G2', col: 'T0', y: 25 },
      { subject: 'S5', row: 'G2', col: 'T1', y: 26 },
      { subject: 'S6', row: 'G2', col: 'T0', y: 40 },
      { subject: 'S6', row: 'G2', col: 'T1', y: 41 },
    ];

    // Within-columns compares between-subject G1 vs G2 at T0 and T1 where difference comes from varU + varE (varE ≈ 0)
    const ghRes = fitRemlTwoWayRM(obs2, {
      design: 'two_way_rm_column',
      rowLevels: ['G1', 'G2'],
      colLevels: ['T0', 'T1'],
      postHoc: { method: 'games_howell', family: 'within_columns' },
    });
    const tukeyRes = fitRemlTwoWayRM(obs2, {
      design: 'two_way_rm_column',
      rowLevels: ['G1', 'G2'],
      colLevels: ['T0', 'T1'],
      postHoc: { method: 'tukey', family: 'within_columns' },
    });
    expect(ghRes.postHoc?.comparisons).toHaveLength(2);
    ghRes.postHoc!.comparisons.forEach((c, idx) => {
      expect(c.se).toBeGreaterThan(6.0);
      expect(c.se).toBeCloseTo(tukeyRes.postHoc!.comparisons[idx]!.se, 10);
      expect(c.adjustedPValue).toBeGreaterThan(0.3);
    });

    const t3Res = fitRemlTwoWayRM(obs2, {
      design: 'two_way_rm_column',
      rowLevels: ['G1', 'G2'],
      colLevels: ['T0', 'T1'],
      postHoc: { method: 'dunnett_t3', family: 'within_columns' },
    });
    expect(t3Res.postHoc?.comparisons).toHaveLength(2);
    t3Res.postHoc!.comparisons.forEach((c, idx) => {
      expect(c.se).toBeCloseTo(tukeyRes.postHoc!.comparisons[idx]!.se, 10);
      expect(c.adjustedPValue).toBeCloseTo(ghRes.postHoc!.comparisons[idx]!.adjustedPValue, 10);
      expect(c.adjustedPValue).toBeGreaterThan(0.3);
    });

    // selectedPairs & controlGroupId honored in within_rows / within_columns
    const subjects3 = [
      { subjectId: 'S1', betweenGroup: 'Ctrl', withinValues: [10, 12, 18] },
      { subjectId: 'S2', betweenGroup: 'Ctrl', withinValues: [11, 14, 19] },
      { subject: 'S3', betweenGroup: 'Ctrl', withinValues: [9, 13, 17] },
      { subjectId: 'S4', betweenGroup: 'DrugA', withinValues: [15, 19, 25] },
      { subjectId: 'S5', betweenGroup: 'DrugA', withinValues: [16, 20, 27] },
      { subjectId: 'S6', betweenGroup: 'DrugA', withinValues: [14, 18, 24] },
      { subjectId: 'S7', betweenGroup: 'DrugB', withinValues: [22, 26, 33] },
      { subjectId: 'S8', betweenGroup: 'DrugB', withinValues: [21, 25, 31] },
      { subjectId: 'S9', betweenGroup: 'DrugB', withinValues: [23, 27, 34] },
    ];
    const tLevels = ['T0', 'T1', 'T2'];
    const obs3 = subjects3.flatMap((s, idx) =>
      s.withinValues.map((y, ti) => ({
        subject: `Subj${idx + 1}`,
        row: s.betweenGroup,
        col: tLevels[ti]!,
        y,
      })),
    );
    const selRes = fitRemlTwoWayRM(obs3, {
      design: 'two_way_rm_column',
      rowLevels: ['Ctrl', 'DrugA', 'DrugB'],
      colLevels: tLevels,
      postHoc: {
        method: 'holm_sidak',
        family: 'within_rows',
        selectedPairs: [['T0', 'T2']],
      },
    });
    // 3 between-subject rows (Ctrl, DrugA, DrugB) x 1 selected pair (T0 vs T2) = 3 comparisons (NOT 9 all_pairs!)
    expect(selRes.postHoc?.comparisons).toHaveLength(3);
    expect(
      selRes.postHoc!.comparisons.every(
        (c) =>
          (c.groupAId === 'T0' && c.groupBId === 'T2') ||
          (c.groupAId === 'T2' && c.groupBId === 'T0'),
      ),
    ).toBe(true);

    const ctrlRes = fitRemlTwoWayRM(obs3, {
      design: 'two_way_rm_column',
      rowLevels: ['Ctrl', 'DrugA', 'DrugB'],
      colLevels: tLevels,
      postHoc: {
        method: 'dunnett',
        family: 'within_columns',
        controlGroupId: 'Ctrl',
      },
    });
    // 3 timepoints x 2 treatments vs Ctrl = 6 comparisons (NOT 9 all_pairs!)
    expect(ctrlRes.postHoc?.comparisons).toHaveLength(6);
    expect(ctrlRes.postHoc!.comparisons.every((c) => c.groupBId === 'Ctrl')).toBe(true);
  });

  it('P1-SC2-1 & P2-SC2-2: flat Y and zero-residual curves mark ambiguous/unbounded CIs, global fits attach EC50/IC50 CIs + warning, and 200k-point XY avoids spread stack overflow', () => {
    const xs = [-9, -8, -7, -6, -5, -4, -3, -2];
    for (const constVal of [0, 100]) {
      const flatY = xs.map(() => constVal);
      const fit = fitNonlinear(xs, flatY, 'dose_response_4pl_log_agonist');
      expect(fit.ambiguous).toBe(true);
      expect(fit.rank).toBeLessThan(fit.nFreeParams);
      const prof = computeProfileLikelihoodCIs(xs, flatY, 'dose_response_4pl_log_agonist', fit);
      expect(prof.hasUnbounded).toBe(true);
      expect(prof.parameters.LogEC50!.status).toBe('unbounded');
      expect(prof.parameters.LogEC50!.lower).toBeNull();
      expect(prof.parameters.LogEC50!.upper).toBeNull();
    }

    // Exact noiseless zero-residual curve (ssWeighted === 0) must NOT emit zero-width bounded { lower: est, upper: est }
    const linX = [1, 2, 3, 4, 5];
    const linY = [3, 5, 7, 9, 11];
    const exactFit = fitNonlinear(linX, linY, 'simple_linear');
    expect(exactFit.ssWeighted).toBe(0);
    const exactProf = computeProfileLikelihoodCIs(linX, linY, 'simple_linear', exactFit);
    for (const p of exactProf.parameterList) {
      expect(p.status).toBe('unbounded');
      expect(p.lower).toBeNull();
      expect(p.upper).toBeNull();
    }

    // Global shared-parameter fit attaches derived EC50 CIs and surfaces ciMethod fallback warning
    const ws = createEmptyWorkspace({ id: 'ws-gfit', name: 'Global Fit Test' });
    ws.tables.push({
      id: 'tbl-xy-g',
      name: 'Agonist Curves',
      kind: 'xy',
      xScale: 'log10',
      xFormat: 'numbers',
      xValues: [-9, -8, -7, -6, -5, -4, -3],
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: [
        { id: 's1', name: 'WT', subcolumns: [[5.2, 8.1, 24.5, 55.2, 86.0, 96.8, 99.4]] },
        { id: 's2', name: 'Mutant', subcolumns: [[4.9, 6.0, 12.1, 34.8, 72.4, 93.1, 98.9]] },
      ],
      exclusions: [],
    });
    ws.analyses.push({
      id: 'an-gfit',
      name: 'Global 4PL',
      sourceId: 'tbl-xy-g',
      enabled: true,
      spec: {
        kind: 'nonlinear_regression',
        equationId: 'log_agonist_4pl',
        ciMethod: 'profile_likelihood',
        constraints: {
          Bottom: { mode: 'shared' },
          Top: { mode: 'shared' },
        },
      },
    });
    const evalRes = evaluateWorkspace(ws);
    const nlRes = evalRes.snapshot.results['an-gfit'];
    expect(nlRes?.kind).toBe('nonlinear_regression');
    if (nlRes?.kind === 'nonlinear_regression') {
      expect(nlRes.isGlobalFit).toBe(true);
      const ec50Metric = nlRes.fits[0]!.derivedMetrics?.EC50;
      expect(ec50Metric).toBeDefined();
      expect(ec50Metric!.ciLower).not.toBeNull();
      expect(ec50Metric!.ciUpper).not.toBeNull();
      expect(ec50Metric!.ciLower!).toBeLessThan(ec50Metric!.value);
      expect(ec50Metric!.ciUpper!).toBeGreaterThan(ec50Metric!.value);
      expect(
        nlRes.fits[0]!.fitQualityFlags?.warnings.some((w) => w.includes('asymptotic')),
      ).toBe(true);
    }

    // Large 150,000-point XY series in linear regression evaluator does not throw RangeError from Math.min(...ds.x)
    const nBig = 150_000;
    const bigX = Array.from({ length: nBig }, (_, i) => i * 0.001);
    const bigY = Array.from({ length: nBig }, (_, i) => 2 * i * 0.001 + 1 + (i % 3 === 0 ? 0.01 : -0.01));
    const wsBig = createEmptyWorkspace({ id: 'ws-big', name: 'Big XY' });
    wsBig.tables.push({
      id: 'tbl-big',
      name: 'Big XY',
      kind: 'xy',
      xFormat: 'numbers',
      xValues: bigX,
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: [{ id: 's1', name: 'Line', subcolumns: [bigY] }],
      exclusions: [],
    });
    wsBig.analyses.push({
      id: 'an-big',
      name: 'Linear',
      sourceId: 'tbl-big',
      enabled: true,
      spec: {
        kind: 'nonlinear_regression',
        equationId: 'simple_linear',
        ciMethod: 'asymptotic',
      },
    });
    const evalBig = evaluateWorkspace(wsBig);
    expect(evalBig.errors['an-big']).toBeUndefined();
    expect(evalBig.snapshot.results['an-big']?.kind).toBe('nonlinear_regression');
  });

  it('P1-SC2-3: routOutliers resists >50% ties without classical SD corruption, routFromResiduals filters NaN, and fisherExactRxC handles >2^31 counts without Int32 overflow or OOM', () => {
    const tied = [10, 10, 10, 10, 10, 10, 100, 1000];
    const rTied = routOutliers(tied, 1.0);
    expect(rTied.location).toBeCloseTo(10, 6);
    expect(rTied.outlierIndices).toEqual([6, 7]);

    // 55% ties + jittered inliers + 1 gross outlier: inliers stay unflagged, outlier is flagged
    const semiTied = [10, 10, 10, 10, 10, 10.4, 10.8, 9.6, 1000];
    const rSemi = routOutliers(semiTied, 1.0);
    expect(rSemi.location).toBeGreaterThan(9.5);
    expect(rSemi.location).toBeLessThan(11.0);
    expect(rSemi.outlierIndices).toEqual([8]);

    // routFromResiduals with embedded NaN must not poison sort order
    const nanRes = routFromResiduals([0.1, -0.12, 0.08, Number.NaN, -0.09, 0.11, -0.05, 85.0], 1, 1.0);
    expect(nanRes.outlierIndices).toEqual([7]);
    expect(nanRes.points[3]!.flagged).toBe(false);
    expect(Number.isNaN(nanRes.points[3]!.pValue)).toBe(true);
    expect(nanRes.points[7]!.flagged).toBe(true);

    // 3x3 Fisher RxC with cell counts > 2^31-1 and totalN > 6e9 (capped at maxNodes = 500)
    const bigRxC = fisherExactRxC(
      [
        [2_200_000_000, 5, 2],
        [4, 2_200_000_000, 3],
        [1, 3, 2_200_000_000],
      ],
      500,
    );
    expect(Number.isFinite(bigRxC.pValue)).toBe(true);
    expect(bigRxC.pValue).toBeGreaterThanOrEqual(0);
    expect(bigRxC.pValue).toBeLessThan(1e-10);
  });

  it('P1-SC2-4 & P2-SC2-1: Welch/BF ANOVA use unpooled Welch-Satterthwaite post-hoc & reject homoscedastic Tukey/Dunnett; missing-cell 2-way reports ssType="II"; survival HR guards exp overflow', () => {
    const heteroscedasticGroups = [
      { id: 'g1', name: 'LowVar1', values: [10.0, 10.1, 9.9, 10.05, 9.95] },
      { id: 'g2', name: 'LowVar2', values: [10.5, 10.6, 10.4, 10.55, 10.45] },
      { id: 'g3', name: 'HugeVar', values: [-40, -15, 10, 35, 65] },
    ];
    const wHolm = welchOneWayAnova(heteroscedasticGroups, {
      postHoc: { method: 'holm_sidak', family: 'all_pairs' },
    });
    const pair12 = wHolm.postHoc!.comparisons.find(
      (c) => c.groupAId === 'g1' && c.groupBId === 'g2',
    )!;
    // Unpooled SE for g1 vs g2 is ~0.0447 (NOT pooled ~12.7 from HugeVar!)
    expect(pair12.se).toBeLessThan(0.1);
    expect(pair12.adjustedPValue).toBeLessThan(1e-4);

    const bfBonf = brownForsytheOneWayAnova(heteroscedasticGroups, {
      postHoc: { method: 'bonferroni', family: 'all_pairs' },
    });
    expect(bfBonf.postHoc!.comparisons[0]!.se).toBeLessThan(0.1);

    expect(() =>
      welchOneWayAnova(heteroscedasticGroups, { postHoc: { method: 'tukey' } }),
    ).toThrow(/homoscedastic|equal group variances/i);
    expect(() =>
      brownForsytheOneWayAnova(heteroscedasticGroups, {
        postHoc: { method: 'dunnett', controlGroupId: 'g1' },
      }),
    ).toThrow(/homoscedastic|equal group variances/i);

    // Missing-cell 2-way ANOVA reports ssType: 'II'
    const missingCellObs = [
      { row: 'R1', col: 'C1', y: 10 },
      { row: 'R1', col: 'C1', y: 12 },
      { row: 'R1', col: 'C2', y: 20 },
      { row: 'R1', col: 'C2', y: 22 },
      { row: 'R2', col: 'C1', y: 15 },
      { row: 'R2', col: 'C1', y: 17 },
      // R2 x C2 intentionally empty!
    ];
    const twoWayMissing = twoWayAnovaType3(missingCellObs, {
      rowLevels: ['R1', 'R2'],
      colLevels: ['C1', 'C2'],
    });
    expect(twoWayMissing.rankDeficient).toBe(true);
    expect(twoWayMissing.ssType).toBe('II');

    // Survival HR overflow guard when V is degenerate / 0
    const hrRes = survivalHazardRatios(
      { id: 'a', name: 'A', times: [1, 2], status: [1, 1] },
      { id: 'b', name: 'B', times: [0.5], status: [0] },
    );
    expect(hrRes.mantelHaenszel.hr !== Infinity).toBe(true);
  });
});
