/**
 * Regression Test Suite for Phase 2 Python Ejector Fixes (INTEROP-10..14).
 *
 * Executes every ejected Python script live with `.venv/bin/python` inside `os.tmpdir()`,
 * verifies SVG figure generation, parses `SIGCURVE_PARITY_JSON`, and asserts strict
 * numerical parity against SigCurve's TypeScript `evaluateWorkspace(ws)` (`@sigcurve/stat-core`)
 * on real public R datasets (lme4::sleepstudy, datasets::airquality, datasets::iris, MASS::chem)
 * plus variant options (HF/none sphericity, Deming lambda != 1, Spearman/Kendall, unstandardized PCA, Grubbs).
 */

import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
import {
  evaluateWorkspace,
  type CorrelationAnalysisResult,
  type NonlinearRegressionResult,
  type OneWayAnovaResult,
  type OutliersAnalysisResult,
  type PcaAnalysisResult,
} from '@sigcurve/stat-core';
import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type ColumnTable,
  type MultipleVariablesTable,
  type SigCurveWorkspace,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import { ejectToPythonScript } from '../src/export/eject-python.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const VENV_PYTHON = path.join(REPO_ROOT, '.venv', 'bin', 'python');
const RSCRIPT_BIN = existsSync('/usr/local/bin/Rscript') ? '/usr/local/bin/Rscript' : 'Rscript';

interface PublicDatasets {
  sleepstudy: Array<{ Reaction: number; Days: number; Subject: string }>;
  airquality: Array<{ Ozone: number | null; 'Solar.R': number | null; Wind: number; Temp: number }>;
  iris: Array<{
    'Sepal.Length': number;
    'Sepal.Width': number;
    'Petal.Length': number;
    'Petal.Width': number;
    Species: string;
  }>;
  chem: number[];
}

async function loadPublicRDatasets(): Promise<PublicDatasets> {
  const rLoader = String.raw`
to_json_val <- function(x) {
  if (length(x) == 0 || is.na(x)) return("null")
  if (is.numeric(x)) return(if (is.finite(x)) sprintf("%.12g", x) else "null")
  paste0('"', gsub('"', '\\"', as.character(x), fixed = TRUE), '"')
}
df_to_json <- function(d) {
  nms <- names(d)
  rows <- vapply(seq_len(nrow(d)), function(i) {
    kv <- vapply(nms, function(k) paste0("\"", k, "\":", to_json_val(d[[k]][i])), character(1))
    paste0("{", paste(kv, collapse = ","), "}")
  }, character(1))
  paste0("[", paste(rows, collapse = ","), "]")
}
ss <- as.data.frame(lme4::sleepstudy)
ss$Subject <- as.character(ss$Subject)
aq <- datasets::airquality[, c("Ozone", "Solar.R", "Wind", "Temp")]
ir <- datasets::iris
ir$Species <- as.character(ir$Species)
ch <- as.numeric(MASS::chem)
cat(sprintf(
  '{"sleepstudy":%s,"airquality":%s,"iris":%s,"chem":[%s]}\n',
  df_to_json(ss),
  df_to_json(aq),
  df_to_json(ir),
  paste(vapply(ch, to_json_val, character(1)), collapse = ",")
))
`;
  const { stdout } = await execFileAsync(RSCRIPT_BIN, ['--vanilla', '-e', rLoader], {
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 10 * 1024 * 1024,
  });
  return JSON.parse(stdout.trim()) as PublicDatasets;
}

let DATA: PublicDatasets;

beforeAll(async () => {
  DATA = await loadPublicRDatasets();
});

function findPython(): string {
  if (existsSync(VENV_PYTHON)) return VENV_PYTHON;
  const out = execFileSync('which', ['python3'], { encoding: 'utf8' }).trim();
  if (!out) throw new Error('No Python interpreter found (.venv/bin/python or python3)');
  return out;
}

const PYTHON_BIN = findPython();
const WORK_DIR = mkdtempSync(path.join(tmpdir(), 'sigcurve-stress-eject-py-'));

afterAll(() => {
  rmSync(WORK_DIR, { recursive: true, force: true });
});

