import { runDescriptiveAnalysis } from '@sigcurve/stat-core';
import { expect, it } from 'vitest';
import { importXlsxToWorkspace, writeXlsxWorkbook } from '../src/codecs/xlsx.js';

it('imports a tall Excel data sheet with column labels, blank cells, and all observations intact', () => {
  const rowCount = 150_000;
  const lineAPattern = [null, 2, 4];
  const rows = Array.from({ length: rowCount }, (_, index) => [
    index,
    null,
    lineAPattern[index % lineAPattern.length],
    index % 2 === 0 ? 10 : 20,
    index === rowCount - 1 ? 99 : null,
  ]);
  const bytes = writeXlsxWorkbook({
    sheets: [{
      name: 'Factory measurements',
      rows: [[], ['Sample', null, 'Line A', 'Line B'], ...rows],
    }],
  });

  const [table] = importXlsxToWorkspace(bytes).tables;
  expect(table).toMatchObject({ kind: 'column', name: 'Factory measurements' });
  if (table?.kind !== 'column') throw new Error('Expected a numeric column table');

  const names = table.columns.map((column) => column.name);
  expect(names).toEqual(['Sample', 'Line A', 'Line B', 'Col 4']);
  const [sample, lineA, lineB, unlabeled] = table.columns;
  expect(sample.values).toHaveLength(rowCount);
  expect(sample.values[0]).toBe(0);
  expect(sample.values.at(-1)).toBe(rowCount - 1);
  expect(lineA.values.slice(0, 3)).toEqual(lineAPattern);
  expect(unlabeled.values[0]).toBeNull();
  expect(unlabeled.values.at(-1)).toBe(99);

  const { groups } = runDescriptiveAnalysis([lineA, lineB]);
  expect(groups[0]).toMatchObject({ groupName: 'Line A', n: 100_000, missing: 50_000 });
  expect(groups[0].mean).toBeCloseTo(3, 10);
  expect(groups[1]).toMatchObject({ groupName: 'Line B', n: 150_000, missing: 0 });
  expect(groups[1].mean).toBeCloseTo(15, 10);
});
