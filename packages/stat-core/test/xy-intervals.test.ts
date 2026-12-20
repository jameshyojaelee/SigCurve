import { describe, expect, it } from 'vitest';
import {
  buildXyPlotScene, createDefaultPlotSpec, createEmptyWorkspace, evaluateWorkspace, generateWorkspaceMethodsSection,
  type ErrorBarStyle, type XYTable,
} from '../src/index.js';

function readings(values: (number | null)[], exclude?: number): XYTable {
  return {
    id: 't', name: 'Readings', kind: 'xy', xFormat: 'numbers', xValues: [1],
    subcolumnCount: values.length, subcolumnFormat: 'replicates',
    series: [{ id: 'a', name: 'A', subcolumns: values.map(v => [v]) }],
    exclusions: exclude === undefined ? [] : [{
      id: 'e', cellRef: { columnId: 'a', rowIndex: 0, subcolumnIndex: exclude },
      active: true, source: 'manual', reason: 'excluded', timestamp: '2026-01-01T00:00:00Z',
    }],
  };
}

function interval(values: (number | null)[], errorBar: ErrorBarStyle, exclude?: number) {
  const doc = buildXyPlotScene({ table: readings(values, exclude), spec: {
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
  const marker = doc.layers.find(l => l.id === 'data-points')?.nodes.find(n => n.dataAttr?.role === 'data-point');
  if (marker?.kind !== 'circle') throw new Error('missing center marker');
  return [reading(stem.y2), reading(stem.y1), reading(marker.cy)];
}

function presentation(table: XYTable, errorBar?: ErrorBarStyle) {
  const workspace = createEmptyWorkspace({ id: 'w', name: 'Readings' });
  workspace.tables.push(table);
  workspace.plots.push(createDefaultPlotSpec({
    id: 'p', name: 'Plot', kind: 'xy', sourceId: table.id, ...(errorBar ? { errorBar } : {}),
  }));
  return generateWorkspaceMethodsSection(workspace, {}, {}).fullText;
}

describe('XY replicate intervals in data units', () => {
  it.each([
    ['range', 1, 10, 4], ['iqr', 1, 5.5, 1], ['sem', 1, 7, 4],
  ] as const)('draws the actual %s bounds of skewed data', (style, low, high, center) => {
    const [lo, hi, marker] = interval([1, 1, 10], style);
    expect(lo).toBeCloseTo(low, 9);
    expect(hi).toBeCloseTo(high, 9);
    expect(marker).toBeCloseTo(center, 9);
  });

  it('describes the centers of XY replicate intervals in the methods text', () => {
    const table = readings([1, 1, 10]);
    expect(presentation(table, 'range')).toContain('mean with min–max range');
    expect(presentation(table, 'iqr')).toContain('median with interquartile range');
  });

  it.each([
    ['mean_sd_n', 'standard deviations'],
    ['mean_sem_n', 'standard errors'],
    ['mean_ci_n', 'confidence intervals'],
  ] as const)('reports the error values actually supplied in %s tables', (format, label) => {
    const table = readings([10, 4, 16]);
    table.subcolumnFormat = format;
    for (const style of [undefined, 'sd', 'sem', 'ci95', 'range', 'iqr'] as const) {
      const text = presentation(table, style);
      expect(text).toContain('means and ' + label + ' from the plotted table');
      expect(text).not.toMatch(/individual observations|min–max|interquartile/);
    }
    expect(presentation(table, 'none')).toContain('table means without error bars');
  });

  it.each(['t', 'log'])('describes the displayed table %s separately from the analysis input', (sourceId) => {
    const workspace = createEmptyWorkspace({ id: 'w', name: 'Readings' });
    const table = readings([10, 4, 16]);
    table.xValues = [1, 2, 3];
    table.subcolumnFormat = 'mean_sd_n';
    table.series[0]!.subcolumns = [[10, 20, 40], [4, 8, 16], [16, 16, 16]];
    workspace.tables.push(table);
    workspace.transforms.push({
      id: 'log', name: 'Scaled readings', sourceId: table.id, enabled: true,
      steps: [{ id: 's', kind: 'log10', target: 'y' }],
    });
    workspace.analyses.push({
      id: 'a', name: 'Correlation', sourceId: 'log', enabled: true, spec: { kind: 'correlation', method: 'pearson' },
    });
    workspace.plots.push(createDefaultPlotSpec({
      id: 'p', name: 'Plot', kind: 'xy', sourceId, errorBar: 'sem', analysisIds: ['a'],
    }));
    const { snapshot, resolvedTables } = evaluateWorkspace(workspace);
    const text = generateWorkspaceMethodsSection(workspace, snapshot.results, resolvedTables).perAnalysis.a;
    expect(text).toContain('log10');
    expect(text).toContain('Scaled readings');
    expect(text).toContain('standard deviations');
    if (sourceId === 'log') expect(text).not.toContain('supplied');
  });

  it('uses the renderer default when the error style is absent', () => {
    const w = createEmptyWorkspace({ id: 'w', name: 'Readings' });
    w.tables.push(readings([1, 2, 4]));
    const plot = createDefaultPlotSpec({ id: 'p', name: 'Plot', kind: 'xy', sourceId: 't' });
    Reflect.deleteProperty(plot, 'errorBar');
    w.plots.push(plot);
    expect(generateWorkspaceMethodsSection(w, {}, {}).fullText).toContain('mean ± SD');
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
