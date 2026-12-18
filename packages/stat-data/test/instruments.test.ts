import { describe, expect, it } from 'vitest';
import {
  buildLayoutScene,
  buildPlotScene,
  evaluateWorkspace,
} from '@sigcurve/stat-core';
import {
  SigCurveWorkspaceSchema,
  type AnalysisResult,
  type GroupedTable,
  type NonlinearRegressionResult,
} from '@sigcurve/stat-core/schema';
import {
  INSTRUMENT_ADAPTERS,
  SAMPLE_BIORAD_CFX_CSV,
  SAMPLE_BMG_CSV,
  SAMPLE_INCUCYTE_TXT,
  SAMPLE_INSTRUMENT_FILES,
  SAMPLE_LIGHTCYCLER_CSV,
  SAMPLE_NANODROP_TSV,
  SAMPLE_QUBIT_CSV,
  SAMPLE_SEAHORSE_CSV,
  SAMPLE_TAPESTATION_CSV,
  SAMPLE_TAPESTATION_TRACE_CSV,
  SAMPLE_TAPESTATION_XML,
  auditPublicationSvg,
  detectInstrumentFile,
  exportSceneToSvg,
  getInstrumentAdapter,
  importInstrumentToWorkspace,
  listInstrumentAdapters,
  parseRfc4180,
  writeXlsxWorkbook,
  type InstrumentId,
} from '../src/index.js';

const ALL_11_IDS: readonly InstrumentId[] = [
  'tapestation',
  'qubit',
  'nanodrop',
  'biorad_cfx',
  'quantstudio',
  'seahorse',
  'incucyte',
  'bmg',
  'biotek_gen5',
  'softmax_pro',
  'tecan_magellan',
];

function renderAndAuditAllWorkspaceVisuals(ws: ReturnType<typeof importInstrumentToWorkspace>['workspace']): {
  plotSvgs: Map<string, string>;
  layoutSvgs: Map<string, string>;
} {
  // 1. Validate canonical Zod schema
  const parsed = SigCurveWorkspaceSchema.safeParse(ws);
  expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);

  // 2. Evaluate reactive DAG and verify 0 errors
  const evalRes = evaluateWorkspace(ws);
  expect(evalRes.errors).toEqual({});

  const evaluatedWs = { ...ws, computedSnapshot: evalRes.snapshot };
  const plotSvgs = new Map<string, string>();
  const layoutSvgs = new Map<string, string>();

  // 3. Render & audit every PlotSpec
  expect(evaluatedWs.plots.length).toBeGreaterThanOrEqual(1);
  for (const plot of evaluatedWs.plots) {
    const table =
      evalRes.resolvedTables[plot.sourceId] ??
      evaluatedWs.tables.find((t) => t.id === plot.sourceId);
    expect(table, `Missing source table "${plot.sourceId}" for plot "${plot.id}"`).toBeDefined();

    const linkedResults: AnalysisResult[] = [];
    for (const aid of plot.analysisIds) {
      const res = evalRes.snapshot.results[aid];
      if (res) linkedResults.push(res);
    }

    const scene = buildPlotScene(plot, table!, linkedResults);
    const svg = exportSceneToSvg(scene);
    const audit = auditPublicationSvg(svg);
    expect(audit.valid, `Plot "${plot.id}" SVG audit warnings: ${audit.warnings.join('; ')}`).toBe(true);
    expect(audit.clippedTextCount).toBe(0);
    plotSvgs.set(plot.id, svg);
  }

  // 4. Render & audit every LayoutSpec
  for (const layout of evaluatedWs.layouts) {
    const scene = buildLayoutScene(layout, evaluatedWs);
    const svg = exportSceneToSvg(scene);
    const audit = auditPublicationSvg(svg);
    expect(audit.valid, `Layout "${layout.id}" SVG audit warnings: ${audit.warnings.join('; ')}`).toBe(true);
    expect(audit.clippedTextCount).toBe(0);
    layoutSvgs.set(layout.id, svg);
  }

  return { plotSvgs, layoutSvgs };
}

