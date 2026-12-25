/**
 * Damped Levenberg-Marquardt nonlinear least-squares engine with:
 *  - Column-scaled stacked Householder QR normal equations (stable across 12+ orders of magnitude)
 *  - Nielsen step control & active-set projected box constraints (`fixed`, `min`, `max`)
 *  - Deterministic multi-start heuristic grid (zero randomness)
 *  - Observation weighting (`none`, `1/Y`, `1/Y^2`, `1/X`, `1/X^2`, `1/SD^2`)
 *  - IRLS robust regression (`lorentzian` / ROUT, `huber`, `tukey`)
 *  - Global shared-parameter multi-dataset fits
 *  - Extra sum-of-squares F-test, AICc & Akaike weights
 *  - Unknowns interpolation (`Y from X` and `X from Y` with 95% CIs)
 *  - Exact Wald-Wolfowitz runs test + simple linear regression + ANCOVA slope comparison
 *
 * Zero DOM / zero Node-only imports; zero `eval` / `Function`.
 */

import {
  fCdf,
  fQuantile,
  fSf as fSurvival,
  inverseRegularizedIncompleteBeta as inverseRegularizedBeta,
  lnGamma,
  normalCdf,
  normalQuantile,
  regularizedIncompleteBeta,
  tQuantile as studentTQuantile,
  tTwoSidedP as studentTTwoSidedP,
} from '../math/index.js';
import {
  EQUATION_CATALOG,
  type EquationDefinition,
  getEquation,
} from './equations.js';

export {
  fCdf,
  fQuantile,
  fSurvival,
  inverseRegularizedBeta,
  normalCdf,
  normalQuantile,
  regularizedIncompleteBeta,
  studentTQuantile,
  studentTTwoSidedP,
};

function assertValidConfidenceLevel(confidenceLevel: number): void {
  if (!Number.isFinite(confidenceLevel) || confidenceLevel <= 0 || confidenceLevel >= 1) {
    throw new RangeError(
      `confidenceLevel must be a finite number in (0, 1) (got ${confidenceLevel})`,
    );
  }
}

function assertValidAlpha(alpha: number): void {
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError(`alpha must be a finite number in (0, 1) (got ${alpha})`);
  }
}

export type WeightingMode =
  | 'none'
  | '1/Y'
  | '1/Y^2'
  | '1/Y2'
  | '1/X'
  | '1/X^2'
  | '1/X2'
  | '1/SD^2'
  | '1/SD2';
export type RobustLossMode = 'none' | 'lorentzian' | 'huber' | 'tukey';

export interface ParameterConstraint {
  readonly fixed?: number;
  readonly min?: number;
  readonly max?: number;
}

export interface NonlinearFitOptions {
  readonly constraints?: Readonly<Record<string, ParameterConstraint>>;
  readonly initialValues?: Readonly<Record<string, number>>;
  readonly weighting?: WeightingMode;
  readonly sd?: ArrayLike<number>;
  readonly nReplicates?: ArrayLike<number>;
  readonly robustLoss?: RobustLossMode;
  readonly routQ?: number; // e.g. 0.01 (1%) for ROUT outlier detection
  readonly multiStart?: boolean;
  readonly maxIterations?: number;
  readonly tolerance?: number;
  readonly confidenceLevel?: number; // default 0.95
  readonly useDefaultBounds?: boolean; // default true
}

export interface ParameterEstimate {
  readonly name: string;
  readonly estimate: number;
  readonly se: number;
  readonly waldLower: number;
  readonly waldUpper: number;
  readonly tStat: number;
  readonly pValue: number;
  readonly fixed: boolean;
  readonly atBound: 'none' | 'min' | 'max';
}

export interface CollinearPair {
  readonly paramA: string;
  readonly paramB: string;
  readonly r: number;
}

export interface RunsTestResult {
  readonly nAbove: number;
  readonly nBelow: number;
  readonly nRuns: number;
  readonly expectedRuns: number;
  readonly pValue: number;
  readonly deviationFromModel: boolean;
}

export interface CurveRoutOutlier {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly residual: number;
  readonly tScore: number;
  readonly pValue: number;
  readonly qValue: number;
}

export interface CurveRoutResult {
  readonly qThreshold: number;
  readonly rsdr: number;
  readonly df: number;
  readonly outlierIndices: readonly number[];
  readonly outliers: readonly CurveRoutOutlier[];
}

export interface NonlinearFitResult {
  readonly equationId: string;
  readonly equationName: string;
  readonly formula: string;
  readonly converged: boolean;
  readonly iterations: number;
  readonly stopReason: string;
  readonly parameters: Readonly<Record<string, number>>;
  readonly parameterList: readonly ParameterEstimate[];
  readonly derivedParameters: Readonly<Record<string, number>>;
  readonly freeParameterNames: readonly string[];
  readonly covarianceMatrix: readonly (readonly number[])[];
  readonly correlationMatrix: readonly (readonly number[])[];
  readonly maxParameterCorrelation: number;
  readonly collinearPairs: readonly CollinearPair[];
  readonly conditionNumber: number;
  readonly rank: number;
  readonly ambiguous: boolean;
  readonly n: number;
  readonly nFreeParams: number;
  readonly df: number;
  readonly ssWeighted: number;
  readonly ssUnweighted: number;
  readonly ssTotal: number;
  readonly rSquared: number;
  readonly adjustedRSquared: number;
  readonly syx: number;
  readonly aic: number;
  readonly aicc: number;
  readonly bic: number;
  readonly weighting: WeightingMode;
  readonly robustLoss: RobustLossMode;
  readonly robustScale?: number;
  readonly confidenceLevel: number;
  readonly fittedY: readonly number[];
  readonly residuals: readonly number[];
  readonly weightedResiduals: readonly number[];
  readonly weights: readonly number[];
  readonly runsTest: RunsTestResult;
  readonly routOutliers?: CurveRoutResult;
}

export interface GlobalDatasetInput {
  readonly id: string;
  readonly name?: string;
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
  readonly sd?: ArrayLike<number>;
  readonly nReplicates?: ArrayLike<number>;
  readonly initialValues?: Readonly<Record<string, number>>;
  readonly constraints?: Readonly<Record<string, ParameterConstraint>>;
}

export interface GlobalNonlinearFitOptions {
  readonly sharedParameters: readonly string[];
  readonly constraints?: Readonly<Record<string, ParameterConstraint>>;
  readonly initialValues?: Readonly<Record<string, number>>;
  readonly weighting?: WeightingMode;
  readonly robustLoss?: RobustLossMode;
  readonly multiStart?: boolean;
  readonly maxIterations?: number;
  readonly tolerance?: number;
  readonly confidenceLevel?: number;
  readonly useDefaultBounds?: boolean;
}

export interface GlobalDatasetFitSummary {
  readonly id: string;
  readonly name: string;
  readonly n: number;
  readonly parameters: Readonly<Record<string, number>>;
  readonly parameterList: readonly ParameterEstimate[];
  readonly derivedParameters: Readonly<Record<string, number>>;
  readonly ssWeighted: number;
  readonly ssUnweighted: number;
  readonly rSquared: number;
  readonly adjustedRSquared: number;
  readonly fittedY: readonly number[];
  readonly residuals: readonly number[];
  readonly weights: readonly number[];
  readonly runsTest: RunsTestResult;
}

export interface GlobalNonlinearFitResult {
  readonly equationId: string;
  readonly equationName: string;
  readonly formula: string;
  readonly sharedParameters: readonly string[];
  readonly converged: boolean;
  readonly iterations: number;
  readonly stopReason: string;
  readonly datasets: readonly GlobalDatasetFitSummary[];
  readonly globalParameterNames: readonly string[];
  readonly globalParameterList: readonly ParameterEstimate[];
  readonly covarianceMatrix: readonly (readonly number[])[];
  readonly correlationMatrix: readonly (readonly number[])[];
  readonly maxParameterCorrelation: number;
  readonly collinearPairs: readonly CollinearPair[];
  readonly conditionNumber: number;
  readonly rank: number;
  readonly ambiguous: boolean;
  readonly totalN: number;
  readonly nFreeParams: number;
  readonly df: number;
  readonly ssWeighted: number;
  readonly ssUnweighted: number;
  readonly rSquared: number;
  readonly adjustedRSquared: number;
  readonly weights: readonly number[];
  readonly syx: number;
  readonly aic: number;
  readonly aicc: number;
  readonly bic: number;
  readonly confidenceLevel: number;
}

export interface FTestComparisonResult {
  readonly nullModelName: string;
  readonly altModelName: string;
  readonly ssNull: number;
  readonly dfNull: number;
  readonly ssAlt: number;
  readonly dfAlt: number;
  readonly dfNum: number;
  readonly dfDen: number;
  readonly fStat: number;
  readonly pValue: number;
  readonly alpha: number;
  readonly preferredModel: 'null' | 'alternative';
  readonly conclusion: string;
}

export interface AICcModelSummary {
  readonly id: string;
  readonly name: string;
  readonly n: number;
  readonly nFreeParams: number;
  readonly ss: number;
  readonly aicc: number;
  readonly deltaAICc: number;
  readonly akaikeWeight: number;
  readonly evidenceRatio: number;
}

export interface AICcComparisonResult {
  readonly models: readonly AICcModelSummary[];
  readonly preferredModelId: string;
  readonly probabilityPreferred: number;
}

export interface InterpolatedPoint {
  readonly input: number;
  readonly interpolated: number;
  readonly se: number;
  readonly ciLower: number;
  readonly ciUpper: number;
  readonly predLower?: number;
  readonly predUpper?: number;
  readonly extrapolated: boolean;
}

export interface SimpleLinearResult {
  readonly slope: number;
  readonly slopeSE: number;
  readonly slopeCI: readonly [number, number];
  readonly intercept: number;
  readonly interceptSE: number;
  readonly interceptCI: readonly [number, number];
  readonly xIntercept: number;
  readonly rSquared: number;
  readonly r: number;
  readonly syx: number;
  readonly fStat: number;
  readonly pValue: number;
  readonly n: number;
  readonly df: number;
  readonly ssRes: number;
  readonly ssTotal: number;
  readonly fittedY: readonly number[];
  readonly residuals: readonly number[];
  readonly runsTest: RunsTestResult;
}

export interface LinearAncovaComparison {
  readonly slopeTest: {
    readonly fStat: number;
    readonly dfNum: number;
    readonly dfDen: number;
    readonly pValue: number;
    readonly slopesDiffer: boolean;
  };
  readonly interceptTest?: {
    readonly pooledSlope: number;
    readonly fStat: number;
    readonly dfNum: number;
    readonly dfDen: number;
    readonly pValue: number;
    readonly interceptsDiffer: boolean;
  };
  readonly perDataset: readonly (SimpleLinearResult & { readonly id: string })[];
}

// Special functions (normalCdf, normalQuantile, fCdf, fSurvival, studentTTwoSidedP,
// studentTQuantile, fQuantile, regularizedIncompleteBeta, inverseRegularizedBeta, lnGamma)
// are imported from ../math/index.js (single authoritative NaN-safe source of truth).

// ============================================================================
// Column-Scaled Householder QR Linear Algebra Primitives (zero-dep Float64)
// ============================================================================

/**
 * Factorize `colMajorA` (`m x p`, `m >= p`) via in-place Householder QR and return a
 * reusable solver `solveRHS(rhsB)` for `min ||A x - b||_2` (returning zeros for zero-pivot columns).
 */
function factorizeHouseholderQR(
  colMajorA: Float64Array,
  m: number,
  p: number,
): (rhsB: Float64Array) => Float64Array {
  const rDiag = new Float64Array(p);
  const invNormV2s = new Float64Array(p);

  for (let k = 0; k < p; k++) {
    const colOffset = k * m;
    let maxA = 0;
    for (let i = k; i < m; i++) {
      const v = Math.abs(colMajorA[colOffset + i]!);
      if (v > maxA) maxA = v;
    }
    if (maxA === 0) {
      rDiag[k] = 0;
      continue;
    }

    let sumSq = 0;
    for (let i = k; i < m; i++) {
      const scaled = colMajorA[colOffset + i]! / maxA;
      sumSq += scaled * scaled;
    }
    const norm0 = maxA * Math.sqrt(sumSq);
    const akk = colMajorA[colOffset + k]!;
    const norm = akk > 0 ? -norm0 : norm0;
    rDiag[k] = norm;

    const v0 = akk - norm;
    const invNormV2 = 1 / (-norm * v0);
    colMajorA[colOffset + k] = v0;
    invNormV2s[k] = invNormV2;

    for (let j = k + 1; j < p; j++) {
      const jOff = j * m;
      let dot = 0;
      for (let i = k; i < m; i++) {
        dot += colMajorA[colOffset + i]! * colMajorA[jOff + i]!;
      }
      const scale = dot * invNormV2;
      for (let i = k; i < m; i++) {
        colMajorA[jOff + i] = colMajorA[jOff + i]! - scale * colMajorA[colOffset + i]!;
      }
    }
  }

  return (rhsIn: Float64Array): Float64Array => {
    const rhsB = new Float64Array(rhsIn);
    for (let k = 0; k < p; k++) {
      if (rDiag[k] === 0) continue;
      const colOffset = k * m;
      let dotB = 0;
      for (let i = k; i < m; i++) {
        dotB += colMajorA[colOffset + i]! * rhsB[i]!;
      }
      const scaleB = dotB * invNormV2s[k]!;
      for (let i = k; i < m; i++) {
        rhsB[i] = rhsB[i]! - scaleB * colMajorA[colOffset + i]!;
      }
    }

    const x = new Float64Array(p);
    for (let k = p - 1; k >= 0; k--) {
      let sum = rhsB[k]!;
      for (let j = k + 1; j < p; j++) {
        sum -= colMajorA[j * m + k]! * x[j]!;
      }
      const diag = rDiag[k]!;
      x[k] = Math.abs(diag) > 1e-300 ? sum / diag : 0;
    }
    return x;
  };
}

interface UnscaledCovarianceResult {
  readonly invJtWJ: number[][]; // p x p matrix of (J^T W J)^(-1)
  readonly rank: number;
  readonly conditionNumber: number;
}

/**
 * Compute (J^T W J)^{-1}, numerical rank, and condition number via column-scaled
 * pivoted Householder QR directly on the weighted Jacobian (never squaring condition number).
 * Inspects raw column norms ||W^{1/2} J[:,j]||_2 BEFORE column normalization so vanishing
 * derivatives reduce effective rank and flag ill-conditioning instead of being masked.
 */
