import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildPlotScene, createDefaultPlotSpec, createEmptyWorkspace, evaluateWorkspace } from '@sigcurve/stat-core';
import { ejectToPythonScript, ejectToRScript, exportReproducibleCodeBundle, exportSceneToSvg } from '../src/index.js';

function workspace() {
  const w = createEmptyWorkspace({ id: 'w', name: 'Two tables' });
  for (const id of ['first', 'second']) {
    w.tables.push({
      id, name: id, kind: 'column', exclusions: [],
      columns: [
        { id: 'a', name: id + ' A', values: [2, 4, 7, 10] },
        { id: 'b', name: id + ' B', values: [3, 5, 9, 14] },
      ],
    });
    w.plots.push(createDefaultPlotSpec({
      id: 'p-' + id, kind: 'column', name: 'Plot ' + id, sourceId: id,
      analysisIds: id === 'first' ? ['paired'] : [],
    }));
  }
  w.analyses.push({
    id: 'paired', sourceId: 'first', name: 'First comparison', enabled: true,
    spec: { kind: 'two_sample_test', method: 'paired_t' },
  });
  return w;
}

function expectPlotOnly(r: string, py: string) {
  for (const script of [r, py]) {
    expect(script).toContain('second A');
    expect(script).not.toContain('First comparison');
    expect(script).toContain('No analysis exported');
    const code = script.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
    expect(code).not.toMatch(/\b(?:t\.test|aov|ttest_ind|ttest_rel|f_oneway)\(/);
  }
  expect(r).toContain('ggsave(');
  expect(py).toContain('fig.savefig(');
}

describe('script analysis sources', () => {
  it.each([
    { plotId: 'p-second' },
    { tableId: 'second' },
    { plotId: 'p-second', analysisId: 'paired' },
  ])('keeps the plot without borrowing a test for %j', (options) => {
    const w = workspace();
    expectPlotOnly(ejectToRScript(w, options), ejectToPythonScript(w, options));
  });

  it('ignores foreign plot links, including in the reproduction bundle', () => {
    const w = workspace();
    w.plots[1]!.analysisIds.push('paired');
    const files = unzipSync(exportReproducibleCodeBundle(w, { plotId: 'p-second' }).bytes);
    expectPlotOnly(strFromU8(files['analysis.R']!), strFromU8(files['analysis.py']!));
  });

  it('does not invent a default test on a table with no analysis', () => {
    const w = workspace();
    w.analyses = [];
    const opts = { plotId: 'p-second' };
    expectPlotOnly(ejectToRScript(w, opts), ejectToPythonScript(w, opts));
  });

  it.each(['brown_forsythe', 'friedman'] as const)('does not replace %s with ordinary ANOVA', (method) => {
    const w = workspace();
    w.analyses[0]!.spec = { kind: 'one_way_anova', method };
    const r = ejectToRScript(w), py = ejectToPythonScript(w);
    expect(r).toContain('not supported by the R exporter');
    expect(py).toContain('not supported by the Python exporter');
    expect(r).not.toContain('fit_aov <- aov(');
    expect(py).not.toContain('stats.f_oneway(');
    expect(r).toContain('ggsave(');
    expect(py).toContain('fig.savefig(');
  });

  it('selects the right figure and rows for an explicit table in a bundle', () => {
    const w = workspace();
    const files = unzipSync(exportReproducibleCodeBundle(w, { tableId: 'second' }).bytes);
    expectPlotOnly(strFromU8(files['analysis.R']!), strFromU8(files['analysis.py']!));
    expect(strFromU8(files['data.csv']!)).toContain('second A');
    expect(strFromU8(files['figure.svg']!)).toContain('second A');
    expect(strFromU8(files['methods.txt']!)).not.toContain('First comparison');
    expect(strFromU8(files['workspace.sigcurve.json']!)).toContain('First comparison');
    expect(strFromU8(files['README_REPRODUCE.md']!)).toContain('first table');
  });

  it('keeps selected methods distinct from the full project and respects supplied text', () => {
    const w = workspace();
    w.analyses.push({ ...w.analyses[0]!, id: 'second-test', name: 'Other test', sourceId: 'second' });
    const opts = { analysisId: 'second-test' };
    const files = unzipSync(exportReproducibleCodeBundle(w, opts).bytes);
    expect(strFromU8(files['data.csv']!)).toContain('second A');
    expect(strFromU8(files['figure.svg']!)).toContain('second A');
    for (const script of [ejectToRScript(w, opts), ejectToPythonScript(w, opts)]) {
      expect(script).toContain('second A');
      expect(script).not.toContain('first A');
      expect(script).toContain('Other test');
    }
    const methods = strFromU8(files['methods.txt']!);
    expect(methods).toContain('Other test');
    expect(methods).not.toContain('First comparison');
    const custom = unzipSync(exportReproducibleCodeBundle(w, { ...opts, methodsText: 'Reviewed.' }).bytes);
    expect(strFromU8(custom['methods.txt']!).trim()).toBe('Reviewed.');
  });

  it('omits a disabled test and never substitutes another test for a stale selection', () => {
    const w = workspace();
    w.analyses.push({ ...w.analyses[0]!, id: 'local', sourceId: 'second', enabled: false });
    const opts = { plotId: 'p-second' };
    expectPlotOnly(ejectToRScript(w, opts), ejectToPythonScript(w, opts));
    w.analyses[1]!.enabled = true;
    const stale = { ...opts, analysisId: 'missing' };
    for (const eject of [ejectToRScript, ejectToPythonScript]) {
      expect(() => eject(w, stale)).toThrow(/analysis/);
    }
  });

  it('uses current transformed rows when the plot is derived from another table', () => {
    const w = workspace();
    w.transforms.push({
      id: 'log', name: 'Logged readings', sourceId: 'second', enabled: true,
      steps: [{ id: 's', kind: 'log10', target: 'y' }],
    });
    w.plots[1]!.sourceId = 'log';
    const opts = { plotId: 'p-second' };
    const r = ejectToRScript(w, opts);
    const py = ejectToPythonScript(w, opts);
    expectPlotOnly(r, py);
    for (const script of [r, py]) {
      expect(script).toContain(String(Math.log10(2)));
      expect(script).toContain('# Transformed from: second');
    }
    const bundle = exportReproducibleCodeBundle(w, { tableId: 'log' });
    expect(strFromU8(unzipSync(bundle.bytes)['data.csv']!)).toContain(String(Math.log10(2)));
    const rawAndPlot = { tableId: 'second', plotId: 'p-second' };
    expect(ejectToRScript(w, rawAndPlot)).toBe(r);
    expect(ejectToPythonScript(w, rawAndPlot)).toBe(py);
  });

  it('keeps linked results on the raw plot without running the transformed test on raw rows', () => {
    const w = workspace();
    const table = w.tables[1]!;
    if (table.kind !== 'column') throw new Error('Expected columns');
    table.columns[0]!.values = [20, 41, 73, 100, 131];
    table.columns[1]!.values = [33, 52, 97, 148, 160];
    table.columns.push({ id: 'c', name: 'Third', values: [300, 410, 520, 777, 800] });
    w.transforms.push({
      id: 'log', name: 'Log scale', sourceId: table.id, enabled: true,
      steps: [{ id: 's', kind: 'log10', target: 'y' }],
    });
    w.analyses.push({
      id: 'test', name: 'On log scale', sourceId: 'log', enabled: true,
      spec: { kind: 'one_way_anova', method: 'ordinary', postHoc: { method: 'tukey' } },
    });
    const plot = w.plots[1]!;
    plot.analysisIds.push('test');
    const ev = evaluateWorkspace(w);
    const svg = exportSceneToSvg(buildPlotScene(plot, table, [ev.snapshot.results.test!]));
    expect(svg.match(/>p = /g)).toHaveLength(2);
    const files = unzipSync(exportReproducibleCodeBundle(w, { plotId: plot.id }).bytes);
    const bundleSvg = strFromU8(files['figure.svg']!);
    expect(bundleSvg).toContain('<metadata id="sigcurve-provenance">');
    expect(bundleSvg.replace(/\n  <metadata id="sigcurve-provenance">[\s\S]*?<\/metadata>\n/, '')).toBe(svg);
    expect(strFromU8(files['methods.txt']!)).toContain('On log scale');
    expectPlotOnly(strFromU8(files['analysis.R']!), strFromU8(files['analysis.py']!));
  });

  it('only skips an unresolved plot when selecting a default', () => {
    const w = workspace();
    w.plots[0]!.sourceId = 'gone';
    expectPlotOnly(ejectToRScript(w), ejectToPythonScript(w));
    expect(exportReproducibleCodeBundle(w).summary.tableName).toBe('second');
    expect(() => ejectToRScript(w, { plotId: 'p-first' })).toThrow(/table/);
    expect(() => ejectToPythonScript(w, { plotId: 'p-first' })).toThrow(/table/);
  });

  it('rejects a missing plot or table instead of exporting the first', () => {
    const w = workspace();
    for (const eject of [ejectToRScript, ejectToPythonScript]) {
      expect(() => eject(w, { plotId: 'gone' })).toThrow(/plot/);
      expect(() => eject(w, { tableId: 'gone' })).toThrow(/table/);
      expect(() => eject(w, { tableId: 'first', plotId: 'p-second' })).toThrow(/source/);
    }
  });

  it('honors a matching link and excludes unrelated methods from the header', () => {
    const w = workspace();
    w.analyses.push({
      id: 'local', name: 'Second comparison', sourceId: 'second', enabled: true,
      spec: { kind: 'two_sample_test', method: 'welch_t' },
    });
    w.plots[1]!.analysisIds.push('paired', 'local');
    const opts = { plotId: 'p-second' };
    const r = ejectToRScript(w, opts);
    const py = ejectToPythonScript(w, opts);
    expect(r).toContain('var.equal = FALSE');
    expect(py).toContain('equal_var=False');
    for (const script of [r, py]) {
      expect(script).toContain('Second comparison');
      expect(script).not.toContain('First comparison');
    }
  });
});
