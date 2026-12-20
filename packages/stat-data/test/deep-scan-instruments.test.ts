import { describe, expect, it } from 'vitest';
import { evaluateWorkspace } from '@sigcurve/stat-core';
import type {
  ColumnTable,
  DescriptiveStatsResult,
  GroupedTable,
  XYTable,
} from '@sigcurve/stat-core/schema';
import {
  detectInstrumentFile,
  importInstrumentToWorkspace,
  parseBiotekGen5,
  parseQuantStudioQpcr,
  parseQuantStudioXlsx,
  parseSoftMaxPro,
  parseTecanMagellan,
  parseTecanXlsx,
  writeXlsxWorkbook,
} from '../src/index.js';

function assertNoNaNInSnapshot(ws: ReturnType<typeof importInstrumentToWorkspace>['workspace']): void {
  const evalRes = evaluateWorkspace(ws);
  expect(evalRes.errors).toEqual({});
  for (const res of Object.values(evalRes.snapshot.results)) {
    if (res.kind === 'descriptive') {
      const d = res as DescriptiveStatsResult;
      for (const grp of d.groups) {
        expect(Number.isFinite(grp.mean), `Expected finite mean for ${grp.name}, got ${grp.mean}`).toBe(true);
      }
    }
  }
}

// ============================================================================
// H6: Plate readers — union of rowLabels/colLabels across all reads & keep kinetic XY
// ============================================================================

describe('H6: Plate reader union of rows/cols across reads & kinetic table preservation', () => {
  it('takes the union of rowLabels, colLabels, and overflows across all reads in BioTek Gen5', () => {
    const gen5 = [
      'Software Version\t3.11',
      'Experiment File Path:\tC:\\Gen5\\MultiRead.xpt',
      '',
      'Read 1:450',
      '\t1\t2\t3',
      'A\t0.11\t0.21\t0.31',
      'B\t0.12\t0.22\t0.32',
      '',
      'Read 2:570',
      '\t1\t2\t3\t4',
      'A\t0.41\t0.51\t0.61\t0.71',
      'B\t0.42\t0.52\t0.62\t0.72',
      'C\t0.43\t0.53\t0.63\t0.73',
      'D\t0.44\t0.54\t0.64\tOVRFLW',
    ].join('\n');

    const res = importInstrumentToWorkspace(gen5, 'gen5_multiread.txt');
    expect(res.instrumentId).toBe('biotek_gen5');
    const plateTbl = res.workspace.tables[0] as GroupedTable;
    expect(plateTbl.kind).toBe('grouped');
    expect(plateTbl.groups.map((g) => g.name)).toEqual(['Col 1', 'Col 2', 'Col 3', 'Col 4']);
    expect(plateTbl.subcolumnCount).toBe(4);
    expect(plateTbl.rowLabels).toEqual(['Read 1:450', 'Read 2:570']);

    const col4 = plateTbl.groups.find((g) => g.name === 'Col 4')!;
    expect(col4.subcolumnLabels).toEqual(['A4', 'B4', 'C4', 'D4']);
    // Read 1 did not measure Col 4 -> null; Read 2 measured A4..C4 and D4=OVRFLW -> null + exclusion
    expect(col4.subcolumns[0]).toEqual([null, 0.71]);
    expect(col4.subcolumns[2]).toEqual([null, 0.73]);
    expect(col4.subcolumns[3]).toEqual([null, null]);

    expect(res.autoExcludedCount).toBe(1);
    expect(plateTbl.exclusions).toHaveLength(1);
    expect(plateTbl.exclusions[0].cellRef).toEqual({
      columnId: col4.id,
      subcolumnIndex: 3,
      rowIndex: 1,
    });
    assertNoNaNInSnapshot(res.workspace);
  });

  it('preserves non-read kinetic XY tables alongside plate summary tables in mixed Tecan exports', () => {
    const tecanMixed = [
      'Application: Tecan i-control',
      'Wavelength: 450 nm',
      '<>\t1\t2',
      'A\t0.15\t0.25',
      'B\t0.18\t0.28',
      '',
      'Cycle Nr.\tTime [s]\tTemp. [°C]\tA1\tA2',
      '1\t0\t37.0\t0.05\t0.06',
      '2\t600\t37.1\t0.15\t0.22',
      '3\t1200\t37.0\t0.42\t0.48',
    ].join('\n');

    const res = importInstrumentToWorkspace(tecanMixed, 'tecan_mixed.txt');
    expect(res.instrumentId).toBe('tecan_magellan');
    expect(res.workspace.tables.length).toBe(2);
    expect(res.workspace.tables[0].kind).toBe('grouped');
    const kinTbl = res.workspace.tables[1] as XYTable;
    expect(kinTbl.kind).toBe('xy');
    expect(kinTbl.series.map((s) => s.name)).toEqual(['A1', 'A2']);
    expect(kinTbl.xValues).toEqual([0, 600, 1200]);
    assertNoNaNInSnapshot(res.workspace);
  });
});

// ============================================================================
// H7: Tecan Magellan / XLSX kinetic time/temp separation, units, OVER & truncation
// ============================================================================

