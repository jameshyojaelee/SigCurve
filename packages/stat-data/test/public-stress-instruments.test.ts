import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  buildLayoutScene,
  buildPlotScene,
  evaluateWorkspace,
} from '@sigcurve/stat-core';
import type {
  AnalysisResult,
  ColumnTable,
  GroupedTable,
  XYTable,
} from '@sigcurve/stat-core/schema';
import {
  auditPublicationSvg,
  detectInstrumentFile,
  exportSceneToSvg,
  importInstrumentToWorkspace,
  parseBiotekGen5,
  parseSoftMaxPro,
  parseXml,
  readXlsxSheetNames,
  readXlsxWorkbook,
  writeXlsxWorkbook,
} from '../src/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const STRESS_DATASETS_DIR = path.join(
  REPO_ROOT,
  'test-results',
  'public-stress',
  'bench-instr',
  'datasets',
);

function loadRealDataset(filename: string): Uint8Array | null {
  const full = path.join(STRESS_DATASETS_DIR, filename);
  if (!existsSync(full)) return null;
  return new Uint8Array(readFileSync(full));
}

function assertCleanWorkspaceAndSvg(
  imported: ReturnType<typeof importInstrumentToWorkspace>,
): void {
  const ws = imported.workspace;
  const evalRes = evaluateWorkspace(ws);
  expect(evalRes.errors).toEqual({});

  const evaluatedWs = { ...ws, computedSnapshot: evalRes.snapshot };
  const layout = imported.primaryLayoutId
    ? evaluatedWs.layouts.find((l) => l.id === imported.primaryLayoutId)
    : evaluatedWs.layouts[0];

  let svg = '';
  if (layout) {
    svg = exportSceneToSvg(buildLayoutScene(layout, evaluatedWs));
  } else {
    const plot =
      evaluatedWs.plots.find((p) => p.id === imported.primaryPlotId) ??
      evaluatedWs.plots[0];
    expect(plot).toBeDefined();
    const tbl =
      evalRes.resolvedTables[plot.sourceId] ??
      evaluatedWs.tables.find((t) => t.id === plot.sourceId);
    expect(tbl).toBeDefined();
    const linked: AnalysisResult[] = plot.analysisIds
      .map((id) => evalRes.snapshot.results[id])
      .filter((r): r is AnalysisResult => Boolean(r));
    svg = exportSceneToSvg(buildPlotScene(plot, tbl!, linked));
  }

  const audit = auditPublicationSvg(svg);
  expect(audit.valid, `SVG audit failed: ${audit.warnings.join('; ')}`).toBe(true);
  expect(audit.viewBoxOverflowCount).toBe(0);
  expect(audit.clippedTextCount).toBe(0);
  expect(svg).not.toMatch(/\bNaN\b|\bInfinity\b/);
}

// ============================================================================
// INTEROP-02: Huge multi-sheet XLSX (>500k XML nodes) & Seahorse Wave .xlsx
// ============================================================================

