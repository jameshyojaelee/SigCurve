/**
 * Pure-TypeScript linear algebra primitives backed by Float64Array:
 * - Cholesky LL^T (with escalating jitter fallback, solve, logDet, inverse)
 * - Householder QR (unpivoted and column-pivoted, rank-deficient least squares)
 * - Symmetric Jacobi eigensolver
 * - QR-accelerated One-Sided Hestenes-Jacobi SVD & Moore-Penrose pseudoinverse
 * - LU linear system solver & Nelder-Mead simplex optimizer
 *
 * Zero DOM / zero Node-only imports.
 */

import { EPS } from './special.js';

export interface Matrix {
  readonly rows: number;
  readonly cols: number;
  readonly data: Float64Array;
}

export function matZeros(rows: number, cols: number): Matrix {
  return { rows, cols, data: new Float64Array(rows * cols) };
}

export function matIdentity(n: number): Matrix {
  const data = new Float64Array(n * n);
  for (let i = 0; i < n; i++) data[i * n + i] = 1;
  return { rows: n, cols: n, data };
}

export function matClone(a: Matrix): Matrix {
  return { rows: a.rows, cols: a.cols, data: new Float64Array(a.data) };
}

export function matFrom2D(arr: readonly (readonly number[])[]): Matrix {
  const rows = arr.length;
  const cols = rows > 0 ? arr[0]!.length : 0;
  const data = new Float64Array(rows * cols);
  for (let i = 0; i < rows; i++) {
    const row = arr[i]!;
    const offset = i * cols;
    for (let j = 0; j < cols; j++) {
      data[offset + j] = row[j]!;
    }
  }
  return { rows, cols, data };
}

export function matTo2D(a: Matrix): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < a.rows; i++) {
    const row: number[] = new Array(a.cols);
    const offset = i * a.cols;
    for (let j = 0; j < a.cols; j++) {
      row[j] = a.data[offset + j]!;
    }
    out.push(row);
  }
  return out;
}

export function matGet(a: Matrix, r: number, c: number): number {
  return a.data[r * a.cols + c]!;
}

export function matSet(a: Matrix, r: number, c: number, val: number): void {
  a.data[r * a.cols + c] = val;
}

export function matTranspose(a: Matrix): Matrix {
  const out = new Float64Array(a.rows * a.cols);
  for (let i = 0; i < a.rows; i++) {
    const rowOff = i * a.cols;
    for (let j = 0; j < a.cols; j++) {
      out[j * a.rows + i] = a.data[rowOff + j]!;
    }
  }
  return { rows: a.cols, cols: a.rows, data: out };
}

export function matMul(a: Matrix, b: Matrix): Matrix {
  if (a.cols !== b.rows) {
    throw new Error(`matMul dimension mismatch: (${a.rows}x${a.cols}) * (${b.rows}x${b.cols})`);
  }
  const m = a.rows;
  const k = a.cols;
  const n = b.cols;
  const out = new Float64Array(m * n);
  const ad = a.data;
  const bd = b.data;
  for (let i = 0; i < m; i++) {
    const iOff = i * n;
    const aiOff = i * k;
    for (let p = 0; p < k; p++) {
      const aip = ad[aiOff + p]!;
      if (aip === 0) continue;
      const bpOff = p * n;
      for (let j = 0; j < n; j++) {
        out[iOff + j] = out[iOff + j]! + aip * bd[bpOff + j]!;
      }
    }
  }
  return { rows: m, cols: n, data: out };
}

/** Computes A^T * B without forming A^T explicitly. */
export function matMulAtB(a: Matrix, b: Matrix): Matrix {
  if (a.rows !== b.rows) {
    throw new Error(`matMulAtB dimension mismatch: (${a.rows}x${a.cols})^T * (${b.rows}x${b.cols})`);
  }
  const k = a.rows;
  const m = a.cols;
  const n = b.cols;
  const out = new Float64Array(m * n);
  const ad = a.data;
  const bd = b.data;
  for (let p = 0; p < k; p++) {
    const apOff = p * m;
    const bpOff = p * n;
    for (let i = 0; i < m; i++) {
      const api = ad[apOff + i]!;
      if (api === 0) continue;
      const iOff = i * n;
      for (let j = 0; j < n; j++) {
        out[iOff + j] = out[iOff + j]! + api * bd[bpOff + j]!;
      }
    }
  }
  return { rows: m, cols: n, data: out };
}

/** Computes A * B^T without forming B^T explicitly. */
export function matMulABt(a: Matrix, b: Matrix): Matrix {
  if (a.cols !== b.cols) {
    throw new Error(`matMulABt dimension mismatch: (${a.rows}x${a.cols}) * (${b.rows}x${b.cols})^T`);
  }
  const m = a.rows;
  const k = a.cols;
  const n = b.rows;
  const out = new Float64Array(m * n);
  const ad = a.data;
  const bd = b.data;
  for (let i = 0; i < m; i++) {
    const aiOff = i * k;
    const outOff = i * n;
    for (let j = 0; j < n; j++) {
      const bjOff = j * k;
      let sum = 0;
      for (let p = 0; p < k; p++) {
        sum += ad[aiOff + p]! * bd[bjOff + p]!;
      }
      out[outOff + j] = sum;
    }
  }
  return { rows: m, cols: n, data: out };
}

