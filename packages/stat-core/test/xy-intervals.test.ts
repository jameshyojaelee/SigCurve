import { describe, expect, it } from 'vitest';
import { buildXyPlotScene, type ErrorBarStyle, type XYTable } from '../src/index.js';

function interval(values: (number | null)[], errorBar: ErrorBarStyle, exclude?: number) {
  const table: XYTable = {
    id: 't', name: 'Readings', kind: 'xy', xFormat: 'numbers', xValues: [1],
    subcolumnCount: values.length, subcolumnFormat: 'replicates',
    series: [{ id: 'a', name: 'A', subcolumns: values.map(v => [v]) }],
    exclusions: exclude === undefined ? [] : [{
      id: 'e', cellRef: { columnId: 'a', rowIndex: 0, subcolumnIndex: exclude },
      active: true, source: 'manual', reason: 'excluded', timestamp: '2026-01-01T00:00:00Z',
    }],
  };
  const doc = buildXyPlotScene({ table, spec: {
    errorBar, yAxis: { title: 'Reading', min: -5, max: 15, scale: 'linear', tickStep: 5 },
  } });
  const nodes = doc.layers.find(l => l.id === 'error-bars')?.nodes ?? [];
  if (!nodes.length) return [];
  const stem = nodes[0];
  if (stem.kind !== 'line') throw new Error('missing stem');
  const ticks = doc.layers.find(l => l.id === 'axes')!.nodes;
  const y = (text: string) => {
    const tick = ticks.find(n => n.kind === 'text' && n.text === text && n.textAnchor === 'end');
    if (tick?.kind !== 'text') throw new Error('missing axis tick ' + text);
    return tick.y;
  };
  const reading = (mm: number) => 10 * (y('0') - mm) / (y('0') - y('10'));
  return [reading(stem.y2), reading(stem.y1)];
}

describe('XY replicate intervals in data units', () => {
  it.each([
    ['range', 1, 10], ['iqr', 1, 5.5], ['sem', 1, 7],
  ] as const)('draws the actual %s bounds of skewed data', (style, low, high) => {
    const [lo, hi] = interval([1, 1, 10], style);
    expect(lo).toBeCloseTo(low, 9);
    expect(hi).toBeCloseTo(high, 9);
  });

  it('ignores excluded and missing measurements before finding endpoints', () => {
    const [lo, hi] = interval([11, null, -4, 5, 5], 'range', 0);
    expect(lo).toBeCloseTo(-4, 9);
    expect(hi).toBeCloseTo(5, 9);
  });

  it('does not draw a stem for equal endpoints or a single value', () => {
    expect(interval([1, 1, 1, 1, 9], 'iqr')).toEqual([]);
    expect(interval([2, 2], 'range')).toEqual([]);
    expect(interval([1], 'range')).toEqual([]);
  });
});
