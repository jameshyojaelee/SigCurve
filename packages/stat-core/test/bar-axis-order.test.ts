import { describe, expect, it } from 'vitest';
import {
  buildColumnPlotScene,
  buildGroupedPlotScene,
  buildContingencyPlotScene,
  composeMultiPanelFigure,
  renderSceneToSvg,
  type SceneDocument,
} from '../src/index.js';

function expectVisibleAxis(scene: SceneDocument) {
  const svg = renderSceneToSvg(scene);
  const bar = svg.lastIndexOf('data-role="bar"');
  const axis = svg.indexOf('axis-x"');
  expect(bar).toBeGreaterThan(-1);
  expect(axis).toBeGreaterThan(bar);
  expect(svg.indexOf('id="layer-grid"')).toBeGreaterThan(-1);
  expect(svg.indexOf('id="layer-grid"')).toBeLessThan(bar);
  expect(svg.indexOf('id="layer-error-bars"')).toBeGreaterThan(axis);
}

const yAxis = { title: 'Value', min: 0, max: 10, scale: 'linear' as const, showGrid: true };

describe('Bar chart paint order', () => {
  it.each(['bar_only', 'bar_points_sd', 'bar_points_sem'] as const)(
    'draws %s above the grid and below the axis',
    (representation) => {
      const scene = buildColumnPlotScene({
        table: {
          kind: 'column', id: 'c', name: 'Column', exclusions: [],
          columns: [{ id: 'a', name: 'A', values: [2, 4, 6] }],
        },
        spec: { representation, yAxis },
      });
      expectVisibleAxis(scene);
      const bars = scene.layers.find(l => l.id === 'bars')!.nodes;
      expect(bars).toHaveLength(1);
      const clip = scene.clips?.find(c => 'clipId' in bars[0] && c.id === bars[0].clipId);
      expect(clip).toMatchObject(scene.metadata!.plotBoxMm!);
      if (representation !== 'bar_only') {
        const svg = renderSceneToSvg(scene);
        expect(svg.indexOf('id="layer-data-points"')).toBeGreaterThan(svg.indexOf('axis-x"'));
      }
    },
  );

  it('paints contingency bars below the axis and clips their strokes', () => {
    const scene = buildContingencyPlotScene({
      kind: 'contingency', id: 't', name: 'Counts', exclusions: [],
      rowLabels: ['I', 'II'],
      columns: [{ id: 'a', name: 'A', counts: [3, 7] }, { id: 'b', name: 'B', counts: [6, 4] }],
    });
    const svg = renderSceneToSvg(scene);
    const lastBar = svg.lastIndexOf('data-role="contingency-bar"');
    expect(lastBar).toBeGreaterThan(-1);
    expect(svg.indexOf('axis-x"')).toBeGreaterThan(lastBar);
    expect(scene.layers.find(l => l.id === 'bars')!.nodes).toHaveLength(4);
    expect(scene.layers.find(l => l.id === 'bars')!.nodes.every(n => 'clipId' in n && n.clipId)).toBe(true);
  });

  it('keeps the same order for grouped bars in a composed figure', () => {
    const scene = buildGroupedPlotScene({
      table: {
        kind: 'grouped', id: 'g', name: 'Grouped', exclusions: [],
        rowLabels: ['I', 'II'], subcolumnFormat: 'mean_sd_n', subcolumnCount: 3,
        groups: [
          { id: 'a', name: 'A', subcolumns: [[4, 5], [1, 1], [3, 3]] },
          { id: 'b', name: 'B', subcolumns: [[3, 6], [1, 2], [3, 3]] },
        ],
      },
      spec: { representation: 'bar_only', yAxis },
    });
    expectVisibleAxis(scene);
    expectVisibleAxis(composeMultiPanelFigure({
      panels: [{ id: 'grouped', scene, xMm: 0, yMm: 0 }],
    }));
  });
});