export function matVecMul(a: Matrix, v: ArrayLike<number>): Float64Array {
  if (a.cols !== v.length) {
    throw new Error(`matVecMul mismatch: (${a.rows}x${a.cols}) * (${v.length})`);
  }
  const out = new Float64Array(a.rows);
  const ad = a.data;
  for (let i = 0; i < a.rows; i++) {
    const off = i * a.cols;
    let sum = 0;
    for (let j = 0; j < a.cols; j++) {
      sum += ad[off + j]! * v[j]!;
    }
    out[i] = sum;
  }
  return out;
}

export function matTVecMul(a: Matrix, v: ArrayLike<number>): Float64Array {
  if (a.rows !== v.length) {
    throw new Error(`matTVecMul mismatch: (${a.rows}x${a.cols})^T * (${v.length})`);
  }
  const out = new Float64Array(a.cols);
  const ad = a.data;
  for (let i = 0; i < a.rows; i++) {
    const vi = v[i]!;
    if (vi === 0) continue;
    const off = i * a.cols;
    for (let j = 0; j < a.cols; j++) {
      out[j] = out[j]! + ad[off + j]! * vi;
    }
  }
  return out;
}

export function vecDot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

export function vecNorm2(a: ArrayLike<number>): number {
  // Scaled Euclidean norm to prevent overflow/underflow
  let scale = 0;
  let ssq = 1;
  for (let i = 0; i < a.length; i++) {
    const absx = Math.abs(a[i]!);
    if (absx === 0) continue;
    if (scale < absx) {
      const r = scale / absx;
      ssq = 1 + ssq * r * r;
      scale = absx;
    } else {
      const r = absx / scale;
      ssq += r * r;
    }
  }
  return scale * Math.sqrt(ssq);
}

export function matTrace(a: Matrix): number {
  const n = Math.min(a.rows, a.cols);
  let tr = 0;
  for (let i = 0; i < n; i++) tr += a.data[i * a.cols + i]!;
  return tr;
}

// ============================================================================
// Cholesky Decomposition LL^T (with jitter fallback)
// ============================================================================

/**
 * Exact Cholesky decomposition A = L * L^T for symmetric positive-definite A.
 * Returns null if A is not positive definite.
 */
export function cholesky(a: Matrix): Matrix | null {
  if (a.rows !== a.cols) {
    throw new Error('cholesky requires a square matrix');
  }
  const n = a.rows;
  const L = new Float64Array(n * n);
  const ad = a.data;

  for (let i = 0; i < n; i++) {
    const iOff = i * n;
    for (let j = 0; j <= i; j++) {
      const jOff = j * n;
      let sum = ad[iOff + j]!;
      for (let k = 0; k < j; k++) {
        sum -= L[iOff + k]! * L[jOff + k]!;
      }
      if (i === j) {
        if (!(sum > 0) || !Number.isFinite(sum)) {
          return null;
        }
        L[iOff + i] = Math.sqrt(sum);
      } else {
        L[iOff + j] = sum / L[jOff + j]!;
      }
    }
  }
  return { rows: n, cols: n, data: L };
}

export interface CholeskyJitterResult {
  L: Matrix;
  jitterApplied: number;
  wasSingular: boolean;
}

/**
 * Cholesky decomposition with escalating diagonal jitter fallback for near-singular matrices.
 */
export function choleskyWithJitter(
  a: Matrix,
  maxTries = 10,
): CholeskyJitterResult | null {
  const direct = cholesky(a);
  if (direct) {
    return { L: direct, jitterApplied: 0, wasSingular: false };
  }
  const n = a.rows;
  let diagMax = 0;
  for (let i = 0; i < n; i++) {
    diagMax = Math.max(diagMax, Math.abs(a.data[i * n + i]!));
  }
  const scale = diagMax > 0 ? diagMax : 1;
  let jitter = 1e-12 * scale;

  for (let attempt = 0; attempt < maxTries; attempt++) {
    const bumped = matClone(a);
    for (let i = 0; i < n; i++) {
      bumped.data[i * n + i] = bumped.data[i * n + i]! + jitter;
    }
    const L = cholesky(bumped);
    if (L) {
      return { L, jitterApplied: jitter, wasSingular: true };
    }
    jitter *= 10;
  }
  return null;
}

/** Solves L * L^T * x = b given lower-triangular Cholesky factor L. */
export function choleskySolve(L: Matrix, b: ArrayLike<number>): Float64Array {
  const n = L.rows;
  const Ld = L.data;
  const y = new Float64Array(n);
  // Forward substitution L y = b
  for (let i = 0; i < n; i++) {
    const iOff = i * n;
    let sum = b[i]!;
    for (let k = 0; k < i; k++) {
      sum -= Ld[iOff + k]! * y[k]!;
    }
    y[i] = sum / Ld[iOff + i]!;
  }
  // Backward substitution L^T x = y
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = y[i]!;
    for (let k = i + 1; k < n; k++) {
      sum -= Ld[k * n + i]! * x[k]!;
    }
    x[i] = sum / Ld[i * n + i]!;
  }
  return x;
}

/** Solves L * L^T * X = B for matrix B. */
export function choleskySolveMatrix(L: Matrix, B: Matrix): Matrix {
  const n = L.rows;
  const cols = B.cols;
  const out = matZeros(n, cols);
  const colVec = new Float64Array(n);
  for (let j = 0; j < cols; j++) {
    for (let i = 0; i < n; i++) colVec[i] = B.data[i * cols + j]!;
    const sol = choleskySolve(L, colVec);
    for (let i = 0; i < n; i++) out.data[i * cols + j] = sol[i]!;
  }
  return out;
}

/** Computes A^{-1} = (L * L^T)^{-1}. */
export function choleskyInverse(L: Matrix): Matrix {
  return choleskySolveMatrix(L, matIdentity(L.rows));
}

