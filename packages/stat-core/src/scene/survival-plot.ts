/**
 * Kaplan-Meier Survival Plot SceneGraph Builder with Aligned Number-at-Risk Table.
 *
 * Features:
 * - Exact right-continuous step-function curves (`hv` staircase)
 * - Asymmetric log-log 95% confidence bands (translucent stepped polygons)
 * - Crisp vertical right-censoring ticks (`|`) directly on the curve
 * - Optional median survival 50% dashed drop-line
 * - Perfectly X-tick-aligned Number-at-Risk table directly beneath the X-axis
 * - Log-rank p-value and Hazard Ratio annotation callout
 */

import {
  DEFAULT_TYPOGRAPHY,
  computeTitleLayout,
  createAxisMapper,
  estimateTextWidthMm,
  formatPValueLabel,
  registerPlotClip,
  renderAxesToScene,
  renderLegendToScene,
  renderPlotTitleToScene,
  wrapTextToWidthMm,
  type SceneAxisSpec,
  type LegendItem,
  type PlotBoxMm,
  type TypographySpec,
} from './layout.js';
import {
  PT_TO_MM,
  createEmptySceneDocument,
  getOrCreateLayer,
  type SceneDocument,
} from './types.js';

export interface SurvivalCurveStep {
  time: number;
  survival: number; // in [0, 1] or [0, 100]
  ciLow?: number;
  ciHigh?: number;
  atRisk?: number;
  events?: number;
  censored?: number;
}

export interface SurvivalArmRenderData {
  id: string;
  label: string;
  color?: string;
  dashArray?: number[];
  steps: SurvivalCurveStep[];
  /** Explicit censoring time points (if not encoded via `censored > 0` on steps) */
  censoredTimes?: number[];
  medianSurvival?: number | null;
}

export interface SurvivalPlotRenderInput {
  title?: string;
  arms: SurvivalArmRenderData[];
  widthMm?: number;
  heightMm?: number;
  /** Display survival as percent (0–100%) or probability (0–1). Default: 'percent'. */
  yMode?: 'percent' | 'probability';
  xAxis?: SceneAxisSpec;
  yAxis?: SceneAxisSpec;
  showConfidenceBands?: boolean;
  showCensoringTicks?: boolean;
  showMedianLine?: boolean;
  showRiskTable?: boolean;
  /** Optional statistical test callout (Log-rank / Gehan-Breslow-Wilcoxon / trend p, HR + CI) */
  statCallout?: {
    logRankP?: number;
    comparisonTest?: 'log_rank' | 'gehan_breslow_wilcoxon' | 'log_rank_trend';
    testLabel?: string;
    ciLevelPercent?: number;
    hazardRatio?: number;
    hrCiLow?: number;
    hrCiHigh?: number;
    customLines?: string[];
  };
  palette?: readonly string[];
  showLegend?: boolean;
  legendPosition?: 'top-right' | 'bottom-left' | 'top-left' | 'bottom-right';
  legendOverrideMm?: { x: number; y: number };
  legendFrame?: boolean;
  typography?: Partial<TypographySpec>;
}

const DEFAULT_SURV_PALETTE = ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#000000'];
const MAX_RISK_ARM_LABEL_CHARS = 24;
const MIN_RISK_LABEL_CLEARANCE_MM = 4.5;
const RISK_TABLE_LEFT_PAD_MM = 2.0;

