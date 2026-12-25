/**
 * Complete 1-Way and 2-Way ANOVA Suite (Parametric, Robust, Nonparametric & Repeated Measures):
 * - 1-Way Ordinary ANOVA (eta^2, partial eta^2, omega^2)
 * - Welch's 1-Way ANOVA (unequal variances)
 * - Brown-Forsythe 1-Way ANOVA (F*)
 * - Kruskal-Wallis H test (tie-corrected, epsilon^2)
 * - Friedman chi_r^2 test (tie-corrected, Kendall's W)
 * - 1-Way Repeated-Measures ANOVA with exact Geisser-Greenhouse & Huynh-Feldt epsilon
 * - 2-Way Ordinary ANOVA with exact Type III Sums of Squares via sum-to-zero QR contrast projection
 *   (matches GraphPad Prism & R car::Anova(..., type = 3) even on unbalanced designs)
 * - 2-Way Repeated-Measures ANOVA (rm_row, rm_column mixed split-plot, and rm_both doubly RM)
 *   with exact multivariate contrast-projection Type III SS and exact GG/HF sphericity corrections
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  type Matrix,
  chi2Sf,
  fSf,
  invertMatrix,
  matFrom2D,
  matMul,
  matMulABt,
  matMulAtB,
  matTrace,
  matZeros,
  qrSolveLeastSquares,
  welfordMeanM2,
} from '../math/index.js';
import { formatSignificanceStars } from '../schema/index.js';
import type {
  AnovaTableRow,
  DescriptiveSummary,
  OneWayAnovaResult,
  PostHocFamily,
  PostHocResult,
  PostHocSpec,
  SphericityCorrection,
  TwoWayAnovaEffect,
  TwoWayAnovaResult,
} from '../schema/types.js';
import {
  cleanFinite,
  computeDescriptive,
  computeRanks,
  type NamedNumericGroup,
} from './descriptive.js';
import {
  dunnFriedmanTest,
  dunnTest,
  runPostHoc,
  type GroupStatsInput,
} from './posthoc.js';

export interface OneWayAnovaOptions {
  alpha?: number;
  postHoc?: PostHocSpec;
}

export interface RmOneWayAnovaOptions {
  alpha?: number;
  sphericityCorrection?: SphericityCorrection;
  conditionIds?: readonly string[];
  conditionNames?: readonly string[];
  postHoc?: PostHocSpec;
}

export interface OneWayRmDetailedResult extends OneWayAnovaResult {
  uncorrectedPValue: number;
  ggPValue: number;
  hfPValue: number;
}

export interface TwoWayObservation {
  y: number;
  row: string;
  col: string;
}

export interface TwoWayAnovaOptions {
  alpha?: number;
  rowFactorName?: string;
  colFactorName?: string;
  rowLevels?: readonly string[];
  colLevels?: readonly string[];
  postHoc?: PostHocSpec;
}

export interface TwoWayAnovaDetailedResult extends TwoWayAnovaResult {
  /** True when missing cells or collinear factors make the full 2-way design rank-deficient. */
  rankDeficient?: boolean;
  /** Count of empty (n = 0) row x column cells in the design. */
  missingCells?: number;
  /** Number of aliased model parameters (nA * nB - rank). */
  aliasedParameters?: number;
  /** Structured diagnostic warnings (e.g. rank-deficiency / Type II fallback). */
  warnings?: string[];
}

/**
 * Computes shifted group mean (relative to global anchor) and compensated sum of squared
 * deviations M2 (shifted by the group's own first value) to prevent 2^53 overflow and
 * catastrophic cancellation on high-offset datasets (e.g. NIST StRD SmLs07-09).
 */
function shiftedGroupMeanM2(
  values: ArrayLike<number>,
  globalAnchor: number,
): { n: number; meanShift: number; m2: number } {
  const n = values.length;
  if (n === 0) return { n: 0, meanShift: NaN, m2: 0 };
  const g0 = values[0]!;
  let localSum = 0;
  for (let i = 0; i < n; i++) {
    localSum += values[i]! - g0;
  }
  const localMean = localSum / n;
  let m2 = 0;
  let comp = 0;
  for (let i = 0; i < n; i++) {
    const d = (values[i]! - g0) - localMean;
    m2 += d * d;
    comp += d;
  }
  m2 = Math.max(0, m2 - (comp * comp) / n);
  const meanShift = (g0 - globalAnchor) + localMean;
  return { n, meanShift, m2 };
}

// ============================================================================
// Orthonormal Helmert Contrast Matrix & Exact Sphericity (GG / HF)
// ============================================================================

/**
 * Constructs an orthonormal (k - 1) x k Helmert contrast matrix C (C * C^T = I_{k-1}, C * 1 = 0).
 */
export function orthonormalHelmertMatrix(k: number): Matrix {
  if (k < 2) return matZeros(0, k);
  const rows = k - 1;
  const C = matZeros(rows, k);
  for (let i = 0; i < rows; i++) {
    const norm = Math.sqrt((i + 1) * (i + 2));
    for (let j = 0; j <= i; j++) {
      C.data[i * k + j] = 1 / norm;
    }
    C.data[i * k + (i + 1)] = -(i + 1) / norm;
  }
  return C;
}

/**
 * Computes Kronecker product A (x) B.
 */
function kronecker(A: Matrix, B: Matrix): Matrix {
  const out = matZeros(A.rows * B.rows, A.cols * B.cols);
  for (let i = 0; i < A.rows; i++) {
    for (let j = 0; j < A.cols; j++) {
      const aij = A.data[i * A.cols + j]!;
      for (let r = 0; r < B.rows; r++) {
        const outRow = i * B.rows + r;
        for (let c = 0; c < B.cols; c++) {
          out.data[outRow * out.cols + (j * B.cols + c)] =
            aij * B.data[r * B.cols + c]!;
        }
      }
    }
  }
  return out;
}

/**
 * Computes exact Geisser-Greenhouse epsilon_hat and Lecoutre (1991) Huynh-Feldt epsilon_tilde
 * from a q x q error sum-of-squares-and-products (SSP) matrix E = C * S_pool * C^T * dfError.
 * Matches R's car::Anova() and Prism identically for both 1-way RM (dfErrorSubjects = N - 1)
 * and 2-way mixed RM (dfErrorSubjects = N - G).
 */
export function computeSphericityFromSSP(
  E: Matrix,
  _nSubjects: number,
  dfErrorSubjects: number,
): { epsilonGG: number; epsilonHF: number } {
  const q = E.rows;
  if (q <= 1) {
    return { epsilonGG: 1, epsilonHF: 1 };
  }

  const tr = matTrace(E);
  let tr2 = 0;
  for (let i = 0; i < q; i++) {
    for (let j = 0; j < q; j++) {
      const v = E.data[i * q + j]!;
      tr2 += v * v;
    }
  }

  const rawGG = tr2 > 0 ? (tr * tr) / (q * tr2) : 1;
  const epsilonGG = Math.max(1 / q, Math.min(1, rawGG));

  // Lecoutre (1991) unbiased Huynh-Feldt correction matching R car::Anova & Prism:
  // ((dfErrorSubjects + 1) * q * epsilonGG - 2) / (q * (dfErrorSubjects - q * epsilonGG))
  // When hfDen <= 0 and hfNum > 0 (near-spherical design with q * epsilonGG >= dfErrorSubjects),
  // the unbiased estimator diverges past +Infinity and must clamp to 1.0.
  const hfNum = (dfErrorSubjects + 1) * q * epsilonGG - 2;
  const hfDen = q * (dfErrorSubjects - q * epsilonGG);
  const rawHF = hfDen > 0 ? hfNum / hfDen : hfNum > 0 ? 1 : epsilonGG;
  const epsilonHF = Math.max(epsilonGG, Math.min(1, rawHF));

  return { epsilonGG, epsilonHF };
}

// ============================================================================
// 1-Way Ordinary ANOVA
// ============================================================================

