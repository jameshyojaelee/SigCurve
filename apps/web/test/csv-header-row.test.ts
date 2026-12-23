import { describe, expect, it } from 'vitest';
import { parseCsvGrid } from '@sigcurve/stat-data';
import { previewImportFile } from '../src/store/importers';

function load(csv: string) {
  const preview = previewImportFile('t.csv', new TextEncoder().encode(csv) as never) as any;
  const table = (preview.workspace?.tables ?? preview.tables ?? [preview.table])[0];
  if (table.kind === 'xy') {
    return {
      names: [table.xTitle, ...table.series.map((x: any) => x.name)],
      values: [table.xValues, ...table.series.map((x: any) => x.subcolumns[0])],
    };
  }
  return {
    names: table.columns.map((c: any) => c.name),
    values: table.columns.map((c: any) => c.values),
  };
}

describe('CSV header row', () => {
  it.each([
    ['nothing', ''],
    ['a title', 'Plate 7 export\n'],
    ['a blank line', '\n'],
    ['the Excel separator hint', 'sep=,\n'],
  ])('keeps the headings of an XY table with %s above them', (_, above) => {
    const t = load(`${above}Time,Control,Drug\n0,1,2\n1,3,4`);
    expect(t.names).toEqual(['Time', 'Control', 'Drug']);
    expect(t.values).toEqual([[0, 1], [1, 3], [2, 4]]);
  });

  it('keeps a sparse first data row in the web import', () => {
    const t = load('Sample,Line A,Line B\n7,,\n1,2,10\n2,4,20');
    expect(t.names).toEqual(['Sample', 'Line A', 'Line B']);
    expect(t.values).toEqual([[7, 1, 2], [null, 2, 4], [null, 10, 20]]);
  });

  it('reads a header that contains a number above a sparse first data row', () => {
    const t = load('Sample,Line A,Line B,24\n7,,,\n1,2,10,5');
    expect(t.names).toEqual(['Sample', 'Line A', 'Line B', '24']);
    expect(t.values).toEqual([[7, 1], [null, 2], [null, 10], [null, 5]]);
  });

  it('keeps a first data row whose ID is text above numeric IDs', () => {
    const t = load('ID,Group,Value\nctl,x,1\n101,y,2\n102,z,3');
    expect(t.names).toEqual(['ID', 'Group', 'Value']);
    expect(t.values[2]).toEqual([1, 2, 3]);
  });

  it('keeps a sparse first row when the file has no header', () => {
    expect(parseCsvGrid('7,,\n1,2,10\n2,4,20').rows).toHaveLength(3);
  });

  it('still treats a blank corner above numeric headings as a header', () => {
    const grid = parseCsvGrid(',0,10\n1,5,6\n2,7,8');
    expect(grid.headers).toEqual(['Column 1', '0', '10']);
    expect(grid.rows).toHaveLength(2);
  });

  it('still treats merged numeric headings as a header', () => {
    expect(parseCsvGrid('0,,10,\n1,2,3,4\n5,6,7,8').rows).toHaveLength(2);
  });

  it('does not mistake row labels or missing-value markers for a header', () => {
    expect(parseCsvGrid('Control,5,6\nTreated,7,8').rows).toHaveLength(2);
    expect(parseCsvGrid('ND,5,6\n3,,\n4,1,2').rows).toHaveLength(3);
    expect(parseCsvGrid('Undetermined,24.1\n25.3,Undetermined\n26,27').rows).toHaveLength(3);
    expect(parseCsvGrid('1,failed,3\n2,4,\n3,5,6').rows).toHaveLength(3);
  });
});
