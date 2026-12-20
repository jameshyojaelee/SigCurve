/**
 * Method-Comparison Linear Regression:
 *  1. Deming Type II Linear Regression (accounts for measurement error in both X and Y,
 *     parameterized by variance ratio lambda = sigma_y^2 / sigma_x^2, with exact Linnet
 *     jackknife SEs matching GraphPad Prism and R `mcr::mcreg`).
 *  2. Passing-Bablok Nonparametric Regression (1983) with exact shifted-median slope,
 *     nonparametric 95% CIs, and exact Kolmogorov-Smirnov CUSUM linearity test.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import { normalQuantile, tQuantile, tTwoSidedP } from '../math/index.js';

export interface DemingRegressionOptions {
  /** Error variance ratio lambda = Var(error_Y) / Var(error_X) > 0. Default = 1 (orthogonal). */
  readonly varianceRatio?: number;
  /** Alias for `varianceRatio`. */
  readonly lambda?: number;
  /** Confidence level in (0, 1). Default = 0.95. */
  readonly confidenceLevel?: number;
  /** SE estimation method: `'jackknife'` (Prism/Linnet default) or `'analytical'`. */
  readonly seMethod?: 'jackknife' | 'analytical';
}

export interface DemingRegressionResult {
  readonly method: 'deming';
  readonly n: number;
  readonly df: number;
  readonly lambda: number;
  readonly confidenceLevel: number;
  readonly seMethod: 'jackknife' | 'analytical';
  readonly slope: number;
  readonly slopeSE: number;
  readonly slopeCI: readonly [number, number];
  readonly intercept: number;
  readonly interceptSE: number;
  readonly interceptCI: readonly [number, number];
  readonly xIntercept: number;
  readonly tStatSlopeZero: number;
  readonly pValueSlopeZero: number;
  readonly tStatSlopeOne: number;
  readonly pValueSlopeOne: number;
  readonly tStatInterceptZero: number;
  readonly pValueInterceptZero: number;
  readonly proportionalBias: boolean;
  readonly constantBias: boolean;
  readonly sigmaX: number;
  readonly sigmaY: number;
  readonly ssWeighted: number;
  readonly syx: number;
  readonly r: number;
  readonly xHat: readonly number[];
  readonly yHat: readonly number[];
  readonly residualsX: readonly number[];
  readonly residualsY: readonly number[];
  readonly residualsOrthogonal: readonly number[];
}

export interface PassingBablokOptions {
  readonly confidenceLevel?: number;
  /**
   * Association direction assumption per Passing & Bablok (1983):
   *  - `'auto'` (default): uses positive-correlation mode (`S < -1` shift) and seamlessly
   *    switches to mirror-symmetric negative-correlation mode (`S > +1` shift, equivalent
   *    to `posCor: false`) when true slope `< -1` would otherwise overflow the shifted median.
   *  - `true`: strictly positive-correlation mode (`S < -1`); returns `NaN` instead of
   *    silently clamping if shifted median index overflows.
   *  - `false`: strictly negative-correlation mode (mirror-symmetric `Y -> -Y`, cut at `S = +1`).
   */
  readonly posCor?: boolean | 'auto';
}

export interface PassingBablokResult {
  readonly method: 'passing_bablok';
  readonly n: number;
  readonly validSlopeCount: number;
  readonly offsetK: number;
  readonly confidenceLevel: number;
  readonly slope: number;
  readonly slopeCI: readonly [number | null, number | null];
  readonly intercept: number;
  readonly interceptCI: readonly [number | null, number | null];
  readonly proportionalBias: boolean;
  readonly constantBias: boolean;
  readonly cusum: {
    readonly hStat: number;
    readonly pValue: number;
    readonly linear: boolean;
    readonly nAbove: number;
    readonly nBelow: number;
  };
  readonly fittedY: readonly number[];
  readonly residuals: readonly number[];
}

interface CoreDemingFit {
  readonly slope: number;
  readonly intercept: number;
  readonly meanX: number;
  readonly meanY: number;
  readonly sxx: number;
  readonly syy: number;
  readonly sxy: number;
  readonly ssWeighted: number;
}

/**
 * Closed-form cancellation-free Deming slope & intercept minimizing:
 *   Q(a, b) = sum_i [ (x_i - x_i*)^2 + (y_i - a - b x_i*)^2 / lambda ]
 *           = (1 / (b^2 + lambda)) * sum_i (y_i - a - b x_i)^2
 * where lambda = sigma_y^2 / sigma_x^2.
 */
