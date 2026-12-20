/**
 * Descriptive statistics and ranking utilities.
 * Pure TypeScript (zero DOM, zero Node builtins), Float64Array inner loops.
 */

import { kahanSum, tQuantile, welfordMeanM2 } from '../math/index.js';
import type {
  DescriptiveAnalysisResult,
  DescriptiveSummary,
} from '../schema/types.js';

export interface NamedNumericGroup {
  id: string;
  name: string;
  values: ArrayLike<number | null | undefined>;
  missing?: number;
  excluded?: number;
}

export interface DescriptiveOptions {
  groupId?: string;
  groupName?: string;
  missing?: number;
  excluded?: number;
  /** Two-sided significance level alpha (default 0.05 -> 95% CI). */
  alpha?: number;
  /** Confidence level in (0, 1); overrides alpha when provided. */
  ciLevel?: number;
}

/**
 * Extracts finite numbers into a compact Float64Array, also counting non-finite/null entries.
 */
export function cleanFiniteWithCount(
  values: ArrayLike<number | null | undefined>,
): { data: Float64Array; missing: number } {
  const nRaw = values.length;
  const buf = new Float64Array(nRaw);
  let count = 0;
  let missing = 0;
  for (let i = 0; i < nRaw; i++) {
    const v = values[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      buf[count++] = v;
    } else {
      missing++;
    }
  }
  return { data: count === nRaw ? buf : buf.subarray(0, count), missing };
}

/**
 * Extracts finite numbers into a compact Float64Array.
 */
export function cleanFinite(
  values: ArrayLike<number | null | undefined>,
): Float64Array {
  return cleanFiniteWithCount(values).data;
}

/**
 * Returns a sorted ascending Float64Array copy of non-NaN numeric input.
 */
export function sortedCopy(values: ArrayLike<number>): Float64Array {
  const nRaw = values.length;
  const buf = new Float64Array(nRaw);
  let count = 0;
  for (let i = 0; i < nRaw; i++) {
    const v = values[i]!;
    if (!Number.isNaN(v)) {
      buf[count++] = v;
    }
  }
  const out = count === nRaw ? buf : buf.subarray(0, count);
  out.sort();
  return out;
}

/**
 * Linear-interpolation quantile on an ALREADY SORTED ascending array (R type 7 / NumPy default).
 * p must be in [0, 1].
 */
export function quantileSorted(sorted: ArrayLike<number>, p: number): number {
  const n = sorted.length;
  if (n === 0 || Number.isNaN(p) || p < 0 || p > 1) return NaN;
  if (n === 1) return sorted[0]!;
  if (p === 0) return sorted[0]!;
  if (p === 1) return sorted[n - 1]!;
  const h = (n - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  if (lo === hi) return sorted[lo]!;
  const frac = h - lo;
  return sorted[lo]! + frac * (sorted[hi]! - sorted[lo]!);
}

/**
 * Quantile of an unsorted numeric array (R type 7 / NumPy default).
 */
export function quantile(values: ArrayLike<number>, p: number): number {
  if (values.length === 0) return NaN;
  return quantileSorted(sortedCopy(values), p);
}

/**
 * Sample median of an unsorted numeric array.
 */
export function median(values: ArrayLike<number>): number {
  return quantile(values, 0.5);
}

/**
 * Unbiased sample variance (ddof = 1) using Welford's one-pass algorithm.
 */
export function sampleVariance(values: ArrayLike<number>): number {
  const { n, m2 } = welfordMeanM2(values);
  if (n < 2) return NaN;
  return m2 / (n - 1);
}

/**
 * Unbiased sample standard deviation (ddof = 1) using Welford's one-pass algorithm.
 */
export function sampleSd(values: ArrayLike<number>): number {
  const v = sampleVariance(values);
  return Number.isNaN(v) ? NaN : Math.sqrt(v);
}

export interface RankResult {
  /** 1-based average ranks aligned to the input order. */
  ranks: Float64Array;
  /** Lengths of all tie groups with size >= 2. */
  tieSizes: number[];
  /** Tie correction sum: sum(t_j^3 - t_j). */
  tieCorrectionSum: number;
  /** True if any two observations are equal. */
  hasTies: boolean;
}

/**
 * Computes 1-based average ranks (midranks for ties) along with exact tie-group statistics.
 * NaN entries receive rank NaN and are excluded from sorting/ranking so finite values
 * retain strictly monotone, permutation-invariant ranks.
 */
export function computeRanks(values: ArrayLike<number>): RankResult {
  const n = values.length;
  const ranks = new Float64Array(n);
  const tieSizes: number[] = [];
  let tieCorrectionSum = 0;

  if (n === 0) {
    return { ranks, tieSizes, tieCorrectionSum, hasTies: false };
  }

  const orderBuf = new Int32Array(n);
  let m = 0;
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(values[i]!)) {
      ranks[i] = NaN;
    } else {
      orderBuf[m++] = i;
    }
  }
  if (m === 0) {
    return { ranks, tieSizes, tieCorrectionSum, hasTies: false };
  }

  const order = m === n ? orderBuf : orderBuf.subarray(0, m);
  order.sort((a, b) => {
    const va = values[a]!;
    const vb = values[b]!;
    return va < vb ? -1 : va > vb ? 1 : 0;
  });

  let i = 0;
  while (i < m) {
    let j = i + 1;
    const vi = values[order[i]!]!;
    while (j < m && values[order[j]!]! === vi) {
      j++;
    }
    const count = j - i;
    const avgRank = 0.5 * (i + 1 + j); // average of 1-based ranks (i+1)..j
    for (let k = i; k < j; k++) {
      ranks[order[k]!] = avgRank;
    }
    if (count > 1) {
      tieSizes.push(count);
      tieCorrectionSum += count * (count * count - 1);
    }
    i = j;
  }

  return {
    ranks,
    tieSizes,
    tieCorrectionSum,
    hasTies: tieSizes.length > 0,
  };
}

