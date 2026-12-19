import { describe, expect, it } from 'vitest';
import { evaluateAnalysisNode } from '@sigcurve/stat-core';
import { strToU8, zipSync } from 'fflate';
import {
  createEmptyWorkspace,
  type ColumnTable,
  type ContingencyTable,
  type GroupedTable,
  type SurvivalTable,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import { parseCsvGrid } from '../src/codecs/csv.js';
import { readPrismArchive, writePrismArchive } from '../src/codecs/prism.js';
import { readPzfx, writePzfx } from '../src/codecs/pzfx.js';

describe('Public-Stress Regression Tests: Prism 10, PZFX & CSV Codecs (INTEROP-01,05,06,18,19,20)', () => {
  it.each([
    { dataFormat: 'y_cv', storage: 'y_sd', csv: '0,20,4\n1,40,6', columns: [[20, 40], [4, 6]] },
    {
      dataFormat: 'y_cv_n',
      storage: 'y_sd_n',
      csv: '0,20,4,3\n1,40,6,5',
      columns: [[20, 40], [4, 6], [3, 5]],
    },
  ])('uses only means as observations for Prism 10 $dataFormat summaries', ({ dataFormat, storage, csv, columns }) => {
    const archive = zipSync({
      'document.json': strToU8(JSON.stringify({ sheets: { data: ['sheet'] } })),
      'data/sheets/sheet/sheet.json': strToU8(JSON.stringify({
        table: { uid: 'table', format: 'xy', dataFormat, dataSets: ['series'] },
      })),
      'data/sets/series.json': strToU8(JSON.stringify({ format: storage })),
      'data/tables/table/data.csv': strToU8(csv),
    });
    const [table] = readPrismArchive(archive).workspace.tables;
    expect(table).toMatchObject({ kind: 'xy', series: [{ subcolumns: columns }] });
    const result = evaluateAnalysisNode(
      { id: 'desc', name: 'Summary', sourceId: table.id, enabled: true, spec: { kind: 'descriptive' } },
      table,
    );
    expect(result).toMatchObject({ groups: [{ n: 2, mean: 30 }] });
    expect(table).toMatchObject({ subcolumnFormat: 'mean_sd_n' });
  });

  // -------------------------------------------------------------------------
  // INTEROP-01: Native GraphPad Prism 10 .prism archive schema
  // -------------------------------------------------------------------------
  it('INTEROP-01: parses native GraphPad Prism 10 archives (headerless CSV, nested sheet.table, data/sets, rich titles, table kinds, view/orphan skip)', () => {
    const prism10Bytes = zipSync({
      'document.json': strToU8(
        JSON.stringify({
          formatVersion: '1-4-1',
          createdBy: { name: 'Prism', version: '10.4.1.532', platform: 'Mac' },
          title: null,
          sheets: {
            graphs: ['GRAPH-UID-1'],
            info: ['INFO-UID-1'],
            analyses: ['ANALYSIS-VIEW-SHEET-1'],
            data: [
              'SHEET-XY-1',
              'SHEET-GRP-1',
              'SHEET-SURV-1',
              'SHEET-COL-1',
              'SHEET-CONT-1',
            ],
          },
        }),
      ),
      // 1. XY table (headerless CSV, 3 replicates per series, 2 series + X = 7 cols)
      'data/sheets/SHEET-XY-1/sheet.json': strToU8(
        JSON.stringify({
          uid: 'SHEET-XY-1',
          title: 'XY Dose Response',
          table: {
            '@class': 'XYDataTable',
            uid: 'TBL-XY-1',
            format: 'xy',
            dataFormat: 'y_replicates',
            replicatesCount: 3,
            xDataSetFormat: 'y_single',
            xDataSet: 'SET-XY-X',
            dataSets: ['SET-XY-A', 'SET-XY-B'],
          },
        }),
      ),
      'data/sets/SET-XY-X.json': strToU8(
        JSON.stringify({
          uid: 'SET-XY-X',
          title: 'Hours',
          format: 'y_single',
          replicates: [{ valueType: 'real' }],
        }),
      ),
      'data/sets/SET-XY-A.json': strToU8(
        JSON.stringify({
          uid: 'SET-XY-A',
          title: 'Control',
          format: 'y_replicates',
          'replicate ranges': [{ range: '0~2', replicate: { valueType: 'real' } }],
        }),
      ),
      'data/sets/SET-XY-B.json': strToU8(
        JSON.stringify({
          uid: 'SET-XY-B',
          title: { string: 'Treated µM', version: 1, formatting: [] },
          format: 'y_replicates',
          'replicate ranges': [{ range: '0~2', replicate: { valueType: 'real' } }],
        }),
      ),
      'data/tables/TBL-XY-1/content.json': strToU8(
        JSON.stringify({ numberOfColumns: 7, numberOfRows: 3, version: 1 }),
      ),
      'data/tables/TBL-XY-1/data.csv': strToU8(
        '0,45,34,,34,31,29\n6,58,52,61,42,40,44\n12,75,71,79,54,51,57\n',
      ),

      // 2. Grouped table with rowTitlesDataSet and y_se_n (Mean/SEM/N)
      'data/sheets/SHEET-GRP-1/sheet.json': strToU8(
        JSON.stringify({
          uid: 'SHEET-GRP-1',
          title: 'Grouped Cytokines',
          table: {
            uid: 'TBL-GRP-1',
            format: 'grouped',
            dataFormat: 'y_se_n',
            rowTitlesDataSet: 'SET-GRP-RT',
            dataSets: ['SET-GRP-1', 'SET-GRP-2'],
          },
        }),
      ),
      'data/sets/SET-GRP-RT.json': strToU8(
        JSON.stringify({ uid: 'SET-GRP-RT', format: 'text', replicates: [{ valueType: 'string' }] }),
      ),
      'data/sets/SET-GRP-1.json': strToU8(
        JSON.stringify({
          uid: 'SET-GRP-1',
          title: 'Vehicle',
          format: 'y_se_n',
          replicates: [{ valueType: 'real' }, { valueType: 'real' }, { valueType: 'int' }],
        }),
      ),
      'data/sets/SET-GRP-2.json': strToU8(
        JSON.stringify({
          uid: 'SET-GRP-2',
          title: 'Drug',
          format: 'y_se_n',
          replicates: [{ valueType: 'real' }, { valueType: 'real' }, { valueType: 'int' }],
        }),
      ),
      'data/tables/TBL-GRP-1/content.json': strToU8(
        JSON.stringify({ numberOfColumns: 7, numberOfRows: 2, version: 1 }),
      ),
      'data/tables/TBL-GRP-1/data.csv': strToU8(
        'IL-6,12.5,1.1,4,48.2,3.4,4\nTNF-a,8.1,0.7,4,22.9,2.1,4\n',
      ),

      // 3. Survival table with empty rowTitlesDataSet + X Time + 2 arms
      'data/sheets/SHEET-SURV-1/sheet.json': strToU8(
        JSON.stringify({
          uid: 'SHEET-SURV-1',
          title: 'Survival: Two groups',
          table: {
            uid: 'TBL-SURV-1',
            format: 'survival',
            dataFormat: 'y_single',
            rowTitlesDataSet: 'SET-SURV-RT',
            xDataSet: 'SET-SURV-X',
            xDataSetFormat: 'y_single',
            dataSets: ['SET-SURV-A', 'SET-SURV-B'],
          },
        }),
      ),
      'data/sets/SET-SURV-X.json': strToU8(
        JSON.stringify({ uid: 'SET-SURV-X', title: 'Days elapsed', replicates: [{ valueType: 'real' }] }),
      ),
      'data/sets/SET-SURV-A.json': strToU8(
        JSON.stringify({ uid: 'SET-SURV-A', title: 'Control', replicates: [{ valueType: 'real' }] }),
      ),
      'data/sets/SET-SURV-B.json': strToU8(
        JSON.stringify({ uid: 'SET-SURV-B', title: 'Treated', replicates: [{ valueType: 'real' }] }),
      ),
      'data/tables/TBL-SURV-1/content.json': strToU8(
        JSON.stringify({ numberOfColumns: 4, numberOfRows: 4, version: 1 }),
      ),
      'data/tables/TBL-SURV-1/data.csv': strToU8(',10,1,\n,20,0,\n,15,,1\n,35,,0\n'),

      // 4. Column table with rich-text title and no row titles
      'data/sheets/SHEET-COL-1/sheet.json': strToU8(
        JSON.stringify({
          uid: 'SHEET-COL-1',
          title: { string: 'Expression Mutants', version: 1, formatting: [] },
          table: {
            uid: 'TBL-COL-1',
            format: 'column',
            dataFormat: 'y_single',
            dataSets: ['SET-COL-WT', 'SET-COL-MUT'],
          },
        }),
      ),
      'data/sets/SET-COL-WT.json': strToU8(
        JSON.stringify({
          uid: 'SET-COL-WT',
          title: { string: 'WT', version: 1, formatting: [] },
          replicates: [{ valueType: 'real' }],
        }),
      ),
      'data/sets/SET-COL-MUT.json': strToU8(
        JSON.stringify({
          uid: 'SET-COL-MUT',
          title: { string: 'G135P', version: 1, formatting: [] },
          replicates: [{ valueType: 'real' }],
        }),
      ),
      'data/tables/TBL-COL-1/content.json': strToU8(
        JSON.stringify({ numberOfColumns: 2, numberOfRows: 3, version: 1 }),
      ),
      'data/tables/TBL-COL-1/data.csv': strToU8('1.0,2.5\n1.2,2.8\n0.9,3.1\n'),

      // 5. Contingency table with row titles
      'data/sheets/SHEET-CONT-1/sheet.json': strToU8(
        JSON.stringify({
          uid: 'SHEET-CONT-1',
          title: '2x2 Outcome',
          table: {
            uid: 'TBL-CONT-1',
            format: 'contingency',
            dataFormat: 'y_single',
            rowTitlesDataSet: 'SET-CONT-RT',
            dataSets: ['SET-CONT-1', 'SET-CONT-2'],
          },
        }),
      ),
      'data/sets/SET-CONT-1.json': strToU8(
        JSON.stringify({ uid: 'SET-CONT-1', title: 'Response', replicates: [{ valueType: 'int' }] }),
      ),
      'data/sets/SET-CONT-2.json': strToU8(
        JSON.stringify({ uid: 'SET-CONT-2', title: 'No Response', replicates: [{ valueType: 'int' }] }),
      ),
      'data/tables/TBL-CONT-1/content.json': strToU8(
        JSON.stringify({ numberOfColumns: 3, numberOfRows: 2, version: 1 }),
      ),
      'data/tables/TBL-CONT-1/data.csv': strToU8('Drug,18,4\nPlacebo,5,17\n'),

      // 6. Analysis view sheet + orphaned CSV (MUST be skipped!)
      'data/sheets/ANALYSIS-VIEW-SHEET-1/sheet.json': strToU8(
        JSON.stringify({
          uid: 'ANALYSIS-VIEW-SHEET-1',
          title: 'Unpaired t test:Tabular results',
          table: { uid: 'TBL-VIEW-1', format: 'view', dataFormat: 'y_single', dataSets: [] },
        }),
      ),
      'data/tables/TBL-VIEW-1/data.csv': strToU8('P value,0.0012\n'),
      'data/tables/ORPHAN-ANALYSIS-CSV/data.csv': strToU8('1,2,3\n4,5,6\n'),
    });

    const res = readPrismArchive(prism10Bytes, { now: '2026-12-19T00:00:00.000Z' });
    expect(res.formatVersion).toBe('1-4-1');
    // Exactly 5 data tables; view sheet & orphan CSV skipped
    expect(res.workspace.tables).toHaveLength(5);

    const xy = res.workspace.tables[0] as XYTable;
    expect(xy.kind).toBe('xy');
    expect(xy.name).toBe('XY Dose Response');
    expect(xy.xTitle).toBe('Hours');
    // Row 0 (x=0, y=[45,34,null], [34,31,29]) must NOT be eaten as CSV header!
    expect(xy.xValues).toEqual([0, 6, 12]);
    expect(xy.series.map((s) => s.name)).toEqual(['Control', 'Treated µM']);
    expect(xy.series[0].subcolumns[0]).toEqual([45, 58, 75]);
    expect(xy.series[0].subcolumns[2]).toEqual([null, 61, 79]);
    expect(xy.series[1].subcolumns[0]).toEqual([34, 42, 54]);

    const grp = res.workspace.tables[1] as GroupedTable;
    expect(grp.kind).toBe('grouped');
    expect(grp.name).toBe('Grouped Cytokines');
    expect(grp.subcolumnFormat).toBe('mean_sem_n');
    expect(grp.rowLabels).toEqual(['IL-6', 'TNF-a']);
    expect(grp.groups.map((g) => g.name)).toEqual(['Vehicle', 'Drug']);
    expect(grp.groups[0].subcolumns[0]).toEqual([12.5, 8.1]);
    expect(grp.groups[1].subcolumns[2]).toEqual([4, 4]);

    const surv = res.workspace.tables[2] as SurvivalTable;
    expect(surv.kind).toBe('survival');
    expect(surv.name).toBe('Survival: Two groups');
    expect(surv.timeTitle).toBe('Days elapsed');
    expect(surv.arms).toHaveLength(2);
    expect(surv.arms[0].name).toBe('Control');
    expect(surv.arms[0].times).toEqual([10, 20]);
    expect(surv.arms[0].status).toEqual([1, 0]);
    expect(surv.arms[1].name).toBe('Treated');
    expect(surv.arms[1].times).toEqual([15, 35]);
    expect(surv.arms[1].status).toEqual([1, 0]);

    const col = res.workspace.tables[3] as ColumnTable;
    expect(col.kind).toBe('column');
    expect(col.name).toBe('Expression Mutants');
    expect(col.columns.map((c) => c.name)).toEqual(['WT', 'G135P']);
    expect(col.columns[0].values).toEqual([1.0, 1.2, 0.9]);
    expect(col.columns[1].values).toEqual([2.5, 2.8, 3.1]);

    const cont = res.workspace.tables[4] as ContingencyTable;
    expect(cont.kind).toBe('contingency');
    expect(cont.name).toBe('2x2 Outcome');
    expect(cont.rowLabels).toEqual(['Drug', 'Placebo']);
    expect(cont.columns.map((c) => c.name)).toEqual(['Response', 'No Response']);
    expect(cont.columns[0].counts).toEqual([18, 5]);
    expect(cont.columns[1].counts).toEqual([4, 17]);
  });

  // -------------------------------------------------------------------------
  // INTEROP-19: .prism round-trip preserves XY xError, xErrorUpper, xFormat
  // -------------------------------------------------------------------------
  it('INTEROP-19: preserves XY xError, xErrorUpper, and xFormat losslessly across .prism round-trips', () => {
    const ws = createEmptyWorkspace({ id: 'ws-xerr', name: 'XY X-Error Roundtrip' });

    const xySym: XYTable = {
      id: 'xy-sym',
      name: 'Symmetric X Error',
      kind: 'xy',
      xTitle: 'Dose',
      xFormat: 'mean_sd',
      xValues: [1, 2, 3],
      xError: [0.1, 0.2, 0.3],
      subcolumnFormat: 'mean_sd_n',
      subcolumnCount: 3,
      series: [
        {
          id: 's1',
          name: 'Compound A',
          subcolumns: [
            [10, 20, 30],
            [1.1, 2.2, 3.3],
            [4, 4, 4],
          ],
        },
      ],
      exclusions: [],
    };

    const xyAsym: XYTable = {
      id: 'xy-asym',
      name: 'Asymmetric X CI',
      kind: 'xy',
      xTitle: 'Conc',
      xFormat: 'mean_ci',
      xValues: [10, 100],
      xError: [8.5, 92.0],
      xErrorUpper: [11.5, 108.0],
      rowTitles: ['Low', 'High'],
      subcolumnFormat: 'replicates',
      subcolumnCount: 2,
      series: [
        {
          id: 's2',
          name: 'Response',
          subcolumns: [
            [50.1, 88.2],
            [51.4, 86.9],
          ],
        },
      ],
      exclusions: [],
    };

    ws.tables = [xySym, xyAsym];

    const bytes = writePrismArchive(ws);
    const reparsed = readPrismArchive(bytes);
    expect(reparsed.workspace.tables).toHaveLength(2);

    const symBack = reparsed.workspace.tables[0] as XYTable;
    expect(symBack.xFormat).toBe('mean_sd');
    expect(symBack.xValues).toEqual([1, 2, 3]);
    expect(symBack.xError).toEqual([0.1, 0.2, 0.3]);
    expect(symBack.xErrorUpper).toBeUndefined();
    expect(symBack.subcolumnFormat).toBe('mean_sd_n');
    expect(symBack.series[0].subcolumns[0]).toEqual([10, 20, 30]);

    const asymBack = reparsed.workspace.tables[1] as XYTable;
    expect(asymBack.xFormat).toBe('mean_ci');
    expect(asymBack.xValues).toEqual([10, 100]);
    expect(asymBack.xError).toEqual([8.5, 92.0]);
    expect(asymBack.xErrorUpper).toEqual([11.5, 108.0]);
    expect(asymBack.rowTitles).toEqual(['Low', 'High']);
    expect(asymBack.series[0].subcolumns[1]).toEqual([51.4, 86.9]);
  });

  // -------------------------------------------------------------------------
  // INTEROP-05: European comma-decimal values in .pzfx without breaking US thousands
  // -------------------------------------------------------------------------
  it('INTEROP-05: parses European comma-decimal values (incl. 3-digit decimals and sci notation) in .pzfx without breaking US thousands', () => {
    const pzfx = `<?xml version="1.0" encoding="UTF-8"?>
<GraphPadPrismFile PrismXMLVersion="5.00">
  <Table ID="T_LOCALE" XFormat="numbers" YFormat="replicates" Replicates="1" TableType="XY">
    <Title>Locale Mix</Title>
    <XColumn Width="90" Subcolumns="1">
      <Title>X</Title>
      <Subcolumn>
        <d>3,5</d>
        <d>0,843</d>
        <d>-81,433</d>
        <d>-0,45e-3</d>
        <d>1,234.56</d>
        <d>1,234,567</d>
        <d>1.234,56</d>
      </Subcolumn>
    </XColumn>
    <YColumn Width="90" Subcolumns="1">
      <Title>Y</Title>
      <Subcolumn>
        <d>0,017434</d>
        <d Excluded="1">2,5</d>
        <d>-0,00000490809</d>
        <d>1,25E+2</d>
        <d>1,234.56e1</d>
        <d>42.75</d>
        <d></d>
      </Subcolumn>
    </YColumn>
  </Table>
</GraphPadPrismFile>`;

    const res = readPzfx(pzfx);
    const xy = res.workspace.tables[0] as XYTable;
    expect(xy.xValues[0]).toBeCloseTo(3.5, 10);
    // 3-digit comma decimals MUST parse as decimals, NOT US thousands!
    expect(xy.xValues[1]).toBeCloseTo(0.843, 10);
    expect(xy.xValues[2]).toBeCloseTo(-81.433, 10);
    expect(xy.xValues[3]).toBeCloseTo(-0.00045, 10);
    // US thousands with decimal point or multiple groups MUST remain intact
    expect(xy.xValues[4]).toBeCloseTo(1234.56, 10);
    expect(xy.xValues[5]).toBeCloseTo(1234567, 10);
    // European thousands dot + comma decimal
    expect(xy.xValues[6]).toBeCloseTo(1234.56, 10);

    expect(xy.series[0].subcolumns[0][0]).toBeCloseTo(0.017434, 10);
    expect(xy.series[0].subcolumns[0][1]).toBeCloseTo(2.5, 10);
    expect(xy.series[0].subcolumns[0][2]).toBeCloseTo(-0.00000490809, 12);
    expect(xy.series[0].subcolumns[0][3]).toBeCloseTo(125, 10);
    expect(xy.series[0].subcolumns[0][4]).toBeCloseTo(12345.6, 10);
    expect(xy.series[0].subcolumns[0][5]).toBeCloseTo(42.75, 10);
    expect(xy.series[0].subcolumns[0][6]).toBeNull();
    expect(xy.exclusions).toHaveLength(1);
    expect(xy.exclusions[0].cellRef.rowIndex).toBe(1);
  });

  // -------------------------------------------------------------------------
  // INTEROP-06: <HugeTable> and <Table1024> XML tags in .pzfx
  // -------------------------------------------------------------------------
  it('INTEROP-06: parses <HugeTable> and <Table1024> elements in document order alongside <Table>', () => {
    const subcols53 = Array.from(
      { length: 53 },
      (_, i) => `<Subcolumn><d>${i + 1}</d></Subcolumn>`,
    ).join('');
    const pzfx = `<?xml version="1.0" encoding="UTF-8"?>
<GraphPadPrismFile PrismXMLVersion="5.00">
  <Table ID="T0" XFormat="none" TableType="OneWay">
    <Title>Standard Table</Title>
    <YColumn Subcolumns="1"><Title>A</Title><Subcolumn><d>1.5</d></Subcolumn></YColumn>
  </Table>
  <HugeTable ID="T1" XFormat="none" YFormat="replicates" Replicates="53" TableType="TwoWay">
    <Title>Huge 53-Rep Table</Title>
    <RowTitlesColumn><Subcolumn><d>Row1</d></Subcolumn></RowTitlesColumn>
    <YColumn Subcolumns="53"><Title>WideGroup</Title>${subcols53}</YColumn>
  </HugeTable>
  <Table1024 ID="T2" XFormat="none" TableType="OneWay">
    <Title>Heatmap Table1024</Title>
    <YColumn Subcolumns="1"><Title>G1</Title><Subcolumn><d>9.25</d></Subcolumn></YColumn>
  </Table1024>
</GraphPadPrismFile>`;

    const res = readPzfx(pzfx);
    expect(res.workspace.tables.map((t) => t.name)).toEqual([
      'Standard Table',
      'Huge 53-Rep Table',
      'Heatmap Table1024',
    ]);
    const huge = res.workspace.tables[1] as GroupedTable;
    expect(huge.kind).toBe('grouped');
    expect(huge.subcolumnCount).toBe(53);
    expect(huge.groups[0].subcolumns).toHaveLength(53);
    expect(huge.groups[0].subcolumns[52][0]).toBe(53);

    const t1024 = res.workspace.tables[2] as ColumnTable;
    expect(t1024.kind).toBe('column');
    expect(t1024.columns[0].values).toEqual([9.25]);
  });

  // -------------------------------------------------------------------------
  // INTEROP-18: Prism YFormat='SEN', 'SE', 'low-high' mapping & standard 'SEN' output
  // -------------------------------------------------------------------------
  it('INTEROP-18: maps YFormat SEN, SE, legacy SEMN, and low-high cleanly and writes standard SEN', () => {
    const pzfx = `<?xml version="1.0" encoding="UTF-8"?>
<GraphPadPrismFile PrismXMLVersion="5.00">
  <Table ID="T_SEN" XFormat="none" YFormat="SEN" TableType="TwoWay">
    <Title>Mean SEM N</Title>
    <YColumn Subcolumns="3"><Title>G1</Title>
      <Subcolumn><d>10</d></Subcolumn>
      <Subcolumn><d>1.2</d></Subcolumn>
      <Subcolumn><d>6</d></Subcolumn>
    </YColumn>
  </Table>
  <Table ID="T_SE" XFormat="none" YFormat="SE" TableType="TwoWay">
    <Title>Mean SE</Title>
    <YColumn Subcolumns="2"><Title>G1</Title>
      <Subcolumn><d>10</d></Subcolumn>
      <Subcolumn><d>1.2</d></Subcolumn>
    </YColumn>
  </Table>
  <Table ID="T_SEMN" XFormat="none" YFormat="SEMN" TableType="TwoWay">
    <Title>Legacy SEMN</Title>
    <YColumn Subcolumns="3"><Title>G1</Title>
      <Subcolumn><d>10</d></Subcolumn>
      <Subcolumn><d>1.2</d></Subcolumn>
      <Subcolumn><d>6</d></Subcolumn>
    </YColumn>
  </Table>
  <Table ID="T_LH" XFormat="none" YFormat="low-high" TableType="TwoWay">
    <Title>Low High</Title>
    <YColumn Subcolumns="3"><Title>G1</Title>
      <Subcolumn><d>10</d></Subcolumn>
      <Subcolumn><d>8</d></Subcolumn>
      <Subcolumn><d>12</d></Subcolumn>
    </YColumn>
  </Table>
</GraphPadPrismFile>`;

    const res = readPzfx(pzfx);
    expect((res.workspace.tables[0] as GroupedTable).subcolumnFormat).toBe('mean_sem_n');
    expect((res.workspace.tables[1] as GroupedTable).subcolumnFormat).toBe('mean_sem_n');
    expect((res.workspace.tables[2] as GroupedTable).subcolumnFormat).toBe('mean_sem_n');
    expect((res.workspace.tables[3] as GroupedTable).subcolumnFormat).toBe('mean_ci_n');

    // writePzfx must emit standard GraphPad Prism YFormat="SEN" (not non-standard "SEMN")
    const exported = writePzfx([res.workspace.tables[0]]);
    expect(exported).toContain('YFormat="SEN"');
    expect(exported).not.toContain('YFormat="SEMN"');

    // Round-trip preserves mean_sem_n
    const roundTripped = readPzfx(exported);
    expect((roundTripped.workspace.tables[0] as GroupedTable).subcolumnFormat).toBe('mean_sem_n');
  });

  // -------------------------------------------------------------------------
  // INTEROP-20: parseCsvGrid on multi-section CSV with 1-cell banner row
  // -------------------------------------------------------------------------
  it('INTEROP-20: does not freeze headers.length=1 when row 0 is a 1-cell banner followed by wide multi-column rows', () => {
    const envisionCsv = [
      'Plate information',
      'Plate,Repeat,Barcode,Measured height,Temp start,Temp end,Hum start,Hum end,C8,C9,C10,Label,C12,C13,MeasInfo,C15,Time,Extra',
      '1,1,"",14.35,22.00,22.10,42.0,41.5,22.5,22.6,1,A450(1),0,0,De=1st,0,1/15/2024 10:30 AM,',
      '',
      'Results for A450(1)',
      ',01,02,03,04,05,06,07,08,09,10,11,12,',
      'A,0.15,0.085,0.10,1.85,1.80,1.75,0.60,1.00,0.75,0.65,0.60,0.70,',
    ].join('\n');

    const grid = parseCsvGrid(envisionCsv);
    expect(grid.delimiter).toBe(',');
    expect(grid.headers).toHaveLength(18);
    expect(grid.headers[0]).toBe('Plate information');
    expect(grid.headers[1]).toBe('Column 2');
    expect(grid.headers[17]).toBe('Column 18');
    expect(grid.rows).toHaveLength(6);
    expect(grid.rows[0]).toHaveLength(18);
    expect(grid.rows[1][3]).toBe('14.35');

    // Also verify headerless ragged CSV where row 0 is narrower than row 1
    const raggedNoHeader = '10.5\n11.2,22.4,33.6,44.8\n';
    const raggedGrid = parseCsvGrid(raggedNoHeader, { delimiter: ',', hasHeader: false });
    expect(raggedGrid.headers).toEqual(['Column 1', 'Column 2', 'Column 3', 'Column 4']);
    expect(raggedGrid.rows).toHaveLength(2);
    expect(raggedGrid.rows[1][3]).toBe('44.8');
  });
});