describe('Bench Instrument Registry & Auto-Detection (11 Instruments)', () => {
  it('registers all 11 bench instruments with complete metadata and built-in samples', () => {
    expect(INSTRUMENT_ADAPTERS).toHaveLength(11);
    const listed = listInstrumentAdapters();
    expect(listed).toHaveLength(11);
    const ids = listed.map((a) => a.id);
    for (const id of ALL_11_IDS) {
      expect(ids).toContain(id);
      expect(getInstrumentAdapter(id)).toBeDefined();
      expect(SAMPLE_INSTRUMENT_FILES[id]).toBeDefined();
      expect(SAMPLE_INSTRUMENT_FILES[id].content.length).toBeGreaterThan(40);
    }
  });

  it('auto-detects all 11 instrument samples with confidence >= 0.8 and ZERO cross-misdetection', () => {
    for (const id of ALL_11_IDS) {
      const sample = SAMPLE_INSTRUMENT_FILES[id];

      // Detection WITH filename
      const matchWithName = detectInstrumentFile(sample.content, sample.filename);
      expect(matchWithName, `Expected detection for ${id}`).not.toBeNull();
      expect(matchWithName!.instrumentId).toBe(id);
      expect(matchWithName!.matched).toBe(true);
      expect(matchWithName!.confidence).toBeGreaterThanOrEqual(0.8);

      // Detection WITHOUT filename (pure content sniffing)
      const matchContentOnly = detectInstrumentFile(sample.content);
      expect(matchContentOnly, `Expected content-only detection for ${id}`).not.toBeNull();
      expect(matchContentOnly!.instrumentId).toBe(id);
      expect(matchContentOnly!.confidence).toBeGreaterThanOrEqual(0.8);

      // Verify zero cross-misdetection: no OTHER adapter falsely claims higher or equal confidence
      for (const other of INSTRUMENT_ADAPTERS) {
        if (other.id === id) continue;
        const otherRes = other.detect(sample.content);
        expect(
          otherRes.matched,
          `Cross-misdetection: adapter "${other.id}" matched sample "${id}" (conf=${otherRes.confidence})`,
        ).toBe(false);
      }
    }
  });

  it('returns null for unrecognized generic text / CSV', () => {
    const genericCsv = 'x,y\n1,2\n3,4\n5,6\n';
    expect(detectInstrumentFile(genericCsv, 'generic.csv')).toBeNull();
    expect(() => importInstrumentToWorkspace(genericCsv, 'generic.csv')).toThrow(/Unable to auto-detect/i);
  });

  it('imports all 11 instrument samples with 0 DAG errors and publication-valid SVGs', () => {
    for (const id of ALL_11_IDS) {
      const sample = SAMPLE_INSTRUMENT_FILES[id];
      const imported = importInstrumentToWorkspace(sample.content, sample.filename);

      expect(imported.instrumentId).toBe(id);
      expect(imported.workspace.tables.some((t) => t.id === imported.primaryTableId)).toBe(true);
      expect(imported.workspace.plots.some((p) => p.id === imported.primaryPlotId)).toBe(true);
      if (imported.primaryLayoutId) {
        expect(imported.workspace.layouts.some((l) => l.id === imported.primaryLayoutId)).toBe(true);
      }

      renderAndAuditAllWorkspaceVisuals(imported.workspace);
    }
  });
});

