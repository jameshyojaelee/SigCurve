/**
 * Outlier Detection:
 * - Grubbs' ESD (Extreme Studentized Deviate) test with exact t critical value & p-value
 * - Motulsky & Brown (2006) ROUT (Robust regression + Outlier removal):
 *   Lorentzian robust fit + RSDR (68.27th percentile * N/(N-K)) + Benjamini-Hochberg FDR
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  EPS,
  tQuantile,
  tSf,
  tTwoSidedP,
  welfordMeanM2,
} from '../math/index.js';
import type {
  OutliersAnalysisResult,
  OutliersGroupResult,
} from '../schema/types.js';
import {
  median,
  quantileSorted,
  sortedCopy,
  type NamedNumericGroup,
} from './descriptive.js';

const P6827 = 0.6826894921370858; // erf(1 / sqrt(2))
const MAD_TO_SD = 0.6744897501960817; // Phi^{-1}(0.75)

export interface GrubbsResult {
  n: number;
  mean: number;
  sd: number;
  g: number;
  gCrit: number;
  outlierIndex: number;
  outlierValue: number;
  pValue: number;
  isOutlier: boolean;
}

export interface RoutPointDetail {
  index: number;
  value: number;
  residual: number;
  tScore: number;
  pValue: number;
  qValue: number;
  flagged: boolean;
}

export interface RoutResult {
  n: number;
  numParams: number;
  location: number;
  scale: number;
  rsdr: number;
  qPercent: number;
  outlierIndices: number[];
  points: RoutPointDetail[];
}

/**
 * Extracts finite values while preserving their original caller indices.
 */
function cleanFiniteWithIndices(
  values: ArrayLike<number | null | undefined>,
): { x: Float64Array; rawIndices: number[] } {
  const rawIndices: number[] = [];
  const vals: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      rawIndices.push(i);
      vals.push(v);
    }
  }
  return { x: Float64Array.from(vals), rawIndices };
}

function assertValidAlpha(alpha: number): void {
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError(`alpha must be a finite number in (0, 1) (got ${alpha})`);
  }
}

function assertValidQPercent(qPercent: number): void {
  if (!Number.isFinite(qPercent) || qPercent <= 0 || qPercent >= 100) {
    throw new RangeError(`qPercent must be a finite number in (0, 100) (got ${qPercent})`);
  }
}

/**
 * Exact two-sided Grubbs' ESD test for a single most-extreme outlier.
 * Returns `outlierIndex` in the caller's raw input coordinate space (preserving NaN/null gaps).
 */
export function grubbsTest(
  values: ArrayLike<number | null | undefined>,
  alpha = 0.05,
): GrubbsResult {
  assertValidAlpha(alpha);
  const { x, rawIndices } = cleanFiniteWithIndices(values);
  const n = x.length;
  if (n < 3) {
    return {
      n,
      mean: n > 0 ? welfordMeanM2(x).mean : NaN,
      sd: NaN,
      g: 0,
      gCrit: NaN,
      outlierIndex: -1,
      outlierValue: NaN,
      pValue: 1,
      isOutlier: false,
    };
  }

  // Shift by anchor before computing deviations so high-offset datasets lose zero ULP precision
  const anchor = x[n >> 1]!;
  const shifted = new Float64Array(n);
  for (let i = 0; i < n; i++) shifted[i] = x[i]! - anchor;
  const { mean: sMean, m2 } = welfordMeanM2(shifted);
  const mean = anchor + sMean;
  const sd = Math.sqrt(m2 / (n - 1));
  if (sd === 0) {
    return {
      n,
      mean,
      sd: 0,
      g: 0,
      gCrit: NaN,
      outlierIndex: -1,
      outlierValue: NaN,
      pValue: 1,
      isOutlier: false,
    };
  }

  let idx = 0;
  let maxDev = -1;
  for (let i = 0; i < n; i++) {
    const dev = Math.abs(shifted[i]! - sMean);
    if (dev > maxDev) {
      maxDev = dev;
      idx = i;
    }
  }

  const g = maxDev / sd;
  const tCrit = tQuantile(1 - alpha / (2 * n), n - 2);
  const gCrit =
    ((n - 1) / Math.sqrt(n)) *
    Math.sqrt((tCrit * tCrit) / (n - 2 + tCrit * tCrit));

  // Exact two-sided p-value inversion of Grubbs' critical formula
  const maxG2 = ((n - 1) * (n - 1)) / n;
  const denom = Math.max(1e-300, maxG2 - g * g);
  const tObs = Math.sqrt(Math.max(0, ((n - 2) * g * g) / denom));
  const pValue = Math.min(1, 2 * n * tSf(tObs, n - 2));

  return {
    n,
    mean,
    sd,
    g,
    gCrit,
    outlierIndex: rawIndices[idx]!,
    outlierValue: x[idx]!,
    pValue,
    isOutlier: g > gCrit,
  };
}

