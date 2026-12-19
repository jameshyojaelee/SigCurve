import { describe, expect, it } from 'vitest';
import {
  CustomExpressionError,
  EQUATION_CATALOG,
  NIST_STRD_BENCHMARKS,
  applyTransformNode,
  applyTransformStep,
  compareLinearSlopesAncova,
  compareModels,
  compileCustomEquation,
  computeProfileLikelihoodCIs,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  demingRegression,
  evaluateExpression,
  evaluateGuardrails,
  evaluateWorkspace,
  extractParameterNames,
  fitGlobalNonlinear,
  fitNonlinearRegression,
  fitSimpleLinearRegression,
  formatSelfTestCertificateJson,
  formatSelfTestCertificateMarkdown,
  generateMethodsParagraph,
  generateWorkspaceMethodsSection,
  getEquation,
  interpolateUnknowns,
  listEquations,
  parseExpression,
  passingBablokRegression,
  runScientificSelfTest,
  type ColumnTable,
  type ContingencyTable,
  type EquationId,
  type GroupedTable,
  type MultipleVariablesTable,
  type NestedTable,
  type NonlinearRegressionResult,
  type SurvivalTable,
  type XYTable,
} from '../src/index.js';

describe('Safe Custom AST Parser (Zero eval / Function)', () => {
  it('enforces standard mathematical precedence, associativity, and functions', () => {
    expect(evaluateExpression('-x^2', { x: 3 })).toBe(-9);
    expect(evaluateExpression('2^-3', {})).toBeCloseTo(0.125, 12);
    expect(evaluateExpression('2^3^2', {})).toBe(512);
    expect(evaluateExpression('2**4 + 3 × 2 − 4 ÷ 2', {})).toBe(20);
    expect(evaluateExpression('Y = Bottom + (Top - Bottom) / (1 + 10^((LogEC50 - X) * Hill))', {
      Bottom: 0,
      Top: 100,
      LogEC50: -6,
      Hill: 1,
      X: -6,
    })).toBeCloseTo(50, 12);
    expect(evaluateExpression('min(10, max(2, sqrt(25), abs(-7)))', {})).toBe(7);
    expect(evaluateExpression('sin(pi / 2) + ln(e) + log10(1000) + pow(2, 5)', {})).toBeCloseTo(37, 12);
  });

  it('extracts free parameters cleanly without built-in constants or independent variable', () => {
    const parsed = parseExpression('f(x) = A * exp(-k * x) + C * pi + e');
    expect(parsed.lhs).toBe('f(x)');
    expect(extractParameterNames(parsed)).toEqual(['A', 'k', 'C']);
  });

  it('rejects injection attempts, prototype keys, unknown functions, and pathological nesting', () => {
    expect(() => parseExpression('process.exit(1)')).toThrow(CustomExpressionError);
    expect(() => parseExpression('eval("1+1")')).toThrow(CustomExpressionError);
    expect(() => parseExpression('Function("return 1")()')).toThrow(CustomExpressionError);
    expect(() => parseExpression('constructor(1)')).toThrow(CustomExpressionError);
    expect(() => parseExpression('toString(1)')).toThrow(CustomExpressionError);
    expect(() => parseExpression('valueOf(1)')).toThrow(CustomExpressionError);
    expect(() => parseExpression('hasOwnProperty(1)')).toThrow(CustomExpressionError);
    expect(() => parseExpression('__proto__(1)')).toThrow(CustomExpressionError);
    expect(() => parseExpression('__proto__ + x')).toThrow(CustomExpressionError);
    expect(() => parseExpression('prototype + x')).toThrow(CustomExpressionError);
    expect(() => parseExpression('globalThis + x')).toThrow(CustomExpressionError);
    expect(getEquation('constructor')).toBeUndefined();
    expect(getEquation('__proto__')).toBeUndefined();
    expect(getEquation('toString')).toBeUndefined();
    expect(() => parseExpression('1; 2')).toThrow(CustomExpressionError);
    expect(() => parseExpression('('.repeat(70) + 'x' + ')'.repeat(70))).toThrow(CustomExpressionError);
    expect(() => parseExpression('x + '.repeat(2000) + '1')).toThrow(CustomExpressionError);
  });
});

