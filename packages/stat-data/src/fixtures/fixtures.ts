/**
 * Realistic Built-In Biomedical Datasets & Instrument Raw Fixtures for SigCurve.
 *
 * Includes:
 * 1. `dose-response-4pl`: 4PL/5PL IC50 Inhibitor Dose-Response w/ non-destructive outlier exclusion
 * 2. `nested-superplot`: 3-Donor Nested SuperPlot (Lord et al., JCB 2020)
 * 3. `two-way-rm-missing`: 2-Way Repeated Measures w/ Missing Dropout Cells (REML Mixed-Effects)
 * 4. `kaplan-meier-survival`: 2-Arm Oncology Survival Cohort w/ Censoring & Risk Table
 * 5. `roc-diagnostic`: Diagnostic Biomarker ROC Dataset (Healthy vs Disease, 2 markers)
 * 6. `qpcr-quantstudio`: Realistic Thermo Fisher QuantStudio qPCR raw export + ΔΔCt table
 * 7. `flowcyto-pzfx`: Authentic FlowCyto `TableType="TwoWay"` `.pzfx` immunophenotyping handoff
 * 8. `multivar-pca-corr`: Multi-variable Cytokine/Omics matrix for Correlation Heatmap & PCA Biplot
 * 9. Raw instrument fixtures: BioTek Gen5 (w/ OVRFLW), SoftMax Pro, Tecan Magellan
 */

import {
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type ColumnTable,
  type ContingencyTable,
  type GroupedTable,
  type MultipleVariablesTable,
  type NestedTable,
  type SigCurveWorkspace,
  type SurvivalTable,
  type XYTable,
} from '@sigcurve/stat-core/schema';

const FIXTURE_TIMESTAMP = '2026-01-15T12:00:00.000Z';

// ============================================================================
// 1. 4PL / 5PL IC50 Dose-Response Fixture (with 1 Non-Destructive Outlier)
// ============================================================================

export function createDoseResponseFixtureTable(): XYTable {
  // Log10[Drug] (M): -10 to -4.5 across 12 half-log dilutions
  // Drug A: Top=100, Bottom=5, LogIC50=-7.8 (IC50 = 15.8 nM), HillSlope=-1.15
  // Drug B: Top=98, Bottom=12, LogIC50=-6.6 (IC50 = 251 nM), HillSlope=-0.95 (slight asymmetry)
  return {
    id: 'tbl-dose-response',
    name: 'Kinase Inhibitor IC50 Dose-Response',
    kind: 'xy',
    xTitle: 'Log₁₀ [Inhibitor]',
    xUnits: 'M',
    xFormat: 'numbers',
    xValues: [-10, -9.5, -9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5, -4.5],
    yTitle: 'Cell Viability',
    yUnits: '% Control',
    subcolumnFormat: 'replicates',
    subcolumnCount: 3,
    series: [
      {
        id: 'drug-a',
        name: 'Compound A (Potent)',
        subcolumns: [
          [99.4, 98.1, 95.8, 86.2, 64.5, 34.8, 15.6, 8.9, 6.2, 5.4, 5.1, 4.9],
          [101.2, 99.6, 94.1, 88.5, 62.1, 36.4, 14.1, 9.4, 5.8, 5.1, 5.6, 5.2],
          [98.7, 97.4, 96.5, 84.9, 66.8, 92.4, 16.2, 8.2, 6.6, 4.9, 4.8, 5.0],
          // Note: rowIndex 5, subcolumnIndex 2 (92.4 vs ~35.6) is a gross pipetting bubble outlier!
        ],
        subcolumnLabels: ['Rep 1', 'Rep 2', 'Rep 3'],
      },
      {
        id: 'drug-b',
        name: 'Compound B (Reference)',
        subcolumns: [
          [97.8, 97.1, 96.4, 95.2, 92.1, 85.4, 72.6, 49.8, 28.9, 17.4, 13.8, 12.6],
          [99.1, 98.3, 95.9, 94.8, 90.6, 87.1, 70.2, 52.3, 30.4, 18.2, 14.3, 12.1],
          [96.5, 97.6, 97.2, 96.1, 93.4, 84.2, 74.1, 48.1, 27.5, 16.9, 13.2, 12.9],
        ],
        subcolumnLabels: ['Rep 1', 'Rep 2', 'Rep 3'],
      },
    ],
    exclusions: [
      {
        id: 'ex-rout-1',
        cellRef: { columnId: 'drug-a', subcolumnIndex: 2, rowIndex: 5 },
        active: true,
        source: 'rout',
        ruleDetail: 'ROUT (Q = 1.0%, residual = +56.8%, z = 14.2)',
        reason: 'Pipetting air bubble in well F3 confirmed on plate scan',
        timestamp: FIXTURE_TIMESTAMP,
      },
    ],
  };
}

export function createDoseResponseWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({
    id: 'ws-dose-response-4pl',
    name: 'Kinase Inhibitor IC50 Dose–Response (4PL)',
    description: '12-point half-log inhibitor viability assay with 3 technical replicates and 1 non-destructive ROUT exclusion.',
    now: FIXTURE_TIMESTAMP,
  });
  const table = createDoseResponseFixtureTable();
  ws.tables.push(table);
  ws.analyses.push({
    id: 'an-4pl',
    name: '4PL Variable Slope Fit (Profile-Likelihood CIs)',
    sourceId: table.id,
    spec: {
      kind: 'nonlinear_regression',
      equationId: 'log_inhibitor_4pl',
      ciMethod: 'profile_likelihood',
      weighting: 'none',
      robustLoss: 'none',
      alpha: 0.05,
      compareWith: {
        mode: 'shared_parameters',
        sharedParams: ['LogIC50'],
        method: 'extra_ss_f',
      },
    },
    enabled: true,
  });
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-ic50',
      name: 'IC50 Dose-Response Curve',
      title: 'Kinase Inhibitor Viability Assay',
      sourceId: table.id,
      kind: 'xy',
      analysisIds: ['an-4pl'],
      xTitle: 'Log₁₀ [Inhibitor] (M)',
      yTitle: 'Cell Viability (% Control)',
      journalPreset: 'nature-1col',
      widthMm: 89,
      heightMm: 65,
    }),
  );
  return ws;
}

// ============================================================================
// 2. Nested SuperPlot Fixture (Lord et al., JCB 2020 — 3 Biological Donors)
// ============================================================================

