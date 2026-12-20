/**
 * Hierarchical Nested Models (Nested t-test & Nested 1-Way ANOVA):
 * Prevents pseudoreplication by fitting the exact 2-level REML variance-components model:
 *   y_{ijk} = mu_i + b_{ij} + eps_{ijk},   b_{ij} ~ N(0, sigma_bio^2), eps_{ijk} ~ N(0, sigma_tech^2)
 *
 * Reports between-biological-replicate variance, within-replicate technical variance,
 * intraclass correlation (ICC), biological-level Satterthwaite degrees of freedom,
 * biological replicate means (for SuperPlots), and optional post-hoc comparisons.
 *
 * Matches R lme4::lmer(y ~ grp + (1 | bio), REML = TRUE), nlme::lme(), and GraphPad Prism.
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  matZeros,
  tQuantile,
  tTwoSidedP,
  welfordMeanM2,
} from '../math/index.js';
import { formatSignificanceStars } from '../schema/index.js';
import type {
  NestedModelResult,
  PostHocResult,
  PostHocSpec,
} from '../schema/types.js';
import { cleanFinite } from './descriptive.js';
import { runPostHoc, type GroupStatsInput } from './posthoc.js';
import { fitRemlRandomIntercept, remlOrthonormalHelmert } from './reml.js';

export interface NestedBioReplicateInput {
  id: string;
  name: string;
  batchId?: string;
  values: ArrayLike<number | null | undefined>;
}

export interface NestedGroupInput {
  id: string;
  name: string;
  replicates: readonly NestedBioReplicateInput[];
}

export interface NestedModelOptions {
  alpha?: number;
  postHoc?: PostHocSpec;
}

export interface NestedModelDetailedResult extends NestedModelResult {
  /** Structured warnings when groups are empty or the design matrix is singular. */
  warnings?: string[];
}

/**
 * Fits the 2-level hierarchical REML model for Nested t-test (2 groups) or
 * Nested 1-Way ANOVA (k >= 2 groups).
 */
