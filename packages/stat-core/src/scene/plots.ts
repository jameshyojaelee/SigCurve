/**
 * Unified Headless Scientific Plot SceneGraph Builders for SigCurve.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Powers Desktop, Web Studio, Headless CLI, and AI MCP from one deterministic engine.
 *
 * Plot coverage:
 * - XY Scatter / Mean±Error + Nonlinear Fit Curves + 95% Confidence Bands + EC50 Callouts
 * - Column & Grouped Plots (DEFAULT = `points_mean_sd`: individual points overlaid on Mean ± SD,
 *   plus `points_mean_sem`, `points_median_iqr`, `bar_points_sd`, `bar_points_sem`, `bar_only`,
 *   `box_points`, `violin_points`, `raincloud`, `before_after`, and `superplot`)
 * - Kaplan-Meier Survival + Aligned Number-at-Risk Table
 * - ROC Diagnostic Curves (w/ Youden J cutoff & DeLong callout)
 * - Correlation Heatmap (diverging color scale + colorbar + r/stars labels)
 * - PCA Scree Plot & PC1/PC2 Score+Loading Biplot
 * - Contingency Grouped Bars, Parts-of-Whole Donut/Bar, and Normal Q–Q Plots
 * - Schema-driven `buildPlotScene(PlotSpec, DataTable, AnalysisResult[])` & `buildLayoutScene(LayoutSpec, Workspace)`
 */

import { distinctRowLabels } from '../dag/row-levels.js';
import { tQuantile } from '../math/index.js';
import { interpolateYFromX, resolveEquation, type EquationDefinition, type NonlinearFitResult } from '../nlreg/index.js';
import {
  DEFAULT_COLUMN_REPRESENTATION,
  getEffectiveCellValue,
  getEffectiveNumericValues,
  isCellExcluded,
  type AnalysisResult,
  type AssumptionsAnalysisResult,
  type AxisSpec as SchemaAxisSpec,
  type BarFillPattern,
  type ColumnRepresentation,
  type ColumnTable,
  type ContingencyTable,
  type CorrelationAnalysisResult,
  type CvdSimulationMode,
  type DataTable,
  type ErrorBarStyle,
  type GroupedTable,
  type LayoutSpec,
  type LegendSpec,
  type NestedTable,
  type NonlinearRegressionResult,
  type NonlinearSeriesFitResult,
  type PaletteId,
  type PartsOfWholeTable,
  type PcaAnalysisResult,
  type PlotAnnotation,
  type PlotSpec,
  type PostHocComparison,
  type ReferenceLineSpec,
  type RocAnalysisResult,
  type SeriesStyleOverride,
  type SigCurveWorkspace,
  type SignificanceBracketOverride,
  type SurvivalAnalysisResult,
  type SurvivalTable,
  type XYTable,
} from '../schema/index.js';
import {
  canonicalBracketPairKey,
  linkTwoSampleBrackets,
  twoSampleComparisonId,
} from './bracket-links.js';
import {
  DEFAULT_TYPOGRAPHY,
  computeBeeswarmOffsetsMm,
  computeCategoryXLabelLayout,
  computeTitleLayout,
  createAxisMapper,
  estimateBracketTierCount,
  estimateLegendMetricsMm,
  estimateTextWidthMm,
  formatExactPValue,
  formatPValueLabel,
  layoutSignificanceBrackets,
  registerPlotClip,
  renderAxesToScene,
  renderLegendToScene,
  renderPlotTitleToScene,
  renderSignificanceBracketsToScene,
  type AxisMapper,
  type LegendItem,
  type PlotBoxMm,
  type SceneAxisSpec,
  type SignificanceBracketInput,
  type TypographySpec,
} from './layout.js';
import {
  BUILTIN_JOURNAL_ARTBOARDS,
  composeMultiPanelFigure,
  type MultiPanelPlacement,
} from './multi-panel.js';
import {
  buildSuperPlotScene,
  type SuperPlotCondition,
} from './superplot.js';
import {
  buildSurvivalPlotScene,
  type SurvivalArmRenderData,
  type SurvivalCurveStep,
} from './survival-plot.js';
import {
  PT_TO_MM,
  arrayMinMax,
  createEmptySceneDocument,
  createMarkerNode,
  getOrCreateLayer,
  type MarkerShape,
  type PathCommand,
  type SceneCircleNode,
  type SceneDocument,
  type SceneLineNode,
  type SceneNode,
  type SceneStyle,
} from './types.js';

// ---------------------------------------------------------------------------
// Palette & Color Helpers (Strictly synced to docs/VISUAL_DESIGN_SPEC.md §4)
// ---------------------------------------------------------------------------

const SCENE_PALETTES: Readonly<Record<Exclude<PaletteId, 'custom'>, readonly string[]>> = {
  okabe_ito: ['#000000', '#E69F00', '#56B4E9', '#009E73', '#F0E442', '#0072B2', '#D55E00', '#CC79A7'],
  viridis: ['#440154', '#472D7B', '#3B528B', '#2C728E', '#21918C', '#28AE80', '#5EC962', '#ADDC30', '#FDE725'],
  nature_npg: ['#E64B35', '#4DBBD5', '#00A087', '#3C5488', '#F39B7F', '#8491B4', '#91D1C2', '#DC0000', '#7E6148', '#B09C85'],
  science_aaas: ['#3B4992', '#EE0000', '#008B45', '#631879', '#008280', '#BB0021', '#5F559B', '#A20056', '#808180', '#1B1919'],
  lancet: ['#00468B', '#ED0000', '#42B540', '#0099B4', '#925E9F', '#FDAF91', '#AD002A', '#ADB6B6', '#1B1919'],
  prism_classic: [
    '#0000FF', '#FF0000', '#00C000', '#AD07E3', '#FF8000', '#000000', '#94641F', '#000080',
    '#610051', '#A00000', '#056943', '#F2B77C', '#00FF00', '#90BFF9', '#C0C0FF', '#606060',
    '#FFFF00', '#C06000', '#D4D4D4', '#C0C000',
  ],
  tol_bright: ['#4477AA', '#EE6677', '#228833', '#CCBB44', '#66CCEE', '#AA3377', '#BBBBBB'],
  grayscale: ['#111114', '#52525B', '#8A8A93', '#27272A', '#A1A1AA', '#3F3F46'],
};

const MARKER_SHAPES: readonly MarkerShape[] = [
  'circle',
  'square',
  'triangle',
  'diamond',
  'triangle-down',
  'plus',
  'cross',
];

