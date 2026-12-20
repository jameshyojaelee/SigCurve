/**
 * Exact and tie-corrected asymptotic nonparametric 1- and 2-sample tests:
 * - Mann-Whitney U (exact DP for n1, n2 <= 20 with no ties + tie-corrected asymptotic normal)
 * - Wilcoxon Signed-Rank (exact DP for n <= 20 with no zeros/ties + tie-corrected asymptotic,
 *   supporting both Wilcoxon and Pratt zero-handling modes, for paired & 1-sample tests)
 * - Exact Hodges-Lehmann location shift & 95% confidence interval
 * - Rank-biserial correlation r
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  choose,
  normalCdf,
  normalQuantile,
  normalSf,
} from '../math/index.js';
import { formatSignificanceStars } from '../schema/index.js';
import type {
  OneSampleGroupResult,
  OneSampleTestResult,
  TailDirection,
  TwoSampleTestResult,
} from '../schema/types.js';
import {
  cleanFinite,
  computeRanks,
  median,
  quantileSorted,
  type NamedNumericGroup,
} from './descriptive.js';
import { extractFinitePairs } from './ttest.js';

export interface MannWhitneyOptions {
  alpha?: number;
  tail?: TailDirection;
  /** 'auto' uses exact DP when no ties and n1 <= 20 && n2 <= 20. */
  exact?: 'auto' | boolean;
  /** Continuity correction for asymptotic normal approximation (default true, matches R & SciPy). */
  continuityCorrection?: boolean;
  groupAId?: string;
  groupAName?: string;
  groupBId?: string;
  groupBName?: string;
}

export interface WilcoxonOptions {
  alpha?: number;
  tail?: TailDirection;
  /** 'auto' uses exact DP when zeroHandling === 'wilcoxon', no zeros, no ties, and n <= 20. */
  exact?: 'auto' | boolean;
  /** Continuity correction for asymptotic normal approximation (default true, matches R). */
  continuityCorrection?: boolean;
  /** Zero-difference handling: 'wilcoxon' drops zeros (default), 'pratt' ranks zeros before dropping. */
  zeroHandling?: 'wilcoxon' | 'pratt';
  groupAId?: string;
  groupAName?: string;
  groupBId?: string;
  groupBName?: string;
}

// ============================================================================
// Exact Permutation DP Distributions
// ============================================================================

/**
 * Exact Mann-Whitney U PMF for sample sizes n1, n2 (no ties) via integer DP:
 * C(i, j, u) = C(i - 1, j, u - j) + C(i, j - 1, u), divided by choose(n1 + n2, n1).
 * For n1, n2 <= 20, max count choose(40, 20) ~ 1.38e11 < 2^53 (exact in float64).
 */
export function mannWhitneyExactPmf(n1: number, n2: number): Float64Array {
  const maxU = n1 * n2;
  // prev[j][u] for current i - 1, curr[j][u] for current i
  let prev: Float64Array[] = new Array(n2 + 1);
  for (let j = 0; j <= n2; j++) {
    const arr = new Float64Array(1);
    arr[0] = 1;
    prev[j] = arr;
  }

  for (let i = 1; i <= n1; i++) {
    const curr: Float64Array[] = new Array(n2 + 1);
    const col0 = new Float64Array(1);
    col0[0] = 1;
    curr[0] = col0;

    for (let j = 1; j <= n2; j++) {
      const lim = i * j;
      const arr = new Float64Array(lim + 1);
      const fromTop = prev[j]!;
      const fromLeft = curr[j - 1]!;
      const topLen = fromTop.length;
      const leftLen = fromLeft.length;

      for (let u = 0; u <= lim; u++) {
        let count = u < leftLen ? fromLeft[u]! : 0;
        const uShift = u - j;
        if (uShift >= 0 && uShift < topLen) {
          count += fromTop[uShift]!;
        }
        arr[u] = count;
      }
      curr[j] = arr;
    }
    prev = curr;
  }

  const counts = prev[n2]!;
  const total = choose(n1 + n2, n1);
  const pmf = new Float64Array(maxU + 1);
  for (let u = 0; u <= maxU; u++) {
    pmf[u] = counts[u]! / total;
  }
  return pmf;
}

/**
 * Exact Wilcoxon Signed-Rank W+ PMF for sample size n (no zeros, no ties) via subset-sum DP.
 * Exact in float64 for n <= 50 (2^50 < 2^53).
 */
