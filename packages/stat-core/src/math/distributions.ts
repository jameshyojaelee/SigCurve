/**
 * Pure-TypeScript exact probability distributions:
 * Normal, Student's t, Chi-square, F, Beta, Gamma, Binomial, Hypergeometric,
 * Exact Studentized Range (Copenhaver-Holland + cancellation-free survival integral),
 * Exact Dunnett Multivariate-t (unequal group sizes), and Studentized Maximum Modulus.
 *
 * Zero DOM / zero Node-only imports; Float64Array inner loops.
 */

import {
  EPS,
  INV_SQRT_2,
  LN_SQRT_2PI,
  SQRT_2,
  brentRoot,
  erfc,
  gaussLegendreNodesWeights,
  inverseRegularizedIncompleteBeta,
  inverseRegularizedIncompleteGammaP,
  inverseRegularizedIncompleteGammaQ,
  lnBeta,
  lnChoose,
  lnGamma,
  regularizedIncompleteBeta,
  regularizedIncompleteGammaP,
  regularizedIncompleteGammaQ,
} from './special.js';

// Precomputed 16-point and 24-point Gauss-Legendre quadrature tables
const GL16 = gaussLegendreNodesWeights(16);
const GL24 = gaussLegendreNodesWeights(24);

// ============================================================================
// Standard Normal Distribution (< 1e-15)
// ============================================================================

export function normalPdf(z: number): number {
  if (!Number.isFinite(z)) return 0;
  return Math.exp(-0.5 * z * z - LN_SQRT_2PI);
}

/** Standard normal CDF Phi(z) = P(Z <= z), accurate to < 1e-15 in both tails. */
export function normalCdf(z: number): number {
  if (Number.isNaN(z)) return NaN;
  if (z === Infinity) return 1;
  if (z === -Infinity) return 0;
  return 0.5 * erfc(-z * INV_SQRT_2);
}

/** Standard normal survival function 1 - Phi(z) = P(Z > z), accurate in right tail to < 1e-15. */
export function normalSf(z: number): number {
  if (Number.isNaN(z)) return NaN;
  if (z === Infinity) return 0;
  if (z === -Infinity) return 1;
  return 0.5 * erfc(z * INV_SQRT_2);
}

// Peter Acklam's inverse normal coefficients (initial approximation < 1.15e-9)
const ACKLAM_A = new Float64Array([
  -3.969683028665376e1,
  2.209460984245205e2,
  -2.759285104469687e2,
  1.38357751867269e2,
  -3.066479806614716e1,
  2.506628277459239,
]);
const ACKLAM_B = new Float64Array([
  -5.447609879822406e1,
  1.615858368580409e2,
  -1.556989798598866e2,
  6.680131188771972e1,
  -1.328068155288572e1,
]);
const ACKLAM_C = new Float64Array([
  -7.784894002430293e-3,
  -3.223964580411365e-1,
  -2.400758277161838,
  -2.549732539343734,
  4.374664141464968,
  2.938163982698783,
]);
const ACKLAM_D = new Float64Array([
  7.784695709041462e-3,
  3.224671290700398e-1,
  2.445134137142996,
  3.754408661907416,
]);

/**
 * Standard normal quantile Phi^{-1}(p), using Acklam's rational approximation
 * refined by 2 Halley steps against Cody's erfc to achieve < 1e-15 precision.
 */
export function normalQuantile(p: number): number {
  if (Number.isNaN(p) || p < 0 || p > 1) return NaN;
  if (p === 0) return -Infinity;
  if (p === 1) return Infinity;
  if (p === 0.5) return 0;

  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  let x: number;

  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    x =
      (((((ACKLAM_C[0]! * q + ACKLAM_C[1]!) * q + ACKLAM_C[2]!) * q +
        ACKLAM_C[3]!) *
        q +
        ACKLAM_C[4]!) *
        q +
        ACKLAM_C[5]!) /
      ((((ACKLAM_D[0]! * q + ACKLAM_D[1]!) * q + ACKLAM_D[2]!) * q +
        ACKLAM_D[3]!) *
        q +
        1);
  } else if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    x =
      ((((((ACKLAM_A[0]! * r + ACKLAM_A[1]!) * r + ACKLAM_A[2]!) * r +
        ACKLAM_A[3]!) *
        r +
        ACKLAM_A[4]!) *
        r +
        ACKLAM_A[5]!) *
        q) /
      (((((ACKLAM_B[0]! * r + ACKLAM_B[1]!) * r + ACKLAM_B[2]!) * r +
        ACKLAM_B[3]!) *
        r +
        ACKLAM_B[4]!) *
        r +
        1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(
      (((((ACKLAM_C[0]! * q + ACKLAM_C[1]!) * q + ACKLAM_C[2]!) * q +
        ACKLAM_C[3]!) *
        q +
        ACKLAM_C[4]!) *
        q +
        ACKLAM_C[5]!) /
      ((((ACKLAM_D[0]! * q + ACKLAM_D[1]!) * q + ACKLAM_D[2]!) * q +
        ACKLAM_D[3]!) *
        q +
        1)
    );
  }

  // Two Halley refinement steps for full float64 precision (< 1e-15)
  for (let i = 0; i < 2; i++) {
    const err = p <= 0.5 ? normalCdf(x) - p : (1 - p) - normalSf(x);
    const pdf = normalPdf(x);
    if (pdf <= 0) break;
    const u = err / pdf;
    const dx = u / (1 + 0.5 * x * u);
    x -= dx;
    if (Math.abs(dx) <= EPS * Math.abs(x)) break;
  }

  return x;
}