export function oneWayAnova(
  groups: readonly NamedNumericGroup[],
  options: OneWayAnovaOptions = {},
): OneWayAnovaResult {
  const alpha = options.alpha ?? 0.05;
  const summaries: DescriptiveSummary[] = groups.map((g) =>
    computeDescriptive(g.values, { groupId: g.id, groupName: g.name, alpha }),
  );
  const cleanPairs = groups
    .map((g) => ({ group: g, clean: cleanFinite(g.values) }))
    .filter((entry) => entry.clean.length > 0);
  const nonEmpty = cleanPairs.map((entry) => entry.clean);
  const nonEmptyNamed = cleanPairs.map((entry) => entry.group);
  const k = nonEmpty.length;

  let N = 0;
  for (const g of nonEmpty) {
    N += g.length;
  }

  const df1 = k - 1;
  const df2 = N - k;

  if (k < 2 || df2 < 1) {
    return {
      kind: 'one_way_anova',
      method: 'ordinary',
      alpha,
      table: [],
      omnibus: {
        statistic: NaN,
        statisticName: 'F',
        df1,
        df2,
        pValue: NaN,
        significant: false,
        stars: 'ns',
      },
      groupSummaries: summaries,
    };
  }

  // Shift all groups by a common global anchor x0 so grand-mean and between-group SS
  // avoid 2^53 overflow and ULP quantization on high-offset datasets (e.g. NIST SmLs07-09).
  const anchor = nonEmpty[0]![0]!;
  const ns = new Float64Array(k);
  const meanShifts = new Float64Array(k);
  let weightedShiftSum = 0;
  let ssWithin = 0;
  for (let i = 0; i < k; i++) {
    const { n, meanShift, m2 } = shiftedGroupMeanM2(nonEmpty[i]!, anchor);
    ns[i] = n;
    meanShifts[i] = meanShift;
    weightedShiftSum += n * meanShift;
    ssWithin += m2;
  }
  const grandMeanShift = weightedShiftSum / N;
  let ssBetween = 0;
  for (let i = 0; i < k; i++) {
    const d = meanShifts[i]! - grandMeanShift;
    ssBetween += ns[i]! * d * d;
  }

  const ssTotal = ssBetween + ssWithin;
  const msBetween = ssBetween / df1;
  const msWithin = ssWithin / df2;
  const f =
    msWithin > 0 ? msBetween / msWithin : msBetween === 0 ? 0 : Infinity;
  const pValue =
    Number.isFinite(f) ? fSf(f, df1, df2) : f === Infinity ? 0 : 1;

  const etaSquared = ssTotal > 0 ? ssBetween / ssTotal : 0;
  const omegaSquared =
    ssTotal + msWithin > 0
      ? Math.max(0, (ssBetween - df1 * msWithin) / (ssTotal + msWithin))
      : 0;

  const table: AnovaTableRow[] = [
    {
      source: 'Between Groups',
      ss: ssBetween,
      df: df1,
      ms: msBetween,
      f,
      pValue,
    },
    {
      source: 'Within Groups (Residual)',
      ss: ssWithin,
      df: df2,
      ms: msWithin,
    },
    {
      source: 'Total',
      ss: ssTotal,
      df: N - 1,
      ms: ssTotal / (N - 1),
    },
  ];

  const postHoc = options.postHoc
    ? runPostHoc(nonEmptyNamed, { ...options.postHoc, alpha: options.postHoc.alpha ?? alpha }, {
        msError: msWithin,
        dfError: df2,
      })
    : undefined;

  return {
    kind: 'one_way_anova',
    method: 'ordinary',
    alpha,
    table,
    omnibus: {
      statistic: f,
      statisticName: 'F',
      df1,
      df2,
      pValue,
      significant: pValue < alpha,
      stars: formatSignificanceStars(pValue),
    },
    effectSize: {
      etaSquared,
      partialEtaSquared: etaSquared,
      omegaSquared,
    },
    groupSummaries: summaries,
    postHoc,
  };
}

// ============================================================================
// Welch's 1-Way ANOVA (Unequal Variances) — Matches R oneway.test(var.equal=FALSE)
// ============================================================================

export function welchOneWayAnova(
  groups: readonly NamedNumericGroup[],
  options: OneWayAnovaOptions = {},
): OneWayAnovaResult {
  const alpha = options.alpha ?? 0.05;
  const summaries = groups.map((g) =>
    computeDescriptive(g.values, { groupId: g.id, groupName: g.name, alpha }),
  );
  const validPairs = groups
    .map((g) => ({ group: g, clean: cleanFinite(g.values) }))
    .filter((entry) => entry.clean.length >= 2);
  const valid = validPairs.map((entry) => entry.clean);
  const validNamed = validPairs.map((entry) => entry.group);
  const k = valid.length;
  const df1 = k - 1;

  if (k < 2) {
    return {
      kind: 'one_way_anova',
      method: 'welch',
      alpha,
      table: [],
      omnibus: {
        statistic: NaN,
        statisticName: 'W',
        df1,
        df2: NaN,
        pValue: NaN,
        significant: false,
        stars: 'ns',
      },
      groupSummaries: summaries,
    };
  }

  const anchor = valid[0]![0]!;
  const ns = new Float64Array(k);
  const meanShifts = new Float64Array(k);
  const vars = new Float64Array(k);
  let hasZeroVar = false;
  for (let i = 0; i < k; i++) {
    const { n, meanShift, m2 } = shiftedGroupMeanM2(valid[i]!, anchor);
    ns[i] = n;
    meanShifts[i] = meanShift;
    vars[i] = m2 / (n - 1);
    if (vars[i]! <= 0) hasZeroVar = true;
  }

  if (hasZeroVar) {
    // Welch's weights n_i / s_i^2 are undefined when any group has zero variance (matches R oneway.test -> NaN)
    return {
      kind: 'one_way_anova',
      method: 'welch',
      alpha,
      table: [
        { source: 'Between Groups (Welch)', ss: NaN, df: df1, ms: NaN, f: NaN, pValue: NaN },
      ],
      omnibus: {
        statistic: NaN,
        statisticName: 'W',
        df1,
        df2: NaN,
        pValue: NaN,
        significant: false,
        stars: 'ns',
      },
      groupSummaries: summaries,
    };
  }

  const weights = new Float64Array(k);
  let sumW = 0;
  let weightedMeanShiftNum = 0;
  for (let i = 0; i < k; i++) {
    const wi = ns[i]! / vars[i]!;
    weights[i] = wi;
    sumW += wi;
    weightedMeanShiftNum += wi * meanShifts[i]!;
  }
  const grandWShift = weightedMeanShiftNum / sumW;

  let ssW = 0;
  let lambda = 0;
  for (let i = 0; i < k; i++) {
    const d = meanShifts[i]! - grandWShift;
    ssW += weights[i]! * d * d;
    const oneMinus = 1 - weights[i]! / sumW;
    lambda += (oneMinus * oneMinus) / (ns[i]! - 1);
  }

  const fNum = ssW / df1;
  const fDen = 1 + ((2 * (k - 2)) / (k * k - 1)) * lambda;
  const f = fNum / fDen;
  const df2 = (k * k - 1) / (3 * lambda);
  const pValue = fSf(f, df1, df2);

  const postHoc = options.postHoc
    ? runPostHoc(
        validNamed,
        { ...options.postHoc, alpha: options.postHoc.alpha ?? alpha },
        { unpooledWelch: true },
      )
    : undefined;

  return {
    kind: 'one_way_anova',
    method: 'welch',
    alpha,
    table: [
      { source: 'Between Groups (Welch)', ss: ssW, df: df1, ms: fNum, f, pValue },
      { source: 'Residual (Welch-Satterthwaite)', ss: NaN, df: df2, ms: fDen },
    ],
    omnibus: {
      statistic: f,
      statisticName: 'W',
      df1,
      df2,
      pValue,
      significant: pValue < alpha,
      stars: formatSignificanceStars(pValue),
    },
    groupSummaries: summaries,
    postHoc,
  };
}

// ============================================================================
// Brown-Forsythe 1-Way ANOVA (F*) — Matches GraphPad Prism
// ============================================================================

export function brownForsytheOneWayAnova(
  groups: readonly NamedNumericGroup[],
  options: OneWayAnovaOptions = {},
): OneWayAnovaResult {
  const alpha = options.alpha ?? 0.05;
  const summaries = groups.map((g) =>
    computeDescriptive(g.values, { groupId: g.id, groupName: g.name, alpha }),
  );
  const validBfPairs = groups
    .map((g) => ({ group: g, clean: cleanFinite(g.values) }))
    .filter((entry) => entry.clean.length >= 2);
  const valid = validBfPairs.map((entry) => entry.clean);
  const validBfNamed = validBfPairs.map((entry) => entry.group);
  const k = valid.length;
  const df1 = k - 1;

  if (k < 2) {
    return {
      kind: 'one_way_anova',
      method: 'brown_forsythe',
      alpha,
      table: [],
      omnibus: {
        statistic: NaN,
        statisticName: 'F',
        df1,
        df2: NaN,
        pValue: NaN,
        significant: false,
        stars: 'ns',
      },
      groupSummaries: summaries,
    };
  }

  const anchor = valid[0]![0]!;
  let N = 0;
  let grandShiftSum = 0;
  const ns = new Float64Array(k);
  const meanShifts = new Float64Array(k);
  const vars = new Float64Array(k);
  for (let i = 0; i < k; i++) {
    const { n, meanShift, m2 } = shiftedGroupMeanM2(valid[i]!, anchor);
    ns[i] = n;
    meanShifts[i] = meanShift;
    vars[i] = m2 / (n - 1);
    N += n;
    grandShiftSum += n * meanShift;
  }

  const grandMeanShift = grandShiftSum / N;
  let num = 0;
  let den = 0;
  const terms = new Float64Array(k);
  for (let i = 0; i < k; i++) {
    const d = meanShifts[i]! - grandMeanShift;
    num += ns[i]! * d * d;
    const ti = (1 - ns[i]! / N) * vars[i]!;
    terms[i] = ti;
    den += ti;
  }

  let fStar: number;
  let df2: number;
  let pValue: number;

  if (den <= 0) {
    fStar = num === 0 ? 0 : Infinity;
    df2 = N - k;
    pValue = num === 0 ? 1 : 0;
  } else {
    fStar = num / den;
    let cSum = 0;
    for (let i = 0; i < k; i++) {
      const ci = terms[i]! / den;
      cSum += (ci * ci) / (ns[i]! - 1);
    }
    df2 = 1 / cSum;
    pValue = fSf(fStar, df1, df2);
  }

  const postHoc = options.postHoc
    ? runPostHoc(
        validBfNamed,
        { ...options.postHoc, alpha: options.postHoc.alpha ?? alpha },
        { unpooledWelch: true },
      )
    : undefined;

  return {
    kind: 'one_way_anova',
    method: 'brown_forsythe',
    alpha,
    table: [
      { source: 'Between Groups (Brown-Forsythe)', ss: num, df: df1, ms: num / df1, f: fStar, pValue },
      { source: 'Residual (Satterthwaite)', ss: den, df: df2, ms: den / df2 },
    ],
    omnibus: {
      statistic: fStar,
      statisticName: 'F',
      df1,
      df2,
      pValue,
      significant: pValue < alpha,
      stars: formatSignificanceStars(pValue),
    },
    groupSummaries: summaries,
    postHoc,
  };
}

