import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  auditStudyIntegrity,
  autoAnalyzeTable,
  buildPlotScene,
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  evaluateWorkspace,
  proposeFigureCritique,
  type AnalysisNode,
  type AnalysisResult,
  type AnalysisSpec,
  type CellExclusion,
  type CellRef,
  type ColumnRepresentation,
  type ComputedWorkspaceSnapshot,
  type CvdSimulationMode,
  type DataTable,
  type EquationId,
  type ErrorBarStyle,
  type GuardrailDiagnostic,
  type LayoutSpec,
  type NestedTable,
  type PlotSpec,
  type ProvenanceEntry,
  type SigCurveWorkspace,
  type StudyIntegrityAudit,
  type TableKind,
  type TransformNode,
} from '@sigcurve/stat-core';
import {
  applyAiPatchToWorkspace,
  detectInstrumentFile,
  importInstrumentToWorkspace,
  safeDeserializeWorkspace,
  safeParseAiPatchResponse,
  serializeWorkspace,
  type InstrumentImportResult,
} from '@sigcurve/stat-data';
import { computeClient } from '../workers/computeClient';
import {
  getStrictOffline,
  isDesktopRuntime,
  readOpenedDesktopFile,
  setStrictOffline as setDesktopStrictOffline,
  watchDesktopOpenedFiles,
} from './desktopBridge';
import { buildStudioFixture, STUDIO_FIXTURES } from './fixtures';
import {
  buildWorkspaceFromPreview,
  createStarterPlotForTable,
  previewImportFile,
  type DryRunImportPreview,
} from './importers';
import {
  DEFAULT_WS_BRIDGE_URL,
  SigCurveWsSyncClient,
  type WsSyncLogEntry,
  type WsSyncState,
} from './wsSync';

export type StudioSection = 'tables' | 'transforms' | 'analyses' | 'graphs' | 'layouts';
export type ThemeMode = 'light' | 'dark';
export type FontPreset = 'native' | 'plex' | 'source' | 'publication';

export type InspectorSectionId =
  | 'representation'
  | 'error_bars'
  | 'palette'
  | 'x_axis'
  | 'y_axis'
  | 'curve'
  | 'brackets'
  | 'legend'
  | 'annotations'
  | 'title'
  | 'export'
  | 'layout'
  | 'table_meta'
  | 'exclusions'
  | 'analysis_params';

export type ModalId =
  | null
  | 'analyze'
  | 'verify-math'
  | 'code-eject'
  | 'methods'
  | 'import-wizard'
  | 'notion'
  | 'agent-hub'
  | 'audit-log'
  | 'new-table'
  | 'help-guide';

export interface CloneFamilyResult {
  tableId: string;
  transformIds: string[];
  analysisIds: string[];
  plotIds: string[];
}

export interface ApplyAiPatchOutcome {
  ok: boolean;
  summary: string;
  appliedActions: string[];
  error?: string;
}

export type AssistantTab = 'auto-analyze' | 'reviewer' | 'activity';

export interface AgentFeedEntry {
  id: string;
  tool: string;
  summary: string;
  timestamp: string;
}

export interface SelectedCanvasElement {
  kind:
    | 'bracket'
    | 'legend'
    | 'annotation'
    | 'refline'
    | 'inset'
    | 'curve'
    | 'axis_x'
    | 'axis_y'
    | 'title'
    | 'series'
    | 'error_bar'
    | 'panel';
  id?: string;
}

const STORAGE_WS_KEY = 'sigcurve:workspace:v1';
const STORAGE_THEME_KEY = 'sigcurve:theme';
const STORAGE_FONT_KEY = 'sigcurve:font-preset';
const STORAGE_INSPECTOR_KEY = 'sigcurve:inspector-open:v1';
const STORAGE_SPLIT_VIEW_KEY = 'sigcurve:split-view:v1';
const STORAGE_SPLIT_RATIO_KEY = 'sigcurve:split-ratio:v1';
const MAX_UNDO_HISTORY = 80;
const MAX_AGENT_FEED = 25;

export const SPLIT_RATIO_MIN = 0.28;
export const SPLIT_RATIO_MAX = 0.68;
export const SPLIT_RATIO_DEFAULT = 0.44;

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return SPLIT_RATIO_DEFAULT;
  return Math.max(SPLIT_RATIO_MIN, Math.min(SPLIT_RATIO_MAX, Math.round(ratio * 1000) / 1000));
}

function getInitialSplitView(): boolean {
  if (isNotionEmbedMode()) return false;
  return readStorage(STORAGE_SPLIT_VIEW_KEY) === 'true';
}

function getInitialSplitRatio(): number {
  const saved = readStorage(STORAGE_SPLIT_RATIO_KEY);
  if (!saved) return SPLIT_RATIO_DEFAULT;
  const num = Number(saved);
  return Number.isFinite(num) ? clampSplitRatio(num) : SPLIT_RATIO_DEFAULT;
}

function resolveRootTableForSource(ws: SigCurveWorkspace, sourceId: string): DataTable | undefined {
  const direct = ws.tables.find((t) => t.id === sourceId);
  if (direct) return direct;
  let curId = sourceId;
  for (let i = 0; i < 6; i++) {
    const tr = ws.transforms.find((t) => t.id === curId);
    if (!tr) break;
    const tbl = ws.tables.find((t) => t.id === tr.sourceId);
    if (tbl) return tbl;
    curId = tr.sourceId;
  }
  return ws.tables[0];
}

function findLinkedPlotForTable(ws: SigCurveWorkspace, tableId: string): PlotSpec | undefined {
  const direct = ws.plots.find((p) => p.sourceId === tableId);
  if (direct) return direct;
  const trIds = new Set(ws.transforms.filter((t) => t.sourceId === tableId).map((t) => t.id));
  const viaTransform = ws.plots.find((p) => trIds.has(p.sourceId));
  return viaTransform ?? ws.plots[0];
}

// ============================================================================
// Style Copy (Format Copy / Apply Style), Clone Family & Linked Family Helpers
// ============================================================================

export function extractPlotStyle(plot: PlotSpec): Partial<PlotSpec> {
  const style: Partial<PlotSpec> = {
    representation: plot.representation,
    errorBar: plot.errorBar,
    palette: plot.palette,
    widthMm: plot.widthMm,
    heightMm: plot.heightMm,
    journalPreset: plot.journalPreset,
    fontFamily: plot.fontFamily,
    fontSizePt: plot.fontSizePt,
    showExcludedPoints: plot.showExcludedPoints,
    showConfidenceBands: plot.showConfidenceBands,
    autoBrackets: plot.autoBrackets,
    legend: {
      visible: plot.legend.visible,
      position: plot.legend.position,
      frame: plot.legend.frame,
      fontSizePt: plot.legend.fontSizePt,
      ...(plot.legend.position === 'custom' && plot.legend.offsetMm
        ? { offsetMm: { ...plot.legend.offsetMm } }
        : {}),
    },
    xAxis: {
      title: plot.xAxis.title,
      scale: plot.xAxis.scale,
      showGrid: plot.xAxis.showGrid,
      showMinorTicks: plot.xAxis.showMinorTicks,
      tickFormat: plot.xAxis.tickFormat,
    },
    yAxis: {
      title: plot.yAxis.title,
      scale: plot.yAxis.scale,
      showGrid: plot.yAxis.showGrid,
      showMinorTicks: plot.yAxis.showMinorTicks,
      tickFormat: plot.yAxis.tickFormat,
    },
  };
  if (plot.customColors && plot.customColors.length > 0) {
    style.customColors = [...plot.customColors];
  }
  if (plot.seriesStyles.length > 0) {
    style.seriesStyles = plot.seriesStyles.map((ss) => ({ ...ss }));
  }
  if (plot.brackets.length > 0) {
    style.brackets = plot.brackets.map((b) => ({ ...b }));
  }
  if (plot.superplot) {
    style.superplot = { ...plot.superplot };
  }
  if (plot.survival) {
    style.survival = { ...plot.survival };
  }
  return style;
}

export function applyPlotStylePatch(plot: PlotSpec, style: Partial<PlotSpec>): PlotSpec {
  const nextRep =
    style.representation !== undefined
      ? plot.kind === 'superplot' && style.representation !== 'superplot'
        ? plot.representation
        : style.representation === 'superplot' && plot.kind !== 'superplot'
          ? plot.representation
          : style.representation
      : plot.representation;

  const templateBracket = style.brackets?.[0];
  const nextBrackets = templateBracket
    ? plot.brackets.map((b) => ({
        ...b,
        labelMode: templateBracket.labelMode,
        tipHeightMm: templateBracket.tipHeightMm ?? b.tipHeightMm,
      }))
    : plot.brackets;

  const templateSeries = style.seriesStyles;
  const nextSeriesStyles =
    templateSeries && templateSeries.length > 0 && plot.seriesStyles.length > 0
      ? plot.seriesStyles.map((ss, idx) => {
          const src = templateSeries[idx] ?? templateSeries[0];
          return {
            ...ss,
            lineStyle: src.lineStyle ?? ss.lineStyle,
            lineWidthPt: src.lineWidthPt ?? ss.lineWidthPt,
            symbolSizePt: src.symbolSizePt ?? ss.symbolSizePt,
            fillOpacity: src.fillOpacity ?? ss.fillOpacity,
          };
        })
      : plot.seriesStyles;

  return {
    ...plot,
    representation: nextRep,
    errorBar: style.errorBar ?? plot.errorBar,
    palette: style.palette ?? plot.palette,
    customColors: style.customColors ? [...style.customColors] : plot.customColors,
    widthMm: style.widthMm ?? plot.widthMm,
    heightMm: style.heightMm ?? plot.heightMm,
    journalPreset: style.journalPreset ?? plot.journalPreset,
    fontFamily: style.fontFamily ?? plot.fontFamily,
    fontSizePt: style.fontSizePt ?? plot.fontSizePt,
    showExcludedPoints: style.showExcludedPoints ?? plot.showExcludedPoints,
    showConfidenceBands: style.showConfidenceBands ?? plot.showConfidenceBands,
    autoBrackets: style.autoBrackets ?? plot.autoBrackets,
    legend: style.legend
      ? {
          ...plot.legend,
          visible: style.legend.visible,
          position: style.legend.position,
          frame: style.legend.frame,
          fontSizePt: style.legend.fontSizePt ?? plot.legend.fontSizePt,
          ...(style.legend.position === 'custom' && style.legend.offsetMm
            ? { offsetMm: { ...style.legend.offsetMm } }
            : {}),
        }
      : plot.legend,
    xAxis: style.xAxis
      ? {
          ...plot.xAxis,
          showGrid: style.xAxis.showGrid ?? plot.xAxis.showGrid,
          showMinorTicks: style.xAxis.showMinorTicks ?? plot.xAxis.showMinorTicks,
          tickFormat: style.xAxis.tickFormat ?? plot.xAxis.tickFormat,
        }
      : plot.xAxis,
    yAxis: style.yAxis
      ? {
          ...plot.yAxis,
          showGrid: style.yAxis.showGrid ?? plot.yAxis.showGrid,
          showMinorTicks: style.yAxis.showMinorTicks ?? plot.yAxis.showMinorTicks,
          tickFormat: style.yAxis.tickFormat ?? plot.yAxis.tickFormat,
        }
      : plot.yAxis,
    brackets: nextBrackets,
    seriesStyles: nextSeriesStyles,
    superplot:
      plot.kind === 'superplot' && style.superplot ? { ...style.superplot } : plot.superplot,
    survival:
      plot.kind === 'survival' && style.survival ? { ...style.survival } : plot.survival,
  };
}