export function fitNestedModel(
  groups: readonly NestedGroupInput[],
  method: 'nested_t' | 'nested_one_way_anova',
  options: NestedModelOptions = {},
): NestedModelDetailedResult {
  const alpha = options.alpha ?? 0.05;
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError(`alpha must be a finite number in (0, 1) (got ${alpha})`);
  }
  const K = groups.length;

  // Flatten non-empty biological replicates and compute per-bio summaries (for SuperPlots)
  const yList: number[] = [];
  const grpIdxList: number[] = [];
  const bioKeyList: string[] = [];

  const bioSummariesPerGroup: Array<{
    groupId: string;
    groupName: string;
    nBioReplicates: number;
    nTechTotal: number;
    bioMeans: NestedModelResult['groupSummaries'][number]['bioMeans'];
  }> = [];

  for (let g = 0; g < K; g++) {
    const grp = groups[g]!;
    const bioMeans: NestedModelResult['groupSummaries'][number]['bioMeans'] = [];
    let nTechTotal = 0;

    for (let r = 0; r < grp.replicates.length; r++) {
      const rep = grp.replicates[r]!;
      const clean = cleanFinite(rep.values);
      if (clean.length === 0) continue;
      const { n, mean, m2 } = welfordMeanM2(clean);
      const sd = n >= 2 ? Math.sqrt(m2 / (n - 1)) : 0;
      bioMeans.push({
        replicateId: rep.id,
        replicateName: rep.name,
        batchId: rep.batchId,
        mean,
        sd,
        n,
      });
      nTechTotal += n;

      // Ensure biological replicate ID is strictly unique across groups (nested hierarchy!)
      const uniqueBioKey = `${g}::${rep.id}::${r}`;
      for (let t = 0; t < n; t++) {
        yList.push(clean[t]!);
        grpIdxList.push(g);
        bioKeyList.push(uniqueBioKey);
      }
    }

    bioSummariesPerGroup.push({
      groupId: grp.id,
      groupName: grp.name,
      nBioReplicates: bioMeans.length,
      nTechTotal,
      bioMeans,
    });
  }

  const N = yList.length;
  const emptyGroups = bioSummariesPerGroup.filter(
    (b) => b.nBioReplicates === 0 || b.nTechTotal === 0,
  );
  const hasEmptyGroup = emptyGroups.length > 0;

  const makeNonConvergedResult = (
    singularBoundary: boolean,
    warnings: string[],
  ): NestedModelDetailedResult => ({
    kind: 'nested_model',
    method,
    alpha,
    converged: false,
    singularBoundary,
    betweenBioVariance: NaN,
    withinTechVariance: NaN,
    icc: NaN,
    fixedEffect: {
      statistic: NaN,
      statisticName: method === 'nested_t' ? 't' : 'F',
      dfNum: Math.max(0, K - 1),
      dfDen: NaN,
      pValue: NaN,
      significant: false,
      stars: 'ns',
    },
    groupSummaries: bioSummariesPerGroup.map((b) => ({
      ...b,
      grandMean: NaN,
      se: NaN,
      ciLower: NaN,
      ciUpper: NaN,
    })),
    warnings,
  });

  if (K < 2 || N <= K || hasEmptyGroup) {
    const warnings: string[] = [];
    if (hasEmptyGroup) {
      warnings.push(
        `Cannot fit nested REML model: ${emptyGroups.length} group(s) have no observations (${emptyGroups.map((g) => g.groupName).join(', ')}).`,
      );
    } else if (K < 2) {
      warnings.push('Nested REML model requires at least 2 groups.');
    } else {
      warnings.push(`Insufficient observations (N=${N}) to estimate ${K} groups.`);
    }
    return makeNonConvergedResult(hasEmptyGroup, warnings);
  }

  // Cell-means design matrix X (N x K)
  const y = Float64Array.from(yList);
  const X = matZeros(N, K);
  for (let i = 0; i < N; i++) {
    X.data[i * K + grpIdxList[i]!] = 1;
  }

  const fit = fitRemlRandomIntercept(y, X, bioKeyList);
  if (!fit.converged) {
    return makeNonConvergedResult(true, [
      'Nested REML model failed to converge (singular or rank-deficient design matrix).',
    ]);
  }
  const betweenBioVariance = fit.varU;
  const withinTechVariance = fit.varE;
  const totalVar = betweenBioVariance + withinTechVariance;
  const icc = totalVar > 0 ? betweenBioVariance / totalVar : 0;

  let fixedEffect: NestedModelResult['fixedEffect'];

  if (method === 'nested_t' && K === 2) {
    // Difference mu_1 - mu_0 (group B - group A, or group 1 - group 0; magnitude & F = t^2 identical)
    const diff = fit.beta[1]! - fit.beta[0]!;
    const cVec = new Float64Array([-1, 1]);
    const varDiff =
      fit.covBeta.data[0]! + fit.covBeta.data[3]! - 2 * fit.covBeta.data[1]!;
    const se = Math.sqrt(Math.max(0, varDiff));
    const dfDen = fit.satterthwaiteDf1D(cVec);
    const t = se > 0 ? diff / se : diff === 0 ? 0 : Math.sign(diff) * Infinity;
    const pValue = Number.isFinite(t) ? tTwoSidedP(t, dfDen) : t === 0 ? 1 : 0;
    const crit = tQuantile(1 - alpha / 2, dfDen);

    fixedEffect = {
      statistic: t,
      statisticName: 't',
      dfNum: 1,
      dfDen,
      pValue,
      difference: diff,
      se,
      ciLower: diff - crit * se,
      ciUpper: diff + crit * se,
      significant: pValue < alpha,
      stars: formatSignificanceStars(pValue),
    };
  } else {
    // Orthonormal Helmert omnibus F-test H0: mu_0 = mu_1 = ... = mu_{K-1}
    // (strictly invariant to group ordering for Satterthwaite dfDen and pValue)
    const L = remlOrthonormalHelmert(K);
    const omnibus = fit.testLinearContrast(L);
    fixedEffect = {
      statistic: omnibus.f,
      statisticName: 'F',
      dfNum: omnibus.dfNum,
      dfDen: omnibus.dfDen,
      pValue: omnibus.pValue,
      significant: omnibus.pValue < alpha,
      stars: formatSignificanceStars(omnibus.pValue),
    };
  }

  const groupSummaries: NestedModelResult['groupSummaries'] =
    bioSummariesPerGroup.map((b, g) => {
      const grandMean = fit.beta[g]!;
      const se = Math.sqrt(Math.max(0, fit.covBeta.data[g * K + g]!));
      const eVec = new Float64Array(K);
      eVec[g] = 1;
      const df = fit.satterthwaiteDf1D(eVec);
      const crit = tQuantile(1 - alpha / 2, df);
      return {
        ...b,
        grandMean,
        se,
        ciLower: grandMean - crit * se,
        ciUpper: grandMean + crit * se,
      };
    });

  // Optional post-hoc on biological-level REML marginal means
  let postHoc: PostHocResult | undefined;
  if (options.postHoc && K >= 2) {
    const cov2D: number[][] = Array.from({ length: K }, (_, i) =>
      Array.from({ length: K }, (_, j) => fit.covBeta.data[i * K + j]!),
    );
    const stats: GroupStatsInput[] = groupSummaries.map((gs) => ({
      id: gs.groupId,
      name: gs.groupName,
      n: Math.max(1, gs.nBioReplicates),
      mean: gs.grandMean,
      variance: betweenBioVariance + withinTechVariance,
    }));
    postHoc = runPostHoc(
      stats,
      { ...options.postHoc, alpha: options.postHoc.alpha ?? alpha },
      {
        msError: totalVar,
        dfError: fixedEffect.dfDen,
        covMatrix: cov2D,
        pairDf: (i, j) => {
          const c = new Float64Array(K);
          c[i] = 1;
          c[j] = -1;
          return fit.satterthwaiteDf1D(c);
        },
      },
    );
  }

  return {
    kind: 'nested_model',
    method,
    alpha,
    converged: fit.converged,
    singularBoundary: fit.singularBoundary,
    betweenBioVariance,
    withinTechVariance,
    icc,
    fixedEffect,
    groupSummaries,
    postHoc,
  };
}

