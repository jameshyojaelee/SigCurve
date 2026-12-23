import { describe, expect, it } from 'vitest';
import {
  createEmptyWorkspace,
  describeTwoSampleDirection,
  evaluateWorkspace,
  generateMethodsParagraph,
  type AnalysisNode,
  type AnalysisSpec,
  type ColumnTable,
  type TwoSampleTestSpec,
} from '../src/index.js';

// Invented pairs. Drug is higher than Control in every row, by a different amount each time.
const TABLE: ColumnTable = {
  id: 'tbl',
  name: 'Invented',
  kind: 'column',
  yTitle: 'Signal',
  columns: [
    { id: 'control', name: 'Control', values: [5.1, 6.2, 4.8, 7.3, 5.9, 6.6, 5.4, 6.9] },
    { id: 'drug', name: 'Drug', values: [9.3, 9.9, 8.1, 12.4, 9.2, 11.0, 8.9, 10.8] },
  ],
  exclusions: [],
};
const METHODS = ['student_t', 'welch_t', 'mann_whitney', 'paired_t', 'ratio_paired_t', 'wilcoxon_signed_rank'] as const;

function run(spec: AnalysisSpec) {
  const ws = createEmptyWorkspace({ id: 'ws', name: 'Invented' });
  const node: AnalysisNode = { id: 'an', name: 'Test', sourceId: 'tbl', enabled: true, spec };
  ws.tables = [structuredClone(TABLE)];
  ws.analyses = [node];
  const result = evaluateWorkspace(ws).snapshot.results.an!;
  return { result, text: generateMethodsParagraph(node, result, { table: TABLE }) };
}

describe('direction of a two-sample test', () => {
  for (const method of METHODS) {
    for (const [groupAId, groupBId] of [['control', 'drug'], ['drug', 'control']] as const) {
      for (const tail of ['greater', 'less'] as const) {
        it(`${method}, ${groupAId} as A, ${tail}: the words agree with the p value`, () => {
          const spec: TwoSampleTestSpec = { kind: 'two_sample_test', method, alpha: 0.05, tail, groupAId, groupBId };
          const { result, text } = run(spec);
          if (result.kind !== 'two_sample_test') throw new Error('Expected a two-sample result');
          const { alternative, difference } = describeTwoSampleDirection(method, tail, result.groupAName, result.groupBName);

          // Drug really is higher, so only a test that looks for that can come out significant.
          const looksForTheTruth = alternative === 'Drug > Control' || alternative === 'Control < Drug';
          expect(result.pValue < 0.05).toBe(looksForTheTruth);
          expect(text).toContain(`one-sided (${tail}, ${alternative})`);
          expect(difference.startsWith('Drug')).toBe(result.difference > 0);
        });
      }
    }
  }

  it('uses Group A and Group B when the names cannot tell the sides apart', () => {
    expect(describeTwoSampleDirection('welch_t', 'less', 'Drug', 'Drug').alternative).toBe('Group A < Group B');
    expect(describeTwoSampleDirection('paired_t', 'greater', ' ', 'Drug').alternative).toBe('Drug > Group A');
  });

  it('leaves two-sided wording alone', () => {
    const { text } = run({ kind: 'two_sample_test', method: 'paired_t', alpha: 0.05 });
    expect(text).toContain('used a two-sided paired Student t-test');
    expect(describeTwoSampleDirection('paired_t', 'two_sided', 'A', 'B').alternative).toBeNull();
  });

  it('names the reference value of a one-sample test', () => {
    const one = { kind: 'one_sample_test', method: 'one_sample_t', hypotheticalMean: 6, alpha: 0.05 } as const;
    expect(run({ ...one, tail: 'greater' }).text).toContain(
      'against the hypothetical value of 6 using a one-sided (greater than 6) one-sample Student t-test',
    );
    expect(run(one).text).toContain('against the hypothetical value of 6 using a two-sided one-sample');
  });
});