// ============================================================================
// Student's t Distribution
// ============================================================================

export function tPdf(x: number, df: number): number {
  if (Number.isNaN(x) || Number.isNaN(df) || df <= 0) return NaN;
  if (!Number.isFinite(df)) return normalPdf(x);
  if (!Number.isFinite(x)) return 0;
  const lnP =
    lnGamma(0.5 * (df + 1)) -
    lnGamma(0.5 * df) -
    0.5 * Math.log(df * Math.PI) -
    0.5 * (df + 1) * Math.log1p((x * x) / df);
  return Math.exp(lnP);
}

/** Two-sided Student's t p-value P(|T_df| >= |t|). */
export function tTwoSidedP(t: number, df: number): number {
  if (Number.isNaN(t) || Number.isNaN(df) || df <= 0) return NaN;
  if (!Number.isFinite(t)) return 0;
  if (t === 0) return 1;
  if (!Number.isFinite(df) || df > 1e12) return 2 * normalSf(Math.abs(t));
  const x = df / (df + t * t);
  return regularizedIncompleteBeta(x, 0.5 * df, 0.5);
}

/** Student's t CDF P(T_df <= t). */
export function tCdf(t: number, df: number): number {
  if (Number.isNaN(t) || Number.isNaN(df) || df <= 0) return NaN;
  if (t === Infinity) return 1;
  if (t === -Infinity) return 0;
  if (t === 0) return 0.5;
  if (!Number.isFinite(df) || df > 1e12) return normalCdf(t);
  const tail = 0.5 * regularizedIncompleteBeta(df / (df + t * t), 0.5 * df, 0.5);
  return t > 0 ? 1 - tail : tail;
}

/** Student's t survival function P(T_df > t). */
export function tSf(t: number, df: number): number {
  if (Number.isNaN(t) || Number.isNaN(df) || df <= 0) return NaN;
  if (t === Infinity) return 0;
  if (t === -Infinity) return 1;
  if (t === 0) return 0.5;
  if (!Number.isFinite(df) || df > 1e12) return normalSf(t);
  const tail = 0.5 * regularizedIncompleteBeta(df / (df + t * t), 0.5 * df, 0.5);
  return t > 0 ? tail : 1 - tail;
}

/** Student's t quantile (inverse CDF). */
export function tQuantile(p: number, df: number): number {
  if (Number.isNaN(p) || Number.isNaN(df) || df <= 0 || p < 0 || p > 1) return NaN;
  if (p === 0) return -Infinity;
  if (p === 1) return Infinity;
  if (p === 0.5) return 0;
  if (!Number.isFinite(df) || df > 1e12) return normalQuantile(p);

  // Exact closed forms for df = 1 (Cauchy) and df = 2
  if (df === 1) {
    return Math.tan(Math.PI * (p - 0.5));
  }
  if (df === 2) {
    const d = 2 * p - 1;
    return (d * Math.SQRT2) / Math.sqrt(1 - d * d);
  }

  const sign = p < 0.5 ? -1 : 1;
  const twoTail = p < 0.5 ? 2 * p : 2 * (1 - p);

  if (twoTail < 0.5) {
    // Solve I_y(df/2, 1/2) = twoTail => y = df / (df + t^2)
    const y = inverseRegularizedIncompleteBeta(twoTail, 0.5 * df, 0.5);
    return sign * Math.sqrt((df * (1 - y)) / y);
  } else {
    // Near median: solve I_u(1/2, df/2) = |2p - 1| => u = t^2 / (df + t^2)
    const u = inverseRegularizedIncompleteBeta(Math.abs(2 * p - 1), 0.5, 0.5 * df);
    return sign * Math.sqrt((df * u) / (1 - u));
  }
}

// ============================================================================
// Chi-Square Distribution
// ============================================================================

export function chi2Pdf(x: number, df: number): number {
  if (Number.isNaN(x) || Number.isNaN(df) || df <= 0) return NaN;
  if (x < 0) return 0;
  if (x === 0) return df < 2 ? Infinity : df === 2 ? 0.5 : 0;
  const a = 0.5 * df;
  return Math.exp((a - 1) * Math.log(x) - 0.5 * x - a * Math.LN2 - lnGamma(a));
}

export function chi2Cdf(x: number, df: number): number {
  if (Number.isNaN(x) || Number.isNaN(df) || df <= 0) return NaN;
  if (x <= 0) return 0;
  if (x === Infinity) return 1;
  return regularizedIncompleteGammaP(0.5 * df, 0.5 * x);
}

export function chi2Sf(x: number, df: number): number {
  if (Number.isNaN(x) || Number.isNaN(df) || df <= 0) return NaN;
  if (x <= 0) return 1;
  if (x === Infinity) return 0;
  return regularizedIncompleteGammaQ(0.5 * df, 0.5 * x);
}