function parseHexRgb(hex: string): [number, number, number] {
  const c = hex.trim().replace(/^#/, '');
  if (c.length === 3) {
    return [
      Number.parseInt(c[0] + c[0], 16),
      Number.parseInt(c[1] + c[1], 16),
      Number.parseInt(c[2] + c[2], 16),
    ];
  }
  if (c.length >= 6) {
    const r = Number.parseInt(c.slice(0, 2), 16);
    const g = Number.parseInt(c.slice(2, 4), 16);
    const b = Number.parseInt(c.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
  }
  return [17, 17, 20];
}

function toHexRgb(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function applyCvdHex(hex: string, mode?: CvdSimulationMode): string {
  if (!mode || mode === 'none') return hex;
  const [r8, g8, b8] = parseHexRgb(hex);
  const s2l = (c: number) => {
    const x = c / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  const l2s = (x: number) => {
    const cl = Math.max(0, Math.min(1, x));
    return (cl <= 0.0031308 ? 12.92 * cl : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055) * 255;
  };
  const r = s2l(r8);
  const g = s2l(g8);
  const b = s2l(b8);
  let nr = r;
  let ng = g;
  let nb = b;
  if (mode === 'protanopia') {
    nr = 0.152286 * r + 1.052583 * g - 0.204868 * b;
    ng = 0.114503 * r + 0.786281 * g + 0.099216 * b;
    nb = -0.003882 * r - 0.048116 * g + 1.051998 * b;
  } else if (mode === 'deuteranopia') {
    nr = 0.367322 * r + 0.860646 * g - 0.227968 * b;
    ng = 0.280085 * r + 0.672501 * g + 0.047413 * b;
    nb = -0.01182 * r + 0.04294 * g + 0.968881 * b;
  } else if (mode === 'tritanopia') {
    nr = 1.255528 * r - 0.076749 * g - 0.178779 * b;
    ng = -0.078411 * r + 0.930809 * g + 0.147602 * b;
    nb = 0.004733 * r + 0.691367 * g + 0.3039 * b;
  } else if (mode === 'achromatopsia') {
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    nr = lum;
    ng = lum;
    nb = lum;
  }
  return toHexRgb(l2s(nr), l2s(ng), l2s(nb));
}

function resolvePaletteColors(
  paletteId: PaletteId | undefined,
  customColors: readonly string[] | undefined,
  cvd: CvdSimulationMode | undefined,
): string[] {
  const base =
    paletteId === 'custom' && customColors && customColors.length > 0
      ? customColors
      : (SCENE_PALETTES[(paletteId && paletteId !== 'custom' ? paletteId : 'okabe_ito')] ??
          SCENE_PALETTES.okabe_ito);
  return base.map((c) => applyCvdHex(c, cvd));
}

function sampleDivergingHex(v: number): string {
  const t = Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0));
  if (t >= 0) {
    return toHexRgb(255 + t * (185 - 255), 255 + t * (28 - 255), 255 + t * (28 - 255));
  }
  const u = -t;
  return toHexRgb(255 + u * (29 - 255), 255 + u * (78 - 255), 255 + u * (216 - 255));
}

function isDarkHex(hex: string): boolean {
  const [r, g, b] = parseHexRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum < 0.54;
}

// ---------------------------------------------------------------------------
// Basic Pure Statistical Summary Helpers for Plotting
// ---------------------------------------------------------------------------

interface GroupDistSummary {
  n: number;
  mean: number;
  sd: number;
  sem: number;
  ci95: number;
  median: number;
  q1: number;
  q3: number;
  iqr: number;
  whiskerLow: number;
  whiskerHigh: number;
  min: number;
  max: number;
}

function quantileSorted(sorted: readonly number[], p: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  if (n === 1) return sorted[0];
  const idx = p * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function summarizeValues(values: readonly number[]): GroupDistSummary {
  const finite = values.filter(Number.isFinite);
  const n = finite.length;
  if (n === 0) {
    return {
      n: 0,
      mean: Number.NaN,
      sd: 0,
      sem: 0,
      ci95: 0,
      median: Number.NaN,
      q1: Number.NaN,
      q3: Number.NaN,
      iqr: 0,
      whiskerLow: Number.NaN,
      whiskerHigh: Number.NaN,
      min: Number.NaN,
      max: Number.NaN,
    };
  }
  const sorted = [...finite].sort((a, b) => a - b);
  const mean = finite.reduce((a, b) => a + b, 0) / n;
  let ss = 0;
  for (const v of finite) ss += (v - mean) * (v - mean);
  const sd = n > 1 ? Math.sqrt(ss / (n - 1)) : 0;
  const sem = n > 1 ? sd / Math.sqrt(n) : 0;
  const tCrit = n > 1 ? tQuantile(0.975, n - 1) : 0;
  const ci95 = sem * tCrit;
  const median = quantileSorted(sorted, 0.5);
  const q1 = quantileSorted(sorted, 0.25);
  const q3 = quantileSorted(sorted, 0.75);
  const iqr = q3 - q1;
  const lowFence = q1 - 1.5 * iqr;
  const highFence = q3 + 1.5 * iqr;
  const whiskerLow = sorted.find((v) => v >= lowFence) ?? sorted[0];
  let whiskerHigh = sorted[n - 1];
  for (let i = n - 1; i >= 0; i--) {
    if (sorted[i] <= highFence) {
      whiskerHigh = sorted[i];
      break;
    }
  }
  return {
    n,
    mean,
    sd,
    sem,
    ci95,
    median,
    q1,
    q3,
    iqr,
    whiskerLow,
    whiskerHigh,
    min: sorted[0],
    max: sorted[n - 1],
  };
}

/** Gaussian KDE for smooth violin / raincloud contours (Silverman bandwidth). */
function computeGaussianKde(
  values: readonly number[],
  nGrid = 48,
): Array<{ y: number; density: number }> {
  const finite = values.filter(Number.isFinite);
  if (finite.length < 2) return [];
  const s = summarizeValues(finite);
  const sigma = s.sd > 1e-12 ? s.sd : Math.max(1e-6, (s.max - s.min) * 0.25);
  const iqrScale = s.iqr > 1e-12 ? s.iqr / 1.34 : sigma;
  const bw = Math.max(1e-6, 0.9 * Math.min(sigma, iqrScale) * Math.pow(finite.length, -0.2));
  const yMin = s.min - bw * 1.4;
  const yMax = s.max + bw * 1.4;
  const inv2BwSq = 1 / (2 * bw * bw);
  const out: Array<{ y: number; density: number }> = [];
  let maxD = 0;
  for (let i = 0; i < nGrid; i++) {
    const y = yMin + (i / (nGrid - 1)) * (yMax - yMin);
    let sum = 0;
    for (const v of finite) {
      const d = y - v;
      sum += Math.exp(-d * d * inv2BwSq);
    }
    const dens = sum / (finite.length * bw * Math.sqrt(2 * Math.PI));
    if (dens > maxD) maxD = dens;
    out.push({ y, density: dens });
  }
  if (maxD > 0) {
    for (const pt of out) pt.density /= maxD;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Schema -> Scene Translation Helpers
// ---------------------------------------------------------------------------

function isLogScale(scale?: string): boolean {
  return scale === 'log10' || scale === 'log2' || scale === 'ln';
}

function fmtCiPct(alpha: number): string {
  const safeAlpha = Number.isFinite(alpha) && alpha > 0 && alpha < 1 ? alpha : 0.05;
  const pct = (1 - safeAlpha) * 100;
  const rounded = Math.round(pct * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : Number(pct.toPrecision(4)).toString();
}

function resolveEffectiveErrorMode(
  representation: ColumnRepresentation,
  errorMode: ErrorBarStyle,
): ErrorBarStyle {
  if (representation === 'points_mean_sem' || representation === 'bar_points_sem') {
    return errorMode !== 'sd' ? errorMode : 'sem';
  }
  if (representation === 'points_median_iqr') {
    return errorMode !== 'sd' ? errorMode : 'iqr';
  }
  // Honor spec.errorBar directly on default points_mean_sd, bar_points_sd, bar_only, etc.
  return errorMode;
}

interface ResolvedInterval {
  center: number;
  low: number;
  high: number;
  isAsymmetric: boolean;
  hasBar: boolean;
}

function resolveDistributionInterval(
  s: GroupDistSummary,
  representation: ColumnRepresentation,
  effError: ErrorBarStyle,
): ResolvedInterval {
  if (s.n === 0) {
    return { center: Number.NaN, low: Number.NaN, high: Number.NaN, isAsymmetric: false, hasBar: false };
  }
  if (effError === 'iqr') {
    return {
      center: s.median,
      low: s.q1,
      high: s.q3,
      isAsymmetric: true,
      hasBar: s.n > 1 && s.q3 > s.q1,
    };
  }
  if (effError === 'range') {
    return {
      center: s.median,
      low: s.min,
      high: s.max,
      isAsymmetric: true,
      hasBar: s.n > 1 && s.max > s.min,
    };
  }
  const center =
    representation === 'points_median_iqr' || representation === 'violin_points'
      ? s.median
      : s.mean;
  if (effError === 'none' || s.n <= 1) {
    return { center, low: center, high: center, isAsymmetric: false, hasBar: false };
  }
  const halfErr =
    effError === 'sem' ? s.sem : effError === 'ci95' ? s.ci95 : s.sd;
  return {
    center,
    low: center - halfErr,
    high: center + halfErr,
    isAsymmetric: false,
    hasBar: Number.isFinite(halfErr) && halfErr > 0,
  };
}

/**
 * Resolve center and [low, high] error bar endpoints for a pre-summarized cell
 * (`mean_sd_n`, `mean_sem_n`, 3-subcolumn `mean_ci_n`, or 4-subcolumn asymmetric `mean_ci_n`).
 *
 * Canonical `mean_ci_n` contract:
 * - 3-subcolumn: `[mean, halfwidth, n]`
 * - 4-subcolumn: `[mean, ci_lower, ci_upper, n]` (exact asymmetric `[ci_lower, ci_upper]`)
 */
function resolvePreSummarizedInterval(
  table: XYTable | GroupedTable,
  columnId: string,
  subcolCount: number,
  rowIndex: number,
  effError: ErrorBarStyle,
): ResolvedInterval | null {
  const mean = getEffectiveCellValue(table, { columnId, subcolumnIndex: 0, rowIndex });
  if (typeof mean !== 'number' || !Number.isFinite(mean)) return null;
  if (effError === 'none') {
    return { center: mean, low: mean, high: mean, isAsymmetric: false, hasBar: false };
  }

  // 4-subcolumn mean_ci_n: [mean, ci_lower, ci_upper, n] -> exact asymmetric bounds
  if (table.subcolumnFormat === 'mean_ci_n' && subcolCount >= 4) {
    const loRaw = getEffectiveCellValue(table, { columnId, subcolumnIndex: 1, rowIndex });
    const hiRaw = getEffectiveCellValue(table, { columnId, subcolumnIndex: 2, rowIndex });
    const hasLo = typeof loRaw === 'number' && Number.isFinite(loRaw);
    const hasHi = typeof hiRaw === 'number' && Number.isFinite(hiRaw);
    if (hasLo && hasHi) {
      const low = Math.min(loRaw, hiRaw);
      const high = Math.max(loRaw, hiRaw);
      return { center: mean, low, high, isAsymmetric: true, hasBar: high > low };
    }
    if (hasLo) {
      const low = Math.min(loRaw, mean);
      const high = Math.max(loRaw, mean);
      return { center: mean, low, high, isAsymmetric: true, hasBar: high > low };
    }
    if (hasHi) {
      const low = Math.min(hiRaw, mean);
      const high = Math.max(hiRaw, mean);
      return { center: mean, low, high, isAsymmetric: true, hasBar: high > low };
    }
    return { center: mean, low: mean, high: mean, isAsymmetric: false, hasBar: false };
  }

  // 3-subcolumn mean_sd_n / mean_sem_n / mean_ci_n: [mean, err, n]
  const errRaw = getEffectiveCellValue(table, { columnId, subcolumnIndex: 1, rowIndex });
  if (typeof errRaw !== 'number' || !Number.isFinite(errRaw) || errRaw <= 0) {
    return { center: mean, low: mean, high: mean, isAsymmetric: false, hasBar: false };
  }
  const nRaw = getEffectiveCellValue(table, { columnId, subcolumnIndex: 2, rowIndex });
  const n = typeof nRaw === 'number' && Number.isFinite(nRaw) && nRaw >= 2 ? nRaw : null;

  let halfErr = errRaw;
  if (n !== null && (effError === 'sd' || effError === 'sem' || effError === 'ci95')) {
    const sqrtN = Math.sqrt(n);
    const tCrit = tQuantile(0.975, n - 1);
    let sd: number;
    let sem: number;
    let ci95: number;
    if (table.subcolumnFormat === 'mean_sd_n') {
      sd = errRaw;
      sem = sd / sqrtN;
      ci95 = sem * tCrit;
    } else if (table.subcolumnFormat === 'mean_sem_n') {
      sem = errRaw;
      sd = sem * sqrtN;
      ci95 = sem * tCrit;
    } else {
      ci95 = errRaw;
      sem = tCrit > 0 ? ci95 / tCrit : ci95;
      sd = sem * sqrtN;
    }
    halfErr = effError === 'sem' ? sem : effError === 'ci95' ? ci95 : sd;
  }

  return {
    center: mean,
    low: mean - halfErr,
    high: mean + halfErr,
    isAsymmetric: false,
    hasBar: Number.isFinite(halfErr) && halfErr > 0,
  };
}

/** Liang-Barsky parametric line clipping to a rectangular PlotBoxMm. */
function clipLineSegmentToRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  box: PlotBoxMm,
): [number, number, number, number] | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const xMin = box.x;
  const xMax = box.x + box.width;
  const yMin = box.y;
  const yMax = box.y + box.height;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - xMin, xMax - x1, y1 - yMin, yMax - y1];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return null;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  return [x1 + t0 * dx, y1 + t0 * dy, x1 + t1 * dx, y1 + t1 * dy];
}

// ---------------------------------------------------------------------------
// Bar Rendering: Solid / Open / Hatched / Dotted Fills
// ---------------------------------------------------------------------------

interface BarPaint {
  color: string;
  /** Fill opacity for `'solid'`; textured bars use a fixed 12% tint so the marks stay legible. */
  fillOpacity: number;
  /** Border width in mm; 0 omits the border. */
  strokeWidth: number;
  /** Border color. Default: `color`. */
  borderColor?: string;
  pattern?: BarFillPattern;
  dataAttr?: Record<string, string>;
  /** Mark density / weight multipliers, used to shrink textures into legend swatches. */
  markSpacing?: number;
  markWeight?: number;
}

/**
 * Hatch lines or dots lying strictly inside `rect`. Marks are real clipped geometry instead of SVG
 * `<pattern>` fills, so SVG, PDF, EPS and raster exports all draw the same thing. The grid is centered
 * on the rect so even narrow bars receive at least one mark.
 */
function createBarMarkNodes(rect: PlotBoxMm, paint: BarPaint): Array<SceneLineNode | SceneCircleNode> {
  const pattern = paint.pattern;
  const spacingScale = paint.markSpacing ?? 1;
  const weight = paint.markWeight ?? 1;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const nodes: Array<SceneLineNode | SceneCircleNode> = [];

  if (pattern === 'dots') {
    const r = 0.24 * weight;
    const pad = r + 0.15 * weight;
    const halfW = rect.width / 2 - pad;
    const halfH = rect.height / 2 - pad;
    if (halfW < 0 || halfH < 0) return nodes;
    const colStep = 1.6 * spacingScale;
    const rowStep = colStep * (Math.sqrt(3) / 2);
    const maxRow = Math.floor(halfH / rowStep);
    for (let row = -maxRow; row <= maxRow; row++) {
      const shift = row % 2 === 0 ? 0 : colStep / 2;
      const lastCol = Math.floor((halfW - shift) / colStep);
      for (let col = Math.ceil((-halfW - shift) / colStep); col <= lastCol; col++) {
        nodes.push({
          kind: 'circle',
          cx: cx + shift + col * colStep,
          cy: cy + row * rowStep,
          r,
          fill: paint.color,
          stroke: 'none',
          dataAttr: { ...paint.dataAttr, part: 'dot' },
        });
      }
    }
    return nodes;
  }

  const strokeWidth = 0.45 * PT_TO_MM * weight;
  // Inset by half the hatch stroke so butt caps cannot poke outside the bar
  const inner: PlotBoxMm = {
    x: rect.x + strokeWidth / 2,
    y: rect.y + strokeWidth / 2,
    width: rect.width - strokeWidth,
    height: rect.height - strokeWidth,
  };
  if (inner.width <= 0 || inner.height <= 0) return nodes;
  const reach = inner.width + inner.height;

  /** Parallel lines along (dx, dy), stepped by `gap` mm along unit normal (sx, sy) up to `extent` mm. */
  const hatch = (dx: number, dy: number, sx: number, sy: number, gap: number, extent: number) => {
    const maxK = Math.floor(extent / gap);
    for (let k = -maxK; k <= maxK; k++) {
      const mx = cx + sx * k * gap;
      const my = cy + sy * k * gap;
      const seg = clipLineSegmentToRect(
        mx - dx * reach,
        my - dy * reach,
        mx + dx * reach,
        my + dy * reach,
        inner,
      );
      if (!seg || Math.hypot(seg[2] - seg[0], seg[3] - seg[1]) < 0.05) continue;
      nodes.push({
        kind: 'line',
        x1: seg[0],
        y1: seg[1],
        x2: seg[2],
        y2: seg[3],
        stroke: paint.color,
        strokeWidth,
        strokeLinecap: 'butt',
        dataAttr: { ...paint.dataAttr, part: 'hatch' },
      });
    }
  };

  const diagonalGap = (pattern === 'crosshatch' ? 2.0 : 1.6) * spacingScale;
  const diagonalExtent = reach / (2 * Math.SQRT2);
  if (pattern === 'diagonal_right' || pattern === 'crosshatch') {
    hatch(1, -1, Math.SQRT1_2, Math.SQRT1_2, diagonalGap, diagonalExtent);
  }
  if (pattern === 'diagonal_left' || pattern === 'crosshatch') {
    hatch(1, 1, -Math.SQRT1_2, Math.SQRT1_2, diagonalGap, diagonalExtent);
  }
  if (pattern === 'horizontal') hatch(1, 0, 0, 1, 1.4 * spacingScale, inner.height / 2);
  if (pattern === 'vertical') hatch(0, 1, 1, 0, 1.4 * spacingScale, inner.width / 2);
  return nodes;
}

/**
 * Part of a bar that needs marks. A bar beyond a manual axis limit can be ten plot heights tall, so
 * only the visible part is textured, plus a margin that lets marks run through the clip edge.
 */
function visibleMarkArea(rect: PlotBoxMm, clipBox: PlotBoxMm): PlotBoxMm {
  const marginMm = 1;
  const top = Math.max(rect.y, clipBox.y - marginMm);
  const bottom = Math.min(rect.y + rect.height, clipBox.y + clipBox.height + marginMm);
  return { ...rect, y: top, height: Math.max(0, bottom - top) };
}

interface BarBounds {
  /** Leave the bar's geometry alone and clip every node to this registered plot clip. */
  clip?: { id: string; box: PlotBoxMm };
  /** Trim the geometry itself, stopping the outer edge of the border exactly on the X-axis spine. */
  trimTo?: PlotBoxMm;
}

/** Build one bar: a filled, bordered rect, or a fill rect + marks + border rect when patterned. */
function createBarNodes(rect: PlotBoxMm, paint: BarPaint, bounds: BarBounds = {}): SceneNode[] {
  const { clip, trimTo: plotBox } = bounds;
  const clipId = clip?.id;
  const minTop = plotBox ? plotBox.y : -Infinity;
  const maxBottom = plotBox ? plotBox.y + plotBox.height : Infinity;
  const clampY = (y: number) => Math.max(minTop, Math.min(maxBottom, y));
  const top = clampY(rect.y);
  const bottom = clampY(rect.y + rect.height);
  const area: PlotBoxMm = { x: rect.x, y: top, width: rect.width, height: bottom - top };

  // Bars shorter than their own border get a proportionally thinner one; if trimming the border
  // collapses its height to 0 while the bar itself has positive height, draw a crisp solid sliver
  // so near-zero bars remain visible in SVG (matching PDF) without bleeding below the X-axis spine.
  const strokeWidth = Math.min(paint.strokeWidth, 2 * (maxBottom - top));
  const borderBottom = Math.max(top, Math.min(bottom, maxBottom - strokeWidth / 2));
  const borderHeight = borderBottom - top;
  const border: SceneStyle =
    strokeWidth > 0 ? { stroke: paint.borderColor ?? paint.color, strokeWidth } : { stroke: 'none' };
  const borderRect = { kind: 'rect' as const, ...area, height: borderHeight };

  const pattern = paint.pattern ?? 'solid';
  if (area.height > 0 && borderHeight <= 0) {
    return [
      {
        kind: 'rect',
        ...area,
        fill: paint.borderColor ?? paint.color,
        fillOpacity: pattern === 'solid' ? paint.fillOpacity : 1,
        stroke: 'none',
        clipId,
        dataAttr: paint.dataAttr,
      },
    ];
  }
  if (pattern === 'solid') {
    return [
      { ...borderRect, fill: paint.color, fillOpacity: paint.fillOpacity, ...border, clipId, dataAttr: paint.dataAttr },
    ];
  }

  const nodes: SceneNode[] = [
    {
      kind: 'rect',
      ...area,
      fill: pattern === 'open' ? '#ffffff' : paint.color,
      fillOpacity: pattern === 'open' ? 1 : 0.12,
      stroke: 'none',
      clipId,
      dataAttr: paint.dataAttr,
    },
  ];
  if (pattern !== 'open') {
    for (const mark of createBarMarkNodes(clip ? visibleMarkArea(area, clip.box) : area, paint)) {
      nodes.push({ ...mark, clipId });
    }
  }
  if (strokeWidth > 0) {
    nodes.push({ ...borderRect, fill: 'none', ...border, clipId, dataAttr: { ...paint.dataAttr, part: 'border' } });
  }
  return nodes;
}

/**
 * Redraw square swatches of the legend just rendered so they match their bars' fill patterns.
 * Only valid for legends whose items all use `swatch: 'square'`: square data markers are rects too.
 */
function applyLegendFillPatterns(
  doc: SceneDocument,
  patterns: ReadonlyArray<BarFillPattern | undefined>,
): void {
  if (!patterns.some((p) => p && p !== 'solid')) return;
  const group = getOrCreateLayer(doc, 'legend').nodes.find((n) => n.id === 'plot-legend');
  if (group?.kind !== 'group') return;
  let itemIdx = 0;
  group.children = group.children.flatMap((child): SceneNode[] => {
    // Swatches are the only square-cornered rects; the optional legend frame is rounded
    if (child.kind !== 'rect' || child.rx !== undefined) return [child];
    const pattern = patterns[itemIdx++];
    if (!pattern || pattern === 'solid') return [child];
    return createBarNodes(child, {
      color: child.fill ?? '#111114',
      fillOpacity: 1,
      strokeWidth: 0.2,
      pattern,
      markSpacing: 0.42,
      markWeight: 0.6,
    });
  });
}

function shiftAxisMapperY(axis: AxisMapper, dy: number): AxisMapper {
  if (dy === 0) return axis;
  return {
    ...axis,
    rangeStartMm: axis.rangeStartMm + dy,
    rangeEndMm: axis.rangeEndMm + dy,
    toMm: (v: number) => axis.toMm(v) + dy,
  };
}

function toSceneAxisSpec(axis?: SchemaAxisSpec, fallbackLabel?: string): SceneAxisSpec {
  if (!axis) return { label: fallbackLabel };
  return {
    label: axis.title || fallbackLabel,
    scale: axis.scale,
    min: axis.min ?? undefined,
    max: axis.max ?? undefined,
    tickStep: axis.tickStep ?? undefined,
    showGrid: axis.showGrid,
    showMinorTicks: axis.showMinorTicks,
    tickFormat: axis.tickFormat,
    reverse: axis.reverse,
    axisBreak: axis.axisBreak
      ? { start: axis.axisBreak.start, end: axis.axisBreak.end, gapMm: axis.axisBreak.gapMm }
      : undefined,
  };
}

function mapLegendPosition(
  pos: LegendSpec['position'] | undefined,
): 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left' | 'right' | 'top' {
  switch (pos) {
    case 'top_left':
      return 'top-left';
    case 'bottom_right':
      return 'bottom-right';
    case 'bottom_left':
      return 'bottom-left';
    case 'outside_right':
      return 'right';
    case 'outside_top':
      return 'top';
    default:
      return 'top-right';
  }
}

function typographyFromPlotSpec(spec?: Partial<PlotSpec>): TypographySpec {
  const fontSizePt = spec?.fontSizePt ?? DEFAULT_TYPOGRAPHY.tickLabelSizePt;
  return {
    ...DEFAULT_TYPOGRAPHY,
    fontFamily: spec?.fontFamily ?? DEFAULT_TYPOGRAPHY.fontFamily,
    tickLabelSizePt: fontSizePt,
    legendSizePt: spec?.legend?.fontSizePt ?? fontSizePt,
    annotationSizePt: fontSizePt,
    axisTitleSizePt: Math.max(fontSizePt + 1, DEFAULT_TYPOGRAPHY.axisTitleSizePt),
    titleSizePt: Math.max(fontSizePt + 2, DEFAULT_TYPOGRAPHY.titleSizePt),
  };
}

function renderTitle(doc: SceneDocument, title: string | undefined, _box: PlotBoxMm, typo: TypographySpec): void {
  renderPlotTitleToScene(doc, title, typo);
}

function renderReferenceLines(
  doc: SceneDocument,
  refLines: readonly ReferenceLineSpec[] | undefined,
  box: PlotBoxMm,
  xAxis: AxisMapper | null,
  yAxis: AxisMapper,
  typo: TypographySpec,
): void {
  if (!refLines || refLines.length === 0) return;
  const layer = getOrCreateLayer(doc, 'grid');
  const annLayer = getOrCreateLayer(doc, 'annotations');
  const refFontPt = Math.max(6.0, typo.annotationSizePt - 0.5);

  const xRefEntries: Array<{
    rl: ReferenceLineSpec;
    x: number;
    stroke: string;
    strokeWidth: number;
    dash: number[];
  }> = [];

  for (const rl of refLines) {
    const stroke = rl.color ?? typo.mutedColor;
    const strokeWidth = (rl.strokeWidthPt ?? 0.6) * PT_TO_MM;
    const dash = rl.dashArray
      ? rl.dashArray
          .split(/[\s,]+/)
          .map(Number)
          .filter((n) => Number.isFinite(n) && n > 0)
      : [1.2, 1.0];

    if (rl.axis === 'y') {
      const y = yAxis.toMm(rl.value);
      if (y >= box.y - 0.5 && y <= box.y + box.height + 0.5) {
        layer.nodes.push({
          kind: 'line',
          id: `refline-${rl.id}`,
          x1: box.x,
          y1: y,
          x2: box.x + box.width,
          y2: y,
          stroke,
          strokeWidth,
          strokeDasharray: dash,
          dataAttr: { role: 'reference-line', axis: 'y' },
        });
        if (rl.label) {
          annLayer.nodes.push({
            kind: 'text',
            x: box.x + box.width - 1.0,
            y: Math.max(box.y + 2.2, y - 1.0),
            text: rl.label,
            fontFamily: typo.fontFamily,
            fontSizePt: refFontPt,
            fill: stroke,
            textAnchor: 'end',
          });
        }
      }
    } else if (rl.axis === 'x' && xAxis) {
      const x = xAxis.toMm(rl.value);
      if (x >= box.x - 0.5 && x <= box.x + box.width + 0.5) {
        xRefEntries.push({ rl, x, stroke, strokeWidth, dash });
      }
    }
  }

  // Render vertical X-reference lines left-to-right and stagger colliding labels onto lower rows
  xRefEntries.sort((a, b) => a.x - b.x);
  const rowRightEdges: number[] = [];
  const rowStepMm = refFontPt * PT_TO_MM * 1.45;
  for (const entry of xRefEntries) {
    const { rl, x, stroke, strokeWidth, dash } = entry;
    layer.nodes.push({
      kind: 'line',
      id: `refline-${rl.id}`,
      x1: x,
      y1: box.y,
      x2: x,
      y2: box.y + box.height,
      stroke,
      strokeWidth,
      strokeDasharray: dash,
      dataAttr: { role: 'reference-line', axis: 'x' },
    });
    if (rl.label) {
      const lblW = estimateTextWidthMm(rl.label, refFontPt);
      let textAnchor: 'start' | 'end' = 'start';
      let lx = x + 1.0;
      let leftEdge = lx;
      let rightEdge = lx + lblW;

      if (rightEdge > box.x + box.width - 0.5 && x - 1.0 - lblW >= box.x + 0.5) {
        textAnchor = 'end';
        lx = x - 1.0;
        leftEdge = lx - lblW;
        rightEdge = lx;
      } else if (rightEdge > box.x + box.width - 0.5) {
        textAnchor = 'end';
        lx = box.x + box.width - 0.5;
        leftEdge = lx - lblW;
        rightEdge = lx;
      }

      let rowIdx = 0;
      while (rowRightEdges[rowIdx] !== undefined && leftEdge < rowRightEdges[rowIdx] + 1.2) {
        rowIdx++;
      }
      rowRightEdges[rowIdx] = Math.max(rowRightEdges[rowIdx] ?? -Infinity, rightEdge);
      const ly = Math.min(box.y + box.height - 1.8, box.y + 3.0 + rowIdx * rowStepMm);

      annLayer.nodes.push({
        kind: 'text',
        x: lx,
        y: ly,
        text: rl.label,
        fontFamily: typo.fontFamily,
        fontSizePt: refFontPt,
        fill: stroke,
        textAnchor,
        dataAttr: { role: 'reference-line-label', axis: 'x' },
      });
    }
  }
}

function renderPlotAnnotations(
  doc: SceneDocument,
  annotations: readonly PlotAnnotation[] | undefined,
  xAxis: AxisMapper | null,
  yAxis: AxisMapper | null,
  typo: TypographySpec,
): void {
  if (!annotations || annotations.length === 0) return;
  const annLayer = getOrCreateLayer(doc, 'annotations');
  for (const ann of annotations) {
    const xMm =
      ann.anchorSpace === 'data' && ann.xData !== undefined && xAxis
        ? xAxis.toMm(ann.xData)
        : ann.xMm;
    const yMm =
      ann.anchorSpace === 'data' && ann.yData !== undefined && yAxis
        ? yAxis.toMm(ann.yData)
        : ann.yMm;
    const fontSizePt = ann.fontSizePt ?? typo.annotationSizePt;
    const fill = ann.color ?? typo.inkColor;

    if ((ann.kind === 'callout' || ann.kind === 'arrow') && ann.targetXMm !== undefined && ann.targetYMm !== undefined) {
      annLayer.nodes.push({
        kind: 'line',
        id: `ann-leader-${ann.id}`,
        x1: xMm,
        y1: yMm,
        x2: ann.targetXMm,
        y2: ann.targetYMm,
        stroke: fill,
        strokeWidth: 0.22,
        dataAttr: { role: 'annotation-leader', annotationId: ann.id },
      });
    }

    if (ann.boxFill || ann.boxStroke) {
      const lines = ann.text.split('\n');
      const maxW = Math.max(8, ...lines.map((l) => estimateTextWidthMm(l, fontSizePt, ann.bold)));
      const lineH = fontSizePt * PT_TO_MM * 1.3;
      const boxH = lines.length * lineH + 2.0;
      annLayer.nodes.push({
        kind: 'rect',
        id: `ann-box-${ann.id}`,
        x: xMm - 1.4,
        y: yMm - fontSizePt * PT_TO_MM - 0.8,
        width: maxW + 2.8,
        height: boxH,
        rx: 0.7,
        fill: ann.boxFill ?? '#FFFFFF',
        fillOpacity: 0.92,
        stroke: ann.boxStroke ?? typo.gridColor,
        strokeWidth: 0.2,
      });
    }

    const lines = ann.text.split('\n');
    const lineH = fontSizePt * PT_TO_MM * 1.3;
    for (let i = 0; i < lines.length; i++) {
      annLayer.nodes.push({
        kind: 'text',
        id: i === 0 ? `ann-${ann.id}` : undefined,
        x: xMm,
        y: yMm + i * lineH,
        text: lines[i],
        fontFamily: typo.fontFamily,
        fontSizePt,
        fontWeight: ann.bold ? 'bold' : 'normal',
        fill,
        textAnchor: 'start',
        dataAttr: { role: 'annotation', annotationId: ann.id },
      });
    }
  }
}

interface PostHocBracketComparison {
  comparison: PostHocComparison;
  /** Same comparison with groups A and B swapped, so saved links survive a column swap. */
  swappedId: string;
}

function toPostHocBracketComparison(comparison: PostHocComparison): PostHocBracketComparison {
  const { id, groupAId, groupBId } = comparison;
  const suffix = `${groupAId}__vs__${groupBId}`;
  return {
    comparison,
    swappedId: id.endsWith(suffix) ? `${id.slice(0, -suffix.length)}${groupBId}__vs__${groupAId}` : id,
  };
}

function isLinkedBracketOverride(ov: SignificanceBracketOverride): boolean {
  return Boolean(ov.sourceAnalysisId || ov.comparisonId);
}

/**
 * Match saved overrides to live post-hoc comparisons: exact id, then swapped id, then (linked overrides only) group pair.
 * `consumed` holds every matched override, including duplicates that lost to a better match.
 */
function bindPostHocOverrides(
  live: readonly PostHocBracketComparison[],
  overrides: readonly SignificanceBracketOverride[],
): {
  boundOverrides: Array<SignificanceBracketOverride | undefined>;
  consumed: Set<SignificanceBracketOverride>;
} {
  const boundOverrides: Array<SignificanceBracketOverride | undefined> = live.map(() => undefined);
  const consumed = new Set<SignificanceBracketOverride>();

  const bindPass = (matches: (ov: SignificanceBracketOverride, cmp: PostHocBracketComparison) => boolean) => {
    const bound = new Map<number, SignificanceBracketOverride>();
    for (const ov of overrides) {
      if (consumed.has(ov)) continue;
      live.forEach((cmp, idx) => {
        if (matches(ov, cmp)) bound.set(idx, ov);
      });
    }
    // Mark matches only after the pass so later duplicates of the same key still win, as before
    for (const ov of overrides) {
      if (live.some((cmp) => matches(ov, cmp))) consumed.add(ov);
    }
    for (const [idx, ov] of bound) boundOverrides[idx] ??= ov;
  };

  bindPass((ov, cmp) => (ov.comparisonId ?? ov.id) === cmp.comparison.id);
  bindPass((ov, cmp) => (ov.comparisonId ?? ov.id) === cmp.swappedId);
  bindPass(
    (ov, { comparison }) =>
      isLinkedBracketOverride(ov) &&
      Boolean(ov.groupAId && ov.groupBId) &&
      canonicalBracketPairKey(ov.groupAId, ov.groupBId, ov.sliceLabel) ===
        canonicalBracketPairKey(comparison.groupAId, comparison.groupBId, comparison.sliceLabel),
  );
  return { boundOverrides, consumed };
}

function collectAutoBracketsFromAnalyses(
  analyses: readonly AnalysisResult[] | undefined,
  overrides: readonly SignificanceBracketOverride[] | undefined,
  autoBrackets: boolean,
  defaultBracketLabelMode: 'stars' | 'exact_p' | 'both' = 'exact_p',
): Array<{
  id: string;
  groupAId: string;
  groupBId: string;
  sliceLabel?: string;
  pValue?: number;
  label?: string;
  labelStyle: 'stars' | 'exact' | 'exact_p' | 'both';
  overrideYMm?: number;
  overrideLabelOffsetXMm?: number;
  tipLengthMm?: number;
}> {
  const out: Array<{
    id: string;
    groupAId: string;
    groupBId: string;
    sliceLabel?: string;
    pValue?: number;
    label?: string;
    labelStyle: 'stars' | 'exact' | 'exact_p' | 'both';
    overrideYMm?: number;
    overrideLabelOffsetXMm?: number;
    tipLengthMm?: number;
  }> = [];

  const twoSampleLinks = linkTwoSampleBrackets(analyses, overrides);
  const postHocByResult = (analyses ?? []).map((res) =>
    res.kind === 'one_way_anova' ||
    res.kind === 'two_way_anova' ||
    res.kind === 'reml_mixed' ||
    res.kind === 'nested_model'
      ? (res.postHoc?.comparisons ?? []).map(toPostHocBracketComparison)
      : [],
  );
  const postHoc = postHocByResult.flat();
  // An edit that belongs to a live two-sample result must not also restyle a post-hoc over the same pair
  const { boundOverrides, consumed } = bindPostHocOverrides(
    postHoc,
    (overrides ?? []).filter((ov) => !twoSampleLinks.resultFor(ov)),
  );

  let postHocIdx = 0;
  const usedBracketIds = new Set<string>();
  const allocUniqueBracketId = (baseId: string): string => {
    if (!usedBracketIds.has(baseId)) {
      usedBracketIds.add(baseId);
      return baseId;
    }
    let suffix = 2;
    while (usedBracketIds.has(`${baseId}-${suffix}`)) {
      suffix += 1;
    }
    const unique = `${baseId}-${suffix}`;
    usedBracketIds.add(unique);
    return unique;
  };
  (analyses ?? []).forEach((res, resIdx) => {
    if (res.kind === 'two_sample_test') {
      // With auto-brackets off, saved two-sample brackets are added by the loop below
      if (!autoBrackets) return;
      const ov = twoSampleLinks.overrideFor(res);
      if (ov && !ov.visible) return;
      const mode = ov?.labelMode ?? defaultBracketLabelMode;
      out.push({
        id: allocUniqueBracketId(ov?.id ?? twoSampleComparisonId(res)),
        groupAId: res.groupAId,
        groupBId: res.groupBId,
        sliceLabel: ov?.sliceLabel,
        // A saved p-value is a copy from an earlier run, possibly in the other direction.
        pValue: res.pValue,
        label: mode === 'custom' ? ov?.customLabel : undefined,
        labelStyle: mode === 'custom' ? 'exact' : mode,
        overrideYMm: ov?.yMmOffset,
        overrideLabelOffsetXMm: ov?.xShiftMm,
        tipLengthMm: ov?.tipHeightMm,
      });
      return;
    }
    for (const { comparison: cmp } of postHocByResult[resIdx]!) {
      const ov = boundOverrides[postHocIdx++];
      if (ov ? !ov.visible : !cmp.significant) continue;
      // Overrides saved by dragging carry no group ids: they only restyle an auto bracket, so the auto toggle still applies
      if (!autoBrackets && !(ov?.groupAId && ov.groupBId)) continue;
      const mode = ov?.labelMode ?? defaultBracketLabelMode;
      out.push({
        id: allocUniqueBracketId(ov?.id ?? cmp.id),
        groupAId: cmp.groupAId,
        groupBId: cmp.groupBId,
        sliceLabel: cmp.sliceLabel ?? ov?.sliceLabel,
        // Always the live p-value: a saved copy may predate a test or data change.
        pValue: cmp.adjustedPValue,
        label: mode === 'custom' ? ov?.customLabel : undefined,
        labelStyle: mode === 'custom' ? 'exact' : mode,
        overrideYMm: ov?.yMmOffset,
        overrideLabelOffsetXMm: ov?.xShiftMm,
        tipLengthMm: ov?.tipHeightMm,
      });
    }
  });

  // Add saved brackets not already matched to an analysis comparison. One whose comparison is no
  // longer live stays visible with its saved p-value; the Inspector labels it as not linked.
  for (const ov of overrides ?? []) {
    if (!ov.visible || consumed.has(ov)) continue;
    const linked = twoSampleLinks.resultFor(ov);
    // Already handled above, or replaced by an edit saved in the current direction.
    if (linked && (autoBrackets || twoSampleLinks.overrideFor(linked) !== ov)) continue;
    const mode = ov.labelMode;
    out.push({
      id: ov.id,
      groupAId: ov.groupAId,
      groupBId: ov.groupBId,
      sliceLabel: ov.sliceLabel,
      pValue: linked ? linked.pValue : ov.pValue,
      label: mode === 'custom' ? ov.customLabel : undefined,
      labelStyle: mode === 'custom' ? 'exact' : mode,
      overrideYMm: ov.yMmOffset,
      overrideLabelOffsetXMm: ov.xShiftMm,
      tipLengthMm: ov.tipHeightMm,
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// 1. XY Plot + Nonlinear Fit Curves + Confidence Bands + EC50 Callouts
// ---------------------------------------------------------------------------

export interface XyPlotRenderInput {
  table: XYTable;
  spec?: Partial<PlotSpec>;
  fits?: readonly NonlinearRegressionResult[];
  showEc50Callout?: boolean;
  typography?: Partial<TypographySpec>;
}

type CurvePoint = NonlinearSeriesFitResult['curvePoints'][number];

function sampleVisibleCurve(
  result: NonlinearRegressionResult,
  fit: NonlinearSeriesFitResult,
  equation: EquationDefinition,
  params: number[],
  xAxis: AxisMapper,
  yToMm: AxisMapper['toMm'],
  showBands: boolean,
): CurvePoint[] {
  const stored = fit.curvePoints;
  if (!stored.every((p, i) => Number.isFinite(p.x) && (!i || p.x > stored[i - 1]!.x))) return stored;
  const start = Math.max(stored[0]!.x, xAxis.domainMin);
  const end = Math.min(stored[stored.length - 1]!.x, xAxis.domainMax);
  if (start >= end) return [];

  const logX = isLogScale(xAxis.scale);
  const project = logX ? Math.log : (x: number) => x;
  const unproject = logX ? Math.exp : (x: number) => x;
  const left = project(start);
  const right = project(end);
  if (!Number.isFinite(right - left) || right <= left) return stored;

  // Covariance rows follow the equation's free parameters, excluding fixed constants.
  const hasBand = showBands && stored.some(p => Number.isFinite(p.ciLower) && Number.isFinite(p.ciUpper));
  const freeParameterNames = equation.parameters.flatMap(({ name }) => {
    const p = fit.parameters.find(p => p.name === name);
    return p && p.constraint !== 'fixed' && p.ciStatus !== 'fixed' ? [name] : [];
  });
  const covariance = fit.covarianceMatrix;
  const confidenceLevel = 1 - result.alpha;
  const canEvaluateBand = hasBand && !result.isGlobalFit && Number.isFinite(fit.df) && fit.df > 0 &&
    confidenceLevel > 0 && confidenceLevel < 1 && covariance && freeParameterNames.length > 0 &&
    covariance.length === freeParameterNames.length &&
    covariance.every((row, i) => Array.isArray(row) && row.length === freeParameterNames.length &&
      row[i] >= 0 && row.every(Number.isFinite));

  // Reuse the analysis's delta-method intervals. Observation weights are already in the
  // covariance. Local weighting affects only prediction intervals, which we don't draw.
  type PredictionInput = Pick<NonlinearFitResult, 'parameters' | 'freeParameterNames' | 'covarianceMatrix' |
    'df' | 'confidenceLevel' | 'syx' | 'weighting' | 'fittedY' | 'weights'>;
  const prediction: PredictionInput | null = canEvaluateBand ? {
    parameters: Object.fromEntries(equation.parameters.map((p, i) => [p.name, params[i]!])),
    freeParameterNames, covarianceMatrix: covariance, df: fit.df, confidenceLevel,
    syx: fit.syx, weighting: 'none', fittedY: [], weights: [],
  } : null;

  // Older results may only carry sampled limits. Preserve their offsets from the
  // fitted line instead of inventing a covariance or extrapolating beyond the fit.
  const limits = hasBand && !prediction
    ? stored.filter(p => Number.isFinite(p.y) && Number.isFinite(p.ciLower) && Number.isFinite(p.ciUpper))
    : [];
  function sample(xs: number[]): CurvePoint[] {
    if (prediction) {
      return interpolateYFromX(xs, equation, prediction as NonlinearFitResult)
        .map(p => ({ x: p.input, y: p.interpolated, ciLower: p.ciLower, ciUpper: p.ciUpper }));
    }
    let i = 0;
    return xs.map(x => {
      const y = equation.evaluate(x, params);
      if (limits.length < 2 || x < limits[0]!.x || x > limits[limits.length - 1]!.x) return { x, y };
      while (i + 2 < limits.length && limits[i + 1]!.x < x) i++;
      const a = limits[i]!;
      const b = limits[i + 1]!;
      const t = logX && a.x > 0
        ? (project(x) - project(a.x)) / (project(b.x) - project(a.x))
        : (x - a.x) / (b.x - a.x);
      const edge = (key: 'ciLower' | 'ciUpper') => y + (1 - t) * (a[key]! - a.y) + t * (b[key]! - b.y);
      return { x, y, ciLower: edge('ciLower'), ciUpper: edge('ciUpper') };
    });
  }

  // Check all three chords in page coordinates, including on log Y. A separate
  // relative check catches narrow bands even when both edges barely move on paper.
  const maxErrorMm = 0.01;
  function needsSplit(a: CurvePoint, m: CurvePoint, b: CurvePoint): boolean {
    const t = (project(m.x) - project(a.x)) / (project(b.x) - project(a.x));
    const miss = (u: number, v: number, w: number) => yToMm(v) - ((1 - t) * yToMm(u) + t * yToMm(w));
    if (Math.abs(miss(a.y, m.y, b.y)) > maxErrorMm) return true;
    if (a.ciLower === undefined || a.ciUpper === undefined || m.ciLower === undefined ||
        m.ciUpper === undefined || b.ciLower === undefined || b.ciUpper === undefined) return false;
    const width = Math.abs(yToMm(m.ciUpper) - yToMm(m.ciLower));
    const upper = miss(a.ciUpper, m.ciUpper, b.ciUpper);
    const lower = miss(a.ciLower, m.ciLower, b.ciLower);
    return Math.max(Math.abs(upper), Math.abs(lower)) > maxErrorMm ||
      Math.abs(upper - lower) > Math.max(1e-6, width * 0.0025);
  }

  const intervals = 128;
  const maxPoints = 768;
  const xs = new Set([start, end]);
  for (let i = 1; i < intervals; i++) xs.add(unproject(left + (right - left) * (i / intervals)));
  // A narrow peak can lie entirely between a segment's endpoints and midpoint.
  if (equation.category === 'peaks') {
    const center = fit.parameters.find(p => p.name === 'Mean' || p.name === 'Center')?.value;
    if (center !== undefined && start < center && center < end) xs.add(center);
  }
  for (const p of [limits[0], limits[limits.length - 1]]) {
    if (p && start < p.x && p.x < end) xs.add(p.x);
  }
  const points = sample([...xs].sort((a, b) => a - b));
  type Segment = [CurvePoint, CurvePoint];
  // PDF and EPS store coordinates to 0.001 pt. Evaluate at a representable X
  // before drawing steep segments. Keep finer subdivisions for SVG and screen.
  const step = PT_TO_MM / 1000;
  function midpoint([a, b]: Segment): number {
    const x0 = xAxis.toMm(a.x);
    const x1 = xAxis.toMm(b.x);
    const middle = Math.round((x0 + x1) / (2 * step)) * step;
    const t = !xAxis.axisBreak && Math.abs(x1 - x0) >= 2 * step ? (middle - x0) / (x1 - x0) : 0.5;
    return unproject(project(a.x) * (1 - t) + project(b.x) * t);
  }
  let pending: Segment[] = points.slice(1).map((b, i) => [points[i]!, b]);
  // Batch each level so the t quantile is calculated once, and only revisit split segments.
  for (let depth = 0; depth < 20 && pending.length && points.length < maxPoints; depth++) {
    const mids = sample(pending.map(midpoint));
    const next: Segment[] = [];
    for (let i = 0; i < pending.length && points.length < maxPoints; i++) {
      const [a, b] = pending[i]!;
      const m = mids[i]!;
      if (m.x > a.x && m.x < b.x && needsSplit(a, m, b)) {
        points.push(m);
        next.push([a, m], [m, b]);
      }
    }
    pending = next;
  }
  return points.sort((a, b) => a.x - b.x);
}

export function buildXyPlotScene(input: XyPlotRenderInput): SceneDocument {
  const spec = input.spec;
  const table = input.table;
  const widthMm = spec?.widthMm ?? 89;
  const heightMm = spec?.heightMm ?? 65;
  const typo: TypographySpec = { ...typographyFromPlotSpec(spec), ...input.typography };
  const palette = resolvePaletteColors(spec?.palette, spec?.customColors, spec?.cvdSimulation);
  const errorMode: ErrorBarStyle = spec?.errorBar ?? 'sd';
  const showBands = spec?.showConfidenceBands !== false;
  const showExcluded = spec?.showExcludedPoints !== false;

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: typo.backgroundColor,
    defaultFontFamily: typo.fontFamily,
    metadata: {
      title: spec?.title ?? table.name,
      journalPreset: spec?.journalPreset,
      paletteId: spec?.palette ?? 'okabe_ito',
    },
  });

  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: widthMm,
    height: heightMm,
    fill: typo.backgroundColor,
  });

  const isLogX = isLogScale(spec?.xAxis?.scale);
  const isLogY = isLogScale(spec?.yAxis?.scale);

  // Collect domain bounds across data points, error bars, and fitted curves
  const xVals: number[] = [];
  const yVals: number[] = [];
  const pushX = (v: number) => {
    if (!Number.isFinite(v)) return;
    if (isLogX && v <= 0) return;
    xVals.push(v);
  };
  const pushY = (v: number) => {
    if (!Number.isFinite(v)) return;
    if (isLogY && v <= 0) return;
    yVals.push(v);
  };

  const getRowXErrorBounds = (r: number, xv: number): { low: number; high: number } | null => {
    const errLoRaw = getEffectiveCellValue(table, { columnId: '__x__', subcolumnIndex: 1, rowIndex: r });
    const errHiRaw = getEffectiveCellValue(table, { columnId: '__x__', subcolumnIndex: 2, rowIndex: r });
    const hasLo = typeof errLoRaw === 'number' && Number.isFinite(errLoRaw) && errLoRaw >= 0;
    const hasHi = typeof errHiRaw === 'number' && Number.isFinite(errHiRaw) && errHiRaw >= 0;
    if (hasHi && (errHiRaw > 0 || (hasLo && errLoRaw > 0))) {
      return { low: xv - (hasLo ? errLoRaw : 0), high: xv + errHiRaw };
    }
    if (hasLo && errLoRaw > 0) {
      return { low: xv - errLoRaw, high: xv + errLoRaw };
    }
    return null;
  };

  for (let r = 0; r < table.xValues.length; r++) {
    const xv = getEffectiveCellValue(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
    if (typeof xv === 'number' && Number.isFinite(xv)) {
      pushX(xv);
      if (errorMode !== 'none') {
        const xErrBounds = getRowXErrorBounds(r, xv);
        if (xErrBounds) {
          pushX(xErrBounds.low);
          pushX(xErrBounds.high);
        }
      }
      for (const s of table.series) {
        if (table.subcolumnFormat === 'replicates') {
          const includedY: number[] = [];
          for (let sc = 0; sc < s.subcolumns.length; sc++) {
            const yv = getEffectiveCellValue(table, { columnId: s.id, subcolumnIndex: sc, rowIndex: r });
            if (typeof yv === 'number' && Number.isFinite(yv)) {
              pushY(yv);
              includedY.push(yv);
            }
          }
          if (includedY.length > 1 && errorMode !== 'none') {
            const sum = summarizeValues(includedY);
            if (errorMode === 'range') {
              pushY(sum.min);
              pushY(sum.max);
            } else if (errorMode === 'iqr') {
              pushY(sum.q1);
              pushY(sum.q3);
            } else {
              const halfErr = errorMode === 'sem' ? sum.sem : errorMode === 'ci95' ? sum.ci95 : sum.sd;
              pushY(sum.mean - halfErr);
              pushY(sum.mean + halfErr);
            }
          }
        } else {
          const interval = resolvePreSummarizedInterval(table, s.id, s.subcolumns.length, r, errorMode);
          if (interval) {
            pushY(interval.center);
            if (interval.hasBar) {
              pushY(interval.low);
              pushY(interval.high);
            }
          }
        }
      }
    }
  }

  for (const nl of input.fits ?? []) {
    for (const fit of nl.fits) {
      for (const pt of fit.curvePoints) {
        pushX(pt.x);
        pushY(pt.y);
        if (pt.ciLower !== undefined) pushY(pt.ciLower);
        if (pt.ciUpper !== undefined) pushY(pt.ciUpper);
      }
    }
  }

  const xExtent = arrayMinMax(xVals);
  const yExtent = arrayMinMax(yVals);
  const xMin = xVals.length > 0 ? xExtent.min : (isLogX ? 1 : 0);
  const xMax = xVals.length > 0 ? xExtent.max : 10;
  const yMin = yVals.length > 0 ? yExtent.min : (isLogY ? 1 : 0);
  const yMax = yVals.length > 0 ? yExtent.max : 100;
  const ySpan = Number.isFinite(yMax - yMin) ? yMax - yMin : 0;
  const xSpan = Number.isFinite(xMax - xMin) ? xMax - xMin : 0;
  const yPad = isLogY ? 0 : Math.max(1e-6, ySpan * 0.08);
  const xPad = isLogX ? 0 : Math.max(1e-6, xSpan * 0.05);
  const xMinPadded = isLogX ? xMin : (xMin >= 0 ? Math.max(0, xMin - xPad) : xMin - xPad);
  const xMaxPadded = isLogX ? xMax : xMax + xPad;
  const yMinPadded = isLogY ? yMin : (yMin >= 0 ? Math.max(0, yMin - yPad) : yMin - yPad);
  const yMaxPadded = isLogY ? yMax : yMax + yPad;

  // Pre-build legend metadata so outside_right margins expand dynamically to prevent right clipping
  const legendItems: LegendItem[] = [];
  for (let si = 0; si < table.series.length; si++) {
    const s = table.series[si];
    const override = spec?.seriesStyles?.find((st) => st.seriesId === s.id);
    if (override?.visible === false) continue;
    const color = applyCvdHex(override?.color ?? s.color ?? palette[si % palette.length], spec?.cvdSimulation);
    const shape = override?.symbol ?? MARKER_SHAPES[si % MARKER_SHAPES.length];
    const hasFit = (input.fits ?? []).some((nl) => nl.fits.some((f) => f.seriesId === s.id && f.curvePoints.length > 1));
    const hasConnectLine = !hasFit && Boolean(override?.lineStyle && override.lineStyle !== 'none');
    const dash =
      override?.lineStyle === 'dashed'
        ? [1.5, 1.0]
        : override?.lineStyle === 'dotted'
          ? [0.4, 0.7]
          : undefined;
    legendItems.push({
      label: override?.label ?? s.name,
      color,
      swatch: hasFit || hasConnectLine ? 'line-circle' : 'circle',
      markerShape: shape,
      dashArray: dash,
    });
  }

  const legendOutsideRight =
    spec?.legend?.visible !== false &&
    spec?.legend?.position === 'outside_right' &&
    legendItems.length > 0;
  const titleLayout = computeTitleLayout(spec?.title, widthMm, typo);
  const marginLeft = (spec?.yAxis?.title || table.yTitle) ? 16.0 : 12.0;
  const estLegW = legendOutsideRight
    ? estimateLegendMetricsMm(legendItems, typo.legendSizePt).widthMm
    : 0;
  const minPlotW = Math.min(22, widthMm * 0.4);
  const maxMarginRight = Math.max(14, widthMm - marginLeft - minPlotW);
  const marginRight = legendOutsideRight
    ? Math.min(maxMarginRight, Math.max(18, estLegW + 4.0))
    : 5.0;
  const marginTop = titleLayout.marginTopMm;
  const marginBottom = (spec?.xAxis?.title || table.xTitle) ? 14.0 : 10.0;

  const box: PlotBoxMm = {
    x: marginLeft,
    y: marginTop,
    width: Math.max(20, widthMm - marginLeft - marginRight),
    height: Math.max(18, heightMm - marginTop - marginBottom),
  };

  const xAxisSpec = toSceneAxisSpec(spec?.xAxis, table.xTitle ? (table.xUnits ? `${table.xTitle} (${table.xUnits})` : table.xTitle) : 'X');
  const yAxisSpec = toSceneAxisSpec(spec?.yAxis, table.yTitle ? (table.yUnits ? `${table.yTitle} (${table.yUnits})` : table.yTitle) : 'Y');

  const xAxis = createAxisMapper(xMinPadded, xMaxPadded, box.x, box.x + box.width, xAxisSpec, 5);
  const yAxis = createAxisMapper(yMinPadded, yMaxPadded, box.y + box.height, box.y, yAxisSpec, 5);
  doc.metadata = {
    ...doc.metadata,
    plotBoxMm: box,
    xDomain: { min: xAxis.domainMin, max: xAxis.domainMax, scale: xAxis.scale, reverse: xAxisSpec.reverse },
    yDomain: { min: yAxis.domainMin, max: yAxis.domainMax, scale: yAxis.scale, reverse: yAxisSpec.reverse },
  };

  renderAxesToScene(doc, box, xAxis, yAxis, xAxisSpec, yAxisSpec, typo);
  renderTitle(doc, spec?.title, box, typo);
  renderReferenceLines(doc, spec?.referenceLines, box, xAxis, yAxis, typo);

  const clipId = registerPlotClip(doc, 'xy-plot-clip', {
    x: box.x,
    y: box.y - 0.5,
    width: box.width + 0.5,
    height: box.height + 1.0,
  });

  const bandLayer = getOrCreateLayer(doc, 'confidence-bands');
  const curveLayer = getOrCreateLayer(doc, 'fit-curves');
  const errorLayer = getOrCreateLayer(doc, 'error-bars');
  const pointsLayer = getOrCreateLayer(doc, 'data-points');
  const annLayer = getOrCreateLayer(doc, 'annotations');

  const seriesColorMap = new Map<string, string>();
  const seriesShapeMap = new Map<string, MarkerShape>();

  for (let si = 0; si < table.series.length; si++) {
    const s = table.series[si];
    const override = spec?.seriesStyles?.find((st) => st.seriesId === s.id);
    if (override?.visible === false) continue;

    const color = applyCvdHex(override?.color ?? s.color ?? palette[si % palette.length], spec?.cvdSimulation);
    const shape = override?.symbol ?? MARKER_SHAPES[si % MARKER_SHAPES.length];
    const radiusMm = override?.symbolSizePt ? override.symbolSizePt * 0.5 * PT_TO_MM : typo.markerRadiusMm;
    seriesColorMap.set(s.id, color);
    seriesShapeMap.set(s.id, shape);

    const hasFit = (input.fits ?? []).some((nl) => nl.fits.some((f) => f.seriesId === s.id && f.curvePoints.length > 1));
    const hasConnectLine = !hasFit && Boolean(override?.lineStyle && override.lineStyle !== 'none');
    const tracePts: Array<{ x: number; y: number }> = [];

    const drawXErrorBar = (pyMm: number, xErrBounds: { low: number; high: number } | null) => {
      if (!xErrBounds || errorMode === 'none' || xErrBounds.high <= xErrBounds.low) return;
      const truncatedLeft = isLogX && xErrBounds.low <= 0;
      const effLeft = truncatedLeft ? xAxis.domainMin : xErrBounds.low;
      const leftX = xAxis.toMm(effLeft);
      const rightX = xAxis.toMm(xErrBounds.high);
      const capH = Math.max(0.8, radiusMm * 1.15);
      errorLayer.nodes.push(
        {
          kind: 'line',
          x1: leftX,
          y1: pyMm,
          x2: rightX,
          y2: pyMm,
          stroke: color,
          strokeWidth: 0.75 * PT_TO_MM,
          clipId,
          dataAttr: { role: 'x-error-bar', seriesId: s.id },
        },
        {
          kind: 'line',
          x1: rightX,
          y1: pyMm - capH,
          x2: rightX,
          y2: pyMm + capH,
          stroke: color,
          strokeWidth: 0.75 * PT_TO_MM,
          clipId,
          dataAttr: { role: 'x-error-bar-cap', seriesId: s.id },
        },
      );
      if (!truncatedLeft) {
        errorLayer.nodes.push({
          kind: 'line',
          x1: leftX,
          y1: pyMm - capH,
          x2: leftX,
          y2: pyMm + capH,
          stroke: color,
          strokeWidth: 0.75 * PT_TO_MM,
          clipId,
          dataAttr: { role: 'x-error-bar-cap', seriesId: s.id },
        });
      }
    };

    const drawYErrorBar = (pxMm: number, low: number, high: number) => {
      if (!(high > low)) return;
      const truncatedLow = isLogY && low <= 0;
      const effLow = truncatedLow ? yAxis.domainMin : low;
      const topY = yAxis.toMm(high);
      const botY = yAxis.toMm(effLow);
      const capW = Math.max(0.8, radiusMm * 1.15);
      errorLayer.nodes.push(
        { kind: 'line', x1: pxMm, y1: topY, x2: pxMm, y2: botY, stroke: color, strokeWidth: 0.75 * PT_TO_MM, clipId },
        { kind: 'line', x1: pxMm - capW, y1: topY, x2: pxMm + capW, y2: topY, stroke: color, strokeWidth: 0.75 * PT_TO_MM, clipId },
      );
      if (!truncatedLow) {
        errorLayer.nodes.push({
          kind: 'line',
          x1: pxMm - capW,
          y1: botY,
          x2: pxMm + capW,
          y2: botY,
          stroke: color,
          strokeWidth: 0.75 * PT_TO_MM,
          clipId,
        });
      }
    };

    for (let r = 0; r < table.xValues.length; r++) {
      const xv = getEffectiveCellValue(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r });
      if (typeof xv !== 'number' || !Number.isFinite(xv)) continue;
      const px = xAxis.toMm(xv);
      const xErrBounds = getRowXErrorBounds(r, xv);

      if (table.subcolumnFormat === 'replicates') {
        const includedY: number[] = [];
        const excludedY: number[] = [];
        for (let sc = 0; sc < s.subcolumns.length; sc++) {
          const raw = s.subcolumns[sc]?.[r];
          if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
          if (isCellExcluded(table, { columnId: s.id, subcolumnIndex: sc, rowIndex: r })) {
            excludedY.push(raw);
          } else {
            includedY.push(raw);
          }
        }

        // Draw excluded points as muted hollow crosses
        if (showExcluded) {
          for (const ey of excludedY) {
            pointsLayer.nodes.push(
              createMarkerNode('cross', px, yAxis.toMm(ey), radiusMm * 0.95, {
                stroke: typo.mutedColor,
                strokeWidth: 0.22,
                strokeOpacity: 0.7,
                clipId,
                dataAttr: { role: 'excluded-point', seriesId: s.id },
              }),
            );
          }
        }

        if (includedY.length === 0) continue;

        if (includedY.length === 1 || errorMode === 'none') {
          const sumVal =
            includedY.length === 1
              ? includedY[0]
              : includedY.reduce((a, b) => a + b, 0) / includedY.length;
          if (hasConnectLine) tracePts.push({ x: xv, y: sumVal });
          for (const iy of includedY) {
            const iyMm = yAxis.toMm(iy);
            drawXErrorBar(iyMm, xErrBounds);
            pointsLayer.nodes.push(
              createMarkerNode(shape, px, iyMm, radiusMm, {
                fill: color,
                fillOpacity: override?.fillOpacity ?? 0.85,
                stroke: '#FFFFFF',
                strokeWidth: 0.16,
                clipId,
                dataAttr: { role: 'data-point', seriesId: s.id },
              }),
            );
          }
        } else {
          const sum = summarizeValues(includedY);
          const centerY = errorMode === 'iqr' ? sum.median : sum.mean;
          let low: number;
          let high: number;
          if (errorMode === 'range') {
            low = sum.min;
            high = sum.max;
          } else if (errorMode === 'iqr') {
            low = sum.q1;
            high = sum.q3;
          } else {
            const halfErr = errorMode === 'sem' ? sum.sem : errorMode === 'ci95' ? sum.ci95 : sum.sd;
            low = centerY - halfErr;
            high = centerY + halfErr;
          }
          if (hasConnectLine) tracePts.push({ x: xv, y: centerY });
          const py = yAxis.toMm(centerY);

          drawXErrorBar(py, xErrBounds);
          drawYErrorBar(px, low, high);

          pointsLayer.nodes.push(
            createMarkerNode(shape, px, py, radiusMm, {
              fill: color,
              fillOpacity: override?.fillOpacity ?? 0.9,
              stroke: '#FFFFFF',
              strokeWidth: 0.18,
              clipId,
              dataAttr: { role: 'data-point', seriesId: s.id },
            }),
          );
        }
      } else {
        // Pre-summarized Mean / Error / N (or 4-subcolumn asymmetric Mean / CI Lo / CI Hi / N)
        const interval = resolvePreSummarizedInterval(table, s.id, s.subcolumns.length, r, errorMode);
        if (!interval) continue;
        if (hasConnectLine) tracePts.push({ x: xv, y: interval.center });
        const py = yAxis.toMm(interval.center);
        drawXErrorBar(py, xErrBounds);
        if (interval.hasBar) {
          drawYErrorBar(px, interval.low, interval.high);
        }
        pointsLayer.nodes.push(
          createMarkerNode(shape, px, py, radiusMm, {
            fill: color,
            fillOpacity: override?.fillOpacity ?? 0.9,
            stroke: '#FFFFFF',
            strokeWidth: 0.18,
            clipId,
            dataAttr: { role: 'data-point', seriesId: s.id },
          }),
        );
      }
    }

    // Emit sorted (x, meanY) connecting trace polyline for unfitted XY series (e.g. TapeStation / Seahorse OCR)
    if (hasConnectLine && tracePts.length >= 2) {
      tracePts.sort((a, b) => a.x - b.x);
      const lineW = override?.lineWidthPt ? override.lineWidthPt * PT_TO_MM : typo.dataLineWidthMm;
      const dash =
        override?.lineStyle === 'dashed'
          ? [1.5, 1.0]
          : override?.lineStyle === 'dotted'
            ? [0.4, 0.7]
            : undefined;
      curveLayer.nodes.push({
        kind: 'polyline',
        id: `xy-trace-${s.id}`,
        points: tracePts.map((pt) => [xAxis.toMm(pt.x), yAxis.toMm(pt.y)] as const),
        fill: 'none',
        stroke: color,
        strokeWidth: lineW,
        strokeLinejoin: 'round',
        strokeLinecap: 'round',
        strokeDasharray: dash,
        clipId,
        dataAttr: { role: 'xy-trace', seriesId: s.id },
      });
    }
  }

  // Clip nonpositive fits below the log Y axis to avoid drawing a false baseline.
  const curveY = (y: number) => isLogY && y <= 0
    ? yAxis.rangeStartMm + (yAxis.rangeStartMm - yAxis.rangeEndMm)
    : yAxis.toMm(y);

  // Render nonlinear regression curves, confidence bands & EC50/IC50 callout nodes
  for (const nl of input.fits ?? []) {
    let resolvedEq: EquationDefinition | null = null;
    try {
      if (nl.equationId !== 'deming' && nl.equationId !== 'passing_bablok' && nl.equationId !== 'custom') {
        resolvedEq = resolveEquation(nl.equationId);
      }
    } catch {
      resolvedEq = null;
    }

    for (let fi = 0; fi < nl.fits.length; fi++) {
      const fit = nl.fits[fi];
      if (fit.curvePoints.length < 2) continue;
      const color = seriesColorMap.get(fit.seriesId) ?? palette[fi % palette.length];
      const override = spec?.seriesStyles?.find((st) => st.seriesId === fit.seriesId);
      const lineW = override?.lineWidthPt ? override.lineWidthPt * PT_TO_MM : typo.dataLineWidthMm;
      const dash =
        override?.lineStyle === 'dashed'
          ? [1.5, 1.0]
          : override?.lineStyle === 'dotted'
            ? [0.4, 0.7]
            : undefined;

      // Build parameter vector for exact evaluation (used for visible curve sampling and EC50 callout Y)
      let pVec: number[] | null = null;
      if (resolvedEq) {
        const pMap = new Map(fit.parameters.map((p) => [p.name, p.value]));
        const candidate = resolvedEq.parameters.map((ps) => pMap.get(ps.name) ?? ps.defaultFixedValue ?? Number.NaN);
        if (candidate.every(Number.isFinite)) {
          pVec = candidate;
        }
      }

      const activeCurvePoints = resolvedEq && pVec
        ? sampleVisibleCurve(nl, fit, resolvedEq, pVec, xAxis, curveY, showBands)
        : fit.curvePoints;

      // Translucent confidence band (14% opacity per VISUAL_DESIGN_SPEC §3)
      if (showBands) {
        const upper: Array<[number, number]> = [];
        const lower: Array<[number, number]> = [];
        for (const p of activeCurvePoints) {
          if (!Number.isFinite(p.x) || (isLogX && p.x <= 0)) continue;
          const hi = p.ciUpper;
          const lo = p.ciLower;
          if (hi === undefined || lo === undefined || !Number.isFinite(hi) || !Number.isFinite(lo)) continue;
          upper.push([xAxis.toMm(p.x), curveY(hi)]);
          lower.push([xAxis.toMm(p.x), curveY(lo)]);
        }
        if (upper.length >= 2) {
          bandLayer.nodes.push({
            kind: 'polygon',
            points: [...upper, ...lower.reverse()],
            fill: color,
            fillOpacity: 0.14,
            stroke: 'none',
            clipId,
            dataAttr: { role: 'confidence-band', seriesId: fit.seriesId },
          });
        }
      }

      // Smooth curve polyline (round joins per VISUAL_DESIGN_SPEC §3)
      const curvePts: Array<[number, number]> = [];
      for (const p of activeCurvePoints) {
        if (Number.isFinite(p.x) && Number.isFinite(p.y) && (!isLogX || p.x > 0)) {
          curvePts.push([xAxis.toMm(p.x), curveY(p.y)]);
        }
      }
      if (curvePts.length >= 2) {
        curveLayer.nodes.push({
          kind: 'polyline',
          id: `fit-curve-${fit.seriesId}`,
          points: curvePts,
          fill: 'none',
          stroke: color,
          strokeWidth: lineW,
          strokeLinejoin: 'round',
          strokeLinecap: 'round',
          strokeDasharray: dash,
          clipId,
          dataAttr: { role: 'fit-curve', seriesId: fit.seriesId, equation: nl.equationId },
        });
      }

      // Finite EC50 / IC50 dashed 2/2 pt guide + 4.5 pt open node (only for symmetric log/linear dose-response)
      if (
        input.showEc50Callout !== false &&
        (nl.equationId.includes('4pl') || nl.equationId.includes('3pl'))
      ) {
        const ecParam = fit.parameters.find((p) =>
          /^(log)?(ec50|ic50)$/i.test(p.name),
        );
        const topParam = fit.parameters.find((p) => p.name.toLowerCase() === 'top');
        const botParam = fit.parameters.find((p) => p.name.toLowerCase() === 'bottom');
        if (ecParam && Number.isFinite(ecParam.value) && ecParam.ciStatus !== 'unbounded') {
          const ecX = ecParam.value;
          // Evaluate exact Y on the fitted curve at EC50/IC50 (handles normalized 0-100 4PL/3PL cleanly!)
          let midYVal: number | undefined;
          if (resolvedEq && pVec) {
            const evalY = resolvedEq.evaluate(ecX, pVec);
            if (Number.isFinite(evalY)) midYVal = evalY;
          }
          if (midYVal === undefined && topParam && botParam) {
            midYVal = (topParam.value + botParam.value) / 2;
          }
          if (midYVal === undefined && nl.equationId.includes('norm')) {
            midYVal = 50;
          }
          if (midYVal === undefined) {
            // Interpolate directly from curvePoints at ecX
            for (let ci = 0; ci < activeCurvePoints.length - 1; ci++) {
              const a = activeCurvePoints[ci]!;
              const b = activeCurvePoints[ci + 1]!;
              if ((a.x <= ecX && ecX <= b.x) || (b.x <= ecX && ecX <= a.x)) {
                const denom = b.x - a.x;
                const frac = Math.abs(denom) > 1e-18 ? (ecX - a.x) / denom : 0;
                midYVal = a.y + frac * (b.y - a.y);
                break;
              }
            }
          }
          if (midYVal === undefined) {
            midYVal = (yMin + yMax) / 2;
          }
          const exMm = xAxis.toMm(ecX);
          const eyMm = yAxis.toMm(midYVal);
          if (exMm >= box.x && exMm <= box.x + box.width && eyMm >= box.y && eyMm <= box.y + box.height) {
            const guideDash = [2 * PT_TO_MM, 2 * PT_TO_MM];
            curveLayer.nodes.push(
              {
                kind: 'line',
                x1: exMm,
                y1: eyMm,
                x2: exMm,
                y2: box.y + box.height,
                stroke: color,
                strokeWidth: 0.5 * PT_TO_MM,
                strokeDasharray: guideDash,
                strokeOpacity: 0.65,
                clipId,
              },
              {
                kind: 'line',
                x1: box.x,
                y1: eyMm,
                x2: exMm,
                y2: eyMm,
                stroke: color,
                strokeWidth: 0.5 * PT_TO_MM,
                strokeDasharray: guideDash,
                strokeOpacity: 0.65,
                clipId,
              },
            );
            pointsLayer.nodes.push({
              kind: 'circle',
              cx: exMm,
              cy: eyMm,
              r: 2.25 * PT_TO_MM, // 4.5 pt diameter open node
              fill: '#FFFFFF',
              stroke: color,
              strokeWidth: 0.9 * PT_TO_MM,
              clipId,
              dataAttr: { role: 'ec50-node', seriesId: fit.seriesId },
            });
          }
        }
      }
    }
  }

  // Legend
  if (spec?.legend?.visible !== false && legendItems.length > 0) {
    renderLegendToScene(doc, legendItems, box, typo, {
      position: mapLegendPosition(spec?.legend?.position),
      overrideXMm: spec?.legend?.offsetMm?.x,
      overrideYMm: spec?.legend?.offsetMm?.y,
      frame: spec?.legend?.frame ?? false,
      maxWidthMm: legendOutsideRight ? Math.max(12, marginRight - 3.0) : undefined,
    });
  }

  renderPlotAnnotations(doc, spec?.annotations, xAxis, yAxis, typo);
  return doc;
}

// ---------------------------------------------------------------------------
// 2. Column Plot (DEFAULT = `points_mean_sd` — Individual Points + Mean ± SD)
// ---------------------------------------------------------------------------

export interface ColumnPlotRenderInput {
  table: ColumnTable;
  spec?: Partial<PlotSpec>;
  analyses?: readonly AnalysisResult[];
  typography?: Partial<TypographySpec>;
}

/** Overshoot (mm) below which a bar still reads as ending on the axis limit. */
const OFF_SCALE_TOLERANCE_MM = 0.1;

/**
 * Mark a bar whose value lies outside the visible Y range with a small arrowhead at the
 * cut edge, pointing toward the hidden end. Returns true when a marker was drawn.
 */
function markOffScaleBar(
  doc: SceneDocument,
  bar: { centerX: number; width: number; endY: number; value: number; label: string },
  yAxis: AxisMapper,
  box: PlotBoxMm,
  typo: TypographySpec,
): boolean {
  const bottom = box.y + box.height;
  const above = bar.endY < box.y - OFF_SCALE_TOLERANCE_MM;
  const below = bar.endY > bottom + OFF_SCALE_TOLERANCE_MM;
  if (!above && !below) return false;

  const width = Math.min(3, bar.width * 0.8);
  const inward = above ? 1 : -1;
  const tipY = (above ? box.y : bottom) + inward * 0.3;
  const baseY = tipY + inward * width * 0.75;
  // Topmost layer: overlaid points and whiskers must not hide the marker.
  getOrCreateLayer(doc, 'annotations').nodes.push({
    kind: 'polygon',
    points: [
      [bar.centerX, tipY],
      [bar.centerX + width / 2, baseY],
      [bar.centerX - width / 2, baseY],
    ],
    fill: typo.inkColor,
    // Background-colored outline keeps the marker visible on black or dark bars.
    stroke: typo.backgroundColor,
    strokeWidth: 0.5 * PT_TO_MM,
    strokeLinejoin: 'round',
    dataAttr: {
      role: 'off-scale-bar',
      label: bar.label,
      value: String(bar.value),
      limit: bar.value > yAxis.domainMax ? 'max' : 'min',
    },
  });
  return true;
}

/** Draw one vertical distribution group at `centerX` according to `representation`. */
function renderDistributionGroup(
  doc: SceneDocument,
  centerX: number,
  slotW: number,
  values: readonly number[],
  excludedValues: readonly number[],
  color: string,
  shape: MarkerShape,
  representation: ColumnRepresentation,
  errorMode: ErrorBarStyle,
  yAxis: AxisMapper,
  box: PlotBoxMm,
  typo: TypographySpec,
  meta: {
    groupId: string;
    groupLabel: string;
    showExcluded: boolean;
    preSummarized?: ResolvedInterval | null;
    precomputedKde?: Array<{ y: number; density: number }>;
    clipId?: string;
    style?: SeriesStyleOverride;
  },
): { topYMm: number; pointCoords: Array<{ x: number; y: number }> } {
  const bandLayer = getOrCreateLayer(doc, 'confidence-bands');
  const errorLayer = getOrCreateLayer(doc, 'error-bars');
  const pointsLayer = getOrCreateLayer(doc, 'data-points');

  const s = summarizeValues(values);
  let topYMm = box.y + box.height;
  const pointCoords: Array<{ x: number; y: number }> = [];
  const isLogY = isLogScale(yAxis.scale);

  const baselineVal = yAxis.domainMin <= 0 && yAxis.domainMax >= 0 ? 0 : yAxis.domainMin;
  const baselineY = yAxis.toMm(baselineVal);
  const style = meta.style;
  const pointR =
    style?.symbolSizePt !== undefined ? style.symbolSizePt * 0.5 * PT_TO_MM : typo.markerRadiusMm;
  // `lineWidthPt` sets outlines, whiskers, error bars and center rules. 0 removes outlines only:
  // statistical marks keep their default weight rather than silently disappearing.
  const outlineMm = (defaultPt: number) => (style?.lineWidthPt ?? defaultPt) * PT_TO_MM;
  const markMm = (defaultPt: number) => (style?.lineWidthPt || defaultPt) * PT_TO_MM;
  const swarmHalfW = Math.min(slotW * 0.18, 5.5);

  const effError = resolveEffectiveErrorMode(representation, errorMode);
  const interval: ResolvedInterval =
    meta.preSummarized !== undefined && meta.preSummarized !== null
      ? meta.preSummarized
      : resolveDistributionInterval(s, representation, effError);
  const hasCenter = Number.isFinite(interval.center);
  const isSummaryMode = meta.preSummarized !== undefined && meta.preSummarized !== null;

  const drawVerticalInterval = (
    low: number,
    high: number,
    capHalfW: number,
    oneSidedFromCenter?: { centerVal: number; outwardDirection: 'up' | 'down' },
  ) => {
    if (!(high > low)) return;
    if (oneSidedFromCenter) {
      const { centerVal, outwardDirection } = oneSidedFromCenter;
      const targetVal = outwardDirection === 'down' ? low : high;
      const truncatedTarget = isLogY && targetVal <= 0;
      const effTarget = truncatedTarget ? yAxis.domainMin : targetVal;
      const yCenter = yAxis.toMm(centerVal);
      const yOut = yAxis.toMm(effTarget);
      topYMm = Math.min(topYMm, yCenter, yOut);
      errorLayer.nodes.push({
        kind: 'line',
        x1: centerX,
        y1: yOut,
        x2: centerX,
        y2: yCenter,
        stroke: typo.inkColor,
        strokeWidth: markMm(0.75),
      });
      if (!truncatedTarget) {
        errorLayer.nodes.push({
          kind: 'line',
          x1: centerX - capHalfW,
          y1: yOut,
          x2: centerX + capHalfW,
          y2: yOut,
          stroke: typo.inkColor,
          strokeWidth: markMm(0.75),
        });
      }
      return;
    }

    const truncatedLow = isLogY && low <= 0;
    const effLow = truncatedLow ? yAxis.domainMin : low;
    const yTop = yAxis.toMm(high);
    const yBot = yAxis.toMm(effLow);
    topYMm = Math.min(topYMm, yTop, yBot);
    errorLayer.nodes.push(
      { kind: 'line', x1: centerX, y1: yTop, x2: centerX, y2: yBot, stroke: typo.inkColor, strokeWidth: markMm(0.75) },
      { kind: 'line', x1: centerX - capHalfW, y1: yTop, x2: centerX + capHalfW, y2: yTop, stroke: typo.inkColor, strokeWidth: markMm(0.75) },
    );
    if (!truncatedLow) {
      errorLayer.nodes.push({
        kind: 'line',
        x1: centerX - capHalfW,
        y1: yBot,
        x2: centerX + capHalfW,
        y2: yBot,
        stroke: typo.inkColor,
        strokeWidth: markMm(0.75),
      });
    }
  };

  // 1. Bars (`bar_points_sd`, `bar_points_sem`, `bar_only`)
  if (
    (representation === 'bar_points_sd' ||
      representation === 'bar_points_sem' ||
      representation === 'bar_only') &&
    hasCenter
  ) {
    const barW = Math.min(slotW * 0.56, 12.0);
    const centerY = yAxis.toMm(interval.center);
    const rectTop = Math.min(centerY, baselineY);
    const rectH = Math.abs(baselineY - centerY);
    topYMm = Math.min(topYMm, rectTop, centerY);

    const barClipId = registerPlotClip(doc, 'bar-clip', box);
    getOrCreateLayer(doc, 'bars').nodes.push(
      ...createBarNodes(
        { x: centerX - barW / 2, y: rectTop, width: barW, height: rectH },
        {
          color,
          fillOpacity: style?.fillOpacity ?? (representation === 'bar_only' ? 0.85 : 0.25),
          strokeWidth: outlineMm(0.75),
          pattern: style?.fillPattern,
          dataAttr: { role: 'bar', groupId: meta.groupId },
        },
        { clip: { id: barClipId, box } },
      ),
    );
    const isOffScale = markOffScaleBar(
      doc,
      { centerX, width: barW, endY: centerY, value: interval.center, label: meta.groupLabel },
      yAxis,
      box,
      typo,
    );

    const firstErrorNode = errorLayer.nodes.length;
    if (interval.hasBar) {
      const capW = Math.min(barW * 0.3, 2.2);
      if (representation === 'bar_only' && !interval.isAsymmetric) {
        // Outward error bar: upward for positive bars, downward for negative bars (never inside the bar!)
        const outwardDirection: 'up' | 'down' = interval.center < baselineVal ? 'down' : 'up';
        drawVerticalInterval(interval.low, interval.high, capW, {
          centerVal: interval.center,
          outwardDirection,
        });
      } else {
        // Full interval [low, high] for bar_points_* AND asymmetric iqr/range/4-subcol CI
        drawVerticalInterval(interval.low, interval.high, capW);
      }
    }
    if (isOffScale) {
      // Cut the whisker with its bar so it cannot float outside the plot on its own.
      for (const node of errorLayer.nodes.slice(firstErrorNode)) {
        if (node.kind === 'line') node.clipId = barClipId;
      }
    }
  }

  // 2. Violin / Raincloud KDE density polygon
  if ((representation === 'violin_points' || representation === 'raincloud') && s.n >= 2) {
    const kde = meta.precomputedKde ?? computeGaussianKde(values, 44);
    if (kde.length >= 2) {
      const maxHalfW = Math.min(slotW * 0.36, 6.8);
      const pts: Array<[number, number]> = [];
      if (representation === 'raincloud') {
        // Half-violin on left side of centerX
        for (const pt of kde) {
          const py = yAxis.toMm(pt.y);
          if (py < topYMm) topYMm = py;
          pts.push([centerX - 0.6 - pt.density * maxHalfW, py]);
        }
        for (let i = kde.length - 1; i >= 0; i--) {
          pts.push([centerX - 0.6, yAxis.toMm(kde[i].y)]);
        }
      } else {
        for (const pt of kde) {
          const py = yAxis.toMm(pt.y);
          if (py < topYMm) topYMm = py;
          pts.push([centerX + pt.density * maxHalfW, py]);
        }
        for (let i = kde.length - 1; i >= 0; i--) {
          pts.push([centerX - kde[i].density * maxHalfW, yAxis.toMm(kde[i].y)]);
        }
      }
      bandLayer.nodes.push({
        kind: 'polygon',
        points: pts,
        // Curved outlines support solid and open fills; line and dot textures apply to rects only
        fill: style?.fillPattern === 'open' ? '#ffffff' : color,
        fillOpacity: style?.fillPattern === 'open' ? 1 : (style?.fillOpacity ?? 0.24),
        stroke: outlineMm(0.65) > 0 ? color : 'none',
        strokeWidth: outlineMm(0.65),
        clipId: meta.clipId,
        dataAttr: { role: representation === 'raincloud' ? 'raincloud-kde' : 'violin', groupId: meta.groupId },
      });
    }
  }

  // 3. Box & Whisker (`box_points` or compact center box for `raincloud`)
  if ((representation === 'box_points' || representation === 'raincloud') && s.n > 0) {
    const boxW = representation === 'raincloud' ? Math.min(slotW * 0.14, 2.2) : Math.min(slotW * 0.44, 8.5);
    const yQ1 = yAxis.toMm(s.q1);
    const yQ3 = yAxis.toMm(s.q3);
    const yMed = yAxis.toMm(s.median);
    const yWhiskHi = yAxis.toMm(s.whiskerHigh);
    const yWhiskLo = yAxis.toMm(s.whiskerLow);
    const capW = boxW * 0.45;
    topYMm = Math.min(topYMm, yWhiskHi, yWhiskLo, yQ1, yQ3, yMed);

    errorLayer.nodes.push(
      { kind: 'line', x1: centerX, y1: yWhiskHi, x2: centerX, y2: yQ3, stroke: typo.inkColor, strokeWidth: markMm(0.7) },
      { kind: 'line', x1: centerX, y1: yQ1, x2: centerX, y2: yWhiskLo, stroke: typo.inkColor, strokeWidth: markMm(0.7) },
      { kind: 'line', x1: centerX - capW, y1: yWhiskHi, x2: centerX + capW, y2: yWhiskHi, stroke: typo.inkColor, strokeWidth: markMm(0.7) },
      { kind: 'line', x1: centerX - capW, y1: yWhiskLo, x2: centerX + capW, y2: yWhiskLo, stroke: typo.inkColor, strokeWidth: markMm(0.7) },
      ...createBarNodes(
        {
          x: centerX - boxW / 2,
          y: Math.min(yQ3, yQ1),
          width: boxW,
          height: Math.max(0.3, Math.abs(yQ1 - yQ3)),
        },
        {
          color,
          borderColor: typo.inkColor,
          fillOpacity: style?.fillOpacity ?? 0.22,
          strokeWidth: outlineMm(0.75),
          // The compact raincloud box follows its cloud, which supports solid and open only
          pattern:
            representation === 'box_points' || style?.fillPattern === 'open' ? style?.fillPattern : 'solid',
        },
        { trimTo: box },
      ),
      {
        kind: 'line',
        x1: centerX - boxW / 2,
        y1: yMed,
        x2: centerX + boxW / 2,
        y2: yMed,
        stroke: typo.inkColor,
        strokeWidth: markMm(1.15),
      },
    );
  }

  // 4. Default Mean ± SD / SEM / CI95 / Median ± IQR / Range crossbar + error stem behind points
  if (
    (representation === 'points_mean_sd' ||
      representation === 'points_mean_sem' ||
      representation === 'points_median_iqr' ||
      representation === 'violin_points') &&
    hasCenter
  ) {
    const centerVal = representation === 'violin_points' ? s.median : interval.center;
    const meanY = yAxis.toMm(centerVal);
    const meanHalfW = Math.min(slotW * 0.25, 5.0 * PT_TO_MM * 2); // 10 pt rule per VISUAL_DESIGN_SPEC §3
    const capHalfW = Math.min(meanHalfW * 0.6, 3.0 * PT_TO_MM); // 6 pt cap per VISUAL_DESIGN_SPEC §3
    if (meanY < topYMm) topYMm = meanY;

    errorLayer.nodes.push({
      kind: 'line',
      x1: centerX - meanHalfW,
      y1: meanY,
      x2: centerX + meanHalfW,
      y2: meanY,
      stroke: typo.inkColor,
      strokeWidth: markMm(1.0),
      strokeLinecap: 'butt',
      dataAttr: { role: 'summary-center', groupId: meta.groupId },
    });

    if (representation !== 'violin_points' && interval.hasBar) {
      drawVerticalInterval(interval.low, interval.high, capHalfW);
    }
  }

  // 5. Individual Data Points (rendered for ALL styles except `bar_only` and pre-summarized bar cells!)
  if (representation !== 'bar_only' && !(isSummaryMode && representation.startsWith('bar_'))) {
    const finite = values.filter(Number.isFinite);
    const yMms = finite.map((v) => yAxis.toMm(v));
    const offsets =
      representation === 'before_after'
        ? finite.map(() => 0)
        : computeBeeswarmOffsetsMm(yMms, pointR, representation === 'raincloud' ? swarmHalfW * 0.65 : swarmHalfW);
    // `fillOpacity` styles the bar / box / violin body when there is one, otherwise the points themselves
    const pointFillOpacity =
      representation.startsWith('points_') || representation === 'before_after'
        ? (style?.fillOpacity ?? 0.85)
        : 0.85;
    const xBase = representation === 'raincloud' ? centerX + Math.min(slotW * 0.16, 2.4) : centerX;

    for (let i = 0; i < finite.length; i++) {
      const px = xBase + offsets[i];
      const py = yMms[i];
      if (py < topYMm) topYMm = py;
      pointCoords.push({ x: px, y: py });
      pointsLayer.nodes.push(
        createMarkerNode(shape, px, py, pointR, {
          fill: color,
          fillOpacity: pointFillOpacity,
          stroke: '#FFFFFF',
          strokeWidth: 0.14,
          dataAttr: { role: 'data-point', groupId: meta.groupId },
        }),
      );
    }
  }

  // 6. Non-destructively excluded observations rendered as muted crosses
  if (meta.showExcluded && excludedValues.length > 0) {
    for (const ev of excludedValues) {
      if (!Number.isFinite(ev)) continue;
      const py = yAxis.toMm(ev);
      if (py < topYMm) topYMm = py;
      pointsLayer.nodes.push(
        createMarkerNode('cross', centerX, py, pointR * 0.9, {
          stroke: typo.mutedColor,
          strokeWidth: 0.22,
          strokeOpacity: 0.68,
          dataAttr: { role: 'excluded-point', groupId: meta.groupId },
        }),
      );
    }
  }

  return { topYMm, pointCoords };
}

export function buildColumnPlotScene(input: ColumnPlotRenderInput): SceneDocument {
  const spec = input.spec;
  const table = input.table;
  const widthMm = spec?.widthMm ?? 89;
  const heightMm = spec?.heightMm ?? 65;
  const typo: TypographySpec = { ...typographyFromPlotSpec(spec), ...input.typography };
  const palette = resolvePaletteColors(spec?.palette, spec?.customColors, spec?.cvdSimulation);
  // DEFAULT MUST BE `points_mean_sd` (individual points overlaid on Mean ± SD)
  const representation: ColumnRepresentation = spec?.representation ?? DEFAULT_COLUMN_REPRESENTATION;
  const errorMode: ErrorBarStyle = spec?.errorBar ?? 'sd';
  const showExcluded = spec?.showExcludedPoints !== false;

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: typo.backgroundColor,
    defaultFontFamily: typo.fontFamily,
    metadata: {
      title: spec?.title ?? table.name,
      journalPreset: spec?.journalPreset,
      paletteId: spec?.palette ?? 'okabe_ito',
    },
  });

  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: widthMm,
    height: heightMm,
    fill: typo.backgroundColor,
  });

  const yAxisSpec = toSceneAxisSpec(spec?.yAxis, table.yTitle ? (table.yUnits ? `${table.yTitle} (${table.yUnits})` : table.yTitle) : 'Value');
  const isLogY = isLogScale(yAxisSpec.scale);
  const effError = resolveEffectiveErrorMode(representation, errorMode);
  const needsKde = representation === 'violin_points' || representation === 'raincloud';

  // Extract active & excluded values (with row indices for exact matchedRows beeswarm pairing!)
  const groupData = table.columns.map((col, idx) => {
    const active: number[] = [];
    const activeRowIndices: number[] = [];
    const excluded: number[] = [];
    for (let r = 0; r < col.values.length; r++) {
      const raw = col.values[r];
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
      if (isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r })) {
        excluded.push(raw);
      } else {
        active.push(raw);
        activeRowIndices.push(r);
      }
    }
    const ov = spec?.seriesStyles?.find((s) => s.seriesId === col.id);
    const kde = needsKde && active.length >= 2 ? computeGaussianKde(active, 44) : undefined;
    return {
      id: col.id,
      label: ov?.label ?? col.name,
      values: active,
      activeRowIndices,
      excluded,
      kde,
      color: applyCvdHex(ov?.color ?? col.color ?? palette[idx % palette.length], spec?.cvdSimulation),
      shape: ov?.symbol ?? MARKER_SHAPES[idx % MARKER_SHAPES.length],
      style: ov,
    };
  });

  const allVals: number[] = [];
  const pushY = (v: number) => {
    if (!Number.isFinite(v)) return;
    if (isLogY && v <= 0) return;
    allVals.push(v);
  };
  for (const g of groupData) {
    for (const v of g.values) pushY(v);
    if (showExcluded) {
      for (const v of g.excluded) pushY(v);
    }
    if (g.values.length > 0) {
      const s = summarizeValues(g.values);
      const interval = resolveDistributionInterval(s, representation, effError);
      pushY(interval.center);
      if (interval.hasBar) {
        if (representation === 'bar_only' && !interval.isAsymmetric) {
          pushY(interval.center < 0 ? interval.low : interval.high);
        } else {
          pushY(interval.low);
          pushY(interval.high);
        }
      }
    }
    if (g.kde && g.kde.length >= 2) {
      pushY(g.kde[0]!.y);
      pushY(g.kde[g.kde.length - 1]!.y);
    }
  }
  const valExtent = arrayMinMax(allVals);
  const rawMin = allVals.length > 0 ? valExtent.min : (isLogY ? 1 : 0);
  const rawMax = allVals.length > 0 ? valExtent.max : 10;
  const span = Number.isFinite(rawMax - rawMin) ? Math.max(1e-6, rawMax - rawMin) : 1;

  const autoBracketList = collectAutoBracketsFromAnalyses(
    input.analyses,
    spec?.brackets,
    spec?.autoBrackets !== false,
    spec?.defaultBracketLabelMode ?? 'exact_p',
  );

  const includeZero =
    !isLogY &&
    (representation === 'bar_points_sd' ||
      representation === 'bar_points_sem' ||
      representation === 'bar_only');

  const colLegendItems: LegendItem[] = groupData.map((g) => ({
    label: g.label,
    color: g.color,
    swatch: representation.startsWith('bar') ? 'square' : 'circle',
    markerShape: g.shape,
  }));
  const legendOutsideRight =
    Boolean(spec?.legend?.visible) &&
    spec?.legend?.position === 'outside_right' &&
    groupData.length > 1;
  const titleLayout = computeTitleLayout(spec?.title, widthMm, typo);
  const baseMarginLeft = yAxisSpec.label ? 15.5 : 11.5;
  const estLegW = legendOutsideRight
    ? estimateLegendMetricsMm(colLegendItems, typo.legendSizePt).widthMm
    : 0;
  const minPlotW = Math.min(22, widthMm * 0.4);
  const maxMarginRight = Math.max(14, widthMm - baseMarginLeft - minPlotW);
  const marginRight = legendOutsideRight
    ? Math.min(maxMarginRight, Math.max(18, estLegW + 4.0))
    : 4.5;

  const approxPlotW = Math.max(20, widthMm - baseMarginLeft - marginRight);
  const catLayout = computeCategoryXLabelLayout(
    groupData.map((g) => g.label),
    approxPlotW,
    typo.tickLabelSizePt,
    heightMm,
  );
  const marginLeft = Math.min(widthMm * 0.36, baseMarginLeft + catLayout.extraLeftMm);
  const marginTop = titleLayout.marginTopMm;
  const marginBottom = (spec?.xAxis?.title ? 14.0 : 10.0) + catLayout.extraBottomMm;

  const box: PlotBoxMm = {
    x: marginLeft,
    y: marginTop,
    width: Math.max(20, widthMm - marginLeft - marginRight),
    height: Math.max(18, heightMm - marginTop - marginBottom),
  };

  const nGroups = Math.max(1, groupData.length);
  const slotW = box.width / nGroups;
  const xCats = groupData.map((g, idx) => ({
    id: g.id,
    label: g.label,
    xMm: box.x + (idx + 0.5) * slotW,
  }));

  // Compute physical-mm headroom required for stacked significance brackets so upper tiers never collapse
  const catXById = new Map(xCats.map((c) => [c.id, c.xMm]));
  const bracketSpans = autoBracketList
    .filter((b) => catXById.has(b.groupAId) && catXById.has(b.groupBId))
    .map((b) => ({ left: catXById.get(b.groupAId)!, right: catXById.get(b.groupBId)! }));
  const bracketTiers = estimateBracketTierCount(bracketSpans);
  const neededHeadroomMm =
    bracketTiers > 0
      ? 2.4 + Math.max(0, bracketTiers - 1) * 4.2 + typo.annotationSizePt * PT_TO_MM + 1.4
      : 0;
  const headroomFrac =
    bracketTiers > 0
      ? Math.min(0.56, Math.max(0.22, neededHeadroomMm / Math.max(14, box.height)))
      : 0.08;
  const extraAboveMax =
    bracketTiers > 0
      ? span * (headroomFrac / Math.max(0.35, 1 - headroomFrac))
      : span * 0.08;
  const isReversedY = Boolean(yAxisSpec.reverse);
  let yMinIn: number;
  let yMaxIn: number;
  if (isLogY) {
    yMinIn = rawMin;
    if (bracketTiers > 0 && !isReversedY && rawMax > rawMin && rawMin > 0) {
      const ratio = Math.max(10, rawMax / rawMin);
      yMaxIn = rawMax * Math.pow(ratio, headroomFrac / Math.max(0.35, 1 - headroomFrac));
    } else if (bracketTiers > 0 && isReversedY && rawMax > rawMin && rawMin > 0) {
      const ratio = Math.max(10, rawMax / rawMin);
      yMinIn = rawMin / Math.pow(ratio, headroomFrac / Math.max(0.35, 1 - headroomFrac));
      yMaxIn = rawMax;
    } else {
      yMaxIn = rawMax;
    }
  } else if (isReversedY) {
    yMinIn = rawMin - extraAboveMax;
    yMaxIn = rawMax + (includeZero ? 0 : span * 0.05);
  } else {
    yMinIn =
      rawMin >= 0
        ? Math.max(0, rawMin - (includeZero ? 0 : span * 0.05))
        : rawMin - (includeZero ? 0 : span * 0.05);
    yMaxIn = rawMax + extraAboveMax;
  }

  const yAxis = createAxisMapper(
    yMinIn,
    yMaxIn,
    box.y + box.height,
    box.y,
    { includeZero, ...yAxisSpec },
    5,
  );
  doc.metadata = {
    ...doc.metadata,
    plotBoxMm: box,
    yDomain: { min: yAxis.domainMin, max: yAxis.domainMax, scale: yAxis.scale, reverse: yAxisSpec.reverse },
  };

  renderAxesToScene(
    doc,
    box,
    null,
    yAxis,
    toSceneAxisSpec(spec?.xAxis),
    yAxisSpec,
    typo,
    {
      xCategories: xCats,
      rotateXLabelsDeg: catLayout.rotateDeg,
      xTickFontSizePt: catLayout.tickFontSizePt,
    },
  );
  renderTitle(doc, spec?.title, box, typo);
  renderReferenceLines(doc, spec?.referenceLines, box, null, yAxis, typo);

  const kdeClipId = needsKde ? registerPlotClip(doc, 'column-kde-clip', box) : undefined;
  const groupTopMap = new Map<string, number>();
  const groupXMap = new Map<string, number>();
  const pointCoordByColRow: Array<Map<number, [number, number]>> = [];

  for (let i = 0; i < groupData.length; i++) {
    const g = groupData[i];
    const cx = xCats[i].xMm;
    groupXMap.set(g.id, cx);
    const { topYMm, pointCoords } = renderDistributionGroup(
      doc,
      cx,
      slotW,
      g.values,
      g.excluded,
      g.color,
      g.shape,
      representation,
      errorMode,
      yAxis,
      box,
      typo,
      { groupId: g.id, groupLabel: g.label, showExcluded, precomputedKde: g.kde, clipId: kdeClipId, style: g.style },
    );
    groupTopMap.set(g.id, topYMm);
    const rowMap = new Map<number, [number, number]>();
    for (let k = 0; k < pointCoords.length && k < g.activeRowIndices.length; k++) {
      rowMap.set(g.activeRowIndices[k]!, [pointCoords[k]!.x, pointCoords[k]!.y]);
    }
    pointCoordByColRow.push(rowMap);
  }

  // Paired before-after connecting lines connecting exact beeswarmed point coordinates (0.5 pt gray)
  if ((representation === 'before_after' || table.matchedRows) && groupData.length >= 2) {
    const fitLayer = getOrCreateLayer(doc, 'fit-curves');
    const maxRows = Math.max(...table.columns.map((c) => c.values.length));
    for (let r = 0; r < maxRows; r++) {
      const pts: Array<[number, number]> = [];
      for (let c = 0; c < table.columns.length; c++) {
        const v = getEffectiveCellValue(table, {
          columnId: table.columns[c].id,
          subcolumnIndex: 0,
          rowIndex: r,
        });
        if (typeof v === 'number' && Number.isFinite(v)) {
          const exactPt = pointCoordByColRow[c]?.get(r);
          pts.push(exactPt ?? [xCats[c].xMm, yAxis.toMm(v)]);
        }
      }
      if (pts.length >= 2) {
        fitLayer.nodes.push({
          kind: 'polyline',
          points: pts,
          fill: 'none',
          stroke: typo.mutedColor,
          strokeWidth: 0.5 * PT_TO_MM,
          strokeOpacity: 0.55,
          dataAttr: { role: 'paired-line', rowIndex: String(r) },
        });
      }
    }
  }

  // Collision-free significance brackets
  let extraTopMm = 0;
  if (autoBracketList.length > 0) {
    const bracketInputs: SignificanceBracketInput[] = [];
    for (const b of autoBracketList) {
      const x1 = groupXMap.get(b.groupAId);
      const x2 = groupXMap.get(b.groupBId);
      if (x1 === undefined || x2 === undefined || Math.abs(x1 - x2) < 1e-6) continue;
      const loX = Math.min(x1, x2);
      const hiX = Math.max(x1, x2);
      let topY = box.y + box.height;
      for (const [gid, gx] of groupXMap.entries()) {
        if (gx >= loX - 0.5 && gx <= hiX + 0.5) {
          topY = Math.min(topY, groupTopMap.get(gid) ?? box.y + box.height);
        }
      }
      bracketInputs.push({
        id: b.id,
        x1Mm: x1,
        x2Mm: x2,
        dataTopYMm: topY,
        pValue: b.pValue,
        label: b.label,
        labelStyle: b.labelStyle,
        overrideYMm: b.overrideYMm,
        overrideLabelOffsetXMm: b.overrideLabelOffsetXMm,
        tipLengthMm: b.tipLengthMm,
      });
    }
    const placed = layoutSignificanceBrackets(bracketInputs, { minTopYMm: box.y + 1.2 });
    extraTopMm = renderSignificanceBracketsToScene(doc, placed, typo);
  }

  const shiftedBox: PlotBoxMm = extraTopMm > 0 ? { ...box, y: box.y + extraTopMm } : box;
  if (spec?.legend?.visible && groupData.length > 1) {
    renderLegendToScene(doc, colLegendItems, shiftedBox, typo, {
      position: mapLegendPosition(spec.legend.position),
      overrideXMm: spec.legend.offsetMm?.x,
      overrideYMm: spec.legend.offsetMm?.y,
      frame: spec.legend.frame ?? false,
      maxWidthMm: legendOutsideRight ? Math.max(12, marginRight - 3.0) : undefined,
    });
    if (representation.startsWith('bar')) {
      applyLegendFillPatterns(doc, groupData.map((g) => g.style?.fillPattern));
    }
  }

  renderPlotAnnotations(doc, spec?.annotations, null, shiftAxisMapperY(yAxis, extraTopMm), typo);
  return doc;
}

