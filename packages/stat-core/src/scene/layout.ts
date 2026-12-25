/**
 * Physical-Millimeter Axis Layout, Tick Generation, Axis Breaks &
 * Automatic Collision-Free Significance Bracket Stacking.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  PT_TO_MM,
  createMarkerNode,
  type MarkerShape,
  type SceneClipRect,
  type SceneDocument,
  type SceneNode,
  getOrCreateLayer,
} from './types.js';
import {
  RICH_TEXT_SCRIPT_SCALE,
  parseRichTextRuns,
  stripRichTextMarkup,
  tokenizeRichText,
} from './rich-text.js';

export type AxisScaleType = 'linear' | 'log10' | 'log2' | 'ln';

export interface SceneAxisBreakSpec {
  /** Start of omitted gap in data coordinates */
  start: number;
  /** End of omitted gap in data coordinates */
  end: number;
  /** Width of visual gap in mm (default 2.2) */
  gapMm?: number;
  /** Fraction of axis length allocated to the lower segment (default 0.32) */
  lowerFraction?: number;
}

export interface SceneAxisSpec {
  label?: string;
  scale?: AxisScaleType;
  min?: number;
  max?: number;
  autoMin?: boolean;
  autoMax?: boolean;
  includeZero?: boolean;
  showGrid?: boolean;
  showMinorTicks?: boolean;
  tickLengthMm?: number;
  axisBreak?: SceneAxisBreakSpec;
  /** Custom categorical labels (for column/grouped plots) */
  categories?: string[];
  /** Custom explicit major tick values */
  explicitTicks?: number[];
  /** Optional explicit linear major tick step interval */
  tickStep?: number;
  /** Optional unit suffix */
  unit?: string;
  /** Optional tick number format */
  tickFormat?: 'auto' | 'scientific' | 'power10' | 'integer' | 'percent';
  /** Reverse axis direction */
  reverse?: boolean;
}

export interface ComputedTick {
  value: number;
  positionMm: number;
  label: string;
  major: boolean;
}

export interface AxisMapper {
  scale: AxisScaleType;
  domainMin: number;
  domainMax: number;
  rangeStartMm: number;
  rangeEndMm: number;
  axisBreak?: SceneAxisBreakSpec;
  toMm: (value: number) => number;
  ticks: ComputedTick[];
  /** Visual slash position along the axis in mm if axisBreak is active */
  breakSlashMm?: [number, number];
}

export interface PlotBoxMm {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlotMarginsMm {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface TypographySpec {
  fontFamily: string;
  titleSizePt: number;
  axisTitleSizePt: number;
  tickLabelSizePt: number;
  legendSizePt: number;
  annotationSizePt: number;
  panelLabelSizePt: number;
  axisLineWidthMm: number;
  dataLineWidthMm: number;
  markerRadiusMm: number;
  inkColor: string;
  mutedColor: string;
  gridColor: string;
  backgroundColor: string;
}

export const DEFAULT_TYPOGRAPHY: TypographySpec = {
  fontFamily: 'Arial, Helvetica, sans-serif',
  titleSizePt: 9,
  axisTitleSizePt: 8,
  tickLabelSizePt: 7,
  legendSizePt: 7,
  annotationSizePt: 7,
  panelLabelSizePt: 10,
  axisLineWidthMm: 0.625 * PT_TO_MM, // 0.625 pt (~0.2205 mm) per VISUAL_DESIGN_SPEC §3
  dataLineWidthMm: 1.5 * PT_TO_MM,   // 1.5 pt (~0.529 mm) per VISUAL_DESIGN_SPEC §3
  markerRadiusMm: 1.75 * PT_TO_MM,   // 3.5 pt diameter (~0.617 mm radius) per VISUAL_DESIGN_SPEC §3
  inkColor: '#111114',
  mutedColor: '#62626B',
  gridColor: '#D9D9DC',
  backgroundColor: '#FFFFFF',
};

/** Estimated advance width of literal text in em units. */
function textWidthEm(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if ('ilIjtfr1|.,:;!\' '.includes(ch)) {
      units += 0.34;
    } else if ('mwMW@%'.includes(ch)) {
      units += 0.82;
    } else if (ch >= 'A' && ch <= 'Z') {
      units += 0.68;
    } else if ('0123456789'.includes(ch)) {
      units += 0.56;
    } else {
      units += 0.55;
    }
  }
  return units;
}

/**
 * Estimate physical text width in mm for Arial/Helvetica at fontSizePt.
 * Sub/sup runs count at their reduced size; markup characters contribute no width.
 */
export function estimateTextWidthMm(text: string, fontSizePt: number, bold = false): number {
  let units = 0;
  for (const run of parseRichTextRuns(text)) {
    units += textWidthEm(run.text) * (run.kind === 'plain' ? 1 : RICH_TEXT_SCRIPT_SCALE);
  }
  const boldFactor = bold ? 1.06 : 1.0;
  return units * fontSizePt * PT_TO_MM * boldFactor;
}

/** Split on whitespace, keeping whitespace inside a sub/sup group (`_{max obs}`) intact. */
function splitRichTextWords(line: string): string[] {
  const words = [''];
  for (const token of tokenizeRichText(line)) {
    const [head, ...rest] = token.atomic ? [token.raw] : token.raw.split(/\s+/);
    words[words.length - 1] += head;
    words.push(...rest);
  }
  return words;
}

/** Ascending end offsets where `line` may be truncated without cutting through markup. */
function richTextCutOffsets(line: string): number[] {
  const cuts: number[] = [];
  let pos = 0;
  for (const token of tokenizeRichText(line)) {
    const end = pos + token.raw.length;
    if (token.atomic) cuts.push(end);
    else for (let i = pos + 1; i <= end; i++) cuts.push(i);
    pos = end;
  }
  return cuts;
}

/**
 * Word-wrap a text string to fit within `maxWidthMm` (preserving explicit `\n` breaks).
 * Sub/sup markup is never split across lines or cut by the ellipsis.
 */
export function wrapTextToWidthMm(
  text: string,
  fontSizePt: number,
  maxWidthMm: number,
  options: { bold?: boolean; maxLines?: number; ellipsis?: boolean } = {},
): string[] {
  const bold = options.bold ?? false;
  const maxLines = options.maxLines ?? 3;
  const ellipsis = options.ellipsis ?? true;
  const safeMaxW = Math.max(6, maxWidthMm);

  const fitSingleLine = (line: string): string => {
    if (!ellipsis || estimateTextWidthMm(line, fontSizePt, bold) <= safeMaxW) return line;
    const cuts = richTextCutOffsets(line);
    for (let i = cuts.length - 1; i > 0; i--) {
      const cand = `${line.slice(0, cuts[i]).trimEnd()}…`;
      if (estimateTextWidthMm(cand, fontSizePt, bold) <= safeMaxW) return cand;
    }
    const firstSlice = line.slice(0, cuts[0]);
    if (estimateTextWidthMm(`${firstSlice}…`, fontSizePt, bold) <= safeMaxW) {
      return `${firstSlice}…`;
    }
    // Single oversized atomic markup group (e.g. giant `_{...}`): truncate inside cleanly
    const plain = stripRichTextMarkup(line);
    for (let i = plain.length - 1; i >= 1; i--) {
      const cand = `${plain.slice(0, i).trimEnd()}…`;
      if (estimateTextWidthMm(cand, fontSizePt, bold) <= safeMaxW) return cand;
    }
    return `${plain.slice(0, 1)}…`;
  };

  const out: string[] = [];
  const paragraphs = text.split('\n');
  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    if (estimateTextWidthMm(trimmed, fontSizePt, bold) <= safeMaxW) {
      out.push(trimmed);
      continue;
    }
    const words = splitRichTextWords(trimmed);
    let current = '';
    for (const word of words) {
      const next = current ? `${current} ${word}` : word;
      if (!current || estimateTextWidthMm(next, fontSizePt, bold) <= safeMaxW) {
        current = next;
      } else {
        out.push(current);
        current = word;
      }
    }
    if (current) out.push(current);
  }

  if (out.length === 0) return [''];
  if (out.length <= maxLines) {
    return out.map((l) => fitSingleLine(l));
  }
  const head = out.slice(0, maxLines - 1).map((l) => fitSingleLine(l));
  const rest = out.slice(maxLines - 1).join(' ');
  head.push(fitSingleLine(rest));
  return head;
}

/**
 * Compute title font size, wrapped lines, and required top margin so titles never
 * overflow the artboard width (even on compact 57 mm Science 1-column panels).
 */
export function computeTitleLayout(
  title: string | undefined,
  widthMm: number,
  typo: TypographySpec,
): { lines: string[]; fontSizePt: number; marginTopMm: number } {
  if (!title || !title.trim()) {
    return { lines: [], fontSizePt: typo.titleSizePt, marginTopMm: 5.0 };
  }
  const clean = title.trim();
  const availW = Math.max(16, widthMm - 3.0);
  const fullW = estimateTextWidthMm(clean, typo.titleSizePt, true);
  if (fullW <= availW) {
    return { lines: [clean], fontSizePt: typo.titleSizePt, marginTopMm: 8.5 };
  }
  const minSinglePt = 6.5;
  const shrunkPt = Math.max(minSinglePt, typo.titleSizePt * (availW / fullW));
  if (estimateTextWidthMm(clean, shrunkPt, true) <= availW + 0.1) {
    return { lines: [clean], fontSizePt: shrunkPt, marginTopMm: 8.2 };
  }
  // Wrap onto 2 balanced lines at 6.5 pt (or 6.0 pt on very narrow panels)
  const wrapPt = widthMm < 65 ? 6.0 : 6.5;
  const lines = wrapTextToWidthMm(clean, wrapPt, availW, { bold: true, maxLines: 2, ellipsis: true });
  const marginTopMm = lines.length > 1 ? 11.0 : 8.2;
  return { lines, fontSizePt: wrapPt, marginTopMm };
}

/**
 * Render a plot title centered on the artboard (`doc.widthMm / 2`) with auto-shrink / 2-line wrap.
 */
