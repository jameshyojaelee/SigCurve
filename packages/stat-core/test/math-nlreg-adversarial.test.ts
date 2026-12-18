import { describe, expect, it } from 'vitest';
import {
  adjustBenjaminiHochberg,
  adjustBenjaminiKriegerYekutieli,
  adjustHolm,
  adjustHolmSidak,
  andersonDarling,
  applyTransformStep,
  bartlettTest,
  bonferroniPostHoc,
  compareModels,
  compareModelsAICc,
  compareRocCurvesDeLongPaired,
  compareRocCurvesDeLongUnpaired,
  compareSurvivalCurves,
  compileCustomEquation,
  computeProfileLikelihoodCIs,
  computeRocCurve,
  createCustomEquation,
  dunnettSf,
  dunnettT3,
  evaluateAnalysisNode,
  evaluateWorkspace,
  fitNonlinear,
  fitRemlOneWayRM,
  fitRemlTwoWayRM,
  gamesHowell,
  getEquation,
  interpolateXFromY,
  kaplanMeier,
  kruskalWallis,
  oneWayAnova,
  rmTwoWayMixedAnova,
  routOutliers,
  runRocAnalysis,
  tukeyHsd,
  twoWayAnovaType3,
  welchOneWayAnova,
  wilcoxonSignedRank,
  type AnalysisNode,
  type ColumnTable,
  type GroupedTable,
  type MultipleVariablesTable,
  type NestedTable,
  type NonlinearRegressionResult,
  type PartsOfWholeTable,
  type SigCurveWorkspace,
  type XYTable,
} from '../src/index.js';

