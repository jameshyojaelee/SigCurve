/**
 * Regression suite for Phase 2 NLReg Equations, Custom AST & Method-Comparison fixes:
 *  - NL-BUG-04: Offset/calendar-year X in logistic_growth, gompertz_growth, one_phase_association
 *  - NL-BUG-11: dose_response_bell_shaped sign bounds, non-crossing limbs, and multi-start seeds
 *  - NL-BUG-06: Passing-Bablok shifted-median overflow when true slope < -1
 *  - NL-BUG-12: Deming Fuller (1987) analytical SE formula
 *  - NL-BUG-13: Passing-Bablok CUSUM tied D_i grouping & data-scaled epsLine
 *  - NL-BUG-14: Deming jackknife graceful skip on leverage-1 LOO subfit (sxx = 0)
 *  - NL-BUG-15: Custom AST arctan/arcsin/arccos aliases & multi-predictor rejection
 *  - NL-BUG-16: Growth derivedParameters, richards_growth, morrison_tight_binding, blandAltman, schema trendScores
 */

import { describe, expect, it } from 'vitest';
import {
  CustomExpressionError,
  EQUATION_CATALOG,
  compileCustomEquation,
  createCustomEquation,
  evaluateExpression,
  fitNonlinear,
  fitSimpleLinearRegression,
  getEquation,
  parseExpression,
} from '../src/nlreg/index.js';
import {
  blandAltman,
  demingRegression,
  passingBablokRegression,
} from '../src/nlreg/deming.js';
import { AnalysisSpecSchema, EquationIdSchema } from '../src/schema/zod.js';
import type { EquationId, SurvivalAnalysisSpec } from '../src/schema/types.js';

describe('NL-BUG-04: Offset / calendar-year X in logistic_growth, gompertz_growth & one_phase_association', () => {
  const uspopYears = [
    1790, 1800, 1810, 1820, 1830, 1840, 1850, 1860, 1870, 1880, 1890,
    1900, 1910, 1920, 1930, 1940, 1950, 1960, 1970, 1980, 1990, 2000,
  ];
  const uspopPop = [
    3.929214, 5.308483, 7.239881, 9.638453, 12.860702, 17.063353, 23.191876,
    31.443321, 38.558371, 50.189209, 62.979766, 76.212168, 92.228496, 106.021537,
    123.202624, 132.164569, 151.325798, 179.323175, 203.302031, 226.542199,
    248.709873, 281.421906,
  ];

  it('converges to exact global optimum (R^2 > 0.997, SS = 457.81) on raw calendar-year carData::USPop for logistic_growth', () => {
    const fitShifted = fitNonlinear(
      uspopYears.map((y) => y - 1790),
      uspopPop,
      'logistic_growth',
    );
    const fitRaw = fitNonlinear(uspopYears, uspopPop, 'logistic_growth');

    expect(fitRaw.converged).toBe(true);
    expect(fitRaw.rSquared).toBeGreaterThan(0.997);
    expect(fitRaw.ssWeighted).toBeCloseTo(457.805625, 3);
    expect(fitRaw.ssWeighted).toBeCloseTo(fitShifted.ssWeighted, 4);
    expect(fitRaw.parameters.YM).toBeCloseTo(440.8335, 1);
    expect(fitRaw.parameters.k).toBeCloseTo(0.0216059, 5);
    expect(fitRaw.parameters.Y0!).toBeGreaterThan(0);
    expect(fitRaw.parameters.Y0!).toBeLessThan(1e-15);
  });

  it('avoids flat-line collapse (R^2 > 0.99) on raw calendar-year carData::USPop for gompertz_growth', () => {
    const fitRaw = fitNonlinear(uspopYears, uspopPop, 'gompertz_growth');
    expect(fitRaw.converged).toBe(true);
    expect(fitRaw.rSquared).toBeGreaterThan(0.99);
    expect(fitRaw.ssWeighted).toBeLessThan(1100); // previously collapsed to 159914.6 (R^2 = 0)
  });

  it('converges to identical global SS on shifted datasets::BOD (+100) for one_phase_association', () => {
    const bodX = [1, 2, 3, 4, 5, 7];
    const bodY = [8.3, 10.3, 19.0, 16.0, 15.6, 19.8];

    const fitBase = fitNonlinear(bodX, bodY, 'one_phase_association');
    const fitShift = fitNonlinear(
      bodX.map((x) => x + 100),
      bodY,
      'one_phase_association',
    );

    expect(fitShift.converged).toBe(true);
    expect(fitShift.ssWeighted).toBeCloseTo(fitBase.ssWeighted, 4);
    expect(fitShift.parameters.Plateau).toBeCloseTo(fitBase.parameters.Plateau!, 2);
    expect(fitShift.parameters.K).toBeCloseTo(fitBase.parameters.K!, 3);
  });
});