function computeInvJtWJ(
  weightedJacobianColMajor: Float64Array,
  n: number,
  p: number,
  freeParams?: Float64Array,
  yScale = 1,
  wNorm = 0,
): UnscaledCovarianceResult {
  if (p === 0) {
    return { invJtWJ: [], rank: 0, conditionNumber: 1 };
  }

  const A = new Float64Array(weightedJacobianColMajor);
  const colScales = new Float64Array(p);
  const perm = new Int32Array(p);

  let maxColScale = 0;
  for (let j = 0; j < p; j++) {
    perm[j] = j;
    const off = j * n;
    let maxA = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.abs(A[off + i]!);
      if (a > maxA) maxA = a;
    }
    if (maxA === 0 || !Number.isFinite(maxA)) {
      colScales[j] = 0;
      continue;
    }
    let s2 = 0;
    for (let i = 0; i < n; i++) {
      const v = A[off + i]! / maxA;
      s2 += v * v;
    }
    const norm = maxA * Math.sqrt(s2);
    colScales[j] = Number.isFinite(norm) ? norm : 0;
    if (colScales[j]! > maxColScale) maxColScale = colScales[j]!;
  }

  // Inspect raw column norms before normalization to detect vanishing-derivative columns
  // while preserving legitimate unit-scaled parameters (e.g. EC50 = 1e-12 M or B2 = 1e-15).
  const colTol = Math.max(n, p) * 2.220446049250313e-16;
  const elas = new Float64Array(p);
  let maxElas = 0;
  if (freeParams && freeParams.length === p) {
    for (let j = 0; j < p; j++) {
      const e = colScales[j]! * Math.abs(freeParams[j]!);
      elas[j] = e;
      if (e > maxElas) maxElas = e;
    }
  }

  const isNearZeroAdditive = (j: number): boolean =>
    Boolean(
      freeParams &&
        wNorm > 0 &&
        colScales[j]! >= 1e-6 * wNorm &&
        colScales[j]! <= 10 * wNorm &&
        Math.abs(freeParams[j]!) <= 1e-6 * yScale,
    );

  const refElas = Math.max(maxElas, wNorm > 0 ? wNorm * yScale : 0);

  for (let j = 0; j < p; j++) {
    const off = j * n;
    const norm = colScales[j]!;
    let vanishing = norm <= 0 || !Number.isFinite(norm);
    if (!vanishing && maxColScale > 0 && norm <= colTol * maxColScale) {
      if (!freeParams || refElas <= 0) {
        vanishing = true;
      } else if (elas[j]! <= colTol * refElas && !isNearZeroAdditive(j)) {
        vanishing = true;
      }
    }
    if (!vanishing && maxColScale > 0 && refElas > 0 && norm <= 1e-10 * maxColScale) {
      const pMag = freeParams ? (Math.abs(freeParams[j]!) > 0 ? Math.abs(freeParams[j]!) : 1) : 1;
      if (norm * pMag <= 1e-10 * refElas && !isNearZeroAdditive(j)) {
        vanishing = true;
      }
    }
    if (vanishing) {
      colScales[j] = 0;
      for (let i = 0; i < n; i++) A[off + i] = 0;
    } else {
      for (let i = 0; i < n; i++) {
        A[off + i] = A[off + i]! / norm;
      }
    }
  }

  // Column-pivoted Householder QR on column-normalized A
  const rDiag = new Float64Array(p);
  const maxSteps = Math.min(n, p);
  for (let k = 0; k < maxSteps; k++) {
    // Select pivot column with largest remaining norm
    let pivCol = k;
    let bestNorm2 = -1;
    for (let j = k; j < p; j++) {
      const off = j * n;
      let s2 = 0;
      for (let i = k; i < n; i++) {
        const v = A[off + i]!;
        s2 += v * v;
      }
      if (s2 > bestNorm2) {
        bestNorm2 = s2;
        pivCol = j;
      }
    }
    if (pivCol !== k) {
      const tmpP = perm[k]!;
      perm[k] = perm[pivCol]!;
      perm[pivCol] = tmpP;
      const offK = k * n;
      const offP = pivCol * n;
      for (let i = 0; i < n; i++) {
        const tmp = A[offK + i]!;
        A[offK + i] = A[offP + i]!;
        A[offP + i] = tmp;
      }
    }

    const colOffset = k * n;
    const norm0 = Math.sqrt(Math.max(bestNorm2, 0));
    if (norm0 === 0) {
      rDiag[k] = 0;
      continue;
    }
    const akk = A[colOffset + k]!;
    const norm = akk > 0 ? -norm0 : norm0;
    rDiag[k] = norm;
    const v0 = akk - norm;
    const invNormV2 = 1 / (-norm * v0);
    A[colOffset + k] = v0;

    for (let j = k + 1; j < p; j++) {
      const jOff = j * n;
      let dot = 0;
      for (let i = k; i < n; i++) {
        dot += A[colOffset + i]! * A[jOff + i]!;
      }
      const scale = dot * invNormV2;
      for (let i = k; i < n; i++) {
        A[jOff + i] = A[jOff + i]! - scale * A[colOffset + i]!;
      }
    }
  }

  const rMax = maxSteps > 0 ? Math.abs(rDiag[0]!) : 0;
  const tolRank = Math.max(n, p) * 2.220446049250313e-16 * rMax;
  let rank = 0;
  let rMinPositive = rMax;
  for (let k = 0; k < maxSteps; k++) {
    const absD = Math.abs(rDiag[k]!);
    if (absD > tolRank && colScales[perm[k]!]! > 0) {
      rank++;
      if (absD < rMinPositive) rMinPositive = absD;
    }
  }
  let conditionNumber =
    rank < p || rMinPositive === 0 ? Infinity : rMax / rMinPositive;

  // Reflect extreme raw/elasticity scale collapse (e.g. near-vanishing derivatives
  // above machine epsilon) in the reported condition number.
  if (Number.isFinite(conditionNumber) && freeParams && refElas > 0 && maxColScale > 0) {
    let worstScaleSpread = 1;
    for (let j = 0; j < p; j++) {
      if (colScales[j]! > 0 && colScales[j]! < 1e-8 * maxColScale && !isNearZeroAdditive(j)) {
        const pMag = Math.abs(freeParams[j]!) > 0 ? Math.abs(freeParams[j]!) : 1;
        const eff = colScales[j]! * pMag;
        if (eff > 0 && eff < 1e-8 * refElas) {
          const spread = refElas / eff;
          if (spread > worstScaleSpread) worstScaleSpread = spread;
        }
      }
    }
    if (worstScaleSpread > conditionNumber) {
      conditionNumber = worstScaleSpread;
    }
  }

  // Invert upper triangular R (rank x rank)
  const rInv = new Float64Array(rank * rank); // row-major rank x rank
  for (let i = rank - 1; i >= 0; i--) {
    rInv[i * rank + i] = 1 / rDiag[i]!;
    for (let j = i + 1; j < rank; j++) {
      let sum = 0;
      for (let k = i + 1; k <= j; k++) {
        sum += A[k * n + i]! * rInv[k * rank + j]!;
      }
      rInv[i * rank + j] = -sum / rDiag[i]!;
    }
  }

  // Form (J^T W J)^{-1} = P C^{-1} R^{-1} R^{-T} C^{-1} P^T
  const invJtWJ: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  for (let i = 0; i < rank; i++) {
    const origI = perm[i]!;
    const sI = colScales[origI]!;
    for (let j = i; j < rank; j++) {
      const origJ = perm[j]!;
      const sJ = colScales[origJ]!;
      let dot = 0;
      for (let k = Math.max(i, j); k < rank; k++) {
        dot += rInv[i * rank + k]! * rInv[j * rank + k]!;
      }
      const val = sI > 0 && sJ > 0 ? dot / (sI * sJ) : Infinity;
      invJtWJ[origI]![origJ] = val;
      invJtWJ[origJ]![origI] = val;
    }
  }

  // For rank-deficient columns, mark diagonal as Infinity so SE reports unbounded/ambiguous
  if (rank < p) {
    for (let k = rank; k < p; k++) {
      const orig = perm[k]!;
      invJtWJ[orig]![orig] = Infinity;
    }
  }

  return { invJtWJ, rank, conditionNumber };
}

// ============================================================================
// Core Box-Constrained Column-Scaled Levenberg-Marquardt Engine
// ============================================================================

export interface RawLMProblem {
  readonly nObs: number;
  readonly nFree: number;
  readonly initialFree: Float64Array;
  readonly lowerBounds: Float64Array;
  readonly upperBounds: Float64Array;
  readonly baseWeights: Float64Array; // Observation weights w_i >= 0
  readonly evalResiduals: (freeParams: Float64Array, outRes: Float64Array) => boolean;
  readonly evalJacobian?: (
    freeParams: Float64Array,
    outJacColMajor: Float64Array,
  ) => boolean;
}

export interface RawLMSolution {
  readonly freeParams: Float64Array;
  readonly residuals: Float64Array; // unweighted y - f(x)
  readonly ssWeighted: number;
  readonly ssUnweighted: number;
  readonly converged: boolean;
  readonly iterations: number;
  readonly stopReason: string;
}

function clampToBox(
  vec: Float64Array,
  lb: Float64Array,
  ub: Float64Array,
): void {
  for (let j = 0; j < vec.length; j++) {
    const v = vec[j]!;
    if (v < lb[j]!) vec[j] = lb[j]!;
    else if (v > ub[j]!) vec[j] = ub[j]!;
  }
}

function evalFiniteDiffJacobian(
  problem: RawLMProblem,
  freeParams: Float64Array,
  baseResiduals: Float64Array,
  outJacColMajor: Float64Array,
): boolean {
  const { nObs, nFree, lowerBounds, upperBounds, evalResiduals } = problem;
  const trial = new Float64Array(freeParams);
  const resPlus = new Float64Array(nObs);
  const resMinus = new Float64Array(nObs);
  // Optimal central difference step h = eps^(1/3) * scale, proportional to |p| across 12+ orders
  const epsCbrt = 6.055454452393343e-6;

  for (let j = 0; j < nFree; j++) {
    const pj = freeParams[j]!;
    const scale = Math.abs(pj) > 1e-300 ? Math.abs(pj) : 1e-6;
    const h = epsCbrt * scale;
    const lb = lowerBounds[j]!;
    const ub = upperBounds[j]!;
    const canPlus = pj + h <= ub;
    const canMinus = pj - h >= lb;
    const colOff = j * nObs;

    if (canPlus && canMinus) {
      trial[j] = pj + h;
      const okP = evalResiduals(trial, resPlus);
      trial[j] = pj - h;
      const okM = evalResiduals(trial, resMinus);
      trial[j] = pj;
      if (okP && okM) {
        const inv2h = 0.5 / h;
        // r = y - f(x), so df/dp = -dr/dp = (rMinus - rPlus) / (2h)
        for (let i = 0; i < nObs; i++) {
          outJacColMajor[colOff + i] = (resMinus[i]! - resPlus[i]!) * inv2h;
        }
        continue;
      }
    }

    // One-sided fallback near hard domain bounds
    const step = canPlus ? h : canMinus ? -h : 0;
    if (step === 0) {
      for (let i = 0; i < nObs; i++) outJacColMajor[colOff + i] = 0;
      continue;
    }
    trial[j] = pj + step;
    const ok = evalResiduals(trial, resPlus);
    trial[j] = pj;
    if (!ok) return false;
    const invStep = 1 / step;
    for (let i = 0; i < nObs; i++) {
      outJacColMajor[colOff + i] = (baseResiduals[i]! - resPlus[i]!) * invStep;
    }
  }
  return true;
}

function computeWeightedSSR(
  residuals: Float64Array,
  weights: Float64Array,
): { ssW: number; ssU: number } {
  let ssW = 0;
  let ssU = 0;
  for (let i = 0; i < residuals.length; i++) {
    const r = residuals[i]!;
    const r2 = r * r;
    ssU += r2;
    ssW += weights[i]! * r2;
  }
  return { ssW, ssU };
}

/**
 * Core damped Levenberg-Marquardt solver with column-scaled stacked QR,
 * geodesic acceleration (Transtrum & Sethna 2012), Nielsen step-size control,
 * and active-set box constraints.
 */
export function runLevenbergMarquardt(
  problem: RawLMProblem,
  weights: Float64Array,
  maxIterations = 1000,
  tolerance = 1e-12,
): RawLMSolution {
  const { nObs, nFree, lowerBounds, upperBounds } = problem;
  const params = new Float64Array(problem.initialFree);
  clampToBox(params, lowerBounds, upperBounds);

  const residuals = new Float64Array(nObs);
  const okInit = problem.evalResiduals(params, residuals);
  if (!okInit) {
    return {
      freeParams: params,
      residuals,
      ssWeighted: Infinity,
      ssUnweighted: Infinity,
      converged: false,
      iterations: 0,
      stopReason: 'Non-finite residual at initial parameters',
    };
  }

  let { ssW, ssU } = computeWeightedSSR(residuals, weights);
  const ssInit = ssW;
  if (nFree === 0) {
    return {
      freeParams: params,
      residuals,
      ssWeighted: ssW,
      ssUnweighted: ssU,
      converged: true,
      iterations: 0,
      stopReason: 'No free parameters',
    };
  }

  const sqrtW = new Float64Array(nObs);
  for (let i = 0; i < nObs; i++) {
    sqrtW[i] = Math.sqrt(Math.max(weights[i]!, 0));
  }

  const jac = new Float64Array(nObs * nFree); // col-major df/dp
  const colScales = new Float64Array(nFree);
  const activeMask = new Uint8Array(nFree);
  const activeMap = new Int32Array(nFree);
  const grad = new Float64Array(nFree);
  const trialParams = new Float64Array(nFree);
  const trialRes = new Float64Array(nObs);
  const probeParams = new Float64Array(nFree);
  const probeRes = new Float64Array(nObs);

  let lambda = 1e-3;
  let nu = 2;
  let needJacobian = true;
  let geoRejectStreak = 0;
  let converged = false;
  let stopReason = 'Maximum iterations reached';
  let iter = 0;
  let lastMaxProjGrad = Infinity;
  let lastRawProjGradInf = Infinity;

  for (iter = 0; iter < maxIterations; iter++) {
    if (needJacobian) {
      const jacOk = problem.evalJacobian
        ? problem.evalJacobian(params, jac)
        : evalFiniteDiffJacobian(problem, params, residuals, jac);
      if (!jacOk) {
        stopReason = 'Non-finite Jacobian evaluation';
        break;
      }

      // Compute More column scaling d_j = max(d_j, ||W^{1/2} J_{:,j}||_2) and gradient g = J^T W r
      let maxProjGrad = 0;
      let rawProjGradInf = 0;
      for (let j = 0; j < nFree; j++) {
        const off = j * nObs;
        let maxAbs = 0;
        let g = 0;
        for (let i = 0; i < nObs; i++) {
          const wj = sqrtW[i]! * jac[off + i]!;
          const absWj = Math.abs(wj);
          if (absWj > maxAbs) maxAbs = absWj;
          g += wj * (sqrtW[i]! * residuals[i]!);
        }
        grad[j] = g;
        let norm = 0;
        if (maxAbs > 0) {
          let s2 = 0;
          for (let i = 0; i < nObs; i++) {
            const v = (sqrtW[i]! * jac[off + i]!) / maxAbs;
            s2 += v * v;
          }
          norm = maxAbs * Math.sqrt(s2);
        }
        if (norm > colScales[j]!) colScales[j] = norm;
        if (colScales[j]! < 1e-15) colScales[j] = 1;

        // Projected gradient check for active box bounds
        const lbScale = Math.max(Math.abs(lowerBounds[j]!), Math.abs(params[j]!), 1e-30);
        const ubScale = Math.max(Math.abs(upperBounds[j]!), Math.abs(params[j]!), 1e-30);
        const atLo =
          Number.isFinite(lowerBounds[j]!) &&
          params[j]! <= lowerBounds[j]! + 1e-13 * lbScale;
        const atHi =
          Number.isFinite(upperBounds[j]!) &&
          params[j]! >= upperBounds[j]! - 1e-13 * ubScale;
        const blocked = (atLo && g <= 0) || (atHi && g >= 0);
        activeMask[j] = blocked ? 0 : 1;
        if (!blocked) {
          const absG = Math.abs(g);
          if (absG > rawProjGradInf) rawProjGradInf = absG;
          const curScale = norm > 1e-30 ? norm : colScales[j]!;
          const scaledG =
            norm > 1e-30 && ssW > 0
              ? absG / (curScale * Math.max(Math.sqrt(ssW), 1e-30))
              : 0;
          if (scaledG > maxProjGrad) maxProjGrad = scaledG;
        }
      }
      lastMaxProjGrad = maxProjGrad;
      lastRawProjGradInf = rawProjGradInf;

      if (maxProjGrad <= tolerance) {
        converged = true;
        stopReason = 'Projected gradient converged';
        break;
      }
      needJacobian = false;
    }

    // Collect active (unblocked) free parameters
    let nAct = 0;
    for (let j = 0; j < nFree; j++) {
      if (activeMask[j]) activeMap[nAct++] = j;
    }
    if (nAct === 0) {
      converged = true;
      stopReason = 'All free parameters at active bounds';
      break;
    }

    // Build stacked column-scaled augmented matrix A_aug = [W^{1/2} J D^{-1}; sqrt(lambda) I]
    const mAug = nObs + nAct;
    const augA = new Float64Array(mAug * nAct);
    const augB = new Float64Array(mAug);
    const sqrtLambda = Math.sqrt(lambda);

    for (let i = 0; i < nObs; i++) {
      augB[i] = sqrtW[i]! * residuals[i]!;
    }
    for (let a = 0; a < nAct; a++) {
      const j = activeMap[a]!;
      const invD = 1 / colScales[j]!;
      const srcOff = j * nObs;
      const dstOff = a * mAug;
      for (let i = 0; i < nObs; i++) {
        augA[dstOff + i] = sqrtW[i]! * jac[srcOff + i]! * invD;
      }
      augA[dstOff + nObs + a] = sqrtLambda;
    }

    const solveRHS = factorizeHouseholderQR(augA, mAug, nAct);
    const deltaU = solveRHS(augB);

    // Compute velocity step and check box bounds for geodesic acceleration
    let normV2 = 0;
    let maxRelV = 0;
    let clampedVelocity = false;
    const rawStepAct = new Float64Array(nAct);
    for (let a = 0; a < nAct; a++) {
      const j = activeMap[a]!;
      const du = deltaU[a]!;
      normV2 += du * du;
      const vStep = du / colScales[j]!;
      rawStepAct[a] = vStep;
      const unclamped = params[j]! + vStep;
      if (unclamped < lowerBounds[j]! || unclamped > upperBounds[j]!) {
        clampedVelocity = true;
      }
      const rel = Math.abs(vStep) / Math.max(Math.abs(params[j]!), 1);
      if (rel > maxRelV) maxRelV = rel;
    }
    const normV = Math.sqrt(normV2);

    // Geodesic acceleration (Transtrum & Sethna 2012):
    // Reuses the same QR factorization to compute the second-order directional curvature step
    // and reject wild nonlinear overshoots (such as BoxBOD Start 1 jumping to exp(-115x)=0).
    let rejectGeo = false;
    if (!clampedVelocity && normV > 0 && Number.isFinite(normV)) {
      const h = Math.max(1e-4, Math.min(0.1, 1e-2 / Math.max(maxRelV, 0.1)));
      probeParams.set(params);
      for (let a = 0; a < nAct; a++) {
        const j = activeMap[a]!;
        probeParams[j] = params[j]! + h * rawStepAct[a]!;
      }
      if (problem.evalResiduals(probeParams, probeRes)) {
        const accB = new Float64Array(mAug);
        for (let i = 0; i < nObs; i++) {
          let jv = 0;
          for (let a = 0; a < nAct; a++) {
            const j = activeMap[a]!;
            jv += jac[j * nObs + i]! * rawStepAct[a]!;
          }
          const fvv = (2 / h) * ((residuals[i]! - probeRes[i]!) / h - jv);
          accB[i] = -sqrtW[i]! * fvv;
        }
        const accU = solveRHS(accB);
        let normA2 = 0;
        for (let a = 0; a < nAct; a++) {
          normA2 += accU[a]! * accU[a]!;
        }
        const normA = Math.sqrt(normA2);
        if (Number.isFinite(normA)) {
          if (normA / normV > 0.75) {
            // Always cap consecutive geodesic rejections so zero-initialized or kinked
            // models fall back to an ordinary damped LM step rather than diverging lambda.
            if (geoRejectStreak < 10 && lambda < 1e4) {
              rejectGeo = true;
            }
          } else {
            for (let a = 0; a < nAct; a++) {
              const j = activeMap[a]!;
              rawStepAct[a] = rawStepAct[a]! + 0.5 * (accU[a]! / colScales[j]!);
            }
          }
        }
      }
    }

    if (rejectGeo) {
      geoRejectStreak++;
      lambda *= nu;
      nu = Math.min(nu * 2, 1e8);
      if (lambda > 1e16) {
        stopReason = 'Damping diverged on high-curvature trial region';
        break;
      }
      continue;
    }

    // Unscale step and project to box constraints
    trialParams.set(params);
    let maxRelStep = 0;
    let predictedDecrease = 0;

    for (let a = 0; a < nAct; a++) {
      const j = activeMap[a]!;
      const rawStep = rawStepAct[a]!;
      const unclamped = params[j]! + rawStep;
      const clamped = Math.min(upperBounds[j]!, Math.max(lowerBounds[j]!, unclamped));
      const actualStep = clamped - params[j]!;
      trialParams[j] = clamped;
      const rel = Math.abs(actualStep) / Math.max(Math.abs(params[j]!), 1e-30);
      if (rel > maxRelStep) maxRelStep = rel;
      const actualDu = actualStep * colScales[j]!;
      const scaledGrad = grad[j]! / colScales[j]!;
      predictedDecrease += actualDu * (lambda * actualDu + scaledGrad);
    }

    const isStationaryOrZeroResidual = (): boolean =>
      ssW <= 1e-26 ||
      ssW <= 1e-18 * Math.max(ssInit, 1) ||
      lastMaxProjGrad <= Math.max(0.05, Math.sqrt(tolerance)) ||
      lastRawProjGradInf <= 1e-6 * (1 + ssW);

    if (maxRelStep <= tolerance) {
      if (lambda >= 1e8 && !isStationaryOrZeroResidual()) {
        converged = false;
        stopReason = 'Step collapsed under heavy damping without reaching stationary point';
      } else {
        converged = true;
        stopReason = 'Relative parameter step converged';
      }
      break;
    }

    const okTrial = problem.evalResiduals(trialParams, trialRes);
    if (!okTrial) {
      lambda *= nu;
      nu *= 2;
      if (lambda > 1e16) {
        stopReason = 'Damping diverged on non-finite trial region';
        break;
      }
      continue;
    }

    const { ssW: trialSSW, ssU: trialSSU } = computeWeightedSSR(trialRes, weights);
    const actualDecrease = ssW - trialSSW;

    if (actualDecrease > 0) {
      const relSSChange = actualDecrease / Math.max(ssW, 1e-300);
      const gainRatio = predictedDecrease > 0 ? actualDecrease / predictedDecrease : 1;

      params.set(trialParams);
      residuals.set(trialRes);
      ssW = trialSSW;
      ssU = trialSSU;
      needJacobian = true;
      geoRejectStreak = 0;

      // Nielsen smooth damping update
      const factor = 1 - Math.pow(2 * gainRatio - 1, 3);
      lambda = Math.max(1e-14, lambda * Math.max(1 / 3, Math.min(3, factor)));
      nu = 2;

      if (relSSChange <= tolerance * 0.1 && maxRelStep <= Math.sqrt(tolerance)) {
        converged = true;
        stopReason = 'Relative SSR change converged';
        break;
      }
    } else {
      lambda *= nu;
      nu = Math.min(nu * 2, 1e8);
      if (lambda > 1e16) {
        if (isStationaryOrZeroResidual()) {
          converged = true;
          stopReason = 'Step rejected at maximum damping (local stationary point)';
        } else {
          converged = false;
          stopReason = 'Maximum damping exceeded (lambda > 1e16) without reaching stationary point';
        }
        break;
      }
    }
  }

  return {
    freeParams: params,
    residuals,
    ssWeighted: ssW,
    ssUnweighted: ssU,
    converged,
    iterations: iter,
    stopReason,
  };
}

