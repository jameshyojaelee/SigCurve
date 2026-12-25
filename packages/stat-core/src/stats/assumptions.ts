/**
 * Normality, lognormality, QQ-quantile, and homogeneity-of-variance assumption tests:
 * - Shapiro-Wilk W (Royston 1995 AS R94, 3 <= n <= 5000)
 * - D'Agostino-Pearson K^2 omnibus normality test
 * - Anderson-Darling A^2 with Stephens (1986) modified A*^2 p-value
 * - Normal vs Lognormal AICc likelihood comparison (Jacobian-adjusted)
 * - QQ-plot theoretical normal quantiles
 * - Brown-Forsythe (median-centered Levene), Levene (mean-centered), and Bartlett chi^2
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  INV_SQRT_2,
  LN_SQRT_2PI,
  chi2Sf,
  erfcx,
  fSf,
  normalCdf,
  normalQuantile,
  normalSf,
  welfordMeanM2,
} from '../math/index.js';
import type {
  AssumptionTestKind,
  AssumptionsAnalysisResult,
  GroupAssumptionsResult,
} from '../schema/types.js';
import {
  cleanFinite,
  median,
  sortedCopy,
  type NamedNumericGroup,
} from './descriptive.js';

export interface ShapiroWilkResult {
  w: number;
  pValue: number;
  passed: boolean;
}

export interface DAgostinoPearsonResult {
  k2: number;
  zSkew: number;
  zKurt: number;
  pValue: number;
  passed: boolean;
}

export interface AndersonDarlingResult {
  a2: number;
  a2Star: number;
  pValue: number;
  passed: boolean;
}

export interface LognormalityResult {
  aiccNormal: number;
  aiccLognormal: number;
  deltaAicc: number;
  preferred: 'normal' | 'lognormal' | 'indeterminate';
  relativeLikelihood: number;
}

export interface HomoscedasticityFResult {
  f: number;
  df1: number;
  df2: number;
  pValue: number;
  passed: boolean;
}

export interface BartlettResult {
  chi2: number;
  df: number;
  pValue: number;
  passed: boolean;
}

// ============================================================================
// Shapiro-Wilk Test (Royston 1995, Algorithm AS R94, 3 <= n <= 5000)
// Matches R's stats::shapiro.test() and SciPy's scipy.stats.shapiro()
// ============================================================================

function evalPolyHorner(coeffs: readonly number[], x: number): number {
  let acc = coeffs[coeffs.length - 1]!;
  for (let i = coeffs.length - 2; i >= 0; i--) {
    acc = acc * x + coeffs[i]!;
  }
  return acc;
}

const SW_C1 = [0.0, 0.221157, -0.147981, -2.07119, 4.434685, -2.706056];
const SW_C2 = [0.0, 0.042981, -0.293762, -1.752461, 5.682633, -3.582633];
const SW_C3 = [0.544, -0.39978, 0.025054, -0.0006714];
const SW_C4 = [1.3822, -0.77857, 0.062767, -0.0020322];
const SW_C5 = [-1.5861, -0.31082, -0.083751, 0.0038915];
const SW_C6 = [-0.4803, -0.082676, 0.0030302];
const SW_G = [-2.273, 0.459];

function assertValidAlpha(alpha: number): void {
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError(`alpha must be a finite number in (0, 1) (got ${alpha})`);
  }
}

export function shapiroWilk(
  values: ArrayLike<number>,
  alpha = 0.05,
): ShapiroWilkResult {
  assertValidAlpha(alpha);
  const clean = cleanFinite(values);
  const n = clean.length;
  if (n < 3 || n > 5000) {
    return { w: NaN, pValue: NaN, passed: false };
  }

  const x = sortedCopy(clean);
  const range = x[n - 1]! - x[0]!;
  if (range === 0) {
    return { w: NaN, pValue: NaN, passed: false };
  }

  // Shift and scale to [0, 1] for exact scale/location invariance across 1e-12..1e9
  const y = new Float64Array(n);
  const x0 = x[0]!;
  for (let i = 0; i < n; i++) {
    y[i] = (x[i]! - x0) / range;
  }

  const nn2 = Math.floor(n / 2);
  const a = new Float64Array(nn2); // a[k] stores weight for upper index (n - 1 - k), k = 0..nn2-1

  if (n === 3) {
    a[0] = Math.SQRT1_2;
  } else {
    // Expected normal order statistics approximations m_i (upper half)
    const m = new Float64Array(nn2);
    let summ2 = 0;
    const denom = n + 0.25;
    for (let k = 0; k < nn2; k++) {
      // Lower index i = k + 1 => m_lower = Phi^{-1}((i - 0.375)/(n + 0.25)) < 0
      // Upper weight corresponds to -m_lower = Phi^{-1}((n - k - 0.375)/(n + 0.25)) > 0
      const mk = -normalQuantile((k + 1 - 0.375) / denom);
      m[k] = mk;
      summ2 += mk * mk;
    }
    summ2 *= 2;
    const ssumm2 = Math.sqrt(summ2);
    const rsn = 1 / Math.sqrt(n);

    const a1 = m[0]! / ssumm2 + evalPolyHorner(SW_C1, rsn);
    a[0] = a1;

    let i1: number;
    let fac: number;
    if (n <= 5) {
      i1 = 1;
      fac = Math.sqrt((summ2 - 2 * m[0]! * m[0]!) / (1 - 2 * a1 * a1));
    } else {
      const a2 = m[1]! / ssumm2 + evalPolyHorner(SW_C2, rsn);
      a[1] = a2;
      i1 = 2;
      fac = Math.sqrt(
        (summ2 - 2 * m[0]! * m[0]! - 2 * m[1]! * m[1]!) /
          (1 - 2 * a1 * a1 - 2 * a2 * a2),
      );
    }

    for (let k = i1; k < nn2; k++) {
      a[k] = m[k]! / fac;
    }
  }

  // Compute W and cancellation-free w1 = 1 - W
  let yMean = 0;
  for (let i = 0; i < n; i++) yMean += y[i]!;
  yMean /= n;

  let ssY = 0;
  for (let i = 0; i < n; i++) {
    const d = y[i]! - yMean;
    ssY += d * d;
  }

  let ssa = 0;
  for (let k = 0; k < nn2; k++) {
    ssa += a[k]! * (y[n - 1 - k]! - y[k]!);
  }

  // Since sum(a_full) = 0 and sum(a_full^2) = 1:
  // sum((y_i - yMean - ssa * a_i)^2) = ssY - ssa^2 (zero catastrophic cancellation!)
  let ssResid = 0;
  for (let k = 0; k < nn2; k++) {
    const ak = a[k]!;
    const rLo = y[k]! - yMean + ssa * ak;
    const rHi = y[n - 1 - k]! - yMean - ssa * ak;
    ssResid += rLo * rLo + rHi * rHi;
  }
  if (n % 2 === 1) {
    const rMid = y[nn2]! - yMean;
    ssResid += rMid * rMid;
  }

  const w1 = ssY > 0 ? Math.max(0, ssResid / ssY) : 0;
  const w = Math.max(0, Math.min(1, 1 - w1));

  // Royston AS R94 p-value transformation
  let pValue: number;
  if (n === 3) {
    const pi6 = 6 / Math.PI;
    const stqr = Math.asin(Math.sqrt(0.75)); // pi / 3
    const pRaw = pi6 * (Math.asin(Math.sqrt(w)) - stqr);
    pValue = Math.max(0, Math.min(1, pRaw));
  } else if (w1 <= 0) {
    pValue = 1;
  } else if (n <= 11) {
    const gamma = evalPolyHorner(SW_G, n);
    const lnW1 = Math.log(w1);
    if (lnW1 >= gamma) {
      pValue = 0;
    } else {
      const yTrans = -Math.log(gamma - lnW1);
      const mu = evalPolyHorner(SW_C3, n);
      const sigma = Math.exp(evalPolyHorner(SW_C4, n));
      pValue = normalSf((yTrans - mu) / sigma);
    }
  } else {
    const lnN = Math.log(n);
    const yTrans = Math.log(w1);
    const mu = evalPolyHorner(SW_C5, lnN);
    const sigma = Math.exp(evalPolyHorner(SW_C6, lnN));
    pValue = normalSf((yTrans - mu) / sigma);
  }

  return {
    w,
    pValue: Math.max(0, Math.min(1, pValue)),
    passed: pValue >= alpha,
  };
}

// ============================================================================
// D'Agostino-Pearson K^2 Omnibus Normality Test
// Exact match to scipy.stats.normaltest (D'Agostino 1970, Anscombe-Glynn 1983)
// ============================================================================

export function dagostinoPearson(
  values: ArrayLike<number>,
  alpha = 0.05,
): DAgostinoPearsonResult {
  assertValidAlpha(alpha);
  const x = cleanFinite(values);
  const n = x.length;
  if (n < 8) {
    return { k2: NaN, zSkew: NaN, zKurt: NaN, pValue: NaN, passed: false };
  }

  // Shift by anchor before moments so high-offset arrays lose zero ULP precision
  const anchor = x[n >> 1]!;
  const shifted = new Float64Array(n);
  for (let i = 0; i < n; i++) shifted[i] = x[i]! - anchor;

  const { mean: sMean, m2: ss } = welfordMeanM2(shifted);
  if (ss <= 0) {
    return { k2: NaN, zSkew: NaN, zKurt: NaN, pValue: NaN, passed: false };
  }

  const m2 = ss / n;
  const sdPop = Math.sqrt(m2);
  let sum3 = 0;
  let sum4 = 0;
  for (let i = 0; i < n; i++) {
    const z = (shifted[i]! - sMean) / sdPop;
    const z2 = z * z;
    sum3 += z2 * z;
    sum4 += z2 * z2;
  }
  const b1 = sum3 / n;
  const b2 = sum4 / n;

  // Skewness Z1 (D'Agostino 1970)
  const y = b1 * Math.sqrt(((n + 1) * (n + 3)) / (6 * (n - 2)));
  const beta2 =
    (3 * (n * n + 27 * n - 70) * (n + 1) * (n + 3)) /
    ((n - 2) * (n + 5) * (n + 7) * (n + 9));
  const w2 = -1 + Math.sqrt(2 * (beta2 - 1));
  const delta = 1 / Math.sqrt(0.5 * Math.log(w2));
  const alphaS = Math.sqrt(2 / (w2 - 1));
  const ratio = y / alphaS;
  const zSkew = delta * Math.asinh(ratio);

  // Kurtosis Z2 (Anscombe & Glynn 1983)
  const E = (3 * (n - 1)) / (n + 1);
  const varB2 =
    (24 * n * (n - 2) * (n - 3)) /
    ((n + 1) * (n + 1) * (n + 3) * (n + 5));
  const xK = (b2 - E) / Math.sqrt(varB2);
  const sqrtBeta1 =
    ((6 * (n * n - 5 * n + 2)) / ((n + 7) * (n + 9))) *
    Math.sqrt((6 * (n + 3) * (n + 5)) / (n * (n - 2) * (n - 3)));
  const A =
    6 +
    (8 / sqrtBeta1) *
      (2 / sqrtBeta1 + Math.sqrt(1 + 4 / (sqrtBeta1 * sqrtBeta1)));
  const term1 = 1 - 2 / (9 * A);
  const denomK = 1 + xK * Math.sqrt(2 / (A - 4));
  const cKurt = Math.cbrt(1 - 2 / A);
  const scaleK = Math.sqrt(2 / (9 * A));
  // Guard Anscombe-Glynn's reciprocal chi-square pole at denomK -> 0+ (extreme platykurtic
  // distributions with b2 < 5/3 at large n) via C^1 smooth linear tangent continuation below
  // d0 = 0.05 so zKurt stays strictly negative, finite, and monotonically increasing in b2.
  const d0 = 0.05;
  let zKurt: number;
  if (denomK >= d0) {
    zKurt = (term1 - cKurt / Math.cbrt(denomK)) / scaleK;
  } else {
    const invCbrt0 = 1 / Math.cbrt(d0);
    const z0 = (term1 - cKurt * invCbrt0) / scaleK;
    const slope0 = (cKurt * invCbrt0) / (3 * d0 * scaleK);
    zKurt = z0 + slope0 * (denomK - d0);
  }

  const k2 = zSkew * zSkew + zKurt * zKurt;
  const pValue = chi2Sf(k2, 2);

  return {
    k2,
    zSkew,
    zKurt,
    pValue,
    passed: pValue >= alpha,
  };
}

// ============================================================================
// Anderson-Darling A^2 Normality Test + Stephens (1986) Modified p-Value
// ============================================================================

/** Underflow-free log(Phi(z)) using Cody's erfcx in far left tail. */
function logNormalCdf(z: number): number {
  if (z >= -6) {
    return Math.log(normalCdf(z));
  }
  const u = -z * INV_SQRT_2;
  return -0.5 * z * z + Math.log(0.5 * erfcx(u));
}