function parseParityJson(stdout: string, tag: string): Record<string, unknown> {
  const line = stdout
    .split(/\r?\n/)
    .find((l) => l.startsWith('SIGCURVE_PARITY_JSON: '));
  if (!line) {
    throw new Error(`Missing SIGCURVE_PARITY_JSON in ${tag} stdout:\n${stdout}`);
  }
  return JSON.parse(line.slice('SIGCURVE_PARITY_JSON: '.length)) as Record<string, unknown>;
}

async function runEjectedPython(
  tag: string,
  ws: SigCurveWorkspace,
  analysisId: string,
): Promise<{
  pyCode: string;
  stdout: string;
  parity: Record<string, unknown>;
  svgText: string;
  tsResult: unknown;
}> {
  const evaluated = evaluateWorkspace(ws);
  expect(evaluated.errors, `evaluateWorkspace errors for ${tag}`).toEqual({});
  const wsWithSnap: SigCurveWorkspace = { ...ws, computedSnapshot: evaluated.snapshot };

  const pyCode = ejectToPythonScript(wsWithSnap, { analysisId });
  const scriptPath = path.join(WORK_DIR, `${tag}.py`);
  const svgPath = path.join(WORK_DIR, `${tag}.svg`);
  writeFileSync(scriptPath, pyCode, 'utf8');

  const { stdout } = await execFileAsync(PYTHON_BIN, [scriptPath, svgPath], {
    cwd: WORK_DIR,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 10 * 1024 * 1024,
  });

  expect(existsSync(svgPath), `${tag}: expected SVG output at ${svgPath}`).toBe(true);
  const svgText = readFileSync(svgPath, 'utf8');
  expect(svgText).toContain('<svg');
  expect(svgText.length).toBeGreaterThan(500);

  const parity = parseParityJson(stdout, tag);
  return {
    pyCode,
    stdout,
    parity,
    svgText,
    tsResult: evaluated.snapshot.results[analysisId],
  };
}

