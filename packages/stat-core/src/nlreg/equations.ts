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
      { name: 'nH1', description: 'Slope of first limb' },
      { name: 'nH2', description: 'Slope of second limb' },
    ],
    evaluate: (x, p) => {
      const dip = p[2]!;
      const limb1 = (p[0]! - dip) * invOnePlusPow10((p[3]! - x) * p[5]!);
      const limb2 = (p[1]! - dip) * invOnePlusPow10((x - p[4]!) * p[6]!);
      return dip + limb1 + limb2;
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const isPeak = s.peakY > Math.max(s.yLowX, s.yHighX);
      const dip = isPeak ? s.yMax : s.yMin;
      return applyOverrides(
        EQUATION_CATALOG.dose_response_bell_shaped!.parameters,
        [s.yLowX, s.yHighX, dip, s.xQ25, s.xQ75, -1, -1],
        ov,
      );
    },
    multiStartSeeds: (x, y, base) => {
      const s = summarizeXY(x, y);
      return [
        base.slice(),
        [base[0]!, base[1]!, base[2]!, s.xMin + 0.3 * s.xSpan, s.xMin + 0.7 * s.xSpan, 1, 1],
        [base[0]!, base[1]!, base[2]!, s.xMin + 0.3 * s.xSpan, s.xMin + 0.7 * s.xSpan, -1, -1],
      ];
    },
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
    evaluate: (x, p) => p[0]! + (p[1]! - p[0]!) * (1 - safeExp(-p[2]! * x)),
    jacobian: (x, p, out) => {
      const e = safeExp(-p[2]! * x);
      out[0] = e;
      out[1] = 1 - e;
      out[2] = (p[1]! - p[0]!) * x * e;
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const k = Math.max(estimateDecayK(s, s.yLowX, s.yHighX), 1e-8);
      return applyOverrides(
        EQUATION_CATALOG.one_phase_association!.parameters,
        [s.yLowX, s.yHighX, k],
        ov,
      );
    },
    multiStartSeeds: (_x, _y, base) => [
      [base[0]!, base[1]!, base[2]! * 0.2],
      [base[0]!, base[1]!, base[2]!],
      [base[0]!, base[1]!, base[2]! * 4.0],
    ],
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
      { name: 'Y0', description: 'Starting population at X = 0', defaultMin: 1e-15, positive: true },
      { name: 'k', description: 'Growth rate constant', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => {
      const ym = p[0]!;
      const y0 = p[1]!;
      const k = p[2]!;
      return (ym * y0) / ((ym - y0) * safeExp(-k * x) + y0);
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const ym = Math.max(s.yMax * 1.05, 1e-3);
      const y0 = Math.max(Math.min(s.yLowX, ym * 0.5), ym * 0.01);
      const { xCross, localSlope } = interpolateXAtY(s, 0.5 * ym);
      const rawK = (4 * localSlope) / ym;
      const k =
        rawK > 1e-6 && Number.isFinite(rawK)
          ? rawK
          : Math.log(Math.max((ym - y0) / y0, 2)) / Math.max(xCross - s.xMin, 0.25 * s.xSpan);
      return applyOverrides(
        EQUATION_CATALOG.logistic_growth!.parameters,
        [ym, y0, Math.max(k, 1e-5)],
        ov,
      );
    },
    multiStartSeeds: (_x, _y, base) => [
      [base[0]!, base[1]!, base[2]! * 0.3],
      base.slice(),
      [base[0]! * 1.1, base[1]! * 0.5, base[2]! * 2.5],
    ],
  },
  {
    id: 'gompertz_growth',
    name: 'Gompertz growth',
    category: 'exponential_growth',
    formula: 'Y = YM * (Y0 / YM)^exp(-k * X)',
    parameters: [
      { name: 'YM', description: 'Maximum asymptotic population', defaultMin: 1e-12, positive: true },
      { name: 'Y0', description: 'Starting population at X = 0', defaultMin: 1e-15, positive: true },
      { name: 'k', description: 'Growth rate constant', defaultMin: 1e-15, positive: true },
    ],
    evaluate: (x, p) => {
      const ym = p[0]!;
      const y0 = p[1]!;
      const k = p[2]!;
      if (!(ym > 0) || !(y0 > 0)) return Number.NaN;
      return ym * safeExp(Math.log(y0 / ym) * safeExp(-k * x));
    },
    initialGuess: (x, y, ov) => {
      const s = summarizeXY(x, y);
      const ym = Math.max(s.yMax * 1.05, 1e-3);
      const y0 = Math.max(Math.min(s.yLowX, ym * 0.5), ym * 0.01);
      const k = 2 / Math.max(s.xSpan, 1e-6);
      return applyOverrides(
        EQUATION_CATALOG.gompertz_growth!.parameters,
        [ym, y0, k],
        ov,
      );
    },
    multiStartSeeds: (_x, _y, base) => [
      [base[0]!, base[1]!, base[2]! * 0.3],
      base.slice(),
      [base[0]! * 1.1, base[1]! * 0.5, base[2]! * 3.0],
    ],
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