/** Underflow-free log(1 - Phi(z)) = log(Phi(-z)). */
function logNormalSf(z: number): number {
  return logNormalCdf(-z);
}

export function andersonDarling(
  values: ArrayLike<number>,
  alpha = 0.05,
): AndersonDarlingResult {
  assertValidAlpha(alpha);
  const clean = cleanFinite(values);
  const n = clean.length;
  // Stephens (1986) modified A*^2 p-value approximation requires n >= 8 (matching R nortest::ad.test)
  if (n < 8) {
    return { a2: NaN, a2Star: NaN, pValue: NaN, passed: false };
  }

  const sorted = sortedCopy(clean);
  // Shift sorted array by median anchor so mean/z-scores have zero ULP drift on high-offset data
  const anchor = sorted[n >> 1]!;
  const shifted = new Float64Array(n);
  for (let i = 0; i < n; i++) shifted[i] = sorted[i]! - anchor;
  const { mean: sMean, m2 } = welfordMeanM2(shifted);
  const sd = Math.sqrt(m2 / (n - 1));
  if (sd <= 0) {
    return { a2: NaN, a2Star: NaN, pValue: NaN, passed: false };
  }

  let s = 0;
  for (let i = 0; i < n; i++) {
    const zi = (shifted[i]! - sMean) / sd;
    const zRev = (shifted[n - 1 - i]! - sMean) / sd;
    s += (2 * i + 1) * (logNormalCdf(zi) + logNormalSf(zRev));
  }

  const a2 = -n - s / n;
  const a2Star = a2 * (1 + 0.75 / n + 2.25 / (n * n));

  let pValue: number;
  if (a2Star >= 13) {
    pValue = 0;
  } else if (a2Star >= 0.6) {
    pValue = Math.exp(1.2937 - 5.709 * a2Star + 0.0186 * a2Star * a2Star);
  } else if (a2Star >= 0.34) {
    pValue = Math.exp(0.9177 - 4.279 * a2Star - 1.38 * a2Star * a2Star);
  } else if (a2Star > 0.2) {
    pValue =
      1 - Math.exp(-8.318 + 42.796 * a2Star - 59.938 * a2Star * a2Star);
  } else {
    pValue =
      1 - Math.exp(-13.436 + 101.14 * a2Star - 223.73 * a2Star * a2Star);
  }
  pValue = Math.max(0, Math.min(1, pValue));

  return {
    a2,
    a2Star,
    pValue,
    passed: pValue >= alpha,
  };
}