export function createNestedSuperPlotTable(): NestedTable {
  return {
    id: 'tbl-nested-superplot',
    name: 'Cell Migration Speed (3 Donors × 10 Cells)',
    kind: 'nested',
    groupFactorName: 'Treatment',
    bioReplicateLabel: 'Donor',
    yTitle: 'Migration Speed',
    yUnits: 'µm/h',
    groups: [
      {
        id: 'grp-vehicle',
        name: 'Vehicle',
        replicates: [
          { id: 'veh-d1', name: 'Donor 1', batchId: 'Donor 1', values: [18.4, 21.2, 19.6, 22.8, 17.5, 20.1, 23.4, 19.0, 21.6, 18.9] },
          { id: 'veh-d2', name: 'Donor 2', batchId: 'Donor 2', values: [24.1, 26.8, 22.5, 25.3, 27.9, 23.8, 25.0, 24.4, 26.2, 23.1] },
          { id: 'veh-d3', name: 'Donor 3', batchId: 'Donor 3', values: [15.8, 17.2, 16.4, 18.9, 14.7, 16.9, 17.8, 15.3, 18.1, 16.2] },
        ],
      },
      {
        id: 'grp-drug-low',
        name: 'Compound X (1 µM)',
        replicates: [
          { id: 'low-d1', name: 'Donor 1', batchId: 'Donor 1', values: [29.2, 31.8, 28.4, 33.1, 30.5, 27.9, 32.4, 31.0, 29.7, 30.8] },
          { id: 'low-d2', name: 'Donor 2', batchId: 'Donor 2', values: [35.4, 38.1, 34.2, 36.9, 39.2, 35.8, 37.3, 36.1, 34.9, 37.6] },
          { id: 'low-d3', name: 'Donor 3', batchId: 'Donor 3', values: [25.6, 27.4, 24.8, 28.9, 26.1, 27.0, 25.2, 28.3, 26.7, 25.9] },
        ],
      },
      {
        id: 'grp-drug-high',
        name: 'Compound X (10 µM)',
        replicates: [
          { id: 'hi-d1', name: 'Donor 1', batchId: 'Donor 1', values: [42.1, 45.6, 41.3, 46.8, 43.9, 44.2, 40.7, 45.1, 43.4, 42.8] },
          { id: 'hi-d2', name: 'Donor 2', batchId: 'Donor 2', values: [48.5, 51.2, 47.4, 52.8, 49.6, 50.1, 46.9, 51.7, 48.8, 49.3] },
          { id: 'hi-d3', name: 'Donor 3', batchId: 'Donor 3', values: [38.2, 40.9, 37.5, 41.6, 39.4, 38.8, 40.1, 37.9, 41.2, 39.0] },
        ],
      },
    ],
    exclusions: [],
  };
}

export function createNestedSuperPlotWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({
    id: 'ws-nested-superplot',
    name: 'Cell Migration SuperPlot (Nested REML)',
    description: '3 biological donors × 10 cells per condition analyzed with Nested 1-way ANOVA (no pseudoreplication).',
    now: FIXTURE_TIMESTAMP,
  });
  const table = createNestedSuperPlotTable();
  ws.tables.push(table);
  ws.analyses.push({
    id: 'an-nested',
    name: 'Nested 1-Way ANOVA (REML)',
    sourceId: table.id,
    spec: {
      kind: 'nested_model',
      method: 'nested_one_way_anova',
      postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    },
    enabled: true,
  });
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-superplot',
      name: 'Cell Migration SuperPlot',
      title: 'Primary Macrophage Migration (3 Donors)',
      sourceId: table.id,
      kind: 'superplot',
      representation: 'superplot',
      analysisIds: ['an-nested'],
      xTitle: 'Treatment',
      yTitle: 'Migration Speed (µm/h)',
      journalPreset: 'cell-1col',
      widthMm: 85,
      heightMm: 65,
    }),
  );
  return ws;
}

// ============================================================================
// 3. 2-Way Repeated Measures w/ Missing Values (REML Mixed-Effects)
// ============================================================================

export function createTwoWayRmMissingTable(): GroupedTable {
  return {
    id: 'tbl-2way-rm-missing',
    name: 'Longitudinal Tumor Volume (Missing Dropouts)',
    kind: 'grouped',
    rowFactorName: 'Timepoint',
    columnFactorName: 'Treatment',
    yTitle: 'Tumor Volume',
    yUnits: 'mm³',
    rowLabels: ['Day 0', 'Day 7', 'Day 14', 'Day 21'],
    subcolumnFormat: 'replicates',
    subcolumnCount: 5,
    repeatedMeasures: {
      rowFactor: true,
      columnFactor: false,
      subjectIds: ['Mouse 1', 'Mouse 2', 'Mouse 3', 'Mouse 4', 'Mouse 5'],
    },
    groups: [
      {
        id: 'arm-vehicle',
        name: 'Vehicle',
        subcolumns: [
          [102, 215, 428, 742],
          [98, 204, 412, 718],
          [110, 238, 465, null], // Subject 3 reached humane endpoint before Day 21
          [95, 196, 398, 695],
          [106, 224, 441, 760],
        ],
        subcolumnLabels: ['M1', 'M2', 'M3', 'M4', 'M5'],
      },
      {
        id: 'arm-treated',
        name: 'Anti-PD1 + Kinase Inh.',
        subcolumns: [
          [104, 142, 168, 184],
          [99, 136, 154, 162],
          [108, 151, null, 191], // Missed Day 14 caliper measurement
          [96, 128, 148, 155],
          [103, 145, 172, 179],
        ],
        subcolumnLabels: ['M6', 'M7', 'M8', 'M9', 'M10'],
      },
    ],
    exclusions: [],
  };
}

export function createTwoWayRmMissingWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({
    id: 'ws-2way-rm-reml',
    name: 'Longitudinal Tumor Volume (REML Mixed-Effects)',
    description: '2-way repeated-measures xenograft cohort with missing observations solved by exact profiled REML.',
    now: FIXTURE_TIMESTAMP,
  });
  const table = createTwoWayRmMissingTable();
  ws.tables.push(table);
  ws.analyses.push({
    id: 'an-reml',
    name: 'REML Mixed-Effects (Satterthwaite df)',
    sourceId: table.id,
    spec: {
      kind: 'reml_mixed',
      design: 'two_way_rm_row',
      dfMethod: 'satterthwaite',
      postHoc: { method: 'sidak', family: 'within_rows', alpha: 0.05 },
      alpha: 0.05,
    },
    enabled: true,
  });
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-rm',
      name: 'Tumor Growth Trajectory',
      title: 'Xenograft Growth (REML Mixed-Effects)',
      sourceId: table.id,
      kind: 'grouped',
      representation: 'points_mean_sd',
      analysisIds: ['an-reml'],
      xTitle: 'Study Day',
      yTitle: 'Tumor Volume (mm³)',
      journalPreset: 'nature-1.5col',
      widthMm: 120,
      heightMm: 75,
    }),
  );
  return ws;
}

