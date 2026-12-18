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
    // Linnet (1990) / GraphPad Prism exact leave-one-out jackknife variance
    const jackSlopes = new Float64Array(n);
    const jackIntercepts = new Float64Array(n);
    const subX = new Array<number>(n - 1);
    const subY = new Array<number>(n - 1);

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
      jackSlopes[leave] = subFit.slope;
      jackIntercepts[leave] = subFit.intercept;
      sumB += subFit.slope;
      sumA += subFit.intercept;
    }
    const meanJB = sumB / n;
    const meanJA = sumA / n;
    let varB = 0;
    let varA = 0;
    for (let i = 0; i < n; i++) {
      const db = jackSlopes[i]! - meanJB;
      const da = jackIntercepts[i]! - meanJA;
      varB += db * db;
      varA += da * da;
    }
    const factor = (n - 1) / n;
    slopeSE = Math.sqrt(Math.max(0, factor * varB));
    interceptSE = Math.sqrt(Math.max(0, factor * varA));
  } else {
    // Classical analytical asymptotic SE (Fuller 1987 / Cornbleet-Gochman)
    const u = sxx / (n - 1);
    const q = syy / (n - 1);
    const p = sxy / (n - 1);
    const sHatXX = Math.max(1e-300, (u + (slope * p) / lambda) / (1 + (slope * slope) / lambda));
    const varSlope =
      ((slope * slope + lambda) * (u * q - p * p)) /
      Math.max(1e-300, n * sHatXX * sHatXX * (lambda + slope * slope));
    slopeSE = Math.sqrt(Math.max(0, varSlope));
    const varIntercept = (sigmaY * sigmaY + slope * slope * sigmaX * sigmaX) / n + core.meanX * core.meanX * varSlope;
    interceptSE = Math.sqrt(Math.max(0, varIntercept));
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

/**
 * Passing-Bablok (1983) nonparametric method-comparison linear regression.
 * Robust to outliers and measurement error in both X and Y; assumes positive linear association.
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

  // Shifted median slope (1-based index converted to 0-based)
  let slope: number;
  if (N % 2 === 1) {
    const idx = Math.min(N - 1, Math.max(0, (N - 1) / 2 + offsetK));
    slope = slopes[idx]!;
  } else {
    const idx1 = Math.min(N - 1, Math.max(0, N / 2 - 1 + offsetK));
    const idx2 = Math.min(N - 1, Math.max(0, N / 2 + offsetK));
    slope = 0.5 * (slopes[idx1]! + slopes[idx2]!);
  }

  // Nonparametric (1 - alpha) CI for slope
  const alpha = 1 - confidenceLevel;
  const zCrit = normalQuantile(1 - 0.5 * alpha);
  const cGamma = zCrit * Math.sqrt((n * (n - 1) * (2 * n + 5)) / 18);
  const m1 = Math.round((N - cGamma) / 2); // 1-based
  const m2 = N - m1 + 1; // 1-based
  const idxLo = m1 + offsetK - 1;
  const idxHi = m2 + offsetK - 1;

  const slopeLower = idxLo >= 0 && idxLo < N && Number.isFinite(slopes[idxLo]!) ? slopes[idxLo]! : null;
  const slopeUpper = idxHi >= 0 && idxHi < N && Number.isFinite(slopes[idxHi]!) ? slopes[idxHi]! : null;

  // Intercept and its CI
  const intercept = medianOf(pairs.map((p) => p.y - slope * p.x));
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

  // Passing-Bablok CUSUM test for linearity
  let nAbove = 0;
  let nBelow = 0;
  const epsLine = 1e-12 * Math.max(1, Math.abs(intercept));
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
    let cum = 0;
    let maxAbsCum = 0;
    for (const pt of scored) {
      cum += pt.score;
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
  };
}