// ============================================================================
// Normal vs Lognormal AICc Comparison (Jacobian-Adjusted Exact Likelihood)
// ============================================================================

export function lognormalityComparison(
  values: ArrayLike<number>,
): LognormalityResult | undefined {
  const x = cleanFinite(values);
  const n = x.length;
  if (n < 4) return undefined;

  let maxVal = 0;
  for (let i = 0; i < n; i++) {
    const xi = x[i]!;
    if (xi <= 0) return undefined;
    if (xi > maxVal) maxVal = xi;
  }
  if (!(maxVal > 0) || !Number.isFinite(maxVal)) return undefined;

  // Rescale X by maxVal before Welford M2 to prevent (x - mean)^2 overflow/underflow
  // across extreme finite scales (1e-300 .. 1e300), and cancel n * ln(maxVal) analytically in deltaAicc.
  const logScale = Math.log(maxVal);
  const scaledX = new Float64Array(n);
  const logsScaled = new Float64Array(n);
  let sumLogScaled = 0;
  for (let i = 0; i < n; i++) {
    const s = x[i]! / maxVal;
    scaledX[i] = s;
    const ls = Math.log(s);
    logsScaled[i] = ls;
    sumLogScaled += ls;
  }

  const { m2: m2NormScaled } = welfordMeanM2(scaledX);
  const { m2: m2Log } = welfordMeanM2(logsScaled);
  if (!(m2NormScaled > 0) || !(m2Log > 0)) return undefined;

  const sigma2NormScaled = m2NormScaled / n;
  const sigma2Log = m2Log / n;
  const sumLog = sumLogScaled + n * logScale;

  // Exact Gaussian MLE log-likelihood on X: 0.5*ln(sigma2_norm) = 0.5*ln(sigma2_norm_scaled) + ln(maxVal)
  const llNormal = -n * (LN_SQRT_2PI + 0.5 * Math.log(sigma2NormScaled) + logScale + 0.5);
  // Exact Lognormal MLE log-likelihood on X (includes Jacobian -sum(ln(x_i)))
  const llLognormal =
    -n * (LN_SQRT_2PI + 0.5 * Math.log(sigma2Log) + 0.5) - sumLog;

  // K = 2 parameters (location, scale), AICc penalty = 2K + 2K(K+1)/(n-K-1) = 4 + 12/(n-3)
  const penalty = 4 + 12 / (n - 3);
  const aiccNormal = -2 * llNormal + penalty;
  const aiccLognormal = -2 * llLognormal + penalty;
  // Exact scale-invariant difference (cancels 2 * n * logScale analytically to prevent catastrophic cancellation)
  const deltaAicc =
    2 * (n * (0.5 * Math.log(sigma2Log) - 0.5 * Math.log(sigma2NormScaled)) + sumLogScaled);

  if (
    !Number.isFinite(aiccNormal) ||
    !Number.isFinite(aiccLognormal) ||
    !Number.isFinite(deltaAicc)
  ) {
    return undefined;
  }

  let preferred: 'normal' | 'lognormal' | 'indeterminate';
  if (Math.abs(deltaAicc) < 2) {
    preferred = 'indeterminate';
  } else {
    preferred = deltaAicc < 0 ? 'lognormal' : 'normal';
  }

  const relativeLikelihood = Math.exp(-0.5 * Math.abs(deltaAicc));

  return {
    aiccNormal,
    aiccLognormal,
    deltaAicc,
    preferred,
    relativeLikelihood,
  };
}