export function renderPlotTitleToScene(
  doc: SceneDocument,
  title: string | undefined,
  typo: TypographySpec,
): void {
  const layout = computeTitleLayout(title, doc.widthMm, typo);
  if (layout.lines.length === 0) return;
  const annLayer = getOrCreateLayer(doc, 'annotations');
  const lineStep = layout.fontSizePt * PT_TO_MM * 1.25;
  const firstY = layout.lines.length > 1 ? 3.5 : 4.4;
  for (let i = 0; i < layout.lines.length; i++) {
    annLayer.nodes.push({
      kind: 'text',
      id: i === 0 ? 'plot-title' : `plot-title-line-${i + 1}`,
      x: doc.widthMm / 2,
      y: firstY + i * lineStep,
      text: layout.lines[i],
      fontFamily: typo.fontFamily,
      fontSizePt: layout.fontSizePt,
      fontWeight: 'bold',
      fill: typo.inkColor,
      textAnchor: 'middle',
      dataAttr: { role: 'plot-title' },
    });
  }
}

/**
 * Compute categorical X-axis label rotation & margin expansion whenever any
 * category label exceeds 90% of its horizontal slot width (`slotW * 0.90`).
 */
export function computeCategoryXLabelLayout(
  labels: readonly string[],
  approxPlotWidthMm: number,
  fontSizePt: number,
  maxHeightMm?: number,
): { rotateDeg: number; extraBottomMm: number; extraLeftMm: number; tickFontSizePt: number } {
  const n = Math.max(1, labels.length);
  const slotW = Math.max(4, approxPlotWidthMm / n);
  const maxLabelW = Math.max(0, ...labels.map((l) => estimateTextWidthMm(l, fontSizePt)));
  if (maxLabelW <= slotW * 0.9) {
    return { rotateDeg: 0, extraBottomMm: 0, extraLeftMm: 0, tickFontSizePt: fontSizePt };
  }
  const rotateDeg = -35;
  const rad = (35 * Math.PI) / 180;
  const sinA = Math.sin(rad);
  const cosA = Math.cos(rad);
  let tickFontSizePt = fontSizePt;
  let scaledMaxW = maxLabelW;
  let textH = tickFontSizePt * PT_TO_MM;
  let rotH = scaledMaxW * sinA + textH * cosA;
  if (maxHeightMm !== undefined && rotH > maxHeightMm * 0.32 && tickFontSizePt > 6.0) {
    const targetPt = Math.max(6.0, tickFontSizePt * ((maxHeightMm * 0.32) / Math.max(1, rotH)));
    tickFontSizePt = targetPt;
    scaledMaxW = Math.max(0, ...labels.map((l) => estimateTextWidthMm(l, tickFontSizePt)));
    textH = tickFontSizePt * PT_TO_MM;
    rotH = scaledMaxW * sinA + textH * cosA;
  }
  const extraBottomMm = Math.min(18, Math.max(4.5, rotH - textH + 1.5));
  const firstW = labels.length > 0 ? estimateTextWidthMm(labels[0], tickFontSizePt) : 0;
  const firstLeftTail = firstW * cosA - slotW * 0.5;
  const extraLeftMm = firstLeftTail > 0 ? Math.min(12, firstLeftTail + 1.2) : 0;
  return { rotateDeg, extraBottomMm, extraLeftMm, tickFontSizePt };
}

/**
 * Estimate number of vertical bracket tiers needed for a set of horizontal spans.
 */
export function estimateBracketTierCount(
  spans: ReadonlyArray<{ left: number; right: number }>,
  minHorizontalGapMm = 1.2,
): number {
  if (spans.length === 0) return 0;
  const sorted = [...spans]
    .map((s) => ({
      left: Math.min(s.left, s.right),
      right: Math.max(s.left, s.right),
      span: Math.abs(s.right - s.left),
    }))
    .sort((a, b) => a.span - b.span || a.left - b.left);
  const tierSpans: Array<Array<{ left: number; right: number }>> = [];
  for (const s of sorted) {
    let placedTier = -1;
    for (let t = 0; t < tierSpans.length; t++) {
      const collides = tierSpans[t].some(
        (prev) => s.left < prev.right + minHorizontalGapMm && s.right > prev.left - minHorizontalGapMm,
      );
      if (!collides) {
        placedTier = t;
        break;
      }
    }
    if (placedTier < 0) {
      tierSpans.push([{ left: s.left, right: s.right }]);
    } else {
      tierSpans[placedTier].push({ left: s.left, right: s.right });
    }
  }
  return tierSpans.length;
}

/** Format a numeric tick label crisply without floating point noise. */
export function formatTickNumber(val: number): string {
  if (!Number.isFinite(val)) return '';
  if (Math.abs(val) < 1e-12) return '0';
  const abs = Math.abs(val);
  if (abs >= 1e5 || (abs > 0 && abs < 1e-3)) {
    const exp = Math.floor(Math.log10(abs));
    const mant = val / Math.pow(10, exp);
    const mStr = Math.abs(mant - 1) < 1e-6 ? '' : `${Number(mant.toPrecision(3))}×`;
    return `${mStr}10^${exp}`;
  }
  const rounded = Number(val.toPrecision(6));
  return String(rounded).replace('-', '−');
}

/** Format a log10 exponent nicely (`10⁻⁹`, `10⁰`, etc. or numeric for small decades). */
export function formatLog10Label(val: number): string {
  if (val <= 0 || !Number.isFinite(val)) return '';
  const exp = Math.round(Math.log10(val));
  if (Math.abs(val - Math.pow(10, exp)) / val < 1e-4) {
    if (exp >= -2 && exp <= 3) {
      return String(Number(Math.pow(10, exp).toPrecision(4)));
    }
    return `10${toSuperscript(String(exp))}`;
  }
  return formatTickNumber(val);
}

const SUPERSCRIPT_MAP: Record<string, string> = {
  '-': '⁻',
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
};

export function toSuperscript(s: string): string {
  let out = '';
  for (const ch of s) {
    out += SUPERSCRIPT_MAP[ch] ?? ch;
  }
  return out;
}

/** Wilkinson / Heckbert nice number rounding (1, 2, 2.5, 5 × 10^k) per VISUAL_DESIGN_SPEC §3. */
export function niceNumber(range: number, round: boolean): number {
  if (!Number.isFinite(range) || range <= 0) return 1;
  const exp = Math.floor(Math.log10(range));
  const pow10 = Math.pow(10, exp);
  const frac = Number.isFinite(pow10) && pow10 > 0 ? range / pow10 : 1;
  let niceFrac: number;
  if (round) {
    if (frac < 1.5) niceFrac = 1;
    else if (frac < 2.25) niceFrac = 2;
    else if (frac < 3.5) niceFrac = 2.5;
    else if (frac < 7.5) niceFrac = 5;
    else niceFrac = 10;
  } else {
    if (frac <= 1) niceFrac = 1;
    else if (frac <= 2) niceFrac = 2;
    else if (frac <= 2.5) niceFrac = 2.5;
    else if (frac <= 5) niceFrac = 5;
    else niceFrac = 10;
  }
  const out = niceFrac * pow10;
  if (!Number.isFinite(out) || out <= 0) {
    return Math.min(Number.MAX_VALUE / 4, 5 * pow10);
  }
  return out;
}

/** Compute clean axis bounds and major tick values for a linear domain. */
export function computeNiceLinearTicks(
  rawMin: number,
  rawMax: number,
  targetTicks = 5,
  includeZero = false,
): { min: number; max: number; step: number; ticks: number[] } {
  let dMin = Number.isFinite(rawMin) ? rawMin : 0;
  let dMax = Number.isFinite(rawMax) ? rawMax : 1;
  if (dMin > dMax) {
    const tmp = dMin;
    dMin = dMax;
    dMax = tmp;
  }
  if (includeZero) {
    if (dMin > 0) dMin = 0;
    if (dMax < 0) dMax = 0;
  }

  const fallbackInterpolated = (lo: number, hi: number): { min: number; max: number; step: number; ticks: number[] } => {
    const n = Math.max(2, Math.min(targetTicks, 5));
    const ticks: number[] = [];
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const v = lo * (1 - t) + hi * t;
      const clean = Math.abs(v) < 1e-300 ? 0 : v;
      if (ticks.length === 0 || ticks[ticks.length - 1] !== clean) {
        ticks.push(clean);
      }
    }
    const halfStep = (hi / 2 - lo / 2) / Math.max(1, n - 1);
    const step = Number.isFinite(halfStep * 2) ? halfStep * 2 : halfStep;
    return { min: lo, max: hi, step: Math.max(1e-300, step), ticks };
  };

  const halfSpan = dMax / 2 - dMin / 2;
  if (halfSpan <= 0 || Math.abs(halfSpan) < 1e-12 * Math.max(1, Math.abs(dMin / 2), Math.abs(dMax / 2))) {
    const pad = Math.abs(dMin) > 0 ? Math.min(Number.MAX_VALUE / 8, Math.abs(dMin) * 0.2) : 1;
    const newMin = dMin >= 0 ? Math.max(0, dMin - pad) : dMin - pad;
    const newMax = dMax + pad;
    if (!Number.isFinite(newMin) || !Number.isFinite(newMax) || newMin === newMax) {
      return fallbackInterpolated(dMin, dMax === dMin ? dMax + 1 : dMax);
    }
    dMin = newMin;
    dMax = newMax;
  }

  const rawSpan = dMax - dMin;
  if (!Number.isFinite(rawSpan) || rawSpan > 1e305) {
    return fallbackInterpolated(dMin, dMax);
  }

  const step = niceNumber(rawSpan / Math.max(2, targetTicks - 1), true);
  if (!Number.isFinite(step) || step <= 0 || dMin + step === dMin || dMax - step === dMax) {
    return fallbackInterpolated(dMin, dMax);
  }

  let niceMin = Math.floor(dMin / step + 1e-9) * step;
  let niceMax = Math.ceil(dMax / step - 1e-9) * step;
  if (dMin >= 0 && niceMin < 0) niceMin = 0;

  if (
    !Number.isFinite(niceMin) ||
    !Number.isFinite(niceMax) ||
    !Number.isFinite(niceMax - niceMin) ||
    niceMax <= niceMin ||
    niceMin + step === niceMin
  ) {
    return fallbackInterpolated(dMin, dMax);
  }

  const ticks: number[] = [];
  const rawCount = Math.round((niceMax - niceMin) / step) + 1;
  const count = Math.min(25, Math.max(2, rawCount));
  for (let i = 0; i < count; i++) {
    const v = niceMin + i * step;
    if (!Number.isFinite(v)) continue;
    if (v <= niceMax + step * 1e-6) {
      const clean = Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(10));
      if (ticks.length === 0 || ticks[ticks.length - 1] !== clean) {
        ticks.push(clean);
      }
    }
  }
  if (ticks.length < 2) {
    return fallbackInterpolated(dMin, dMax);
  }
  return { min: niceMin, max: niceMax, step, ticks };
}

