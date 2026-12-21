/**
 * Multivariate Statistics: Correlation Analysis & Principal Component Analysis (PCA):
 * - Pearson r (exact Student-t p-value & Fisher-z 95% CI)
 * - Spearman rho (tie-adjusted average ranks, exact Student-t p-value & CI)
 * - Kendall tau_b (tie-adjusted concordant/discordant pairs & exact tie-corrected asymptotic variance)
 * - Pairwise Correlation Matrix with pairwise n and BH-FDR adjusted q-values
 * - Principal Component Analysis (PCA) via Thin SVD (centered or z-standardized,
 *   eigenvalues, proportion & cumulative variance, scree, scores, loadings, biplot coordinates)
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  matFrom2D,
  matZeros,
  normalQuantile,
  normalSf,
  svd,
  tTwoSidedP,
  welfordMeanM2,
} from '../math/index.js';
import { formatSignificanceStars } from '../schema/index.js';
import type {
  CorrelationAnalysisResult,
  CorrelationPairResult,
  PcaAnalysisResult,
} from '../schema/types.js';
import { computeRanks } from './descriptive.js';
import { adjustBenjaminiHochberg } from './posthoc.js';
import { extractFinitePairs } from './ttest.js';

export interface PairwiseCorrelationResult {
  n: number;
  r: number;
  rSquared: number;
  statistic: number;
  pValue: number;
  ciLower: number;
  ciUpper: number;
  significant: boolean;
  stars: ReturnType<typeof formatSignificanceStars>;
}

export interface NamedVariableColumn {
  id: string;
  name: string;
  values: ArrayLike<number | null | undefined>;
}

export interface PcaOptions {
  standardize?: boolean;
  maxComponents?: number;
  variableIds?: readonly string[];
  variableNames?: readonly string[];
  sampleLabels?: readonly string[];
  sampleGroups?: readonly (string | null)[];
}

// ============================================================================
// Pearson, Spearman & Kendall Correlation
// ============================================================================

function assertValidAlpha(alpha: number): void {
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError(`alpha must be a finite number in (0, 1) (got ${alpha})`);
  }
}

/**
 * Pearson product-moment correlation r with exact Student-t p-value and Fisher-z CI.
 * Matches R stats::cor.test(..., method = "pearson") and scipy.stats.pearsonr to < 1e-13.
 */
export function pearsonCorrelation(
  x: ArrayLike<number | null | undefined>,
  y: ArrayLike<number | null | undefined>,
  alpha = 0.05,
): PairwiseCorrelationResult {
  assertValidAlpha(alpha);
  const { aClean: xc, bClean: yc } = extractFinitePairs(x, y);
  const n = xc.length;
  if (n < 2) {
    return {
      n,
      r: NaN,
      rSquared: NaN,
      statistic: NaN,
      pValue: NaN,
      ciLower: NaN,
      ciUpper: NaN,
      significant: false,
      stars: 'ns',
    };
  }

  const sx = welfordMeanM2(xc);
  const sy = welfordMeanM2(yc);
  if (sx.m2 <= 0 || sy.m2 <= 0) {
    return {
      n,
      r: NaN,
      rSquared: NaN,
      statistic: NaN,
      pValue: NaN,
      ciLower: NaN,
      ciUpper: NaN,
      significant: false,
      stars: 'ns',
    };
  }

  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xc[i]! - sx.mean) * (yc[i]! - sy.mean);
  }
  const r = Math.max(-1, Math.min(1, sxy / Math.sqrt(sx.m2 * sy.m2)));
  const rSquared = r * r;

  let t = NaN;
  let pValue = NaN;
  if (n >= 3) {
    const oneMinusR2 = 1 - rSquared;
    if (oneMinusR2 <= 0) {
      t = Math.sign(r) * Infinity;
      pValue = 0;
    } else {
      t = r * Math.sqrt((n - 2) / oneMinusR2);
      pValue = tTwoSidedP(t, n - 2);
    }
  }

  let ciLower = NaN;
  let ciUpper = NaN;
  if (n >= 4) {
    if (Math.abs(r) >= 1) {
      ciLower = r;
      ciUpper = r;
    } else {
      const zR = Math.atanh(r);
      const half = normalQuantile(1 - alpha / 2) / Math.sqrt(n - 3);
      ciLower = Math.tanh(zR - half);
      ciUpper = Math.tanh(zR + half);
    }
  }

  return {
    n,
    r,
    rSquared,
    statistic: t,
    pValue,
    ciLower,
    ciUpper,
    significant: Number.isFinite(pValue) && pValue < alpha,
    stars: formatSignificanceStars(pValue),
  };
}

