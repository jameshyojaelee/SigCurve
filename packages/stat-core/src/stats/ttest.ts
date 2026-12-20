/**
 * Parametric 1-sample and 2-sample t-tests & effect sizes:
 * - One-sample t-test
 * - Unpaired Student's t-test (equal variance) + variance-ratio F-test
 * - Unpaired Welch's t-test (Welch-Satterthwaite df)
 * - Paired t-test (d = B - A)
 * - Ratio Paired t-test (paired t on ln(B / A) with geometric mean ratio & CI)
 * - Exact Cohen's d and Hedges' g (with exact Gamma correction J(df))
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  fCdf,
  fSf,
  lnGamma,
  tCdf,
  tQuantile,
  tSf,
  tTwoSidedP,
  welfordMeanM2,
} from '../math/index.js';
import { formatSignificanceStars } from '../schema/index.js';
import type {
  OneSampleGroupResult,
  OneSampleTestResult,
  TailDirection,
  TwoSampleTestResult,
} from '../schema/types.js';
import { cleanFinite, type NamedNumericGroup } from './descriptive.js';

export interface TTestOptions {
  alpha?: number;
  tail?: TailDirection;
  groupAId?: string;
  groupAName?: string;
  groupBId?: string;
  groupBName?: string;
}

export interface OneSampleTTestOptions {
  alpha?: number;
  tail?: TailDirection;
  groupId?: string;
  groupName?: string;
}

/**
 * Exact Hedges' small-sample bias correction factor J(df) = Gamma(df/2) / (sqrt(df/2) * Gamma((df-1)/2)).
 */
export function hedgesCorrectionJ(df: number): number {
  if (!Number.isFinite(df) || df <= 1) return NaN;
  if (df > 1e6) return 1 - 3 / (4 * df - 1);
  return Math.exp(
    lnGamma(0.5 * df) - 0.5 * Math.log(0.5 * df) - lnGamma(0.5 * (df - 1)),
  );
}

/**
 * Computes Student's t p-value for the requested tail direction.
 */
function tPValue(t: number, df: number, tail: TailDirection): number {
  if (Number.isNaN(t) || Number.isNaN(df) || df <= 0) return NaN;
  if (tail === 'two_sided') return tTwoSidedP(t, df);
  if (tail === 'greater') return tSf(t, df);
  return tCdf(t, df);
}

function assertValidAlpha(alpha: number): void {
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError(`alpha must be a finite number in (0, 1) (got ${alpha})`);
  }
}

export interface RatioPairedTTestResult extends TwoSampleTestResult {
  warning?: string;
  droppedNonPositivePairs?: number;
}

/**
 * Computes Student's t confidence interval for the requested tail direction.
 */
function tConfInt(
  estimate: number,
  se: number,
  df: number,
  alpha: number,
  tail: TailDirection,
): [number, number] {
  assertValidAlpha(alpha);
  if (!Number.isFinite(estimate) || !Number.isFinite(se) || df <= 0) {
    return [NaN, NaN];
  }
  if (se === 0) {
    return [estimate, estimate];
  }
  if (tail === 'two_sided') {
    const crit = tQuantile(1 - alpha / 2, df);
    return [estimate - crit * se, estimate + crit * se];
  }
  const crit = tQuantile(1 - alpha, df);
  if (tail === 'greater') {
    return [estimate - crit * se, Infinity];
  }
  return [-Infinity, estimate + crit * se];
}

/**
 * Extracts matched finite pairs (a[i], b[i]) from two arrays of equal length.
 */
export function extractFinitePairs(
  a: ArrayLike<number | null | undefined>,
  b: ArrayLike<number | null | undefined>,
): { aClean: Float64Array; bClean: Float64Array } {
  const len = Math.min(a.length, b.length);
  const aBuf = new Float64Array(len);
  const bBuf = new Float64Array(len);
  let k = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i];
    const vb = b[i];
    if (
      typeof va === 'number' &&
      Number.isFinite(va) &&
      typeof vb === 'number' &&
      Number.isFinite(vb)
    ) {
      aBuf[k] = va;
      bBuf[k] = vb;
      k++;
    }
  }
  return {
    aClean: k === len ? aBuf : aBuf.subarray(0, k),
    bClean: k === len ? bBuf : bBuf.subarray(0, k),
  };
}