// ============================================================================
// QQ-Plot Theoretical Quantiles (R ppoints convention)
// ============================================================================

export function qqTheoreticalQuantiles(
  values: ArrayLike<number>,
): Array<{ theoretical: number; observed: number }> {
  const clean = cleanFinite(values);
  const n = clean.length;
  if (n === 0) return [];
  const sorted = sortedCopy(clean);
  const a = n <= 10 ? 0.375 : 0.5;
  const denom = n + 1 - 2 * a;
  const pts: Array<{ theoretical: number; observed: number }> = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = (i + 1 - a) / denom;
    pts[i] = {
      theoretical: normalQuantile(p),
      observed: sorted[i]!,
    };
  }
  return pts;
}

// ============================================================================
// Homoscedasticity Tests: Brown-Forsythe, Levene, Bartlett
// ============================================================================

/**
 * Levene (center = 'mean') or Brown-Forsythe (center = 'median') homogeneity-of-variance test.
 * Matches car::leveneTest() and scipy.stats.levene().
 */
export function leveneTest(
  groups: readonly ArrayLike<number>[],
  center: 'median' | 'mean' = 'median',
  alpha = 0.05,
): HomoscedasticityFResult {
  assertValidAlpha(alpha);
  const cleaned = groups
    .map((g) => cleanFinite(g))
    .filter((g) => g.length > 0);
  const k = cleaned.length;
  let N = 0;
  for (const g of cleaned) N += g.length;

  const df1 = k - 1;
  const df2 = N - k;
  if (k < 2 || df2 <= 0) {
    return { f: NaN, df1, df2, pValue: NaN, passed: false };
  }

  // Transform to absolute deviations z_ij = |x_ij - center_i|
  const zMeans = new Float64Array(k);
  const zArrays: Float64Array[] = new Array(k);
  let grandSum = 0;

  for (let i = 0; i < k; i++) {
    const g = cleaned[i]!;
    const ni = g.length;
    const anchor = g[ni >> 1]!;
    const shifted = new Float64Array(ni);
    for (let j = 0; j < ni; j++) shifted[j] = g[j]! - anchor;
    const ctr = center === 'median' ? median(shifted) : welfordMeanM2(shifted).mean;
    const z = new Float64Array(ni);
    let s = 0;
    for (let j = 0; j < ni; j++) {
      const zij = Math.abs(shifted[j]! - ctr);
      z[j] = zij;
      s += zij;
    }
    zArrays[i] = z;
    zMeans[i] = s / ni;
    grandSum += s;
  }

  const grandMean = grandSum / N;
  let ssBetween = 0;
  let ssWithin = 0;
  for (let i = 0; i < k; i++) {
    const z = zArrays[i]!;
    const ni = z.length;
    const mi = zMeans[i]!;
    const dm = mi - grandMean;
    ssBetween += ni * dm * dm;
    for (let j = 0; j < ni; j++) {
      const dw = z[j]! - mi;
      ssWithin += dw * dw;
    }
  }

  if (ssWithin <= 0) {
    const f = ssBetween <= 0 ? 0 : Infinity;
    const pValue = ssBetween <= 0 ? 1 : 0;
    return { f, df1, df2, pValue, passed: pValue >= alpha };
  }

  const f = (ssBetween / df1) / (ssWithin / df2);
  const pValue = fSf(f, df1, df2);
  return {
    f,
    df1,
    df2,
    pValue,
    passed: pValue >= alpha,
  };
}