export function chi2Quantile(p: number, df: number): number {
  if (Number.isNaN(p) || Number.isNaN(df) || df <= 0 || p < 0 || p > 1) return NaN;
  if (p === 0) return 0;
  if (p === 1) return Infinity;
  return 2 * inverseRegularizedIncompleteGammaP(0.5 * df, p);
}

// ============================================================================
// Snedecor's F Distribution
// ============================================================================

export function fPdf(x: number, df1: number, df2: number): number {
  if (Number.isNaN(x) || df1 <= 0 || df2 <= 0) return NaN;
  if (x < 0) return 0;
  if (x === 0) return df1 < 2 ? Infinity : df1 === 2 ? 1 : 0;
  const h1 = 0.5 * df1;
  const h2 = 0.5 * df2;
  const lnP =
    h1 * Math.log(df1) +
    h2 * Math.log(df2) +
    (h1 - 1) * Math.log(x) -
    (h1 + h2) * Math.log(df1 * x + df2) -
    lnBeta(h1, h2);
  return Math.exp(lnP);
}

export function fCdf(x: number, df1: number, df2: number): number {
  if (Number.isNaN(x) || Number.isNaN(df1) || Number.isNaN(df2) || df1 <= 0 || df2 <= 0) {
    return NaN;
  }
  if (x <= 0) return 0;
  if (x === Infinity) return 1;
  const d1x = df1 * x;
  return regularizedIncompleteBeta(d1x / (d1x + df2), 0.5 * df1, 0.5 * df2);
}

/** Upper-tail F survival function P(F_{df1, df2} > x) without cancellation. */
export function fSf(x: number, df1: number, df2: number): number {
  if (Number.isNaN(x) || Number.isNaN(df1) || Number.isNaN(df2) || df1 <= 0 || df2 <= 0) {
    return NaN;
  }
  if (x <= 0) return 1;
  if (x === Infinity) return 0;
  const d1x = df1 * x;
  return regularizedIncompleteBeta(df2 / (d1x + df2), 0.5 * df2, 0.5 * df1);
}

export function fQuantile(p: number, df1: number, df2: number): number {
  if (Number.isNaN(p) || df1 <= 0 || df2 <= 0 || p < 0 || p > 1) return NaN;
  if (p === 0) return 0;
  if (p === 1) return Infinity;
  if (p <= 0.5) {
    const u = inverseRegularizedIncompleteBeta(p, 0.5 * df1, 0.5 * df2);
    return ((df2 / df1) * u) / (1 - u);
  } else {
    const v = inverseRegularizedIncompleteBeta(1 - p, 0.5 * df2, 0.5 * df1);
    return ((df2 / df1) * (1 - v)) / v;
  }
}

// ============================================================================
// Beta, Gamma, Binomial, Hypergeometric Distributions
// ============================================================================

export function betaPdf(x: number, a: number, b: number): number {
  if (a <= 0 || b <= 0) return NaN;
  if (x < 0 || x > 1) return 0;
  if (x === 0) return a < 1 ? Infinity : a === 1 ? b : 0;
  if (x === 1) return b < 1 ? Infinity : b === 1 ? a : 0;
  return Math.exp((a - 1) * Math.log(x) + (b - 1) * Math.log1p(-x) - lnBeta(a, b));
}

export function betaCdf(x: number, a: number, b: number): number {
  return regularizedIncompleteBeta(x, a, b);
}

export function betaSf(x: number, a: number, b: number): number {
  return regularizedIncompleteBeta(1 - x, b, a);
}

export function betaQuantile(p: number, a: number, b: number): number {
  return inverseRegularizedIncompleteBeta(p, a, b);
}

export function gammaPdf(x: number, shape: number, scale = 1): number {
  if (shape <= 0 || scale <= 0) return NaN;
  if (x < 0) return 0;
  if (x === 0) return shape < 1 ? Infinity : shape === 1 ? 1 / scale : 0;
  const u = x / scale;
  return Math.exp((shape - 1) * Math.log(u) - u - lnGamma(shape) - Math.log(scale));
}

export function gammaCdf(x: number, shape: number, scale = 1): number {
  if (shape <= 0 || scale <= 0) return NaN;
  return regularizedIncompleteGammaP(shape, x / scale);
}

export function gammaSf(x: number, shape: number, scale = 1): number {
  if (shape <= 0 || scale <= 0) return NaN;
  return regularizedIncompleteGammaQ(shape, x / scale);
}

export function gammaQuantile(p: number, shape: number, scale = 1): number {
  if (shape <= 0 || scale <= 0) return NaN;
  return scale * inverseRegularizedIncompleteGammaP(shape, p);
}

export function gammaSfQuantile(q: number, shape: number, scale = 1): number {
  if (shape <= 0 || scale <= 0) return NaN;
  return scale * inverseRegularizedIncompleteGammaQ(shape, q);
}

export function binomialPmf(k: number, n: number, p: number): number {
  if (n < 0 || k < 0 || k > n || p < 0 || p > 1) return 0;
  const ki = Math.round(k);
  const ni = Math.round(n);
  if (p === 0) return ki === 0 ? 1 : 0;
  if (p === 1) return ki === ni ? 1 : 0;
  return Math.exp(
    lnChoose(ni, ki) + ki * Math.log(p) + (ni - ki) * Math.log1p(-p),
  );
}