describe('Prism-Standard Equation Catalog & Nonlinear Regression Optimizer', () => {
  it('resolves all schema EquationIds and lists >= 35 built-in equations', () => {
    expect(listEquations().length).toBeGreaterThanOrEqual(35);
    const schemaEquationIds: Exclude<EquationId, 'deming' | 'passing_bablok' | 'custom'>[] = [
      'log_agonist_4pl',
      'log_inhibitor_4pl',
      'log_agonist_3pl',
      'log_inhibitor_3pl',
      'log_agonist_4pl_norm',
      'log_inhibitor_4pl_norm',
      'log_agonist_3pl_norm',
      'log_inhibitor_3pl_norm',
      'agonist_4pl',
      'inhibitor_4pl',
      'asymmetric_5pl',
      'biphasic_dose_response',
      'bell_shaped_dose_response',
      'gaddum_schild',
      'michaelis_menten',
      'allosteric_sigmoidal',
      'competitive_inhibition',
      'noncompetitive_inhibition',
      'uncompetitive_inhibition',
      'mixed_inhibition',
      'substrate_inhibition',
      'morrison_tight_binding',
      'kcat',
      'one_site_specific',
      'one_site_total',
      'two_site_specific',
      'one_site_fit_ki',
      'two_site_fit_ki',
      'association_kinetics',
      'dissociation_kinetics',
      'one_phase_decay',
      'two_phase_decay',
      'one_phase_association',
      'two_phase_association',
      'plateau_then_decay',
      'plateau_then_association',
      'exponential_growth',
      'logistic_growth',
      'gompertz_growth',
      'richards_growth',
      'gaussian_peak',
      'lorentzian_peak',
      'linear',
      'quadratic',
      'cubic',
    ];
    for (const id of schemaEquationIds) {
      expect(getEquation(id), `Expected equation alias "${id}" to resolve`).toBeDefined();
    }
    expect(Object.keys(EQUATION_CATALOG).length).toBeGreaterThanOrEqual(35);
  });

  it('converges to certified 128-bit NIST StRD values from both start1 and start2', () => {
    for (const bench of NIST_STRD_BENCHMARKS) {
      for (const [label, startVec] of [
        ['start1', bench.start1],
        ['start2', bench.start2],
      ] as const) {
        const init = Object.fromEntries(
          bench.equation.parameters.map((p, i) => [p.name, startVec[i]!]),
        );
        const fit = fitNonlinearRegression(bench.x, bench.y, bench.equation, {
          initialValues: init,
          multiStart: false,
          useDefaultBounds: false,
          maxIterations: 1200,
          tolerance: 1e-12,
        });
        expect(fit.converged, `${bench.id} (${label}) did not converge`).toBe(true);
        const relRssErr =
          Math.abs(fit.ssWeighted - bench.certifiedRSS) / Math.max(1e-15, bench.certifiedRSS);
        expect(relRssErr, `${bench.id} (${label}) RSS mismatch`).toBeLessThan(1e-6);
        for (let i = 0; i < bench.certifiedParams.length; i++) {
          const pName = bench.equation.parameters[i]!.name;
          const relPErr =
            Math.abs(fit.parameters[pName]! - bench.certifiedParams[i]!) /
            Math.max(1e-12, Math.abs(bench.certifiedParams[i]!));
          expect(relPErr, `${bench.id} (${label}) param ${pName}`).toBeLessThan(1e-5);
        }
      }
    }
  });

  it('fits multi-scale linear-X 4PL (EC50 = 1e-9 M, Top = 100) accurately', () => {
    const xs = [1e-12, 1e-11, 1e-10, 3e-10, 1e-9, 3e-9, 1e-8, 1e-7, 1e-6];
    const ys = xs.map((x) => 5 + 95 / (1 + Math.pow(1e-9 / x, 1.3)));
    const fit = fitNonlinearRegression(xs, ys, 'agonist_4pl');
    expect(fit.converged).toBe(true);
    expect(fit.parameters.Bottom).toBeCloseTo(5, 5);
    expect(fit.parameters.Top).toBeCloseTo(100, 5);
    expect(Math.abs(fit.parameters.EC50! - 1e-9) / 1e-9).toBeLessThan(1e-5);
    expect(fit.parameters.HillSlope).toBeCloseTo(1.3, 5);
  });

  it('fits 5PL asymmetric sigmoidal, Michaelis-Menten, and custom AST models accurately', () => {
    // 5PL
    const xs5 = [-9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5, -4.5, -4, -3.5];
    const logXb = -6.0 + Math.log10(Math.pow(2, 1 / 2.2) - 1) / 1.4;
    const ys5 = xs5.map((x) => 10 + 90 / Math.pow(1 + Math.pow(10, (logXb - x) * 1.4), 2.2));
    const fit5 = fitNonlinearRegression(xs5, ys5, 'asymmetric_5pl');
    expect(fit5.converged).toBe(true);
    expect(fit5.parameters.LogEC50).toBeCloseTo(-6.0, 4);
    expect(fit5.parameters.S).toBeCloseTo(2.2, 3);

    // Michaelis-Menten with 1/Y2 weighting schema form
    const xsMM = [1, 2, 5, 10, 25, 50, 100, 200];
    const ysMM = xsMM.map((x) => (120 * x) / (15 + x));
    const fitMM = fitNonlinearRegression(xsMM, ysMM, 'michaelis_menten', { weighting: '1/Y2' });
    expect(fitMM.parameters.Vmax).toBeCloseTo(120, 6);
    expect(fitMM.parameters.Km).toBeCloseTo(15, 6);

    // Custom AST equation
    const eq = compileCustomEquation('Y = A * exp(-k * X) + B');
    const xsC = [0, 1, 2, 3, 4, 5, 6, 8];
    const ysC = xsC.map((x) => 80 * Math.exp(-0.4 * x) + 12);
    const fitC = fitNonlinearRegression(xsC, ysC, eq, { initialValues: { A: 50, k: 0.2, B: 10 } });
    expect(fitC.parameters.A).toBeCloseTo(80, 5);
    expect(fitC.parameters.k).toBeCloseTo(0.4, 5);
    expect(fitC.parameters.B).toBeCloseTo(12, 5);
  });

  it('recovers true 4PL curve under gross pipetting outliers via Lorentzian ROUT robust fitting', () => {
    const xs = [-9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5, -4.5, -4, -3.5, -3];
    const ys = xs.map((x) => 5 + 95 / (1 + Math.pow(10, (-6.0 - x) * 1.2)));
    ys[2] = 95.0; // gross outlier on lower plateau
    ys[10] = 8.0; // gross outlier on upper plateau

    const robustFit = fitNonlinearRegression(xs, ys, 'log_agonist_4pl', {
      robustLoss: 'lorentzian',
      routQ: 0.01,
    });
    expect(Math.abs(robustFit.parameters.LogEC50! - -6.0)).toBeLessThan(0.05);
    expect(robustFit.routOutliers?.outlierIndices).toContain(2);
    expect(robustFit.routOutliers?.outlierIndices).toContain(10);
  });

  it('performs global shared-parameter fits, extra SS F-test, AICc, unknowns interpolation & ANCOVA', () => {
    const x = [-9, -8, -7, -6.5, -6, -5.5, -5, -4, -3];
    const f = (xv: number, ec: number) => 5 + 95 / (1 + Math.pow(10, (ec - xv) * 1.2));
    const yA = x.map((xv, i) => f(xv, -6.8) + (i % 2 === 0 ? 0.5 : -0.5));
    const yB = x.map((xv, i) => f(xv, -5.2) + (i % 2 === 0 ? -0.5 : 0.5));

    const nullShared = fitGlobalNonlinear(
      [
        { id: 'drugA', x, y: yA },
        { id: 'drugB', x, y: yB },
      ],
      'log_agonist_4pl',
      { sharedParameters: ['Bottom', 'Top', 'HillSlope', 'LogEC50'] },
    );
    const altShared = fitGlobalNonlinear(
      [
        { id: 'drugA', x, y: yA },
        { id: 'drugB', x, y: yB },
      ],
      'log_agonist_4pl',
      { sharedParameters: ['Bottom', 'Top', 'HillSlope'] },
    );
    const cmp = compareModels({
      nullModel: {
        name: 'Shared LogEC50',
        n: nullShared.totalN,
        nFreeParams: nullShared.nFreeParams,
        ssWeighted: nullShared.ssWeighted,
        df: nullShared.df,
      },
      altModel: {
        name: 'Distinct LogEC50',
        n: altShared.totalN,
        nFreeParams: altShared.nFreeParams,
        ssWeighted: altShared.ssWeighted,
        df: altShared.df,
      },
      method: 'extra_ss_f',
    });
    expect(cmp.preferredModel).toBe('alternative');
    expect(cmp.fTest!.pValue).toBeLessThan(1e-8);
    expect(cmp.probabilityAlternative).toBeGreaterThan(0.999);

    // Unknowns interpolation
    const singleFit = fitNonlinearRegression(x, yA, 'log_agonist_4pl');
    const yMid = 0.5 * (singleFit.parameters.Bottom! + singleFit.parameters.Top!);
    const interpX = interpolateUnknowns({
      direction: 'x_from_y',
      values: [yMid],
      equation: 'log_agonist_4pl',
      fit: singleFit,
      dataXRange: [-9, -3],
    });
    expect(interpX[0]!.interpolated).toBeCloseTo(singleFit.parameters.LogEC50!, 6);
    expect(interpX[0]!.ciLower).toBeLessThan(interpX[0]!.interpolated);
    expect(interpX[0]!.ciUpper).toBeGreaterThan(interpX[0]!.interpolated);

    // Simple linear & ANCOVA slope comparison
    const lx = [1, 2, 3, 4, 5, 6];
    const ly1 = lx.map((v) => 2 * v + 1);
    const ly2 = lx.map((v) => 4 * v + 1);
    const lin = fitSimpleLinearRegression(lx, ly1);
    expect(lin.slope).toBeCloseTo(2, 10);
    expect(lin.intercept).toBeCloseTo(1, 10);
    const anc = compareLinearSlopesAncova([
      { id: 's1', x: lx, y: ly1.map((v, i) => v + (i % 2 === 0 ? 0.1 : -0.1)) },
      { id: 's2', x: lx, y: ly2.map((v, i) => v + (i % 2 === 0 ? -0.1 : 0.1)) },
    ]);
    expect(anc.slopeTest.slopesDiffer).toBe(true);
    expect(anc.slopeTest.pValue).toBeLessThan(1e-5);
  });
});