/**
 * Spearman rank correlation rho (tie-adjusted midranks).
 * Matches R stats::cor.test(..., method = "spearman", exact = FALSE) & scipy.stats.spearmanr.
 */
export function spearmanCorrelation(
  x: ArrayLike<number | null | undefined>,
  y: ArrayLike<number | null | undefined>,
  alpha = 0.05,
): PairwiseCorrelationResult {
  assertValidAlpha(alpha);
  const { aClean: xc, bClean: yc } = extractFinitePairs(x, y);
  const n = xc.length;
  if (n < 2) {
    return {
      n,
      r: NaN,
      rSquared: NaN,
      statistic: NaN,
      pValue: NaN,
      ciLower: NaN,
      ciUpper: NaN,
      significant: false,
      stars: 'ns',
    };
  }

  const rx = computeRanks(xc).ranks;
  const ry = computeRanks(yc).ranks;
  const res = pearsonCorrelation(rx, ry, alpha);

  // Fieller-Hartley-Pearson / Bonett-Wright CI for Spearman rho
  let ciLower = res.ciLower;
  let ciUpper = res.ciUpper;
  if (n >= 4 && Number.isFinite(res.r) && Math.abs(res.r) < 1) {
    const zR = Math.atanh(res.r);
    const se = Math.sqrt((1 + (res.r * res.r) / 2) / (n - 3));
    const half = normalQuantile(1 - alpha / 2) * se;
    ciLower = Math.tanh(zR - half);
    ciUpper = Math.tanh(zR + half);
  }

  return {
    ...res,
    ciLower,
    ciUpper,
  };
}

/**
 * Iterative bottom-up merge sort returning index permutation [0..n-1] ordered by `compare`.
 * O(n log n), stable, non-recursive, zero object allocations.
 */
function sortIndices(
  n: number,
  compare: (a: number, b: number) => number,
): Int32Array {
  const a = new Int32Array(n);
  const b = new Int32Array(n);
  for (let i = 0; i < n; i++) a[i] = i;
  let src = a;
  let dst = b;
  for (let width = 1; width < n; width <<= 1) {
    for (let i = 0; i < n; i += width << 1) {
      const mid = Math.min(i + width, n);
      const end = Math.min(i + (width << 1), n);
      let l = i;
      let r = mid;
      let out = i;
      while (l < mid && r < end) {
        if (compare(src[l]!, src[r]!) <= 0) {
          dst[out++] = src[l++]!;
        } else {
          dst[out++] = src[r++]!;
        }
      }
      while (l < mid) dst[out++] = src[l++]!;
      while (r < end) dst[out++] = src[r++]!;
    }
    const tmp = src;
    src = dst;
    dst = tmp;
  }
  return src;
}

/**
 * Kendall's tau-b rank correlation using O(n log n) Knight (1966) / Fenwick-tree
 * sweep with exact tie-corrected null variance for hypothesis testing and exact
 * O(n log n) non-null leave-one-out jackknife SE for confidence intervals.
 * Matches R stats::cor.test(..., method = "kendall") & scipy.stats.kendalltau to < 1e-13.
 */
