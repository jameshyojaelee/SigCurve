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
  classifyProvenanceEntry,
  computeRawDataSha256,
  computeTransformsSha256,
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  evaluateWorkspace,
  lockWorkspaceSnapshot,
  proposeFigureCritique,
  summarizeWorkspaceReproducibility,
  unlockWorkspaceSnapshot,
  type AnalysisNode,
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
  type ProvenanceChannel,
  type ProvenanceEntry,
  type ProvenanceScope,
  type SigCurveWorkspace,
  type StudyIntegrityAudit,
  type SubcolumnFormat,
  type TableKind,
  type TransformNode,
  type WorkspaceReproducibilitySummary,
} from '@sigcurve/stat-core';
import {
  applyAiPatchToWorkspace,
  BIOSUITE_BROADCAST_CHANNEL,
  decodeSuiteHandoffHash,
  detectInstrumentFile,
  exportSceneToPdf,
  exportSceneToSvg,
  getWorkspaceHandoffMeta,
  importDoseResponseSyncV2ToWorkspace,
  importInstrumentToWorkspace,
  extractWorkspaceRawInputSha256s,
  importSuiteHandoffToWorkspace,
  importSuperPlotSyncV2ToWorkspace,
  safeDeserializeWorkspace,
  safeParseAiPatchResponse,
  serializeWorkspace,
  SuiteHandoffPayloadSchema,
  type ImportSuiteHandoffResult,
  type InstrumentImportResult,
  type SuiteHandoffPayload,
  type WorkspaceHandoffMeta,
} from '@sigcurve/stat-data';
import { computeClient } from '../workers/computeClient';
import {
  checkLatestReleaseDesktop,
  consumeOsiHandoff,
  createOsiHandoff,
  getOsiHost,
  getStrictOffline,
  getWsBridgeAuthToken,
  isDesktopRuntime,
  isOsiMobileHost,
  isStandaloneDesktopRuntime,
  installSignedUpdateDesktop,
  listenOsiEvent,
  openReleaseUrlDesktop,
  pickOsiFiles,
  readOpenedDesktopFile,
  readOsiVaultBytes,
  saveOrShareFileOsi,
  setOsiPlatformStrictOffline,
  setStrictOffline as setDesktopStrictOffline,
  triggerOsiHaptic,
  watchDesktopOpenedFiles,
  writeOsiHandoffToDesktopVault,
  type OsiHandoffReceivedEvent,
  type OsiOpenFileEvent,
} from './desktopBridge';
import {
  checkForUpdates,
  isUpdateDismissed,
  readCheckUpdatesOnStartup,
  readDismissedUpdateVersion,
  recordUpdateCheckTimestamp,
  shouldRunScheduledUpdateCheck,
  SIGCURVE_APP_VERSION,
  SIGCURVE_DOWNLOAD_PAGE_URL,
  writeCheckUpdatesOnStartup,
  writeDismissedUpdateVersion,
  type ReleaseInfo,
  type UpdateCheckResult,
  type UpdateCheckStatus,
} from './updateChecker';
import { buildStudioFixture, STUDIO_FIXTURES } from './fixtures';
import {
  buildFigureProvenanceMetadata,
  buildWorkspaceFromPreview,
  createStarterPlotForTable,
  previewImportFile,
  slugFilename,
  tryParseSuiteHandoffJson,
  type DryRunImportPreview,
} from './importers';
import {
  DEFAULT_WS_BRIDGE_URL,
  SigCurveWsSyncClient,
  type ConnectedMcpAgent,
  type WsSyncLogEntry,
  type WsSyncState,
} from './wsSync';
import {
  buildResolvedLayoutScene,
  buildResolvedPlotScene,
  resolvePlotLinkedResults,
} from './plotScene';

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
  | 'help-guide'
  | 'guide-book';

export interface CloneFamilyResult {
  tableId: string;
  transformIds: string[];
  analysisIds: string[];
  plotIds: string[];
}

export interface CreateTableOptions {
  prefillSampleData?: boolean;
  replicateCount?: number;
  subcolumnFormat?: Exclude<SubcolumnFormat, 'mean_ci_n'>;
}

