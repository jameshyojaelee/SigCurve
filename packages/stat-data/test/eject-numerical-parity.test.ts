/**
 * Hard Numerical Parity Test Suite for Ejected Python (`analysis.py`) and R (`analysis.R`).
 *
 * Actually EXECUTES ejected Python scripts (via `.venv/bin/python`, fallback `python3`)
 * and ejected R scripts (via `Rscript --vanilla`) across all 8+ statistical families,
 * parses `SIGCURVE_PARITY_JSON: {...}` from stdout, and asserts strict numerical parity
 * against SigCurve's own `evaluateWorkspace(ws)` (`@sigcurve/stat-core`).
 */

import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
import {
  evaluateWorkspace,
  type ContingencyAnalysisResult,
  type NestedModelResult,
  type NonlinearRegressionResult,
  type OneWayAnovaResult,
  type RemlMixedResult,
  type RocAnalysisResult,
  type SurvivalAnalysisResult,
  type TwoSampleTestResult,
  type TwoWayAnovaResult,
} from '@sigcurve/stat-core';
import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type ColumnTable,
  type ContingencyTable,
  type GroupedTable,
  type NestedTable,
  type PostHocSpec,
  type SigCurveWorkspace,
  type SurvivalTable,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import { ejectToPythonScript } from '../src/export/eject-python.js';
import { ejectToRScript } from '../src/export/eject-r.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const VENV_PYTHON = path.join(REPO_ROOT, '.venv', 'bin', 'python');