/** Computes ln|A| = 2 * sum_i ln(L_{ii}). */
export function choleskyLogDet(L: Matrix): number {
  const n = L.rows;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += Math.log(L.data[i * n + i]!);
  }
  return 2 * sum;
}

// ============================================================================
// Householder QR (Unpivoted & Column-Pivoted) + Rank-Deficient Least Squares
// ============================================================================

export interface QrResult {
  Q: Matrix; // m x min(m, n) thin Q
  R: Matrix; // min(m, n) x n upper triangular R
}

/**
 * Unpivoted thin Householder QR factorization A = Q * R.
 */
export function qr(a: Matrix): QrResult {
  const m = a.rows;
  const n = a.cols;
  const k = Math.min(m, n);
  let maxAbs = 0;
  for (let i = 0; i < a.data.length; i++) {
    const av = Math.abs(a.data[i]!);
    if (av > maxAbs) maxAbs = av;
  }
  if (maxAbs === 0) {
    const Q = matZeros(m, k);
    for (let i = 0; i < k; i++) Q.data[i * k + i] = 1;
    return { Q, R: matZeros(k, n) };
  }
  const scaleFactor = Number.isFinite(maxAbs) ? maxAbs : 1;
  const invScale = 1 / scaleFactor;
  const Rfull = new Float64Array(a.data.length);
  for (let i = 0; i < a.data.length; i++) {
    Rfull[i] = a.data[i]! * invScale;
  }
  const taus = new Float64Array(k);
  const vs: Float64Array[] = new Array(k);

  for (let j = 0; j < k; j++) {
    const len = m - j;
    const v = new Float64Array(len);
    let normSq = 0;
    for (let i = 0; i < len; i++) {
      const val = Rfull[(j + i) * n + j]!;
      v[i] = val;
      normSq += val * val;
    }
    const norm = Math.sqrt(normSq);
    if (norm === 0) {
      taus[j] = 0;
      vs[j] = v;
      continue;
    }
    const x0 = v[0]!;
    const alpha = x0 >= 0 ? -norm : norm;
    const v0 = x0 - alpha;
    v[0] = 1;
    let vTailSq = 0;
    for (let i = 1; i < len; i++) {
      const vi = v[i]! / v0;
      v[i] = vi;
      vTailSq += vi * vi;
    }
    const tau = 2 / (1 + vTailSq);
    taus[j] = tau;
    vs[j] = v;

    // Apply Householder reflection to R[j:m, j:n]
    Rfull[j * n + j] = alpha;
    for (let i = j + 1; i < m; i++) {
      Rfull[i * n + j] = 0;
    }
    for (let col = j + 1; col < n; col++) {
      let dot = 0;
      for (let i = 0; i < len; i++) {
        dot += v[i]! * Rfull[(j + i) * n + col]!;
      }
      const scale = tau * dot;
      for (let i = 0; i < len; i++) {
        const idx = (j + i) * n + col;
        Rfull[idx] = Rfull[idx]! - scale * v[i]!;
      }
    }
  }

  // Extract thin R (k x n) and restore original scale
  const R = matZeros(k, n);
  for (let i = 0; i < k; i++) {
    for (let j = i; j < n; j++) {
      R.data[i * n + j] = Rfull[i * n + j]! * scaleFactor;
    }
  }

  // Accumulate thin Q (m x k) backwards from identity
  const Q = matZeros(m, k);
  for (let i = 0; i < k; i++) Q.data[i * k + i] = 1;

  for (let j = k - 1; j >= 0; j--) {
    const tau = taus[j]!;
    if (tau === 0) continue;
    const v = vs[j]!;
    const len = m - j;
    for (let col = j; col < k; col++) {
      let dot = 0;
      for (let i = 0; i < len; i++) {
        dot += v[i]! * Q.data[(j + i) * k + col]!;
      }
      const scale = tau * dot;
      for (let i = 0; i < len; i++) {
        const idx = (j + i) * k + col;
        Q.data[idx] = Q.data[idx]! - scale * v[i]!;
      }
    }
  }

  return { Q, R };
}

export interface QrPivotedResult {
  Q: Matrix; // m x k thin Q
  R: Matrix; // k x n upper trapezoidal R
  pivot: Int32Array; // column permutation: A[:, pivot[j]] = (Q*R)[:, j]
  rank: number;
}

/**
 * Column-pivoted Householder QR factorization A * P = Q * R with norm downdate monitoring.
 */