/**
 * Computes comprehensive descriptive statistics for a single numeric sample.
 */
export function computeDescriptive(
  values: ArrayLike<number | null | undefined>,
  options: DescriptiveOptions = {},
): DescriptiveSummary {
  const { data, missing: inferredMissing } = cleanFiniteWithCount(values);
  const n = data.length;
  const groupId = options.groupId ?? 'group-1';
  const groupName = options.groupName ?? groupId;
  const missing = options.missing ?? inferredMissing;
  const excluded = options.excluded ?? 0;
  const ciLevel =
    options.ciLevel !== undefined
      ? options.ciLevel
      : 1 - (options.alpha ?? 0.05);
  if (!Number.isFinite(ciLevel) || ciLevel <= 0 || ciLevel >= 1) {
    throw new RangeError(
      `confidence/alpha level must be strictly in (0, 1) (got ciLevel=${ciLevel}, alpha=${options.alpha})`,
    );
  }

  if (n === 0) {
    return {
      groupId,
      groupName,
      n: 0,
      missing,
      excluded,
      mean: NaN,
      sd: NaN,
      sem: NaN,
      median: NaN,
      q1: NaN,
      q3: NaN,
      iqr: NaN,
      min: NaN,
      max: NaN,
      ciLower: NaN,
      ciUpper: NaN,
      geometricMean: null,
      geometricSdFactor: null,
      cvPercent: null,
      skewness: null,
      kurtosis: null,
    };
  }

  const { mean, m2 } = welfordMeanM2(data);
  const sd = n >= 2 ? Math.sqrt(m2 / (n - 1)) : NaN;
  const sem = n >= 2 ? sd / Math.sqrt(n) : NaN;

  const sorted = sortedCopy(data);
  const minVal = sorted[0]!;
  const maxVal = sorted[n - 1]!;
  const q1 = quantileSorted(sorted, 0.25);
  const med = quantileSorted(sorted, 0.5);
  const q3 = quantileSorted(sorted, 0.75);
  const iqr = q3 - q1;

  let ciLower = NaN;
  let ciUpper = NaN;
  if (n >= 2) {
    const tCrit = tQuantile(1 - (1 - ciLevel) / 2, n - 1);
    const halfWidth = tCrit * sem;
    ciLower = mean - halfWidth;
    ciUpper = mean + halfWidth;
  }

  // Geometric mean & geometric SD factor (defined only when all values > 0)
  let allPositive = minVal > 0;
  let geometricMean: number | null = null;
  let geometricSdFactor: number | null = null;
  if (allPositive) {
    const logs = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const l = Math.log(data[i]!);
      if (!Number.isFinite(l)) {
        allPositive = false;
        break;
      }
      logs[i] = l;
    }
    if (allPositive) {
      const logMean = kahanSum(logs) / n;
      geometricMean = Math.exp(logMean);
      if (n >= 2) {
        let logM2 = 0;
        for (let i = 0; i < n; i++) {
          const d = logs[i]! - logMean;
          logM2 += d * d;
        }
        geometricSdFactor = Math.exp(Math.sqrt(logM2 / (n - 1)));
      }
    }
  }

  const cvPercent =
    n >= 2 && mean !== 0 ? (sd / Math.abs(mean)) * 100 : null;

  // Adjusted Fisher-Pearson sample skewness (G1) and excess kurtosis (G2)
  let skewness: number | null = null;
  let kurtosis: number | null = null;
  if (n >= 3 && sd > 0) {
    let s3 = 0;
    let s4 = 0;
    for (let i = 0; i < n; i++) {
      const z = (data[i]! - mean) / sd;
      const z2 = z * z;
      s3 += z2 * z;
      s4 += z2 * z2;
    }
    skewness = (n / ((n - 1) * (n - 2))) * s3;
    if (n >= 4) {
      kurtosis =
        ((n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))) * s4 -
        (3 * (n - 1) * (n - 1)) / ((n - 2) * (n - 3));
    }
  }

  return {
    groupId,
    groupName,
    n,
    missing,
    excluded,
    mean,
    sd,
    sem,
    median: med,
    q1,
    q3,
    iqr,
    min: minVal,
    max: maxVal,
    ciLower,
    ciUpper,
    geometricMean,
    geometricSdFactor,
    cvPercent,
    skewness,
    kurtosis,
  };
}

/**
 * Runs descriptive statistics across multiple named groups, returning a schema-valid result.
 */
export function runDescriptiveAnalysis(
  groups: readonly NamedNumericGroup[],
  options: { alpha?: number; ciLevel?: number } = {},
): DescriptiveAnalysisResult {
  const ciLevel =
    options.ciLevel !== undefined
      ? options.ciLevel
      : 1 - (options.alpha ?? 0.05);
  if (!Number.isFinite(ciLevel) || ciLevel <= 0 || ciLevel >= 1) {
    throw new RangeError(
      `confidence/alpha level must be strictly in (0, 1) (got ciLevel=${ciLevel}, alpha=${options.alpha})`,
    );
  }
  const alpha = options.alpha ?? 1 - ciLevel;

  return {
    kind: 'descriptive',
    alpha,
    ciLevel,
    groups: groups.map((g) =>
      computeDescriptive(g.values, {
        groupId: g.id,
        groupName: g.name,
        missing: g.missing,
        excluded: g.excluded,
        alpha,
        ciLevel,
      }),
    ),
  };
}