describe('H7: Tecan Magellan & XLSX kinetic parsing, unit handling, OVER & cycle truncation warning', () => {
  it('separates Time [s] and Temp. [°C] from optical series and flags OVER in parseTecanMagellan', () => {
    const text = [
      'Application: Tecan i-control',
      'Cycle Nr.\tTime [s]\tTemp. [°C]\tA1\tA2',
      '1\t0\t37.0\t0.05\t0.06',
      '2\t600\t37.1\t0.15\tOVER',
      '3\t1200\t37.0\t0.42\t0.48',
    ].join('\n');

    const parsed = parseTecanMagellan(text);
    expect(parsed.tables).toHaveLength(1);
    const xy = parsed.tables[0] as XYTable;
    expect(xy.xTitle).toBe('Time [s]');
    expect(xy.xValues).toEqual([0, 600, 1200]);
    expect(xy.series.map((s) => s.name)).toEqual(['A1', 'A2']);
    expect(xy.series[1].subcolumns[0]).toEqual([0.06, null, 0.48]);
    expect(parsed.overflowWells).toHaveLength(1);
    expect(parsed.overflowWells[0].well).toBe('A2');
    expect(parsed.overflowWells[0].rawToken).toBe('OVER');
    expect(xy.exclusions).toHaveLength(1);
    expect(xy.exclusions[0].cellRef).toEqual({
      columnId: xy.series[1].id,
      subcolumnIndex: 0,
      rowIndex: 1,
    });
    expect(parsed.warnings.some((w) => /overflow/i.test(w))).toBe(true);
  });

  it('supports parentheses units Time (min) and Time (h) without dividing by 3600 and flags OVER in parseTecanXlsx', () => {
    const bytesMin = writeXlsxWorkbook({
      sheets: [
        {
          name: 'KineticMin',
          rows: [
            ['Device:', 'Tecan Infinite 200 PRO'],
            ['Cycle Nr.', 'Time (min)', 'Temp. (°C)', 'A1', 'A2'],
            [1, 0, 37.0, 0.05, 0.06],
            [2, 2000, 37.1, 0.15, 'OVER'],
            [3, 4000, 37.0, 0.42, 0.48],
          ],
        },
      ],
    });

    const det = detectInstrumentFile(bytesMin, 'tecan_kinetic_min.xlsx');
    expect(det?.instrumentId).toBe('tecan_magellan');

    const parsedMin = parseTecanXlsx(bytesMin);
    expect(parsedMin.tables).toHaveLength(1);
    const xyMin = parsedMin.tables[0] as XYTable;
    expect(xyMin.xTitle).toBe('Time (min)');
    expect(xyMin.xValues).toEqual([0, 2000, 4000]);
    expect(xyMin.series.map((s) => s.name)).toEqual(['A1', 'A2']);
    expect(xyMin.series[1].subcolumns[0]).toEqual([0.06, null, 0.48]);
    expect(parsedMin.overflowWells).toHaveLength(1);
    expect(parsedMin.overflowWells[0].well).toBe('A2');
    expect(xyMin.exclusions).toHaveLength(1);
    expect(parsedMin.warnings.some((w) => /overflow/i.test(w))).toBe(true);

    const bytesHr = writeXlsxWorkbook({
      sheets: [
        {
          name: 'KineticHr',
          rows: [
            ['Device:', 'Tecan Spark'],
            ['Cycle Nr.', 'Time (h)', 'A1'],
            [1, 0, 0.1],
            [2, 48, 0.8],
          ],
        },
      ],
    });
    const parsedHr = parseTecanXlsx(bytesHr);
    const xyHr = parsedHr.tables[0] as XYTable;
    expect(xyHr.xTitle).toBe('Time (h)');
    expect(xyHr.xValues).toEqual([0, 48]);
  });

  it('emits a clear truncation warning when >12 SparkControl <> cycles exist in parseTecanXlsx', () => {
    const rows: Array<Array<string | number>> = [['Device:', 'Tecan SparkControl']];
    for (let cyc = 1; cyc <= 15; cyc++) {
      rows.push(['<>', 1, 2]);
      rows.push(['A', Number((0.1 * cyc).toFixed(2)), Number((0.2 * cyc).toFixed(2))]);
      rows.push(['B', Number((0.15 * cyc).toFixed(2)), Number((0.25 * cyc).toFixed(2))]);
      rows.push([]);
    }
    const bytes15 = writeXlsxWorkbook({ sheets: [{ name: 'Spark15', rows }] });
    const parsed15 = parseTecanXlsx(bytes15);
    expect(parsed15.reads).toHaveLength(12);
    expect(parsed15.warnings.some((w) => /truncated\s+3\b/i.test(w) && /15\s+total/i.test(w))).toBe(true);

    // Exactly 12 cycles should NOT emit a truncation warning
    const rows12: Array<Array<string | number>> = [['Device:', 'Tecan SparkControl']];
    for (let cyc = 1; cyc <= 12; cyc++) {
      rows12.push(['<>', 1, 2]);
      rows12.push(['A', 0.1 * cyc, 0.2 * cyc]);
      rows12.push([]);
    }
    const parsed12 = parseTecanXlsx(writeXlsxWorkbook({ sheets: [{ name: 'Spark12', rows: rows12 }] }));
    expect(parsed12.reads).toHaveLength(12);
    expect(parsed12.warnings.some((w) => /truncated/i.test(w))).toBe(false);
  });
});

// ============================================================================
// H8: QuantStudio Omit=TRUE, N/A Ct, Cyrillic Cт / Greek Cτ, ghost row pruning
// ============================================================================