export function qrPivoted(a: Matrix, tol?: number): QrPivotedResult {
  const m = a.rows;
  const n = a.cols;
  const k = Math.min(m, n);
  let maxAbs = 0;
  for (let i = 0; i < a.data.length; i++) {
    const av = Math.abs(a.data[i]!);
    if (av > maxAbs) maxAbs = av;
  }
  const pivot = new Int32Array(n);
  for (let j = 0; j < n; j++) pivot[j] = j;
  if (maxAbs === 0) {
    const Q = matZeros(m, k);
    for (let i = 0; i < k; i++) Q.data[i * k + i] = 1;
    return { Q, R: matZeros(k, n), pivot, rank: 0 };
  }
  const scaleFactor = Number.isFinite(maxAbs) ? maxAbs : 1;
  const invScale = 1 / scaleFactor;
  const Rfull = new Float64Array(a.data.length);
  for (let i = 0; i < a.data.length; i++) {
    Rfull[i] = a.data[i]! * invScale;
  }
  const colNormSq = new Float64Array(n);
  const origNormSq = new Float64Array(n);

  for (let j = 0; j < n; j++) {
    let s = 0;
    for (let i = 0; i < m; i++) {
      const val = Rfull[i * n + j]!;
      s += val * val;
    }
    colNormSq[j] = s;
    origNormSq[j] = s;
  }

  const taus = new Float64Array(k);
  const vs: Float64Array[] = new Array(k);

  for (let j = 0; j < k; j++) {
    // Select pivot column with maximum remaining norm
    let pCol = j;
    let maxNorm = colNormSq[j]!;
    for (let col = j + 1; col < n; col++) {
      if (colNormSq[col]! > maxNorm) {
        maxNorm = colNormSq[col]!;
        pCol = col;
      }
    }

    if (pCol !== j) {
      // Swap columns j and pCol in Rfull, pivot, colNormSq, origNormSq
      const tmpP = pivot[j]!;
      pivot[j] = pivot[pCol]!;
      pivot[pCol] = tmpP;
      const tmpN = colNormSq[j]!;
      colNormSq[j] = colNormSq[pCol]!;
      colNormSq[pCol] = tmpN;
      const tmpO = origNormSq[j]!;
      origNormSq[j] = origNormSq[pCol]!;
      origNormSq[pCol] = tmpO;
      for (let i = 0; i < m; i++) {
        const idx1 = i * n + j;
        const idx2 = i * n + pCol;
        const tmp = Rfull[idx1]!;
        Rfull[idx1] = Rfull[idx2]!;
        Rfull[idx2] = tmp;
      }
    }

    const len = m - j;
    const v = new Float64Array(len);
    let normSq = 0;
    for (let i = 0; i < len; i++) {
      const val = Rfull[(j + i) * n + j]!;
      v[i] = val;
      normSq += val * val;
    }
    const norm = Math.sqrt(normSq);
    if (norm === 0) {
      taus[j] = 0;
      vs[j] = v;
      continue;
    }

    const x0 = v[0]!;
    const alpha = x0 >= 0 ? -norm : norm;
    const v0 = x0 - alpha;
    v[0] = 1;
    let vTailSq = 0;
    for (let i = 1; i < len; i++) {
      const vi = v[i]! / v0;
      v[i] = vi;
      vTailSq += vi * vi;
    }
    const tau = 2 / (1 + vTailSq);
    taus[j] = tau;
    vs[j] = v;

    Rfull[j * n + j] = alpha;
    for (let i = j + 1; i < m; i++) Rfull[i * n + j] = 0;

    for (let col = j + 1; col < n; col++) {
      let dot = 0;
      for (let i = 0; i < len; i++) {
        dot += v[i]! * Rfull[(j + i) * n + col]!;
      }
      const scale = tau * dot;
      for (let i = 0; i < len; i++) {
        const idx = (j + i) * n + col;
        Rfull[idx] = Rfull[idx]! - scale * v[i]!;
      }

      // Downdate column norm; recompute if cancellation occurs
      const rj = Rfull[j * n + col]!;
      const downdated = colNormSq[col]! - rj * rj;
      if (downdated <= 1e-4 * origNormSq[col]!) {
        let s = 0;
        for (let i = j + 1; i < m; i++) {
          const val = Rfull[i * n + col]!;
          s += val * val;
        }
        colNormSq[col] = s;
        origNormSq[col] = s;
      } else {
        colNormSq[col] = downdated;
      }
    }
  }

  const R = matZeros(k, n);
  for (let i = 0; i < k; i++) {
    for (let j = i; j < n; j++) {
      R.data[i * n + j] = Rfull[i * n + j]! * scaleFactor;
    }
  }

  const Q = matZeros(m, k);
  for (let i = 0; i < k; i++) Q.data[i * k + i] = 1;
  for (let j = k - 1; j >= 0; j--) {
    const tau = taus[j]!;
    if (tau === 0) continue;
    const v = vs[j]!;
    const len = m - j;
    for (let col = j; col < k; col++) {
      let dot = 0;
      for (let i = 0; i < len; i++) {
        dot += v[i]! * Q.data[(j + i) * k + col]!;
      }
      const scale = tau * dot;
      for (let i = 0; i < len; i++) {
        const idx = (j + i) * k + col;
        Q.data[idx] = Q.data[idx]! - scale * v[i]!;
      }
    }
  }

  const maxDiag = k > 0 ? Math.abs(R.data[0]!) : 0;
  const effTol = tol ?? Math.max(m, n) * EPS * maxDiag;
  let rank = 0;
  for (let i = 0; i < k; i++) {
    if (Math.abs(R.data[i * n + i]!) > effTol) {
      rank++;
    } else {
      break;
    }
  }

  return { Q, R, pivot, rank };
}

export interface LeastSquaresResult {
  x: Float64Array;
  rank: number;
  residuals: Float64Array;
  rss: number;
  pivot: Int32Array;
  R: Matrix;
}

/**
 * Solves min ||A x - b||_2 safely even when A is rank-deficient using column-pivoted QR.
 */