function expectClose(
  actual: number,
  expected: number,
  { rel = 1e-6, abs = 1e-6, label = '' }: { rel?: number; abs?: number; label?: string } = {},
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

describe('Phase 2 Python Ejector Regression Suite (INTEROP-10..14)', () => {
  it('INTEROP-10: 1-Way RM ANOVA on lme4::sleepstudy matches TS F=17.2816, GG & Lecoutre HF sphericity', async () => {
    const days = [0, 2, 4, 6, 8];
    const subjects = Array.from(new Set(DATA.sleepstudy.map((r) => String(r.Subject))));
    const makeRmWs = (sphericityCorrection: 'geisser_greenhouse' | 'huynh_feldt' | 'none'): SigCurveWorkspace => {
      const ws = createEmptyWorkspace({ id: `ws-rm-${sphericityCorrection}`, name: 'sleepstudy RM ANOVA' });
      const tbl: ColumnTable = {
        id: 'tbl-sleep',
        name: 'sleepstudy Reaction Time',
        kind: 'column',
        matchedRows: true,
        yTitle: 'Reaction time (ms)',
        columns: days.map((d) => ({
          id: `day-${d}`,
          name: `Day ${d}`,
          values: subjects.map((s) => {
            const hit = DATA.sleepstudy.find((r) => String(r.Subject) === s && Number(r.Days) === d);
            return hit ? Number(hit.Reaction) : null;
          }),
        })),
        exclusions: [],
      };
      ws.tables.push(tbl);
      ws.analyses.push({
        id: 'an-rm',
        name: '1-Way RM ANOVA',
        sourceId: tbl.id,
        enabled: true,
        spec: {
          kind: 'one_way_anova',
          method: 'rm_one_way',
          sphericityCorrection,
        },
      });
      const plot = createDefaultPlotSpec('plt-rm', tbl, 'sleepstudy 1-Way RM ANOVA');
      plot.analysisIds = ['an-rm'];
      ws.plots.push(plot);
      return ws;
    };

    for (const corr of ['geisser_greenhouse', 'huynh_feldt', 'none'] as const) {
      const { parity, tsResult } = await runEjectedPython(`interop10_rm_${corr}`, makeRmWs(corr), 'an-rm');
      const ts = tsResult as OneWayAnovaResult;

      expect(parity.analysisKind).toBe('one_way_anova');
      expect(parity.method).toBe('rm_one_way');
      expectClose(parity.f as number, ts.omnibus.statistic, { rel: 1e-8, abs: 1e-8, label: `RM ${corr} F` });
      expectClose(parity.f as number, 17.2816, { rel: 1e-4, abs: 1e-3, label: `RM ${corr} F~17.2816` });
      expectClose(parity.df1 as number, ts.omnibus.df1, { rel: 1e-8, abs: 1e-8, label: `RM ${corr} df1` });
      expectClose(parity.df2 as number, ts.omnibus.df2!, { rel: 1e-8, abs: 1e-8, label: `RM ${corr} df2` });
      expectClose(parity.pValue as number, ts.omnibus.pValue, { rel: 1e-6, abs: 1e-10, label: `RM ${corr} p` });

      const sp = parity.sphericity as { epsilonGG: number; epsilonHF: number; appliedCorrection: string };
      expect(sp.appliedCorrection).toBe(corr);
      expectClose(sp.epsilonGG, ts.sphericity!.epsilonGG, { rel: 1e-8, abs: 1e-8, label: `RM ${corr} epsGG` });
      expectClose(sp.epsilonHF, ts.sphericity!.epsilonHF, { rel: 1e-8, abs: 1e-8, label: `RM ${corr} epsHF` });
      expectClose(parity.etaSquared as number, ts.effectSize!.etaSquared!, { rel: 1e-8, abs: 1e-8, label: `RM ${corr} eta2` });
      expectClose(parity.partialEtaSquared as number, ts.effectSize!.partialEtaSquared!, { rel: 1e-8, abs: 1e-8, label: `RM ${corr} pEta2` });
    }
  });

  it('INTEROP-11: linear, deming (exact + jackknife SE), and passing_bablok on datasets::airquality match TS', async () => {
    const rows = DATA.airquality.filter((r) => r.Ozone != null && r.Temp != null);
    const makeXyWs = (
      equationId: 'linear' | 'deming' | 'passing_bablok',
      extra: { demingVarianceRatio?: number } = {},
    ): SigCurveWorkspace => {
      const ws = createEmptyWorkspace({ id: `ws-${equationId}`, name: `airquality ${equationId}` });
      const tbl: XYTable = {
        id: 'tbl-aq',
        name: 'Airquality Ozone vs Temp',
        kind: 'xy',
        xTitle: 'Temp (°F)',
        yTitle: 'Ozone (ppb)',
        xFormat: 'numbers',
        xValues: rows.map((r) => Number(r.Temp)),
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [{ id: 's-oz', name: 'Ozone', subcolumns: [rows.map((r) => Number(r.Ozone))] }],
        exclusions: [],
      };
      ws.tables.push(tbl);
      ws.analyses.push({
        id: 'an-xy',
        name: equationId,
        sourceId: tbl.id,
        enabled: true,
        spec: {
          kind: 'nonlinear_regression',
          equationId,
          ...extra,
        },
      });
      const plot = createDefaultPlotSpec('plt-aq', tbl, `Airquality ${equationId}`);
      plot.analysisIds = ['an-xy'];
      ws.plots.push(plot);
      return ws;
    };

    // 11A: Simple linear regression (scipy.stats.linregress)
    {
      const { pyCode, parity, tsResult } = await runEjectedPython('interop11_linear', makeXyWs('linear'), 'an-xy');
      const ts = tsResult as NonlinearRegressionResult;
      const tf = ts.fits[0]!;
      expect(pyCode).toContain('stats.linregress');
      expect(pyCode).not.toContain('model_4pl');
      expect(parity.analysisKind).toBe('nonlinear_regression');
      expect(parity.equationId).toBe('linear');
      const fit = (parity.fits as Array<Record<string, unknown>>)[0]!;
      const params = fit.parameters as Record<string, { value: number; se: number; ciLower: number; ciUpper: number }>;
      expect(Object.keys(params)).toEqual(['Slope', 'YIntercept']);
      const tsSlope = tf.parameters.find((p) => p.name === 'Slope')!;
      const tsInt = tf.parameters.find((p) => p.name === 'YIntercept')!;
      expectClose(params.Slope.value, tsSlope.value, { rel: 1e-8, abs: 1e-8, label: 'linear Slope' });
      expectClose(params.Slope.se, tsSlope.se!, { rel: 1e-6, abs: 1e-8, label: 'linear Slope SE' });
      expectClose(params.Slope.ciLower, tsSlope.ciLower!, { rel: 1e-6, abs: 1e-6, label: 'linear Slope ciLo' });
      expectClose(params.Slope.ciUpper, tsSlope.ciUpper!, { rel: 1e-6, abs: 1e-6, label: 'linear Slope ciHi' });
      expectClose(params.YIntercept.value, tsInt.value, { rel: 1e-8, abs: 1e-8, label: 'linear YIntercept' });
      expectClose(params.YIntercept.se, tsInt.se!, { rel: 1e-6, abs: 1e-8, label: 'linear YIntercept SE' });
      expectClose(fit.rSquared as number, tf.rSquared, { rel: 1e-8, abs: 1e-8, label: 'linear R2' });
    }

    // 11B: Deming regression (lambda=1 and lambda=2.5, exact + Linnet jackknife SE)
    for (const lam of [1.0, 2.5]) {
      const { pyCode, parity, tsResult } = await runEjectedPython(
        `interop11_deming_lam_${String(lam).replace('.', '_')}`,
        makeXyWs('deming', { demingVarianceRatio: lam }),
        'an-xy',
      );
      const ts = tsResult as NonlinearRegressionResult;
      const tf = ts.fits[0]!;
      expect(pyCode).toContain('_deming_regression');
      expect(pyCode).not.toContain('model_4pl');
      expect(parity.equationId).toBe('deming');
      const fit = (parity.fits as Array<Record<string, unknown>>)[0]!;
      const params = fit.parameters as Record<string, { value: number; se: number; ciLower: number; ciUpper: number }>;
      const tsSlope = tf.parameters.find((p) => p.name === 'Slope')!;
      const tsInt = tf.parameters.find((p) => p.name === 'YIntercept')!;
      expectClose(params.Slope.value, tsSlope.value, { rel: 1e-8, abs: 1e-8, label: `deming(${lam}) Slope` });
      expectClose(params.Slope.se, tsSlope.se!, { rel: 1e-8, abs: 1e-8, label: `deming(${lam}) Slope jackknife SE` });
      expectClose(params.Slope.ciLower, tsSlope.ciLower!, { rel: 1e-6, abs: 1e-6, label: `deming(${lam}) Slope ciLo` });
      expectClose(params.Slope.ciUpper, tsSlope.ciUpper!, { rel: 1e-6, abs: 1e-6, label: `deming(${lam}) Slope ciHi` });
      expectClose(params.YIntercept.value, tsInt.value, { rel: 1e-8, abs: 1e-8, label: `deming(${lam}) YIntercept` });
      expectClose(params.YIntercept.se, tsInt.se!, { rel: 1e-8, abs: 1e-8, label: `deming(${lam}) YIntercept jackknife SE` });
    }

    // 11C: Passing-Bablok regression (exact shifted-median slope, CI, CUSUM)
    {
      const { pyCode, parity, tsResult } = await runEjectedPython(
        'interop11_passing_bablok',
        makeXyWs('passing_bablok'),
        'an-xy',
      );
      const ts = tsResult as NonlinearRegressionResult;
      const tf = ts.fits[0]!;
      expect(pyCode).toContain('_passing_bablok_regression');
      expect(pyCode).not.toContain('model_4pl');
      expect(parity.equationId).toBe('passing_bablok');
      const fit = (parity.fits as Array<Record<string, unknown>>)[0]!;
      const params = fit.parameters as Record<string, { value: number; ciLower: number | null; ciUpper: number | null }>;
      const tsSlope = tf.parameters.find((p) => p.name === 'Slope')!;
      const tsInt = tf.parameters.find((p) => p.name === 'YIntercept')!;
      expectClose(params.Slope.value, tsSlope.value, { rel: 1e-8, abs: 1e-8, label: 'PB Slope' });
      expectClose(params.Slope.ciLower!, tsSlope.ciLower!, { rel: 1e-8, abs: 1e-8, label: 'PB Slope ciLo' });
      expectClose(params.Slope.ciUpper!, tsSlope.ciUpper!, { rel: 1e-8, abs: 1e-8, label: 'PB Slope ciHi' });
      expectClose(params.YIntercept.value, tsInt.value, { rel: 1e-8, abs: 1e-8, label: 'PB YIntercept' });
      expectClose(params.YIntercept.ciLower!, tsInt.ciLower!, { rel: 1e-8, abs: 1e-8, label: 'PB Int ciLo' });
      expectClose(params.YIntercept.ciUpper!, tsInt.ciUpper!, { rel: 1e-8, abs: 1e-8, label: 'PB Int ciHi' });
      expectClose(fit.cusumH as number, tf.derivedMetrics.CusumH!.value, { rel: 1e-8, abs: 1e-8, label: 'PB CUSUM H' });
      expectClose(fit.cusumPValue as number, tf.derivedMetrics.CusumPValue!.value, { rel: 1e-6, abs: 1e-8, label: 'PB CUSUM p' });
    }
  });

  it('INTEROP-12: Correlation matrix (Pearson, Spearman, Kendall) on datasets::airquality matches TS', async () => {
    for (const method of ['pearson', 'spearman', 'kendall'] as const) {
      const ws = createEmptyWorkspace({ id: `ws-corr-${method}`, name: `airquality ${method}` });
      const tbl: MultipleVariablesTable = {
        id: 'tbl-corr',
        name: 'Airquality Variables',
        kind: 'multiple_variables',
        columns: [
          { id: 'oz', name: 'Ozone', kind: 'numeric', values: DATA.airquality.map((r) => r.Ozone) },
          { id: 'sol', name: 'Solar.R', kind: 'numeric', values: DATA.airquality.map((r) => r['Solar.R']) },
          { id: 'wnd', name: 'Wind', kind: 'numeric', values: DATA.airquality.map((r) => r.Wind) },
          { id: 'tmp', name: 'Temp', kind: 'numeric', values: DATA.airquality.map((r) => r.Temp) },
        ],
        exclusions: [],
      };
      ws.tables.push(tbl);
      ws.analyses.push({
        id: 'an-corr',
        name: `${method} Correlation`,
        sourceId: tbl.id,
        enabled: true,
        spec: { kind: 'correlation', method, fdrAdjust: true, alpha: 0.05 },
      });
      const plot = createDefaultPlotSpec('plt-corr', tbl, `Airquality ${method}`);
      plot.analysisIds = ['an-corr'];
      ws.plots.push(plot);

      const { parity, tsResult } = await runEjectedPython(`interop12_corr_${method}`, ws, 'an-corr');
      const ts = tsResult as CorrelationAnalysisResult;

      expect(parity.analysisKind).toBe('correlation');
      expect(parity.method).toBe(method);
      const pairs = parity.pairs as Array<{
        varA: string;
        varB: string;
        n: number;
        r: number;
        pValue: number;
        qValue: number;
      }>;
      expect(pairs.length).toBe(ts.pairs.length);
      for (const tsPair of ts.pairs) {
        const pyPair = pairs.find((p) => p.varA === tsPair.varAName && p.varB === tsPair.varBName);
        expect(pyPair, `missing pair ${tsPair.varAName}-${tsPair.varBName}`).toBeDefined();
        expect(pyPair!.n).toBe(tsPair.n);
        expectClose(pyPair!.r, tsPair.r, { rel: 1e-7, abs: 1e-7, label: `${method} r (${tsPair.varAName}-${tsPair.varBName})` });
        expectClose(pyPair!.pValue, tsPair.pValue, { rel: 1e-5, abs: 1e-9, label: `${method} p (${tsPair.varAName}-${tsPair.varBName})` });
        expectClose(pyPair!.qValue, tsPair.qValue!, { rel: 1e-5, abs: 1e-9, label: `${method} q (${tsPair.varAName}-${tsPair.varBName})` });
      }
    }
  });

  it('INTEROP-13: PCA (standardized & unstandardized) on datasets::iris matches TS eigenvalues, variance & loadings', async () => {
    for (const standardize of [true, false]) {
      const ws = createEmptyWorkspace({ id: `ws-pca-${standardize}`, name: 'Iris PCA' });
      const tbl: MultipleVariablesTable = {
        id: 'tbl-iris',
        name: 'Iris Measurements',
        kind: 'multiple_variables',
        columns: [
          { id: 'sl', name: 'Sepal.Length', kind: 'numeric', values: DATA.iris.map((r) => Number(r['Sepal.Length'])) },
          { id: 'sw', name: 'Sepal.Width', kind: 'numeric', values: DATA.iris.map((r) => Number(r['Sepal.Width'])) },
          { id: 'pl', name: 'Petal.Length', kind: 'numeric', values: DATA.iris.map((r) => Number(r['Petal.Length'])) },
          { id: 'pw', name: 'Petal.Width', kind: 'numeric', values: DATA.iris.map((r) => Number(r['Petal.Width'])) },
          { id: 'sp', name: 'Species', kind: 'categorical', values: DATA.iris.map((r) => String(r.Species)) },
        ],
        exclusions: [],
      };
      ws.tables.push(tbl);
      ws.analyses.push({
        id: 'an-pca',
        name: 'PCA',
        sourceId: tbl.id,
        enabled: true,
        spec: { kind: 'pca', standardize, groupColumnId: 'sp' },
      });
      const plot = createDefaultPlotSpec('plt-pca', tbl, 'Iris PCA');
      plot.analysisIds = ['an-pca'];
      ws.plots.push(plot);

      const { pyCode, parity, tsResult } = await runEjectedPython(`interop13_pca_std_${standardize}`, ws, 'an-pca');
      const ts = tsResult as PcaAnalysisResult;

      expect(pyCode).toContain('np.linalg.svd');
      expect(parity.analysisKind).toBe('pca');
      expect(parity.standardize).toBe(standardize);
      expect(parity.nSamples).toBe(ts.nSamples);
      expect(parity.nVariables).toBe(ts.nVariables);

      const pyEigs = parity.eigenvalues as number[];
      const pyVar = parity.varianceExplained as number[];
      const pyCum = parity.cumulativeVariance as number[];
      const pyLoadings = parity.loadings as number[][];
      const pyScores = parity.scores as number[][];

      expect(pyEigs.length).toBe(ts.eigenvalues.length);
      for (let c = 0; c < ts.eigenvalues.length; c++) {
        expectClose(pyEigs[c]!, ts.eigenvalues[c]!, { rel: 1e-8, abs: 1e-8, label: `PCA(${standardize}) eig[${c}]` });
        expectClose(pyVar[c]!, ts.varianceExplained[c]!, { rel: 1e-8, abs: 1e-8, label: `PCA(${standardize}) var[${c}]` });
        expectClose(pyCum[c]!, ts.cumulativeVariance[c]!, { rel: 1e-8, abs: 1e-8, label: `PCA(${standardize}) cum[${c}]` });
      }
      for (let j = 0; j < ts.loadings.length; j++) {
        for (let c = 0; c < ts.loadings[j]!.length; c++) {
          expectClose(pyLoadings[j]![c]!, ts.loadings[j]![c]!, {
            rel: 1e-7,
            abs: 1e-7,
            label: `PCA(${standardize}) loading[${j}][${c}]`,
          });
        }
      }
      // Spot-check first 10 sample scores across all PCs
      for (let i = 0; i < 10; i++) {
        for (let c = 0; c < ts.scores[i]!.length; c++) {
          expectClose(pyScores[i]![c]!, ts.scores[i]![c]!, {
            rel: 1e-7,
            abs: 1e-7,
            label: `PCA(${standardize}) score[${i}][${c}]`,
          });
        }
      }
    }
  });

  it('INTEROP-14: ROUT & Grubbs outlier detection on MASS::chem matches TS location, RSDR, G, p/q & flagged outliers', async () => {
    const makeOutliersWs = (method: 'rout' | 'grubbs'): SigCurveWorkspace => {
      const ws = createEmptyWorkspace({ id: `ws-out-${method}`, name: `MASS::chem ${method}` });
      const tbl: ColumnTable = {
        id: 'tbl-chem',
        name: 'Copper in Flour (ppm)',
        kind: 'column',
        yTitle: 'Copper (ppm)',
        columns: [{ id: 'cu', name: 'Copper', values: DATA.chem.map((v) => Number(v)) }],
        exclusions: [],
      };
      ws.tables.push(tbl);
      ws.analyses.push({
        id: 'an-out',
        name: method === 'rout' ? 'ROUT Outliers (Q=1%)' : 'Grubbs Outliers',
        sourceId: tbl.id,
        enabled: true,
        spec:
          method === 'rout'
            ? { kind: 'outliers', method: 'rout', qPercent: 1 }
            : { kind: 'outliers', method: 'grubbs', alpha: 0.05 },
      });
      const plot = createDefaultPlotSpec('plt-chem', tbl, `MASS::chem ${method}`);
      plot.analysisIds = ['an-out'];
      ws.plots.push(plot);
      return ws;
    };

    // 14A: ROUT on MASS::chem (known extreme outlier 28.95)
    {
      const { pyCode, parity, tsResult } = await runEjectedPython('interop14_rout_chem', makeOutliersWs('rout'), 'an-out');
      const ts = tsResult as OutliersAnalysisResult;
      const tsGrp = ts.perGroup[0]!;
      expect(pyCode).toContain('_rout_outliers');
      expect(parity.analysisKind).toBe('outliers');
      expect(parity.method).toBe('rout');

      const pyGrp = (parity.perGroup as Array<Record<string, unknown>>)[0]!;
      expect(pyGrp.n).toBe(tsGrp.n);
      expectClose(pyGrp.robustMean as number, tsGrp.robustMean!, { rel: 1e-8, abs: 1e-8, label: 'ROUT robustMean' });
      expectClose(pyGrp.rsdr as number, tsGrp.rsdr!, { rel: 1e-8, abs: 1e-8, label: 'ROUT RSDR' });

      const tsFlagged = tsGrp.detected.filter((d) => d.flagged).map((d) => d.value);
      const pyFlagged = pyGrp.outlierValues as number[];
      expect(pyFlagged.length).toBe(tsFlagged.length);
      expect(pyFlagged).toContain(28.95);
      for (let i = 0; i < tsFlagged.length; i++) {
        expectClose(pyFlagged[i]!, tsFlagged[i]!, { rel: 1e-12, abs: 1e-12, label: `ROUT outlier[${i}]` });
      }

      const pyDet = pyGrp.detected as Array<{ value: number; score: number; pValue: number; qValue: number; flagged: boolean }>;
      expect(pyDet.length).toBe(tsGrp.detected.length);
      for (let i = 0; i < tsGrp.detected.length; i++) {
        expect(pyDet[i]!.flagged).toBe(tsGrp.detected[i]!.flagged);
        expectClose(pyDet[i]!.score, tsGrp.detected[i]!.score, { rel: 1e-7, abs: 1e-7, label: `ROUT score[${i}]` });
        expectClose(pyDet[i]!.pValue, tsGrp.detected[i]!.pValue, { rel: 1e-6, abs: 1e-10, label: `ROUT p[${i}]` });
        expectClose(pyDet[i]!.qValue, tsGrp.detected[i]!.qValue!, { rel: 1e-6, abs: 1e-10, label: `ROUT q[${i}]` });
      }
    }

    // 14B: Grubbs on MASS::chem
    {
      const { pyCode, parity, tsResult } = await runEjectedPython('interop14_grubbs_chem', makeOutliersWs('grubbs'), 'an-out');
      const ts = tsResult as OutliersAnalysisResult;
      const tsGrp = ts.perGroup[0]!;
      expect(pyCode).toContain('_grubbs_test');
      expect(parity.analysisKind).toBe('outliers');
      expect(parity.method).toBe('grubbs');

      const pyGrp = (parity.perGroup as Array<Record<string, unknown>>)[0]!;
      expect(pyGrp.n).toBe(tsGrp.n);
      expect(pyGrp.isOutlier).toBe(true);
      expect(pyGrp.outlierValues).toEqual([28.95]);
      const tsDet = tsGrp.detected[0]!;
      expectClose(pyGrp.g as number, tsDet.score, { rel: 1e-8, abs: 1e-8, label: 'Grubbs G' });
      expectClose(pyGrp.pValue as number, tsDet.pValue, { rel: 1e-6, abs: 1e-10, label: 'Grubbs p' });
    }
  });
});