/**
 * Nested t-test comparing two groups with biological replicates containing technical replicates.
 */
export function nestedTTest(
  groupA: NestedGroupInput,
  groupB: NestedGroupInput,
  options: NestedModelOptions = {},
): NestedModelResult {
  return fitNestedModel([groupA, groupB], 'nested_t', options);
}

/**
 * Nested 1-way ANOVA comparing k >= 2 groups with biological & technical replicate hierarchy.
 */
export function nestedOneWayAnova(
  groups: readonly NestedGroupInput[],
  options: NestedModelOptions = {},
): NestedModelResult {
  return fitNestedModel(groups, 'nested_one_way_anova', options);
}

/**
 * Convenience wrapper fitting a nested model directly from tidy `(y, group, bioReplicate)` arrays.
 */
export function nestedModelFromTidy(
  y: ArrayLike<number>,
  groupLabels: readonly string[],
  bioLabels: readonly string[],
  options: NestedModelOptions & { method?: 'nested_t' | 'nested_one_way_anova' } = {},
): NestedModelResult {
  const groupOrder: string[] = [];
  const groupMap = new Map<string, Map<string, number[]>>();

  for (let i = 0; i < y.length; i++) {
    const val = y[i]!;
    if (!Number.isFinite(val)) continue;
    const g = groupLabels[i]!;
    const b = bioLabels[i]!;
    let bioMap = groupMap.get(g);
    if (!bioMap) {
      bioMap = new Map<string, number[]>();
      groupMap.set(g, bioMap);
      groupOrder.push(g);
    }
    let vals = bioMap.get(b);
    if (!vals) {
      vals = [];
      bioMap.set(b, vals);
    }
    vals.push(val);
  }

  const groups: NestedGroupInput[] = groupOrder.map((g) => {
    const bioMap = groupMap.get(g)!;
    const replicates: NestedBioReplicateInput[] = [];
    for (const [bId, vals] of bioMap.entries()) {
      replicates.push({ id: bId, name: bId, values: vals });
    }
    return { id: g, name: g, replicates };
  });

  const method =
    options.method ??
    (groups.length === 2 ? 'nested_t' : 'nested_one_way_anova');
  return fitNestedModel(groups, method, options);
}