export function wilcoxonExactPmf(n: number): Float64Array {
  const maxW = (n * (n + 1)) / 2;
  const counts = new Float64Array(maxW + 1);
  counts[0] = 1;
  let curMax = 0;
  for (let k = 1; k <= n; k++) {
    curMax += k;
    for (let s = curMax; s >= k; s--) {
      counts[s] = counts[s]! + counts[s - k]!;
    }
  }
  const total = Math.pow(2, n);
  for (let s = 0; s <= maxW; s++) {
    counts[s] = counts[s]! / total;
  }
  return counts;
}

// ============================================================================
// Hodges-Lehmann Estimator & Confidence Interval Helpers
// ============================================================================

const HL_DIRECT_PAIR_CAP = 250_000;
const HL_SELECT_DIRECT_CUTOFF = 4096;

/**
 * Deterministic O(m) weighted median via 3-way Dutch-national-flag partitioning
 * (handles arbitrary ties without quadratic degradation).
 */
function weightedMedian(
  vals: Float64Array,
  weights: Float64Array,
  count: number,
  totalWeight: number,
): number {
  let lo = 0;
  let hi = count - 1;
  let target = 0.5 * totalWeight;

  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const a = vals[lo]!;
    const b = vals[mid]!;
    const c = vals[hi]!;
    let piv: number;
    if ((a <= b && b <= c) || (c <= b && b <= a)) piv = b;
    else if ((b <= a && a <= c) || (c <= a && a <= b)) piv = a;
    else piv = c;

    let lt = lo;
    let i = lo;
    let gt = hi;
    let wLess = 0;
    let wEq = 0;

    while (i <= gt) {
      const vi = vals[i]!;
      if (vi < piv) {
        wLess += weights[i]!;
        if (i !== lt) {
          vals[i] = vals[lt]!;
          vals[lt] = vi;
          const wi = weights[i]!;
          weights[i] = weights[lt]!;
          weights[lt] = wi;
        }
        lt++;
        i++;
      } else if (vi > piv) {
        vals[i] = vals[gt]!;
        vals[gt] = vi;
        const wi = weights[i]!;
        weights[i] = weights[gt]!;
        weights[gt] = wi;
        gt--;
      } else {
        wEq += weights[i]!;
        i++;
      }
    }

    if (target < wLess) {
      hi = lt - 1;
    } else if (target < wLess + wEq) {
      return piv;
    } else {
      target -= wLess + wEq;
      lo = gt + 1;
    }
  }
  return vals[lo]!;
}

/**
 * Exact O((m + n) log(m + n)) time, O(m + n) memory selection of the 0-based k-th smallest
 * element in the sorted Cartesian sum matrix M[i][j] = x[i] + y[j] (Johnson & Mizoguchi 1978 /
 * Monahan 1984). Both x and y must be sorted ascending.
 */
function selectCartesianSum(
  xSorted: Float64Array,
  ySorted: Float64Array,
  k: number,
): number {
  // Ensure m <= n so row-level bookkeeping is minimal
  const x = xSorted.length <= ySorted.length ? xSorted : ySorted;
  const y = xSorted.length <= ySorted.length ? ySorted : xSorted;
  const m = x.length;
  const n = y.length;

  const left = new Int32Array(m);
  const right = new Int32Array(m);
  right.fill(n - 1);

  const rowMids = new Float64Array(m);
  const rowWeights = new Float64Array(m);
  const jLessArr = new Int32Array(m);
  const jLeqArr = new Int32Array(m);

  let remaining = m * n;

  while (remaining > HL_SELECT_DIRECT_CUTOFF) {
    // Collect active row medians & weights
    let activeCount = 0;
    for (let i = 0; i < m; i++) {
      const l = left[i]!;
      const r = right[i]!;
      if (l <= r) {
        rowMids[activeCount] = x[i]! + y[(l + r) >> 1]!;
        rowWeights[activeCount] = r - l + 1;
        activeCount++;
      }
    }
    const pivot = weightedMedian(rowMids, rowWeights, activeCount, remaining);

    // Two-pointer staircase count of < pivot and <= pivot across full m x n monotone matrix
    let totalLess = 0;
    let totalLeq = 0;
    let jLess = n;
    let jLeq = n;
    for (let i = 0; i < m; i++) {
      const xi = x[i]!;
      while (jLess > 0 && xi + y[jLess - 1]! >= pivot) jLess--;
      while (jLeq > 0 && xi + y[jLeq - 1]! > pivot) jLeq--;
      jLessArr[i] = jLess;
      jLeqArr[i] = jLeq;
      totalLess += jLess;
      totalLeq += jLeq;
    }

    if (k < totalLess) {
      let nextRem = 0;
      for (let i = 0; i < m; i++) {
        const nr = Math.min(right[i]!, jLessArr[i]! - 1);
        right[i] = nr;
        if (left[i]! <= nr) nextRem += nr - left[i]! + 1;
      }
      remaining = nextRem;
    } else if (k >= totalLeq) {
      let nextRem = 0;
      for (let i = 0; i < m; i++) {
        const nl = Math.max(left[i]!, jLeqArr[i]!);
        left[i] = nl;
        if (nl <= right[i]!) nextRem += right[i]! - nl + 1;
      }
      remaining = nextRem;
    } else {
      return pivot;
    }
  }

  // Extract remaining <= 4096 candidates, sort, and index exactly
  const buf = new Float64Array(remaining);
  let pos = 0;
  let countBelow = 0;
  for (let i = 0; i < m; i++) {
    const l = left[i]!;
    const r = right[i]!;
    countBelow += l;
    const xi = x[i]!;
    for (let j = l; j <= r; j++) {
      buf[pos++] = xi + y[j]!;
    }
  }
  buf.sort();
  return buf[Math.max(0, Math.min(pos - 1, k - countBelow))]!;
}

