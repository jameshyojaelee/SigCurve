import { describe, expect, it } from 'vitest';
import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateAnalysisNode,
  type ColumnTable,
  type TwoSampleTestSpec,
} from '@sigcurve/stat-core';
import { ejectToPythonScript, ejectToRScript } from '../src/index.js';

type Selection = Pick<TwoSampleTestSpec, 'groupAId' | 'groupBId'>;

function fixture(method: TwoSampleTestSpec['method'], ids: Selection, count = 3) {
  const w = createEmptyWorkspace({ id: 'w', name: 'Numbers' });
  const table: ColumnTable = {
    id: 't', name: 'Readings', kind: 'column', exclusions: [],
    columns: [
      { id: 'a', name: 'First', values: [2, 4, 7, 10] },
      { id: 'b', name: 'Second', values: [3, 5, 9, 14] },
      { id: 'c', name: 'Third', values: [8, 9, 13, 15] },
    ].slice(0, count),
  };
  const spec: TwoSampleTestSpec = { kind: 'two_sample_test', method, ...ids };
  const node = { id: 'n', name: 'Comparison', sourceId: table.id, enabled: true, spec };
  w.tables.push(table);
  w.analyses.push(node);
  w.plots.push(createDefaultPlotSpec({
    id: 'p', name: 'Plot', kind: 'column', sourceId: table.id, analysisIds: [node.id],
  }));
  return { w, node, table };
}

describe('the comparison printed by the scripts', () => {
  it.each([
    ['welch_t', { groupAId: 'a', groupBId: 'c' }, 'Comparison: First - Third, one-sided test for First > Third'],
    ['welch_t', { groupAId: 'c', groupBId: 'a' }, 'Comparison: Third - First, one-sided test for Third > First'],
    ['paired_t', { groupAId: 'a', groupBId: 'c' }, 'Comparison: Third - First, one-sided test for Third > First'],
    ['ratio_paired_t', { groupAId: 'c', groupBId: 'a' }, 'Comparison: First / Third, one-sided test for First > Third'],
  ] as const)('%s %j', (method, ids, line) => {
    const { w, node } = fixture(method, ids);
    node.spec.tail = 'greater';
    expect(ejectToPythonScript(w)).toContain(`print("${line}")`);
    expect(ejectToRScript(w)).toContain(`cat("${line}", "\\n", sep = "")`);
  });
});

it('sets the script output to survive group names the console cannot encode', () => {
  const { w } = fixture('welch_t', { groupAId: 'a', groupBId: 'c' });
  const script = ejectToPythonScript(w);
  expect(script.indexOf('reconfigure(errors="backslashreplace")')).toBeGreaterThan(0);
  expect(script.indexOf('reconfigure(')).toBeLessThan(script.indexOf('print("Comparison'));
});

describe.each(['paired_t', 'welch_t'] as const)('%s group selection', (method) => {
  it('allows comparisons when only unrelated columns have duplicate IDs', () => {
    const { table, node } = fixture(method, { groupAId: 'a', groupBId: 'b' });
    table.columns.push({ id: 'c', name: 'Fourth', values: [32, 34, 35, 38] });
    expect(evaluateAnalysisNode(node, table)).toMatchObject({ groupAId: 'a', groupBId: 'b' });
  });

  it.each([
    [{}, 0, 1],
    [{ groupAId: 'b' }, 1, 0],
    [{ groupAId: 'c' }, 2, 0],
    [{ groupBId: 'a' }, 1, 0],
    [{ groupBId: 'c' }, 0, 2],
    [{ groupAId: 'c', groupBId: 'b' }, 2, 1],
    [{ groupAId: '', groupBId: '' }, 0, 1],
  ] as const)('uses the same ordered groups in the result and both scripts for %j', (ids, i, j) => {
    const { w, table, node } = fixture(method, ids);
    const a = table.columns[i]!, b = table.columns[j]!;
    expect(evaluateAnalysisNode(node, table)).toMatchObject({ groupAId: a.id, groupBId: b.id });
    const r = ejectToRScript(w), py = ejectToPythonScript(w);
    for (const [position, index] of [[i, 0], [j, 1]] as const) {
      const variable = index === 0 ? 'va' : 'vb';
      const rPrefix = method === 'paired_t' ? 'g' + (index + 1) + ' <- df[' : variable + ' <- df$value[';
      const pyVariable = method === 'paired_t' ? (index === 0 ? 'g_a' : 'g_b') : variable;
      expect(r).toContain(rPrefix + 'df$column_index == ' + (position + 1));
      expect(py).toContain(pyVariable + ' = df[df["column_index"] == ' + (position + 1));
    }
  });

  it('keeps equal display labels distinct without changing the input table', () => {
    const { w, table, node } = fixture(method, { groupAId: 'c', groupBId: 'a' });
    table.columns[0]!.name = table.columns[2]!.name = 'Same';
    table.columns[1]!.name = '1. Same';
    expect(evaluateAnalysisNode(node, table)).toMatchObject({ groupAId: 'c', groupBId: 'a' });
    const r = ejectToRScript(w), py = ejectToPythonScript(w);
    expect(r).toContain('df$column_index == 3');
    expect(py).toContain('df["column_index"] == 1');
    for (const script of [r, py]) {
      expect(script).toContain('"1. Same"');
      expect(script).toContain('"2. 1. Same"');
      expect(script).toContain('"3. Same"');
    }
    expect(table.columns.map((c) => c.name)).toEqual(['Same', '1. Same', 'Same']);
  });

  it.each(['a', 'b'])('rejects an ambiguous group ID %s even when names differ', (id) => {
    const { w, table, node } = fixture(method, {});
    table.columns[2]!.id = id;
    expect(() => evaluateAnalysisNode(node, table)).toThrow(/ambiguous/);
    for (const script of [ejectToRScript(w), ejectToPythonScript(w)]) {
      expect(script).toContain('Two-sample comparison not exported');
      expect(script).toContain('ambiguous');
    }
  });

  it('retains column positions across gaps and IDs with different line endings', () => {
    const { w, table, node } = fixture(method, { groupBId: 'x\r1' }, 2);
    table.columns[0]!.id = 'x\r1';
    table.columns[1]!.id = 'x\n1';
    table.columns[1]!.values[1] = null;
    expect(evaluateAnalysisNode(node, table)).toMatchObject({ groupAId: 'x\n1', groupBId: 'x\r1' });
    const r = ejectToRScript(w), py = ejectToPythonScript(w);
    expect(r).toContain('column_index = c(1, 1, 1, 1, 2, 2, 2)');
    expect(py).toContain('df_raw["column_index"] = [1, 1, 1, 1, 2, 2, 2]');
  });

  it.each([
    [{ groupAId: 'goneA' }, 3, 'goneA'],
    [{ groupBId: 'goneB' }, 3, 'goneB'],
    [{ groupAId: 'b', groupBId: 'b' }, 3, 'distinct groups'],
    [{}, 1, 'at least two groups'],
  ] as const)('keeps the plot and explains a rejected comparison for %j', (ids, count, reason) => {
    const { w, table, node } = fixture(method, ids, count);
    expect(() => evaluateAnalysisNode(node, table)).toThrow(reason);
    const r = ejectToRScript(w), py = ejectToPythonScript(w);
    for (const script of [r, py]) {
      const code = script.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
      expect(code).toContain('Two-sample comparison not exported');
      expect(code).toContain(reason);
      expect(code).not.toMatch(/\b(?:t\.test|ttest_ind|ttest_rel|f_oneway|aov)\(/);
    }
    expect(r).toContain('ggsave(');
    expect(py).toContain('fig.savefig(');
  });
});