function solveDemingCore(xs: readonly number[], ys: readonly number[], lambda: number): CoreDemingFit {
  const n = xs.length;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i]!;
    sy += ys[i]!;
  }
  const meanX = sx / n;
  const meanY = sy / n;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - meanX;
    const dy = ys[i]! - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  let slope: number;
  const d = syy - lambda * sxx;
  if (Math.abs(sxy) <= 1e-300) {
    slope = d > 0 ? Infinity : 0;
  } else {
    const disc = Math.sqrt(d * d + 4 * lambda * sxy * sxy);
    // Avoid catastrophic cancellation when d < 0 by using the rationalized identity
    slope = d >= 0 ? (d + disc) / (2 * sxy) : (2 * lambda * sxy) / (disc - d);
  }

  const intercept = Number.isFinite(slope) ? meanY - slope * meanX : Number.NaN;
  const ssWeighted = Number.isFinite(slope)
    ? Math.max(0, (syy - 2 * slope * sxy + slope * slope * sxx) / (slope * slope + lambda))
    : Number.NaN;

  return { slope, intercept, meanX, meanY, sxx, syy, sxy, ssWeighted };
}

/**
 * Deming Type II Linear Regression accounting for error in both X and Y.
 */
export function demingRegression(
  xInput: ArrayLike<number>,
  yInput: ArrayLike<number>,
  options: DemingRegressionOptions = {},
): DemingRegressionResult {
  const lambda = options.varianceRatio ?? options.lambda ?? 1.0;
  if (!(lambda > 0) || !Number.isFinite(lambda)) {
    throw new Error(`Deming variance ratio lambda must be a finite positive number (got ${lambda})`);
  }
  const confidenceLevel = options.confidenceLevel ?? 0.95;
  if (!(confidenceLevel > 0 && confidenceLevel < 1)) {
    throw new Error(`confidenceLevel must be in (0, 1) (got ${confidenceLevel})`);
  }
  const seMethod = options.seMethod ?? 'jackknife';

  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < Math.min(xInput.length, yInput.length); i++) {
    const xi = xInput[i]!;
    const yi = yInput[i]!;
    if (Number.isFinite(xi) && Number.isFinite(yi)) {
      xs.push(xi);
      ys.push(yi);
    }
  }

  const n = xs.length;
  if (n < 3) {
    throw new Error(`Deming regression requires at least 3 finite (X, Y) pairs (got ${n})`);
  }

  const core = solveDemingCore(xs, ys, lambda);
  const { slope, intercept, sxx, syy, sxy, ssWeighted } = core;
  const df = n - 2;

  // True-value projections (xHat, yHat) and residuals
  const denom = slope * slope + lambda;
  const xHat = new Array<number>(n);
  const yHat = new Array<number>(n);
  const residualsX = new Array<number>(n);
  const residualsY = new Array<number>(n);
  const residualsOrthogonal = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const d = ys[i]! - (intercept + slope * xs[i]!);
    const xh = xs[i]! + (slope * d) / denom;
    const yh = intercept + slope * xh;
    xHat[i] = xh;
    yHat[i] = yh;
    residualsX[i] = xs[i]! - xh;
    residualsY[i] = ys[i]! - yh;
    // Signed scaled Deming residual such that sum(r_i^2) = ssWeighted
    residualsOrthogonal[i] = d / Math.sqrt(denom);
  }

  // Variance estimates under model E[Q] = (n - 2) * sigma_x^2
  const sigmaX2 = ssWeighted / df;
  const sigmaX = Math.sqrt(Math.max(0, sigmaX2));
  const sigmaY = Math.sqrt(Math.max(0, lambda * sigmaX2));
  const syx = Math.sqrt(Math.max(0, (ssWeighted * denom) / df));
  const r = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;

  let slopeSE: number;
  let interceptSE: number;

  if (seMethod === 'jackknife') {
    // Linnet (1990) / GraphPad Prism exact leave-one-out jackknife variance,
    // gracefully skipping degenerate leverage-1 LOO subfits where sxx collapses to 0.
    const subX = new Array<number>(n - 1);
    const subY = new Array<number>(n - 1);
    const validSlopes: number[] = [];
    const validIntercepts: number[] = [];
    const epsSxx = sxx > 0 ? 1e-24 * sxx : 0;

    let sumB = 0;
    let sumA = 0;
    for (let leave = 0; leave < n; leave++) {
      let ptr = 0;
      for (let i = 0; i < n; i++) {
        if (i === leave) continue;
        subX[ptr] = xs[i]!;
        subY[ptr] = ys[i]!;
        ptr++;
      }
      const subFit = solveDemingCore(subX, subY, lambda);
      if (
        subFit.sxx > epsSxx &&
        Number.isFinite(subFit.slope) &&
        Number.isFinite(subFit.intercept)
      ) {
        validSlopes.push(subFit.slope);
        validIntercepts.push(subFit.intercept);
        sumB += subFit.slope;
        sumA += subFit.intercept;
      }
    }

    const m = validSlopes.length;
    if (m >= 2) {
      const meanJB = sumB / m;
      const meanJA = sumA / m;
      let varB = 0;
      let varA = 0;
      for (let i = 0; i < m; i++) {
        const db = validSlopes[i]! - meanJB;
        const da = validIntercepts[i]! - meanJA;
        varB += db * db;
        varA += da * da;
      }
      const factor = (m - 1) / m;
      slopeSE = Math.sqrt(Math.max(0, factor * varB));
      interceptSE = Math.sqrt(Math.max(0, factor * varA));
    } else {
      const fallback = computeFullerAnalyticalSE(
        n,
        df,
        lambda,
        slope,
        sxx,
        syy,
        sxy,
        core.meanX,
        sigmaX,
        sigmaY,
      );
      slopeSE = fallback.slopeSE;
      interceptSE = fallback.interceptSE;
    }
  } else {
    const analytical = computeFullerAnalyticalSE(
      n,
      df,
      lambda,
      slope,
      sxx,
      syy,
      sxy,
      core.meanX,
      sigmaX,
      sigmaY,
    );
    slopeSE = analytical.slopeSE;
    interceptSE = analytical.interceptSE;
  }

  const alpha = 1 - confidenceLevel;
  const tCrit = tQuantile(1 - 0.5 * alpha, df);
  const slopeCI: [number, number] = [slope - tCrit * slopeSE, slope + tCrit * slopeSE];
  const interceptCI: [number, number] = [
    intercept - tCrit * interceptSE,
    intercept + tCrit * interceptSE,
  ];

  const tStatSlopeZero = slopeSE > 0 ? slope / slopeSE : Number.NaN;
  const pValueSlopeZero = Number.isFinite(tStatSlopeZero) ? tTwoSidedP(tStatSlopeZero, df) : Number.NaN;
  const tStatSlopeOne = slopeSE > 0 ? (slope - 1) / slopeSE : Number.NaN;
  const pValueSlopeOne = Number.isFinite(tStatSlopeOne) ? tTwoSidedP(tStatSlopeOne, df) : Number.NaN;
  const tStatInterceptZero = interceptSE > 0 ? intercept / interceptSE : Number.NaN;
  const pValueInterceptZero = Number.isFinite(tStatInterceptZero)
    ? tTwoSidedP(tStatInterceptZero, df)
    : Number.NaN;

  return {
    method: 'deming',
    n,
    df,
    lambda,
    confidenceLevel,
    seMethod,
    slope,
    slopeSE,
    slopeCI,
    intercept,
    interceptSE,
    interceptCI,
    xIntercept: Math.abs(slope) > 1e-15 ? -intercept / slope : Number.NaN,
    tStatSlopeZero,
    pValueSlopeZero,
    tStatSlopeOne,
    pValueSlopeOne,
    tStatInterceptZero,
    pValueInterceptZero,
    proportionalBias: slopeCI[0] > 1 || slopeCI[1] < 1,
    constantBias: interceptCI[0] > 0 || interceptCI[1] < 0,
    sigmaX,
    sigmaY,
    ssWeighted,
    syx,
    r,
    xHat,
    yHat,
    residualsX,
    residualsY,
    residualsOrthogonal,
  };
}

