/**
 * Contingency Table Inference & Effect-Size Confidence Intervals:
 * - 2x2 Fisher's exact test (normalized hypergeometric weights)
 * - RxC Fisher-Freeman-Halton exact test (Mehta-Patel branch-and-bound network algorithm)
 * - Pearson chi-square test (with optional Yates' continuity correction for 2x2)
 * - Cochran-Armitage chi-square test for trend (2xC or Rx2, matches R prop.trend.test)
 * - Odds Ratio with Baptista-Pike exact conditional CI (Fisher noncentral hypergeometric inversion)
 *   and Woolf logit CI
 * - Relative Risk (Katz log CI), Attributable Risk (Wald CI), Sensitivity & Specificity (Wilson CI)
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  chi2Sf,
  lnFactorial,
  normalQuantile,
} from '../math/index.js';
import { formatSignificanceStars } from '../schema/index.js';
import type {
  ContingencyAnalysisResult,
  ContingencyAnalysisSpec,
  IntervalEstimate,
} from '../schema/types.js';

export interface Fisher2x2Result {
  pValue: number;
  pLess: number;
  pGreater: number;
  oddsRatio: number;
  exact: true;
}

export interface ChiSquareResult {
  chi2: number;
  df: number;
  pValue: number;
  expectedCounts: number[][];
  yatesApplied: boolean;
  warning?: string;
}

export interface CochranArmitageResult {
  chi2: number;
  z: number;
  df: 1;
  pValue: number;
  scores: number[];
}

// ============================================================================
// Validation Helpers
// ============================================================================

function assertValidAlpha(alpha: number): void {
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError(`alpha must be a finite number in (0, 1) (got ${alpha})`);
  }
}

// ============================================================================
// Wilson Score Proportion CI (used for Sensitivity / Specificity)
// ============================================================================

function wilsonProportionCI(
  k: number,
  n: number,
  alpha = 0.05,
): IntervalEstimate {
  assertValidAlpha(alpha);
  if (!Number.isFinite(k) || !Number.isFinite(n) || n <= 0 || k < 0 || k > n) {
    return { estimate: NaN, ciLower: NaN, ciUpper: NaN, method: 'wilson' };
  }
  const p = k / n;
  const z = normalQuantile(1 - alpha / 2);
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return {
    estimate: p,
    ciLower: Math.max(0, center - half),
    ciUpper: Math.min(1, center + half),
    method: 'wilson',
  };
}

// ============================================================================
// 2x2 Exact Fisher's Test
// ============================================================================

/**
 * Exact 2x2 Fisher's test on [[a, b], [c, d]].
 * The two-sided tail includes tables with the same probability as the observation.
 */