// ============================================================================
// 4. Kaplan-Meier Survival Fixture
// ============================================================================

export function createKaplanMeierTable(): SurvivalTable {
  return {
    id: 'tbl-km-survival',
    name: 'Preclinical Survival Cohort (Control vs. Targeted Therapy)',
    kind: 'survival',
    timeTitle: 'Time',
    timeUnits: 'days',
    arms: [
      {
        id: 'arm-control',
        name: 'Vehicle Control',
        times: [14, 19, 23, 26, 28, 31, 34, 37, 40, 42, 45, 48, 51, 55, 58, 62, 66, 72, 78, 84],
        status: [1, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1, 1, 1, 0, 1],
      },
      {
        id: 'arm-therapy',
        name: 'Targeted Therapy',
        times: [24, 32, 39, 44, 50, 56, 61, 67, 72, 76, 81, 86, 90, 94, 98, 104, 110, 115, 120, 120],
        status: [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0],
      },
    ],
    exclusions: [],
  };
}

export function createKaplanMeierWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({
    id: 'ws-km-survival',
    name: 'Kaplan–Meier Overall Survival Study',
    description: '2-arm preclinical survival cohort (n=20/arm) with censoring, Log-rank test, Mantel-Haenszel HR, and aligned number-at-risk table.',
    now: FIXTURE_TIMESTAMP,
  });
  const table = createKaplanMeierTable();
  ws.tables.push(table);
  ws.analyses.push({
    id: 'an-km',
    name: 'Kaplan-Meier + Log-Rank (Mantel-Cox)',
    sourceId: table.id,
    spec: {
      kind: 'survival',
      comparisonTest: 'log_rank',
      ciType: 'log_log',
      alpha: 0.05,
    },
    enabled: true,
  });
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-km',
      name: 'Overall Survival Curve',
      title: 'Overall Survival (Kaplan–Meier)',
      sourceId: table.id,
      kind: 'survival',
      analysisIds: ['an-km'],
      xTitle: 'Time (days)',
      yTitle: 'Survival (%)',
      journalPreset: 'nature-1col',
      widthMm: 89,
      heightMm: 78,
    }),
  );
  return ws;
}

// ============================================================================
// 5. ROC Diagnostic Biomarker Fixture
// ============================================================================

export function createRocDiagnosticTable(): ColumnTable {
  return {
    id: 'tbl-roc-biomarker',
    name: 'Serum Biomarker Diagnostic Cohort (ng/mL)',
    kind: 'column',
    yTitle: 'Serum Concentration',
    yUnits: 'ng/mL',
    columns: [
      {
        id: 'col-healthy',
        name: 'Healthy Control',
        values: [
          1.2, 1.5, 1.8, 2.0, 2.1, 2.3, 2.4, 2.6, 2.7, 2.9,
          3.0, 3.1, 3.3, 3.5, 3.6, 3.8, 4.0, 4.1, 4.4, 4.7,
          5.0, 5.2, 5.6, 6.1, 6.5,
        ],
      },
      {
        id: 'col-case',
        name: 'Early-Stage Disease',
        values: [
          3.4, 4.2, 4.8, 5.3, 5.9, 6.2, 6.8, 7.1, 7.5, 7.9,
          8.3, 8.6, 9.0, 9.4, 9.8, 10.2, 10.7, 11.3, 11.9, 12.5,
          13.1, 13.8, 14.4, 15.2, 16.0,
        ],
      },
    ],
    exclusions: [],
  };
}

export function createRocDiagnosticWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({
    id: 'ws-roc-diagnostic',
    name: 'Serum Biomarker ROC Diagnostic Evaluation',
    description: '25 healthy controls vs. 25 early-stage disease cases evaluated with DeLong AUC and Youden J cutoff.',
    now: FIXTURE_TIMESTAMP,
  });
  const table = createRocDiagnosticTable();
  ws.tables.push(table);
  ws.analyses.push({
    id: 'an-roc',
    name: 'DeLong ROC Analysis',
    sourceId: table.id,
    spec: {
      kind: 'roc',
      controlColumnId: 'col-healthy',
      caseColumnId: 'col-case',
      seMethod: 'delong',
      direction: 'higher_is_positive',
      alpha: 0.05,
    },
    enabled: true,
  });
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-roc',
      name: 'Diagnostic ROC Curve',
      title: 'Serum Biomarker ROC',
      sourceId: table.id,
      kind: 'roc',
      analysisIds: ['an-roc'],
      xTitle: '1 − Specificity',
      yTitle: 'Sensitivity',
      journalPreset: 'nature-1col',
      widthMm: 85,
      heightMm: 75,
    }),
  );
  return ws;
}

// ============================================================================
// 6. QuantStudio qPCR Raw Export Fixture (+ ΔΔCt Ready Data)
// ============================================================================