/**
 * Create a physical-mm AxisMapper supporting linear, log10, log2, and split axis breaks.
 * Note: For Y-axis in SVG coordinates (origin top-left), pass rangeStartMm = bottomY and rangeEndMm = topY.
 */
export function createAxisMapper(
  dataMin: number,
  dataMax: number,
  rangeStartMm: number,
  rangeEndMm: number,
  spec: SceneAxisSpec = {},
  targetTicks = 5,
): AxisMapper {
  const scale: AxisScaleType = spec.scale ?? 'linear';
  const effStartMm = spec.reverse ? rangeEndMm : rangeStartMm;
  const effEndMm = spec.reverse ? rangeStartMm : rangeEndMm;
  const spanMm = effEndMm - effStartMm;
  const dir = spanMm >= 0 ? 1 : -1;
  const absSpan = Math.abs(spanMm);

  const formatCustomTick = (v: number): string => {
    if (spec.tickFormat === 'integer') return String(Math.round(v)).replace('-', '−');
    if (spec.tickFormat === 'percent') return `${formatTickNumber(v)}%`;
    if (spec.tickFormat === 'scientific') {
      if (Math.abs(v) < 1e-15) return '0';
      const exp = Math.floor(Math.log10(Math.abs(v)));
      const mant = v / Math.pow(10, exp);
      return `${Number(mant.toPrecision(2)).toString().replace('-', '−')}×10${toSuperscript(String(exp))}`;
    }
    if (spec.tickFormat === 'power10' && v > 0) return formatLog10Label(v);
    return formatTickNumber(v);
  };

  if (scale === 'log10') {
    const hasExplicitMin = spec.min !== undefined && Number.isFinite(spec.min) && spec.min > 0;
    const hasExplicitMax = spec.max !== undefined && Number.isFinite(spec.max) && spec.max > 0;
    const safeDataMin = Number.isFinite(dataMin) && dataMin > 0 ? dataMin : undefined;
    const safeDataMax = Number.isFinite(dataMax) && dataMax > 0 ? dataMax : undefined;
    const posMin = Math.max(
      1e-300,
      hasExplicitMin ? spec.min! : (safeDataMin ?? (safeDataMax !== undefined ? safeDataMax / 100 : 1e-3)),
    );
    let posMax: number;
    if (hasExplicitMax && spec.max! > posMin) {
      posMax = spec.max!;
    } else if (safeDataMax !== undefined && safeDataMax > posMin) {
      posMax = safeDataMax;
    } else {
      posMax = posMin * 10;
    }
    const expMin = hasExplicitMin ? Math.log10(posMin) : Math.floor(Math.log10(posMin) + 1e-12);
    let expMax = hasExplicitMax ? Math.log10(posMax) : Math.ceil(Math.log10(posMax) - 1e-12);
    if (!hasExplicitMax && expMax <= expMin) expMax = expMin + 1;
    if (expMax <= expMin) expMax = expMin + 1e-6;
    const domMin = hasExplicitMin ? posMin : Math.pow(10, expMin);
    const domMax = hasExplicitMax ? posMax : Math.pow(10, expMax);
    const logSpan = Math.max(1e-9, expMax - expMin);

    const toMm = (val: number): number => {
      if (!Number.isFinite(val) || val <= 0) return effStartMm;
      const t = (Math.log10(val) - expMin) / logSpan;
      const clampedT = Number.isFinite(t) ? Math.max(-10, Math.min(10, t)) : 0;
      return effStartMm + clampedT * spanMm;
    };

    const ticks: ComputedTick[] = [];
    const eStart = Math.ceil(expMin - 1e-9);
    const eEnd = Math.floor(expMax + 1e-9);
    if (eStart <= eEnd) {
      const decadeStep = Math.max(1, Math.ceil((eEnd - eStart) / Math.max(3, targetTicks)));
      for (let e = eStart; e <= eEnd; e++) {
        const val = Math.pow(10, e);
        const isMajor = (e - eStart) % decadeStep === 0;
        ticks.push({
          value: val,
          positionMm: toMm(val),
          label: isMajor ? formatLog10Label(val) : '',
          major: isMajor,
        });
        if (spec.showMinorTicks !== false && e < eEnd && eEnd - eStart <= 6) {
          for (let m = 2; m <= 9; m++) {
            const mv = m * val;
            if (mv <= domMax * 1.0001) {
              ticks.push({
                value: mv,
                positionMm: toMm(mv),
                label: '',
                major: false,
              });
            }
          }
        }
      }
      // Also emit sub-decade ticks below eStart or above eEnd if explicit bounds lie mid-decade
      if (hasExplicitMin && domMin < Math.pow(10, eStart) * (1 - 1e-6)) {
        ticks.unshift({
          value: domMin,
          positionMm: toMm(domMin),
          label: formatCustomTick(domMin),
          major: true,
        });
      }
      if (hasExplicitMax && domMax > Math.pow(10, eEnd) * (1 + 1e-6)) {
        ticks.push({
          value: domMax,
          positionMm: toMm(domMax),
          label: formatCustomTick(domMax),
          major: true,
        });
      }
    } else {
      // Sub-decade explicit range (e.g., min = 2, max = 5)
      const subNice = computeNiceLinearTicks(domMin, domMax, Math.min(5, targetTicks), false);
      const subVals = subNice.ticks.filter((v) => v >= domMin * (1 - 1e-9) && v <= domMax * (1 + 1e-9));
      const finalVals = subVals.length >= 2 ? subVals : [domMin, domMax];
      for (const v of finalVals) {
        ticks.push({
          value: v,
          positionMm: toMm(v),
          label: formatCustomTick(v),
          major: true,
        });
      }
    }
    return {
      scale,
      domainMin: domMin,
      domainMax: domMax,
      rangeStartMm: effStartMm,
      rangeEndMm: effEndMm,
      toMm,
      ticks,
    };
  }

  if (scale === 'log2') {
    const hasExplicitMin = spec.min !== undefined && Number.isFinite(spec.min) && spec.min > 0;
    const hasExplicitMax = spec.max !== undefined && Number.isFinite(spec.max) && spec.max > 0;
    const safeDataMin = Number.isFinite(dataMin) && dataMin > 0 ? dataMin : undefined;
    const safeDataMax = Number.isFinite(dataMax) && dataMax > 0 ? dataMax : undefined;
    const posMin = Math.max(
      1e-300,
      hasExplicitMin ? spec.min! : (safeDataMin ?? (safeDataMax !== undefined ? safeDataMax / 16 : 1)),
    );
    let posMax: number;
    if (hasExplicitMax && spec.max! > posMin) {
      posMax = spec.max!;
    } else if (safeDataMax !== undefined && safeDataMax > posMin) {
      posMax = safeDataMax;
    } else {
      posMax = posMin * 2;
    }
    const expMin = hasExplicitMin ? Math.log2(posMin) : Math.floor(Math.log2(posMin) + 1e-12);
    let expMax = hasExplicitMax ? Math.log2(posMax) : Math.ceil(Math.log2(posMax) - 1e-12);
    if (!hasExplicitMax && expMax <= expMin) expMax = expMin + 1;
    if (expMax <= expMin) expMax = expMin + 1e-6;
    const domMin = hasExplicitMin ? posMin : Math.pow(2, expMin);
    const domMax = hasExplicitMax ? posMax : Math.pow(2, expMax);
    const logSpan = Math.max(1e-9, expMax - expMin);
    const toMm = (val: number): number => {
      if (!Number.isFinite(val) || val <= 0) return effStartMm;
      const t = (Math.log2(val) - expMin) / logSpan;
      const clampedT = Number.isFinite(t) ? Math.max(-10, Math.min(10, t)) : 0;
      return effStartMm + clampedT * spanMm;
    };
    const ticks: ComputedTick[] = [];
    const eStart = Math.ceil(expMin - 1e-9);
    const eEnd = Math.floor(expMax + 1e-9);
    if (eStart <= eEnd) {
      const step = Math.max(1, Math.ceil((eEnd - eStart) / Math.max(3, targetTicks)));
      for (let e = eStart; e <= eEnd; e += step) {
        const val = Math.pow(2, e);
        ticks.push({
          value: val,
          positionMm: toMm(val),
          label: formatCustomTick(val),
          major: true,
        });
      }
    } else {
      for (const v of [domMin, domMax]) {
        ticks.push({ value: v, positionMm: toMm(v), label: formatCustomTick(v), major: true });
      }
    }
    return { scale, domainMin: domMin, domainMax: domMax, rangeStartMm: effStartMm, rangeEndMm: effEndMm, toMm, ticks };
  }

  if (scale === 'ln') {
    const hasExplicitMin = spec.min !== undefined && Number.isFinite(spec.min) && spec.min > 0;
    const hasExplicitMax = spec.max !== undefined && Number.isFinite(spec.max) && spec.max > 0;
    const safeDataMin = Number.isFinite(dataMin) && dataMin > 0 ? dataMin : undefined;
    const safeDataMax = Number.isFinite(dataMax) && dataMax > 0 ? dataMax : undefined;
    const posMin = Math.max(
      1e-300,
      hasExplicitMin ? spec.min! : (safeDataMin ?? (safeDataMax !== undefined ? safeDataMax / Math.exp(4) : 1)),
    );
    let posMax: number;
    if (hasExplicitMax && spec.max! > posMin) {
      posMax = spec.max!;
    } else if (safeDataMax !== undefined && safeDataMax > posMin) {
      posMax = safeDataMax;
    } else {
      posMax = posMin * Math.E;
    }
    const lnMin = hasExplicitMin ? Math.log(posMin) : Math.floor(Math.log(posMin) + 1e-12);
    let lnMax = hasExplicitMax ? Math.log(posMax) : Math.ceil(Math.log(posMax) - 1e-12);
    if (!hasExplicitMax && lnMax <= lnMin) lnMax = lnMin + 1;
    if (lnMax <= lnMin) lnMax = lnMin + 1e-6;
    const domMin = hasExplicitMin ? posMin : Math.exp(lnMin);
    const domMax = hasExplicitMax ? posMax : Math.exp(lnMax);
    const logSpan = Math.max(1e-9, lnMax - lnMin);
    const toMm = (val: number): number => {
      if (!Number.isFinite(val) || val <= 0) return effStartMm;
      const t = (Math.log(val) - lnMin) / logSpan;
      const clampedT = Number.isFinite(t) ? Math.max(-10, Math.min(10, t)) : 0;
      return effStartMm + clampedT * spanMm;
    };
    const ticks: ComputedTick[] = [];
    const eStart = Math.ceil(lnMin - 1e-9);
    const eEnd = Math.floor(lnMax + 1e-9);
    if (eStart <= eEnd) {
      const step = Math.max(1, Math.ceil((eEnd - eStart) / Math.max(3, targetTicks)));
      for (let e = eStart; e <= eEnd; e += step) {
        const val = Math.exp(e);
        ticks.push({
          value: val,
          positionMm: toMm(val),
          label: `e${toSuperscript(String(e))}`,
          major: true,
        });
      }
    } else {
      for (const v of [domMin, domMax]) {
        ticks.push({ value: v, positionMm: toMm(v), label: formatCustomTick(v), major: true });
      }
    }
    return { scale, domainMin: domMin, domainMax: domMax, rangeStartMm: effStartMm, rangeEndMm: effEndMm, toMm, ticks };
  }

  // Linear scale (with optional split axis break!)
  const effIncludeZero =
    (spec.includeZero ?? false) &&
    (spec.min === undefined || spec.min <= 0) &&
    (spec.max === undefined || spec.max >= 0);
  const nice = computeNiceLinearTicks(
    spec.min ?? dataMin,
    spec.max ?? dataMax,
    targetTicks,
    effIncludeZero,
  );
  const domMin = spec.min ?? nice.min;
  const domMax = spec.max ?? nice.max;

  const brk = spec.axisBreak;
  if (brk && brk.start > domMin && brk.end < domMax && brk.end > brk.start) {
    const gapMm = Math.min(absSpan * 0.12, brk.gapMm ?? 2.2);
    const lowerFrac = Math.max(0.15, Math.min(0.85, brk.lowerFraction ?? 0.34));
    const usableSpan = Math.max(1, absSpan - gapMm);
    const lowerSpan = usableSpan * lowerFrac;
    const upperSpan = usableSpan - lowerSpan;
    const lowerEndMm = effStartMm + dir * lowerSpan;
    const upperStartMm = lowerEndMm + dir * gapMm;

    const toMm = (val: number): number => {
      if (!Number.isFinite(val)) return effStartMm;
      if (val <= brk.start) {
        const t = (val - domMin) / Math.max(1e-12, brk.start - domMin);
        return effStartMm + dir * t * lowerSpan;
      }
      if (val >= brk.end) {
        const t = (val - brk.end) / Math.max(1e-12, domMax - brk.end);
        return upperStartMm + dir * t * upperSpan;
      }
      // Inside gap: snap to midpoint
      return lowerEndMm + dir * (gapMm / 2);
    };

    const lowTicks = computeNiceLinearTicks(domMin, brk.start, 3, false);
    const highTicks = computeNiceLinearTicks(brk.end, domMax, 4, false);
    const ticks: ComputedTick[] = [];
    for (const v of lowTicks.ticks) {
      if (v >= domMin - 1e-9 && v <= brk.start + 1e-9) {
        ticks.push({ value: v, positionMm: toMm(v), label: formatCustomTick(v), major: true });
      }
    }
    for (const v of highTicks.ticks) {
      if (v >= brk.end - 1e-9 && v <= domMax + 1e-9) {
        ticks.push({ value: v, positionMm: toMm(v), label: formatCustomTick(v), major: true });
      }
    }
    return {
      scale: 'linear',
      domainMin: domMin,
      domainMax: domMax,
      rangeStartMm: effStartMm,
      rangeEndMm: effEndMm,
      axisBreak: brk,
      toMm,
      ticks,
      breakSlashMm: [lowerEndMm, upperStartMm],
    };
  }

  const rawDomSpan = domMax - domMin;
  const useHalfScale = !Number.isFinite(rawDomSpan);
  const halfDomSpan = Math.max(1e-300, domMax / 2 - domMin / 2);
  const domSpan = useHalfScale ? halfDomSpan : Math.max(1e-300, rawDomSpan);
  const toMm = (val: number): number => {
    if (!Number.isFinite(val)) return effStartMm;
    const t = useHalfScale
      ? (val / 2 - domMin / 2) / halfDomSpan
      : (val - domMin) / domSpan;
    const clampedT = Number.isFinite(t) ? Math.max(-10, Math.min(10, t)) : 0;
    return effStartMm + clampedT * spanMm;
  };

  const tol = useHalfScale ? 0 : Math.max(1e-9, Math.abs(domSpan) * 1e-9);
  let stepTicks: number[] | undefined;
  if (
    !spec.explicitTicks &&
    spec.tickStep !== undefined &&
    Number.isFinite(spec.tickStep) &&
    spec.tickStep > 0 &&
    !useHalfScale
  ) {
    const startK = Math.ceil((domMin - tol) / spec.tickStep);
    const endK = Math.floor((domMax + tol) / spec.tickStep);
    if (endK >= startK && endK - startK <= 200) {
      stepTicks = [];
      for (let k = startK; k <= endK; k++) {
        const raw = k * spec.tickStep;
        const clean = Math.abs(raw) < spec.tickStep * 1e-9 ? 0 : Number(raw.toPrecision(10));
        if (stepTicks.length === 0 || stepTicks[stepTicks.length - 1] !== clean) {
          stepTicks.push(clean);
        }
      }
    }
  }
  const majorValues =
    spec.explicitTicks ??
    (stepTicks && stepTicks.length >= 2 ? stepTicks : nice.ticks.filter((v) => v >= domMin - tol && v <= domMax + tol));
  const ticks: ComputedTick[] = [];
  let lastMajorPosMm: number | null = null;
  for (const v of majorValues) {
    const posMm = toMm(v);
    if (!Number.isFinite(posMm)) continue;
    if (lastMajorPosMm !== null && Math.abs(posMm - lastMajorPosMm) < 0.15) continue;
    lastMajorPosMm = posMm;
    ticks.push({
      value: v,
      positionMm: posMm,
      label: formatCustomTick(v),
      major: true,
    });
  }

  if (spec.showMinorTicks && majorValues.length >= 2) {
    for (let i = 0; i < majorValues.length - 1; i++) {
      const mid = majorValues[i] * 0.5 + majorValues[i + 1] * 0.5;
      const posMm = toMm(mid);
      if (!Number.isFinite(posMm)) continue;
      ticks.push({
        value: mid,
        positionMm: posMm,
        label: '',
        major: false,
      });
    }
  }

  return {
    scale: 'linear',
    domainMin: domMin,
    domainMax: domMax,
    rangeStartMm: effStartMm,
    rangeEndMm: effEndMm,
    toMm,
    ticks,
  };
}

