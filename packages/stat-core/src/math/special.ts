/**
 * Pure-TypeScript high-precision special mathematical functions.
 * Zero DOM / zero Node-only imports; Float64Array inner loops.
 *
 * Target accuracy:
 * - lnGamma (Lanczos g=7, 9-term + reflection): < 1e-14
 * - erfc / erf (Cody 1969 rational Chebyshev): < 1e-15
 * - Regularized incomplete Beta + Halley inverse: < 1e-13
 * - Regularized incomplete Gamma P/Q + Halley inverse: < 1e-13
 */

export const SQRT_2 = Math.SQRT2;
export const INV_SQRT_2 = Math.SQRT1_2;
export const SQRT_PI = 1.7724538509055160272981674833411;
export const SQRT_2PI = 2.506628274631000502415765284811;
export const LN_SQRT_2PI = 0.91893853320467274178032973640562;
export const LN_PI = 1.1447298858494001741434273513531;
export const EPS = Number.EPSILON; // 2.220446049250313e-16
const FPMIN = 1e-300;

// Paul Godfrey / GSL double-precision Lanczos coefficients (g = 7, n = 9)
const LANCZOS_G = 7;
const LANCZOS_P = new Float64Array([
  0.99999999999980993227684700473478,
  676.520368121885098567009190444019,
  -1259.13921672240287047156078755283,
  771.3234287776530788486528258894,
  -176.61502916214059906584551354,
  12.507343278686904814458936853,
  -0.13857109526572011689554707,
  9.984369578019570859563e-6,
  1.50563273514931155834e-7,
]);

/**
 * Natural logarithm of |Gamma(z)| using Lanczos approximation (g=7, 9 terms)
 * and Euler's reflection formula for z < 0.5.
 */
export function lnGamma(z: number): number {
  if (!Number.isFinite(z)) {
    if (z === Infinity) return Infinity;
    return NaN;
  }
  if (z <= 0) {
    if (z === Math.floor(z)) return Infinity;
    const s = Math.abs(Math.sin(Math.PI * z));
    return LN_PI - Math.log(s) - lnGamma(1 - z);
  }
  if (z === 1 || z === 2) return 0;
  if (z < 0.5) {
    return LN_PI - Math.log(Math.sin(Math.PI * z)) - lnGamma(1 - z);
  }

  const zm1 = z - 1;
  let x = LANCZOS_P[0]!;
  for (let i = 1; i < LANCZOS_P.length; i++) {
    x += LANCZOS_P[i]! / (zm1 + i);
  }
  const t = zm1 + LANCZOS_G + 0.5;
  return LN_SQRT_2PI + (zm1 + 0.5) * Math.log(t) - t + Math.log(x);
}

/**
 * Stirling remainder delta(z) = lnGamma(z) - ((z - 0.5)*ln(z) - z + LN_SQRT_2PI)
 * for z >= 10, eliminating catastrophic cancellation in Beta/Gamma prefactors.
 */
function stirlingDelta(z: number): number {
  const inv = 1 / z;
  const inv2 = inv * inv;
  // Asymptotic Bernoulli series (exact to < 1e-16 for z >= 10)
  return (
    inv *
    (1 / 12 -
      inv2 *
        (1 / 360 -
          inv2 *
            (1 / 1260 -
              inv2 * (1 / 1680 - inv2 * (1 / 1188 - inv2 * (691 / 360360))))))
  );
}

/**
 * Gamma function Gamma(z).
 */
export function gamma(z: number): number {
  if (z <= 0 && z === Math.floor(z)) return NaN;
  if (z < 0.5) {
    return Math.PI / (Math.sin(Math.PI * z) * Math.exp(lnGamma(1 - z)));
  }
  return Math.exp(lnGamma(z));
}

/**
 * Natural logarithm of Beta(a, b) = Gamma(a) * Gamma(b) / Gamma(a + b).
 */
export function lnBeta(a: number, b: number): number {
  if (a <= 0 || b <= 0 || !Number.isFinite(a) || !Number.isFinite(b)) {
    return NaN;
  }
  const u = Math.min(a, b);
  const v = Math.max(a, b);
  if (u >= 10) {
    // Avoid cancellation for large a, b using Stirling remainder
    const r = u / v;
    return (
      LN_SQRT_2PI +
      (u - 0.5) * Math.log(u / (u + v)) -
      (v - 0.5) * Math.log1p(r) -
      0.5 * Math.log(v) +
      stirlingDelta(u) +
      stirlingDelta(v) -
      stirlingDelta(u + v)
    );
  }
  if (v >= 10) {
    // Avoid cancellation in lnGamma(v) - lnGamma(u + v) when v >> u
    return (
      lnGamma(u) +
      u -
      (v - 0.5) * Math.log1p(u / v) -
      u * Math.log(u + v) +
      stirlingDelta(v) -
      stirlingDelta(u + v)
    );
  }
  return lnGamma(a) + lnGamma(b) - lnGamma(a + b);
}

/**
 * Natural logarithm of n! for non-negative integer n.
 */