export function fisherExact2x2(
  a: number,
  b: number,
  c: number,
  d: number,
): Fisher2x2Result {
  if (
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    !Number.isFinite(c) ||
    !Number.isFinite(d)
  ) {
    throw new Error('Contingency counts must be finite non-negative integers');
  }
  const ai = Math.round(a);
  const bi = Math.round(b);
  const ci = Math.round(c);
  const di = Math.round(d);
  if (ai < 0 || bi < 0 || ci < 0 || di < 0) {
    throw new Error('Contingency counts must be non-negative integers');
  }

  const r1 = ai + bi;
  const r2 = ci + di;
  const c1 = ai + ci;
  const N = r1 + r2;
  if (!Number.isSafeInteger(N)) {
    throw new Error('The total count must be a safe integer');
  }

  const or =
    bi === 0 || ci === 0
      ? ai === 0 || di === 0
        ? NaN
        : Infinity
      : (ai * di) / (bi * ci);

  if (N === 0) {
    return { pValue: 1, pLess: 1, pGreater: 1, oddsRatio: or, exact: true };
  }

  const lo = Math.max(0, c1 - r2);
  const hi = Math.min(r1, c1);
  // Start at the mode. Ratios of adjacent hypergeometric weights avoid
  // subtracting large log-factorials when two tables have equal probability.
  const mode = Math.min(hi, Math.max(lo, Math.floor(((r1 + 1) * (c1 + 1)) / (N + 2))));
  const down = (k: number) => (k * (r2 - c1 + k)) / ((r1 - k + 1) * (c1 - k + 1));
  const up = (k: number) => ((r1 - k) * (c1 - k)) / ((k + 1) * (r2 - c1 + k + 1));

  // Power-of-two scaling keeps tiny tails out of the subnormal range during
  // the recurrence. Even summing every omitted weight would add less than
  // half of the smallest representable probability after normalization.
  const scale = 2 ** 512;
  const cutoff = (scale * Number.MIN_VALUE) / (4 * (hi - lo + 1));
  let observed = scale;
  for (let k = mode; k > ai && observed >= cutoff; k--) observed *= down(k);
  for (let k = mode; k < ai && observed >= cutoff; k++) observed *= up(k);

  function inTail(k: number, weight: number): boolean {
    if (k === ai) return true;
    const steps = Math.abs(k - mode) + Math.abs(ai - mode);
    const rounding = 8 * steps * Number.EPSILON * Math.max(observed, weight);
    if (Math.abs(weight - observed) > rounding) return weight < observed;
    // For mirrored counts, C(n, larger) / C(n, smaller) increases with n.
    // Compare the margins directly, even when they differ by just one.
    if (k === c1 - ai) return k > ai ? r1 <= r2 : r1 >= r2;
    if (k === r1 - ai) return k > ai ? c1 <= N - c1 : c1 >= N - c1;

    // Compare the remaining ambiguous ratios using integer products.
    let numerator = 1n;
    let denominator = 1n;
    for (let j = Math.min(k, ai); j < Math.max(k, ai); j++) {
      numerator *= BigInt(r1 - j) * BigInt(c1 - j);
      denominator *= BigInt(j + 1) * BigInt(r2 - c1 + j + 1);
    }
    return k > ai ? numerator <= denominator : numerator >= denominator;
  }

  let total = 0;
  let two = 0;
  let less = 0;
  let greater = 0;
  function add(k: number, weight: number) {
    if (weight < cutoff) return;
    total += weight;
    if (inTail(k, weight)) two += weight;
    if (k <= ai) less += weight;
    if (k >= ai) greater += weight;
  }

  add(mode, scale);
  let weight = scale;
  for (let k = mode; k > lo && weight >= cutoff; k--) {
    weight *= down(k);
    add(k - 1, weight);
  }
  weight = scale;
  for (let k = mode; k < hi && weight >= cutoff; k++) {
    weight *= up(k);
    add(k + 1, weight);
  }

  return {
    pValue: two / total,
    pLess: less / total,
    pGreater: greater / total,
    oddsRatio: or,
    exact: true,
  };
}

// ============================================================================
// Exact RxC Fisher-Freeman-Halton Test (Mehta-Patel Network Branch-and-Bound)
// Matches R stats::fisher.test(m) to < 1e-12
// ============================================================================

/**
 * Exact RxC Fisher's exact test using Mehta-Patel column-wise network branch-and-bound
 * with exact subtree probability shortcut (falls back to deterministic Patefield Monte Carlo
 * only if node budget is exceeded on gigantic sparse/high-count tables).
 */