describe('H8: QuantStudio Omit=TRUE, N/A Ct, Cyrillic/Greek Ct headers & ghost target pruning', () => {
  it('honors Omit=TRUE and flags N/A Ct as undetermined in parseQuantStudioQpcr text mode', () => {
    const text = [
      '* Experiment Name = QS_Omit_Test',
      '[Results]',
      'Well\tWell Position\tOmit\tSample Name\tTarget Name\tTask\tReporter\tCT',
      '1\tA1\tFALSE\tControl\tGAPDH\tUNKNOWN\tSYBR\t18.2',
      '2\tA2\tTRUE\tControl\tGAPDH\tUNKNOWN\tSYBR\t35.0',
      '3\tA3\tFALSE\tControl\tIL6\tUNKNOWN\tSYBR\tN/A',
      '4\tA4\tFALSE\tTreated\tIL6\tUNKNOWN\tSYBR\t21.5',
    ].join('\n');

    const parsed = parseQuantStudioQpcr(text);
    const a2 = parsed.results.find((r) => r.wellPosition === 'A2')!;
    const a3 = parsed.results.find((r) => r.wellPosition === 'A3')!;
    expect(a2.ct).toBeNull();
    expect(a2.undetermined).toBe(true);
    expect(a3.ct).toBeNull();
    expect(a3.undetermined).toBe(true);
    expect(parsed.undeterminedWells).toEqual(['A2', 'A3']);
  });

  it('matches ABI Cyrillic C\u0442 / C\u0422 and Greek C\u03c4 headers in both text and XLSX QuantStudio parsers', () => {
    const textCyrillic = [
      '* Experiment Name = QS_Cyrillic',
      '[Results]',
      'Well\tWell Position\tSample Name\tTarget Name\tTask\tC\u0442',
      '1\tA1\tControl\tGAPDH\tUNKNOWN\t18.1',
      '2\tA2\tControl\tIL6\tUNKNOWN\t24.1',
      '3\tA3\tTreated\tGAPDH\tUNKNOWN\t18.1',
      '4\tA4\tTreated\tIL6\tUNKNOWN\t22.1',
    ].join('\n');

    expect(detectInstrumentFile(textCyrillic, 'qs_cyr.txt')?.instrumentId).toBe('quantstudio');
    const parsedText = parseQuantStudioQpcr(textCyrillic);
    expect(parsedText.results.map((r) => r.ct)).toEqual([18.1, 24.1, 18.1, 22.1]);
    expect(parsedText.undeterminedWells).toEqual([]);

    const xlsxCyrillic = writeXlsxWorkbook({
      sheets: [
        {
          name: 'Results',
          rows: [
            ['Instrument Type', 'QuantStudio 5'],
            ['Well', 'Well Position', 'Omit', 'Sample Name', 'Target Name', 'Task', 'C\u0442'],
            [1, 'A1', 'FALSE', 'Control', 'GAPDH', 'UNKNOWN', 18.5],
            [2, 'A2', 'FALSE', 'Treated', 'IL6', 'UNKNOWN', 21.5],
          ],
        },
      ],
    });
    expect(detectInstrumentFile(xlsxCyrillic, 'qs_cyr.xlsx')?.instrumentId).toBe('quantstudio');
    const parsedXlsx = parseQuantStudioXlsx(xlsxCyrillic);
    expect(parsedXlsx.results.map((r) => r.ct)).toEqual([18.5, 21.5]);

    const textGreek = [
      '* Experiment Name = QS_Greek',
      '[Results]',
      'Well\tWell Position\tSample Name\tTarget Name\tTask\tC\u03c4',
      '1\tA1\tControl\tGAPDH\tUNKNOWN\t19.0',
      '2\tA2\tTreated\tGAPDH\tUNKNOWN\t19.2',
    ].join('\n');
    expect(detectInstrumentFile(textGreek)?.instrumentId).toBe('quantstudio');
    expect(parseQuantStudioQpcr(textGreek).results.map((r) => r.ct)).toEqual([19.0, 19.2]);
  });

  it('prunes ghost all-null target rows from grouped ΔΔCt table in QuantStudio adapter', () => {
    const text = [
      '* Experiment Name = QS_GhostTarget',
      '[Results]',
      'Well\tWell Position\tSample Name\tTarget Name\tTask\tCT',
      '1\tA1\tControl\tGAPDH\tUNKNOWN\t18.0',
      '2\tA2\tControl\tGAPDH\tUNKNOWN\t18.1',
      '3\tA3\tTreated\tGAPDH\tUNKNOWN\t18.0',
      '4\tA4\tTreated\tGAPDH\tUNKNOWN\t18.1',
      '5\tB1\tControl\tIL6\tUNKNOWN\t25.0',
      '6\tB2\tControl\tIL6\tUNKNOWN\t25.2',
      '7\tB3\tTreated\tIL6\tUNKNOWN\t22.0',
      '8\tB4\tTreated\tIL6\tUNKNOWN\t22.2',
      '9\tC1\tControl\tTNFA\tUNKNOWN\t26.0',
      '10\tC2\tControl\tTNFA\tUNKNOWN\t26.1',
      '11\tC3\tTreated\tTNFA\tUNKNOWN\t24.0',
      '12\tC4\tTreated\tTNFA\tUNKNOWN\t24.1',
      // IFNG is Undetermined in calibrator -> all fold-change values are null
      '13\tD1\tControl\tIFNG\tUNKNOWN\tUndetermined',
      '14\tD2\tControl\tIFNG\tUNKNOWN\tUndetermined',
      '15\tD3\tTreated\tIFNG\tUNKNOWN\t29.5',
      '16\tD4\tTreated\tIFNG\tUNKNOWN\t29.8',
    ].join('\n');

    const res = importInstrumentToWorkspace(text, 'qs_ghost.txt');
    const primary = res.workspace.tables.find((t) => t.id === res.primaryTableId) as GroupedTable;
    expect(primary.kind).toBe('grouped');
    expect(primary.rowLabels).toEqual(['IL6', 'TNFA']);
    expect(primary.rowLabels).not.toContain('IFNG');
    assertNoNaNInSnapshot(res.workspace);
  });
});

