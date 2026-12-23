import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createEmptyWorkspace,
  evaluateWorkspace,
  resolveTwoSampleGroupIndices,
  type AnalysisSpec,
  type ColumnTable,
  type DataTable,
  type SigCurveWorkspace,
  type TwoSampleTestSpec,
} from '@sigcurve/stat-core';
import { deserializeWorkspace, serializeWorkspace } from '@sigcurve/stat-data';
import { AnalysisView } from '../src/components/AnalysisView';
import {
  chooseTwoSampleGroup,
  describeTwoSampleGroupProblem,
  listTwoSampleGroups,
  shownTwoSampleGroupIds,
} from '../src/components/TwoSampleGroupPicker';
import { StudioProvider } from '../src/store/workspaceStore';

// Invented data. A and B interleave; every C value is above every A value.
const TABLE: ColumnTable = {
  id: 'tbl-abc',
  name: 'Invented ABC',
  kind: 'column',
  yTitle: 'Signal',
  columns: [
    { id: 'col-a', name: 'A', values: [1, 2, 3, 4, 5, 6] },
    { id: 'col-b', name: 'B', values: [1.5, 2.5, 3.5, 4.5, 5.5, 6.5] },
    { id: 'col-c', name: 'C', values: [11, 12, 13, 14, 15, 16] },
  ],
  exclusions: [],
};
const GROUPS = listTwoSampleGroups(TABLE);
const MANN_WHITNEY: TwoSampleTestSpec = { kind: 'two_sample_test', method: 'mann_whitney', alpha: 0.05 };

function workspaceWith(spec: AnalysisSpec, table: DataTable = TABLE): SigCurveWorkspace {
  const ws = createEmptyWorkspace({ id: 'ws-abc', name: 'Invented' });
  ws.tables = [structuredClone(table)];
  ws.analyses = [{ id: 'an-1', name: 'Comparison', sourceId: table.id, enabled: true, spec }];
  return ws;
}

function runPair(spec: TwoSampleTestSpec) {
  const result = evaluateWorkspace(workspaceWith(spec)).snapshot.results['an-1'];
  if (result?.kind !== 'two_sample_test') throw new Error('Expected a two-sample result');
  return result;
}

function render(spec: AnalysisSpec, table?: DataTable) {
  const ws = workspaceWith(spec, table);
  return renderToStaticMarkup(
    <StudioProvider initialWorkspace={ws}>
      <AnalysisView analysis={ws.analyses[0]!} />
    </StudioProvider>,
  );
}