/**
 * Render clean publication L-axes (X bottom, Y left) with `stroke-linecap="square"`
 * so the bottom-left origin corner never notches in Adobe Illustrator / Figma.
 */
export function renderAxesToScene(
  doc: SceneDocument,
  box: PlotBoxMm,
  xAxis: AxisMapper | null,
  yAxis: AxisMapper,
  xSpec: SceneAxisSpec,
  ySpec: SceneAxisSpec,
  typo: TypographySpec,
  options: {
    xCategories?: Array<{ label: string; xMm: number }>;
    rotateXLabelsDeg?: number;
    xTickFontSizePt?: number;
    hideBottomAxisLine?: boolean;
  } = {},
): void {
  const gridLayer = getOrCreateLayer(doc, 'grid');
  const axesLayer = getOrCreateLayer(doc, 'axes');
  const tickLen = ySpec.tickLengthMm ?? 3 * PT_TO_MM; // 3 pt outward per VISUAL_DESIGN_SPEC §3
  const minorTickLen = tickLen * 0.5;                // 1.5 pt outward
  const minorTickWidth = 0.5 * PT_TO_MM;
  const bottomY = box.y + box.height;

  // Optional grid lines (subtle, behind everything)
  if (ySpec.showGrid) {
    for (const t of yAxis.ticks) {
      if (!t.major) continue;
      if (t.positionMm < box.y - 0.1 || t.positionMm > bottomY + 0.1) continue;
      gridLayer.nodes.push({
        kind: 'line',
        x1: box.x,
        y1: t.positionMm,
        x2: box.x + box.width,
        y2: t.positionMm,
        stroke: typo.gridColor,
        strokeWidth: 0.18,
      });
    }
  }
  if (xSpec.showGrid && xAxis) {
    for (const t of xAxis.ticks) {
      if (!t.major) continue;
      if (t.positionMm < box.x - 0.1 || t.positionMm > box.x + box.width + 0.1) continue;
      gridLayer.nodes.push({
        kind: 'line',
        x1: t.positionMm,
        y1: box.y,
        x2: t.positionMm,
        y2: bottomY,
        stroke: typo.gridColor,
        strokeWidth: 0.18,
      });
    }
  }

  // Y-axis spine (supports axis break gap + diagonal slash marks, respecting reverse!)
  if (yAxis.breakSlashMm) {
    const [lowY, highY] = yAxis.breakSlashMm;
    axesLayer.nodes.push(
      {
        kind: 'line',
        id: 'axis-y-lower',
        x1: box.x,
        y1: yAxis.rangeStartMm,
        x2: box.x,
        y2: lowY,
        stroke: typo.inkColor,
        strokeWidth: typo.axisLineWidthMm,
        strokeLinecap: 'square',
      },
      {
        kind: 'line',
        id: 'axis-y-upper',
        x1: box.x,
        y1: highY,
        x2: box.x,
        y2: yAxis.rangeEndMm,
        stroke: typo.inkColor,
        strokeWidth: typo.axisLineWidthMm,
        strokeLinecap: 'square',
      },
      // Double break slashes
      {
        kind: 'line',
        x1: box.x - 1.2,
        y1: lowY + 0.7,
        x2: box.x + 1.2,
        y2: lowY - 0.7,
        stroke: typo.inkColor,
        strokeWidth: typo.axisLineWidthMm,
      },
      {
        kind: 'line',
        x1: box.x - 1.2,
        y1: highY + 0.7,
        x2: box.x + 1.2,
        y2: highY - 0.7,
        stroke: typo.inkColor,
        strokeWidth: typo.axisLineWidthMm,
      },
    );
  } else {
    axesLayer.nodes.push({
      kind: 'line',
      id: 'axis-y',
      x1: box.x,
      y1: box.y,
      x2: box.x,
      y2: bottomY,
      stroke: typo.inkColor,
      strokeWidth: typo.axisLineWidthMm,
      strokeLinecap: 'square',
    });
  }

  // X-axis spine
  if (!options.hideBottomAxisLine) {
    if (xAxis?.breakSlashMm) {
      const [lowX, highX] = xAxis.breakSlashMm;
      axesLayer.nodes.push(
        {
          kind: 'line',
          id: 'axis-x-lower',
          x1: xAxis.rangeStartMm,
          y1: bottomY,
          x2: lowX,
          y2: bottomY,
          stroke: typo.inkColor,
          strokeWidth: typo.axisLineWidthMm,
          strokeLinecap: 'square',
        },
        {
          kind: 'line',
          id: 'axis-x-upper',
          x1: highX,
          y1: bottomY,
          x2: xAxis.rangeEndMm,
          y2: bottomY,
          stroke: typo.inkColor,
          strokeWidth: typo.axisLineWidthMm,
          strokeLinecap: 'square',
        },
        {
          kind: 'line',
          x1: lowX - 0.7,
          y1: bottomY + 1.2,
          x2: lowX + 0.7,
          y2: bottomY - 1.2,
          stroke: typo.inkColor,
          strokeWidth: typo.axisLineWidthMm,
        },
        {
          kind: 'line',
          x1: highX - 0.7,
          y1: bottomY + 1.2,
          x2: highX + 0.7,
          y2: bottomY - 1.2,
          stroke: typo.inkColor,
          strokeWidth: typo.axisLineWidthMm,
        },
      );
    } else {
      axesLayer.nodes.push({
        kind: 'line',
        id: 'axis-x',
        x1: box.x,
        y1: bottomY,
        x2: box.x + box.width,
        y2: bottomY,
        stroke: typo.inkColor,
        strokeWidth: typo.axisLineWidthMm,
        strokeLinecap: 'square',
      });
    }
  }

  // Y ticks & labels
  let maxYTickWidthMm = 0;
  for (const t of yAxis.ticks) {
    if (t.positionMm < box.y - 0.25 || t.positionMm > bottomY + 0.25) continue;
    const len = t.major ? tickLen : minorTickLen;
    axesLayer.nodes.push({
      kind: 'line',
      x1: box.x - len,
      y1: t.positionMm,
      x2: box.x,
      y2: t.positionMm,
      stroke: typo.inkColor,
      strokeWidth: t.major ? typo.axisLineWidthMm : minorTickWidth,
      strokeLinecap: 'butt',
    });
    if (t.major && t.label) {
      maxYTickWidthMm = Math.max(
        maxYTickWidthMm,
        estimateTextWidthMm(t.label, typo.tickLabelSizePt),
      );
      axesLayer.nodes.push({
        kind: 'text',
        x: box.x - tickLen - 1.1,
        y: t.positionMm,
        text: t.label,
        fontFamily: typo.fontFamily,
        fontSizePt: typo.tickLabelSizePt,
        fill: typo.inkColor,
        textAnchor: 'end',
        dominantBaseline: 'central',
      });
    }
  }

  // Y-axis title (rotated -90 deg), auto-shrunk / wrapped so it never pokes above y=0 or hits the plot title
  if (ySpec.label) {
    const labelText = ySpec.unit ? `${ySpec.label} (${ySpec.unit})` : ySpec.label;
    const topBound = Math.max(1.5, box.y - 0.5);
    const botBound = Math.min(doc.heightMm - 1.5, box.y + box.height + 1.5);
    const availH = Math.max(10, botBound - topBound);
    const yTitleY = (topBound + botBound) / 2;

    let yTitlePt = typo.axisTitleSizePt;
    let yLines = [labelText];
    const fullW = estimateTextWidthMm(labelText, yTitlePt, true);
    if (fullW > availH) {
      const shrunkPt = Math.max(6.0, yTitlePt * (availH / fullW));
      if (estimateTextWidthMm(labelText, shrunkPt, true) <= availH + 0.2) {
        yTitlePt = shrunkPt;
      } else {
        yTitlePt = 6.0;
        yLines = wrapTextToWidthMm(labelText, yTitlePt, availH, { bold: true, maxLines: 2, ellipsis: true });
      }
    }

    const lineStepMm = yTitlePt * PT_TO_MM * 1.15;
    const halfSpanX = ((yLines.length - 1) * lineStepMm) / 2;
    const baseTitleX = Math.max(
      yTitlePt * PT_TO_MM * 0.7 + halfSpanX + 0.5,
      box.x - tickLen - maxYTickWidthMm - 3.0,
    );

    for (let li = 0; li < yLines.length; li++) {
      const lineX = baseTitleX - halfSpanX + li * lineStepMm;
      axesLayer.nodes.push({
        kind: 'text',
        id: li === 0 ? 'axis-y-title' : `axis-y-title-line-${li + 1}`,
        x: lineX,
        y: yTitleY,
        text: yLines[li],
        fontFamily: typo.fontFamily,
        fontSizePt: yTitlePt,
        fontWeight: 'bold',
        fill: typo.inkColor,
        textAnchor: 'middle',
        dominantBaseline: 'central',
        rotateDeg: -90,
        dataAttr: { role: 'axis-y-title' },
      });
    }
  }

  // X ticks & labels (numeric or categorical)
  const xTickFontPt = options.xTickFontSizePt ?? typo.tickLabelSizePt;
  const xTickBaselineY = bottomY + tickLen + xTickFontPt * PT_TO_MM * 1.15 + 0.5;
  let xLabelBottomY = xTickBaselineY;
  if (options.xCategories && options.xCategories.length > 0) {
    const rot = options.rotateXLabelsDeg ?? 0;
    const rad = (Math.abs(rot) * Math.PI) / 180;
    let maxCatW = 0;
    for (const cat of options.xCategories) {
      maxCatW = Math.max(maxCatW, estimateTextWidthMm(cat.label, xTickFontPt));
      axesLayer.nodes.push({
        kind: 'line',
        x1: cat.xMm,
        y1: bottomY,
        x2: cat.xMm,
        y2: bottomY + tickLen,
        stroke: typo.inkColor,
        strokeWidth: typo.axisLineWidthMm,
      });
      axesLayer.nodes.push({
        kind: 'text',
        x: cat.xMm,
        y: rot ? bottomY + tickLen + 1.4 : xTickBaselineY,
        text: cat.label,
        fontFamily: typo.fontFamily,
        fontSizePt: xTickFontPt,
        fill: typo.inkColor,
        textAnchor: rot < 0 ? 'end' : rot > 0 ? 'start' : 'middle',
        dominantBaseline: rot ? 'hanging' : 'auto',
        rotateDeg: rot || undefined,
      });
    }
    if (rot !== 0) {
      xLabelBottomY =
        bottomY + tickLen + 1.4 + maxCatW * Math.sin(rad) + xTickFontPt * PT_TO_MM * Math.cos(rad);
    }
  } else if (xAxis) {
    for (const t of xAxis.ticks) {
      if (t.positionMm < box.x - 0.25 || t.positionMm > box.x + box.width + 0.25) continue;
      const len = t.major ? tickLen : minorTickLen;
      axesLayer.nodes.push({
        kind: 'line',
        x1: t.positionMm,
        y1: bottomY,
        x2: t.positionMm,
        y2: bottomY + len,
        stroke: typo.inkColor,
        strokeWidth: t.major ? typo.axisLineWidthMm : minorTickWidth,
      });
      if (t.major && t.label) {
        axesLayer.nodes.push({
          kind: 'text',
          x: t.positionMm,
          y: xTickBaselineY,
          text: t.label,
          fontFamily: typo.fontFamily,
          fontSizePt: typo.tickLabelSizePt,
          fill: typo.inkColor,
          textAnchor: 'middle',
        });
      }
    }
  }

  // X-axis title (auto-shrunk and centered within artboard bounds so it never overflows)
  if (xSpec.label) {
    const labelText = xSpec.unit ? `${xSpec.label} (${xSpec.unit})` : xSpec.label;
    const extraOffset = options.rotateXLabelsDeg ? 2.4 : 4.2;
    const xTitleY = Math.min(
      doc.heightMm - 1.5,
      xLabelBottomY + extraOffset,
    );
    const maxTitleW = Math.max(16, doc.widthMm - 3.0);
    let xTitlePt = typo.axisTitleSizePt;
    const rawW = estimateTextWidthMm(labelText, xTitlePt, true);
    if (rawW > maxTitleW) {
      xTitlePt = Math.max(6.0, xTitlePt * (maxTitleW / rawW));
    }
    const finalW = estimateTextWidthMm(labelText, xTitlePt, true);
    const idealX = box.x + box.width / 2;
    const clampedX = Math.max(
      finalW / 2 + 1.2,
      Math.min(doc.widthMm - finalW / 2 - 1.2, idealX),
    );
    axesLayer.nodes.push({
      kind: 'text',
      id: 'axis-x-title',
      x: clampedX,
      y: xTitleY,
      text: labelText,
      fontFamily: typo.fontFamily,
      fontSizePt: xTitlePt,
      fontWeight: 'bold',
      fill: typo.inkColor,
      textAnchor: 'middle',
      dataAttr: { role: 'axis-x-title' },
    });
  }
}