describe('Adversarial NLReg Hardening Regressions', () => {
  it('1. Sub-micromolar (nM/pM) Profile-Likelihood CIs return exact non-zero-width intervals', () => {
    // Michaelis-Menten at Km = 1e-9 M (1 nM) vs scaled Km = 1
    const baseXs = [0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100];
    const noise = [0.4, -0.5, 0.3, -0.4, 0.6, -0.3, 0.5, -0.4, 0.2, -0.3];
    const ys = baseXs.map((x, i) => (100 * x) / (1 + x) + noise[i]!);

    const xsNm = baseXs.map((x) => x * 1e-9);
    const fitScaled = fitNonlinear(baseXs, ys, 'michaelis_menten');
    const ciScaled = computeProfileLikelihoodCIs(baseXs, ys, 'michaelis_menten', fitScaled);

    const fitNm = fitNonlinear(xsNm, ys, 'michaelis_menten');
    const ciNm = computeProfileLikelihoodCIs(xsNm, ys, 'michaelis_menten', fitNm);

    const kmNm = ciNm.parameters.Km!;
    const kmSc = ciScaled.parameters.Km!;
    expect(kmNm.status).toBe('bounded');
    expect(kmNm.lower).not.toBeNull();
    expect(kmNm.upper).not.toBeNull();
    expect(kmNm.lower!).toBeLessThan(kmNm.estimate);
    expect(kmNm.upper!).toBeGreaterThan(kmNm.estimate);
    expect(kmNm.lower! / (kmSc.lower! * 1e-9)).toBeCloseTo(1, 3);
    expect(kmNm.upper! / (kmSc.upper! * 1e-9)).toBeCloseTo(1, 3);
    expect(kmNm.asymmetryRatio).not.toBeNull();

    // Linear 4PL at EC50 = 1e-12 M (1 pM) — should NOT be falsely pinned at min bound
    const xPm = [1e-14, 3e-14, 1e-13, 3e-13, 1e-12, 3e-12, 1e-11, 3e-11, 1e-10, 3e-10];
    const yPm = xPm.map((x, i) => 10 + 90 / (1 + Math.pow(1e-12 / x, 1.2)) + (i % 2 === 0 ? 0.4 : -0.4));
    const fitPm = fitNonlinear(xPm, yPm, 'dose_response_4pl_linear_agonist');
    const ec50Param = fitPm.parameterList.find((p) => p.name === 'EC50')!;
    expect(ec50Param.atBound).toBe('none');
    expect(ec50Param.estimate / 1e-12).toBeCloseTo(1, 1);

    const ciPm = computeProfileLikelihoodCIs(xPm, yPm, 'dose_response_4pl_linear_agonist', fitPm);
    expect(ciPm.parameters.EC50!.status).toBe('bounded');
    expect(ciPm.parameters.EC50!.lower!).toBeLessThan(ciPm.parameters.EC50!.estimate);
    expect(ciPm.parameters.EC50!.upper!).toBeGreaterThan(ciPm.parameters.EC50!.estimate);
  });

  it('1b. Optimizer rejects inverted min > max bounds and guards 1/Y^2 at Y = 0', () => {
    const xs = [-9, -8, -7, -6, -5, -4, -3];
    const ys = xs.map((x) => 10 + 90 / (1 + Math.pow(10, -6 - x)));
    expect(() =>
      fitNonlinear(xs, ys, 'log_agonist_4pl', {
        constraints: { Bottom: { min: 50, max: 10 } },
      }),
    ).toThrow(/min.*exceeds max/i);

    const xsMM = [0, 1, 2, 5, 10, 20, 50];
    const ysMM = xsMM.map((x) => (100 * x) / (5 + x));
    const fitMM = fitNonlinear(xsMM, ysMM, 'michaelis_menten', { weighting: '1/Y^2' });
    expect(fitMM.weights[0]!).toBeLessThan(1e6); // NOT 1e24
    expect(fitMM.parameters.Vmax).toBeCloseTo(100, 4);
    expect(fitMM.parameters.Km).toBeCloseTo(5, 4);
  });

  it('2. interpolateXFromY handles nanomolar X and rejects vertical-asymptote poles / out-of-range Y', () => {
    // Nanomolar MM
    const xsNm = [1e-10, 3e-10, 1e-9, 3e-9, 1e-8, 3e-8, 1e-7];
    const ysNm = xsNm.map((x, i) => (100 * x) / (1e-9 + x) + (i % 2 === 0 ? 0.3 : -0.3));
    const fitNm = fitNonlinear(xsNm, ysNm, 'michaelis_menten');
    const [pt50] = interpolateXFromY([50], 'michaelis_menten', fitNm, [1e-10, 1e-7]);
    expect(pt50!.interpolated).toBeGreaterThan(0);
    expect(pt50!.interpolated / 1e-9).toBeCloseTo(1, 1);
    expect(Number.isFinite(pt50!.se)).toBe(true);
    expect(pt50!.se).toBeLessThan(1e-9);

    // Impossible Y on positive-domain MM (no convergence to pole x = -Km or negative X)
    const xsMM = [0, 1, 2, 5, 10, 20, 50];
    const ysMM = xsMM.map((x) => (100 * x) / (5 + x));
    const fitMM = fitNonlinear(xsMM, ysMM, 'michaelis_menten');
    const outOfRange = interpolateXFromY([-50, 150, 200], 'michaelis_menten', fitMM, [0, 50]);
    for (const pt of outOfRange) {
      expect(Number.isNaN(pt.interpolated)).toBe(true);
    }

    // Explicit pole inside domain on custom equation y = a / (x - b)
    const poleEq = compileCustomEquation('y = a / (x - b)');
    const fakeFit = fitNonlinear([0, 0.5, 1, 3, 3.5, 4], [-0.5, -2 / 3, -1, 1, 2 / 3, 0.5], poleEq, {
      constraints: { a: { fixed: 1 }, b: { fixed: 2 } },
    });
    const [polePt] = interpolateXFromY([0], poleEq, fakeFit, [0, 4]);
    expect(Number.isNaN(polePt!.interpolated)).toBe(true);
  });

  it('3. dose_response_5pl avoids expm1 overflow for S < 9.77e-4, and 4PL/3PL omit LogXb', () => {
    const eq5 = getEquation('dose_response_5pl')!;
    const yAtEc50 = eq5.evaluate(-6, [0, 100, -6, 1.2, 5e-4]);
    expect(yAtEc50).toBeCloseTo(50, 8);
    const derived5 = eq5.derivedParameters!({
      Bottom: 0,
      Top: 100,
      LogEC50: -6,
      HillSlope: 1.2,
      S: 5e-4,
    });
    expect(Number.isFinite(derived5.LogXb)).toBe(true);

    const xs = [-9, -8, -7, -6, -5, -4, -3];
    const ys = xs.map((x) => 10 + 90 / (1 + Math.pow(10, -6 - x)));
    const fit4 = fitNonlinear(xs, ys, 'dose_response_4pl_log_agonist');
    expect('LogXb' in fit4.derivedParameters).toBe(false);
    expect(fit4.derivedParameters.EC50).toBeCloseTo(1e-6, 9);

    const fit3 = fitNonlinear(xs, ys, 'dose_response_3pl_log_agonist');
    expect('LogXb' in fit3.derivedParameters).toBe(false);
    expect(fit3.derivedParameters.EC50).toBeCloseTo(1e-6, 9);
  });

  it('4. Robust IRLS (Lorentzian & Huber) + ROUT resist single extreme 1e5/1e6 outliers', () => {
    const xs = [-9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5, -4.5, -4, -3.5, -3];
    const cleanY = xs.map((x, i) => 10 + 90 / (1 + Math.pow(10, (-6.0 - x) * 1.2)) + (i % 2 === 0 ? 0.3 : -0.3));

    // (a) Single endpoint outlier y[12] = 1e5 — redescending losses (Lorentzian/Tukey) resist leverage-1 endpoint outliers
    const yEnd = [...cleanY];
    yEnd[12] = 1e5;
    for (const loss of ['lorentzian', 'tukey'] as const) {
      const fit = fitNonlinear(xs, yEnd, 'log_agonist_4pl', { robustLoss: loss, routQ: 0.01 });
      expect(Math.abs(fit.parameters.Top! - 100)).toBeLessThan(3);
      expect(Math.abs(fit.parameters.LogEC50! - -6.0)).toBeLessThan(0.1);
      expect(Math.abs(fit.parameters.HillSlope! - 1.2)).toBeLessThan(0.2);
      expect(fit.routOutliers?.outlierIndices).toEqual([12]);
    }

    // (b) Single mid-curve outlier y[6] = 1e6 — redescending losses (Lorentzian/Tukey) recover exact HillSlope = 1.2 and flag ONLY [6]
    const yMid = [...cleanY];
    yMid[6] = 1e6;
    for (const loss of ['lorentzian', 'tukey'] as const) {
      const fit = fitNonlinear(xs, yMid, 'log_agonist_4pl', { robustLoss: loss, routQ: 0.01 });
      expect(Math.abs(fit.parameters.HillSlope! - 1.2)).toBeLessThan(0.1);
      expect(Math.abs(fit.parameters.LogEC50! - -6.0)).toBeLessThan(0.05);
      expect(fit.routOutliers?.outlierIndices).toEqual([6]);
    }

    // (c) Huber on replicated 4PL with a 1e6 mid-curve outlier (non-redescending L1 tail resists when leverage < 0.5)
    const xsRep = xs.flatMap((x) => [x, x]);
    const yRep = xsRep.map((x, i) => 10 + 90 / (1 + Math.pow(10, (-6.0 - x) * 1.2)) + (i % 2 === 0 ? 0.3 : -0.3));
    yRep[12] = 1e6;
    const huberFit = fitNonlinear(xsRep, yRep, 'log_agonist_4pl', { robustLoss: 'huber', routQ: 0.01 });
    expect(Math.abs(huberFit.parameters.Top! - 100)).toBeLessThan(2);
    expect(Math.abs(huberFit.parameters.LogEC50! - -6.0)).toBeLessThan(0.05);
    expect(Math.abs(huberFit.parameters.HillSlope! - 1.2)).toBeLessThan(0.15);
    expect(huberFit.routOutliers?.outlierIndices).toEqual([12]);
  });

  it('5. Custom AST blocks Object.prototype identifiers and extracts t from f(t) = ...', () => {
    expect(() => createCustomEquation({ expression: 'toString * x + valueOf' })).toThrow(
      /Forbidden identifier/i,
    );
    expect(() => createCustomEquation({ expression: 'hasOwnProperty * x + 1' })).toThrow(
      /Forbidden identifier/i,
    );

    const eq = compileCustomEquation('f(t) = a * exp(-k * t)');
    expect(eq.parameters.map((p) => p.name)).toEqual(['a', 'k']);
    expect(eq.evaluate(2, [10, 0.5])).toBeCloseTo(10 * Math.exp(-1), 12);
  });

  it('6a. compareModels & compareModelsAICc handle -Infinity and all-+Infinity consistently', () => {
    // Noiseless altModel (ss = 0 -> aicc = -Infinity) vs noisy nullModel
    const cmpNeg = compareModels({
      nullModel: { id: 'null', name: 'Null', n: 10, nFreeParams: 2, ssWeighted: 1000, df: 8 },
      altModel: { id: 'alt', name: 'Alt', n: 10, nFreeParams: 3, ssWeighted: 0, df: 7 },
      method: 'aicc',
    });
    expect(cmpNeg.preferredModel).toBe('alternative');
    expect(cmpNeg.aicc.preferredModelId).toBe('alt');
    expect(cmpNeg.probabilityAlternative).toBe(1);
    expect(cmpNeg.aicc.models[1]!.deltaAICc).toBe(0);

    // Small-n all +Infinity (n = 5, k = 3 and k = 4 -> n - k - 1 <= 0)
    const aiccInf = compareModelsAICc([
      { id: 'm1', name: '3PL', n: 5, nFreeParams: 3, ssWeighted: 10 },
      { id: 'm2', name: '4PL', n: 5, nFreeParams: 4, ssWeighted: 2 },
    ]);
    expect(Number.isNaN(aiccInf.models[0]!.deltaAICc)).toBe(true);
    expect(Number.isNaN(aiccInf.models[0]!.akaikeWeight)).toBe(true);
    expect(Number.isNaN(aiccInf.probabilityPreferred)).toBe(true);
  });
});

