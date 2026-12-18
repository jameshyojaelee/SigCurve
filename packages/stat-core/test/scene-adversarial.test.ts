import { describe, expect, it } from 'vitest';
import {
  PlotSpecSchema,
  buildColumnPlotScene,
  buildGroupedPlotScene,
  buildPartsOfWholeScene,
  buildPcaBiplotScene,
  buildPlotScene,
  buildRocPlotScene,
  buildSuperPlotScene,
  buildSurvivalPlotScene,
  buildXyPlotScene,
  computeNiceLinearTicks,
  createAxisMapper,
  createDefaultPlotSpec,
  createMarkerNode,
  estimateTextWidthMm,
  evaluateWorkspace,
  layoutSignificanceBrackets,
  renderSceneToSvg,
  type ColumnTable,
  type GroupedTable,
  type OneWayAnovaResult,
  type PartsOfWholeTable,
  type PcaAnalysisResult,
  type RocAnalysisResult,
  type SceneDocument,
  type SceneGroupNode,
  type SceneNode,
  type ScenePathNode,
  type ScenePolylineNode,
  type SceneRectNode,
  type SceneTextNode,
  type TwoSampleTestResult,
  type XYTable,
} from '../src/index.js';
import { auditPublicationSvg, exportSceneToSvg } from '../../stat-data/src/export/svg.js';
import { BUILTIN_FIXTURES } from '../../stat-data/src/fixtures/fixtures.js';

function collectAllNodes(doc: SceneDocument, layerId?: string): SceneNode[] {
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
  return collectAllNodes(doc, layerId).filter((n): n is SceneTextNode => n.kind === 'text');
}

