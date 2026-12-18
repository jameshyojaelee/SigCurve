/**
 * Physical-Millimeter Axis Layout, Tick Generation, Axis Breaks &
 * Automatic Collision-Free Significance Bracket Stacking.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import {
  PT_TO_MM,
  type SceneClipRect,
  type SceneDocument,
  type SceneNode,
  getOrCreateLayer,
} from './types.js';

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

/** Estimate physical text width in mm for Arial/Helvetica at fontSizePt. */
export function estimateTextWidthMm(text: string, fontSizePt: number, bold = false): number {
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
  const boldFactor = bold ? 1.06 : 1.0;
  return units * fontSizePt * PT_TO_MM * boldFactor;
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
  const frac = range / Math.pow(10, exp);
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
  return niceFrac * Math.pow(10, exp);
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
  if (includeZero) {
    if (dMin > 0) dMin = 0;
    if (dMax < 0) dMax = 0;
  }
  if (Math.abs(dMax - dMin) < 1e-12) {
    const pad = Math.abs(dMin) > 0 ? Math.abs(dMin) * 0.2 : 1;
    dMin -= pad;
    dMax += pad;
  }
  const range = niceNumber(dMax - dMin, false);
  const step = niceNumber(range / Math.max(2, targetTicks - 1), true);
  const niceMin = Math.floor(dMin / step + 1e-9) * step;
  const niceMax = Math.ceil(dMax / step - 1e-9) * step;
  const ticks: number[] = [];
  const count = Math.min(25, Math.round((niceMax - niceMin) / step) + 1);
  for (let i = 0; i < count; i++) {
    const v = niceMin + i * step;
    if (v <= niceMax + step * 1e-6) {
      ticks.push(Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(10)));
    }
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
    const posMin = Math.max(1e-30, spec.min ?? (dataMin > 0 ? dataMin : 1e-3));
    const posMax = Math.max(posMin * 10, spec.max ?? (dataMax > posMin ? dataMax : posMin * 100));
    const expMin = spec.min !== undefined ? Math.log10(posMin) : Math.floor(Math.log10(posMin));
    const expMax = spec.max !== undefined ? Math.log10(posMax) : Math.ceil(Math.log10(posMax));
    const domMin = Math.pow(10, expMin);
    const domMax = Math.pow(10, expMax);
    const logSpan = Math.max(1e-9, expMax - expMin);

    const toMm = (val: number): number => {
      const clamped = Math.max(domMin * 1e-6, val);
      const t = (Math.log10(clamped) - expMin) / logSpan;
      return effStartMm + t * spanMm;
    };

    const ticks: ComputedTick[] = [];
    const eStart = Math.ceil(expMin - 1e-9);
    const eEnd = Math.floor(expMax + 1e-9);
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
    const posMin = Math.max(1e-12, spec.min ?? (dataMin > 0 ? dataMin : 1));
    const posMax = Math.max(posMin * 2, spec.max ?? (dataMax > posMin ? dataMax : posMin * 16));
    const expMin = spec.min !== undefined ? Math.log2(posMin) : Math.floor(Math.log2(posMin));
    const expMax = spec.max !== undefined ? Math.log2(posMax) : Math.ceil(Math.log2(posMax));
    const domMin = Math.pow(2, expMin);
    const domMax = Math.pow(2, expMax);
    const logSpan = Math.max(1e-9, expMax - expMin);
    const toMm = (val: number): number => {
      const t = (Math.log2(Math.max(domMin * 1e-6, val)) - expMin) / logSpan;
      return effStartMm + t * spanMm;
    };
    const ticks: ComputedTick[] = [];
    const eStart = Math.ceil(expMin);
    const eEnd = Math.floor(expMax);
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
    return { scale, domainMin: domMin, domainMax: domMax, rangeStartMm: effStartMm, rangeEndMm: effEndMm, toMm, ticks };
  }

  if (scale === 'ln') {
    const posMin = Math.max(1e-12, spec.min ?? (dataMin > 0 ? dataMin : 1));
    const posMax = Math.max(posMin * Math.E, spec.max ?? (dataMax > posMin ? dataMax : posMin * Math.exp(4)));
    const lnMin = spec.min !== undefined ? Math.log(posMin) : Math.floor(Math.log(posMin));
    const lnMax = spec.max !== undefined ? Math.log(posMax) : Math.ceil(Math.log(posMax));
    const domMin = Math.exp(lnMin);
    const domMax = Math.exp(lnMax);
    const logSpan = Math.max(1e-9, lnMax - lnMin);
    const toMm = (val: number): number => {
      const t = (Math.log(Math.max(domMin * 1e-6, val)) - lnMin) / logSpan;
      return effStartMm + t * spanMm;
    };
    const ticks: ComputedTick[] = [];
    const eStart = Math.ceil(lnMin);
    const eEnd = Math.floor(lnMax);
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
    return { scale, domainMin: domMin, domainMax: domMax, rangeStartMm: effStartMm, rangeEndMm: effEndMm, toMm, ticks };
  }

  // Linear scale (with optional split axis break!)
  const nice = computeNiceLinearTicks(
    spec.min ?? dataMin,
    spec.max ?? dataMax,
    targetTicks,
    spec.includeZero ?? false,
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

  const domSpan = Math.max(1e-12, domMax - domMin);
  const toMm = (val: number): number => effStartMm + ((val - domMin) / domSpan) * spanMm;

  const majorValues = spec.explicitTicks ?? nice.ticks.filter((v) => v >= domMin - 1e-9 && v <= domMax + 1e-9);
  const ticks: ComputedTick[] = majorValues.map((v) => ({
    value: v,
    positionMm: toMm(v),
    label: formatCustomTick(v),
    major: true,
  }));

  if (spec.showMinorTicks && majorValues.length >= 2) {
    for (let i = 0; i < majorValues.length - 1; i++) {
      const mid = (majorValues[i] + majorValues[i + 1]) / 2;
      ticks.push({
        value: mid,
        positionMm: toMm(mid),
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

  // Y-axis spine (supports axis break gap + diagonal slash marks!)
  if (yAxis.breakSlashMm) {
    const [lowY, highY] = yAxis.breakSlashMm; // note lowY > highY in SVG coords
    axesLayer.nodes.push(
      {
        kind: 'line',
        id: 'axis-y-lower',
        x1: box.x,
        y1: bottomY,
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
        y2: box.y,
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
          x1: box.x,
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
          x2: box.x + box.width,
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

  // Y-axis title (rotated -90 deg)
  if (ySpec.label) {
    const labelText = ySpec.unit ? `${ySpec.label} (${ySpec.unit})` : ySpec.label;
    const yTitleX = Math.max(
      typo.axisTitleSizePt * PT_TO_MM * 1.1,
      box.x - tickLen - maxYTickWidthMm - 3.2,
    );
    const yTitleY = box.y + box.height / 2;
    axesLayer.nodes.push({
      kind: 'text',
      id: 'axis-y-title',
      x: yTitleX,
      y: yTitleY,
      text: labelText,
      fontFamily: typo.fontFamily,
      fontSizePt: typo.axisTitleSizePt,
      fontWeight: 'bold',
      fill: typo.inkColor,
      textAnchor: 'middle',
      dominantBaseline: 'central',
      rotateDeg: -90,
      dataAttr: { role: 'axis-y-title' },
    });
  }

  // X ticks & labels (numeric or categorical)
  const xTickBaselineY = bottomY + tickLen + typo.tickLabelSizePt * PT_TO_MM * 1.15 + 0.5;
  if (options.xCategories && options.xCategories.length > 0) {
    const rot = options.rotateXLabelsDeg ?? 0;
    for (const cat of options.xCategories) {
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
        fontSizePt: typo.tickLabelSizePt,
        fill: typo.inkColor,
        textAnchor: rot < 0 ? 'end' : rot > 0 ? 'start' : 'middle',
        dominantBaseline: rot ? 'hanging' : 'auto',
        rotateDeg: rot || undefined,
      });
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

  // X-axis title
  if (xSpec.label) {
    const labelText = xSpec.unit ? `${xSpec.label} (${xSpec.unit})` : xSpec.label;
    const extraOffset = options.rotateXLabelsDeg ? 6.5 : 4.2;
    const xTitleY = Math.min(
      doc.heightMm - 1.5,
      xTickBaselineY + extraOffset,
    );
    axesLayer.nodes.push({
      kind: 'text',
      id: 'axis-x-title',
      x: box.x + box.width / 2,
      y: xTitleY,
      text: labelText,
      fontFamily: typo.fontFamily,
      fontSizePt: typo.axisTitleSizePt,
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

  // Track placed horizontal spans with their yMm and vertical exclusion band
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
      // Start just above the data ceiling for this span
      yMm = item.dataTopYMm - baseClearance;
      // Bump upward (smaller yMm) until no horizontally overlapping placed bracket collides
      let collides = true;
      let guard = 0;
      while (collides && guard < 24) {
        collides = false;
        for (const prev of placed) {
          const horizOverlap =
            item.left < prev.x2Mm + hGap && item.right > prev.x1Mm - hGap;
          if (!horizOverlap) continue;
          const vertOverlap = Math.abs(yMm - prev.yMm) < tierStep - 0.1;
          if (vertOverlap || yMm > prev.yMm - tierStep + 0.1) {
            if (yMm >= prev.yMm - tierStep + 0.1 && yMm <= prev.yMm + tierStep - 0.1) {
              yMm = prev.yMm - tierStep;
              tier++;
              collides = true;
              break;
            }
          }
        }
        guard++;
      }
      yMm = Math.max(minTopY, yMm);
    }

    const labelXMm = (item.left + item.right) / 2 + (item.overrideLabelOffsetXMm ?? 0);
    const labelYMm = yMm - 1.1;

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
}

/** Render placed significance brackets onto the semantic `brackets` layer. */
export function renderSignificanceBracketsToScene(
  doc: SceneDocument,
  brackets: readonly PlacedSignificanceBracket[],
  typo: TypographySpec,
): void {
  if (brackets.length === 0) return;
  const layer = getOrCreateLayer(doc, 'brackets');
  for (const b of brackets) {
    const isStarOnly = /^\*+$/.test(b.label);
    const group: SceneNode = {
      kind: 'group',
      id: `bracket-${b.id}`,
      className: 'sig-bracket',
      dataAttr: {
        role: 'significance-bracket',
        bracketId: b.id,
        yMm: String(Math.round(b.yMm * 100) / 100),
      },
      children: [
        {
          kind: 'polyline',
          points: [
            [b.x1Mm, b.yMm + b.tipLengthMm],
            [b.x1Mm, b.yMm],
            [b.x2Mm, b.yMm],
            [b.x2Mm, b.yMm + b.tipLengthMm],
          ],
          fill: 'none',
          stroke: typo.inkColor,
          strokeWidth: Math.max(0.2, typo.axisLineWidthMm * 0.9),
          strokeLinecap: 'square',
          strokeLinejoin: 'miter',
        },
        {
          kind: 'text',
          x: b.labelXMm,
          y: b.labelYMm,
          text: b.label,
          fontFamily: typo.fontFamily,
          fontSizePt: isStarOnly ? typo.annotationSizePt + 1.5 : typo.annotationSizePt,
          fontWeight: isStarOnly ? 'bold' : 'normal',
          fill: typo.inkColor,
          textAnchor: 'middle',
        },
      ],
    };
    layer.nodes.push(group);
  }
}

export interface LegendItem {
  label: string;
  color: string;
  swatch: 'line' | 'circle' | 'square' | 'line-circle' | 'dashed';
  dashArray?: number[];
}

/** Render a clean legend box on the `legend` layer, supporting direct-manipulation overrides. */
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
  } = {},
): void {
  if (items.length === 0) return;
  const layer = getOrCreateLayer(doc, 'legend');
  const pos = options.position ?? 'top-right';
  const rowH = Math.max(3.6, typo.legendSizePt * PT_TO_MM * 1.65);
  const swatchW = 4.2;
  const padX = 2.0;
  const padY = 1.6;
  const maxTextW = Math.max(
    8,
    ...items.map((it) => estimateTextWidthMm(it.label, typo.legendSizePt)),
  );
  const legW = padX * 2 + swatchW + 1.8 + maxTextW;
  const legH = padY * 2 + items.length * rowH;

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
    lx = box.x + box.width + 2.5;
    ly = box.y;
  } else if (pos === 'top') {
    lx = box.x;
    ly = Math.max(1.5, box.y - legH - 1.2);
  }

  if (options.overrideXMm !== undefined && Number.isFinite(options.overrideXMm)) {
    lx = options.overrideXMm;
  }
  if (options.overrideYMm !== undefined && Number.isFinite(options.overrideYMm)) {
    ly = options.overrideYMm;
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

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const cy = ly + padY + (i + 0.5) * rowH;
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
      children.push({
        kind: 'circle',
        cx: sx + swatchW / 2,
        cy,
        r: Math.max(0.75, typo.markerRadiusMm * 0.9),
        fill: it.color,
        stroke: '#ffffff',
        strokeWidth: 0.15,
      });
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

    children.push({
      kind: 'text',
      x: sx + swatchW + 1.8,
      y: cy,
      text: it.label,
      fontFamily: typo.fontFamily,
      fontSizePt: typo.legendSizePt,
      fill: typo.inkColor,
      textAnchor: 'start',
      dominantBaseline: 'central',
    });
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

/**
 * Deterministic beeswarm horizontal offset solver (in mm) so individual data points
 * never obscure each other while staying within `[-halfWidthMm, +halfWidthMm]`.
 */
export function computeBeeswarmOffsetsMm(
  yMmValues: readonly number[],
  pointRadiusMm: number,
  halfWidthMm: number,
): number[] {
  const n = yMmValues.length;
  const offsets = new Array<number>(n).fill(0);
  if (n <= 1) return offsets;

  const minDist = pointRadiusMm * 2.15;
  const minDistSq = minDist * minDist;
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => yMmValues[a] - yMmValues[b],
  );
  const placed: Array<{ x: number; y: number }> = [];

  for (const idx of order) {
    const y = yMmValues[idx];
    let bestX = 0;
    const step = Math.max(0.25, pointRadiusMm * 0.75);
    const maxSteps = Math.max(1, Math.ceil(halfWidthMm / step));
    let found = false;

    for (let s = 0; s <= maxSteps; s++) {
      const candidates = s === 0 ? [0] : [s * step, -s * step];
      for (const cx of candidates) {
        if (Math.abs(cx) > halfWidthMm) continue;
        let ok = true;
        for (const p of placed) {
          const dy = y - p.y;
          if (Math.abs(dy) >= minDist) continue;
          const dx = cx - p.x;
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

    if (!found) {
      // Fallback: deterministic alternating spread inside bounds
      const sign = placed.length % 2 === 0 ? 1 : -1;
      const frac = ((placed.length * 0.6180339887) % 1);
      bestX = sign * frac * halfWidthMm * 0.92;
    }
    offsets[idx] = bestX;
    placed.push({ x: bestX, y });
  }
  return offsets;
}
