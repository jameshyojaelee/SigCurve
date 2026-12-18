/**
 * Complete Post-Hoc Multiple Comparisons & P-Value Adjustment Suite (all 9 methods / 10 specs):
 * 1. Tukey HSD (exact Studentized range Q_{k, df})
 * 2. Dunnett (exact Dunnett multivariate-t integral supporting unequal group sizes)
 * 3. Sidak
 * 4. Holm-Sidak
 * 5. Bonferroni
 * 6. Games-Howell (unequal variances, Welch-Satterthwaite df + Studentized range)
 * 7. Dunnett T3 (unequal variances, Welch-Satterthwaite df + Studentized Maximum Modulus)
 * 8. Dunn's (nonparametric rank-sum post-hoc for Kruskal-Wallis & Friedman)
 * 9. FDR: Benjamini-Hochberg (BH) & Benjamini-Krieger-Yekutieli (BKY) 2-stage adaptive step-up
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  SQRT_2,
  dunnettQuantile,
  dunnettSf,
  normalSf,
  smmQuantile,
  smmSf,
  studentizedRangeQuantile,
  studentizedRangeSf,
  tQuantile,
  tTwoSidedP,
  welfordMeanM2,
} from '../math/index.js';
import { formatSignificanceStars } from '../schema/index.js';
import type {
  PostHocComparison,
  PostHocFamily,
  PostHocMethod,
  PostHocResult,
  PostHocSpec,
} from '../schema/types.js';
import {
  cleanFinite,
  computeRanks,
  type NamedNumericGroup,
} from './descriptive.js';

// ============================================================================
// Standalone P-Value / Q-Value Multiplicity Adjustments
// ============================================================================

/** Bonferroni adjusted p-values: min(1, m * p_i). */
export function adjustBonferroni(pValues: ArrayLike<number>): number[] {
  const m = pValues.length;
  const out = new Array<number>(m);
  for (let i = 0; i < m; i++) {
    const p = pValues[i]!;
    out[i] = Number.isNaN(p) ? NaN : Math.min(1, Math.max(0, p * m));
  }
  return out;
}

/** Sidak adjusted p-values: 1 - (1 - p_i)^m (cancellation-free via expm1/log1p). */
export function adjustSidak(pValues: ArrayLike<number>): number[] {
  const m = pValues.length;
  const out = new Array<number>(m);
  for (let i = 0; i < m; i++) {
    const p = pValues[i]!;
    if (Number.isNaN(p)) {
      out[i] = NaN;
    } else if (p <= 0) {
      out[i] = 0;
    } else if (p >= 1) {
      out[i] = 1;
    } else {
      out[i] = Math.min(1, Math.max(0, -Math.expm1(m * Math.log1p(-p))));
    }
  }
  return out;
}

/** Holm step-down Bonferroni adjusted p-values (matches R p.adjust(..., method="holm")). */
export function adjustHolm(pValues: ArrayLike<number>): number[] {
  const m = pValues.length;
  const out = new Array<number>(m);
  if (m === 0) return out;

  const order = Array.from({ length: m }, (_, i) => i);
  order.sort((a, b) => pValues[a]! - pValues[b]!);

  let runningMax = 0;
  for (let i = 0; i < m; i++) {
    const idx = order[i]!;
    const val = Math.min(1, (m - i) * pValues[idx]!);
    if (val > runningMax) runningMax = val;
    out[idx] = runningMax;
  }
  return out;
}

/** Holm-Sidak step-down adjusted p-values (matches statsmodels multipletests method="holm-sidak"). */
export function adjustHolmSidak(pValues: ArrayLike<number>): number[] {
  const m = pValues.length;
  const out = new Array<number>(m);
  if (m === 0) return out;

  const order = Array.from({ length: m }, (_, i) => i);
  order.sort((a, b) => pValues[a]! - pValues[b]!);

  let runningMax = 0;
  for (let i = 0; i < m; i++) {
    const idx = order[i]!;
    const p = pValues[idx]!;
    let val: number;
    if (p <= 0) val = 0;
    else if (p >= 1) val = 1;
    else val = -Math.expm1((m - i) * Math.log1p(-p));
    val = Math.min(1, Math.max(0, val));
    if (val > runningMax) runningMax = val;
    out[idx] = runningMax;
  }
  return out;
}

/**
 * Benjamini-Hochberg (1995) step-up FDR q-values.
 * Exact match to R p.adjust(..., method="BH") and scipy.stats.false_discovery_control(..., method="bh").
 */
export function adjustBenjaminiHochberg(pValues: ArrayLike<number>): number[] {
  const m = pValues.length;
  const out = new Array<number>(m);
  if (m === 0) return out;

  const order = Array.from({ length: m }, (_, i) => i);
  order.sort((a, b) => pValues[a]! - pValues[b]!);

  let runningMin = 1;
  for (let i = m - 1; i >= 0; i--) {
    const idx = order[i]!;
    const val = (pValues[idx]! * m) / (i + 1);
    if (val < runningMin) runningMin = val;
    out[idx] = Math.min(1, Math.max(0, runningMin));
  }
  return out;
}