// ============================================================================
// H9: NanoDrop Concentration header, Protein A280 detection, OOR yUnits guard
// ============================================================================

describe('H9: NanoDrop Concentration header, Protein A280 detection & OOR unit preservation', () => {
  it('parses "Concentration (ng/uL)" headers cleanly without dropping concentrations', () => {
    const tsv = [
      'Sample ID\tConcentration (ng/uL)\tA260/A280\tA260/A230',
      'Ctrl_1\t250.4\t2.02\t2.10',
      'Ctrl_2\t261.8\t2.05\t2.14',
    ].join('\n');

    expect(detectInstrumentFile(tsv, 'nd_conc.tsv')?.instrumentId).toBe('nanodrop');
    const res = importInstrumentToWorkspace(tsv, 'nd_conc.tsv');
    const concTbl = res.workspace.tables.find((t) => t.id === 'tbl-nanodrop-conc') as ColumnTable;
    expect(concTbl).toBeDefined();
    expect(concTbl.yUnits).toBe('ng/µL');
    expect(concTbl.columns[0].values).toEqual([250.4, 261.8]);
    expect(res.autoExcludedCount).toBe(0);
    assertNoNaNInSnapshot(res.workspace);
  });

  it('detects Protein A280 when A280 (without A260) or mg/mL predominates without 1000x inflation or nucleic acid warnings', () => {
    const tsv = [
      'Sample ID\tConc.\tUnit\tA280\tA260/A280',
      'IgG_1\t2.45\tmg/mL\t3.35\t0.57',
      'IgG_2\t2.62\tmg/mL\t3.58\t0.58',
    ].join('\n');

    const res = importInstrumentToWorkspace(tsv, 'nd_protein.tsv');
    const concTbl = res.workspace.tables.find((t) => t.id === 'tbl-nanodrop-conc') as ColumnTable;
    expect(concTbl.name).toMatch(/Protein/i);
    expect(concTbl.yUnits).toBe('mg/mL');
    expect(concTbl.columns[0].values).toEqual([2.45, 2.62]);
    expect(res.warnings.some((w) => /Low purity warning/i.test(w))).toBe(false);
    assertNoNaNInSnapshot(res.workspace);

    const proteinHeaderTsv = [
      'Sample ID\tProtein (mg/mL)\tA260/A280',
      'BSA_1\t1.20\t0.61',
      'BSA_2\t1.25\t0.60',
    ].join('\n');
    const res2 = importInstrumentToWorkspace(proteinHeaderTsv, 'nd_bsa.tsv');
    const concTbl2 = res2.workspace.tables.find((t) => t.id === 'tbl-nanodrop-conc') as ColumnTable;
    expect(concTbl2.yUnits).toBe('mg/mL');
    expect(concTbl2.columns[0].values).toEqual([1.2, 1.25]);
  });

  it('never lets an Out of Range / invalid trailing row overwrite the table yUnits', () => {
    const tsv = [
      'Sample ID\tNucleic Acid\tUnit\tA260/A280\tA260/A230',
      'S_1\t250\tng/uL\t2.01\t2.10',
      'S_2\t260\tng/uL\t2.03\t2.08',
      'S_3\tOut of Range\tmg/mL\t1.95\t1.90',
    ].join('\n');

    const res = importInstrumentToWorkspace(tsv, 'nd_oor_unit.tsv');
    const concTbl = res.workspace.tables.find((t) => t.id === 'tbl-nanodrop-conc') as ColumnTable;
    expect(concTbl.yUnits).toBe('ng/µL');
    expect(concTbl.columns[0].values).toEqual([250, 260, null]);
    expect(concTbl.exclusions).toHaveLength(1);
    assertNoNaNInSnapshot(res.workspace);
  });
});

// ============================================================================
// H10: Qubit g/L, mg/L, mixed molar units, and Qubit Tube Conc. fallback
// ============================================================================

