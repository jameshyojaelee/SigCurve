/**
 * Regression & Live Numerical Parity Suite for Phase 2 R Eject Fixes:
 *   - INTEROP-04: Nested REML plot with > 8 biological replicates (nlme::Orthodont, 27 subjects)
 *   - INTEROP-10: 1-Way RM ANOVA (rm_one_way) with subject error stratum + GG/HF sphericity (lme4::sleepstudy)
 *   - INTEROP-11: Linear, Deming (jackknife SE), and Passing-Bablok regressions (datasets::airquality)
 *   - INTEROP-12: Correlation matrix (Pearson, Spearman, Kendall + BH-FDR) on multiple_variables (datasets::airquality)
 *   - INTEROP-13: PCA (prcomp, standardized & unstandardized, biplot) on multiple_variables (datasets::iris)
 *   - INTEROP-14: Outlier detection (ROUT & Grubbs) on column tables (MASS::chem + multi-column)
 *
 * Every ejected R script is executed live via `/usr/local/bin/Rscript --vanilla` inside `os.tmpdir()`,
 * verified for exit code 0, non-empty PDF figure output, and strict numerical parity against
 * SigCurve `@sigcurve/stat-core` `evaluateWorkspace()`.
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
import {
  evaluateWorkspace,
  type CorrelationAnalysisResult,
  type NestedModelResult,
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
  type NestedTable,
  type SigCurveWorkspace,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import { ejectToRScript } from '../src/export/eject-r.js';

const RSCRIPT_BIN = existsSync('/usr/local/bin/Rscript') ? '/usr/local/bin/Rscript' : 'Rscript';
const WORK_DIR = mkdtempSync(path.join(tmpdir(), 'sigcurve-public-stress-eject-r-'));

interface PublicDatasets {
  orthodont: Array<{ distance: number; age: number; Subject: string; Sex: string }>;
  sleepstudy: Array<{ Reaction: number; Days: number; Subject: string }>;
  airquality: Array<{ Ozone: number | null; SolarR: number | null; Wind: number | null; Temp: number | null }>;
  iris: Array<{ SepalLength: number; SepalWidth: number; PetalLength: number; PetalWidth: number; Species: string }>;
  chem: number[];
}

let DATA: PublicDatasets;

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
orth <- as.data.frame(nlme::Orthodont)
orth$Subject <- as.character(orth$Subject)
orth$Sex <- as.character(orth$Sex)
ss <- as.data.frame(lme4::sleepstudy)
ss$Subject <- as.character(ss$Subject)
aq <- datasets::airquality[, c("Ozone", "Solar.R", "Wind", "Temp")]
names(aq) <- c("Ozone", "SolarR", "Wind", "Temp")
ir <- datasets::iris
names(ir) <- c("SepalLength", "SepalWidth", "PetalLength", "PetalWidth", "Species")
ir$Species <- as.character(ir$Species)
ch <- as.numeric(MASS::chem)
cat(sprintf(
  '{"orthodont":%s,"sleepstudy":%s,"airquality":%s,"iris":%s,"chem":[%s]}\n',
  df_to_json(orth),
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

function parseParityJson(stdout: string, label: string): Record<string, unknown> {
  const line = stdout
    .split(/\r?\n/)
    .find((l) => l.startsWith('SIGCURVE_PARITY_JSON: '));
  if (!line) {
    throw new Error(`Missing SIGCURVE_PARITY_JSON in ${label} stdout:\n${stdout}`);
  }
  return JSON.parse(line.slice('SIGCURVE_PARITY_JSON: '.length)) as Record<string, unknown>;
}

async function runEjectedR(
  tag: string,
  ws: SigCurveWorkspace,
  analysisId: string,
): Promise<{
  rCode: string;
  stdout: string;
  parity: Record<string, unknown>;
  pdfPath: string;
  tsResult: unknown;
}> {
  const evaluated = evaluateWorkspace(ws);
  expect(evaluated.errors, `TS evaluateWorkspace errors for ${tag}`).toEqual({});
  const wsWithSnap: SigCurveWorkspace = { ...ws, computedSnapshot: evaluated.snapshot };
  const rCode = ejectToRScript(wsWithSnap, { analysisId });

  const rPath = path.join(WORK_DIR, `${tag}.R`);
  const pdfPath = path.join(WORK_DIR, `${tag}.pdf`);
  writeFileSync(rPath, rCode, 'utf8');

  const { stdout } = await execFileAsync(RSCRIPT_BIN, ['--vanilla', rPath, pdfPath], {
    cwd: WORK_DIR,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 10 * 1024 * 1024,
  });

  expect(existsSync(pdfPath), `${tag}: PDF figure was not written`).toBe(true);
  expect(statSync(pdfPath).size, `${tag}: PDF figure is too small`).toBeGreaterThan(1000);
  expect(readFileSync(pdfPath).subarray(0, 5).toString('latin1')).toBe('%PDF-');

  const parity = parseParityJson(stdout, tag);
  return {
    rCode,
    stdout,
    parity,
    pdfPath,
    tsResult: evaluated.snapshot.results[analysisId],
  };
}

function expectClose(
  actual: unknown,
  expected: number,
  { rel = 1e-4, abs = 1e-6, label = '' }: { rel?: number; abs?: number; label?: string } = {},
): void {
  expect(typeof actual, `${label}: actual (${String(actual)}) is not a number`).toBe('number');
  const num = actual as number;
  expect(Number.isFinite(num), `${label}: actual (${num}) is not finite`).toBe(true);
  expect(Number.isFinite(expected), `${label}: expected (${expected}) is not finite`).toBe(true);
  const diff = Math.abs(num - expected);
  const tol = Math.max(abs, rel * Math.abs(expected));
  expect(
    diff,
    `${label}: actual=${num}, expected=${expected}, diff=${diff.toExponential(3)} > tol=${tol.toExponential(3)}`,
  ).toBeLessThanOrEqual(tol);
}

beforeAll(async () => {
  DATA = await loadPublicRDatasets();
});

afterAll(() => {
  rmSync(WORK_DIR, { recursive: true, force: true });
});

describe('Phase 2 Public-Stress Eject-R Regression Suite (Live Rscript --vanilla Execution)', () => {
  it('INTEROP-04: nlme::Orthodont Nested REML (27 biological replicates > 8) renders cleanly and matches TS', async () => {
    const ws = createEmptyWorkspace({ id: 'ws-orth', name: 'Orthodont Nested REML' });
    const sexes = ['Male', 'Female'];
    const tbl: NestedTable = {
      id: 'tbl-orth',
      name: 'Orthodont Pituitary Distance',
      kind: 'nested',
      groupFactorName: 'Sex',
      bioReplicateLabel: 'Subject',
      yTitle: 'Distance (mm)',
      groups: sexes.map((sex) => {
        const rows = DATA.orthodont.filter((r) => r.Sex === sex);
        const subjs = Array.from(new Set(rows.map((r) => r.Subject)));
        return {
          id: `grp-${sex}`,
          name: sex,
          replicates: subjs.map((s) => ({
            id: `rep-${s}`,
            name: s,
            values: rows.filter((r) => r.Subject === s).map((r) => r.distance),
          })),
        };
      }),
      exclusions: [],
    };
    ws.tables.push(tbl);
    ws.analyses.push({
      id: 'an-orth',
      name: 'Nested t-test / REML',
      sourceId: tbl.id,
      enabled: true,
      spec: { kind: 'nested_model', method: 'nested_t' },
    });
    const plot = createDefaultPlotSpec('plt-orth', tbl, 'Orthodont Nested REML');
    plot.analysisIds = ['an-orth'];
    ws.plots.push(plot);

    const { rCode, parity, tsResult } = await runEjectedR('interop04_orthodont_nested_reml', ws, 'an-orth');
    const ts = tsResult as NestedModelResult;
    const expectedF =
      ts.fixedEffect.statisticName === 't'
        ? ts.fixedEffect.statistic * ts.fixedEffect.statistic
        : ts.fixedEffect.statistic;

    expect(rCode).toContain('colorRampPalette');
    expect(rCode).toContain('scale_shape_manual');
    expect(parity.analysisKind).toBe('nested_model');
    expectClose(parity.nestedRemlF, expectedF, { rel: 1e-4, abs: 1e-4, label: 'Orthodont nested F' });
    expectClose(parity.nestedRemlPValue, ts.fixedEffect.pValue, { rel: 1e-3, abs: 1e-5, label: 'Orthodont nested p' });
  });

  it('INTEROP-10: lme4::sleepstudy 1-Way RM ANOVA (GG, HF, none + Tukey post-hoc) matches TS F=17.2816', async () => {
    const days = [0, 2, 4, 6, 8];
    const subjects = Array.from(new Set(DATA.sleepstudy.map((r) => r.Subject)));

    const buildRmWs = (
      sphericityCorrection: 'geisser_greenhouse' | 'huynh_feldt' | 'none',
      withPostHoc = false,
    ): SigCurveWorkspace => {
      const ws = createEmptyWorkspace({ id: `ws-rm-${sphericityCorrection}`, name: `sleepstudy RM (${sphericityCorrection})` });
      const tbl: ColumnTable = {
        id: 'tbl-ss',
        name: 'sleepstudy Reaction Time',
        kind: 'column',
        matchedRows: true,
        yTitle: 'Reaction time (ms)',
        columns: days.map((d) => ({
          id: `day-${d}`,
          name: `Day ${d}`,
          values: subjects.map((s) => {
            const hit = DATA.sleepstudy.find((r) => r.Subject === s && r.Days === d);
            return hit ? hit.Reaction : null;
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
          ...(withPostHoc ? { postHoc: { method: 'tukey', family: 'all_pairs' } } : {}),
        },
      });
      const plot = createDefaultPlotSpec('plt-ss', tbl, 'sleepstudy RM ANOVA');
      plot.analysisIds = ['an-rm'];
      ws.plots.push(plot);
      return ws;
    };

    for (const corr of ['geisser_greenhouse', 'huynh_feldt', 'none'] as const) {
      const ws = buildRmWs(corr, corr === 'geisser_greenhouse');
      const { rCode, parity, tsResult } = await runEjectedR(`interop10_sleepstudy_rm_${corr}`, ws, 'an-rm');
      const ts = tsResult as OneWayAnovaResult;

      expect(rCode).toContain('aov(value ~ group + Error(subject / group)');
      expect(parity.analysisKind).toBe('one_way_anova');
      expect(parity.method).toBe('rm_one_way');
      expect(parity.sphericityCorrection).toBe(corr);
      expectClose(parity.f, ts.omnibus.statistic, { rel: 1e-6, abs: 1e-6, label: `RM ${corr} F` });
      expectClose(parity.f, 17.281608, { rel: 1e-4, abs: 1e-4, label: `RM ${corr} sleepstudy F=17.2816` });
      expectClose(parity.df1, ts.omnibus.df1, { rel: 1e-6, abs: 1e-6, label: `RM ${corr} df1` });
      expectClose(parity.df2, ts.omnibus.df2!, { rel: 1e-6, abs: 1e-6, label: `RM ${corr} df2` });
      expectClose(parity.pValue, ts.omnibus.pValue, { rel: 1e-5, abs: 1e-8, label: `RM ${corr} pValue` });
      expectClose(parity.epsilonGG, ts.sphericity!.epsilonGG, { rel: 1e-6, abs: 1e-6, label: `RM ${corr} epsGG` });
      expectClose(parity.epsilonHF, ts.sphericity!.epsilonHF, { rel: 1e-6, abs: 1e-6, label: `RM ${corr} epsHF` });

      if (corr === 'geisser_greenhouse' && ts.postHoc) {
        const outPh = parity.postHoc as Array<{ groupA: string; groupB: string; meanDiff: number; adjustedPValue: number }>;
        expect(outPh.length).toBe(ts.postHoc.comparisons.length);
        for (const comp of ts.postHoc.comparisons) {
          const hit = outPh.find((p) => p.groupA === comp.groupAName && p.groupB === comp.groupBName);
          expect(hit).toBeDefined();
          expectClose(hit!.meanDiff, comp.meanDiff, { rel: 1e-6, abs: 1e-6, label: `RM Tukey diff ${comp.groupAName}-${comp.groupBName}` });
          expectClose(hit!.adjustedPValue, comp.adjustedPValue, { rel: 1e-4, abs: 1e-6, label: `RM Tukey adjP ${comp.groupAName}-${comp.groupBName}` });
        }
      }
    }
  });

  it('INTEROP-11: datasets::airquality linear, Deming (lambda=1 & 2.5), and Passing-Bablok regressions match TS', async () => {
    const rows = DATA.airquality.filter((r) => r.Ozone !== null && r.Temp !== null);
    const makeXyWs = (
      equationId: 'linear' | 'deming' | 'passing_bablok',
      demingVarianceRatio?: number,
    ): SigCurveWorkspace => {
      const ws = createEmptyWorkspace({ id: `ws-aq-${equationId}`, name: `airquality ${equationId}` });
      const tbl: XYTable = {
        id: 'tbl-aq',
        name: 'Airquality Ozone vs Temp',
        kind: 'xy',
        xTitle: 'Temp (F)',
        yTitle: 'Ozone (ppb)',
        xFormat: 'numbers',
        xValues: rows.map((r) => r.Temp!),
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [{ id: 's-oz', name: 'Ozone', subcolumns: [rows.map((r) => r.Ozone!)] }],
        exclusions: [],
      };
      ws.tables.push(tbl);
      ws.analyses.push({
        id: 'an-xy',
        name: `${equationId} regression`,
        sourceId: tbl.id,
        enabled: true,
        spec: {
          kind: 'nonlinear_regression',
          equationId,
          ...(demingVarianceRatio !== undefined ? { demingVarianceRatio } : {}),
        },
      });
      const plot = createDefaultPlotSpec('plt-aq', tbl, `Airquality ${equationId}`);
      plot.analysisIds = ['an-xy'];
      ws.plots.push(plot);
      return ws;
    };

    // 1. Linear regression
    {
      const { rCode, parity, tsResult } = await runEjectedR('interop11_airquality_linear', makeXyWs('linear'), 'an-xy');
      const ts = tsResult as NonlinearRegressionResult;
      const tf = ts.fits[0]!;
      expect(rCode).toContain('lm(y ~ x');
      expect(rCode).not.toContain('LogIC50');
      expect(parity.equationId).toBe('linear');
      const fit = (parity.fits as Array<Record<string, unknown>>)[0]!;
      const params = fit.parameters as Record<string, { value: number; se: number; ciLower: number; ciUpper: number }>;
      const tsSlope = tf.parameters.find((p) => p.name === 'Slope')!;
      const tsInt = tf.parameters.find((p) => p.name === 'YIntercept')!;
      expectClose(params.Slope.value, tsSlope.value, { rel: 1e-6, abs: 1e-6, label: 'linear Slope' });
      expectClose(params.YIntercept.value, tsInt.value, { rel: 1e-6, abs: 1e-6, label: 'linear YIntercept' });
      expectClose(params.Slope.se, tsSlope.se!, { rel: 1e-5, abs: 1e-5, label: 'linear Slope SE' });
      expectClose(params.Slope.ciLower, tsSlope.ciLower!, { rel: 1e-4, abs: 1e-4, label: 'linear Slope CI lo' });
      expectClose(params.Slope.ciUpper, tsSlope.ciUpper!, { rel: 1e-4, abs: 1e-4, label: 'linear Slope CI hi' });
      expectClose(fit.rSquared, tf.rSquared, { rel: 1e-6, abs: 1e-6, label: 'linear R2' });
    }

    // 2. Deming regression (lambda = 1.0 and lambda = 2.5)
    for (const lam of [1.0, 2.5]) {
      const { rCode, parity, tsResult } = await runEjectedR(
        `interop11_airquality_deming_${String(lam).replace('.', '_')}`,
        makeXyWs('deming', lam),
        'an-xy',
      );
      const ts = tsResult as NonlinearRegressionResult;
      const tf = ts.fits[0]!;
      expect(rCode).toContain('deming_fit_r');
      expect(rCode).not.toContain('LogIC50');
      expect(parity.equationId).toBe('deming');
      const fit = (parity.fits as Array<Record<string, unknown>>)[0]!;
      const params = fit.parameters as Record<string, { value: number; se: number; ciLower: number; ciUpper: number }>;
      const tsSlope = tf.parameters.find((p) => p.name === 'Slope')!;
      const tsInt = tf.parameters.find((p) => p.name === 'YIntercept')!;
      expectClose(params.Slope.value, tsSlope.value, { rel: 1e-6, abs: 1e-6, label: `deming(${lam}) Slope` });
      expectClose(params.YIntercept.value, tsInt.value, { rel: 1e-6, abs: 1e-6, label: `deming(${lam}) YIntercept` });
      expectClose(params.Slope.se, tsSlope.se!, { rel: 1e-6, abs: 1e-6, label: `deming(${lam}) Slope SE` });
      expectClose(params.YIntercept.se, tsInt.se!, { rel: 1e-6, abs: 1e-6, label: `deming(${lam}) Int SE` });
      expectClose(params.Slope.ciLower, tsSlope.ciLower!, { rel: 1e-6, abs: 1e-6, label: `deming(${lam}) Slope CI lo` });
      expectClose(params.Slope.ciUpper, tsSlope.ciUpper!, { rel: 1e-6, abs: 1e-6, label: `deming(${lam}) Slope CI hi` });
      expectClose(fit.ssr, tf.ssr, { rel: 1e-6, abs: 1e-6, label: `deming(${lam}) SSR` });
    }

    // 3. Passing-Bablok regression
    {
      const { rCode, parity, tsResult } = await runEjectedR('interop11_airquality_pb', makeXyWs('passing_bablok'), 'an-xy');
      const ts = tsResult as NonlinearRegressionResult;
      const tf = ts.fits[0]!;
      expect(rCode).toContain('passing_bablok_fit_r');
      expect(rCode).not.toContain('LogIC50');
      expect(parity.equationId).toBe('passing_bablok');
      const fit = (parity.fits as Array<Record<string, unknown>>)[0]!;
      const params = fit.parameters as Record<string, { value: number; ciLower: number | null; ciUpper: number | null }>;
      const tsSlope = tf.parameters.find((p) => p.name === 'Slope')!;
      const tsInt = tf.parameters.find((p) => p.name === 'YIntercept')!;
      expectClose(params.Slope.value, tsSlope.value, { rel: 1e-6, abs: 1e-6, label: 'PB Slope' });
      expectClose(params.YIntercept.value, tsInt.value, { rel: 1e-6, abs: 1e-6, label: 'PB YIntercept' });
      expectClose(params.Slope.ciLower, tsSlope.ciLower!, { rel: 1e-6, abs: 1e-6, label: 'PB Slope CI lo' });
      expectClose(params.Slope.ciUpper, tsSlope.ciUpper!, { rel: 1e-6, abs: 1e-6, label: 'PB Slope CI hi' });
      expectClose(params.YIntercept.ciLower, tsInt.ciLower!, { rel: 1e-6, abs: 1e-6, label: 'PB Int CI lo' });
      expectClose(params.YIntercept.ciUpper, tsInt.ciUpper!, { rel: 1e-6, abs: 1e-6, label: 'PB Int CI hi' });
      expectClose(fit.cusumH, tf.derivedMetrics!.CusumH!.value, { rel: 1e-6, abs: 1e-6, label: 'PB CUSUM H' });
      expectClose(fit.cusumPValue, tf.derivedMetrics!.CusumPValue!.value, { rel: 1e-5, abs: 1e-6, label: 'PB CUSUM p' });
    }
  });

  it('INTEROP-12: datasets::airquality Correlation Matrix (Pearson, Spearman, Kendall + BH-FDR) matches TS', async () => {
    for (const method of ['pearson', 'spearman', 'kendall'] as const) {
      const ws = createEmptyWorkspace({ id: `ws-corr-${method}`, name: `airquality Correlation (${method})` });
      const tbl: MultipleVariablesTable = {
        id: 'tbl-aq-mv',
        name: 'Airquality Variables',
        kind: 'multiple_variables',
        columns: [
          { id: 'oz', name: 'Ozone', kind: 'numeric', values: DATA.airquality.map((r) => r.Ozone) },
          { id: 'sol', name: 'Solar.R', kind: 'numeric', values: DATA.airquality.map((r) => r.SolarR) },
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
      const plot = createDefaultPlotSpec('plt-corr', tbl, `Airquality ${method} Correlation`);
      plot.analysisIds = ['an-corr'];
      ws.plots.push(plot);

      const { rCode, parity, tsResult } = await runEjectedR(`interop12_airquality_corr_${method}`, ws, 'an-corr');
      const ts = tsResult as CorrelationAnalysisResult;

      expect(rCode).toContain('geom_tile');
      expect(parity.analysisKind).toBe('correlation');
      expect(parity.method).toBe(method);
      const outPairs = parity.pairs as Array<{
        varA: string;
        varB: string;
        n: number;
        r: number;
        pValue: number;
        qValue: number;
        ciLower: number;
        ciUpper: number;
      }>;
      expect(outPairs.length).toBe(ts.pairs.length);
      for (const tp of ts.pairs) {
        const hit = outPairs.find((p) => p.varA === tp.varAName && p.varB === tp.varBName);
        expect(hit, `${method} missing pair ${tp.varAName}-${tp.varBName}`).toBeDefined();
        expect(hit!.n).toBe(tp.n);
        expectClose(hit!.r, tp.r, { rel: 1e-6, abs: 1e-6, label: `${method} r (${tp.varAName}-${tp.varBName})` });
        expectClose(hit!.pValue, tp.pValue, { rel: 1e-5, abs: 1e-8, label: `${method} p (${tp.varAName}-${tp.varBName})` });
        expectClose(hit!.qValue, tp.qValue!, { rel: 1e-5, abs: 1e-8, label: `${method} q (${tp.varAName}-${tp.varBName})` });
        if (tp.ciLower !== undefined) {
          expectClose(hit!.ciLower, tp.ciLower, { rel: 1e-4, abs: 1e-5, label: `${method} ciLo (${tp.varAName}-${tp.varBName})` });
          expectClose(hit!.ciUpper, tp.ciUpper!, { rel: 1e-4, abs: 1e-5, label: `${method} ciHi (${tp.varAName}-${tp.varBName})` });
        }
      }
    }
  });

  it('INTEROP-13: datasets::iris PCA (standardized & unstandardized) matches TS eigenvalues, variance, loadings & scores', async () => {
    for (const standardize of [true, false]) {
      const ws = createEmptyWorkspace({ id: `ws-pca-${standardize}`, name: `Iris PCA (std=${standardize})` });
      const tbl: MultipleVariablesTable = {
        id: 'tbl-iris',
        name: 'Iris Measurements',
        kind: 'multiple_variables',
        columns: [
          { id: 'sl', name: 'Sepal.Length', kind: 'numeric', values: DATA.iris.map((r) => r.SepalLength) },
          { id: 'sw', name: 'Sepal.Width', kind: 'numeric', values: DATA.iris.map((r) => r.SepalWidth) },
          { id: 'pl', name: 'Petal.Length', kind: 'numeric', values: DATA.iris.map((r) => r.PetalLength) },
          { id: 'pw', name: 'Petal.Width', kind: 'numeric', values: DATA.iris.map((r) => r.PetalWidth) },
          { id: 'sp', name: 'Species', kind: 'categorical', values: DATA.iris.map((r) => r.Species) },
        ],
        exclusions: [],
      };
      ws.tables.push(tbl);
      ws.analyses.push({
        id: 'an-pca',
        name: 'Iris PCA',
        sourceId: tbl.id,
        enabled: true,
        spec: { kind: 'pca', standardize, groupColumnId: 'sp' },
      });
      const plot = createDefaultPlotSpec('plt-pca', tbl, `Iris PCA (std=${standardize})`);
      plot.analysisIds = ['an-pca'];
      ws.plots.push(plot);

      const { rCode, parity, tsResult } = await runEjectedR(`interop13_iris_pca_std_${standardize}`, ws, 'an-pca');
      const ts = tsResult as PcaAnalysisResult;

      expect(rCode).toContain('stats::prcomp');
      expect(parity.analysisKind).toBe('pca');
      expect(parity.standardize).toBe(standardize);
      expect(parity.nSamples).toBe(ts.nSamples);
      expect(parity.nVariables).toBe(ts.nVariables);

      const eigs = parity.eigenvalues as number[];
      const varExp = parity.varianceExplained as number[];
      const cumVar = parity.cumulativeVariance as number[];
      const loadings = parity.loadings as number[][];
      const scores = parity.scores as number[][];

      expect(eigs.length).toBe(ts.eigenvalues.length);
      for (let k = 0; k < ts.eigenvalues.length; k++) {
        expectClose(eigs[k], ts.eigenvalues[k]!, { rel: 1e-6, abs: 1e-6, label: `PCA(${standardize}) eig[${k}]` });
        expectClose(varExp[k], ts.varianceExplained[k]!, { rel: 1e-6, abs: 1e-6, label: `PCA(${standardize}) varExp[${k}]` });
        expectClose(cumVar[k], ts.cumulativeVariance[k]!, { rel: 1e-6, abs: 1e-6, label: `PCA(${standardize}) cumVar[${k}]` });
      }
      for (let j = 0; j < ts.loadings.length; j++) {
        for (let k = 0; k < ts.loadings[j]!.length; k++) {
          expectClose(loadings[j]![k], ts.loadings[j]![k]!, { rel: 1e-5, abs: 1e-6, label: `PCA(${standardize}) load[${j},${k}]` });
        }
      }
      for (let i = 0; i < 10; i++) {
        for (let k = 0; k < ts.scores[i]!.length; k++) {
          expectClose(scores[i]![k], ts.scores[i]![k]!, { rel: 1e-5, abs: 1e-5, label: `PCA(${standardize}) score[${i},${k}]` });
        }
      }
    }
  });

  it('INTEROP-14: MASS::chem ROUT (Q=1%) & Grubbs (alpha=0.05) outlier detection matches TS', async () => {
    for (const method of ['rout', 'grubbs'] as const) {
      const ws = createEmptyWorkspace({ id: `ws-chem-${method}`, name: `MASS::chem ${method} Outliers` });
      const tbl: ColumnTable = {
        id: 'tbl-chem',
        name: 'Copper in Flour (ppm)',
        kind: 'column',
        yTitle: 'Copper (ppm)',
        columns: [{ id: 'cu', name: 'Copper', values: DATA.chem }],
        exclusions: [],
      };
      ws.tables.push(tbl);
      ws.analyses.push({
        id: 'an-out',
        name: method === 'rout' ? 'ROUT Outliers (Q=1%)' : 'Grubbs Outliers (alpha=0.05)',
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

      const { rCode, parity, tsResult } = await runEjectedR(`interop14_chem_${method}`, ws, 'an-out');
      const ts = tsResult as OutliersAnalysisResult;
      const tsGrp = ts.perGroup[0]!;
      const outGrp = (parity.perGroup as Array<Record<string, unknown>>)[0]!;

      expect(parity.analysisKind).toBe('outliers');
      expect(parity.method).toBe(method);
      expect(outGrp.group).toBe('Copper');
      expect(outGrp.n).toBe(tsGrp.n);

      const tsFlagged = tsGrp.detected.filter((d) => d.flagged);
      expect(outGrp.flaggedCount).toBe(tsFlagged.length);
      expect(outGrp.flaggedCount).toBeGreaterThanOrEqual(1);
      expect(outGrp.flaggedValues).toEqual(tsFlagged.map((d) => d.value));
      expect(outGrp.flaggedValues).toContain(28.95);

      if (method === 'rout') {
        expect(rCode).toContain('rout_outliers_r');
        expectClose(outGrp.robustMean, tsGrp.robustMean!, { rel: 1e-6, abs: 1e-6, label: 'ROUT robustMean' });
        expectClose(outGrp.rsdr, tsGrp.rsdr!, { rel: 1e-6, abs: 1e-6, label: 'ROUT RSDR' });
        const det = outGrp.detected as Array<{ rowIndex: number; score: number; pValue: number; qValue: number; flagged: boolean }>;
        expect(det.length).toBe(tsGrp.detected.length);
        for (let i = 0; i < tsGrp.detected.length; i++) {
          expect(det[i]!.rowIndex).toBe(tsGrp.detected[i]!.rowIndex);
          expect(det[i]!.flagged).toBe(tsGrp.detected[i]!.flagged);
          expectClose(det[i]!.score, tsGrp.detected[i]!.score, { rel: 1e-6, abs: 1e-6, label: `ROUT score[${i}]` });
          expectClose(det[i]!.pValue, tsGrp.detected[i]!.pValue, { rel: 1e-5, abs: 1e-8, label: `ROUT p[${i}]` });
          expectClose(det[i]!.qValue, tsGrp.detected[i]!.qValue!, { rel: 1e-5, abs: 1e-8, label: `ROUT q[${i}]` });
        }
      } else {
        expect(rCode).toContain('grubbs_test_r');
        const tsDet = tsGrp.detected[0]!;
        expect(outGrp.isOutlier).toBe(tsDet.flagged);
        expectClose(outGrp.g, tsDet.score, { rel: 1e-6, abs: 1e-6, label: 'Grubbs G' });
        expectClose(outGrp.pValue, tsDet.pValue, { rel: 1e-5, abs: 1e-8, label: 'Grubbs p' });
      }
    }
  });
});