export function qrSolveLeastSquares(
  a: Matrix,
  b: ArrayLike<number>,
  tol?: number,
): LeastSquaresResult {
  const m = a.rows;
  const n = a.cols;
  if (b.length !== m) {
    throw new Error(`qrSolveLeastSquares length mismatch: A is ${m}x${n}, b has ${b.length}`);
  }
  const { Q, R, pivot, rank } = qrPivoted(a, tol);
  const qtb = matTVecMul(Q, b);
  const z = new Float64Array(n);

  // Back-substitute using top rank x rank upper-triangular block of R
  for (let i = rank - 1; i >= 0; i--) {
    let sum = qtb[i]!;
    const iOff = i * n;
    for (let j = i + 1; j < rank; j++) {
      sum -= R.data[iOff + j]! * z[j]!;
    }
    z[i] = sum / R.data[iOff + i]!;
  }

  // Unpivot solution
  const x = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    x[pivot[j]!] = z[j]!;
  }

  // Compute residuals and RSS
  const fitted = matVecMul(a, x);
  const residuals = new Float64Array(m);
  let rss = 0;
  for (let i = 0; i < m; i++) {
    const r = b[i]! - fitted[i]!;
    residuals[i] = r;
    rss += r * r;
  }

  return { x, rank, residuals, rss, pivot, R };
}

// ============================================================================
// Symmetric Jacobi Eigensolver (< 1e-14)
// ============================================================================

export interface EigenResult {
  eigenvalues: Float64Array; // sorted descending
  eigenvectors: Matrix; // columns are unit eigenvectors matching eigenvalues
  converged: boolean;
}

/**
 * Real symmetric eigendecomposition A = V * diag(eigenvalues) * V^T
 * via cyclic Jacobi rotations with Rutishauser updates.
 */
export function symmetricEigen(a: Matrix, maxSweeps = 100): EigenResult {
  if (a.rows !== a.cols) {
    throw new Error('symmetricEigen requires a square symmetric matrix');
  }
  const n = a.rows;
  if (n === 0) {
    return {
      eigenvalues: new Float64Array(0),
      eigenvectors: matZeros(0, 0),
      converged: true,
    };
  }
  if (n === 1) {
    return {
      eigenvalues: new Float64Array([a.data[0]!]),
      eigenvectors: matIdentity(1),
      converged: true,
    };
  }

  // Symmetrize input into working copy D
  const D = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    D[i * n + i] = a.data[i * n + i]!;
    for (let j = i + 1; j < n; j++) {
      const avg = 0.5 * (a.data[i * n + j]! + a.data[j * n + i]!);
      D[i * n + j] = avg;
      D[j * n + i] = avg;
    }
  }

  const V = matIdentity(n);
  const vd = V.data;
  let converged = false;

  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let offNorm = 0;
    let diagMax = 0;
    for (let i = 0; i < n; i++) {
      diagMax = Math.max(diagMax, Math.abs(D[i * n + i]!));
      for (let j = i + 1; j < n; j++) {
        const v = D[i * n + j]!;
        offNorm += v * v;
      }
    }
    const scale = Math.max(diagMax, Math.sqrt(offNorm), 1e-300);
    if (Math.sqrt(offNorm) <= 1e-15 * scale) {
      converged = true;
      break;
    }

    const thresh = sweep < 3 ? (0.2 * Math.sqrt(offNorm)) / (n * n) : 0;

    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = D[p * n + q]!;
        const absApq = Math.abs(apq);
        if (absApq <= thresh) continue;
        const app = D[p * n + p]!;
        const aqq = D[q * n + q]!;
        if (sweep > 3 && absApq <= 1e-16 * (Math.abs(app) + Math.abs(aqq))) {
          D[p * n + q] = 0;
          D[q * n + p] = 0;
          continue;
        }

        const tau = (aqq - app) / (2 * apq);
        const t =
          tau >= 0
            ? 1 / (tau + Math.sqrt(1 + tau * tau))
            : -1 / (-tau + Math.sqrt(1 + tau * tau));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;
        const rot = s / (1 + c);

        D[p * n + p] = app - t * apq;
        D[q * n + q] = aqq + t * apq;
        D[p * n + q] = 0;
        D[q * n + p] = 0;

        for (let r = 0; r < n; r++) {
          if (r === p || r === q) continue;
          const arp = D[r * n + p]!;
          const arq = D[r * n + q]!;
          const newRp = arp - s * (arq + rot * arp);
          const newRq = arq + s * (arp - rot * arq);
          D[r * n + p] = newRp;
          D[p * n + r] = newRp;
          D[r * n + q] = newRq;
          D[q * n + r] = newRq;
        }

        for (let r = 0; r < n; r++) {
          const rOff = r * n;
          const vrp = vd[rOff + p]!;
          const vrq = vd[rOff + q]!;
          vd[rOff + p] = vrp - s * (vrq + rot * vrp);
          vd[rOff + q] = vrq + s * (vrp - rot * vrq);
        }
      }
    }
  }

  // Sort descending by eigenvalue
  const indices = Array.from({ length: n }, (_, i) => i);
  indices.sort((i, j) => D[j * n + j]! - D[i * n + i]!);

  const eigenvalues = new Float64Array(n);
  const eigenvectors = matZeros(n, n);
  for (let col = 0; col < n; col++) {
    const src = indices[col]!;
    eigenvalues[col] = D[src * n + src]!;
    for (let r = 0; r < n; r++) {
      eigenvectors.data[r * n + col] = vd[r * n + src]!;
    }
  }

  return { eigenvalues, eigenvectors, converged };
}

// ============================================================================
// Thin SVD via QR Pre-Reduction + One-Sided Hestenes-Jacobi (< 1e-14)
// ============================================================================

export interface SvdResult {
  U: Matrix; // m x k (k = min(m, n))
  S: Float64Array; // length k, sorted descending >= 0
  V: Matrix; // n x k (so A = U * diag(S) * V^T)
  rank: number;
}