export function lnFactorial(n: number): number {
  if (n < 0 || !Number.isFinite(n)) return NaN;
  if (n <= 1) return 0;
  return lnGamma(n + 1);
}

/**
 * Natural logarithm of binomial coefficient C(n, k).
 */
export function lnChoose(n: number, k: number): number {
  if (k < 0 || k > n || !Number.isFinite(n) || !Number.isFinite(k)) return -Infinity;
  if (k === 0 || k === n) return 0;
  return lnGamma(n + 1) - lnGamma(k + 1) - lnGamma(n - k + 1);
}

/**
 * Exact binomial coefficient C(n, k) as IEEE-754 float64.
 */
export function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  const m = Math.min(k, n - k);
  if (m <= 30 && n <= 1000) {
    let res = 1;
    for (let i = 1; i <= m; i++) {
      res = (res * (n - m + i)) / i;
    }
    return Math.round(res);
  }
  return Math.exp(lnChoose(n, k));
}

/**
 * Digamma function psi(x) = d/dx lnGamma(x) for x > 0.
 */
export function digamma(x: number): number {
  if (x <= 0 || !Number.isFinite(x)) return NaN;
  let result = 0;
  let v = x;
  while (v < 8) {
    result -= 1 / v;
    v += 1;
  }
  const inv = 1 / v;
  const inv2 = inv * inv;
  result +=
    Math.log(v) -
    0.5 * inv -
    inv2 *
      (1 / 12 -
        inv2 * (1 / 120 - inv2 * (1 / 252 - inv2 * (1 / 240 - inv2 / 132))));
  return result;
}

// ============================================================================
// Cody (1969) Rational Chebyshev approximation for erf, erfc, erfcx (< 1e-15)
// ============================================================================

const ERF_A = new Float64Array([
  3.1611237438705656,
  113.864154151050156,
  377.485237685302021,
  3209.37758913846947,
  0.185777706184603153,
]);
const ERF_B = new Float64Array([
  23.6012909523441209,
  244.024637934444173,
  1282.61652607737228,
  2844.23683343917062,
]);

const ERFC_C = new Float64Array([
  0.564188496988670089,
  8.88314979438837594,
  66.1191906371416295,
  298.635138197400131,
  881.95222124176909,
  1712.04761263407058,
  2051.07837782607147,
  1230.33935479799725,
  2.15311535474403846e-8,
]);
const ERFC_D = new Float64Array([
  15.7449261107098347,
  117.693950891312499,
  537.181101862009858,
  1621.38957456669019,
  3290.79923573345963,
  4362.61909014324716,
  3439.36767414372164,
  1230.33935480374942,
]);

const ERFC_P = new Float64Array([
  0.305326634961232344,
  0.360344899949804439,
  0.125781726111229246,
  0.0160837851487422766,
  6.58749161529837803e-4,
  0.0163153871373020978,
]);
const ERFC_Q = new Float64Array([
  2.56852019228982242,
  1.87295284992346047,
  0.527905102951428412,
  0.0605183413124413191,
  0.00233520497626869185,
]);

const INV_SQRT_PI = 0.56418958354775628694807945156077;

function calerf(x: number, jint: 0 | 1 | 2): number {
  if (Number.isNaN(x)) return NaN;
  const y = Math.abs(x);
  let result = 0;

  if (y <= 0.46875) {
    const ysq = y > 1.11e-16 ? y * y : 0;
    let xnum = ERF_A[4]! * ysq;
    let xden = ysq;
    for (let i = 0; i < 3; i++) {
      xnum = (xnum + ERF_A[i]!) * ysq;
      xden = (xden + ERF_B[i]!) * ysq;
    }
    result = (x * (xnum + ERF_A[3]!)) / (xden + ERF_B[3]!);
    if (jint !== 0) result = 1 - result;
    if (jint === 2) result = Math.exp(ysq) * result;
    return result;
  } else if (y <= 4.0) {
    let xnum = ERFC_C[8]! * y;
    let xden = y;
    for (let i = 0; i < 7; i++) {
      xnum = (xnum + ERFC_C[i]!) * y;
      xden = (xden + ERFC_D[i]!) * y;
    }
    result = (xnum + ERFC_C[7]!) / (xden + ERFC_D[7]!);
    if (jint !== 2) {
      const ysq = Math.trunc(y * 16) / 16;
      const del = (y - ysq) * (y + ysq);
      result = Math.exp(-ysq * ysq) * Math.exp(-del) * result;
    }
  } else {
    if (jint !== 2 && y > 26.543) {
      result = 0;
    } else if (jint === 2 && y > 1e150) {
      result = INV_SQRT_PI / y;
    } else {
      const ysq = 1 / (y * y);
      let xnum = ERFC_P[5]! * ysq;
      let xden = ysq;
      for (let i = 0; i < 4; i++) {
        xnum = (xnum + ERFC_P[i]!) * ysq;
        xden = (xden + ERFC_Q[i]!) * ysq;
      }
      result = (ysq * (xnum + ERFC_P[4]!)) / (xden + ERFC_Q[4]!);
      result = (INV_SQRT_PI - result) / y;
      if (jint !== 2) {
        const ysq2 = Math.trunc(y * 16) / 16;
        const del = (y - ysq2) * (y + ysq2);
        result = Math.exp(-ysq2 * ysq2) * Math.exp(-del) * result;
      }
    }
  }

  if (jint === 0) {
    result = 0.5 - result + 0.5;
    if (x < 0) result = -result;
  } else if (jint === 1) {
    if (x < 0) result = 2 - result;
  } else {
    if (x < 0) {
      if (x < -26.628) {
        result = Infinity;
      } else {
        const ysq2 = Math.trunc(x * 16) / 16;
        const del = (x - ysq2) * (x + ysq2);
        result = 2 * Math.exp(ysq2 * ysq2) * Math.exp(del) - result;
      }
    }
  }
  return result;
}