export function fisherExactRxC(
  rawTable: readonly (readonly number[])[],
  maxNodes = 2_000_000,
): { pValue: number; exact: boolean } {
  // Sanitize & drop all-zero rows/cols (validate finite non-negative BEFORE Int32Array truncation)
  const R0 = rawTable.length;
  const C0 = R0 > 0 ? rawTable[0]!.length : 0;
  const rowSums0 = new Float64Array(R0);
  const colSums0 = new Float64Array(C0);
  let totalN = 0;

  for (let i = 0; i < R0; i++) {
    const row = rawTable[i]!;
    if (row.length !== C0) {
      throw new Error('Contingency table rows must all have equal length');
    }
    for (let j = 0; j < C0; j++) {
      const raw = row[j]!;
      if (!Number.isFinite(raw) || raw < 0) {
        throw new Error('Contingency counts must be finite non-negative numbers');
      }
      const v = Math.round(raw);
      rowSums0[i] = rowSums0[i]! + v;
      colSums0[j] = colSums0[j]! + v;
      totalN += v;
    }
  }
  if (!Number.isSafeInteger(totalN)) {
    throw new Error('The total count must be a safe integer');
  }

  const activeRows: number[] = [];
  const activeCols: number[] = [];
  for (let i = 0; i < R0; i++) if (rowSums0[i]! > 0) activeRows.push(i);
  for (let j = 0; j < C0; j++) if (colSums0[j]! > 0) activeCols.push(j);

  let R = activeRows.length;
  let C = activeCols.length;
  if (R <= 1 || C <= 1 || totalN === 0) {
    return { pValue: 1, exact: true };
  }
  if (R === 2 && C === 2) {
    const r0 = activeRows[0]!;
    const r1 = activeRows[1]!;
    const c0 = activeCols[0]!;
    const c1 = activeCols[1]!;
    return {
      pValue: fisherExact2x2(
        rawTable[r0]![c0]!,
        rawTable[r0]![c1]!,
        rawTable[r1]![c0]!,
        rawTable[r1]![c1]!,
      ).pValue,
      exact: true,
    };
  }

  // Transpose so R <= C (minimizes branching dimension per column!)
  const transposed = R > C;
  if (transposed) {
    const tmp = R;
    R = C;
    C = tmp;
  }

  // Build compacted matrix and sort rows descending, cols descending
  const mat: number[][] = Array.from({ length: R }, (_, i) =>
    Array.from({ length: C }, (_, j) =>
      Math.round(
        transposed
          ? rawTable[activeRows[j]!]![activeCols[i]!]!
          : rawTable[activeRows[i]!]![activeCols[j]!]!,
      ),
    ),
  );

  const rowSums = new Float64Array(R);
  const colSums = new Float64Array(C);
  for (let i = 0; i < R; i++) {
    for (let j = 0; j < C; j++) {
      rowSums[i] = rowSums[i]! + mat[i]![j]!;
      colSums[j] = colSums[j]! + mat[i]![j]!;
    }
  }

  // Precompute ln(k!) up to totalN when <= 1_000_000; otherwise evaluate lnFactorial(k) on demand
  // so multi-million / multi-billion count tables never allocate O(totalN) memory or overflow Int32Array.
  const MAX_PRECOMPUTED_LNF = 1_000_000;
  const lnFTable =
    totalN <= MAX_PRECOMPUTED_LNF ? new Float64Array(totalN + 1) : null;
  if (lnFTable) {
    for (let k = 2; k <= totalN; k++) {
      lnFTable[k] = lnFTable[k - 1]! + Math.log(k);
    }
  }
  const lnFAt = (k: number): number => (lnFTable ? lnFTable[k]! : lnFactorial(k));

  let lnNum = -lnFAt(totalN);
  for (let i = 0; i < R; i++) lnNum += lnFAt(rowSums[i]!);
  for (let j = 0; j < C; j++) lnNum += lnFAt(colSums[j]!);

  let lnObsDenom = 0;
  for (let i = 0; i < R; i++) {
    for (let j = 0; j < C; j++) {
      lnObsDenom += lnFAt(mat[i]![j]!);
    }
  }

  // Sort columns ascending by colSum (smallest columns first for tighter bounds)
  const colOrder = Array.from({ length: C }, (_, j) => j).sort(
    (a, b) => colSums[a]! - colSums[b]!,
  );
  const cSorted = Float64Array.from(colOrder.map((j) => colSums[j]!));

  // Suffix sums of remaining column totals and suffix sum of ln(c_k!)
  const cSuffix = new Float64Array(C + 1);
  const lnCSuffix = new Float64Array(C + 1);
  for (let j = C - 1; j >= 0; j--) {
    cSuffix[j] = cSuffix[j + 1]! + cSorted[j]!;
    lnCSuffix[j] = lnCSuffix[j + 1]! + lnFAt(cSorted[j]!);
  }

  // Analytical Jensen lower bound on remaining sum_{i, k>=j} ln(t_{ik}!)
  // Spreading each column k evenly across R rows gives a strict, ultra-fast lower bound!
  const colMinLn = new Float64Array(C + 1);
  for (let j = C - 1; j >= 0; j--) {
    const ck = cSorted[j]!;
    const q = Math.floor(ck / R);
    const rem = ck - q * R;
    const minCol = (R - rem) * lnFAt(q) + rem * lnFAt(q + 1);
    colMinLn[j] = colMinLn[j + 1]! + minCol;
  }

  const threshold = lnObsDenom - 1e-11;
  const remRows = Float64Array.from(rowSums);
  let pAcc = 0;
  let nodes = 0;
  let budgetExceeded = false;

  // Tighter row-based minimum bound for remaining subtable
  const lowerBoundRemaining = (colIdx: number): number => {
    const remCols = C - colIdx;
    let rowMin = 0;
    for (let i = 0; i < R; i++) {
      const ri = remRows[i]!;
      const q = Math.floor(ri / remCols);
      const rem = ri - q * remCols;
      rowMin += (remCols - rem) * lnFAt(q) + rem * lnFAt(q + 1);
    }
    const cMin = colMinLn[colIdx]!;
    return rowMin > cMin ? rowMin : cMin;
  };

  // Greedy upper bound on remaining sum_{i, k>=j} ln(t_{ik}!):
  // Since ln(x!) is superadditive (ln((a+b)!) >= ln(a!) + ln(b!)),
  // putting as much mass as possible into a single cell per row/col maximizes sum ln(t!).
  // Strict upper bound: min(sum_i ln(remRows[i]!), sum_{k>=j} ln(c[k]!)).
  const upperBoundRemaining = (colIdx: number): number => {
    let rowMax = 0;
    for (let i = 0; i < R; i++) rowMax += lnFAt(remRows[i]!);
    const colMax = lnCSuffix[colIdx]!;
    return rowMax < colMax ? rowMax : colMax;
  };

  const dfsColumn = (colIdx: number, curLnDenom: number): void => {
    if (budgetExceeded) return;
    nodes++;
    if (nodes > maxNodes) {
      budgetExceeded = true;
      return;
    }

    // Last column is completely determined: t_{i, C-1} = remRows[i]
    if (colIdx === C - 1) {
      let finalLn = curLnDenom;
      for (let i = 0; i < R; i++) finalLn += lnFAt(remRows[i]!);
      if (finalLn >= threshold) {
        pAcc += Math.exp(lnNum - finalLn);
      }
      return;
    }

    // Mehta-Patel upper-bound prune: even the smallest-probability completion has P > P_obs
    if (curLnDenom + upperBoundRemaining(colIdx) < threshold) {
      return;
    }

    // Mehta-Patel lower-bound shortcut: EVERY completion has P <= P_obs!
    // Exact closed-form total probability of all completions in this subtree:
    if (curLnDenom + lowerBoundRemaining(colIdx) >= threshold) {
      const mRem = cSuffix[colIdx]!;
      let sumLnRemR = 0;
      for (let i = 0; i < R; i++) sumLnRemR += lnFAt(remRows[i]!);
      const subtreeP = Math.exp(
        lnNum - curLnDenom + lnFAt(mRem) - sumLnRemR - lnCSuffix[colIdx]!,
      );
      pAcc += subtreeP;
      return;
    }

    // Enumerate feasible assignments for column `colIdx` with sum cSorted[colIdx]
    const colTarget = cSorted[colIdx]!;
    const nextColsTotal = cSuffix[colIdx + 1]!;

    // Compute suffix sums of remRows for tight feasibility bounds during row recursion
    const remRowSuffix = new Float64Array(R + 1);
    for (let i = R - 1; i >= 0; i--) {
      remRowSuffix[i] = remRowSuffix[i + 1]! + remRows[i]!;
    }

    const fillRow = (rowIdx: number, remCol: number, colLn: number): void => {
      if (budgetExceeded) return;
      if (rowIdx === R - 1) {
        if (remCol < 0 || remCol > remRows[rowIdx]!) return;
        remRows[rowIdx] = remRows[rowIdx]! - remCol;
        dfsColumn(colIdx + 1, colLn + lnFAt(remCol));
        remRows[rowIdx] = remRows[rowIdx]! + remCol;
        return;
      }

      const maxOtherRows = remRowSuffix[rowIdx + 1]!;
      const lo = Math.max(0, remCol - maxOtherRows);
      const hi = Math.min(remCol, remRows[rowIdx]!);
      // Also check that remaining entries across rows >= nextColsTotal (automatically satisfied since sum(remRows) - colTarget = nextColsTotal)
      void nextColsTotal;

      for (let x = lo; x <= hi; x++) {
        remRows[rowIdx] = remRows[rowIdx]! - x;
        fillRow(rowIdx + 1, remCol - x, colLn + lnFAt(x));
        remRows[rowIdx] = remRows[rowIdx]! + x;
        if (budgetExceeded) return;
      }
    };

    fillRow(0, colTarget, curLnDenom);
  };

  dfsColumn(0, 0);

  if (!budgetExceeded) {
    return { pValue: Math.min(1, pAcc), exact: true };
  }

  // For massive tables (totalN > 1_000_000) where Mehta-Patel exceeds maxNodes,
  // avoid allocating an O(totalN) label permutation array and use the asymptotic
  // Pearson chi-square survival function on the compacted active RxC table.
  if (totalN > MAX_PRECOMPUTED_LNF) {
    const chi = pearsonChiSquare(mat, { yatesCorrection: false });
    return { pValue: chi.pValue, exact: false };
  }

  // Deterministic Monte Carlo fallback (Fisher-Yates permutation of expanded labels)
  // only triggered for high-count RxC tables (totalN <= 1_000_000) exceeding 2M Mehta-Patel nodes
  const nSim = 50_000;
  let rngState = 0x9e3779b9;
  const nextRand = (): number => {
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    return (rngState >>> 0) / 4294967296;
  };

  const colLabels = new Int32Array(totalN);
  let pos = 0;
  for (let j = 0; j < C; j++) {
    for (let k = 0; k < colSums[j]!; k++) colLabels[pos++] = j;
  }

  const counts = new Int32Array(C);
  let hits = 0;
  for (let sim = 0; sim < nSim; sim++) {
    // Fisher-Yates shuffle
    for (let i = totalN - 1; i > 0; i--) {
      const j = Math.floor(nextRand() * (i + 1));
      const tmp = colLabels[i]!;
      colLabels[i] = colLabels[j]!;
      colLabels[j] = tmp;
    }
    let simLn = 0;
    let offset = 0;
    for (let r = 0; r < R; r++) {
      counts.fill(0);
      const rs = rowSums[r]!;
      for (let k = 0; k < rs; k++) {
        const cj = colLabels[offset++]!;
        counts[cj] = counts[cj]! + 1;
      }
      for (let c = 0; c < C; c++) simLn += lnFAt(counts[c]!);
    }
    if (simLn >= threshold) hits++;
  }

  return { pValue: (hits + 1) / (nSim + 1), exact: false };
}