describe('Seahorse XF Adapter (CSV & XLSX Mito Stress Test)', () => {
  it('parses Seahorse CSV with dashed Oligomycin/FCCP/Rot-AA lines, bioenergetic metrics, QC exclusion, and 2-panel Nature 2-col layout', () => {
    const res = importInstrumentToWorkspace(SAMPLE_SEAHORSE_CSV, 'seahorse_mito_stress.csv');
    expect(res.instrumentId).toBe('seahorse');
    expect(res.category).toBe('metabolism');
    expect(res.autoExcludedCount).toBe(1);
    expect(res.primaryLayoutId).toBe('layout-seahorse-mito');

    // Non-destructive exclusion recorded on OCR table
    const ocrTable = res.workspace.tables.find((t) => t.id === 'tbl-seahorse-ocr');
    expect(ocrTable?.kind).toBe('xy');
    expect(ocrTable?.exclusions.filter((e) => e.active)).toHaveLength(1);
    expect(ocrTable?.exclusions[0].source).toBe('manual');

    // Derived Bioenergetic Metrics Grouped table
    const metricsTable = res.workspace.tables.find((t) => t.id === 'tbl-seahorse-metrics') as GroupedTable;
    expect(metricsTable).toBeDefined();
    expect(metricsTable.kind).toBe('grouped');
    expect(metricsTable.rowLabels).toEqual(['Basal', 'ATP-Linked', 'Maximal', 'Spare Capacity']);
    expect(metricsTable.groups.map((g) => g.name)).toEqual(['Vehicle', 'Metformin 2 mM', 'PGC-1a OE']);

    // Verify scientific ordering: PGC-1a OE > Vehicle > Metformin 2 mM for Maximal OCR (row 2)
    const meanRow = (grpIdx: number, rowIdx: number) => {
      const vals = metricsTable.groups[grpIdx].subcolumns
        .map((sc) => sc[rowIdx])
        .filter((v): v is number => typeof v === 'number');
      return vals.reduce((a, b) => a + b, 0) / vals.length;
    };
    const vehMax = meanRow(0, 2);
    const metMax = meanRow(1, 2);
    const pgcMax = meanRow(2, 2);
    expect(pgcMax).toBeGreaterThan(vehMax);
    expect(vehMax).toBeGreaterThan(metMax);

    // Verify dashed vertical injection reference lines & 2-panel Nature 2-col layout
    const ocrPlot = res.workspace.plots.find((p) => p.id === 'plot-seahorse-ocr')!;
    expect(ocrPlot.referenceLines.map((rl) => rl.label)).toEqual(['Oligomycin', 'FCCP', 'Rot/AA']);
    expect(ocrPlot.referenceLines.every((rl) => rl.axis === 'x')).toBe(true);

    const layout = res.workspace.layouts.find((l) => l.id === 'layout-seahorse-mito')!;
    expect(layout.journalPreset).toBe('nature-2col');
    expect(layout.widthMm).toBe(183);
    expect(layout.panels).toHaveLength(2);

    const { plotSvgs, layoutSvgs } = renderAndAuditAllWorkspaceVisuals(res.workspace);
    const ocrSvg = plotSvgs.get('plot-seahorse-ocr')!;
    expect(ocrSvg).toContain('Oligomycin');
    expect(ocrSvg).toContain('FCCP');
    expect(ocrSvg).toContain('Rot/AA');
    expect(ocrSvg).toContain('data-role="reference-line"');

    const layoutSvg = layoutSvgs.get('layout-seahorse-mito')!;
    expect(layoutSvg).toContain('width="183mm"');
  });

  it('auto-detects and parses binary OOXML .xlsx Seahorse Wave Rate workbooks', () => {
    const csvRows = parseRfc4180(SAMPLE_SEAHORSE_CSV, ',');
    const xlsxRows = csvRows.map((row) =>
      row.map((cell) => {
        const trimmed = cell.trim();
        if (trimmed === '') return null;
        const n = Number(trimmed);
        return Number.isFinite(n) ? n : trimmed;
      }),
    );

    const xlsxBytes = writeXlsxWorkbook({
      sheets: [
        {
          name: 'Assay Configuration',
          rows: [
            ['Assay Name', 'Mito Stress XFe96 Workbook'],
            ['Instrument', 'Seahorse XFe96'],
          ],
        },
        {
          name: 'Rate',
          rows: xlsxRows,
        },
      ],
    });

    const detected = detectInstrumentFile(xlsxBytes, 'seahorse_wave_export.xlsx');
    expect(detected).not.toBeNull();
    expect(detected!.instrumentId).toBe('seahorse');
    expect(detected!.confidence).toBeGreaterThanOrEqual(0.9);

    const res = importInstrumentToWorkspace(xlsxBytes, 'seahorse_wave_export.xlsx');
    expect(res.instrumentId).toBe('seahorse');
    expect(res.primaryLayoutId).toBe('layout-seahorse-mito');
    expect(res.autoExcludedCount).toBe(1);
    renderAndAuditAllWorkspaceVisuals(res.workspace);
  });
});

