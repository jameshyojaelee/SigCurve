import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateWorkspace,
  type ContingencyAnalysisResult,
  type NestedModelResult,
  type NonlinearRegressionResult,
  type OneSampleTestResult,
  type OneWayAnovaResult,
  type SurvivalAnalysisResult,
  type TwoSampleTestResult,
  type TwoWayAnovaResult,
} from '@sigcurve/stat-core';
import type {
  ColumnTable,
  ContingencyTable,
  GroupedTable,
  MultipleVariablesTable,
  NestedTable,
  PartsOfWholeTable,
  SigCurveWorkspace,
  SurvivalTable,
  XYTable,
} from '@sigcurve/stat-core/schema';
import {
  applyAiPatchToWorkspace,
  buildAiSubscriptionContextPack,
  buildNotionDatabaseRowPayload,
  ejectToPythonScript,
  ejectToRScript,
  exportBenchlingEntry,
  exportElabFtwExperiment,
  exportElnPackage,
  exportJupyterNotebook,
  exportNotionMarkdown,
  exportObsidianBundle,
  exportOverleafLatex,
  exportQuartoDocument,
  exportReproducibleCodeBundle,
  exportRoCrateElnArchive,
  exportTidyDataFrameSnippet,
  generateCliBatchSnippet,
} from '../src/index.js';

const execFileAsync = promisify(execFile);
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

async function runPythonScript(code: string): Promise<{ stdout: string; parity: Record<string, unknown> | null }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'sigcurve-ds-py-'));
  try {
    const scriptPath = path.join(dir, 'script.py');
    const outPath = path.join(dir, 'fig.svg');
    writeFileSync(scriptPath, code, 'utf8');
    const { stdout } = await execFileAsync(VENV_PYTHON, [scriptPath, outPath], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    const m = stdout.match(/^SIGCURVE_PARITY_JSON:\s*(.+)$/m);
    const parity = m ? (JSON.parse(m[1]!) as Record<string, unknown>) : null;
    return { stdout, parity };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runRScript(code: string): Promise<{ stdout: string; parity: Record<string, unknown> | null }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'sigcurve-ds-r-'));
  try {
    const scriptPath = path.join(dir, 'script.R');
    const outPath = path.join(dir, 'fig.pdf');
    writeFileSync(scriptPath, code, 'utf8');
    const { stdout } = await execFileAsync(RSCRIPT_BIN!, [scriptPath, outPath], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    const m = stdout.match(/^SIGCURVE_PARITY_JSON:\s*(.+)$/m);
    const parity = m ? (JSON.parse(m[1]!) as Record<string, unknown>) : null;
    return { stdout, parity };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeMultiTableWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({ id: 'ws-multi', name: 'Multi-Table Study' });
  const xyTbl: XYTable = {
    id: 'tbl-1',
    name: 'Dose-Response Plate',
    kind: 'xy',
    xTitle: 'Log10 [Drug]',
    yTitle: 'Viability (%)',
    xFormat: 'numbers',
    subcolumnFormat: 'replicates',
    subcolumnCount: 1,
    xValues: [-9, -8, -7, -6, -5, -4],
    series: [
      { id: 's1', name: 'Inhibitor A', subcolumns: [[99, 92, 60, 18, 6, 4]] },
    ],
    exclusions: [],
  };
  const colTbl: ColumnTable = {
    id: 'tbl-2',
    name: 'Biomarker Cohort',
    kind: 'column',
    yTitle: 'Concentration (pg/mL)',
    columns: [
      { id: 'c1', name: 'Vehicle', values: [10, 12, 11, 9, 13] },
      { id: 'c2', name: 'Treated', values: [25, 28, 26, 27, 29] },
    ],
    exclusions: [],
  };
  ws.tables.push(xyTbl, colTbl);
  ws.analyses.push(
    {
      id: 'an-1',
      name: '4PL Inhibition',
      sourceId: 'tbl-1',
      enabled: true,
      spec: { kind: 'nonlinear_regression', equationId: 'log_inhibitor_4pl' },
    },
    {
      id: 'an-2',
      name: 'Cohort Welch t',
      sourceId: 'tbl-2',
      enabled: true,
      spec: { kind: 'two_sample_test', method: 'welch_t' },
    },
  );
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-1',
      name: 'Dose-Response Figure',
      title: 'Dose-Response Curve Title',
      kind: 'xy',
      sourceId: 'tbl-1',
      analysisIds: ['an-1'],
    }),
    createDefaultPlotSpec({
      id: 'plot-2',
      name: 'Biomarker Figure',
      title: 'Biomarker Welch Comparison',
      kind: 'column',
      sourceId: 'tbl-2',
      analysisIds: ['an-2'],
    }),
  );
  return ws;
}