function computeFullerAnalyticalSE(
  n: number,
  df: number,
  lambda: number,
  slope: number,
  sxx: number,
  syy: number,
  sxy: number,
  meanX: number,
  sigmaX: number,
  sigmaY: number,
): { slopeSE: number; interceptSE: number } {
  if (!Number.isFinite(slope) || df <= 0 || n < 3) {
    return { slopeSE: Number.NaN, interceptSE: Number.NaN };
  }
  // Exact Fuller (1987, Theorem 1.2.1) / Gillard (2010) analytical Deming variance:
  //   Var(b) = (b^2 + lambda)^2 * (u*q - p^2) / ((n - 2) * ((q - lambda*u)^2 + 4*lambda*p^2))
  // Matches exact OLS MSE/Sxx as lambda -> Infinity and avoids dividing by b or biased sHatXX.
  const u = sxx / (n - 1);
  const q = syy / (n - 1);
  const p = sxy / (n - 1);
  const b2PlusLam = slope * slope + lambda;
  const diffQLamU = q - lambda * u;
  const denomFuller = df * (diffQLamU * diffQLamU + 4 * lambda * p * p);
  if (!(denomFuller > 1e-300)) {
    return { slopeSE: Number.NaN, interceptSE: Number.NaN };
  }
  const detCov = Math.max(0, u * q - p * p);
  const varSlope = (b2PlusLam * b2PlusLam * detCov) / denomFuller;
  const slopeSE = Math.sqrt(Math.max(0, varSlope));
  const varIntercept =
    (sigmaY * sigmaY + slope * slope * sigmaX * sigmaX) / n + meanX * meanX * varSlope;
  const interceptSE = Math.sqrt(Math.max(0, varIntercept));
  return { slopeSE, interceptSE };
}
function medianOf(arr: number[]): number {
  const n = arr.length;
  if (n === 0) return Number.NaN;
  const copy = arr.slice().sort((a, b) => a - b);
  const mid = n >> 1;
  return n % 2 === 1 ? copy[mid]! : 0.5 * (copy[mid - 1]! + copy[mid]!);
}