/** Binomial CDF P(X <= k) = I_{1-p}(n - k, k + 1). */
export function binomialCdf(k: number, n: number, p: number): number {
  if (p < 0 || p > 1 || n < 0) return NaN;
  const kf = Math.floor(k);
  if (kf < 0) return 0;
  if (kf >= n) return 1;
  return regularizedIncompleteBeta(1 - p, n - kf, kf + 1);
}

/** Binomial survival function P(X >= k) = I_p(k, n - k + 1). */
export function binomialSf(k: number, n: number, p: number): number {
  if (p < 0 || p > 1 || n < 0) return NaN;
  const kc = Math.ceil(k);
  if (kc <= 0) return 1;
  if (kc > n) return 0;
  return regularizedIncompleteBeta(p, kc, n - kc + 1);
}

/** Hypergeometric PMF: drawing k successes from n draws in population N with K successes. */
export function hypergeomPmf(k: number, N: number, K: number, n: number): number {
  const minK = Math.max(0, n + K - N);
  const maxK = Math.min(n, K);
  if (k < minK || k > maxK) return 0;
  return Math.exp(lnChoose(K, k) + lnChoose(N - K, n - k) - lnChoose(N, n));
}

// ============================================================================
// Shared Composite Gauss-Legendre & Radial Chi Density Helpers
// ============================================================================

/**
 * Integrates f(x) over sorted breakpoints using composite Gauss-Legendre quadrature.
 */
function integrateCompositeGL(
  f: (x: number) => number,
  breaks: number[],
  highOrder = false,
): number {
  const gl = highOrder ? GL24 : GL16;
  const nodes = gl.nodes;
  const weights = gl.weights;
  const n = nodes.length;
  let total = 0;

  for (let b = 0; b < breaks.length - 1; b++) {
    const lo = breaks[b]!;
    const hi = breaks[b + 1]!;
    const half = 0.5 * (hi - lo);
    if (half <= 1e-15) continue;
    const mid = 0.5 * (lo + hi);
    let seg = 0;
    for (let i = 0; i < n; i++) {
      seg += weights[i]! * f(mid + half * nodes[i]!);
    }
    total += half * seg;
  }
  return total;
}

/**
 * Builds clean sorted unique breakpoints clamped to [minVal, maxVal].
 */
function cleanBreakpoints(raw: number[], minVal: number, maxVal: number): number[] {
  const filtered: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i]!;
    if (!Number.isFinite(v)) continue;
    const clamped = v < minVal ? minVal : v > maxVal ? maxVal : v;
    filtered.push(clamped);
  }
  filtered.sort((a, b) => a - b);
  const out: number[] = [];
  for (let i = 0; i < filtered.length; i++) {
    const v = filtered[i]!;
    if (out.length === 0 || v - out[out.length - 1]! > 1e-12 * Math.max(1, Math.abs(v))) {
      out.push(v);
    }
  }
  return out;
}

/**
 * Stirling-accurate log density of S = sqrt(chi2_df / df) at s > 0:
 * f_S(s) = (2/s) * ((a*s^2)^a * exp(-a*s^2) / Gamma(a)), where a = df/2.
 */
function logRadialChiDensity(s: number, df: number): number {
  if (s <= 0) return -Infinity;
  const a = 0.5 * df;
  const y = a * s * s;
  if (a >= 10) {
    const u = (y - a) / a; // s^2 - 1
    const main =
      Math.abs(u) < 0.25 ? a * (Math.log1p(u) - u) : a * (Math.log(s * s) - u);
    const inv = 1 / a;
    const inv2 = inv * inv;
    const delta =
      inv *
      (1 / 12 -
        inv2 *
          (1 / 360 -
            inv2 * (1 / 1260 - inv2 * (1 / 1680 - inv2 / 1188))));
    return Math.log(2 / s) + main + 0.5 * Math.log(a) - LN_SQRT_2PI - delta;
  }
  return Math.LN2 + a * Math.log(a) - lnGamma(a) + (df - 1) * Math.log(s) - y;
}

function radialChiDensity(s: number, df: number): number {
  const lp = logRadialChiDensity(s, df);
  return lp < -745 ? 0 : Math.exp(lp);
}

// ============================================================================
// Exact Studentized Range Distribution Q_{k, df} (< 1e-11)
// Copenhaver-Holland (1988) AS 190 + Cancellation-Free Upper Tail Survival
// ============================================================================

/**
 * Exact CDF of the range W_k = max(Z_1..Z_k) - min(Z_1..Z_k) for k i.i.d. N(0,1),
 * via Copenhaver-Holland (1988) identity:
 * F_k(w) = [2*Phi(w/2) - 1]^k + 2k * int_{w/2}^{inf} phi(u) * [Phi(u) - Phi(u-w)]^{k-1} du.
 */
function normalRangeCdfDirect(w: number, k: number): number {
  if (w <= 0) return 0;
  if (k === 2) return 1 - 2 * normalSf(w * INV_SQRT_2);
  const hw = 0.5 * w;
  const centerTerm = Math.pow(Math.max(0, 1 - 2 * normalSf(hw)), k);
  const upper = Math.max(hw + 11, 11);
  const breaks = cleanBreakpoints(
    [hw, hw + 0.75, hw + 2.0, hw + 4.5, hw + 8.0, upper],
    hw,
    upper,
  );
  const integral = integrateCompositeGL((u) => {
    const phi = normalPdf(u);
    if (phi === 0) return 0;
    const diff = u - w < 0 ? normalCdf(u) - normalCdf(u - w) : normalSf(u - w) - normalSf(u);
    if (diff <= 0) return 0;
    return phi * Math.pow(diff, k - 1);
  }, breaks);
  const val = centerTerm + 2 * k * integral;
  return val > 1 ? 1 : val < 0 ? 0 : val;
}

