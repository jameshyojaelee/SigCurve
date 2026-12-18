import { describe, expect, it } from 'vitest';
import {
  applyAllSafeIntegrityFixes,
  auditStudyIntegrity,
  autoAnalyzeTable,
  buildPlotScene,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateWorkspace,
  invOnePlusPow10PowS,
  parseNaturalLanguageIntent,
  proposeFigureCritique,
  type ColumnTable,
  type ContingencyTable,
  type GroupedTable,
  type MultipleVariablesTable,
  type NestedTable,
  type PartsOfWholeTable,
  type SceneDocument,
  type SigCurveWorkspace,
  type SurvivalTable,
  type XYTable,
} from '../src/index.js';

const NOW = '2026-03-01T12:00:00.000Z';

function makeWs(table: SigCurveWorkspace['tables'][number], name = 'Test Study'): SigCurveWorkspace {
  const ws = createEmptyWorkspace({ id: 'ws-test', name, now: NOW });
  ws.tables.push(table);
  return ws;
}

// ============================================================================
// 1. Auto-Analyze Engine across ALL 8 Table Archetypes
// ============================================================================

describe('autoAnalyzeTable — all 8 table archetypes', () => {
  it('1. Nested table (3 groups): selects Nested 1-Way ANOVA + Tukey + SuperPlot and applies atomically', () => {
    const nested: NestedTable = {
      id: 'tbl-nested',
      name: 'Cell Migration (3 Donors)',
      kind: 'nested',
      groupFactorName: 'Treatment',
      yTitle: 'Migration Speed',
      yUnits: 'µm/h',
      groups: [
        {
          id: 'veh',
          name: 'Vehicle',
          replicates: [
            { id: 'v1', name: 'Donor 1', batchId: 'D1', values: [18, 20, 19, 21, 18.5] },
            { id: 'v2', name: 'Donor 2', batchId: 'D2', values: [23, 25, 24, 26, 23.5] },
            { id: 'v3', name: 'Donor 3', batchId: 'D3', values: [15, 17, 16, 18, 16.5] },
          ],
        },
        {
          id: 'low',
          name: 'Drug 1 µM',
          replicates: [
            { id: 'l1', name: 'Donor 1', batchId: 'D1', values: [29, 31, 30, 32, 29.5] },
            { id: 'l2', name: 'Donor 2', batchId: 'D2', values: [35, 37, 36, 38, 35.5] },
            { id: 'l3', name: 'Donor 3', batchId: 'D3', values: [25, 27, 26, 28, 26.5] },
          ],
        },
        {
          id: 'high',
          name: 'Drug 10 µM',
          replicates: [
            { id: 'h1', name: 'Donor 1', batchId: 'D1', values: [43, 45, 44, 46, 43.5] },
            { id: 'h2', name: 'Donor 2', batchId: 'D2', values: [49, 51, 50, 52, 49.5] },
            { id: 'h3', name: 'Donor 3', batchId: 'D3', values: [39, 41, 40, 42, 40.5] },
          ],
        },
      ],
      exclusions: [],
    };
    const ws = makeWs(nested);
    const res = autoAnalyzeTable(ws, nested.id, { now: NOW });

    expect(res.chosenSpec.kind).toBe('nested_model');
    if (res.chosenSpec.kind === 'nested_model') {
      expect(res.chosenSpec.method).toBe('nested_one_way_anova');
      expect(res.chosenSpec.postHoc?.method).toBe('tukey');
    }
    expect(res.optimalPlotSpec.kind).toBe('superplot');
    expect(res.optimalPlotSpec.representation).toBe('superplot');
    expect(res.evaluatedResult.kind).toBe('nested_model');
    expect(res.rationale.length).toBeGreaterThan(0);
    expect(res.rejectedAlternatives.length).toBeGreaterThan(0);
    expect(res.methodsParagraph).toContain('pseudoreplication');
    expect(res.headlineSummary).toContain('ICC');

    // Atomic immutable application + idempotency
    const applied = res.applyToWorkspace(ws);
    expect(ws.analyses.length).toBe(0); // original untouched
    expect(applied.analyses.length).toBe(1);
    expect(applied.plots.length).toBe(1);
    expect(applied.computedSnapshot?.results[res.analysisNode.id]?.kind).toBe('nested_model');
    expect(applied.provenance.some((p) => p.action === 'auto_analyze')).toBe(true);

    // Calling applyToWorkspace a second time upserts cleanly without duplicating
    const applied2 = res.applyToWorkspace(applied);
    expect(applied2.analyses.length).toBe(1);
    expect(applied2.plots.length).toBe(1);
  });

  it('2. Grouped 2-Way RM table with missing cells: selects REML Mixed-Effects (Satterthwaite)', () => {
    const grouped: GroupedTable = {
      id: 'tbl-rm-missing',
      name: 'Tumor Volume (Missing Dropout)',
      kind: 'grouped',
      rowFactorName: 'Time',
      columnFactorName: 'Treatment',
      yTitle: 'Volume',
      yUnits: 'mm³',
      rowLabels: ['Day 0', 'Day 7', 'Day 14'],
      subcolumnFormat: 'replicates',
      subcolumnCount: 4,
      repeatedMeasures: { rowFactor: true, columnFactor: false },
      groups: [
        {
          id: 'ctrl',
          name: 'Vehicle',
          subcolumns: [
            [100, 220, 440],
            [105, 230, 460],
            [98, 210, null], // Dropout at Day 14!
            [102, 225, 450],
          ],
        },
        {
          id: 'tx',
          name: 'Drug A',
          subcolumns: [
            [101, 140, 175],
            [99, 135, 168],
            [104, 148, 182],
            [97, 132, 160],
          ],
        },
      ],
      exclusions: [],
    };
    const res = autoAnalyzeTable(makeWs(grouped), grouped.id, { now: NOW });

    expect(res.chosenSpec.kind).toBe('reml_mixed');
    if (res.chosenSpec.kind === 'reml_mixed') {
      expect(res.chosenSpec.design).toBe('two_way_rm_row');
      expect(res.chosenSpec.dfMethod).toBe('satterthwaite');
    }
    expect(res.evaluatedResult.kind).toBe('reml_mixed');
    expect(res.inspection.hasMissingCells).toBe(true);
    expect(res.rejectedAlternatives.some((r) => /RM ANOVA/i.test(r.method))).toBe(true);
    expect(res.optimalPlotSpec.kind).toBe('grouped');
    expect(res.optimalPlotSpec.representation).toBe('points_mean_sd');
  });

  it('3a. Column table (2 groups): selects Student t, Welch t, and Mann-Whitney based on Shapiro-Wilk & Brown-Forsythe', () => {
    // Normal + equal variance -> Student's t
    const equalNormal: ColumnTable = {
      id: 'tbl-2g-student',
      name: 'Equal Variance Gaussian',
      kind: 'column',
      columns: [
        { id: 'a', name: 'Ctrl', values: [10.1, 10.4, 9.8, 10.2, 9.9, 10.5, 9.7, 10.0] },
        { id: 'b', name: 'Drug', values: [14.1, 14.4, 13.8, 14.2, 13.9, 14.5, 13.7, 14.0] },
      ],
      exclusions: [],
    };
    const rStudent = autoAnalyzeTable(makeWs(equalNormal), equalNormal.id, { now: NOW });
    expect(rStudent.chosenSpec.kind).toBe('two_sample_test');
    if (rStudent.chosenSpec.kind === 'two_sample_test') {
      expect(rStudent.chosenSpec.method).toBe('student_t');
    }

    // Normal + strongly unequal variance -> Welch's t
    const unequalNormal: ColumnTable = {
      id: 'tbl-2g-welch',
      name: 'Unequal Variance Gaussian',
      kind: 'column',
      columns: [
        { id: 'a', name: 'Ctrl', values: [10.0, 10.2, 9.9, 10.1, 10.3, 9.8, 10.0, 10.1] },
        { id: 'b', name: 'Drug', values: [12, 18, 25, 14, 30, 19, 22, 16] },
      ],
      exclusions: [],
    };
    const rWelch = autoAnalyzeTable(makeWs(unequalNormal), unequalNormal.id, { now: NOW });
    expect(rWelch.chosenSpec.kind).toBe('two_sample_test');
    if (rWelch.chosenSpec.kind === 'two_sample_test') {
      expect(rWelch.chosenSpec.method).toBe('welch_t');
    }

    // Strongly skewed non-normal -> Mann-Whitney U + Median/IQR plot
    const skewed: ColumnTable = {
      id: 'tbl-2g-mw',
      name: 'Skewed Cytokine Expression',
      kind: 'column',
      columns: [
        { id: 'a', name: 'Ctrl', values: [1.0, 1.1, 1.2, 1.0, 1.1, 1.3, 1.0, 1.2, 48.0, 95.0] },
        { id: 'b', name: 'Drug', values: [3.1, 3.3, 3.2, 3.5, 3.4, 3.0, 3.6, 3.2, 3.1, 3.5] },
      ],
      exclusions: [],
    };
    const rMw = autoAnalyzeTable(makeWs(skewed), skewed.id, { now: NOW });
    expect(rMw.chosenSpec.kind).toBe('two_sample_test');
    if (rMw.chosenSpec.kind === 'two_sample_test') {
      expect(rMw.chosenSpec.method).toBe('mann_whitney');
    }
    expect(rMw.optimalPlotSpec.representation).toBe('points_median_iqr');
    expect(rMw.optimalPlotSpec.errorBar).toBe('iqr');
  });

  it('3b. Column table (3+ groups): selects Ordinary ANOVA+Tukey, Welch ANOVA+Games-Howell, Kruskal-Wallis+Dunn, and DeLong ROC', () => {
    // 3 normal equal-variance groups -> Ordinary ANOVA + Tukey
    const aovTbl: ColumnTable = {
      id: 'tbl-3g-ord',
      name: '3-Group Dose Levels',
      kind: 'column',
      columns: [
        { id: 'g1', name: 'Vehicle', values: [10.0, 10.5, 9.8, 10.2, 10.1, 9.9] },
        { id: 'g2', name: 'Low', values: [15.0, 15.6, 14.7, 15.3, 15.1, 14.9] },
        { id: 'g3', name: 'High', values: [22.0, 22.4, 21.8, 22.3, 22.1, 21.9] },
      ],
      exclusions: [],
    };
    const rOrd = autoAnalyzeTable(makeWs(aovTbl), aovTbl.id, { now: NOW });
    expect(rOrd.chosenSpec.kind).toBe('one_way_anova');
    if (rOrd.chosenSpec.kind === 'one_way_anova') {
      expect(rOrd.chosenSpec.method).toBe('ordinary');
      expect(rOrd.chosenSpec.postHoc?.method).toBe('tukey');
    }

    // 3 normal heteroscedastic groups -> Welch ANOVA + Games-Howell
    const welchTbl: ColumnTable = {
      id: 'tbl-3g-welch',
      name: '3-Group Heteroscedastic',
      kind: 'column',
      columns: [
        { id: 'g1', name: 'Ctrl', values: [10.0, 10.1, 9.9, 10.0, 10.2, 9.8, 10.0, 10.1] },
        { id: 'g2', name: 'Mid', values: [14, 16, 15, 17, 13, 15, 16, 14] },
        { id: 'g3', name: 'High', values: [18, 34, 25, 42, 19, 38, 28, 31] },
      ],
      exclusions: [],
    };
    const rWelchAov = autoAnalyzeTable(makeWs(welchTbl), welchTbl.id, { now: NOW });
    expect(rWelchAov.chosenSpec.kind).toBe('one_way_anova');
    if (rWelchAov.chosenSpec.kind === 'one_way_anova') {
      expect(rWelchAov.chosenSpec.method).toBe('welch');
      expect(rWelchAov.chosenSpec.postHoc?.method).toBe('games_howell');
    }

    // 3 non-normal groups -> Kruskal-Wallis + Dunn
    const kwTbl: ColumnTable = {
      id: 'tbl-3g-kw',
      name: '3-Group Non-Normal',
      kind: 'column',
      columns: [
        { id: 'g1', name: 'A', values: [1, 1.1, 1.2, 1.0, 1.1, 1.0, 1.2, 55, 110] },
        { id: 'g2', name: 'B', values: [5, 5.2, 5.1, 5.3, 5.0, 5.4, 5.1, 5.2, 5.3] },
        { id: 'g3', name: 'C', values: [12, 12.1, 11.9, 12.2, 12.0, 12.3, 11.8, 12.1, 12.0] },
      ],
      exclusions: [],
    };
    const rKw = autoAnalyzeTable(makeWs(kwTbl), kwTbl.id, { now: NOW });
    expect(rKw.chosenSpec.kind).toBe('one_way_anova');
    if (rKw.chosenSpec.kind === 'one_way_anova') {
      expect(rKw.chosenSpec.method).toBe('kruskal_wallis');
      expect(rKw.chosenSpec.postHoc?.method).toBe('dunn');
    }

    // Diagnostic Biomarker ROC table -> DeLong ROC
    const rocTbl: ColumnTable = {
      id: 'tbl-roc',
      name: 'Diagnostic Biomarker ROC Assay',
      kind: 'column',
      columns: [
        { id: 'healthy', name: 'Healthy', values: [0.8, 1.1, 1.4, 1.2, 0.9, 1.6, 1.3, 1.0, 1.5, 1.2] },
        { id: 'disease', name: 'Disease', values: [3.2, 4.1, 2.8, 3.9, 4.5, 3.6, 5.0, 2.9, 4.2, 3.7] },
      ],
      exclusions: [],
    };
    const rRoc = autoAnalyzeTable(makeWs(rocTbl), rocTbl.id, { now: NOW });
    expect(rRoc.chosenSpec.kind).toBe('roc');
    expect(rRoc.evaluatedResult.kind).toBe('roc');
    expect(rRoc.optimalPlotSpec.kind).toBe('roc');
    if (rRoc.evaluatedResult.kind === 'roc') {
      expect(rRoc.evaluatedResult.curves[0]!.auc).toBeGreaterThan(0.95);
    }
  });

  it('4. XY table: selects 4PL for symmetric inhibitor dose-response and 5PL when AICc strongly favors asymmetry', () => {
    const xVals = [-10, -9.5, -9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5, -4.5];
    // Symmetric 4PL curve: Bottom=5, Top=100, LogIC50=-7.5, HillSlope=-1.1
    const ySym = xVals.map((x) => 5 + 95 / (1 + Math.pow(10, (-7.5 - x) * -1.1)));
    const xy4pl: XYTable = {
      id: 'tbl-xy-4pl',
      name: 'Kinase Inhibitor IC50 Assay',
      kind: 'xy',
      xTitle: 'Log10 [Inhibitor]',
      xUnits: 'M',
      xFormat: 'numbers',
      xValues: xVals,
      yTitle: 'Viability',
      yUnits: '%',
      subcolumnFormat: 'replicates',
      subcolumnCount: 2,
      series: [
        {
          id: 'drug-a',
          name: 'Compound A',
          subcolumns: [
            ySym.map((v, i) => Number((v + (i % 2 === 0 ? 0.6 : -0.6)).toFixed(2))),
            ySym.map((v, i) => Number((v + (i % 2 === 0 ? -0.5 : 0.5)).toFixed(2))),
          ],
        },
      ],
      exclusions: [],
    };
    const r4 = autoAnalyzeTable(makeWs(xy4pl), xy4pl.id, { now: NOW });
    expect(r4.chosenSpec.kind).toBe('nonlinear_regression');
    if (r4.chosenSpec.kind === 'nonlinear_regression') {
      expect(r4.chosenSpec.equationId).toBe('log_inhibitor_4pl');
      expect(r4.chosenSpec.ciMethod).toBe('profile_likelihood');
    }
    expect(r4.rejectedAlternatives.some((a) => /5PL/i.test(a.method))).toBe(true);

    // Strongly asymmetric 5PL agonist curve (S = 0.22): AICc should prefer asymmetric_5pl over 4PL
    const xAsym = [-11, -10.5, -10, -9.5, -9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5, -4.5, -4];
    const sVal = 0.22;
    const hill = 2.6;
    const logEC50 = -7.2;
    const logXb = logEC50 + Math.log10(Math.expm1(Math.LN2 / sVal)) / hill;
    const yAsym = xAsym.map((x) => 5 + 95 * invOnePlusPow10PowS((logXb - x) * hill, sVal));

    const xy5pl: XYTable = {
      id: 'tbl-xy-5pl',
      name: 'Asymmetric GPCR Agonist Dose-Response',
      kind: 'xy',
      xTitle: 'Log10 [Agonist]',
      xUnits: 'M',
      xFormat: 'numbers',
      xValues: xAsym,
      yTitle: 'Response',
      yUnits: '%',
      subcolumnFormat: 'replicates',
      subcolumnCount: 2,
      series: [
        {
          id: 'ag-1',
          name: 'Agonist X',
          subcolumns: [
            yAsym.map((v, i) => Number((v + (i % 2 === 0 ? 0.15 : -0.15)).toFixed(3))),
            yAsym.map((v, i) => Number((v + (i % 2 === 0 ? -0.15 : 0.15)).toFixed(3))),
          ],
        },
      ],
      exclusions: [],
    };
    const r5 = autoAnalyzeTable(makeWs(xy5pl), xy5pl.id, { now: NOW });
    expect(r5.chosenSpec.kind).toBe('nonlinear_regression');
    if (r5.chosenSpec.kind === 'nonlinear_regression') {
      expect(r5.chosenSpec.equationId).toBe('asymmetric_5pl');
      expect(r5.chosenSpec.compareWith?.method).toBe('aicc');
    }
  });

  it('5. Survival table: selects Kaplan-Meier + Log-Rank + Mantel-Haenszel HR + Risk Table plot', () => {
    const surv: SurvivalTable = {
      id: 'tbl-surv',
      name: 'Oncology Xenograft Survival',
      kind: 'survival',
      timeTitle: 'Days Post-Implantation',
      arms: [
        {
          id: 'veh',
          name: 'Vehicle',
          times: [12, 15, 18, 20, 22, 25, 28, 30],
          status: [1, 1, 1, 1, 1, 0, 1, 1],
        },
        {
          id: 'tx',
          name: 'Anti-PD1',
          times: [24, 30, 36, 42, 48, 52, 60, 65],
          status: [1, 0, 1, 0, 1, 0, 0, 0],
        },
      ],
      exclusions: [],
    };
    const res = autoAnalyzeTable(makeWs(surv), surv.id, { now: NOW });
    expect(res.chosenSpec.kind).toBe('survival');
    if (res.chosenSpec.kind === 'survival') {
      expect(res.chosenSpec.comparisonTest).toBe('log_rank');
      expect(res.chosenSpec.ciType).toBe('log_log');
    }
    expect(res.evaluatedResult.kind).toBe('survival');
    expect(res.optimalPlotSpec.kind).toBe('survival');
    expect(res.optimalPlotSpec.survival?.showRiskTable).toBe(true);
    expect(res.headlineSummary).toContain('Log-rank');
  });

  it('6. Contingency table: selects Fisher Exact (2x2) and Pearson Chi-Square (3x3)', () => {
    const c2x2: ContingencyTable = {
      id: 'tbl-cont-2x2',
      name: 'Response vs Treatment',
      kind: 'contingency',
      rowFactorName: 'Outcome',
      columnFactorName: 'Arm',
      rowLabels: ['Responder', 'Non-Responder'],
      columns: [
        { id: 'tx', name: 'Treated', counts: [18, 4] },
        { id: 'ctrl', name: 'Control', counts: [5, 17] },
      ],
      exclusions: [],
    };
    const r2 = autoAnalyzeTable(makeWs(c2x2), c2x2.id, { now: NOW });
    expect(r2.chosenSpec.kind).toBe('contingency');
    if (r2.chosenSpec.kind === 'contingency') {
      expect(r2.chosenSpec.method).toBe('fisher_exact');
      expect(r2.chosenSpec.ciMethod).toBe('baptista_pike');
    }
    expect(r2.evaluatedResult.kind).toBe('contingency');
    expect(r2.optimalPlotSpec.kind).toBe('contingency');

    const c3x3: ContingencyTable = {
      id: 'tbl-cont-3x3',
      name: 'Stage vs Subtype',
      kind: 'contingency',
      rowLabels: ['Stage I', 'Stage II', 'Stage III'],
      columns: [
        { id: 's1', name: 'Subtype A', counts: [30, 15, 5] },
        { id: 's2', name: 'Subtype B', counts: [10, 25, 15] },
        { id: 's3', name: 'Subtype C', counts: [5, 10, 35] },
      ],
      exclusions: [],
    };
    const r3 = autoAnalyzeTable(makeWs(c3x3), c3x3.id, { now: NOW });
    expect(r3.chosenSpec.kind).toBe('contingency');
    if (r3.chosenSpec.kind === 'contingency') {
      expect(r3.chosenSpec.method).toBe('chi_square');
    }
  });

  it('7. Parts-of-Whole table: summarizes compositional fractions and creates parts_of_whole PlotSpec', () => {
    const pow: PartsOfWholeTable = {
      id: 'tbl-pow',
      name: 'Immune Cell Fractions',
      kind: 'parts_of_whole',
      slices: [
        { id: 'cd4', label: 'CD4+ T', value: 42 },
        { id: 'cd8', label: 'CD8+ T', value: 26 },
        { id: 'b', label: 'B Cells', value: 18 },
        { id: 'nk', label: 'NK Cells', value: 14 },
      ],
      exclusions: [],
    };
    const res = autoAnalyzeTable(makeWs(pow), pow.id, { now: NOW });
    expect(res.chosenSpec.kind).toBe('descriptive');
    expect(res.optimalPlotSpec.kind).toBe('parts_of_whole');
    expect(res.headlineSummary).toContain('CD4+ T');
    expect(res.findings.length).toBe(4);
  });

  it('8. Multiple Variables table: selects PCA + companion FDR Correlation matrix + Biplot & Heatmap', () => {
    const mv: MultipleVariablesTable = {
      id: 'tbl-mv',
      name: 'Cytokine Panel',
      kind: 'multiple_variables',
      columns: [
        { id: 'grp', name: 'Cohort', kind: 'categorical', values: ['Ctrl', 'Ctrl', 'Ctrl', 'Ctrl', 'Stim', 'Stim', 'Stim', 'Stim'] },
        { id: 'il6', name: 'IL-6', kind: 'numeric', values: [2.1, 2.4, 1.9, 2.3, 18.2, 20.1, 17.5, 19.4] },
        { id: 'tnf', name: 'TNF-a', kind: 'numeric', values: [3.0, 3.2, 2.8, 3.1, 24.5, 26.2, 23.1, 25.4] },
        { id: 'ifng', name: 'IFN-g', kind: 'numeric', values: [1.5, 1.7, 1.4, 1.6, 14.8, 16.0, 13.9, 15.2] },
        { id: 'il10', name: 'IL-10', kind: 'numeric', values: [8.2, 8.5, 7.9, 8.1, 4.1, 3.8, 4.4, 4.0] },
      ],
      exclusions: [],
    };
    const ws = makeWs(mv);
    const res = autoAnalyzeTable(ws, mv.id, { now: NOW });
    expect(res.chosenSpec.kind).toBe('pca');
    expect(res.evaluatedResult.kind).toBe('pca');
    expect(res.companionAnalyses.length).toBe(1);
    expect(res.companionAnalyses[0]!.spec.kind).toBe('correlation');
    expect(res.companionResults[0]?.kind).toBe('correlation');
    expect(res.optimalPlotSpec.kind).toBe('pca_biplot');
    expect(res.companionPlots[0]?.kind).toBe('heatmap');

    const applied = res.applyToWorkspace(ws);
    expect(applied.analyses.length).toBe(2);
    expect(applied.plots.length).toBe(2);
  });
});

