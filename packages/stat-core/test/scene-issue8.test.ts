/**
 * Issue #8 regression suite:
 * - Item 3: axis spines paint in front of bars, with no bar stroke below the X spine
 * - Item 6: bar texture fill patterns & per-series style overrides
 * - Row-scaled min/max never spreads arrays onto the call stack
 */

import { describe, expect, it } from 'vitest';
import { proposeFigureCritique } from '../src/agentic/index.js';
import {
  BarFillPatternSchema,
  PT_TO_MM,
  PlotSpecSchema,
  SEMANTIC_LAYER_ORDER,
  arrayMinMax,
  canonicalBracketPairKey,
  buildColumnPlotScene,
  buildContingencyPlotScene,
  buildGroupedPlotScene,
  buildPcaScreeScene,
  buildPlotScene,
  composeMultiPanelFigure,
  createDefaultPlotSpec,
  renderSceneToSvg,
  type AnalysisResult,
  type BarFillPattern,
  type ColumnTable,
  type ContingencyTable,
  type GroupedTable,
  type PlotSpec,
  type SceneDocument,
  type SceneNode,
  type SeriesStyleOverride,
  type SignificanceBracketOverride,
  type SurvivalTable,
  type XYTable,
} from '../src/index.js';

const PATTERNS: readonly BarFillPattern[] = [
  'solid',
  'open',
  'diagonal_right',
  'diagonal_left',
  'crosshatch',
  'horizontal',
  'vertical',
  'dots',
];
const COLOR = '#D55E00';
const EPS = 1e-6;

const columnTable: ColumnTable = {
  id: 'col',
  name: 'Col',
  kind: 'column',
  columns: [
    { id: 'a', name: 'A', values: [8, 10, 12] },
    { id: 'b', name: 'B', values: [18, 20, 22] },
  ],
  exclusions: [],
};

const groupedTable: GroupedTable = {
  id: 'grp',
  name: 'Grp',
  kind: 'grouped',
  rowFactorName: 'Row',
  columnFactorName: 'Col',
  rowLabels: ['R1', 'R2'],
  subcolumnFormat: 'replicates',
  subcolumnCount: 3,
  groups: [
    { id: 'a', name: 'A', subcolumns: [[8, 9], [10, 11], [12, 13]] },
    { id: 'b', name: 'B', subcolumns: [[18, 19], [20, 21], [22, 23]] },
  ],
  exclusions: [],
};

const contingencyTable: ContingencyTable = {
  id: 'cont',
  name: 'Cont',
  kind: 'contingency',
  rowLabels: ['Alive', 'Dead'],
  columns: [
    { id: 'a', name: 'A', counts: [20, 80] },
    { id: 'b', name: 'B', counts: [60, 40] },
  ],
  exclusions: [],
};

type SceneKind = 'column' | 'grouped' | 'contingency';
const KINDS: readonly SceneKind[] = ['column', 'grouped', 'contingency'];

function buildBars(kind: SceneKind, spec: Partial<PlotSpec> = {}): SceneDocument {
  const full: Partial<PlotSpec> = { representation: 'bar_only', ...spec };
  if (kind === 'column') return buildColumnPlotScene({ table: columnTable, spec: full });
  if (kind === 'grouped') return buildGroupedPlotScene({ table: groupedTable, spec: full });
  return buildContingencyPlotScene(contingencyTable, full);
}

function layerNodes(doc: SceneDocument, id: string): SceneNode[] {
  return doc.layers.find((l) => l.id === id)?.nodes ?? [];
}

