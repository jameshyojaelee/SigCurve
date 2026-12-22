/**
 * First-Class SuperPlot SceneGraph Builder (Lord et al., JCB 2020).
 *
 * Renders hierarchical experimental replicates cleanly without pseudoreplication:
 * 1. Transparent color-coded technical observations (beeswarmed within each condition)
 * 2. Bold biological-replicate summary markers (per-donor/per-experiment means or medians)
 *    using distinct shapes + crisp dark outlines
 * 3. Nested summary crossbar & error bar computed across biological replicate means (Mean ± SD
 *    by default, or Mean ± SEM / 95% CI)
 * 4. Optional paired connecting lines between matched biological replicates across conditions
 * 5. Automatic collision-free significance brackets
 */

import { tQuantile } from '../math/index.js';
import type { PlotAnnotation, ReferenceLineSpec } from '../schema/index.js';
import {
  DEFAULT_TYPOGRAPHY,
  computeBeeswarmOffsetsMm,
  computeCategoryXLabelLayout,
  computeTitleLayout,
  createAxisMapper,
  estimateBracketTierCount,
  estimateLegendMetricsMm,
  estimateTextWidthMm,
  layoutSignificanceBrackets,
  renderAxesToScene,
  renderLegendToScene,
  renderPlotTitleToScene,
  renderSignificanceBracketsToScene,
  type AxisMapper,
  type SceneAxisSpec,
  type LegendItem,
  type PlotBoxMm,
  type SignificanceBracketInput,
  type TypographySpec,
} from './layout.js';
import {
  PT_TO_MM,
  arrayMinMax,
  createEmptySceneDocument,
  createMarkerNode,
  getOrCreateLayer,
  type MarkerShape,
  type SceneDocument,
} from './types.js';

export interface SuperPlotBioReplicate {
  id: string;
  label: string;
  /** Technical observation values belonging to this biological replicate */
  values: number[];
  /** Optional excluded technical values rendered as hollow crosses */
  excludedValues?: number[];
}

export interface SuperPlotCondition {
  id: string;
  label: string;
  replicates: SuperPlotBioReplicate[];
}

export interface SuperPlotRenderInput {
  title?: string;
  conditions: SuperPlotCondition[];
  widthMm?: number;
  heightMm?: number;
  yAxis?: SceneAxisSpec;
  xLabel?: string;
  /** Color palette indexed by biological replicate index (consistent across conditions!) */
  replicateColors?: readonly string[];
  replicateShapes?: readonly MarkerShape[];
  /** Technical observation opacity (default 0.30 per VISUAL_DESIGN_SPEC §3). */
  techDotOpacity?: number;
  /** Whether to render individual technical observation dots. Default: true. */
  showTechDots?: boolean;
  /** Technical observation diameter in pt (default 2.5 pt). */
  techDotSizePt?: number;
  /** Biological replicate mean symbol diameter in pt (default 6 pt). */
  bioMeanSizePt?: number;
  /** Color observations/means by biological batch (default) or by condition group. */
  colorBy?: 'batch' | 'group';
  /** Optional group colors when colorBy === 'group'. */
  groupColors?: readonly string[];
  /** Biological replicate summary statistic. Default: 'mean'. */
  bioSummary?: 'mean' | 'median';
  /** Nested error bar across biological means. Default: 'sd' (Mean ± SD). */
  errorBar?: 'sd' | 'sem' | 'ci95' | 'iqr' | 'range' | 'none';
  /** Draw subtle paired lines connecting the same biological replicate across conditions. */
  connectPairedReplicates?: boolean;
  /** Show independent biological & technical observation counts below each condition. Default: true. */
  showCounts?: boolean;
  /** Show legend identifying biological replicates (e.g., Donor 1, Donor 2, Donor 3). */
  showLegend?: boolean;
  legendPosition?: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left' | 'right' | 'top';
  legendOverrideMm?: { x: number; y: number };
  legendFrame?: boolean;
  referenceLines?: readonly ReferenceLineSpec[];
  annotations?: readonly PlotAnnotation[];
  brackets?: Array<{
    id: string;
    groupAIndex: number;
    groupBIndex: number;
    pValue?: number;
    label?: string;
    labelStyle?: 'stars' | 'exact' | 'exact_p' | 'both';
    overrideYMm?: number;
  }>;
  typography?: Partial<TypographySpec>;
}