/**
 * Brown-Forsythe test for homogeneity of variance (median-centered Levene test).
 */
export function brownForsytheTest(
  groups: readonly ArrayLike<number>[],
  alpha = 0.05,
): HomoscedasticityFResult {
  return leveneTest(groups, 'median', alpha);
}

/**
 * Bartlett's chi-square test for homogeneity of variance.
 * Matches stats::bartlett.test() and scipy.stats.bartlett().
 */
export function bartlettTest(
  groups: readonly ArrayLike<number>[],
  alpha = 0.05,
): BartlettResult {
  assertValidAlpha(alpha);
  const cleaned = groups
    .map((g) => cleanFinite(g))
    .filter((g) => g.length >= 2);
  const k = cleaned.length;
  const df = k - 1;
  if (k < 2) {
    return { chi2: NaN, df, pValue: NaN, passed: false };
  }

  const dfis = new Float64Array(k);
  const m2s = new Float64Array(k);
  const vars = new Float64Array(k);
  let zeroVarCount = 0;

  for (let i = 0; i < k; i++) {
    const g = cleaned[i]!;
    const dfi = g.length - 1;
    const { m2 } = welfordMeanM2(g);
    const vari = m2 / dfi;
    dfis[i] = dfi;
    m2s[i] = m2;
    vars[i] = vari;
    if (vari <= 0) zeroVarCount++;
  }

  if (zeroVarCount === k) {
    // All groups have zero variance -> Bartlett statistic is 0/0 (matches R bartlett.test -> NaN)
    return { chi2: NaN, df, pValue: NaN, passed: false };
  }
  if (zeroVarCount > 0) {
    // Some (not all) groups have zero variance -> degenerate infinite chi2
    return { chi2: Infinity, df, pValue: 0, passed: false };
  }

  let totalDf = 0;
  let pooledNum = 0;
  let sumDfLogVar = 0;
  let sumInvDf = 0;

  for (let i = 0; i < k; i++) {
    const dfi = dfis[i]!;
    totalDf += dfi;
    pooledNum += m2s[i]!;
    sumDfLogVar += dfi * Math.log(vars[i]!);
    sumInvDf += 1 / dfi;
  }

  const sp2 = pooledNum / totalDf;
  const num = totalDf * Math.log(sp2) - sumDfLogVar;
  const denom = 1 + (1 / (3 * df)) * (sumInvDf - 1 / totalDf);
  const chi2 = Math.max(0, num / denom);
  const pValue = chi2Sf(chi2, df);

  return {
    chi2,
    df,
    pValue,
    passed: pValue >= alpha,
  };
}

