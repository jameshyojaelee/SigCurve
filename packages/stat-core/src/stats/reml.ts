/**
 * Profiled REML Mixed-Effects Models for 1-Way and 2-Way Repeated-Measures Designs
 * with Missing Values (GraphPad Prism Mixed-Effects / lme4::lmer / nlme::lme equivalent):
 *
 * - Exact profiled restricted log-likelihood:
 *     ell_REML(theta) = -0.5 * [ (N-p)*ln(2*pi) + ln|V(theta)| + ln|X^T V^{-1} X|
 *                                + (N-p)*ln(sigma_e^2(theta)) + (N-p) ]
 * - Closed-form GLS beta_hat(theta) and sigma_e^2(theta)
 * - Fast Sherman-Morrison exact O(N) block algebra for random-intercept models +
 *   per-subject Cholesky V_i(theta) with bounded multi-start Nelder-Mead for multi-component 2-way RM
 * - Exact analytical REML Fisher Information & Fai-Cornelius (1996) Satterthwaite denominator df
 * - Explicit singular-boundary detection (sigma_u^2 = 0)
 * - Marginal means (emmeans-equivalent) with Satterthwaite CIs and multiplicity-adjusted contrasts
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  type Matrix,
  brentMinimize,
  brentRoot,
  cholesky,
  choleskyInverse,
  choleskyLogDet,
  choleskySolve,
  choleskyWithJitter,
  fSf,
  invertMatrix,
  matFrom2D,
  matMul,
  matMulABt,
  matMulAtB,
  matTrace,
  matVecMul,
  matZeros,
  nelderMead,
  symmetricEigen,
  tQuantile,
} from '../math/index.js';
import { formatSignificanceStars } from '../schema/index.js';
import type {
  PostHocResult,
  PostHocSpec,
  RemlMixedResult,
  RemlMixedSpec,
} from '../schema/types.js';
import { runPostHoc, type GroupStatsInput } from './posthoc.js';

const LN_2PI = Math.log(2 * Math.PI);

// ============================================================================
// Geisser-Greenhouse Sphericity Helpers for REML dfMethod='geisser_greenhouse'
// ============================================================================

export function remlOrthonormalHelmert(k: number): Matrix {
  if (k < 2) return matZeros(0, k);
  const rows = k - 1;
  const C = matZeros(rows, k);
  for (let i = 0; i < rows; i++) {
    const norm = Math.sqrt((i + 1) * (i + 2));
    for (let j = 0; j <= i; j++) C.data[i * k + j] = 1 / norm;
    C.data[i * k + (i + 1)] = -(i + 1) / norm;
  }
  return C;
}

/**
 * Orthonormalizes the rows of contrast matrix L via two-pass Modified Gram-Schmidt
 * so Fai-Cornelius (1996) Satterthwaite eigendecomposition is strictly invariant to
 * level/group ordering and arbitrary invertible contrast re-parameterizations.
 */
function orthonormalizeRows(L: Matrix): Matrix {
  const q = L.rows;
  const p = L.cols;
  if (q === 0) return L;
  const Q = matZeros(q, p);
  let outRows = 0;
  for (let i = 0; i < q; i++) {
    const v = new Float64Array(p);
    for (let j = 0; j < p; j++) v[j] = L.data[i * p + j]!;
    for (let pass = 0; pass < 2; pass++) {
      for (let r = 0; r < outRows; r++) {
        let dot = 0;
        const rOff = r * p;
        for (let j = 0; j < p; j++) dot += Q.data[rOff + j]! * v[j]!;
        for (let j = 0; j < p; j++) v[j] = v[j]! - dot * Q.data[rOff + j]!;
      }
    }
    let normSq = 0;
    for (let j = 0; j < p; j++) normSq += v[j]! * v[j]!;
    if (normSq > 1e-24) {
      const invNorm = 1 / Math.sqrt(normSq);
      const oOff = outRows * p;
      for (let j = 0; j < p; j++) Q.data[oOff + j] = v[j]! * invNorm;
      outRows++;
    }
  }
  if (outRows === q) return Q;
  const trimmed = matZeros(outRows, p);
  trimmed.data.set(Q.data.subarray(0, outRows * p));
  return trimmed;
}

function assertValidAlpha(alpha: number): void {
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new RangeError(`alpha must be a finite number in (0, 1) (got ${alpha})`);
  }
}