/**
 * Exact O(n log n) time, O(n) memory selection of the 0-based k-th smallest
 * Walsh average 0.5 * (d[i] + d[j]) over 0 <= i <= j < n for sorted ascending d.
 */
function selectTriangularWalsh(dSorted: Float64Array, k: number): number {
  const n = dSorted.length;
  const left = new Int32Array(n);
  const right = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = i;
    right[i] = n - 1;
  }

  const rowMids = new Float64Array(n);
  const rowWeights = new Float64Array(n);
  const jLessArr = new Int32Array(n);
  const jLeqArr = new Int32Array(n);

  let remaining = (n * (n + 1)) / 2;

  while (remaining > HL_SELECT_DIRECT_CUTOFF) {
    let activeCount = 0;
    for (let i = 0; i < n; i++) {
      const l = left[i]!;
      const r = right[i]!;
      if (l <= r) {
        rowMids[activeCount] = 0.5 * (dSorted[i]! + dSorted[(l + r) >> 1]!);
        rowWeights[activeCount] = r - l + 1;
        activeCount++;
      }
    }
    const pivot = weightedMedian(rowMids, rowWeights, activeCount, remaining);

    let totalLess = 0;
    let totalLeq = 0;
    let jLess = n;
    let jLeq = n;
    for (let i = 0; i < n; i++) {
      const di = dSorted[i]!;
      while (jLess > i && 0.5 * (di + dSorted[jLess - 1]!) >= pivot) jLess--;
      if (jLess < i) jLess = i;
      while (jLeq > i && 0.5 * (di + dSorted[jLeq - 1]!) > pivot) jLeq--;
      if (jLeq < i) jLeq = i;
      jLessArr[i] = jLess;
      jLeqArr[i] = jLeq;
      totalLess += jLess - i;
      totalLeq += jLeq - i;
    }

    if (k < totalLess) {
      let nextRem = 0;
      for (let i = 0; i < n; i++) {
        const nr = Math.min(right[i]!, jLessArr[i]! - 1);
        right[i] = nr;
        if (left[i]! <= nr) nextRem += nr - left[i]! + 1;
      }
      remaining = nextRem;
    } else if (k >= totalLeq) {
      let nextRem = 0;
      for (let i = 0; i < n; i++) {
        const nl = Math.max(left[i]!, jLeqArr[i]!);
        left[i] = nl;
        if (nl <= right[i]!) nextRem += right[i]! - nl + 1;
      }
      remaining = nextRem;
    } else {
      return pivot;
    }
  }

  const buf = new Float64Array(remaining);
  let pos = 0;
  let countBelow = 0;
  for (let i = 0; i < n; i++) {
    const l = left[i]!;
    const r = right[i]!;
    countBelow += l - i;
    const di = dSorted[i]!;
    for (let j = l; j <= r; j++) {
      buf[pos++] = 0.5 * (di + dSorted[j]!);
    }
  }
  buf.sort();
  return buf[Math.max(0, Math.min(pos - 1, k - countBelow))]!;
}

function assertValidAlpha(alpha: number): void {
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError(`alpha must be a finite number in (0, 1) (got ${alpha})`);
  }
}

/**
 * Computes Hodges-Lehmann two-sample location shift median(a_i - b_j) and 1-alpha CI.
 * Exact order-statistic inversion matching R's wilcox.test(a, b, conf.int = TRUE).
 * Uses direct enumeration for n1*n2 <= 250,000 and exact O((n1+n2) log(n1+n2)) Monahan
 * selection in O(n1+n2) memory for larger sample sizes.
 */