/**
 * Exact survival function P(W_k > w) = 1 - F_k(w) using strictly non-negative
 * integrand with zero catastrophic cancellation even for p < 1e-15:
 * P(W_k > w) = k * int_{-inf}^{inf} phi(x) * Sf(x)^{k-1} * [1 - (1 - Sf(x+w)/Sf(x))^{k-1}] dx.
 */
function normalRangeSfDirect(w: number, k: number): number {
  if (w <= 0) return 1;
  if (k === 2) return 2 * normalSf(w * INV_SQRT_2);
  const c = -0.5 * w;
  const lo = c - 10;
  const hi = Math.max(c + 10, 9);
  const rawBreaks = [lo, c - 4.5, c - 1.8, c, c + 1.8, c + 4.5, c + 10, hi];
  if (c + 4.5 < 0 && hi > 0) rawBreaks.push(-2, 0, 2, 5);
  const breaks = cleanBreakpoints(rawBreaks, lo, hi);

  const km1 = k - 1;
  const integral = integrateCompositeGL((x) => {
    const phi = normalPdf(x);
    if (phi === 0) return 0;
    const sfX = normalSf(x);
    if (sfX <= 0) return 0;
    const sfXw = normalSf(x + w);
    if (sfXw <= 0) return 0;

    const r = sfXw / sfX;
    let factor: number;
    if (r <= 0.5) {
      factor = -Math.expm1(km1 * Math.log1p(-r));
    } else {
      const pDiff = x < 0 ? normalCdf(x + w) - normalCdf(x) : sfX - sfXw;
      const ratio = pDiff <= 0 ? 0 : pDiff >= sfX ? 1 : pDiff / sfX;
      factor = 1 - Math.pow(ratio, km1);
    }
    return phi * Math.pow(sfX, km1) * factor;
  }, breaks);

  const val = k * integral;
  return val > 1 ? 1 : val < 0 ? 0 : val;
}

export function normalRangeCdf(w: number, k: number): number {
  if (w <= 0) return 0;
  if (k < 2) return NaN;
  if (k === 2) return 1 - 2 * normalSf(w * INV_SQRT_2);
  if (w > 4.5) return Math.max(0, 1 - normalRangeSfDirect(w, k));
  return normalRangeCdfDirect(w, k);
}

export function normalRangeSf(w: number, k: number): number {
  if (w <= 0) return 1;
  if (k < 2) return NaN;
  if (k === 2) return 2 * normalSf(w * INV_SQRT_2);
  if (w < 0.75) return Math.max(0, 1 - normalRangeCdfDirect(w, k));
  return normalRangeSfDirect(w, k);
}

/**
 * Exact Studentized Range Survival Function P(Q_{k, df} > q) (exact Tukey HSD p-value).
 * Achieves < 1e-11 accuracy across finite and infinite df, including tiny p-values.
 */
export function studentizedRangeSf(q: number, k: number, df: number): number {
  if (Number.isNaN(q) || Number.isNaN(k) || Number.isNaN(df) || k < 2 || df <= 0) {
    return NaN;
  }
  if (q <= 0) return 1;
  if (q === Infinity) return 0;
  if (!Number.isFinite(df) || df > 1e8) {
    return normalRangeSf(q, k);
  }
  // Exact closed form for k = 2: Q_{2, df} = sqrt(2) * |T_{df}|
  if (k === 2) {
    return tTwoSidedP(q * INV_SQRT_2, df);
  }

  // Peak of [1 - F_k(q*s)] * f_S(s) is shifted left to sStar = sqrt((df-1)/(df + q^2/2))
  const dfm1 = Math.max(df - 1, 0);
  const s0 = Math.sqrt(dfm1 / df);
  const sig0 = 1 / Math.sqrt(2 * df);
  const sStar = Math.sqrt(dfm1 / (df + 0.5 * q * q));
  const sigStar = 1 / Math.sqrt(2 * df + q * q);

  const sMax = Math.max(s0 + 13 * sig0, Math.sqrt((df + 18 * Math.sqrt(2 * df) + 90) / df));
  const rawBreaks = [
    0,
    sStar - 5 * sigStar,
    sStar - 2 * sigStar,
    sStar,
    sStar + 2 * sigStar,
    sStar + 5 * sigStar,
    sStar + 10 * sigStar,
    s0 - 4 * sig0,
    s0,
    s0 + 4 * sig0,
    sMax,
  ];
  const breaks = cleanBreakpoints(rawBreaks, 0, sMax);

  // For fractional 0 < df < 1, substitute s = u^2 so ds/du = 2u removes integrable singularity
  let val: number;
  if (df < 1) {
    const uBreaks = breaks.map((s) => Math.sqrt(s));
    val = integrateCompositeGL((u) => {
      const s = u * u;
      if (s <= 0) return 0;
      const fs = radialChiDensity(s, df);
      if (fs === 0) return 0;
      return 2 * u * fs * normalRangeSf(q * s, k);
    }, uBreaks);
  } else {
    val = integrateCompositeGL((s) => {
      if (s <= 0) return 0;
      const fs = radialChiDensity(s, df);
      if (fs === 0) return 0;
      return fs * normalRangeSf(q * s, k);
    }, breaks);
  }

  return val > 1 ? 1 : val < 0 ? 0 : val;
}