describe('H10: Qubit g/L & mg/L conversion, mixed molar normalization & Tube Conc fallback', () => {
  it('converts g/L (* 1000) and mg/L (* 1) to ng/µL cleanly', () => {
    const csv = [
      'Assay Name,Sample Name,Original Sample Conc.,Original Sample Conc. Units',
      'dsDNA BR,Lib_1,500,ng/uL',
      'dsDNA BR,Lib_2,1.5,g/L',
      'dsDNA BR,Lib_3,250,mg/L',
    ].join('\n');

    const res = importInstrumentToWorkspace(csv, 'qubit_mass_units.csv');
    const tbl = res.workspace.tables[0] as ColumnTable;
    expect(tbl.yUnits).toBe('ng/µL');
    expect(tbl.columns[0].values).toEqual([500, 1500, 250]);
    expect(res.warnings.some((w) => /molar/i.test(w))).toBe(false);
    assertNoNaNInSnapshot(res.workspace);
  });

  it('normalizes mixed molar units (nM + µM) to nM with a warning instead of combining raw numbers', () => {
    const csv = [
      'Assay Name,Sample Name,Original Sample Conc.,Original Sample Conc. Units',
      'NGS Library,Lib_1,50,nM',
      'NGS Library,Lib_2,2,uM',
      'NGS Library,Lib_3,500,pM',
    ].join('\n');

    const res = importInstrumentToWorkspace(csv, 'qubit_mixed_molar.csv');
    const tbl = res.workspace.tables[0] as ColumnTable;
    expect(tbl.yUnits).toBe('nM');
    expect(tbl.columns[0].values).toEqual([50, 2000, 0.5]);
    expect(res.warnings.some((w) => /mixed molar/i.test(w))).toBe(true);
    assertNoNaNInSnapshot(res.workspace);
  });

  it('falls back to Qubit Tube Conc. when Original Sample Conc. has zero finite values', () => {
    const csv = [
      'Assay Name,Sample Name,Original Sample Conc.,Original Sample Conc. Units,Qubit Tube Conc.,Qubit Tube Conc. Units',
      'dsDNA HS,Sample_1,,ng/uL,0.25,ng/uL',
      'dsDNA HS,Sample_2,,ng/uL,0.31,ng/uL',
    ].join('\n');

    const res = importInstrumentToWorkspace(csv, 'qubit_tube_fallback.csv');
    const tbl = res.workspace.tables[0] as ColumnTable;
    expect(tbl.yUnits).toBe('ng/µL');
    expect(tbl.columns[0].values).toEqual([0.25, 0.31]);
    expect(res.warnings.some((w) => /Qubit Tube Conc/i.test(w))).toBe(true);
    assertNoNaNInSnapshot(res.workspace);
  });
});

// ============================================================================
// H11: TapeStation decoupled integrity/conc/molarity exclusions & empty trace lanes
// ============================================================================

describe('H11: TapeStation decoupled OOR exclusions & empty trace lane filtering', () => {
  it('preserves valid RINe when Conc. is Out of Range and tracks dedicated molExclusions on molTable', () => {
    const csv = [
      'Well,RINe,Conc. [ng/uL],Region Molarity [nmol/L],Sample Description,Alert,Observations',
      'A1,9.2,110.0,140.0,Ctrl_1,,',
      'B1,9.1,115.0,145.0,Ctrl_2,,',
      'C1,8.7,Out of Range,150.0,Ctrl_3,,',
      'D1,9.0,120.0,Out of Range,Ctrl_4,,',
    ].join('\n');

    const res = importInstrumentToWorkspace(csv, 'tapestation_decoupled.csv');
    const intTbl = res.workspace.tables.find((t) => t.id === 'tbl-tapestation-integrity') as ColumnTable;
    const concTbl = res.workspace.tables.find((t) => t.id === 'tbl-tapestation-conc') as ColumnTable;
    const molTbl = res.workspace.tables.find((t) => t.id === 'tbl-tapestation-molarity') as ColumnTable;

    // Valid RINe 8.7 and 9.0 must be preserved!
    expect(intTbl.columns[0].values).toEqual([9.2, 9.1, 8.7, 9.0]);
    expect(intTbl.exclusions).toHaveLength(0);

    // Conc. excludes ONLY row 2 (C1 = Out of Range)
    expect(concTbl.columns[0].values).toEqual([110, 115, null, 120]);
    expect(concTbl.exclusions).toHaveLength(1);
    expect(concTbl.exclusions[0].cellRef.rowIndex).toBe(2);

    // Molarity excludes ONLY row 3 (D1 = Out of Range), preserving C1 = 150.0
    expect(molTbl.columns[0].values).toEqual([140, 145, 150, null]);
    expect(molTbl.exclusions).toHaveLength(1);
    expect(molTbl.exclusions[0].cellRef.rowIndex).toBe(3);
    assertNoNaNInSnapshot(res.workspace);
  });

  it('filters empty trace lanes in Size [bp] electropherogram CSVs so descriptive stats never emit NaN', () => {
    const traceCsv = [
      'Size [bp],SampleA [FU],EmptyLane [FU],SampleB [FU]',
      '25,12.5,,10.2',
      '200,840.2,,715.4',
      '500,145.0,,130.8',
    ].join('\n');

    const res = importInstrumentToWorkspace(traceCsv, 'tapestation_trace.csv');
    const traceTbl = res.workspace.tables[0] as XYTable;
    expect(traceTbl.series.map((s) => s.name)).toEqual(['SampleA', 'SampleB']);
    expect(res.warnings.some((w) => /empty/i.test(w))).toBe(true);
    assertNoNaNInSnapshot(res.workspace);
  });
});

// ============================================================================
// H12: BMG coordinate matching, Standard 1..4 protection & MARS Table View
// ============================================================================

