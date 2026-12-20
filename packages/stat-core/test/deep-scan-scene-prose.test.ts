import { describe, expect, it } from 'vitest';
import {
  buildColumnPlotScene,
  buildContingencyPlotScene,
  buildGroupedPlotScene,
  buildPartsOfWholeScene,
  buildPcaBiplotScene,
  buildPlotScene,
  buildQqPlotScene,
  buildRocPlotScene,
  buildSuperPlotScene,
  buildSurvivalPlotScene,
  buildXyPlotScene,
  createAxisMapper,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateWorkspace,
  generateMethodsParagraph,
  generateWorkspaceMethodsSection,
  renderSceneToSvg,
  tQuantile,
  type AnalysisNode,
  type AssumptionsAnalysisResult,
  type ColumnTable,
  type ContingencyTable,
  type GroupedTable,
  type NestedTable,
  type NonlinearRegressionResult,
  type PartsOfWholeTable,
  type PcaAnalysisResult,
  type RocAnalysisResult,
  type SceneDocument,
  type SceneNode,
  type SurvivalTable,
  type TwoWayAnovaResult,
  type XYTable,
} from '../src/index.js';

function collectNodes(doc: SceneDocument, layerId: string): SceneNode[] {
  const layer = doc.layers.find((l) => l.id === layerId);
  if (!layer) return [];
  const out: SceneNode[] = [];
  const walk = (nodes: readonly SceneNode[]) => {
    for (const n of nodes) {
      out.push(n);
      if (n.kind === 'group') walk(n.children);
    }
  };
  walk(layer.nodes);
  return out;
}

function makeYInv(doc: SceneDocument) {
  const box = doc.metadata!.plotBoxMm!;
  const dom = doc.metadata!.yDomain!;
  const isRev = Boolean(dom.reverse);
  const startMm = isRev ? box.y : box.y + box.height;
  const endMm = isRev ? box.y + box.height : box.y;
  const spanMm = endMm - startMm;
  return (mm: number) => dom.min + ((mm - startMm) / spanMm) * (dom.max - dom.min);
}

