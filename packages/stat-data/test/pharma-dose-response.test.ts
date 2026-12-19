import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
import {
  applyTransformNode,
  computeProfileLikelihoodCIs,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateWorkspace,
  fitNonlinear,
  interpolateXFromY,
  type TransformNode,
  type XYTable,
} from '@sigcurve/stat-core';
import { ejectToPythonScript, ejectToRScript } from '../src/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const VENV_PYTHON = path.join(REPO_ROOT, '.venv', 'bin', 'python');
const HAS_VENV_PYTHON = existsSync(VENV_PYTHON);
const RSCRIPT_BIN = (() => {
  try {
    return execFileSync('which', ['Rscript'], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
})();

describe('Pharma Dose-Response / IC50 Programmatic End-to-End Verification', () => {
  it('fits linear Molar (1e-10..1e-6 M) and nanomolar (0.1..1000 nM) 4PL/5PL/Michaelis-Menten with non-zero-width profile-likelihood 95% CIs and accurate interpolateXFromY', () => {
    // 1. Linear Molar (1e-10..1e-6 M) 4PL inhibitor with 3 replicates (true IC50 = 15 nM = 1.5e-8 M)
    const dosesM = [1e-10, 3e-10, 1e-9, 3e-9, 1e-8, 3e-8, 1e-7, 3e-7, 1e-6];
    const trueBottom = 5;
    const trueTop = 98;
    const trueIc50M = 1.5e-8;
    const trueHill = 1.15;
    const repOffsets = [-1.4, 0.3, 1.1];

    const xsM: number[] = [];
    const ysM: number[] = [];
    for (const x of dosesM) {
      const yTrue = trueBottom + (trueTop - trueBottom) / (1 + Math.pow(x / trueIc50M, trueHill));
      for (const off of repOffsets) {
        xsM.push(x);
        ysM.push(yTrue + off);
      }
    }

    const fit4plM = fitNonlinear(xsM, ysM, 'dose_response_4pl_linear_inhibitor');
    expect(fit4plM.converged).toBe(true);
    expect(fit4plM.rSquared).toBeGreaterThan(0.99);
    const ci4plM = computeProfileLikelihoodCIs(xsM, ysM, 'dose_response_4pl_linear_inhibitor', fit4plM);
    const ic50M = ci4plM.parameters.IC50!;
    expect(ic50M).toBeDefined();
    expect(ic50M.estimate).toBeGreaterThan(1e-8);
    expect(ic50M.estimate).toBeLessThan(2.5e-8);
    expect(ic50M.status).toBe('bounded');
    expect(ic50M.lower).not.toBeNull();
    expect(ic50M.upper).not.toBeNull();
    expect(ic50M.lower!).toBeLessThan(ic50M.estimate);
    expect(ic50M.upper!).toBeGreaterThan(ic50M.estimate);
    expect(ic50M.upper! - ic50M.lower!).toBeGreaterThan(1e-10);

    // Accurate unknown interpolation on sub-micromolar curve (50% response -> near 1.5e-8 M)
    const midY = (trueBottom + trueTop) / 2;
    const interpM = interpolateXFromY([midY], 'dose_response_4pl_linear_inhibitor', fit4plM, [1e-10, 1e-6]);
    expect(interpM).toHaveLength(1);
    expect(interpM[0].extrapolated).toBe(false);
    expect(Number.isFinite(interpM[0].interpolated)).toBe(true);
    expect(Math.abs(interpM[0].interpolated - ic50M.estimate) / ic50M.estimate).toBeLessThan(0.02);

    // 2. Linear nanomolar (0.1..1000 nM) Michaelis-Menten (true Vmax = 120, Km = 25 nM)
    const substratesNm = [0.1, 0.5, 2, 5, 10, 25, 50, 100, 250, 500, 1000];
    const xsMm: number[] = [];
    const ysMm: number[] = [];
    for (const s of substratesNm) {
      const vTrue = (120 * s) / (25 + s);
      for (const off of [-1.2, 0.2, 1.0]) {
        xsMm.push(s);
        ysMm.push(Math.max(0.05, vTrue + off));
      }
    }
    const fitMm = fitNonlinear(xsMm, ysMm, 'michaelis_menten');
    expect(fitMm.converged).toBe(true);
    expect(fitMm.rSquared).toBeGreaterThan(0.99);
    const ciMm = computeProfileLikelihoodCIs(xsMm, ysMm, 'michaelis_menten', fitMm);
    const km = ciMm.parameters.Km!;
    expect(km.estimate).toBeGreaterThan(20);
    expect(km.estimate).toBeLessThan(30);
    expect(km.status).toBe('bounded');
    expect(km.lower!).toBeLessThan(km.estimate);
    expect(km.upper!).toBeGreaterThan(km.estimate);
    const interpMm = interpolateXFromY([60], 'michaelis_menten', fitMm, [0.1, 1000]);
    expect(interpMm[0].extrapolated).toBe(false);
    expect(interpMm[0].interpolated).toBeGreaterThan(20);
    expect(interpMm[0].interpolated).toBeLessThan(30);

    // 3. Asymmetric 5PL dose-response (log10 M) with profile-likelihood CI and interpolation
    const logDoses = [-10, -9.5, -9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5];
    const xs5: number[] = [];
    const ys5: number[] = [];
    for (const lx of logDoses) {
      const logXb = -7.4 + (1 / 1.1) * Math.log10(Math.pow(2, 1 / 0.65) - 1);
      const yTrue = 4 + 96 / Math.pow(1 + Math.pow(10, (logXb - lx) * 1.1), 0.65);
      for (const off of [-0.9, 0.1, 0.8]) {
        xs5.push(lx);
        ys5.push(yTrue + off);
      }
    }
    const fit5pl = fitNonlinear(xs5, ys5, 'dose_response_5pl');
    expect(fit5pl.converged).toBe(true);
    expect(fit5pl.rSquared).toBeGreaterThan(0.99);
    const ci5pl = computeProfileLikelihoodCIs(xs5, ys5, 'dose_response_5pl', fit5pl);
    const logEc50 = ci5pl.parameters.LogEC50!;
    expect(logEc50.status).toBe('bounded');
    expect(logEc50.lower!).toBeLessThan(logEc50.estimate);
    expect(logEc50.upper!).toBeGreaterThan(logEc50.estimate);
    const interp5 = interpolateXFromY([52], 'dose_response_5pl', fit5pl, [-10, -5]);
    expect(interp5[0].extrapolated).toBe(false);
    expect(interp5[0].interpolated).toBeGreaterThan(-7.9);
    expect(interp5[0].interpolated).toBeLessThan(-6.9);
  });

  it('preserves Mean ± SD, N XY summary tables across transforms and runnable R/Python eject', async () => {
    const summaryTable: XYTable = {
      id: 'tbl-summary-ic50',
      name: 'IC50 Summary (Mean ± SD, N)',
      kind: 'xy',
      xTitle: 'Concentration',
      xUnits: 'M',
      yTitle: 'Viability',
      yUnits: '%',
      xFormat: 'numbers',
      xValues: [1e-10, 1e-9, 1e-8, 1e-7, 1e-6, 1e-5],
      subcolumnFormat: 'mean_sd_n',
      subcolumnCount: 3,
      series: [
        {
          id: 'ser-cmpd-x',
          name: 'Compound X',
          // [Mean, SD, N]
          subcolumns: [
            [99.2, 95.4, 72.1, 28.4, 8.2, 4.1],
            [2.1, 3.0, 4.5, 3.8, 1.9, 1.1],
            [3, 3, 3, 3, 3, 3],
          ],
          subcolumnLabels: ['Mean', 'SD', 'N'],
        },
      ],
      exclusions: [],
    };

    const logTransform: TransformNode = {
      id: 'tr-log10-x',
      name: 'Log10(X)',
      sourceId: summaryTable.id,
      enabled: true,
      steps: [
        {
          kind: 'log10',
          target: 'x',
        },
      ],
    };

    const derived = applyTransformNode(summaryTable, logTransform) as XYTable;
    expect(derived.kind).toBe('xy');
    expect(derived.subcolumnFormat).toBe('mean_sd_n');
    expect(derived.xValues[0]).toBeCloseTo(-10, 6);
    expect(derived.xValues[5]).toBeCloseTo(-5, 6);
    // Mean, SD, and N subcolumns are all preserved intact!
    expect(derived.series[0].subcolumns[0]).toEqual(summaryTable.series[0].subcolumns[0]);
    expect(derived.series[0].subcolumns[1]).toEqual(summaryTable.series[0].subcolumns[1]);
    expect(derived.series[0].subcolumns[2]).toEqual([3, 3, 3, 3, 3, 3]);

    const ws = createEmptyWorkspace('Pharma Summary IC50');
    ws.tables.push(summaryTable);
    ws.transforms.push(logTransform);
    ws.analyses.push({
      id: 'an-summary-4pl',
      name: '4PL Dose-Response',
      sourceId: logTransform.id,
      enabled: true,
      spec: {
        kind: 'nonlinear_regression',
        equationId: 'dose_response_4pl_log_inhibitor',
        ciMethod: 'profile_likelihood',
        alpha: 0.05,
        weighting: 'none',
        robustLoss: 'none',
      },
    });
    const plot = createDefaultPlotSpec('plot-summary-ic50', derived, 'IC50 Summary Curve');
    plot.sourceId = logTransform.id;
    plot.analysisIds = ['an-summary-4pl'];
    ws.plots.push(plot);

    const evaluated = evaluateWorkspace(ws);
    expect(evaluated.errors).toEqual({});
    const wsWithSnap = { ...ws, computedSnapshot: evaluated.snapshot };

    const rCode = ejectToRScript(wsWithSnap, { tableId: summaryTable.id, plotId: plot.id, analysisId: 'an-summary-4pl' });
    const pyCode = ejectToPythonScript(wsWithSnap, { tableId: summaryTable.id, plotId: plot.id, analysisId: 'an-summary-4pl' });

    // Both scripts preserve mean, sd, n columns for summary tables
    expect(rCode).toMatch(/\bmean\b/i);
    expect(rCode).toMatch(/\bsd\b/i);
    expect(rCode).toMatch(/\bn\b/i);
    expect(pyCode).toMatch(/\bmean\b/i);
    expect(pyCode).toMatch(/\bsd\b/i);
    expect(pyCode).toMatch(/\bn\b/i);

    // Execute both scripts cleanly in a temp dir
    const workDir = mkdtempSync(path.join(tmpdir(), 'sigcurve-pharma-eject-'));
    try {
      if (HAS_VENV_PYTHON) {
        const pyPath = path.join(workDir, 'analysis.py');
        writeFileSync(pyPath, pyCode, 'utf8');
        await execFileAsync(VENV_PYTHON, [pyPath], {
          cwd: workDir,
          encoding: 'utf8',
          timeout: 60_000,
          maxBuffer: 10 * 1024 * 1024,
        });
      }
      if (RSCRIPT_BIN) {
        const rPath = path.join(workDir, 'analysis.R');
        writeFileSync(rPath, rCode, 'utf8');
        await execFileAsync(RSCRIPT_BIN, ['--vanilla', rPath], {
          cwd: workDir,
          encoding: 'utf8',
          timeout: 60_000,
          maxBuffer: 10 * 1024 * 1024,
        });
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
