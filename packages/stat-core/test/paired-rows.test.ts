import { describe, expect, it } from 'vitest';
import {
  evaluateAnalysisNode,
  type CellExclusion,
  type DataTable,
  type TwoSampleTestSpec,
} from '../src/index.js';

function exclude(columnId: string, rowIndex: number, subcolumnIndex = 0): CellExclusion {
  return {
    id: 'omit',
    active: true,
    source: 'manual',
    reason: 'Invalid reading',
    timestamp: '2026-01-01T00:00:00Z',
    cellRef: { columnId, rowIndex, subcolumnIndex },
  };
}

function compare(table: DataTable, method: TwoSampleTestSpec['method']) {
  const result = evaluateAnalysisNode(
    {
      id: 'test',
      name: 'Comparison',
      sourceId: table.id,
      enabled: true,
      spec: { kind: 'two_sample_test', method, groupAId: 'a', groupBId: 'b' },
    },
    table,
  );
  if (result.kind !== 'two_sample_test') throw new Error('Expected a two-sample result');
  return result;
}

describe('two-sample row alignment', () => {
  const readings: DataTable = {
    id: 't', name: 'Readings', kind: 'multiple_variables', exclusions: [exclude('b', 0)],
    columns: [
      { id: 'other', name: 'Other', kind: 'numeric', values: [0, 0, 0] },
      { id: 'b', name: 'B', kind: 'numeric', values: [999, 21, 28, 43, 46, 55, 76, 73, 98] },
      { id: 'a', name: 'A', kind: 'numeric', values: [10, 20, 30, 40, 50, 60, 70, 80, 90] },
    ],
  };

  it.each([
    ['paired_t', 0, 1],
    ['ratio_paired_t', -0.17924311035516194, 0.8628246893082728],
    ['wilcoxon_signed_rank', 18, 1],
  ] as const)('drops the partner of an excluded reading for %s', (method, statistic, pValue) => {
    // B - A = [1, -2, 3, -4, -5, 6, -7, 8]. Ratio reference: ttest_rel(log(B), log(A)).
    const result = compare(readings, method);
    expect(result).toMatchObject({ nA: 8, nB: 8, significant: false });
    expect(result.statistic).toBeCloseTo(statistic, 12);
    expect(result.pValue).toBeCloseTo(pValue, 12);
  });

  it.each(['student_t', 'welch_t', 'mann_whitney'] as const)(
    'retains unmatched observations for %s',
    (method) => {
      expect(compare(readings, method)).toMatchObject({ nA: 9, nB: 8 });
    },
  );

  const nested: DataTable = {
    id: 't', name: 'Readings', kind: 'nested', exclusions: [],
    groups: [
      { id: 'a', name: 'A', replicates: [{ id: 'a1', name: '1', values: [null, 20, 28, 36, 44, 52, 60, 68] }] },
      { id: 'b', name: 'B', replicates: [{ id: 'b1', name: '1', values: [12, 21, 30, 39, 48, 57, 66, null] }] },
    ],
  };

  it.each(['paired_t', 'ratio_paired_t', 'wilcoxon_signed_rank'] as const)(
    'does not infer pairs from the order of nested observations for %s',
    (method) => {
      expect(() => compare(nested, method)).toThrow(/nested tables do not define pairs/i);
    },
  );

  it('leaves independent group extraction unchanged for nested tables', () => {
    expect(compare(nested, 'welch_t')).toMatchObject({ nA: 7, nB: 7 });
  });

  it('keeps the original row matches in uneven column tables', () => {
    const table: DataTable = {
      id: 't', name: 'Readings', kind: 'column', exclusions: [exclude('a', 1)],
      columns: [
        { id: 'a', name: 'A', values: [10, 999, 20, 30, 40] },
        { id: 'b', name: 'B', values: [11, 12, 22, 33] },
      ],
    };
    const result = compare(table, 'paired_t');
    expect(result).toMatchObject({ nA: 3, nB: 3, difference: 2 });
    expect(result.statistic).toBeCloseTo(2 * Math.sqrt(3), 12);
  });

  it.each(['xy', 'grouped'] as const)('matches both row and subcolumn in %s tables', (kind) => {
    const groups = [
      { id: 'a', name: 'A', subcolumns: [[10, 20, 30], [40, 50, 60]] },
      { id: 'b', name: 'B', subcolumns: [[11, null], [42, 999, 63]] },
    ];
    const table: DataTable = {
      id: 't', name: 'Readings', exclusions: [exclude('b', 1, 1)],
      subcolumnCount: 2, subcolumnFormat: 'replicates',
      ...(kind === 'xy'
        ? { kind, series: groups, xFormat: 'numbers' as const, xValues: [1, 2, 3] }
        : { kind, groups, rowLabels: ['I', 'II', 'III'] }),
    };
    // (10, 11), (40, 42), (60, 63) survive the gap, short subcolumn and exclusion.
    const result = compare(table, 'paired_t');
    expect(result).toMatchObject({ nA: 3, nB: 3, difference: 2, df: 2 });
    expect(result.statistic).toBeCloseTo(2 * Math.sqrt(3), 12);
  });

  it('uses only the means and respects X exclusions for paired XY summaries', () => {
    const table: DataTable = {
      id: 't', name: 'Readings', kind: 'xy', exclusions: [exclude('__x__', 3)],
      xFormat: 'numbers', xValues: [1, 2, 3, 4], subcolumnCount: 3, subcolumnFormat: 'mean_sd_n',
      series: [
        { id: 'a', name: 'A', subcolumns: [[10, 20, 30, 40], [1, 1, 1, 1], [5, 5, 5, 5]] },
        { id: 'b', name: 'B', subcolumns: [[null, 21, 33, 999], [1, 1, 1, 1], [5, 5, 5, 5]] },
      ],
    };
    const result = compare(table, 'paired_t');
    expect(result).toMatchObject({ nA: 2, nB: 2, difference: 2 });
    expect(result.statistic).toBeCloseTo(2, 12);
  });
});