describe('H12: BMG matrix (row,col) alignment, Standard 1..4 protection & MARS Table View', () => {
  it('matches Content and Raw Data matrices by (rowLabel, colLabel) when extents differ', () => {
    const csv = [
      'User: Researcher',
      'Instrument: BMG LABTECH CLARIOstar',
      'Chromatic: 450 nm',
      '',
      'Content',
      ',1,2,3',
      'A,Blank,Veh,Drug',
      'B,Blank,Veh,Drug',
      'C,Blank,Veh,Drug',
      '',
      'Raw Data (450 nm)',
      ',2,3',
      'B,0.25,1.40',
      'C,0.27,1.44',
    ].join('\n');

    const res = importInstrumentToWorkspace(csv, 'bmg_subset.csv');
    const tbl = res.workspace.tables[0] as GroupedTable;
    expect(tbl.groups.map((g) => g.name)).toEqual(['Veh', 'Drug']);
    const veh = tbl.groups.find((g) => g.name === 'Veh')!;
    const drug = tbl.groups.find((g) => g.name === 'Drug')!;
    expect(veh.subcolumnLabels).toEqual(['B2', 'C2']);
    expect(veh.subcolumns.map((sc) => sc[0])).toEqual([0.25, 0.27]);
    expect(drug.subcolumnLabels).toEqual(['B3', 'C3']);
    expect(drug.subcolumns.map((sc) => sc[0])).toEqual([1.4, 1.44]);
    assertNoNaNInSnapshot(res.workspace);
  });

  it('protects Standard 1..4 calibration levels from collapsing into a single Standard group', () => {
    const csv = [
      'User: Researcher',
      'Instrument: BMG LABTECH PHERAstar',
      'Chromatic: 450 nm',
      '',
      'Content',
      ',1,2,3,4',
      'A,Standard 1,Standard 2,Standard 3,Standard 4',
      'B,Standard 1,Standard 2,Standard 3,Standard 4',
      '',
      'Raw Data (450 nm)',
      ',1,2,3,4',
      'A,2.80,1.40,0.70,0.35',
      'B,2.85,1.42,0.71,0.34',
    ].join('\n');

    const res = importInstrumentToWorkspace(csv, 'bmg_standards.csv');
    const tbl = res.workspace.tables[0] as GroupedTable;
    expect(tbl.groups.map((g) => g.name)).toEqual([
      'Standard 1',
      'Standard 2',
      'Standard 3',
      'Standard 4',
    ]);
    assertNoNaNInSnapshot(res.workspace);
  });

  it('detects and parses BMG MARS Table View CSVs with Well Row and Well Col columns', () => {
    const marsTableView = [
      'Well Row,Well Col,Content,Raw Data (450 nm)',
      'A,1,Vehicle,0.24',
      'A,2,Vehicle,0.26',
      'B,1,Drug,1.15',
      'B,2,Drug,OVER',
    ].join('\n');

    const det = detectInstrumentFile(marsTableView, 'mars_table_view.csv');
    expect(det?.instrumentId).toBe('bmg');

    const res = importInstrumentToWorkspace(marsTableView, 'mars_table_view.csv');
    const tbl = res.workspace.tables[0] as GroupedTable;
    expect(tbl.groups.map((g) => g.name)).toEqual(['Vehicle', 'Drug']);
    expect(res.autoExcludedCount).toBe(1);
    expect(tbl.exclusions).toHaveLength(1);
    assertNoNaNInSnapshot(res.workspace);
  });
});

// ============================================================================
// H13: Seahorse XF (<4 cycles, Rot/AA all-ERR, all-artifact groups, Glycolysis)
// ============================================================================

