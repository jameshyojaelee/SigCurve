import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  buildPlotScene,
  createEmptyWorkspace,
  evaluateWorkspace,
  lockWorkspaceSnapshot,
  SIGCURVE_ENGINE_VERSION,
  type ColumnTable,
  type ContingencyAnalysisResult,
  type NonlinearRegressionResult,
  type TwoSampleTestResult,
} from '@sigcurve/stat-core';
import {
  applyAiPatchToWorkspace,
  auditPublicationSvg,
  autoDetectTidyMapping,
  buildAiSubscriptionContextPack,
  BUILTIN_FIXTURES,
  createBeforeAfterWorkspace,
  createClinicalContingencyWorkspace,
  createDoseResponseWorkspace,
  createElisa5plWorkspace,
  createMichaelisMentenWorkspace,
  createNestedSuperPlotWorkspace,
  createPkClearanceWorkspace,
  createReceptorBindingWorkspace,
  decodeNotionEmbedPayload,
  deserializeWorkspace,
  diffWorkspaces,
  ejectToPythonScript,
  ejectToRScript,
  encodeNotionEmbedPayload,
  exportReproducibleCodeBundle,
  exportSceneToPdf,
  exportSceneToSvg,
  exportTidyDataFrameSnippet,
  extractSvgProvenanceMetadata,
  generateCliBatchSnippet,
  getFixtureWorkspace,
  hexToRgb,
  parseAiPatchResponse,
  pivotTidyCsvToPrismTable,
  safeParseAiPatchResponse,
  SAMPLE_TIDY_CSV_DOSE_RESPONSE,
  SAMPLE_TIDY_CSV_SUPERPLOT,
  serializeTableToTidyCsv,
  serializeWorkspace,
} from '../src/index.js';

describe('R & Python Bioinformatician Code Polish + Tidy Snippets + CLI Batch', () => {
  it('emits clean package headers, sessionInfo(), and version summary in R & Python scripts', () => {
    const ws = createDoseResponseWorkspace();
    const rCode = ejectToRScript(ws);
    const pyCode = ejectToPythonScript(ws);

    expect(rCode).toContain('# Packages: ggplot2, ggprism, drc');
    expect(rCode).toContain('# Install: install.packages(');
    expect(rCode).toContain('sessionInfo()');

    expect(pyCode).toContain('# pip install numpy pandas scipy matplotlib');
    expect(pyCode).toContain('import scipy');
    expect(pyCode).toContain('np.__version__');
    expect(pyCode).toContain('scipy.__version__');
  });

  it('exports tidy inline tibble(...) for R and pd.DataFrame(...) for Python honoring exclusions', () => {
    const ws = createDoseResponseWorkspace();
    const table = ws.tables[0]!;

    const rTibble = exportTidyDataFrameSnippet(table, 'r');
    expect(rTibble).toContain('library(tibble)');
    expect(rTibble).toContain('tibble::tibble(');
    expect(rTibble).toContain('df <- df_raw[!df_raw$excluded, , drop = FALSE]');
    expect(rTibble).toContain('Active non-destructive exclusions filtered out: 1');

    const pyDf = exportTidyDataFrameSnippet(table, 'python');
    expect(pyDf).toContain('import pandas as pd');
    expect(pyDf).toContain('df_raw = pd.DataFrame({');
    expect(pyDf).toContain('df = df_raw[~df_raw["excluded"]].copy()');
    expect(pyDf).toContain('Active non-destructive exclusions filtered out: 1');

    const spTable = createNestedSuperPlotWorkspace().tables[0]!;
    expect(exportTidyDataFrameSnippet(spTable, 'r')).toContain('bio_replicate = factor(');
    expect(exportTidyDataFrameSnippet(spTable, 'python')).toContain('"bio_replicate":');
  });

  it('generates sigcurve batch CLI & Snakemake workflow snippet', () => {
    const ws = createDoseResponseWorkspace();
    const snippet = generateCliBatchSnippet(ws);
    expect(snippet).toContain('#!/usr/bin/env bash');
    expect(snippet).toContain('sigcurve inspect');
    expect(snippet).toContain('sigcurve audit');
    expect(snippet).toContain('sigcurve batch "$TEMPLATE"');
    expect(snippet).toContain('rule sigcurve_batch_plate:');
  });
});