// ============================================================================
// Weighting, Robust IRLS (Lorentzian/ROUT, Huber, Tukey), Runs Test
// ============================================================================

export function computeObservationWeights(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  mode: WeightingMode,
  sd?: ArrayLike<number>,
  nReplicates?: ArrayLike<number>,
): Float64Array {
  const n = x.length;
  const w = new Float64Array(n);
  const floor = 1e-12;
  // Data-scaled zero guards for 1/Y, 1/Y^2, 1/X, 1/X^2 so exact Y=0 or X=0 points
  // never receive an astronomical 1e24 weight while preserving exact weights on non-zero data.
  let yFloor = floor;
  let xFloor = floor;
  if (mode === '1/Y' || mode === '1/Y^2' || mode === '1/Y2') {
    let maxAbsY = 0;
    for (let i = 0; i < n; i++) {
      const ay = Math.abs(y[i]!);
      if (Number.isFinite(ay) && ay > maxAbsY) maxAbsY = ay;
    }
    const zeroThresh = maxAbsY * 1e-12;
    let minPosY = Infinity;
    for (let i = 0; i < n; i++) {
      const ay = Math.abs(y[i]!);
      if (Number.isFinite(ay) && ay > zeroThresh && ay < minPosY) minPosY = ay;
    }
    if (Number.isFinite(minPosY) && minPosY > 0) {
      yFloor = minPosY;
    }
  } else if (mode === '1/X' || mode === '1/X^2' || mode === '1/X2') {
    let maxAbsX = 0;
    for (let i = 0; i < n; i++) {
      const ax = Math.abs(x[i]!);
      if (Number.isFinite(ax) && ax > maxAbsX) maxAbsX = ax;
    }
    const zeroThresh = maxAbsX * 1e-12;
    let minPosX = Infinity;
    for (let i = 0; i < n; i++) {
      const ax = Math.abs(x[i]!);
      if (Number.isFinite(ax) && ax > zeroThresh && ax < minPosX) minPosX = ax;
    }
    if (Number.isFinite(minPosX) && minPosX > 0) {
      xFloor = minPosX;
    }
  }

  let sdFloor = 1;
  if (mode === '1/SD^2' || mode === '1/SD2') {
    let minY = Infinity;
    let maxY = -Infinity;
    let maxAbsY = 0;
    const posSdsList: number[] = [];
    for (let i = 0; i < n; i++) {
      const yi = y[i]!;
      if (Number.isFinite(yi)) {
        if (yi < minY) minY = yi;
        if (yi > maxY) maxY = yi;
        const ay = Math.abs(yi);
        if (ay > maxAbsY) maxAbsY = ay;
      }
      if (sd) {
        const si = Math.abs(sd[i]!);
        if (Number.isFinite(si) && si > 0) {
          posSdsList.push(si);
        }
      }
    }
    if (posSdsList.length > 0) {
      const sortedSds = Float64Array.from(posSdsList).sort();
      const minPosSd = sortedSds[0]!;
      const medianPosSd = quantileSorted(sortedSds, 0.5);
      sdFloor = Math.max(1e-4 * medianPosSd, 0.1 * minPosSd, maxAbsY * 1e-12, 1e-150);
    } else {
      const ySpan = Number.isFinite(maxY - minY) && maxY > minY ? maxY - minY : maxAbsY;
      sdFloor = ySpan > 0 ? Math.max(ySpan * 1e-4, 1e-150) : 1;
    }
  }

  for (let i = 0; i < n; i++) {
    switch (mode) {
      case 'none':
        w[i] = 1;
        break;
      case '1/Y':
        w[i] = 1 / Math.max(Math.abs(y[i]!), yFloor);
        break;
      case '1/Y^2':
      case '1/Y2': {
        const ay = Math.max(Math.abs(y[i]!), yFloor);
        w[i] = 1 / (ay * ay);
        break;
      }
      case '1/X':
        w[i] = 1 / Math.max(Math.abs(x[i]!), xFloor);
        break;
      case '1/X^2':
      case '1/X2': {
        const ax = Math.max(Math.abs(x[i]!), xFloor);
        w[i] = 1 / (ax * ax);
        break;
      }
      case '1/SD^2':
      case '1/SD2': {
        const rawS = sd ? Math.abs(sd[i]!) : sdFloor;
        const nRep = nReplicates && nReplicates[i]! > 0 ? nReplicates[i]! : 1;
        const safeS = Math.max(Number.isFinite(rawS) && rawS > 0 ? rawS : sdFloor, sdFloor, 1e-150);
        w[i] = nRep / (safeS * safeS);
        break;
      }
    }
  }

  if ((mode === '1/SD^2' || mode === '1/SD2') && n > 1) {
    let minPosW = Infinity;
    for (let i = 0; i < n; i++) {
      const wi = w[i]!;
      if (Number.isFinite(wi) && wi > 0 && wi < minPosW) minPosW = wi;
    }
    if (Number.isFinite(minPosW) && minPosW > 0) {
      const maxAllowedW = minPosW * 1e8;
      for (let i = 0; i < n; i++) {
        if (!Number.isFinite(w[i]!) || w[i]! > maxAllowedW) {
          w[i] = maxAllowedW;
        }
      }
    }
  }
  return w;
}

function quantileSorted(sorted: Float64Array, q: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0]!;
  const pos = q * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  const frac = pos - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

function quantileSortedType6(sorted: Float64Array, q: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0]!;
  const pos = Math.min(n - 1, Math.max(0, q * (n + 1) - 1));
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  const frac = pos - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

/**
 * Motulsky & Brown (2006) Robust Standard Deviation of Residuals (RSDR):
 * P68.27(|r|) * N / (N - K) using Weibull/Prism rank p * (N + 1).
 */
export function computeRSDR(
  residuals: ArrayLike<number>,
  nFreeParams: number,
  baseWeights?: ArrayLike<number>,
): number {
  const n = residuals.length;
  const absRes = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const sw = baseWeights ? Math.sqrt(Math.max(baseWeights[i]!, 0)) : 1;
    absRes[i] = Math.abs(residuals[i]! * sw);
  }
  absRes.sort();
  const p68 = quantileSortedType6(absRes, 0.682689492137086);
  const df = Math.max(n - nFreeParams, 1);
  return (p68 * n) / df;
}

/**
 * Build outlier-trimmed (x, y) subsets for robust initial-parameter estimation so a single
 * gross outlier (e.g. 1e5 or 1e6) never corrupts closed-form initial guesses.
 */
function buildRobustTrimmedXY(
  xs: readonly number[],
  ys: readonly number[],
): Array<{ xs: number[]; ys: number[] }> {
  const n = xs.length;
  if (n < 5) return [];
  const sortedY = Float64Array.from(ys);
  sortedY.sort();
  const q1 = quantileSorted(sortedY, 0.25);
  const q3 = quantileSorted(sortedY, 0.75);
  const iqr = q3 - q1;
  const subsets: Array<{ xs: number[]; ys: number[] }> = [];

  if (iqr > 0) {
    const loFence = q1 - 2.5 * iqr;
    const hiFence = q3 + 2.5 * iqr;
    const fx: number[] = [];
    const fy: number[] = [];
    for (let i = 0; i < n; i++) {
      const yi = ys[i]!;
      if (yi >= loFence && yi <= hiFence) {
        fx.push(xs[i]!);
        fy.push(yi);
      }
    }
    if (fx.length >= 4 && fx.length < n) {
      subsets.push({ xs: fx, ys: fy });
    }
  }

  // Also include a symmetric top/bottom-10% Y-trimmed subset (minimum 1 point each side when n >= 7)
  if (n >= 7) {
    const trimCount = Math.max(1, Math.floor(n * 0.1));
    const loCut = sortedY[trimCount]!;
    const hiCut = sortedY[n - 1 - trimCount]!;
    const tx: number[] = [];
    const ty: number[] = [];
    for (let i = 0; i < n; i++) {
      const yi = ys[i]!;
      if (yi >= loCut && yi <= hiCut) {
        tx.push(xs[i]!);
        ty.push(yi);
      }
    }
    if (tx.length >= 4 && tx.length < n) {
      subsets.push({ xs: tx, ys: ty });
    }
  }

  return subsets;
}

function computeRobustObjective(
  residuals: ArrayLike<number>,
  baseWeights: Float64Array,
  scale: number,
  mode: RobustLossMode,
): number {
  const s = Math.max(scale, 1e-30);
  let total = 0;
  for (let i = 0; i < residuals.length; i++) {
    const u = Math.abs(residuals[i]! * Math.sqrt(Math.max(baseWeights[i]!, 0))) / s;
    if (!Number.isFinite(u)) return Infinity;
    if (mode === 'lorentzian') {
      total += Math.log1p(u * u);
    } else if (mode === 'huber') {
      const c = 1.345;
      total += u <= c ? 0.5 * u * u : c * (u - 0.5 * c);
    } else if (mode === 'tukey') {
      const c = 4.685;
      if (u >= c) {
        total += (c * c) / 6;
      } else {
        const t = 1 - (u / c) * (u / c);
        total += ((c * c) / 6) * (1 - t * t * t);
      }
    } else {
      total += u * u;
    }
  }
  return total;
}

function evaluateInitialSolution(
  problem: RawLMProblem,
  weights: Float64Array,
  initFree: Float64Array,
): RawLMSolution | null {
  const params = new Float64Array(initFree);
  clampToBox(params, problem.lowerBounds, problem.upperBounds);
  const residuals = new Float64Array(problem.nObs);
  if (!problem.evalResiduals(params, residuals)) return null;
  const { ssW, ssU } = computeWeightedSSR(residuals, weights);
  return {
    freeParams: params,
    residuals,
    ssWeighted: ssW,
    ssUnweighted: ssU,
    converged: false,
    iterations: 0,
    stopReason: 'Initial evaluation',
  };
}

function applyRobustIRLS(
  problem: RawLMProblem,
  baseWeights: Float64Array,
  initialSol: RawLMSolution,
  mode: RobustLossMode,
  maxIter: number,
  tolerance: number,
  outerIters = 20,
  dataYScale = 0,
): { solution: RawLMSolution; finalWeights: Float64Array; robustScale: number } {
  const n = problem.nObs;
  let current = initialSol;
  const effWeights = new Float64Array(baseWeights);

  const computeScaleFloor = (residuals: Float64Array): number => {
    let maxWeightedRes = 0;
    for (let i = 0; i < n; i++) {
      const wr = Math.abs(residuals[i]! * Math.sqrt(Math.max(baseWeights[i]!, 0)));
      if (Number.isFinite(wr) && wr > maxWeightedRes) maxWeightedRes = wr;
    }
    return Math.max(1e-300, Math.max(dataYScale, maxWeightedRes) * 1e-12);
  };

  let scale = Math.max(
    computeRSDR(current.residuals, problem.nFree, baseWeights),
    computeScaleFloor(current.residuals),
  );

  for (let outer = 0; outer < outerIters; outer++) {
    const prevParams = new Float64Array(current.freeParams);
    scale = Math.max(
      computeRSDR(current.residuals, problem.nFree, baseWeights),
      computeScaleFloor(current.residuals),
    );

    for (let i = 0; i < n; i++) {
      const rScaled = Math.abs(current.residuals[i]! * Math.sqrt(baseWeights[i]!)) / scale;
      let wRob = 1;
      if (mode === 'lorentzian') {
        // Motulsky & Brown (2006) Lorentzian weight 1 / (1 + (r / s)^2)
        wRob = 1 / (1 + rScaled * rScaled);
      } else if (mode === 'huber') {
        const c = 1.345;
        wRob = rScaled <= c ? 1 : c / rScaled;
      } else if (mode === 'tukey') {
        const c = 4.685;
        if (rScaled >= c) {
          wRob = 1e-12;
        } else {
          const u = rScaled / c;
          const t = 1 - u * u;
          wRob = Math.max(t * t, 1e-12);
        }
      }
      effWeights[i] = baseWeights[i]! * wRob;
    }

    const stepProblem: RawLMProblem = {
      ...problem,
      initialFree: current.freeParams,
    };
    current = runLevenbergMarquardt(stepProblem, effWeights, Math.min(maxIter, 150), tolerance);

    // Check parameter stabilization across IRLS steps
    let maxDiff = 0;
    for (let j = 0; j < current.freeParams.length; j++) {
      const d =
        Math.abs(current.freeParams[j]! - prevParams[j]!) /
        Math.max(Math.abs(current.freeParams[j]!), 1e-30);
      if (d > maxDiff) maxDiff = d;
    }
    if (maxDiff < 1e-8) break;
  }

  return { solution: current, finalWeights: effWeights, robustScale: scale };
}

/**
 * Motulsky & Brown (2006) ROUT outlier detection on nonlinear regression residuals.
 */
export function detectCurveOutliersROUT(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  residuals: ArrayLike<number>,
  nFreeParams: number,
  qThreshold = 0.01,
  baseWeights?: ArrayLike<number>,
): CurveRoutResult {
  const n = residuals.length;
  const df = Math.max(n - nFreeParams, 1);
  const rsdr = computeRSDR(residuals, nFreeParams, baseWeights);

  let maxAbsRes = 0;
  let maxAbsY = 0;
  for (let i = 0; i < n; i++) {
    const sw = baseWeights ? Math.sqrt(Math.max(baseWeights[i]!, 0)) : 1;
    const ar = Math.abs(residuals[i]! * sw);
    if (ar > maxAbsRes) maxAbsRes = ar;
    const ay = Math.abs(y[i]! * sw);
    if (ay > maxAbsY) maxAbsY = ay;
  }
  const scaleFloor = Math.max(1e-300, Math.max(maxAbsY, maxAbsRes) * 1e-12);

  if (maxAbsRes <= scaleFloor || n <= nFreeParams + 1) {
    return { qThreshold, rsdr, df, outlierIndices: [], outliers: [] };
  }
  const effRsdr = Math.max(rsdr, scaleFloor);

  const scored: Array<{
    index: number;
    x: number;
    y: number;
    residual: number;
    tScore: number;
    pValue: number;
  }> = [];

  for (let i = 0; i < n; i++) {
    const sw = baseWeights ? Math.sqrt(Math.max(baseWeights[i]!, 0)) : 1;
    const tScore = Math.abs(residuals[i]! * sw) / effRsdr;
    const pValue = studentTTwoSidedP(tScore, df);
    scored.push({
      index: i,
      x: x[i]!,
      y: y[i]!,
      residual: residuals[i]!,
      tScore,
      pValue,
    });
  }

  // Sort ascending by pValue (largest |residual| first)
  scored.sort((a, b) => a.pValue - b.pValue);

  // Motulsky & Brown (2006): apply BH FDR within the top 30% largest residuals,
  // extending across tied |residual| / tScore values so identical points receive identical flags
  // invariant to input permutation.
  let candidateLimit = Math.max(1, Math.floor(n * 0.3));
  if (candidateLimit < n) {
    const boundaryT = scored[candidateLimit - 1]!.tScore;
    const tieTol = 1e-12 * boundaryT;
    while (
      candidateLimit < n &&
      Math.abs(scored[candidateLimit]!.tScore - boundaryT) <= tieTol
    ) {
      candidateLimit++;
    }
  }
  let lastRejectedRank = -1;
  const qValues = new Array<number>(n).fill(1);
  let minQ = 1;
  for (let rank = n; rank >= 1; rank--) {
    const rawQ = (scored[rank - 1]!.pValue * n) / rank;
    if (rawQ < minQ) minQ = rawQ;
    qValues[rank - 1] = Math.min(1, minQ);
  }

  for (let k = 0; k < candidateLimit; k++) {
    const alphaI = ((k + 1) / n) * qThreshold;
    if (scored[k]!.pValue <= alphaI) {
      lastRejectedRank = k;
    }
  }
  if (lastRejectedRank >= 0) {
    const cutoffT = scored[lastRejectedRank]!.tScore;
    const tieTol = 1e-12 * cutoffT;
    while (
      lastRejectedRank + 1 < n &&
      Math.abs(scored[lastRejectedRank + 1]!.tScore - cutoffT) <= tieTol
    ) {
      lastRejectedRank++;
    }
  }

  const outliers: CurveRoutOutlier[] = [];
  const outlierIndices: number[] = [];
  for (let k = 0; k <= lastRejectedRank; k++) {
    const item = scored[k]!;
    outlierIndices.push(item.index);
    outliers.push({
      ...item,
      qValue: qValues[k]!,
    });
  }
  outlierIndices.sort((a, b) => a - b);

  return {
    qThreshold,
    rsdr,
    df,
    outlierIndices,
    outliers,
  };
}