/**
 * Fits 1D Lorentzian robust location minimizing sum_i ln(1 + ((x_i - mu) / scale)^2)
 * starting from `initialMu` in shifted coordinates via IRLS + safeguarded damped Newton.
 * Returns the offset `mu - initialMu` to preserve full precision on high-offset data.
 */
function fitLorentzianOffset(
  y: Float64Array,
  scale: number,
): number {
  const n = y.length;
  const invScale = 1 / scale;

  const evalLoss = (mu: number): number => {
    let s = 0;
    for (let i = 0; i < n; i++) {
      const r = (y[i]! - mu) * invScale;
      s += Math.log1p(r * r);
    }
    return s;
  };

  let mu = 0;
  let loss = evalLoss(mu);

  // Phase 1: IRLS majorization-minimization (guaranteed monotone decrease of Lorentzian loss)
  for (let iter = 0; iter < 60; iter++) {
    let wSum = 0;
    let wDeltaSum = 0;
    for (let i = 0; i < n; i++) {
      const d = y[i]! - mu;
      const r = d * invScale;
      const w = 1 / (1 + r * r);
      wSum += w;
      wDeltaSum += w * d;
    }
    if (wSum <= 0) break;
    const delta = wDeltaSum / wSum;
    const nextMu = mu + delta;
    const nextLoss = evalLoss(nextMu);
    if (nextLoss <= loss) {
      mu = nextMu;
      loss = nextLoss;
    }
    if (Math.abs(delta) <= 1e-13 * Math.max(scale, Math.abs(mu), 1e-300)) break;
  }

  // Phase 2: Safeguarded Newton polish for quadratic convergence (< 1e-14 gradient)
  for (let iter = 0; iter < 30; iter++) {
    let grad = 0;
    let hess = 0;
    for (let i = 0; i < n; i++) {
      const r = (y[i]! - mu) * invScale;
      const d = 1 + r * r;
      // d/dmu ln(1 + r^2) = -2*r / (scale * (1 + r^2))
      grad += (-2 * r * invScale) / d;
      // d^2/dmu^2 ln(1 + r^2) = 2*(1 - r^2) / (scale^2 * (1 + r^2)^2)
      hess += (2 * (1 - r * r) * invScale * invScale) / (d * d);
    }
    if (Math.abs(grad) <= 1e-14 * invScale * n) break;
    if (hess <= 1e-12 * invScale * invScale) break;

    let step = -grad / hess;
    let accepted = false;
    for (let ls = 0; ls < 12; ls++) {
      const cand = mu + step;
      const candLoss = evalLoss(cand);
      if (candLoss <= loss) {
        mu = cand;
        loss = candLoss;
        accepted = true;
        break;
      }
      step *= 0.5;
    }
    if (!accepted || Math.abs(step) <= 1e-14 * Math.max(scale, Math.abs(mu), 1e-300)) {
      break;
    }
  }

  return mu;
}

/**
 * Motulsky & Brown (2006) ROUT outlier detection directly from model residuals
 * (usable for both 1D location K=1 and nonlinear regression fits with K free parameters).
 */