export const QUANTSTUDIO_QPCR_RAW_FIXTURE = `* Block Type = 96-Well 0.2-mL Block
* Chemistry = SYBR_GREEN
* Experiment Name = LPS_Inflammation_qPCR_Run04
* Instrument Type = QuantStudio 6 Pro System

[Results]
Well\tWell Position\tSample Name\tTarget Name\tTask\tReporter\tCT\tCt Mean\tCt SD
1\tA1\tUntreated\tGAPDH\tUNKNOWN\tSYBR\t18.42\t18.45\t0.06
2\tA2\tUntreated\tGAPDH\tUNKNOWN\tSYBR\t18.51\t18.45\t0.06
3\tA3\tUntreated\tGAPDH\tUNKNOWN\tSYBR\t18.41\t18.45\t0.06
4\tA4\tLPS_6h\tGAPDH\tUNKNOWN\tSYBR\t18.55\t18.52\t0.05
5\tA5\tLPS_6h\tGAPDH\tUNKNOWN\tSYBR\t18.47\t18.52\t0.05
6\tA6\tLPS_6h\tGAPDH\tUNKNOWN\tSYBR\t18.54\t18.52\t0.05
7\tA7\tLPS_Drug\tGAPDH\tUNKNOWN\tSYBR\t18.39\t18.43\t0.05
8\tA8\tLPS_Drug\tGAPDH\tUNKNOWN\tSYBR\t18.49\t18.43\t0.05
9\tA9\tLPS_Drug\tGAPDH\tUNKNOWN\tSYBR\t18.42\t18.43\t0.05
13\tB1\tUntreated\tIL6\tUNKNOWN\tSYBR\t27.85\t27.82\t0.08
14\tB2\tUntreated\tIL6\tUNKNOWN\tSYBR\t27.73\t27.82\t0.08
15\tB3\tUntreated\tIL6\tUNKNOWN\tSYBR\t27.88\t27.82\t0.08
16\tB4\tLPS_6h\tIL6\tUNKNOWN\tSYBR\t23.42\t23.45\t0.07
17\tB5\tLPS_6h\tIL6\tUNKNOWN\tSYBR\t23.53\t23.45\t0.07
18\tB6\tLPS_6h\tIL6\tUNKNOWN\tSYBR\t23.40\t23.45\t0.07
19\tB7\tLPS_Drug\tIL6\tUNKNOWN\tSYBR\t26.15\t26.11\t0.06
20\tB8\tLPS_Drug\tIL6\tUNKNOWN\tSYBR\t26.04\t26.11\t0.06
21\tB9\tLPS_Drug\tIL6\tUNKNOWN\tSYBR\t26.14\t26.11\t0.06
25\tC1\tNTC\tIL6\tNTC\tSYBR\tUndetermined\t\t

[Amplification Data]
Well\tCycle\tTarget Name\tRn\tDelta Rn
1\t1\tGAPDH\t0.102\t0.001
1\t18\tGAPDH\t0.845\t0.742
1\t25\tGAPDH\t3.912\t3.810
16\t1\tIL6\t0.098\t0.002
16\t23\tIL6\t0.912\t0.814
16\t30\tIL6\t4.104\t4.006
`;

// ============================================================================
// 7. Authentic FlowCyto `.pzfx` Handoff Fixture (Exact FlowCyto export.ts format)
// ============================================================================

export const FLOWCYTO_PZFX_HANDOFF_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<GraphPadPrismFile PrismXMLVersion="5.00">
  <Created>
    <OriginalVersion CreatedByProgram="FlowCyto" CreatedByVersion="0.1.0"/>
  </Created>
  <Table ID="Table0" XFormat="none" TableType="TwoWay" EVFormat="AsteriskAfterNumber">
    <Title>FlowCyto Population Summary (pctParent)</Title>
    <RowTitlesColumn Width="140">
      <Subcolumn>
        <d>CD3+ T cells</d>
        <d>CD4+ Helper T</d>
        <d>CD8+ Cytotoxic T</d>
        <d>CD19+ B cells</d>
        <d>CD56+ NK cells</d>
      </Subcolumn>
    </RowTitlesColumn>
      <YColumn Width="90" Decimals="2" Subcolumns="4">
        <Title>Healthy</Title>
        <Subcolumn>
          <d>68.420</d>
          <d>61.250</d>
          <d>32.180</d>
          <d>14.320</d>
          <d>9.840</d>
        </Subcolumn>
        <Subcolumn>
          <d>71.150</d>
          <d>59.840</d>
          <d>34.620</d>
          <d>13.110</d>
          <d>10.420</d>
        </Subcolumn>
        <Subcolumn>
          <d>66.930</d>
          <d>63.410</d>
          <d>30.950</d>
          <d>15.080</d>
          <d>8.950</d>
        </Subcolumn>
        <Subcolumn>
          <d>70.210</d>
          <d>60.120</d>
          <d>33.440</d>
          <d>13.890</d>
          <d>9.610</d>
        </Subcolumn>
      </YColumn>
      <YColumn Width="90" Decimals="2" Subcolumns="4">
        <Title>Responder</Title>
        <Subcolumn>
          <d>74.820</d>
          <d>52.410</d>
          <d>43.290</d>
          <d>11.240</d>
          <d>12.650</d>
        </Subcolumn>
        <Subcolumn>
          <d>76.340</d>
          <d>50.880</d>
          <d>45.120</d>
          <d>10.650</d>
          <d>13.410</d>
        </Subcolumn>
        <Subcolumn>
          <d>73.190</d>
          <d>53.950</d>
          <d>41.860</d>
          <d>12.020</d>
          <d>11.980</d>
        </Subcolumn>
        <Subcolumn>
          <d></d>
          <d></d>
          <d></d>
          <d></d>
          <d></d>
        </Subcolumn>
      </YColumn>
      <YColumn Width="90" Decimals="2" Subcolumns="4">
        <Title>Non-Responder</Title>
        <Subcolumn>
          <d>58.140</d>
          <d>65.320</d>
          <d>26.410</d>
          <d>17.850</d>
          <d>7.420</d>
        </Subcolumn>
        <Subcolumn>
          <d>60.480</d>
          <d>63.890</d>
          <d>28.150</d>
          <d>16.920</d>
          <d>8.110</d>
        </Subcolumn>
        <Subcolumn>
          <d>56.920</d>
          <d>66.740</d>
          <d>25.080</d>
          <d>18.410</d>
          <d>6.890</d>
        </Subcolumn>
        <Subcolumn>
          <d>59.310</d>
          <d>64.550</d>
          <d>27.220</d>
          <d>17.260</d>
          <d>7.750</d>
        </Subcolumn>
      </YColumn>
  </Table>
</GraphPadPrismFile>
`;

// ============================================================================
// 8. Raw Plate-Reader Instrument Fixtures (BioTek Gen5, SoftMax Pro, Tecan)
// ============================================================================

export const BIOTEK_GEN5_RAW_FIXTURE = `Software Version\t3.11.19
Experiment File Path:\tC:\\Gen5\\ELISA_Cytokine_Plate1.xpt
Date\t2026-01-12
Time\t14:22:10

Read 1:450
\t1\t2\t3\t4\t5\t6
A\t0.112\t0.118\t0.485\t0.512\t1.842\tOVRFLW
B\t0.109\t0.115\t0.492\t0.504\t1.895\t1.912
C\t0.114\t0.121\t0.478\t0.498\t1.810\t1.864
D\t0.106\t0.111\t0.501\t0.519\t1.876\t1.901

