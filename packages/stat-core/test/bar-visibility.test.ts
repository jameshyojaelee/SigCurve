import { describe, expect, it } from 'vitest';
import { proposeFigureCritique } from '../src/agentic/index.js';
import {
  buildPlotScene,
  createDefaultPlotSpec,
  renderSceneToSvg,
  type ColumnTable,
  type ContingencyTable,
  type GroupedTable,
  type PlotSpec,
  type SceneDocument,
  type SceneNode,
} from '../src/index.js';

const boxes: ColumnTable = {
  kind: 'column', id: 'boxes', name: 'Box weight', exclusions: [],
  columns: [
    { id: 'small', name: 'Small', values: [3, 4, 5] },
    { id: 'large', name: 'Large', values: [13, 14, 15] },
  ],
};

const shelves: GroupedTable = {
  kind: 'grouped', id: 'shelves', name: 'Shelf load', exclusions: [],
  rowLabels: ['Top', 'Bottom'], subcolumnFormat: 'mean_sd_n', subcolumnCount: 3,
  groups: [
    { id: 'oak', name: 'Oak', subcolumns: [[4, 14], [1, 1], [3, 3]] },
    { id: 'pine', name: 'Pine', subcolumns: [[3, 6], [1, 1], [3, 3]] },
  ],
};

const tiles: ContingencyTable = {
  kind: 'contingency', id: 'tiles', name: 'Tile count', exclusions: [],
  rowLabels: ['Box 1', 'Box 2'],
  columns: [
    { id: 'red', name: 'Red', counts: [4, 14] },
    { id: 'blue', name: 'Blue', counts: [6, 5] },
  ],
};

type Table = ColumnTable | GroupedTable | ContingencyTable;

function plotFor(
  table: Table,
  yAxis: Partial<PlotSpec['yAxis']> = {},
  rest: Partial<PlotSpec> = {},
): PlotSpec {
  const base = createDefaultPlotSpec({
    id: 'p', name: 'P', sourceId: table.id, kind: table.kind, representation: 'bar_only',
  });
  return { ...base, ...rest, yAxis: { ...base.yAxis, ...yAxis } };
}

function layer(scene: SceneDocument, id: string): SceneNode[] {
  return scene.layers.find((l) => l.id === id)?.nodes ?? [];
}

function markers(scene: SceneDocument) {
  return layer(scene, 'annotations').filter(
    (n): n is Extract<SceneNode, { kind: 'polygon' }> =>
      n.kind === 'polygon' && n.dataAttr?.role === 'off-scale-bar',
  );
}

function legendIssue(plot: PlotSpec, scene: SceneDocument) {
  return proposeFigureCritique(plot, scene).issues.find((i) => i.id === 'legend-overlap');
}

