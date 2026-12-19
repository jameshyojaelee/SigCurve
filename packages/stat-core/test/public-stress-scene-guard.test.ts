import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import {
  buildColumnPlotScene,
  buildSuperPlotScene,
  computeBeeswarmOffsetsMm,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  createSeededRng,
  evaluateGuardrails,
  evaluateWorkspace,
  getActiveExclusion,
  getEffectiveNumericValues,
  isCellExcluded,
  renderSceneToSvg,
  type ColumnTable,
  type OneWayAnovaResult,
  type SceneDocument,
  type SceneGroupNode,
  type SceneNode,
  type SceneTextNode,
} from '../src/index.js';
import { auditPublicationSvg } from '../../stat-data/src/export/svg.js';

function collectNodes(doc: SceneDocument, layerId?: string): SceneNode[] {
  const out: SceneNode[] = [];
  const walk = (n: SceneNode) => {
    out.push(n);
    if (n.kind === 'group') {
      for (const c of n.children) walk(c);
    }
  };
  for (const l of doc.layers) {
    if (layerId && l.id !== layerId) continue;
    for (const n of l.nodes) walk(n);
  }
  return out;
}

function getTexts(doc: SceneDocument, layerId?: string): SceneTextNode[] {
  return collectNodes(doc, layerId).filter((n): n is SceneTextNode => n.kind === 'text');
}