export function hodgesLehmannTwoSample(
  a: Float64Array,
  b: Float64Array,
  options: {
    alpha?: number;
    tail?: TailDirection;
    exactPmf?: Float64Array | null;
    sigmaU?: number;
    continuityCorrection?: boolean;
  } = {},
): { estimate: number; ciLower: number; ciUpper: number } {
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const n1 = a.length;
  const n2 = b.length;
  const total = n1 * n2;
  if (total === 0) return { estimate: NaN, ciLower: NaN, ciUpper: NaN };

  const tail = options.tail ?? 'two_sided';

  // Determine critical rank q (1-based lower order statistic index)
  const targetTail = tail === 'two_sided' ? alpha / 2 : alpha;
  let qRank = 0;

  if (options.exactPmf) {
    // Smallest q >= 0 such that P(U <= q) >= targetTail (R's qwilcox(targetTail, n1, n2))
    let cdf = 0;
    for (let u = 0; u < options.exactPmf.length; u++) {
      cdf += options.exactPmf[u]!;
      if (cdf >= targetTail - 1e-14) {
        qRank = u;
        break;
      }
    }
    if (qRank < 1) qRank = 1;
  } else {
    const muU = 0.5 * total;
    const sigmaU =
      options.sigmaU ?? Math.sqrt((total * (n1 + n2 + 1)) / 12);
    const zCrit = normalQuantile(1 - targetTail);
    const cc = options.continuityCorrection !== false ? 0.5 : 0;
    // Lower index in 1..total where (muU - k - cc)/sigmaU >= zCrit
    qRank = Math.floor(muU - zCrit * sigmaU - cc) + 1;
    if (qRank < 1) qRank = 1;
    if (qRank > Math.floor((total + 1) / 2)) {
      qRank = Math.floor((total + 1) / 2);
    }
  }

  const loIdx = Math.max(0, Math.min(total - 1, qRank - 1));
  const hiIdx = Math.max(0, Math.min(total - 1, total - qRank));

  let estimate: number;
  let ciLowerVal: number;
  let ciUpperVal: number;

  if (total <= HL_DIRECT_PAIR_CAP) {
    // Direct enumeration for total <= 250,000
    const diffs = new Float64Array(total);
    let idx = 0;
    for (let i = 0; i < n1; i++) {
      const ai = a[i]!;
      for (let j = 0; j < n2; j++) {
        diffs[idx++] = ai - b[j]!;
      }
    }
    diffs.sort();
    estimate = quantileSorted(diffs, 0.5);
    ciLowerVal = diffs[loIdx]!;
    ciUpperVal = diffs[hiIdx]!;
  } else {
    // Exact O((n1 + n2) log(n1 + n2)) selection in O(n1 + n2) memory without O(n1*n2) allocation
    const sa = new Float64Array(a);
    sa.sort();
    const negB = new Float64Array(n2);
    for (let j = 0; j < n2; j++) negB[j] = -b[j]!;
    negB.sort();

    if (total % 2 === 1) {
      estimate = selectCartesianSum(sa, negB, Math.floor(total / 2));
    } else {
      const midHi = total / 2;
      estimate =
        0.5 *
        (selectCartesianSum(sa, negB, midHi - 1) +
          selectCartesianSum(sa, negB, midHi));
    }
    ciLowerVal = tail === 'less' ? -Infinity : selectCartesianSum(sa, negB, loIdx);
    ciUpperVal = tail === 'greater' ? Infinity : selectCartesianSum(sa, negB, hiIdx);
  }

  if (tail === 'greater') {
    return { estimate, ciLower: ciLowerVal, ciUpper: Infinity };
  }
  if (tail === 'less') {
    return { estimate, ciLower: -Infinity, ciUpper: ciUpperVal };
  }
  return {
    estimate,
    ciLower: ciLowerVal,
    ciUpper: ciUpperVal,
  };
}

/**
 * Computes Hodges-Lehmann one-sample/paired pseudomedian (median of Walsh averages (d_i + d_j)/2)
 * and its exact/asymptotic 1-alpha confidence interval.
 */
