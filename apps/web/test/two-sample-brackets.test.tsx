import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateWorkspace,
  type SigCurveWorkspace,
  type SignificanceBracketOverride,
} from '@sigcurve/stat-core';
import { Inspector } from '../src/components/Inspector';
import { pickComparisonForNewBracket } from '../src/components/PlotCanvas';
import { resolvePlotLinkedResults } from '../src/store/plotScene';
import { StudioProvider } from '../src/store/workspaceStore';

type Pair = [groupAId: string, groupBId: string];

// What dragging the automatic A vs B bracket saves, plus an old p-value.
const SAVED_AB: SignificanceBracketOverride = {
  id: 'two-col-a-col-b',
  comparisonId: 'two-col-a-col-b',
  groupAId: '',
  groupBId: '',
  pValue: 0.777,
  labelMode: 'exact_p',
  visible: true,
  yMmOffset: 9,
};

// Invented data, tested one-sided so that direction changes the p-value.
function workspaceWith([groupAId, groupBId]: Pair, brackets = [SAVED_AB]): SigCurveWorkspace {
  const ws = createEmptyWorkspace({ id: 'ws-abc', name: 'Invented' });
  ws.tables = [
    {
      id: 'tbl-abc',
      name: 'Invented ABC',
      kind: 'column',
      columns: [
        { id: 'col-a', name: 'A', values: [1, 2, 3, 4, 5, 6] },
        { id: 'col-b', name: 'B', values: [3, 4, 5, 6, 7, 8] },
        { id: 'col-c', name: 'C', values: [11, 12, 13, 14, 15, 16] },
      ],
      exclusions: [],
    },
  ];
  ws.analyses = [
    {
      id: 'an-1',
      name: 'Comparison',
      sourceId: 'tbl-abc',
      enabled: true,
      spec: { kind: 'two_sample_test', method: 'welch_t', tail: 'less', groupAId, groupBId },
    },
  ];
  ws.plots = [
    {
      ...createDefaultPlotSpec({ id: 'plot-1', name: 'Plot', kind: 'column', sourceId: 'tbl-abc' }),
      analysisIds: ['an-1'],
      brackets,
    },
  ];
  return ws;
}

function resultsFor(ws: SigCurveWorkspace) {
  return resolvePlotLinkedResults(ws.plots[0]!, ws, evaluateWorkspace(ws).snapshot);
}

function renderBracketEditor(pair: Pair): string {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (/inspector/i.test(key) ? '{"plot:brackets":true}' : null),
    setItem: () => undefined,
    removeItem: () => undefined,
  });
  return renderToStaticMarkup(
    <StudioProvider initialWorkspace={workspaceWith(pair)}>
      <Inspector />
    </StudioProvider>,
  );
}

describe('saved brackets in the studio after swapping groups', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists the live direction and p-value, read-only, in both directions', () => {
    for (const [pair, name] of [
      [['col-a', 'col-b'], 'A vs B'],
      [['col-b', 'col-a'], 'B vs A'],
    ] as Array<[Pair, string]>) {
      const [result] = resultsFor(workspaceWith(pair));
      if (result?.kind !== 'two_sample_test') throw new Error('Expected a two-sample result');
      const html = renderBracketEditor(pair);
      const input = html.match(/<input[^>]*aria-label="Bracket 1 p-value"[^>]*>/)![0];
      expect(html).toContain(`Show bracket ${name}`);
      expect(input).toContain('readOnly=""');
      expect(input).toContain(`value="${Number(result.pValue.toPrecision(3))}"`);
      expect(html).not.toContain('bracket-unlinked-0');
    }
  });

  it('marks the saved bracket as not linked when the test moves to A vs C', () => {
    const html = renderBracketEditor(['col-a', 'col-c']);
    expect(html).toContain('data-testid="bracket-unlinked-0"');
    expect(html.match(/<input[^>]*aria-label="Bracket 1 p-value"[^>]*>/)![0]).not.toContain('readOnly');
  });

  it('does not offer a swapped pair again, but still offers a different pair', () => {
    const pick = (pair: Pair, brackets?: SignificanceBracketOverride[]) => {
      const ws = workspaceWith(pair, brackets);
      return pickComparisonForNewBracket(resultsFor(ws), ws.plots[0]!.brackets, new Set())?.comparisonId;
    };
    expect(pick(['col-a', 'col-b'])).toBeUndefined();
    expect(pick(['col-b', 'col-a'])).toBeUndefined();
    expect(pick(['col-a', 'col-c'])).toBe('two-col-a-col-c');
    expect(pick(['col-b', 'col-a'], [])).toBe('two-col-b-col-a');
  });
});