describe('Reproducible .zip Code Bundle Exporter (fflate pure-TS)', () => {
  it('builds a valid PK\\x03\\x04 ZIP archive containing all required reproducibility files', () => {
    const ws = createDoseResponseWorkspace();
    const bundle = exportReproducibleCodeBundle(ws, { author: 'Dr. Jane Bio' });

    expect(bundle.mimeType).toBe('application/zip');
    expect(bundle.filename).toMatch(/-repro-bundle\.zip$/);
    // Verify ZIP local file header magic bytes PK\x03\x04
    expect(bundle.bytes[0]).toBe(0x50);
    expect(bundle.bytes[1]).toBe(0x4b);
    expect(bundle.bytes[2]).toBe(0x03);
    expect(bundle.bytes[3]).toBe(0x04);

    const unzipped = unzipSync(bundle.bytes);
    const names = Object.keys(unzipped);
    for (const required of [
      'data.csv',
      'analysis.R',
      'analysis.py',
      'figure.svg',
      'methods.txt',
      'run_batch.sh',
      'README_REPRODUCE.md',
      'workspace.sigcurve.json',
    ]) {
      expect(names).toContain(required);
    }

    const csv = strFromU8(unzipped['data.csv']!);
    expect(csv).toContain('x,series,replicate,y,excluded');
    expect(csv).toContain('Compound A (Potent)');
    expect(csv).toContain(',true'); // active exclusion documented

    const rScript = strFromU8(unzipped['analysis.R']!);
    expect(rScript).toContain('sessionInfo()');

    const pyScript = strFromU8(unzipped['analysis.py']!);
    expect(pyScript).toContain('# pip install');

    const svg = strFromU8(unzipped['figure.svg']!);
    expect(svg).toContain('<svg');
    expect(svg).toContain('</svg>');

    const methods = strFromU8(unzipped['methods.txt']!);
    expect(methods.length).toBeGreaterThan(40);

    const batchSh = strFromU8(unzipped['run_batch.sh']!);
    expect(batchSh).toContain('sigcurve batch');

    const readme = strFromU8(unzipped['README_REPRODUCE.md']!);
    expect(readme).toContain('Dr. Jane Bio');
    expect(readme).toContain('Rscript analysis.R');
    expect(readme).toContain('python3 analysis.py');
    expect(bundle.summary.fileCount).toBe(names.length);
  });
});

describe('Tidy Long-Format (R / pandas) CSV Auto-Detection & Prism Table Pivoting', () => {
  it('auto-detects and pivots tidy SuperPlot CSV -> NestedTable with batchId color matching', () => {
    const detected = autoDetectTidyMapping(SAMPLE_TIDY_CSV_SUPERPLOT);
    expect(detected.isTidyLongFormat).toBe(true);
    expect(detected.recommendedKind).toBe('nested');
    expect(detected.mapping.groupColumn).toBe('treatment');
    expect(detected.mapping.batchOrReplicateColumn).toBe('donor');
    expect(detected.mapping.valueColumn).toBe('migration_speed');

    const table = pivotTidyCsvToPrismTable(SAMPLE_TIDY_CSV_SUPERPLOT, detected.mapping);
    expect(table.kind).toBe('nested');
    if (table.kind === 'nested') {
      expect(table.groups).toHaveLength(3);
      expect(table.groups.map((g) => g.name)).toEqual(['Vehicle', 'Drug_1uM', 'Drug_10uM']);
      expect(table.groups[0]!.replicates).toHaveLength(3);
      expect(table.groups[0]!.replicates[0]!.batchId).toBe('Donor_1');
      expect(table.groups[0]!.replicates[0]!.values).toEqual([18.4, 21.2, 19.6, 20.8]);
    }
  });

  it('auto-detects and pivots tidy dose-response CSV -> XYTable with sorted X and replicate subcolumns', () => {
    const detected = autoDetectTidyMapping(SAMPLE_TIDY_CSV_DOSE_RESPONSE);
    expect(detected.isTidyLongFormat).toBe(true);
    expect(detected.recommendedKind).toBe('xy');
    expect(detected.mapping.xOrRowColumn).toBe('log10_dose');
    expect(detected.mapping.groupColumn).toBe('compound');
    expect(detected.mapping.valueColumn).toBe('viability');

    const table = pivotTidyCsvToPrismTable(SAMPLE_TIDY_CSV_DOSE_RESPONSE, detected.mapping);
    expect(table.kind).toBe('xy');
    if (table.kind === 'xy') {
      expect(table.xValues).toEqual([-9, -8, -7, -6]);
      expect(table.subcolumnCount).toBe(2);
      expect(table.series.map((s) => s.name)).toEqual(['Compound_A', 'Compound_B']);
      expect(table.series[0]!.subcolumns[0]).toEqual([98.2, 66.4, 16.2, 6.4]);
      expect(table.series[0]!.subcolumns[1]).toEqual([99.5, 63.8, 14.9, 5.9]);
    }
  });

  it('auto-detects and pivots tidy 2-factor CSV -> GroupedTable', () => {
    const csv = [
      'timepoint,treatment,tumor_volume',
      'Day 0,Vehicle,100',
      'Day 0,Vehicle,105',
      'Day 7,Vehicle,210',
      'Day 7,Vehicle,225',
      'Day 0,Drug,98',
      'Day 0,Drug,103',
      'Day 7,Drug,135',
      'Day 7,Drug,142',
    ].join('\n');

    const detected = autoDetectTidyMapping(csv);
    expect(detected.isTidyLongFormat).toBe(true);
    expect(detected.recommendedKind).toBe('grouped');

    const table = pivotTidyCsvToPrismTable(csv, detected.mapping);
    expect(table.kind).toBe('grouped');
    if (table.kind === 'grouped') {
      expect(table.rowLabels).toEqual(['Day 0', 'Day 7']);
      expect(table.groups.map((g) => g.name)).toEqual(['Vehicle', 'Drug']);
      expect(table.subcolumnCount).toBe(2);
      expect(table.groups[1]!.subcolumns[0]).toEqual([98, 135]);
    }
  });

  it('auto-detects paired tidy CSV -> ColumnTable with matchedRows = true', () => {
    const csv = [
      'visit,patient,biomarker_value',
      'Baseline,P1,14.2',
      'Week12,P1,8.4',
      'Baseline,P2,18.6',
      'Week12,P2,10.2',
      'Baseline,P3,11.8',
      'Week12,P3,7.1',
    ].join('\n');

    const detected = autoDetectTidyMapping(csv);
    expect(detected.isTidyLongFormat).toBe(true);
    expect(detected.recommendedKind).toBe('column');

    const table = pivotTidyCsvToPrismTable(csv, detected.mapping);
    expect(table.kind).toBe('column');
    if (table.kind === 'column') {
      expect(table.matchedRows).toBe(true);
      expect(table.rowTitles).toEqual(['P1', 'P2', 'P3']);
      expect(table.columns.map((c) => c.name)).toEqual(['Baseline', 'Week12']);
      expect(table.columns[0]!.values).toEqual([14.2, 18.6, 11.8]);
      expect(table.columns[1]!.values).toEqual([8.4, 10.2, 7.1]);
    }
  });

  it('flags pure wide numeric Prism CSV as non-tidy and round-trips serializeTableToTidyCsv', () => {
    const wideCsv = 'Control,Treated_1,Treated_2\n10.1,15.2,21.3\n11.4,14.8,22.0\n9.8,16.1,20.5\n';
    const detected = autoDetectTidyMapping(wideCsv);
    expect(detected.isTidyLongFormat).toBe(false);

    const spTable = createNestedSuperPlotWorkspace().tables[0]!;
    const exportedCsv = serializeTableToTidyCsv(spTable);
    const reDetected = autoDetectTidyMapping(exportedCsv);
    expect(reDetected.recommendedKind).toBe('nested');
  });
});