/**
 * Asymptotic Kolmogorov survival probability P(K >= x) = 2 * sum_{k=1}^inf (-1)^(k-1) exp(-2 k^2 x^2).
 */
function kolmogorovSurvival(x: number): number {
  if (!(x > 0)) return 1;
  if (x > 5) return 0;
  let sum = 0;
  const x2 = x * x;
  for (let k = 1; k <= 100; k++) {
    const term = Math.exp(-2 * k * k * x2);
    sum += k % 2 === 1 ? term : -term;
    if (term < 1e-15) break;
  }
  return Math.max(0, Math.min(1, 2 * sum));
}

function runPassingBablokPositiveCore(
  pairs: ReadonlyArray<{ x: number; y: number }>,
  confidenceLevel: number,
): { result: PassingBablokResult; medianOverflow: boolean } {
  const n = pairs.length;
  // Deterministic ordering by (x, y) makes vertical tie handling order-invariant
  const sortedPairs = pairs.slice().sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));

  const slopes: number[] = [];
  let offsetK = 0;

  for (let i = 0; i < n; i++) {
    const xi = sortedPairs[i]!.x;
    const yi = sortedPairs[i]!.y;
    for (let j = i + 1; j < n; j++) {
      const dx = sortedPairs[j]!.x - xi;
      const dy = sortedPairs[j]!.y - yi;
      if (dx === 0 && dy === 0) {
        continue; // Discard identical points
      }
      let s: number;
      if (dx === 0) {
        s = dy > 0 ? Infinity : -Infinity;
      } else {
        s = dy / dx;
      }
      if (s === -1) {
        continue; // Passing-Bablok omits exact S_ij = -1
      }
      if (s < -1) {
        offsetK++;
      }
      slopes.push(s);
    }
  }

  const N = slopes.length;
  if (N === 0) {
    throw new Error('Passing-Bablok regression failed: no valid pairwise slopes');
  }

  slopes.sort((a, b) => a - b);

  // Shifted median slope (1-based index converted to 0-based) without silent tail clamping
  let slope: number;
  let medianOverflow = false;
  if (N % 2 === 1) {
    const idx = (N - 1) / 2 + offsetK;
    if (idx < 0 || idx >= N) {
      medianOverflow = true;
      slope = Number.NaN;
    } else {
      slope = slopes[idx]!;
    }
  } else {
    const idx1 = N / 2 - 1 + offsetK;
    const idx2 = N / 2 + offsetK;
    if (idx1 < 0 || idx2 >= N) {
      medianOverflow = true;
      slope = Number.NaN;
    } else {
      slope = 0.5 * (slopes[idx1]! + slopes[idx2]!);
    }
  }

  // Nonparametric (1 - alpha) CI for slope
  const alpha = 1 - confidenceLevel;
  let slopeLower: number | null = null;
  let slopeUpper: number | null = null;
  if (!medianOverflow) {
    const zCrit = normalQuantile(1 - 0.5 * alpha);
    const cGamma = zCrit * Math.sqrt((n * (n - 1) * (2 * n + 5)) / 18);
    const m1 = Math.round((N - cGamma) / 2); // 1-based
    const m2 = N - m1 + 1; // 1-based
    const idxLo = m1 + offsetK - 1;
    const idxHi = m2 + offsetK - 1;
    slopeLower = idxLo >= 0 && idxLo < N && Number.isFinite(slopes[idxLo]!) ? slopes[idxLo]! : null;
    slopeUpper = idxHi >= 0 && idxHi < N && Number.isFinite(slopes[idxHi]!) ? slopes[idxHi]! : null;
  }

  // Intercept and its CI
  const intercept = Number.isFinite(slope)
    ? medianOf(pairs.map((p) => p.y - slope * p.x))
    : Number.NaN;
  let interceptLower: number | null = null;
  let interceptUpper: number | null = null;
  if (slopeLower !== null && slopeUpper !== null) {
    const a1 = medianOf(pairs.map((p) => p.y - slopeUpper * p.x));
    const a2 = medianOf(pairs.map((p) => p.y - slopeLower * p.x));
    interceptLower = Math.min(a1, a2);
    interceptUpper = Math.max(a1, a2);
  }

  // Fitted values and residuals in original input order
  const fittedY = pairs.map((p) => intercept + slope * p.x);
  const residuals = pairs.map((p, idx) => p.y - fittedY[idx]!);

  // Passing-Bablok CUSUM test for linearity (Section 2.4 of Passing & Bablok 1983):
  //  - Scale zero-residual tolerance relative to data magnitude (handles femtomolar scales)
  //  - Group tied projection distances D_i atomically before updating |cumSum| (order-invariant)
  let maxAbsY = 0;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (let i = 0; i < n; i++) {
    const yi = pairs[i]!.y;
    const fi = fittedY[i]!;
    if (Math.abs(yi) > maxAbsY) maxAbsY = Math.abs(yi);
    if (Number.isFinite(fi) && Math.abs(fi) > maxAbsY) maxAbsY = Math.abs(fi);
    if (yi < yMin) yMin = yi;
    if (yi > yMax) yMax = yi;
  }
  const yScale = Math.max(yMax - yMin, maxAbsY);
  const epsLine = yScale > 0 ? 1e-12 * yScale : 0;

  let nAbove = 0;
  let nBelow = 0;
  for (const r of residuals) {
    if (r > epsLine) nAbove++;
    else if (r < -epsLine) nBelow++;
  }

  let hStat = 0;
  let cusumP = 1;
  if (nAbove > 0 && nBelow > 0 && Number.isFinite(slope) && Math.abs(slope) > 1e-15) {
    const posScore = Math.sqrt(nBelow / nAbove);
    const negScore = -Math.sqrt(nAbove / nBelow);
    const denomD = Math.sqrt(1 + 1 / (slope * slope));
    const scored = pairs.map((p, idx) => {
      const r = residuals[idx]!;
      const score = r > epsLine ? posScore : r < -epsLine ? negScore : 0;
      const dist = (p.y + p.x / slope - intercept) / denomD;
      return { dist, score };
    });
    scored.sort((a, b) => a.dist - b.dist);
    const dMin = scored[0]!.dist;
    const dMax = scored[scored.length - 1]!.dist;
    const dScale = Math.max(dMax - dMin, Math.abs(dMin), Math.abs(dMax));
    const epsDist = dScale > 0 ? 1e-12 * dScale : 0;

    let cum = 0;
    let maxAbsCum = 0;
    let idx = 0;
    while (idx < scored.length) {
      const d0 = scored[idx]!.dist;
      let blockSum = scored[idx]!.score;
      idx++;
      while (idx < scored.length && Math.abs(scored[idx]!.dist - d0) <= epsDist) {
        blockSum += scored[idx]!.score;
        idx++;
      }
      cum += blockSum;
      const a = Math.abs(cum);
      if (a > maxAbsCum) maxAbsCum = a;
    }
    hStat = maxAbsCum / Math.sqrt(nAbove + nBelow);
    cusumP = kolmogorovSurvival(hStat);
  }

  const proportionalBias =
    (slopeLower !== null && slopeLower > 1) || (slopeUpper !== null && slopeUpper < 1);
  const constantBias =
    (interceptLower !== null && interceptLower > 0) ||
    (interceptUpper !== null && interceptUpper < 0);

  return {
    medianOverflow,
    result: {
      method: 'passing_bablok',
      n,
      validSlopeCount: N,
      offsetK,
      confidenceLevel,
      slope,
      slopeCI: [slopeLower, slopeUpper],
      intercept,
      interceptCI: [interceptLower, interceptUpper],
      proportionalBias,
      constantBias,
      cusum: {
        hStat,
        pValue: cusumP,
        linear: cusumP >= alpha,
        nAbove,
        nBelow,
      },
      fittedY,
      residuals,
    },
  };
}