describe('Deep-Scan Probe 2: SVG Geometry, Plot Builders & Methods Prose (All 19 Bugs)', () => {
  // -------------------------------------------------------------------------
  // Bug #1: Log-scale auto-domain collapse, non-positive clamping & toMm(NaN)
  // -------------------------------------------------------------------------
  describe('#1 Log-scale auto-domain, non-positive error bar clamping & toMm(NaN)', () => {
    it('keeps sub-1e-3 XY log10 Y points inside plotBoxMm with exact domain', () => {
      const table: XYTable = {
        id: 't-log-xy',
        name: 'Small XY',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2, 3],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [{ id: 's1', name: 'S1', subcolumns: [[1e-6, 1e-5, 1e-4]] }],
        exclusions: [],
      };
      const doc = buildXyPlotScene({
        table,
        spec: { yAxis: { title: 'Conc', scale: 'log10' } },
      });
      const box = doc.metadata!.plotBoxMm!;
      const yDom = doc.metadata!.yDomain!;
      expect(yDom.min).toBeCloseTo(1e-6, 12);
      expect(yDom.max).toBeCloseTo(1e-4, 12);
      const pts = collectNodes(doc, 'data-points').filter(
        (n): n is Extract<SceneNode, { kind: 'circle' }> =>
          n.kind === 'circle' && n.dataAttr?.role === 'data-point',
      );
      expect(pts).toHaveLength(3);
      for (const p of pts) {
        expect(p.cy).toBeGreaterThanOrEqual(box.y - 0.01);
        expect(p.cy).toBeLessThanOrEqual(box.y + box.height + 0.01);
      }
    });

    it('keeps Column log10 Y sub-1e-3 points and negative-lower error bars cleanly inside plot box', () => {
      const smallCol: ColumnTable = {
        id: 'c-small',
        name: 'Small Col',
        kind: 'column',
        columns: [{ id: 'g1', name: 'G1', values: [1e-6, 1e-5, 1e-4] }],
        exclusions: [],
      };
      const docSmall = buildColumnPlotScene({
        table: smallCol,
        spec: { yAxis: { title: 'Y', scale: 'log10' } },
      });
      const boxSmall = docSmall.metadata!.plotBoxMm!;
      for (const n of collectNodes(docSmall, 'error-bars')) {
        if (n.kind === 'line') {
          expect(n.y1).toBeGreaterThanOrEqual(boxSmall.y - 0.01);
          expect(n.y1).toBeLessThanOrEqual(boxSmall.y + boxSmall.height + 0.01);
          expect(n.y2).toBeGreaterThanOrEqual(boxSmall.y - 0.01);
          expect(n.y2).toBeLessThanOrEqual(boxSmall.y + boxSmall.height + 0.01);
        }
      }

      // [1, 1, 100] has mean=34, sd=57.16 => mean-sd = -23.16 <= 0 with explicit min=1, max=100
      const wideCol: ColumnTable = {
        id: 'c-wide',
        name: 'Wide Col',
        kind: 'column',
        columns: [{ id: 'g1', name: 'G1', values: [1, 1, 100] }],
        exclusions: [],
      };
      const docWide = buildColumnPlotScene({
        table: wideCol,
        spec: { yAxis: { title: 'Y', scale: 'log10', min: 1, max: 100 } },
      });
      const boxWide = docWide.metadata!.plotBoxMm!;
      const errLines = collectNodes(docWide, 'error-bars').filter(
        (n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line',
      );
      expect(errLines.length).toBeGreaterThanOrEqual(2);
      for (const l of errLines) {
        expect(Math.max(l.y1, l.y2)).toBeLessThanOrEqual(boxWide.y + boxWide.height + 0.01);
      }
    });

    it('handles XY ln X, log10 X with zero, explicit min=0, sub-decade bounds, and toMm(NaN)', () => {
      const lnTable: XYTable = {
        id: 't-ln',
        name: 'Ln X',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [0.01, 0.1, 1],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [{ id: 's1', name: 'S1', subcolumns: [[10, 20, 30]] }],
        exclusions: [],
      };
      const lnDoc = buildXyPlotScene({
        table: lnTable,
        spec: { xAxis: { title: 'X', scale: 'ln' } },
      });
      expect(lnDoc.metadata!.xDomain!.min).toBeLessThanOrEqual(0.01 + 1e-9);
      const lnBox = lnDoc.metadata!.plotBoxMm!;
      for (const n of collectNodes(lnDoc, 'data-points')) {
        if (n.kind === 'circle') {
          expect(n.cx).toBeGreaterThanOrEqual(lnBox.x - 0.01);
          expect(n.cx).toBeLessThanOrEqual(lnBox.x + lnBox.width + 0.01);
        }
      }

      const zeroLogTable: XYTable = {
        id: 't-zero-log',
        name: 'Zero Log X',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [0, 1e-9, 1e-8, 1e-7, 1e-6],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [{ id: 's1', name: 'S1', subcolumns: [[1, 2, 3, 4, 5]] }],
        exclusions: [],
      };
      const zDoc = buildXyPlotScene({
        table: zeroLogTable,
        spec: { xAxis: { title: 'Conc', scale: 'log10' } },
      });
      const zBox = zDoc.metadata!.plotBoxMm!;
      expect(zDoc.metadata!.xDomain!.min).toBeCloseTo(1e-9, 15);
      expect(zDoc.metadata!.xDomain!.max).toBeCloseTo(1e-6, 15);
      for (const n of collectNodes(zDoc, 'data-points')) {
        if (n.kind === 'circle') {
          expect(n.cx).toBeGreaterThanOrEqual(zBox.x - 0.01);
          expect(n.cx).toBeLessThanOrEqual(zBox.x + zBox.width + 0.01);
        }
      }

      // Explicit min=0 on log10 should NOT collapse domainMin to 1e-30
      const mZero = createAxisMapper(1, 100, 50, 10, { scale: 'log10', min: 0 });
      expect(mZero.domainMin).toBeCloseTo(1, 9);
      expect(mZero.toMm(1)).toBeCloseTo(50, 6);
      expect(mZero.toMm(100)).toBeCloseTo(10, 6);

      // Explicit sub-decade bounds min=2, max=5 should NOT be overridden to 20
      const mSub = createAxisMapper(2, 5, 50, 10, { scale: 'log10', min: 2, max: 5 });
      expect(mSub.domainMin).toBeCloseTo(2, 9);
      expect(mSub.domainMax).toBeCloseTo(5, 9);
      expect(mSub.ticks.length).toBeGreaterThanOrEqual(2);

      // toMm(NaN) must never return NaN on log10, log2, ln, or axisBreak
      for (const scale of ['log10', 'log2', 'ln'] as const) {
        const m = createAxisMapper(1, 100, 50, 10, { scale });
        expect(Number.isFinite(m.toMm(Number.NaN))).toBe(true);
        expect(m.toMm(Number.NaN)).toBe(50);
      }
      const mBrk = createAxisMapper(0, 100, 50, 10, {
        scale: 'linear',
        axisBreak: { start: 20, end: 80 },
      });
      expect(Number.isFinite(mBrk.toMm(Number.NaN))).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Bug #2: Grouped plot on pre-summarized tables draws error bars
  // -------------------------------------------------------------------------
  describe('#2 Grouped plot on pre-summarized tables (mean_sd_n, mean_sem_n, mean_ci_n 3 & 4 subcol)', () => {
    it.each(['mean_sd_n', 'mean_sem_n', 'mean_ci_n'] as const)(
      'draws all 12 error-bar lines for 2x2 %s table',
      (fmt) => {
        const table: GroupedTable = {
          id: 'g-sum',
          name: 'Grouped Summary',
          kind: 'grouped',
          rowLabels: ['0h', '24h'],
          subcolumnFormat: fmt,
          subcolumnCount: 3,
          groups: [
            { id: 'veh', name: 'Vehicle', subcolumns: [[50, 60], [12, 15], [6, 6]] },
            { id: 'drug', name: 'Drug', subcolumns: [[40, 80], [10, 18], [6, 6]] },
          ],
          exclusions: [],
        };
        const doc = buildGroupedPlotScene({
          table,
          spec: { representation: 'bar_points_sd' },
        });
        const errNodes = collectNodes(doc, 'error-bars');
        expect(errNodes).toHaveLength(12); // 4 stems + 8 caps
      },
    );

    it('draws exact asymmetric [ci_lower, ci_upper] bounds for 4-subcolumn mean_ci_n grouped table', () => {
      const table: GroupedTable = {
        id: 'g-ci4',
        name: 'Grouped 4-Subcol CI',
        kind: 'grouped',
        rowLabels: ['T1'],
        subcolumnFormat: 'mean_ci_n',
        subcolumnCount: 4,
        groups: [
          { id: 'a', name: 'A', subcolumns: [[50], [42], [65], [10]] },
        ],
        exclusions: [],
      };
      const doc = buildGroupedPlotScene({
        table,
        spec: {
          representation: 'bar_points_sd',
          yAxis: { title: 'Y', scale: 'linear', min: 0, max: 100 },
        },
      });
      const yInv = makeYInv(doc);
      const stem = collectNodes(doc, 'error-bars').find(
        (n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line' && n.x1 === n.x2,
      );
      expect(stem).toBeDefined();
      expect(yInv(stem!.y1)).toBeCloseTo(65, 6);
      expect(yInv(stem!.y2)).toBeCloseTo(42, 6);
    });
  });

  // -------------------------------------------------------------------------
  // Bug #3: Column/Grouped bar_only iqr/range + negative outward + points_mean_sd errorBar
  // -------------------------------------------------------------------------
  describe('#3 Column/Grouped bar_only iqr/range, outward negative bars, and points_mean_sd errorBar', () => {
    it('draws exact median center and [min, max] / [q1, q3] endpoints for skewed bar_only', () => {
      const skewed: ColumnTable = {
        id: 'c-skew',
        name: 'Skewed',
        kind: 'column',
        columns: [{ id: 'g1', name: 'G1', values: [1, 1, 10] }],
        exclusions: [],
      };

      const docRange = buildColumnPlotScene({
        table: skewed,
        spec: {
          representation: 'bar_only',
          errorBar: 'range',
          yAxis: { title: 'Y', scale: 'linear', min: 0, max: 12 },
        },
      });
      const invR = makeYInv(docRange);
      const barR = collectNodes(docRange, 'confidence-bands').find(
        (n): n is Extract<SceneNode, { kind: 'rect' }> => n.kind === 'rect',
      )!;
      const stemR = collectNodes(docRange, 'error-bars').find(
        (n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line' && n.x1 === n.x2,
      )!;
      expect(invR(barR.y)).toBeCloseTo(1, 6); // median = 1, not mean = 4
      expect(invR(stemR.y1)).toBeCloseTo(10, 6); // max = 10
      expect(invR(stemR.y2)).toBeCloseTo(1, 6); // min = 1

      const docIqr = buildColumnPlotScene({
        table: skewed,
        spec: {
          representation: 'bar_only',
          errorBar: 'iqr',
          yAxis: { title: 'Y', scale: 'linear', min: 0, max: 12 },
        },
      });
      const invI = makeYInv(docIqr);
      const barI = collectNodes(docIqr, 'confidence-bands').find(
        (n): n is Extract<SceneNode, { kind: 'rect' }> => n.kind === 'rect',
      )!;
      const stemI = collectNodes(docIqr, 'error-bars').find(
        (n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line' && n.x1 === n.x2,
      )!;
      expect(invI(barI.y)).toBeCloseTo(1, 6); // median = 1
      expect(invI(stemI.y1)).toBeCloseTo(5.5, 6); // q3 = 5.5
      expect(invI(stemI.y2)).toBeCloseTo(1, 6); // q1 = 1
    });

    it('draws outward downward error bar for negative bar_only mean', () => {
      const neg: ColumnTable = {
        id: 'c-neg',
        name: 'Negative',
        kind: 'column',
        columns: [{ id: 'g1', name: 'G1', values: [-10, -8, -6] }],
        exclusions: [],
      };
      const doc = buildColumnPlotScene({
        table: neg,
        spec: {
          representation: 'bar_only',
          errorBar: 'sd',
          yAxis: { title: 'Y', scale: 'linear', min: -12, max: 2 },
        },
      });
      const inv = makeYInv(doc);
      const stem = collectNodes(doc, 'error-bars').find(
        (n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line' && n.x1 === n.x2,
      )!;
      const yA = inv(stem.y1);
      const yB = inv(stem.y2);
      expect(Math.min(yA, yB)).toBeCloseTo(-10, 6); // outward to -10
      expect(Math.max(yA, yB)).toBeCloseTo(-8, 6); // starts at mean = -8 (NOT inward to -6!)
    });

    it('honors spec.errorBar on points_mean_sd and bar_points_sd instead of hardcoding SD', () => {
      const col: ColumnTable = {
        id: 'c-err',
        name: 'Err',
        kind: 'column',
        columns: [{ id: 'g1', name: 'G1', values: [10, 12, 14, 16, 18, 26] }],
        exclusions: [],
      };
      const measureHalf = (errorBar: 'sd' | 'sem' | 'ci95' | 'none') => {
        const doc = buildColumnPlotScene({
          table: col,
          spec: {
            representation: 'points_mean_sd',
            errorBar,
            yAxis: { title: 'Y', scale: 'linear', min: 0, max: 40 },
          },
        });
        const inv = makeYInv(doc);
        const stem = collectNodes(doc, 'error-bars').find(
          (n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line' && n.x1 === n.x2,
        );
        if (!stem) return 0;
        return Math.abs(inv(stem.y1) - inv(stem.y2)) / 2;
      };
      const sd = Math.sqrt((36 + 16 + 4 + 0 + 4 + 100) / 5);
      const sem = sd / Math.sqrt(6);
      const ci95 = sem * tQuantile(0.975, 5);
      expect(measureHalf('sd')).toBeCloseTo(sd, 6);
      expect(measureHalf('sem')).toBeCloseTo(sem, 6);
      expect(measureHalf('ci95')).toBeCloseTo(ci95, 6);
      expect(measureHalf('none')).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Bug #4: Exact Student-t ci95 in SuperPlot and plots.ts
  // -------------------------------------------------------------------------
  describe('#4 Exact Student-t ci95 in superplot.ts and plots.ts', () => {
    it.each([2, 3, 4])('computes exact Student-t 95% CI in SuperPlot for nBio = %i', (nBio) => {
      const bioMeans = Array.from({ length: nBio }, (_, i) => (i + 1) * 10);
      const mean = bioMeans.reduce((a, b) => a + b, 0) / nBio;
      const sd = Math.sqrt(bioMeans.reduce((a, b) => a + (b - mean) ** 2, 0) / (nBio - 1));
      const exactCi = (sd / Math.sqrt(nBio)) * tQuantile(0.975, nBio - 1);

      const doc = buildSuperPlotScene({
        conditions: [
          {
            id: 'c1',
            label: 'Cond',
            replicates: bioMeans.map((m, idx) => ({
              id: `r${idx}`,
              label: `Donor ${idx + 1}`,
              values: [m - 0.5, m + 0.5],
            })),
          },
        ],
        errorBar: 'ci95',
        yAxis: { min: -100, max: 150 },
      });
      const inv = makeYInv(doc);
      const stem = collectNodes(doc, 'error-bars').find(
        (n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line' && n.x1 === n.x2,
      )!;
      const renderedHalf = Math.abs(inv(stem.y1) - inv(stem.y2)) / 2;
      expect(renderedHalf).toBeCloseTo(exactCi, 5);
    });

    it.each([6, 8, 11])('computes exact Student-t 95% CI in plots.ts for n = %i', (n) => {
      const vals = Array.from({ length: n }, (_, i) => 10 + i * 2);
      const mean = vals.reduce((a, b) => a + b, 0) / n;
      const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
      const exactCi = (sd / Math.sqrt(n)) * tQuantile(0.975, n - 1);

      const col: ColumnTable = {
        id: 'c-t',
        name: 'T-CI',
        kind: 'column',
        columns: [{ id: 'g1', name: 'G1', values: vals }],
        exclusions: [],
      };
      const doc = buildColumnPlotScene({
        table: col,
        spec: {
          representation: 'bar_only',
          errorBar: 'ci95',
          yAxis: { title: 'Y', scale: 'linear', min: 0, max: 50 },
        },
      });
      const inv = makeYInv(doc);
      const stem = collectNodes(doc, 'error-bars').find(
        (n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line' && n.x1 === n.x2,
      )!;
      const renderedHalf = Math.abs(inv(stem.y1) - inv(stem.y2));
      expect(renderedHalf).toBeCloseTo(exactCi, 5);
    });
  });

  // -------------------------------------------------------------------------
  // Bug #5: Survival plot normVal scale heuristic
  // -------------------------------------------------------------------------
  describe('#5 Survival plot normVal whole-curve scale detection', () => {
    it('never jumps percent-scale survival <= 1.0001% back up to 100%', () => {
      const doc = buildSurvivalPlotScene({
        yMode: 'percent',
        arms: [
          {
            id: 'a1',
            label: 'Arm 1',
            steps: [
              { time: 0, survival: 100 },
              { time: 5, survival: 50 },
              { time: 10, survival: 1.0 },
              { time: 15, survival: 0.5 },
            ],
          },
        ],
      });
      const inv = makeYInv(doc);
      const poly = collectNodes(doc, 'fit-curves').find(
        (n): n is Extract<SceneNode, { kind: 'polyline' }> =>
          n.kind === 'polyline' && n.dataAttr?.role === 'survival-curve',
      )!;
      const yData = poly.points.map(([, y]) => inv(y));
      // Must be monotonically non-increasing: 100 -> 50 -> 1.0 -> 0.5
      for (let i = 1; i < yData.length; i++) {
        expect(yData[i]!).toBeLessThanOrEqual(yData[i - 1]! + 1e-6);
      }
      expect(yData[yData.length - 1]!).toBeCloseTo(0.5, 5);
    });

    it('renders yMode=probability accurately on [0..100] percent inputs', () => {
      const doc = buildSurvivalPlotScene({
        yMode: 'probability',
        arms: [
          {
            id: 'a1',
            label: 'Arm 1',
            steps: [
              { time: 0, survival: 100 },
              { time: 5, survival: 50 },
            ],
          },
        ],
      });
      const box = doc.metadata!.plotBoxMm!;
      const inv = makeYInv(doc);
      const poly = collectNodes(doc, 'fit-curves').find(
        (n): n is Extract<SceneNode, { kind: 'polyline' }> =>
          n.kind === 'polyline' && n.dataAttr?.role === 'survival-curve',
      )!;
      for (const [, y] of poly.points) {
        expect(y).toBeGreaterThanOrEqual(box.y - 0.01);
        expect(y).toBeLessThanOrEqual(box.y + box.height + 0.01);
      }
      expect(inv(poly.points[0]![1])).toBeCloseTo(1.0, 6);
      expect(inv(poly.points[poly.points.length - 1]![1])).toBeCloseTo(0.5, 6);
    });
  });

  // -------------------------------------------------------------------------
  // Bug #6: All 9 false/self-contradictory claims in methods-prose.ts & provenance.ts
  // -------------------------------------------------------------------------
  describe('#6 Methods prose & provenance accuracy (all 9 claims)', () => {
    it('fixes unpaired ROC DeLong, non-continuous plot prose, alpha!=0.05 CI%, nested t df, FDR label, survival/REML consistency, lognormality & non-XY transforms', () => {
      // 1. Unpaired ROC DeLong + alpha = 0.01 (99% CI) + no "mean ± SD" on ROC plot
      const rocResult: RocAnalysisResult = {
        kind: 'roc',
        alpha: 0.01,
        seMethod: 'delong',
        curves: [
          {
            id: 'c1', name: 'M1', nControl: 6, nCase: 6, auc: 0.85, se: 0.07,
            ciLower: 0.67, ciUpper: 0.99, pValue: 0.002,
            optimalCutoff: { threshold: 5, sensitivity: 0.83, specificity: 0.83, youdenJ: 0.66 },
            points: [{ threshold: 5, sensitivity: 0.83, specificity: 0.83, fpr: 0.17, sensCiLower: 0.5, sensCiUpper: 1, specCiLower: 0.5, specCiUpper: 1 }],
          },
          {
            id: 'c2', name: 'M2', nControl: 4, nCase: 5, auc: 0.78, se: 0.09,
            ciLower: 0.55, ciUpper: 0.98, pValue: 0.02,
            optimalCutoff: { threshold: 4, sensitivity: 0.8, specificity: 0.75, youdenJ: 0.55 },
            points: [{ threshold: 4, sensitivity: 0.8, specificity: 0.75, fpr: 0.25, sensCiLower: 0.4, sensCiUpper: 1, specCiLower: 0.3, specCiUpper: 1 }],
          },
        ],
        comparison: {
          curveAId: 'c1', curveBId: 'c2', aucDiff: 0.07, seDiff: 0.114, z: 0.614, pValue: 0.539,
          significant: false, stars: 'ns',
        },
      };
      const rocNode: AnalysisNode = {
        id: 'a-roc', name: 'ROC', sourceId: 't', enabled: true,
        spec: { kind: 'roc', seMethod: 'delong', alpha: 0.01 },
      };
      const rocPlot = createDefaultPlotSpec({ id: 'p-roc', name: 'ROC', kind: 'roc', sourceId: 't' });
      const rocProse = generateMethodsParagraph(rocNode, rocResult, { linkedPlots: [rocPlot] });
      expect(rocProse).toContain('Unpaired AUC comparison');
      expect(rocProse).not.toContain('Paired AUC comparison');
      expect(rocProse).toContain('99% CI');
      expect(rocProse).not.toContain('95% CI');
      expect(rocProse).not.toContain('mean ± SD');

      // ROC SVG legend must also print 99% CI, not 95% CI
      const rocScene = buildRocPlotScene({ result: rocResult, spec: rocPlot });
      const rocSvg = renderSceneToSvg(rocScene);
      expect(rocSvg).toContain('99% CI');
      expect(rocSvg).not.toContain('95% CI');

      // 2. All 6 non-continuous plot kinds never emit "mean ± SD"
      for (const kind of ['roc', 'contingency', 'pca_biplot', 'heatmap', 'qq', 'parts_of_whole'] as const) {
        const w = createEmptyWorkspace({ id: 'w', name: 'W' });
        w.plots.push(createDefaultPlotSpec({ id: 'p', name: 'P', kind, sourceId: 't' }));
        const txt = generateWorkspaceMethodsSection(w, {}, {}).fullText;
        expect(txt).not.toContain('mean ± SD');
      }

      // 3. Column/Grouped/SuperPlot representation prose accuracy
      const checkRep = (
        kind: 'column' | 'superplot',
        representation: Parameters<typeof createDefaultPlotSpec>[0]['representation'],
        errorBar?: Parameters<typeof createDefaultPlotSpec>[0]['errorBar'],
      ) => {
        const w = createEmptyWorkspace({ id: 'w', name: 'W' });
        w.plots.push(createDefaultPlotSpec({ id: 'p', name: 'P', kind, sourceId: 't', representation, errorBar }));
        return generateWorkspaceMethodsSection(w, {}, {}).fullText;
      };
      expect(checkRep('column', 'before_after')).not.toContain('mean ± SD');
      expect(checkRep('column', 'before_after')).toContain('connected');
      expect(checkRep('column', 'box_points')).toContain('box-and-whisker');
      expect(checkRep('column', 'box_points')).not.toContain('mean ± SD');
      expect(checkRep('column', 'violin_points')).toContain('violin');
      expect(checkRep('column', 'raincloud')).toContain('raincloud');
      expect(checkRep('column', 'points_median_iqr')).toContain('median with interquartile range');
      expect(checkRep('column', 'points_mean_sem')).toContain('mean ± SEM');
      expect(checkRep('superplot', 'superplot', 'sem')).toContain('grand mean ± SEM');
      expect(checkRep('superplot', 'superplot', 'ci95')).toContain('grand mean with 95% confidence interval');
      expect(checkRep('superplot', 'superplot', 'none')).toContain('without nested error bars');

      // 4. Survival CI type / alpha=0.01 / disabled visual features consistency
      const survNode: AnalysisNode = {
        id: 'a-surv', name: 'Surv', sourceId: 'ts', enabled: true,
        spec: { kind: 'survival', ciType: 'asymptotic', alpha: 0.01, comparisonTest: 'log_rank' },
      };
      const survPlot = createDefaultPlotSpec({ id: 'p-surv', name: 'S', kind: 'survival', sourceId: 'ts' });
      survPlot.survival = {
        showCensorTicks: false,
        showConfidenceBand: false,
        showRiskTable: false,
        showMedianLines: false,
        showLogRankP: true,
        showHazardRatio: true,
      };
      const survProse = generateMethodsParagraph(
        survNode,
        {
          kind: 'survival',
          alpha: 0.01,
          comparisonTest: 'log_rank',
          curves: [
            { armId: 'a', armName: 'Ctrl', nTotal: 10, nEvents: 8, nCensored: 2, medianSurvival: 5, medianCiLower: 3, medianCiUpper: 7, points: [] },
            { armId: 'b', armName: 'Trt', nTotal: 10, nEvents: 4, nCensored: 6, medianSurvival: 12, medianCiLower: 8, medianCiUpper: null, points: [] },
          ],
          riskTable: { times: [0], arms: [] },
          comparison: { test: 'log_rank', chi2: 4.5, df: 1, pValue: 0.034, significant: true, stars: '*' },
          hazardRatio: { armAId: 'a', armBId: 'b', mantelHaenszel: { hr: 2.1, ciLower: 1.0, ciUpper: 4.4 }, logRank: { hr: 2.0, ciLower: 0.9, ciUpper: 4.2 } },
        },
        { linkedPlots: [survPlot] },
      );
      expect(survProse).toContain('linear asymptotic Greenwood 99% confidence bands');
      expect(survProse).toContain('99% CI');
      expect(survProse).not.toContain('asymmetric log-log');
      expect(survProse).not.toContain('95%');
      expect(survProse).not.toContain('right-censoring ticks');
      expect(survProse).not.toContain('aligned number-at-risk tables');

      // 5. Nested t-test uses t(4), NOT t(1, 4)
      const nestedNode: AnalysisNode = {
        id: 'a-nest', name: 'Nested t', sourceId: 'tn', enabled: true,
        spec: { kind: 'nested_model', method: 'nested_t' },
      };
      const nestedProse = generateMethodsParagraph(nestedNode, {
        kind: 'nested_model',
        method: 'nested_t',
        alpha: 0.05,
        converged: true,
        singularBoundary: false,
        betweenBioVariance: 1.2,
        withinTechVariance: 0.4,
        icc: 0.75,
        fixedEffect: {
          statistic: 12.25, statisticName: 't', dfNum: 1, dfDen: 4, pValue: 0.00025,
          significant: true, stars: '***',
        },
        groupSummaries: [
          { groupId: 'g1', groupName: 'A', nBioReplicates: 3, nTechTotal: 9, bioMeans: [], grandMean: 10, se: 0.5, ciLower: 9, ciUpper: 11 },
          { groupId: 'g2', groupName: 'B', nBioReplicates: 3, nTechTotal: 9, bioMeans: [], grandMean: 20, se: 0.5, ciLower: 19, ciUpper: 21 },
        ],
      });
      expect(nestedProse).toContain('t(4) = 12.25');
      expect(nestedProse).not.toContain('t(1, 4)');

      // 6. FDR post-hoc uses false discovery rate Q, not family-wise alpha
      const fdrNode: AnalysisNode = {
        id: 'a-fdr', name: 'ANOVA FDR', sourceId: 'tc', enabled: true,
        spec: { kind: 'one_way_anova', method: 'ordinary', postHoc: { method: 'bh_fdr', family: 'all_pairs', alpha: 0.05 } },
      };
      const fdrProse = generateMethodsParagraph(fdrNode, {
        kind: 'one_way_anova',
        method: 'ordinary',
        alpha: 0.05,
        table: [],
        omnibus: { statistic: 9.2, statisticName: 'F', df1: 2, df2: 12, pValue: 0.003, significant: true, stars: '**' },
        groupSummaries: [
          { groupId: 'g1', groupName: 'A', n: 5, missing: 0, excluded: 0, mean: 1, sd: 1, sem: 0.4, median: 1, q1: 0, q3: 2, iqr: 2, min: 0, max: 3, ciLower: 0, ciUpper: 2 },
          { groupId: 'g2', groupName: 'B', n: 5, missing: 0, excluded: 0, mean: 5, sd: 1, sem: 0.4, median: 5, q1: 4, q3: 6, iqr: 2, min: 4, max: 7, ciLower: 4, ciUpper: 6 },
          { groupId: 'g3', groupName: 'C', n: 5, missing: 0, excluded: 0, mean: 9, sd: 1, sem: 0.4, median: 9, q1: 8, q3: 10, iqr: 2, min: 8, max: 11, ciLower: 8, ciUpper: 10 },
        ],
        postHoc: { method: 'bh_fdr', family: 'all_pairs', alpha: 0.05, comparisons: [] },
      });
      expect(fdrProse).toContain('false discovery rate Q = 0.05');
      expect(fdrProse).not.toContain('family-wise alpha');

      // 7. REML geisser_greenhouse has zero contradiction with Method specification
      const remlNode: AnalysisNode = {
        id: 'a-reml', name: 'REML', sourceId: 'tc', enabled: true,
        spec: { kind: 'reml_mixed', design: 'one_way_rm', dfMethod: 'geisser_greenhouse' },
      };
      const remlProse = generateMethodsParagraph(remlNode, {
        kind: 'reml_mixed',
        design: 'one_way_rm',
        dfMethod: 'geisser_greenhouse',
        alpha: 0.05,
        converged: true,
        singularBoundary: false,
        iterations: 10,
        remlLogLik: -20,
        aic: 44,
        bic: 46,
        varianceComponents: [],
        fixedEffects: [],
        marginalMeans: [],
      });
      expect(remlProse).toContain('Geisser-Greenhouse degrees of freedom');
      expect(remlProse).not.toContain('Satterthwaite');

      // 8. Contingency alpha=0.01 emits 99% CI
      const contProse = generateMethodsParagraph(
        { id: 'a-cont', name: 'Fisher', sourceId: 'tk', enabled: true, spec: { kind: 'contingency', method: 'fisher_exact', alpha: 0.01 } },
        {
          kind: 'contingency', method: 'fisher_exact', alpha: 0.01, rows: 2, cols: 2, totalN: 40,
          pValue: 0.004, exact: true, significant: true, stars: '**', expectedCounts: [[10, 10], [10, 10]],
          effectSizes: { oddsRatio: { estimate: 5.0, ciLower: 1.2, ciUpper: 20.0, method: 'baptista_pike' } },
        },
      );
      expect(contProse).toContain('99% CI');
      expect(contProse).not.toContain('95% CI');

      // 9. Lognormality-only assumptions prose & non-XY upstream transform provenance
      const lognormProse = generateMethodsParagraph(
        { id: 'a-ln', name: 'Lognorm', sourceId: 'tc', enabled: true, spec: { kind: 'assumptions', tests: ['lognormality'] } },
        {
          kind: 'assumptions',
          alpha: 0.05,
          perGroup: [
            {
              groupId: 'g1', groupName: 'G1', n: 8,
              lognormality: { aiccNormal: 30, aiccLognormal: 18, preferred: 'lognormal', relativeLikelihood: 403 },
              qqPoints: [],
            },
          ],
        },
      );
      expect(lognormProse).toContain('AICc');
      expect(lognormProse).toContain('lognormal');

      const ws = createEmptyWorkspace({ id: 'w-tr', name: 'Col Transform' });
      const colTbl: ColumnTable = {
        id: 't-col', name: 'Raw Col', kind: 'column',
        columns: [
          { id: 'c1', name: 'Ctrl', values: [10, 20, 30, 40] },
          { id: 'c2', name: 'Trt', values: [100, 200, 300, 400] },
        ],
        exclusions: [],
      };
      ws.tables.push(colTbl);
      ws.transforms.push({
        id: 'tr1', name: 'Log10 Fold', sourceId: 't-col', enabled: true,
        steps: [{ id: 's1', kind: 'log10', target: 'columns' }],
      });
      ws.analyses.push({
        id: 'a1', name: 't-test', sourceId: 'tr1', enabled: true,
        spec: { kind: 'two_sample_test', method: 'welch_t' },
      });
      const { snapshot, resolvedTables } = evaluateWorkspace(ws);
      const colTransformProse = generateWorkspaceMethodsSection(ws, snapshot.results, resolvedTables).perAnalysis.a1;
      expect(colTransformProse).toContain('log10');
      expect(colTransformProse).toContain('Log10 Fold');
    });
  });

  // -------------------------------------------------------------------------
  // Bug #7: Auto Y-axis extent includes error bars & KDE tails + Q-Q ref line clipping
  // -------------------------------------------------------------------------
  describe('#7 Auto Y-axis extent covers error bars, KDE tails, and clipped Q-Q line', () => {
    it('keeps XY n=2 ci95, Column bar_only ci95, Column violin_points, SuperPlot sd, and Q-Q line inside plot box', () => {
      // XY n=2 ci95
      const xyDoc = buildXyPlotScene({
        table: {
          id: 't1', name: 'XY', kind: 'xy', xFormat: 'numbers', xValues: [1, 2],
          subcolumnFormat: 'replicates', subcolumnCount: 2,
          series: [{ id: 's1', name: 'S1', subcolumns: [[10, 12], [20, 22]] }],
          exclusions: [],
        },
        spec: { errorBar: 'ci95' },
      });
      const xyBox = xyDoc.metadata!.plotBoxMm!;
      for (const n of collectNodes(xyDoc, 'error-bars')) {
        if (n.kind === 'line') {
          expect(n.y1).toBeGreaterThanOrEqual(xyBox.y - 0.05);
          expect(n.y2).toBeLessThanOrEqual(xyBox.y + xyBox.height + 0.05);
        }
      }

      // Column bar_only ci95 on n=2
      const colBarDoc = buildColumnPlotScene({
        table: {
          id: 'c1', name: 'C', kind: 'column',
          columns: [{ id: 'g1', name: 'G1', values: [10, 20] }],
          exclusions: [],
        },
        spec: { representation: 'bar_only', errorBar: 'ci95' },
      });
      const cbBox = colBarDoc.metadata!.plotBoxMm!;
      for (const n of collectNodes(colBarDoc, 'error-bars')) {
        if (n.kind === 'line') {
          expect(Math.min(n.y1, n.y2)).toBeGreaterThanOrEqual(cbBox.y - 0.05);
        }
      }

      // Column violin_points KDE tails inside plotBoxMm
      const violinDoc = buildColumnPlotScene({
        table: {
          id: 'c2', name: 'V', kind: 'column',
          columns: [{ id: 'g1', name: 'G1', values: [1, 2, 3, 4, 5] }],
          exclusions: [],
        },
        spec: { representation: 'violin_points' },
      });
      const vBox = violinDoc.metadata!.plotBoxMm!;
      const poly = collectNodes(violinDoc, 'confidence-bands').find(
        (n): n is Extract<SceneNode, { kind: 'polygon' }> => n.kind === 'polygon',
      )!;
      for (const [, py] of poly.points) {
        expect(py).toBeGreaterThanOrEqual(vBox.y - 0.05);
        expect(py).toBeLessThanOrEqual(vBox.y + vBox.height + 0.05);
      }

      // SuperPlot sd error bars inside plotBoxMm
      const spDoc = buildSuperPlotScene({
        conditions: [
          {
            id: 'c1', label: 'A',
            replicates: [
              { id: 'r1', label: 'D1', values: [10, 10.1] },
              { id: 'r2', label: 'D2', values: [20, 20.1] },
            ],
          },
        ],
        errorBar: 'sd',
      });
      const spBox = spDoc.metadata!.plotBoxMm!;
      for (const n of collectNodes(spDoc, 'error-bars')) {
        if (n.kind === 'line') {
          expect(Math.min(n.y1, n.y2)).toBeGreaterThanOrEqual(spBox.y - 0.05);
          expect(Math.max(n.y1, n.y2)).toBeLessThanOrEqual(spBox.y + spBox.height + 0.05);
        }
      }

      // Q-Q plot reference line strictly inside plotBoxMm
      const qqRes: AssumptionsAnalysisResult = {
        kind: 'assumptions',
        alpha: 0.05,
        perGroup: [
          {
            groupId: 'g1', groupName: 'G1', n: 8,
            qqPoints: [
              { theoretical: -1.5, observed: 1 },
              { theoretical: -1.0, observed: 1 },
              { theoretical: -0.6, observed: 1 },
              { theoretical: -0.2, observed: 1 },
              { theoretical: 0.2, observed: 1 },
              { theoretical: 0.6, observed: 1 },
              { theoretical: 1.0, observed: 1 },
              { theoretical: 1.5, observed: 100 },
            ],
          },
        ],
      };
      const qqDoc = buildQqPlotScene(qqRes);
      const qqBox = qqDoc.metadata!.plotBoxMm!;
      const refLine = collectNodes(qqDoc, 'fit-curves').find(
        (n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line',
      )!;
      expect(refLine.y1).toBeGreaterThanOrEqual(qqBox.y - 0.05);
      expect(refLine.y1).toBeLessThanOrEqual(qqBox.y + qqBox.height + 0.05);
      expect(refLine.y2).toBeGreaterThanOrEqual(qqBox.y - 0.05);
      expect(refLine.y2).toBeLessThanOrEqual(qqBox.y + qqBox.height + 0.05);
    });
  });

  // -------------------------------------------------------------------------
  // Bug #8: buildGroupedPlotScene renders significance brackets
  // -------------------------------------------------------------------------
  describe('#8 buildGroupedPlotScene renders significance brackets', () => {
    it('renders auto post-hoc brackets and explicit spec.brackets on Grouped plots', () => {
      const table: GroupedTable = {
        id: 'g-brk',
        name: 'Grouped Brackets',
        kind: 'grouped',
        rowLabels: ['0h', '24h'],
        subcolumnFormat: 'replicates',
        subcolumnCount: 3,
        groups: [
          { id: 'veh', name: 'Vehicle', subcolumns: [[10, 12], [11, 13], [9, 11]] },
          { id: 'drug', name: 'Drug', subcolumns: [[10, 50], [11, 52], [9, 48]] },
        ],
        exclusions: [],
      };
      const anovaRes: TwoWayAnovaResult = {
        kind: 'two_way_anova',
        method: 'ordinary_type3',
        alpha: 0.05,
        ssType: 'III',
        table: [],
        effects: [],
        cellSummaries: [],
        postHoc: {
          method: 'tukey',
          family: 'within_rows',
          alpha: 0.05,
          comparisons: [
            {
              id: 'cmp-24h',
              sliceLabel: '24h',
              groupAId: 'Vehicle',
              groupAName: 'Vehicle',
              groupBId: 'Drug',
              groupBName: 'Drug',
              meanDiff: -38,
              se: 1.5,
              ciLower: -43,
              ciUpper: -33,
              statistic: 25,
              statisticName: 'q',
              rawPValue: 0.0001,
              adjustedPValue: 0.0001,
              significant: true,
              stars: '****',
            },
          ],
        },
      };
      const doc = buildGroupedPlotScene({
        table,
        analyses: [anovaRes],
        spec: {
          autoBrackets: true,
          brackets: [
            {
              id: 'manual-brk',
              sliceLabel: '0h',
              groupAId: 'veh',
              groupBId: 'drug',
              labelMode: 'custom',
              customLabel: 'ns',
              visible: true,
            },
          ],
        },
      });
      const bracketGroups = collectNodes(doc, 'brackets').filter(
        (n) => n.kind === 'group' && n.dataAttr?.role === 'significance-bracket',
      );
      expect(bracketGroups.length).toBe(2);
    });
  });

  // -------------------------------------------------------------------------
  // Bug #9: Contingency & Parts-of-Whole respect table.exclusions
  // -------------------------------------------------------------------------
  describe('#9 Contingency and Parts-of-Whole plots respect non-destructive exclusions', () => {
    it('renders 0 mm bar for excluded contingency cell', () => {
      const table: ContingencyTable = {
        id: 'cont',
        name: 'Cont',
        kind: 'contingency',
        rowLabels: ['Alive', 'Dead'],
        columns: [
          { id: 'c0', name: 'Ctrl', counts: [20, 80] },
          { id: 'c1', name: 'Trt', counts: [60, 40] },
        ],
        exclusions: [
          {
            id: 'ex1',
            cellRef: { columnId: 'c0', subcolumnIndex: 0, rowIndex: 1 },
            active: true,
            source: 'manual',
            reason: 'bad well',
            timestamp: '2026-01-01T00:00:00Z',
          },
        ],
      };
      const doc = buildContingencyPlotScene(table);
      const excludedBar = collectNodes(doc, 'data-points').find(
        (n): n is Extract<SceneNode, { kind: 'rect' }> =>
          n.kind === 'rect' && n.dataAttr?.row === '1' && n.dataAttr?.col === '0',
      )!;
      expect(excludedBar.height).toBeCloseTo(0, 6);
    });

    it.each(['slices', 'values', 's2'] as const)(
      'omits excluded slice in PartsOfWhole when excluded via columnId=%s',
      (colId) => {
        const table: PartsOfWholeTable = {
          id: 'pow',
          name: 'Parts',
          kind: 'parts_of_whole',
          slices: [
            { id: 's1', label: 'A', value: 50 },
            { id: 's2', label: 'B', value: 50 },
          ],
          exclusions: [
            {
              id: 'ex1',
              cellRef: { columnId: colId, subcolumnIndex: 0, rowIndex: colId === 's2' ? 0 : 1 },
              active: true,
              source: 'manual',
              reason: 'excluded',
              timestamp: '2026-01-01T00:00:00Z',
            },
          ],
        };
        const doc = buildPartsOfWholeScene(table);
        const slices = collectNodes(doc, 'data-points').filter(
          (n) => n.kind === 'path' && n.dataAttr?.role === 'donut-slice',
        );
        expect(slices).toHaveLength(1);
        expect(slices[0]!.dataAttr?.sliceId).toBe('s1');
      },
    );
  });

  // -------------------------------------------------------------------------
  // Bug #10: Log-X curve sampling for linear-conc 4PL & normalized EC50 callout Y
  // -------------------------------------------------------------------------
  describe('#10 Dose-response log-X curve sampling & normalized 4PL EC50 callout Y', () => {
    it('resamples dense log-spaced curve points across decades on log10 X axis', () => {
      const table: XYTable = {
        id: 't-dr',
        name: 'DR',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1e-9, 1e-8, 1e-7, 1e-6, 1e-5, 1e-4, 1e-3],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [{ id: 's1', name: 'Agonist', subcolumns: [[5, 6, 14, 52, 91, 99, 100]] }],
        exclusions: [],
      };
      // Simulate sparse linear curvePoints from evaluator.ts (skipping 4 decades below 1e-5!)
      const sparseFit: NonlinearRegressionResult = {
        kind: 'nonlinear_regression',
        equationId: 'agonist_4pl',
        equationName: 'Agonist 4PL',
        equationFormula: 'Bottom + (Top - Bottom) / (1 + (EC50 / X)^HillSlope)',
        weighting: 'none',
        robustLoss: 'none',
        ciMethod: 'wald',
        alpha: 0.05,
        isGlobalFit: false,
        fits: [
          {
            seriesId: 's1',
            seriesName: 'Agonist',
            converged: true,
            ambiguous: false,
            iterations: 15,
            nPoints: 7,
            nExcluded: 0,
            df: 3,
            ssr: 1,
            syx: 0.5,
            rSquared: 0.999,
            adjustedRSquared: 0.998,
            aicc: 10,
            parameters: [
              { name: 'Bottom', value: 5, se: 0.5, ciLower: 4, ciUpper: 6, ciStatus: 'bounded', constraint: 'none' },
              { name: 'Top', value: 100, se: 0.5, ciLower: 99, ciUpper: 101, ciStatus: 'bounded', constraint: 'none' },
              { name: 'EC50', value: 1e-6, se: 1e-7, ciLower: 8e-7, ciUpper: 1.2e-6, ciStatus: 'bounded', constraint: 'none' },
              { name: 'HillSlope', value: 1, se: 0.05, ciLower: 0.9, ciUpper: 1.1, ciStatus: 'bounded', constraint: 'none' },
            ],
            residuals: [],
            curvePoints: [
              { x: 1e-9, y: 5.095 },
              { x: 8.404e-6, y: 89.88 },
              { x: 1e-3, y: 99.9 },
            ],
          },
        ],
      };
      const doc = buildXyPlotScene({
        table,
        fits: [sparseFit],
        spec: { xAxis: { title: 'Conc (M)', scale: 'log10' } },
      });
      const poly = collectNodes(doc, 'fit-curves').find(
        (n): n is Extract<SceneNode, { kind: 'polyline' }> =>
          n.kind === 'polyline' && n.dataAttr?.role === 'fit-curve',
      )!;
      expect(poly.points.length).toBeGreaterThanOrEqual(100);
      // Verify smooth transition through midpoint EC50 = 1e-6 (halfway across [1e-9, 1e-3] in mm)
      const box = doc.metadata!.plotBoxMm!;
      const midX = box.x + box.width / 2;
      const yInv = makeYInv(doc);
      // Interpolate polyline directly at midX
      let midY = Number.NaN;
      for (let i = 0; i < poly.points.length - 1; i++) {
        const a = poly.points[i]!;
        const b = poly.points[i + 1]!;
        if (a[0] <= midX && midX <= b[0]) {
          const frac = (midX - a[0]) / Math.max(1e-12, b[0] - a[0]);
          midY = yInv(a[1] + frac * (b[1] - a[1]));
          break;
        }
      }
      expect(midY).toBeCloseTo(52.5, 1);
    });

    it('places normalized 4PL EC50 callout node at exact y = 50 on the curve', () => {
      const table: XYTable = {
        id: 't-norm',
        name: 'Norm DR',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [-9, -8, -7, -6, -5, -4],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [{ id: 's1', name: 'S1', subcolumns: [[0, 2, 12, 50, 92, 135]] }],
        exclusions: [],
      };
      const normFit: NonlinearRegressionResult = {
        kind: 'nonlinear_regression',
        equationId: 'log_agonist_4pl_norm',
        equationName: 'Normalized log agonist 4PL',
        equationFormula: '100 / (1 + 10^((LogEC50 - X) * HillSlope))',
        weighting: 'none',
        robustLoss: 'none',
        ciMethod: 'wald',
        alpha: 0.05,
        isGlobalFit: false,
        fits: [
          {
            seriesId: 's1',
            seriesName: 'S1',
            converged: true,
            ambiguous: false,
            iterations: 10,
            nPoints: 6,
            nExcluded: 0,
            df: 4,
            ssr: 50,
            syx: 3.5,
            rSquared: 0.96,
            adjustedRSquared: 0.95,
            aicc: 20,
            parameters: [
              { name: 'LogEC50', value: -6, se: 0.1, ciLower: -6.3, ciUpper: -5.7, ciStatus: 'bounded', constraint: 'none' },
              { name: 'HillSlope', value: 1, se: 0.1, ciLower: 0.8, ciUpper: 1.2, ciStatus: 'bounded', constraint: 'none' },
            ],
            residuals: [],
            curvePoints: Array.from({ length: 61 }, (_, i) => {
              const x = -9 + i * 0.083333;
              return { x, y: 100 / (1 + Math.pow(10, -6 - x)) };
            }),
          },
        ],
      };
      const doc = buildXyPlotScene({
        table,
        fits: [normFit],
        spec: { yAxis: { title: 'Response (%)', scale: 'linear', min: 0, max: 140 } },
      });
      const yInv = makeYInv(doc);
      const ecNode = collectNodes(doc, 'data-points').find(
        (n): n is Extract<SceneNode, { kind: 'circle' }> =>
          n.kind === 'circle' && n.dataAttr?.role === 'ec50-node',
      )!;
      expect(ecNode).toBeDefined();
      expect(yInv(ecNode.cy)).toBeCloseTo(50.0, 5);
    });
  });

  // -------------------------------------------------------------------------
  // Bug #11: XY xError/xErrorUpper horizontal bars & pre-summarized Y conversion + 4-subcol CI
  // -------------------------------------------------------------------------
  describe('#11 XY horizontal xError/xErrorUpper bars & pre-summarized Y error conversion', () => {
    it('renders xError bars, expands xDomain, converts mean_sd_n to SEM, and renders 4-subcol asymmetric mean_ci_n', () => {
      const table: XYTable = {
        id: 't-xerr',
        name: 'XErr',
        kind: 'xy',
        xFormat: 'mean_sd',
        xValues: [1, 2, 3],
        xError: [0.4, 0.5, 0.6],
        subcolumnFormat: 'mean_sd_n',
        subcolumnCount: 3,
        series: [{ id: 's1', name: 'S1', subcolumns: [[10, 20, 30], [4, 4, 4], [16, 16, 16]] }],
        exclusions: [],
      };
      const doc = buildXyPlotScene({
        table,
        spec: {
          errorBar: 'sem',
          yAxis: { title: 'Y', scale: 'linear', min: 0, max: 40 },
        },
      });
      const xBars = collectNodes(doc, 'error-bars').filter(
        (n): n is Extract<SceneNode, { kind: 'line' }> =>
          n.kind === 'line' && n.dataAttr?.role === 'x-error-bar',
      );
      expect(xBars).toHaveLength(3);
      expect(doc.metadata!.xDomain!.min).toBeLessThanOrEqual(0.6 + 1e-6);
      expect(doc.metadata!.xDomain!.max).toBeGreaterThanOrEqual(3.6 - 1e-6);

      // Vertical Y error stem should have half-width = SD / sqrt(16) = 1.0
      const yInv = makeYInv(doc);
      const yStems = collectNodes(doc, 'error-bars').filter(
        (n): n is Extract<SceneNode, { kind: 'line' }> =>
          n.kind === 'line' && n.x1 === n.x2 && !n.dataAttr?.role,
      );
      expect(yStems).toHaveLength(3);
      expect(Math.abs(yInv(yStems[0]!.y1) - yInv(yStems[0]!.y2)) / 2).toBeCloseTo(1.0, 6);

      // 4-subcol asymmetric mean_ci_n + asymmetric xErrorUpper
      const ci4Table: XYTable = {
        id: 't-ci4',
        name: 'CI4',
        kind: 'xy',
        xFormat: 'mean_ci',
        xValues: [5],
        xError: [0.5],
        xErrorUpper: [1.5],
        subcolumnFormat: 'mean_ci_n',
        subcolumnCount: 4,
        series: [{ id: 's1', name: 'S1', subcolumns: [[50], [42], [65], [10]] }],
        exclusions: [],
      };
      const ciDoc = buildXyPlotScene({
        table: ci4Table,
        spec: {
          xAxis: { title: 'X', scale: 'linear', min: 0, max: 10 },
          yAxis: { title: 'Y', scale: 'linear', min: 0, max: 100 },
        },
      });
      const ciYInv = makeYInv(ciDoc);
      const ciYStem = collectNodes(ciDoc, 'error-bars').find(
        (n): n is Extract<SceneNode, { kind: 'line' }> =>
          n.kind === 'line' && n.x1 === n.x2 && !n.dataAttr?.role,
      )!;
      expect(ciYInv(ciYStem.y1)).toBeCloseTo(65, 6);
      expect(ciYInv(ciYStem.y2)).toBeCloseTo(42, 6);
      const ciXBar = collectNodes(ciDoc, 'error-bars').find(
        (n): n is Extract<SceneNode, { kind: 'line' }> =>
          n.kind === 'line' && n.dataAttr?.role === 'x-error-bar',
      )!;
      const box = ciDoc.metadata!.plotBoxMm!;
      const xInv = (mm: number) => ((mm - box.x) / box.width) * 10;
      expect(xInv(ciXBar.x1)).toBeCloseTo(4.5, 6);
      expect(xInv(ciXBar.x2)).toBeCloseTo(6.5, 6);
    });
  });

  // -------------------------------------------------------------------------
  // Bug #12: Survival callout test label, no "HR = NaN", t=0 drop, sub-unit maxTime
  // -------------------------------------------------------------------------
  describe('#12 Survival stat callout, NaN HR guard, t=0 vertical drop & sub-unit maxTime', () => {
    it('labels Gehan-Breslow-Wilcoxon correctly, suppresses NaN HR, draws t=0 drop & sub-unit X', () => {
      const doc = buildSurvivalPlotScene({
        arms: [
          {
            id: 'a1',
            label: 'Fast',
            steps: [
              { time: 0, survival: 0.75, atRisk: 4, events: 1 },
              { time: 0.1, survival: 0.5, atRisk: 3, events: 1 },
              { time: 0.2, survival: 0.25, atRisk: 2, events: 1 },
            ],
          },
        ],
        statCallout: {
          logRankP: 0.0114,
          comparisonTest: 'gehan_breslow_wilcoxon',
          hazardRatio: Number.NaN,
          hrCiLow: Number.NaN,
          hrCiHigh: Number.NaN,
        },
      });
      const svg = renderSceneToSvg(doc);
      expect(svg).toContain('Gehan-Breslow-Wilcoxon');
      expect(svg).not.toContain('Log-rank p');
      expect(svg).not.toContain('HR = NaN');
      expect(svg).not.toContain('NaN');

      // Sub-unit maxTime = 0.2 should NOT be floored to 1
      expect(doc.metadata!.xDomain!.max).toBeLessThanOrEqual(0.25);

      // t=0 vertical drop from 100% to 75%
      const yInv = makeYInv(doc);
      const poly = collectNodes(doc, 'fit-curves').find(
        (n): n is Extract<SceneNode, { kind: 'polyline' }> =>
          n.kind === 'polyline' && n.dataAttr?.role === 'survival-curve',
      )!;
      expect(yInv(poly.points[0]![1])).toBeCloseTo(100, 5);
      expect(yInv(poly.points[1]![1])).toBeCloseTo(75, 5);
    });
  });

  // -------------------------------------------------------------------------
  // Bug #13: PCA Biplot isotropic loading angles & clipped zero-crosshairs
  // -------------------------------------------------------------------------
  describe('#13 PCA Biplot isotropic loading angles & clipped zero-crosshairs', () => {
    it('preserves exact vector angles and omits out-of-box zero-crosshair when zoomed', () => {
      const pcaRes: PcaAnalysisResult = {
        kind: 'pca',
        standardize: true,
        nSamples: 4,
        nVariables: 2,
        variableIds: ['v1', 'v2'],
        variableNames: ['Var1', 'Var2'],
        sampleLabels: ['S1', 'S2', 'S3', 'S4'],
        eigenvalues: [1.5, 0.5],
        varianceExplained: [0.75, 0.25],
        cumulativeVariance: [0.75, 1.0],
        scores: [[1, 0.5], [2, 1.0], [-1, -0.5], [-2, -1.0]],
        loadings: [
          [0.99, 0.01],
          [0.5, 0.01],
        ],
      };
      const doc = buildPcaBiplotScene({ result: pcaRes });
      const vectors = collectNodes(doc, 'fit-curves').filter(
        (n): n is Extract<SceneNode, { kind: 'line' }> =>
          n.kind === 'line' && n.dataAttr?.role === 'pca-loading',
      );
      expect(vectors).toHaveLength(2);
      const angleDeg = (v: Extract<SceneNode, { kind: 'line' }>) =>
        (Math.atan2(-(v.y2 - v.y1), v.x2 - v.x1) * 180) / Math.PI;
      expect(angleDeg(vectors[0]!)).toBeCloseTo((Math.atan2(0.01, 0.99) * 180) / Math.PI, 2);
      expect(angleDeg(vectors[1]!)).toBeCloseTo((Math.atan2(0.01, 0.5) * 180) / Math.PI, 2);

      // Zoomed X axis [1, 3] must NOT draw an unclipped vertical zero crosshair off the left edge
      const zoomedDoc = buildPcaBiplotScene({
        result: pcaRes,
        spec: { xAxis: { title: 'PC1', scale: 'linear', min: 1, max: 3 } },
      });
      const zBox = zoomedDoc.metadata!.plotBoxMm!;
      for (const n of collectNodes(zoomedDoc, 'grid')) {
        if (n.kind === 'line') {
          expect(Math.min(n.x1, n.x2)).toBeGreaterThanOrEqual(zBox.x - 0.1);
        }
      }
    });
  });

  // -------------------------------------------------------------------------
  // Bug #14: NestedTable with non-superplot kind renders cleanly (no blank SVG)
  // -------------------------------------------------------------------------
  describe('#14 NestedTable with non-superplot kind renders cleanly', () => {
    it.each(['column', 'grouped'] as const)(
      'renders non-empty %s plot from NestedTable',
      (kind) => {
        const nested: NestedTable = {
          id: 't-nest',
          name: 'Nested',
          kind: 'nested',
          groups: [
            {
              id: 'ctrl', name: 'Ctrl',
              replicates: [
                { id: 'c1', name: 'D1', batchId: 'Donor 1', values: [10, 11, 12] },
                { id: 'c2', name: 'D2', batchId: 'Donor 2', values: [13, 14, 15] },
              ],
            },
            {
              id: 'trt', name: 'Trt',
              replicates: [
                { id: 't1', name: 'D1', batchId: 'Donor 1', values: [20, 21, 22] },
                { id: 't2', name: 'D2', batchId: 'Donor 2', values: [23, 24, 25] },
              ],
            },
          ],
          exclusions: [],
        };
        const spec = createDefaultPlotSpec({ id: 'p-nest', name: 'P', kind, sourceId: nested.id });
        const doc = buildPlotScene(spec, nested);
        expect(collectNodes(doc, 'axes').length).toBeGreaterThan(0);
        expect(collectNodes(doc, 'data-points').length).toBeGreaterThan(0);
      },
    );
  });

  // -------------------------------------------------------------------------
  // Bugs #15, #16, #17, #18: Headroom annotation alignment, reversed break, reversed brackets, matchedRows lines
  // -------------------------------------------------------------------------
  describe('#15-#18 Headroom annotations, reversed axisBreak, reversed bracket envelope & matchedRows paired lines', () => {
    it('#15 aligns anchorSpace=data annotations after bracket extraTopMm headroom expansion', () => {
      const col: ColumnTable = {
        id: 'c-5g',
        name: '5 Groups',
        kind: 'column',
        columns: [
          { id: 'g1', name: 'G1', values: [10, 12, 11] },
          { id: 'g2', name: 'G2', values: [14, 15, 16] },
          { id: 'g3', name: 'G3', values: [18, 19, 20] },
          { id: 'g4', name: 'G4', values: [22, 23, 24] },
          { id: 'g5', name: 'G5', values: [26, 27, 28] },
        ],
        exclusions: [],
      };
      const doc = buildColumnPlotScene({
        table: col,
        spec: {
          title: 'Five-Group Comparison',
          heightMm: 50,
          yAxis: { title: 'Y', scale: 'linear', min: 0, max: 30 },
          brackets: [
            { id: 'b1', groupAId: 'g1', groupBId: 'g2', labelMode: 'stars', pValue: 0.001, visible: true },
            { id: 'b2', groupAId: 'g1', groupBId: 'g3', labelMode: 'stars', pValue: 0.001, visible: true },
            { id: 'b3', groupAId: 'g1', groupBId: 'g4', labelMode: 'stars', pValue: 0.001, visible: true },
            { id: 'b4', groupAId: 'g1', groupBId: 'g5', labelMode: 'stars', pValue: 0.001, visible: true },
            { id: 'b5', groupAId: 'g2', groupBId: 'g5', labelMode: 'stars', pValue: 0.001, visible: true },
            { id: 'b6', groupAId: 'g3', groupBId: 'g5', labelMode: 'stars', pValue: 0.001, visible: true },
          ],
          annotations: [
            { id: 'ann1', kind: 'text', text: 'Ref10', xMm: 20, yMm: 0, anchorSpace: 'data', yData: 10 },
          ],
        },
      });
      // Confirm headroom actually expanded
      expect(doc.heightMm).toBeGreaterThan(50);
      // Compare data point at y=10 (lowest point in g1) against annotation y
      const g1Pts = collectNodes(doc, 'data-points').filter(
        (n): n is Extract<SceneNode, { kind: 'circle' }> =>
          n.kind === 'circle' && n.dataAttr?.groupId === 'g1',
      );
      const y10Mm = Math.max(...g1Pts.map((p) => p.cy)); // y=10 is lowest value -> largest SVG y
      const ann = collectNodes(doc, 'annotations').find(
        (n): n is Extract<SceneNode, { kind: 'text' }> =>
          n.kind === 'text' && n.dataAttr?.annotationId === 'ann1',
      )!;
      expect(ann.y).toBeCloseTo(y10Mm, 3);
    });

    it('#16 draws non-overlapping axis spines for axisBreak + reverse: true', () => {
      const col: ColumnTable = {
        id: 'c-brk',
        name: 'Break',
        kind: 'column',
        columns: [{ id: 'g1', name: 'G1', values: [5, 10, 90, 95] }],
        exclusions: [],
      };
      const doc = buildColumnPlotScene({
        table: col,
        spec: {
          yAxis: {
            title: 'Y',
            scale: 'linear',
            min: 0,
            max: 100,
            reverse: true,
            axisBreak: { start: 20, end: 80, gapMm: 3 },
          },
        },
      });
      const axes = collectNodes(doc, 'axes');
      const lower = axes.find((n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line' && n.id === 'axis-y-lower')!;
      const upper = axes.find((n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line' && n.id === 'axis-y-upper')!;
      // On reversed Y, lower segment (0..20) is near top (smaller y) and upper segment (80..100) is near bottom (larger y), with gap in between!
      const lowMax = Math.max(lower.y1, lower.y2);
      const upMin = Math.min(upper.y1, upper.y2);
      expect(upMin - lowMax).toBeGreaterThan(1.5);
    });

    it('#17 keeps significance bracket strictly above uppermost error bar on reversed Y-axis', () => {
      const col: ColumnTable = {
        id: 'c-rev',
        name: 'Rev',
        kind: 'column',
        columns: [
          { id: 'g1', name: 'G1', values: [10, 20] },
          { id: 'g2', name: 'G2', values: [50, 60] },
        ],
        exclusions: [],
      };
      const doc = buildColumnPlotScene({
        table: col,
        spec: {
          yAxis: { title: 'Y', scale: 'linear', reverse: true },
          brackets: [
            { id: 'b1', groupAId: 'g1', groupBId: 'g2', labelMode: 'stars', pValue: 0.005, visible: true },
          ],
        },
      });
      const errLines = collectNodes(doc, 'error-bars').filter(
        (n): n is Extract<SceneNode, { kind: 'line' }> => n.kind === 'line',
      );
      const minErrY = Math.min(...errLines.flatMap((l) => [l.y1, l.y2]));
      const brkPoly = collectNodes(doc, 'brackets').find(
        (n): n is Extract<SceneNode, { kind: 'polyline' }> => n.kind === 'polyline',
      )!;
      const bracketFootY = Math.max(...brkPoly.points.map(([, y]) => y));
      expect(bracketFootY).toBeLessThan(minErrY);
    });

    it('#18 connects matchedRows paired lines to exact beeswarmed point coordinates', () => {
      const col: ColumnTable = {
        id: 'c-pair',
        name: 'Paired',
        kind: 'column',
        matchedRows: true,
        columns: [
          { id: 'g1', name: 'Pre', values: [10, 10, 10, 10] },
          { id: 'g2', name: 'Post', values: [20, 20, 20, 20] },
        ],
        exclusions: [],
      };
      const doc = buildColumnPlotScene({
        table: col,
        spec: { representation: 'points_mean_sd' },
      });
      const markerCenter = (n: SceneNode): { x: number; y: number } => {
        if (n.kind === 'circle') return { x: n.cx, y: n.cy };
        if (n.kind === 'rect') return { x: n.x + n.width / 2, y: n.y + n.height / 2 };
        throw new Error('unexpected marker kind ' + n.kind);
      };
      const g1Pts = collectNodes(doc, 'data-points')
        .filter((n) => n.dataAttr?.role === 'data-point' && n.dataAttr?.groupId === 'g1')
        .map(markerCenter);
      const g2Pts = collectNodes(doc, 'data-points')
        .filter((n) => n.dataAttr?.role === 'data-point' && n.dataAttr?.groupId === 'g2')
        .map(markerCenter);
      const lines = collectNodes(doc, 'fit-curves').filter(
        (n): n is Extract<SceneNode, { kind: 'polyline' }> =>
          n.kind === 'polyline' && n.dataAttr?.role === 'paired-line',
      );
      expect(lines).toHaveLength(4);
      // Confirm points actually beeswarmed (distinct x values) AND every paired line connects exact (x, y)
      const uniqueX = new Set(g1Pts.map((p) => p.x.toFixed(3)));
      expect(uniqueX.size).toBeGreaterThan(1);
      for (let i = 0; i < 4; i++) {
        expect(lines[i]!.points[0]![0]).toBeCloseTo(g1Pts[i]!.x, 6);
        expect(lines[i]!.points[0]![1]).toBeCloseTo(g1Pts[i]!.y, 6);
        expect(lines[i]!.points[1]![0]).toBeCloseTo(g2Pts[i]!.x, 6);
        expect(lines[i]!.points[1]![1]).toBeCloseTo(g2Pts[i]!.y, 6);
      }
    });
  });

  // -------------------------------------------------------------------------
  // Bug #19: Wire all dropped PlotSpec options
  // -------------------------------------------------------------------------
  describe('#19 Wired PlotSpec options (legend.visible, superplot opts, tickStep, includeZero, contingency yAxis)', () => {
    it('hides legend when legend.visible=false on Survival and PartsOfWhole', () => {
      const survTable: SurvivalTable = {
        id: 'ts', name: 'S', kind: 'survival',
        arms: [{ id: 'a1', name: 'A', times: [1, 2, 3], status: [1, 0, 1] }],
        exclusions: [],
      };
      const survSpec = createDefaultPlotSpec({ id: 'ps', name: 'PS', kind: 'survival', sourceId: 'ts' });
      survSpec.legend.visible = false;
      const survDoc = buildPlotScene(survSpec, survTable);
      expect(collectNodes(survDoc, 'legend')).toHaveLength(0);

      const powTable: PartsOfWholeTable = {
        id: 'tp', name: 'P', kind: 'parts_of_whole',
        slices: [{ id: 's1', label: 'A', value: 60 }, { id: 's2', label: 'B', value: 40 }],
        exclusions: [],
      };
      const powSpec = createDefaultPlotSpec({ id: 'pp', name: 'PP', kind: 'parts_of_whole', sourceId: 'tp' });
      powSpec.legend.visible = false;
      const powDoc = buildPlotScene(powSpec, powTable);
      expect(collectNodes(powDoc, 'legend')).toHaveLength(0);
    });

    it('wires superplot showTechDots, colorBy, errorBar iqr/range, referenceLines, annotations & bottom_left legend', () => {
      const nested: NestedTable = {
        id: 'tn', name: 'N', kind: 'nested',
        groups: [
          {
            id: 'g1', name: 'Ctrl',
            replicates: [
              { id: 'r1', name: 'D1', batchId: 'D1', values: [1, 1, 2] },
              { id: 'r2', name: 'D2', batchId: 'D2', values: [1, 1, 2] },
              { id: 'r3', name: 'D3', batchId: 'D3', values: [9, 10, 11] },
            ],
          },
          {
            id: 'g2', name: 'Trt',
            replicates: [
              { id: 'r4', name: 'D1', batchId: 'D1', values: [20, 21, 22] },
              { id: 'r5', name: 'D2', batchId: 'D2', values: [23, 24, 25] },
              { id: 'r6', name: 'D3', batchId: 'D3', values: [26, 27, 28] },
            ],
          },
        ],
        exclusions: [],
      };
      const spec = createDefaultPlotSpec({ id: 'psp', name: 'SP', kind: 'superplot', sourceId: 'tn', errorBar: 'range' });
      spec.superplot = {
        showTechDots: false,
        techDotOpacity: 0.3,
        techDotSizePt: 2.5,
        bioMeanSizePt: 6,
        colorBy: 'group',
        showConnectingLines: false,
      };
      spec.legend = { visible: true, position: 'bottom_left', frame: false };
      spec.referenceLines = [{ id: 'rl1', axis: 'y', value: 15, label: 'Cut' }];
      spec.annotations = [{ id: 'a1', kind: 'text', text: 'Note', xMm: 20, yMm: 20 }];

      const doc = buildPlotScene(spec, nested);
      const techDots = collectNodes(doc, 'data-points').filter(
        (n) => n.dataAttr?.role === 'technical-point',
      );
      expect(techDots).toHaveLength(0);
      const refLines = collectNodes(doc, 'grid').filter(
        (n) => n.dataAttr?.role === 'reference-line',
      );
      expect(refLines).toHaveLength(1);
      const anns = collectNodes(doc, 'annotations').filter(
        (n) => n.dataAttr?.annotationId === 'a1',
      );
      expect(anns).toHaveLength(1);
      // Legend positioned in bottom-left (yMm > box.y + box.height / 2)
      const box = doc.metadata!.plotBoxMm!;
      const legGrp = collectNodes(doc, 'legend').find((n) => n.kind === 'group')!;
      expect(Number(legGrp.dataAttr?.yMm)).toBeGreaterThan(box.y + box.height / 2);
      // Bio markers colored by group (all 3 in Ctrl share identical fill color!)
      const ctrlBio = collectNodes(doc, 'data-points').filter(
        (n) => n.dataAttr?.role === 'bio-replicate-mean' && n.dataAttr?.condition === 'Ctrl',
      );
      expect(new Set(ctrlBio.map((n) => n.fill)).size).toBe(1);
    });

    it('honors AxisSpec.tickStep, includeZero with explicit min/max, and Contingency spec.yAxis + legend.offsetMm', () => {
      const col: ColumnTable = {
        id: 'c-step', name: 'Step', kind: 'column',
        columns: [{ id: 'g1', name: 'G1', values: [10, 50, 90] }],
        exclusions: [],
      };
      const stepDoc = buildColumnPlotScene({
        table: col,
        spec: { yAxis: { title: 'Y', scale: 'linear', min: 0, max: 100, tickStep: 20 } },
      });
      const yTickLabels = collectNodes(stepDoc, 'axes')
        .filter((n): n is Extract<SceneNode, { kind: 'text' }> => n.kind === 'text' && n.textAnchor === 'end')
        .map((t) => t.text);
      expect(yTickLabels).toEqual(['0', '20', '40', '60', '80', '100']);

      // includeZero: true with explicit min: 10, max: 12 yields multiple nice ticks (not just [10]!)
      const m = createAxisMapper(10, 12, 50, 10, { includeZero: true, min: 10, max: 12 });
      expect(m.ticks.length).toBeGreaterThanOrEqual(3);

      // Contingency honors spec.yAxis (min/max/showGrid/reverse) and legend.offsetMm
      const cont: ContingencyTable = {
        id: 'tc', name: 'C', kind: 'contingency',
        rowLabels: ['R1'],
        columns: [{ id: 'c1', name: 'A', counts: [30] }, { id: 'c2', name: 'B', counts: [50] }],
        exclusions: [],
      };
      const contDoc = buildContingencyPlotScene(cont, {
        yAxis: { title: 'Y', scale: 'linear', min: 0, max: 100, showGrid: true, reverse: true },
        legend: { visible: true, position: 'top_right', offsetMm: { x: 25, y: 12 } },
      });
      expect(contDoc.metadata!.yDomain!.max).toBe(100);
      expect(contDoc.metadata!.yDomain!.reverse).toBe(true);
      expect(collectNodes(contDoc, 'grid').length).toBeGreaterThan(0);
      const contLeg = collectNodes(contDoc, 'legend').find((n) => n.kind === 'group')!;
      expect(Number(contLeg.dataAttr?.xMm)).toBeCloseTo(25, 1);
      expect(Number(contLeg.dataAttr?.yMm)).toBeCloseTo(12, 1);
    });
  });
});