// ============================================================================
// 2. Reviewer #2 Pre-Submission Integrity Audit + Safe Auto-Fixes
// ============================================================================

describe('auditStudyIntegrity & applyAllSafeIntegrityFixes (Reviewer #2)', () => {
  it('awards Grade A (>= 90) to a well-designed Auto-Analyzed workspace', () => {
    const tbl: ColumnTable = {
      id: 'tbl-clean',
      name: 'Clean 3-Group Assay',
      kind: 'column',
      columns: [
        { id: 'g1', name: 'Vehicle', values: [10.1, 10.4, 9.8, 10.2, 9.9, 10.3] },
        { id: 'g2', name: 'Drug 1 uM', values: [16.1, 16.5, 15.8, 16.2, 15.9, 16.4] },
        { id: 'g3', name: 'Drug 10 uM', values: [24.2, 24.6, 23.8, 24.3, 24.0, 24.5] },
      ],
      exclusions: [],
    };
    const ws = autoAnalyzeTable(makeWs(tbl), tbl.id, { now: NOW }).applyToWorkspace(makeWs(tbl));
    const audit = auditStudyIntegrity(ws);

    expect(audit.score).toBeGreaterThanOrEqual(90);
    expect(audit.grade).toBe('A');
    expect(audit.criticalCount).toBe(0);
    expect(audit.warningCount).toBe(0);
    expect(audit.criteria.length).toBe(10);
    expect(audit.passedChecks.length).toBe(10);
    expect(audit.summaryMarkdown).toContain('Grade **A**');
  });

  it('catches multi-criteria flaws and improves score cleanly via applyAllSafeIntegrityFixes without altering raw data', () => {
    const ws = createEmptyWorkspace({ id: 'ws-flawed', name: 'Flawed Manuscript Draft', now: NOW });

    // Flawed Table 1: Unequal-variance 2-group column with an undocumented manual exclusion
    const colTbl: ColumnTable = {
      id: 'tbl-unequal',
      name: 'Cytokine Release',
      kind: 'column',
      columns: [
        { id: 'c1', name: 'Vehicle', values: [10.0, 10.1, 9.9, 10.0, 10.2, 9.8, 10.1, 10.0] },
        { id: 'c2', name: 'Treated', values: [15, 28, 42, 18, 35, 22, 48, 30] },
      ],
      exclusions: [
        {
          id: 'ex-bad',
          cellRef: { columnId: 'c1', subcolumnIndex: 0, rowIndex: 7 },
          active: true,
          source: 'manual',
          reason: '', // undocumented!
          timestamp: NOW,
        },
      ],
    };
    ws.tables.push(colTbl);

    // Flawed Table 2: Nested table erroneously analyzed with flat 1-way ANOVA
    const nestedTbl: NestedTable = {
      id: 'tbl-nested-bad',
      name: 'Single-Cell Fluorescence',
      kind: 'nested',
      groups: [
        {
          id: 'ng1',
          name: 'Ctrl',
          replicates: [
            { id: 'r1', name: 'D1', values: [10, 11, 12, 10.5] },
            { id: 'r2', name: 'D2', values: [13, 14, 15, 13.5] },
            { id: 'r3', name: 'D3', values: [9, 10, 11, 9.5] },
          ],
        },
        {
          id: 'ng2',
          name: 'Treated',
          replicates: [
            { id: 'r4', name: 'D1', values: [22, 23, 24, 22.5] },
            { id: 'r5', name: 'D2', values: [25, 26, 27, 25.5] },
            { id: 'r6', name: 'D3', values: [20, 21, 22, 20.5] },
          ],
        },
      ],
      exclusions: [],
    };
    ws.tables.push(nestedTbl);

    // Flawed Analysis 1: Equal-variance Student's t on unequal-variance table
    ws.analyses.push({
      id: 'an-student',
      name: "Student's t-test",
      sourceId: colTbl.id,
      spec: { kind: 'two_sample_test', method: 'student_t', groupAId: 'c1', groupBId: 'c2', alpha: 0.05 },
      enabled: true,
    });

    // Flawed Analysis 2: Flat 2-sample test on Nested table (pseudoreplication!)
    ws.analyses.push({
      id: 'an-flat-nested',
      name: 'Pooled cells t-test',
      sourceId: nestedTbl.id,
      spec: { kind: 'two_sample_test', method: 'welch_t', groupAId: 'ng1', groupBId: 'ng2', alpha: 0.05 },
      enabled: true,
    });

    // Flawed Plot 1: Bar-only dynamite chart + SEM + Prism Classic red-green + custom sizing
    const badPlot = createDefaultPlotSpec({
      id: 'plot-bad',
      name: 'Dynamite Bar Chart',
      sourceId: colTbl.id,
      kind: 'column',
      representation: 'bar_only',
      errorBar: 'sem',
      palette: 'prism_classic',
      journalPreset: 'custom',
      widthMm: 92,
      heightMm: 65,
    });
    ws.plots.push(badPlot);

    const before = auditStudyIntegrity(ws);
    expect(before.score).toBeLessThan(60);
    expect(before.grade).toBe('F');
    expect(before.criticalCount).toBeGreaterThanOrEqual(2);
    expect(before.issues.some((i) => i.category === 'pseudoreplication')).toBe(true);
    expect(before.issues.some((i) => i.category === 'visualization')).toBe(true);
    expect(before.issues.some((i) => i.category === 'assumptions')).toBe(true);
    expect(before.issues.some((i) => i.category === 'outliers_audit')).toBe(true);
    expect(before.issues.some((i) => i.category === 'publication_readiness')).toBe(true);

    const fixed = applyAllSafeIntegrityFixes(ws);
    expect(fixed.appliedFixIds.length).toBeGreaterThanOrEqual(5);
    expect(fixed.afterScore).toBeGreaterThan(fixed.beforeScore + 30);

    // Check specific safe fixes applied properly
    const fixedPlot = fixed.workspace.plots.find((p) => p.id === 'plot-bad')!;
    expect(fixedPlot.representation).toBe('points_mean_sd');
    expect(fixedPlot.errorBar).toBe('sd');
    expect(fixedPlot.palette).toBe('okabe_ito');
    expect(fixedPlot.journalPreset).toBe('nature-1col');

    const fixedStudent = fixed.workspace.analyses.find((a) => a.id === 'an-student')!;
    expect(fixedStudent.spec.kind === 'two_sample_test' && fixedStudent.spec.method).toBe('welch_t');

    const fixedNested = fixed.workspace.analyses.find((a) => a.id === 'an-flat-nested')!;
    expect(fixedNested.spec.kind).toBe('nested_model');

    // Raw data and exclusions were NEVER silently deleted or modified
    expect(fixed.workspace.tables[0]!.exclusions.length).toBe(1);
    expect((fixed.workspace.tables[0] as ColumnTable).columns[0]!.values).toEqual(colTbl.columns[0]!.values);
  });

  it('flags underpowered n<3, missing postHoc/FDR, Wald nonlinear CIs, and missing-cell RM ANOVA', () => {
    const ws = createEmptyWorkspace({ id: 'ws-extra', name: 'Extra Criteria Test', now: NOW });

    const tinyCol: ColumnTable = {
      id: 'tbl-tiny',
      name: 'Tiny Pilot',
      kind: 'column',
      columns: [
        { id: 'a', name: 'A', values: [1, 2] },
        { id: 'b', name: 'B', values: [5, 6] },
        { id: 'c', name: 'C', values: [9, 10] },
      ],
      exclusions: [],
    };
    ws.tables.push(tinyCol);
    ws.analyses.push(
      {
        id: 'an-tiny-aov',
        name: 'ANOVA without PostHoc',
        sourceId: tinyCol.id,
        spec: { kind: 'one_way_anova', method: 'ordinary', alpha: 0.05 }, // missing postHoc!
        enabled: true,
      },
      {
        id: 'an-t1',
        name: 'Pairwise t 1',
        sourceId: tinyCol.id,
        spec: { kind: 'two_sample_test', method: 'welch_t', groupAId: 'a', groupBId: 'b', alpha: 0.05 },
        enabled: true,
      },
      {
        id: 'an-t2',
        name: 'Pairwise t 2',
        sourceId: tinyCol.id,
        spec: { kind: 'two_sample_test', method: 'welch_t', groupAId: 'a', groupBId: 'c', alpha: 0.05 },
        enabled: true,
      },
    );

    const rmMissing: GroupedTable = {
      id: 'tbl-rm',
      name: 'Missing RM',
      kind: 'grouped',
      rowLabels: ['T0', 'T1'],
      subcolumnFormat: 'replicates',
      subcolumnCount: 3,
      repeatedMeasures: { rowFactor: true },
      groups: [
        { id: 'g1', name: 'Veh', subcolumns: [[10, 20], [12, null], [11, 22]] },
        { id: 'g2', name: 'Tx', subcolumns: [[10, 12], [11, 13], [9, 11]] },
      ],
      exclusions: [],
    };
    ws.tables.push(rmMissing);
    ws.analyses.push({
      id: 'an-rm-classic',
      name: 'Classic 2-Way RM ANOVA',
      sourceId: rmMissing.id,
      spec: { kind: 'two_way_anova', method: 'rm_row', alpha: 0.05 },
      enabled: true,
    });

    const audit = auditStudyIntegrity(ws);
    expect(audit.issues.some((i) => i.category === 'sample_size')).toBe(true);
    expect(audit.issues.some((i) => i.category === 'multiplicity' && /t-tests/i.test(i.title))).toBe(true);
    expect(audit.issues.some((i) => i.category === 'multiplicity' && /post-hoc/i.test(i.title))).toBe(true);
    expect(audit.issues.some((i) => i.category === 'mixed_model' && /missing cells/i.test(i.title))).toBe(true);

    const fixed = applyAllSafeIntegrityFixes(ws);
    const upgradedRm = fixed.workspace.analyses.find((a) => a.id === 'an-rm-classic')!;
    expect(upgradedRm.spec.kind).toBe('reml_mixed');
    const upgradedAov = fixed.workspace.analyses.find((a) => a.id === 'an-tiny-aov')!;
    expect(upgradedAov.spec.kind === 'one_way_anova' && upgradedAov.spec.postHoc?.method).toBe('tukey');
  });
});