describe('INTEROP-02: Streaming XLSX sheetData, selective sheet reading & Seahorse Wave .xlsx', () => {
  it('parses a synthetic Seahorse Wave .xlsx whose Raw sheet exceeds 500k XML nodes while keeping XML security guards intact', () => {
    // Build a workbook with a Raw sheet of 15,000 rows x 18 cols = 270,000 cells (>555,000 XML elements!)
    const rawRowsXml: string[] = [];
    for (let r = 1; r <= 15_000; r++) {
      let cells = '';
      for (let c = 0; c < 18; c++) {
        cells += `<c><v>${(r + c * 0.1).toFixed(1)}</v></c>`;
      }
      rawRowsXml.push(`<row r="${r}">${cells}</row>`);
    }
    const rawSheetXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      rawRowsXml.join('') +
      '</sheetData></worksheet>';

    // Confirm rawSheetXml genuinely exceeds parseXml() 500k node cap
    expect(() => parseXml(rawSheetXml)).toThrow(/maximum node limit/i);

    const rateRows: Array<Array<string | number>> = [
      ['Measurement', 'Well', 'Group', 'Time', 'OCR', 'ECAR'],
    ];
    const phaseOcr = [110, 108, 106, 35, 34, 33, 200, 205, 195, 16, 15, 15];
    for (let m = 1; m <= 12; m++) {
      const t = Number((1.3 + (m - 1) * 6.5).toFixed(1));
      rateRows.push([m, 'A01', 'Background', t, 0.5, 0.2]);
      rateRows.push([m, 'B01', 'Vehicle', t, phaseOcr[m - 1], 24 + m]);
      rateRows.push([m, 'B02', 'Vehicle', t, phaseOcr[m - 1] + 4, 25 + m]);
      rateRows.push([m, 'C01', 'Treated', t, phaseOcr[m - 1] * 1.25, 22 + m]);
      rateRows.push([m, 'C02', 'Treated', t, phaseOcr[m - 1] * 1.28, 23 + m]);
    }

    const baseXlsx = writeXlsxWorkbook({
      sheets: [
        {
          name: 'Assay Configuration',
          rows: [
            ['Assay Name', 'Synthetic_PBMC_Wave_Stress'],
            ['Port A', 'Oligomycin'],
            ['Port B', 'FCCP'],
            ['Port C', 'Rot/AA'],
          ],
        },
        { name: 'Rate', rows: rateRows },
        { name: 'Raw', rows: [['placeholder']] },
      ],
    });

    // Inject the massive >555k-node Raw sheet XML into sheet3.xml
    const entries = zipSync(
      {
        ...Object.fromEntries(
          Object.entries(
            (() => {
              // Reuse generated archive files via read + rewrite with raw sheet3
              const wb = readXlsxWorkbook(baseXlsx);
              expect(wb.sheets.map((s) => s.name)).toEqual(['Assay Configuration', 'Rate', 'Raw']);
              return {};
            })(),
          ),
        ),
        'xl/workbook.xml': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<sheets>' +
            '<sheet name="Assay Configuration" sheetId="1" r:id="rId1"/>' +
            '<sheet name="Rate" sheetId="2" r:id="rId2"/>' +
            '<sheet name="Raw" sheetId="3" r:id="rId3"/>' +
            '</sheets></workbook>',
        ),
        'xl/_rels/workbook.xml.rels': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
            '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>' +
            '</Relationships>',
        ),
        'xl/worksheets/sheet1.xml': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
            '<row r="1"><c r="A1" t="inlineStr"><is><t>Assay Name</t></is></c><c r="B1" t="inlineStr"><is><t>Synthetic_PBMC_Wave_Stress</t></is></c></row>' +
            '<row r="2"><c r="A2" t="inlineStr"><is><t>Port A</t></is></c><c r="B2" t="inlineStr"><is><t>Oligomycin</t></is></c></row>' +
            '<row r="3"><c r="A3" t="inlineStr"><is><t>Port B</t></is></c><c r="B3" t="inlineStr"><is><t>FCCP</t></is></c></row>' +
            '<row r="4"><c r="A4" t="inlineStr"><is><t>Port C</t></is></c><c r="B4" t="inlineStr"><is><t>Rot/AA</t></is></c></row>' +
            '</sheetData></worksheet>',
        ),
        'xl/worksheets/sheet2.xml': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
            rateRows
              .map(
                (row, rIdx) =>
                  `<row r="${rIdx + 1}">` +
                  row
                    .map((val, cIdx) => {
                      const col = String.fromCharCode(65 + cIdx);
                      return typeof val === 'number'
                        ? `<c r="${col}${rIdx + 1}"><v>${val}</v></c>`
                        : `<c r="${col}${rIdx + 1}" t="inlineStr"><is><t>${val}</t></is></c>`;
                    })
                    .join('') +
                  '</row>',
              )
              .join('') +
            '</sheetData></worksheet>',
        ),
        'xl/worksheets/sheet3.xml': strToU8(rawSheetXml),
      },
      { level: 1 },
    );

    // 1. Sheet names & selective reading work cleanly
    expect(readXlsxSheetNames(entries)).toEqual(['Assay Configuration', 'Rate', 'Raw']);
    const skipped = readXlsxWorkbook(entries, { skipSheets: [/^raw$/i] });
    expect(skipped.sheets.map((s) => s.name)).toEqual(['Assay Configuration', 'Rate']);

    const limited = readXlsxWorkbook(entries, {
      sheetFilter: (name) => name === 'Raw',
      maxRows: 5,
    });
    expect(limited.sheets).toHaveLength(1);
    expect(limited.sheets[0].rows).toHaveLength(5);

    // 2. Full unfiltered readXlsxWorkbook succeeds on >555k-node Raw sheet without hitting DOM cap
    const full = readXlsxWorkbook(entries);
    expect(full.sheets).toHaveLength(3);
    expect(full.sheets[2].rows).toHaveLength(15_000);
    expect(full.sheets[2].rows[0][0]).toBeCloseTo(1.0, 5);
    expect(full.sheets[2].rows[14_999][17]).toBeCloseTo(15001.7, 5);

    // 3. Seahorse auto-detection & import succeed cleanly (with and without filename)
    const detWithName = detectInstrumentFile(entries, 'huge_seahorse_wave.xlsx');
    const detNoName = detectInstrumentFile(entries);
    expect(detWithName?.instrumentId).toBe('seahorse');
    expect(detNoName?.instrumentId).toBe('seahorse');

    const imported = importInstrumentToWorkspace(entries, 'huge_seahorse_wave.xlsx');
    expect(imported.instrumentId).toBe('seahorse');
    expect(imported.primaryLayoutId).toBe('layout-seahorse-mito');
    assertCleanWorkspaceAndSvg(imported);
  });

  it('still blocks XXE DOCTYPE/ENTITY and excessive nesting depth inside worksheet XML', () => {
    const xxeXlsx = zipSync({
      'xl/workbook.xml': strToU8(
        '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><worksheet><sheetData><row r="1"><c r="A1"><v>&xxe;</v></c></row></sheetData></worksheet>',
      ),
    });
    expect(() => readXlsxWorkbook(xxeXlsx)).toThrow(/XXE protection/i);

    const deepWorksheetXlsx = zipSync({
      'xl/workbook.xml': strToU8(
        '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        `<worksheet>${'<a>'.repeat(200)}x${'</a>'.repeat(200)}</worksheet>`,
      ),
    });
    expect(() => readXlsxWorkbook(deepWorksheetXlsx)).toThrow(/nesting depth/i);
  });

  it('parses real Agilent Seahorse XFe96 Wave PBMC .xlsx workbook when present', () => {
    const bytes = loadRealDataset('20191219_SciRep_PBMCs_donor_A.xlsx');
    if (!bytes) return;

    expect(detectInstrumentFile(bytes, '20191219_SciRep_PBMCs_donor_A.xlsx')?.instrumentId).toBe(
      'seahorse',
    );
    expect(detectInstrumentFile(bytes)?.instrumentId).toBe('seahorse');

    const imported = importInstrumentToWorkspace(bytes, '20191219_SciRep_PBMCs_donor_A.xlsx');
    expect(imported.instrumentId).toBe('seahorse');
    assertCleanWorkspaceAndSvg(imported);

    // Full unfiltered readXlsxWorkbook also handles all 14 sheets including 13,825-row Raw sheet
    const wb = readXlsxWorkbook(bytes);
    expect(wb.sheets).toHaveLength(14);
    const rawSheet = wb.sheets.find((s) => s.name === 'Raw');
    expect(rawSheet?.rows.length).toBeGreaterThan(13_000);
  });
});