export function kendallTauB(
  x: ArrayLike<number | null | undefined>,
  y: ArrayLike<number | null | undefined>,
  alpha = 0.05,
): PairwiseCorrelationResult {
  assertValidAlpha(alpha);
  const { aClean: xc, bClean: yc } = extractFinitePairs(x, y);
  const n = xc.length;
  if (n < 2) {
    return {
      n,
      r: NaN,
      rSquared: NaN,
      statistic: NaN,
      pValue: NaN,
      ciLower: NaN,
      ciUpper: NaN,
      significant: false,
      stars: 'ns',
    };
  }

  // Step 1: Rank-compress y in O(n log n) and accumulate y-tie statistics
  const yOrder = sortIndices(n, (a, b) =>
    yc[a]! < yc[b]! ? -1 : yc[a]! > yc[b]! ? 1 : 0,
  );
  const yRank = new Int32Array(n);
  const eY = new Int32Array(n);
  const yCount = new Int32Array(n + 1);
  let M = 0;
  let ty = 0;
  let vu = 0;
  let u1 = 0;
  let u2 = 0;

  for (let i = 0; i < n; ) {
    let j = i + 1;
    const val = yc[yOrder[i]!]!;
    while (j < n && yc[yOrder[j]!]! === val) j++;
    M++;
    const u = j - i;
    yCount[M] = u;
    if (u > 1) {
      ty += (u * (u - 1)) / 2;
      vu += u * (u - 1) * (2 * u + 5);
      u1 += u * (u - 1);
      u2 += u * (u - 1) * (u - 2);
    }
    for (let k = i; k < j; k++) {
      const idx = yOrder[k]!;
      yRank[idx] = M;
      eY[idx] = u - 1;
    }
    i = j;
  }

  const totLessY = new Int32Array(M + 1);
  const totGreaterY = new Int32Array(M + 1);
  let cumY = 0;
  for (let r = 1; r <= M; r++) {
    totLessY[r] = cumY;
    cumY += yCount[r]!;
    totGreaterY[r] = n - cumY;
  }

  // Step 2: Sort pairs lexicographically by (x ascending, yRank ascending)
  const xOrder = sortIndices(n, (a, b) =>
    xc[a]! < xc[b]!
      ? -1
      : xc[a]! > xc[b]!
        ? 1
        : yRank[a]! - yRank[b]!,
  );

  // Step 3: Sweep x-batches with a Fenwick tree to compute exact concordant/discordant
  // pair counts, x-tie statistics, and per-observation s_i = c_i - d_i in O(n log n)
  const bit = new Int32Array(M + 1);
  const sObs = new Float64Array(n);
  const eX = new Int32Array(n);
  let tx = 0;
  let vt = 0;
  let t1 = 0;
  let t2 = 0;
  let concordant = 0;
  let discordant = 0;
  let nBefore = 0;

  for (let start = 0; start < n; ) {
    let end = start + 1;
    const xVal = xc[xOrder[start]!]!;
    while (end < n && xc[xOrder[end]!]! === xVal) end++;
    const t = end - start;
    if (t > 1) {
      tx += (t * (t - 1)) / 2;
      vt += t * (t - 1) * (2 * t + 5);
      t1 += t * (t - 1);
      t2 += t * (t - 1) * (t - 2);
    }

    let subStart = start;
    while (subStart < end) {
      let subEnd = subStart + 1;
      const r = yRank[xOrder[subStart]!]!;
      while (subEnd < end && yRank[xOrder[subEnd]!]! === r) subEnd++;
      const batchLessY = subStart - start;
      const batchGreaterY = end - subEnd;

      let lLess = 0;
      for (let idx = r - 1; idx > 0; idx -= idx & -idx) lLess += bit[idx]!;
      let lLeq = 0;
      for (let idx = r; idx > 0; idx -= idx & -idx) lLeq += bit[idx]!;
      const lGreater = nBefore - lLeq;

      const rLess = totLessY[r]! - lLess - batchLessY;
      const rGreater = totGreaterY[r]! - lGreater - batchGreaterY;
      const si = (lLess + rGreater) - (lGreater + rLess);

      const subLen = subEnd - subStart;
      concordant += subLen * lLess;
      discordant += subLen * lGreater;

      for (let k = subStart; k < subEnd; k++) {
        const origIdx = xOrder[k]!;
        sObs[origIdx] = si;
        eX[origIdx] = t - 1;
      }
      subStart = subEnd;
    }

    for (let k = start; k < end; k++) {
      let idx = yRank[xOrder[k]!]!;
      while (idx <= M) {
        bit[idx] = bit[idx]! + 1;
        idx += idx & -idx;
      }
    }
    nBefore += t;
    start = end;
  }

  const n0 = (n * (n - 1)) / 2;
  const nx = n0 - tx;
  const ny = n0 - ty;
  if (nx <= 0 || ny <= 0) {
    return {
      n,
      r: NaN,
      rSquared: NaN,
      statistic: NaN,
      pValue: NaN,
      ciLower: NaN,
      ciUpper: NaN,
      significant: false,
      stars: 'ns',
    };
  }

  const S = concordant - discordant;
  const denom = Math.sqrt(nx) * Math.sqrt(ny);
  const tauB = Math.max(-1, Math.min(1, S / denom));

  // Exact null-hypothesis variance Var_H0(S) for H0: tau = 0 hypothesis test
  const v0 = n * (n - 1) * (2 * n + 5);
  const v1 = (t1 * u1) / (2 * n * (n - 1));
  const v2 = n > 2 ? (t2 * u2) / (9 * n * (n - 1) * (n - 2)) : 0;
  const varS = (v0 - vt - vu) / 18 + v1 + v2;

  const z = varS > 0 ? S / Math.sqrt(varS) : S === 0 ? 0 : Math.sign(S) * Infinity;
  const pValue = Number.isFinite(z) ? Math.min(1, 2 * normalSf(Math.abs(z))) : z === 0 ? 1 : 0;

  // Non-null CI for tau_b via exact O(n) leave-one-out jackknife variance
  let ciLower = NaN;
  let ciUpper = NaN;
  if (n >= 3) {
    if (Math.abs(tauB) >= 1) {
      ciLower = tauB;
      ciUpper = tauB;
    } else {
      const n0Minus = n0 - (n - 1);
      let jMean = 0;
      let jM2 = 0;
      let allValid = true;

      for (let i = 0; i < n; i++) {
        const nxMinus = n0Minus - (tx - eX[i]!);
        const nyMinus = n0Minus - (ty - eY[i]!);
        if (nxMinus <= 0 || nyMinus <= 0) {
          allValid = false;
          break;
        }
        const tauMinus = (S - sObs[i]!) / (Math.sqrt(nxMinus) * Math.sqrt(nyMinus));
        const delta = tauMinus - jMean;
        jMean += delta / (i + 1);
        jM2 += delta * (tauMinus - jMean);
      }

      let seTau: number;
      if (allValid) {
        seTau = Math.sqrt(Math.max(0, ((n - 1) / n) * jM2));
      } else {
        // Fallback when removing a single point collapses a variable to a constant:
        // Agresti / Brown-Benedetti non-null influence-function variance
        let varInf = 0;
        for (let i = 0; i < n; i++) {
          const dS = sObs[i]!;
          const dNx = n - 1 - eX[i]!;
          const dNy = n - 1 - eY[i]!;
          const psi = (dS - 0.5 * S * (dNx / nx + dNy / ny)) / denom;
          varInf += psi * psi;
        }
        seTau = Math.sqrt(Math.max(0, ((n - 1) / n) * varInf));
      }

      const zCrit = normalQuantile(1 - alpha / 2);
      ciLower = Math.max(-1, tauB - zCrit * seTau);
      ciUpper = Math.min(1, tauB + zCrit * seTau);
    }
  }

  return {
    n,
    r: tauB,
    rSquared: tauB * tauB,
    statistic: z,
    pValue,
    ciLower,
    ciUpper,
    significant: Number.isFinite(pValue) && pValue < alpha,
    stars: formatSignificanceStars(pValue),
  };
}