describe('Adversarial DAG, Summary Tables & Exclusion Hardening Regressions', () => {
  it('6b. Transforms & descriptive extractor preserve mean_sd_n subcolumns (SD scaled, N untouched)', () => {
    const xySum: XYTable = {
      id: 'xy-sum',
      name: 'Summary XY',
      kind: 'xy',
      xFormat: 'numbers',
      xValues: [1, 2, 3],
      subcolumnFormat: 'mean_sd_n',
      subcolumnCount: 3,
      series: [
        {
          id: 's1',
          name: 'Drug',
          subcolumns: [
            [10, 50, 100], // Mean
            [1, 2, 3], // SD
            [3, 3, 3], // N
          ],
        },
      ],
      exclusions: [],
    };

    const logged = applyTransformStep(xySum, {
      id: 'st-log',
      kind: 'log10',
      target: 'y',
    }) as XYTable;
    expect(logged.series[0]!.subcolumns[0]![0]).toBeCloseTo(1, 12);
    expect(logged.series[0]!.subcolumns[0]![2]).toBeCloseTo(2, 12);
    // Delta-method SD on log10(y): SD / (Mean * ln(10))
    expect(logged.series[0]!.subcolumns[1]![0]).toBeCloseTo(1 / (10 * Math.LN10), 10);
    // N untouched!
    expect(logged.series[0]!.subcolumns[2]).toEqual([3, 3, 3]);

    const norm = applyTransformStep(xySum, {
      id: 'st-norm',
      kind: 'normalize_0_100',
      zeroDef: 'smallest_in_series',
      hundredDef: 'largest_in_series',
      outputScale: 'percent',
    }) as XYTable;
    // Anchors computed ONLY from Means [10, 50, 100] -> 10 -> 0%, 100 -> 100%
    expect(norm.series[0]!.subcolumns[0]![0]).toBeCloseTo(0, 10);
    expect(norm.series[0]!.subcolumns[0]![2]).toBeCloseTo(100, 10);
    // SD scaled by 100 / (100 - 10)
    expect(norm.series[0]!.subcolumns[1]![0]).toBeCloseTo(100 / 90, 10);
    expect(norm.series[0]!.subcolumns[2]).toEqual([3, 3, 3]);

    // Grouped summary table in descriptive analysis must not pool SD and N into values
    const grpSum: GroupedTable = {
      id: 'grp-sum',
      name: 'Grouped Summary',
      kind: 'grouped',
      rowLabels: ['Time 1', 'Time 2'],
      subcolumnFormat: 'mean_sd_n',
      subcolumnCount: 3,
      groups: [
        {
          id: 'g1',
          name: 'Treated',
          subcolumns: [
            [100, 120], // Mean
            [5, 6], // SD
            [4, 4], // N
          ],
        },
      ],
      exclusions: [],
    };
    const descNode: AnalysisNode = {
      id: 'a-desc',
      name: 'Desc',
      sourceId: 'grp-sum',
      enabled: true,
      spec: { kind: 'descriptive' },
    };
    const descRes = evaluateAnalysisNode(descNode, grpSum);
    expect(descRes.kind).toBe('descriptive');
    if (descRes.kind === 'descriptive') {
      expect(descRes.groups[0]!.n).toBe(2);
      expect(descRes.groups[0]!.mean).toBeCloseTo(110, 10);
    }
  });

  it('6c. Closes all CellExclusion leaks (Nested rep-ID, PartsOfWhole prune, XY __x__, formula_col overwrite, PCA group)', () => {
    // 1. NestedTable replicate-ID exclusion
    const nested: NestedTable = {
      id: 'nst-1',
      name: 'Nested',
      kind: 'nested',
      groups: [
        {
          id: 'g1',
          name: 'Ctrl',
          replicates: [{ id: 'rep-1', name: 'Donor 1', values: [10, 1000] }],
        },
      ],
      exclusions: [
        {
          id: 'ex-1',
          cellRef: { columnId: 'rep-1', subcolumnIndex: 0, rowIndex: 1 },
          active: true,
          source: 'manual',
          reason: 'artifact',
          timestamp: '2026-01-01T00:00:00Z',
        },
      ],
    };
    const loggedNested = applyTransformStep(nested, { id: 's1', kind: 'log10', target: 'columns' }) as NestedTable;
    expect(loggedNested.groups[0]!.replicates[0]!.values[1]).toBe(1000); // excluded cell untouched!

    // 2. PartsOfWholeTable prune_rows (drop_missing + range)
    const pow: PartsOfWholeTable = {
      id: 'pow-1',
      name: 'PoW',
      kind: 'parts_of_whole',
      slices: [
        { id: 's1', label: 'A', value: 10 },
        { id: 's2', label: 'B', value: 30 },
        { id: 's3', label: 'C', value: 60 },
      ],
      exclusions: [
        {
          id: 'ex-s1',
          cellRef: { columnId: 's1', subcolumnIndex: 0, rowIndex: 0 },
          active: true,
          source: 'manual',
          reason: 'excl s1',
          timestamp: '2026-01-01T00:00:00Z',
        },
        {
          id: 'ex-s2',
          cellRef: { columnId: 's2', subcolumnIndex: 0, rowIndex: 0 },
          active: true,
          source: 'manual',
          reason: 'excl s2',
          timestamp: '2026-01-01T00:00:00Z',
        },
      ],
    };
    const droppedPow = applyTransformStep(pow, { id: 'p1', kind: 'prune_rows', mode: 'drop_missing' }) as PartsOfWholeTable;
    expect(droppedPow.slices.map((s) => s.id)).toEqual(['s3']);

    const rangedPow = applyTransformStep(pow, {
      id: 'p2',
      kind: 'prune_rows',
      mode: 'range',
      startRow: 1,
      endRow: 2,
    }) as PartsOfWholeTable;
    expect(rangedPow.slices.map((s) => s.id)).toEqual(['s2', 's3']);
    // Slice s2's exclusion must be preserved after dropping row 0!
    expect(rangedPow.exclusions.some((ex) => ex.cellRef.columnId === 's2' && ex.active)).toBe(true);

    // 3. XYTable __x__ exclusion in descriptive analysis
    const xyExcl: XYTable = {
      id: 'xy-ex',
      name: 'XY Excl',
      kind: 'xy',
      xFormat: 'numbers',
      xValues: [1, 2, 3],
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: [{ id: 's1', name: 'Y', subcolumns: [[10, 9999, 20]] }],
      exclusions: [
        {
          id: 'ex-x',
          cellRef: { columnId: '__x__', subcolumnIndex: 0, rowIndex: 1 },
          active: true,
          source: 'manual',
          reason: 'bad conc',
          timestamp: '2026-01-01T00:00:00Z',
        },
      ],
    };
    const descXY = evaluateAnalysisNode(
      { id: 'a1', name: 'Desc', sourceId: 'xy-ex', enabled: true, spec: { kind: 'descriptive' } },
      xyExcl,
    );
    if (descXY.kind === 'descriptive') {
      expect(descXY.groups[0]!.n).toBe(2);
      expect(descXY.groups[0]!.mean).toBeCloseTo(15, 10);
      expect(descXY.groups[0]!.excluded).toBe(1);
    }

    // 4. formula_col overwriting existing column clears stale exclusions
    const colTbl: ColumnTable = {
      id: 'col-1',
      name: 'Col',
      kind: 'column',
      columns: [
        { id: 'c1', name: 'A', values: [1, 2, 3] },
        { id: 'c2', name: 'B', values: [10, 20, 30] },
      ],
      exclusions: [
        {
          id: 'ex-c2',
          cellRef: { columnId: 'c2', subcolumnIndex: 0, rowIndex: 1 },
          active: true,
          source: 'manual',
          reason: 'old',
          timestamp: '2026-01-01T00:00:00Z',
        },
      ],
    };
    const overwritten = applyTransformStep(colTbl, {
      id: 'f1',
      kind: 'formula_col',
      expression: 'A * 2',
      outputColumnName: 'B_new',
      targetColumnId: 'c2',
    }) as ColumnTable;
    expect(overwritten.exclusions.filter((ex) => ex.cellRef.columnId === 'c2')).toHaveLength(0);

    // 5. PCA groupColumnId respects exclusions
    const mvTbl: MultipleVariablesTable = {
      id: 'mv-1',
      name: 'MV',
      kind: 'multiple_variables',
      columns: [
        { id: 'grp', name: 'Group', kind: 'categorical', values: ['Ctrl', 'Ctrl', 'Drug', 'Drug'] },
        { id: 'v1', name: 'V1', kind: 'numeric', values: [1, 2, 10, 12] },
        { id: 'v2', name: 'V2', kind: 'numeric', values: [2, 1, 11, 13] },
      ],
      exclusions: [
        {
          id: 'ex-grp',
          cellRef: { columnId: 'grp', subcolumnIndex: 0, rowIndex: 0 },
          active: true,
          source: 'manual',
          reason: 'unknown label',
          timestamp: '2026-01-01T00:00:00Z',
        },
      ],
    };
    const pcaRes = evaluateAnalysisNode(
      {
        id: 'a-pca',
        name: 'PCA',
        sourceId: 'mv-1',
        enabled: true,
        spec: { kind: 'pca', standardize: true, groupColumnId: 'grp' },
      },
      mvTbl,
    );
    if (pcaRes.kind === 'pca') {
      expect(pcaRes.sampleGroups?.[0]).toBeNull();
      expect(pcaRes.sampleGroups?.[1]).toBe('Ctrl');
      expect(pcaRes.sampleGroups?.[2]).toBe('Drug');
    }
  });

  it('6d. Global fit stamps asymptotic ciMethod, real weights & adjustedRSquared, forwards sd/nReplicates in compareWith, and ddCt rejects missing explicit calibrator', () => {
    const xVals = [-9, -8, -7, -6, -5, -4, -3];
    const s1Mean = xVals.map((x, i) => 10 + 90 / (1 + Math.pow(10, -6.5 - x)) + (i % 2 === 0 ? 0.5 : -0.5));
    const s2Mean = xVals.map((x, i) => 10 + 90 / (1 + Math.pow(10, -5.5 - x)) + (i % 2 === 0 ? -0.5 : 0.5));
    const xyTbl: XYTable = {
      id: 'xy-glob',
      name: 'Global SD2',
      kind: 'xy',
      xFormat: 'numbers',
      xValues: xVals,
      subcolumnFormat: 'mean_sd_n',
      subcolumnCount: 3,
      series: [
        { id: 's1', name: 'Drug A', subcolumns: [s1Mean, [10, 10, 10, 10, 10, 10, 10], [4, 4, 4, 4, 4, 4, 4]] },
        { id: 's2', name: 'Drug B', subcolumns: [s2Mean, [10, 10, 10, 10, 10, 10, 10], [4, 4, 4, 4, 4, 4, 4]] },
      ],
      exclusions: [],
    };
    const nlNode: AnalysisNode = {
      id: 'a-glob',
      name: 'Global Fit',
      sourceId: 'xy-glob',
      enabled: true,
      spec: {
        kind: 'nonlinear_regression',
        equationId: 'dose_response_4pl_log_agonist',
        weighting: '1/SD2',
        ciMethod: 'profile_likelihood',
        constraints: {
          Bottom: { mode: 'shared' },
          Top: { mode: 'shared' },
        },
        compareWith: { mode: 'shared_parameters', method: 'extra_ss_f' },
      },
    };
    const res = evaluateAnalysisNode(nlNode, xyTbl) as NonlinearRegressionResult;
    expect(res.ciMethod).toBe('asymptotic');
    // Weight is n / SD^2 = 4 / 100 = 0.04 (NOT hardcoded 1!)
    expect(res.fits[0]!.residuals[0]!.weight).toBeCloseTo(0.04, 8);
    expect(res.fits[0]!.adjustedRSquared).not.toBeCloseTo(res.globalFit!.rSquared, 12);
    // compareWith forwarded sd & nReplicates so SSRs are on identical weight scale
    // (before fix, missing sd/nReplicates inflated alt SSR 25x -> bogus F=0, p=1, deltaAicc=+75.4!)
    expect(res.modelComparison).toBeDefined();
    expect(res.modelComparison!.fStatistic).toBeGreaterThan(0);
    expect(res.modelComparison!.deltaAicc).toBeLessThan(35);

    // ddCt missing explicit calibratorGroupName must NOT fall back to Group 0
    const qpcr: GroupedTable = {
      id: 'qpcr-1',
      name: 'qPCR',
      kind: 'grouped',
      rowLabels: ['GAPDH', 'IL6'],
      subcolumnFormat: 'replicates',
      subcolumnCount: 2,
      groups: [
        { id: 'g1', name: 'Vehicle', subcolumns: [[18, 22], [18.1, 22.1]] },
        { id: 'g2', name: 'Treated', subcolumns: [[18, 20], [18.1, 20.1]] },
      ],
      exclusions: [],
    };
    const badCal = applyTransformStep(qpcr, {
      id: 'dd1',
      kind: 'ddCt',
      referenceGeneRowLabel: 'GAPDH',
      calibratorGroupName: 'NonExistentCalibrator',
      outputMode: 'fold_change',
    }) as GroupedTable;
    expect(badCal.groups[0]!.subcolumns[0]![1]).toBeNull();
    expect(badCal.groups[1]!.subcolumns[0]![1]).toBeNull();

    // Workspace DAG evaluation clones tables so caller mutation doesn't corrupt resolvedTables
    const ws: SigCurveWorkspace = {
      schemaVersion: '1.0.0',
      id: 'ws-immut',
      name: 'Immut',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      tables: [qpcr],
      transforms: [],
      analyses: [],
      plots: [],
      layouts: [],
      provenance: [],
    };
    const ev = evaluateWorkspace(ws);
    expect(ev.resolvedTables['qpcr-1']).not.toBe(qpcr);
  });
});

