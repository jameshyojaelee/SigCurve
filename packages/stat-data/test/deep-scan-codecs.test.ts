import { describe, expect, it } from 'vitest';
import { deflateSync, strToU8, zipSync } from 'fflate';
import { evaluateWorkspace } from '@sigcurve/stat-core';
import {
  createEmptyWorkspace,
  getEffectiveCellValue,
  parseWorkspace,
  type ColumnTable,
  type ContingencyTable,
  type GroupedTable,
  type MultipleVariablesTable,
  type NestedTable,
  type PartsOfWholeTable,
  type SurvivalTable,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import {
  autoDetectTidyMapping,
  detectCsvDelimiter,
  detectDecimalSeparator,
  parseCsvGrid,
  parseLocaleNumber,
  parseRfc4180,
  pivotTidyCsvToPrismTable,
  serializeTableToTidyCsv,
} from '../src/codecs/csv.js';
import {
  SUITE_HANDOFF_PROTOCOL,
  decodeSuiteHandoffHash,
  encodeSuiteHandoffHash,
  importSuiteHandoffToWorkspace,
  type SuiteHandoffPayload,
} from '../src/codecs/handoff.js';
import { readPrismArchive, writePrismArchive } from '../src/codecs/prism.js';
import { readPzfx, writePzfx } from '../src/codecs/pzfx.js';
import { diffWorkspaces, formatWorkspaceDiffMarkdown } from '../src/codecs/workspace.js';
import { importXlsxToWorkspace, readXlsxWorkbook, writeXlsxWorkbook } from '../src/codecs/xlsx.js';
import { assertXmlSafe, parseXml } from '../src/codecs/xml.js';

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

const NOW = '2026-12-20T00:00:00.000Z';

describe('Deep-Scan Wave 1 — Core Codec Hardening (Probe 5 C1–C6, H1–H5, M1–M5, L1 + Probe 4 C4)', () => {
  // -------------------------------------------------------------------------
  // C1: Canonical mean_ci_n 4-subcol asymmetric contract + Probe 4 C4 exclusions
  // -------------------------------------------------------------------------
  describe('C1: Canonical mean_ci_n contract across pzfx, prism, csv & tidy CSV exclusions', () => {
    it('reads .pzfx upper-lower-limits, low-high, and plus-minus into 4-subcol mean_ci_n [mean, lower, upper, nulls] and round-trips via writePzfx', () => {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<GraphPadPrismFile PrismXMLVersion="5.00">
  <Table ID="T1" XFormat="numbers" YFormat="upper-lower-limits" Replicates="3" TableType="XY">
    <Title>Upper Lower XY</Title>
    <XColumn Subcolumns="1"><Title>X</Title><Subcolumn><d>1</d><d>2</d></Subcolumn></XColumn>
    <YColumn Subcolumns="3">
      <Title>Drug</Title>
      <Subcolumn><d>100</d><d>200</d></Subcolumn>
      <Subcolumn><d Excluded="1">115</d><d>220</d></Subcolumn>
      <Subcolumn><d>90</d><d>185</d></Subcolumn>
    </YColumn>
  </Table>
  <Table ID="T2" XFormat="none" YFormat="low-high" Replicates="3" TableType="TwoWay">
    <Title>Low High Grouped</Title>
    <RowTitlesColumn><Subcolumn><d>Day 0</d><d>Day 7</d></Subcolumn></RowTitlesColumn>
    <YColumn Subcolumns="3">
      <Title>Arm A</Title>
      <Subcolumn><d>50</d><d>80</d></Subcolumn>
      <Subcolumn><d>42</d><d>70</d></Subcolumn>
      <Subcolumn><d>61</d><d>95</d></Subcolumn>
    </YColumn>
  </Table>
  <Table ID="T3" XFormat="numbers" YFormat="plus-minus" Replicates="3" TableType="XY">
    <Title>Plus Minus XY</Title>
    <XColumn Subcolumns="1"><Title>Dose</Title><Subcolumn><d>1</d><d>10</d></Subcolumn></XColumn>
    <YColumn Subcolumns="3">
      <Title>Resp</Title>
      <Subcolumn><d>100</d><d>200</d></Subcolumn>
      <Subcolumn><d>12</d><d>25</d></Subcolumn>
      <Subcolumn><d>8</d><d>15</d></Subcolumn>
    </YColumn>
  </Table>
</GraphPadPrismFile>`;

      const res = readPzfx(xml, { now: NOW });
      const xyUL = res.workspace.tables[0] as XYTable;
      expect(xyUL.subcolumnFormat).toBe('mean_ci_n');
      expect(xyUL.subcolumnCount).toBe(4);
      expect(xyUL.series[0].subcolumns).toEqual([
        [100, 200],
        [90, 185],
        [115, 220],
        [null, null],
      ]);
      // Exclusion on input subcolumn 1 (upper) must map to subcolumn 2 (ci_upper)
      expect(xyUL.exclusions).toHaveLength(1);
      expect(xyUL.exclusions[0].cellRef).toEqual({
        columnId: xyUL.series[0].id,
        subcolumnIndex: 2,
        rowIndex: 0,
      });

      const grpLH = res.workspace.tables[1] as GroupedTable;
      expect(grpLH.subcolumnFormat).toBe('mean_ci_n');
      expect(grpLH.subcolumnCount).toBe(4);
      expect(grpLH.groups[0].subcolumns).toEqual([
        [50, 80],
        [42, 70],
        [61, 95],
        [null, null],
      ]);

      const xyPM = res.workspace.tables[2] as XYTable;
      expect(xyPM.subcolumnFormat).toBe('mean_ci_n');
      expect(xyPM.subcolumnCount).toBe(4);
      expect(xyPM.series[0].subcolumns).toEqual([
        [100, 200],
        [92, 185],
        [112, 225],
        [null, null],
      ]);

      // Write 4-subcol mean_ci_n back to .pzfx -> upper-lower-limits [mean, upper, lower] -> round-trip lossless
      const written4 = writePzfx([xyUL, grpLH]);
      expect(written4).toContain('YFormat="upper-lower-limits"');
      const rt4 = readPzfx(written4, { now: NOW });
      const rtXy = rt4.workspace.tables[0] as XYTable;
      expect(rtXy.series[0].subcolumns).toEqual([
        [100, 200],
        [90, 185],
        [115, 220],
        [null, null],
      ]);
      expect(rtXy.exclusions[0].cellRef.subcolumnIndex).toBe(2);

      // Write 3-subcol symmetric mean_ci_n [mean, halfwidth, n] -> upper-lower-limits [mean, mean+hw, mean-hw]
      const sym3: XYTable = {
        id: 'sym-ci',
        name: 'Symmetric CI',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2],
        subcolumnFormat: 'mean_ci_n',
        subcolumnCount: 3,
        series: [
          {
            id: 's1',
            name: 'S1',
            subcolumns: [
              [100, 200],
              [10, 20],
              [5, 5],
            ],
          },
        ],
        exclusions: [],
      };
      const written3 = writePzfx([sym3]);
      const rt3 = readPzfx(written3, { now: NOW }).workspace.tables[0] as XYTable;
      expect(rt3.subcolumnFormat).toBe('mean_ci_n');
      expect(rt3.series[0].subcolumns).toEqual([
        [100, 200],
        [90, 180],
        [110, 220],
        [null, null],
      ]);

      // Tidy CSV serializes 4-subcol as ci_lower/ci_upper/n and 3-subcol as ci_error/n
      const csv4 = serializeTableToTidyCsv(xyUL);
      expect(csv4.split('\n')[0]).toBe('x,series,mean,ci_lower,ci_upper,n,excluded');
      expect(csv4).toContain('1,Drug,100,90,115,,false');
      const csv3 = serializeTableToTidyCsv(sym3);
      expect(csv3.split('\n')[0]).toBe('x,series,mean,ci_error,n,excluded');
      expect(csv3).toContain('1,S1,100,10,5,false');
    });

    it('converts native Prism 10 y_upper_lower, y_high_low, y_low_high, y_plus_minus into canonical 4-subcol mean_ci_n', () => {
      const makeNative = (dataFormat: string, csv: string) =>
        zipSync({
          'document.json': strToU8(JSON.stringify({ sheets: { data: ['sh1'] } })),
          'data/sheets/sh1/sheet.json': strToU8(
            JSON.stringify({
              table: { uid: 'tbl1', format: 'xy', dataFormat, xDataSet: 'x1', dataSets: ['d1'] },
            }),
          ),
          'data/sets/x1.json': strToU8(JSON.stringify({ format: 'y_single' })),
          'data/sets/d1.json': strToU8(JSON.stringify({ format: dataFormat })),
          'data/tables/tbl1/data.csv': strToU8(csv),
        });

      const tUL = readPrismArchive(makeNative('y_upper_lower', '1,100,115,90\n2,200,220,180\n'))
        .workspace.tables[0] as XYTable;
      expect(tUL.subcolumnFormat).toBe('mean_ci_n');
      expect(tUL.subcolumnCount).toBe(4);
      expect(tUL.series[0].subcolumns).toEqual([
        [100, 200],
        [90, 180],
        [115, 220],
        [null, null],
      ]);

      const tHL = readPrismArchive(makeNative('y_high_low', '1,100,115,90\n'))
        .workspace.tables[0] as XYTable;
      expect(tHL.series[0].subcolumns).toEqual([[100], [90], [115], [null]]);

      const tLH = readPrismArchive(makeNative('y_low_high', '1,100,90,115\n'))
        .workspace.tables[0] as XYTable;
      expect(tLH.series[0].subcolumns).toEqual([[100], [90], [115], [null]]);

      const tPM = readPrismArchive(makeNative('y_plus_minus', '1,100,12,8\n'))
        .workspace.tables[0] as XYTable;
      expect(tPM.series[0].subcolumns).toEqual([[100], [92], [112], [null]]);
    });

    it('Probe 4 C4: serializeTableToTidyCsv respects non-destructive exclusions across all table archetypes', () => {
      const makeEx = (id: string, columnId: string, subcolumnIndex: number, rowIndex: number) => ({
        id,
        cellRef: { columnId, subcolumnIndex, rowIndex },
        active: true,
        source: 'manual' as const,
        reason: 'test',
        timestamp: NOW,
      });

      // 1. XY __x__ exclusion (replicate & summary)
      const xy: XYTable = {
        id: 'xy-ex',
        name: 'XY Ex',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [{ id: 's1', name: 'S1', subcolumns: [[10, 20]] }],
        exclusions: [makeEx('ex-x', '__x__', 0, 0)],
      };
      const xyCsv = serializeTableToTidyCsv(xy);
      expect(xyCsv).toContain('1,S1,1,10,true');
      expect(xyCsv).toContain('2,S1,1,20,false');

      // 2. Nested replicate-ID exclusion
      const nested: NestedTable = {
        id: 'nst-ex',
        name: 'Nested Ex',
        kind: 'nested',
        groups: [
          {
            id: 'g1',
            name: 'Ctrl',
            replicates: [{ id: 'rep-custom', name: 'D1', batchId: 'D1', values: [10, 999] }],
          },
        ],
        exclusions: [makeEx('ex-rep', 'rep-custom', 0, 1)],
      };
      const nestedCsv = serializeTableToTidyCsv(nested);
      expect(nestedCsv).toContain('Ctrl,D1,10,false');
      expect(nestedCsv).toContain('Ctrl,D1,999,true');

      // 3. Survival status exclusion (subcolumnIndex: 1)
      const surv: SurvivalTable = {
        id: 'surv-ex',
        name: 'Surv Ex',
        kind: 'survival',
        arms: [{ id: 'a1', name: 'Arm1', times: [10, 20], status: [1, 0] }],
        exclusions: [makeEx('ex-st', 'a1', 1, 1)],
      };
      const survCsv = serializeTableToTidyCsv(surv);
      expect(survCsv).toContain('Arm1,10,1');
      expect(survCsv).not.toContain('Arm1,20,0');

      // 4. Contingency exclusion
      const cont: ContingencyTable = {
        id: 'cont-ex',
        name: 'Cont Ex',
        kind: 'contingency',
        rowLabels: ['Alive', 'Dead'],
        columns: [
          { id: 'c1', name: 'Veh', counts: [10, 2] },
          { id: 'c2', name: 'Drug', counts: [16, 12] },
        ],
        exclusions: [makeEx('ex-cont', 'c2', 0, 0)],
      };
      const contCsv = serializeTableToTidyCsv(cont);
      expect(contCsv).not.toContain('Alive,Drug,16');
      expect(contCsv).toContain('Dead,Drug,12');

      // 5. PartsOfWhole exclusions across all addressing schemes
      const pow: PartsOfWholeTable = {
        id: 'pow-ex',
        name: 'Pow Ex',
        kind: 'parts_of_whole',
        slices: [
          { id: 'sl1', label: 'A', value: 10 },
          { id: 'sl2', label: 'B', value: 20 },
          { id: 'sl3', label: 'C', value: 30 },
          { id: 'sl4', label: 'D', value: 40 },
        ],
        exclusions: [
          makeEx('ex-p1', 'sl2', 0, 1),
          makeEx('ex-p2', 'values', 0, 2),
          makeEx('ex-p3', 'slices', 0, 3),
        ],
      };
      const powCsv = serializeTableToTidyCsv(pow);
      expect(powCsv).toContain('A,10');
      expect(powCsv).not.toContain('B,20');
      expect(powCsv).not.toContain('C,30');
      expect(powCsv).not.toContain('D,40');

      // 6. MultipleVariables exclusion
      const mv: MultipleVariablesTable = {
        id: 'mv-ex',
        name: 'MV Ex',
        kind: 'multiple_variables',
        columns: [
          { id: 'v1', name: 'X', kind: 'numeric', values: [1, 999] },
          { id: 'v2', name: 'Y', kind: 'numeric', values: [2, 4] },
        ],
        exclusions: [makeEx('ex-mv', 'v1', 0, 1)],
      };
      const mvCsv = serializeTableToTidyCsv(mv);
      expect(mvCsv).toContain('1,2');
      expect(mvCsv).toContain(',4');
      expect(mvCsv).not.toContain('999');
    });
  });

  // -------------------------------------------------------------------------
  // C2: Native Prism 10 countNativeDataSetSubcolumns & dsJson.format fallback
  // -------------------------------------------------------------------------
  describe('C2: Native Prism 10 subcolumn counting & dsJson.format fallback', () => {
    it('does not left-shift XY columns when sheet.table omits dataFormat and X has y_sd / x_sd error', () => {
      const archive = zipSync({
        'document.json': strToU8(JSON.stringify({ sheets: { data: ['sh-xy'] } })),
        'data/sheets/sh-xy/sheet.json': strToU8(
          JSON.stringify({
            title: 'XY Omitted Format',
            table: {
              uid: 'tbl-xy',
              format: 'xy',
              xDataSet: 'X1',
              dataSets: ['D1'],
            },
          }),
        ),
        'data/sets/X1.json': strToU8(JSON.stringify({ title: 'Conc', format: 'x_sd' })),
        'data/sets/D1.json': strToU8(JSON.stringify({ title: 'Drug', format: 'y_sd_n' })),
        'data/tables/tbl-xy/data.csv': strToU8('10,0.5,100,12,5\n20,1.0,200,18,5\n'),
      });

      const xy = readPrismArchive(archive).workspace.tables[0] as XYTable;
      expect(xy.xFormat).toBe('mean_sd');
      expect(xy.xValues).toEqual([10, 20]);
      expect(xy.xError).toEqual([0.5, 1.0]);
      expect(xy.subcolumnFormat).toBe('mean_sd_n');
      expect(xy.subcolumnCount).toBe(3);
      expect(xy.series[0].subcolumns).toEqual([
        [100, 200],
        [12, 18],
        [5, 5],
      ]);
    });

    it('checks implied summary subcolumn count before replicatesCount=1 on Grouped y_sd_n', () => {
      const archive = zipSync({
        'document.json': strToU8(JSON.stringify({ sheets: { data: ['sh-grp'] } })),
        'data/sheets/sh-grp/sheet.json': strToU8(
          JSON.stringify({
            title: 'Grouped SD N',
            table: {
              uid: 'tbl-grp',
              format: 'grouped',
              dataFormat: 'y_sd_n',
              replicatesCount: 1,
              rowTitlesDataSet: 'RT',
              dataSets: ['D2A', 'D2B'],
            },
          }),
        ),
        'data/sets/D2A.json': strToU8(JSON.stringify({ title: 'Ctrl', format: 'y_sd_n' })),
        'data/sets/D2B.json': strToU8(JSON.stringify({ title: 'Drug', format: 'y_sd_n' })),
        'data/tables/tbl-grp/data.csv': strToU8(
          'Row1,10,1.5,6,20,2.5,6\nRow2,15,2.0,6,25,3.0,6\n',
        ),
      });

      const grp = readPrismArchive(archive).workspace.tables[0] as GroupedTable;
      expect(grp.subcolumnFormat).toBe('mean_sd_n');
      expect(grp.subcolumnCount).toBe(3);
      expect(grp.groups[0].subcolumns).toEqual([
        [10, 15],
        [1.5, 2.0],
        [6, 6],
      ]);
      expect(grp.groups[1].subcolumns).toEqual([
        [20, 25],
        [2.5, 3.0],
        [6, 6],
      ]);
    });

    it('handles x_se, x_low_high, and x_plus_minus native X formats accurately', () => {
      const mk = (xFmt: string, csv: string) =>
        zipSync({
          'document.json': strToU8(JSON.stringify({ sheets: { data: ['s'] } })),
          'data/sheets/s/sheet.json': strToU8(
            JSON.stringify({
              table: { uid: 't', format: 'xy', xDataSet: 'x', dataSets: ['y'] },
            }),
          ),
          'data/sets/x.json': strToU8(JSON.stringify({ format: xFmt })),
          'data/sets/y.json': strToU8(JSON.stringify({ format: 'y_single' })),
          'data/tables/t/data.csv': strToU8(csv),
        });

      const se = readPrismArchive(mk('x_se', '10,0.4,50\n')).workspace.tables[0] as XYTable;
      expect(se.xFormat).toBe('mean_sem');
      expect(se.xError).toEqual([0.4]);
      expect(se.series[0].subcolumns).toEqual([[50]]);

      const lh = readPrismArchive(mk('x_low_high', '10,8,13,50\n')).workspace.tables[0] as XYTable;
      expect(lh.xFormat).toBe('mean_ci');
      expect(lh.xError).toEqual([8]);
      expect(lh.xErrorUpper).toEqual([13]);
      expect(lh.series[0].subcolumns).toEqual([[50]]);

      const pm = readPrismArchive(mk('x_plus_minus', '10,3,2,50\n')).workspace.tables[0] as XYTable;
      expect(pm.xFormat).toBe('mean_ci');
      expect(pm.xError).toEqual([8]);
      expect(pm.xErrorUpper).toEqual([13]);
      expect(pm.series[0].subcolumns).toEqual([[50]]);
    });
  });

  // -------------------------------------------------------------------------
  // C3: .pzfx YFormat="CV", "CVN", and "plus-minus"
  // -------------------------------------------------------------------------
  describe('C3: .pzfx YFormat CV, CVN, and plus-minus', () => {
    it('converts %CV to SD = |Mean| * (%CV / 100) for CV and CVN and maps to mean_sd_n', () => {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<GraphPadPrismFile PrismXMLVersion="5.00">
  <Table ID="TCV" XFormat="numbers" YFormat="CV" Replicates="2" TableType="XY">
    <Title>CV Table</Title>
    <XColumn Subcolumns="1"><Title>X</Title><Subcolumn><d>1</d><d>2</d></Subcolumn></XColumn>
    <YColumn Subcolumns="2">
      <Title>Assay</Title>
      <Subcolumn><d>100</d><d>-50</d></Subcolumn>
      <Subcolumn><d>10</d><d>20</d></Subcolumn>
    </YColumn>
  </Table>
  <Table ID="TCVN" XFormat="none" YFormat="CVN" Replicates="3" TableType="TwoWay">
    <Title>CVN Table</Title>
    <RowTitlesColumn><Subcolumn><d>R1</d></Subcolumn></RowTitlesColumn>
    <YColumn Subcolumns="3">
      <Title>Grp</Title>
      <Subcolumn><d>200</d></Subcolumn>
      <Subcolumn><d>15</d></Subcolumn>
      <Subcolumn><d>6</d></Subcolumn>
    </YColumn>
  </Table>
</GraphPadPrismFile>`;

      const res = readPzfx(xml, { now: NOW });
      const tcv = res.workspace.tables[0] as XYTable;
      expect(tcv.subcolumnFormat).toBe('mean_sd_n');
      expect(tcv.series[0].subcolumns).toEqual([
        [100, -50],
        [10, 10],
      ]);

      const tcvn = res.workspace.tables[1] as GroupedTable;
      expect(tcvn.subcolumnFormat).toBe('mean_sd_n');
      expect(tcvn.groups[0].subcolumns).toEqual([[200], [30], [6]]);
    });
  });

  // -------------------------------------------------------------------------
  // C4: CSV pivotTidyCsvToPrismTable Grouped RM subject alignment
  // -------------------------------------------------------------------------
  describe('C4: Grouped RM CSV pivot aligns subcolumns by subject key', () => {
    it('preserves subject pairing when rows are reordered or subjects are missing', () => {
      const csv = [
        'timepoint,treatment,mouse,response',
        'Day0,Vehicle,Mouse1,100',
        'Day0,Vehicle,Mouse2,200',
        'Day0,Vehicle,Mouse3,300',
        'Day7,Vehicle,Mouse3,310',
        'Day7,Vehicle,Mouse2,210',
        'Day0,Drug,Mouse4,150',
        'Day0,Drug,Mouse5,250',
        'Day7,Drug,Mouse5,260',
        'Day7,Drug,Mouse4,160',
      ].join('\n');

      const tbl = pivotTidyCsvToPrismTable(csv, {
        targetKind: 'grouped',
        xOrRowColumn: 'timepoint',
        groupColumn: 'treatment',
        batchOrReplicateColumn: 'mouse',
        valueColumn: 'response',
      }) as GroupedTable;

      expect(tbl.kind).toBe('grouped');
      expect(tbl.rowLabels).toEqual(['Day0', 'Day7']);
      expect(tbl.repeatedMeasures?.rowFactor).toBe(true);
      expect(tbl.groups[0].name).toBe('Vehicle');
      expect(tbl.groups[0].subcolumns).toEqual([
        [100, null], // Mouse1
        [200, 210], // Mouse2
        [300, 310], // Mouse3
      ]);
      expect(tbl.groups[1].name).toBe('Drug');
      expect(tbl.groups[1].subcolumns).toEqual([
        [150, 160], // Mouse4
        [250, 260], // Mouse5
        [null, null],
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // C5: CSV detectCsvDelimiter multiline quotes & European 1.234,56
  // -------------------------------------------------------------------------
  describe('C5: Quote-aware multiline delimiter detection & European thousands+decimal', () => {
    it('detects semicolon delimiter across quoted multiline fields containing commas', () => {
      const csv = [
        'Name;Notes;Value',
        '"Sample 1";"Line 1, with comma, here',
        'Line 2, with comma, here";1,5',
        '"Sample 2";"More, commas, inside',
        'quoted, multiline, note";2,5',
      ].join('\n');

      expect(detectCsvDelimiter(csv)).toBe(';');
      const grid = parseCsvGrid(csv);
      expect(grid.delimiter).toBe(';');
      expect(grid.decimalSeparator).toBe(',');
      expect(grid.headers).toEqual(['Name', 'Notes', 'Value']);
      expect(grid.rows).toHaveLength(2);
      expect(parseLocaleNumber(grid.rows[0][2], grid.decimalSeparator)).toBeCloseTo(1.5, 10);
    });

    it('detects semicolon + decimal comma on European thousands+decimal CSV (1.234,56)', () => {
      const lines = ['A;B;C'];
      for (let i = 0; i < 10; i++) {
        lines.push(`${i + 1}.234,56;${i + 2}.345,67;${i + 3}.456,78`);
      }
      const csv = lines.join('\n') + '\n';
      expect(detectCsvDelimiter(csv)).toBe(';');
      const grid = parseCsvGrid(csv);
      expect(grid.delimiter).toBe(';');
      expect(grid.decimalSeparator).toBe(',');
      expect(detectDecimalSeparator(grid.rows, ';')).toBe(',');
      expect(parseLocaleNumber(grid.rows[0][0], grid.decimalSeparator)).toBeCloseTo(1234.56, 10);
      expect(parseLocaleNumber(grid.rows[0][1], grid.decimalSeparator)).toBeCloseTo(2345.67, 10);
    });
  });

  // -------------------------------------------------------------------------
  // C6: XLSX dynamic sharedStrings target & non-r: XML relationship prefixes
  // -------------------------------------------------------------------------
  describe('C6: XLSX dynamic sharedStrings path & non-r: sheet relationship prefixes', () => {
    it('resolves non-hardcoded SharedStrings.xml and non-r: ns1:id sheet targets accurately', () => {
      const xlsx = zipSync({
        'xl/workbook.xml': strToU8(
          `<?xml version="1.0" encoding="UTF-8"?>` +
            `<ns0:workbook xmlns:ns0="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:ns1="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
            `<ns0:sheets>` +
            `<ns0:sheet name="SecondFirst" sheetId="1" ns1:id="rId2"/>` +
            `<ns0:sheet name="FirstSecond" sheetId="2" ns1:id="rId1"/>` +
            `</ns0:sheets></ns0:workbook>`,
        ),
        'xl/_rels/workbook.xml.rels': strToU8(
          `<?xml version="1.0" encoding="UTF-8"?>` +
            `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
            `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
            `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
            `<Relationship Id="rIdSS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="SharedStrings.xml"/>` +
            `</Relationships>`,
        ),
        'xl/SharedStrings.xml': strToU8(
          `<?xml version="1.0" encoding="UTF-8"?>` +
            `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">` +
            `<si><t>SEPT7</t></si><si><t>MARCH1</t></si></sst>`,
        ),
        'xl/worksheets/sheet1.xml': strToU8(
          `<?xml version="1.0" encoding="UTF-8"?>` +
            `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
            `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>111</v></c></row>` +
            `</sheetData></worksheet>`,
        ),
        'xl/worksheets/sheet2.xml': strToU8(
          `<?xml version="1.0" encoding="UTF-8"?>` +
            `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
            `<row r="1"><c r="A1" t="s"><v>1</v></c><c r="B1"><v>222</v></c></row>` +
            `</sheetData></worksheet>`,
        ),
      });

      const wb = readXlsxWorkbook(xlsx);
      expect(wb.sheets).toHaveLength(2);
      expect(wb.sheets[0].name).toBe('SecondFirst');
      expect(wb.sheets[0].rows[0]).toEqual(['MARCH1', 222]);
      expect(wb.sheets[1].name).toBe('FirstSecond');
      expect(wb.sheets[1].rows[0]).toEqual(['SEPT7', 111]);
    });
  });

  // -------------------------------------------------------------------------
  // H1: .pzfx XFormat read/write, date/time warning, and all xSubs exclusions
  // -------------------------------------------------------------------------
  describe('H1: .pzfx XFormat round-trip, date/time warning, and X-error exclusions', () => {
    it('preserves SD, SE, low-high, upper-lower-limits, plus-minus XFormats and exclusions across all xSubs', () => {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<GraphPadPrismFile PrismXMLVersion="5.00">
  <Table ID="XSE" XFormat="SE" YFormat="replicates" Replicates="1" TableType="XY">
    <Title>X SEM</Title>
    <XColumn Subcolumns="2">
      <Title>Time</Title>
      <Subcolumn><d>10</d><d>20</d></Subcolumn>
      <Subcolumn><d Excluded="1">0.5</d><d>0.8</d></Subcolumn>
    </XColumn>
    <YColumn Subcolumns="1"><Title>Y</Title><Subcolumn><d>1</d><d>2</d></Subcolumn></YColumn>
  </Table>
  <Table ID="XLH" XFormat="low-high" YFormat="replicates" Replicates="1" TableType="XY">
    <Title>X Low High</Title>
    <XColumn Subcolumns="3">
      <Title>Conc</Title>
      <Subcolumn><d>10</d></Subcolumn>
      <Subcolumn><d Excluded="1">8</d></Subcolumn>
      <Subcolumn><d Excluded="1">13</d></Subcolumn>
    </XColumn>
    <YColumn Subcolumns="1"><Title>Y</Title><Subcolumn><d>5</d></Subcolumn></YColumn>
  </Table>
  <Table ID="XDATE" XFormat="date" YFormat="replicates" Replicates="1" TableType="XY">
    <Title>X Date</Title>
    <XColumn Subcolumns="1"><Title>Date</Title><Subcolumn><d>2026-01-01</d></Subcolumn></XColumn>
    <YColumn Subcolumns="1"><Title>Y</Title><Subcolumn><d>42</d></Subcolumn></YColumn>
  </Table>
</GraphPadPrismFile>`;

      const res = readPzfx(xml, { now: NOW });
      expect(res.warnings.some((w) => /date/i.test(w))).toBe(true);

      const xse = res.workspace.tables[0] as XYTable;
      expect(xse.xFormat).toBe('mean_sem');
      expect(xse.xError).toEqual([0.5, 0.8]);
      expect(xse.exclusions.map((e) => e.cellRef)).toContainEqual({
        columnId: '__x__',
        subcolumnIndex: 1,
        rowIndex: 0,
      });

      const xlh = res.workspace.tables[1] as XYTable;
      expect(xlh.xFormat).toBe('mean_ci');
      expect(xlh.xError).toEqual([8]);
      expect(xlh.xErrorUpper).toEqual([13]);
      expect(xlh.exclusions.map((e) => e.cellRef)).toEqual([
        { columnId: '__x__', subcolumnIndex: 1, rowIndex: 0 },
        { columnId: '__x__', subcolumnIndex: 2, rowIndex: 0 },
      ]);

      // Round-trip through writePzfx -> readPzfx without losing xFormat, xError, xErrorUpper, or exclusions!
      const rt = readPzfx(writePzfx([xse, xlh]), { now: NOW });
      const rtSe = rt.workspace.tables[0] as XYTable;
      expect(rtSe.xFormat).toBe('mean_sem');
      expect(rtSe.xError).toEqual([0.5, 0.8]);
      expect(rtSe.exclusions.map((e) => e.cellRef)).toContainEqual({
        columnId: '__x__',
        subcolumnIndex: 1,
        rowIndex: 0,
      });

      const rtLh = rt.workspace.tables[1] as XYTable;
      expect(rtLh.xFormat).toBe('mean_ci');
      expect(rtLh.xError).toEqual([8]);
      expect(rtLh.xErrorUpper).toEqual([13]);
      expect(rtLh.exclusions.map((e) => e.cellRef)).toEqual([
        { columnId: '__x__', subcolumnIndex: 1, rowIndex: 0 },
        { columnId: '__x__', subcolumnIndex: 2, rowIndex: 0 },
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // H2 & M1: .prism round-trip fidelity
  // -------------------------------------------------------------------------
  describe('H2 & M1: .prism round-trip fidelity (exclusions, gaps, empty subcolumns, metadata)', () => {
    it('round-trips Nested replicateIds/exclusions/labels, Survival (null,null) gaps, Grouped overflow rows/RM, XY empty subcolumns, MV units/levels/ordinal/rowTitles, and trailing nulls', () => {
      const nested: NestedTable = {
        id: 't-nested',
        name: 'Nested RT',
        kind: 'nested',
        groupFactorName: 'Treatment',
        bioReplicateLabel: 'Donor',
        groups: [
          {
            id: 'ng1',
            name: 'Ctrl',
            replicates: [
              { id: 'custom-donor-1', name: 'Donor Alpha', batchId: 'D1', values: [10, 12, null] },
            ],
          },
        ],
        exclusions: [
          {
            id: 'ex-n1',
            cellRef: { columnId: 'custom-donor-1', subcolumnIndex: 0, rowIndex: 1 },
            active: true,
            source: 'manual',
            reason: 'artifact',
            timestamp: NOW,
          },
        ],
      };

      const survival: SurvivalTable = {
        id: 't-surv',
        name: 'Survival RT',
        kind: 'survival',
        arms: [{ id: 'arm1', name: 'Arm 1', times: [10, null, 20, 30], status: [1, null, 0, 1] }],
        exclusions: [
          {
            id: 'ex-s1',
            cellRef: { columnId: 'arm1', subcolumnIndex: 0, rowIndex: 3 },
            active: true,
            source: 'manual',
            reason: 'lost',
            timestamp: NOW,
          },
        ],
      };

      const grouped: GroupedTable = {
        id: 't-grp',
        name: 'Grouped RT',
        kind: 'grouped',
        rowLabels: ['', 'Row 2'],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        repeatedMeasures: { rowFactor: true, columnFactor: false, subjectIds: ['S1'] },
        groups: [
          { id: 'g1', name: 'Empty', subcolumns: [] },
          { id: 'g2', name: 'Filled', subcolumns: [[10, 20, 30]] },
        ],
        exclusions: [],
      };

      const xy: XYTable = {
        id: 't-xy',
        name: 'XY Empty Series',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [
          { id: 's1', name: 'Empty', subcolumns: [] },
          { id: 's2', name: 'Populated', subcolumns: [[100, 200]] },
        ],
        exclusions: [],
      };

      const mv: MultipleVariablesTable = {
        id: 't-mv',
        name: 'MV RT',
        kind: 'multiple_variables',
        rowTitles: ['Patient 1', 'Patient 2', 'Patient 3'],
        columns: [
          {
            id: 'mv-num',
            name: 'Dose',
            kind: 'numeric',
            units: 'mg/kg',
            values: [1, 5, null],
          },
          {
            id: 'mv-ord',
            name: 'Grade',
            kind: 'ordinal',
            levels: ['1', '2', '3'],
            values: [1, 2, 3],
          },
        ],
        exclusions: [],
      };

      const col: ColumnTable = {
        id: 't-col',
        name: 'Col Trailing Null',
        kind: 'column',
        columns: [
          { id: 'c1', name: 'A', values: [3.2, 4.1, null] },
          { id: 'c2', name: 'B', values: [1.0, 2.0] },
        ],
        exclusions: [],
      };

      const archive = writePrismArchive([nested, survival, grouped, xy, mv, col]);
      const rt = readPrismArchive(archive, { now: NOW }).workspace.tables;

      // 1. Nested: custom rep.id, exclusion active, trailing null, groupFactorName & bioReplicateLabel
      const rtNested = rt[0] as NestedTable;
      expect(rtNested.groupFactorName).toBe('Treatment');
      expect(rtNested.bioReplicateLabel).toBe('Donor');
      expect(rtNested.groups[0].replicates[0].id).toBe('custom-donor-1');
      expect(rtNested.groups[0].replicates[0].values).toEqual([10, 12, null]);
      expect(getEffectiveCellValue(rtNested, { columnId: 'ng1', subcolumnIndex: 0, rowIndex: 1 })).toBeNull();

      // 2. Survival: (null, null) gap preserved and row 3 exclusion still masks t=30
      const rtSurv = rt[1] as SurvivalTable;
      expect(rtSurv.arms[0].times).toEqual([10, null, 20, 30]);
      expect(rtSurv.arms[0].status).toEqual([1, null, 0, 1]);
      expect(getEffectiveCellValue(rtSurv, { columnId: 'arm1', subcolumnIndex: 0, rowIndex: 3 })).toBeNull();

      // 3. Grouped: empty rowLabel preserved, 3 rows not truncated, empty subcolumns didn't shift g2, repeatedMeasures persisted
      const rtGrp = rt[2] as GroupedTable;
      expect(rtGrp.rowLabels).toEqual(['', 'Row 2']);
      expect(rtGrp.repeatedMeasures).toEqual({ rowFactor: true, columnFactor: false, subjectIds: ['S1'] });
      expect(rtGrp.groups[0].subcolumns).toEqual([[null, null, null]]);
      expect(rtGrp.groups[1].subcolumns).toEqual([[10, 20, 30]]);

      // 4. XY: s1 empty subcolumns padded with null; s2 stays [100, 200]
      const rtXy = rt[3] as XYTable;
      expect(rtXy.series[0].subcolumns).toEqual([[null, null]]);
      expect(rtXy.series[1].subcolumns).toEqual([[100, 200]]);

      // 5. MultipleVariables: units, levels, rowTitles, numeric ordinal preserved
      const rtMv = rt[4] as MultipleVariablesTable;
      expect(rtMv.rowTitles).toEqual(['Patient 1', 'Patient 2', 'Patient 3']);
      expect(rtMv.columns[0].units).toBe('mg/kg');
      expect(rtMv.columns[0].values).toEqual([1, 5, null]);
      expect(rtMv.columns[1].kind).toBe('ordinal');
      expect(rtMv.columns[1].levels).toEqual(['1', '2', '3']);
      expect(rtMv.columns[1].values).toEqual([1, 2, 3]);

      // 6. Column: exact trailing null length preserved
      const rtCol = rt[5] as ColumnTable;
      expect(rtCol.columns[0].values).toEqual([3.2, 4.1, null]);
      expect(rtCol.columns[1].values).toEqual([1.0, 2.0]);
    });
  });

  // -------------------------------------------------------------------------
  // H3 & M2: .pzfx PartsOfWhole exclusions, MultipleVariables leading-zero IDs, Nested rep.name
  // -------------------------------------------------------------------------
  describe('H3 & M2: .pzfx PartsOfWhole exclusions, MV leading-zero IDs, Nested rep.name', () => {
    it('round-trips all PartsOfWhole exclusion key forms, leading-zero MV IDs, and Nested rep.name', () => {
      const pow: PartsOfWholeTable = {
        id: 'pow-rt',
        name: 'Slices',
        kind: 'parts_of_whole',
        slices: [
          { id: 'sl1', label: 'A', value: 10 },
          { id: 'sl2', label: 'B', value: 20 },
          { id: 'sl3', label: 'C', value: 30 },
          { id: 'sl4', label: 'D', value: 40 },
        ],
        exclusions: [
          { id: 'e1', cellRef: { columnId: 'sl2', subcolumnIndex: 0, rowIndex: 1 }, active: true, source: 'manual', reason: 'r1', timestamp: NOW },
          { id: 'e2', cellRef: { columnId: 'values', subcolumnIndex: 0, rowIndex: 2 }, active: true, source: 'manual', reason: 'r2', timestamp: NOW },
          { id: 'e3', cellRef: { columnId: 'slices', subcolumnIndex: 0, rowIndex: 3 }, active: true, source: 'manual', reason: 'r3', timestamp: NOW },
        ],
      };

      const mv: MultipleVariablesTable = {
        id: 'mv-ids',
        name: 'Sample IDs',
        kind: 'multiple_variables',
        columns: [
          { id: 'mv1', name: 'SampleID', kind: 'id', values: ['001', '002', '003'] },
          { id: 'mv2', name: 'Score', kind: 'numeric', values: [0, 1.5, 2.5] },
        ],
        exclusions: [],
      };

      const nested: NestedTable = {
        id: 'nst-name',
        name: 'Nested Names',
        kind: 'nested',
        groups: [
          {
            id: 'g1',
            name: 'Ctrl',
            replicates: [
              { id: 'r1', name: 'Donor A (Exp 1)', batchId: 'Batch_1', values: [1, 2] },
            ],
          },
        ],
        exclusions: [],
      };

      const rt = readPzfx(writePzfx([pow, mv, nested]), { now: NOW }).workspace.tables;
      const rtPow = rt[0] as PartsOfWholeTable;
      expect(rtPow.exclusions).toHaveLength(3);
      expect(getEffectiveCellValue(rtPow, { columnId: rtPow.slices[0].id, subcolumnIndex: 0, rowIndex: 0 })).toBe(10);
      expect(getEffectiveCellValue(rtPow, { columnId: rtPow.slices[1].id, subcolumnIndex: 0, rowIndex: 0 })).toBeNull();
      expect(getEffectiveCellValue(rtPow, { columnId: rtPow.slices[2].id, subcolumnIndex: 0, rowIndex: 0 })).toBeNull();
      expect(getEffectiveCellValue(rtPow, { columnId: rtPow.slices[3].id, subcolumnIndex: 0, rowIndex: 0 })).toBeNull();

      const rtMv = rt[1] as MultipleVariablesTable;
      expect(rtMv.columns[0].kind).toBe('id');
      expect(rtMv.columns[0].values).toEqual(['001', '002', '003']);
      expect(rtMv.columns[1].kind).toBe('numeric');
      expect(rtMv.columns[1].values).toEqual([0, 1.5, 2.5]);

      const rtNested = rt[2] as NestedTable;
      expect(rtNested.groups[0].replicates[0].name).toBe('Donor A (Exp 1)');
    });
  });

  // -------------------------------------------------------------------------
  // H4: CSV duplicate headers in autoDetectTidyMapping + pivotTidyCsvToPrismTable
  // -------------------------------------------------------------------------
  describe('H4: Duplicate CSV headers in tidy auto-detect & pivot', () => {
    it('pivots duplicate-header tidy CSV without losing observations', () => {
      const csv = [
        'Value,Group,Value',
        'Label_A,Ctrl,10.5',
        'Label_B,Ctrl,11.2',
        'Label_C,Drug,22.4',
        'Label_D,Drug,24.1',
      ].join('\n');

      const auto = autoDetectTidyMapping(csv);
      expect(auto.isTidyLongFormat).toBe(true);
      expect(auto.headers).toEqual(['Value', 'Group', 'Value (2)']);
      expect(auto.mapping.valueColumn).toBe('Value (2)');

      const tblAuto = pivotTidyCsvToPrismTable(csv) as ColumnTable;
      expect(tblAuto.kind).toBe('column');
      expect(tblAuto.columns.map((c) => c.name)).toEqual(['Ctrl', 'Drug']);
      expect(tblAuto.columns[0].values).toEqual([10.5, 11.2]);
      expect(tblAuto.columns[1].values).toEqual([22.4, 24.1]);

      // Even if caller passes un-deduplicated "Value" explicitly, disambiguate to the numeric column
      const tblExplicit = pivotTidyCsvToPrismTable(csv, {
        targetKind: 'column',
        valueColumn: 'Value',
        groupColumn: 'Group',
      }) as ColumnTable;
      expect(tblExplicit.columns[0].values).toEqual([10.5, 11.2]);
      expect(tblExplicit.columns[1].values).toEqual([22.4, 24.1]);
    });
  });

  // -------------------------------------------------------------------------
  // H5: Handoff ratio check, secondary condition_grouped columns, mode-changing re-sync
  // -------------------------------------------------------------------------
  describe('H5: BioSuite Handoff ratio consistency, secondary columns & mode-changing re-sync', () => {
    it('encodeSuiteHandoffHash -> decodeSuiteHandoffHash never self-rejects valid compressible pzfxXml while still blocking deflate bombs', () => {
      const cells = Array.from({ length: 15_000 }, () => '<d>10.5</d>').join('');
      const payload: SuiteHandoffPayload = {
        protocol: SUITE_HANDOFF_PROTOCOL,
        sourceApp: 'FlowCyto',
        handoffId: 'fc-large-xml',
        sentAt: NOW,
        studyTitle: 'Large XML Handoff',
        tables: [
          {
            id: 't1',
            title: 'Metrics',
            yTitle: 'Value',
            kind: 'column',
            rowTitles: ['S1', 'S2'],
            columns: [{ id: 'c1', name: 'Pop1', values: [10.5, 11.2] }],
          },
        ],
        pzfxXml: `<GraphPadPrismFile><Table><YColumn><Subcolumn>${cells}</Subcolumn></YColumn></Table></GraphPadPrismFile>`,
      };

      const token = encodeSuiteHandoffHash(payload);
      const decoded = decodeSuiteHandoffHash(token);
      expect(decoded.handoffId).toBe('fc-large-xml');
      expect(decoded.tables[0].columns[0].values).toEqual([10.5, 11.2]);

      // Still blocks real 200 KB deflate bombs
      const bomb = deflateSync(strToU8('0'.repeat(200_000)), { level: 9 });
      expect(() => decodeSuiteHandoffHash(`z1.${toBase64Url(bomb)}`)).toThrow(/compression ratio/i);
    });

    it('preserves secondary population columns in condition_grouped and cleanly rebinds analyses & plots on mode-changing re-sync', () => {
      const sync1Payload: SuiteHandoffPayload = {
        protocol: SUITE_HANDOFF_PROTOCOL,
        sourceApp: 'FlowCyto',
        handoffId: 'fc-mode-switch',
        sentAt: NOW,
        studyTitle: 'T Cell Panel',
        tables: [
          {
            id: 'pct-parent',
            title: '% Parent',
            yTitle: '% Parent',
            yUnits: '%',
            kind: 'column',
            rowTitles: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8'],
            columns: [
              { id: 'cd4', name: 'CD4+', values: [12, 14, 13, 15, 42, 45, 44, 46] },
              { id: 'cd8', name: 'CD8+', values: [8, 9, 10, 8.5, 30, 32, 31, 33] },
            ],
          },
        ],
        conditionAssignments: [
          { sampleName: 'S1', condition: 'Control' },
          { sampleName: 'S2', condition: 'Control' },
          { sampleName: 'S3', condition: 'Control' },
          { sampleName: 'S4', condition: 'Control' },
          { sampleName: 'S5', condition: 'Treated' },
          { sampleName: 'S6', condition: 'Treated' },
          { sampleName: 'S7', condition: 'Treated' },
          { sampleName: 'S8', condition: 'Treated' },
        ],
      };

      const res1 = importSuiteHandoffToWorkspace(sync1Payload);
      expect(res1.biologicalMode).toBe('condition_grouped');
      // Both CD4+ AND CD8+ preserved!
      expect(res1.workspace.tables).toHaveLength(2);
      expect(res1.workspace.tables[0].name).toContain('CD4+');
      expect(res1.workspace.tables[1].name).toContain('CD8+');

      // Customize plot palette & title before Sync 2
      const ws1 = structuredClone(res1.workspace);
      ws1.plots[0].palette = 'nature_npg';
      ws1.plots[0].title = 'Custom Panel A';

      // Sync 2: conditions renamed Control -> Vehicle AND nested biological replicates M1..M4 added -> switches to superplot!
      const sync2Payload: SuiteHandoffPayload = {
        ...sync1Payload,
        sentAt: '2026-12-20T01:00:00.000Z',
        conditionAssignments: [
          { sampleName: 'S1', condition: 'Vehicle', donor: 'M1' },
          { sampleName: 'S2', condition: 'Vehicle', donor: 'M1' },
          { sampleName: 'S3', condition: 'Vehicle', donor: 'M2' },
          { sampleName: 'S4', condition: 'Vehicle', donor: 'M2' },
          { sampleName: 'S5', condition: 'Treated', donor: 'M3' },
          { sampleName: 'S6', condition: 'Treated', donor: 'M3' },
          { sampleName: 'S7', condition: 'Treated', donor: 'M4' },
          { sampleName: 'S8', condition: 'Treated', donor: 'M4' },
        ],
      };

      const res2 = importSuiteHandoffToWorkspace(sync2Payload, ws1);
      expect(res2.mode).toBe('updated');
      expect(res2.biologicalMode).toBe('superplot');
      const ws2 = parseWorkspace(res2.workspace);

      // Primary table upgraded to NestedTable; plot upgraded to superplot preserving custom palette/title
      expect(ws2.tables[0].kind).toBe('nested');
      expect(ws2.plots[0].kind).toBe('superplot');
      expect(ws2.plots[0].representation).toBe('superplot');
      expect(ws2.plots[0].palette).toBe('nature_npg');
      expect(ws2.plots[0].title).toBe('Custom Panel A');
      expect(ws2.analyses[0].spec.kind).toBe('nested_model');

      // Secondary CD8+ table ALSO upgraded to NestedTable + nested_model (zero pseudoreplication!)
      expect(ws2.tables[1].kind).toBe('nested');
      if (ws2.tables[1].kind === 'nested') {
        expect(ws2.tables[1].groups.map((g) => g.name)).toEqual(['Vehicle', 'Treated']);
      }
      expect(ws2.analyses[1].spec.kind).toBe('nested_model');

      // Entire workspace evaluates with ZERO errors and non-empty finite results for BOTH analyses!
      const evaluated = evaluateWorkspace(ws2);
      expect(evaluated.errors).toEqual({});
      expect(evaluated.snapshot.results[ws2.analyses[0].id]?.kind).toBe('nested_model');
      expect(evaluated.snapshot.results[ws2.analyses[1].id]?.kind).toBe('nested_model');
    });
  });

  // -------------------------------------------------------------------------
  // M3: CSV edge cases (leading space before quote, EU multi-dot, US thousands+exp, >15-digit IDs, 1-row headers)
  // -------------------------------------------------------------------------
  describe('M3: CSV RFC4180 leading-space quote, locale numbers, >15-digit ID guard, 1-row headers', () => {
    it('handles leading whitespace before quotes, EU multi-dot thousands, US thousands+exp, >15-digit IDs, and 1-row header CSVs', () => {
      expect(parseRfc4180('1, "alpha, beta", 10.5\n', ',')).toEqual([['1', 'alpha, beta', ' 10.5']]);
      expect(parseCsvGrid('1, "alpha, beta", 10.5\n').rows).toEqual([['1', 'alpha, beta', '10.5']]);

      expect(parseLocaleNumber('1.234.567', ',')).toBe(1234567);
      expect(parseLocaleNumber('1,234.56e2', '.')).toBeCloseTo(123456, 8);
      expect(parseLocaleNumber('9007199254740993', '.')).toBeNull();
      expect(parseLocaleNumber('123456789012345', '.')).toBe(123456789012345);

      const headerOnly = parseCsvGrid('Time,Control,Treated\n');
      expect(headerOnly.headers).toEqual(['Time', 'Control', 'Treated']);
      expect(headerOnly.rows).toEqual([]);

      const numericOnly = parseCsvGrid('10,20,30\n');
      expect(numericOnly.headers).toEqual(['Column 1', 'Column 2', 'Column 3']);
      expect(numericOnly.rows).toEqual([['10', '20', '30']]);
    });
  });

  // -------------------------------------------------------------------------
  // M4: XLSX boolean cells, leading empty rows, blank spacer cols & Excel error tokens
  // -------------------------------------------------------------------------
  describe('M4: XLSX boolean cells & importXlsxToWorkspace resilience', () => {
    it('parses <c t="b"><v>true</v></c> as true and empty <c t="b"/> as null', () => {
      const xlsx = zipSync({
        'xl/workbook.xml': strToU8(
          `<?xml version="1.0" encoding="UTF-8"?>` +
            `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
            `<sheets><sheet name="Bools" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        ),
        'xl/_rels/workbook.xml.rels': strToU8(
          `<?xml version="1.0" encoding="UTF-8"?>` +
            `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
            `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
            `</Relationships>`,
        ),
        'xl/worksheets/sheet1.xml': strToU8(
          `<?xml version="1.0" encoding="UTF-8"?>` +
            `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
            `<row r="1">` +
            `<c r="A1" t="b"><v>true</v></c>` +
            `<c r="B1" t="b"><v>false</v></c>` +
            `<c r="C1" t="b"><v>1</v></c>` +
            `<c r="D1" t="b"/>` +
            `</row>` +
            `</sheetData></worksheet>`,
        ),
      });

      const wb = readXlsxWorkbook(xlsx);
      expect(wb.sheets[0].rows[0]).toEqual([true, false, true, null]);
    });

    it('skips leading empty rows, ignores blank spacer columns and Excel error tokens when typing numeric sheets', () => {
      const bytes = writeXlsxWorkbook({
        sheets: [
          {
            name: 'Assay',
            rows: [
              [null, null, null], // leading blank row
              ['Control', null, 'Treated'], // blank spacer column B
              [10.5, null, 22.4],
              ['#DIV/0!', null, 25.1],
              [11.2, null, '#N/A'],
            ],
          },
        ],
      });

      const ws = importXlsxToWorkspace(bytes, { now: NOW });
      expect(ws.tables).toHaveLength(1);
      const tbl = ws.tables[0] as ColumnTable;
      expect(tbl.kind).toBe('column');
      expect(tbl.columns.map((c) => c.name)).toEqual(['Control', 'Treated']);
      expect(tbl.columns[0].values).toEqual([10.5, null, 11.2]);
      expect(tbl.columns[1].values).toEqual([22.4, 25.1, null]);
    });
  });

  // -------------------------------------------------------------------------
  // M5: diffWorkspaces xError/xErrorUpper & structural table fields
  // -------------------------------------------------------------------------
  describe('M5: diffWorkspaces detects xError/xErrorUpper and structural table edits', () => {
    it('reports cellChanges for xError/xErrorUpper and tablesModified for format/name/label edits', () => {
      const before = createEmptyWorkspace({ id: 'ws-diff', name: 'Diff', now: NOW });
      const xy: XYTable = {
        id: 't1',
        name: 'Dose',
        kind: 'xy',
        xFormat: 'mean_sd',
        xValues: [1, 2],
        xError: [0.1, 0.2],
        xErrorUpper: [0.2, 0.3],
        subcolumnFormat: 'mean_sd_n',
        subcolumnCount: 3,
        series: [{ id: 's1', name: 'Ctrl', subcolumns: [[10, 20], [1, 2], [3, 3]] }],
        exclusions: [],
      };
      before.tables.push(xy);

      const after = structuredClone(before);
      const afterXy = after.tables[0] as XYTable;
      afterXy.name = 'Dose Renamed';
      afterXy.xFormat = 'mean_ci';
      afterXy.subcolumnFormat = 'mean_sem_n';
      afterXy.xError = [5.0, 9.0];
      afterXy.xErrorUpper = [6.0, 10.0];
      afterXy.series[0].name = 'COMPLETELY DIFFERENT DRUG';

      const diff = diffWorkspaces(before, after);
      expect(diff.identical).toBe(false);
      expect(diff.cellChanges.map((c) => c.cellRef)).toEqual([
        { columnId: '__x__', subcolumnIndex: 1, rowIndex: 0 },
        { columnId: '__x__', subcolumnIndex: 1, rowIndex: 1 },
        { columnId: '__x__', subcolumnIndex: 2, rowIndex: 0 },
        { columnId: '__x__', subcolumnIndex: 2, rowIndex: 1 },
      ]);
      expect(diff.tablesModified).toHaveLength(1);
      expect(diff.tablesModified[0].changedFields).toEqual(
        expect.arrayContaining(['name', 'xFormat', 'subcolumnFormat', 'series']),
      );
      expect(formatWorkspaceDiffMarkdown(diff)).toContain('Table Structure Changes');
    });
  });

  // -------------------------------------------------------------------------
  // L1: xml.ts assertXmlSafe CDATA stripping while still blocking real XXE
  // -------------------------------------------------------------------------
  describe('L1: assertXmlSafe allows <!DOCTYPE inside CDATA while blocking real XXE', () => {
    it('allows literal <!DOCTYPE and <!ENTITY inside closed CDATA sections', () => {
      const xml = '<root><note><![CDATA[Example <!DOCTYPE html> and <!ENTITY test "x"> snippet]]></note></root>';
      expect(() => assertXmlSafe(xml)).not.toThrow();
      const root = parseXml(xml);
      expect(root.children[0].text).toBe('Example <!DOCTYPE html> and <!ENTITY test "x"> snippet');
    });

    it('still blocks real <!DOCTYPE and <!ENTITY outside CDATA or in unterminated CDATA', () => {
      expect(() =>
        parseXml('<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><root>&xxe;</root>'),
      ).toThrow(/XXE protection/i);
      expect(() =>
        parseXml('<root><![CDATA[safe]]><!DOCTYPE evil><a/></root>'),
      ).toThrow(/XXE protection/i);
      expect(() =>
        assertXmlSafe('<root><![CDATA[unterminated <!DOCTYPE evil>'),
      ).toThrow(/XXE protection/i);
    });
  });
});