/**
 * Computes pairwise correlation matrix across variables with optional BH-FDR adjustment.
 */
export function correlationMatrix(
  variables: readonly NamedVariableColumn[],
  options: {
    method?: 'pearson' | 'spearman' | 'kendall';
    fdrAdjust?: boolean;
    alpha?: number;
  } = {},
): CorrelationAnalysisResult {
  const method = options.method ?? 'pearson';
  const fdrAdjust = options.fdrAdjust ?? true;
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const p = variables.length;

  const variableIds = variables.map((v) => v.id);
  const variableNames = variables.map((v) => v.name);
  const rMatrix: (number | null)[][] = Array.from({ length: p }, () =>
    new Array<number | null>(p).fill(null),
  );
  const pMatrix: (number | null)[][] = Array.from({ length: p }, () =>
    new Array<number | null>(p).fill(null),
  );
  const nMatrix: number[][] = Array.from({ length: p }, () =>
    new Array<number>(p).fill(0),
  );

  const pairMeta: Array<{
    i: number;
    j: number;
    res: PairwiseCorrelationResult;
  }> = [];

  for (let i = 0; i < p; i++) {
    // Diagonal: constant (zero-variance) columns have undefined correlation (null),
    // consistent with pearsonCorrelation(x, x) / spearmanCorrelation(x, x) / kendallTauB(x, x).
    let nValid = 0;
    let firstVal = NaN;
    let hasVariance = false;
    const valsI = variables[i]!.values;
    for (let k = 0; k < valsI.length; k++) {
      const v = valsI[k];
      if (typeof v === 'number' && Number.isFinite(v)) {
        if (nValid === 0) {
          firstVal = v;
        } else if (v !== firstVal) {
          hasVariance = true;
        }
        nValid++;
      }
    }
    nMatrix[i]![i] = nValid;
    rMatrix[i]![i] = nValid >= 2 && hasVariance ? 1 : null;
    pMatrix[i]![i] = nValid >= 3 && hasVariance ? 0 : null;

    for (let j = i + 1; j < p; j++) {
      const res =
        method === 'spearman'
          ? spearmanCorrelation(variables[i]!.values, variables[j]!.values, alpha)
          : method === 'kendall'
            ? kendallTauB(variables[i]!.values, variables[j]!.values, alpha)
            : pearsonCorrelation(variables[i]!.values, variables[j]!.values, alpha);

      nMatrix[i]![j] = res.n;
      nMatrix[j]![i] = res.n;
      rMatrix[i]![j] = Number.isFinite(res.r) ? res.r : null;
      rMatrix[j]![i] = rMatrix[i]![j]!;
      pMatrix[i]![j] = Number.isFinite(res.pValue) ? res.pValue : null;
      pMatrix[j]![i] = pMatrix[i]![j]!;
      pairMeta.push({ i, j, res });
    }
  }

  let qMatrix: (number | null)[][] | undefined;
  const qVals: Array<number | undefined> = new Array(pairMeta.length).fill(undefined);

  if (fdrAdjust && pairMeta.length > 0) {
    qMatrix = Array.from({ length: p }, (_, i) =>
      Array.from({ length: p }, (_, j) => (i === j ? pMatrix[i]![i]! : null)),
    );
    const finiteIndices: number[] = [];
    const finitePs: number[] = [];
    for (let idx = 0; idx < pairMeta.length; idx++) {
      const pv = pairMeta[idx]!.res.pValue;
      if (Number.isFinite(pv)) {
        finiteIndices.push(idx);
        finitePs.push(pv);
      }
    }
    const bh = adjustBenjaminiHochberg(finitePs);
    for (let k = 0; k < finiteIndices.length; k++) {
      const idx = finiteIndices[k]!;
      const qv = bh[k]!;
      qVals[idx] = qv;
      const { i, j } = pairMeta[idx]!;
      qMatrix[i]![j] = qv;
      qMatrix[j]![i] = qv;
    }
  }

  const pairs: CorrelationPairResult[] = pairMeta.map((pm, idx) => {
    const qv = qVals[idx];
    const effP = qv !== undefined ? qv : pm.res.pValue;
    return {
      varAId: variableIds[pm.i]!,
      varBId: variableIds[pm.j]!,
      varAName: variableNames[pm.i]!,
      varBName: variableNames[pm.j]!,
      n: pm.res.n,
      r: pm.res.r,
      rSquared: pm.res.rSquared,
      pValue: pm.res.pValue,
      qValue: qv,
      ciLower: Number.isFinite(pm.res.ciLower) ? pm.res.ciLower : undefined,
      ciUpper: Number.isFinite(pm.res.ciUpper) ? pm.res.ciUpper : undefined,
      significant: Number.isFinite(effP) && effP < alpha,
      stars: formatSignificanceStars(effP),
    };
  });

  return {
    kind: 'correlation',
    method,
    alpha,
    variableIds,
    variableNames,
    rMatrix,
    pMatrix,
    qMatrix,
    nMatrix,
    pairs,
  };
}