describe('Adversarial SVG Geometry & Publication Aesthetics Regression Suite', () => {
  // -------------------------------------------------------------------------
  // Fix 1: Invisible white-on-white 'plus' / 'cross' markers
  // -------------------------------------------------------------------------
  describe('1. Visible plus/cross markers (never white-on-white)', () => {
    it('strokes plus and cross markers with style.fill instead of white halo style.stroke', () => {
      for (const shape of ['plus', 'cross'] as const) {
        const node = createMarkerNode(shape, 25, 25, 0.8, {
          fill: '#0072B2',
          fillOpacity: 0.9,
          stroke: '#FFFFFF',
          strokeWidth: 0.16,
        }) as ScenePathNode;
        expect(node.kind).toBe('path');
        expect(node.fill).toBe('none');
        expect(node.stroke).toBe('#0072B2');
        expect(node.strokeWidth).toBeGreaterThanOrEqual(0.35);
      }
    });

    it('preserves muted stroke on excluded-point crosses when no fill is provided', () => {
      const node = createMarkerNode('cross', 10, 10, 0.6, {
        stroke: '#62626B',
        strokeWidth: 0.22,
        strokeOpacity: 0.68,
      }) as ScenePathNode;
      expect(node.fill).toBe('none');
      expect(node.stroke).toBe('#62626B');
    });

    it('renders 7-series Column & XY plots with zero invisible white-on-white markers', () => {
      const colTable: ColumnTable = {
        id: 'tbl-7col',
        name: '7-Series Assay',
        kind: 'column',
        exclusions: [],
        yTitle: 'Absorbance (450 nm)',
        columns: Array.from({ length: 7 }, (_, i) => ({
          id: `c${i + 1}`,
          name: `Grp ${i + 1}`,
          values: [0.5 + i * 0.2, 0.6 + i * 0.2, 0.55 + i * 0.2],
        })),
      };

      for (const widthMm of [57, 89, 115]) {
        const scene = buildColumnPlotScene({
          table: colTable,
          spec: { ...createDefaultPlotSpec({ id: 'p', name: '7col', kind: 'column', sourceId: colTable.id }), widthMm, heightMm: 60 },
        });
        const svg = exportSceneToSvg(scene);
        const audit = auditPublicationSvg(svg);
        expect(audit.invisibleMarkerCount).toBe(0);
        expect(audit.valid).toBe(true);
        // 6th (index 5 = 'plus') and 7th (index 6 = 'cross') groups produce colored path nodes
        const paths = collectAllNodes(scene, 'data-points').filter(
          (n): n is ScenePathNode => n.kind === 'path',
        );
        expect(paths.length).toBeGreaterThanOrEqual(6);
        for (const p of paths) {
          expect(p.stroke?.toUpperCase()).not.toBe('#FFFFFF');
          expect(p.strokeWidth).toBeGreaterThanOrEqual(0.35);
        }
      }
    });
  });

  // -------------------------------------------------------------------------
  // Fix 2: Un-fitted XY trace polylines (TapeStation / Seahorse OCR)
  // -------------------------------------------------------------------------
  describe('2. Un-fitted XY trace polylines', () => {
    it('emits sorted (x, meanY) polyline on layer-fit-curves when lineStyle !== none and no fit exists', () => {
      const xyTable: XYTable = {
        id: 'tbl-trace',
        name: 'TapeStation Electropherogram',
        kind: 'xy',
        subcolumnFormat: 'replicates',
        exclusions: [],
        xTitle: 'Size',
        xUnits: 'bp',
        yTitle: 'FU',
        // Intentionally unsorted X to verify sorting
        xValues: [300, 100, 500, 200, 400],
        series: [
          { id: 's1', name: 'Sample A', subcolumns: [[80, 10, 15, 45, 30], [84, 12, 17, 47, 32]] },
          { id: 's2', name: 'Sample B', subcolumns: [[20, 5, 10, 12, 18]] },
        ],
      };

      const spec = {
        ...createDefaultPlotSpec({ id: 'p-trace', name: 'Trace', kind: 'xy', sourceId: xyTable.id }),
        seriesStyles: [
          { seriesId: 's1', lineStyle: 'solid' as const, lineWidthPt: 1.2 },
          { seriesId: 's2', lineStyle: 'none' as const },
        ],
      };

      const scene = buildXyPlotScene({ table: xyTable, spec, fits: [] });
      const traceLines = collectAllNodes(scene, 'fit-curves').filter(
        (n): n is ScenePolylineNode => n.kind === 'polyline' && n.dataAttr?.role === 'xy-trace',
      );
      expect(traceLines).toHaveLength(1);
      expect(traceLines[0].dataAttr?.seriesId).toBe('s1');
      expect(traceLines[0].points).toHaveLength(5);
      // X coordinates must be strictly ascending (sorted by x)
      for (let i = 1; i < traceLines[0].points.length; i++) {
        expect(traceLines[0].points[i][0]).toBeGreaterThan(traceLines[0].points[i - 1][0]);
      }
      expect(auditPublicationSvg(exportSceneToSvg(scene)).valid).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Fix 3: defaultBracketLabelMode for auto-generated brackets
  // -------------------------------------------------------------------------
  describe('3. defaultBracketLabelMode honored on auto-generated brackets', () => {
    const colTable: ColumnTable = {
      id: 'tbl-anova',
      name: 'Cytokine Assay',
      kind: 'column',
      exclusions: [],
      columns: [
        { id: 'ctrl', name: 'Control', values: [10, 11, 12, 10.5] },
        { id: 'drug', name: 'Drug', values: [24, 26, 25, 27] },
      ],
    };

    const twoSampleRes: TwoSampleTestResult = {
      kind: 'two_sample_test',
      method: 'welch_t',
      groupAId: 'ctrl',
      groupBId: 'drug',
      groupAName: 'Control',
      groupBName: 'Drug',
      nA: 4,
      nB: 4,
      meanA: 10.875,
      meanB: 25.5,
      sdA: 0.85,
      sdB: 1.29,
      difference: 14.625,
      ciLower: 12.8,
      ciUpper: 16.4,
      statistic: 18.9,
      df: 5.2,
      pValue: 0.00023,
      effectSize: { name: 'Hedges g', value: 11.4 },
    };

    it('validates defaultBracketLabelMode in PlotSpecSchema and applies stars / exact_p / both', () => {
      for (const mode of ['stars', 'exact_p', 'both'] as const) {
        const spec = {
          ...createDefaultPlotSpec({ id: `p-${mode}`, name: 'Test', kind: 'column', sourceId: colTable.id }),
          autoBrackets: true,
          defaultBracketLabelMode: mode,
          brackets: [],
        };
        expect(PlotSpecSchema.safeParse(spec).success).toBe(true);

        const scene = buildPlotScene(spec, colTable, [twoSampleRes]);
        const bracketTexts = getTexts(scene, 'brackets').map((t) => t.text);
        expect(bracketTexts).toHaveLength(1);
        if (mode === 'stars') {
          expect(bracketTexts[0]).toBe('***');
        } else if (mode === 'exact_p') {
          expect(bracketTexts[0]).toContain('p =');
          expect(bracketTexts[0]).not.toContain('***');
        } else {
          expect(bracketTexts[0]).toContain('***');
          expect(bracketTexts[0]).toContain('p =');
        }
      }
    });
  });

  // -------------------------------------------------------------------------
  // Fix 4: ROC legend bottom_right + wrapping + ViewBox clamping + outside_right + parts_of_whole
  // -------------------------------------------------------------------------
  describe('4. ROC legend, outside_right dynamic margin & ViewBox clamping', () => {
    const rocResult: RocAnalysisResult = {
      kind: 'roc',
      seMethod: 'delong',
      curves: [
        {
          id: 'c1',
          name: 'Serum High-Sensitivity Cardiac Troponin-I Diagnostic Biomarker Panel',
          auc: 0.914,
          se: 0.032,
          ciLower: 0.851,
          ciUpper: 0.977,
          pValueVsHalf: 0.0001,
          optimalCutoff: { threshold: 14.2, sensitivity: 0.88, specificity: 0.86, youdenJ: 0.74 },
          points: [
            { threshold: 100, fpr: 0, sensitivity: 0, specificity: 1 },
            { threshold: 25, fpr: 0.08, sensitivity: 0.72, specificity: 0.92 },
            { threshold: 14.2, fpr: 0.14, sensitivity: 0.88, specificity: 0.86 },
            { threshold: 5, fpr: 0.4, sensitivity: 0.96, specificity: 0.6 },
            { threshold: 0, fpr: 1, sensitivity: 1, specificity: 0 },
          ],
        },
      ],
    };

    it('defaults ROC PlotSpec legend to bottom_right and never overflows viewBox at 57, 85, or 89 mm', () => {
      const defSpec = createDefaultPlotSpec({ id: 'roc', name: 'ROC', kind: 'roc', sourceId: 't' });
      expect(defSpec.legend.position).toBe('bottom_right');

      for (const [widthMm, heightMm] of [
        [57, 50],
        [85, 75],
        [89, 72],
      ]) {
        const scene = buildRocPlotScene({
          result: rocResult,
          spec: { ...defSpec, title: 'Biomarker Diagnostic Performance', widthMm, heightMm },
        });
        const svg = exportSceneToSvg(scene);
        const audit = auditPublicationSvg(svg);
        expect(audit.viewBoxOverflowCount).toBe(0);
        expect(audit.valid).toBe(true);

        const legGroup = collectAllNodes(scene, 'legend').find(
          (n): n is SceneGroupNode => n.kind === 'group' && n.id === 'plot-legend',
        );
        expect(legGroup).toBeDefined();
        const lx = Number(legGroup?.dataAttr?.xMm);
        const ly = Number(legGroup?.dataAttr?.yMm);
        const legTexts = getTexts(scene, 'legend');
        expect(legTexts.length).toBeGreaterThanOrEqual(2);
        const box = scene.metadata!.plotBoxMm!;
        expect(lx).toBeGreaterThanOrEqual(box.x);
        const maxLegY = Math.max(...legTexts.map((t) => t.y));
        expect(maxLegY).toBeGreaterThan(box.y + box.height * 0.75); // anchored in bottom-right
      }
    });

    it('clamps hardcoded out-of-bounds offsetMm (Seahorse 57mm regression) and sizes outside_right dynamically', () => {
      const xyTable: XYTable = {
        id: 'tbl-sea',
        name: 'Seahorse OCR',
        kind: 'xy',
        subcolumnFormat: 'replicates',
        exclusions: [],
        xTitle: 'Time',
        xUnits: 'min',
        yTitle: 'OCR (pmol/min)',
        xValues: [0, 10, 20, 30, 40, 50, 60],
        series: [
          { id: 's1', name: 'WT Vehicle Control Group', subcolumns: [[120, 118, 45, 42, 165, 160, 20]] },
          { id: 's2', name: 'KO + Inhibitor 10 µM', subcolumns: [[95, 92, 38, 35, 110, 108, 18]] },
        ],
      };

      // Hardcoded offsetMm.x = 63.5 on a 57 mm panel
      const clampedScene = buildXyPlotScene({
        table: xyTable,
        spec: {
          ...createDefaultPlotSpec({ id: 'p-sea', name: 'Seahorse', kind: 'xy', sourceId: xyTable.id }),
          widthMm: 57,
          heightMm: 45,
          legend: { visible: true, position: 'top_right', offsetMm: { x: 63.5, y: 12 }, frame: true },
        },
      });
      const clampedAudit = auditPublicationSvg(exportSceneToSvg(clampedScene));
      expect(clampedAudit.viewBoxOverflowCount).toBe(0);
      expect(clampedAudit.valid).toBe(true);

      // outside_right at 57, 89, 115 mm
      for (const widthMm of [57, 89, 115]) {
        const outScene = buildXyPlotScene({
          table: xyTable,
          spec: {
            ...createDefaultPlotSpec({ id: 'p-out', name: 'BMG', kind: 'xy', sourceId: xyTable.id }),
            widthMm,
            heightMm: 58,
            legend: { visible: true, position: 'outside_right', frame: false },
          },
        });
        const outAudit = auditPublicationSvg(exportSceneToSvg(outScene));
        expect(outAudit.viewBoxOverflowCount).toBe(0);
        expect(outAudit.valid).toBe(true);
      }
    });

    it('shrinks Parts-of-Whole donut dynamically so legend never clips right at 57 mm and 89 mm', () => {
      const powTable: PartsOfWholeTable = {
        id: 'tbl-pow',
        name: 'Immune Cell Subset Composition',
        kind: 'parts_of_whole',
        exclusions: [],
        slices: [
          { id: 'sl1', label: 'CD4+ Naive T Cells', value: 38.2 },
          { id: 'sl2', label: 'CD8+ Cytotoxic T Cells', value: 27.4 },
          { id: 'sl3', label: 'Regulatory T Cells (Treg)', value: 14.8 },
          { id: 'sl4', label: 'Natural Killer Cells', value: 19.6 },
        ],
      };
      for (const [widthMm, heightMm] of [
        [57, 45],
        [89, 65],
      ]) {
        const scene = buildPartsOfWholeScene(powTable, { title: powTable.name, widthMm, heightMm });
        const audit = auditPublicationSvg(exportSceneToSvg(scene));
        expect(audit.viewBoxOverflowCount).toBe(0);
        expect(audit.valid).toBe(true);
      }
    });

    it('caps high-series-count legends (24 & 96 series) to viewBox height with a "+ N more" summary row', () => {
      for (const nSeries of [24, 96]) {
        const xyTable: XYTable = {
          id: `tbl-plate-${nSeries}`,
          name: `${nSeries}-Series Plate`,
          kind: 'xy',
          subcolumnFormat: 'replicates',
          exclusions: [],
          xTitle: 'Time',
          xUnits: 'h',
          yTitle: 'OD600',
          xValues: [0, 2, 4, 6],
          series: Array.from({ length: nSeries }, (_, i) => ({
            id: `s${i + 1}`,
            name: `Col ${i + 1}`,
            subcolumns: [[0.1, 0.2 + i * 0.005, 0.4 + i * 0.005, 0.7 + i * 0.005]],
          })),
        };
        for (const position of ['outside_right', 'top_right'] as const) {
          const scene = buildXyPlotScene({
            table: xyTable,
            spec: {
              ...createDefaultPlotSpec({ id: `p-${nSeries}`, name: 'Plate', kind: 'xy', sourceId: xyTable.id }),
              widthMm: 115,
              heightMm: 68,
              legend: { visible: true, position, frame: true },
            },
          });
          const svg = exportSceneToSvg(scene);
          const audit = auditPublicationSvg(svg);
          expect(audit.viewBoxOverflowCount).toBe(0);
          expect(audit.invisibleMarkerCount).toBe(0);
          expect(audit.valid).toBe(true);
          const legTexts = getTexts(scene, 'legend').map((t) => t.text);
          expect(legTexts.some((t) => /^\+\s+\d+\s+more$/.test(t))).toBe(true);
        }
      }
    });
  });

  // -------------------------------------------------------------------------
  // Fix 5: Stacked significance bracket collapse at 57 mm
  // -------------------------------------------------------------------------
  describe('5. Stacked significance brackets remain strictly separated at 57 mm', () => {
    it('never collapses overlapping tiers onto identical minTopY in layoutSignificanceBrackets', () => {
      const placed = layoutSignificanceBrackets(
        [
          { id: 'b1', x1Mm: 18, x2Mm: 30, dataTopYMm: 15, pValue: 0.00959, labelStyle: 'exact_p' },
          { id: 'b2', x1Mm: 18, x2Mm: 42, dataTopYMm: 15, pValue: 6.14e-8, labelStyle: 'exact_p' },
          { id: 'b3', x1Mm: 18, x2Mm: 52, dataTopYMm: 15, pValue: 1.2e-9, labelStyle: 'exact_p' },
        ],
        { minTopYMm: 9.7 },
      );
      expect(placed).toHaveLength(3);
      for (let i = 0; i < placed.length; i++) {
        for (let j = i + 1; j < placed.length; j++) {
          expect(Math.abs(placed[i].yMm - placed[j].yMm)).toBeGreaterThanOrEqual(3.0);
        }
      }
    });

    it('allocates headroom in 57×42 mm column plots so 3 stacked ANOVA brackets stay separated', () => {
      const colTable: ColumnTable = {
        id: 'tbl-qpcr',
        name: 'qPCR Fold Change',
        kind: 'column',
        exclusions: [],
        yTitle: 'Fold Change',
        columns: [
          { id: 'g1', name: 'Ctrl', values: [1.0, 1.1, 0.9, 1.05] },
          { id: 'g2', name: 'Low', values: [3.2, 3.5, 3.0, 3.4] },
          { id: 'g3', name: 'Mid', values: [6.8, 7.1, 6.5, 7.0] },
          { id: 'g4', name: 'High', values: [11.2, 11.8, 10.9, 11.5] },
        ],
      };
      const anovaRes: OneWayAnovaResult = {
        kind: 'one_way_anova',
        method: 'ordinary',
        fStatistic: 95.4,
        dfBetween: 3,
        dfWithin: 12,
        pValue: 1e-8,
        rSquared: 0.96,
        etaSquared: 0.96,
        omegaSquared: 0.95,
        groups: [],
        postHoc: {
          method: 'tukey',
          family: 'all_pairs',
          comparisons: [
            { id: 'c12', groupAId: 'g1', groupBId: 'g2', groupAName: 'Ctrl', groupBName: 'Low', meanDiff: 2.2, se: 0.3, ciLower: 1.3, ciUpper: 3.1, adjustedPValue: 0.00959, significant: true },
            { id: 'c13', groupAId: 'g1', groupBId: 'g3', groupAName: 'Ctrl', groupBName: 'Mid', meanDiff: 5.8, se: 0.3, ciLower: 4.9, ciUpper: 6.7, adjustedPValue: 6.14e-8, significant: true },
            { id: 'c14', groupAId: 'g1', groupBId: 'g4', groupAName: 'Ctrl', groupBName: 'High', meanDiff: 10.3, se: 0.3, ciLower: 9.4, ciUpper: 11.2, adjustedPValue: 1.1e-10, significant: true },
          ],
        },
      };

      const scene = buildColumnPlotScene({
        table: colTable,
        spec: {
          ...createDefaultPlotSpec({ id: 'p-qpcr', name: 'qPCR', kind: 'column', sourceId: colTable.id }),
          title: 'Target Expression',
          widthMm: 57,
          heightMm: 42,
        },
        analyses: [anovaRes],
      });
      const bracketGroups = collectAllNodes(scene, 'brackets').filter(
        (n): n is SceneGroupNode => n.kind === 'group' && n.dataAttr?.role === 'significance-bracket',
      );
      expect(bracketGroups).toHaveLength(3);
      const ys = bracketGroups.map((g) => Number(g.dataAttr?.yMm)).sort((a, b) => a - b);
      expect(ys[1] - ys[0]).toBeGreaterThanOrEqual(3.0);
      expect(ys[2] - ys[1]).toBeGreaterThanOrEqual(3.0);
    });
  });

  // -------------------------------------------------------------------------
  // Fix 6: Categorical X-axis tick collisions (Column, Grouped, SuperPlot)
  // -------------------------------------------------------------------------
  describe('6. Auto-rotate categorical X-axis labels at -35° across Column, Grouped & SuperPlot', () => {
    it('auto-rotates colliding labels in buildColumnPlotScene, buildGroupedPlotScene, and buildSuperPlotScene', () => {
      const longLabels = ['Vehicle Control', 'Compound X (1 µM)', 'Compound X (10 µM)', 'Compound X (100 µM)'];

      // Column at 89 mm
      const colScene = buildColumnPlotScene({
        table: {
          id: 'tc',
          name: 'Lineages',
          kind: 'column',
          exclusions: [],
          columns: longLabels.map((name, i) => ({ id: `c${i}`, name, values: [10 + i, 12 + i, 11 + i] })),
        },
        spec: { ...createDefaultPlotSpec({ id: 'pc', name: 'c', kind: 'column', sourceId: 'tc' }), widthMm: 89, heightMm: 65 },
      });
      const colTicks = getTexts(colScene, 'axes').filter((t) => longLabels.includes(t.text));
      expect(colTicks).toHaveLength(4);
      for (const t of colTicks) expect(t.rotateDeg).toBe(-35);

      // Grouped at 89 mm
      const grpTable: GroupedTable = {
        id: 'tg',
        name: 'Grouped',
        kind: 'grouped',
        subcolumnFormat: 'replicates',
        rowFactorName: 'Treatment',
        columnFactorName: 'Genotype',
        rowLabels: longLabels,
        exclusions: [],
        groups: [
          { id: 'wt', name: 'WT', subcolumns: [[10, 15, 20, 25], [11, 14, 19, 24]] },
          { id: 'ko', name: 'KO', subcolumns: [[9, 12, 14, 16], [10, 11, 13, 15]] },
        ],
      };
      const grpScene = buildGroupedPlotScene({
        table: grpTable,
        spec: { ...createDefaultPlotSpec({ id: 'pg', name: 'g', kind: 'grouped', sourceId: 'tg' }), widthMm: 89, heightMm: 65 },
      });
      const grpTicks = getTexts(grpScene, 'axes').filter((t) => longLabels.includes(t.text));
      expect(grpTicks).toHaveLength(4);
      for (const t of grpTicks) expect(t.rotateDeg).toBe(-35);

      // SuperPlot at 57 mm & 89 mm
      const spScene = buildSuperPlotScene({
        title: 'Nested SuperPlot',
        widthMm: 89,
        heightMm: 65,
        conditions: longLabels.map((label, i) => ({
          id: `cond${i}`,
          label,
          replicates: [
            { id: 'd1', label: 'Donor 1', values: [10 + i * 3, 11 + i * 3, 12 + i * 3] },
            { id: 'd2', label: 'Donor 2', values: [12 + i * 3, 13 + i * 3, 14 + i * 3] },
          ],
        })),
      });
      const spTicks = getTexts(spScene, 'axes').filter((t) => longLabels.includes(t.text));
      expect(spTicks).toHaveLength(4);
      for (const t of spTicks) expect(t.rotateDeg).toBe(-35);

      expect(auditPublicationSvg(exportSceneToSvg(colScene)).valid).toBe(true);
      expect(auditPublicationSvg(exportSceneToSvg(grpScene)).valid).toBe(true);
      expect(auditPublicationSvg(exportSceneToSvg(spScene)).valid).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Fix 7: Survival risk table clipping at 57×42 mm & wrapped/backplated HR callout
  // -------------------------------------------------------------------------
  describe('7. Survival risk table at 57×42 mm & HR callout wrapping/backplate', () => {
    const arms = [
      {
        id: 'ctrl',
        label: 'Control',
        steps: [
          { time: 0, survival: 1, atRisk: 25 },
          { time: 15, survival: 0.72, atRisk: 18, events: 7 },
          { time: 30, survival: 0.44, atRisk: 11, events: 7 },
          { time: 45, survival: 0.2, atRisk: 5, events: 6 },
        ],
      },
      {
        id: 'tx',
        label: 'Therapy',
        steps: [
          { time: 0, survival: 1, atRisk: 25 },
          { time: 15, survival: 0.92, atRisk: 23, events: 2 },
          { time: 30, survival: 0.76, atRisk: 19, events: 4 },
          { time: 45, survival: 0.64, atRisk: 16, events: 3 },
        ],
      },
    ];

    it('keeps all risk table rows inside 57×42 mm viewBox and wraps/backplates HR callout within box.width', () => {
      const scene = buildSurvivalPlotScene({
        title: 'Overall Survival',
        widthMm: 57,
        heightMm: 42,
        arms,
        showRiskTable: true,
        statCallout: { logRankP: 0.0012, hazardRatio: 0.42, hrCiLow: 0.21, hrCiHigh: 0.84 },
      });

      const riskTexts = getTexts(scene, 'annotations').filter(
        (t) => t.dataAttr?.role === 'risk-table-arm' || t.dataAttr?.role === 'risk-table-cell',
      );
      expect(riskTexts.length).toBeGreaterThan(0);
      for (const rt of riskTexts) {
        expect(rt.y).toBeLessThanOrEqual(scene.heightMm - 0.5);
      }

      // Callout has backplate rect and every callout text fits within box.width
      const bg = collectAllNodes(scene, 'annotations').find(
        (n): n is SceneRectNode => n.kind === 'rect' && n.dataAttr?.role === 'survival-stat-callout-bg',
      );
      expect(bg).toBeDefined();
      const box = scene.metadata!.plotBoxMm!;
      expect(bg!.x).toBeGreaterThanOrEqual(box.x);
      expect(bg!.x + bg!.width).toBeLessThanOrEqual(box.x + box.width);

      const audit = auditPublicationSvg(exportSceneToSvg(scene));
      expect(audit.viewBoxOverflowCount).toBe(0);
      expect(audit.valid).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Fix 8: Plot titles, rotated Y-titles, vertical ref-line staggering & PCA loading repulsion
  // -------------------------------------------------------------------------
  describe('8. Plot titles, rotated Y-titles, staggered X-ref labels & PCA loading repulsion', () => {
    it('fits long title & rotated Y-title cleanly inside 57×42 mm without overflow', () => {
      const scene = buildColumnPlotScene({
        table: {
          id: 't-long',
          name: 'Long Titles',
          kind: 'column',
          exclusions: [],
          yTitle: 'Relative Normalized Expression (2⁻ΔΔCt)',
          columns: [
            { id: 'a', name: 'Ctrl', values: [1, 1.2, 0.9] },
            { id: 'b', name: 'Treat', values: [5, 5.4, 4.8] },
          ],
        },
        spec: {
          ...createDefaultPlotSpec({ id: 'p-long', name: 'Long', kind: 'column', sourceId: 't-long' }),
          title: 'QuantStudio RT-qPCR Normalized Target Gene Expression Across Conditions',
          widthMm: 57,
          heightMm: 42,
        },
      });
      const svg = exportSceneToSvg(scene);
      const audit = auditPublicationSvg(svg);
      expect(audit.viewBoxOverflowCount).toBe(0);
      expect(audit.valid).toBe(true);

      const titleNodes = getTexts(scene, 'annotations').filter((t) => t.dataAttr?.role === 'plot-title');
      expect(titleNodes.length).toBeGreaterThanOrEqual(1);
      for (const tn of titleNodes) {
        expect(tn.x).toBeCloseTo(57 / 2, 1);
      }
    });

    it('staggers colliding vertical X-reference line labels (Oligomycin / FCCP / Rotenone) at 57 mm', () => {
      const xyTable: XYTable = {
        id: 't-ref',
        name: 'Seahorse Mito Stress',
        kind: 'xy',
        subcolumnFormat: 'replicates',
        exclusions: [],
        xTitle: 'Time (min)',
        yTitle: 'OCR',
        xValues: [0, 15, 25, 35, 50, 65],
        series: [{ id: 's1', name: 'WT', subcolumns: [[100, 98, 40, 150, 20, 18]] }],
      };
      const scene = buildXyPlotScene({
        table: xyTable,
        spec: {
          ...createDefaultPlotSpec({ id: 'p-ref', name: 'Ref', kind: 'xy', sourceId: 't-ref' }),
          widthMm: 57,
          heightMm: 45,
          legend: { visible: false, position: 'top_right', frame: false },
          referenceLines: [
            { id: 'r1', axis: 'x', value: 18, label: 'Oligomycin' },
            { id: 'r2', axis: 'x', value: 28, label: 'FCCP' },
            { id: 'r3', axis: 'x', value: 38, label: 'Rotenone/AA' },
          ],
        },
      });
      const refLabels = getTexts(scene, 'annotations').filter(
        (t) => t.dataAttr?.role === 'reference-line-label',
      );
      expect(refLabels).toHaveLength(3);
      // At least two labels must have staggered onto different Y rows
      const distinctYs = new Set(refLabels.map((l) => Math.round(l.y * 10)));
      expect(distinctYs.size).toBeGreaterThanOrEqual(2);
      expect(auditPublicationSvg(exportSceneToSvg(scene)).viewBoxOverflowCount).toBe(0);
    });

    it('repels overlapping PCA biplot loading labels at 89×72 mm and 57×48 mm', () => {
      const pcaRes: PcaAnalysisResult = {
        kind: 'pca',
        standardized: true,
        variableNames: ['IL-6', 'CRP', 'TNF-α', 'IFN-γ'],
        sampleLabels: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'],
        sampleGroups: ['Mild', 'Mild', 'Mild', 'Severe', 'Severe', 'Severe'],
        eigenvalues: [2.5, 1.1, 0.3, 0.1],
        varianceExplained: [0.625, 0.275, 0.075, 0.025],
        cumulativeVariance: [0.625, 0.9, 0.975, 1.0],
        scores: [
          [-1.5, 0.4],
          [-1.2, -0.3],
          [-1.8, 0.1],
          [1.6, 0.5],
          [1.4, 0.3],
          [1.9, -0.2],
        ],
        // Nearly collinear IL-6 & CRP vectors to stress-test overlap repulsion
        loadings: [
          [0.62, 0.51],
          [0.61, 0.50],
          [0.58, -0.45],
          [-0.52, 0.55],
        ],
      };

      for (const [widthMm, heightMm] of [
        [89, 72],
        [57, 48],
      ]) {
        const scene = buildPcaBiplotScene({
          result: pcaRes,
          spec: { ...createDefaultPlotSpec({ id: 'pca', name: 'PCA', kind: 'pca_biplot', sourceId: 't' }), widthMm, heightMm },
        });
        const loadLabels = getTexts(scene, 'annotations').filter(
          (t) => t.dataAttr?.role === 'pca-loading-label',
        );
        expect(loadLabels).toHaveLength(4);

        // Verify pairwise AABB non-overlap between loading labels
        for (let i = 0; i < loadLabels.length; i++) {
          for (let j = i + 1; j < loadLabels.length; j++) {
            const a = loadLabels[i];
            const b = loadLabels[j];
            const aw = estimateTextWidthMm(a.text, a.fontSizePt);
            const bw = estimateTextWidthMm(b.text, b.fontSizePt);
            const ah = a.fontSizePt * (25.4 / 72);
            const bh = b.fontSizePt * (25.4 / 72);
            const xOverlap = Math.abs(a.x - b.x) < (aw + bw) / 2;
            const yOverlap = Math.abs(a.y - b.y) < (ah + bh) / 2;
            expect(xOverlap && yOverlap).toBe(false);
          }
        }
        expect(auditPublicationSvg(exportSceneToSvg(scene)).valid).toBe(true);
      }
    });
  });

  // -------------------------------------------------------------------------
  // Fix 9: Non-negative biomedical axes & extreme 1e308 tick guard
  // -------------------------------------------------------------------------
  describe('9. Non-negative biomedical axes & extreme 1e308 tick guard', () => {
    it('never produces negative axis ticks when raw biomedical data is strictly non-negative', () => {
      const xyTable: XYTable = {
        id: 't-incu',
        name: 'Incucyte Confluence',
        kind: 'xy',
        subcolumnFormat: 'replicates',
        exclusions: [],
        xTitle: 'Time',
        xUnits: 'h',
        yTitle: 'Confluence (%)',
        xValues: [0, 12, 24, 36, 48, 72],
        series: [{ id: 's1', name: 'Vehicle', subcolumns: [[5, 18, 42, 71, 90, 99]] }],
      };
      const scene = buildXyPlotScene({
        table: xyTable,
        spec: createDefaultPlotSpec({ id: 'p-incu', name: 'Incucyte', kind: 'xy', sourceId: 't-incu' }),
      });
      expect(scene.metadata?.xDomain?.min).toBeGreaterThanOrEqual(0);
      expect(scene.metadata?.yDomain?.min).toBeGreaterThanOrEqual(0);
      // Verify no negative tick text labels exist on axes
      const tickTexts = getTexts(scene, 'axes').filter((t) => !t.dataAttr?.role);
      for (const tt of tickTexts) {
        expect(tt.text.startsWith('−')).toBe(false);
        expect(tt.text.startsWith('-')).toBe(false);
      }
    });

    it('guards extreme 1e308 domains so ticks remain finite and never stack on one coordinate', () => {
      for (const [lo, hi] of [
        [0, 1e308],
        [-1e308, 1e308],
        [1e307, 1.5e308],
      ]) {
        const nice = computeNiceLinearTicks(lo, hi, 5);
        expect(nice.ticks.length).toBeGreaterThanOrEqual(2);
        for (const v of nice.ticks) expect(Number.isFinite(v)).toBe(true);

        const mapper = createAxisMapper(lo, hi, 10, 80, {}, 5);
        const majorTicks = mapper.ticks.filter((t) => t.major);
        expect(majorTicks.length).toBeGreaterThanOrEqual(2);
        for (let i = 1; i < majorTicks.length; i++) {
          expect(Number.isFinite(majorTicks[i].positionMm)).toBe(true);
          expect(Math.abs(majorTicks[i].positionMm - majorTicks[i - 1].positionMm)).toBeGreaterThan(1.0);
        }
      }
    });
  });

  // -------------------------------------------------------------------------
  // Fix 10: Legend marker shapes match series shapes
  // -------------------------------------------------------------------------
  describe('10. Legend renders distinct series marker shapes (CVD shape encoding)', () => {
    it('renders circle, rect (square), and polygon (triangle/diamond) swatches in XY & SuperPlot legends', () => {
      const xyTable: XYTable = {
        id: 't-shapes',
        name: 'Multi-Compound',
        kind: 'xy',
        subcolumnFormat: 'replicates',
        exclusions: [],
        xValues: [1, 2, 3],
        series: [
          { id: 's1', name: 'Series 1', subcolumns: [[10, 20, 30]] },
          { id: 's2', name: 'Series 2', subcolumns: [[15, 25, 35]] },
          { id: 's3', name: 'Series 3', subcolumns: [[20, 30, 40]] },
          { id: 's4', name: 'Series 4', subcolumns: [[25, 35, 45]] },
        ],
      };
      const xyScene = buildXyPlotScene({
        table: xyTable,
        spec: createDefaultPlotSpec({ id: 'p-sh', name: 'Shapes', kind: 'xy', sourceId: 't-shapes' }),
      });
      const legNodes = collectAllNodes(xyScene, 'legend');
      expect(legNodes.some((n) => n.kind === 'circle')).toBe(true);
      expect(legNodes.some((n) => n.kind === 'rect' && n.fill !== '#FFFFFF')).toBe(true);
      expect(legNodes.some((n) => n.kind === 'polygon')).toBe(true);

      const spScene = buildSuperPlotScene({
        conditions: [
          {
            id: 'c1',
            label: 'Ctrl',
            replicates: [
              { id: 'd1', label: 'Donor 1', values: [10, 11] },
              { id: 'd2', label: 'Donor 2', values: [12, 13] },
              { id: 'd3', label: 'Donor 3', values: [14, 15] },
            ],
          },
        ],
      });
      const spLegNodes = collectAllNodes(spScene, 'legend');
      expect(spLegNodes.some((n) => n.kind === 'circle')).toBe(true);
      expect(spLegNodes.some((n) => n.kind === 'polygon')).toBe(true); // triangle for Donor 2
      expect(spLegNodes.some((n) => n.kind === 'rect' && n.fill !== '#FFFFFF')).toBe(true); // square for Donor 3
    });
  });

  // -------------------------------------------------------------------------
  // Fix 11: Upgraded auditPublicationSvg() catches viewBox overflow & invisible markers
  // -------------------------------------------------------------------------
  describe('11. auditPublicationSvg() catches viewBox overflows and white-on-white markers', () => {
    it('flags invisible fill="none" stroke="#FFFFFF" markers as invalid', () => {
      const brokenSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="89mm" height="65mm" viewBox="0 0 89 65">
  <g id="layer-axes">
    <line x1="15" y1="5" x2="15" y2="55" fill="none" stroke="#111114" stroke-width="0.22" stroke-linecap="square"/>
  </g>
  <g id="layer-data-points">
    <path d="M20 20 L22 22 M22 20 L20 22" fill="none" stroke="#FFFFFF" stroke-width="0.16"/>
  </g>
</svg>`;
      const audit = auditPublicationSvg(brokenSvg);
      expect(audit.invisibleMarkerCount).toBe(1);
      expect(audit.valid).toBe(false);
    });

    it('flags unclipped elements overflowing the viewBox bounds as invalid', () => {
      const overflowSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="57mm" height="42mm" viewBox="0 0 57 42">
  <g id="layer-axes">
    <line x1="15" y1="5" x2="15" y2="35" fill="none" stroke="#111114" stroke-width="0.22" stroke-linecap="square"/>
  </g>
  <g id="layer-legend">
    <rect x="-15" y="10" width="40" height="12" fill="#FFFFFF" stroke="#D9D9DC" stroke-width="0.2"/>
    <text x="65" y="16" font-family="Arial" font-size="2.47" fill="#111114">Overflowed Legend</text>
  </g>
</svg>`;
      const audit = auditPublicationSvg(overflowSvg);
      expect(audit.viewBoxOverflowCount).toBeGreaterThanOrEqual(2);
      expect(audit.valid).toBe(false);
    });

    it('passes auditPublicationSvg across all 12 BUILTIN_FIXTURES at native, 89 mm, and 57 mm widths', () => {
      const failures: string[] = [];
      for (const fx of BUILTIN_FIXTURES) {
        const ws = fx.buildWorkspace();
        const { snapshot } = evaluateWorkspace(ws);
        for (const plot of ws.plots) {
          const table =
            snapshot.derivedTables?.[plot.sourceId] ??
            ws.tables.find((t) => t.id === plot.sourceId);
          if (!table) continue;
          const linkedResults = plot.analysisIds
            .map((aid) => snapshot.results?.[aid])
            .filter((r): r is NonNullable<typeof r> => Boolean(r));

          const dims: Array<[string, number, number]> = [
            ['native', plot.widthMm, plot.heightMm],
            ['89mm', 89, 65],
            ['57mm', 57, 45],
          ];
          for (const [label, w, h] of dims) {
            const scene = buildPlotScene({ ...plot, widthMm: w, heightMm: h }, table, linkedResults);
            const svg = exportSceneToSvg(scene);
            const audit = auditPublicationSvg(svg);
            if (!audit.valid) {
              failures.push(`${fx.id}/${plot.id}@${label}: ${audit.warnings.join(' | ')}`);
            }
          }
        }
      }
      expect(failures).toEqual([]);
    });
  });
});