function logChoose(n: number, k: number): number {
  if (k < 0 || k > n) return -Infinity;
  return lnGamma(n + 1) - lnGamma(k + 1) - lnGamma(n - k + 1);
}

/**
 * Exact Wald-Wolfowitz runs test on residuals ordered by X.
 * Replicates sharing identical X are grouped and averaged (per Prism / Motulsky & Ransnas)
 * so the test is strictly invariant to input row permutations.
 */
export function runsTest(x: ArrayLike<number>, residuals: ArrayLike<number>): RunsTestResult {
  const byX = new Map<number, number[]>();
  for (let i = 0; i < x.length; i++) {
    const xi = x[i]!;
    const ri = residuals[i]!;
    if (Number.isFinite(xi) && Number.isFinite(ri)) {
      let bucket = byX.get(xi);
      if (!bucket) {
        bucket = [];
        byX.set(xi, bucket);
      }
      bucket.push(ri);
    }
  }
  const uniqueXs = Array.from(byX.keys()).sort((a, b) => a - b);

  let nAbove = 0;
  let nBelow = 0;
  let nRuns = 0;
  let prevSign = 0;

  for (const xi of uniqueXs) {
    const bucket = byX.get(xi)!;
    let rEff: number;
    if (bucket.length === 1) {
      rEff = bucket[0]!;
    } else {
      // Sort before summing for strict floating-point permutation invariance
      bucket.sort((a, b) => a - b);
      let sum = 0;
      let maxAbs = 0;
      for (let k = 0; k < bucket.length; k++) {
        const v = bucket[k]!;
        sum += v;
        const av = Math.abs(v);
        if (av > maxAbs) maxAbs = av;
      }
      rEff = Math.abs(sum) <= 1e-14 * maxAbs * bucket.length ? 0 : sum / bucket.length;
    }
    if (rEff === 0) continue;
    const s = rEff > 0 ? 1 : -1;
    if (s > 0) nAbove++;
    else nBelow++;
    if (s !== prevSign) {
      nRuns++;
      prevSign = s;
    }
  }

  const total = nAbove + nBelow;
  if (nAbove === 0 || nBelow === 0) {
    return {
      nAbove,
      nBelow,
      nRuns,
      expectedRuns: total > 0 ? 1 : 0,
      pValue: 1,
      deviationFromModel: false,
    };
  }

  const expectedRuns = 1 + (2 * nAbove * nBelow) / total;

  let pValue: number;
  if (total <= 250) {
    // Exact combinatorial probability P(R <= nRuns)
    const logDenom = logChoose(total, nAbove);
    let prob = 0;
    for (let r = 2; r <= nRuns; r++) {
      if (r % 2 === 0) {
        const k = r / 2;
        if (k <= nAbove && k <= nBelow) {
          prob += 2 * Math.exp(logChoose(nAbove - 1, k - 1) + logChoose(nBelow - 1, k - 1) - logDenom);
        }
      } else {
        const k = (r - 1) / 2;
        if (k <= nAbove - 1 && k <= nBelow) {
          prob += Math.exp(logChoose(nAbove - 1, k) + logChoose(nBelow - 1, k - 1) - logDenom);
        }
        if (k <= nAbove && k <= nBelow - 1) {
          prob += Math.exp(logChoose(nAbove - 1, k - 1) + logChoose(nBelow - 1, k) - logDenom);
        }
      }
    }
    pValue = Math.min(1, Math.max(0, prob));
  } else {
    const variance =
      (2 * nAbove * nBelow * (2 * nAbove * nBelow - total)) /
      (total * total * (total - 1));
    const z = (nRuns + 0.5 - expectedRuns) / Math.sqrt(Math.max(variance, 1e-15));
    pValue = normalCdf(z);
  }

  return {
    nAbove,
    nBelow,
    nRuns,
    expectedRuns,
    pValue,
    deviationFromModel: pValue < 0.05,
  };
}

// ============================================================================
// Information Criteria Helpers (Prism / Burnham-Anderson AICc)
// ============================================================================

export function computeInformationCriteria(
  ss: number,
  n: number,
  nFreeParams: number,
): { aic: number; aicc: number; bic: number } {
  // For Gaussian least squares, K = nFreeParams + 1 (includes residual variance)
  const k = nFreeParams + 1;
  if (n <= 0 || !(ss > 0)) {
    return { aic: -Infinity, aicc: -Infinity, bic: -Infinity };
  }
  const nLogS = n * Math.log(ss / n);
  const aic = nLogS + 2 * k;
  const aicc = n - k - 1 > 0 ? aic + (2 * k * (k + 1)) / (n - k - 1) : Infinity;
  const bic = nLogS + k * Math.log(n);
  return { aic, aicc, bic };
}

function buildCovarianceStats(
  weightedJacColMajor: Float64Array,
  n: number,
  freeNames: readonly string[],
  ssWeighted: number,
  df: number,
  freeParams?: Float64Array,
  yScale = 1,
  wNorm = 0,
): {
  covarianceMatrix: number[][];
  correlationMatrix: number[][];
  seFree: number[];
  maxCorrelation: number;
  collinearPairs: CollinearPair[];
  conditionNumber: number;
  rank: number;
} {
  const p = freeNames.length;
  const { invJtWJ, rank, conditionNumber } = computeInvJtWJ(
    weightedJacColMajor,
    n,
    p,
    freeParams,
    yScale,
    wNorm,
  );
  const s2 = df > 0 ? ssWeighted / df : Infinity;

  const covarianceMatrix: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const correlationMatrix: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const seFree = new Array<number>(p).fill(Infinity);

  for (let i = 0; i < p; i++) {
    for (let j = 0; j < p; j++) {
      covarianceMatrix[i]![j] = s2 * invJtWJ[i]![j]!;
    }
    const v = covarianceMatrix[i]![i]!;
    seFree[i] = Number.isFinite(v) && v >= 0 ? Math.sqrt(v) : Infinity;
  }

  let maxCorrelation = 0;
  const collinearPairs: CollinearPair[] = [];
  for (let i = 0; i < p; i++) {
    correlationMatrix[i]![i] = 1;
    for (let j = i + 1; j < p; j++) {
      const denom = seFree[i]! * seFree[j]!;
      const r =
        Number.isFinite(denom) && denom > 0
          ? Math.max(-1, Math.min(1, covarianceMatrix[i]![j]! / denom))
          : Number.NaN;
      correlationMatrix[i]![j] = r;
      correlationMatrix[j]![i] = r;
      if (Number.isFinite(r)) {
        const ar = Math.abs(r);
        if (ar > maxCorrelation) maxCorrelation = ar;
        if (ar > 0.99) {
          collinearPairs.push({ paramA: freeNames[i]!, paramB: freeNames[j]!, r });
        }
      }
    }
  }

  return {
    covarianceMatrix,
    correlationMatrix,
    seFree,
    maxCorrelation,
    collinearPairs,
    conditionNumber,
    rank,
  };
}

// ============================================================================
// Single-Dataset Nonlinear Regression (`fitNonlinear`)
// ============================================================================

export function resolveEquation(equationOrId: EquationDefinition | string): EquationDefinition {
  if (typeof equationOrId !== 'string') return equationOrId;
  const eq = getEquation(equationOrId);
  if (!eq) {
    throw new Error(`Unknown nonlinear regression equation "${equationOrId}"`);
  }
  return eq;
}

/**
 * Fit a single XY dataset to any built-in or custom nonlinear equation.
 */