describe('Incucyte Live-Cell Adapter', () => {
  it('parses confluence time-course, excludes Out of Focus non-destructively, and converges logistic growth curve fit', () => {
    const res = importInstrumentToWorkspace(SAMPLE_INCUCYTE_TXT, 'incucyte_confluence_72h.txt');
    expect(res.instrumentId).toBe('incucyte');
    expect(res.category).toBe('live_cell');
    expect(res.autoExcludedCount).toBe(1);

    const xyTable = res.workspace.tables[0];
    expect(xyTable.kind).toBe('xy');
    expect(xyTable.exclusions.filter((e) => e.active)).toHaveLength(1);
    expect(xyTable.exclusions[0].reason).toMatch(/Out of Focus/i);

    // Check logistic_growth nonlinear regression fit convergence
    const evalRes = evaluateWorkspace(res.workspace);
    expect(evalRes.errors).toEqual({});
    const nlFit = evalRes.snapshot.results['an-incucyte-logistic'] as NonlinearRegressionResult;
    expect(nlFit).toBeDefined();
    expect(nlFit.kind).toBe('nonlinear_regression');
    expect(nlFit.equationId).toBe('logistic_growth');
    expect(nlFit.fits).toHaveLength(3);
    for (const fit of nlFit.fits) {
      expect(fit.converged).toBe(true);
      expect(fit.rSquared).toBeGreaterThan(0.98);
      expect(fit.curvePoints.length).toBeGreaterThan(10);
    }

    const { plotSvgs } = renderAndAuditAllWorkspaceVisuals(res.workspace);
    const svg = plotSvgs.get('plot-incucyte-growth')!;
    expect(svg).toContain('data-role="fit-curve"');
    expect(svg).toContain('Elapsed Time (h)');
    expect(svg).toContain('Confluence (%)');
  });
});

describe('BMG LABTECH CLARIOstar / PHERAstar Adapter', () => {
  it('parses plate matrix with Content block, auto-excludes OVER and ***** markers, and renders points_mean_sd', () => {
    const res = importInstrumentToWorkspace(SAMPLE_BMG_CSV, 'bmg_clariostar_elisa.csv');
    expect(res.instrumentId).toBe('bmg');
    expect(res.category).toBe('plate_reader');
    expect(res.autoExcludedCount).toBe(2);

    const tbl = res.workspace.tables[0] as GroupedTable;
    expect(tbl.kind).toBe('grouped');
    expect(tbl.exclusions.filter((e) => e.active)).toHaveLength(2);
    expect(tbl.exclusions.map((e) => e.ruleDetail).join(' ')).toContain('OVER');
    expect(tbl.exclusions.map((e) => e.ruleDetail).join(' ')).toContain('*****');

    const plot = res.workspace.plots[0];
    expect(plot.representation).toBe('points_mean_sd');
    renderAndAuditAllWorkspaceVisuals(res.workspace);
  });

  it('supports BMG MARS well-table CSV layout with OVRFLW exclusion', () => {
    const wellTableCsv = `User: Assay Scientist
Test Name: PHERAstar_HTRF_Plate2
Instrument: BMG LABTECH PHERAstar FSX
Chromatic: 665 nm

Well,Content,Raw Data (665 nm)
A01,Vehicle,1240
A02,Vehicle,1310
A03,Vehicle,1195
B01,Agonist 10 nM,4820
B02,Agonist 10 nM,5015
B03,Agonist 10 nM,4690
C01,Agonist 1 uM,12840
C02,Agonist 1 uM,OVRFLW
C03,Agonist 1 uM,13120
`;

    const det = detectInstrumentFile(wellTableCsv, 'pherastar_well_table.csv');
    expect(det).not.toBeNull();
    expect(det!.instrumentId).toBe('bmg');
    expect(det!.confidence).toBeGreaterThanOrEqual(0.9);

    const res = importInstrumentToWorkspace(wellTableCsv, 'pherastar_well_table.csv');
    expect(res.instrumentId).toBe('bmg');
    expect(res.autoExcludedCount).toBe(1);
    const tbl = res.workspace.tables[0] as GroupedTable;
    expect(tbl.groups.map((g) => g.name)).toEqual(['Vehicle', 'Agonist 10 nM', 'Agonist 1 uM']);
    renderAndAuditAllWorkspaceVisuals(res.workspace);
  });
});

