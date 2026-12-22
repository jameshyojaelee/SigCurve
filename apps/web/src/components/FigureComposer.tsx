import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type WheelEvent,
} from 'react';
import {
  computePanelGrid,
  renderSceneToSvg,
  type CvdSimulationMode,
  type JournalPresetId,
  type LayoutPanel,
  type LayoutSpec,
  type PanelLabelStyle,
  type SceneDocument,
} from '@sigcurve/stat-core';
import {
  exportReproducibleCodeBundle,
  exportSceneToSvg,
  JOURNAL_PRESETS,
} from '@sigcurve/stat-data';
import { triggerOsiHaptic } from '../store/desktopBridge';
import {
  clampMm,
  DRAG_THRESHOLD_PX,
  resolveMagneticSnap,
  type SnapTarget,
} from '../store/geometry';
import { attachCanvasGestures } from '../store/mobileGestures';
import {
  buildFigureProvenanceMetadata,
  downloadSceneExport,
  triggerFileDownload,
  type SceneExportFormat,
} from '../store/importers';
import { buildResolvedLayoutScene, buildResolvedPlotScene } from '../store/plotScene';
import { applyPlotStylePatch, extractPlotStyle, useStudio } from '../store/workspaceStore';
import { Icon } from './UI';

const BASE_PX_PER_MM = 3.7795275591;
const PUB_MARGIN_MM = 4;
const PUB_GUTTER_MM = 4;

interface PanelDragState {
  panelId: string;
  mode: 'move' | 'resize';
  startClientX: number;
  startClientY: number;
  orig: { xMm: number; yMm: number; widthMm: number; heightMm: number };
  cur: { xMm: number; yMm: number; widthMm: number; heightMm: number };
  moved: boolean;
  lockX: number | null;
  lockY: number | null;
}

const PRIMARY_PRESET_PILLS: Array<{ id: JournalPresetId; label: string; mm: number }> = [
  { id: 'nature-1col', label: 'Nature 1-col', mm: 89 },
  { id: 'nature-2col', label: 'Nature 2-col', mm: 183 },
  { id: 'cell-2col', label: 'Cell 2-col', mm: 174 },
  { id: 'science-2col', label: 'Science', mm: 184 },
];

const ALL_PRESET_OPTIONS: Array<{ id: JournalPresetId; short: string }> = [
  { id: 'nature-1col', short: 'Nature 89mm' },
  { id: 'nature-1.5col', short: 'Nature 120mm (1.5-col)' },
  { id: 'nature-2col', short: 'Nature 183mm' },
  { id: 'cell-1col', short: 'Cell 85mm' },
  { id: 'cell-2col', short: 'Cell 174mm' },
  { id: 'science-1col', short: 'Science 57mm' },
  { id: 'science-2col', short: 'Science 184mm' },
  { id: 'pnas-1col', short: 'PNAS 87mm' },
  { id: 'pnas-2col', short: 'PNAS 178mm' },
  { id: 'elife-1col', short: 'eLife 90mm' },
  { id: 'elife-2col', short: 'eLife 180mm' },
  { id: 'presentation-16x9', short: 'Slide 16:9 (160mm)' },
  { id: 'custom', short: 'Custom mm' },
];

const LABEL_OPTIONS: Array<{ id: PanelLabelStyle; label: string; aria: string }> = [
  { id: 'lowercase-bold', label: 'a, b, c', aria: 'Lowercase bold panel labels (a, b, c)' },
  { id: 'uppercase-bold', label: 'A, B, C', aria: 'Uppercase bold panel labels (A, B, C)' },
  { id: 'none', label: 'Off', aria: 'Hide panel labels' },
];

const CVD_OPTIONS: Array<{ id: CvdSimulationMode; label: string; title: string }> = [
  { id: 'none', label: 'Normal', title: 'Normal trichromatic vision' },
  { id: 'deuteranopia', label: 'Deutan', title: 'Simulate Deuteranopia (red-green, green-blind)' },
  { id: 'protanopia', label: 'Protan', title: 'Simulate Protanopia (red-green, red-blind)' },
  { id: 'tritanopia', label: 'Tritan', title: 'Simulate Tritanopia (blue-yellow)' },
];