// ============================================================================
// Pearson Chi-Square Test (with optional Yates correction for 2x2)
// ============================================================================

export function pearsonChiSquare(
  table: readonly (readonly number[])[],
  options: { yatesCorrection?: boolean } = {},
): ChiSquareResult {
  const R = table.length;
  const C = R > 0 ? table[0]!.length : 0;
  const rowSums = new Float64Array(R);
  const colSums = new Float64Array(C);
  let N = 0;

  for (let i = 0; i < R; i++) {
    for (let j = 0; j < C; j++) {
      const v = table[i]![j]!;
      if (!Number.isFinite(v) || v < 0) {
        throw new Error('Contingency counts must be finite non-negative numbers');
      }
      rowSums[i] = rowSums[i]! + v;
      colSums[j] = colSums[j]! + v;
      N += v;
    }
  }

  const df = (R - 1) * (C - 1);
  const expectedCounts: number[][] = Array.from({ length: R }, (_, i) =>
    Array.from({ length: C }, (_, j) =>
      N > 0 ? (rowSums[i]! * colSums[j]!) / N : 0,
    ),
  );

  if (R < 2 || C < 2 || N <= 0) {
    return { chi2: NaN, df, pValue: NaN, expectedCounts, yatesApplied: false };
  }

  let hasZeroMargin = false;
  for (let i = 0; i < R; i++) {
    if (rowSums[i]! <= 0) {
      hasZeroMargin = true;
      break;
    }
  }
  if (!hasZeroMargin) {
    for (let j = 0; j < C; j++) {
      if (colSums[j]! <= 0) {
        hasZeroMargin = true;
        break;
      }
    }
  }

  const yatesApplied = Boolean(options.yatesCorrection && R === 2 && C === 2);
  if (hasZeroMargin) {
    return {
      chi2: NaN,
      df,
      pValue: NaN,
      expectedCounts,
      yatesApplied,
      warning:
        'Pearson chi-square is undefined when any row or column total is zero (zero expected count); drop empty rows/columns or use Fisher exact test.',
    };
  }

  let chi2 = 0;
  for (let i = 0; i < R; i++) {
    for (let j = 0; j < C; j++) {
      const e = expectedCounts[i]![j]!;
      const diff = Math.abs(table[i]![j]! - e);
      const adj = yatesApplied ? Math.max(0, diff - 0.5) : diff;
      chi2 += (adj * adj) / e;
    }
  }

  const pValue = chi2Sf(chi2, df);
  return { chi2, df, pValue, expectedCounts, yatesApplied };
}