/** Painted extent including stroke. Lines use butt caps, so the cap adds only the normal component. */
function paintedExtent(n: SceneNode): { x0: number; y0: number; x1: number; y1: number } {
  const half = 'stroke' in n && n.stroke && n.stroke !== 'none' ? (n.strokeWidth ?? 0) / 2 : 0;
  if (n.kind === 'rect') {
    return { x0: n.x - half, y0: n.y - half, x1: n.x + n.width + half, y1: n.y + n.height + half };
  }
  if (n.kind === 'circle') {
    const r = n.r + half;
    return { x0: n.cx - r, y0: n.cy - r, x1: n.cx + r, y1: n.cy + r };
  }
  if (n.kind === 'line') {
    const len = Math.hypot(n.x2 - n.x1, n.y2 - n.y1);
    const nx = (Math.abs(n.y2 - n.y1) / len) * half;
    const ny = (Math.abs(n.x2 - n.x1) / len) * half;
    return {
      x0: Math.min(n.x1, n.x2) - nx,
      y0: Math.min(n.y1, n.y2) - ny,
      x1: Math.max(n.x1, n.x2) + nx,
      y1: Math.max(n.y1, n.y2) + ny,
    };
  }
  throw new Error(`unexpected bar node kind ${n.kind}`);
}

/** Painted extent of a bar node after its clip is applied: what a reader actually sees. */
function visibleExtent(doc: SceneDocument, n: SceneNode): ReturnType<typeof paintedExtent> {
  const e = paintedExtent(n);
  const clip = 'clipId' in n ? doc.clips?.find((c) => c.id === n.clipId) : undefined;
  if (!clip) throw new Error(`bar ${n.kind} is not clipped`);
  return {
    x0: Math.max(e.x0, clip.x),
    y0: Math.max(e.y0, clip.y),
    x1: Math.min(e.x1, clip.x + clip.width),
    y1: Math.min(e.y1, clip.y + clip.height),
  };
}

/** All bar nodes for one series: groupId is `a` / `R1::a` for column / grouped, `col` index for contingency. */
function barNodes(doc: SceneDocument, key: string): SceneNode[] {
  return layerNodes(doc, 'bars').filter((n) => {
    const d = n.dataAttr;
    return d?.groupId === key || (d?.role === 'contingency-bar' && `${d.row}:${d.col}` === key);
  });
}

const firstBarKey: Record<SceneKind, string> = { column: 'a', grouped: 'R1::a', contingency: '0:0' };

function style(patch: Partial<SeriesStyleOverride>): SeriesStyleOverride[] {
  return [{ seriesId: 'a', color: COLOR, ...patch }];
}

function axisX(doc: SceneDocument): Extract<SceneNode, { kind: 'line' }> {
  const n = layerNodes(doc, 'axes').find((x) => x.id === 'axis-x');
  if (n?.kind !== 'line') throw new Error('axis-x missing');
  return n;
}