// ---------------------------------------------------------------------------
// 3. Grouped 2-Way Plot (DEFAULT = `points_mean_sd`)
// ---------------------------------------------------------------------------

export interface GroupedPlotRenderInput {
  table: GroupedTable;
  spec?: Partial<PlotSpec>;
  analyses?: readonly AnalysisResult[];
  typography?: Partial<TypographySpec>;
}

export function buildGroupedPlotScene(input: GroupedPlotRenderInput): SceneDocument {
  const spec = input.spec;
  const table = input.table;
  const widthMm = spec?.widthMm ?? 96;
  const heightMm = spec?.heightMm ?? 68;
  const typo: TypographySpec = { ...typographyFromPlotSpec(spec), ...input.typography };
  const palette = resolvePaletteColors(spec?.palette, spec?.customColors, spec?.cvdSimulation);
  const representation: ColumnRepresentation = spec?.representation ?? DEFAULT_COLUMN_REPRESENTATION;
  const errorMode: ErrorBarStyle = spec?.errorBar ?? 'sd';
  const showExcluded = spec?.showExcludedPoints !== false;

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: typo.backgroundColor,
    defaultFontFamily: typo.fontFamily,
    metadata: {
      title: spec?.title ?? table.name,
      journalPreset: spec?.journalPreset,
      paletteId: spec?.palette ?? 'okabe_ito',
    },
  });

  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: widthMm,
    height: heightMm,
    fill: typo.backgroundColor,
  });

  const nRows = table.rowLabels.length;
  const nCols = Math.max(1, table.groups.length);
  const yAxisSpec = toSceneAxisSpec(spec?.yAxis, table.yTitle ? (table.yUnits ? `${table.yTitle} (${table.yUnits})` : table.yTitle) : 'Value');
  const isLogY = isLogScale(yAxisSpec.scale);
  const effError = resolveEffectiveErrorMode(representation, errorMode);
  const needsKde = representation === 'violin_points' || representation === 'raincloud';

  // Extract values (and pre-summarized intervals + KDEs) for each (rowIdx, groupIdx) cell
  const cellValues: number[][][] = [];
  const cellExcluded: number[][][] = [];
  const cellPreSummarized: Array<Array<ResolvedInterval | null>> = [];
  const cellKdes: Array<Array<Array<{ y: number; density: number }> | undefined>> = [];
  const allVals: number[] = [];
  const pushY = (v: number) => {
    if (!Number.isFinite(v)) return;
    if (isLogY && v <= 0) return;
    allVals.push(v);
  };

  for (let r = 0; r < nRows; r++) {
    cellValues[r] = [];
    cellExcluded[r] = [];
    cellPreSummarized[r] = [];
    cellKdes[r] = [];
    for (let g = 0; g < table.groups.length; g++) {
      const grp = table.groups[g];
      const vals: number[] = [];
      const ex: number[] = [];
      let preSum: ResolvedInterval | null = null;

      if (table.subcolumnFormat === 'replicates') {
        for (let sc = 0; sc < grp.subcolumns.length; sc++) {
          const raw = grp.subcolumns[sc]?.[r];
          if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
          if (isCellExcluded(table, { columnId: grp.id, subcolumnIndex: sc, rowIndex: r })) {
            ex.push(raw);
          } else {
            vals.push(raw);
          }
        }
      } else {
        preSum = resolvePreSummarizedInterval(table, grp.id, grp.subcolumns.length, r, effError);
        if (preSum) {
          vals.push(preSum.center);
        }
      }
      cellValues[r][g] = vals;
      cellExcluded[r][g] = ex;
      cellPreSummarized[r][g] = preSum;
      for (const v of vals) pushY(v);
      if (showExcluded) {
        for (const v of ex) pushY(v);
      }
      if (preSum) {
        pushY(preSum.center);
        if (preSum.hasBar) {
          if (representation === 'bar_only' && !preSum.isAsymmetric) {
            pushY(preSum.center < 0 ? preSum.low : preSum.high);
          } else {
            pushY(preSum.low);
            pushY(preSum.high);
          }
        }
      } else if (vals.length > 0) {
        const s = summarizeValues(vals);
        const interval = resolveDistributionInterval(s, representation, effError);
        pushY(interval.center);
        if (interval.hasBar) {
          if (representation === 'bar_only' && !interval.isAsymmetric) {
            pushY(interval.center < 0 ? interval.low : interval.high);
          } else {
            pushY(interval.low);
            pushY(interval.high);
          }
        }
      }
      const kde = needsKde && !preSum && vals.length >= 2 ? computeGaussianKde(vals, 44) : undefined;
      cellKdes[r][g] = kde;
      if (kde && kde.length >= 2) {
        pushY(kde[0]!.y);
        pushY(kde[kde.length - 1]!.y);
      }
    }
  }

  const valExtent = arrayMinMax(allVals);
  const rawMin = allVals.length > 0 ? valExtent.min : (isLogY ? 1 : 0);
  const rawMax = allVals.length > 0 ? valExtent.max : 10;
  const span = Number.isFinite(rawMax - rawMin) ? Math.max(1e-6, rawMax - rawMin) : 1;

  const autoBracketList = collectAutoBracketsFromAnalyses(
    input.analyses,
    spec?.brackets,
    spec?.autoBrackets !== false,
    spec?.defaultBracketLabelMode ?? 'exact_p',
  );

  const groupStyles = table.groups.map((grp) => spec?.seriesStyles?.find((s) => s.seriesId === grp.id));
  const groupColors = table.groups.map((grp, gi) =>
    applyCvdHex(groupStyles[gi]?.color ?? grp.color ?? palette[gi % palette.length], spec?.cvdSimulation),
  );
  const groupShapes = table.groups.map(
    (_, gi) => groupStyles[gi]?.symbol ?? MARKER_SHAPES[gi % MARKER_SHAPES.length],
  );
  const groupedLegendItems: LegendItem[] = table.groups.map((g, gi) => ({
    label: groupStyles[gi]?.label ?? g.name,
    color: groupColors[gi],
    swatch: representation.startsWith('bar') ? 'square' : 'circle',
    markerShape: groupShapes[gi],
  }));

  const legendOutsideRight =
    spec?.legend?.visible !== false &&
    spec?.legend?.position === 'outside_right' &&
    groupedLegendItems.length > 0;
  const includeZero =
    !isLogY &&
    (representation === 'bar_points_sd' ||
      representation === 'bar_points_sem' ||
      representation === 'bar_only');

  const titleLayout = computeTitleLayout(spec?.title, widthMm, typo);
  const baseMarginLeft = yAxisSpec.label ? 15.5 : 11.5;
  const estLegW = legendOutsideRight
    ? estimateLegendMetricsMm(groupedLegendItems, typo.legendSizePt).widthMm
    : 0;
  const minPlotW = Math.min(24, widthMm * 0.4);
  const maxMarginRight = Math.max(14, widthMm - baseMarginLeft - minPlotW);
  const marginRight = legendOutsideRight
    ? Math.min(maxMarginRight, Math.max(18, estLegW + 4.0))
    : 5.0;

  const approxPlotW = Math.max(20, widthMm - baseMarginLeft - marginRight);
  const catLayout = computeCategoryXLabelLayout(
    table.rowLabels,
    approxPlotW,
    typo.tickLabelSizePt,
    heightMm,
  );
  const marginLeft = Math.min(widthMm * 0.36, baseMarginLeft + catLayout.extraLeftMm);
  const marginTop = titleLayout.marginTopMm;
  const marginBottom = ((spec?.xAxis?.title || table.rowFactorName) ? 14.5 : 10.5) + catLayout.extraBottomMm;

  const box: PlotBoxMm = {
    x: marginLeft,
    y: marginTop,
    width: Math.max(20, widthMm - marginLeft - marginRight),
    height: Math.max(18, heightMm - marginTop - marginBottom),
  };

  const rowSlotW = box.width / Math.max(1, nRows);
  const xCats = table.rowLabels.map((label, r) => ({
    label,
    xMm: box.x + (r + 0.5) * rowSlotW,
  }));
  const subSlotW = (rowSlotW * 0.78) / nCols;

  // Build cell X coordinate registry up front to size significance bracket headroom
  const cellXMap = new Map<string, number>();
  const rowKeys = distinctRowLabels(table.rowLabels);
  const rowLabelSet = new Set(rowKeys);
  const rowCenterMap = new Map<string, number>();
  for (let r = 0; r < nRows; r++) {
    const rowLabel = rowKeys[r]!;
    rowCenterMap.set(rowLabel, xCats[r]!.xMm);
    const clusterLeft = xCats[r]!.xMm - (subSlotW * nCols) / 2;
    for (let g = 0; g < table.groups.length; g++) {
      const grp = table.groups[g]!;
      const cx = clusterLeft + (g + 0.5) * subSlotW;
      cellXMap.set(`${rowLabel}::${grp.id}`, cx);
      cellXMap.set(`${rowLabel}::${grp.name}`, cx);
    }
  }
  const resolveGroupedX = (endpointId: string, sliceLabel?: string): number | undefined => {
    if (sliceLabel !== undefined) {
      if (rowLabelSet.has(sliceLabel)) {
        const hit = cellXMap.get(`${sliceLabel}::${endpointId}`);
        if (hit !== undefined) return hit;
      }
      const byColSlice = cellXMap.get(`${endpointId}::${sliceLabel}`);
      if (byColSlice !== undefined) return byColSlice;
    }
    const direct = cellXMap.get(endpointId);
    if (direct !== undefined) return direct;
    const byRow = rowCenterMap.get(endpointId);
    if (byRow !== undefined) return byRow;
    if (table.rowLabels.length > 0) {
      const firstRowHit = cellXMap.get(`${rowKeys[0]}::${endpointId}`);
      if (firstRowHit !== undefined) return firstRowHit;
    }
    return undefined;
  };

  const bracketSpans = autoBracketList
    .map((b) => {
      const x1 = resolveGroupedX(b.groupAId, b.sliceLabel);
      const x2 = resolveGroupedX(b.groupBId, b.sliceLabel);
      return x1 !== undefined && x2 !== undefined ? { left: Math.min(x1, x2), right: Math.max(x1, x2) } : null;
    })
    .filter((s): s is { left: number; right: number } => s !== null);
  const bracketTiers = estimateBracketTierCount(bracketSpans);
  const neededHeadroomMm =
    bracketTiers > 0
      ? 2.4 + Math.max(0, bracketTiers - 1) * 4.2 + typo.annotationSizePt * PT_TO_MM + 1.4
      : 0;
  const headroomFrac =
    bracketTiers > 0
      ? Math.min(0.56, Math.max(0.22, neededHeadroomMm / Math.max(14, box.height)))
      : 0.14;
  const extraAboveMax =
    bracketTiers > 0
      ? span * (headroomFrac / Math.max(0.35, 1 - headroomFrac))
      : span * 0.16;

  const isReversedY = Boolean(yAxisSpec.reverse);
  let yMinIn: number;
  let yMaxIn: number;
  if (isLogY) {
    yMinIn = rawMin;
    if (bracketTiers > 0 && !isReversedY && rawMax > rawMin && rawMin > 0) {
      const ratio = Math.max(10, rawMax / rawMin);
      yMaxIn = rawMax * Math.pow(ratio, headroomFrac / Math.max(0.35, 1 - headroomFrac));
    } else if (bracketTiers > 0 && isReversedY && rawMax > rawMin && rawMin > 0) {
      const ratio = Math.max(10, rawMax / rawMin);
      yMinIn = rawMin / Math.pow(ratio, headroomFrac / Math.max(0.35, 1 - headroomFrac));
      yMaxIn = rawMax;
    } else {
      yMaxIn = rawMax;
    }
  } else if (isReversedY) {
    yMinIn = rawMin - extraAboveMax;
    yMaxIn = rawMax + (includeZero ? 0 : span * 0.05);
  } else {
    yMinIn =
      rawMin >= 0
        ? Math.max(0, rawMin - (includeZero ? 0 : span * 0.05))
        : rawMin - (includeZero ? 0 : span * 0.05);
    yMaxIn = rawMax + extraAboveMax;
  }

  const yAxis = createAxisMapper(
    yMinIn,
    yMaxIn,
    box.y + box.height,
    box.y,
    { includeZero, ...yAxisSpec },
    5,
  );
  doc.metadata = {
    ...doc.metadata,
    plotBoxMm: box,
    yDomain: { min: yAxis.domainMin, max: yAxis.domainMax, scale: yAxis.scale, reverse: yAxisSpec.reverse },
  };

  renderAxesToScene(
    doc,
    box,
    null,
    yAxis,
    toSceneAxisSpec(spec?.xAxis, table.rowFactorName),
    yAxisSpec,
    typo,
    {
      xCategories: xCats,
      rotateXLabelsDeg: catLayout.rotateDeg,
      xTickFontSizePt: catLayout.tickFontSizePt,
    },
  );
  renderTitle(doc, spec?.title, box, typo);
  renderReferenceLines(doc, spec?.referenceLines, box, null, yAxis, typo);

  const kdeClipId = needsKde ? registerPlotClip(doc, 'grouped-kde-clip', box) : undefined;
  const renderedCells: Array<{ xMm: number; topYMm: number }> = [];
  for (let r = 0; r < nRows; r++) {
    const clusterLeft = xCats[r].xMm - (subSlotW * nCols) / 2;
    for (let g = 0; g < table.groups.length; g++) {
      const grp = table.groups[g];
      const cx = clusterLeft + (g + 0.5) * subSlotW;
      const { topYMm } = renderDistributionGroup(
        doc,
        cx,
        subSlotW,
        cellValues[r][g],
        cellExcluded[r][g],
        groupColors[g],
        groupShapes[g],
        representation,
        errorMode,
        yAxis,
        box,
        typo,
        {
          groupId: `${table.rowLabels[r]}::${grp.id}`,
          groupLabel: `${table.rowLabels[r]}, ${grp.name}`,
          showExcluded,
          preSummarized: cellPreSummarized[r][g],
          precomputedKde: cellKdes[r][g],
          clipId: kdeClipId,
          style: groupStyles[g],
        },
      );
      renderedCells.push({ xMm: cx, topYMm });
    }
  }

  // Collision-free significance brackets for grouped plots (2-way ANOVA / REML post-hoc & explicit overrides)
  let extraTopMm = 0;
  if (autoBracketList.length > 0) {
    const bracketInputs: SignificanceBracketInput[] = [];
    for (const b of autoBracketList) {
      const x1 = resolveGroupedX(b.groupAId, b.sliceLabel);
      const x2 = resolveGroupedX(b.groupBId, b.sliceLabel);
      if (x1 === undefined || x2 === undefined || Math.abs(x2 - x1) < 1e-6) continue;
      const loX = Math.min(x1, x2);
      const hiX = Math.max(x1, x2);
      let topY = box.y + box.height;
      for (const cell of renderedCells) {
        if (cell.xMm >= loX - subSlotW * 0.5 && cell.xMm <= hiX + subSlotW * 0.5) {
          topY = Math.min(topY, cell.topYMm);
        }
      }
      bracketInputs.push({
        id: b.id,
        x1Mm: x1,
        x2Mm: x2,
        dataTopYMm: topY,
        pValue: b.pValue,
        label: b.label,
        labelStyle: b.labelStyle,
        overrideYMm: b.overrideYMm,
        overrideLabelOffsetXMm: b.overrideLabelOffsetXMm,
        tipLengthMm: b.tipLengthMm,
      });
    }
    if (bracketInputs.length > 0) {
      const placed = layoutSignificanceBrackets(bracketInputs, { minTopYMm: box.y + 1.2 });
      extraTopMm = renderSignificanceBracketsToScene(doc, placed, typo);
    }
  }

  const shiftedBox: PlotBoxMm = extraTopMm > 0 ? { ...box, y: box.y + extraTopMm } : box;
  if (spec?.legend?.visible !== false && groupedLegendItems.length > 0) {
    renderLegendToScene(doc, groupedLegendItems, shiftedBox, typo, {
      position: mapLegendPosition(spec?.legend?.position),
      overrideXMm: spec?.legend?.offsetMm?.x,
      overrideYMm: spec?.legend?.offsetMm?.y,
      frame: spec?.legend?.frame ?? false,
      maxWidthMm: legendOutsideRight ? Math.max(12, marginRight - 3.0) : undefined,
    });
    if (representation.startsWith('bar')) {
      applyLegendFillPatterns(doc, groupStyles.map((st) => st?.fillPattern));
    }
  }

  renderPlotAnnotations(doc, spec?.annotations, null, shiftAxisMapperY(yAxis, extraTopMm), typo);
  return doc;
}