/** Error function erf(x) accurate to < 1e-15. */
export function erf(x: number): number {
  return calerf(x, 0);
}

/** Complementary error function erfc(x) = 1 - erf(x), accurate in far tails to < 1e-15. */
export function erfc(x: number): number {
  return calerf(x, 1);
}

/** Scaled complementary error function erfcx(x) = exp(x^2) * erfc(x). */
export function erfcx(x: number): number {
  return calerf(x, 2);
}

// ============================================================================
// Regularized Incomplete Beta I_x(a, b) & Halley Inverse (< 1e-13)
// ============================================================================

/**
 * Evaluates the continued fraction part of I_x(a, b) via Modified Lentz's method.
 */
function betacf(x: number, a: number, b: number): number {
  const maxIter = Math.min(20000, Math.max(500, Math.ceil(10 * Math.sqrt(a + b) + 500)));
  const tol = 3e-16;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;

  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= maxIter; m++) {
    const m2 = 2 * m;
    // Even step
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;

    // Odd step
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) <= tol) break;
  }
  return h;
}

/**
 * Computes log(x^a * (1-x)^b / Beta(a, b)) accurately even for large a, b.
 */
function lnBetaPowerTerm(x: number, a: number, b: number): number {
  const lnX = Math.log(x);
  const ln1mX = x < 0.5 ? Math.log1p(-x) : Math.log(1 - x);
  if (a >= 10 && b >= 10) {
    // Use Stirling cancellation-free form:
    // a*ln(x) + b*ln(1-x) - lnBeta(a,b)
    // = a*ln(x*(a+b)/a) + b*ln((1-x)*(a+b)/b) + 0.5*ln(a*b/(a+b)) - LN_SQRT_2PI
    //   - delta(a) - delta(b) + delta(a+b)
    const ab = a + b;
    const pa = a / ab;
    const pb = b / ab;
    const termA =
      Math.abs(x - pa) < 0.25 * pa
        ? a * Math.log1p((x - pa) / pa)
        : a * (lnX - Math.log(pa));
    const termB =
      Math.abs(1 - x - pb) < 0.25 * pb
        ? b * Math.log1p((1 - x - pb) / pb)
        : b * (ln1mX - Math.log(pb));
    return (
      termA +
      termB +
      0.5 * Math.log((a * b) / ab) -
      LN_SQRT_2PI -
      stirlingDelta(a) -
      stirlingDelta(b) +
      stirlingDelta(ab)
    );
  }
  return a * lnX + b * ln1mX - lnBeta(a, b);
}

/**
 * Regularized incomplete beta function I_x(a, b).
 */
export function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (Number.isNaN(x) || Number.isNaN(a) || Number.isNaN(b) || a <= 0 || b <= 0) {
    return NaN;
  }
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  // Fast exact cases
  if (a === 1) return -Math.expm1(b * Math.log1p(-x));
  if (b === 1) return Math.pow(x, a);

  const lnFront = lnBetaPowerTerm(x, a, b);
  const bt = lnFront < -745 ? 0 : Math.exp(lnFront);

  if (x < (a + 1) / (a + b + 2)) {
    const val = (bt * betacf(x, a, b)) / a;
    return val > 1 ? 1 : val < 0 ? 0 : val;
  } else {
    const val = 1 - (bt * betacf(1 - x, b, a)) / b;
    return val > 1 ? 1 : val < 0 ? 0 : val;
  }
}

/**
 * Inverse regularized incomplete beta: solves I_x(a, b) = p for x in [0, 1].
 * Uses normal/power initial guess + safeguarded Halley's method (< 1e-13).
 */