const DEFAULT_BIO_COLORS = [
  '#0072B2',
  '#D55E00',
  '#009E73',
  '#CC79A7',
  '#E69F00',
  '#56B4E9',
];

const DEFAULT_BIO_SHAPES: readonly MarkerShape[] = [
  'circle',
  'triangle',
  'square',
  'diamond',
  'triangle-down',
];

function meanOf(vals: readonly number[]): number {
  if (vals.length === 0) return Number.NaN;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

function quantileOf(vals: readonly number[], p: number): number {
  if (vals.length === 0) return Number.NaN;
  const s = [...vals].sort((a, b) => a - b);
  if (s.length === 1) return s[0];
  const idx = p * (s.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return s[lo] * (1 - frac) + s[hi] * frac;
}

function medianOf(vals: readonly number[]): number {
  return quantileOf(vals, 0.5);
}

function sampleSdOf(vals: readonly number[]): number {
  if (vals.length < 2) return 0;
  const m = meanOf(vals);
  let ss = 0;
  for (const v of vals) ss += (v - m) * (v - m);
  return Math.sqrt(ss / (vals.length - 1));
}

function computeNestedInterval(
  bioVals: readonly number[],
  errorBarMode: NonNullable<SuperPlotRenderInput['errorBar']>,
): { center: number; low: number; high: number; hasBar: boolean } {
  if (bioVals.length === 0) {
    return { center: Number.NaN, low: Number.NaN, high: Number.NaN, hasBar: false };
  }
  if (errorBarMode === 'iqr') {
    const center = medianOf(bioVals);
    if (bioVals.length < 2) return { center, low: center, high: center, hasBar: false };
    const low = quantileOf(bioVals, 0.25);
    const high = quantileOf(bioVals, 0.75);
    return { center, low, high, hasBar: high > low };
  }
  if (errorBarMode === 'range') {
    const center = medianOf(bioVals);
    if (bioVals.length < 2) return { center, low: center, high: center, hasBar: false };
    const { min: low, max: high } = arrayMinMax(bioVals);
    return { center, low, high, hasBar: high > low };
  }
  const grandMean = meanOf(bioVals);
  if (errorBarMode === 'none' || bioVals.length < 2) {
    return { center: grandMean, low: grandMean, high: grandMean, hasBar: false };
  }
  const grandSd = sampleSdOf(bioVals);
  const grandSem = grandSd / Math.sqrt(bioVals.length);
  const halfErr =
    errorBarMode === 'sem'
      ? grandSem
      : errorBarMode === 'ci95'
        ? grandSem * tQuantile(0.975, bioVals.length - 1)
        : grandSd;
  return {
    center: grandMean,
    low: grandMean - halfErr,
    high: grandMean + halfErr,
    hasBar: Number.isFinite(halfErr) && halfErr > 0,
  };
}

function renderSuperPlotReferenceLines(
  doc: SceneDocument,
  refLines: readonly ReferenceLineSpec[] | undefined,
  box: PlotBoxMm,
  yAxis: AxisMapper,
  typo: TypographySpec,
): void {
  if (!refLines || refLines.length === 0) return;
  const layer = getOrCreateLayer(doc, 'grid');
  const annLayer = getOrCreateLayer(doc, 'annotations');
  const refFontPt = Math.max(6.0, typo.annotationSizePt - 0.5);
  for (const rl of refLines) {
    if (rl.axis !== 'y') continue;
    const stroke = rl.color ?? typo.mutedColor;
    const strokeWidth = (rl.strokeWidthPt ?? 0.6) * PT_TO_MM;
    const dash = rl.dashArray
      ? rl.dashArray
          .split(/[\s,]+/)
          .map(Number)
          .filter((n) => Number.isFinite(n) && n > 0)
      : [1.2, 1.0];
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
  }
}

function renderSuperPlotAnnotations(
  doc: SceneDocument,
  annotations: readonly PlotAnnotation[] | undefined,
  yAxis: AxisMapper,
  typo: TypographySpec,
): void {
  if (!annotations || annotations.length === 0) return;
  const annLayer = getOrCreateLayer(doc, 'annotations');
  for (const ann of annotations) {
    const xMm = ann.xMm;
    const yMm =
      ann.anchorSpace === 'data' && ann.yData !== undefined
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

/**
 * Build a complete physical-mm SuperPlot `SceneDocument`.
 */
export function buildSuperPlotScene(input: SuperPlotRenderInput): SceneDocument {
  const widthMm = input.widthMm ?? 89;
  const heightMm = input.heightMm ?? 68;
  const typo: TypographySpec = { ...DEFAULT_TYPOGRAPHY, ...input.typography };
  const bioColors = input.replicateColors ?? DEFAULT_BIO_COLORS;
  const groupColors = input.groupColors ?? bioColors;
  const bioShapes = input.replicateShapes ?? DEFAULT_BIO_SHAPES;
  const bioSummaryMode = input.bioSummary ?? 'mean';
  const errorBarMode = input.errorBar ?? 'sd';
  const colorBy = input.colorBy ?? 'batch';
  const showTechDots = input.showTechDots !== false;
  const isLogY =
    input.yAxis?.scale === 'log10' ||
    input.yAxis?.scale === 'log2' ||
    input.yAxis?.scale === 'ln';

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: typo.backgroundColor,
    defaultFontFamily: typo.fontFamily,
    metadata: { title: input.title ?? 'SuperPlot' },
  });

  const bgLayer = getOrCreateLayer(doc, 'background');
  bgLayer.nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: widthMm,
    height: heightMm,
    fill: typo.backgroundColor,
  });

  // Track unique biological replicate labels up front so we can size outside_right legend margin
  const bioRegistry = new Map<string, { idx: number; label: string }>();
  for (const cond of input.conditions) {
    for (const rep of cond.replicates) {
      if (!bioRegistry.has(rep.label)) {
        bioRegistry.set(rep.label, { idx: bioRegistry.size, label: rep.label });
      }
    }
  }

  // Pre-compute biological summaries & nested error intervals so Y-axis auto-extent includes error bars!
  const condPrecomputed = input.conditions.map((cond) => {
    const bioSummaries: Array<{ label: string; bioIdx: number; value: number }> = [];
    for (const rep of cond.replicates) {
      const finite = rep.values.filter(Number.isFinite);
      if (finite.length === 0) continue;
      const reg = bioRegistry.get(rep.label)!;
      const summaryVal = bioSummaryMode === 'median' ? medianOf(finite) : meanOf(finite);
      bioSummaries.push({ label: rep.label, bioIdx: reg.idx, value: summaryVal });
    }
    const interval = computeNestedInterval(
      bioSummaries.map((b) => b.value),
      errorBarMode,
    );
    return { bioSummaries, interval };
  });

  // Collect all finite technical values + nested error bar extents for Y-axis scaling
  const allVals: number[] = [];
  const pushY = (v: number) => {
    if (!Number.isFinite(v)) return;
    if (isLogY && v <= 0) return;
    allVals.push(v);
  };
  for (let ci = 0; ci < input.conditions.length; ci++) {
    const cond = input.conditions[ci];
    for (const rep of cond.replicates) {
      for (const v of rep.values) pushY(v);
      for (const v of rep.excludedValues ?? []) pushY(v);
    }
    const { bioSummaries, interval } = condPrecomputed[ci];
    for (const b of bioSummaries) pushY(b.value);
    if (Number.isFinite(interval.center)) pushY(interval.center);
    if (interval.hasBar) {
      pushY(interval.low);
      pushY(interval.high);
    }
  }

  const legendItems: LegendItem[] =
    colorBy === 'group'
      ? input.conditions.map((c, ci) => ({
          label: c.label,
          color: groupColors[ci % groupColors.length],
          swatch: 'circle',
          markerShape: 'circle',
        }))
      : [...bioRegistry.values()].map((reg) => ({
          label: reg.label,
          color: bioColors[reg.idx % bioColors.length],
          swatch: 'circle',
          markerShape: bioShapes[reg.idx % bioShapes.length],
        }));

  const valExtent = arrayMinMax(allVals);
  const rawMin = allVals.length > 0 ? valExtent.min : (isLogY ? 1 : 0);
  const rawMax = allVals.length > 0 ? valExtent.max : 10;
  const span = Math.max(1e-6, rawMax - rawMin);

  const hasLegendRight = input.showLegend !== false && input.legendPosition === 'right' && legendItems.length > 0;
  const titleLayout = computeTitleLayout(input.title, widthMm, typo);
  const baseMarginLeft = input.yAxis?.label ? 15.5 : 11.5;
  const estLegW = hasLegendRight ? estimateLegendMetricsMm(legendItems, typo.legendSizePt).widthMm : 0;
  const minPlotW = Math.min(24, widthMm * 0.42);
  const maxMarginRight = Math.max(14, widthMm - baseMarginLeft - minPlotW);
  const marginRight = hasLegendRight
    ? Math.min(maxMarginRight, Math.max(18, estLegW + 4.0))
    : 4.5;

  const approxPlotW = Math.max(20, widthMm - baseMarginLeft - marginRight);
  const catLayout = computeCategoryXLabelLayout(
    input.conditions.map((c) => c.label),
    approxPlotW,
    typo.tickLabelSizePt,
    heightMm,
  );
  const marginLeft = Math.min(widthMm * 0.36, baseMarginLeft + catLayout.extraLeftMm);
  const marginTop = titleLayout.marginTopMm;
  const marginBottom = (input.xLabel ? 14.5 : 10.0) + catLayout.extraBottomMm;

  const box: PlotBoxMm = {
    x: marginLeft,
    y: marginTop,
    width: Math.max(20, widthMm - marginLeft - marginRight),
    height: Math.max(18, heightMm - marginTop - marginBottom),
  };

  const nCond = Math.max(1, input.conditions.length);
  const slotW = box.width / nCond;
  const condCenters = input.conditions.map((c, idx) => ({
    label: c.label,
    xMm: box.x + (idx + 0.5) * slotW,
  }));

  // Allocate physical-mm headroom for stacked significance brackets
  const bracketSpans = (input.brackets ?? [])
    .filter(
      (b) =>
        b.groupAIndex >= 0 &&
        b.groupAIndex < condCenters.length &&
        b.groupBIndex >= 0 &&
        b.groupBIndex < condCenters.length,
    )
    .map((b) => ({
      left: condCenters[b.groupAIndex].xMm,
      right: condCenters[b.groupBIndex].xMm,
    }));
  const bracketTiers = estimateBracketTierCount(bracketSpans);
  const neededHeadroomMm =
    bracketTiers > 0
      ? 2.4 + Math.max(0, bracketTiers - 1) * 4.2 + typo.annotationSizePt * PT_TO_MM + 1.4
      : 0;
  const headroomFrac =
    bracketTiers > 0
      ? Math.min(0.55, Math.max(0.22, neededHeadroomMm / Math.max(14, box.height)))
      : 0.08;
  const extraAboveMax =
    bracketTiers > 0
      ? span * (headroomFrac / Math.max(0.35, 1 - headroomFrac))
      : span * 0.08;
  const isReversedY = Boolean(input.yAxis?.reverse);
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
  } else {
    if (isReversedY) {
      yMinIn = rawMin - extraAboveMax;
      yMaxIn = rawMax + span * 0.05;
    } else {
      yMinIn = rawMin >= 0 ? Math.max(0, rawMin - span * 0.04) : rawMin - span * 0.04;
      yMaxIn = rawMax + extraAboveMax;
    }
  }

  const yAxis = createAxisMapper(
    yMinIn,
    yMaxIn,
    box.y + box.height,
    box.y,
    { includeZero: isLogY ? false : (input.yAxis?.includeZero ?? false), ...input.yAxis },
    5,
  );
  doc.metadata = {
    ...doc.metadata,
    plotBoxMm: box,
    yDomain: {
      min: yAxis.domainMin,
      max: yAxis.domainMax,
      scale: yAxis.scale,
      reverse: input.yAxis?.reverse,
    },
  };

  renderAxesToScene(
    doc,
    box,
    null,
    yAxis,
    { label: input.xLabel },
    input.yAxis ?? {},
    typo,
    {
      xCategories: condCenters,
      rotateXLabelsDeg: catLayout.rotateDeg,
      xTickFontSizePt: catLayout.tickFontSizePt,
    },
  );
  renderPlotTitleToScene(doc, input.title, typo);
  renderSuperPlotReferenceLines(doc, input.referenceLines, box, yAxis, typo);

  const pointsLayer = getOrCreateLayer(doc, 'data-points');
  const errorLayer = getOrCreateLayer(doc, 'error-bars');
  const fitLayer = getOrCreateLayer(doc, 'fit-curves');

  const swarmHalfW = Math.min(slotW * 0.34, 7.5);
  const techR = ((input.techDotSizePt ?? 2.5) * 0.5) * PT_TO_MM;
  const techOpacity = input.techDotOpacity ?? 0.3;
  const bioR = ((input.bioMeanSizePt ?? 6.0) * 0.5) * PT_TO_MM;

  const condTopYMm: number[] = [];
  // Store bio replicate marker coordinates for optional paired connecting lines
  const bioCoordsByLabel = new Map<string, Array<{ condIdx: number; xMm: number; yMm: number }>>();

  for (let ci = 0; ci < input.conditions.length; ci++) {
    const cond = input.conditions[ci];
    const centerX = condCenters[ci].xMm;
    let highestYMm = box.y + box.height;

    // Flatten all technical points in this condition for unified non-overlapping beeswarm
    const flatTech: Array<{
      val: number;
      yMm: number;
      bioIdx: number;
      bioLabel: string;
      excluded: boolean;
    }> = [];
    for (const rep of cond.replicates) {
      const reg = bioRegistry.get(rep.label)!;
      for (const v of rep.values) {
        if (Number.isFinite(v)) {
          flatTech.push({
            val: v,
            yMm: yAxis.toMm(v),
            bioIdx: reg.idx,
            bioLabel: rep.label,
            excluded: false,
          });
        }
      }
      for (const v of rep.excludedValues ?? []) {
        if (Number.isFinite(v)) {
          flatTech.push({
            val: v,
            yMm: yAxis.toMm(v),
            bioIdx: reg.idx,
            bioLabel: rep.label,
            excluded: true,
          });
        }
      }
    }

    const xOffsets = computeBeeswarmOffsetsMm(
      flatTech.map((p) => p.yMm),
      techR,
      swarmHalfW,
    );

    // 1. Render transparent color-coded technical dots (when showTechDots !== false)
    if (showTechDots) {
      for (let i = 0; i < flatTech.length; i++) {
        const pt = flatTech[i];
        const px = centerX + xOffsets[i];
        const py = pt.yMm;
        if (py < highestYMm) highestYMm = py;
        const color =
          colorBy === 'group'
            ? groupColors[ci % groupColors.length]
            : bioColors[pt.bioIdx % bioColors.length];
        if (pt.excluded) {
          pointsLayer.nodes.push(
            createMarkerNode('cross', px, py, techR * 0.95, {
              stroke: typo.mutedColor,
              strokeWidth: 0.22,
              strokeOpacity: 0.65,
              dataAttr: { role: 'excluded-point', condition: cond.label },
            }),
          );
        } else {
          pointsLayer.nodes.push({
            kind: 'circle',
            cx: px,
            cy: py,
            r: techR,
            fill: color,
            fillOpacity: techOpacity,
            stroke: 'none',
            dataAttr: { role: 'technical-point', condition: cond.label, replicate: pt.bioLabel },
          });
        }
      }
    }

    // 2. Render biological replicate means/medians & nested summary crossbar + error bar
    const { bioSummaries, interval } = condPrecomputed[ci];

    if (bioSummaries.length > 0) {
      const meanY = yAxis.toMm(interval.center);
      const barHalfW = Math.min(slotW * 0.22, 4.6);
      if (meanY < highestYMm) highestYMm = meanY;

      // Horizontal grand mean/median bar (bold black)
      errorLayer.nodes.push({
        kind: 'line',
        x1: centerX - barHalfW,
        y1: meanY,
        x2: centerX + barHalfW,
        y2: meanY,
        stroke: typo.inkColor,
        strokeWidth: Math.max(0.5, typo.dataLineWidthMm * 1.25),
        strokeLinecap: 'butt',
      });

      if (interval.hasBar) {
        const truncatedLow = isLogY && interval.low <= 0;
        const effLow = truncatedLow ? yAxis.domainMin : interval.low;
        const topY = yAxis.toMm(interval.high);
        const botY = yAxis.toMm(effLow);
        const capW = Math.min(barHalfW * 0.55, 2.2);
        highestYMm = Math.min(highestYMm, topY, botY);
        errorLayer.nodes.push(
          {
            kind: 'line',
            x1: centerX,
            y1: topY,
            x2: centerX,
            y2: botY,
            stroke: typo.inkColor,
            strokeWidth: Math.max(0.32, typo.axisLineWidthMm * 1.3),
          },
          {
            kind: 'line',
            x1: centerX - capW,
            y1: topY,
            x2: centerX + capW,
            y2: topY,
            stroke: typo.inkColor,
            strokeWidth: Math.max(0.32, typo.axisLineWidthMm * 1.3),
          },
        );
        if (!truncatedLow) {
          errorLayer.nodes.push({
            kind: 'line',
            x1: centerX - capW,
            y1: botY,
            x2: centerX + capW,
            y2: botY,
            stroke: typo.inkColor,
            strokeWidth: Math.max(0.32, typo.axisLineWidthMm * 1.3),
          });
        }
      }

      // 3. Render bold biological replicate summary markers on top with crisp 0.75 pt white stroke (VISUAL_DESIGN_SPEC §3)
      const bioSpread = Math.min(slotW * 0.16, 2.8);
      for (let bi = 0; bi < bioSummaries.length; bi++) {
        const b = bioSummaries[bi];
        const frac =
          bioSummaries.length === 1
            ? 0
            : (bi / (bioSummaries.length - 1) - 0.5) * 2;
        const bx = centerX + frac * bioSpread;
        const by = yAxis.toMm(b.value);
        if (by < highestYMm) highestYMm = by;
        const color =
          colorBy === 'group'
            ? groupColors[ci % groupColors.length]
            : bioColors[b.bioIdx % bioColors.length];
        const shape = bioShapes[b.bioIdx % bioShapes.length];

        pointsLayer.nodes.push(
          createMarkerNode(shape, bx, by, bioR, {
            fill: color,
            stroke: '#FFFFFF',
            strokeWidth: 0.75 * PT_TO_MM,
            dataAttr: { role: 'bio-replicate-mean', condition: cond.label, replicate: b.label },
          }),
        );

        const list = bioCoordsByLabel.get(b.label) ?? [];
        list.push({ condIdx: ci, xMm: bx, yMm: by });
        bioCoordsByLabel.set(b.label, list);
      }

      // Show independent (n) & technical (N) counts per VISUAL_DESIGN_SPEC §3
      if (input.showCounts !== false) {
        const totalTech = flatTech.filter((p) => !p.excluded).length;
        getOrCreateLayer(doc, 'annotations').nodes.push({
          kind: 'text',
          x: centerX,
          y: box.y + box.height - 1.2,
          text: `n=${bioSummaries.length} (${totalTech})`,
          fontFamily: typo.fontFamily,
          fontSizePt: Math.max(5.5, typo.annotationSizePt - 1),
          fill: typo.mutedColor,
          textAnchor: 'middle',
          dataAttr: { role: 'superplot-counts', condition: cond.label },
        });
      }
    }

    condTopYMm.push(highestYMm);
  }

  // Optional paired connecting lines between identical biological replicates across conditions
  if (input.connectPairedReplicates) {
    for (const [label, coords] of bioCoordsByLabel.entries()) {
      if (coords.length < 2) continue;
      coords.sort((a, b) => a.condIdx - b.condIdx);
      const reg = bioRegistry.get(label)!;
      const color = bioColors[reg.idx % bioColors.length];
      fitLayer.nodes.push({
        kind: 'polyline',
        points: coords.map((c) => [c.xMm, c.yMm] as const),
        fill: 'none',
        stroke: color,
        strokeWidth: 0.3,
        strokeOpacity: 0.6,
        strokeDasharray: [1.0, 0.7],
      });
    }
  }

  // Significance brackets
  let extraTopMm = 0;
  if (input.brackets && input.brackets.length > 0) {
    const bracketInputs: SignificanceBracketInput[] = [];
    for (const b of input.brackets) {
      if (
        b.groupAIndex < 0 ||
        b.groupAIndex >= condCenters.length ||
        b.groupBIndex < 0 ||
        b.groupBIndex >= condCenters.length
      ) {
        continue;
      }
      const lo = Math.min(b.groupAIndex, b.groupBIndex);
      const hi = Math.max(b.groupAIndex, b.groupBIndex);
      let topY = box.y + box.height;
      for (let idx = lo; idx <= hi; idx++) {
        topY = Math.min(topY, condTopYMm[idx] ?? box.y + box.height);
      }
      bracketInputs.push({
        id: b.id,
        x1Mm: condCenters[b.groupAIndex].xMm,
        x2Mm: condCenters[b.groupBIndex].xMm,
        dataTopYMm: topY,
        pValue: b.pValue,
        label: b.label,
        labelStyle: b.labelStyle,
        overrideYMm: b.overrideYMm,
      });
    }
    const placed = layoutSignificanceBrackets(bracketInputs, { minTopYMm: box.y + 1.2 });
    extraTopMm = renderSignificanceBracketsToScene(doc, placed, typo);
  }

  // Biological replicate legend
  if (input.showLegend !== false && legendItems.length > 0) {
    const shiftedBox: PlotBoxMm =
      extraTopMm > 0 ? { ...box, y: box.y + extraTopMm } : box;
    renderLegendToScene(doc, legendItems, shiftedBox, typo, {
      position: input.legendPosition ?? 'top-right',
      overrideXMm: input.legendOverrideMm?.x,
      overrideYMm: input.legendOverrideMm?.y,
      frame: input.legendFrame,
      maxWidthMm: hasLegendRight ? Math.max(12, marginRight - 3.0) : undefined,
    });
  }

  const shiftedYAxis: AxisMapper =
    extraTopMm > 0
      ? {
          ...yAxis,
          rangeStartMm: yAxis.rangeStartMm + extraTopMm,
          rangeEndMm: yAxis.rangeEndMm + extraTopMm,
          toMm: (v: number) => yAxis.toMm(v) + extraTopMm,
        }
      : yAxis;
  renderSuperPlotAnnotations(doc, input.annotations, shiftedYAxis, typo);

  return doc;
}