// ============================================================================
// 3. Programmatic Figure Critic (`proposeFigureCritique`)
// ============================================================================

describe('proposeFigureCritique — SceneDocument visual inspection & patching', () => {
  it('detects palette, preset, aspect ratio, missing brackets, bar-only, and legend overlap, and patches cleanly', () => {
    const colTbl: ColumnTable = {
      id: 'tbl-col',
      name: 'Protein Abundance',
      kind: 'column',
      columns: [
        { id: 'ctrl', name: 'Control', values: [10, 11, 9.5, 10.5, 10.2, 9.8] },
        { id: 'tx', name: 'Treated', values: [24, 26, 25, 23.5, 25.5, 24.8] },
      ],
      exclusions: [],
    };
    const ws = makeWs(colTbl);
    ws.analyses.push({
      id: 'an-w',
      name: 'Welch t',
      sourceId: colTbl.id,
      spec: { kind: 'two_sample_test', method: 'welch_t', groupAId: 'ctrl', groupBId: 'tx', alpha: 0.05 },
      enabled: true,
    });
    const ev = evaluateWorkspace(ws);
    const res = ev.snapshot.results['an-w']!;

    const flawedPlot = createDefaultPlotSpec({
      id: 'plot-flawed',
      name: 'Flawed Column Figure',
      sourceId: colTbl.id,
      kind: 'column',
      analysisIds: ['an-w'],
      representation: 'bar_only',
      palette: 'prism_classic',
      journalPreset: 'custom',
      widthMm: 52,
      heightMm: 95, // overly tall/narrow aspect 0.55 < 0.72!
    });
    flawedPlot.autoBrackets = false;
    flawedPlot.fontSizePt = 4.5;

    const scene = buildPlotScene(flawedPlot, colTbl, [res]);
    const critique = proposeFigureCritique(flawedPlot, scene, res);

    expect(critique.score).toBeLessThan(65);
    const ids = new Set(critique.issues.map((i) => i.id));
    expect(ids.has('non-colorblind-palette')).toBe(true);
    expect(ids.has('missing-journal-preset')).toBe(true);
    expect(ids.has('missing-significance-brackets')).toBe(true);
    expect(ids.has('extreme-aspect-ratio')).toBe(true);
    expect(ids.has('bar-only-representation')).toBe(true);
    expect(ids.has('tiny-typography')).toBe(true);

    const patched = critique.applyCritiqueFixes(flawedPlot);
    expect(patched.palette).toBe('okabe_ito');
    expect(patched.journalPreset).toBe('nature-1col');
    expect(patched.autoBrackets).toBe(true);
    expect(patched.representation).toBe('points_mean_sd');
    expect(patched.fontSizePt).toBe(7);

    // Re-render & re-critique patched figure -> high publication score!
    const cleanScene = buildPlotScene(patched, colTbl, [res]);
    const critiqueAfter = proposeFigureCritique(patched, cleanScene, res);
    expect(critiqueAfter.score).toBeGreaterThanOrEqual(90);
    expect(critiqueAfter.issues.length).toBe(0);
  });

  it('detects legend overlap, X-tick crowding, and survival arm-label risk-count proximity on SceneDocument bboxes', () => {
    const plot = createDefaultPlotSpec({
      id: 'plot-surv-cramped',
      name: 'Cramped Survival Plot',
      sourceId: 'tbl-s',
      kind: 'survival',
      journalPreset: 'nature-1col',
      widthMm: 89,
      heightMm: 78,
    });

    // Synthetic SceneDocument with deliberate legend-vs-data overlap, crowded X ticks, and cramped risk arm label
    const scene: SceneDocument = {
      widthMm: 89,
      heightMm: 78,
      metadata: { plotBoxMm: { x: 18, y: 8, width: 65, height: 42 } },
      layers: [
        { id: 'background', nodes: [] },
        {
          id: 'axes',
          nodes: [
            { kind: 'text', x: 20, y: 54, text: 'Condition Alpha 100', fontSizePt: 7, textAnchor: 'middle' },
            { kind: 'text', x: 26, y: 54, text: 'Condition Beta 200', fontSizePt: 7, textAnchor: 'middle' },
          ],
        },
        {
          id: 'data-points',
          nodes: [
            { kind: 'circle', cx: 68, cy: 12, r: 1.0 },
            { kind: 'circle', cx: 72, cy: 14, r: 1.0 },
            { kind: 'circle', cx: 70, cy: 16, r: 1.0 },
          ],
        },
        {
          id: 'legend',
          nodes: [
            { kind: 'rect', x: 64, y: 10, width: 18, height: 10 },
          ],
        },
        {
          id: 'annotations',
          nodes: [
            {
              kind: 'text',
              x: 17.5,
              y: 66,
              text: 'Pembrolizumab + Chemo',
              fontSizePt: 7,
              fontWeight: 'bold',
              textAnchor: 'end',
              dataAttr: { role: 'risk-table-arm', arm: 'Pembrolizumab + Chemo' },
            },
            {
              kind: 'text',
              x: 18.2,
              y: 66,
              text: '45',
              fontSizePt: 7,
              textAnchor: 'middle',
              dataAttr: { role: 'risk-table-cell', arm: 'Pembrolizumab + Chemo', time: '0' },
            },
          ],
        },
      ],
    };

    const critique = proposeFigureCritique(plot, scene);
    const ids = new Set(critique.issues.map((i) => i.id));
    expect(ids.has('legend-overlap')).toBe(true);
    expect(ids.has('axis-tick-crowding')).toBe(true);
    expect(ids.has('survival-risk-label-crowding')).toBe(true);

    const fixed = critique.applyCritiqueFixes(plot);
    expect(fixed.legend.position).not.toBe('top_right');
    expect(fixed.widthMm).toBeGreaterThanOrEqual(120);
  });

  it('does not misclassify the bottom Y-axis tick as an X-axis tick on 4PL dose-response scenes', () => {
    const xVals = [-10, -9.5, -9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5, -4.5];
    const yVals = xVals.map((x) => 5 + 95 / (1 + Math.pow(10, (-7.5 - x) * -1.1)));
    const xyTbl: XYTable = {
      id: 'tbl-dr-4pl',
      name: 'Kinase Inhibitor IC50',
      kind: 'xy',
      xTitle: 'Log10 [Inhibitor]',
      xUnits: 'M',
      xFormat: 'numbers',
      xValues: xVals,
      yTitle: 'Cell Viability',
      yUnits: '% Control',
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: [{ id: 's1', name: 'Compound A', subcolumns: [yVals] }],
      exclusions: [],
    };
    const ws = makeWs(xyTbl);
    const auto = autoAnalyzeTable(ws, xyTbl.id, { now: NOW });
    const scene = buildPlotScene(auto.optimalPlotSpec, xyTbl, [auto.evaluatedResult]);
    const critique = proposeFigureCritique(auto.optimalPlotSpec, scene, auto.evaluatedResult);

    expect(critique.issues.some((i) => i.id === 'axis-tick-crowding')).toBe(false);
    expect(critique.score).toBeGreaterThanOrEqual(90);
  });
});