export function inverseRegularizedIncompleteBeta(
  p: number,
  a: number,
  b: number,
): number {
  if (Number.isNaN(p) || Number.isNaN(a) || Number.isNaN(b) || a <= 0 || b <= 0) {
    return NaN;
  }
  if (p < 0 || p > 1) return NaN;
  if (p === 0) return 0;
  if (p === 1) return 1;

  // Exact closed-form cases
  if (a === 1) return -Math.expm1(Math.log1p(-p) / b);
  if (b === 1) return Math.pow(p, 1 / a);

  // Use symmetry when p > 0.5 for higher accuracy near 1
  if (p > 0.5) {
    return 1 - inverseRegularizedIncompleteBeta(1 - p, b, a);
  }

  // Initial guess (Press et al. / Majumder-Bhattacharjee / Gamma asymptotic)
  let x: number;
  if (a >= 1 && b >= 1) {
    // Abramowitz & Stegun 26.5.22 normal approximation
    const t = Math.sqrt(-2 * Math.log(p));
    const yp =
      t -
      (2.30753 + 0.27061 * t) / (1 + (0.99229 + 0.04481 * t) * t);
    const al = (yp * yp - 3) / 6;
    const h = 2 / (1 / (2 * a - 1) + 1 / (2 * b - 1));
    const w =
      (yp * Math.sqrt(h + al)) / h -
      (1 / (2 * b - 1) - 1 / (2 * a - 1)) * (al + 5 / 6 - 2 / (3 * h));
    x = a / (a + b * Math.exp(2 * w));
  } else if (a >= 1 && b < 1) {
    // Asymptotic Beta(a, b) -> a*(1 - X) ~ Gamma(b, 1): Q(b, (a + (b-1)/2)*(1-x)) = p
    const u = inverseRegularizedIncompleteGammaQ(b, p);
    const denom = a + 0.5 * (b - 1);
    x = Number.isFinite(u) && denom > 0 ? Math.exp(-u / denom) : 0.5;
  } else if (a < 1 && b >= 1) {
    // Asymptotic Beta(a, b) -> b*X ~ Gamma(a, 1): P(a, (b + (a-1)/2)*x) = p
    const u = inverseRegularizedIncompleteGammaP(a, p);
    const denom = b + 0.5 * (a - 1);
    x = Number.isFinite(u) && denom > 0 ? -Math.expm1(-u / denom) : 0.5;
  } else {
    const lna = Math.log(a / (a + b));
    const lnb = Math.log(b / (a + b));
    const t = Math.exp(a * lna) / a;
    const u = Math.exp(b * lnb) / b;
    const w = t + u;
    if (p < t / w) {
      x = Math.pow(a * w * p, 1 / a);
    } else {
      x = 1 - Math.pow(b * w * (1 - p), 1 / b);
    }
  }

  if (!Number.isFinite(x) || x <= 0) x = 1e-12;
  if (x >= 1) x = 1 - 1e-12;

  let lo = 0;
  let hi = 1;
  const a1 = a - 1;
  const b1 = b - 1;
  let prevWidth = 1;
  let slowCount = 0;

  for (let iter = 0; iter < 100; iter++) {
    const fx = regularizedIncompleteBeta(x, a, b) - p;
    if (fx === 0) return x;
    if (fx < 0) lo = x;
    else hi = x;

    const width = hi - lo;
    if (width <= 2 * EPS * Math.max(x, 1e-300)) {
      return 0.5 * (lo + hi);
    }

    // Derivative f'(x) = x^(a-1) * (1-x)^(b-1) / B(a,b), cancellation-free via lnBetaPowerTerm
    const ln1mX = x < 0.5 ? Math.log1p(-x) : Math.log(1 - x);
    const lnPdf = lnBetaPowerTerm(x, a, b) - Math.log(x) - ln1mX;
    const pdf = lnPdf < -700 ? 0 : Math.exp(lnPdf);

    let nextX: number;
    let usedBisection = false;
    if (pdf > 1e-300 && Number.isFinite(pdf)) {
      const w = fx / pdf;
      const d2Ratio = a1 / x - b1 / (1 - x);
      const hTerm = 0.5 * w * d2Ratio;
      // Only use Halley's correction strictly inside its local basin (|hTerm| < 0.5);
      // otherwise use Newton step so large |w| triggers bracket bisection instead of crawling.
      const useHalley = Math.abs(hTerm) < 0.5;
      const dx = useHalley ? w / (1 - hTerm) : w;
      nextX = x - dx;

      // Check convergence BEFORE bracket fallback so a converged root is never discarded.
      const stepTol = 2e-15 * Math.max(Math.abs(x), 1e-300);
      if (
        Math.abs(dx) <= stepTol &&
        Math.abs(fx) <= 1e-13 * Math.max(p, 1e-300)
      ) {
        return nextX >= lo && nextX <= hi ? nextX : x;
      }
      if (
        nextX === x &&
        useHalley &&
        Math.abs(fx) <= 1e-11 * Math.max(p, 1e-300)
      ) {
        return x;
      }

      if (!(nextX > lo && nextX < hi)) {
        nextX = 0.5 * (lo + hi);
        usedBisection = true;
      }
    } else {
      nextX = 0.5 * (lo + hi);
      usedBisection = true;
    }

    // Anti-stall guard: force bisection if bracket fails to contract
    if (!usedBisection) {
      if (width > 0.5 * prevWidth) {
        slowCount++;
        if (slowCount >= 3) {
          nextX = 0.5 * (lo + hi);
          slowCount = 0;
        }
      } else {
        slowCount = 0;
      }
    } else {
      slowCount = 0;
    }
    prevWidth = width;
    x = nextX;
  }

  return 0.5 * (lo + hi);
}