// ============================================================================
// Kruskal-Wallis H Test (Nonparametric 1-Way ANOVA, Tie-Corrected)
// ============================================================================

export function kruskalWallis(
  groups: readonly NamedNumericGroup[],
  options: OneWayAnovaOptions = {},
): OneWayAnovaResult {
  const alpha = options.alpha ?? 0.05;
  const summaries = groups.map((g) =>
    computeDescriptive(g.values, { groupId: g.id, groupName: g.name, alpha }),
  );
  const validKwPairs = groups
    .map((g) => ({ group: g, clean: cleanFinite(g.values) }))
    .filter((entry) => entry.clean.length > 0);
  const valid = validKwPairs.map((entry) => entry.clean);
  const validKwNamed = validKwPairs.map((entry) => entry.group);
  const k = valid.length;
  let N = 0;
  for (const a of valid) N += a.length;

  const df = k - 1;
  if (k < 2 || N <= k) {
    return {
      kind: 'one_way_anova',
      method: 'kruskal_wallis',
      alpha,
      table: [],
      omnibus: {
        statistic: NaN,
        statisticName: 'H',
        df1: df,
        pValue: NaN,
        significant: false,
        stars: 'ns',
      },
      groupSummaries: summaries,
    };
  }

  const combined = new Float64Array(N);
  let off = 0;
  for (const a of valid) {
    combined.set(a, off);
    off += a.length;
  }

  const { ranks, tieCorrectionSum } = computeRanks(combined);
  let sumR2OverN = 0;
  off = 0;
  for (const a of valid) {
    const ni = a.length;
    let rSum = 0;
    for (let j = 0; j < ni; j++) rSum += ranks[off + j]!;
    sumR2OverN += (rSum * rSum) / ni;
    off += ni;
  }

  const hRaw = (12 / (N * (N + 1))) * sumR2OverN - 3 * (N + 1);
  const tieFactor = 1 - tieCorrectionSum / (N * (N * N - 1));
  const H = tieFactor > 0 ? Math.max(0, hRaw / tieFactor) : 0;
  const pValue = chi2Sf(H, df);
  const epsilonSquared = Math.max(0, (H - k + 1) / (N - k));

  const postHoc = options.postHoc
    ? options.postHoc.method === 'dunn'
      ? dunnTest(validKwNamed, {
          alpha: options.postHoc.alpha ?? alpha,
          family: options.postHoc.family,
          controlGroupId: options.postHoc.controlGroupId,
          selectedPairs: options.postHoc.selectedPairs,
        })
      : runPostHoc(validKwNamed, { ...options.postHoc, alpha: options.postHoc.alpha ?? alpha })
    : undefined;

  return {
    kind: 'one_way_anova',
    method: 'kruskal_wallis',
    alpha,
    table: [
      { source: 'Kruskal-Wallis H', ss: H, df, ms: H / df, f: H, pValue },
    ],
    omnibus: {
      statistic: H,
      statisticName: 'H',
      df1: df,
      pValue,
      significant: pValue < alpha,
      stars: formatSignificanceStars(pValue),
    },
    effectSize: {
      epsilonSquared,
    },
    groupSummaries: summaries,
    postHoc,
  };
}

// ============================================================================
// Friedman Repeated-Measures Rank Test (Tie-Corrected, Kendall's W)
// ============================================================================

export function friedmanTest(
  matrix: readonly (readonly (number | null | undefined)[])[],
  options: {
    alpha?: number;
    conditionIds?: readonly string[];
    conditionNames?: readonly string[];
    postHoc?: PostHocSpec;
  } = {},
): OneWayAnovaResult {
  const alpha = options.alpha ?? 0.05;
  const k = matrix.length > 0 ? matrix[0]!.length : 0;

  // Keep complete subject rows
  const completeRows: number[][] = [];
  for (let i = 0; i < matrix.length; i++) {
    const row = matrix[i]!;
    if (row.length !== k) continue;
    let ok = true;
    const cleanRow = new Array<number>(k);
    for (let j = 0; j < k; j++) {
      const v = row[j];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        ok = false;
        break;
      }
      cleanRow[j] = v;
    }
    if (ok) completeRows.push(cleanRow);
  }

  const n = completeRows.length;
  const condIds = Array.from(
    { length: k },
    (_, j) => options.conditionIds?.[j] ?? `cond-${j + 1}`,
  );
  const condNames = Array.from(
    { length: k },
    (_, j) => options.conditionNames?.[j] ?? condIds[j]!,
  );

  const summaries: DescriptiveSummary[] = condIds.map((id, j) => {
    const col = completeRows.map((r) => r[j]!);
    return computeDescriptive(col, { groupId: id, groupName: condNames[j], alpha });
  });

  const df = k - 1;
  if (n < 2 || k < 2) {
    return {
      kind: 'one_way_anova',
      method: 'friedman',
      alpha,
      table: [],
      omnibus: {
        statistic: NaN,
        statisticName: 'Q',
        df1: df,
        pValue: NaN,
        significant: false,
        stars: 'ns',
      },
      groupSummaries: summaries,
    };
  }

  const rankSums = new Float64Array(k);
  let totalTieSum = 0;
  for (let i = 0; i < n; i++) {
    const { ranks, tieCorrectionSum } = computeRanks(completeRows[i]!);
    totalTieSum += tieCorrectionSum;
    for (let j = 0; j < k; j++) {
      rankSums[j] = rankSums[j]! + ranks[j]!;
    }
  }

  const meanRankSum = (n * (k + 1)) / 2;
  let ssRank = 0;
  for (let j = 0; j < k; j++) {
    const d = rankSums[j]! - meanRankSum;
    ssRank += d * d;
  }

  const denom = n * k * (k + 1) - totalTieSum / (k - 1);
  const Q = denom > 0 ? Math.max(0, (12 * ssRank) / denom) : 0;
  const pValue = chi2Sf(Q, df);
  const kendallW = Q / (n * (k - 1));

  const postHoc = options.postHoc
    ? dunnFriedmanTest(completeRows, condIds, condNames, {
        alpha: options.postHoc.alpha ?? alpha,
        family: options.postHoc.family,
        controlGroupId: options.postHoc.controlGroupId,
        selectedPairs: options.postHoc.selectedPairs,
      })
    : undefined;

  return {
    kind: 'one_way_anova',
    method: 'friedman',
    alpha,
    table: [{ source: 'Friedman Q', ss: Q, df, ms: Q / df, f: Q, pValue }],
    omnibus: {
      statistic: Q,
      statisticName: 'Q',
      df1: df,
      pValue,
      significant: pValue < alpha,
      stars: formatSignificanceStars(pValue),
    },
    effectSize: {
      kendallW,
    },
    groupSummaries: summaries,
    postHoc,
  };
}

// ============================================================================
// 1-Way Repeated-Measures ANOVA (Exact GG & HF Sphericity Corrections)
// ============================================================================