/**
 * Cohen's d effect size for unpaired (pooled SD) or paired (SD of differences) data.
 */
export function cohensD(
  a: ArrayLike<number | null | undefined>,
  b: ArrayLike<number | null | undefined>,
  paired = false,
): number {
  if (paired) {
    const { aClean, bClean } = extractFinitePairs(a, b);
    const n = aClean.length;
    if (n < 2) return NaN;
    const diffs = new Float64Array(n);
    for (let i = 0; i < n; i++) diffs[i] = bClean[i]! - aClean[i]!;
    const { mean, m2 } = welfordMeanM2(diffs);
    const sd = Math.sqrt(m2 / (n - 1));
    return sd > 0 ? mean / sd : mean === 0 ? 0 : Math.sign(mean) * Infinity;
  }
  const xa = cleanFinite(a);
  const xb = cleanFinite(b);
  const nA = xa.length;
  const nB = xb.length;
  if (nA < 2 || nB < 2) return NaN;
  const sA = welfordMeanM2(xa);
  const sB = welfordMeanM2(xb);
  const sp = Math.sqrt((sA.m2 + sB.m2) / (nA + nB - 2));
  const diff = sA.mean - sB.mean;
  return sp > 0 ? diff / sp : diff === 0 ? 0 : Math.sign(diff) * Infinity;
}

/**
 * Hedges' g bias-corrected standardized mean difference.
 */
export function hedgesG(
  a: ArrayLike<number | null | undefined>,
  b: ArrayLike<number | null | undefined>,
  paired = false,
): number {
  const d = cohensD(a, b, paired);
  if (!Number.isFinite(d)) return d;
  if (paired) {
    const { aClean } = extractFinitePairs(a, b);
    return d * hedgesCorrectionJ(aClean.length - 1);
  }
  const nA = cleanFinite(a).length;
  const nB = cleanFinite(b).length;
  return d * hedgesCorrectionJ(nA + nB - 2);
}

/**
 * Two-sided variance-ratio F-test (matches R's stats::var.test(a, b)).
 */
function varianceFTest(
  varA: number,
  df1: number,
  varB: number,
  df2: number,
): TwoSampleTestResult['fTestVariance'] {
  if (df1 < 1 || df2 < 1) return undefined;
  if (varA === 0 && varB === 0) {
    return { f: 1, df1, df2, pValue: 1 };
  }
  if (varB === 0) {
    return { f: Infinity, df1, df2, pValue: 0 };
  }
  const f = varA / varB;
  const pLower = fCdf(f, df1, df2);
  const pUpper = fSf(f, df1, df2);
  const pValue = Math.min(1, 2 * Math.min(pLower, pUpper));
  return { f, df1, df2, pValue };
}

/**
 * One-sample Student's t-test against a hypothetical mean mu0.
 * Matches R's stats::t.test(x, mu = mu0) and scipy.stats.ttest_1samp.
 */
export function oneSampleTTest(
  values: ArrayLike<number | null | undefined>,
  hypotheticalMean: number,
  options: OneSampleTTestOptions = {},
): OneSampleGroupResult {
  const x = cleanFinite(values);
  const n = x.length;
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const tail = options.tail ?? 'two_sided';
  const groupId = options.groupId ?? 'group-1';
  const groupName = options.groupName ?? groupId;

  if (n < 2) {
    const est = n === 1 ? x[0]! : NaN;
    return {
      groupId,
      groupName,
      n,
      hypotheticalMean,
      sampleEstimate: est,
      difference: est - hypotheticalMean,
      ciLower: NaN,
      ciUpper: NaN,
      statistic: NaN,
      statisticName: 't',
      df: Math.max(0, n - 1),
      pValue: NaN,
      effectSize: {},
      significant: false,
      stars: 'ns',
    };
  }

  const { mean, m2 } = welfordMeanM2(x);
  const df = n - 1;
  const sd = Math.sqrt(m2 / df);
  const se = sd / Math.sqrt(n);
  const diff = mean - hypotheticalMean;

  let t: number;
  let pValue: number;
  if (se === 0) {
    if (diff === 0) {
      t = 0;
      pValue = 1;
    } else {
      t = Math.sign(diff) * Infinity;
      pValue = tail === 'two_sided' ? 0 : (tail === 'greater' ? (diff > 0 ? 0 : 1) : (diff < 0 ? 0 : 1));
    }
  } else {
    t = diff / se;
    pValue = tPValue(t, df, tail);
  }

  // CI of the sample mean (matches R t.test(x, mu = mu0)$conf.int)
  const [ciLower, ciUpper] = tConfInt(mean, se, df, alpha, tail);
  const d = sd > 0 ? diff / sd : diff === 0 ? 0 : Math.sign(diff) * Infinity;
  const g = Number.isFinite(d) && df > 1 ? d * hedgesCorrectionJ(df) : d;

  return {
    groupId,
    groupName,
    n,
    hypotheticalMean,
    sampleEstimate: mean,
    difference: diff,
    ciLower,
    ciUpper,
    statistic: t,
    statisticName: 't',
    df,
    pValue,
    effectSize: {
      cohensD: d,
      hedgesG: g,
    },
    significant: pValue < alpha,
    stars: formatSignificanceStars(pValue),
  };
}

