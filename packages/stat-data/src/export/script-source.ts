import { evaluateWorkspace, resolveTwoSampleGroupIndices } from '@sigcurve/stat-core';
import type { AnalysisNode, ColumnTable, DataTable, SigCurveWorkspace, TwoSampleTestSpec } from '@sigcurve/stat-core/schema';

interface ScriptSelection {
  tableId?: string;
  plotId?: string;
  analysisId?: string;
}

export function resolveScriptSource(workspace: SigCurveWorkspace, options: ScriptSelection) {
  const requestedPlot = workspace.plots.find((p) => p.id === options.plotId);
  if (options.plotId && !requestedPlot) throw new Error('Cannot export script: selected plot not found');
  const requestedAnalysis = workspace.analyses.find((a) => a.id === options.analysisId);
  if (options.analysisId && !requestedAnalysis) {
    throw new Error('Cannot export script: selected analysis not found');
  }

  let derived: Record<string, DataTable> | undefined;
  const lookup = (id: string | undefined): DataTable | undefined => {
    if (!id) return undefined;
    const raw = workspace.tables.find((t) => t.id === id);
    if (raw || !workspace.transforms.some((t) => t.id === id)) return raw;
    // Recompute derived data from the current inputs without running unrelated analyses.
    derived ??= evaluateWorkspace({ ...workspace, analyses: [] }, { generateMethods: false }).resolvedTables;
    return derived[id];
  };

  // An explicit selection must resolve or fail. Only the implicit default may skip a broken plot.
  const explicitId = requestedPlot?.sourceId ?? options.tableId ?? requestedAnalysis?.sourceId;
  const sourceId =
    explicitId ??
    [...workspace.plots.map((p) => p.sourceId), workspace.tables[0]?.id].find((id) => lookup(id));
  const table = lookup(sourceId);
  if (!table) throw new Error('Cannot export script: no data table for the selected source');

  // A caller may identify a raw table together with a plot on one of its transforms.
  const lineage = new Set([table.id]);
  let transform = workspace.transforms.find((t) => t.id === table.id);
  while (transform && !lineage.has(transform.sourceId)) {
    const parent = transform.sourceId;
    lineage.add(parent);
    transform = workspace.transforms.find((t) => t.id === parent);
  }
  if (options.tableId && !lineage.has(options.tableId)) {
    throw new Error('Cannot export script: the selected table and plot refer to different sources');
  }
  const input = lineage.size > 1 ? workspace.tables.find((t) => lineage.has(t.id) && t.id !== table.id) : undefined;

  const plot = requestedPlot?.sourceId === sourceId
    ? requestedPlot
    : workspace.plots.find((p) => p.sourceId === sourceId);
  const local = workspace.analyses.filter((a) => a.enabled && a.sourceId === sourceId);
  const byId = new Map(local.map((a) => [a.id, a]));
  const linked = (plot?.analysisIds ?? []).flatMap((id) => byId.get(id) ?? []);
  // A missing explicit selection must never silently turn into a different test.
  const preferred = plot?.analysisIds.length ? linked[0] : local[0];
  const analysis = options.analysisId ? byId.get(options.analysisId) : preferred;
  const relevantAnalyses = analysis ? [...new Set([analysis, ...linked, ...local])] : [];
  return { table, plot, analysis, relevantAnalyses, input };
}

/** Keep repeated axis labels distinguishable without changing the workspace or the comparison keys. */
export function scriptColumnLabels(table: ColumnTable, analysis?: AnalysisNode): string[] {
  const labels = table.columns.map((c) => c.name);
  if (analysis?.spec.kind !== 'two_sample_test') return labels;
  // R string literals normalize line endings.
  if (new Set(labels.map((label) => label.replace(/\r\n?/g, '\n'))).size === labels.length) return labels;
  return labels.map((label, i) => `${i + 1}. ${label}`);
}

/** Resolve IDs before serialization. Use the same one-based source column numbers in both languages. */
export function scriptColumnPair(table: ColumnTable, spec: TwoSampleTestSpec) {
  const pair = resolveTwoSampleGroupIndices(table.columns, spec);
  if ('error' in pair) return pair;
  return { a: pair.a + 1, b: pair.b + 1 };
}