export function rmOneWayAnova(
  matrix: readonly (readonly (number | null | undefined)[])[],
  options: RmOneWayAnovaOptions = {},
): OneWayRmDetailedResult {
  const alpha = options.alpha ?? 0.05;
  const appliedCorrection: SphericityCorrection =
    options.sphericityCorrection ?? 'geisser_greenhouse';
  const k = matrix.length > 0 ? matrix[0]!.length : 0;

  const completeRows: number[][] = [];
  for (let i = 0; i < matrix.length; i++) {
    const row = matrix[i]!;
    if (row.length !== k) continue;
    let ok = true;
    const cleanRow = new Array<number>(k);
    for (let j = 0; j < k; j++) {
      const v = row[j];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        ok = false;
        break;
      }
      cleanRow[j] = v;
    }
    if (ok) completeRows.push(cleanRow);
  }

  const n = completeRows.length;
  const condIds = Array.from(
    { length: k },
    (_, j) => options.conditionIds?.[j] ?? `cond-${j + 1}`,
  );
  const condNames = Array.from(
    { length: k },
    (_, j) => options.conditionNames?.[j] ?? condIds[j]!,
  );

  const summaries: DescriptiveSummary[] = condIds.map((id, j) => {
    const col = completeRows.map((r) => r[j]!);
    return computeDescriptive(col, { groupId: id, groupName: condNames[j], alpha });
  });

  const df1 = k - 1;
  const df2 = (n - 1) * (k - 1);

  if (n < 2 || k < 2 || df2 < 1) {
    return {
      kind: 'one_way_anova',
      method: 'rm_one_way',
      alpha,
      table: [],
      omnibus: {
        statistic: NaN,
        statisticName: 'F',
        df1,
        df2,
        pValue: NaN,
        significant: false,
        stars: 'ns',
      },
      sphericity: { epsilonGG: 1, epsilonHF: 1, appliedCorrection },
      groupSummaries: summaries,
      uncorrectedPValue: NaN,
      ggPValue: NaN,
      hfPValue: NaN,
    };
  }

  // Anchor by first observation before computing means & exact SS decomposition
  // so constant non-dyadic arrays (e.g. 0.1) produce exact zero sums of squares
  // and high-offset arrays retain full floating-point precision.
  const anchor = completeRows[0]![0]!;
  let grandSum = 0;
  const subjMeans = new Float64Array(n);
  const condMeans = new Float64Array(k);
  for (let i = 0; i < n; i++) {
    let rs = 0;
    const row = completeRows[i]!;
    for (let j = 0; j < k; j++) {
      const v = row[j]! - anchor;
      rs += v;
      condMeans[j] = condMeans[j]! + v;
    }
    subjMeans[i] = rs / k;
    grandSum += rs;
  }
  const grandMean = grandSum / (n * k);
  for (let j = 0; j < k; j++) condMeans[j] = condMeans[j]! / n;

  let ssCond = 0;
  for (let j = 0; j < k; j++) {
    const d = condMeans[j]! - grandMean;
    ssCond += n * d * d;
  }
  let ssSubj = 0;
  for (let i = 0; i < n; i++) {
    const d = subjMeans[i]! - grandMean;
    ssSubj += k * d * d;
  }
  let ssErr = 0;
  for (let i = 0; i < n; i++) {
    const row = completeRows[i]!;
    for (let j = 0; j < k; j++) {
      const resid = (row[j]! - anchor) - subjMeans[i]! - condMeans[j]! + grandMean;
      ssErr += resid * resid;
    }
  }
  const ssScale = ssCond + ssSubj + ssErr;
  const ssZeroTol = 1e-24 * ssScale;
  if (ssCond <= ssZeroTol) ssCond = 0;
  if (ssSubj <= ssZeroTol) ssSubj = 0;
  if (ssErr <= ssZeroTol) ssErr = 0;
  const ssTotal = ssCond + ssSubj + ssErr;
  const msCond = ssCond / df1;
  const msSubj = ssSubj / (n - 1);
  const msErr = ssErr / df2;
  const f = msErr > 0 ? msCond / msErr : msCond === 0 ? 0 : Infinity;
  const fSubj = msErr > 0 ? msSubj / msErr : msSubj === 0 ? 0 : Infinity;
  const pSubj = Number.isFinite(fSubj) ? fSf(fSubj, n - 1, df2) : fSubj === Infinity ? 0 : 1;

  // Orthonormal Helmert contrast matrix C ((k-1) x k) & error SSP E = C * S_centered^T * S_centered * C^T
  const Yc = matZeros(n, k);
  for (let i = 0; i < n; i++) {
    const row = completeRows[i]!;
    for (let j = 0; j < k; j++) {
      Yc.data[i * k + j] = (row[j]! - anchor) - condMeans[j]!;
    }
  }
  const C = orthonormalHelmertMatrix(k);
  const Z = matMulABt(Yc, C); // n x (k-1)
  const E = matMulAtB(Z, Z); // (k-1) x (k-1)
  const { epsilonGG, epsilonHF } = computeSphericityFromSSP(E, n, n - 1);

  const uncorrectedPValue = Number.isFinite(f) ? fSf(f, df1, df2) : f === Infinity ? 0 : 1;
  const ggPValue = Number.isFinite(f)
    ? fSf(f, df1 * epsilonGG, df2 * epsilonGG)
    : f === Infinity
      ? 0
      : 1;
  const hfPValue = Number.isFinite(f)
    ? fSf(f, df1 * epsilonHF, df2 * epsilonHF)
    : f === Infinity
      ? 0
      : 1;

  const activeEps =
    appliedCorrection === 'geisser_greenhouse'
      ? epsilonGG
      : appliedCorrection === 'huynh_feldt'
        ? epsilonHF
        : 1;
  const activeP =
    appliedCorrection === 'geisser_greenhouse'
      ? ggPValue
      : appliedCorrection === 'huynh_feldt'
        ? hfPValue
        : uncorrectedPValue;

  const partialEtaSquared =
    ssCond + ssErr > 0 ? ssCond / (ssCond + ssErr) : 0;
  const etaSquared = ssTotal > 0 ? ssCond / ssTotal : 0;

  const table: AnovaTableRow[] = [
    {
      source: 'Treatment (Within-Subjects)',
      ss: ssCond,
      df: df1,
      ms: msCond,
      f,
      pValue: uncorrectedPValue,
      correctedDf: df1 * activeEps,
      correctedPValue: activeP,
    },
    {
      source: 'Individual (Subjects)',
      ss: ssSubj,
      df: n - 1,
      ms: msSubj,
      f: fSubj,
      pValue: pSubj,
    },
    {
      source: 'Residual',
      ss: ssErr,
      df: df2,
      ms: msErr,
      correctedDf: df2 * activeEps,
    },
    {
      source: 'Total',
      ss: ssTotal,
      df: n * k - 1,
      ms: ssTotal / (n * k - 1),
    },
  ];

  // Optional post-hoc using the within-subjects error term MS_err / df2
  let postHoc: PostHocResult | undefined;
  if (options.postHoc) {
    const groupStats: GroupStatsInput[] = condIds.map((id, j) => ({
      id,
      name: condNames[j]!,
      n,
      mean: condMeans[j]! + anchor,
      variance: summaries[j]!.sd * summaries[j]!.sd,
    }));
    postHoc = runPostHoc(
      groupStats,
      { ...options.postHoc, alpha: options.postHoc.alpha ?? alpha },
      { msError: msErr, dfError: df2 },
    );
  }

  return {
    kind: 'one_way_anova',
    method: 'rm_one_way',
    alpha,
    table,
    omnibus: {
      statistic: f,
      statisticName: 'F',
      df1: df1 * activeEps,
      df2: df2 * activeEps,
      pValue: activeP,
      significant: activeP < alpha,
      stars: formatSignificanceStars(activeP),
    },
    sphericity: {
      epsilonGG,
      epsilonHF,
      appliedCorrection,
    },
    effectSize: {
      etaSquared,
      partialEtaSquared,
    },
    groupSummaries: summaries,
    postHoc,
    uncorrectedPValue,
    ggPValue,
    hfPValue,
  };
}

// ============================================================================
// 2-Way Ordinary ANOVA — Exact Type III Sums of Squares via Sum-to-Zero QR
// Matches R car::Anova(lm(y ~ A * B), type = 3) & GraphPad Prism identically
// ============================================================================

/** Builds sum-to-zero (contr.sum) coding vector of length (L - 1) for level index idx in 0..L-1. */
function contrSumRow(idx: number, L: number): Float64Array {
  const out = new Float64Array(L - 1);
  if (idx < L - 1) {
    out[idx] = 1;
  } else {
    out.fill(-1);
  }
  return out;
}

/** Extracts a submatrix of X dropping all columns in dropSet. */
function dropColumns(X: Matrix, dropSet: ReadonlySet<number>): Matrix {
  const keepCols: number[] = [];
  for (let c = 0; c < X.cols; c++) {
    if (!dropSet.has(c)) keepCols.push(c);
  }
  const sub = matZeros(X.rows, keepCols.length);
  for (let i = 0; i < X.rows; i++) {
    const srcOff = i * X.cols;
    const dstOff = i * keepCols.length;
    for (let j = 0; j < keepCols.length; j++) {
      sub.data[dstOff + j] = X.data[srcOff + keepCols[j]!]!;
    }
  }
  return sub;
}

/**
 * 2-Way Ordinary ANOVA with exact Type III Sums of Squares via sum-to-zero QR projection.
 */
