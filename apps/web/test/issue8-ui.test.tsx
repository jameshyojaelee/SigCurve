import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildPlotScene,
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateWorkspace,
  renderSceneToSvg,
  type AnalysisNode,
  type ColumnTable,
  type GroupedTable,
  type MultipleVariablesTable,
  type NestedTable,
  type PlotSpec,
  type SigCurveWorkspace,
  type XYTable,
} from '@sigcurve/stat-core';
import { AnalysisView } from '../src/components/AnalysisView';
import { DataGrid } from '../src/components/DataGrid';
import { FigureComposer } from '../src/components/FigureComposer';
import { Inspector } from '../src/components/Inspector';
import { pickComparisonForNewBracket, PlotCanvas } from '../src/components/PlotCanvas';
import { ToastProvider } from '../src/components/ToastStack';
import { TopToolbar } from '../src/components/TopToolbar';
import {
  AnalyzeDialog,
  listSelectableColumns,
  minColumnsForSpec,
  normalizeColumnIds,
  pickColumnPair,
  resolveColumnPair,
} from '../src/components/modals/AnalyzeAndTableModals';
import { downloadSceneExport } from '../src/store/importers';
import { openWorkspaceSelection, StudioProvider, type StudioContextValue } from '../src/store/workspaceStore';

let studioOverride: Partial<StudioContextValue> | null = null;

vi.mock('../src/store/workspaceStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/store/workspaceStore')>();
  return {
    ...actual,
    useStudio: () => {
      const base = actual.useStudio();
      return studioOverride ? { ...base, ...studioOverride } : base;
    },
  };
});

afterEach(() => {
  studioOverride = null;
});

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_SRC_DIR = path.resolve(THIS_DIR, '../src');

function buildColumnStudyWorkspace(options?: {
  representation?: PlotSpec['representation'];
  analysisKind?: 'two_sample_test' | 'one_way_anova' | 'roc';
}): SigCurveWorkspace {
  const ws = createEmptyWorkspace({ id: 'ws-issue8', name: 'Issue 8 Regression Study' });
  const table: ColumnTable = {
    id: 'tbl-col',
    name: 'Cell Viability Panel',
    kind: 'column',
    yTitle: 'OD_{600}',
    yUnits: 'AU',
    columns: [
      { id: 'c-veh', name: 'Vehicle', values: [1.02, 1.08, 0.96, 1.05] },
      { id: 'c-low', name: 'Low Dose', values: [1.54, 1.62, 1.49, 1.58] },
      { id: 'c-high', name: 'High Dose', values: [2.35, 2.48, 2.29, 2.41] },
    ],
    exclusions: [],
  };

  const kind = options?.analysisKind ?? 'two_sample_test';
  const analysis: AnalysisNode =
    kind === 'one_way_anova'
      ? {
          id: 'an-main',
          name: 'Viability 1-Way ANOVA',
          sourceId: table.id,
          enabled: true,
          spec: {
            kind: 'one_way_anova',
            method: 'ordinary',
            postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
            alpha: 0.05,
          },
        }
      : kind === 'roc'
        ? {
            id: 'an-main',
            name: 'Viability ROC',
            sourceId: table.id,
            enabled: true,
            spec: {
              kind: 'roc',
              seMethod: 'delong',
              direction: 'auto',
              controlColumnId: 'c-veh',
              caseColumnId: 'c-high',
              alpha: 0.05,
            },
          }
        : {
            id: 'an-main',
            name: 'Vehicle vs High Dose Welch t-test',
            sourceId: table.id,
            enabled: true,
            spec: {
              kind: 'two_sample_test',
              method: 'welch_t',
              groupAId: 'c-veh',
              groupBId: 'c-high',
              alpha: 0.05,
              tail: 'two_sided',
            },
          };

  const plot: PlotSpec = {
    ...createDefaultPlotSpec({
      id: 'plot-main',
      name: 'Viability Bar Plot',
      sourceId: table.id,
      kind: 'column',
      analysisIds: [analysis.id],
    }),
    title: 'Growth OD_{600} at 10^{-6} M',
    representation: options?.representation ?? 'bar_points_sd',
    xAxis: { title: 'Concentration (10^{-6} M)', scale: 'linear' },
    yAxis: { title: 'Absorbance OD_{600} (AU)', scale: 'linear' },
  };

  const layout = {
    ...createDefaultLayoutSpec({
      id: 'lay-main',
      name: 'Figure 1 Multi-Panel',
    }),
    panels: [
      {
        id: 'panel-a',
        plotId: plot.id,
        label: 'A',
        xMm: 4,
        yMm: 4,
        widthMm: 80,
        heightMm: 60,
      },
    ],
  };

  ws.tables = [table];
  ws.analyses = [analysis];
  ws.plots = [plot];
  ws.layouts = [layout];
  return ws;
}