// ---------------------------------------------------------------------------
// 4. ROC Diagnostic Curve Plot
// ---------------------------------------------------------------------------

export interface RocPlotRenderInput {
  result: RocAnalysisResult;
  spec?: Partial<PlotSpec>;
  typography?: Partial<TypographySpec>;
}

export function buildRocPlotScene(input: RocPlotRenderInput): SceneDocument {
  const spec = input.spec;
  const widthMm = spec?.widthMm ?? 85;
  const heightMm = spec?.heightMm ?? 75;
  const typo: TypographySpec = { ...typographyFromPlotSpec(spec), ...input.typography };
  const palette = resolvePaletteColors(spec?.palette, spec?.customColors, spec?.cvdSimulation);

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: typo.backgroundColor,
    defaultFontFamily: typo.fontFamily,
    metadata: { title: spec?.title ?? 'ROC Diagnostic Curve' },
  });

  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: widthMm,
    height: heightMm,
    fill: typo.backgroundColor,
  });

  const titleLayout = computeTitleLayout(spec?.title, widthMm, typo);
  const marginLeft = 15.5;
  const marginRight = 5.0;
  const marginTop = titleLayout.marginTopMm;
  const marginBottom = 14.0;
  const plotSide = Math.max(24, Math.min(widthMm - marginLeft - marginRight, heightMm - marginTop - marginBottom));
  const box: PlotBoxMm = {
    x: marginLeft + Math.max(0, (widthMm - marginLeft - marginRight - plotSide) / 2),
    y: marginTop,
    width: plotSide,
    height: plotSide,
  };

  const xAxis = createAxisMapper(0, 1, box.x, box.x + box.width, {
    min: 0,
    max: 1,
    explicitTicks: [0, 0.2, 0.4, 0.6, 0.8, 1.0],
    ...toSceneAxisSpec(spec?.xAxis, '1 − Specificity (FPR)'),
  });
  const yAxis = createAxisMapper(0, 1, box.y + box.height, box.y, {
    min: 0,
    max: 1,
    explicitTicks: [0, 0.2, 0.4, 0.6, 0.8, 1.0],
    ...toSceneAxisSpec(spec?.yAxis, 'Sensitivity (TPR)'),
  });
  doc.metadata = {
    ...doc.metadata,
    plotBoxMm: box,
    xDomain: { min: xAxis.domainMin, max: xAxis.domainMax, scale: xAxis.scale },
    yDomain: { min: yAxis.domainMin, max: yAxis.domainMax, scale: yAxis.scale },
  };

  renderAxesToScene(
    doc,
    box,
    xAxis,
    yAxis,
    { label: spec?.xAxis?.title || '1 − Specificity (FPR)', showGrid: spec?.xAxis?.showGrid },
    { label: spec?.yAxis?.title || 'Sensitivity (TPR)', showGrid: spec?.yAxis?.showGrid },
    typo,
  );
  renderTitle(doc, spec?.title, box, typo);

  const gridLayer = getOrCreateLayer(doc, 'grid');
  const curveLayer = getOrCreateLayer(doc, 'fit-curves');
  const pointsLayer = getOrCreateLayer(doc, 'data-points');
  const annLayer = getOrCreateLayer(doc, 'annotations');

  // Diagonal identity / chance reference line
  gridLayer.nodes.push({
    kind: 'line',
    id: 'roc-chance-line',
    x1: box.x,
    y1: box.y + box.height,
    x2: box.x + box.width,
    y2: box.y,
    stroke: typo.mutedColor,
    strokeWidth: 0.22,
    strokeDasharray: [1.2, 1.0],
  });

  const legendItems: LegendItem[] = [];
  for (let i = 0; i < input.result.curves.length; i++) {
    const curve = input.result.curves[i];
    const color = palette[i % palette.length];
    const sortedPts = [...curve.points].sort((a, b) => a.fpr - b.fpr || a.sensitivity - b.sensitivity);
    const polyPts: Array<[number, number]> = sortedPts.map((p) => [xAxis.toMm(p.fpr), yAxis.toMm(p.sensitivity)]);
    if (polyPts.length >= 2) {
      curveLayer.nodes.push({
        kind: 'polyline',
        id: `roc-curve-${curve.id}`,
        points: polyPts,
        fill: 'none',
        stroke: color,
        strokeWidth: typo.dataLineWidthMm,
        strokeLinejoin: 'round',
        dataAttr: { role: 'roc-curve', curveId: curve.id },
      });
    }

    // Optimal Youden J cutoff point
    const opt = curve.optimalCutoff;
    if (opt && Number.isFinite(opt.sensitivity) && Number.isFinite(opt.specificity)) {
      const ox = xAxis.toMm(1 - opt.specificity);
      const oy = yAxis.toMm(opt.sensitivity);
      pointsLayer.nodes.push({
        kind: 'circle',
        cx: ox,
        cy: oy,
        r: 2.2 * PT_TO_MM,
        fill: '#FFFFFF',
        stroke: color,
        strokeWidth: 0.85 * PT_TO_MM,
        dataAttr: { role: 'roc-youden-cutoff', curveId: curve.id },
      });
    }

    // Wrap long AUC / CI onto 2 crisp lines so ROC legends never overflow narrow panels
    const rocCiPct = fmtCiPct(input.result.alpha);
    const aucLine =
      box.width < 42
        ? `AUC = ${curve.auc.toFixed(3)} (CI ${curve.ciLower.toFixed(2)}–${curve.ciUpper.toFixed(2)})`
        : `AUC = ${curve.auc.toFixed(3)} (${rocCiPct}% CI ${curve.ciLower.toFixed(2)}–${curve.ciUpper.toFixed(2)})`;
    legendItems.push({
      label: `${curve.name}\n${aucLine}`,
      color,
      swatch: 'line',
    });
  }

  // Default ROC legend to bottom_right (even if a legacy PlotSpec carried generic top_right)
  const rocLegPos =
    !spec?.legend?.position || spec.legend.position === 'top_right'
      ? 'bottom-right'
      : mapLegendPosition(spec.legend.position);

  const rocLegendMaxW = Math.max(18, box.width - 2.0);
  let delongBottomOffsetMm = 0;
  if (input.result.comparison) {
    const delongFontPt = Math.max(6.0, typo.annotationSizePt - 0.5);
    delongBottomOffsetMm = delongFontPt * PT_TO_MM * 1.6 + 2.2;
    annLayer.nodes.push({
      kind: 'text',
      x: box.x + box.width - 1.5,
      y: box.y + box.height - 1.8,
      text: `DeLong ΔAUC = ${input.result.comparison.aucDiff.toFixed(3)}, ${formatExactPValue(input.result.comparison.pValue)}`,
      fontFamily: typo.fontFamily,
      fontSizePt: delongFontPt,
      fill: typo.inkColor,
      textAnchor: 'end',
      dataAttr: { role: 'roc-delong-callout' },
    });
  }

  if (spec?.legend?.visible !== false && legendItems.length > 0) {
    const estMetrics = estimateLegendMetricsMm(legendItems, typo.legendSizePt, {
      maxWidthMm: rocLegendMaxW,
    });
    const autoOverrideY =
      spec?.legend?.offsetMm?.y !== undefined
        ? spec.legend.offsetMm.y
        : rocLegPos === 'bottom-right' && delongBottomOffsetMm > 0
          ? Math.max(box.y + 1.2, box.y + box.height - estMetrics.heightMm - delongBottomOffsetMm - 1.0)
          : undefined;
    renderLegendToScene(doc, legendItems, box, typo, {
      position: rocLegPos,
      overrideXMm: spec?.legend?.offsetMm?.x,
      overrideYMm: autoOverrideY,
      frame: spec?.legend?.frame ?? true,
      maxWidthMm: rocLegendMaxW,
    });
  }

  renderPlotAnnotations(doc, spec?.annotations, xAxis, yAxis, typo);
  return doc;
}