/**
 * Exact Studentized Range CDF P(Q_{k, df} <= q), accurate to < 1e-11.
 */
export function studentizedRangeCdf(q: number, k: number, df: number): number {
  if (Number.isNaN(q) || Number.isNaN(k) || Number.isNaN(df) || k < 2 || df <= 0) {
    return NaN;
  }
  if (q <= 0) return 0;
  if (q === Infinity) return 1;
  if (!Number.isFinite(df) || df > 1e8) {
    return normalRangeCdf(q, k);
  }
  if (k === 2) {
    return 1 - tTwoSidedP(q * INV_SQRT_2, df);
  }

  // Use direct CDF integral when q is small so lower tail stays accurate
  if (q < 1.5) {
    const dfm1 = Math.max(df - 1, 0);
    const s0 = Math.sqrt(dfm1 / df);
    const sig0 = 1 / Math.sqrt(2 * df);
    const sMax = Math.max(s0 + 13 * sig0, Math.sqrt((df + 18 * Math.sqrt(2 * df) + 90) / df));
    const breaks = cleanBreakpoints(
      [0, s0 - 6 * sig0, s0 - 2.5 * sig0, s0, s0 + 2.5 * sig0, s0 + 6 * sig0, sMax],
      0,
      sMax,
    );
    let val: number;
    if (df < 1) {
      const uBreaks = breaks.map((s) => Math.sqrt(s));
      val = integrateCompositeGL((u) => {
        const s = u * u;
        if (s <= 0) return 0;
        const fs = radialChiDensity(s, df);
        if (fs === 0) return 0;
        return 2 * u * fs * normalRangeCdf(q * s, k);
      }, uBreaks);
    } else {
      val = integrateCompositeGL((s) => {
        if (s <= 0) return 0;
        const fs = radialChiDensity(s, df);
        if (fs === 0) return 0;
        return fs * normalRangeCdf(q * s, k);
      }, breaks);
    }
    return val > 1 ? 1 : val < 0 ? 0 : val;
  }

  return Math.max(0, Math.min(1, 1 - studentizedRangeSf(q, k, df)));
}

/**
 * Exact Studentized Range Quantile: finds q such that P(Q_{k, df} <= q) = p.
 */
export function studentizedRangeQuantile(p: number, k: number, df: number): number {
  if (Number.isNaN(p) || Number.isNaN(k) || Number.isNaN(df) || k < 2 || df <= 0 || p < 0 || p > 1) {
    return NaN;
  }
  if (p === 0) return 0;
  if (p === 1) return Infinity;
  if (k === 2) {
    return SQRT_2 * tQuantile(0.5 * (1 + p), df);
  }

  const targetSf = 1 - p;
  // Bracket using Bonferroni t-based estimate
  const m = (k * (k - 1)) / 2;
  const approx = SQRT_2 * tQuantile(1 - targetSf / (2 * Math.max(1, m)), df);
  let lo = Math.max(1e-8, Number.isFinite(approx) ? approx * 0.4 : 0.5);
  let hi = Math.max(lo * 2, Number.isFinite(approx) ? approx * 1.5 : 5);

  const evalFn = (q: number) =>
    p > 0.5 ? targetSf - studentizedRangeSf(q, k, df) : studentizedRangeCdf(q, k, df) - p;

  while (evalFn(lo) > 0 && lo > 1e-12) lo *= 0.25;
  if (evalFn(lo) > 0) lo = 0;
  while (evalFn(hi) < 0 && hi < 1e9) hi *= 2;

  return brentRoot(evalFn, lo, hi, 1e-11, 100);
}

// ============================================================================
// Exact Dunnett Multivariate-t Distribution (< 1e-10)
// Supports arbitrary unequal group sizes via correlation factors lambda_i = sqrt(n_i/(n_0+n_i))
// Also provides Studentized Maximum Modulus (lambda_i = 0) for Dunnett T3
// ============================================================================

/**
 * Computes inner survival probability 1 - G(w, z) for Dunnett given w = c*s and common factor z.
 */
function dunnettConditionalSf(
  w: number,
  z: number,
  lambdas: Float64Array,
  oneMinusL2Sqrt: Float64Array,
  twoSided: boolean,
): number {
  const m = lambdas.length;
  let logProd = 0;
  let useDirectProd = false;
  let prod = 1;

  for (let i = 0; i < m; i++) {
    const lam = lambdas[i]!;
    const denom = oneMinusL2Sqrt[i]!;
    let qi: number;
    if (twoSided) {
      const a = (-w + lam * z) / denom;
      const b = (w + lam * z) / denom;
      // q_i = P(U_i < a) + P(U_i > b) = Phi(a) + Sf(b)
      qi = normalCdf(a) + normalSf(b);
    } else {
      const b = (w + lam * z) / denom;
      qi = normalSf(b);
    }
    if (qi >= 1) return 1;
    if (qi > 0.5) {
      useDirectProd = true;
      break;
    }
    logProd += Math.log1p(-qi);
  }

  if (!useDirectProd) {
    return -Math.expm1(logProd);
  }

  for (let i = 0; i < m; i++) {
    const lam = lambdas[i]!;
    const denom = oneMinusL2Sqrt[i]!;
    let pi: number;
    if (twoSided) {
      const a = (-w + lam * z) / denom;
      const b = (w + lam * z) / denom;
      pi = b < 0 ? normalCdf(b) - normalCdf(a) : normalSf(a) - normalSf(b);
    } else {
      const b = (w + lam * z) / denom;
      pi = normalCdf(b);
    }
    if (pi <= 0) return 1;
    prod *= pi;
  }
  return Math.max(0, Math.min(1, 1 - prod));
}

