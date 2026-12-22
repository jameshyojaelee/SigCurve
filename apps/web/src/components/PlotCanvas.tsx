import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import {
  canonicalBracketPairKey,
  linkTwoSampleBrackets,
  renderSceneToSvg,
  twoSampleComparisonId,
  type AnalysisResult,
  type ColumnRepresentation,
  type CvdSimulationMode,
  type NonlinearRegressionResult,
  type PlotSpec,
  type SceneDocument,
  type SceneNode,
} from '@sigcurve/stat-core';
import { triggerOsiHaptic } from '../store/desktopBridge';
import {
  clampMm,
  DRAG_THRESHOLD_PX,
  nudgeStepMm,
  resolveMagneticSnap,
  type SnapTarget,
} from '../store/geometry';
import { attachCanvasGestures } from '../store/mobileGestures';
import {
  downloadSceneExport,
  downloadWorkspaceExport,
  type SceneExportFormat,
} from '../store/importers';
import {
  buildResolvedPlotScene,
  resolvePlotLinkedResults,
  resolvePlotSourceTable,
} from '../store/plotScene';
import {
  useStudio,
  type InspectorSectionId,
  type SelectedCanvasElement,
} from '../store/workspaceStore';
import { fmtNum, Icon } from './UI';

const BASE_PX_PER_MM = 3.7795275591; // 96 CSS px / 25.4 mm

const QUICK_REPS: Array<{ id: ColumnRepresentation; label: string; tip: string }> = [
  { id: 'points_mean_sd', label: 'Points + SD', tip: 'Plot individual observations overlaid with mean and SD' },
  { id: 'superplot', label: 'SuperPlot', tip: 'Color-code technical points by biological replicate with grand mean' },
  { id: 'bar_points_sd', label: 'Bar + Points', tip: 'Plot summary bars with individual data points and SD' },
  { id: 'box_points', label: 'Box', tip: 'Plot median, quartiles, and whiskers with individual points' },
  { id: 'violin_points', label: 'Violin', tip: 'Plot kernel density distribution with overlaid data points' },
];

const EXPORT_ITEMS: Array<{
  format: SceneExportFormat;
  group: 'vector' | 'raster';
  label: string;
  hint: string;
  toast: string;
  testId: string;
}> = [
  {
    format: 'svg',
    group: 'vector',
    label: 'SVG',
    hint: 'Layered vector',
    toast: 'Exported Illustrator-clean SVG',
    testId: 'canvas-export-svg',
  },
  {
    format: 'pdf',
    group: 'vector',
    label: 'PDF',
    hint: 'Vector PDF 1.4',
    toast: 'Exported Vector PDF 1.4',
    testId: 'canvas-export-pdf',
  },
  {
    format: 'eps',
    group: 'vector',
    label: 'EPS',
    hint: 'PostScript L2',
    toast: 'Exported PostScript Level 2 EPS',
    testId: 'canvas-export-eps',
  },
  {
    format: 'png300',
    group: 'raster',
    label: 'PNG · 300 DPI',
    hint: 'Publication raster',
    toast: 'Exported 300 DPI PNG',
    testId: 'canvas-export-png300',
  },
  {
    format: 'png600',
    group: 'raster',
    label: 'PNG · 600 DPI',
    hint: 'High-res line art',
    toast: 'Exported 600 DPI PNG',
    testId: 'canvas-export-png600',
  },
  {
    format: 'png1200',
    group: 'raster',
    label: 'PNG · 1200 DPI',
    hint: 'Ultra-res line art',
    toast: 'Exported 1200 DPI PNG',
    testId: 'canvas-export-png1200',
  },
  {
    format: 'tiff600',
    group: 'raster',
    label: 'TIFF · 600 DPI',
    hint: 'Lossless print',
    toast: 'Exported 600 DPI TIFF',
    testId: 'canvas-export-tiff600',
  },
  {
    format: 'tiff1200',
    group: 'raster',
    label: 'TIFF · 1200 DPI',
    hint: 'Ultra-res print',
    toast: 'Exported 1200 DPI TIFF',
    testId: 'canvas-export-tiff1200',
  },
];

function fmtSignedMm(v: number): string {
  const rounded = Math.round(v * 10) / 10;
  const safe = Object.is(rounded, -0) ? 0 : rounded;
  return `${safe >= 0 ? '+' : ''}${safe.toFixed(1)}`;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

type AxisScaleKind = 'linear' | 'log10' | 'log2' | 'ln';

interface RenderedAxisDomain {
  min: number;
  max: number;
  scale: AxisScaleKind;
  reverse?: boolean;
}

const SUPERSCRIPT_MAP: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁻': '-',
  '⁺': '+',
};

function parseRenderedTickNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/−/g, '-').replace(/%$/, '').trim();
  if (!cleaned) return null;

  // Handle superscript forms: "10⁻⁶", "2×10⁻⁶", "e³"
  const superMatch = cleaned.match(/^(?:([+-]?\d+(?:\.\d+)?)\s*[×x]\s*)?10([⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+)$/);
  if (superMatch) {
    const mantissa = superMatch[1] ? Number(superMatch[1]) : 1;
    const expStr = superMatch[2]!
      .split('')
      .map((ch) => SUPERSCRIPT_MAP[ch] ?? ch)
      .join('');
    const exp = Number(expStr);
    if (Number.isFinite(mantissa) && Number.isFinite(exp)) {
      return mantissa * Math.pow(10, exp);
    }
  }
  const lnSuperMatch = cleaned.match(/^e([⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+)$/);
  if (lnSuperMatch) {
    const expStr = lnSuperMatch[1]!
      .split('')
      .map((ch) => SUPERSCRIPT_MAP[ch] ?? ch)
      .join('');
    const exp = Number(expStr);
    if (Number.isFinite(exp)) return Math.exp(exp);
  }
  const caretMatch = cleaned.match(/^(?:([+-]?\d+(?:\.\d+)?)\s*[×x]\s*)?10\^([+-]?\d+(?:\.\d+)?)$/);
  if (caretMatch) {
    const mantissa = caretMatch[1] ? Number(caretMatch[1]) : 1;
    const exp = Number(caretMatch[2]);
    if (Number.isFinite(mantissa) && Number.isFinite(exp)) {
      return mantissa * Math.pow(10, exp);
    }
  }

  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function forwardScale(v: number, scale: AxisScaleKind): number | null {
  if (!Number.isFinite(v)) return null;
  if (scale === 'linear') return v;
  if (v <= 0) return null;
  if (scale === 'log10') return Math.log10(v);
  if (scale === 'log2') return Math.log2(v);
  return Math.log(v);
}

function inverseScale(s: number, scale: AxisScaleKind): number {
  if (scale === 'linear') return s;
  if (scale === 'log10') return Math.pow(10, s);
  if (scale === 'log2') return Math.pow(2, s);
  return Math.exp(s);
}

function roundAxisValue(val: number, scale: AxisScaleKind): number {
  if (!Number.isFinite(val)) return 0;
  if (scale !== 'linear' || (Math.abs(val) > 0 && Math.abs(val) < 0.01) || Math.abs(val) >= 1e5) {
    return Number(val.toPrecision(4));
  }
  return Math.round(val * 1000) / 1000;
}

function resolveAxisValueFromMm(
  doc: SceneDocument | null,
  plot: PlotSpec,
  axis: 'x' | 'y',
  posMm: number,
  plotBox: { x: number; y: number; width: number; height: number },
): number {
  const axisSpec = axis === 'y' ? plot.yAxis : plot.xAxis;
  const metaDomains = doc?.metadata as
    | (NonNullable<SceneDocument['metadata']> & {
        xDomain?: RenderedAxisDomain;
        yDomain?: RenderedAxisDomain;
      })
    | undefined;
  const metaDomain = axis === 'y' ? metaDomains?.yDomain : metaDomains?.xDomain;

  if (
    metaDomain &&
    Number.isFinite(metaDomain.min) &&
    Number.isFinite(metaDomain.max) &&
    metaDomain.max !== metaDomain.min
  ) {
    const scale = metaDomain.scale ?? axisSpec.scale ?? 'linear';
    const reverse = Boolean(metaDomain.reverse ?? axisSpec.reverse);
    const sMin = forwardScale(metaDomain.min, scale);
    const sMax = forwardScale(metaDomain.max, scale);
    if (sMin !== null && sMax !== null && sMax !== sMin) {
      const frac =
        axis === 'y'
          ? reverse
            ? (posMm - plotBox.y) / Math.max(1e-6, plotBox.height)
            : (plotBox.y + plotBox.height - posMm) / Math.max(1e-6, plotBox.height)
          : reverse
            ? (plotBox.x + plotBox.width - posMm) / Math.max(1e-6, plotBox.width)
            : (posMm - plotBox.x) / Math.max(1e-6, plotBox.width);
      return roundAxisValue(inverseScale(sMin + frac * (sMax - sMin), scale), scale);
    }
  }

  // Fallback: recover exact axis scale directly from rendered numeric tick labels in layer-axes
  const scale: AxisScaleKind = axisSpec.scale ?? 'linear';
  const axesLayer = doc?.layers.find((l) => l.id === 'axes');
  if (axesLayer) {
    const samples: Array<{ pos: number; scaled: number }> = [];
    for (const node of axesLayer.nodes) {
      if (node.kind !== 'text') continue;
      if (node.id === 'axis-x-title' || node.id === 'axis-y-title') continue;
      const isTargetTick =
        axis === 'y'
          ? node.textAnchor === 'end' &&
            node.dominantBaseline === 'central' &&
            node.x < plotBox.x &&
            node.y >= plotBox.y - 1 &&
            node.y <= plotBox.y + plotBox.height + 1
          : node.y > plotBox.y + plotBox.height &&
            node.x >= plotBox.x - 1 &&
            node.x <= plotBox.x + plotBox.width + 1;
      if (!isTargetTick) continue;
      const parsed = parseRenderedTickNumber(node.text);
      if (parsed === null) continue;
      const sc = forwardScale(parsed, scale);
      if (sc === null) continue;
      samples.push({ pos: axis === 'y' ? node.y : node.x, scaled: sc });
    }
    if (samples.length >= 2) {
      samples.sort((a, b) => a.pos - b.pos);
      const first = samples[0]!;
      const last = samples[samples.length - 1]!;
      if (Math.abs(last.pos - first.pos) > 0.5) {
        const t = (posMm - first.pos) / (last.pos - first.pos);
        const sVal = first.scaled + t * (last.scaled - first.scaled);
        return roundAxisValue(inverseScale(sVal, scale), scale);
      }
    }
  }

  // Final fallback: explicit axis bounds or sensible defaults respecting scale & reverse
  const fallbackMin = axisSpec.min ?? (scale === 'linear' ? (axis === 'y' ? 0 : -10) : 1e-9);
  const fallbackMax = axisSpec.max ?? (scale === 'linear' ? (axis === 'y' ? 100 : -4) : 1e-4);
  const sMin = forwardScale(fallbackMin, scale) ?? 0;
  const sMax = forwardScale(fallbackMax, scale) ?? 100;
  const reverse = Boolean(axisSpec.reverse);
  const frac =
    axis === 'y'
      ? reverse
        ? (posMm - plotBox.y) / Math.max(1e-6, plotBox.height)
        : (plotBox.y + plotBox.height - posMm) / Math.max(1e-6, plotBox.height)
      : reverse
        ? (plotBox.x + plotBox.width - posMm) / Math.max(1e-6, plotBox.width)
        : (posMm - plotBox.x) / Math.max(1e-6, plotBox.width);
  return roundAxisValue(inverseScale(sMin + frac * (sMax - sMin), scale), scale);
}

interface RealComparisonEntry {
  comparisonId: string;
  /** Post-hoc only: the same comparison saved with groups A and B swapped. */
  swappedId?: string;
  groupAId: string;
  groupBId: string;
  sliceLabel?: string;
  pValue: number;
  significant: boolean;
}

function collectRealComparisons(results: readonly AnalysisResult[]): RealComparisonEntry[] {
  const out: RealComparisonEntry[] = [];
  for (const res of results) {
    if (res.kind === 'two_sample_test') {
      if (Number.isFinite(res.pValue)) {
        out.push({
          comparisonId: twoSampleComparisonId(res),
          groupAId: res.groupAId,
          groupBId: res.groupBId,
          pValue: res.pValue,
          significant: res.significant,
        });
      }
    } else if (
      res.kind === 'one_way_anova' ||
      res.kind === 'two_way_anova' ||
      res.kind === 'reml_mixed' ||
      res.kind === 'nested_model'
    ) {
      for (const cmp of res.postHoc?.comparisons ?? []) {
        if (Number.isFinite(cmp.adjustedPValue)) {
          out.push({
            comparisonId: cmp.id,
            swappedId: cmp.id.replace(
              `${cmp.groupAId}__vs__${cmp.groupBId}`,
              () => `${cmp.groupBId}__vs__${cmp.groupAId}`,
            ),
            groupAId: cmp.groupAId,
            groupBId: cmp.groupBId,
            sliceLabel: cmp.sliceLabel,
            pValue: cmp.adjustedPValue,
            significant: cmp.significant,
          });
        }
      }
    }
  }
  return out;
}

/** The next analysis comparison without a saved bracket. Prefers one that is not drawn yet. */
export function pickComparisonForNewBracket(
  results: readonly AnalysisResult[],
  brackets: PlotSpec['brackets'],
  renderedIds: ReadonlySet<string>,
): RealComparisonEntry | undefined {
  const savedIds = new Set(brackets.flatMap((b) => (b.comparisonId ? [b.id, b.comparisonId] : [b.id])));
  // An edit made before the groups were swapped still belongs to the live comparison.
  const links = linkTwoSampleBrackets(results, brackets);
  for (const res of results) {
    if (res.kind === 'two_sample_test' && links.overrideFor(res)) savedIds.add(twoSampleComparisonId(res));
  }
  // The slice is part of the key: a two-way post-hoc compares the same pair once per row or column.
  const savedPairs = new Set(
    brackets.map((b) => canonicalBracketPairKey(b.groupAId, b.groupBId, b.sliceLabel)),
  );
  const available = collectRealComparisons(results).filter(
    (c) =>
      !savedIds.has(c.comparisonId) &&
      !(c.swappedId && savedIds.has(c.swappedId)) &&
      !savedPairs.has(canonicalBracketPairKey(c.groupAId, c.groupBId, c.sliceLabel)),
  );
  return available.find((c) => !renderedIds.has(c.comparisonId)) ?? available[0];
}

interface BracketHitBox {
  id: string;
  x1Mm: number;
  x2Mm: number;
  yMm: number;
}

interface LegendHitBox {
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
}

interface RefLineHitBox {
  id: string;
  axis: 'x' | 'y';
  posMm: number;
}

function extractInteractiveGeometry(doc: SceneDocument): {
  brackets: BracketHitBox[];
  legend: LegendHitBox | null;
  refLines: RefLineHitBox[];
} {
  const brackets: BracketHitBox[] = [];
  let legend: LegendHitBox | null = null;
  const refLines: RefLineHitBox[] = [];

  const walk = (nodes: readonly SceneNode[]) => {
    for (const n of nodes) {
      if (n.kind === 'group' && n.dataAttr?.role === 'significance-bracket') {
        const id = n.dataAttr.bracketId ?? n.id?.replace(/^bracket-/, '') ?? '';
        const poly = n.children.find((c) => c.kind === 'polyline');
        if (poly && poly.kind === 'polyline' && poly.points.length >= 3) {
          const xs = poly.points.map((p) => p[0]);
          const ys = poly.points.map((p) => p[1]);
          brackets.push({
            id,
            x1Mm: Math.min(...xs),
            x2Mm: Math.max(...xs),
            yMm: Math.min(...ys),
          });
        }
      } else if (n.kind === 'group' && n.dataAttr?.role === 'legend') {
        const xMm = Number(n.dataAttr.xMm ?? 0);
        const yMm = Number(n.dataAttr.yMm ?? 0);
        const rect = n.children.find((c) => c.kind === 'rect');
        const widthMm = rect && rect.kind === 'rect' ? rect.width : 24;
        const heightMm =
          rect && rect.kind === 'rect' ? rect.height : Math.max(8, n.children.length * 2.2);
        legend = { xMm, yMm, widthMm, heightMm };
      } else if (n.kind === 'line' && n.dataAttr?.role === 'reference-line') {
        const id = n.id?.replace(/^refline-/, '') ?? '';
        const axis = n.dataAttr.axis === 'x' ? 'x' : 'y';
        refLines.push({ id, axis, posMm: axis === 'y' ? n.y1 : n.x1 });
      }
      if (n.kind === 'group') {
        walk(n.children);
      }
    }
  };

  for (const layer of doc.layers) {
    walk(layer.nodes);
  }
  return { brackets, legend, refLines };
}

type DragSession =
  | {
      kind: 'bracket';
      id: string;
      startClientX: number;
      startClientY: number;
      origYMm: number;
      origXShiftMm: number;
      curYMm: number;
      curXShiftMm: number;
      moved: boolean;
      lockY: number | null;
      lockX: number | null;
    }
  | {
      kind: 'legend';
      startClientX: number;
      startClientY: number;
      origXMm: number;
      origYMm: number;
      curXMm: number;
      curYMm: number;
      moved: boolean;
      lockX: number | null;
      lockY: number | null;
    }
  | {
      kind: 'annotation';
      id: string;
      startClientX: number;
      startClientY: number;
      origXMm: number;
      origYMm: number;
      curXMm: number;
      curYMm: number;
      moved: boolean;
      lockX: number | null;
      lockY: number | null;
    }
  | {
      kind: 'refline';
      id: string;
      axis: 'x' | 'y';
      startClientX: number;
      startClientY: number;
      origPosMm: number;
      curPosMm: number;
      moved: boolean;
    }
  | {
      kind: 'inset';
      id: string;
      mode: 'move' | 'resize';
      startClientX: number;
      startClientY: number;
      origBox: { x: number; y: number; width: number; height: number };
      curBox: { x: number; y: number; width: number; height: number };
      moved: boolean;
    };

interface PanSession {
  startClientX: number;
  startClientY: number;
  origX: number;
  origY: number;
}

/** Minimal 4-corner Figma-style selection anchor dots (non-interactive). */
function SelectionCorners({
  x,
  y,
  w,
  h,
  sizeMm,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  sizeMm: number;
}) {
  const r = sizeMm / 2;
  const pts: Array<[number, number]> = [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h],
  ];
  return (
    <g pointerEvents="none">
      {pts.map(([cx, cy], idx) => (
        <rect
          key={idx}
          x={cx - r}
          y={cy - r}
          width={sizeMm}
          height={sizeMm}
          rx={sizeMm * 0.22}
          fill="#ffffff"
          stroke="var(--accent)"
          strokeWidth={1.15}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </g>
  );
}

function fmtPValShort(p: number): string {
  if (!Number.isFinite(p)) return 'p = —';
  if (p < 0.0001) return 'p < 0.0001';
  if (p < 0.01) return `p = ${p.toFixed(4)}`;
  return `p = ${p.toFixed(3)}`;
}

function formatLiveStatPill(results: readonly AnalysisResult[]): string | null {
  for (const res of results) {
    if (res.kind === 'nonlinear_regression' && res.fits.length > 0) {
      const f = res.fits[0];
      const ic = f.parameters.find((p) => /ec50|ic50|km|half/i.test(p.name));
      if (ic && Number.isFinite(ic.value)) {
        return `${ic.name} ${fmtNum(ic.value, 3)} · R² ${f.rSquared.toFixed(3)}`;
      }
      return `R² ${f.rSquared.toFixed(3)}`;
    }
    if (res.kind === 'two_sample_test') {
      return fmtPValShort(res.pValue);
    }
    if (res.kind === 'one_way_anova') {
      return `${res.omnibus.statisticName} = ${fmtNum(res.omnibus.statistic, 3)} · ${fmtPValShort(res.omnibus.pValue)}`;
    }
    if (res.kind === 'nested_model') {
      return `${fmtPValShort(res.fixedEffect.pValue)} · ICC ${res.icc.toFixed(2)}`;
    }
    if (res.kind === 'reml_mixed' && res.fixedEffects.length > 0) {
      const top = res.fixedEffects[0];
      return `${top.source}: ${fmtPValShort(top.pValue)}`;
    }
    if (res.kind === 'survival' && res.comparison) {
      return `Log-rank ${fmtPValShort(res.comparison.pValue)}`;
    }
    if (res.kind === 'roc' && res.curves.length > 0) {
      return `AUC ${res.curves[0].auc.toFixed(3)}`;
    }
    if (res.kind === 'contingency') {
      return fmtPValShort(res.pValue);
    }
  }
  return null;
}

export function PlotCanvas({
  plot,
  compactSplit = false,
  reactivePulseKey = 0,
}: {
  plot: PlotSpec;
  compactSplit?: boolean;
  reactivePulseKey?: number;
}) {
  const s = useStudio();
  // Split View and the iPhone/iPad shell keep the whole sheet on screen until the user zooms.
  const autoFit = compactSplit || s.isOsiMobile;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const exportWrapRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const panRafRef = useRef<number | null>(null);
  const zoomRafRef = useRef<number | null>(null);

  const [zoom, setZoom] = useState<number>(compactSplit ? 1.05 : 1.35);
  const [canvasContextMenu, setCanvasContextMenu] = useState<{ x: number; y: number } | null>(null);
  const lastSnapHapticRef = useRef<{ x: number | null; y: number | null }>({ x: null, y: null });
  const zoomRef = useRef<number>(compactSplit ? 1.05 : 1.35);
  const targetZoomRef = useRef<number>(compactSplit ? 1.05 : 1.35);
  const [livePulse, setLivePulse] = useState(false);
  const [livePulseTick, setLivePulseTick] = useState(0);
  const lastPulseKeyRef = useRef<number>(reactivePulseKey);
  const livePulseTimerRef = useRef<number | null>(null);
  const followStageSize = useRef(autoFit);

  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const panOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const panSessionRef = useRef<PanSession | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const spaceHeldRef = useRef(false);

  const [titleDraft, setTitleDraft] = useState(plot.name);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [hintDismissed, setHintDismissed] = useState(false);

  const [drag, setDrag] = useState<DragSession | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const [guides, setGuides] = useState<{ xMm: number | null; yMm: number | null }>({
    xMm: null,
    yMm: null,
  });
  const guidesRef = useRef<{ xMm: number | null; yMm: number | null }>({ xMm: null, yMm: null });

  // Sync inline title draft when active plot changes or renames externally
  useEffect(() => {
    setTitleDraft(plot.name);
  }, [plot.id, plot.name]);

  // Reset pan offset when switching to a different plot
  useEffect(() => {
    panOffsetRef.current = { x: 0, y: 0 };
    setPan({ x: 0, y: 0 });
    setExportMenuOpen(false);
    setHoveredKey(null);
  }, [plot.id]);

  // Close export popover on outside click or Escape
  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (e: globalThis.PointerEvent) => {
      if (exportWrapRef.current && !exportWrapRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setExportMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [exportMenuOpen]);

  // Spacebar-to-pan keyboard tracking (strictly ignored when editing text inputs)
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !isEditableElement(e.target)) {
        spaceHeldRef.current = true;
        setSpaceHeld(true);
      }
    };
    const onKeyUp = (e: globalThis.KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceHeldRef.current = false;
        setSpaceHeld(false);
      }
    };
    const onBlur = () => {
      spaceHeldRef.current = false;
      setSpaceHeld(false);
      panSessionRef.current = null;
      setIsPanning(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const setZoomImmediate = useCallback((nextOrUpdater: number | ((prev: number) => number)) => {
    followStageSize.current = false;
    if (zoomRafRef.current !== null) {
      window.cancelAnimationFrame(zoomRafRef.current);
      zoomRafRef.current = null;
    }
    const raw =
      typeof nextOrUpdater === 'function' ? nextOrUpdater(zoomRef.current) : nextOrUpdater;
    const clamped = Math.max(0.4, Math.min(3.5, Math.round(raw * 100) / 100));
    zoomRef.current = clamped;
    targetZoomRef.current = clamped;
    setZoom(clamped);
  }, []);

  // Smooth spring-damped Cmd/Ctrl + Scroll wheel zoom on canvas stage
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      followStageSize.current = false;
      const clampedDelta = Math.max(-120, Math.min(120, e.deltaY));
      const factor = Math.exp(-clampedDelta * 0.0024);
      targetZoomRef.current = Math.max(0.4, Math.min(3.5, targetZoomRef.current * factor));
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        setZoomImmediate(targetZoomRef.current);
        return;
      }

      if (zoomRafRef.current === null) {
        const tick = () => {
          const cur = zoomRef.current;
          const target = targetZoomRef.current;
          const diff = target - cur;
          if (Math.abs(diff) < 0.002) {
            zoomRef.current = target;
            setZoom(Math.round(target * 1000) / 1000);
            zoomRafRef.current = null;
            return;
          }
          const next = cur + diff * 0.28;
          zoomRef.current = next;
          setZoom(Math.round(next * 1000) / 1000);
          zoomRafRef.current = window.requestAnimationFrame(tick);
        };
        zoomRafRef.current = window.requestAnimationFrame(tick);
      }
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    const detachTouchGestures = attachCanvasGestures(stage, {
      onPinchZoom: ({ scaleDelta, panDeltaX, panDeltaY }) => {
        followStageSize.current = false;
        setZoomImmediate((prev) => prev * scaleDelta);
        const nextPan = {
          x: panOffsetRef.current.x + panDeltaX,
          y: panOffsetRef.current.y + panDeltaY,
        };
        panOffsetRef.current = nextPan;
        setPan(nextPan);
      },
      onLongPress: ({ clientX, clientY }) => {
        if (dragRef.current?.moved) return;
        const maxX = typeof window !== 'undefined' ? Math.max(12, window.innerWidth - 210) : clientX;
        const maxY = typeof window !== 'undefined' ? Math.max(12, window.innerHeight - 220) : clientY;
        setCanvasContextMenu({
          x: Math.max(12, Math.min(clientX, maxX)),
          y: Math.max(12, Math.min(clientY, maxY)),
        });
      },
    });
    return () => {
      stage.removeEventListener('wheel', onWheel);
      detachTouchGestures();
    };
  }, [setZoomImmediate]);

  useEffect(() => {
    if (!canvasContextMenu) return;
    const onClose = () => setCanvasContextMenu(null);
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setCanvasContextMenu(null);
    };
    window.addEventListener('pointerdown', onClose);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onClose);
      window.removeEventListener('keydown', onKey);
    };
  }, [canvasContextMenu]);

  // Subtle non-intrusive live pulse whenever reactive data edits refresh the plot in Split View
  useEffect(() => {
    if (!compactSplit) {
      lastPulseKeyRef.current = reactivePulseKey;
      return;
    }
    if (reactivePulseKey > 0 && reactivePulseKey !== lastPulseKeyRef.current) {
      lastPulseKeyRef.current = reactivePulseKey;
      setLivePulse(true);
      setLivePulseTick((t) => t + 1);
      if (typeof window !== 'undefined') {
        if (livePulseTimerRef.current !== null) window.clearTimeout(livePulseTimerRef.current);
        livePulseTimerRef.current = window.setTimeout(() => {
          setLivePulse(false);
          livePulseTimerRef.current = null;
        }, 540);
      }
    }
  }, [compactSplit, reactivePulseKey]);

  const startDrag = useCallback((session: DragSession) => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    dragRef.current = session;
    guidesRef.current = { xMm: null, yMm: null };
    setHoveredKey(null);
    setDrag(session);
    setGuides({ xMm: null, yMm: null });
  }, []);

  const cancelDrag = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    dragRef.current = null;
    guidesRef.current = { xMm: null, yMm: null };
    setDrag(null);
    setGuides({ xMm: null, yMm: null });
  }, []);

  const sourceTable = resolvePlotSourceTable(plot, s.workspace, s.resolvedTables);

  const isColumnLike =
    plot.kind === 'column' ||
    plot.kind === 'grouped' ||
    plot.kind === 'superplot' ||
    sourceTable?.kind === 'column' ||
    sourceTable?.kind === 'grouped' ||
    sourceTable?.kind === 'nested';

  const linkedResults = useMemo<AnalysisResult[]>(
    () => resolvePlotLinkedResults(plot, s.workspace, s.snapshot),
    [plot, s.workspace, s.snapshot],
  );

  const effectiveCvd: CvdSimulationMode =
    s.cvdPreview !== 'none' ? s.cvdPreview : (plot.cvdSimulation ?? 'none');

  const scene = useMemo<SceneDocument | null>(
    () =>
      buildResolvedPlotScene(plot, s.workspace, s.snapshot, s.resolvedTables, {
        mode: 'preview',
        cvdPreview: s.cvdPreview,
      }),
    [plot, s.workspace, s.snapshot, s.resolvedTables, s.cvdPreview],
  );

  const svgMarkup = useMemo(() => {
    if (!scene) return '';
    return renderSceneToSvg(scene, {
      xmlDeclaration: false,
      pretty: false,
      svgClassName: 'sc-scene-svg',
    });
  }, [scene]);

  const hitGeom = useMemo(
    () => (scene ? extractInteractiveGeometry(scene) : { brackets: [], legend: null, refLines: [] }),
    [scene],
  );

  const plotBox = scene?.metadata?.plotBoxMm ?? {
    x: 14,
    y: 7,
    width: Math.max(20, plot.widthMm - 20),
    height: Math.max(20, plot.heightMm - 20),
  };

  const pxPerMm = BASE_PX_PER_MM * zoom;
  const sheetWidthPx = Math.round(plot.widthMm * pxPerMm);
  const sheetHeightPx = Math.round(plot.heightMm * pxPerMm);
  const anchorDotMm = Math.max(0.8, 5.5 / pxPerMm);

  const resetPan = useCallback(() => {
    panOffsetRef.current = { x: 0, y: 0 };
    setPan({ x: 0, y: 0 });
  }, []);

  const fitToStage = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    let availW = el.clientWidth - (compactSplit ? 32 : 64);
    let availH = el.clientHeight - (compactSplit ? 128 : 104);
    if (s.isOsiMobile) {
      // Mobile stage padding varies by breakpoint, so measure the real content box.
      const cs = window.getComputedStyle(el);
      availW = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      availH = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    }
    const scaleW = availW / (plot.widthMm * BASE_PX_PER_MM);
    const scaleH = availH / (plot.heightMm * BASE_PX_PER_MM);
    const maxZoom = compactSplit ? 1.45 : 2.5;
    const scale = Math.min(scaleW, scaleH, maxZoom);
    setZoomImmediate(autoFit ? Math.floor(scale * 100) / 100 : Math.max(0.5, Math.round(scale * 20) / 20));
    followStageSize.current = autoFit;
    resetPan();
  }, [autoFit, compactSplit, s.isOsiMobile, plot.widthMm, plot.heightMm, resetPan, setZoomImmediate]);

  // Follow the divider (or device rotation) until the user explicitly zooms or pans. Fit resumes tracking.
  useEffect(() => {
    const stage = stageRef.current;
    if (!autoFit || !stage) return;
    fitToStage();
    const observer = new ResizeObserver(() => {
      if (followStageSize.current) fitToStage();
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [autoFit, fitToStage]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      if (panRafRef.current !== null) window.cancelAnimationFrame(panRafRef.current);
      if (zoomRafRef.current !== null) window.cancelAnimationFrame(zoomRafRef.current);
      if (livePulseTimerRef.current !== null) window.clearTimeout(livePulseTimerRef.current);
    };
  }, []);

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    if (!trimmed) {
      setTitleDraft(plot.name);
      return;
    }
    if (trimmed !== plot.name) {
      s.updatePlot(
        plot.id,
        (p) => ({
          ...p,
          name: trimmed,
          title: !p.title || p.title === p.name ? trimmed : p.title,
        }),
        `Renamed plot to ${trimmed}`,
      );
    }
  };

  // Stage pointer handlers for Spacebar+Drag / middle-button pan
  const handleStagePointerDownCapture = (e: PointerEvent<HTMLDivElement>) => {
    if ((spaceHeldRef.current && e.button === 0) || e.button === 1) {
      followStageSize.current = false;
      e.preventDefault();
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      panSessionRef.current = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        origX: panOffsetRef.current.x,
        origY: panOffsetRef.current.y,
      };
      setIsPanning(true);
    }
  };

  const handleStagePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const session = panSessionRef.current;
    if (!session) return;
    const nextX = Math.round(session.origX + (e.clientX - session.startClientX));
    const nextY = Math.round(session.origY + (e.clientY - session.startClientY));
    panOffsetRef.current = { x: nextX, y: nextY };
    if (panRafRef.current === null) {
      panRafRef.current = window.requestAnimationFrame(() => {
        panRafRef.current = null;
        setPan({ ...panOffsetRef.current });
      });
    }
  };

  const endPan = () => {
    if (!panSessionRef.current) return;
    panSessionRef.current = null;
    if (panRafRef.current !== null) {
      window.cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
    setPan({ ...panOffsetRef.current });
    setIsPanning(false);
  };

  // Double-click any rendered SVG element -> immediately select & expand matching Inspector section!
  const handleSceneDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as Element | null;
    if (!target) return;

    const findRole = (): { role?: string; layerId?: string; el?: Element } => {
      let cur: Element | null = target;
      let role: string | undefined;
      let layerId: string | undefined;
      let matchedEl: Element | undefined;
      while (cur && cur !== e.currentTarget) {
        if (!role && cur.getAttribute('data-role')) {
          role = cur.getAttribute('data-role') ?? undefined;
          matchedEl = cur;
        }
        const id = cur.getAttribute('id') ?? '';
        if (!layerId && id.startsWith('layer-')) {
          layerId = id;
        }
        cur = cur.parentElement;
      }
      return { role, layerId, el: matchedEl };
    };

    const { role, layerId, el } = findRole();
    let focus: InspectorSectionId = 'representation';
    let nextSelected: SelectedCanvasElement | null = null;

    if (role === 'plot-title') {
      nextSelected = { kind: 'title' };
      focus = 'title';
    } else if (role === 'axis-x-title') {
      nextSelected = { kind: 'axis_x' };
      focus = 'x_axis';
    } else if (role === 'axis-y-title') {
      nextSelected = { kind: 'axis_y' };
      focus = 'y_axis';
    } else if (role === 'fit-curve' || role === 'ec50-node' || role === 'confidence-band') {
      nextSelected = { kind: 'curve', id: el?.getAttribute('data-seriesId') ?? undefined };
      focus = 'curve';
    } else if (role === 'significance-bracket') {
      nextSelected = {
        kind: 'bracket',
        id: el?.getAttribute('data-bracketId') ?? undefined,
      };
      focus = 'brackets';
    } else if (role === 'legend') {
      nextSelected = { kind: 'legend' };
      focus = 'legend';
    } else if (role === 'annotation' || role === 'annotation-leader' || role === 'reference-line') {
      nextSelected = {
        kind: role === 'reference-line' ? 'refline' : 'annotation',
        id: el?.getAttribute('data-annotationId') ?? el?.getAttribute('id') ?? undefined,
      };
      focus = 'annotations';
    } else if (layerId === 'layer-error-bars' || role === 'summary-center') {
      nextSelected = { kind: 'error_bar' };
      focus = 'error_bars';
    } else if (layerId === 'layer-axes') {
      // Distinguish left Y axis vs bottom X axis by click coordinates
      const rect = sheetRef.current?.getBoundingClientRect();
      if (rect) {
        const xMm = (e.clientX - rect.left) / pxPerMm;
        const yMm = (e.clientY - rect.top) / pxPerMm;
        if (Math.abs(xMm - plotBox.x) < Math.abs(yMm - (plotBox.y + plotBox.height))) {
          nextSelected = { kind: 'axis_y' };
          focus = 'y_axis';
        } else {
          nextSelected = { kind: 'axis_x' };
          focus = 'x_axis';
        }
      } else {
        focus = 'y_axis';
      }
    } else if (
      role === 'data-point' ||
      role === 'bar' ||
      role === 'violin' ||
      role === 'raincloud-kde' ||
      role === 'bio-replicate-mean' ||
      role === 'technical-point'
    ) {
      nextSelected = {
        kind: 'series',
        id: el?.getAttribute('data-seriesId') ?? el?.getAttribute('data-groupId') ?? undefined,
      };
      focus = 'representation';
    }

    if (s.section !== 'graphs' || s.activeId !== plot.id) {
      s.setSelection('graphs', plot.id, { preserveSelectedElement: true });
    }
    if (nextSelected) {
      s.setSelectedElement(nextSelected);
    }
    s.focusInspectorSection(focus, 'graphs');
  };

  // Synchronous drag state update (prevents sub-frame drop race) with rAF-throttled visual preview flush
  const handleOverlayPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const curDrag = dragRef.current;
    if (!curDrag) return;
    const dxPx = e.clientX - curDrag.startClientX;
    const dyPx = e.clientY - curDrag.startClientY;
    const moved = curDrag.moved || Math.hypot(dxPx, dyPx) >= DRAG_THRESHOLD_PX;
    if (!moved) return;

    const dxMm = dxPx / pxPerMm;
    const dyMm = dyPx / pxPerMm;
    const bypass = e.altKey;

    let nextDrag: DragSession = curDrag;
    let nextGuides: { xMm: number | null; yMm: number | null } = { xMm: null, yMm: null };

    if (curDrag.kind === 'bracket') {
      const yTargets: SnapTarget[] = [
        { valueMm: plotBox.y + 2, kind: 'edge' },
        { valueMm: plotBox.y + 6, kind: 'anchor' },
        { valueMm: plotBox.y + 10, kind: 'anchor' },
        ...hitGeom.brackets
          .filter((b) => b.id !== curDrag.id)
          .map((b) => ({ valueMm: b.yMm, kind: 'anchor' as const })),
      ];
      const snapY = resolveMagneticSnap(curDrag.origYMm + dyMm, yTargets, pxPerMm, {
        bypass,
        previousLockMm: curDrag.lockY,
        gridStepMm: 1,
      });
      const snapX = resolveMagneticSnap(
        curDrag.origXShiftMm + dxMm,
        [{ valueMm: 0, kind: 'anchor' }],
        pxPerMm,
        {
          bypass,
          previousLockMm: curDrag.lockX,
        },
      );
      nextGuides = { xMm: null, yMm: snapY.guideMm };
      nextDrag = {
        ...curDrag,
        moved: true,
        curYMm: clampMm(snapY.valueMm, 2, plot.heightMm - 6),
        curXShiftMm: clampMm(snapX.valueMm, -25, 25),
        lockY: snapY.snapped ? snapY.guideMm : null,
        lockX: snapX.snapped ? snapX.guideMm : null,
      };
    } else if (curDrag.kind === 'legend') {
      const xTargets: SnapTarget[] = [
        { valueMm: plotBox.x + 1.5, kind: 'edge' },
        {
          valueMm: plotBox.x + plotBox.width - (hitGeom.legend?.widthMm ?? 22) - 1.5,
          kind: 'edge',
        },
        {
          valueMm: plotBox.x + plotBox.width / 2 - (hitGeom.legend?.widthMm ?? 22) / 2,
          kind: 'anchor',
        },
      ];
      const yTargets: SnapTarget[] = [
        { valueMm: plotBox.y + 1.5, kind: 'edge' },
        {
          valueMm: plotBox.y + plotBox.height - (hitGeom.legend?.heightMm ?? 10) - 1.5,
          kind: 'edge',
        },
      ];
      const snapX = resolveMagneticSnap(curDrag.origXMm + dxMm, xTargets, pxPerMm, {
        bypass,
        previousLockMm: curDrag.lockX,
        gridStepMm: 1,
      });
      const snapY = resolveMagneticSnap(curDrag.origYMm + dyMm, yTargets, pxPerMm, {
        bypass,
        previousLockMm: curDrag.lockY,
        gridStepMm: 1,
      });
      nextGuides = { xMm: snapX.guideMm, yMm: snapY.guideMm };
      nextDrag = {
        ...curDrag,
        moved: true,
        curXMm: clampMm(snapX.valueMm, 1, plot.widthMm - 10),
        curYMm: clampMm(snapY.valueMm, 1, plot.heightMm - 8),
        lockX: snapX.snapped ? snapX.guideMm : null,
        lockY: snapY.snapped ? snapY.guideMm : null,
      };
    } else if (curDrag.kind === 'annotation') {
      const xTargets: SnapTarget[] = [
        { valueMm: plotBox.x + 2, kind: 'edge' },
        { valueMm: plotBox.x + plotBox.width / 2, kind: 'anchor' },
      ];
      const yTargets: SnapTarget[] = [
        { valueMm: plotBox.y + 4, kind: 'edge' },
        { valueMm: plotBox.y + plotBox.height / 2, kind: 'anchor' },
      ];
      const snapX = resolveMagneticSnap(curDrag.origXMm + dxMm, xTargets, pxPerMm, {
        bypass,
        previousLockMm: curDrag.lockX,
        gridStepMm: 1,
      });
      const snapY = resolveMagneticSnap(curDrag.origYMm + dyMm, yTargets, pxPerMm, {
        bypass,
        previousLockMm: curDrag.lockY,
        gridStepMm: 1,
      });
      nextGuides = { xMm: snapX.guideMm, yMm: snapY.guideMm };
      nextDrag = {
        ...curDrag,
        moved: true,
        curXMm: clampMm(snapX.valueMm, 2, plot.widthMm - 4),
        curYMm: clampMm(snapY.valueMm, 3, plot.heightMm - 3),
        lockX: snapX.snapped ? snapX.guideMm : null,
        lockY: snapY.snapped ? snapY.guideMm : null,
      };
    } else if (curDrag.kind === 'refline') {
      const nextPos =
        curDrag.axis === 'y'
          ? clampMm(curDrag.origPosMm + dyMm, plotBox.y, plotBox.y + plotBox.height)
          : clampMm(curDrag.origPosMm + dxMm, plotBox.x, plotBox.x + plotBox.width);
      nextGuides =
        curDrag.axis === 'y' ? { xMm: null, yMm: nextPos } : { xMm: nextPos, yMm: null };
      nextDrag = { ...curDrag, moved: true, curPosMm: nextPos };
    } else if (curDrag.kind === 'inset') {
      const nextBox =
        curDrag.mode === 'move'
          ? {
              ...curDrag.origBox,
              x: clampMm(curDrag.origBox.x + dxMm, 2, plot.widthMm - curDrag.origBox.width - 2),
              y: clampMm(curDrag.origBox.y + dyMm, 2, plot.heightMm - curDrag.origBox.height - 2),
            }
          : {
              ...curDrag.origBox,
              width: clampMm(
                curDrag.origBox.width + dxMm,
                12,
                plot.widthMm - curDrag.origBox.x - 2,
              ),
              height: clampMm(
                curDrag.origBox.height + dyMm,
                10,
                plot.heightMm - curDrag.origBox.y - 2,
              ),
            };
      nextDrag = { ...curDrag, moved: true, curBox: nextBox };
    }

    const nextLockX = 'lockX' in nextDrag ? nextDrag.lockX : null;
    const nextLockY = 'lockY' in nextDrag ? nextDrag.lockY : null;
    if (
      (nextLockX !== null && nextLockX !== lastSnapHapticRef.current.x) ||
      (nextLockY !== null && nextLockY !== lastSnapHapticRef.current.y)
    ) {
      void triggerOsiHaptic('selection');
    }
    lastSnapHapticRef.current = { x: nextLockX, y: nextLockY };

    dragRef.current = nextDrag;
    guidesRef.current = nextGuides;

    if (rafRef.current === null) {
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        if (dragRef.current) {
          setDrag(dragRef.current);
          setGuides(guidesRef.current);
        }
      });
    }
  };

  // Commit single undoable document change on pointer release (reads synchronous dragRef)
  const commitDrag = () => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const finished = dragRef.current;
    dragRef.current = null;
    guidesRef.current = { xMm: null, yMm: null };
    lastSnapHapticRef.current = { x: null, y: null };
    setDrag(null);
    setGuides({ xMm: null, yMm: null });
    if (!finished || !finished.moved) return;

    if (finished.kind === 'bracket') {
      s.updatePlot(
        plot.id,
        (p) => {
          const exists = p.brackets.some(
            (b) => b.id === finished.id || b.comparisonId === finished.id,
          );
          if (exists) {
            return {
              ...p,
              brackets: p.brackets.map((b) =>
                b.id === finished.id || b.comparisonId === finished.id
                  ? { ...b, yMmOffset: finished.curYMm, xShiftMm: finished.curXShiftMm }
                  : b,
              ),
            };
          }
          return {
            ...p,
            brackets: [
              ...p.brackets,
              {
                id: finished.id,
                comparisonId: finished.id,
                groupAId: '',
                groupBId: '',
                labelMode: p.defaultBracketLabelMode ?? 'exact_p',
                visible: true,
                yMmOffset: finished.curYMm,
                xShiftMm: finished.curXShiftMm,
              },
            ],
          };
        },
        `Moved significance bracket to y=${finished.curYMm.toFixed(1)} mm`,
      );
    } else if (finished.kind === 'legend') {
      s.updatePlot(
        plot.id,
        (p) => ({
          ...p,
          legend: {
            ...p.legend,
            position: 'custom',
            offsetMm: { x: finished.curXMm, y: finished.curYMm },
          },
        }),
        `Moved legend to (${finished.curXMm.toFixed(1)}, ${finished.curYMm.toFixed(1)}) mm`,
      );
    } else if (finished.kind === 'annotation') {
      s.updatePlot(
        plot.id,
        (p) => ({
          ...p,
          annotations: p.annotations.map((a) =>
            a.id === finished.id
              ? { ...a, anchorSpace: 'mm', xMm: finished.curXMm, yMm: finished.curYMm }
              : a,
          ),
        }),
        `Moved annotation to (${finished.curXMm.toFixed(1)}, ${finished.curYMm.toFixed(1)}) mm`,
      );
    } else if (finished.kind === 'refline') {
      const roundedVal = resolveAxisValueFromMm(
        scene,
        plot,
        finished.axis,
        finished.curPosMm,
        plotBox,
      );
      s.updatePlot(
        plot.id,
        (p) => ({
          ...p,
          referenceLines: p.referenceLines.map((rl) =>
            rl.id === finished.id ? { ...rl, value: roundedVal } : rl,
          ),
        }),
        `Dragged ${finished.axis.toUpperCase()} reference line to ${roundedVal}`,
      );
    } else if (finished.kind === 'inset') {
      s.updatePlot(
        plot.id,
        (p) => ({
          ...p,
          insets: p.insets.map((ins) =>
            ins.id === finished.id ? { ...ins, boxMm: finished.curBox } : ins,
          ),
        }),
        `Updated inset zoom lens geometry`,
      );
    }
  };

  // Keyboard nudging: Arrows = 0.1 mm, Shift+Arrows = 1 mm, Escape = cancel/deselect, Enter = focus inspector
  const handleStageKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.code === 'Space' && !isEditableElement(e.target)) {
      e.preventDefault();
      return;
    }

    if (e.key === 'Escape') {
      if (dragRef.current) {
        cancelDrag();
      } else if (exportMenuOpen) {
        setExportMenuOpen(false);
      } else {
        s.setSelectedElement(null);
      }
      return;
    }

    const sel = s.selectedElement;
    if (!sel) return;

    if (e.key === 'Enter') {
      e.preventDefault();
      const map: Partial<Record<typeof sel.kind, InspectorSectionId>> = {
        bracket: 'brackets',
        legend: 'legend',
        annotation: 'annotations',
        refline: 'annotations',
        inset: 'annotations',
        curve: 'curve',
        axis_x: 'x_axis',
        axis_y: 'y_axis',
        title: 'title',
        error_bar: 'error_bars',
        series: 'representation',
      };
      s.focusInspectorSection(map[sel.kind] ?? 'representation');
      return;
    }

    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const step = nudgeStepMm(e.shiftKey);
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;

    if (sel.kind === 'legend' && hitGeom.legend) {
      e.preventDefault();
      const curX = plot.legend.offsetMm?.x ?? hitGeom.legend.xMm;
      const curY = plot.legend.offsetMm?.y ?? hitGeom.legend.yMm;
      s.updatePlot(plot.id, (p) => ({
        ...p,
        legend: {
          ...p.legend,
          position: 'custom',
          offsetMm: {
            x: clampMm(curX + dx, 1, plot.widthMm - 10),
            y: clampMm(curY + dy, 1, plot.heightMm - 8),
          },
        },
      }));
    } else if (sel.kind === 'annotation' && sel.id) {
      e.preventDefault();
      s.updatePlot(plot.id, (p) => ({
        ...p,
        annotations: p.annotations.map((a) =>
          a.id === sel.id
            ? {
                ...a,
                anchorSpace: 'mm',
                xMm: clampMm(a.xMm + dx, 2, plot.widthMm - 4),
                yMm: clampMm(a.yMm + dy, 3, plot.heightMm - 3),
              }
            : a,
        ),
      }));
    } else if (sel.kind === 'bracket' && sel.id) {
      e.preventDefault();
      const hb = hitGeom.brackets.find((b) => b.id === sel.id);
      if (hb) {
        s.updatePlot(plot.id, (p) => {
          const existing = p.brackets.find((b) => b.id === sel.id || b.comparisonId === sel.id);
          const nextY = clampMm((existing?.yMmOffset ?? hb.yMm) + dy, 2, plot.heightMm - 6);
          const nextX = clampMm((existing?.xShiftMm ?? 0) + dx, -25, 25);
          if (existing) {
            return {
              ...p,
              brackets: p.brackets.map((b) =>
                b.id === existing.id ? { ...b, yMmOffset: nextY, xShiftMm: nextX } : b,
              ),
            };
          }
          return {
            ...p,
            brackets: [
              ...p.brackets,
              {
                id: sel.id!,
                comparisonId: sel.id!,
                groupAId: '',
                groupBId: '',
                labelMode: p.defaultBracketLabelMode ?? 'exact_p',
                visible: true,
                yMmOffset: nextY,
                xShiftMm: nextX,
              },
            ],
          };
        });
      }
    }
  };

  // Live floating coordinate readout near dragged element
  const dragReadout = useMemo(() => {
    if (!drag || !drag.moved) return null;
    let text = '';
    let anchorXMm = plotBox.x + plotBox.width / 2;
    let anchorYMm = plotBox.y;
    let snapped = guides.xMm !== null || guides.yMm !== null;

    if (drag.kind === 'bracket') {
      const hb = hitGeom.brackets.find((b) => b.id === drag.id);
      const dx = drag.curXShiftMm - drag.origXShiftMm;
      const dy = drag.curYMm - drag.origYMm;
      text = `Δ ${fmtSignedMm(dx)}, ${fmtSignedMm(dy)} mm`;
      anchorXMm = hb ? (hb.x1Mm + hb.x2Mm) / 2 + drag.curXShiftMm : plotBox.x + plotBox.width / 2;
      anchorYMm = drag.curYMm - 4.5;
      snapped = snapped || drag.lockX !== null || drag.lockY !== null;
    } else if (drag.kind === 'legend') {
      const dx = drag.curXMm - drag.origXMm;
      const dy = drag.curYMm - drag.origYMm;
      text = `Δ ${fmtSignedMm(dx)}, ${fmtSignedMm(dy)} mm`;
      anchorXMm = drag.curXMm + (hitGeom.legend?.widthMm ?? 20) / 2;
      anchorYMm = drag.curYMm - 2.2;
      snapped = snapped || drag.lockX !== null || drag.lockY !== null;
    } else if (drag.kind === 'annotation') {
      const dx = drag.curXMm - drag.origXMm;
      const dy = drag.curYMm - drag.origYMm;
      text = `Δ ${fmtSignedMm(dx)}, ${fmtSignedMm(dy)} mm`;
      anchorXMm = drag.curXMm + 6;
      anchorYMm = drag.curYMm - 5;
      snapped = snapped || drag.lockX !== null || drag.lockY !== null;
    } else if (drag.kind === 'refline') {
      const liveVal = resolveAxisValueFromMm(scene, plot, drag.axis, drag.curPosMm, plotBox);
      text = `${drag.axis.toUpperCase()} = ${fmtNum(liveVal, 4)}`;
      anchorXMm = drag.axis === 'y' ? plotBox.x + plotBox.width / 2 : drag.curPosMm;
      anchorYMm = drag.axis === 'y' ? drag.curPosMm - 2.4 : plotBox.y + 4;
      snapped = false;
    } else if (drag.kind === 'inset') {
      if (drag.mode === 'move') {
        const dx = drag.curBox.x - drag.origBox.x;
        const dy = drag.curBox.y - drag.origBox.y;
        text = `Δ ${fmtSignedMm(dx)}, ${fmtSignedMm(dy)} mm`;
      } else {
        text = `${drag.curBox.width.toFixed(1)} × ${drag.curBox.height.toFixed(1)} mm`;
      }
      anchorXMm = drag.curBox.x + drag.curBox.width / 2;
      anchorYMm = drag.curBox.y - 2.2;
      snapped = false;
    }

    const leftPx = Math.max(64, Math.min(sheetWidthPx - 64, anchorXMm * pxPerMm));
    const topPx = Math.max(28, Math.min(sheetHeightPx - 8, anchorYMm * pxPerMm));
    return { text, snapped, leftPx, topPx };
  }, [drag, guides, hitGeom, plot, plotBox, pxPerMm, scene, sheetWidthPx, sheetHeightPx]);

  const addSignificanceBracket = () => {
    const groupIds: string[] =
      sourceTable?.kind === 'column'
        ? sourceTable.columns.map((c) => c.id)
        : sourceTable?.kind === 'nested'
          ? sourceTable.groups.map((g) => g.id)
          : sourceTable?.kind === 'grouped'
            ? sourceTable.groups.map((g) => g.id)
            : [];

    if (groupIds.length < 2) {
      s.focusInspectorSection('brackets');
      s.notify('Significance brackets apply to Column, Grouped & Nested plots');
      return;
    }

    const renderedIds = new Set(hitGeom.brackets.map((b) => b.id));
    const nextReal = pickComparisonForNewBracket(linkedResults, plot.brackets, renderedIds);

    if (nextReal) {
      const id = `br-${Date.now().toString(36)}`;
      s.updatePlot(
        plot.id,
        (p) => ({
          ...p,
          autoBrackets: true,
          brackets: [
            ...p.brackets,
            {
              id,
              comparisonId: nextReal.comparisonId,
              groupAId: nextReal.groupAId,
              groupBId: nextReal.groupBId,
              ...(nextReal.sliceLabel ? { sliceLabel: nextReal.sliceLabel } : {}),
              // Fallback only: the scene uses the live p-value while the analysis has a result
              pValue: nextReal.pValue,
              labelMode: p.defaultBracketLabelMode ?? 'exact_p',
              visible: true,
            },
          ],
        }),
        'Added significance bracket from analysis',
      );
      s.setSelectedElement({ kind: 'bracket', id });
      s.focusInspectorSection('brackets');
      return;
    }

    // No unshown real analysis comparison available: create an editable custom bracket (NEVER fabricate p = 0.01)
    const pairsInAnySlice = new Set(plot.brackets.map((b) => canonicalBracketPairKey(b.groupAId, b.groupBId)));
    let pair: [string, string] = [groupIds[0]!, groupIds[1]!];
    outer: for (let i = 0; i < groupIds.length; i++) {
      for (let j = i + 1; j < groupIds.length; j++) {
        if (!pairsInAnySlice.has(canonicalBracketPairKey(groupIds[i]!, groupIds[j]!))) {
          pair = [groupIds[i]!, groupIds[j]!];
          break outer;
        }
      }
    }

    const id = `br-${Date.now().toString(36)}`;
    s.updatePlot(
      plot.id,
      (p) => ({
        ...p,
        brackets: [
          ...p.brackets,
          {
            id,
            groupAId: pair[0],
            groupBId: pair[1],
            labelMode: 'custom',
            customLabel: 'ns',
            visible: true,
          },
        ],
      }),
      'Added editable custom bracket',
    );
    s.setSelectedElement({ kind: 'bracket', id });
    s.focusInspectorSection('brackets');
    s.notify('Added editable bracket — run an analysis or edit label in Inspector');
  };

  const addTextAnnotation = () => {
    const id = `ann-${Date.now().toString(36)}`;
    s.updatePlot(
      plot.id,
      (p) => ({
        ...p,
        annotations: [
          ...p.annotations,
          {
            id,
            kind: 'text',
            text: 'Annotation',
            xMm: Math.round((plotBox.x + plotBox.width * 0.55) * 10) / 10,
            yMm: Math.round((plotBox.y + 8) * 10) / 10,
            fontSizePt: 7,
            boxFill: '#ffffff',
            boxStroke: '#d4d4d8',
          },
        ],
      }),
      'Added draggable note',
    );
    s.setSelectedElement({ kind: 'annotation', id });
    s.focusInspectorSection('annotations');
  };

  const addCurveCallout = () => {
    const nl = linkedResults.find(
      (r): r is NonlinearRegressionResult => r.kind === 'nonlinear_regression',
    );
    const lines: string[] = [];
    if (nl && nl.fits.length > 0) {
      for (const f of nl.fits.slice(0, 2)) {
        const ic = f.parameters.find((p) => /ec50|ic50|km|half/i.test(p.name));
        if (ic) {
          lines.push(`${f.seriesName}: ${ic.name} = ${fmtNum(ic.value, 3)}`);
        } else {
          lines.push(`${f.seriesName}: R² = ${fmtNum(f.rSquared, 3)}`);
        }
      }
    } else {
      lines.push('Model callout (drag to position)');
    }
    const id = `callout-${Date.now().toString(36)}`;
    s.updatePlot(
      plot.id,
      (p) => ({
        ...p,
        annotations: [
          ...p.annotations,
          {
            id,
            kind: 'curve_params',
            text: lines.join('\n'),
            xMm: Math.round((plotBox.x + 4) * 10) / 10,
            yMm: Math.round((plotBox.y + plotBox.height - 8) * 10) / 10,
            fontSizePt: 6.5,
            boxFill: '#ffffff',
            boxStroke: '#0f766e',
          },
        ],
      }),
      'Added curve-parameter callout',
    );
    s.setSelectedElement({ kind: 'annotation', id });
    s.focusInspectorSection('annotations');
  };

  const addReferenceLine = () => {
    const id = `ref-${Date.now().toString(36)}`;
    const midY = resolveAxisValueFromMm(
      scene,
      plot,
      'y',
      plotBox.y + plotBox.height / 2,
      plotBox,
    );
    s.updatePlot(
      plot.id,
      (p) => ({
        ...p,
        referenceLines: [
          ...p.referenceLines,
          {
            id,
            axis: 'y',
            value: midY,
            label: `Ref = ${fmtNum(midY, 4)}`,
            color: '#0f766e',
            dashArray: '2 1.5',
            strokeWidthPt: 0.6,
          },
        ],
      }),
      'Added draggable Y reference line',
    );
    s.setSelectedElement({ kind: 'refline', id });
    s.focusInspectorSection('annotations');
  };

  const switchRepresentation = (rep: ColumnRepresentation, label: string) => {
    s.updatePlot(
      plot.id,
      (p) => ({
        ...p,
        representation: rep,
        kind: rep === 'superplot' ? 'superplot' : p.kind === 'superplot' ? 'column' : p.kind,
      }),
      `Switched plot style to ${label}`,
    );
  };

  const handleExportFormat = (item: (typeof EXPORT_ITEMS)[number]) => {
    const exportDoc = buildResolvedPlotScene(plot, s.workspace, s.snapshot, s.resolvedTables, {
      mode: 'export',
    });
    if (!exportDoc) return;
    downloadSceneExport(exportDoc, plot.name, item.format, {
      workspace: s.workspace,
      snapshot: s.snapshot,
      snapshotFresh: s.snapshotFresh,
    });
    s.notify(item.toast);
    setExportMenuOpen(false);
  };

  const stageCursor = isPanning ? 'grabbing' : spaceHeld ? 'grab' : undefined;
  const liveStatSummary = useMemo(
    () => (compactSplit ? formatLiveStatPill(linkedResults) : null),
    [compactSplit, linkedResults],
  );

  return (
    <div
      className="sc-canvas-wrap"
      data-testid="plot-canvas"
      data-compact-split={compactSplit ? 'true' : undefined}
      style={{ position: 'relative' }}
    >
      {/* Minimalist Top Header: Inline Plot Title + Physical-mm Badge + Single Export ▾ Popover */}
      <div className="sc-canvas-bar">
        <div className="sc-row" style={{ gap: 8, minWidth: 0, flex: '1 1 0', flexWrap: 'wrap' }}>
          <input
            type="text"
            className="sc-doc-title"
            data-testid="canvas-plot-title"
            aria-label="Plot title"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              } else if (e.key === 'Escape') {
                setTitleDraft(plot.name);
                e.currentTarget.blur();
              }
            }}
            style={{
              fontSize: 13,
              height: 26,
              flex: compactSplit ? '1 1 68px' : undefined,
              maxWidth: compactSplit ? 140 : 260,
              minWidth: compactSplit ? 68 : 96,
            }}
          />
          <span className="sc-badge sc-mono" data-testid="canvas-size-badge">
            {plot.widthMm} × {plot.heightMm} mm
          </span>
          {compactSplit && liveStatSummary && (
            <span
              key={`live-stat-${livePulseTick}`}
              className={`sc-live-stat-chip ${livePulse ? 'pulsing' : ''}`}
              data-testid="split-live-stat"
              title="Live reactive statistic (updates on every cell edit)"
            >
              <span className="sc-agent-dot" aria-hidden="true" />
              <span>{liveStatSummary}</span>
            </span>
          )}
          {effectiveCvd !== 'none' && (
            <span className="sc-badge sc-badge-warn">CVD: {effectiveCvd}</span>
          )}
        </div>

        <div
          ref={exportWrapRef}
          className="sc-popover-wrap"
          style={{ flexShrink: 0 }}
        >
          {scene && (
            <>
              <button
                type="button"
                className={`sc-btn sc-btn-sm ${exportMenuOpen ? 'sc-btn-active' : ''}`}
                data-testid="canvas-export-trigger"
                title="Export publication vector, high-DPI raster, or Prism files"
                aria-haspopup="menu"
                aria-expanded={exportMenuOpen}
                onClick={() => setExportMenuOpen((v) => !v)}
              >
                <Icon name="download" size={13} />
                <span>Export</span>
                <span aria-hidden="true" style={{ fontSize: 10, opacity: 0.72, marginLeft: 1 }}>
                  ▾
                </span>
              </button>

              {exportMenuOpen && (
                <div
                  className="sc-popover-menu"
                  role="menu"
                  aria-label="Export figure"
                  data-testid="canvas-export-menu"
                >
                  <div className="sc-popover-label">Vector</div>
                  {EXPORT_ITEMS.filter((it) => it.group === 'vector').map((item) => (
                    <button
                      key={item.format}
                      type="button"
                      role="menuitem"
                      className="sc-popover-item"
                      data-testid={item.testId}
                      title={`Export current figure as ${item.label} (${item.hint})`}
                      onClick={() => handleExportFormat(item)}
                    >
                      <span>{item.label}</span>
                      <span className="sc-section-muted" style={{ fontSize: 11 }}>
                        {item.hint}
                      </span>
                    </button>
                  ))}
                  <div className="sc-popover-sep" />
                  <div className="sc-popover-label">Raster</div>
                  {EXPORT_ITEMS.filter((it) => it.group === 'raster').map((item) => (
                    <button
                      key={item.format}
                      type="button"
                      role="menuitem"
                      className="sc-popover-item"
                      data-testid={item.testId}
                      title={`Export current figure as ${item.label} (${item.hint})`}
                      onClick={() => handleExportFormat(item)}
                    >
                      <span>{item.label}</span>
                      <span className="sc-section-muted" style={{ fontSize: 11 }}>
                        {item.hint}
                      </span>
                    </button>
                  ))}
                  <div className="sc-popover-sep" />
                  <div className="sc-popover-label">Prism Table Export</div>
                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item"
                    data-testid="canvas-export-pzfx"
                    title="Prism .pzfx / .prism table import/export — export tables as .pzfx (v5–9 XML)"
                    onClick={() => {
                      downloadWorkspaceExport(s.workspace, 'pzfx');
                      s.notify('Exported Prism .pzfx tables');
                      setExportMenuOpen(false);
                    }}
                  >
                    <span>Prism · .pzfx</span>
                    <span className="sc-section-muted" style={{ fontSize: 11 }}>
                      Table XML
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item"
                    data-testid="canvas-export-prism"
                    title="Prism .pzfx / .prism table import/export — export tables as .prism (v10 archive)"
                    onClick={() => {
                      downloadWorkspaceExport(s.workspace, 'prism');
                      s.notify('Exported Prism .prism tables');
                      setExportMenuOpen(false);
                    }}
                  >
                    <span>Prism 10 · .prism</span>
                    <span className="sc-section-muted" style={{ fontSize: 11 }}>
                      Table ZIP
                    </span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Centered Physical-mm Paper Sheet + Direct-Manipulation Overlay */}
      <div
        ref={stageRef}
        className="sc-canvas-stage"
        tabIndex={0}
        style={{
          paddingBottom: 80,
          cursor: stageCursor,
        }}
        onKeyDown={handleStageKeyDown}
        onPointerDownCapture={handleStagePointerDownCapture}
        onPointerMove={handleStagePointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onClick={(e) => {
          if (e.target === e.currentTarget) s.setSelectedElement(null);
        }}
      >
        {!scene ? (
          <div style={{ color: 'var(--mute)', fontSize: 13 }}>
            No source data table linked to this graph.
          </div>
        ) : (
          <div
            ref={sheetRef}
            className={`sc-paper-sheet ${livePulse ? 'sc-paper-live-pulse' : ''}`}
            data-testid="paper-sheet"
            data-live-pulse={livePulse ? 'true' : undefined}
            style={{
              width: sheetWidthPx,
              height: sheetHeightPx,
              transform: pan.x !== 0 || pan.y !== 0 ? `translate3d(${pan.x}px, ${pan.y}px, 0)` : undefined,
            }}
            onDoubleClick={handleSceneDoubleClick}
          >
            {/* Pure Publication SceneGraph SVG (clean, zero studio chrome) */}
            <div
              style={{ width: '100%', height: '100%' }}
              dangerouslySetInnerHTML={{ __html: svgMarkup }}
            />

            {/* Live Floating Coordinate Badge during Drag */}
            {dragReadout && (
              <div
                className="sc-drag-badge"
                data-testid="drag-coord-badge"
                style={{
                  left: dragReadout.leftPx,
                  top: dragReadout.topPx,
                  transform: 'translate(-50%, -100%)',
                }}
              >
                <span>{dragReadout.text}</span>
                {dragReadout.snapped && (
                  <span className="sc-drag-badge-snap" data-testid="drag-snapped-chip">
                    Snapped
                  </span>
                )}
              </div>
            )}

            {/* Separate Direct-Manipulation Overlay (Handles, Snap Guides, Insets) */}
            <svg
              className="sc-overlay-svg"
              style={drag ? { pointerEvents: 'all' } : undefined}
              viewBox={`0 0 ${plot.widthMm} ${plot.heightMm}`}
              onPointerMove={handleOverlayPointerMove}
              onPointerUp={commitDrag}
              onPointerCancel={cancelDrag}
            >
              {/* 1 px Teal Magnetic Snap Guides */}
              {guides.xMm !== null && (
                <line
                  className="sc-snap-guide"
                  x1={guides.xMm}
                  y1={0}
                  x2={guides.xMm}
                  y2={plot.heightMm}
                />
              )}
              {guides.yMm !== null && (
                <line
                  className="sc-snap-guide"
                  x1={0}
                  y1={guides.yMm}
                  x2={plot.widthMm}
                  y2={guides.yMm}
                />
              )}

              {/* Draggable Significance Brackets (generous hit areas, quiet Figma hover/select frames) */}
              {hitGeom.brackets.map((b) => {
                const isDragging = drag?.kind === 'bracket' && drag.id === b.id;
                const yMm = isDragging ? drag.curYMm : b.yMm;
                const xShift = isDragging ? drag.curXShiftMm : 0;
                const isSel =
                  s.selectedElement?.kind === 'bracket' && s.selectedElement.id === b.id;
                const key = `bracket:${b.id}`;
                const isHovered = !drag && hoveredKey === key;
                const rx = b.x1Mm + xShift - 1;
                const ry = yMm - 3.5;
                const rw = Math.max(8, b.x2Mm - b.x1Mm + 2);
                // Keep the visible outline above the next comparison's label.
                // The transparent drag target still spans 7 mm around the line.
                const rh = 4.8;

                return (
                  <g key={`ov-br-${b.id}`}>
                    {isDragging && (
                      <line
                        x1={b.x1Mm + xShift}
                        y1={yMm}
                        x2={b.x2Mm + xShift}
                        y2={yMm}
                        stroke="var(--fit)"
                        strokeWidth={1.25}
                        vectorEffect="non-scaling-stroke"
                        strokeDasharray="3 2"
                        pointerEvents="none"
                      />
                    )}
                    <rect
                      pointerEvents="none"
                      x={rx}
                      y={ry}
                      width={rw}
                      height={rh}
                      fill={
                        isDragging
                          ? 'rgba(15, 118, 110, 0.07)'
                          : isSel
                            ? 'rgba(29, 78, 216, 0.055)'
                            : isHovered
                              ? 'rgba(29, 78, 216, 0.03)'
                              : 'transparent'
                      }
                      stroke={
                        isDragging
                          ? 'var(--fit)'
                          : isSel
                            ? 'var(--accent)'
                            : isHovered
                              ? 'var(--accent)'
                              : 'transparent'
                      }
                      strokeOpacity={isHovered && !isSel && !isDragging ? 0.5 : 1}
                      strokeWidth={isSel || isDragging ? 1.25 : 1}
                      strokeDasharray={isDragging ? '3 2' : undefined}
                      vectorEffect="non-scaling-stroke"
                      rx={0.6}
                    />
                    <rect
                      className="sc-overlay-hit"
                      data-testid={`drag-bracket-${b.id}`}
                      x={rx}
                      y={ry}
                      width={rw}
                      height={7}
                      fill="transparent"
                      onPointerEnter={() => setHoveredKey(key)}
                      onPointerLeave={() => setHoveredKey((cur) => (cur === key ? null : cur))}
                      onPointerDown={(ev) => {
                        ev.stopPropagation();
                        try {
                          ev.currentTarget.setPointerCapture(ev.pointerId);
                        } catch {
                          /* ignore */
                        }
                        s.setSelectedElement({ kind: 'bracket', id: b.id });
                        const existing = plot.brackets.find(
                          (ov) => ov.id === b.id || ov.comparisonId === b.id,
                        );
                        startDrag({
                          kind: 'bracket',
                          id: b.id,
                          startClientX: ev.clientX,
                          startClientY: ev.clientY,
                          origYMm: existing?.yMmOffset ?? b.yMm,
                          origXShiftMm: existing?.xShiftMm ?? 0,
                          curYMm: existing?.yMmOffset ?? b.yMm,
                          curXShiftMm: existing?.xShiftMm ?? 0,
                          moved: false,
                          lockY: null,
                          lockX: null,
                        });
                      }}
                      onDoubleClick={(ev) => {
                        ev.stopPropagation();
                        s.setSelectedElement({ kind: 'bracket', id: b.id });
                        s.focusInspectorSection('brackets');
                      }}
                    />
                    {isSel && !isDragging && (
                      <SelectionCorners x={rx} y={ry} w={rw} h={rh} sizeMm={anchorDotMm} />
                    )}
                  </g>
                );
              })}

              {/* Draggable Legend */}
              {plot.legend.visible &&
                hitGeom.legend &&
                (() => {
                  const leg = hitGeom.legend;
                  const isDragging = drag?.kind === 'legend';
                  const xMm = isDragging ? drag.curXMm : leg.xMm;
                  const yMm = isDragging ? drag.curYMm : leg.yMm;
                  const isSel = s.selectedElement?.kind === 'legend';
                  const key = 'legend';
                  const isHovered = !drag && hoveredKey === key;
                  const rx = xMm - 1;
                  const ry = yMm - 1;
                  const rw = leg.widthMm + 2;
                  const rh = leg.heightMm + 2;

                  return (
                    <g>
                      <rect
                        className="sc-overlay-hit"
                        data-testid="drag-legend"
                        x={rx}
                        y={ry}
                        width={rw}
                        height={rh}
                        fill={
                          isDragging
                            ? 'rgba(15, 118, 110, 0.08)'
                            : isSel
                              ? 'rgba(29, 78, 216, 0.055)'
                              : isHovered
                                ? 'rgba(29, 78, 216, 0.03)'
                                : 'transparent'
                        }
                        stroke={
                          isDragging
                            ? 'var(--fit)'
                            : isSel
                              ? 'var(--accent)'
                              : isHovered
                                ? 'var(--accent)'
                                : 'transparent'
                        }
                        strokeOpacity={isHovered && !isSel && !isDragging ? 0.5 : 1}
                        strokeWidth={isSel || isDragging ? 1.25 : 1}
                        strokeDasharray={isDragging ? '3 2' : undefined}
                        vectorEffect="non-scaling-stroke"
                        rx={0.6}
                        onPointerEnter={() => setHoveredKey(key)}
                        onPointerLeave={() => setHoveredKey((cur) => (cur === key ? null : cur))}
                        onPointerDown={(ev) => {
                          ev.stopPropagation();
                          try {
                            ev.currentTarget.setPointerCapture(ev.pointerId);
                          } catch {
                            /* ignore */
                          }
                          s.setSelectedElement({ kind: 'legend' });
                          startDrag({
                            kind: 'legend',
                            startClientX: ev.clientX,
                            startClientY: ev.clientY,
                            origXMm: leg.xMm,
                            origYMm: leg.yMm,
                            curXMm: leg.xMm,
                            curYMm: leg.yMm,
                            moved: false,
                            lockX: null,
                            lockY: null,
                          });
                        }}
                        onDoubleClick={(ev) => {
                          ev.stopPropagation();
                          s.setSelectedElement({ kind: 'legend' });
                          s.focusInspectorSection('legend');
                        }}
                      />
                      {isSel && !isDragging && (
                        <SelectionCorners x={rx} y={ry} w={rw} h={rh} sizeMm={anchorDotMm} />
                      )}
                    </g>
                  );
                })()}

              {/* Draggable Text Annotations & Curve Callouts */}
              {plot.annotations.map((ann) => {
                const isDragging = drag?.kind === 'annotation' && drag.id === ann.id;
                const xMm = isDragging ? drag.curXMm : ann.xMm;
                const yMm = isDragging ? drag.curYMm : ann.yMm;
                const isSel =
                  s.selectedElement?.kind === 'annotation' && s.selectedElement.id === ann.id;
                const key = `annotation:${ann.id}`;
                const isHovered = !drag && hoveredKey === key;
                const rx = xMm - 2;
                const ry = yMm - 4;
                const rw = Math.max(14, ann.text.split('\n')[0].length * 1.45 + 4);
                const rh = Math.max(6, ann.text.split('\n').length * 3.5 + 3);

                return (
                  <g key={`ov-ann-${ann.id}`}>
                    <rect
                      className="sc-overlay-hit"
                      data-testid={`drag-annotation-${ann.id}`}
                      x={rx}
                      y={ry}
                      width={rw}
                      height={rh}
                      fill={
                        isDragging
                          ? 'rgba(15, 118, 110, 0.08)'
                          : isSel
                            ? 'rgba(29, 78, 216, 0.055)'
                            : isHovered
                              ? 'rgba(29, 78, 216, 0.03)'
                              : 'transparent'
                      }
                      stroke={
                        isDragging
                          ? 'var(--fit)'
                          : isSel
                            ? 'var(--accent)'
                            : isHovered
                              ? 'var(--accent)'
                              : 'transparent'
                      }
                      strokeOpacity={isHovered && !isSel && !isDragging ? 0.5 : 1}
                      strokeWidth={isSel || isDragging ? 1.25 : 1}
                      strokeDasharray={isDragging ? '3 2' : undefined}
                      vectorEffect="non-scaling-stroke"
                      rx={0.6}
                      onPointerEnter={() => setHoveredKey(key)}
                      onPointerLeave={() => setHoveredKey((cur) => (cur === key ? null : cur))}
                      onPointerDown={(ev) => {
                        ev.stopPropagation();
                        try {
                          ev.currentTarget.setPointerCapture(ev.pointerId);
                        } catch {
                          /* ignore */
                        }
                        s.setSelectedElement({ kind: 'annotation', id: ann.id });
                        startDrag({
                          kind: 'annotation',
                          id: ann.id,
                          startClientX: ev.clientX,
                          startClientY: ev.clientY,
                          origXMm: ann.xMm,
                          origYMm: ann.yMm,
                          curXMm: ann.xMm,
                          curYMm: ann.yMm,
                          moved: false,
                          lockX: null,
                          lockY: null,
                        });
                      }}
                      onDoubleClick={(ev) => {
                        ev.stopPropagation();
                        s.setSelectedElement({ kind: 'annotation', id: ann.id });
                        s.focusInspectorSection('annotations');
                      }}
                    />
                    {isSel && !isDragging && (
                      <SelectionCorners x={rx} y={ry} w={rw} h={rh} sizeMm={anchorDotMm} />
                    )}
                  </g>
                );
              })}

              {/* Draggable Reference Lines */}
              {hitGeom.refLines.map((rl) => {
                const isDragging = drag?.kind === 'refline' && drag.id === rl.id;
                const pos = isDragging ? drag.curPosMm : rl.posMm;
                const isSel =
                  s.selectedElement?.kind === 'refline' && s.selectedElement.id === rl.id;
                const key = `refline:${rl.id}`;
                const isHovered = !drag && hoveredKey === key;

                return rl.axis === 'y' ? (
                  <g key={`ov-rl-${rl.id}`}>
                    {(isSel || isDragging || isHovered) && (
                      <line
                        x1={plotBox.x}
                        y1={pos}
                        x2={plotBox.x + plotBox.width}
                        y2={pos}
                        stroke={isDragging ? 'var(--fit)' : 'var(--accent)'}
                        strokeOpacity={isHovered && !isSel && !isDragging ? 0.55 : 1}
                        strokeWidth={isSel || isDragging ? 1.5 : 1}
                        vectorEffect="non-scaling-stroke"
                        pointerEvents="none"
                      />
                    )}
                    <rect
                      className="sc-overlay-hit"
                      style={{ cursor: 'ns-resize' }}
                      x={plotBox.x}
                      y={pos - 2}
                      width={plotBox.width}
                      height={4}
                      fill="transparent"
                      onPointerEnter={() => setHoveredKey(key)}
                      onPointerLeave={() => setHoveredKey((cur) => (cur === key ? null : cur))}
                      onPointerDown={(ev) => {
                        ev.stopPropagation();
                        try {
                          ev.currentTarget.setPointerCapture(ev.pointerId);
                        } catch {
                          /* ignore */
                        }
                        s.setSelectedElement({ kind: 'refline', id: rl.id });
                        startDrag({
                          kind: 'refline',
                          id: rl.id,
                          axis: 'y',
                          startClientX: ev.clientX,
                          startClientY: ev.clientY,
                          origPosMm: rl.posMm,
                          curPosMm: rl.posMm,
                          moved: false,
                        });
                      }}
                      onDoubleClick={(ev) => {
                        ev.stopPropagation();
                        s.setSelectedElement({ kind: 'refline', id: rl.id });
                        s.focusInspectorSection('annotations');
                      }}
                    />
                  </g>
                ) : (
                  <g key={`ov-rl-${rl.id}`}>
                    {(isSel || isDragging || isHovered) && (
                      <line
                        x1={pos}
                        y1={plotBox.y}
                        x2={pos}
                        y2={plotBox.y + plotBox.height}
                        stroke={isDragging ? 'var(--fit)' : 'var(--accent)'}
                        strokeOpacity={isHovered && !isSel && !isDragging ? 0.55 : 1}
                        strokeWidth={isSel || isDragging ? 1.5 : 1}
                        vectorEffect="non-scaling-stroke"
                        pointerEvents="none"
                      />
                    )}
                    <rect
                      className="sc-overlay-hit"
                      style={{ cursor: 'ew-resize' }}
                      x={pos - 2}
                      y={plotBox.y}
                      width={4}
                      height={plotBox.height}
                      fill="transparent"
                      onPointerEnter={() => setHoveredKey(key)}
                      onPointerLeave={() => setHoveredKey((cur) => (cur === key ? null : cur))}
                      onPointerDown={(ev) => {
                        ev.stopPropagation();
                        try {
                          ev.currentTarget.setPointerCapture(ev.pointerId);
                        } catch {
                          /* ignore */
                        }
                        s.setSelectedElement({ kind: 'refline', id: rl.id });
                        startDrag({
                          kind: 'refline',
                          id: rl.id,
                          axis: 'x',
                          startClientX: ev.clientX,
                          startClientY: ev.clientY,
                          origPosMm: rl.posMm,
                          curPosMm: rl.posMm,
                          moved: false,
                        });
                      }}
                      onDoubleClick={(ev) => {
                        ev.stopPropagation();
                        s.setSelectedElement({ kind: 'refline', id: rl.id });
                        s.focusInspectorSection('annotations');
                      }}
                    />
                  </g>
                );
              })}

              {/* Draggable & Resizable Inset Zoom Lenses */}
              {plot.insets.map((ins) => {
                const isDragging = drag?.kind === 'inset' && drag.id === ins.id;
                const box = isDragging ? drag.curBox : ins.boxMm;
                const isSel =
                  s.selectedElement?.kind === 'inset' && s.selectedElement.id === ins.id;
                const key = `inset:${ins.id}`;
                const isHovered = !drag && hoveredKey === key;

                return (
                  <g key={`ov-ins-${ins.id}`}>
                    {ins.showConnectors && (
                      <line
                        x1={plotBox.x + plotBox.width * 0.45}
                        y1={plotBox.y + plotBox.height * 0.5}
                        x2={box.x}
                        y2={box.y + box.height}
                        stroke="#0f766e"
                        strokeWidth={0.25}
                        strokeDasharray="1 1"
                      />
                    )}
                    <rect
                      className="sc-overlay-hit"
                      x={box.x}
                      y={box.y}
                      width={box.width}
                      height={box.height}
                      fill="rgba(255, 255, 255, 0.94)"
                      stroke={
                        isDragging
                          ? 'var(--fit)'
                          : isSel || isHovered
                            ? 'var(--accent)'
                            : '#111114'
                      }
                      strokeWidth={isSel || isDragging ? 0.45 : 0.25}
                      onPointerEnter={() => setHoveredKey(key)}
                      onPointerLeave={() => setHoveredKey((cur) => (cur === key ? null : cur))}
                      onPointerDown={(ev) => {
                        ev.stopPropagation();
                        try {
                          ev.currentTarget.setPointerCapture(ev.pointerId);
                        } catch {
                          /* ignore */
                        }
                        s.setSelectedElement({ kind: 'inset', id: ins.id });
                        startDrag({
                          kind: 'inset',
                          id: ins.id,
                          mode: 'move',
                          startClientX: ev.clientX,
                          startClientY: ev.clientY,
                          origBox: ins.boxMm,
                          curBox: ins.boxMm,
                          moved: false,
                        });
                      }}
                    />
                    <text
                      x={box.x + 1.5}
                      y={box.y + 3.2}
                      fontSize={2.1}
                      fontFamily="Arial, Helvetica, sans-serif"
                      fill="#111114"
                      pointerEvents="none"
                    >
                      Zoom [{ins.xRange[0]}..{ins.xRange[1]}]
                    </text>
                    {/* Bottom-right resize handle */}
                    <rect
                      className="sc-overlay-hit"
                      style={{ cursor: 'nwse-resize' }}
                      x={box.x + box.width - 1.8}
                      y={box.y + box.height - 1.8}
                      width={2.6}
                      height={2.6}
                      fill="var(--accent)"
                      onPointerDown={(ev) => {
                        ev.stopPropagation();
                        try {
                          ev.currentTarget.setPointerCapture(ev.pointerId);
                        } catch {
                          /* ignore */
                        }
                        s.setSelectedElement({ kind: 'inset', id: ins.id });
                        startDrag({
                          kind: 'inset',
                          id: ins.id,
                          mode: 'resize',
                          startClientX: ev.clientX,
                          startClientY: ev.clientY,
                          origBox: ins.boxMm,
                          curBox: ins.boxMm,
                          moved: false,
                        });
                      }}
                    />
                  </g>
                );
              })}
            </svg>
          </div>
        )}
      </div>

      {/* Quiet, Dismissible Bottom-Left Micro-Hint Pill */}
      {scene && !hintDismissed && !compactSplit && (
        <div
          className="sc-helper-tip"
          data-testid="canvas-micro-hint"
          style={{
            position: 'absolute',
            left: 14,
            bottom: 58,
            zIndex: 20,
            paddingRight: 5,
          }}
        >
          <span>Drag brackets or legends · Double-click any element to edit</span>
          <button
            type="button"
            className="sc-float-btn"
            aria-label="Dismiss canvas hint"
            data-testid="canvas-hint-dismiss"
            onClick={() => setHintDismissed(true)}
            style={{
              width: 18,
              height: 18,
              padding: 0,
            }}
          >
            <Icon name="close" size={11} />
          </button>
        </div>
      )}

      {/* Sleek Frosted-Glass Floating Bottom Pill Bar (Figma / Miro style) */}
      {scene && (
        <div
          className="sc-float-bar"
          role="toolbar"
          aria-label="Plot canvas tools"
          data-testid="canvas-float-bar"
        >
          {/* Quick Representation Pills for Column / Grouped / Nested plots */}
          {isColumnLike && !compactSplit && (
            <>
              <div className="sc-float-bar-group" role="group" aria-label="Quick plot style">
                {QUICK_REPS.map((r) => {
                  const active = plot.representation === r.id;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      className={`sc-float-btn ${active ? 'active' : ''}`}
                      data-testid={`canvas-rep-${r.id}`}
                      title={r.tip}
                      aria-pressed={active}
                      style={{ padding: '0 var(--plot-button-pad, 7px)' }}
                      onClick={() => switchRepresentation(r.id, r.label)}
                    >
                      {r.label}
                    </button>
                  );
                })}
              </div>
              <span className="sc-float-bar-sep" aria-hidden="true" />
            </>
          )}

          {/* Quick Add Pills */}
          <div className="sc-float-bar-group" role="group" aria-label="Quick add elements">
            <button
              type="button"
              className="sc-float-btn"
              data-testid="canvas-add-bracket"
              title="Add a draggable p-value significance bracket between groups"
              style={{ padding: '0 var(--plot-button-pad, 7px)' }}
              onClick={addSignificanceBracket}
            >
              + Bracket
            </button>
            <button
              type="button"
              className="sc-float-btn"
              data-testid="canvas-add-note"
              title="Add a draggable text annotation onto the figure paper"
              style={{ padding: '0 var(--plot-button-pad, 7px)' }}
              onClick={addTextAnnotation}
            >
              + Note
            </button>
            {!isColumnLike && (
              <button
                type="button"
                className="sc-float-btn"
                data-testid="canvas-add-callout"
                title="Insert live IC50, EC50, or R² curve-fit parameter callout"
                style={{ padding: '0 var(--plot-button-pad, 7px)' }}
                onClick={addCurveCallout}
              >
                + Callout
              </button>
            )}
            {!compactSplit && (
              <button
                type="button"
                className="sc-float-btn"
                data-testid="canvas-add-refline"
                title="Add a draggable horizontal threshold or reference line"
                style={{ padding: '0 var(--plot-button-pad, 7px)' }}
                onClick={addReferenceLine}
              >
                + Ref Line
              </button>
            )}
          </div>

          <span className="sc-float-bar-sep" aria-hidden="true" />

          {/* Style Copy / Apply (1-click icon action, ultra-compact in Split View) */}
          <div className="sc-float-bar-group" role="group" aria-label="Style Copy">
            <button
              type="button"
              className={`sc-float-btn ${s.copiedPlotStyle ? 'active sc-magic-active' : ''}`}
              data-testid="canvas-magic-style"
              aria-label={
                s.copiedPlotStyle
                  ? 'Style Copy: Apply copied style to this graph'
                  : 'Style Copy: Copy current graph style'
              }
              aria-pressed={Boolean(s.copiedPlotStyle)}
              title={
                s.copiedPlotStyle
                  ? 'Style Copy: Apply copied style here (Shift+click to copy instead)'
                  : 'Style Copy: Copy this graph style to reuse on other plots'
              }
              style={{ width: 26, padding: 0 }}
              onClick={(e) => {
                if (s.copiedPlotStyle && !e.shiftKey) {
                  s.applyCopiedPlotStyle(plot.id);
                } else {
                  s.copyPlotStyle(plot.id);
                }
              }}
            >
              <Icon name="wand" size={13} />
            </button>
          </div>

          <span className="sc-float-bar-sep" aria-hidden="true" />

          {/* Smooth Zoom Controls */}
          <div className="sc-float-bar-group" role="group" aria-label="Zoom controls">
            <button
              type="button"
              className="sc-float-btn"
              title="Zoom out (⌘/Ctrl + Scroll)"
              aria-label="Zoom out"
              data-testid="canvas-zoom-out"
              style={{ width: 26, padding: 0 }}
              onClick={() => setZoomImmediate((z) => Math.max(0.4, Math.round((z - 0.15) * 20) / 20))}
            >
              <Icon name="zoom-out" size={13} />
            </button>
            <button
              type="button"
              className="sc-float-btn sc-mono"
              title="Reset zoom to 100%"
              aria-label="Reset zoom to 100%"
              data-testid="canvas-zoom-reset"
              style={{
                minWidth: 42,
                padding: '0 5px',
                color: 'var(--mute)',
              }}
              onClick={() => {
                setZoomImmediate(1);
                resetPan();
              }}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              className="sc-float-btn"
              title="Zoom in (⌘/Ctrl + Scroll)"
              aria-label="Zoom in"
              data-testid="canvas-zoom-in"
              style={{ width: 26, padding: 0 }}
              onClick={() => setZoomImmediate((z) => Math.min(3.5, Math.round((z + 0.15) * 20) / 20))}
            >
              <Icon name="zoom-in" size={13} />
            </button>
            <button
              type="button"
              className="sc-float-btn"
              title="Fit physical sheet to viewport"
              aria-label="Fit physical sheet to viewport"
              data-testid="canvas-zoom-fit"
              style={{ padding: '0 var(--plot-button-pad, 7px)' }}
              onClick={fitToStage}
            >
              <Icon name="maximize" size={11} />
              <span>Fit</span>
            </button>
          </div>
        </div>
      )}

      {canvasContextMenu && (
        <div
          className="sc-context-menu"
          role="menu"
          aria-label="Canvas touch actions"
          data-testid="plot-touch-context-menu"
          style={{ left: canvasContextMenu.x, top: canvasContextMenu.y, minWidth: 196, zIndex: 92 }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="sc-popover-label">{plot.name}</div>
          <button
            type="button"
            role="menuitem"
            className="sc-context-item"
            onClick={() => {
              fitToStage();
              setCanvasContextMenu(null);
            }}
          >
            <span>Fit to Screen</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="sc-context-item"
            onClick={() => {
              resetPan();
              setCanvasContextMenu(null);
            }}
          >
            <span>Reset Pan</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="sc-context-item"
            onClick={() => {
              s.setOpenDrawer('inspector');
              setCanvasContextMenu(null);
            }}
          >
            <span>Style in Inspector</span>
          </button>
          <div className="sc-popover-sep" />
          {s.isOsiMobile && (
            <button
              type="button"
              role="menuitem"
              className="sc-context-item"
              onClick={() => {
                setCanvasContextMenu(null);
                void s.sendFigureToFigSmith();
              }}
            >
              <span>Send Figure to FigSmith</span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="sc-context-item"
            onClick={() => {
              setCanvasContextMenu(null);
              if (scene) {
                downloadSceneExport(scene, plot.name, 'svg', {
                  workspace: s.workspace,
                  snapshot: s.snapshot,
                  snapshotFresh: s.snapshotFresh,
                });
              }
            }}
          >
            <span>Export SVG</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="sc-context-item"
            onClick={() => {
              setCanvasContextMenu(null);
              if (scene) {
                downloadSceneExport(scene, plot.name, 'pdf', {
                  workspace: s.workspace,
                  snapshot: s.snapshot,
                  snapshotFresh: s.snapshotFresh,
                });
              }
            }}
          >
            <span>Export Vector PDF</span>
          </button>
        </div>
      )}
    </div>
  );
}
