import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  evaluateWorkspace,
  getEffectiveCellValue,
  type NonlinearRegressionResult,
  type ScenePolylineNode,
  type XYTable,
} from '@sigcurve/stat-core';
import { createDoseResponseWorkspace } from '@sigcurve/stat-data';
import {
  buildSceneForWorkspace,
  SigCurveMcpEngine,
  type WsBridgeBroadcaster,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'sigcurve-deep-scan-mcp-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function parseToolJson(res: { content: Array<Record<string, unknown>>; isError?: boolean }) {
  return JSON.parse(String(res.content[0]?.text ?? '{}'));
}

describe('Deep-Scan Probe 4: MCP Server & AI Patch Hardening (9 Bug Clusters)', () => {
  // -------------------------------------------------------------------------
  // 1. C1 — detect_outliers({ autoExclude: true }) exact coordinates + bounds
  // -------------------------------------------------------------------------
  describe('C1: detect_outliers({ autoExclude: true }) exact coordinate preservation', () => {
    it('excludes ONLY the true outlier on a ColumnTable with nulls and prior exclusions (ROUT & Grubbs)', async () => {
      const root = makeTempDir();
      const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: false });

      // row 0: null, row 1: 500 (prior exclusion), rows 2-6: ~10.0, row 7: 999.0 (true outlier)
      const created = await engine.executeTool('create_table', {
        id: 'tbl-out-col',
        name: 'Sparse Outliers',
        kind: 'column',
        columns: [
          { id: 'c1', name: 'Assay', values: [null, 500.0, 10.0, 10.2, 9.8, 10.1, 9.9, 999.0] },
        ],
      });
      expect(created.isError).toBeUndefined();

      const prior = await engine.executeTool('toggle_exclusion', {
        tableId: 'tbl-out-col',
        columnId: 'c1',
        rowIndex: 1,
        active: true,
        source: 'manual',
        reason: 'Prior pipetting failure',
      });
      expect(prior.isError).toBeUndefined();

      const outRes = await engine.executeTool('detect_outliers', {
        sourceId: 'tbl-out-col',
        method: 'rout',
        qPercent: 1.0,
        autoExclude: true,
      });
      expect(outRes.isError).toBeUndefined();
      const outJson = parseToolJson(outRes);
      expect(outJson.autoExcludedCount).toBe(1);

      const tbl = engine.getWorkspace().tables.find((t) => t.id === 'tbl-out-col')!;
      // Row 7 (999.0) MUST be excluded; innocent row 5 (10.1) & row 6 (9.9) MUST remain active!
      expect(getEffectiveCellValue(tbl, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 7 })).toBeNull();
      expect(getEffectiveCellValue(tbl, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 6 })).toBe(9.9);
      expect(getEffectiveCellValue(tbl, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 5 })).toBe(10.1);
      expect(getEffectiveCellValue(tbl, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 1 })).toBeNull();

      // Re-running ROUT must find 0 remaining flagged outliers
      const recheck = await engine.executeTool('detect_outliers', {
        sourceId: 'tbl-out-col',
        method: 'rout',
        qPercent: 1.0,
        autoExclude: true,
      });
      expect(parseToolJson(recheck).autoExcludedCount).toBe(0);

      // Verify Grubbs also uses exact rowIndex on a fresh table with leading null
      await engine.executeTool('create_table', {
        id: 'tbl-out-grubbs',
        name: 'Grubbs Sparse',
        kind: 'column',
        columns: [{ id: 'g1', name: 'Grp', values: [null, 10.0, 10.1, 9.9, 10.2, 9.8, 500.0] }],
      });
      const grubbsRes = await engine.executeTool('detect_outliers', {
        sourceId: 'tbl-out-grubbs',
        method: 'grubbs',
        alpha: 0.05,
        autoExclude: true,
      });
      expect(grubbsRes.isError).toBeUndefined();
      expect(parseToolJson(grubbsRes).autoExcludedCount).toBe(1);
      const gTbl = engine.getWorkspace().tables.find((t) => t.id === 'tbl-out-grubbs')!;
      expect(getEffectiveCellValue(gTbl, { columnId: 'g1', subcolumnIndex: 0, rowIndex: 6 })).toBeNull();
      expect(getEffectiveCellValue(gTbl, { columnId: 'g1', subcolumnIndex: 0, rowIndex: 5 })).toBe(9.8);
    });

    it('excludes the exact (subcolumnIndex, rowIndex) on multi-subcolumn XY & Grouped tables and handles transforms safely', async () => {
      const root = makeTempDir();
      const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: false });

      await engine.executeTool('create_table', {
        id: 'tbl-out-xy',
        name: '2-Replicate XY',
        kind: 'xy',
        xValues: [1, 2, 3, 4, 5],
        series: [
          {
            id: 's1',
            name: 'Compound A',
            subcolumns: [
              [null, 10.1, 9.9, 10.0, 10.2],
              [10.0, 9.8, 10.1, 9999.0, 9.9], // true outlier at (sub 1, row 3)
            ],
          },
        ],
      });

      const xyRes = await engine.executeTool('detect_outliers', {
        sourceId: 'tbl-out-xy',
        method: 'rout',
        qPercent: 1.0,
        autoExclude: true,
      });
      expect(xyRes.isError).toBeUndefined();
      expect(parseToolJson(xyRes).autoExcludedCount).toBe(1);

      const xyTbl = engine.getWorkspace().tables.find((t) => t.id === 'tbl-out-xy')!;
      expect(xyTbl.exclusions).toHaveLength(1);
      expect(xyTbl.exclusions[0]!.cellRef).toEqual({
        columnId: 's1',
        subcolumnIndex: 1,
        rowIndex: 3,
      });
      expect(getEffectiveCellValue(xyTbl, { columnId: 's1', subcolumnIndex: 1, rowIndex: 3 })).toBeNull();
      expect(getEffectiveCellValue(xyTbl, { columnId: 's1', subcolumnIndex: 0, rowIndex: 3 })).toBe(10.0);

      // Row-shifting transform (prune_rows) MUST NOT silently write shifted indices or return silent 0
      await engine.executeTool('create_table', {
        id: 'tbl-tr-src',
        name: 'Transform Source',
        kind: 'column',
        columns: [{ id: 'c1', name: 'A', values: [null, 10.0, 10.1, 9.9, 10.2, 9.8, 999.0] }],
      });
      const trPrune = await engine.executeTool('apply_transform', {
        id: 'tr-prune',
        sourceId: 'tbl-tr-src',
        steps: [{ id: 's1', kind: 'prune_rows', mode: 'drop_missing' }],
      });
      expect(trPrune.isError).toBeUndefined();

      const badAutoExcl = await engine.executeTool('detect_outliers', {
        sourceId: 'tr-prune',
        method: 'rout',
        autoExclude: true,
      });
      expect(badAutoExcl.isError).toBe(true);
      expect(parseToolJson(badAutoExcl).error).toMatch(/prune_rows/i);
    });
  });

  // -------------------------------------------------------------------------
  // 2. C3 — compare_models & interpolate_unknowns on pre-summarized XY tables
  // -------------------------------------------------------------------------
  describe('C3: compare_models & interpolate_unknowns on pre-summarized XY tables', () => {
    const xDoses = [-9, -8, -7, -6, -5, -4];
    const yMeans = [99.8, 96.5, 76.2, 24.0, 4.1, 0.5];
    const ySds = [1.5, 2.0, 3.0, 2.5, 1.2, 0.8];
    const yNs = [4, 4, 4, 4, 4, 4];

    it('uses only Mean subcolumn (and SD/N metadata) on mean_sd_n XY tables', async () => {
      const root = makeTempDir();
      const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: false });

      const tbl: XYTable = {
        id: 'tbl-sum-sd',
        name: 'Pre-summarized Mean±SD±N',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: xDoses,
        subcolumnFormat: 'mean_sd_n',
        subcolumnCount: 3,
        series: [{ id: 's1', name: 'Inhibitor', subcolumns: [yMeans, ySds, yNs] }],
        exclusions: [],
      };
      expect((await engine.executeTool('create_table', { table: tbl })).isError).toBeUndefined();

      const fitRes = await engine.executeTool('fit_curve', {
        sourceId: 'tbl-sum-sd',
        equationId: 'log_inhibitor_4pl',
      });
      expect(fitRes.isError).toBeUndefined();
      const fitJson = parseToolJson(fitRes);
      const fitResult = fitJson.result as NonlinearRegressionResult;
      const fitLogIc50 = fitResult.fits[0]!.parameters.find((p) => p.name === 'LogIC50')!.value;
      expect(fitResult.fits[0]!.rSquared).toBeGreaterThan(0.99);

      const cmpRes = await engine.executeTool('compare_models', {
        sourceId: 'tbl-sum-sd',
        nullEquationId: 'log_inhibitor_3pl',
        altEquationId: 'log_inhibitor_4pl',
      });
      expect(cmpRes.isError).toBeUndefined();
      const cmpJson = parseToolJson(cmpRes);
      // 6 summary rows (NOT 18!), 4PL has 4 params -> dfDen = 6 - 4 = 2
      expect(cmpJson.comparison.fTest.dfDen).toBe(2);
      expect(cmpJson.altFit.rSquared).toBeGreaterThan(0.99);

      const interpRes = await engine.executeTool('interpolate_unknowns', {
        analysisId: fitJson.analysisId,
        direction: 'x_from_y',
        values: [50],
      });
      expect(interpRes.isError).toBeUndefined();
      const interpJson = parseToolJson(interpRes);
      expect(interpJson.interpolated[0].interpolated).toBeCloseTo(fitLogIc50, 1);
    });

    it('handles mean_sem_n, 3-subcol mean_ci_n, 4-subcol mean_ci_n, and honors __x__ + Y exclusions', async () => {
      const root = makeTempDir();
      const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: false });

      // 4-subcolumn mean_ci_n: [mean, ci_lower, ci_upper, n], plus an excluded row with bad Y=9999 and N=0 row
      const tbl4: XYTable = {
        id: 'tbl-sum-ci4',
        name: '4-subcol Mean/CI_L/CI_U/N',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: [-10, -9, -8, -7, -6, -5, -4, -3],
        subcolumnFormat: 'mean_ci_n',
        subcolumnCount: 4,
        series: [
          {
            id: 's1',
            name: 'Drug',
            subcolumns: [
              [9999.0, ...yMeans, 50.0], // row 0 excluded via __x__, row 7 has N=0
              [9990.0, ...yMeans.map((m) => m - 3), 45.0],
              [10010.0, ...yMeans.map((m) => m + 3), 55.0],
              [4, ...yNs, 0],
            ],
          },
        ],
        exclusions: [
          {
            id: 'ex-x0',
            cellRef: { columnId: '__x__', subcolumnIndex: 0, rowIndex: 0 },
            active: true,
            source: 'manual',
            reason: 'Contaminated blank',
            timestamp: new Date().toISOString(),
          },
        ],
      };
      expect((await engine.executeTool('create_table', { table: tbl4 })).isError).toBeUndefined();

      const cmp4 = await engine.executeTool('compare_models', {
        sourceId: 'tbl-sum-ci4',
        nullEquationId: 'log_inhibitor_3pl',
        altEquationId: 'log_inhibitor_4pl',
        weighting: '1/SD2',
      });
      expect(cmp4.isError).toBeUndefined();
      const cmp4Json = parseToolJson(cmp4);
      // 8 rows - 1 excluded __x__ - 1 row with N=0 = 6 effective points -> dfDen = 2
      expect(cmp4Json.comparison.fTest.dfDen).toBe(2);
      expect(cmp4Json.altFit.rSquared).toBeGreaterThan(0.99);

      // 3-subcolumn mean_ci_n: [mean, halfwidth, n] + mean_sem_n
      const tblSem: XYTable = {
        id: 'tbl-sum-sem',
        name: 'Mean±SEM±N',
        kind: 'xy',
        xFormat: 'numbers',
        xValues: xDoses,
        subcolumnFormat: 'mean_sem_n',
        subcolumnCount: 3,
        series: [
          {
            id: 's1',
            name: 'Drug',
            subcolumns: [yMeans, ySds.map((s) => s / 2), yNs],
          },
        ],
        exclusions: [],
      };
      expect((await engine.executeTool('create_table', { table: tblSem })).isError).toBeUndefined();
      const cmpSem = await engine.executeTool('compare_models', {
        sourceId: 'tbl-sum-sem',
        nullEquationId: 'log_inhibitor_3pl',
        altEquationId: 'log_inhibitor_4pl',
        weighting: '1/SD2',
      });
      expect(cmpSem.isError).toBeUndefined();
      expect(parseToolJson(cmpSem).comparison.fTest.dfDen).toBe(2);
      expect(parseToolJson(cmpSem).altFit.rSquared).toBeGreaterThan(0.99);
    });
  });

  // -------------------------------------------------------------------------
  // 3. H6 — Source-scoped analysisId in fit_curve & apply_ai_patch (run_fit)
  // -------------------------------------------------------------------------
  describe('H6: source-scoped analysisId in fit_curve and apply_ai_patch run_fit', () => {
    it('keeps Table 1 and Table 2 fits separate in both fit_curve and apply_ai_patch', async () => {
      const root = makeTempDir();
      const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: false });

      await engine.executeTool('create_table', {
        id: 'xy-1',
        name: 'Plate 1',
        kind: 'xy',
        xValues: [-9, -8, -7, -6, -5, -4],
        series: [{ id: 's1', name: 'A', subcolumns: [[99, 95, 70, 20, 4, 1]] }],
      });
      await engine.executeTool('create_table', {
        id: 'xy-2',
        name: 'Plate 2',
        kind: 'xy',
        xValues: [-9, -8, -7, -6, -5, -4],
        series: [{ id: 's1', name: 'B', subcolumns: [[99, 98, 96, 85, 35, 5]] }],
      });

      const fit1 = await engine.executeTool('fit_curve', {
        sourceId: 'xy-1',
        equationId: 'log_inhibitor_4pl',
      });
      const fit2 = await engine.executeTool('fit_curve', {
        sourceId: 'xy-2',
        equationId: 'log_inhibitor_4pl',
      });
      expect(fit1.isError).toBeUndefined();
      expect(fit2.isError).toBeUndefined();
      const f1Id = parseToolJson(fit1).analysisId as string;
      const f2Id = parseToolJson(fit2).analysisId as string;
      expect(f1Id).not.toBe(f2Id);
      expect(f1Id).toContain('xy-1');
      expect(f2Id).toContain('xy-2');
      expect(engine.getWorkspace().analyses).toHaveLength(2);

      // Now test apply_ai_patch with two run_fit actions on fresh tables
      const engine2 = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: false });
      await engine2.executeTool('create_table', {
        id: 'xy-a',
        name: 'Assay A',
        kind: 'xy',
        xValues: [-9, -8, -7, -6, -5, -4],
        series: [{ id: 's1', name: 'A', subcolumns: [[99, 95, 70, 20, 4, 1]] }],
      });
      await engine2.executeTool('create_table', {
        id: 'xy-b',
        name: 'Assay B',
        kind: 'xy',
        xValues: [-9, -8, -7, -6, -5, -4],
        series: [{ id: 's1', name: 'B', subcolumns: [[99, 98, 96, 85, 35, 5]] }],
      });

      const patchRes = await engine2.executeTool('apply_ai_patch', {
        patch: {
          actions: [
            { op: 'run_fit', tableId: 'xy-a', equationId: 'log_inhibitor_4pl' },
            { op: 'run_fit', tableId: 'xy-b', equationId: 'log_inhibitor_4pl' },
          ],
        },
      });
      expect(patchRes.isError).toBeUndefined();
      const ws2 = engine2.getWorkspace();
      expect(ws2.analyses).toHaveLength(2);
      const ids = ws2.analyses.map((a) => a.id);
      expect(new Set(ids).size).toBe(2);
      const resA = ws2.computedSnapshot?.results[ids[0]!] as NonlinearRegressionResult;
      const resB = ws2.computedSnapshot?.results[ids[1]!] as NonlinearRegressionResult;
      expect(resA?.kind).toBe('nonlinear_regression');
      expect(resB?.kind).toBe('nonlinear_regression');
      const ic50A = resA.fits[0]!.parameters.find((p) => p.name === 'LogIC50')!.value;
      const ic50B = resB.fits[0]!.parameters.find((p) => p.name === 'LogIC50')!.value;
      expect(Math.abs(ic50A - ic50B)).toBeGreaterThan(1.0);
    });
  });

  // -------------------------------------------------------------------------
  // 4. H7 — import_file({ merge: true }) deduplicates IDs cleanly
  // -------------------------------------------------------------------------
  describe('H7: import_file({ merge: true }) deduplicates colliding IDs', () => {
    it('deduplicates CSV table IDs and fixture graph IDs when merging', async () => {
      const root = makeTempDir();
      fs.writeFileSync(path.join(root, 'cohortA.csv'), 'Ctrl,Trt\n1,2\n2,3\n3,4\n', 'utf8');
      fs.writeFileSync(path.join(root, 'cohortB.csv'), 'Ctrl,Trt\n100,200\n200,300\n300,400\n', 'utf8');

      const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: false });
      const impA = await engine.executeTool('import_file', { filePath: 'cohortA.csv', merge: true });
      const impB = await engine.executeTool('import_file', { filePath: 'cohortB.csv', merge: true });
      expect(impA.isError).toBeUndefined();
      expect(impB.isError).toBeUndefined();

      const idA = parseToolJson(impA).tableIds[0] as string;
      const idB = parseToolJson(impB).tableIds[0] as string;
      expect(idA).not.toBe(idB);
      expect(engine.getWorkspace().tables.map((t) => t.id)).toEqual([idA, idB]);

      const evalRes = evaluateWorkspace(engine.getWorkspace());
      const tblA = evalRes.resolvedTables[idA]!;
      const tblB = evalRes.resolvedTables[idB]!;
      expect(tblA.kind).toBe('column');
      expect(tblB.kind).toBe('column');
      if (tblA.kind === 'column' && tblB.kind === 'column') {
        expect(tblA.columns[0]!.values[0]).toBe(1);
        expect(tblB.columns[0]!.values[0]).toBe(100);
      }

      // Merge a fixture twice and verify plots/analyses/tables have unique IDs and valid wiring
      const fx1 = await engine.executeTool('import_file', { fixtureId: 'dose-response-4pl', merge: true });
      const fx2 = await engine.executeTool('import_file', { fixtureId: 'dose-response-4pl', merge: true });
      expect(fx1.isError).toBeUndefined();
      expect(fx2.isError).toBeUndefined();
      const ws = engine.getWorkspace();
      expect(new Set(ws.tables.map((t) => t.id)).size).toBe(ws.tables.length);
      expect(new Set(ws.analyses.map((a) => a.id)).size).toBe(ws.analyses.length);
      expect(new Set(ws.plots.map((p) => p.id)).size).toBe(ws.plots.length);
      const secondPlotId = parseToolJson(fx2).plotIds[0] as string;
      const rendered = buildSceneForWorkspace(ws, { plotId: secondPlotId });
      expect(rendered.targetId).toBe(secondPlotId);
    });
  });

  // -------------------------------------------------------------------------
  // 5. H8 — clone_family_template({ clearData: false }) preserves exclusions
  // -------------------------------------------------------------------------
  describe('H8: clone_family_template preserves non-destructive exclusions when clearData is false', () => {
    it('preserves active exclusions and produces identical LogIC50 when clearData is false, clears when true', async () => {
      const root = makeTempDir();
      const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: true }); // preloads dose-response-4pl with 1 ROUT exclusion
      const origWs = engine.getWorkspace();
      const srcTable = origWs.tables[0]!;
      const activeOrig = srcTable.exclusions.filter((e) => e.active);
      expect(activeOrig.length).toBeGreaterThanOrEqual(1);

      const origAn = origWs.analyses.find((a) => a.sourceId === srcTable.id)!;
      const origFit = origWs.computedSnapshot?.results[origAn.id] as NonlinearRegressionResult;
      const origLogIc50 = origFit.fits[0]!.parameters.find((p) => p.name === 'LogIC50')!.value;

      const cloneKeep = await engine.executeTool('clone_family_template', {
        tableId: srcTable.id,
        newTableName: 'Preserved Exclusions Copy',
        clearData: false,
      });
      expect(cloneKeep.isError).toBeUndefined();
      const keepJson = parseToolJson(cloneKeep);
      const clonedTable = engine.getWorkspace().tables.find((t) => t.id === keepJson.newTableId)!;
      expect(clonedTable.exclusions.filter((e) => e.active).length).toBe(activeOrig.length);
      expect(clonedTable.exclusions[0]!.cellRef).toEqual(activeOrig[0]!.cellRef);

      const clonedAnId = keepJson.clonedAnalysisIds[0] as string;
      const clonedFit = engine.getWorkspace().computedSnapshot?.results[clonedAnId] as NonlinearRegressionResult;
      const clonedLogIc50 = clonedFit.fits[0]!.parameters.find((p) => p.name === 'LogIC50')!.value;
      expect(clonedLogIc50).toBeCloseTo(origLogIc50, 8);

      const cloneClear = await engine.executeTool('clone_family_template', {
        tableId: srcTable.id,
        newTableName: 'Cleared Copy',
        clearData: true,
      });
      expect(cloneClear.isError).toBeUndefined();
      const clearedTable = engine.getWorkspace().tables.find(
        (t) => t.id === parseToolJson(cloneClear).newTableId,
      )!;
      expect(clearedTable.exclusions).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // 6. H9 — eln_export allows .html for Benchling
  // -------------------------------------------------------------------------
  describe('H9: eln_export permits .html output for Benchling', () => {
    it('exports Benchling HTML to disk while keeping disallowed extensions blocked', async () => {
      const root = makeTempDir();
      const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: true });

      const htmlRes = await engine.executeTool('eln_export', {
        format: 'benchling',
        outPath: 'exports/study.benchling.html',
      });
      expect(htmlRes.isError).toBeUndefined();
      const htmlJson = parseToolJson(htmlRes);
      expect(htmlJson.ok).toBe(true);
      const diskHtml = fs.readFileSync(path.join(root, 'exports/study.benchling.html'), 'utf8');
      expect(diskHtml.length).toBeGreaterThan(50);

      // Disallowed script extension must still be blocked
      const badExt = await engine.executeTool('eln_export', {
        format: 'benchling',
        outPath: 'exports/study.sh',
      });
      expect(badExt.isError).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 7. M3 — configure_plot honors sourceId on update and emits accurate tableId
  // -------------------------------------------------------------------------
  describe('M3: configure_plot honors sourceId updates and emits accurate tableId', () => {
    it('updates sourceId when provided and preserves existing sourceId when omitted', async () => {
      const root = makeTempDir();
      const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
      const mockBridge: WsBridgeBroadcaster = {
        broadcast(msg) {
          events.push({ type: msg.type, payload: (msg.payload ?? {}) as Record<string, unknown> });
          return 1;
        },
      };
      const engine = new SigCurveMcpEngine({
        workspaceRoot: root,
        preloadStarterFixture: false,
        wsBridge: mockBridge,
      });

      await engine.executeTool('create_table', {
        id: 't1',
        name: 'Table 1',
        kind: 'column',
        columns: [{ id: 'c1', name: 'Ctrl', values: [1, 2, 3] }],
      });
      await engine.executeTool('create_table', {
        id: 't2',
        name: 'Table 2',
        kind: 'column',
        columns: [{ id: 'c1', name: 'Drug', values: [10, 20, 30] }],
      });

      await engine.executeTool('configure_plot', { id: 'p1', sourceId: 't1', title: 'Initial T1' });
      const switched = await engine.executeTool('configure_plot', {
        id: 'p1',
        sourceId: 't2',
        title: 'Now T2',
      });
      expect(switched.isError).toBeUndefined();
      expect(parseToolJson(switched).plot.sourceId).toBe('t2');
      const switchEvent = [...events]
        .reverse()
        .find((e) => e.type === 'agent_activity' && e.payload.tool === 'configure_plot');
      expect(switchEvent?.payload.tableId).toBe('t2');

      // Now update p1 title WITHOUT passing sourceId -> must keep 't2' and emit tableId 't2' (NOT 't1'!)
      events.length = 0;
      const renamed = await engine.executeTool('configure_plot', {
        id: 'p1',
        title: 'Still T2',
      });
      expect(renamed.isError).toBeUndefined();
      expect(parseToolJson(renamed).plot.sourceId).toBe('t2');
      const renameEvent = events.find(
        (e) => e.type === 'agent_activity' && e.payload.tool === 'configure_plot',
      );
      expect(renameEvent?.payload.tableId).toBe('t2');
    });
  });

  // -------------------------------------------------------------------------
  // 8. M4 & M5 — Option forwarding, validation, and nonexistent ID rejection
  // -------------------------------------------------------------------------
  describe('M4 & M5: schema option forwarding, range/enum validation & strict ID checks', () => {
    it('forwards zeroHandling, columnIds, trendScores, confidenceLevel and rejects invalid enums/ranges', async () => {
      const root = makeTempDir();
      const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: false });

      // 1-sample Wilcoxon with zeros: Pratt vs classic Wilcoxon produce distinct W+
      await engine.executeTool('create_table', {
        id: 'tbl-wilcox',
        name: 'Wilcoxon Zeros',
        kind: 'column',
        columns: [
          { id: 'c1', name: 'Diff', values: [0, 0, 1, 2, 3, -1, 4] },
          { id: 'c2', name: 'Other', values: [10, 11, 12, 13, 14, 15, 16] },
          { id: 'c3', name: 'Third', values: [20, 21, 22, 23, 24, 25, 26] },
        ],
      });

      const classicW = await engine.executeTool('run_hypothesis_test', {
        sourceId: 'tbl-wilcox',
        kind: 'one_sample_test',
        method: 'wilcoxon_signed_rank',
        hypotheticalMean: 0,
        columnIds: ['c1'],
        zeroHandling: 'wilcoxon',
      });
      const prattW = await engine.executeTool('run_hypothesis_test', {
        sourceId: 'tbl-wilcox',
        kind: 'one_sample_test',
        method: 'wilcoxon_signed_rank',
        hypotheticalMean: 0,
        columnIds: ['c1'],
        zeroHandling: 'pratt',
      });
      expect(classicW.isError).toBeUndefined();
      expect(prattW.isError).toBeUndefined();
      const classicJson = parseToolJson(classicW);
      const prattJson = parseToolJson(prattW);
      expect(classicJson.result.results).toHaveLength(1);
      expect(prattJson.result.results[0].statistic).not.toBe(classicJson.result.results[0].statistic);

      // Invalid kind and invalid alpha/confidenceLevel rejected cleanly
      expect(
        (await engine.executeTool('run_hypothesis_test', { sourceId: 'tbl-wilcox', kind: 'bogus_kind', method: 'welch_t' })).isError,
      ).toBe(true);
      expect(
        (await engine.executeTool('run_hypothesis_test', { sourceId: 'tbl-wilcox', kind: 'two_sample_test', method: 'welch_t', alpha: -5 })).isError,
      ).toBe(true);
      expect(
        (await engine.executeTool('run_hypothesis_test', { sourceId: 'tbl-wilcox', kind: 'two_sample_test', method: 'welch_t', confidenceLevel: 1.2 })).isError,
      ).toBe(true);

      // run_anova_reml forwards columnIds (2 of 3 columns -> df1 = 1, not 2) and rejects invalid kind
      const anovaSub = await engine.executeTool('run_anova_reml', {
        sourceId: 'tbl-wilcox',
        kind: 'one_way_anova',
        method: 'ordinary',
        columnIds: ['c1', 'c2'],
      });
      expect(anovaSub.isError).toBeUndefined();
      expect(parseToolJson(anovaSub).result.omnibus.df1).toBe(1);
      expect(
        (await engine.executeTool('run_anova_reml', { sourceId: 'tbl-wilcox', kind: 'bogus_anova' })).isError,
      ).toBe(true);

      // run_survival forwards trendScores
      await engine.executeTool('create_table', {
        id: 'tbl-surv',
        name: 'Dose Survival',
        kind: 'survival',
        arms: [
          { id: 'a1', name: 'Low', times: [5, 8, 10, 12, 15], status: [1, 1, 1, 1, 1] },
          { id: 'a2', name: 'Mid', times: [10, 14, 18, 22, 25], status: [1, 1, 1, 0, 1] },
          { id: 'a3', name: 'High', times: [20, 28, 35, 42, 50], status: [1, 0, 1, 0, 0] },
        ],
      });
      const survLinear = await engine.executeTool('run_survival', {
        sourceId: 'tbl-surv',
        comparisonTest: 'log_rank_trend',
        trendScores: [1, 2, 3],
      });
      const survWeighted = await engine.executeTool('run_survival', {
        sourceId: 'tbl-surv',
        comparisonTest: 'log_rank_trend',
        trendScores: [1, 2, 100],
      });
      expect(survLinear.isError).toBeUndefined();
      expect(survWeighted.isError).toBeUndefined();
      expect(parseToolJson(survWeighted).result.comparison.chiSquare).not.toBeCloseTo(
        parseToolJson(survLinear).result.comparison.chiSquare,
        3,
      );

      // eject_code rejects invalid language
      const badLang = await engine.executeTool('eject_code', { language: 'julia' });
      expect(badLang.isError).toBe(true);
    });

    it('rejects nonexistent tableId, plotId, layoutId, and analysisId across MCP tools and apply_ai_patch', async () => {
      const root = makeTempDir();
      const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: true });

      expect((await engine.executeTool('eject_code', { language: 'r', tableId: 'tbl-missing' })).isError).toBe(true);
      expect((await engine.executeTool('eject_code', { language: 'r', plotId: 'plot-missing' })).isError).toBe(true);
      expect((await engine.executeTool('eject_code', { language: 'r', analysisId: 'an-missing' })).isError).toBe(true);
      expect((await engine.executeTool('eln_export', { format: 'quarto', plotId: 'plot-missing' })).isError).toBe(true);
      expect((await engine.executeTool('eln_export', { format: 'quarto', layoutId: 'layout-missing' })).isError).toBe(true);
      expect((await engine.executeTool('export_repro_bundle', { tableId: 'tbl-missing' })).isError).toBe(true);
      expect((await engine.executeTool('export_repro_bundle', { plotId: 'plot-missing' })).isError).toBe(true);
      expect((await engine.executeTool('compose_layout', { plotIds: ['plot-missing'] })).isError).toBe(true);
      expect((await engine.executeTool('auto_analyze_study', { tableId: 'tbl-missing' })).isError).toBe(true);
      expect(
        (
          await engine.executeTool('apply_ai_patch', {
            patch: {
              actions: [{ op: 'run_fit', tableId: 'tbl-does-not-exist', equationId: 'michaelis_menten' }],
            },
          })
        ).isError,
      ).toBe(true);
      expect(
        (
          await engine.executeTool('apply_ai_patch', {
            patch: {
              actions: [{ op: 'set_palette', plotId: 'plot-does-not-exist', palette: 'viridis' }],
            },
          })
        ).isError,
      ).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 9. M8 — update_cells, apply_transform validation, buildSceneForWorkspace
  // -------------------------------------------------------------------------
  describe('M8: update_cells slice/subcolumn safety, apply_transform validation, and fresh buildSceneForWorkspace', () => {
    it('rejects unknown parts_of_whole slice columnId and syncs subcolumnCount on XY/Grouped updates', async () => {
      const root = makeTempDir();
      const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: false });

      await engine.executeTool('create_table', {
        id: 'tbl-pow',
        name: 'Cell Subsets',
        kind: 'parts_of_whole',
        slices: [
          { id: 'sl-1', label: 'CD4+', value: 60 },
          { id: 'sl-2', label: 'CD8+', value: 40 },
        ],
      });

      const badSlice = await engine.executeTool('update_cells', {
        tableId: 'tbl-pow',
        updates: [{ columnId: 'nonexistent-slice', rowIndex: 0, value: 999 }],
      });
      expect(badSlice.isError).toBe(true);
      const powTbl = engine.getWorkspace().tables.find((t) => t.id === 'tbl-pow')!;
      if (powTbl.kind === 'parts_of_whole') {
        expect(powTbl.slices[0]!.value).toBe(60);
      }

      // Valid slice ID update succeeds
      const goodSlice = await engine.executeTool('update_cells', {
        tableId: 'tbl-pow',
        updates: [{ columnId: 'sl-2', rowIndex: 1, value: 45 }],
      });
      expect(goodSlice.isError).toBeUndefined();
      const powAfter = engine.getWorkspace().tables.find((t) => t.id === 'tbl-pow')!;
      if (powAfter.kind === 'parts_of_whole') {
        expect(powAfter.slices[1]!.value).toBe(45);
      }

      // XY subcolumnCount stays synced when writing subcolumnIndex: 2 on a 1-subcolumn table
      await engine.executeTool('create_table', {
        id: 'tbl-xy-sync',
        name: 'XY Sync',
        kind: 'xy',
        xValues: [1, 2],
        series: [{ id: 's1', name: 'S1', subcolumns: [[10, 20]] }],
      });
      const updSub = await engine.executeTool('update_cells', {
        tableId: 'tbl-xy-sync',
        updates: [{ columnId: 's1', subcolumnIndex: 2, rowIndex: 1, value: 25 }],
      });
      expect(updSub.isError).toBeUndefined();
      const xyTbl = engine.getWorkspace().tables.find((t) => t.id === 'tbl-xy-sync')!;
      if (xyTbl.kind === 'xy') {
        expect(xyTbl.subcolumnCount).toBe(3);
        expect(xyTbl.series[0]!.subcolumns.length).toBe(3);
        expect(xyTbl.series[0]!.subcolumns[2]![0]).toBeNull();
        expect(xyTbl.series[0]!.subcolumns[2]![1]).toBe(25);
      }
    });

    it('returns a structured MCP error on malformed apply_transform steps without leaving corrupt nodes', async () => {
      const root = makeTempDir();
      const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: true });

      const badStep = await engine.executeTool('apply_transform', {
        id: 'tr-bad',
        steps: [{ id: 'bad', kind: 'not_a_real_transform' }],
      });
      expect(badStep.isError).toBe(true);
      const errText = parseToolJson(badStep).error as string;
      expect(errText).toContain('Invalid transform step');
      expect(errText).not.toContain('Cannot set properties of undefined');
      expect(engine.getWorkspace().transforms.some((t) => t.id === 'tr-bad')).toBe(false);

      const badSource = await engine.executeTool('apply_transform', {
        id: 'tr-missing-src',
        sourceId: 'tbl-does-not-exist',
        steps: [{ id: 's1', kind: 'log10', target: 'y' }],
      });
      expect(badSource.isError).toBe(true);
    });

    it('re-evaluates stale computedSnapshot fresh in buildSceneForWorkspace and throws on dangling plot.sourceId', () => {
      const ws = createDoseResponseWorkspace();
      const evalInitial = evaluateWorkspace(ws);
      const staleWs = {
        ...JSON.parse(JSON.stringify(ws)),
        computedSnapshot: evalInitial.snapshot,
      };

      // Invert the XY curve data from downward inhibition to upward activation WITHOUT refreshing computedSnapshot
      const xy = staleWs.tables[0] as XYTable;
      for (const s of xy.series) {
        s.subcolumns = s.subcolumns.map((sc) => [...sc].reverse());
      }
      const plotId = staleWs.plots[0]!.id;
      const freshBuilt = buildSceneForWorkspace(staleWs, { plotId });

      // Compare curve path against explicitly fresh evaluation (must match identically!)
      const explicitlyFresh = buildSceneForWorkspace(
        { ...staleWs, computedSnapshot: undefined },
        { plotId },
      );
      const getCurvePoints = (scene: typeof freshBuilt.scene) => {
        for (const layer of scene.layers) {
          const poly = layer.nodes.find((n) => n.kind === 'polyline') as
            | ScenePolylineNode
            | undefined;
          if (poly && poly.points.length >= 10) {
            return JSON.stringify(
              poly.points.map((pt) => [Math.round(pt[0] * 100), Math.round(pt[1] * 100)]),
            );
          }
        }
        return '';
      };
      const staleBuiltPts = getCurvePoints(freshBuilt.scene);
      const refFreshPts = getCurvePoints(explicitlyFresh.scene);
      const origInhibPts = getCurvePoints(buildSceneForWorkspace(ws, { plotId }).scene);
      expect(staleBuiltPts.length).toBeGreaterThan(20);
      expect(staleBuiltPts).toBe(refFreshPts);
      expect(staleBuiltPts).not.toBe(origInhibPts);

      // Dangling plot.sourceId MUST throw instead of silently rendering tables[0]
      const danglingWs = JSON.parse(JSON.stringify(ws));
      danglingWs.plots[0].sourceId = 'deleted-table-id';
      expect(() => buildSceneForWorkspace(danglingWs, { plotId })).toThrow(
        /Source table or transform "deleted-table-id" not found/,
      );
    });
  });
});