describe('Issue #8 item 3: axes paint in front of bars', () => {
  it('orders axes after bars and bands, and before curves, error bars and points', () => {
    expect(SEMANTIC_LAYER_ORDER).toEqual([
      'background',
      'grid',
      'bars',
      'confidence-bands',
      'axes',
      'fit-curves',
      'error-bars',
      'data-points',
      'brackets',
      'legend',
      'annotations',
    ]);
  });

  it.each(KINDS)('%s: every painted bar precedes the axes layer in the SVG', (kind) => {
    const svg = renderSceneToSvg(buildBars(kind));
    const bars = svg.indexOf('id="layer-bars"');
    const axes = svg.indexOf('id="layer-axes"');
    expect(bars).toBeGreaterThan(-1);
    expect(axes).toBeGreaterThan(bars);
    const role = kind === 'contingency' ? 'data-role="contingency-bar"' : 'data-role="bar"';
    expect(svg.indexOf(role)).toBeGreaterThan(bars);
    expect(svg.lastIndexOf(role)).toBeLessThan(axes);
  });

  it.each(
    KINDS.flatMap((kind) =>
      PATTERNS.flatMap((p) => [undefined, 0, 4].map((lw) => [kind, p, lw] as const)),
    ),
  )('%s / %s / lineWidthPt=%s: nothing shows below the X spine', (kind, fillPattern, lineWidthPt) => {
    const doc = buildBars(kind, { seriesStyles: style({ fillPattern, lineWidthPt }) });
    const spineY = axisX(doc).y1;
    const nodes = layerNodes(doc, 'bars');
    expect(nodes.length).toBeGreaterThan(0);
    const bottoms = nodes.map((n) => visibleExtent(doc, n).y1);
    expect(Math.max(...bottoms)).toBeLessThanOrEqual(spineY + EPS);
    // ...and the bar still reaches the spine, so no gap opens above it
    const own = barNodes(doc, firstBarKey[kind]).map((n) => visibleExtent(doc, n).y1);
    expect(Math.max(...own)).toBeCloseTo(spineY, 6);
  });

  it.each(PATTERNS)('shows a near-zero %s bar (0.1 on 0..100) above the spine', (fillPattern) => {
    const doc = buildColumnPlotScene({
      table: { ...columnTable, columns: [
        { id: 'a', name: 'A', values: [0.1, 0.1] },
        { id: 'b', name: 'B', values: [100, 100] },
      ] },
      spec: {
        representation: 'bar_only',
        yAxis: { title: 'Y', min: 0, max: 100, scale: 'linear' },
        seriesStyles: style({ fillPattern }),
      },
    });
    const spine = axisX(doc);
    const nodes = barNodes(doc, 'a');
    for (const n of nodes) expect(visibleExtent(doc, n).y1).toBeLessThanOrEqual(spine.y1 + EPS);
    // The spine paints over the bar, so its top must clear the spine's upper edge, not just its center.
    const colored = nodes.filter((n) => 'stroke' in n && n.stroke === COLOR);
    expect(colored.length).toBeGreaterThan(0);
    const top = Math.min(...colored.map((n) => visibleExtent(doc, n).y0));
    expect(top).toBeLessThan(spine.y1 - spine.strokeWidth! / 2);
    // SVG does not render a rect of zero height.
    for (const n of nodes) if (n.kind === 'rect') expect(n.height).toBeGreaterThan(0.001);
  });

  it('keeps the full closed border when the zero line is inside the plot', () => {
    const doc = buildColumnPlotScene({
      table: { ...columnTable, columns: [
        { id: 'a', name: 'A', values: [-8, -10, -12] },
        { id: 'b', name: 'B', values: [18, 20, 22] },
      ] },
      spec: { representation: 'bar_only' },
    });
    const [neg] = barNodes(doc, 'a');
    const [pos] = barNodes(doc, 'b');
    if (neg?.kind !== 'rect' || pos?.kind !== 'rect') throw new Error('bars missing');
    expect(pos.y + pos.height).toBeCloseTo(neg.y, 6);
    expect(neg.strokeWidth).toBeCloseTo(0.75 * PT_TO_MM, 9);
    expect(neg.y + neg.height).toBeLessThan(axisX(doc).y1);
  });
});