export interface BkyFdrResult {
  qValues: number[];
  discoveries: boolean[];
  m0Hat: number;
  qTarget: number;
}

/**
 * Benjamini-Krieger-Yekutieli (2006) two-stage linear step-up adaptive FDR.
 * Stage 1 runs BH at q' = q/(1+q) to estimate m0_hat = m - r1;
 * Stage 2 scales BH q-values by (m0_hat / m) * (1 + q) (exact match to statsmodels fdr_tsbky).
 */
export function adjustBenjaminiKriegerYekutieli(
  pValues: ArrayLike<number>,
  q = 0.05,
): BkyFdrResult {
  const m = pValues.length;
  if (m === 0) {
    return { qValues: [], discoveries: [], m0Hat: 0, qTarget: q };
  }

  const bh = adjustBenjaminiHochberg(pValues);
  const order = Array.from({ length: m }, (_, i) => i);
  order.sort((a, b) => pValues[a]! - pValues[b]!);

  const qPrime = q / (1 + q);
  let r1 = 0;
  for (let i = 0; i < m; i++) {
    if (pValues[order[i]!]! <= ((i + 1) / m) * qPrime) {
      r1 = i + 1;
    }
  }
  const m0Hat = m - r1;

  const qValues = new Array<number>(m);
  const discoveries = new Array<boolean>(m);
  if (m0Hat === 0) {
    for (let i = 0; i < m; i++) {
      qValues[i] = 0;
      discoveries[i] = true;
    }
  } else {
    const factor = (m0Hat / m) * (1 + q);
    for (let i = 0; i < m; i++) {
      const qi = Math.min(1, Math.max(0, bh[i]! * factor));
      qValues[i] = qi;
      discoveries[i] = qi <= q;
    }
  }

  return { qValues, discoveries, m0Hat, qTarget: q };
}

// ============================================================================
// Pairwise / Family Post-Hoc Engine
// ============================================================================

export interface GroupStatsInput {
  id: string;
  name: string;
  n: number;
  mean: number;
  variance: number;
}

export interface PostHocOverrideContext {
  /** Override pooled MSE (e.g. from 2-way ANOVA or RM-ANOVA error term). */
  msError?: number;
  /** Override pooled error df. */
  dfError?: number;
  /** Optional slice label (e.g. row/column factor level in 2-way post-hoc). */
  sliceLabel?: string;
  /** Optional covariance matrix for REML marginal means contrasts. */
  covMatrix?: number[][];
  /** Optional per-pair Satterthwaite df callback for REML contrasts. */
  pairDf?: (idxA: number, idxB: number) => number;
}

function summarizeGroupInputs(
  groups: readonly NamedNumericGroup[],
): { stats: GroupStatsInput[]; cleanArrays: Float64Array[] } {
  const stats: GroupStatsInput[] = [];
  const cleanArrays: Float64Array[] = [];
  for (const g of groups) {
    const arr = cleanFinite(g.values);
    cleanArrays.push(arr);
    const { n, mean, m2 } = welfordMeanM2(arr);
    stats.push({
      id: g.id,
      name: g.name,
      n,
      mean,
      variance: n >= 2 ? m2 / (n - 1) : 0,
    });
  }
  return { stats, cleanArrays };
}

function resolvePairs(
  groups: readonly GroupStatsInput[],
  family: PostHocFamily,
  controlGroupId?: string,
  selectedPairs?: ReadonlyArray<readonly [string, string]>,
): Array<[number, number]> {
  const k = groups.length;
  const pairs: Array<[number, number]> = [];

  if (family === 'vs_control') {
    let ctrlIdx = controlGroupId
      ? groups.findIndex((g) => g.id === controlGroupId)
      : 0;
    if (ctrlIdx < 0) ctrlIdx = 0;
    for (let i = 0; i < k; i++) {
      if (i !== ctrlIdx) pairs.push([i, ctrlIdx]);
    }
    return pairs;
  }

  if (family === 'selected_pairs' && selectedPairs && selectedPairs.length > 0) {
    const idMap = new Map<string, number>();
    groups.forEach((g, idx) => idMap.set(g.id, idx));
    for (const [idA, idB] of selectedPairs) {
      const i = idMap.get(idA);
      const j = idMap.get(idB);
      if (i !== undefined && j !== undefined && i !== j) {
        pairs.push([i, j]);
      }
    }
    return pairs;
  }

  // Default: all_pairs (i < j, diff = mean_i - mean_j or j - i)
  // Note: R's TukeyHSD computes diff = G_j - G_i for j > i; magnitude & p-value are identical,
  // and we match the explicit groupAName - groupBName convention cleanly.
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      pairs.push([i, j]);
    }
  }
  return pairs;
}