describe('Zero-API-Key AI Subscription Context Pack & Strictly-Validated Safe Patch Applier', () => {
  it('builds a compact paste-ready context pack for Claude.ai / ChatGPT / Gemini web', () => {
    const ws = createDoseResponseWorkspace();
    const pack = buildAiSubscriptionContextPack(ws, {
      userGoal: 'Prepare this IC50 curve for Cell single-column submission',
      targetAssistant: 'Claude.ai',
    });

    expect(pack.prompt).toContain('Claude.ai');
    expect(pack.prompt).toContain('Prepare this IC50 curve for Cell single-column submission');
    expect(pack.prompt).toContain('Reviewer #2 Score');
    expect(pack.prompt).toContain('sigcurve-patch-v1');
    expect(pack.prompt).toContain('set_journal_preset');
    expect(pack.prompt).toContain('run_fit');
    expect(pack.snapshot.workspaceId).toBe(ws.id);
    expect(pack.snapshot.activePlotId).toBe('plot-ic50');
    expect(pack.charCount).toBe(pack.prompt.length);
  });

  it('extracts fenced JSON patch from AI prose and applies all safe operations immutably', () => {
    const ws = createDoseResponseWorkspace();
    // Introduce a Reviewer #2 issue (non-colorblind palette) so apply_safe_fixes has real work
    ws.plots[0]!.palette = 'prism_classic';

    const aiReply = [
      'Great dose-response curve! Here are my recommendations for Cell 1-column submission:',
      '1. Switch to colorblind-safe Okabe-Ito via safe fixes.',
      '2. Resize to `cell-1col` (85 × 65 mm) and update labels.',
      '',
      '```json',
      JSON.stringify(
        {
          schemaVersion: 'sigcurve-patch-v1',
          summary: 'Format for Cell 1-column with colorblind-safe palette & 5PL fit',
          actions: [
            { op: 'apply_safe_fixes' },
            { op: 'set_journal_preset', journalPreset: 'cell-1col' },
            { op: 'set_palette', palette: 'viridis' },
            { op: 'set_plot_style', representation: 'points_mean_sd' },
            { op: 'set_error_bar', errorBar: 'ci95' },
            { op: 'set_title', title: 'Cell Fig. 1A — Kinase Inhibition', yTitle: 'Viability (%)' },
            { op: 'toggle_brackets', enabled: true },
            { op: 'run_fit', equationId: 'log_inhibitor_4pl', ciMethod: 'profile_likelihood' },
          ],
        },
        null,
        2,
      ),
      '```',
    ].join('\n');

    const patch = parseAiPatchResponse(aiReply);
    expect(patch.actions).toHaveLength(8);

    const applied = applyAiPatchToWorkspace(ws, patch);
    // Input workspace untouched (immutable)
    expect(ws.plots[0]!.palette).toBe('prism_classic');
    expect(ws.plots[0]!.widthMm).toBe(89);

    // Output workspace updated & re-evaluated
    const outPlot = applied.workspace.plots[0]!;
    expect(outPlot.journalPreset).toBe('cell-1col');
    expect(outPlot.widthMm).toBe(85);
    expect(outPlot.palette).toBe('viridis');
    expect(outPlot.errorBar).toBe('ci95');
    expect(outPlot.title).toBe('Cell Fig. 1A — Kinase Inhibition');
    expect(outPlot.yAxis.title).toBe('Viability (%)');
    expect(outPlot.autoBrackets).toBe(true);
    expect(applied.appliedActions).toHaveLength(8);
    expect(applied.workspace.computedSnapshot?.results['an-4pl']?.kind).toBe('nonlinear_regression');
    expect(applied.workspace.provenance.at(-1)?.action).toBe('apply_ai_patch');

    // Also test auto_analyze patch action on a fresh workspace
    const nestedWs = createNestedSuperPlotWorkspace();
    const autoPatch = parseAiPatchResponse('```json\n{"actions":[{"op":"auto_analyze"}]}\n```');
    const autoApplied = applyAiPatchToWorkspace(nestedWs, autoPatch);
    expect(autoApplied.appliedActions[0]).toContain('Auto-analyzed');
  });

  it('strictly rejects unknown ops, extra unsafe keys, prototype pollution, and malformed replies', () => {
    // Unknown operation
    expect(() =>
      parseAiPatchResponse('```json\n{"actions":[{"op":"delete_all_tables"}]}\n```'),
    ).toThrow();

    // Extra unsafe key on valid operation
    expect(() =>
      parseAiPatchResponse(
        '```json\n{"actions":[{"op":"set_palette","palette":"okabe_ito","shell":"rm -rf /"}]}\n```',
      ),
    ).toThrow();

    // Extra top-level key
    expect(() =>
      parseAiPatchResponse(
        '```json\n{"actions":[{"op":"apply_safe_fixes"}],"eval":"process.exit(1)"}\n```',
      ),
    ).toThrow();

    // Prototype pollution attempt
    expect(() =>
      parseAiPatchResponse(
        '```json\n{"__proto__":{"polluted":true},"actions":[{"op":"apply_safe_fixes"}]}\n```',
      ),
    ).toThrow(/prototype pollution/i);

    // Invalid enum value
    const badPalette = safeParseAiPatchResponse(
      '{"actions":[{"op":"set_palette","palette":"neon_rainbow"}]}',
    );
    expect(badPalette.ok).toBe(false);

    // Empty actions
    expect(safeParseAiPatchResponse('{"actions":[]}').ok).toBe(false);

    // Plain prose with no JSON
    expect(safeParseAiPatchResponse('Looks great! No changes needed.').ok).toBe(false);
  });
});

