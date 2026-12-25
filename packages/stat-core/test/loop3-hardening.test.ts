import { describe, expect, it } from 'vitest';
import {
  computeObservationWeights,
  createEmptyWorkspace,
  evaluateWorkspace,
  fitNonlinear,
  rmOneWayAnova,
  runLevenbergMarquardt,
  runPostHoc,
  twoWayAnovaType3,
  validateStudyDesignForInference,
  type ColumnTable,
  type GroupedTable,
  type SurvivalTable,
  type XYTable,
} from '../src/index.js';

describe('Loop 3 Hardening & Curve-Fit Metrology Guardrails (@sigcurve/stat-core)', () => {
  describe('SC-P0-2: StudyDesign n_bio >= 2 & archetype-wide pseudoreplication refusals', () => {
    it('refuses n_bio = 1 under DESIGN_INSUFFICIENT_UNITS and warns on n_bio = 2', () => {
      const oneBioTable: ColumnTable = {
        id: 't-1bio',
        name: 'Single Donor Assay',
        kind: 'column',
        design: {
          schemaVersion: 'design.v1',
          source: 'user_confirmed',
          experimentalUnit: 'donor',
          unitVsCondition: 'crossed',
          samples: [
            { sampleId: 's1', unitId: 'Donor_1', condition: 'Ctrl' },
            { sampleId: 's2', unitId: 'Donor_1', condition: 'Drug' },
          ],
        },
        columns: [
          { id: 'c1', name: 'Ctrl', values: [10] },
          { id: 'c2', name: 'Drug', values: [25] },
        ],
        exclusions: [],
      };

      const check1 = validateStudyDesignForInference(oneBioTable.design!, oneBioTable, {
        kind: 'two_sample_test',
        method: 'paired_t',
      });
      expect(check1.ok).toBe(false);
      expect(check1.code).toBe('DESIGN_INSUFFICIENT_UNITS');
      expect(check1.designSummary.distinctBiologicalUnits).toBe(1);

      const twoBioTable: ColumnTable = {
        ...oneBioTable,
        id: 't-2bio',
        design: {
          ...oneBioTable.design!,
          samples: [
            { sampleId: 's1', unitId: 'Donor_1', condition: 'Ctrl' },
            { sampleId: 's2', unitId: 'Donor_2', condition: 'Ctrl' },
            { sampleId: 's3', unitId: 'Donor_1', condition: 'Drug' },
            { sampleId: 's4', unitId: 'Donor_2', condition: 'Drug' },
          ],
        },
        columns: [
          { id: 'c1', name: 'Ctrl', values: [10, 12] },
          { id: 'c2', name: 'Drug', values: [25, 28] },
        ],
      };
      const check2 = validateStudyDesignForInference(twoBioTable.design!, twoBioTable, {
        kind: 'two_sample_test',
        method: 'paired_t',
      });
      expect(check2.ok).toBe(true);
      expect(check2.designSummary.distinctBiologicalUnits).toBe(2);
      expect(check2.warnings.some((w) => w.includes('n_bio = 2'))).toBe(true);
    });

    it('refuses technical-replicate pseudoreplication on grouped two_way_anova and survival tables', () => {
      const groupedPseudo: GroupedTable = {
        id: 't-grp-pseudo',
        name: '2-Way Plate Replicates',
        kind: 'grouped',
        rowLabels: ['0h', '24h'],
        subcolumnFormat: 'replicates',
        subcolumnCount: 4,
        design: {
          schemaVersion: 'design.v1',
          source: 'user_confirmed',
          experimentalUnit: 'mouse',
          unitVsCondition: 'nested',
          samples: [
            { sampleId: 's1', unitId: 'M1', condition: 'WT' },
            { sampleId: 's2', unitId: 'M1', condition: 'WT', technicalRepOf: 's1' },
            { sampleId: 's3', unitId: 'M2', condition: 'WT' },
            { sampleId: 's4', unitId: 'M2', condition: 'WT', technicalRepOf: 's3' },
            { sampleId: 's5', unitId: 'M3', condition: 'KO' },
            { sampleId: 's6', unitId: 'M3', condition: 'KO', technicalRepOf: 's5' },
            { sampleId: 's7', unitId: 'M4', condition: 'KO' },
            { sampleId: 's8', unitId: 'M4', condition: 'KO', technicalRepOf: 's7' },
          ],
        },
        groups: [
          {
            id: 'g1',
            name: 'WT',
            subcolumns: [
              [10, 15],
              [10.2, 15.3],
              [12, 18],
              [12.1, 18.2],
            ],
          },
          {
            id: 'g2',
            name: 'KO',
            subcolumns: [
              [9, 30],
              [9.1, 30.4],
              [11, 34],
              [11.2, 34.1],
            ],
          },
        ],
        exclusions: [],
      };

      const grpCheck = validateStudyDesignForInference(groupedPseudo.design!, groupedPseudo, {
        kind: 'two_way_anova',
        method: 'ordinary_type3',
      });
      expect(grpCheck.ok).toBe(false);
      expect(grpCheck.code).toBe('DESIGN_PSEUDOREPLICATION_REFUSED');

      const survPseudo: SurvivalTable = {
        id: 't-surv-pseudo',
        name: 'Organoid Survival Wells',
        kind: 'survival',
        design: {
          schemaVersion: 'design.v1',
          source: 'user_confirmed',
          experimentalUnit: 'donor',
          unitVsCondition: 'nested',
          samples: [
            { sampleId: 'w1', unitId: 'D1', condition: 'Vehicle' },
            { sampleId: 'w2', unitId: 'D1', condition: 'Vehicle', technicalRepOf: 'w1' },
            { sampleId: 'w3', unitId: 'D2', condition: 'Vehicle' },
            { sampleId: 'w4', unitId: 'D3', condition: 'Drug' },
            { sampleId: 'w5', unitId: 'D3', condition: 'Drug', technicalRepOf: 'w4' },
            { sampleId: 'w6', unitId: 'D4', condition: 'Drug' },
          ],
        },
        arms: [
          {
            id: 'a1',
            name: 'Vehicle',
            times: [5, 6, 9],
            status: [1, 1, 1],
          },
          {
            id: 'a2',
            name: 'Drug',
            times: [14, 15, 18],
            status: [1, 0, 1],
          },
        ],
        exclusions: [],
      };

      const survCheck = validateStudyDesignForInference(survPseudo.design!, survPseudo, {
        kind: 'survival',
        comparisonTest: 'log_rank',
      });
      expect(survCheck.ok).toBe(false);
      expect(survCheck.code).toBe('DESIGN_PSEUDOREPLICATION_REFUSED');
    });
  });

  describe('SC-P1-1: 4PL/5PL curve-fit metrology diagnostics, fitQualityFlags & overflow safety', () => {
    it('flags incomplete 4PL curves with unbounded/extrapolated/collinear diagnostics and overflow-safe IC50', () => {
      const ws = createEmptyWorkspace({ id: 'ws-incomplete-4pl' });
      const xy: XYTable = {
        id: 't-inc',
        name: 'Incomplete Dose-Response',
        kind: 'xy',
        xTitle: 'log10([Drug] M)',
        xFormat: 'numbers',
        xValues: [-9, -8, -7, -6, -5],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [
          {
            id: 's1',
            name: 'Compound X',
            subcolumns: [[100, 99, 98, 95, 88]],
          },
        ],
        exclusions: [],
      };
      ws.tables.push(xy);
      ws.analyses.push({
        id: 'an-inc',
        name: '4PL Fit',
        sourceId: 't-inc',
        enabled: true,
        spec: {
          kind: 'nonlinear_regression',
          equationId: 'log_inhibitor_4pl',
          ciMethod: 'profile_likelihood',
        },
      });

      const evaluated = evaluateWorkspace(ws);
      expect(evaluated.errors['an-inc']).toBeUndefined();
      const res = evaluated.snapshot.results['an-inc'];
      expect(res?.kind).toBe('nonlinear_regression');
      if (res?.kind !== 'nonlinear_regression') return;

      const s = res.fits[0]!;
      expect(typeof s.stopReason).toBe('string');
      expect(typeof s.conditionNumber === 'number' || s.conditionNumber === null).toBe(true);
      expect(typeof s.illConditioned).toBe('boolean');
      expect(typeof s.rank).toBe('number');
      expect(s.fitQualityFlags).toBeDefined();
      expect(s.fitQualityFlags!.ec50OutsideDataRange).toBe(true);
      expect(
        s.fitQualityFlags!.unboundedParameters.length +
          s.fitQualityFlags!.wideCIParameters.length +
          (s.illConditioned ? 1 : 0),
      ).toBeGreaterThan(0);

      // Derived IC50 must NEVER overflow to Infinity (must be null or finite)
      const ic50 = s.derivedMetrics?.IC50;
      expect(ic50).toBeDefined();
      if (ic50?.ciUpper !== null && ic50?.ciUpper !== undefined) {
        expect(Number.isFinite(ic50.ciUpper)).toBe(true);
      }

      // Workspace guardrails include curve-fit diagnostics
      const diagCodes = new Set(evaluated.snapshot.diagnostics.map((d) => d.code));
      expect(
        diagCodes.has('unbounded_profile_ci') ||
          diagCodes.has('collinear_parameters') ||
          diagCodes.has('ambiguous_fit'),
      ).toBe(true);
    });

    it('surfaces zeroDegreesOfFreedom on 4-point 4PL and parametersAtBound when hitting box constraints', () => {
      const ws = createEmptyWorkspace({ id: 'ws-4pt-bound' });
      const xy: XYTable = {
        id: 't-4pt',
        name: '4-Point Bounded 4PL',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [-9, -7, -6, -4],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [
          {
            id: 's1',
            name: 'Bounded Series',
            subcolumns: [[100, 85, 30, 5]],
          },
        ],
        exclusions: [],
      };
      ws.tables.push(xy);
      ws.analyses.push({
        id: 'an-4pt',
        name: 'Bounded 4PL',
        sourceId: 't-4pt',
        enabled: true,
        spec: {
          kind: 'nonlinear_regression',
          equationId: 'log_inhibitor_4pl',
          constraints: {
            Bottom: { mode: 'bounded', min: 20, max: 50 },
          },
        },
      });

      const evaluated = evaluateWorkspace(ws);
      const res = evaluated.snapshot.results['an-4pt'];
      expect(res?.kind).toBe('nonlinear_regression');
      if (res?.kind !== 'nonlinear_regression') return;

      const s = res.fits[0]!;
      expect(s.df).toBe(0);
      expect(s.fitQualityFlags?.zeroDegreesOfFreedom).toBe(true);
      const bottomParam = s.parameters.find((p) => p.name === 'Bottom')!;
      expect(bottomParam.value).toBeCloseTo(20, 4);
      expect(bottomParam.atBound).toBe('min');
      expect(s.fitQualityFlags?.parametersAtBound.map((b) => b.name)).toContain('Bottom');
    });
  });

  describe('SC-P1-2: Scale-invariant 1/SD^2 zero-SD floor & LM stationarity check', () => {
    it('prevents 10^14x weight inversion across micro-scale (1e-6) and macro-scale (1e6) 1/SD^2 data', () => {
      const x = [-9, -8, -7, -6, -5, -4];
      const trueTop = 1e-6;
      const trueBottom = 1e-7;
      const trueLogIc50 = -6.5;
      const yMicro = x.map(
        (xi) => trueBottom + (trueTop - trueBottom) / (1 + Math.pow(10, xi - trueLogIc50)),
      );
      // Point 0 has SD = 0 (identical replicates), others have normal ~2% micro-scale SD = 2e-8
      const sdMicro = [0, 2e-8, 2e-8, 2e-8, 2e-8, 2e-8];
      const wMicro = Array.from(computeObservationWeights(x, yMicro, '1/SD2', sdMicro));
      const ratioMicro = Math.max(...wMicro) / Math.min(...wMicro);
      // Zero-SD point must NOT receive weight 1e12 while nonzero points get 1/(2e-8)^2 = 2.5e15 (3 orders inverted),
      // and total dynamic range must stay capped at <= 1e8.
      expect(ratioMicro).toBeLessThanOrEqual(1e8 + 1);
      expect(wMicro[0]!).toBeGreaterThanOrEqual(wMicro[1]!);

      // Fit perturbed micro-scale curve where point 0 has an erroneous bias + zero SD
      const yMicroBiased = [...yMicro];
      yMicroBiased[0] = trueTop * 1.15;
      const fitMicro = fitNonlinear(x, yMicroBiased, 'log_inhibitor_4pl', {
        weighting: '1/SD2',
        sd: sdMicro,
      });
      const logIc50Micro = fitMicro.parameters.LogIC50!;
      expect(Math.abs(logIc50Micro - trueLogIc50)).toBeLessThan(0.25);

      // Macro-scale (Y ~ 1e6, SD = [0, 2e4, ...]) must cap zero-SD weight instead of pinning 1e12 vs 2.5e-9 (4e20x!)
      const yMacro = yMicro.map((v) => v * 1e12);
      const sdMacro = [0, 2e4, 2e4, 2e4, 2e4, 2e4];
      const wMacro = Array.from(computeObservationWeights(x, yMacro, '1/SD2', sdMacro));
      const ratioMacro = Math.max(...wMacro) / Math.min(...wMacro);
      expect(ratioMacro).toBeLessThanOrEqual(1e8 + 1);
    });

    it('marks LM fit converged: false when damping collapses step or exceeds lambda > 1e16 away from a stationary point', () => {
      // Discontinuous barrier cliff right at a > 1 with exact analytic local Jacobian J = x:
      // every positive LM step a > 1 hits pred = 1e6 and is rejected while projected gradient cos(theta) = 1.0 != 0.
      const x = [1, 2, 3, 4];
      const y = [10, 20, 30, 40];
      const weights = new Float64Array([1, 1, 1, 1]);
      const lm = runLevenbergMarquardt(
        {
          nObs: x.length,
          nFree: 1,
          initialFree: new Float64Array([1]),
          lowerBounds: new Float64Array([-100]),
          upperBounds: new Float64Array([100]),
          baseWeights: weights,
          evalResiduals: (p, outRes) => {
            const a = p[0]!;
            for (let i = 0; i < x.length; i++) {
              const pred = a > 1 ? 1e6 : a * x[i]!;
              outRes[i] = y[i]! - pred;
            }
            return true;
          },
          evalJacobian: (_p, outJac) => {
            for (let i = 0; i < x.length; i++) {
              outJac[i] = x[i]!;
            }
            return true;
          },
        },
        weights,
      );
      expect(lm.stopReason).toMatch(/without reaching stationary point|lambda > 1e16|Maximum damping/i);
      expect(lm.converged).toBe(false);
    });
  });

  describe('SC-P1-3 & SC-P2-1: Dunn refusal on parametric stats, 2-way selected_pairs/vs_control & RM anchor', () => {
    it('refuses postHoc method="dunn" on parametric GroupStatsInput / 2-way RM ANOVA instead of mislabeling Bonferroni t', () => {
      expect(() =>
        runPostHoc(
          [
            { id: 'g1', name: 'A', n: 5, mean: 10, variance: 1.44 },
            { id: 'g2', name: 'B', n: 5, mean: 15, variance: 1.96 },
            { id: 'g3', name: 'C', n: 5, mean: 20, variance: 1.21 },
          ],
          { method: 'dunn' },
        ),
      ).toThrow(/Dunn.*nonparametric|rank-based/i);

      const ws = createEmptyWorkspace({ id: 'ws-rm2w-dunn' });
      const grp: GroupedTable = {
        id: 't-rm2w',
        name: '2-Way RM',
        kind: 'grouped',
        rowLabels: ['T0', 'T1'],
        subcolumnFormat: 'replicates',
        subcolumnCount: 3,
        groups: [
          {
            id: 'g1',
            name: 'Ctrl',
            subcolumns: [
              [10, 12],
              [11, 13],
              [12, 14],
            ],
          },
          {
            id: 'g2',
            name: 'Low',
            subcolumns: [
              [10, 18],
              [11, 19],
              [12, 20],
            ],
          },
          {
            id: 'g3',
            name: 'High',
            subcolumns: [
              [10, 25],
              [11, 26],
              [12, 27],
            ],
          },
        ],
        exclusions: [],
      };
      ws.tables.push(grp);
      ws.analyses.push({
        id: 'an-bad-dunn',
        name: 'Invalid Dunn on 2-way RM',
        sourceId: 't-rm2w',
        enabled: true,
        spec: {
          kind: 'two_way_anova',
          method: 'rm_row',
          postHoc: { method: 'dunn' },
        },
      });
      const evaluated = evaluateWorkspace(ws);
      expect(evaluated.errors['an-bad-dunn']).toMatch(/Dunn.*nonparametric|rank-based/i);
    });

    it('honors selectedPairs and controlGroupId inside within_rows and within_columns 2-way ANOVA slices', () => {
      const colData: Array<{ col: string; rows: [number[], number[]] }> = [
        { col: 'Vehicle', rows: [[10, 11, 10.5], [11, 12, 11.5]] },
        { col: 'Dose1', rows: [[12, 13, 12.5], [18, 19, 18.5]] },
        { col: 'Dose2', rows: [[14, 15, 14.5], [26, 27, 26.5]] },
        { col: 'Dose3', rows: [[15, 16, 15.5], [34, 35, 34.5]] },
      ];
      const rowLabels = ['0h', '24h'] as const;
      const obs: Array<{ row: string; col: string; y: number }> = [];
      for (const c of colData) {
        for (let r = 0; r < 2; r++) {
          for (const y of c.rows[r]!) {
            obs.push({ row: rowLabels[r]!, col: c.col, y });
          }
        }
      }

      // 4 groups -> all_pairs per row would be 6*2 = 12 comparisons; 1 selected pair per row must be 1*2 = 2!
      const selectedRes = twoWayAnovaType3(obs, {
        alpha: 0.05,
        postHoc: {
          method: 'sidak',
          family: 'within_rows',
          selectedPairs: [['Vehicle', 'Dose3']],
        },
      });
      expect(selectedRes.postHoc?.comparisons).toHaveLength(2);
      for (const comp of selectedRes.postHoc?.comparisons ?? []) {
        expect([comp.groupAName, comp.groupBName]).toContain('Vehicle');
        expect([comp.groupAName, comp.groupBName]).toContain('Dose3');
      }

      // Dunnett within_rows with explicit controlGroupId = 'Dose3' must compare against Dose3 (3*2 = 6 comparisons)
      const controlRes = twoWayAnovaType3(obs, {
        alpha: 0.05,
        postHoc: {
          method: 'dunnett',
          family: 'within_rows',
          controlGroupId: 'Dose3',
        },
      });
      expect(controlRes.postHoc?.comparisons).toHaveLength(6);
      for (const comp of controlRes.postHoc?.comparisons ?? []) {
        expect([comp.groupAName, comp.groupBName]).toContain('Dose3');
      }
    });

    it('preserves unshifted group means in rmOneWayAnova across large anchor offsets (SC-P2-1)', () => {
      const rm = rmOneWayAnova(
        [
          [1000.1, 1005.1, 1012.1],
          [1000.2, 1005.2, 1012.2],
          [1000.3, 1005.3, 1012.3],
          [1000.4, 1005.4, 1012.4],
        ],
        {
          conditionIds: ['t0', 't1', 't2'],
          conditionNames: ['Baseline', 'Post1', 'Post2'],
          postHoc: { method: 'tukey' },
        },
      );
      expect(rm.groupSummaries[0]!.mean).toBeCloseTo(1000.25, 6);
      expect(rm.groupSummaries[2]!.mean).toBeCloseTo(1012.25, 6);
      const post = rm.postHoc?.comparisons ?? [];
      const bVsP2 = post.find((c) => c.groupAId === 't0' && c.groupBId === 't2');
      expect(bVsP2).toBeDefined();
      expect(Math.abs(bVsP2!.meanDiff)).toBeCloseTo(12.0, 6);
    });
  });
});