function pooledErrorFromStats(
  stats: readonly GroupStatsInput[],
  ctx?: PostHocOverrideContext,
): { msError: number; dfError: number } {
  if (ctx?.msError !== undefined && ctx?.dfError !== undefined) {
    return { msError: ctx.msError, dfError: ctx.dfError };
  }
  let ssW = 0;
  let dfW = 0;
  for (const g of stats) {
    if (g.n >= 2) {
      ssW += (g.n - 1) * g.variance;
      dfW += g.n - 1;
    }
  }
  return {
    msError: dfW > 0 ? ssW / dfW : 0,
    dfError: dfW,
  };
}

function pairSeFromContext(
  stats: readonly GroupStatsInput[],
  i: number,
  j: number,
  msError: number,
  ctx?: PostHocOverrideContext,
): number {
  if (ctx?.covMatrix) {
    const C = ctx.covMatrix;
    const v = C[i]![i]! + C[j]![j]! - 2 * C[i]![j]!;
    return Math.sqrt(Math.max(0, v));
  }
  return Math.sqrt(msError * (1 / stats[i]!.n + 1 / stats[j]!.n));
}

/**
 * Tukey-Kramer HSD post-hoc test using exact Studentized range distribution Q_{k, df}.
 * Matches R's stats::TukeyHSD() to < 1e-9.
 */
export function tukeyHsd(
  groups: readonly NamedNumericGroup[] | readonly GroupStatsInput[],
  options: { alpha?: number; context?: PostHocOverrideContext } = {},
): PostHocResult {
  const alpha = options.alpha ?? 0.05;
  const stats: readonly GroupStatsInput[] =
    groups.length > 0 && 'values' in groups[0]!
      ? summarizeGroupInputs(groups as readonly NamedNumericGroup[]).stats
      : (groups as readonly GroupStatsInput[]);

  const k = stats.length;
  const { msError, dfError } = pooledErrorFromStats(stats, options.context);
  const pairs = resolvePairs(stats, 'all_pairs');
  const slicePrefix = options.context?.sliceLabel ? `${options.context.sliceLabel}:` : '';

  const comparisons: PostHocComparison[] = pairs.map(([i, j]) => {
    const gA = stats[i]!;
    const gB = stats[j]!;
    const diff = gA.mean - gB.mean;
    const seDiff = pairSeFromContext(stats, i, j, msError, options.context);
    const dfPair = options.context?.pairDf ? options.context.pairDf(i, j) : dfError;
    const seTukey = seDiff / SQRT_2; // sqrt((MSw / 2) * (1/nA + 1/nB))
    const q = seTukey > 0 ? Math.abs(diff) / seTukey : diff === 0 ? 0 : Infinity;
    const adjP =
      dfPair > 0 && k >= 2
        ? studentizedRangeSf(q, k, dfPair)
        : q === 0
          ? 1
          : 0;
    const qCrit =
      dfPair > 0 && k >= 2 ? studentizedRangeQuantile(1 - alpha, k, dfPair) : NaN;
    const half = Number.isFinite(qCrit) ? qCrit * seTukey : NaN;

    return {
      id: `${slicePrefix}${gA.id}__vs__${gB.id}`,
      groupAId: gA.id,
      groupAName: gA.name,
      groupBId: gB.id,
      groupBName: gB.name,
      sliceLabel: options.context?.sliceLabel,
      meanDiff: diff,
      se: seDiff,
      statistic: q,
      statisticName: 'q',
      df: dfPair,
      ciLower: diff - half,
      ciUpper: diff + half,
      adjustedPValue: adjP,
      significant: adjP < alpha,
      stars: formatSignificanceStars(adjP),
    };
  });

  return {
    method: 'tukey',
    family: 'all_pairs',
    alpha,
    comparisons,
  };
}

/**
 * Exact Dunnett's many-to-one test vs a control group (handles arbitrary unequal group sizes!).
 * Uses exact multivariate-t quadrature over correlation factors lambda_i = sqrt(n_i / (n_0 + n_i)).
 */