/**
 * Unpaired Student's t-test (equal variances assumed).
 * Sign convention: difference = mean(A) - mean(B), matching R t.test(a, b, var.equal=TRUE) & SciPy.
 */
export function studentTTest(
  a: ArrayLike<number | null | undefined>,
  b: ArrayLike<number | null | undefined>,
  options: TTestOptions = {},
): TwoSampleTestResult {
  const xa = cleanFinite(a);
  const xb = cleanFinite(b);
  const nA = xa.length;
  const nB = xb.length;
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const tail = options.tail ?? 'two_sided';
  const groupAId = options.groupAId ?? 'group-a';
  const groupAName = options.groupAName ?? groupAId;
  const groupBId = options.groupBId ?? 'group-b';
  const groupBName = options.groupBName ?? groupBId;

  const sA = welfordMeanM2(xa);
  const sB = welfordMeanM2(xb);
  const df = nA + nB - 2;

  if (nA < 2 || nB < 2 || df < 1) {
    return {
      kind: 'two_sample_test',
      method: 'student_t',
      alpha,
      tail,
      groupAId,
      groupAName,
      groupBId,
      groupBName,
      nA,
      nB,
      estimateA: sA.mean,
      estimateB: sB.mean,
      difference: sA.mean - sB.mean,
      differenceLabel: `${groupAName} - ${groupBName}`,
      se: NaN,
      ciLower: NaN,
      ciUpper: NaN,
      statistic: NaN,
      statisticName: 't',
      df: Math.max(0, df),
      pValue: NaN,
      significant: false,
      stars: 'ns',
      effectSize: {},
    };
  }

  const varA = sA.m2 / (nA - 1);
  const varB = sB.m2 / (nB - 1);
  const sp2 = (sA.m2 + sB.m2) / df;
  const sp = Math.sqrt(sp2);
  const se = Math.sqrt(sp2 * (1 / nA + 1 / nB));
  const diff = sA.mean - sB.mean;

  let t: number;
  let pValue: number;
  if (se === 0) {
    if (diff === 0) {
      t = 0;
      pValue = 1;
    } else {
      t = Math.sign(diff) * Infinity;
      pValue = tail === 'two_sided' ? 0 : (tail === 'greater' ? (diff > 0 ? 0 : 1) : (diff < 0 ? 0 : 1));
    }
  } else {
    t = diff / se;
    pValue = tPValue(t, df, tail);
  }

  const [ciLower, ciUpper] = tConfInt(diff, se, df, alpha, tail);
  const d = sp > 0 ? diff / sp : diff === 0 ? 0 : Math.sign(diff) * Infinity;
  const g = Number.isFinite(d) && df > 1 ? d * hedgesCorrectionJ(df) : d;

  return {
    kind: 'two_sample_test',
    method: 'student_t',
    alpha,
    tail,
    groupAId,
    groupAName,
    groupBId,
    groupBName,
    nA,
    nB,
    estimateA: sA.mean,
    estimateB: sB.mean,
    difference: diff,
    differenceLabel: `${groupAName} - ${groupBName}`,
    se,
    ciLower,
    ciUpper,
    statistic: t,
    statisticName: 't',
    df,
    pValue,
    significant: pValue < alpha,
    stars: formatSignificanceStars(pValue),
    effectSize: {
      cohensD: d,
      hedgesG: g,
    },
    fTestVariance: varianceFTest(varA, nA - 1, varB, nB - 1),
  };
}