export function computeLinkedFamilyIds(
  workspace: SigCurveWorkspace,
  entityId: string | null,
): ReadonlySet<string> {
  if (!entityId) return new Set<string>();

  const tableIds = new Set(workspace.tables.map((t) => t.id));
  const transformById = new Map(workspace.transforms.map((t) => [t.id, t]));
  const analysisById = new Map(workspace.analyses.map((a) => [a.id, a]));
  const plotById = new Map(workspace.plots.map((p) => [p.id, p]));
  const layoutById = new Map(workspace.layouts.map((l) => [l.id, l]));

  const traceRootTables = (startSourceId: string, out: Set<string>) => {
    let cur = startSourceId;
    for (let depth = 0; depth < 8; depth += 1) {
      if (tableIds.has(cur)) {
        out.add(cur);
        return;
      }
      const tr = transformById.get(cur);
      if (!tr) return;
      cur = tr.sourceId;
    }
  };

  // Layout hover: highlight layout + every panel plot and each plot's upstream family
  const hoveredLayout = layoutById.get(entityId);
  if (hoveredLayout) {
    const family = new Set<string>([hoveredLayout.id]);
    const rootTables = new Set<string>();
    for (const panel of hoveredLayout.panels) {
      family.add(panel.plotId);
      const plot = plotById.get(panel.plotId);
      if (plot) {
        traceRootTables(plot.sourceId, rootTables);
        let cur = plot.sourceId;
        for (let depth = 0; depth < 8; depth += 1) {
          family.add(cur);
          const tr = transformById.get(cur);
          if (!tr) break;
          cur = tr.sourceId;
        }
        for (const anId of plot.analysisIds) {
          family.add(anId);
          const an = analysisById.get(anId);
          if (an) traceRootTables(an.sourceId, rootTables);
        }
      }
    }
    for (const rootId of rootTables) family.add(rootId);
    return family;
  }

  // Table / Transform / Analysis / Plot hover: resolve root table(s), then walk downstream
  const rootTables = new Set<string>();
  const seedIds = new Set<string>([entityId]);

  if (tableIds.has(entityId)) {
    rootTables.add(entityId);
  } else if (transformById.has(entityId)) {
    traceRootTables(entityId, rootTables);
  } else if (analysisById.has(entityId)) {
    const an = analysisById.get(entityId)!;
    traceRootTables(an.sourceId, rootTables);
  } else if (plotById.has(entityId)) {
    const pl = plotById.get(entityId)!;
    traceRootTables(pl.sourceId, rootTables);
    for (const anId of pl.analysisIds) {
      seedIds.add(anId);
      const an = analysisById.get(anId);
      if (an) traceRootTables(an.sourceId, rootTables);
    }
  } else {
    return new Set<string>();
  }

  const family = new Set<string>([...seedIds, ...rootTables]);

  // Iteratively gather downstream transforms
  let changed = true;
  while (changed) {
    changed = false;
    for (const tr of workspace.transforms) {
      if (family.has(tr.sourceId) && !family.has(tr.id)) {
        family.add(tr.id);
        changed = true;
      }
    }
  }

  // Downstream analyses
  for (const an of workspace.analyses) {
    if (family.has(an.sourceId)) {
      family.add(an.id);
    }
  }

  // Downstream plots
  const familyPlotIds = new Set<string>();
  for (const pl of workspace.plots) {
    if (family.has(pl.sourceId) || pl.analysisIds.some((id) => family.has(id))) {
      family.add(pl.id);
      familyPlotIds.add(pl.id);
    }
  }

  // Downstream layouts containing any family plot (do NOT walk back into unrelated sibling plots)
  for (const lay of workspace.layouts) {
    if (lay.panels.some((panel) => familyPlotIds.has(panel.plotId))) {
      family.add(lay.id);
    }
  }

  return family;
}

function deepCloneJson<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

export function cloneFamilyTemplateInWorkspace(
  workspace: SigCurveWorkspace,
  tableId: string,
): { workspace: SigCurveWorkspace; result: CloneFamilyResult; sourceTableName: string } | null {
  const srcTable = workspace.tables.find((t) => t.id === tableId);
  if (!srcTable) return null;

  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
  const idMap = new Map<string, string>();

  const newTableId = `${srcTable.id}-clone-${suffix}`;
  idMap.set(srcTable.id, newTableId);

  const clonedTable: DataTable = {
    ...deepCloneJson(srcTable),
    id: newTableId,
    name: `${srcTable.name} (Copy)`,
    exclusions: [],
  };

  // Linked transforms (direct and chained)
  const linkedTransforms: TransformNode[] = [];
  const sourceSet = new Set<string>([srcTable.id]);
  let added = true;
  while (added) {
    added = false;
    for (const tr of workspace.transforms) {
      if (sourceSet.has(tr.sourceId) && !sourceSet.has(tr.id)) {
        sourceSet.add(tr.id);
        linkedTransforms.push(tr);
        added = true;
      }
    }
  }

  const clonedTransforms: TransformNode[] = linkedTransforms.map((tr, idx) => {
    const nextId = `${tr.id}-clone-${suffix}-${idx + 1}`;
    idMap.set(tr.id, nextId);
    return {
      ...deepCloneJson(tr),
      id: nextId,
      name: `${tr.name} (Copy)`,
      sourceId: idMap.get(tr.sourceId) ?? newTableId,
    };
  });

  // Linked analyses
  const linkedAnalyses = workspace.analyses.filter((a) => sourceSet.has(a.sourceId));
  const clonedAnalyses: AnalysisNode[] = linkedAnalyses.map((an, idx) => {
    const nextId = `${an.id}-clone-${suffix}-${idx + 1}`;
    idMap.set(an.id, nextId);
    return {
      ...deepCloneJson(an),
      id: nextId,
      name: `${an.name} (Copy)`,
      sourceId: idMap.get(an.sourceId) ?? newTableId,
    };
  });

  // Linked plots
  const linkedPlots = workspace.plots.filter((p) => sourceSet.has(p.sourceId));
  const clonedPlots: PlotSpec[] = linkedPlots.map((pl, idx) => {
    const nextId = `${pl.id}-clone-${suffix}-${idx + 1}`;
    idMap.set(pl.id, nextId);
    const cloned = deepCloneJson(pl);
    return {
      ...cloned,
      id: nextId,
      name: `${pl.name} (Copy)`,
      title: pl.title ? `${pl.title} (Copy)` : undefined,
      sourceId: idMap.get(pl.sourceId) ?? newTableId,
      analysisIds: pl.analysisIds.map((aid) => idMap.get(aid) ?? aid),
      brackets: cloned.brackets.map((b) => ({
        ...b,
        id: `${b.id}-c${idx + 1}`,
        sourceAnalysisId: b.sourceAnalysisId ? (idMap.get(b.sourceAnalysisId) ?? b.sourceAnalysisId) : undefined,
      })),
      annotations: cloned.annotations.map((ann) => ({
        ...ann,
        id: `${ann.id}-c${idx + 1}`,
        sourceAnalysisId: ann.sourceAnalysisId
          ? (idMap.get(ann.sourceAnalysisId) ?? ann.sourceAnalysisId)
          : undefined,
      })),
    };
  });

  const nextWorkspace: SigCurveWorkspace = {
    ...workspace,
    tables: [...workspace.tables, clonedTable],
    transforms: [...workspace.transforms, ...clonedTransforms],
    analyses: [...workspace.analyses, ...clonedAnalyses],
    plots: [...workspace.plots, ...clonedPlots],
  };

  return {
    workspace: nextWorkspace,
    sourceTableName: srcTable.name,
    result: {
      tableId: newTableId,
      transformIds: clonedTransforms.map((t) => t.id),
      analysisIds: clonedAnalyses.map((a) => a.id),
      plotIds: clonedPlots.map((p) => p.id),
    },
  };
}

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch {
    // Ignore quota or privacy-mode storage errors
  }
}

export function getInitialTheme(): ThemeMode {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const paramTheme = params.get('theme');
    if (paramTheme === 'dark' || paramTheme === 'light') return paramTheme;
  }
  const saved = readStorage(STORAGE_THEME_KEY);
  return saved === 'dark' ? 'dark' : 'light';
}

export function getInitialFontPreset(): FontPreset {
  const saved = readStorage(STORAGE_FONT_KEY);
  if (saved === 'plex' || saved === 'source' || saved === 'publication' || saved === 'native') {
    return saved;
  }
  return 'native';
}

export function isNotionEmbedMode(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('embed') === 'notion';
}