function findPython(): string | null {
  if (existsSync(VENV_PYTHON)) return VENV_PYTHON;
  try {
    const out = execFileSync('which', ['python3'], { encoding: 'utf8' }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function findRscript(): string | null {
  try {
    const out = execFileSync('which', ['Rscript'], { encoding: 'utf8' }).trim();
    return out || null;
  } catch {
    return null;
  }
}

const PYTHON_BIN = findPython();
const RSCRIPT_BIN = findRscript();
const WORK_DIR = mkdtempSync(path.join(tmpdir(), 'sigcurve-parity-suite-'));

afterAll(() => {
  rmSync(WORK_DIR, { recursive: true, force: true });
});

function parseParityJson(stdout: string, label: string): Record<string, unknown> {
  const line = stdout
    .split(/\r?\n/)
    .find((l) => l.startsWith('SIGCURVE_PARITY_JSON: '));
  if (!line) {
    throw new Error(`Missing SIGCURVE_PARITY_JSON line in ${label} stdout:\n${stdout}`);
  }
  return JSON.parse(line.slice('SIGCURVE_PARITY_JSON: '.length)) as Record<string, unknown>;
}

async function runEjectedPair(
  tag: string,
  ws: SigCurveWorkspace,
  analysisId: string,
): Promise<{
  pyCode: string;
  rCode: string;
  pyStdout: string;
  rStdout: string;
  pyJson: Record<string, unknown> | null;
  rJson: Record<string, unknown> | null;
}> {
  const evaluated = evaluateWorkspace(ws);
  expect(evaluated.errors, `SigCurve evaluateWorkspace errors for ${tag}`).toEqual({});
  const wsWithSnap: SigCurveWorkspace = { ...ws, computedSnapshot: evaluated.snapshot };

  const pyCode = ejectToPythonScript(wsWithSnap, { analysisId });
  const rCode = ejectToRScript(wsWithSnap, { analysisId });

  let pyStdout = '';
  let pyJson: Record<string, unknown> | null = null;
  if (PYTHON_BIN) {
    const pyPath = path.join(WORK_DIR, `${tag}.py`);
    const svgPath = path.join(WORK_DIR, `${tag}.svg`);
    writeFileSync(pyPath, pyCode, 'utf8');
    const { stdout } = await execFileAsync(PYTHON_BIN, [pyPath, svgPath], {
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    pyStdout = stdout;
    pyJson = parseParityJson(pyStdout, `${tag} (Python)`);
  }

  let rStdout = '';
  let rJson: Record<string, unknown> | null = null;
  if (RSCRIPT_BIN) {
    const rPath = path.join(WORK_DIR, `${tag}.R`);
    const pdfPath = path.join(WORK_DIR, `${tag}.pdf`);
    writeFileSync(rPath, rCode, 'utf8');
    const { stdout } = await execFileAsync(RSCRIPT_BIN, ['--vanilla', rPath, pdfPath], {
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    rStdout = stdout;
    rJson = parseParityJson(rStdout, `${tag} (R)`);
  }

  return { pyCode, rCode, pyStdout, rStdout, pyJson, rJson };
}

function expectClose(
  actual: number,
  expected: number,
  { rel = 1e-4, abs = 1e-6, label = '' }: { rel?: number; abs?: number; label?: string } = {},
): void {
  expect(Number.isFinite(actual), `${label}: actual (${actual}) is not finite`).toBe(true);
  expect(Number.isFinite(expected), `${label}: expected (${expected}) is not finite`).toBe(true);
  const diff = Math.abs(actual - expected);
  const tol = Math.max(abs, rel * Math.abs(expected));
  expect(
    diff,
    `${label}: actual=${actual}, expected=${expected}, diff=${diff.toExponential(3)} > tol=${tol.toExponential(3)}`,
  ).toBeLessThanOrEqual(tol);
}

describe('Hard Numerical Parity: SigCurve stat-core vs Executed Python & R Scripts (8+ Families)', () => {
  it('Family 1: Unpaired Student & Welch t-test (t, df, pValue, meanDiff, 95% CI)', async () => {
    const makeWs = (method: 'student_t' | 'welch_t'): SigCurveWorkspace => {
      const ws = createEmptyWorkspace({ id: `ws-${method}`, name: `Parity ${method}` });
      const tbl: ColumnTable = {
        id: 'tbl-1',
        name: 'Two Groups',
        kind: 'column',
        columns: [
          { id: 'c-ctrl', name: 'Control', values: [10.2, 11.4, 9.8, 10.9, 11.1, 10.5, 9.9] },
          { id: 'c-trt', name: 'Treated', values: [15.8, 18.9, 13.4, 21.2, 16.5] },
        ],
        exclusions: [],
      };
      ws.tables.push(tbl);
      ws.analyses.push({
        id: 'an-1',
        name: method === 'student_t' ? 'Unpaired Student t-test' : 'Unpaired Welch t-test',
        sourceId: tbl.id,
        enabled: true,
        spec: {
          kind: 'two_sample_test',
          method,
          groupAId: 'c-ctrl',
          groupBId: 'c-trt',
          alpha: 0.05,
        },
      });
      const plot = createDefaultPlotSpec('plt-1', tbl, 'Two Groups');
      plot.analysisIds = ['an-1'];
      ws.plots.push(plot);
      return ws;
    };

    for (const method of ['student_t', 'welch_t'] as const) {
      const ws = makeWs(method);
      const sc = evaluateWorkspace(ws).snapshot.results['an-1'] as TwoSampleTestResult;
      const { pyCode, rCode, pyJson, rJson } = await runEjectedPair(`f1_${method}`, ws, 'an-1');

      if (method === 'welch_t') {
        expect(pyCode).toContain('equal_var=False');
        expect(rCode).toContain('var.equal = FALSE');
      } else {
        expect(pyCode).toContain('equal_var=True');
        expect(rCode).toContain('var.equal = TRUE');
      }

      for (const [lang, out] of [
        ['Python', pyJson],
        ['R', rJson],
      ] as const) {
        if (!out) continue;
        expectClose(out.t as number, sc.statistic, { rel: 1e-6, abs: 1e-6, label: `${method} ${lang} t` });
        expectClose(out.df as number, sc.df!, { rel: 1e-6, abs: 1e-6, label: `${method} ${lang} df` });
        expectClose(out.pValue as number, sc.pValue, { rel: 1e-6, abs: 1e-8, label: `${method} ${lang} p` });
        expectClose(out.meanDiff as number, sc.difference, { rel: 1e-6, abs: 1e-6, label: `${method} ${lang} diff` });
        expectClose(out.ciLower as number, sc.ciLower, { rel: 1e-6, abs: 1e-6, label: `${method} ${lang} ciLo` });
        expectClose(out.ciUpper as number, sc.ciUpper, { rel: 1e-6, abs: 1e-6, label: `${method} ${lang} ciHi` });
      }
    }
  });

  it.each(['paired_t', 'welch_t'] as const)(
    '%s keeps the chosen pair when only B is set and labels repeat',
    async (method) => {
      const ws = createEmptyWorkspace({ id: 'groups', name: 'Repeated labels' });
      const table: ColumnTable = {
        id: 'readings', kind: 'column', name: 'Readings', exclusions: [],
        columns: [
          { id: 'a', name: 'Same', values: [2, 4, 7, 10, null] },
          { id: 'b', name: 'Same', values: [3, 5, 9, 14, 12] },
          { id: 'c', name: 'Third', values: [8, 9, 13, 15, 19] },
        ],
      };
      ws.tables.push(table);
      ws.analyses.push({
        id: 'compare', name: 'Comparison', sourceId: table.id, enabled: true,
        spec: { kind: 'two_sample_test', method, groupBId: 'a' },
      });
      const result = evaluateWorkspace(ws).snapshot.results.compare as TwoSampleTestResult;
      expect(result).toMatchObject({ groupAId: 'b', groupBId: 'a' });
      // Paired uses B − A on four complete rows. Welch uses A − B on all readings.
      expect(result.difference).toBeCloseTo(method === 'paired_t' ? -2 : 2.85, 10);
      const { pyJson, rJson } = await runEjectedPair(`groups_${method}`, ws, 'compare');
      for (const out of [pyJson, rJson]) {
        if (!out) continue;
        expect(out.meanDiff).toBeCloseTo(result.difference, 8);
        expect(out.pValue).toBeCloseTo(result.pValue, 8);
      }
    },
  );

  it('Family 2: Paired t-test, Ratio Paired t-test & Wilcoxon Signed-Rank (Pratt & Classic with zeros/ties + row exclusion)', async () => {
    // 2A: Paired t-test with an active non-destructive exclusion on row 2 of Baseline
    const wsPaired = createEmptyWorkspace({ id: 'ws-paired', name: 'Paired Parity' });
    const tblPaired: ColumnTable = {
      id: 'tbl-p',
      name: 'Matched Subjects',
      kind: 'column',
      matchedRows: true,
      columns: [
        { id: 'pre', name: 'Baseline', values: [12.0, 15.2, 999.0, 14.1, 18.5, 20.0, 11.8, 16.4] },
        { id: 'post', name: 'Post-Tx', values: [16.5, 19.0, 17.5, 18.2, 24.0, 23.8, 15.1, 21.9] },
      ],
      exclusions: [
        {
          id: 'ex-row2',
          cellRef: { columnId: 'pre', subcolumnIndex: 0, rowIndex: 2 },
          active: true,
          source: 'manual',
          reason: 'Pipetting artifact',
          timestamp: '2026-01-01T00:00:00Z',
        },
      ],
    };
    wsPaired.tables.push(tblPaired);
    wsPaired.analyses.push(
      {
        id: 'an-paired-t',
        name: 'Paired t-test',
        sourceId: tblPaired.id,
        enabled: true,
        spec: { kind: 'two_sample_test', method: 'paired_t', groupAId: 'pre', groupBId: 'post' },
      },
      {
        id: 'an-ratio-t',
        name: 'Ratio Paired t-test',
        sourceId: tblPaired.id,
        enabled: true,
        spec: { kind: 'two_sample_test', method: 'ratio_paired_t', groupAId: 'pre', groupBId: 'post' },
      },
    );
    const evPaired = evaluateWorkspace(wsPaired).snapshot.results;

    const scPaired = evPaired['an-paired-t'] as TwoSampleTestResult;
    const resPaired = await runEjectedPair('f2_paired_t', wsPaired, 'an-paired-t');
    for (const [lang, out] of [
      ['Python', resPaired.pyJson],
      ['R', resPaired.rJson],
    ] as const) {
      if (!out) continue;
      expectClose(out.t as number, scPaired.statistic, { rel: 1e-6, abs: 1e-6, label: `paired_t ${lang} t` });
      expectClose(out.df as number, scPaired.df!, { rel: 1e-6, abs: 1e-6, label: `paired_t ${lang} df` });
      expectClose(out.pValue as number, scPaired.pValue, { rel: 1e-6, abs: 1e-8, label: `paired_t ${lang} p` });
      expectClose(out.meanDiff as number, scPaired.difference, { rel: 1e-6, abs: 1e-6, label: `paired_t ${lang} diff` });
    }

    const scRatio = evPaired['an-ratio-t'] as TwoSampleTestResult;
    const resRatio = await runEjectedPair('f2_ratio_paired_t', wsPaired, 'an-ratio-t');
    for (const [lang, out] of [
      ['Python', resRatio.pyJson],
      ['R', resRatio.rJson],
    ] as const) {
      if (!out) continue;
      expectClose(out.t as number, scRatio.statistic, { rel: 1e-6, abs: 1e-6, label: `ratio_t ${lang} t` });
      expectClose(out.pValue as number, scRatio.pValue, { rel: 1e-6, abs: 1e-8, label: `ratio_t ${lang} p` });
      expectClose(out.geometricMeanRatio as number, scRatio.effectSize.geometricMeanRatio!, {
        rel: 1e-6,
        abs: 1e-6,
        label: `ratio_t ${lang} gmr`,
      });
    }

    // 2B: Wilcoxon signed-rank WITH exact zeros and ties (BOTH Pratt AND classic Wilcoxon)
    const wsWilc = createEmptyWorkspace({ id: 'ws-wilc', name: 'Wilcoxon Zeros & Ties' });
    const tblWilc: ColumnTable = {
      id: 'tbl-w',
      name: 'Paired Zeros Ties',
      kind: 'column',
      matchedRows: true,
      columns: [
        { id: 'before', name: 'Before', values: [10, 12, 14, 15, 18, 20, 22, 25, 30, 35, 40, 42] },
        { id: 'after', name: 'After', values: [10, 14, 13, 15, 20, 23.5, 27, 23, 34, 41, 42, 46] },
      ],
      exclusions: [],
    };
    wsWilc.tables.push(tblWilc);
    wsWilc.analyses.push(
      {
        id: 'an-wilc-pratt',
        name: 'Wilcoxon Signed-Rank (Pratt)',
        sourceId: tblWilc.id,
        enabled: true,
        spec: {
          kind: 'two_sample_test',
          method: 'wilcoxon_signed_rank',
          groupAId: 'before',
          groupBId: 'after',
          zeroHandling: 'pratt',
          continuityCorrection: true,
        },
      },
      {
        id: 'an-wilc-classic',
        name: 'Wilcoxon Signed-Rank (Drop Zeros)',
        sourceId: tblWilc.id,
        enabled: true,
        spec: {
          kind: 'two_sample_test',
          method: 'wilcoxon_signed_rank',
          groupAId: 'before',
          groupBId: 'after',
          zeroHandling: 'wilcoxon',
          continuityCorrection: true,
        },
      },
    );
    const evWilc = evaluateWorkspace(wsWilc).snapshot.results;

    const scPratt = evWilc['an-wilc-pratt'] as TwoSampleTestResult;
    const scClassic = evWilc['an-wilc-classic'] as TwoSampleTestResult;
    // Confirm Pratt and drop-zeros actually produce distinct p-values on this zero-containing dataset!
    expect(Math.abs(scPratt.pValue - scClassic.pValue)).toBeGreaterThan(1e-3);

    const resPratt = await runEjectedPair('f2_wilcoxon_pratt', wsWilc, 'an-wilc-pratt');
    expect(resPratt.pyCode).toContain('zero_method="pratt"');
    for (const [lang, out] of [
      ['Python', resPratt.pyJson],
      ['R', resPratt.rJson],
    ] as const) {
      if (!out) continue;
      expectClose(out.statistic as number, scPratt.statistic, { rel: 1e-6, abs: 1e-6, label: `wilc pratt ${lang} W+` });
      expectClose(out.pValue as number, scPratt.pValue, { rel: 1e-6, abs: 1e-8, label: `wilc pratt ${lang} p` });
    }

    const resClassic = await runEjectedPair('f2_wilcoxon_classic', wsWilc, 'an-wilc-classic');
    for (const [lang, out] of [
      ['Python', resClassic.pyJson],
      ['R', resClassic.rJson],
    ] as const) {
      if (!out) continue;
      expectClose(out.statistic as number, scClassic.statistic, { rel: 1e-6, abs: 1e-6, label: `wilc classic ${lang} W+` });
      expectClose(out.pValue as number, scClassic.pValue, { rel: 1e-6, abs: 1e-8, label: `wilc classic ${lang} p` });
    }
  });

  it('Family 3: Mann-Whitney U (both exact no-ties and tied asymptotic with continuity correction)', async () => {
    const ws = createEmptyWorkspace({ id: 'ws-mw', name: 'Mann-Whitney Parity' });
    const tbl: ColumnTable = {
      id: 'tbl-mw',
      name: 'MW Data',
      kind: 'column',
      columns: [
        { id: 'gA', name: 'Vehicle', values: [4.1, 5.2, 5.2, 6.8, 7.0, 8.1, 6.8, 9.4] },
        { id: 'gB', name: 'Drug', values: [8.1, 9.9, 11.2, 10.5, 12.8, 14.0, 9.4] },
        { id: 'gC', name: 'NoTiesA', values: [1.1, 2.5, 3.8, 4.9, 6.2] },
        { id: 'gD', name: 'NoTiesB', values: [5.4, 7.3, 8.6, 9.1, 10.7, 11.9] },
      ],
      exclusions: [],
    };
    ws.tables.push(tbl);
    ws.analyses.push(
      {
        id: 'an-mw-ties',
        name: 'Mann-Whitney (Ties)',
        sourceId: tbl.id,
        enabled: true,
        spec: { kind: 'two_sample_test', method: 'mann_whitney', groupAId: 'gA', groupBId: 'gB' },
      },
      {
        id: 'an-mw-exact',
        name: 'Mann-Whitney (Exact)',
        sourceId: tbl.id,
        enabled: true,
        spec: { kind: 'two_sample_test', method: 'mann_whitney', groupAId: 'gC', groupBId: 'gD' },
      },
    );
    const ev = evaluateWorkspace(ws).snapshot.results;

    for (const anId of ['an-mw-ties', 'an-mw-exact'] as const) {
      const sc = ev[anId] as TwoSampleTestResult;
      const res = await runEjectedPair(`f3_${anId}`, ws, anId);
      for (const [lang, out] of [
        ['Python', res.pyJson],
        ['R', res.rJson],
      ] as const) {
        if (!out) continue;
        expectClose(out.statistic as number, sc.statistic, { rel: 1e-6, abs: 1e-6, label: `${anId} ${lang} U` });
        expectClose(out.pValue as number, sc.pValue, { rel: 1e-6, abs: 1e-8, label: `${anId} ${lang} p` });
      }
    }
  });

  it('Family 4: 1-Way ANOVA + Tukey HSD & Dunnett (unequal group sizes: F, df1, df2, pValue, adjusted pair p-values)', async () => {
    const ws = createEmptyWorkspace({ id: 'ws-anova1', name: '1-Way ANOVA Parity' });
    const tbl: ColumnTable = {
      id: 'tbl-a1',
      name: 'Dose Groups',
      kind: 'column',
      columns: [
        { id: 'ctrl', name: 'Vehicle', values: [10.2, 11.4, 9.8, 10.9, 11.1] },
        { id: 'low', name: 'LowDose', values: [11.8, 12.6, 11.3, 12.4] },
        { id: 'high', name: 'HighDose', values: [13.5, 14.2, 12.9, 14.8, 13.7, 14.1] },
      ],
      exclusions: [],
    };
    ws.tables.push(tbl);
    ws.analyses.push(
      {
        id: 'an-tukey',
        name: '1-Way ANOVA + Tukey HSD',
        sourceId: tbl.id,
        enabled: true,
        spec: { kind: 'one_way_anova', method: 'ordinary', postHoc: { method: 'tukey', family: 'all_pairs' } },
      },
      {
        id: 'an-dunnett',
        name: '1-Way ANOVA + Dunnett',
        sourceId: tbl.id,
        enabled: true,
        spec: {
          kind: 'one_way_anova',
          method: 'ordinary',
          postHoc: { method: 'dunnett', family: 'vs_control', controlGroupId: 'ctrl' },
        },
      },
    );
    const ev = evaluateWorkspace(ws).snapshot.results;

    for (const anId of ['an-tukey', 'an-dunnett'] as const) {
      const sc = ev[anId] as OneWayAnovaResult;
      const res = await runEjectedPair(`f4_${anId}`, ws, anId);
      for (const [lang, out] of [
        ['Python', res.pyJson],
        ['R', res.rJson],
      ] as const) {
        if (!out) continue;
        expectClose(out.f as number, sc.omnibus.statistic, { rel: 1e-6, abs: 1e-6, label: `${anId} ${lang} F` });
        expect(out.df1).toBe(sc.omnibus.df1);
        expect(out.df2).toBe(sc.omnibus.df2);
        expectClose(out.pValue as number, sc.omnibus.pValue, { rel: 1e-6, abs: 1e-8, label: `${anId} ${lang} p` });

        const outPairs = out.postHoc as Array<{ groupA: string; groupB: string; meanDiff: number; adjustedPValue: number }>;
        const scPairs = sc.postHoc!.comparisons;
        expect(outPairs.length).toBe(scPairs.length);
        for (const scComp of scPairs) {
          const match = outPairs.find(
            (p) => p.groupA === scComp.groupAName && p.groupB === scComp.groupBName,
          );
          expect(match, `${anId} ${lang} missing pair ${scComp.groupAName} vs ${scComp.groupBName}`).toBeDefined();
          expectClose(match!.meanDiff, scComp.meanDiff, {
            rel: 1e-6,
            abs: 1e-6,
            label: `${anId} ${lang} diff (${scComp.groupAName}-${scComp.groupBName})`,
          });
          expectClose(match!.adjustedPValue, scComp.adjustedPValue, {
            rel: 1e-4,
            abs: 1e-6,
            label: `${anId} ${lang} adjP (${scComp.groupAName}-${scComp.groupBName})`,
          });
        }
      }
    }
  });

  describe('pairwise comparisons after a one-way ANOVA', () => {
    const makeWs = (method: 'ordinary' | 'rm_one_way', postHoc: PostHocSpec): SigCurveWorkspace => {
      const ws = createEmptyWorkspace({ id: 'pairs', name: 'Pairs' });
      const table: ColumnTable = {
        id: 'readings', kind: 'column', name: 'Readings', exclusions: [],
        columns: [
          { id: 'a', name: 'A', values: [10.1, 11.2, 9.3, 10.6, 9.7, 12.4] },
          { id: 'b', name: 'B', values: [11.4, 11.6, 11.1, 10.9, 11.7, 12.6] },
          { id: 'c', name: 'C', values: [14.2, 15.1, 13.3, 15.9, 13.7, 16.4] },
          { id: 'd', name: 'D', values: [18.9, 19.7, 17.8, 18.2, 19.9, 20.1] },
        ],
      };
      ws.tables.push(table);
      ws.analyses.push({
        id: 'an', name: 'ANOVA', sourceId: table.id, enabled: true,
        spec: { kind: 'one_way_anova', method, postHoc },
      });
      return ws;
    };

    it.each([
      ['rm_one_way', 'dunnett'],
      ['rm_one_way', 'bky_fdr'],
      ['ordinary', 'bky_fdr'],
    ] as const)('%s with %s prints the adjusted p values of the app', async (method, postHoc) => {
      // At q = 0.2 the first stage rejects every pair.
      const ws = makeWs(method, postHoc === 'dunnett' ? { method: postHoc, controlGroupId: 'a' } : { method: postHoc, fdrQ: 0.2 });
      const wanted = (evaluateWorkspace(ws).snapshot.results.an as OneWayAnovaResult).postHoc!.comparisons;
      expect(wanted.every((c) => c.adjustedPValue > c.rawPValue!)).toBe(true);
      const { pyJson, rJson } = await runEjectedPair(`pairs_${method}_${postHoc}`, ws, 'an');
      for (const out of [pyJson, rJson]) {
        if (!out) continue;
        const pairs = out.postHoc as Array<{ groupA: string; groupB: string; adjustedPValue: number }>;
        expect(pairs.map((p) => [p.groupA, p.groupB])).toEqual(wanted.map((c) => [c.groupAName, c.groupBName]));
        pairs.forEach((p, i) =>
          expectClose(p.adjustedPValue, wanted[i]!.adjustedPValue, { rel: 1e-6, abs: 1e-10, label: `${p.groupA} vs ${p.groupB}` }),
        );
      }
    });

    it.each([
      ['ordinary', 'dunnett_t3'],
      ['ordinary', 'dunn'],
      ['rm_one_way', 'dunnett_t3'],
      ['rm_one_way', 'games_howell'],
    ] as const)('%s with %s says that the comparisons are missing', async (method, postHoc) => {
      const ws = makeWs(method, { method: postHoc });
      const wanted = evaluateWorkspace(ws).snapshot.results.an as OneWayAnovaResult;
      const { pyCode, rCode, pyJson, rJson } = await runEjectedPair(`missing_${method}_${postHoc}`, ws, 'an');
      for (const code of [pyCode, rCode]) {
        expect(code).toContain(`The pairwise comparisons (${postHoc}) are not included in this script.`);
      }
      for (const out of [pyJson, rJson]) {
        if (!out) continue;
        expect(out.postHoc).toBeUndefined();
        expectClose(out.pValue as number, wanted.omnibus.pValue, { rel: 1e-6, abs: 1e-12, label: 'p' });
      }
    });
  });

  it('Family 5: Unbalanced 2-Way ANOVA Type III SS (F, df, SS, pValue for row, column & interaction)', async () => {
    const ws = createEmptyWorkspace({ id: 'ws-anova2', name: '2-Way Type III Parity' });
    // Strongly unbalanced 2x3 design (n = 3, 2, 4 in WT; n = 2, 3, 2 in KO)
    const tbl: GroupedTable = {
      id: 'tbl-g2',
      name: 'Genotype x Drug',
      kind: 'grouped',
      rowFactorName: 'Genotype',
      columnFactorName: 'Treatment',
      rowLabels: ['WT', 'KO'],
      subcolumnFormat: 'replicates',
      subcolumnCount: 4,
      groups: [
        {
          id: 'veh',
          name: 'Vehicle',
          subcolumns: [
            [10.1, 10.5],
            [11.2, 10.8],
            [9.8, null],
            [null, null],
          ],
        },
        {
          id: 'low',
          name: 'Low',
          subcolumns: [
            [14.5, 12.1],
            [15.1, 11.7],
            [null, 12.5],
            [null, null],
          ],
        },
        {
          id: 'high',
          name: 'High',
          subcolumns: [
            [20.3, 13.0],
            [19.7, 13.8],
            [21.0, null],
            [19.9, null],
          ],
        },
      ],
      exclusions: [],
    };
    ws.tables.push(tbl);
    ws.analyses.push({
      id: 'an-2way',
      name: '2-Way ANOVA (Type III SS)',
      sourceId: tbl.id,
      enabled: true,
      spec: { kind: 'two_way_anova', method: 'ordinary_type3' },
    });

    const sc = evaluateWorkspace(ws).snapshot.results['an-2way'] as TwoWayAnovaResult;
    const res = await runEjectedPair('f5_two_way_type3', ws, 'an-2way');
    expect(res.pyCode).toContain('C(row_factor, Sum) * C(col_factor, Sum)');
    expect(res.pyCode).toContain('typ=3');
    expect(res.rCode).toContain('contr.sum');

    for (const [lang, out] of [
      ['Python', res.pyJson],
      ['R', res.rJson],
    ] as const) {
      if (!out) continue;
      const effs = out.effects as Record<string, { ss: number; df: number; f?: number; pValue?: number }>;
      for (const key of ['row_factor', 'column_factor', 'interaction'] as const) {
        const scEff = sc.effects.find((e) => e.source === key)!;
        expectClose(effs[key].ss, scEff.ss, { rel: 1e-5, abs: 1e-6, label: `2way ${lang} ${key} SS` });
        expect(effs[key].df).toBe(scEff.df);
        expectClose(effs[key].f!, scEff.f!, { rel: 1e-5, abs: 1e-6, label: `2way ${lang} ${key} F` });
        expectClose(effs[key].pValue!, scEff.pValue!, { rel: 1e-5, abs: 1e-8, label: `2way ${lang} ${key} p` });
      }
    }
  });

  it.each(['ordinary_type3', 'rm_row', 'rm_column', 'rm_both'] as const)(
    'two-way ANOVA %s keeps rows and groups with the same name apart',
    async (method) => {
      const ws = createEmptyWorkspace({ id: 'names', name: 'Repeated names' });
      const table: GroupedTable = {
        id: 'readings', kind: 'grouped', name: 'Readings', exclusions: [],
        rowLabels: ['r', 'r', 'q'], subcolumnFormat: 'replicates', subcolumnCount: 4,
        groups: [
          { id: 'a', name: 'Same', subcolumns: [[20.4, 20, 23], [18.1, 22.1, 22.7], [18.7, 22.4, 24.2], [23, 19.7, 24]] },
          { id: 'b', name: 'Same', subcolumns: [[21.1, 25.8, 24.2], [22.4, 25.8, 24.2], [21, 24.6, 27.1], [21.7, 24.9, 23]] },
          { id: 'c', name: 'Other', subcolumns: [[21.3, 23.5, 25.8], [21.9, 23.3, 25.5], [22.2, 25.7, 26.4], [23.4, 24.1, 28]] },
        ],
      };
      ws.tables.push(table);
      ws.analyses.push({ id: 'an', name: 'ANOVA', sourceId: table.id, enabled: true, spec: { kind: 'two_way_anova', method } });
      const { effects } = evaluateWorkspace(ws).snapshot.results.an as TwoWayAnovaResult;
      const { pyJson, rJson } = await runEjectedPair(`names_${method}`, ws, 'an');
      for (const out of [pyJson, rJson]) {
        if (!out) continue;
        const printed = out.effects as Record<string, { f: number; pValue: number }>;
        for (const source of ['row_factor', 'column_factor', 'interaction'] as const) {
          const wanted = effects.find((e) => e.source === source)!;
          expectClose(printed[source]!.f, wanted.f, { rel: 1e-6, abs: 1e-6, label: `${source} F` });
          expectClose(printed[source]!.pValue, wanted.pValue, { rel: 1e-6, abs: 1e-9, label: `${source} p` });
        }
      }
    },
  );

  it('Family 6: 4PL (steep partial curve) & 5PL (asymmetric S=0.35 LogEC50) + Asymmetrical Profile-Likelihood 95% CIs', async () => {
    // 6A: 4PL steep partial inhibitor curve (profile-likelihood CI differs noticeably from symmetric Wald CI!)
    const ws4 = createEmptyWorkspace({ id: 'ws-4pl', name: '4PL Profile CI Parity' });
    const tbl4: XYTable = {
      id: 'tbl-4pl',
      name: 'Inhibitor Dose-Response',
      kind: 'xy',
      xTitle: 'Log10[Inhibitor] (M)',
      yTitle: 'Viability (%)',
      xFormat: 'numbers',
      xValues: [-9.5, -9.0, -8.5, -8.0, -7.5, -7.0, -6.5, -6.0],
      subcolumnFormat: 'replicates',
      subcolumnCount: 2,
      series: [
        {
          id: 'cmpd-a',
          name: 'Compound A',
          subcolumns: [
            [99.2, 97.4, 94.8, 86.5, 55.2, 23.8, 12.1, 8.9],
            [96.8, 95.1, 92.6, 82.9, 51.0, 26.4, 14.5, 10.2],
          ],
        },
      ],
      exclusions: [],
    };
    ws4.tables.push(tbl4);
    ws4.analyses.push({
      id: 'an-4pl',
      name: '4PL Nonlinear Regression',
      sourceId: tbl4.id,
      enabled: true,
      spec: {
        kind: 'nonlinear_regression',
        equationId: 'log_inhibitor_4pl',
        ciMethod: 'profile_likelihood',
      },
    });
    const sc4 = evaluateWorkspace(ws4).snapshot.results['an-4pl'] as NonlinearRegressionResult;
    const scFit4 = sc4.fits[0]!;
    const res4 = await runEjectedPair('f6_4pl_profile_ci', ws4, 'an-4pl');

    expect(res4.pyCode).toContain('_profile_likelihood_ci');
    expect(res4.pyCode).toContain('stats.f.ppf');
    expect(res4.pyCode).toContain('optimize.brentq');
    expect(res4.rCode).toContain('profile_ci_r');

    for (const [lang, out] of [
      ['Python', res4.pyJson],
      ['R', res4.rJson],
    ] as const) {
      if (!out) continue;
      const fit = (out.fits as Array<Record<string, unknown>>)[0]!;
      expectClose(fit.rSquared as number, scFit4.rSquared, { rel: 1e-4, abs: 1e-5, label: `4PL ${lang} R2` });
      const params = fit.parameters as Record<
        string,
        { value: number; profileCiLower: number | null; profileCiUpper: number | null }
      >;
      for (const pName of ['Bottom', 'Top', 'LogIC50', 'HillSlope'] as const) {
        const scP = scFit4.parameters.find((p) => p.name === pName)!;
        expectClose(params[pName].value, scP.value, { rel: 1e-3, abs: 1e-4, label: `4PL ${lang} ${pName}` });
        if (scP.ciLower !== null && params[pName].profileCiLower !== null) {
          expectClose(params[pName].profileCiLower!, scP.ciLower, {
            rel: 1e-2,
            abs: 1e-3,
            label: `4PL ${lang} ${pName} profileCiLower`,
          });
        }
        if (scP.ciUpper !== null && params[pName].profileCiUpper !== null) {
          expectClose(params[pName].profileCiUpper!, scP.ciUpper, {
            rel: 1e-2,
            abs: 1e-3,
            label: `4PL ${lang} ${pName} profileCiUpper`,
          });
        }
      }
    }

    // 6B: Asymmetric 5PL (S = 0.35) verifying EXACT LogEC50 parameterization (NEVER LogXb!) + profile CI
    const eval5pl = (x: number, b: number, t: number, logEc50: number, h: number, s: number): number => {
      const logXb = logEc50 + Math.log10(Math.pow(2, 1 / s) - 1) / h;
      return b + (t - b) / Math.pow(1 + Math.pow(10, (logXb - x) * h), s);
    };
    const xs5 = [-10.0, -9.25, -8.5, -7.75, -7.0, -6.25, -5.5, -4.75, -4.0];
    const noise1 = [0.4, -0.5, 0.7, -0.3, 0.6, -0.4, 0.5, -0.2, 0.3];
    const noise2 = [-0.3, 0.6, -0.4, 0.5, -0.5, 0.3, -0.6, 0.4, -0.2];
    const ws5 = createEmptyWorkspace({ id: 'ws-5pl', name: '5PL Asymmetric LogEC50 Parity' });
    const tbl5: XYTable = {
      id: 'tbl-5pl',
      name: 'Asymmetric 5PL ELISA',
      kind: 'xy',
      xTitle: 'Log10[Ligand]',
      yTitle: 'Signal (OD450)',
      xFormat: 'numbers',
      xValues: xs5,
      subcolumnFormat: 'replicates',
      subcolumnCount: 2,
      series: [
        {
          id: 's-5pl',
          name: 'AsymCurve',
          subcolumns: [
            xs5.map((x, i) => Number((eval5pl(x, 5.0, 100.0, -7.2, -1.3, 0.35) + noise1[i]!).toFixed(4))),
            xs5.map((x, i) => Number((eval5pl(x, 5.0, 100.0, -7.2, -1.3, 0.35) + noise2[i]!).toFixed(4))),
          ],
        },
      ],
      exclusions: [],
    };
    ws5.tables.push(tbl5);
    ws5.analyses.push({
      id: 'an-5pl',
      name: '5PL Asymmetric Regression',
      sourceId: tbl5.id,
      enabled: true,
      spec: {
        kind: 'nonlinear_regression',
        equationId: 'asymmetric_5pl',
        ciMethod: 'profile_likelihood',
      },
    });
    const sc5 = evaluateWorkspace(ws5).snapshot.results['an-5pl'] as NonlinearRegressionResult;
    const scFit5 = sc5.fits[0]!;
    const res5 = await runEjectedPair('f6_5pl_asymmetric', ws5, 'an-5pl');

    expect(res5.pyCode).toContain('_log10_2_pow_inv_s_minus_1');
    expect(res5.rCode).toContain('log10_2_inv_s_m1');

    for (const [lang, out] of [
      ['Python', res5.pyJson],
      ['R', res5.rJson],
    ] as const) {
      if (!out) continue;
      const fit = (out.fits as Array<Record<string, unknown>>)[0]!;
      expectClose(fit.rSquared as number, scFit5.rSquared, { rel: 1e-4, abs: 1e-5, label: `5PL ${lang} R2` });
      const params = fit.parameters as Record<
        string,
        { value: number; profileCiLower: number | null; profileCiUpper: number | null }
      >;
      for (const pName of ['Bottom', 'Top', 'LogEC50', 'HillSlope', 'S'] as const) {
        const scP = scFit5.parameters.find((p) => p.name === pName)!;
        expectClose(params[pName].value, scP.value, { rel: 1e-2, abs: 1e-3, label: `5PL ${lang} ${pName}` });
      }
      // Verify LogEC50 is near -7.2 (NOT LogXb which is ~ -7.81 for S=0.35, Hill=-1.3!)
      expectClose(params.LogEC50.value, -7.2, { rel: 0.02, abs: 0.05, label: `5PL ${lang} true LogEC50` });
      const scEc50 = scFit5.parameters.find((p) => p.name === 'LogEC50')!;
      expectClose(params.LogEC50.profileCiLower!, scEc50.ciLower!, {
        rel: 1e-2,
        abs: 1e-3,
        label: `5PL ${lang} LogEC50 profileCiLower`,
      });
      expectClose(params.LogEC50.profileCiUpper!, scEc50.ciUpper!, {
        rel: 1e-2,
        abs: 1e-3,
        label: `5PL ${lang} LogEC50 profileCiUpper`,
      });
    }
  });

  it('Family 7: Kaplan-Meier Survival + Log-rank chi2/pValue, Midpoint Median Survival & Mantel-Haenszel + Log-rank HR', async () => {
    const ws = createEmptyWorkspace({ id: 'ws-surv', name: 'Survival Parity' });
    // Arm 1 has 8 subjects with uncensored events hitting S(t)=0.5 at t=20 -> midpoint median (20+28)/2 = 24!
    const tbl: SurvivalTable = {
      id: 'tbl-surv',
      name: 'Xenograft OS',
      kind: 'survival',
      timeTitle: 'Days',
      arms: [
        {
          id: 'arm-veh',
          name: 'Vehicle',
          times: [10, 14, 18, 20, 28, 32, 36, 42],
          status: [1, 1, 1, 1, 1, 1, 0, 1],
        },
        {
          id: 'arm-tx',
          name: 'ComboTx',
          times: [18, 24, 30, 35, 40, 48, 55, 62],
          status: [1, 0, 1, 1, 0, 1, 0, 0],
        },
      ],
      exclusions: [],
    };
    ws.tables.push(tbl);
    ws.analyses.push({
      id: 'an-surv',
      name: 'Kaplan-Meier + Log-rank',
      sourceId: tbl.id,
      enabled: true,
      spec: { kind: 'survival', comparisonTest: 'log_rank', ciType: 'log_log', alpha: 0.05 },
    });

    const sc = evaluateWorkspace(ws).snapshot.results['an-surv'] as SurvivalAnalysisResult;
    const res = await runEjectedPair('f7_survival_km', ws, 'an-surv');

    expect(res.pyCode).toContain('_km_greenwood_loglog');
    expect(res.pyCode).toContain('_survival_hazard_ratios');
    expect(res.rCode).toContain('survival_hazard_ratios_r');

    for (const [lang, out] of [
      ['Python', res.pyJson],
      ['R', res.rJson],
    ] as const) {
      if (!out) continue;
      const cmp = out.comparison as { chi2: number; df: number; pValue: number };
      expectClose(cmp.chi2, sc.comparison!.chi2, { rel: 1e-6, abs: 1e-6, label: `KM ${lang} logrank chi2` });
      expect(cmp.df).toBe(sc.comparison!.df);
      expectClose(cmp.pValue, sc.comparison!.pValue, { rel: 1e-6, abs: 1e-8, label: `KM ${lang} logrank p` });

      const arms = out.arms as Array<{ arm: string; medianSurvival: number | null; curve?: Array<{ time: number; survival: number; ciLower: number; ciUpper: number }> }>;
      expect(arms.length).toBe(2);
      // Vehicle hits S(t)=0.5 exactly at t=20, next drop at t=28 -> midpoint 24.0 in SigCurve, Python & R!
      expectClose(arms[0]!.medianSurvival!, sc.curves[0]!.medianSurvival!, {
        rel: 1e-6,
        abs: 1e-6,
        label: `KM ${lang} Vehicle median`,
      });
      expect(arms[0]!.medianSurvival).toBeCloseTo(24.0, 6);

      // Verify Greenwood / log-log KM CI points on Python
      if (arms[0]!.curve) {
        for (let k = 0; k < sc.curves[0]!.points.length; k++) {
          const scPt = sc.curves[0]!.points[k]!;
          const pyPt = arms[0]!.curve[k]!;
          expectClose(pyPt.survival, scPt.survival, { rel: 1e-6, abs: 1e-6, label: `KM Python S(${scPt.time})` });
          expectClose(pyPt.ciLower, scPt.ciLower, { rel: 1e-6, abs: 1e-6, label: `KM Python ciLo(${scPt.time})` });
          expectClose(pyPt.ciUpper, scPt.ciUpper, { rel: 1e-6, abs: 1e-6, label: `KM Python ciHi(${scPt.time})` });
        }
      }

      const hr = out.hazardRatio as {
        mantelHaenszel: { hr: number; ciLower: number; ciUpper: number };
        logRank: { hr: number; ciLower: number; ciUpper: number };
      };
      expectClose(hr.mantelHaenszel.hr, sc.hazardRatio!.mantelHaenszel.hr, {
        rel: 1e-6,
        abs: 1e-6,
        label: `KM ${lang} MH HR`,
      });
      expectClose(hr.mantelHaenszel.ciLower, sc.hazardRatio!.mantelHaenszel.ciLower, {
        rel: 1e-6,
        abs: 1e-6,
        label: `KM ${lang} MH CI lo`,
      });
      expectClose(hr.mantelHaenszel.ciUpper, sc.hazardRatio!.mantelHaenszel.ciUpper, {
        rel: 1e-6,
        abs: 1e-6,
        label: `KM ${lang} MH CI hi`,
      });
      expectClose(hr.logRank.hr, sc.hazardRatio!.logRank.hr, {
        rel: 1e-6,
        abs: 1e-6,
        label: `KM ${lang} LR HR`,
      });
    }

    // Also verify Gehan-Breslow-Wilcoxon (risk-set weights N_i, NOT R survdiff(rho=1) Peto-Peto!)
    ws.analyses.push({
      id: 'an-surv-gbw',
      name: 'Gehan-Breslow-Wilcoxon Survival',
      sourceId: tbl.id,
      enabled: true,
      spec: { kind: 'survival', comparisonTest: 'gehan_breslow_wilcoxon', ciType: 'log_log', alpha: 0.05 },
    });
    const scGbw = evaluateWorkspace(ws).snapshot.results['an-surv-gbw'] as SurvivalAnalysisResult;
    const resGbw = await runEjectedPair('f7_survival_gbw', ws, 'an-surv-gbw');
    for (const [lang, out] of [
      ['Python', resGbw.pyJson],
      ['R', resGbw.rJson],
    ] as const) {
      if (!out) continue;
      const cmp = out.comparison as { chi2: number; df: number; pValue: number };
      expectClose(cmp.chi2, scGbw.comparison!.chi2, { rel: 1e-6, abs: 1e-6, label: `GBW ${lang} chi2` });
      expectClose(cmp.pValue, scGbw.comparison!.pValue, { rel: 1e-6, abs: 1e-8, label: `GBW ${lang} p` });
    }
  });

  it("Family 8: Fisher's Exact + Baptista-Pike 95% OR CI (vs Woolf) AND ROC AUC + DeLong 1988 SE", async () => {
    // 8A: Small-count 2x2 Contingency table where Baptista-Pike noticeably differs from Woolf logit CI
    const wsCt = createEmptyWorkspace({ id: 'ws-ct', name: 'Contingency Baptista-Pike Parity' });
    const tblCt: ContingencyTable = {
      id: 'tbl-ct',
      name: 'Treatment Response',
      kind: 'contingency',
      rowLabels: ['Responder', 'Non-Responder'],
      columns: [
        { id: 'tx', name: 'Drug', counts: [11, 3] },
        { id: 'plc', name: 'Placebo', counts: [2, 12] },
      ],
      exclusions: [],
    };
    wsCt.tables.push(tblCt);
    wsCt.analyses.push({
      id: 'an-ct',
      name: "Fisher's Exact + Baptista-Pike OR CI",
      sourceId: tblCt.id,
      enabled: true,
      spec: { kind: 'contingency', method: 'fisher_exact', ciMethod: 'baptista_pike', alpha: 0.05 },
    });

    const scCt = evaluateWorkspace(wsCt).snapshot.results['an-ct'] as ContingencyAnalysisResult;
    const resCt = await runEjectedPair('f8_contingency_bp', wsCt, 'an-ct');

    expect(resCt.pyCode).toContain('_baptista_pike_or_ci');
    expect(resCt.pyCode).toContain('_woolf_or_ci');
    expect(resCt.rCode).toContain('baptista_pike_or_ci_r');

    for (const [lang, out] of [
      ['Python', resCt.pyJson],
      ['R', resCt.rJson],
    ] as const) {
      if (!out) continue;
      expectClose(out.pValue as number, scCt.pValue, { rel: 1e-6, abs: 1e-8, label: `Fisher ${lang} p` });
      expectClose(out.oddsRatio as number, scCt.effectSizes!.oddsRatio.estimate, {
        rel: 1e-6,
        abs: 1e-6,
        label: `Fisher ${lang} OR`,
      });
      const bp = out.baptistaPikeCi as [number, number];
      expectClose(bp[0], scCt.effectSizes!.oddsRatio.ciLower, { rel: 1e-5, abs: 1e-6, label: `BP ${lang} lo` });
      expectClose(bp[1], scCt.effectSizes!.oddsRatio.ciUpper, { rel: 1e-5, abs: 1e-6, label: `BP ${lang} hi` });
      // Confirm Baptista-Pike CI genuinely differs from Woolf logit CI on this small-count table
      const wf = out.woolfCi as [number, number];
      expect(Math.abs(bp[1] - wf[1])).toBeGreaterThan(0.5);
    }

    // 8A-zero: Zero-cell 2x2 table (OR = Inf, Baptista-Pike finite lower bound, unbounded upper)
    const wsCtZero = createEmptyWorkspace({ id: 'ws-ct0', name: 'Zero-Cell Contingency' });
    wsCtZero.tables.push({
      id: 'tbl-ct0',
      name: 'Zero Cell',
      kind: 'contingency',
      rowLabels: ['Yes', 'No'],
      columns: [
        { id: 'tx', name: 'Drug', counts: [8, 2] },
        { id: 'plc', name: 'Placebo', counts: [0, 10] },
      ],
      exclusions: [],
    });
    wsCtZero.analyses.push({
      id: 'an-ct0',
      name: 'Zero-Cell Fisher + Baptista-Pike',
      sourceId: 'tbl-ct0',
      enabled: true,
      spec: { kind: 'contingency', method: 'fisher_exact', ciMethod: 'baptista_pike', alpha: 0.05 },
    });
    const scCt0 = evaluateWorkspace(wsCtZero).snapshot.results['an-ct0'] as ContingencyAnalysisResult;
    const resCt0 = await runEjectedPair('f8_contingency_zero_cell', wsCtZero, 'an-ct0');
    for (const [lang, out] of [
      ['Python', resCt0.pyJson],
      ['R', resCt0.rJson],
    ] as const) {
      if (!out) continue;
      expectClose(out.pValue as number, scCt0.pValue, { rel: 1e-6, abs: 1e-8, label: `ZeroCell Fisher ${lang} p` });
      expect(out.oddsRatio).toBeNull(); // Infinity serialized as null in JSON
      const bp = out.baptistaPikeCi as [number, number | null];
      expectClose(bp[0], scCt0.effectSizes!.oddsRatio.ciLower, { rel: 1e-5, abs: 1e-6, label: `ZeroCell BP ${lang} lo` });
      expect(bp[1]).toBeNull();
    }

    // 8B: ROC AUC + DeLong 1988 SE (with ties across controls & cases!)
    const wsRoc = createEmptyWorkspace({ id: 'ws-roc', name: 'ROC DeLong Parity' });
    const tblRoc: ColumnTable = {
      id: 'tbl-roc',
      name: 'Biomarker Scores',
      kind: 'column',
      columns: [
        { id: 'ctrl', name: 'Healthy', values: [1.2, 2.3, 1.8, 3.1, 2.5, 2.9, 1.5, 3.4, 2.1, 2.9, 1.8] },
        { id: 'case', name: 'Disease', values: [3.0, 4.2, 3.8, 5.1, 2.9, 4.7, 3.5, 5.5, 4.0, 4.9, 3.1] },
      ],
      exclusions: [],
    };
    wsRoc.tables.push(tblRoc);
    wsRoc.analyses.push({
      id: 'an-roc',
      name: 'ROC Curve (DeLong)',
      sourceId: tblRoc.id,
      enabled: true,
      spec: { kind: 'roc', controlColumnId: 'ctrl', caseColumnId: 'case', seMethod: 'delong', alpha: 0.05 },
    });

    const scRoc = evaluateWorkspace(wsRoc).snapshot.results['an-roc'] as RocAnalysisResult;
    const scCurve = scRoc.curves[0]!;
    const resRoc = await runEjectedPair('f8_roc_delong', wsRoc, 'an-roc');

    expect(resRoc.pyCode).toContain('_delong_roc_auc_se');
    expect(resRoc.rCode).toContain('delong_roc_r');

    for (const [lang, out] of [
      ['Python', resRoc.pyJson],
      ['R', resRoc.rJson],
    ] as const) {
      if (!out) continue;
      const curve = (out.curves as Array<{ auc: number; se: number; ciLower: number; ciUpper: number }>)[0]!;
      expectClose(curve.auc, scCurve.auc, { rel: 1e-6, abs: 1e-6, label: `ROC ${lang} AUC` });
      expectClose(curve.se, scCurve.se, { rel: 1e-6, abs: 1e-6, label: `ROC ${lang} DeLong SE` });
      expectClose(curve.ciLower, scCurve.ciLower, { rel: 1e-6, abs: 1e-6, label: `ROC ${lang} CI lo` });
      expectClose(curve.ciUpper, scCurve.ciUpper, { rel: 1e-6, abs: 1e-6, label: `ROC ${lang} CI hi` });
    }
  });

  it('Hardening: Method Provenance header emits full MethodSignature (evaluated & unevaluated) and blocks newline code injection', async () => {
    const ws = createEmptyWorkspace({
      id: 'ws-inj',
      name: 'Evil\nimport os; raise RuntimeError("PY_INJ")\nstop("R_INJ")',
    });
    const tbl: ColumnTable = {
      id: 't-inj',
      name: 'Tbl\r\n__import__("os").system("echo PWN")',
      kind: 'column',
      columns: [
        { id: 'c1', name: 'Ctrl', values: [1, 2, 3, 4] },
        { id: 'c2', name: 'Trt', values: [5, 6, 7, 8] },
      ],
      exclusions: [],
    };
    ws.tables.push(tbl);
    ws.analyses.push({
      id: 'an-inj',
      name: 'Welch\nINJECTED_LINE <- 1\nassert False',
      sourceId: tbl.id,
      enabled: true,
      spec: { kind: 'two_sample_test', method: 'welch_t' },
    });

    // Verify full MethodSignature provenance header is emitted EVEN on an UN-evaluated workspace (no computedSnapshot)!
    const pyUneval = ejectToPythonScript(ws, { analysisId: 'an-inj' });
    const rUneval = ejectToRScript(ws, { analysisId: 'an-inj' });
    for (const code of [pyUneval, rUneval]) {
      expect(code).toContain('# Method Provenance & Parity');
      expect(code).toContain('#   Method:');
      expect(code).toContain('#   Variant:');
      expect(code).toContain('#   Citation:');
      expect(code).toContain('#   Prism Parity:');
      expect(code).toContain('#   Known Divergences:');
      expect(code).toContain('[welch_t]');
    }

    const { pyCode, rCode } = await runEjectedPair('f9_injection_guard', ws, 'an-inj');
    expect(pyCode).toContain('# Method Provenance & Parity');
    expect(pyCode).toContain('#   Method:');
    expect(pyCode).toContain('#   Citation:');
    expect(rCode).toContain('# Method Provenance & Parity');
    expect(rCode).toContain('#   Method:');
    expect(rCode).toContain('#   Citation:');
    expect(pyCode).not.toMatch(/^import os; raise/m);
    expect(pyCode).not.toMatch(/^__import__/m);
    expect(pyCode).not.toMatch(/^assert False/m);
    expect(rCode).not.toMatch(/^stop\("R_INJ"\)/m);
    expect(rCode).not.toMatch(/^INJECTED_LINE <- 1/m);
  });

  it('Red-Team Regressions (#219): 0-event survival & alpha=0.01, nested repeated-name lme, Bonferroni/BH post-hoc, 3x3 Fisher, 1-way REML, 2-curve DeLong ROC & 5PL 1/Y2 profile CI', async () => {
    // 1. Survival with 0-event arm + alpha = 0.01 (Python NoneType format guard + R dynamic LCL/UCL)
    const wsS0 = createEmptyWorkspace({ id: 'ws-s0', name: 'Zero-Event Arm Alpha 0.01' });
    wsS0.tables.push({
      id: 't-s0',
      name: 'Zero Event OS',
      kind: 'survival',
      arms: [
        {
          id: 'a1',
          name: 'Ctrl',
          times: [5, 8, 10, 12, 15, 18, 20, 22, 25, 28, 30, 35, 40, 45],
          status: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
        },
        { id: 'a2', name: 'Cured', times: [10, 20, 30, 40, 50, 60], status: [0, 0, 0, 0, 0, 0] },
      ],
      exclusions: [],
    });
    wsS0.analyses.push({
      id: 'an-s0',
      name: 'KM alpha=0.01',
      sourceId: 't-s0',
      enabled: true,
      spec: { kind: 'survival', comparisonTest: 'log_rank', alpha: 0.01 },
    });
    const scS0 = evaluateWorkspace(wsS0).snapshot.results['an-s0'] as SurvivalAnalysisResult;
    const resS0 = await runEjectedPair('rt1_surv_zero_event', wsS0, 'an-s0');
    for (const [lang, out] of [
      ['Python', resS0.pyJson],
      ['R', resS0.rJson],
    ] as const) {
      if (!out) continue;
      const arms = out.arms as Array<{ medianCiLower: number | null; medianCiUpper: number | null }>;
      if (scS0.curves[0]!.medianCiLower !== null) {
        expectClose(arms[0]!.medianCiLower!, scS0.curves[0]!.medianCiLower!, { rel: 1e-6, abs: 1e-6, label: `s0 ${lang} 99% medLo` });
      } else {
        expect(arms[0]!.medianCiLower).toBeNull();
      }
      if (scS0.curves[0]!.medianCiUpper !== null) {
        expectClose(arms[0]!.medianCiUpper!, scS0.curves[0]!.medianCiUpper!, { rel: 1e-6, abs: 1e-6, label: `s0 ${lang} 99% medHi` });
      } else {
        expect(arms[0]!.medianCiUpper).toBeNull();
      }
      const hr = out.hazardRatio as { logRank: { hr: number | null } };
      expect(hr.logRank.hr).toBeNull();
    }

    // 2. Nested table with repeated replicate labels ("Rep 1..3") -> true nested denDF = 4 in R lme (NOT crossed denDF = 20!)
    const wsNst = createEmptyWorkspace({ id: 'ws-nst', name: 'Nested Repeated Rep Labels' });
    const tblNst: NestedTable = {
      id: 't-nst',
      name: 'SuperPlot Repeated Names',
      kind: 'nested',
      groups: [
        {
          id: 'g-ctrl',
          name: 'Ctrl',
          replicates: [
            { id: 'c1', name: 'Rep 1', values: [10.0, 11.0, 10.5, 10.8] },
            { id: 'c2', name: 'Rep 2', values: [12.0, 11.5, 12.2, 11.8] },
            { id: 'c3', name: 'Rep 3', values: [9.5, 10.1, 9.8, 10.2] },
          ],
        },
        {
          id: 'g-drug',
          name: 'Drug',
          replicates: [
            { id: 'd1', name: 'Rep 1', values: [20.0, 21.0, 20.5, 20.8] },
            { id: 'd2', name: 'Rep 2', values: [22.0, 21.5, 22.2, 21.8] },
            { id: 'd3', name: 'Rep 3', values: [19.5, 20.1, 19.8, 20.2] },
          ],
        },
      ],
      exclusions: [],
    };
    wsNst.tables.push(tblNst);
    wsNst.analyses.push({
      id: 'an-nst',
      name: 'Nested t-test',
      sourceId: tblNst.id,
      enabled: true,
      spec: { kind: 'nested_model', method: 'nested_t' },
    });
    const scNst = evaluateWorkspace(wsNst).snapshot.results['an-nst'] as NestedModelResult;
    const resNst = await runEjectedPair('rt2_nested_lme', wsNst, 'an-nst');
    if (resNst.rJson) {
      expect(resNst.rJson.nestedRemlDenDf).toBe(4);
      const expectedF =
        scNst.fixedEffect.statisticName === 't'
          ? scNst.fixedEffect.statistic ** 2
          : scNst.fixedEffect.statistic;
      expectClose(resNst.rJson.nestedRemlF as number, expectedF, { rel: 1e-3, abs: 1e-2, label: 'nested R F' });
    }

    // 3. 1-Way ANOVA with Bonferroni & BH-FDR post-hoc (exact pooled-t, NOT Tukey!)
    const wsPh = createEmptyWorkspace({ id: 'ws-ph', name: 'PostHoc Parity' });
    wsPh.tables.push({
      id: 't-ph',
      name: 'Groups',
      kind: 'column',
      columns: [
        { id: 'g1', name: 'A', values: [10.0, 10.8, 11.2, 9.9, 10.5] },
        { id: 'g2', name: 'B', values: [12.1, 11.7, 12.6, 12.0, 11.9] },
        { id: 'g3', name: 'C', values: [14.5, 13.8, 15.1, 14.2, 14.9] },
      ],
      exclusions: [],
    });
    wsPh.analyses.push(
      { id: 'an-bonf', name: 'Bonferroni', sourceId: 't-ph', enabled: true, spec: { kind: 'one_way_anova', method: 'ordinary', postHoc: { method: 'bonferroni' } } },
      { id: 'an-bh', name: 'BH-FDR', sourceId: 't-ph', enabled: true, spec: { kind: 'one_way_anova', method: 'ordinary', postHoc: { method: 'bh_fdr' } } },
    );
    const evPh = evaluateWorkspace(wsPh).snapshot.results;
    for (const anId of ['an-bonf', 'an-bh'] as const) {
      const scPh = evPh[anId] as OneWayAnovaResult;
      const resPh = await runEjectedPair(`rt3_${anId}`, wsPh, anId);
      for (const [lang, out] of [
        ['Python', resPh.pyJson],
        ['R', resPh.rJson],
      ] as const) {
        if (!out) continue;
        expect(out.postHocMethod).toBe(scPh.postHoc!.method);
        const pairs = out.postHoc as Array<{ groupA: string; groupB: string; adjustedPValue: number }>;
        for (const scC of scPh.postHoc!.comparisons) {
          const hit = pairs.find((p) => p.groupA === scC.groupAName && p.groupB === scC.groupBName)!;
          expectClose(hit.adjustedPValue, scC.adjustedPValue, { rel: 1e-6, abs: 1e-8, label: `${anId} ${lang} adjP` });
        }
      }
    }

    // 4. 3x3 R x C Fisher-Freeman-Halton exact test (BOTH Python & R match SigCurve exact Mehta-Patel!)
    const ws3x3 = createEmptyWorkspace({ id: 'ws-3x3', name: '3x3 Fisher Exact' });
    ws3x3.tables.push({
      id: 't-3x3',
      name: '3x3 Counts',
      kind: 'contingency',
      rowLabels: ['Low', 'Med', 'High'],
      columns: [
        { id: 'c1', name: 'Arm1', counts: [10, 3, 1] },
        { id: 'c2', name: 'Arm2', counts: [2, 9, 3] },
        { id: 'c3', name: 'Arm3', counts: [1, 2, 11] },
      ],
      exclusions: [],
    });
    ws3x3.analyses.push({
      id: 'an-3x3',
      name: '3x3 Fisher',
      sourceId: 't-3x3',
      enabled: true,
      spec: { kind: 'contingency', method: 'fisher_exact' },
    });
    const sc3x3 = evaluateWorkspace(ws3x3).snapshot.results['an-3x3'] as ContingencyAnalysisResult;
    const res3x3 = await runEjectedPair('rt4_fisher_3x3', ws3x3, 'an-3x3');
    for (const [lang, out] of [
      ['Python', res3x3.pyJson],
      ['R', res3x3.rJson],
    ] as const) {
      if (!out) continue;
      expect(out.method).toBe('fisher_exact');
      expectClose(out.pValue as number, sc3x3.pValue, { rel: 1e-6, abs: 1e-9, label: `3x3 Fisher ${lang} p` });
    }

    // 5. 1-Way RM REML mixed-effects on ColumnTable with missing cell
    const wsReml = createEmptyWorkspace({ id: 'ws-reml1', name: '1-Way RM REML Missing' });
    wsReml.tables.push({
      id: 't-reml1',
      name: 'Timepoints',
      kind: 'column',
      matchedRows: true,
      columns: [
        { id: 't0', name: 'T0', values: [10.0, 20.2, 30.1, 40.0, 50.3] },
        { id: 't1', name: 'T1', values: [15.1, 25.0, null, 45.2, 55.1] },
        { id: 't2', name: 'T2', values: [20.2, 30.1, 40.3, 50.0, 60.2] },
      ],
      exclusions: [],
    });
    wsReml.analyses.push({
      id: 'an-reml1',
      name: '1-Way RM REML',
      sourceId: 't-reml1',
      enabled: true,
      spec: { kind: 'reml_mixed', design: 'one_way_rm' },
    });
    const scReml = evaluateWorkspace(wsReml).snapshot.results['an-reml1'] as RemlMixedResult;
    const resReml = await runEjectedPair('rt5_reml_1way', wsReml, 'an-reml1');
    const scVarSubj = scReml.varianceComponents.find((v) => /subject/i.test(v.name))!.variance;
    const scVarRes = scReml.varianceComponents.find((v) => /residual/i.test(v.name))!.variance;
    for (const [lang, out] of [
      ['Python', resReml.pyJson],
      ['R', resReml.rJson],
    ] as const) {
      if (!out) continue;
      expect(out.analysisKind).toBe('reml_mixed');
      expectClose(out.logLik as number, scReml.remlLogLik, { rel: 1e-3, abs: 1e-3, label: `REML ${lang} logLik` });
      expectClose(out.varSubject as number, scVarSubj, { rel: 1e-2, abs: 1e-2, label: `REML ${lang} varSubject` });
      expectClose(out.varResidual as number, scVarRes, { rel: 1e-2, abs: 1e-3, label: `REML ${lang} varResidual` });
      expectClose(out.f as number, scReml.fixedEffects[0]!.f, { rel: 1e-2, abs: 1e-1, label: `REML ${lang} F` });
    }

    // 6. 2-Curve ROC DeLong comparison
    const wsRoc2 = createEmptyWorkspace({ id: 'ws-roc2', name: '2-Curve DeLong ROC' });
    wsRoc2.tables.push({
      id: 't-roc2',
      name: 'Two Biomarkers',
      kind: 'column',
      columns: [
        { id: 'cA', name: 'CtrlA', values: [1.1, 1.8, 2.2, 2.9, 1.5, 2.4, 3.1, 2.0] },
        { id: 'pA', name: 'CaseA', values: [3.2, 4.1, 3.8, 5.0, 2.8, 4.5, 4.9, 3.6] },
        { id: 'cB', name: 'CtrlB', values: [2.0, 2.5, 3.1, 2.8, 1.9, 3.4, 2.2, 2.7] },
        { id: 'pB', name: 'CaseB', values: [2.6, 3.3, 3.0, 3.9, 2.4, 3.5, 2.9, 4.1] },
      ],
      exclusions: [],
    });
    wsRoc2.analyses.push({
      id: 'an-roc2',
      name: '2-Curve DeLong',
      sourceId: 't-roc2',
      enabled: true,
      spec: {
        kind: 'roc',
        seMethod: 'delong',
        curves: [
          { id: 'mA', name: 'Marker A', controlColumnId: 'cA', caseColumnId: 'pA' },
          { id: 'mB', name: 'Marker B', controlColumnId: 'cB', caseColumnId: 'pB' },
        ],
      },
    });
    const scRoc2 = evaluateWorkspace(wsRoc2).snapshot.results['an-roc2'] as RocAnalysisResult;
    const resRoc2 = await runEjectedPair('rt6_roc_2curve', wsRoc2, 'an-roc2');
    for (const [lang, out] of [
      ['Python', resRoc2.pyJson],
      ['R', resRoc2.rJson],
    ] as const) {
      if (!out) continue;
      const cmp = out.comparison as { aucDiff: number; seDiff: number; z: number; pValue: number };
      expectClose(cmp.aucDiff, scRoc2.comparison!.aucDiff, { rel: 1e-6, abs: 1e-6, label: `ROC2 ${lang} diff` });
      expectClose(cmp.seDiff, scRoc2.comparison!.seDiff, { rel: 1e-6, abs: 1e-6, label: `ROC2 ${lang} seDiff` });
      expectClose(cmp.z, scRoc2.comparison!.z, { rel: 1e-6, abs: 1e-6, label: `ROC2 ${lang} z` });
      expectClose(cmp.pValue, scRoc2.comparison!.pValue, { rel: 1e-6, abs: 1e-8, label: `ROC2 ${lang} p` });
    }

    // 7. Asymmetric 5PL (S=0.35) with 1/Y2 weighting: verify exact S lower & upper profile-likelihood CIs (no warm-start poisoning!)
    const eval5w = (x: number, b: number, t: number, le: number, h: number, s: number): number => {
      const logXb = le + Math.log10(Math.pow(2, 1 / s) - 1) / h;
      return b + (t - b) / Math.pow(1 + Math.pow(10, (logXb - x) * h), s);
    };
    const xsW = [-10, -9.25, -8.5, -7.75, -7.0, -6.25, -5.5, -4.75, -4.0];
    const mul1 = [1.02, 0.98, 1.03, 0.99, 1.01, 0.97, 1.02, 0.99, 1.01];
    const mul2 = [0.98, 1.02, 0.97, 1.01, 0.99, 1.03, 0.98, 1.01, 0.99];
    const ws5w = createEmptyWorkspace({ id: 'ws-5w', name: '5PL Weighted 1/Y2 Profile CI' });
    ws5w.tables.push({
      id: 't-5w',
      name: 'Weighted 5PL',
      kind: 'xy',
      xFormat: 'numbers',
      xValues: xsW,
      subcolumnFormat: 'replicates',
      subcolumnCount: 2,
      series: [
        {
          id: 's5w',
          name: 'Weighted5PL',
          subcolumns: [
            xsW.map((x, i) => Number((eval5w(x, 5.0, 100.0, -7.2, -1.3, 0.35) * mul1[i]!).toFixed(4))),
            xsW.map((x, i) => Number((eval5w(x, 5.0, 100.0, -7.2, -1.3, 0.35) * mul2[i]!).toFixed(4))),
          ],
        },
      ],
      exclusions: [],
    });
    ws5w.analyses.push({
      id: 'an-5w',
      name: '5PL 1/Y2 Profile CI',
      sourceId: 't-5w',
      enabled: true,
      spec: { kind: 'nonlinear_regression', equationId: 'asymmetric_5pl', weighting: '1/Y2', ciMethod: 'profile_likelihood' },
    });
    const sc5w = evaluateWorkspace(ws5w).snapshot.results['an-5w'] as NonlinearRegressionResult;
    const scS = sc5w.fits[0]!.parameters.find((p) => p.name === 'S')!;
    const res5w = await runEjectedPair('rt7_5pl_weighted_profile', ws5w, 'an-5w');
    if (res5w.pyJson && res5w.rJson) {
      const pyS = ((res5w.pyJson.fits as Array<Record<string, unknown>>)[0]!.parameters as Record<string, { value: number; profileCiLower: number; profileCiUpper: number }>).S!;
      const rS = ((res5w.rJson.fits as Array<Record<string, unknown>>)[0]!.parameters as Record<string, { value: number; profileCiLower: number; profileCiUpper: number }>).S!;
      // Python & R must agree tightly on weighted 5PL S estimate AND lower/upper profile CI (no 47% warm-start poisoning!)
      expectClose(pyS.value, scS.value, { rel: 1e-3, abs: 1e-4, label: '5PL 1/Y2 Py S' });
      expectClose(rS.value, scS.value, { rel: 1e-3, abs: 1e-4, label: '5PL 1/Y2 R S' });
      expectClose(pyS.profileCiLower, rS.profileCiLower, { rel: 1e-3, abs: 1e-4, label: '5PL 1/Y2 Py vs R S ciLo' });
      expectClose(pyS.profileCiUpper, rS.profileCiUpper, { rel: 1e-3, abs: 1e-4, label: '5PL 1/Y2 Py vs R S ciHi' });
      expectClose(pyS.profileCiLower, scS.ciLower!, { rel: 2e-2, abs: 2e-3, label: '5PL 1/Y2 Py vs SC S ciLo' });
      expectClose(pyS.profileCiUpper, scS.ciUpper!, { rel: 2e-2, abs: 2e-3, label: '5PL 1/Y2 Py vs SC S ciHi' });
    }
  });
});