describe('Asymmetrical Profile-Likelihood Confidence Intervals', () => {
  it('solves the exact SS_profile = SS_min * (1 + F_{1,df,1-alpha}/df) contour', () => {
    const xs = [1, 2, 5, 10, 20, 50, 100];
    const ys = [6.2, 13.5, 29.1, 46.8, 66.2, 87.5, 96.1];
    const fit = fitNonlinearRegression(xs, ys, 'michaelis_menten');
    const prof = computeProfileLikelihoodCIs(xs, ys, 'michaelis_menten', fit);

    expect(prof.hasUnbounded).toBe(false);
    const kmCI = prof.parameters.Km!;
    expect(kmCI.status).toBe('bounded');
    expect(kmCI.lower).not.toBeNull();
    expect(kmCI.upper).not.toBeNull();
    expect(kmCI.lower!).toBeLessThan(fit.parameters.Km!);
    expect(kmCI.upper!).toBeGreaterThan(fit.parameters.Km!);
    // Michaelis-Menten Km profile CI is right-skewed (upper width > lower width)
    expect(kmCI.asymmetryRatio!).toBeGreaterThan(1.0);

    // Independently verify SS_profile at lower and upper Km bounds equals ssTarget!
    for (const bound of [kmCI.lower!, kmCI.upper!]) {
      const refit = fitNonlinearRegression(xs, ys, 'michaelis_menten', {
        constraints: { Km: { fixed: bound } },
        multiStart: false,
      });
      const relErr = Math.abs(refit.ssWeighted - prof.ssTarget) / prof.ssTarget;
      expect(relErr).toBeLessThan(1e-6);
    }
  });

  it('cleanly classifies unconstrained upper plateaus as unbounded', () => {
    const xs = [-9, -8, -7, -6, -5, -4];
    const ys = [5.0, 5.05, 5.2, 6.0, 10.0, 32.0]; // purely concave-up; no upper plateau
    const fit = fitNonlinearRegression(xs, ys, 'log_agonist_4pl');
    const prof = computeProfileLikelihoodCIs(xs, ys, 'log_agonist_4pl', fit);

    expect(prof.hasUnbounded).toBe(true);
    expect(prof.unboundedParameters).toContain('Top');
    expect(prof.parameters.Top!.status).toBe('upper_unbounded');
    expect(prof.parameters.Top!.upper).toBeNull();
  });

  it('respects fixed parameters with status = fixed', () => {
    const xs = [-9, -8, -7, -6, -5, -4, -3];
    const ys = [0.2, 1.1, 9.5, 51.0, 90.2, 99.1, 100.4];
    const fit = fitNonlinearRegression(xs, ys, 'log_agonist_4pl', {
      constraints: { Bottom: { fixed: 0 } },
    });
    const prof = computeProfileLikelihoodCIs(xs, ys, 'log_agonist_4pl', fit, {
      constraints: { Bottom: { fixed: 0 } },
    });
    expect(prof.parameters.Bottom!.status).toBe('fixed');
    expect(prof.parameters.Bottom!.lower).toBe(0);
    expect(prof.parameters.Bottom!.upper).toBe(0);
  });
});

