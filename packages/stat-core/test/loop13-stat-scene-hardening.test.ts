import { describe, expect, it } from 'vitest';
import {
  buildPlotScene,
  compareRocCurvesDeLongPaired,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateWorkspace,
  renderSceneToSvg,
  type ColumnTable,
  type TwoSampleTestResult,
} from '../src/index.js';

describe('Loop 13 @sigcurve/stat-core Scene SVG ID & ROC Hardening', () => {
  it('P1-3 (Unique SVG bracket IDs): disambiguates SVG id="bracket-..." when >=2 analyses target the same group pair', () => {
    const table: ColumnTable = {
      id: 'tbl-paired',
      name: 'Paired Comparison',
      kind: 'column',
      matchedRows: true,
      rowTitles: ['D1', 'D2', 'D3', 'D4', 'D5'],
      yTitle: '% Positive',
      columns: [
        { id: 'col-ctrl', name: 'Control', values: [10, 12, 11, 14, 13] },
        { id: 'col-trt', name: 'Treated', values: [25, 28, 26, 30, 29] },
      ],
      exclusions: [],
    };

    const ws = createEmptyWorkspace({ id: 'ws-brackets', name: 'Multi-Analysis Brackets' });
    ws.tables = [table];
    ws.analyses = [
      {
        id: 'an-paired',
        name: 'Paired t-test',
        sourceId: table.id,
        enabled: true,
        spec: {
          kind: 'two_sample_test',
          method: 'paired_t',
          groupAId: 'col-ctrl',
          groupBId: 'col-trt',
        },
      },
      {
        id: 'an-welch',
        name: 'Welch t-test',
        sourceId: table.id,
        enabled: true,
        spec: {
          kind: 'two_sample_test',
          method: 'welch_t',
          groupAId: 'col-ctrl',
          groupBId: 'col-trt',
        },
      },
    ];

    const { results } = evaluateWorkspace(ws).snapshot;
    const r1 = results['an-paired'] as TwoSampleTestResult;
    const r2 = results['an-welch'] as TwoSampleTestResult;
    expect(r1.kind).toBe('two_sample_test');
    expect(r2.kind).toBe('two_sample_test');

    const spec = createDefaultPlotSpec({
      id: 'plot-multi',
      name: 'Multi-Bracket Plot',
      kind: 'column',
      sourceId: table.id,
    });
    const scene = buildPlotScene(spec, table, [r1, r2]);
    const svg = renderSceneToSvg(scene);

    const idMatches = [...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!);
    const bracketIds = idMatches.filter((id) => id.startsWith('bracket-'));
    expect(bracketIds.length).toBeGreaterThanOrEqual(2);

    // Every id="..." attribute across the entire SVG MUST be strictly unique
    const uniqueIds = new Set(idMatches);
    expect(uniqueIds.size).toBe(idMatches.length);
  });

  it('P1-SC-14-2 (DeLong paired ROC): throws RangeError directly when labels/scoresA/scoresB lengths differ', () => {
    expect(() =>
      compareRocCurvesDeLongPaired([0, 1, 0], [1, 2], [1, 2, 3]),
    ).toThrow(RangeError);
    expect(() =>
      compareRocCurvesDeLongPaired([0, 1, 0], [1, 2, 3], [1, 2]),
    ).toThrow(RangeError);
    expect(() =>
      compareRocCurvesDeLongPaired([0, 1], [1, 2, 3], [1, 2, 3]),
    ).toThrow(RangeError);
  });
});