// ============================================================================
// Regularized Incomplete Gamma P(a, x), Q(a, x) & Halley Inverse (< 1e-13)
// ============================================================================

/**
 * Computes log(x^a * exp(-x) / Gamma(a)) accurately even for large a.
 */
function lnGammaPowerTerm(a: number, x: number): number {
  if (a >= 10) {
    // a*ln(x) - x - lnGamma(a)
    // = a*(ln(x/a) - (x/a - 1)) + 0.5*ln(a) - LN_SQRT_2PI - stirlingDelta(a)
    const u = (x - a) / a;
    const main =
      Math.abs(u) < 0.25
        ? a * (Math.log1p(u) - u)
        : a * (Math.log(x / a) - u);
    return main + 0.5 * Math.log(a) - LN_SQRT_2PI - stirlingDelta(a);
  }
  return a * Math.log(x) - x - lnGamma(a);
}

function gammaSeries(a: number, x: number): number {
  const maxIter = Math.min(20000, Math.max(1000, Math.ceil(12 * Math.sqrt(a) + 500)));
  const tol = 3e-16;
  let ap = a;
  let sum = 1 / a;
  let del = sum;
  for (let n = 1; n <= maxIter; n++) {
    ap += 1;
    del *= x / ap;
    sum += del;
    if (Math.abs(del) <= Math.abs(sum) * tol) break;
  }
  const lnPref = lnGammaPowerTerm(a, x);
  if (lnPref < -745) return 0;
  const val = sum * Math.exp(lnPref);
  return val > 1 ? 1 : val < 0 ? 0 : val;
}

function gammaCF(a: number, x: number): number {
  const maxIter = Math.min(20000, Math.max(1000, Math.ceil(12 * Math.sqrt(a) + 500)));
  const tol = 3e-16;
  let b = x + 1 - a;
  let c = 1 / FPMIN;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= maxIter; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = b + an / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) <= tol) break;
  }
  const lnPref = lnGammaPowerTerm(a, x);
  if (lnPref < -745) return 0;
  const val = h * Math.exp(lnPref);
  return val > 1 ? 1 : val < 0 ? 0 : val;
}

/**
 * Lower regularized incomplete gamma function P(a, x) = gamma(a, x) / Gamma(a).
 */
export function regularizedIncompleteGammaP(a: number, x: number): number {
  if (Number.isNaN(a) || Number.isNaN(x) || a <= 0) return NaN;
  if (x <= 0) return 0;
  if (x === Infinity) return 1;
  if (x < a + 1) {
    return gammaSeries(a, x);
  }
  return 1 - gammaCF(a, x);
}

/**
 * Upper regularized incomplete gamma function Q(a, x) = Gamma(a, x) / Gamma(a) = 1 - P(a, x).
 */
export function regularizedIncompleteGammaQ(a: number, x: number): number {
  if (Number.isNaN(a) || Number.isNaN(x) || a <= 0) return NaN;
  if (x <= 0) return 1;
  if (x === Infinity) return 0;
  if (x < a + 1) {
    return 1 - gammaSeries(a, x);
  }
  return gammaCF(a, x);
}

/**
 * Inverse of regularized incomplete gamma:
 * Given a > 0 and p in [0, 1], finds x >= 0 such that P(a, x) = p.
 */
export function inverseRegularizedIncompleteGammaP(a: number, p: number): number {
  if (Number.isNaN(a) || Number.isNaN(p) || a <= 0 || p < 0 || p > 1) return NaN;
  if (p === 0) return 0;
  if (p === 1) return Infinity;
  return inverseIncompleteGammaCore(a, p, 1 - p, p > 0.5);
}

/**
 * Inverse of upper regularized incomplete gamma:
 * Given a > 0 and q in [0, 1], finds x >= 0 such that Q(a, x) = q.
 */
export function inverseRegularizedIncompleteGammaQ(a: number, q: number): number {
  if (Number.isNaN(a) || Number.isNaN(q) || a <= 0 || q < 0 || q > 1) return NaN;
  if (q === 1) return 0;
  if (q === 0) return Infinity;
  return inverseIncompleteGammaCore(a, 1 - q, q, q < 0.5);
}