describe('NL-BUG-11: dose_response_bell_shaped slope sign bounds & multi-start convergence', () => {
  const lettuceConc = [0, 0, 0.32, 0.32, 1, 1, 3.2, 3.2, 10, 10, 32, 32, 100, 100];
  const lettuceWeight = [
    1.126, 0.833, 1.096, 1.106, 1.163, 1.336, 0.985, 0.754, 0.716, 0.683, 0.56, 0.488, 0.375, 0.344,
  ];

  it('enforces nH1 <= 0, nH2 <= 0, never seeds inverted (+1,+1) slopes, and converges cleanly on CRAN drc::lettuce', () => {
    const eq = getEquation('dose_response_bell_shaped')!;
    const pNH1 = eq.parameters.find((p) => p.name === 'nH1')!;
    const pNH2 = eq.parameters.find((p) => p.name === 'nH2')!;
    expect(pNH1.defaultMax).toBeLessThanOrEqual(0);
    expect(pNH2.defaultMax).toBeLessThanOrEqual(0);

    const logX = lettuceConc.map((c) => (c > 0 ? Math.log10(c) : -1.5));
    const baseGuess = eq.initialGuess(logX, lettuceWeight);
    const seeds = eq.multiStartSeeds!(logX, lettuceWeight, baseGuess);
    for (const seed of seeds) {
      expect(seed[5]!).toBeLessThanOrEqual(0);
      expect(seed[6]!).toBeLessThanOrEqual(0);
    }

    const fit = fitNonlinear(logX, lettuceWeight, 'dose_response_bell_shaped');
    expect(fit.converged).toBe(true);
    expect(fit.rSquared).toBeGreaterThan(0.92);
    expect(fit.parameters.nH1!).toBeLessThanOrEqual(0);
    expect(fit.parameters.nH2!).toBeLessThanOrEqual(0);
    expect(fit.parameters.LogEC50_1!).toBeLessThanOrEqual(fit.parameters.LogEC50_2! + 1e-9);
    expect(Math.abs(fit.parameters.Dip!)).toBeLessThan(10);
    expect(Math.abs(fit.parameters.Plateau1!)).toBeLessThan(10);
  });

  it('recovers exact 7 parameters on synthetic biphasic bell-shaped dose-response curve', () => {
    const eq = getEquation('dose_response_bell_shaped')!;
    const xs = [-9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5, -4.5, -4, -3.5, -3, -2.5, -2];
    const ys = xs.map((x) => eq.evaluate(x, [10, 5, 95, -7.2, -3.8, -1.5, -1.2]));
    const fit = fitNonlinear(xs, ys, 'dose_response_bell_shaped');
    expect(fit.converged).toBe(true);
    expect(fit.parameters.Plateau1).toBeCloseTo(10, 5);
    expect(fit.parameters.Plateau2).toBeCloseTo(5, 5);
    expect(fit.parameters.Dip).toBeCloseTo(95, 5);
    expect(fit.parameters.LogEC50_1).toBeCloseTo(-7.2, 5);
    expect(fit.parameters.LogEC50_2).toBeCloseTo(-3.8, 5);
    expect(fit.parameters.nH1).toBeCloseTo(-1.5, 5);
    expect(fit.parameters.nH2).toBeCloseTo(-1.2, 5);
  });
});

describe('NL-BUG-06: Passing-Bablok negative slope (< -1) without silent index clamping', () => {
  it('accurately recovers negative slope = -2 on clean & 1-outlier data instead of clamping/flipping to +38', () => {
    const x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const yClean = x.map((xi) => 30 - 2.0 * xi + (xi % 2 === 0 ? 0.1 : -0.1));
    const pbClean = passingBablokRegression(x, yClean);
    expect(pbClean.slope).toBeCloseTo(-2.0, 2);
    expect(pbClean.intercept).toBeCloseTo(30.0, 1);
    expect(pbClean.slopeCI[0]!).toBeLessThanOrEqual(pbClean.slope);
    expect(pbClean.slopeCI[1]!).toBeGreaterThanOrEqual(pbClean.slope);

    // 1 gross positive outlier at x=10 (previously flipped sign to +38!)
    const yOutlier = [28, 26, 24, 22, 20, 18, 16, 14, 12, 50];
    const pbOut = passingBablokRegression(x, yOutlier);
    expect(pbOut.slope).toBeCloseTo(-2.0, 6);
    expect(pbOut.intercept).toBeCloseTo(30.0, 6);

    // Strict posCor: true must return NaN on median overflow rather than silently clamping to +38
    const pbStrictPos = passingBablokRegression(x, yOutlier, { posCor: true });
    expect(Number.isNaN(pbStrictPos.slope)).toBe(true);
    expect(pbStrictPos.slopeCI).toEqual([null, null]);
  });
});

