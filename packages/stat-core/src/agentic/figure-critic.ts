/**
 * Programmatic Publication Figure Critic (`proposeFigureCritique`).
 *
 * Inspects rendered physical-millimeter `SceneDocument` bounding boxes alongside
 * `PlotSpec` and optional linked `AnalysisResult`(s) to detect and auto-patch:
 *  1. Legend vs bar / data-point / curve / significance-bracket overlap & canvas clipping
 *  2. Axis tick label crowding or Y-tick / Y-title collision
 *  3. Survival risk-table arm-label vs t=0 risk-count proximity or left-edge clipping
 *  4. Non-colorblind-safe palette (e.g. red-green collisions)
 *  5. Missing physical journal width preset
 *  6. Missing significance brackets on significant group comparisons
 *  7. Overly tall/narrow or extreme aspect ratios
 *  8. Bar-only continuous plot / tiny illegible print typography
 *  9. Bars cut off by a manual Y-axis limit
 *
 * Pure TypeScript (zero DOM, zero Node builtins, zero `eval`).
 */

import type {
  AnalysisResult,
  JournalPresetId,
  LegendSpec,
  PaletteId,
  PlotSpec,
} from '../schema/index.js';
import {
  BUILTIN_JOURNAL_ARTBOARDS,
  PT_TO_MM,
  estimateTextWidthMm,
  type SceneDocument,
  type SceneNode,
  type SceneTextNode,
} from '../scene/index.js';

export type FigureCritiqueSeverity = 'critical' | 'warning' | 'info';

export interface FigureCritiqueIssue {
  readonly id: string;
  readonly severity: FigureCritiqueSeverity;
  readonly category:
    | 'legend_overlap'
    | 'tick_crowding'
    | 'survival_risk_table'
    | 'palette'
    | 'journal_preset'
    | 'significance_brackets'
    | 'aspect_ratio'
    | 'representation'
    | 'typography'
    | 'axis_range';
  readonly title: string;
  readonly detail: string;
  readonly safeAutoFix?: boolean;
  readonly patchLabel: string;
  readonly plotPatch: Partial<PlotSpec>;
}

export interface FigureCritiqueResult {
  readonly score: number;
  readonly grade: 'A' | 'B' | 'C' | 'D' | 'F';
  readonly passedChecks: readonly string[];
  readonly issues: readonly FigureCritiqueIssue[];
  readonly summary: string;
  readonly applyCritiqueFixes: (plotSpec: PlotSpec) => PlotSpec;
}

interface BBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const NON_CVD_PALETTES = new Set<PaletteId>(['prism_classic', 'lancet', 'science_aaas']);

function emptyBBox(): BBox {
  return { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
}

function isValidBBox(b: BBox | null | undefined): b is BBox {
  return (
    b !== null &&
    b !== undefined &&
    Number.isFinite(b.x1) &&
    Number.isFinite(b.y1) &&
    Number.isFinite(b.x2) &&
    Number.isFinite(b.y2) &&
    b.x2 >= b.x1 &&
    b.y2 >= b.y1
  );
}

function unionBBox(a: BBox, b: BBox): BBox {
  if (!isValidBBox(a)) return b;
  if (!isValidBBox(b)) return a;
  return {
    x1: Math.min(a.x1, b.x1),
    y1: Math.min(a.y1, b.y1),
    x2: Math.max(a.x2, b.x2),
    y2: Math.max(a.y2, b.y2),
  };
}

function boxesOverlap(a: BBox, b: BBox, padMm = 0): boolean {
  return (
    a.x1 - padMm < b.x2 &&
    a.x2 + padMm > b.x1 &&
    a.y1 - padMm < b.y2 &&
    a.y2 + padMm > b.y1
  );
}

function pointInBox(px: number, py: number, b: BBox, padMm = 0): boolean {
  return (
    px >= b.x1 - padMm &&
    px <= b.x2 + padMm &&
    py >= b.y1 - padMm &&
    py <= b.y2 + padMm
  );
}

function segmentIntersectsBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  box: BBox,
): boolean {
  if (pointInBox(ax, ay, box) || pointInBox(bx, by, box)) return true;
  // Sample intermediate points along the segment (fast, exact enough in mm space)
  const dx = bx - ax;
  const dy = by - ay;
  const dist = Math.hypot(dx, dy);
  const steps = Math.max(2, Math.min(20, Math.ceil(dist / 1.5)));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (pointInBox(ax + dx * t, ay + dy * t, box)) return true;
  }
  return false;
}