export function routFromResiduals(
  residuals: ArrayLike<number>,
  numParams: number,
  qPercent = 1.0,
  rawValues?: ArrayLike<number>,
  location = 0,
  scale = 1,
): RoutResult {
  assertValidQPercent(qPercent);
  const rawLen = residuals.length;
  const finiteResiduals: number[] = [];
  const finiteRawValues: number[] = [];
  const finiteToRawIdx: number[] = [];
  for (let i = 0; i < rawLen; i++) {
    const r = residuals[i]!;
    const rv = rawValues ? rawValues[i]! : r;
    if (Number.isFinite(r) && Number.isFinite(rv)) {
      finiteToRawIdx.push(i);
      finiteResiduals.push(r);
      finiteRawValues.push(rv);
    }
  }

  // If the caller supplied non-finite residuals/rawValues, compute ROUT strictly on finite entries
  // and map points & outlierIndices back to the caller's original index space.
  if (finiteToRawIdx.length < rawLen) {
    const sub = routFromResiduals(
      Float64Array.from(finiteResiduals),
      numParams,
      qPercent,
      rawValues ? Float64Array.from(finiteRawValues) : undefined,
      location,
      scale,
    );
    const subPointByRaw = new Map<number, RoutPointDetail>();
    for (const pt of sub.points) {
      const origIdx = finiteToRawIdx[pt.index]!;
      subPointByRaw.set(origIdx, { ...pt, index: origIdx });
    }
    const points: RoutPointDetail[] = new Array(rawLen);
    for (let i = 0; i < rawLen; i++) {
      const mapped = subPointByRaw.get(i);
      if (mapped) {
        points[i] = mapped;
      } else {
        points[i] = {
          index: i,
          value: rawValues ? rawValues[i]! : residuals[i]!,
          residual: residuals[i]!,
          tScore: NaN,
          pValue: NaN,
          qValue: NaN,
          flagged: false,
        };
      }
    }
    return {
      n: sub.n,
      numParams,
      location,
      scale,
      rsdr: sub.rsdr,
      qPercent,
      outlierIndices: sub.outlierIndices.map((idx) => finiteToRawIdx[idx]!),
      points,
    };
  }

  const n = rawLen;
  const df = n - numParams;
  if (n < 3 || df < 1) {
    return {
      n,
      numParams,
      location,
      scale,
      rsdr: 0,
      qPercent,
      outlierIndices: [],
      points: Array.from({ length: n }, (_, i) => ({
        index: i,
        value: rawValues ? rawValues[i]! : residuals[i]!,
        residual: residuals[i]!,
        tScore: 0,
        pValue: 1,
        qValue: 1,
        flagged: false,
      })),
    };
  }

  const absRes = new Float64Array(n);
  for (let i = 0; i < n; i++) absRes[i] = Math.abs(residuals[i]!);

  const sortedAbs = sortedCopy(absRes);
  const p68 = quantileSorted(sortedAbs, P6827);
  const rsdr = p68 * (n / df);

  const maxAbsRes = sortedAbs[n - 1] ?? 0;
  // Base scaleFloor on shifted data dispersion (span) and residual dispersion rather than
  // raw location offset so high-offset datasets (e.g. 1e12 + 0.x) are never silenced.
  let scaleFloor: number;
  if (rawValues && n > 0) {
    let minV = rawValues[0]!;
    let maxV = rawValues[0]!;
    for (let i = 1; i < n; i++) {
      const v = rawValues[i]!;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const dataSpan = maxV - minV;
    if (dataSpan === 0) {
      // Strictly constant raw data: only suppress pure location-subtraction roundoff
      scaleFloor = Math.max(1e-300, Math.abs(rawValues[0]!) * 4 * EPS);
    } else {
      scaleFloor = Math.max(1e-300, Math.max(maxAbsRes, dataSpan) * 1e-12);
    }
  } else {
    scaleFloor = Math.max(1e-300, maxAbsRes * 1e-12);
  }
  if (maxAbsRes <= scaleFloor) {
    return {
      n,
      numParams,
      location,
      scale,
      rsdr,
      qPercent,
      outlierIndices: [],
      points: Array.from({ length: n }, (_, i) => ({
        index: i,
        value: rawValues ? rawValues[i]! : residuals[i]!,
        residual: residuals[i]!,
        tScore: 0,
        pValue: 1,
        qValue: 1,
        flagged: false,
      })),
    };
  }
  const effRsdr = Math.max(rsdr, scaleFloor);

  // Sort indices ascending by |residual|
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => absRes[a]! - absRes[b]!);

  const tScores = new Float64Array(n);
  const pValues = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const ti = absRes[i]! / effRsdr;
    tScores[i] = ti;
    pValues[i] = tTwoSidedP(ti, df);
  }

  // Compute BH step-up q-values across all points (ordered by descending |r| = ascending p)
  const qValues = new Float64Array(n);
  let minQ = 1;
  for (let pos = 0; pos < n; pos++) {
    // pos = 0 is smallest |r| (rank_from_top = n), pos = n - 1 is largest |r| (rank_from_top = 1)
    const idx = order[pos]!;
    const rankFromTop = n - pos;
    const qRaw = (pValues[idx]! * n) / rankFromTop;
    if (qRaw < minQ) minQ = qRaw;
    qValues[idx] = Math.min(1, minQ);
  }

  // Motulsky & Brown (2006) BH discovery starting from upper 30% of |residuals|,
  // extending across tied |residual| values so identical points receive identical outlier flags
  // invariant to input permutation.
  const q = qPercent / 100;
  let startIdx = Math.max(0, Math.floor(0.7 * n));
  if (startIdx > 0 && startIdx < n) {
    const boundaryVal = absRes[order[startIdx]!]!;
    const tieTol = 1e-12 * boundaryVal;
    while (
      startIdx > 0 &&
      Math.abs(absRes[order[startIdx - 1]!]! - boundaryVal) <= tieTol
    ) {
      startIdx--;
    }
  }
  let firstOutlierPos = -1;
  for (let pos = n - 1; pos >= startIdx; pos--) {
    const rankFromTop = n - pos;
    const alphaI = (q * rankFromTop) / n;
    if (pValues[order[pos]!]! <= alphaI) {
      firstOutlierPos = pos;
    }
  }

  const flaggedSet = new Set<number>();
  if (firstOutlierPos !== -1) {
    const cutoffVal = absRes[order[firstOutlierPos]!]!;
    const tieTol = 1e-12 * cutoffVal;
    while (
      firstOutlierPos > 0 &&
      Math.abs(absRes[order[firstOutlierPos - 1]!]! - cutoffVal) <= tieTol
    ) {
      firstOutlierPos--;
    }
    for (let pos = firstOutlierPos; pos < n; pos++) {
      flaggedSet.add(order[pos]!);
    }
  }

  const outlierIndices = Array.from(flaggedSet).sort((a, b) => a - b);
  const points: RoutPointDetail[] = new Array(n);
  for (let i = 0; i < n; i++) {
    points[i] = {
      index: i,
      value: rawValues ? rawValues[i]! : residuals[i]!,
      residual: residuals[i]!,
      tScore: tScores[i]!,
      pValue: pValues[i]!,
      qValue: qValues[i]!,
      flagged: flaggedSet.has(i),
    };
  }

  return {
    n,
    numParams,
    location,
    scale,
    rsdr,
    qPercent,
    outlierIndices,
    points,
  };
}