function formatMm(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function formatPanelTag(index: number, style: PanelLabelStyle): string {
  if (style === 'none') return String(index + 1);
  const ch = String.fromCharCode(65 + (index % 26));
  const suffix = index >= 26 ? String(Math.floor(index / 26)) : '';
  const raw = ch + suffix;
  return style === 'lowercase-bold' || style === 'lowercase-regular'
    ? raw.toLowerCase()
    : raw.toUpperCase();
}

function GridGlyph({ kind }: { kind: '1x2' | '2x1' | '2x2' | 'fit' }) {
  const common = {
    width: 12,
    height: 12,
    viewBox: '0 0 12 12',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.25,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    style: { flexShrink: 0 },
  };
  switch (kind) {
    case '1x2':
      return (
        <svg {...common}>
          <rect x="1.5" y="1.5" width="9" height="3.8" rx="0.8" />
          <rect x="1.5" y="6.7" width="9" height="3.8" rx="0.8" />
        </svg>
      );
    case '2x1':
      return (
        <svg {...common}>
          <rect x="1.5" y="1.5" width="3.8" height="9" rx="0.8" />
          <rect x="6.7" y="1.5" width="3.8" height="9" rx="0.8" />
        </svg>
      );
    case '2x2':
      return (
        <svg {...common}>
          <rect x="1.5" y="1.5" width="3.8" height="3.8" rx="0.8" />
          <rect x="6.7" y="1.5" width="3.8" height="3.8" rx="0.8" />
          <rect x="1.5" y="6.7" width="3.8" height="3.8" rx="0.8" />
          <rect x="6.7" y="6.7" width="3.8" height="3.8" rx="0.8" />
        </svg>
      );
    case 'fit':
      return (
        <svg {...common}>
          <path d="M1.5 4.2V2a.5.5 0 0 1 .5-.5h2.2M7.8 1.5H10a.5.5 0 0 1 .5.5v2.2M10.5 7.8V10a.5.5 0 0 1-.5.5H7.8M4.2 10.5H2a.5.5 0 0 1-.5-.5V7.8" />
          <rect x="4" y="4" width="4" height="4" rx="0.6" />
        </svg>
      );
  }
}

export function FigureComposer({ layout }: { layout: LayoutSpec }) {
  const s = useStudio();
  const [zoom, setZoom] = useState(1.0);
  // Phones fit the artboard below the desktop floor, so zooming out must reach just as far.
  const minZoom = s.isOsiMobile ? 0.2 : 0.45;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const fittedZoomRef = useRef<number | null>(null);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [showGrid, setShowGrid] = useState(true);
  const [drag, setDrag] = useState<PanelDragState | null>(null);
  const [hoveredPanelId, setHoveredPanelId] = useState<string | null>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [panelContextMenu, setPanelContextMenu] = useState<{
    panelId: string;
    plotId: string;
    x: number;
    y: number;
  } | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const addMenuRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<PanelDragState | null>(null);
  const lastSnapHapticRef = useRef<{ x: number | null; y: number | null }>({ x: null, y: null });
  const panelLongPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const panelLongPressOriginRef = useRef<{ x: number; y: number } | null>(null);

  const clearPanelLongPress = useCallback(() => {
    if (panelLongPressTimerRef.current !== null) {
      clearTimeout(panelLongPressTimerRef.current);
      panelLongPressTimerRef.current = null;
    }
    panelLongPressOriginRef.current = null;
  }, []);
  const [guides, setGuides] = useState<{ xMm: number | null; yMm: number | null }>({
    xMm: null,
    yMm: null,
  });
  const guidesRef = useRef<{ xMm: number | null; yMm: number | null }>({ xMm: null, yMm: null });
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      clearPanelLongPress();
    };
  }, [clearPanelLongPress]);

  // 2-finger pinch-zoom & pan on the Figure Composer stage
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    return attachCanvasGestures(stage, {
      onPinchZoom: ({ scaleDelta, panDeltaX, panDeltaY }) => {
        clearPanelLongPress();
        setZoom((prev) => Math.max(minZoom, Math.min(2.2, Math.round(prev * scaleDelta * 100) / 100)));
        const nextPan = {
          x: panRef.current.x + panDeltaX,
          y: panRef.current.y + panDeltaY,
        };
        panRef.current = nextPan;
        setPan(nextPan);
      },
    });
  }, [clearPanelLongPress, minZoom]);

  useEffect(() => {
    if (!panelContextMenu) return;
    const onClose = () => setPanelContextMenu(null);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setPanelContextMenu(null);
    };
    window.addEventListener('pointerdown', onClose);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onClose);
      window.removeEventListener('keydown', onKey);
    };
  }, [panelContextMenu]);

  // Dismiss popovers on outside click or Escape
  useEffect(() => {
    if (!addMenuOpen && !exportMenuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (addMenuOpen && addMenuRef.current && target && !addMenuRef.current.contains(target)) {
        setAddMenuOpen(false);
      }
      if (exportMenuOpen && exportMenuRef.current && target && !exportMenuRef.current.contains(target)) {
        setExportMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setAddMenuOpen(false);
        setExportMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [addMenuOpen, exportMenuOpen]);

  const startPanelDrag = (session: PanelDragState) => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    dragRef.current = session;
    guidesRef.current = { xMm: null, yMm: null };
    setDrag(session);
    setGuides({ xMm: null, yMm: null });
  };

  const cancelPanelDrag = () => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    dragRef.current = null;
    guidesRef.current = { xMm: null, yMm: null };
    setDrag(null);
    setGuides({ xMm: null, yMm: null });
  };

  const pxPerMm = BASE_PX_PER_MM * zoom;
  const boardW = Math.round(layout.widthMm * pxPerMm);
  const boardH = Math.round(layout.heightMm * pxPerMm);
  // Phones fit the artboard below the desktop minimum zoom, where 10 mm labels would collide.
  const rulerLabelMm = s.isOsiMobile ? ([10, 20].find((mm) => mm * pxPerMm >= 22) ?? 50) : 10;

  const fitZoomToStage = useCallback(() => {
    panRef.current = { x: 0, y: 0 };
    setPan({ x: 0, y: 0 });
    const el = stageRef.current;
    if (!el) {
      setZoom(1.0);
      return;
    }
    let availW = Math.max(240, el.clientWidth - 72);
    let availH = Math.max(200, el.clientHeight - 116);
    if (s.isOsiMobile) {
      // Mobile stage padding varies by breakpoint: measure it, then leave room for the 20px rulers.
      const cs = window.getComputedStyle(el);
      availW = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 22;
      availH = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - 22;
    }
    const fitW = availW / (layout.widthMm * BASE_PX_PER_MM);
    const fitH = availH / (layout.heightMm * BASE_PX_PER_MM);
    const next = s.isOsiMobile
      ? Math.max(minZoom, Math.min(2.0, Math.floor(Math.min(fitW, fitH) * 100) / 100))
      : Math.max(minZoom, Math.min(2.0, Math.floor(Math.min(fitW, fitH) * 20) / 20));
    fittedZoomRef.current = next;
    setZoom(next);
  }, [layout.widthMm, layout.heightMm, minZoom, s.isOsiMobile]);

  // iPhone/iPad: open with the whole artboard visible, and refit on rotation until the user zooms.
  useEffect(() => {
    const el = stageRef.current;
    if (!s.isOsiMobile || !el) return;
    fitZoomToStage();
    const observer = new ResizeObserver(() => {
      if (zoomRef.current === fittedZoomRef.current) fitZoomToStage();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [s.isOsiMobile, fitZoomToStage]);

  const handleStageWheel = (ev: WheelEvent<HTMLDivElement>) => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    const step = ev.deltaY < 0 ? 0.1 : -0.1;
    setZoom((z) => Math.max(minZoom, Math.min(2.2, Math.round((z + step) * 20) / 20)));
  };

  // Build live panel SceneDocuments (honoring non-destructive CVD simulation preview and auto-linked analyses!)
  const buildLayoutSceneWithCvd = useCallback(
    (targetLayout: LayoutSpec, allowCvdPreview: boolean): SceneDocument =>
      buildResolvedLayoutScene(targetLayout, s.workspace, s.snapshot, s.resolvedTables, {
        mode: allowCvdPreview ? 'preview' : 'export',
        cvdPreview: allowCvdPreview ? s.cvdPreview : 'none',
      }),
    [s.workspace, s.resolvedTables, s.snapshot, s.cvdPreview],
  );

  const layoutScene = useMemo<SceneDocument>(() => {
    const activeLayout: LayoutSpec = drag
      ? {
          ...layout,
          panels: layout.panels.map((p) => (p.id === drag.panelId ? { ...p, ...drag.cur } : p)),
        }
      : layout;
    return buildLayoutSceneWithCvd(activeLayout, true);
  }, [layout, drag, buildLayoutSceneWithCvd]);

  // Export scene ALWAYS builds with cvdSimulation: 'none' (never leaks CVD preview colors!)
  const buildExportLayoutScene = useCallback(
    (): SceneDocument => buildLayoutSceneWithCvd(layout, false),
    [layout, buildLayoutSceneWithCvd],
  );

  const svgMarkup = useMemo(
    () =>
      renderSceneToSvg(layoutScene, {
        xmlDeclaration: false,
        pretty: false,
        svgClassName: 'sc-scene-svg',
      }),
    [layoutScene],
  );

  // Lazy visual thumbnails for "+ Add Panel" popover
  const plotThumbnails = useMemo(() => {
    if (!addMenuOpen) return new Map<string, string>();
    const map = new Map<string, string>();
    for (const plotSpec of s.workspace.plots) {
      try {
        const scene = buildResolvedPlotScene(
          plotSpec,
          s.workspace,
          s.snapshot,
          s.resolvedTables,
          { widthMm: 86, heightMm: 60, mode: 'export' },
        );
        if (!scene) continue;
        map.set(
          plotSpec.id,
          renderSceneToSvg(scene, {
            xmlDeclaration: false,
            pretty: false,
            svgClassName: 'sc-scene-svg',
            clipIdPrefix: `thumb-${plotSpec.id}-`,
          }),
        );
      } catch {
        // Fallback rendered as icon placeholder
      }
    }
    return map;
  }, [addMenuOpen, s.workspace, s.resolvedTables, s.snapshot]);

  const applyJournalPreset = (presetId: JournalPresetId) => {
    const preset = JOURNAL_PRESETS[presetId];
    if (!preset) return;
    const summary = `Applied ${preset.label} preset (${preset.widthMm} mm)`;
    s.updateLayout(
      layout.id,
      (l) => ({
        ...l,
        journalPreset: presetId,
        widthMm: preset.widthMm,
        heightMm: Math.max(l.heightMm, Math.min(preset.defaultHeightMm, 125)),
        panelLabelStyle: preset.panelLabelStyle,
        panelLabelFontSizePt: preset.panelLabelSizePt,
      }),
      summary,
    );
    s.notify(summary);
  };

  const autoArrangeGrid = (cols: number, rows: number, label?: string) => {
    const neededRows = Math.max(rows, Math.ceil(Math.max(1, layout.panels.length) / cols));
    const cells = computePanelGrid(layout.widthMm, layout.heightMm, cols, neededRows, {
      marginMm: PUB_MARGIN_MM,
      gapMm: PUB_GUTTER_MM,
    });
    const toastMsg =
      label ?? `Arranged panels in ${cols}×${neededRows} grid (${PUB_GUTTER_MM} mm gutter)`;
    s.updateLayout(
      layout.id,
      (l) => ({
        ...l,
        panels: l.panels.map((p, i) => {
          const c = cells[i % cells.length];
          return {
            ...p,
            xMm: Math.round(c.xMm * 10) / 10,
            yMm: Math.round(c.yMm * 10) / 10,
            widthMm: Math.round(c.widthMm * 10) / 10,
            heightMm: Math.round(c.heightMm * 10) / 10,
          };
        }),
      }),
      toastMsg,
    );
    s.notify(toastMsg);
  };

  const autoFitPanels = () => {
    const count = Math.max(1, layout.panels.length);
    const aspect = layout.widthMm / Math.max(1, layout.heightMm);
    let cols = 1;
    let rows = 1;
    if (count === 1) {
      cols = 1;
      rows = 1;
    } else if (count === 2) {
      if (aspect >= 1.1) {
        cols = 2;
        rows = 1;
      } else {
        cols = 1;
        rows = 2;
      }
    } else if (count === 3) {
      if (layout.widthMm >= 165) {
        cols = 3;
        rows = 1;
      } else {
        cols = 2;
        rows = 2;
      }
    } else if (count === 4) {
      cols = 2;
      rows = 2;
    } else {
      cols = Math.min(3, Math.max(2, Math.round(Math.sqrt(count * aspect))));
      rows = Math.ceil(count / cols);
    }
    autoArrangeGrid(
      cols,
      rows,
      `Auto-fitted ${count} ${count === 1 ? 'panel' : 'panels'} into ${cols}×${rows} grid (${PUB_GUTTER_MM} mm gutter)`,
    );
  };

  const addLinkedPanel = (plotId: string) => {
    const idx = layout.panels.length;
    const plotName = s.workspace.plots.find((pl) => pl.id === plotId)?.name ?? plotId;
    const defaultW = Math.min(
      86,
      Math.max(36, (layout.widthMm - 2 * PUB_MARGIN_MM - PUB_GUTTER_MM) / 2),
    );
    const defaultH = Math.min(64, Math.max(32, layout.heightMm - 2 * PUB_MARGIN_MM));
    const panel: LayoutPanel = {
      id: `panel-${Date.now().toString(36)}`,
      plotId,
      xMm:
        Math.round(
          Math.min(
            layout.widthMm - defaultW - PUB_MARGIN_MM,
            PUB_MARGIN_MM + (idx % 2) * (defaultW + PUB_GUTTER_MM),
          ) * 10,
        ) / 10,
      yMm:
        Math.round(
          Math.min(
            layout.heightMm - defaultH - PUB_MARGIN_MM,
            PUB_MARGIN_MM + Math.floor(idx / 2) * (defaultH + PUB_GUTTER_MM),
          ) * 10,
        ) / 10,
      widthMm: Math.round(defaultW * 10) / 10,
      heightMm: Math.round(defaultH * 10) / 10,
    };
    s.updateLayout(
      layout.id,
      (l) => ({ ...l, panels: [...l.panels, panel] }),
      `Added panel "${plotName}" to figure`,
    );
    s.notify(`Added panel "${plotName}"`);
    s.setSelectedElement({ kind: 'panel', id: panel.id });
    setAddMenuOpen(false);
  };

  const removePanel = (panelId: string) => {
    s.updateLayout(
      layout.id,
      (l) => ({ ...l, panels: l.panels.filter((p) => p.id !== panelId) }),
      'Removed panel from figure',
    );
    s.notify('Removed panel from figure');
    if (s.selectedElement?.kind === 'panel' && s.selectedElement.id === panelId) {
      s.setSelectedElement(null);
    }
  };

  const handleSyncAllPanelStyles = () => {
    if (s.copiedPlotStyle) {
      s.applyCopiedPlotStyle('all');
      setExportMenuOpen(false);
      return;
    }
    const sourcePlotId = layout.panels[0]?.plotId ?? s.workspace.plots[0]?.id;
    const sourcePlot = s.workspace.plots.find((pl) => pl.id === sourcePlotId);
    if (!sourcePlot) {
      s.notify('Add at least one graph panel to sync styles');
      setExportMenuOpen(false);
      return;
    }
    const templateStyle = extractPlotStyle(sourcePlot);
    const panelPlotIds = new Set(layout.panels.map((p) => p.plotId));
    const targetIds = panelPlotIds.size > 0 ? panelPlotIds : new Set(s.workspace.plots.map((p) => p.id));
    s.copyPlotStyle(sourcePlot.id);
    s.commitWorkspace(
      (prev) => ({
        ...prev,
        plots: prev.plots.map((pl) =>
          targetIds.has(pl.id) && pl.id !== sourcePlot.id
            ? applyPlotStylePatch(pl, templateStyle)
            : pl,
        ),
      }),
      {
        action: 'plot:magic_sync_layout',
        targetId: layout.id,
        summary: `Synced all figure panel styles from "${sourcePlot.name}"`,
      },
    );
    s.notify(`Synced all panel styles from "${sourcePlot.name}"`);
    setExportMenuOpen(false);
  };

  const handleComposerExport = (fmt: SceneExportFormat, toastLabel: string) => {
    downloadSceneExport(buildExportLayoutScene(), layout.name, fmt, {
      workspace: s.workspace,
      snapshot: s.snapshot,
      snapshotFresh: s.snapshotFresh,
    });
    s.notify(toastLabel);
    setExportMenuOpen(false);
  };

  const handleDownloadReproBundle = () => {
    try {
      const provenanceMetadata = buildFigureProvenanceMetadata(
        s.workspace,
        s.snapshotFresh ? s.snapshot : undefined,
        layout.name || s.workspace.name,
      );
      const figureSvg = exportSceneToSvg(buildExportLayoutScene(), {
        includeGeneratorComment: true,
        provenanceMetadata,
      });
      const bundle = exportReproducibleCodeBundle(s.workspace, {
        layoutId: layout.id,
        title: layout.name || s.workspace.name,
        figureSvg,
      });
      triggerFileDownload(bundle.filename, bundle.bytes, bundle.mimeType);
      s.notify(`Downloaded ${bundle.filename} (${bundle.summary.fileCount} files)`);
    } catch (err) {
      s.notify(`Bundle export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    setExportMenuOpen(false);
  };

  const handlePointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const curDrag = dragRef.current;
    if (!curDrag) return;
    const dxPx = e.clientX - curDrag.startClientX;
    const dyPx = e.clientY - curDrag.startClientY;
    const moved = curDrag.moved || Math.hypot(dxPx, dyPx) >= DRAG_THRESHOLD_PX;
    if (!moved) return;
    clearPanelLongPress();

    const dxMm = dxPx / pxPerMm;
    const dyMm = dyPx / pxPerMm;
    const bypass = e.altKey;

    const others = layout.panels.filter((p) => p.id !== curDrag.panelId);
    const centerXTarget = (layout.widthMm - curDrag.orig.widthMm) / 2;
    const centerYTarget = (layout.heightMm - curDrag.orig.heightMm) / 2;
    const xTargets: SnapTarget[] = [
      { valueMm: layout.marginMm.left, kind: 'edge', label: 'left' },
      { valueMm: layout.widthMm - layout.marginMm.right - curDrag.orig.widthMm, kind: 'edge', label: 'right' },
      { valueMm: centerXTarget, kind: 'edge', label: 'center' },
      ...others.flatMap((o) => [
        { valueMm: o.xMm, kind: 'anchor' as const, label: 'left' },
        { valueMm: o.xMm + o.widthMm - curDrag.orig.widthMm, kind: 'anchor' as const, label: 'right' },
        { valueMm: o.xMm + o.widthMm + PUB_GUTTER_MM, kind: 'anchor' as const, label: 'left' },
        { valueMm: o.xMm - curDrag.orig.widthMm - PUB_GUTTER_MM, kind: 'anchor' as const, label: 'right' },
      ]),
    ];
    const yTargets: SnapTarget[] = [
      { valueMm: layout.marginMm.top, kind: 'edge', label: 'top' },
      { valueMm: layout.heightMm - layout.marginMm.bottom - curDrag.orig.heightMm, kind: 'edge', label: 'bottom' },
      { valueMm: centerYTarget, kind: 'edge', label: 'center' },
      ...others.flatMap((o) => [
        { valueMm: o.yMm, kind: 'anchor' as const, label: 'top' },
        { valueMm: o.yMm + o.heightMm - curDrag.orig.heightMm, kind: 'anchor' as const, label: 'bottom' },
        { valueMm: o.yMm + o.heightMm + PUB_GUTTER_MM, kind: 'anchor' as const, label: 'top' },
        { valueMm: o.yMm - curDrag.orig.heightMm - PUB_GUTTER_MM, kind: 'anchor' as const, label: 'bottom' },
      ]),
    ];

    let nextDrag: PanelDragState;
    let nextGuides: { xMm: number | null; yMm: number | null };

    if (curDrag.mode === 'move') {
      const snapX = resolveMagneticSnap(curDrag.orig.xMm + dxMm, xTargets, pxPerMm, {
        bypass,
        previousLockMm: curDrag.lockX,
        gridStepMm: showGrid ? 1 : undefined,
      });
      const snapY = resolveMagneticSnap(curDrag.orig.yMm + dyMm, yTargets, pxPerMm, {
        bypass,
        previousLockMm: curDrag.lockY,
        gridStepMm: showGrid ? 1 : undefined,
      });
      const visualXGuide =
        snapX.guideMm === null
          ? null
          : Math.abs(snapX.guideMm - centerXTarget) < 0.01
            ? layout.widthMm / 2
            : snapX.guideMm;
      const visualYGuide =
        snapY.guideMm === null
          ? null
          : Math.abs(snapY.guideMm - centerYTarget) < 0.01
            ? layout.heightMm / 2
            : snapY.guideMm;
      nextGuides = { xMm: visualXGuide, yMm: visualYGuide };
      nextDrag = {
        ...curDrag,
        moved: true,
        cur: {
          ...curDrag.orig,
          xMm: clampMm(snapX.valueMm, 0, Math.max(0, layout.widthMm - curDrag.orig.widthMm)),
          yMm: clampMm(snapY.valueMm, 0, Math.max(0, layout.heightMm - curDrag.orig.heightMm)),
        },
        lockX: snapX.snapped ? snapX.guideMm : null,
        lockY: snapY.snapped ? snapY.guideMm : null,
      };
    } else {
      const rightTargets: SnapTarget[] = [
        { valueMm: layout.widthMm - layout.marginMm.right, kind: 'edge' },
        ...others.flatMap((o) => [
          { valueMm: o.xMm + o.widthMm, kind: 'anchor' as const },
          { valueMm: o.xMm - PUB_GUTTER_MM, kind: 'anchor' as const },
        ]),
      ];
      const bottomTargets: SnapTarget[] = [
        { valueMm: layout.heightMm - layout.marginMm.bottom, kind: 'edge' },
        ...others.flatMap((o) => [
          { valueMm: o.yMm + o.heightMm, kind: 'anchor' as const },
          { valueMm: o.yMm - PUB_GUTTER_MM, kind: 'anchor' as const },
        ]),
      ];
      const rawRight = curDrag.orig.xMm + curDrag.orig.widthMm + dxMm;
      const rawBottom = curDrag.orig.yMm + curDrag.orig.heightMm + dyMm;
      const snapR = resolveMagneticSnap(rawRight, rightTargets, pxPerMm, {
        bypass,
        previousLockMm: curDrag.lockX,
        gridStepMm: showGrid ? 1 : undefined,
      });
      const snapB = resolveMagneticSnap(rawBottom, bottomTargets, pxPerMm, {
        bypass,
        previousLockMm: curDrag.lockY,
        gridStepMm: showGrid ? 1 : undefined,
      });
      const nextW = clampMm(snapR.valueMm - curDrag.orig.xMm, 30, layout.widthMm - curDrag.orig.xMm);
      const nextH = clampMm(snapB.valueMm - curDrag.orig.yMm, 25, layout.heightMm - curDrag.orig.yMm);
      nextGuides = {
        xMm: snapR.snapped ? snapR.guideMm : curDrag.orig.xMm + nextW,
        yMm: snapB.snapped ? snapB.guideMm : curDrag.orig.yMm + nextH,
      };
      nextDrag = {
        ...curDrag,
        moved: true,
        cur: { ...curDrag.orig, widthMm: nextW, heightMm: nextH },
        lockX: snapR.snapped ? snapR.guideMm : null,
        lockY: snapB.snapped ? snapB.guideMm : null,
      };
    }

    if (
      (nextDrag.lockX !== null && nextDrag.lockX !== lastSnapHapticRef.current.x) ||
      (nextDrag.lockY !== null && nextDrag.lockY !== lastSnapHapticRef.current.y)
    ) {
      void triggerOsiHaptic('selection');
    }
    lastSnapHapticRef.current = { x: nextDrag.lockX, y: nextDrag.lockY };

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

  const commitPanelDrag = () => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const finished = dragRef.current;
    dragRef.current = null;
    guidesRef.current = { xMm: null, yMm: null };
    lastSnapHapticRef.current = { x: null, y: null };
    clearPanelLongPress();
    setDrag(null);
    setGuides({ xMm: null, yMm: null });
    if (!finished || !finished.moved) return;

    const actionWord = finished.mode === 'resize' ? 'Resized' : 'Positioned';
    const detail =
      finished.mode === 'resize'
        ? `${formatMm(finished.cur.widthMm)} × ${formatMm(finished.cur.heightMm)} mm`
        : `(${formatMm(finished.cur.xMm)}, ${formatMm(finished.cur.yMm)}) mm`;

    s.updateLayout(
      layout.id,
      (l) => ({
        ...l,
        panels: l.panels.map((p) => (p.id === finished.panelId ? { ...p, ...finished.cur } : p)),
      }),
      `${actionWord} panel to ${detail}`,
    );
  };

  const hTicks = useMemo(() => {
    const out: Array<{ mm: number; major: boolean }> = [];
    for (let mm = 0; mm <= layout.widthMm; mm += 1) {
      out.push({ mm, major: mm % 5 === 0 });
    }
    return out;
  }, [layout.widthMm]);

  const vTicks = useMemo(() => {
    const out: Array<{ mm: number; major: boolean }> = [];
    for (let mm = 0; mm <= layout.heightMm; mm += 1) {
      out.push({ mm, major: mm % 5 === 0 });
    }
    return out;
  }, [layout.heightMm]);

  // Count how many times each plot is already placed on the artboard
  const placedCountByPlot = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of layout.panels) {
      counts.set(p.plotId, (counts.get(p.plotId) ?? 0) + 1);
    }
    return counts;
  }, [layout.panels]);

  // Active dragged panel metadata for the floating live dimension pill
  const activeDragMeta = useMemo(() => {
    if (!drag || !drag.moved) return null;
    const idx = layout.panels.findIndex((p) => p.id === drag.panelId);
    if (idx < 0) return null;
    const tag = formatPanelTag(idx, layout.panelLabelStyle);
    const snapped = drag.lockX !== null || drag.lockY !== null;
    const leftPx = Math.max(
      8,
      Math.min(boardW - 180, (drag.cur.xMm + drag.cur.widthMm / 2) * pxPerMm - 74),
    );
    const rawTopPx = drag.cur.yMm * pxPerMm - 32;
    const topPx = rawTopPx < 6 ? drag.cur.yMm * pxPerMm + 8 : rawTopPx;
    return {
      tag,
      w: formatMm(drag.cur.widthMm),
      h: formatMm(drag.cur.heightMm),
      snapped,
      leftPx,
      topPx,
    };
  }, [drag, layout.panels, layout.panelLabelStyle, boardW, pxPerMm]);

  const selectedPanelMeta = useMemo(() => {
    if (drag?.moved) return null;
    if (s.selectedElement?.kind !== 'panel' || !s.selectedElement.id) return null;
    const idx = layout.panels.findIndex((p) => p.id === s.selectedElement?.id);
    if (idx < 0) return null;
    const panel = layout.panels[idx];
    return {
      panel,
      tag: formatPanelTag(idx, layout.panelLabelStyle),
      rightPx: Math.max(6, boardW - (panel.xMm + panel.widthMm) * pxPerMm + 4),
      topPx: Math.max(4, panel.yMm * pxPerMm + 4),
    };
  }, [drag, s.selectedElement, layout.panels, layout.panelLabelStyle, boardW, pxPerMm]);

  return (
    <div
      className="sc-canvas-wrap"
      data-testid="figure-composer"
      style={{ position: 'relative' }}
    >
      {/* Clean Top Bar: Visual Journal Preset Strip + 1-Click Auto-Layout + Visual Add Panel */}
      <div className="sc-canvas-bar" style={{ rowGap: 5, columnGap: 8, paddingBlock: 5 }}>
        {/* Left: Crisp Journal Preset Pills + Accessible Full Preset Selector */}
        <div
          className="sc-row"
          role="group"
          aria-label="Journal preset widths"
          style={{ gap: 4, flexWrap: 'wrap', minWidth: 0 }}
        >
          {PRIMARY_PRESET_PILLS.map((preset) => {
            const isActive = layout.journalPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                className={`sc-chip ${isActive ? 'active' : ''}`}
                data-testid={`composer-preset-${preset.id}`}
                aria-pressed={isActive}
                title={`Apply ${preset.label} artboard (${preset.mm} mm wide)`}
                onClick={() => applyJournalPreset(preset.id)}
                style={{ padding: '2px 7px', gap: 3, fontSize: 11 }}
              >
                <span>{preset.label}</span>
                <span
                  className="sc-mono"
                  style={{ fontSize: 10, opacity: isActive ? 0.9 : 0.62 }}
                >
                  {preset.mm}mm
                </span>
              </button>
            );
          })}

          <select
            className="sc-select"
            aria-label="Journal artboard preset"
            data-testid="composer-journal-preset"
            style={{ height: 24, maxWidth: 104, fontSize: 11 }}
            value={layout.journalPreset}
            onChange={(e) => applyJournalPreset(e.target.value as JournalPresetId)}
          >
            {ALL_PRESET_OPTIONS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.short}
              </option>
            ))}
          </select>
        </div>

        {/* Right: 1-Click Auto-Layout Grid Buttons + Visual Add Panel + Grid Toggle */}
        <div className="sc-row" style={{ gap: 5, flexWrap: 'wrap' }}>
          <div
            className="sc-subtabs"
            role="group"
            aria-label="Auto-layout panel grid"
            style={{ padding: 2 }}
          >
            <button
              type="button"
              className="sc-subtab"
              data-testid="composer-layout-1x2"
              title="Arrange panels 1×2 (4 mm gutter)"
              onClick={() => autoArrangeGrid(1, 2)}
              style={{ minHeight: 22, padding: '0 6px', gap: 3, fontSize: 11 }}
            >
              <GridGlyph kind="1x2" />
              <span>1×2</span>
            </button>
            <button
              type="button"
              className="sc-subtab"
              data-testid="composer-layout-2x1"
              title="Arrange panels 2×1 (4 mm gutter)"
              onClick={() => autoArrangeGrid(2, 1)}
              style={{ minHeight: 22, padding: '0 6px', gap: 3, fontSize: 11 }}
            >
              <GridGlyph kind="2x1" />
              <span>2×1</span>
            </button>
            <button
              type="button"
              className="sc-subtab"
              data-testid="composer-layout-2x2"
              title="Arrange panels 2×2 (4 mm gutter)"
              onClick={() => autoArrangeGrid(2, 2)}
              style={{ minHeight: 22, padding: '0 6px', gap: 3, fontSize: 11 }}
            >
              <GridGlyph kind="2x2" />
              <span>2×2</span>
            </button>
            <button
              type="button"
              className="sc-subtab"
              data-testid="composer-layout-autofit"
              title="Auto-Fit all panels cleanly with 4 mm gutters"
              onClick={autoFitPanels}
              style={{ minHeight: 22, padding: '0 6px', gap: 3, fontSize: 11, color: 'var(--accent)' }}
            >
              <GridGlyph kind="fit" />
              <span>Auto-Fit</span>
            </button>
          </div>

          {/* + Add Panel with Visual Graph Thumbnails */}
          <div ref={addMenuRef} className="sc-popover-wrap">
            <button
              type="button"
              className={`sc-btn sc-btn-sm ${addMenuOpen ? 'sc-btn-active' : ''}`}
              data-testid="composer-add-panel-btn"
              title="Insert another linked workspace graph onto this multi-panel figure"
              aria-expanded={addMenuOpen}
              aria-haspopup="menu"
              onClick={() => {
                setExportMenuOpen(false);
                setAddMenuOpen((open) => !open);
              }}
            >
              <Icon name="plus" size={13} />
              <span>Add Panel</span>
            </button>

            {addMenuOpen && (
              <div
                className="sc-popover-menu"
                role="menu"
                data-testid="composer-add-panel-menu"
                style={{ width: 316, maxHeight: 368, overflowY: 'auto', padding: 10 }}
              >
                <div
                  className="sc-spread"
                  style={{ marginBottom: 8, paddingBottom: 6, borderBottom: '1px solid var(--line)' }}
                >
                  <span className="sc-popover-label" style={{ padding: 0 }}>
                    Workspace Graphs
                  </span>
                  <span className="sc-section-muted" style={{ fontSize: 11 }}>
                    {s.workspace.plots.length} available
                  </span>
                </div>

                {s.workspace.plots.length === 0 ? (
                  <div className="sc-section-muted" style={{ padding: '14px 8px', textAlign: 'center' }}>
                    Create a graph first to place it on this figure.
                  </div>
                ) : (
                  <div className="sc-visual-grid cols-2">
                    {s.workspace.plots.map((pl) => {
                      const thumbSvg = plotThumbnails.get(pl.id);
                      const placed = placedCountByPlot.get(pl.id) ?? 0;
                      return (
                        <button
                          key={pl.id}
                          type="button"
                          role="menuitem"
                          className="sc-visual-tile"
                          data-testid={`composer-add-plot-${pl.id}`}
                          onClick={() => addLinkedPanel(pl.id)}
                          style={{ padding: 6, alignItems: 'stretch', textAlign: 'left' }}
                        >
                          <div
                            style={{
                              width: '100%',
                              aspectRatio: '86 / 60',
                              borderRadius: 4,
                              overflow: 'hidden',
                              background: 'var(--paper)',
                              border: '1px solid var(--line)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {thumbSvg ? (
                              <div
                                style={{ width: '100%', height: '100%', pointerEvents: 'none' }}
                                dangerouslySetInnerHTML={{ __html: thumbSvg }}
                              />
                            ) : (
                              <Icon name="graph" size={18} />
                            )}
                          </div>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 4,
                              minWidth: 0,
                            }}
                          >
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 600,
                                color: 'var(--ink)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={pl.name}
                            >
                              {pl.name}
                            </span>
                            {placed > 0 && (
                              <span
                                className="sc-badge sc-badge-accent sc-badge-pill"
                                style={{ fontSize: 9.5, padding: '0 5px' }}
                              >
                                ×{placed}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            className={`sc-btn sc-btn-sm ${showGrid ? 'sc-btn-active' : ''}`}
            data-testid="composer-grid-toggle"
            aria-pressed={showGrid}
            title="Toggle 5 mm alignment grid & 1 mm magnetic snap"
            onClick={() => setShowGrid((g) => !g)}
          >
            Grid
          </button>
        </div>
      </div>

      {/* Physical-mm Rulers + Artboard Stage */}
      <div
        ref={stageRef}
        className="sc-composer-stage"
        onWheel={handleStageWheel}
        onClick={(e) => {
          if (e.target === e.currentTarget) s.setSelectedElement(null);
        }}
        style={{ paddingBottom: 80 }}
      >
        <div
          className="sc-composer-board-wrap"
          style={
            pan.x !== 0 || pan.y !== 0
              ? { transform: `translate3d(${pan.x}px, ${pan.y}px, 0)` }
              : undefined
          }
        >
          <div className="sc-ruler-corner">mm</div>

          {/* Horizontal 20 px Ruler (1 mm minor, 5 mm major) */}
          <svg className="sc-ruler-h" width={boardW} height={20} viewBox={`0 0 ${boardW} 20`}>
            {hTicks.map((t) => {
              const x = t.mm * pxPerMm;
              if (!t.major && pxPerMm < 2.2) return null;
              return (
                <g key={`hr-${t.mm}`}>
                  <line
                    x1={x}
                    y1={t.major ? 9 : 14}
                    x2={x}
                    y2={20}
                    stroke="var(--control)"
                    strokeWidth={1}
                  />
                  {t.mm % rulerLabelMm === 0 && (
                    <text x={x + 2} y={9} fontSize={9} fill="var(--mute)">
                      {t.mm}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {/* Vertical 20 px Ruler */}
          <svg className="sc-ruler-v" width={20} height={boardH} viewBox={`0 0 20 ${boardH}`}>
            {vTicks.map((t) => {
              const y = t.mm * pxPerMm;
              if (!t.major && pxPerMm < 2.2) return null;
              return (
                <g key={`vr-${t.mm}`}>
                  <line
                    x1={t.major ? 9 : 14}
                    y1={y}
                    x2={20}
                    y2={y}
                    stroke="var(--control)"
                    strokeWidth={1}
                  />
                  {t.mm % rulerLabelMm === 0 && t.mm > 0 && (
                    <text
                      x={8}
                      y={y + 3}
                      fontSize={8.5}
                      fill="var(--mute)"
                      transform={`rotate(-90 8 ${y + 3})`}
                    >
                      {t.mm}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {/* True Physical-mm White Paper Artboard */}
          <div
            className="sc-paper-sheet"
            data-testid="composer-artboard"
            style={{ width: boardW, height: boardH }}
          >
            <div
              style={{ width: '100%', height: '100%' }}
              dangerouslySetInnerHTML={{ __html: svgMarkup }}
            />

            <svg
              className="sc-overlay-svg"
              style={drag ? { pointerEvents: 'all' } : undefined}
              viewBox={`0 0 ${layout.widthMm} ${layout.heightMm}`}
              onPointerMove={handlePointerMove}
              onPointerUp={commitPanelDrag}
              onPointerCancel={cancelPanelDrag}
            >
              {/* Subtle optional 5 mm visual alignment grid */}
              {showGrid && (
                <g opacity={0.14} pointerEvents="none">
                  {Array.from({ length: Math.floor(layout.widthMm / 5) }, (_, i) => (
                    <line
                      key={`gx-${i}`}
                      x1={(i + 1) * 5}
                      y1={0}
                      x2={(i + 1) * 5}
                      y2={layout.heightMm}
                      stroke="#1d4ed8"
                      strokeWidth={0.14}
                    />
                  ))}
                  {Array.from({ length: Math.floor(layout.heightMm / 5) }, (_, i) => (
                    <line
                      key={`gy-${i}`}
                      x1={0}
                      y1={(i + 1) * 5}
                      x2={layout.widthMm}
                      y2={(i + 1) * 5}
                      stroke="#1d4ed8"
                      strokeWidth={0.14}
                    />
                  ))}
                </g>
              )}

              {/* Crisp Magnetic Alignment Snap Guides */}
              {guides.xMm !== null && (
                <line
                  className="sc-snap-guide"
                  x1={guides.xMm}
                  y1={0}
                  x2={guides.xMm}
                  y2={layout.heightMm}
                  strokeDasharray="2 1.5"
                />
              )}
              {guides.yMm !== null && (
                <line
                  className="sc-snap-guide"
                  x1={0}
                  y1={guides.yMm}
                  x2={layout.widthMm}
                  y2={guides.yMm}
                  strokeDasharray="2 1.5"
                />
              )}

              {/* Draggable / Resizable Linked Panels (Figma Frame feel) */}
              {layout.panels.map((p) => {
                const box = drag?.panelId === p.id ? drag.cur : p;
                const isSel = s.selectedElement?.kind === 'panel' && s.selectedElement.id === p.id;
                const isHov = hoveredPanelId === p.id;
                const isDraggingThis = drag?.panelId === p.id && drag.moved;
                const showHandle = isSel || isHov || isDraggingThis;

                return (
                  <g
                    key={`ov-panel-${p.id}`}
                    onPointerEnter={() => setHoveredPanelId(p.id)}
                    onPointerLeave={() => setHoveredPanelId((cur) => (cur === p.id ? null : cur))}
                  >
                    <rect
                      className="sc-overlay-hit"
                      data-testid={`composer-panel-${p.id}`}
                      x={box.xMm}
                      y={box.yMm}
                      width={box.widthMm}
                      height={box.heightMm}
                      fill={
                        isDraggingThis
                          ? 'rgba(29, 78, 216, 0.06)'
                          : isSel
                            ? 'rgba(29, 78, 216, 0.03)'
                            : 'transparent'
                      }
                      stroke={
                        isSel || isDraggingThis
                          ? 'var(--accent)'
                          : isHov
                            ? 'rgba(29, 78, 216, 0.5)'
                            : 'rgba(17, 17, 20, 0.08)'
                      }
                      strokeWidth={isSel || isDraggingThis ? 0.55 : isHov ? 0.35 : 0.2}
                      strokeDasharray={isSel || isDraggingThis || isHov ? undefined : '1.4 1.4'}
                      onPointerDown={(ev) => {
                        ev.stopPropagation();
                        try {
                          ev.currentTarget.setPointerCapture(ev.pointerId);
                        } catch {
                          // ignore synthetic pointer events
                        }
                        if (ev.pointerType !== 'mouse') {
                          clearPanelLongPress();
                          const cx = ev.clientX;
                          const cy = ev.clientY;
                          panelLongPressOriginRef.current = { x: cx, y: cy };
                          panelLongPressTimerRef.current = setTimeout(() => {
                            if (panelLongPressOriginRef.current && !dragRef.current?.moved) {
                              void triggerOsiHaptic('medium');
                              const maxX =
                                typeof window !== 'undefined'
                                  ? Math.max(12, window.innerWidth - 210)
                                  : cx;
                              const maxY =
                                typeof window !== 'undefined'
                                  ? Math.max(12, window.innerHeight - 200)
                                  : cy;
                              setPanelContextMenu({
                                panelId: p.id,
                                plotId: p.plotId,
                                x: Math.max(12, Math.min(cx, maxX)),
                                y: Math.max(12, Math.min(cy, maxY)),
                              });
                              cancelPanelDrag();
                            }
                            clearPanelLongPress();
                          }, 500);
                        }
                        s.setSelectedElement({ kind: 'panel', id: p.id });
                        startPanelDrag({
                          panelId: p.id,
                          mode: 'move',
                          startClientX: ev.clientX,
                          startClientY: ev.clientY,
                          orig: { xMm: p.xMm, yMm: p.yMm, widthMm: p.widthMm, heightMm: p.heightMm },
                          cur: { xMm: p.xMm, yMm: p.yMm, widthMm: p.widthMm, heightMm: p.heightMm },
                          moved: false,
                          lockX: null,
                          lockY: null,
                        });
                      }}
                      onDoubleClick={(ev) => {
                        ev.stopPropagation();
                        s.setSelection('graphs', p.plotId);
                      }}
                    />

                    {/* Figma-style bottom-right corner resize handle */}
                    <rect
                      className="sc-overlay-hit"
                      data-testid={`composer-resize-${p.id}`}
                      style={{ cursor: 'nwse-resize', opacity: showHandle ? 1 : 0.35 }}
                      x={box.xMm + box.widthMm - 2.6}
                      y={box.yMm + box.heightMm - 2.6}
                      width={3.2}
                      height={3.2}
                      fill="#ffffff"
                      stroke={isSel || isDraggingThis ? 'var(--accent)' : 'var(--fit)'}
                      strokeWidth={0.55}
                      rx={0.5}
                      onPointerDown={(ev) => {
                        ev.stopPropagation();
                        try {
                          ev.currentTarget.setPointerCapture(ev.pointerId);
                        } catch {
                          // ignore synthetic pointer events
                        }
                        s.setSelectedElement({ kind: 'panel', id: p.id });
                        startPanelDrag({
                          panelId: p.id,
                          mode: 'resize',
                          startClientX: ev.clientX,
                          startClientY: ev.clientY,
                          orig: { xMm: p.xMm, yMm: p.yMm, widthMm: p.widthMm, heightMm: p.heightMm },
                          cur: { xMm: p.xMm, yMm: p.yMm, widthMm: p.widthMm, heightMm: p.heightMm },
                          moved: false,
                          lockX: null,
                          lockY: null,
                        });
                      }}
                    />
                  </g>
                );
              })}
            </svg>

            {/* Tactile Floating Live Dimension Pill during Drag / Resize */}
            {activeDragMeta && (
              <div
                className="sc-drag-badge"
                data-testid="composer-drag-badge"
                style={{ left: activeDragMeta.leftPx, top: activeDragMeta.topPx }}
              >
                <span style={{ fontFamily: 'var(--font-sans)', fontWeight: 600 }}>
                  Panel {activeDragMeta.tag}
                </span>
                <span style={{ opacity: 0.5 }}>·</span>
                <span>
                  {activeDragMeta.w} × {activeDragMeta.h} mm
                </span>
                {activeDragMeta.snapped && <span className="sc-drag-badge-snap">Snapped</span>}
              </div>
            )}

            {/* Quiet Selected Panel Frame Action Pill (Edit / Remove) */}
            {selectedPanelMeta && (
              <div
                style={{
                  position: 'absolute',
                  right: selectedPanelMeta.rightPx,
                  top: selectedPanelMeta.topPx,
                  zIndex: 12,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '2px 4px',
                  borderRadius: 6,
                  background: 'rgba(255, 255, 255, 0.94)',
                  border: '1px solid var(--edge)',
                  boxShadow: 'var(--shadow-sm)',
                }}
              >
                <span
                  className="sc-mono"
                  style={{ fontSize: 10, color: '#37373e', paddingInline: 4 }}
                >
                  {selectedPanelMeta.tag} · {formatMm(selectedPanelMeta.panel.widthMm)}×
                  {formatMm(selectedPanelMeta.panel.heightMm)}mm
                </span>
                <button
                  type="button"
                  className="sc-btn sc-btn-ghost sc-btn-sm"
                  title="Edit linked graph (or double-click panel)"
                  aria-label={`Edit graph for panel ${selectedPanelMeta.tag}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    s.setSelection('graphs', selectedPanelMeta.panel.plotId);
                  }}
                  style={{ height: 20, minHeight: 20, paddingInline: 5, fontSize: 10.5, color: '#1d4ed8' }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-ghost sc-btn-icon"
                  title="Remove panel from artboard"
                  aria-label={`Remove panel ${selectedPanelMeta.tag}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    removePanel(selectedPanelMeta.panel.id);
                  }}
                  style={{ width: 20, height: 20, minHeight: 20, minWidth: 20, color: '#ae1939' }}
                >
                  <Icon name="trash" size={11} />
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Frosted-Glass Floating Bottom Pill Bar */}
      <div
        className="sc-float-bar"
        data-testid="composer-float-bar"
        role="toolbar"
        aria-label="Figure composer controls"
      >
        {/* 1. Zoom Controls (- 100% + Fit) */}
        <div className="sc-float-bar-group">
          <button
            type="button"
            className="sc-float-btn"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={() => setZoom((z) => Math.max(minZoom, Math.round((z - 0.15) * 20) / 20))}
            style={{ padding: '0 6px' }}
          >
            <Icon name="zoom-out" size={13} />
          </button>
          <button
            type="button"
            className="sc-float-btn sc-mono"
            aria-label="Reset zoom to 100%"
            title="Reset zoom to 100%"
            onClick={() => {
              panRef.current = { x: 0, y: 0 };
              setPan({ x: 0, y: 0 });
              setZoom(1.0);
            }}
            style={{ minWidth: 42, padding: '0 5px', fontSize: 11 }}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="sc-float-btn"
            aria-label="Zoom in"
            title="Zoom in"
            onClick={() => setZoom((z) => Math.min(2.2, Math.round((z + 0.15) * 20) / 20))}
            style={{ padding: '0 6px' }}
          >
            <Icon name="zoom-in" size={13} />
          </button>
          <button
            type="button"
            className="sc-float-btn"
            data-testid="composer-zoom-fit"
            aria-label="Fit artboard to viewport"
            title="Fit artboard to viewport"
            onClick={fitZoomToStage}
            style={{ padding: '0 7px' }}
          >
            Fit
          </button>
        </div>

        <span className="sc-float-bar-sep" aria-hidden />

        {/* 2. Panel Labels Toggle (a, b, c / A, B, C / Off) */}
        <div
          className="sc-float-bar-group"
          role="group"
          aria-label="Panel label style"
          data-testid="composer-label-toggle"
        >
          {LABEL_OPTIONS.map((opt) => {
            const active =
              layout.panelLabelStyle === opt.id ||
              (opt.id === 'lowercase-bold' && layout.panelLabelStyle === 'lowercase-regular') ||
              (opt.id === 'uppercase-bold' && layout.panelLabelStyle === 'uppercase-regular');
            return (
              <button
                key={opt.id}
                type="button"
                className={`sc-float-btn ${active ? 'active' : ''}`}
                data-testid={`composer-label-${opt.id}`}
                aria-label={opt.aria}
                title={opt.aria}
                aria-pressed={active}
                onClick={() =>
                  s.updateLayout(layout.id, (l) => ({
                    ...l,
                    panelLabelStyle: opt.id,
                  }))
                }
                style={{ padding: '0 7px' }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <span className="sc-float-bar-sep" aria-hidden />

        {/* 3. Colorblind Vision Simulator Segmented Pills (Normal | Deutan | Protan | Tritan) */}
        <div
          className="sc-float-bar-group"
          role="group"
          aria-label="Colorblind vision simulator"
          data-testid="composer-cvd-toggle"
        >
          <span
            title="Colorblind Vision Simulator (non-destructive preview)"
            style={{
              display: 'inline-flex',
              paddingLeft: 3,
              paddingRight: 2,
              color: s.cvdPreview !== 'none' ? 'var(--fit)' : 'var(--mute)',
            }}
          >
            <Icon name="eye" size={13} />
          </span>
          {CVD_OPTIONS.map((mode) => {
            const active = s.cvdPreview === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                className={`sc-float-btn ${active ? 'active' : ''}`}
                data-testid={`composer-cvd-${mode.id}`}
                title={mode.title}
                aria-pressed={active}
                onClick={() => s.setCvdPreview(mode.id)}
                style={
                  active && mode.id !== 'none'
                    ? {
                        padding: '0 7px',
                        background: 'var(--fit-bg)',
                        borderColor: 'var(--fit)',
                        color: 'var(--fit)',
                      }
                    : { padding: '0 7px' }
                }
              >
                {mode.label}
              </button>
            );
          })}
        </div>

        <span className="sc-float-bar-sep" aria-hidden />

        {/* 4. Export ▾ Popover (SVG / PDF / PNG 300 DPI + Style Sync & Repro .zip) */}
        <div ref={exportMenuRef} className="sc-popover-wrap">
          <button
            type="button"
            className="sc-btn sc-btn-primary sc-btn-sm"
            data-testid="composer-export-trigger"
            title="Export multi-panel figure, sync panel styles, or download reproducible ZIP"
            aria-expanded={exportMenuOpen}
            aria-haspopup="menu"
            onClick={() => {
              setAddMenuOpen(false);
              setExportMenuOpen((open) => !open);
            }}
            style={{ height: 26, borderRadius: 'var(--radius-pill)', paddingInline: 11, gap: 5 }}
          >
            <Icon name="download" size={12} />
            <span>Export ▾</span>
          </button>

          {exportMenuOpen && (
            <div
              className="sc-popover-menu drop-up"
              role="menu"
              data-testid="composer-export-menu"
              style={{ minWidth: 214 }}
            >
              <div className="sc-popover-label">Export Figure</div>
              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="composer-export-svg"
                title="Download layered publication SVG figure at exact mm dimensions"
                onClick={() => handleComposerExport('svg', 'Exported Multi-Panel SVG')}
              >
                <span>SVG Vector</span>
                <span className="sc-mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                  Layered
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="composer-export-pdf"
                title="Download print-ready multi-panel Vector PDF 1.4"
                onClick={() => handleComposerExport('pdf', 'Exported Multi-Panel Vector PDF')}
              >
                <span>PDF Vector</span>
                <span className="sc-mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                  PDF 1.4
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="composer-export-png"
                title="Download high-resolution 300 DPI multi-panel PNG raster"
                onClick={() => handleComposerExport('png300', 'Exported Multi-Panel PNG (300 DPI)')}
              >
                <span>PNG Raster</span>
                <span className="sc-mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                  300 DPI
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="composer-export-png1200"
                title="Download ultra-high-resolution 1200 DPI multi-panel PNG for line art & print"
                onClick={() => handleComposerExport('png1200', 'Exported Multi-Panel PNG (1200 DPI)')}
              >
                <span>PNG 1200 DPI</span>
                <span className="sc-mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                  1200 DPI
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="composer-export-tiff"
                title="Download 600 DPI Deflate-compressed multi-panel TIFF for journal print submission"
                onClick={() => handleComposerExport('tiff600', 'Exported Multi-Panel TIFF (600 DPI)')}
              >
                <span>TIFF Print</span>
                <span className="sc-mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                  600 DPI
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="composer-export-tiff1200"
                title="Download lossless 1200 DPI Deflate-compressed multi-panel TIFF for journal line-art production"
                onClick={() => handleComposerExport('tiff1200', 'Exported Multi-Panel TIFF (1200 DPI)')}
              >
                <span>TIFF 1200 DPI</span>
                <span className="sc-mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                  1200 DPI
                </span>
              </button>
              <div className="sc-popover-sep" />
              <div className="sc-popover-label">Style &amp; Repro</div>
              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="composer-sync-styles"
                title="Apply consistent palette, font, and error-bar styling to all panels"
                onClick={handleSyncAllPanelStyles}
              >
                <span>Sync All Styles</span>
                <span className="sc-mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                  Style
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="composer-export-bundle"
                title="Download ZIP with CSV data, R/Python scripts, SVG, and methods"
                onClick={handleDownloadReproBundle}
              >
                <span>Repro Bundle</span>
                <span className="sc-mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                  .zip
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
      {panelContextMenu && (
        <div
          className="sc-context-menu"
          role="menu"
          aria-label="Panel touch actions"
          data-testid="composer-touch-context-menu"
          style={{ left: panelContextMenu.x, top: panelContextMenu.y, minWidth: 196, zIndex: 92 }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="sc-popover-label">Panel Actions</div>
          <button
            type="button"
            role="menuitem"
            className="sc-context-item"
            onClick={() => {
              s.setSelection('graphs', panelContextMenu.plotId);
              setPanelContextMenu(null);
            }}
          >
            <span>Edit Linked Graph</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="sc-context-item"
            onClick={() => {
              autoFitPanels();
              setPanelContextMenu(null);
            }}
          >
            <span>Auto-Fit Grid</span>
          </button>
          {s.isOsiMobile && (
            <button
              type="button"
              role="menuitem"
              className="sc-context-item"
              onClick={() => {
                setPanelContextMenu(null);
                void s.sendFigureToFigSmith();
              }}
            >
              <span>Send Figure to FigSmith</span>
            </button>
          )}
          <div className="sc-popover-sep" />
          <button
            type="button"
            role="menuitem"
            className="sc-context-item danger"
            onClick={() => {
              removePanel(panelContextMenu.panelId);
              setPanelContextMenu(null);
            }}
          >
            <span>Remove Panel</span>
          </button>
        </div>
      )}
    </div>
  );
}