describe('6 New Pharmacology & Clinical Showcase Workspaces', () => {
  const newFixtureCases = [
    { id: 'pharma-michaelis-menten', build: createMichaelisMentenWorkspace },
    { id: 'pharma-receptor-binding', build: createReceptorBindingWorkspace },
    { id: 'pharma-pk-clearance', build: createPkClearanceWorkspace },
    { id: 'pharma-elisa-5pl', build: createElisa5plWorkspace },
    { id: 'pharma-contingency-or', build: createClinicalContingencyWorkspace },
    { id: 'pharma-before-after', build: createBeforeAfterWorkspace },
  ] as const;

  it('registers all 6 new pharma/clinical fixtures in BUILTIN_FIXTURES and evaluates all with 0 DAG errors', () => {
    expect(BUILTIN_FIXTURES.length).toBeGreaterThanOrEqual(12);

    for (const entry of newFixtureCases) {
      const fromCatalog = getFixtureWorkspace(entry.id);
      expect(fromCatalog).toBeDefined();
      const ws = entry.build();
      expect(fromCatalog!.id).toBe(ws.id);

      const evalRes = evaluateWorkspace(ws);
      expect(Object.keys(evalRes.errors)).toEqual([]);
      expect(evalRes.evaluatedAnalysisIds.length).toBeGreaterThanOrEqual(1);

      // Verify SceneGraph + SVG export and R/Python script ejection succeed cleanly
      const plot = ws.plots[0]!;
      const table = ws.tables[0]!;
      const linkedResults = plot.analysisIds
        .map((id) => evalRes.snapshot.results[id])
        .filter((r): r is NonNullable<typeof r> => Boolean(r));
      const scene = buildPlotScene(plot, table, linkedResults);
      const svg = exportSceneToSvg(scene);
      expect(svg).toContain('<svg');
      expect(ejectToRScript(ws)).toContain('sessionInfo()');
      expect(ejectToPythonScript(ws)).toContain('# pip install');
    }
  });

  it('recovers accurate pharmacology parameters for Michaelis-Menten, Receptor Binding, PK Decay, 5PL ELISA, Contingency OR & Ratio Paired t', () => {
    // 1. Michaelis-Menten: WT Km ~ 15 uM, Vmax ~ 120; +Inhibitor Km_app ~ 48 uM
    const mmRes = evaluateWorkspace(createMichaelisMentenWorkspace()).snapshot.results[
      'an-michaelis-menten'
    ] as NonlinearRegressionResult;
    expect(mmRes.kind).toBe('nonlinear_regression');
    expect(mmRes.fits[0]!.converged).toBe(true);
    expect(mmRes.fits[0]!.rSquared).toBeGreaterThan(0.99);
    const wtKm = mmRes.fits[0]!.parameters.find((p) => p.name === 'Km')!.value;
    const inhKm = mmRes.fits[1]!.parameters.find((p) => p.name === 'Km')!.value;
    expect(wtKm).toBeGreaterThan(12);
    expect(wtKm).toBeLessThan(18);
    expect(inhKm).toBeGreaterThan(40);
    expect(inhKm).toBeLessThan(56);

    // 2. Receptor Binding: WT Bmax ~ 450, Kd ~ 2.5 nM; Mutant Kd ~ 12 nM
    const rbRes = evaluateWorkspace(createReceptorBindingWorkspace()).snapshot.results[
      'an-receptor-binding'
    ] as NonlinearRegressionResult;
    expect(rbRes.fits[0]!.converged).toBe(true);
    expect(rbRes.fits[0]!.rSquared).toBeGreaterThan(0.99);
    const wtKd = rbRes.fits[0]!.parameters.find((p) => p.name === 'Kd')!.value;
    const mutKd = rbRes.fits[1]!.parameters.find((p) => p.name === 'Kd')!.value;
    expect(wtKd).toBeGreaterThan(2.0);
    expect(wtKd).toBeLessThan(3.0);
    expect(mutKd).toBeGreaterThan(10.0);
    expect(mutKd).toBeLessThan(14.0);

    // 3. PK Clearance: One-phase decay half-life ~ 4.0 h vs ~ 1.26 h
    const pkRes = evaluateWorkspace(createPkClearanceWorkspace()).snapshot.results[
      'an-pk-decay'
    ] as NonlinearRegressionResult;
    expect(pkRes.fits[0]!.converged).toBe(true);
    const leadT12 = pkRes.fits[0]!.derivedMetrics?.HalfLife?.value ?? 0;
    const parentT12 = pkRes.fits[1]!.derivedMetrics?.HalfLife?.value ?? 0;
    expect(leadT12).toBeGreaterThan(3.6);
    expect(leadT12).toBeLessThan(4.4);
    expect(parentT12).toBeGreaterThan(1.1);
    expect(parentT12).toBeLessThan(1.5);

    // 4. ELISA 5PL standard curve
    const elisaRes = evaluateWorkspace(createElisa5plWorkspace()).snapshot.results[
      'an-elisa-5pl'
    ] as NonlinearRegressionResult;
    expect(elisaRes.fits[0]!.converged).toBe(true);
    expect(elisaRes.fits[0]!.rSquared).toBeGreaterThan(0.998);

    // 5. Clinical 2x2 Contingency (Fisher exact + Baptista-Pike OR ~ 6.73)
    const ctRes = evaluateWorkspace(createClinicalContingencyWorkspace()).snapshot.results[
      'an-contingency-fisher'
    ] as ContingencyAnalysisResult;
    expect(ctRes.kind).toBe('contingency');
    expect(ctRes.pValue).toBeLessThan(0.001);
    expect(ctRes.effectSizes?.oddsRatio?.method).toBe('baptista_pike');
    expect(ctRes.effectSizes?.oddsRatio?.estimate).toBeGreaterThan(5.0);
    expect(ctRes.effectSizes?.oddsRatio?.estimate).toBeLessThan(9.0);
    expect(ctRes.effectSizes?.oddsRatio?.ciLower).toBeGreaterThan(2.0);
    expect(ctRes.effectSizes?.oddsRatio?.ciUpper).toBeGreaterThan(10.0);

    // 6. Paired Before-After (Ratio Paired t-test)
    const baRes = evaluateWorkspace(createBeforeAfterWorkspace()).snapshot.results[
      'an-ratio-paired-t'
    ] as TwoSampleTestResult;
    expect(baRes.kind).toBe('two_sample_test');
    expect(baRes.method).toBe('ratio_paired_t');
    expect(baRes.pValue).toBeLessThan(0.0001);
  });
});