export interface TableMetadataPatch {
  xTitle?: string;
  xUnits?: string;
  yTitle?: string;
  yUnits?: string;
  timeTitle?: string;
  timeUnits?: string;
  valueTitle?: string;
  valueUnits?: string;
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
const STORAGE_STRICT_OFFLINE_KEY = 'sigcurve:strict-offline:v1';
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

function collectDerivedSourceIds(ws: SigCurveWorkspace, rootSourceId: string): Set<string> {
  const ids = new Set<string>([rootSourceId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const tr of ws.transforms) {
      if (ids.has(tr.sourceId) && !ids.has(tr.id)) {
        ids.add(tr.id);
        grew = true;
      }
    }
  }
  return ids;
}

function resolveRootTableForSourceStrict(ws: SigCurveWorkspace, sourceId: string): DataTable | undefined {
  const direct = ws.tables.find((t) => t.id === sourceId);
  if (direct) return direct;
  let curId = sourceId;
  const visited = new Set<string>();
  while (!visited.has(curId)) {
    visited.add(curId);
    const tr = ws.transforms.find((t) => t.id === curId);
    if (!tr) break;
    const tbl = ws.tables.find((t) => t.id === tr.sourceId);
    if (tbl) return tbl;
    curId = tr.sourceId;
  }
  return undefined;
}

function resolveRootTableForSource(ws: SigCurveWorkspace, sourceId: string): DataTable | undefined {
  return resolveRootTableForSourceStrict(ws, sourceId) ?? ws.tables[0];
}

function findStrictLinkedPlotForTable(ws: SigCurveWorkspace, tableId: string): PlotSpec | undefined {
  const direct = ws.plots.find((p) => p.sourceId === tableId);
  if (direct) return direct;
  const derivedIds = collectDerivedSourceIds(ws, tableId);
  return ws.plots.find((p) => derivedIds.has(p.sourceId));
}

function findLinkedPlotForTable(ws: SigCurveWorkspace, tableId: string): PlotSpec | undefined {
  return findStrictLinkedPlotForTable(ws, tableId) ?? ws.plots[0];
}

function findStrictLinkedAnalysisForSource(
  ws: SigCurveWorkspace,
  sourceId: string,
  rootTableId?: string,
): AnalysisNode | undefined {
  const direct = ws.analyses.find((a) => a.sourceId === sourceId);
  if (direct) return direct;
  if (rootTableId) {
    const derivedIds = collectDerivedSourceIds(ws, rootTableId);
    return ws.analyses.find((a) => derivedIds.has(a.sourceId));
  }
  return undefined;
}

export interface StudioContextTargets {
  /** Primary data source ID (table or transform) matching the active view. */
  sourceId: string | undefined;
  /** Active or linked root DataTable (falls back to tables[0] only when nothing is active). */
  table: DataTable | undefined;
  /** Active or strictly linked PlotSpec for the active table/source (no cross-table mismatch). */
  linkedPlot: PlotSpec | undefined;
  /** Best plot to act on (linkedPlot, or plots[0] if no linked plot exists). */
  plot: PlotSpec | undefined;
  /** Active or strictly linked AnalysisNode for the active table/source. */
  linkedAnalysis: AnalysisNode | undefined;
  /** Best analysis to navigate to (linkedAnalysis, or analyses[0]). */
  analysis: AnalysisNode | undefined;
  /** Active or first LayoutSpec. */
  layout: LayoutSpec | undefined;
}

/**
 * Resolve the active table, plot, analysis, and sourceId consistently across all 5 Studio
 * sections and Split View, eliminating stale `[0]` cross-table mismatches.
 */
export function resolveStudioContextTargets(ctx: {
  workspace: SigCurveWorkspace;
  section: StudioSection;
  activeId: string;
  activeTable?: DataTable;
  activeTransform?: TransformNode;
  activeAnalysis?: AnalysisNode;
  activePlot?: PlotSpec;
  activeLayout?: LayoutSpec;
  splitView?: boolean;
  splitTable?: DataTable;
  splitPlot?: PlotSpec;
}): StudioContextTargets {
  const { workspace } = ctx;
  const layout = ctx.activeLayout ?? workspace.layouts[0];

  if (ctx.section === 'graphs') {
    const plot =
      ctx.activePlot ??
      workspace.plots.find((p) => p.id === ctx.activeId) ??
      workspace.plots[0];
    const sourceId = plot?.sourceId;
    const table = sourceId
      ? resolveRootTableForSourceStrict(workspace, sourceId)
      : workspace.tables[0];
    const linkedAnalysis = plot
      ? (workspace.analyses.find((a) => plot.analysisIds.includes(a.id)) ??
        findStrictLinkedAnalysisForSource(workspace, plot.sourceId, table?.id))
      : undefined;
    return {
      sourceId,
      table: table ?? workspace.tables[0],
      linkedPlot: plot,
      plot,
      linkedAnalysis,
      analysis: linkedAnalysis ?? workspace.analyses[0],
      layout,
    };
  }

  if (ctx.section === 'tables') {
    const table =
      ctx.activeTable ??
      workspace.tables.find((t) => t.id === ctx.activeId) ??
      workspace.tables[0];
    const sourceId = table?.id;
    const strictPlot = table ? findStrictLinkedPlotForTable(workspace, table.id) : undefined;
    const splitMatchedPlot =
      ctx.splitView && ctx.splitPlot && table
        ? resolveRootTableForSourceStrict(workspace, ctx.splitPlot.sourceId)?.id === table.id
          ? ctx.splitPlot
          : undefined
        : undefined;
    const linkedPlot = splitMatchedPlot ?? strictPlot;
    const linkedAnalysis = table
      ? findStrictLinkedAnalysisForSource(workspace, table.id, table.id)
      : undefined;
    return {
      sourceId,
      table,
      linkedPlot,
      plot: linkedPlot ?? (ctx.splitView ? ctx.splitPlot : undefined) ?? workspace.plots[0],
      linkedAnalysis,
      analysis: linkedAnalysis ?? workspace.analyses[0],
      layout,
    };
  }

  if (ctx.section === 'transforms') {
    const tr =
      ctx.activeTransform ??
      workspace.transforms.find((t) => t.id === ctx.activeId) ??
      workspace.transforms[0];
    const sourceId = tr?.id;
    const table = tr ? resolveRootTableForSourceStrict(workspace, tr.id) : workspace.tables[0];
    const linkedPlot = tr
      ? (workspace.plots.find((p) => p.sourceId === tr.id) ??
        (table ? findStrictLinkedPlotForTable(workspace, table.id) : undefined))
      : undefined;
    const linkedAnalysis = tr
      ? findStrictLinkedAnalysisForSource(workspace, tr.id, table?.id)
      : undefined;
    return {
      sourceId: sourceId ?? table?.id,
      table: table ?? workspace.tables[0],
      linkedPlot,
      plot: linkedPlot ?? workspace.plots[0],
      linkedAnalysis,
      analysis: linkedAnalysis ?? workspace.analyses[0],
      layout,
    };
  }

  if (ctx.section === 'analyses') {
    const an =
      ctx.activeAnalysis ??
      workspace.analyses.find((a) => a.id === ctx.activeId) ??
      workspace.analyses[0];
    const sourceId = an?.sourceId;
    const table = sourceId
      ? resolveRootTableForSourceStrict(workspace, sourceId)
      : workspace.tables[0];
    const linkedPlot = an
      ? (workspace.plots.find((p) => p.analysisIds.includes(an.id)) ??
        workspace.plots.find((p) => p.sourceId === an.sourceId) ??
        (table ? findStrictLinkedPlotForTable(workspace, table.id) : undefined))
      : undefined;
    return {
      sourceId: sourceId ?? table?.id,
      table: table ?? workspace.tables[0],
      linkedPlot,
      plot: linkedPlot ?? workspace.plots[0],
      linkedAnalysis: an,
      analysis: an ?? workspace.analyses[0],
      layout,
    };
  }

  // Layouts section: anchor on the active layout's first panel plot when available
  const panelPlot = layout?.panels[0]
    ? workspace.plots.find((p) => p.id === layout.panels[0]!.plotId)
    : undefined;
  const sourceId = panelPlot?.sourceId;
  const table = sourceId
    ? resolveRootTableForSourceStrict(workspace, sourceId)
    : workspace.tables[0];
  const linkedAnalysis = panelPlot
    ? (workspace.analyses.find((a) => panelPlot.analysisIds.includes(a.id)) ??
      findStrictLinkedAnalysisForSource(workspace, panelPlot.sourceId, table?.id))
    : undefined;
  return {
    sourceId: sourceId ?? table?.id,
    table: table ?? workspace.tables[0],
    linkedPlot: panelPlot,
    plot: panelPlot ?? workspace.plots[0],
    linkedAnalysis,
    analysis: linkedAnalysis ?? workspace.analyses[0],
    layout,
  };
}

function selectionExistsInWorkspace(
  ws: SigCurveWorkspace,
  sec: StudioSection,
  id: string,
): boolean {
  if (!id) return false;
  switch (sec) {
    case 'tables':
      return ws.tables.some((t) => t.id === id);
    case 'transforms':
      return ws.transforms.some((t) => t.id === id);
    case 'analyses':
      return ws.analyses.some((a) => a.id === id);
    case 'graphs':
      return ws.plots.some((p) => p.id === id);
    case 'layouts':
      return ws.layouts.some((l) => l.id === id);
  }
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
            color: src.color ?? ss.color,
            symbol: src.symbol ?? ss.symbol,
            lineStyle: src.lineStyle ?? ss.lineStyle,
            lineWidthPt: src.lineWidthPt ?? ss.lineWidthPt,
            symbolSizePt: src.symbolSizePt ?? ss.symbolSizePt,
            fillOpacity: src.fillOpacity ?? ss.fillOpacity,
            fillPattern: src.fillPattern ?? ss.fillPattern,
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
          scale: style.xAxis.scale ?? plot.xAxis.scale,
          showGrid: style.xAxis.showGrid ?? plot.xAxis.showGrid,
          showMinorTicks: style.xAxis.showMinorTicks ?? plot.xAxis.showMinorTicks,
          tickFormat: style.xAxis.tickFormat ?? plot.xAxis.tickFormat,
        }
      : plot.xAxis,
    yAxis: style.yAxis
      ? {
          ...plot.yAxis,
          scale: style.yAxis.scale ?? plot.yAxis.scale,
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

function clearTableYData(table: DataTable): DataTable {
  switch (table.kind) {
    case 'xy':
      return {
        ...table,
        series: table.series.map((ser) => ({
          ...ser,
          subcolumns: ser.subcolumns.map((sc) => sc.map(() => null)),
        })),
      };
    case 'column':
      return {
        ...table,
        columns: table.columns.map((c) => ({ ...c, values: c.values.map(() => null) })),
      };
    case 'grouped':
      return {
        ...table,
        groups: table.groups.map((g) => ({
          ...g,
          subcolumns: g.subcolumns.map((sc) => sc.map(() => null)),
        })),
      };
    case 'nested':
      return {
        ...table,
        groups: table.groups.map((g) => ({
          ...g,
          replicates: g.replicates.map((r) => ({ ...r, values: r.values.map(() => null) })),
        })),
      };
    case 'contingency':
      return {
        ...table,
        columns: table.columns.map((c) => ({ ...c, counts: c.counts.map(() => null) })),
      };
    case 'survival':
      return {
        ...table,
        arms: table.arms.map((a) => ({
          ...a,
          times: a.times.map(() => null),
          status: a.status.map(() => null),
        })),
      };
    case 'parts_of_whole':
      return {
        ...table,
        slices: table.slices.map((sl) => ({ ...sl, value: null })),
      };
    case 'multiple_variables':
      return {
        ...table,
        columns: table.columns.map((c) =>
          c.kind === 'numeric' ? { ...c, values: c.values.map(() => null) } : c,
        ),
      };
  }
}

export function cloneFamilyTemplateInWorkspace(
  workspace: SigCurveWorkspace,
  tableId: string,
  options: { clearYData?: boolean } = {},
): { workspace: SigCurveWorkspace; result: CloneFamilyResult; sourceTableName: string } | null {
  const srcTable = workspace.tables.find((t) => t.id === tableId);
  if (!srcTable) return null;

  const clearY = Boolean(options.clearYData);
  const labelTag = clearY ? 'Template' : 'Copy';
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
  const idMap = new Map<string, string>();

  const newTableId = `${srcTable.id}-clone-${suffix}`;
  idMap.set(srcTable.id, newTableId);

  const rawClonedTable: DataTable = {
    ...deepCloneJson(srcTable),
    id: newTableId,
    name: `${srcTable.name} (${labelTag})`,
    exclusions: [],
  };
  const clonedTable: DataTable = clearY ? clearTableYData(rawClonedTable) : rawClonedTable;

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

export type SuiteHandoffChannel = 'ws' | 'broadcast' | 'url-hash' | 'file';

export interface ExtractedUrlHandoff {
  raw: string;
  source: 'hash' | 'search';
  cleanedRelativeUrl: string;
}

/**
 * Inspect a browser Location-like object (`pathname`, `search`, `hash`) for a
 * `#handoff=z1....` or `?handoff=z1....` live handoff parameter and compute the
 * clean replacement URL with the handoff token stripped.
 */
export function extractSuiteHandoffFromLocation(loc: {
  pathname?: string;
  search?: string;
  hash?: string;
}): ExtractedUrlHandoff | null {
  const pathname = loc.pathname || '/';
  const search = loc.search || '';
  const hash = loc.hash || '';

  const rawHash = hash.replace(/^#/, '');
  if (rawHash) {
    const hashParams = new URLSearchParams(rawHash);
    if (hashParams.has('handoff') && (hashParams.get('handoff') ?? '').trim().length > 0) {
      return {
        raw: hash,
        source: 'hash',
        cleanedRelativeUrl: `${pathname}${search}`,
      };
    }
  }

  if (search) {
    const searchParams = new URLSearchParams(search);
    const paramVal = searchParams.get('handoff');
    if (paramVal && paramVal.trim().length > 0) {
      searchParams.delete('handoff');
      const nextSearch = searchParams.toString();
      return {
        raw: search,
        source: 'search',
        cleanedRelativeUrl: `${pathname}${nextSearch ? `?${nextSearch}` : ''}${hash}`,
      };
    }
  }

  return null;
}

export function formatSuiteHandoffToast(result: ImportSuiteHandoffResult): string {
  if (result.mode === 'updated') {
    return `Synced live from ${result.sourceApp} (plot styles preserved)`;
  }
  return `Received live handoff from ${result.sourceApp} — ${result.tablesCount} table${result.tablesCount === 1 ? '' : 's'} plotted`;
}

export function isNotionEmbedMode(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('embed') === 'notion';
}

export function createBlankTable(
  kind: TableKind,
  name: string,
  options: CreateTableOptions = {},
): DataTable {
  const id = `tbl-${kind}-${Date.now().toString(36)}`;
  const prefill = Boolean(options.prefillSampleData);
  const repCount = Math.max(1, Math.min(6, Math.round(options.replicateCount ?? 3)));
  const subFmt: Exclude<SubcolumnFormat, 'mean_ci_n'> = options.subcolumnFormat ?? 'replicates';
  const isSummary = subFmt !== 'replicates';
  const effectiveSubCount = isSummary ? 3 : repCount;
  const subLabels =
    subFmt === 'mean_sd_n'
      ? ['Mean', 'SD', 'N']
      : subFmt === 'mean_sem_n'
        ? ['Mean', 'SEM', 'N']
        : Array.from({ length: repCount }, (_, i) => `Rep ${i + 1}`);

  switch (kind) {
    case 'xy': {
      if (prefill) {
        const sampleX = [-9, -8, -7, -6, -5, -4];
        const sampleSubs = isSummary
          ? [
              [5, 12.7, 48.3, 86, 97, 99],
              [1.0, 2.1, 3.5, 2.0, 1.0, 1.0],
              [3, 3, 3, 3, 3, 3],
            ]
          : Array.from({ length: repCount }, (_, idx) => {
              const offsets = [0, 1.5, -1.2, 0.8, -0.7, 1.1];
              const delta = offsets[idx % offsets.length];
              return [5, 12, 48, 86, 97, 99].map((v) => Math.round((v + delta) * 10) / 10);
            });
        return {
          id,
          name,
          kind: 'xy',
          xTitle: 'Log₁₀ [Dose]',
          xUnits: 'M',
          xFormat: 'numbers',
          xValues: sampleX,
          yTitle: 'Response',
          yUnits: '%',
          subcolumnFormat: subFmt,
          subcolumnCount: effectiveSubCount,
          series: [
            {
              id: 'series-1',
              name: 'Compound A',
              subcolumns: sampleSubs,
              subcolumnLabels: subLabels,
            },
          ],
          exclusions: [],
        };
      }
      return {
        id,
        name,
        kind: 'xy',
        xTitle: 'X',
        xFormat: 'numbers',
        xValues: Array.from({ length: 6 }, () => null),
        yTitle: 'Y',
        subcolumnFormat: subFmt,
        subcolumnCount: effectiveSubCount,
        series: [
          {
            id: 'series-1',
            name: 'Group A',
            subcolumns: Array.from({ length: effectiveSubCount }, () =>
              Array.from({ length: 6 }, () => null),
            ),
            subcolumnLabels: subLabels,
          },
          {
            id: 'series-2',
            name: 'Group B',
            subcolumns: Array.from({ length: effectiveSubCount }, () =>
              Array.from({ length: 6 }, () => null),
            ),
            subcolumnLabels: subLabels,
          },
        ],
        exclusions: [],
      };
    }

    case 'column':
      return {
        id,
        name,
        kind: 'column',
        yTitle: prefill ? 'Response' : 'Y',
        columns: prefill
          ? [
              { id: 'col-ctrl', name: 'Control', values: [10.2, 11.4, 9.8, 10.6, 11.1] },
              { id: 'col-treat', name: 'Treated', values: [16.4, 15.9, 17.2, 16.1, 15.6] },
            ]
          : [
              { id: 'col-1', name: 'Group A', values: Array.from({ length: 6 }, () => null) },
              { id: 'col-2', name: 'Group B', values: Array.from({ length: 6 }, () => null) },
            ],
        exclusions: [],
      };

    case 'grouped': {
      if (prefill) {
        const vehSubs = isSummary
          ? [
              [1.0, 1.1, 1.2],
              [0.1, 0.1, 0.1],
              [3, 3, 3],
            ]
          : Array.from({ length: repCount }, (_, i) => [
              Math.round((1.0 + (i - 1) * 0.08) * 100) / 100,
              Math.round((1.1 + (i - 1) * 0.08) * 100) / 100,
              Math.round((1.2 + (i - 1) * 0.08) * 100) / 100,
            ]);
        const drugSubs = isSummary
          ? [
              [1.0, 2.4, 3.8],
              [0.1, 0.2, 0.25],
              [3, 3, 3],
            ]
          : Array.from({ length: repCount }, (_, i) => [
              Math.round((1.0 + (i - 1) * 0.08) * 100) / 100,
              Math.round((2.4 + (i - 1) * 0.15) * 100) / 100,
              Math.round((3.8 + (i - 1) * 0.2) * 100) / 100,
            ]);
        return {
          id,
          name,
          kind: 'grouped',
          rowFactorName: 'Timepoint',
          columnFactorName: 'Treatment',
          yTitle: 'Signal',
          rowLabels: ['Baseline', '24 h', '48 h'],
          subcolumnFormat: subFmt,
          subcolumnCount: effectiveSubCount,
          groups: [
            { id: 'grp-veh', name: 'Vehicle', subcolumns: vehSubs, subcolumnLabels: subLabels },
            { id: 'grp-drug', name: 'Drug', subcolumns: drugSubs, subcolumnLabels: subLabels },
          ],
          exclusions: [],
        };
      }
      return {
        id,
        name,
        kind: 'grouped',
        rowFactorName: 'Row Factor',
        columnFactorName: 'Column Factor',
        yTitle: 'Y',
        rowLabels: ['Row 1', 'Row 2', 'Row 3'],
        subcolumnFormat: subFmt,
        subcolumnCount: effectiveSubCount,
        groups: [
          {
            id: 'grp-1',
            name: 'Group A',
            subcolumns: Array.from({ length: effectiveSubCount }, () => [null, null, null]),
            subcolumnLabels: subLabels,
          },
          {
            id: 'grp-2',
            name: 'Group B',
            subcolumns: Array.from({ length: effectiveSubCount }, () => [null, null, null]),
            subcolumnLabels: subLabels,
          },
        ],
        exclusions: [],
      };
    }

    case 'nested': {
      if (prefill) {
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
              replicates: Array.from({ length: repCount }, (_, i) => ({
                id: `r-c${i + 1}`,
                name: `Donor ${i + 1}`,
                batchId: `Donor ${i + 1}`,
                values: [12.1 + i * 1.1, 13.4 + i * 0.9, 11.8 + i * 1.0, 12.9 + i * 0.8].map(
                  (v) => Math.round(v * 10) / 10,
                ),
              })),
            },
            {
              id: 'ng-treat',
              name: 'Treated',
              replicates: Array.from({ length: repCount }, (_, i) => ({
                id: `r-t${i + 1}`,
                name: `Donor ${i + 1}`,
                batchId: `Donor ${i + 1}`,
                values: [21.4 + i * 1.2, 22.8 + i * 1.0, 20.9 + i * 1.1, 21.7 + i * 0.9].map(
                  (v) => Math.round(v * 10) / 10,
                ),
              })),
            },
          ],
          exclusions: [],
        };
      }
      return {
        id,
        name,
        kind: 'nested',
        yTitle: 'Y',
        groupFactorName: 'Condition',
        bioReplicateLabel: 'Donor',
        groups: [
          {
            id: 'ng-1',
            name: 'Group A',
            replicates: Array.from({ length: repCount }, (_, i) => ({
              id: `r-a${i + 1}`,
              name: `Donor ${i + 1}`,
              batchId: `Donor ${i + 1}`,
              values: [null, null, null, null],
            })),
          },
          {
            id: 'ng-2',
            name: 'Group B',
            replicates: Array.from({ length: repCount }, (_, i) => ({
              id: `r-b${i + 1}`,
              name: `Donor ${i + 1}`,
              batchId: `Donor ${i + 1}`,
              values: [null, null, null, null],
            })),
          },
        ],
        exclusions: [],
      };
    }

    case 'contingency':
      return {
        id,
        name,
        kind: 'contingency',
        rowFactorName: prefill ? 'Treatment' : 'Row',
        columnFactorName: prefill ? 'Outcome' : 'Column',
        rowLabels: prefill ? ['Control', 'Treated'] : ['Row 1', 'Row 2'],
        columns: prefill
          ? [
              { id: 'c-pos', name: 'Responder', counts: [8, 22] },
              { id: 'c-neg', name: 'Non-Responder', counts: [24, 10] },
            ]
          : [
              { id: 'c-1', name: 'Col A', counts: [null, null] },
              { id: 'c-2', name: 'Col B', counts: [null, null] },
            ],
        exclusions: [],
      };

    case 'survival':
      return {
        id,
        name,
        kind: 'survival',
        timeTitle: 'Time',
        timeUnits: prefill ? 'days' : undefined,
        arms: prefill
          ? [
              { id: 'arm-ctrl', name: 'Control', times: [12, 18, 21, 25, 30, 34], status: [1, 1, 0, 1, 1, 1] },
              { id: 'arm-tx', name: 'Therapy', times: [24, 32, 40, 48, 55, 60], status: [1, 0, 1, 0, 1, 0] },
            ]
          : [
              { id: 'arm-1', name: 'Group A', times: Array.from({ length: 6 }, () => null), status: Array.from({ length: 6 }, () => null) },
              { id: 'arm-2', name: 'Group B', times: Array.from({ length: 6 }, () => null), status: Array.from({ length: 6 }, () => null) },
            ],
        exclusions: [],
      };

    case 'parts_of_whole':
      return {
        id,
        name,
        kind: 'parts_of_whole',
        valueTitle: prefill ? 'Fraction' : 'Value',
        valueUnits: prefill ? '%' : undefined,
        slices: prefill
          ? [
              { id: 'sl-1', label: 'T cells', value: 48 },
              { id: 'sl-2', label: 'B cells', value: 22 },
              { id: 'sl-3', label: 'NK cells', value: 14 },
              { id: 'sl-4', label: 'Monocytes', value: 16 },
            ]
          : [
              { id: 'sl-1', label: '', value: null },
              { id: 'sl-2', label: '', value: null },
              { id: 'sl-3', label: '', value: null },
              { id: 'sl-4', label: '', value: null },
            ],
        exclusions: [],
      };

    case 'multiple_variables':
      return {
        id,
        name,
        kind: 'multiple_variables',
        columns: prefill
          ? [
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
            ]
          : [
              { id: 'mv-id', name: 'Sample', kind: 'id', values: Array.from({ length: 6 }, () => null) },
              { id: 'mv-grp', name: 'Group', kind: 'categorical', values: Array.from({ length: 6 }, () => null) },
              { id: 'mv-x1', name: 'Var 1', kind: 'numeric', values: Array.from({ length: 6 }, () => null) },
              { id: 'mv-x2', name: 'Var 2', kind: 'numeric', values: Array.from({ length: 6 }, () => null) },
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
  setSelection: (
    section: StudioSection,
    id: string,
    options?: { preserveSelectedElement?: boolean },
  ) => void;
  selectedElement: SelectedCanvasElement | null;
  setSelectedElement: (el: SelectedCanvasElement | null) => void;
  focusInspectorSection: (sec: InspectorSectionId, sectionOverride?: StudioSection) => void;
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
  snapshotFresh: boolean;
  evaluationFailed: boolean;
  reproducibilitySummary: WorkspaceReproducibilitySummary;
  lockStudySnapshot: (note?: string) => void;
  unlockStudySnapshot: () => void;
  toast: string | null;
  notify: (msg: string) => void;

  // Undo / Redo
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
  undo: () => void;
  redo: () => void;

  // Desktop, OSI Mobile Host & Live WS Sync
  isDesktop: boolean;
  isOsiMobile: boolean;
  strictOffline: boolean;
  toggleStrictOffline: (next: boolean) => Promise<void>;
  sendFigureToFigSmith: () => Promise<boolean>;
  shareActiveFigure: () => Promise<boolean>;
  importFilesWithOsiPicker: () => Promise<boolean>;
  appVersion: string;
  updateStatus: UpdateCheckStatus;
  availableRelease: ReleaseInfo | null;
  updateError: string | null;
  updateLastCheckedAt: string | null;
  checkUpdatesOnStartup: boolean;
  dismissedUpdateVersion: string | null;
  hasVisibleUpdateBanner: boolean;
  setCheckUpdatesOnStartup: (enabled: boolean) => void;
  checkForUpdatesNow: () => Promise<UpdateCheckResult>;
  dismissUpdateVersion: (version: string) => void;
  openUpdateUrl: (url: string) => Promise<void>;
  wsStatus: WsSyncState;
  wsLogs: readonly WsSyncLogEntry[];
  connectedAgents: readonly ConnectedMcpAgent[];
  activeAgentLabel: string | null;
  reconnectWs: () => void;
  syncWorkspaceToWs: () => boolean;
  handoffMeta: WorkspaceHandoffMeta | null;
  receiveSuiteHandoff: (
    payload: SuiteHandoffPayload,
    channel?: SuiteHandoffChannel,
  ) => ImportSuiteHandoffResult;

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
    provenance?: {
      action: string;
      summary: string;
      targetId?: string;
      actor?: ProvenanceEntry['actor'];
      scope?: ProvenanceScope;
      channel?: ProvenanceChannel;
      details?: Record<string, unknown>;
    },
    dirtyNodeIds?: string[],
    options?: { coalesceKey?: string },
  ) => void;

  // Domain helpers
  activeTable: DataTable | undefined;
  activeTransform: TransformNode | undefined;
  activeAnalysis: AnalysisNode | undefined;
  activePlot: PlotSpec | undefined;
  activeLayout: LayoutSpec | undefined;

  createTable: (kind: TableKind, name?: string, options?: CreateTableOptions) => void;
  updateTable: (tableId: string, updater: (t: DataTable) => DataTable, summary?: string) => void;
  updateTableMetadata: (tableId: string, patch: TableMetadataPatch) => void;
  renameTableColumn: (
    tableId: string,
    target: { columnId: string; subcolumnIndex?: number; level: 'group' | 'sub' },
    newName: string,
  ) => void;
  deleteTable: (tableId: string) => void;
  toggleCellExclusion: (tableId: string, cellRef: CellRef, reason: string, source?: CellExclusion['source'], ruleDetail?: string) => void;
  addTransform: (sourceId: string) => void;
  updateTransform: (transformId: string, updater: (t: TransformNode) => TransformNode) => void;
  deleteTransform: (transformId: string) => void;
  addAnalysis: (sourceId: string, name: string, spec: AnalysisSpec) => AnalysisNode;
  updateAnalysis: (analysisId: string, updater: (a: AnalysisNode) => AnalysisNode, summary?: string) => void;
  updateAnalysisSpec: (
    analysisId: string,
    updater: (spec: AnalysisSpec) => AnalysisSpec,
    summary?: string,
  ) => void;
  deleteAnalysis: (analysisId: string) => void;
  addPlot: (sourceId: string, options?: { analysisId?: string; name?: string }) => PlotSpec;
  updatePlot: (plotId: string, updater: (p: PlotSpec) => PlotSpec, summary?: string) => void;
  deletePlot: (plotId: string) => void;
  addLayout: (name?: string) => LayoutSpec;
  updateLayout: (layoutId: string, updater: (l: LayoutSpec) => LayoutSpec, summary?: string) => void;
  deleteLayout: (layoutId: string) => void;
  renameEntity: (section: StudioSection, id: string, newName: string) => void;
  duplicateEntity: (section: StudioSection, id: string) => void;
  applyGuardrailFix: (diag: GuardrailDiagnostic) => void;
  runAutoAnalyze: (tableId?: string) => void;
  critiqueAndFixActivePlot: () => void;
  handleDropFiles: (files: FileList | File[]) => Promise<void>;

  // Style Copy (Format Copy/Apply), Clone Family, Linked Family Highlight & AI Subscription Patch
  copiedPlotStyle: Partial<PlotSpec> | null;
  copyPlotStyle: (plotId?: string) => void;
  applyCopiedPlotStyle: (target: string | 'all') => void;
  cloneFamilyTemplate: (tableId: string, options?: { clearYData?: boolean }) => CloneFamilyResult | null;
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
  const figure = ws.metadata?.powerPointFigure;
  if (typeof figure === 'string') {
    const layout = ws.layouts.find((l) => figure === `layout:${l.id}`);
    if (layout) return { section: 'layouts', id: layout.id };
    const plot = ws.plots.find((p) => figure === `graph:${p.id}`);
    if (plot) return { section: 'graphs', id: plot.id };
  }
  if (ws.plots[0]) return { section: 'graphs', id: ws.plots[0].id };
  if (ws.tables[0]) return { section: 'tables', id: ws.tables[0].id };
  if (ws.analyses[0]) return { section: 'analyses', id: ws.analyses[0].id };
  if (ws.layouts[0]) return { section: 'layouts', id: ws.layouts[0].id };
  return { section: 'tables', id: '' };
}

/**
 * A PowerPoint export marks the figure to open first. Use the mark once, then drop it, so later saves
 * and reloads do not keep jumping back to that figure.
 */
export function openWorkspaceSelection(ws: SigCurveWorkspace): {
  workspace: SigCurveWorkspace;
  selection: { section: StudioSection; id: string };
} {
  const selection = pickInitialSelection(ws);
  if (!ws.metadata || !('powerPointFigure' in ws.metadata)) return { workspace: ws, selection };
  const { powerPointFigure: _used, ...metadata } = ws.metadata;
  return { workspace: { ...ws, metadata }, selection };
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

interface InitialWorkspaceLoad {
  workspace: SigCurveWorkspace;
  fixtureId: string;
  bootHandoff?: {
    result: ImportSuiteHandoffResult;
    cleanedRelativeUrl: string;
  };
  bootHandoffError?: {
    message: string;
    cleanedRelativeUrl: string;
  };
}

function loadInitialWorkspace(): InitialWorkspaceLoad {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const isEmbed = params.get('embed') === 'notion';

    // Channel 3: One-click Web New-Tab `#handoff=z1.<base64url>` or `?handoff=z1.<base64url>`
    if (!isEmbed) {
      const extracted = extractSuiteHandoffFromLocation(window.location);
      if (extracted) {
        try {
          const payload = decodeSuiteHandoffHash(extracted.raw);
          const imported = importSuiteHandoffToWorkspace(payload);
          return {
            workspace: imported.workspace,
            fixtureId: 'custom',
            bootHandoff: {
              result: imported,
              cleanedRelativeUrl: extracted.cleanedRelativeUrl,
            },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const fallback = loadInitialWorkspaceWithoutHandoff(params, isEmbed);
          return {
            ...fallback,
            bootHandoffError: {
              message: msg,
              cleanedRelativeUrl: extracted.cleanedRelativeUrl,
            },
          };
        }
      }
    }

    return loadInitialWorkspaceWithoutHandoff(params, isEmbed);
  }
  return { workspace: buildStudioFixture('showcase-multipanel'), fixtureId: 'showcase-multipanel' };
}

function loadInitialWorkspaceWithoutHandoff(
  params: URLSearchParams,
  isEmbed: boolean,
): InitialWorkspaceLoad {
  const fixtureParam = params.get('fixture');
  if (fixtureParam && STUDIO_FIXTURES.some((f) => f.id === fixtureParam)) {
    return { workspace: buildStudioFixture(fixtureParam), fixtureId: fixtureParam };
  }
  if (!isEmbed) {
    const saved = readStorage(STORAGE_WS_KEY);
    if (saved) {
      const parsed = safeDeserializeWorkspace(saved);
      if (parsed.success && parsed.data.tables.length > 0) {
        return { workspace: parsed.data, fixtureId: 'custom' };
      }
      // Preserve unreadable workspace JSON in a recovery key before autosave can overwrite STORAGE_WS_KEY
      writeStorage(`${STORAGE_WS_KEY}:recovery`, saved);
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
  const { initial, initSel } = useMemo(() => {
    const loaded: InitialWorkspaceLoad = initialWorkspace
      ? { workspace: initialWorkspace, fixtureId: 'custom' }
      : loadInitialWorkspace();
    const opened = openWorkspaceSelection(loaded.workspace);
    return { initial: { ...loaded, workspace: opened.workspace }, initSel: opened.selection };
  }, [initialWorkspace]);

  const initialEval = useMemo(
    () => evaluateWorkspace(initial.workspace, { generateMethods: true }),
    [initial.workspace],
  );

  const [workspace, setWorkspace] = useState<SigCurveWorkspace>(initial.workspace);
  const [activeFixtureId, setActiveFixtureId] = useState<string>(initial.fixtureId);
  const [snapshot, setSnapshot] = useState<ComputedWorkspaceSnapshot>(initialEval.snapshot);
  const [snapshotSource, setSnapshotSource] = useState<{
    tables: SigCurveWorkspace['tables'];
    transforms: SigCurveWorkspace['transforms'];
    analyses: SigCurveWorkspace['analyses'];
  }>(() => ({
    tables: initial.workspace.tables,
    transforms: initial.workspace.transforms,
    analyses: initial.workspace.analyses,
  }));
  const [evaluationErrors, setEvaluationErrors] = useState<Record<string, string>>(
    initialEval.errors,
  );
  const [evaluationFailed, setEvaluationFailed] = useState(false);
  const [resolvedTables, setResolvedTables] = useState<Record<string, DataTable>>(initialEval.resolvedTables);
  const [computing, setComputing] = useState(false);
  const [computeMs, setComputeMs] = useState(0);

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
  const [splitView, setSplitViewState] = useState<boolean>(() =>
    initial.bootHandoff ? true : getInitialSplitView(),
  );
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

  const isOsiMobile = isOsiMobileHost();
  const isDesktop = isDesktopRuntime();
  const isStandaloneDesktop = isStandaloneDesktopRuntime();
  const [strictOffline, setStrictOfflineState] = useState<boolean>(() =>
    readStorage(STORAGE_STRICT_OFFLINE_KEY) === 'true',
  );
  const [desktopOfflineHydrated, setDesktopOfflineHydrated] = useState<boolean>(() => !isDesktop);
  const consumedHandoffIdsRef = useRef<Set<string>>(new Set());
  const snapshotFreshRef = useRef<boolean>(false);
  const [updateStatus, setUpdateStatus] = useState<UpdateCheckStatus>('idle');
  const [availableRelease, setAvailableRelease] = useState<ReleaseInfo | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateLastCheckedAt, setUpdateLastCheckedAt] = useState<string | null>(null);
  const [checkUpdatesOnStartup, setCheckUpdatesOnStartupState] = useState<boolean>(() =>
    readCheckUpdatesOnStartup(undefined, isStandaloneDesktop),
  );
  const [dismissedUpdateVersion, setDismissedUpdateVersionState] = useState<string | null>(() =>
    readDismissedUpdateVersion(),
  );
  const startupUpdateCheckedRef = useRef(false);
  const [wsStatus, setWsStatus] = useState<WsSyncState>('disconnected');
  const [wsLogs, setWsLogs] = useState<WsSyncLogEntry[]>([]);
  const [connectedAgents, setConnectedAgents] = useState<ConnectedMcpAgent[]>([]);
  const wsClientRef = useRef<SigCurveWsSyncClient | null>(null);
  const lastUndoCoalesceRef = useRef<{ key: string; at: number } | null>(null);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const pastRef = useRef(past);
  pastRef.current = past;
  const futureRef = useRef(future);
  futureRef.current = future;
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const sectionRef = useRef(section);
  sectionRef.current = section;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const strictOfflineRef = useRef(strictOffline);
  strictOfflineRef.current = strictOffline;
  const updateCheckGenRef = useRef(0);
  /**
   * Accumulates dirty node IDs across superseded incremental evaluations so a newer
   * edit never drops dirty nodes from an in-flight worker job. `null` = full eval required.
   */
  const pendingDirtyIdsRef = useRef<Set<string> | null>(new Set<string>());
  const evalSeqRef = useRef(0);
  const receiveSuiteHandoffRef = useRef<
    (payload: SuiteHandoffPayload, channel?: SuiteHandoffChannel) => ImportSuiteHandoffResult
  >(() => {
    throw new Error('receiveSuiteHandoff called before initialization');
  });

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

  const pushHistoryAndSetWorkspace = useCallback((nextWs: SigCurveWorkspace, prevWs: SigCurveWorkspace) => {
    const nextPast = [...pastRef.current.slice(-(MAX_UNDO_HISTORY - 1)), prevWs];
    pastRef.current = nextPast;
    futureRef.current = [];
    workspaceRef.current = nextWs;
    setPast(nextPast);
    setFuture([]);
    setWorkspace(nextWs);
  }, []);

  const resetHistoryAndSetWorkspace = useCallback((nextWs: SigCurveWorkspace) => {
    pastRef.current = [];
    futureRef.current = [];
    workspaceRef.current = nextWs;
    setPast([]);
    setFuture([]);
    setWorkspace(nextWs);
  }, []);

  const runEvaluation = useCallback(
    (nextWs: SigCurveWorkspace, dirtyNodeIds?: string[]) => {
      const seq = ++evalSeqRef.current;
      let effectiveDirtyIds: string[] | undefined;
      if (!dirtyNodeIds || dirtyNodeIds.length === 0) {
        pendingDirtyIdsRef.current = null;
        effectiveDirtyIds = undefined;
      } else if (pendingDirtyIdsRef.current === null) {
        effectiveDirtyIds = undefined;
      } else {
        for (const id of dirtyNodeIds) {
          pendingDirtyIdsRef.current.add(id);
        }
        effectiveDirtyIds = Array.from(pendingDirtyIdsRef.current);
      }

      setComputing(true);
      setEvaluationFailed(false);
      void computeClient
        .evaluate(nextWs, {
          previousSnapshot: effectiveDirtyIds ? snapshotRef.current : undefined,
          dirtyNodeIds: effectiveDirtyIds,
        })
        .then((res) => {
          if (!res || seq !== evalSeqRef.current) return;
          pendingDirtyIdsRef.current = new Set<string>();
          snapshotRef.current = res.snapshot;
          setSnapshot(res.snapshot);
          setSnapshotSource({
            tables: nextWs.tables,
            transforms: nextWs.transforms,
            analyses: nextWs.analyses,
          });
          setEvaluationErrors(res.errors ?? {});
          setEvaluationFailed(false);
          setResolvedTables(res.resolvedTables);
          setComputeMs(res.elapsedMs);
          setComputing(false);
        })
        .catch((err) => {
          if (seq !== evalSeqRef.current) return;
          pendingDirtyIdsRef.current = null;
          setEvaluationFailed(true);
          setComputing(false);
          notify(`Compute error: ${err instanceof Error ? err.message : String(err)}`);
        });
    },
    [notify],
  );

  const receiveSuiteHandoff = useCallback(
    (
      payload: SuiteHandoffPayload,
      channel: SuiteHandoffChannel = 'file',
    ): ImportSuiteHandoffResult => {
      const validated = SuiteHandoffPayloadSchema.parse(payload);
      const prevWs = workspaceRef.current;
      const result = importSuiteHandoffToWorkspace(validated, prevWs);

      lastUndoCoalesceRef.current = null;
      pushHistoryAndSetWorkspace(result.workspace, prevWs);
      setActiveFixtureId('custom');

      const toastMessage = formatSuiteHandoffToast(result);

      if (result.mode === 'created') {
        setDismissedGuardrails(new Set());
        setResolvedTables(Object.fromEntries(result.workspace.tables.map((t) => [t.id, t])));
        const firstPlot = result.workspace.plots[0];
        const firstTable = result.workspace.tables[0];
        setSection(firstPlot ? 'graphs' : 'tables');
        setActiveId(firstPlot?.id ?? firstTable?.id ?? '');
        setSelectedElement(null);
        setPendingImportPreview(null);
        setActiveModal(null);
        if (result.workspace.tables.length > 0) {
          setSplitViewState(true);
          writeStorage(STORAGE_SPLIT_VIEW_KEY, 'true');
        }
        runEvaluation(result.workspace);
        pushAgentFeed(`handoff:${channel}`, toastMessage, validated.sentAt);
        notify(toastMessage);
      } else {
        setLastReactiveEditAt((n) => n + 1);
        runEvaluation(result.workspace);
        pushAgentFeed(
          `handoff:${channel}`,
          `Synced live update from ${result.sourceApp}`,
          validated.sentAt,
        );
        notify(toastMessage);
      }

      return result;
    },
    [notify, pushAgentFeed, pushHistoryAndSetWorkspace, runEvaluation],
  );
  receiveSuiteHandoffRef.current = receiveSuiteHandoff;

  // Channel 3 post-boot cleanup: strip `#handoff=...` / `?handoff=...` so refreshes never overwrite edits,
  // persist Live Split View, notify the user, and listen for live `hashchange` handoffs.
  useEffect(() => {
    if (typeof window === 'undefined' || isNotionEmbedMode()) return;

    if (initial.bootHandoff) {
      const { result, cleanedRelativeUrl } = initial.bootHandoff;
      writeStorage(STORAGE_SPLIT_VIEW_KEY, 'true');
      try {
        window.history.replaceState(null, '', cleanedRelativeUrl);
      } catch {
        // Ignore SecurityError in sandboxed contexts
      }
      const msg = formatSuiteHandoffToast(result);
      pushAgentFeed('handoff:url-hash', msg);
      notify(msg);
    } else if (initial.bootHandoffError) {
      try {
        window.history.replaceState(null, '', initial.bootHandoffError.cleanedRelativeUrl);
      } catch {
        // Ignore
      }
      notify(`Handoff link invalid: ${initial.bootHandoffError.message}`);
    }

    const onHashChange = () => {
      const extracted = extractSuiteHandoffFromLocation(window.location);
      if (!extracted) return;
      try {
        const payload = decodeSuiteHandoffHash(extracted.raw);
        receiveSuiteHandoffRef.current(payload, 'url-hash');
      } catch (err) {
        notify(`Handoff link invalid: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        try {
          window.history.replaceState(null, '', extracted.cleanedRelativeUrl);
        } catch {
          // Ignore
        }
      }
    };

    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Channel 2: Same-Origin Web-to-Web BroadcastChannel('biosuite-handoff-v1') live receiver + ACK
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      isNotionEmbedMode() ||
      typeof BroadcastChannel === 'undefined'
    ) {
      return;
    }
    let channel: BroadcastChannel;
    try {
      channel = new BroadcastChannel(BIOSUITE_BROADCAST_CHANNEL);
    } catch {
      return;
    }
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      const msg = data as Record<string, unknown>;
      if (msg.type !== 'suite_handoff') return;
      const parsed = SuiteHandoffPayloadSchema.safeParse(msg.payload);
      if (!parsed.success) return;
      try {
        receiveSuiteHandoffRef.current(parsed.data, 'broadcast');
        channel.postMessage({
          type: 'suite_handoff_ack',
          handoffId: parsed.data.handoffId,
          ok: true,
        });
      } catch (err) {
        channel.postMessage({
          type: 'suite_handoff_ack',
          handoffId: parsed.data.handoffId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };
    return () => {
      channel.close();
    };
  }, []);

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

  // Desktop & OSI Mobile strict-offline, opened-files, cross-studio handoff, and memory-warning watcher
  const importIncomingBytesIntoWorkspace = useCallback(
    (
      name: string,
      bytes: Uint8Array,
      options?: {
        fromStudio?: string;
        label?: string;
        appendAsNewTable?: boolean;
      },
    ) => {
      const handoffPayload = tryParseSuiteHandoffJson(bytes);
      if (handoffPayload) {
        receiveSuiteHandoffRef.current(handoffPayload, 'file');
        return;
      }

      if (!isExplicitWorkspaceOrPrismFile(name)) {
        const detected = detectInstrumentFile(bytes, name);
        if (detected && detected.matched && detected.confidence >= 0.7) {
          const imported = importInstrumentToWorkspace(bytes, name, detected.instrumentId);
          resetHistoryAndSetWorkspace(imported.workspace);
          setActiveFixtureId('custom');
          if (imported.workspace.computedSnapshot) {
            snapshotRef.current = imported.workspace.computedSnapshot;
            setSnapshot(imported.workspace.computedSnapshot);
          }
          setResolvedTables(Object.fromEntries(imported.workspace.tables.map((t) => [t.id, t])));
          const nextPlotId = imported.primaryPlotId || imported.workspace.plots[0]?.id || '';
          sectionRef.current = 'graphs';
          activeIdRef.current = nextPlotId;
          setSection('graphs');
          setActiveId(nextPlotId);
          setSelectedElement(null);
          if (!isOsiMobile) {
            setSplitViewState(true);
            writeStorage(STORAGE_SPLIT_VIEW_KEY, 'true');
          }
          runEvaluation(imported.workspace);
          notify(
            options?.fromStudio
              ? `Imported handoff from ${options.fromStudio}: ${options.label ?? name}`
              : formatInstrumentImportToast(imported),
          );
          return;
        }
      }

      const preview = previewImportFile(name, bytes);
      const importedWs = buildWorkspaceFromPreview(preview);

      // When receiving a FlowCyto .pzfx or Pixelogy .csv handoff into an active workspace,
      // append the imported table(s) & starter plot(s) with collision-free IDs and preserve Undo.
      if (
        options?.appendAsNewTable &&
        preview.detectedFormat !== 'sigcurve' &&
        importedWs.tables.length > 0 &&
        workspaceRef.current.tables.length > 0
      ) {
        const suffix = Date.now().toString(36);
        const idMap = new Map<string, string>();
        const existingTableIds = new Set(workspaceRef.current.tables.map((t) => t.id));
        const existingPlotIds = new Set(workspaceRef.current.plots.map((p) => p.id));

        const remappedTables = importedWs.tables.map((t, idx) => {
          const nextId = existingTableIds.has(t.id) ? `${t.id}-ho-${suffix}-${idx}` : t.id;
          idMap.set(t.id, nextId);
          return {
            ...t,
            id: nextId,
            name: options.label && importedWs.tables.length === 1 ? options.label : t.name,
          };
        });

        const remappedPlots = (
          importedWs.plots.length > 0
            ? importedWs.plots
            : remappedTables.slice(0, 1).map((t, i) => createStarterPlotForTable(t, i))
        ).map((p, idx) => {
          const nextPlotId = existingPlotIds.has(p.id) ? `${p.id}-ho-${suffix}-${idx}` : p.id;
          const mappedSource = idMap.get(p.sourceId) ?? remappedTables[0]?.id ?? p.sourceId;
          return {
            ...p,
            id: nextPlotId,
            sourceId: mappedSource,
          };
        });

        const mergedWs: SigCurveWorkspace = {
          ...workspaceRef.current,
          updatedAt: new Date().toISOString(),
          tables: [...workspaceRef.current.tables, ...remappedTables],
          plots: [...workspaceRef.current.plots, ...remappedPlots],
          provenance: [
            ...workspaceRef.current.provenance,
            {
              id: `prov-ho-${suffix}`,
              timestamp: new Date().toISOString(),
              actor: 'system',
              action: 'osi:handoff_import',
              targetId: remappedTables[0]?.id,
              summary: `Imported ${options.label ?? name}${options.fromStudio ? ` from ${options.fromStudio}` : ''}`,
            },
          ],
        };

        lastUndoCoalesceRef.current = null;
        pushHistoryAndSetWorkspace(mergedWs, workspaceRef.current);
        setActiveFixtureId('custom');
        setResolvedTables(Object.fromEntries(mergedWs.tables.map((t) => [t.id, t])));
        const targetPlotId = remappedPlots[0]?.id ?? '';
        const targetSection: StudioSection = targetPlotId ? 'graphs' : 'tables';
        const targetId = targetPlotId || remappedTables[0]?.id || '';
        sectionRef.current = targetSection;
        activeIdRef.current = targetId;
        setSection(targetSection);
        setActiveId(targetId);
        setSelectedElement(null);
        runEvaluation(mergedWs);
        notify(
          options.fromStudio
            ? `Imported handoff from ${options.fromStudio}: ${options.label ?? name}`
            : `Imported ${name}`,
        );
        return;
      }

      const { workspace: ws, selection: sel } = openWorkspaceSelection(importedWs);
      if (preview.detectedFormat === 'sigcurve' || options?.appendAsNewTable) {
        lastUndoCoalesceRef.current = null;
        pushHistoryAndSetWorkspace(ws, workspaceRef.current);
      } else {
        resetHistoryAndSetWorkspace(ws);
      }
      setActiveFixtureId('custom');
      setResolvedTables(Object.fromEntries(ws.tables.map((t) => [t.id, t])));
      sectionRef.current = sel.section;
      activeIdRef.current = sel.id;
      setSection(sel.section);
      setActiveId(sel.id);
      setSelectedElement(null);
      runEvaluation(ws);
      notify(
        options?.fromStudio
          ? `Imported handoff from ${options.fromStudio}: ${options.label ?? name}`
          : preview.detectedFormat === 'sigcurve'
            ? `Opened ${name}. Undo to return to the previous workspace.`
            : `Opened ${name}`,
      );
    },
    [isOsiMobile, notify, pushHistoryAndSetWorkspace, resetHistoryAndSetWorkspace, runEvaluation],
  );

  useEffect(() => {
    if (!isDesktop) return;
    void getStrictOffline()
      .then((val) => {
        strictOfflineRef.current = val;
        setStrictOfflineState(val);
        setDesktopOfflineHydrated(true);
      })
      .catch(() => {
        setDesktopOfflineHydrated(true);
      });

    return watchDesktopOpenedFiles(
      (entries) => {
        void (async () => {
          for (const entry of entries) {
            const { name, bytes } = await readOpenedDesktopFile(entry);
            importIncomingBytesIntoWorkspace(name, bytes);
          }
        })().catch((e) => notify(`Failed to open file: ${String(e)}`));
      },
      (warn) => notify(warn),
    );
  }, [isDesktop, importIncomingBytesIntoWorkspace, notify]);

  // OpenScienceInfra-iOS incoming handoffs (FlowCyto .pzfx, Pixelogy .csv),
  // osi:open-file routing, and osi:memory-warning Jetsam mitigation.
  useEffect(() => {
    if (!isOsiMobile) return;
    const host = getOsiHost();
    if (!host) return;
    let disposed = false;

    const handleConsumeHandoff = async (handoffId: string) => {
      if (!handoffId || consumedHandoffIdsRef.current.has(handoffId)) return;
      consumedHandoffIdsRef.current.add(handoffId);
      try {
        const { payload, bytes } = await consumeOsiHandoff(handoffId);
        if (disposed) return;
        const defaultFileName =
          payload.payloadContract === 'osi.table/1' || payload.mimeType.includes('json')
            ? 'osi-handoff.osi-table.json'
            : payload.mimeType.includes('pzfx')
              ? 'flowcyto-handoff.pzfx'
              : 'pixelogy-handoff.csv';
        const fileName = payload.fileName || defaultFileName;
        const fromStudio = payload.fromApp || payload.fromStudio;
        const metaLabel =
          typeof payload.metadata?.studyTitle === 'string' && payload.metadata.studyTitle.trim()
            ? payload.metadata.studyTitle.trim()
            : undefined;
        importIncomingBytesIntoWorkspace(fileName, bytes, {
          fromStudio,
          label: payload.label || metaLabel || fileName,
          appendAsNewTable: true,
        });
        void triggerOsiHaptic('success');
      } catch (err) {
        consumedHandoffIdsRef.current.delete(handoffId);
        notify(`Handoff import failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    const handleOpenVaultPath = async (filePath: string) => {
      if (!filePath) return;
      const baseName = filePath.split(/[\\/]/).pop() || 'imported.csv';
      try {
        let bytes: Uint8Array;
        try {
          bytes = await readOsiVaultBytes(filePath);
        } catch {
          const fallback = await readOpenedDesktopFile({ path: filePath, name: baseName });
          bytes = fallback.bytes;
        }
        if (disposed) return;
        importIncomingBytesIntoWorkspace(baseName, bytes, { appendAsNewTable: true });
      } catch (err) {
        notify(`Failed to open file: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    if (host.pendingHandoffId) {
      void handleConsumeHandoff(host.pendingHandoffId);
    } else if (host.pendingOpenFile) {
      void handleOpenVaultPath(host.pendingOpenFile);
    }

    const unlisteners: Array<() => void> = [];
    void Promise.all([
      listenOsiEvent<OsiHandoffReceivedEvent>('osi:handoff-received', (ev) => {
        if (!ev?.handoffId) return;
        if (ev.toStudio && ev.toStudio.toLowerCase() !== 'sigcurve') return;
        void handleConsumeHandoff(ev.handoffId);
      }),
      listenOsiEvent<OsiOpenFileEvent>('osi:open-file', (ev) => {
        if (!ev?.path) return;
        if (ev.targetStudio && ev.targetStudio.toLowerCase() !== 'sigcurve') return;
        void handleOpenVaultPath(ev.path);
      }),
      listenOsiEvent<unknown>('osi:memory-warning', () => {
        setPast([]);
        setFuture([]);
        notify('Cleared undo history to conserve iOS memory');
      }),
    ]).then((fns) => {
      if (disposed) {
        fns.forEach((fn) => fn());
      } else {
        unlisteners.push(...fns);
      }
    });

    return () => {
      disposed = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [isOsiMobile, importIncomingBytesIntoWorkspace, notify]);

  // Live localhost :47841 WS canvas sync client (disabled in frameless Notion embed and on OSI iOS).
  // Auto-connect ONLY inside standalone Tauri Desktop runtime; in standalone browser mode, stay silent
  // until the user explicitly clicks Connect (eliminating console ERR_CONNECTION_REFUSED spam).
  useEffect(() => {
    if (typeof window === 'undefined' || isNotionEmbedMode() || isOsiMobile) return;
    const isLocalHost =
      isStandaloneDesktop ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname === 'tauri.localhost';
    if (!isLocalHost) return;

    const client = new SigCurveWsSyncClient(
      DEFAULT_WS_BRIDGE_URL,
      {
        onStatusChange: (st) => {
          setWsStatus(st);
          if (st === 'disconnected') {
            setConnectedAgents([]);
          }
        },
        onAgentPresence: (ev) => {
          setConnectedAgents((prev) => {
            if (ev.state === 'disconnected') {
              return prev.filter((a) => a.clientId !== ev.clientId);
            }
            const nextEntry: ConnectedMcpAgent = {
              clientId: ev.clientId,
              clientName: ev.clientName,
              displayName: ev.displayName,
              ...(ev.clientVersion ? { clientVersion: ev.clientVersion } : {}),
              lastSeenAt: ev.timestamp,
            };
            const idx = prev.findIndex((a) => a.clientId === ev.clientId);
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = nextEntry;
              return copy;
            }
            return [...prev, nextEntry];
          });
          if (ev.state === 'connected') {
            notify(`Connected to ${ev.displayName} via MCP`);
          }
        },
        onAgentActivity: (ev) => {
          pushAgentFeed(
            ev.tool,
            ev.clientDisplayName ? `[${ev.clientDisplayName}] ${ev.summary}` : ev.summary,
            ev.timestamp,
          );
          if (ev.clientDisplayName) {
            const inferredId = (ev.clientName ?? ev.clientDisplayName)
              .toLowerCase()
              .replace(/[^a-z0-9_-]+/g, '-');
            setConnectedAgents((prev) => {
              if (prev.some((a) => a.displayName === ev.clientDisplayName || a.clientId === inferredId)) {
                return prev.map((a) =>
                  a.displayName === ev.clientDisplayName || a.clientId === inferredId
                    ? { ...a, lastSeenAt: ev.timestamp }
                    : a,
                );
              }
              return [
                ...prev,
                {
                  clientId: inferredId,
                  clientName: ev.clientName ?? inferredId,
                  displayName: ev.clientDisplayName!,
                  lastSeenAt: ev.timestamp,
                },
              ];
            });
          }
        },
        onWorkspaceReceived: (incoming, source) => {
          lastUndoCoalesceRef.current = null;
          pendingDirtyIdsRef.current = null;
          const prevWs = workspaceRef.current;

          // Defensively verify WS sync provenance: preserve prior history & independently record
          // raw-data or transform changes if incoming payload omitted or downgraded attribution.
          const nowIso = new Date().toISOString();
          const sameWorkspace = incoming.id === prevWs.id;
          const seenIds = new Set<string>();
          const mergedProv: ProvenanceEntry[] = [];
          if (sameWorkspace) {
            for (const p of prevWs.provenance) {
              if (!seenIds.has(p.id)) {
                mergedProv.push(p);
                seenIds.add(p.id);
              }
            }
          }
          const newlyAddedFromIncoming: ProvenanceEntry[] = [];
          for (const p of incoming.provenance) {
            if (!seenIds.has(p.id)) {
              mergedProv.push(p);
              newlyAddedFromIncoming.push(p);
              seenIds.add(p.id);
            }
          }
          const rawDataChanged =
            sameWorkspace && computeRawDataSha256(prevWs) !== computeRawDataSha256(incoming);
          const transformsChanged =
            sameWorkspace && computeTransformsSha256(prevWs) !== computeTransformsSha256(incoming);
          if (rawDataChanged) {
            const alreadyLogged = newlyAddedFromIncoming.some(
              (p) =>
                p.actor === 'agent' &&
                (classifyProvenanceEntry(p) === 'raw_data' ||
                  classifyProvenanceEntry(p) === 'exclusion'),
            );
            if (!alreadyLogged) {
              mergedProv.push({
                id: `prov-ws-data-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                timestamp: nowIso,
                actor: 'agent',
                action: 'ws_sync_data_change',
                scope: 'raw_data',
                channel: 'ai-mcp',
                summary: `External sync (${source}) modified table data or active exclusions`,
              });
            }
          }
          if (transformsChanged) {
            const alreadyLogged = newlyAddedFromIncoming.some(
              (p) => p.actor === 'agent' && classifyProvenanceEntry(p) === 'transform',
            );
            if (!alreadyLogged) {
              mergedProv.push({
                id: `prov-ws-tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                timestamp: nowIso,
                actor: 'agent',
                action: 'ws_sync_transform_change',
                scope: 'transform',
                channel: 'ai-mcp',
                summary: `External sync (${source}) modified transform pipeline`,
              });
            }
          }
          const { workspace: safeIncoming, selection: sel } = openWorkspaceSelection({
            ...incoming,
            provenance: mergedProv,
          });

          pushHistoryAndSetWorkspace(safeIncoming, prevWs);
          setActiveFixtureId('custom');
          setResolvedTables(Object.fromEntries(safeIncoming.tables.map((t) => [t.id, t])));
          if (!selectionExistsInWorkspace(safeIncoming, sectionRef.current, activeIdRef.current)) {
            sectionRef.current = sel.section;
            activeIdRef.current = sel.id;
            setSection(sel.section);
            setActiveId(sel.id);
            setSelectedElement(null);
          }
          runEvaluation(safeIncoming);
          const latestProv = safeIncoming.provenance[safeIncoming.provenance.length - 1];
          const toolLabel = latestProv?.action || source || 'mcp_sync';
          const feedSummary = latestProv?.summary || `Synced workspace "${safeIncoming.name}" from ${source}`;
          pushAgentFeed(toolLabel, feedSummary, latestProv?.timestamp);
          notify(`Live sync received from ${source}`);
        },
        onSuiteHandoff: (payload) => {
          receiveSuiteHandoffRef.current(payload, 'ws');
        },
        onOsiSuperPlotSync: (payload, envelope) => {
          const prevWs = workspaceRef.current;
          const res = importSuperPlotSyncV2ToWorkspace(payload, prevWs, {
            sourceApp: envelope.sourceApp,
            syncedAtIso: envelope.sentAtIso,
          });
          lastUndoCoalesceRef.current = null;
          pushHistoryAndSetWorkspace(res.workspace, prevWs);
          setActiveFixtureId('custom');
          if (res.mode === 'created') {
            setDismissedGuardrails(new Set());
            setResolvedTables(Object.fromEntries(res.workspace.tables.map((t) => [t.id, t])));
            setSection('graphs');
            setActiveId(res.plot.id);
            setSelectedElement(null);
            setSplitViewState(true);
            writeStorage(STORAGE_SPLIT_VIEW_KEY, 'true');
          } else {
            setLastReactiveEditAt((n) => n + 1);
          }
          runEvaluation(res.workspace);
          pushAgentFeed('osi-live-v2:superplot', res.summary, envelope.sentAtIso);
          notify(res.summary);
        },
        onOsiDoseResponseSync: (payload, envelope) => {
          const prevWs = workspaceRef.current;
          const res = importDoseResponseSyncV2ToWorkspace(payload, prevWs, {
            sourceApp: envelope.sourceApp,
            syncedAtIso: envelope.sentAtIso,
          });
          lastUndoCoalesceRef.current = null;
          pushHistoryAndSetWorkspace(res.workspace, prevWs);
          setActiveFixtureId('custom');
          if (res.mode === 'created') {
            setDismissedGuardrails(new Set());
            setResolvedTables(Object.fromEntries(res.workspace.tables.map((t) => [t.id, t])));
            setSection('graphs');
            setActiveId(res.dataset.plot.id);
            setSelectedElement(null);
            setSplitViewState(true);
            writeStorage(STORAGE_SPLIT_VIEW_KEY, 'true');
          } else {
            setLastReactiveEditAt((n) => n + 1);
          }
          runEvaluation(res.workspace);
          pushAgentFeed('osi-live-v2:dose-response', res.summary, envelope.sentAtIso);
          notify(res.summary);
          if (!payload.fourPlFit) {
            void wsClientRef.current?.sendOsiLiveEnvelope(res.enrichedPayload, {
              targetApp: envelope.sourceApp,
            });
          }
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
            entry.eventType !== 'suite_handoff' &&
            entry.eventType !== 'agent_activity' &&
            entry.eventType !== 'agent_presence' &&
            entry.eventType !== 'select' &&
            entry.eventType !== 'select_node'
          ) {
            pushAgentFeed(entry.eventType, entry.summary, entry.timestamp);
          }
        },
      },
      { autoReconnect: isStandaloneDesktop },
    );
    wsClientRef.current = client;
    let cancelled = false;
    if (isStandaloneDesktop) {
      void getWsBridgeAuthToken().then((tok) => {
        if (cancelled) return;
        if (tok) client.setAuthToken(tok);
        client.connect();
      });
    }
    return () => {
      cancelled = true;
      client.dispose();
      wsClientRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStandaloneDesktop, isOsiMobile]);

  const setSelection = useCallback(
    (
      nextSection: StudioSection,
      id: string,
      options?: { preserveSelectedElement?: boolean },
    ) => {
      sectionRef.current = nextSection;
      activeIdRef.current = id;
      setSection(nextSection);
      setActiveId(id);
      if (!options?.preserveSelectedElement) {
        setSelectedElement(null);
      }
      setOpenDrawer('none');
    },
    [],
  );

  const toggleInspectorSection = useCallback((key: string) => {
    setInspectorOpenMap((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      writeStorage(STORAGE_INSPECTOR_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const focusInspectorSection = useCallback(
    (sec: InspectorSectionId, sectionOverride?: StudioSection) => {
      const effectiveSection = sectionOverride ?? sectionRef.current;
      const prefix =
        effectiveSection === 'graphs'
          ? 'plot'
          : effectiveSection === 'layouts'
            ? 'layout'
            : effectiveSection === 'analyses'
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
    [],
  );

  const commitWorkspace = useCallback(
    (
      updater: (prev: SigCurveWorkspace) => SigCurveWorkspace,
      provenance?: {
        action: string;
        summary: string;
        targetId?: string;
        actor?: ProvenanceEntry['actor'];
        scope?: ProvenanceScope;
        channel?: ProvenanceChannel;
        details?: Record<string, unknown>;
      },
      dirtyNodeIds?: string[],
      options?: { coalesceKey?: string },
    ) => {
      const prev = workspaceRef.current;
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      let next = updater(prev);
      if (next === prev) return;
      if (provenance) {
        const draft: ProvenanceEntry = {
          id: `prov-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: now,
          actor: provenance.actor ?? 'user',
          action: provenance.action,
          channel: provenance.channel ?? 'ui',
          targetId: provenance.targetId,
          summary: provenance.summary,
          ...(provenance.details ? { details: provenance.details } : {}),
        };
        const entry: ProvenanceEntry = {
          ...draft,
          scope: provenance.scope ?? classifyProvenanceEntry(draft),
        };
        next = { ...next, updatedAt: now, provenance: [...next.provenance, entry] };
      } else {
        next = { ...next, updatedAt: now };
      }

      const coalesceKey = options?.coalesceKey;
      const shouldCoalesce = Boolean(
        coalesceKey &&
          lastUndoCoalesceRef.current &&
          lastUndoCoalesceRef.current.key === coalesceKey &&
          nowMs - lastUndoCoalesceRef.current.at <= 600,
      );
      if (shouldCoalesce && coalesceKey) {
        lastUndoCoalesceRef.current = { key: coalesceKey, at: nowMs };
        futureRef.current = [];
        workspaceRef.current = next;
        setFuture([]);
        setWorkspace(next);
      } else {
        lastUndoCoalesceRef.current = coalesceKey ? { key: coalesceKey, at: nowMs } : null;
        pushHistoryAndSetWorkspace(next, prev);
      }
      runEvaluation(next, dirtyNodeIds);
    },
    [pushHistoryAndSetWorkspace, runEvaluation],
  );

  const undo = useCallback(() => {
    lastUndoCoalesceRef.current = null;
    const prevPast = pastRef.current;
    if (prevPast.length === 0) return;
    const previous = prevPast[prevPast.length - 1];
    const nextPast = prevPast.slice(0, -1);
    const nextFuture = [workspaceRef.current, ...futureRef.current.slice(0, MAX_UNDO_HISTORY - 1)];
    pastRef.current = nextPast;
    futureRef.current = nextFuture;
    workspaceRef.current = previous;
    setPast(nextPast);
    setFuture(nextFuture);
    setWorkspace(previous);
    runEvaluation(previous);
    notify('Undid last change');
  }, [runEvaluation, notify]);

  const redo = useCallback(() => {
    lastUndoCoalesceRef.current = null;
    const prevFuture = futureRef.current;
    if (prevFuture.length === 0) return;
    const next = prevFuture[0];
    const nextFuture = prevFuture.slice(1);
    const nextPast = [...pastRef.current.slice(-(MAX_UNDO_HISTORY - 1)), workspaceRef.current];
    pastRef.current = nextPast;
    futureRef.current = nextFuture;
    workspaceRef.current = next;
    setPast(nextPast);
    setFuture(nextFuture);
    setWorkspace(next);
    runEvaluation(next);
    notify('Redid change');
  }, [runEvaluation, notify]);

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
          setSelection('graphs', starter.id);
        } else if (section !== 'tables' && section !== 'graphs') {
          const targets = resolveStudioContextTargets({
            workspace: ws,
            section: sectionRef.current,
            activeId: activeIdRef.current,
          });
          setSelection('graphs', targets.plot?.id ?? ws.plots[0].id);
        }
      }
      setSplitViewState(next);
      writeStorage(STORAGE_SPLIT_VIEW_KEY, next ? 'true' : 'false');
    },
    [commitWorkspace, notify, section, setSelection],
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

      if (
        e.key === '?' &&
        !inEditable &&
        !e.defaultPrevented &&
        !target?.closest('[data-testid="data-grid"]') &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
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

      // Shift + Cmd/Ctrl + E -> Open Multi-ELN Hub (frees Cmd/Ctrl + E for Prism-style cell exclude in DataGrid)
      if (!inEditable && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e') {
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
        const targets = resolveStudioContextTargets({
          workspace: workspaceRef.current,
          section: sectionRef.current,
          activeId: activeIdRef.current,
        });
        const map: Array<{ sec: StudioSection; id: string | undefined }> = [
          { sec: 'tables', id: targets.table?.id },
          { sec: 'transforms', id: workspaceRef.current.transforms[0]?.id },
          { sec: 'analyses', id: targets.analysis?.id },
          { sec: 'graphs', id: targets.plot?.id },
          { sec: 'layouts', id: targets.layout?.id },
        ];
        const chosen = map[idx];
        if (chosen) {
          if (chosen.id) setSelection(chosen.sec, chosen.id);
          else {
            sectionRef.current = chosen.sec;
            setSection(chosen.sec);
          }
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
      lastUndoCoalesceRef.current = null;
      const next = buildStudioFixture(fixtureId);
      pushHistoryAndSetWorkspace(next, workspaceRef.current);
      setActiveFixtureId(fixtureId);
      setDismissedGuardrails(new Set());
      setResolvedTables(Object.fromEntries(next.tables.map((t) => [t.id, t])));
      const sel = pickInitialSelection(next);
      setSelection(sel.section, sel.id);
      runEvaluation(next);
      notify(`Loaded "${next.name}"`);
    },
    [pushHistoryAndSetWorkspace, setSelection, runEvaluation, notify],
  );

  const replaceWorkspace = useCallback(
    (
      incoming: SigCurveWorkspace,
      summary?: string,
      options?: {
        openSplitView?: boolean;
        focusSection?: StudioSection;
        focusId?: string;
      },
    ) => {
      const { workspace: next, selection } = openWorkspaceSelection(incoming);
      lastUndoCoalesceRef.current = null;
      pushHistoryAndSetWorkspace(next, workspaceRef.current);
      setActiveFixtureId('custom');
      setDismissedGuardrails(new Set());
      if (next.computedSnapshot) {
        snapshotRef.current = next.computedSnapshot;
        setSnapshot(next.computedSnapshot);
      }
      setResolvedTables(Object.fromEntries(next.tables.map((t) => [t.id, t])));
      const sel =
        options?.focusSection && options?.focusId
          ? { section: options.focusSection, id: options.focusId }
          : selection;
      setSelection(sel.section, sel.id);
      if (options?.openSplitView && next.tables.length > 0) {
        setSplitViewState(true);
        writeStorage(STORAGE_SPLIT_VIEW_KEY, 'true');
      }
      runEvaluation(next);
      if (summary) notify(summary);
    },
    [pushHistoryAndSetWorkspace, setSelection, runEvaluation, notify],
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
      commitWorkspace(
        (prev) => ({ ...prev, name: trimmed }),
        {
          action: 'rename_workspace',
          summary: `Renamed workspace to "${trimmed}"`,
        },
        undefined,
        { coalesceKey: 'workspace:name' },
      );
    },
    [commitWorkspace],
  );

  const createTable = useCallback(
    (kind: TableKind, name?: string, options?: CreateTableOptions) => {
      const label = name?.trim() || `${kind.replaceAll('_', ' ').toUpperCase()} Table ${workspace.tables.length + 1}`;
      const tbl = createBlankTable(kind, label, options);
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
        summary ? undefined : { coalesceKey: `table:${tableId}` },
      );
    },
    [commitWorkspace],
  );

  const updateTableMetadata = useCallback(
    (tableId: string, patch: TableMetadataPatch) => {
      const norm = (val: string | undefined): string | undefined =>
        val === undefined ? undefined : val.trim() || undefined;
      setLastReactiveEditAt((n) => n + 1);
      commitWorkspace(
        (prev) => ({
          ...prev,
          tables: prev.tables.map((t) => {
            if (t.id !== tableId) return t;
            switch (t.kind) {
              case 'xy':
                return {
                  ...t,
                  ...(patch.xTitle !== undefined ? { xTitle: norm(patch.xTitle) } : {}),
                  ...(patch.xUnits !== undefined ? { xUnits: norm(patch.xUnits) } : {}),
                  ...(patch.yTitle !== undefined ? { yTitle: norm(patch.yTitle) } : {}),
                  ...(patch.yUnits !== undefined ? { yUnits: norm(patch.yUnits) } : {}),
                };
              case 'column':
              case 'grouped':
              case 'nested':
                return {
                  ...t,
                  ...(patch.yTitle !== undefined ? { yTitle: norm(patch.yTitle) } : {}),
                  ...(patch.yUnits !== undefined ? { yUnits: norm(patch.yUnits) } : {}),
                };
              case 'survival':
                return {
                  ...t,
                  ...(patch.timeTitle !== undefined
                    ? { timeTitle: norm(patch.timeTitle) }
                    : patch.xTitle !== undefined
                      ? { timeTitle: norm(patch.xTitle) }
                      : {}),
                  ...(patch.timeUnits !== undefined
                    ? { timeUnits: norm(patch.timeUnits) }
                    : patch.xUnits !== undefined
                      ? { timeUnits: norm(patch.xUnits) }
                      : {}),
                };
              case 'parts_of_whole':
                return {
                  ...t,
                  ...(patch.valueTitle !== undefined
                    ? { valueTitle: norm(patch.valueTitle) }
                    : patch.yTitle !== undefined
                      ? { valueTitle: norm(patch.yTitle) }
                      : {}),
                  ...(patch.valueUnits !== undefined
                    ? { valueUnits: norm(patch.valueUnits) }
                    : patch.yUnits !== undefined
                      ? { valueUnits: norm(patch.yUnits) }
                      : {}),
                };
              default:
                return t;
            }
          }),
        }),
        undefined,
        [tableId],
        { coalesceKey: `table-meta:${tableId}` },
      );
    },
    [commitWorkspace],
  );

  const renameTableColumn = useCallback(
    (
      tableId: string,
      target: { columnId: string; subcolumnIndex?: number; level: 'group' | 'sub' },
      newName: string,
    ) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      setLastReactiveEditAt((n) => n + 1);
      commitWorkspace(
        (prev) => ({
          ...prev,
          tables: prev.tables.map((t) => {
            if (t.id !== tableId) return t;
            switch (t.kind) {
              case 'xy':
                if (target.columnId === '__x__') {
                  let cleanedXTitle = trimmed;
                  if (t.xUnits) {
                    const unitSuffix = ` (${t.xUnits})`;
                    while (
                      cleanedXTitle.endsWith(unitSuffix) &&
                      cleanedXTitle.length > unitSuffix.length
                    ) {
                      cleanedXTitle = cleanedXTitle.slice(0, -unitSuffix.length).trim();
                    }
                  }
                  return { ...t, xTitle: cleanedXTitle || trimmed };
                }
                return {
                  ...t,
                  series: t.series.map((ser) => {
                    if (ser.id !== target.columnId) return ser;
                    if (target.level === 'sub' && target.subcolumnIndex !== undefined && t.subcolumnFormat === 'replicates') {
                      const count = Math.max(ser.subcolumns.length, target.subcolumnIndex + 1);
                      const labels = Array.from(
                        { length: count },
                        (_, idx) => ser.subcolumnLabels?.[idx] ?? `Rep ${idx + 1}`,
                      );
                      labels[target.subcolumnIndex] = trimmed;
                      return { ...ser, subcolumnLabels: labels };
                    }
                    return { ...ser, name: trimmed };
                  }),
                };
              case 'column':
                return {
                  ...t,
                  columns: t.columns.map((c) => (c.id === target.columnId ? { ...c, name: trimmed } : c)),
                };
              case 'grouped':
                if (target.columnId === '__row_label__') {
                  return { ...t, rowFactorName: trimmed };
                }
                return {
                  ...t,
                  groups: t.groups.map((g) => {
                    if (g.id !== target.columnId) return g;
                    if (target.level === 'sub' && target.subcolumnIndex !== undefined && t.subcolumnFormat === 'replicates') {
                      const count = Math.max(g.subcolumns.length, target.subcolumnIndex + 1);
                      const labels = Array.from(
                        { length: count },
                        (_, idx) => g.subcolumnLabels?.[idx] ?? `Rep ${idx + 1}`,
                      );
                      labels[target.subcolumnIndex] = trimmed;
                      return { ...g, subcolumnLabels: labels };
                    }
                    return { ...g, name: trimmed };
                  }),
                };
              case 'nested':
                return {
                  ...t,
                  groups: t.groups.map((g) => {
                    if (g.id !== target.columnId) return g;
                    if (target.level === 'sub' && target.subcolumnIndex !== undefined) {
                      return {
                        ...g,
                        replicates: g.replicates.map((r, idx) =>
                          idx === target.subcolumnIndex
                            ? {
                                ...r,
                                name: trimmed,
                                batchId: r.batchId === r.name || !r.batchId ? trimmed : r.batchId,
                              }
                            : r,
                        ),
                      };
                    }
                    return { ...g, name: trimmed };
                  }),
                };
              case 'contingency':
                if (target.columnId === '__row_label__') {
                  return { ...t, rowFactorName: trimmed };
                }
                return {
                  ...t,
                  columns: t.columns.map((c) => (c.id === target.columnId ? { ...c, name: trimmed } : c)),
                };
              case 'survival':
                return {
                  ...t,
                  arms: t.arms.map((a) => (a.id === target.columnId ? { ...a, name: trimmed } : a)),
                };
              case 'parts_of_whole':
                if (target.columnId === 'values') {
                  return { ...t, valueTitle: trimmed };
                }
                return t;
              case 'multiple_variables':
                return {
                  ...t,
                  columns: t.columns.map((c) => (c.id === target.columnId ? { ...c, name: trimmed } : c)),
                };
            }
          }),
        }),
        {
          action: 'rename_table_column',
          targetId: tableId,
          summary: `Renamed column header to "${trimmed}"`,
        },
        [tableId],
      );
    },
    [commitWorkspace],
  );

  const deleteTable = useCallback(
    (tableId: string) => {
      const ws = workspaceRef.current;
      const target = ws.tables.find((t) => t.id === tableId);
      if (!target) return;

      // Cascade downstream transforms, analyses, plots & layout panels sourcing this table
      const removedSources = new Set<string>([tableId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const tr of ws.transforms) {
          if (removedSources.has(tr.sourceId) && !removedSources.has(tr.id)) {
            removedSources.add(tr.id);
            grew = true;
          }
        }
      }
      const removedAnalysisIds = new Set(
        ws.analyses.filter((a) => removedSources.has(a.sourceId)).map((a) => a.id),
      );
      const removedPlotIds = new Set(
        ws.plots.filter((p) => removedSources.has(p.sourceId)).map((p) => p.id),
      );
      const linkedCount =
        removedSources.size - 1 + removedAnalysisIds.size + removedPlotIds.size;

      commitWorkspace(
        (prev) => ({
          ...prev,
          tables: prev.tables.filter((t) => t.id !== tableId),
          transforms: prev.transforms.filter((tr) => !removedSources.has(tr.id)),
          analyses: prev.analyses.filter((a) => !removedAnalysisIds.has(a.id)),
          plots: prev.plots
            .filter((p) => !removedPlotIds.has(p.id))
            .map((p) => ({
              ...p,
              analysisIds: p.analysisIds.filter((aid) => !removedAnalysisIds.has(aid)),
              brackets: p.brackets.map((b) =>
                b.sourceAnalysisId && removedAnalysisIds.has(b.sourceAnalysisId)
                  ? { ...b, sourceAnalysisId: undefined }
                  : b,
              ),
              annotations: p.annotations.map((ann) =>
                ann.sourceAnalysisId && removedAnalysisIds.has(ann.sourceAnalysisId)
                  ? { ...ann, sourceAnalysisId: undefined }
                  : ann,
              ),
            })),
          layouts: prev.layouts.map((l) => ({
            ...l,
            panels: l.panels.filter((panel) => !removedPlotIds.has(panel.plotId)),
          })),
        }),
        {
          action: 'delete_table',
          targetId: tableId,
          summary:
            linkedCount > 0
              ? `Deleted table "${target.name}" (+${linkedCount} linked item${linkedCount === 1 ? '' : 's'})`
              : `Deleted table "${target.name}"`,
        },
      );

      setResolvedTables((prev) => {
        const next = { ...prev };
        for (const removedId of removedSources) delete next[removedId];
        return next;
      });

      if (
        (section === 'tables' && activeId === tableId) ||
        (section === 'transforms' && removedSources.has(activeId)) ||
        (section === 'analyses' && removedAnalysisIds.has(activeId)) ||
        (section === 'graphs' && removedPlotIds.has(activeId))
      ) {
        const nextTable = ws.tables.find((t) => t.id !== tableId);
        if (nextTable) {
          setSelection('tables', nextTable.id);
        } else {
          sectionRef.current = 'tables';
          activeIdRef.current = '';
          setSection('tables');
          setActiveId('');
          setSelectedElement(null);
        }
      }
      notify(
        linkedCount > 0
          ? `Deleted "${target.name}" (+${linkedCount} linked) — ⌘Z to undo`
          : `Deleted "${target.name}" — ⌘Z to undo`,
      );
    },
    [section, activeId, commitWorkspace, setSelection, notify],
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

  const deleteTransform = useCallback(
    (transformId: string) => {
      const ws = workspaceRef.current;
      const target = ws.transforms.find((t) => t.id === transformId);
      if (!target) return;
      const removedIds = new Set<string>([transformId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const tr of ws.transforms) {
          if (removedIds.has(tr.sourceId) && !removedIds.has(tr.id)) {
            removedIds.add(tr.id);
            grew = true;
          }
        }
      }
      const removedAnalysisIds = new Set(
        ws.analyses.filter((a) => removedIds.has(a.sourceId)).map((a) => a.id),
      );
      const removedPlotIds = new Set(
        ws.plots.filter((p) => removedIds.has(p.sourceId)).map((p) => p.id),
      );

      commitWorkspace(
        (prev) => ({
          ...prev,
          transforms: prev.transforms.filter((tr) => !removedIds.has(tr.id)),
          analyses: prev.analyses.filter((a) => !removedAnalysisIds.has(a.id)),
          plots: prev.plots
            .filter((p) => !removedPlotIds.has(p.id))
            .map((p) => ({
              ...p,
              analysisIds: p.analysisIds.filter((aid) => !removedAnalysisIds.has(aid)),
              brackets: p.brackets.map((b) =>
                b.sourceAnalysisId && removedAnalysisIds.has(b.sourceAnalysisId)
                  ? { ...b, sourceAnalysisId: undefined }
                  : b,
              ),
              annotations: p.annotations.map((ann) =>
                ann.sourceAnalysisId && removedAnalysisIds.has(ann.sourceAnalysisId)
                  ? { ...ann, sourceAnalysisId: undefined }
                  : ann,
              ),
            })),
          layouts: prev.layouts.map((l) => ({
            ...l,
            panels: l.panels.filter((panel) => !removedPlotIds.has(panel.plotId)),
          })),
        }),
        {
          action: 'delete_transform',
          targetId: transformId,
          summary: `Deleted transform "${target.name}"`,
        },
      );

      setResolvedTables((prev) => {
        const next = { ...prev };
        for (const removedId of removedIds) delete next[removedId];
        return next;
      });

      if (
        (section === 'transforms' && removedIds.has(activeId)) ||
        (section === 'analyses' && removedAnalysisIds.has(activeId)) ||
        (section === 'graphs' && removedPlotIds.has(activeId))
      ) {
        const nextTr = ws.transforms.find((tr) => !removedIds.has(tr.id));
        const nextAn = ws.analyses.find((a) => !removedAnalysisIds.has(a.id));
        const nextPl = ws.plots.find((p) => !removedPlotIds.has(p.id));
        if (section === 'analyses' && nextAn) setSelection('analyses', nextAn.id);
        else if (section === 'graphs' && nextPl) setSelection('graphs', nextPl.id);
        else if (section === 'transforms' && nextTr) setSelection('transforms', nextTr.id);
        else if (ws.tables[0]) setSelection('tables', ws.tables[0].id);
        else {
          sectionRef.current = 'tables';
          activeIdRef.current = '';
          setSection('tables');
          setActiveId('');
          setSelectedElement(null);
        }
      }
      notify(`Deleted transform "${target.name}" — ⌘Z to undo`);
    },
    [section, activeId, commitWorkspace, setSelection, notify],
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
        {
          action: 'edit_analysis',
          targetId: analysisId,
          summary: summary || `Updated analysis ${analysisId}`,
        },
        [analysisId],
        summary ? undefined : { coalesceKey: `analysis:${analysisId}` },
      );
    },
    [commitWorkspace],
  );

  const updateAnalysisSpec = useCallback(
    (analysisId: string, updater: (spec: AnalysisSpec) => AnalysisSpec, summary?: string) => {
      updateAnalysis(
        analysisId,
        (a) => ({ ...a, spec: updater(a.spec) }),
        summary,
      );
    },
    [updateAnalysis],
  );

  const deleteAnalysis = useCallback(
    (analysisId: string) => {
      const ws = workspaceRef.current;
      const target = ws.analyses.find((a) => a.id === analysisId);
      if (!target) return;
      commitWorkspace(
        (prev) => ({
          ...prev,
          analyses: prev.analyses.filter((a) => a.id !== analysisId),
          plots: prev.plots.map((p) => ({
            ...p,
            analysisIds: p.analysisIds.filter((aid) => aid !== analysisId),
            brackets: p.brackets.map((b) =>
              b.sourceAnalysisId === analysisId ? { ...b, sourceAnalysisId: undefined } : b,
            ),
            annotations: p.annotations.map((ann) =>
              ann.sourceAnalysisId === analysisId ? { ...ann, sourceAnalysisId: undefined } : ann,
            ),
          })),
        }),
        {
          action: 'delete_analysis',
          targetId: analysisId,
          summary: `Deleted analysis "${target.name}"`,
        },
      );
      if (section === 'analyses' && activeId === analysisId) {
        const nextAn = ws.analyses.find((a) => a.id !== analysisId);
        if (nextAn) setSelection('analyses', nextAn.id);
        else if (ws.tables[0]) setSelection('tables', ws.tables[0].id);
        else setActiveId('');
      }
      notify(`Deleted analysis "${target.name}" — ⌘Z to undo`);
    },
    [section, activeId, commitWorkspace, setSelection, notify],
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
        undefined,
        summary ? undefined : { coalesceKey: `plot:${plotId}` },
      );
    },
    [commitWorkspace],
  );

  const deletePlot = useCallback(
    (plotId: string) => {
      const ws = workspaceRef.current;
      const target = ws.plots.find((p) => p.id === plotId);
      if (!target) return;
      commitWorkspace(
        (prev) => ({
          ...prev,
          plots: prev.plots.filter((p) => p.id !== plotId),
          layouts: prev.layouts.map((l) => ({
            ...l,
            panels: l.panels.filter((panel) => panel.plotId !== plotId),
          })),
        }),
        {
          action: 'delete_plot',
          targetId: plotId,
          summary: `Deleted graph "${target.name}"`,
        },
      );
      if (section === 'graphs' && activeId === plotId) {
        const nextPlot = ws.plots.find((p) => p.id !== plotId);
        if (nextPlot) setSelection('graphs', nextPlot.id);
        else if (ws.tables[0]) setSelection('tables', ws.tables[0].id);
        else setActiveId('');
      }
      notify(`Deleted graph "${target.name}" — ⌘Z to undo`);
    },
    [section, activeId, commitWorkspace, setSelection, notify],
  );

  const addLayout = useCallback(
    (name?: string): LayoutSpec => {
      const id = `layout-${Date.now().toString(36)}`;
      const layout = createDefaultLayoutSpec({
        id,
        name: name ?? `Figure ${workspace.layouts.length + 1} (Nature 2-Col)`,
        journalPreset: 'nature-2col',
        widthMm: 183,
        heightMm: 120,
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
        undefined,
        summary ? undefined : { coalesceKey: `layout:${layoutId}` },
      );
    },
    [commitWorkspace],
  );

  const deleteLayout = useCallback(
    (layoutId: string) => {
      const ws = workspaceRef.current;
      const target = ws.layouts.find((l) => l.id === layoutId);
      if (!target) return;
      commitWorkspace(
        (prev) => ({
          ...prev,
          layouts: prev.layouts.filter((l) => l.id !== layoutId),
        }),
        {
          action: 'delete_layout',
          targetId: layoutId,
          summary: `Deleted layout "${target.name}"`,
        },
      );
      if (section === 'layouts' && activeId === layoutId) {
        const nextLay = ws.layouts.find((l) => l.id !== layoutId);
        if (nextLay) setSelection('layouts', nextLay.id);
        else if (ws.plots[0]) setSelection('graphs', ws.plots[0].id);
        else if (ws.tables[0]) setSelection('tables', ws.tables[0].id);
        else setActiveId('');
      }
      notify(`Deleted layout "${target.name}" — ⌘Z to undo`);
    },
    [section, activeId, commitWorkspace, setSelection, notify],
  );

  const renameEntity = useCallback(
    (targetSection: StudioSection, id: string, newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      commitWorkspace(
        (prev) => {
          switch (targetSection) {
            case 'tables':
              return { ...prev, tables: prev.tables.map((t) => (t.id === id ? { ...t, name: trimmed } : t)) };
            case 'transforms':
              return { ...prev, transforms: prev.transforms.map((t) => (t.id === id ? { ...t, name: trimmed } : t)) };
            case 'analyses':
              return { ...prev, analyses: prev.analyses.map((a) => (a.id === id ? { ...a, name: trimmed } : a)) };
            case 'graphs':
              return { ...prev, plots: prev.plots.map((p) => (p.id === id ? { ...p, name: trimmed } : p)) };
            case 'layouts':
              return { ...prev, layouts: prev.layouts.map((l) => (l.id === id ? { ...l, name: trimmed } : l)) };
          }
        },
        {
          action: 'rename_entity',
          targetId: id,
          summary: `Renamed ${targetSection.slice(0, -1)} to "${trimmed}"`,
        },
        undefined,
        { coalesceKey: `rename:${targetSection}:${id}` },
      );
    },
    [commitWorkspace],
  );

  const duplicateEntity = useCallback(
    (targetSection: StudioSection, id: string) => {
      const ws = workspaceRef.current;
      const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 4)}`;
      if (targetSection === 'tables') {
        const src = ws.tables.find((t) => t.id === id);
        if (!src) return;
        const copy: DataTable = {
          ...deepCloneJson(src),
          id: `${src.id}-copy-${suffix}`,
          name: `${src.name} (Copy)`,
        };
        commitWorkspace(
          (prev) => ({ ...prev, tables: [...prev.tables, copy] }),
          { action: 'duplicate_table', targetId: copy.id, summary: `Duplicated table "${src.name}"` },
          [copy.id],
        );
        setSelection('tables', copy.id);
        notify(`Duplicated "${src.name}"`);
        return;
      }
      if (targetSection === 'transforms') {
        const src = ws.transforms.find((t) => t.id === id);
        if (!src) return;
        const copy: TransformNode = {
          ...deepCloneJson(src),
          id: `${src.id}-copy-${suffix}`,
          name: `${src.name} (Copy)`,
        };
        commitWorkspace(
          (prev) => ({ ...prev, transforms: [...prev.transforms, copy] }),
          { action: 'duplicate_transform', targetId: copy.id, summary: `Duplicated transform "${src.name}"` },
          [copy.id],
        );
        setSelection('transforms', copy.id);
        notify(`Duplicated "${src.name}"`);
        return;
      }
      if (targetSection === 'analyses') {
        const src = ws.analyses.find((a) => a.id === id);
        if (!src) return;
        const copy: AnalysisNode = {
          ...deepCloneJson(src),
          id: `${src.id}-copy-${suffix}`,
          name: `${src.name} (Copy)`,
        };
        commitWorkspace(
          (prev) => ({ ...prev, analyses: [...prev.analyses, copy] }),
          { action: 'duplicate_analysis', targetId: copy.id, summary: `Duplicated analysis "${src.name}"` },
          [copy.id],
        );
        setSelection('analyses', copy.id);
        notify(`Duplicated "${src.name}"`);
        return;
      }
      if (targetSection === 'graphs') {
        const src = ws.plots.find((p) => p.id === id);
        if (!src) return;
        const copy: PlotSpec = {
          ...deepCloneJson(src),
          id: `${src.id}-copy-${suffix}`,
          name: `${src.name} (Copy)`,
        };
        commitWorkspace(
          (prev) => ({ ...prev, plots: [...prev.plots, copy] }),
          { action: 'duplicate_plot', targetId: copy.id, summary: `Duplicated graph "${src.name}"` },
        );
        setSelection('graphs', copy.id);
        notify(`Duplicated "${src.name}"`);
        return;
      }
      if (targetSection === 'layouts') {
        const src = ws.layouts.find((l) => l.id === id);
        if (!src) return;
        const copy: LayoutSpec = {
          ...deepCloneJson(src),
          id: `${src.id}-copy-${suffix}`,
          name: `${src.name} (Copy)`,
          panels: src.panels.map((p, i) => ({ ...deepCloneJson(p), id: `panel-${suffix}-${i + 1}` })),
        };
        commitWorkspace(
          (prev) => ({ ...prev, layouts: [...prev.layouts, copy] }),
          { action: 'duplicate_layout', targetId: copy.id, summary: `Duplicated layout "${src.name}"` },
        );
        setSelection('layouts', copy.id);
        notify(`Duplicated "${src.name}"`);
      }
    },
    [commitWorkspace, setSelection, notify],
  );

  const applyGuardrailFix = useCallback(
    (diag: GuardrailDiagnostic) => {
      const currentWs = workspaceRef.current;
      const outcome = applyGuardrailFixToWorkspace(currentWs, resolvedTables, diag);
      if (outcome.workspace !== currentWs) {
        pushHistoryAndSetWorkspace(outcome.workspace, currentWs);
        runEvaluation(outcome.workspace);
        if (outcome.focus) {
          setSelection(outcome.focus.section, outcome.focus.id);
        }
      }
      notify(outcome.message);
    },
    [resolvedTables, pushHistoryAndSetWorkspace, runEvaluation, setSelection, notify],
  );

  const handleDropFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      const first = list[0];
      try {
        const bytes = new Uint8Array(await first.arrayBuffer());
        const handoffPayload = tryParseSuiteHandoffJson(bytes);
        if (handoffPayload) {
          receiveSuiteHandoff(handoffPayload, 'file');
          return;
        }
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
    [notify, openInstrumentImport, receiveSuiteHandoff],
  );

  const toggleStrictOffline = useCallback(
    async (next: boolean) => {
      if (isDesktop) {
        const val = await setDesktopStrictOffline(next);
        if (isOsiMobile) {
          await setOsiPlatformStrictOffline(val);
        }
        strictOfflineRef.current = val;
        setStrictOfflineState(val);
        if (val) {
          updateCheckGenRef.current++;
          setAvailableRelease(null);
          setUpdateError(null);
          setUpdateStatus('offline');
        }
        notify(val ? 'Strict Offline Mode enabled' : 'Strict Offline Mode disabled (allowlisted HTTPS enabled)');
        return;
      }
      strictOfflineRef.current = next;
      setStrictOfflineState(next);
      writeStorage(STORAGE_STRICT_OFFLINE_KEY, next ? 'true' : 'false');
      if (next) {
        updateCheckGenRef.current++;
        setAvailableRelease(null);
        setUpdateError(null);
        setUpdateStatus('offline');
      }
      notify(next ? 'Strict Offline Mode enabled' : 'Strict Offline Mode disabled');
    },
    [isDesktop, isOsiMobile, notify],
  );

  const sendFigureToFigSmith = useCallback(async (): Promise<boolean> => {
    const host = getOsiHost();
    const ws = workspaceRef.current;
    const snap = snapshotRef.current;
    const targetLayout =
      sectionRef.current === 'layouts'
        ? ws.layouts.find((l) => l.id === activeIdRef.current)
        : undefined;
    const targetPlot =
      ws.plots.find((p) => p.id === activeIdRef.current) ??
      ws.plots.find((p) => p.sourceId === activeIdRef.current) ??
      ws.plots[0];

    const scene = targetLayout
      ? buildResolvedLayoutScene(targetLayout, ws, snap, resolvedTables, { mode: 'export' })
      : targetPlot
        ? buildResolvedPlotScene(targetPlot, ws, snap, resolvedTables, { mode: 'export' })
        : null;

    if (!scene) {
      notify('Create a graph or figure layout before sending to FigSmith');
      return false;
    }

    const label = targetLayout?.name || targetPlot?.name || ws.name || 'SigCurve Figure';
    const cleanLabel =
      label
        .normalize('NFC')
        .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
        .replace(/(?:^|\s)(?:\/|~\/|[A-Za-z]:\/|file:|\\)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 512) || 'SigCurve Figure';
    const upstreamRawInputSha256s = extractWorkspaceRawInputSha256s(ws.metadata);
    const fileName = slugFilename(cleanLabel, 'svg');
    const provenanceMetadata = buildFigureProvenanceMetadata(
      ws,
      snapshotFreshRef.current ? snap : undefined,
      cleanLabel,
    );
    const svg = exportSceneToSvg(scene, {
      includeGeneratorComment: true,
      provenanceMetadata,
    });
    const bytes = new TextEncoder().encode(svg);

    if (host) {
      try {
        const paletteId = (targetPlot?.palette?.replace(/_/g, '-') ?? 'okabe-ito').normalize('NFC');
        const journalPreset = targetLayout?.journalPreset ?? targetPlot?.journalPreset;
        let sourceSha256: string | undefined;
        if (typeof globalThis.crypto?.subtle?.digest === 'function') {
          const digestBuf = await globalThis.crypto.subtle.digest(
            'SHA-256',
            bytes.slice().buffer as ArrayBuffer,
          );
          sourceSha256 = Array.from(new Uint8Array(digestBuf), (b) =>
            b.toString(16).padStart(2, '0'),
          ).join('');
        }
        const handoff = await createOsiHandoff({
          fromStudio: 'sigcurve',
          toStudio: 'figsmith',
          mimeType: 'image/svg+xml',
          label: cleanLabel,
          fileName,
          bytes,
          payloadContract: 'osi.panel.svg/1',
          ...(sourceSha256 ? { sourceSha256 } : {}),
          rawInputSha256s: upstreamRawInputSha256s,
          styleContract: {
            paletteId,
            fontFloorPt: 7,
            ...(journalPreset ? { journalPreset } : {}),
          },
          calibration: {
            status: 'refused',
            umPerPx: null,
          },
          metadata: {
            workspaceName: ws.name,
            widthMm: scene.widthMm,
            heightMm: scene.heightMm,
            kind: targetLayout ? 'layout' : 'plot',
          },
        });
        if (host.platform === 'ios' || host.platform === 'ipados') {
          void triggerOsiHaptic('success');
        }
        notify(`Sending "${cleanLabel}" to FigSmith…`);
        await host.openStudio('figsmith', { handoffId: handoff.handoffId });
        return true;
      } catch (err) {
        notify(`Failed to send to FigSmith: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    }

    if (isStandaloneDesktop) {
      try {
        const saved = await writeOsiHandoffToDesktopVault({
          toApp: 'figsmith',
          payloadContract: 'osi.panel.svg/1',
          mimeType: 'image/svg+xml',
          label: cleanLabel,
          fileName,
          bytes,
          widthMm: scene.widthMm,
          heightMm: scene.heightMm,
          paletteId: targetPlot?.palette?.replace(/_/g, '-') ?? 'okabe-ito',
          rawInputSha256s: upstreamRawInputSha256s,
        });
        notify(`Sent "${cleanLabel}" to OSI Vault for FigSmith (${saved.handoffId})`);
        return true;
      } catch (err) {
        notify(`Failed to save FigSmith handoff: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    }

    notify('Send to FigSmith is available in SigCurve Desktop and Open Science Infra');
    return false;
  }, [isStandaloneDesktop, notify, resolvedTables]);

  const shareActiveFigure = useCallback(async (): Promise<boolean> => {
    const ws = workspaceRef.current;
    const snap = snapshotRef.current;
    const targetLayout =
      sectionRef.current === 'layouts'
        ? ws.layouts.find((l) => l.id === activeIdRef.current)
        : undefined;
    const targetPlot =
      ws.plots.find((p) => p.id === activeIdRef.current) ??
      ws.plots.find((p) => p.sourceId === activeIdRef.current) ??
      ws.plots[0];

    const scene = targetLayout
      ? buildResolvedLayoutScene(targetLayout, ws, snap, resolvedTables, { mode: 'export' })
      : targetPlot
        ? buildResolvedPlotScene(targetPlot, ws, snap, resolvedTables, { mode: 'export' })
        : null;

    try {
      if (scene) {
        const label = targetLayout?.name || targetPlot?.name || ws.name || 'SigCurve Figure';
        const provenanceMetadata = buildFigureProvenanceMetadata(
          ws,
          snapshotFreshRef.current ? snap : undefined,
          label,
        );
        const pdfBytes = exportSceneToPdf(scene, { provenanceMetadata });
        const fileName = slugFilename(label, 'pdf');
        if (isOsiMobile) {
          await saveOrShareFileOsi(fileName, pdfBytes, 'application/pdf');
          void triggerOsiHaptic('success');
        }
        notify(`Shared ${fileName}`);
        return true;
      }

      const jsonBytes = new TextEncoder().encode(
        serializeWorkspace(ws, { stripComputedSnapshot: true }),
      );
      const fileName = slugFilename(ws.name || 'sigcurve-project', 'sigcurve.json');
      if (isOsiMobile) {
        await saveOrShareFileOsi(fileName, jsonBytes, 'application/json');
        void triggerOsiHaptic('success');
      }
      notify(`Shared ${fileName}`);
      return true;
    } catch (err) {
      notify(`Share failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }, [isOsiMobile, notify, resolvedTables]);

  const importFilesWithOsiPicker = useCallback(async (): Promise<boolean> => {
    if (!isOsiMobile) return false;
    try {
      const picked = await pickOsiFiles(
        ['sigcurve', 'json', 'pzfx', 'prism', 'xlsx', 'csv', 'tsv', 'txt', 'xml'],
        true,
      );
      if (!picked || picked.length === 0) return false;
      for (const file of picked) {
        const bytes = await readOsiVaultBytes(file.path);
        importIncomingBytesIntoWorkspace(file.name, bytes, { appendAsNewTable: true });
      }
      void triggerOsiHaptic('success');
      return true;
    } catch (err) {
      notify(`File import failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }, [isOsiMobile, importIncomingBytesIntoWorkspace, notify]);

  const setCheckUpdatesOnStartup = useCallback((enabled: boolean) => {
    setCheckUpdatesOnStartupState(enabled);
    writeCheckUpdatesOnStartup(enabled);
  }, []);

  const dismissUpdateVersion = useCallback((version: string) => {
    writeDismissedUpdateVersion(version);
    setDismissedUpdateVersionState(version);
  }, []);

  const checkForUpdatesNow = useCallback(async (): Promise<UpdateCheckResult> => {
    if (strictOfflineRef.current || strictOffline) {
      setUpdateStatus('offline');
      setUpdateError(null);
      return {
        status: 'offline',
        currentVersion: SIGCURVE_APP_VERSION,
      };
    }

    const gen = ++updateCheckGenRef.current;
    setUpdateStatus('checking');
    setUpdateError(null);

    const res = await checkForUpdates({
      currentVersion: SIGCURVE_APP_VERSION,
      strictOffline: false,
      isDesktop,
      invokeDesktopCheck: isDesktop ? checkLatestReleaseDesktop : undefined,
    });

    if (strictOfflineRef.current || updateCheckGenRef.current !== gen) {
      setUpdateStatus('offline');
      setAvailableRelease(null);
      setUpdateError(null);
      return {
        status: 'offline',
        currentVersion: SIGCURVE_APP_VERSION,
      };
    }

    setUpdateStatus(res.status);
    setUpdateLastCheckedAt(res.checkedAt ?? null);
    if (res.status === 'up-to-date' || res.status === 'update-available') {
      recordUpdateCheckTimestamp();
    }
    if (res.release) {
      setAvailableRelease(res.release);
    }
    setUpdateError(res.error ?? null);
    return res;
  }, [isDesktop, strictOffline]);

  const openUpdateUrl = useCallback(
    async (url: string) => {
      if (isDesktop) {
        if (url === SIGCURVE_DOWNLOAD_PAGE_URL) {
          notify('Checking Ed25519-signed update…');
          try {
            const outcome = await installSignedUpdateDesktop();
            if (outcome === 'installed') {
              notify('Signed update installed — restarting…');
              return;
            }
            if (outcome === 'up-to-date') {
              notify('SigCurve is already on the latest signed release.');
              return;
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (/strict offline/i.test(msg)) {
              notify(msg);
              return;
            }
            // Fall through to opening the verified download URL if signed install fails
          }
        }
        try {
          await openReleaseUrlDesktop(url);
          return;
        } catch (err) {
          notify(
            `Could not open release link: ${err instanceof Error ? err.message : String(err)}`,
          );
          return;
        }
      }
      if (typeof window !== 'undefined') {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },
    [isDesktop, notify],
  );

  // Quiet daily startup update check (enabled by default on Desktop, opt-in on Web; strictly blocked in Strict Offline Mode or OSI iOS)
  useEffect(() => {
    if (
      isOsiMobile ||
      !desktopOfflineHydrated ||
      !checkUpdatesOnStartup ||
      strictOffline ||
      isNotionEmbedMode() ||
      startupUpdateCheckedRef.current
    ) {
      return;
    }
    if (!shouldRunScheduledUpdateCheck()) {
      startupUpdateCheckedRef.current = true;
      return;
    }
    startupUpdateCheckedRef.current = true;
    const timer = window.setTimeout(() => {
      void checkForUpdatesNow();
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [isOsiMobile, desktopOfflineHydrated, checkUpdatesOnStartup, strictOffline, checkForUpdatesNow]);

  const hasVisibleUpdateBanner =
    !isOsiMobile &&
    updateStatus === 'update-available' &&
    availableRelease !== null &&
    !isUpdateDismissed(availableRelease.version, dismissedUpdateVersion);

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

  const snapshotFresh =
    !computing &&
    !evaluationFailed &&
    snapshotSource.tables === workspace.tables &&
    snapshotSource.transforms === workspace.transforms &&
    snapshotSource.analyses === workspace.analyses;
  snapshotFreshRef.current = snapshotFresh;

  const integrityAudit = useMemo<StudyIntegrityAudit>(
    () => auditStudyIntegrity(workspace),
    [workspace],
  );

  // Memoized strictly on scientific/audit sub-references so plot styling, drags, and color
  // picks cost 0 ms and never re-hash tables on the main thread.
  const reproducibilitySummary = useMemo<WorkspaceReproducibilitySummary>(
    () =>
      summarizeWorkspaceReproducibility(
        workspace,
        snapshotFresh ? snapshot : undefined,
        snapshotFresh ? evaluationErrors : undefined,
      ),
    [
      workspace.id,
      workspace.name,
      workspace.schemaVersion,
      workspace.tables,
      workspace.transforms,
      workspace.analyses,
      workspace.reproducibilityLock,
      workspace.provenance,
      snapshot,
      snapshotFresh,
      evaluationErrors,
    ],
  );

  const lockStudySnapshot = useCallback(
    (note?: string) => {
      let lockMsg = 'Locked reproducibility snapshot';
      const now = new Date().toISOString();
      commitWorkspace((prev) => {
        const res = lockWorkspaceSnapshot(prev, {
          note,
          now,
          snapshotOverride: snapshotFresh ? snapshotRef.current : undefined,
          errorsOverride: snapshotFresh ? evaluationErrors : undefined,
        });
        lockMsg = `Locked snapshot v${res.lock.engineVersion} (data ${res.lock.rawDataSha256.slice(0, 12)})`;
        return res.workspace;
      });
      notify(lockMsg);
    },
    [commitWorkspace, notify, snapshotFresh, evaluationErrors],
  );

  const unlockStudySnapshot = useCallback(() => {
    if (!workspaceRef.current.reproducibilityLock) return;
    commitWorkspace((prev) => unlockWorkspaceSnapshot(prev));
    notify('Unlocked reproducibility snapshot');
  }, [commitWorkspace, notify]);

  const handoffMeta = useMemo<WorkspaceHandoffMeta | null>(
    () => getWorkspaceHandoffMeta(workspace),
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
    (tableId: string, options: { clearYData?: boolean } = {}): CloneFamilyResult | null => {
      const ws = workspaceRef.current;
      const cloned = cloneFamilyTemplateInWorkspace(ws, tableId, options);
      if (!cloned) {
        notify('Select a data table to clone its Prism family');
        return null;
      }
      const dirtyIds = [
        cloned.result.tableId,
        ...cloned.result.transformIds,
        ...cloned.result.analysisIds,
      ];
      const modeLabel = options.clearYData ? 'empty template (X kept, Y cleared)' : 'family template';
      commitWorkspace(
        () => cloned.workspace,
        {
          action: options.clearYData ? 'clone_empty_template' : 'clone_family_template',
          targetId: cloned.result.tableId,
          summary: `Cloned ${modeLabel} from "${cloned.sourceTableName}" (${cloned.result.analysisIds.length} analyses, ${cloned.result.plotIds.length} graphs)`,
        },
        dirtyIds,
      );
      setSelection('tables', cloned.result.tableId);
      const aCount = cloned.result.analysisIds.length;
      const pCount = cloned.result.plotIds.length;
      notify(
        options.clearYData
          ? `Cloned empty template from "${cloned.sourceTableName}" (X kept, Y cleared · +${aCount} analysis${aCount === 1 ? '' : 'es'}, +${pCount} graph${pCount === 1 ? '' : 's'})`
          : `Cloned "${cloned.sourceTableName}" family (+1 table, +${aCount} analysis${aCount === 1 ? '' : 'es'}, +${pCount} graph${pCount === 1 ? '' : 's'})`,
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
      const targets = resolveStudioContextTargets({
        workspace: ws,
        section: sectionRef.current,
        activeId: activeIdRef.current,
        splitView,
        splitTable,
        splitPlot,
      });
      const targetTable =
        (tableId ? ws.tables.find((t) => t.id === tableId) : undefined) ??
        targets.table;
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
    [splitView, splitTable, splitPlot, commitWorkspace, setSelection, notify],
  );

  const critiqueAndFixActivePlot = useCallback(() => {
    const ws = workspaceRef.current;
    const targets = resolveStudioContextTargets({
      workspace: ws,
      section: sectionRef.current,
      activeId: activeIdRef.current,
      splitView,
      splitTable,
      splitPlot,
    });
    const targetPlot = targets.plot;
    if (!targetPlot) {
      notify('Create a publication plot first to critique');
      return;
    }
    const linked = resolvePlotLinkedResults(targetPlot, ws, snapshotRef.current);
    const scene = buildResolvedPlotScene(targetPlot, ws, snapshotRef.current, resolvedTables, {
      mode: 'export',
    });
    if (!scene) {
      notify('No data table linked to the active plot');
      return;
    }
    const critique = proposeFigureCritique(targetPlot, scene, linked);
    if (critique.issues.length === 0) {
      openAssistant('reviewer');
      notify(`Figure passed critique (${critique.score}/100 · Grade ${critique.grade})`);
      return;
    }
    // applyCritiqueFixes skips issues that need the user's decision, so count only the safe ones.
    const fixCount = critique.issues.filter((issue) => issue.safeAutoFix !== false).length;
    const reviewCount = critique.issues.length - fixCount;
    const reviewNote = `${reviewCount} figure issue${reviewCount === 1 ? ' needs' : 's need'} your review`;
    if (fixCount === 0) {
      openAssistant('reviewer');
      notify(`${reviewNote} (${critique.score}/100)`);
      return;
    }
    updatePlot(
      targetPlot.id,
      (p) => critique.applyCritiqueFixes(p),
      `Applied ${fixCount} figure critique fix(es)`,
    );
    setSelection('graphs', targetPlot.id);
    notify(
      `Fixed ${fixCount} figure issue${fixCount === 1 ? '' : 's'} (was ${critique.score}/100)${reviewCount > 0 ? `. ${reviewNote}` : ''}`,
    );
  }, [splitView, splitTable, splitPlot, resolvedTables, updatePlot, setSelection, openAssistant, notify]);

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
      snapshotFresh,
      evaluationFailed,
      reproducibilitySummary,
      lockStudySnapshot,
      unlockStudySnapshot,
      toast,
      notify,
      canUndo: past.length > 0,
      canRedo: future.length > 0,
      undoCount: past.length,
      redoCount: future.length,
      undo,
      redo,
      isDesktop,
      isOsiMobile,
      strictOffline,
      toggleStrictOffline,
      sendFigureToFigSmith,
      shareActiveFigure,
      importFilesWithOsiPicker,
      appVersion: SIGCURVE_APP_VERSION,
      updateStatus,
      availableRelease,
      updateError,
      updateLastCheckedAt,
      checkUpdatesOnStartup,
      dismissedUpdateVersion,
      hasVisibleUpdateBanner,
      setCheckUpdatesOnStartup,
      checkForUpdatesNow,
      dismissUpdateVersion,
      openUpdateUrl,
      wsStatus,
      wsLogs,
      connectedAgents,
      activeAgentLabel:
        connectedAgents.length === 0
          ? null
          : connectedAgents.length === 1
            ? connectedAgents[0]!.displayName
            : `${connectedAgents[0]!.displayName} +${connectedAgents.length - 1}`,
      reconnectWs,
      syncWorkspaceToWs,
      handoffMeta,
      receiveSuiteHandoff,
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
      updateTableMetadata,
      renameTableColumn,
      deleteTable,
      toggleCellExclusion,
      addTransform,
      updateTransform,
      deleteTransform,
      addAnalysis,
      updateAnalysis,
      updateAnalysisSpec,
      deleteAnalysis,
      addPlot,
      updatePlot,
      deletePlot,
      addLayout,
      updateLayout,
      deleteLayout,
      renameEntity,
      duplicateEntity,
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
      snapshotFresh,
      evaluationFailed,
      reproducibilitySummary,
      lockStudySnapshot,
      unlockStudySnapshot,
      toast,
      notify,
      past.length,
      future.length,
      undo,
      redo,
      isDesktop,
      isOsiMobile,
      strictOffline,
      toggleStrictOffline,
      sendFigureToFigSmith,
      shareActiveFigure,
      importFilesWithOsiPicker,
      updateStatus,
      availableRelease,
      updateError,
      updateLastCheckedAt,
      checkUpdatesOnStartup,
      dismissedUpdateVersion,
      hasVisibleUpdateBanner,
      setCheckUpdatesOnStartup,
      checkForUpdatesNow,
      dismissUpdateVersion,
      openUpdateUrl,
      wsStatus,
      wsLogs,
      connectedAgents,
      reconnectWs,
      syncWorkspaceToWs,
      handoffMeta,
      receiveSuiteHandoff,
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
      updateTableMetadata,
      renameTableColumn,
      deleteTable,
      toggleCellExclusion,
      addTransform,
      updateTransform,
      deleteTransform,
      addAnalysis,
      updateAnalysis,
      updateAnalysisSpec,
      deleteAnalysis,
      addPlot,
      updatePlot,
      deletePlot,
      addLayout,
      updateLayout,
      deleteLayout,
      renameEntity,
      duplicateEntity,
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