describe('Legend check sees bars', () => {
  const legend = (offsetMm?: { x: number; y: number }): Partial<PlotSpec> => ({
    legend: { ...plotFor(tiles).legend, visible: true, position: 'top_right', offsetMm },
  });

  it.each([tiles, shelves])('warns when the legend covers $kind bars', (table) => {
    const box = buildPlotScene(plotFor(table), table).metadata!.plotBoxMm!;
    const plot = plotFor(table, {}, legend({ x: box.x + box.width * 0.6, y: box.y + box.height * 0.7 }));
    const scene = buildPlotScene(plot, table);
    const issue = legendIssue(plot, scene);
    expect(issue?.detail).toMatch(/\d bars?/);
    expect(proposeFigureCritique(plot, scene).passedChecks.join()).not.toContain('Legend placement clear');

    const fixed = { ...plot, ...issue!.plotPatch };
    expect(legendIssue(fixed, buildPlotScene(fixed, table))).toBeUndefined();
  });

  it('warns when the legend covers a single bar', () => {
    const one: ContingencyTable = {
      ...tiles, rowLabels: ['Box 1'], columns: [{ id: 'red', name: 'Red', counts: [14] }],
    };
    const box = buildPlotScene(plotFor(one), one).metadata!.plotBoxMm!;
    const plot = plotFor(one, {}, legend({ x: box.x + box.width / 2, y: box.y + box.height / 2 }));
    expect(legendIssue(plot, buildPlotScene(plot, one))?.detail).toContain('1 bar.');
  });

  it('ignores empty bars and the hidden part of a cut bar', () => {
    const empty: ContingencyTable = {
      ...tiles, columns: tiles.columns.map((c) => ({ ...c, counts: [0, 0] })),
    };
    const box = buildPlotScene(plotFor(empty), empty).metadata!.plotBoxMm!;
    const low = plotFor(empty, {}, legend({ x: box.x + 5, y: box.y + box.height - 4 }));
    expect(legendIssue(low, buildPlotScene(low, empty))).toBeUndefined();

    // The legend sits in the top margin, where only the clipped part of the bar would reach.
    const plot = plotFor(tiles, { min: 0, max: 7 }, { ...legend(), title: undefined });
    const scene = buildPlotScene(plot, tiles);
    const plotBox = scene.metadata!.plotBoxMm!;
    layer(scene, 'legend').splice(0, Infinity, {
      kind: 'rect', x: plotBox.x, y: plotBox.y - 3, width: plotBox.width, height: 2,
    });
    expect(legendIssue(plot, scene)).toBeUndefined();
  });
});