/**
 * Unpaired Welch's t-test (unequal variances, exact Welch-Satterthwaite degrees of freedom).
 * Sign convention: difference = mean(A) - mean(B), matching R t.test(a, b, var.equal=FALSE) & SciPy.
 */
export function welchTTest(
  a: ArrayLike<number | null | undefined>,
  b: ArrayLike<number | null | undefined>,
  options: TTestOptions = {},
): TwoSampleTestResult {
  const xa = cleanFinite(a);
  const xb = cleanFinite(b);
  const nA = xa.length;
  const nB = xb.length;
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const tail = options.tail ?? 'two_sided';
  const groupAId = options.groupAId ?? 'group-a';
  const groupAName = options.groupAName ?? groupAId;
  const groupBId = options.groupBId ?? 'group-b';
  const groupBName = options.groupBName ?? groupBId;

  const sA = welfordMeanM2(xa);
  const sB = welfordMeanM2(xb);

  if (nA < 2 || nB < 2) {
    return {
      kind: 'two_sample_test',
      method: 'welch_t',
      alpha,
      tail,
      groupAId,
      groupAName,
      groupBId,
      groupBName,
      nA,
      nB,
      estimateA: sA.mean,
      estimateB: sB.mean,
      difference: sA.mean - sB.mean,
      differenceLabel: `${groupAName} - ${groupBName}`,
      se: NaN,
      ciLower: NaN,
      ciUpper: NaN,
      statistic: NaN,
      statisticName: 't',
      df: NaN,
      pValue: NaN,
      significant: false,
      stars: 'ns',
      effectSize: {},
    };
  }

  const varA = sA.m2 / (nA - 1);
  const varB = sB.m2 / (nB - 1);
  const vA = varA / nA;
  const vB = varB / nB;
  const se2 = vA + vB;
  const se = Math.sqrt(se2);
  const diff = sA.mean - sB.mean;

  let df: number;
  let t: number;
  let pValue: number;

  if (se2 === 0) {
    df = nA + nB - 2;
    if (diff === 0) {
      t = 0;
      pValue = 1;
    } else {
      t = Math.sign(diff) * Infinity;
      pValue = tail === 'two_sided' ? 0 : (tail === 'greater' ? (diff > 0 ? 0 : 1) : (diff < 0 ? 0 : 1));
    }
  } else {
    df = (se2 * se2) / ((vA * vA) / (nA - 1) + (vB * vB) / (nB - 1));
    t = diff / se;
    pValue = tPValue(t, df, tail);
  }

  const [ciLower, ciUpper] = tConfInt(diff, se, df, alpha, tail);

  // Average-variance (Bonett/Delacre) Cohen's d for Welch + pooled Hedges' g
  const avgSd = Math.sqrt(0.5 * (varA + varB));
  const d = avgSd > 0 ? diff / avgSd : diff === 0 ? 0 : Math.sign(diff) * Infinity;
  const dfPool = nA + nB - 2;
  const g = Number.isFinite(d) && dfPool > 1 ? d * hedgesCorrectionJ(dfPool) : d;

  return {
    kind: 'two_sample_test',
    method: 'welch_t',
    alpha,
    tail,
    groupAId,
    groupAName,
    groupBId,
    groupBName,
    nA,
    nB,
    estimateA: sA.mean,
    estimateB: sB.mean,
    difference: diff,
    differenceLabel: `${groupAName} - ${groupBName}`,
    se,
    ciLower,
    ciUpper,
    statistic: t,
    statisticName: 't',
    df,
    pValue,
    significant: pValue < alpha,
    stars: formatSignificanceStars(pValue),
    effectSize: {
      cohensD: d,
      hedgesG: g,
    },
    fTestVariance: varianceFTest(varA, nA - 1, varB, nB - 1),
  };
}

/**
 * Paired Student's t-test on pairwise differences d_i = b_i - a_i.
 * Matches R's stats::t.test(b, a, paired = TRUE) and Prism's "B - A" paired t-test.
 */