export function dunnettTest(
  groups: readonly NamedNumericGroup[] | readonly GroupStatsInput[],
  controlGroupId?: string,
  options: { alpha?: number; context?: PostHocOverrideContext } = {},
): PostHocResult {
  const alpha = options.alpha ?? 0.05;
  const stats: readonly GroupStatsInput[] =
    groups.length > 0 && 'values' in groups[0]!
      ? summarizeGroupInputs(groups as readonly NamedNumericGroup[]).stats
      : (groups as readonly GroupStatsInput[]);

  const { msError, dfError } = pooledErrorFromStats(stats, options.context);
  const pairs = resolvePairs(stats, 'vs_control', controlGroupId);
  const slicePrefix = options.context?.sliceLabel ? `${options.context.sliceLabel}:` : '';

  const m = pairs.length;
  const lambdas = new Float64Array(m);
  for (let p = 0; p < m; p++) {
    const [trtIdx, ctrlIdx] = pairs[p]!;
    const nTrt = stats[trtIdx]!.n;
    const nCtrl = stats[ctrlIdx]!.n;
    lambdas[p] =
      nTrt > 0 && nCtrl > 0
        ? Math.sqrt(nTrt / (nCtrl + nTrt))
        : Math.SQRT1_2;
  }

  const dCritShared =
    m >= 1 && dfError > 0 && !options.context?.pairDf
      ? dunnettQuantile(1 - alpha, lambdas, dfError, true)
      : NaN;

  const comparisons: PostHocComparison[] = pairs.map(([i, ctrlIdx]) => {
    const gTrt = stats[i]!;
    const gCtrl = stats[ctrlIdx]!;
    const diff = gTrt.mean - gCtrl.mean;
    const se = pairSeFromContext(stats, i, ctrlIdx, msError, options.context);
    const dfPair = options.context?.pairDf
      ? options.context.pairDf(i, ctrlIdx)
      : dfError;
    const t = se > 0 ? diff / se : diff === 0 ? 0 : Math.sign(diff) * Infinity;
    const rawP = dfPair > 0 ? tTwoSidedP(t, dfPair) : t === 0 ? 1 : 0;
    const adjP =
      dfPair > 0 && m >= 1
        ? dunnettSf(Math.abs(t), lambdas, dfPair, true)
        : rawP;
    const dCrit = options.context?.pairDf
      ? dunnettQuantile(1 - alpha, lambdas, dfPair, true)
      : dCritShared;
    const half = Number.isFinite(dCrit) ? dCrit * se : NaN;

    return {
      id: `${slicePrefix}${gTrt.id}__vs__${gCtrl.id}`,
      groupAId: gTrt.id,
      groupAName: gTrt.name,
      groupBId: gCtrl.id,
      groupBName: gCtrl.name,
      sliceLabel: options.context?.sliceLabel,
      meanDiff: diff,
      se,
      statistic: t,
      statisticName: 't',
      df: dfPair,
      ciLower: diff - half,
      ciUpper: diff + half,
      rawPValue: rawP,
      adjustedPValue: adjP,
      significant: adjP < alpha,
      stars: formatSignificanceStars(adjP),
    };
  });

  return {
    method: 'dunnett',
    family: 'vs_control',
    alpha,
    comparisons,
  };
}

/**
 * Games-Howell unequal-variance all-pairs post-hoc test (Welch-Satterthwaite df + Studentized range).
 */
export function gamesHowell(
  groups: readonly NamedNumericGroup[] | readonly GroupStatsInput[],
  options: { alpha?: number; family?: PostHocFamily; controlGroupId?: string; selectedPairs?: ReadonlyArray<readonly [string, string]>; context?: PostHocOverrideContext } = {},
): PostHocResult {
  const alpha = options.alpha ?? 0.05;
  const family = options.family ?? 'all_pairs';
  const stats: readonly GroupStatsInput[] =
    groups.length > 0 && 'values' in groups[0]!
      ? summarizeGroupInputs(groups as readonly NamedNumericGroup[]).stats
      : (groups as readonly GroupStatsInput[]);

  const k = stats.length;
  const pairs = resolvePairs(stats, family, options.controlGroupId, options.selectedPairs);
  const slicePrefix = options.context?.sliceLabel ? `${options.context.sliceLabel}:` : '';

  const comparisons: PostHocComparison[] = pairs.map(([i, j]) => {
    const gA = stats[i]!;
    const gB = stats[j]!;
    const diff = gA.mean - gB.mean;
    const vA = gA.variance / gA.n;
    const vB = gB.variance / gB.n;
    const se2 = vA + vB;
    const se = Math.sqrt(se2);
    const seQ = se / SQRT_2;

    const dfPair =
      se2 > 0
        ? (se2 * se2) / ((vA * vA) / (gA.n - 1) + (vB * vB) / (gB.n - 1))
        : gA.n + gB.n - 2;
    const q = seQ > 0 ? Math.abs(diff) / seQ : diff === 0 ? 0 : Infinity;
    const adjP =
      dfPair > 0 && k >= 2 ? studentizedRangeSf(q, k, dfPair) : q === 0 ? 1 : 0;
    const qCrit =
      dfPair > 0 && k >= 2 ? studentizedRangeQuantile(1 - alpha, k, dfPair) : NaN;
    const half = Number.isFinite(qCrit) ? qCrit * seQ : NaN;

    return {
      id: `${slicePrefix}${gA.id}__vs__${gB.id}`,
      groupAId: gA.id,
      groupAName: gA.name,
      groupBId: gB.id,
      groupBName: gB.name,
      sliceLabel: options.context?.sliceLabel,
      meanDiff: diff,
      se,
      statistic: q,
      statisticName: 'q',
      df: dfPair,
      ciLower: diff - half,
      ciUpper: diff + half,
      adjustedPValue: adjP,
      significant: adjP < alpha,
      stars: formatSignificanceStars(adjP),
    };
  });

  return {
    method: 'games_howell',
    family,
    alpha,
    comparisons,
  };
}