/**
 * Motulsky & Brown (2006) ROUT outlier detection for a 1D column (K = 1 Lorentzian location).
 * Returns `outlierIndices` and `points[i].index` in the caller's raw input coordinate space.
 */
export function routOutliers(
  values: ArrayLike<number | null | undefined>,
  qPercent = 1.0,
): RoutResult {
  assertValidQPercent(qPercent);
  const { x, rawIndices } = cleanFiniteWithIndices(values);
  const n = x.length;
  const remapIndices = (res: RoutResult): RoutResult => ({
    ...res,
    outlierIndices: res.outlierIndices.map((idx) => rawIndices[idx]!),
    points: res.points.map((pt) => ({ ...pt, index: rawIndices[pt.index]! })),
  });

  if (n < 3) {
    const loc = n > 0 ? median(x) : NaN;
    return remapIndices(
      routFromResiduals(new Float64Array(n), 1, qPercent, x, loc, 0),
    );
  }

  const med = median(x);
  // Shift by sample median so Lorentzian fitting & residuals preserve full precision at high offsets
  const y = new Float64Array(n);
  const absDev = new Float64Array(n);
  let maxAbsDev = 0;
  for (let i = 0; i < n; i++) {
    const yi = x[i]! - med;
    y[i] = yi;
    const ad = Math.abs(yi);
    absDev[i] = ad;
    if (ad > maxAbsDev) maxAbsDev = ad;
  }
  if (maxAbsDev <= 0) {
    return remapIndices(
      routFromResiduals(new Float64Array(n), 1, qPercent, x, med, 0),
    );
  }
  const mad = median(absDev);
  // Never fall back to non-robust classical SD when >50% of values are tied (mad === 0),
  // because gross outliers would inflate SD and pull Lorentzian location away from the core.
  // Use the Gaussian-consistent 68.27th percentile of |x - med| when positive (50..68.27% ties),
  // or a tight machine-relative core floor when >68.27% of the sample is an exact point mass at med.
  let scale: number;
  if (mad > 0) {
    scale = mad / MAD_TO_SD;
  } else {
    const sortedAbsDev = sortedCopy(absDev);
    const p68Abs = quantileSorted(sortedAbsDev, P6827);
    scale = p68Abs > 0 ? p68Abs : Math.max(1e-300, maxAbsDev * 1e-12);
  }

  const locOffset = fitLorentzianOffset(y, scale);
  const loc = med + locOffset;
  const residuals = new Float64Array(n);
  for (let i = 0; i < n; i++) residuals[i] = y[i]! - locOffset;

  return remapIndices(
    routFromResiduals(residuals, 1, qPercent, x, loc, scale),
  );
}