describe('H13: Seahorse XF short-cycle, missing Rot/AA, dead-sensor & Glycolysis handling', () => {
  it('omits metricsTable and Panel b on <4 cycles so no NaN stats are emitted', () => {
    const csv3 = [
      'Measurement,Well,Group,Time,OCR,ECAR',
      '1,B01,WT,1.3,100,25',
      '1,B02,WT,1.3,104,26',
      '2,B01,WT,7.8,98,24',
      '2,B02,WT,7.8,102,25',
      '3,B01,WT,14.3,99,25',
      '3,B02,WT,14.3,101,26',
    ].join('\n');

    const res = importInstrumentToWorkspace(csv3, 'seahorse_basal3.csv');
    expect(res.workspace.tables.some((t) => t.id === 'tbl-seahorse-metrics')).toBe(false);
    expect(res.workspace.plots.some((p) => p.id === 'plot-seahorse-metrics')).toBe(false);
    expect(res.primaryLayoutId).toBeUndefined();
    assertNoNaNInSnapshot(res.workspace);
  });

  it('sets Basal, Maximal, and Spare Capacity to null when Rot/AA phase is all ERR', () => {
    const lines = ['Measurement,Well,Group,Time,OCR,ECAR'];
    const times = [1.3, 7.8, 14.3, 20.8, 27.3, 33.8, 40.3, 46.8, 53.3, 59.8, 66.3, 72.8];
    const b01 = [100, 100, 100, 40, 40, 40, 200, 200, 200, 'ERR', 'ERR', 'ERR'];
    const b02 = [100, 100, 100, 40, 40, 40, 200, 200, 200, 20, 20, 20];
    for (let i = 0; i < 12; i++) {
      lines.push(`${i + 1},B01,WT,${times[i]},${b01[i]},20`);
      lines.push(`${i + 1},B02,WT,${times[i]},${b02[i]},20`);
    }

    const res = importInstrumentToWorkspace(lines.join('\n'), 'seahorse_err_rot.csv');
    const metrics = res.workspace.tables.find((t) => t.id === 'tbl-seahorse-metrics') as GroupedTable;
    expect(metrics).toBeDefined();
    const wt = metrics.groups[0];
    // Well B01 (subcolumn 0): Basal=null, ATP-Linked=60, Maximal=null, Spare=null
    expect(wt.subcolumns[0]).toEqual([null, 60, null, null]);
    // Well B02 (subcolumn 1): Basal=80, ATP-Linked=60, Maximal=180, Spare=100
    expect(wt.subcolumns[1]).toEqual([80, 60, 180, 100]);
    assertNoNaNInSnapshot(res.workspace);
  });

  it('filters out groups whose OCR values are 100% excluded artifacts (OCR < -25)', () => {
    const csv = [
      'Measurement,Well,Group,Time,OCR,ECAR',
      '1,B01,WT,1.3,100,20',
      '2,B01,WT,7.8,45,25',
      '3,B01,WT,14.3,180,30',
      '4,B01,WT,20.8,15,28',
      '1,C01,DeadSensor,1.3,-40,10',
      '2,C01,DeadSensor,7.8,-50,10',
      '3,C01,DeadSensor,14.3,-45,10',
      '4,C01,DeadSensor,20.8,-35,10',
    ].join('\n');

    const res = importInstrumentToWorkspace(csv, 'seahorse_dead_sensor.csv');
    const ocrTbl = res.workspace.tables.find((t) => t.id === 'tbl-seahorse-ocr') as XYTable;
    expect(ocrTbl.series.map((s) => s.name)).toEqual(['WT']);
    assertNoNaNInSnapshot(res.workspace);
  });

  it('omits Mito Stress metricsTable on Glycolysis Stress Test XLSX (Glucose / Oligomycin / 2-DG)', () => {
    const rateRows: Array<Array<string | number>> = [
      ['Measurement', 'Well', 'Group', 'Time', 'OCR', 'ECAR'],
    ];
    for (let m = 1; m <= 12; m++) {
      rateRows.push([m, 'B01', 'WT', m * 6.5, 50, m <= 3 ? 10 : m <= 6 ? 45 : m <= 9 ? 70 : 12]);
      rateRows.push([m, 'B02', 'WT', m * 6.5, 52, m <= 3 ? 11 : m <= 6 ? 47 : m <= 9 ? 72 : 13]);
    }
    const bytes = writeXlsxWorkbook({
      sheets: [
        {
          name: 'Assay Configuration',
          rows: [
            ['Assay Name', 'Glycolysis Stress Test'],
            ['Port A', 'Glucose'],
            ['Port B', 'Oligomycin'],
            ['Port C', '2-DG'],
          ],
        },
        { name: 'Rate', rows: rateRows },
      ],
    });

    const res = importInstrumentToWorkspace(bytes, 'glycolysis_stress.xlsx');
    expect(res.instrumentId).toBe('seahorse');
    expect(res.workspace.tables.some((t) => t.id === 'tbl-seahorse-metrics')).toBe(false);
    expect(res.workspace.plots.some((p) => p.id === 'plot-seahorse-metrics')).toBe(false);
    expect(res.primaryLayoutId).toBeUndefined();
    expect(res.warnings.some((w) => /non-Mito/i.test(w))).toBe(true);
    const ocrPlot = res.workspace.plots.find((p) => p.id === 'plot-seahorse-ocr')!;
    expect(ocrPlot.referenceLines?.map((l) => l.label)).toEqual(['Glucose', 'Oligomycin', '2-DG']);
    assertNoNaNInSnapshot(res.workspace);
  });
});

// ============================================================================
// H14: Incucyte SD-208 preservation & consistent `- A1`..`- A12` well stripping
// ============================================================================

describe('H14: Incucyte SD-208 preservation & consistent spaced-hyphen well suffix grouping', () => {
  it('preserves SD-208 conditions, filters true error columns, and groups Vehicle - A1..A10 together', () => {
    const tsv = [
      'Instrument\tIncucyte S3 Live-Cell Analysis System',
      'Metric\tPhase Object Confluence (Percent)',
      'Date Time\tElapsed\tVehicle - A1\tVehicle - A2\tVehicle - A10\tVehicle - Std Err\tSD-208 (B1)\tSD-208 (B2)\tDrugX\tDrugX SEM',
      '2026-03-01 00:00\t0\t10.0\t10.5\t10.2\t0.2\t10.1\t9.9\t10.0\t0.1',
      '2026-03-01 12:00\t12\t25.0\t26.0\t25.5\t0.4\t16.0\t16.5\t19.0\t0.3',
      '2026-03-02 00:00\t24\t55.0\t56.5\t54.8\t0.8\t28.0\t29.2\t38.0\t0.5',
      '2026-03-02 12:00\t36\t85.0\t86.0\t84.5\t1.0\t42.0\t43.5\t62.0\t0.7',
    ].join('\n');

    const res = importInstrumentToWorkspace(tsv, 'incucyte_sd208.txt');
    const tbl = res.workspace.tables[0] as XYTable;
    expect(tbl.series.map((s) => s.name)).toEqual(['Vehicle', 'SD-208', 'DrugX']);

    const veh = tbl.series.find((s) => s.name === 'Vehicle')!;
    expect(veh.subcolumnLabels).toEqual(['A1', 'A2', 'A10']);
    const sd208 = tbl.series.find((s) => s.name === 'SD-208')!;
    expect(sd208.subcolumnLabels?.slice(0, 2)).toEqual(['B1', 'B2']);
    expect(res.warnings.some((w) => /2 pre-computed Std Err/i.test(w))).toBe(true);
    assertNoNaNInSnapshot(res.workspace);
  });
});