// ============================================================================
// INTEROP-03: SoftMax Pro PlateFormat Reduced-matrix & repeated-header guard
// ============================================================================

describe('INTEROP-03: SoftMax Pro PlateFormat boundary termination', () => {
  it('stops Raw plate accumulation at blank line / repeated [1..12] header / Reduced without creating Rows I..Q', () => {
    const cols = Array.from({ length: 12 }, (_, i) => String(i + 1)).join('\t');
    const makeRows = (offset: number) =>
      Array.from({ length: 8 }, (_, r) => {
        const vals = Array.from({ length: 12 }, (_, c) => (offset + r * 0.1 + c * 0.01).toFixed(3));
        return `${r === 0 ? '\t25.0' : '\t'}\t${vals.join('\t')}`;
      });

    const smpEndpoint = [
      '##BLOCKS= 2',
      'Plate:\tPlate01\t1.3\tPlateFormat\tEndpoint\tAbsorbance\tRaw\tFALSE\t1\t\t\t\t\t\t1\t450 \t1\t12\t96\t1\t8',
      `\tTemperature(°C)\t${cols}`,
      ...makeRows(0.1),
      '',
      `\t\t${cols}`,
      ...makeRows(0.1),
      '~End',
      'Plate:\tPlate02\t1.3\tPlateFormat\tEndpoint\tAbsorbance\tRaw\tFALSE\t1\t\t\t\t\t\t1\t450 \t1\t12\t96\t1\t8',
      `\tTemperature(°C)\t${cols}`,
      ...makeRows(0.2),
      'Reduced',
      `\t\t${cols}`,
      ...makeRows(0.2),
      '~End',
    ].join('\n');

    const parsed = parseSoftMaxPro(smpEndpoint);
    expect(parsed.reads).toHaveLength(2);
    expect(parsed.reads![0].rowLabels).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
    expect(parsed.reads![0].colLabels).toHaveLength(12);
    expect(parsed.reads![1].rowLabels).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);

    const imported = importInstrumentToWorkspace(smpEndpoint, 'softmax_reduced.txt');
    const tbl = imported.workspace.tables[0] as GroupedTable;
    expect(tbl.subcolumnCount).toBe(8);
    assertCleanWorkspaceAndSvg(imported);
  });

  it('handles SoftMax Pro Kinetic PlateFormat timepoints without concatenating trailing Reduced header', () => {
    const smpKinetic = [
      '##BLOCKS= 1',
      'Plate:\tPlate1\t1.3\tPlateFormat\tKinetic\tFluorescence\tFALSE\tRaw\tFALSE\t3\t180\t90\t\t\t\t2\t525 525\t1\t3\t6',
      '\tTemperature(°C)\t1\t2\t3\t\t1\t2\t3',
      '00:00:00\t35\t0.1\t0.2\t0.3\t\t0.05\t0.1\t0.15',
      '\t\t0.11\t0.21\t0.31\t\t0.06\t0.11\t0.16',
      '',
      '00:01:30\t35\t10.5\t20.5\t30.5\t\t5.2\t10.2\t15.2',
      '\t\t11.0\t21.0\t31.0\t\t5.5\t10.5\t15.5',
      '',
      '\t\t1\t2\t3',
      '\t\t0.34\t0.20\t0.11',
      '\t\t0.36\t0.21\t0.12',
      '~End',
    ].join('\n');

    const parsed = parseSoftMaxPro(smpKinetic);
    expect(parsed.reads).toHaveLength(2);
    expect(parsed.reads![0].rowLabels).toEqual(['A', 'B']);
    expect(parsed.reads![1].rowLabels).toEqual(['A', 'B']);
    expect(parsed.reads![1].matrix[0][0]).toBeCloseTo(10.5, 4);
    expect(parsed.reads![1].matrix[0][5]).toBeCloseTo(15.2, 4);

    const imported = importInstrumentToWorkspace(smpKinetic, 'fl_kinetic.txt');
    const tbl = imported.workspace.tables[0] as GroupedTable;
    expect(tbl.subcolumnCount).toBe(2);
    expect(tbl.rowLabels).toEqual(['Plate1 (00:00:00)', 'Plate1 (00:01:30)']);
    assertCleanWorkspaceAndSvg(imported);
  });

  it('parses real SoftMax Pro endpoint & kinetic files without row corruption when present', () => {
    for (const [fn, expectedMaxRows] of [
      ['MD_SMP_absorbance_endpoint_example01.txt', 8],
      ['fl_kinetic_plates.txt', 2],
    ] as const) {
      const bytes = loadRealDataset(fn);
      if (!bytes) continue;

      const imported = importInstrumentToWorkspace(bytes, fn);
      expect(imported.instrumentId).toBe('softmax_pro');
      const grp = imported.workspace.tables.find((t) => t.kind === 'grouped') as GroupedTable;
      expect(grp).toBeDefined();
      expect(grp.subcolumnCount).toBeLessThanOrEqual(expectedMaxRows);
      // Confirm no subcolumn row contains literal [1, 2, 3] header sequence
      for (let r = 0; r < grp.subcolumnCount; r++) {
        const firstThree = grp.groups.slice(0, 3).map((g) => g.subcolumns[r]?.[0]);
        expect(firstThree).not.toEqual([1, 2, 3]);
      }
      assertCleanWorkspaceAndSvg(imported);
    }
  });
});