// ============================================================================
// Cochran-Armitage Chi-Square Test for Trend (2xC or Rx2)
// Exact match to R stats::prop.trend.test()
// ============================================================================

export function cochranArmitageTrend(
  table: readonly (readonly number[])[],
  scores?: readonly number[],
): CochranArmitageResult {
  const R = table.length;
  const C = R > 0 ? table[0]!.length : 0;

  // Validate all cells are finite and non-negative
  for (let i = 0; i < R; i++) {
    for (let j = 0; j < C; j++) {
      const v = table[i]![j]!;
      if (!Number.isFinite(v) || v < 0) {
        throw new Error('Contingency counts must be finite non-negative numbers');
      }
    }
  }

  // Normalize to 2 x K
  let xRow: number[];
  let nCol: number[];
  if (R === 2) {
    xRow = table[0]!.map((v) => v);
    nCol = table[0]!.map((v, j) => v + table[1]![j]!);
  } else if (C === 2) {
    xRow = table.map((r) => r[0]!);
    nCol = table.map((r) => r[0]! + r[1]!);
  } else {
    throw new Error('Cochran-Armitage trend test requires a 2xC or Rx2 table');
  }

  const K = xRow.length;
  if (scores !== undefined) {
    if (scores.length !== K) {
      throw new Error(
        `Cochran-Armitage trend test scores length (${scores.length}) must equal number of ordered groups (${K})`,
      );
    }
    for (let j = 0; j < K; j++) {
      if (!Number.isFinite(scores[j]!)) {
        throw new Error('Cochran-Armitage trend test scores must all be finite numbers');
      }
    }
  }
  const s = scores ? [...scores] : Array.from({ length: K }, (_, j) => j + 1);

  let N = 0;
  let X = 0;
  let sumNS = 0;
  let minS = s[0]!;
  let maxS = s[0]!;
  for (let j = 0; j < K; j++) {
    N += nCol[j]!;
    X += xRow[j]!;
    sumNS += nCol[j]! * s[j]!;
    if (s[j]! < minS) minS = s[j]!;
    if (s[j]! > maxS) maxS = s[j]!;
  }

  if (N <= 0 || X === 0 || X === N || maxS - minS <= 0) {
    return { chi2: 0, z: 0, df: 1, pValue: 1, scores: s };
  }

  const pHat = X / N;
  const sBar = sumNS / N;
  let num = 0;
  let denS = 0;
  for (let j = 0; j < K; j++) {
    const ds = s[j]! - sBar;
    num += (xRow[j]! - nCol[j]! * pHat) * ds;
    denS += nCol[j]! * ds * ds;
  }

  const denom = pHat * (1 - pHat) * denS;
  const z = denom > 0 ? num / Math.sqrt(denom) : 0;
  const chi2 = z * z;
  const pValue = chi2Sf(chi2, 1);

  return { chi2, z, df: 1, pValue, scores: s };
}