/**
 * Computes Dunnett normal-limit survival probability P(max |Z_i| > w) (or max Z_i > w)
 * where Corr(Z_i, Z_j) = lambdas[i] * lambdas[j].
 */
function dunnettNormalSf(
  w: number,
  lambdas: Float64Array,
  oneMinusL2Sqrt: Float64Array,
  maxLam: number,
  twoSided: boolean,
): number {
  const m = lambdas.length;
  if (m === 0) return 0;
  if (twoSided && w <= 0) return 1;

  // Special case: zero correlation (Studentized Maximum Modulus) -> closed form!
  if (maxLam === 0) {
    const q = twoSided ? 2 * normalSf(w) : normalSf(w);
    if (q >= 1) return 1;
    if (q <= 0) return 0;
    return -Math.expm1(m * Math.log1p(-q));
  }

  const sigZ = Math.sqrt(Math.max(1e-12, 1 - maxLam * maxLam));

  if (twoSided) {
    // Integrand is EVEN in z: integrate over [0, inf) and multiply by 2
    const zPeak = maxLam * w;
    const zMax = Math.max(11, zPeak + 10 * sigZ);
    const breaks = cleanBreakpoints(
      [
        0,
        1.5,
        4.0,
        8.5,
        zPeak - 4 * sigZ,
        zPeak - 1.5 * sigZ,
        zPeak,
        zPeak + 1.5 * sigZ,
        zPeak + 4 * sigZ,
        zMax,
      ],
      0,
      zMax,
    );
    const integral = integrateCompositeGL((z) => {
      const phi = normalPdf(z);
      if (phi === 0) return 0;
      return phi * dunnettConditionalSf(w, z, lambdas, oneMinusL2Sqrt, true);
    }, breaks);
    const val = 2 * integral;
    return val > 1 ? 1 : val < 0 ? 0 : val;
  } else {
    // One-sided: peak of phi(z) * (1 - G_one(w, z)) near zPeak = -maxLam * w (when w > 0)
    const zPeak = w > 0 ? -maxLam * w : 0;
    const zMin = Math.min(-11, zPeak - 10 * sigZ);
    const zMax = Math.max(11, zPeak + 10 * sigZ);
    const breaks = cleanBreakpoints(
      [
        zMin,
        zPeak - 4 * sigZ,
        zPeak - 1.5 * sigZ,
        zPeak,
        zPeak + 1.5 * sigZ,
        zPeak + 4 * sigZ,
        -4,
        -1.5,
        0,
        1.5,
        4,
        zMax,
      ],
      zMin,
      zMax,
    );
    const val = integrateCompositeGL((z) => {
      const phi = normalPdf(z);
      if (phi === 0) return 0;
      return phi * dunnettConditionalSf(w, z, lambdas, oneMinusL2Sqrt, false);
    }, breaks);
    return val > 1 ? 1 : val < 0 ? 0 : val;
  }
}

/**
 * Exact Dunnett Multivariate-t Survival Function:
 * - twoSided=true: P(max_{1<=i<=m} |T_i| > c)
 * - twoSided=false: P(max_{1<=i<=m} T_i > c)
 *
 * `lambdas` has length m with lambdas[i] = sqrt(n_i / (n_0 + n_i)) in [0, 1).
 * For equal group sizes n_i = n_0, lambdas[i] = Math.SQRT1_2 (rho = 0.5).
 * Achieves < 1e-10 accuracy even for unequal group sizes and extreme tails.
 */