/**
 * Dunnett's T3 unequal-variance post-hoc test using exact Studentized Maximum Modulus (SMM).
 */
export function dunnettT3(
  groups: readonly NamedNumericGroup[] | readonly GroupStatsInput[],
  options: { alpha?: number; family?: PostHocFamily; controlGroupId?: string; selectedPairs?: ReadonlyArray<readonly [string, string]>; context?: PostHocOverrideContext } = {},
): PostHocResult {
  const alpha = options.alpha ?? 0.05;
  const family = options.family ?? 'all_pairs';
  const stats: readonly GroupStatsInput[] =
    groups.length > 0 && 'values' in groups[0]!
      ? summarizeGroupInputs(groups as readonly NamedNumericGroup[]).stats
      : (groups as readonly GroupStatsInput[]);

  const pairs = resolvePairs(stats, family, options.controlGroupId, options.selectedPairs);
  const m = pairs.length;
  const slicePrefix = options.context?.sliceLabel ? `${options.context.sliceLabel}:` : '';

  const comparisons: PostHocComparison[] = pairs.map(([i, j]) => {
    const gA = stats[i]!;
    const gB = stats[j]!;
    const diff = gA.mean - gB.mean;
    const vA = gA.variance / gA.n;
    const vB = gB.variance / gB.n;
    const se2 = vA + vB;
    const se = Math.sqrt(se2);
    const dfPair =
      se2 > 0
        ? (se2 * se2) / ((vA * vA) / (gA.n - 1) + (vB * vB) / (gB.n - 1))
        : gA.n + gB.n - 2;
    const t = se > 0 ? diff / se : diff === 0 ? 0 : Math.sign(diff) * Infinity;
    const rawP = dfPair > 0 ? tTwoSidedP(t, dfPair) : t === 0 ? 1 : 0;
    const adjP =
      dfPair > 0 && m >= 1 ? smmSf(Math.abs(t), m, dfPair) : rawP;
    const cCrit = dfPair > 0 && m >= 1 ? smmQuantile(1 - alpha, m, dfPair) : NaN;
    const half = Number.isFinite(cCrit) ? cCrit * se : NaN;

    return {
      id: `${slicePrefix}${gA.id}__vs__${gB.id}`,
      groupAId: gA.id,
      groupAName: gA.name,
      groupBId: gB.id,
      groupBName: gB.name,
      sliceLabel: options.context?.sliceLabel,
      meanDiff: diff,
      se,
      statistic: t,
      statisticName: 't',
      df: dfPair,
      ciLower: diff - half,
      ciUpper: diff + half,
      rawPValue: rawP,
      adjustedPValue: adjP,
      significant: adjP < alpha,
      stars: formatSignificanceStars(adjP),
    };
  });

  return {
    method: 'dunnett_t3',
    family,
    alpha,
    comparisons,
  };
}

/**
 * Dunn's nonparametric rank-sum post-hoc test (for Kruskal-Wallis 1-way independent groups).
 * Uses tie-corrected standard error and Bonferroni multiplicity adjustment (matching Prism).
 */