export function twoWayAnovaType3(
  observations: readonly TwoWayObservation[],
  options: TwoWayAnovaOptions = {},
): TwoWayAnovaDetailedResult {
  const alpha = options.alpha ?? 0.05;
  const rowFactorName = options.rowFactorName ?? 'Row Factor';
  const colFactorName = options.colFactorName ?? 'Column Factor';

  const cleanObs = observations.filter((o) => Number.isFinite(o.y));
  const rowLevels: string[] = options.rowLevels
    ? [...options.rowLevels]
    : Array.from(new Set(cleanObs.map((o) => o.row)));
  const colLevels: string[] = options.colLevels
    ? [...options.colLevels]
    : Array.from(new Set(cleanObs.map((o) => o.col)));

  const nA = rowLevels.length;
  const nB = colLevels.length;
  const rowIndex = new Map<string, number>();
  const colIndex = new Map<string, number>();
  rowLevels.forEach((lv, idx) => rowIndex.set(lv, idx));
  colLevels.forEach((lv, idx) => colIndex.set(lv, idx));

  // Build cell summaries
  const cellValues: number[][][] = Array.from({ length: nA }, () =>
    Array.from({ length: nB }, () => []),
  );
  const validObs: Array<{ y: number; ai: number; bi: number }> = [];
  for (const o of cleanObs) {
    const ai = rowIndex.get(o.row);
    const bi = colIndex.get(o.col);
    if (ai !== undefined && bi !== undefined) {
      validObs.push({ y: o.y, ai, bi });
      cellValues[ai]![bi]!.push(o.y);
    }
  }

  const cellSummaries: TwoWayAnovaResult['cellSummaries'] = [];
  let missingCells = 0;
  for (let a = 0; a < nA; a++) {
    for (let b = 0; b < nB; b++) {
      if (cellValues[a]![b]!.length === 0) missingCells++;
      cellSummaries.push({
        rowLabel: rowLevels[a]!,
        groupId: colLevels[b]!,
        groupName: colLevels[b]!,
        summary: computeDescriptive(cellValues[a]![b]!, {
          groupId: `${rowLevels[a]!}::${colLevels[b]!}`,
          groupName: `${rowLevels[a]!} / ${colLevels[b]!}`,
          alpha,
        }),
      });
    }
  }

  const N = validObs.length;
  const dfAExpected = nA - 1;
  const dfBExpected = nB - 1;
  const dfABExpected = dfAExpected * dfBExpected;
  const pCols = 1 + dfAExpected + dfBExpected + dfABExpected;

  if (nA < 2 || nB < 2 || N <= 2) {
    return {
      kind: 'two_way_anova',
      method: 'ordinary_type3',
      alpha,
      ssType: 'III',
      table: [],
      effects: [],
      cellSummaries,
      rankDeficient: missingCells > 0,
      missingCells,
    };
  }

  // Construct sum-to-zero design matrix X (N x (nA * nB))
  // Cols: [0] = intercept, [1..nA-1] = A, [nA..nA+nB-2] = B, [nA+nB-1..] = A:B
  const X = matZeros(N, pCols);
  const yVec = new Float64Array(N);

  const aStart = 1;
  const bStart = 1 + dfAExpected;
  const abStart = bStart + dfBExpected;

  const colsA = new Set<number>();
  const colsB = new Set<number>();
  const colsAB = new Set<number>();
  for (let i = 0; i < dfAExpected; i++) colsA.add(aStart + i);
  for (let j = 0; j < dfBExpected; j++) colsB.add(bStart + j);
  for (let k = 0; k < dfABExpected; k++) colsAB.add(abStart + k);

  for (let r = 0; r < N; r++) {
    const obs = validObs[r]!;
    yVec[r] = obs.y;
    const rowOff = r * pCols;
    X.data[rowOff] = 1;
    const ca = contrSumRow(obs.ai, nA);
    const cb = contrSumRow(obs.bi, nB);
    for (let i = 0; i < dfAExpected; i++) X.data[rowOff + aStart + i] = ca[i]!;
    for (let j = 0; j < dfBExpected; j++) X.data[rowOff + bStart + j] = cb[j]!;
    let abIdx = 0;
    for (let i = 0; i < dfAExpected; i++) {
      for (let j = 0; j < dfBExpected; j++) {
        X.data[rowOff + abStart + abIdx] = ca[i]! * cb[j]!;
        abIdx++;
      }
    }
  }

  // Exact QR projection for full model and each reduced model
  const fullFit = qrSolveLeastSquares(X, yVec);
  const ssRes = fullFit.rss;
  const dfRes = N - fullFit.rank;
  if (dfRes < 1) {
    return {
      kind: 'two_way_anova',
      method: 'ordinary_type3',
      alpha,
      ssType: 'III',
      table: [],
      effects: [],
      cellSummaries,
      rankDeficient: fullFit.rank < pCols,
      missingCells,
      aliasedParameters: pCols - fullFit.rank,
      warnings: [
        `Insufficient residual degrees of freedom (N=${N}, rank=${fullFit.rank}, dfRes=${dfRes}).`,
      ],
    };
  }
  const msRes = ssRes / dfRes;

  const fitNoAB = qrSolveLeastSquares(dropColumns(X, colsAB), yVec);
  const rankDiffAB = fullFit.rank - fitNoAB.rank;
  const dfAB = Math.max(0, rankDiffAB);
  const ssAB = dfAB > 0 ? Math.max(0, fitNoAB.rss - ssRes) : 0;
  const msAB = dfAB > 0 ? ssAB / dfAB : NaN;
  const fAB = dfAB > 0 ? (msRes > 0 ? msAB / msRes : msAB === 0 ? 0 : Infinity) : NaN;
  const pAB =
    dfAB > 0 && dfRes > 0
      ? Number.isFinite(fAB)
        ? fSf(fAB, dfAB, dfRes)
        : fAB === Infinity
          ? 0
          : 1
      : NaN;

  const isRankDeficient = fullFit.rank < pCols;
  const aliasedParameters = pCols - fullFit.rank;
  let warnings: string[] | undefined;

  let dfA: number;
  let ssA: number;
  let dfB: number;
  let ssB: number;

  if (!isRankDeficient) {
    // Full-rank design: exact Type III SS via sum-to-zero QR drop-term projections
    const fitNoA = qrSolveLeastSquares(dropColumns(X, colsA), yVec);
    const fitNoB = qrSolveLeastSquares(dropColumns(X, colsB), yVec);
    dfA = Math.max(0, fullFit.rank - fitNoA.rank);
    ssA = dfA > 0 ? Math.max(0, fitNoA.rss - ssRes) : 0;
    dfB = Math.max(0, fullFit.rank - fitNoB.rank);
    ssB = dfB > 0 ? Math.max(0, fitNoB.rss - ssRes) : 0;
  } else {
    // Rank-deficient / missing-cell design: unweighted Type III marginal main effects are aliased
    // (dropping colsA or colsB from full X leaves rank unchanged when aliased interaction columns
    // absorb them). Compute coding- and order-invariant estimable main effects from the additive
    // reduced model (Type II SS: SS(A|B) and SS(B|A)) tested against the full-model residual MS.
    const dropAAndAB = new Set<number>([...colsA, ...colsAB]);
    const dropBAndAB = new Set<number>([...colsB, ...colsAB]);
    const fitOnlyB = qrSolveLeastSquares(dropColumns(X, dropAAndAB), yVec);
    const fitOnlyA = qrSolveLeastSquares(dropColumns(X, dropBAndAB), yVec);

    dfA = Math.max(0, fitNoAB.rank - fitOnlyB.rank);
    ssA = dfA > 0 ? Math.max(0, fitOnlyB.rss - fitNoAB.rss) : 0;
    dfB = Math.max(0, fitNoAB.rank - fitOnlyA.rank);
    ssB = dfB > 0 ? Math.max(0, fitOnlyA.rss - fitNoAB.rss) : 0;

    warnings = [
      `Rank-deficient 2-way design (rank ${fullFit.rank}/${pCols}, ${missingCells} empty cell${missingCells === 1 ? '' : 's'}, ${aliasedParameters} aliased parameter${aliasedParameters === 1 ? '' : 's'}). Unweighted Type III main effects are non-estimable due to missing cells; main effects were computed from the estimable additive reduced model (Type II SS) against the full-model residual MS.`,
    ];
  }

  const msA = dfA > 0 ? ssA / dfA : NaN;
  const fA = dfA > 0 ? (msRes > 0 ? msA / msRes : msA === 0 ? 0 : Infinity) : NaN;
  const pA =
    dfA > 0 && dfRes > 0
      ? Number.isFinite(fA)
        ? fSf(fA, dfA, dfRes)
        : fA === Infinity
          ? 0
          : 1
      : NaN;

  const msB = dfB > 0 ? ssB / dfB : NaN;
  const fB = dfB > 0 ? (msRes > 0 ? msB / msRes : msB === 0 ? 0 : Infinity) : NaN;
  const pB =
    dfB > 0 && dfRes > 0
      ? Number.isFinite(fB)
        ? fSf(fB, dfB, dfRes)
        : fB === Infinity
          ? 0
          : 1
      : NaN;

  const effects: TwoWayAnovaEffect[] = [
    {
      source: 'interaction',
      label: `${rowFactorName} × ${colFactorName}`,
      ss: ssAB,
      df: dfAB,
      ms: msAB,
      f: fAB,
      pValue: pAB,
      partialEtaSquared: dfAB > 0 ? (ssAB + ssRes > 0 ? ssAB / (ssAB + ssRes) : 0) : NaN,
      significant: Number.isFinite(pAB) && pAB < alpha,
      stars: formatSignificanceStars(pAB),
    },
    {
      source: 'row_factor',
      label: rowFactorName,
      ss: ssA,
      df: dfA,
      ms: msA,
      f: fA,
      pValue: pA,
      partialEtaSquared: dfA > 0 ? (ssA + ssRes > 0 ? ssA / (ssA + ssRes) : 0) : NaN,
      significant: Number.isFinite(pA) && pA < alpha,
      stars: formatSignificanceStars(pA),
    },
    {
      source: 'column_factor',
      label: colFactorName,
      ss: ssB,
      df: dfB,
      ms: msB,
      f: fB,
      pValue: pB,
      partialEtaSquared: dfB > 0 ? (ssB + ssRes > 0 ? ssB / (ssB + ssRes) : 0) : NaN,
      significant: Number.isFinite(pB) && pB < alpha,
      stars: formatSignificanceStars(pB),
    },
    {
      source: 'residual',
      label: 'Residual',
      ss: ssRes,
      df: dfRes,
      ms: msRes,
    },
  ];

  const table: AnovaTableRow[] = effects.map((e) => ({
    source: e.label,
    ss: e.ss,
    df: e.df,
    ms: e.ms,
    f: e.f,
    pValue: e.pValue,
  }));

  // Optional 2-way post-hoc (within_rows, within_columns, or all cell pairs)
  // Always filter empty cells (n = 0) so Tukey k counts only populated groups and zero NaN/Inf comparisons occur.
  let postHoc: PostHocResult | undefined;
  if (options.postHoc && dfRes > 0) {
    const family = options.postHoc.family ?? 'within_rows';
    if (family === 'within_rows') {
      const allComps = [];
      for (let a = 0; a < nA; a++) {
        const rowGroups: NamedNumericGroup[] = [];
        for (let b = 0; b < nB; b++) {
          const vals = cellValues[a]![b]!;
          if (vals.length > 0) {
            rowGroups.push({
              id: colLevels[b]!,
              name: colLevels[b]!,
              values: vals,
            });
          }
        }
        if (rowGroups.length < 2) continue;
        const rowIds = new Set(rowGroups.map((g) => g.id));
        const hasSelectedPairs =
          options.postHoc.selectedPairs !== undefined && options.postHoc.selectedPairs.length > 0;
        const sliceSelectedPairs = hasSelectedPairs
          ? options.postHoc.selectedPairs!.filter(([gA, gB]) => rowIds.has(gA) && rowIds.has(gB))
          : undefined;
        if (hasSelectedPairs && (!sliceSelectedPairs || sliceSelectedPairs.length === 0)) {
          continue;
        }
        const useVsControl =
          !hasSelectedPairs &&
          (options.postHoc.method === 'dunnett' || Boolean(options.postHoc.controlGroupId));
        if (
          useVsControl &&
          options.postHoc.controlGroupId &&
          !rowIds.has(options.postHoc.controlGroupId)
        ) {
          continue;
        }
        const subFamily: PostHocFamily = hasSelectedPairs
          ? 'selected_pairs'
          : useVsControl
            ? 'vs_control'
            : 'all_pairs';
        const res = runPostHoc(
          rowGroups,
          {
            ...options.postHoc,
            family: subFamily,
            ...(sliceSelectedPairs ? { selectedPairs: sliceSelectedPairs } : {}),
            alpha: options.postHoc.alpha ?? alpha,
          },
          { msError: msRes, dfError: dfRes, sliceLabel: rowLevels[a]! },
        );
        allComps.push(...res.comparisons);
      }
      postHoc = {
        method: options.postHoc.method,
        family: 'within_rows',
        alpha: options.postHoc.alpha ?? alpha,
        comparisons: allComps,
      };
    } else if (family === 'within_columns') {
      const allComps = [];
      for (let b = 0; b < nB; b++) {
        const colGroups: NamedNumericGroup[] = [];
        for (let a = 0; a < nA; a++) {
          const vals = cellValues[a]![b]!;
          if (vals.length > 0) {
            colGroups.push({
              id: rowLevels[a]!,
              name: rowLevels[a]!,
              values: vals,
            });
          }
        }
        if (colGroups.length < 2) continue;
        const colIdsSet = new Set(colGroups.map((g) => g.id));
        const hasSelectedPairs =
          options.postHoc.selectedPairs !== undefined && options.postHoc.selectedPairs.length > 0;
        const sliceSelectedPairs = hasSelectedPairs
          ? options.postHoc.selectedPairs!.filter(
              ([gA, gB]) => colIdsSet.has(gA) && colIdsSet.has(gB),
            )
          : undefined;
        if (hasSelectedPairs && (!sliceSelectedPairs || sliceSelectedPairs.length === 0)) {
          continue;
        }
        const useVsControl =
          !hasSelectedPairs &&
          (options.postHoc.method === 'dunnett' || Boolean(options.postHoc.controlGroupId));
        if (
          useVsControl &&
          options.postHoc.controlGroupId &&
          !colIdsSet.has(options.postHoc.controlGroupId)
        ) {
          continue;
        }
        const subFamily: PostHocFamily = hasSelectedPairs
          ? 'selected_pairs'
          : useVsControl
            ? 'vs_control'
            : 'all_pairs';
        const res = runPostHoc(
          colGroups,
          {
            ...options.postHoc,
            family: subFamily,
            ...(sliceSelectedPairs ? { selectedPairs: sliceSelectedPairs } : {}),
            alpha: options.postHoc.alpha ?? alpha,
          },
          { msError: msRes, dfError: dfRes, sliceLabel: colLevels[b]! },
        );
        allComps.push(...res.comparisons);
      }
      postHoc = {
        method: options.postHoc.method,
        family: 'within_columns',
        alpha: options.postHoc.alpha ?? alpha,
        comparisons: allComps,
      };
    } else {
      const allCells: NamedNumericGroup[] = [];
      for (let a = 0; a < nA; a++) {
        for (let b = 0; b < nB; b++) {
          const vals = cellValues[a]![b]!;
          if (vals.length > 0) {
            allCells.push({
              id: `${rowLevels[a]!}::${colLevels[b]!}`,
              name: `${rowLevels[a]!} / ${colLevels[b]!}`,
              values: vals,
            });
          }
        }
      }
      if (allCells.length >= 2) {
        postHoc = runPostHoc(
          allCells,
          { ...options.postHoc, alpha: options.postHoc.alpha ?? alpha },
          { msError: msRes, dfError: dfRes },
        );
      } else {
        postHoc = {
          method: options.postHoc.method,
          family,
          alpha: options.postHoc.alpha ?? alpha,
          comparisons: [],
        };
      }
    }
  }

  return {
    kind: 'two_way_anova',
    method: 'ordinary_type3',
    alpha,
    ssType: isRankDeficient ? 'II' : 'III',
    table,
    effects,
    cellSummaries,
    postHoc,
    rankDeficient: isRankDeficient,
    missingCells,
    aliasedParameters,
    ...(warnings ? { warnings } : {}),
  };
}