function oneSidedJacobiSvdSquare(a: Matrix, maxSweeps = 80): SvdResult {
  const m = a.rows;
  const n = a.cols; // m >= n
  let maxAbs = 0;
  for (let i = 0; i < a.data.length; i++) {
    const av = Math.abs(a.data[i]!);
    if (av > maxAbs) maxAbs = av;
  }
  if (maxAbs === 0) {
    const U = matZeros(m, n);
    for (let i = 0; i < n; i++) U.data[i * n + i] = 1;
    return { U, S: new Float64Array(n), V: matIdentity(n), rank: 0 };
  }
  const scaleFactor = Number.isFinite(maxAbs) ? maxAbs : 1;
  const invScale = 1 / scaleFactor;
  const W = matZeros(m, n);
  const wd = W.data;
  for (let i = 0; i < a.data.length; i++) {
    wd[i] = a.data[i]! * invScale;
  }
  const V = matIdentity(n);
  const vd = V.data;

  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let converged = true;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        let alpha = 0;
        let beta = 0;
        let gamma = 0;
        for (let i = 0; i < m; i++) {
          const iOff = i * n;
          const wp = wd[iOff + p]!;
          const wq = wd[iOff + q]!;
          alpha += wp * wp;
          beta += wq * wq;
          gamma += wp * wq;
        }
        if (alpha === 0 || beta === 0) continue;
        if (Math.abs(gamma) <= 1e-15 * Math.sqrt(alpha * beta)) continue;

        converged = false;
        const zeta = (beta - alpha) / (2 * gamma);
        const t =
          zeta >= 0
            ? 1 / (zeta + Math.sqrt(1 + zeta * zeta))
            : -1 / (-zeta + Math.sqrt(1 + zeta * zeta));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = c * t;

        for (let i = 0; i < m; i++) {
          const iOff = i * n;
          const wp = wd[iOff + p]!;
          const wq = wd[iOff + q]!;
          wd[iOff + p] = c * wp - s * wq;
          wd[iOff + q] = s * wp + c * wq;
        }
        for (let i = 0; i < n; i++) {
          const iOff = i * n;
          const vp = vd[iOff + p]!;
          const vq = vd[iOff + q]!;
          vd[iOff + p] = c * vp - s * vq;
          vd[iOff + q] = s * vp + c * vq;
        }
      }
    }
    if (converged) break;
  }

  // Extract column norms as singular values
  const sigmas = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    let ssq = 0;
    for (let i = 0; i < m; i++) {
      const val = wd[i * n + j]!;
      ssq += val * val;
    }
    sigmas[j] = Math.sqrt(ssq);
  }

  const order = Array.from({ length: n }, (_, i) => i);
  order.sort((i, j) => sigmas[j]! - sigmas[i]!);

  const S = new Float64Array(n);
  const U = matZeros(m, n);
  const Vsorted = matZeros(n, n);
  const maxS = n > 0 ? sigmas[order[0]!]! : 0;
  const tol = Math.max(m, n) * EPS * maxS;
  let rank = 0;

  for (let col = 0; col < n; col++) {
    const src = order[col]!;
    const sv = sigmas[src]!;
    S[col] = sv * scaleFactor;
    if (sv > tol) rank++;
    for (let i = 0; i < n; i++) {
      Vsorted.data[i * n + col] = vd[i * n + src]!;
    }
    if (sv > 0) {
      for (let i = 0; i < m; i++) {
        U.data[i * n + col] = wd[i * n + src]! / sv;
      }
    }
  }

  // Complete orthonormal columns of U for any zero singular values via MGS
  for (let col = 0; col < n; col++) {
    if (S[col]! > 0) continue;
    for (let basis = 0; basis < m; basis++) {
      const cand = new Float64Array(m);
      cand[basis] = 1;
      for (let prev = 0; prev < n; prev++) {
        if (prev === col) continue;
        if (prev > col && S[prev]! === 0) continue;
        let dot = 0;
        for (let i = 0; i < m; i++) dot += cand[i]! * U.data[i * n + prev]!;
        for (let i = 0; i < m; i++) cand[i] = cand[i]! - dot * U.data[i * n + prev]!;
      }
      const norm = vecNorm2(cand);
      if (norm > 1e-8) {
        for (let i = 0; i < m; i++) U.data[i * n + col] = cand[i]! / norm;
        break;
      }
    }
  }

  return { U, S, V: Vsorted, rank };
}

/**
 * Thin Singular Value Decomposition A = U * diag(S) * V^T for any m x n matrix.
 */
export function svd(a: Matrix): SvdResult {
  const m = a.rows;
  const n = a.cols;
  if (m === 0 || n === 0) {
    return {
      U: matZeros(m, 0),
      S: new Float64Array(0),
      V: matZeros(n, 0),
      rank: 0,
    };
  }

  if (m < n) {
    const at = matTranspose(a);
    const res = svd(at);
    return { U: res.V, S: res.S, V: res.U, rank: res.rank };
  }

  if (m > n) {
    // QR pre-reduction for O(m*n^2 + n^3) complexity
    const { Q, R } = qr(a);
    const rSvd = oneSidedJacobiSvdSquare(R);
    const U = matMul(Q, rSvd.U);
    return { U, S: rSvd.S, V: rSvd.V, rank: rSvd.rank };
  }

  return oneSidedJacobiSvdSquare(a);
}

/** Moore-Penrose pseudoinverse A^+ via SVD. */
export function pseudoInverse(a: Matrix, tol?: number): Matrix {
  const { U, S, V } = svd(a);
  const k = S.length;
  const maxS = k > 0 ? S[0]! : 0;
  const effTol = tol ?? Math.max(a.rows, a.cols) * EPS * maxS;

  // V * diag(1/S) * U^T
  const Vscaled = matZeros(V.rows, k);
  for (let j = 0; j < k; j++) {
    const sv = S[j]!;
    const inv = sv > effTol ? 1 / sv : 0;
    for (let i = 0; i < V.rows; i++) {
      Vscaled.data[i * k + j] = V.data[i * k + j]! * inv;
    }
  }
  return matMulABt(Vscaled, U);
}