export function dunnTest(
  groups: readonly NamedNumericGroup[],
  options: {
    alpha?: number;
    family?: PostHocFamily;
    controlGroupId?: string;
    selectedPairs?: ReadonlyArray<readonly [string, string]>;
    adjustment?: 'bonferroni' | 'holm' | 'bh' | 'sidak';
  } = {},
): PostHocResult {
  const alpha = options.alpha ?? 0.05;
  const family = options.family ?? 'all_pairs';
  const adjustment = options.adjustment ?? 'bonferroni';

  const { stats, cleanArrays } = summarizeGroupInputs(groups);
  const k = stats.length;
  let N = 0;
  for (const a of cleanArrays) N += a.length;

  const combined = new Float64Array(N);
  let off = 0;
  for (const a of cleanArrays) {
    combined.set(a, off);
    off += a.length;
  }

  const { ranks, tieCorrectionSum } = computeRanks(combined);
  const meanRanks = new Float64Array(k);
  off = 0;
  for (let i = 0; i < k; i++) {
    const ni = cleanArrays[i]!.length;
    let s = 0;
    for (let j = 0; j < ni; j++) s += ranks[off + j]!;
    meanRanks[i] = ni > 0 ? s / ni : NaN;
    off += ni;
  }

  const baseVar =
    N > 1 ? (N * (N + 1)) / 12 - tieCorrectionSum / (12 * (N - 1)) : 0;

  const pairs = resolvePairs(stats, family, options.controlGroupId, options.selectedPairs);
  const rawPs: number[] = [];
  const meta: Array<{
    i: number;
    j: number;
    diff: number;
    se: number;
    z: number;
  }> = [];

  for (const [i, j] of pairs) {
    const diff = meanRanks[i]! - meanRanks[j]!;
    const se = Math.sqrt(Math.max(0, baseVar * (1 / stats[i]!.n + 1 / stats[j]!.n)));
    const z = se > 0 ? diff / se : diff === 0 ? 0 : Math.sign(diff) * Infinity;
    const p = se > 0 ? Math.min(1, 2 * normalSf(Math.abs(z))) : diff === 0 ? 1 : 0;
    rawPs.push(p);
    meta.push({ i, j, diff, se, z });
  }

  const adjPs =
    adjustment === 'holm'
      ? adjustHolm(rawPs)
      : adjustment === 'bh'
        ? adjustBenjaminiHochberg(rawPs)
        : adjustment === 'sidak'
          ? adjustSidak(rawPs)
          : adjustBonferroni(rawPs);

  const comparisons: PostHocComparison[] = meta.map((item, idx) => {
    const gA = stats[item.i]!;
    const gB = stats[item.j]!;
    const adjP = adjPs[idx]!;
    return {
      id: `${gA.id}__vs__${gB.id}`,
      groupAId: gA.id,
      groupAName: gA.name,
      groupBId: gB.id,
      groupBName: gB.name,
      meanDiff: item.diff,
      se: item.se,
      statistic: item.z,
      statisticName: 'z',
      rawPValue: rawPs[idx]!,
      adjustedPValue: adjP,
      isQValue: adjustment === 'bh',
      significant: adjP < alpha,
      stars: formatSignificanceStars(adjP),
    };
  });

  return {
    method: 'dunn',
    family,
    alpha,
    comparisons,
  };
}

/**
 * Dunn's nonparametric rank-sum post-hoc test for Friedman repeated-measures designs.
 */
export function dunnFriedmanTest(
  matrix: readonly (readonly number[])[],
  conditionIds: readonly string[],
  conditionNames: readonly string[],
  options: { alpha?: number; family?: PostHocFamily; controlGroupId?: string; selectedPairs?: ReadonlyArray<readonly [string, string]> } = {},
): PostHocResult {
  const alpha = options.alpha ?? 0.05;
  const family = options.family ?? 'all_pairs';
  const nSubj = matrix.length;
  const k = conditionIds.length;
  const rankSums = new Float64Array(k);

  for (let i = 0; i < nSubj; i++) {
    const { ranks } = computeRanks(matrix[i]!);
    for (let j = 0; j < k; j++) rankSums[j] = rankSums[j]! + ranks[j]!;
  }

  const stats: GroupStatsInput[] = conditionIds.map((id, j) => ({
    id,
    name: conditionNames[j] ?? id,
    n: nSubj,
    mean: rankSums[j]! / Math.max(1, nSubj),
    variance: 0,
  }));

  const se = Math.sqrt((nSubj * k * (k + 1)) / 6);
  const pairs = resolvePairs(stats, family, options.controlGroupId, options.selectedPairs);
  const rawPs: number[] = [];
  const meta: Array<{ i: number; j: number; diff: number; z: number }> = [];

  for (const [i, j] of pairs) {
    const diff = rankSums[i]! - rankSums[j]!;
    const z = se > 0 ? diff / se : 0;
    const p = se > 0 ? Math.min(1, 2 * normalSf(Math.abs(z))) : 1;
    rawPs.push(p);
    meta.push({ i, j, diff, z });
  }

  const adjPs = adjustBonferroni(rawPs);
  const comparisons: PostHocComparison[] = meta.map((item, idx) => {
    const gA = stats[item.i]!;
    const gB = stats[item.j]!;
    const adjP = adjPs[idx]!;
    return {
      id: `${gA.id}__vs__${gB.id}`,
      groupAId: gA.id,
      groupAName: gA.name,
      groupBId: gB.id,
      groupBName: gB.name,
      meanDiff: item.diff,
      se,
      statistic: item.z,
      statisticName: 'z',
      rawPValue: rawPs[idx]!,
      adjustedPValue: adjP,
      significant: adjP < alpha,
      stars: formatSignificanceStars(adjP),
    };
  });

  return {
    method: 'dunn',
    family,
    alpha,
    comparisons,
  };
}

/**
 * Pooled-t pairwise comparisons with Bonferroni, Sidak, Holm-Sidak, BH-FDR, or BKY-FDR adjustment.
 */