function mirrorNegativePassingBablok(resNeg: PassingBablokResult): PassingBablokResult {
  const slope = -resNeg.slope;
  const intercept = -resNeg.intercept;
  const slopeLower = resNeg.slopeCI[1] !== null ? -resNeg.slopeCI[1] : null;
  const slopeUpper = resNeg.slopeCI[0] !== null ? -resNeg.slopeCI[0] : null;
  const interceptLower = resNeg.interceptCI[1] !== null ? -resNeg.interceptCI[1] : null;
  const interceptUpper = resNeg.interceptCI[0] !== null ? -resNeg.interceptCI[0] : null;
  const proportionalBias =
    (slopeLower !== null && slopeLower > 1) || (slopeUpper !== null && slopeUpper < 1);
  const constantBias =
    (interceptLower !== null && interceptLower > 0) ||
    (interceptUpper !== null && interceptUpper < 0);

  return {
    ...resNeg,
    slope,
    slopeCI: [slopeLower, slopeUpper],
    intercept,
    interceptCI: [interceptLower, interceptUpper],
    proportionalBias,
    constantBias,
    cusum: {
      ...resNeg.cusum,
      nAbove: resNeg.cusum.nBelow,
      nBelow: resNeg.cusum.nAbove,
    },
    fittedY: resNeg.fittedY.map((v) => -v),
    residuals: resNeg.residuals.map((v) => -v),
  };
}