describe('Phase 2 Public-Stress Regression Suite: Scene, Schema & Guardrails', () => {
  // ---------------------------------------------------------------------------
  // INTEROP-08: Stacked significance brackets must never overflow y < 0
  // ---------------------------------------------------------------------------
  describe('INTEROP-08: Dynamic SVG top headroom for stacked significance brackets', () => {
    it('expands SVG top headroom on 7-group QuantStudio-like ANOVA so bracket labels never have y < 0', () => {
      const colTable: ColumnTable = {
        id: 'tbl-qs3-7grp',
        name: 'QuantStudio 3 Relative Quantification',
        kind: 'column',
        exclusions: [],
        yTitle: 'Relative Quantity (RQ)',
        columns: [
          { id: 'g1', name: 'Sample_A', values: [1.0, 1.05, 0.96, 1.02] },
          { id: 'g2', name: 'Sample_B', values: [2.4, 2.5, 2.3, 2.45] },
          { id: 'g3', name: 'Sample_C', values: [4.1, 4.3, 4.0, 4.2] },
          { id: 'g4', name: 'Sample_D', values: [5.9, 6.1, 5.8, 6.0] },
          { id: 'g5', name: 'Sample_E', values: [8.2, 8.4, 8.0, 8.3] },
          { id: 'g6', name: 'Sample_F', values: [10.1, 10.5, 9.8, 10.2] },
          { id: 'g7', name: 'Sample_G', values: [12.3, 12.6, 12.0, 12.4] },
        ],
      };

      const comparisons = [
        { id: 'c12', a: 'g1', b: 'g2', p: 0.0014 },
        { id: 'c13', a: 'g1', b: 'g3', p: 2.67e-19 },
        { id: 'c14', a: 'g1', b: 'g4', p: 1.12e-15 },
        { id: 'c15', a: 'g1', b: 'g5', p: 4.5e-18 },
        { id: 'c16', a: 'g1', b: 'g6', p: 9.1e-20 },
        { id: 'c17', a: 'g1', b: 'g7', p: 1.2e-22 },
        { id: 'c27', a: 'g2', b: 'g7', p: 3.4e-14 },
        { id: 'c37', a: 'g3', b: 'g7', p: 8.7e-11 },
      ];

      const anovaRes: OneWayAnovaResult = {
        kind: 'one_way_anova',
        method: 'ordinary',
        alpha: 0.05,
        fStatistic: 412.5,
        dfBetween: 6,
        dfWithin: 21,
        pValue: 1e-20,
        rSquared: 0.99,
        etaSquared: 0.99,
        omegaSquared: 0.99,
        groupSummaries: [],
        postHoc: {
          method: 'tukey',
          family: 'all_pairs',
          comparisons: comparisons.map((c) => ({
            id: c.id,
            groupAId: c.a,
            groupBId: c.b,
            groupAName: c.a,
            groupBName: c.b,
            meanDiff: 3,
            se: 0.2,
            ciLower: 2.2,
            ciUpper: 3.8,
            adjustedPValue: c.p,
            significant: true,
          })),
        },
      };

      for (const title of ['QuantStudio 3 RelQuant (7 Groups)', undefined]) {
        const scene = buildColumnPlotScene({
          table: colTable,
          spec: {
            ...createDefaultPlotSpec({
              id: 'p-qs3',
              name: 'QS3',
              kind: 'column',
              sourceId: colTable.id,
              widthMm: 89,
              heightMm: 66,
            }),
            ...(title ? { title } : {}),
          },
          analyses: [anovaRes],
        });

        const svg = renderSceneToSvg(scene);
        const audit = auditPublicationSvg(svg);
        expect(audit.viewBoxOverflowCount).toBe(0);
        expect(audit.clippedTextCount).toBe(0);
        expect(audit.valid).toBe(true);

        const bracketTexts = getTexts(scene, 'brackets');
        expect(bracketTexts.length).toBe(comparisons.length);
        for (const t of bracketTexts) {
          expect(t.y).toBeGreaterThan(0);
        }

        // Verify plot title stays above all bracket labels
        if (title) {
          const titleTexts = getTexts(scene, 'annotations').filter(
            (t) => t.dataAttr?.role === 'plot-title',
          );
          expect(titleTexts.length).toBeGreaterThan(0);
          const maxTitleY = Math.max(...titleTexts.map((t) => t.y));
          const minBracketLabelY = Math.min(...bracketTexts.map((t) => t.y));
          expect(minBracketLabelY).toBeGreaterThan(maxTitleY);
        }

        // Verify overlapping bracket tiers remain separated by >= 3.0 mm
        const bracketGroups = collectNodes(scene, 'brackets').filter(
          (n): n is SceneGroupNode =>
            n.kind === 'group' && n.dataAttr?.role === 'significance-bracket',
        );
        const ys = bracketGroups.map((g) => Number(g.dataAttr?.yMm)).sort((a, b) => a - b);
        for (let i = 1; i < ys.length; i++) {
          expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(3.0);
        }
      }
    });

    it('expands SVG top headroom on SuperPlot with heavily stacked significance brackets', () => {
      const scene = buildSuperPlotScene({
        title: 'SuperPlot Stacked Brackets',
        widthMm: 85,
        heightMm: 55,
        yLabel: 'Intensity (AU)',
        conditions: Array.from({ length: 5 }, (_, ci) => ({
          id: `cond-${ci}`,
          label: `Cond ${ci + 1}`,
          replicates: [
            { id: `r1-${ci}`, label: 'Donor 1', batchId: 'b1', values: [10 + ci * 3, 11 + ci * 3, 10.5 + ci * 3] },
            { id: `r2-${ci}`, label: 'Donor 2', batchId: 'b2', values: [12 + ci * 3, 12.5 + ci * 3, 11.8 + ci * 3] },
            { id: `r3-${ci}`, label: 'Donor 3', batchId: 'b3', values: [9.5 + ci * 3, 10.2 + ci * 3, 9.8 + ci * 3] },
          ],
        })),
        brackets: [
          { id: 's1', groupAIndex: 0, groupBIndex: 1, pValue: 0.008, labelStyle: 'exact_p' },
          { id: 's2', groupAIndex: 0, groupBIndex: 2, pValue: 0.0012, labelStyle: 'exact_p' },
          { id: 's3', groupAIndex: 0, groupBIndex: 3, pValue: 4.5e-5, labelStyle: 'exact_p' },
          { id: 's4', groupAIndex: 0, groupBIndex: 4, pValue: 1.2e-7, labelStyle: 'exact_p' },
          { id: 's5', groupAIndex: 1, groupBIndex: 4, pValue: 0.003, labelStyle: 'exact_p' },
          { id: 's6', groupAIndex: 2, groupBIndex: 4, pValue: 0.021, labelStyle: 'exact_p' },
        ],
      });

      const svg = renderSceneToSvg(scene);
      const audit = auditPublicationSvg(svg);
      expect(audit.viewBoxOverflowCount).toBe(0);
      expect(audit.valid).toBe(true);
      for (const t of getTexts(scene, 'brackets')) {
        expect(t.y).toBeGreaterThan(0);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // INTEROP-17: O(N log N) beeswarm sliding window + fast N > 2500 spread
  // ---------------------------------------------------------------------------
  describe('INTEROP-17: Fast O(N log N) beeswarm & N=53,940 column plot rendering', () => {
    it('handles normal and adversarial all-tied Y inputs in O(N log N) within bounds', () => {
      const rng = createSeededRng(42);
      const yNormal = Array.from({ length: 1500 }, () => 10 + rng() * 40);
      const t0 = performance.now();
      const offA = computeBeeswarmOffsetsMm(yNormal, 0.6, 5.0);
      const offB = computeBeeswarmOffsetsMm(yNormal, 0.6, 5.0);
      const msNormal = performance.now() - t0;

      expect(offA).toEqual(offB); // deterministic
      expect(msNormal).toBeLessThan(200);
      for (const x of offA) {
        expect(Number.isFinite(x)).toBe(true);
        expect(Math.abs(x)).toBeLessThanOrEqual(5.0001);
      }

      // Adversarial: 2,500 completely identical Y values
      const yTied = new Array<number>(2500).fill(25.0);
      const t1 = performance.now();
      const offTied = computeBeeswarmOffsetsMm(yTied, 0.6, 5.0);
      const msTied = performance.now() - t1;
      expect(msTied).toBeLessThan(150);
      for (const x of offTied) {
        expect(Number.isFinite(x)).toBe(true);
        expect(Math.abs(x)).toBeLessThanOrEqual(5.0001);
      }
    });

    it('renders N=53,940 5-group column/box/violin plots in < 500ms each', () => {
      const rng = createSeededRng(2026);
      const sizes = [1610, 4906, 12082, 13791, 21551]; // exact ggplot2::diamonds cut counts (sum = 53,940)
      const names = ['Fair', 'Good', 'Very Good', 'Premium', 'Ideal'];
      const table: ColumnTable = {
        id: 'tbl-53940',
        name: 'Large Diamonds Scale',
        kind: 'column',
        exclusions: [],
        yTitle: 'Price (USD)',
        columns: sizes.map((n, gi) => ({
          id: `c-${gi}`,
          name: names[gi]!,
          values: Array.from({ length: n }, () => 350 + Math.pow(rng(), 2) * 18000),
        })),
      };

      for (const rep of ['points_mean_sd', 'box_points', 'violin_points'] as const) {
        const spec = createDefaultPlotSpec({
          id: `p-${rep}`,
          name: rep,
          kind: 'column',
          sourceId: table.id,
          representation: rep,
        });
        const t0 = performance.now();
        const scene = buildColumnPlotScene({ table, spec });
        const buildMs = performance.now() - t0;

        expect(buildMs).toBeLessThan(500);
        const pointNodes = collectNodes(scene, 'data-points').filter(
          (n) => n.kind === 'circle' || n.kind === 'rect' || n.kind === 'polygon',
        );
        expect(pointNodes.length).toBeGreaterThanOrEqual(53940);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // INTEROP-21: WeakMap O(1) exclusion index cache + invalidation
  // ---------------------------------------------------------------------------
  describe('INTEROP-21: O(1) WeakMap exclusion cache and live invalidation', () => {
    it('stays accurate across push, pop, reassignment, duplicate keys, and in-place active toggles', () => {
      const table: ColumnTable = {
        id: 'tbl-excl-cache',
        name: 'Exclusion Cache Semantics',
        kind: 'column',
        exclusions: [],
        columns: [{ id: 'c1', name: 'Col 1', values: [10, 20, 30, 40, 50] }],
      };

      expect(isCellExcluded(table, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 1 })).toBe(false);

      // Push exclusion
      const ex1 = {
        id: 'ex-1',
        cellRef: { columnId: 'c1', subcolumnIndex: 0, rowIndex: 1 },
        reason: 'first',
        source: 'manual' as const,
        timestamp: '2026-01-01T00:00:00Z',
        active: true,
      };
      table.exclusions.push(ex1);
      expect(getActiveExclusion(table, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 1 })?.id).toBe('ex-1');
      expect(getEffectiveNumericValues(table, 'c1', 0)).toEqual([10, 30, 40, 50]);

      // Second exclusion on same cell overrides earlier one (reverse scan semantics)
      const ex2 = {
        id: 'ex-2',
        cellRef: { columnId: 'c1', subcolumnIndex: 0, rowIndex: 1 },
        reason: 'second',
        source: 'rout' as const,
        timestamp: '2026-01-02T00:00:00Z',
        active: true,
      };
      table.exclusions.push(ex2);
      expect(getActiveExclusion(table, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 1 })?.id).toBe('ex-2');

      // In-place toggle of ex2.active -> falls back to active ex1
      ex2.active = false;
      expect(getActiveExclusion(table, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 1 })?.id).toBe('ex-1');

      // In-place toggle of ex1.active -> cell becomes active again
      ex1.active = false;
      expect(isCellExcluded(table, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 1 })).toBe(false);
      expect(getEffectiveNumericValues(table, 'c1', 0)).toEqual([10, 20, 30, 40, 50]);

      // In-place re-enable ex2.active -> cell excluded again
      ex2.active = true;
      expect(getActiveExclusion(table, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 1 })?.id).toBe('ex-2');

      // Array reassignment
      table.exclusions = [
        {
          id: 'ex-3',
          cellRef: { columnId: 'c1', subcolumnIndex: 0, rowIndex: 3 },
          reason: 'reassigned',
          source: 'manual',
          timestamp: '2026-01-03T00:00:00Z',
          active: true,
        },
      ];
      expect(isCellExcluded(table, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 1 })).toBe(false);
      expect(getActiveExclusion(table, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 3 })?.id).toBe('ex-3');
      expect(getEffectiveNumericValues(table, 'c1', 0)).toEqual([10, 20, 30, 50]);
    });

    it('eliminates O(N*E) slowdown on N=15,000 rows with 2,000 active exclusions (< 150ms)', () => {
      const rng = createSeededRng(101);
      const table: ColumnTable = {
        id: 'tbl-15k-excl',
        name: '15k With 2k Exclusions',
        kind: 'column',
        exclusions: [],
        columns: Array.from({ length: 5 }, (_, ci) => ({
          id: `g-${ci}`,
          name: `Group ${ci}`,
          values: Array.from({ length: 3000 }, () => rng() * 100),
        })),
      };

      for (let i = 0; i < 2000; i++) {
        table.exclusions.push({
          id: `ex-${i}`,
          cellRef: {
            columnId: `g-${i % 5}`,
            subcolumnIndex: 0,
            rowIndex: Math.floor(i / 5),
          },
          reason: 'outlier',
          source: 'rout',
          timestamp: '2026-01-01T00:00:00Z',
          active: true,
        });
      }

      const ws = createEmptyWorkspace({ id: 'ws-excl-perf', name: 'Excl Perf' });
      ws.tables.push(table);
      ws.analyses.push({
        id: 'a-desc',
        name: 'Descriptive',
        sourceId: table.id,
        enabled: true,
        spec: { kind: 'descriptive', alpha: 0.05 },
      });

      const t0 = performance.now();
      const ev = evaluateWorkspace(ws);
      const elapsedMs = performance.now() - t0;

      expect(Object.keys(ev.errors)).toHaveLength(0);
      expect(elapsedMs).toBeLessThan(150);
      const desc = ev.snapshot.results['a-desc'];
      expect(desc?.kind).toBe('descriptive');
      if (desc?.kind === 'descriptive') {
        const totalN = desc.groups.reduce((acc, g) => acc + g.n, 0);
        expect(totalN).toBe(15000 - 2000);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // INTEROP-22 & INTEROP-24: Pseudoreplication heuristic precision & recall
  // ---------------------------------------------------------------------------
  describe('INTEROP-22 & INTEROP-24: Pseudoreplication detector removes maxN>=60 false positives and relaxes minN>=30 gate', () => {
    it('does NOT falsely flag independent large-N datasets (Salaries-like & sorted Diamonds-like)', () => {
      const rng = createSeededRng(777);
      const gaussian = (mean: number, sd: number) => {
        const u1 = Math.max(1e-9, rng());
        const u2 = rng();
        return mean + sd * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      };

      // Independent Salaries-like table (n=67, 64, 266)
      const salariesLike: ColumnTable = {
        id: 'tbl-salaries-like',
        name: 'Faculty Salaries by Rank',
        kind: 'column',
        exclusions: [],
        columns: [
          { id: 'asst', name: 'AsstProf', values: Array.from({ length: 67 }, () => gaussian(80000, 8000)) },
          { id: 'assoc', name: 'AssocProf', values: Array.from({ length: 64 }, () => gaussian(94000, 13000)) },
          { id: 'prof', name: 'Prof', values: Array.from({ length: 266 }, () => gaussian(126000, 28000)) },
        ],
      };

      // Sorted continuous Diamonds-like table (prices sorted ascending)
      const diamondsLike: ColumnTable = {
        id: 'tbl-diamonds-sorted',
        name: 'Diamonds Price by Cut',
        kind: 'column',
        exclusions: [],
        columns: [
          { id: 'fair', name: 'Fair', values: Array.from({ length: 80 }, (_, i) => 400 + i * 25) },
          { id: 'good', name: 'Good', values: Array.from({ length: 120 }, (_, i) => 350 + i * 20) },
          { id: 'ideal', name: 'Ideal', values: Array.from({ length: 200 }, (_, i) => 326 + i * 15) },
        ],
      };

      const ws = createEmptyWorkspace({ id: 'ws-no-fp', name: 'No False Positives' });
      ws.tables.push(salariesLike, diamondsLike);
      const ev = evaluateWorkspace(ws);
      const pseudo = ev.snapshot.diagnostics.filter((d) => d.code === 'suspected_pseudoreplication');
      expect(pseudo).toHaveLength(0);
    });

    it('flags unbalanced tables (minN < 30) when another group (n >= 30) shows genuine block clustering (INTEROP-24)', () => {
      const rng = createSeededRng(321);
      // Group 1 has n=25 (< 30), Group 2 has n=180 pooled across 3 shifted biological blocks/years
      const makeClustered = (n: number) =>
        Array.from({ length: n }, (_, i) => {
          const block = i < n / 3 ? 0 : i < (2 * n) / 3 ? 1 : 2;
          const blockMean = [100, 220, 360][block]!;
          return blockMean + (rng() - 0.5) * 30;
        });

      const unbalancedTable: ColumnTable = {
        id: 'tbl-unbal-cluster',
        name: 'Regional Housing Median Prices',
        kind: 'column',
        exclusions: [],
        columns: [
          { id: 'small', name: 'Small City Subset', values: Array.from({ length: 25 }, () => 150 + (rng() - 0.5) * 20) },
          { id: 'large', name: 'Metro Pooled Monthly', values: makeClustered(180) },
        ],
      };

      const ws = createEmptyWorkspace({ id: 'ws-unbal', name: 'Unbalanced Cluster' });
      ws.tables.push(unbalancedTable);
      const ev = evaluateWorkspace(ws);
      expect(ev.snapshot.diagnostics.some((d) => d.code === 'suspected_pseudoreplication')).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // INTEROP-23: Inline assumptions diagnostics for ordinary 1-way ANOVA
  // ---------------------------------------------------------------------------
  describe('INTEROP-23: Inline normality & homoscedasticity guardrails for ordinary 1-way ANOVA', () => {
    it('flags heteroscedasticity and skewness on ordinary 1-way ANOVA even without an explicit assumptions node', () => {
      const rng = createSeededRng(999);
      const gaussian = (mean: number, sd: number) => {
        const u1 = Math.max(1e-9, rng());
        const u2 = rng();
        return mean + sd * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      };

      // 12x variance ratio (SD ~8k vs ~28k) + right skew in Prof group, NO assumptions node in workspace
      const table: ColumnTable = {
        id: 'tbl-hetero-aov',
        name: 'Salaries Heteroscedastic',
        kind: 'column',
        exclusions: [],
        columns: [
          { id: 'g1', name: 'AsstProf', values: Array.from({ length: 65 }, () => gaussian(80, 8)) },
          { id: 'g2', name: 'AssocProf', values: Array.from({ length: 65 }, () => gaussian(95, 13)) },
          {
            id: 'g3',
            name: 'Prof',
            values: Array.from({ length: 200 }, (_, i) =>
              i < 175 ? gaussian(120, 26) : 185 + rng() * 60,
            ),
          },
        ],
      };

      const ws = createEmptyWorkspace({ id: 'ws-aov-inline', name: 'Inline ANOVA Assumptions' });
      ws.tables.push(table);
      ws.analyses.push({
        id: 'an-aov-ord',
        name: 'Ordinary 1-Way ANOVA',
        sourceId: table.id,
        enabled: true,
        spec: { kind: 'one_way_anova', method: 'ordinary', alpha: 0.05 },
      });

      const ev = evaluateWorkspace(ws);
      const diags = evaluateGuardrails({
        workspace: ws,
        resolvedTables: ev.resolvedTables,
        results: ev.snapshot.results,
      });

      const homo = diags.find(
        (d) => d.code === 'homoscedasticity_violation' && d.targetId === 'an-aov-ord',
      );
      expect(homo).toBeDefined();
      expect(homo?.quickFix?.actionType).toBe('switch_analysis_method');
      expect(homo?.quickFix?.payload.method).toBe('welch');

      const norm = diags.find(
        (d) => d.code === 'normality_violation' && d.targetId === 'an-aov-ord',
      );
      expect(norm).toBeDefined();
      expect(norm?.quickFix?.actionType).toBe('switch_analysis_method');
      expect(norm?.quickFix?.payload.method).toBe('kruskal_wallis');
    });

    it('does NOT emit parametric assumption warnings when Kruskal-Wallis or Welch ANOVA is already selected', () => {
      const rng = createSeededRng(555);
      const table: ColumnTable = {
        id: 'tbl-skew-kw',
        name: 'Skewed Counts',
        kind: 'column',
        exclusions: [],
        columns: [
          { id: 'g1', name: 'A', values: Array.from({ length: 40 }, () => Math.exp(rng() * 3)) },
          { id: 'g2', name: 'B', values: Array.from({ length: 40 }, () => Math.exp(rng() * 5)) },
          { id: 'g3', name: 'C', values: Array.from({ length: 40 }, () => Math.exp(rng() * 2)) },
        ],
      };

      const ws = createEmptyWorkspace({ id: 'ws-nonparam', name: 'Nonparam' });
      ws.tables.push(table);
      ws.analyses.push(
        { id: 'an-kw', name: 'Kruskal-Wallis', sourceId: table.id, enabled: true, spec: { kind: 'one_way_anova', method: 'kruskal_wallis', alpha: 0.05 } },
        { id: 'an-welch', name: 'Welch ANOVA', sourceId: table.id, enabled: true, spec: { kind: 'one_way_anova', method: 'welch', alpha: 0.05 } },
      );

      const ev = evaluateWorkspace(ws);
      const kwDiags = ev.snapshot.diagnostics.filter((d) => d.targetId === 'an-kw');
      const welchDiags = ev.snapshot.diagnostics.filter((d) => d.targetId === 'an-welch');
      expect(kwDiags).toHaveLength(0);
      expect(welchDiags).toHaveLength(0);
    });
  });
});