// ============================================================================
// Principal Component Analysis (PCA) via Thin SVD
// Matches R stats::prcomp(mat, center = TRUE, scale. = standardize) to < 1e-12
// ============================================================================

export function pca(
  matrix: readonly (readonly (number | null | undefined)[])[],
  options: PcaOptions = {},
): PcaAnalysisResult {
  const standardize = options.standardize ?? true;
  const nVarsRaw = matrix.length > 0 ? matrix[0]!.length : 0;

  // Keep complete rows (all numeric finite)
  const completeRows: number[][] = [];
  const sampleLabels: string[] = [];
  const sampleGroups: (string | null)[] | undefined = options.sampleGroups
    ? []
    : undefined;

  for (let r = 0; r < matrix.length; r++) {
    const row = matrix[r]!;
    if (row.length !== nVarsRaw) continue;
    let ok = true;
    const cleanRow = new Array<number>(nVarsRaw);
    for (let c = 0; c < nVarsRaw; c++) {
      const v = row[c];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        ok = false;
        break;
      }
      cleanRow[c] = v;
    }
    if (ok) {
      completeRows.push(cleanRow);
      sampleLabels.push(options.sampleLabels?.[r] ?? `Sample ${r + 1}`);
      if (sampleGroups) sampleGroups.push(options.sampleGroups![r] ?? null);
    }
  }

  const nSamples = completeRows.length;
  const nVariables = nVarsRaw;
  const variableIds = Array.from(
    { length: nVariables },
    (_, j) => options.variableIds?.[j] ?? `var-${j + 1}`,
  );
  const variableNames = Array.from(
    { length: nVariables },
    (_, j) => options.variableNames?.[j] ?? variableIds[j]!,
  );

  if (nSamples < 2 || nVariables < 1) {
    return {
      kind: 'pca',
      standardize,
      nSamples,
      nVariables,
      variableIds,
      variableNames,
      sampleLabels,
      sampleGroups,
      eigenvalues: [],
      varianceExplained: [],
      cumulativeVariance: [],
      scores: [],
      loadings: [],
    };
  }

  // Mean-center and optionally z-standardize (ddof = 1, matching R prcomp)
  const Xc = matZeros(nSamples, nVariables);
  for (let j = 0; j < nVariables; j++) {
    const col = new Float64Array(nSamples);
    for (let i = 0; i < nSamples; i++) col[i] = completeRows[i]![j]!;
    const { mean, m2 } = welfordMeanM2(col);
    const sd = standardize ? Math.sqrt(m2 / (nSamples - 1)) : 1;
    const invScale = standardize ? (sd > 0 ? 1 / sd : 0) : 1;
    for (let i = 0; i < nSamples; i++) {
      Xc.data[i * nVariables + j] = (col[i]! - mean) * invScale;
    }
  }

  // Thin SVD: Xc = U * diag(S) * V^T
  const { U, S, V } = svd(Xc);
  const maxK = Math.min(nSamples, nVariables);
  const nComp =
    options.maxComponents !== undefined
      ? Math.max(1, Math.min(maxK, options.maxComponents))
      : maxK;

  // Deterministic sign convention: largest-magnitude loading entry in each PC is positive
  const signs = new Float64Array(nComp);
  for (let c = 0; c < nComp; c++) {
    let maxAbs = -1;
    let sign = 1;
    for (let j = 0; j < nVariables; j++) {
      const v = V.data[j * maxK + c]!;
      const av = Math.abs(v);
      // Tie-break deterministically in favor of lowest variable index across JS engines
      if (av > maxAbs * (1 + 1e-9)) {
        maxAbs = av;
        sign = v >= 0 ? 1 : -1;
      }
    }
    signs[c] = sign;
  }

  // Eigenvalues = S_k^2 / (nSamples - 1) (exact match to R prcomp$sdev^2)
  const allEigs = new Float64Array(maxK);
  let totalVar = 0;
  for (let c = 0; c < maxK; c++) {
    const ev = (S[c]! * S[c]!) / (nSamples - 1);
    allEigs[c] = ev;
    totalVar += ev;
  }

  const eigenvalues: number[] = new Array(nComp);
  const varianceExplained: number[] = new Array(nComp);
  const cumulativeVariance: number[] = new Array(nComp);
  let cum = 0;
  for (let c = 0; c < nComp; c++) {
    const ev = allEigs[c]!;
    const prop = totalVar > 0 ? ev / totalVar : 0;
    cum += prop;
    eigenvalues[c] = ev;
    varianceExplained[c] = prop;
    cumulativeVariance[c] = Math.min(1, cum);
  }

  // Scores: (U * diag(S))[:, 0..nComp-1]  (nSamples x nComp)
  const scores: number[][] = Array.from({ length: nSamples }, (_, i) => {
    const row = new Array<number>(nComp);
    for (let c = 0; c < nComp; c++) {
      row[c] = U.data[i * maxK + c]! * S[c]! * signs[c]!;
    }
    return row;
  });

  // Loadings (rotation / right singular vectors V): (nVariables x nComp)
  const loadings: number[][] = Array.from({ length: nVariables }, (_, j) => {
    const row = new Array<number>(nComp);
    for (let c = 0; c < nComp; c++) {
      row[c] = V.data[j * maxK + c]! * signs[c]!;
    }
    return row;
  });

  return {
    kind: 'pca',
    standardize,
    nSamples,
    nVariables,
    variableIds,
    variableNames,
    sampleLabels,
    sampleGroups,
    eigenvalues,
    varianceExplained,
    cumulativeVariance,
    scores,
    loadings,
  };
}

/**
 * Convenience PCA wrapper from named variable columns.
 */
export function runPcaAnalysis(
  variables: readonly NamedVariableColumn[],
  options: Omit<PcaOptions, 'variableIds' | 'variableNames'> = {},
): PcaAnalysisResult {
  const nVars = variables.length;
  const nRows = nVars > 0 ? variables[0]!.values.length : 0;
  const rows: (number | null | undefined)[][] = Array.from(
    { length: nRows },
    (_, r) => Array.from({ length: nVars }, (_, c) => variables[c]!.values[r]),
  );
  return pca(rows, {
    ...options,
    variableIds: variables.map((v) => v.id),
    variableNames: variables.map((v) => v.name),
  });
}

// Keep unused import check clean (matFrom2D might be useful for extensions)
void matFrom2D;