// ============================================================================
// General Square Linear System Solver (LU with Partial Pivoting) & Inverse
// ============================================================================

function matrixInfNorm(a: Matrix): number {
  const m = a.rows;
  const n = a.cols;
  let normInf = 0;
  for (let i = 0; i < m; i++) {
    let rowSum = 0;
    const rowOff = i * n;
    for (let j = 0; j < n; j++) {
      rowSum += Math.abs(a.data[rowOff + j]!);
    }
    if (rowSum > normInf) normInf = rowSum;
  }
  return normInf;
}

/**
 * Solves square linear system A x = b using LU decomposition with partial pivoting.
 * Uses relative pivot tolerance scaled by matrix infinity norm; falls back to SVD
 * pseudoinverse if A is numerically singular or rank-deficient.
 */
export function solveLinearSystem(a: Matrix, b: ArrayLike<number>): Float64Array {
  if (a.rows !== a.cols || a.rows !== b.length) {
    throw new Error('solveLinearSystem dimension mismatch');
  }
  const n = a.rows;
  if (n === 0) return new Float64Array(0);

  const normInf = matrixInfNorm(a);
  if (normInf === 0) return new Float64Array(n);
  const pivotTol = n * EPS * normInf;

  const LU = new Float64Array(a.data);
  const rhs = new Float64Array(n);
  for (let i = 0; i < n; i++) rhs[i] = b[i]!;

  for (let k = 0; k < n; k++) {
    let pivotRow = k;
    let maxVal = Math.abs(LU[k * n + k]!);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(LU[i * n + k]!);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = i;
      }
    }
    if (!Number.isFinite(maxVal) || maxVal <= pivotTol) {
      // Singular or rank-deficient fallback via SVD
      return matVecMul(pseudoInverse(a), b);
    }
    if (pivotRow !== k) {
      for (let j = k; j < n; j++) {
        const tmp = LU[k * n + j]!;
        LU[k * n + j] = LU[pivotRow * n + j]!;
        LU[pivotRow * n + j] = tmp;
      }
      const tmpB = rhs[k]!;
      rhs[k] = rhs[pivotRow]!;
      rhs[pivotRow] = tmpB;
    }

    const diag = LU[k * n + k]!;
    for (let i = k + 1; i < n; i++) {
      const factor = LU[i * n + k]! / diag;
      LU[i * n + k] = factor;
      for (let j = k + 1; j < n; j++) {
        LU[i * n + j] = LU[i * n + j]! - factor * LU[k * n + j]!;
      }
      rhs[i] = rhs[i]! - factor * rhs[k]!;
    }
  }

  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = rhs[i]!;
    for (let j = i + 1; j < n; j++) {
      sum -= LU[i * n + j]! * x[j]!;
    }
    x[i] = sum / LU[i * n + i]!;
  }
  return x;
}

export function invertMatrix(a: Matrix): Matrix {
  if (a.rows !== a.cols) {
    throw new Error('invertMatrix requires a square matrix');
  }
  const n = a.rows;
  if (n === 0) return matZeros(0, 0);

  const normInf = matrixInfNorm(a);
  if (normInf === 0) return matZeros(n, n);
  const pivotTol = n * EPS * normInf;

  const LU = new Float64Array(a.data);
  const perm = new Int32Array(n);
  for (let i = 0; i < n; i++) perm[i] = i;

  for (let k = 0; k < n; k++) {
    let pivotRow = k;
    let maxVal = Math.abs(LU[k * n + k]!);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(LU[i * n + k]!);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = i;
      }
    }
    if (!Number.isFinite(maxVal) || maxVal <= pivotTol) {
      return pseudoInverse(a);
    }
    if (pivotRow !== k) {
      for (let j = 0; j < n; j++) {
        const tmp = LU[k * n + j]!;
        LU[k * n + j] = LU[pivotRow * n + j]!;
        LU[pivotRow * n + j] = tmp;
      }
      const tmpP = perm[k]!;
      perm[k] = perm[pivotRow]!;
      perm[pivotRow] = tmpP;
    }

    const diag = LU[k * n + k]!;
    for (let i = k + 1; i < n; i++) {
      const factor = LU[i * n + k]! / diag;
      LU[i * n + k] = factor;
      for (let j = k + 1; j < n; j++) {
        LU[i * n + j] = LU[i * n + j]! - factor * LU[k * n + j]!;
      }
    }
  }

  const inv = matZeros(n, n);
  const y = new Float64Array(n);
  const x = new Float64Array(n);
  for (let col = 0; col < n; col++) {
    for (let i = 0; i < n; i++) {
      let sum = perm[i] === col ? 1 : 0;
      for (let j = 0; j < i; j++) {
        sum -= LU[i * n + j]! * y[j]!;
      }
      y[i] = sum;
    }
    for (let i = n - 1; i >= 0; i--) {
      let sum = y[i]!;
      for (let j = i + 1; j < n; j++) {
        sum -= LU[i * n + j]! * x[j]!;
      }
      x[i] = sum / LU[i * n + i]!;
    }
    for (let i = 0; i < n; i++) {
      inv.data[i * n + col] = x[i]!;
    }
  }
  return inv;
}

// ============================================================================
// Bounded Nelder-Mead Simplex Minimizer (for multi-parameter REML)
// ============================================================================

