import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
import {
  createDoseResponseWorkspace,
  createKaplanMeierWorkspace,
  createNestedSuperPlotWorkspace,
} from '../src/fixtures/index.js';
import { ejectToPythonScript } from '../src/export/eject-python.js';
import { ejectToRScript } from '../src/export/eject-r.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const VENV_PYTHON = path.join(REPO_ROOT, '.venv', 'bin', 'python');
const HAS_VENV_PYTHON = existsSync(VENV_PYTHON);

function findRscript(): string | null {
  try {
    const out = execFileSync('which', ['Rscript'], { encoding: 'utf8' }).trim();
    return out || null;
  } catch {
    return null;
  }
}

const RSCRIPT_BIN = findRscript();

describe('Standalone Reproducible Python Code Ejection (Executed in .venv)', () => {
  it('generates and executes 4PL Dose-Response Python script producing real IC50 fit & SVG figure', async () => {
    const ws = createDoseResponseWorkspace();
    const pyCode = ejectToPythonScript(ws, { defaultOutputFile: 'ic50.svg' });
    expect(pyCode).toContain('figsize=(WIDTH_MM / 25.4, HEIGHT_MM / 25.4)');
    expect(pyCode).toContain('optimize.curve_fit');
    expect(pyCode).toContain('df = df_raw[~df_raw["excluded"]].copy()');

    if (!HAS_VENV_PYTHON) return;

    const dir = mkdtempSync(path.join(tmpdir(), 'sigcurve-py-4pl-'));
    try {
      const scriptPath = path.join(dir, 'fit_4pl.py');
      const outSvg = path.join(dir, 'figure.svg');
      writeFileSync(scriptPath, pyCode, 'utf8');
      const { stdout } = await execFileAsync(VENV_PYTHON, [scriptPath, outSvg], {
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024,
      });
      expect(stdout).toContain('Compound A (Potent)');
      expect(stdout).toContain('LogIC50=');
      expect(existsSync(outSvg)).toBe(true);
      const svgContent = readFileSync(outSvg, 'utf8');
      expect(svgContent).toContain('<svg');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('generates and executes Nested SuperPlot and Kaplan-Meier Survival Python scripts cleanly', async () => {
    const spWs = createNestedSuperPlotWorkspace();
    const kmWs = createKaplanMeierWorkspace();
    const spCode = ejectToPythonScript(spWs);
    const kmCode = ejectToPythonScript(kmWs);

    expect(spCode).toContain('bio_means');
    expect(kmCode).toContain('KaplanMeierFitter');
    expect(kmCode).toContain('multivariate_logrank_test');

    if (!HAS_VENV_PYTHON) return;

    const dir = mkdtempSync(path.join(tmpdir(), 'sigcurve-py-multi-'));
    try {
      const spScript = path.join(dir, 'superplot.py');
      const spOut = path.join(dir, 'superplot.png');
      writeFileSync(spScript, spCode, 'utf8');
      const { stdout: spStdout } = await execFileAsync(VENV_PYTHON, [spScript, spOut], {
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024,
      });
      expect(spStdout).toContain('Biological-replicate 1-way ANOVA');
      expect(statSync(spOut).size).toBeGreaterThan(2000);

      const kmScript = path.join(dir, 'survival.py');
      const kmOut = path.join(dir, 'survival.png');
      writeFileSync(kmScript, kmCode, 'utf8');
      const { stdout: kmStdout } = await execFileAsync(VENV_PYTHON, [kmScript, kmOut], {
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024,
      });
      expect(kmStdout).toContain('Log-rank test');
      expect(statSync(kmOut).size).toBeGreaterThan(2000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Standalone Reproducible R Code Ejection (Executed in Rscript)', () => {
  it('generates and executes 4PL Dose-Response and Survival R scripts producing exact-mm PDF figures', async () => {
    const drWs = createDoseResponseWorkspace();
    const kmWs = createKaplanMeierWorkspace();
    const spWs = createNestedSuperPlotWorkspace();

    const drR = ejectToRScript(drWs);
    const kmR = ejectToRScript(kmWs);
    const spR = ejectToRScript(spWs);

    expect(drR).toContain('ggplot2');
    expect(drR).toContain('ggprism::theme_prism');
    expect(drR).toContain('drc::drm');
    expect(drR).toContain('units = "mm"');
    expect(kmR).toContain('library(survival)');
    expect(kmR).toContain('survfit');
    expect(kmR).toContain('survdiff');
    expect(spR).toContain('nlme::lme');

    if (!RSCRIPT_BIN) return;

    const dir = mkdtempSync(path.join(tmpdir(), 'sigcurve-r-eject-'));
    try {
      // Execute 4PL Dose-Response R script
      const drScript = path.join(dir, 'dose_response.R');
      const drPdf = path.join(dir, 'dose_response.pdf');
      writeFileSync(drScript, drR, 'utf8');
      const { stdout: drOut } = await execFileAsync(RSCRIPT_BIN, [drScript, drPdf], {
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024,
      });
      expect(drOut).toContain('Saved figure to');
      expect(existsSync(drPdf)).toBe(true);
      expect(readFileSync(drPdf).subarray(0, 5).toString('latin1')).toBe('%PDF-');

      // Execute Kaplan-Meier Survival R script
      const kmScript = path.join(dir, 'survival.R');
      const kmPdf = path.join(dir, 'survival.pdf');
      writeFileSync(kmScript, kmR, 'utf8');
      const { stdout: kmOut } = await execFileAsync(RSCRIPT_BIN, [kmScript, kmPdf], {
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024,
      });
      expect(kmOut).toContain('Log-rank (Mantel-Cox)');
      expect(existsSync(kmPdf)).toBe(true);
      expect(readFileSync(kmPdf).subarray(0, 5).toString('latin1')).toBe('%PDF-');

      // Execute Nested SuperPlot R script
      const spScript = path.join(dir, 'superplot.R');
      const spPdf = path.join(dir, 'superplot.pdf');
      writeFileSync(spScript, spR, 'utf8');
      const { stdout: spOut } = await execFileAsync(RSCRIPT_BIN, [spScript, spPdf], {
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024,
      });
      expect(spOut).toContain('Saved figure to');
      expect(existsSync(spPdf)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