describe('Adversarial Biostatistics & Math Guards Regressions', () => {
  it('7a. andersonDarling rejects extreme non-normality & bartlettTest handles all-zero variance', () => {
    const skewed = Array.from({ length: 2000 }, (_, i) => Math.exp((i + 1) / 200));
    const ad = andersonDarling(skewed);
    expect(ad.a2Star).toBeGreaterThan(13);
    expect(ad.pValue).toBe(0);
    expect(ad.passed).toBe(false);

    const bart = bartlettTest([
      [5, 5, 5],
      [5, 5, 5],
    ]);
    expect(Number.isNaN(bart.chi2)).toBe(true);
    expect(Number.isNaN(bart.pValue)).toBe(true);
    expect(bart.passed).toBe(false);
  });

  it('7b. Post-hoc guards df <= 0 / NaN and multiplicity adjusters preserve NaN over finite m', () => {
    const groupsWithN1 = [
      { id: 'A', name: 'A', values: [1] },
      { id: 'B', name: 'B', values: [2, 3, 4] },
      { id: 'C', name: 'C', values: [5, 6, 7] },
    ];
    for (const res of [gamesHowell(groupsWithN1), dunnettT3(groupsWithN1)]) {
      const avb = res.comparisons.find((c) => c.groupAId === 'A' && c.groupBId === 'B')!;
      expect(Number.isNaN(avb.adjustedPValue)).toBe(true);
      expect(avb.significant).toBe(false);
      expect(avb.stars).toBe('ns');
    }

    const allN1 = [
      { id: 'A', name: 'A', values: [1] },
      { id: 'B', name: 'B', values: [5] },
    ];
    for (const res of [tukeyHsd(allN1), bonferroniPostHoc(allN1)]) {
      expect(Number.isNaN(res.comparisons[0]!.adjustedPValue)).toBe(true);
      expect(res.comparisons[0]!.significant).toBe(false);
      expect(res.comparisons[0]!.stars).toBe('ns');
    }

    // Multiplicity adjusters preserve NaN and adjust over finite m = 3
    const pWithNaN = [0.01, Number.NaN, 0.2, 0.04];
    const holm = adjustHolm(pWithNaN);
    expect(holm[0]).toBeCloseTo(0.03, 12);
    expect(Number.isNaN(holm[1])).toBe(true);
    expect(holm[2]).toBeCloseTo(0.2, 12);
    expect(holm[3]).toBeCloseTo(0.08, 12);

    const hs = adjustHolmSidak(pWithNaN);
    expect(Number.isNaN(hs[1])).toBe(true);
    expect(hs[0]).toBeCloseTo(1 - Math.pow(1 - 0.01, 3), 12);

    const bh = adjustBenjaminiHochberg(pWithNaN);
    expect(Number.isNaN(bh[1])).toBe(true);
    expect(bh[0]).toBeCloseTo(0.03, 12);

    const bky = adjustBenjaminiKriegerYekutieli(pWithNaN, 0.05);
    expect(Number.isNaN(bky.qValues[1])).toBe(true);
    expect(bky.discoveries[1]).toBe(false);
  });

  it('7c. ANOVA guards zero-variance Welch, empty post-hoc groups, empty RM between-groups, and 0-df missing cells', () => {
    const welch = welchOneWayAnova([
      { id: 'A', name: 'A', values: [5, 5, 5] },
      { id: 'B', name: 'B', values: [4.9, 5.1, 5.0] },
      { id: 'C', name: 'C', values: [4.8, 5.3, 5.0] },
    ]);
    expect(Number.isNaN(welch.omnibus.statistic)).toBe(true);
    expect(Number.isNaN(welch.omnibus.pValue)).toBe(true);
    expect(welch.omnibus.significant).toBe(false);

    // Empty group filtered out of post-hoc in 1-way ANOVA and Kruskal-Wallis
    const anovaRes = oneWayAnova(
      [
        { id: 'A', name: 'A', values: [1, 2, 3] },
        { id: 'B', name: 'B', values: [] },
        { id: 'C', name: 'C', values: [4, 5, 6] },
      ],
      { postHoc: { method: 'tukey' } },
    );
    expect(anovaRes.postHoc?.comparisons).toHaveLength(1);
    expect(anovaRes.postHoc!.comparisons[0]!.adjustedPValue).toBeCloseTo(anovaRes.omnibus.pValue, 6);

    const kwRes = kruskalWallis(
      [
        { id: 'A', name: 'A', values: [1, 2, 3] },
        { id: 'B', name: 'B', values: [] },
        { id: 'C', name: 'C', values: [10, 11, 12] },
      ],
      { postHoc: { method: 'dunn' } },
    );
    expect(kwRes.postHoc?.comparisons).toHaveLength(1);

    // rmTwoWayMixedAnova empty between-group returns cleanly without singular bogus F
    const rmMixed = rmTwoWayMixedAnova({
      subjects: [
        { subjectId: 'S1', betweenGroup: 'G1', withinValues: [1, 2, 3] },
        { subjectId: 'S2', betweenGroup: 'G1', withinValues: [2, 3, 4] },
      ],
      betweenLevels: ['G1', 'G2'],
      withinLevels: ['T1', 'T2', 'T3'],
      method: 'rm_row',
    });
    expect(rmMixed.effects).toEqual([]);

    // twoWayAnovaType3 missing cell (R2, C2) -> 0-df aliased effects report df = 0, pValue = NaN
    const tw = twoWayAnovaType3(
      [
        { row: 'R1', col: 'C1', y: 10 },
        { row: 'R1', col: 'C1', y: 11 },
        { row: 'R1', col: 'C2', y: 15 },
        { row: 'R1', col: 'C2', y: 16 },
        { row: 'R2', col: 'C1', y: 20 },
        { row: 'R2', col: 'C1', y: 21 },
      ],
      { rowLevels: ['R1', 'R2'], colLevels: ['C1', 'C2'] },
    );
    const inter = tw.effects.find((e) => e.source === 'interaction')!;
    expect(inter.df).toBe(0);
    expect(Number.isNaN(inter.pValue!)).toBe(true);
    expect(inter.significant).toBe(false);
  });

  it('7d. ROC guards empty DeLong, honors direction/flip & paired NaN alignment, and avoids -Infinity youdenJ', () => {
    const emptyPaired = compareRocCurvesDeLongPaired([], [], []);
    expect(Number.isNaN(emptyPaired.z)).toBe(true);
    expect(Number.isNaN(emptyPaired.pValue)).toBe(true);
    expect(emptyPaired.significant).toBe(false);

    const emptyUnpaired = compareRocCurvesDeLongUnpaired([], [], [1, 2], [3, 4]);
    expect(Number.isNaN(emptyUnpaired.pValue)).toBe(true);
    expect(emptyUnpaired.significant).toBe(false);

    // Direction = 'auto': Curve A flipped (AUC=1.0), Curve B unflipped (AUC=0.82) -> aucDiff = +0.18
    const rocAuto = runRocAnalysis(
      [
        { id: 'A', name: 'A', controls: [10, 11, 12, 13, 14], cases: [1, 2, 3, 4, 5] },
        { id: 'B', name: 'B', controls: [1, 2, 3, 4, 5], cases: [3, 4, 5, 6, 7] },
      ],
      { direction: 'auto' },
    );
    expect(rocAuto.curves[0]!.auc).toBeCloseTo(1.0, 12);
    expect(rocAuto.curves[1]!.auc).toBeCloseTo(0.82, 12);
    expect(rocAuto.comparison!.aucDiff).toBeCloseTo(0.18, 12);

    // Paired comparison with misaligned NaNs keeps paired subjects aligned
    const rocPaired = runRocAnalysis(
      [
        { id: 'A', name: 'A', controls: [Number.NaN, 1, 2, 3, 4], cases: [5, 6, 7, 8, 9] },
        { id: 'B', name: 'B', controls: [1, 2, 3, 4, Number.NaN], cases: [5, 6, 7, 8, 9] },
      ],
      { direction: 'higher_is_positive', pairedComparison: true },
    );
    expect(rocPaired.comparison!.aucDiff).toBeCloseTo(0, 12);

    // All-tied scores yield finite youdenJ = 0
    const tied = computeRocCurve([5, 5, 5], [5, 5, 5]);
    expect(Number.isFinite(tied.optimalCutoff.youdenJ)).toBe(true);
    expect(tied.optimalCutoff.youdenJ).toBe(0);
  });

  it('7e. REML handles high-ICC theta > 1e6, rank-deficient empty cells, within_columns post-hoc, and N <= K', () => {
    // High-ICC 1-way RM (baselines 10000..40000, B = A + 1.00 +/- 0.015)
    const obsHighIcc = [
      { subject: 'S1', condition: 'A', y: 10000 },
      { subject: 'S1', condition: 'B', y: 10001.01 },
      { subject: 'S2', condition: 'A', y: 20000 },
      { subject: 'S2', condition: 'B', y: 20000.99 },
      { subject: 'S3', condition: 'A', y: 30000 },
      { subject: 'S3', condition: 'B', y: 30001.015 },
      { subject: 'S4', condition: 'A', y: 40000 },
      { subject: 'S4', condition: 'B', y: 40000.985 },
    ];
    const remlHigh = fitRemlOneWayRM(obsHighIcc);
    expect(remlHigh.converged).toBe(true);
    expect(remlHigh.remlLogLik).toBeGreaterThan(-30);
    expect(remlHigh.varianceComponents[0]!.variance).toBeGreaterThan(1e8);
    expect(remlHigh.varianceComponents[1]!.variance).toBeLessThan(1e-2);
    expect(remlHigh.fixedEffects[0]!.pValue).toBeLessThan(1e-4);

    // N <= K returns cleanly with converged: false instead of throwing
    const remlSmall = fitRemlOneWayRM([
      { subject: 'S1', condition: 'A', y: 1 },
      { subject: 'S1', condition: 'B', y: 2 },
    ]);
    expect(remlSmall.converged).toBe(false);
    expect(Number.isNaN(remlSmall.fixedEffects[0]!.pValue)).toBe(true);

    // 2x2 REML with empty cell (R2, C2) -> converged: false, NaN F/p
    const remlEmpty = fitRemlTwoWayRM(
      [
        { subject: 'S1', row: 'R1', col: 'C1', y: 10 },
        { subject: 'S2', row: 'R1', col: 'C1', y: 11 },
        { subject: 'S1', row: 'R1', col: 'C2', y: 15 },
        { subject: 'S2', row: 'R1', col: 'C2', y: 16 },
        { subject: 'S1', row: 'R2', col: 'C1', y: 20 },
        { subject: 'S2', row: 'R2', col: 'C1', y: 21 },
      ],
      { design: 'two_way_rm_row', rowLevels: ['R1', 'R2'], colLevels: ['C1', 'C2'] },
    );
    expect(remlEmpty.converged).toBe(false);
    expect(Number.isNaN(remlEmpty.fixedEffects[0]!.pValue)).toBe(true);

    // 2x2 REML within_columns post-hoc returns 2 column-sliced comparisons (not 6 all-pairs)
    const reml2w = fitRemlTwoWayRM(
      [
        { subject: 'S1', row: 'R1', col: 'C1', y: 10 },
        { subject: 'S2', row: 'R1', col: 'C1', y: 11 },
        { subject: 'S3', row: 'R1', col: 'C1', y: 9 },
        { subject: 'S1', row: 'R2', col: 'C1', y: 20 },
        { subject: 'S2', row: 'R2', col: 'C1', y: 22 },
        { subject: 'S3', row: 'R2', col: 'C1', y: 19 },
        { subject: 'S4', row: 'R1', col: 'C2', y: 12 },
        { subject: 'S5', row: 'R1', col: 'C2', y: 13 },
        { subject: 'S6', row: 'R1', col: 'C2', y: 11 },
        { subject: 'S4', row: 'R2', col: 'C2', y: 30 },
        { subject: 'S5', row: 'R2', col: 'C2', y: 31 },
        { subject: 'S6', row: 'R2', col: 'C2', y: 29 },
      ],
      {
        design: 'two_way_rm_row',
        rowLevels: ['R1', 'R2'],
        colLevels: ['C1', 'C2'],
        postHoc: { method: 'tukey', family: 'within_columns' },
      },
    );
    expect(reml2w.postHoc?.family).toBe('within_columns');
    expect(reml2w.postHoc?.comparisons).toHaveLength(2);
  });

  it('7f. dunnettSf df < 1 accuracy, KM Brookmeyer-Crowley CI, Wilcoxon Pratt HL CI, and scale-invariant ROUT', () => {
    // dunnettSf(5, [sqrt(0.5), sqrt(0.5)], 0.5, true) vs exact R adaptive quadrature 0.34806
    const pDunnett = dunnettSf(5, [Math.SQRT1_2, Math.SQRT1_2], 0.5, true);
    expect(pDunnett).toBeCloseTo(0.34806, 4);

    // Kaplan-Meier medianCiUpper = null when upper CI never crosses 0.5 before S(t) = 0
    const km = kaplanMeier([1, 2, 3, 5], [1, 1, 0, 1]);
    expect(km.medianSurvival).toBeCloseTo(3.5, 12);
    expect(km.medianCiLower).toBe(1);
    expect(km.medianCiUpper).toBeNull();

    // compareSurvivalCurves with an empty arm uses df = activeArms - 1
    const lr = compareSurvivalCurves([
      { id: 'A', name: 'A', times: [1, 2, 3], status: [1, 1, 1] },
      { id: 'B', name: 'B', times: [], status: [] },
      { id: 'C', name: 'C', times: [4, 5, 6], status: [1, 1, 1] },
    ]);
    expect(lr.df).toBe(1);

    // Wilcoxon signed-rank Pratt mode HL CI matches nzDiffs scale (not collapsed to [1, 10])
    const zeros = Array.from({ length: 20 }, () => 0);
    const vals = [...zeros, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const wWilc = wilcoxonSignedRank(
      vals.map(() => 0),
      vals,
      { zeroHandling: 'wilcoxon' },
    );
    const wPratt = wilcoxonSignedRank(
      vals.map(() => 0),
      vals,
      { zeroHandling: 'pratt' },
    );
    expect(wPratt.ciLower).toBeCloseTo(wWilc.ciLower, 10);
    expect(wPratt.ciUpper).toBeCloseTo(wWilc.ciUpper, 10);

    // Scale-invariant ROUT on sub-fM values
    const tiny = [1e-16, 2e-16, 3e-16, 4e-16, 5e-16, 1e-12];
    expect(routOutliers(tiny, 1.0).outlierIndices).toEqual([5]);
  });
});