export function hodgesLehmannOneSample(
  diffs: Float64Array,
  options: {
    alpha?: number;
    tail?: TailDirection;
    exactPmf?: Float64Array | null;
    sigmaW?: number;
    continuityCorrection?: boolean;
  } = {},
): { estimate: number; ciLower: number; ciUpper: number } {
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const n = diffs.length;
  if (n === 0) return { estimate: NaN, ciLower: NaN, ciUpper: NaN };
  if (n === 1) {
    const v = diffs[0]!;
    return { estimate: v, ciLower: v, ciUpper: v };
  }

  const tail = options.tail ?? 'two_sided';
  const total = (n * (n + 1)) / 2;
  const targetTail = tail === 'two_sided' ? alpha / 2 : alpha;
  let qRank = 0;

  if (options.exactPmf) {
    let cdf = 0;
    for (let w = 0; w < options.exactPmf.length; w++) {
      cdf += options.exactPmf[w]!;
      if (cdf >= targetTail - 1e-14) {
        qRank = w;
        break;
      }
    }
    if (qRank < 1) qRank = 1;
  } else {
    const muW = 0.5 * total;
    const sigmaW =
      options.sigmaW ?? Math.sqrt((n * (n + 1) * (2 * n + 1)) / 24);
    const zCrit = normalQuantile(1 - targetTail);
    const cc = options.continuityCorrection !== false ? 0.5 : 0;
    qRank = Math.floor(muW - zCrit * sigmaW - cc) + 1;
    if (qRank < 1) qRank = 1;
    if (qRank > Math.floor((total + 1) / 2)) {
      qRank = Math.floor((total + 1) / 2);
    }
  }

  const loIdx = Math.max(0, Math.min(total - 1, qRank - 1));
  const hiIdx = Math.max(0, Math.min(total - 1, total - qRank));

  let estimate: number;
  let ciLowerVal: number;
  let ciUpperVal: number;

  if (total <= HL_DIRECT_PAIR_CAP) {
    const walsh = new Float64Array(total);
    let idx = 0;
    for (let i = 0; i < n; i++) {
      const di = diffs[i]!;
      for (let j = i; j < n; j++) {
        walsh[idx++] = 0.5 * (di + diffs[j]!);
      }
    }
    walsh.sort();
    estimate = quantileSorted(walsh, 0.5);
    ciLowerVal = walsh[loIdx]!;
    ciUpperVal = walsh[hiIdx]!;
  } else {
    const dSorted = new Float64Array(diffs);
    dSorted.sort();
    if (total % 2 === 1) {
      estimate = selectTriangularWalsh(dSorted, Math.floor(total / 2));
    } else {
      const midHi = total / 2;
      estimate =
        0.5 *
        (selectTriangularWalsh(dSorted, midHi - 1) +
          selectTriangularWalsh(dSorted, midHi));
    }
    ciLowerVal = tail === 'less' ? -Infinity : selectTriangularWalsh(dSorted, loIdx);
    ciUpperVal = tail === 'greater' ? Infinity : selectTriangularWalsh(dSorted, hiIdx);
  }

  if (tail === 'greater') {
    return { estimate, ciLower: ciLowerVal, ciUpper: Infinity };
  }
  if (tail === 'less') {
    return { estimate, ciLower: -Infinity, ciUpper: ciUpperVal };
  }
  return {
    estimate,
    ciLower: ciLowerVal,
    ciUpper: ciUpperVal,
  };
}

// ============================================================================
// Mann-Whitney U Test
// ============================================================================

/**
 * Two-sample Mann-Whitney U (Wilcoxon rank-sum) test.
 * Statistic U = sum(ranks of A) - nA*(nA + 1)/2, matching R's wilcox.test(a, b)
 * and scipy.stats.mannwhitneyu(a, b).
 */
