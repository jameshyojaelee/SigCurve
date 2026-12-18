/**
 * Built-In Biomedical Fixture Switcher for SigCurve Studio.
 *
 * Exposes all core publication biomedical workspaces:
 * - 4PL/5PL IC50 Dose-Response w/ non-destructive ROUT outlier exclusion
 * - Nested SuperPlot (3 Donors × 10 Cells, Lord et al. JCB 2020)
 * - 2-Way Repeated Measures w/ Missing Values (REML Mixed-Effects)
 * - Kaplan-Meier Oncology Survival + Number-at-Risk Table
 * - Diagnostic Biomarker ROC Curve (DeLong AUC + Youden J)
 * - QuantStudio qPCR ΔΔCt Livak Fold-Change Workspace
 * - FlowCyto `.pzfx` Immunophenotyping Handoff Workspace
 * - Multi-Variable Omics PCA & Correlation Matrix Workspace
 * - Nature 2-Column Multi-Panel Figure Showcase (a, b)
 */

import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type DataTable,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core';
import {
  BUILTIN_FIXTURES,
  FLOWCYTO_PZFX_HANDOFF_FIXTURE,
  QUANTSTUDIO_QPCR_RAW_FIXTURE,
  computeLivakDdCt,
  createMultiVarPcaTable,
  parseQuantStudioQpcr,
  readPzfx,
} from '@sigcurve/stat-data';

export type StudioFixtureCategory =
  | 'Pharmacology & Kinetics'
  | 'Cell Biology & Immunology'
  | 'Clinical & Biostatistics'
  | 'Multi-Panel & Instruments';

export const STUDIO_FIXTURE_CATEGORIES: readonly StudioFixtureCategory[] = [
  'Pharmacology & Kinetics',
  'Cell Biology & Immunology',
  'Clinical & Biostatistics',
  'Multi-Panel & Instruments',
];

export interface StudioFixtureOption {
  id: string;
  name: string;
  category: StudioFixtureCategory;
  description: string;
  buildWorkspace: () => SigCurveWorkspace;
}

function createQuantStudioQpcrWorkspace(): SigCurveWorkspace {
  const parsed = parseQuantStudioQpcr(QUANTSTUDIO_QPCR_RAW_FIXTURE);
  const ddct = computeLivakDdCt(parsed, {
    referenceGene: 'GAPDH',
    calibratorSample: 'Untreated',
    efficiency: 2.0,
    outputMode: 'fold_change',
  });

  const ws = createEmptyWorkspace({
    id: 'ws-qpcr-quantstudio',
    name: 'QuantStudio qPCR · IL6 Fold-Change (ΔΔCt)',
    description:
      'Thermo Fisher QuantStudio 6 Pro SYBR Green run normalized to GAPDH and calibrated to Untreated via Livak 2^-ΔΔCt.',
    now: '2026-01-15T12:00:00.000Z',
  });

  const firstTarget = ddct.perTargetTables.at(0);
  const primaryTable: DataTable = firstTarget ?? ddct.groupedTable;
  primaryTable.id = 'tbl-qpcr-il6';
  primaryTable.name = 'IL6 Relative Expression (2^-ΔΔCt)';
  ws.tables.push(primaryTable);

  if (firstTarget && ddct.groupedTable) {
    ddct.groupedTable.id = 'tbl-qpcr-grouped';
    ddct.groupedTable.name = 'All Targets ΔΔCt Summary';
    ws.tables.push(ddct.groupedTable);
  }

  ws.analyses.push({
    id: 'an-qpcr-anova',
    name: '1-Way ANOVA (Tukey HSD)',
    sourceId: primaryTable.id,
    spec: {
      kind: 'one_way_anova',
      method: 'ordinary',
      postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    },
    enabled: true,
  });

  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-qpcr-il6',
      name: 'IL6 qPCR Fold-Change',
      title: 'IL6 mRNA Expression (Livak 2^-ΔΔCt)',
      sourceId: primaryTable.id,
      kind: primaryTable.kind === 'grouped' ? 'grouped' : 'column',
      representation: 'points_mean_sd',
      errorBar: 'sd',
      analysisIds: ['an-qpcr-anova'],
      xTitle: 'Condition',
      yTitle: 'Relative Expression (2^-ΔΔCt)',
      journalPreset: 'nature-1col',
      widthMm: 89,
      heightMm: 65,
    }),
  );

  return ws;
}