export function pairedTTest(
  a: ArrayLike<number | null | undefined>,
  b: ArrayLike<number | null | undefined>,
  options: TTestOptions = {},
): TwoSampleTestResult {
  const { aClean, bClean } = extractFinitePairs(a, b);
  const n = aClean.length;
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const tail = options.tail ?? 'two_sided';
  const groupAId = options.groupAId ?? 'group-a';
  const groupAName = options.groupAName ?? groupAId;
  const groupBId = options.groupBId ?? 'group-b';
  const groupBName = options.groupBName ?? groupBId;

  const meanA = n > 0 ? welfordMeanM2(aClean).mean : NaN;
  const meanB = n > 0 ? welfordMeanM2(bClean).mean : NaN;

  if (n < 2) {
    return {
      kind: 'two_sample_test',
      method: 'paired_t',
      alpha,
      tail,
      groupAId,
      groupAName,
      groupBId,
      groupBName,
      nA: n,
      nB: n,
      estimateA: meanA,
      estimateB: meanB,
      difference: meanB - meanA,
      differenceLabel: `${groupBName} - ${groupAName}`,
      se: NaN,
      ciLower: NaN,
      ciUpper: NaN,
      statistic: NaN,
      statisticName: 't',
      df: Math.max(0, n - 1),
      pValue: NaN,
      significant: false,
      stars: 'ns',
      effectSize: {},
    };
  }

  const diffs = new Float64Array(n);
  for (let i = 0; i < n; i++) diffs[i] = bClean[i]! - aClean[i]!;
  const { mean: meanDiff, m2 } = welfordMeanM2(diffs);
  const df = n - 1;
  const sdD = Math.sqrt(m2 / df);
  const se = sdD / Math.sqrt(n);

  let t: number;
  let pValue: number;
  if (se === 0) {
    if (meanDiff === 0) {
      t = 0;
      pValue = 1;
    } else {
      t = Math.sign(meanDiff) * Infinity;
      pValue = tail === 'two_sided' ? 0 : (tail === 'greater' ? (meanDiff > 0 ? 0 : 1) : (meanDiff < 0 ? 0 : 1));
    }
  } else {
    t = meanDiff / se;
    pValue = tPValue(t, df, tail);
  }

  const [ciLower, ciUpper] = tConfInt(meanDiff, se, df, alpha, tail);
  const d = sdD > 0 ? meanDiff / sdD : meanDiff === 0 ? 0 : Math.sign(meanDiff) * Infinity;
  const g = Number.isFinite(d) && df > 1 ? d * hedgesCorrectionJ(df) : d;

  return {
    kind: 'two_sample_test',
    method: 'paired_t',
    alpha,
    tail,
    groupAId,
    groupAName,
    groupBId,
    groupBName,
    nA: n,
    nB: n,
    estimateA: meanA,
    estimateB: meanB,
    difference: meanDiff,
    differenceLabel: `${groupBName} - ${groupAName}`,
    se,
    ciLower,
    ciUpper,
    statistic: t,
    statisticName: 't',
    df,
    pValue,
    significant: pValue < alpha,
    stars: formatSignificanceStars(pValue),
    effectSize: {
      cohensD: d,
      hedgesG: g,
    },
  };
}

/**
 * Ratio Paired t-test: performs paired t-test on ln(B_i / A_i) = ln(B_i) - ln(A_i),
 * reporting geometric mean of ratios exp(mean(ln(B/A))) and its exact asymmetric CI.
 * Matches R's t.test(log(b), log(a), paired = TRUE) and GraphPad Prism's Ratio Paired t-test.
 */