/**
 * Convenience wrapper for 2-way Type III ANOVA from a grid `cells[rowIdx][colIdx] = number[]`.
 */
export function twoWayAnovaFromGrid(
  cells: readonly (readonly (readonly (number | null | undefined)[])[])[],
  rowLabels: readonly string[],
  colLabels: readonly string[],
  options: Omit<TwoWayAnovaOptions, 'rowLevels' | 'colLevels'> = {},
): TwoWayAnovaResult {
  const obs: TwoWayObservation[] = [];
  for (let a = 0; a < rowLabels.length; a++) {
    for (let b = 0; b < colLabels.length; b++) {
      const arr = cells[a]?.[b] ?? [];
      for (let k = 0; k < arr.length; k++) {
        const v = arr[k];
        if (typeof v === 'number' && Number.isFinite(v)) {
          obs.push({ y: v, row: rowLabels[a]!, col: colLabels[b]! });
        }
      }
    }
  }
  return twoWayAnovaType3(obs, {
    ...options,
    rowLevels: rowLabels,
    colLevels: colLabels,
  });
}

// ============================================================================
// 2-Way Repeated-Measures ANOVA (rm_row, rm_column mixed; rm_both doubly RM)
// Exact multivariate contrast projections + GG / HF sphericity corrections
// ============================================================================

export interface TwoWayRmMixedInput {
  /** Each entry is one subject belonging to `betweenGroup` with complete vector `withinValues` (length W). */
  subjects: ReadonlyArray<{
    subjectId: string;
    betweenGroup: string;
    withinValues: readonly number[];
  }>;
  betweenLevels?: readonly string[];
  withinLevels: readonly string[];
  /** Which axis is repeated: 'rm_row' means rows are within-subjects; 'rm_column' means columns are within-subjects. */
  method: 'rm_row' | 'rm_column';
  betweenFactorName?: string;
  withinFactorName?: string;
  sphericityCorrection?: SphericityCorrection;
  alpha?: number;
}

/**
 * Mixed (Split-Plot) 2-Way Repeated-Measures ANOVA (1 between-subject factor x 1 within-subject factor).
 * Uses exact sum-to-zero multivariate contrast projections so unbalanced group sizes match R car::Anova(type="III").
 */