describe('two-sample group picker', () => {
  it('compares A with C by exact ID, gives a different Mann-Whitney answer, and leaves the data alone', () => {
    const before = structuredClone(TABLE);
    const spec = chooseTwoSampleGroup(MANN_WHITNEY, GROUPS, 'B', 'col-c');
    expect(spec).toEqual({ ...MANN_WHITNEY, groupAId: 'col-a', groupBId: 'col-c' });

    const ab = runPair(MANN_WHITNEY);
    const ac = runPair(spec);
    expect([ab.groupAId, ab.groupBId]).toEqual(['col-a', 'col-b']);
    expect([ac.groupAId, ac.groupBId]).toEqual(['col-a', 'col-c']);
    expect(ab.significant).toBe(false);
    expect(ac.significant).toBe(true);
    // Complete separation of 6 vs 6: two of the C(12, 6) = 924 orderings are this extreme.
    expect(ac.pValue).toBeCloseTo(2 / 924, 10);
    expect(TABLE).toEqual(before);

    const saved = deserializeWorkspace(serializeWorkspace(workspaceWith(spec)));
    expect(saved.analyses[0]!.spec).toEqual(spec);
    expect(saved.tables).toEqual([before]);
  });

  it('shows the pair the engine uses when a side is unset', () => {
    for (const ids of [{}, { groupAId: 'col-b' }, { groupBId: 'col-a' }, { groupAId: 'col-c', groupBId: 'col-a' }]) {
      const pair = resolveTwoSampleGroupIndices(TABLE.columns, ids);
      if ('error' in pair) throw new Error(pair.error);
      expect(shownTwoSampleGroupIds(GROUPS, ids)).toEqual({
        A: TABLE.columns[pair.a]!.id,
        B: TABLE.columns[pair.b]!.id,
      });
    }
  });

  it('refuses a same-group or unknown choice and disables the partner in each selector', () => {
    expect(chooseTwoSampleGroup(MANN_WHITNEY, GROUPS, 'B', 'col-a')).toBe(MANN_WHITNEY);
    expect(chooseTwoSampleGroup(MANN_WHITNEY, GROUPS, 'B', 'nope')).toBe(MANN_WHITNEY);

    const html = render({ ...MANN_WHITNEY, groupAId: 'col-a', groupBId: 'col-c' });
    const [selectA, selectB] = ['a', 'b'].map(
      (side) => html.match(new RegExp(`data-testid="two-sample-group-${side}".*?</select>`))![0],
    );
    expect(selectA).toContain('<option value="col-a" selected="">A</option>');
    expect(selectA).toMatch(/<option [^>]*disabled=""[^>]*>C<\/option>/);
    expect(selectB).toContain('<option value="col-c" selected="">C</option>');
    expect(selectB).toMatch(/<option [^>]*disabled=""[^>]*>A<\/option>/);
    expect(html).not.toContain('two-sample-group-problem');
  });

  it('keeps a stored group that is gone visible, and keeps it when the other side changes', () => {
    const spec: TwoSampleTestSpec = { ...MANN_WHITNEY, groupAId: 'col-a', groupBId: 'col-deleted' };
    const html = render(spec);
    expect(html).toContain('Missing group (col-deleted)');
    expect(html).toContain('Group B is no longer in this table. Choose another group.');
    expect(html).not.toContain('analysis-kpi-strip');
    expect(chooseTwoSampleGroup(spec, GROUPS, 'A', 'col-b')).toEqual({ ...spec, groupAId: 'col-b' });
    expect(chooseTwoSampleGroup(spec, GROUPS, 'B', 'col-c')).toEqual({ ...spec, groupBId: 'col-c' });
  });

  it('explains a stored same-group pair and lets either side repair it', () => {
    const spec: TwoSampleTestSpec = { ...MANN_WHITNEY, groupAId: 'col-a', groupBId: 'col-a' };
    expect(describeTwoSampleGroupProblem(GROUPS, spec)).toContain('are the same');
    expect(chooseTwoSampleGroup(spec, GROUPS, 'B', 'col-c').groupBId).toBe('col-c');
  });

  it('numbers repeated names and offers only numeric variables', () => {
    const repeated = { ...TABLE, columns: TABLE.columns.map((c) => ({ ...c, name: 'Dose' })) };
    expect(listTwoSampleGroups(repeated).map((g) => g.label)).toEqual(['1. Dose', '2. Dose', '3. Dose']);

    const variables: DataTable = {
      id: 'tbl-mv',
      name: 'Variables',
      kind: 'multiple_variables',
      columns: [
        { id: 'sex', name: 'Sex', kind: 'categorical', values: ['f', 'm'] },
        { id: 'age', name: 'Age', kind: 'numeric', values: [30, 40] },
        { id: 'mass', name: 'Mass', kind: 'numeric', values: [60, 70] },
      ],
      exclusions: [],
    };
    expect(listTwoSampleGroups(variables).map((g) => g.id)).toEqual(['age', 'mass']);
  });

  it('says which way a one-sided test points, and follows a swap', () => {
    const spec: TwoSampleTestSpec = { ...MANN_WHITNEY, tail: 'less', groupAId: 'col-a', groupBId: 'col-c' };
    const card = (s: TwoSampleTestSpec) => render(s).match(/>([^<>]*?)(?: · )?(?:U|t) = /)![1];
    expect(card(spec)).toBe('A &lt; C');
    expect(card({ ...spec, groupAId: 'col-c', groupBId: 'col-a' })).toBe('C &lt; A');
    // Paired tests subtract A from B, so the same word points the other way.
    expect(card({ ...spec, method: 'paired_t' })).toBe('C &lt; A');
    expect(card({ ...spec, tail: 'two_sided' })).toBe('');
  });

  it('stays out of one-sample tests and ANOVA', () => {
    expect(render({ kind: 'one_sample_test', method: 'one_sample_t', hypotheticalMean: 0 })).not.toContain(
      'two-sample-group',
    );
    expect(render({ kind: 'one_way_anova', method: 'ordinary' })).not.toContain('two-sample-group');
  });
});