describe('NL-BUG-12 & NL-BUG-14: Deming Fuller (1987) analytical SE & Anscombe IV jackknife', () => {
  const anscombeX1 = [10, 8, 13, 9, 11, 14, 6, 4, 12, 7, 5];
  const anscombeY1 = [8.04, 6.95, 7.58, 8.81, 8.33, 9.96, 7.24, 4.26, 10.84, 4.82, 5.68];
  const anscombeX4 = [8, 8, 8, 8, 8, 8, 8, 19, 8, 8, 8];
  const anscombeY4 = [6.58, 5.76, 7.71, 8.84, 8.47, 7.04, 5.25, 12.5, 5.56, 7.91, 6.89];

  it('matches exact Fuller (1987) analytical Deming slope SE on Anscombe Q1 and OLS limit as lambda -> Inf', () => {
    const dm = demingRegression(anscombeX1, anscombeY1, {
      varianceRatio: 1.0,
      seMethod: 'analytical',
    });
    // Exact Fuller (1987) Theorem 1.2.1 value on Anscombe Q1 (lambda=1): 0.1307093837
    expect(dm.slopeSE).toBeCloseTo(0.1307093837, 6);

    // OLS limit (lambda = 1e9): analytical slopeSE & interceptSE must match OLS SE exactly (n-2 df)
    const ols = fitSimpleLinearRegression(anscombeX1, anscombeY1);
    const dmOls = demingRegression(anscombeX1, anscombeY1, {
      varianceRatio: 1e9,
      seMethod: 'analytical',
    });
    expect(dmOls.slopeSE).toBeCloseTo(ols.slopeSE, 5);
    expect(dmOls.interceptSE).toBeCloseTo(ols.interceptSE, 5);
  });

  it('gracefully skips degenerate leverage-1 LOO subfit (sxx = 0) on Anscombe IV jackknife without NaN', () => {
    const dmJk = demingRegression(anscombeX4, anscombeY4, {
      varianceRatio: 1.0,
      seMethod: 'jackknife',
    });
    expect(Number.isFinite(dmJk.slope)).toBe(true);
    expect(Number.isFinite(dmJk.slopeSE)).toBe(true);
    expect(dmJk.slopeSE).toBeGreaterThan(0);
    expect(Number.isFinite(dmJk.interceptSE)).toBe(true);
    expect(dmJk.slopeCI[0]).toBeLessThan(dmJk.slope);
    expect(dmJk.slopeCI[1]).toBeGreaterThan(dmJk.slope);
  });
});

describe('NL-BUG-13: Passing-Bablok CUSUM tied D_i grouping & femtomolar scale invariance', () => {
  it('groups tied projection distances D_i atomically (exact H = 0 and strict input-order invariance)', () => {
    // (4, 6) and (6, 4) share identical D_i = 10/sqrt(2) with opposite residuals +2 and -2
    const xA = [1, 2, 4, 6, 8, 9, 10, 12];
    const yA = [1, 2, 6, 4, 8, 9, 10, 12];
    const xB = [1, 2, 6, 4, 8, 9, 10, 12];
    const yB = [1, 2, 4, 6, 8, 9, 10, 12];

    const pbA = passingBablokRegression(xA, yA);
    const pbB = passingBablokRegression(xB, yB);
    expect(pbA.cusum.hStat).toBeCloseTo(0, 12);
    expect(pbB.cusum.hStat).toBeCloseTo(0, 12);
    expect(pbA.cusum.hStat).toBe(pbB.cusum.hStat);
  });

  it('scales residual tolerance epsLine with data spread so femtomolar nonlinear data is detected', () => {
    const xTiny = Array.from({ length: 10 }, (_, i) => (i + 1) * 1e-13);
    const yTiny = xTiny.map((xi) => xi * xi * 1e13); // strongly quadratic at 1e-13 scale
    const pb = passingBablokRegression(xTiny, yTiny);
    expect(pb.cusum.nAbove).toBeGreaterThan(0);
    expect(pb.cusum.nBelow).toBeGreaterThan(0);
    expect(pb.cusum.hStat).toBeGreaterThan(0.5);
  });
});