describe('Bars beyond a manual axis limit', () => {
  it.each([
    [boxes, 'Large'],
    [shelves, 'Bottom, Oak'],
    [tiles, 'Box 2, Red'],
  ] as const)('marks the cut bar and reports it (%#)', (table, label) => {
    const plot = plotFor(table, { min: 0, max: 10 });
    const scene = buildPlotScene(plot, table);
    const box = scene.metadata!.plotBoxMm!;
    const found = markers(scene);
    expect(found).toHaveLength(1);
    expect(found[0]!.dataAttr).toMatchObject({ label, value: '14', limit: 'max' });

    // Arrowhead sits inside the plot, on the cut edge, pointing up.
    const ys = found[0]!.points.map(([, y]) => y);
    expect(ys[0]).toBeLessThan(ys[1]!);
    expect(ys[0]).toBeGreaterThanOrEqual(box.y);
    expect(ys[0]! - box.y).toBeLessThan(0.5);

    const svg = renderSceneToSvg(scene);
    expect(svg.indexOf('data-role="off-scale-bar"')).toBeGreaterThan(svg.indexOf('id="layer-axes"'));

    const issue = proposeFigureCritique(plot, scene).issues.find((i) => i.id === 'off-scale-bars')!;
    expect(issue.title).toBe('1 bar extends beyond the Y-axis range');
    expect(issue.detail).toContain(`${label} (14)`);

    expect(issue.safeAutoFix).toBe(false);
    const bulk = proposeFigureCritique(plot, scene).applyCritiqueFixes(plot);
    expect(bulk.yAxis.max).toBe(plot.yAxis.max);
    const fixed = { ...plot, ...issue.plotPatch };
    expect(fixed.yAxis).toMatchObject({ min: 0 });
    const after = buildPlotScene(fixed, table);
    expect(markers(after)).toHaveLength(0);
    expect(proposeFigureCritique(fixed, after).issues.some((i) => i.id === 'off-scale-bars')).toBe(false);
  });

  it('leaves charts alone when every bar fits, including one that ends on the limit', () => {
    for (const table of [boxes, shelves, tiles]) {
      for (const axis of [{}, { min: 0, max: 14 }]) {
        const plot = plotFor(table, axis);
        const scene = buildPlotScene(plot, table);
        expect(markers(scene)).toHaveLength(0);
        expect(proposeFigureCritique(plot, scene).issues.some((i) => i.id === 'off-scale-bars')).toBe(false);
      }
    }
  });

  it('cuts the whisker of an off-scale bar and no other', () => {
    for (const representation of ['bar_only', 'bar_points_sd'] as const) {
      const scene = buildPlotScene(plotFor(boxes, { min: 0, max: 10 }, { representation }), boxes);
      const [small, large] = layer(scene, 'bars') as Array<Extract<SceneNode, { kind: 'rect' }>>;
      const whiskers = (bar: typeof small) =>
        layer(scene, 'error-bars').filter(
          (n): n is Extract<SceneNode, { kind: 'line' }> =>
            n.kind === 'line' && n.x1 >= bar!.x && n.x2 <= bar!.x + bar!.width,
        );
      expect(whiskers(small).length).toBeGreaterThan(0);
      expect(whiskers(small).every((n) => n.clipId === undefined)).toBe(true);
      expect(whiskers(large).length).toBeGreaterThan(0);
      expect(whiskers(large).every((n) => n.clipId === 'bar-clip')).toBe(true);
    }
  });

  it('points down for values under the minimum and clears only that limit', () => {
    const depth: ColumnTable = {
      ...boxes,
      columns: [
        { id: 'a', name: 'Step', values: [-3, -4, -5] },
        { id: 'b', name: 'Pit', values: [-13, -14, -15] },
      ],
    };
    const plot = plotFor(depth, { min: -10, max: 5 });
    const scene = buildPlotScene(plot, depth);
    const [marker, ...others] = markers(scene);
    expect(others).toHaveLength(0);
    expect(marker!.dataAttr).toMatchObject({ label: 'Pit', limit: 'min' });
    expect(marker!.points[0]![1]).toBeGreaterThan(marker!.points[1]![1]);
    const issue = proposeFigureCritique(plot, scene).issues.find((i) => i.id === 'off-scale-bars')!;
    expect(issue.plotPatch.yAxis).toMatchObject({ max: 5 });
    expect(issue.plotPatch.yAxis!.min).toBeUndefined();
  });

  it('follows a reversed axis', () => {
    const [marker] = markers(buildPlotScene(plotFor(boxes, { min: 0, max: 10, reverse: true }), boxes));
    expect(marker!.dataAttr).toMatchObject({ limit: 'max' });
    expect(marker!.points[0]![1]).toBeGreaterThan(marker!.points[1]![1]);
  });

  it('works on a log axis', () => {
    const found = markers(buildPlotScene(plotFor(boxes, { scale: 'log10', min: 1, max: 10 }), boxes));
    expect(found.map((n) => n.dataAttr!.label)).toEqual(['Large']);
  });

  it('reports a real zero count under the minimum but not an excluded cell', () => {
    const table: ContingencyTable = {
      ...tiles,
      columns: [
        { id: 'red', name: 'Red', counts: [0, 9] },
        { id: 'blue', name: 'Blue', counts: [8, 7] },
      ],
      exclusions: [{
        id: 'x', cellRef: { columnId: 'blue', subcolumnIndex: 0, rowIndex: 0 },
        active: true, source: 'manual', reason: 'Miscount', timestamp: '2026-01-01T00:00:00Z',
      }],
    };
    const found = markers(buildPlotScene(plotFor(table, { min: 5, max: 10 }), table));
    expect(found.map((n) => n.dataAttr!.label)).toEqual(['Box 1, Red']);
  });

  it('keeps the marker on the cut edge when stacked brackets push the plot down', () => {
    const plot = plotFor(boxes, { min: 0, max: 10 }, {
      title: 'Box weight',
      brackets: Array.from({ length: 6 }, (_, i) => ({
        id: `b${i}`, groupAId: 'small', groupBId: 'large', pValue: 0.02, labelMode: 'exact_p' as const, visible: true,
      })),
    });
    const scene = buildPlotScene(plot, boxes);
    expect(scene.heightMm).toBeGreaterThan(plot.heightMm);
    const box = scene.metadata!.plotBoxMm!;
    expect(markers(scene)[0]!.points[0]![1] - box.y).toBeCloseTo(0.3, 6);
  });
});