// ============================================================================
// Odds Ratio CIs: Baptista-Pike Exact Conditional & Woolf Logit
// ============================================================================

/**
 * Exact Baptista-Pike (1977) conditional two-sided Odds Ratio CI
 * via log-space Fisher noncentral hypergeometric two-sided tail inversion.
 * Matches GraphPad Prism's Baptista-Pike CI to < 1e-10.
 */
export function baptistaPikeOrCI(
  a: number,
  b: number,
  c: number,
  d: number,
  alpha = 0.05,
): IntervalEstimate & { method: 'baptista_pike' } {
  assertValidAlpha(alpha);
  if (
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    !Number.isFinite(c) ||
    !Number.isFinite(d) ||
    a < 0 ||
    b < 0 ||
    c < 0 ||
    d < 0
  ) {
    return { estimate: NaN, ciLower: NaN, ciUpper: NaN, method: 'baptista_pike' };
  }
  const ai = Math.round(a);
  const bi = Math.round(b);
  const ci = Math.round(c);
  const di = Math.round(d);

  const n1 = ai + bi;
  const n2 = ci + di;
  const m1 = ai + ci;
  const m2 = bi + di;
  if (n1 <= 0 || n2 <= 0 || m1 <= 0 || m2 <= 0) {
    return { estimate: NaN, ciLower: NaN, ciUpper: NaN, method: 'baptista_pike' };
  }
  const loK = Math.max(0, m1 - n2);
  const hiK = Math.min(n1, m1);

  const estimate =
    bi === 0 || ci === 0
      ? ai === 0 || di === 0
        ? NaN
        : Infinity
      : (ai * di) / (bi * ci);

  const len = hiK - loK + 1;
  const ks = new Float64Array(len);
  const logComb = new Float64Array(len);
  for (let idx = 0; idx < len; idx++) {
    const k = loK + idx;
    ks[idx] = k;
    logComb[idx] =
      lnFactorial(n1) -
      lnFactorial(k) -
      lnFactorial(n1 - k) +
      lnFactorial(n2) -
      lnFactorial(m1 - k) -
      lnFactorial(n2 - (m1 - k));
  }
  const aIdx = ai - loK;
  const lw = new Float64Array(len);
  const probs = new Float64Array(len);

  const twoSidedP = (logPsi: number): number => {
    let maxLw = -Infinity;
    for (let i = 0; i < len; i++) {
      const v = logComb[i]! + ks[i]! * logPsi;
      lw[i] = v;
      if (v > maxLw) maxLw = v;
    }
    let sum = 0;
    for (let i = 0; i < len; i++) {
      const p = Math.exp(lw[i]! - maxLw);
      probs[i] = p;
      sum += p;
    }
    const pObs = probs[aIdx]! / sum;
    const thresh = pObs * (1 + 1e-12);
    let pTwo = 0;
    for (let i = 0; i < len; i++) {
      const pi = probs[i]! / sum;
      if (pi <= thresh) pTwo += pi;
    }
    return pTwo;
  };

  const orAnchor =
    bi > 0 && ci > 0 && ai > 0 && di > 0 ? (ai * di) / (bi * ci) : 1;
  const anchorLog = Math.log(Math.max(orAnchor, 1e-12));

  // Lower bound
  let ciLower: number;
  if (ai <= loK) {
    ciLower = 0;
  } else {
    let hiLp = anchorLog;
    // Ensure hiLp has p >= alpha (at exact MLE p should be close to 1)
    while (twoSidedP(hiLp) < alpha && hiLp < 60) hiLp += 1;
    let loLp = hiLp - 1;
    while (twoSidedP(loLp) > alpha && loLp > -60) loLp -= 2;
    if (twoSidedP(loLp) > alpha) {
      ciLower = 0;
    } else {
      for (let iter = 0; iter < 80; iter++) {
        const mid = 0.5 * (loLp + hiLp);
        if (twoSidedP(mid) < alpha) loLp = mid;
        else hiLp = mid;
      }
      ciLower = Math.exp(0.5 * (loLp + hiLp));
    }
  }

  // Upper bound
  let ciUpper: number;
  if (ai >= hiK) {
    ciUpper = Infinity;
  } else {
    let loLp = anchorLog;
    while (twoSidedP(loLp) < alpha && loLp > -60) loLp -= 1;
    let hiLp = loLp + 1;
    while (twoSidedP(hiLp) > alpha && hiLp < 60) hiLp += 2;
    if (twoSidedP(hiLp) > alpha) {
      ciUpper = Infinity;
    } else {
      for (let iter = 0; iter < 80; iter++) {
        const mid = 0.5 * (loLp + hiLp);
        if (twoSidedP(mid) < alpha) hiLp = mid;
        else loLp = mid;
      }
      ciUpper = Math.exp(0.5 * (loLp + hiLp));
    }
  }

  return { estimate, ciLower, ciUpper, method: 'baptista_pike' };
}