describe('Nucleic-Acid QC, qPCR & Wrapped Plate-Reader Variant Coverage', () => {
  it('handles Qubit Out-of-Range exclusions non-destructively', () => {
    const res = importInstrumentToWorkspace(SAMPLE_QUBIT_CSV, 'qubit_dsdna.csv');
    expect(res.instrumentId).toBe('qubit');
    expect(res.autoExcludedCount).toBeGreaterThanOrEqual(1);
    renderAndAuditAllWorkspaceVisuals(res.workspace);
  });

  it('handles NanoDrop 2-panel layout with dashed 1.8 & 2.0 QC reference lines and purity warnings', () => {
    const res = importInstrumentToWorkspace(SAMPLE_NANODROP_TSV, 'nanodrop_rna.tsv');
    expect(res.instrumentId).toBe('nanodrop');
    expect(res.primaryLayoutId).toBeDefined();
    expect(res.warnings.length).toBeGreaterThanOrEqual(1);

    const { plotSvgs } = renderAndAuditAllWorkspaceVisuals(res.workspace);
    const allSvgText = [...plotSvgs.values()].join('\n');
    expect(allSvgText).toContain('data-role="reference-line"');
  });

  it('handles TapeStation RINe CSV, XML, and Electropherogram Trace CSV variants', () => {
    // 1. RINe Summary CSV
    const csvRes = importInstrumentToWorkspace(SAMPLE_TAPESTATION_CSV, 'tapestation_rna.csv');
    expect(csvRes.instrumentId).toBe('tapestation');
    expect(csvRes.autoExcludedCount).toBeGreaterThanOrEqual(1);
    renderAndAuditAllWorkspaceVisuals(csvRes.workspace);

    // 2. Electropherogram Trace CSV
    const traceDet = detectInstrumentFile(SAMPLE_TAPESTATION_TRACE_CSV, 'tapestation_trace.csv');
    expect(traceDet?.instrumentId).toBe('tapestation');
    expect(traceDet?.confidence).toBeGreaterThanOrEqual(0.8);
    const traceRes = importInstrumentToWorkspace(SAMPLE_TAPESTATION_TRACE_CSV, 'tapestation_trace.csv');
    expect(traceRes.workspace.plots[0].kind).toBe('xy');
    renderAndAuditAllWorkspaceVisuals(traceRes.workspace);

    // 3. TapeStation XML
    const xmlDet = detectInstrumentFile(SAMPLE_TAPESTATION_XML, 'tapestation_report.xml');
    expect(xmlDet?.instrumentId).toBe('tapestation');
    expect(xmlDet?.confidence).toBeGreaterThanOrEqual(0.8);
    const xmlRes = importInstrumentToWorkspace(SAMPLE_TAPESTATION_XML, 'tapestation_report.xml');
    renderAndAuditAllWorkspaceVisuals(xmlRes.workspace);
  });

  it('handles Bio-Rad CFX, Roche LightCycler 480, QuantStudio qPCR, and BioTek Gen5 OVRFLW', () => {
    const cfxRes = importInstrumentToWorkspace(SAMPLE_BIORAD_CFX_CSV, 'biorad_cfx.csv');
    expect(cfxRes.instrumentId).toBe('biorad_cfx');
    expect(cfxRes.autoExcludedCount).toBeGreaterThanOrEqual(1);
    renderAndAuditAllWorkspaceVisuals(cfxRes.workspace);

    const lcDet = detectInstrumentFile(SAMPLE_LIGHTCYCLER_CSV, 'lightcycler480.csv');
    expect(lcDet?.instrumentId).toBe('biorad_cfx');
    expect(lcDet?.confidence).toBeGreaterThanOrEqual(0.8);
    const lcRes = importInstrumentToWorkspace(SAMPLE_LIGHTCYCLER_CSV, 'lightcycler480.csv');
    renderAndAuditAllWorkspaceVisuals(lcRes.workspace);

    const qsRes = importInstrumentToWorkspace(
      SAMPLE_INSTRUMENT_FILES.quantstudio.content,
      SAMPLE_INSTRUMENT_FILES.quantstudio.filename,
    );
    expect(qsRes.instrumentId).toBe('quantstudio');
    expect(qsRes.autoExcludedCount).toBeGreaterThanOrEqual(1);
    renderAndAuditAllWorkspaceVisuals(qsRes.workspace);

    const gen5Res = importInstrumentToWorkspace(
      SAMPLE_INSTRUMENT_FILES.biotek_gen5.content,
      SAMPLE_INSTRUMENT_FILES.biotek_gen5.filename,
    );
    expect(gen5Res.instrumentId).toBe('biotek_gen5');
    expect(gen5Res.autoExcludedCount).toBe(1);
    renderAndAuditAllWorkspaceVisuals(gen5Res.workspace);
  });
});