// ---------------------------------------------------------------------------
// 5. Correlation Heatmap Plot
// ---------------------------------------------------------------------------

export interface HeatmapPlotRenderInput {
  result: CorrelationAnalysisResult;
  spec?: Partial<PlotSpec>;
  showValues?: boolean;
  typography?: Partial<TypographySpec>;
}

export function buildHeatmapPlotScene(input: HeatmapPlotRenderInput): SceneDocument {
  const spec = input.spec;
  const res = input.result;
  const n = res.variableNames.length;
  const widthMm = spec?.widthMm ?? Math.max(89, 34 + n * 10);
  const heightMm = spec?.heightMm ?? Math.max(72, 26 + n * 10);
  const typo: TypographySpec = { ...typographyFromPlotSpec(spec), ...input.typography };

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: typo.backgroundColor,
    defaultFontFamily: typo.fontFamily,
    metadata: { title: spec?.title ?? 'Correlation Matrix' },
  });

  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: widthMm,
    height: heightMm,
    fill: typo.backgroundColor,
  });

  const maxNameW = Math.min(24, Math.max(12, ...res.variableNames.map((nm) => estimateTextWidthMm(nm, typo.tickLabelSizePt))));
  const marginLeft = maxNameW + 3.5;
  const marginRight = 16.0; // colorbar space
  const marginTop = spec?.title ? 9.0 : 5.0;
  const marginBottom = Math.min(22, maxNameW * 0.72 + 5.0);

  const gridSide = Math.max(18, Math.min(widthMm - marginLeft - marginRight, heightMm - marginTop - marginBottom));
  const box: PlotBoxMm = { x: marginLeft, y: marginTop, width: gridSide, height: gridSide };
  doc.metadata = { ...doc.metadata, plotBoxMm: box };
  renderTitle(doc, spec?.title, box, typo);

  const dataLayer = getOrCreateLayer(doc, 'data-points');
  const axesLayer = getOrCreateLayer(doc, 'axes');
  const legendLayer = getOrCreateLayer(doc, 'legend');

  const cellSize = n > 0 ? gridSide / n : gridSide;
  const showVals = input.showValues !== false && cellSize >= 5.5;

  for (let r = 0; r < n; r++) {
    // Row label
    axesLayer.nodes.push({
      kind: 'text',
      x: box.x - 1.4,
      y: box.y + (r + 0.5) * cellSize,
      text: res.variableNames[r],
      fontFamily: typo.fontFamily,
      fontSizePt: Math.min(typo.tickLabelSizePt, Math.max(5, cellSize * 0.65 / PT_TO_MM)),
      fill: typo.inkColor,
      textAnchor: 'end',
      dominantBaseline: 'central',
    });

    // Col label
    axesLayer.nodes.push({
      kind: 'text',
      x: box.x + (r + 0.5) * cellSize,
      y: box.y + box.height + 1.6,
      text: res.variableNames[r],
      fontFamily: typo.fontFamily,
      fontSizePt: Math.min(typo.tickLabelSizePt, Math.max(5, cellSize * 0.65 / PT_TO_MM)),
      fill: typo.inkColor,
      textAnchor: 'end',
      dominantBaseline: 'hanging',
      rotateDeg: -40,
    });

    for (let c = 0; c < n; c++) {
      const val = res.rMatrix[r]?.[c];
      const fill = typeof val === 'number' && Number.isFinite(val) ? sampleDivergingHex(val) : '#F4F4F5';
      const cx = box.x + c * cellSize;
      const cy = box.y + r * cellSize;

      dataLayer.nodes.push({
        kind: 'rect',
        x: cx,
        y: cy,
        width: cellSize,
        height: cellSize,
        fill,
        stroke: '#FFFFFF',
        strokeWidth: 0.2,
        dataAttr: { role: 'heatmap-cell', row: String(r), col: String(c) },
      });

      if (showVals && typeof val === 'number' && Number.isFinite(val)) {
        const pVal = res.qMatrix?.[r]?.[c] ?? res.pMatrix?.[r]?.[c];
        const star =
          r !== c && typeof pVal === 'number' && pVal < 0.001
            ? '***'
            : r !== c && typeof pVal === 'number' && pVal < 0.01
              ? '**'
              : r !== c && typeof pVal === 'number' && pVal < 0.05
                ? '*'
                : '';
        dataLayer.nodes.push({
          kind: 'text',
          x: cx + cellSize / 2,
          y: cy + cellSize / 2,
          text: `${val.toFixed(2).replace('-', '−')}${star}`,
          fontFamily: typo.fontFamily,
          fontSizePt: Math.max(4.5, Math.min(6.5, (cellSize * 0.34) / PT_TO_MM)),
          fill: isDarkHex(fill) ? '#FFFFFF' : typo.inkColor,
          textAnchor: 'middle',
          dominantBaseline: 'central',
        });
      }
    }
  }

  // Outer heatmap frame
  axesLayer.nodes.push({
    kind: 'rect',
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    fill: 'none',
    stroke: typo.inkColor,
    strokeWidth: typo.axisLineWidthMm,
    strokeLinecap: 'square',
  });

  // Continuous diverging colorbar legend (-1 to +1)
  const cbX = box.x + box.width + 3.0;
  const cbW = 3.2;
  const cbSteps = 24;
  const stepH = box.height / cbSteps;
  for (let i = 0; i < cbSteps; i++) {
    const v = 1 - (2 * i) / (cbSteps - 1);
    legendLayer.nodes.push({
      kind: 'rect',
      x: cbX,
      y: box.y + i * stepH,
      width: cbW,
      height: stepH + 0.05,
      fill: sampleDivergingHex(v),
      stroke: 'none',
    });
  }
  legendLayer.nodes.push(
    {
      kind: 'rect',
      x: cbX,
      y: box.y,
      width: cbW,
      height: box.height,
      fill: 'none',
      stroke: typo.inkColor,
      strokeWidth: 0.18,
    },
    { kind: 'text', x: cbX + cbW + 1.2, y: box.y, text: '+1', fontFamily: typo.fontFamily, fontSizePt: typo.tickLabelSizePt - 0.5, fill: typo.inkColor, dominantBaseline: 'hanging' },
    { kind: 'text', x: cbX + cbW + 1.2, y: box.y + box.height / 2, text: '0', fontFamily: typo.fontFamily, fontSizePt: typo.tickLabelSizePt - 0.5, fill: typo.inkColor, dominantBaseline: 'central' },
    { kind: 'text', x: cbX + cbW + 1.2, y: box.y + box.height, text: '−1', fontFamily: typo.fontFamily, fontSizePt: typo.tickLabelSizePt - 0.5, fill: typo.inkColor, dominantBaseline: 'auto' },
  );

  return doc;
}