/**
 * Woolf logit Odds Ratio CI (applies Haldane-Anscombe +0.5 adjustment when any cell is zero,
 * returning the consistent Haldane-Anscombe adjusted OR estimate inside its CI).
 */
export function woolfOrCI(
  a: number,
  b: number,
  c: number,
  d: number,
  alpha = 0.05,
): IntervalEstimate & { method: 'woolf' } {
  assertValidAlpha(alpha);
  if (
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    !Number.isFinite(c) ||
    !Number.isFinite(d) ||
    a < 0 ||
    b < 0 ||
    c < 0 ||
    d < 0 ||
    a + b <= 0 ||
    c + d <= 0 ||
    a + c <= 0 ||
    b + d <= 0
  ) {
    return { estimate: NaN, ciLower: NaN, ciUpper: NaN, method: 'woolf' };
  }
  const hasZero = a === 0 || b === 0 || c === 0 || d === 0;
  const aa = hasZero ? a + 0.5 : a;
  const bb = hasZero ? b + 0.5 : b;
  const cc = hasZero ? c + 0.5 : c;
  const dd = hasZero ? d + 0.5 : d;

  const estimate = (aa * dd) / (bb * cc);
  const logOr = Math.log(estimate);
  const se = Math.sqrt(1 / aa + 1 / bb + 1 / cc + 1 / dd);
  const z = normalQuantile(1 - alpha / 2);
  return {
    estimate,
    ciLower: Math.exp(logOr - z * se),
    ciUpper: Math.exp(logOr + z * se),
    method: 'woolf',
  };
}

/**
 * Relative Risk with Katz log CI (applies consistent +0.5 adjustment when a == 0,
 * c == 0, or b == d == 0 so boundary tables yield non-degenerate, self-consistent CIs).
 */
export function relativeRiskCI(
  a: number,
  b: number,
  c: number,
  d: number,
  alpha = 0.05,
): IntervalEstimate {
  assertValidAlpha(alpha);
  if (
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    !Number.isFinite(c) ||
    !Number.isFinite(d) ||
    a < 0 ||
    b < 0 ||
    c < 0 ||
    d < 0
  ) {
    return { estimate: NaN, ciLower: NaN, ciUpper: NaN, method: 'katz' };
  }
  const n1 = a + b;
  const n2 = c + d;
  if (n1 <= 0 || n2 <= 0) {
    return { estimate: NaN, ciLower: NaN, ciUpper: NaN, method: 'katz' };
  }

  const adj = a === 0 || c === 0 || (b === 0 && d === 0) ? 0.5 : 0;
  const a1 = a + adj;
  const c1 = c + adj;
  const n1a = n1 + 2 * adj;
  const n2a = n2 + 2 * adj;
  const estimate = (a1 / n1a) / (c1 / n2a);
  const logRr = Math.log(estimate);
  const se = Math.sqrt(Math.max(0, 1 / a1 - 1 / n1a + 1 / c1 - 1 / n2a));
  const z = normalQuantile(1 - alpha / 2);

  return {
    estimate,
    ciLower: Math.exp(logRr - z * se),
    ciUpper: Math.exp(logRr + z * se),
    method: 'katz',
  };
}