export function mannWhitneyU(
  a: ArrayLike<number | null | undefined>,
  b: ArrayLike<number | null | undefined>,
  options: MannWhitneyOptions = {},
): TwoSampleTestResult {
  const xa = cleanFinite(a);
  const xb = cleanFinite(b);
  const nA = xa.length;
  const nB = xb.length;
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const tail = options.tail ?? 'two_sided';
  const continuityCorrection = options.continuityCorrection ?? true;
  const groupAId = options.groupAId ?? 'group-a';
  const groupAName = options.groupAName ?? groupAId;
  const groupBId = options.groupBId ?? 'group-b';
  const groupBName = options.groupBName ?? groupBId;

  const medA = nA > 0 ? median(xa) : NaN;
  const medB = nB > 0 ? median(xb) : NaN;

  if (nA === 0 || nB === 0) {
    return {
      kind: 'two_sample_test',
      method: 'mann_whitney',
      alpha,
      tail,
      groupAId,
      groupAName,
      groupBId,
      groupBName,
      nA,
      nB,
      estimateA: medA,
      estimateB: medB,
      difference: NaN,
      differenceLabel: `Hodges-Lehmann (${groupAName} - ${groupBName})`,
      ciLower: NaN,
      ciUpper: NaN,
      statistic: NaN,
      statisticName: 'U',
      pValue: NaN,
      exact: false,
      significant: false,
      stars: 'ns',
      effectSize: {},
    };
  }

  const N = nA + nB;
  const combined = new Float64Array(N);
  combined.set(xa, 0);
  combined.set(xb, nA);

  const { ranks, tieCorrectionSum, hasTies } = computeRanks(combined);

  let rankSumA = 0;
  for (let i = 0; i < nA; i++) rankSumA += ranks[i]!;

  const u1 = rankSumA - (nA * (nA + 1)) / 2;
  const u2 = nA * nB - u1;
  const muU = 0.5 * nA * nB;

  const varU =
    ((nA * nB) / 12) * (N + 1 - tieCorrectionSum / (N * (N - 1)));
  const sigmaU = Math.sqrt(Math.max(0, varU));

  const useExact =
    options.exact === true
      ? !hasTies && nA <= 25 && nB <= 25
      : options.exact !== false && !hasTies && nA <= 20 && nB <= 20;

  let pValue: number;
  let exactPmf: Float64Array | null = null;

  if (useExact) {
    exactPmf = mannWhitneyExactPmf(nA, nB);
    const uInt = Math.round(u1);
    if (tail === 'two_sided') {
      const uMin = Math.min(uInt, nA * nB - uInt);
      let lowerSum = 0;
      for (let u = 0; u <= uMin; u++) lowerSum += exactPmf[u]!;
      pValue = Math.min(1, 2 * lowerSum);
    } else if (tail === 'greater') {
      let upperSum = 0;
      for (let u = uInt; u < exactPmf.length; u++) upperSum += exactPmf[u]!;
      pValue = Math.min(1, upperSum);
    } else {
      let lowerSum = 0;
      for (let u = 0; u <= uInt; u++) lowerSum += exactPmf[u]!;
      pValue = Math.min(1, lowerSum);
    }
  } else if (sigmaU <= 0) {
    pValue = 1;
  } else {
    const cc = continuityCorrection ? 0.5 : 0;
    if (tail === 'two_sided') {
      const diff = Math.abs(u1 - muU);
      const z = Math.max(0, diff - cc) / sigmaU;
      pValue = Math.min(1, 2 * normalSf(z));
    } else if (tail === 'greater') {
      const z = (u1 - muU - cc) / sigmaU;
      pValue = normalSf(z);
    } else {
      const z = (u1 - muU + cc) / sigmaU;
      pValue = normalCdf(z);
    }
  }

  const hl = hodgesLehmannTwoSample(xa, xb, {
    alpha,
    tail,
    exactPmf,
    sigmaU,
    continuityCorrection,
  });

  // Rank-biserial correlation r = (U1 - U2) / (nA * nB) = 2*U1/(nA*nB) - 1
  const rankBiserialR = (u1 - u2) / (nA * nB);

  return {
    kind: 'two_sample_test',
    method: 'mann_whitney',
    alpha,
    tail,
    groupAId,
    groupAName,
    groupBId,
    groupBName,
    nA,
    nB,
    estimateA: medA,
    estimateB: medB,
    difference: hl.estimate,
    differenceLabel: `Hodges-Lehmann (${groupAName} - ${groupBName})`,
    ciLower: hl.ciLower,
    ciUpper: hl.ciUpper,
    statistic: u1,
    statisticName: 'U',
    pValue,
    exact: useExact,
    significant: pValue < alpha,
    stars: formatSignificanceStars(pValue),
    effectSize: {
      rankBiserialR,
    },
  };
}

// ============================================================================
// Wilcoxon Signed-Rank Test (Paired & One-Sample)
// ============================================================================

interface WilcoxonCoreResult {
  nTotal: number;
  nEffective: number;
  wPlus: number;
  wMinus: number;
  pValue: number;
  exact: boolean;
  hodgesLehmann: number;
  ciLower: number;
  ciUpper: number;
  rankBiserialR: number;
}