/**
 * Passing-Bablok (1983) nonparametric method-comparison linear regression.
 * Robust to outliers and measurement error in both X and Y; supports both positive
 * association (`S < -1` shift) and mirror-symmetric negative association (`S > +1` shift).
 */
export function passingBablokRegression(
  xInput: ArrayLike<number>,
  yInput: ArrayLike<number>,
  options: PassingBablokOptions = {},
): PassingBablokResult {
  const confidenceLevel = options.confidenceLevel ?? 0.95;
  if (!(confidenceLevel > 0 && confidenceLevel < 1)) {
    throw new Error(`confidenceLevel must be in (0, 1) (got ${confidenceLevel})`);
  }
  const posCor = options.posCor ?? 'auto';

  const pairs: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < Math.min(xInput.length, yInput.length); i++) {
    const xi = xInput[i]!;
    const yi = yInput[i]!;
    if (Number.isFinite(xi) && Number.isFinite(yi)) {
      pairs.push({ x: xi, y: yi });
    }
  }

  const n = pairs.length;
  if (n < 3) {
    throw new Error(`Passing-Bablok regression requires at least 3 finite pairs (got ${n})`);
  }

  if (posCor === false) {
    const negPairs = pairs.map((p) => ({ x: p.x, y: -p.y }));
    return mirrorNegativePassingBablok(runPassingBablokPositiveCore(negPairs, confidenceLevel).result);
  }

  // For posCor === 'auto', select positive vs negative correlation mode symmetrically via the
  // sign of Kendall's concordant-minus-discordant pair count (strictly invariant to X <-> Y
  // swap, strictly anti-symmetric under y -> -y, and invariant to permutation/positive scaling).
  if (posCor === 'auto') {
    let concordant = 0;
    let discordant = 0;
    for (let i = 0; i < n; i++) {
      const xi = pairs[i]!.x;
      const yi = pairs[i]!.y;
      for (let j = i + 1; j < n; j++) {
        const dx = pairs[j]!.x - xi;
        const dy = pairs[j]!.y - yi;
        if ((dx > 0 && dy > 0) || (dx < 0 && dy < 0)) {
          concordant++;
        } else if ((dx > 0 && dy < 0) || (dx < 0 && dy > 0)) {
          discordant++;
        }
      }
    }
    if (discordant > concordant) {
      const negPairs = pairs.map((p) => ({ x: p.x, y: -p.y }));
      return mirrorNegativePassingBablok(
        runPassingBablokPositiveCore(negPairs, confidenceLevel).result,
      );
    }
  }

  const posRun = runPassingBablokPositiveCore(pairs, confidenceLevel);
  if (posRun.medianOverflow && posCor === 'auto') {
    const negPairs = pairs.map((p) => ({ x: p.x, y: -p.y }));
    const negRun = runPassingBablokPositiveCore(negPairs, confidenceLevel);
    return mirrorNegativePassingBablok(negRun.result);
  }
  return posRun.result;
}

