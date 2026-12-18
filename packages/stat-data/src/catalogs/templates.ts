/**
 * Curated Biomedical Analysis & Figure Templates Catalog.
 *
 * Powers Studio "New from Template", CLI `sigcurve batch`, and MCP workflow discovery.
 */

import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type AnalysisSpec,
  type ColumnRepresentation,
  type JournalPresetId,
  type PaletteId,
  type PlotKind,
  type SigCurveWorkspace,
  type TableKind,
} from '@sigcurve/stat-core/schema';

export type TemplateCategory =
  | 'pharmacology'
  | 'biostatistics'
  | 'survival_diagnostics'
  | 'plate_qpcr'
  | 'multivariate'
  | 'handoff';

export interface WorkflowTemplate {
  id: string;
  name: string;
  category: TemplateCategory;
  description: string;
  tableKind: TableKind;
  plotKind: PlotKind;
  defaultRepresentation: ColumnRepresentation;
  journalPreset: JournalPresetId;
  palette: PaletteId;
  recommendedAnalyses: AnalysisSpec[];
  tags: readonly string[];
}

export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = [
  {
    id: 'dose-response-4pl',
    name: '4PL Dose–Response (Log IC50 / EC50)',
    category: 'pharmacology',
    description:
      'Log(inhibitor/agonist) vs. response variable-slope 4PL fit with asymmetric profile-likelihood 95% CIs, ROUT outlier audit, and EC50/IC50 guides.',
    tableKind: 'xy',
    plotKind: 'xy',
    defaultRepresentation: 'points_mean_sd',
    journalPreset: 'nature-1col',
    palette: 'okabe_ito',
    recommendedAnalyses: [
      {
        kind: 'nonlinear_regression',
        equationId: 'log_inhibitor_4pl',
        ciMethod: 'profile_likelihood',
        robustLoss: 'none',
        weighting: 'none',
        alpha: 0.05,
      },
    ],
    tags: ['IC50', 'EC50', '4PL', 'dose-response', 'pharmacology'],
  },
  {
    id: 'dose-response-5pl',
    name: '5PL Asymmetric Sigmoidal Dose–Response',
    category: 'pharmacology',
    description:
      'Five-parameter asymmetric logistic regression for skewed binding or potency curves with AICc comparison against symmetric 4PL.',
    tableKind: 'xy',
    plotKind: 'xy',
    defaultRepresentation: 'points_mean_sd',
    journalPreset: 'nature-1col',
    palette: 'okabe_ito',
    recommendedAnalyses: [
      {
        kind: 'nonlinear_regression',
        equationId: 'asymmetric_5pl',
        ciMethod: 'profile_likelihood',
        compareWith: {
          mode: 'null_equation',
          nullEquationId: 'log_inhibitor_4pl',
          method: 'aicc',
        },
      },
    ],
    tags: ['5PL', 'asymmetric', 'AICc', 'dose-response'],
  },
  {
    id: 'enzyme-kinetics-mm',
    name: 'Michaelis–Menten Enzyme Kinetics',
    category: 'pharmacology',
    description:
      'Substrate velocity kinetics estimating Vmax and Km with profile-likelihood 95% confidence intervals and runs test for departure from model.',
    tableKind: 'xy',
    plotKind: 'xy',
    defaultRepresentation: 'points_mean_sd',
    journalPreset: 'nature-1col',
    palette: 'okabe_ito',
    recommendedAnalyses: [
      {
        kind: 'nonlinear_regression',
        equationId: 'michaelis_menten',
        ciMethod: 'profile_likelihood',
      },
    ],
    tags: ['Km', 'Vmax', 'kinetics', 'Michaelis-Menten'],
  },
  {
    id: 'nested-superplot',
    name: 'Nested SuperPlot (Zero Pseudoreplication)',
    category: 'biostatistics',
    description:
      'Hierarchical biological replicate + technical observation analysis via REML Nested ANOVA paired with a Lord et al. (JCB 2020) SuperPlot.',
    tableKind: 'nested',
    plotKind: 'superplot',
    defaultRepresentation: 'superplot',
    journalPreset: 'cell-1col',
    palette: 'okabe_ito',
    recommendedAnalyses: [
      {
        kind: 'nested_model',
        method: 'nested_one_way_anova',
        postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
        alpha: 0.05,
      },
    ],
    tags: ['SuperPlot', 'nested', 'replicates', 'REML', 'cell-biology'],
  },
  {
    id: 'column-points-mean-sd',
    name: '1-Way Group Comparison (Points + Mean ± SD)',
    category: 'biostatistics',
    description:
      'Weissgerber-compliant individual data points overlaid on Mean ± SD with Shapiro-Wilk/Brown-Forsythe diagnostics and 1-way ANOVA + Tukey HSD.',
    tableKind: 'column',
    plotKind: 'column',
    defaultRepresentation: 'points_mean_sd',
    journalPreset: 'nature-1col',
    palette: 'okabe_ito',
    recommendedAnalyses: [
      { kind: 'assumptions', alpha: 0.05 },
      {
        kind: 'one_way_anova',
        method: 'ordinary',
        postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
        alpha: 0.05,
      },
    ],
    tags: ['ANOVA', 'Tukey', 't-test', 'points', 'SD'],
  },
  {
    id: 'two-way-rm-reml',
    name: '2-Way Repeated Measures (REML Mixed-Effects)',
    category: 'biostatistics',
    description:
      'Handles longitudinal designs with missing dropouts automatically via exact profiled REML + Satterthwaite df + Šídák post-hoc contrasts.',
    tableKind: 'grouped',
    plotKind: 'grouped',
    defaultRepresentation: 'points_mean_sd',
    journalPreset: 'nature-1.5col',
    palette: 'okabe_ito',
    recommendedAnalyses: [
      {
        kind: 'reml_mixed',
        design: 'two_way_rm_row',
        dfMethod: 'satterthwaite',
        postHoc: { method: 'sidak', family: 'within_rows', alpha: 0.05 },
        alpha: 0.05,
      },
    ],
    tags: ['REML', 'mixed-effects', 'repeated-measures', 'missing-values'],
  },
  {
    id: 'kaplan-meier-survival',
    name: 'Kaplan–Meier Survival + Number-at-Risk Table',
    category: 'survival_diagnostics',
    description:
      'Product-limit survival curves with censoring ticks, asymmetric log-log 95% bands, Log-rank p-value, Mantel-Haenszel HR, and aligned risk table.',
    tableKind: 'survival',
    plotKind: 'survival',
    defaultRepresentation: 'points_mean_sd',
    journalPreset: 'nature-1col',
    palette: 'okabe_ito',
    recommendedAnalyses: [
      {
        kind: 'survival',
        comparisonTest: 'log_rank',
        ciType: 'log_log',
        alpha: 0.05,
      },
    ],
    tags: ['survival', 'Kaplan-Meier', 'log-rank', 'hazard-ratio', 'oncology'],
  },
  {
    id: 'roc-diagnostic',
    name: 'Diagnostic Biomarker ROC Curve (DeLong)',
    category: 'survival_diagnostics',
    description:
      'Receiver operating characteristic curve with exact DeLong AUC standard error, Wilson CIs, and optimal Youden J cutoff threshold.',
    tableKind: 'column',
    plotKind: 'roc',
    defaultRepresentation: 'points_mean_sd',
    journalPreset: 'nature-1col',
    palette: 'okabe_ito',
    recommendedAnalyses: [
      {
        kind: 'roc',
        seMethod: 'delong',
        direction: 'higher_is_positive',
        alpha: 0.05,
      },
    ],
    tags: ['ROC', 'AUC', 'DeLong', 'Youden', 'diagnostic'],
  },
  {
    id: 'qpcr-ddct',
    name: 'QuantStudio qPCR ΔΔCt Fold-Change Pipeline',
    category: 'plate_qpcr',
    description:
      'Ingests Thermo Fisher QuantStudio Ct exports, normalizes to endogenous reference gene via Livak 2^(−ΔΔCt), and tests treatment fold-changes.',
    tableKind: 'column',
    plotKind: 'column',
    defaultRepresentation: 'points_mean_sd',
    journalPreset: 'nature-1col',
    palette: 'okabe_ito',
    recommendedAnalyses: [
      {
        kind: 'one_way_anova',
        method: 'ordinary',
        postHoc: { method: 'dunnett', family: 'vs_control', alpha: 0.05 },
        alpha: 0.05,
      },
    ],
    tags: ['qPCR', 'ddCt', 'QuantStudio', 'Livak', 'Dunnett'],
  },
  {
    id: 'flowcyto-handoff',
    name: 'FlowCyto Immunophenotyping (.pzfx Handoff)',
    category: 'handoff',
    description:
      'Direct Two-Way grouped analysis of FlowCyto gated population frequencies exported via `.pzfx` with Type III 2-way ANOVA and FDR control.',
    tableKind: 'grouped',
    plotKind: 'grouped',
    defaultRepresentation: 'points_mean_sd',
    journalPreset: 'nature-1.5col',
    palette: 'okabe_ito',
    recommendedAnalyses: [
      {
        kind: 'two_way_anova',
        method: 'ordinary_type3',
        postHoc: { method: 'bh_fdr', family: 'within_rows', fdrQ: 0.05 },
        alpha: 0.05,
      },
    ],
    tags: ['FlowCyto', 'pzfx', 'immunophenotyping', '2-way-ANOVA'],
  },
  {
    id: 'correlation-pca-omics',
    name: 'Multivariate Correlation Matrix & PCA Biplot',
    category: 'multivariate',
    description:
      'Pairwise Pearson/Spearman correlation heatmap with BH-FDR stars alongside standardized SVD PCA scree and score/loading biplot.',
    tableKind: 'multiple_variables',
    plotKind: 'pca_biplot',
    defaultRepresentation: 'points_mean_sd',
    journalPreset: 'nature-2col',
    palette: 'okabe_ito',
    recommendedAnalyses: [
      { kind: 'correlation', method: 'pearson', fdrAdjust: true, alpha: 0.05 },
      { kind: 'pca', standardize: true, maxComponents: 5 },
    ],
    tags: ['PCA', 'biplot', 'correlation', 'heatmap', 'multivariate'],
  },
];