export function fitNonlinear(
  xInput: ArrayLike<number>,
  yInput: ArrayLike<number>,
  equationOrId: EquationDefinition | string,
  options: NonlinearFitOptions = {},
): NonlinearFitResult {
  const eq = resolveEquation(equationOrId);

  // Filter finite pairs (keeping original alignment via valid arrays)
  const xs: number[] = [];
  const ys: number[] = [];
  const sds: number[] = [];
  const nReps: number[] = [];
  for (let i = 0; i < xInput.length; i++) {
    const xi = xInput[i]!;
    const yi = yInput[i]!;
    if (Number.isFinite(xi) && Number.isFinite(yi)) {
      xs.push(xi);
      ys.push(yi);
      if (options.sd) sds.push(options.sd[i]!);
      if (options.nReplicates) nReps.push(options.nReplicates[i]!);
    }
  }

  const n = xs.length;
  if (n < 2) {
    throw new Error(`Nonlinear regression requires at least 2 finite data points (got ${n})`);
  }

  const weighting = options.weighting ?? 'none';
  const robustLoss = options.robustLoss ?? (options.routQ !== undefined ? 'lorentzian' : 'none');
  const maxIterations = options.maxIterations ?? 1000;
  const tolerance = options.tolerance ?? 1e-12;
  const confidenceLevel = options.confidenceLevel ?? 0.95;
  assertValidConfidenceLevel(confidenceLevel);
  const useDefaultBounds = options.useDefaultBounds ?? true;
  const multiStart = options.multiStart ?? true;

  const baseWeights = computeObservationWeights(
    xs,
    ys,
    weighting,
    options.sd ? sds : undefined,
    options.nReplicates ? nReps : undefined,
  );
  let maxWeightedAbsY = 0;
  for (let i = 0; i < n; i++) {
    const wy = Math.abs(ys[i]! * Math.sqrt(Math.max(baseWeights[i]!, 0)));
    if (Number.isFinite(wy) && wy > maxWeightedAbsY) maxWeightedAbsY = wy;
  }
  const robustDataScaleFloor = Math.max(1e-300, maxWeightedAbsY * 1e-12);

  const pAll = eq.parameters.length;
  const constraints = options.constraints ?? {};
  const initOverrides: Record<string, number> = { ...(options.initialValues ?? {}) };

  // Resolve fixed vs free parameter indices and box bounds
  const isFixed = new Uint8Array(pAll);
  const fixedValues = new Float64Array(pAll);
  const freeToAll: number[] = [];
  const freeNames: string[] = [];
  const lowerBoundsArr: number[] = [];
  const upperBoundsArr: number[] = [];

  for (let j = 0; j < pAll; j++) {
    const spec = eq.parameters[j]!;
    const c = Object.hasOwn(constraints, spec.name) ? constraints[spec.name] : undefined;
    if (c?.fixed !== undefined && Number.isFinite(c.fixed)) {
      isFixed[j] = 1;
      fixedValues[j] = c.fixed;
      initOverrides[spec.name] = c.fixed;
    } else if (
      c === undefined &&
      spec.isConstantByDefault &&
      spec.defaultFixedValue !== undefined
    ) {
      isFixed[j] = 1;
      const initVal =
        options.initialValues && Object.hasOwn(options.initialValues, spec.name)
          ? options.initialValues[spec.name]
          : undefined;
      fixedValues[j] = initVal ?? spec.defaultFixedValue;
      initOverrides[spec.name] = fixedValues[j]!;
    } else {
      freeToAll.push(j);
      freeNames.push(spec.name);
      const lb =
        c?.min !== undefined
          ? c.min
          : useDefaultBounds && spec.defaultMin !== undefined
            ? spec.defaultMin
            : -Infinity;
      const ub =
        c?.max !== undefined
          ? c.max
          : useDefaultBounds && spec.defaultMax !== undefined
            ? spec.defaultMax
            : Infinity;
      if (lb > ub) {
        throw new Error(
          `Invalid parameter bounds for "${spec.name}": min (${lb}) exceeds max (${ub})`,
        );
      }
      lowerBoundsArr.push(lb);
      upperBoundsArr.push(ub);
    }
  }

  const nFree = freeToAll.length;
  const lowerBounds = Float64Array.from(lowerBoundsArr);
  const upperBounds = Float64Array.from(upperBoundsArr);

  // Initial parameter guess (full vector)
  const baseFullGuess = eq.initialGuess(xs, ys, initOverrides);
  const fullWork = new Float64Array(pAll);
  for (let j = 0; j < pAll; j++) {
    fullWork[j] = isFixed[j] ? fixedValues[j]! : baseFullGuess[j]!;
  }

  const evalResiduals = (freeP: Float64Array, outRes: Float64Array): boolean => {
    for (let k = 0; k < nFree; k++) fullWork[freeToAll[k]!] = freeP[k]!;
    for (let i = 0; i < n; i++) {
      const pred = eq.evaluate(xs[i]!, fullWork);
      if (!Number.isFinite(pred)) return false;
      outRes[i] = ys[i]! - pred;
    }
    return true;
  };

  const evalJacobian = eq.jacobian
    ? (freeP: Float64Array, outJac: Float64Array): boolean => {
        for (let k = 0; k < nFree; k++) fullWork[freeToAll[k]!] = freeP[k]!;
        const rowBuf = new Float64Array(pAll);
        for (let i = 0; i < n; i++) {
          eq.jacobian!(xs[i]!, fullWork, rowBuf);
          for (let k = 0; k < nFree; k++) {
            const v = rowBuf[freeToAll[k]!]!;
            if (!Number.isFinite(v)) return false;
            outJac[k * n + i] = v;
          }
        }
        return true;
      }
    : undefined;

  // Build deterministic seed list (augmenting with trimmed/IQR robust seeds when robustLoss !== 'none')
  const seedFullList: number[][] = [];
  if (robustLoss !== 'none') {
    const trimmedSubsets = buildRobustTrimmedXY(xs, ys);
    for (const sub of trimmedSubsets) {
      const robBase = eq.initialGuess(sub.xs, sub.ys, initOverrides);
      seedFullList.push(robBase);
      if (multiStart && nFree > 0 && eq.multiStartSeeds) {
        for (const seed of eq.multiStartSeeds(sub.xs, sub.ys, robBase)) {
          seedFullList.push(seed);
        }
      }
    }
  }
  seedFullList.push(baseFullGuess.slice());
  if (multiStart && nFree > 0 && eq.multiStartSeeds) {
    const extra = eq.multiStartSeeds(xs, ys, baseFullGuess);
    for (const seed of extra) {
      seedFullList.push(seed);
    }
  }

  let bestSol: RawLMSolution | null = null;
  let finalWeights = baseWeights;
  let robustScale: number | undefined;

  if (robustLoss !== 'none' && nFree > 0) {
    // Run multi-start directly under the robust IRLS loss so a single gross outlier never
    // pulls OLS into a corrupted local basin before IRLS begins.
    const robCandidates: Array<{
      solution: RawLMSolution;
      finalWeights: Float64Array;
      robustScale: number;
    }> = [];
    const seedsToTry = multiStart ? seedFullList : seedFullList.slice(0, Math.min(2, seedFullList.length));

    for (const seedFull of seedsToTry) {
      const initFree = new Float64Array(nFree);
      for (let k = 0; k < nFree; k++) initFree[k] = seedFull[freeToAll[k]!]!;
      const prob: RawLMProblem = {
        nObs: n,
        nFree,
        initialFree: initFree,
        lowerBounds,
        upperBounds,
        baseWeights,
        evalResiduals,
        ...(evalJacobian ? { evalJacobian } : {}),
      };
      const initEval = evaluateInitialSolution(prob, baseWeights, initFree);
      if (!initEval) continue;
      const pre = applyRobustIRLS(
        prob,
        baseWeights,
        initEval,
        robustLoss,
        45,
        1e-7,
        6,
        maxWeightedAbsY,
      );
      if (Number.isFinite(pre.solution.ssWeighted)) {
        robCandidates.push(pre);
      }
    }

    if (robCandidates.length > 0) {
      // Score all robust candidates at a common fixed reference scale (minimum candidate RSDR)
      let minRsdr = Infinity;
      for (const c of robCandidates) {
        const rsdr = computeRSDR(c.solution.residuals, nFree, baseWeights);
        if (Number.isFinite(rsdr) && rsdr > 0 && rsdr < minRsdr) {
          minRsdr = rsdr;
        }
      }
      const sRef = Number.isFinite(minRsdr) ? minRsdr : robustDataScaleFloor;
      const scored = robCandidates
        .map((c) => ({
          cand: c,
          loss: computeRobustObjective(c.solution.residuals, baseWeights, sRef, robustLoss),
        }))
        .sort((a, b) => a.loss - b.loss);

      const topCount = Math.min(2, scored.length);
      let bestRobustLoss = Infinity;
      for (let c = 0; c < topCount; c++) {
        const cand = scored[c]!.cand;
        const polishProb: RawLMProblem = {
          nObs: n,
          nFree,
          initialFree: cand.solution.freeParams,
          lowerBounds,
          upperBounds,
          baseWeights,
          evalResiduals,
          ...(evalJacobian ? { evalJacobian } : {}),
        };
        const polished = applyRobustIRLS(
          polishProb,
          baseWeights,
          cand.solution,
          robustLoss,
          maxIterations,
          tolerance,
          20,
          maxWeightedAbsY,
        );
        const loss = computeRobustObjective(
          polished.solution.residuals,
          baseWeights,
          sRef,
          robustLoss,
        );
        if (!bestSol || loss < bestRobustLoss) {
          bestSol = {
            ...polished.solution,
            iterations: cand.solution.iterations + polished.solution.iterations,
          };
          finalWeights = polished.finalWeights;
          robustScale = polished.robustScale;
          bestRobustLoss = loss;
        }
      }
    }

    if (!bestSol) {
      const initFree = new Float64Array(nFree);
      for (let k = 0; k < nFree; k++) initFree[k] = baseFullGuess[freeToAll[k]!]!;
      const fallbackProb: RawLMProblem = {
        nObs: n,
        nFree,
        initialFree: initFree,
        lowerBounds,
        upperBounds,
        baseWeights,
        evalResiduals,
        ...(evalJacobian ? { evalJacobian } : {}),
      };
      const olsSol = runLevenbergMarquardt(fallbackProb, baseWeights, maxIterations, tolerance);
      const robustRes = applyRobustIRLS(
        fallbackProb,
        baseWeights,
        olsSol,
        robustLoss,
        maxIterations,
        tolerance,
        20,
        maxWeightedAbsY,
      );
      bestSol = robustRes.solution;
      finalWeights = robustRes.finalWeights;
      robustScale = robustRes.robustScale;
    }
  } else {
    // Run OLS / WLS multi-start pre-polish and full polish on best candidate
    if (seedFullList.length === 1 || !multiStart) {
      const initFree = new Float64Array(nFree);
      for (let k = 0; k < nFree; k++) initFree[k] = baseFullGuess[freeToAll[k]!]!;
      const prob: RawLMProblem = {
        nObs: n,
        nFree,
        initialFree: initFree,
        lowerBounds,
        upperBounds,
        baseWeights,
        evalResiduals,
        ...(evalJacobian ? { evalJacobian } : {}),
      };
      bestSol = runLevenbergMarquardt(prob, baseWeights, maxIterations, tolerance);
    } else {
      const candidates: RawLMSolution[] = [];
      for (const seedFull of seedFullList) {
        const initFree = new Float64Array(nFree);
        for (let k = 0; k < nFree; k++) initFree[k] = seedFull[freeToAll[k]!]!;
        const prob: RawLMProblem = {
          nObs: n,
          nFree,
          initialFree: initFree,
          lowerBounds,
          upperBounds,
          baseWeights,
          evalResiduals,
          ...(evalJacobian ? { evalJacobian } : {}),
        };
        const sol = runLevenbergMarquardt(prob, baseWeights, 45, 1e-8);
        if (Number.isFinite(sol.ssWeighted)) {
          candidates.push(sol);
        }
      }
      candidates.sort((a, b) => a.ssWeighted - b.ssWeighted);
      const topCount = Math.min(2, candidates.length);
      for (let c = 0; c < topCount; c++) {
        const cand = candidates[c]!;
        const polishProb: RawLMProblem = {
          nObs: n,
          nFree,
          initialFree: cand.freeParams,
          lowerBounds,
          upperBounds,
          baseWeights,
          evalResiduals,
          ...(evalJacobian ? { evalJacobian } : {}),
        };
        const polished = runLevenbergMarquardt(polishProb, baseWeights, maxIterations, tolerance);
        const combined: RawLMSolution = {
          ...polished,
          iterations: cand.iterations + polished.iterations,
        };
        if (!bestSol || combined.ssWeighted < bestSol.ssWeighted) {
          bestSol = combined;
        }
      }
      if (!bestSol) {
        const initFree = new Float64Array(nFree);
        for (let k = 0; k < nFree; k++) initFree[k] = baseFullGuess[freeToAll[k]!]!;
        bestSol = runLevenbergMarquardt(
          {
            nObs: n,
            nFree,
            initialFree: initFree,
            lowerBounds,
            upperBounds,
            baseWeights,
            evalResiduals,
            ...(evalJacobian ? { evalJacobian } : {}),
          },
          baseWeights,
          maxIterations,
          tolerance,
        );
      }
    }
  }

  // Helper to commit a symmetry-canonicalized free-parameter vector if it respects
  // all box constraints and preserves (or improves) weighted SSR.
  const tryCommitCanonical = (updates: ReadonlyArray<readonly [number, number]>): void => {
    for (const [kIdx, newVal] of updates) {
      if (newVal < lowerBounds[kIdx]! || newVal > upperBounds[kIdx]!) {
        return;
      }
    }
    const canonParams = new Float64Array(bestSol!.freeParams);
    for (const [kIdx, newVal] of updates) {
      canonParams[kIdx] = newVal;
    }
    const canonRes = new Float64Array(n);
    if (evalResiduals(canonParams, canonRes)) {
      const { ssW: cSSW, ssU: cSSU } = computeWeightedSSR(canonRes, finalWeights);
      if (Number.isFinite(cSSW) && cSSW <= bestSol!.ssWeighted * (1 + 1e-12) + 1e-15) {
        bestSol = {
          ...bestSol!,
          freeParams: canonParams,
          residuals: canonRes,
          ssWeighted: cSSW,
          ssUnweighted: cSSU,
        };
      }
    }
  };

  // Canonicalize exact 4PL mirror symmetry:
  //   f(x; Bottom, Top, LogEC50, HillSlope) === f(x; Top, Bottom, LogEC50, -HillSlope)
  // When Bottom > Top and swapping (Bottom, Top) + negating HillSlope respects all constraints,
  // map to the canonical Bottom <= Top basin so agonist curves keep HillSlope > 0 and
  // inhibitor curves keep HillSlope < 0 (matching Prism 10, R, and Python).
  if (
    (eq.id === 'dose_response_4pl_log_agonist' ||
      eq.id === 'dose_response_4pl_log_inhibitor') &&
    nFree > 0
  ) {
    const kBottom = freeToAll.indexOf(0);
    const kTop = freeToAll.indexOf(1);
    const kHill = freeToAll.indexOf(3);
    if (kBottom >= 0 && kTop >= 0 && kHill >= 0) {
      const bVal = bestSol.freeParams[kBottom]!;
      const tVal = bestSol.freeParams[kTop]!;
      const hVal = bestSol.freeParams[kHill]!;
      if (bVal > tVal) {
        tryCommitCanonical([
          [kBottom, tVal],
          [kTop, bVal],
          [kHill, -hVal],
        ]);
      }
    }
  }

  // Canonicalize exact component-exchange symmetry for two-phase and two-site models:
  //   - two_phase_decay: KFast >= KSlow (PercentFast <-> 100 - PercentFast)
  //   - two_phase_association: KFast >= KSlow (SpanFast <-> SpanSlow)
  //   - binding_two_site_specific: KdHi <= KdLo (BmaxHi <-> BmaxLo)
  //   - binding_competitive_two_site_ki: LogKiHi <= LogKiLo (FractionHi <-> 1 - FractionHi)
  //   - dose_response_biphasic: LogEC50_1 <= LogEC50_2 (Frac <-> 1 - Frac, nH1 <-> nH2)
  if (eq.id === 'two_phase_decay' && nFree > 0) {
    const kPct = freeToAll.indexOf(2);
    const kFast = freeToAll.indexOf(3);
    const kSlow = freeToAll.indexOf(4);
    const pctAllowed = kPct >= 0 || (isFixed[2] === 1 && Math.abs(fixedValues[2]! - 50) <= 1e-12);
    if (pctAllowed && kFast >= 0 && kSlow >= 0) {
      const fastVal = bestSol.freeParams[kFast]!;
      const slowVal = bestSol.freeParams[kSlow]!;
      if (fastVal < slowVal) {
        const updates: Array<readonly [number, number]> = [
          [kFast, slowVal],
          [kSlow, fastVal],
        ];
        if (kPct >= 0) updates.push([kPct, 100 - bestSol.freeParams[kPct]!]);
        tryCommitCanonical(updates);
      }
    }
  } else if (eq.id === 'two_phase_association' && nFree > 0) {
    const kSpanFast = freeToAll.indexOf(1);
    const kSpanSlow = freeToAll.indexOf(2);
    const kFast = freeToAll.indexOf(3);
    const kSlow = freeToAll.indexOf(4);
    if (kSpanFast >= 0 && kSpanSlow >= 0 && kFast >= 0 && kSlow >= 0) {
      const fastVal = bestSol.freeParams[kFast]!;
      const slowVal = bestSol.freeParams[kSlow]!;
      if (fastVal < slowVal) {
        tryCommitCanonical([
          [kSpanFast, bestSol.freeParams[kSpanSlow]!],
          [kSpanSlow, bestSol.freeParams[kSpanFast]!],
          [kFast, slowVal],
          [kSlow, fastVal],
        ]);
      }
    }
  } else if (eq.id === 'binding_two_site_specific' && nFree > 0) {
    const kBmaxHi = freeToAll.indexOf(0);
    const kKdHi = freeToAll.indexOf(1);
    const kBmaxLo = freeToAll.indexOf(2);
    const kKdLo = freeToAll.indexOf(3);
    if (kBmaxHi >= 0 && kKdHi >= 0 && kBmaxLo >= 0 && kKdLo >= 0) {
      const kdHi = bestSol.freeParams[kKdHi]!;
      const kdLo = bestSol.freeParams[kKdLo]!;
      if (kdHi > kdLo) {
        tryCommitCanonical([
          [kBmaxHi, bestSol.freeParams[kBmaxLo]!],
          [kBmaxLo, bestSol.freeParams[kBmaxHi]!],
          [kKdHi, kdLo],
          [kKdLo, kdHi],
        ]);
      }
    }
  } else if (eq.id === 'binding_competitive_two_site_ki' && nFree > 0) {
    const kFrac = freeToAll.indexOf(2);
    const kKiHi = freeToAll.indexOf(3);
    const kKiLo = freeToAll.indexOf(4);
    const fracAllowed =
      kFrac >= 0 || (isFixed[2] === 1 && Math.abs(fixedValues[2]! - 0.5) <= 1e-12);
    if (fracAllowed && kKiHi >= 0 && kKiLo >= 0) {
      const hiVal = bestSol.freeParams[kKiHi]!;
      const loVal = bestSol.freeParams[kKiLo]!;
      if (hiVal > loVal) {
        const updates: Array<readonly [number, number]> = [
          [kKiHi, loVal],
          [kKiLo, hiVal],
        ];
        if (kFrac >= 0) updates.push([kFrac, 1 - bestSol.freeParams[kFrac]!]);
        tryCommitCanonical(updates);
      }
    }
  } else if (eq.id === 'dose_response_biphasic' && nFree > 0) {
    const kFrac = freeToAll.indexOf(2);
    const kEc1 = freeToAll.indexOf(3);
    const kEc2 = freeToAll.indexOf(4);
    const kNh1 = freeToAll.indexOf(5);
    const kNh2 = freeToAll.indexOf(6);
    const fracAllowed =
      kFrac >= 0 || (isFixed[2] === 1 && Math.abs(fixedValues[2]! - 0.5) <= 1e-12);
    const nhAllowed =
      (kNh1 >= 0 && kNh2 >= 0) ||
      (isFixed[5] === 1 && isFixed[6] === 1 && Math.abs(fixedValues[5]! - fixedValues[6]!) <= 1e-12);
    if (fracAllowed && nhAllowed && kEc1 >= 0 && kEc2 >= 0) {
      const ec1 = bestSol.freeParams[kEc1]!;
      const ec2 = bestSol.freeParams[kEc2]!;
      if (ec1 > ec2) {
        const updates: Array<readonly [number, number]> = [
          [kEc1, ec2],
          [kEc2, ec1],
        ];
        if (kFrac >= 0) updates.push([kFrac, 1 - bestSol.freeParams[kFrac]!]);
        if (kNh1 >= 0 && kNh2 >= 0) {
          updates.push([kNh1, bestSol.freeParams[kNh2]!], [kNh2, bestSol.freeParams[kNh1]!]);
        }
        tryCommitCanonical(updates);
      }
    }
  }

  // Assemble final full parameters
  const finalFull = new Float64Array(pAll);
  for (let j = 0; j < pAll; j++) {
    finalFull[j] = isFixed[j] ? fixedValues[j]! : 0;
  }
  for (let k = 0; k < nFree; k++) {
    finalFull[freeToAll[k]!] = bestSol.freeParams[k]!;
  }

  const parametersRecord: Record<string, number> = {};
  for (let j = 0; j < pAll; j++) {
    parametersRecord[eq.parameters[j]!.name] = finalFull[j]!;
  }

  // Evaluate fitted Y, weighted residuals, weighted SS_total
  const fittedY = new Array<number>(n);
  const residualsArr = new Array<number>(n);
  const weightedResidualsArr = new Array<number>(n);
  const weightsArr = new Array<number>(n);
  let sumW = 0;
  let sumWY = 0;
  for (let i = 0; i < n; i++) {
    const pred = eq.evaluate(xs[i]!, finalFull);
    const r = ys[i]! - pred;
    const wi = finalWeights[i]!;
    fittedY[i] = pred;
    residualsArr[i] = r;
    weightsArr[i] = wi;
    weightedResidualsArr[i] = r * Math.sqrt(Math.max(wi, 0));
    sumW += wi;
    sumWY += wi * ys[i]!;
  }
  const yBarW = sumW > 0 ? sumWY / sumW : 0;
  let ssTotal = 0;
  for (let i = 0; i < n; i++) {
    const dy = ys[i]! - yBarW;
    ssTotal += finalWeights[i]! * dy * dy;
  }

  const df = Math.max(n - nFree, 0);
  const ssW = bestSol.ssWeighted;
  const ssU = bestSol.ssUnweighted;
  const rSquared = ssTotal > 0 ? 1 - ssW / ssTotal : ssW === 0 ? 1 : 0;
  const adjustedRSquared =
    df > 0 && n > 1 ? 1 - ((1 - rSquared) * (n - 1)) / df : Number.NaN;
  const syx = df > 0 ? Math.sqrt(ssW / df) : Number.NaN;

  // Compute weighted Jacobian at converged solution for covariance, SEs, collinearity
  const jacAtOpt = new Float64Array(n * nFree);
  if (nFree > 0) {
    const evalProb: RawLMProblem = {
      nObs: n,
      nFree,
      initialFree: bestSol.freeParams,
      lowerBounds,
      upperBounds,
      baseWeights: finalWeights,
      evalResiduals,
      ...(evalJacobian ? { evalJacobian } : {}),
    };
    if (evalJacobian) {
      evalJacobian(bestSol.freeParams, jacAtOpt);
    } else {
      evalFiniteDiffJacobian(evalProb, bestSol.freeParams, bestSol.residuals, jacAtOpt);
    }
    for (let k = 0; k < nFree; k++) {
      const off = k * n;
      for (let i = 0; i < n; i++) {
        jacAtOpt[off + i] = jacAtOpt[off + i]! * Math.sqrt(Math.max(finalWeights[i]!, 0));
      }
    }
  }

  const wNorm = Math.sqrt(Math.max(sumW, 0));
  let maxAbsY = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const yi = ys[i]!;
    const ay = Math.abs(yi);
    if (ay > maxAbsY) maxAbsY = ay;
    if (yi < minY) minY = yi;
    if (yi > maxY) maxY = yi;
  }
  const ySpan = Number.isFinite(maxY - minY) && maxY > minY ? maxY - minY : 0;
  const yScale =
    ySpan > 16 * Number.EPSILON * Math.max(maxAbsY, 1e-300)
      ? Math.max(ySpan, maxAbsY, wNorm > 0 ? Math.sqrt(ssTotal) / wNorm : 0, 1e-30)
      : Math.max(maxAbsY, 1);
  const covStats = buildCovarianceStats(
    jacAtOpt,
    n,
    freeNames,
    ssW,
    df,
    bestSol.freeParams,
    yScale,
    wNorm,
  );
  const tCrit = df > 0 ? studentTQuantile(0.5 + 0.5 * confidenceLevel, df) : Infinity;

  const freeIndexLookup = new Map<number, number>();
  for (let k = 0; k < nFree; k++) freeIndexLookup.set(freeToAll[k]!, k);

  const parameterList: ParameterEstimate[] = eq.parameters.map((spec, j) => {
    const est = finalFull[j]!;
    if (isFixed[j]) {
      return {
        name: spec.name,
        estimate: est,
        se: 0,
        waldLower: est,
        waldUpper: est,
        tStat: Number.NaN,
        pValue: Number.NaN,
        fixed: true,
        atBound: 'none',
      };
    }
    const k = freeIndexLookup.get(j)!;
    const se = covStats.seFree[k]!;
    const halfWidth = Number.isFinite(se) && Number.isFinite(tCrit) ? tCrit * se : Infinity;
    const tStat = Number.isFinite(se) && se > 0 ? est / se : Number.NaN;
    const pValue = df > 0 && Number.isFinite(tStat) ? studentTTwoSidedP(tStat, df) : Number.NaN;
    const lb = lowerBounds[k]!;
    const ub = upperBounds[k]!;
    const atBound: 'none' | 'min' | 'max' =
      Number.isFinite(lb) && est <= lb + 1e-11 * Math.max(Math.abs(lb), 1e-30)
        ? 'min'
        : Number.isFinite(ub) && est >= ub - 1e-11 * Math.max(Math.abs(ub), 1e-30)
          ? 'max'
          : 'none';
    return {
      name: spec.name,
      estimate: est,
      se,
      waldLower: est - halfWidth,
      waldUpper: est + halfWidth,
      tStat,
      pValue,
      fixed: false,
      atBound,
    };
  });

  const ambiguous =
    covStats.rank < nFree ||
    covStats.conditionNumber > 1e8 ||
    covStats.maxCorrelation > 0.999 ||
    parameterList.some((p) => !p.fixed && !Number.isFinite(p.se));

  let converged = bestSol.converged;
  let stopReason = bestSol.stopReason;
  if (converged && nFree > 0 && ssTotal > 0 && rSquared <= 1e-6 && covStats.rank < nFree) {
    converged = false;
    stopReason = 'Stalled on degenerate flat plateau (rank-deficient Jacobian, R^2 ≈ 0)';
  }

  const { aic, aicc, bic } = computeInformationCriteria(ssW, n, nFree);
  const derivedParameters = eq.derivedParameters ? eq.derivedParameters(parametersRecord) : {};
  const runs = runsTest(xs, residualsArr);

  const routOutliers =
    options.routQ !== undefined || robustLoss === 'lorentzian'
      ? detectCurveOutliersROUT(
          xs,
          ys,
          residualsArr,
          nFree,
          options.routQ ?? 0.01,
          baseWeights,
        )
      : undefined;

  return {
    equationId: eq.id,
    equationName: eq.name,
    formula: eq.formula,
    converged,
    iterations: bestSol.iterations,
    stopReason,
    parameters: parametersRecord,
    parameterList,
    derivedParameters,
    freeParameterNames: freeNames,
    covarianceMatrix: covStats.covarianceMatrix,
    correlationMatrix: covStats.correlationMatrix,
    maxParameterCorrelation: covStats.maxCorrelation,
    collinearPairs: covStats.collinearPairs,
    conditionNumber: covStats.conditionNumber,
    rank: covStats.rank,
    ambiguous,
    n,
    nFreeParams: nFree,
    df,
    ssWeighted: ssW,
    ssUnweighted: ssU,
    ssTotal,
    rSquared,
    adjustedRSquared,
    syx,
    aic,
    aicc,
    bic,
    weighting,
    robustLoss,
    ...(robustScale !== undefined ? { robustScale } : {}),
    confidenceLevel,
    fittedY,
    residuals: residualsArr,
    weightedResiduals: weightedResidualsArr,
    weights: weightsArr,
    runsTest: runs,
    ...(routOutliers ? { routOutliers } : {}),
  };
}