function formatRiskArmLabel(label: string, maxChars = MAX_RISK_ARM_LABEL_CHARS): string {
  const trimmed = label.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function fitRiskLabelToWidthMm(label: string, fontSizePt: number, maxWidthMm: number): string {
  if (estimateTextWidthMm(label, fontSizePt, true) <= maxWidthMm) return label;
  const base = label.endsWith('…') ? label.slice(0, -1) : label;
  let len = base.length;
  while (len > 1) {
    const candidate = `${base.slice(0, len).trimEnd()}…`;
    if (estimateTextWidthMm(candidate, fontSizePt, true) <= maxWidthMm) {
      return candidate;
    }
    len -= 1;
  }
  return `${base.slice(0, 1)}…`;
}

function detectPercentScale(steps: readonly SurvivalCurveStep[]): boolean {
  for (const s of steps) {
    if (Number.isFinite(s.survival) && s.survival > 1.0001) return true;
    if (s.ciHigh !== undefined && Number.isFinite(s.ciHigh) && s.ciHigh > 1.0001) return true;
    if (s.ciLow !== undefined && Number.isFinite(s.ciLow) && s.ciLow > 1.0001) return true;
  }
  return false;
}

function convertSurvivalScale(v: number, inputIsPercent: boolean, yScale: number): number {
  if (inputIsPercent) {
    return yScale === 100 ? v : v / 100;
  }
  return yScale === 100 ? v * 100 : v;
}

function evaluateSurvivalAtTime(
  steps: readonly SurvivalCurveStep[],
  t: number,
  inputIsPercent: boolean,
  scale: number,
): number {
  let val = 1 * scale;
  for (const s of steps) {
    if (s.time <= t + 1e-12) {
      val = convertSurvivalScale(s.survival, inputIsPercent, scale);
    } else {
      break;
    }
  }
  return val;
}

function evaluateAtRiskAtTime(steps: readonly SurvivalCurveStep[], t: number): number {
  if (steps.length === 0) return 0;
  // Number at risk at time t is the atRisk immediately entering time >= t
  for (const s of steps) {
    if (s.time >= t - 1e-12) {
      return s.atRisk ?? 0;
    }
  }
  // After the last observed time: remaining atRisk minus events & censored at last step
  const last = steps[steps.length - 1];
  const rem = (last.atRisk ?? 0) - (last.events ?? 0) - (last.censored ?? 0);
  return Math.max(0, rem);
}

/**
 * Build a complete physical-mm Kaplan-Meier survival `SceneDocument` with aligned risk table.
 */
export function buildSurvivalPlotScene(input: SurvivalPlotRenderInput): SceneDocument {
  const widthMm = input.widthMm ?? 89;
  const showRiskTable = input.showRiskTable !== false && input.arms.length > 0;
  const typo: TypographySpec = { ...DEFAULT_TYPOGRAPHY, ...input.typography };
  const palette = input.palette ?? DEFAULT_SURV_PALETTE;
  const yMode = input.yMode ?? 'percent';
  const yScale = yMode === 'percent' ? 100 : 1;

  const titleLayout = computeTitleLayout(input.title, widthMm, typo);
  const stdRiskRowH = 3.4;
  const stdRiskHeaderGap = 11.2;
  const stdRiskHeaderStep = 3.4;
  const stdRiskBottomPad = 1.6;
  const stdReservedBottom = showRiskTable
    ? stdRiskHeaderGap + stdRiskHeaderStep + Math.max(0, input.arms.length - 1) * stdRiskRowH + stdRiskBottomPad
    : 13.5;

  const isCompactVertical =
    input.heightMm !== undefined &&
    input.heightMm - titleLayout.marginTopMm - stdReservedBottom < 20;

  const riskRowH = isCompactVertical ? 2.6 : stdRiskRowH;
  const riskHeaderGap = isCompactVertical ? 10.4 : stdRiskHeaderGap;
  const riskHeaderStep = isCompactVertical ? 2.6 : stdRiskHeaderStep;
  const riskBottomPad = isCompactVertical ? 1.4 : stdRiskBottomPad;
  const marginTop = isCompactVertical
    ? input.title
      ? Math.min(titleLayout.marginTopMm, titleLayout.lines.length > 1 ? 9.5 : 6.5)
      : 3.8
    : titleLayout.marginTopMm;
  const reservedBottom = showRiskTable
    ? riskHeaderGap + riskHeaderStep + Math.max(0, input.arms.length - 1) * riskRowH + riskBottomPad
    : isCompactVertical
      ? 11.5
      : 13.5;

  // Reserve riskTableH BEFORE sizing box.height, and auto-grow heightMm only if too many arms
  // would compress the survival plot below a readable 14 mm height.
  const defaultHeightMm = 66 + (showRiskTable ? 4.8 + input.arms.length * stdRiskRowH : 0);
  const requestedHeightMm = input.heightMm ?? defaultHeightMm;
  const heightMm = showRiskTable
    ? Math.max(requestedHeightMm, marginTop + 14.0 + reservedBottom)
    : requestedHeightMm;

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: typo.backgroundColor,
    defaultFontFamily: typo.fontFamily,
    metadata: { title: input.title ?? 'Kaplan-Meier Survival' },
  });

  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: widthMm,
    height: heightMm,
    fill: typo.backgroundColor,
  });

  let maxTime = 0;
  for (const arm of input.arms) {
    for (const s of arm.steps) {
      if (Number.isFinite(s.time) && s.time > maxTime) maxTime = s.time;
    }
    for (const ct of arm.censoredTimes ?? []) {
      if (Number.isFinite(ct) && ct > maxTime) maxTime = ct;
    }
  }
  if (maxTime <= 0) maxTime = 1;

  const marginRight = 5.0;

  // Dynamically compute risk-table arm-label column clearance and left margin
  // so arm labels never crowd the t=0 risk count (edge-to-edge padding >= 4.5 mm).
  let riskFontSizePt = Math.max(5.5, typo.tickLabelSizePt);
  const firstTickTime = input.xAxis?.min ?? 0;
  let firstCountHalfWidthMm = 1.2;
  if (showRiskTable) {
    for (const arm of input.arms) {
      const sorted = [...arm.steps].sort((a, b) => a.time - b.time);
      const n0 = evaluateAtRiskAtTime(sorted, firstTickTime);
      const hw = estimateTextWidthMm(String(n0), riskFontSizePt, false) / 2;
      if (hw > firstCountHalfWidthMm) firstCountHalfWidthMm = hw;
    }
  }
  const riskLabelOffsetMm = Math.max(
    MIN_RISK_LABEL_CLEARANCE_MM,
    firstCountHalfWidthMm + MIN_RISK_LABEL_CLEARANCE_MM,
  );
  const formattedArmLabels = input.arms.map((arm) => formatRiskArmLabel(arm.label));
  let displayRiskLabels = formattedArmLabels;
  let marginLeft = 15.0;

  if (showRiskTable) {
    const maxLabelWidthMm = Math.max(
      estimateTextWidthMm('No. at risk', riskFontSizePt, true),
      ...formattedArmLabels.map((lbl) => estimateTextWidthMm(lbl, riskFontSizePt, true)),
    );
    const idealMarginLeft = Math.max(
      19.5,
      RISK_TABLE_LEFT_PAD_MM + maxLabelWidthMm + riskLabelOffsetMm,
    );
    const minPlotWidthMm = widthMm >= 65 ? 30.0 : 24.0;
    const maxMarginLeft = Math.max(19.5, widthMm - marginRight - minPlotWidthMm);

    if (idealMarginLeft <= maxMarginLeft) {
      marginLeft = idealMarginLeft;
    } else {
      marginLeft = maxMarginLeft;
      const availLabelWidthMm = Math.max(
        6.0,
        marginLeft - riskLabelOffsetMm - RISK_TABLE_LEFT_PAD_MM,
      );
      if (maxLabelWidthMm > availLabelWidthMm && maxLabelWidthMm > 0) {
        const scaledPt = riskFontSizePt * (availLabelWidthMm / maxLabelWidthMm);
        riskFontSizePt = Math.max(5.0, Math.min(riskFontSizePt, scaledPt));
      }
      displayRiskLabels = formattedArmLabels.map((lbl) =>
        fitRiskLabelToWidthMm(lbl, riskFontSizePt, availLabelWidthMm),
      );
    }
  }

  const box: PlotBoxMm = {
    x: marginLeft,
    y: marginTop,
    width: Math.max(24, widthMm - marginLeft - marginRight),
    height: Math.max(14, heightMm - marginTop - reservedBottom),
  };

  const xAxis = createAxisMapper(
    0,
    maxTime,
    box.x,
    box.x + box.width,
    { includeZero: true, min: 0, ...input.xAxis },
    5,
  );
  const yAxis = createAxisMapper(
    0,
    yScale,
    box.y + box.height,
    box.y,
    {
      min: 0,
      max: yScale,
      explicitTicks: yMode === 'percent' ? [0, 20, 40, 60, 80, 100] : [0, 0.2, 0.4, 0.6, 0.8, 1.0],
      ...input.yAxis,
    },
    6,
  );
  doc.metadata = {
    ...doc.metadata,
    plotBoxMm: box,
    xDomain: { min: xAxis.domainMin, max: xAxis.domainMax, scale: xAxis.scale, reverse: input.xAxis?.reverse },
    yDomain: { min: yAxis.domainMin, max: yAxis.domainMax, scale: yAxis.scale, reverse: input.yAxis?.reverse },
  };

  renderAxesToScene(
    doc,
    box,
    xAxis,
    yAxis,
    { label: input.xAxis?.label ?? 'Time', ...input.xAxis },
    { label: input.yAxis?.label ?? (yMode === 'percent' ? 'Survival (%)' : 'Survival Probability'), ...input.yAxis },
    typo,
  );
  renderPlotTitleToScene(doc, input.title, typo);

  const clipId = registerPlotClip(doc, 'km-plot-clip', {
    x: box.x,
    y: box.y - 0.5,
    width: box.width + 0.5,
    height: box.height + 1.0,
  });

  const bandLayer = getOrCreateLayer(doc, 'confidence-bands');
  const curveLayer = getOrCreateLayer(doc, 'fit-curves');
  const pointsLayer = getOrCreateLayer(doc, 'data-points');
  const annLayer = getOrCreateLayer(doc, 'annotations');

  // Optional 50% median survival horizontal reference line
  if (input.showMedianLine) {
    const midY = yAxis.toMm(yScale * 0.5);
    curveLayer.nodes.push({
      kind: 'line',
      x1: box.x,
      y1: midY,
      x2: box.x + box.width,
      y2: midY,
      stroke: typo.mutedColor,
      strokeWidth: 0.2,
      strokeDasharray: [1.0, 1.0],
    });
  }

  const legendItems: LegendItem[] = [];

  for (let ai = 0; ai < input.arms.length; ai++) {
    const arm = input.arms[ai];
    const color = arm.color ?? palette[ai % palette.length];
    const sorted = [...arm.steps].sort((a, b) => a.time - b.time);
    const inputIsPercent = detectPercentScale(sorted);
    const normVal = (v: number) => convertSurvivalScale(v, inputIsPercent, yScale);

    legendItems.push({
      label: arm.label,
      color,
      swatch: arm.dashArray ? 'dashed' : 'line',
      dashArray: arm.dashArray,
    });

    if (sorted.length === 0) continue;

    // Ensure curve starts at t=0, S=1 (or S=100% on percent scale)
    const startRaw = inputIsPercent ? 100 : 1;
    const seq: SurvivalCurveStep[] =
      sorted[0].time > 0
        ? [{ time: 0, survival: startRaw, ciLow: startRaw, ciHigh: startRaw, atRisk: sorted[0].atRisk }, ...sorted]
        : sorted;

    // 1. Confidence band stepped polygon
    if (input.showConfidenceBands !== false && seq.some((s) => s.ciLow !== undefined && s.ciHigh !== undefined)) {
      const upper: Array<[number, number]> = [];
      const lower: Array<[number, number]> = [];
      let prevHi = normVal(seq[0].ciHigh ?? seq[0].survival);
      let prevLo = normVal(seq[0].ciLow ?? seq[0].survival);
      const x0 = xAxis.toMm(seq[0].time);
      if (seq[0].time === 0 && (prevHi < yScale - 1e-9 || prevLo < yScale - 1e-9)) {
        upper.push([x0, yAxis.toMm(yScale)]);
        lower.push([x0, yAxis.toMm(yScale)]);
      }
      upper.push([x0, yAxis.toMm(prevHi)]);
      lower.push([x0, yAxis.toMm(prevLo)]);

      for (let i = 1; i < seq.length; i++) {
        const tx = xAxis.toMm(seq[i].time);
        const hi = normVal(seq[i].ciHigh ?? seq[i].survival);
        const lo = normVal(seq[i].ciLow ?? seq[i].survival);
        // Horizontal carry then vertical step
        upper.push([tx, yAxis.toMm(prevHi)], [tx, yAxis.toMm(hi)]);
        lower.push([tx, yAxis.toMm(prevLo)], [tx, yAxis.toMm(lo)]);
        prevHi = hi;
        prevLo = lo;
      }

      const poly = [...upper, ...lower.reverse()];
      bandLayer.nodes.push({
        kind: 'polygon',
        points: poly,
        fill: color,
        fillOpacity: 0.16,
        stroke: 'none',
        clipId,
        dataAttr: { role: 'survival-ci-band', arm: arm.label },
      });
    }

    // 2. Step-function survival polyline (including t=0 vertical drop when events occur at t=0)
    const stepPts: Array<[number, number]> = [];
    let prevS = normVal(seq[0].survival);
    const xStart = xAxis.toMm(seq[0].time);
    if (seq[0].time === 0 && prevS < yScale - 1e-9) {
      stepPts.push([xStart, yAxis.toMm(yScale)]);
    }
    stepPts.push([xStart, yAxis.toMm(prevS)]);
    for (let i = 1; i < seq.length; i++) {
      const tx = xAxis.toMm(seq[i].time);
      const curS = normVal(seq[i].survival);
      stepPts.push([tx, yAxis.toMm(prevS)]);
      if (Math.abs(curS - prevS) > 1e-9) {
        stepPts.push([tx, yAxis.toMm(curS)]);
      }
      prevS = curS;
    }

    curveLayer.nodes.push({
      kind: 'polyline',
      points: stepPts,
      fill: 'none',
      stroke: color,
      strokeWidth: Math.max(0.45, typo.dataLineWidthMm),
      strokeDasharray: arm.dashArray,
      clipId,
      dataAttr: { role: 'survival-curve', arm: arm.label },
    });

    // 3. Censoring ticks (`|`) along the step curve
    if (input.showCensoringTicks !== false) {
      const censorTimes: number[] = [...(arm.censoredTimes ?? [])];
      for (const s of sorted) {
        if ((s.censored ?? 0) > 0) censorTimes.push(s.time);
      }
      const tickHalfH = 1.05;
      for (const ct of censorTimes) {
        const cx = xAxis.toMm(ct);
        const sy = yAxis.toMm(evaluateSurvivalAtTime(seq, ct, inputIsPercent, yScale));
        pointsLayer.nodes.push({
          kind: 'line',
          x1: cx,
          y1: sy - tickHalfH,
          x2: cx,
          y2: sy + tickHalfH,
          stroke: color,
          strokeWidth: 0.28,
          clipId,
          dataAttr: { role: 'censor-tick', arm: arm.label },
        });
      }
    }

    // Optional median drop-line per arm
    if (input.showMedianLine && arm.medianSurvival && Number.isFinite(arm.medianSurvival)) {
      const mx = xAxis.toMm(arm.medianSurvival);
      const midY = yAxis.toMm(yScale * 0.5);
      curveLayer.nodes.push({
        kind: 'line',
        x1: mx,
        y1: midY,
        x2: mx,
        y2: box.y + box.height,
        stroke: color,
        strokeWidth: 0.22,
        strokeDasharray: [0.8, 0.8],
      });
    }
  }

  // Statistical callout (Log-rank p & Hazard Ratio) — wrapped & backplated strictly within box.width
  if (input.statCallout) {
    const calloutFontPt = Math.max(6.0, typo.annotationSizePt - (box.width < 42 ? 0.6 : 0));
    const padX = 1.4;
    const padY = 1.1;
    const maxTextW = Math.max(12, box.width - 2.4 - padX * 2);

    const rawLines: string[] = [];
    if (input.statCallout.logRankP !== undefined && Number.isFinite(input.statCallout.logRankP)) {
      const testLabel =
        input.statCallout.testLabel ??
        (input.statCallout.comparisonTest === 'gehan_breslow_wilcoxon'
          ? 'Gehan-Breslow-Wilcoxon'
          : input.statCallout.comparisonTest === 'log_rank_trend'
            ? 'Log-rank trend'
            : 'Log-rank');
      rawLines.push(`${testLabel} ${formatPValueLabel(input.statCallout.logRankP, 'exact')}`);
    }
    if (input.statCallout.hazardRatio !== undefined && Number.isFinite(input.statCallout.hazardRatio)) {
      const hr = input.statCallout.hazardRatio.toFixed(2);
      const ciPct =
        input.statCallout.ciLevelPercent !== undefined && Number.isFinite(input.statCallout.ciLevelPercent)
          ? Number(input.statCallout.ciLevelPercent.toPrecision(4)).toString()
          : '95';
      const hasFiniteCi =
        input.statCallout.hrCiLow !== undefined &&
        input.statCallout.hrCiHigh !== undefined &&
        Number.isFinite(input.statCallout.hrCiLow) &&
        Number.isFinite(input.statCallout.hrCiHigh);
      const ci = hasFiniteCi
        ? `(${ciPct}% CI ${input.statCallout.hrCiLow!.toFixed(2)}–${input.statCallout.hrCiHigh!.toFixed(2)})`
        : '';
      const combined = ci ? `HR = ${hr} ${ci}` : `HR = ${hr}`;
      if (ci && estimateTextWidthMm(combined, calloutFontPt) > maxTextW) {
        rawLines.push(`HR = ${hr}`, ci);
      } else {
        rawLines.push(combined);
      }
    }
    if (input.statCallout.customLines) {
      rawLines.push(...input.statCallout.customLines);
    }

    const lines: string[] = [];
    for (const rl of rawLines) {
      if (estimateTextWidthMm(rl, calloutFontPt) > maxTextW) {
        lines.push(...wrapTextToWidthMm(rl, calloutFontPt, maxTextW, { maxLines: 2, ellipsis: true }));
      } else {
        lines.push(rl);
      }
    }

    if (lines.length > 0) {
      const lineStep = calloutFontPt * PT_TO_MM * 1.38;
      const textMaxW = Math.max(
        8,
        ...lines.map((l) => estimateTextWidthMm(l, calloutFontPt)),
      );
      const rectW = Math.min(box.width - 2.0, textMaxW + padX * 2);
      const rectH = padY * 2 + lines.length * lineStep;

      // Avoid colliding with legend when legend is in bottom-left
      const placeBottomLeft = input.legendPosition !== 'bottom-left';
      const idealX = placeBottomLeft
        ? box.x + 1.4
        : box.x + box.width - rectW - 1.4;
      const idealY = placeBottomLeft
        ? box.y + box.height - rectH - 1.4
        : box.y + 1.4;
      const cx = Math.max(box.x + 1.0, Math.min(box.x + box.width - rectW - 1.0, idealX));
      const cy = Math.max(box.y + 1.0, Math.min(box.y + box.height - rectH - 1.0, idealY));

      annLayer.nodes.push({
        kind: 'rect',
        id: 'survival-stat-callout-bg',
        x: cx,
        y: cy,
        width: rectW,
        height: rectH,
        rx: 0.6,
        fill: typo.backgroundColor,
        fillOpacity: 0.9,
        stroke: typo.gridColor,
        strokeWidth: 0.18,
        dataAttr: { role: 'survival-stat-callout-bg' },
      });

      for (let i = 0; i < lines.length; i++) {
        annLayer.nodes.push({
          kind: 'text',
          x: cx + padX,
          y: cy + padY + (i + 0.5) * lineStep,
          text: lines[i],
          fontFamily: typo.fontFamily,
          fontSizePt: calloutFontPt,
          fill: typo.inkColor,
          textAnchor: 'start',
          dominantBaseline: 'central',
          dataAttr: { role: 'survival-stat-callout' },
        });
      }
    }
  }

  // Aligned Number-at-Risk Table directly below X-axis ticks
  if (showRiskTable) {
    const majorXTicks = xAxis.ticks.filter((t) => t.major);
    const tableTopY = box.y + box.height + riskHeaderGap;
    const firstTickX = majorXTicks.length > 0 ? Math.min(box.x, majorXTicks[0].positionMm) : box.x;
    const riskLabelX = firstTickX - riskLabelOffsetMm;

    annLayer.nodes.push({
      kind: 'text',
      id: 'risk-table-header',
      x: riskLabelX,
      y: tableTopY,
      text: 'No. at risk',
      fontFamily: typo.fontFamily,
      fontSizePt: riskFontSizePt,
      fontWeight: 'bold',
      fill: typo.inkColor,
      textAnchor: 'end',
      dataAttr: { role: 'risk-table-header' },
    });

    for (let ai = 0; ai < input.arms.length; ai++) {
      const arm = input.arms[ai];
      const color = arm.color ?? palette[ai % palette.length];
      const rowY = tableTopY + riskHeaderStep + ai * riskRowH;
      const sorted = [...arm.steps].sort((a, b) => a.time - b.time);

      // Arm name label aligned left of plot box with >= 4.5 mm clearance before t=0 count
      const shortLabel = displayRiskLabels[ai] ?? formatRiskArmLabel(arm.label);
      annLayer.nodes.push({
        kind: 'text',
        x: riskLabelX,
        y: rowY,
        text: shortLabel,
        fontFamily: typo.fontFamily,
        fontSizePt: riskFontSizePt,
        fontWeight: 'bold',
        fill: color,
        textAnchor: 'end',
        dataAttr: { role: 'risk-table-arm', arm: arm.label },
      });

      // Exact number at risk aligned vertically with every major X tick
      for (const tick of majorXTicks) {
        const nRisk = evaluateAtRiskAtTime(sorted, tick.value);
        annLayer.nodes.push({
          kind: 'text',
          x: tick.positionMm,
          y: rowY,
          text: String(nRisk),
          fontFamily: typo.fontFamily,
          fontSizePt: riskFontSizePt,
          fill: typo.inkColor,
          textAnchor: 'middle',
          dataAttr: { role: 'risk-table-cell', arm: arm.label, time: String(tick.value) },
        });
      }
    }
  }

  if (input.showLegend !== false && legendItems.length > 0) {
    renderLegendToScene(doc, legendItems, box, typo, {
      position: input.legendPosition ?? 'top-right',
      overrideXMm: input.legendOverrideMm?.x,
      overrideYMm: input.legendOverrideMm?.y,
      frame: input.legendFrame,
    });
  }

  return doc;
}
