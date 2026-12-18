import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COLUMN_REPRESENTATION,
  SIGCURVE_SCHEMA_VERSION,
  SigCurveWorkspaceSchema,
  AnalysisResultSchema,
  AnalysisSpecSchema,
  DataTableSchema,
  GuardrailDiagnosticSchema,
  LayoutSpecSchema,
  PlotSpecSchema,
  TransformStepSchema,
  countActiveExclusions,
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  formatSignificanceStars,
  getActiveExclusion,
  getEffectiveCellValue,
  getEffectiveNumericValues,
  isCellExcluded,
  parseWorkspace,
  safeParseWorkspace,
  type AnalysisResult,
  type AnalysisSpec,
  type DataTable,
  type GuardrailDiagnostic,
  type TransformStep,
} from '../src/schema/index.js';

describe('@sigcurve/stat-core canonical .sigcurve.json v1.0.0 schema', () => {
  it('creates and validates an empty v1.0.0 workspace', () => {
    const ws = createEmptyWorkspace({
      id: 'ws-test-1',
      name: 'Dose-Response Study',
      description: 'IC50 benchmark',
      now: '2026-01-01T00:00:00.000Z',
    });

    expect(ws.schemaVersion).toBe(SIGCURVE_SCHEMA_VERSION);
    expect(ws.tables).toEqual([]);
    expect(ws.provenance).toHaveLength(1);

    const parsed = parseWorkspace(ws);
    expect(parsed).toEqual(ws);
  });

  it('validates all 8 Prism table archetypes', () => {
    const tables: DataTable[] = [
      {
        id: 't-xy',
        name: 'Drug IC50',
        kind: 'xy',
        xTitle: 'log10[Compound] (M)',
        xFormat: 'numbers',
        xValues: [-9, -8, -7, -6],
        yTitle: '% Viability',
        subcolumnFormat: 'replicates',
        subcolumnCount: 2,
        series: [
          {
            id: 's-drugA',
            name: 'Compound A',
            subcolumns: [
              [99.1, 88.2, 42.5, 5.1],
              [100.4, 85.7, 45.0, 4.8],
            ],
          },
        ],
        exclusions: [],
      },
      {
        id: 't-col',
        name: 'Cytokine Expression',
        kind: 'column',
        yTitle: 'pg/mL',
        matchedRows: false,
        columns: [
          { id: 'c-veh', name: 'Vehicle', values: [10.1, 11.4, 9.8] },
          { id: 'c-trt', name: 'Treated', values: [22.5, 24.1, 21.8] },
        ],
        exclusions: [],
      },
      {
        id: 't-grp',
        name: '2-Way Genotype x Treatment',
        kind: 'grouped',
        rowFactorName: 'Genotype',
        columnFactorName: 'Treatment',
        rowLabels: ['WT', 'KO'],
        subcolumnFormat: 'replicates',
        subcolumnCount: 2,
        repeatedMeasures: { rowFactor: false, columnFactor: true, subjectIds: ['S1', 'S2'] },
        groups: [
          { id: 'g-veh', name: 'Vehicle', subcolumns: [[10, 12], [11, 13]] },
          { id: 'g-drug', name: 'Drug', subcolumns: [[25, 14], [27, 15]] },
        ],
        exclusions: [],
      },
      {
        id: 't-nested',
        name: 'SuperPlot Cell Area',
        kind: 'nested',
        yTitle: 'Cell Area (um^2)',
        bioReplicateLabel: 'Donor',
        groups: [
          {
            id: 'ng-ctrl',
            name: 'Control',
            replicates: [
              { id: 'rep-1', name: 'Donor 1', batchId: 'D1', values: [100, 104, 98] },
              { id: 'rep-2', name: 'Donor 2', batchId: 'D2', values: [110, 112, 108] },
            ],
          },
          {
            id: 'ng-trt',
            name: 'Drug',
            replicates: [
              { id: 'rep-3', name: 'Donor 1', batchId: 'D1', values: [140, 145, 138] },
              { id: 'rep-4', name: 'Donor 2', batchId: 'D2', values: [152, 149, 155] },
            ],
          },
        ],
        exclusions: [],
      },
      {
        id: 't-cont',
        name: 'Response Contingency',
        kind: 'contingency',
        rowFactorName: 'Arm',
        columnFactorName: 'Outcome',
        rowLabels: ['Drug', 'Placebo'],
        columns: [
          { id: 'cc-resp', name: 'Responder', counts: [24, 9] },
          { id: 'cc-non', name: 'Non-Responder', counts: [6, 21] },
        ],
        exclusions: [],
      },
      {
        id: 't-surv',
        name: 'Kaplan-Meier Cohort',
        kind: 'survival',
        timeTitle: 'Time',
        timeUnits: 'days',
        arms: [
          { id: 'arm-ctrl', name: 'Control', times: [12, 18, 25, 30], status: [1, 1, 0, 1] },
          { id: 'arm-trt', name: 'Treated', times: [20, 35, 42, 60], status: [1, 0, 1, 0] },
        ],
        exclusions: [],
      },
      {
        id: 't-pow',
        name: 'Immune Lineage Fractions',
        kind: 'parts_of_whole',
        valueTitle: '% CD45+',
        slices: [
          { id: 'sl-t', label: 'T cells', value: 48.2 },
          { id: 'sl-b', label: 'B cells', value: 21.5 },
          { id: 'sl-myeloid', label: 'Myeloid', value: 30.3 },
        ],
        exclusions: [],
      },
      {
        id: 't-mv',
        name: 'Patient Biomarker Matrix',
        kind: 'multiple_variables',
        columns: [
          { id: 'mv-id', name: 'SampleID', kind: 'id', values: ['P1', 'P2', 'P3'] },
          { id: 'mv-grp', name: 'Group', kind: 'categorical', values: ['Ctrl', 'Case', 'Case'], levels: ['Ctrl', 'Case'] },
          { id: 'mv-il6', name: 'IL6', kind: 'numeric', units: 'pg/mL', values: [2.1, 14.3, 18.7] },
        ],
        exclusions: [],
      },
    ];

    expect(tables).toHaveLength(8);
    for (const table of tables) {
      expect(() => DataTableSchema.parse(table)).not.toThrow();
    }
  });

  it('enforces non-destructive CellExclusion across table archetypes without mutating raw values', () => {
    const xyTable: DataTable = {
      id: 't-xy',
      name: 'Assay',
      kind: 'xy',
      xFormat: 'numbers',
      xValues: [1, 2, 3],
      subcolumnFormat: 'replicates',
      subcolumnCount: 2,
      series: [
        {
          id: 's1',
          name: 'Drug',
          subcolumns: [
            [10, 999, 30],
            [11, 21, 31],
          ],
        },
      ],
      exclusions: [
        {
          id: 'ex-1',
          cellRef: { columnId: 's1', subcolumnIndex: 0, rowIndex: 1 },
          active: true,
          source: 'rout',
          ruleDetail: 'ROUT (Q = 1.0%, z = 6.21)',
          reason: 'Pipetting bubble outlier',
          timestamp: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'ex-2',
          cellRef: { columnId: 's1', subcolumnIndex: 1, rowIndex: 0 },
          active: false,
          source: 'manual',
          reason: 'Re-included after notebook audit',
          timestamp: '2026-01-01T00:01:00.000Z',
        },
      ],
    };

    expect(countActiveExclusions(xyTable)).toBe(1);
    expect(isCellExcluded(xyTable, { columnId: 's1', subcolumnIndex: 0, rowIndex: 1 })).toBe(true);
    expect(getActiveExclusion(xyTable, { columnId: 's1', subcolumnIndex: 0, rowIndex: 1 })?.source).toBe('rout');
    expect(getEffectiveCellValue(xyTable, { columnId: 's1', subcolumnIndex: 0, rowIndex: 1 })).toBeNull();
    // Raw data stays intact
    expect(xyTable.series[0].subcolumns[0][1]).toBe(999);
    // Inactive exclusion does not hide the value
    expect(getEffectiveCellValue(xyTable, { columnId: 's1', subcolumnIndex: 1, rowIndex: 0 })).toBe(11);
    expect(getEffectiveNumericValues(xyTable, 's1', 0)).toEqual([10, 30]);
    expect(getEffectiveCellValue(xyTable, { columnId: '__x__', subcolumnIndex: 0, rowIndex: 2 })).toBe(3);

    // Nested table exclusion works via group.id + subcolumnIndex OR replicate.id
    const nestedTable: DataTable = {
      id: 't-nested',
      name: 'Nested',
      kind: 'nested',
      groups: [
        {
          id: 'g1',
          name: 'Ctrl',
          replicates: [{ id: 'r1', name: 'Donor 1', values: [5, 500, 6] }],
        },
      ],
      exclusions: [
        {
          id: 'ex-grubbs',
          cellRef: { columnId: 'g1', subcolumnIndex: 0, rowIndex: 1 },
          active: true,
          source: 'grubbs',
          reason: 'Grubbs alpha=0.05',
          timestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
    };
    expect(getEffectiveCellValue(nestedTable, { columnId: 'g1', subcolumnIndex: 0, rowIndex: 1 })).toBeNull();
    expect(getEffectiveCellValue(nestedTable, { columnId: 'r1', subcolumnIndex: 0, rowIndex: 1 })).toBeNull();
    expect(getEffectiveNumericValues(nestedTable, 'g1', 0)).toEqual([5, 6]);

    // Survival exclusion on subcolumn 0 masks both time (0) and status (1)
    const survivalTable: DataTable = {
      id: 't-surv',
      name: 'Survival',
      kind: 'survival',
      arms: [{ id: 'a1', name: 'Arm 1', times: [10, 20], status: [1, 0] }],
      exclusions: [
        {
          id: 'ex-s1',
          cellRef: { columnId: 'a1', subcolumnIndex: 0, rowIndex: 0 },
          active: true,
          source: 'manual',
          reason: 'Protocol violation',
          timestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
    };
    expect(getEffectiveCellValue(survivalTable, { columnId: 'a1', subcolumnIndex: 0, rowIndex: 0 })).toBeNull();
    expect(getEffectiveCellValue(survivalTable, { columnId: 'a1', subcolumnIndex: 1, rowIndex: 0 })).toBeNull();
    expect(getEffectiveCellValue(survivalTable, { columnId: 'a1', subcolumnIndex: 0, rowIndex: 1 })).toBe(20);
    expect(getEffectiveCellValue(survivalTable, { columnId: 'a1', subcolumnIndex: 1, rowIndex: 1 })).toBe(0);
  });

  it('validates all 8 TransformStep variants', () => {
    const steps: TransformStep[] = [
      { id: 'st-1', kind: 'log10', target: 'x', multiplier: 1e-9 },
      { id: 'st-2', kind: 'ln', target: 'y', offset: 1 },
      {
        id: 'st-3',
        kind: 'normalize_0_100',
        zeroDef: 'smallest_in_series',
        hundredDef: 'largest_in_series',
        outputScale: 'percent',
      },
      {
        id: 'st-4',
        kind: 'baseline_subtract',
        mode: 'subtract',
        baselineSource: 'first_row',
      },
      {
        id: 'st-5',
        kind: 'fold_change',
        controlSource: 'first_column',
        log2Output: true,
      },
      {
        id: 'st-6',
        kind: 'ddCt',
        referenceGeneRowLabel: 'GAPDH',
        calibratorGroupName: 'Control',
        efficiency: 2.0,
        outputMode: 'fold_change',
      },
      { id: 'st-7', kind: 'prune_rows', mode: 'x_range', minX: -10, maxX: -4 },
      {
        id: 'st-8',
        kind: 'formula_col',
        outputColumnName: 'Ratio',
        expression: '(A - B) / C',
        variables: { A: 'c1', B: 'c2', C: 'c3' },
      },
    ];

    for (const step of steps) {
      expect(() => TransformStepSchema.parse(step)).not.toThrow();
    }
  });

  it('validates AnalysisSpec and AnalysisResult unions across biostatistics and NLReg', () => {
    const specs: AnalysisSpec[] = [
      { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
      { kind: 'assumptions', tests: ['shapiro_wilk', 'brown_forsythe', 'lognormality'] },
      { kind: 'outliers', method: 'rout', qPercent: 1.0 },
      { kind: 'one_sample_test', method: 'one_sample_t', hypotheticalMean: 1.0 },
      { kind: 'two_sample_test', method: 'welch_t', groupAId: 'c1', groupBId: 'c2' },
      {
        kind: 'one_way_anova',
        method: 'ordinary',
        postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
      },
      {
        kind: 'two_way_anova',
        method: 'ordinary_type3',
        postHoc: { method: 'sidak', family: 'within_rows' },
      },
      {
        kind: 'reml_mixed',
        design: 'two_way_rm_both',
        dfMethod: 'satterthwaite',
        postHoc: { method: 'holm_sidak', family: 'all_pairs' },
      },
      { kind: 'nested_model', method: 'nested_one_way_anova', postHoc: { method: 'tukey' } },
      { kind: 'contingency', method: 'fisher_exact', ciMethod: 'baptista_pike' },
      { kind: 'survival', comparisonTest: 'log_rank', ciType: 'log_log' },
      { kind: 'roc', controlColumnId: 'c1', caseColumnId: 'c2', seMethod: 'delong' },
      { kind: 'correlation', method: 'spearman', fdrAdjust: true },
      { kind: 'pca', standardize: true, maxComponents: 3 },
      {
        kind: 'nonlinear_regression',
        equationId: 'log_inhibitor_4pl',
        constraints: { Bottom: { mode: 'bounded', min: 0, max: 100 }, Top: { mode: 'shared' } },
        weighting: 'none',
        robustLoss: 'lorentzian',
        ciMethod: 'profile_likelihood',
        compareWith: { mode: 'shared_parameters', sharedParams: ['LogIC50'], method: 'extra_ss_f' },
      },
    ];

    for (const spec of specs) {
      expect(() => AnalysisSpecSchema.parse(spec)).not.toThrow();
    }

    const nlResult: AnalysisResult = {
      kind: 'nonlinear_regression',
      equationId: 'log_inhibitor_4pl',
      equationName: 'log(inhibitor) vs. response — Variable slope (4PL)',
      equationFormula: 'Bottom + (Top - Bottom) / (1 + 10^((LogIC50 - X) * HillSlope))',
      weighting: 'none',
      robustLoss: 'none',
      ciMethod: 'profile_likelihood',
      alpha: 0.05,
      isGlobalFit: false,
      fits: [
        {
          seriesId: 's-drugA',
          seriesName: 'Compound A',
          converged: true,
          ambiguous: false,
          iterations: 14,
          nPoints: 8,
          nExcluded: 0,
          df: 4,
          ssr: 1.24,
          syx: 0.556,
          rSquared: 0.999,
          adjustedRSquared: 0.998,
          aicc: -3.2,
          parameters: [
            {
              name: 'LogIC50',
              value: -7.12,
              se: 0.04,
              ciLower: -7.23,
              ciUpper: -7.01,
              ciStatus: 'bounded',
              constraint: 'free',
            },
          ],
          residuals: [
            {
              x: -9,
              yObserved: 99.1,
              yPredicted: 99.4,
              residual: -0.3,
              weight: 1,
              rowIndex: 0,
              subcolumnIndex: 0,
            },
          ],
          curvePoints: [
            { x: -9, y: 99.4, ciLower: 98.1, ciUpper: 100.7 },
            { x: -6, y: 4.9, ciLower: 3.5, ciUpper: 6.3 },
          ],
        },
      ],
    };
    expect(() => AnalysisResultSchema.parse(nlResult)).not.toThrow();
  });

  it('defaults Column/Grouped PlotSpec to points_mean_sd and validates direct-manipulation overrides & Layouts', () => {
    const colPlot = createDefaultPlotSpec({
      id: 'plot-1',
      name: 'Cytokine Levels',
      sourceId: 't-col',
      kind: 'column',
      analysisIds: ['an-1'],
      yTitle: 'IL-6 (pg/mL)',
    });

    expect(colPlot.representation).toBe(DEFAULT_COLUMN_REPRESENTATION);
    expect(colPlot.representation).toBe('points_mean_sd');
    expect(colPlot.errorBar).toBe('sd');
    expect(colPlot.palette).toBe('okabe_ito');
    expect(colPlot.widthMm).toBe(89);
    expect(colPlot.heightMm).toBe(65);

    colPlot.brackets.push({
      id: 'br-1',
      sourceAnalysisId: 'an-1',
      comparisonId: 'cmp-1',
      groupAId: 'c-veh',
      groupBId: 'c-trt',
      labelMode: 'exact_p',
      pValue: 0.0021,
      visible: true,
      yMmOffset: -3.5,
    });
    colPlot.legend.offsetMm = { x: 4.2, y: -1.5 };
    colPlot.annotations.push({
      id: 'ann-1',
      kind: 'curve_params',
      text: 'IC50 = 14.2 nM',
      xMm: 42,
      yMm: 18,
      sourceAnalysisId: 'an-fit',
    });
    colPlot.referenceLines.push({
      id: 'ref-1',
      axis: 'y',
      value: 50,
      label: '50% inhibition',
      dashArray: '3,2',
    });
    colPlot.insets.push({
      id: 'ins-1',
      xRange: [-8, -6.5],
      yRange: [30, 70],
      boxMm: { x: 50, y: 12, width: 24, height: 18 },
      showConnectors: true,
    });

    expect(() => PlotSpecSchema.parse(colPlot)).not.toThrow();

    const superPlot = createDefaultPlotSpec({
      id: 'plot-sp',
      name: 'SuperPlot',
      sourceId: 't-nested',
      kind: 'superplot',
    });
    expect(superPlot.representation).toBe('superplot');
    expect(superPlot.superplot?.colorBy).toBe('batch');
    expect(() => PlotSpecSchema.parse(superPlot)).not.toThrow();

    const layout = createDefaultLayoutSpec({
      id: 'lay-1',
      name: 'Figure 1',
      journalPreset: 'nature-2col',
    });
    expect(layout.widthMm).toBe(183);
    expect(layout.panelLabelStyle).toBe('lowercase-bold');
    expect(layout.panelLabelFontSizePt).toBe(8);
    layout.panels.push({
      id: 'pan-a',
      plotId: 'plot-1',
      xMm: 4,
      yMm: 4,
      widthMm: 85,
      heightMm: 65,
    });
    expect(() => LayoutSpecSchema.parse(layout)).not.toThrow();
  });

  it('validates GuardrailDiagnostic, significance stars, and rejects invalid workspaces', () => {
    const diag: GuardrailDiagnostic = {
      id: 'diag-1',
      code: 'small_n_bar_hides_points',
      severity: 'warning',
      targetType: 'plot',
      targetId: 'plot-1',
      title: 'Bar chart hides small-n distribution',
      message: 'Continuous data with n <= 20 should display individual observations.',
      citation: 'Weissgerber et al., PLOS Biology 2015',
      quickFix: {
        id: 'qf-1',
        label: 'Overlay Individual Data Points',
        actionType: 'set_plot_style',
        payload: { representation: 'points_mean_sd' },
      },
    };
    expect(() => GuardrailDiagnosticSchema.parse(diag)).not.toThrow();

    expect(formatSignificanceStars(0.25)).toBe('ns');
    expect(formatSignificanceStars(0.049)).toBe('*');
    expect(formatSignificanceStars(0.005)).toBe('**');
    expect(formatSignificanceStars(0.0005)).toBe('***');
    expect(formatSignificanceStars(0.00001)).toBe('****');

    const bad = safeParseWorkspace({ schemaVersion: '2.0.0', id: 'x' });
    expect(bad.success).toBe(false);
    expect(() => SigCurveWorkspaceSchema.parse({ schemaVersion: '1.0.0' })).toThrow();
  });
});
