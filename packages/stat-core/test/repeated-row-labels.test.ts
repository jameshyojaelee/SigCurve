import { describe, expect, it } from 'vitest';
import {
  buildGroupedPlotScene,
  createEmptyWorkspace,
  evaluateWorkspace,
  renderSceneToSvg,
  type AnalysisSpec,
  type GroupedTable,
  type TwoWayAnovaResult,
} from '../src/index.js';

const values = [
  [[20.4, 20, 23], [18.1, 22.1, 22.7], [18.7, 22.4, 24.2], [23, 19.7, 24], [18.2, 21.4, 24.3]],
  [[21.1, 25.8, 24.2], [22.4, 25.8, 24.2], [21, 24.6, 27.1], [21.7, 24.9, 23], [24, 27.4, 22.8]],
  [[21.3, 23.5, 25.8], [21.9, 23.3, 25.5], [22.2, 25.7, 26.4], [23.4, 24.1, 28], [24.2, 22.7, 25.8]],
];
function run(rowLabels: string[], spec: AnalysisSpec) {
  const table: GroupedTable = {
    id: 't', name: 'T', kind: 'grouped', rowLabels, subcolumnFormat: 'replicates', subcolumnCount: 5, exclusions: [],
    groups: values.map((subcolumns, i) => ({ id: `g${i}`, name: `Group ${i}`, subcolumns })),
  };
  const ws = createEmptyWorkspace({ id: 'w', name: 'W' });
  ws.tables = [table];
  ws.analyses = [{ id: 'a', name: 'A', sourceId: 't', enabled: true, spec }];
  const { snapshot, errors } = evaluateWorkspace(ws);
  expect(errors).toEqual({});
  return { table, result: snapshot.results.a! };
}
const labels = [['r', 'r', 'q'], ['', '', ''], ['r', 'r (2)', 'r']];

describe('grouped tables with repeated or blank row labels', () => {
  it.each(['ordinary_type3', 'rm_row', 'rm_column', 'rm_both'] as const)('two-way ANOVA %s keeps every row apart', (method) => {
    const effects = (rows: string[]) =>
      (run(rows, { kind: 'two_way_anova', method }).result as TwoWayAnovaResult).effects.map((e) => [e.source, e.df, e.f, e.pValue]);
    const wanted = effects(['one', 'two', 'three']);
    for (const rows of labels) expect(effects(rows)).toEqual(wanted);
  });

  it("matches pingouin's mixed ANOVA when repeated by column", () => {
    const { effects } = run(['', '', ''], { kind: 'two_way_anova', method: 'rm_column' }).result as TwoWayAnovaResult;
    const row = effects.find((e) => e.source === 'row_factor')!;
    expect(row.f).toBeCloseTo(24.8373, 3);
    expect(row.pValue).toBeCloseTo(5.43e-5, 6);
  });

  it.each(['two_way_rm_row', 'two_way_rm_column'] as const)('mixed model %s keeps every row apart', (design) => {
    const effects = (rows: string[]) => {
      const { result } = run(rows, { kind: 'reml_mixed', design });
      return result.kind === 'reml_mixed' ? result.fixedEffects.map((e) => [e.f, e.pValue]) : [];
    };
    const wanted = effects(['one', 'two', 'three']);
    expect(wanted.length).toBeGreaterThan(2);
    for (const rows of labels) expect(effects(rows)).toEqual(wanted);
  });

  it('names each row in the comparisons and draws the same brackets', () => {
    const draw = (rows: string[]) => {
      const { table, result } = run(rows, { kind: 'two_way_anova', method: 'ordinary_type3', postHoc: { method: 'tukey' } });
      const svg = renderSceneToSvg(buildGroupedPlotScene({ table, spec: { autoBrackets: true }, analyses: [result] }));
      const slices = (result as TwoWayAnovaResult).postHoc!.comparisons.map((c) => c.sliceLabel);
      return { slices: [...new Set(slices)], brackets: svg.match(/<g id="bracket/g)?.length };
    };
    const wanted = draw(['one', 'two', 'three']);
    expect(wanted.brackets).toBeGreaterThan(1);
    expect(draw(['r', 'r', 'q'])).toEqual({ slices: ['r', 'r (2)', 'q'], brackets: wanted.brackets });
    expect(draw(['', '', ''])).toEqual({ slices: ['Row 1', 'Row 2', 'Row 3'], brackets: wanted.brackets });
  });
});