describe('Issue #8 — Item #1: Column Selection (Helpers & UI)', () => {
  it('listSelectableColumns extracts analyzable columns/groups/series across table archetypes', () => {
    const colTable: ColumnTable = {
      id: 't-col',
      name: 'Col',
      kind: 'column',
      columns: [
        { id: 'c1', name: 'Ctrl', values: [1, 2] },
        { id: 'c2', name: 'Drug A', values: [3, 4] },
        { id: 'c3', name: 'Drug B', values: [5, 6] },
      ],
      exclusions: [],
    };
    expect(listSelectableColumns(colTable)).toEqual([
      { id: 'c1', name: 'Ctrl' },
      { id: 'c2', name: 'Drug A' },
      { id: 'c3', name: 'Drug B' },
    ]);

    const mvTable: MultipleVariablesTable = {
      id: 't-mv',
      name: 'MV',
      kind: 'multiple_variables',
      columns: [
        { id: 'id', name: 'SampleID', kind: 'id', values: ['S1', 'S2'] },
        { id: 'grp', name: 'Cohort', kind: 'categorical', values: ['A', 'B'] },
        { id: 'm1', name: 'IL6', kind: 'numeric', values: [12, 34] },
        { id: 'm2', name: 'TNFa', kind: 'numeric', values: [5, 19] },
      ],
      exclusions: [],
    };
    expect(listSelectableColumns(mvTable)).toEqual([
      { id: 'm1', name: 'IL6' },
      { id: 'm2', name: 'TNFa' },
    ]);

    const grpTable: GroupedTable = {
      id: 't-grp',
      name: 'Grp',
      kind: 'grouped',
      rowLabels: ['0h', '24h'],
      subcolumnFormat: 'replicates',
      subcolumnCount: 2,
      groups: [
        { id: 'g1', name: 'WT', subcolumns: [[1, 2], [2, 3]] },
        { id: 'g2', name: 'KO', subcolumns: [[4, 5], [5, 6]] },
      ],
      exclusions: [],
    };
    expect(listSelectableColumns(grpTable)).toEqual([
      { id: 'g1', name: 'WT' },
      { id: 'g2', name: 'KO' },
    ]);

    const nestedTable: NestedTable = {
      id: 't-nest',
      name: 'Nested',
      kind: 'nested',
      groups: [
        { id: 'n1', name: 'Veh', replicates: [{ id: 'r1', name: 'D1', values: [1, 2] }] },
        { id: 'n2', name: 'Tx', replicates: [{ id: 'r2', name: 'D2', values: [3, 4] }] },
      ],
      exclusions: [],
    };
    expect(listSelectableColumns(nestedTable)).toEqual([
      { id: 'n1', name: 'Veh' },
      { id: 'n2', name: 'Tx' },
    ]);

    const xyTable: XYTable = {
      id: 't-xy',
      name: 'XY',
      kind: 'xy',
      xTitle: 'Log Dose',
      xFormat: 'numbers',
      xValues: [-9, -8, -7],
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: [
        { id: 's1', name: 'Cpd 1', subcolumns: [[10, 50, 90]] },
        { id: 's2', name: 'Cpd 2', subcolumns: [[15, 55, 85]] },
      ],
      exclusions: [],
    };
    expect(listSelectableColumns(xyTable, 'two_sample_test')).toEqual([
      { id: 's1', name: 'Cpd 1' },
      { id: 's2', name: 'Cpd 2' },
    ]);
    expect(listSelectableColumns(xyTable, 'correlation')).toEqual([
      { id: '__x__', name: 'Log Dose' },
      { id: 's1', name: 'Cpd 1' },
      { id: 's2', name: 'Cpd 2' },
    ]);
    expect(listSelectableColumns(xyTable, 'pca')).toEqual([
      { id: '__x__', name: 'Log Dose' },
      { id: 's1', name: 'Cpd 1' },
      { id: 's2', name: 'Cpd 2' },
    ]);
    expect(listSelectableColumns(undefined)).toEqual([]);
  });

  it('resolveColumnPair, pickColumnPair auto-swap, minColumnsForSpec, and normalizeColumnIds behave deterministically', () => {
    const cols = [
      { id: 'c1', name: 'Vehicle' },
      { id: 'c2', name: 'Low' },
      { id: 'c3', name: 'High' },
    ];

    expect(resolveColumnPair(cols)).toEqual({ a: 'c1', b: 'c2' });
    expect(resolveColumnPair(cols, undefined, 'c1')).toEqual({ a: 'c2', b: 'c1' });
    expect(resolveColumnPair(cols, 'c3', undefined)).toEqual({ a: 'c3', b: 'c1' });
    expect(resolveColumnPair(cols, 'c1', 'c3')).toEqual({ a: 'c1', b: 'c3' });

    // Non-colliding picks keep partner intact
    expect(pickColumnPair({ a: 'c1', b: 'c2' }, 'a', 'c3')).toEqual({ a: 'c3', b: 'c2' });
    expect(pickColumnPair({ a: 'c1', b: 'c2' }, 'b', 'c3')).toEqual({ a: 'c1', b: 'c3' });

    // Colliding picks auto-swap A and B cleanly
    expect(pickColumnPair({ a: 'c1', b: 'c3' }, 'a', 'c3')).toEqual({ a: 'c3', b: 'c1' });
    expect(pickColumnPair({ a: 'c1', b: 'c3' }, 'b', 'c1')).toEqual({ a: 'c3', b: 'c1' });

    expect(minColumnsForSpec('one_way_anova')).toBe(2);
    expect(minColumnsForSpec('correlation')).toBe(2);
    expect(minColumnsForSpec('pca')).toBe(2);
    expect(minColumnsForSpec('descriptive')).toBe(1);
    expect(minColumnsForSpec('two_sample_test')).toBeNull();

    expect(normalizeColumnIds(cols, new Set(['c1', 'c2', 'c3']))).toBeUndefined();
    expect(normalizeColumnIds(cols, new Set(['c3', 'c1']))).toEqual(['c1', 'c3']);
  });

  it('renders column selectors in AnalyzeDialog, AnalysisView (Group A/B + ROC + Columns), and AnalysisInspector', () => {
    const twoSampleWs = buildColumnStudyWorkspace({ analysisKind: 'two_sample_test' });
    const rocWs = buildColumnStudyWorkspace({ analysisKind: 'roc' });
    const anovaWs = buildColumnStudyWorkspace({ analysisKind: 'one_way_anova' });

    // AnalyzeDialog renders column picker & chips for multi-column column table
    const dialogHtml = renderToStaticMarkup(
      <ToastProvider>
        <StudioProvider initialWorkspace={twoSampleWs}>
          <AnalyzeDialog close={() => {}} />
        </StudioProvider>
      </ToastProvider>,
    );
    expect(dialogHtml).toContain('data-testid="analyze-column-picker"');
    expect(dialogHtml).toContain('data-testid="analyze-column-chip-c-veh"');
    expect(dialogHtml).toContain('data-testid="analyze-column-chip-c-low"');
    expect(dialogHtml).toContain('data-testid="analyze-column-chip-c-high"');

    // AnalysisView renders exactly one Group A / Group B picker for two_sample_test
    const twoSampleHtml = renderToStaticMarkup(
      <ToastProvider>
        <StudioProvider initialWorkspace={twoSampleWs}>
          <AnalysisView analysis={twoSampleWs.analyses[0]!} />
        </StudioProvider>
      </ToastProvider>,
    );
    for (const marker of [
      'data-testid="two-sample-group-a"',
      'data-testid="two-sample-group-b"',
      'aria-label="Swap comparison groups"',
    ]) {
      expect(twoSampleHtml.split(marker), marker).toHaveLength(2);
    }
    expect(twoSampleHtml).not.toContain('analysis-group-a-select');
    expect(twoSampleHtml).not.toContain('analysis-group-b-select');

    // AnalysisView renders Control vs Case dropdowns for ROC
    const rocHtml = renderToStaticMarkup(
      <ToastProvider>
        <StudioProvider initialWorkspace={rocWs}>
          <AnalysisView analysis={rocWs.analyses[0]!} />
        </StudioProvider>
      </ToastProvider>,
    );
    expect(rocHtml).toContain('data-testid="analysis-roc-control-select"');
    expect(rocHtml).toContain('data-testid="analysis-roc-case-select"');

    // AnalysisView renders Columns toggle for 1-way ANOVA
    const anovaHtml = renderToStaticMarkup(
      <ToastProvider>
        <StudioProvider initialWorkspace={anovaWs}>
          <AnalysisView analysis={anovaWs.analyses[0]!} />
        </StudioProvider>
      </ToastProvider>,
    );
    expect(anovaHtml).toContain('data-testid="analysis-columns-toggle"');

    // AnalysisInspector renders Group A & Group B selectors when viewing two_sample_test
    studioOverride = {
      section: 'analyses',
      activeId: twoSampleWs.analyses[0]!.id,
      activeAnalysis: twoSampleWs.analyses[0]!,
    };
    const inspectorTwoSampleHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={twoSampleWs}>
        <Inspector />
      </StudioProvider>,
    );
    expect(inspectorTwoSampleHtml).toContain('data-testid="inspector-group-a"');
    expect(inspectorTwoSampleHtml).toContain('data-testid="inspector-group-b"');

    // AnalysisInspector renders column checkboxes for 1-way ANOVA
    studioOverride = {
      section: 'analyses',
      activeId: anovaWs.analyses[0]!.id,
      activeAnalysis: anovaWs.analyses[0]!,
    };
    const inspectorAnovaHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={anovaWs}>
        <Inspector />
      </StudioProvider>,
    );
    expect(inspectorAnovaHtml).toContain('data-testid="inspector-column-picker"');
    expect(inspectorAnovaHtml).toContain('data-testid="inspector-col-check-c-veh"');
    expect(inspectorAnovaHtml).toContain('data-testid="inspector-col-check-c-high"');
  });
});