function inverseIncompleteGammaCore(
  a: number,
  p: number,
  q: number,
  useUpper: boolean,
): number {
  // Exact closed form for a = 1 (exponential)
  if (a === 1) {
    return useUpper ? -Math.log(q) : -Math.log1p(-p);
  }
  // Exact closed form for a = 0.5 (half-normal / chi2_1)
  // Still converges in 2 steps via Halley below.

  const a1 = a - 1;
  const gln = lnGamma(a);
  let x: number;

  if (a > 1) {
    // Wilson-Hilferty / Abramowitz & Stegun approximation
    const pp = useUpper ? q : p;
    const t = Math.sqrt(-2 * Math.log(pp));
    let z =
      t - (2.30753 + 0.27061 * t) / (1 + (0.99229 + 0.04481 * t) * t);
    if (!useUpper) z = -z;
    const c = 1 / (9 * a);
    const wh = 1 - c + z * Math.sqrt(c);
    x = wh > 0.01 ? a * wh * wh * wh : Math.exp((Math.log(p * a) + gln) / a);
  } else {
    const t = 1 - a * (0.253 + a * 0.12);
    if (p < t) {
      x = Math.pow(p / t, 1 / a);
    } else {
      x = 1 - Math.log(1 - (p - t) / (1 - t));
    }
  }

  if (!Number.isFinite(x) || x <= 0) {
    x = Math.max(1e-12, Math.exp((Math.log(Math.max(p, 1e-300) * a) + gln) / a));
  }

  // Establish safe bracket
  let lo = 0;
  let hi = Infinity;
  const target = useUpper ? q : p;
  let prevWidth = Infinity;
  let slowCount = 0;

  for (let iter = 0; iter < 100; iter++) {
    // f(x) = P(a,x) - p = q - Q(a,x) (monotone increasing in x)
    const fx = useUpper
      ? q - regularizedIncompleteGammaQ(a, x)
      : regularizedIncompleteGammaP(a, x) - p;

    if (fx === 0) return x;
    if (fx < 0) lo = x;
    else hi = x;

    const width = Number.isFinite(hi) ? hi - lo : Infinity;
    if (Number.isFinite(hi) && width <= 2 * EPS * Math.max(x, 1e-300)) {
      return 0.5 * (lo + hi);
    }

    // f'(x) = x^(a-1) * exp(-x) / Gamma(a)
    const lnPdf = lnGammaPowerTerm(a, x) - Math.log(x);
    const pdf = lnPdf < -700 ? 0 : Math.exp(lnPdf);

    let nextX: number;
    let usedBisection = false;
    if (pdf > 1e-300 && Number.isFinite(pdf)) {
      const w = fx / pdf;
      const d2Ratio = a1 / x - 1;
      const hTerm = 0.5 * w * d2Ratio;
      const useHalley = Math.abs(hTerm) < 0.5;
      const dx = useHalley ? w / (1 - hTerm) : w;
      nextX = x - dx;

      // Check convergence BEFORE bracket fallback so a converged root is never doubled/discarded.
      const stepTol = 2e-15 * Math.max(Math.abs(x), 1e-300);
      if (
        Math.abs(dx) <= stepTol &&
        Math.abs(fx) <= 1e-13 * Math.max(target, 1e-300)
      ) {
        return nextX >= lo && nextX <= hi ? nextX : x;
      }
      if (
        nextX === x &&
        useHalley &&
        Math.abs(fx) <= 1e-11 * Math.max(target, 1e-300)
      ) {
        return x;
      }

      if (!(nextX > lo && nextX < hi)) {
        if (Number.isFinite(hi)) {
          nextX = 0.5 * (lo + hi);
          usedBisection = true;
        } else {
          nextX = fx < 0 ? Math.max(x * 2, a + 2 * Math.sqrt(a)) : 0.5 * (lo + x);
          usedBisection = true;
        }
      }
    } else {
      if (Number.isFinite(hi)) {
        nextX = 0.5 * (lo + hi);
      } else {
        nextX = fx < 0 ? Math.max(x * 2, a + 2 * Math.sqrt(a)) : 0.5 * (lo + x);
      }
      usedBisection = true;
    }

    if (!usedBisection && Number.isFinite(hi)) {
      if (width > 0.5 * prevWidth) {
        slowCount++;
        if (slowCount >= 3) {
          nextX = 0.5 * (lo + hi);
          slowCount = 0;
        }
      } else {
        slowCount = 0;
      }
    } else {
      slowCount = 0;
    }
    prevWidth = width;
    x = nextX;
  }

  return Number.isFinite(hi) ? 0.5 * (lo + hi) : x;
}

// ============================================================================
// Compensated Accumulation & Numerical Helpers
// ============================================================================

/** Kahan-Babuska-Neumaier compensated sum. */
export function kahanSum(values: ArrayLike<number>): number {
  let sum = 0;
  let c = 0;
  for (let i = 0; i < values.length; i++) {
    const x = values[i]!;
    const t = sum + x;
    if (Math.abs(sum) >= Math.abs(x)) {
      c += sum - t + x;
    } else {
      c += x - t + sum;
    }
    sum = t;
  }
  return sum + c;
}