describe('Deep-Scan Probe 4: Export, Eject, Repro Bundle & Multi-ELN Hardening (All 18 Bugs)', () => {
  // --------------------------------------------------------------------------
  // 1. C4: Non-destructive exclusions across ALL archetypes
  // --------------------------------------------------------------------------
  it('C4: honors non-destructive exclusions across contingency, parts_of_whole (all 3 key schemes), nested (rep.id), XY __x__, survival status, and multiple_variables', async () => {
    // Contingency exclusion (c2[0]=16 excluded -> 2x2 becomes [[8,0],[8,8]]? Actually [[8,0],[8,8]] or [[10,10],[10,10]] after excluding c2[0]=16!)
    const ctWs = createEmptyWorkspace({ id: 'ws-ct-ex', name: 'Contingency Excl' });
    const ctTbl: ContingencyTable = {
      id: 'ct-1',
      name: 'CT',
      kind: 'contingency',
      rowLabels: ['Yes', 'No'],
      columns: [
        { id: 'c1', name: 'Ctrl', counts: [8, 8] },
        { id: 'c2', name: 'Drug', counts: [16, 8] },
      ],
      exclusions: [
        {
          id: 'ex1',
          cellRef: { columnId: 'c2', subcolumnIndex: 0, rowIndex: 0 },
          reason: 'Data entry error',
          source: 'manual',
          active: true,
          timestamp: '2026-01-01T00:00:00Z',
        },
      ],
    };
    ctWs.tables.push(ctTbl);
    ctWs.analyses.push({
      id: 'an-ct',
      name: 'Fisher',
      sourceId: 'ct-1',
      enabled: true,
      spec: { kind: 'contingency', method: 'fisher_exact' },
    });
    const ctEval = evaluateWorkspace(ctWs).snapshot.results['an-ct'] as ContingencyAnalysisResult;
    expect(ctEval.totalN).toBe(24);
    // Matrix after excluding c2[0]=16 is [[8, 0], [8, 8]] (Fisher exact p ≈ 0.022243; raw [[8, 16], [8, 8]] has p ≈ 0.333)
    expect(ctEval.pValue).toBeCloseTo(0.022242889250561882, 6);

    const ctPy = ejectToPythonScript(ctWs);
    const ctR = ejectToRScript(ctWs);
    expect(exportTidyDataFrameSnippet(ctTbl, 'python')).toContain('~df_raw["excluded"]');
    expect(exportTidyDataFrameSnippet(ctTbl, 'r')).toContain('!df_raw$excluded');

    if (HAS_VENV_PYTHON) {
      const { parity } = await runPythonScript(ctPy);
      expect(parity?.pValue).toBeCloseTo(ctEval.pValue, 6);
    }
    if (RSCRIPT_BIN) {
      const { parity } = await runRScript(ctR);
      expect(parity?.pValue).toBeCloseTo(ctEval.pValue, 6);
    }

    // Parts of whole: test ALL 3 exclusion key schemes ('slices', 'values', slice.id)
    for (const ref of [
      { columnId: 'slices', subcolumnIndex: 0, rowIndex: 1 },
      { columnId: 'values', subcolumnIndex: 0, rowIndex: 1 },
      { columnId: 'sl-2', subcolumnIndex: 0, rowIndex: 0 },
      { columnId: 'sl-2', subcolumnIndex: 0, rowIndex: 1 },
    ]) {
      const powTbl: PartsOfWholeTable = {
        id: 'pow-1',
        name: 'Slices',
        kind: 'parts_of_whole',
        slices: [
          { id: 'sl-1', label: 'Alpha', value: 40 },
          { id: 'sl-2', label: 'Beta', value: 60 },
        ],
        exclusions: [
          { id: 'e1', cellRef: ref, reason: 'Excluded', source: 'manual', active: true, timestamp: '2026-01-01T00:00:00Z' },
        ],
      };
      const powWs = createEmptyWorkspace({ id: 'ws-pow', name: 'POW' });
      powWs.tables.push(powTbl);
      const rPow = ejectToRScript(powWs);
      const pyPow = ejectToPythonScript(powWs);
      expect(rPow).toContain('excluded = c(FALSE, TRUE)');
      expect(pyPow).toContain('"slice": "Beta", "value": 60, "excluded": True');
      expect(exportTidyDataFrameSnippet(powTbl, 'python')).toContain('"excluded": [False, True]');
    }

    // Nested addressed by rep.id
    const nestedWs = createEmptyWorkspace({ id: 'ws-nest-ex', name: 'Nested Excl' });
    const nestedTbl: NestedTable = {
      id: 'nest-1',
      name: 'Nested',
      kind: 'nested',
      groups: [
        {
          id: 'g1',
          name: 'Ctrl',
          replicates: [
            { id: 'rep-c1', name: 'M1', values: [10, 11, 999] },
            { id: 'rep-c2', name: 'M2', values: [12, 13, 11] },
            { id: 'rep-c3', name: 'M3', values: [9, 10, 11] },
          ],
        },
        {
          id: 'g2',
          name: 'Drug',
          replicates: [
            { id: 'rep-d1', name: 'M4', values: [25, 26, 27] },
            { id: 'rep-d2', name: 'M5', values: [24, 25, 26] },
            { id: 'rep-d3', name: 'M6', values: [27, 28, 29] },
          ],
        },
      ],
      exclusions: [
        {
          id: 'ex-rep',
          cellRef: { columnId: 'rep-c1', subcolumnIndex: 0, rowIndex: 2 },
          reason: 'Artifact 999',
          source: 'manual',
          active: true,
          timestamp: '2026-01-01T00:00:00Z',
        },
      ],
    };
    nestedWs.tables.push(nestedTbl);
    nestedWs.analyses.push({
      id: 'an-nest',
      name: 'Nested t',
      sourceId: 'nest-1',
      enabled: true,
      spec: { kind: 'nested_model', method: 'nested_t' },
    });
    const nestEval = evaluateWorkspace(nestedWs).snapshot.results['an-nest'] as NestedModelResult;
    expect(nestEval.fixedEffect.pValue).toBeLessThan(0.05);
    expect(exportTidyDataFrameSnippet(nestedTbl, 'python')).toContain('True');

    if (HAS_VENV_PYTHON) {
      const { parity } = await runPythonScript(ejectToPythonScript(nestedWs));
      expect(parity?.bioAnovaPValue as number).toBeLessThan(0.05);
    }
    if (RSCRIPT_BIN) {
      const { parity } = await runRScript(ejectToRScript(nestedWs));
      expect(parity?.bioAnovaPValue as number).toBeLessThan(0.05);
    }

    // XY __x__, survival status sub=1, and multiple_variables in exportTidyDataFrameSnippet('python')
    const xyTbl: XYTable = {
      id: 'xy-x',
      name: 'XY X-Excl',
      kind: 'xy',
      xFormat: 'numbers',
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      xValues: [1, 2, 3],
      series: [{ id: 's1', name: 'S1', subcolumns: [[10, 20, 30]] }],
      exclusions: [
        { id: 'ex-x', cellRef: { columnId: '__x__', subcolumnIndex: 0, rowIndex: 0 }, reason: 'Bad X', source: 'manual', active: true, timestamp: '2026-01-01T00:00:00Z' },
      ],
    };
    expect(exportTidyDataFrameSnippet(xyTbl, 'python')).toContain('"excluded": [True, False, False]');

    const survTbl: SurvivalTable = {
      id: 'sv-1',
      name: 'Surv',
      kind: 'survival',
      arms: [{ id: 'a1', name: 'Arm1', times: [10, 20], status: [1, 0] }],
      exclusions: [
        { id: 'ex-st', cellRef: { columnId: 'a1', subcolumnIndex: 1, rowIndex: 0 }, reason: 'Bad status', source: 'manual', active: true, timestamp: '2026-01-01T00:00:00Z' },
      ],
    };
    const svPySnip = exportTidyDataFrameSnippet(survTbl, 'python');
    expect(svPySnip).toContain('"time": [20]');
    expect(svPySnip).not.toContain('10');

    const mvTbl: MultipleVariablesTable = {
      id: 'mv-1',
      name: 'MV',
      kind: 'multiple_variables',
      columns: [
        { id: 'm1', name: 'Score', kind: 'numeric', values: [10, 999, 12] },
        { id: 'm2', name: 'Label', kind: 'categorical', values: ['A', 'BAD', 'B'] },
      ],
      exclusions: [
        { id: 'ex-m1', cellRef: { columnId: 'm1', subcolumnIndex: 0, rowIndex: 1 }, reason: 'Outlier', source: 'manual', active: true, timestamp: '2026-01-01T00:00:00Z' },
        { id: 'ex-m2', cellRef: { columnId: 'm2', subcolumnIndex: 0, rowIndex: 1 }, reason: 'Bad label', source: 'manual', active: true, timestamp: '2026-01-01T00:00:00Z' },
      ],
    };
    const mvPySnip = exportTidyDataFrameSnippet(mvTbl, 'python');
    expect(mvPySnip).not.toContain('999');
    expect(mvPySnip).not.toContain('BAD');
    expect(mvPySnip).toContain('[10, np.nan, 12]');
    expect(mvPySnip).toContain('["A", None, "B"]');
  });

  // --------------------------------------------------------------------------
  // 2. C5: RO-Crate .eln & Multi-ELN exporters resolve TransformNode sources
  // --------------------------------------------------------------------------
  it('C5: RO-Crate .eln and all Multi-ELN exporters resolve TransformNode sources cleanly', () => {
    const ws = createEmptyWorkspace({ id: 'ws-tf', name: 'LogX Transform Study' });
    ws.tables.push({
      id: 'tbl-raw',
      name: 'Raw Concentrations',
      kind: 'xy',
      xTitle: 'Concentration (nM)',
      yTitle: 'Response (%)',
      xFormat: 'numbers',
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      xValues: [0.001, 0.01, 0.1, 1, 10, 100, 1000],
      series: [{ id: 's1', name: 'Cmpd', subcolumns: [[99, 96, 82, 50, 18, 5, 2]] }],
      exclusions: [],
    });
    ws.transforms.push({
      id: 'tr-logx',
      name: 'Log10 Concentration',
      sourceId: 'tbl-raw',
      enabled: true,
      steps: [{ id: 'st-1', kind: 'log10', target: 'x' }],
    });
    ws.analyses.push({
      id: 'an-tf',
      name: '4PL on LogX',
      sourceId: 'tr-logx',
      enabled: true,
      spec: { kind: 'nonlinear_regression', equationId: 'log_inhibitor_4pl' },
    });
    ws.plots.push(
      createDefaultPlotSpec({
        id: 'plot-tf',
        name: 'Transformed Plot',
        kind: 'xy',
        sourceId: 'tr-logx',
        analysisIds: ['an-tf'],
      }),
    );

    const crate = exportRoCrateElnArchive(ws, { plotId: 'plot-tf' });
    const files = unzipSync(crate.bytes);
    const rKey = Object.keys(files).find((k) => k.endsWith('reproduce.R'))!;
    const pyKey = Object.keys(files).find((k) => k.endsWith('reproduce.py'))!;
    const rText = strFromU8(files[rKey]!);
    const pyText = strFromU8(files[pyKey]!);

    // Transformed X = [-3, -2, -1, 0, 1, 2, 3], NOT raw 0.001..1000
    expect(rText).toContain('# Transformed from: Raw Concentrations');
    expect(rText).toContain('x = c(-3, -2, -1, 0, 1, 2, 3)');
    expect(pyText).toContain('# Transformed from: Raw Concentrations');
    expect(pyText).toContain('"x": -3');
    expect(pyText).not.toContain('"x": 1000');

    const qmd = exportQuartoDocument(ws, { plotId: 'plot-tf', quartoEngine: 'both' });
    expect(qmd.qmd).toContain('"x": -3');
    expect(qmd.qmd).toContain('x = c(-3, -2, -1, 0, 1, 2, 3)');

    const nb = exportJupyterNotebook(ws, { plotId: 'plot-tf' });
    expect(nb.json).toContain('\\"x\\": -3');
  });

  // --------------------------------------------------------------------------
  // 3. C6: Repro Bundle run_batch.sh uses sigcurve plot & valid Snakemake params
  // --------------------------------------------------------------------------
  it('C6: run_batch.sh calls sigcurve plot (not nonexistent render), passes bash -n, and defines Snakemake params.out_dir', async () => {
    const ws = makeMultiTableWorkspace();
    const sh = generateCliBatchSnippet(ws, { outDir: './out_plates', figureFormat: 'svg' });
    expect(sh).toContain('sigcurve plot "$TEMPLATE"');
    expect(sh).not.toContain('sigcurve render');
    expect(sh).toContain('#     params:\n#         out_dir = "./out_plates"');
    expect(sh).toContain('--out {params.out_dir}');

    const bundle = exportReproducibleCodeBundle(ws, { tableId: 'tbl-2' });
    const files = unzipSync(bundle.bytes);
    const bundleSh = strFromU8(files['run_batch.sh']!);
    expect(bundleSh).toContain('sigcurve plot "$TEMPLATE"');
    expect(bundleSh).not.toContain('sigcurve render');
    expect(bundleSh).toContain('# Template Table: Biomarker Cohort (column)');

    // Validate actual bash syntax
    const dir = mkdtempSync(path.join(tmpdir(), 'sigcurve-ds-sh-'));
    try {
      const shPath = path.join(dir, 'run_batch.sh');
      writeFileSync(shPath, bundleSh, 'utf8');
      await execFileAsync('bash', ['-n', shPath], { encoding: 'utf8' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --------------------------------------------------------------------------
  // 4. C7: Quarto .qmd neutralizes executable code-chunk injection
  // --------------------------------------------------------------------------
  it('C7: Quarto .qmd escapes fenced executable chunks and inline code in workspace.description and options.notes', () => {
    const ws = makeMultiTableWorkspace();
    ws.description = 'Study notes:\n\n```{bash}\necho INJECTED_SHELL\n```\n\n> ```{bash}\n> echo QUOTE_INJECT\n> ```\n\n~~~{r}\nsystem("id")\n~~~\nInline `{python} 1+1` and `r Sys.info()`.';
    const qmd1 = exportQuartoDocument(ws, { plotId: 'plot-2', quartoEngine: 'python' }).qmd;
    const narrativeSection = qmd1.split('## Reproducible Python Analysis')[0]!;
    expect(narrativeSection).not.toMatch(/```\{bash\}/);
    expect(narrativeSection).not.toMatch(/~~~\{r\}/);
    expect(narrativeSection).not.toMatch(/(?<!\\)`\{python\}/);
    expect(narrativeSection).not.toMatch(/(?<!\\)`r\s+Sys\.info/);
    // SigCurve's own Python analysis chunk remains intact
    expect(qmd1).toMatch(/^```\{python\}$/m);

    const qmd2 = exportQuartoDocument(ws, {
      plotId: 'plot-2',
      notes: 'Note:\n```{bash}\nrm -rf /\n```\n',
    }).qmd;
    expect(qmd2).not.toMatch(/^[ \t]*```\{bash\}/m);
  });

  // --------------------------------------------------------------------------
  // 5. C8: XY non-NLReg never crashes R; built-in equations fit cleanly; unsupported equations NEVER fabricate 4PL
  // --------------------------------------------------------------------------
  it('C8: XY non-NLReg does not crash R; quadratic & log_inhibitor_3pl_norm fit accurately; unsupported equations never fabricate 4PL', async () => {
    // (a) XY with non-NLReg analysis (descriptive)
    const wsDesc = createEmptyWorkspace({ id: 'ws-xy-desc', name: 'XY Descriptive' });
    wsDesc.tables.push({
      id: 'xy-1',
      name: 'XY',
      kind: 'xy',
      xFormat: 'numbers',
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      xValues: [1, 2, 3, 4, 5],
      series: [{ id: 's1', name: 'S1', subcolumns: [[2, 4, 6, 8, 10]] }],
      exclusions: [],
    });
    wsDesc.analyses.push({
      id: 'an-d',
      name: 'Desc',
      sourceId: 'xy-1',
      enabled: true,
      spec: { kind: 'descriptive' },
    });
    const rDesc = ejectToRScript(wsDesc);
    const pyDesc = ejectToPythonScript(wsDesc);
    expect(rDesc).not.toContain('log_inhibitor_4pl');
    expect(pyDesc).not.toContain('model_4pl');
    if (RSCRIPT_BIN) {
      const res = await runRScript(rDesc);
      expect(res.parity).toBeNull();
    }
    if (HAS_VENV_PYTHON) {
      const res = await runPythonScript(pyDesc);
      expect(res.parity).toBeNull();
    }

    // (b) Built-in quadratic equation (Y = 2 + 3X + 0.5 X^2 -> R^2 = 1.0)
    const wsQuad = createEmptyWorkspace({ id: 'ws-quad', name: 'Quadratic' });
    wsQuad.tables.push({
      id: 'xy-q',
      name: 'Quad',
      kind: 'xy',
      xFormat: 'numbers',
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      xValues: [0, 1, 2, 3, 4, 5],
      series: [{ id: 's1', name: 'S1', subcolumns: [[2, 5.5, 10, 15.5, 22, 29.5]] }],
      exclusions: [],
    });
    wsQuad.analyses.push({
      id: 'an-q',
      name: 'Quad Fit',
      sourceId: 'xy-q',
      enabled: true,
      spec: { kind: 'nonlinear_regression', equationId: 'quadratic' },
    });
    if (HAS_VENV_PYTHON) {
      const { parity } = await runPythonScript(ejectToPythonScript(wsQuad));
      expect(parity?.equationId).toBe('quadratic');
      const fit0 = (parity?.fits as Array<{ rSquared: number; parameters: Record<string, { value: number }> }>)[0]!;
      expect(fit0.rSquared).toBeCloseTo(1.0, 5);
      expect(fit0.parameters.B0!.value).toBeCloseTo(2.0, 3);
      expect(fit0.parameters.B1!.value).toBeCloseTo(3.0, 3);
      expect(fit0.parameters.B2!.value).toBeCloseTo(0.5, 3);
    }
    if (RSCRIPT_BIN) {
      const { parity } = await runRScript(ejectToRScript(wsQuad));
      expect(parity?.equationId).toBe('quadratic');
      const fit0 = (parity?.fits as Array<{ rSquared: number; parameters: Record<string, { value: number }> }>)[0]!;
      expect(fit0.rSquared).toBeCloseTo(1.0, 5);
      expect(fit0.parameters.B2!.value).toBeCloseTo(0.5, 3);
    }

    // (c) Unsupported equation (two_phase_decay) NEVER fabricates 4PL
    const wsUnsup = createEmptyWorkspace({ id: 'ws-unsup', name: 'Two Phase' });
    wsUnsup.tables.push({
      id: 'xy-u',
      name: 'Decay',
      kind: 'xy',
      xFormat: 'numbers',
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      xValues: [0, 1, 2, 5, 10, 20, 50],
      series: [{ id: 's1', name: 'S1', subcolumns: [[100, 70, 52, 30, 18, 10, 4]] }],
      exclusions: [],
    });
    wsUnsup.analyses.push({
      id: 'an-u',
      name: 'Two-phase',
      sourceId: 'xy-u',
      enabled: true,
      spec: { kind: 'nonlinear_regression', equationId: 'two_phase_decay' },
    });
    const rUnsup = ejectToRScript(wsUnsup);
    const pyUnsup = ejectToPythonScript(wsUnsup);
    expect(rUnsup).toContain('not supported by the R exporter');
    expect(rUnsup).not.toContain('LogIC50');
    expect(pyUnsup).toContain('not supported by the Python exporter');
    expect(pyUnsup).not.toContain('model_4pl');
    if (RSCRIPT_BIN) {
      const res = await runRScript(rUnsup);
      expect(res.parity).toBeNull();
    }
    if (HAS_VENV_PYTHON) {
      const res = await runPythonScript(pyUnsup);
      expect(res.parity).toBeNull();
    }
  });

  // --------------------------------------------------------------------------
  // 6. H1: Large RxC contingency with method='chi_square' does not crash R
  // --------------------------------------------------------------------------
  it('H1: large RxC contingency with chi_square executes cleanly in R without FEXACT error 6', async () => {
    const ws = createEmptyWorkspace({ id: 'ws-rxc', name: 'Large RxC' });
    ws.tables.push({
      id: 'ct-lg',
      name: 'Large CT',
      kind: 'contingency',
      rowLabels: ['R1', 'R2', 'R3', 'R4'],
      columns: [
        { id: 'c1', name: 'A', counts: [120, 90, 70, 140] },
        { id: 'c2', name: 'B', counts: [80, 110, 95, 65] },
        { id: 'c3', name: 'C', counts: [50, 60, 130, 85] },
      ],
      exclusions: [],
    });
    ws.analyses.push({
      id: 'an-cs',
      name: 'ChiSq',
      sourceId: 'ct-lg',
      enabled: true,
      spec: { kind: 'contingency', method: 'chi_square' },
    });
    const ev = evaluateWorkspace(ws).snapshot.results['an-cs'] as ContingencyAnalysisResult;
    const rCode = ejectToRScript(ws);
    expect(rCode).not.toContain('fisher.test(ct_mat)');
    if (RSCRIPT_BIN) {
      const { parity } = await runRScript(rCode);
      expect(parity?.method).toBe('chi_square');
      expect(parity?.chi2 as number).toBeCloseTo(ev.statistic, 4);
      expect(parity?.pValue as number).toBeCloseTo(ev.pValue, 6);
    }
  });

  // --------------------------------------------------------------------------
  // 7. H2: Accurate tests for log_rank_trend, chi_square_trend, grouped 2-way RM, one_sample_test, columnIds, post-hoc
  // --------------------------------------------------------------------------
  it('H2: emits exact R & Python parity for log_rank_trend, chi_square_trend, grouped 2-way RM, one_sample_test, and columnIds subsets', async () => {
    // (a) Survival log_rank_trend + trendScores + ciType: 'asymptotic'
    const wsSurv = createEmptyWorkspace({ id: 'ws-lrt', name: 'LogRank Trend' });
    wsSurv.tables.push({
      id: 'sv-t',
      name: 'SurvTrend',
      kind: 'survival',
      arms: [
        { id: 'a1', name: 'Low', times: [5, 8, 12, 15, 20], status: [1, 1, 1, 1, 0] },
        { id: 'a2', name: 'Mid', times: [10, 14, 18, 25, 30], status: [1, 1, 1, 0, 0] },
        { id: 'a3', name: 'High', times: [18, 24, 30, 36, 40], status: [1, 0, 1, 0, 0] },
      ],
      exclusions: [],
    });
    wsSurv.analyses.push({
      id: 'an-lrt',
      name: 'Trend',
      sourceId: 'sv-t',
      enabled: true,
      spec: {
        kind: 'survival',
        comparisonTest: 'log_rank_trend',
        trendScores: [1, 2, 10],
        ciType: 'asymptotic',
      },
    });
    const survEv = evaluateWorkspace(wsSurv).snapshot.results['an-lrt'] as SurvivalAnalysisResult;
    const rSurv = ejectToRScript(wsSurv);
    const pySurv = ejectToPythonScript(wsSurv);
    expect(rSurv).toContain('conf.type = "plain"');
    expect(pySurv).toContain('ci_type="asymptotic"');
    if (RSCRIPT_BIN) {
      const { parity } = await runRScript(rSurv);
      const cmp = parity?.comparison as { chi2: number; df: number; pValue: number };
      expect(cmp.df).toBe(1);
      expect(cmp.chi2).toBeCloseTo(survEv.comparison!.chi2, 4);
      expect(cmp.pValue).toBeCloseTo(survEv.comparison!.pValue, 5);
    }
    if (HAS_VENV_PYTHON) {
      const { parity } = await runPythonScript(pySurv);
      const cmp = parity?.comparison as { chi2: number; df: number; pValue: number };
      expect(cmp.df).toBe(1);
      expect(cmp.chi2).toBeCloseTo(survEv.comparison!.chi2, 4);
      expect(cmp.pValue).toBeCloseTo(survEv.comparison!.pValue, 5);
    }

    // (b) Contingency chi_square_trend (Cochran-Armitage df=1)
    const wsCat = createEmptyWorkspace({ id: 'ws-cat', name: 'CA Trend' });
    wsCat.tables.push({
      id: 'ct-t',
      name: 'DoseTrend',
      kind: 'contingency',
      rowLabels: ['Responder', 'NonResponder'],
      columns: [
        { id: 'd0', name: '0mg', counts: [5, 45] },
        { id: 'd1', name: '10mg', counts: [15, 35] },
        { id: 'd2', name: '30mg', counts: [30, 20] },
        { id: 'd3', name: '100mg', counts: [44, 6] },
      ],
      exclusions: [],
    });
    wsCat.analyses.push({
      id: 'an-cat',
      name: 'Trend',
      sourceId: 'ct-t',
      enabled: true,
      spec: { kind: 'contingency', method: 'chi_square_trend' },
    });
    const catEv = evaluateWorkspace(wsCat).snapshot.results['an-cat'] as ContingencyAnalysisResult;
    if (RSCRIPT_BIN) {
      const { parity } = await runRScript(ejectToRScript(wsCat));
      expect(parity?.method).toBe('chi_square_trend');
      expect(parity?.df).toBe(1);
      expect(parity?.chi2 as number).toBeCloseTo(catEv.statistic, 4);
    }
    if (HAS_VENV_PYTHON) {
      const { parity } = await runPythonScript(ejectToPythonScript(wsCat));
      expect(parity?.method).toBe('chi_square_trend');
      expect(parity?.df).toBe(1);
      expect(parity?.chi2 as number).toBeCloseTo(catEv.statistic, 4);
    }

    // (c) Grouped 2-way RM ANOVA (rm_row)
    const wsRm2 = createEmptyWorkspace({ id: 'ws-rm2', name: '2-Way RM' });
    wsRm2.tables.push({
      id: 'grp-1',
      name: 'Longitudinal',
      kind: 'grouped',
      rowFactorName: 'Time',
      columnFactorName: 'Treatment',
      rowLabels: ['0h', '24h', '48h'],
      subcolumnFormat: 'replicates',
      subcolumnCount: 4,
      groups: [
        {
          id: 'g1',
          name: 'Vehicle',
          subcolumns: [
            [10.2, 19.5, 31.1],
            [14.8, 26.2, 34.4],
            [20.5, 29.1, 41.0],
            [24.9, 35.8, 44.3],
          ],
        },
        {
          id: 'g2',
          name: 'Drug',
          subcolumns: [
            [10.4, 11.8, 14.5],
            [14.7, 17.6, 18.9],
            [20.2, 21.5, 24.8],
            [25.3, 27.4, 28.6],
          ],
        },
      ],
      exclusions: [],
    });
    wsRm2.analyses.push({
      id: 'an-rm2',
      name: '2W RM Row',
      sourceId: 'grp-1',
      enabled: true,
      spec: { kind: 'two_way_anova', method: 'rm_row', sphericityCorrection: 'geisser_greenhouse' },
    });
    const rm2Ev = evaluateWorkspace(wsRm2).snapshot.results['an-rm2'] as TwoWayAnovaResult;
    const evRowF = rm2Ev.effects.find((e) => e.source === 'row_factor')!.f;
    const evColF = rm2Ev.effects.find((e) => e.source === 'column_factor')!.f;
    if (RSCRIPT_BIN) {
      const { parity } = await runRScript(ejectToRScript(wsRm2));
      expect(parity?.method).toBe('rm_row');
      const effs = parity?.effects as Record<string, { f: number }>;
      expect(effs.row_factor!.f).toBeCloseTo(evRowF, 2);
      expect(effs.column_factor!.f).toBeCloseTo(evColF, 2);
    }
    if (HAS_VENV_PYTHON) {
      const { parity } = await runPythonScript(ejectToPythonScript(wsRm2));
      expect(parity?.method).toBe('rm_row');
      const effs = parity?.effects as Record<string, { f: number }>;
      expect(effs.row_factor!.f).toBeCloseTo(evRowF, 2);
      expect(effs.column_factor!.f).toBeCloseTo(evColF, 2);
    }

    // (d) Column one_sample_test + one_way_anova columnIds subset + welch games_howell + kruskal dunn vs_control
    const wsCol = createEmptyWorkspace({ id: 'ws-col-h2', name: 'Column H2' });
    wsCol.tables.push({
      id: 'col-h2',
      name: 'Groups',
      kind: 'column',
      columns: [
        { id: 'c1', name: 'Ctrl', values: [10, 11, 12, 13, 14] },
        { id: 'c2', name: 'Low', values: [15, 16, 17, 18, 19] },
        { id: 'c3', name: 'High', values: [40, 42, 44, 46, 48] },
      ],
      exclusions: [],
    });
    wsCol.analyses.push(
      {
        id: 'an-1s',
        name: 'OneSample',
        sourceId: 'col-h2',
        enabled: true,
        spec: { kind: 'one_sample_test', method: 'one_sample_t', hypotheticalMean: 10 },
      },
      {
        id: 'an-sub',
        name: 'Subset ANOVA',
        sourceId: 'col-h2',
        enabled: true,
        spec: { kind: 'one_way_anova', method: 'ordinary', columnIds: ['c1', 'c2'] },
      },
      {
        id: 'an-wgh',
        name: 'Welch GH',
        sourceId: 'col-h2',
        enabled: true,
        spec: { kind: 'one_way_anova', method: 'welch', postHoc: { method: 'games_howell' } },
      },
      {
        id: 'an-kwd',
        name: 'KW Dunn Ctrl',
        sourceId: 'col-h2',
        enabled: true,
        spec: { kind: 'one_way_anova', method: 'kruskal_wallis', postHoc: { method: 'dunn', family: 'vs_control', controlGroupId: 'c1' } },
      },
      {
        id: 'an-rm1t',
        name: 'RM1 Tukey',
        sourceId: 'col-h2',
        enabled: true,
        spec: { kind: 'one_way_anova', method: 'rm_one_way', postHoc: { method: 'tukey' } },
      },
    );
    const colEv = evaluateWorkspace(wsCol).snapshot.results;
    const osEv = colEv['an-1s'] as OneSampleTestResult;
    const subEv = colEv['an-sub'] as OneWayAnovaResult;

    if (HAS_VENV_PYTHON) {
      const { parity: p1s } = await runPythonScript(ejectToPythonScript(wsCol, { analysisId: 'an-1s' }));
      expect(p1s?.analysisKind).toBe('one_sample_test');
      expect((p1s?.perGroup as Array<{ t: number }>)[0]!.t).toBeCloseTo(osEv.results[0]!.statistic, 4);

      const { parity: pSub } = await runPythonScript(ejectToPythonScript(wsCol, { analysisId: 'an-sub' }));
      expect(pSub?.df1).toBe(1);
      expect(pSub?.f as number).toBeCloseTo(subEv.omnibus.statistic, 4);

      const { parity: pWgh } = await runPythonScript(ejectToPythonScript(wsCol, { analysisId: 'an-wgh' }));
      expect(pWgh?.postHocMethod).toBe('games_howell');
      expect((pWgh?.postHoc as unknown[]).length).toBe(3);

      const { parity: pKwd } = await runPythonScript(ejectToPythonScript(wsCol, { analysisId: 'an-kwd' }));
      expect((pKwd?.postHoc as unknown[]).length).toBe(2); // vs_control: 2 comparisons, not 3!

      const { parity: pRm1 } = await runPythonScript(ejectToPythonScript(wsCol, { analysisId: 'an-rm1t' }));
      expect(pRm1?.postHocMethod).toBe('tukey');
      expect((pRm1?.postHoc as unknown[]).length).toBe(3);
    }
    if (RSCRIPT_BIN) {
      const { parity: p1s } = await runRScript(ejectToRScript(wsCol, { analysisId: 'an-1s' }));
      expect(p1s?.analysisKind).toBe('one_sample_test');
      expect((p1s?.perGroup as Array<{ t: number }>)[0]!.t).toBeCloseTo(osEv.results[0]!.statistic, 4);

      const { parity: pSub } = await runRScript(ejectToRScript(wsCol, { analysisId: 'an-sub' }));
      expect(pSub?.df1).toBe(1);
      expect(pSub?.f as number).toBeCloseTo(subEv.omnibus.statistic, 4);

      const { parity: pWgh } = await runRScript(ejectToRScript(wsCol, { analysisId: 'an-wgh' }));
      expect(pWgh?.postHocMethod).toBe('games_howell');

      const { parity: pKwd } = await runRScript(ejectToRScript(wsCol, { analysisId: 'an-kwd' }));
      expect((pKwd?.postHoc as unknown[]).length).toBe(2);
    }
  });

  // --------------------------------------------------------------------------
  // 8. H3: NLReg weighting='1/SD2', constraints, robustLoss & 4-subcol grouped/xy mean_ci_n
  // --------------------------------------------------------------------------
  it('H3: honors weighting 1/SD2, fixed/bounded constraints, robustLoss, and 4-subcolumn grouped & xy mean_ci_n', async () => {
    const wsNl = createEmptyWorkspace({ id: 'ws-nl-h3', name: 'Weighted Constrained NLReg' });
    wsNl.tables.push({
      id: 'xy-sd',
      name: 'Summary XY',
      kind: 'xy',
      xFormat: 'numbers',
      subcolumnFormat: 'mean_sd_n',
      subcolumnCount: 3,
      xValues: [-9, -8, -7, -6, -5, -4],
      series: [
        {
          id: 's1',
          name: 'Drug',
          subcolumns: [
            [100, 95, 70, 25, 8, 5],
            [1, 1, 1, 20, 1, 1], // noisy point at -6
            [6, 6, 6, 6, 6, 6],
          ],
        },
      ],
      exclusions: [],
    });
    wsNl.analyses.push({
      id: 'an-w',
      name: '1/SD2 Fixed Bottom',
      sourceId: 'xy-sd',
      enabled: true,
      spec: {
        kind: 'nonlinear_regression',
        equationId: 'log_inhibitor_4pl',
        weighting: '1/SD2',
        robustLoss: 'lorentzian',
        constraints: {
          Bottom: { mode: 'fixed', value: 0 },
          Top: { mode: 'bounded', min: 90, max: 110 },
        },
      },
    });
    if (HAS_VENV_PYTHON) {
      const { parity } = await runPythonScript(ejectToPythonScript(wsNl));
      const fit0 = (parity?.fits as Array<{ parameters: Record<string, { value: number }> }>)[0]!;
      expect(fit0.parameters.Bottom!.value).toBeCloseTo(0, 6);
      expect(fit0.parameters.Top!.value).toBeGreaterThanOrEqual(90 - 1e-6);
      expect(fit0.parameters.Top!.value).toBeLessThanOrEqual(110 + 1e-6);
    }
    if (RSCRIPT_BIN) {
      const { parity } = await runRScript(ejectToRScript(wsNl));
      const fit0 = (parity?.fits as Array<{ parameters: Record<string, { value: number }> }>)[0]!;
      expect(fit0.parameters.Bottom!.value).toBeCloseTo(0, 6);
      expect(fit0.parameters.Top!.value).toBeGreaterThanOrEqual(90 - 1e-6);
      expect(fit0.parameters.Top!.value).toBeLessThanOrEqual(110 + 1e-6);
    }

    // 4-subcolumn grouped mean_ci_n [mean, ci_lower, ci_upper, n]
    const grpCi: GroupedTable = {
      id: 'grp-ci4',
      name: 'Grouped 4-Subcol CI',
      kind: 'grouped',
      rowLabels: ['Day 0', 'Day 7'],
      subcolumnFormat: 'mean_ci_n',
      subcolumnCount: 4,
      groups: [
        {
          id: 'g1',
          name: 'Ctrl',
          subcolumns: [
            [50, 60],
            [42, 52],
            [58, 68],
            [10, 10],
          ],
        },
      ],
      exclusions: [],
    };
    const wsGrp = createEmptyWorkspace({ id: 'ws-g4', name: 'G4' });
    wsGrp.tables.push(grpCi);
    const rGrp = ejectToRScript(wsGrp);
    const pyGrp = ejectToPythonScript(wsGrp);
    expect(rGrp).toContain('ci_lower = c(42, 52)');
    expect(rGrp).toContain('ci_upper = c(58, 68)');
    expect(rGrp).toContain('n = c(10, 10)');
    expect(pyGrp).toContain('"ci_lower": 42, "ci_upper": 58, "n": 10');
    expect(exportTidyDataFrameSnippet(grpCi, 'python')).toContain('"ci_lower": [42, 52]');
    if (HAS_VENV_PYTHON) await runPythonScript(pyGrp);
    if (RSCRIPT_BIN) await runRScript(rGrp);
  });

  // --------------------------------------------------------------------------
  // 9. H4: exportJupyterNotebook(ws, { plotId }) executes cleanly on multi-table workspaces
  // --------------------------------------------------------------------------
  it('H4: exportJupyterNotebook(ws, { plotId }) runs cleanly on multi-table workspaces without KeyError: series', async () => {
    const ws = makeMultiTableWorkspace();
    const nb = exportJupyterNotebook(ws, { plotId: 'plot-2' });
    const codeCells = nb.notebook.cells.filter((c) => c.cell_type === 'code');
    expect(codeCells).toHaveLength(2);
    const cell1 = codeCells[0]!.source.join('');
    const cell2 = codeCells[1]!.source.join('');
    expect(cell1).toContain('df.groupby("group")["value"]');
    expect(cell1).not.toContain('df.groupby("series")["y"]');

    if (HAS_VENV_PYTHON) {
      const combined = `import matplotlib\nmatplotlib.use("Agg")\n${cell1}\n${cell2.replace('plt.show()', 'fig.savefig("out.png")')}\n`;
      const { stdout } = await runPythonScript(combined);
      expect(stdout).toContain('Dataset shape:');
      expect(stdout).toContain('Vehicle');
    }
  });

  // --------------------------------------------------------------------------
  // 10. H5: Zero multi-table [0] leakage across ALL Multi-ELN exporters & AI Context Pack
  // --------------------------------------------------------------------------
  it('H5: eliminates multi-table [0] leakage across Obsidian, Benchling, eLabFTW, Quarto, Jupyter, Notion, Overleaf, RO-Crate & AI Context Pack', () => {
    const ws = makeMultiTableWorkspace();

    const obs = exportObsidianBundle(ws, { plotId: 'plot-2' });
    expect(obs.frontmatter.assay).toBe('Two-Sample Comparison');
    expect(obs.markdown).not.toContain('Dose-Response (4PL)');

    const bench = exportBenchlingEntry(ws, { plotId: 'plot-2' });
    expect(bench.apiPayload.fields.assayType!.value).toBe('Two-Sample Comparison');
    expect(bench.html).not.toContain('4PL Inhibition');

    const elab = exportElabFtwExperiment(ws, { plotId: 'plot-2' });
    expect(elab.experiment.metadata.extra_fields['Assay Type']!.value).toBe('Two-Sample Comparison');

    const qmd = exportQuartoDocument(ws, { plotId: 'plot-2' });
    expect(qmd.qmd).toContain('Two-Sample Comparison');
    expect(qmd.qmd).toContain('Biomarker Welch Comparison');
    expect(qmd.qmd).not.toContain('Dose-Response Curve Title');

    const notionPkg = exportElnPackage(ws, 'notion', { plotId: 'plot-2' });
    expect(notionPkg.text).toContain('Biomarker Cohort');
    expect(notionPkg.text).not.toContain('4PL Inhibition');
    if (notionPkg.detail.format === 'notion') {
      expect(notionPkg.detail.databaseRowPayload.propertiesPreview.assayType).toBe('Two-Sample Comparison');
    }

    const tex = exportOverleafLatex(ws, { plotId: 'plot-2' });
    expect(tex.tableTex).not.toContain('4PL Inhibition');
    expect(tex.tableTex).not.toContain('Inhibitor A'); // Table 1 NLReg param table must not leak!

    const crate = exportRoCrateElnArchive(ws, { plotId: 'plot-2' });
    const crateFiles = unzipSync(crate.bytes);
    const indexKey = Object.keys(crateFiles).find((k) => k.endsWith('index.html'))!;
    expect(strFromU8(crateFiles[indexKey]!)).toContain('Two-Sample Comparison');
    expect(strFromU8(crateFiles[indexKey]!)).not.toContain('4PL Inhibition');

    const pack = buildAiSubscriptionContextPack(ws, { tableId: 'tbl-2' });
    expect(pack.snapshot.activeTableId).toBe('tbl-2');
    expect(pack.snapshot.activePlotId).toBe('plot-2');
    expect(pack.prompt).toContain('Two-Sample Comparison');
    expect(pack.prompt).not.toContain('Assay / Headline:** Dose-Response (4PL)');

    // Reject nonexistent tableId in AI patch run_fit and avoid ID collision across 2 XY tables
    expect(() =>
      applyAiPatchToWorkspace(ws, {
        schemaVersion: 'sigcurve-patch-v1',
        summary: 'Bad table',
        actions: [{ op: 'run_fit', tableId: 'tbl-does-not-exist', equationId: 'linear' }],
      }),
    ).toThrow(/not found/i);
  });

  // --------------------------------------------------------------------------
  // 11. H13: Fresh re-evaluation instead of trusting stale/missing computedSnapshot
  // --------------------------------------------------------------------------
  it('H13: re-evaluates fresh in Multi-ELN exporters and exportNotionMarkdown (never trusting stale or missing computedSnapshot)', () => {
    const ws = makeMultiTableWorkspace();
    const initialEval = evaluateWorkspace(ws);
    const mutated: SigCurveWorkspace = {
      ...ws,
      computedSnapshot: initialEval.snapshot,
      tables: ws.tables.map((t) =>
        t.id === 'tbl-2' && t.kind === 'column'
          ? {
              ...t,
              columns: [
                t.columns[0]!,
                { ...t.columns[1]!, values: [1000, 1002, 1001, 1003, 1004] },
              ],
            }
          : t,
      ),
    };
    const freshEval = evaluateWorkspace({ ...mutated, computedSnapshot: undefined });
    const freshP = (freshEval.snapshot.results['an-2'] as TwoSampleTestResult).pValue;
    const staleP = (initialEval.snapshot.results['an-2'] as TwoSampleTestResult).pValue;
    expect(freshP).toBeLessThan(staleP * 1e-5);

    const obs = exportObsidianBundle(mutated, { plotId: 'plot-2' });
    expect(obs.frontmatter.p_value!).toBeCloseTo(freshP, 12);

    // Unevaluated workspace passed directly to exportNotionMarkdown
    const unevalWs: SigCurveWorkspace = { ...ws, computedSnapshot: undefined };
    const md = exportNotionMarkdown({ workspace: unevalWs, plotId: 'plot-2' });
    expect(md).not.toContain('Pending evaluation');
    expect(md).toContain('## Methods Paragraph');
    expect(md).toContain('Cohort Welch t');
  });

  // --------------------------------------------------------------------------
  // 12. H14: Edge-case inputs: unequal MV cols, "check.names" col, duplicate CT names, Matplotlib `$`
  // --------------------------------------------------------------------------
  it('H14: handles unequal MV lengths, "check.names" column, R tidy snippet, duplicate contingency names, and Matplotlib $ escaping', async () => {
    const mvTbl: MultipleVariablesTable = {
      id: 'mv-edge',
      name: 'Edge MV',
      kind: 'multiple_variables',
      columns: [
        { id: 'c1', name: 'check.names', kind: 'numeric', values: [1, 2, 3, 4] },
        { id: 'c2', name: 'ShortCol', kind: 'numeric', values: [10, 20, 30] },
      ],
      exclusions: [],
    };
    const wsMv = createEmptyWorkspace({ id: 'ws-mve', name: 'MV Edge' });
    wsMv.tables.push(mvTbl);
    wsMv.analyses.push({
      id: 'an-corr',
      name: 'Corr',
      sourceId: 'mv-edge',
      enabled: true,
      spec: { kind: 'correlation', method: 'pearson' },
    });
    const rMv = ejectToRScript(wsMv);
    expect(rMv).toContain('as.data.frame(list(');
    const rTibble = exportTidyDataFrameSnippet(mvTbl, 'r');
    expect(rTibble).toContain('tibble::as_tibble(list(');
    expect(rTibble).not.toContain('check.names = FALSE');
    if (RSCRIPT_BIN) {
      const { parity } = await runRScript(rMv);
      expect(parity?.analysisKind).toBe('correlation');
    }

    // Duplicate contingency column names + Matplotlib `$` in yTitle
    const wsCtDup = createEmptyWorkspace({ id: 'ws-ctdup', name: 'Dup CT' });
    wsCtDup.tables.push({
      id: 'ct-d',
      name: 'DupCT',
      kind: 'contingency',
      rowLabels: ['Pass', 'Fail'],
      columns: [
        { id: 'c1', name: 'Arm', counts: [12, 4] },
        { id: 'c2', name: 'Arm', counts: [3, 15] },
      ],
      exclusions: [],
    });
    wsCtDup.analyses.push({
      id: 'an-d',
      name: 'Fisher',
      sourceId: 'ct-d',
      enabled: true,
      spec: { kind: 'contingency', method: 'fisher_exact' },
    });
    wsCtDup.plots.push(
      createDefaultPlotSpec({
        id: 'p-d',
        name: 'P',
        title: 'Cost ($a_b_c$) & Response',
        kind: 'contingency',
        sourceId: 'ct-d',
        analysisIds: ['an-d'],
      }),
    );
    const pyDup = ejectToPythonScript(wsCtDup);
    expect(pyDup).toContain('\\\\$a_b_c\\\\$');
    if (HAS_VENV_PYTHON) {
      const { parity } = await runPythonScript(pyDup);
      expect(parity?.pValue as number).toBeLessThan(0.01);
    }
  });

  // --------------------------------------------------------------------------
  // 13. M1: One-sided CIs in Python two_sample_test
  // --------------------------------------------------------------------------
  it('M1: Python computes exact one-sided CIs for tail="greater" and tail="less" in two_sample_test', async () => {
    const ws = createEmptyWorkspace({ id: 'ws-1tail', name: 'One-sided' });
    ws.tables.push({
      id: 'col-1t',
      name: 'T',
      kind: 'column',
      columns: [
        { id: 'a', name: 'A', values: [10, 12, 11, 13, 9] },
        { id: 'b', name: 'B', values: [15, 17, 16, 18, 14] },
      ],
      exclusions: [],
    });
    ws.analyses.push(
      {
        id: 'an-gt',
        name: 'Greater',
        sourceId: 'col-1t',
        enabled: true,
        spec: { kind: 'two_sample_test', method: 'welch_t', tail: 'greater', alpha: 0.01 },
      },
      {
        id: 'an-lt',
        name: 'Less',
        sourceId: 'col-1t',
        enabled: true,
        spec: { kind: 'two_sample_test', method: 'welch_t', tail: 'less', alpha: 0.01 },
      },
    );
    const ev = evaluateWorkspace(ws).snapshot.results;
    const gtEv = ev['an-gt'] as TwoSampleTestResult;
    const ltEv = ev['an-lt'] as TwoSampleTestResult;

    if (HAS_VENV_PYTHON) {
      const { parity: pGt } = await runPythonScript(ejectToPythonScript(ws, { analysisId: 'an-gt' }));
      expect(pGt?.ciLower as number).toBeCloseTo(gtEv.ciLower, 4);
      expect(pGt?.ciUpper).toBeNull(); // +Inf serialized as null in JSON

      const { parity: pLt } = await runPythonScript(ejectToPythonScript(ws, { analysisId: 'an-lt' }));
      expect(pLt?.ciLower).toBeNull(); // -Inf serialized as null in JSON
      expect(pLt?.ciUpper as number).toBeCloseTo(ltEv.ciUpper, 4);
    }
  });

  // --------------------------------------------------------------------------
  // 14. M2: Nested replicates sharing batchId + R outliers on multiple_variables
  // --------------------------------------------------------------------------
  it('M2: preserves distinct nested replicates sharing batchId and emits outliers on multiple_variables in R', async () => {
    const wsNest = createEmptyWorkspace({ id: 'ws-batch', name: 'Shared BatchId' });
    wsNest.tables.push({
      id: 'n-1',
      name: 'Mice',
      kind: 'nested',
      groups: [
        {
          id: 'g1',
          name: 'Ctrl',
          replicates: [
            { id: 'm1', name: 'Mouse 1', batchId: 'Exp1', values: [10, 11, 12] },
            { id: 'm2', name: 'Mouse 2', batchId: 'Exp1', values: [13, 14, 15] },
            { id: 'm3', name: 'Mouse 3', batchId: 'Exp2', values: [11, 12, 13] },
          ],
        },
        {
          id: 'g2',
          name: 'Drug',
          replicates: [
            { id: 'm4', name: 'Mouse 4', batchId: 'Exp1', values: [20, 21, 22] },
            { id: 'm5', name: 'Mouse 5', batchId: 'Exp1', values: [23, 24, 25] },
            { id: 'm6', name: 'Mouse 6', batchId: 'Exp2', values: [21, 22, 23] },
          ],
        },
      ],
      exclusions: [],
    });
    wsNest.analyses.push({
      id: 'an-n',
      name: 'Nested t',
      sourceId: 'n-1',
      enabled: true,
      spec: { kind: 'nested_model', method: 'nested_t' },
    });
    if (RSCRIPT_BIN) {
      const { parity } = await runRScript(ejectToRScript(wsNest));
      expect(parity?.nestedRemlDenDf).toBe(4);
    }
    if (HAS_VENV_PYTHON) {
      const { parity } = await runPythonScript(ejectToPythonScript(wsNest));
      expect(parity?.bioAnovaDenDf).toBe(4);
    }

    // R outliers on multiple_variables
    const wsMvOut = createEmptyWorkspace({ id: 'ws-mvo', name: 'MV Outliers' });
    wsMvOut.tables.push({
      id: 'mv-o',
      name: 'Panel',
      kind: 'multiple_variables',
      columns: [
        { id: 'v1', name: 'MarkerA', kind: 'numeric', values: [10, 10.2, 9.8, 10.1, 9.9, 10.0, 100] },
        { id: 'v2', name: 'MarkerB', kind: 'numeric', values: [5, 5.1, 4.9, 5.2, 4.8, 5.0, 5.1] },
      ],
      exclusions: [],
    });
    wsMvOut.analyses.push({
      id: 'an-mvo',
      name: 'ROUT MV',
      sourceId: 'mv-o',
      enabled: true,
      spec: { kind: 'outliers', method: 'rout', qPercent: 1 },
    });
    if (RSCRIPT_BIN) {
      const { parity } = await runRScript(ejectToRScript(wsMvOut));
      expect(parity?.analysisKind).toBe('outliers');
      const pg = parity?.perGroup as Array<{ group: string; flaggedValues: number[] }>;
      expect(pg[0]!.flaggedValues).toEqual([100]);
      expect(pg[1]!.flaggedValues).toEqual([]);
    }
  });

  // --------------------------------------------------------------------------
  // 15. M6: Overleaf LaTeX Passing-Bablok NaN guard, dynamic CI%, < > ₀ escaping
  // --------------------------------------------------------------------------
  it('M6: Overleaf LaTeX omits literal NaN for Passing-Bablok, uses dynamic CI% from alpha, and escapes <, >, and Unicode subscripts', () => {
    const wsPb = createEmptyWorkspace({
      id: 'ws-pb',
      name: 'Method Comparison (p < 0.01 & Y₀ > 0)',
    });
    wsPb.tables.push({
      id: 'xy-pb',
      name: 'Assay',
      kind: 'xy',
      xFormat: 'numbers',
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      xValues: [10, 20, 30, 40, 50, 60, 70, 80],
      series: [{ id: 's1', name: 'Method B₁ vs A₂', subcolumns: [[11, 21, 31, 42, 51, 61, 72, 81]] }],
      exclusions: [],
    });
    wsPb.analyses.push({
      id: 'an-pb',
      name: 'Passing-Bablok',
      sourceId: 'xy-pb',
      enabled: true,
      spec: { kind: 'nonlinear_regression', equationId: 'passing_bablok', alpha: 0.01 },
    });
    const tex = exportOverleafLatex(wsPb);
    expect(tex.tableTex).not.toContain('NaN');
    expect(tex.tableTex).toContain('---');
    expect(tex.tableTex).toContain('99\\%');
    expect(tex.tableTex).not.toContain('95\\%');
    expect(tex.fullTex).toContain('$<$');
    expect(tex.fullTex).toContain('$>$');
    expect(tex.fullTex).toContain('$_0$');
    expect(tex.fullTex).toContain('$_1$');
    expect(tex.fullTex).toContain('$_2$');
    expect(tex.fullTex).not.toMatch(/[₀₁₂]/);
  });

  // --------------------------------------------------------------------------
  // 16. L1: Dynamic CI percentage in R & Python console printouts
  // --------------------------------------------------------------------------
  it('L1: derives CI percentage dynamically from alpha in R and Python console printouts', () => {
    const ws = createEmptyWorkspace({ id: 'ws-l1', name: 'Alpha 0.01' });
    ws.tables.push({
      id: 'xy-1',
      name: 'DR',
      kind: 'xy',
      xFormat: 'numbers',
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      xValues: [-9, -8, -7, -6, -5, -4],
      series: [{ id: 's1', name: 'A', subcolumns: [[99, 92, 60, 18, 6, 4]] }],
      exclusions: [],
    });
    ws.analyses.push({
      id: 'an-1',
      name: '4PL 99%',
      sourceId: 'xy-1',
      enabled: true,
      spec: { kind: 'nonlinear_regression', equationId: 'log_inhibitor_4pl', alpha: 0.01 },
    });
    const rCode = ejectToRScript(ws);
    const pyCode = ejectToPythonScript(ws);
    expect(rCode).toContain('Profile 99%% CI');
    expect(rCode).not.toContain('Profile 95%% CI');
    expect(pyCode).toContain('Profile-Likelihood 99% CI');
    expect(pyCode).not.toContain('Profile-Likelihood 95% CI');
  });

  // --------------------------------------------------------------------------
  // 17. L2: Excluded categorical cells emit NA_character_ in R and drop None from Python PCA legend
  // --------------------------------------------------------------------------
  it('L2: emits NA_character_ in R and drops None from Python PCA legend for excluded categorical cells', async () => {
    const ws = createEmptyWorkspace({ id: 'ws-l2', name: 'PCA Excluded Cat' });
    ws.tables.push({
      id: 'mv-pca',
      name: 'PCA Data',
      kind: 'multiple_variables',
      columns: [
        { id: 'v1', name: 'X1', kind: 'numeric', values: [1, 2, 3, 10, 11, 12] },
        { id: 'v2', name: 'X2', kind: 'numeric', values: [2, 3, 4, 12, 13, 14] },
        { id: 'v3', name: 'X3', kind: 'numeric', values: [1, 3, 2, 11, 10, 13] },
        { id: 'grp', name: 'Group', kind: 'categorical', values: ['A', 'A', 'A', 'B', 'B', 'B'] },
      ],
      exclusions: [
        {
          id: 'ex-cat',
          cellRef: { columnId: 'grp', subcolumnIndex: 0, rowIndex: 2 },
          reason: 'Unknown cohort',
          source: 'manual',
          active: true,
          timestamp: '2026-01-01T00:00:00Z',
        },
      ],
    });
    ws.analyses.push({
      id: 'an-pca',
      name: 'PCA',
      sourceId: 'mv-pca',
      enabled: true,
      spec: { kind: 'pca', groupColumnId: 'grp', standardize: true },
    });
    const rCode = ejectToRScript(ws);
    const pyCode = ejectToPythonScript(ws);
    expect(rCode).toContain('NA_character_');
    expect(rCode).not.toContain('c("A", "A", "",');
    expect(pyCode).toContain('grp_series.dropna()');
    if (HAS_VENV_PYTHON) {
      const { parity } = await runPythonScript(pyCode);
      expect(parity?.analysisKind).toBe('pca');
    }
    if (RSCRIPT_BIN) {
      const { parity } = await runRScript(rCode);
      expect(parity?.analysisKind).toBe('pca');
    }
  });

  // --------------------------------------------------------------------------
  // 18. L3: Obsidian Markdown strips newlines from # ${summary.title}
  // --------------------------------------------------------------------------
  it('L3: Obsidian Markdown strips newlines from H1 title and callout lines', () => {
    const ws = makeMultiTableWorkspace();
    ws.name = 'Primary Study\n## Injected Heading\n> Fake Callout';
    const obs = exportObsidianBundle(ws, { plotId: 'plot-2' });
    expect(obs.markdown).toContain('# Primary Study ## Injected Heading > Fake Callout');
    expect(obs.markdown).not.toMatch(/^## Injected Heading$/m);
  });
});