describe('Issue #8 — reconciliation with PRs #10 and #12', () => {
  const renderInspector = (ws: SigCurveWorkspace) =>
    renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <Inspector />
      </StudioProvider>,
    );

  it('AnalysisInspector shows a deleted group as missing instead of replacing it', () => {
    const ws = buildColumnStudyWorkspace();
    const analysis = ws.analyses[0]!;
    if (analysis.spec.kind !== 'two_sample_test') throw new Error('Expected a two-sample test');
    analysis.spec.groupBId = 'c-gone';
    studioOverride = { section: 'analyses', activeId: analysis.id, activeAnalysis: analysis };
    const groupB = renderInspector(ws).match(/data-testid="inspector-group-b".*?<\/select>/)![0];
    expect(groupB).toMatch(/<option value="c-gone" [^>]*selected=""[^>]*>Missing column \(c-gone\)</);
  });

  it('keeps the same pair in two post-hoc slices separate', () => {
    const ws = createEmptyWorkspace({ id: 'ws-slices', name: 'Slices' });
    const table: GroupedTable = {
      id: 'tbl-grp',
      name: 'Grouped',
      kind: 'grouped',
      rowLabels: ['0h', '24h'],
      subcolumnFormat: 'replicates',
      subcolumnCount: 3,
      groups: [
        { id: 'wt', name: 'WT', subcolumns: [[1, 2], [1.2, 2.3], [0.9, 2.1]] },
        { id: 'ko', name: 'KO', subcolumns: [[1.1, 6], [1.3, 6.2], [1.4, 5.8]] },
      ],
      exclusions: [],
    };
    ws.tables = [table];
    ws.analyses = [
      {
        id: 'an-2way',
        name: 'Two-way',
        sourceId: table.id,
        enabled: true,
        spec: {
          kind: 'two_way_anova',
          method: 'ordinary_type3',
          postHoc: { method: 'tukey', family: 'within_rows', alpha: 0.05 },
          alpha: 0.05,
        },
      },
    ];
    const result = evaluateWorkspace(ws).snapshot.results['an-2way']!;
    if (result.kind !== 'two_way_anova') throw new Error('Expected a two-way result');
    const [first, second] = result.postHoc!.comparisons;
    expect(first!.sliceLabel).not.toBe(second!.sliceLabel);
    const shownP = (p: number) => String(Number(p.toPrecision(3)));
    expect(shownP(first!.adjustedPValue)).not.toBe(shownP(second!.adjustedPValue));

    const saved = (cmp: typeof first, extra: Partial<PlotSpec['brackets'][number]>) => ({
      id: `br-${cmp!.sliceLabel}`,
      groupAId: cmp!.groupAId,
      groupBId: cmp!.groupBId,
      pValue: 0.777,
      labelMode: 'exact_p' as const,
      visible: true,
      ...extra,
    });
    ws.plots = [
      {
        ...createDefaultPlotSpec({ id: 'plot-grp', name: 'Grouped', kind: 'grouped', sourceId: table.id }),
        analysisIds: ['an-2way'],
        brackets: [
          // Linked by pair and slice, with the groups in the other order.
          saved(first, {
            sourceAnalysisId: 'an-2way',
            sliceLabel: first!.sliceLabel,
            groupAId: first!.groupBId,
            groupBId: first!.groupAId,
          }),
          // Dragged: linked by comparison ID only.
          saved(second, { comparisonId: second!.id, groupAId: '', groupBId: '' }),
        ],
      },
    ];
    studioOverride = { inspectorOpenMap: { 'plot:brackets': true } };
    const html = renderInspector(ws);
    [first, second].forEach((cmp, i) => {
      const input = html.match(new RegExp(`<input[^>]*aria-label="Bracket ${i + 1} p-value"[^>]*>`))![0];
      expect(input).toContain('readOnly=""');
      expect(input).toContain(`value="${shownP(cmp!.adjustedPValue)}"`);
    });

    // One slice has a saved bracket, so the next one offered is the other slice of the same pair.
    const next = pickComparisonForNewBracket([result], [ws.plots[0]!.brackets[0]!], new Set());
    expect(next?.comparisonId).toBe(second!.id);
  });

  it('does not show a t-test p-value on a bracket saved from a post-hoc test of the same pair', () => {
    const ws = buildColumnStudyWorkspace();
    ws.plots[0]!.brackets = [
      {
        id: 'br-old',
        comparisonId: 'c-veh__vs__c-high',
        groupAId: 'c-veh',
        groupBId: 'c-high',
        pValue: 0.777,
        labelMode: 'exact_p',
        visible: true,
      },
    ];
    studioOverride = { inspectorOpenMap: { 'plot:brackets': true } };
    const input = renderInspector(ws).match(/<input[^>]*aria-label="Bracket 1 p-value"[^>]*>/)![0];
    expect(input).toContain('value="0.777"');
    expect(input).not.toContain('readOnly');
  });

  it('restores the PowerPoint figure once, then drops the mark so later saves do not keep it', () => {
    const ws = buildColumnStudyWorkspace();
    ws.metadata = { ...ws.metadata, powerPointFigure: 'layout:lay-main' };
    const opened = openWorkspaceSelection(ws);
    expect(opened.selection).toEqual({ section: 'layouts', id: 'lay-main' });
    expect(opened.workspace.metadata).not.toHaveProperty('powerPointFigure');
    expect(ws.metadata.powerPointFigure).toBe('layout:lay-main');

    const reopened = openWorkspaceSelection(opened.workspace);
    expect(reopened.selection).toEqual({ section: 'graphs', id: 'plot-main' });
    expect(reopened.workspace).toBe(opened.workspace);
  });
});