// ============================================================================
// INTEROP-07: BioTek Gen5 kinetic time-series table preservation
// ============================================================================

describe('INTEROP-07: BioTek Gen5 kinetic time-series parser', () => {
  it('parses BioTek Gen5 kinetic OD600 time-series table, skips empty 0:00:00 rows, and preserves trailing Results', () => {
    const wells = [
      'A1', 'A2', 'A3', 'A4', 'A5', 'A6',
      'B1', 'B2', 'B3', 'B4', 'B5', 'B6',
      'C1', 'C2', 'C3', 'C4', 'C5', 'C6',
      'D1', 'D2', 'D3', 'D4', 'D5', 'D6',
    ];
    const kineticRows: string[] = [];
    for (let t = 0; t < 20; t++) {
      const totalMin = t * 4;
      const hh = Math.floor(totalMin / 60);
      const mm = String(totalMin % 60).padStart(2, '0');
      const vals = wells.map((_, wi) => (0.05 + t * 0.02 + wi * 0.001).toFixed(3));
      kineticRows.push(`${hh}:${mm}:22\t30.0\t${vals.join('\t')}`);
    }
    const gen5Kinetic = [
      'Software Version\t3.0.1',
      'Protocol File Path:\tDB:\\USER\\growth_curve.prt',
      'Plate Number\tPlate 1',
      'Procedure Details',
      'Start Kinetic\tRuntime 66:35:00 (HH:MM:SS), Interval 0:04:00, 999 Reads',
      'End Kinetic',
      '',
      '600',
      '',
      `Time\tT° 600\t${wells.join('\t')}`,
      ...kineticRows,
      '0:00:00',
      '0:00:00',
      '0:00:00',
      '',
      'Results',
      '\t1\t2\t3\t4\t5\t6',
      'A\t0.750\t0.500\t3.825\t3.150\t5.300\t3.700\tMax V [600]',
      '\t1.000\t1.000\t1.000\t1.000\t1.000\t1.000\tR-Squared [600]',
      '\t10:08:22\t0:20:22\t21:32:38\t?????\t31:45:55\t32:08:30\tLagtime [600]',
    ].join('\n');

    const parsed = parseBiotekGen5(gen5Kinetic);
    const xy = parsed.tables.find((t) => t.kind === 'xy') as XYTable;
    expect(xy).toBeDefined();
    expect(xy.xValues).toHaveLength(20);
    expect(xy.series).toHaveLength(4); // Rows A..D
    expect(xy.subcolumnCount).toBe(6); // 6 cols per row -> 480 total measurements preserved
    expect(xy.series[0].subcolumns[0][0]).toBeCloseTo(0.05, 5);
    expect(xy.series[3].subcolumns[5][19]).toBeCloseTo(0.05 + 19 * 0.02 + 23 * 0.001, 5);
    expect(parsed.overflowWells.some((w) => w.rawToken === '?????')).toBe(true);

    const imported = importInstrumentToWorkspace(gen5Kinetic, 'growth_curve.txt');
    expect(imported.instrumentId).toBe('biotek_gen5');
    expect(imported.workspace.tables[0].kind).toBe('xy');
    expect((imported.workspace.tables[0] as XYTable).xValues).toHaveLength(20);
    expect(imported.workspace.tables.length).toBeGreaterThanOrEqual(2);
    assertCleanWorkspaceAndSvg(imported);
  });

  it('preserves all 20 kinetic timepoints x 24 wells in real BioTek Gen5 growth curve export when present', () => {
    const bytes = loadRealDataset('kinetic_helper_gene_growth_curve.txt');
    if (!bytes) return;

    const imported = importInstrumentToWorkspace(bytes, 'kinetic_helper_gene_growth_curve.txt');
    expect(imported.instrumentId).toBe('biotek_gen5');
    const xy = imported.workspace.tables.find((t) => t.kind === 'xy') as XYTable;
    expect(xy).toBeDefined();
    expect(xy.xValues).toHaveLength(20);
    let finiteValues = 0;
    for (const s of xy.series) {
      for (const sc of s.subcolumns) {
        for (const v of sc) {
          if (typeof v === 'number' && Number.isFinite(v)) finiteValues++;
        }
      }
    }
    expect(finiteValues).toBe(480);
    assertCleanWorkspaceAndSvg(imported);
  });
});