/** Shift-invariant compensated mean and sum of squared deviations M2. */
export function welfordMeanM2(values: ArrayLike<number>): {
  n: number;
  mean: number;
  m2: number;
} {
  const n = values.length;
  if (n === 0) return { n: 0, mean: NaN, m2: NaN };
  if (n === 1) return { n: 1, mean: values[0]!, m2: 0 };

  // Median-of-three anchor ensures shift-invariance and order-invariance on high-offset data
  const a0 = values[0]!;
  const am = values[n >> 1]!;
  const a1 = values[n - 1]!;
  let anchor: number;
  if ((a0 <= am && am <= a1) || (a1 <= am && am <= a0)) {
    anchor = am;
  } else if ((am <= a0 && a0 <= a1) || (a1 <= a0 && a0 <= am)) {
    anchor = a0;
  } else {
    anchor = a1;
  }

  // Pass 1: Kahan-Neumaier compensated sum of shifted values
  let sum = 0;
  let c = 0;
  for (let i = 0; i < n; i++) {
    const d = values[i]! - anchor;
    const t = sum + d;
    if (Math.abs(sum) >= Math.abs(d)) {
      c += sum - t + d;
    } else {
      c += d - t + sum;
    }
    sum = t;
  }
  const dMean = (sum + c) / n;

  // Pass 2: Compensated sum of squared centered residuals with two-pass correction
  let m2 = 0;
  let m2c = 0;
  let errSum = 0;
  for (let i = 0; i < n; i++) {
    const e = values[i]! - anchor - dMean;
    errSum += e;
    const e2 = e * e;
    const t = m2 + e2;
    if (Math.abs(m2) >= Math.abs(e2)) {
      m2c += m2 - t + e2;
    } else {
      m2c += e2 - t + m2;
    }
    m2 = t;
  }
  const finalM2 = Math.max(0, m2 + m2c - (errSum * errSum) / n);
  return { n, mean: anchor + dMean, m2: finalM2 };
}

/** Log-sum-exp over a Float64Array without overflow or underflow. */
export function logSumExp(values: ArrayLike<number>): number {
  const n = values.length;
  if (n === 0) return -Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = values[i]!;
    if (v > maxVal) maxVal = v;
  }
  if (!Number.isFinite(maxVal)) return maxVal;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += Math.exp(values[i]! - maxVal);
  }
  return maxVal + Math.log(sum);
}

/**
 * Brent's root-finding method on a bracket [a, b] where f(a) and f(b) have opposite signs.
 */
export function brentRoot(
  f: (x: number) => number,
  a: number,
  b: number,
  tol = 1e-13,
  maxIter = 120,
): number {
  let x0 = a;
  let x1 = b;
  let f0 = f(x0);
  let f1 = f(x1);
  if (f0 === 0) return x0;
  if (f1 === 0) return x1;
  if (f0 * f1 > 0) {
    throw new Error('brentRoot: root is not bracketed');
  }

  let x2 = x0;
  let f2 = f0;
  let d = x1 - x0;
  let e = d;

  for (let iter = 0; iter < maxIter; iter++) {
    if ((f1 > 0 && f2 > 0) || (f1 < 0 && f2 < 0)) {
      x2 = x0;
      f2 = f0;
      d = x1 - x0;
      e = d;
    }
    if (Math.abs(f2) < Math.abs(f1)) {
      x0 = x1;
      x1 = x2;
      x2 = x0;
      f0 = f1;
      f1 = f2;
      f2 = f0;
    }
    const tol1 = 2 * EPS * Math.abs(x1) + 0.5 * tol;
    const xm = 0.5 * (x2 - x1);
    if (Math.abs(xm) <= tol1 || f1 === 0) {
      return x1;
    }
    if (Math.abs(e) >= tol1 && Math.abs(f0) > Math.abs(f1)) {
      const s = f1 / f0;
      let p: number;
      let q: number;
      if (x0 === x2) {
        p = 2 * xm * s;
        q = 1 - s;
      } else {
        q = f0 / f2;
        const r = f1 / f2;
        p = s * (2 * xm * q * (q - r) - (x1 - x0) * (r - 1));
        q = (q - 1) * (r - 1) * (s - 1);
      }
      if (p > 0) q = -q;
      p = Math.abs(p);
      const min1 = 3 * xm * q - Math.abs(tol1 * q);
      const min2 = Math.abs(e * q);
      if (2 * p < (min1 < min2 ? min1 : min2)) {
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
    x0 = x1;
    f0 = f1;
    if (Math.abs(d) > tol1) {
      x1 += d;
    } else {
      x1 += xm >= 0 ? Math.abs(tol1) : -Math.abs(tol1);
    }
    f1 = f(x1);
  }
  return x1;
}

/**
 * Brent's 1D minimization on [ax, bx] without derivatives.
 */
export function brentMinimize(
  f: (x: number) => number,
  ax: number,
  bx: number,
  tol = 1e-11,
  maxIter = 150,
): { x: number; fx: number } {
  const CGOLD = 0.3819660112501051; // (3 - sqrt(5)) / 2
  let a = Math.min(ax, bx);
  let b = Math.max(ax, bx);
  let x = a + CGOLD * (b - a);
  let w = x;
  let v = x;
  let fx = f(x);
  let fw = fx;
  let fv = fx;
  let d = 0;
  let e = 0;

  for (let iter = 0; iter < maxIter; iter++) {
    const xm = 0.5 * (a + b);
    const tol1 = tol * Math.abs(x) + 1e-14;
    const tol2 = 2 * tol1;
    if (Math.abs(x - xm) <= tol2 - 0.5 * (b - a)) {
      return { x, fx };
    }
    let useGolden = true;
    if (Math.abs(e) > tol1) {
      const r = (x - w) * (fx - fv);
      let q = (x - v) * (fx - fw);
      let p = (x - v) * q - (x - w) * r;
      q = 2 * (q - r);
      if (q > 0) p = -p;
      q = Math.abs(q);
      const etemp = e;
      e = d;
      if (
        Math.abs(p) < Math.abs(0.5 * q * etemp) &&
        p > q * (a - x) &&
        p < q * (b - x)
      ) {
        d = p / q;
        const u = x + d;
        if (u - a < tol2 || b - u < tol2) {
          d = xm - x >= 0 ? tol1 : -tol1;
        }
        useGolden = false;
      }
    }
    if (useGolden) {
      e = x >= xm ? a - x : b - x;
      d = CGOLD * e;
    }
    const u = Math.abs(d) >= tol1 ? x + d : x + (d >= 0 ? tol1 : -tol1);
    const fu = f(u);
    if (fu <= fx) {
      if (u >= x) a = x;
      else b = x;
      v = w;
      fv = fw;
      w = x;
      fw = fx;
      x = u;
      fx = fu;
    } else {
      if (u < x) a = u;
      else b = u;
      if (fu <= fw || w === x) {
        v = w;
        fv = fw;
        w = u;
        fw = fu;
      } else if (fu <= fv || v === x || v === w) {
        v = u;
        fv = fu;
      }
    }
  }
  return { x, fx };
}

/**
 * Computes n-point Gauss-Legendre nodes and weights on [-1, 1] to machine precision.
 */
export function gaussLegendreNodesWeights(n: number): {
  nodes: Float64Array;
  weights: Float64Array;
} {
  const nodes = new Float64Array(n);
  const weights = new Float64Array(n);
  const m = Math.floor((n + 1) / 2);

  for (let i = 0; i < m; i++) {
    let z = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5));
    let pp = 0;
    for (let iter = 0; iter < 30; iter++) {
      let p1 = 1;
      let p2 = 0;
      for (let j = 1; j <= n; j++) {
        const p3 = p2;
        p2 = p1;
        p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j;
      }
      pp = (n * (z * p1 - p2)) / (z * z - 1);
      const z1 = z;
      z = z1 - p1 / pp;
      if (Math.abs(z - z1) <= 1e-15) break;
    }
    nodes[i] = -z;
    nodes[n - 1 - i] = z;
    const w = 2 / ((1 - z * z) * pp * pp);
    weights[i] = w;
    weights[n - 1 - i] = w;
  }
  return { nodes, weights };
}