/** Format a numeric p-value with 3 significant digits and scientific notation for tiny values (never zero). */
export function formatExactPValue(pValue: number): string {
  if (!Number.isFinite(pValue)) return 'p = NA';
  if (pValue <= 0) return 'p < 1e−300';
  if (pValue < 1e-4) {
    const exp = Math.floor(Math.log10(pValue));
    const mant = pValue / Math.pow(10, exp);
    return `p = ${mant.toFixed(2)}×10${toSuperscript(String(exp))}`;
  }
  return `p = ${Number(pValue.toPrecision(3))}`;
}

/** Format a p-value according to publication significance style. */
export function formatPValueLabel(
  pValue: number,
  style: 'stars' | 'exact' | 'exact_p' | 'both' = 'exact',
): string {
  if (!Number.isFinite(pValue)) return 'ns';
  let stars = 'ns';
  if (pValue < 0.0001) stars = '****';
  else if (pValue < 0.001) stars = '***';
  else if (pValue < 0.01) stars = '**';
  else if (pValue < 0.05) stars = '*';

  if (style === 'stars') return stars;
  const exact = formatExactPValue(pValue);
  if (style === 'exact' || style === 'exact_p') return exact;
  return stars === 'ns' ? `ns (${exact})` : `${stars} (${exact})`;
}

