/**
 * Prism-standard pharmacology, enzyme kinetics, receptor binding, exponential/growth,
 * peak, and polynomial nonlinear regression equation catalog (43 built-in models)
 * plus custom AST-backed user equation builder.
 *
 * Every equation supplies:
 *  - Overflow-safe evaluation (`Float64`-clean across 12+ orders of magnitude)
 *  - Closed-form data-driven initial parameter estimation
 *  - Deterministic multi-start perturbation seeds (zero randomness)
 *  - Sensible physical parameter bounds & derived parameters (EC50, IC50, HalfLife, etc.)
 *
 * Zero DOM / zero Node-only imports; zero `eval` / `Function`.
 */

import {
  CustomExpressionError,
  compileAstEvaluator,
  extractParameterNames,
  parseExpression,
} from './custom-ast.js';

export type EquationCategory =
  | 'dose_response'
  | 'enzyme_kinetics'
  | 'receptor_binding'
  | 'exponential_growth'
  | 'peaks'
  | 'linear_polynomial'
  | 'custom';

export interface ParameterSpec {
  readonly name: string;
  readonly description: string;
  readonly defaultMin?: number;
  readonly defaultMax?: number;
  readonly defaultFixedValue?: number;
  readonly isConstantByDefault?: boolean;
  readonly positive?: boolean;
}

export interface EquationDefinition {
  readonly id: string;
  readonly name: string;
  readonly category: EquationCategory;
  readonly formula: string;
  readonly parameters: readonly ParameterSpec[];
  readonly evaluate: (x: number, params: ArrayLike<number>) => number;
  readonly jacobian?: (x: number, params: ArrayLike<number>, out: Float64Array) => void;
  readonly initialGuess: (
    x: ArrayLike<number>,
    y: ArrayLike<number>,
    overrides?: Readonly<Record<string, number>>,
  ) => number[];
  readonly multiStartSeeds?: (
    x: ArrayLike<number>,
    y: ArrayLike<number>,
    baseGuess: readonly number[],
  ) => number[][];
  readonly derivedParameters?: (
    params: Readonly<Record<string, number>>,
  ) => Record<string, number>;
}

export interface CustomEquationSpec {
  readonly id?: string;
  readonly name?: string;
  readonly expression: string;
  readonly independentVar?: string;
  readonly parameterOrder?: readonly string[];
  readonly initialGuesses?: Readonly<Record<string, number>>;
  readonly bounds?: Readonly<Record<string, { min?: number; max?: number }>>;
}

// ---------- Overflow-safe mathematical building blocks ----------

/** Stable log(1 + exp(t)) avoiding overflow for large positive t. */
export function log1pExp(t: number): number {
  if (t > 35) return t;
  if (t < -35) return Math.exp(t);
  return t > 0 ? t + Math.log1p(Math.exp(-t)) : Math.log1p(Math.exp(t));
}

/** Stable logistic sigmoid 1 / (1 + exp(-t)). */
export function sigmoid(t: number): number {
  if (t >= 0) {
    const z = Math.exp(-Math.min(t, 700));
    return 1 / (1 + z);
  }
  const z = Math.exp(Math.max(t, -700));
  return z / (1 + z);
}

/** Stable 1 / (1 + 10^exponent). */
export function invOnePlusPow10(exponent: number): number {
  return sigmoid(-exponent * Math.LN10);
}

/** Stable log10(2^(1/S) - 1) avoiding expm1 overflow for small S (< ~9.77e-4). */
function log10TwoPowInvSMinus1(s: number): number {
  if (!(s > 0)) return Number.NaN;
  const t = Math.LN2 / s;
  if (t > 35) return t / Math.LN10;
  const v = Math.expm1(t);
  return v > 0 ? Math.log10(v) : Number.NaN;
}

/** Stable 1 / (1 + 10^exponent)^S for S > 0. */
export function invOnePlusPow10PowS(exponent: number, s: number): number {
  if (!(s > 0)) return Number.NaN;
  const t = exponent * Math.LN10;
  return Math.exp(-s * log1pExp(t));
}

/** Safe Math.exp clamped so exp never overflows to Infinity during trial steps. */
export function safeExp(t: number): number {
  if (t > 700) return Math.exp(700);
  if (t < -700) return 0;
  return Math.exp(t);
}

// ---------- Data summary helpers for closed-form initializers ----------

interface SortedDataSummary {
  readonly xs: number[];
  readonly ys: number[];
  readonly xMin: number;
  readonly xMax: number;
  readonly xSpan: number;
  readonly xMedian: number;
  readonly xQ25: number;
  readonly xQ75: number;
  readonly yMin: number;
  readonly yMax: number;
  readonly ySpan: number;
  readonly yLowX: number;
  readonly yHighX: number;
  readonly peakX: number;
  readonly peakY: number;
}

function medianSorted(arr: readonly number[]): number {
  const n = arr.length;
  if (n === 0) return 0;
  const mid = n >> 1;
  return n % 2 === 1 ? arr[mid]! : 0.5 * (arr[mid - 1]! + arr[mid]!);
}

function summarizeXY(x: ArrayLike<number>, y: ArrayLike<number>): SortedDataSummary {
  const pairs: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < x.length; i++) {
    const xi = x[i]!;
    const yi = y[i]!;
    if (Number.isFinite(xi) && Number.isFinite(yi)) {
      pairs.push({ x: xi, y: yi });
    }
  }
  if (pairs.length === 0) {
    return {
      xs: [0],
      ys: [0],
      xMin: 0,
      xMax: 1,
      xSpan: 1,
      xMedian: 0.5,
      xQ25: 0.25,
      xQ75: 0.75,
      yMin: 0,
      yMax: 1,
      ySpan: 1,
      yLowX: 0,
      yHighX: 1,
      peakX: 0.5,
      peakY: 1,
    };
  }

  pairs.sort((a, b) => a.x - b.x);
  const n = pairs.length;
  const xs = pairs.map((p) => p.x);
  const ys = pairs.map((p) => p.y);

  let yMin = Infinity;
  let yMax = -Infinity;
  let peakX = xs[0]!;
  let peakY = -Infinity;
  for (let i = 0; i < n; i++) {
    const yi = ys[i]!;
    if (yi < yMin) yMin = yi;
    if (yi > yMax) {
      yMax = yi;
      peakY = yi;
      peakX = xs[i]!;
    }
  }

  const edgeCount = Math.max(1, Math.min(3, Math.ceil(n * 0.15)));
  let sumLow = 0;
  let sumHigh = 0;
  for (let i = 0; i < edgeCount; i++) {
    sumLow += ys[i]!;
    sumHigh += ys[n - 1 - i]!;
  }
  const yLowX = sumLow / edgeCount;
  const yHighX = sumHigh / edgeCount;

  const xMin = xs[0]!;
  const xMax = xs[n - 1]!;
  const xSpan = Math.max(xMax - xMin, 1e-9);
  const xMedian = medianSorted(xs);
  const xQ25 = xs[Math.floor((n - 1) * 0.25)]!;
  const xQ75 = xs[Math.floor((n - 1) * 0.75)]!;
  const ySpan = Math.max(yMax - yMin, 1e-9);

  return {
    xs,
    ys,
    xMin,
    xMax,
    xSpan,
    xMedian,
    xQ25,
    xQ75,
    yMin,
    yMax,
    ySpan,
    yLowX,
    yHighX,
    peakX,
    peakY,
  };
}

/**
 * Bin replicate X values (exact or near-identical) and interpolate the X coordinate
 * where Y crosses `targetY`. Falls back to the X of the closest Y observation.
 */
function interpolateXAtY(summary: SortedDataSummary, targetY: number): {
  xCross: number;
  localSlope: number;
} {
  const { xs, ys, xMedian, xSpan, yHighX, yLowX } = summary;
  const n = xs.length;
  if (n < 2) {
    return { xCross: xMedian, localSlope: (yHighX - yLowX) / xSpan };
  }

  // Average replicates at identical X values
  const bx: number[] = [];
  const by: number[] = [];
  const epsX = xSpan * 1e-9;
  let i = 0;
  while (i < n) {
    let j = i + 1;
    let sumY = ys[i]!;
    let sumX = xs[i]!;
    while (j < n && Math.abs(xs[j]! - xs[i]!) <= epsX) {
      sumX += xs[j]!;
      sumY += ys[j]!;
      j++;
    }
    const cnt = j - i;
    bx.push(sumX / cnt);
    by.push(sumY / cnt);
    i = j;
  }

  const m = bx.length;
  for (let k = 0; k < m - 1; k++) {
    const y0 = by[k]!;
    const y1 = by[k + 1]!;
    if ((y0 - targetY) * (y1 - targetY) <= 0 && y0 !== y1) {
      const frac = (targetY - y0) / (y1 - y0);
      const dx = bx[k + 1]! - bx[k]!;
      const xCross = bx[k]! + frac * dx;
      const localSlope = dx > 0 ? (y1 - y0) / dx : 0;
      return { xCross, localSlope };
    }
  }

  // Fallback: closest binned point
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let k = 0; k < m; k++) {
    const d = Math.abs(by[k]! - targetY);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = k;
    }
  }
  const lo = Math.max(0, bestIdx - 1);
  const hi = Math.min(m - 1, bestIdx + 1);
  const dx = bx[hi]! - bx[lo]!;
  const localSlope = dx > 0 ? (by[hi]! - by[lo]!) / dx : (yHighX - yLowX) / xSpan;
  return { xCross: bx[bestIdx]!, localSlope };
}

function estimateSigmoidLogGuess(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  preferSign: 1 | -1,
): { bottom: number; top: number; logEC50: number; hillSlope: number; summary: SortedDataSummary } {
  const s = summarizeXY(x, y);
  const bottom = s.yMin;
  const top = s.yMax > s.yMin ? s.yMax : s.yMin + 1;
  const yMid = 0.5 * (bottom + top);
  const { xCross, localSlope } = interpolateXAtY(s, yMid);
  const rawHill = (4 * localSlope) / ((top - bottom) * Math.LN10);
  let hillSlope = Number.isFinite(rawHill) && Math.abs(rawHill) > 0.05 ? rawHill : preferSign;
  // Clamp initial Hill slope magnitude so initial Jacobian is well-conditioned
  const sign = preferSign;
  if (Math.sign(hillSlope) !== sign) {
    hillSlope = sign * Math.min(3, Math.max(0.5, Math.abs(hillSlope)));
  } else {
    hillSlope = sign * Math.min(4, Math.max(0.3, Math.abs(hillSlope)));
  }
  return { bottom, top, logEC50: xCross, hillSlope, summary: s };
}

function estimateHyperbolaGuess(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
): { vmax: number; km: number; summary: SortedDataSummary } {
  const s = summarizeXY(x, y);
  const vmax = Math.max(s.yMax * 1.08, 1e-6);
  const { xCross } = interpolateXAtY(s, 0.5 * vmax);
  const positiveXs = s.xs.filter((v) => v > 0);
  const fallbackKm = positiveXs.length > 0 ? medianSorted(positiveXs) : Math.max(s.xSpan * 0.25, 1e-3);
  const km = xCross > 0 ? xCross : fallbackKm;
  return { vmax, km: Math.max(km, 1e-12), summary: s };
}

function estimateDecayK(
  s: SortedDataSummary,
  y0: number,
  plateau: number,
): number {
  const spanY = y0 - plateau;
  if (Math.abs(spanY) < 1e-12) {
    return Math.LN2 / Math.max(0.25 * s.xSpan, 1e-9);
  }
  const target = plateau + 0.5 * spanY;
  const { xCross } = interpolateXAtY(s, target);
  const halfX = xCross - s.xMin;
  if (halfX > 1e-12 && halfX < s.xSpan * 2) {
    return Math.LN2 / halfX;
  }
  return Math.LN2 / Math.max(0.25 * s.xSpan, 1e-9);
}

function estimateLinearOLS(x: ArrayLike<number>, y: ArrayLike<number>): { slope: number; intercept: number } {
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i]!;
    const yi = y[i]!;
    if (Number.isFinite(xi) && Number.isFinite(yi)) {
      sx += xi;
      sy += yi;
      n++;
    }
  }
  if (n < 2) return { slope: 0, intercept: n === 1 ? sy : 0 };
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i]!;
    const yi = y[i]!;
    if (Number.isFinite(xi) && Number.isFinite(yi)) {
      const dx = xi - mx;
      sxx += dx * dx;
      sxy += dx * (yi - my);
    }
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  return { slope, intercept: my - slope * mx };
}

function applyOverrides(
  params: readonly ParameterSpec[],
  guess: number[],
  overrides?: Readonly<Record<string, number>>,
): number[] {
  if (!overrides) return guess;
  const out = guess.slice();
  for (let i = 0; i < params.length; i++) {
    const name = params[i]!.name;
    const v = overrides[name];
    if (v !== undefined && Number.isFinite(v)) {
      out[i] = v;
    }
  }
  return out;
}

// ---------- Built-in Prism-Standard Equation Catalog (43 models) ----------