// ============================================================================
// 4. Offline Natural-Language Intent Parser (`parseNaturalLanguageIntent`)
// ============================================================================

describe('parseNaturalLanguageIntent — 100% offline deterministic wet-lab commands', () => {
  const ws = createEmptyWorkspace({ id: 'ws-nl', name: 'Demo', now: NOW });
  ws.tables.push({
    id: 'tbl-xy',
    name: 'IC50 Plate',
    kind: 'xy',
    xFormat: 'numbers',
    xValues: [-9, -8, -7, -6],
    subcolumnFormat: 'replicates',
    subcolumnCount: 1,
    series: [{ id: 's1', name: 'Drug A', subcolumns: [[98, 70, 30, 5]] }],
    exclusions: [],
  });
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-1',
      name: 'Main Figure',
      sourceId: 'tbl-xy',
      kind: 'xy',
    }),
  );

  it('parses all core agentic, statistical, plotting, UI, code-ejection, and Multi-ELN commands', () => {
    const cases: Array<{
      prompt: string;
      kind: string;
      check?: (params: ReturnType<typeof parseNaturalLanguageIntent>['params']) => void;
    }> = [
      { prompt: 'auto analyze', kind: 'auto_analyze' },
      { prompt: 'run reviewer 2 audit', kind: 'audit_peer_review', check: (p) => expect(p.applySafeFixes).toBe(false) },
      { prompt: 'reviewer #2 audit and fix all safe issues', kind: 'audit_peer_review', check: (p) => expect(p.applySafeFixes).toBe(true) },
      { prompt: 'critique and auto-fix figure', kind: 'critique_figure', check: (p) => expect(p.applyFixes).toBe(true) },
      {
        prompt: 'fit 4pl ic50 with rout 1%',
        kind: 'fit_nonlinear',
        check: (p) => {
          expect(p.equationId).toBe('log_inhibitor_4pl');
          expect(p.routQPercent).toBe(1);
          expect(p.robustLoss).toBe('lorentzian');
          expect(p.analysisSpec?.kind).toBe('nonlinear_regression');
        },
      },
      {
        prompt: 'run welch t-test',
        kind: 'run_statistical_test',
        check: (p) => {
          expect(p.analysisSpec?.kind).toBe('two_sample_test');
          if (p.analysisSpec?.kind === 'two_sample_test') {
            expect(p.analysisSpec.method).toBe('welch_t');
          }
        },
      },
      {
        prompt: 'switch to superplot',
        kind: 'set_plot_style',
        check: (p) => {
          expect(p.representation).toBe('superplot');
          expect(p.plotKind).toBe('superplot');
        },
      },
      {
        prompt: 'make nature 2-col figure',
        kind: 'set_journal_preset',
        check: (p) => {
          expect(p.journalPreset).toBe('nature-2col');
          expect(p.widthMm).toBe(183);
        },
      },
      {
        prompt: 'nature 2-col',
        kind: 'set_journal_preset',
        check: (p) => expect(p.journalPreset).toBe('nature-2col'),
      },
      {
        prompt: 'change palette to okabe-ito',
        kind: 'set_palette',
        check: (p) => expect(p.palette).toBe('okabe_ito'),
      },
      {
        prompt: 'toggle dark mode',
        kind: 'toggle_theme',
        check: (p) => expect(p.theme).toBe('toggle'),
      },
      {
        prompt: 'open split view',
        kind: 'toggle_split_view',
        check: (p) => expect(p.enabled).toBe(true),
      },
      { prompt: 'export to obsidian', kind: 'export_eln', check: (p) => expect(p.elnFormat).toBe('obsidian') },
      { prompt: 'publish notion database row', kind: 'export_eln', check: (p) => { expect(p.elnFormat).toBe('notion'); expect(p.elnMode).toBe('database_row'); } },
      { prompt: 'import from notion', kind: 'import_notion', check: (p) => expect(p.elnFormat).toBe('notion') },
      { prompt: 'export to benchling', kind: 'export_eln', check: (p) => expect(p.elnFormat).toBe('benchling') },
      { prompt: 'export to elabftw', kind: 'export_eln', check: (p) => expect(p.elnFormat).toBe('elabftw') },
      { prompt: 'export .eln ro-crate archive', kind: 'export_eln', check: (p) => expect(p.elnFormat).toBe('ro-crate-eln') },
      { prompt: 'export latex for overleaf', kind: 'export_eln', check: (p) => expect(p.elnFormat).toBe('latex') },
      { prompt: 'export quarto qmd', kind: 'export_eln', check: (p) => expect(p.elnFormat).toBe('quarto') },
      { prompt: 'export jupyter ipynb', kind: 'export_eln', check: (p) => expect(p.elnFormat).toBe('jupyter') },
      { prompt: 'eject r code', kind: 'eject_code', check: (p) => expect(p.language).toBe('r') },
      { prompt: 'eject python code', kind: 'eject_code', check: (p) => expect(p.language).toBe('python') },
      { prompt: 'verify math', kind: 'verify_math' },
    ];

    for (const tc of cases) {
      const parsed = parseNaturalLanguageIntent(tc.prompt, ws);
      expect(parsed.matched, `Expected "${tc.prompt}" to match`).toBe(true);
      expect(parsed.confidence).toBeGreaterThanOrEqual(0.85);
      expect(parsed.actionKind, `Prompt: "${tc.prompt}"`).toBe(tc.kind);
      expect(parsed.suggestions.length).toBeGreaterThan(0);
      tc.check?.(parsed.params);
    }
  });

  it('returns graceful unmatched intent with workspace-contextual suggestions for unknown or empty text', () => {
    const empty = parseNaturalLanguageIntent('   ', ws);
    expect(empty.matched).toBe(false);
    expect(empty.actionKind).toBe('unknown');
    expect(empty.suggestions.some((s) => s.actionKind === 'fit_nonlinear')).toBe(true);

    const gibberish = parseNaturalLanguageIntent('order pizza for lab meeting', ws);
    expect(gibberish.matched).toBe(false);
    expect(gibberish.confidence).toBe(0);
    expect(gibberish.actionKind).toBe('unknown');
    expect(gibberish.suggestions.length).toBeGreaterThan(0);
  });
});