export interface SignificanceBracketInput {
  id: string;
  /** Left endpoint x in mm */
  x1Mm: number;
  /** Right endpoint x in mm */
  x2Mm: number;
  /** Top of underlying data between x1 and x2 (smaller yMm = higher on canvas) */
  dataTopYMm: number;
  pValue?: number;
  label?: string;
  labelStyle?: 'stars' | 'exact' | 'exact_p' | 'both';
  /** Direct-manipulation user override in mm (from InteractiveCanvas dragging) */
  overrideYMm?: number;
  /** Optional direct-manipulation horizontal offset for label in mm */
  overrideLabelOffsetXMm?: number;
  /** Optional override for left/right foot lengths in mm */
  tipLengthMm?: number;
}

export interface PlacedSignificanceBracket {
  id: string;
  x1Mm: number;
  x2Mm: number;
  yMm: number;
  tipLengthMm: number;
  label: string;
  labelXMm: number;
  labelYMm: number;
  tier: number;
}

/**
 * Automatic Collision-Free Significance Bracket Stacking Algorithm.
 *
 * Sorts brackets shortest-span-first (standard Prism / ggsignif visual hierarchy),
 * greedily places each bracket at the lowest non-overlapping tier above the
 * underlying data envelope, and honors any user direct-manipulation `overrideYMm`.
 */
export function layoutSignificanceBrackets(
  inputs: readonly SignificanceBracketInput[],
  options: {
    baseClearanceMm?: number;
    tierStepMm?: number;
    tipLengthMm?: number;
    minHorizontalGapMm?: number;
    minTopYMm?: number;
  } = {},
): PlacedSignificanceBracket[] {
  const baseClearance = options.baseClearanceMm ?? 2.6;
  const tierStep = options.tierStepMm ?? 4.6;
  const defaultTip = options.tipLengthMm ?? 1.4;
  const hGap = options.minHorizontalGapMm ?? 1.2;
  const minTopY = options.minTopYMm ?? 4.0;

  // Normalize x1 <= x2 and sort shortest span first, then left-to-right
  const sorted = inputs
    .map((b) => ({
      ...b,
      left: Math.min(b.x1Mm, b.x2Mm),
      right: Math.max(b.x1Mm, b.x2Mm),
      span: Math.abs(b.x2Mm - b.x1Mm),
    }))
    .sort((a, b) => a.span - b.span || a.left - b.left);

  const runStackPass = (clearance: number, step: number): PlacedSignificanceBracket[] => {
    const placed: PlacedSignificanceBracket[] = [];
    for (const item of sorted) {
      const label =
        item.label ??
        (item.pValue !== undefined
          ? formatPValueLabel(item.pValue, item.labelStyle ?? 'stars')
          : '*');
      const tip = item.tipLengthMm ?? defaultTip;

      let yMm: number;
      let tier = 0;

      if (item.overrideYMm !== undefined && Number.isFinite(item.overrideYMm)) {
        yMm = Math.max(minTopY, item.overrideYMm);
      } else {
        yMm = item.dataTopYMm - clearance;
        let collides = true;
        let guard = 0;
        while (collides && guard < 24) {
          collides = false;
          for (const prev of placed) {
            const horizOverlap =
              item.left < prev.x2Mm + hGap && item.right > prev.x1Mm - hGap;
            if (!horizOverlap) continue;
            const vertOverlap = Math.abs(yMm - prev.yMm) < step - 0.1;
            if (vertOverlap || (yMm >= prev.yMm - step + 0.1 && yMm <= prev.yMm + step - 0.1)) {
              yMm = prev.yMm - step;
              tier = Math.max(tier + 1, prev.tier + 1);
              collides = true;
              break;
            }
          }
          guard++;
        }
      }

      const labelXMm = (item.left + item.right) / 2 + (item.overrideLabelOffsetXMm ?? 0);
      const labelYMm = yMm - 1.0;

      placed.push({
        id: item.id,
        x1Mm: item.left,
        x2Mm: item.right,
        yMm,
        tipLengthMm: tip,
        label,
        labelXMm,
        labelYMm,
        tier,
      });
    }
    return placed;
  };

  let placed = runStackPass(baseClearance, tierStep);

  // If stacked brackets rose above minTopY, dynamically tighten tierStep & baseClearance
  // rather than clamping upper tiers onto identical minTopY (which causes overlapping text).
  const autoPlaced = placed.filter((_, idx) => sorted[idx].overrideYMm === undefined);
  if (autoPlaced.length > 0) {
    const minUnclampedY = Math.min(...autoPlaced.map((b) => b.yMm));
    if (minUnclampedY < minTopY) {
      const maxTier = Math.max(0, ...autoPlaced.map((b) => b.tier));
      if (maxTier === 0) {
        for (let i = 0; i < placed.length; i++) {
          if (sorted[i].overrideYMm === undefined && placed[i].yMm < minTopY) {
            placed[i].yMm = minTopY;
            placed[i].labelYMm = minTopY - 1.0;
          }
        }
      } else {
        const tier0AnchorY = Math.min(
          ...autoPlaced.filter((b) => b.tier === 0).map((b) => b.yMm),
        );
        const relaxedClearance = Math.min(baseClearance, 1.8);
        const anchorBoost = baseClearance - relaxedClearance;
        const availSpan = Math.max(0, tier0AnchorY + anchorBoost - minTopY);
        const minSafeStep = 3.2;
        const tightenedStep = Math.max(minSafeStep, Math.min(tierStep, availSpan / maxTier));
        placed = runStackPass(relaxedClearance, tightenedStep);
        // Never collapse distinct overlapping tiers onto the exact same Y coordinate:
        // if even tightenedStep slightly exceeds minTopY, shift the entire auto stack down
        // slightly (up to 1.2 mm) while preserving strict >= minSafeStep separation.
        const newMinY = Math.min(
          ...placed.filter((_, idx) => sorted[idx].overrideYMm === undefined).map((b) => b.yMm),
        );
        if (newMinY < minTopY) {
          const shiftDown = Math.min(1.2, minTopY - newMinY);
          for (let i = 0; i < placed.length; i++) {
            if (sorted[i].overrideYMm === undefined) {
              placed[i].yMm += shiftDown;
              placed[i].labelYMm = placed[i].yMm - 1.0;
            }
          }
        }
      }
    }
  }

  return placed;
}

function shiftSceneNodeY(node: SceneNode, dy: number): void {
  switch (node.kind) {
    case 'rect':
      node.y += dy;
      break;
    case 'line':
      node.y1 += dy;
      node.y2 += dy;
      break;
    case 'circle':
      node.cy += dy;
      break;
    case 'polyline':
    case 'polygon':
      node.points = node.points.map(([x, y]) => [x, y + dy] as const);
      break;
    case 'path':
      node.commands = node.commands.map((cmd) => {
        switch (cmd.op) {
          case 'M':
          case 'L':
            return { ...cmd, y: cmd.y + dy };
          case 'Q':
            return { ...cmd, y1: cmd.y1 + dy, y: cmd.y + dy };
          case 'C':
            return { ...cmd, y1: cmd.y1 + dy, y2: cmd.y2 + dy, y: cmd.y + dy };
          case 'Z':
            return cmd;
        }
      });
      break;
    case 'text':
      if (node.dataAttr?.role === 'plot-title') return;
      node.y += dy;
      break;
    case 'group':
      if (node.dataAttr?.yMm !== undefined) {
        const prevY = Number(node.dataAttr.yMm);
        if (Number.isFinite(prevY)) {
          node.dataAttr.yMm = String(Math.round((prevY + dy) * 100) / 100);
        }
      }
      if (node.translateY !== undefined) {
        node.translateY += dy;
      } else {
        for (const child of node.children) {
          shiftSceneNodeY(child, dy);
        }
      }
      break;
  }
}