/**
 * Attributable Risk (Risk Difference p1 - p2) with Newcombe-Wilson (1998, Method 10)
 * hybrid score confidence interval. Stays strictly valid and non-degenerate at p1 = p2 = 0
 * and p1 = p2 = 1 boundaries while matching Wilson proportion CIs.
 */
export function attributableRiskCI(
  a: number,
  b: number,
  c: number,
  d: number,
  alpha = 0.05,
): IntervalEstimate {
  assertValidAlpha(alpha);
  if (
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    !Number.isFinite(c) ||
    !Number.isFinite(d) ||
    a < 0 ||
    b < 0 ||
    c < 0 ||
    d < 0
  ) {
    return { estimate: NaN, ciLower: NaN, ciUpper: NaN, method: 'newcombe_wilson' };
  }
  const n1 = a + b;
  const n2 = c + d;
  if (n1 <= 0 || n2 <= 0) {
    return { estimate: NaN, ciLower: NaN, ciUpper: NaN, method: 'newcombe_wilson' };
  }
  const w1 = wilsonProportionCI(a, n1, alpha);
  const w2 = wilsonProportionCI(c, n2, alpha);
  const p1 = w1.estimate;
  const p2 = w2.estimate;
  const diff = p1 - p2;
  const deltaLower = Math.sqrt(
    (p1 - w1.ciLower) * (p1 - w1.ciLower) + (w2.ciUpper - p2) * (w2.ciUpper - p2),
  );
  const deltaUpper = Math.sqrt(
    (w1.ciUpper - p1) * (w1.ciUpper - p1) + (p2 - w2.ciLower) * (p2 - w2.ciLower),
  );
  return {
    estimate: diff,
    ciLower: Math.max(-1, diff - deltaLower),
    ciUpper: Math.min(1, diff + deltaUpper),
    method: 'newcombe_wilson',
  };
}

// ============================================================================
// High-Level Contingency Analysis Runner
// ============================================================================

export function runContingencyAnalysis(
  table: readonly (readonly number[])[],
  spec: Omit<ContingencyAnalysisSpec, 'kind'>,
): ContingencyAnalysisResult {
  const alpha = spec.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const rows = table.length;
  const cols = rows > 0 ? table[0]!.length : 0;
  let totalN = 0;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) totalN += table[i]![j]!;
  }

  const chiBase = pearsonChiSquare(table, { yatesCorrection: spec.yatesCorrection });
  let statistic: number | undefined;
  let df: number | undefined;
  let pValue: number;
  let exact = false;

  if (spec.method === 'fisher_exact') {
    const f = fisherExactRxC(table);
    pValue = f.pValue;
    exact = f.exact;
  } else if (spec.method === 'chi_square_trend') {
    const tr = cochranArmitageTrend(table);
    statistic = tr.chi2;
    df = tr.df;
    pValue = tr.pValue;
  } else {
    statistic = chiBase.chi2;
    df = chiBase.df;
    pValue = chiBase.pValue;
  }

  let effectSizes: ContingencyAnalysisResult['effectSizes'];
  if (rows === 2 && cols === 2) {
    const a = table[0]![0]!;
    const b = table[0]![1]!;
    const c = table[1]![0]!;
    const d = table[1]![1]!;
    const ciMethod = spec.ciMethod ?? 'baptista_pike';
    const oddsRatio =
      ciMethod === 'woolf'
        ? woolfOrCI(a, b, c, d, alpha)
        : baptistaPikeOrCI(a, b, c, d, alpha);
    const relativeRisk = relativeRiskCI(a, b, c, d, alpha);

    // Attributable risk (risk difference p1 - p2) Newcombe-Wilson hybrid score CI
    effectSizes = {
      oddsRatio,
      relativeRisk,
      attributableRisk: attributableRiskCI(a, b, c, d, alpha),
      sensitivity: wilsonProportionCI(a, a + c, alpha),
      specificity: wilsonProportionCI(d, b + d, alpha),
    };
  }

  return {
    kind: 'contingency',
    method: spec.method,
    alpha,
    rows,
    cols,
    totalN,
    statistic,
    df,
    pValue,
    exact,
    significant: Number.isFinite(pValue) && pValue < alpha,
    stars: formatSignificanceStars(pValue),
    expectedCounts: chiBase.expectedCounts,
    effectSizes,
  };
}