describe('Issue #8 — Item #2: Subscript/Superscript RichText UI & SVG Round-Trip', () => {
  it('renders RichTextInput toolbars (x₂, x², µ, ±, °, α, β) on plot title and X/Y axis titles', () => {
    const ws = buildColumnStudyWorkspace();

    // Default Style tab shows plot-title RichTextInput toolbar
    const styleHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <Inspector />
      </StudioProvider>,
    );
    expect(styleHtml).toContain('data-testid="plot-title-toolbar"');
    expect(styleHtml).toContain('data-testid="plot-title-sub-btn"');
    expect(styleHtml).toContain('data-testid="plot-title-sup-btn"');
    expect(styleHtml).toContain('>x₂<');
    expect(styleHtml).toContain('>x²<');
    for (const sym of ['µ', '±', '°', 'α', 'β']) {
      expect(styleHtml).toContain(`data-testid="plot-title-sym-${sym}"`);
    }

    // Focusing axis_x switches PlotInspector to Axes & Fit tab with X and Y axis RichText toolbars
    studioOverride = {
      selectedElement: { kind: 'axis_x' },
      focusedInspectorSection: 'x_axis',
      inspectorOpenMap: {
        'plot:x_axis': true,
        'plot:y_axis': true,
        'plot:curve': true,
      },
    };
    const axesHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <Inspector />
      </StudioProvider>,
    );
    for (const prefix of ['x-axis-title', 'y-axis-title']) {
      expect(axesHtml).toContain(`data-testid="${prefix}-toolbar"`);
      expect(axesHtml).toContain(`data-testid="${prefix}-sub-btn"`);
      expect(axesHtml).toContain(`data-testid="${prefix}-sup-btn"`);
      for (const sym of ['µ', '±', '°', 'α', 'β']) {
        expect(axesHtml).toContain(`data-testid="${prefix}-sym-${sym}"`);
      }
    }
  });

  it('round-trips OD_{600} and 10^{-6} from a PlotSpec into positioned <tspan> SVG elements', () => {
    const ws = buildColumnStudyWorkspace();
    const evaluated = evaluateWorkspace(ws);
    const plot = ws.plots[0]!;
    const table = evaluated.resolvedTables[plot.sourceId] ?? ws.tables[0]!;
    const linked = plot.analysisIds
      .map((id) => evaluated.snapshot.results[id])
      .filter((r): r is NonNullable<typeof r> => Boolean(r));

    const scene = buildPlotScene(plot, table, linked);
    const svg = renderSceneToSvg(scene, { xmlDeclaration: false });

    // Subscript 600 and superscript -6 rendered as <tspan> with baseline shift dy and reduced font-size
    // across plot-title, axis-y-title, and axis-x-title (ignoring <title> metadata tag)
    const yTitleMatch = svg.match(/<text[^>]*id="axis-y-title"[^>]*>[\s\S]*?<\/text>/);
    const xTitleMatch = svg.match(/<text[^>]*id="axis-x-title"[^>]*>[\s\S]*?<\/text>/);
    const plotTitleMatch = svg.match(/<text[^>]*id="plot-title"[^>]*>[\s\S]*?<\/text>/);
    expect(yTitleMatch?.[0]).toMatch(/<tspan[^>]*dy="[0-9.]+"[^>]*font-size="[0-9.]+"[^>]*>600<\/tspan>/);
    expect(xTitleMatch?.[0]).toMatch(/<tspan[^>]*dy="-[0-9.]+"[^>]*font-size="[0-9.]+"[^>]*>-6<\/tspan>/);
    expect(plotTitleMatch?.[0]).toMatch(/<tspan[^>]*dy="[0-9.]+"[^>]*font-size="[0-9.]+"[^>]*>600<\/tspan>/);
    expect(plotTitleMatch?.[0]).toMatch(/<tspan[^>]*dy="-[0-9.]+"[^>]*font-size="[0-9.]+"[^>]*>-6<\/tspan>/);

    const visibleSvg = svg.replace(/<title>[\s\S]*?<\/title>/g, '');
    expect(visibleSvg).not.toContain('OD_{600}');
    expect(visibleSvg).not.toContain('10^{-6}');
  });
});