function pairwiseTPostHoc(
  stats: readonly GroupStatsInput[],
  method: 'bonferroni' | 'sidak' | 'holm_sidak' | 'bh_fdr' | 'bky_fdr',
  options: {
    alpha: number;
    fdrQ?: number;
    family: PostHocFamily;
    controlGroupId?: string;
    selectedPairs?: ReadonlyArray<readonly [string, string]>;
    context?: PostHocOverrideContext;
  },
): PostHocResult {
  const { msError, dfError } = pooledErrorFromStats(stats, options.context);
  const pairs = resolvePairs(
    stats,
    options.family,
    options.controlGroupId,
    options.selectedPairs,
  );
  const m = pairs.length;
  const alpha = options.alpha;
  const fdrQ = options.fdrQ ?? alpha;
  const slicePrefix = options.context?.sliceLabel ? `${options.context.sliceLabel}:` : '';

  const rawPs: number[] = [];
  const meta: Array<{
    i: number;
    j: number;
    diff: number;
    se: number;
    t: number;
    df: number;
  }> = [];

  for (const [i, j] of pairs) {
    const diff = stats[i]!.mean - stats[j]!.mean;
    const se = pairSeFromContext(stats, i, j, msError, options.context);
    const dfPair = options.context?.pairDf ? options.context.pairDf(i, j) : dfError;
    const t = se > 0 ? diff / se : diff === 0 ? 0 : Math.sign(diff) * Infinity;
    const rawP = dfPair > 0 ? tTwoSidedP(t, dfPair) : t === 0 ? 1 : 0;
    rawPs.push(rawP);
    meta.push({ i, j, diff, se, t, df: dfPair });
  }

  let adjPs: number[];
  let isQValue = false;
  let discoveries: boolean[] | null = null;

  if (method === 'bonferroni') {
    adjPs = adjustBonferroni(rawPs);
  } else if (method === 'sidak') {
    adjPs = adjustSidak(rawPs);
  } else if (method === 'holm_sidak') {
    adjPs = adjustHolmSidak(rawPs);
  } else if (method === 'bh_fdr') {
    adjPs = adjustBenjaminiHochberg(rawPs);
    isQValue = true;
  } else {
    const bky = adjustBenjaminiKriegerYekutieli(rawPs, fdrQ);
    adjPs = bky.qValues;
    discoveries = bky.discoveries;
    isQValue = true;
  }

  const comparisons: PostHocComparison[] = meta.map((item, idx) => {
    const gA = stats[item.i]!;
    const gB = stats[item.j]!;
    const adjP = adjPs[idx]!;

    // Compute multiplicity-adjusted CI for Bonferroni and Sidak; unadjusted t CI for step-down/FDR
    let ciLower: number | undefined;
    let ciUpper: number | undefined;
    if (item.df > 0 && m >= 1) {
      let alphaPair = alpha;
      if (method === 'bonferroni') {
        alphaPair = alpha / m;
      } else if (method === 'sidak') {
        alphaPair = -Math.expm1(Math.log1p(-alpha) / m);
      }
      const crit = tQuantile(1 - alphaPair / 2, item.df);
      const half = crit * item.se;
      ciLower = item.diff - half;
      ciUpper = item.diff + half;
    }

    const sig = discoveries
      ? discoveries[idx]!
      : adjP < (isQValue ? fdrQ : alpha);

    return {
      id: `${slicePrefix}${gA.id}__vs__${gB.id}`,
      groupAId: gA.id,
      groupAName: gA.name,
      groupBId: gB.id,
      groupBName: gB.name,
      sliceLabel: options.context?.sliceLabel,
      meanDiff: item.diff,
      se: item.se,
      statistic: item.t,
      statisticName: 't',
      df: item.df,
      ciLower,
      ciUpper,
      rawPValue: rawPs[idx]!,
      adjustedPValue: adjP,
      isQValue,
      significant: sig,
      stars: formatSignificanceStars(adjP),
    };
  });

  return {
    method,
    family: options.family,
    alpha: isQValue ? fdrQ : alpha,
    comparisons,
  };
}

export function bonferroniPostHoc(
  groups: readonly NamedNumericGroup[] | readonly GroupStatsInput[],
  options: { alpha?: number; family?: PostHocFamily; controlGroupId?: string; selectedPairs?: ReadonlyArray<readonly [string, string]>; context?: PostHocOverrideContext } = {},
): PostHocResult {
  const stats =
    groups.length > 0 && 'values' in groups[0]!
      ? summarizeGroupInputs(groups as readonly NamedNumericGroup[]).stats
      : (groups as readonly GroupStatsInput[]);
  return pairwiseTPostHoc(stats, 'bonferroni', {
    alpha: options.alpha ?? 0.05,
    family: options.family ?? 'all_pairs',
    controlGroupId: options.controlGroupId,
    selectedPairs: options.selectedPairs,
    context: options.context,
  });
}

export function sidakPostHoc(
  groups: readonly NamedNumericGroup[] | readonly GroupStatsInput[],
  options: { alpha?: number; family?: PostHocFamily; controlGroupId?: string; selectedPairs?: ReadonlyArray<readonly [string, string]>; context?: PostHocOverrideContext } = {},
): PostHocResult {
  const stats =
    groups.length > 0 && 'values' in groups[0]!
      ? summarizeGroupInputs(groups as readonly NamedNumericGroup[]).stats
      : (groups as readonly GroupStatsInput[]);
  return pairwiseTPostHoc(stats, 'sidak', {
    alpha: options.alpha ?? 0.05,
    family: options.family ?? 'all_pairs',
    controlGroupId: options.controlGroupId,
    selectedPairs: options.selectedPairs,
    context: options.context,
  });
}