// ============================================================================
// High-Level Assumptions Analysis Runner
// ============================================================================

export function runAssumptionsAnalysis(
  groups: readonly NamedNumericGroup[],
  options: { alpha?: number; tests?: readonly AssumptionTestKind[] } = {},
): AssumptionsAnalysisResult {
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const requested = new Set<AssumptionTestKind>(
    options.tests ?? [
      'shapiro_wilk',
      'dagostino_pearson',
      'anderson_darling',
      'lognormality',
      'brown_forsythe',
      'levene',
      'bartlett',
    ],
  );

  const cleanedArrays: Float64Array[] = [];
  const perGroup: GroupAssumptionsResult[] = groups.map((g) => {
    const data = cleanFinite(g.values);
    cleanedArrays.push(data);
    const n = data.length;
    const res: GroupAssumptionsResult = {
      groupId: g.id,
      groupName: g.name,
      n,
      qqPoints: qqTheoreticalQuantiles(data),
    };

    if (requested.has('shapiro_wilk') && n >= 3 && n <= 5000) {
      res.shapiroWilk = shapiroWilk(data, alpha);
    }
    if (requested.has('dagostino_pearson') && n >= 8) {
      const dp = dagostinoPearson(data, alpha);
      res.dagostinoPearson = {
        k2: dp.k2,
        pValue: dp.pValue,
        passed: dp.passed,
      };
    }
    if (requested.has('anderson_darling') && n >= 8) {
      const ad = andersonDarling(data, alpha);
      res.andersonDarling = {
        a2: ad.a2,
        pValue: ad.pValue,
        passed: ad.passed,
      };
    }
    if (requested.has('lognormality') && n >= 4) {
      const ln = lognormalityComparison(data);
      if (ln) {
        res.lognormality = {
          aiccNormal: ln.aiccNormal,
          aiccLognormal: ln.aiccLognormal,
          preferred: ln.preferred,
          relativeLikelihood: ln.relativeLikelihood,
        };
      }
    }
    return res;
  });

  const nonEmpty = cleanedArrays.filter((a) => a.length >= 2);
  let homoscedasticity: AssumptionsAnalysisResult['homoscedasticity'];
  if (nonEmpty.length >= 2) {
    homoscedasticity = {};
    if (requested.has('brown_forsythe')) {
      homoscedasticity.brownForsythe = brownForsytheTest(nonEmpty, alpha);
    }
    if (requested.has('levene')) {
      homoscedasticity.levene = leveneTest(nonEmpty, 'mean', alpha);
    }
    if (requested.has('bartlett')) {
      homoscedasticity.bartlett = bartlettTest(nonEmpty, alpha);
    }
  }

  return {
    kind: 'assumptions',
    alpha,
    perGroup,
    homoscedasticity,
  };
}