// ============================================================================
// Global Shared-Parameter Multi-Dataset Fit (`fitGlobalNonlinear`)
// ============================================================================

export function fitGlobalNonlinear(
  datasetsInput: readonly GlobalDatasetInput[],
  equationOrId: EquationDefinition | string,
  options: GlobalNonlinearFitOptions,
): GlobalNonlinearFitResult {
  if (datasetsInput.length === 0) {
    throw new Error('Global fit requires at least one dataset');
  }
  const eq = resolveEquation(equationOrId);
  const sharedSet = new Set<string>(options.sharedParameters);
  const weighting = options.weighting ?? 'none';
  const robustLoss = options.robustLoss ?? 'none';
  const maxIterations = options.maxIterations ?? 600;
  const tolerance = options.tolerance ?? 1e-12;
  const confidenceLevel = options.confidenceLevel ?? 0.95;
  assertValidConfidenceLevel(confidenceLevel);
  const useDefaultBounds = options.useDefaultBounds ?? true;

  // Clean datasets
  const cleanDS = datasetsInput.map((ds, idx) => {
    const xs: number[] = [];
    const ys: number[] = [];
    const sds: number[] = [];
    const nReps: number[] = [];
    for (let i = 0; i < ds.x.length; i++) {
      const xi = ds.x[i]!;
      const yi = ds.y[i]!;
      if (Number.isFinite(xi) && Number.isFinite(yi)) {
        xs.push(xi);
        ys.push(yi);
        if (ds.sd) sds.push(ds.sd[i]!);
        if (ds.nReplicates) nReps.push(ds.nReplicates[i]!);
      }
    }
    const weights = computeObservationWeights(
      xs,
      ys,
      weighting,
      ds.sd ? sds : undefined,
      ds.nReplicates ? nReps : undefined,
    );
    return {
      id: ds.id,
      name: ds.name ?? ds.id ?? `Dataset ${idx + 1}`,
      xs,
      ys,
      weights,
      initialValues: ds.initialValues,
      constraints: ds.constraints,
    };
  });

  const m = cleanDS.length;
  const pEq = eq.parameters.length;
  const totalN = cleanDS.reduce((acc, d) => acc + d.xs.length, 0);
  if (totalN < 2) {
    throw new Error('Global fit requires at least 2 total finite data points');
  }

  // First obtain per-dataset single-curve heuristic seeds (using trimmed subsets if robustLoss !== 'none')
  const perDsGuesses = cleanDS.map((d) => {
    const mergedInit: Record<string, number> = {
      ...(options.initialValues ?? {}),
      ...(d.initialValues ?? {}),
    };
    if (robustLoss !== 'none') {
      const trimmed = buildRobustTrimmedXY(d.xs, d.ys);
      if (trimmed.length > 0) {
        return eq.initialGuess(trimmed[0]!.xs, trimmed[0]!.ys, mergedInit);
      }
    }
    return eq.initialGuess(d.xs, d.ys, mergedInit);
  });

  // Build global parameter packing table:
  // For each dataset d and equation param j: either fixed value or global free index `slotMap[d][j]`
  const globalNames: string[] = [];
  const globalInit: number[] = [];
  const globalLB: number[] = [];
  const globalUB: number[] = [];
  const sharedSlot = new Map<number, number>(); // eqParamIdx -> globalFreeIdx
  const slotMap: number[][] = Array.from({ length: m }, () => new Array<number>(pEq).fill(-1));
  const fixedMap: number[][] = Array.from({ length: m }, () => new Array<number>(pEq).fill(0));

  for (let j = 0; j < pEq; j++) {
    const spec = eq.parameters[j]!;
    const isShared = sharedSet.has(spec.name);
    if (isShared) {
      const gc =
        options.constraints && Object.hasOwn(options.constraints, spec.name)
          ? options.constraints[spec.name]
          : undefined;
      if (gc?.fixed !== undefined && Number.isFinite(gc.fixed)) {
        for (let d = 0; d < m; d++) {
          slotMap[d]![j] = -1;
          fixedMap[d]![j] = gc.fixed;
        }
      } else {
        const slot = globalNames.length;
        sharedSlot.set(j, slot);
        globalNames.push(spec.name);
        // Average per-dataset heuristic initial guesses (or user global override)
        const userVal =
          options.initialValues && Object.hasOwn(options.initialValues, spec.name)
            ? options.initialValues[spec.name]
            : undefined;
        const meanGuess =
          userVal !== undefined && Number.isFinite(userVal)
            ? userVal
            : perDsGuesses.reduce((acc, g) => acc + g[j]!, 0) / m;
        globalInit.push(meanGuess);
        const lb =
          gc?.min !== undefined
            ? gc.min
            : useDefaultBounds && spec.defaultMin !== undefined
              ? spec.defaultMin
              : -Infinity;
        const ub =
          gc?.max !== undefined
            ? gc.max
            : useDefaultBounds && spec.defaultMax !== undefined
              ? spec.defaultMax
              : Infinity;
        if (lb > ub) {
          throw new Error(
            `Invalid global parameter bounds for "${spec.name}": min (${lb}) exceeds max (${ub})`,
          );
        }
        globalLB.push(lb);
        globalUB.push(ub);
        for (let d = 0; d < m; d++) slotMap[d]![j] = slot;
      }
    } else {
      for (let d = 0; d < m; d++) {
        const ds = cleanDS[d]!;
        const c =
          (ds.constraints && Object.hasOwn(ds.constraints, spec.name)
            ? ds.constraints[spec.name]
            : undefined) ??
          (options.constraints && Object.hasOwn(options.constraints, spec.name)
            ? options.constraints[spec.name]
            : undefined);
        if (c?.fixed !== undefined && Number.isFinite(c.fixed)) {
          slotMap[d]![j] = -1;
          fixedMap[d]![j] = c.fixed;
        } else if (
          c === undefined &&
          spec.isConstantByDefault &&
          spec.defaultFixedValue !== undefined
        ) {
          slotMap[d]![j] = -1;
          const dsInit =
            ds.initialValues && Object.hasOwn(ds.initialValues, spec.name)
              ? ds.initialValues[spec.name]
              : undefined;
          const optInit =
            options.initialValues && Object.hasOwn(options.initialValues, spec.name)
              ? options.initialValues[spec.name]
              : undefined;
          fixedMap[d]![j] = dsInit ?? optInit ?? spec.defaultFixedValue;
        } else {
          const slot = globalNames.length;
          globalNames.push(`${ds.id}:${spec.name}`);
          globalInit.push(perDsGuesses[d]![j]!);
          const lb =
            c?.min !== undefined
              ? c.min
              : useDefaultBounds && spec.defaultMin !== undefined
                ? spec.defaultMin
                : -Infinity;
          const ub =
            c?.max !== undefined
              ? c.max
              : useDefaultBounds && spec.defaultMax !== undefined
                ? spec.defaultMax
                : Infinity;
          if (lb > ub) {
            throw new Error(
              `Invalid parameter bounds for "${ds.id}:${spec.name}": min (${lb}) exceeds max (${ub})`,
            );
          }
          globalLB.push(lb);
          globalUB.push(ub);
          slotMap[d]![j] = slot;
        }
      }
    }
  }

  const nFree = globalNames.length;
  const lowerBounds = Float64Array.from(globalLB);
  const upperBounds = Float64Array.from(globalUB);
  const initFree = Float64Array.from(globalInit);

  const allWeights = new Float64Array(totalN);
  const offsets: number[] = [];
  let cursor = 0;
  for (let d = 0; d < m; d++) {
    offsets.push(cursor);
    allWeights.set(cleanDS[d]!.weights, cursor);
    cursor += cleanDS[d]!.xs.length;
  }

  const workDsParams = new Float64Array(pEq);
  const evalResiduals = (freeP: Float64Array, outRes: Float64Array): boolean => {
    let row = 0;
    for (let d = 0; d < m; d++) {
      const ds = cleanDS[d]!;
      const slots = slotMap[d]!;
      const fixes = fixedMap[d]!;
      for (let j = 0; j < pEq; j++) {
        const s = slots[j]!;
        workDsParams[j] = s >= 0 ? freeP[s]! : fixes[j]!;
      }
      for (let i = 0; i < ds.xs.length; i++) {
        const pred = eq.evaluate(ds.xs[i]!, workDsParams);
        if (!Number.isFinite(pred)) return false;
        outRes[row++] = ds.ys[i]! - pred;
      }
    }
    return true;
  };

  const problem: RawLMProblem = {
    nObs: totalN,
    nFree,
    initialFree: initFree,
    lowerBounds,
    upperBounds,
    baseWeights: allWeights,
    evalResiduals,
  };

  let sol: RawLMSolution;
  let finalWeights: Float64Array = allWeights;
  if (robustLoss !== 'none' && nFree > 0) {
    let globalMaxWeightedAbsY = 0;
    let wCursor = 0;
    for (let d = 0; d < m; d++) {
      const ds = cleanDS[d]!;
      for (let i = 0; i < ds.ys.length; i++) {
        const wy = Math.abs(ds.ys[i]! * Math.sqrt(Math.max(allWeights[wCursor++]!, 0)));
        if (Number.isFinite(wy) && wy > globalMaxWeightedAbsY) globalMaxWeightedAbsY = wy;
      }
    }
    const initEval =
      evaluateInitialSolution(problem, allWeights, initFree) ??
      runLevenbergMarquardt(problem, allWeights, maxIterations, tolerance);
    const rob = applyRobustIRLS(
      problem,
      allWeights,
      initEval,
      robustLoss,
      maxIterations,
      tolerance,
      20,
      globalMaxWeightedAbsY,
    );
    sol = rob.solution;
    finalWeights = rob.finalWeights;
  } else {
    sol = runLevenbergMarquardt(problem, allWeights, maxIterations, tolerance);
  }

  // Canonicalize exact 4PL mirror symmetry in global fits when feasible under shared/box constraints
  if (
    (eq.id === 'dose_response_4pl_log_agonist' ||
      eq.id === 'dose_response_4pl_log_inhibitor') &&
    nFree > 0
  ) {
    const canonParams = new Float64Array(sol.freeParams);
    let mutated = false;
    const bShared = sharedSlot.has(0);
    const tShared = sharedSlot.has(1);
    if (bShared && tShared) {
      const sB = sharedSlot.get(0)!;
      const sT = sharedSlot.get(1)!;
      const bVal = canonParams[sB]!;
      const tVal = canonParams[sT]!;
      if (bVal > tVal) {
        const hillSlots = new Set<number>();
        let allHillsFree = true;
        for (let d = 0; d < m; d++) {
          const sH = slotMap[d]![3]!;
          if (sH < 0) {
            allHillsFree = false;
            break;
          }
          hillSlots.add(sH);
        }
        if (
          allHillsFree &&
          tVal >= lowerBounds[sB]! &&
          tVal <= upperBounds[sB]! &&
          bVal >= lowerBounds[sT]! &&
          bVal <= upperBounds[sT]! &&
          Array.from(hillSlots).every(
            (sH) => -canonParams[sH]! >= lowerBounds[sH]! && -canonParams[sH]! <= upperBounds[sH]!,
          )
        ) {
          canonParams[sB] = tVal;
          canonParams[sT] = bVal;
          for (const sH of hillSlots) canonParams[sH] = -canonParams[sH]!;
          mutated = true;
        }
      }
    } else if (!bShared && !tShared && !sharedSlot.has(3)) {
      for (let d = 0; d < m; d++) {
        const sB = slotMap[d]![0]!;
        const sT = slotMap[d]![1]!;
        const sH = slotMap[d]![3]!;
        if (sB < 0 || sT < 0 || sH < 0) continue;
        const bVal = canonParams[sB]!;
        const tVal = canonParams[sT]!;
        const hVal = canonParams[sH]!;
        if (
          bVal > tVal &&
          tVal >= lowerBounds[sB]! &&
          tVal <= upperBounds[sB]! &&
          bVal >= lowerBounds[sT]! &&
          bVal <= upperBounds[sT]! &&
          -hVal >= lowerBounds[sH]! &&
          -hVal <= upperBounds[sH]!
        ) {
          canonParams[sB] = tVal;
          canonParams[sT] = bVal;
          canonParams[sH] = -hVal;
          mutated = true;
        }
      }
    }
    if (mutated) {
      const canonRes = new Float64Array(totalN);
      if (evalResiduals(canonParams, canonRes)) {
        const { ssW: cSSW, ssU: cSSU } = computeWeightedSSR(canonRes, finalWeights);
        if (Number.isFinite(cSSW) && cSSW <= sol.ssWeighted * (1 + 1e-12) + 1e-15) {
          sol = {
            ...sol,
            freeParams: canonParams,
            residuals: canonRes,
            ssWeighted: cSSW,
            ssUnweighted: cSSU,
          };
        }
      }
    }
  }

  // Compute global weighted Jacobian for covariance
  const jacAtOpt = new Float64Array(totalN * nFree);
  if (nFree > 0) {
    evalFiniteDiffJacobian(
      { ...problem, initialFree: sol.freeParams },
      sol.freeParams,
      sol.residuals,
      jacAtOpt,
    );
    for (let k = 0; k < nFree; k++) {
      const off = k * totalN;
      for (let i = 0; i < totalN; i++) {
        jacAtOpt[off + i] = jacAtOpt[off + i]! * Math.sqrt(Math.max(finalWeights[i]!, 0));
      }
    }
  }

  const df = Math.max(totalN - nFree, 0);
  let covSumW = 0;
  let covMaxAbsY = 0;
  let covMinY = Infinity;
  let covMaxY = -Infinity;
  for (let i = 0; i < totalN; i++) covSumW += Math.max(finalWeights[i]!, 0);
  for (const ds of cleanDS) {
    for (let i = 0; i < ds.ys.length; i++) {
      const yi = ds.ys[i]!;
      const ay = Math.abs(yi);
      if (ay > covMaxAbsY) covMaxAbsY = ay;
      if (yi < covMinY) covMinY = yi;
      if (yi > covMaxY) covMaxY = yi;
    }
  }
  const globalYSpan = Number.isFinite(covMaxY - covMinY) && covMaxY > covMinY ? covMaxY - covMinY : 0;
  const globalYScale =
    globalYSpan > 16 * Number.EPSILON * Math.max(covMaxAbsY, 1e-300)
      ? Math.max(globalYSpan, covMaxAbsY, 1e-30)
      : Math.max(covMaxAbsY, 1);
  const covStats = buildCovarianceStats(
    jacAtOpt,
    totalN,
    globalNames,
    sol.ssWeighted,
    df,
    sol.freeParams,
    globalYScale,
    Math.sqrt(covSumW),
  );
  const tCrit = df > 0 ? studentTQuantile(0.5 + 0.5 * confidenceLevel, df) : Infinity;

  const globalParameterList: ParameterEstimate[] = globalNames.map((name, k) => {
    const est = sol.freeParams[k]!;
    const se = covStats.seFree[k]!;
    const half = Number.isFinite(se) && Number.isFinite(tCrit) ? tCrit * se : Infinity;
    const tStat = Number.isFinite(se) && se > 0 ? est / se : Number.NaN;
    const pValue = df > 0 && Number.isFinite(tStat) ? studentTTwoSidedP(tStat, df) : Number.NaN;
    const lb = lowerBounds[k]!;
    const ub = upperBounds[k]!;
    const atBound: 'none' | 'min' | 'max' =
      Number.isFinite(lb) && est <= lb + 1e-11 * Math.max(Math.abs(lb), 1e-30)
        ? 'min'
        : Number.isFinite(ub) && est >= ub - 1e-11 * Math.max(Math.abs(ub), 1e-30)
          ? 'max'
          : 'none';
    return {
      name,
      estimate: est,
      se,
      waldLower: est - half,
      waldUpper: est + half,
      tStat,
      pValue,
      fixed: false,
      atBound,
    };
  });

  // Build per-dataset summaries and global R^2
  let globalSumW = 0;
  let globalSumWY = 0;
  for (let d = 0; d < m; d++) {
    const off = offsets[d]!;
    const ds = cleanDS[d]!;
    for (let i = 0; i < ds.ys.length; i++) {
      const w = finalWeights[off + i]!;
      globalSumW += w;
      globalSumWY += w * ds.ys[i]!;
    }
  }
  const globalYBar = globalSumW > 0 ? globalSumWY / globalSumW : 0;
  let globalSSTot = 0;

  const datasetSummaries: GlobalDatasetFitSummary[] = cleanDS.map((ds, d) => {
    const slots = slotMap[d]!;
    const fixes = fixedMap[d]!;
    const off = offsets[d]!;
    const pVec = new Float64Array(pEq);
    const paramRec: Record<string, number> = {};
    const paramList: ParameterEstimate[] = eq.parameters.map((spec, j) => {
      const slot = slots[j]!;
      if (slot < 0) {
        const val = fixes[j]!;
        pVec[j] = val;
        paramRec[spec.name] = val;
        return {
          name: spec.name,
          estimate: val,
          se: 0,
          waldLower: val,
          waldUpper: val,
          tStat: Number.NaN,
          pValue: Number.NaN,
          fixed: true,
          atBound: 'none',
        };
      }
      const gEst = globalParameterList[slot]!;
      pVec[j] = gEst.estimate;
      paramRec[spec.name] = gEst.estimate;
      return { ...gEst, name: spec.name };
    });

    const fittedY: number[] = [];
    const resArr: number[] = [];
    const dsWeights: number[] = [];
    let dsSSW = 0;
    let dsSSU = 0;
    let dsSumW = 0;
    let dsSumWY = 0;
    for (let i = 0; i < ds.xs.length; i++) {
      const pred = eq.evaluate(ds.xs[i]!, pVec);
      const r = ds.ys[i]! - pred;
      const w = finalWeights[off + i]!;
      fittedY.push(pred);
      resArr.push(r);
      dsWeights.push(w);
      dsSSW += w * r * r;
      dsSSU += r * r;
      dsSumW += w;
      dsSumWY += w * ds.ys[i]!;
      const dyG = ds.ys[i]! - globalYBar;
      globalSSTot += w * dyG * dyG;
    }
    const dsYBar = dsSumW > 0 ? dsSumWY / dsSumW : 0;
    let dsSSTot = 0;
    for (let i = 0; i < ds.ys.length; i++) {
      const dy = ds.ys[i]! - dsYBar;
      dsSSTot += finalWeights[off + i]! * dy * dy;
    }
    const dsR2 = dsSSTot > 0 ? 1 - dsSSW / dsSSTot : dsSSW === 0 ? 1 : 0;
    // Effective free parameters attributable to this dataset (shared params split across m datasets)
    let pEff = 0;
    for (let j = 0; j < pEq; j++) {
      if (slots[j]! >= 0) {
        pEff += sharedSlot.has(j) ? 1 / m : 1;
      }
    }
    const dsDf = ds.xs.length - pEff;
    const dsAdjR2 =
      dsDf > 0 && ds.xs.length > 1 ? 1 - ((1 - dsR2) * (ds.xs.length - 1)) / dsDf : Number.NaN;
    return {
      id: ds.id,
      name: ds.name,
      n: ds.xs.length,
      parameters: paramRec,
      parameterList: paramList,
      derivedParameters: eq.derivedParameters ? eq.derivedParameters(paramRec) : {},
      ssWeighted: dsSSW,
      ssUnweighted: dsSSU,
      rSquared: dsR2,
      adjustedRSquared: dsAdjR2,
      fittedY,
      residuals: resArr,
      weights: dsWeights,
      runsTest: runsTest(ds.xs, resArr),
    };
  });

  const globalR2 = globalSSTot > 0 ? 1 - sol.ssWeighted / globalSSTot : sol.ssWeighted === 0 ? 1 : 0;
  const globalAdjR2 =
    df > 0 && totalN > 1 ? 1 - ((1 - globalR2) * (totalN - 1)) / df : Number.NaN;
  const syx = df > 0 ? Math.sqrt(sol.ssWeighted / df) : Number.NaN;
  const { aic, aicc, bic } = computeInformationCriteria(sol.ssWeighted, totalN, nFree);
  const ambiguous =
    covStats.rank < nFree ||
    covStats.conditionNumber > 1e8 ||
    covStats.maxCorrelation > 0.999 ||
    globalParameterList.some((p) => !Number.isFinite(p.se));

  return {
    equationId: eq.id,
    equationName: eq.name,
    formula: eq.formula,
    sharedParameters: [...options.sharedParameters],
    converged: sol.converged,
    iterations: sol.iterations,
    stopReason: sol.stopReason,
    datasets: datasetSummaries,
    globalParameterNames: globalNames,
    globalParameterList,
    covarianceMatrix: covStats.covarianceMatrix,
    correlationMatrix: covStats.correlationMatrix,
    maxParameterCorrelation: covStats.maxCorrelation,
    collinearPairs: covStats.collinearPairs,
    conditionNumber: covStats.conditionNumber,
    rank: covStats.rank,
    ambiguous,
    totalN,
    nFreeParams: nFree,
    df,
    ssWeighted: sol.ssWeighted,
    ssUnweighted: sol.ssUnweighted,
    rSquared: globalR2,
    adjustedRSquared: globalAdjR2,
    weights: Array.from(finalWeights),
    syx,
    aic,
    aicc,
    bic,
    confidenceLevel,
  };
}