export function holmSidakPostHoc(
  groups: readonly NamedNumericGroup[] | readonly GroupStatsInput[],
  options: { alpha?: number; family?: PostHocFamily; controlGroupId?: string; selectedPairs?: ReadonlyArray<readonly [string, string]>; context?: PostHocOverrideContext } = {},
): PostHocResult {
  const stats =
    groups.length > 0 && 'values' in groups[0]!
      ? summarizeGroupInputs(groups as readonly NamedNumericGroup[]).stats
      : (groups as readonly GroupStatsInput[]);
  return pairwiseTPostHoc(stats, 'holm_sidak', {
    alpha: options.alpha ?? 0.05,
    family: options.family ?? 'all_pairs',
    controlGroupId: options.controlGroupId,
    selectedPairs: options.selectedPairs,
    context: options.context,
  });
}

export function fdrPostHoc(
  groups: readonly NamedNumericGroup[] | readonly GroupStatsInput[],
  method: 'bh_fdr' | 'bky_fdr' = 'bh_fdr',
  options: { alpha?: number; fdrQ?: number; family?: PostHocFamily; controlGroupId?: string; selectedPairs?: ReadonlyArray<readonly [string, string]>; context?: PostHocOverrideContext } = {},
): PostHocResult {
  const stats =
    groups.length > 0 && 'values' in groups[0]!
      ? summarizeGroupInputs(groups as readonly NamedNumericGroup[]).stats
      : (groups as readonly GroupStatsInput[]);
  return pairwiseTPostHoc(stats, method, {
    alpha: options.alpha ?? 0.05,
    fdrQ: options.fdrQ,
    family: options.family ?? 'all_pairs',
    controlGroupId: options.controlGroupId,
    selectedPairs: options.selectedPairs,
    context: options.context,
  });
}

/**
 * Unified dispatcher running any of the 10 PostHocMethod specifications.
 */
export function runPostHoc(
  groups: readonly NamedNumericGroup[] | readonly GroupStatsInput[],
  spec: PostHocSpec,
  context?: PostHocOverrideContext,
): PostHocResult {
  const alpha = spec.alpha ?? 0.05;
  const family: PostHocFamily =
    spec.family ?? (spec.method === 'dunnett' ? 'vs_control' : 'all_pairs');
  const method: PostHocMethod = spec.method;

  switch (method) {
    case 'tukey':
      return tukeyHsd(groups, { alpha, context });
    case 'dunnett':
      return dunnettTest(groups, spec.controlGroupId, { alpha, context });
    case 'games_howell':
      return gamesHowell(groups, {
        alpha,
        family,
        controlGroupId: spec.controlGroupId,
        selectedPairs: spec.selectedPairs,
        context,
      });
    case 'dunnett_t3':
      return dunnettT3(groups, {
        alpha,
        family,
        controlGroupId: spec.controlGroupId,
        selectedPairs: spec.selectedPairs,
        context,
      });
    case 'dunn': {
      if (groups.length > 0 && 'values' in groups[0]!) {
        return dunnTest(groups as readonly NamedNumericGroup[], {
          alpha,
          family,
          controlGroupId: spec.controlGroupId,
          selectedPairs: spec.selectedPairs,
        });
      }
      // Fallback to Bonferroni if raw observations are unavailable
      return bonferroniPostHoc(groups, {
        alpha,
        family,
        controlGroupId: spec.controlGroupId,
        selectedPairs: spec.selectedPairs,
        context,
      });
    }
    case 'bonferroni':
      return bonferroniPostHoc(groups, {
        alpha,
        family,
        controlGroupId: spec.controlGroupId,
        selectedPairs: spec.selectedPairs,
        context,
      });
    case 'sidak':
      return sidakPostHoc(groups, {
        alpha,
        family,
        controlGroupId: spec.controlGroupId,
        selectedPairs: spec.selectedPairs,
        context,
      });
    case 'holm_sidak':
      return holmSidakPostHoc(groups, {
        alpha,
        family,
        controlGroupId: spec.controlGroupId,
        selectedPairs: spec.selectedPairs,
        context,
      });
    case 'bh_fdr':
      return fdrPostHoc(groups, 'bh_fdr', {
        alpha,
        fdrQ: spec.fdrQ,
        family,
        controlGroupId: spec.controlGroupId,
        selectedPairs: spec.selectedPairs,
        context,
      });
    case 'bky_fdr':
      return fdrPostHoc(groups, 'bky_fdr', {
        alpha,
        fdrQ: spec.fdrQ,
        family,
        controlGroupId: spec.controlGroupId,
        selectedPairs: spec.selectedPairs,
        context,
      });
  }
}