export function rmTwoWayMixedAnova(
  input: TwoWayRmMixedInput,
): TwoWayAnovaResult {
  const alpha = input.alpha ?? 0.05;
  const corr: SphericityCorrection = input.sphericityCorrection ?? 'geisser_greenhouse';
  const withinLevels = [...input.withinLevels];
  const W = withinLevels.length;

  const completeSubjects = input.subjects.filter(
    (s) =>
      s.withinValues.length === W &&
      s.withinValues.every((v) => Number.isFinite(v)),
  );

  const betweenLevels = input.betweenLevels
    ? [...input.betweenLevels]
    : Array.from(new Set(completeSubjects.map((s) => s.betweenGroup)));
  const G = betweenLevels.length;

  const grpIdxMap = new Map<string, number>();
  betweenLevels.forEach((lv, i) => grpIdxMap.set(lv, i));

  // Filter subjects to those belonging to declared betweenLevels
  const validSubjects = completeSubjects.filter((s) => grpIdxMap.has(s.betweenGroup));
  const N = validSubjects.length;

  // Cell summaries & per-between-group subject counts
  const cellSummaries: TwoWayAnovaResult['cellSummaries'] = [];
  let hasEmptyBetweenGroup = false;
  for (let g = 0; g < G; g++) {
    const gSubjs = validSubjects.filter((s) => s.betweenGroup === betweenLevels[g]!);
    if (gSubjs.length === 0) hasEmptyBetweenGroup = true;
    for (let w = 0; w < W; w++) {
      const vals = gSubjs.map((s) => s.withinValues[w]!);
      const rowLabel = input.method === 'rm_row' ? withinLevels[w]! : betweenLevels[g]!;
      const colLabel = input.method === 'rm_row' ? betweenLevels[g]! : withinLevels[w]!;
      cellSummaries.push({
        rowLabel,
        groupId: colLabel,
        groupName: colLabel,
        summary: computeDescriptive(vals, {
          groupId: `${rowLabel}::${colLabel}`,
          groupName: `${rowLabel} / ${colLabel}`,
          alpha,
        }),
      });
    }
  }

  if (G < 2 || W < 2 || N <= G || hasEmptyBetweenGroup) {
    return {
      kind: 'two_way_anova',
      method: input.method,
      alpha,
      ssType: 'III',
      table: [],
      effects: [],
      cellSummaries,
    };
  }

  // Design matrix X_B (N x G) with sum-to-zero coding [1, contr.sum(G)]
  // Anchor Y by the first observation so constant non-dyadic values (e.g. 0.1) yield exact zero SS.
  const anchor = validSubjects[0]!.withinValues[0]!;
  const XB = matZeros(N, G);
  const Y = matZeros(N, W);
  const subjMeans = new Float64Array(N);
  let grandSum = 0;

  for (let i = 0; i < N; i++) {
    const s = validSubjects[i]!;
    const gi = grpIdxMap.get(s.betweenGroup)!;
    XB.data[i * G] = 1;
    const cg = contrSumRow(gi, G);
    for (let c = 0; c < G - 1; c++) XB.data[i * G + 1 + c] = cg[c]!;
    let sum = 0;
    for (let w = 0; w < W; w++) {
      const v = s.withinValues[w]! - anchor;
      Y.data[i * W + w] = v;
      sum += v;
    }
    subjMeans[i] = sum / W;
    grandSum += sum;
  }
  const grandMean = grandSum / (N * W);
  let ssScale = 0;
  for (let idx = 0; idx < Y.data.length; idx++) {
    const d = Y.data[idx]! - grandMean;
    ssScale += d * d;
  }
  const ssZeroTol = 1e-24 * ssScale;

  // 1. Between-subjects ANOVA on subject means (scaled by W)
  const XtX = matMulAtB(XB, XB); // G x G
  const XtXInv = invertMatrix(XtX);
  const dfSubj = N - G;
  const dfBetween = G - 1;

  // Scaled subject-sum vector y_sum = sqrt(W) * mean * sqrt(W) = sum / sqrt(W)
  const yProj = new Float64Array(N);
  const sqrtW = Math.sqrt(W);
  for (let i = 0; i < N; i++) yProj[i] = subjMeans[i]! * sqrtW;
  const fullBetween = qrSolveLeastSquares(XB, yProj);
  const ssSubj = fullBetween.rss <= ssZeroTol ? 0 : fullBetween.rss;
  const dropG = new Set<number>();
  for (let c = 1; c < G; c++) dropG.add(c);
  const redBetween = qrSolveLeastSquares(dropColumns(XB, dropG), yProj);
  const rawSsBetween = Math.max(0, redBetween.rss - fullBetween.rss);
  const ssBetween = rawSsBetween <= ssZeroTol ? 0 : rawSsBetween;

  const msBetween = ssBetween / dfBetween;
  const msSubj = ssSubj / dfSubj;
  const fBetween = msSubj > 0 ? msBetween / msSubj : msBetween === 0 ? 0 : Infinity;
  const pBetween = Number.isFinite(fBetween) ? fSf(fBetween, dfBetween, dfSubj) : fBetween === Infinity ? 0 : 1;

  // 2. Within-subjects multivariate linear model Z = Y * C^T (N x (W - 1))
  const C = orthonormalHelmertMatrix(W); // (W - 1) x W
  const Z = matMulABt(Y, C); // N x (W - 1)
  const q = W - 1;

  // B_hat = (XB^T XB)^{-1} XB^T Z  (G x q)
  const XtZ = matMulAtB(XB, Z);
  const Bhat = matMul(XtXInv, XtZ); // G x q
  const Zhat = matMul(XB, Bhat);
  const Resid = matZeros(N, q);
  for (let i = 0; i < Resid.data.length; i++) {
    Resid.data[i] = Z.data[i]! - Zhat.data[i]!;
  }
  const E = matMulAtB(Resid, Resid); // q x q error SSP matrix
  const rawSsWithinErr = matTrace(E);
  const ssWithinErr = rawSsWithinErr <= ssZeroTol ? 0 : rawSsWithinErr;
  const dfWithinErr = q * dfSubj;
  const msWithinErr = ssWithinErr / dfWithinErr;

  // Type III SS for Within-Subjects main effect: H_W = b0^T * (1 / (XtXInv[0,0])) * b0
  const inv00 = XtXInv.data[0]!;
  let ssWithin = 0;
  for (let j = 0; j < q; j++) {
    const b0j = Bhat.data[j]!;
    ssWithin += (b0j * b0j) / inv00;
  }
  if (ssWithin <= ssZeroTol) ssWithin = 0;

  // Type III SS for Interaction: H_GW = B_G^T * (XtXInv[1:, 1:])^{-1} * B_G
  const covG = matZeros(G - 1, G - 1);
  const BG = matZeros(G - 1, q);
  for (let r = 0; r < G - 1; r++) {
    for (let c = 0; c < G - 1; c++) {
      covG.data[r * (G - 1) + c] = XtXInv.data[(r + 1) * G + (c + 1)]!;
    }
    for (let j = 0; j < q; j++) {
      BG.data[r * q + j] = Bhat.data[(r + 1) * q + j]!;
    }
  }
  const covGInv = invertMatrix(covG);
  const Hgw = matMul(matMulAtB(BG, covGInv), BG); // q x q
  const rawSsInteraction = Math.max(0, matTrace(Hgw));
  const ssInteraction = rawSsInteraction <= ssZeroTol ? 0 : rawSsInteraction;

  const dfWithin = q;
  const dfInteraction = (G - 1) * q;
  const msWithin = ssWithin / dfWithin;
  const msInteraction = ssInteraction / dfInteraction;

  const fWithin = msWithinErr > 0 ? msWithin / msWithinErr : msWithin === 0 ? 0 : Infinity;
  const fInter = msWithinErr > 0 ? msInteraction / msWithinErr : msInteraction === 0 ? 0 : Infinity;

  const { epsilonGG, epsilonHF } = computeSphericityFromSSP(E, N, dfSubj);
  const activeEps =
    corr === 'geisser_greenhouse'
      ? epsilonGG
      : corr === 'huynh_feldt'
        ? epsilonHF
        : 1;

  const pWithinUncorr = Number.isFinite(fWithin) ? fSf(fWithin, dfWithin, dfWithinErr) : fWithin === Infinity ? 0 : 1;
  const pWithinCorr = Number.isFinite(fWithin)
    ? fSf(fWithin, dfWithin * activeEps, dfWithinErr * activeEps)
    : fWithin === Infinity
      ? 0
      : 1;
  const pInterUncorr = Number.isFinite(fInter) ? fSf(fInter, dfInteraction, dfWithinErr) : fInter === Infinity ? 0 : 1;
  const pInterCorr = Number.isFinite(fInter)
    ? fSf(fInter, dfInteraction * activeEps, dfWithinErr * activeEps)
    : fInter === Infinity
      ? 0
      : 1;

  const betweenName = input.betweenFactorName ?? (input.method === 'rm_row' ? 'Column Factor' : 'Row Factor');
  const withinName = input.withinFactorName ?? (input.method === 'rm_row' ? 'Row Factor' : 'Column Factor');

  const rowEffect: TwoWayAnovaEffect =
    input.method === 'rm_row'
      ? {
          source: 'row_factor',
          label: withinName,
          ss: ssWithin,
          df: dfWithin,
          ms: msWithin,
          f: fWithin,
          pValue: pWithinCorr,
          partialEtaSquared: ssWithin + ssWithinErr > 0 ? ssWithin / (ssWithin + ssWithinErr) : 0,
          epsilonGG,
          epsilonHF,
          significant: pWithinCorr < alpha,
          stars: formatSignificanceStars(pWithinCorr),
        }
      : {
          source: 'row_factor',
          label: betweenName,
          ss: ssBetween,
          df: dfBetween,
          ms: msBetween,
          f: fBetween,
          pValue: pBetween,
          partialEtaSquared: ssBetween + ssSubj > 0 ? ssBetween / (ssBetween + ssSubj) : 0,
          significant: pBetween < alpha,
          stars: formatSignificanceStars(pBetween),
        };

  const colEffect: TwoWayAnovaEffect =
    input.method === 'rm_row'
      ? {
          source: 'column_factor',
          label: betweenName,
          ss: ssBetween,
          df: dfBetween,
          ms: msBetween,
          f: fBetween,
          pValue: pBetween,
          partialEtaSquared: ssBetween + ssSubj > 0 ? ssBetween / (ssBetween + ssSubj) : 0,
          significant: pBetween < alpha,
          stars: formatSignificanceStars(pBetween),
        }
      : {
          source: 'column_factor',
          label: withinName,
          ss: ssWithin,
          df: dfWithin,
          ms: msWithin,
          f: fWithin,
          pValue: pWithinCorr,
          partialEtaSquared: ssWithin + ssWithinErr > 0 ? ssWithin / (ssWithin + ssWithinErr) : 0,
          epsilonGG,
          epsilonHF,
          significant: pWithinCorr < alpha,
          stars: formatSignificanceStars(pWithinCorr),
        };

  const interEffect: TwoWayAnovaEffect = {
    source: 'interaction',
    label: `${betweenName} × ${withinName}`,
    ss: ssInteraction,
    df: dfInteraction,
    ms: msInteraction,
    f: fInter,
    pValue: pInterCorr,
    partialEtaSquared:
      ssInteraction + ssWithinErr > 0
        ? ssInteraction / (ssInteraction + ssWithinErr)
        : 0,
    epsilonGG,
    epsilonHF,
    significant: pInterCorr < alpha,
    stars: formatSignificanceStars(pInterCorr),
  };

  const subjEffect: TwoWayAnovaEffect = {
    source: 'subject',
    label: 'Subject (Within Group)',
    ss: ssSubj,
    df: dfSubj,
    ms: msSubj,
  };

  const residEffect: TwoWayAnovaEffect = {
    source: 'residual',
    label: 'Residual (Within-Subject)',
    ss: ssWithinErr,
    df: dfWithinErr,
    ms: msWithinErr,
  };

  const effects = [interEffect, rowEffect, colEffect, subjEffect, residEffect];
  const table: AnovaTableRow[] = [
    {
      source: interEffect.label,
      ss: ssInteraction,
      df: dfInteraction,
      ms: msInteraction,
      f: fInter,
      pValue: pInterUncorr,
      correctedDf: dfInteraction * activeEps,
      correctedPValue: pInterCorr,
    },
    {
      source: rowEffect.label,
      ss: rowEffect.ss,
      df: rowEffect.df,
      ms: rowEffect.ms,
      f: rowEffect.f,
      pValue: input.method === 'rm_row' ? pWithinUncorr : pBetween,
      correctedDf: input.method === 'rm_row' ? dfWithin * activeEps : undefined,
      correctedPValue: input.method === 'rm_row' ? pWithinCorr : undefined,
    },
    {
      source: colEffect.label,
      ss: colEffect.ss,
      df: colEffect.df,
      ms: colEffect.ms,
      f: colEffect.f,
      pValue: input.method === 'rm_column' ? pWithinUncorr : pBetween,
      correctedDf: input.method === 'rm_column' ? dfWithin * activeEps : undefined,
      correctedPValue: input.method === 'rm_column' ? pWithinCorr : undefined,
    },
    {
      source: subjEffect.label,
      ss: ssSubj,
      df: dfSubj,
      ms: msSubj,
    },
    {
      source: residEffect.label,
      ss: ssWithinErr,
      df: dfWithinErr,
      ms: msWithinErr,
      correctedDf: dfWithinErr * activeEps,
    },
  ];

  return {
    kind: 'two_way_anova',
    method: input.method,
    alpha,
    ssType: 'III',
    table,
    effects,
    cellSummaries,
  };
}