function createFlowCytoPzfxWorkspace(): SigCurveWorkspace {
  const res = readPzfx(FLOWCYTO_PZFX_HANDOFF_FIXTURE, {
    now: '2026-01-15T12:00:00.000Z',
    workspaceName: 'FlowCyto .pzfx Immunophenotyping Handoff',
  });
  const ws = res.workspace;
  ws.id = 'ws-flowcyto-pzfx';
  ws.description =
    'Lossless .pzfx handoff exported by FlowCyto (Healthy vs. Responder vs. Non-Responder across 5 immune lineages).';

  const table = ws.tables[0];
  if (table) {
    ws.analyses.push({
      id: 'an-flowcyto-2way',
      name: '2-Way Ordinary ANOVA (Type III SS)',
      sourceId: table.id,
      spec: {
        kind: 'two_way_anova',
        method: 'ordinary_type3',
        postHoc: { method: 'tukey', family: 'within_rows', alpha: 0.05 },
        alpha: 0.05,
      },
      enabled: true,
    });
    ws.plots.push(
      createDefaultPlotSpec({
        id: 'plot-flowcyto',
        name: 'Immune Lineage Frequencies',
        title: 'FlowCyto Cohort Immunophenotyping',
        sourceId: table.id,
        kind: 'grouped',
        representation: 'points_mean_sd',
        errorBar: 'sd',
        analysisIds: ['an-flowcyto-2way'],
        xTitle: 'Immune Lineage',
        yTitle: '% of Parent Gate',
        journalPreset: 'nature-1.5col',
        widthMm: 120,
        heightMm: 72,
      }),
    );
  }
  return ws;
}

function createMultiVarPcaWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({
    id: 'ws-multivar-pca',
    name: 'Cytokine Panel PCA & Correlation Matrix',
    description:
      'Multi-variable plasma cytokine panel across Healthy, Inflammatory, and Treated cohorts for SVD PCA biplot and BH-FDR correlation.',
    now: '2026-01-15T12:00:00.000Z',
  });
  const table = createMultiVarPcaTable();
  ws.tables.push(table);

  ws.analyses.push(
    {
      id: 'an-pca',
      name: 'Standardized PCA (SVD)',
      sourceId: table.id,
      spec: {
        kind: 'pca',
        standardize: true,
        maxComponents: 4,
        groupColumnId: table.columns.find((c) => c.kind === 'categorical')?.id,
      },
      enabled: true,
    },
    {
      id: 'an-corr',
      name: 'Pearson Correlation Matrix (BH-FDR)',
      sourceId: table.id,
      spec: {
        kind: 'correlation',
        method: 'pearson',
        fdrAdjust: true,
        alpha: 0.05,
      },
      enabled: true,
    },
  );

  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-pca',
      name: 'PCA Score & Loading Biplot',
      title: 'Cytokine Panel PCA Biplot',
      sourceId: table.id,
      kind: 'pca_biplot',
      analysisIds: ['an-pca'],
      journalPreset: 'nature-1col',
      widthMm: 89,
      heightMm: 72,
    }),
    createDefaultPlotSpec({
      id: 'plot-heatmap',
      name: 'Correlation Heatmap',
      title: 'Cytokine Correlation Matrix',
      sourceId: table.id,
      kind: 'heatmap',
      analysisIds: ['an-corr'],
      journalPreset: 'nature-1col',
      widthMm: 89,
      heightMm: 75,
    }),
  );
  return ws;
}