describe('Deming Type II & Passing-Bablok Method Comparison Regression', () => {
  it('matches exact Deming objective minimization across lambda values and OLS limits', () => {
    const x = [1.1, 2.3, 2.9, 4.2, 5.1, 6.4, 7.0, 8.3, 9.1, 10.2];
    const y = [2.6, 5.1, 6.8, 9.1, 11.4, 13.7, 15.2, 17.4, 19.3, 21.6];

    for (const lam of [0.5, 1.0, 2.0, 5.0]) {
      const dm = demingRegression(x, y, { varianceRatio: lam });
      expect(dm.lambda).toBe(lam);
      // Verify Deming optimality: perturbing slope slightly in either direction strictly increases Q(b)
      const qOf = (b: number) => {
        const mx = x.reduce((a, v) => a + v, 0) / x.length;
        const my = y.reduce((a, v) => a + v, 0) / y.length;
        const a = my - b * mx;
        let s = 0;
        for (let i = 0; i < x.length; i++) s += Math.pow(y[i]! - a - b * x[i]!, 2);
        return s / (b * b + lam);
      };
      const qOpt = qOf(dm.slope);
      expect(qOpt).toBeCloseTo(dm.ssWeighted, 10);
      expect(qOf(dm.slope + 1e-4)).toBeGreaterThan(qOpt);
      expect(qOf(dm.slope - 1e-4)).toBeGreaterThan(qOpt);
      expect(dm.slopeSE).toBeGreaterThan(0);
      expect(dm.slopeCI[0]).toBeLessThan(dm.slope);
      expect(dm.slopeCI[1]).toBeGreaterThan(dm.slope);
    }

    // Limit lambda -> Infinity approaches OLS Y on X
    const ols = fitSimpleLinearRegression(x, y);
    const dmHigh = demingRegression(x, y, { varianceRatio: 1e8 });
    expect(dmHigh.slope).toBeCloseTo(ols.slope, 6);
    expect(dmHigh.intercept).toBeCloseTo(ols.intercept, 6);
  });

  it('Passing-Bablok resists gross outliers and CUSUM detects nonlinearity', () => {
    const x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const y = x.map((v) => 1.5 * v + 2.0);
    y[10] = 90.0; // massive outlier

    const pb = passingBablokRegression(x, y);
    expect(pb.slope).toBeCloseTo(1.5, 6);
    expect(pb.intercept).toBeCloseTo(2.0, 6);
    expect(pb.cusum.linear).toBe(true);

    // Strongly quadratic data (n = 40) fails CUSUM linearity test (H = sqrt(n_eff)/4 > 1.36)
    const xNL = Array.from({ length: 40 }, (_, i) => i + 1);
    const yNL = xNL.map((v) => v * v);
    const pbNL = passingBablokRegression(xNL, yNL);
    expect(pbNL.cusum.linear).toBe(false);
    expect(pbNL.cusum.pValue).toBeLessThan(0.05);
  });
});

