import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  createEmptyWorkspace,
  getCellAnnotation,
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
  diffWorkspaces,
  ejectToPythonScript,
  ejectToRScript,
  exportReproducibleCodeBundle,
  exportWorkspaceToXlsx,
  importXlsxToWorkspace,
  pivotTidyCsvToPrismTable,
  readPrismArchive,
  readPzfx,
  serializeTableToTidyCsv,
  serializeWorkspace,
  deserializeWorkspace,
  writePrismArchive,
  writePzfx,
} from '../src/index.js';

const NOW = '2026-12-28T00:00:00.000Z';

describe('Lossless Censored & Non-Numeric Cell Round-Tripping Across Prism (.pzfx / .prism), CSV, XLSX & Bundles', () => {
  it('round-trips <3.2, <=0.05, >100, BLQ, ND, Excluded="1" + <3.2, and <3,2 across .pzfx for all 8 table archetypes', () => {
    const pzfx = `<?xml version="1.0" encoding="UTF-8"?>
<GraphPadPrismFile PrismXMLVersion="5.00">
  <Table ID="T_COL" XFormat="none" TableType="OneWay">
    <Title>ELISA Column</Title>
    <YColumn Subcolumns="1">
      <Title>Control</Title>
      <Subcolumn>
        <d>12.5</d>
        <d>&lt;3.2</d>
        <d Excluded="1">&lt;=0.05</d>
        <d>BLQ</d>
      </Subcolumn>
    </YColumn>
    <YColumn Subcolumns="1">
      <Title>Treated</Title>
      <Subcolumn>
        <d>48.1</d>
        <d>&gt;100</d>
        <d>&lt;3,2</d>
        <d>contaminated</d>
      </Subcolumn>
    </YColumn>
  </Table>

  <Table ID="T_XY" XFormat="numbers" YFormat="upper-lower-limits" Replicates="3" TableType="XY">
    <Title>XY Limits</Title>
    <XColumn Subcolumns="1">
      <Title>Dose</Title>
      <Subcolumn><d>1</d><d>&lt;0.1</d></Subcolumn>
    </XColumn>
    <YColumn Subcolumns="3">
      <Title>Signal</Title>
      <Subcolumn><d>50</d><d>&lt;3.2</d></Subcolumn>
      <Subcolumn><d>60</d><d>&gt;100</d></Subcolumn>
      <Subcolumn><d>40</d><d>ND</d></Subcolumn>
    </YColumn>
  </Table>

  <Table ID="T_GRP" XFormat="none" YFormat="replicates" Replicates="2" TableType="TwoWay">
    <Title>Grouped Cytokines</Title>
    <RowTitlesColumn><Subcolumn><d>Day 1</d><d>Day 7</d></Subcolumn></RowTitlesColumn>
    <YColumn Subcolumns="2">
      <Title>Arm A</Title>
      <Subcolumn><d>15.2</d><d>&lt;3.2</d></Subcolumn>
      <Subcolumn><d>16.1</d><d>BLQ</d></Subcolumn>
    </YColumn>
  </Table>

  <Table ID="T_NST" XFormat="none" Replicates="2" TableType="Nested">
    <Title>Nested Assay</Title>
    <YColumn Subcolumns="2">
      <Title>WT</Title>
      <Subcolumn><Title>Mouse 1</Title><d>8.4</d><d>&lt;1.5</d></Subcolumn>
      <Subcolumn><Title>Mouse 2</Title><d>9.1</d><d>ND</d></Subcolumn>
    </YColumn>
  </Table>

  <Table ID="T_CONT" XFormat="none" TableType="Contingency">
    <Title>Counts</Title>
    <RowTitlesColumn><Subcolumn><d>Pos</d><d>Neg</d></Subcolumn></RowTitlesColumn>
    <YColumn Subcolumns="1"><Title>Group A</Title><Subcolumn><d>12</d><d>&lt;5</d></Subcolumn></YColumn>
  </Table>

  <Table ID="T_SURV" XFormat="numbers" TableType="Survival">
    <Title>Survival</Title>
    <XColumn Subcolumns="1"><Title>Days</Title><Subcolumn><d>10</d><d>&lt;1</d></Subcolumn></XColumn>
    <YColumn Subcolumns="1"><Title>Arm 1</Title><Subcolumn><d>1</d><d>0</d></Subcolumn></YColumn>
  </Table>

  <Table ID="T_POW" XFormat="none" TableType="PartsOfWhole">
    <Title>Proportions</Title>
    <RowTitlesColumn><Subcolumn><d>Major</d><d>Trace</d></Subcolumn></RowTitlesColumn>
    <YColumn Subcolumns="1"><Title>Pct</Title><Subcolumn><d>99.5</d><d>&lt;0.5</d></Subcolumn></YColumn>
  </Table>

  <Table ID="T_MV" XFormat="none" TableType="MultipleVariables">
    <Title>Biomarkers</Title>
    <YColumn Subcolumns="1"><Title>Sample</Title><Subcolumn><d>S1</d><d>S2</d><d>S3</d><d>S4</d></Subcolumn></YColumn>
    <YColumn Subcolumns="1"><Title>IL6</Title><Subcolumn><d>14.2</d><d>&lt;3.2</d><d>8.9</d><d>&lt;3.2</d></Subcolumn></YColumn>
  </Table>
</GraphPadPrismFile>`;

    const first = readPzfx(pzfx, { now: NOW });
    expect(first.warnings.length).toBeGreaterThanOrEqual(8);
    expect(first.warnings.join('\n')).toContain('<3.2');

    // Column table checks
    const col = first.workspace.tables[0] as ColumnTable;
    expect(col.columns[0]!.values).toEqual([12.5, null, null, null]);
    expect(col.columns[1]!.values).toEqual([48.1, null, null, null]);
    expect(col.exclusions).toHaveLength(1);
    expect(col.exclusions[0]!.cellRef).toEqual({ columnId: col.columns[0]!.id, subcolumnIndex: 0, rowIndex: 2 });
    expect(getCellAnnotation(col, { columnId: col.columns[0]!.id, subcolumnIndex: 0, rowIndex: 1 })).toMatchObject({
      rawText: '<3.2',
      kind: 'left_censored',
      operator: '<',
      limit: 3.2,
    });
    expect(getCellAnnotation(col, { columnId: col.columns[0]!.id, subcolumnIndex: 0, rowIndex: 2 })).toMatchObject({
      rawText: '<=0.05',
      kind: 'left_censored',
      operator: '<=',
      limit: 0.05,
    });
    expect(getCellAnnotation(col, { columnId: col.columns[1]!.id, subcolumnIndex: 0, rowIndex: 2 })).toMatchObject({
      rawText: '<3,2',
      kind: 'left_censored',
      operator: '<',
      limit: 3.2,
    });
    expect(getCellAnnotation(col, { columnId: col.columns[1]!.id, subcolumnIndex: 0, rowIndex: 3 })).toMatchObject({
      rawText: 'contaminated',
      kind: 'non_numeric',
    });

    // MultipleVariables mixed numeric + 50% <3.2 stays numeric with preserved annotations!
    const mv = first.workspace.tables[7] as MultipleVariablesTable;
    expect(mv.columns[1]!.kind).toBe('numeric');
    expect(mv.columns[1]!.values).toEqual([14.2, null, 8.9, null]);
    expect(getCellAnnotation(mv, { columnId: mv.columns[1]!.id, subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<3.2');
    expect(getCellAnnotation(mv, { columnId: mv.columns[1]!.id, subcolumnIndex: 0, rowIndex: 3 })?.rawText).toBe('<3.2');

    // Write back to .pzfx XML and verify literal escaped XML tokens + Excluded="1"
    const xmlOut = writePzfx(first.workspace);
    expect(xmlOut).toContain('<d>&lt;3.2</d>');
    expect(xmlOut).toContain('<d Excluded="1">&lt;=0.05</d>');
    expect(xmlOut).toContain('<d>&gt;100</d>');
    expect(xmlOut).toContain('<d>BLQ</d>');
    expect(xmlOut).toContain('<d>contaminated</d>');
    expect(xmlOut).toContain('<d>&lt;0.1</d>');
    expect(xmlOut).toContain('<d>&lt;1.5</d>');
    expect(xmlOut).toContain('<d>&lt;5</d>');
    expect(xmlOut).toContain('<d>&lt;1</d>');
    expect(xmlOut).toContain('<d>&lt;0.5</d>');

    // Re-read the written .pzfx -> 100% lossless round-trip on all 8 tables!
    const second = readPzfx(xmlOut, { now: NOW });
    const colRt = second.workspace.tables[0] as ColumnTable;
    expect(colRt.exclusions).toHaveLength(1);
    expect(getCellAnnotation(colRt, { columnId: colRt.columns[0]!.id, subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<3.2');
    expect(getCellAnnotation(colRt, { columnId: colRt.columns[0]!.id, subcolumnIndex: 0, rowIndex: 2 })?.rawText).toBe('<=0.05');
    expect(getCellAnnotation(colRt, { columnId: colRt.columns[0]!.id, subcolumnIndex: 0, rowIndex: 3 })?.rawText).toBe('BLQ');
    expect(getCellAnnotation(colRt, { columnId: colRt.columns[1]!.id, subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('>100');
    expect(getCellAnnotation(colRt, { columnId: colRt.columns[1]!.id, subcolumnIndex: 0, rowIndex: 2 })?.rawText).toBe('<3,2');
    expect(getCellAnnotation(colRt, { columnId: colRt.columns[1]!.id, subcolumnIndex: 0, rowIndex: 3 })?.rawText).toBe('contaminated');

    const xyRt = second.workspace.tables[1] as XYTable;
    expect(getCellAnnotation(xyRt, { columnId: '__x__', subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<0.1');
    expect(getCellAnnotation(xyRt, { columnId: xyRt.series[0]!.id, subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<3.2');
    expect(getCellAnnotation(xyRt, { columnId: xyRt.series[0]!.id, subcolumnIndex: 1, rowIndex: 1 })?.rawText).toBe('ND');
    expect(getCellAnnotation(xyRt, { columnId: xyRt.series[0]!.id, subcolumnIndex: 2, rowIndex: 1 })?.rawText).toBe('>100');

    const grpRt = second.workspace.tables[2] as GroupedTable;
    expect(getCellAnnotation(grpRt, { columnId: grpRt.groups[0]!.id, subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<3.2');
    expect(getCellAnnotation(grpRt, { columnId: grpRt.groups[0]!.id, subcolumnIndex: 1, rowIndex: 1 })?.rawText).toBe('BLQ');

    const nstRt = second.workspace.tables[3] as NestedTable;
    expect(getCellAnnotation(nstRt, { columnId: nstRt.groups[0]!.id, subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<1.5');
    expect(getCellAnnotation(nstRt, { columnId: nstRt.groups[0]!.id, subcolumnIndex: 1, rowIndex: 1 })?.rawText).toBe('ND');

    const contRt = second.workspace.tables[4] as ContingencyTable;
    expect(getCellAnnotation(contRt, { columnId: contRt.columns[0]!.id, subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<5');

    const survRt = second.workspace.tables[5] as SurvivalTable;
    expect(getCellAnnotation(survRt, { columnId: survRt.arms[0]!.id, subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<1');

    const powRt = second.workspace.tables[6] as PartsOfWholeTable;
    expect(getCellAnnotation(powRt, { columnId: 'values', subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<0.5');

    const mvRt = second.workspace.tables[7] as MultipleVariablesTable;
    expect(mvRt.columns[1]!.kind).toBe('numeric');
    expect(getCellAnnotation(mvRt, { columnId: mvRt.columns[1]!.id, subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<3.2');
    expect(getCellAnnotation(mvRt, { columnId: mvRt.columns[1]!.id, subcolumnIndex: 0, rowIndex: 3 })?.rawText).toBe('<3.2');
  });

  it('round-trips <3.2, *<3.2 (excluded censored), trailing <3.2, and BLQ across native Prism 10 and SigCurve .prism archives', () => {
    const nativePrism10 = zipSync({
      'document.json': strToU8(JSON.stringify({ formatVersion: '1-4-1', sheets: { data: ['sh-col', 'sh-xy'] } })),
      'data/sheets/sh-col/sheet.json': strToU8(
        JSON.stringify({
          uid: 'sh-col',
          title: { string: 'Cytokine Column' },
          table: {
            uid: 'tbl-col',
            format: 'column',
            dataFormat: 'y_single',
            dataSets: ['ds-ctrl', 'ds-trt'],
          },
        }),
      ),
      'data/sets/ds-ctrl.json': strToU8(JSON.stringify({ uid: 'ds-ctrl', title: 'Control' })),
      'data/sets/ds-trt.json': strToU8(JSON.stringify({ uid: 'ds-trt', title: 'Treated' })),
      // Notice trailing <3.2 in Control row 2 AND *-excluded censored cell `*<0.5` in Treated row 1!
      'data/tables/tbl-col/data.csv': strToU8('10.2,45.1\n11.4,*<0.5\n<3.2,>100\n'),

      'data/sheets/sh-xy/sheet.json': strToU8(
        JSON.stringify({
          uid: 'sh-xy',
          title: 'XY Upper Lower',
          table: {
            uid: 'tbl-xy',
            format: 'xy',
            dataFormat: 'y_upper_lower',
            xDataSet: 'ds-x',
            dataSets: ['ds-y'],
          },
        }),
      ),
      'data/sets/ds-x.json': strToU8(JSON.stringify({ uid: 'ds-x', title: 'Dose' })),
      'data/sets/ds-y.json': strToU8(JSON.stringify({ uid: 'ds-y', title: 'Resp', format: 'y_upper_lower' })),
      'data/tables/tbl-xy/data.csv': strToU8('1,50,60,40\n10,<3.2,>100,BLQ\n'),
    });

    const parsed = readPrismArchive(nativePrism10, { now: NOW });
    expect(parsed.warnings.join('\n')).toContain('<3.2');

    const col = parsed.workspace.tables[0] as ColumnTable;
    // Trailing <3.2 MUST NOT be trimmed from column length!
    expect(col.columns[0]!.values).toEqual([10.2, 11.4, null]);
    expect(col.columns[1]!.values).toEqual([45.1, null, null]);
    expect(getCellAnnotation(col, { columnId: 'ds-ctrl', subcolumnIndex: 0, rowIndex: 2 })).toMatchObject({
      rawText: '<3.2',
      kind: 'left_censored',
      operator: '<',
      limit: 3.2,
    });
    // `*<0.5` preserves BOTH exclusion and `<0.5` annotation!
    expect(col.exclusions).toHaveLength(1);
    expect(col.exclusions[0]!.cellRef).toEqual({ columnId: 'ds-trt', subcolumnIndex: 0, rowIndex: 1 });
    expect(getCellAnnotation(col, { columnId: 'ds-trt', subcolumnIndex: 0, rowIndex: 1 })).toMatchObject({
      rawText: '<0.5',
      kind: 'left_censored',
      operator: '<',
      limit: 0.5,
    });
    expect(getCellAnnotation(col, { columnId: 'ds-trt', subcolumnIndex: 0, rowIndex: 2 })?.rawText).toBe('>100');

    // XY upper-lower remaps upper (sub 1 -> 2) and lower (sub 2 -> 1) annotations accurately
    const xy = parsed.workspace.tables[1] as XYTable;
    expect(getCellAnnotation(xy, { columnId: 'ds-y', subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<3.2');
    expect(getCellAnnotation(xy, { columnId: 'ds-y', subcolumnIndex: 1, rowIndex: 1 })?.rawText).toBe('BLQ');
    expect(getCellAnnotation(xy, { columnId: 'ds-y', subcolumnIndex: 2, rowIndex: 1 })?.rawText).toBe('>100');

    // Write back to .prism archive -> verify data.csv literally contains <3.2 and round-trip is lossless!
    const outZip = writePrismArchive(parsed.workspace);
    const unzipped = unzipSync(outZip);
    const colCsv = strFromU8(unzipped['data/tables/tbl-col/data.csv']!);
    expect(colCsv).toContain('<3.2');
    expect(colCsv).toContain('<0.5');
    expect(colCsv).toContain('>100');

    const rt = readPrismArchive(outZip, { now: NOW });
    const colRt = rt.workspace.tables[0] as ColumnTable;
    expect(colRt.columns[0]!.values).toEqual([10.2, 11.4, null]);
    expect(colRt.exclusions).toHaveLength(1);
    expect(getCellAnnotation(colRt, { columnId: 'ds-ctrl', subcolumnIndex: 0, rowIndex: 2 })?.rawText).toBe('<3.2');
    expect(getCellAnnotation(colRt, { columnId: 'ds-trt', subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<0.5');
    expect(getCellAnnotation(colRt, { columnId: 'ds-trt', subcolumnIndex: 0, rowIndex: 2 })?.rawText).toBe('>100');
  });

  it('preserves censored cells in .sigcurve.json, diffWorkspaces, XLSX, tidy CSV, R/Python scripts, and repro bundle', () => {
    const ws = createEmptyWorkspace({ id: 'ws-all', name: 'Censored Suite', now: NOW });
    const col: ColumnTable = {
      id: 'tbl-1',
      name: 'Biomarker',
      kind: 'column',
      columns: [
        { id: 'ctrl', name: 'Control', values: [10.0, 12.0, 11.0, null] },
        { id: 'trt', name: 'Treated', values: [30.0, 32.0, 34.0, 36.0] },
      ],
      exclusions: [],
      cellAnnotations: [
        { cellRef: { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 3 }, rawText: '<3.2', kind: 'left_censored', operator: '<', limit: 3.2 },
      ],
    };
    ws.tables = [col];
    ws.transforms = [
      {
        id: 'tr-1',
        name: 'Impute LOD/2',
        sourceId: 'tbl-1',
        enabled: true,
        steps: [{ id: 'st-1', kind: 'handle_censored', leftRule: 'half_limit' }],
      },
    ];
    ws.analyses = [
      {
        id: 'an-1',
        name: 'Welch Imputed',
        sourceId: 'tr-1',
        enabled: true,
        spec: { kind: 'two_sample_test', method: 'welch_t' },
      },
    ];

    // 1. .sigcurve.json round-trip + semantic diff
    const wsRt = deserializeWorkspace(serializeWorkspace(ws));
    expect(getCellAnnotation(wsRt.tables[0]!, { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 3 })?.rawText).toBe('<3.2');
    const wsEdited = deserializeWorkspace(serializeWorkspace(ws));
    wsEdited.tables[0]!.cellAnnotations = [
      { cellRef: { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 3 }, rawText: '<1.0', kind: 'left_censored', operator: '<', limit: 1.0 },
    ];
    const diff = diffWorkspaces(ws, wsEdited);
    expect(diff.identical).toBe(false);
    expect(diff.cellChanges).toHaveLength(1);
    expect(diff.cellChanges[0]!.before).toBe('<3.2');
    expect(diff.cellChanges[0]!.after).toBe('<1.0');

    // 2. XLSX round-trip keeps column numeric + preserves <3.2
    const xlsxBytes = exportWorkspaceToXlsx(ws);
    const xlsxWs = importXlsxToWorkspace(xlsxBytes);
    expect(xlsxWs.tables[0]!.kind).toBe('column');
    const xlsxCol = xlsxWs.tables[0] as ColumnTable;
    expect(xlsxCol.columns[0]!.values).toEqual([10, 12, 11, null]);
    expect(getCellAnnotation(xlsxCol, { columnId: xlsxCol.columns[0]!.id, subcolumnIndex: 0, rowIndex: 3 })?.rawText).toBe('<3.2');

    // 3. Tidy CSV pivot & serialization
    const tidyCsv = 'group,value\nControl,10\nControl,<3.2\nTreated,30\nTreated,BLQ\n';
    const pivoted = pivotTidyCsvToPrismTable(tidyCsv, { targetKind: 'column' }) as ColumnTable;
    expect(pivoted.columns[0]!.values).toEqual([10, null]);
    expect(getCellAnnotation(pivoted, { columnId: pivoted.columns[0]!.id, subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<3.2');
    expect(getCellAnnotation(pivoted, { columnId: pivoted.columns[1]!.id, subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('BLQ');
    const exportedTidy = serializeTableToTidyCsv(pivoted);
    expect(exportedTidy.split('\n')[0]).toBe('group,subject,value,excluded,censored_raw');
    expect(exportedTidy).toContain('Control,2,,false,<3.2');
    expect(exportedTidy).toContain('Treated,2,,false,BLQ');

    // 4. R & Python scripts + Repro Bundle document censored annotations & substitution cleanly
    const rScript = ejectToRScript(ws, { analysisId: 'an-1' });
    const pyScript = ejectToPythonScript(ws, { analysisId: 'an-1' });
    expect(rScript).toContain('Censored values substituted prior to analysis (1 cell(s); left=half_limit');
    expect(pyScript).toContain('Censored values substituted prior to analysis (1 cell(s); left=half_limit');

    const bundle = exportReproducibleCodeBundle(ws, { analysisId: 'an-1' });
    const bundleFiles = unzipSync(bundle.bytes);
    const resultsJson = JSON.parse(strFromU8(bundleFiles['results.json']!)) as {
      cellAnnotations?: Array<{ rawText: string }>;
    };
    expect(resultsJson.cellAnnotations).toHaveLength(1);
    expect(resultsJson.cellAnnotations![0]!.rawText).toBe('<3.2');
  });
});