describe('Issue #8 — Item #3: Axis-in-Front Layer Ordering on Bar Plots', () => {
  it.each(['bar_only', 'bar_points_sd'] as const)(
    'places layer-axes strictly after layer-bars in %s SVG output',
    (representation) => {
      const ws = buildColumnStudyWorkspace({ representation });
      const evaluated = evaluateWorkspace(ws);
      const plot = ws.plots[0]!;
      const table = evaluated.resolvedTables[plot.sourceId] ?? ws.tables[0]!;
      const scene = buildPlotScene(plot, table, []);
      const svg = renderSceneToSvg(scene, { xmlDeclaration: false });

      const barsIdx = svg.indexOf('id="layer-bars"');
      const axesIdx = svg.indexOf('id="layer-axes"');
      expect(barsIdx).toBeGreaterThan(-1);
      expect(axesIdx).toBeGreaterThan(barsIdx);

      // Every bar rect must appear inside layer-bars, strictly before layer-axes
      const firstBarIdx = svg.indexOf('data-role="bar"');
      const lastBarIdx = svg.lastIndexOf('data-role="bar"');
      expect(firstBarIdx).toBeGreaterThan(barsIdx);
      expect(lastBarIdx).toBeLessThan(axesIdx);
    },
  );
});

describe('Issue #8 — Item #4: Bulk Row/Column Selection Affordances in DataGrid', () => {
  it('renders corner select-all, group headers, subcolumn headers, and row headers with bulk-select affordances', () => {
    const ws = buildColumnStudyWorkspace();
    const table = ws.tables[0]!;

    const html = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <DataGrid table={table} />
      </StudioProvider>,
    );

    expect(html).toContain('data-testid="grid-select-all-header"');
    expect(html).toContain('aria-label="Select all cells"');

    // Group & subcolumn headers for each column
    for (const colId of ['c-veh', 'c-low', 'c-high']) {
      expect(html).toContain(`data-testid="grid-group-header-${colId}"`);
      expect(html).toContain(`data-testid="grid-sub-header-col-${colId}-0"`);
    }

    // Row index headers for every data row
    for (let r = 0; r < 4; r++) {
      expect(html).toContain(`data-testid="grid-row-header-${r}"`);
    }
    expect(html).toContain('Click to select row');
    expect(html).toContain('Click to select column');
  });
});