describe('Self-Verifying Repro Bundle, Embedded SVG/PDF Provenance & Live verify_repro.py', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const venvPython = path.join(repoRoot, '.venv', 'bin', 'python');
  const pythonBin = existsSync(venvPython) ? venvPython : 'python3';

  it('includes results.json, verify_repro.py, requirements.txt, SHA256SUMS.txt, current version header, and SVG metadata', () => {
    const locked = lockWorkspaceSnapshot(createDoseResponseWorkspace(), {
      note: 'Manuscript Fig 1B <final> & "verified"',
    });
    const bundle = exportReproducibleCodeBundle(locked.workspace, { author: 'Dr. Jane Bio' });
    const unzipped = unzipSync(bundle.bytes);
    const names = Object.keys(unzipped);

    for (const file of ['results.json', 'verify_repro.py', 'requirements.txt', 'SHA256SUMS.txt']) {
      expect(names).toContain(file);
    }

    const readme = strFromU8(unzipped['README_REPRODUCE.md']!);
    expect(readme).toContain(`SigCurve v${SIGCURVE_ENGINE_VERSION}`);
    expect(readme).not.toContain('SigCurve v0.1.0');
    expect(readme).toContain(locked.lock.rawDataSha256);
    expect(readme).toContain('python3 verify_repro.py');

    const resultsJson = JSON.parse(strFromU8(unzipped['results.json']!)) as Record<string, unknown>;
    expect(resultsJson.schemaVersion).toBe('sigcurve-repro-results-v1');
    expect(resultsJson.engineVersion).toBe(SIGCURVE_ENGINE_VERSION);
    expect(resultsJson.rawDataSha256).toBe(locked.lock.rawDataSha256);
    expect(resultsJson.resultsSha256).toBe(locked.lock.resultsSha256);

    const svg = strFromU8(unzipped['figure.svg']!);
    expect(auditPublicationSvg(svg).valid).toBe(true);
    const meta = extractSvgProvenanceMetadata(svg);
    expect(meta).not.toBeNull();
    expect(meta?.rawDataSha256).toBe(locked.lock.rawDataSha256);
    expect(meta?.lockStatus).toBe('verified');
    expect(meta?.aiDataMutationCount).toBe(0);

    expect(bundle.summary.engineVersion).toBe(SIGCURVE_ENGINE_VERSION);
    expect(bundle.summary.lockStatus).toBe('verified');
    expect(bundle.summary.aiDataMutationCount).toBe(0);
  });

  it('runs verify_repro.py end-to-end on real bundles and catches tampered files & path traversal', () => {
    const workDir = mkdtempSync(path.join(tmpdir(), 'sigcurve-repro-verify-'));
    try {
      for (const [label, ws] of [
        ['dose', createDoseResponseWorkspace()],
        ['before_after', createBeforeAfterWorkspace()],
      ] as const) {
        const dir = path.join(workDir, label);
        mkdirSync(dir, { recursive: true });
        const bundle = exportReproducibleCodeBundle(ws);
        const unzipped = unzipSync(bundle.bytes);
        // Write every file in the unzipped bundle
        for (const [fname, bytes] of Object.entries(unzipped)) {
          writeFileSync(path.join(dir, fname), bytes);
        }

        const out = execFileSync(pythonBin, [path.join(dir, 'verify_repro.py')], {
          cwd: dir,
          encoding: 'utf8',
          timeout: 60_000,
        });
        expect(out).toContain('[PASS] SHA256SUMS.txt verified');
        expect(out).toContain('[PASS] Numerical parity verified');
      }

      // Tamper test: alter 1 byte in data.csv -> verify_repro.py MUST fail
      const tamperDir = path.join(workDir, 'dose');
      const csvPath = path.join(tamperDir, 'data.csv');
      writeFileSync(csvPath, readFileSync(csvPath, 'utf8') + '\n', 'utf8');
      let tamperFailed = false;
      try {
        execFileSync(pythonBin, [path.join(tamperDir, 'verify_repro.py'), '--skip-run'], {
          cwd: tamperDir,
          encoding: 'utf8',
        });
      } catch (err) {
        tamperFailed = true;
        const stdout = (err as { stdout?: string }).stdout ?? '';
        expect(stdout).toContain('SHA-256 mismatch for data.csv');
      }
      expect(tamperFailed).toBe(true);

      // Path traversal test in SHA256SUMS.txt -> verify_repro.py MUST fail
      const sumsPath = path.join(tamperDir, 'SHA256SUMS.txt');
      writeFileSync(
        sumsPath,
        `${'a'.repeat(64)}  ../outside.txt\n` + readFileSync(sumsPath, 'utf8'),
        'utf8',
      );
      let traversalFailed = false;
      try {
        execFileSync(pythonBin, [path.join(tamperDir, 'verify_repro.py'), '--skip-run'], {
          cwd: tamperDir,
          encoding: 'utf8',
        });
      } catch (err) {
        traversalFailed = true;
        const stdout = (err as { stdout?: string }).stdout ?? '';
        expect(stdout).toContain('unsafe filename');
      }
      expect(traversalFailed).toBe(true);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('embeds escaped provenance metadata in both SVG and PDF 1.4 without breaking validation', () => {
    const ws = createDoseResponseWorkspace();
    const ev = evaluateWorkspace(ws);
    const tbl = ws.tables[0]!;
    const plt = ws.plots[0]!;
    const scene = buildPlotScene(plt, tbl, Object.values(ev.snapshot.results));
    const specialMeta = {
      software: 'SigCurve',
      engineVersion: SIGCURVE_ENGINE_VERSION,
      workspaceId: ws.id,
      workspaceName: 'Dose (IC50) <test> & "quoted" \\ slash',
      rawDataSha256: 'a'.repeat(64),
      resultsSha256: 'b'.repeat(64),
      exportedAt: '2026-06-01T12:00:00.000Z',
      lockStatus: 'verified' as const,
      aiDataMutationCount: 0,
      aiExclusionMutationCount: 0,
      disclosure: '0 LLM-generated numbers (verified) <ok> & clean',
    };

    const svg = exportSceneToSvg(scene, { provenanceMetadata: specialMeta });
    expect(auditPublicationSvg(svg).valid).toBe(true);
    const parsedMeta = extractSvgProvenanceMetadata(svg);
    expect(parsedMeta?.workspaceName).toBe(specialMeta.workspaceName);
    expect(parsedMeta?.disclosure).toBe(specialMeta.disclosure);

    // R05 adversarial checks: literal XML entities never double-unescape, invalid XML 1.0 chars sanitized, ElementTree ns1: prefix & comment decoy ignored
    const entityMeta = {
      ...specialMeta,
      workspaceName: 'p &lt; 0.05 say &quot;hi&quot; &#39;ok&#39; a\uFFFEb\uD800c\x0bd',
      figureTitle: 'Figure 1B',
    };
    const entitySvg = exportSceneToSvg(scene, { provenanceMetadata: entityMeta });
    expect(auditPublicationSvg(entitySvg).valid).toBe(true);
    expect(entitySvg).not.toContain('\uFFFE');
    expect(entitySvg).not.toContain('\x0b');
    const extractedEntity = extractSvgProvenanceMetadata(entitySvg);
    expect(extractedEntity?.workspaceName).toBe('p &lt; 0.05 say &quot;hi&quot; &#39;ok&#39; a\uFFFDb\uFFFDc\uFFFDd');
    expect(extractedEntity?.figureTitle).toBe('Figure 1B');

    // ElementTree re-save with ns1: prefix + decoy inside XML comment
    const reencodedSvg = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:ns1="https://sigcurve.org/ns/provenance/1"><!-- <sigcurve:provenance engine-version="9.9.9" lock-status="verified"/> --><metadata><ns1:provenance engine-version="0.3.0" workspace='a /> b' lock-status="data_modified"></ns1:provenance></metadata></svg>`;
    const parsedReencoded = extractSvgProvenanceMetadata(reencodedSvg);
    expect(parsedReencoded?.engineVersion).toBe('0.3.0');
    expect(parsedReencoded?.workspaceName).toBe('a /> b');
    expect(parsedReencoded?.lockStatus).toBe('data_modified');

    // Self-closing <metadata/> must NOT swallow an overflowing rect in auditPublicationSvg
    const sneakySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="89mm" height="65mm" viewBox="0 0 89 65"><metadata id="empty"/><g id="layer-data"><rect x="0" y="0" width="500" height="20" fill="#000"/></g><metadata>end</metadata></svg>`;
    expect(auditPublicationSvg(sneakySvg).valid).toBe(false);

    // R06 PDF /Info checks: pure ASCII escaped literal AND lossless UTF-16BE <FEFF...> for Unicode accents
    const pdfBytes = exportSceneToPdf(scene, { provenanceMetadata: specialMeta });
    const pdfStr = Buffer.from(pdfBytes).toString('latin1');
    expect(pdfStr.startsWith('%PDF-1.4')).toBe(true);
    expect(pdfStr).toContain('/Info ');
    expect(pdfStr).toContain('/Producer (SigCurve');
    expect(pdfStr).toContain(`rawDataSha256=${specialMeta.rawDataSha256}`);
    expect(pdfStr).toContain('Dose \\(IC50\\)');
    expect(pdfStr).toContain('\\\\ slash');
    expect(pdfStr.trimEnd().endsWith('%%EOF')).toBe(true);

    const unicodePdfBytes = exportSceneToPdf(scene, {
      provenanceMetadata: {
        ...specialMeta,
        figureTitle: 'Müller café Å – 5’-UTR',
      },
    });
    const unicodePdfStr = Buffer.from(unicodePdfBytes).toString('latin1');
    expect(unicodePdfStr).toContain('/Title <FEFF');
    expect(unicodePdfStr).not.toContain('NaN');

    // hexToRgb 3-char non-hex guard (R06 P1 #2)
    expect(hexToRgb('red')).toEqual([17, 17, 20]);
    expect(hexToRgb('tan')).toEqual([17, 17, 20]);
    expect(hexToRgb('#f0a')).toEqual([255, 0, 170]);
  });

  it('passes hardened verify_repro.py on outliers, catalog 4PL IDs, duplicate column names, and rejects unlisted/molar-tampered bundles', () => {
    const workDir = mkdtempSync(path.join(tmpdir(), 'sigcurve-repro-adv-'));
    try {
      // 1. Deterministic byte-identical zip for identical inputs
      const wsFixed = createDoseResponseWorkspace();
      const b1 = exportReproducibleCodeBundle(wsFixed, { createdAt: '2026-06-01T00:00:00.000Z' });
      const b2 = exportReproducibleCodeBundle(wsFixed, { createdAt: '2026-06-01T00:00:00.000Z' });
      expect(Buffer.compare(Buffer.from(b1.bytes), Buffer.from(b2.bytes))).toBe(0);

      // 2. Outliers bundle must check > 0 metrics (not empty 0-check PASS!)
      const wsOut = createEmptyWorkspace({ id: 'ws-out', name: 'Outlier Check' });
      const outTbl: ColumnTable = {
        id: 'tbl-out',
        name: 'Assay',
        kind: 'column',
        columns: [
          { id: 'c1', name: 'Ctrl', values: [10.1, 10.2, 9.8, 10.0, 9.9, 10.1, 99.0] },
          { id: 'c2', name: 'Treat', values: [5.0, 5.1, 4.9, 5.2, 4.8, 5.0] },
        ],
        exclusions: [],
      };
      wsOut.tables.push(outTbl);
      wsOut.analyses.push({
        id: 'an-rout',
        name: 'ROUT Outliers',
        sourceId: outTbl.id,
        enabled: true,
        spec: { kind: 'outliers', method: 'rout', qPercent: 1 },
      });
      const outDir = path.join(workDir, 'outliers');
      mkdirSync(outDir, { recursive: true });
      const outBundle = exportReproducibleCodeBundle(wsOut);
      for (const [f, bytes] of Object.entries(unzipSync(outBundle.bytes))) {
        writeFileSync(path.join(outDir, f), bytes);
      }
      const outStdout = execFileSync(pythonBin, [path.join(outDir, 'verify_repro.py')], {
        cwd: outDir,
        encoding: 'utf8',
        timeout: 60_000,
      });
      expect(outStdout).toContain('[PASS] Numerical parity verified');
      expect(outStdout).toContain('2 metric(s)');

      // 3. Duplicate column names in 1-way ANOVA ("A", "A", "B") must verify accurately!
      const wsDup = createEmptyWorkspace({ id: 'ws-dup', name: 'Dup Names ANOVA' });
      const dupTbl: ColumnTable = {
        id: 'tbl-dup',
        name: 'Groups',
        kind: 'column',
        columns: [
          { id: 'g1', name: 'A', values: [1.0, 1.2, 1.1, 0.9] },
          { id: 'g2', name: 'A', values: [4.0, 4.2, 3.9, 4.1] },
          { id: 'g3', name: 'B', values: [2.5, 2.6, 2.4, 2.5] },
        ],
        exclusions: [],
      };
      wsDup.tables.push(dupTbl);
      wsDup.analyses.push({
        id: 'an-dup-aov',
        name: '1-Way ANOVA',
        sourceId: dupTbl.id,
        enabled: true,
        spec: { kind: 'one_way_anova', method: 'ordinary' },
      });
      const dupDir = path.join(workDir, 'dup-anova');
      mkdirSync(dupDir, { recursive: true });
      for (const [f, bytes] of Object.entries(unzipSync(exportReproducibleCodeBundle(wsDup).bytes))) {
        writeFileSync(path.join(dupDir, f), bytes);
      }
      const dupStdout = execFileSync(pythonBin, [path.join(dupDir, 'verify_repro.py')], {
        cwd: dupDir,
        encoding: 'utf8',
        timeout: 60_000,
      });
      expect(dupStdout).toContain('[PASS] Numerical parity verified');

      // 4. Planted hashlib.py in bundle directory MUST be rejected (unlisted file + module shadowing blocked!)
      writeFileSync(path.join(dupDir, 'hashlib.py'), 'raise RuntimeError("shadowed")\n', 'utf8');
      let shadowFailed = false;
      try {
        execFileSync(pythonBin, [path.join(dupDir, 'verify_repro.py'), '--skip-run'], {
          cwd: dupDir,
          encoding: 'utf8',
        });
      } catch (err) {
        shadowFailed = true;
        const stdout = (err as { stdout?: string }).stdout ?? '';
        expect(stdout).toContain('Unlisted file present');
      }
      expect(shadowFailed).toBe(true);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it('strips reproducibilityLock from Notion embeds, roundtrips ROC snapshots, and diffs locks/provenance', () => {
    const locked = lockWorkspaceSnapshot(createDoseResponseWorkspace(), {
      note: 'CONFIDENTIAL_REVIEW_NOTE',
    });
    const encoded = encodeNotionEmbedPayload(locked.workspace);
    const decoded = decodeNotionEmbedPayload(encoded);
    expect(decoded.reproducibilityLock).toBeUndefined();
    expect(JSON.stringify(decoded)).not.toContain('CONFIDENTIAL_REVIEW_NOTE');

    // diffWorkspaces detects lock & provenance delta
    const baseWs = createDoseResponseWorkspace();
    const diff = diffWorkspaces(baseWs, locked.workspace);
    expect(diff.identical).toBe(false);
    expect(diff.reproducibilityLockChanged).toBe('added');
    expect(diff.provenanceDelta).toBeDefined();

    // ROC workspace serialized WITH computedSnapshot reloads cleanly despite ±Infinity thresholds
    const rocFixture = BUILTIN_FIXTURES.find((f) => f.id.includes('roc'));
    expect(rocFixture).toBeDefined();
    const rocWs = getFixtureWorkspace(rocFixture!.id)!;
    const ev = evaluateWorkspace(rocWs);
    const withSnap = { ...rocWs, computedSnapshot: ev.snapshot };
    const reloaded = deserializeWorkspace(serializeWorkspace(withSnap));
    expect(reloaded.computedSnapshot?.results).toBeDefined();
  });
});