export function createBlankTable(kind: TableKind, name: string): DataTable {
  const id = `tbl-${kind}-${Date.now().toString(36)}`;
  switch (kind) {
    case 'xy':
      return {
        id,
        name,
        kind: 'xy',
        xTitle: 'Log₁₀ [Dose]',
        xUnits: 'M',
        xFormat: 'numbers',
        xValues: [-9, -8, -7, -6, -5, -4],
        yTitle: 'Response',
        yUnits: '%',
        subcolumnFormat: 'replicates',
        subcolumnCount: 3,
        series: [
          {
            id: 'series-1',
            name: 'Compound A',
            subcolumns: [
              [5, 12, 48, 86, 97, 99],
              [6, 15, 52, 84, 96, 100],
              [4, 11, 45, 88, 98, 98],
            ],
            subcolumnLabels: ['Rep 1', 'Rep 2', 'Rep 3'],
          },
        ],
        exclusions: [],
      };
    case 'column':
      return {
        id,
        name,
        kind: 'column',
        yTitle: 'Response',
        columns: [
          { id: 'col-ctrl', name: 'Control', values: [10.2, 11.4, 9.8, 10.6, 11.1] },
          { id: 'col-treat', name: 'Treated', values: [16.4, 15.9, 17.2, 16.1, 15.6] },
        ],
        exclusions: [],
      };
    case 'grouped':
      return {
        id,
        name,
        kind: 'grouped',
        rowFactorName: 'Timepoint',
        columnFactorName: 'Treatment',
        yTitle: 'Signal',
        rowLabels: ['Baseline', '24 h', '48 h'],
        subcolumnFormat: 'replicates',
        subcolumnCount: 3,
        groups: [
          {
            id: 'grp-veh',
            name: 'Vehicle',
            subcolumns: [
              [1.0, 1.1, 1.2],
              [0.9, 1.0, 1.1],
              [1.1, 1.2, 1.3],
            ],
            subcolumnLabels: ['Rep 1', 'Rep 2', 'Rep 3'],
          },
          {
            id: 'grp-drug',
            name: 'Drug',
            subcolumns: [
              [1.0, 2.4, 3.8],
              [1.1, 2.6, 4.1],
              [0.9, 2.2, 3.6],
            ],
            subcolumnLabels: ['Rep 1', 'Rep 2', 'Rep 3'],
          },
        ],
        exclusions: [],
      };
    case 'nested':
      return {
        id,
        name,
        kind: 'nested',
        yTitle: 'Measurement',
        groupFactorName: 'Condition',
        bioReplicateLabel: 'Donor',
        groups: [
          {
            id: 'ng-ctrl',
            name: 'Control',
            replicates: [
              { id: 'r-c1', name: 'Donor 1', batchId: 'Donor 1', values: [12.1, 13.4, 11.8, 12.9] },
              { id: 'r-c2', name: 'Donor 2', batchId: 'Donor 2', values: [14.2, 15.0, 13.7, 14.5] },
              { id: 'r-c3', name: 'Donor 3', batchId: 'Donor 3', values: [10.8, 11.5, 10.4, 11.2] },
            ],
          },
          {
            id: 'ng-treat',
            name: 'Treated',
            replicates: [
              { id: 'r-t1', name: 'Donor 1', batchId: 'Donor 1', values: [21.4, 22.8, 20.9, 21.7] },
              { id: 'r-t2', name: 'Donor 2', batchId: 'Donor 2', values: [24.0, 25.1, 23.2, 24.4] },
              { id: 'r-t3', name: 'Donor 3', batchId: 'Donor 3', values: [19.2, 20.1, 18.8, 19.6] },
            ],
          },
        ],
        exclusions: [],
      };
    case 'contingency':
      return {
        id,
        name,
        kind: 'contingency',
        rowFactorName: 'Treatment',
        columnFactorName: 'Outcome',
        rowLabels: ['Control', 'Treated'],
        columns: [
          { id: 'c-pos', name: 'Responder', counts: [8, 22] },
          { id: 'c-neg', name: 'Non-Responder', counts: [24, 10] },
        ],
        exclusions: [],
      };
    case 'survival':
      return {
        id,
        name,
        kind: 'survival',
        timeTitle: 'Time',
        timeUnits: 'days',
        arms: [
          { id: 'arm-ctrl', name: 'Control', times: [12, 18, 21, 25, 30, 34], status: [1, 1, 0, 1, 1, 1] },
          { id: 'arm-tx', name: 'Therapy', times: [24, 32, 40, 48, 55, 60], status: [1, 0, 1, 0, 1, 0] },
        ],
        exclusions: [],
      };
    case 'parts_of_whole':
      return {
        id,
        name,
        kind: 'parts_of_whole',
        valueTitle: 'Fraction',
        valueUnits: '%',
        slices: [
          { id: 'sl-1', label: 'T cells', value: 48 },
          { id: 'sl-2', label: 'B cells', value: 22 },
          { id: 'sl-3', label: 'NK cells', value: 14 },
          { id: 'sl-4', label: 'Monocytes', value: 16 },
        ],
        exclusions: [],
      };
    case 'multiple_variables':
      return {
        id,
        name,
        kind: 'multiple_variables',
        columns: [
          { id: 'mv-id', name: 'Sample', kind: 'id', values: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'] },
          {
            id: 'mv-grp',
            name: 'Group',
            kind: 'categorical',
            values: ['Ctrl', 'Ctrl', 'Ctrl', 'Tx', 'Tx', 'Tx'],
          },
          { id: 'mv-x1', name: 'IL-6', kind: 'numeric', units: 'pg/mL', values: [4.2, 5.1, 4.8, 18.4, 21.2, 19.7] },
          { id: 'mv-x2', name: 'TNF-α', kind: 'numeric', units: 'pg/mL', values: [2.1, 2.5, 2.3, 9.8, 11.4, 10.2] },
          { id: 'mv-x3', name: 'IFN-γ', kind: 'numeric', units: 'pg/mL', values: [6.0, 5.4, 6.3, 14.5, 16.1, 15.2] },
        ],
        exclusions: [],
      };
  }
}

export function applyGuardrailFixToWorkspace(
  workspace: SigCurveWorkspace,
  resolvedTables: Record<string, DataTable>,
  diagnostic: GuardrailDiagnostic,
): { workspace: SigCurveWorkspace; focus?: { section: StudioSection; id: string }; message: string } {
  const fix = diagnostic.quickFix;
  if (!fix) return { workspace, message: 'No automated quick-fix available' };
  const now = new Date().toISOString();
  const payload = fix.payload ?? {};

  const withProv = (next: SigCurveWorkspace, summary: string, targetId?: string): SigCurveWorkspace => ({
    ...next,
    updatedAt: now,
    provenance: [
      ...next.provenance,
      {
        id: `prov-${Date.now().toString(36)}`,
        timestamp: now,
        actor: 'user',
        action: `guardrail:${fix.actionType}`,
        targetId: targetId ?? diagnostic.targetId,
        summary,
      },
    ],
  });

  switch (fix.actionType) {
    case 'set_plot_style': {
      const targetPlotId = String(payload.plotId ?? diagnostic.targetId);
      const rep = (payload.representation as ColumnRepresentation) ?? 'points_mean_sd';
      const nextPlots = workspace.plots.map((p) =>
        p.id === targetPlotId
          ? {
              ...p,
              representation: rep,
              errorBar: (payload.errorBar as ErrorBarStyle | undefined) ?? p.errorBar,
            }
          : p,
      );
      return {
        workspace: withProv({ ...workspace, plots: nextPlots }, `Applied ${rep} plot overlay`, targetPlotId),
        focus: { section: 'graphs', id: targetPlotId },
        message: `Updated plot to ${rep.replaceAll('_', ' ')}`,
      };
    }

    case 'switch_error_bars': {
      const targetPlotId = String(payload.plotId ?? diagnostic.targetId);
      const eb = (payload.errorBar as ErrorBarStyle) ?? 'sd';
      const nextPlots = workspace.plots.map((p) =>
        p.id === targetPlotId
          ? {
              ...p,
              errorBar: eb,
              representation:
                p.representation === 'points_mean_sem'
                  ? 'points_mean_sd'
                  : p.representation === 'bar_points_sem'
                    ? 'bar_points_sd'
                    : p.representation,
            }
          : p,
      );
      return {
        workspace: withProv({ ...workspace, plots: nextPlots }, `Switched error bars to ${eb.toUpperCase()}`, targetPlotId),
        focus: { section: 'graphs', id: targetPlotId },
        message: `Switched error bars to ${eb.toUpperCase()}`,
      };
    }

    case 'convert_to_nested_superplot': {
      const srcTable =
        workspace.tables.find((t) => t.id === diagnostic.targetId) ??
        resolvedTables[diagnostic.targetId];
      if (!srcTable || srcTable.kind !== 'column') {
        return { workspace, message: 'Source table is not a flat Column table' };
      }
      const nBio = Math.max(2, Number(payload.bioReplicates ?? 3));
      const nestedId = `${srcTable.id}-nested`;
      const nested: NestedTable = {
        id: nestedId,
        name: `${srcTable.name} (Nested)`,
        kind: 'nested',
        yTitle: srcTable.yTitle,
        yUnits: srcTable.yUnits,
        groupFactorName: 'Condition',
        bioReplicateLabel: 'Biological Replicate',
        exclusions: [],
        groups: srcTable.columns.map((col) => {
          const vals = col.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
          const chunkSize = Math.max(1, Math.ceil(vals.length / nBio));
          const replicates = Array.from({ length: nBio }, (_, b) => ({
            id: `${col.id}-bio-${b + 1}`,
            name: `Replicate ${b + 1}`,
            batchId: `Replicate ${b + 1}`,
            values: vals.slice(b * chunkSize, (b + 1) * chunkSize),
          })).filter((r) => r.values.length > 0);
          return { id: col.id, name: col.name, color: col.color, replicates };
        }),
      };
      const anId = `an-nested-${Date.now().toString(36)}`;
      const plotId = `plot-super-${Date.now().toString(36)}`;
      const nestedAn: AnalysisNode = {
        id: anId,
        name: `Nested ${nested.groups.length <= 2 ? 't-test' : '1-Way ANOVA'}`,
        sourceId: nestedId,
        spec: {
          kind: 'nested_model',
          method: nested.groups.length <= 2 ? 'nested_t' : 'nested_one_way_anova',
          postHoc: nested.groups.length > 2 ? { method: 'tukey', family: 'all_pairs', alpha: 0.05 } : undefined,
          alpha: 0.05,
        },
        enabled: true,
      };
      const superPlot = createDefaultPlotSpec({
        id: plotId,
        name: `${srcTable.name} SuperPlot`,
        title: `${srcTable.name} (SuperPlot)`,
        sourceId: nestedId,
        kind: 'superplot',
        representation: 'superplot',
        analysisIds: [anId],
        yTitle: srcTable.yTitle,
      });
      return {
        workspace: withProv(
          {
            ...workspace,
            tables: [...workspace.tables, nested],
            analyses: [...workspace.analyses, nestedAn],
            plots: [...workspace.plots, superPlot],
          },
          `Converted "${srcTable.name}" to Nested table (${nBio} bio replicates) + SuperPlot`,
          plotId,
        ),
        focus: { section: 'graphs', id: plotId },
        message: 'Created Nested table, Nested ANOVA & SuperPlot',
      };
    }

    case 'switch_analysis_method': {
      const targetId = String(payload.analysisId ?? diagnostic.targetId);
      const nextMethod = String(payload.method ?? '');
      const nextAnalyses = workspace.analyses.map((a) => {
        if (a.id !== targetId) return a;
        if (a.spec.kind === 'two_sample_test' && nextMethod) {
          return {
            ...a,
            spec: { ...a.spec, method: nextMethod as typeof a.spec.method },
          };
        }
        if (a.spec.kind === 'one_way_anova' && nextMethod) {
          return {
            ...a,
            spec: {
              ...a.spec,
              method: nextMethod as typeof a.spec.method,
              postHoc:
                nextMethod === 'kruskal_wallis'
                  ? { method: 'dunn' as const, family: 'all_pairs' as const, alpha: a.spec.alpha ?? 0.05 }
                  : nextMethod === 'welch'
                    ? { method: 'games_howell' as const, family: 'all_pairs' as const, alpha: a.spec.alpha ?? 0.05 }
                    : a.spec.postHoc,
            },
          };
        }
        return a;
      });
      return {
        workspace: withProv({ ...workspace, analyses: nextAnalyses }, `Switched analysis to ${nextMethod}`, targetId),
        focus: { section: 'analyses', id: targetId },
        message: `Switched test method to ${nextMethod.replaceAll('_', ' ')}`,
      };
    }

    case 'constrain_parameter': {
      const targetId = String(payload.analysisId ?? diagnostic.targetId);
      const paramName = String(payload.parameter ?? 'Bottom');
      const val = Number(payload.value ?? 0);
      const nextAnalyses = workspace.analyses.map((a) => {
        if (a.id !== targetId || a.spec.kind !== 'nonlinear_regression') return a;
        return {
          ...a,
          spec: {
            ...a.spec,
            constraints: {
              ...(a.spec.constraints ?? {}),
              [paramName]: { mode: 'fixed' as const, value: val },
            },
          },
        };
      });
      return {
        workspace: withProv(
          { ...workspace, analyses: nextAnalyses },
          `Constrained ${paramName} = ${val}`,
          targetId,
        ),
        focus: { section: 'analyses', id: targetId },
        message: `Constrained ${paramName} = ${val}`,
      };
    }

    case 'switch_equation': {
      const targetId = String(payload.analysisId ?? diagnostic.targetId);
      const eq = (payload.equationId as EquationId) ?? 'log_inhibitor_4pl';
      const nextAnalyses = workspace.analyses.map((a) =>
        a.id === targetId && a.spec.kind === 'nonlinear_regression'
          ? { ...a, spec: { ...a.spec, equationId: eq } }
          : a,
      );
      return {
        workspace: withProv({ ...workspace, analyses: nextAnalyses }, `Switched curve model to ${eq}`, targetId),
        focus: { section: 'analyses', id: targetId },
        message: `Switched curve equation to ${eq}`,
      };
    }

    case 'apply_rout_exclusions': {
      const tableId = String(payload.tableId ?? '');
      const refs = (payload.cellRefs as CellRef[] | undefined) ?? [];
      if (!tableId || refs.length === 0) {
        return { workspace, message: 'No ROUT outlier cell references to exclude' };
      }
      const nextTables = workspace.tables.map((t) => {
        if (t.id !== tableId) return t;
        const newEx: CellExclusion[] = refs.map((cellRef, idx) => ({
          id: `ex-rout-${Date.now().toString(36)}-${idx}`,
          cellRef,
          active: true,
          source: 'rout',
          ruleDetail: 'ROUT outlier discovery',
          reason: 'Flagged by ROUT outlier detection',
          timestamp: now,
        }));
        return { ...t, exclusions: [...t.exclusions, ...newEx] };
      });
      return {
        workspace: withProv(
          { ...workspace, tables: nextTables },
          `Applied ${refs.length} non-destructive ROUT exclusion(s)`,
          tableId,
        ),
        message: `Excluded ${refs.length} ROUT outlier(s) non-destructively`,
      };
    }
  }
}

export interface StudioContextValue {
  // Core state
  workspace: SigCurveWorkspace;
  snapshot: ComputedWorkspaceSnapshot;
  resolvedTables: Record<string, DataTable>;
  computing: boolean;
  computeMs: number;
  activeFixtureId: string;

  // Navigation & selection
  section: StudioSection;
  activeId: string;
  setSelection: (section: StudioSection, id: string) => void;
  selectedElement: SelectedCanvasElement | null;
  setSelectedElement: (el: SelectedCanvasElement | null) => void;
  focusInspectorSection: (sec: InspectorSectionId) => void;
  focusedInspectorSection: InspectorSectionId | null;
  inspectorOpenMap: Record<string, boolean>;
  toggleInspectorSection: (key: string) => void;

  // Appearance & local preferences
  theme: ThemeMode;
  setTheme: (mode: ThemeMode) => void;
  fontPreset: FontPreset;
  setFontPreset: (preset: FontPreset) => void;
  cvdPreview: CvdSimulationMode;
  setCvdPreview: (mode: CvdSimulationMode) => void;
  dismissedGuardrails: ReadonlySet<string>;
  dismissGuardrail: (id: string) => void;

  // Modals, drawers, split view, assistant & toasts
  activeModal: ModalId;
  setActiveModal: (m: ModalId) => void;
  pendingImportPreview: DryRunImportPreview | null;
  setPendingImportPreview: (p: DryRunImportPreview | null) => void;
  openDrawer: 'none' | 'navigator' | 'inspector';
  setOpenDrawer: (d: 'none' | 'navigator' | 'inspector') => void;
  splitView: boolean;
  splitRatio: number;
  setSplitView: (next: boolean) => void;
  toggleSplitView: () => void;
  setSplitRatio: (ratio: number) => void;
  splitTable: DataTable | undefined;
  splitPlot: PlotSpec | undefined;
  assistantOpen: boolean;
  assistantTab: AssistantTab;
  openAssistant: (tab?: AssistantTab) => void;
  closeAssistant: () => void;
  toggleAssistant: () => void;
  agentFeed: readonly AgentFeedEntry[];
  agentPulseActive: boolean;
  lastReactiveEditAt: number;
  integrityAudit: StudyIntegrityAudit;
  toast: string | null;
  notify: (msg: string) => void;

  // Undo / Redo
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
  undo: () => void;
  redo: () => void;

  // Desktop & Live WS Sync
  isDesktop: boolean;
  strictOffline: boolean;
  toggleStrictOffline: (next: boolean) => Promise<void>;
  wsStatus: WsSyncState;
  wsLogs: readonly WsSyncLogEntry[];
  reconnectWs: () => void;
  syncWorkspaceToWs: () => boolean;

  // Workspace mutations
  loadFixture: (fixtureId: string) => void;
  replaceWorkspace: (
    next: SigCurveWorkspace,
    summary?: string,
    options?: {
      openSplitView?: boolean;
      focusSection?: StudioSection;
      focusId?: string;
    },
  ) => void;
  openInstrumentImport: (result: InstrumentImportResult) => void;
  renameWorkspace: (name: string) => void;
  commitWorkspace: (
    updater: (prev: SigCurveWorkspace) => SigCurveWorkspace,
    provenance?: { action: string; summary: string; targetId?: string },
    dirtyNodeIds?: string[],
  ) => void;

  // Domain helpers
  activeTable: DataTable | undefined;
  activeTransform: TransformNode | undefined;
  activeAnalysis: AnalysisNode | undefined;
  activePlot: PlotSpec | undefined;
  activeLayout: LayoutSpec | undefined;

  createTable: (kind: TableKind, name?: string) => void;
  updateTable: (tableId: string, updater: (t: DataTable) => DataTable, summary?: string) => void;
  toggleCellExclusion: (tableId: string, cellRef: CellRef, reason: string, source?: CellExclusion['source'], ruleDetail?: string) => void;
  addTransform: (sourceId: string) => void;
  updateTransform: (transformId: string, updater: (t: TransformNode) => TransformNode) => void;
  addAnalysis: (sourceId: string, name: string, spec: AnalysisSpec) => AnalysisNode;
  updateAnalysis: (analysisId: string, updater: (a: AnalysisNode) => AnalysisNode, summary?: string) => void;
  addPlot: (sourceId: string, options?: { analysisId?: string; name?: string }) => PlotSpec;
  updatePlot: (plotId: string, updater: (p: PlotSpec) => PlotSpec, summary?: string) => void;
  addLayout: (name?: string) => LayoutSpec;
  updateLayout: (layoutId: string, updater: (l: LayoutSpec) => LayoutSpec, summary?: string) => void;
  applyGuardrailFix: (diag: GuardrailDiagnostic) => void;
  runAutoAnalyze: (tableId?: string) => void;
  critiqueAndFixActivePlot: () => void;
  handleDropFiles: (files: FileList | File[]) => Promise<void>;

  // Style Copy (Format Copy/Apply), Clone Family, Linked Family Highlight & AI Subscription Patch
  copiedPlotStyle: Partial<PlotSpec> | null;
  copyPlotStyle: (plotId?: string) => void;
  applyCopiedPlotStyle: (target: string | 'all') => void;
  cloneFamilyTemplate: (tableId: string) => CloneFamilyResult | null;
  hoveredFamilyIds: ReadonlySet<string>;
  setHoveredEntity: (id: string | null) => void;
  applyAiPatchText: (rawText: string) => ApplyAiPatchOutcome;
}

const StudioContext = createContext<StudioContextValue | null>(null);

function pickInitialSelection(ws: SigCurveWorkspace): { section: StudioSection; id: string } {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const layoutParam = params.get('layout');
    if (layoutParam && ws.layouts.some((l) => l.id === layoutParam)) {
      return { section: 'layouts', id: layoutParam };
    }
    const plotParam = params.get('plot');
    if (plotParam && ws.plots.some((p) => p.id === plotParam)) {
      return { section: 'graphs', id: plotParam };
    }
    if (params.get('embed') === 'notion') {
      if (ws.layouts[0]) return { section: 'layouts', id: ws.layouts[0].id };
      if (ws.plots[0]) return { section: 'graphs', id: ws.plots[0].id };
    }
  }
  if (ws.plots[0]) return { section: 'graphs', id: ws.plots[0].id };
  if (ws.tables[0]) return { section: 'tables', id: ws.tables[0].id };
  if (ws.analyses[0]) return { section: 'analyses', id: ws.analyses[0].id };
  if (ws.layouts[0]) return { section: 'layouts', id: ws.layouts[0].id };
  return { section: 'tables', id: '' };
}

