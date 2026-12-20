import { describe, expect, it } from 'vitest';
import {
  applyTransformStep,
  autoAnalyzeTable,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateAnalysisNode,
  evaluateWorkspace,
  getEffectiveCellValue,
  isCellExcluded,
  type AnalysisNode,
  type CellExclusion,
  type ColumnTable,
  type ContingencyTable,
  type DataTable,
  type GroupedTable,
  type MultipleVariablesTable,
  type NestedTable,
  type PartsOfWholeTable,
  type SigCurveWorkspace,
  type SurvivalTable,
  type XYTable,
} from '../src/index.js';

const NOW = '2026-12-20T00:00:00Z';

function makeExcl(
  id: string,
  columnId: string,
  rowIndex: number,
  subcolumnIndex = 0,
): CellExclusion {
  return {
    id,
    active: true,
    source: 'manual',
    reason: 'Test exclusion',
    timestamp: NOW,
    cellRef: { columnId, subcolumnIndex, rowIndex },
  };
}

function makeWs(table: DataTable, extra?: Partial<SigCurveWorkspace>): SigCurveWorkspace {
  const ws = createEmptyWorkspace({ id: 'ws-test', name: 'Test WS', now: NOW });
  return {
    ...ws,
    tables: [table],
    ...extra,
  };
}

function evalAnalysis(table: DataTable, spec: AnalysisNode['spec']) {
  return evaluateAnalysisNode(
    { id: 'an-1', name: 'Test Analysis', sourceId: table.id, enabled: true, spec },
    table,
  );
}