/**
 * Computes n-point probabilist's Gauss-Hermite nodes and weights for
 * integral_{-inf}^{inf} f(z) * phi(z) dz = sum_i w_i * f(z_i).
 * Uses Newton's method on physicists' Hermite polynomials H_n(x), then maps
 * z = sqrt(2)*x, w = w_phys / sqrt(pi).
 */
export function gaussHermiteProbabilist(n: number): {
  nodes: Float64Array;
  weights: Float64Array;
} {
  const nodes = new Float64Array(n);
  const weights = new Float64Array(n);
  const m = Math.floor((n + 1) / 2);
  const PIM4 = 0.7511255444649425; // pi^(-1/4)
  let z = 0;

  for (let i = 0; i < m; i++) {
    if (i === 0) {
      z = Math.sqrt(2 * n + 1) - 1.85575 * Math.pow(2 * n + 1, -1 / 6);
    } else if (i === 1) {
      z -= (1.14 * Math.pow(n, 0.426)) / z;
    } else if (i === 2) {
      z = 1.86 * z - 0.86 * nodes[0]! / SQRT_2;
    } else if (i === 3) {
      z = 1.91 * z - 0.91 * nodes[1]! / SQRT_2;
    } else {
      z = 2 * z - nodes[i - 2]! / SQRT_2;
    }

    let pp = 0;
    for (let iter = 0; iter < 30; iter++) {
      let p1 = PIM4;
      let p2 = 0;
      for (let j = 1; j <= n; j++) {
        const p3 = p2;
        p2 = p1;
        p1 =
          z * Math.sqrt(2 / j) * p2 - Math.sqrt((j - 1) / j) * p3;
      }
      pp = Math.sqrt(2 * n) * p2;
      const z1 = z;
      z = z1 - p1 / pp;
      if (Math.abs(z - z1) <= 1e-15) break;
    }

    const zProb = z * SQRT_2;
    const wProb = (2 / (pp * pp)) * INV_SQRT_PI;
    nodes[i] = zProb;
    nodes[n - 1 - i] = -zProb;
    weights[i] = wProb;
    weights[n - 1 - i] = wProb;
  }
  return { nodes, weights };
}