function formatInstrumentImportToast(result: InstrumentImportResult): string {
  if (result.autoExcludedCount <= 0) {
    return `Imported ${result.displayName} → Instant Plot`;
  }
  const activeDetails = result.workspace.tables.flatMap((t) =>
    t.exclusions.filter((ex) => ex.active).map((ex) => `${ex.ruleDetail ?? ''} ${ex.reason}`),
  );
  const joined = activeDetails.join(' | ');
  let flagKind = `QC flag${result.autoExcludedCount === 1 ? '' : 's'}`;
  if (/out of range|too low|too high/i.test(joined)) {
    flagKind = 'Out-of-Range';
  } else if (/ovrflw|\bover\b|overflow|saturation|\*{4,}/i.test(joined)) {
    flagKind = 'overflow';
  } else if (/undetermined|\bn\/a\b|nan/i.test(joined)) {
    flagKind = 'Undetermined';
  } else if (/out of focus/i.test(joined)) {
    flagKind = 'Out-of-Focus';
  } else if (/alert|degraded|rin/i.test(joined)) {
    flagKind = 'QC alert';
  }
  return `Imported ${result.displayName} → Instant Plot (${result.autoExcludedCount} ${flagKind} excluded)`;
}

function isExplicitWorkspaceOrPrismFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return (
    lower.endsWith('.sigcurve.json') ||
    lower.endsWith('.sigcurve') ||
    lower.endsWith('.json') ||
    lower.endsWith('.pzfx') ||
    lower.endsWith('.prism')
  );
}

function loadInitialWorkspace(): { workspace: SigCurveWorkspace; fixtureId: string } {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const fixtureParam = params.get('fixture');
    if (fixtureParam && STUDIO_FIXTURES.some((f) => f.id === fixtureParam)) {
      return { workspace: buildStudioFixture(fixtureParam), fixtureId: fixtureParam };
    }
    if (params.get('embed') !== 'notion') {
      const saved = readStorage(STORAGE_WS_KEY);
      if (saved) {
        const parsed = safeDeserializeWorkspace(saved);
        if (parsed.success && parsed.data.tables.length > 0) {
          return { workspace: parsed.data, fixtureId: 'custom' };
        }
      }
    }
  }
  return { workspace: buildStudioFixture('showcase-multipanel'), fixtureId: 'showcase-multipanel' };
}