export interface BlandAltmanOptions {
  /** Confidence level for bias & limits of agreement CIs in (0, 1). Default = 0.95. */
  readonly confidenceLevel?: number;
  /** SD multiplier for Limits of Agreement. Default = normalQuantile(1 - alpha/2) (~1.96 at 95%). */
  readonly loaMultiplier?: number;
  /**
   * Scale of differences:
   *  - `'difference'` (default): `B - A` (or `A - B` when `direction: 'x_minus_y'`)
   *  - `'percent'`: `100 * diff / mean`
   *  - `'ratio'`: `B / A` (or `A / B` when `direction: 'x_minus_y'`)
   */
  readonly mode?: 'difference' | 'percent' | 'ratio';
  /** Sign direction: `'y_minus_x'` (default, matching `pairedTTest(x, y)`) or `'x_minus_y'`. */
  readonly direction?: 'y_minus_x' | 'x_minus_y';
}

export interface BlandAltmanResult {
  readonly method: 'bland_altman';
  readonly mode: 'difference' | 'percent' | 'ratio';
  readonly direction: 'y_minus_x' | 'x_minus_y';
  readonly n: number;
  readonly df: number;
  readonly confidenceLevel: number;
  readonly loaMultiplier: number;
  /** Mean difference (or mean % difference / mean ratio). */
  readonly bias: number;
  /** Sample SD of differences (`n - 1` denominator). */
  readonly sd: number;
  /** Standard error of the bias (`sd / sqrt(n)`). */
  readonly seBias: number;
  /** Two-sided confidence interval for the bias using `t_{1-alpha/2, n-1}`. */
  readonly biasCI: readonly [number, number];
  /** Standard error of each Limit of Agreement per Bland & Altman (1999): `sd * sqrt(1/n + z^2/(2*(n-1)))`. */
  readonly seLoA: number;
  /** Lower Limit of Agreement (`bias - z * sd`). */
  readonly lowerLoA: number;
  /** Upper Limit of Agreement (`bias + z * sd`). */
  readonly upperLoA: number;
  /** Two-sided confidence interval for `lowerLoA`. */
  readonly lowerLoACI: readonly [number, number];
  /** Two-sided confidence interval for `upperLoA`. */
  readonly upperLoACI: readonly [number, number];
  /** One-sample t-statistic testing `H0: bias = 0` (or `1` for `'ratio'`). */
  readonly tStatBias: number;
  /** Two-sided p-value for constant bias. */
  readonly pValueBias: number;
  readonly constantBias: boolean;
  /** OLS slope of differences vs pair means (proportional bias test). */
  readonly proportionalBiasSlope: number;
  readonly proportionalBiasIntercept: number;
  readonly proportionalBiasPValue: number;
  readonly proportionalBias: boolean;
  readonly means: readonly number[];
  readonly differences: readonly number[];
}

/**
 * Bland-Altman (1986 / 1999) method-comparison agreement analysis:
 * computes mean bias, sample SD of differences, Limits of Agreement (`bias ± z * SD`),
 * exact CIs for bias and both LoAs, constant-bias t-test, and proportional-bias regression.
 */