describe('Issue #8 — Item #5: 1200 DPI Export (UI Surfaces & downloadSceneExport)', () => {
  it('exposes png1200 and tiff1200 across Inspector, PlotCanvas, TopToolbar, and FigureComposer', () => {
    const ws = buildColumnStudyWorkspace();

    // 1. LayoutInspector SSR directly renders export-png1200 and export-tiff1200
    studioOverride = {
      section: 'layouts',
      activeId: ws.layouts[0]!.id,
      activeLayout: ws.layouts[0]!,
    };
    const layoutInspectorHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <Inspector />
      </StudioProvider>,
    );
    expect(layoutInspectorHtml).toContain('data-testid="export-png1200"');
    expect(layoutInspectorHtml).toContain('data-testid="export-tiff1200"');
    studioOverride = null;

    // 2. PlotCanvas, TopToolbar, FigureComposer, and PlotInspector render cleanly with export triggers
    const surfacesHtml = renderToStaticMarkup(
      <ToastProvider>
        <StudioProvider initialWorkspace={ws}>
          <TopToolbar />
          <PlotCanvas plot={ws.plots[0]!} />
          <FigureComposer layout={ws.layouts[0]!} />
          <Inspector />
        </StudioProvider>
      </ToastProvider>,
    );
    expect(surfacesHtml).toContain('data-testid="toolbar-export-btn"');
    expect(surfacesHtml).toContain('600 / 1200 DPI');
    expect(surfacesHtml).toContain('data-testid="canvas-export-trigger"');
    expect(surfacesHtml).toContain('data-testid="composer-export-trigger"');
    expect(surfacesHtml).toContain('data-testid="inspector-tab-export"');

    // 3. Verify all 4 UI surfaces wire explicit png1200 and tiff1200 menu actions
    const surfaceContracts: ReadonlyArray<{ file: string; markers: readonly string[] }> = [
      { file: 'components/Inspector.tsx', markers: ['export-png1200', 'export-tiff1200', "'png1200'", "'tiff1200'"] },
      { file: 'components/PlotCanvas.tsx', markers: ['canvas-export-png1200', 'canvas-export-tiff1200', "'png1200'", "'tiff1200'"] },
      { file: 'components/TopToolbar.tsx', markers: ['export-menu-png1200', 'export-menu-tiff1200', "'png1200'", "'tiff1200'"] },
      { file: 'components/FigureComposer.tsx', markers: ['composer-export-png1200', 'composer-export-tiff1200', "'png1200'", "'tiff1200'"] },
    ];
    for (const { file, markers } of surfaceContracts) {
      const src = fs.readFileSync(path.join(WEB_SRC_DIR, file), 'utf8');
      for (const marker of markers) {
        expect(src, `${file} should expose ${marker}`).toContain(marker);
      }
    }
  });

  it('downloadSceneExport accepts png1200 and tiff1200 and emits valid 1200 DPI PNG/TIFF downloads', async () => {
    const ws = buildColumnStudyWorkspace();
    const tinyPlot: PlotSpec = {
      ...ws.plots[0]!,
      widthMm: 10,
      heightMm: 8,
    };
    const scene = buildPlotScene(tinyPlot, ws.tables[0]!, []);

    const captured: Array<{ filename: string; mimeType: string; bytes: Uint8Array }> = [];
    const blobs = new Map<string, Blob>();
    let seq = 0;

    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevDocument = (globalThis as { document?: unknown }).document;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;

    URL.createObjectURL = ((blob: Blob) => {
      const id = `blob:issue8-${++seq}`;
      blobs.set(id, blob);
      return id;
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;

    const fakeAnchor = {
      href: '',
      download: '',
      click: vi.fn(),
    };
    (globalThis as unknown as { window: unknown }).window = {
      setTimeout: () => 0,
    };
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => ({ ...fakeAnchor, click: vi.fn() }),
      body: {
        appendChild: (node: { href: string; download: string }) => {
          const blob = blobs.get(node.href);
          if (blob) {
            void blob.arrayBuffer().then((buf) => {
              captured.push({
                filename: node.download,
                mimeType: blob.type,
                bytes: new Uint8Array(buf),
              });
            });
          }
        },
        removeChild: () => {},
      },
    };

    try {
      downloadSceneExport(scene, 'Viability Figure', 'png1200');
      downloadSceneExport(scene, 'Viability Figure', 'tiff1200');
      await new Promise((r) => setTimeout(r, 20));
    } finally {
      (globalThis as unknown as { window?: unknown }).window = prevWindow;
      (globalThis as unknown as { document?: unknown }).document = prevDocument;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }

    expect(captured).toHaveLength(2);
    const pngDl = captured.find((c) => c.mimeType === 'image/png');
    const tiffDl = captured.find((c) => c.mimeType === 'image/tiff');
    expect(pngDl).toBeDefined();
    expect(tiffDl).toBeDefined();
    expect(pngDl!.filename).toBe('viability-figure.png');
    expect(tiffDl!.filename).toBe('viability-figure.tiff');

    // PNG magic bytes: 89 50 4E 47
    expect(Array.from(pngDl!.bytes.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    // 10mm at 1200 DPI -> ~472 px wide (IHDR width at offset 16..19 big-endian)
    const pngWidthPx =
      (pngDl!.bytes[16]! << 24) |
      (pngDl!.bytes[17]! << 16) |
      (pngDl!.bytes[18]! << 8) |
      pngDl!.bytes[19]!;
    expect(pngWidthPx).toBeGreaterThanOrEqual(450);

    // Little-endian TIFF magic bytes: 49 49 2A 00 ("II*\0")
    expect(Array.from(tiffDl!.bytes.subarray(0, 4))).toEqual([0x49, 0x49, 0x2a, 0x00]);
  });
});

describe('Issue #8 — Item #6: Graph Customizability Controls in Inspector', () => {
  it('exposes Font Family, Bar Fill Pattern, Series Color, Point Symbol, and manual + Add Significance Bar', () => {
    const ws = buildColumnStudyWorkspace({ representation: 'bar_points_sd' });

    studioOverride = {
      inspectorOpenMap: {
        'plot:representation': true,
        'plot:error_bars': true,
        'plot:palette': true,
        'plot:brackets': true,
        'plot:legend': false,
        'plot:annotations': false,
        'plot:title': false,
        'plot:export': true,
      },
    };

    const html = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <Inspector />
      </StudioProvider>,
    );

    expect(html).toContain('data-testid="inspector-font-family"');
    expect(html).toContain('Times New Roman');
    expect(html).toContain('IBM Plex Sans');

    expect(html).toContain('data-testid="series-color-0"');
    expect(html).toContain('data-testid="series-symbol-0"');
    expect(html).toContain('data-testid="series-pattern-0"');
    expect(html).toContain('Crosshatch');
    expect(html).toContain('Diagonal ///');

    expect(html).toContain('data-testid="inspector-add-bracket-btn"');
    expect(html).toContain('+ Add Significance Bar');
  });
});