function remlKronecker(A: Matrix, B: Matrix): Matrix {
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
 * Pairwise-complete residual covariance matrix across repeated-measures levels.
 * Matches exact complete-case sample covariance when there are no missing cells,
 * and handles missing values gracefully via pairwise-complete cross-products.
 */
function pairwiseResidualCovariance(
  subjectResiduals: ReadonlyMap<string, Map<number, number>>,
  dim: number,
): Matrix {
  const S = matZeros(dim, dim);
  for (let u = 0; u < dim; u++) {
    for (let v = u; v < dim; v++) {
      let sum = 0;
      let cnt = 0;
      for (const map of subjectResiduals.values()) {
        const ru = map.get(u);
        const rv = map.get(v);
        if (ru !== undefined && rv !== undefined) {
          sum += ru * rv;
          cnt++;
        }
      }
      const val = cnt >= 2 ? sum / (cnt - 1) : 0;
      S.data[u * dim + v] = val;
      S.data[v * dim + u] = val;
    }
  }
  return S;
}

/**
 * Computes Geisser-Greenhouse epsilon_hat from covariance S and orthonormal contrast matrix M.
 * Projects E = M * S * M^T onto PSD via eigendecomposition so missing-value pairwise
 * covariances always yield a valid epsilon_GG in [1/q, 1].
 */
function ggEpsilonFromContrastCov(S: Matrix, M: Matrix): number {
  const q = M.rows;
  if (q <= 1) return 1;
  const E = matMulABt(matMul(M, S), M);
  const eig = symmetricEigen(E);
  let tr = 0;
  let tr2 = 0;
  for (let i = 0; i < q; i++) {
    const lam = Math.max(0, eig.eigenvalues[i]!);
    tr += lam;
    tr2 += lam * lam;
  }
  if (tr2 <= 0) return 1;
  return Math.max(1 / q, Math.min(1, (tr * tr) / (q * tr2)));
}

function applyGgScaling(
  test: { f: number; dfNum: number; dfDen: number; pValue: number },
  epsGG: number,
): { f: number; dfNum: number; dfDen: number; pValue: number } {
  const dfNum = test.dfNum * epsGG;
  const dfDen = test.dfDen * epsGG;
  const pValue = Number.isFinite(test.f)
    ? fSf(test.f, dfNum, dfDen)
    : test.f === Infinity
      ? 0
      : 1;
  return { f: test.f, dfNum, dfDen, pValue };
}

function traceMatProduct(A: Matrix, B: Matrix): number {
  let s = 0;
  for (let i = 0; i < A.rows; i++) {
    for (let j = 0; j < A.cols; j++) {
      s += A.data[i * A.cols + j]! * B.data[j * B.cols + i]!;
    }
  }
  return s;
}

// ============================================================================
// Core Random-Intercept Profiled REML Engine: y = X * beta + u_g + e
// Matches lme4::lmer(y ~ X + (1 | g), REML = TRUE) & nlme::lme(..., method = "REML")
// ============================================================================

export interface RandomInterceptRemlFit {
  nObs: number;
  nParams: number;
  nGroups: number;
  converged: boolean;
  singularBoundary: boolean;
  iterations: number;
  theta: number; // sigma2_u / sigma2_e
  varU: number;
  varE: number;
  remlLogLik: number;
  aic: number;
  bic: number;
  beta: Float64Array;
  /** Exact covariance matrix of fixed effects Cov(beta_hat) = sigma2_e * (X^T V^{-1} X)^{-1}. */
  covBeta: Matrix;
  /** Analytical 2x2 (or 1x1 at boundary) REML Fisher information inverse for Satterthwaite df. */
  satterthwaiteDf1D: (contrast: ArrayLike<number>) => number;
  /** Fai-Cornelius (1996) multi-df Wald F-test & Satterthwaite denominator df for L * beta = 0. */
  testLinearContrast: (L: Matrix) => {
    f: number;
    dfNum: number;
    dfDen: number;
    pValue: number;
  };
}

interface GroupBlock {
  indices: Int32Array;
  m: number;
}

/**
 * Fits exact profiled REML for linear mixed model y = X * beta + u_group + e
 * using Sherman-Morrison closed-form block inversion.
 */
export function fitRemlRandomIntercept(
  y: ArrayLike<number>,
  X: Matrix,
  groupIds: readonly string[],
): RandomInterceptRemlFit {
  const N = y.length;
  const p = X.cols;
  if (X.rows !== N || groupIds.length !== N || N <= p) {
    throw new Error(`Invalid REML dimensions: N=${N}, X=(${X.rows}x${X.cols}), groups=${groupIds.length}`);
  }

  // Detect whether the constant vector 1_N lies in col(X) (cell-means or col-0 intercept)
  // and center y to eliminate catastrophic cancellation on constant / high-offset data.
  let isCellMeans = true;
  let hasInterceptCol0 = true;
  for (let i = 0; i < N; i++) {
    const rOff = i * p;
    let rowSum = 0;
    for (let j = 0; j < p; j++) rowSum += X.data[rOff + j]!;
    if (Math.abs(rowSum - 1) > 1e-12) isCellMeans = false;
    if (Math.abs(X.data[rOff]! - 1) > 1e-12) hasInterceptCol0 = false;
    if (!isCellMeans && !hasInterceptCol0) break;
  }

  let yShift = 0;
  const yWork = new Float64Array(N);
  if (isCellMeans || hasInterceptCol0) {
    const y0 = y[0]!;
    let allEqual = true;
    let deltaSum = 0;
    for (let i = 0; i < N; i++) {
      const yi = y[i]!;
      if (yi !== y0) allEqual = false;
      deltaSum += yi - y0;
    }
    yShift = allEqual ? y0 : y0 + deltaSum / N;
    for (let i = 0; i < N; i++) yWork[i] = y[i]! - yShift;
  } else {
    for (let i = 0; i < N; i++) yWork[i] = y[i]!;
  }

  let yWorkMean = 0;
  for (let i = 0; i < N; i++) yWorkMean += yWork[i]!;
  yWorkMean /= N;
  let ssTotalY = 0;
  for (let i = 0; i < N; i++) {
    const d = yWork[i]! - yWorkMean;
    ssTotalY += d * d;
  }

  // Group observations by random grouping factor
  const map = new Map<string, number[]>();
  for (let i = 0; i < N; i++) {
    const gid = groupIds[i]!;
    let list = map.get(gid);
    if (!list) {
      list = [];
      map.set(gid, list);
    }
    list.push(i);
  }
  const blocks: GroupBlock[] = [];
  for (const list of map.values()) {
    blocks.push({ indices: Int32Array.from(list), m: list.length });
  }
  const nGroups = blocks.length;

  // Precompute per-block sufficient statistics: Xi^T Xi, sXi, Xi^T yi, syi, yi^T yi
  const blockXtX: Float64Array[] = new Array(nGroups);
  const blockSx: Float64Array[] = new Array(nGroups);
  const blockXty: Float64Array[] = new Array(nGroups);
  const blockSy = new Float64Array(nGroups);
  const blockYty = new Float64Array(nGroups);

  for (let b = 0; b < nGroups; b++) {
    const idx = blocks[b]!.indices;
    const m = idx.length;
    const xtx = new Float64Array(p * p);
    const sx = new Float64Array(p);
    const xty = new Float64Array(p);
    let sy = 0;
    let yty = 0;

    for (let k = 0; k < m; k++) {
      const r = idx[k]!;
      const yr = yWork[r]!;
      const rOff = r * p;
      sy += yr;
      yty += yr * yr;
      for (let j = 0; j < p; j++) {
        const xrj = X.data[rOff + j]!;
        sx[j] = sx[j]! + xrj;
        xty[j] = xty[j]! + xrj * yr;
        if (xrj !== 0) {
          for (let l = j; l < p; l++) {
            xtx[j * p + l] = xtx[j * p + l]! + xrj * X.data[rOff + l]!;
          }
        }
      }
    }
    for (let j = 0; j < p; j++) {
      for (let l = 0; l < j; l++) {
        xtx[j * p + l] = xtx[l * p + j]!;
      }
    }

    blockXtX[b] = xtx;
    blockSx[b] = sx;
    blockXty[b] = xty;
    blockSy[b] = sy;
    blockYty[b] = yty;
  }

  let evalCount = 0;

  interface ProfileEval {
    nll: number;
    beta: Float64Array;
    sigma2E: number;
    rtr: number;
    C: Matrix; // (X^T V^{-1} X)^{-1}
    valid: boolean;
    wasSingular: boolean;
  }

  const evalProfile = (thetaRaw: number): ProfileEval => {
    evalCount++;
    const theta = Math.max(0, thetaRaw);
    const XtViX = matZeros(p, p);
    const XtViy = new Float64Array(p);
    let logDetV = 0;

    for (let b = 0; b < nGroups; b++) {
      const m = blocks[b]!.m;
      const denom = 1 + m * theta;
      const c = theta / denom;
      logDetV += Math.log(denom);

      const xtx = blockXtX[b]!;
      const sx = blockSx[b]!;
      const xty = blockXty[b]!;
      const sy = blockSy[b]!;

      for (let j = 0; j < p; j++) {
        const sxj = sx[j]!;
        XtViy[j] = XtViy[j]! + xty[j]! - c * sy * sxj;
        const jOff = j * p;
        for (let l = 0; l < p; l++) {
          XtViX.data[jOff + l] = XtViX.data[jOff + l]! + xtx[jOff + l]! - c * sxj * sx[l]!;
        }
      }
    }

    const chol = choleskyWithJitter(XtViX);
    if (!chol || chol.wasSingular) {
      return {
        nll: 1e30,
        beta: new Float64Array(p),
        sigma2E: NaN,
        rtr: NaN,
        C: matZeros(p, p),
        valid: false,
        wasSingular: true,
      };
    }

    const beta = choleskySolve(chol.L, XtViy);
    const logDetXtViX = choleskyLogDet(chol.L);

    // Numerically stable residual quadratic form r^T V^{-1} r = sum_b (r_b^T r_b - c_b * (sum r_b)^2)
    let rtr = 0;
    for (let b = 0; b < nGroups; b++) {
      const idx = blocks[b]!.indices;
      const m = idx.length;
      const c = theta / (1 + m * theta);
      let sRes = 0;
      let ssRes = 0;
      for (let k = 0; k < m; k++) {
        const rowIdx = idx[k]!;
        const rOff = rowIdx * p;
        let pred = 0;
        for (let j = 0; j < p; j++) pred += X.data[rOff + j]! * beta[j]!;
        const res = yWork[rowIdx]! - pred;
        sRes += res;
        ssRes += res * res;
      }
      rtr += ssRes - c * sRes * sRes;
    }

    const df = N - p;
    const sigma2E = Math.max(1e-300, rtr / df);
    const nll =
      0.5 * (df * LN_2PI + logDetV + logDetXtViX + df * Math.log(sigma2E) + df);

    const C = choleskyInverse(chol.L);
    return { nll, beta, sigma2E, rtr, C, valid: Number.isFinite(nll), wasSingular: chol.wasSingular };
  };

  // Multi-start grid over theta >= 0 to guarantee finding the global optimum
  const grid = [
    0, 1e-6, 1e-4, 1e-3, 1e-2, 0.05, 0.2, 0.5, 1, 2, 5, 15, 50, 200, 1000, 1e4, 1e5, 1e6,
  ];
  let bestIdx = 0;
  let bestNll = Infinity;
  const gridVals = new Float64Array(grid.length);
  for (let i = 0; i < grid.length; i++) {
    const val = evalProfile(grid[i]!).nll;
    gridVals[i] = val;
    if (val < bestNll) {
      bestNll = val;
      bestIdx = i;
    }
  }

  let bestTheta = grid[bestIdx]!;

  // Refine with Brent in u = ln(1 + theta) space around best grid bracket, dynamically
  // bracketing upward up to theta = 1e14 for extreme high-ICC fits.
  let loTheta = bestIdx > 0 ? grid[bestIdx - 1]! : 0;
  let hiTheta =
    bestIdx < grid.length - 1 ? grid[bestIdx + 1]! : grid[bestIdx]! * 10;

  if (bestIdx === grid.length - 1) {
    let prevTheta = grid[bestIdx - 1]!;
    let curTheta = bestTheta;
    let nextTheta = curTheta * 10;
    while (nextTheta <= 1e14) {
      const nextEv = evalProfile(nextTheta);
      if (nextEv.valid && nextEv.nll < bestNll) {
        prevTheta = curTheta;
        curTheta = nextTheta;
        bestNll = nextEv.nll;
        bestTheta = curTheta;
        nextTheta = curTheta * 10;
      } else {
        break;
      }
    }
    loTheta = prevTheta;
    hiTheta = Math.min(1e14, nextTheta);
  }

  const uLo = Math.log1p(loTheta);
  const uHi = Math.log1p(hiTheta);

  const brent = brentMinimize(
    (u) => evalProfile(Math.expm1(u)).nll,
    uLo,
    uHi,
    1e-12,
    120,
  );
  if (brent.fx < bestNll) {
    bestNll = brent.fx;
    bestTheta = Math.expm1(brent.x);
  }

  // Also check wider bracket near 0 if bestIdx === 1
  if (bestIdx === 0 || bestTheta < 1e-3) {
    const near0 = brentMinimize(
      (th) => evalProfile(th).nll,
      0,
      Math.max(0.05, bestTheta * 4),
      1e-12,
      80,
    );
    if (near0.fx < bestNll) {
      bestNll = near0.fx;
      bestTheta = near0.x;
    }
  }

  // Exact analytical derivative of profiled negative REML log-likelihood df/dtheta = 0
  // Using envelope theorem:
  //   df/dtheta = 0.5 * [ sum_b m_b/(1+m_b*th) - tr(C * M0(th)) - ((N-p)/RSS_V) * sum_b (s_rb / (1+m_b*th))^2 ]
  const evalProfileGrad = (thetaRaw: number): number => {
    const theta = Math.max(0, thetaRaw);
    const ev = evalProfile(theta);
    if (!ev.valid) return NaN;
    let trVinvG0 = 0;
    let trCM0 = 0;
    let quadG0 = 0;
    const df = N - p;
    const rtr = ev.sigma2E * df;

    for (let b = 0; b < nGroups; b++) {
      const idx = blocks[b]!.indices;
      const m = blocks[b]!.m;
      const invD = 1 / (1 + m * theta);
      const invD2 = invD * invD;
      trVinvG0 += m * invD;

      const sx = blockSx[b]!;
      // s_x^T * C * s_x
      let sxCsx = 0;
      for (let j = 0; j < p; j++) {
        const sxj = sx[j]!;
        if (sxj === 0) continue;
        const jOff = j * p;
        let rowS = 0;
        for (let l = 0; l < p; l++) rowS += ev.C.data[jOff + l]! * sx[l]!;
        sxCsx += sxj * rowS;
      }
      trCM0 += invD2 * sxCsx;

      // sum of residuals in block b
      let sRes = 0;
      for (let k = 0; k < m; k++) {
        const rowIdx = idx[k]!;
        const rOff = rowIdx * p;
        let pred = 0;
        for (let j = 0; j < p; j++) pred += X.data[rOff + j]! * ev.beta[j]!;
        sRes += yWork[rowIdx]! - pred;
      }
      const scaledRes = sRes * invD;
      quadG0 += scaledRes * scaledRes;
    }
    return 0.5 * (trVinvG0 - trCM0 - (df / rtr) * quadG0);
  };

  // Explicit boundary check at theta = 0; otherwise polish interior optimum via exact score root!
  const boundEval = evalProfile(0);
  if (boundEval.nll <= bestNll + 1e-12) {
    bestTheta = 0;
    bestNll = boundEval.nll;
  } else if (bestTheta > 0) {
    // Polish with exact analytical score root (achieves ~1e-14 accuracy vs ~1e-7 for f-only Brent)
    const span = Math.max(1e-5, bestTheta * 1e-2);
    let rLo = Math.max(0, bestTheta - span);
    let rHi = bestTheta + span;
    let gLo = evalProfileGrad(rLo);
    let gHi = evalProfileGrad(rHi);
    for (let expand = 0; expand < 20 && gLo * gHi > 0; expand++) {
      rLo = Math.max(0, rLo * 0.5);
      rHi = Math.min(1e15, rHi * 2 + 1e-4);
      gLo = evalProfileGrad(rLo);
      gHi = evalProfileGrad(rHi);
    }
    if (Number.isFinite(gLo) && Number.isFinite(gHi) && gLo * gHi <= 0) {
      const polished = brentRoot(evalProfileGrad, rLo, rHi, 1e-14, 80);
      const polEval = evalProfile(polished);
      const polTol = 1e-10 * (1 + Math.abs(bestNll));
      if (polEval.valid && polEval.nll <= bestNll + polTol) {
        bestTheta = polished;
        bestNll = polEval.nll;
      }
    }
  }

  const finalEval = evalProfile(bestTheta);
  const zeroResidual = ssTotalY === 0 || (Number.isFinite(finalEval.rtr) && finalEval.rtr <= 1e-24 * ssTotalY);
  const singularBoundary = zeroResidual || bestTheta < 1e-7;
  const varE = zeroResidual ? 0 : finalEval.sigma2E;
  const varU = singularBoundary ? 0 : bestTheta * varE;
  const thetaEff = singularBoundary ? 0 : bestTheta;

  const betaCentered = finalEval.beta;
  const beta = new Float64Array(betaCentered);
  if (yShift !== 0) {
    if (isCellMeans) {
      for (let j = 0; j < p; j++) beta[j] = betaCentered[j]! + yShift;
    } else if (hasInterceptCol0) {
      beta[0] = betaCentered[0]! + yShift;
    }
  }

  const C = finalEval.C; // (X^T V^{-1} X)^{-1}
  const covBeta = matZeros(p, p);
  for (let i = 0; i < covBeta.data.length; i++) {
    covBeta.data[i] = C.data[i]! * varE;
  }

  // =========================================================================
  // Exact Analytical REML Fisher Information & Satterthwaite df (Fai-Cornelius 1996)
  // =========================================================================
  // M_a = W^T G_a W (p x p) where W = V^{-1} X, G_0 = Z Z^T, G_1 = I_N
  const M0 = matZeros(p, p);
  const M1 = matZeros(p, p);
  const Q00 = matZeros(p, p); // W^T G_0 V^{-1} G_0 W
  const Q01 = matZeros(p, p); // W^T G_0 V^{-1} G_1 W
  const Q11 = matZeros(p, p); // W^T G_1 V^{-1} G_1 W = X^T V^{-3} X

  let trV0V0 = 0;
  let trV0V1 = 0;
  let trV1V1 = 0;

  for (let b = 0; b < nGroups; b++) {
    const m = blocks[b]!.m;
    const d1 = 1 + m * thetaEff;
    const invD1 = 1 / d1;
    const invD2 = invD1 * invD1;
    const invD3 = invD2 * invD1;

    trV0V0 += (m * invD1) * (m * invD1);
    trV0V1 += m * invD2;
    trV1V1 += invD2 + (m - 1);

    const xtx = blockXtX[b]!;
    const sx = blockSx[b]!;
    const coeffM1 = (1 - invD2) / m;
    const coeffQ11 = (1 - invD3) / m;

    for (let j = 0; j < p; j++) {
      const sxj = sx[j]!;
      const jOff = j * p;
      for (let l = 0; l < p; l++) {
        const prodSx = sxj * sx[l]!;
        const xtxjl = xtx[jOff + l]!;
        M0.data[jOff + l] = M0.data[jOff + l]! + invD2 * prodSx;
        M1.data[jOff + l] = M1.data[jOff + l]! + xtxjl - coeffM1 * prodSx;
        Q00.data[jOff + l] = Q00.data[jOff + l]! + m * invD3 * prodSx;
        Q01.data[jOff + l] = Q01.data[jOff + l]! + invD3 * prodSx;
        Q11.data[jOff + l] = Q11.data[jOff + l]! + xtxjl - coeffQ11 * prodSx;
      }
    }
  }

  const CM0 = matMul(C, M0);
  const CM1 = matMul(C, M1);
  const traceMatProd = (A: Matrix, B: Matrix): number => {
    let s = 0;
    for (let i = 0; i < A.rows; i++) {
      for (let j = 0; j < A.cols; j++) {
        s += A.data[i * A.cols + j]! * B.data[j * B.cols + i]!;
      }
    }
    return s;
  };

  // Scaled Fisher Information I_ab = 0.5 * tr(P G_a P G_b) (in units of sigma_e^{-4})
  const I00 = 0.5 * (trV0V0 - 2 * traceMatProd(C, Q00) + traceMatProd(CM0, CM0));
  const I01 = 0.5 * (trV0V1 - 2 * traceMatProd(C, Q01) + traceMatProd(CM0, CM1));
  const I11 = 0.5 * (trV1V1 - 2 * traceMatProd(C, Q11) + traceMatProd(CM1, CM1));

  // Invert 2x2 scaled Fisher info (if non-singular and off boundary)
  let A00 = 0;
  let A01 = 0;
  let A11 = 0;
  let useTwoParamInfo = !singularBoundary;
  if (useTwoParamInfo) {
    const det = I00 * I11 - I01 * I01;
    if (det > 1e-18 * Math.max(1, I00 * I11)) {
      A00 = I11 / det;
      A01 = -I01 / det;
      A11 = I00 / det;
    } else {
      useTwoParamInfo = false;
    }
  }

  // Exact gradient matrices d(C_full)/d(phi_a) = C * M_a * C
  const dC0 = matMul(CM0, C);
  const dC1 = matMul(CM1, C);

  const quadForm = (M: Matrix, v: ArrayLike<number>): number => {
    let s = 0;
    for (let i = 0; i < p; i++) {
      const vi = v[i]!;
      if (vi === 0) continue;
      let rowSum = 0;
      const off = i * p;
      for (let j = 0; j < p; j++) rowSum += M.data[off + j]! * v[j]!;
      s += vi * rowSum;
    }
    return s;
  };

  const satterthwaiteDf1D = (contrast: ArrayLike<number>): number => {
    const vScaled = quadForm(C, contrast);
    if (vScaled <= 0) return N - p;
    if (!useTwoParamInfo) {
      return N - p;
    }
    const g0 = quadForm(dC0, contrast);
    const g1 = quadForm(dC1, contrast);
    const denom = g0 * g0 * A00 + 2 * g0 * g1 * A01 + g1 * g1 * A11;
    if (denom <= 0 || !Number.isFinite(denom)) return N - p;
    const nu = (2 * vScaled * vScaled) / denom;
    return Math.max(1, Math.min(N - p, nu));
  };

  const testLinearContrast = (
    Lraw: Matrix,
  ): { f: number; dfNum: number; dfDen: number; pValue: number } => {
    const L = orthonormalizeRows(Lraw);
    const q = L.rows;
    if (q === 0) return { f: NaN, dfNum: 0, dfDen: N - p, pValue: NaN };

    // Use betaCentered whenever L annihilates the shift direction to avoid high-offset cancellation
    let useCenteredBeta = false;
    if (yShift !== 0 && (isCellMeans || hasInterceptCol0)) {
      useCenteredBeta = true;
      for (let i = 0; i < q; i++) {
        let rowShiftDot = 0;
        let rowAbsSum = 0;
        for (let j = 0; j < p; j++) {
          const lij = L.data[i * p + j]!;
          rowAbsSum += Math.abs(lij);
          if (isCellMeans || j === 0) rowShiftDot += lij;
        }
        if (Math.abs(rowShiftDot) > 1e-12 * Math.max(1, rowAbsSum)) {
          useCenteredBeta = false;
          break;
        }
      }
    }
    const Lbeta = matVecMul(L, useCenteredBeta ? betaCentered : beta);
    let lBetaNormSq = 0;
    for (let i = 0; i < q; i++) lBetaNormSq += Lbeta[i]! * Lbeta[i]!;
    const effectZero = lBetaNormSq <= 1e-24 * ssTotalY;

    const LCLt = matMulABt(matMul(L, covBeta), L); // q x q

    if (q === 1) {
      const v = LCLt.data[0]!;
      const f = effectZero
        ? 0
        : v > 0
          ? (Lbeta[0]! * Lbeta[0]!) / v
          : Infinity;
      const cVec = new Float64Array(p);
      for (let j = 0; j < p; j++) cVec[j] = L.data[j]!;
      const dfDen = satterthwaiteDf1D(cVec);
      const pValue = Number.isFinite(f) ? fSf(f, 1, dfDen) : f === Infinity ? 0 : 1;
      return { f, dfNum: 1, dfDen, pValue };
    }

    let f: number;
    if (effectZero) {
      f = 0;
    } else if (zeroResidual) {
      f = Infinity;
    } else {
      const cholLCL = choleskyWithJitter(LCLt);
      if (cholLCL) {
        const sol = choleskySolve(cholLCL.L, Lbeta);
        let qf = 0;
        for (let i = 0; i < q; i++) qf += Lbeta[i]! * sol[i]!;
        f = Math.max(0, qf / q);
      } else {
        const invLCL = invertMatrix(LCLt);
        const sol = matVecMul(invLCL, Lbeta);
        let qf = 0;
        for (let i = 0; i < q; i++) qf += Lbeta[i]! * sol[i]!;
        f = Math.max(0, qf / q);
      }
    }

    // Fai-Cornelius (1996) eigendecomposition of L * Cov(beta) * L^T
    // Use unscaled C = (X^T V^{-1} X)^{-1} when zeroResidual so eigenmodes stay well-defined
    const LCLtForEig = zeroResidual ? matMulABt(matMul(L, C), L) : LCLt;
    const eig = symmetricEigen(LCLtForEig);
    const PtL = matMulAtB(eig.eigenvectors, L); // q x p
    let Esum = 0;
    let validModes = 0;
    let nuSum = 0;
    for (let m = 0; m < q; m++) {
      const lm = new Float64Array(p);
      for (let j = 0; j < p; j++) lm[j] = PtL.data[m * p + j]!;
      const num = satterthwaiteDf1D(lm);
      nuSum += num;
      if (num > 2) {
        Esum += num / (num - 2);
        validModes++;
      }
    }

    let dfDen: number;
    if (validModes === q && Esum > q) {
      dfDen = (2 * Esum) / (Esum - q);
    } else {
      dfDen = nuSum / q;
    }
    dfDen = Math.max(1, Math.min(N - p, dfDen));
    const pValue = Number.isFinite(f) ? fSf(f, q, dfDen) : f === Infinity ? 0 : 1;
    return { f, dfNum: q, dfDen, pValue };
  };

  const remlLogLik = -finalEval.nll;
  // Number of parameters = p fixed + 2 variance components (lme4 / nlme AIC/BIC convention)
  const kParams = p + 2;
  const aic = -2 * remlLogLik + 2 * kParams;
  const bic = -2 * remlLogLik + Math.log(Math.max(1, N - p)) * kParams;

  return {
    nObs: N,
    nParams: p,
    nGroups,
    converged: finalEval.valid && !finalEval.wasSingular,
    singularBoundary,
    iterations: evalCount,
    theta: thetaEff,
    varU,
    varE,
    remlLogLik,
    aic,
    bic,
    beta,
    covBeta,
    satterthwaiteDf1D,
    testLinearContrast,
  };
}

// ============================================================================
// High-Level 1-Way RM REML Mixed-Effects (Handles Arbitrary Missing Cells)
// ============================================================================

export interface RemlOneWayObservation {
  y: number;
  subject: string;
  condition: string;
}

export function fitRemlOneWayRM(
  observations: readonly RemlOneWayObservation[],
  options: {
    conditionLevels?: readonly string[];
    conditionNames?: readonly string[];
    factorName?: string;
    dfMethod?: 'satterthwaite' | 'geisser_greenhouse';
    alpha?: number;
    postHoc?: PostHocSpec;
  } = {},
): RemlMixedResult {
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const dfMethod = options.dfMethod ?? 'satterthwaite';
  const factorName = options.factorName ?? 'Condition';

  const clean = observations.filter((o) => Number.isFinite(o.y));
  const levels = options.conditionLevels
    ? [...options.conditionLevels]
    : Array.from(new Set(clean.map((o) => o.condition)));
  const levelNames = levels.map((lv, i) => options.conditionNames?.[i] ?? lv);
  const K = levels.length;
  const lvMap = new Map<string, number>();
  levels.forEach((lv, i) => lvMap.set(lv, i));

  const valid = clean.filter((o) => lvMap.has(o.condition));
  const N = valid.length;

  // Cell-means parameterization X (N x K) so beta directly equals marginal means!
  const y = new Float64Array(N);
  const X = matZeros(N, K);
  const subjs: string[] = new Array(N);
  const counts = new Int32Array(K);

  for (let i = 0; i < N; i++) {
    const o = valid[i]!;
    const ci = lvMap.get(o.condition)!;
    y[i] = o.y;
    X.data[i * K + ci] = 1;
    subjs[i] = o.subject;
    counts[ci] = counts[ci]! + 1;
  }

  // Guard rank-deficient or underdetermined designs (N <= K, K < 2, or empty condition) cleanly
  if (K < 2 || N <= K || counts.some((c) => c === 0)) {
    return {
      kind: 'reml_mixed',
      design: 'one_way_rm',
      dfMethod,
      alpha,
      converged: false,
      singularBoundary: true,
      iterations: 0,
      remlLogLik: NaN,
      aic: NaN,
      bic: NaN,
      varianceComponents: [],
      fixedEffects: [
        {
          source: factorName,
          f: NaN,
          dfNum: Math.max(0, K - 1),
          dfDen: NaN,
          pValue: NaN,
          significant: false,
          stars: 'ns',
        },
      ],
      marginalMeans: levels.map((lv, j) => ({
        id: lv,
        label: levelNames[j]!,
        estimate: NaN,
        se: NaN,
        df: NaN,
        ciLower: NaN,
        ciUpper: NaN,
      })),
    };
  }

  const fit = fitRemlRandomIntercept(y, X, subjs);

  // Orthonormal Helmert omnibus contrast L ((K - 1) x K) so Satterthwaite dfDen & pValue
  // are strictly invariant to level ordering and input row permutations.
  const L = remlOrthonormalHelmert(K);
  const omnibusRaw = fit.testLinearContrast(L);
  let omnibus = omnibusRaw;
  if (dfMethod === 'geisser_greenhouse' && K >= 3) {
    // Average within-(subject, condition) replicates (if any), center by REML condition means,
    // and compute exact Geisser-Greenhouse epsilon on the orthonormal Helmert contrast SSP/covariance.
    const subjCellSum = new Map<string, Map<number, { sum: number; cnt: number }>>();
    for (let i = 0; i < N; i++) {
      const sid = subjs[i]!;
      const ci = lvMap.get(valid[i]!.condition)!;
      let cellMap = subjCellSum.get(sid);
      if (!cellMap) {
        cellMap = new Map();
        subjCellSum.set(sid, cellMap);
      }
      const prev = cellMap.get(ci);
      if (prev) {
        prev.sum += y[i]!;
        prev.cnt++;
      } else {
        cellMap.set(ci, { sum: y[i]!, cnt: 1 });
      }
    }
    const subjRes = new Map<string, Map<number, number>>();
    for (const [sid, cellMap] of subjCellSum.entries()) {
      const rMap = new Map<number, number>();
      for (const [ci, acc] of cellMap.entries()) {
        rMap.set(ci, acc.sum / acc.cnt - fit.beta[ci]!);
      }
      subjRes.set(sid, rMap);
    }
    const S = pairwiseResidualCovariance(subjRes, K);
    const C = remlOrthonormalHelmert(K);
    const epsGG = ggEpsilonFromContrastCov(S, C);
    omnibus = applyGgScaling(omnibusRaw, epsGG);
  }

  let yMean1 = 0;
  for (let i = 0; i < N; i++) yMean1 += y[i]! - y[0]!;
  yMean1 = y[0]! + yMean1 / N;
  let yVarScale1 = 0;
  for (let i = 0; i < N; i++) {
    const d = y[i]! - yMean1;
    yVarScale1 += d * d;
  }
  yVarScale1 /= Math.max(1, N - 1);

  const totalVar = fit.varU + fit.varE;
  const varianceComponents: RemlMixedResult['varianceComponents'] = [
    {
      name: 'Subject (Random Intercept)',
      variance: fit.varU,
      sd: Math.sqrt(fit.varU),
      percentOfTotal: totalVar > 0 ? (fit.varU / totalVar) * 100 : 0,
      atBoundary: fit.singularBoundary,
    },
    {
      name: 'Residual',
      variance: fit.varE,
      sd: Math.sqrt(fit.varE),
      percentOfTotal: totalVar > 0 ? (fit.varE / totalVar) * 100 : 0,
      atBoundary: fit.varE <= 0 || fit.varE <= 1e-12 * Math.max(totalVar, yVarScale1),
    },
  ];

  const marginalMeans: RemlMixedResult['marginalMeans'] = levels.map((lv, j) => {
    const est = fit.beta[j]!;
    const se = Math.sqrt(Math.max(0, fit.covBeta.data[j * K + j]!));
    const eVec = new Float64Array(K);
    eVec[j] = 1;
    const df = fit.satterthwaiteDf1D(eVec);
    const crit = tQuantile(1 - alpha / 2, df);
    return {
      id: lv,
      label: levelNames[j]!,
      estimate: est,
      se,
      df,
      ciLower: est - crit * se,
      ciUpper: est + crit * se,
    };
  });

  // Optional post-hoc contrasts using exact REML covariance & Satterthwaite df
  let postHoc: PostHocResult | undefined;
  if (options.postHoc) {
    const cov2D: number[][] = Array.from({ length: K }, (_, i) =>
      Array.from({ length: K }, (_, j) => fit.covBeta.data[i * K + j]!),
    );
    const groupStats: GroupStatsInput[] = levels.map((lv, j) => ({
      id: lv,
      name: levelNames[j]!,
      n: counts[j]!,
      mean: fit.beta[j]!,
      variance: fit.varE,
    }));
    postHoc = runPostHoc(
      groupStats,
      { ...options.postHoc, alpha: options.postHoc.alpha ?? alpha },
      {
        msError: fit.varE,
        dfError: omnibus.dfDen,
        covMatrix: cov2D,
        pairDf: (i, j) => {
          const cVec = new Float64Array(K);
          cVec[i] = 1;
          cVec[j] = -1;
          return fit.satterthwaiteDf1D(cVec);
        },
      },
    );
  }

  return {
    kind: 'reml_mixed',
    design: 'one_way_rm',
    dfMethod,
    alpha,
    converged: fit.converged,
    singularBoundary: fit.singularBoundary,
    iterations: fit.iterations,
    remlLogLik: fit.remlLogLik,
    aic: fit.aic,
    bic: fit.bic,
    varianceComponents,
    fixedEffects: [
      {
        source: factorName,
        f: omnibus.f,
        dfNum: omnibus.dfNum,
        dfDen: omnibus.dfDen,
        pValue: omnibus.pValue,
        significant: omnibus.pValue < alpha,
        stars: formatSignificanceStars(omnibus.pValue),
      },
    ],
    marginalMeans,
    postHoc,
  };
}

// ============================================================================
// High-Level 2-Way RM REML Mixed-Effects (Handles Missing Values)
// ============================================================================

export interface RemlTwoWayObservation {
  y: number;
  subject: string;
  row: string;
  col: string;
}

/**
 * Fits profiled REML mixed-effects model for 2-way RM designs with missing values:
 * - 'two_way_rm_row' / 'two_way_rm_column': random subject intercept (1 | subject)
 * - 'two_way_rm_both': compound-symmetry subject + subject:row + subject:col random effects
 *   solved via exact block-diagonal Cholesky & multi-start bounded Nelder-Mead.
 */
export function fitRemlTwoWayRM(
  observations: readonly RemlTwoWayObservation[],
  options: {
    design: Exclude<RemlMixedSpec['design'], 'one_way_rm'>;
    rowLevels?: readonly string[];
    colLevels?: readonly string[];
    rowFactorName?: string;
    colFactorName?: string;
    dfMethod?: 'satterthwaite' | 'geisser_greenhouse';
    alpha?: number;
    postHoc?: PostHocSpec;
  },
): RemlMixedResult {
  const alpha = options.alpha ?? 0.05;
  assertValidAlpha(alpha);
  const dfMethod = options.dfMethod ?? 'satterthwaite';
  const rowFactorName = options.rowFactorName ?? 'Row Factor';
  const colFactorName = options.colFactorName ?? 'Column Factor';

  const clean = observations.filter((o) => Number.isFinite(o.y));
  const rowLevels = options.rowLevels
    ? [...options.rowLevels]
    : Array.from(new Set(clean.map((o) => o.row)));
  const colLevels = options.colLevels
    ? [...options.colLevels]
    : Array.from(new Set(clean.map((o) => o.col)));

  const R = rowLevels.length;
  const C = colLevels.length;
  const P = R * C;
  const rMap = new Map<string, number>();
  const cMap = new Map<string, number>();
  rowLevels.forEach((lv, i) => rMap.set(lv, i));
  colLevels.forEach((lv, i) => cMap.set(lv, i));

  const valid = clean.filter((o) => rMap.has(o.row) && cMap.has(o.col));
  const N = valid.length;

  // Cell-means design matrix X (N x (R*C)): cell (a, b) is column a * C + b
  const y = new Float64Array(N);
  const X = matZeros(N, P);
  const subjs: string[] = new Array(N);
  const rowIdxArr = new Int32Array(N);
  const colIdxArr = new Int32Array(N);
  const cellCounts = new Int32Array(P);

  for (let i = 0; i < N; i++) {
    const o = valid[i]!;
    const a = rMap.get(o.row)!;
    const b = cMap.get(o.col)!;
    const cell = a * C + b;
    y[i] = o.y;
    X.data[i * P + cell] = 1;
    subjs[i] = o.subject;
    rowIdxArr[i] = a;
    colIdxArr[i] = b;
    cellCounts[cell] = cellCounts[cell]! + 1;
  }

  // Detect rank-deficient empty-cell or underdetermined designs instead of Cholesky-jittering zero columns
  if (R < 2 || C < 2 || N <= P || cellCounts.some((c) => c === 0)) {
    const marginalMeans: RemlMixedResult['marginalMeans'] = [];
    for (let a = 0; a < R; a++) {
      for (let b = 0; b < C; b++) {
        marginalMeans.push({
          id: `${rowLevels[a]!}::${colLevels[b]!}`,
          label: `${rowLevels[a]!} / ${colLevels[b]!}`,
          estimate: NaN,
          se: NaN,
          df: NaN,
          ciLower: NaN,
          ciUpper: NaN,
        });
      }
    }
    return {
      kind: 'reml_mixed',
      design: options.design,
      dfMethod,
      alpha,
      converged: false,
      singularBoundary: true,
      iterations: 0,
      remlLogLik: NaN,
      aic: NaN,
      bic: NaN,
      varianceComponents: [],
      fixedEffects: [
        {
          source: `${rowFactorName} × ${colFactorName}`,
          f: NaN,
          dfNum: Math.max(0, (R - 1) * (C - 1)),
          dfDen: NaN,
          pValue: NaN,
          significant: false,
          stars: 'ns',
        },
        {
          source: rowFactorName,
          f: NaN,
          dfNum: Math.max(0, R - 1),
          dfDen: NaN,
          pValue: NaN,
          significant: false,
          stars: 'ns',
        },
        {
          source: colFactorName,
          f: NaN,
          dfNum: Math.max(0, C - 1),
          dfDen: NaN,
          pValue: NaN,
          significant: false,
          stars: 'ns',
        },
      ],
      marginalMeans,
    };
  }

  // Build exact orthonormal Type III Helmert contrast matrices on cell means mu_{a, b}
  // so Satterthwaite dfDen & pValue are strictly invariant to row/column level permutation:
  const CRHelm = remlOrthonormalHelmert(R);
  const CCHelm = remlOrthonormalHelmert(C);
  const uRHelm = matFrom2D([Array.from({ length: R }, () => 1 / Math.sqrt(R))]);
  const uCHelm = matFrom2D([Array.from({ length: C }, () => 1 / Math.sqrt(C))]);
  const LRow = remlKronecker(CRHelm, uCHelm);
  const LCol = remlKronecker(uRHelm, CCHelm);
  const LInt = remlKronecker(CRHelm, CCHelm);

  let yMean2 = 0;
  for (let i = 0; i < N; i++) yMean2 += y[i]! - y[0]!;
  yMean2 = y[0]! + yMean2 / N;
  let ySsTotal2 = 0;
  for (let i = 0; i < N; i++) {
    const d = y[i]! - yMean2;
    ySsTotal2 += d * d;
  }
  const yVarScale2 = ySsTotal2 / Math.max(1, N - 1);

  if (options.design !== 'two_way_rm_both') {
    // 1 between-subject factor x 1 within-subject factor -> random subject intercept
    const fit = fitRemlRandomIntercept(y, X, subjs);
    let testRow = fit.testLinearContrast(LRow);
    let testCol = fit.testLinearContrast(LCol);
    let testInt = fit.testLinearContrast(LInt);

    if (dfMethod === 'geisser_greenhouse') {
      const withinIsRow = options.design === 'two_way_rm_row';
      const withinDim = withinIsRow ? R : C;
      if (withinDim >= 3) {
        const subjCellSum = new Map<string, Map<number, { sum: number; cnt: number }>>();
        for (let i = 0; i < N; i++) {
          const sid = subjs[i]!;
          const a = rowIdxArr[i]!;
          const b = colIdxArr[i]!;
          const wIdx = withinIsRow ? a : b;
          const resid = y[i]! - fit.beta[a * C + b]!;
          let wMap = subjCellSum.get(sid);
          if (!wMap) {
            wMap = new Map();
            subjCellSum.set(sid, wMap);
          }
          const prev = wMap.get(wIdx);
          if (prev) {
            prev.sum += resid;
            prev.cnt++;
          } else {
            wMap.set(wIdx, { sum: resid, cnt: 1 });
          }
        }
        const subjRes = new Map<string, Map<number, number>>();
        for (const [sid, wMap] of subjCellSum.entries()) {
          const rMap = new Map<number, number>();
          for (const [wIdx, acc] of wMap.entries()) {
            rMap.set(wIdx, acc.sum / acc.cnt);
          }
          subjRes.set(sid, rMap);
        }
        const S = pairwiseResidualCovariance(subjRes, withinDim);
        const H = remlOrthonormalHelmert(withinDim);
        const epsGG = ggEpsilonFromContrastCov(S, H);
        testInt = applyGgScaling(testInt, epsGG);
        if (withinIsRow) {
          testRow = applyGgScaling(testRow, epsGG);
        } else {
          testCol = applyGgScaling(testCol, epsGG);
        }
      }
    }

    const totalVar = fit.varU + fit.varE;
    const varianceComponents: RemlMixedResult['varianceComponents'] = [
      {
        name: 'Subject (Random Intercept)',
        variance: fit.varU,
        sd: Math.sqrt(fit.varU),
        percentOfTotal: totalVar > 0 ? (fit.varU / totalVar) * 100 : 0,
        atBoundary: fit.singularBoundary,
      },
      {
        name: 'Residual',
        variance: fit.varE,
        sd: Math.sqrt(fit.varE),
        percentOfTotal: totalVar > 0 ? (fit.varE / totalVar) * 100 : 0,
        atBoundary: fit.varE <= 0 || fit.varE <= 1e-12 * Math.max(totalVar, yVarScale2),
      },
    ];

    const marginalMeans = buildTwoWayMarginalMeans(
      rowLevels,
      colLevels,
      fit.beta,
      fit.covBeta,
      fit.satterthwaiteDf1D,
      alpha,
    );

    const postHoc = buildTwoWayRemlPostHoc(
      rowLevels,
      colLevels,
      cellCounts,
      fit.beta,
      fit.covBeta,
      fit.varE,
      testInt.dfDen,
      fit.satterthwaiteDf1D,
      options.postHoc,
      alpha,
    );

    return {
      kind: 'reml_mixed',
      design: options.design,
      dfMethod,
      alpha,
      converged: fit.converged,
      singularBoundary: fit.singularBoundary,
      iterations: fit.iterations,
      remlLogLik: fit.remlLogLik,
      aic: fit.aic,
      bic: fit.bic,
      varianceComponents,
      fixedEffects: [
        {
          source: `${rowFactorName} × ${colFactorName}`,
          f: testInt.f,
          dfNum: testInt.dfNum,
          dfDen: testInt.dfDen,
          pValue: testInt.pValue,
          significant: testInt.pValue < alpha,
          stars: formatSignificanceStars(testInt.pValue),
        },
        {
          source: rowFactorName,
          f: testRow.f,
          dfNum: testRow.dfNum,
          dfDen: testRow.dfDen,
          pValue: testRow.pValue,
          significant: testRow.pValue < alpha,
          stars: formatSignificanceStars(testRow.pValue),
        },
        {
          source: colFactorName,
          f: testCol.f,
          dfNum: testCol.dfNum,
          dfDen: testCol.dfDen,
          pValue: testCol.pValue,
          significant: testCol.pValue < alpha,
          stars: formatSignificanceStars(testCol.pValue),
        },
      ],
      marginalMeans,
      postHoc,
    };
  }

  // =========================================================================
  // Doubly RM 2-Way REML ('two_way_rm_both'):
  // V_i(th_S, th_SR, th_SC) = I + th_S * 11^T + th_SR * Z_R Z_R^T + th_SC * Z_C Z_C^T
  // =========================================================================
  const subjMap = new Map<string, number[]>();
  for (let i = 0; i < N; i++) {
    const sid = subjs[i]!;
    let list = subjMap.get(sid);
    if (!list) {
      list = [];
      subjMap.set(sid, list);
    }
    list.push(i);
  }
  // Center y for multi-component 2-way RM REML to avoid high-offset / constant-data drift
  const y0Multi = y[0]!;
  let allEqMulti = true;
  for (let i = 1; i < N; i++) {
    if (y[i] !== y0Multi) {
      allEqMulti = false;
      break;
    }
  }
  const yShiftMulti = allEqMulti ? y0Multi : yMean2;
  const yWorkMulti = new Float64Array(N);
  for (let i = 0; i < N; i++) yWorkMulti[i] = y[i]! - yShiftMulti;

  const subjBlocks = Array.from(subjMap.values()).map((idxs) => {
    const m = idxs.length;
    const Xi = matZeros(m, P);
    const yi = new Float64Array(m);
    const sameRow = matZeros(m, m);
    const sameCol = matZeros(m, m);
    for (let u = 0; u < m; u++) {
      const idxU = idxs[u]!;
      yi[u] = yWorkMulti[idxU]!;
      for (let j = 0; j < P; j++) Xi.data[u * P + j] = X.data[idxU * P + j]!;
      for (let v = 0; v < m; v++) {
        const idxV = idxs[v]!;
        if (rowIdxArr[idxU] === rowIdxArr[idxV]) sameRow.data[u * m + v] = 1;
        if (colIdxArr[idxU] === colIdxArr[idxV]) sameCol.data[u * m + v] = 1;
      }
    }
    return { m, Xi, yi, sameRow, sameCol };
  });

  const evalMulti = (theta: ArrayLike<number>) => {
    const thS = Math.max(0, theta[0]!);
    const thSR = Math.max(0, theta[1]!);
    const thSC = Math.max(0, theta[2]!);

    const XtViX = matZeros(P, P);
    const XtViy = new Float64Array(P);
    let logDetV = 0;
    const ViL: Matrix[] = new Array(subjBlocks.length);

    for (let b = 0; b < subjBlocks.length; b++) {
      const blk = subjBlocks[b]!;
      const m = blk.m;
      const Vi = matZeros(m, m);
      for (let u = 0; u < m; u++) {
        for (let v = 0; v < m; v++) {
          const idx = u * m + v;
          Vi.data[idx] =
            (u === v ? 1 : 0) +
            thS +
            thSR * blk.sameRow.data[idx]! +
            thSC * blk.sameCol.data[idx]!;
        }
      }
      const ch = choleskyWithJitter(Vi);
      if (!ch) return { nll: 1e30, beta: new Float64Array(P), sigma2E: NaN, rtr: NaN, C: matZeros(P, P), valid: false };
      ViL[b] = ch.L;
      logDetV += choleskyLogDet(ch.L);

      const ViInv = choleskyInverse(ch.L);
      const ViXi = matMul(ViInv, blk.Xi);
      const blkXtViX = matMulAtB(blk.Xi, ViXi);
      const ViYi = matVecMul(ViInv, blk.yi);
      const blkXtViy = matMulAtB(blk.Xi, { rows: m, cols: 1, data: ViYi });

      for (let k = 0; k < P * P; k++) XtViX.data[k] = XtViX.data[k]! + blkXtViX.data[k]!;
      for (let j = 0; j < P; j++) XtViy[j] = XtViy[j]! + blkXtViy.data[j]!;
    }

    const cholX = choleskyWithJitter(XtViX);
    if (!cholX || cholX.wasSingular) {
      return { nll: 1e30, beta: new Float64Array(P), sigma2E: NaN, rtr: NaN, C: matZeros(P, P), valid: false };
    }
    const beta = choleskySolve(cholX.L, XtViy);
    const logDetX = choleskyLogDet(cholX.L);

    let rtr = 0;
    for (let b = 0; b < subjBlocks.length; b++) {
      const blk = subjBlocks[b]!;
      const pred = matVecMul(blk.Xi, beta);
      const res = new Float64Array(blk.m);
      for (let u = 0; u < blk.m; u++) res[u] = blk.yi[u]! - pred[u]!;
      const sol = choleskySolve(ViL[b]!, res);
      for (let u = 0; u < blk.m; u++) rtr += res[u]! * sol[u]!;
    }

    const df = N - P;
    const sigma2E = Math.max(1e-300, rtr / df);
    const nll = 0.5 * (df * LN_2PI + logDetV + logDetX + df * Math.log(sigma2E) + df);
    return { nll, beta, sigma2E, rtr, C: choleskyInverse(cholX.L), valid: Number.isFinite(nll) };
  };

  // Multi-start bounded Nelder-Mead in log1p(theta) space
  const starts = [
    [0, 0, 0],
    [0.5, 0.2, 0.2],
    [1.5, 0.5, 0.5],
    [0.1, 1.0, 0.1],
    [0.1, 0.1, 1.0],
  ];
  let bestU: Float64Array = Float64Array.from([0, 0, 0]);
  let bestFx = evalMulti([0, 0, 0]).nll;
  let bestConverged = true;
  let totalIters = 0;

  for (const s of starts) {
    const res = nelderMead(
      (u) => evalMulti([Math.expm1(u[0]!), Math.expm1(u[1]!), Math.expm1(u[2]!)]).nll,
      s,
      {
        lower: [0, 0, 0],
        upper: [32, 32, 32],
        tol: 1e-9,
        maxIter: 600,
      },
    );
    totalIters += res.iterations;
    if (res.fx < bestFx) {
      bestFx = res.fx;
      bestU = res.x;
      bestConverged = res.converged;
    }
  }

  const bestTh = [
    Math.expm1(bestU[0]!),
    Math.expm1(bestU[1]!),
    Math.expm1(bestU[2]!),
  ];
  const thetaEff: [number, number, number] = [
    bestTh[0]! < 1e-7 ? 0 : bestTh[0]!,
    bestTh[1]! < 1e-7 ? 0 : bestTh[1]!,
    bestTh[2]! < 1e-7 ? 0 : bestTh[2]!,
  ];
  const evalAtEff = evalMulti(thetaEff);
  const finalMulti = evalAtEff.valid ? evalAtEff : evalMulti(bestTh);
  const zeroResMulti =
    ySsTotal2 === 0 || (Number.isFinite(finalMulti.rtr) && finalMulti.rtr <= 1e-24 * ySsTotal2);
  const varE = zeroResMulti ? 0 : finalMulti.sigma2E;
  const varS = zeroResMulti ? 0 : thetaEff[0] * varE;
  const varSR = zeroResMulti ? 0 : thetaEff[1] * varE;
  const varSC = zeroResMulti ? 0 : thetaEff[2] * varE;
  const singularBoundary = varS === 0 || varSR === 0 || varSC === 0;
  const betaMultiCentered = finalMulti.beta;
  const betaMulti = new Float64Array(P);
  for (let j = 0; j < P; j++) betaMulti[j] = betaMultiCentered[j]! + yShiftMulti;

  const Cmat = finalMulti.C; // (X^T V^{-1} X)^{-1}
  const covBeta = matZeros(P, P);
  for (let i = 0; i < covBeta.data.length; i++) {
    covBeta.data[i] = Cmat.data[i]! * varE;
  }

  // =========================================================================
  // Exact Analytical 4-VC Expected REML Fisher Information & Fai-Cornelius (1996)
  // Satterthwaite Denominator Degrees of Freedom (matching lmerTest / pbkrtest / SAS)
  // Basis matrices per subject block: G0 = 11^T, G1 = sameRow, G2 = sameCol, G3 = I
  // =========================================================================
  const fisherBlocks = subjBlocks.map((blk) => {
    const m = blk.m;
    const G0 = matZeros(m, m);
    const G3 = matZeros(m, m);
    const Vi = matZeros(m, m);
    for (let u = 0; u < m; u++) {
      for (let v = 0; v < m; v++) {
        const idx = u * m + v;
        G0.data[idx] = 1;
        if (u === v) G3.data[idx] = 1;
        Vi.data[idx] =
          (u === v ? 1 : 0) +
          thetaEff[0] +
          thetaEff[1] * blk.sameRow.data[idx]! +
          thetaEff[2] * blk.sameCol.data[idx]!;
      }
    }
    const ch = choleskyWithJitter(Vi);
    const ViInv = ch ? choleskyInverse(ch.L) : matZeros(m, m);
    const Wi = matMul(ViInv, blk.Xi);
    const Gs: [Matrix, Matrix, Matrix, Matrix] = [G0, blk.sameRow, blk.sameCol, G3];
    const Ts: [Matrix, Matrix, Matrix, Matrix] = [
      matMul(ViInv, G0),
      matMul(ViInv, blk.sameRow),
      matMul(ViInv, blk.sameCol),
      ViInv,
    ];
    return { Wi, Gs, Ts };
  });

  // Precompute M_a = sum_b W_b^T G_{a,b} W_b, CM_a = C * M_a, dC_a = C * M_a * C
  const Ms: Matrix[] = [matZeros(P, P), matZeros(P, P), matZeros(P, P), matZeros(P, P)];
  for (const blk of fisherBlocks) {
    for (let a = 0; a < 4; a++) {
      const GaW = matMul(blk.Gs[a]!, blk.Wi);
      const MaBlk = matMulAtB(blk.Wi, GaW);
      const Ma = Ms[a]!;
      for (let k = 0; k < P * P; k++) Ma.data[k] = Ma.data[k]! + MaBlk.data[k]!;
    }
  }
  const CMs = Ms.map((M) => matMul(Cmat, M));
  const dCsAll = CMs.map((CM) => matMul(CM, Cmat));

  // Full 4x4 expected REML Fisher information I_{ac} = 0.5 * tr(P G_a P G_c)
  const I4 = matZeros(4, 4);
  for (let a = 0; a < 4; a++) {
    for (let c = a; c < 4; c++) {
      let trTT = 0;
      const Qac = matZeros(P, P);
      for (const blk of fisherBlocks) {
        trTT += traceMatProduct(blk.Ts[a]!, blk.Ts[c]!);
        const GaW = matMul(blk.Gs[a]!, blk.Wi);
        const TcW = matMul(blk.Ts[c]!, blk.Wi);
        const Qblk = matMulAtB(GaW, TcW);
        for (let k = 0; k < P * P; k++) Qac.data[k] = Qac.data[k]! + Qblk.data[k]!;
      }
      const val =
        0.5 * (trTT - 2 * traceMatProduct(Cmat, Qac) + traceMatProduct(CMs[a]!, CMs[c]!));
      I4.data[a * 4 + c] = val;
      I4.data[c * 4 + a] = val;
    }
  }

  // Invert full 4x4 Fisher Info; if singular (e.g. unidentifiable VC in tiny design),
  // fall back to active (non-boundary) VCs or eigendecomposition pseudoinverse.
  let activeVcIndices: number[] = [0, 1, 2, 3];
  let fisherInv: Matrix | null = null;
  const chI4 = cholesky(I4);
  if (chI4) {
    fisherInv = choleskyInverse(chI4);
  } else {
    const activeOnly = [0, 1, 2].filter((idx) => thetaEff[idx]! > 0).concat([3]);
    const dAct = activeOnly.length;
    const IAct = matZeros(dAct, dAct);
    for (let i = 0; i < dAct; i++) {
      for (let j = 0; j < dAct; j++) {
        IAct.data[i * dAct + j] = I4.data[activeOnly[i]! * 4 + activeOnly[j]!]!;
      }
    }
    const chAct = cholesky(IAct);
    if (chAct) {
      activeVcIndices = activeOnly;
      fisherInv = choleskyInverse(chAct);
    } else {
      // Spectral pseudoinverse of I4 retaining strictly positive eigenvalues
      const eigI = symmetricEigen(I4);
      const maxLam = Math.max(0, eigI.eigenvalues[0]!);
      if (maxLam > 0) {
        const pinv = matZeros(4, 4);
        const tol = 1e-12 * maxLam;
        for (let k = 0; k < 4; k++) {
          const lam = eigI.eigenvalues[k]!;
          if (lam <= tol) continue;
          const invLam = 1 / lam;
          for (let i = 0; i < 4; i++) {
            const vi = eigI.eigenvectors.data[i * 4 + k]!;
            for (let j = 0; j < 4; j++) {
              pinv.data[i * 4 + j] =
                pinv.data[i * 4 + j]! + invLam * vi * eigI.eigenvectors.data[j * 4 + k]!;
            }
          }
        }
        activeVcIndices = [0, 1, 2, 3];
        fisherInv = pinv;
      }
    }
  }

  const quadFormMulti = (M: Matrix, v: ArrayLike<number>): number => {
    let s = 0;
    for (let i = 0; i < P; i++) {
      const vi = v[i]!;
      if (vi === 0) continue;
      let rowSum = 0;
      const off = i * P;
      for (let j = 0; j < P; j++) rowSum += M.data[off + j]! * v[j]!;
      s += vi * rowSum;
    }
    return s;
  };

  const satterthwaiteDf1DMulti = (contrast: ArrayLike<number>): number => {
    const vScaled = quadFormMulti(Cmat, contrast);
    if (vScaled <= 0 || !fisherInv) return Math.max(1, N - P);
    const d = activeVcIndices.length;
    const g = new Float64Array(d);
    for (let ia = 0; ia < d; ia++) {
      g[ia] = quadFormMulti(dCsAll[activeVcIndices[ia]!]!, contrast);
    }
    let denom = 0;
    for (let ia = 0; ia < d; ia++) {
      for (let ic = 0; ic < d; ic++) {
        denom += g[ia]! * fisherInv.data[ia * d + ic]! * g[ic]!;
      }
    }
    if (denom <= 0 || !Number.isFinite(denom)) return Math.max(1, N - P);
    const nu = (2 * vScaled * vScaled) / denom;
    return Math.max(1, Math.min(N - P, nu));
  };

  const testLinearContrastMulti = (
    Lraw: Matrix,
  ): { f: number; dfNum: number; dfDen: number; pValue: number } => {
    const L = orthonormalizeRows(Lraw);
    const q = L.rows;
    if (q === 0) return { f: NaN, dfNum: 0, dfDen: Math.max(1, N - P), pValue: NaN };

    const Lb = matVecMul(L, betaMultiCentered);
    let lbNormSq = 0;
    for (let i = 0; i < q; i++) lbNormSq += Lb[i]! * Lb[i]!;
    const effectZero = lbNormSq <= 1e-24 * ySsTotal2;
    const LCL = matMulABt(matMul(L, covBeta), L);

    if (q === 1) {
      const v = LCL.data[0]!;
      const f = effectZero ? 0 : v > 0 ? (Lb[0]! * Lb[0]!) / v : Infinity;
      const cVec = new Float64Array(P);
      for (let j = 0; j < P; j++) cVec[j] = L.data[j]!;
      const dfDen = satterthwaiteDf1DMulti(cVec);
      const pValue = Number.isFinite(f) ? fSf(f, 1, dfDen) : f === Infinity ? 0 : 1;
      return { f, dfNum: 1, dfDen, pValue };
    }

    let f: number;
    if (effectZero) {
      f = 0;
    } else if (zeroResMulti) {
      f = Infinity;
    } else {
      const ch = choleskyWithJitter(LCL);
      if (ch) {
        const sol = choleskySolve(ch.L, Lb);
        let qf = 0;
        for (let i = 0; i < q; i++) qf += Lb[i]! * sol[i]!;
        f = Math.max(0, qf / q);
      } else {
        const invLCL = invertMatrix(LCL);
        const sol = matVecMul(invLCL, Lb);
        let qf = 0;
        for (let i = 0; i < q; i++) qf += Lb[i]! * sol[i]!;
        f = Math.max(0, qf / q);
      }
    }

    // Fai-Cornelius (1996) eigendecomposition of L * Cov(beta) * L^T
    const LCLForEig = zeroResMulti ? matMulABt(matMul(L, Cmat), L) : LCL;
    const eig = symmetricEigen(LCLForEig);
    const PtL = matMulAtB(eig.eigenvectors, L);
    let Esum = 0;
    let validModes = 0;
    let nuSum = 0;
    for (let m = 0; m < q; m++) {
      const lm = new Float64Array(P);
      for (let j = 0; j < P; j++) lm[j] = PtL.data[m * P + j]!;
      const nu = satterthwaiteDf1DMulti(lm);
      nuSum += nu;
      if (nu > 2) {
        Esum += nu / (nu - 2);
        validModes++;
      }
    }
    const rawDfDen = validModes === q && Esum > q ? (2 * Esum) / (Esum - q) : nuSum / q;
    const dfDen = Math.max(1, Math.min(N - P, rawDfDen));
    const pValue = Number.isFinite(f) ? fSf(f, q, dfDen) : f === Infinity ? 0 : 1;
    return { f, dfNum: q, dfDen, pValue };
  };

  let testRow = testLinearContrastMulti(LRow);
  let testCol = testLinearContrastMulti(LCol);
  let testInt = testLinearContrastMulti(LInt);

  if (dfMethod === 'geisser_greenhouse') {
    const subjCellSum = new Map<string, Map<number, { sum: number; cnt: number }>>();
    for (let i = 0; i < N; i++) {
      const sid = subjs[i]!;
      const cell = rowIdxArr[i]! * C + colIdxArr[i]!;
      const resid = y[i]! - betaMulti[cell]!;
      let cMapSub = subjCellSum.get(sid);
      if (!cMapSub) {
        cMapSub = new Map();
        subjCellSum.set(sid, cMapSub);
      }
      const prev = cMapSub.get(cell);
      if (prev) {
        prev.sum += resid;
        prev.cnt++;
      } else {
        cMapSub.set(cell, { sum: resid, cnt: 1 });
      }
    }
    const subjRes = new Map<string, Map<number, number>>();
    for (const [sid, cMapSub] of subjCellSum.entries()) {
      const rMapSub = new Map<number, number>();
      for (const [cell, acc] of cMapSub.entries()) {
        rMapSub.set(cell, acc.sum / acc.cnt);
      }
      subjRes.set(sid, rMapSub);
    }
    const S = pairwiseResidualCovariance(subjRes, P);
    const CR = remlOrthonormalHelmert(R);
    const CC = remlOrthonormalHelmert(C);
    const uR = matFrom2D([Array.from({ length: R }, () => 1 / Math.sqrt(R))]);
    const uC = matFrom2D([Array.from({ length: C }, () => 1 / Math.sqrt(C))]);

    const epsRow = ggEpsilonFromContrastCov(S, remlKronecker(CR, uC));
    const epsCol = ggEpsilonFromContrastCov(S, remlKronecker(uR, CC));
    const epsInt = ggEpsilonFromContrastCov(S, remlKronecker(CR, CC));

    testRow = applyGgScaling(testRow, epsRow);
    testCol = applyGgScaling(testCol, epsCol);
    testInt = applyGgScaling(testInt, epsInt);
  }

  const totalVar = varS + varSR + varSC + varE;
  const varianceComponents: RemlMixedResult['varianceComponents'] = [
    {
      name: 'Subject',
      variance: varS,
      sd: Math.sqrt(varS),
      percentOfTotal: totalVar > 0 ? (varS / totalVar) * 100 : 0,
      atBoundary: varS === 0,
    },
    {
      name: `Subject × ${rowFactorName}`,
      variance: varSR,
      sd: Math.sqrt(varSR),
      percentOfTotal: totalVar > 0 ? (varSR / totalVar) * 100 : 0,
      atBoundary: varSR === 0,
    },
    {
      name: `Subject × ${colFactorName}`,
      variance: varSC,
      sd: Math.sqrt(varSC),
      percentOfTotal: totalVar > 0 ? (varSC / totalVar) * 100 : 0,
      atBoundary: varSC === 0,
    },
    {
      name: 'Residual',
      variance: varE,
      sd: Math.sqrt(varE),
      percentOfTotal: totalVar > 0 ? (varE / totalVar) * 100 : 0,
      atBoundary: varE <= 0 || varE <= 1e-12 * Math.max(totalVar, yVarScale2),
    },
  ];

  const marginalMeans = buildTwoWayMarginalMeans(
    rowLevels,
    colLevels,
    betaMulti,
    covBeta,
    satterthwaiteDf1DMulti,
    alpha,
  );
  const postHoc = buildTwoWayRemlPostHoc(
    rowLevels,
    colLevels,
    cellCounts,
    betaMulti,
    covBeta,
    varE,
    testInt.dfDen,
    satterthwaiteDf1DMulti,
    options.postHoc,
    alpha,
  );

  const remlLogLik = -finalMulti.nll;
  const kParams = P + 4;
  return {
    kind: 'reml_mixed',
    design: 'two_way_rm_both',
    dfMethod,
    alpha,
    converged: finalMulti.valid && bestConverged,
    singularBoundary,
    iterations: totalIters,
    remlLogLik,
    aic: -2 * remlLogLik + 2 * kParams,
    bic: -2 * remlLogLik + Math.log(Math.max(1, N - P)) * kParams,
    varianceComponents,
    fixedEffects: [
      {
        source: `${rowFactorName} × ${colFactorName}`,
        f: testInt.f,
        dfNum: testInt.dfNum,
        dfDen: testInt.dfDen,
        pValue: testInt.pValue,
        significant: testInt.pValue < alpha,
        stars: formatSignificanceStars(testInt.pValue),
      },
      {
        source: rowFactorName,
        f: testRow.f,
        dfNum: testRow.dfNum,
        dfDen: testRow.dfDen,
        pValue: testRow.pValue,
        significant: testRow.pValue < alpha,
        stars: formatSignificanceStars(testRow.pValue),
      },
      {
        source: colFactorName,
        f: testCol.f,
        dfNum: testCol.dfNum,
        dfDen: testCol.dfDen,
        pValue: testCol.pValue,
        significant: testCol.pValue < alpha,
        stars: formatSignificanceStars(testCol.pValue),
      },
    ],
    marginalMeans,
    postHoc,
  };
}

function buildTwoWayMarginalMeans(
  rowLevels: readonly string[],
  colLevels: readonly string[],
  beta: Float64Array,
  covBeta: Matrix,
  dfFn: (contrast: ArrayLike<number>) => number,
  alpha: number,
): RemlMixedResult['marginalMeans'] {
  const R = rowLevels.length;
  const C = colLevels.length;
  const P = R * C;
  const out: RemlMixedResult['marginalMeans'] = [];
  for (let a = 0; a < R; a++) {
    for (let b = 0; b < C; b++) {
      const idx = a * C + b;
      const est = beta[idx]!;
      const se = Math.sqrt(Math.max(0, covBeta.data[idx * P + idx]!));
      const e = new Float64Array(P);
      e[idx] = 1;
      const df = dfFn(e);
      const crit = tQuantile(1 - alpha / 2, df);
      out.push({
        id: `${rowLevels[a]!}::${colLevels[b]!}`,
        label: `${rowLevels[a]!} / ${colLevels[b]!}`,
        estimate: est,
        se,
        df,
        ciLower: est - crit * se,
        ciUpper: est + crit * se,
      });
    }
  }
  return out;
}

function buildTwoWayRemlPostHoc(
  rowLevels: readonly string[],
  colLevels: readonly string[],
  cellCounts: Int32Array,
  beta: Float64Array,
  covBeta: Matrix,
  varE: number,
  dfError: number,
  dfFn: (contrast: ArrayLike<number>) => number,
  spec: PostHocSpec | undefined,
  alpha: number,
): PostHocResult | undefined {
  if (!spec) return undefined;
  const R = rowLevels.length;
  const C = colLevels.length;
  const P = R * C;
  const family = spec.family ?? 'within_rows';
  const effAlpha = spec.alpha ?? alpha;

  if (family === 'within_rows') {
    const comps = [];
    for (let a = 0; a < R; a++) {
      const stats: GroupStatsInput[] = colLevels.map((colLv, b) => ({
        id: colLv,
        name: colLv,
        n: cellCounts[a * C + b]!,
        mean: beta[a * C + b]!,
        variance: varE,
      }));
      const populatedIds = new Set(stats.filter((s) => s.n > 0).map((s) => s.id));
      if (populatedIds.size < 2) continue;
      const hasSelectedPairs =
        spec.selectedPairs !== undefined && spec.selectedPairs.length > 0;
      const sliceSelectedPairs = hasSelectedPairs
        ? spec.selectedPairs!.filter(([gA, gB]) => populatedIds.has(gA) && populatedIds.has(gB))
        : undefined;
      if (hasSelectedPairs && (!sliceSelectedPairs || sliceSelectedPairs.length === 0)) {
        continue;
      }
      const useVsControl =
        !hasSelectedPairs && (spec.method === 'dunnett' || Boolean(spec.controlGroupId));
      if (useVsControl && spec.controlGroupId && !populatedIds.has(spec.controlGroupId)) {
        continue;
      }
      const subFamily = hasSelectedPairs
        ? ('selected_pairs' as const)
        : useVsControl
          ? ('vs_control' as const)
          : ('all_pairs' as const);
      const covSlice: number[][] = Array.from({ length: C }, (_, i) =>
        Array.from({ length: C }, (_, j) => covBeta.data[(a * C + i) * P + (a * C + j)]!),
      );
      const res = runPostHoc(
        stats,
        {
          ...spec,
          family: subFamily,
          ...(sliceSelectedPairs ? { selectedPairs: sliceSelectedPairs } : {}),
          alpha: effAlpha,
        },
        {
          msError: varE,
          dfError,
          sliceLabel: rowLevels[a]!,
          covMatrix: covSlice,
          pairDf: (i, j) => {
            const c = new Float64Array(P);
            c[a * C + i] = 1;
            c[a * C + j] = -1;
            return dfFn(c);
          },
        },
      );
      comps.push(...res.comparisons);
    }
    return { method: spec.method, family: 'within_rows', alpha: effAlpha, comparisons: comps };
  }

  if (family === 'within_columns') {
    const comps = [];
    for (let b = 0; b < C; b++) {
      const stats: GroupStatsInput[] = rowLevels.map((rowLv, a) => ({
        id: rowLv,
        name: rowLv,
        n: cellCounts[a * C + b]!,
        mean: beta[a * C + b]!,
        variance: varE,
      }));
      const populatedIds = new Set(stats.filter((s) => s.n > 0).map((s) => s.id));
      if (populatedIds.size < 2) continue;
      const hasSelectedPairs =
        spec.selectedPairs !== undefined && spec.selectedPairs.length > 0;
      const sliceSelectedPairs = hasSelectedPairs
        ? spec.selectedPairs!.filter(([gA, gB]) => populatedIds.has(gA) && populatedIds.has(gB))
        : undefined;
      if (hasSelectedPairs && (!sliceSelectedPairs || sliceSelectedPairs.length === 0)) {
        continue;
      }
      const useVsControl =
        !hasSelectedPairs && (spec.method === 'dunnett' || Boolean(spec.controlGroupId));
      if (useVsControl && spec.controlGroupId && !populatedIds.has(spec.controlGroupId)) {
        continue;
      }
      const subFamily = hasSelectedPairs
        ? ('selected_pairs' as const)
        : useVsControl
          ? ('vs_control' as const)
          : ('all_pairs' as const);
      const covSlice: number[][] = Array.from({ length: R }, (_, i) =>
        Array.from({ length: R }, (_, j) => covBeta.data[(i * C + b) * P + (j * C + b)]!),
      );
      const res = runPostHoc(
        stats,
        {
          ...spec,
          family: subFamily,
          ...(sliceSelectedPairs ? { selectedPairs: sliceSelectedPairs } : {}),
          alpha: effAlpha,
        },
        {
          msError: varE,
          dfError,
          sliceLabel: colLevels[b]!,
          covMatrix: covSlice,
          pairDf: (i, j) => {
            const c = new Float64Array(P);
            c[i * C + b] = 1;
            c[j * C + b] = -1;
            return dfFn(c);
          },
        },
      );
      comps.push(...res.comparisons);
    }
    return { method: spec.method, family: 'within_columns', alpha: effAlpha, comparisons: comps };
  }

  const allStats: GroupStatsInput[] = [];
  for (let a = 0; a < R; a++) {
    for (let b = 0; b < C; b++) {
      allStats.push({
        id: `${rowLevels[a]!}::${colLevels[b]!}`,
        name: `${rowLevels[a]!} / ${colLevels[b]!}`,
        n: cellCounts[a * C + b]!,
        mean: beta[a * C + b]!,
        variance: varE,
      });
    }
  }
  const cov2D: number[][] = Array.from({ length: P }, (_, i) =>
    Array.from({ length: P }, (_, j) => covBeta.data[i * P + j]!),
  );
  return runPostHoc(
    allStats,
    { ...spec, alpha: effAlpha },
    {
      msError: varE,
      dfError,
      covMatrix: cov2D,
      pairDf: (i, j) => {
        const c = new Float64Array(P);
        c[i] = 1;
        c[j] = -1;
        return dfFn(c);
      },
    },
  );
}