// ---------------------------------------------------------------------------
// 6. PCA Biplot & Scree Plot
// ---------------------------------------------------------------------------

export interface PcaPlotRenderInput {
  result: PcaAnalysisResult;
  spec?: Partial<PlotSpec>;
  mode?: 'biplot' | 'scree';
  pcX?: number; // 0-based, default 0 (PC1)
  pcY?: number; // 0-based, default 1 (PC2)
  typography?: Partial<TypographySpec>;
}

export function buildPcaScreeScene(input: PcaPlotRenderInput): SceneDocument {
  const spec = input.spec;
  const res = input.result;
  const widthMm = spec?.widthMm ?? 89;
  const heightMm = spec?.heightMm ?? 65;
  const typo: TypographySpec = { ...typographyFromPlotSpec(spec), ...input.typography };
  const palette = resolvePaletteColors(spec?.palette, spec?.customColors, spec?.cvdSimulation);

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: typo.backgroundColor,
    defaultFontFamily: typo.fontFamily,
    metadata: { title: spec?.title ?? 'PCA Scree Plot' },
  });

  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: widthMm,
    height: heightMm,
    fill: typo.backgroundColor,
  });

  const k = Math.min(10, res.varianceExplained.length);
  const titleLayout = computeTitleLayout(spec?.title, widthMm, typo);
  const catLabels = Array.from({ length: k }, (_, i) => `PC${i + 1}`);
  const catLayout = computeCategoryXLabelLayout(catLabels, Math.max(20, widthMm - 21.0), typo.tickLabelSizePt, heightMm);
  const marginLeft = Math.min(widthMm * 0.34, 15.5 + catLayout.extraLeftMm);
  const marginTop = titleLayout.marginTopMm;
  const marginBottom = 14.0 + catLayout.extraBottomMm;
  const box: PlotBoxMm = {
    x: marginLeft,
    y: marginTop,
    width: Math.max(22, widthMm - marginLeft - 5.5),
    height: Math.max(18, heightMm - marginTop - marginBottom),
  };
  doc.metadata = { ...doc.metadata, plotBoxMm: box };

  const yAxis = createAxisMapper(0, 100, box.y + box.height, box.y, {
    min: 0,
    max: 100,
    explicitTicks: [0, 20, 40, 60, 80, 100],
  });

  const slotW = box.width / Math.max(1, k);
  const cats = catLabels.map((label, i) => ({
    label,
    xMm: box.x + (i + 0.5) * slotW,
  }));

  renderAxesToScene(
    doc,
    box,
    null,
    yAxis,
    { label: spec?.xAxis?.title || 'Principal Component' },
    { label: spec?.yAxis?.title || 'Variance Explained (%)' },
    typo,
    { xCategories: cats, rotateXLabelsDeg: catLayout.rotateDeg, xTickFontSizePt: catLayout.tickFontSizePt },
  );
  renderTitle(doc, spec?.title, box, typo);

  const barLayer = getOrCreateLayer(doc, 'bars');
  const barClipId = registerPlotClip(doc, 'bar-clip', box);
  const curveLayer = getOrCreateLayer(doc, 'fit-curves');
  const pointsLayer = getOrCreateLayer(doc, 'data-points');

  const barColor = palette[5] ?? palette[0];
  const lineColor = palette[6] ?? palette[1] ?? '#D55E00';
  const cumPts: Array<[number, number]> = [];
  const barW = Math.min(slotW * 0.58, 9.0);

  for (let i = 0; i < k; i++) {
    const pct = (res.varianceExplained[i] ?? 0) * (res.varianceExplained[i] <= 1.0001 ? 100 : 1);
    const cum = (res.cumulativeVariance[i] ?? pct) * (res.cumulativeVariance[i] <= 1.0001 ? 100 : 1);
    const yBar = yAxis.toMm(pct);
    const yZero = yAxis.toMm(0);
    barLayer.nodes.push(
      ...createBarNodes(
        { x: cats[i].xMm - barW / 2, y: yBar, width: barW, height: Math.max(0, yZero - yBar) },
        { color: barColor, borderColor: typo.inkColor, fillOpacity: 0.72, strokeWidth: 0.18 },
        { clip: { id: barClipId, box } },
      ),
    );
    const yCum = yAxis.toMm(cum);
    cumPts.push([cats[i].xMm, yCum]);
    pointsLayer.nodes.push({
      kind: 'circle',
      cx: cats[i].xMm,
      cy: yCum,
      r: typo.markerRadiusMm,
      fill: lineColor,
      stroke: '#FFFFFF',
      strokeWidth: 0.16,
    });
  }

  if (cumPts.length >= 2) {
    curveLayer.nodes.push({
      kind: 'polyline',
      points: cumPts,
      fill: 'none',
      stroke: lineColor,
      strokeWidth: typo.dataLineWidthMm * 0.85,
    });
  }

  return doc;
}