describe('NL-BUG-15: Custom AST inverse-trig aliases & multi-predictor rejection', () => {
  it('parses and evaluates arctan, arcsin, and arccos aliases (including verbatim NIST Roszman1)', () => {
    expect(evaluateExpression('arctan(1)', {})).toBeCloseTo(Math.PI / 4, 12);
    expect(evaluateExpression('arcsin(0.5)', {})).toBeCloseTo(Math.PI / 6, 12);
    expect(evaluateExpression('arccos(0.5)', {})).toBeCloseTo(Math.PI / 3, 12);

    const roszman = compileCustomEquation('y = b1 - b2 * x - arctan(b3 / (x - b4)) / pi');
    expect(roszman.parameters.map((p) => p.name)).toEqual(['b1', 'b2', 'b3', 'b4']);
    const val = roszman.evaluate(4000, [0.2, -5e-6, 1200, -170]);
    expect(val).toBeCloseTo(0.2 - -5e-6 * 4000 - Math.atan(1200 / 4170) / Math.PI, 12);
    expect(parseExpression('ARCTAN(x)').ast.type).toBe('call');
  });

  it('throws CustomExpressionError on unsupported multi-predictor variables (NIST Nelson x1, x2)', () => {
    expect(() =>
      createCustomEquation({
        expression: 'y = b1 - b2 * x1 * exp(-b3 * x2)',
      }),
    ).toThrow(CustomExpressionError);

    expect(() =>
      createCustomEquation({
        expression: 'y = b1 - b2 * x1 * exp(-b3 * x2)',
        parameterOrder: ['b1', 'b2', 'b3'],
      }),
    ).toThrow(CustomExpressionError);

    // Legitimate 1D shift parameter x0 when x IS present must still work
    const shifted = compileCustomEquation('y = A / (1 + exp(-k * (x - x0)))');
    expect(shifted.parameters.map((p) => p.name)).toEqual(['A', 'k', 'x0']);
  });
});