export function StudioProvider({
  children,
  initialWorkspace,
}: {
  children: ReactNode;
  initialWorkspace?: SigCurveWorkspace;
}) {
  const initial = useMemo(() => {
    if (initialWorkspace) return { workspace: initialWorkspace, fixtureId: 'custom' };
    return loadInitialWorkspace();
  }, [initialWorkspace]);

  const initialEval = useMemo(
    () => evaluateWorkspace(initial.workspace, { generateMethods: true }),
    [initial.workspace],
  );

  const [workspace, setWorkspace] = useState<SigCurveWorkspace>(initial.workspace);
  const [activeFixtureId, setActiveFixtureId] = useState<string>(initial.fixtureId);
  const [snapshot, setSnapshot] = useState<ComputedWorkspaceSnapshot>(initialEval.snapshot);
  const [resolvedTables, setResolvedTables] = useState<Record<string, DataTable>>(initialEval.resolvedTables);
  const [computing, setComputing] = useState(false);
  const [computeMs, setComputeMs] = useState(0);

  const initSel = useMemo(() => pickInitialSelection(initial.workspace), [initial.workspace]);
  const [section, setSection] = useState<StudioSection>(initSel.section);
  const [activeId, setActiveId] = useState<string>(initSel.id);
  const [selectedElement, setSelectedElement] = useState<SelectedCanvasElement | null>(null);
  const [focusedInspectorSection, setFocusedInspectorSection] = useState<InspectorSectionId | null>(null);

  const [past, setPast] = useState<SigCurveWorkspace[]>([]);
  const [future, setFuture] = useState<SigCurveWorkspace[]>([]);

  const [theme, setThemeState] = useState<ThemeMode>(() => getInitialTheme());
  const [fontPreset, setFontPresetState] = useState<FontPreset>(() => getInitialFontPreset());
  const [cvdPreview, setCvdPreview] = useState<CvdSimulationMode>('none');
  const [dismissedGuardrails, setDismissedGuardrails] = useState<Set<string>>(() => new Set());

  const [inspectorOpenMap, setInspectorOpenMap] = useState<Record<string, boolean>>(() => {
    try {
      const raw = readStorage(STORAGE_INSPECTOR_KEY);
      if (raw) return JSON.parse(raw) as Record<string, boolean>;
    } catch {
      // ignore
    }
    return {
      'plot:representation': true,
      'plot:error_bars': true,
      'plot:palette': true,
      'plot:x_axis': false,
      'plot:y_axis': false,
      'plot:curve': true,
      'plot:brackets': false,
      'plot:legend': false,
      'plot:annotations': false,
      'plot:title': false,
      'plot:export': true,
      'layout:layout': true,
      'layout:export': true,
      'table:table_meta': true,
      'table:exclusions': true,
      'analysis:analysis_params': true,
    };
  });

  const [activeModal, setActiveModal] = useState<ModalId>(null);
  const [pendingImportPreview, setPendingImportPreview] = useState<DryRunImportPreview | null>(null);
  const [openDrawer, setOpenDrawer] = useState<'none' | 'navigator' | 'inspector'>('none');
  const [splitView, setSplitViewState] = useState<boolean>(() => getInitialSplitView());
  const [splitRatio, setSplitRatioState] = useState<number>(() => getInitialSplitRatio());
  const [assistantOpen, setAssistantOpen] = useState<boolean>(false);
  const [assistantTab, setAssistantTab] = useState<AssistantTab>('auto-analyze');
  const [agentFeed, setAgentFeed] = useState<AgentFeedEntry[]>([]);
  const [agentPulseActive, setAgentPulseActive] = useState<boolean>(false);
  const [lastReactiveEditAt, setLastReactiveEditAt] = useState<number>(0);
  const [copiedPlotStyle, setCopiedPlotStyle] = useState<Partial<PlotSpec> | null>(null);
  const [hoveredEntityId, setHoveredEntity] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const agentPulseTimerRef = useRef<number | null>(null);
  const agentFeedSeqRef = useRef<number>(0);

  const isDesktop = isDesktopRuntime();
  const [strictOffline, setStrictOfflineState] = useState<boolean>(true);
  const [wsStatus, setWsStatus] = useState<WsSyncState>('disconnected');
  const [wsLogs, setWsLogs] = useState<WsSyncLogEntry[]>([]);
  const wsClientRef = useRef<SigCurveWsSyncClient | null>(null);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const pushAgentFeed = useCallback((tool: string, summary: string, timestamp?: string) => {
    const entry: AgentFeedEntry = {
      id: `agent-${Date.now()}-${agentFeedSeqRef.current++}`,
      tool,
      summary,
      timestamp: timestamp ?? new Date().toISOString(),
    };
    setAgentFeed((prev) => [entry, ...prev].slice(0, MAX_AGENT_FEED));
    setAgentPulseActive(true);
    if (typeof window !== 'undefined') {
      if (agentPulseTimerRef.current !== null) window.clearTimeout(agentPulseTimerRef.current);
      agentPulseTimerRef.current = window.setTimeout(() => {
        setAgentPulseActive(false);
        agentPulseTimerRef.current = null;
      }, 3400);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (agentPulseTimerRef.current !== null) window.clearTimeout(agentPulseTimerRef.current);
    };
  }, []);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (typeof window !== 'undefined') {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
    }
  }, []);

  const setTheme = useCallback((mode: ThemeMode) => {
    setThemeState(mode);
    writeStorage(STORAGE_THEME_KEY, mode);
    if (typeof document !== 'undefined') {
      document.documentElement.style.background = mode === 'dark' ? '#0c0c0e' : '#f4f4f2';
    }
  }, []);

  const setFontPreset = useCallback((preset: FontPreset) => {
    setFontPresetState(preset);
    writeStorage(STORAGE_FONT_KEY, preset);
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-font-preset', preset);
    }
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-font-preset', fontPreset);
      document.documentElement.style.background = theme === 'dark' ? '#0c0c0e' : '#f4f4f2';
    }
  }, [fontPreset, theme]);

  const runEvaluation = useCallback(
    (nextWs: SigCurveWorkspace, dirtyNodeIds?: string[]) => {
      setComputing(true);
      void computeClient
        .evaluate(nextWs, {
          previousSnapshot: dirtyNodeIds ? snapshotRef.current : undefined,
          dirtyNodeIds,
        })
        .then((res) => {
          if (!res) return;
          setSnapshot(res.snapshot);
          setResolvedTables(res.resolvedTables);
          setComputeMs(res.elapsedMs);
          setComputing(false);
        })
        .catch((err) => {
          setComputing(false);
          notify(`Compute error: ${err instanceof Error ? err.message : String(err)}`);
        });
    },
    [notify],
  );

  // Persist workspace to localStorage (debounced 400ms, skipped in Notion embed mode)
  useEffect(() => {
    if (typeof window === 'undefined' || isNotionEmbedMode()) return;
    const id = window.setTimeout(() => {
      try {
        writeStorage(STORAGE_WS_KEY, serializeWorkspace(workspace, { stripComputedSnapshot: true, pretty: false }));
      } catch {
        // Ignore storage errors
      }
    }, 400);
    return () => window.clearTimeout(id);
  }, [workspace]);

  // Desktop strict-offline & opened-files watcher
  useEffect(() => {
    if (!isDesktop) return;
    void getStrictOffline()
      .then((val) => setStrictOfflineState(val))
      .catch(() => {});

    return watchDesktopOpenedFiles(
      (entries) => {
        void (async () => {
          for (const entry of entries) {
            const { name, bytes } = await readOpenedDesktopFile(entry);
            if (!isExplicitWorkspaceOrPrismFile(name)) {
              const detected = detectInstrumentFile(bytes, name);
              if (detected && detected.matched && detected.confidence >= 0.7) {
                const imported = importInstrumentToWorkspace(bytes, name, detected.instrumentId);
                setWorkspace(imported.workspace);
                setPast([]);
                setFuture([]);
                setActiveFixtureId('custom');
                if (imported.workspace.computedSnapshot) {
                  setSnapshot(imported.workspace.computedSnapshot);
                }
                setResolvedTables(
                  Object.fromEntries(imported.workspace.tables.map((t) => [t.id, t])),
                );
                setSection('graphs');
                setActiveId(imported.primaryPlotId || imported.workspace.plots[0]?.id || '');
                setSplitViewState(true);
                writeStorage(STORAGE_SPLIT_VIEW_KEY, 'true');
                runEvaluation(imported.workspace);
                notify(formatInstrumentImportToast(imported));
                continue;
              }
            }
            const preview = previewImportFile(name, bytes);
            const ws = buildWorkspaceFromPreview(preview);
            setWorkspace(ws);
            setPast([]);
            setFuture([]);
            setActiveFixtureId('custom');
            const sel = pickInitialSelection(ws);
            setSection(sel.section);
            setActiveId(sel.id);
            runEvaluation(ws);
            notify(`Opened ${name}`);
          }
        })().catch((e) => notify(`Failed to open file: ${String(e)}`));
      },
      (warn) => notify(warn),
    );
  }, [isDesktop, notify, runEvaluation]);

  // Live localhost :47841 WS canvas sync client (disabled in frameless Notion embed)
  useEffect(() => {
    if (typeof window === 'undefined' || isNotionEmbedMode()) return;
    const isLocalHost =
      isDesktop ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname === 'tauri.localhost';
    if (!isLocalHost) return;

    const client = new SigCurveWsSyncClient(DEFAULT_WS_BRIDGE_URL, {
      onStatusChange: (st) => setWsStatus(st),
      onWorkspaceReceived: (incoming, source) => {
        setPast((p) => [...p.slice(-(MAX_UNDO_HISTORY - 1)), workspaceRef.current]);
        setFuture([]);
        setWorkspace(incoming);
        setActiveFixtureId('custom');
        runEvaluation(incoming);
        const latestProv = incoming.provenance[incoming.provenance.length - 1];
        const toolLabel = latestProv?.action || source || 'mcp_sync';
        const feedSummary = latestProv?.summary || `Synced workspace "${incoming.name}" from ${source}`;
        pushAgentFeed(toolLabel, feedSummary, latestProv?.timestamp);
        notify(`Live sync received from ${source}`);
      },
      onSelectNode: ({ section: sec, id }) => {
        if (
          sec &&
          (sec === 'tables' || sec === 'transforms' || sec === 'analyses' || sec === 'graphs' || sec === 'layouts') &&
          id
        ) {
          setSection(sec);
          setActiveId(id);
          pushAgentFeed('focus_node', `Focused ${sec} · ${id}`);
        }
      },
      onLog: (entry) => {
        setWsLogs((prev) => [entry, ...prev].slice(0, 60));
        if (
          entry.direction === 'in' &&
          entry.eventType !== 'workspace_sync' &&
          entry.eventType !== 'workspace' &&
          entry.eventType !== 'select' &&
          entry.eventType !== 'select_node'
        ) {
          pushAgentFeed(entry.eventType, entry.summary, entry.timestamp);
        }
      },
    });
    wsClientRef.current = client;
    client.connect();
    return () => {
      client.dispose();
      wsClientRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDesktop]);

  const setSelection = useCallback((nextSection: StudioSection, id: string) => {
    setSection(nextSection);
    setActiveId(id);
    setSelectedElement(null);
    setOpenDrawer('none');
  }, []);

  const toggleInspectorSection = useCallback((key: string) => {
    setInspectorOpenMap((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      writeStorage(STORAGE_INSPECTOR_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const focusInspectorSection = useCallback(
    (sec: InspectorSectionId) => {
      const prefix =
        section === 'graphs'
          ? 'plot'
          : section === 'layouts'
            ? 'layout'
            : section === 'analyses'
              ? 'analysis'
              : 'table';
      const key = `${prefix}:${sec}`;
      setInspectorOpenMap((prev) => {
        const next = { ...prev, [key]: true };
        writeStorage(STORAGE_INSPECTOR_KEY, JSON.stringify(next));
        return next;
      });
      setFocusedInspectorSection(sec);
      // On narrow viewports, slide open the inspector drawer when double-clicking a plot element
      if (typeof window !== 'undefined' && window.innerWidth <= 1100) {
        setOpenDrawer('inspector');
      }
    },
    [section],
  );

  const commitWorkspace = useCallback(
    (
      updater: (prev: SigCurveWorkspace) => SigCurveWorkspace,
      provenance?: { action: string; summary: string; targetId?: string },
      dirtyNodeIds?: string[],
    ) => {
      setWorkspace((prev) => {
        const now = new Date().toISOString();
        let next = updater(prev);
        if (next === prev) return prev;
        if (provenance) {
          const entry: ProvenanceEntry = {
            id: `prov-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: now,
            actor: 'user',
            action: provenance.action,
            targetId: provenance.targetId,
            summary: provenance.summary,
          };
          next = { ...next, updatedAt: now, provenance: [...next.provenance, entry] };
        } else {
          next = { ...next, updatedAt: now };
        }
        setPast((p) => [...p.slice(-(MAX_UNDO_HISTORY - 1)), prev]);
        setFuture([]);
        runEvaluation(next, dirtyNodeIds);
        return next;
      });
    },
    [runEvaluation],
  );

  const undo = useCallback(() => {
    setPast((prevPast) => {
      if (prevPast.length === 0) return prevPast;
      const previous = prevPast[prevPast.length - 1];
      setFuture((f) => [workspace, ...f.slice(0, MAX_UNDO_HISTORY - 1)]);
      setWorkspace(previous);
      runEvaluation(previous);
      notify('Undid last change');
      return prevPast.slice(0, -1);
    });
  }, [workspace, runEvaluation, notify]);

  const redo = useCallback(() => {
    setFuture((prevFuture) => {
      if (prevFuture.length === 0) return prevFuture;
      const next = prevFuture[0];
      setPast((p) => [...p.slice(-(MAX_UNDO_HISTORY - 1)), workspace]);
      setWorkspace(next);
      runEvaluation(next);
      notify('Redid change');
      return prevFuture.slice(1);
    });
  }, [workspace, runEvaluation, notify]);

  const setSplitRatio = useCallback((ratio: number) => {
    const clamped = clampSplitRatio(ratio);
    setSplitRatioState(clamped);
    writeStorage(STORAGE_SPLIT_RATIO_KEY, String(clamped));
  }, []);

  const setSplitView = useCallback(
    (next: boolean) => {
      if (next) {
        const ws = workspaceRef.current;
        if (ws.tables.length === 0) {
          notify('Create or import a data table to open Split View');
          return;
        }
        // Auto-create a linked starter plot if workspace has a table but no plot yet
        if (ws.plots.length === 0) {
          const tbl = ws.tables[0];
          const starter = createStarterPlotForTable(tbl, 0);
          commitWorkspace(
            (prev) => ({ ...prev, plots: [...prev.plots, starter] }),
            { action: 'create_plot', targetId: starter.id, summary: `Created linked plot "${starter.name}" for Split View` },
          );
          setSection('graphs');
          setActiveId(starter.id);
        } else if (section !== 'tables' && section !== 'graphs') {
          setSection('graphs');
          setActiveId(ws.plots[0].id);
        }
      }
      setSplitViewState(next);
      writeStorage(STORAGE_SPLIT_VIEW_KEY, next ? 'true' : 'false');
    },
    [commitWorkspace, notify, section],
  );

  const toggleSplitView = useCallback(() => {
    setSplitView(!splitView);
    notify(!splitView ? 'Live Split View enabled (⌘\\)' : 'Closed Split View');
  }, [notify, setSplitView, splitView]);

  const openAssistant = useCallback((tab?: AssistantTab) => {
    if (tab) setAssistantTab(tab);
    setAssistantOpen(true);
    setOpenDrawer('none');
  }, []);

  const closeAssistant = useCallback(() => {
    setAssistantOpen(false);
  }, []);

  const toggleAssistant = useCallback(() => {
    setAssistantOpen((prev) => {
      const next = !prev;
      if (next) setOpenDrawer('none');
      return next;
    });
  }, []);

  // Global keyboard shortcuts: Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z, Cmd/Ctrl+1..5, Cmd/Ctrl+\, Shift+Cmd/Ctrl+A, Cmd/Ctrl+E, Escape
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        if (activeModal) {
          setActiveModal(null);
          return;
        }
        if (assistantOpen) {
          setAssistantOpen(false);
          return;
        }
        if (openDrawer !== 'none') {
          setOpenDrawer('none');
          return;
        }
      }

      if (e.key === '?' && !inEditable && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setActiveModal((prev) => (prev === 'help-guide' ? null : 'help-guide'));
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;

      // Cmd/Ctrl + \ -> Toggle Live Side-by-Side Split View
      if ((e.key === '\\' || e.code === 'Backslash') && !e.shiftKey && !e.altKey) {
        if (!activeModal) {
          e.preventDefault();
          toggleSplitView();
        }
        return;
      }

      // Shift + Cmd/Ctrl + A -> Toggle AI Science Assistant / Reviewer #2 Drawer
      if (e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        toggleAssistant();
        return;
      }

      // Cmd/Ctrl + E -> Open Multi-ELN Hub (Notion / Obsidian / Benchling / eLabFTW / Quarto / LaTeX)
      if (!inEditable && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setActiveModal((prev) => (prev === 'notion' ? null : 'notion'));
        return;
      }

      if (!inEditable && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (!inEditable && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }

      if (!inEditable && e.key >= '1' && e.key <= '5') {
        e.preventDefault();
        const idx = Number(e.key) - 1;
        const map: Array<{ sec: StudioSection; id: string | undefined }> = [
          { sec: 'tables', id: workspace.tables[0]?.id },
          { sec: 'transforms', id: workspace.transforms[0]?.id },
          { sec: 'analyses', id: workspace.analyses[0]?.id },
          { sec: 'graphs', id: workspace.plots[0]?.id },
          { sec: 'layouts', id: workspace.layouts[0]?.id },
        ];
        const chosen = map[idx];
        if (chosen) {
          setSection(chosen.sec);
          if (chosen.id) setActiveId(chosen.id);
        }
      }
    };
    const onToggleSplitEvent = () => toggleSplitView();
    const onOpenAssistantEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tab?: AssistantTab }>).detail;
      openAssistant(detail?.tab);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('sigcurve:toggle-split-view', onToggleSplitEvent);
    window.addEventListener('sigcurve:open-assistant', onOpenAssistantEvent);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('sigcurve:toggle-split-view', onToggleSplitEvent);
      window.removeEventListener('sigcurve:open-assistant', onOpenAssistantEvent);
    };
  }, [activeModal, assistantOpen, openDrawer, undo, redo, workspace, toggleSplitView, toggleAssistant, openAssistant]);

  const loadFixture = useCallback(
    (fixtureId: string) => {
      const next = buildStudioFixture(fixtureId);
      setPast((p) => [...p.slice(-(MAX_UNDO_HISTORY - 1)), workspace]);
      setFuture([]);
      setWorkspace(next);
      setActiveFixtureId(fixtureId);
      setDismissedGuardrails(new Set());
      const sel = pickInitialSelection(next);
      setSection(sel.section);
      setActiveId(sel.id);
      setSelectedElement(null);
      runEvaluation(next);
      notify(`Loaded "${next.name}"`);
    },
    [workspace, runEvaluation, notify],
  );

  const replaceWorkspace = useCallback(
    (
      next: SigCurveWorkspace,
      summary?: string,
      options?: {
        openSplitView?: boolean;
        focusSection?: StudioSection;
        focusId?: string;
      },
    ) => {
      setPast((p) => [...p.slice(-(MAX_UNDO_HISTORY - 1)), workspace]);
      setFuture([]);
      setWorkspace(next);
      setActiveFixtureId('custom');
      setDismissedGuardrails(new Set());
      if (next.computedSnapshot) {
        setSnapshot(next.computedSnapshot);
      }
      setResolvedTables(Object.fromEntries(next.tables.map((t) => [t.id, t])));
      const sel =
        options?.focusSection && options?.focusId
          ? { section: options.focusSection, id: options.focusId }
          : pickInitialSelection(next);
      setSection(sel.section);
      setActiveId(sel.id);
      setSelectedElement(null);
      if (options?.openSplitView && next.tables.length > 0) {
        setSplitViewState(true);
        writeStorage(STORAGE_SPLIT_VIEW_KEY, 'true');
      }
      runEvaluation(next);
      if (summary) notify(summary);
    },
    [workspace, runEvaluation, notify],
  );

  const openInstrumentImport = useCallback(
    (result: InstrumentImportResult) => {
      const targetPlotId = result.primaryPlotId || result.workspace.plots[0]?.id;
      const targetTableId = result.primaryTableId || result.workspace.tables[0]?.id;
      setPendingImportPreview(null);
      setActiveModal(null);
      replaceWorkspace(result.workspace, formatInstrumentImportToast(result), {
        openSplitView: true,
        focusSection: targetPlotId ? 'graphs' : 'tables',
        focusId: targetPlotId ?? targetTableId ?? '',
      });
    },
    [replaceWorkspace],
  );

  const renameWorkspace = useCallback(
    (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      commitWorkspace((prev) => ({ ...prev, name: trimmed }), {
        action: 'rename_workspace',
        summary: `Renamed workspace to "${trimmed}"`,
      });
    },
    [commitWorkspace],
  );

  const createTable = useCallback(
    (kind: TableKind, name?: string) => {
      const label = name?.trim() || `${kind.replaceAll('_', ' ').toUpperCase()} Table ${workspace.tables.length + 1}`;
      const tbl = createBlankTable(kind, label);
      commitWorkspace(
        (prev) => ({ ...prev, tables: [...prev.tables, tbl] }),
        { action: 'create_table', targetId: tbl.id, summary: `Created ${kind} table "${tbl.name}"` },
        [tbl.id],
      );
      setSelection('tables', tbl.id);
      notify(`Created table "${tbl.name}"`);
    },
    [workspace.tables.length, commitWorkspace, setSelection, notify],
  );

  const updateTable = useCallback(
    (tableId: string, updater: (t: DataTable) => DataTable, summary?: string) => {
      setLastReactiveEditAt((n) => n + 1);
      commitWorkspace(
        (prev) => ({
          ...prev,
          tables: prev.tables.map((t) => (t.id === tableId ? updater(t) : t)),
        }),
        summary ? { action: 'edit_table', targetId: tableId, summary } : undefined,
        [tableId],
      );
    },
    [commitWorkspace],
  );

  const toggleCellExclusion = useCallback(
    (
      tableId: string,
      cellRef: CellRef,
      reason: string,
      source: CellExclusion['source'] = 'manual',
      ruleDetail?: string,
    ) => {
      const now = new Date().toISOString();
      setLastReactiveEditAt((n) => n + 1);
      commitWorkspace(
        (prev) => ({
          ...prev,
          tables: prev.tables.map((t) => {
            if (t.id !== tableId) return t;
            const existingIdx = t.exclusions.findIndex(
              (ex) =>
                ex.cellRef.columnId === cellRef.columnId &&
                ex.cellRef.subcolumnIndex === cellRef.subcolumnIndex &&
                ex.cellRef.rowIndex === cellRef.rowIndex,
            );
            if (existingIdx >= 0) {
              const nextEx = t.exclusions.map((ex, i) =>
                i === existingIdx
                  ? {
                      ...ex,
                      active: !ex.active,
                      reason: reason || ex.reason,
                      timestamp: now,
                    }
                  : ex,
              );
              return { ...t, exclusions: nextEx };
            }
            const created: CellExclusion = {
              id: `ex-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
              cellRef,
              active: true,
              source,
              ruleDetail,
              reason: reason || 'Excluded by researcher',
              timestamp: now,
            };
            return { ...t, exclusions: [...t.exclusions, created] };
          }),
        }),
        {
          action: 'toggle_exclusion',
          targetId: tableId,
          summary: `Toggled non-destructive exclusion (${cellRef.columnId}[${cellRef.subcolumnIndex},${cellRef.rowIndex}]): ${reason}`,
        },
        [tableId],
      );
    },
    [commitWorkspace],
  );

  const addTransform = useCallback(
    (sourceId: string) => {
      const id = `tr-${Date.now().toString(36)}`;
      const node: TransformNode = {
        id,
        name: `Transform ${workspace.transforms.length + 1}`,
        sourceId,
        enabled: true,
        steps: [{ id: `step-${Date.now().toString(36)}`, kind: 'normalize_0_100', zeroDef: 'smallest_in_series', hundredDef: 'largest_in_series', outputScale: 'percent' }],
      };
      commitWorkspace(
        (prev) => ({ ...prev, transforms: [...prev.transforms, node] }),
        { action: 'create_transform', targetId: id, summary: `Created transform pipeline "${node.name}"` },
        [id],
      );
      setSelection('transforms', id);
      notify(`Created transform "${node.name}"`);
    },
    [workspace.transforms.length, commitWorkspace, setSelection, notify],
  );

  const updateTransform = useCallback(
    (transformId: string, updater: (t: TransformNode) => TransformNode) => {
      commitWorkspace(
        (prev) => ({
          ...prev,
          transforms: prev.transforms.map((t) => (t.id === transformId ? updater(t) : t)),
        }),
        { action: 'edit_transform', targetId: transformId, summary: `Updated transform ${transformId}` },
        [transformId],
      );
    },
    [commitWorkspace],
  );

  const addAnalysis = useCallback(
    (sourceId: string, name: string, spec: AnalysisSpec): AnalysisNode => {
      const node: AnalysisNode = {
        id: `an-${Date.now().toString(36)}`,
        name,
        sourceId,
        spec,
        enabled: true,
      };
      commitWorkspace(
        (prev) => ({ ...prev, analyses: [...prev.analyses, node] }),
        { action: 'create_analysis', targetId: node.id, summary: `Added analysis "${name}" (${spec.kind})` },
        [node.id],
      );
      setSelection('analyses', node.id);
      notify(`Ran "${name}"`);
      return node;
    },
    [commitWorkspace, setSelection, notify],
  );

  const updateAnalysis = useCallback(
    (analysisId: string, updater: (a: AnalysisNode) => AnalysisNode, summary?: string) => {
      commitWorkspace(
        (prev) => ({
          ...prev,
          analyses: prev.analyses.map((a) => (a.id === analysisId ? updater(a) : a)),
        }),
        summary ? { action: 'edit_analysis', targetId: analysisId, summary } : undefined,
        [analysisId],
      );
    },
    [commitWorkspace],
  );

  const addPlot = useCallback(
    (sourceId: string, options: { analysisId?: string; name?: string } = {}): PlotSpec => {
      const tbl = resolvedTables[sourceId] ?? workspace.tables.find((t) => t.id === sourceId) ?? workspace.tables[0];
      const base = tbl
        ? createStarterPlotForTable(tbl, workspace.plots.length)
        : createDefaultPlotSpec({
            id: `plot-${Date.now().toString(36)}`,
            name: `Graph ${workspace.plots.length + 1}`,
            sourceId,
            kind: 'column',
            representation: 'points_mean_sd',
          });
      const plot: PlotSpec = {
        ...base,
        id: `plot-${Date.now().toString(36)}`,
        name: options.name ?? base.name,
        analysisIds: options.analysisId ? [options.analysisId] : base.analysisIds,
      };
      commitWorkspace(
        (prev) => ({ ...prev, plots: [...prev.plots, plot] }),
        { action: 'create_plot', targetId: plot.id, summary: `Created graph "${plot.name}"` },
      );
      setSelection('graphs', plot.id);
      notify(`Created graph "${plot.name}"`);
      return plot;
    },
    [resolvedTables, workspace.tables, workspace.plots.length, commitWorkspace, setSelection, notify],
  );

  const updatePlot = useCallback(
    (plotId: string, updater: (p: PlotSpec) => PlotSpec, summary?: string) => {
      commitWorkspace(
        (prev) => ({
          ...prev,
          plots: prev.plots.map((p) => (p.id === plotId ? updater(p) : p)),
        }),
        summary ? { action: 'edit_plot', targetId: plotId, summary } : undefined,
      );
    },
    [commitWorkspace],
  );

  const addLayout = useCallback(
    (name?: string): LayoutSpec => {
      const id = `layout-${Date.now().toString(36)}`;
      const layout = createDefaultLayoutSpec({
        id,
        name: name ?? `Figure ${workspace.layouts.length + 1} (Nature 2-Col)`,
        journalPreset: 'nature-2col',
        widthMm: 183,
        heightMm: 80,
      });
      // Auto-populate up to 2 existing plots side by side
      const plots = workspace.plots.slice(0, 2);
      plots.forEach((pl, idx) => {
        layout.panels.push({
          id: `panel-${idx + 1}`,
          plotId: pl.id,
          xMm: 4 + idx * 89,
          yMm: 5,
          widthMm: 86,
          heightMm: 65,
        });
      });
      commitWorkspace(
        (prev) => ({ ...prev, layouts: [...prev.layouts, layout] }),
        { action: 'create_layout', targetId: id, summary: `Created multi-panel layout "${layout.name}"` },
      );
      setSelection('layouts', id);
      notify(`Created "${layout.name}"`);
      return layout;
    },
    [workspace.layouts.length, workspace.plots, commitWorkspace, setSelection, notify],
  );

  const updateLayout = useCallback(
    (layoutId: string, updater: (l: LayoutSpec) => LayoutSpec, summary?: string) => {
      commitWorkspace(
        (prev) => ({
          ...prev,
          layouts: prev.layouts.map((l) => (l.id === layoutId ? updater(l) : l)),
        }),
        summary ? { action: 'edit_layout', targetId: layoutId, summary } : undefined,
      );
    },
    [commitWorkspace],
  );

  const applyGuardrailFix = useCallback(
    (diag: GuardrailDiagnostic) => {
      const outcome = applyGuardrailFixToWorkspace(workspace, resolvedTables, diag);
      if (outcome.workspace !== workspace) {
        setPast((p) => [...p.slice(-(MAX_UNDO_HISTORY - 1)), workspace]);
        setFuture([]);
        setWorkspace(outcome.workspace);
        runEvaluation(outcome.workspace);
        if (outcome.focus) {
          setSection(outcome.focus.section);
          setActiveId(outcome.focus.id);
        }
      }
      notify(outcome.message);
    },
    [workspace, resolvedTables, runEvaluation, notify],
  );

  const handleDropFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      const first = list[0];
      try {
        const bytes = new Uint8Array(await first.arrayBuffer());
        if (!isExplicitWorkspaceOrPrismFile(first.name)) {
          const detected = detectInstrumentFile(bytes, first.name);
          if (detected && detected.matched && detected.confidence >= 0.7) {
            const imported = importInstrumentToWorkspace(bytes, first.name, detected.instrumentId);
            openInstrumentImport(imported);
            return;
          }
        }
        const preview = previewImportFile(first.name, bytes);
        setPendingImportPreview(preview);
        setActiveModal('import-wizard');
      } catch (err) {
        notify(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [notify, openInstrumentImport],
  );

  const toggleStrictOffline = useCallback(
    async (next: boolean) => {
      if (!isDesktop) return;
      const val = await setDesktopStrictOffline(next);
      setStrictOfflineState(val);
      notify(val ? 'Strict Offline Mode enabled' : 'Strict Offline Mode disabled (Notion API allowed)');
    },
    [isDesktop, notify],
  );

  const dismissGuardrail = useCallback((id: string) => {
    setDismissedGuardrails((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const reconnectWs = useCallback(() => {
    wsClientRef.current?.reconnectNow();
  }, []);

  const syncWorkspaceToWs = useCallback(() => {
    const ok = wsClientRef.current?.broadcastWorkspace(workspace) ?? false;
    notify(ok ? 'Synced workspace to localhost :47841' : 'WS bridge is not connected');
    return ok;
  }, [workspace, notify]);

  const activeTable = useMemo(() => {
    if (section === 'tables') return workspace.tables.find((t) => t.id === activeId) ?? workspace.tables[0];
    return undefined;
  }, [section, activeId, workspace.tables]);

  const activeTransform = useMemo(() => {
    if (section === 'transforms') return workspace.transforms.find((t) => t.id === activeId) ?? workspace.transforms[0];
    return undefined;
  }, [section, activeId, workspace.transforms]);

  const activeAnalysis = useMemo(() => {
    if (section === 'analyses') return workspace.analyses.find((a) => a.id === activeId) ?? workspace.analyses[0];
    return undefined;
  }, [section, activeId, workspace.analyses]);

  const activePlot = useMemo(() => {
    if (section === 'graphs') return workspace.plots.find((p) => p.id === activeId) ?? workspace.plots[0];
    return undefined;
  }, [section, activeId, workspace.plots]);

  const activeLayout = useMemo(() => {
    if (section === 'layouts') return workspace.layouts.find((l) => l.id === activeId) ?? workspace.layouts[0];
    return undefined;
  }, [section, activeId, workspace.layouts]);

  const { splitTable, splitPlot } = useMemo(() => {
    if (section === 'tables') {
      const tbl = workspace.tables.find((t) => t.id === activeId) ?? workspace.tables[0];
      const plt = tbl ? findLinkedPlotForTable(workspace, tbl.id) : workspace.plots[0];
      return { splitTable: tbl, splitPlot: plt };
    }
    const plt = workspace.plots.find((p) => p.id === activeId) ?? workspace.plots[0];
    const tbl = plt ? resolveRootTableForSource(workspace, plt.sourceId) : workspace.tables[0];
    return { splitTable: tbl, splitPlot: plt };
  }, [section, activeId, workspace]);

  const integrityAudit = useMemo<StudyIntegrityAudit>(
    () => auditStudyIntegrity(workspace),
    [workspace],
  );

  const hoveredFamilyIds = useMemo<ReadonlySet<string>>(
    () => computeLinkedFamilyIds(workspace, hoveredEntityId),
    [workspace, hoveredEntityId],
  );

  const copyPlotStyle = useCallback(
    (plotId?: string) => {
      const ws = workspaceRef.current;
      const sourcePlot =
        (plotId ? ws.plots.find((p) => p.id === plotId) : undefined) ??
        (section === 'graphs' ? ws.plots.find((p) => p.id === activeId) : undefined) ??
        splitPlot ??
        ws.plots[0];
      if (!sourcePlot) {
        notify('Create or select a graph to copy its style');
        return;
      }
      setCopiedPlotStyle(extractPlotStyle(sourcePlot));
      notify(`Style Copy: copied style from "${sourcePlot.name}"`);
    },
    [section, activeId, splitPlot, notify],
  );

  const applyCopiedPlotStyle = useCallback(
    (target: string | 'all') => {
      if (!copiedPlotStyle) {
        notify('Copy a graph style first (Style Copy)');
        return;
      }
      const ws = workspaceRef.current;
      if (ws.plots.length === 0) {
        notify('No graphs in workspace to style');
        return;
      }
      if (target === 'all') {
        const count = ws.plots.length;
        commitWorkspace(
          (prev) => ({
            ...prev,
            plots: prev.plots.map((p) => applyPlotStylePatch(p, copiedPlotStyle)),
          }),
          {
            action: 'style_copy',
            summary: `Style Copy: applied style to all ${count} graph${count === 1 ? '' : 's'}`,
          },
        );
        notify(`Style Copy: applied style to all ${count} graph${count === 1 ? '' : 's'}`);
        return;
      }
      const targetPlot = ws.plots.find((p) => p.id === target);
      if (!targetPlot) {
        notify('Target graph not found');
        return;
      }
      commitWorkspace(
        (prev) => ({
          ...prev,
          plots: prev.plots.map((p) => (p.id === target ? applyPlotStylePatch(p, copiedPlotStyle) : p)),
        }),
        {
          action: 'style_copy',
          targetId: target,
          summary: `Style Copy: applied style to "${targetPlot.name}"`,
        },
      );
      notify(`Style Copy: applied style to "${targetPlot.name}"`);
    },
    [copiedPlotStyle, commitWorkspace, notify],
  );

  const cloneFamilyTemplate = useCallback(
    (tableId: string): CloneFamilyResult | null => {
      const ws = workspaceRef.current;
      const cloned = cloneFamilyTemplateInWorkspace(ws, tableId);
      if (!cloned) {
        notify('Select a data table to clone its Prism family');
        return null;
      }
      const dirtyIds = [
        cloned.result.tableId,
        ...cloned.result.transformIds,
        ...cloned.result.analysisIds,
      ];
      commitWorkspace(
        () => cloned.workspace,
        {
          action: 'clone_family_template',
          targetId: cloned.result.tableId,
          summary: `Cloned family template from "${cloned.sourceTableName}" (${cloned.result.analysisIds.length} analyses, ${cloned.result.plotIds.length} graphs)`,
        },
        dirtyIds,
      );
      setSelection('tables', cloned.result.tableId);
      const aCount = cloned.result.analysisIds.length;
      const pCount = cloned.result.plotIds.length;
      notify(
        `Cloned "${cloned.sourceTableName}" family (+1 table, +${aCount} analysis${aCount === 1 ? '' : 'es'}, +${pCount} graph${pCount === 1 ? '' : 's'})`,
      );
      return cloned.result;
    },
    [commitWorkspace, setSelection, notify],
  );

  const applyAiPatchText = useCallback(
    (rawText: string): ApplyAiPatchOutcome => {
      const ws = workspaceRef.current;
      const parsed = safeParseAiPatchResponse(rawText);
      if (!parsed.ok) {
        notify(`AI patch rejected: ${parsed.error}`);
        return { ok: false, summary: parsed.error, appliedActions: [], error: parsed.error };
      }
      try {
        const applied = applyAiPatchToWorkspace(ws, parsed.patch);
        const alreadyLoggedProv = applied.workspace.provenance.length > ws.provenance.length;
        commitWorkspace(
          () => applied.workspace,
          alreadyLoggedProv
            ? undefined
            : {
                action: 'apply_ai_patch',
                summary: applied.summary,
              },
        );
        pushAgentFeed('ai_patch', applied.summary);
        notify(applied.summary);
        return {
          ok: true,
          summary: applied.summary,
          appliedActions: applied.appliedActions,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        notify(`AI patch failed: ${msg}`);
        return { ok: false, summary: msg, appliedActions: [], error: msg };
      }
    },
    [commitWorkspace, pushAgentFeed, notify],
  );

  const runAutoAnalyze = useCallback(
    (tableId?: string) => {
      const ws = workspaceRef.current;
      const targetTable =
        (tableId ? ws.tables.find((t) => t.id === tableId) : undefined) ??
        (section === 'tables'
          ? ws.tables.find((t) => t.id === activeId)
          : undefined) ??
        splitTable ??
        ws.tables[0];
      if (!targetTable) {
        setActiveModal('new-table');
        notify('Create or import a data table first');
        return;
      }
      try {
        const plan = autoAnalyzeTable(ws, targetTable.id);
        commitWorkspace((prev) => plan.applyToWorkspace(prev));
        setSelection('graphs', plan.optimalPlotSpec.id);
        notify(`Auto-Analyzed "${targetTable.name}": ${plan.analysisName}`);
      } catch (err) {
        notify(`Auto-Analyze failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [section, activeId, splitTable, commitWorkspace, setSelection, notify],
  );

  const critiqueAndFixActivePlot = useCallback(() => {
    const ws = workspaceRef.current;
    const targetPlot =
      (section === 'graphs' ? ws.plots.find((p) => p.id === activeId) : undefined) ??
      splitPlot ??
      ws.plots[0];
    if (!targetPlot) {
      notify('Create a publication plot first to critique');
      return;
    }
    const sourceTbl =
      resolvedTables[targetPlot.sourceId] ??
      ws.tables.find((t) => t.id === targetPlot.sourceId) ??
      ws.tables[0];
    if (!sourceTbl) {
      notify('No data table linked to the active plot');
      return;
    }
    const linked: AnalysisResult[] = [];
    for (const id of targetPlot.analysisIds) {
      const res = snapshotRef.current.results[id];
      if (res) linked.push(res);
    }
    if (linked.length === 0) {
      for (const an of ws.analyses) {
        if (an.sourceId === targetPlot.sourceId && snapshotRef.current.results[an.id]) {
          linked.push(snapshotRef.current.results[an.id]);
        }
      }
    }
    const scene = buildPlotScene(targetPlot, sourceTbl, linked);
    const critique = proposeFigureCritique(targetPlot, scene, linked);
    if (critique.issues.length === 0) {
      openAssistant('reviewer');
      notify(`Figure passed critique (${critique.score}/100 · Grade ${critique.grade})`);
      return;
    }
    updatePlot(
      targetPlot.id,
      (p) => critique.applyCritiqueFixes(p),
      `Applied ${critique.issues.length} figure critique fix(es)`,
    );
    setSelection('graphs', targetPlot.id);
    notify(
      `Fixed ${critique.issues.length} figure issue${critique.issues.length === 1 ? '' : 's'} (was ${critique.score}/100)`,
    );
  }, [section, activeId, splitPlot, resolvedTables, updatePlot, setSelection, openAssistant, notify]);

  const value = useMemo<StudioContextValue>(
    () => ({
      workspace,
      snapshot,
      resolvedTables,
      computing,
      computeMs,
      activeFixtureId,
      section,
      activeId,
      setSelection,
      selectedElement,
      setSelectedElement,
      focusInspectorSection,
      focusedInspectorSection,
      inspectorOpenMap,
      toggleInspectorSection,
      theme,
      setTheme,
      fontPreset,
      setFontPreset,
      cvdPreview,
      setCvdPreview,
      dismissedGuardrails,
      dismissGuardrail,
      activeModal,
      setActiveModal,
      pendingImportPreview,
      setPendingImportPreview,
      openDrawer,
      setOpenDrawer,
      splitView,
      splitRatio,
      setSplitView,
      toggleSplitView,
      setSplitRatio,
      splitTable,
      splitPlot,
      assistantOpen,
      assistantTab,
      openAssistant,
      closeAssistant,
      toggleAssistant,
      agentFeed,
      agentPulseActive,
      lastReactiveEditAt,
      integrityAudit,
      toast,
      notify,
      canUndo: past.length > 0,
      canRedo: future.length > 0,
      undoCount: past.length,
      redoCount: future.length,
      undo,
      redo,
      isDesktop,
      strictOffline,
      toggleStrictOffline,
      wsStatus,
      wsLogs,
      reconnectWs,
      syncWorkspaceToWs,
      loadFixture,
      replaceWorkspace,
      openInstrumentImport,
      renameWorkspace,
      commitWorkspace,
      activeTable,
      activeTransform,
      activeAnalysis,
      activePlot,
      activeLayout,
      createTable,
      updateTable,
      toggleCellExclusion,
      addTransform,
      updateTransform,
      addAnalysis,
      updateAnalysis,
      addPlot,
      updatePlot,
      addLayout,
      updateLayout,
      applyGuardrailFix,
      runAutoAnalyze,
      critiqueAndFixActivePlot,
      handleDropFiles,
      copiedPlotStyle,
      copyPlotStyle,
      applyCopiedPlotStyle,
      cloneFamilyTemplate,
      hoveredFamilyIds,
      setHoveredEntity,
      applyAiPatchText,
    }),
    [
      workspace,
      snapshot,
      resolvedTables,
      computing,
      computeMs,
      activeFixtureId,
      section,
      activeId,
      setSelection,
      selectedElement,
      focusInspectorSection,
      focusedInspectorSection,
      inspectorOpenMap,
      toggleInspectorSection,
      theme,
      setTheme,
      fontPreset,
      setFontPreset,
      cvdPreview,
      dismissedGuardrails,
      dismissGuardrail,
      activeModal,
      pendingImportPreview,
      openDrawer,
      splitView,
      splitRatio,
      setSplitView,
      toggleSplitView,
      setSplitRatio,
      splitTable,
      splitPlot,
      assistantOpen,
      assistantTab,
      openAssistant,
      closeAssistant,
      toggleAssistant,
      agentFeed,
      agentPulseActive,
      lastReactiveEditAt,
      integrityAudit,
      toast,
      notify,
      past.length,
      future.length,
      undo,
      redo,
      isDesktop,
      strictOffline,
      toggleStrictOffline,
      wsStatus,
      wsLogs,
      reconnectWs,
      syncWorkspaceToWs,
      loadFixture,
      replaceWorkspace,
      openInstrumentImport,
      renameWorkspace,
      commitWorkspace,
      activeTable,
      activeTransform,
      activeAnalysis,
      activePlot,
      activeLayout,
      createTable,
      updateTable,
      toggleCellExclusion,
      addTransform,
      updateTransform,
      addAnalysis,
      updateAnalysis,
      addPlot,
      updatePlot,
      addLayout,
      updateLayout,
      applyGuardrailFix,
      runAutoAnalyze,
      critiqueAndFixActivePlot,
      handleDropFiles,
      copiedPlotStyle,
      copyPlotStyle,
      applyCopiedPlotStyle,
      cloneFamilyTemplate,
      hoveredFamilyIds,
      applyAiPatchText,
    ],
  );

  return <StudioContext.Provider value={value}>{children}</StudioContext.Provider>;
}

export function useStudio(): StudioContextValue {
  const ctx = useContext(StudioContext);
  if (!ctx) throw new Error('useStudio must be used inside StudioProvider');
  return ctx;
}
