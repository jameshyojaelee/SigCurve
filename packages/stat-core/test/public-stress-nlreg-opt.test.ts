import { describe, expect, it } from 'vitest';
import {
  compareLinearSlopesAncova,
  computeProfileLikelihoodCIs,
  createCustomEquation,
  fitNonlinear,
  interpolateYFromX,
  type EquationDefinition,
} from '../src/nlreg/index.js';

// Real public benchmark datasets (NIST StRD, PubChem qHTS, CRAN drc, R datasets)
const LANCZOS1 = {
  xs: [
    0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8,
    0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15,
  ],
  ys: [
    2.5134, 2.044333373291, 1.668404436564, 1.366418021208, 1.123232487372, 0.9268897180037,
    0.7679338563728, 0.6388775523106, 0.5337835317402, 0.4479363617347, 0.377584788435,
    0.3197393199326, 0.2720130773746, 0.2324965529032, 0.1996589546065, 0.1722704126914,
    0.1493405660168, 0.1300700206922, 0.1138119324644, 0.1000415587559, 0.0883320908454,
    0.0783354401935, 0.06976693743449, 0.06239312536719,
  ],
};

const BOXBOD = {
  xs: [1, 2, 3, 5, 7, 10],
  ys: [109, 149, 149, 191, 213, 224],
};

const MGH17 = {
  xs: [
    0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200,
    210, 220, 230, 240, 250, 260, 270, 280, 290, 300, 310, 320,
  ],
  ys: [
    0.844, 0.908, 0.932, 0.936, 0.925, 0.908, 0.881, 0.85, 0.818, 0.784, 0.751, 0.718, 0.685,
    0.658, 0.628, 0.603, 0.58, 0.558, 0.538, 0.522, 0.506, 0.49, 0.478, 0.467, 0.457, 0.448, 0.438,
    0.431, 0.424, 0.42, 0.414, 0.411, 0.406,
  ],
};

const RAT42 = {
  xs: [9, 14, 21, 28, 42, 57, 63, 70, 79],
  ys: [8.93, 10.8, 18.59, 22.33, 39.35, 56.11, 61.73, 64.62, 67.08],
};

const PUBCHEM_SID_842140 = {
  conc_uM: [0.00368, 0.092, 0.46, 2.3, 11.5, 57.5],
  activity_pct: [1.4612, -2.6904, 6.7481, -20.2387, -66.3308, -89.4703],
};

const DRC_RYEGRASS = {
  conc: [
    0, 0, 0, 0, 0, 0, 0.94, 0.94, 0.94, 1.88, 1.88, 1.88, 3.75, 3.75, 3.75, 7.5, 7.5, 7.5, 15, 15,
    15, 30, 30, 30,
  ],
  rootl: [
    7.58, 8, 8.328571429, 7.25, 7.375, 7.9625, 8.355555556, 6.914285714, 7.75, 6.871428571, 6.45,
    5.922222222, 1.925, 2.885714286, 4.233333333, 1.1875, 0.857142857, 1.057142857, 0.6875, 0.525,
    0.825, 0.25, 0.22, 0.44,
  ],
};

const THEOPH_SUBJ2 = {
  x: [0, 0.27, 0.52, 1, 1.92, 3.5, 5.02, 7.03, 9, 12, 24.3],
  y: [0, 1.72, 7.91, 8.31, 8.33, 6.85, 6.08, 5.4, 4.55, 3.01, 0.9],
};

const INDOMETH_SUBJ1 = {
  x: [0.25, 0.5, 0.75, 1, 1.25, 2, 3, 4, 5, 6, 8],
  y: [1.5, 0.94, 0.78, 0.48, 0.37, 0.19, 0.12, 0.11, 0.08, 0.07, 0.05],
};