export function dunnettSf(
  c: number,
  lambdasInput: ArrayLike<number>,
  df: number,
  twoSided = true,
): number {
  const m = lambdasInput.length;
  if (Number.isNaN(c) || Number.isNaN(df) || df <= 0 || m < 1) return NaN;
  if (twoSided && c <= 0) return 1;
  if (c === Infinity) return 0;
  if (!twoSided && c === -Infinity) return 1;

  // Single comparison reduces to Student's t
  if (m === 1) {
    return twoSided ? tTwoSidedP(c, df) : tSf(c, df);
  }

  const lambdas = new Float64Array(m);
  const oneMinusL2Sqrt = new Float64Array(m);
  let maxLam = 0;
  for (let i = 0; i < m; i++) {
    const l = lambdasInput[i]!;
    if (l < 0 || l >= 1 || Number.isNaN(l)) return NaN;
    lambdas[i] = l;
    oneMinusL2Sqrt[i] = Math.sqrt(1 - l * l);
    if (l > maxLam) maxLam = l;
  }

  if (!Number.isFinite(df) || df > 1e8) {
    return dunnettNormalSf(c, lambdas, oneMinusL2Sqrt, maxLam, twoSided);
  }

  const dfm1 = Math.max(df - 1, 0);
  const s0 = Math.sqrt(dfm1 / df);
  const sig0 = 1 / Math.sqrt(2 * df);
  const cEff = c > 0 ? c : 0;
  const sStar = Math.sqrt(dfm1 / (df + cEff * cEff));
  const sigStar = 1 / Math.sqrt(2 * (df + cEff * cEff));
  const sMax = Math.max(s0 + 13 * sig0, Math.sqrt((df + 18 * Math.sqrt(2 * df) + 90) / df));

  const breaks = cleanBreakpoints(
    [
      0,
      sStar - 5 * sigStar,
      sStar - 2 * sigStar,
      sStar,
      sStar + 2 * sigStar,
      sStar + 5 * sigStar,
      sStar + 10 * sigStar,
      s0 - 4 * sig0,
      s0,
      s0 + 4 * sig0,
      sMax,
    ],
    0,
    sMax,
  );

  // For fractional 0 < df < 1, substitute s = u^2 so ds/du = 2u removes integrable singularity at s = 0
  let val: number;
  if (df < 1) {
    const uBreaks = breaks.map((s) => Math.sqrt(s));
    val = integrateCompositeGL(
      (u) => {
        const s = u * u;
        if (s <= 0) return 0;
        const fs = radialChiDensity(s, df);
        if (fs === 0) return 0;
        return 2 * u * fs * dunnettNormalSf(c * s, lambdas, oneMinusL2Sqrt, maxLam, twoSided);
      },
      uBreaks,
      maxLam === 0,
    );
  } else {
    val = integrateCompositeGL(
      (s) => {
        if (s <= 0) return 0;
        const fs = radialChiDensity(s, df);
        if (fs === 0) return 0;
        return fs * dunnettNormalSf(c * s, lambdas, oneMinusL2Sqrt, maxLam, twoSided);
      },
      breaks,
      maxLam === 0, // Use 24-pt GL for fast 1D SMM integral
    );
  }

  return val > 1 ? 1 : val < 0 ? 0 : val;
}

/**
 * Exact Dunnett Multivariate-t CDF = 1 - dunnettSf(c, lambdas, df, twoSided).
 */
export function dunnettCdf(
  c: number,
  lambdas: ArrayLike<number>,
  df: number,
  twoSided = true,
): number {
  const sf = dunnettSf(c, lambdas, df, twoSided);
  if (Number.isNaN(sf)) return NaN;
  return Math.max(0, Math.min(1, 1 - sf));
}

/**
 * Exact Dunnett Quantile: finds c such that dunnettCdf(c, lambdas, df, twoSided) = p.
 */
export function dunnettQuantile(
  p: number,
  lambdas: ArrayLike<number>,
  df: number,
  twoSided = true,
): number {
  const m = lambdas.length;
  if (Number.isNaN(p) || Number.isNaN(df) || df <= 0 || m < 1 || p < 0 || p > 1) {
    return NaN;
  }
  if (p === 1) return Infinity;
  if (p === 0) return twoSided ? 0 : -Infinity;
  if (m === 1) {
    return twoSided ? tQuantile(0.5 * (1 + p), df) : tQuantile(p, df);
  }

  const targetSf = 1 - p;
  const bonfP = twoSided ? 1 - targetSf / (2 * m) : 1 - targetSf / m;
  const approx = tQuantile(Math.max(0.5001, Math.min(1 - 1e-15, bonfP)), df);
  let lo = twoSided ? Math.max(1e-8, approx * 0.3) : Math.min(-1, approx - 3);
  let hi = Math.max(lo + 1, Number.isFinite(approx) ? approx * 1.4 : 5);

  const fn = (c: number) => targetSf - dunnettSf(c, lambdas, df, twoSided);
  while (fn(lo) > 0) {
    if (twoSided) {
      lo *= 0.25;
      if (lo < 1e-12) {
        lo = 0;
        break;
      }
    } else {
      lo = lo < 0 ? lo * 2 : -1;
      if (lo < -1e6) break;
    }
  }
  while (fn(hi) < 0 && hi < 1e8) {
    hi = hi > 0 ? hi * 2 : 1;
  }

  return brentRoot(fn, lo, hi, 1e-11, 100);
}

/**
 * Exact Studentized Maximum Modulus (SMM) Survival Function P(max_{1<=i<=m} |Z_i / S| > c)
 * for Dunnett T3 multiple comparisons (exact Dunnett with rho = 0).
 */
export function smmSf(c: number, m: number, df: number): number {
  if (m < 1 || df <= 0) return NaN;
  const zeros = new Float64Array(m);
  return dunnettSf(c, zeros, df, true);
}

export function smmCdf(c: number, m: number, df: number): number {
  const sf = smmSf(c, m, df);
  return Number.isNaN(sf) ? NaN : Math.max(0, Math.min(1, 1 - sf));
}

export function smmQuantile(p: number, m: number, df: number): number {
  if (m < 1 || df <= 0) return NaN;
  const zeros = new Float64Array(m);
  return dunnettQuantile(p, zeros, df, true);
}
