import { describe, expect, it } from 'vitest';
import { zipSync, strToU8, unzipSync } from 'fflate';
import {
  createEmptyWorkspace,
  type ColumnTable,
  type ContingencyTable,
  type DataTable,
  type GroupedTable,
  type MultipleVariablesTable,
  type NestedTable,
  type PartsOfWholeTable,
  type SurvivalTable,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import {
  BIOTEK_GEN5_RAW_FIXTURE,
  FLOWCYTO_PZFX_HANDOFF_FIXTURE,
  QUANTSTUDIO_QPCR_RAW_FIXTURE,
  SOFTMAX_PRO_RAW_FIXTURE,
  TECAN_MAGELLAN_RAW_FIXTURE,
  createDoseResponseWorkspace,
  createKaplanMeierTable,
  createMultiVarPcaTable,
  createNestedSuperPlotTable,
  createTwoWayRmMissingTable,
  listFixtures,
  getFixtureWorkspace,
  listWorkflowTemplates,
  createWorkspaceFromTemplate,
} from '../src/index.js';
import {
  parseCsvGrid,
  serializeCsvGrid,
  parseLocaleNumber,
} from '../src/codecs/csv.js';
import { parseXml } from '../src/codecs/xml.js';
import {
  serializeWorkspace,
  deserializeWorkspace,
  diffWorkspaces,
  formatWorkspaceDiffMarkdown,
} from '../src/codecs/workspace.js';
import { readPzfx, writePzfx } from '../src/codecs/pzfx.js';
import { readPrismArchive, writePrismArchive } from '../src/codecs/prism.js';
import {
  readXlsxWorkbook,
  writeXlsxWorkbook,
  exportWorkspaceToXlsx,
  importXlsxToWorkspace,
} from '../src/codecs/xlsx.js';
import {
  detectInstrumentFormat,
  parseBiotekGen5,
  parseSoftMaxPro,
  parseTecanMagellan,
  parseQuantStudioQpcr,
  computeLivakDdCt,
  importPlateOrQpcr,
} from '../src/codecs/plates.js';

describe('Canonical .sigcurve.json Workspace Codec & Semantic Diff', () => {
  it('serializes deterministically with sorted keys and supports --no-cache stripping', () => {
    const wsA = createDoseResponseWorkspace();
    // Create a semantically identical clone with reversed key insertion order
    const wsB = JSON.parse(
      JSON.stringify({
        provenance: wsA.provenance,
        layouts: wsA.layouts,
        plots: wsA.plots,
        analyses: wsA.analyses,
        transforms: wsA.transforms,
        tables: wsA.tables,
        updatedAt: wsA.updatedAt,
        createdAt: wsA.createdAt,
        description: wsA.description,
        name: wsA.name,
        id: wsA.id,
        schemaVersion: wsA.schemaVersion,
      }),
    );

    const jsonA = serializeWorkspace(wsA);
    const jsonB = serializeWorkspace(wsB);
    expect(jsonA).toBe(jsonB);

    const roundTripped = deserializeWorkspace(jsonA);
    expect(roundTripped.id).toBe(wsA.id);
    expect(roundTripped.tables).toHaveLength(1);
    expect(roundTripped.tables[0].exclusions).toHaveLength(1);

    // Test computedSnapshot stripping
    wsA.computedSnapshot = {
      evaluatedAt: '2026-01-15T12:00:00.000Z',
      engineVersion: '0.1.0',
      derivedTables: {},
      results: {},
      diagnostics: [],
    };
    const stripped = serializeWorkspace(wsA, { stripComputedSnapshot: true });
    expect(stripped).not.toContain('computedSnapshot');
  });

  it('computes semantic diffs for cell edits, exclusion toggles, and plot style changes', () => {
    const before = createDoseResponseWorkspace();
    const after = deserializeWorkspace(serializeWorkspace(before));

    // Edit one cell
    const xyAfter = after.tables[0] as XYTable;
    xyAfter.series[0].subcolumns[0][0] = 95.0;
    // Toggle exclusion active -> false
    xyAfter.exclusions[0].active = false;
    // Modify plot representation
    after.plots[0].palette = 'viridis';
    after.plots[0].widthMm = 120;

    const diff = diffWorkspaces(before, after);
    expect(diff.identical).toBe(false);
    expect(diff.cellChanges).toHaveLength(1);
    expect(diff.cellChanges[0].before).toBe(99.4);
    expect(diff.cellChanges[0].after).toBe(95.0);
    expect(diff.exclusionChanges).toHaveLength(1);
    expect(diff.exclusionChanges[0].action).toBe('toggled');
    expect(diff.plotDeltas).toHaveLength(1);
    expect(diff.plotDeltas[0].changedFields).toContain('palette');
    expect(diff.plotDeltas[0].changedFields).toContain('widthMm');

    const md = formatWorkspaceDiffMarkdown(diff);
    expect(md).toContain('# SigCurve Semantic Diff');
    expect(md).toContain('Cell Edits');
    expect(md).toContain('Exclusion Audit Trail');
  });
});

describe('CSV/TSV & XXE-Safe XML Codecs', () => {
  it('auto-detects European semicolon/decimal-comma CSV and preserves gene symbols', () => {
    const euroCsv = 'Gene;Control;Treated\nSEPT7;1,25;3,80\nMARCH1;0,95;2,40\n';
    const parsed = parseCsvGrid(euroCsv);
    expect(parsed.delimiter).toBe(';');
    expect(parsed.decimalSeparator).toBe(',');
    expect(parsed.rows[0][0]).toBe('SEPT7');
    expect(parsed.rows[1][0]).toBe('MARCH1');
    expect(parseLocaleNumber(parsed.rows[0][1], parsed.decimalSeparator)).toBeCloseTo(1.25, 10);

    const out = serializeCsvGrid(['Gene', 'Formula'], [['SEPT7', '=CMD()']], { neutralizeFormulas: true });
    expect(out).toContain("'=CMD()");
  });

  it('rejects XXE DOCTYPE and ENTITY declarations in XML', () => {
    const xxePayload = `<?xml version="1.0"?>
<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<GraphPadPrismFile><Table><Title>&xxe;</Title></Table></GraphPadPrismFile>`;
    expect(() => parseXml(xxePayload)).toThrow(/XXE protection/i);
    expect(() => readPzfx(xxePayload)).toThrow(/XXE protection/i);
  });
});

describe('GraphPad Prism .pzfx Codec (All 8 Archetypes + FlowCyto Handoff)', () => {
  it('imports FlowCyto exact TableType="TwoWay" .pzfx handoff losslessly', () => {
    const res = readPzfx(FLOWCYTO_PZFX_HANDOFF_FIXTURE);
    expect(res.createdByProgram).toBe('FlowCyto');
    expect(res.prismXmlVersion).toBe('5.00');
    expect(res.workspace.tables).toHaveLength(1);

    const tbl = res.workspace.tables[0] as GroupedTable;
    expect(tbl.kind).toBe('grouped');
    expect(tbl.name).toBe('FlowCyto Population Summary (pctParent)');
    expect(tbl.rowLabels).toEqual([
      'CD3+ T cells',
      'CD4+ Helper T',
      'CD8+ Cytotoxic T',
      'CD19+ B cells',
      'CD56+ NK cells',
    ]);
    expect(tbl.groups.map((g) => g.name)).toEqual(['Healthy', 'Responder', 'Non-Responder']);
    expect(tbl.subcolumnCount).toBe(4);
    expect(tbl.groups[0].subcolumns[0][0]).toBeCloseTo(68.42, 6);
    // Responder had 3 samples + 1 empty padded subcolumn
    expect(tbl.groups[1].subcolumns[2][2]).toBeCloseTo(41.86, 6);
    expect(tbl.groups[1].subcolumns[3][0]).toBeNull();
  });

  it('round-trips all 8 Prism table archetypes, Mean/SD/N subcolumns, notes, and Excluded="1"', () => {
    const ws = createEmptyWorkspace({ id: 'ws-all8', name: 'All 8 Archetypes', now: '2026-01-15T00:00:00.000Z' });
    ws.notes = [{ id: 'Info0', title: 'Protocol', body: 'Assay Buffer pH 7.4', constants: { Temp: '37C' } }];

    const xySummary: XYTable = {
      id: 'T_XY_SDN',
      name: 'XY Mean/SD/N Table',
      kind: 'xy',
      xTitle: 'Dose',
      xFormat: 'numbers',
      xValues: [1, 10, 100],
      subcolumnFormat: 'mean_sd_n',
      subcolumnCount: 3,
      series: [
        {
          id: 's1',
          name: 'Drug',
          subcolumns: [
            [10.5, 50.2, 92.1],
            [1.2, 3.4, 2.8],
            [3, 3, 3],
          ],
        },
      ],
      exclusions: [
        {
          id: 'ex1',
          cellRef: { columnId: 's1', subcolumnIndex: 0, rowIndex: 1 },
          active: true,
          source: 'manual',
          reason: 'Excluded test point',
          timestamp: '2026-01-15T00:00:00.000Z',
        },
      ],
    };

    const colTbl: ColumnTable = {
      id: 'T_COL',
      name: 'OneWay Column',
      kind: 'column',
      columns: [
        { id: 'c1', name: 'Ctrl', values: [1.1, 2.2, 3.3] },
        { id: 'c2', name: 'Drug', values: [5.5, 6.6, 7.7] },
      ],
      exclusions: [],
    };

    const contTbl: ContingencyTable = {
      id: 'T_CONT',
      name: '2x2 Contingency',
      kind: 'contingency',
      rowLabels: ['Exposed', 'Unexposed'],
      columns: [
        { id: 'o1', name: 'Event', counts: [18, 5] },
        { id: 'o2', name: 'No Event', counts: [12, 25] },
      ],
      exclusions: [],
    };

    const partsTbl: PartsOfWholeTable = {
      id: 'T_PARTS',
      name: 'Cell Types',
      kind: 'parts_of_whole',
      slices: [
        { id: 'sl1', label: 'T cells', value: 55 },
        { id: 'sl2', label: 'B cells', value: 30 },
        { id: 'sl3', label: 'Myeloid', value: 15 },
      ],
      exclusions: [],
    };

    ws.tables = [
      xySummary,
      colTbl,
      createTwoWayRmMissingTable(),
      createNestedSuperPlotTable(),
      contTbl,
      createKaplanMeierTable(),
      partsTbl,
      createMultiVarPcaTable(),
    ];

    const xml = writePzfx(ws);
    expect(xml).toContain('YFormat="SDN"');
    expect(xml).toContain('Excluded="1"');
    expect(xml).toContain('TableType="Nested"');
    expect(xml).toContain('TableType="Survival"');

    const parsed = readPzfx(xml);
    expect(parsed.workspace.tables).toHaveLength(8);
    expect(parsed.workspace.notes?.[0].constants?.Temp).toBe('37C');

    const xyBack = parsed.workspace.tables[0] as XYTable;
    expect(xyBack.kind).toBe('xy');
    expect(xyBack.subcolumnFormat).toBe('mean_sd_n');
    expect(xyBack.exclusions).toHaveLength(1);
    expect(xyBack.exclusions[0].cellRef.rowIndex).toBe(1);
    expect(xyBack.series[0].subcolumns[0][1]).toBeCloseTo(50.2, 6);

    const nestedBack = parsed.workspace.tables[3] as NestedTable;
    expect(nestedBack.kind).toBe('nested');
    expect(nestedBack.groups).toHaveLength(3);
    expect(nestedBack.groups[0].replicates).toHaveLength(3);
    expect(nestedBack.groups[0].replicates[0].values).toHaveLength(10);

    const survBack = parsed.workspace.tables[5] as SurvivalTable;
    expect(survBack.kind).toBe('survival');
    expect(survBack.arms).toHaveLength(2);
    expect(survBack.arms[0].times).toHaveLength(20);

    const mvBack = parsed.workspace.tables[7] as MultipleVariablesTable;
    expect(mvBack.kind).toBe('multiple_variables');
    expect(mvBack.columns[0].values[0]).toBe('S1');
  });
});

describe('GraphPad Prism v10 .prism ZIP Archive Codec', () => {
  it('writes and reads Prism 10 document.json + sheets + tables/content.json + data.csv losslessly', () => {
    const ws = createDoseResponseWorkspace();
    ws.tables.push(createNestedSuperPlotTable(), createKaplanMeierTable());

    const zipBytes = writePrismArchive(ws);
    const entries = unzipSync(zipBytes);
    expect(entries['document.json']).toBeDefined();
    expect(Object.keys(entries).some((k) => /^data\/sheets\/.+\/sheet\.json$/.test(k))).toBe(true);
    expect(Object.keys(entries).some((k) => /^data\/tables\/.+\/content\.json$/.test(k))).toBe(true);
    expect(Object.keys(entries).some((k) => /^data\/tables\/.+\/data\.csv$/.test(k))).toBe(true);

    const readBack = readPrismArchive(zipBytes);
    expect(readBack.workspace.tables).toHaveLength(3);
    const xy = readBack.workspace.tables[0] as XYTable;
    expect(xy.kind).toBe('xy');
    expect(xy.series).toHaveLength(2);
    expect(xy.exclusions).toHaveLength(1);
    expect(xy.series[0].subcolumns[2][5]).toBeCloseTo(92.4, 6);

    const nested = readBack.workspace.tables[1] as NestedTable;
    expect(nested.kind).toBe('nested');
    expect(nested.groups[1].replicates[1].batchId).toBe('Donor 2');

    const surv = readBack.workspace.tables[2] as SurvivalTable;
    expect(surv.kind).toBe('survival');
    expect(surv.arms[1].times[0]).toBe(24);
  });

  it('supports defensive fallback scanning and rejects path traversal in ZIP entries', () => {
    const fallbackZip = zipSync({
      'data/tables/raw_t1/data.csv': strToU8('Control,Treated\n10.2,20.4\n11.1,22.3\n'),
    });
    const res = readPrismArchive(fallbackZip);
    expect(res.workspace.tables).toHaveLength(1);
    expect((res.workspace.tables[0] as ColumnTable).columns[1].values).toEqual([20.4, 22.3]);

    const evilZip = zipSync({ '../escape.txt': strToU8('pwned') });
    expect(() => readPrismArchive(evilZip)).toThrow(/security error/i);
  });
});

describe('Pure-TS OOXML .xlsx Codec (Zero Gene-Date Mangling)', () => {
  it('round-trips multi-sheet workbooks and preserves SEPT7, MARCH1, OCT4, DEC1 verbatim as strings', () => {
    const bytes = writeXlsxWorkbook({
      sheets: [
        {
          name: 'Gene Expression',
          rows: [
            ['Gene', 'SEPT7', 'MARCH1', 'OCT4', 'DEC1', '1-Mar'],
            ['SEPT7', 12.4, 8.2, 4.1, 1.9, 0.5],
            ['MARCH1', 3.7, 19.8, 2.2, 5.4, 1.1],
          ],
        },
        {
          name: 'Dose Summary',
          rows: [
            ['Conc_nM', 'Viability'],
            [0.1, 99.5],
            [100, 12.3],
          ],
        },
      ],
    });

    const wb = readXlsxWorkbook(bytes);
    expect(wb.sheets).toHaveLength(2);
    expect(wb.sheets[0].name).toBe('Gene Expression');
    expect(wb.sheets[0].rows[0]).toEqual(['Gene', 'SEPT7', 'MARCH1', 'OCT4', 'DEC1', '1-Mar']);
    expect(wb.sheets[0].rows[1][0]).toBe('SEPT7');
    expect(wb.sheets[0].rows[2][0]).toBe('MARCH1');
    expect(wb.sheets[0].rows[1][1]).toBeCloseTo(12.4, 8);
    expect(wb.sheets[1].rows[2][1]).toBeCloseTo(12.3, 8);

    // Multi-table workspace round-trip
    const ws = createDoseResponseWorkspace();
    ws.tables.push(createMultiVarPcaTable());
    const wsXlsx = exportWorkspaceToXlsx(ws);
    const imported = importXlsxToWorkspace(wsXlsx);
    expect(imported.tables).toHaveLength(2);
  });
});

describe('Auto-Detecting Plate Reader & QuantStudio qPCR Parsers', () => {
  it('auto-detects and parses BioTek Gen5 multi-read plates + auto-flags OVRFLW wells', () => {
    expect(detectInstrumentFormat(BIOTEK_GEN5_RAW_FIXTURE)).toBe('biotek_gen5');
    const res = parseBiotekGen5(BIOTEK_GEN5_RAW_FIXTURE);
    expect(res.reads).toHaveLength(2);
    expect(res.reads![0].name).toBe('Read 1:450');
    expect(res.overflowWells).toHaveLength(1);
    expect(res.overflowWells[0].well).toBe('A6');
    expect(res.reads![0].matrix[0][5]).toBeNull();
    expect(res.tables[0].exclusions).toHaveLength(1);
    expect(res.tables[0].exclusions[0].reason).toContain('A6');
  });

  it('auto-detects and parses SoftMax Pro and Tecan Magellan / i-control files', () => {
    expect(detectInstrumentFormat(SOFTMAX_PRO_RAW_FIXTURE)).toBe('softmax_pro');
    const sm = parseSoftMaxPro(SOFTMAX_PRO_RAW_FIXTURE);
    expect(sm.reads).toHaveLength(1);
    expect(sm.reads![0].wavelength).toBe('450 nm');
    expect(sm.reads![0].matrix[0][0]).toBeCloseTo(0.124, 6);
    expect(sm.reads![0].matrix[3][3]).toBeCloseTo(2.401, 6);

    expect(detectInstrumentFormat(TECAN_MAGELLAN_RAW_FIXTURE)).toBe('tecan_magellan');
    const tc = parseTecanMagellan(TECAN_MAGELLAN_RAW_FIXTURE);
    expect(tc.reads).toHaveLength(1);
    expect(tc.reads![0].matrix[0][0]).toBeCloseTo(0.105, 6);
    expect(tc.reads![0].matrix[3][3]).toBeCloseTo(1.798, 6);
  });

  it('auto-detects QuantStudio qPCR and computes exact Livak 2^(-ΔΔCt) fold changes', () => {
    expect(detectInstrumentFormat(QUANTSTUDIO_QPCR_RAW_FIXTURE)).toBe('quantstudio_qpcr');
    const qpcr = parseQuantStudioQpcr(QUANTSTUDIO_QPCR_RAW_FIXTURE);
    expect(qpcr.results.length).toBeGreaterThanOrEqual(19);
    expect(qpcr.amplificationData).toHaveLength(6);
    expect(qpcr.undeterminedWells).toContain('C1');

    const ddct = computeLivakDdCt(qpcr, {
      referenceGene: 'GAPDH',
      calibratorSample: 'Untreated',
    });
    expect(ddct.perTargetTables).toHaveLength(1);
    const il6Tbl = ddct.perTargetTables[0];
    expect(il6Tbl.name).toContain('IL6');

    const untVals = il6Tbl.columns.find((c) => c.name === 'Untreated')!.values as number[];
    const lpsVals = il6Tbl.columns.find((c) => c.name === 'LPS_6h')!.values as number[];
    const drugVals = il6Tbl.columns.find((c) => c.name === 'LPS_Drug')!.values as number[];
    const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;

    // Untreated calibrator geometric/arithmetic mean fold change ~ 1.0
    expect(mean(untVals)).toBeCloseTo(1.0, 1);
    // LPS_6h IL6 ΔΔCt ≈ (23.45 - 18.52) - (27.82 - 18.45) = 4.93 - 9.37 = -4.44 -> 2^4.44 ≈ 21.7
    expect(mean(lpsVals)).toBeGreaterThan(20);
    expect(mean(lpsVals)).toBeLessThan(24);
    // LPS_Drug strongly reduces IL6 induction relative to LPS_6h (~3.2x)
    expect(mean(drugVals)).toBeGreaterThan(2.8);
    expect(mean(drugVals)).toBeLessThan(3.8);

    // Unified importer with qpcrDdCt option
    const unified = importPlateOrQpcr(QUANTSTUDIO_QPCR_RAW_FIXTURE, {
      qpcrDdCt: { referenceGene: 'GAPDH', calibratorSample: 'Untreated' },
    });
    expect(unified.format).toBe('quantstudio_qpcr');
    expect(unified.tables.length).toBeGreaterThanOrEqual(2);
  });
});

describe('Catalogs & Built-in Biomedical Fixtures', () => {
  it('exposes all curated templates and realistic biomedical fixtures', () => {
    const fixtures = listFixtures();
    expect(fixtures.length).toBeGreaterThanOrEqual(6);
    for (const f of fixtures) {
      const ws = getFixtureWorkspace(f.id);
      expect(ws).toBeDefined();
      expect(ws!.tables.length).toBeGreaterThan(0);
    }

    const templates = listWorkflowTemplates();
    expect(templates.length).toBeGreaterThanOrEqual(10);
    const tplWs = createWorkspaceFromTemplate('nested-superplot');
    expect(tplWs.plots[0].representation).toBe('superplot');
  });
});