// ============================================================================
// Model Comparison: Extra Sum-of-Squares F-Test & AICc Akaike Weights
// ============================================================================

export function compareModelsFTest(
  nullModel: { readonly name?: string; readonly ssWeighted: number; readonly df: number },
  altModel: { readonly name?: string; readonly ssWeighted: number; readonly df: number },
  alpha = 0.05,
): FTestComparisonResult {
  assertValidAlpha(alpha);
  const nullName = nullModel.name ?? 'Null (simpler) model';
  const altName = altModel.name ?? 'Alternative (complex) model';
  const dfNum = nullModel.df - altModel.df;
  const dfDen = altModel.df;

  if (dfNum <= 0 || dfDen <= 0) {
    throw new Error(
      `Extra sum-of-squares F-test requires dfNull > dfAlt > 0 (got dfNull=${nullModel.df}, dfAlt=${altModel.df})`,
    );
  }

  let fStat: number;
  let pValue: number;
  if (
    !Number.isFinite(nullModel.ssWeighted) ||
    !Number.isFinite(altModel.ssWeighted) ||
    nullModel.ssWeighted < 0 ||
    altModel.ssWeighted < 0
  ) {
    fStat = Number.NaN;
    pValue = Number.NaN;
  } else {
    const ssDiff = Math.max(0, nullModel.ssWeighted - altModel.ssWeighted);
    fStat =
      altModel.ssWeighted > 0
        ? (ssDiff / dfNum) / (altModel.ssWeighted / dfDen)
        : ssDiff > 0
          ? Infinity
          : 0;
    pValue = fSurvival(fStat, dfNum, dfDen);
  }
  const preferredModel: 'null' | 'alternative' =
    Number.isFinite(pValue) && pValue < alpha ? 'alternative' : 'null';

  const conclusion = !Number.isFinite(pValue)
    ? `Model comparison between "${nullName}" and "${altName}" is indeterminate (F(${dfNum}, ${dfDen}) = ${fStat}, p = NaN).`
    : preferredModel === 'alternative'
      ? `Reject simpler model "${nullName}" in favor of "${altName}" (F(${dfNum}, ${dfDen}) = ${fStat.toFixed(4)}, p = ${pValue.toExponential(3)} < ${alpha}).`
      : `Simpler model "${nullName}" is preferred (F(${dfNum}, ${dfDen}) = ${fStat.toFixed(4)}, p = ${pValue.toFixed(4)} >= ${alpha}).`;

  return {
    nullModelName: nullName,
    altModelName: altName,
    ssNull: nullModel.ssWeighted,
    dfNull: nullModel.df,
    ssAlt: altModel.ssWeighted,
    dfAlt: altModel.df,
    dfNum,
    dfDen,
    fStat,
    pValue,
    alpha,
    preferredModel,
    conclusion,
  };
}

export function compareModelsAICc(
  models: readonly {
    readonly id: string;
    readonly name: string;
    readonly n: number;
    readonly nFreeParams: number;
    readonly ssWeighted: number;
  }[],
): AICcComparisonResult {
  if (models.length === 0) {
    throw new Error('AICc comparison requires at least one model');
  }
  const scored = models.map((m) => {
    const { aicc } = computeInformationCriteria(m.ssWeighted, m.n, m.nFreeParams);
    return { ...m, aicc };
  });
  let minAICc = Infinity;
  let negInfCount = 0;
  for (const s of scored) {
    if (s.aicc === -Infinity) {
      negInfCount++;
      minAICc = -Infinity;
    } else if (s.aicc < minAICc) {
      minAICc = s.aicc;
    }
  }

  // Case A: At least one model achieved exact zero SS (aicc === -Infinity)
  if (negInfCount > 0) {
    const wBest = 1 / negInfCount;
    const bestIdx = scored.findIndex((s) => s.aicc === -Infinity);
    const summaries: AICcModelSummary[] = scored.map((s) => {
      const isNegInf = s.aicc === -Infinity;
      return {
        id: s.id,
        name: s.name,
        n: s.n,
        nFreeParams: s.nFreeParams,
        ss: s.ssWeighted,
        aicc: s.aicc,
        deltaAICc: isNegInf ? 0 : Infinity,
        akaikeWeight: isNegInf ? wBest : 0,
        evidenceRatio: isNegInf ? 1 : Infinity,
      };
    });
    return {
      models: summaries,
      preferredModelId: summaries[bestIdx]!.id,
      probabilityPreferred: wBest,
    };
  }

  // Case B: No model has a finite AICc (e.g. all n - k - 1 <= 0 -> +Infinity or NaN)
  if (!Number.isFinite(minAICc)) {
    const summaries: AICcModelSummary[] = scored.map((s) => ({
      id: s.id,
      name: s.name,
      n: s.n,
      nFreeParams: s.nFreeParams,
      ss: s.ssWeighted,
      aicc: s.aicc,
      deltaAICc: Number.NaN,
      akaikeWeight: Number.NaN,
      evidenceRatio: Number.NaN,
    }));
    return {
      models: summaries,
      preferredModelId: summaries[0]!.id,
      probabilityPreferred: Number.NaN,
    };
  }

  // Case C: Standard finite minAICc
  const rawWeights = scored.map((s) =>
    Number.isFinite(s.aicc) ? Math.exp(-0.5 * (s.aicc - minAICc)) : 0,
  );
  const sumW = rawWeights.reduce((a, b) => a + b, 0);
  let bestIdx = 0;
  for (let i = 1; i < rawWeights.length; i++) {
    if (rawWeights[i]! > rawWeights[bestIdx]!) bestIdx = i;
  }
  const bestW = sumW > 0 ? rawWeights[bestIdx]! / sumW : Number.NaN;

  const summaries: AICcModelSummary[] = scored.map((s, i) => {
    const w = sumW > 0 ? rawWeights[i]! / sumW : Number.NaN;
    return {
      id: s.id,
      name: s.name,
      n: s.n,
      nFreeParams: s.nFreeParams,
      ss: s.ssWeighted,
      aicc: s.aicc,
      deltaAICc: Number.isFinite(s.aicc) ? s.aicc - minAICc : Infinity,
      akaikeWeight: w,
      evidenceRatio: Number.isFinite(w) && w > 0 ? bestW / w : Infinity,
    };
  });

  return {
    models: summaries,
    preferredModelId: summaries[bestIdx]!.id,
    probabilityPreferred: bestW,
  };
}

// ============================================================================
// Unknowns Interpolation (`Y from X` and `X from Y` with Delta-Method CIs)
// ============================================================================

function computeLocalPredictionWeight(
  x0: number,
  yHat: number,
  fit: NonlinearFitResult,
): number {
  const mode = fit.weighting;
  if (mode === 'none') return 1;

  // Match computeObservationWeights' data-scaled floor for Y-weighted and X-weighted modes
  let yFloor = 1e-300;
  if (mode === '1/Y' || mode === '1/Y^2' || mode === '1/Y2') {
    let maxAbsY = 0;
    for (let i = 0; i < fit.fittedY.length; i++) {
      const ay = Math.abs(fit.fittedY[i]!);
      if (Number.isFinite(ay) && ay > maxAbsY) maxAbsY = ay;
    }
    const zeroThresh = maxAbsY * 1e-12;
    let minPosY = Infinity;
    for (let i = 0; i < fit.fittedY.length; i++) {
      const ay = Math.abs(fit.fittedY[i]!);
      if (Number.isFinite(ay) && ay > zeroThresh && ay < minPosY) minPosY = ay;
    }
    if (Number.isFinite(minPosY) && minPosY > 0) {
      yFloor = minPosY;
    } else {
      yFloor = Math.max(1e-300, Math.abs(yHat) * 1e-12);
    }
  }

  let xFloor = 1e-300;
  if (mode === '1/X' || mode === '1/X^2' || mode === '1/X2') {
    let maxW = 0;
    for (let i = 0; i < fit.weights.length; i++) {
      const wi = fit.weights[i]!;
      if (Number.isFinite(wi) && wi > maxW) maxW = wi;
    }
    if (maxW > 0) {
      xFloor = mode === '1/X' ? 1 / maxW : 1 / Math.sqrt(maxW);
    } else {
      xFloor = Math.max(1e-300, Math.abs(x0) * 1e-12);
    }
  }

  switch (mode) {
    case '1/Y':
      return 1 / Math.max(Math.abs(yHat), yFloor);
    case '1/Y^2':
    case '1/Y2': {
      const ay = Math.max(Math.abs(yHat), yFloor);
      return 1 / (ay * ay);
    }
    case '1/X':
      return 1 / Math.max(Math.abs(x0), xFloor);
    case '1/X^2':
    case '1/X2': {
      const ax = Math.max(Math.abs(x0), xFloor);
      return 1 / (ax * ax);
    }
    case '1/SD^2':
    case '1/SD2': {
      // Interpolate local inverse-weight variance scale from fitted (fittedY, weights) pairs
      const m = Math.min(fit.fittedY.length, fit.weights.length);
      if (m === 0) return 1;
      const pairs: Array<{ y: number; invW: number }> = [];
      for (let i = 0; i < m; i++) {
        const yi = fit.fittedY[i]!;
        const wi = fit.weights[i]!;
        if (Number.isFinite(yi) && Number.isFinite(wi) && wi > 0) {
          pairs.push({ y: yi, invW: 1 / wi });
        }
      }
      if (pairs.length === 0) return 1;
      pairs.sort((a, b) => a.y - b.y);
      if (yHat <= pairs[0]!.y) return 1 / pairs[0]!.invW;
      if (yHat >= pairs[pairs.length - 1]!.y) return 1 / pairs[pairs.length - 1]!.invW;
      for (let i = 0; i < pairs.length - 1; i++) {
        const lo = pairs[i]!;
        const hi = pairs[i + 1]!;
        if (yHat >= lo.y && yHat <= hi.y) {
          const span = hi.y - lo.y;
          const t = span > 0 ? (yHat - lo.y) / span : 0.5;
          const invW = lo.invW * (1 - t) + hi.invW * t;
          return invW > 0 ? 1 / invW : 1;
        }
      }
      return 1 / pairs[0]!.invW;
    }
    default:
      return 1;
  }
}

function computePointPredictionSE(
  x0: number,
  eq: EquationDefinition,
  fit: NonlinearFitResult,
): { yHat: number; seMean: number; sePred: number } {
  const pAll = eq.parameters.length;
  const fullP = new Float64Array(pAll);
  for (let j = 0; j < pAll; j++) {
    const pName = eq.parameters[j]!.name;
    fullP[j] = Object.hasOwn(fit.parameters, pName) ? fit.parameters[pName]! : Number.NaN;
  }
  const yHat = eq.evaluate(x0, fullP);
  const localWeight = computeLocalPredictionWeight(x0, yHat, fit);
  const invLocalWeight =
    Number.isFinite(localWeight) && localWeight > 0 ? 1 / localWeight : 1;

  const freeNames = fit.freeParameterNames;
  const nFree = freeNames.length;
  if (nFree === 0 || fit.df <= 0) {
    return {
      yHat,
      seMean: 0,
      sePred: Number.isFinite(fit.syx) ? fit.syx * Math.sqrt(invLocalWeight) : 0,
    };
  }

  const grad = new Float64Array(nFree);
  const freeIdx = freeNames.map((name) => eq.parameters.findIndex((p) => p.name === name));

  if (eq.jacobian) {
    const fullGrad = new Float64Array(pAll);
    eq.jacobian(x0, fullP, fullGrad);
    for (let k = 0; k < nFree; k++) grad[k] = fullGrad[freeIdx[k]!]!;
  } else {
    const trial = new Float64Array(fullP);
    const epsCbrt = 6.055454452393343e-6;
    for (let k = 0; k < nFree; k++) {
      const idx = freeIdx[k]!;
      const pj = fullP[idx]!;
      const h = epsCbrt * (Math.abs(pj) > 1e-300 ? Math.abs(pj) : 1e-6);
      trial[idx] = pj + h;
      const yp = eq.evaluate(x0, trial);
      trial[idx] = pj - h;
      const ym = eq.evaluate(x0, trial);
      trial[idx] = pj;
      grad[k] = Number.isFinite(yp) && Number.isFinite(ym) ? (yp - ym) / (2 * h) : 0;
    }
  }

  let variance = 0;
  for (let i = 0; i < nFree; i++) {
    for (let j = 0; j < nFree; j++) {
      variance += grad[i]! * fit.covarianceMatrix[i]![j]! * grad[j]!;
    }
  }
  const seMean = variance >= 0 && Number.isFinite(variance) ? Math.sqrt(variance) : Infinity;
  const syx2 = Number.isFinite(fit.syx) ? fit.syx * fit.syx : 0;
  const sePred =
    Number.isFinite(variance) && variance >= 0
      ? Math.sqrt(variance + syx2 * invLocalWeight)
      : Infinity;
  return { yHat, seMean, sePred };
}