describe('Real-World Format Quirk Hardening (Clean-Room Synthetic Regressions)', () => {
  it('parses European Incucyte ZOOM exports with decimal commas, Image N grouping, and empty column filtering', () => {
    const euroIncucyte = [
      'Asset Name\tSynthetic_Zoom_Run',
      'Metric\tPhase Object Confluence (Percent)',
      'Date Time\tElapsed\tB2, Image 1\tB2, Image 2\tC2, Image 1\tC2, Image 2\tD2, Image 1',
      '10.02.2026 08:00\t0\t10,25\t10,80\t9,90\t10,40\t',
      '10.02.2026 14:00\t6\t18,45\t19,10\t14,20\t14,85\t',
      '10.02.2026 20:00\t12\t33,60\t34,90\t21,15\t22,05\t',
      '11.02.2026 02:00\t18\t54,10\t55,80\t31,40\t32,60\t',
      '11.02.2026 08:00\t24\t72,85\t74,20\t42,75\t44,10\t',
      '11.02.2026 14:00\t30\t85,40\t86,90\t53,20\t54,80\t',
    ].join('\n');

    const det = detectInstrumentFile(euroIncucyte, 'zoom_confluence_eu.txt');
    expect(det).not.toBeNull();
    expect(det!.instrumentId).toBe('incucyte');
    expect(det!.confidence).toBeGreaterThanOrEqual(0.85);

    const res = importInstrumentToWorkspace(euroIncucyte, 'zoom_confluence_eu.txt');
    expect(res.instrumentId).toBe('incucyte');
    const tbl = res.workspace.tables[0];
    expect(tbl.kind).toBe('xy');
    if (tbl.kind === 'xy') {
      // B2 and C2 grouped from Image 1/2; empty D2 dropped cleanly
      expect(tbl.series.map((s) => s.name)).toEqual(['B2', 'C2']);
      expect(tbl.series[0].subcolumns[0][0]).toBeCloseTo(10.25, 2);
      expect(tbl.series[0].subcolumns[1][5]).toBeCloseTo(86.9, 2);
    }
    renderAndAuditAllWorkspaceVisuals(res.workspace);
  });

  it('prunes blank columns on partial 384-well BMG plate exports with zero NaN stats', () => {
    const partial384Bmg = [
      'User: Lab User',
      'Test Name: CLARIOstar_384_Partial',
      'Instrument: BMG LABTECH CLARIOstar',
      'Chromatic: 450 nm',
      '',
      'Raw Data (450 nm)',
      ',1,2,3,4,5,6,7,8',
      'A,0.112,0.428,1.105,OVER,,,,',
      'B,0.108,0.415,1.088,2.412,,,,',
      'C,0.115,0.436,1.124,2.385,,,,',
      'D,0.109,0.422,1.095,2.401,,,,',
    ].join('\n');

    const det = detectInstrumentFile(partial384Bmg, 'partial_384.csv');
    expect(det?.instrumentId).toBe('bmg');
    const res = importInstrumentToWorkspace(partial384Bmg, 'partial_384.csv');
    expect(res.autoExcludedCount).toBe(1);
    const tbl = res.workspace.tables[0] as GroupedTable;
    expect(tbl.groups).toHaveLength(4); // Empty cols 5..8 pruned cleanly
    renderAndAuditAllWorkspaceVisuals(res.workspace);
  });

  it('detects and parses modern BioTek Gen5 default Results TXT exports (without BioTek/Gen5/Read 1: strings)', () => {
    const modernGen5 = [
      'Software Version\t3.14.03',
      'Experiment File Path:\tC:\\Data\\Assay_Run01.xpt',
      'Protocol File Path:\tC:\\Protocols\\Absorbance_450.prt',
      'Plate Number\tPlate 1',
      'Reader Type:\tSynergy H1',
      'Procedure Details',
      '',
      'Results',
      '\t1\t2\t3\t4\t5\t6',
      'A\t0.105\t0.412\t1.240\tOVRFLW\t\t\tRead 1:450',
      'B\t0.109\t0.425\t1.265\t2.310\t\t\tRead 1:450',
      'C\t0.102\t0.398\t1.215\t2.285\t\t\tRead 1:450',
      'D\t0.107\t0.419\t1.252\t2.340\t\t\tRead 1:450',
    ].join('\n');

    const det = detectInstrumentFile(modernGen5, 'plate_results.txt');
    expect(det).not.toBeNull();
    expect(det!.instrumentId).toBe('biotek_gen5');
    expect(det!.confidence).toBeGreaterThanOrEqual(0.9);

    const res = importInstrumentToWorkspace(modernGen5, 'plate_results.txt');
    expect(res.instrumentId).toBe('biotek_gen5');
    expect(res.autoExcludedCount).toBe(1);
    const tbl = res.workspace.tables[0] as GroupedTable;
    expect(tbl.groups).toHaveLength(4); // Blank cols 5..6 pruned cleanly
    renderAndAuditAllWorkspaceVisuals(res.workspace);
  });

  it('parses SoftMax Pro TimeFormat exports with partial wells cleanly', () => {
    const timeFormatSoftMax = [
      '##BLOCKS= 1',
      'Plate:\tPlate1\t1.3\tTimeFormat\tEndpoint\tAbsorbance\tRaw\tFALSE\t1\t\t\t\t1\t450\t\t1\t8\t12',
      '\tTemperature(C)\tA1\tA2\tA3\tB1\tB2\tB3',
      '\t25.1\t0.118\t0.542\t1.410\t0.122\t0.558\t1.435',
      '~End',
    ].join('\n');

    const det = detectInstrumentFile(timeFormatSoftMax, 'softmax_timeformat.txt');
    expect(det?.instrumentId).toBe('softmax_pro');
    const res = importInstrumentToWorkspace(timeFormatSoftMax, 'softmax_timeformat.txt');
    expect(res.instrumentId).toBe('softmax_pro');
    renderAndAuditAllWorkspaceVisuals(res.workspace);
  });

  it('detects and parses native QuantStudio .xlsx exports with CRT column, Omit flags, and all-Undetermined NAC/NTC samples', () => {
    const qsBytes = writeXlsxWorkbook({
      sheets: [
        {
          name: 'Results',
          rows: [
            ['Instrument Type', 'QuantStudio 5 System'],
            ['Experiment Name', 'Synthetic_QS5_Run'],
            [],
            ['Well', 'Well Position', 'Sample Name', 'Target Name', 'Task', 'CRT', 'Omit'],
            [1, 'A1', 'Ctrl_1', 'GAPDH', 'UNKNOWN', 18.4, false],
            [2, 'A2', 'Ctrl_1', 'GAPDH', 'UNKNOWN', 18.5, false],
            [3, 'A3', 'Treat_1', 'GAPDH', 'UNKNOWN', 18.3, false],
            [4, 'A4', 'Treat_1', 'GAPDH', 'UNKNOWN', 18.6, false],
            [5, 'B1', 'Ctrl_1', 'GENE_A', 'UNKNOWN', 26.2, false],
            [6, 'B2', 'Ctrl_1', 'GENE_A', 'UNKNOWN', 26.4, false],
            [7, 'B3', 'Treat_1', 'GENE_A', 'UNKNOWN', 23.1, false],
            [8, 'B4', 'Treat_1', 'GENE_A', 'UNKNOWN', 23.3, false],
            [9, 'B5', 'Treat_1', 'GENE_A', 'UNKNOWN', 35.0, true],
            [10, 'C1', 'NAC', 'GENE_A', 'UNKNOWN', 'Undetermined', false],
            [11, 'C2', 'NTC', 'GENE_A', 'NTC', 'Undetermined', false],
          ],
        },
      ],
    });

    const det = detectInstrumentFile(qsBytes, 'qs5_results.xlsx');
    expect(det).not.toBeNull();
    expect(det!.instrumentId).toBe('quantstudio');
    expect(det!.confidence).toBeGreaterThanOrEqual(0.9);

    const res = importInstrumentToWorkspace(qsBytes, 'qs5_results.xlsx');
    expect(res.instrumentId).toBe('quantstudio');
    expect(res.autoExcludedCount).toBeGreaterThanOrEqual(1);
    renderAndAuditAllWorkspaceVisuals(res.workspace);
  });

  it('detects and parses native Tecan .xlsx kinetic and SparkControl matrix workbooks with blank columns', () => {
    const tecanKineticBytes = writeXlsxWorkbook({
      sheets: [
        {
          name: 'Sheet1',
          rows: [
            ['Application:', 'Tecan i-control 2.0'],
            ['Device:', 'Infinite 200Pro'],
            ['Measurement wavelength:', '600 nm'],
            [],
            ['Cycle Nr.', 'Time [s]', 'Temp. [C]', 'A1', 'A2', 'B1', 'B2'],
            [1, 0, 37.0, 0.082, 0.085, 0.080, 0.084],
            [2, 600, 37.0, 0.145, 0.152, 0.118, 0.122],
            [3, 1200, 37.0, 0.312, 0.324, 0.195, 0.204],
            [4, 1800, 37.0, 0.628, 0.641, 0.340, 0.352],
          ],
        },
      ],
    });

    const detKin = detectInstrumentFile(tecanKineticBytes, 'tecan_kinetic.xlsx');
    expect(detKin).not.toBeNull();
    expect(detKin!.instrumentId).toBe('tecan_magellan');
    expect(detKin!.confidence).toBeGreaterThanOrEqual(0.9);

    const resKin = importInstrumentToWorkspace(tecanKineticBytes, 'tecan_kinetic.xlsx');
    expect(resKin.instrumentId).toBe('tecan_magellan');
    renderAndAuditAllWorkspaceVisuals(resKin.workspace);

    const tecanMatrixBytes = writeXlsxWorkbook({
      sheets: [
        {
          name: 'Plate1',
          rows: [
            ['Application:', 'SparkControl 3.1'],
            ['Wavelength:', '450 nm'],
            ['<>', 1, 2, 3, 4],
            ['A', 0.12, 0.45, null, null],
            ['B', 0.14, 0.48, null, null],
            ['C', 0.11, 0.43, null, null],
          ],
        },
      ],
    });

    const detMat = detectInstrumentFile(tecanMatrixBytes, 'spark_matrix.xlsx');
    expect(detMat?.instrumentId).toBe('tecan_magellan');
    const resMat = importInstrumentToWorkspace(tecanMatrixBytes, 'spark_matrix.xlsx');
    const matTbl = resMat.workspace.tables[0] as GroupedTable;
    expect(matTbl.groups).toHaveLength(2); // Blank cols 3..4 pruned cleanly
    renderAndAuditAllWorkspaceVisuals(resMat.workspace);
  });
});