describe('Deep-Scan Probe 1 — DAG Alignment, Exclusions, Summary Formats & Transforms', () => {
  // ==========================================================================
  // C1: Pre-summarized GroupedTable in 2-Way ANOVA, REML, autoAnalyze, Weissgerber
  // ==========================================================================
  describe('C1: Pre-summarized GroupedTable handling', () => {
    const summaryGrouped: GroupedTable = {
      id: 't-grp-sum',
      name: 'Summary 2x2',
      kind: 'grouped',
      rowFactorName: 'Time',
      columnFactorName: 'Treatment',
      rowLabels: ['0h', '24h'],
      subcolumnFormat: 'mean_sd_n',
      subcolumnCount: 3,
      groups: [
        { id: 'veh', name: 'Vehicle', subcolumns: [[100, 110], [2, 2], [10, 10]] },
        { id: 'drug', name: 'Drug', subcolumns: [[100, 200], [2, 3], [10, 10]] },
      ],
      exclusions: [],
    };

    it('computes exact 2-way ordinary ANOVA from Mean/SD/N (not pooling SD and N as replicates)', () => {
      const res = evalAnalysis(summaryGrouped, {
        kind: 'two_way_anova',
        method: 'ordinary_type3',
        postHoc: { method: 'tukey', family: 'within_rows' },
      });
      expect(res.kind).toBe('two_way_anova');
      if (res.kind !== 'two_way_anova') return;

      // Exact analytical check: SS_res = 9*(4+4+4+9) = 189, df_res = 36, MS_res = 5.25
      // Interaction contrast = (100-100)-(110-200) = 90 => SS_inter = 10/4 * 8100 = 20250 => F = 3857.142857
      const inter = res.effects.find((e) => e.source === 'interaction')!;
      const resid = res.effects.find((e) => e.source === 'residual')!;
      expect(resid.df).toBe(36);
      expect(resid.ss).toBeCloseTo(189, 10);
      expect(resid.ms).toBeCloseTo(5.25, 10);
      expect(inter.df).toBe(1);
      expect(inter.ss).toBeCloseTo(20250, 8);
      expect(inter.f).toBeCloseTo(20250 / 5.25, 8);
      expect(inter.pValue).toBeLessThan(1e-20);

      // Cell summaries reflect true Mean/SD/N, NOT pooled [100, 2, 10] mean=37.33
      const cell00 = res.cellSummaries.find((c) => c.rowLabel === '0h' && c.groupId === 'veh')!;
      expect(cell00.summary.n).toBe(10);
      expect(cell00.summary.mean).toBeCloseTo(100, 10);
      expect(cell00.summary.sd).toBeCloseTo(2, 10);
      expect(res.postHoc?.comparisons.length).toBe(2);
    });

    it('matches raw replicate 2-way Type III ANOVA exactly across mean_sd_n, mean_sem_n, 3-col and 4-col mean_ci_n', () => {
      // Exact cell replicates with known means/SDs/Ns (unbalanced n = 4, 5, 4, 6)
      const cells: number[][][] = [
        [
          [10, 12, 14, 16], // mean=13, sd=sqrt(20/3), n=4
          [20, 21, 25, 27, 27], // mean=24, n=5
        ],
        [
          [15, 17, 19, 25], // mean=19, n=4
          [40, 42, 44, 46, 48, 50], // mean=45, n=6
        ],
      ];
      const maxN = 6;
      const rawTable: GroupedTable = {
        id: 't-raw',
        name: 'Raw 2x2',
        kind: 'grouped',
        rowLabels: ['R1', 'R2'],
        subcolumnFormat: 'replicates',
        subcolumnCount: maxN,
        groups: [0, 1].map((g) => ({
          id: `g${g}`,
          name: `G${g}`,
          subcolumns: Array.from({ length: maxN }, (_, s) => [
            cells[0]![g]![s] ?? null,
            cells[1]![g]![s] ?? null,
          ]),
        })),
        exclusions: [],
      };
      const rawRes = evalAnalysis(rawTable, {
        kind: 'two_way_anova',
        method: 'ordinary_type3',
      });
      if (rawRes.kind !== 'two_way_anova') throw new Error('expected two_way_anova');

      const statsFor = (arr: number[]) => {
        const n = arr.length;
        const mean = arr.reduce((a, b) => a + b, 0) / n;
        const sd = Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
        const sem = sd / Math.sqrt(n);
        return { n, mean, sd, sem };
      };
      // Student t critical values for 95% CI at df = 3, 4, 5
      const tCritByDf: Record<number, number> = {
        3: 3.182446305284263,
        4: 2.7764451051977987,
        5: 2.570581835636314,
      };

      const buildSummaryTable = (
        format: GroupedTable['subcolumnFormat'],
        fourColCi = false,
      ): GroupedTable => ({
        id: `t-${format}-${fourColCi ? 4 : 3}`,
        name: `Sum ${format}`,
        kind: 'grouped',
        rowLabels: ['R1', 'R2'],
        subcolumnFormat: format,
        subcolumnCount: fourColCi ? 4 : 3,
        groups: [0, 1].map((g) => {
          const s0 = statsFor(cells[0]![g]!);
          const s1 = statsFor(cells[1]![g]!);
          if (format === 'mean_sd_n') {
            return { id: `g${g}`, name: `G${g}`, subcolumns: [[s0.mean, s1.mean], [s0.sd, s1.sd], [s0.n, s1.n]] };
          }
          if (format === 'mean_sem_n') {
            return { id: `g${g}`, name: `G${g}`, subcolumns: [[s0.mean, s1.mean], [s0.sem, s1.sem], [s0.n, s1.n]] };
          }
          const hw0 = tCritByDf[s0.n - 1]! * s0.sem;
          const hw1 = tCritByDf[s1.n - 1]! * s1.sem;
          if (fourColCi) {
            return {
              id: `g${g}`,
              name: `G${g}`,
              subcolumns: [
                [s0.mean, s1.mean],
                [s0.mean - hw0, s1.mean - hw1],
                [s0.mean + hw0, s1.mean + hw1],
                [s0.n, s1.n],
              ],
            };
          }
          return {
            id: `g${g}`,
            name: `G${g}`,
            subcolumns: [[s0.mean, s1.mean], [hw0, hw1], [s0.n, s1.n]],
          };
        }),
        exclusions: [],
      });

      for (const [fmt, fourCol] of [
        ['mean_sd_n', false],
        ['mean_sem_n', false],
        ['mean_ci_n', false],
        ['mean_ci_n', true],
      ] as const) {
        const sRes = evalAnalysis(buildSummaryTable(fmt, fourCol), {
          kind: 'two_way_anova',
          method: 'ordinary_type3',
        });
        if (sRes.kind !== 'two_way_anova') throw new Error('expected two_way_anova');
        for (const src of ['interaction', 'row_factor', 'column_factor', 'residual'] as const) {
          const re = rawRes.effects.find((e) => e.source === src)!;
          const se = sRes.effects.find((e) => e.source === src)!;
          expect(se.df).toBe(re.df);
          expect(se.ss).toBeCloseTo(re.ss, 8);
          if (re.f !== undefined) {
            expect(se.f).toBeCloseTo(re.f, 8);
            expect(se.pValue).toBeCloseTo(re.pValue!, 8);
          }
        }
      }
    });

    it('rejects 2-way RM ANOVA and 2-way REML on pre-summarized GroupedTables with clear errors', () => {
      for (const method of ['rm_row', 'rm_column', 'rm_both'] as const) {
        expect(() =>
          evalAnalysis(summaryGrouped, { kind: 'two_way_anova', method }),
        ).toThrow(/replicate subcolumns/i);
      }
      for (const design of ['two_way_rm_row', 'two_way_rm_column', 'two_way_rm_both'] as const) {
        expect(() =>
          evalAnalysis(summaryGrouped, { kind: 'reml_mixed', design }),
        ).toThrow(/replicate subcolumns/i);
      }
    });

    it('prevents autoAnalyzeTable and Weissgerber guardrails from pooling SD/N as observations', () => {
      const autoRes = autoAnalyzeTable(makeWs(summaryGrouped), summaryGrouped.id, { now: NOW });
      expect(autoRes.inspection.normalityPassed).toBeNull();
      expect(autoRes.inspection.totalObservations).toBe(40);
      expect(autoRes.inspection.replicateCounts).toEqual([10, 10]);
      expect(autoRes.evaluatedResult.kind).toBe('two_way_anova');
      if (autoRes.evaluatedResult.kind === 'two_way_anova') {
        const inter = autoRes.evaluatedResult.effects.find((e) => e.source === 'interaction')!;
        expect(inter.pValue).toBeLessThan(1e-20);
      }

      // 8-row mean_sd_n bar_only plot with N = 3 per bar must trigger Weissgerber small_n_bar_hides_points
      const eightRowSum: GroupedTable = {
        id: 't-8row',
        name: '8-Row Summary',
        kind: 'grouped',
        rowLabels: ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8'],
        subcolumnFormat: 'mean_sd_n',
        subcolumnCount: 3,
        groups: [
          {
            id: 'g1',
            name: 'Ctrl',
            subcolumns: [
              [10, 11, 12, 13, 14, 15, 16, 17],
              [1, 1, 1, 1, 1, 1, 1, 1],
              [3, 3, 3, 3, 3, 3, 3, 3],
            ],
          },
        ],
        exclusions: [],
      };
      const barPlot = createDefaultPlotSpec({
        id: 'p-bar',
        name: 'Bar Only',
        sourceId: eightRowSum.id,
        kind: 'grouped',
        representation: 'bar_only',
      });
      const wsEval = evaluateWorkspace(makeWs(eightRowSum, { plots: [barPlot] }), { now: NOW });
      expect(wsEval.snapshot.diagnostics.some((d) => d.code === 'small_n_bar_hides_points')).toBe(true);
    });
  });

  // ==========================================================================
  // C2: correlation & pca alignment on GroupedTable & NestedTable
  // ==========================================================================
  describe('C2: correlation & PCA alignment on GroupedTable and NestedTable', () => {
    it('preserves row alignment on replicate & summary GroupedTable with missing/excluded cells', () => {
      const grpRep: GroupedTable = {
        id: 't-grp-align',
        name: 'Aligned Grouped',
        kind: 'grouped',
        rowLabels: ['r0', 'r1', 'r2', 'r3', 'r4', 'r5'],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        groups: [
          { id: 'A', name: 'A', subcolumns: [[null, 10, 100, 10, 100, 10]] },
          { id: 'B', name: 'B', subcolumns: [[100, 10, 100, 10, 100, null]] },
          { id: 'C', name: 'C', subcolumns: [[100, 10, 100, 10, 100, 10]] },
        ],
        exclusions: [],
      };
      const corr = evalAnalysis(grpRep, { kind: 'correlation', method: 'pearson' });
      expect(corr.kind).toBe('correlation');
      if (corr.kind === 'correlation') {
        const pairAB = corr.pairs.find((p) => p.varAId === 'A' && p.varBId === 'B')!;
        expect(pairAB.n).toBe(4);
        expect(pairAB.r).toBeCloseTo(1.0, 12);
      }
      const pca = evalAnalysis(grpRep, { kind: 'pca', standardize: true });
      expect(pca.kind).toBe('pca');
      if (pca.kind === 'pca') {
        expect(pca.nSamples).toBe(4);
      }

      // Same with active exclusions on A[r0] and B[r5]
      const grpExcl: GroupedTable = {
        ...grpRep,
        groups: [
          { id: 'A', name: 'A', subcolumns: [[999, 10, 100, 10, 100, 10]] },
          { id: 'B', name: 'B', subcolumns: [[100, 10, 100, 10, 100, -999]] },
          { id: 'C', name: 'C', subcolumns: [[100, 10, 100, 10, 100, 10]] },
        ],
        exclusions: [makeExcl('e1', 'A', 0), makeExcl('e2', 'B', 5)],
      };
      const corrExcl = evalAnalysis(grpExcl, { kind: 'correlation', method: 'pearson' });
      if (corrExcl.kind === 'correlation') {
        const pairAB = corrExcl.pairs.find((p) => p.varAId === 'A' && p.varBId === 'B')!;
        expect(pairAB.n).toBe(4);
        expect(pairAB.r).toBeCloseTo(1.0, 12);
      }

      // Summary GroupedTable
      const grpSum: GroupedTable = {
        ...grpRep,
        subcolumnFormat: 'mean_sd_n',
        subcolumnCount: 3,
        groups: [
          { id: 'A', name: 'A', subcolumns: [[null, 10, 100, 10, 100, 10], [1, 1, 1, 1, 1, 1], [3, 3, 3, 3, 3, 3]] },
          { id: 'B', name: 'B', subcolumns: [[100, 10, 100, 10, 100, null], [1, 1, 1, 1, 1, 1], [3, 3, 3, 3, 3, 3]] },
        ],
      };
      const corrSum = evalAnalysis(grpSum, { kind: 'correlation', method: 'pearson' });
      if (corrSum.kind === 'correlation') {
        expect(corrSum.pairs[0]!.n).toBe(4);
        expect(corrSum.pairs[0]!.r).toBeCloseTo(1.0, 12);
      }
    });

    it('preserves alignment on NestedTable without shifting rows', () => {
      const nested: NestedTable = {
        id: 't-nest-align',
        name: 'Aligned Nested',
        kind: 'nested',
        groups: [
          { id: 'A', name: 'A', replicates: [{ id: 'a1', name: 'R1', values: [null, 10, 100, 10, 100, 10] }] },
          { id: 'B', name: 'B', replicates: [{ id: 'b1', name: 'R1', values: [100, 10, 100, 10, 100, null] }] },
        ],
        exclusions: [],
      };
      const corr = evalAnalysis(nested, { kind: 'correlation', method: 'pearson' });
      if (corr.kind !== 'correlation') throw new Error('expected correlation');
      expect(corr.pairs[0]!.n).toBe(4);
      expect(corr.pairs[0]!.r).toBeCloseTo(1.0, 12);
    });
  });

  // ==========================================================================
  // C3: ROUT & Grubbs exact original (rowIndex, subcolumnIndex) coordinates
  // ==========================================================================
  describe('C3: ROUT & Grubbs preserve true (rowIndex, subcolumnIndex) coordinates', () => {
    it('flags exact original rowIndex on ColumnTable with missing/excluded cells and emits exact quick-fix', () => {
      const colTable: ColumnTable = {
        id: 't-col-out',
        name: 'Outliers',
        kind: 'column',
        columns: [
          { id: 'c1', name: 'Group 1', values: [null, 500, 10.1, 9.9, 10.2, 9.8, 10.0, 1000] },
        ],
        exclusions: [makeExcl('ex-500', 'c1', 1)],
      };

      for (const method of ['rout', 'grubbs'] as const) {
        const res = evalAnalysis(colTable, { kind: 'outliers', method, qPercent: 1, alpha: 0.05 });
        expect(res.kind).toBe('outliers');
        if (res.kind !== 'outliers') continue;
        const flagged = res.perGroup[0]!.detected.filter((d) => d.flagged);
        expect(flagged).toHaveLength(1);
        expect(flagged[0]!.rowIndex).toBe(7);
        expect(flagged[0]!.subcolumnIndex).toBe(0);
        expect(flagged[0]!.value).toBe(1000);
      }

      // Verify apply_rout_exclusions quick-fix in diagnostics targets exact rowIndex: 7
      const ws = makeWs(colTable, {
        analyses: [
          {
            id: 'an-rout',
            name: 'ROUT',
            sourceId: colTable.id,
            enabled: true,
            spec: { kind: 'outliers', method: 'rout', qPercent: 1 },
          },
        ],
      });
      const wsEval = evaluateWorkspace(ws, { now: NOW });
      const diag = wsEval.snapshot.diagnostics.find((d) => d.code === 'rout_outliers_detected')!;
      expect(diag.quickFix?.actionType).toBe('apply_rout_exclusions');
      const outliers = (diag.quickFix!.payload as { outliers: Array<{ rowIndex: number; subcolumnIndex: number; value: number }> }).outliers;
      expect(outliers).toEqual([
        expect.objectContaining({ columnId: 'c1', rowIndex: 7, subcolumnIndex: 0, value: 1000 }),
      ]);
    });

    it('preserves original rowIndex on MultipleVariablesTable with dirty strings and subcolumnIndex on GroupedTable', () => {
      const mv: MultipleVariablesTable = {
        id: 't-mv-out',
        name: 'MV Outliers',
        kind: 'multiple_variables',
        columns: [
          { id: 'm1', name: 'M1', kind: 'numeric', values: ['ND', 10, 10.1, 9.9, 10.2, 50, 1000] },
        ],
        exclusions: [makeExcl('ex-50', 'm1', 5)],
      };
      const mvRes = evalAnalysis(mv, { kind: 'outliers', method: 'rout', qPercent: 1 });
      if (mvRes.kind !== 'outliers') throw new Error('expected outliers');
      const rowIndices = mvRes.perGroup[0]!.detected.map((d) => d.rowIndex);
      expect(rowIndices).toEqual([1, 2, 3, 4, 6]);
      const mvFlagged = mvRes.perGroup[0]!.detected.filter((d) => d.flagged);
      expect(mvFlagged[0]!.rowIndex).toBe(6);

      const grp: GroupedTable = {
        id: 't-grp-out',
        name: 'Grouped Outliers',
        kind: 'grouped',
        rowLabels: ['R0', 'R1', 'R2', 'R3'],
        subcolumnFormat: 'replicates',
        subcolumnCount: 2,
        groups: [
          {
            id: 'g1',
            name: 'G1',
            subcolumns: [
              [10.0, 10.1, 9.9, 10.2],
              [10.0, 9.8, 1000, 10.1],
            ],
          },
        ],
        exclusions: [],
      };
      const grpRes = evalAnalysis(grp, { kind: 'outliers', method: 'rout', qPercent: 1 });
      if (grpRes.kind !== 'outliers') throw new Error('expected outliers');
      const grpFlagged = grpRes.perGroup[0]!.detected.filter((d) => d.flagged);
      expect(grpFlagged).toHaveLength(1);
      expect(grpFlagged[0]!.rowIndex).toBe(2);
      expect(grpFlagged[0]!.subcolumnIndex).toBe(1);
      expect(grpFlagged[0]!.value).toBe(1000);
    });
  });

  // ==========================================================================
  // C4 & M4: applyDdCtTransform on summary GroupedTable + missing reference gene
  // ==========================================================================
  describe('C4 & M4: applyDdCtTransform on summary GroupedTable & missing reference gene', () => {
    it('operates on means, propagates SD/CI properly, and preserves N on summary GroupedTables', () => {
      const sumQpcr: GroupedTable = {
        id: 't-qpcr-sum',
        name: 'Summary qPCR',
        kind: 'grouped',
        rowLabels: ['GAPDH', 'IL6'],
        subcolumnFormat: 'mean_sd_n',
        subcolumnCount: 3,
        groups: [
          { id: 'veh', name: 'Vehicle', subcolumns: [[18, 22], [0.2, 0.3], [3, 3]] },
          { id: 'trt', name: 'Treated', subcolumns: [[18, 20], [0.2, 0.3], [3, 3]] },
        ],
        exclusions: [],
      };
      const out = applyTransformStep(sumQpcr, {
        id: 'dd1',
        kind: 'ddCt',
        referenceGeneRowLabel: 'GAPDH',
        calibratorGroupName: 'Vehicle',
        outputMode: 'fold_change',
      }) as GroupedTable;

      expect(out.groups[0]!.subcolumns[0]![1]).toBeCloseTo(1.0, 10);
      expect(out.groups[1]!.subcolumns[0]![1]).toBeCloseTo(4.0, 10);
      const expectedErrDCt = Math.hypot(0.3, 0.2);
      expect(out.groups[0]!.subcolumns[1]![1]).toBeCloseTo(1.0 * Math.LN2 * expectedErrDCt, 8);
      expect(out.groups[1]!.subcolumns[1]![1]).toBeCloseTo(4.0 * Math.LN2 * expectedErrDCt, 8);
      expect(out.groups[0]!.subcolumns[2]).toEqual([3, 3]);
      expect(out.groups[1]!.subcolumns[2]).toEqual([3, 3]);

      // 4-subcolumn mean_ci_n
      const sum4Ci: GroupedTable = {
        ...sumQpcr,
        subcolumnFormat: 'mean_ci_n',
        subcolumnCount: 4,
        groups: [
          { id: 'veh', name: 'Vehicle', subcolumns: [[18, 22], [17.8, 21.7], [18.2, 22.3], [3, 3]] },
          { id: 'trt', name: 'Treated', subcolumns: [[18, 20], [17.8, 19.7], [18.2, 20.3], [3, 3]] },
        ],
      };
      const out4 = applyTransformStep(sum4Ci, {
        id: 'dd2',
        kind: 'ddCt',
        referenceGeneRowLabel: 'GAPDH',
        calibratorGroupName: 'Vehicle',
        outputMode: 'fold_change',
      }) as GroupedTable;
      expect(out4.groups[1]!.subcolumns[0]![1]).toBeCloseTo(4.0, 10);
      expect(out4.groups[1]!.subcolumns[1]![1]!).toBeLessThan(4.0);
      expect(out4.groups[1]!.subcolumns[1]![1]!).toBeGreaterThan(0);
      expect(out4.groups[1]!.subcolumns[2]![1]!).toBeGreaterThan(4.0);
      expect(out4.groups[1]!.subcolumns[3]).toEqual([3, 3]);
    });

    it('throws a clear error when explicit referenceGeneColumnId or referenceGeneRowLabel is missing', () => {
      const colTbl: ColumnTable = {
        id: 't-col-qpcr',
        name: 'Col qPCR',
        kind: 'column',
        columns: [
          { id: 'veh', name: 'Vehicle', values: [22, 22] },
          { id: 'trt', name: 'Treated', values: [20, 20] },
        ],
        exclusions: [],
      };
      expect(() =>
        applyTransformStep(colTbl, {
          id: 'dd-bad-col',
          kind: 'ddCt',
          referenceGeneColumnId: 'NONEXISTENT_GAPDH',
          calibratorColumnId: 'veh',
        }),
      ).toThrow(/NONEXISTENT_GAPDH/);

      const grpTbl: GroupedTable = {
        id: 't-grp-qpcr',
        name: 'Grp qPCR',
        kind: 'grouped',
        rowLabels: ['ACTB', 'IL6'],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        groups: [{ id: 'veh', name: 'Vehicle', subcolumns: [[18, 22]] }],
        exclusions: [],
      };
      expect(() =>
        applyTransformStep(grpTbl, {
          id: 'dd-bad-row',
          kind: 'ddCt',
          referenceGeneRowLabel: 'NONEXISTENT_GAPDH',
        }),
      ).toThrow(/NONEXISTENT_GAPDH/);
    });
  });

  // ==========================================================================
  // C5: applyFormulaCol on pre-summarized XYTable and GroupedTable
  // ==========================================================================
  describe('C5: applyFormulaCol on pre-summarized XYTable and GroupedTable', () => {
    it('evaluates formula on means, propagates non-negative error, and preserves N on XY & Grouped', () => {
      const sumXy: XYTable = {
        id: 't-xy-sum',
        name: 'Sum XY',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2, 3],
        subcolumnFormat: 'mean_sd_n',
        subcolumnCount: 3,
        series: [
          { id: 'A', name: 'A', subcolumns: [[100, 120, 140], [2, 2, 2], [5, 5, 5]] },
          { id: 'B', name: 'B', subcolumns: [[50, 60, 70], [5, 5, 5], [5, 5, 5]] },
        ],
        exclusions: [],
      };

      const diffXy = applyTransformStep(sumXy, {
        id: 'f1',
        kind: 'formula_col',
        outputColumnName: 'Diff',
        expression: 'A - B',
      }) as XYTable;
      const diffSeries = diffXy.series.find((s) => s.name === 'Diff')!;
      expect(diffSeries.subcolumns[0]).toEqual([50, 60, 70]);
      for (const sd of diffSeries.subcolumns[1]!) {
        expect(sd).toBeCloseTo(Math.hypot(2, 5), 6);
        expect(sd!).toBeGreaterThan(0);
      }
      expect(diffSeries.subcolumns[2]).toEqual([5, 5, 5]);

      const affineXy = applyTransformStep(sumXy, {
        id: 'f2',
        kind: 'formula_col',
        outputColumnName: 'Scaled',
        expression: '2 * A + 10',
      }) as XYTable;
      const scaled = affineXy.series.find((s) => s.name === 'Scaled')!;
      expect(scaled.subcolumns[0]).toEqual([210, 250, 290]);
      for (const sd of scaled.subcolumns[1]!) {
        expect(sd).toBeCloseTo(4, 6);
      }
      expect(scaled.subcolumns[2]).toEqual([5, 5, 5]);

      // Grouped 4-subcolumn mean_ci_n
      const sumGrp4: GroupedTable = {
        id: 't-grp-4ci',
        name: 'Sum Grp 4CI',
        kind: 'grouped',
        rowLabels: ['R1', 'R2'],
        subcolumnFormat: 'mean_ci_n',
        subcolumnCount: 4,
        groups: [
          { id: 'A', name: 'A', subcolumns: [[100, 120], [96, 116], [104, 124], [6, 6]] },
          { id: 'B', name: 'B', subcolumns: [[40, 50], [37, 47], [43, 53], [6, 6]] },
        ],
        exclusions: [],
      };
      const diffGrp = applyTransformStep(sumGrp4, {
        id: 'f3',
        kind: 'formula_col',
        outputColumnName: 'Diff',
        expression: 'A - B',
      }) as GroupedTable;
      const dGrp = diffGrp.groups.find((g) => g.name === 'Diff')!;
      expect(dGrp.subcolumns[0]).toEqual([60, 70]);
      expect(dGrp.subcolumns[1]![0]).toBeCloseTo(60 - 5, 5);
      expect(dGrp.subcolumns[2]![0]).toBeCloseTo(60 + 5, 5);
      expect(dGrp.subcolumns[3]).toEqual([6, 6]);
    });
  });

  // ==========================================================================
  // H1 & H2: Key by g.id + Dunnett controlGroupId + duplicate names + RM postHoc
  // ==========================================================================
  describe('H1 & H2: 2-Way ANOVA & REML keying by g.id and RM post-hoc wiring', () => {
    const threeGrpTable: GroupedTable = {
      id: 't-3grp',
      name: 'Three Doses',
      kind: 'grouped',
      rowLabels: ['Day 1', 'Day 2'],
      subcolumnFormat: 'replicates',
      subcolumnCount: 4,
      groups: [
        { id: 'grp_ctrl', name: 'Vehicle', subcolumns: [[10, 11], [11, 12], [9, 10], [10, 11]] },
        { id: 'grp_lo', name: 'Low Dose', subcolumns: [[20, 22], [21, 23], [19, 21], [20, 22]] },
        { id: 'grp_hi', name: 'High Dose', subcolumns: [[35, 40], [36, 42], [34, 39], [35, 41]] },
      ],
      exclusions: [],
    };

    it('keys columns by g.id so postHoc.controlGroupId works in both 2-way ANOVA and 2-way REML', () => {
      const aov = evalAnalysis(threeGrpTable, {
        kind: 'two_way_anova',
        method: 'ordinary_type3',
        postHoc: { method: 'dunnett', family: 'within_rows', controlGroupId: 'grp_lo' },
      });
      if (aov.kind !== 'two_way_anova') throw new Error('expected two_way_anova');
      expect(aov.postHoc?.comparisons).toHaveLength(4);
      for (const c of aov.postHoc!.comparisons) {
        expect(c.groupBId).toBe('grp_lo');
        expect(c.groupBName).toBe('Low Dose');
      }

      const reml = evalAnalysis(threeGrpTable, {
        kind: 'reml_mixed',
        design: 'two_way_rm_row',
        postHoc: { method: 'dunnett', family: 'within_rows', controlGroupId: 'grp_lo' },
      });
      if (reml.kind !== 'reml_mixed') throw new Error('expected reml_mixed');
      expect(reml.converged).toBe(true);
      expect(reml.postHoc?.comparisons).toHaveLength(4);
      for (const c of reml.postHoc!.comparisons) {
        expect(c.groupBId).toBe('grp_lo');
        expect(c.groupBName).toBe('Low Dose');
      }
    });

    it('does not collide groups with duplicate names in 2-way ANOVA or REML', () => {
      const dupTable: GroupedTable = {
        id: 't-dup',
        name: 'Duplicate Names',
        kind: 'grouped',
        rowLabels: ['0h', '24h'],
        subcolumnFormat: 'replicates',
        subcolumnCount: 3,
        groups: [
          { id: 'g1', name: 'Treated', subcolumns: [[10, 12], [11, 13], [9, 11]] },
          { id: 'g2', name: 'Treated', subcolumns: [[20, 30], [21, 31], [19, 29]] },
        ],
        exclusions: [],
      };
      const aov = evalAnalysis(dupTable, { kind: 'two_way_anova', method: 'ordinary_type3' });
      if (aov.kind !== 'two_way_anova') throw new Error('expected two_way_anova');
      expect(aov.cellSummaries.map((c) => c.summary.n)).toEqual([3, 3, 3, 3]);
      for (const e of aov.effects) {
        if (e.source !== 'residual') {
          expect(e.df).toBe(1);
          expect(Number.isFinite(e.f)).toBe(true);
        }
      }

      const reml = evalAnalysis(dupTable, { kind: 'reml_mixed', design: 'two_way_rm_row' });
      if (reml.kind !== 'reml_mixed') throw new Error('expected reml_mixed');
      expect(reml.converged).toBe(true);
      for (const fx of reml.fixedEffects) {
        expect(Number.isFinite(fx.f)).toBe(true);
        expect(Number.isFinite(fx.pValue)).toBe(true);
      }
    });

    it('computes postHoc for rm_row, rm_column, and rm_both 2-way RM ANOVA', () => {
      for (const method of ['rm_row', 'rm_column', 'rm_both'] as const) {
        const res = evalAnalysis(threeGrpTable, {
          kind: 'two_way_anova',
          method,
          sphericityCorrection: 'geisser_greenhouse',
          postHoc: { method: 'sidak', family: 'within_rows' },
        });
        if (res.kind !== 'two_way_anova') throw new Error('expected two_way_anova');
        expect(res.postHoc).toBeDefined();
        expect(res.postHoc!.comparisons.length).toBe(6); // 2 rows * 3 pairs
        for (const c of res.postHoc!.comparisons) {
          expect(Number.isFinite(c.adjustedPValue)).toBe(true);
          expect(['Vehicle', 'Low Dose', 'High Dose']).toContain(c.groupAName);
        }
      }
    });
  });

  // ==========================================================================
  // H3: XY __x__ exclusions and missing X in normalize_0_100, baseline_subtract, fold_change
  // ==========================================================================
  describe('H3: XY __x__ exclusions and missing X in transforms', () => {
    it('ignores excluded and missing X rows when computing anchors and baselines', () => {
      const xyExcl: XYTable = {
        id: 't-xy-h3',
        name: 'XY H3',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [0, 1, 2, 3],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [{ id: 's1', name: 'Y', subcolumns: [[10000, 10, 55, 100]] }],
        exclusions: [makeExcl('ex-x0', '__x__', 0)],
      };

      const norm = applyTransformStep(xyExcl, {
        id: 'n1',
        kind: 'normalize_0_100',
        zeroDef: 'smallest_in_series',
        hundredDef: 'largest_in_series',
      }) as XYTable;
      expect(norm.series[0]!.subcolumns[0]!.slice(1)).toEqual([0, 50, 100]);

      const base = applyTransformStep(xyExcl, {
        id: 'b1',
        kind: 'baseline_subtract',
        mode: 'subtract',
        baselineSource: 'first_row',
      }) as XYTable;
      expect(base.series[0]!.subcolumns[0]!.slice(1)).toEqual([0, 45, 90]);

      const fc = applyTransformStep(xyExcl, {
        id: 'fc1',
        kind: 'fold_change',
        controlSource: 'first_row',
      }) as XYTable;
      expect(fc.series[0]!.subcolumns[0]!.slice(1)).toEqual([1, 5.5, 10]);

      // Same when xValues[0] is null
      const xyNullX: XYTable = { ...xyExcl, xValues: [null, 1, 2, 3], exclusions: [] };
      const normNull = applyTransformStep(xyNullX, {
        id: 'n2',
        kind: 'normalize_0_100',
        zeroDef: 'smallest_in_series',
        hundredDef: 'largest_in_series',
      }) as XYTable;
      expect(normNull.series[0]!.subcolumns[0]!.slice(1)).toEqual([0, 50, 100]);
    });
  });

  // ==========================================================================
  // H4: XY replicate subcolumns & __x__ exclusions in correlation / PCA
  // ==========================================================================
  describe('H4: XY replicate subcolumns & __x__ exclusions in correlation / PCA', () => {
    it('includes replicate subcolumns and masks __x__-excluded rows across all series', () => {
      const xy: XYTable = {
        id: 't-xy-h4',
        name: 'XY H4',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2, 3, 4, 5],
        subcolumnFormat: 'replicates',
        subcolumnCount: 2,
        series: [
          { id: 's1', name: 'S1', subcolumns: [[9999, 2, 4, 6, 8], [1, 2.1, 4.1, 6.1, 8.1]] },
          { id: 's2', name: 'S2', subcolumns: [[-9999, 2, 4, 6, 8], [1, 2.1, 4.1, 6.1, 8.1]] },
        ],
        exclusions: [makeExcl('ex-x0', '__x__', 0)],
      };

      const corr = evalAnalysis(xy, { kind: 'correlation', method: 'pearson' });
      if (corr.kind !== 'correlation') throw new Error('expected correlation');
      const pairXS1 = corr.pairs.find((p) => p.varAId === '__x__' && p.varBId === 's1')!;
      const pairS1S2 = corr.pairs.find((p) => p.varAId === 's1' && p.varBId === 's2')!;
      expect(pairXS1.n).toBe(8);
      expect(pairS1S2.n).toBe(8);
      expect(pairS1S2.r).toBeCloseTo(1.0, 12);
    });
  });

  // ==========================================================================
  // H5: Disambiguate non-unique ColumnTable.rowTitles in 1-way RM REML
  // ==========================================================================
  describe('H5: Disambiguate duplicate ColumnTable.rowTitles in REML 1-way RM', () => {
    it('does not collapse distinct subjects sharing non-unique rowTitles', () => {
      const col: ColumnTable = {
        id: 't-col-h5',
        name: 'Matched Sex Labels',
        kind: 'column',
        matchedRows: true,
        rowTitles: ['Male', 'Male', 'Female', 'Female'],
        columns: [
          { id: 't0', name: 'T0', values: [10, 20, 30, 40] },
          { id: 't1', name: 'T1', values: [12, 22, 32, 42] },
          { id: 't2', name: 'T2', values: [15, 25, 35, 45] },
        ],
        exclusions: [],
      };

      const colUnique: ColumnTable = { ...col, rowTitles: ['S1', 'S2', 'S3', 'S4'] };
      const remlDup = evalAnalysis(col, { kind: 'reml_mixed', design: 'one_way_rm' });
      const remlUniq = evalAnalysis(colUnique, { kind: 'reml_mixed', design: 'one_way_rm' });
      expect(remlDup.kind).toBe('reml_mixed');
      expect(remlUniq.kind).toBe('reml_mixed');
      if (remlDup.kind === 'reml_mixed' && remlUniq.kind === 'reml_mixed') {
        expect(remlDup.converged).toBe(true);
        expect(remlDup.fixedEffects[0]!.f).toBeCloseTo(remlUniq.fixedEffects[0]!.f, 8);
        expect(remlDup.fixedEffects[0]!.pValue).toBeCloseTo(remlUniq.fixedEffects[0]!.pValue, 8);
        expect(remlDup.fixedEffects[0]!.pValue).toBeLessThan(1e-6);
      }

      // With realistic within-subject noise, complete-data 1-way RM REML matches rm_one_way (df = 2, 6)
      const colNoisy: ColumnTable = {
        ...col,
        columns: [
          { id: 't0', name: 'T0', values: [10.0, 20.1, 29.8, 40.2] },
          { id: 't1', name: 'T1', values: [12.3, 21.9, 32.1, 41.8] },
          { id: 't2', name: 'T2', values: [14.9, 25.2, 34.7, 45.3] },
        ],
      };
      const rmNoisy = evalAnalysis(colNoisy, { kind: 'one_way_anova', method: 'rm_one_way' });
      const remlNoisy = evalAnalysis(colNoisy, { kind: 'reml_mixed', design: 'one_way_rm' });
      if (rmNoisy.kind === 'one_way_anova' && remlNoisy.kind === 'reml_mixed') {
        expect(remlNoisy.fixedEffects[0]!.dfNum).toBeCloseTo(2, 6);
        expect(remlNoisy.fixedEffects[0]!.dfDen).toBeCloseTo(6, 1);
        expect(remlNoisy.fixedEffects[0]!.f).toBeCloseTo(rmNoisy.omnibus.statistic, 2);
        expect(remlNoisy.fixedEffects[0]!.pValue).toBeLessThan(1e-4);
      }
    });
  });

  // ==========================================================================
  // H6: Unified PartsOfWholeTable exclusions across 'slices', 'values', and slice.id
  // ==========================================================================
  describe('H6: Unified PartsOfWholeTable exclusions', () => {
    it('honors exclusions written under slices, values, slice.id@0, or slice.id@sliceIdx consistently', () => {
      const schemes: CellExclusion[] = [
        makeExcl('ex-slices', 'slices', 1),
        makeExcl('ex-values', 'values', 1),
        makeExcl('ex-id0', 'sl2', 0),
        makeExcl('ex-id1', 'sl2', 1),
      ];

      for (const ex of schemes) {
        const pow: PartsOfWholeTable = {
          id: 't-pow-h6',
          name: 'Composition',
          kind: 'parts_of_whole',
          slices: [
            { id: 'sl1', label: 'A', value: 60 },
            { id: 'sl2', label: 'B', value: 40 },
          ],
          exclusions: [ex],
        };
        expect(isCellExcluded(pow, { columnId: 'slices', subcolumnIndex: 0, rowIndex: 1 })).toBe(true);
        expect(isCellExcluded(pow, { columnId: 'values', subcolumnIndex: 0, rowIndex: 1 })).toBe(true);
        expect(isCellExcluded(pow, { columnId: 'sl2', subcolumnIndex: 0, rowIndex: 0 })).toBe(true);
        expect(isCellExcluded(pow, { columnId: 'sl2', subcolumnIndex: 0, rowIndex: 1 })).toBe(true);

        expect(getEffectiveCellValue(pow, { columnId: 'slices', subcolumnIndex: 0, rowIndex: 1 })).toBeNull();
        expect(getEffectiveCellValue(pow, { columnId: 'values', subcolumnIndex: 0, rowIndex: 1 })).toBeNull();
        expect(getEffectiveCellValue(pow, { columnId: 'sl2', subcolumnIndex: 0, rowIndex: 0 })).toBeNull();

        const pruned = applyTransformStep(pow, {
          id: 'pr1',
          kind: 'prune_rows',
          mode: 'drop_missing',
        }) as PartsOfWholeTable;
        expect(pruned.slices.map((s) => s.id)).toEqual(['sl1']);

        const autoRes = autoAnalyzeTable(makeWs(pow), pow.id, { now: NOW });
        expect(autoRes.headlineSummary).toContain('total = 60');
        expect(autoRes.headlineSummary).toContain('100.0%');
      }
    });
  });

  // ==========================================================================
  // M1: applyLogTransform xErrorUpper & paired-exclusion protection
  // ==========================================================================
  describe('M1: applyLogTransform xErrorUpper and paired exclusion guards', () => {
    it('transforms xErrorUpper and preserves xError/SD on excluded X or Mean rows', () => {
      const xy: XYTable = {
        id: 't-xy-m1',
        name: 'Log XErrUpper',
        kind: 'xy',
        xFormat: 'mean_ci',
        xValues: [10, 100, 1000],
        xError: [1, 10, 100],
        xErrorUpper: [2, 20, 200],
        subcolumnFormat: 'mean_sd_n',
        subcolumnCount: 3,
        series: [{ id: 's1', name: 'S1', subcolumns: [[10, 100, 1000], [1, 10, 100], [5, 5, 5]] }],
        exclusions: [makeExcl('ex-x0', '__x__', 0), makeExcl('ex-m0', 's1', 0, 0)],
      };

      const logged = applyTransformStep(xy, { id: 'l1', kind: 'log10', target: 'both' }) as XYTable;
      // Row 0 excluded -> raw values preserved untouched
      expect(logged.xValues[0]).toBe(10);
      expect(logged.xError![0]).toBe(1);
      expect(logged.xErrorUpper![0]).toBe(2);
      expect(logged.series[0]!.subcolumns[0]![0]).toBe(10);
      expect(logged.series[0]!.subcolumns[1]![0]).toBe(1);

      // Rows 1 & 2 transformed accurately including xErrorUpper
      expect(logged.xValues[1]).toBeCloseTo(2, 10);
      expect(logged.xValues[2]).toBeCloseTo(3, 10);
      expect(logged.xError![1]).toBeCloseTo(10 / (100 * Math.LN10), 10);
      expect(logged.xErrorUpper![1]).toBeCloseTo(20 / (100 * Math.LN10), 10);
      expect(logged.xErrorUpper![2]).toBeCloseTo(200 / (1000 * Math.LN10), 10);
      expect(logged.series[0]!.subcolumns[1]![1]).toBeCloseTo(10 / (100 * Math.LN10), 10);
      expect(logged.series[0]!.subcolumns[2]).toEqual([5, 5, 5]);
    });
  });

  // ==========================================================================
  // M2: prune_rows(drop_missing) on summary XY/Grouped and SurvivalTable
  // ==========================================================================
  describe('M2: prune_rows(drop_missing) on summary tables and SurvivalTable', () => {
    it('drops missing-mean rows on summary XY/Grouped and missing-status rows on SurvivalTable', () => {
      const xySum: XYTable = {
        id: 't-xy-m2',
        name: 'Sum XY Prune',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2, 3],
        subcolumnFormat: 'mean_sd_n',
        subcolumnCount: 3,
        series: [{ id: 's1', name: 'S1', subcolumns: [[null, 20, 30], [1, 1, 1], [3, 0, 3]] }],
        exclusions: [],
      };
      const prunedXy = applyTransformStep(xySum, {
        id: 'p1',
        kind: 'prune_rows',
        mode: 'drop_missing',
      }) as XYTable;
      // Row 0 has Mean=null, Row 1 has N=0 -> only Row 2 (x=3) survives
      expect(prunedXy.xValues).toEqual([3]);

      const surv: SurvivalTable = {
        id: 't-surv-m2',
        name: 'Surv Prune',
        kind: 'survival',
        arms: [
          { id: 'a1', name: 'Arm 1', times: [5, 10, 15], status: [null, 1, 0] },
        ],
        exclusions: [],
      };
      const prunedSurv = applyTransformStep(surv, {
        id: 'p2',
        kind: 'prune_rows',
        mode: 'drop_missing',
      }) as SurvivalTable;
      expect(prunedSurv.arms[0]!.times).toEqual([10, 15]);
      expect(prunedSurv.arms[0]!.status).toEqual([1, 0]);
    });
  });

  // ==========================================================================
  // M3: baseline_subtract & fold_change first_row fallback
  // ==========================================================================
  describe('M3: baseline_subtract and fold_change first_row fallback', () => {
    it('falls back to first non-null non-excluded row when row 0 is missing or excluded', () => {
      const col: ColumnTable = {
        id: 't-col-m3',
        name: 'First Row Fallback',
        kind: 'column',
        columns: [{ id: 'A', name: 'A', values: [null, 10, 20, 30] }],
        exclusions: [],
      };
      const base = applyTransformStep(col, {
        id: 'b1',
        kind: 'baseline_subtract',
        mode: 'subtract',
        baselineSource: 'first_row',
      }) as ColumnTable;
      expect(base.columns[0]!.values).toEqual([null, 0, 10, 20]);

      const fc = applyTransformStep(col, {
        id: 'fc1',
        kind: 'fold_change',
        controlSource: 'first_row',
      }) as ColumnTable;
      expect(fc.columns[0]!.values).toEqual([null, 1, 2, 3]);
    });
  });

  // ==========================================================================
  // M5: Contingency drops all-zero excluded rows/cols
  // ==========================================================================
  describe('M5: evaluateContingencySpec drops all-zero excluded rows/columns', () => {
    it('produces valid non-NaN chi_square and preserves 2x2 Fisher effectSizes when row 2 is excluded', () => {
      const ct: ContingencyTable = {
        id: 't-ct-m5',
        name: '3x2 Excl Row 2',
        kind: 'contingency',
        rowLabels: ['Responder', 'NonResponder', 'Dropped'],
        columns: [
          { id: 'c1', name: 'Drug', counts: [10, 30, 5] },
          { id: 'c2', name: 'Placebo', counts: [30, 10, 5] },
        ],
        exclusions: [makeExcl('ex-r2-c1', 'c1', 2), makeExcl('ex-r2-c2', 'c2', 2)],
      };

      const chi = evalAnalysis(ct, { kind: 'contingency', method: 'chi_square' });
      if (chi.kind !== 'contingency') throw new Error('expected contingency');
      expect(chi.rows).toBe(2);
      expect(chi.cols).toBe(2);
      expect(Number.isFinite(chi.statistic)).toBe(true);
      expect(Number.isFinite(chi.pValue)).toBe(true);
      expect(chi.effectSizes?.oddsRatio).toBeDefined();

      const fish = evalAnalysis(ct, { kind: 'contingency', method: 'fisher_exact' });
      if (fish.kind !== 'contingency') throw new Error('expected contingency');
      expect(fish.rows).toBe(2);
      expect(fish.cols).toBe(2);
      expect(fish.effectSizes?.oddsRatio).toBeDefined();
      expect(fish.effectSizes?.relativeRisk).toBeDefined();
    });
  });

  // ==========================================================================
  // M6: extractXYSeriesData 1/SD2 weighting, 4-col mean_ci_n, and N <= 0 skipping
  // ==========================================================================
  describe('M6: extractXYSeriesData 1/SD2 replicate weighting, 4-col mean_ci_n & N <= 0 skipping', () => {
    it('computes true per-X replicate SD for 1/SD2 weighting on replicate XYTable', () => {
      const repXy: XYTable = {
        id: 't-xy-rep-w',
        name: 'Heteroscedastic XY',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2, 3, 4],
        subcolumnFormat: 'replicates',
        subcolumnCount: 3,
        series: [
          {
            id: 's1',
            name: 'S1',
            subcolumns: [
              [10.0, 20.0, 30.0, 40.0],
              [10.1, 20.5, 35.0, 55.0],
              [9.9, 19.5, 25.0, 25.0],
            ],
          },
        ],
        exclusions: [],
      };
      const res = evalAnalysis(repXy, {
        kind: 'nonlinear_regression',
        equationId: 'linear',
        weighting: '1/SD2',
        ciMethod: 'asymptotic',
      });
      if (res.kind !== 'nonlinear_regression') throw new Error('expected nlreg');
      const weights = res.fits[0]!.residuals.map((r) => r.weight);
      // Row 0 SD = 0.1 => w = 100; Row 3 SD = 15 => w = 1/225 ≈ 0.00444
      const wRow0 = res.fits[0]!.residuals.find((r) => r.rowIndex === 0)!.weight;
      const wRow3 = res.fits[0]!.residuals.find((r) => r.rowIndex === 3)!.weight;
      expect(wRow0).toBeCloseTo(100, 4);
      expect(wRow3).toBeCloseTo(1 / 225, 4);
      expect(new Set(weights).size).toBeGreaterThan(1);
    });

    it('skips N <= 0 summary rows and supports 4-subcolumn mean_ci_n with nullable N', () => {
      const semXy: XYTable = {
        id: 't-xy-sem',
        name: 'SEM Zero N',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2, 3, 4, 5],
        subcolumnFormat: 'mean_sem_n',
        subcolumnCount: 3,
        series: [
          {
            id: 's1',
            name: 'S1',
            subcolumns: [
              [999, 20, 30, 40, 50],
              [1, 1, 1, 1, 1],
              [0, 4, 4, 4, 4],
            ],
          },
        ],
        exclusions: [],
      };
      const semFit = evalAnalysis(semXy, {
        kind: 'nonlinear_regression',
        equationId: 'linear',
        weighting: '1/SD2',
        ciMethod: 'asymptotic',
      });
      if (semFit.kind !== 'nonlinear_regression') throw new Error('expected nlreg');
      expect(semFit.fits[0]!.nPoints).toBe(4);
      expect(semFit.fits[0]!.residuals.every((r) => r.rowIndex !== 0)).toBe(true);

      // 4-subcolumn mean_ci_n with nullable N
      const ci4Xy: XYTable = {
        id: 't-xy-ci4',
        name: '4-Col CI XY',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2, 3, 4],
        subcolumnFormat: 'mean_ci_n',
        subcolumnCount: 4,
        series: [
          {
            id: 's1',
            name: 'S1',
            subcolumns: [
              [10, 20, 30, 40],
              [9, 18, 25, 30], // ci_lower
              [11, 22, 35, 50], // ci_upper (halfwidths 1, 2, 5, 10)
              [null, null, null, null], // nullable n
            ],
          },
        ],
        exclusions: [],
      };
      const ci4Fit = evalAnalysis(ci4Xy, {
        kind: 'nonlinear_regression',
        equationId: 'linear',
        weighting: '1/SD2',
        ciMethod: 'asymptotic',
      });
      if (ci4Fit.kind !== 'nonlinear_regression') throw new Error('expected nlreg');
      expect(ci4Fit.fits[0]!.nPoints).toBe(4);
      const w0 = ci4Fit.fits[0]!.residuals[0]!.weight;
      const w3 = ci4Fit.fits[0]!.residuals[3]!.weight;
      // halfwidth ratio is 10:1 => weight ratio is 100:1
      expect(w0 / w3).toBeCloseTo(100, 3);
    });
  });

  // ==========================================================================
  // M7: autoAnalyzeTable staggered-missing MV fallback & non-empty PartsOfWhole descriptive
  // ==========================================================================
  describe('M7: autoAnalyzeTable PCA complete-case guard & PartsOfWhole descriptive', () => {
    it('falls back to correlation on staggered-missing MultipleVariablesTable with < 3 complete rows', () => {
      const mv: MultipleVariablesTable = {
        id: 't-mv-m7',
        name: 'Staggered Missing',
        kind: 'multiple_variables',
        columns: [
          { id: 'v1', name: 'V1', kind: 'numeric', values: [null, 2, 3, 4] },
          { id: 'v2', name: 'V2', kind: 'numeric', values: [1, null, 3, 4] },
          { id: 'v3', name: 'V3', kind: 'numeric', values: [1, 2, null, 4] },
        ],
        exclusions: [],
      };
      const res = autoAnalyzeTable(makeWs(mv), mv.id, { now: NOW });
      expect(res.chosenSpec.kind).toBe('correlation');
      expect(res.evaluatedResult.kind).toBe('correlation');
    });

    it('produces non-empty descriptive groups on PartsOfWholeTable', () => {
      const pow: PartsOfWholeTable = {
        id: 't-pow-m7',
        name: 'Slices',
        kind: 'parts_of_whole',
        slices: [
          { id: 's1', label: 'A', value: 60 },
          { id: 's2', label: 'B', value: 40 },
        ],
        exclusions: [],
      };
      const res = autoAnalyzeTable(makeWs(pow), pow.id, { now: NOW });
      expect(res.evaluatedResult.kind).toBe('descriptive');
      if (res.evaluatedResult.kind === 'descriptive') {
        expect(res.evaluatedResult.groups.length).toBe(1);
        expect(res.evaluatedResult.groups[0]!.n).toBe(2);
      }
    });
  });

  // ==========================================================================
  // L1: extractNamedNumericGroups missing & excluded counts
  // ==========================================================================
  describe('L1: missing and excluded counts in extractNamedNumericGroups', () => {
    it('populates missing on grouped/nested/xy/multiple_variables and excluded on multiple_variables', () => {
      const mv: MultipleVariablesTable = {
        id: 't-mv-l1',
        name: 'MV Counts',
        kind: 'multiple_variables',
        columns: [
          { id: 'x1', name: 'X1', kind: 'numeric', values: [null, 10, 20, 30, 999] },
        ],
        exclusions: [makeExcl('ex-4', 'x1', 4)],
      };
      const mvDesc = evalAnalysis(mv, { kind: 'descriptive' });
      if (mvDesc.kind !== 'descriptive') throw new Error('expected descriptive');
      expect(mvDesc.groups[0]).toMatchObject({ n: 3, missing: 1, excluded: 1 });

      const grp: GroupedTable = {
        id: 't-grp-l1',
        name: 'Grp Counts',
        kind: 'grouped',
        rowLabels: ['R1', 'R2', 'R3'],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        groups: [{ id: 'g1', name: 'G1', subcolumns: [[null, 10, 99]] }],
        exclusions: [makeExcl('ex-g', 'g1', 2)],
      };
      const grpDesc = evalAnalysis(grp, { kind: 'descriptive' });
      if (grpDesc.kind !== 'descriptive') throw new Error('expected descriptive');
      expect(grpDesc.groups[0]).toMatchObject({ n: 1, missing: 1, excluded: 1 });

      const nst: NestedTable = {
        id: 't-nst-l1',
        name: 'Nested Counts',
        kind: 'nested',
        groups: [
          { id: 'g1', name: 'G1', replicates: [{ id: 'r1', name: 'R1', values: [null, 5, 6, 99] }] },
        ],
        exclusions: [makeExcl('ex-n', 'g1', 3, 0)],
      };
      const nstDesc = evalAnalysis(nst, { kind: 'descriptive' });
      if (nstDesc.kind !== 'descriptive') throw new Error('expected descriptive');
      expect(nstDesc.groups[0]).toMatchObject({ n: 2, missing: 1, excluded: 1 });

      const xy: XYTable = {
        id: 't-xy-l1',
        name: 'XY Counts',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2, 3],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [{ id: 's1', name: 'S1', subcolumns: [[null, 10, 20]] }],
        exclusions: [makeExcl('ex-x2', '__x__', 2)],
      };
      const xyDesc = evalAnalysis(xy, { kind: 'descriptive' });
      if (xyDesc.kind !== 'descriptive') throw new Error('expected descriptive');
      expect(xyDesc.groups[0]).toMatchObject({ n: 1, missing: 1, excluded: 1 });
    });
  });

  // ==========================================================================
  // L2: Unpaired ROC DeLong label & XY replicateCounts
  // ==========================================================================
  describe('L2: Unpaired ROC DeLong label & XY replicateCounts', () => {
    it('labels unpaired 2-curve DeLong comparison accurately (never Paired)', () => {
      const rocTbl: ColumnTable = {
        id: 't-roc-l2',
        name: 'Biomarker ROC',
        kind: 'column',
        columns: [
          { id: 'ctrl1', name: 'Ctrl A', values: [1, 2, 3, 4, 5, 6] },
          { id: 'case1', name: 'Case A', values: [5, 6, 7, 8, 9, 10] },
          { id: 'ctrl2', name: 'Ctrl B', values: [1, 2, 3, 4, 5, 6] },
          { id: 'case2', name: 'Case B', values: [5, 6, 7, 8, 9, 10] },
        ],
        exclusions: [],
      };
      const res = autoAnalyzeTable(makeWs(rocTbl), rocTbl.id, { intent: 'roc', now: NOW });
      expect(res.findings.some((f) => f.includes('Unpaired DeLong AUC comparison'))).toBe(true);
      expect(res.findings.some((f) => f.includes('Paired DeLong AUC comparison'))).toBe(false);
    });

    it('computes accurate replicateCounts on single-replicate and summary XY tables', () => {
      const singleRepXy: XYTable = {
        id: 't-xy-10pt',
        name: '10-Point Curve',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [{ id: 's1', name: 'Y', subcolumns: [[2, 4, 6, 8, 10, 12, 14, 16, 18, 20]] }],
        exclusions: [],
      };
      const res1 = autoAnalyzeTable(makeWs(singleRepXy), singleRepXy.id, { now: NOW });
      expect(res1.inspection.replicateCounts).toEqual([10]);
      expect(res1.warnings.some((w) => w.includes('Underpowered sample size'))).toBe(false);

      const sumXyN1: XYTable = {
        id: 't-xy-n1',
        name: 'Summary N=1',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [1, 2, 3, 4, 5],
        subcolumnFormat: 'mean_sd_n',
        subcolumnCount: 3,
        series: [
          {
            id: 's1',
            name: 'Y',
            subcolumns: [
              [2, 4, 6, 8, 10],
              [0.5, 0.5, 0.5, 0.5, 0.5],
              [1, 1, 1, 1, 1],
            ],
          },
        ],
        exclusions: [],
      };
      const res2 = autoAnalyzeTable(makeWs(sumXyN1), sumXyN1.id, { now: NOW });
      expect(res2.inspection.replicateCounts).toEqual([1]);
      expect(res2.warnings.some((w) => w.includes('Underpowered sample size'))).toBe(true);
    });
  });
});