function polishSuperPlotWorkspace(ws: SigCurveWorkspace): SigCurveWorkspace {
  return {
    ...ws,
    tables: ws.tables.map((t) => {
      if (t.kind !== 'nested') return t;
      return {
        ...t,
        groups: t.groups.map((g) => ({
          ...g,
          name:
            g.name === 'Compound X (1 µM)'
              ? '1 µM Cpd X'
              : g.name === 'Compound X (10 µM)'
                ? '10 µM Cpd X'
                : g.name,
        })),
      };
    }),
    plots: ws.plots.map((p) => {
      if (p.id !== 'plot-superplot' && p.representation !== 'superplot') return p;
      return {
        ...p,
        legend: {
          ...p.legend,
          position: 'custom',
          offsetMm: { x: 17.5, y: 18 },
          frame: true,
        },
      };
    }),
  };
}

// Keep risk-table labels inside the left margin and the HR clear of the last step.
function frameSurvivalExample(ws: SigCurveWorkspace): SigCurveWorkspace {
  return {
    ...ws,
    tables: ws.tables.map((table) => table.kind !== 'survival' ? table : {
      ...table,
      arms: table.arms.map((arm) => ({
        ...arm,
        name: arm.name === 'Vehicle Control' ? 'Vehicle' : arm.name === 'Targeted Therapy' ? 'Therapy' : arm.name,
      })),
    }),
    plots: ws.plots.map((plot) => ({
      ...plot, journalPreset: 'nature-1.5col', widthMm: 120, heightMm: 80,
    })),
  };
}

function mapBuiltinCategory(id: string): StudioFixtureCategory {
  switch (id) {
    case 'dose-response-4pl':
    case 'pharma-michaelis-menten':
    case 'pharma-receptor-binding':
    case 'pharma-pk-clearance':
    case 'pharma-elisa-5pl':
      return 'Pharmacology & Kinetics';
    case 'nested-superplot':
    case 'two-way-rm-missing':
    case 'multivar-pca-corr':
      return 'Cell Biology & Immunology';
    case 'kaplan-meier-survival':
    case 'roc-diagnostic':
    case 'pharma-contingency-or':
    case 'pharma-before-after':
      return 'Clinical & Biostatistics';
    default:
      return 'Multi-Panel & Instruments';
  }
}

export const STUDIO_FIXTURES: readonly StudioFixtureOption[] = [
  ...BUILTIN_FIXTURES.map((f): StudioFixtureOption => {
    const category = mapBuiltinCategory(f.id);
    if (f.id === 'nested-superplot' || f.id === 'showcase-multipanel') {
      return { ...f, category, buildWorkspace: () => polishSuperPlotWorkspace(f.buildWorkspace()) };
    }
    if (f.id === 'kaplan-meier-survival') {
      return { ...f, category, buildWorkspace: () => frameSurvivalExample(f.buildWorkspace()) };
    }
    return { ...f, category };
  }),
  {
    id: 'qpcr-quantstudio',
    name: 'QuantStudio qPCR ΔΔCt (IL6 / GAPDH)',
    category: 'Multi-Panel & Instruments',
    description: 'Thermo Fisher QuantStudio SYBR Green run processed through Livak 2^-ΔΔCt normalization.',
    buildWorkspace: createQuantStudioQpcrWorkspace,
  },
  {
    id: 'flowcyto-pzfx',
    name: 'FlowCyto .pzfx Immunophenotyping Handoff',
    category: 'Multi-Panel & Instruments',
    description: 'Direct .pzfx handoff from FlowCyto with 5 immune lineages across 3 clinical cohorts.',
    buildWorkspace: createFlowCytoPzfxWorkspace,
  },
  {
    id: 'multivar-pca-corr',
    name: 'Multi-Variable Omics PCA & Correlation',
    category: 'Cell Biology & Immunology',
    description: 'Tidy multi-variable biomarker panel driving SVD PCA biplot and BH-FDR correlation heatmap.',
    buildWorkspace: createMultiVarPcaWorkspace,
  },
];

export function buildStudioFixture(id: string): SigCurveWorkspace {
  const found = STUDIO_FIXTURES.find((f) => f.id === id);
  return (found ?? STUDIO_FIXTURES[0]).buildWorkspace();
}
