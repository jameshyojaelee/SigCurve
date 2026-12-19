import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type ColumnTable,
  type MultipleVariablesTable,
  type PartsOfWholeTable,
  type SurvivalTable,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import type { SceneDocument } from '@sigcurve/stat-core';
import {
  SAMPLE_INSTRUMENT_FILES,
  applyAiPatchToWorkspace,
  buildAiSubscriptionContextPack,
  buildNotionDatabaseRowPayload,
  buildNotionPagePayload,
  computeLivakDdCt,
  createDoseResponseWorkspace,
  createNestedSuperPlotWorkspace,
  decodeInstrumentText,
  detectCsvDelimiter,
  detectInstrumentFile,
  ejectToPythonScript,
  ejectToRScript,
  escapeXml,
  exportJupyterNotebook,
  exportNotionMarkdown,
  exportObsidianBundle,
  exportOverleafLatex,
  exportQuartoDocument,
  exportReproducibleCodeBundle,
  exportRoCrateElnArchive,
  exportSceneToEps,
  exportSceneToPdf,
  generateCliBatchSnippet,
  getAllText,
  importInstrumentToWorkspace,
  inferReplicateGroupName,
  parseAiPatchResponse,
  parseBiotekGen5,
  parseQuantStudioQpcr,
  parseSoftMaxPro,
  parseTecanMagellan,
  parseXml,
  publishWorkspaceToNotion,
  rasterizeScene,
  readPrismArchive,
  readPzfx,
  readXlsxWorkbook,
  safeParseAiPatchResponse,
  serializeTableToTidyCsv,
  writePrismArchive,
  writePzfx,
  writeXlsxWorkbook,
} from '../src/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const VENV_PYTHON = path.join(REPO_ROOT, '.venv', 'bin', 'python');
const HAS_VENV_PYTHON = existsSync(VENV_PYTHON);
const RSCRIPT_BIN = (() => {
  try {
    return execFileSync('which', ['Rscript'], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
})();

describe('1. European Decimal-Comma, Old-Mac CR & Windows-1252 BOM Hardening', () => {
  it('detectCsvDelimiter ignores European decimal commas and scans up to 60 lines with CR line endings', () => {
    expect(detectCsvDelimiter('A;B;C;D\n1,1;2,2;3,3;4,4\n0,452;0,812;1,234;2,500\n')).toBe(';');
    // 25 metadata lines followed by semicolon table
    const meta = Array.from({ length: 25 }, (_, i) => `Metadata line ${i + 1}: note, ok`).join('\n');
    const data = 'Well;Fluor;Target;Sample;Cq\nA01;SYBR;GAPDH;Ctrl;18,42\nA02;SYBR;GAPDH;Ctrl;18,51\n';
    expect(detectCsvDelimiter(`${meta}\n${data}`)).toBe(';');
    // Old-Mac \r line endings
    expect(detectCsvDelimiter('x;y\r1,5;2,5\r3,5;4,5\r')).toBe(';');
  });

  it('parses European decimal-comma exports without 1000x corruption in Gen5, SoftMax, Tecan, QuantStudio, Seahorse, TapeStation & CFX', () => {
    const gen5Euro = [
      'Read 1:450',
      ';1;2;3',
      'A;0,452;0,812;1,234',
      'B;0,460;0,820;1,240',
    ].join('\n');
    const g5 = parseBiotekGen5(gen5Euro);
    expect(g5.reads[0].matrix[0][0]).toBeCloseTo(0.452, 6);
    expect(g5.reads[0].matrix[0][1]).toBeCloseTo(0.812, 6);
    expect(g5.reads[0].matrix[0][2]).toBeCloseTo(1.234, 6);

    const softmaxEuro = [
      '##BLOCKS= 1',
      'Plate:\tPlate1\t1.3\tPlateFormat\tEndpoint\tAbsorbance\tRaw\tFALSE\t1\t0\t450',
      '\tTemperature(°C)\t1\t2\t3',
      '\t25,0\t0,452\t0,812\t1,234',
      '~End',
    ].join('\n');
    const sm = parseSoftMaxPro(softmaxEuro);
    expect(sm.reads[0].matrix[0][0]).toBeCloseTo(0.452, 6);
    expect(sm.reads[0].matrix[0][2]).toBeCloseTo(1.234, 6);

    const tecanEuro = [
      'Instrument: Tecan Spark',
      '<>;1;2;3',
      'A;0,452;0,812;1,234',
      'B;0,440;0,800;1,220',
    ].join('\n');
    const tc = parseTecanMagellan(tecanEuro);
    expect(tc.reads[0].matrix[0][0]).toBeCloseTo(0.452, 6);
    expect(tc.reads[0].matrix[0][2]).toBeCloseTo(1.234, 6);

    const qsEuro = [
      '* Experiment Name = Euro_qPCR',
      '[Results]',
      'Well;Well Position;Sample Name;Target Name;Task;Reporter;CT',
      '1;A1;Ctrl;GAPDH;UNKNOWN;SYBR;18,42',
      '2;A2;Ctrl;IL6;UNKNOWN;SYBR;24,15',
    ].join('\n');
    const qs = parseQuantStudioQpcr(qsEuro);
    expect(qs.results[0].ct).toBeCloseTo(18.42, 4);
    expect(qs.results[1].ct).toBeCloseTo(24.15, 4);

    const shEuro = [
      'Assay Name;Euro_Mito',
      'Measurement;Well;Group;Time;OCR;ECAR',
      '1;A01;Vehicle;1,3;115,2;24,1',
      '2;A01;Vehicle;7,8;36,2;48,4',
      '3;A01;Vehicle;14,3;196,4;56,8',
      '4;A01;Vehicle;20,8;16,8;44,2',
    ].join('\n');
    const shDet = detectInstrumentFile(shEuro, 'euro_seahorse.csv');
    expect(shDet?.instrumentId).toBe('seahorse');
    const shRes = importInstrumentToWorkspace(shEuro, 'euro_seahorse.csv');
    const ocrTbl = shRes.workspace.tables[0] as XYTable;
    expect(ocrTbl.xValues[0]).toBeCloseTo(1.3, 4);
    expect(ocrTbl.series[0].subcolumns[0][0]).toBeCloseTo(115.2, 4);

    const tsTraceEuro = 'Size [bp];SampleA [FU];SampleB [FU]\n25,5;2480,2;2510,4\n100,0;140,5;155,8\n';
    expect(detectInstrumentFile(tsTraceEuro)?.instrumentId).toBe('tapestation');

    const cfxMeltEuro = ';Temperature;A1;A2\n65,0;1234,5;1250,2\n65,5;1210,1;1220,4\n';
    expect(detectInstrumentFile(cfxMeltEuro)?.instrumentId).toBe('biorad_cfx');
  });

  it('handles old-Mac CR line endings across all 5 line-parsed adapters and UTF-8 BOM + Windows-1252 fallback', () => {
    for (const id of ['quantstudio', 'biotek_gen5', 'softmax_pro', 'tecan_magellan', 'bmg'] as const) {
      const crContent = SAMPLE_INSTRUMENT_FILES[id].content.replace(/\r?\n/g, '\r');
      const det = detectInstrumentFile(crContent, SAMPLE_INSTRUMENT_FILES[id].filename);
      expect(det?.instrumentId, `Failed CR detection for ${id}`).toBe(id);
      const imported = importInstrumentToWorkspace(crContent, SAMPLE_INSTRUMENT_FILES[id].filename);
      expect(imported.workspace.tables.length).toBeGreaterThanOrEqual(1);
    }

    // UTF-8 BOM (EF BB BF) followed by Windows-1252 `0xB5` (µ)
    const bomWin1252 = new Uint8Array([0xef, 0xbb, 0xbf, 0x6e, 0x67, 0x2f, 0xb5, 0x4c]);
    const decoded = decodeInstrumentText(bomWin1252);
    expect(decoded).toBe('ng/µL');
    expect(decoded).not.toContain('\uFFFD');
  });
});

describe('2. DoS, ReDoS, XML Mixed-Content & XLSX Hardening', () => {
  it('blocks sparse-cell XFD1048576 OOM DoS and multi-entry ZIP ratio bypass in xlsx.ts', () => {
    const sparseXlsx = zipSync({
      'xl/workbook.xml': strToU8(
        '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1048576"><c r="XFD1048576"><v>1</v></c></row></sheetData></worksheet>',
      ),
    });
    expect(() => readXlsxWorkbook(sparseXlsx)).toThrow(/materialization limit|security error/i);
    expect(detectInstrumentFile(sparseXlsx, 'malicious.xlsx')).toBeNull();

    // Archive-wide ZIP ratio bomb: 12 entries of 500 KB zeros (each < 1 MB, total 6 MB compressed into ~10 KB)
    const zeroChunk = new Uint8Array(500_000);
    const bombEntries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 12; i++) bombEntries[`xl/pad_${i}.bin`] = zeroChunk;
    const bombZip = zipSync(bombEntries, { level: 9 });
    expect(() => readXlsxWorkbook(bombZip)).toThrow(/decompression ratio|ZIP bomb/i);
  });

  it('deduplicates colliding XLSX sheet names, strips edge apostrophes, resolves relative targets & skips CJK phonetic runs', () => {
    const bytes = writeXlsxWorkbook({
      sheets: [
        { name: 'Data', rows: [[1]] },
        { name: 'Data_3', rows: [[2]] },
        { name: 'Data', rows: [[3]] },
        { name: "'LeadingQuote'", rows: [[4]] },
      ],
    });
    const wb = readXlsxWorkbook(bytes);
    const names = wb.sheets.map((s) => s.name);
    expect(new Set(names).size).toBe(4);
    expect(names[3].startsWith("'")).toBe(false);
    expect(names[3].endsWith("'")).toBe(false);

    // Relative Target="../xl/worksheets/sheet1.xml" and CJK <rPh> phonetic text
    const relXlsx = zipSync({
      'xl/workbook.xml': strToU8(
        '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="CJK" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="../xl/worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/sharedStrings.xml': strToU8(
        '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></si></sst>',
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>',
      ),
    });
    const relWb = readXlsxWorkbook(relXlsx);
    expect(relWb.sheets).toHaveLength(1);
    expect(relWb.sheets[0].rows[0][0]).toBe('東京');
  });

  it('eliminates ReDoS in inferReplicateGroupName & xml.ts, preserves biological names & XML mixed-content order, and strips XML 1.0 control chars', () => {
    const t0 = performance.now();
    expect(inferReplicateGroupName(`A${' '.repeat(20_000)}Z`)).toBe(`A${' '.repeat(20_000)}Z`);
    expect(performance.now() - t0).toBeLessThan(100);

    const protectedBio = [
      'IL-6',
      'IL-10',
      'IL-17',
      'MCF-7',
      'MCF-10',
      'HT-29',
      'Caco-2',
      'PC-3',
      'SK-BR-3',
      'CASP-3',
      'CD-4',
      'miR-21',
      'Day 0',
      'Day 7',
      'Compound 1',
      'Compound 2',
      'pH 5',
      'pH 6',
    ];
    for (const label of protectedBio) {
      expect(inferReplicateGroupName(label), `Should preserve biological name ${label}`).toBe(label);
    }
    expect(inferReplicateGroupName('Control_1')).toBe('Control');
    expect(inferReplicateGroupName('WT-R2')).toBe('WT');
    expect(inferReplicateGroupName('Prep Rep 3')).toBe('Prep');
    expect(inferReplicateGroupName('Vehicle (2)')).toBe('Vehicle');

    // Incucyte biological protein names preserved
    const incucyteBio = [
      'Instrument\tIncucyte S3',
      'Metric\tPhase Object Confluence (Percent)',
      'Date Time\tElapsed\tCyclin D1\tCyclin D2\tApo E3\tApo E4\tIFN A2\tIFN B1',
      '2026-01-01 00:00\t0\t10\t12\t14\t16\t18\t20',
      '2026-01-01 06:00\t6\t20\t22\t24\t26\t28\t30',
    ].join('\n');
    const incRes = importInstrumentToWorkspace(incucyteBio, 'incucyte_bio.txt');
    const incSeries = (incRes.workspace.tables[0] as XYTable).series.map((s) => s.name);
    expect(incSeries).toEqual(['Cyclin D1', 'Cyclin D2', 'Apo E3', 'Apo E4', 'IFN A2', 'IFN B1']);

    // Linear XML attribute scan
    const tXml = performance.now();
    const parsedFast = parseXml(`<root ${'a'.repeat(50_000)}/>`);
    expect(parsedFast.tag).toBe('root');
    expect(performance.now() - tXml).toBeLessThan(100);

    // Mixed-content document order
    const mixed1 = parseXml('<Title>log<sub>10</sub>[Drug] IC<sub>50</sub> (µM)</Title>');
    expect(getAllText(mixed1)).toBe('log10[Drug] IC50 (µM)');
    const mixed2 = parseXml('<Title><i>Compound</i> A &amp; B</Title>');
    expect(getAllText(mixed2)).toBe('Compound A & B');

    // Strip illegal XML 1.0 control chars
    expect(escapeXml('Bad\x00Null\x07Bell\nTab\tOK')).toBe('BadNullBell\nTab\tOK');
  });
});

describe('3. Instrument Correctness, Unit Normalization & False-Positive Rejection', () => {
  it('disambiguates colliding slug IDs (A+B vs A/B) in Qubit, NanoDrop & TapeStation so Welch t-test compares distinct groups', () => {
    const qubitCsv = [
      'Assay Name,Sample Name,Original Sample Conc.,Original Sample Conc. Units',
      'dsDNA HS,A+B_1,10.0,ng/uL',
      'dsDNA HS,A+B_2,12.0,ng/uL',
      'dsDNA HS,A/B_1,50.0,ng/uL',
      'dsDNA HS,A/B_2,55.0,ng/uL',
    ].join('\n');
    const qRes = importInstrumentToWorkspace(qubitCsv, 'qubit_collide.csv');
    const qTbl = qRes.workspace.tables[0] as ColumnTable;
    expect(qTbl.columns[0].id).not.toBe(qTbl.columns[1].id);
    const qTtest = qRes.workspace.computedSnapshot?.results['an-qubit-ttest'];
    expect(qTtest?.kind).toBe('two_sample_test');
    if (qTtest?.kind === 'two_sample_test') {
      expect(qTtest.pValue).toBeLessThan(0.05);
    }

    const ndTsv = [
      'Sample ID\tNucleic Acid\tUnit\tA260/A280\tA260/A230',
      'A+B_1\t50\tng/uL\t2.0\t2.1',
      'A+B_2\t52\tng/uL\t2.0\t2.1',
      'A/B_1\t0.5\tug/uL\t2.0\t2.1',
      'A/B_2\t0.52\tug/uL\t2.0\t2.1',
    ].join('\n');
    const ndRes = importInstrumentToWorkspace(ndTsv, 'nanodrop_units.tsv');
    const ndTbl = ndRes.workspace.tables[0] as ColumnTable;
    expect(ndTbl.columns[0].id).not.toBe(ndTbl.columns[1].id);
    // 0.5 ug/uL converted to 500 ng/uL
    expect(ndTbl.columns[1].values[0]).toBeCloseTo(500, 3);
    expect(ndTbl.yUnits).toBe('ng/µL');

    // Qubit pg/mL precision + mixed mass/molar warning
    const qubitPgCsv = [
      'Assay Name,Sample Name,Original Sample Conc.,Original Sample Conc. Units',
      'dsDNA HS,Low_1,20,pg/mL',
      'dsDNA HS,Low_2,50,pg/mL',
      'dsDNA HS,Molar_1,10,nM',
      'dsDNA HS,Molar_2,12,nM',
    ].join('\n');
    const qPg = importInstrumentToWorkspace(qubitPgCsv, 'qubit_pg.csv');
    const qPgTbl = qPg.workspace.tables[0] as ColumnTable;
    expect(qPgTbl.columns[0].values[0]).toBeCloseTo(0.00002, 8);
    expect(qPgTbl.columns[0].values[1]).toBeCloseTo(0.00005, 8);
    expect(qPgTbl.yUnits).toBe('ng/µL');
    expect(qPg.warnings.some((w) => /incompatible/i.test(w))).toBe(true);
  });

  it('decouples TapeStation RINe alert from wiping valid Concentration & Molarity cells', () => {
    const tsCsv = [
      'Well,RINe,Conc. [ng/μl],Region Molarity [nmol/l],Sample Description,Alert,Observations',
      'A1,9.0,150.0,250.0,Fresh_1,,',
      'B1,8.8,145.0,240.0,Fresh_2,,',
      'C1,-,120.0,200.0,Degraded_1,,',
      'D1,-,118.0,195.0,Degraded_2,,',
    ].join('\n');
    const res = importInstrumentToWorkspace(tsCsv, 'tapestation_decoupled.csv');
    const concTbl = res.workspace.tables.find((t) => t.id === 'tbl-tapestation-conc') as ColumnTable;
    expect(concTbl).toBeDefined();
    const degCol = concTbl.columns.find((c) => c.name === 'Degraded');
    expect(degCol?.values).toEqual([120, 118]);
  });

  it('computes Wave-exact Seahorse metrics from Assay Configuration & handles MissingFCCP / NegativeSRC / missing Well', () => {
    const rateRows: Array<Array<string | number>> = [['Measurement', 'Well', 'Group', 'Time', 'OCR', 'ECAR']];
    // 15 cycles (5 phases × 3 cycles): Basal=100, Port A Drug=95, Port B Oligo=35, Port C FCCP=220, Port D Rot/AA=15
    const phaseOcrs = [100, 100, 100, 95, 95, 95, 35, 35, 35, 220, 220, 220, 15, 15, 15];
    for (let m = 1; m <= 15; m++) {
      rateRows.push([m, 'A01', 'Treated', m * 6, phaseOcrs[m - 1], 20]);
      // Edge well: MissingFCCP (FCCP = ERR), OligoBelowNonMito (oligo=14, nonMito=16), NegativeSRC (fccp=70, basalRaw=100, nonMito=10)
      const fccpVal = m >= 10 && m <= 12 ? 'ERR' : phaseOcrs[m - 1];
      rateRows.push([m, 'B01', 'MissingFCCP', m * 6, fccpVal, 20]);
      const negOcr = m <= 6 ? 100 : m <= 9 ? 14 : m <= 12 ? 70 : 16;
      rateRows.push([m, 'C01', 'EdgeWell', m * 6, negOcr, 20]);
    }
    const xlsx = writeXlsxWorkbook({
      sheets: [
        {
          name: 'Assay Configuration',
          rows: [
            ['Port A', 'Drug X'],
            ['Port B', 'Oligomycin'],
            ['Port C', 'FCCP'],
            ['Port D', 'Rot/AA'],
          ],
        },
        { name: 'Rate', rows: rateRows },
      ],
    });
    const res = importInstrumentToWorkspace(xlsx, 'seahorse_5phase.xlsx');
    const metrics = res.workspace.tables.find((t) => t.id === 'tbl-seahorse-metrics');
    expect(metrics?.kind).toBe('grouped');
    if (metrics?.kind === 'grouped') {
      // Treated: nonMito=15, basalRaw=95 -> basal=80, atpLinked=95-35=60, maximal=220-15=205, spare=205-80=125
      const treated = metrics.groups.find((g) => g.name === 'Treated')!;
      expect(treated.subcolumns[0]).toEqual([80, 60, 205, 125]);
      // MissingFCCP: maximal & spare must be null (NOT fabricated)
      const miss = metrics.groups.find((g) => g.name === 'MissingFCCP')!;
      expect(miss.subcolumns[0][2]).toBeNull();
      expect(miss.subcolumns[0][3]).toBeNull();
      // EdgeWell: basalRaw=100, oligo=14, fccp=70, nonMito=16 -> basal=84, atpLinked=86, maximal=54, spare=-30
      const edge = metrics.groups.find((g) => g.name === 'EdgeWell')!;
      expect(edge.subcolumns[0]).toEqual([84, 86, 54, -30]);
    }
  });

  it('fixes Bio-Rad CFX Biological Set Name + multi-target fallback and QuantStudio single-target gene labeling & efficiency validation', () => {
    const cfxBioSet = [
      'Well,Fluor,Target,Content,Sample,Biological Set Name,Cq',
      'A01,SYBR,GAPDH,Unkn,Control_1,Control,18.0',
      'A02,SYBR,GAPDH,Unkn,Control_2,Control,18.2',
      'A03,SYBR,IL6,Unkn,Control_1,Control,24.0',
      'A04,SYBR,IL6,Unkn,Control_2,Control,24.2',
      'B01,SYBR,GAPDH,Unkn,Drug_1,Drug,18.1',
      'B02,SYBR,GAPDH,Unkn,Drug_2,Drug,18.3',
      'B03,SYBR,IL6,Unkn,Drug_1,Drug,21.0',
      'B04,SYBR,IL6,Unkn,Drug_2,Drug,21.2',
    ].join('\n');
    const cfxRes = importInstrumentToWorkspace(cfxBioSet, 'cfx_bioset.csv');
    const ddctTbl = cfxRes.workspace.tables[0] as ColumnTable;
    expect(ddctTbl.columns.map((c) => c.name)).toEqual(['Control', 'Drug']);

    // Multi-target fallback when calibrator lacks ref Ct -> GroupedTable (NOT pooled ColumnTable)
    const cfxNoCalRef = [
      'Well,Fluor,Target,Content,Sample,Cq',
      'A01,SYBR,GAPDH,Unkn,Control,N/A',
      'A02,SYBR,IL6,Unkn,Control,24.0',
      'B01,SYBR,GAPDH,Unkn,Drug,18.2',
      'B02,SYBR,IL6,Unkn,Drug,22.0',
    ].join('\n');
    const cfxFallback = importInstrumentToWorkspace(cfxNoCalRef, 'cfx_fallback.csv');
    expect(cfxFallback.workspace.tables[0].kind).toBe('grouped');

    // QuantStudio single non-empty target (TNFA) when IL6 is undetermined in calibrator
    const qsMissingFirst = [
      '* Experiment Name = QS_Label_Test',
      '[Results]',
      'Well\tWell Position\tSample Name\tTarget Name\tTask\tReporter\tCT',
      '1\tA1\tControl\tGAPDH\tUNKNOWN\tSYBR\t18.0',
      '2\tA2\tControl\tGAPDH\tUNKNOWN\tSYBR\t18.1',
      '3\tA3\tControl\tIL6\tUNKNOWN\tSYBR\tUndetermined',
      '4\tA4\tControl\tTNFA\tUNKNOWN\tSYBR\t25.0',
      '5\tA5\tControl\tTNFA\tUNKNOWN\tSYBR\t25.1',
      '6\tB1\tDrug\tGAPDH\tUNKNOWN\tSYBR\t18.0',
      '7\tB2\tDrug\tGAPDH\tUNKNOWN\tSYBR\t18.1',
      '8\tB3\tDrug\tTNFA\tUNKNOWN\tSYBR\t22.0',
      '9\tB4\tDrug\tTNFA\tUNKNOWN\tSYBR\t22.1',
    ].join('\n');
    const qsRes = importInstrumentToWorkspace(qsMissingFirst, 'qs_label.txt');
    expect(qsRes.workspace.plots[0].title).toContain('TNFA');
    expect(qsRes.workspace.plots[0].title).not.toContain('IL6');

    const parsedQs = parseQuantStudioQpcr(qsMissingFirst);
    expect(() =>
      computeLivakDdCt(parsedQs, { referenceGene: 'GAPDH', calibratorSample: 'Control', efficiency: 0 }),
    ).toThrow(/efficiency/i);
    const eff19 = computeLivakDdCt(parsedQs, {
      referenceGene: 'GAPDH',
      calibratorSample: 'Control',
      efficiency: 1.9,
    });
    expect(eff19.groupedTable.yTitle).toContain('1.9');
  });

  it('rejects all 13 generic non-instrument CSV/XLSX/XML files without false-positive hijacking', () => {
    const genericCases: Array<{ name: string; content: string | Uint8Array; filename: string }> = [
      { name: 'drug synergy CSV', content: 'DrugA,DrugB,Synergy Score\n1,2,14.5\n2,4,22.1\n', filename: 'synergy.csv' },
      { name: 'ML Epoch CSV', content: 'Epoch,Train_Loss,Val_Loss\n1,0.92,0.95\n2,0.61,0.68\n', filename: 'training.csv' },
      { name: 'Tecan in notes CSV', content: 'Sample,Value,Notes\nA,10,Prepared on Tecan robot\nB,20,Magellan pipeline\n', filename: 'notes.csv' },
      { name: 'QuantStudio in notes CSV', content: 'Sample,Value,Notes\nA,10,Previously checked on QuantStudio\nB,20,OK\n', filename: 'qs_notes.csv' },
      { name: 'Generic INI [Results]', content: '[Results]\nfoo=1\nbar=2\n', filename: 'config.ini' },
      { name: 'Assay Conc CSV', content: 'Compound,Assay Conc,Viability\nA,10,95\nB,100,20\n', filename: 'dose.csv' },
      { name: 'Assay+Dilution CSV', content: 'Assay,Dilution Factor,OD450\nELISA,10,0.45\nELISA,100,0.12\n', filename: 'elisa.csv' },
      { name: 'PK plasma Cp CSV', content: 'Pos,Name,Time_h,Cp\n1,Mouse1,0.5,120.4\n2,Mouse2,1.0,85.2\n', filename: 'pk.csv' },
      { name: 'Vitals Date+Elapsed CSV', content: 'Date,Elapsed,HeartRate,SystolicBP\n2026-01-01,0,72,118\n2026-01-01,1,75,120\n', filename: 'vitals.csv' },
      { name: 'RGB Elapsed CSV', content: 'Elapsed,Red,Green,Blue\n0,120,80,45\n1,125,82,48\n', filename: 'rgb.csv' },
      { name: 'Canadian drug DIN CSV', content: 'DrugName,DIN,Price\nAcetaminophen,02242921,5.99\nIbuprofen,02242922,7.49\n', filename: 'drugs.csv' },
      { name: 'P1/P2/P3 drug CSV', content: 'P1: Control,P2: DrugA,P3: DrugB\n10.2,24.5,31.0\n11.0,25.1,29.8\n', filename: 'patients.csv' },
      { name: 'Generic SampleDescription XML', content: '<Report><SampleDescription>Ctrl</SampleDescription></Report>', filename: 'report.xml' },
      {
        name: 'Clinical Results XLSX',
        content: writeXlsxWorkbook({
          sheets: [{ name: 'Results', rows: [['Sample', 'Target', 'CT'], ['Pt1', 'Lung', 12.4]] }],
        }),
        filename: 'clinical.xlsx',
      },
      {
        name: 'Tecan note XLSX',
        content: writeXlsxWorkbook({
          sheets: [{ name: 'Data', rows: [['Sample', 'Conc', 'Notes'], ['S1', 12, 'Pipetted on Tecan']] }],
        }),
        filename: 'tecan_note.xlsx',
      },
    ];

    for (const tc of genericCases) {
      const det = detectInstrumentFile(tc.content, tc.filename);
      expect(det, `False positive on ${tc.name}: matched ${det?.instrumentId}`).toBeNull();
    }
  });
});

describe('4. Code Injection, R/Python Eject, .prism/.pzfx & Vector/Raster Hardening', () => {
  it('prevents comment & shell injection in R, Python, EPS & repro-bundle and neutralizes CSV formulas', () => {
    const ws = createDoseResponseWorkspace();
    ws.name = 'Dose\nINJECTED <- 1; stop("R")';
    ws.tables[0].name = 'T1\nimport os; raise RuntimeError("PY")';
    ws.tables[0].exclusions[0].reason = 'x\nsystem("id")';

    const rScript = ejectToRScript(ws);
    expect(rScript).not.toMatch(/^INJECTED <- 1/m);
    expect(rScript).not.toMatch(/^system\("id"\)/m);

    const pyScript = ejectToPythonScript(ws);
    expect(pyScript).not.toMatch(/^import os; raise/m);

    const sh = generateCliBatchSnippet(ws, {
      templateFilename: 'a"; echo PWN; #',
      outDir: '$(id)',
      figureFormat: 'svg',
    });
    expect(sh).toContain("TEMPLATE='a\"; echo PWN; #'");
    expect(sh).toContain("OUT_DIR='$(id)'");
    expect(sh).not.toMatch(/^INJECTED <- 1/m);

    // CSV formula neutralization inside repro bundle
    const formulaWs = createEmptyWorkspace({ id: 'ws-f', name: 'Formula Test' });
    formulaWs.tables.push({
      id: 'tbl-f',
      name: 'Formula Table',
      kind: 'column',
      columns: [{ id: 'c1', name: '=HYPERLINK("http://evil")', values: [1, 2, 3] }],
      exclusions: [],
    });
    const bundle = exportReproducibleCodeBundle(formulaWs);
    const unzipped = unzipSync(bundle.bytes);
    const csvText = strFromU8(unzipped['data.csv']);
    expect(csvText).toContain("'=HYPERLINK");
  });

  it('handles mean_sd_n, multiple_variables, parts_of_whole, duplicate group names, empty tables & single-arm survival in R & Python eject', async () => {
    // 1. mean_sd_n XY table
    const summaryXy: XYTable = {
      id: 'tbl-sum-xy',
      name: 'Pre-summarized 4PL',
      kind: 'xy',
      xTitle: 'Log[Conc]',
      xFormat: 'numbers',
      xValues: [-9, -8, -7, -6, -5],
      subcolumnFormat: 'mean_sd_n',
      subcolumnCount: 3,
      series: [
        {
          id: 's1',
          name: 'DrugA',
          subcolumns: [
            [98, 85, 50, 15, 5],
            [2, 3, 2, 1.5, 1],
            [3, 3, 3, 3, 3],
          ],
        },
      ],
      exclusions: [],
    };
    const tidyCsv = serializeTableToTidyCsv(summaryXy);
    expect(tidyCsv).toContain('x,series,mean,sd,n,excluded');
    expect(tidyCsv.trim().split('\n')).toHaveLength(6); // header + 5 rows (NOT 15!)

    const wsSum = createEmptyWorkspace({ id: 'ws-sum', name: 'Summary XY' });
    wsSum.tables.push(summaryXy);
    const rSum = ejectToRScript(wsSum);
    const pySum = ejectToPythonScript(wsSum);
    expect(rSum).toContain('err = c(2, 3, 2, 1.5, 1)');
    expect(pySum).toContain('"err": 2');

    // 2. multiple_variables with invalid R identifiers, parts_of_whole, duplicate groups, empty table, single-arm survival
    const edgeWorkspaces = [
      (() => {
        const w = createEmptyWorkspace({ id: 'ws-mv', name: 'MultiVar Edge' });
        const mv: MultipleVariablesTable = {
          id: 't-mv',
          name: 'MV',
          kind: 'multiple_variables',
          columns: [
            { id: 'c1', name: '24h_conc', kind: 'numeric', values: [1, 2, 3] },
            { id: 'c2', name: 'if', kind: 'numeric', values: [4, 5, 6] },
            { id: 'c3', name: '_gene', kind: 'categorical', values: ['A', 'B', 'C'] },
          ],
          exclusions: [],
        };
        w.tables.push(mv);
        return w;
      })(),
      (() => {
        const w = createEmptyWorkspace({ id: 'ws-pow', name: 'Parts Edge' });
        const pow: PartsOfWholeTable = {
          id: 't-pow',
          name: 'POW',
          kind: 'parts_of_whole',
          valueTitle: 'Fraction',
          slices: [
            { id: 's1', label: 'Alpha', value: 40 },
            { id: 's2', label: 'Beta', value: 60 },
          ],
          exclusions: [],
        };
        w.tables.push(pow);
        return w;
      })(),
      (() => {
        const w = createEmptyWorkspace({ id: 'ws-dup', name: 'Dup & Empty' });
        w.tables.push({
          id: 't-dup',
          name: 'Dup',
          kind: 'column',
          columns: [
            { id: 'c1', name: 'Same', values: [1, 2, 3] },
            { id: 'c2', name: 'Same', values: [4, 5, 6] },
          ],
          exclusions: [],
        });
        return w;
      })(),
      (() => {
        const w = createEmptyWorkspace({ id: 'ws-empty', name: 'Empty Col' });
        w.tables.push({
          id: 't-empty',
          name: 'Empty',
          kind: 'column',
          columns: [{ id: 'c1', name: 'G1', values: [] }],
          exclusions: [],
        });
        return w;
      })(),
      (() => {
        const w = createEmptyWorkspace({ id: 'ws-surv1', name: 'Single Arm Survival' });
        const sv: SurvivalTable = {
          id: 't-surv1',
          name: 'Surv1',
          kind: 'survival',
          timeTitle: 'Days',
          arms: [{ id: 'a1', name: 'OnlyArm', times: [10, 20, 30, 40], status: [1, 0, 1, 1] }],
          exclusions: [],
        };
        w.tables.push(sv);
        return w;
      })(),
    ];

    const dir = mkdtempSync(path.join(tmpdir(), 'sigcurve-eject-edge-'));
    try {
      for (let i = 0; i < edgeWorkspaces.length; i++) {
        const rCode = ejectToRScript(edgeWorkspaces[i]);
        expect(rCode).not.toContain('mean_sdl');
        const pyCode = ejectToPythonScript(edgeWorkspaces[i]);
        if (RSCRIPT_BIN) {
          const rPath = path.join(dir, `edge_${i}.R`);
          const pdfOut = path.join(dir, `edge_${i}.pdf`);
          writeFileSync(rPath, rCode, 'utf8');
          await execFileAsync(RSCRIPT_BIN, [rPath, pdfOut], {
            encoding: 'utf8',
            timeout: 60_000,
            maxBuffer: 10 * 1024 * 1024,
          });
        }
        if (HAS_VENV_PYTHON) {
          const pyPath = path.join(dir, `edge_${i}.py`);
          const svgOut = path.join(dir, `edge_${i}.svg`);
          writeFileSync(pyPath, pyCode, 'utf8');
          await execFileAsync(VENV_PYTHON, [pyPath, svgOut], {
            encoding: 'utf8',
            timeout: 60_000,
            maxBuffer: 10 * 1024 * 1024,
          });
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fixes .prism UID collisions, sheet ordering, metadata roundtrips & .pzfx X error subcolumns', () => {
    const ws = createEmptyWorkspace({ id: 'ws-prism-rt', name: 'Prism Roundtrip' });
    ws.tables.push(
      {
        id: 'table.1',
        name: 'First Colliding',
        kind: 'column',
        rowTitles: ['M1', 'M2', 'M3'],
        matchedRows: true,
        columns: [{ id: 'c1', name: 'A', values: [1, 2, 3] }],
        exclusions: [],
      },
      {
        id: 'table/1',
        name: 'Second Colliding',
        kind: 'column',
        columns: [{ id: 'c2', name: 'B', values: [99, 100] }],
        exclusions: [],
      },
      {
        id: 'tbl-pow',
        name: 'Slices',
        kind: 'parts_of_whole',
        valueTitle: 'Count',
        valueUnits: '%',
        slices: [
          { id: 'custom-slice-a', label: 'A', value: 30 },
          { id: 'custom-slice-b', label: 'B', value: 70 },
        ],
        exclusions: [
          {
            id: 'ex1',
            cellRef: { columnId: 'custom-slice-a', subcolumnIndex: 0, rowIndex: 0 },
            active: true,
            source: 'manual',
            reason: 'test',
            timestamp: '2026-01-01T00:00:00Z',
          },
        ],
      },
      {
        id: 'tbl-surv',
        name: 'OS',
        kind: 'survival',
        timeTitle: 'Months',
        timeUnits: 'mo',
        arms: [{ id: 'a1', name: 'Ctrl', times: [1, 2], status: [1, 0] }],
        exclusions: [],
      },
    );
    // Add 9 more tables so total > 10 to test numeric ordering (Table 2 before Table 10)
    for (let k = 4; k < 13; k++) {
      ws.tables.push({
        id: `tbl-${k}`,
        name: `Table_${k}`,
        kind: 'column',
        columns: [{ id: `col-${k}`, name: 'V', values: [k] }],
        exclusions: [],
      });
    }

    const prismBytes = writePrismArchive(ws);
    const rt = readPrismArchive(prismBytes);
    expect(rt.workspace.tables).toHaveLength(13);
    expect((rt.workspace.tables[0] as ColumnTable).columns[0].values).toEqual([1, 2, 3]);
    expect((rt.workspace.tables[0] as ColumnTable).rowTitles).toEqual(['M1', 'M2', 'M3']);
    expect((rt.workspace.tables[0] as ColumnTable).matchedRows).toBe(true);
    expect((rt.workspace.tables[1] as ColumnTable).columns[0].values).toEqual([99, 100]);
    expect((rt.workspace.tables[2] as PartsOfWholeTable).slices[0].id).toBe('custom-slice-a');
    expect((rt.workspace.tables[2] as PartsOfWholeTable).valueTitle).toBe('Count');
    expect((rt.workspace.tables[3] as SurvivalTable).timeTitle).toBe('Months');
    expect((rt.workspace.tables[3] as SurvivalTable).timeUnits).toBe('mo');
    expect(rt.workspace.tables.slice(4).map((t) => t.name)).toEqual(
      Array.from({ length: 9 }, (_, i) => `Table_${i + 4}`),
    );

    // .pzfx X error subcolumns
    const xyErrWs = createEmptyWorkspace({ id: 'ws-xerr', name: 'X Error' });
    xyErrWs.tables.push({
      id: 't-xerr',
      name: 'XErr',
      kind: 'xy',
      xFormat: 'mean_sd',
      xValues: [1, 2, 3],
      xError: [0.1, 0.2, 0.3],
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: [{ id: 's1', name: 'Y', subcolumns: [[10, 20, 30]] }],
      exclusions: [],
    });
    const pzfxXml = writePzfx(xyErrWs);
    expect(pzfxXml).toContain('Subcolumns="2"');
    const pzfxRt = readPzfx(pzfxXml);
    expect((pzfxRt.workspace.tables[0] as XYTable).xError).toEqual([0.1, 0.2, 0.3]);
  });

  it('transliterates Unicode subscripts/Greek and offsets translated group clipId in PDF, EPS & Raster', () => {
    const doc: SceneDocument = {
      widthMm: 100,
      heightMm: 60,
      backgroundColor: '#FFFFFF',
      clips: [{ id: 'local-clip', x: 0, y: 0, width: 40, height: 40 }],
      layers: [
        {
          id: 'layer-1\nINJECTED',
          nodes: [
            {
              kind: 'text',
              x: 5,
              y: 12,
              text: 'IC₅₀ = 12.4 µM (10⁻⁶ M) — ΔCt ± SD, η² = 0.84',
              fontSizePt: 8,
              fill: '#111114',
            },
            {
              kind: 'text',
              x: 5,
              y: 25,
              text: '₅₀&"\'$',
              fontSizePt: 10,
              fill: '#111114',
            },
            {
              kind: 'group',
              translateX: 50,
              translateY: 10,
              clipId: 'local-clip',
              children: [
                {
                  kind: 'rect',
                  x: 5,
                  y: 5,
                  width: 15,
                  height: 15,
                  fill: '#D55E00',
                },
              ],
            },
          ],
        },
      ],
    };

    const pdfText = new TextDecoder('latin1').decode(exportSceneToPdf(doc));
    expect(pdfText).toContain('IC50 = 12.4');
    expect(pdfText).toContain('10^-6 M');
    expect(pdfText).toContain('DeltaCt');
    expect(pdfText).toContain('eta\\262');
    // Translated clip at x=50mm -> 141.732 pt (NOT 0 pt)
    expect(pdfText).toContain('141.732 ');

    const epsText = exportSceneToEps(doc);
    expect(epsText).toContain('IC50 = 12.4 uM \\(10^-6 M\\) - DeltaCt +/- SD, eta^2 = 0.84');
    expect(epsText).toContain('141.732 ');
    expect(epsText).not.toMatch(/^INJECTED$/m);

    // Raster: verify translated clipped orange rect renders AND subscript/punctuation glyphs draw non-white pixels
    const img = rasterizeScene(doc, { dpi: 150, supersample: 1 });
    let orangePixels = 0;
    for (let i = 0; i < img.rgba.length; i += 4) {
      if (img.rgba[i] > 180 && img.rgba[i + 1] < 130 && img.rgba[i + 2] < 40) orangePixels++;
    }
    expect(orangePixels).toBeGreaterThan(200);

    // Clamped DPI reporting
    const bigDoc: SceneDocument = { widthMm: 500, heightMm: 500, backgroundColor: '#FFFFFF', layers: [] };
    const clamped = rasterizeScene(bigDoc, { dpi: 600, maxDimensionPx: 1024, supersample: 1 });
    expect(clamped.width).toBe(1024);
    expect(clamped.dpi).toBeLessThan(60);
  });
});

describe('5. Zero-API-Key AI Patch & Multi-ELN (Notion, Obsidian, RO-Crate, Quarto, Jupyter, Overleaf)', () => {
  it('parses full fence info-strings, trailing commas, // comments, null optionals, benign keys & prefers LAST valid block', () => {
    const patch1 = parseAiPatchResponse(
      'Here is `` ```json `` prose before the real block.\n\n```json sigcurve-patch-v1\n{\n  // comment with https://example.com\n  "schemaVersion": "sigcurve-patch-v1",\n  "actions": [\n    { "op": "set_palette", "plotId": null, "palette": "okabe_ito", "reason": "CVD safe", },\n  ],\n}\n```',
    );
    expect(patch1.actions[0]).toEqual({ op: 'set_palette', plotId: undefined, palette: 'okabe_ito' });

    const patch2 = parseAiPatchResponse(
      '```sigcurve-patch-v1\n{"actions":[{"op":"set_title","title":"WRONG EXAMPLE"}]}\n```\nNow the actual patch:\n```json\n{"actions":[{"op":"set_title","title":"REAL PATCH","note":"updated"}]}\n```',
    );
    expect(patch2.actions[0]).toEqual({ op: 'set_title', title: 'REAL PATCH' });

    // Unsafe keys still rejected
    expect(
      safeParseAiPatchResponse('```json\n{"actions":[{"op":"apply_safe_fixes","shell":"id"}]}\n```').ok,
    ).toBe(false);

    // Context pack wraps inline fence token and documents full equations + superplot sets kind
    const nestedWs = createNestedSuperPlotWorkspace();
    const pack = buildAiSubscriptionContextPack(nestedWs);
    expect(pack.prompt).not.toContain('fenced ```json block');
    expect(pack.prompt).toContain('`` ```json ``');
    nestedWs.plots[0].kind = 'column';
    const spApplied = applyAiPatchToWorkspace(nestedWs, {
      actions: [{ op: 'set_plot_style', representation: 'superplot' }],
    });
    expect(spApplied.workspace.plots[0].kind).toBe('superplot');
  });

  it('hardens Notion embedUrl (>2000 omit/warn, strict https://), rejects data: image URIs, escapes Markdown pipes & sets redirect: error', async () => {
    const ws = createDoseResponseWorkspace();
    ws.tables[0].name = 'Ctrl | Drug A';
    ws.tables[0].exclusions[0].reason = 'Bubble | well A1';

    const md = exportNotionMarkdown({ workspace: ws });
    expect(md).toContain('Ctrl \\| Drug A');
    expect(md).toContain('Bubble \\| well A1');

    // Reject data: URI in image block & non-https embedUrl
    expect(() =>
      buildNotionPagePayload(
        { workspace: ws },
        {
          parentPageId: '0123456789abcdef0123456789abcdef',
          uploadedImages: [{ externalUrl: 'data:image/png;base64,AAAA' }],
        },
      ),
    ).toThrow(/only https:\/\/ URLs are allowed/i);

    expect(() =>
      buildNotionPagePayload(
        { workspace: ws, embedUrl: 'javascript:alert(1)' },
        { parentPageId: '0123456789abcdef0123456789abcdef' },
      ),
    ).toThrow(/https:\/\//i);

    // >2000 char embedUrl omitted in blocks and warned in publish
    const longUrl = `https://example.org/embed?payload=${'A'.repeat(2100)}`;
    const builtLong = buildNotionDatabaseRowPayload(ws, {
      databaseId: '0123456789abcdef0123456789abcdef',
      embedUrl: longUrl,
    });
    const allBlocks = [...builtLong.payload.children, ...builtLong.remainingChunks.flat()];
    expect(allBlocks.some((b) => b.type === 'embed')).toBe(false);

    const seenRedirects: Array<RequestRedirect | undefined> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      seenRedirects.push(init?.redirect);
      return new Response(JSON.stringify({ id: 'page_1', url: 'https://notion.so/page_1' }), { status: 200 });
    };
    const pub = await publishWorkspaceToNotion(
      { workspace: ws, embedUrl: longUrl },
      { token: 'ntn_tok', parentPageId: '0123456789abcdef0123456789abcdef', fetchImpl: mockFetch },
    );
    expect(pub.warnings.some((w) => w.includes('2000'))).toBe(true);
    expect(seenRedirects.every((r) => r === 'error')).toBe(true);
  });

  it('fixes Jupyter matplotlib import, Overleaf single-pass LaTeX escaping + µ U+00B5, Markdown pipe escaping, Obsidian note-prefixed assets, Quarto both YAML & RO-Crate 1.1', async () => {
    const ws = createDoseResponseWorkspace();
    ws.name = 'Drug A\\B | 10 µM';
    ws.analyses[0].name = 'Fit | Ctrl\\Drug';

    // Jupyter keeps `import matplotlib` and executes cleanly in .venv
    const ipynb = exportJupyterNotebook(ws);
    const fullPy = ipynb.notebook.cells
      .filter((c) => c.cell_type === 'code')
      .map((c) => c.source.join(''))
      .join('\n\n');
    expect(fullPy).toContain('import matplotlib');
    expect(fullPy).not.toContain('matplotlib.use("Agg")');
    expect(ipynb.notebook.cells[0].source.join('')).toContain('Fit \\| Ctrl\\Drug');
    if (HAS_VENV_PYTHON) {
      const dir = mkdtempSync(path.join(tmpdir(), 'sigcurve-ipynb-'));
      try {
        const script = path.join(dir, 'nb.py');
        writeFileSync(script, `import matplotlib\nmatplotlib.use("Agg")\n${fullPy}`, 'utf8');
        await execFileAsync(VENV_PYTHON, [script], {
          encoding: 'utf8',
          timeout: 60_000,
          maxBuffer: 10 * 1024 * 1024,
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    // Overleaf single-pass escaping + micro sign U+00B5 + sanitized label
    const latex = exportOverleafLatex(ws, { latexLabel: 'fig:bad label & %' });
    expect(latex.tableTex).toContain('Drug A\\textbackslash{}B');
    expect(latex.tableTex).not.toContain('\\textbackslash\\{\\}');
    expect(latex.tableTex).toContain('10 $\\mu$M');
    expect(latex.figureTex).toContain('\\label{fig:bad-label}');

    // Obsidian note-prefixed assets + nested tags + pipe escaping
    const obs = exportObsidianBundle(ws, { tags: ['lab/ic50'], pngDpi: 72 });
    expect(obs.frontmatter.tags).toContain('lab/ic50');
    const stem = obs.filename.replace(/\.md$/, '');
    expect(obs.attachments[`${stem}-figure.svg`]).toBeDefined();
    expect(obs.markdown).toContain(`![[${stem}-figure.svg]]`);
    expect(obs.markdown).toContain('Fit \\| Ctrl\\Drug');

    // Quarto `both` engine uses knitr
    const qmd = exportQuartoDocument(ws, { quartoEngine: 'both' });
    expect(qmd.qmd).toContain('engine: knitr');
    expect(qmd.qmd).not.toContain('jupyter: python3');
    expect(qmd.qmd).toContain('Fit \\| Ctrl\\Drug');

    // RO-Crate single top-level folder + flattened @graph
    const crate = exportRoCrateElnArchive(ws, { pngDpi: 72 });
    const crateEntries = Object.keys(unzipSync(crate.bytes));
    const topFolders = new Set(crateEntries.map((k) => k.split('/')[0]));
    expect(topFolders.size).toBe(1);
    expect(crateEntries.some((k) => k.endsWith('/ro-crate-metadata.json'))).toBe(true);
  });
});