// ============================================================================
// M6: Bio-Rad CFX / LightCycler first-colon splitting for "ACTB:Patient:01"
// ============================================================================

describe('M6: LightCycler single-column Target:Sample preserves colons inside sample names', () => {
  it('splits ACTB:Patient:01 at the first colon so Patient:01 and Patient:02 stay distinct', () => {
    const csv = [
      'Pos,Name,Cp,Status',
      'A1,ACTB:Patient:01,19.1,',
      'A2,ACTB:Patient:01,19.2,',
      'A3,ACTB:Patient:02,19.3,',
      'A4,ACTB:Patient:02,19.4,',
      'B1,MYC:Patient:01,24.1,',
      'B2,MYC:Patient:01,24.2,',
      'B3,MYC:Patient:02,21.5,',
      'B4,MYC:Patient:02,21.6,',
    ].join('\n');

    const res = importInstrumentToWorkspace(csv, 'lightcycler_colon.csv');
    expect(res.instrumentId).toBe('biorad_cfx');
    const rawTbl = res.workspace.tables.find((t) => t.id === 'tbl-cfx-raw-cq') as GroupedTable;
    expect(rawTbl.rowLabels).toEqual(['ACTB', 'MYC']);
    expect(rawTbl.groups.map((g) => g.name)).toEqual(['Patient:01', 'Patient:02']);
    assertNoNaNInSnapshot(res.workspace);
  });
});

// ============================================================================
// M7: BioTek Gen5 indented plate blocks & SoftMax Pro dual-wavelength splitting
// ============================================================================

describe('M7: BioTek Gen5 indented plate blocks & SoftMax Pro dual-wavelength PlateFormat splitting', () => {
  it('parses BioTek Gen5 Read blocks and Results blocks with leading blank indent columns', () => {
    const indentedRead = [
      'Software Version\t3.11',
      'Read 1:450',
      '\t\t1\t2\t3',
      '\tA\t0.12\t0.34\t0.56',
      '\tB\t0.22\t0.44\t0.66',
    ].join('\n');

    const parsed = parseBiotekGen5(indentedRead);
    expect(parsed.reads).toHaveLength(1);
    expect(parsed.reads[0].rowLabels).toEqual(['A', 'B']);
    expect(parsed.reads[0].colLabels).toEqual(['1', '2', '3']);
    expect(parsed.reads[0].matrix).toEqual([
      [0.12, 0.34, 0.56],
      [0.22, 0.44, 0.66],
    ]);

    const indentedResults = [
      'Software Version\t3.11',
      'Procedure Details',
      'Plate Number\tPlate 1',
      'Results',
      '\t\t1\t2\t3',
      '\tA\t0.15\t0.25\t0.35\tRead 1:450',
      '\tB\t0.18\t0.28\t0.38\tRead 1:450',
    ].join('\n');
    const parsedRes = parseBiotekGen5(indentedResults);
    expect(parsedRes.reads).toHaveLength(1);
    expect(parsedRes.reads[0].rowLabels).toEqual(['A', 'B']);
    expect(parsedRes.reads[0].matrix).toEqual([
      [0.15, 0.25, 0.35],
      [0.18, 0.28, 0.38],
    ]);
  });

  it('splits SoftMax Pro dual-wavelength PlateFormat blocks separated by empty columns into per-wavelength reads', () => {
    const softmaxDual = [
      '##BLOCKS= 1',
      'Plate:\tDualPlate\t1.3\tPlateFormat\tEndpoint\tAbsorbance\tRaw\tFALSE\t1\t0\t450 570\t1\t12\t1\t8',
      '\tTemperature(°C)\t1\t2\t3\t\t1\t2\t3',
      '\t25.0\t0.11\t0.22\t0.33\t\t0.01\t0.02\t0.03',
      '\t25.0\t0.44\t0.55\t0.66\t\t0.04\t0.05\tOVER',
      '~End',
    ].join('\n');

    const parsed = parseSoftMaxPro(softmaxDual);
    expect(parsed.reads).toHaveLength(2);

    expect(parsed.reads[0].name).toBe('DualPlate (450 nm)');
    expect(parsed.reads[0].wavelength).toBe('450 nm');
    expect(parsed.reads[0].colLabels).toEqual(['1', '2', '3']);
    expect(parsed.reads[0].rowLabels).toEqual(['A', 'B']);
    expect(parsed.reads[0].matrix).toEqual([
      [0.11, 0.22, 0.33],
      [0.44, 0.55, 0.66],
    ]);

    expect(parsed.reads[1].name).toBe('DualPlate (570 nm)');
    expect(parsed.reads[1].wavelength).toBe('570 nm');
    expect(parsed.reads[1].colLabels).toEqual(['1', '2', '3']);
    expect(parsed.reads[1].rowLabels).toEqual(['A', 'B']);
    expect(parsed.reads[1].matrix).toEqual([
      [0.01, 0.02, 0.03],
      [0.04, 0.05, null],
    ]);
    expect(parsed.reads[1].overflowWells).toHaveLength(1);
    expect(parsed.reads[1].overflowWells[0].well).toBe('B3');
  });
});