function computeTextBBox(node: SceneTextNode, tx: number, ty: number): BBox {
  const x = node.x + tx;
  const y = node.y + ty;
  const bold =
    node.fontWeight === 'bold' ||
    (typeof node.fontWeight === 'number' && node.fontWeight >= 600);
  const w = estimateTextWidthMm(node.text, node.fontSizePt, bold);
  const h = node.fontSizePt * PT_TO_MM;

  let x1 = x;
  let x2 = x + w;
  if (node.textAnchor === 'middle') {
    x1 = x - w / 2;
    x2 = x + w / 2;
  } else if (node.textAnchor === 'end') {
    x1 = x - w;
    x2 = x;
  }

  let y1 = y - h * 0.82;
  let y2 = y + h * 0.18;
  if (node.dominantBaseline === 'hanging') {
    y1 = y;
    y2 = y + h;
  } else if (node.dominantBaseline === 'central' || node.dominantBaseline === 'middle') {
    y1 = y - h / 2;
    y2 = y + h / 2;
  }

  if (node.rotateDeg && Math.abs(node.rotateDeg) > 1e-3) {
    const rad = (node.rotateDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const corners: Array<[number, number]> = [
      [x1, y1],
      [x2, y1],
      [x2, y2],
      [x1, y2],
    ];
    let rx1 = Infinity;
    let ry1 = Infinity;
    let rx2 = -Infinity;
    let ry2 = -Infinity;
    for (const [cx, cy] of corners) {
      const dx = cx - x;
      const dy = cy - y;
      const nx = x + dx * cos - dy * sin;
      const ny = y + dx * sin + dy * cos;
      if (nx < rx1) rx1 = nx;
      if (ny < ry1) ry1 = ny;
      if (nx > rx2) rx2 = nx;
      if (ny > ry2) ry2 = ny;
    }
    return { x1: rx1, y1: ry1, x2: rx2, y2: ry2 };
  }

  return { x1, y1, x2, y2 };
}

function computeNodeBBox(node: SceneNode, tx = 0, ty = 0): BBox | null {
  switch (node.kind) {
    case 'rect':
      return {
        x1: node.x + tx,
        y1: node.y + ty,
        x2: node.x + node.width + tx,
        y2: node.y + node.height + ty,
      };
    case 'line': {
      const half = (node.strokeWidth ?? 0.2) * 0.5;
      return {
        x1: Math.min(node.x1, node.x2) + tx - half,
        y1: Math.min(node.y1, node.y2) + ty - half,
        x2: Math.max(node.x1, node.x2) + tx + half,
        y2: Math.max(node.y1, node.y2) + ty + half,
      };
    }
    case 'circle':
      return {
        x1: node.cx - node.r + tx,
        y1: node.cy - node.r + ty,
        x2: node.cx + node.r + tx,
        y2: node.cy + node.r + ty,
      };
    case 'polyline':
    case 'polygon': {
      if (node.points.length === 0) return null;
      let x1 = Infinity;
      let y1 = Infinity;
      let x2 = -Infinity;
      let y2 = -Infinity;
      for (const [px, py] of node.points) {
        const ax = px + tx;
        const ay = py + ty;
        if (ax < x1) x1 = ax;
        if (ay < y1) y1 = ay;
        if (ax > x2) x2 = ax;
        if (ay > y2) y2 = ay;
      }
      return { x1, y1, x2, y2 };
    }
    case 'path': {
      let x1 = Infinity;
      let y1 = Infinity;
      let x2 = -Infinity;
      let y2 = -Infinity;
      const addPt = (px: number, py: number) => {
        const ax = px + tx;
        const ay = py + ty;
        if (ax < x1) x1 = ax;
        if (ay < y1) y1 = ay;
        if (ax > x2) x2 = ax;
        if (ay > y2) y2 = ay;
      };
      for (const cmd of node.commands) {
        if (cmd.op === 'M' || cmd.op === 'L') {
          addPt(cmd.x, cmd.y);
        } else if (cmd.op === 'Q') {
          addPt(cmd.x1, cmd.y1);
          addPt(cmd.x, cmd.y);
        } else if (cmd.op === 'C') {
          addPt(cmd.x1, cmd.y1);
          addPt(cmd.x2, cmd.y2);
          addPt(cmd.x, cmd.y);
        }
      }
      return Number.isFinite(x1) ? { x1, y1, x2, y2 } : null;
    }
    case 'text':
      return computeTextBBox(node, tx, ty);
    case 'group': {
      const gx = tx + (node.translateX ?? 0);
      const gy = ty + (node.translateY ?? 0);
      let acc = emptyBBox();
      for (const child of node.children) {
        const cb = computeNodeBBox(child, gx, gy);
        if (cb) acc = unionBBox(acc, cb);
      }
      return isValidBBox(acc) ? acc : null;
    }
  }
}

function walkLayerNodes(
  scene: SceneDocument,
  layerId: string,
  visitor: (node: SceneNode, tx: number, ty: number) => void,
): void {
  const layer = scene.layers.find((l) => l.id === layerId);
  if (!layer) return;
  const walk = (nodes: readonly SceneNode[], tx: number, ty: number) => {
    for (const node of nodes) {
      visitor(node, tx, ty);
      if (node.kind === 'group') {
        walk(node.children, tx + (node.translateX ?? 0), ty + (node.translateY ?? 0));
      }
    }
  };
  walk(layer.nodes, 0, 0);
}

function isCustomPaletteRedGreen(colors: readonly string[] | undefined): boolean {
  if (!colors || colors.length < 2) return false;
  let hasRed = false;
  let hasGreen = false;
  for (const hex of colors) {
    const clean = hex.trim().replace(/^#/, '');
    if (clean.length < 6) continue;
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (r > 170 && g < 90 && b < 90) hasRed = true;
    if (g > 140 && r < 95 && b < 95) hasGreen = true;
  }
  return hasRed && hasGreen;
}

function hasSignificantGroupComparison(analyses: readonly AnalysisResult[]): boolean {
  for (const res of analyses) {
    if (res.kind === 'two_sample_test' && res.significant) return true;
    if (
      (res.kind === 'one_way_anova' ||
        res.kind === 'two_way_anova' ||
        res.kind === 'reml_mixed' ||
        res.kind === 'nested_model') &&
      res.postHoc?.comparisons.some((c) => c.significant)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Safely deep-merge a partial `PlotSpec` patch onto an existing `PlotSpec`.
 */
export function applyPlotPatch(plotSpec: PlotSpec, patch: Partial<PlotSpec>): PlotSpec {
  return {
    ...plotSpec,
    ...patch,
    xAxis: patch.xAxis ? { ...plotSpec.xAxis, ...patch.xAxis } : plotSpec.xAxis,
    yAxis: patch.yAxis ? { ...plotSpec.yAxis, ...patch.yAxis } : plotSpec.yAxis,
    legend: patch.legend ? { ...plotSpec.legend, ...patch.legend } : plotSpec.legend,
    ...(patch.superplot
      ? { superplot: { ...(plotSpec.superplot ?? { showTechDots: true, techDotOpacity: 0.35, techDotSizePt: 2.5, bioMeanSizePt: 5.5, colorBy: 'batch' }), ...patch.superplot } }
      : {}),
    ...(patch.survival
      ? {
          survival: {
            ...(plotSpec.survival ?? {
              showCensorTicks: true,
              showConfidenceBand: true,
              showRiskTable: true,
              showMedianLines: false,
              showLogRankP: true,
              showHazardRatio: true,
            }),
            ...patch.survival,
          },
        }
      : {}),
  };
}

/**
 * Programmatically inspect a rendered `SceneDocument` + `PlotSpec` (+ optional
 * `AnalysisResult`s) for visual, typographic, accessibility, and journal-compliance
 * defects, returning targeted `Partial<PlotSpec>` patches and `applyCritiqueFixes`.
 */
export function proposeFigureCritique(
  plotSpec: PlotSpec,
  scene: SceneDocument,
  analysis?: AnalysisResult | readonly AnalysisResult[],
): FigureCritiqueResult {
  const analyses: readonly AnalysisResult[] = !analysis
    ? []
    : Array.isArray(analysis)
      ? analysis
      : [analysis];

  const issues: FigureCritiqueIssue[] = [];
  const passedChecks: string[] = [];

  const plotBox = scene.metadata?.plotBoxMm ?? {
    x: 14,
    y: 7,
    width: Math.max(20, scene.widthMm - 20),
    height: Math.max(20, scene.heightMm - 20),
  };

  // ==========================================================================
  // 1. Legend vs Bar / Data / Curve / Bracket Overlap & Canvas Clipping
  // ==========================================================================
  const legendLayer = scene.layers.find((l) => l.id === 'legend');
  let legendBox: BBox | null = null;
  if (legendLayer && legendLayer.nodes.length > 0) {
    let acc = emptyBBox();
    for (const node of legendLayer.nodes) {
      const b = computeNodeBBox(node);
      if (b) acc = unionBBox(acc, b);
    }
    if (isValidBBox(acc)) legendBox = acc;
  }

  let legendHasProblem = false;
  if (legendBox) {
    // Collect bracket bboxes, visible bar bboxes, data marker bboxes, and fit-curve polylines
    const bracketBoxes: BBox[] = [];
    const bracketsLayer = scene.layers.find((l) => l.id === 'brackets');
    for (const n of bracketsLayer?.nodes ?? []) {
      const b = computeNodeBBox(n);
      if (b) bracketBoxes.push(b);
    }

    // Only the part of a bar inside its clip is visible, and zero-height bars cover nothing.
    const barBoxes: BBox[] = [];
    walkLayerNodes(scene, 'bars', (n, tx, ty) => {
      // A patterned bar is a fill rect, its marks and a border rect: count the fill only.
      if (n.kind !== 'rect' || n.dataAttr?.part === 'border') return;
      const b = computeNodeBBox(n, tx, ty);
      if (!b) return;
      const clip = scene.clips?.find((c) => c.id === n.clipId);
      const visible: BBox = clip
        ? {
            x1: Math.max(b.x1, clip.x + tx),
            y1: Math.max(b.y1, clip.y + ty),
            x2: Math.min(b.x2, clip.x + clip.width + tx),
            y2: Math.min(b.y2, clip.y + clip.height + ty),
          }
        : b;
      if (visible.x2 > visible.x1 && visible.y2 > visible.y1) barBoxes.push(visible);
    });

    const dataBoxes: BBox[] = [];
    walkLayerNodes(scene, 'data-points', (n, tx, ty) => {
      if (n.kind === 'group') return;
      const b = computeNodeBBox(n, tx, ty);
      if (b) dataBoxes.push(b);
    });

    const curvePolylines: Array<ReadonlyArray<readonly [number, number]>> = [];
    walkLayerNodes(scene, 'fit-curves', (n, tx, ty) => {
      if (n.kind === 'polyline' && n.points.length >= 2) {
        curvePolylines.push(n.points.map(([px, py]) => [px + tx, py + ty] as const));
      } else if (n.kind === 'line') {
        curvePolylines.push([
          [n.x1 + tx, n.y1 + ty],
          [n.x2 + tx, n.y2 + ty],
        ]);
      }
    });

    const countOverlap = (
      box: BBox,
    ): { brackets: number; bars: number; data: number; curves: number } => {
      let brackets = 0;
      for (const bb of bracketBoxes) {
        if (boxesOverlap(box, bb, 0.3)) brackets++;
      }
      let bars = 0;
      for (const bar of barBoxes) {
        if (boxesOverlap(box, bar, 0.2)) bars++;
      }
      let data = 0;
      for (const db of dataBoxes) {
        if (boxesOverlap(box, db, 0.2)) data++;
      }
      let curves = 0;
      for (const poly of curvePolylines) {
        let hit = false;
        for (let i = 0; i < poly.length - 1; i++) {
          const [ax, ay] = poly[i]!;
          const [bx, by] = poly[i + 1]!;
          if (segmentIntersectsBox(ax, ay, bx, by, box)) {
            hit = true;
            break;
          }
        }
        if (hit) curves++;
      }
      return { brackets, bars, data, curves };
    };

    const hits = countOverlap(legendBox);
    const clipsCanvas =
      legendBox.x1 < 0.3 ||
      legendBox.y1 < 0.3 ||
      legendBox.x2 > scene.widthMm - 0.3 ||
      legendBox.y2 > scene.heightMm - 0.3;

    // One covered bar hides a whole value, so unlike points it needs no minimum count.
    if (hits.brackets > 0 || hits.bars > 0 || hits.data >= 2 || hits.curves > 0 || clipsCanvas) {
      legendHasProblem = true;
      const legW = legendBox.x2 - legendBox.x1;
      const legH = legendBox.y2 - legendBox.y1;

      // Test alternative corners inside plotBox to find a zero-overlap corner, else move outside_right
      const candidates: Array<{ pos: LegendSpec['position']; box: BBox; label: string }> = [
        {
          pos: 'top_left',
          box: { x1: plotBox.x + 2, y1: plotBox.y + 1.5, x2: plotBox.x + 2 + legW, y2: plotBox.y + 1.5 + legH },
          label: 'Move legend to top-left (clear corner)',
        },
        {
          pos: 'bottom_left',
          box: { x1: plotBox.x + 2, y1: plotBox.y + plotBox.height - legH - 1.5, x2: plotBox.x + 2 + legW, y2: plotBox.y + plotBox.height - 1.5 },
          label: 'Move legend to bottom-left (clear corner)',
        },
        {
          pos: 'bottom_right',
          box: { x1: plotBox.x + plotBox.width - legW - 1.5, y1: plotBox.y + plotBox.height - legH - 1.5, x2: plotBox.x + plotBox.width - 1.5, y2: plotBox.y + plotBox.height - 1.5 },
          label: 'Move legend to bottom-right (clear corner)',
        },
        {
          pos: 'top_right',
          box: { x1: plotBox.x + plotBox.width - legW - 1.5, y1: plotBox.y + 1.5, x2: plotBox.x + plotBox.width - 1.5, y2: plotBox.y + 1.5 + legH },
          label: 'Move legend to top-right (clear corner)',
        },
      ];

      let bestPos: LegendSpec['position'] = 'outside_right';
      let bestLabel = 'Move legend outside right of plot area';
      for (const c of candidates) {
        if (c.pos === plotSpec.legend.position) continue;
        const ch = countOverlap(c.box);
        if (ch.brackets === 0 && ch.bars === 0 && ch.data === 0 && ch.curves === 0) {
          bestPos = c.pos;
          bestLabel = c.label;
          break;
        }
      }

      const reasons: string[] = [];
      if (hits.brackets > 0) reasons.push(`${hits.brackets} significance bracket${hits.brackets === 1 ? '' : 's'}`);
      if (hits.bars > 0) reasons.push(`${hits.bars} bar${hits.bars === 1 ? '' : 's'}`);
      if (hits.data >= 2) reasons.push(`${hits.data} data points`);
      if (hits.curves > 0) reasons.push(`${hits.curves} fitted curve${hits.curves === 1 ? '' : 's'}`);
      if (clipsCanvas) reasons.push('figure artboard boundary');

      issues.push({
        id: 'legend-overlap',
        severity: hits.brackets > 0 || clipsCanvas ? 'warning' : 'warning',
        category: 'legend_overlap',
        title: 'Legend overlaps plotted elements or artboard edge',
        detail: `Rendered legend box (${legW.toFixed(1)}×${legH.toFixed(1)} mm) intersects ${reasons.join(', ')}.`,
        patchLabel: bestLabel,
        plotPatch: {
          legend: {
            ...plotSpec.legend,
            visible: true,
            position: bestPos,
            offsetMm: undefined,
          },
        },
      });
    }
  }
  if (!legendHasProblem) {
    passedChecks.push('Legend placement clear of bars, data points, curves, and brackets');
  }

  // ==========================================================================
  // 2. Axis Tick Label Crowding & Axis-Title Collision
  // ==========================================================================
  const xTickBoxes: Array<{ text: string; box: BBox }> = [];
  const yTickBoxes: Array<{ text: string; box: BBox }> = [];
  let yTitleBox: BBox | null = null;

  walkLayerNodes(scene, 'axes', (n, tx, ty) => {
    if (n.kind !== 'text') return;
    const role = n.dataAttr?.role;
    const b = computeTextBBox(n, tx, ty);
    if (n.id === 'axis-y-title' || role === 'axis-y-title') {
      yTitleBox = b;
      return;
    }
    if (n.id === 'axis-x-title' || role === 'axis-x-title') {
      return;
    }
    const anchorX = n.x + tx;
    const cy = (b.y1 + b.y2) / 2;
    const bottomY = plotBox.y + plotBox.height;
    const isRotated = Boolean(n.rotateDeg && Math.abs(n.rotateDeg) > 1e-3);

    // Classify Y-axis ticks first: unrotated labels strictly left of the Y-axis spine
    // (including the bottom-most Y-tick whose center sits right on y = bottomY).
    if (
      !isRotated &&
      cy <= bottomY + 0.8 &&
      (b.x2 <= plotBox.x + 0.2 || (n.textAnchor === 'end' && anchorX <= plotBox.x + 0.2))
    ) {
      yTickBoxes.push({ text: n.text, box: b });
    } else if (cy > bottomY + 0.3 && anchorX >= plotBox.x - 1.0) {
      xTickBoxes.push({ text: n.text, box: b });
    }
  });

  xTickBoxes.sort((a, b) => a.box.x1 - b.box.x1);
  yTickBoxes.sort((a, b) => a.box.y1 - b.box.y1);

  let tickCrowdingReasons: string[] = [];
  for (let i = 0; i < xTickBoxes.length - 1; i++) {
    const cur = xTickBoxes[i]!;
    const nxt = xTickBoxes[i + 1]!;
    const gap = nxt.box.x1 - cur.box.x2;
    if (gap < 0.75) {
      tickCrowdingReasons.push(
        `X ticks "${cur.text}" & "${nxt.text}" gap ${gap.toFixed(2)} mm (< 0.75 mm)`,
      );
      break;
    }
  }
  for (const xt of xTickBoxes) {
    if (xt.box.x1 < 0.2 || xt.box.x2 > scene.widthMm - 0.2) {
      tickCrowdingReasons.push(`X tick "${xt.text}" clips horizontal artboard edge`);
      break;
    }
  }
  for (let i = 0; i < yTickBoxes.length - 1; i++) {
    const cur = yTickBoxes[i]!;
    const nxt = yTickBoxes[i + 1]!;
    const gap = nxt.box.y1 - cur.box.y2;
    if (gap < 0.45) {
      tickCrowdingReasons.push(
        `Y ticks "${cur.text}" & "${nxt.text}" gap ${gap.toFixed(2)} mm (< 0.45 mm)`,
      );
      break;
    }
  }
  if (yTitleBox) {
    const ytb: BBox = yTitleBox;
    for (const yt of yTickBoxes) {
      if (boxesOverlap(yt.box, ytb, 0.2)) {
        tickCrowdingReasons.push(`Y tick "${yt.text}" collides with Y-axis title`);
        break;
      }
    }
  }

  if (tickCrowdingReasons.length > 0) {
    const nextWidth = Math.max(plotSpec.widthMm + 26, 120);
    const nextPreset: JournalPresetId = nextWidth >= 165 ? 'nature-2col' : 'nature-1.5col';
    issues.push({
      id: 'axis-tick-crowding',
      severity: 'warning',
      category: 'tick_crowding',
      title: 'Axis tick labels are crowded or colliding',
      detail: `${tickCrowdingReasons.join('; ')}. Widen the figure panel or slightly reduce tick font size.`,
      patchLabel: `Widen figure to ${nextWidth} mm (${nextPreset})`,
      plotPatch: {
        widthMm: nextWidth,
        journalPreset: nextPreset,
        ...(plotSpec.fontSizePt && plotSpec.fontSizePt > 6.5 ? { fontSizePt: 6.5 } : {}),
      },
    });
  } else {
    passedChecks.push('Axis tick labels have crisp spacing without collision');
  }

  // ==========================================================================
  // 3. Survival Arm-Label vs Risk-Count Proximity
  // ==========================================================================
  const riskArms: Array<{ arm: string; y: number; box: BBox }> = [];
  const riskCells: Array<{ arm: string; y: number; box: BBox }> = [];

  walkLayerNodes(scene, 'annotations', (n, tx, ty) => {
    if (n.kind !== 'text') return;
    const role = n.dataAttr?.role;
    if (role === 'risk-table-arm') {
      riskArms.push({ arm: n.dataAttr?.arm ?? n.text, y: n.y + ty, box: computeTextBBox(n, tx, ty) });
    } else if (role === 'risk-table-cell') {
      riskCells.push({ arm: n.dataAttr?.arm ?? '', y: n.y + ty, box: computeTextBBox(n, tx, ty) });
    }
  });

  let survivalCrowded = false;
  if (riskArms.length > 0) {
    let minClearance = Infinity;
    let worstArm = '';
    let clipsLeft = false;

    for (const armNode of riskArms) {
      if (armNode.box.x1 < 0.8) {
        clipsLeft = true;
        worstArm = armNode.arm;
      }
      const sameRowCells = riskCells
        .filter((c) => (c.arm && c.arm === armNode.arm) || Math.abs(c.y - armNode.y) < 1.5)
        .sort((a, b) => a.box.x1 - b.box.x1);
      const firstCell = sameRowCells[0];
      if (firstCell) {
        const gap = firstCell.box.x1 - armNode.box.x2;
        if (gap < minClearance) {
          minClearance = gap;
          worstArm = armNode.arm;
        }
      }
    }

    if (clipsLeft || (Number.isFinite(minClearance) && minClearance < 2.2)) {
      survivalCrowded = true;
      const targetW = Math.max(plotSpec.widthMm, 120);
      const targetH = Math.max(plotSpec.heightMm, 82);
      issues.push({
        id: 'survival-risk-label-crowding',
        severity: 'warning',
        category: 'survival_risk_table',
        title: 'Survival risk-table arm label crowds first risk count or left edge',
        detail: clipsLeft
          ? `Risk-table arm label "${worstArm}" extends near/past the left margin (x < 0.8 mm).`
          : `Clearance between arm label "${worstArm}" and t=0 risk count is only ${minClearance.toFixed(2)} mm (< 2.2 mm recommended).`,
        patchLabel: `Expand survival figure to ${targetW} × ${targetH} mm`,
        plotPatch: {
          widthMm: targetW,
          heightMm: targetH,
          journalPreset: targetW >= 165 ? 'nature-2col' : 'nature-1.5col',
        },
      });
    }
  }
  if (!survivalCrowded) {
    passedChecks.push('Survival risk-table clearance verified (or not applicable)');
  }

  // ==========================================================================
  // 4. Non-Colorblind-Safe Palette
  // ==========================================================================
  if (
    NON_CVD_PALETTES.has(plotSpec.palette) ||
    (plotSpec.palette === 'custom' && isCustomPaletteRedGreen(plotSpec.customColors))
  ) {
    issues.push({
      id: 'non-colorblind-palette',
      severity: 'warning',
      category: 'palette',
      title: `Palette "${plotSpec.palette}" is not colorblind-safe`,
      detail: 'Red-green hue pairings collapse under deuteranopia/protanopia. Switch to Okabe-Ito for universal accessibility.',
      patchLabel: 'Switch palette to Okabe-Ito',
      plotPatch: { palette: 'okabe_ito' },
    });
  } else {
    passedChecks.push('Colorblind-accessible palette verified');
  }

  // ==========================================================================
  // 5. Missing Physical Journal Width Preset
  // ==========================================================================
  const hasValidPreset =
    plotSpec.journalPreset !== undefined &&
    plotSpec.journalPreset !== 'custom' &&
    plotSpec.journalPreset in BUILTIN_JOURNAL_ARTBOARDS;
  const outOfRangeDims = plotSpec.widthMm < 45 || plotSpec.widthMm > 210;

  if (!hasValidPreset || outOfRangeDims) {
    const preset: JournalPresetId =
      plotSpec.widthMm <= 102
        ? 'nature-1col'
        : plotSpec.widthMm <= 145
          ? 'nature-1.5col'
          : 'nature-2col';
    const dims = BUILTIN_JOURNAL_ARTBOARDS[preset]!;
    issues.push({
      id: 'missing-journal-preset',
      severity: outOfRangeDims ? 'warning' : 'info',
      category: 'journal_preset',
      title: 'Missing standard physical journal width preset',
      detail: `Figure uses ${plotSpec.widthMm}×${plotSpec.heightMm} mm (${plotSpec.journalPreset ?? 'unset'}). Anchor to exact print column width so typography scales 1:1 in Illustrator/InDesign.`,
      patchLabel: `Apply ${preset} (${dims.widthMm} × ${dims.heightMm} mm)`,
      plotPatch: {
        journalPreset: preset,
        widthMm: dims.widthMm,
        heightMm: plotSpec.kind === 'survival' ? Math.max(dims.heightMm, 78) : dims.heightMm,
      },
    });
  } else {
    passedChecks.push(`Journal column preset (${plotSpec.journalPreset}) set`);
  }

  // ==========================================================================
  // 6. Missing Significance Brackets on Significant Analyses
  // ==========================================================================
  const supportsBrackets =
    plotSpec.kind === 'column' || plotSpec.kind === 'grouped' || plotSpec.kind === 'superplot';
  const bracketsLayer = scene.layers.find((l) => l.id === 'brackets');
  const renderedBracketCount = bracketsLayer?.nodes.length ?? 0;

  if (
    supportsBrackets &&
    hasSignificantGroupComparison(analyses) &&
    (plotSpec.autoBrackets === false || renderedBracketCount === 0)
  ) {
    issues.push({
      id: 'missing-significance-brackets',
      severity: 'warning',
      category: 'significance_brackets',
      title: 'Significant group comparison lacks significance brackets',
      detail: 'Linked inferential analysis detected significant group difference(s) (p < 0.05), but no significance brackets are rendered on the figure.',
      patchLabel: 'Enable automatic significance brackets',
      plotPatch: { autoBrackets: true },
    });
  } else {
    passedChecks.push('Significance brackets aligned with inferential analysis');
  }

  // ==========================================================================
  // 7. Overly Tall/Narrow or Extreme Aspect Ratio
  // ==========================================================================
  const aspect = plotSpec.widthMm / Math.max(1, plotSpec.heightMm);
  if (aspect < 0.72 || aspect > 2.6) {
    const isTooTall = aspect < 0.72;
    const targetW = isTooTall ? Math.max(plotSpec.widthMm, 89) : Math.min(plotSpec.widthMm, 183);
    const targetH = Math.max(50, Math.min(130, Math.round(targetW / 1.35)));
    issues.push({
      id: 'extreme-aspect-ratio',
      severity: 'warning',
      category: 'aspect_ratio',
      title: isTooTall
        ? `Overly tall/narrow aspect ratio (${aspect.toFixed(2)}:1)`
        : `Overly wide/flat aspect ratio (${aspect.toFixed(2)}:1)`,
      detail: `Dimensions ${plotSpec.widthMm}×${plotSpec.heightMm} mm distort visual slopes and crowd labels. Target a balanced ~1.2–1.5:1 publication aspect ratio.`,
      patchLabel: `Balance dimensions to ${targetW} × ${targetH} mm`,
      plotPatch: { widthMm: targetW, heightMm: targetH },
    });
  } else {
    passedChecks.push(`Balanced publication aspect ratio (${aspect.toFixed(2)}:1)`);
  }

  // ==========================================================================
  // 8. Bar-Only Representation & Print Typography Legibility
  // ==========================================================================
  if (plotSpec.representation === 'bar_only' && (plotSpec.kind === 'column' || plotSpec.kind === 'grouped')) {
    issues.push({
      id: 'bar-only-representation',
      severity: 'warning',
      category: 'representation',
      title: 'Bar-only chart hides individual observations',
      detail: 'Replace dynamite bars with individual data points overlaid on Mean ± SD (Weissgerber et al., 2015).',
      patchLabel: 'Switch to Individual Points + Mean ± SD',
      plotPatch: { representation: 'points_mean_sd', errorBar: 'sd' },
    });
  }

  if (plotSpec.fontSizePt !== undefined && plotSpec.fontSizePt < 5.5) {
    issues.push({
      id: 'tiny-typography',
      severity: 'warning',
      category: 'typography',
      title: `Font size ${plotSpec.fontSizePt} pt falls below print legibility floor`,
      detail: 'Nature, Cell, and Science guidelines require minimum 5.5–7 pt sans-serif typography at final print width.',
      patchLabel: 'Set print typography to 7 pt',
      plotPatch: { fontSizePt: 7 },
    });
  }

  // ==========================================================================
  // 9. Bars Cut Off by a Manual Y-Axis Limit
  // ==========================================================================
  const cutBars: string[] = [];
  const cutLimits = new Set<string>();
  walkLayerNodes(scene, 'annotations', (n) => {
    if (n.dataAttr?.role !== 'off-scale-bar') return;
    cutBars.push(`${n.dataAttr.label} (${Number(Number(n.dataAttr.value).toPrecision(4))})`);
    cutLimits.add(n.dataAttr.limit!);
  });
  if (cutBars.length > 0) {
    const shown = cutBars.slice(0, 5).join('; ');
    const more = cutBars.length > 5 ? `; and ${cutBars.length - 5} more` : '';
    issues.push({
      id: 'off-scale-bars',
      safeAutoFix: false,
      severity: 'warning',
      category: 'axis_range',
      title: `${cutBars.length} bar${cutBars.length === 1 ? ' extends' : 's extend'} beyond the Y-axis range`,
      detail: `Bars are cut at the axis limit and marked with an arrowhead: ${shown}${more}. Extend the axis, or explain the arrowheads in the figure legend.`,
      patchLabel: 'Fit the Y-axis range to the data',
      plotPatch: {
        yAxis: {
          ...plotSpec.yAxis,
          ...(cutLimits.has('max') ? { max: undefined } : {}),
          ...(cutLimits.has('min') ? { min: undefined } : {}),
        },
      },
    });
  }

  // Score & Grade
  const penalty = issues.reduce(
    (sum, iss) => sum + (iss.severity === 'critical' ? 20 : iss.severity === 'warning' ? 12 : 4),
    0,
  );
  const score = Math.max(0, Math.min(100, 100 - penalty));
  const grade: FigureCritiqueResult['grade'] =
    score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F';

  const summary =
    issues.length === 0
      ? `Figure "${plotSpec.name}" scored ${score}/100 (Grade ${grade}) — publication-ready across all layout, legibility, and accessibility checks.`
      : `Figure "${plotSpec.name}" scored ${score}/100 (Grade ${grade}) with ${issues.length} actionable improvement${issues.length === 1 ? '' : 's'}: ${issues.map((i) => i.title).join('; ')}.`;

  const applyCritiqueFixes = (spec: PlotSpec): PlotSpec => {
    // Apply baseline sizing/preset fixes before crowding-driven expansions so widening always wins.
    const priority: Record<FigureCritiqueIssue['category'], number> = {
      journal_preset: 1,
      aspect_ratio: 2,
      palette: 3,
      representation: 4,
      typography: 5,
      significance_brackets: 6,
      legend_overlap: 7,
      tick_crowding: 8,
      survival_risk_table: 9,
      axis_range: 10,
    };
    const ordered = issues.filter((issue) => issue.safeAutoFix !== false).sort((a, b) => priority[a.category] - priority[b.category]);
    let next = spec;
    for (const iss of ordered) {
      next = applyPlotPatch(next, iss.plotPatch);
    }
    return next;
  };

  return {
    score,
    grade,
    passedChecks,
    issues,
    summary,
    applyCritiqueFixes,
  };
}