Read 2:570
\t1\t2\t3\t4\t5\t6
A\t0.041\t0.042\t0.043\t0.044\t0.046\t0.045
B\t0.040\t0.041\t0.042\t0.043\t0.045\t0.044
C\t0.042\t0.042\t0.043\t0.042\t0.045\t0.046
D\t0.041\t0.040\t0.042\t0.043\t0.044\t0.045
`;

export const SOFTMAX_PRO_RAW_FIXTURE = `##BLOCKS= 1
Plate:\tPlate1\t1.3\tPlateFormat\tEndpoint\tAbsorbance\tRaw\tFALSE\t1\t\t\t\t1\t450\t\t1\t8\t12
\tTemperature(¡C)\t1\t2\t3\t4
\t24.8\t0.124\t0.456\t1.234\t2.412
\t\t0.119\t0.448\t1.218\t2.388
\t\t0.128\t0.462\t1.245\t2.425
\t\t0.121\t0.451\t1.229\t2.401
~End
Original Filename: Assay_Run1.sda; Date Last Saved: 1/12/2026
`;

export const TECAN_MAGELLAN_RAW_FIXTURE = `Application: Tecan i-control 2.0.10.0
Device: Infinite 200Pro
Mode: Absorbance
Wavelength: 450 nm

<>\t1\t2\t3\t4
A\t0.105\t0.382\t0.945\t1.784
B\t0.109\t0.391\t0.962\t1.812
C\t0.102\t0.376\t0.931\t1.756
D\t0.107\t0.388\t0.954\t1.798
`;

// ============================================================================
// 9. Multi-Variable Omics Fixture (Correlation Heatmap + PCA Biplot)
// ============================================================================

export function createMultiVarPcaTable(): MultipleVariablesTable {
  return {
    id: 'tbl-multivar-cytokines',
    name: 'Serum Cytokine Signature Panel (pg/mL)',
    kind: 'multiple_variables',
    columns: [
      { id: 'col-sample', name: 'Sample', kind: 'id', values: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10', 'S11', 'S12'] },
      { id: 'col-group', name: 'Cohort', kind: 'categorical', values: ['Control', 'Control', 'Control', 'Control', 'Mild', 'Mild', 'Mild', 'Mild', 'Severe', 'Severe', 'Severe', 'Severe'] },
      { id: 'col-il6', name: 'IL-6', kind: 'numeric', units: 'pg/mL', values: [2.1, 2.8, 1.9, 2.5, 14.2, 16.8, 12.9, 15.5, 48.2, 54.6, 44.8, 51.9] },
      { id: 'col-tnf', name: 'TNF-α', kind: 'numeric', units: 'pg/mL', values: [4.5, 5.1, 4.2, 4.9, 18.6, 20.4, 17.2, 19.1, 42.5, 47.1, 39.8, 45.2] },
      { id: 'col-ifng', name: 'IFN-γ', kind: 'numeric', units: 'pg/mL', values: [3.2, 3.6, 2.9, 3.4, 24.5, 21.8, 26.2, 23.4, 31.4, 35.8, 29.6, 33.2] },
      { id: 'col-il10', name: 'IL-10', kind: 'numeric', units: 'pg/mL', values: [18.4, 17.2, 19.5, 18.0, 12.4, 11.8, 13.1, 12.0, 5.4, 4.8, 6.1, 5.2] },
      { id: 'col-crp', name: 'CRP', kind: 'numeric', units: 'mg/L', values: [0.8, 1.1, 0.7, 0.9, 8.4, 9.6, 7.8, 9.1, 34.2, 38.5, 31.9, 36.4] },
    ],
    exclusions: [],
  };
}

export function createMultiPanelShowcaseWorkspace(): SigCurveWorkspace {
  const ws = createDoseResponseWorkspace();
  ws.id = 'ws-showcase-multipanel';
  ws.name = 'SigCurve Publication Showcase (2-Panel Nature Figure)';
  const nested = createNestedSuperPlotTable();
  ws.tables.push(nested);
  ws.analyses.push({
    id: 'an-nested',
    name: 'Nested 1-Way ANOVA',
    sourceId: nested.id,
    spec: {
      kind: 'nested_model',
      method: 'nested_one_way_anova',
      postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
    },
    enabled: true,
  });
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-superplot',
      name: 'Migration SuperPlot',
      title: 'Macrophage Migration (3 Donors)',
      sourceId: nested.id,
      kind: 'superplot',
      representation: 'superplot',
      analysisIds: ['an-nested'],
      xTitle: 'Treatment',
      yTitle: 'Migration Speed (µm/h)',
      journalPreset: 'nature-1col',
      widthMm: 86,
      heightMm: 65,
    }),
  );
  const layout = createDefaultLayoutSpec({
    id: 'layout-fig1',
    name: 'Figure 1 — Pharmacology & Cell Migration',
    journalPreset: 'nature-2col',
    widthMm: 183,
    heightMm: 76,
  });
  layout.panels.push(
    { id: 'panel-a', plotId: 'plot-ic50', xMm: 4, yMm: 5, widthMm: 86, heightMm: 65 },
    { id: 'panel-b', plotId: 'plot-superplot', xMm: 93, yMm: 5, widthMm: 86, heightMm: 65 },
  );
  ws.layouts.push(layout);
  return ws;
}

// ============================================================================
// 10. Six Pharmacology & Clinical Showcase Workspaces
// ============================================================================

export function createMichaelisMentenTable(): XYTable {
  return {
    id: 'tbl-michaelis-menten',
    name: 'Kinase Substrate Saturation (WT vs. +Inhibitor)',
    kind: 'xy',
    xTitle: '[Substrate]',
    xUnits: 'µM',
    xFormat: 'numbers',
    xValues: [0, 2, 5, 10, 20, 40, 80, 160, 320],
    yTitle: 'Initial Velocity',
    yUnits: 'nmol/min/mg',
    subcolumnFormat: 'replicates',
    subcolumnCount: 3,
    series: [
      {
        id: 'ser-wt',
        name: 'Wild-Type Enzyme',
        subcolumns: [
          [0.0, 14.3, 30.4, 47.6, 68.9, 86.8, 101.6, 109.2, 115.1],
          [0.0, 13.8, 29.5, 48.7, 67.8, 88.1, 100.3, 110.5, 114.2],
          [0.0, 14.2, 30.1, 47.9, 69.1, 87.0, 101.2, 109.5, 114.8],
        ],
        subcolumnLabels: ['Rep 1', 'Rep 2', 'Rep 3'],
      },
      {
        id: 'ser-comp-inh',
        name: '+Competitive Inhibitor (10 µM)',
        subcolumns: [
          [0.0, 4.9, 11.1, 20.9, 35.6, 54.1, 75.6, 91.8, 104.9],
          [0.0, 4.6, 11.6, 20.3, 34.8, 55.2, 74.3, 92.9, 103.8],
          [0.0, 4.8, 11.3, 20.8, 35.4, 54.4, 75.1, 92.2, 104.3],
        ],
        subcolumnLabels: ['Rep 1', 'Rep 2', 'Rep 3'],
      },
    ],
    exclusions: [],
  };
}

export function createMichaelisMentenWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({
    id: 'ws-pharma-michaelis-menten',
    name: 'Michaelis–Menten Enzyme Kinetics (Km / Vmax)',
    description: 'Initial velocity vs. substrate concentration for Wild-Type vs. +Competitive Inhibitor with shared-Km Extra Sum-of-Squares F-test.',
    now: FIXTURE_TIMESTAMP,
  });
  const table = createMichaelisMentenTable();
  ws.tables.push(table);
  ws.analyses.push({
    id: 'an-michaelis-menten',
    name: 'Michaelis–Menten Kinetics Fit',
    sourceId: table.id,
    spec: {
      kind: 'nonlinear_regression',
      equationId: 'michaelis_menten',
      ciMethod: 'profile_likelihood',
      weighting: 'none',
      robustLoss: 'none',
      alpha: 0.05,
      compareWith: {
        mode: 'shared_parameters',
        sharedParams: ['Km'],
        method: 'extra_ss_f',
      },
    },
    enabled: true,
  });
  const plot = createDefaultPlotSpec({
    id: 'plot-michaelis-menten',
    name: 'Michaelis–Menten Saturation Curve',
    title: 'Enzyme Kinetics (Michaelis–Menten)',
    sourceId: table.id,
    kind: 'xy',
    analysisIds: ['an-michaelis-menten'],
    xTitle: '[Substrate] (µM)',
    yTitle: 'Velocity (nmol/min/mg)',
    journalPreset: 'nature-1col',
    widthMm: 89,
    heightMm: 65,
  });
  // The saturation plateau occupies the upper-right corner.
  plot.legend.position = 'bottom_right';
  ws.plots.push(plot);
  return ws;
}

export function createReceptorBindingTable(): XYTable {
  return {
    id: 'tbl-receptor-binding',
    name: 'Radioligand Saturation Binding (WT vs. Y124F)',
    kind: 'xy',
    xTitle: '[³H-Ligand]',
    xUnits: 'nM',
    xFormat: 'numbers',
    xValues: [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64],
    yTitle: 'Specific Binding',
    yUnits: 'fmol/mg',
    subcolumnFormat: 'replicates',
    subcolumnCount: 3,
    series: [
      {
        id: 'ser-rec-wt',
        name: 'Receptor WT',
        subcolumns: [
          [41.5, 74.2, 129.8, 198.4, 278.5, 341.2, 391.4, 416.1, 434.8],
          [40.1, 76.1, 127.4, 202.1, 274.8, 344.9, 387.5, 419.2, 431.6],
          [41.0, 74.8, 128.5, 199.5, 277.2, 342.5, 389.0, 417.0, 433.0],
        ],
        subcolumnLabels: ['Rep 1', 'Rep 2', 'Rep 3'],
      },
      {
        id: 'ser-rec-mut',
        name: 'Mutant Y124F',
        subcolumns: [
          [8.8, 16.5, 32.8, 59.4, 106.2, 166.5, 241.8, 303.9, 355.2],
          [8.3, 17.2, 31.7, 60.8, 103.9, 169.4, 238.4, 307.1, 352.1],
          [8.6, 16.8, 32.3, 59.9, 105.0, 168.1, 240.0, 305.4, 353.8],
        ],
        subcolumnLabels: ['Rep 1', 'Rep 2', 'Rep 3'],
      },
    ],
    exclusions: [],
  };
}

export function createReceptorBindingWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({
    id: 'ws-pharma-receptor-binding',
    name: 'Receptor Saturation Binding (Bmax / Kd)',
    description: 'One-site specific radioligand saturation binding comparing Receptor WT vs. Y124F mutant affinity (Kd) and capacity (Bmax).',
    now: FIXTURE_TIMESTAMP,
  });
  const table = createReceptorBindingTable();
  ws.tables.push(table);
  ws.analyses.push({
    id: 'an-receptor-binding',
    name: 'One-Site Specific Binding Fit (Bmax / Kd)',
    sourceId: table.id,
    spec: {
      kind: 'nonlinear_regression',
      equationId: 'one_site_specific',
      ciMethod: 'profile_likelihood',
      weighting: 'none',
      robustLoss: 'none',
      alpha: 0.05,
      compareWith: {
        mode: 'shared_parameters',
        sharedParams: ['Kd'],
        method: 'extra_ss_f',
      },
    },
    enabled: true,
  });
  const plot = createDefaultPlotSpec({
    id: 'plot-receptor-binding',
    name: 'Saturation Binding Curve',
    title: 'Radioligand Saturation Binding',
    sourceId: table.id,
    kind: 'xy',
    analysisIds: ['an-receptor-binding'],
    xTitle: '[Ligand] (nM)',
    yTitle: 'Specific Binding (fmol/mg)',
    journalPreset: 'nature-1col',
    widthMm: 89,
    heightMm: 65,
  });
  // The saturation plateau occupies the upper-right corner.
  plot.legend.position = 'bottom_right';
  ws.plots.push(plot);
  return ws;
}

export function createPkClearanceTable(): XYTable {
  return {
    id: 'tbl-pk-clearance',
    name: 'IV Bolus Plasma PK Time-Course (5 mg/kg)',
    kind: 'xy',
    xTitle: 'Time',
    xUnits: 'h',
    xFormat: 'numbers',
    xValues: [0, 0.5, 1, 2, 4, 6, 8, 12, 18, 24],
    yTitle: 'Plasma Concentration',
    yUnits: 'ng/mL',
    subcolumnFormat: 'replicates',
    subcolumnCount: 3,
    series: [
      {
        id: 'ser-pk-lead',
        name: 'Lead Compound (t½ ≈ 4.0 h)',
        subcolumns: [
          [1262, 1141, 1061, 882, 641, 449, 330, 174, 73.5, 36.8],
          [1238, 1155, 1046, 896, 628, 458, 321, 169, 71.2, 37.9],
          [1250, 1148, 1054, 889, 634, 453, 326, 172, 72.4, 37.1],
        ],
        subcolumnLabels: ['Animal 1', 'Animal 2', 'Animal 3'],
      },
      {
        id: 'ser-pk-parent',
        name: 'Parent Analog (t½ ≈ 1.3 h)',
        subcolumns: [
          [1192, 892, 694, 398, 146.5, 59.2, 28.8, 16.9, 15.3, 14.8],
          [1168, 908, 680, 408, 141.8, 56.9, 29.8, 16.3, 14.9, 15.2],
          [1180, 900, 687, 403, 144.1, 58.0, 29.3, 16.6, 15.1, 15.0],
        ],
        subcolumnLabels: ['Animal 1', 'Animal 2', 'Animal 3'],
      },
    ],
    exclusions: [],
  };
}

export function createPkClearanceWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({
    id: 'ws-pharma-pk-clearance',
    name: 'IV Bolus PK Clearance (One-Phase Decay t½)',
    description: 'Preclinical IV bolus plasma clearance time-course solved with one-phase exponential decay yielding C0, rate constant K, and terminal half-life t½.',
    now: FIXTURE_TIMESTAMP,
  });
  const table = createPkClearanceTable();
  ws.tables.push(table);
  ws.analyses.push({
    id: 'an-pk-decay',
    name: 'One-Phase Exponential Decay Fit (t½ & C0)',
    sourceId: table.id,
    spec: {
      kind: 'nonlinear_regression',
      equationId: 'one_phase_decay',
      ciMethod: 'profile_likelihood',
      weighting: 'none',
      robustLoss: 'none',
      alpha: 0.05,
    },
    enabled: true,
  });
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-pk-clearance',
      name: 'Plasma PK Clearance Curve',
      title: 'IV Bolus Plasma Clearance',
      sourceId: table.id,
      kind: 'xy',
      analysisIds: ['an-pk-decay'],
      xTitle: 'Time (h)',
      yTitle: 'Plasma Conc (ng/mL)',
      journalPreset: 'nature-1col',
      widthMm: 89,
      heightMm: 65,
    }),
  );
  return ws;
}

export function createElisa5plTable(): XYTable {
  return {
    id: 'tbl-elisa-5pl',
    name: 'Human IL-6 Cytokine ELISA Standard Curve (5PL)',
    kind: 'xy',
    xTitle: 'Log₁₀ [IL-6]',
    xUnits: 'pg/mL',
    xFormat: 'numbers',
    xValues: [0.0, 0.4, 0.8, 1.2, 1.6, 2.0, 2.4, 2.8, 3.2, 3.6],
    yTitle: 'OD 450 nm',
    yUnits: 'AU',
    subcolumnFormat: 'replicates',
    subcolumnCount: 3,
    series: [
      {
        id: 'ser-il6-std',
        name: 'IL-6 Standard',
        subcolumns: [
          [0.138, 0.201, 0.333, 0.554, 0.962, 1.524, 2.164, 2.551, 2.762, 2.809],
          [0.134, 0.207, 0.325, 0.564, 0.946, 1.546, 2.136, 2.573, 2.738, 2.825],
          [0.136, 0.204, 0.329, 0.559, 0.954, 1.535, 2.150, 2.562, 2.750, 2.817],
        ],
        subcolumnLabels: ['Well 1', 'Well 2', 'Well 3'],
      },
    ],
    exclusions: [],
  };
}

export function createElisa5plWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({
    id: 'ws-pharma-elisa-5pl',
    name: 'Cytokine ELISA Standard Curve (Asymmetric 5PL)',
    description: '10-point human IL-6 ELISA absorbance standard curve fitted with asymmetric 5PL — ready for 1-click unknowns interpolation.',
    now: FIXTURE_TIMESTAMP,
  });
  const table = createElisa5plTable();
  ws.tables.push(table);
  ws.analyses.push({
    id: 'an-elisa-5pl',
    name: 'Asymmetric 5PL Standard Curve Fit',
    sourceId: table.id,
    spec: {
      kind: 'nonlinear_regression',
      equationId: 'asymmetric_5pl',
      ciMethod: 'profile_likelihood',
      weighting: 'none',
      robustLoss: 'none',
      alpha: 0.05,
    },
    enabled: true,
  });
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-elisa-5pl',
      name: 'IL-6 ELISA 5PL Standard Curve',
      title: 'Human IL-6 ELISA Standard Curve (5PL)',
      sourceId: table.id,
      kind: 'xy',
      analysisIds: ['an-elisa-5pl'],
      xTitle: 'Log₁₀ [IL-6] (pg/mL)',
      yTitle: 'OD 450 nm',
      journalPreset: 'nature-1col',
      widthMm: 89,
      heightMm: 65,
    }),
  );
  return ws;
}

export function createClinicalContingencyTable(): ContingencyTable {
  return {
    id: 'tbl-clinical-contingency',
    name: 'Phase II Clinical Response Rate (2×2 Contingency)',
    kind: 'contingency',
    rowFactorName: 'Clinical Outcome',
    columnFactorName: 'Treatment Arm',
    rowLabels: ['Responder', 'Non-Responder'],
    columns: [
      { id: 'col-drug-a', name: 'Drug A', counts: [38, 12] },
      { id: 'col-placebo', name: 'Placebo', counts: [16, 34] },
    ],
    exclusions: [],
  };
}

export function createClinicalContingencyWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({
    id: 'ws-pharma-contingency-or',
    name: 'Clinical Trial Responder Contingency (Fisher Exact & OR)',
    description: '2×2 randomized responder vs. non-responder cohort (Drug A vs. Placebo) evaluated with two-sided Fisher exact test and Baptista–Pike odds ratio 95% CI.',
    now: FIXTURE_TIMESTAMP,
  });
  const table = createClinicalContingencyTable();
  ws.tables.push(table);
  ws.analyses.push({
    id: 'an-contingency-fisher',
    name: "Fisher's Exact Test & Baptista–Pike OR",
    sourceId: table.id,
    spec: {
      kind: 'contingency',
      method: 'fisher_exact',
      ciMethod: 'baptista_pike',
      alpha: 0.05,
    },
    enabled: true,
  });
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-clinical-contingency',
      name: 'Clinical Response Counts',
      title: 'Phase II Response by Treatment Arm',
      sourceId: table.id,
      kind: 'contingency',
      analysisIds: ['an-contingency-fisher'],
      xTitle: table.rowFactorName,
      yTitle: 'Patients (n)',
      journalPreset: 'nature-1col',
      widthMm: 89,
      heightMm: 65,
    }),
  );
  return ws;
}

export function createBeforeAfterTable(): ColumnTable {
  return {
    id: 'tbl-before-after',
    name: 'Matched Patient Biomarker Response (Baseline vs. Week 12)',
    kind: 'column',
    yTitle: 'Serum hs-CRP',
    yUnits: 'mg/L',
    matchedRows: true,
    rowTitles: ['P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08', 'P09', 'P10', 'P11', 'P12'],
    columns: [
      {
        id: 'col-baseline',
        name: 'Baseline',
        values: [14.2, 18.6, 11.8, 22.4, 16.5, 19.8, 13.4, 25.2, 17.6, 15.1, 21.0, 16.8],
      },
      {
        id: 'col-week12',
        name: 'Week 12',
        values: [8.4, 10.2, 7.1, 13.1, 9.2, 11.8, 7.9, 14.6, 10.4, 8.8, 12.1, 9.5],
      },
    ],
    exclusions: [],
  };
}

export function createBeforeAfterWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({
    id: 'ws-pharma-before-after',
    name: 'Paired Before–After Biomarker (Ratio Paired t-Test)',
    description: 'Matched 12-patient Baseline vs. Week 12 serum biomarker cohort visualized as a Before–After trajectory plot with Ratio Paired t-test.',
    now: FIXTURE_TIMESTAMP,
  });
  const table = createBeforeAfterTable();
  ws.tables.push(table);
  ws.analyses.push({
    id: 'an-ratio-paired-t',
    name: 'Ratio Paired t-Test (Baseline vs. Week 12)',
    sourceId: table.id,
    spec: {
      kind: 'two_sample_test',
      method: 'ratio_paired_t',
      groupAId: 'col-baseline',
      groupBId: 'col-week12',
      alpha: 0.05,
      tail: 'two_sided',
    },
    enabled: true,
  });
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-before-after',
      name: 'Paired Biomarker Trajectory',
      title: 'Matched Patient hs-CRP Reduction',
      sourceId: table.id,
      kind: 'column',
      representation: 'before_after',
      analysisIds: ['an-ratio-paired-t'],
      xTitle: 'Visit',
      yTitle: 'Serum hs-CRP (mg/L)',
      journalPreset: 'nature-1col',
      widthMm: 89,
      heightMm: 65,
    }),
  );
  return ws;
}

export interface FixtureDescriptor {
  id: string;
  name: string;
  category: string;
  description: string;
  buildWorkspace: () => SigCurveWorkspace;
}

export const BUILTIN_FIXTURES: readonly FixtureDescriptor[] = [
  {
    id: 'dose-response-4pl',
    name: 'Kinase Inhibitor IC50 (4PL + ROUT Outlier)',
    category: 'Pharmacology & Kinetics',
    description: '12-point half-log dose-response curve for two inhibitors with 1 non-destructive outlier exclusion.',
    buildWorkspace: createDoseResponseWorkspace,
  },
  {
    id: 'pharma-michaelis-menten',
    name: 'Michaelis–Menten Enzyme Kinetics (Km / Vmax)',
    category: 'Pharmacology & Kinetics',
    description: 'WT vs. +Competitive Inhibitor substrate saturation kinetics with Extra-SS F-test comparison.',
    buildWorkspace: createMichaelisMentenWorkspace,
  },
  {
    id: 'pharma-receptor-binding',
    name: 'Receptor Saturation Binding (Bmax / Kd)',
    category: 'Pharmacology & Kinetics',
    description: 'One-site specific radioligand binding comparing Receptor WT vs. Mutant Y124F affinity.',
    buildWorkspace: createReceptorBindingWorkspace,
  },
  {
    id: 'pharma-pk-clearance',
    name: 'IV Bolus PK Clearance (One-Phase Decay t½)',
    category: 'Pharmacology & Kinetics',
    description: 'Plasma concentration time-course fitted with one-phase decay yielding C0 and half-life t½.',
    buildWorkspace: createPkClearanceWorkspace,
  },
  {
    id: 'pharma-elisa-5pl',
    name: 'Cytokine ELISA Standard Curve (Asymmetric 5PL)',
    category: 'Pharmacology & Kinetics',
    description: 'Human IL-6 ELISA 5PL standard curve ready for 1-click unknowns concentration interpolation.',
    buildWorkspace: createElisa5plWorkspace,
  },
  {
    id: 'nested-superplot',
    name: 'Cell Migration SuperPlot (3 Donors × 10 Cells)',
    category: 'Cell Biology & Immunology',
    description: 'Hierarchical biological replicates preventing pseudoreplication (Lord et al., JCB 2020).',
    buildWorkspace: createNestedSuperPlotWorkspace,
  },
  {
    id: 'two-way-rm-missing',
    name: 'Longitudinal Tumor Volume (2-Way RM w/ Missing Values)',
    category: 'Cell Biology & Immunology',
    description: 'Repeated-measures xenograft growth dataset with realistic dropout missing values for REML.',
    buildWorkspace: createTwoWayRmMissingWorkspace,
  },
  {
    id: 'kaplan-meier-survival',
    name: 'Kaplan–Meier Survival Cohort (Control vs. Therapy)',
    category: 'Clinical & Biostatistics',
    description: '2-arm oncology survival dataset with right-censoring, Log-rank test, HR, and number-at-risk table.',
    buildWorkspace: createKaplanMeierWorkspace,
  },
  {
    id: 'roc-diagnostic',
    name: 'Serum Biomarker ROC Diagnostic Curve',
    category: 'Clinical & Biostatistics',
    description: 'Healthy control vs. early-stage disease cohort for DeLong AUC and Youden J cutoff evaluation.',
    buildWorkspace: createRocDiagnosticWorkspace,
  },
  {
    id: 'pharma-contingency-or',
    name: 'Clinical Trial Responder Contingency (Fisher Exact & OR)',
    category: 'Clinical & Biostatistics',
    description: '2×2 responder vs. non-responder clinical cohort with Fisher exact test & Baptista–Pike OR CI.',
    buildWorkspace: createClinicalContingencyWorkspace,
  },
  {
    id: 'pharma-before-after',
    name: 'Paired Before–After Biomarker (Ratio Paired t-Test)',
    category: 'Clinical & Biostatistics',
    description: '12 matched patients (Baseline vs. Week 12) visualized as a Before–After trajectory plot.',
    buildWorkspace: createBeforeAfterWorkspace,
  },
  {
    id: 'showcase-multipanel',
    name: 'Nature 2-Column Multi-Panel Figure (a, b)',
    category: 'Multi-Panel & Instruments',
    description: 'Combined 4PL IC50 + Nested SuperPlot on a 183 mm Nature double-column artboard.',
    buildWorkspace: createMultiPanelShowcaseWorkspace,
  },
];

export function listFixtures(): Array<Omit<FixtureDescriptor, 'buildWorkspace'>> {
  return BUILTIN_FIXTURES.map(({ buildWorkspace: _omit, ...rest }) => rest);
}

export function getFixtureWorkspace(id: string): SigCurveWorkspace | undefined {
  const found = BUILTIN_FIXTURES.find((f) => f.id === id);
  return found ? found.buildWorkspace() : undefined;
}