export function blandAltman(
  xInput: ArrayLike<number>,
  yInput: ArrayLike<number>,
  options: BlandAltmanOptions = {},
): BlandAltmanResult {
  const confidenceLevel = options.confidenceLevel ?? 0.95;
  if (!(confidenceLevel > 0 && confidenceLevel < 1)) {
    throw new Error(`confidenceLevel must be in (0, 1) (got ${confidenceLevel})`);
  }
  const alpha = 1 - confidenceLevel;
  const loaMultiplier = options.loaMultiplier ?? normalQuantile(1 - 0.5 * alpha);
  if (!(loaMultiplier > 0) || !Number.isFinite(loaMultiplier)) {
    throw new Error(`loaMultiplier must be a finite positive number (got ${loaMultiplier})`);
  }
  const mode = options.mode ?? 'difference';
  const direction = options.direction ?? 'y_minus_x';

  const means: number[] = [];
  const differences: number[] = [];
  const len = Math.min(xInput.length, yInput.length);
  for (let i = 0; i < len; i++) {
    const xi = xInput[i]!;
    const yi = yInput[i]!;
    if (!Number.isFinite(xi) || !Number.isFinite(yi)) continue;
    const mean = 0.5 * (xi + yi);
    let diff: number;
    if (mode === 'difference') {
      diff = direction === 'y_minus_x' ? yi - xi : xi - yi;
    } else if (mode === 'percent') {
      if (mean === 0) continue;
      diff = (100 * (direction === 'y_minus_x' ? yi - xi : xi - yi)) / mean;
    } else {
      const denom = direction === 'y_minus_x' ? xi : yi;
      if (denom === 0) continue;
      diff = (direction === 'y_minus_x' ? yi : xi) / denom;
    }
    if (Number.isFinite(mean) && Number.isFinite(diff)) {
      means.push(mean);
      differences.push(diff);
    }
  }

  const n = differences.length;
  if (n < 3) {
    throw new Error(`Bland-Altman analysis requires at least 3 valid pairs (got ${n})`);
  }

  const df = n - 1;
  let sumD = 0;
  let sumM = 0;
  for (let i = 0; i < n; i++) {
    sumD += differences[i]!;
    sumM += means[i]!;
  }
  const bias = sumD / n;
  const meanM = sumM / n;

  let ssD = 0;
  let ssM = 0;
  let sMD = 0;
  for (let i = 0; i < n; i++) {
    const dd = differences[i]! - bias;
    const dm = means[i]! - meanM;
    ssD += dd * dd;
    ssM += dm * dm;
    sMD += dm * dd;
  }

  const sd = Math.sqrt(Math.max(0, ssD / df));
  const seBias = sd / Math.sqrt(n);
  const tCrit = tQuantile(1 - 0.5 * alpha, df);
  const biasCI: [number, number] = [bias - tCrit * seBias, bias + tCrit * seBias];

  const lowerLoA = bias - loaMultiplier * sd;
  const upperLoA = bias + loaMultiplier * sd;
  const seLoA = sd * Math.sqrt(1 / n + (loaMultiplier * loaMultiplier) / (2 * df));
  const lowerLoACI: [number, number] = [lowerLoA - tCrit * seLoA, lowerLoA + tCrit * seLoA];
  const upperLoACI: [number, number] = [upperLoA - tCrit * seLoA, upperLoA + tCrit * seLoA];

  const nullBias = mode === 'ratio' ? 1 : 0;
  const tStatBias =
    seBias > 0 ? (bias - nullBias) / seBias : bias === nullBias ? 0 : Math.sign(bias - nullBias) * Infinity;
  const pValueBias = Number.isFinite(tStatBias) ? tTwoSidedP(tStatBias, df) : 0;
  const constantBias = pValueBias < alpha;

  // Proportional bias: OLS of differences on means (df = n - 2)
  let proportionalBiasSlope = Number.NaN;
  let proportionalBiasIntercept = Number.NaN;
  let proportionalBiasPValue = Number.NaN;
  if (ssM > 0) {
    proportionalBiasSlope = sMD / ssM;
    proportionalBiasIntercept = bias - proportionalBiasSlope * meanM;
    let ssRes = 0;
    for (let i = 0; i < n; i++) {
      const r = differences[i]! - (proportionalBiasIntercept + proportionalBiasSlope * means[i]!);
      ssRes += r * r;
    }
    const dfReg = n - 2;
    const seSlope = Math.sqrt(Math.max(0, ssRes / dfReg) / ssM);
    if (seSlope > 0) {
      proportionalBiasPValue = tTwoSidedP(proportionalBiasSlope / seSlope, dfReg);
    } else {
      proportionalBiasPValue = Math.abs(proportionalBiasSlope) > 0 ? 0 : 1;
    }
  }
  const proportionalBias = Number.isFinite(proportionalBiasPValue) && proportionalBiasPValue < alpha;

  return {
    method: 'bland_altman',
    mode,
    direction,
    n,
    df,
    confidenceLevel,
    loaMultiplier,
    bias,
    sd,
    seBias,
    biasCI,
    seLoA,
    lowerLoA,
    upperLoA,
    lowerLoACI,
    upperLoACI,
    tStatBias,
    pValueBias,
    constantBias,
    proportionalBiasSlope,
    proportionalBiasIntercept,
    proportionalBiasPValue,
    proportionalBias,
    means,
    differences,
  };
}