function brentRoot(
  fn: (x: number) => number,
  aInit: number,
  bInit: number,
  tol = 1e-10,
  maxIter = 80,
): number {
  let a = aInit;
  let b = bInit;
  let fa = fn(a);
  let fb = fn(b);
  if (Math.abs(fa) === 0) return a;
  if (Math.abs(fb) === 0) return b;
  if (fa * fb > 0) return Number.NaN;

  let c = a;
  let fc = fa;
  let d = b - a;
  let e = d;

  for (let iter = 0; iter < maxIter; iter++) {
    if (fb * fc > 0) {
      c = a;
      fc = fa;
      d = b - a;
      e = d;
    }
    if (Math.abs(fc) < Math.abs(fb)) {
      a = b;
      b = c;
      c = a;
      fa = fb;
      fb = fc;
      fc = fa;
    }
    const tol1 = 2 * 2.220446049250313e-16 * Math.abs(b) + 0.5 * tol;
    const xm = 0.5 * (c - b);
    if (Math.abs(xm) <= tol1 || fb === 0) return b;
    if (Math.abs(e) >= tol1 && Math.abs(fa) > Math.abs(fb)) {
      const s = fb / fa;
      let p: number;
      let q: number;
      if (a === c) {
        p = 2 * xm * s;
        q = 1 - s;
      } else {
        const q1 = fa / fc;
        const r = fb / fc;
        p = s * (2 * xm * q1 * (q1 - r) - (b - a) * (r - 1));
        q = (q1 - 1) * (r - 1) * (s - 1);
      }
      if (p > 0) q = -q;
      p = Math.abs(p);
      if (2 * p < Math.min(3 * xm * q - Math.abs(tol1 * q), Math.abs(e * q))) {
        e = d;
        d = p / q;
      } else {
        d = xm;
        e = d;
      }
    } else {
      d = xm;
      e = d;
    }
    a = b;
    fa = fb;
    if (Math.abs(d) > tol1) b += d;
    else b += xm >= 0 ? tol1 : -tol1;
    fb = fn(b);
  }
  return b;
}

/**
 * Interpolate unknown Y values from given X values, with delta-method 95% confidence
 * and prediction intervals.
 */
export function interpolateYFromX(
  xUnknowns: ArrayLike<number>,
  equationOrId: EquationDefinition | string,
  fit: NonlinearFitResult,
  dataXRange?: readonly [number, number],
  confidenceLevel = fit.confidenceLevel,
): InterpolatedPoint[] {
  assertValidConfidenceLevel(confidenceLevel);
  const eq = resolveEquation(equationOrId);
  const tCrit = fit.df > 0 ? studentTQuantile(0.5 + 0.5 * confidenceLevel, fit.df) : Infinity;
  const xMin = dataXRange !== undefined ? Math.min(dataXRange[0], dataXRange[1]) : undefined;
  const xMax = dataXRange !== undefined ? Math.max(dataXRange[0], dataXRange[1]) : undefined;
  const out: InterpolatedPoint[] = [];

  for (let i = 0; i < xUnknowns.length; i++) {
    const x0 = xUnknowns[i]!;
    const { yHat, seMean, sePred } = computePointPredictionSE(x0, eq, fit);
    const halfCI = Number.isFinite(seMean) && Number.isFinite(tCrit) ? tCrit * seMean : Infinity;
    const halfPI = Number.isFinite(sePred) && Number.isFinite(tCrit) ? tCrit * sePred : Infinity;
    const extrapolated =
      xMin !== undefined && xMax !== undefined ? x0 < xMin || x0 > xMax : false;
    out.push({
      input: x0,
      interpolated: yHat,
      se: seMean,
      ciLower: yHat - halfCI,
      ciUpper: yHat + halfCI,
      predLower: yHat - halfPI,
      predUpper: yHat + halfPI,
      extrapolated,
    });
  }
  return out;
}

/**
 * Interpolate unknown X values from given Y values along a fitted curve using
 * adaptive grid bracketing + Brent refinement and delta-method / curve-slope 95% CI.
 */
export function interpolateXFromY(
  yUnknowns: ArrayLike<number>,
  equationOrId: EquationDefinition | string,
  fit: NonlinearFitResult,
  dataXRange: readonly [number, number],
  confidenceLevel = fit.confidenceLevel,
): InterpolatedPoint[] {
  assertValidConfidenceLevel(confidenceLevel);
  const eq = resolveEquation(equationOrId);
  const pAll = eq.parameters.length;
  const fullP = new Float64Array(pAll);
  for (let j = 0; j < pAll; j++) {
    const pName = eq.parameters[j]!.name;
    fullP[j] = Object.hasOwn(fit.parameters, pName) ? fit.parameters[pName]! : Number.NaN;
  }
  const tCrit = fit.df > 0 ? studentTQuantile(0.5 + 0.5 * confidenceLevel, fit.df) : Infinity;

  const xMin = Math.min(dataXRange[0], dataXRange[1]);
  const xMax = Math.max(dataXRange[0], dataXRange[1]);
  const rawSpan = Math.abs(xMax - xMin);
  const xScale = Math.max(Math.abs(xMin), Math.abs(xMax), rawSpan, 1e-30);
  const span = rawSpan > 0 ? rawSpan : xScale;
  const isPositiveDomain =
    eq.category === 'enzyme_kinetics' ||
    eq.category === 'receptor_binding' ||
    eq.category === 'exponential_growth' ||
    (eq.category === 'dose_response' && !eq.id.includes('log'));
  const rawSearchMin = xMin - 0.5 * span;
  const searchMin = xMin >= 0 && isPositiveDomain ? Math.max(0, rawSearchMin) : rawSearchMin;
  const searchMax = xMax + 0.5 * span;
  const nGrid = 400;
  const gridX = new Float64Array(nGrid + 1);
  const gridY = new Float64Array(nGrid + 1);
  for (let g = 0; g <= nGrid; g++) {
    const gx = searchMin + ((searchMax - searchMin) * g) / nGrid;
    gridX[g] = gx;
    gridY[g] = eq.evaluate(gx, fullP);
  }

  const out: InterpolatedPoint[] = [];
  for (let i = 0; i < yUnknowns.length; i++) {
    const y0 = yUnknowns[i]!;
    if (!Number.isFinite(y0)) {
      out.push({
        input: y0,
        interpolated: Number.NaN,
        se: Number.NaN,
        ciLower: Number.NaN,
        ciUpper: Number.NaN,
        extrapolated: true,
      });
      continue;
    }

    const residualTol = 1e-6 * Math.max(1, Math.abs(y0));
    // Prefer a verified root inside [xMin, xMax], else nearest crossing in extended range.
    // Reject discontinuities / vertical-asymptote poles where |f(xHat) - y0| exceeds residualTol.
    let xHat = Number.NaN;
    for (let pass = 0; pass < 2 && !Number.isFinite(xHat); pass++) {
      for (let g = 0; g < nGrid; g++) {
        const xa = gridX[g]!;
        const xb = gridX[g + 1]!;
        if (pass === 0 && (xb < xMin || xa > xMax)) continue;
        const fa = gridY[g]! - y0;
        const fb = gridY[g + 1]! - y0;
        if (Number.isFinite(fa) && Number.isFinite(fb) && fa * fb <= 0) {
          const bracketScale = Math.max(Math.abs(xa), Math.abs(xb), Math.abs(xb - xa), span, 1e-30);
          const candidate = brentRoot(
            (xv) => eq.evaluate(xv, fullP) - y0,
            xa,
            xb,
            1e-10 * bracketScale,
          );
          if (Number.isFinite(candidate)) {
            const yEval = eq.evaluate(candidate, fullP);
            if (Number.isFinite(yEval) && Math.abs(yEval - y0) <= residualTol) {
              xHat = candidate;
              break;
            }
          }
        }
      }
    }

    if (!Number.isFinite(xHat)) {
      out.push({
        input: y0,
        interpolated: Number.NaN,
        se: Number.NaN,
        ciLower: Number.NaN,
        ciUpper: Number.NaN,
        extrapolated: true,
      });
      continue;
    }

    const { seMean } = computePointPredictionSE(xHat, eq, fit);
    // Estimate local derivative df/dx via central difference scaled to xHat / span (no 1.0 floor)
    const hx = 1e-6 * Math.max(Math.abs(xHat), span * 1e-3, 1e-30);
    const slope = (eq.evaluate(xHat + hx, fullP) - eq.evaluate(xHat - hx, fullP)) / (2 * hx);
    const seX =
      Number.isFinite(seMean) && Math.abs(slope) > 1e-300 ? seMean / Math.abs(slope) : Infinity;
    const halfCI = Number.isFinite(seX) && Number.isFinite(tCrit) ? tCrit * seX : Infinity;
    out.push({
      input: y0,
      interpolated: xHat,
      se: seX,
      ciLower: xHat - halfCI,
      ciUpper: xHat + halfCI,
      extrapolated: xHat < xMin || xHat > xMax,
    });
  }

  return out;
}

// ============================================================================
// Exact Simple Linear Regression & Two-Step Prism ANCOVA Slope Comparison
// ============================================================================

export function fitSimpleLinearRegression(
  xInput: ArrayLike<number>,
  yInput: ArrayLike<number>,
  confidenceLevel = 0.95,
): SimpleLinearResult {
  assertValidConfidenceLevel(confidenceLevel);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < xInput.length; i++) {
    const xi = xInput[i]!;
    const yi = yInput[i]!;
    if (Number.isFinite(xi) && Number.isFinite(yi)) {
      xs.push(xi);
      ys.push(yi);
    }
  }
  const n = xs.length;
  if (n < 2) {
    throw new Error(`Simple linear regression requires at least 2 finite pairs (got ${n})`);
  }

  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i]!;
    sy += ys[i]!;
  }
  const mx = sx / n;
  const my = sy / n;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - mx;
    const dy = ys[i]! - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  const df = n - 2;
  if (sxx <= 0) {
    const nanArr = xs.map(() => Number.NaN);
    return {
      slope: Number.NaN,
      slopeSE: Number.NaN,
      slopeCI: [Number.NaN, Number.NaN],
      intercept: Number.NaN,
      interceptSE: Number.NaN,
      interceptCI: [Number.NaN, Number.NaN],
      xIntercept: Number.NaN,
      rSquared: Number.NaN,
      r: Number.NaN,
      syx: Number.NaN,
      fStat: Number.NaN,
      pValue: Number.NaN,
      n,
      df,
      ssRes: Number.NaN,
      ssTotal: syy,
      fittedY: nanArr,
      residuals: nanArr,
      runsTest: runsTest(xs, nanArr),
    };
  }

  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const fittedY = xs.map((xi) => my + slope * (xi - mx));
  const residuals = ys.map((yi, i) => (yi - my) - slope * (xs[i]! - mx));
  let ssRes = 0;
  for (const r of residuals) ssRes += r * r;

  const syx = df > 0 ? Math.sqrt(ssRes / df) : Number.NaN;
  const slopeSE = df > 0 ? syx / Math.sqrt(sxx) : Number.NaN;
  const interceptSE =
    df > 0 ? syx * Math.sqrt(1 / n + (mx * mx) / sxx) : Number.NaN;
  const tCrit = df > 0 ? studentTQuantile(0.5 + 0.5 * confidenceLevel, df) : Infinity;

  const r = syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
  const rSquared = syy > 0 ? Math.max(0, 1 - ssRes / syy) : ssRes === 0 ? 1 : 0;
  const ssReg = Math.max(0, syy - ssRes);
  const fStat = df > 0 && ssRes > 0 ? ssReg / (ssRes / df) : ssReg > 0 ? Infinity : 0;
  const pValue = df > 0 ? fSurvival(fStat, 1, df) : Number.NaN;

  return {
    slope,
    slopeSE,
    slopeCI: [slope - tCrit * slopeSE, slope + tCrit * slopeSE],
    intercept,
    interceptSE,
    interceptCI: [intercept - tCrit * interceptSE, intercept + tCrit * interceptSE],
    xIntercept: Math.abs(slope) > 1e-15 ? -intercept / slope : Number.NaN,
    rSquared,
    r,
    syx,
    fStat,
    pValue,
    n,
    df,
    ssRes,
    ssTotal: syy,
    fittedY,
    residuals,
    runsTest: runsTest(xs, residuals),
  };
}

/**
 * GraphPad Prism's exact two-step ANCOVA comparison of multiple linear regressions:
 *  1. Test whether slopes differ significantly across groups.
 *  2. If slopes do not differ (or always reported when df permits), fit a common pooled
 *     slope and test whether elevations (Y-intercepts) differ significantly.
 */
export function compareLinearSlopesAncova(
  datasets: readonly { readonly id: string; readonly x: ArrayLike<number>; readonly y: ArrayLike<number> }[],
  alpha = 0.05,
): LinearAncovaComparison {
  assertValidAlpha(alpha);
  if (datasets.length < 2) {
    throw new Error('ANCOVA slope comparison requires at least 2 datasets');
  }
  const perDataset = datasets.map((d) => ({
    id: d.id,
    ...fitSimpleLinearRegression(d.x, d.y),
  }));

  const k = datasets.length;
  let totalN = 0;
  let ssUnconstrained = 0;
  let sumSxx = 0;
  let sumSxy = 0;
  let sumSyy = 0;
  let hasDegenerateGroup = false;

  // Also collect per-group centered data and all points for grand single-line regression
  const allX: number[] = [];
  const allY: number[] = [];
  const cleanedGroups: Array<{
    xs: number[];
    ys: number[];
    mx: number;
    my: number;
    sxx: number;
    slope: number;
  }> = [];

  for (let d = 0; d < k; d++) {
    const xArr = datasets[d]!.x;
    const yArr = datasets[d]!.y;
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < xArr.length; i++) {
      if (Number.isFinite(xArr[i]!) && Number.isFinite(yArr[i]!)) {
        xs.push(xArr[i]!);
        ys.push(yArr[i]!);
        allX.push(xArr[i]!);
        allY.push(yArr[i]!);
      }
    }
    const n = xs.length;
    totalN += n;
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    for (let i = 0; i < n; i++) {
      const dx = xs[i]! - mx;
      const dy = ys[i]! - my;
      sxx += dx * dx;
      sxy += dx * dy;
      syy += dy * dy;
    }
    if (sxx <= 0 || !Number.isFinite(perDataset[d]!.slope)) {
      hasDegenerateGroup = true;
    }
    sumSxx += sxx;
    sumSxy += sxy;
    sumSyy += syy;
    ssUnconstrained += perDataset[d]!.ssRes;
    cleanedGroups.push({
      xs,
      ys,
      mx,
      my,
      sxx,
      slope: perDataset[d]!.slope,
    });
  }

  const dfUnconstrained = totalN - 2 * k;
  const dfPooledSlope = totalN - (k + 1);
  const dfSlopeNum = k - 1;
  const dfInterceptNum = k - 1;

  if (hasDegenerateGroup || sumSxx <= 0) {
    return {
      slopeTest: {
        fStat: Number.NaN,
        dfNum: dfSlopeNum,
        dfDen: dfUnconstrained,
        pValue: Number.NaN,
        slopesDiffer: false,
      },
      interceptTest: {
        pooledSlope: Number.NaN,
        fStat: Number.NaN,
        dfNum: dfInterceptNum,
        dfDen: dfPooledSlope,
        pValue: Number.NaN,
        interceptsDiffer: false,
      },
      perDataset,
    };
  }

  // Model 2 (pooled common slope, distinct intercepts):
  // Compute residual SS stably via explicit centered residuals and orthogonal sum of squares
  // to eliminate catastrophic cancellation near R^2 = 1.
  const pooledSlope = sumSxy / sumSxx;
  let ssPooledExplicit = 0;
  let ssSlopeDiff = 0;
  for (let d = 0; d < k; d++) {
    const g = cleanedGroups[d]!;
    for (let i = 0; i < g.xs.length; i++) {
      const r = (g.ys[i]! - g.my) - pooledSlope * (g.xs[i]! - g.mx);
      ssPooledExplicit += r * r;
    }
    const dSlope = g.slope - pooledSlope;
    ssSlopeDiff += g.sxx * dSlope * dSlope;
  }
  const ssPooledSlope = Math.max(ssPooledExplicit, ssUnconstrained + ssSlopeDiff);

  // Model 1 (single common line for all datasets):
  const grandFit = fitSimpleLinearRegression(allX, allY);
  const grandMx = allX.reduce((a, b) => a + b, 0) / allX.length;
  const grandMy = allY.reduce((a, b) => a + b, 0) / allY.length;
  const grandSlope = grandFit.slope;
  let ssInterceptDiff = sumSxx * (pooledSlope - grandSlope) * (pooledSlope - grandSlope);
  for (let d = 0; d < k; d++) {
    const g = cleanedGroups[d]!;
    const elevDiff = (g.my - grandMy) - grandSlope * (g.mx - grandMx);
    ssInterceptDiff += g.xs.length * elevDiff * elevDiff;
  }

  const ssNoiseFloor = 1e-30 * Math.max(sumSyy, grandFit.ssTotal, 1e-300);

  let fSlope: number;
  if (dfUnconstrained <= 0) {
    fSlope = Number.NaN;
  } else if (ssUnconstrained <= ssNoiseFloor) {
    fSlope = ssSlopeDiff > ssNoiseFloor ? Infinity : 0;
  } else {
    fSlope = (ssSlopeDiff / dfSlopeNum) / (ssUnconstrained / dfUnconstrained);
  }
  const pSlope =
    dfUnconstrained > 0
      ? fSlope === Infinity
        ? 0
        : fSurvival(fSlope, dfSlopeNum, dfUnconstrained)
      : Number.NaN;
  const slopesDiffer = Number.isFinite(pSlope) && pSlope < alpha;

  let fIntercept: number;
  if (dfPooledSlope <= 0) {
    fIntercept = Number.NaN;
  } else if (ssPooledSlope <= ssNoiseFloor) {
    fIntercept = ssInterceptDiff > ssNoiseFloor ? Infinity : 0;
  } else {
    fIntercept = (ssInterceptDiff / dfInterceptNum) / (ssPooledSlope / dfPooledSlope);
  }
  const pIntercept =
    dfPooledSlope > 0
      ? fIntercept === Infinity
        ? 0
        : fSurvival(fIntercept, dfInterceptNum, dfPooledSlope)
      : Number.NaN;

  return {
    slopeTest: {
      fStat: fSlope,
      dfNum: dfSlopeNum,
      dfDen: dfUnconstrained,
      pValue: pSlope,
      slopesDiffer,
    },
    interceptTest: {
      pooledSlope,
      fStat: fIntercept,
      dfNum: dfInterceptNum,
      dfDen: dfPooledSlope,
      pValue: pIntercept,
      interceptsDiffer: Number.isFinite(pIntercept) && pIntercept < alpha,
    },
    perDataset,
  };
}

// Re-export equation catalog reference for convenience
export { EQUATION_CATALOG };