describe('Reactive Data Table Transforms (All 8 Steps + Non-Destructive Exclusions)', () => {
  const baseXY: XYTable = {
    id: 'tbl-xy',
    name: 'Dose Response',
    kind: 'xy',
    xFormat: 'numbers',
    xValues: [1e-9, 1e-8, 1e-7, 1e-6, 1e-5],
    subcolumnFormat: 'replicates',
    subcolumnCount: 1,
    series: [
      { id: 's1', name: 'Compound A', subcolumns: [[10, 25, 60, 95, 110]] },
    ],
    exclusions: [
      {
        id: 'ex-1',
        cellRef: { columnId: 's1', subcolumnIndex: 0, rowIndex: 4 },
        active: true,
        source: 'manual',
        reason: 'Saturated well',
        timestamp: '2026-01-01T00:00:00Z',
      },
    ],
  };

  it('applies log10, ln, normalize_0_100, baseline_subtract, fold_change, prune_rows & formula_col', () => {
    // 1. log10 on X
    const logX = applyTransformStep(baseXY, {
      id: 'st1',
      kind: 'log10',
      target: 'x',
    }) as XYTable;
    expect(logX.xValues[0]).toBeCloseTo(-9, 10);
    expect(logX.xValues[3]).toBeCloseTo(-6, 10);
    // Original table unchanged
    expect(baseXY.xValues[0]).toBe(1e-9);

    // 2. normalize_0_100 respects exclusion at row 4 (110 is excluded, so max = 95!)
    const norm = applyTransformStep(logX, {
      id: 'st2',
      kind: 'normalize_0_100',
      zeroDef: 'smallest_in_series',
      hundredDef: 'largest_in_series',
      outputScale: 'percent',
    }) as XYTable;
    expect(norm.series[0]!.subcolumns[0]![0]).toBeCloseTo(0, 10);
    expect(norm.series[0]!.subcolumns[0]![3]).toBeCloseTo(100, 10);
    // Excluded cell preserved untouched
    expect(norm.series[0]!.subcolumns[0]![4]).toBe(110);

    // 3. ln
    const lnTbl = applyTransformStep(baseXY, {
      id: 'st3',
      kind: 'ln',
      target: 'y',
    }) as XYTable;
    expect(lnTbl.series[0]!.subcolumns[0]![0]).toBeCloseTo(Math.log(10), 10);

    // 4. baseline_subtract
    const baseSub = applyTransformStep(baseXY, {
      id: 'st4',
      kind: 'baseline_subtract',
      mode: 'subtract',
      baselineSource: 'first_row',
    }) as XYTable;
    expect(baseSub.series[0]!.subcolumns[0]![0]).toBeCloseTo(0, 10);
    expect(baseSub.series[0]!.subcolumns[0]![2]).toBeCloseTo(50, 10);

    // 5. fold_change (log2)
    const colTbl: ColumnTable = {
      id: 'tbl-col',
      name: 'Fold',
      kind: 'column',
      exclusions: [],
      columns: [
        { id: 'ctrl', name: 'Control', values: [10, 10, 10] },
        { id: 'trt', name: 'Treated', values: [40, 20, 80] },
      ],
    };
    const fc = applyTransformStep(colTbl, {
      id: 'st5',
      kind: 'fold_change',
      controlSource: 'first_column',
      log2Output: true,
    }) as ColumnTable;
    expect(fc.columns[0]!.values[0]).toBeCloseTo(0, 10);
    expect(fc.columns[1]!.values).toEqual([2, 1, 3]);

    // 6. prune_rows remaps exclusions cleanly
    const pruned = applyTransformStep(baseXY, {
      id: 'st6',
      kind: 'prune_rows',
      mode: 'range',
      startRow: 2,
      endRow: 4,
    }) as XYTable;
    expect(pruned.xValues.length).toBe(3);
    expect(pruned.exclusions[0]!.cellRef.rowIndex).toBe(2);

    // 7. formula_col via safe AST
    const form = applyTransformStep(colTbl, {
      id: 'st7',
      kind: 'formula_col',
      outputColumnName: 'Ratio',
      expression: 'trt / ctrl + 1',
    }) as ColumnTable;
    expect(form.columns.length).toBe(3);
    expect(form.columns[2]!.values).toEqual([5, 3, 9]);
  });

  it('computes exact Livak 2^(-ddCt) qPCR transform on Grouped tables', () => {
    const qpcr: GroupedTable = {
      id: 'tbl-qpcr',
      name: 'QuantStudio qPCR',
      kind: 'grouped',
      rowLabels: ['GAPDH', 'IL6'],
      subcolumnFormat: 'replicates',
      subcolumnCount: 2,
      exclusions: [],
      groups: [
        // Calibrator: dCt(IL6) = 25 - 18 = 7 (mean = 7)
        { id: 'veh', name: 'Vehicle', subcolumns: [[18, 25], [18, 25]] },
        // Treated: dCt(IL6) = 23 - 18 = 5 => ddCt = -2 => 2^-(-2) = 4.0 fold-change!
        { id: 'stim', name: 'LPS', subcolumns: [[18, 23], [18, 23]] },
      ],
    };
    const res = applyTransformNode(qpcr, {
      id: 'tr-ddct',
      name: 'Livak Fold Change',
      sourceId: 'tbl-qpcr',
      enabled: true,
      steps: [
        {
          id: 's1',
          kind: 'ddCt',
          referenceGeneRowLabel: 'GAPDH',
          calibratorColumnId: 'veh',
          efficiency: 2.0,
          outputMode: 'fold_change',
        },
      ],
    }) as GroupedTable;

    expect(res.groups[0]!.subcolumns[0]![1]).toBeCloseTo(1.0, 10);
    expect(res.groups[1]!.subcolumns[0]![1]).toBeCloseTo(4.0, 10);
  });
});