/**
 * High-level schema-aligned outliers analysis runner (ROUT or Grubbs) across groups.
 */
export function runOutliersAnalysis(
  groups: readonly NamedNumericGroup[],
  options: { method: 'rout' | 'grubbs'; qPercent?: number; alpha?: number },
): OutliersAnalysisResult {
  const method = options.method;
  const qPercent = options.qPercent ?? 1.0;
  const alpha = options.alpha ?? 0.05;
  if (method === 'rout') assertValidQPercent(qPercent);
  else assertValidAlpha(alpha);

  const perGroup: OutliersGroupResult[] = groups.map((g) => {
    // Map original row indices of finite observations
    const rowMap: number[] = [];
    const vals: number[] = [];
    for (let r = 0; r < g.values.length; r++) {
      const v = g.values[r];
      if (typeof v === 'number' && Number.isFinite(v)) {
        rowMap.push(r);
        vals.push(v);
      }
    }
    const arr = Float64Array.from(vals);

    if (method === 'rout') {
      const res = routOutliers(arr, qPercent);
      return {
        groupId: g.id,
        groupName: g.name,
        n: arr.length,
        robustMean: res.location,
        rsdr: res.rsdr,
        detected: res.points.map((pt) => ({
          rowIndex: rowMap[pt.index]!,
          subcolumnIndex: 0,
          value: pt.value,
          score: pt.tScore,
          pValue: pt.pValue,
          qValue: pt.qValue,
          flagged: pt.flagged,
        })),
      };
    } else {
      const res = grubbsTest(arr, alpha);
      const detected: OutliersGroupResult['detected'] = [];
      if (res.outlierIndex >= 0) {
        detected.push({
          rowIndex: rowMap[res.outlierIndex]!,
          subcolumnIndex: 0,
          value: res.outlierValue,
          score: res.g,
          pValue: res.pValue,
          flagged: res.isOutlier,
        });
      }
      return {
        groupId: g.id,
        groupName: g.name,
        n: arr.length,
        detected,
      };
    }
  });

  return {
    kind: 'outliers',
    method,
    qPercent: method === 'rout' ? qPercent : undefined,
    alpha: method === 'grubbs' ? alpha : undefined,
    perGroup,
  };
}