const EQUATIONS_LIST: readonly EquationDefinition[] = [
  // ==================== 1. DOSE-RESPONSE ====================
  {
    id: 'dose_response_4pl_log_agonist',
    name: 'log(agonist) vs. response — Variable slope (4PL)',
    category: 'dose_response',
    formula: 'Y = Bottom + (Top - Bottom) / (1 + 10^((LogEC50 - X) * HillSlope))',
    parameters: [
      { name: 'Bottom', description: 'Lower asymptote plateau' },
      { name: 'Top', description: 'Upper asymptote plateau' },
      { name: 'LogEC50', description: 'Log10 concentration giving half-maximal response' },
      { name: 'HillSlope', description: 'Hill slope (steepness)' },
    ],
    evaluate: (x, p) => p[0]! + (p[1]! - p[0]!) * invOnePlusPow10((p[2]! - x) * p[3]!),
    initialGuess: (x, y, ov) => {
      const g = estimateSigmoidLogGuess(x, y, 1);
      return applyOverrides(
        EQUATION_CATALOG.dose_response_4pl_log_agonist!.parameters,
        [g.bottom, g.top, g.logEC50, g.hillSlope],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      const ec50s = [s.xQ25, base[2]!, s.xQ75];
      const hills = [0.5 * base[3]!, base[3]!, 2.2 * base[3]!];
      const seeds: number[][] = [];
      for (const ec of ec50s) {
        for (const h of hills) {
          seeds.push([base[0]!, base[1]!, ec, h]);
        }
      }
      return seeds;
    },
    derivedParameters: (p) => ({
      EC50: Math.pow(10, p.LogEC50!),
      Span: p.Top! - p.Bottom!,
    }),
  },
  {
    id: 'dose_response_4pl_log_inhibitor',
    name: 'log(inhibitor) vs. response — Variable slope (4PL)',
    category: 'dose_response',
    formula: 'Y = Bottom + (Top - Bottom) / (1 + 10^((LogIC50 - X) * HillSlope))',
    parameters: [
      { name: 'Bottom', description: 'Lower asymptote plateau' },
      { name: 'Top', description: 'Upper asymptote plateau' },
      { name: 'LogIC50', description: 'Log10 inhibitor concentration giving 50% inhibition' },
      { name: 'HillSlope', description: 'Hill slope (typically negative for inhibition)' },
    ],
    evaluate: (x, p) => p[0]! + (p[1]! - p[0]!) * invOnePlusPow10((p[2]! - x) * p[3]!),
    initialGuess: (x, y, ov) => {
      const g = estimateSigmoidLogGuess(x, y, -1);
      return applyOverrides(
        EQUATION_CATALOG.dose_response_4pl_log_inhibitor!.parameters,
        [g.bottom, g.top, g.logEC50, g.hillSlope],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      const ic50s = [s.xQ25, base[2]!, s.xQ75];
      const hills = [0.5 * base[3]!, base[3]!, 2.2 * base[3]!];
      const seeds: number[][] = [];
      for (const ic of ic50s) {
        for (const h of hills) {
          seeds.push([base[0]!, base[1]!, ic, h]);
        }
      }
      return seeds;
    },
    derivedParameters: (p) => ({
      IC50: Math.pow(10, p.LogIC50!),
      Span: p.Top! - p.Bottom!,
    }),
  },
  {
    id: 'dose_response_3pl_log_agonist',
    name: 'log(agonist) vs. response (3PL, HillSlope = +1)',
    category: 'dose_response',
    formula: 'Y = Bottom + (Top - Bottom) / (1 + 10^(LogEC50 - X))',
    parameters: [
      { name: 'Bottom', description: 'Lower plateau' },
      { name: 'Top', description: 'Upper plateau' },
      { name: 'LogEC50', description: 'Log10 EC50' },
    ],
    evaluate: (x, p) => p[0]! + (p[1]! - p[0]!) * invOnePlusPow10(p[2]! - x),
    initialGuess: (x, y, ov) => {
      const g = estimateSigmoidLogGuess(x, y, 1);
      return applyOverrides(
        EQUATION_CATALOG.dose_response_3pl_log_agonist!.parameters,
        [g.bottom, g.top, g.logEC50],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      return [
        [base[0]!, base[1]!, s.xQ25],
        [base[0]!, base[1]!, base[2]!],
        [base[0]!, base[1]!, s.xQ75],
      ];
    },
    derivedParameters: (p) => ({
      EC50: Math.pow(10, p.LogEC50!),
      Span: p.Top! - p.Bottom!,
    }),
  },
  {
    id: 'dose_response_3pl_log_inhibitor',
    name: 'log(inhibitor) vs. response (3PL, HillSlope = -1)',
    category: 'dose_response',
    formula: 'Y = Bottom + (Top - Bottom) / (1 + 10^(X - LogIC50))',
    parameters: [
      { name: 'Bottom', description: 'Lower plateau' },
      { name: 'Top', description: 'Upper plateau' },
      { name: 'LogIC50', description: 'Log10 IC50' },
    ],
    evaluate: (x, p) => p[0]! + (p[1]! - p[0]!) * invOnePlusPow10(x - p[2]!),
    initialGuess: (x, y, ov) => {
      const g = estimateSigmoidLogGuess(x, y, -1);
      return applyOverrides(
        EQUATION_CATALOG.dose_response_3pl_log_inhibitor!.parameters,
        [g.bottom, g.top, g.logEC50],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      return [
        [base[0]!, base[1]!, s.xQ25],
        [base[0]!, base[1]!, base[2]!],
        [base[0]!, base[1]!, s.xQ75],
      ];
    },
    derivedParameters: (p) => ({
      IC50: Math.pow(10, p.LogIC50!),
      Span: p.Top! - p.Bottom!,
    }),
  },
  {
    id: 'dose_response_4pl_normalized_agonist',
    name: 'log(agonist) vs. normalized response — Variable slope',
    category: 'dose_response',
    formula: 'Y = 100 / (1 + 10^((LogEC50 - X) * HillSlope))',
    parameters: [
      { name: 'LogEC50', description: 'Log10 EC50' },
      { name: 'HillSlope', description: 'Hill slope' },
    ],
    evaluate: (x, p) => 100 * invOnePlusPow10((p[0]! - x) * p[1]!),
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const { xCross, localSlope } = interpolateXAtY(s, 50);
      const rawHill = (4 * localSlope) / (100 * Math.LN10);
      const hill = rawHill > 0.1 ? Math.min(4, rawHill) : 1.0;
      return applyOverrides(
        EQUATION_CATALOG.dose_response_4pl_normalized_agonist!.parameters,
        [xCross, hill],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      const seeds: number[][] = [];
      for (const ec of [s.xQ25, base[0]!, s.xQ75]) {
        for (const h of [0.5, base[1]!, 2.0]) {
          seeds.push([ec, h]);
        }
      }
      return seeds;
    },
    derivedParameters: (p) => ({ EC50: Math.pow(10, p.LogEC50!) }),
  },
  {
    id: 'dose_response_4pl_normalized_inhibitor',
    name: 'log(inhibitor) vs. normalized response — Variable slope',
    category: 'dose_response',
    formula: 'Y = 100 / (1 + 10^((LogIC50 - X) * HillSlope))',
    parameters: [
      { name: 'LogIC50', description: 'Log10 IC50' },
      { name: 'HillSlope', description: 'Hill slope (negative for inhibition)' },
    ],
    evaluate: (x, p) => 100 * invOnePlusPow10((p[0]! - x) * p[1]!),
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const { xCross, localSlope } = interpolateXAtY(s, 50);
      const rawHill = (4 * localSlope) / (100 * Math.LN10);
      const hill = rawHill < -0.1 ? Math.max(-4, rawHill) : -1.0;
      return applyOverrides(
        EQUATION_CATALOG.dose_response_4pl_normalized_inhibitor!.parameters,
        [xCross, hill],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      const seeds: number[][] = [];
      for (const ic of [s.xQ25, base[0]!, s.xQ75]) {
        for (const h of [-0.5, base[1]!, -2.0]) {
          seeds.push([ic, h]);
        }
      }
      return seeds;
    },
    derivedParameters: (p) => ({ IC50: Math.pow(10, p.LogIC50!) }),
  },
  {
    id: 'dose_response_3pl_normalized_agonist',
    name: 'log(agonist) vs. normalized response',
    category: 'dose_response',
    formula: 'Y = 100 / (1 + 10^(LogEC50 - X))',
    parameters: [{ name: 'LogEC50', description: 'Log10 EC50' }],
    evaluate: (x, p) => 100 * invOnePlusPow10(p[0]! - x),
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const { xCross } = interpolateXAtY(s, 50);
      return applyOverrides(
        EQUATION_CATALOG.dose_response_3pl_normalized_agonist!.parameters,
        [xCross],
        ov,
      );
    },
    derivedParameters: (p) => ({ EC50: Math.pow(10, p.LogEC50!) }),
  },
  {
    id: 'dose_response_3pl_normalized_inhibitor',
    name: 'log(inhibitor) vs. normalized response',
    category: 'dose_response',
    formula: 'Y = 100 / (1 + 10^(X - LogIC50))',
    parameters: [{ name: 'LogIC50', description: 'Log10 IC50' }],
    evaluate: (x, p) => 100 * invOnePlusPow10(x - p[0]!),
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const { xCross } = interpolateXAtY(s, 50);
      return applyOverrides(
        EQUATION_CATALOG.dose_response_3pl_normalized_inhibitor!.parameters,
        [xCross],
        ov,
      );
    },
    derivedParameters: (p) => ({ IC50: Math.pow(10, p.LogIC50!) }),
  },
  {
    id: 'dose_response_4pl_linear_agonist',
    name: '[Agonist] vs. response — Variable slope (4PL)',
    category: 'dose_response',
    formula: 'Y = Bottom + (Top - Bottom) / (1 + (EC50 / X)^HillSlope)',
    parameters: [
      { name: 'Bottom', description: 'Lower asymptote plateau' },
      { name: 'Top', description: 'Upper asymptote plateau' },
      { name: 'EC50', description: 'Concentration producing half-maximal effect', defaultMin: 1e-15, positive: true },
      { name: 'HillSlope', description: 'Hill slope', defaultMin: 1e-6, positive: true },
    ],
    evaluate: (x, p) => {
      const bottom = p[0]!;
      const top = p[1]!;
      const ec50 = p[2]!;
      const h = p[3]!;
      if (!(ec50 > 0)) return Number.NaN;
      if (x <= 0) return h >= 0 ? bottom : top;
      const t = h * (Math.log(ec50) - Math.log(x));
      return bottom + (top - bottom) * sigmoid(-t);
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const bottom = s.yMin;
      const top = s.yMax > s.yMin ? s.yMax : s.yMin + 1;
      const { xCross } = interpolateXAtY(s, 0.5 * (bottom + top));
      const posX = s.xs.filter((v) => v > 0);
      const ec50 = xCross > 0 ? xCross : posX.length > 0 ? medianSorted(posX) : 1;
      return applyOverrides(
        EQUATION_CATALOG.dose_response_4pl_linear_agonist!.parameters,
        [bottom, top, Math.max(ec50, 1e-12), 1.0],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const ec = Math.max(base[2]!, 1e-12);
      const seeds: number[][] = [];
      for (const mult of [0.2, 1.0, 5.0]) {
        for (const h of [0.6, 1.2, 2.5]) {
          seeds.push([base[0]!, base[1]!, ec * mult, h]);
        }
      }
      return seeds;
    },
    derivedParameters: (p) => ({
      LogEC50: Math.log10(p.EC50!),
      Span: p.Top! - p.Bottom!,
    }),
  },
  {
    id: 'dose_response_4pl_linear_inhibitor',
    name: '[Inhibitor] vs. response — Variable slope (4PL)',
    category: 'dose_response',
    formula: 'Y = Bottom + (Top - Bottom) / (1 + (X / IC50)^HillSlope)',
    parameters: [
      { name: 'Bottom', description: 'Lower asymptote plateau' },
      { name: 'Top', description: 'Upper asymptote plateau' },
      { name: 'IC50', description: 'Concentration producing 50% inhibition', defaultMin: 1e-15, positive: true },
      { name: 'HillSlope', description: 'Hill slope (positive magnitude)', defaultMin: 1e-6, positive: true },
    ],
    evaluate: (x, p) => {
      const bottom = p[0]!;
      const top = p[1]!;
      const ic50 = p[2]!;
      const h = p[3]!;
      if (!(ic50 > 0)) return Number.NaN;
      if (x <= 0) return h >= 0 ? top : bottom;
      const t = h * (Math.log(x) - Math.log(ic50));
      return bottom + (top - bottom) * sigmoid(-t);
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const bottom = s.yMin;
      const top = s.yMax > s.yMin ? s.yMax : s.yMin + 1;
      const { xCross } = interpolateXAtY(s, 0.5 * (bottom + top));
      const posX = s.xs.filter((v) => v > 0);
      const ic50 = xCross > 0 ? xCross : posX.length > 0 ? medianSorted(posX) : 1;
      return applyOverrides(
        EQUATION_CATALOG.dose_response_4pl_linear_inhibitor!.parameters,
        [bottom, top, Math.max(ic50, 1e-12), 1.0],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const ic = Math.max(base[2]!, 1e-12);
      const seeds: number[][] = [];
      for (const mult of [0.2, 1.0, 5.0]) {
        for (const h of [0.6, 1.2, 2.5]) {
          seeds.push([base[0]!, base[1]!, ic * mult, h]);
        }
      }
      return seeds;
    },
    derivedParameters: (p) => ({
      LogIC50: Math.log10(p.IC50!),
      Span: p.Top! - p.Bottom!,
    }),
  },
  {
    id: 'dose_response_5pl',
    name: 'Asymmetric sigmoidal (5PL, Log X)',
    category: 'dose_response',
    formula:
      'LogXb = LogEC50 + log10(2^(1/S) - 1) / HillSlope; Y = Bottom + (Top - Bottom) / (1 + 10^((LogXb - X) * HillSlope))^S',
    parameters: [
      { name: 'Bottom', description: 'Lower plateau' },
      { name: 'Top', description: 'Upper plateau' },
      { name: 'LogEC50', description: 'Log10 concentration at exact half-maximal response' },
      { name: 'HillSlope', description: 'Slope parameter' },
      { name: 'S', description: 'Asymmetry factor (S = 1 reduces to 4PL)', defaultMin: 1e-4, defaultMax: 1e4, positive: true },
    ],
    evaluate: (x, p) => {
      const bottom = p[0]!;
      const top = p[1]!;
      const logEC50 = p[2]!;
      const hill = p[3]!;
      const s = p[4]!;
      if (!(s > 0) || Math.abs(hill) < 1e-12) return Number.NaN;
      const log10Term = log10TwoPowInvSMinus1(s);
      if (!Number.isFinite(log10Term)) return Number.NaN;
      const logXb = logEC50 + log10Term / hill;
      return bottom + (top - bottom) * invOnePlusPow10PowS((logXb - x) * hill, s);
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const preferSign: 1 | -1 = s.yHighX >= s.yLowX ? 1 : -1;
      const g = estimateSigmoidLogGuess(x, y, preferSign);
      return applyOverrides(
        EQUATION_CATALOG.dose_response_5pl!.parameters,
        [g.bottom, g.top, g.logEC50, g.hillSlope, 1.0],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      const seeds: number[][] = [];
      for (const ec of [s.xQ25, base[2]!, s.xQ75]) {
        for (const asym of [0.35, 1.0, 2.8]) {
          seeds.push([base[0]!, base[1]!, ec, base[3]!, asym]);
        }
      }
      seeds.push([base[0]!, base[1]!, base[2]!, 0.5 * base[3]!, 1.0]);
      seeds.push([base[0]!, base[1]!, base[2]!, 2.0 * base[3]!, 1.0]);
      return seeds;
    },
    derivedParameters: (p) => {
      const s = p.S!;
      const hill = p.HillSlope!;
      const log10Term = log10TwoPowInvSMinus1(s);
      const logXb =
        s > 0 && Math.abs(hill) > 1e-12 && Number.isFinite(log10Term)
          ? p.LogEC50! + log10Term / hill
          : Number.NaN;
      return {
        EC50: Math.pow(10, p.LogEC50!),
        Span: p.Top! - p.Bottom!,
        LogXb: logXb,
      };
    },
  },
  {
    id: 'dose_response_biphasic',
    name: 'Biphasic dose-response',
    category: 'dose_response',
    formula:
      'Y = Bottom + (Top - Bottom) * (Frac / (1 + 10^((LogEC50_1 - X) * nH1)) + (1 - Frac) / (1 + 10^((LogEC50_2 - X) * nH2)))',
    parameters: [
      { name: 'Bottom', description: 'Lower plateau' },
      { name: 'Top', description: 'Upper plateau' },
      { name: 'Frac', description: 'Fraction of response from high-affinity phase', defaultMin: 0, defaultMax: 1 },
      { name: 'LogEC50_1', description: 'Log10 EC50 of first phase' },
      { name: 'LogEC50_2', description: 'Log10 EC50 of second phase' },
      { name: 'nH1', description: 'Hill slope of first phase' },
      { name: 'nH2', description: 'Hill slope of second phase' },
    ],
    evaluate: (x, p) => {
      const bottom = p[0]!;
      const top = p[1]!;
      const frac = p[2]!;
      const part1 = frac * invOnePlusPow10((p[3]! - x) * p[5]!);
      const part2 = (1 - frac) * invOnePlusPow10((p[4]! - x) * p[6]!);
      return bottom + (top - bottom) * (part1 + part2);
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const sign = s.yHighX >= s.yLowX ? 1 : -1;
      return applyOverrides(
        EQUATION_CATALOG.dose_response_biphasic!.parameters,
        [s.yMin, s.yMax, 0.5, s.xQ25, s.xQ75, sign, sign],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      return [
        base.slice(),
        [base[0]!, base[1]!, 0.3, s.xMin + 0.25 * s.xSpan, s.xMin + 0.75 * s.xSpan, base[5]!, base[6]!],
        [base[0]!, base[1]!, 0.7, s.xMin + 0.3 * s.xSpan, s.xMin + 0.8 * s.xSpan, base[5]!, base[6]!],
      ];
    },
    derivedParameters: (p) => ({
      EC50_1: Math.pow(10, p.LogEC50_1!),
      EC50_2: Math.pow(10, p.LogEC50_2!),
    }),
  },
  {
    id: 'dose_response_bell_shaped',
    name: 'Bell-shaped dose-response',
    category: 'dose_response',
    formula:
      'Y = Dip + (Plateau1 - Dip) / (1 + 10^((LogEC50_1 - X) * nH1)) + (Plateau2 - Dip) / (1 + 10^((X - LogEC50_2) * nH2))',
    parameters: [
      { name: 'Plateau1', description: 'Left-side plateau' },
      { name: 'Plateau2', description: 'Right-side plateau' },
      { name: 'Dip', description: 'Peak or trough value between phases' },
      { name: 'LogEC50_1', description: 'Log10 EC50 of first limb' },
      { name: 'LogEC50_2', description: 'Log10 EC50 of second limb' },
      { name: 'nH1', description: 'Slope of first limb (<= 0 for Plateau1 -> Dip)', defaultMax: 0 },
      { name: 'nH2', description: 'Slope of second limb (<= 0 for Dip -> Plateau2)', defaultMax: 0 },
    ],
    evaluate: (x, p) => {
      // Enforce non-crossing limbs (LogEC50_1 <= LogEC50_2) so Dip stays strictly between
      // Plateau1 and Plateau2 instead of diverging to +Infinity via limb inversion.
      if (p[4]! < p[3]!) return Number.NaN;
      const dip = p[2]!;
      const limb1 = (p[0]! - dip) * invOnePlusPow10((p[3]! - x) * p[5]!);
      const limb2 = (p[1]! - dip) * invOnePlusPow10((x - p[4]!) * p[6]!);
      return dip + limb1 + limb2;
    },
    jacobian: (x, p, out) => {
      const dip = p[2]!;
      const s1 = invOnePlusPow10((p[3]! - x) * p[5]!);
      const s2 = invOnePlusPow10((x - p[4]!) * p[6]!);
      const ds1 = -s1 * (1 - s1) * Math.LN10;
      const ds2 = -s2 * (1 - s2) * Math.LN10;
      out[0] = s1;
      out[1] = s2;
      out[2] = 1 - s1 - s2;
      out[3] = (p[0]! - dip) * ds1 * p[5]!;
      out[4] = (p[1]! - dip) * ds2 * -p[6]!;
      out[5] = (p[0]! - dip) * ds1 * (p[3]! - x);
      out[6] = (p[1]! - dip) * ds2 * (x - p[4]!);
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const isPeak = s.peakY > Math.max(s.yLowX, s.yHighX);
      const dip = isPeak ? s.yMax : s.yMin;
      let extX = s.peakX;
      if (!isPeak) {
        let minY = Infinity;
        for (let i = 0; i < s.xs.length; i++) {
          if (s.ys[i]! < minY) {
            minY = s.ys[i]!;
            extX = s.xs[i]!;
          }
        }
      }
      const ec1 = extX > s.xMin + 0.05 * s.xSpan ? 0.5 * (s.xMin + extX) : s.xQ25;
      const ec2 = extX < s.xMax - 0.05 * s.xSpan ? 0.5 * (extX + s.xMax) : s.xQ75;
      return applyOverrides(
        EQUATION_CATALOG.dose_response_bell_shaped!.parameters,
        [s.yLowX, s.yHighX, dip, ec1, ec2, -1, -1],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      const n1 = Math.min(-0.2, -Math.abs(base[5]! || 1));
      const n2 = Math.min(-0.2, -Math.abs(base[6]! || 1));
      const ec1 = Math.min(base[3]!, base[4]!);
      const ec2 = Math.max(base[3]!, base[4]!);
      return [
        [base[0]!, base[1]!, base[2]!, ec1, ec2, n1, n2],
        [base[0]!, base[1]!, base[2]!, s.xMin + 0.25 * s.xSpan, s.xMin + 0.75 * s.xSpan, -1, -1],
        [base[0]!, base[1]!, base[2]!, ec1, ec2, -2, -2],
        [base[0]!, base[1]!, base[2]!, s.xMin + 0.2 * s.xSpan, s.xMin + 0.65 * s.xSpan, -1.5, -1.5],
      ];
    },
    derivedParameters: (p) => ({
      EC50_1: Math.pow(10, p.LogEC50_1!),
      EC50_2: Math.pow(10, p.LogEC50_2!),
    }),
  },
  {
    id: 'gaddum_schild_ec50_shift',
    name: 'Gaddum/Schild EC50 shift',
    category: 'dose_response',
    formula:
      'LogEC = log10(10^LogEC50 * (1 + (Antag / 10^(-pA2))^SchildSlope)); Y = Bottom + (Top - Bottom) / (1 + 10^((LogEC - X) * HillSlope))',
    parameters: [
      { name: 'Bottom', description: 'Lower plateau' },
      { name: 'Top', description: 'Upper plateau' },
      { name: 'LogEC50', description: 'Baseline Log10 EC50 without antagonist' },
      { name: 'HillSlope', description: 'Agonist Hill slope' },
      { name: 'pA2', description: 'Negative log10 antagonist equilibrium constant (-log10 KB)' },
      { name: 'SchildSlope', description: 'Schild slope (1.0 for pure competitive antagonism)', defaultMin: 0.05 },
      {
        name: 'Antag',
        description: 'Antagonist molar concentration (fixed per curve)',
        defaultMin: 0,
        defaultFixedValue: 0,
        isConstantByDefault: true,
      },
    ],
    evaluate: (x, p) => {
      const bottom = p[0]!;
      const top = p[1]!;
      const logEC50 = p[2]!;
      const hill = p[3]!;
      const pA2 = p[4]!;
      const schildSlope = p[5]!;
      const antag = p[6]!;
      if (antag < 0) return Number.NaN;
      let logShift = 0;
      if (antag > 0) {
        const logRatio = schildSlope * (Math.log10(antag) + pA2);
        // log10(1 + 10^logRatio) = log1pExp(logRatio * ln10) / ln10
        logShift = log1pExp(logRatio * Math.LN10) / Math.LN10;
      }
      const logEC = logEC50 + logShift;
      return bottom + (top - bottom) * invOnePlusPow10((logEC - x) * hill);
    },
    initialGuess: (x, y, ov) => {
      const g = estimateSigmoidLogGuess(x, y, 1);
      return applyOverrides(
        EQUATION_CATALOG.gaddum_schild_ec50_shift!.parameters,
        [g.bottom, g.top, g.logEC50, g.hillSlope, 7.0, 1.0, 0.0],
        ov,
      );
    },
    derivedParameters: (p) => ({
      EC50: Math.pow(10, p.LogEC50!),
      KB: Math.pow(10, -p.pA2!),
    }),
  },

  // ==================== 2. ENZYME KINETICS ====================
  {
    id: 'michaelis_menten',
    name: 'Michaelis-Menten',
    category: 'enzyme_kinetics',
    formula: 'Y = Vmax * X / (Km + X)',
    parameters: [
      { name: 'Vmax', description: 'Maximum enzyme velocity' },
      { name: 'Km', description: 'Michaelis constant (substrate concentration at half Vmax)', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => (p[0]! * x) / (p[1]! + x),
    jacobian: (x, p, out) => {
      const denom = p[1]! + x;
      out[0] = x / denom;
      out[1] = -(p[0]! * x) / (denom * denom);
    },
    initialGuess: (x, y, ov) => {
      const g = estimateHyperbolaGuess(x, y);
      return applyOverrides(EQUATION_CATALOG.michaelis_menten!.parameters, [g.vmax, g.km], ov);
    },
    multiStartSeeds: (_x, _y, base) => [
      [base[0]!, base[1]! * 0.25],
      [base[0]!, base[1]!],
      [base[0]! * 1.3, base[1]! * 3.0],
    ],
  },
  {
    id: 'allosteric_sigmoidal',
    name: 'Allosteric sigmoidal',
    category: 'enzyme_kinetics',
    formula: 'Y = Vmax * X^h / (Khalf^h + X^h)',
    parameters: [
      { name: 'Vmax', description: 'Maximum velocity' },
      { name: 'h', description: 'Hill coefficient (cooperativity)', defaultMin: 1e-4, positive: true },
      { name: 'Khalf', description: 'Substrate concentration at half-maximal velocity', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => {
      const vmax = p[0]!;
      const h = p[1]!;
      const khalf = p[2]!;
      if (!(khalf > 0) || !(h > 0)) return Number.NaN;
      if (x <= 0) return 0;
      const t = h * (Math.log(khalf) - Math.log(x));
      return vmax * sigmoid(-t);
    },
    initialGuess: (x, y, ov) => {
      const g = estimateHyperbolaGuess(x, y);
      return applyOverrides(
        EQUATION_CATALOG.allosteric_sigmoidal!.parameters,
        [g.vmax, 1.5, g.km],
        ov,
      );
    },
    multiStartSeeds: (_x, _y, base) => {
      const seeds: number[][] = [];
      for (const h of [0.8, 1.5, 3.0]) {
        for (const mult of [0.5, 1.0, 2.0]) {
          seeds.push([base[0]!, h, base[2]! * mult]);
        }
      }
      return seeds;
    },
    derivedParameters: (p) => ({ Kprime: Math.pow(p.Khalf!, p.h!) }),
  },
  {
    id: 'competitive_inhibition',
    name: 'Competitive inhibition',
    category: 'enzyme_kinetics',
    formula: 'KmObs = Km * (1 + I / Ki); Y = Vmax * X / (KmObs + X)',
    parameters: [
      { name: 'Vmax', description: 'Maximum enzyme velocity' },
      { name: 'Km', description: 'Michaelis constant without inhibitor', defaultMin: 1e-15, positive: true },
      { name: 'Ki', description: 'Inhibitor dissociation constant', defaultMin: 1e-15, positive: true },
      {
        name: 'I',
        description: 'Inhibitor concentration (fixed per curve)',
        defaultMin: 0,
        defaultFixedValue: 0,
        isConstantByDefault: true,
      },
    ],
    evaluate: (x, p) => {
      const kmObs = p[1]! * (1 + p[3]! / p[2]!);
      return (p[0]! * x) / (kmObs + x);
    },
    initialGuess: (x, y, ov) => {
      const g = estimateHyperbolaGuess(x, y);
      const inh = ov?.I ?? 0;
      const ki = inh > 0 ? inh : Math.max(g.km, 1);
      return applyOverrides(
        EQUATION_CATALOG.competitive_inhibition!.parameters,
        [g.vmax, g.km, ki, inh],
        ov,
      );
    },
  },
  {
    id: 'noncompetitive_inhibition',
    name: 'Noncompetitive inhibition',
    category: 'enzyme_kinetics',
    formula: 'VmaxInh = Vmax / (1 + I / Ki); Y = VmaxInh * X / (Km + X)',
    parameters: [
      { name: 'Vmax', description: 'Maximum velocity without inhibitor' },
      { name: 'Km', description: 'Michaelis constant', defaultMin: 1e-15, positive: true },
      { name: 'Ki', description: 'Inhibitor constant', defaultMin: 1e-15, positive: true },
      {
        name: 'I',
        description: 'Inhibitor concentration (fixed per curve)',
        defaultMin: 0,
        defaultFixedValue: 0,
        isConstantByDefault: true,
      },
    ],
    evaluate: (x, p) => {
      const vmaxInh = p[0]! / (1 + p[3]! / p[2]!);
      return (vmaxInh * x) / (p[1]! + x);
    },
    initialGuess: (x, y, ov) => {
      const g = estimateHyperbolaGuess(x, y);
      const inh = ov?.I ?? 0;
      return applyOverrides(
        EQUATION_CATALOG.noncompetitive_inhibition!.parameters,
        [g.vmax, g.km, inh > 0 ? inh : Math.max(g.km, 1), inh],
        ov,
      );
    },
  },
  {
    id: 'uncompetitive_inhibition',
    name: 'Uncompetitive inhibition',
    category: 'enzyme_kinetics',
    formula: 'Y = Vmax * X / (Km + X * (1 + I / AlphaKi))',
    parameters: [
      { name: 'Vmax', description: 'Maximum velocity without inhibitor' },
      { name: 'Km', description: 'Michaelis constant', defaultMin: 1e-15, positive: true },
      { name: 'AlphaKi', description: 'Uncompetitive inhibition constant (alpha * Ki)', defaultMin: 1e-15, positive: true },
      {
        name: 'I',
        description: 'Inhibitor concentration (fixed per curve)',
        defaultMin: 0,
        defaultFixedValue: 0,
        isConstantByDefault: true,
      },
    ],
    evaluate: (x, p) => (p[0]! * x) / (p[1]! + x * (1 + p[3]! / p[2]!)),
    initialGuess: (x, y, ov) => {
      const g = estimateHyperbolaGuess(x, y);
      const inh = ov?.I ?? 0;
      return applyOverrides(
        EQUATION_CATALOG.uncompetitive_inhibition!.parameters,
        [g.vmax, g.km, inh > 0 ? inh : Math.max(g.km, 1), inh],
        ov,
      );
    },
  },
  {
    id: 'mixed_inhibition',
    name: 'Mixed-model inhibition',
    category: 'enzyme_kinetics',
    formula:
      'VmaxApp = Vmax / (1 + I / (Alpha * Ki)); KmApp = Km * (1 + I / Ki) / (1 + I / (Alpha * Ki)); Y = VmaxApp * X / (KmApp + X)',
    parameters: [
      { name: 'Vmax', description: 'Maximum velocity without inhibitor' },
      { name: 'Km', description: 'Michaelis constant', defaultMin: 1e-15, positive: true },
      { name: 'Ki', description: 'Inhibitor constant', defaultMin: 1e-15, positive: true },
      { name: 'Alpha', description: 'Mechanism factor (1=noncomp, >>1=comp, <1=uncomp)', defaultMin: 1e-6, positive: true },
      {
        name: 'I',
        description: 'Inhibitor concentration (fixed per curve)',
        defaultMin: 0,
        defaultFixedValue: 0,
        isConstantByDefault: true,
      },
    ],
    evaluate: (x, p) => {
      const denomAlpha = 1 + p[4]! / (p[3]! * p[2]!);
      const vmaxApp = p[0]! / denomAlpha;
      const kmApp = (p[1]! * (1 + p[4]! / p[2]!)) / denomAlpha;
      return (vmaxApp * x) / (kmApp + x);
    },
    initialGuess: (x, y, ov) => {
      const g = estimateHyperbolaGuess(x, y);
      const inh = ov?.I ?? 0;
      return applyOverrides(
        EQUATION_CATALOG.mixed_inhibition!.parameters,
        [g.vmax, g.km, inh > 0 ? inh : Math.max(g.km, 1), 1.0, inh],
        ov,
      );
    },
  },
  {
    id: 'substrate_inhibition',
    name: 'Substrate inhibition',
    category: 'enzyme_kinetics',
    formula: 'Y = Vmax * X / (Km + X * (1 + X / Ki))',
    parameters: [
      { name: 'Vmax', description: 'Maximum velocity if no substrate inhibition' },
      { name: 'Km', description: 'Michaelis constant', defaultMin: 1e-15, positive: true },
      { name: 'Ki', description: 'Substrate inhibition dissociation constant', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => (p[0]! * x) / (p[1]! + x * (1 + x / p[2]!)),
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const peakX = Math.max(s.peakX, 1e-6);
      const km = 0.3 * peakX;
      const ki = 3.0 * peakX;
      const vmax = Math.max(s.peakY * (1 + 2 * Math.sqrt(km / ki)), 1e-6);
      return applyOverrides(
        EQUATION_CATALOG.substrate_inhibition!.parameters,
        [vmax, km, ki],
        ov,
      );
    },
    multiStartSeeds: (_x, _y, base) => [
      base.slice(),
      [base[0]! * 1.4, base[1]! * 0.5, base[2]! * 2.0],
      [base[0]! * 2.0, base[1]! * 1.5, base[2]! * 0.5],
    ],
  },
  {
    id: 'kcat_enzyme',
    name: 'kcat (Enzyme turnover)',
    category: 'enzyme_kinetics',
    formula: 'Y = Et * kcat * X / (Km + X)',
    parameters: [
      {
        name: 'Et',
        description: 'Enzyme catalytic site concentration (fixed)',
        defaultMin: 1e-15,
        defaultFixedValue: 1,
        isConstantByDefault: true,
        positive: true,
      },
      { name: 'kcat', description: 'Turnover number (1/time)', defaultMin: 0 },
      { name: 'Km', description: 'Michaelis constant', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => (p[0]! * p[1]! * x) / (p[2]! + x),
    initialGuess: (x, y, ov) => {
      const g = estimateHyperbolaGuess(x, y);
      const et = ov?.Et ?? 1;
      return applyOverrides(
        EQUATION_CATALOG.kcat_enzyme!.parameters,
        [et, g.vmax / Math.max(et, 1e-12), g.km],
        ov,
      );
    },
    derivedParameters: (p) => ({
      Vmax: p.Et! * p.kcat!,
      CatalyticEfficiency: p.kcat! / p.Km!,
    }),
  },
  {
    id: 'morrison_tight_binding',
    name: 'Morrison tight-binding inhibition',
    category: 'enzyme_kinetics',
    formula:
      'KiApp = Ki * (1 + S / Km); Y = V0 * (1 - ((Et + X + KiApp) - sqrt((Et + X + KiApp)^2 - 4 * Et * X)) / (2 * Et))',
    parameters: [
      { name: 'V0', description: 'Uninhibited enzyme velocity (at X = 0)', defaultMin: 0 },
      {
        name: 'Et',
        description: 'Total active enzyme concentration (fixed)',
        defaultMin: 1e-15,
        defaultFixedValue: 1,
        isConstantByDefault: true,
        positive: true,
      },
      { name: 'Ki', description: 'Inhibitor dissociation constant (Ki or Ki* when S = 0)', defaultMin: 1e-15, positive: true },
      {
        name: 'S',
        description: 'Substrate concentration (fixed; 0 fits apparent Ki*)',
        defaultMin: 0,
        defaultFixedValue: 0,
        isConstantByDefault: true,
      },
      {
        name: 'Km',
        description: 'Substrate Michaelis constant (fixed)',
        defaultMin: 1e-15,
        defaultFixedValue: 1,
        isConstantByDefault: true,
        positive: true,
      },
    ],
    evaluate: (x, p) => {
      const v0 = p[0]!;
      const et = p[1]!;
      const ki = p[2]!;
      const sub = p[3]!;
      const km = p[4]!;
      if (!(et > 0) || !(ki > 0) || !(km > 0) || sub < 0 || x < 0) return Number.NaN;
      if (x === 0) return v0;
      const kiApp = ki * (1 + sub / km);
      const b = et + x + kiApp;
      // Cancellation-free discriminant: (et - x)^2 + kiApp * (2*(et + x) + kiApp) >= 0
      const disc = (et - x) * (et - x) + kiApp * (2 * (et + x) + kiApp);
      const fracBound = (2 * x) / (b + Math.sqrt(Math.max(0, disc)));
      return v0 * (1 - fracBound);
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const v0 = Math.max(s.yLowX, s.yMax, 1e-6);
      const et = ov?.Et ?? 1;
      const sub = ov?.S ?? 0;
      const km = ov?.Km ?? 1;
      const factor = 1 + sub / Math.max(km, 1e-15);
      const { xCross } = interpolateXAtY(s, 0.5 * v0);
      const kiApp = Math.max(xCross - 0.5 * et, 0.1 * Math.max(xCross, 1e-12), 1e-12);
      const ki = Math.max(kiApp / factor, 1e-12);
      return applyOverrides(
        EQUATION_CATALOG.morrison_tight_binding!.parameters,
        [v0, et, ki, sub, km],
        ov,
      );
    },
    multiStartSeeds: (_x, _y, base) => [
      [base[0]!, base[1]!, base[2]! * 0.1, base[3]!, base[4]!],
      [base[0]!, base[1]!, base[2]! * 0.5, base[3]!, base[4]!],
      base.slice(),
      [base[0]!, base[1]!, base[2]! * 3.0, base[3]!, base[4]!],
      [base[0]!, base[1]!, base[2]! * 10.0, base[3]!, base[4]!],
    ],
    derivedParameters: (p) => {
      const kiApp = p.Ki! * (1 + p.S! / p.Km!);
      return {
        KiApp: kiApp,
        IC50: 0.5 * p.Et! + kiApp,
      };
    },
  },

  // ==================== 3. RECEPTOR BINDING ====================
  {
    id: 'binding_one_site_specific',
    name: 'One site — Specific binding',
    category: 'receptor_binding',
    formula: 'Y = Bmax * X / (Kd + X)',
    parameters: [
      { name: 'Bmax', description: 'Maximum specific binding' },
      { name: 'Kd', description: 'Equilibrium dissociation constant', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => (p[0]! * x) / (p[1]! + x),
    jacobian: (x, p, out) => {
      const denom = p[1]! + x;
      out[0] = x / denom;
      out[1] = -(p[0]! * x) / (denom * denom);
    },
    initialGuess: (x, y, ov) => {
      const g = estimateHyperbolaGuess(x, y);
      return applyOverrides(
        EQUATION_CATALOG.binding_one_site_specific!.parameters,
        [g.vmax, g.km],
        ov,
      );
    },
    multiStartSeeds: (_x, _y, base) => [
      [base[0]!, base[1]! * 0.25],
      [base[0]!, base[1]!],
      [base[0]! * 1.3, base[1]! * 3.0],
    ],
  },
  {
    id: 'binding_one_site_total',
    name: 'One site — Total and nonspecific binding',
    category: 'receptor_binding',
    formula: 'Y = Bmax * X / (Kd + X) + NS * X + Background',
    parameters: [
      { name: 'Bmax', description: 'Maximum specific binding' },
      { name: 'Kd', description: 'Equilibrium dissociation constant', defaultMin: 1e-15, positive: true },
      { name: 'NS', description: 'Slope of nonspecific binding', defaultMin: 0 },
      { name: 'Background', description: 'Nonspecific binding at X = 0' },
    ],
    evaluate: (x, p) => (p[0]! * x) / (p[1]! + x) + p[2]! * x + p[3]!,
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const n = s.xs.length;
      const tailStart = Math.max(0, Math.floor(n * 0.7));
      const tailDx = s.xs[n - 1]! - s.xs[tailStart]!;
      const ns = tailDx > 0 ? Math.max(0, (s.ys[n - 1]! - s.ys[tailStart]!) / tailDx) : 0;
      const background = s.yLowX;
      const specY = s.ys.map((yi, idx) => Math.max(0, yi - ns * s.xs[idx]! - background));
      const g = estimateHyperbolaGuess(s.xs, specY);
      return applyOverrides(
        EQUATION_CATALOG.binding_one_site_total!.parameters,
        [g.vmax, g.km, ns, background],
        ov,
      );
    },
    multiStartSeeds: (_x, _y, base) => [
      base.slice(),
      [base[0]!, base[1]! * 0.3, base[2]!, base[3]!],
      [base[0]! * 1.2, base[1]! * 3.0, Math.max(0, base[2]! * 0.5), base[3]!],
    ],
  },
  {
    id: 'binding_two_site_specific',
    name: 'Two sites — Specific binding',
    category: 'receptor_binding',
    formula: 'Y = BmaxHi * X / (KdHi + X) + BmaxLo * X / (KdLo + X)',
    parameters: [
      { name: 'BmaxHi', description: 'Max binding of high-affinity site', defaultMin: 0 },
      { name: 'KdHi', description: 'Kd of high-affinity site', defaultMin: 1e-15, positive: true },
      { name: 'BmaxLo', description: 'Max binding of low-affinity site', defaultMin: 0 },
      { name: 'KdLo', description: 'Kd of low-affinity site', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => (p[0]! * x) / (p[1]! + x) + (p[2]! * x) / (p[3]! + x),
    initialGuess: (x, y, ov) => {
      const g = estimateHyperbolaGuess(x, y);
      return applyOverrides(
        EQUATION_CATALOG.binding_two_site_specific!.parameters,
        [0.5 * g.vmax, 0.2 * g.km, 0.5 * g.vmax, 5.0 * g.km],
        ov,
      );
    },
    multiStartSeeds: (_x, _y, base) => [
      base.slice(),
      [base[0]! * 0.6, base[1]! * 0.3, base[2]! * 1.4, base[3]! * 3.0],
      [base[0]! * 1.4, base[1]! * 0.5, base[2]! * 0.6, base[3]! * 2.0],
    ],
  },
  {
    id: 'binding_competitive_one_site_ki',
    name: 'One site — Fit Ki (Cheng-Prusoff)',
    category: 'receptor_binding',
    formula:
      'LogIC50 = log10(10^LogKi * (1 + HotNM / HotKdNM)); Y = Bottom + (Top - Bottom) / (1 + 10^(X - LogIC50))',
    parameters: [
      { name: 'Bottom', description: 'Nonspecific binding plateau' },
      { name: 'Top', description: 'Total binding without competitor' },
      { name: 'LogKi', description: 'Log10 equilibrium dissociation constant Ki of competitor' },
      {
        name: 'HotNM',
        description: 'Radioligand concentration (nM, fixed)',
        defaultMin: 0,
        defaultFixedValue: 1,
        isConstantByDefault: true,
      },
      {
        name: 'HotKdNM',
        description: 'Radioligand Kd (nM, fixed)',
        defaultMin: 1e-15,
        defaultFixedValue: 1,
        isConstantByDefault: true,
        positive: true,
      },
    ],
    evaluate: (x, p) => {
      const logIC50 = p[2]! + Math.log10(1 + p[3]! / p[4]!);
      return p[0]! + (p[1]! - p[0]!) * invOnePlusPow10(x - logIC50);
    },
    initialGuess: (x, y, ov) => {
      const g = estimateSigmoidLogGuess(x, y, -1);
      const hotNM = ov?.HotNM ?? 1;
      const hotKdNM = ov?.HotKdNM ?? 1;
      const logKi = g.logEC50 - Math.log10(1 + hotNM / hotKdNM);
      return applyOverrides(
        EQUATION_CATALOG.binding_competitive_one_site_ki!.parameters,
        [g.bottom, g.top, logKi, hotNM, hotKdNM],
        ov,
      );
    },
    derivedParameters: (p) => ({
      Ki: Math.pow(10, p.LogKi!),
      IC50: Math.pow(10, p.LogKi!) * (1 + p.HotNM! / p.HotKdNM!),
    }),
  },
  {
    id: 'binding_competitive_two_site_ki',
    name: 'Two sites — Fit Ki (Cheng-Prusoff)',
    category: 'receptor_binding',
    formula:
      'Y = Bottom + (Top - Bottom) * (FractionHi / (1 + 10^(X - LogIC50Hi)) + (1 - FractionHi) / (1 + 10^(X - LogIC50Lo)))',
    parameters: [
      { name: 'Bottom', description: 'Nonspecific binding plateau' },
      { name: 'Top', description: 'Total binding without competitor' },
      { name: 'FractionHi', description: 'Fraction of high-affinity sites', defaultMin: 0, defaultMax: 1 },
      { name: 'LogKiHi', description: 'Log10 Ki of high-affinity site' },
      { name: 'LogKiLo', description: 'Log10 Ki of low-affinity site' },
      {
        name: 'HotNM',
        description: 'Radioligand concentration (nM, fixed)',
        defaultMin: 0,
        defaultFixedValue: 1,
        isConstantByDefault: true,
      },
      {
        name: 'HotKdNM',
        description: 'Radioligand Kd (nM, fixed)',
        defaultMin: 1e-15,
        defaultFixedValue: 1,
        isConstantByDefault: true,
        positive: true,
      },
    ],
    evaluate: (x, p) => {
      const shift = Math.log10(1 + p[5]! / p[6]!);
      const frac = p[2]!;
      const hi = frac * invOnePlusPow10(x - (p[3]! + shift));
      const lo = (1 - frac) * invOnePlusPow10(x - (p[4]! + shift));
      return p[0]! + (p[1]! - p[0]!) * (hi + lo);
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const hotNM = ov?.HotNM ?? 1;
      const hotKdNM = ov?.HotKdNM ?? 1;
      const shift = Math.log10(1 + hotNM / hotKdNM);
      return applyOverrides(
        EQUATION_CATALOG.binding_competitive_two_site_ki!.parameters,
        [s.yMin, s.yMax, 0.5, s.xQ25 - shift, s.xQ75 - shift, hotNM, hotKdNM],
        ov,
      );
    },
    derivedParameters: (p) => ({
      KiHi: Math.pow(10, p.LogKiHi!),
      KiLo: Math.pow(10, p.LogKiLo!),
    }),
  },
  {
    id: 'binding_association_kinetics',
    name: 'Association kinetics — One ligand concentration',
    category: 'receptor_binding',
    formula: 'Kob = kon * L + koff; Eq = Bmax * L / (L + koff / kon); Y = Eq * (1 - exp(-Kob * X))',
    parameters: [
      { name: 'Bmax', description: 'Maximum binding at infinite concentration', defaultMin: 0 },
      { name: 'kon', description: 'Association rate constant', defaultMin: 1e-15, positive: true },
      { name: 'koff', description: 'Dissociation rate constant', defaultMin: 1e-15, positive: true },
      {
        name: 'L',
        description: 'Ligand concentration (fixed)',
        defaultMin: 1e-15,
        defaultFixedValue: 1,
        isConstantByDefault: true,
        positive: true,
      },
    ],
    evaluate: (x, p) => {
      const bmax = p[0]!;
      const kon = p[1]!;
      const koff = p[2]!;
      const L = p[3]!;
      const kob = kon * L + koff;
      const kd = koff / kon;
      const eq = (bmax * L) / (L + kd);
      return eq * (1 - safeExp(-kob * x));
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const L = ov?.L ?? 1;
      const kob = estimateDecayK(s, 0, s.yMax);
      const koff = 0.5 * kob;
      const kon = Math.max(0.5 * kob / Math.max(L, 1e-12), 1e-9);
      return applyOverrides(
        EQUATION_CATALOG.binding_association_kinetics!.parameters,
        [s.yMax * 2, kon, koff, L],
        ov,
      );
    },
    derivedParameters: (p) => ({
      Kd: p.koff! / p.kon!,
      Kob: p.kon! * p.L! + p.koff!,
    }),
  },
  {
    id: 'binding_dissociation_kinetics',
    name: 'Dissociation — One phase exponential decay',
    category: 'receptor_binding',
    formula: 'Y = (Y0 - NS) * exp(-koff * X) + NS',
    parameters: [
      { name: 'Y0', description: 'Binding at time 0' },
      { name: 'NS', description: 'Nonspecific binding plateau at infinite time' },
      { name: 'koff', description: 'Dissociation rate constant', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => (p[0]! - p[1]!) * safeExp(-p[2]! * x) + p[1]!,
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const k = estimateDecayK(s, s.yLowX, s.yHighX);
      return applyOverrides(
        EQUATION_CATALOG.binding_dissociation_kinetics!.parameters,
        [s.yLowX, s.yHighX, Math.max(k, 1e-6)],
        ov,
      );
    },
    derivedParameters: (p) => ({ HalfLife: Math.LN2 / p.koff! }),
  },

  // ==================== 4. EXPONENTIALS & GROWTH ====================
  {
    id: 'one_phase_decay',
    name: 'One phase decay',
    category: 'exponential_growth',
    formula: 'Y = (Y0 - Plateau) * exp(-K * X) + Plateau',
    parameters: [
      { name: 'Y0', description: 'Y value at X = 0' },
      { name: 'Plateau', description: 'Asymptotic Y value at infinite X' },
      { name: 'K', description: 'Rate constant (1/X)', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => (p[0]! - p[1]!) * safeExp(-p[2]! * x) + p[1]!,
    jacobian: (x, p, out) => {
      const e = safeExp(-p[2]! * x);
      out[0] = e;
      out[1] = 1 - e;
      out[2] = -(p[0]! - p[1]!) * x * e;
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const k = estimateDecayK(s, s.yLowX, s.yHighX);
      // Adjust Y0 back to X = 0 if xMin != 0
      const plateau = s.yHighX;
      const y0 = plateau + (s.yLowX - plateau) * safeExp(k * s.xMin);
      return applyOverrides(
        EQUATION_CATALOG.one_phase_decay!.parameters,
        [Number.isFinite(y0) ? y0 : s.yLowX, plateau, Math.max(k, 1e-8)],
        ov,
      );
    },
    multiStartSeeds: (_x, _y, base) => [
      [base[0]!, base[1]!, base[2]! * 0.2],
      [base[0]!, base[1]!, base[2]!],
      [base[0]!, base[1]!, base[2]! * 4.0],
    ],
    derivedParameters: (p) => ({
      Span: p.Y0! - p.Plateau!,
      HalfLife: Math.LN2 / p.K!,
      Tau: 1 / p.K!,
    }),
  },
  {
    id: 'two_phase_decay',
    name: 'Two phase decay',
    category: 'exponential_growth',
    formula:
      'SpanFast = (Y0 - Plateau) * PercentFast / 100; SpanSlow = (Y0 - Plateau) * (100 - PercentFast) / 100; Y = Plateau + SpanFast * exp(-KFast * X) + SpanSlow * exp(-KSlow * X)',
    parameters: [
      { name: 'Y0', description: 'Y value at X = 0' },
      { name: 'Plateau', description: 'Asymptotic Y at infinite X' },
      { name: 'PercentFast', description: 'Percentage of span in fast component', defaultMin: 0, defaultMax: 100 },
      { name: 'KFast', description: 'Fast decay rate constant', defaultMin: 1e-15, positive: true },
      { name: 'KSlow', description: 'Slow decay rate constant', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => {
      const span = p[0]! - p[1]!;
      const fFast = p[2]! * 0.01;
      return (
        p[1]! +
        span * fFast * safeExp(-p[3]! * x) +
        span * (1 - fFast) * safeExp(-p[4]! * x)
      );
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const k = Math.max(estimateDecayK(s, s.yLowX, s.yHighX), 1e-6);
      return applyOverrides(
        EQUATION_CATALOG.two_phase_decay!.parameters,
        [s.yLowX, s.yHighX, 50, k * 3.0, k * 0.25],
        ov,
      );
    },
    multiStartSeeds: (_x, _y, base) => [
      base.slice(),
      [base[0]!, base[1]!, 30, base[3]! * 2.0, base[4]! * 0.5],
      [base[0]!, base[1]!, 70, base[3]! * 0.7, base[4]! * 0.3],
    ],
    derivedParameters: (p) => ({
      HalfLifeFast: Math.LN2 / p.KFast!,
      HalfLifeSlow: Math.LN2 / p.KSlow!,
    }),
  },
  {
    id: 'one_phase_association',
    name: 'One phase association',
    category: 'exponential_growth',
    formula: 'Y = Y0 + (Plateau - Y0) * (1 - exp(-K * X))',
    parameters: [
      { name: 'Y0', description: 'Y value at X = 0' },
      { name: 'Plateau', description: 'Asymptotic Y value at infinite X' },
      { name: 'K', description: 'Rate constant (1/X)', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => {
      const kx = p[2]! * x;
      // Avoid catastrophic cancellation in Y0 + (Plateau - Y0) * (1 - exp(-kx)) when kx >> 1
      if (kx > 0.5) {
        return p[1]! + (p[0]! - p[1]!) * safeExp(-kx);
      }
      const oneMinusE = kx >= -700 ? -Math.expm1(-kx) : 1 - safeExp(-kx);
      return p[0]! + (p[1]! - p[0]!) * oneMinusE;
    },
    jacobian: (x, p, out) => {
      const kx = p[2]! * x;
      const e = safeExp(-kx);
      out[0] = e;
      out[1] = kx >= -700 && kx <= 0.5 ? -Math.expm1(-kx) : 1 - e;
      out[2] = (p[1]! - p[0]!) * x * e;
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const k0 = Math.max(estimateDecayK(s, s.yLowX, s.yHighX), 1e-8);
      // Variable projection (Golub-Pereyra) over shifted u_i = exp(-K * (x_i - xMin)):
      // for any K > 0, Y = Plateau + A * u_i is exact 2-parameter linear OLS, making the
      // initial guess invariant to arbitrary X offsets (e.g. X + 100) before back-projecting Y0.
      const evalProfileK = (kCand: number): { ss: number; plateau: number; amp: number } => {
        const u = new Array<number>(s.xs.length);
        for (let i = 0; i < s.xs.length; i++) {
          u[i] = safeExp(-kCand * (s.xs[i]! - s.xMin));
        }
        const ols = estimateLinearOLS(u, s.ys);
        let ss = 0;
        for (let i = 0; i < s.xs.length; i++) {
          const r = s.ys[i]! - (ols.intercept + ols.slope * u[i]!);
          ss += r * r;
        }
        return { ss, plateau: ols.intercept, amp: ols.slope };
      };

      let bestK = k0;
      let bestProf = evalProfileK(k0);
      if (s.xs.length >= 3) {
        const mults = [0.05, 0.15, 0.35, 0.7, 1.0, 1.4, 2.5, 5.0, 10.0];
        for (const m of mults) {
          const kc = Math.max(k0 * m, 1e-12);
          const prof = evalProfileK(kc);
          if (Number.isFinite(prof.ss) && prof.ss < bestProf.ss) {
            bestProf = prof;
            bestK = kc;
          }
        }
        // Golden-section polish in log(K) around the grid winner
        let lo = Math.log(bestK) - Math.LN2;
        let hi = Math.log(bestK) + Math.LN2;
        const phi = 0.6180339887498949;
        let c = hi - phi * (hi - lo);
        let d = lo + phi * (hi - lo);
        let fc = evalProfileK(Math.exp(c));
        let fd = evalProfileK(Math.exp(d));
        for (let iter = 0; iter < 14; iter++) {
          if (fc.ss < fd.ss) {
            hi = d;
            d = c;
            fd = fc;
            c = hi - phi * (hi - lo);
            fc = evalProfileK(Math.exp(c));
          } else {
            lo = c;
            c = d;
            fc = fd;
            d = lo + phi * (hi - lo);
            fd = evalProfileK(Math.exp(d));
          }
        }
        const polishK = Math.exp(0.5 * (lo + hi));
        const polishProf = evalProfileK(polishK);
        if (Number.isFinite(polishProf.ss) && polishProf.ss < bestProf.ss) {
          bestProf = polishProf;
          bestK = polishK;
        }
      }

      const plateau = Number.isFinite(bestProf.plateau) ? bestProf.plateau : s.yHighX;
      const amp = Number.isFinite(bestProf.amp) ? bestProf.amp : s.yLowX - plateau;
      const backExp = safeExp(Math.max(-600, Math.min(600, bestK * s.xMin)));
      const y0 = plateau + amp * backExp;
      return applyOverrides(
        EQUATION_CATALOG.one_phase_association!.parameters,
        [y0, plateau, bestK],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      const plateau = base[1]!;
      const yAtMin =
        base[2]! * s.xMin > 0.5
          ? plateau + (base[0]! - plateau) * safeExp(-base[2]! * s.xMin)
          : base[0]! + (plateau - base[0]!) * (1 - safeExp(-base[2]! * s.xMin));
      const anchorY = Number.isFinite(yAtMin) ? yAtMin : s.yLowX;
      const makeSeed = (mult: number): number[] => {
        const kSeed = Math.max(base[2]! * mult, 1e-12);
        const y0Seed =
          Math.abs(s.xMin) > 1e-9
            ? plateau + (anchorY - plateau) * safeExp(Math.max(-600, Math.min(600, kSeed * s.xMin)))
            : base[0]!;
        return [y0Seed, plateau, kSeed];
      };
      return [makeSeed(0.2), base.slice(), makeSeed(4.0)];
    },
    derivedParameters: (p) => ({
      Span: p.Plateau! - p.Y0!,
      HalfTime: Math.LN2 / p.K!,
      Tau: 1 / p.K!,
    }),
  },
  {
    id: 'two_phase_association',
    name: 'Two phase association',
    category: 'exponential_growth',
    formula: 'Y = Y0 + SpanFast * (1 - exp(-KFast * X)) + SpanSlow * (1 - exp(-KSlow * X))',
    parameters: [
      { name: 'Y0', description: 'Y value at X = 0' },
      { name: 'SpanFast', description: 'Span of fast association phase' },
      { name: 'SpanSlow', description: 'Span of slow association phase' },
      { name: 'KFast', description: 'Fast rate constant', defaultMin: 1e-15, positive: true },
      { name: 'KSlow', description: 'Slow rate constant', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) =>
      p[0]! + p[1]! * (1 - safeExp(-p[3]! * x)) + p[2]! * (1 - safeExp(-p[4]! * x)),
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const span = s.yHighX - s.yLowX;
      const k = Math.max(estimateDecayK(s, s.yLowX, s.yHighX), 1e-6);
      return applyOverrides(
        EQUATION_CATALOG.two_phase_association!.parameters,
        [s.yLowX, 0.5 * span, 0.5 * span, k * 3.0, k * 0.25],
        ov,
      );
    },
    derivedParameters: (p) => ({
      Plateau: p.Y0! + p.SpanFast! + p.SpanSlow!,
      HalfTimeFast: Math.LN2 / p.KFast!,
      HalfTimeSlow: Math.LN2 / p.KSlow!,
    }),
  },
  {
    id: 'plateau_then_decay',
    name: 'Plateau followed by one phase decay',
    category: 'exponential_growth',
    formula: 'Y = X <= X0 ? Y0 : Plateau + (Y0 - Plateau) * exp(-K * (X - X0))',
    parameters: [
      { name: 'X0', description: 'Time when decay begins' },
      { name: 'Y0', description: 'Initial constant plateau value' },
      { name: 'Plateau', description: 'Final asymptotic plateau' },
      { name: 'K', description: 'Decay rate constant', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) =>
      x <= p[0]! ? p[1]! : p[2]! + (p[1]! - p[2]!) * safeExp(-p[3]! * (x - p[0]!)),
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const x0 = s.xMin + 0.2 * s.xSpan;
      const k = Math.max(estimateDecayK(s, s.yLowX, s.yHighX), 1e-6);
      return applyOverrides(
        EQUATION_CATALOG.plateau_then_decay!.parameters,
        [x0, s.yLowX, s.yHighX, k],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      return [
        [s.xMin + 0.1 * s.xSpan, base[1]!, base[2]!, base[3]!],
        base.slice(),
        [s.xMin + 0.4 * s.xSpan, base[1]!, base[2]!, base[3]! * 1.5],
      ];
    },
    derivedParameters: (p) => ({ HalfLife: Math.LN2 / p.K! }),
  },
  {
    id: 'plateau_then_association',
    name: 'Plateau followed by one phase association',
    category: 'exponential_growth',
    formula: 'Y = X <= X0 ? Y0 : Y0 + (Plateau - Y0) * (1 - exp(-K * (X - X0)))',
    parameters: [
      { name: 'X0', description: 'Time when association begins' },
      { name: 'Y0', description: 'Initial baseline value' },
      { name: 'Plateau', description: 'Final upper plateau' },
      { name: 'K', description: 'Association rate constant', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) =>
      x <= p[0]! ? p[1]! : p[1]! + (p[2]! - p[1]!) * (1 - safeExp(-p[3]! * (x - p[0]!))),
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const x0 = s.xMin + 0.2 * s.xSpan;
      const k = Math.max(estimateDecayK(s, s.yLowX, s.yHighX), 1e-6);
      return applyOverrides(
        EQUATION_CATALOG.plateau_then_association!.parameters,
        [x0, s.yLowX, s.yHighX, k],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      return [
        [s.xMin + 0.1 * s.xSpan, base[1]!, base[2]!, base[3]!],
        base.slice(),
        [s.xMin + 0.4 * s.xSpan, base[1]!, base[2]!, base[3]! * 1.5],
      ];
    },
    derivedParameters: (p) => ({ HalfTime: Math.LN2 / p.K! }),
  },
  {
    id: 'exponential_growth',
    name: 'Exponential growth',
    category: 'exponential_growth',
    formula: 'Y = Y0 * exp(k * X)',
    parameters: [
      { name: 'Y0', description: 'Y value at X = 0' },
      { name: 'k', description: 'Growth rate constant (1/X)' },
    ],
    evaluate: (x, p) => p[0]! * safeExp(p[1]! * x),
    jacobian: (x, p, out) => {
      const e = safeExp(p[1]! * x);
      out[0] = e;
      out[1] = p[0]! * x * e;
    },
    initialGuess: (x, y, ov) => {
      const posX: number[] = [];
      const logY: number[] = [];
      for (let i = 0; i < x.length; i++) {
        const yi = y[i]!;
        const xi = x[i]!;
        if (Number.isFinite(xi) && Number.isFinite(yi) && yi > 0) {
          posX.push(xi);
          logY.push(Math.log(yi));
        }
      }
      if (posX.length >= 2) {
        const ols = estimateLinearOLS(posX, logY);
        return applyOverrides(
          EQUATION_CATALOG.exponential_growth!.parameters,
          [safeExp(ols.intercept), ols.slope],
          ov,
        );
      }
      const s = summarizeXY(x, y);
      return applyOverrides(
        EQUATION_CATALOG.exponential_growth!.parameters,
        [s.yLowX || 1, 1 / s.xSpan],
        ov,
      );
    },
    derivedParameters: (p) => ({
      DoublingTime: p.k! > 0 ? Math.LN2 / p.k! : Number.NaN,
      Tau: p.k! !== 0 ? 1 / p.k! : Number.NaN,
    }),
  },
  {
    id: 'logistic_growth',
    name: 'Logistic growth',
    category: 'exponential_growth',
    formula: 'Y = YM * Y0 / ((YM - Y0) * exp(-k * X) + Y0)',
    parameters: [
      { name: 'YM', description: 'Maximum population (carrying capacity)', defaultMin: 1e-12, positive: true },
      { name: 'Y0', description: 'Starting population at X = 0', defaultMin: 1e-250, positive: true },
      { name: 'k', description: 'Growth rate constant', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => {
      const ym = p[0]!;
      const y0 = p[1]!;
      const k = p[2]!;
      if (y0 > 0 && ym > y0) {
        return ym * sigmoid(k * x - Math.log((ym - y0) / y0));
      }
      if (y0 === ym) return ym;
      return (ym * y0) / ((ym - y0) * safeExp(-k * x) + y0);
    },
    jacobian: (x, p, out) => {
      const ym = p[0]!;
      const y0 = p[1]!;
      const k = p[2]!;
      if (y0 > 0 && ym > y0) {
        const t = k * x - Math.log((ym - y0) / y0);
        const prob = sigmoid(t);
        const q = sigmoid(-t);
        const ymMinusY0 = ym - y0;
        out[0] = prob * (prob - (q * y0) / ymMinusY0);
        out[1] = (ym * ym * prob * q) / (y0 * ymMinusY0);
        out[2] = ym * prob * q * x;
        return;
      }
      const e = safeExp(-k * x);
      const d = (ym - y0) * e + y0;
      const d2 = d * d;
      out[0] = (y0 * y0 * (1 - e)) / d2;
      out[1] = (ym * ym * e) / d2;
      out[2] = (ym * y0 * (ym - y0) * x * e) / d2;
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const estimateForYM = (ymCand: number): [number, number, number] => {
        const xsFit: number[] = [];
        const logits: number[] = [];
        for (let i = 0; i < s.xs.length; i++) {
          const yi = s.ys[i]!;
          if (yi > 0 && yi < 0.999 * ymCand) {
            xsFit.push(s.xs[i]!);
            logits.push(Math.log(yi / (ymCand - yi)));
          }
        }
        if (xsFit.length >= 2) {
          const ols = estimateLinearOLS(xsFit, logits);
          if (ols.slope > 1e-8 && Number.isFinite(ols.intercept)) {
            const y0Est = Math.max(1e-250, Math.min(ymCand * 0.999, ymCand * sigmoid(ols.intercept)));
            return [ymCand, y0Est, ols.slope];
          }
        }
        const { xCross, localSlope } = interpolateXAtY(s, 0.5 * ymCand);
        const rawK = (4 * localSlope) / ymCand;
        const kEst =
          rawK > 1e-6 && Number.isFinite(rawK)
            ? rawK
            : Math.max(2 / Math.max(s.xSpan, 1e-6), 1e-5);
        const y0Est = Math.max(1e-250, Math.min(ymCand * 0.999, ymCand * sigmoid(-kEst * xCross)));
        return [ymCand, y0Est, kEst];
      };
      const ym = Math.max(s.yMax * 1.15, 1e-3);
      return applyOverrides(
        EQUATION_CATALOG.logistic_growth!.parameters,
        estimateForYM(ym),
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      const buildSeed = (ymCand: number): number[] => {
        const xsFit: number[] = [];
        const logits: number[] = [];
        for (let i = 0; i < s.xs.length; i++) {
          const yi = s.ys[i]!;
          if (yi > 0 && yi < 0.999 * ymCand) {
            xsFit.push(s.xs[i]!);
            logits.push(Math.log(yi / (ymCand - yi)));
          }
        }
        if (xsFit.length >= 2) {
          const ols = estimateLinearOLS(xsFit, logits);
          if (ols.slope > 1e-8 && Number.isFinite(ols.intercept)) {
            const y0Est = Math.max(1e-250, Math.min(ymCand * 0.999, ymCand * sigmoid(ols.intercept)));
            return [ymCand, y0Est, ols.slope];
          }
        }
        const { xCross } = interpolateXAtY(s, 0.5 * ymCand);
        const kEst = Math.max(base[2]!, 1e-5);
        const y0Est = Math.max(1e-250, Math.min(ymCand * 0.999, ymCand * sigmoid(-kEst * xCross)));
        return [ymCand, y0Est, kEst];
      };
      return [
        base.slice(),
        buildSeed(Math.max(s.yMax * 1.05, 1e-3)),
        buildSeed(Math.max(s.yMax * 1.6, 1e-3)),
        buildSeed(Math.max(s.yMax * 3.0, 1e-3)),
      ];
    },
    derivedParameters: (p) => {
      const ym = p.YM!;
      const y0 = p.Y0!;
      const k = p.k!;
      return {
        doublingTime: k > 0 ? Math.LN2 / k : Number.NaN,
        inflectionX: ym > y0 && y0 > 0 && k > 0 ? Math.log((ym - y0) / y0) / k : Number.NaN,
        maxGrowthRate: ym > 0 && k > 0 ? (k * ym) / 4 : Number.NaN,
      };
    },
  },
  {
    id: 'gompertz_growth',
    name: 'Gompertz growth',
    category: 'exponential_growth',
    formula: 'Y = YM * (Y0 / YM)^exp(-k * X)',
    parameters: [
      { name: 'YM', description: 'Maximum asymptotic population', defaultMin: 1e-12, positive: true },
      { name: 'Y0', description: 'Starting population at X = 0', defaultMin: 1e-250, positive: true },
      { name: 'k', description: 'Growth rate constant', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => {
      const ym = p[0]!;
      const y0 = p[1]!;
      const k = p[2]!;
      if (!(ym > 0) || !(y0 > 0)) return Number.NaN;
      return ym * safeExp(Math.log(y0 / ym) * safeExp(-k * x));
    },
    jacobian: (x, p, out) => {
      const ym = p[0]!;
      const y0 = p[1]!;
      const k = p[2]!;
      if (!(ym > 0) || !(y0 > 0)) {
        out[0] = Number.NaN;
        out[1] = Number.NaN;
        out[2] = Number.NaN;
        return;
      }
      const kx = k * x;
      const e = safeExp(-kx);
      const logRatio = Math.log(y0 / ym);
      const expTerm = safeExp(logRatio * e);
      const yVal = ym * expTerm;
      const oneMinusE = kx >= -700 && kx <= 0.5 ? -Math.expm1(-kx) : 1 - e;
      out[0] = expTerm * oneMinusE;
      out[1] = (yVal * e) / y0;
      out[2] = -yVal * logRatio * x * e;
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const y0Min = 1e-250;
      const estimateForYM = (ymCand: number): [number, number, number] => {
        const xsFit: number[] = [];
        const ws: number[] = [];
        for (let i = 0; i < s.xs.length; i++) {
          const yi = s.ys[i]!;
          if (yi > 0 && yi < 0.999 * ymCand) {
            const inner = Math.log(ymCand / yi);
            if (inner > 0) {
              xsFit.push(s.xs[i]!);
              ws.push(Math.log(inner));
            }
          }
        }
        const bMax = Math.log(ymCand / y0Min);
        if (xsFit.length >= 2) {
          const ols = estimateLinearOLS(xsFit, ws);
          const kRaw = -ols.slope;
          if (kRaw > 1e-8 && Number.isFinite(ols.intercept)) {
            if (ols.intercept <= Math.log(bMax)) {
              const b = Math.exp(ols.intercept);
              const y0Est = Math.max(y0Min, Math.min(ymCand * 0.999, ymCand * safeExp(-b)));
              return [ymCand, y0Est, kRaw];
            }
            // Offset-X regime where exact Y0(0) underflows Float64: anchor Y0 near y0Min
            // and solve k so the curve passes directly through the data centroid.
            let xMean = 0;
            let wMean = 0;
            for (let i = 0; i < xsFit.length; i++) {
              xMean += xsFit[i]!;
              wMean += ws[i]!;
            }
            xMean /= xsFit.length;
            wMean /= ws.length;
            const kAdj =
              xMean > 1e-9
                ? Math.max(1e-8, (Math.log(bMax) - wMean) / xMean)
                : kRaw;
            return [ymCand, y0Min * 10, kAdj];
          }
        }
        const kFallback = 2 / Math.max(s.xSpan, 1e-6);
        const y0Fallback = Math.max(Math.min(s.yLowX, ymCand * 0.5), ymCand * 0.01);
        return [ymCand, y0Fallback, kFallback];
      };
      const ym = Math.max(s.yMax * 1.25, 1e-3);
      return applyOverrides(
        EQUATION_CATALOG.gompertz_growth!.parameters,
        estimateForYM(ym),
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      const y0Min = 1e-250;
      const buildSeed = (ymCand: number): number[] => {
        const xsFit: number[] = [];
        const ws: number[] = [];
        for (let i = 0; i < s.xs.length; i++) {
          const yi = s.ys[i]!;
          if (yi > 0 && yi < 0.999 * ymCand) {
            const inner = Math.log(ymCand / yi);
            if (inner > 0) {
              xsFit.push(s.xs[i]!);
              ws.push(Math.log(inner));
            }
          }
        }
        const bMax = Math.log(ymCand / y0Min);
        if (xsFit.length >= 2) {
          const ols = estimateLinearOLS(xsFit, ws);
          const kRaw = -ols.slope;
          if (kRaw > 1e-8 && Number.isFinite(ols.intercept)) {
            if (ols.intercept <= Math.log(bMax)) {
              const b = Math.exp(ols.intercept);
              const y0Est = Math.max(y0Min, Math.min(ymCand * 0.999, ymCand * safeExp(-b)));
              return [ymCand, y0Est, kRaw];
            }
            let xMean = 0;
            let wMean = 0;
            for (let i = 0; i < xsFit.length; i++) {
              xMean += xsFit[i]!;
              wMean += ws[i]!;
            }
            xMean /= xsFit.length;
            wMean /= ws.length;
            const kAdj =
              xMean > 1e-9
                ? Math.max(1e-8, (Math.log(bMax) - wMean) / xMean)
                : kRaw;
            return [ymCand, y0Min * 10, kAdj];
          }
        }
        return [ymCand, base[1]!, base[2]!];
      };
      return [
        base.slice(),
        buildSeed(Math.max(s.yMax * 1.08, 1e-3)),
        buildSeed(Math.max(s.yMax * 2.5, 1e-3)),
        buildSeed(Math.max(s.yMax * 10.0, 1e-3)),
        buildSeed(Math.max(s.yMax * 100.0, 1e-3)),
      ];
    },
    derivedParameters: (p) => {
      const ym = p.YM!;
      const y0 = p.Y0!;
      const k = p.k!;
      return {
        doublingTime: k > 0 ? Math.LN2 / k : Number.NaN,
        inflectionX: ym > y0 && y0 > 0 && k > 0 ? Math.log(Math.log(ym / y0)) / k : Number.NaN,
        maxGrowthRate: ym > 0 && k > 0 ? (k * ym) / Math.E : Number.NaN,
      };
    },
  },
  {
    id: 'richards_growth',
    name: 'Richards generalized logistic growth',
    category: 'exponential_growth',
    formula: 'Y = YM / (1 + exp(-k * (X - Xmid)))^(1 / nu)',
    parameters: [
      { name: 'YM', description: 'Maximum population (carrying capacity)', defaultMin: 1e-12, positive: true },
      { name: 'Xmid', description: 'Location parameter (equals inflection X when nu = 1)' },
      { name: 'k', description: 'Growth rate constant', defaultMin: 1e-15, positive: true },
      { name: 'nu', description: 'Asymmetry shape parameter (1 = logistic, -> 0+ = Gompertz)', defaultMin: 1e-4, positive: true },
    ],
    evaluate: (x, p) => {
      const ym = p[0]!;
      const xmid = p[1]!;
      const k = p[2]!;
      const nu = p[3]!;
      if (!(ym > 0) || !(nu > 0)) return Number.NaN;
      const t = -k * (x - xmid);
      return ym * safeExp(-log1pExp(t) / nu);
    },
    jacobian: (x, p, out) => {
      const ym = p[0]!;
      const xmid = p[1]!;
      const k = p[2]!;
      const nu = p[3]!;
      if (!(ym > 0) || !(nu > 0)) {
        out[0] = Number.NaN;
        out[1] = Number.NaN;
        out[2] = Number.NaN;
        out[3] = Number.NaN;
        return;
      }
      const t = -k * (x - xmid);
      const l1p = log1pExp(t);
      const expTerm = safeExp(-l1p / nu);
      const yVal = ym * expTerm;
      const prob = sigmoid(t);
      out[0] = expTerm;
      out[1] = -(yVal * k * prob) / nu;
      out[2] = (yVal * (x - xmid) * prob) / nu;
      out[3] = (yVal * l1p) / (nu * nu);
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const ym = Math.max(s.yMax * 1.08, 1e-3);
      const xsFit: number[] = [];
      const logits: number[] = [];
      for (let i = 0; i < s.xs.length; i++) {
        const yi = s.ys[i]!;
        if (yi > 0 && yi < 0.999 * ym) {
          xsFit.push(s.xs[i]!);
          logits.push(Math.log(yi / (ym - yi)));
        }
      }
      let k = Math.max(2 / Math.max(s.xSpan, 1e-6), 1e-5);
      let xmid = s.xMedian;
      if (xsFit.length >= 2) {
        const ols = estimateLinearOLS(xsFit, logits);
        if (ols.slope > 1e-8 && Number.isFinite(ols.intercept)) {
          k = ols.slope;
          xmid = -ols.intercept / ols.slope;
        }
      } else {
        const { xCross, localSlope } = interpolateXAtY(s, 0.5 * ym);
        xmid = xCross;
        const rawK = (4 * localSlope) / ym;
        if (rawK > 1e-6 && Number.isFinite(rawK)) k = rawK;
      }
      return applyOverrides(
        EQUATION_CATALOG.richards_growth!.parameters,
        [ym, xmid, k, 1.0],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      const seeds: number[][] = [base.slice()];
      for (const ymMult of [1.05, 1.3]) {
        const ym = Math.max(s.yMax * ymMult, 1e-3);
        for (const nu of [0.35, 1.0, 2.5]) {
          seeds.push([ym, base[1]!, base[2]!, nu]);
        }
      }
      return seeds;
    },
    derivedParameters: (p) => {
      const ym = p.YM!;
      const xmid = p.Xmid!;
      const k = p.k!;
      const nu = p.nu!;
      const valid = ym > 0 && k > 0 && nu > 0;
      return {
        doublingTime: k > 0 ? Math.LN2 / k : Number.NaN,
        inflectionX: valid ? xmid - Math.log(nu) / k : Number.NaN,
        maxGrowthRate: valid ? (k * ym) / Math.pow(1 + nu, 1 + 1 / nu) : Number.NaN,
      };
    },
  },

  // ==================== 5. PEAKS ====================
  {
    id: 'gaussian_peak',
    name: 'Gaussian',
    category: 'peaks',
    formula: 'Y = Amplitude * exp(-0.5 * ((X - Mean) / SD)^2)',
    parameters: [
      { name: 'Amplitude', description: 'Peak height' },
      { name: 'Mean', description: 'Peak center X' },
      { name: 'SD', description: 'Standard deviation (width)', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => {
      const z = (x - p[1]!) / p[2]!;
      return p[0]! * safeExp(-0.5 * z * z);
    },
    jacobian: (x, p, out) => {
      const z = (x - p[1]!) / p[2]!;
      const e = safeExp(-0.5 * z * z);
      out[0] = e;
      out[1] = p[0]! * e * (z / p[2]!);
      out[2] = p[0]! * e * ((z * z) / p[2]!);
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const amp = s.peakY;
      const mean = s.peakX;
      // Estimate FWHM around peak
      const half = 0.5 * amp;
      let leftX = s.xMin;
      let rightX = s.xMax;
      for (let i = 0; i < s.xs.length; i++) {
        if (s.xs[i]! <= mean && s.ys[i]! <= half) leftX = s.xs[i]!;
      }
      for (let i = s.xs.length - 1; i >= 0; i--) {
        if (s.xs[i]! >= mean && s.ys[i]! <= half) rightX = s.xs[i]!;
      }
      const fwhm = Math.max(rightX - leftX, 0.1 * s.xSpan);
      const sd = fwhm / 2.3548200450309493;
      return applyOverrides(EQUATION_CATALOG.gaussian_peak!.parameters, [amp, mean, sd], ov);
    },
    multiStartSeeds: (_x, _y, base) => [
      [base[0]!, base[1]!, base[2]! * 0.4],
      base.slice(),
      [base[0]!, base[1]!, base[2]! * 2.0],
    ],
    derivedParameters: (p) => ({
      FWHM: 2.3548200450309493 * p.SD!,
      Area: p.Amplitude! * p.SD! * Math.sqrt(2 * Math.PI),
    }),
  },
  {
    id: 'lorentzian_peak',
    name: 'Lorentzian',
    category: 'peaks',
    formula: 'Y = Amplitude / (1 + ((X - Center) / Width)^2)',
    parameters: [
      { name: 'Amplitude', description: 'Peak height' },
      { name: 'Center', description: 'Peak center X' },
      { name: 'Width', description: 'Half-width at half-maximum (HWHM)', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => {
      const z = (x - p[1]!) / p[2]!;
      return p[0]! / (1 + z * z);
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const amp = s.peakY;
      const center = s.peakX;
      const half = 0.5 * amp;
      let leftX = s.xMin;
      let rightX = s.xMax;
      for (let i = 0; i < s.xs.length; i++) {
        if (s.xs[i]! <= center && s.ys[i]! <= half) leftX = s.xs[i]!;
      }
      for (let i = s.xs.length - 1; i >= 0; i--) {
        if (s.xs[i]! >= center && s.ys[i]! <= half) rightX = s.xs[i]!;
      }
      const width = Math.max(0.5 * (rightX - leftX), 0.05 * s.xSpan);
      return applyOverrides(
        EQUATION_CATALOG.lorentzian_peak!.parameters,
        [amp, center, width],
        ov,
      );
    },
    multiStartSeeds: (_x, _y, base) => [
      [base[0]!, base[1]!, base[2]! * 0.4],
      base.slice(),
      [base[0]!, base[1]!, base[2]! * 2.0],
    ],
    derivedParameters: (p) => ({
      FWHM: 2 * p.Width!,
      Area: Math.PI * p.Amplitude! * p.Width!,
    }),
  },

  // ==================== 6. LINEAR & POLYNOMIAL ====================
  {
    id: 'simple_linear',
    name: 'Simple linear regression',
    category: 'linear_polynomial',
    formula: 'Y = Slope * X + YIntercept',
    parameters: [
      { name: 'Slope', description: 'Slope (dY/dX)' },
      { name: 'YIntercept', description: 'Y value when X = 0' },
    ],
    evaluate: (x, p) => p[0]! * x + p[1]!,
    jacobian: (x, _p, out) => {
      out[0] = x;
      out[1] = 1;
    },
    initialGuess: (x, y, ov) => {
      const ols = estimateLinearOLS(x, y);
      return applyOverrides(
        EQUATION_CATALOG.simple_linear!.parameters,
        [ols.slope, ols.intercept],
        ov,
      );
    },
    derivedParameters: (p) => ({
      XIntercept: Math.abs(p.Slope!) > 1e-15 ? -p.YIntercept! / p.Slope! : Number.NaN,
    }),
  },
  {
    id: 'polynomial_quadratic',
    name: 'Second order polynomial (quadratic)',
    category: 'linear_polynomial',
    formula: 'Y = B0 + B1 * X + B2 * X^2',
    parameters: [
      { name: 'B0', description: 'Intercept' },
      { name: 'B1', description: 'Linear coefficient' },
      { name: 'B2', description: 'Quadratic coefficient' },
    ],
    evaluate: (x, p) => p[0]! + x * (p[1]! + x * p[2]!),
    jacobian: (x, _p, out) => {
      out[0] = 1;
      out[1] = x;
      out[2] = x * x;
    },
    initialGuess: (x, y, ov) => {
      const ols = estimateLinearOLS(x, y);
      return applyOverrides(
        EQUATION_CATALOG.polynomial_quadratic!.parameters,
        [ols.intercept, ols.slope, 0],
        ov,
      );
    },
  },
  {
    id: 'polynomial_cubic',
    name: 'Third order polynomial (cubic)',
    category: 'linear_polynomial',
    formula: 'Y = B0 + B1 * X + B2 * X^2 + B3 * X^3',
    parameters: [
      { name: 'B0', description: 'Intercept' },
      { name: 'B1', description: 'Linear coefficient' },
      { name: 'B2', description: 'Quadratic coefficient' },
      { name: 'B3', description: 'Cubic coefficient' },
    ],
    evaluate: (x, p) => p[0]! + x * (p[1]! + x * (p[2]! + x * p[3]!)),
    jacobian: (x, _p, out) => {
      out[0] = 1;
      out[1] = x;
      out[2] = x * x;
      out[3] = x * x * x;
    },
    initialGuess: (x, y, ov) => {
      const ols = estimateLinearOLS(x, y);
      return applyOverrides(
        EQUATION_CATALOG.polynomial_cubic!.parameters,
        [ols.intercept, ols.slope, 0, 0],
        ov,
      );
    },
  },
];

export const EQUATION_CATALOG: Readonly<Record<string, EquationDefinition>> = Object.freeze(
  Object.assign(
    Object.create(null) as Record<string, EquationDefinition>,
    Object.fromEntries(EQUATIONS_LIST.map((eq) => [eq.id, eq])),
  ),
);

export const EQUATION_ALIASES: Readonly<Record<string, string>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, string>, {
  // Shorthand aliases
  '4pl': 'dose_response_4pl_log_agonist',
  '4pl_agonist': 'dose_response_4pl_log_agonist',
  '4pl_log_agonist': 'dose_response_4pl_log_agonist',
  '4pl_inhibitor': 'dose_response_4pl_log_inhibitor',
  '4pl_log_inhibitor': 'dose_response_4pl_log_inhibitor',
  '3pl': 'dose_response_3pl_log_agonist',
  '3pl_agonist': 'dose_response_3pl_log_agonist',
  '3pl_inhibitor': 'dose_response_3pl_log_inhibitor',
  '4pl_norm_agonist': 'dose_response_4pl_normalized_agonist',
  '4pl_norm_inhibitor': 'dose_response_4pl_normalized_inhibitor',
  '3pl_norm_agonist': 'dose_response_3pl_normalized_agonist',
  '3pl_norm_inhibitor': 'dose_response_3pl_normalized_inhibitor',
  '4pl_linear_agonist': 'dose_response_4pl_linear_agonist',
  '4pl_linear_inhibitor': 'dose_response_4pl_linear_inhibitor',
  '5pl': 'dose_response_5pl',
  biphasic: 'dose_response_biphasic',
  bell_shaped: 'dose_response_bell_shaped',
  schild: 'gaddum_schild_ec50_shift',
  mm: 'michaelis_menten',
  hill: 'allosteric_sigmoidal',
  kcat: 'kcat_enzyme',
  morrison: 'morrison_tight_binding',
  one_site_specific: 'binding_one_site_specific',
  one_site_total: 'binding_one_site_total',
  two_site_specific: 'binding_two_site_specific',
  one_site_ki: 'binding_competitive_one_site_ki',
  two_site_ki: 'binding_competitive_two_site_ki',
  decay_1phase: 'one_phase_decay',
  decay_2phase: 'two_phase_decay',
  assoc_1phase: 'one_phase_association',
  assoc_2phase: 'two_phase_association',
  exp_growth: 'exponential_growth',
  logistic: 'logistic_growth',
  gompertz: 'gompertz_growth',
  richards: 'richards_growth',
  gaussian: 'gaussian_peak',
  lorentzian: 'lorentzian_peak',
  linear: 'simple_linear',
  quadratic: 'polynomial_quadratic',
  cubic: 'polynomial_cubic',
  // Canonical schema EquationId aliases
  log_agonist_4pl: 'dose_response_4pl_log_agonist',
  log_inhibitor_4pl: 'dose_response_4pl_log_inhibitor',
  log_agonist_3pl: 'dose_response_3pl_log_agonist',
  log_inhibitor_3pl: 'dose_response_3pl_log_inhibitor',
  log_agonist_4pl_norm: 'dose_response_4pl_normalized_agonist',
  log_inhibitor_4pl_norm: 'dose_response_4pl_normalized_inhibitor',
  log_agonist_3pl_norm: 'dose_response_3pl_normalized_agonist',
  log_inhibitor_3pl_norm: 'dose_response_3pl_normalized_inhibitor',
  agonist_4pl: 'dose_response_4pl_linear_agonist',
  inhibitor_4pl: 'dose_response_4pl_linear_inhibitor',
  asymmetric_5pl: 'dose_response_5pl',
  biphasic_dose_response: 'dose_response_biphasic',
  bell_shaped_dose_response: 'dose_response_bell_shaped',
  gaddum_schild: 'gaddum_schild_ec50_shift',
  one_site_fit_ki: 'binding_competitive_one_site_ki',
  two_site_fit_ki: 'binding_competitive_two_site_ki',
  association_kinetics: 'binding_association_kinetics',
  dissociation_kinetics: 'binding_dissociation_kinetics',
  }),
);

/**
 * Look up a built-in equation by canonical ID or common shorthand alias.
 */
export function getEquation(idOrAlias: string): EquationDefinition | undefined {
  if (typeof idOrAlias !== 'string') return undefined;
  if (Object.prototype.hasOwnProperty.call(EQUATION_CATALOG, idOrAlias)) {
    return EQUATION_CATALOG[idOrAlias];
  }
  const lower = idOrAlias.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(EQUATION_ALIASES, lower)) {
    const canonical = EQUATION_ALIASES[lower]!;
    return Object.prototype.hasOwnProperty.call(EQUATION_CATALOG, canonical)
      ? EQUATION_CATALOG[canonical]
      : undefined;
  }
  return undefined;
}

/**
 * List built-in equations, optionally filtered by category.
 */
export function listEquations(category?: EquationCategory): readonly EquationDefinition[] {
  if (!category) return EQUATIONS_LIST;
  return EQUATIONS_LIST.filter((e) => e.category === category);
}

/**
 * Build a validated custom `EquationDefinition` using the safe recursive-descent AST parser.
 */
export function createCustomEquation(spec: CustomEquationSpec): EquationDefinition {
  const parsed = parseExpression(spec.expression);
  let indep = spec.independentVar;
  if (!indep && parsed.lhs) {
    const fnArgMatch = /^[A-Za-z_][A-Za-z0-9_]*\(([A-Za-z_][A-Za-z0-9_]*)\)$/.exec(parsed.lhs);
    if (fnArgMatch?.[1]) {
      indep = fnArgMatch[1];
    }
  }
  indep = indep ?? 'x';
  const indepVars = indep === 'x' || indep === 'X' ? ['x', 'X'] : [indep];
  const hasIndep = indepVars.some((v) => parsed.identifiers.includes(v));
  const explicitParams = new Set(spec.parameterOrder ?? []);
  const indexedPredictors = parsed.identifiers.filter(
    (id) => /^[xX]\d+$/.test(id) && !indepVars.includes(id) && !explicitParams.has(id),
  );
  if (!hasIndep && indexedPredictors.length > 0) {
    throw new CustomExpressionError(
      `Unsupported multi-predictor variable(s) (${indexedPredictors.join(', ')}): custom equations support a single independent variable "${indep}", which was not found in the expression`,
      0,
    );
  }
  const discovered = extractParameterNames(parsed, indepVars);
  const paramNames =
    spec.parameterOrder && spec.parameterOrder.length > 0
      ? [...spec.parameterOrder]
      : discovered;

  const parameters: ParameterSpec[] = paramNames.map((name) => {
    const b =
      spec.bounds && Object.hasOwn(spec.bounds, name) ? spec.bounds[name] : undefined;
    return {
      name,
      description: `Custom parameter ${name}`,
      ...(b?.min !== undefined ? { defaultMin: b.min } : {}),
      ...(b?.max !== undefined ? { defaultMax: b.max } : {}),
    };
  });

  const evaluator = compileAstEvaluator(parsed, paramNames, indep);

  return {
    id: spec.id ?? 'custom',
    name: spec.name ?? 'Custom equation',
    category: 'custom',
    formula: parsed.source,
    parameters,
    evaluate: evaluator,
    initialGuess: (_x, _y, overrides) =>
      paramNames.map((name) => {
        if (
          overrides &&
          Object.hasOwn(overrides, name) &&
          overrides[name] !== undefined &&
          Number.isFinite(overrides[name]!)
        ) {
          return overrides[name]!;
        }
        if (
          spec.initialGuesses &&
          Object.hasOwn(spec.initialGuesses, name) &&
          spec.initialGuesses[name] !== undefined &&
          Number.isFinite(spec.initialGuesses[name]!)
        ) {
          return spec.initialGuesses[name]!;
        }
        const b =
          spec.bounds && Object.hasOwn(spec.bounds, name) ? spec.bounds[name] : undefined;
        if (b?.min !== undefined && b?.max !== undefined) {
          return 0.5 * (b.min + b.max);
        }
        if (b?.min !== undefined && b.min > 1) return b.min + 1;
        if (b?.max !== undefined && b.max < 1) return b.max - 1;
        return 1.0;
      }),
  };
}

/**
 * Compile a custom equation string or spec into a validated `EquationDefinition`
 * using the safe recursive-descent AST parser (zero `eval` / `Function`).
 */
export function compileCustomEquation(
  exprOrSpec: string | CustomEquationSpec,
): EquationDefinition {
  if (typeof exprOrSpec === 'string') {
    return createCustomEquation({ expression: exprOrSpec });
  }
  return createCustomEquation(exprOrSpec);
}

// ---------- Log10 Concentration Validation & Vehicle Control Isolation (P0-SC-7) ----------

const LOG_CONCENTRATION_EQUATION_IDS = new Set<string>([
  'log_inhibitor_4pl',
  'log_agonist_4pl',
  'log_inhibitor_3pl',
  'log_agonist_3pl',
  'log_inhibitor_4pl_norm',
  'log_agonist_4pl_norm',
  'asymmetric_5pl',
  'bell_shaped',
  'biphasic',
  'ec_anything',
  'dose_response_4pl_log_inhibitor',
  'dose_response_4pl_log_agonist',
  'dose_response_3pl_log_inhibitor',
  'dose_response_3pl_log_agonist',
  'dose_response_4pl_norm_log_inhibitor',
  'dose_response_4pl_norm_log_agonist',
  'dose_response_5pl_asymmetric',
  'dose_response_bell_shaped',
  'dose_response_biphasic',
  'dose_response_ec_anything',
]);

const STANDARD_CONCENTRATION_UNITS = new Set([
  'm',
  'mm',
  'um',
  'µm',
  'μm',
  'nm',
  'pm',
  'fm',
  'mg/ml',
  'ug/ml',
  'µg/ml',
  'μg/ml',
  'ng/ml',
  'pg/ml',
  'log10(m)',
  'log(m)',
  'log10(um)',
  'log10(µm)',
  'log10(nm)',
]);

/** Returns true when `equationId` expects `X = log10(concentration)`. */
export function isLogConcentrationEquationId(equationId: string): boolean {
  if (LOG_CONCENTRATION_EQUATION_IDS.has(equationId)) return true;
  const resolved = getEquation(equationId);
  return resolved ? LOG_CONCENTRATION_EQUATION_IDS.has(resolved.id) : false;
}

export interface LogConcentrationValidationInput {
  equationId: string;
  xValues: readonly (number | null)[];
  xScale?: 'linear' | 'log10';
  xUnits?: string;
  xTitle?: string;
  xLog10Applied?: boolean;
}

export interface LogConcentrationValidationResult {
  ok: boolean;
  isLogEquation: boolean;
  xScale: 'linear' | 'log10' | 'unspecified';
  xUnits?: string;
  suspectedLinearX: boolean;
  zeroVehicleIndices: number[];
  error?: string;
  warnings: string[];
}

/**
 * Validate concentration scale, units, and 0-concentration vehicle controls before
 * fitting a `log10(concentration)` equation such as `log_inhibitor_4pl`.
 */
export function validateLogConcentrationX(
  input: LogConcentrationValidationInput,
): LogConcentrationValidationResult {
  const isLogEq = isLogConcentrationEquationId(input.equationId);
  const effectiveScale: 'linear' | 'log10' | 'unspecified' =
    input.xScale ?? (input.xLog10Applied ? 'log10' : 'unspecified');
  const trimmedUnits = input.xUnits?.trim() || undefined;
  const warnings: string[] = [];

  const finiteX: Array<{ idx: number; val: number }> = [];
  for (let i = 0; i < input.xValues.length; i++) {
    const v = input.xValues[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      finiteX.push({ idx: i, val: v });
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minPositiveX = Infinity;
  let hasNegativeX = false;
  const zeroIndices: number[] = [];
  for (const { idx, val } of finiteX) {
    if (val < minX) minX = val;
    if (val > maxX) maxX = val;
    if (val < 0) hasNegativeX = true;
    else if (val === 0) zeroIndices.push(idx);
    else if (val < minPositiveX) minPositiveX = val;
  }

  // Linear concentration hallmark: all X >= 0, wide positive range (>100x or max > 20)
  // without an explicit log10 scale declaration.
  const positiveRatio =
    Number.isFinite(minPositiveX) && minPositiveX > 0 && maxX > 0 ? maxX / minPositiveX : 0;
  const suspectedLinearX =
    isLogEq &&
    effectiveScale !== 'log10' &&
    finiteX.length >= 3 &&
    !hasNegativeX &&
    (effectiveScale === 'linear' || (maxX > 20 && positiveRatio >= 100));

  const zeroVehicleIndices =
    effectiveScale === 'linear' || suspectedLinearX ? zeroIndices : [];

  if (!isLogEq) {
    return {
      ok: true,
      isLogEquation: false,
      xScale: effectiveScale,
      ...(trimmedUnits ? { xUnits: trimmedUnits } : {}),
      suspectedLinearX: false,
      zeroVehicleIndices: [],
      warnings,
    };
  }

  // Hard refusal when table explicitly declares linear X scale for a log10(concentration) model
  if (effectiveScale === 'linear') {
    const unitHint = trimmedUnits ? ` (xUnits="${trimmedUnits}")` : '';
    const zeroHint =
      zeroIndices.length > 0
        ? ` Found ${zeroIndices.length} zero-concentration vehicle control row(s) that must be isolated before log10 transform.`
        : '';
    return {
      ok: false,
      isLogEquation: true,
      xScale: 'linear',
      ...(trimmedUnits ? { xUnits: trimmedUnits } : {}),
      suspectedLinearX: true,
      zeroVehicleIndices: zeroIndices,
      error: `Cannot fit log10 concentration equation "${input.equationId}" directly on linear X values (xScale="linear"${unitHint}). Apply a log10(X) transform first to convert concentrations and isolate 0-concentration vehicle controls, or use a linear concentration model.${zeroHint}`,
      warnings,
    };
  }

  if (suspectedLinearX) {
    warnings.push(
      `X values for "${input.equationId}" span ${minX}..${maxX} with no negative values (ratio ~${Math.round(positiveRatio)}x), suggesting untransformed linear concentrations rather than log10(concentration). Set xScale="linear" and apply a log10(X) transform first, or set xScale="log10" if values are already log10-transformed.${zeroVehicleIndices.length > 0 ? ` Detected ${zeroVehicleIndices.length} zero-concentration vehicle control row(s).` : ''}`,
    );
  }

  if (!trimmedUnits && !/\b(m|mm|um|µm|μm|nm|pm|log10|log)\b/i.test(input.xTitle ?? '')) {
    warnings.push(
      `Concentration units (xUnits, e.g. M, mM, uM, nM) are unspecified for "${input.equationId}"; derived EC50/IC50 values (10^LogEC50) inherit the unverified input concentration unit.`,
    );
  } else if (trimmedUnits && !STANDARD_CONCENTRATION_UNITS.has(trimmedUnits.toLowerCase())) {
    warnings.push(
      `Non-standard concentration unit "${trimmedUnits}" recorded on "${input.equationId}"; verify EC50/IC50 scaling consistency.`,
    );
  }

  return {
    ok: true,
    isLogEquation: true,
    xScale: effectiveScale,
    ...(trimmedUnits ? { xUnits: trimmedUnits } : {}),
    suspectedLinearX,
    zeroVehicleIndices,
    warnings,
  };
}

export interface PreparedLogConcentrationSeries {
  logX: number[];
  y: number[];
  rowIndices: number[];
  vehicleControls: Array<{ rowIndex: number; y: number }>;
  xScale: 'log10';
  originalUnits?: string;
}

/**
 * Safely convert a linear concentration series into `log10(X)` for 4PL/3PL fitting:
 * - Refuses double-log10 transformation when `xScale === 'log10'`
 * - Isolates `x === 0` vehicle controls cleanly into `vehicleControls[]` instead of producing `-Infinity`
 * - Rejects negative linear concentrations (`x < 0`)
 */
export function prepareLogConcentrationSeries(
  xValues: readonly (number | null)[],
  yValues: readonly (number | null)[],
  options: { xScale: 'linear' | 'log10'; xUnits?: string; autoLogTransform?: boolean },
): PreparedLogConcentrationSeries {
  const autoLog = options.autoLogTransform ?? true;
  if (options.xScale === 'log10' && autoLog) {
    throw new Error(
      'Double-log10 transform refused: series is already marked xScale="log10". Pass autoLogTransform: false to use log10 X values directly.',
    );
  }

  const logX: number[] = [];
  const y: number[] = [];
  const rowIndices: number[] = [];
  const vehicleControls: Array<{ rowIndex: number; y: number }> = [];
  const n = Math.min(xValues.length, yValues.length);

  for (let i = 0; i < n; i++) {
    const xv = xValues[i];
    const yv = yValues[i];
    if (typeof xv !== 'number' || !Number.isFinite(xv)) continue;
    if (typeof yv !== 'number' || !Number.isFinite(yv)) continue;

    if (options.xScale === 'linear') {
      if (xv < 0) {
        throw new Error(
          `Invalid negative linear concentration (${xv}) at row ${i}; linear concentrations must be >= 0.`,
        );
      }
      if (xv === 0) {
        vehicleControls.push({ rowIndex: i, y: yv });
        continue;
      }
      logX.push(Math.log10(xv));
      y.push(yv);
      rowIndices.push(i);
    } else {
      logX.push(xv);
      y.push(yv);
      rowIndices.push(i);
    }
  }

  return {
    logX,
    y,
    rowIndices,
    vehicleControls,
    xScale: 'log10',
    ...(options.xUnits ? { originalUnits: options.xUnits } : {}),
  };
}
