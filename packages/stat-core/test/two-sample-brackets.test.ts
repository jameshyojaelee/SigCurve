import { describe, expect, it } from 'vitest';
import {
  buildPlotScene,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateWorkspace,
  linkTwoSampleBrackets,
  type AnalysisSpec,
  type ColumnTable,
  type PlotSpec,
  type SceneNode,
  type SignificanceBracketOverride,
  type TwoSampleTestResult,
} from '../src/index.js';

// Invented data. B sits a little above A, and C is far above both.
const TABLE: ColumnTable = {
  id: 'tbl-abc',
  name: 'Invented ABC',
  kind: 'column',
  yTitle: 'Signal',
  columns: [
    { id: 'col-a', name: 'A', values: [1, 2, 3, 4, 5, 6] },
    { id: 'col-b', name: 'B', values: [3, 4, 5, 6, 7, 8] },
    { id: 'col-c', name: 'C', values: [11, 12, 13, 14, 15, 16] },
  ],
  exclusions: [],
};

/** Runs the real engine for each pair, one-sided so that direction changes the p-value. */
function run(...pairs: Array<[string, string]>): TwoSampleTestResult[] {
  const ws = createEmptyWorkspace({ id: 'ws', name: 'Invented' });
  ws.tables = [structuredClone(TABLE)];
  ws.analyses = pairs.map(([a, b], i) => ({
    id: `an-${i}`,
    name: `${a} ${b}`,
    sourceId: TABLE.id,
    enabled: true,
    spec: {
      kind: 'two_sample_test',
      method: 'welch_t',
      tail: 'less',
      groupAId: `col-${a}`,
      groupBId: `col-${b}`,
    } satisfies AnalysisSpec,
  }));
  const { results } = evaluateWorkspace(ws).snapshot;
  return pairs.map((_, i) => {
    const result = results[`an-${i}`];
    if (result?.kind !== 'two_sample_test') throw new Error('Expected a two-sample result');
    return result;
  });
}

function draw(
  results: TwoSampleTestResult[],
  brackets: SignificanceBracketOverride[],
  patch: Partial<PlotSpec> = {},
) {
  const spec = {
    ...createDefaultPlotSpec({ id: 'plot', name: 'Plot', kind: 'column', sourceId: TABLE.id }),
    brackets,
    ...patch,
  };
  const scene = buildPlotScene(spec, TABLE, results);
  const textOf = (nodes: readonly SceneNode[]): string =>
    nodes.map((n) => (n.kind === 'text' ? n.text : n.kind === 'group' ? textOf(n.children) : '')).join('');
  return (scene.layers.find((l) => l.id === 'brackets')?.nodes ?? []).flatMap((n) =>
    n.kind === 'group' && n.dataAttr?.role === 'significance-bracket'
      ? [{ id: n.dataAttr.bracketId, y: Number(n.dataAttr.yMm), text: textOf(n.children) }]
      : [],
  );
}

const [AB, BA, AC] = run(['a', 'b'], ['b', 'a'], ['a', 'c']) as [
  TwoSampleTestResult,
  TwoSampleTestResult,
  TwoSampleTestResult,
];
const labelOf = (result: TwoSampleTestResult) => draw([result], [])[0]!.text;

/** What Add Bracket saves for A vs B, including its copy of the p-value. */
const ADDED: SignificanceBracketOverride = {
  id: 'br-1',
  comparisonId: 'two-col-a-col-b',
  groupAId: 'col-a',
  groupBId: 'col-b',
  pValue: AB.pValue,
  labelMode: 'exact_p',
  visible: true,
};
/** What dragging an automatic bracket saves. Its groups are blank. */
const DRAGGED: SignificanceBracketOverride = {
  id: 'two-col-a-col-b',
  comparisonId: 'two-col-a-col-b',
  groupAId: '',
  groupBId: '',
  labelMode: 'exact_p',
  visible: true,
  yMmOffset: 9,
  xShiftMm: 3,
};