describe('NL-BUG-16: Growth derivedParameters, richards_growth, morrison_tight_binding, blandAltman & schema', () => {
  it('emits exact derivedParameters (doublingTime, inflectionX, maxGrowthRate) for logistic_growth & gompertz_growth', () => {
    const xs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    // Logistic: YM=100, Y0=5, k=0.6
    const yLog = xs.map((x) => (100 * 5) / ((100 - 5) * Math.exp(-0.6 * x) + 5));
    const fitLog = fitNonlinear(xs, yLog, 'logistic_growth');
    expect(fitLog.derivedParameters.doublingTime).toBeCloseTo(Math.LN2 / 0.6, 6);
    expect(fitLog.derivedParameters.inflectionX).toBeCloseTo(Math.log(95 / 5) / 0.6, 6);
    expect(fitLog.derivedParameters.maxGrowthRate).toBeCloseTo((0.6 * 100) / 4, 6);

    // Gompertz: YM=100, Y0=2, k=0.5
    const yGomp = xs.map((x) => 100 * Math.exp(Math.log(2 / 100) * Math.exp(-0.5 * x)));
    const fitGomp = fitNonlinear(xs, yGomp, 'gompertz_growth');
    expect(fitGomp.derivedParameters.doublingTime).toBeCloseTo(Math.LN2 / 0.5, 6);
    expect(fitGomp.derivedParameters.inflectionX).toBeCloseTo(Math.log(Math.log(100 / 2)) / 0.5, 6);
    expect(fitGomp.derivedParameters.maxGrowthRate).toBeCloseTo((0.5 * 100) / Math.E, 6);
  });

  it('fits built-in richards_growth to NIST StRD Rat43 certified values from auto-init', () => {
    expect(EQUATION_CATALOG.richards_growth).toBeDefined();
    expect(getEquation('richards')).toBe(EQUATION_CATALOG.richards_growth);

    const x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
    const y = [
      16.08, 33.83, 65.8, 97.2, 191.55, 326.2, 386.87, 520.53, 590.03,
      651.92, 724.93, 699.56, 689.96, 637.56, 717.41,
    ];
    const fit = fitNonlinear(x, y, 'richards_growth');
    expect(fit.converged).toBe(true);
    expect(fit.ssWeighted).toBeCloseTo(8786.404908, 2);
    expect(fit.parameters.YM).toBeCloseTo(699.6415127, 2);
    expect(fit.parameters.k).toBeCloseTo(0.75962938, 4);
    expect(fit.parameters.nu).toBeCloseTo(1.27924839, 3);
    expect(fit.parameters.Xmid! * fit.parameters.k!).toBeCloseTo(5.2771253, 3); // Rat43 b2 = k * Xmid
    expect(Number.isFinite(fit.derivedParameters.inflectionX)).toBe(true);
    expect(Number.isFinite(fit.derivedParameters.maxGrowthRate)).toBe(true);
  });

  it('fits built-in morrison_tight_binding accurately in both tight-binding (Et >> Ki) and low-Et regimes', () => {
    expect(EQUATION_CATALOG.morrison_tight_binding).toBeDefined();
    expect(getEquation('morrison')).toBe(EQUATION_CATALOG.morrison_tight_binding);

    const eq = getEquation('morrison_tight_binding')!;
    // Tight-binding regime: Et = 10 nM, Ki = 0.5 nM, S = 50, Km = 25 (KiApp = 1.5 nM, IC50 = 6.5 nM)
    const xTight = [0, 0.5, 1, 2, 4, 6, 8, 10, 15, 25, 50, 100];
    const yTight = xTight.map((x) => eq.evaluate(x, [100, 10, 0.5, 50, 25]));
    const fitTight = fitNonlinear(xTight, yTight, 'morrison_tight_binding', {
      constraints: {
        Et: { fixed: 10 },
        S: { fixed: 50 },
        Km: { fixed: 25 },
      },
    });
    expect(fitTight.converged).toBe(true);
    expect(fitTight.parameters.V0).toBeCloseTo(100, 5);
    expect(fitTight.parameters.Ki).toBeCloseTo(0.5, 5);
    expect(fitTight.derivedParameters.KiApp).toBeCloseTo(1.5, 5);
    expect(fitTight.derivedParameters.IC50).toBeCloseTo(6.5, 5);

    // Low-Et limit (Et = 1e-12): matches exact Michaelis-Menten inhibition V0 / (1 + X / Ki) without cancellation
    expect(eq.evaluate(5, [100, 1e-12, 5, 0, 1])).toBeCloseTo(50, 8);
  });

  it('computes exact Bland-Altman (1986 Lancet Table 1 PEFR) bias, SD, LoA, CIs & proportional bias', () => {
    const wright1 = [494, 395, 516, 434, 476, 557, 413, 442, 650, 433, 417, 656, 267, 478, 178, 423, 427];
    const mini1 = [512, 430, 520, 428, 500, 600, 364, 380, 658, 445, 432, 626, 260, 477, 259, 350, 451];

    const ba = blandAltman(wright1, mini1, { loaMultiplier: 1.96 });
    expect(ba.n).toBe(17);
    expect(ba.df).toBe(16);
    expect(ba.bias).toBeCloseTo(2.1176470588, 6);
    expect(ba.sd).toBeCloseTo(38.7651298736, 6);
    expect(ba.lowerLoA).toBeCloseTo(ba.bias - 1.96 * ba.sd, 10);
    expect(ba.upperLoA).toBeCloseTo(ba.bias + 1.96 * ba.sd, 10);
    expect(ba.biasCI[0]).toBeLessThan(ba.bias);
    expect(ba.biasCI[1]).toBeGreaterThan(ba.bias);
    expect(ba.lowerLoACI[0]).toBeLessThan(ba.lowerLoA);
    expect(ba.upperLoACI[1]).toBeGreaterThan(ba.upperLoA);
    expect(ba.constantBias).toBe(false);
    expect(ba.proportionalBias).toBe(false);
    expect(ba.proportionalBiasPValue).toBeCloseTo(0.74949853, 5);

    // Direction x_minus_y flips sign of bias cleanly (Wright - Mini-Wright = -2.12 per Lancet Table 1)
    const baFlip = blandAltman(wright1, mini1, { direction: 'x_minus_y' });
    expect(baFlip.bias).toBeCloseTo(-2.1176470588, 6);
  });

  it('validates new EquationIds and optional SurvivalAnalysisSpec.trendScores in Zod & TypeScript schema', () => {
    const newIds: EquationId[] = ['richards_growth', 'morrison_tight_binding'];
    for (const id of newIds) {
      expect(EquationIdSchema.parse(id)).toBe(id);
    }

    const survSpec: SurvivalAnalysisSpec = {
      kind: 'survival',
      comparisonTest: 'log_rank_trend',
      trendScores: [0, 1, 2, 4],
    };
    const parsed = AnalysisSpecSchema.parse(survSpec);
    expect(parsed.kind).toBe('survival');
    if (parsed.kind === 'survival') {
      expect(parsed.trendScores).toEqual([0, 1, 2, 4]);
    }
  });
});