/** Render placed significance brackets onto the semantic `brackets` layer. Returns any added top headroom in mm. */
export function renderSignificanceBracketsToScene(
  doc: SceneDocument,
  brackets: readonly PlacedSignificanceBracket[],
  typo: TypographySpec,
): number {
  if (brackets.length === 0) return 0;

  // Dynamically expand SVG top headroom whenever stacked brackets or p-value labels
  // extend above the plot title or top viewBox margin, keeping all labels strictly y >= 0.
  let minBracketTopY = Infinity;
  for (const b of brackets) {
    const isStarOnly = /^\*+$/.test(b.label);
    const fontSizePt = isStarOnly ? typo.annotationSizePt + 1.5 : typo.annotationSizePt;
    const fontHeightMm = fontSizePt * PT_TO_MM;
    const labelTopY = b.labelYMm - fontHeightMm * 0.95;
    minBracketTopY = Math.min(minBracketTopY, b.yMm, labelTopY);
  }

  let safeTopY = 1.5;
  const annLayer = doc.layers.find((l) => l.id === 'annotations');
  if (annLayer) {
    for (const n of annLayer.nodes) {
      if (n.kind === 'text' && n.dataAttr?.role === 'plot-title') {
        const titleBottomY = n.y + n.fontSizePt * PT_TO_MM * 0.25;
        safeTopY = Math.max(safeTopY, titleBottomY + 1.4);
      }
    }
  }

  let extraTopMm = 0;
  if (Number.isFinite(minBracketTopY) && minBracketTopY < safeTopY) {
    extraTopMm = Math.ceil((safeTopY - minBracketTopY) * 100) / 100;
    doc.heightMm = Math.round((doc.heightMm + extraTopMm) * 1000) / 1000;
    if (doc.clips) {
      for (const clip of doc.clips) {
        clip.y += extraTopMm;
      }
    }
    if (doc.metadata?.plotBoxMm) {
      doc.metadata.plotBoxMm.y += extraTopMm;
    }
    for (const docLayer of doc.layers) {
      if (docLayer.id === 'background') {
        for (const node of docLayer.nodes) {
          if (node.kind === 'rect' && node.x === 0 && node.y === 0) {
            node.height = doc.heightMm;
          } else {
            shiftSceneNodeY(node, extraTopMm);
          }
        }
      } else {
        for (const node of docLayer.nodes) {
          shiftSceneNodeY(node, extraTopMm);
        }
      }
    }
  }

  const layer = getOrCreateLayer(doc, 'brackets');
  const usedSvgBracketIds = new Set<string>(
    layer.nodes.map((n) => n.id).filter((id): id is string => typeof id === 'string' && id.length > 0),
  );
  for (const b of brackets) {
    const baseSvgId = `bracket-${b.id}`;
    let svgId = baseSvgId;
    let dupIdx = 2;
    while (usedSvgBracketIds.has(svgId)) {
      svgId = `${baseSvgId}-${dupIdx}`;
      dupIdx += 1;
    }
    usedSvgBracketIds.add(svgId);

    const isStarOnly = /^\*+$/.test(b.label);
    const fontSizePt = isStarOnly ? typo.annotationSizePt + 1.5 : typo.annotationSizePt;
    const yMm = b.yMm + extraTopMm;
    const labelYMm = b.labelYMm + extraTopMm;
    const labelW = estimateTextWidthMm(b.label, fontSizePt, isStarOnly);
    const labelXMm =
      doc.widthMm > labelW + 2.0
        ? Math.max(labelW / 2 + 1.0, Math.min(doc.widthMm - labelW / 2 - 1.0, b.labelXMm))
        : b.labelXMm;

    const group: SceneNode = {
      kind: 'group',
      id: svgId,
      className: 'sig-bracket',
      dataAttr: {
        role: 'significance-bracket',
        bracketId: b.id,
        yMm: String(Math.round(yMm * 100) / 100),
      },
      children: [
        {
          kind: 'polyline',
          points: [
            [b.x1Mm, yMm + b.tipLengthMm],
            [b.x1Mm, yMm],
            [b.x2Mm, yMm],
            [b.x2Mm, yMm + b.tipLengthMm],
          ],
          fill: 'none',
          stroke: typo.inkColor,
          strokeWidth: Math.max(0.2, typo.axisLineWidthMm * 0.9),
          strokeLinecap: 'square',
          strokeLinejoin: 'miter',
        },
        {
          kind: 'text',
          x: labelXMm,
          y: labelYMm,
          text: b.label,
          fontFamily: typo.fontFamily,
          fontSizePt,
          fontWeight: isStarOnly ? 'bold' : 'normal',
          fill: typo.inkColor,
          textAnchor: 'middle',
        },
      ],
    };
    layer.nodes.push(group);
  }
  return extraTopMm;
}

export interface LegendItem {
  label: string;
  color: string;
  swatch: 'line' | 'circle' | 'square' | 'line-circle' | 'dashed' | 'none';
  markerShape?: MarkerShape;
  dashArray?: number[];
}

export interface ComputedLegendMetrics {
  widthMm: number;
  heightMm: number;
  fontSizePt: number;
  lineHeightMm: number;
  itemGapMm: number;
  padX: number;
  padY: number;
  swatchW: number;
  wrappedItems: Array<{ item: LegendItem; lines: string[] }>;
}

/** Measure legend box width & height (supporting explicit `\n`, maxWidthMm wrapping, and maxHeightMm `+ N more` capping). */
export function estimateLegendMetricsMm(
  items: readonly LegendItem[],
  fontSizePt: number,
  options: { maxWidthMm?: number; maxHeightMm?: number } = {},
): ComputedLegendMetrics {
  const padX = 2.0;
  const padY = 1.4;
  const swatchW = 4.2;
  const swatchGap = 1.8;
  const chromeW = padX * 2 + swatchW + swatchGap;

  let legFontPt = fontSizePt;
  const computeWrapped = (pt: number) => {
    const availTextW =
      options.maxWidthMm !== undefined ? Math.max(8, options.maxWidthMm - chromeW) : Infinity;
    return items.map((item) => {
      const rawLines = item.label.split('\n').map((s) => s.trim()).filter((s) => s.length > 0);
      const lines: string[] = [];
      for (const rl of rawLines.length > 0 ? rawLines : [item.label]) {
        if (Number.isFinite(availTextW) && estimateTextWidthMm(rl, pt) > availTextW) {
          lines.push(...wrapTextToWidthMm(rl, pt, availTextW, { maxLines: 2, ellipsis: true }));
        } else {
          lines.push(rl);
        }
      }
      return { item, lines };
    });
  };

  let wrappedItems = computeWrapped(legFontPt);
  let maxTextW = Math.max(
    6,
    ...wrappedItems.flatMap((w) => w.lines.map((l) => estimateTextWidthMm(l, legFontPt))),
  );
  if (
    options.maxWidthMm !== undefined &&
    chromeW + maxTextW > options.maxWidthMm &&
    legFontPt > 6.0
  ) {
    const availTextW = Math.max(8, options.maxWidthMm - chromeW);
    legFontPt = Math.max(6.0, legFontPt * (availTextW / Math.max(1, maxTextW)));
    wrappedItems = computeWrapped(legFontPt);
    maxTextW = Math.max(
      6,
      ...wrappedItems.flatMap((w) => w.lines.map((l) => estimateTextWidthMm(l, legFontPt))),
    );
  }

  const lineHeightMm = Math.max(3.1, legFontPt * PT_TO_MM * 1.45);
  const itemGapMm = 0.5;
  const calcHeight = (list: ReadonlyArray<{ lines: string[] }>) =>
    padY * 2 +
    list.reduce((acc, w) => acc + w.lines.length, 0) * lineHeightMm +
    Math.max(0, list.length - 1) * itemGapMm;

  let heightMm = calcHeight(wrappedItems);

  // Cap vertical legend height cleanly (e.g., 24-96 series 384-well plates) with a `+ N more` summary row
  if (
    options.maxHeightMm !== undefined &&
    Number.isFinite(options.maxHeightMm) &&
    heightMm > options.maxHeightMm &&
    wrappedItems.length > 1
  ) {
    const budgetH = Math.max(padY * 2 + lineHeightMm, options.maxHeightMm);
    const kept: Array<{ item: LegendItem; lines: string[] }> = [];
    let usedH = padY * 2;
    for (let i = 0; i < wrappedItems.length; i++) {
      const entry = wrappedItems[i];
      const entryH = entry.lines.length * lineHeightMm + (kept.length > 0 ? itemGapMm : 0);
      const reserveMoreH = itemGapMm + lineHeightMm;
      if (usedH + entryH + reserveMoreH <= budgetH) {
        kept.push(entry);
        usedH += entryH;
      } else {
        break;
      }
    }
    const hiddenCount = wrappedItems.length - kept.length;
    if (hiddenCount > 0) {
      const moreLabel = `+ ${hiddenCount} more`;
      kept.push({
        item: { label: moreLabel, color: '#62626B', swatch: 'none' },
        lines: [moreLabel],
      });
      wrappedItems = kept;
      maxTextW = Math.max(
        6,
        ...wrappedItems.flatMap((w) => w.lines.map((l) => estimateTextWidthMm(l, legFontPt))),
      );
      heightMm = calcHeight(wrappedItems);
    }
  }

  const widthMm = chromeW + maxTextW;

  return {
    widthMm,
    heightMm,
    fontSizePt: legFontPt,
    lineHeightMm,
    itemGapMm,
    padX,
    padY,
    swatchW,
    wrappedItems,
  };
}