function wilcoxonSignedRankCore(
  diffs: Float64Array,
  options: {
    alpha: number;
    tail: TailDirection;
    exact: 'auto' | boolean;
    continuityCorrection: boolean;
    zeroHandling: 'wilcoxon' | 'pratt';
  },
): WilcoxonCoreResult {
  const nTotal = diffs.length;
  if (nTotal === 0) {
    return {
      nTotal: 0,
      nEffective: 0,
      wPlus: NaN,
      wMinus: NaN,
      pValue: NaN,
      exact: false,
      hodgesLehmann: NaN,
      ciLower: NaN,
      ciUpper: NaN,
      rankBiserialR: NaN,
    };
  }

  // Separate zero and nonzero differences
  const nzList: number[] = [];
  let nZero = 0;
  for (let i = 0; i < nTotal; i++) {
    const d = diffs[i]!;
    if (d === 0) nZero++;
    else nzList.push(d);
  }
  const nzDiffs = Float64Array.from(nzList);
  const nr = nzDiffs.length;

  if (nr === 0) {
    return {
      nTotal,
      nEffective: 0,
      wPlus: 0,
      wMinus: 0,
      pValue: 1,
      exact: false,
      hodgesLehmann: 0,
      ciLower: 0,
      ciUpper: 0,
      rankBiserialR: 0,
    };
  }

  let wPlus = 0;
  let wMinus = 0;
  let muW: number;
  let varW: number;
  let hasTies: boolean;

  if (options.zeroHandling === 'pratt') {
    const absAll = new Float64Array(nTotal);
    for (let i = 0; i < nTotal; i++) absAll[i] = Math.abs(diffs[i]!);
    const ranked = computeRanks(absAll);
    hasTies = ranked.hasTies;

    for (let i = 0; i < nTotal; i++) {
      const d = diffs[i]!;
      if (d > 0) wPlus += ranked.ranks[i]!;
      else if (d < 0) wMinus += ranked.ranks[i]!;
    }

    // Tie correction excludes the zero tie group (accounted for by nZero term)
    const nzAbs = new Float64Array(nr);
    for (let i = 0; i < nr; i++) nzAbs[i] = Math.abs(nzDiffs[i]!);
    const nzTieSum = computeRanks(nzAbs).tieCorrectionSum;

    muW = (nTotal * (nTotal + 1) - nZero * (nZero + 1)) / 4;
    varW =
      (nTotal * (nTotal + 1) * (2 * nTotal + 1) -
        nZero * (nZero + 1) * (2 * nZero + 1)) /
        24 -
      nzTieSum / 48;
  } else {
    // Classic Wilcoxon: drop zeros before ranking
    const absNz = new Float64Array(nr);
    for (let i = 0; i < nr; i++) absNz[i] = Math.abs(nzDiffs[i]!);
    const ranked = computeRanks(absNz);
    hasTies = ranked.hasTies;

    for (let i = 0; i < nr; i++) {
      if (nzDiffs[i]! > 0) wPlus += ranked.ranks[i]!;
      else wMinus += ranked.ranks[i]!;
    }

    muW = (nr * (nr + 1)) / 4;
    varW = (nr * (nr + 1) * (2 * nr + 1)) / 24 - ranked.tieCorrectionSum / 48;
  }

  const sigmaW = Math.sqrt(Math.max(0, varW));
  const canExact =
    options.zeroHandling === 'wilcoxon' &&
    nZero === 0 &&
    !hasTies &&
    nr > 0 &&
    nr <= 25;
  const useExact =
    options.exact === true
      ? canExact
      : options.exact !== false && canExact && nr <= 20;

  let pValue: number;
  let exactPmf: Float64Array | null = null;

  if (useExact) {
    exactPmf = wilcoxonExactPmf(nr);
    const wInt = Math.round(wPlus);
    const maxW = (nr * (nr + 1)) / 2;
    if (options.tail === 'two_sided') {
      const wMin = Math.min(wInt, maxW - wInt);
      let lowerSum = 0;
      for (let w = 0; w <= wMin; w++) lowerSum += exactPmf[w]!;
      pValue = Math.min(1, 2 * lowerSum);
    } else if (options.tail === 'greater') {
      let upperSum = 0;
      for (let w = wInt; w <= maxW; w++) upperSum += exactPmf[w]!;
      pValue = Math.min(1, upperSum);
    } else {
      let lowerSum = 0;
      for (let w = 0; w <= wInt; w++) lowerSum += exactPmf[w]!;
      pValue = Math.min(1, lowerSum);
    }
  } else if (sigmaW <= 0) {
    pValue = 1;
  } else {
    const cc = options.continuityCorrection ? 0.5 : 0;
    if (options.tail === 'two_sided') {
      const z = Math.max(0, Math.abs(wPlus - muW) - cc) / sigmaW;
      pValue = Math.min(1, 2 * normalSf(z));
    } else if (options.tail === 'greater') {
      const z = (wPlus - muW - cc) / sigmaW;
      pValue = normalSf(z);
    } else {
      const z = (wPlus - muW + cc) / sigmaW;
      pValue = normalCdf(z);
    }
  }

  let hlSigmaW = sigmaW;
  if (options.zeroHandling === 'pratt') {
    // hodgesLehmannOneSample inverts on nzDiffs with muW = nr*(nr+1)/4, so sigmaW must match nzDiffs
    const nzAbsForHl = new Float64Array(nr);
    for (let i = 0; i < nr; i++) nzAbsForHl[i] = Math.abs(nzDiffs[i]!);
    const nzTieForHl = computeRanks(nzAbsForHl).tieCorrectionSum;
    const varNz = (nr * (nr + 1) * (2 * nr + 1)) / 24 - nzTieForHl / 48;
    hlSigmaW = Math.sqrt(Math.max(0, varNz));
  }

  const hl = hodgesLehmannOneSample(nzDiffs, {
    alpha: options.alpha,
    tail: options.tail,
    exactPmf,
    sigmaW: hlSigmaW,
    continuityCorrection: options.continuityCorrection,
  });

  const denomR = wPlus + wMinus;
  const rankBiserialR = denomR > 0 ? (wPlus - wMinus) / denomR : 0;

  return {
    nTotal,
    nEffective: nr,
    wPlus,
    wMinus,
    pValue,
    exact: useExact,
    hodgesLehmann: hl.estimate,
    ciLower: hl.ciLower,
    ciUpper: hl.ciUpper,
    rankBiserialR,
  };
}