export function ratioPairedTTest(
  a: ArrayLike<number | null | undefined>,
  b: ArrayLike<number | null | undefined>,
  options: TTestOptions = {},
): RatioPairedTTestResult {
  const { aClean, bClean } = extractFinitePairs(a, b);
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const tail = options.tail ?? 'two_sided';
  const groupAId = options.groupAId ?? 'group-a';
  const groupAName = options.groupAName ?? groupAId;
  const groupBId = options.groupBId ?? 'group-b';
  const groupBName = options.groupBName ?? groupBId;

  const logA: number[] = [];
  const logB: number[] = [];
  let droppedNonPositivePairs = 0;
  for (let i = 0; i < aClean.length; i++) {
    const va = aClean[i]!;
    const vb = bClean[i]!;
    if (va > 0 && vb > 0) {
      logA.push(Math.log(va));
      logB.push(Math.log(vb));
    } else {
      droppedNonPositivePairs++;
    }
  }
  const n = logA.length;
  const droppedMeta =
    droppedNonPositivePairs > 0
      ? {
          droppedNonPositivePairs,
          warning: `Dropped ${droppedNonPositivePairs} pair(s) with non-positive value(s) (ratio paired t-test requires strictly positive observations).`,
        }
      : {};

  if (n < 2) {
    return {
      kind: 'two_sample_test',
      method: 'ratio_paired_t',
      alpha,
      tail,
      groupAId,
      groupAName,
      groupBId,
      groupBName,
      nA: n,
      nB: n,
      estimateA: n === 1 ? Math.exp(logA[0]!) : NaN,
      estimateB: n === 1 ? Math.exp(logB[0]!) : NaN,
      difference: NaN,
      differenceLabel: `ln(${groupBName} / ${groupAName})`,
      se: NaN,
      ciLower: NaN,
      ciUpper: NaN,
      statistic: NaN,
      statisticName: 't',
      df: Math.max(0, n - 1),
      pValue: NaN,
      significant: false,
      stars: 'ns',
      effectSize: {},
      ...droppedMeta,
    };
  }

  const logDiffs = new Float64Array(n);
  for (let i = 0; i < n; i++) logDiffs[i] = logB[i]! - logA[i]!;

  const meanLogA = welfordMeanM2(logA).mean;
  const meanLogB = welfordMeanM2(logB).mean;
  const { mean: meanLogRatio, m2 } = welfordMeanM2(logDiffs);
  const df = n - 1;
  const sdLog = Math.sqrt(m2 / df);
  const seLog = sdLog / Math.sqrt(n);

  let t: number;
  let pValue: number;
  if (seLog === 0) {
    if (meanLogRatio === 0) {
      t = 0;
      pValue = 1;
    } else {
      t = Math.sign(meanLogRatio) * Infinity;
      pValue = tail === 'two_sided' ? 0 : (tail === 'greater' ? (meanLogRatio > 0 ? 0 : 1) : (meanLogRatio < 0 ? 0 : 1));
    }
  } else {
    t = meanLogRatio / seLog;
    pValue = tPValue(t, df, tail);
  }

  const [ciLogLower, ciLogUpper] = tConfInt(meanLogRatio, seLog, df, alpha, tail);
  const geometricMeanRatio = Math.exp(meanLogRatio);
  const geometricCiLower = Math.exp(ciLogLower);
  const geometricCiUpper = Math.exp(ciLogUpper);
  const d = sdLog > 0 ? meanLogRatio / sdLog : meanLogRatio === 0 ? 0 : Math.sign(meanLogRatio) * Infinity;
  const g = Number.isFinite(d) && df > 1 ? d * hedgesCorrectionJ(df) : d;

  return {
    kind: 'two_sample_test',
    method: 'ratio_paired_t',
    alpha,
    tail,
    groupAId,
    groupAName,
    groupBId,
    groupBName,
    nA: n,
    nB: n,
    estimateA: Math.exp(meanLogA),
    estimateB: Math.exp(meanLogB),
    difference: meanLogRatio,
    differenceLabel: `ln(${groupBName} / ${groupAName})`,
    se: seLog,
    ciLower: ciLogLower,
    ciUpper: ciLogUpper,
    statistic: t,
    statisticName: 't',
    df,
    pValue,
    significant: pValue < alpha,
    stars: formatSignificanceStars(pValue),
    effectSize: {
      cohensD: d,
      hedgesG: g,
      geometricMeanRatio,
      geometricCiLower,
      geometricCiUpper,
    },
    ...droppedMeta,
  };
}

/**
 * Runs one-sample t-tests across one or more groups.
 */
export function runOneSampleTTests(
  groups: readonly NamedNumericGroup[],
  hypotheticalMean: number,
  options: { alpha?: number; tail?: TailDirection } = {},
): OneSampleTestResult {
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const tail = options.tail ?? 'two_sided';
  return {
    kind: 'one_sample_test',
    method: 'one_sample_t',
    alpha,
    tail,
    results: groups.map((g) =>
      oneSampleTTest(g.values, hypotheticalMean, {
        alpha,
        tail,
        groupId: g.id,
        groupName: g.name,
      }),
    ),
  };
}