export interface NelderMeadOptions {
  lower?: ArrayLike<number>;
  upper?: ArrayLike<number>;
  initialStep?: ArrayLike<number>;
  tol?: number;
  maxIter?: number;
}

export function nelderMead(
  f: (x: Float64Array) => number,
  x0: ArrayLike<number>,
  options: NelderMeadOptions = {},
): { x: Float64Array; fx: number; iterations: number; converged: boolean } {
  const n = x0.length;
  const tol = options.tol ?? 1e-10;
  const maxIter = options.maxIter ?? 800 * Math.max(1, n);
  const lower = options.lower;
  const upper = options.upper;

  const clamp = (v: Float64Array): Float64Array => {
    for (let i = 0; i < n; i++) {
      let val = v[i]!;
      if (lower && val < lower[i]!) val = lower[i]!;
      if (upper && val > upper[i]!) val = upper[i]!;
      v[i] = val;
    }
    return v;
  };

  // Build initial simplex of n+1 vertices
  const simplex: Float64Array[] = new Array(n + 1);
  const fvals = new Float64Array(n + 1);

  simplex[0] = clamp(Float64Array.from(x0));
  fvals[0] = f(simplex[0]!);

  for (let i = 0; i < n; i++) {
    const pt = new Float64Array(simplex[0]!);
    const step =
      options.initialStep?.[i] ??
      (Math.abs(pt[i]!) > 1e-4 ? 0.1 * Math.abs(pt[i]!) : 0.05);
    pt[i] = pt[i]! + step;
    clamp(pt);
    if (Math.abs(pt[i]! - simplex[0]![i]!) < 1e-12) {
      pt[i] = simplex[0]![i]! - step;
      clamp(pt);
    }
    simplex[i + 1] = pt;
    fvals[i + 1] = f(pt);
  }

  const order = new Int32Array(n + 1);
  for (let i = 0; i <= n; i++) order[i] = i;

  const sortSimplex = () => {
    order.sort((a, b) => fvals[a]! - fvals[b]!);
  };

  const centroid = new Float64Array(n);
  const trial = new Float64Array(n);
  let converged = false;
  let iter = 0;

  for (iter = 0; iter < maxIter; iter++) {
    sortSimplex();
    const bestIdx = order[0]!;
    const worstIdx = order[n]!;
    const secondWorstIdx = order[n - 1]!;

    const fBest = fvals[bestIdx]!;
    const fWorst = fvals[worstIdx]!;

    // Convergence check on both function spread and simplex diameter
    let maxDist = 0;
    const bestPt = simplex[bestIdx]!;
    for (let k = 1; k <= n; k++) {
      const pt = simplex[order[k]!]!;
      for (let i = 0; i < n; i++) {
        maxDist = Math.max(maxDist, Math.abs(pt[i]! - bestPt[i]!));
      }
    }
    if (Math.abs(fWorst - fBest) <= tol * (1 + Math.abs(fBest)) && maxDist <= tol) {
      converged = true;
      break;
    }

    // Centroid of best n vertices
    centroid.fill(0);
    for (let k = 0; k < n; k++) {
      const pt = simplex[order[k]!]!;
      for (let i = 0; i < n; i++) centroid[i] = centroid[i]! + pt[i]!;
    }
    for (let i = 0; i < n; i++) centroid[i] = centroid[i]! / n;

    const worstPt = simplex[worstIdx]!;

    // Reflection
    for (let i = 0; i < n; i++) trial[i] = centroid[i]! + (centroid[i]! - worstPt[i]!);
    clamp(trial);
    const fRefl = f(trial);

    if (fRefl < fvals[secondWorstIdx]! && fRefl >= fBest) {
      simplex[worstIdx] = new Float64Array(trial);
      fvals[worstIdx] = fRefl;
      continue;
    }

    if (fRefl < fBest) {
      // Expansion
      const expPt = new Float64Array(n);
      for (let i = 0; i < n; i++) expPt[i] = centroid[i]! + 2 * (trial[i]! - centroid[i]!);
      clamp(expPt);
      const fExp = f(expPt);
      if (fExp < fRefl) {
        simplex[worstIdx] = expPt;
        fvals[worstIdx] = fExp;
      } else {
        simplex[worstIdx] = new Float64Array(trial);
        fvals[worstIdx] = fRefl;
      }
      continue;
    }

    // Contraction
    const conPt = new Float64Array(n);
    if (fRefl < fWorst) {
      // Outside contraction
      for (let i = 0; i < n; i++) conPt[i] = centroid[i]! + 0.5 * (trial[i]! - centroid[i]!);
    } else {
      // Inside contraction
      for (let i = 0; i < n; i++) conPt[i] = centroid[i]! + 0.5 * (worstPt[i]! - centroid[i]!);
    }
    clamp(conPt);
    const fCon = f(conPt);

    if (fCon < Math.min(fRefl, fWorst)) {
      simplex[worstIdx] = conPt;
      fvals[worstIdx] = fCon;
      continue;
    }

    // Shrink towards best vertex
    for (let k = 1; k <= n; k++) {
      const idx = order[k]!;
      const pt = simplex[idx]!;
      for (let i = 0; i < n; i++) {
        pt[i] = bestPt[i]! + 0.5 * (pt[i]! - bestPt[i]!);
      }
      clamp(pt);
      fvals[idx] = f(pt);
    }
  }

  sortSimplex();
  const best = order[0]!;
  return {
    x: new Float64Array(simplex[best]!),
    fx: fvals[best]!,
    iterations: iter,
    converged,
  };
}