export function buildPcaBiplotScene(input: PcaPlotRenderInput): SceneDocument {
  if (input.mode === 'scree') return buildPcaScreeScene(input);

  const spec = input.spec;
  const res = input.result;
  const pcX = input.pcX ?? 0;
  const pcY = input.pcY ?? 1;
  const widthMm = spec?.widthMm ?? 92;
  const heightMm = spec?.heightMm ?? 70;
  const typo: TypographySpec = { ...typographyFromPlotSpec(spec), ...input.typography };
  const palette = resolvePaletteColors(spec?.palette, spec?.customColors, spec?.cvdSimulation);

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: typo.backgroundColor,
    defaultFontFamily: typo.fontFamily,
    metadata: { title: spec?.title ?? 'PCA Biplot' },
  });

  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: widthMm,
    height: heightMm,
    fill: typo.backgroundColor,
  });

  const sxVals = res.scores.map((row) => row[pcX] ?? 0).filter(Number.isFinite);
  const syVals = res.scores.map((row) => row[pcY] ?? 0).filter(Number.isFinite);
  const maxAbsX = Math.max(1e-6, arrayMinMax(sxVals.map(Math.abs)).max) * 1.15;
  const maxAbsY = Math.max(1e-6, arrayMinMax(syVals.map(Math.abs)).max) * 1.15;

  // Build group registry up front so outside_right legend margin can be sized dynamically
  const groupIdxMap = new Map<string, number>();
  for (let i = 0; i < res.scores.length; i++) {
    const grp = res.sampleGroups?.[i] ?? 'Samples';
    if (!groupIdxMap.has(grp)) groupIdxMap.set(grp, groupIdxMap.size);
  }
  const pcaLegendItems: LegendItem[] = [...groupIdxMap.entries()].map(([label, gi]) => ({
    label,
    color: palette[gi % palette.length],
    swatch: 'circle',
    markerShape: MARKER_SHAPES[gi % MARKER_SHAPES.length],
  }));

  const titleLayout = computeTitleLayout(spec?.title, widthMm, typo);
  const legendVisible = spec?.legend?.visible !== false && groupIdxMap.size > 1;
  const legendOutsideRight = legendVisible && spec?.legend?.position === 'outside_right';
  const marginLeft = 15.5;
  const estLegW = legendOutsideRight
    ? estimateLegendMetricsMm(pcaLegendItems, typo.legendSizePt).widthMm
    : 0;
  const minPlotW = Math.min(22, widthMm * 0.42);
  const maxMarginRight = Math.max(14, widthMm - marginLeft - minPlotW);
  const marginRight = legendOutsideRight
    ? Math.min(maxMarginRight, Math.max(18, estLegW + 4.0))
    : 5.5;
  const marginTop = titleLayout.marginTopMm;
  const marginBottom = 14.0;

  const box: PlotBoxMm = {
    x: marginLeft,
    y: marginTop,
    width: Math.max(20, widthMm - marginLeft - marginRight),
    height: Math.max(18, heightMm - marginTop - marginBottom),
  };

  const varX = (res.varianceExplained[pcX] ?? 0) * ((res.varianceExplained[pcX] ?? 0) <= 1.0001 ? 100 : 1);
  const varY = (res.varianceExplained[pcY] ?? 0) * ((res.varianceExplained[pcY] ?? 0) <= 1.0001 ? 100 : 1);

  const xAxis = createAxisMapper(-maxAbsX, maxAbsX, box.x, box.x + box.width, toSceneAxisSpec(spec?.xAxis), 5);
  const yAxis = createAxisMapper(-maxAbsY, maxAbsY, box.y + box.height, box.y, toSceneAxisSpec(spec?.yAxis), 5);
  doc.metadata = {
    ...doc.metadata,
    plotBoxMm: box,
    xDomain: { min: xAxis.domainMin, max: xAxis.domainMax, scale: xAxis.scale },
    yDomain: { min: yAxis.domainMin, max: yAxis.domainMax, scale: yAxis.scale },
  };

  renderAxesToScene(
    doc,
    box,
    xAxis,
    yAxis,
    { label: spec?.xAxis?.title || `PC${pcX + 1} (${varX.toFixed(1)}%)` },
    { label: spec?.yAxis?.title || `PC${pcY + 1} (${varY.toFixed(1)}%)` },
    typo,
  );
  renderTitle(doc, spec?.title, box, typo);

  const gridLayer = getOrCreateLayer(doc, 'grid');
  const curveLayer = getOrCreateLayer(doc, 'fit-curves');
  const pointsLayer = getOrCreateLayer(doc, 'data-points');
  const annLayer = getOrCreateLayer(doc, 'annotations');
  const clipId = registerPlotClip(doc, 'pca-plot-clip', box);

  // Zero crosshair lines (strictly within plot box and clipped!)
  const ox = xAxis.toMm(0);
  const oy = yAxis.toMm(0);
  if (ox >= box.x - 0.1 && ox <= box.x + box.width + 0.1) {
    gridLayer.nodes.push({
      kind: 'line',
      x1: ox,
      y1: box.y,
      x2: ox,
      y2: box.y + box.height,
      stroke: typo.gridColor,
      strokeWidth: 0.2,
      strokeDasharray: [1.0, 1.0],
      clipId,
    });
  }
  if (oy >= box.y - 0.1 && oy <= box.y + box.height + 0.1) {
    gridLayer.nodes.push({
      kind: 'line',
      x1: box.x,
      y1: oy,
      x2: box.x + box.width,
      y2: oy,
      stroke: typo.gridColor,
      strokeWidth: 0.2,
      strokeDasharray: [1.0, 1.0],
      clipId,
    });
  }

  // Sample score points grouped by sampleGroups
  const scorePts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < res.scores.length; i++) {
    const grp = res.sampleGroups?.[i] ?? 'Samples';
    const gi = groupIdxMap.get(grp) ?? 0;
    const color = palette[gi % palette.length];
    const shape = MARKER_SHAPES[gi % MARKER_SHAPES.length];
    const px = xAxis.toMm(res.scores[i][pcX] ?? 0);
    const py = yAxis.toMm(res.scores[i][pcY] ?? 0);
    scorePts.push({ x: px, y: py });
    pointsLayer.nodes.push(
      createMarkerNode(shape, px, py, typo.markerRadiusMm * 1.1, {
        fill: color,
        fillOpacity: 0.85,
        stroke: '#FFFFFF',
        strokeWidth: 0.16,
        clipId,
        dataAttr: { role: 'pca-score', sample: res.sampleLabels[i] ?? String(i), group: grp },
      }),
    );
  }

  // Variable loading vectors scaled isotropically in mm space to preserve exact geometric angles & relative lengths!
  const maxLoadNorm = Math.max(
    1e-6,
    ...res.loadings.map((l) => Math.hypot(l[pcX] ?? 0, l[pcY] ?? 0)),
  );
  const availRadiusMm = Math.min(box.width, box.height) * 0.36;
  const isoMmScale = availRadiusMm / maxLoadNorm;
  const xDir = xAxis.rangeEndMm >= xAxis.rangeStartMm ? 1 : -1;
  const yDir = yAxis.rangeEndMm <= yAxis.rangeStartMm ? -1 : 1;

  const loadingTips: Array<{ tx: number; ty: number; name: string }> = [];
  for (let v = 0; v < res.loadings.length; v++) {
    const rawLx = res.loadings[v][pcX] ?? 0;
    const rawLy = res.loadings[v][pcY] ?? 0;
    const tx = ox + xDir * rawLx * isoMmScale;
    const ty = oy + yDir * rawLy * isoMmScale;
    loadingTips.push({ tx, ty, name: res.variableNames[v] ?? `V${v + 1}` });
    curveLayer.nodes.push({
      kind: 'line',
      x1: ox,
      y1: oy,
      x2: tx,
      y2: ty,
      stroke: '#B91C1C',
      strokeWidth: 0.28,
      strokeOpacity: 0.8,
      clipId,
      dataAttr: { role: 'pca-loading', variable: res.variableNames[v] ?? String(v) },
    });
  }

  // Auto-select least-crowded legend corner (or preserve explicit outside_right / offsetMm)
  let chosenLegPos = mapLegendPosition(spec?.legend?.position);
  let legendObstacle: { x1: number; y1: number; x2: number; y2: number } | null = null;
  if (legendVisible) {
    const legMaxW = legendOutsideRight
      ? Math.max(12, marginRight - 3.0)
      : Math.max(16, Math.min(doc.widthMm - 2.0, box.width - 2.0));
    const lm = estimateLegendMetricsMm(pcaLegendItems, typo.legendSizePt, { maxWidthMm: legMaxW });
    const hasExplicitOffset =
      spec?.legend?.offsetMm?.x !== undefined || spec?.legend?.offsetMm?.y !== undefined;

    if (
      !legendOutsideRight &&
      chosenLegPos !== 'right' &&
      chosenLegPos !== 'top' &&
      !hasExplicitOffset
    ) {
      const cornerRect = (
        pos: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left',
      ): { x1: number; y1: number; x2: number; y2: number } => {
        const rx =
          pos === 'top-left' || pos === 'bottom-left'
            ? box.x + 1.5
            : Math.max(box.x + 1.0, box.x + box.width - lm.widthMm - 1.5);
        const ry =
          pos === 'top-left' || pos === 'top-right'
            ? box.y + 1.5
            : Math.max(box.y + 1.0, box.y + box.height - lm.heightMm - 1.5);
        return { x1: rx, y1: ry, x2: rx + lm.widthMm, y2: ry + lm.heightMm };
      };
      const scoreCorner = (rect: { x1: number; y1: number; x2: number; y2: number }): number => {
        const pad = 1.6;
        let hits = 0;
        for (const p of scorePts) {
          if (p.x >= rect.x1 - pad && p.x <= rect.x2 + pad && p.y >= rect.y1 - pad && p.y <= rect.y2 + pad) {
            hits += 2;
          }
        }
        for (const lt of loadingTips) {
          if (lt.tx >= rect.x1 - pad && lt.tx <= rect.x2 + pad && lt.ty >= rect.y1 - pad && lt.ty <= rect.y2 + pad) {
            hits += 3;
          }
        }
        return hits;
      };
      const candidates: Array<'top-right' | 'top-left' | 'bottom-right' | 'bottom-left'> = [
        chosenLegPos,
        ...(['top-right', 'top-left', 'bottom-right', 'bottom-left'] as const).filter(
          (c) => c !== chosenLegPos,
        ),
      ];
      let bestPos = chosenLegPos;
      let bestScore = Infinity;
      let bestRect = cornerRect(chosenLegPos);
      for (const cand of candidates) {
        const r = cornerRect(cand);
        const sc = scoreCorner(r);
        if (sc < bestScore) {
          bestScore = sc;
          bestPos = cand;
          bestRect = r;
        }
      }
      chosenLegPos = bestPos;
      legendObstacle = bestRect;
    }

    renderLegendToScene(doc, pcaLegendItems, box, typo, {
      position: chosenLegPos,
      overrideXMm: spec?.legend?.offsetMm?.x,
      overrideYMm: spec?.legend?.offsetMm?.y,
      frame: spec?.legend?.frame ?? false,
      maxWidthMm: legMaxW,
    });
  }

  // Greedy label-repulsion pass for PCA loading labels so they never overlap each other or the legend
  const loadFontPt = Math.max(6.0, typo.annotationSizePt - 0.8);
  const loadTextH = loadFontPt * PT_TO_MM * 1.15;
  interface RectBox {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }
  const overlapArea = (a: RectBox, b: RectBox, pad = 0.6): number => {
    const ox2 = Math.min(a.x2 + pad, b.x2 + pad) - Math.max(a.x1 - pad, b.x1 - pad);
    const oy2 = Math.min(a.y2 + pad, b.y2 + pad) - Math.max(a.y1 - pad, b.y1 - pad);
    return ox2 > 0 && oy2 > 0 ? ox2 * oy2 : 0;
  };

  const placedLabels: Array<{
    rect: RectBox;
    text: string;
    tx: number;
    ty: number;
  }> = [];

  for (const lt of loadingTips) {
    const lblW = estimateTextWidthMm(lt.name, loadFontPt);
    const dx = lt.tx - ox;
    const dy = lt.ty - oy;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;

    // Candidate center positions around vector tip
    const baseOffsets: Array<[number, number]> = [
      [ux * (lblW * 0.5 + 1.2), uy * (loadTextH * 0.6 + 1.0)],
      [dx >= 0 ? lblW * 0.5 + 1.2 : -(lblW * 0.5 + 1.2), dy >= 0 ? 1.2 : -1.2],
      [0, -(loadTextH + 1.4)],
      [0, loadTextH + 1.4],
      [dx >= 0 ? lblW * 0.5 + 1.2 : -(lblW * 0.5 + 1.2), -(loadTextH + 2.2)],
      [dx >= 0 ? lblW * 0.5 + 1.2 : -(lblW * 0.5 + 1.2), loadTextH + 2.2],
      [-(dx >= 0 ? lblW * 0.5 + 1.4 : -(lblW * 0.5 + 1.4)), 0],
      [0, -(loadTextH * 2.2 + 1.8)],
      [0, loadTextH * 2.2 + 1.8],
      [ux * (lblW * 0.5 + 3.5), uy * (loadTextH + 3.0)],
      [-(ux * (lblW * 0.5 + 1.5)), -(uy * (loadTextH + 1.5))],
    ];

    let bestRect: RectBox | null = null;
    let bestCost = Infinity;
    for (const [oxOff, oyOff] of baseOffsets) {
      const cx = Math.max(
        box.x + lblW * 0.5 + 0.8,
        Math.min(box.x + box.width - lblW * 0.5 - 0.8, lt.tx + oxOff),
      );
      const cy = Math.max(
        box.y + loadTextH * 0.5 + 0.8,
        Math.min(box.y + box.height - loadTextH * 0.5 - 0.8, lt.ty + oyOff),
      );
      const cand: RectBox = {
        x1: cx - lblW * 0.5,
        y1: cy - loadTextH * 0.5,
        x2: cx + lblW * 0.5,
        y2: cy + loadTextH * 0.5,
      };
      let cost = Math.hypot(cx - lt.tx, cy - lt.ty) * 0.08;
      if (legendObstacle) {
        cost += overlapArea(cand, legendObstacle, 1.0) * 60;
      }
      for (const pl of placedLabels) {
        cost += overlapArea(cand, pl.rect, 0.8) * 100;
      }
      for (const sp of scorePts) {
        const ptBox: RectBox = {
          x1: sp.x - 1.2,
          y1: sp.y - 1.2,
          x2: sp.x + 1.2,
          y2: sp.y + 1.2,
        };
        cost += overlapArea(cand, ptBox, 0.2) * 8;
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestRect = cand;
      }
    }
    if (bestRect) {
      placedLabels.push({ rect: bestRect, text: lt.name, tx: lt.tx, ty: lt.ty });
    }
  }

  // Iterative pairwise vertical/horizontal separation pass to clear any residual overlap
  for (let iter = 0; iter < 12; iter++) {
    let moved = false;
    for (let i = 0; i < placedLabels.length; i++) {
      for (let j = i + 1; j < placedLabels.length; j++) {
        const a = placedLabels[i].rect;
        const b = placedLabels[j].rect;
        const pad = 0.6;
        const ox2 = Math.min(a.x2 + pad, b.x2 + pad) - Math.max(a.x1 - pad, b.x1 - pad);
        const oy2 = Math.min(a.y2 + pad, b.y2 + pad) - Math.max(a.y1 - pad, b.y1 - pad);
        if (ox2 > 0 && oy2 > 0) {
          moved = true;
          const acy = (a.y1 + a.y2) / 2;
          const bcy = (b.y1 + b.y2) / 2;
          const dir = acy <= bcy ? -1 : 1;
          const shift = oy2 * 0.55 + 0.2;
          a.y1 += dir * shift;
          a.y2 += dir * shift;
          b.y1 -= dir * shift;
          b.y2 -= dir * shift;
        }
      }
      // Clamp inside plot box
      const r = placedLabels[i].rect;
      const h = r.y2 - r.y1;
      const w = r.x2 - r.x1;
      if (r.y1 < box.y + 0.6) {
        r.y1 = box.y + 0.6;
        r.y2 = r.y1 + h;
      }
      if (r.y2 > box.y + box.height - 0.6) {
        r.y2 = box.y + box.height - 0.6;
        r.y1 = r.y2 - h;
      }
      if (r.x1 < box.x + 0.6) {
        r.x1 = box.x + 0.6;
        r.x2 = r.x1 + w;
      }
      if (r.x2 > box.x + box.width - 0.6) {
        r.x2 = box.x + box.width - 0.6;
        r.x1 = r.x2 - w;
      }
    }
    if (!moved) break;
  }

  for (const pl of placedLabels) {
    annLayer.nodes.push({
      kind: 'text',
      x: (pl.rect.x1 + pl.rect.x2) / 2,
      y: (pl.rect.y1 + pl.rect.y2) / 2,
      text: pl.text,
      fontFamily: typo.fontFamily,
      fontSizePt: loadFontPt,
      fill: '#991B1B',
      textAnchor: 'middle',
      dominantBaseline: 'central',
      dataAttr: { role: 'pca-loading-label', variable: pl.text },
    });
  }

  return doc;
}

// ---------------------------------------------------------------------------
// 7. Contingency, Parts-of-Whole & Q–Q Plot Builders
// ---------------------------------------------------------------------------

export function buildContingencyPlotScene(
  table: ContingencyTable,
  spec?: Partial<PlotSpec>,
): SceneDocument {
  const widthMm = spec?.widthMm ?? 89;
  const heightMm = spec?.heightMm ?? 65;
  const typo = typographyFromPlotSpec(spec);
  const palette = resolvePaletteColors(spec?.palette, spec?.customColors, spec?.cvdSimulation);

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: typo.backgroundColor,
    defaultFontFamily: typo.fontFamily,
    metadata: { title: spec?.title ?? table.name },
  });
  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect', x: 0, y: 0, width: widthMm, height: heightMm, fill: typo.backgroundColor,
  });

  const yAxisSpec = toSceneAxisSpec(spec?.yAxis, 'Count');
  const isLogY = isLogScale(yAxisSpec.scale);

  // Respect non-destructive table.exclusions via getEffectiveCellValue
  const effCounts: number[][] = [];
  const hasCount: boolean[][] = [];
  const allPosCounts: number[] = [];
  let maxCount = 0;
  for (let r = 0; r < table.rowLabels.length; r++) {
    effCounts[r] = [];
    hasCount[r] = [];
    for (let c = 0; c < table.columns.length; c++) {
      const eff = getEffectiveCellValue(table, {
        columnId: table.columns[c]!.id,
        subcolumnIndex: 0,
        rowIndex: r,
      });
      const val = typeof eff === 'number' && Number.isFinite(eff) && eff > 0 ? eff : 0;
      effCounts[r]![c] = val;
      hasCount[r]![c] = typeof eff === 'number' && Number.isFinite(eff) && eff >= 0;
      if (val > maxCount) maxCount = val;
      if (val > 0) allPosCounts.push(val);
    }
  }
  if (maxCount <= 0) maxCount = 1;

  const colStyles = table.columns.map((c) => spec?.seriesStyles?.find((s) => s.seriesId === c.id));
  const colColors = table.columns.map((_, i) => {
    const custom = colStyles[i]?.color;
    return custom ? applyCvdHex(custom, spec?.cvdSimulation) : palette[i % palette.length];
  });
  const contLegendItems: LegendItem[] = table.columns.map((c, i) => ({
    label: colStyles[i]?.label ?? c.name,
    color: colColors[i],
    swatch: 'square',
  }));
  const legendOutsideRight =
    spec?.legend?.visible !== false &&
    spec?.legend?.position === 'outside_right' &&
    contLegendItems.length > 0;
  const titleLayout = computeTitleLayout(spec?.title, widthMm, typo);
  const baseMarginLeft = 15.0;
  const estLegW = legendOutsideRight
    ? estimateLegendMetricsMm(contLegendItems, typo.legendSizePt).widthMm
    : 0;
  const minPlotW = Math.min(22, widthMm * 0.42);
  const maxMarginRight = Math.max(14, widthMm - baseMarginLeft - minPlotW);
  const marginRight = legendOutsideRight
    ? Math.min(maxMarginRight, Math.max(18, estLegW + 4.0))
    : 5.0;
  const catLayout = computeCategoryXLabelLayout(
    table.rowLabels,
    Math.max(20, widthMm - baseMarginLeft - marginRight),
    typo.tickLabelSizePt,
    heightMm,
  );
  const marginLeft = Math.min(widthMm * 0.36, baseMarginLeft + catLayout.extraLeftMm);
  const marginTop = titleLayout.marginTopMm;
  const marginBottom = 14.0 + catLayout.extraBottomMm;

  const box: PlotBoxMm = {
    x: marginLeft,
    y: marginTop,
    width: Math.max(20, widthMm - marginLeft - marginRight),
    height: Math.max(18, heightMm - marginTop - marginBottom),
  };

  const yMinIn = isLogY ? (allPosCounts.length > 0 ? arrayMinMax(allPosCounts).min : 1) : 0;
  const yMaxIn = isLogY ? maxCount : maxCount * 1.15;
  const yAxis = createAxisMapper(
    yMinIn,
    yMaxIn,
    box.y + box.height,
    box.y,
    {
      includeZero: !isLogY,
      ...(isLogY ? {} : { min: 0 }),
      ...yAxisSpec,
    },
    5,
  );
  doc.metadata = {
    ...doc.metadata,
    plotBoxMm: box,
    yDomain: { min: yAxis.domainMin, max: yAxis.domainMax, scale: yAxis.scale, reverse: yAxisSpec.reverse },
  };
  const rowSlotW = box.width / Math.max(1, table.rowLabels.length);
  const cats = table.rowLabels.map((label, r) => ({ label, xMm: box.x + (r + 0.5) * rowSlotW }));

  renderAxesToScene(
    doc,
    box,
    null,
    yAxis,
    toSceneAxisSpec(spec?.xAxis, table.rowFactorName),
    yAxisSpec,
    typo,
    { xCategories: cats, rotateXLabelsDeg: catLayout.rotateDeg, xTickFontSizePt: catLayout.tickFontSizePt },
  );
  renderTitle(doc, spec?.title, box, typo);
  renderReferenceLines(doc, spec?.referenceLines, box, null, yAxis, typo);

  const barLayer = getOrCreateLayer(doc, 'bars');
  const clipId = registerPlotClip(doc, 'bar-clip', box);
  const nCols = Math.max(1, table.columns.length);
  const barW = Math.min((rowSlotW * 0.72) / nCols, 10.0);
  const baseVal = yAxis.domainMin <= 0 && yAxis.domainMax >= 0 ? 0 : yAxis.domainMin;
  const baseY = yAxis.toMm(baseVal);

  for (let r = 0; r < table.rowLabels.length; r++) {
    const startX = cats[r].xMm - (barW * nCols) / 2;
    for (let c = 0; c < table.columns.length; c++) {
      const val = effCounts[r]![c] ?? 0;
      const topY = val <= 0 && isLogY ? baseY : yAxis.toMm(val);
      const rectTop = Math.min(topY, baseY);
      const rectH = Math.abs(baseY - topY);
      const rect: PlotBoxMm = {
        x: startX + c * barW + 0.2,
        y: rectTop,
        width: Math.max(0.8, barW - 0.4),
        height: rectH,
      };
      const style = colStyles[c];
      const pattern = style?.fillPattern ?? 'solid';
      const defaultStrokeMm = pattern === 'solid' ? 0.16 : 0.75 * PT_TO_MM;
      barLayer.nodes.push(
        ...createBarNodes(
          rect,
          {
            color: colColors[c],
            borderColor: pattern === 'solid' ? typo.inkColor : undefined,
            fillOpacity: style?.fillOpacity ?? 0.85,
            strokeWidth: style?.lineWidthPt !== undefined ? style.lineWidthPt * PT_TO_MM : defaultStrokeMm,
            pattern,
            dataAttr: { role: 'contingency-bar', row: String(r), col: String(c) },
          },
          { clip: { id: clipId, box } },
        ),
      );
      // Excluded and missing cells draw as zero but have no value to report.
      if (hasCount[r]![c]) {
        markOffScaleBar(
          doc,
          {
            centerX: startX + (c + 0.5) * barW,
            width: Math.max(0.8, barW - 0.4),
            endY: topY,
            value: val,
            label: `${table.rowLabels[r]}, ${table.columns[c]!.name}`,
          },
          yAxis,
          box,
          typo,
        );
      }
    }
  }

  if (spec?.legend?.visible !== false && contLegendItems.length > 0) {
    renderLegendToScene(
      doc,
      contLegendItems,
      box,
      typo,
      {
        position: mapLegendPosition(spec?.legend?.position),
        overrideXMm: spec?.legend?.offsetMm?.x,
        overrideYMm: spec?.legend?.offsetMm?.y,
        frame: spec?.legend?.frame ?? false,
        maxWidthMm: legendOutsideRight ? Math.max(12, marginRight - 3.0) : undefined,
      },
    );
    applyLegendFillPatterns(doc, colStyles.map((s) => s?.fillPattern));
  }
  renderPlotAnnotations(doc, spec?.annotations, null, yAxis, typo);
  return doc;
}

export function buildPartsOfWholeScene(
  table: PartsOfWholeTable,
  spec?: Partial<PlotSpec>,
): SceneDocument {
  const widthMm = spec?.widthMm ?? 89;
  const heightMm = spec?.heightMm ?? 65;
  const typo = typographyFromPlotSpec(spec);
  const palette = resolvePaletteColors(spec?.palette, spec?.customColors, spec?.cvdSimulation);

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: typo.backgroundColor,
    defaultFontFamily: typo.fontFamily,
    metadata: { title: spec?.title ?? table.name },
  });
  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect', x: 0, y: 0, width: widthMm, height: heightMm, fill: typo.backgroundColor,
  });

  // Respect non-destructive table.exclusions across all PartsOfWhole addressing schemes ('slices', 'values', slice.id)
  const activeSlices = table.slices
    .map((sl, i) => {
      const excluded =
        isCellExcluded(table, { columnId: 'slices', subcolumnIndex: 0, rowIndex: i }) ||
        isCellExcluded(table, { columnId: 'values', subcolumnIndex: 0, rowIndex: i }) ||
        isCellExcluded(table, { columnId: sl.id, subcolumnIndex: 0, rowIndex: 0 }) ||
        isCellExcluded(table, { columnId: sl.id, subcolumnIndex: 0, rowIndex: i });
      const eff = excluded
        ? null
        : getEffectiveCellValue(table, { columnId: 'slices', subcolumnIndex: 0, rowIndex: i });
      const val = typeof eff === 'number' && Number.isFinite(eff) && eff > 0 ? eff : 0;
      return {
        id: sl.id,
        label: sl.label,
        value: val,
        color: applyCvdHex(sl.color ?? palette[i % palette.length], spec?.cvdSimulation),
      };
    })
    .filter((s) => s.value > 0);
  const total = activeSlices.reduce((a, b) => a + b.value, 0) || 1;

  const sliceLegendItems: LegendItem[] = activeSlices.map((s) => ({
    label: `${s.label} (${((s.value / total) * 100).toFixed(1)}%)`,
    color: s.color,
    swatch: 'square',
  }));
  const showLegend = spec?.legend?.visible !== false && sliceLegendItems.length > 0;
  const titleText = spec?.title ?? table.name;
  const titleLayout = computeTitleLayout(titleText, widthMm, typo);
  const titleTopH = titleLayout.marginTopMm;
  const rawLegW = showLegend
    ? estimateLegendMetricsMm(sliceLegendItems, typo.legendSizePt).widthMm
    : 0;
  // Reserve right legend column only when legend is visible; shrink donut outerR dynamically so legend never clips right
  const maxLegendColW = showLegend ? Math.min(widthMm * 0.54, Math.max(16, rawLegW + 2.0)) : 0;
  const gapMm = showLegend ? 3.0 : 0;
  const leftPadMm = 3.0;
  const rightPadMm = showLegend ? 1.5 : 3.0;
  const availDonutW = Math.max(14, widthMm - leftPadMm - gapMm - maxLegendColW - rightPadMm);
  const availDonutH = Math.max(14, heightMm - titleTopH - 3.0);
  const outerR = Math.max(6.5, Math.min(availDonutW * 0.48, availDonutH * 0.46));
  const innerR = outerR * 0.48;
  const cx = showLegend
    ? leftPadMm + outerR + Math.max(0, (availDonutW - outerR * 2) * 0.35)
    : widthMm / 2;
  const cy = titleTopH + availDonutH / 2;
  const dataLayer = getOrCreateLayer(doc, 'data-points');

  let angle = -Math.PI / 2;
  for (const sl of activeSlices) {
    const sweep = (sl.value / total) * Math.PI * 2;
    const steps = Math.max(8, Math.ceil((sweep / (Math.PI * 2)) * 64));
    const cmds: PathCommand[] = [];
    for (let i = 0; i <= steps; i++) {
      const a = angle + (i / steps) * sweep;
      const x = cx + Math.cos(a) * outerR;
      const y = cy + Math.sin(a) * outerR;
      cmds.push(i === 0 ? { op: 'M', x, y } : { op: 'L', x, y });
    }
    for (let i = steps; i >= 0; i--) {
      const a = angle + (i / steps) * sweep;
      cmds.push({ op: 'L', x: cx + Math.cos(a) * innerR, y: cy + Math.sin(a) * innerR });
    }
    cmds.push({ op: 'Z' });
    dataLayer.nodes.push({
      kind: 'path',
      commands: cmds,
      fill: sl.color,
      stroke: '#FFFFFF',
      strokeWidth: 0.35,
      dataAttr: { role: 'donut-slice', sliceId: sl.id },
    });
    angle += sweep;
  }

  renderTitle(doc, titleText, { x: 4, y: 4, width: widthMm - 8, height: heightMm - 8 }, typo);
  if (showLegend) {
    const legStartX = cx + outerR + gapMm;
    const availLegW = Math.max(14, widthMm - legStartX - 1.2);
    const legMetrics = estimateLegendMetricsMm(sliceLegendItems, typo.legendSizePt, {
      maxWidthMm: availLegW,
    });
    const legY = Math.max(titleTopH, Math.min(heightMm - legMetrics.heightMm - 1.2, cy - legMetrics.heightMm / 2));
    renderLegendToScene(
      doc,
      sliceLegendItems,
      { x: legStartX, y: titleTopH, width: availLegW, height: availDonutH },
      typo,
      {
        overrideXMm: spec?.legend?.offsetMm?.x ?? legStartX,
        overrideYMm: spec?.legend?.offsetMm?.y ?? legY,
        frame: spec?.legend?.frame ?? false,
        maxWidthMm: availLegW,
      },
    );
  }
  return doc;
}