describe('Reactive Analysis DAG, Guardrails & Methods Prose', () => {
  it('evaluates chained transforms, non-destructive exclusions, dirty incremental cache & all 15 analysis kinds', () => {
    const ws = createEmptyWorkspace({ id: 'ws-dag', name: 'Full DAG Verification' });

    // 1. XY table with linear concentrations & an excluded gross outlier
    const xyTable: XYTable = {
      id: 't-xy',
      name: 'IC50 Assay',
      kind: 'xy',
      xFormat: 'numbers',
      xValues: [1e-9, 1e-8, 1e-7, 3e-7, 1e-6, 3e-6, 1e-5, 1e-4, 1e-3],
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: [
        {
          id: 'drug1',
          name: 'Inhibitor X',
          subcolumns: [[100, 99, 92, 76, 52, 26, 10, 2, 999]],
        },
      ],
      exclusions: [
        {
          id: 'ex-out',
          cellRef: { columnId: 'drug1', subcolumnIndex: 0, rowIndex: 8 },
          active: true,
          source: 'rout',
          ruleDetail: 'ROUT (Q = 1.0%)',
          reason: 'Pipetting error',
          timestamp: '2026-01-01T00:00:00Z',
        },
      ],
    };

    // 2. Column table
    const colTable: ColumnTable = {
      id: 't-col',
      name: 'Treatment Groups',
      kind: 'column',
      exclusions: [],
      columns: [
        { id: 'c1', name: 'Ctrl', values: [10.1, 11.0, 9.8, 10.5, 10.2, 10.8] },
        { id: 'c2', name: 'Low', values: [13.9, 14.5, 14.1, 15.0, 14.3, 14.8] },
        { id: 'c3', name: 'High', values: [19.0, 18.4, 19.5, 18.8, 19.2, 18.9] },
      ],
    };

    // 3. Grouped table
    const grpTable: GroupedTable = {
      id: 't-grp',
      name: '2-Way Factorial',
      kind: 'grouped',
      rowLabels: ['WT', 'KO'],
      subcolumnFormat: 'replicates',
      subcolumnCount: 3,
      exclusions: [],
      groups: [
        { id: 'g-veh', name: 'Veh', subcolumns: [[10, 12], [11, 13], [10.5, 12.5]] },
        { id: 'g-drg', name: 'Drug', subcolumns: [[15, 22], [16, 23], [15.5, 22.5]] },
      ],
    };

    // 4. Nested table
    const nstTable: NestedTable = {
      id: 't-nst',
      name: 'Microscopy Nested',
      kind: 'nested',
      exclusions: [],
      groups: [
        {
          id: 'ng1',
          name: 'Ctrl',
          replicates: [
            { id: 'r1', name: 'Exp1', batchId: 'B1', values: [10.1, 10.3, 9.9] },
            { id: 'r2', name: 'Exp2', batchId: 'B2', values: [11.0, 11.2, 10.8] },
            { id: 'r3', name: 'Exp3', batchId: 'B3', values: [10.5, 10.4, 10.6] },
          ],
        },
        {
          id: 'ng2',
          name: 'Treated',
          replicates: [
            { id: 'r4', name: 'Exp1', batchId: 'B1', values: [15.1, 15.3, 14.9] },
            { id: 'r5', name: 'Exp2', batchId: 'B2', values: [16.2, 16.0, 16.4] },
            { id: 'r6', name: 'Exp3', batchId: 'B3', values: [15.6, 15.8, 15.4] },
          ],
        },
      ],
    };

    // 5. Contingency, Survival, MultipleVariables
    const contTable: ContingencyTable = {
      id: 't-cont',
      name: 'Responder 2x2',
      kind: 'contingency',
      rowLabels: ['Drug', 'Placebo'],
      exclusions: [],
      columns: [
        { id: 'resp', name: 'Response', counts: [14, 4] },
        { id: 'non', name: 'No Response', counts: [3, 15] },
      ],
    };

    const survTable: SurvivalTable = {
      id: 't-surv',
      name: 'Cohort Survival',
      kind: 'survival',
      exclusions: [],
      arms: [
        { id: 'a1', name: 'Control', times: [2, 4, 6, 8, 10, 12], status: [1, 1, 0, 1, 1, 0] },
        { id: 'a2', name: 'Treated', times: [5, 9, 12, 15, 18, 20], status: [1, 0, 1, 0, 1, 0] },
      ],
    };

    const mvTable: MultipleVariablesTable = {
      id: 't-mv',
      name: 'Biomarkers',
      kind: 'multiple_variables',
      exclusions: [],
      columns: [
        { id: 'm1', name: 'MarkerA', kind: 'numeric', values: [1, 2, 3, 4, 5, 6, 7, 8] },
        { id: 'm2', name: 'MarkerB', kind: 'numeric', values: [2.1, 4.0, 5.9, 8.2, 10.1, 11.8, 14.1, 16.0] },
        { id: 'm3', name: 'MarkerC', kind: 'numeric', values: [8, 7, 6, 5, 4, 3, 2, 1] },
        { id: 'grp', name: 'Arm', kind: 'categorical', values: ['A', 'A', 'A', 'A', 'B', 'B', 'B', 'B'] },
      ],
    };

    ws.tables = [xyTable, colTable, grpTable, nstTable, contTable, survTable, mvTable];
    ws.transforms = [
      {
        id: 'tr-logx',
        name: 'Log10 Concentration',
        sourceId: 't-xy',
        enabled: true,
        steps: [{ id: 's1', kind: 'log10', target: 'x' }],
      },
    ];
    ws.analyses = [
      { id: 'a-desc', name: 'Desc', sourceId: 't-col', enabled: true, spec: { kind: 'descriptive' } },
      { id: 'a-assump', name: 'Assump', sourceId: 't-col', enabled: true, spec: { kind: 'assumptions' } },
      { id: 'a-out', name: 'ROUT', sourceId: 't-col', enabled: true, spec: { kind: 'outliers', method: 'rout', qPercent: 1 } },
      { id: 'a-1s', name: '1-Sample', sourceId: 't-col', enabled: true, spec: { kind: 'one_sample_test', method: 'one_sample_t', hypotheticalMean: 10 } },
      { id: 'a-2s', name: 'Welch t', sourceId: 't-col', enabled: true, spec: { kind: 'two_sample_test', method: 'welch_t', groupAId: 'c1', groupBId: 'c3' } },
      { id: 'a-1w', name: '1W ANOVA', sourceId: 't-col', enabled: true, spec: { kind: 'one_way_anova', method: 'ordinary', postHoc: { method: 'tukey' } } },
      { id: 'a-2w', name: '2W ANOVA', sourceId: 't-grp', enabled: true, spec: { kind: 'two_way_anova', method: 'ordinary_type3' } },
      { id: 'a-reml', name: 'REML RM', sourceId: 't-col', enabled: true, spec: { kind: 'reml_mixed', design: 'one_way_rm' } },
      { id: 'a-nst', name: 'Nested t', sourceId: 't-nst', enabled: true, spec: { kind: 'nested_model', method: 'nested_t' } },
      { id: 'a-cont', name: 'Fisher', sourceId: 't-cont', enabled: true, spec: { kind: 'contingency', method: 'fisher_exact' } },
      { id: 'a-surv', name: 'KM', sourceId: 't-surv', enabled: true, spec: { kind: 'survival', comparisonTest: 'log_rank' } },
      { id: 'a-roc', name: 'ROC', sourceId: 't-col', enabled: true, spec: { kind: 'roc', controlColumnId: 'c1', caseColumnId: 'c3' } },
      { id: 'a-corr', name: 'Corr', sourceId: 't-mv', enabled: true, spec: { kind: 'correlation', method: 'pearson' } },
      { id: 'a-pca', name: 'PCA', sourceId: 't-mv', enabled: true, spec: { kind: 'pca', standardize: true, groupColumnId: 'grp' } },
      {
        id: 'a-nl',
        name: 'IC50 4PL',
        sourceId: 'tr-logx',
        enabled: true,
        spec: {
          kind: 'nonlinear_regression',
          equationId: 'log_inhibitor_4pl',
          ciMethod: 'profile_likelihood',
        },
      },
    ];
    ws.plots = [
      createDefaultPlotSpec({
        id: 'p-bar',
        name: 'Bad Bar Plot',
        sourceId: 't-col',
        kind: 'column',
        representation: 'bar_only',
        analysisIds: ['a-1w'],
      }),
    ];

    const eval1 = evaluateWorkspace(ws);
    expect(Object.keys(eval1.errors)).toEqual([]);
    expect(Object.keys(eval1.snapshot.results).length).toBe(15);

    const nlRes = eval1.snapshot.results['a-nl'] as NonlinearRegressionResult;
    expect(nlRes.fits[0]!.nPoints).toBe(8); // row 8 (999) was excluded!
    expect(nlRes.fits[0]!.nExcluded).toBe(1);
    const logIC50 = nlRes.fits[0]!.parameters.find((p) => p.name === 'LogIC50')!;
    expect(logIC50.value).toBeCloseTo(-6.0, 1);
    expect(logIC50.ciStatus).toBe('bounded');

    // Incremental dirty evaluation: mark ONLY t-col dirty -> a-nl must be skipped (cached)!
    const eval2 = evaluateWorkspace(ws, {
      previousSnapshot: eval1.snapshot,
      dirtyNodeIds: ['t-col'],
    });
    expect(eval2.skippedAnalysisIds).toContain('a-nl');
    expect(eval2.evaluatedAnalysisIds).toContain('a-1w');
    expect(eval2.evaluatedTransformIds).toEqual([]);

    // Guardrails: Weissgerber small-n bar warning + active exclusions audit badge!
    const codes = eval1.snapshot.diagnostics.map((d) => d.code);
    expect(codes).toContain('small_n_bar_hides_points');
    expect(codes).toContain('exclusions_active');
    const barDiag = eval1.snapshot.diagnostics.find((d) => d.code === 'small_n_bar_hides_points')!;
    expect(barDiag.quickFix?.actionType).toBe('set_plot_style');
    expect(barDiag.quickFix?.payload.representation).toBe('points_mean_sd');

    // Methods paragraphs include software version, exact test details, and exclusion provenance!
    const methods = generateWorkspaceMethodsSection(
      ws,
      eval1.snapshot.results,
      eval1.resolvedTables,
    );
    expect(methods.perAnalysis['a-nl']).toContain('profile-likelihood');
    expect(methods.perAnalysis['a-nl']).toContain('excluded non-destructively');
    expect(methods.perAnalysis['a-1w']).toContain("Tukey's");
    expect(methods.fullText).toContain('SigCurve');
  });

  it('triggers pseudoreplication, assumption violation, and unbounded profile CI guardrails with 1-click fixes', () => {
    const ws = createEmptyWorkspace({ id: 'ws-guard', name: 'Guardrails Check' });
    // High-n column table with metadata indicating 3 biological replicates -> pseudoreplication warning
    const pseudoCol: ColumnTable = {
      id: 't-pseudo',
      name: 'Single-cell fluorescence (pooled cells)',
      kind: 'column',
      metadata: { bioReplicates: 3, technicalReplicates: 25 },
      exclusions: [],
      columns: [
        { id: 'g1', name: 'Control', values: Array.from({ length: 30 }, (_, i) => (i < 15 ? 10 : 50)) },
        { id: 'g2', name: 'Treated', values: Array.from({ length: 30 }, (_, i) => (i < 15 ? 12 : 90)) },
      ],
    };
    const flatXY: XYTable = {
      id: 't-flat',
      name: 'Unconstrained Plateau',
      kind: 'xy',
      xFormat: 'numbers',
      xValues: [-9, -8, -7, -6, -5, -4],
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: [{ id: 's1', name: 'Partial', subcolumns: [[5.0, 5.05, 5.2, 6.0, 10.0, 32.0]] }],
      exclusions: [],
    };
    ws.tables = [pseudoCol, flatXY];
    ws.analyses = [
      { id: 'a-assump', name: 'Assumptions', sourceId: 't-pseudo', enabled: true, spec: { kind: 'assumptions' } },
      { id: 'a-t', name: 'Student t', sourceId: 't-pseudo', enabled: true, spec: { kind: 'two_sample_test', method: 'student_t' } },
      { id: 'a-nl-flat', name: 'Flat 4PL', sourceId: 't-flat', enabled: true, spec: { kind: 'nonlinear_regression', equationId: 'log_agonist_4pl', ciMethod: 'profile_likelihood' } },
    ];

    const out = evaluateWorkspace(ws);
    const diags = evaluateGuardrails({
      workspace: ws,
      resolvedTables: out.resolvedTables,
      results: out.snapshot.results,
    });
    const codes = new Set(diags.map((d) => d.code));
    expect(codes.has('suspected_pseudoreplication')).toBe(true);
    expect(codes.has('normality_violation')).toBe(true);
    expect(codes.has('homoscedasticity_violation')).toBe(true);
    expect(codes.has('unbounded_profile_ci')).toBe(true);

    const normFix = diags.find((d) => d.code === 'normality_violation' && d.targetId === 'a-t')?.quickFix;
    expect(normFix?.actionType).toBe('switch_analysis_method');
    expect(normFix?.payload.method).toBe('mann_whitney');

    const homoFix = diags.find((d) => d.code === 'homoscedasticity_violation' && d.targetId === 'a-t')?.quickFix;
    expect(homoFix?.payload.method).toBe('welch_t');

    const para = generateMethodsParagraph(ws.analyses[1]!, out.snapshot.results['a-t']!, {
      table: pseudoCol,
    });
    expect(para).toContain("Student's t-test");
  });
});

describe('In-App Scientific Self-Test & Verification Certificates', () => {
  it('passes all deterministic NIST StRD + R/SciPy golden benchmarks in < 500ms', () => {
    const report = runScientificSelfTest({ engineVersion: '0.1.0' });
    expect(report.passed).toBe(true);
    expect(report.failedChecks).toBe(0);
    expect(report.totalChecks).toBeGreaterThanOrEqual(40);
    expect(report.totalElapsedMs).toBeLessThan(500);

    const md = formatSelfTestCertificateMarkdown(report);
    expect(md).toContain('# SigCurve Scientific Verification Certificate');
    expect(md).toContain('Misra1a');
    expect(md).toContain('Lanczos3');
    expect(md).toContain('Hahn1');
    expect(md).toContain('PASS');

    const jsonStr = formatSelfTestCertificateJson(report);
    const parsed = JSON.parse(jsonStr) as typeof report;
    expect(parsed.passed).toBe(true);
    expect(parsed.totalChecks).toBe(report.totalChecks);
  });
});