describe('Public-Stress NLReg Optimizer & Profile-CI Regressions (8 Bugs)', () => {
  it('NL-BUG-01: ultra-tight fits (SE/|est| < 1e-8, NIST Lanczos1) produce non-zero-width profile CIs matching exact F-contour', () => {
    const lanEq = createCustomEquation({
      expression: 'b1 * exp(-b2 * x) + b3 * exp(-b4 * x) + b5 * exp(-b6 * x)',
      independentVar: 'x',
      parameterOrder: ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'],
    });
    const fit = fitNonlinear(LANCZOS1.xs, LANCZOS1.ys, lanEq, {
      initialValues: { b1: 1.2, b2: 0.3, b3: 5.6, b4: 5.5, b5: 6.5, b6: 7.6 },
      multiStart: false,
      useDefaultBounds: false,
    });
    expect(fit.converged).toBe(true);
    expect(fit.ssWeighted).toBeLessThan(1e-24);

    const prof = computeProfileLikelihoodCIs(LANCZOS1.xs, LANCZOS1.ys, lanEq, fit, {
      useDefaultBounds: false,
    });
    for (const p of prof.parameterList) {
      expect(p.status).toBe('bounded');
      expect(p.lower).not.toBeNull();
      expect(p.upper).not.toBeNull();
      expect(p.lower!).toBeLessThan(p.estimate);
      expect(p.upper!).toBeGreaterThan(p.estimate);

      const profWidth = p.upper! - p.lower!;
      const waldWidth = p.waldUpper - p.waldLower;
      expect(profWidth).toBeGreaterThan(0);
      expect(profWidth / waldWidth).toBeGreaterThan(0.99);
      expect(profWidth / waldWidth).toBeLessThan(1.01);

      // Re-optimize nuisance parameters at upper bound and verify F-contour SS ≈ ssTarget
      // (custom AST uses finite-diff Jacobian near 1e-25 Float64 residual floor, so err << 0.197 bug)
      const checkUpper = fitNonlinear(LANCZOS1.xs, LANCZOS1.ys, lanEq, {
        initialValues: { ...fit.parameters, [p.name]: p.upper! },
        constraints: { [p.name]: { fixed: p.upper! } },
        multiStart: false,
        useDefaultBounds: false,
        tolerance: 1e-14,
      });
      const relContourErr = Math.abs(checkUpper.ssWeighted - prof.ssTarget) / prof.ssTarget;
      expect(relContourErr).toBeLessThan(0.02);
    }
  });

  it('NL-BUG-02: classifies true asymptotic ridges as unbounded (PubChem SID 842140, truncated ryegrass, Theoph Subj 2) while keeping complete curves bounded', () => {
    // (a) PubChem AID 588342 SID 842140 (missing bottom plateau): LogIC50 -> +inf is upper_unbounded
    const logM140 = PUBCHEM_SID_842140.conc_uM.map((u) => Math.log10(u * 1e-6));
    const fit140 = fitNonlinear(
      logM140,
      PUBCHEM_SID_842140.activity_pct,
      'dose_response_4pl_log_inhibitor',
    );
    const prof140 = computeProfileLikelihoodCIs(
      logM140,
      PUBCHEM_SID_842140.activity_pct,
      'dose_response_4pl_log_inhibitor',
      fit140,
    );
    expect(prof140.parameters.LogIC50!.status).toBe('upper_unbounded');
    expect(prof140.parameters.LogIC50!.upper).toBeNull();
    expect(prof140.parameters.LogIC50!.lower).not.toBeNull();
    expect(prof140.parameters.Bottom!.status).toBe('lower_unbounded');

    // (b) Truncated CRAN drc::ryegrass (conc >= 3.75 mM, missing top plateau): LogIC50 -> -inf is lower_unbounded
    const truncX: number[] = [];
    const truncY: number[] = [];
    for (let i = 0; i < DRC_RYEGRASS.conc.length; i++) {
      if (DRC_RYEGRASS.conc[i]! >= 3.75) {
        truncX.push(Math.log10(DRC_RYEGRASS.conc[i]!));
        truncY.push(DRC_RYEGRASS.rootl[i]!);
      }
    }
    const fitTrunc = fitNonlinear(truncX, truncY, 'dose_response_4pl_log_inhibitor');
    const profTrunc = computeProfileLikelihoodCIs(
      truncX,
      truncY,
      'dose_response_4pl_log_inhibitor',
      fitTrunc,
    );
    expect(profTrunc.parameters.LogIC50!.status).toBe('lower_unbounded');
    expect(profTrunc.parameters.LogIC50!.lower).toBeNull();
    expect(profTrunc.parameters.LogIC50!.upper).not.toBeNull();

    // Control: Full drc::ryegrass (positive concs) stays cleanly bounded
    const fullX: number[] = [];
    const fullY: number[] = [];
    for (let i = 0; i < DRC_RYEGRASS.conc.length; i++) {
      if (DRC_RYEGRASS.conc[i]! > 0) {
        fullX.push(Math.log10(DRC_RYEGRASS.conc[i]!));
        fullY.push(DRC_RYEGRASS.rootl[i]!);
      }
    }
    const fitFull = fitNonlinear(fullX, fullY, 'dose_response_4pl_log_inhibitor');
    const profFull = computeProfileLikelihoodCIs(
      fullX,
      fullY,
      'dose_response_4pl_log_inhibitor',
      fitFull,
    );
    expect(profFull.parameters.LogIC50!.status).toBe('bounded');
    expect(profFull.parameters.LogIC50!.lower!).toBeLessThan(profFull.parameters.LogIC50!.estimate);
    expect(profFull.parameters.LogIC50!.upper!).toBeGreaterThan(
      profFull.parameters.LogIC50!.estimate,
    );

    // (c) datasets::Theoph Subject 2 (substrate_inhibition): Ki -> 0+ limit SS=12.30 < ssTarget=15.66 => lower_unbounded
    const fitTh2 = fitNonlinear(THEOPH_SUBJ2.x, THEOPH_SUBJ2.y, 'substrate_inhibition');
    const profTh2 = computeProfileLikelihoodCIs(
      THEOPH_SUBJ2.x,
      THEOPH_SUBJ2.y,
      'substrate_inhibition',
      fitTh2,
    );
    expect(profTh2.parameters.Ki!.status).toBe('lower_unbounded');
    expect(profTh2.parameters.Ki!.lower).toBeNull();
    expect(profTh2.parameters.Ki!.upper).toBeCloseTo(6.6092, 3);
  });

  it('NL-BUG-03: vanishing-derivative Jacobian columns reduce rank, inflate conditionNumber, and set ambiguous=true without breaking pM/nM scale invariance', () => {
    const boxAnalytic: EquationDefinition = {
      id: 'boxbod_analytic',
      name: 'BoxBOD analytic',
      category: 'custom',
      formula: 'b1 * (1 - exp(-b2 * x))',
      parameters: [
        { name: 'b1', description: 'Asymptote' },
        { name: 'b2', description: 'Rate' },
      ],
      evaluate: (x, p) => p[0]! * (1 - Math.exp(-p[1]! * x)),
      jacobian: (x, p, out) => {
        const e = Math.exp(-p[1]! * x);
        out[0] = 1 - e;
        out[1] = p[0]! * x * e;
      },
      initialGuess: () => [172.5, 114.81],
    };

    // Start directly on the degenerate flat plateau (||J[:,1]||_2 ~ 1.72e-48)
    const degenFit = fitNonlinear(BOXBOD.xs, BOXBOD.ys, boxAnalytic, {
      initialValues: { b1: 172.5, b2: 114.81 },
      multiStart: false,
      useDefaultBounds: false,
    });
    expect(degenFit.rank).toBeLessThan(2);
    expect(degenFit.conditionNumber).toBe(Infinity);
    expect(degenFit.ambiguous).toBe(true);
    expect(degenFit.converged).toBe(false);

    // Control: picomolar 4PL (EC50 = 1e-12 M) must stay full rank and unambiguous
    const xPm = [1e-14, 3e-14, 1e-13, 3e-13, 1e-12, 3e-12, 1e-11, 3e-11, 1e-10, 3e-10];
    const yPm = xPm.map(
      (x, i) => 10 + 90 / (1 + Math.pow(1e-12 / x, 1.2)) + (i % 2 === 0 ? 0.4 : -0.4),
    );
    const fitPm = fitNonlinear(xPm, yPm, 'dose_response_4pl_linear_agonist');
    expect(fitPm.rank).toBe(4);
    expect(fitPm.ambiguous).toBe(false);
    expect(fitPm.converged).toBe(true);
  });

  it('NL-BUG-05: ANCOVA avoids catastrophic cancellation near R^2=1 and handles exact noiseless lines cleanly', () => {
    // Exact noiseless distinct slopes -> F = Infinity, p = 0, slopesDiffer = true
    const diffSlopes = compareLinearSlopesAncova([
      { id: 'A', x: [1, 2, 3, 4, 5, 6], y: [2, 4, 6, 8, 10, 12] },
      { id: 'B', x: [1, 2, 3, 4, 5, 6], y: [5, 10, 15, 20, 25, 30] },
    ]);
    expect(diffSlopes.slopeTest.fStat).toBe(Infinity);
    expect(diffSlopes.slopeTest.pValue).toBe(0);
    expect(diffSlopes.slopeTest.slopesDiffer).toBe(true);

    // Exact parallel lines with distinct intercepts -> slope F=0/p=1, intercept F=Infinity/p=0
    const parallel = compareLinearSlopesAncova([
      { id: 'A', x: [1, 2, 3, 4, 5, 6], y: [2, 4, 6, 8, 10, 12] },
      { id: 'B', x: [1, 2, 3, 4, 5, 6], y: [12, 14, 16, 18, 20, 22] },
    ]);
    expect(parallel.slopeTest.fStat).toBe(0);
    expect(parallel.slopeTest.pValue).toBe(1);
    expect(parallel.slopeTest.slopesDiffer).toBe(false);
    expect(parallel.interceptTest.fStat).toBe(Infinity);
    expect(parallel.interceptTest.pValue).toBe(0);
    expect(parallel.interceptTest.interceptsDiffer).toBe(true);

    // Exact identical lines -> both F = 0, p = 1
    const identical = compareLinearSlopesAncova([
      { id: 'A', x: [1, 2, 3, 4, 5, 6], y: [3, 5, 7, 9, 11, 13] },
      { id: 'B', x: [1, 2, 3, 4, 5, 6], y: [3, 5, 7, 9, 11, 13] },
    ]);
    expect(identical.slopeTest.fStat).toBe(0);
    expect(identical.slopeTest.pValue).toBe(1);
    expect(identical.interceptTest.fStat).toBe(0);
    expect(identical.interceptTest.pValue).toBe(1);

    // Near-exact R^2 ≈ 1 lines (1e6*x ± 1e-7) must never produce negative F via cancellation
    const nearExact = compareLinearSlopesAncova([
      {
        id: 'A',
        x: [1, 2, 3, 4, 5, 6],
        y: [1e6 + 1e-7, 2e6 - 1e-7, 3e6 + 1e-7, 4e6 - 1e-7, 5e6 + 1e-7, 6e6 - 1e-7],
      },
      {
        id: 'B',
        x: [1, 2, 3, 4, 5, 6],
        y: [1e6 - 1e-7, 2e6 + 1e-7, 3e6 - 1e-7, 4e6 + 1e-7, 5e6 - 1e-7, 6e6 + 1e-7],
      },
    ]);
    expect(nearExact.slopeTest.fStat).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(nearExact.slopeTest.fStat)).toBe(true);
    expect(nearExact.slopeTest.pValue).toBeGreaterThan(0);
    expect(nearExact.slopeTest.pValue).toBeLessThanOrEqual(1);
    expect(nearExact.interceptTest.fStat).toBeGreaterThanOrEqual(0);
  });

  it('NL-BUG-07: weighted regression (1/Y^2, 1/Y, 1/SD^2) prediction intervals scale by 1/w(yHat) and stay properly wider than CIs', () => {
    const calX = [1, 2, 5, 10, 20, 50, 100];
    const calY = calX.map((x, i) => (2.5 * x + 1) * (1 + (i % 2 === 0 ? 0.05 : -0.05)));

    // 1/Y^2 weighting
    const fitW2 = fitNonlinear(calX, calY, 'simple_linear', { weighting: '1/Y^2' });
    const [pt10, pt100] = interpolateYFromX([10, 100], 'simple_linear', fitW2, [1, 100]);
    const ci100 = (pt100!.ciUpper - pt100!.ciLower) / 2;
    const pi100 = (pt100!.predUpper! - pt100!.predLower!) / 2;
    const tCrit = ci100 / pt100!.se;
    const expectedPi100 =
      tCrit *
      Math.sqrt(pt100!.se * pt100!.se + fitW2.syx * fitW2.syx * pt100!.interpolated ** 2);
    expect(pi100).toBeCloseTo(expectedPi100, 8);
    expect(pi100 / ci100).toBeGreaterThan(2.0);
    // Heteroscedastic PI must grow with yHat
    const pi10 = (pt10!.predUpper! - pt10!.predLower!) / 2;
    expect(pi100).toBeGreaterThan(pi10 * 5);

    // 1/Y weighting
    const fitW1 = fitNonlinear(calX, calY, 'simple_linear', { weighting: '1/Y' });
    const [pt100W1] = interpolateYFromX([100], 'simple_linear', fitW1, [1, 100]);
    const ciW1 = (pt100W1!.ciUpper - pt100W1!.ciLower) / 2;
    const piW1 = (pt100W1!.predUpper! - pt100W1!.predLower!) / 2;
    const tW1 = ciW1 / pt100W1!.se;
    const expectedPiW1 =
      tW1 * Math.sqrt(pt100W1!.se ** 2 + fitW1.syx ** 2 * Math.abs(pt100W1!.interpolated));
    expect(piW1).toBeCloseTo(expectedPiW1, 8);
    expect(piW1).toBeGreaterThan(ciW1 * 1.2);

    // 1/SD^2 weighting
    const sds = calY.map((y) => 0.05 * Math.abs(y));
    const fitSD = fitNonlinear(calX, calY, 'simple_linear', { weighting: '1/SD^2', sd: sds });
    const [pt100SD] = interpolateYFromX([100], 'simple_linear', fitSD, [1, 100]);
    const ciSD = (pt100SD!.ciUpper - pt100SD!.ciLower) / 2;
    const piSD = (pt100SD!.predUpper! - pt100SD!.predLower!) / 2;
    expect(piSD / ciSD).toBeGreaterThan(1.8);
  });

  it('NL-BUG-08: geodesic-accelerated LM converges cleanly from NIST Start 1 on BoxBOD and MGH17', () => {
    const boxEq = createCustomEquation({
      expression: 'b1 * (1 - exp(-b2 * x))',
      independentVar: 'x',
      parameterOrder: ['b1', 'b2'],
    });
    const fitBox = fitNonlinear(BOXBOD.xs, BOXBOD.ys, boxEq, {
      initialValues: { b1: 1, b2: 1 },
      multiStart: false,
      useDefaultBounds: false,
    });
    expect(fitBox.converged).toBe(true);
    expect(fitBox.ssWeighted).toBeCloseTo(1168.0088766, 4);
    expect(fitBox.parameters.b1).toBeCloseTo(213.8094089, 4);
    expect(fitBox.parameters.b2).toBeCloseTo(0.5472375, 5);

    const mgh17Eq = createCustomEquation({
      expression: 'b1 + b2 * exp(-x * b4) + b3 * exp(-x * b5)',
      independentVar: 'x',
      parameterOrder: ['b1', 'b2', 'b3', 'b4', 'b5'],
    });
    const fitM17 = fitNonlinear(MGH17.xs, MGH17.ys, mgh17Eq, {
      initialValues: { b1: 50, b2: 150, b3: -100, b4: 1, b5: 2 },
      multiStart: false,
      useDefaultBounds: false,
    });
    expect(fitM17.converged).toBe(true);
    expect(fitM17.ssWeighted).toBeCloseTo(5.4648947e-5, 9);
    expect(fitM17.parameters.b1).toBeCloseTo(0.37541005, 5);

    // Zero-initialized parameter regression (datasets::BOD with a * (x - b)^1.5, b = 0):
    // geodesic step sizing must not underflow h below Float64 eps or stall lambda > 1e16.
    const bodX = [1, 2, 3, 4, 5, 7];
    const bodY = [8.3, 10.3, 19.0, 16.0, 15.6, 19.8];
    const fracPowEq = createCustomEquation({
      expression: 'a * (x - b)^1.5',
      independentVar: 'x',
      parameterOrder: ['a', 'b'],
      initialGuesses: { a: 1, b: 0 },
    });
    const fitZeroInit = fitNonlinear(bodX, bodY, fracPowEq, {
      multiStart: false,
      useDefaultBounds: false,
    });
    expect(fitZeroInit.converged).toBe(true);
    expect(fitZeroInit.ssWeighted).toBeCloseTo(39.91, 1);
    expect(fitZeroInit.parameters.a).toBeCloseTo(0.3022, 2);
    expect(fitZeroInit.parameters.b).toBeCloseTo(-9.6722, 1);
  });

  it('NL-BUG-09: multi-start polish pass preserves total iteration count (> 0 on converged fits)', () => {
    const fitRat = fitNonlinear(RAT42.xs, RAT42.ys, 'logistic_growth');
    expect(fitRat.converged).toBe(true);
    expect(fitRat.ssWeighted).toBeCloseTo(8.0565229, 4);
    expect(fitRat.iterations).toBeGreaterThan(0);

    const fitRat4PL = fitNonlinear(RAT42.xs, RAT42.ys, 'dose_response_4pl_log_agonist');
    expect(fitRat4PL.converged).toBe(true);
    expect(fitRat4PL.iterations).toBeGreaterThan(0);
  });

  it('NL-BUG-10: component-exchange canonicalization enforces KFast >= KSlow and KdHi/LogKiHi <= KdLo/LogKiLo across two-phase and two-site models', () => {
    // 1. two_phase_decay with deliberately inverted seed (KFast=0.15 < KSlow=1.8)
    const fitDecay = fitNonlinear(INDOMETH_SUBJ1.x, INDOMETH_SUBJ1.y, 'two_phase_decay', {
      constraints: { Plateau: { fixed: 0 } },
      initialValues: { Y0: 2.5, PercentFast: 10, KFast: 0.15, KSlow: 1.8 },
      multiStart: false,
    });
    expect(fitDecay.converged).toBe(true);
    expect(fitDecay.parameters.KFast!).toBeGreaterThanOrEqual(fitDecay.parameters.KSlow!);
    expect(fitDecay.parameters.KFast!).toBeCloseTo(1.78495, 3);
    expect(fitDecay.parameters.KSlow!).toBeCloseTo(0.16733, 3);
    expect(fitDecay.parameters.PercentFast!).toBeCloseTo(91.375, 1);
    expect(fitDecay.derivedParameters.HalfLifeFast!).toBeLessThanOrEqual(
      fitDecay.derivedParameters.HalfLifeSlow!,
    );

    // 2. two_phase_association with inverted seed
    const tAssoc = [0, 0.25, 0.5, 1, 2, 4, 8, 16, 32];
    const yAssoc = tAssoc.map(
      (t) => 5 + 30 * (1 - Math.exp(-2.0 * t)) + 65 * (1 - Math.exp(-0.15 * t)),
    );
    const fitAssoc = fitNonlinear(tAssoc, yAssoc, 'two_phase_association', {
      initialValues: { Y0: 5, SpanFast: 65, SpanSlow: 30, KFast: 0.15, KSlow: 2.0 },
      multiStart: false,
    });
    expect(fitAssoc.converged).toBe(true);
    expect(fitAssoc.parameters.KFast!).toBeGreaterThanOrEqual(fitAssoc.parameters.KSlow!);
    expect(fitAssoc.parameters.KFast!).toBeCloseTo(2.0, 3);
    expect(fitAssoc.parameters.KSlow!).toBeCloseTo(0.15, 3);
    expect(fitAssoc.parameters.SpanFast!).toBeCloseTo(30, 2);
    expect(fitAssoc.parameters.SpanSlow!).toBeCloseTo(65, 2);

    // 3. binding_two_site_specific with inverted seed (KdHi=50 > KdLo=1)
    const xBind = [0.1, 0.3, 1, 3, 10, 30, 100, 300, 1000];
    const yBind = xBind.map((x) => (40 * x) / (1 + x) + (80 * x) / (50 + x));
    const fitTwoSite = fitNonlinear(xBind, yBind, 'binding_two_site_specific', {
      initialValues: { BmaxHi: 80, KdHi: 50, BmaxLo: 40, KdLo: 1 },
      multiStart: false,
    });
    expect(fitTwoSite.converged).toBe(true);
    expect(fitTwoSite.parameters.KdHi!).toBeLessThanOrEqual(fitTwoSite.parameters.KdLo!);
    expect(fitTwoSite.parameters.KdHi!).toBeCloseTo(1, 3);
    expect(fitTwoSite.parameters.KdLo!).toBeCloseTo(50, 2);
    expect(fitTwoSite.parameters.BmaxHi!).toBeCloseTo(40, 2);
    expect(fitTwoSite.parameters.BmaxLo!).toBeCloseTo(80, 2);

    // 4. binding_competitive_two_site_ki with inverted seed (LogKiHi=-5 > LogKiLo=-8)
    const xComp = [-10, -9.5, -9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5, -4.5, -4, -3];
    const shift = Math.log10(2); // HotNM = 1, HotKdNM = 1
    const yComp = xComp.map(
      (x) =>
        10 +
        90 *
          (0.35 / (1 + Math.pow(10, x - (-8 + shift))) +
            0.65 / (1 + Math.pow(10, x - (-5 + shift)))),
    );
    const fitComp2 = fitNonlinear(xComp, yComp, 'binding_competitive_two_site_ki', {
      initialValues: { Bottom: 10, Top: 100, FractionHi: 0.65, LogKiHi: -5, LogKiLo: -8 },
      multiStart: false,
    });
    expect(fitComp2.converged).toBe(true);
    expect(fitComp2.parameters.LogKiHi!).toBeLessThanOrEqual(fitComp2.parameters.LogKiLo!);
    expect(fitComp2.parameters.LogKiHi!).toBeCloseTo(-8, 3);
    expect(fitComp2.parameters.LogKiLo!).toBeCloseTo(-5, 3);
    expect(fitComp2.parameters.FractionHi!).toBeCloseTo(0.35, 3);
    expect(fitComp2.derivedParameters.KiHi!).toBeLessThanOrEqual(fitComp2.derivedParameters.KiLo!);
  });
});
