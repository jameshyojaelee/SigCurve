import {
  describeTwoSampleDirection,
  distinctLabels,
  evaluateWorkspace,
  getEquation,
  resolveTwoSampleGroupIndices,
  withDistinctRows,
} from '@sigcurve/stat-core';
import {
  EquationIdSchema,
  type AnalysisNode,
  type ColumnTable,
  type DataTable,
  type EquationId,
  type OneWayAnovaSpec,
  type PostHocMethod,
  type SigCurveWorkspace,
  type TwoSampleTestSpec,
} from '@sigcurve/stat-core/schema';

interface ScriptSelection {
  tableId?: string;
  plotId?: string;
  analysisId?: string;
  layoutId?: string;
}

let catalogToSchemaEqMap: Map<string, EquationId> | null = null;

function getCatalogToSchemaEqMap(): Map<string, EquationId> {
  if (catalogToSchemaEqMap) return catalogToSchemaEqMap;
  const map = new Map<string, EquationId>();
  for (const schemaId of EquationIdSchema.options) {
    map.set(schemaId, schemaId);
    map.set(schemaId.toLowerCase(), schemaId);
    if (schemaId === 'custom') continue;
    const def = getEquation(schemaId);
    if (def?.id && !map.has(def.id)) {
      map.set(def.id, schemaId);
      map.set(def.id.toLowerCase(), schemaId);
    }
  }
  catalogToSchemaEqMap = map;
  return map;
}

/**
 * Normalize either a schema EquationId (e.g. `log_inhibitor_4pl`) or a catalog ID
 * (e.g. `dose_response_4pl_log_inhibitor`) into the canonical `EquationIdSchema` value.
 */
export function toSchemaEquationId(rawId: string): EquationId {
  const map = getCatalogToSchemaEqMap();
  const direct = map.get(rawId) ?? map.get(rawId.toLowerCase());
  if (direct) return direct;
  const def = getEquation(rawId);
  if (def?.id) {
    const viaCatalog = map.get(def.id) ?? map.get(def.id.toLowerCase());
    if (viaCatalog) return viaCatalog;
  }
  return rawId as EquationId;
}

/**
 * Disambiguate duplicate display labels deterministically without modifying unique labels.
 * Uses `\r\n?` -> `\n` normalization because R string literals normalize line endings.
 */
export function disambiguateScriptLabels(labels: readonly string[]): string[] {
  const normalized = labels.map((label) => label.replace(/\r\n?/g, '\n'));
  if (new Set(normalized).size === labels.length) {
    return [...labels];
  }
  return labels.map((label, i) => `${i + 1}. ${label}`);
}

export function resolveScriptSource(workspace: SigCurveWorkspace, options: ScriptSelection) {
  let effectivePlotId = options.plotId;
  if (options.layoutId) {
    const layout = workspace.layouts.find((l) => l.id === options.layoutId);
    if (!layout) {
      throw new Error('Cannot export script: selected layout not found');
    }
    if (!effectivePlotId && !options.tableId && !options.analysisId) {
      const firstPanelPlotId = layout.panels.find((p) =>
        workspace.plots.some((pl) => pl.id === p.plotId),
      )?.plotId;
      if (firstPanelPlotId) {
        effectivePlotId = firstPanelPlotId;
      }
    }
  }

  const requestedPlot = workspace.plots.find((p) => p.id === effectivePlotId);
  if (effectivePlotId && !requestedPlot) throw new Error('Cannot export script: selected plot not found');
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

/** Scripts tell the cells of a grouped table apart by label. Rows get the names used in the results. */
export function withDistinctLevels(table: DataTable): DataTable {
  if (table.kind !== 'grouped') return table;
  const names = distinctLabels(table.groups.map((g) => g.name));
  return { ...withDistinctRows(table), groups: table.groups.map((g, i) => ({ ...g, name: names[i]! })) };
}

/** Keep repeated axis labels distinguishable without changing the workspace or the comparison keys. */
export function scriptColumnLabels(table: ColumnTable, _analysis?: AnalysisNode): string[] {
  return disambiguateScriptLabels(table.columns.map((c) => c.name));
}

/** Resolve IDs before serialization. Use the same one-based source column numbers in both languages. */
export function scriptColumnPair(table: ColumnTable, spec: TwoSampleTestSpec) {
  const pair = resolveTwoSampleGroupIndices(table.columns, spec);
  if ('error' in pair) return pair;
  return { a: pair.a + 1, b: pair.b + 1 };
}

/** One line for the script to print: which group is subtracted from which, and what a one-sided test looks for. */
export function scriptComparison(table: ColumnTable, spec: TwoSampleTestSpec, pair: { a: number; b: number }): string {
  const labels = scriptColumnLabels(table);
  const [a, b] = [labels[pair.a - 1], labels[pair.b - 1]];
  const { difference, alternative } = describeTwoSampleDirection(spec.method, spec.tail, a!, b!);
  return `Comparison: ${difference}${alternative ? `, one-sided test for ${alternative}` : ''}`;
}

/** Pairwise comparisons that both scripts calculate after each one-way ANOVA. */
const SCRIPT_POST_HOC: Partial<Record<OneWayAnovaSpec['method'], readonly PostHocMethod[]>> = {
  ordinary: ['tukey', 'dunnett', 'games_howell', 'bonferroni', 'sidak', 'holm_sidak', 'bh_fdr', 'bky_fdr'],
  welch: ['games_howell'],
  kruskal_wallis: ['dunn'],
  rm_one_way: ['tukey', 'dunnett', 'bonferroni', 'sidak', 'holm_sidak', 'bh_fdr', 'bky_fdr'],
};

/** The chosen comparison if a script can calculate it. Any other is left out with a message, never printed unadjusted. */
export function scriptPostHoc(spec: OneWayAnovaSpec): { method?: PostHocMethod; omitted?: string } {
  const method = spec.postHoc?.method;
  if (!method || SCRIPT_POST_HOC[spec.method]?.includes(method)) return { method };
  return { omitted: `The pairwise comparisons (${method}) are not included in this script. See them in SigCurve.` };
}