export function listWorkflowTemplates(): readonly WorkflowTemplate[] {
  return WORKFLOW_TEMPLATES;
}

export function getWorkflowTemplate(id: string): WorkflowTemplate | undefined {
  return WORKFLOW_TEMPLATES.find((t) => t.id === id);
}

/** Instantiate a starter `SigCurveWorkspace` pre-wired from a `WorkflowTemplate`. */
export function createWorkspaceFromTemplate(
  templateId: string,
  options: { name?: string; now?: string } = {},
): SigCurveWorkspace {
  const tpl = getWorkflowTemplate(templateId) ?? WORKFLOW_TEMPLATES[0];
  const now = options.now ?? '2026-01-01T00:00:00.000Z';
  const ws = createEmptyWorkspace({
    id: `ws-${tpl.id}`,
    name: options.name ?? tpl.name,
    description: tpl.description,
    now,
  });

  const tableId = 'tbl-1';
  const analysisIds: string[] = [];
  for (let i = 0; i < tpl.recommendedAnalyses.length; i++) {
    const aid = `an-${i + 1}`;
    analysisIds.push(aid);
    ws.analyses.push({
      id: aid,
      name: `${tpl.name} Analysis ${i + 1}`,
      sourceId: tableId,
      spec: tpl.recommendedAnalyses[i],
      enabled: true,
    });
  }

  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-1',
      name: tpl.name,
      sourceId: tableId,
      kind: tpl.plotKind,
      representation: tpl.defaultRepresentation,
      journalPreset: tpl.journalPreset,
      palette: tpl.palette,
      analysisIds,
    }),
  );

  return ws;
}