export interface TwoWayRmBothInput {
  /** subjects[s][rowIdx][colIdx] complete 3D tensor (N x R x C). */
  subjects: readonly (readonly (readonly number[])[])[];
  rowLevels: readonly string[];
  colLevels: readonly string[];
  rowFactorName?: string;
  colFactorName?: string;
  sphericityCorrection?: SphericityCorrection;
  alpha?: number;
}

/**
 * Doubly Repeated-Measures 2-Way ANOVA (both Row and Column factors are within-subjects).
 * Uses exact Kronecker orthonormal contrast projections with per-effect GG & HF sphericity corrections.
 */
export function rmTwoWayBothAnova(input: TwoWayRmBothInput): TwoWayAnovaResult {
  const alpha = input.alpha ?? 0.05;
  const corr: SphericityCorrection = input.sphericityCorrection ?? 'geisser_greenhouse';
  const R = input.rowLevels.length;
  const C = input.colLevels.length;
  const rowFactorName = input.rowFactorName ?? 'Row Factor';
  const colFactorName = input.colFactorName ?? 'Column Factor';

  const valid = input.subjects.filter(
    (s) =>
      s.length === R &&
      s.every((r) => r.length === C && r.every((v) => Number.isFinite(v))),
  );
  const N = valid.length;

  const cellSummaries: TwoWayAnovaResult['cellSummaries'] = [];
  for (let a = 0; a < R; a++) {
    for (let b = 0; b < C; b++) {
      const vals = valid.map((s) => s[a]![b]!);
      cellSummaries.push({
        rowLabel: input.rowLevels[a]!,
        groupId: input.colLevels[b]!,
        groupName: input.colLevels[b]!,
        summary: computeDescriptive(vals, {
          groupId: `${input.rowLevels[a]!}::${input.colLevels[b]!}`,
          groupName: `${input.rowLevels[a]!} / ${input.colLevels[b]!}`,
          alpha,
        }),
      });
    }
  }

  if (N < 2 || R < 2 || C < 2) {
    return {
      kind: 'two_way_anova',
      method: 'rm_both',
      alpha,
      ssType: 'III',
      table: [],
      effects: [],
      cellSummaries,
    };
  }

  // Flatten each subject's R x C observations into row of Y (N x RC), anchored by first observation
  // so constant non-dyadic arrays (e.g. 0.1) yield exact zero sums of squares.
  const anchor = valid[0]![0]![0]!;
  const RC = R * C;
  const Y = matZeros(N, RC);
  let grandSum = 0;
  const subjMeans = new Float64Array(N);
  for (let s = 0; s < N; s++) {
    let ss = 0;
    for (let a = 0; a < R; a++) {
      for (let b = 0; b < C; b++) {
        const v = valid[s]![a]![b]! - anchor;
        Y.data[s * RC + a * C + b] = v;
        ss += v;
      }
    }
    subjMeans[s] = ss / RC;
    grandSum += ss;
  }
  const grandMean = grandSum / (N * RC);
  let ssScale = 0;
  for (let idx = 0; idx < Y.data.length; idx++) {
    const d = Y.data[idx]! - grandMean;
    ssScale += d * d;
  }
  const ssZeroTol = 1e-24 * ssScale;
  let ssSubj = 0;
  for (let s = 0; s < N; s++) {
    const d = subjMeans[s]! - grandMean;
    ssSubj += RC * d * d;
  }
  if (ssSubj <= ssZeroTol) ssSubj = 0;

  const CR = orthonormalHelmertMatrix(R);
  const CC = orthonormalHelmertMatrix(C);
  const uR = matFrom2D([Array.from({ length: R }, () => 1 / Math.sqrt(R))]);
  const uC = matFrom2D([Array.from({ length: C }, () => 1 / Math.sqrt(C))]);

  const evalWithinEffect = (
    M: Matrix,
    source: 'row_factor' | 'column_factor' | 'interaction',
    label: string,
  ): { effect: TwoWayAnovaEffect; row: AnovaTableRow; errRow: AnovaTableRow } => {
    const q = M.rows;
    const Z = matMulABt(Y, M); // N x q
    const zMean = new Float64Array(q);
    for (let s = 0; s < N; s++) {
      for (let j = 0; j < q; j++) zMean[j] = zMean[j]! + Z.data[s * q + j]!;
    }
    for (let j = 0; j < q; j++) zMean[j] = zMean[j]! / N;

    let ssEff = 0;
    for (let j = 0; j < q; j++) ssEff += N * zMean[j]! * zMean[j]!;

    const Zc = matZeros(N, q);
    for (let s = 0; s < N; s++) {
      for (let j = 0; j < q; j++) {
        Zc.data[s * q + j] = Z.data[s * q + j]! - zMean[j]!;
      }
    }
    const E = matMulAtB(Zc, Zc);
    let ssErr = matTrace(E);
    if (ssEff <= ssZeroTol) ssEff = 0;
    if (ssErr <= ssZeroTol) ssErr = 0;
    const df1 = q;
    const df2 = q * (N - 1);
    const msEff = ssEff / df1;
    const msErr = ssErr / df2;
    const f = msErr > 0 ? msEff / msErr : msEff === 0 ? 0 : Infinity;

    const { epsilonGG, epsilonHF } = computeSphericityFromSSP(E, N, N - 1);
    const activeEps =
      corr === 'geisser_greenhouse'
        ? epsilonGG
        : corr === 'huynh_feldt'
          ? epsilonHF
          : 1;
    const pUncorr = Number.isFinite(f) ? fSf(f, df1, df2) : f === Infinity ? 0 : 1;
    const pCorr = Number.isFinite(f)
      ? fSf(f, df1 * activeEps, df2 * activeEps)
      : f === Infinity
        ? 0
        : 1;

    return {
      effect: {
        source,
        label,
        ss: ssEff,
        df: df1,
        ms: msEff,
        f,
        pValue: pCorr,
        partialEtaSquared: ssEff + ssErr > 0 ? ssEff / (ssEff + ssErr) : 0,
        epsilonGG,
        epsilonHF,
        significant: pCorr < alpha,
        stars: formatSignificanceStars(pCorr),
      },
      row: {
        source: label,
        ss: ssEff,
        df: df1,
        ms: msEff,
        f,
        pValue: pUncorr,
        correctedDf: df1 * activeEps,
        correctedPValue: pCorr,
      },
      errRow: {
        source: `Residual (${label} × Subject)`,
        ss: ssErr,
        df: df2,
        ms: msErr,
        correctedDf: df2 * activeEps,
      },
    };
  };

  const resR = evalWithinEffect(kronecker(CR, uC), 'row_factor', rowFactorName);
  const resC = evalWithinEffect(kronecker(uR, CC), 'column_factor', colFactorName);
  const resRC = evalWithinEffect(
    kronecker(CR, CC),
    'interaction',
    `${rowFactorName} × ${colFactorName}`,
  );

  const subjEffect: TwoWayAnovaEffect = {
    source: 'subject',
    label: 'Subject',
    ss: ssSubj,
    df: N - 1,
    ms: ssSubj / (N - 1),
  };

  return {
    kind: 'two_way_anova',
    method: 'rm_both',
    alpha,
    ssType: 'III',
    table: [
      resRC.row,
      resRC.errRow,
      resR.row,
      resR.errRow,
      resC.row,
      resC.errRow,
      { source: 'Subject', ss: ssSubj, df: N - 1, ms: ssSubj / (N - 1) },
    ],
    effects: [resRC.effect, resR.effect, resC.effect, subjEffect],
    cellSummaries,
  };
}