describe('Issue #8 item 6: bar fill patterns', () => {
  it('validates all 8 patterns, rejects unknown ones, and stays optional', () => {
    expect(BarFillPatternSchema.options).toEqual([...PATTERNS]);
    const base = createDefaultPlotSpec({ id: 'p', name: 'P', kind: 'column', sourceId: 'col' });
    for (const fillPattern of PATTERNS) {
      const parsed = PlotSpecSchema.parse({ ...base, seriesStyles: [{ seriesId: 'a', fillPattern }] });
      expect(parsed.seriesStyles[0]?.fillPattern).toBe(fillPattern);
    }
    expect(
      PlotSpecSchema.safeParse({ ...base, seriesStyles: [{ seriesId: 'a', fillPattern: 'plaid' }] }).success,
    ).toBe(false);
    const legacy = { ...base, seriesStyles: [{ seriesId: 'a', color: COLOR }] };
    expect(PlotSpecSchema.parse(legacy).seriesStyles).toEqual(legacy.seriesStyles);
  });

  it.each(KINDS)('%s: omitting fillPattern renders exactly like solid', (kind) => {
    expect(renderSceneToSvg(buildBars(kind, { seriesStyles: style({}) }))).toBe(
      renderSceneToSvg(buildBars(kind, { seriesStyles: style({ fillPattern: 'solid' }) })),
    );
  });

  it.each(KINDS.flatMap((kind) => PATTERNS.map((p) => [kind, p] as const)))(
    '%s / %s: emits the right marks strictly inside the bar',
    (kind, fillPattern) => {
      const doc = buildBars(kind, { seriesStyles: style({ fillPattern }) });
      const nodes = barNodes(doc, firstBarKey[kind]);
      const fill = nodes[0];
      if (fill?.kind !== 'rect') throw new Error('first bar node must be the fill rect');

      const lines = nodes.filter((n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line');
      const dots = nodes.filter((n) => n.kind === 'circle');
      for (const n of [...lines, ...dots]) {
        const e = paintedExtent(n);
        expect(Object.values(e).every(Number.isFinite)).toBe(true);
        expect(e.x0).toBeGreaterThanOrEqual(fill.x - EPS);
        expect(e.x1).toBeLessThanOrEqual(fill.x + fill.width + EPS);
        expect(e.y0).toBeGreaterThanOrEqual(fill.y - EPS);
        expect(e.y1).toBeLessThanOrEqual(fill.y + fill.height + EPS);
      }

      // SVG y points down: `/` has dx*dy < 0, `\` has dx*dy > 0
      const slopes = new Set(
        lines.map((l) => {
          const dx = l.x2 - l.x1;
          const dy = l.y2 - l.y1;
          if (Math.abs(dy) < EPS) return '-';
          if (Math.abs(dx) < EPS) return '|';
          expect(Math.abs(dx)).toBeCloseTo(Math.abs(dy), 6);
          return dx * dy < 0 ? '/' : '\\';
        }),
      );
      const expected: Record<BarFillPattern, string[]> = {
        solid: [],
        open: [],
        diagonal_right: ['/'],
        diagonal_left: ['\\'],
        crosshatch: ['/', '\\'],
        horizontal: ['-'],
        vertical: ['|'],
        dots: [],
      };
      expect([...slopes].sort()).toEqual([...expected[fillPattern]].sort());
      expect(dots.length > 0).toBe(fillPattern === 'dots');

      if (fillPattern === 'solid') {
        expect(nodes).toHaveLength(1);
        expect(fill.fill).toBe(COLOR);
      } else {
        const border = nodes[nodes.length - 1];
        expect(border).toMatchObject({ kind: 'rect', fill: 'none', stroke: COLOR });
        expect(fill).toMatchObject(
          fillPattern === 'open'
            ? { fill: '#ffffff', fillOpacity: 1 }
            : { fill: COLOR, fillOpacity: 0.12 },
        );
      }
      expect(renderSceneToSvg(doc)).not.toMatch(/<pattern|NaN|Infinity/);
    },
  );

  it.each(['diagonal_right', 'vertical', 'dots'] as const)(
    '%s still marks narrow grouped bars',
    (fillPattern) => {
      const ids = Array.from({ length: 8 }, (_, i) => `g${i}`);
      const doc = buildGroupedPlotScene({
        table: { ...groupedTable, groups: ids.map((id) => ({ id, name: id, subcolumns: [[8, 9], [10, 11], [12, 13]] })) },
        spec: { representation: 'bar_only', seriesStyles: ids.map((seriesId) => ({ seriesId, fillPattern })) },
      });
      for (const id of ids) {
        expect(barNodes(doc, `R1::${id}`).some((n) => n.kind === 'line' || n.kind === 'circle')).toBe(true);
      }
    },
  );

  it.each(KINDS)('%s: draws the pattern in the matching legend swatch only', (kind) => {
    const legend: PlotSpec['legend'] = { visible: true, position: 'outside_right' };
    const childrenOf = (doc: SceneDocument): SceneNode[] => {
      const g = layerNodes(doc, 'legend')[0];
      if (g?.kind !== 'group') throw new Error('legend missing');
      return g.children;
    };
    const plain = childrenOf(buildBars(kind, { legend, seriesStyles: style({}) }));
    const hatched = childrenOf(buildBars(kind, { legend, seriesStyles: style({ fillPattern: 'diagonal_right' }) }));
    expect(plain.filter((n) => n.kind === 'line')).toHaveLength(0);
    const hatch = hatched.filter((n) => n.kind === 'line');
    expect(hatch.length).toBeGreaterThanOrEqual(2);
    const swatch = plain.find((n) => n.kind === 'rect' && n.fill === COLOR)!;
    const s = paintedExtent({ ...swatch, stroke: 'none' } as SceneNode);
    for (const n of hatch) {
      const e = paintedExtent(n);
      expect(e.x0).toBeGreaterThanOrEqual(s.x0 - EPS);
      expect(e.x1).toBeLessThanOrEqual(s.x1 + EPS);
      expect(e.y0).toBeGreaterThanOrEqual(s.y0 - EPS);
      expect(e.y1).toBeLessThanOrEqual(s.y1 + EPS);
    }
    // Series B keeps its untouched solid swatch
    expect(hatched).toContainEqual(plain.filter((n) => n.kind === 'rect').at(-1));
  });

  it.each(
    (['column', 'grouped'] as const).flatMap((kind) =>
      (['box_points', 'points_mean_sd'] as const).map((rep) => [kind, rep] as const),
    ),
  )('%s / %s: leaves marker legends alone, including square markers', (kind, representation) => {
    const base: Partial<PlotSpec> = { representation, legend: { visible: true, position: 'outside_right' } };
    const plain = buildBars(kind, { ...base, seriesStyles: style({}) });
    const hatched = buildBars(kind, { ...base, seriesStyles: style({ fillPattern: 'diagonal_right' }) });
    expect(layerNodes(plain, 'legend')).toHaveLength(1);
    expect(layerNodes(hatched, 'legend')).toEqual(layerNodes(plain, 'legend'));
  });
});

describe('Patterned bars and the plot clip', () => {
  const tall: Partial<PlotSpec>['yAxis'] = { title: 'Y', min: 0, max: 5, scale: 'linear' };

  it.each(KINDS.flatMap((kind) => PATTERNS.map((p) => [kind, p] as const)))(
    '%s / %s: every node of a cut bar carries the clip',
    (kind, fillPattern) => {
      const doc = buildBars(kind, { yAxis: tall, seriesStyles: style({ fillPattern }) });
      const nodes = barNodes(doc, firstBarKey[kind]);
      expect(nodes.length).toBeGreaterThan(0);
      expect(nodes.every((n) => 'clipId' in n && n.clipId === 'bar-clip')).toBe(true);
      expect(layerNodes(doc, 'annotations').some((n) => n.dataAttr?.role === 'off-scale-bar')).toBe(true);
    },
  );

  it.each(PATTERNS)('%s: textures only the visible part of a bar far beyond the axis', (fillPattern) => {
    const build = (value: number) => barNodes(buildColumnPlotScene({
      table: { ...columnTable, columns: [{ id: 'a', name: 'A', values: [value, value] }] },
      spec: { representation: 'bar_only', yAxis: tall, seriesStyles: style({ fillPattern }) },
    }), 'a');
    const huge = build(1e9);
    // 6 is just past the axis maximum of 5
    expect(huge.length).toBeLessThanOrEqual(build(6).length + 2);
    if (fillPattern !== 'solid' && fillPattern !== 'open') expect(huge.length).toBeGreaterThan(4);
  });

  it('puts scree bars in the clipped bars layer', () => {
    const doc = buildPcaScreeScene({
      result: { varianceExplained: [0.7, 0.2, 0.1], cumulativeVariance: [0.7, 0.9, 1] } as unknown as
        Parameters<typeof buildPcaScreeScene>[0]['result'],
    });
    const bars = layerNodes(doc, 'bars');
    expect(bars).toHaveLength(3);
    expect(bars.every((n) => 'clipId' in n && n.clipId === 'bar-clip')).toBe(true);
    expect(layerNodes(doc, 'confidence-bands')).toHaveLength(0);
  });

  it('prefixes clip ids and every reference to them, and changes nothing else', () => {
    const scene = buildBars('column', { seriesStyles: style({ fillPattern: 'dots' }) });
    const hatched = buildBars('grouped', { seriesStyles: style({ fillPattern: 'crosshatch' }) });
    const violin = buildBars('column', { representation: 'violin_points' });
    const figure = composeMultiPanelFigure({ panels: [
      { id: 'one', scene, xMm: 0, yMm: 0 },
      { id: 'two', scene: violin, xMm: 90, yMm: 0 },
    ] });
    for (const doc of [scene, hatched, violin, figure]) {
      const plain = renderSceneToSvg(doc);
      expect(renderSceneToSvg(doc, { clipIdPrefix: '' })).toBe(plain);
      const svg = renderSceneToSvg(doc, { clipIdPrefix: 'thumb-1-' });
      const defs = [...svg.matchAll(/<clipPath id="([^"]+)"/g)].map((m) => m[1]!);
      const refs = [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]!);
      expect(refs.length).toBeGreaterThan(0);
      expect(defs.every((id) => id.startsWith('thumb-1-'))).toBe(true);
      expect(refs.every((id) => defs.includes(id))).toBe(true);
      expect(svg.replaceAll('thumb-1-', '')).toBe(plain);
    }
  });

  it.each(KINDS)('%s: the figure critic counts a patterned bar once', (kind) => {
    const table = { column: columnTable, grouped: groupedTable, contingency: contingencyTable }[kind];
    const detail = (fillPattern: BarFillPattern) => {
      const base = createDefaultPlotSpec({ id: 'p', name: 'P', kind, sourceId: table.id, representation: 'bar_only' });
      const box = buildPlotScene(base, table).metadata!.plotBoxMm!;
      const plot: PlotSpec = {
        ...base,
        seriesStyles: ['a', 'b'].map((seriesId) => ({ seriesId, fillPattern })),
        legend: { ...base.legend, visible: true, position: 'top_right', offsetMm: { x: box.x + box.width * 0.6, y: box.y + box.height * 0.8 } },
      };
      return proposeFigureCritique(plot, buildPlotScene(plot, table)).issues.find((i) => i.id === 'legend-overlap')?.detail;
    };
    expect(detail('solid')).toMatch(/\d bars?/);
    for (const p of ['open', 'crosshatch', 'dots'] as const) expect(detail(p)).toBe(detail('solid'));
  });
});

describe('Saved post-hoc brackets', () => {
  const comparison = (p: number) => ({
    id: 'tukey-a__vs__b', groupAId: 'a', groupBId: 'b', adjustedPValue: p, significant: p < 0.05,
  });
  const anova = (p: number) =>
    ({ kind: 'one_way_anova', postHoc: { comparisons: [comparison(p)] } }) as unknown as AnalysisResult;
  const tTest = (p: number) =>
    ({ kind: 'two_sample_test', groupAId: 'a', groupBId: 'b', pValue: p }) as unknown as AnalysisResult;
  const saved: SignificanceBracketOverride = {
    id: 'br-1', comparisonId: 'tukey-a__vs__b', groupAId: 'a', groupBId: 'b', pValue: 0.5, labelMode: 'exact_p', visible: true,
  };
  const draw = (analyses: AnalysisResult[], brackets: SignificanceBracketOverride[], autoBrackets = true) => {
    const doc = buildColumnPlotScene({ table: columnTable, analyses, spec: { brackets, autoBrackets } });
    return layerNodes(doc, 'brackets').flatMap((n) =>
      n.kind === 'group' && n.dataAttr?.role === 'significance-bracket'
        ? [n.children.map((c) => (c.kind === 'text' ? c.text : '')).join('')]
        : [],
    );
  };

  it('builds one key per unordered pair and slice', () => {
    expect(canonicalBracketPairKey('b', 'a')).toBe(canonicalBracketPairKey('a', 'b'));
    expect(canonicalBracketPairKey('b', 'a', 'R1')).toBe('a::b::R1');
    expect(canonicalBracketPairKey('a', 'b', 'R1')).not.toBe(canonicalBracketPairKey('a', 'b', 'R2'));
  });

  it('shows the live p-value, also after the columns are swapped or auto-brackets are off', () => {
    const live = draw([anova(0.0123)], []);
    expect(live).toHaveLength(1);
    const variants = [
      saved,
      { ...saved, comparisonId: 'tukey-b__vs__a', groupAId: 'b', groupBId: 'a' },
      { ...saved, comparisonId: 'dunnett-b-a', groupAId: 'b', groupBId: 'a' },
    ];
    for (const ov of variants) {
      expect(draw([anova(0.0123)], [ov])).toEqual(live);
      expect(draw([anova(0.0123)], [ov], false)).toEqual(live);
      expect(draw([anova(0.0123)], [{ ...ov, visible: false }])).toEqual([]);
    }
  });

  it('does not reuse a t-test edit for a post-hoc test of the same pair', () => {
    const custom = { ...saved, comparisonId: 'two-a-b', labelMode: 'custom' as const, customLabel: 't-test' };
    const drawn = draw([tTest(0.02), anova(0.0123)], [custom]);
    expect([...drawn].sort()).toEqual(['t-test', ...draw([anova(0.0123)], [])].sort());
  });

  it('keeps an unlinked bracket with its saved p-value and skips one with no width', () => {
    const unlinked = { ...saved, comparisonId: 'two-a-gone' };
    expect(draw([], [unlinked])).toHaveLength(1);
    expect(draw([{ ...tTest(0.02), groupBId: 'c' } as AnalysisResult], [unlinked])).toEqual(draw([], [unlinked]));
    expect(draw([], [{ ...saved, comparisonId: undefined, groupBId: 'a' }])).toEqual([]);
  });
});

describe('Issue #8 item 6: per-series size & line width overrides', () => {
  const radii = (doc: SceneDocument, attr: 'groupId' | 'seriesId', id: string): number[] =>
    layerNodes(doc, 'data-points')
      .filter((n) => n.dataAttr?.[attr] === id && n.kind === 'circle')
      .map((n) => (n.kind === 'circle' ? n.r : Number.NaN));

  it.each(['column', 'grouped'] as const)('%s honors symbolSizePt and lineWidthPt', (kind) => {
    const spec: Partial<PlotSpec> = {
      representation: 'bar_points_sd',
      seriesStyles: style({ symbol: 'circle', symbolSizePt: 9, lineWidthPt: 2 }),
    };
    const doc = buildBars(kind, spec);
    const r = radii(doc, 'groupId', firstBarKey[kind]);
    expect(r).toHaveLength(3);
    for (const v of r) expect(v).toBeCloseTo(4.5 * PT_TO_MM, 9);
    expect(barNodes(doc, firstBarKey[kind])[0]).toMatchObject({ strokeWidth: 2 * PT_TO_MM });
    const other = kind === 'column' ? 'b' : 'R1::b';
    expect(barNodes(doc, other)[0]).toMatchObject({ strokeWidth: 0.75 * PT_TO_MM });
  });

  it('XY honors symbolSizePt and lineWidthPt', () => {
    const table: XYTable = {
      id: 'xy',
      name: 'XY',
      kind: 'xy',
      xValues: [1, 2, 3],
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: [{ id: 'a', name: 'A', subcolumns: [[1, 2, 3]] }],
      exclusions: [],
    };
    const spec = {
      ...createDefaultPlotSpec({ id: 'p', name: 'P', kind: 'xy', sourceId: 'xy' }),
      seriesStyles: style({ symbol: 'circle', symbolSizePt: 9, lineWidthPt: 2, lineStyle: 'solid' }),
    };
    const doc = buildPlotScene(spec, table);
    expect(radii(doc, 'seriesId', 'a')).toEqual([4.5 * PT_TO_MM, 4.5 * PT_TO_MM, 4.5 * PT_TO_MM]);
    const trace = layerNodes(doc, 'fit-curves').find((n) => n.dataAttr?.role === 'xy-trace');
    expect(trace).toMatchObject({ strokeWidth: 2 * PT_TO_MM });
  });

  it('Survival applies overrides to the right arm even when arm names collide', () => {
    const table: SurvivalTable = {
      id: 's',
      name: 'S',
      kind: 'survival',
      arms: [
        { id: 'x', name: 'Same', times: [1, 2, 3], status: [1, 0, 1] },
        { id: 'a', name: 'Same', times: [2, 4, 6], status: [1, 0, 0] },
      ],
      exclusions: [],
    };
    const spec = {
      ...createDefaultPlotSpec({ id: 'p', name: 'P', kind: 'survival', sourceId: 's' }),
      seriesStyles: style({ lineWidthPt: 3, symbolSizePt: 10, lineStyle: 'dashed' }),
    };
    const plain = buildPlotScene({ ...spec, seriesStyles: [] }, table);
    const doc = buildPlotScene(spec, table);
    const curves = (d: SceneDocument) => layerNodes(d, 'fit-curves').filter((n) => n.dataAttr?.role === 'survival-curve');
    expect(curves(doc)[0]).toEqual(curves(plain)[0]);
    expect(curves(doc)[1]).toMatchObject({ stroke: COLOR, strokeWidth: 3 * PT_TO_MM, strokeDasharray: [1.5, 1.0] });
    const heights = layerNodes(doc, 'data-points')
      .filter((n) => n.dataAttr?.role === 'censor-tick')
      .map((n) => (n.kind === 'line' ? n.y2 - n.y1 : Number.NaN));
    expect(heights).toHaveLength(3);
    expect(heights[0]).toBeCloseTo(2.1, 9);
    expect(heights[1]).toBeCloseTo(10 * PT_TO_MM, 9);
    expect(heights[2]).toBeCloseTo(10 * PT_TO_MM, 9);
  });
});

describe('Large-N min/max safety', () => {
  it('arrayMinMax matches Math.min / Math.max, including on empty input', () => {
    expect(arrayMinMax([3, -1, 7, 2])).toEqual({ min: -1, max: 7 });
    expect(arrayMinMax([])).toEqual({ min: Infinity, max: -Infinity });
  });

  it('renders a 150,000-row column bar plot without RangeError', () => {
    const n = 150_000;
    const make = (offset: number) => Array.from({ length: n }, (_, i) => offset + (i % 100) / 10);
    const table: ColumnTable = {
      ...columnTable,
      columns: [
        { id: 'a', name: 'A', values: make(10) },
        { id: 'b', name: 'B', values: make(20) },
      ],
    };
    const doc = buildColumnPlotScene({
      table,
      spec: { representation: 'bar_only', seriesStyles: style({ fillPattern: 'crosshatch' }) },
    });
    expect(barNodes(doc, 'a').length).toBeGreaterThan(2);
    expect(barNodes(doc, 'b')).toHaveLength(1);
    expect(doc.metadata?.yDomain?.max).toBeGreaterThanOrEqual(24.95);
  });
});
