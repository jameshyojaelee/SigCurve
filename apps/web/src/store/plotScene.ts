/**
 * Canonical Plot & Multi-Panel Layout Scene Builder for SigCurve Web Studio.
 *
 * Unifies scene assembly across PlotCanvas, Inspector export, TopToolbar export,
 * FigureComposer, NotionModal, NotionEmbedView, AssistantDrawer, and store critique
 * so fitted curves and auto-generated significance brackets shown live on canvas
 * appear identically across all SVG/PDF/EPS/PNG/TIFF exports and embeds.
 */

import {
  buildLayoutScene,
  buildPlotScene,
  type AnalysisResult,
  type ComputedWorkspaceSnapshot,
  type CvdSimulationMode,
  type DataTable,
  type LayoutSpec,
  type PlotSpec,
  type SceneDocument,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core';

export interface BuildResolvedPlotSceneOptions {
  /** Override dimensions (e.g. for FigureComposer panels or popover thumbnails). */
  widthMm?: number;
  heightMm?: number;
  /**
   * - `'export'` (default): forces `cvdSimulation: 'none'` so preview colorblind filters never leak into exports.
   * - `'preview'`: applies `cvdPreview` when set, otherwise `plot.cvdSimulation`.
   */
  mode?: 'preview' | 'export';
  cvdPreview?: CvdSimulationMode;
}

/**
 * Resolve all analysis results attached to a plot, matching PlotCanvas's live behavior:
 * uses explicit `plot.analysisIds` when present, and falls back to enabled workspace
 * analyses targeting the same `plot.sourceId` when `plot.analysisIds` has no resolved results.
 */
export function resolvePlotLinkedResults(
  plot: PlotSpec,
  workspace: SigCurveWorkspace,
  snapshot: ComputedWorkspaceSnapshot,
): AnalysisResult[] {
  const out: AnalysisResult[] = [];
  const seen = new Set<string>();
  for (const id of plot.analysisIds) {
    const res = snapshot.results[id];
    if (res && !seen.has(id)) {
      seen.add(id);
      out.push(res);
    }
  }
  if (out.length === 0) {
    for (const an of workspace.analyses) {
      if (!an.enabled) continue;
      if (an.sourceId === plot.sourceId && snapshot.results[an.id] && !seen.has(an.id)) {
        seen.add(an.id);
        out.push(snapshot.results[an.id]);
      }
    }
  }
  return out;
}

export function resolvePlotSourceTable(
  plot: PlotSpec,
  workspace: SigCurveWorkspace,
  resolvedTables: Record<string, DataTable>,
): DataTable | undefined {
  return resolvedTables[plot.sourceId] ?? workspace.tables.find((t) => t.id === plot.sourceId);
}

export function buildResolvedPlotScene(
  plot: PlotSpec,
  workspace: SigCurveWorkspace,
  snapshot: ComputedWorkspaceSnapshot,
  resolvedTables: Record<string, DataTable>,
  options: BuildResolvedPlotSceneOptions = {},
): SceneDocument | null {
  const sourceTable = resolvePlotSourceTable(plot, workspace, resolvedTables);
  if (!sourceTable) return null;

  const linkedResults = resolvePlotLinkedResults(plot, workspace, snapshot);
  const mode = options.mode ?? 'export';
  const effectiveCvd: CvdSimulationMode =
    mode === 'export'
      ? 'none'
      : options.cvdPreview && options.cvdPreview !== 'none'
        ? options.cvdPreview
        : (plot.cvdSimulation ?? 'none');

  const effectiveSpec: PlotSpec =
    options.widthMm !== undefined ||
    options.heightMm !== undefined ||
    effectiveCvd !== plot.cvdSimulation
      ? {
          ...plot,
          ...(options.widthMm !== undefined ? { widthMm: options.widthMm } : {}),
          ...(options.heightMm !== undefined ? { heightMm: options.heightMm } : {}),
          cvdSimulation: effectiveCvd,
        }
      : plot;

  return buildPlotScene(effectiveSpec, sourceTable, linkedResults);
}

export function buildResolvedLayoutScene(
  layout: LayoutSpec,
  workspace: SigCurveWorkspace,
  snapshot: ComputedWorkspaceSnapshot,
  resolvedTables: Record<string, DataTable>,
  options: { mode?: 'preview' | 'export'; cvdPreview?: CvdSimulationMode } = {},
): SceneDocument {
  const mode = options.mode ?? 'export';
  const preRendered = new Map<string, SceneDocument>();
  for (const panel of layout.panels) {
    const plotSpec = workspace.plots.find((p) => p.id === panel.plotId);
    if (!plotSpec) continue;
    const panelScene = buildResolvedPlotScene(plotSpec, workspace, snapshot, resolvedTables, {
      widthMm: panel.widthMm,
      heightMm: panel.heightMm,
      mode,
      cvdPreview: options.cvdPreview,
    });
    if (panelScene) {
      preRendered.set(panel.id, panelScene);
    }
  }
  return buildLayoutScene(
    layout,
    {
      ...workspace,
      plots:
        mode === 'export'
          ? workspace.plots.map((p) => ({ ...p, cvdSimulation: 'none' as const }))
          : workspace.plots,
      computedSnapshot: snapshot,
    },
    preRendered,
  );
}