// ============================================================================
// INTEROP-09: Native .xlsx support for Qubit 4, NanoDrop One & BMG SMART Control
// ============================================================================

describe('INTEROP-09: Native .xlsx support in Qubit, NanoDrop & BMG adapters', () => {
  it('auto-detects and parses native Qubit 4 .xlsx with repeated Units columns cleanly', () => {
    const qubitXlsx = writeXlsxWorkbook({
      sheets: [
        {
          name: 'QubitData_13-12-2023',
          rows: [
            [
              'Run ID',
              'Assay Name',
              'Test Name',
              'Qubit® tube conc.',
              'Units',
              'Original sample conc.',
              'Units',
              'Sample Volume (µL)',
              'Dilution Factor',
              'Std 1 RFU',
              'Std 2 RFU',
            ],
            [45272, '1x dsDNA High Sensitivity', 'Ctrl_1', 30.4, 'ng/mL', 6.08, 'ng/µL', 1, 200, 49.4, 21133.1],
            [45272, '1x dsDNA High Sensitivity', 'Ctrl_2', 35.0, 'ng/mL', 7.0, 'ng/µL', 1, 200, 49.4, 21133.1],
            [45272, '1x dsDNA High Sensitivity', 'Treat_1', 560, 'ng/mL', 112, 'ng/µL', 1, 200, 49.4, 21133.1],
            [45272, '1x dsDNA High Sensitivity', 'Treat_2', 600, 'ng/mL', 120, 'ng/µL', 1, 200, 49.4, 21133.1],
          ],
        },
      ],
    });

    expect(detectInstrumentFile(qubitXlsx, 'qubit4_run.xlsx')?.instrumentId).toBe('qubit');
    expect(detectInstrumentFile(qubitXlsx)?.instrumentId).toBe('qubit');

    const imported = importInstrumentToWorkspace(qubitXlsx, 'qubit4_run.xlsx');
    expect(imported.instrumentId).toBe('qubit');
    const tbl = imported.workspace.tables[0] as ColumnTable;
    expect(tbl.yUnits).toBe('ng/µL');
    // Must use Original sample conc. adjacent unit (ng/µL), NOT tube conc. unit (ng/mL)!
    expect(tbl.columns[0].values).toEqual([6.08, 7]);
    expect(tbl.columns[1].values).toEqual([112, 120]);
    assertCleanWorkspaceAndSvg(imported);
  });

  it('auto-detects and parses native NanoDrop One .xlsx into 2-panel Concentration + Purity workspace', () => {
    const nanodropXlsx = writeXlsxWorkbook({
      sheets: [
        {
          name: 'dsDNA 7_19_2023',
          rows: [
            ['Date', 'Sample Name', 'Nucleic Acid(ng/uL)', 'A260/A280', 'A260/A230', 'A260', 'A280'],
            ['7/19/2023', 'PrepA_1', 715.462, 1.882, 1.954, 14.309, 7.601],
            ['7/19/2023', 'PrepA_2', 856.375, 1.908, 2.086, 17.128, 8.975],
            ['7/19/2023', 'PrepB_1', 1140.574, 1.914, 2.151, 22.811, 11.917],
            ['7/19/2023', 'PrepB_2', 1173.866, 1.907, 2.064, 23.477, 12.31],
          ],
        },
      ],
    });

    expect(detectInstrumentFile(nanodropXlsx, 'nanodrop_one.xlsx')?.instrumentId).toBe('nanodrop');
    expect(detectInstrumentFile(nanodropXlsx)?.instrumentId).toBe('nanodrop');

    const imported = importInstrumentToWorkspace(nanodropXlsx, 'nanodrop_one.xlsx');
    expect(imported.instrumentId).toBe('nanodrop');
    expect(imported.primaryLayoutId).toBe('layout-nanodrop-qc');
    const conc = imported.workspace.tables[0] as ColumnTable;
    expect(conc.columns[0].values[0]).toBeCloseTo(715.462, 3);
    assertCleanWorkspaceAndSvg(imported);
  });

  it('auto-detects and parses native BMG SMART Control .xlsx (microplate & transposed well table)', () => {
    const bmgXlsx = writeXlsxWorkbook({
      sheets: [
        {
          name: 'Microplate End point',
          rows: [
            ['User: user'],
            ['Path: C:\\Program Files (x86)\\BMG\\SMART Control\\user\\Data'],
            ['Test ID: 9'],
            ['Test Name: Quant-iT_96 Pico/RiboGreen'],
            ['ID1: Plate 3'],
            ['Fluorescence (FI)'],
            [],
            [null, '1. Layout'],
            [null, 1, 2, 3, 4],
            ['A', 'S1', 'S1', 'X1', 'X1'],
            ['B', 'S2', 'S2', 'X2', 'X2'],
            [],
            [null, '2. Standard Concentrations in ng/mL'],
            [null, 1, 2, 3, 4],
            ['A', 1000, 1000, null, null],
            ['B', 250, 250, null, null],
            [],
            [null, '3. Dilutions'],
            [null, 1, 2, 3, 4],
            ['A', 1, 1, 500, 500],
            ['B', 1, 1, 1000, 1000],
            [],
            [null, '4. Raw Data (480-14/520-30)'],
            [null, 1, 2, 3, 4],
            ['A', 4180171, 4192572, 141150, 140118],
            ['B', 936573, 948872, 139209, 138340],
            [],
            [null, '5. Blank corrected based on Raw Data (480-14/520-30)'],
            [null, 1, 2, 3, 4],
            ['A', 4147291, 4159692, 108270, 107238],
            ['B', 903693, 915992, 106329, 105460],
          ],
        },
      ],
    });

    expect(detectInstrumentFile(bmgXlsx, 'bmg_smart_control.xlsx')?.instrumentId).toBe('bmg');
    expect(detectInstrumentFile(bmgXlsx)?.instrumentId).toBe('bmg');

    const imported = importInstrumentToWorkspace(bmgXlsx, 'bmg_smart_control.xlsx');
    expect(imported.instrumentId).toBe('bmg');
    const grp = imported.workspace.tables[0] as GroupedTable;
    expect(grp.rowLabels).toEqual(['Raw Data', 'Blank Corrected']);
    expect(grp.groups).toHaveLength(4);
    assertCleanWorkspaceAndSvg(imported);

    // Also test transposed horizontal `Table End point`-only BMG SMART Control workbook
    const bmgTableOnlyXlsx = writeXlsxWorkbook({
      sheets: [
        {
          name: 'Table End point',
          rows: [
            ['User: user'],
            ['Path: C:\\Program Files (x86)\\BMG\\SMART Control\\user\\Data'],
            ['Test ID: 9'],
            ['Test Name: RiboGreen_Table'],
            ['Well', 'A01', 'A02', 'B01', 'B02'],
            ['Content', 'Standard S1', 'Standard S1', 'Sample X1', 'Sample X1'],
            ['Raw Data (480-14/520-30)', 4180171, 4192572, 141150, 140118],
          ],
        },
      ],
    });
    expect(detectInstrumentFile(bmgTableOnlyXlsx)?.instrumentId).toBe('bmg');
    const impTable = importInstrumentToWorkspace(bmgTableOnlyXlsx, 'bmg_table_only.xlsx');
    expect(impTable.instrumentId).toBe('bmg');
    assertCleanWorkspaceAndSvg(impTable);
  });

  it('auto-detects and imports real Qubit 4, NanoDrop One, and BMG SMART Control .xlsx files when present', () => {
    const cases: ReadonlyArray<{ fn: string; expected: 'qubit' | 'nanodrop' | 'bmg' }> = [
      { fn: 'thermo_fisher_qubit4_example_2.xlsx', expected: 'qubit' },
      { fn: 'nanodrop_one_example1.xlsx', expected: 'nanodrop' },
      { fn: 'bmg_smart_control_fluorescence_endpoint_example1.xlsx', expected: 'bmg' },
    ];
    for (const { fn, expected } of cases) {
      const bytes = loadRealDataset(fn);
      if (!bytes) continue;

      expect(detectInstrumentFile(bytes, fn)?.instrumentId).toBe(expected);
      expect(detectInstrumentFile(bytes)?.instrumentId).toBe(expected);
      const imported = importInstrumentToWorkspace(bytes, fn);
      expect(imported.instrumentId).toBe(expected);
      assertCleanWorkspaceAndSvg(imported);
    }
  });
});