describe('two-sample brackets when the groups are swapped', () => {
  it('uses invented data where the direction changes the answer', () => {
    expect(AB.pValue).toBeLessThan(0.05);
    expect(BA.pValue).toBeGreaterThan(0.95);
    expect(AB.pValue + BA.pValue).toBeCloseTo(1, 8);
    expect(new Set([labelOf(AB), labelOf(BA), labelOf(AC)]).size).toBe(3);
  });

  it('keeps one added bracket and shows the current p-value, not the saved copy', () => {
    expect(draw([AB], [ADDED])).toMatchObject([{ id: 'br-1', text: labelOf(AB) }]);
    expect(draw([BA], [ADDED])).toMatchObject([{ id: 'br-1', text: labelOf(BA) }]);
    expect(draw([AB], [{ ...ADDED, pValue: 0.5 }])).toMatchObject([{ text: labelOf(AB) }]);
  });

  it('keeps a hidden bracket hidden, however it was saved', () => {
    for (const saved of [ADDED, DRAGGED]) {
      for (const result of [AB, BA]) expect(draw([result], [{ ...saved, visible: false }])).toEqual([]);
    }
  });

  it('keeps a dragged position and a custom label', () => {
    const before = draw([AB], [DRAGGED]);
    const after = draw([BA], [DRAGGED]);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: DRAGGED.id, y: before[0]!.y, text: labelOf(BA) });
    expect(after[0]!.y).not.toBe(draw([BA], [])[0]!.y);

    const custom = { ...ADDED, labelMode: 'custom' as const, customLabel: 'key result' };
    expect(draw([BA], [custom])).toMatchObject([{ id: 'br-1', text: 'key result' }]);
  });

  it('shows the current p-value when automatic brackets are off', () => {
    expect(draw([BA], [ADDED], { autoBrackets: false })).toMatchObject([
      { id: 'br-1', text: labelOf(BA) },
    ]);
  });

  it('prefers an edit saved in the current direction and does not draw the other one', () => {
    const forBA = { ...ADDED, id: 'br-2', comparisonId: 'two-col-b-col-a', labelMode: 'custom' as const, customLabel: 'B first' };
    for (const brackets of [[ADDED, forBA], [forBA, ADDED]]) {
      for (const autoBrackets of [true, false]) {
        expect(draw([BA], brackets, { autoBrackets })).toMatchObject([{ id: 'br-2', text: 'B first' }]);
      }
    }
    expect(draw([BA], [ADDED, { ...forBA, visible: false }])).toEqual([]);
  });
});

describe('brackets for other comparisons', () => {
  it('leaves A vs C alone when an A vs B edit exists', () => {
    const drawn = draw([BA, AC], [{ ...ADDED, visible: false }]);
    expect(drawn).toMatchObject([{ id: 'two-col-a-col-c', text: labelOf(AC) }]);
    // The hidden edit is still saved, so returning to either A/B direction hides it again.
    expect(draw([AC], [{ ...ADDED, visible: false }])).toHaveLength(1);
  });

  it('keeps two live one-sided tests of the same pair separate', () => {
    const drawn = draw([AB, BA], [{ ...ADDED, visible: false }]);
    expect(drawn).toMatchObject([{ id: 'two-col-b-col-a', text: labelOf(BA) }]);
  });

  it('leaves a hand-made bracket over the same pair alone', () => {
    const manual: SignificanceBracketOverride = {
      id: 'br-manual',
      groupAId: 'col-a',
      groupBId: 'col-b',
      labelMode: 'custom',
      customLabel: 'my note',
      visible: true,
    };
    expect(draw([BA], [manual]).map((b) => b.text).sort()).toEqual([labelOf(BA), 'my note'].sort());
  });

  it('does not match different groups whose joined IDs happen to read the same', () => {
    // "a" + "b-a" and "a-b" + "a" both join to two-a-b-a.
    const live = { ...BA, groupAId: 'b-a', groupBId: 'a' };
    const other = { ...ADDED, comparisonId: 'two-a-b-a', groupAId: 'a-b', groupBId: 'a' };
    const links = linkTwoSampleBrackets([live], [other]);
    expect(links.resultFor(other)).toBeUndefined();
    expect(links.overrideFor(live)).toBeUndefined();
  });
});