export function buildQqPlotScene(
  result: AssumptionsAnalysisResult,
  spec?: Partial<PlotSpec>,
): SceneDocument {
  const widthMm = spec?.widthMm ?? 89;
  const heightMm = spec?.heightMm ?? 65;
  const typo = typographyFromPlotSpec(spec);
  const palette = resolvePaletteColors(spec?.palette, spec?.customColors, spec?.cvdSimulation);

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: typo.backgroundColor,
    defaultFontFamily: typo.fontFamily,
    metadata: { title: spec?.title ?? 'Normal Q–Q Plot' },
  });
  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect', x: 0, y: 0, width: widthMm, height: heightMm, fill: typo.backgroundColor,
  });

  const titleLayout = computeTitleLayout(spec?.title, widthMm, typo);
  const allX = result.perGroup.flatMap((g) => g.qqPoints.map((p) => p.theoretical));
  const allY = result.perGroup.flatMap((g) => g.qqPoints.map((p) => p.observed));
  const xExtent = arrayMinMax(allX);
  const yExtent = arrayMinMax(allY);
  const marginTop = titleLayout.marginTopMm;
  const box: PlotBoxMm = {
    x: 15.5,
    y: marginTop,
    width: Math.max(24, widthMm - 21.0),
    height: Math.max(18, heightMm - marginTop - 13.5),
  };

  const xAxis = createAxisMapper(
    allX.length ? xExtent.min : -3,
    allX.length ? xExtent.max : 3,
    box.x,
    box.x + box.width,
  );
  const yAxis = createAxisMapper(
    allY.length ? yExtent.min : -3,
    allY.length ? yExtent.max : 3,
    box.y + box.height,
    box.y,
  );
  doc.metadata = {
    ...doc.metadata,
    plotBoxMm: box,
    xDomain: { min: xAxis.domainMin, max: xAxis.domainMax, scale: xAxis.scale },
    yDomain: { min: yAxis.domainMin, max: yAxis.domainMax, scale: yAxis.scale },
  };

  renderAxesToScene(
    doc,
    box,
    xAxis,
    yAxis,
    { label: spec?.xAxis?.title || 'Theoretical Normal Quantiles' },
    { label: spec?.yAxis?.title || 'Observed Quantiles' },
    typo,
  );
  renderTitle(doc, spec?.title, box, typo);

  const curveLayer = getOrCreateLayer(doc, 'fit-curves');
  const pointsLayer = getOrCreateLayer(doc, 'data-points');
  const clipId = registerPlotClip(doc, 'qq-plot-clip', box);

  for (let i = 0; i < result.perGroup.length; i++) {
    const g = result.perGroup[i];
    const color = palette[i % palette.length];
    const obs = g.qqPoints.map((p) => p.observed);
    const s = summarizeValues(obs);
    if (s.n >= 2) {
      const rawX1 = xAxis.toMm(xAxis.domainMin);
      const rawY1 = yAxis.toMm(s.mean + s.sd * xAxis.domainMin);
      const rawX2 = xAxis.toMm(xAxis.domainMax);
      const rawY2 = yAxis.toMm(s.mean + s.sd * xAxis.domainMax);
      const clipped = clipLineSegmentToRect(rawX1, rawY1, rawX2, rawY2, box);
      if (clipped) {
        curveLayer.nodes.push({
          kind: 'line',
          x1: clipped[0],
          y1: clipped[1],
          x2: clipped[2],
          y2: clipped[3],
          stroke: color,
          strokeWidth: 0.28,
          strokeDasharray: [1.2, 0.8],
          clipId,
        });
      }
    }
    for (const pt of g.qqPoints) {
      pointsLayer.nodes.push({
        kind: 'circle',
        cx: xAxis.toMm(pt.theoretical),
        cy: yAxis.toMm(pt.observed),
        r: typo.markerRadiusMm,
        fill: color,
        fillOpacity: 0.82,
        stroke: '#FFFFFF',
        strokeWidth: 0.14,
        clipId,
      });
    }
  }
  return doc;
}

// ---------------------------------------------------------------------------
// 8. Inline Kaplan-Meier Fallback Helper (when rendering raw SurvivalTable)
// ---------------------------------------------------------------------------

function computeFallbackSurvivalArms(
  table: SurvivalTable,
  palette: readonly string[],
): SurvivalArmRenderData[] {
  return table.arms.map((arm, idx) => {
    const obs: Array<{ time: number; event: 0 | 1 }> = [];
    const n = Math.min(arm.times.length, arm.status.length);
    for (let r = 0; r < n; r++) {
      const t = getEffectiveCellValue(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r });
      const st = getEffectiveCellValue(table, { columnId: arm.id, subcolumnIndex: 1, rowIndex: r });
      if (typeof t === 'number' && Number.isFinite(t) && (st === 0 || st === 1)) {
        obs.push({ time: t, event: st });
      }
    }
    obs.sort((a, b) => a.time - b.time);
    let atRisk = obs.length;
    let surv = 1;
    const steps: SurvivalCurveStep[] = [{ time: 0, survival: 1, atRisk }];
    let i = 0;
    while (i < obs.length) {
      const t = obs[i].time;
      let events = 0;
      let censored = 0;
      while (i < obs.length && obs[i].time === t) {
        if (obs[i].event === 1) events++;
        else censored++;
        i++;
      }
      if (atRisk > 0 && events > 0) {
        surv *= 1 - events / atRisk;
      }
      steps.push({ time: t, survival: surv, atRisk, events, censored });
      atRisk -= events + censored;
    }
    return {
      id: arm.id,
      label: arm.name,
      color: arm.color ?? palette[idx % palette.length],
      steps,
    };
  });
}

/**
 * Apply per-arm `lineWidthPt` (curve) and `symbolSizePt` (censor tick height) to a rendered survival scene.
 * Nodes are matched by emission order (arm by arm) because arm labels need not be unique.
 */
function applySurvivalArmSizes(
  doc: SceneDocument,
  arms: readonly SurvivalArmRenderData[],
  styleOf: (armId: string) => SeriesStyleOverride | undefined,
): void {
  const curves = getOrCreateLayer(doc, 'fit-curves').nodes.filter((n) => n.dataAttr?.role === 'survival-curve');
  const ticks = getOrCreateLayer(doc, 'data-points').nodes.filter((n) => n.dataAttr?.role === 'censor-tick');
  let curveIdx = 0;
  let tickIdx = 0;
  for (const arm of arms) {
    if (arm.steps.length === 0) continue;
    const style = styleOf(arm.id);
    const curve = curves[curveIdx++];
    if (curve?.kind === 'polyline' && style?.lineWidthPt) {
      curve.strokeWidth = style.lineWidthPt * PT_TO_MM;
    }
    const nTicks = arm.steps.filter((s) => (s.censored ?? 0) > 0).length;
    for (const tick of ticks.slice(tickIdx, tickIdx + nTicks)) {
      if (tick.kind !== 'line' || style?.symbolSizePt === undefined) continue;
      const midY = (tick.y1 + tick.y2) / 2;
      const halfH = style.symbolSizePt * 0.5 * PT_TO_MM;
      tick.y1 = midY - halfH;
      tick.y2 = midY + halfH;
    }
    tickIdx += nTicks;
  }
}

// ---------------------------------------------------------------------------
// 9. Master Schema-Driven Dispatchers (`buildPlotScene` & `buildLayoutScene`)
// ---------------------------------------------------------------------------

export interface BuildPlotSceneOptions {
  typography?: Partial<TypographySpec>;
}

/**
 * Compile any schema `PlotSpec` + `DataTable` + linked `AnalysisResult[]`
 * into a deterministic physical-mm `SceneDocument`.
 */
export function buildPlotScene(
  spec: PlotSpec,
  table: DataTable,
  analyses: readonly AnalysisResult[] = [],
  options: BuildPlotSceneOptions = {},
): SceneDocument {
  const palette = resolvePaletteColors(spec.palette, spec.customColors, spec.cvdSimulation);
  const typo = { ...typographyFromPlotSpec(spec), ...options.typography };

  // SuperPlot (from NestedTable or explicit superplot kind/representation)
  if ((spec.kind === 'superplot' || spec.representation === 'superplot') && table.kind === 'nested') {
    const nested = table as NestedTable;
    const conditions: SuperPlotCondition[] = nested.groups.map((grp) => ({
      id: grp.id,
      label: grp.name,
      replicates: grp.replicates.map((rep, rIdx) => {
        const active: number[] = [];
        const excluded: number[] = [];
        for (let row = 0; row < rep.values.length; row++) {
          const v = rep.values[row];
          if (typeof v !== 'number' || !Number.isFinite(v)) continue;
          if (
            isCellExcluded(nested, { columnId: grp.id, subcolumnIndex: rIdx, rowIndex: row }) ||
            isCellExcluded(nested, { columnId: rep.id, subcolumnIndex: 0, rowIndex: row })
          ) {
            excluded.push(v);
          } else {
            active.push(v);
          }
        }
        return {
          id: rep.id,
          label: rep.batchId ?? rep.name,
          values: active,
          excludedValues: spec.showExcludedPoints !== false ? excluded : undefined,
        };
      }),
    }));

    const autoBrackets = collectAutoBracketsFromAnalyses(
      analyses,
      spec.brackets,
      spec.autoBrackets !== false,
      spec.defaultBracketLabelMode ?? 'exact_p',
    );
    const groupIdx = new Map(nested.groups.map((g, idx) => [g.id, idx]));

    const groupColors = nested.groups.map((grp, gi) => {
      const ov = spec.seriesStyles?.find((s) => s.seriesId === grp.id);
      return applyCvdHex(ov?.color ?? grp.color ?? palette[gi % palette.length], spec.cvdSimulation);
    });

    return buildSuperPlotScene({
      title: spec.title,
      conditions,
      widthMm: spec.widthMm,
      heightMm: spec.heightMm,
      yAxis: toSceneAxisSpec(spec.yAxis, nested.yTitle ? (nested.yUnits ? `${nested.yTitle} (${nested.yUnits})` : nested.yTitle) : undefined),
      xLabel: spec.xAxis.title || nested.groupFactorName,
      replicateColors: palette,
      groupColors,
      showTechDots: spec.superplot?.showTechDots ?? true,
      colorBy: spec.superplot?.colorBy ?? 'batch',
      techDotOpacity: spec.superplot?.techDotOpacity ?? 0.3,
      techDotSizePt: spec.superplot?.techDotSizePt ?? 2.5,
      bioMeanSizePt: spec.superplot?.bioMeanSizePt ?? 6.0,
      errorBar: spec.errorBar,
      connectPairedReplicates: spec.superplot?.showConnectingLines,
      showLegend: spec.legend.visible,
      legendPosition: mapLegendPosition(spec.legend.position),
      legendOverrideMm: spec.legend.offsetMm,
      legendFrame: spec.legend.frame,
      referenceLines: spec.referenceLines,
      annotations: spec.annotations,
      brackets: autoBrackets
        .filter((b) => groupIdx.has(b.groupAId) && groupIdx.has(b.groupBId))
        .map((b) => ({
          id: b.id,
          groupAIndex: groupIdx.get(b.groupAId)!,
          groupBIndex: groupIdx.get(b.groupBId)!,
          pValue: b.pValue,
          label: b.label,
          labelStyle: b.labelStyle,
          overrideYMm: b.overrideYMm,
        })),
      typography: typo,
    });
  }

  if (spec.kind === 'survival' || table.kind === 'survival') {
    const survRes = analyses.find((a): a is SurvivalAnalysisResult => a.kind === 'survival');
    const baseArms: SurvivalArmRenderData[] = survRes
      ? survRes.curves.map((c, idx) => ({
          id: c.armId,
          label: c.armName,
          color: palette[idx % palette.length],
          medianSurvival: c.medianSurvival,
          steps: c.points.map((p) => ({
            time: p.time,
            survival: p.survival,
            ciLow: p.ciLower,
            ciHigh: p.ciUpper,
            atRisk: p.atRisk,
            events: p.events,
            censored: p.censored,
          })),
        }))
      : table.kind === 'survival'
        ? computeFallbackSurvivalArms(table, palette)
        : [];
    const armStyle = (armId: string) => spec.seriesStyles?.find((s) => s.seriesId === armId);
    const arms = baseArms.map((arm): SurvivalArmRenderData => {
      const ov = armStyle(arm.id);
      if (!ov) return arm;
      return {
        ...arm,
        label: ov.label ?? arm.label,
        color: ov.color ? applyCvdHex(ov.color, spec.cvdSimulation) : arm.color,
        dashArray:
          ov.lineStyle === 'dashed' ? [1.5, 1.0] : ov.lineStyle === 'dotted' ? [0.4, 0.7] : arm.dashArray,
      };
    });

    const survOpts = spec.survival;
    const survCiPct = survRes ? Math.round((1 - survRes.alpha) * 10000) / 100 : 95;
    const survScene = buildSurvivalPlotScene({
      title: spec.title,
      arms,
      widthMm: spec.widthMm,
      heightMm: spec.heightMm,
      xAxis: toSceneAxisSpec(spec.xAxis, table.kind === 'survival' ? (table.timeTitle ?? 'Time') : 'Time'),
      yAxis: toSceneAxisSpec(spec.yAxis, 'Survival (%)'),
      showConfidenceBands: survOpts?.showConfidenceBand ?? spec.showConfidenceBands ?? true,
      showCensoringTicks: survOpts?.showCensorTicks ?? true,
      showMedianLine: survOpts?.showMedianLines ?? false,
      showRiskTable: survOpts?.showRiskTable ?? true,
      statCallout: survRes
        ? {
            logRankP: survOpts?.showLogRankP !== false ? survRes.comparison?.pValue : undefined,
            comparisonTest: survRes.comparison?.test ?? survRes.comparisonTest,
            ciLevelPercent: survCiPct,
            hazardRatio: survOpts?.showHazardRatio !== false ? survRes.hazardRatio?.mantelHaenszel.hr : undefined,
            hrCiLow: survOpts?.showHazardRatio !== false ? survRes.hazardRatio?.mantelHaenszel.ciLower : undefined,
            hrCiHigh: survOpts?.showHazardRatio !== false ? survRes.hazardRatio?.mantelHaenszel.ciUpper : undefined,
          }
        : undefined,
      palette,
      showLegend: spec.legend.visible,
      legendPosition:
        spec.legend.position === 'bottom_left'
          ? 'bottom-left'
          : spec.legend.position === 'top_left'
            ? 'top-left'
            : spec.legend.position === 'bottom_right'
              ? 'bottom-right'
              : 'top-right',
      legendOverrideMm: spec.legend.offsetMm,
      legendFrame: spec.legend.frame,
      typography: typo,
    });
    applySurvivalArmSizes(survScene, arms, armStyle);
    return survScene;
  }

  if (spec.kind === 'roc') {
    const rocRes = analyses.find((a): a is RocAnalysisResult => a.kind === 'roc');
    if (rocRes) {
      return buildRocPlotScene({ result: rocRes, spec, typography: typo });
    }
  }

  if (spec.kind === 'heatmap') {
    const corrRes = analyses.find((a): a is CorrelationAnalysisResult => a.kind === 'correlation');
    if (corrRes) {
      return buildHeatmapPlotScene({ result: corrRes, spec, typography: typo });
    }
  }

  if (spec.kind === 'pca_biplot') {
    const pcaRes = analyses.find((a): a is PcaAnalysisResult => a.kind === 'pca');
    if (pcaRes) {
      return buildPcaBiplotScene({ result: pcaRes, spec, typography: typo });
    }
  }

  if (spec.kind === 'qq') {
    const assumpRes = analyses.find((a): a is AssumptionsAnalysisResult => a.kind === 'assumptions');
    if (assumpRes) {
      return buildQqPlotScene(assumpRes, spec);
    }
  }

  if (spec.kind === 'contingency' && table.kind === 'contingency') {
    return buildContingencyPlotScene(table, spec);
  }

  if (spec.kind === 'parts_of_whole' && table.kind === 'parts_of_whole') {
    return buildPartsOfWholeScene(table, spec);
  }

  if (spec.kind === 'xy' && table.kind === 'xy') {
    const nlFits = analyses.filter((a): a is NonlinearRegressionResult => a.kind === 'nonlinear_regression');
    return buildXyPlotScene({ table, spec, fits: nlFits, typography: typo });
  }

  if (table.kind === 'grouped') {
    return buildGroupedPlotScene({ table, spec, analyses, typography: typo });
  }

  if (table.kind === 'column') {
    return buildColumnPlotScene({ table, spec, analyses, typography: typo });
  }

  // Fallback: coerce nested tables into GroupedTable (when kind === 'grouped') or ColumnTable (for 'column', etc.)
  if (table.kind === 'nested') {
    const nested = table as NestedTable;
    if (spec.kind === 'grouped') {
      const batchLabels: string[] = [];
      for (const grp of nested.groups) {
        for (const rep of grp.replicates) {
          const lbl = rep.batchId ?? rep.name;
          if (!batchLabels.includes(lbl)) batchLabels.push(lbl);
        }
      }
      const maxTech = Math.max(
        1,
        ...nested.groups.flatMap((g) => g.replicates.map((r) => r.values.length)),
      );
      const coercedGrouped: GroupedTable = {
        id: nested.id,
        name: nested.name,
        kind: 'grouped',
        yTitle: nested.yTitle,
        yUnits: nested.yUnits,
        rowFactorName: nested.bioReplicateLabel ?? 'Replicate',
        columnFactorName: nested.groupFactorName,
        rowLabels: batchLabels,
        subcolumnFormat: 'replicates',
        subcolumnCount: maxTech,
        exclusions: [],
        groups: nested.groups.map((grp) => {
          const subcolumns: (number | null)[][] = Array.from({ length: maxTech }, () =>
            new Array<number | null>(batchLabels.length).fill(null),
          );
          for (let rIdx = 0; rIdx < grp.replicates.length; rIdx++) {
            const rep = grp.replicates[rIdx]!;
            const rowPos = batchLabels.indexOf(rep.batchId ?? rep.name);
            if (rowPos < 0) continue;
            for (let t = 0; t < rep.values.length; t++) {
              const v = rep.values[t];
              const isExcl =
                isCellExcluded(nested, { columnId: grp.id, subcolumnIndex: rIdx, rowIndex: t }) ||
                isCellExcluded(nested, { columnId: rep.id, subcolumnIndex: 0, rowIndex: t });
              if (!isExcl && typeof v === 'number' && Number.isFinite(v)) {
                subcolumns[t]![rowPos] = v;
              }
            }
          }
          return {
            id: grp.id,
            name: grp.name,
            color: grp.color,
            subcolumns,
          };
        }),
      };
      return buildGroupedPlotScene({ table: coercedGrouped, spec, analyses, typography: typo });
    }

    const coercedExclusions: ColumnTable['exclusions'] = [];
    const coercedCol: ColumnTable = {
      id: nested.id,
      name: nested.name,
      kind: 'column',
      yTitle: nested.yTitle,
      yUnits: nested.yUnits,
      exclusions: coercedExclusions,
      columns: nested.groups.map((grp) => {
        const values: (number | null)[] = [];
        for (let rIdx = 0; rIdx < grp.replicates.length; rIdx++) {
          const rep = grp.replicates[rIdx]!;
          for (let t = 0; t < rep.values.length; t++) {
            const v = rep.values[t];
            if (typeof v !== 'number' || !Number.isFinite(v)) continue;
            const flatRow = values.length;
            values.push(v);
            const isExcl =
              isCellExcluded(nested, { columnId: grp.id, subcolumnIndex: rIdx, rowIndex: t }) ||
              isCellExcluded(nested, { columnId: rep.id, subcolumnIndex: 0, rowIndex: t });
            if (isExcl) {
              coercedExclusions.push({
                id: `nested-ex-${grp.id}-${rIdx}-${t}`,
                cellRef: { columnId: grp.id, subcolumnIndex: 0, rowIndex: flatRow },
                active: true,
                source: 'manual',
                reason: 'Excluded in nested source table',
                timestamp: '2026-01-01T00:00:00Z',
              });
            }
          }
        }
        return {
          id: grp.id,
          name: grp.name,
          color: grp.color,
          values,
        };
      }),
    };
    return buildColumnPlotScene({ table: coercedCol, spec, analyses, typography: typo });
  }

  // Fallback: coerce multiple_variables numeric columns into a ColumnTable view
  if (table.kind === 'multiple_variables') {
    const numCols = table.columns.filter((c) => c.kind === 'numeric');
    const coerced: ColumnTable = {
      id: table.id,
      name: table.name,
      kind: 'column',
      exclusions: [],
      columns: numCols.map((c) => ({
        id: c.id,
        name: c.name,
        values: getEffectiveNumericValues(table, c.id),
      })),
    };
    return buildColumnPlotScene({ table: coerced, spec, analyses, typography: typo });
  }

  if (table.kind === 'xy') {
    const nlFits = analyses.filter((a): a is NonlinearRegressionResult => a.kind === 'nonlinear_regression');
    return buildXyPlotScene({ table, spec, fits: nlFits, typography: typo });
  }

  // Empty placeholder figure if mismatched table/kind
  const emptyDoc = createEmptySceneDocument(spec.widthMm, spec.heightMm, {
    metadata: { title: spec.title ?? spec.name },
  });
  getOrCreateLayer(emptyDoc, 'background').nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: spec.widthMm,
    height: spec.heightMm,
    fill: '#FFFFFF',
  });
  return emptyDoc;
}

/**
 * Compile a schema `LayoutSpec` from a `SigCurveWorkspace` into one unified
 * exact-mm multi-panel journal figure `SceneDocument`.
 */
export function buildLayoutScene(
  layout: LayoutSpec,
  workspace: SigCurveWorkspace,
  preRenderedPanels?: ReadonlyMap<string, SceneDocument>,
): SceneDocument {
  const placements: MultiPanelPlacement[] = [];
  const sortedPanels = [...layout.panels].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));

  for (const panel of sortedPanels) {
    let scene = preRenderedPanels?.get(panel.id) ?? preRenderedPanels?.get(panel.plotId);
    if (!scene) {
      const plotSpec = workspace.plots.find((p) => p.id === panel.plotId);
      if (!plotSpec) continue;
      const derived = workspace.computedSnapshot?.derivedTables?.[plotSpec.sourceId];
      const rawTable = derived ?? workspace.tables.find((t) => t.id === plotSpec.sourceId);
      if (!rawTable) continue;
      const linkedResults: AnalysisResult[] = [];
      for (const aid of plotSpec.analysisIds) {
        const res = workspace.computedSnapshot?.results?.[aid];
        if (res) linkedResults.push(res);
      }
      scene = buildPlotScene(
        { ...plotSpec, widthMm: panel.widthMm, heightMm: panel.heightMm },
        rawTable,
        linkedResults,
      );
    }
    placements.push({
      id: panel.id,
      label: panel.label,
      xMm: panel.xMm,
      yMm: panel.yMm,
      scene,
    });
  }

  const preset = BUILTIN_JOURNAL_ARTBOARDS[layout.journalPreset];
  return composeMultiPanelFigure({
    title: layout.name,
    journalPreset: layout.journalPreset,
    widthMm: layout.widthMm ?? preset?.widthMm ?? 183,
    heightMm: layout.heightMm ?? preset?.heightMm ?? 120,
    panelLabelStyle: layout.panelLabelStyle,
    panelLabelSizePt: layout.panelLabelFontSizePt,
    backgroundColor: layout.backgroundColor,
    panels: placements,
  });
}