/**
 * Paired Wilcoxon signed-rank test on differences d_i = b_i - a_i.
 * Statistic W = W+ (matches R's wilcox.test(b, a, paired = TRUE)$statistic).
 */
export function wilcoxonSignedRank(
  a: ArrayLike<number | null | undefined>,
  b: ArrayLike<number | null | undefined>,
  options: WilcoxonOptions = {},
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

  const diffs = new Float64Array(n);
  for (let i = 0; i < n; i++) diffs[i] = bClean[i]! - aClean[i]!;

  const core = wilcoxonSignedRankCore(diffs, {
    alpha,
    tail,
    exact: options.exact ?? 'auto',
    continuityCorrection: options.continuityCorrection ?? true,
    zeroHandling: options.zeroHandling ?? 'wilcoxon',
  });

  return {
    kind: 'two_sample_test',
    method: 'wilcoxon_signed_rank',
    alpha,
    tail,
    groupAId,
    groupAName,
    groupBId,
    groupBName,
    nA: n,
    nB: n,
    estimateA: n > 0 ? median(aClean) : NaN,
    estimateB: n > 0 ? median(bClean) : NaN,
    difference: core.hodgesLehmann,
    differenceLabel: `Hodges-Lehmann (${groupBName} - ${groupAName})`,
    ciLower: core.ciLower,
    ciUpper: core.ciUpper,
    statistic: core.wPlus,
    statisticName: 'W',
    pValue: core.pValue,
    exact: core.exact,
    significant: core.pValue < alpha,
    stars: formatSignificanceStars(core.pValue),
    effectSize: {
      rankBiserialR: core.rankBiserialR,
    },
  };
}

/**
 * One-sample Wilcoxon signed-rank test against hypothetical median mu0.
 */
export function oneSampleWilcoxon(
  values: ArrayLike<number | null | undefined>,
  hypotheticalMean: number,
  options: WilcoxonOptions & { groupId?: string; groupName?: string } = {},
): OneSampleGroupResult {
  const x = cleanFinite(values);
  const n = x.length;
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const tail = options.tail ?? 'two_sided';
  const groupId = options.groupId ?? options.groupAId ?? 'group-1';
  const groupName = options.groupName ?? options.groupAName ?? groupId;

  const diffs = new Float64Array(n);
  for (let i = 0; i < n; i++) diffs[i] = x[i]! - hypotheticalMean;

  const core = wilcoxonSignedRankCore(diffs, {
    alpha,
    tail,
    exact: options.exact ?? 'auto',
    continuityCorrection: options.continuityCorrection ?? true,
    zeroHandling: options.zeroHandling ?? 'wilcoxon',
  });

  const med = n > 0 ? median(x) : NaN;

  return {
    groupId,
    groupName,
    n,
    hypotheticalMean,
    sampleEstimate: med,
    difference: core.hodgesLehmann,
    ciLower: hypotheticalMean + core.ciLower,
    ciUpper: hypotheticalMean + core.ciUpper,
    statistic: core.wPlus,
    statisticName: 'W',
    pValue: core.pValue,
    exact: core.exact,
    effectSize: {
      rankBiserialR: core.rankBiserialR,
    },
    significant: core.pValue < alpha,
    stars: formatSignificanceStars(core.pValue),
  };
}

/**
 * Runs one-sample Wilcoxon signed-rank tests across multiple groups.
 */
export function runOneSampleWilcoxon(
  groups: readonly NamedNumericGroup[],
  hypotheticalMean: number,
  options: WilcoxonOptions = {},
): OneSampleTestResult {
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const tail = options.tail ?? 'two_sided';
  return {
    kind: 'one_sample_test',
    method: 'wilcoxon_signed_rank',
    alpha,
    tail,
    results: groups.map((g) =>
      oneSampleWilcoxon(g.values, hypotheticalMean, {
        ...options,
        alpha,
        tail,
        groupId: g.id,
        groupName: g.name,
      }),
    ),
  };
}
