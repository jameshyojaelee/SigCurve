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

import {
  DEFAULT_TYPOGRAPHY,
  computeBeeswarmOffsetsMm,
  computeCategoryXLabelLayout,
  computeTitleLayout,
  createAxisMapper,
  estimateBracketTierCount,
  estimateLegendMetricsMm,
  layoutSignificanceBrackets,
  renderAxesToScene,
  renderLegendToScene,
  renderPlotTitleToScene,
  renderSignificanceBracketsToScene,
  type SceneAxisSpec,
  type LegendItem,
  type PlotBoxMm,
  type SignificanceBracketInput,
  type TypographySpec,
} from './layout.js';
import {
  PT_TO_MM,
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
  /** Technical observation diameter in pt (default 2.5 pt). */
  techDotSizePt?: number;
  /** Biological replicate mean symbol diameter in pt (default 6 pt). */
  bioMeanSizePt?: number;
  /** Biological replicate summary statistic. Default: 'mean'. */
  bioSummary?: 'mean' | 'median';
  /** Nested error bar across biological means. Default: 'sd' (Mean ± SD). */
  errorBar?: 'sd' | 'sem' | 'ci95' | 'none';
  /** Draw subtle paired lines connecting the same biological replicate across conditions. */
  connectPairedReplicates?: boolean;
  /** Show independent biological & technical observation counts below each condition. Default: true. */
  showCounts?: boolean;
  /** Show legend identifying biological replicates (e.g., Donor 1, Donor 2, Donor 3). */
  showLegend?: boolean;
  legendPosition?: 'top-right' | 'top-left' | 'right' | 'top';
  legendOverrideMm?: { x: number; y: number };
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

function medianOf(vals: readonly number[]): number {
  if (vals.length === 0) return Number.NaN;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function sampleSdOf(vals: readonly number[]): number {
  if (vals.length < 2) return 0;
  const m = meanOf(vals);
  let ss = 0;
  for (const v of vals) ss += (v - m) * (v - m);
  return Math.sqrt(ss / (vals.length - 1));
}

/**
 * Build a complete physical-mm SuperPlot `SceneDocument`.
 */
export function buildSuperPlotScene(input: SuperPlotRenderInput): SceneDocument {
  const widthMm = input.widthMm ?? 89;
  const heightMm = input.heightMm ?? 68;
  const typo: TypographySpec = { ...DEFAULT_TYPOGRAPHY, ...input.typography };
  const bioColors = input.replicateColors ?? DEFAULT_BIO_COLORS;
  const bioShapes = input.replicateShapes ?? DEFAULT_BIO_SHAPES;
  const bioSummaryMode = input.bioSummary ?? 'mean';
  const errorBarMode = input.errorBar ?? 'sd';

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

  // Collect all finite technical values for Y-axis scaling
  const allVals: number[] = [];
  for (const cond of input.conditions) {
    for (const rep of cond.replicates) {
      for (const v of rep.values) {
        if (Number.isFinite(v)) allVals.push(v);
      }
      for (const v of rep.excludedValues ?? []) {
        if (Number.isFinite(v)) allVals.push(v);
      }
    }
  }
  // Track unique biological replicate labels up front so we can size outside_right legend margin
  const bioRegistry = new Map<string, { idx: number; label: string }>();
  for (const cond of input.conditions) {
    for (const rep of cond.replicates) {
      if (!bioRegistry.has(rep.label)) {
        bioRegistry.set(rep.label, { idx: bioRegistry.size, label: rep.label });
      }
    }
  }

  const legendItems: LegendItem[] = [...bioRegistry.values()].map((reg) => ({
    label: reg.label,
    color: bioColors[reg.idx % bioColors.length],
    swatch: 'circle',
    markerShape: bioShapes[reg.idx % bioShapes.length],
  }));

  const rawMin = allVals.length > 0 ? Math.min(...allVals) : 0;
  const rawMax = allVals.length > 0 ? Math.max(...allVals) : 10;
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
  const yMinIn = rawMin >= 0 ? Math.max(0, rawMin) : rawMin;

  const yAxis = createAxisMapper(
    yMinIn,
    rawMax + extraAboveMax,
    box.y + box.height,
    box.y,
    { includeZero: input.yAxis?.includeZero ?? false, ...input.yAxis },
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

    // 1. Render transparent color-coded technical dots
    for (let i = 0; i < flatTech.length; i++) {
      const pt = flatTech[i];
      const px = centerX + xOffsets[i];
      const py = pt.yMm;
      if (py < highestYMm) highestYMm = py;
      const color = bioColors[pt.bioIdx % bioColors.length];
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

    // 2. Compute biological replicate means/medians & render nested summary crossbar + error bar
    const bioSummaries: Array<{ label: string; bioIdx: number; value: number }> = [];
    for (const rep of cond.replicates) {
      const finite = rep.values.filter(Number.isFinite);
      if (finite.length === 0) continue;
      const reg = bioRegistry.get(rep.label)!;
      const summaryVal = bioSummaryMode === 'median' ? medianOf(finite) : meanOf(finite);
      bioSummaries.push({ label: rep.label, bioIdx: reg.idx, value: summaryVal });
    }

    if (bioSummaries.length > 0) {
      const bioVals = bioSummaries.map((b) => b.value);
      const grandMean = meanOf(bioVals);
      const grandSd = sampleSdOf(bioVals);
      const grandSem = bioVals.length > 1 ? grandSd / Math.sqrt(bioVals.length) : 0;
      const halfErr =
        errorBarMode === 'none'
          ? 0
          : errorBarMode === 'sem'
            ? grandSem
            : errorBarMode === 'ci95'
              ? grandSem * 1.96
              : grandSd;

      const meanY = yAxis.toMm(grandMean);
      const barHalfW = Math.min(slotW * 0.22, 4.6);

      // Horizontal grand mean bar (bold black)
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

      if (halfErr > 0) {
        const topY = yAxis.toMm(grandMean + halfErr);
        const botY = yAxis.toMm(grandMean - halfErr);
        const capW = Math.min(barHalfW * 0.55, 2.2);
        if (topY < highestYMm) highestYMm = topY;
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
          {
            kind: 'line',
            x1: centerX - capW,
            y1: botY,
            x2: centerX + capW,
            y2: botY,
            stroke: typo.inkColor,
            strokeWidth: Math.max(0.32, typo.axisLineWidthMm * 1.3),
          },
        );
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
        const color = bioColors[b.bioIdx % bioColors.length];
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
    renderSignificanceBracketsToScene(doc, placed, typo);
  }

  // Biological replicate legend
  if (input.showLegend !== false && legendItems.length > 0) {
    renderLegendToScene(doc, legendItems, box, typo, {
      position: input.legendPosition ?? 'top-right',
      overrideXMm: input.legendOverrideMm?.x,
      overrideYMm: input.legendOverrideMm?.y,
      maxWidthMm: hasLegendRight ? Math.max(12, marginRight - 3.0) : undefined,
    });
  }

  return doc;
}