/** Render a clean legend box on the `legend` layer, supporting direct-manipulation overrides & viewBox clamping. */
export function renderLegendToScene(
  doc: SceneDocument,
  items: readonly LegendItem[],
  box: PlotBoxMm,
  typo: TypographySpec,
  options: {
    position?: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left' | 'right' | 'top';
    overrideXMm?: number;
    overrideYMm?: number;
    frame?: boolean;
    maxWidthMm?: number;
    maxHeightMm?: number;
  } = {},
): void {
  if (items.length === 0) return;
  const layer = getOrCreateLayer(doc, 'legend');
  const pos = options.position ?? 'top-right';
  const isInsideBox =
    pos === 'top-right' || pos === 'top-left' || pos === 'bottom-right' || pos === 'bottom-left';
  const defaultMaxW =
    options.maxWidthMm ??
    (isInsideBox ? Math.max(18, Math.min(doc.widthMm - 2.0, box.width - 2.0)) : Math.max(16, doc.widthMm - 2.0));
  const defaultMaxH =
    options.maxHeightMm ??
    (isInsideBox
      ? Math.max(10, Math.min(doc.heightMm - 2.0, box.height - 2.0))
      : Math.max(10, doc.heightMm - 2.0));

  const metrics = estimateLegendMetricsMm(items, typo.legendSizePt, {
    maxWidthMm: defaultMaxW,
    maxHeightMm: defaultMaxH,
  });
  const { widthMm: legW, heightMm: legH, fontSizePt: legFontPt, lineHeightMm, itemGapMm, padX, padY, swatchW, wrappedItems } =
    metrics;

  let lx = box.x + box.width - legW - 1.5;
  let ly = box.y + 1.5;
  if (pos === 'top-left') {
    lx = box.x + 2.0;
    ly = box.y + 1.5;
  } else if (pos === 'bottom-right') {
    lx = box.x + box.width - legW - 1.5;
    ly = box.y + box.height - legH - 1.5;
  } else if (pos === 'bottom-left') {
    lx = box.x + 2.0;
    ly = box.y + box.height - legH - 1.5;
  } else if (pos === 'right') {
    lx = box.x + box.width + 2.0;
    ly = box.y;
  } else if (pos === 'top') {
    lx = box.x;
    ly = Math.max(1.5, box.y - legH - 1.2);
  }

  const hasOverrideX = options.overrideXMm !== undefined && Number.isFinite(options.overrideXMm);
  const hasOverrideY = options.overrideYMm !== undefined && Number.isFinite(options.overrideYMm);
  if (hasOverrideX) {
    lx = options.overrideXMm!;
  }
  if (hasOverrideY) {
    ly = options.overrideYMm!;
  }

  // Clamp inside plot box (for auto-placed inside legends) and strictly inside the document viewBox
  const maxViewX = Math.max(1.0, doc.widthMm - legW - 1.0);
  const maxViewY = Math.max(1.0, doc.heightMm - legH - 1.0);
  if (isInsideBox && !hasOverrideX) {
    const minBoxX = Math.min(box.x + 1.0, maxViewX);
    lx = Math.max(minBoxX, Math.min(maxViewX, lx));
  } else {
    lx = Math.max(1.0, Math.min(maxViewX, lx));
  }
  if (isInsideBox && !hasOverrideY) {
    const minBoxY = Math.min(box.y + 1.0, maxViewY);
    ly = Math.max(minBoxY, Math.min(maxViewY, ly));
  } else {
    ly = Math.max(1.0, Math.min(maxViewY, ly));
  }

  const children: SceneNode[] = [];
  if (options.frame !== false) {
    children.push({
      kind: 'rect',
      x: lx,
      y: ly,
      width: legW,
      height: legH,
      rx: 0.8,
      fill: typo.backgroundColor,
      fillOpacity: 0.92,
      stroke: typo.gridColor,
      strokeWidth: 0.2,
    });
  }

  let cursorY = ly + padY;
  for (let i = 0; i < wrappedItems.length; i++) {
    const { item: it, lines } = wrappedItems[i];
    const cy = cursorY + lineHeightMm * 0.5;
    const sx = lx + padX;
    if (it.swatch === 'line' || it.swatch === 'dashed' || it.swatch === 'line-circle') {
      children.push({
        kind: 'line',
        x1: sx,
        y1: cy,
        x2: sx + swatchW,
        y2: cy,
        stroke: it.color,
        strokeWidth: Math.max(0.45, typo.dataLineWidthMm),
        strokeDasharray: it.swatch === 'dashed' ? (it.dashArray ?? [1.2, 0.8]) : it.dashArray,
      });
    }
    if (it.swatch === 'circle' || it.swatch === 'line-circle') {
      children.push(
        createMarkerNode(
          it.markerShape ?? 'circle',
          sx + swatchW / 2,
          cy,
          Math.max(0.75, typo.markerRadiusMm * 0.9),
          {
            fill: it.color,
            stroke: '#FFFFFF',
            strokeWidth: 0.15,
          },
        ),
      );
    } else if (it.swatch === 'square') {
      const sz = 2.0;
      children.push({
        kind: 'rect',
        x: sx + (swatchW - sz) / 2,
        y: cy - sz / 2,
        width: sz,
        height: sz,
        fill: it.color,
        stroke: typo.inkColor,
        strokeWidth: 0.15,
      });
    }

    for (let li = 0; li < lines.length; li++) {
      children.push({
        kind: 'text',
        x: sx + swatchW + 1.8,
        y: cursorY + (li + 0.5) * lineHeightMm,
        text: lines[li],
        fontFamily: typo.fontFamily,
        fontSizePt: legFontPt,
        fontStyle: it.swatch === 'none' ? 'italic' : undefined,
        fill: it.swatch === 'none' ? typo.mutedColor : typo.inkColor,
        textAnchor: 'start',
        dominantBaseline: 'central',
      });
    }
    cursorY += lines.length * lineHeightMm + itemGapMm;
  }

  layer.nodes.push({
    kind: 'group',
    id: 'plot-legend',
    dataAttr: { role: 'legend', xMm: String(Math.round(lx * 100) / 100), yMm: String(Math.round(ly * 100) / 100) },
    children,
  });
}

/** Register a rectangular plot-area clip path on the document (only for data geometry, never text). */
export function registerPlotClip(doc: SceneDocument, id: string, box: PlotBoxMm): string {
  if (!doc.clips) doc.clips = [];
  const existing = doc.clips.find((c) => c.id === id);
  if (!existing) {
    const clip: SceneClipRect = {
      id,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
    };
    doc.clips.push(clip);
  }
  return id;
}

/** Deterministic seeded PRNG (Mulberry32) for reproducible beeswarm/jitter placement. */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BEESWARM_FAST_JITTER_THRESHOLD = 2500;
const GOLDEN_RATIO_CONJUGATE = 0.6180339887498949;

/**
 * Deterministic beeswarm horizontal offset solver (in mm) so individual data points
 * never obscure each other while staying within `[-halfWidthMm, +halfWidthMm]`.
 *
 * Uses an O(N log N) sorted sliding-window spatial index for N <= 2500 and a
 * deterministic density-stratified fast spread in O(N) when group N > 2500.
 */
export function computeBeeswarmOffsetsMm(
  yMmValues: readonly number[],
  pointRadiusMm: number,
  halfWidthMm: number,
): number[] {
  const n = yMmValues.length;
  const offsets = new Array<number>(n).fill(0);
  if (n <= 1 || halfWidthMm <= 0) return offsets;

  // Large-N O(N) deterministic density-stratified spread (avoids saturating beeswarm bands)
  if (n > BEESWARM_FAST_JITTER_THRESHOLD) {
    let yMin = Infinity;
    let yMax = -Infinity;
    for (let i = 0; i < n; i++) {
      const y = yMmValues[i];
      if (Number.isFinite(y)) {
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;
      }
    }
    const maxSpread = halfWidthMm * 0.92;
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax) || yMax <= yMin) {
      for (let i = 0; i < n; i++) {
        const sign = (i & 1) === 0 ? 1 : -1;
        const frac = (i * GOLDEN_RATIO_CONJUGATE) % 1;
        offsets[i] = sign * frac * maxSpread;
      }
      return offsets;
    }

    const binHeight = Math.max(0.25, pointRadiusMm * 2.0);
    const numBins = Math.max(16, Math.min(256, Math.ceil((yMax - yMin) / binHeight)));
    const invSpan = (numBins - 1) / (yMax - yMin);
    const binCounts = new Int32Array(numBins);
    const pointBins = new Int32Array(n);
    let maxBinCount = 1;

    for (let i = 0; i < n; i++) {
      const y = yMmValues[i];
      const b = Number.isFinite(y)
        ? Math.max(0, Math.min(numBins - 1, Math.floor((y - yMin) * invSpan)))
        : 0;
      pointBins[i] = b;
      const c = ++binCounts[b];
      if (c > maxBinCount) maxBinCount = c;
    }

    const binSeen = new Int32Array(numBins);
    const minNonSingletonHalfW = Math.min(maxSpread, Math.max(pointRadiusMm * 2.2, maxSpread * 0.12));
    for (let i = 0; i < n; i++) {
      const b = pointBins[i];
      const count = binCounts[b];
      if (count <= 1) {
        offsets[i] = 0;
        continue;
      }
      const k = binSeen[b]++;
      if (k === 0) {
        offsets[i] = 0;
        continue;
      }
      const densityScale = Math.sqrt(count / maxBinCount);
      const localHalfW = Math.max(minNonSingletonHalfW, maxSpread * densityScale);
      const sign = (k & 1) === 1 ? 1 : -1;
      const frac = (k * GOLDEN_RATIO_CONJUGATE) % 1;
      offsets[i] = sign * frac * localHalfW;
    }
    return offsets;
  }

  // Exact collision-free beeswarm using O(N log N) y-sorted sliding window
  const minDist = Math.max(1e-4, pointRadiusMm * 2.15);
  const minDistSq = minDist * minDist;
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => {
    const ya = yMmValues[a];
    const yb = yMmValues[b];
    if (ya < yb) return -1;
    if (ya > yb) return 1;
    return a - b;
  });

  const placedX = new Float64Array(n);
  const placedY = new Float64Array(n);
  let placedCount = 0;
  let winStart = 0;
  let totalProcessed = 0;

  const step = Math.max(0.25, pointRadiusMm * 0.75);
  const maxSteps = Math.max(1, Math.ceil(halfWidthMm / step));

  for (let oi = 0; oi < n; oi++) {
    const idx = order[oi];
    const y = yMmValues[idx];
    if (!Number.isFinite(y)) {
      offsets[idx] = 0;
      continue;
    }

    // Advance sliding window past points that are >= minDist below current y
    while (winStart < placedCount && y - placedY[winStart] >= minDist) {
      winStart++;
    }

    let bestX = 0;
    let found = false;

    for (let s = 0; s <= maxSteps; s++) {
      const candidateCount = s === 0 ? 1 : 2;
      for (let c = 0; c < candidateCount; c++) {
        const cx = s === 0 ? 0 : c === 0 ? s * step : -s * step;
        if (Math.abs(cx) > halfWidthMm) continue;
        let ok = true;
        for (let j = placedCount - 1; j >= winStart; j--) {
          const dy = y - placedY[j];
          const dx = cx - placedX[j];
          if (dx * dx + dy * dy < minDistSq) {
            ok = false;
            break;
          }
        }
        if (ok) {
          bestX = cx;
          found = true;
          break;
        }
      }
      if (found) break;
    }

    if (found) {
      offsets[idx] = bestX;
      placedX[placedCount] = bestX;
      placedY[placedCount] = y;
      placedCount++;
    } else {
      // Band is saturated with non-overlapping points: deterministic alternating spread
      // without polluting the active collision window (guarantees O(N log N) even on all-tied Y).
      const sign = totalProcessed % 2 === 0 ? 1 : -1;
      const frac = (totalProcessed * GOLDEN_RATIO_CONJUGATE) % 1;
      offsets[idx] = sign * frac * halfWidthMm * 0.92;
    }
    totalProcessed++;
  }
  return offsets;
}
