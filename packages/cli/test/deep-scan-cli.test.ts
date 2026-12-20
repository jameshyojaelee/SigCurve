import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateWorkspace,
  type ColumnTable,
  type ContingencyTable,
  type GroupedTable,
  type NestedTable,
  type SigCurveWorkspace,
  type XYTable,
} from '@sigcurve/stat-core';
import {
  createDoseResponseWorkspace,
  deserializeWorkspace,
  getFixtureWorkspace,
  serializeWorkspace,
} from '@sigcurve/stat-data';
import {
  CliError,
  EXIT_OK,
  EXIT_USAGE,
  parseCliArgs,
  runCli,
  type CliIo,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'sigcurve-deep-scan-cli-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function execCli(
  argv: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const io: CliIo = {
    stdout: (t) => {
      stdout += t;
    },
    stderr: (t) => {
      stderr += t;
    },
  };
  const code = await runCli(argv, io);
  return { code, stdout, stderr };
}

async function expectCliError(argv: string[], expectedCode = EXIT_USAGE, pattern?: RegExp): Promise<CliError> {
  try {
    await execCli(argv);
    throw new Error(`Expected CliError for argv: ${argv.join(' ')}`);
  } catch (err) {
    expect(err).toBeInstanceOf(CliError);
    const cliErr = err as CliError;
    expect(cliErr.exitCode).toBe(expectedCode);
    if (pattern) {
      expect(cliErr.message).toMatch(pattern);
    }
    return cliErr;
  }
}

function createMultiTableWorkspace(): SigCurveWorkspace {
  const ws = createDoseResponseWorkspace();
  const baseXy = ws.tables[0]!;
  baseXy.id = 'tbl-1';
  if (ws.analyses[0]) {
    ws.analyses[0].id = 'an-1';
    ws.analyses[0].sourceId = 'tbl-1';
  }
  if (ws.plots[0]) {
    ws.plots[0].id = 'plot-1';
    ws.plots[0].sourceId = 'tbl-1';
    ws.plots[0].analysisIds = ['an-1'];
  }

  const colTable: ColumnTable = {
    id: 'tbl-2',
    name: 'Biomarker Cohort',
    kind: 'column',
    matchedRows: true,
    columns: [
      { id: 'c-ctrl', name: 'Control', values: [10.1, 10.5, 9.8, 10.3, 10.0, 9.9] },
      { id: 'c-trt', name: 'Treated', values: [18.2, 19.0, 17.8, 18.6, 18.4, 18.1] },
      { id: 'c-high', name: 'HighDose', values: [26.5, 27.1, 25.9, 26.8, 26.2, 26.4] },
    ],
    exclusions: [],
  };

  const colTableNoAnalysis: ColumnTable = {
    id: 'tbl-3-no-an',
    name: 'Unanalyzed Cohort',
    kind: 'column',
    columns: [
      { id: 'u1', name: 'Arm A', values: [5, 6, 7, 8] },
      { id: 'u2', name: 'Arm B', values: [9, 10, 11, 12] },
    ],
    exclusions: [],
  };

  const secondXy: XYTable = {
    id: 'tbl-xy-2',
    name: 'Second Curve',
    kind: 'xy',
    xTitle: 'Log[Conc]',
    xFormat: 'numbers',
    xValues: [-9, -8, -7, -6, -5, -4, -3, -2],
    subcolumnFormat: 'replicates',
    subcolumnCount: 1,
    series: [
      {
        id: 'ser-2',
        name: 'Steep Inhibitor',
        // True 4PL with HillSlope = -2.5 so 4PL strongly outperforms 3PL
        subcolumns: [[99.8, 99.1, 93.0, 50.0, 7.0, 0.9, 0.2, 0.1]],
      },
    ],
    exclusions: [],
  };

  ws.tables.push(colTable, colTableNoAnalysis, secondXy);
  ws.analyses.push({
    id: 'an-2',
    name: 'Welch Cohort Test',
    sourceId: 'tbl-2',
    enabled: true,
    spec: {
      kind: 'two_sample_test',
      method: 'welch_t',
      groupAId: 'c-ctrl',
      groupBId: 'c-trt',
      alpha: 0.05,
    },
  });
  ws.plots.push(
    createDefaultPlotSpec({
      id: 'plot-2',
      name: 'Biomarker Plot',
      sourceId: 'tbl-2',
      kind: 'column',
      analysisIds: ['an-2'],
    }),
  );

  const layout = createDefaultLayoutSpec({
    id: 'layout-1',
    name: 'Multi-Panel Figure',
  });
  layout.panels.push(
    { id: 'panel-a', label: 'a', plotId: 'plot-1', xMm: 4, yMm: 4, widthMm: 85, heightMm: 65 },
    { id: 'panel-b', label: 'b', plotId: 'plot-2', xMm: 93, yMm: 4, widthMm: 85, heightMm: 65 },
  );
  ws.layouts.push(layout);

  const evalRes = evaluateWorkspace(ws);
  ws.computedSnapshot = evalRes.snapshot;
  return ws;
}

describe('Deep-Scan Probe 4 CLI Hardening (C2, H10, H11, H12, H13, M5, M7, M9)', () => {
  // -------------------------------------------------------------------------
  // 1. C2: sigcurve compare — exclusions, --table, pre-summarized XY tables
  // -------------------------------------------------------------------------
  describe('C2: sigcurve compare honors exclusions, --table, and pre-summarized XY formats', () => {
    it('honors non-destructive ROUT exclusions on dose-response-4pl (reversing buggy verdict)', async () => {
      const res = await execCli([
        'compare',
        '--fixture',
        'dose-response-4pl',
        '--null',
        'log_inhibitor_3pl',
        '--alt',
        'log_inhibitor_4pl',
        '--json',
      ]);
      expect(res.code).toBe(EXIT_OK);
      const out = JSON.parse(res.stdout);
      // With the ROUT outlier excluded, 35 points remain -> dfDen = 35 - 4 = 31 (not 32)
      expect(out.comparison.fTest.dfDen).toBe(31);
      expect(out.comparison.fTest.fStat).toBeGreaterThan(20);
      expect(out.comparison.fTest.pValue).toBeLessThan(1e-4);
      expect(out.comparison.preferredModel).toBe('alternative');
    });

    it('honors __x__ row exclusions when extracting XY data for compare', async () => {
      const dir = makeTempDir();
      const ws = createEmptyWorkspace({ id: 'ws-x-excl', name: 'X Exclusion Test' });
      const xy: XYTable = {
        id: 'tbl-xy',
        name: 'Dose Response',
        kind: 'xy',
        xTitle: 'Log[Drug]',
        xFormat: 'numbers',
        // Row 0 has an extreme contaminating Y=5000 excluded via __x__;
        // Rows 1..7 follow a steep HillSlope = -2.5 4PL curve
        xValues: [-10, -9, -8, -7, -6, -5, -4, -3],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [
          {
            id: 's1',
            name: 'Compound',
            subcolumns: [[5000, 99.9, 99.6, 97.0, 50.0, 3.0, 0.4, 0.1]],
          },
        ],
        exclusions: [
          {
            id: 'excl-x-0',
            cellRef: { columnId: '__x__', subcolumnIndex: 0, rowIndex: 0 },
            active: true,
            source: 'manual',
            reason: 'Contaminated stock',
            timestamp: new Date().toISOString(),
          },
        ],
      };
      ws.tables.push(xy);
      const wsPath = path.join(dir, 'x-excl.sigcurve.json');
      fs.writeFileSync(wsPath, serializeWorkspace(ws));

      const res = await execCli([
        'compare',
        wsPath,
        '--null',
        'log_inhibitor_3pl',
        '--alt',
        'log_inhibitor_4pl',
        '--json',
      ]);
      expect(res.code).toBe(EXIT_OK);
      const out = JSON.parse(res.stdout);
      // 7 remaining points -> 4PL dfDen = 7 - 4 = 3 (not 4)
      expect(out.comparison.fTest.dfDen).toBe(3);
      expect(out.comparison.preferredModel).toBe('alternative');
    });

    it('resolves TransformNode sources via --table in sigcurve compare', async () => {
      const dir = makeTempDir();
      const ws = createEmptyWorkspace({ id: 'ws-tr-cmp', name: 'Transform Compare' });
      const xy: XYTable = {
        id: 'tbl-raw',
        name: 'Raw Conc',
        kind: 'xy',
        xTitle: 'Conc (M)',
        xFormat: 'numbers',
        xValues: [1e-9, 1e-8, 1e-7, 1e-6, 1e-5, 1e-4, 1e-3],
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: [
          {
            id: 's1',
            name: 'Inhibitor',
            subcolumns: [[99.9, 99.6, 97.0, 50.0, 3.0, 0.4, 0.1]],
          },
        ],
        exclusions: [],
      };
      ws.tables.push(xy);
      ws.transforms.push({
        id: 'tr-logx',
        name: 'Log10 X',
        sourceId: 'tbl-raw',
        enabled: true,
        steps: [{ id: 'st-1', kind: 'log10', target: 'x' }],
      });
      const wsPath = path.join(dir, 'tr-cmp.sigcurve.json');
      fs.writeFileSync(wsPath, serializeWorkspace(ws));

      const res = await execCli([
        'compare',
        wsPath,
        '--table',
        'tr-logx',
        '--null',
        'log_inhibitor_3pl',
        '--alt',
        'log_inhibitor_4pl',
        '--json',
      ]);
      expect(res.code).toBe(EXIT_OK);
      const out = JSON.parse(res.stdout);
      expect(out.tableId).toBe('tr-logx');
      expect(out.comparison.fTest.dfDen).toBe(3);
      expect(out.comparison.preferredModel).toBe('alternative');
    });

    it('honors --table <id|name> and rejects nonexistent table IDs cleanly', async () => {
      const dir = makeTempDir();
      const ws = createMultiTableWorkspace();
      const wsPath = path.join(dir, 'multi.sigcurve.json');
      fs.writeFileSync(wsPath, serializeWorkspace(ws));

      const byId = await execCli([
        'compare',
        wsPath,
        '--table',
        'tbl-xy-2',
        '--null',
        'log_inhibitor_3pl',
        '--alt',
        'log_inhibitor_4pl',
        '--json',
      ]);
      expect(byId.code).toBe(EXIT_OK);
      const byIdJson = JSON.parse(byId.stdout);
      expect(byIdJson.tableId).toBe('tbl-xy-2');
      // 8 points -> 4PL dfDen = 8 - 4 = 4 (distinct from tbl-1's dfDen = 31)
      expect(byIdJson.comparison.fTest.dfDen).toBe(4);
      expect(byIdJson.comparison.preferredModel).toBe('alternative');

      const byName = await execCli([
        'compare',
        wsPath,
        '--table',
        'Second Curve',
        '--null',
        'log_inhibitor_3pl',
        '--alt',
        'log_inhibitor_4pl',
        '--json',
      ]);
      expect(byName.code).toBe(EXIT_OK);
      const byNameJson = JSON.parse(byName.stdout);
      expect(byNameJson.tableId).toBe('tbl-xy-2');
      expect(byNameJson.comparison.fTest.dfDen).toBe(4);

      await expectCliError(
        ['compare', wsPath, '--table', 'tbl-does-not-exist', '--json'],
        EXIT_USAGE,
        /not found/i,
      );
    });

    it('handles pre-summarized XY tables (mean_sd_n, mean_sem_n, 3- and 4-subcol mean_ci_n) using means without feeding SD/N as raw Y points', async () => {
      const dir = makeTempDir();
      const xs = [-9, -8, -7, -6, -5, -4];
      const means = [99.2, 95.0, 72.0, 28.0, 5.0, 0.8];

      const summaryCases: Array<{
        label: string;
        subcolumnFormat: XYTable['subcolumnFormat'];
        subcolumns: (number | null)[][];
        expectedDfDen: number;
      }> = [
        {
          label: 'mean_sd_n',
          subcolumnFormat: 'mean_sd_n',
          subcolumns: [means, [1.2, 1.5, 2.0, 2.0, 1.5, 1.2], [4, 4, 4, 4, 4, 4]],
          expectedDfDen: 2,
        },
        {
          label: 'mean_sem_n',
          subcolumnFormat: 'mean_sem_n',
          subcolumns: [means, [0.6, 0.75, 1.0, 1.0, 0.75, 0.6], [4, 4, 4, 4, 4, 4]],
          expectedDfDen: 2,
        },
        {
          label: 'mean_ci_n_3col',
          subcolumnFormat: 'mean_ci_n',
          subcolumns: [means, [1.8, 2.1, 2.5, 2.5, 2.1, 1.8], [4, 4, 4, 4, 4, 4]],
          expectedDfDen: 2,
        },
        {
          label: 'mean_ci_n_4col',
          subcolumnFormat: 'mean_ci_n',
          subcolumns: [
            means,
            means.map((m) => m - 2.0),
            means.map((m) => m + 2.0),
            [4, 4, 4, 4, 4, 4],
          ],
          expectedDfDen: 2,
        },
      ];

      for (const tc of summaryCases) {
        const ws = createEmptyWorkspace({ id: `ws-${tc.label}`, name: tc.label });
        const xy: XYTable = {
          id: `tbl-${tc.label}`,
          name: tc.label,
          kind: 'xy',
          xTitle: 'Log[Conc]',
          xFormat: 'numbers',
          xValues: xs,
          subcolumnFormat: tc.subcolumnFormat,
          subcolumnCount: tc.subcolumns.length,
          series: [{ id: 's1', name: 'Summary Series', subcolumns: tc.subcolumns }],
          exclusions: [],
        };
        ws.tables.push(xy);
        const wsPath = path.join(dir, `${tc.label}.sigcurve.json`);
        fs.writeFileSync(wsPath, serializeWorkspace(ws));

        const res = await execCli([
          'compare',
          wsPath,
          '--null',
          'log_inhibitor_3pl',
          '--alt',
          'log_inhibitor_4pl',
          '--weighting',
          '1/SD2',
          '--json',
        ]);
        expect(res.code, `compare failed for ${tc.label}`).toBe(EXIT_OK);
        const out = JSON.parse(res.stdout);
        // 6 summary rows -> 4PL dfDen = 6 - 4 = 2 (NEVER 18 - 4 = 14 or 24 - 4 = 20!)
        expect(out.comparison.fTest.dfDen, `wrong dfDen for ${tc.label}`).toBe(tc.expectedDfDen);
        expect(out.comparison.fTest.dfNum).toBe(1);
      }
    });
  });

  // -------------------------------------------------------------------------
  // 2. H10: sigcurve analyze honors --table and --analysis when --test omitted
  // -------------------------------------------------------------------------
  describe('H10: sigcurve analyze honors --table and --analysis when --test is omitted', () => {
    it('selects the matching analysis for --table and --analysis instead of always returning analyses[0]', async () => {
      const dir = makeTempDir();
      const ws = createMultiTableWorkspace();
      const wsPath = path.join(dir, 'multi.sigcurve.json');
      fs.writeFileSync(wsPath, serializeWorkspace(ws));

      // --table tbl-2 without --test must run an-2 (two_sample_test), NOT an-1 (4PL)!
      const byTable = await execCli(['analyze', wsPath, '--table', 'tbl-2', '--json']);
      expect(byTable.code).toBe(EXIT_OK);
      const byTableJson = JSON.parse(byTable.stdout);
      expect(byTableJson.tableId).toBe('tbl-2');
      expect(byTableJson.analysisId).toBe('an-2');
      expect(byTableJson.kind).toBe('two_sample_test');

      // --table tbl-2 --analysis an-2
      const byBoth = await execCli([
        'analyze',
        wsPath,
        '--table',
        'tbl-2',
        '--analysis',
        'an-2',
        '--json',
      ]);
      expect(byBoth.code).toBe(EXIT_OK);
      const byBothJson = JSON.parse(byBoth.stdout);
      expect(byBothJson.tableId).toBe('tbl-2');
      expect(byBothJson.analysisId).toBe('an-2');
      expect(byBothJson.kind).toBe('two_sample_test');

      // --analysis an-2 alone resolves tableId = 'tbl-2'
      const byAnalysisOnly = await execCli(['analyze', wsPath, '--analysis', 'an-2', '--json']);
      expect(byAnalysisOnly.code).toBe(EXIT_OK);
      const byAnalysisJson = JSON.parse(byAnalysisOnly.stdout);
      expect(byAnalysisJson.tableId).toBe('tbl-2');
      expect(byAnalysisJson.analysisId).toBe('an-2');
      expect(byAnalysisJson.kind).toBe('two_sample_test');

      // --table tbl-3-no-an (no existing analysis) must NOT leak an-1 from tbl-1
      const noAnRes = await execCli(['analyze', wsPath, '--table', 'tbl-3-no-an', '--json']);
      expect(noAnRes.code).toBe(EXIT_OK);
      const noAnJson = JSON.parse(noAnRes.stdout);
      expect(noAnJson.tableId).toBe('tbl-3-no-an');
      expect(noAnJson.kind).toBe('descriptive');
      expect(noAnJson.analysisId).not.toBe('an-1');

      // Nonexistent --analysis and mismatched --table/--analysis must fail cleanly
      await expectCliError(
        ['analyze', wsPath, '--analysis', 'an-nonexistent', '--json'],
        EXIT_USAGE,
        /not found/i,
      );
      await expectCliError(
        ['analyze', wsPath, '--table', 'tbl-2', '--analysis', 'an-1', '--json'],
        EXIT_USAGE,
        /targets/i,
      );
    });
  });

  // -------------------------------------------------------------------------
  // 3. H11: sigcurve analyze --test strict validation & --test reml on column
  // -------------------------------------------------------------------------
  describe('H11: sigcurve analyze validates --test strictly and supports --test reml on column tables', () => {
    it('supports gehan_breslow_wilcoxon and log_rank_trend and rejects unknown --test on survival/nested/grouped tables', async () => {
      const dir = makeTempDir();

      // Survival: gehan_breslow_wilcoxon & log_rank_trend work, bogus fails
      const gbw = await execCli([
        'analyze',
        '--fixture',
        'kaplan-meier-survival',
        '--test',
        'gehan_breslow_wilcoxon',
        '--json',
      ]);
      expect(gbw.code).toBe(EXIT_OK);
      expect(JSON.parse(gbw.stdout).result.comparison.test).toBe('gehan_breslow_wilcoxon');

      const lrt = await execCli([
        'analyze',
        '--fixture',
        'kaplan-meier-survival',
        '--test',
        'log_rank_trend',
        '--json',
      ]);
      expect(lrt.code).toBe(EXIT_OK);
      expect(JSON.parse(lrt.stdout).result.comparison.test).toBe('log_rank_trend');

      await expectCliError(
        ['analyze', '--fixture', 'kaplan-meier-survival', '--test', 'totally_invalid_test', '--json'],
        EXIT_USAGE,
        /Unsupported --test/i,
      );

      // Nested table: unknown --test must fail instead of silently running nested_one_way_anova
      const nestedWs = createEmptyWorkspace({ id: 'ws-nested', name: 'Nested' });
      const nestedTbl: NestedTable = {
        id: 'tbl-nested',
        name: 'SuperPlot',
        kind: 'nested',
        groups: [
          {
            id: 'g1',
            name: 'Ctrl',
            replicates: [
              { id: 'r1', name: 'M1', values: [10, 11, 12] },
              { id: 'r2', name: 'M2', values: [9, 10, 11] },
            ],
          },
          {
            id: 'g2',
            name: 'Drug',
            replicates: [
              { id: 'r3', name: 'M3', values: [20, 21, 22] },
              { id: 'r4', name: 'M4', values: [19, 20, 21] },
            ],
          },
        ],
        exclusions: [],
      };
      nestedWs.tables.push(nestedTbl);
      const nestedPath = path.join(dir, 'nested.sigcurve.json');
      fs.writeFileSync(nestedPath, serializeWorkspace(nestedWs));
      await expectCliError(
        ['analyze', nestedPath, '--test', 'totally_invalid_test', '--json'],
        EXIT_USAGE,
        /Unsupported --test/i,
      );

      // Grouped table: unknown --test must fail instead of silently running two_way_anova
      const groupedWs = createEmptyWorkspace({ id: 'ws-grouped', name: 'Grouped' });
      const groupedTbl: GroupedTable = {
        id: 'tbl-grouped',
        name: '2Way',
        kind: 'grouped',
        rowFactorName: 'Time',
        columnFactorName: 'Treatment',
        rowLabels: ['0h', '24h'],
        subcolumnFormat: 'replicates',
        subcolumnCount: 3,
        groups: [
          { id: 'g-veh', name: 'Veh', subcolumns: [[10, 11], [10.5, 11.2], [9.8, 10.9]] },
          { id: 'g-drg', name: 'Drug', subcolumns: [[10.1, 20.1], [9.9, 19.8], [10.2, 20.4]] },
        ],
        exclusions: [],
      };
      groupedWs.tables.push(groupedTbl);
      const groupedPath = path.join(dir, 'grouped.sigcurve.json');
      fs.writeFileSync(groupedPath, serializeWorkspace(groupedWs));
      await expectCliError(
        ['analyze', groupedPath, '--test', 'totally_invalid_test', '--json'],
        EXIT_USAGE,
        /Unsupported --test/i,
      );
    });

    it('runs --test reml cleanly on column tables (design: one_way_rm) and supports rm_one_way, brown_forsythe, chi_square_trend', async () => {
      const dir = makeTempDir();
      const ws = createMultiTableWorkspace();
      const wsPath = path.join(dir, 'multi.sigcurve.json');
      fs.writeFileSync(wsPath, serializeWorkspace(ws));

      const remlCol = await execCli([
        'analyze',
        wsPath,
        '--table',
        'tbl-2',
        '--test',
        'reml',
        '--json',
      ]);
      expect(remlCol.code).toBe(EXIT_OK);
      const remlJson = JSON.parse(remlCol.stdout);
      expect(remlJson.kind).toBe('reml_mixed');
      expect(remlJson.result.design).toBe('one_way_rm');

      const rmOneWay = await execCli([
        'analyze',
        wsPath,
        '--table',
        'tbl-2',
        '--test',
        'rm_one_way',
        '--json',
      ]);
      expect(rmOneWay.code).toBe(EXIT_OK);
      expect(JSON.parse(rmOneWay.stdout).result.method).toBe('rm_one_way');

      const bf = await execCli([
        'analyze',
        wsPath,
        '--table',
        'tbl-2',
        '--test',
        'brown_forsythe',
        '--json',
      ]);
      expect(bf.code).toBe(EXIT_OK);
      expect(JSON.parse(bf.stdout).result.method).toBe('brown_forsythe');

      // chi_square_trend on 2x3 contingency table
      const contWs = createEmptyWorkspace({ id: 'ws-cont', name: 'Trend' });
      const contTbl: ContingencyTable = {
        id: 'tbl-cont',
        name: 'Dose Trend',
        kind: 'contingency',
        rowLabels: ['Low', 'Mid', 'High'],
        columns: [
          { id: 'c1', name: 'Responder', counts: [5, 18, 35] },
          { id: 'c2', name: 'NonResponder', counts: [45, 32, 15] },
        ],
        exclusions: [],
      };
      contWs.tables.push(contTbl);
      const contPath = path.join(dir, 'cont.sigcurve.json');
      fs.writeFileSync(contPath, serializeWorkspace(contWs));

      const trendRes = await execCli([
        'analyze',
        contPath,
        '--test',
        'chi_square_trend',
        '--json',
      ]);
      expect(trendRes.code).toBe(EXIT_OK);
      expect(JSON.parse(trendRes.stdout).result.method).toBe('chi_square_trend');
    });
  });

  // -------------------------------------------------------------------------
  // 4. H12: sigcurve batch disambiguation, column-ID remapping & pruning
  // -------------------------------------------------------------------------
  describe('H12: sigcurve batch disambiguates colliding basenames, remaps column-ID-bound analyses, and prunes dangling multi-table refs', () => {
    it('disambiguates colliding basenames (plate1/data.csv vs plate2/data.csv) and remaps column-ID-bound analyses', async () => {
      const dir = makeTempDir();
      const plate1Dir = path.join(dir, 'plate1');
      const plate2Dir = path.join(dir, 'plate2');
      fs.mkdirSync(plate1Dir, { recursive: true });
      fs.mkdirSync(plate2Dir, { recursive: true });

      const csv1 = path.join(plate1Dir, 'data.csv');
      const csv2 = path.join(plate2Dir, 'data.csv');
      fs.writeFileSync(
        csv1,
        ['Vehicle,Drug', '10,20', '11,22', '9,21', '10.5,20.5'].join('\n'),
      );
      fs.writeFileSync(
        csv2,
        ['Vehicle,Drug', '100,101', '99,100', '101,102', '100.5,101.5'].join('\n'),
      );

      // Column template with explicit column IDs 'ctrl' and 'trt'
      const tpl = createEmptyWorkspace({ id: 'ws-tpl', name: 'Column Template' });
      const tplTable: ColumnTable = {
        id: 'tbl-template',
        name: 'Template',
        kind: 'column',
        columns: [
          { id: 'ctrl', name: 'Control', values: [1, 2, 3, 4] },
          { id: 'trt', name: 'Treated', values: [5, 6, 7, 8] },
        ],
        exclusions: [],
      };
      tpl.tables.push(tplTable);
      tpl.analyses.push({
        id: 'an-ttest',
        name: 'Primary Welch t-test',
        sourceId: 'tbl-template',
        enabled: true,
        spec: {
          kind: 'two_sample_test',
          method: 'welch_t',
          groupAId: 'ctrl',
          groupBId: 'trt',
          alpha: 0.05,
        },
      });
      tpl.plots.push(
        createDefaultPlotSpec({
          id: 'plot-main',
          name: 'Main Plot',
          sourceId: 'tbl-template',
          kind: 'column',
          analysisIds: ['an-ttest'],
        }),
      );
      const tplPath = path.join(dir, 'template.sigcurve.json');
      fs.writeFileSync(tplPath, serializeWorkspace(tpl));

      const outDir = path.join(dir, 'batch-out');
      const batchRes = await execCli([
        'batch',
        tplPath,
        csv1,
        csv2,
        '--out',
        outDir,
        '--format',
        'svg',
        '--json',
      ]);
      expect(batchRes.code).toBe(EXIT_OK);
      const batchJson = JSON.parse(batchRes.stdout);
      expect(batchJson.processed).toBe(2);

      // Output paths MUST be distinct (no silent overwrite!)
      const [item1, item2] = batchJson.items;
      expect(item1.workspaceOut).not.toBe(item2.workspaceOut);
      expect(item1.figureOut).not.toBe(item2.figureOut);
      expect(fs.existsSync(item1.workspaceOut)).toBe(true);
      expect(fs.existsSync(item2.workspaceOut)).toBe(true);
      expect(fs.existsSync(item1.figureOut)).toBe(true);
      expect(fs.existsSync(item2.figureOut)).toBe(true);

      // Column-ID-bound analysis MUST run (analysesRun === 1, NOT 0!)
      expect(item1.analysesRun).toBe(1);
      expect(item2.analysesRun).toBe(1);

      // Verify distinct statistical results persisted in each output workspace
      const wsOut1 = deserializeWorkspace(fs.readFileSync(item1.workspaceOut, 'utf8'));
      const wsOut2 = deserializeWorkspace(fs.readFileSync(item2.workspaceOut, 'utf8'));
      const r1 = wsOut1.computedSnapshot?.results['an-ttest'];
      const r2 = wsOut2.computedSnapshot?.results['an-ttest'];
      expect(r1?.kind).toBe('two_sample_test');
      expect(r2?.kind).toBe('two_sample_test');
      if (r1?.kind === 'two_sample_test' && r2?.kind === 'two_sample_test') {
        expect(Math.abs(r1.difference)).toBeCloseTo(10.75, 2);
        expect(Math.abs(r2.difference)).toBeCloseTo(1.0, 2);
      }
    });

    it('prunes dangling secondary-table analyses, plots, and layout panels when batching a multi-table template onto a single-table input', async () => {
      const dir = makeTempDir();
      const multiTpl = createMultiTableWorkspace();
      const tplPath = path.join(dir, 'multi-tpl.sigcurve.json');
      fs.writeFileSync(tplPath, serializeWorkspace(multiTpl));

      const singleXy = createDoseResponseWorkspace();
      const inPath = path.join(dir, 'single-plate.sigcurve.json');
      fs.writeFileSync(inPath, serializeWorkspace(singleXy));

      const outDir = path.join(dir, 'out');
      const res = await execCli(['batch', tplPath, inPath, '--out', outDir, '--json']);
      expect(res.code).toBe(EXIT_OK);
      const batchJson = JSON.parse(res.stdout);
      expect(batchJson.items[0].analysesRun).toBe(1);

      const outWs = deserializeWorkspace(fs.readFileSync(batchJson.items[0].workspaceOut, 'utf8'));
      const validTableIds = new Set(outWs.tables.map((t) => t.id));
      const validTransformIds = new Set(outWs.transforms.map((tr) => tr.id));
      const validAnalysisIds = new Set(outWs.analyses.map((a) => a.id));
      const validPlotIds = new Set(outWs.plots.map((p) => p.id));

      // Zero dangling refs anywhere in the output workspace
      expect(outWs.analyses.every((a) => validTableIds.has(a.sourceId) || validTransformIds.has(a.sourceId))).toBe(true);
      expect(outWs.plots.every((p) => validTableIds.has(p.sourceId) || validTransformIds.has(p.sourceId))).toBe(true);
      expect(outWs.plots.every((p) => p.analysisIds.every((aid) => validAnalysisIds.has(aid)))).toBe(true);
      expect(outWs.layouts.every((l) => l.panels.every((pan) => validPlotIds.has(pan.plotId)))).toBe(true);
      expect(outWs.analyses.some((a) => a.id === 'an-2')).toBe(false);
      expect(outWs.plots.some((p) => p.id === 'plot-2')).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // 5. H13: sigcurve plot re-evaluates fresh instead of trusting stale snapshot
  // -------------------------------------------------------------------------
  describe('H13: sigcurve plot ignores stale computedSnapshot and re-evaluates fresh', () => {
    it('renders updated fitted curve when table data changed after computedSnapshot was saved', async () => {
      const dir = makeTempDir();
      const ws = createDoseResponseWorkspace();
      const firstEval = evaluateWorkspace(ws);
      ws.computedSnapshot = firstEval.snapshot;

      // Mutate Y values: invert inhibition curve [100..5] -> [5..100], keeping STALE computedSnapshot!
      const mutatedStale = structuredClone(ws);
      if (mutatedStale.tables[0]?.kind === 'xy') {
        for (const ser of mutatedStale.tables[0].series) {
          for (let sc = 0; sc < ser.subcolumns.length; sc++) {
            ser.subcolumns[sc] = ser.subcolumns[sc]!.map((v) =>
              typeof v === 'number' ? 105 - v : v,
            );
          }
        }
      }
      // Deliberately leave mutatedStale.computedSnapshot pointing at the OLD inhibition fit!
      const stalePath = path.join(dir, 'stale.sigcurve.json');
      fs.writeFileSync(stalePath, serializeWorkspace(mutatedStale));

      // Fresh reference without stale snapshot
      const freshRef = structuredClone(mutatedStale);
      freshRef.computedSnapshot = undefined;
      const freshPath = path.join(dir, 'fresh.sigcurve.json');
      fs.writeFileSync(freshPath, serializeWorkspace(freshRef));

      const staleSvgPath = path.join(dir, 'stale.svg');
      const freshSvgPath = path.join(dir, 'fresh.svg');
      const oldSvgPath = path.join(dir, 'old.svg');
      const oldPath = path.join(dir, 'old.sigcurve.json');
      fs.writeFileSync(oldPath, serializeWorkspace(ws));

      expect((await execCli(['plot', stalePath, '--out', staleSvgPath, '--json'])).code).toBe(EXIT_OK);
      expect((await execCli(['plot', freshPath, '--out', freshSvgPath, '--json'])).code).toBe(EXIT_OK);
      expect((await execCli(['plot', oldPath, '--out', oldSvgPath, '--json'])).code).toBe(EXIT_OK);

      const staleSvg = fs.readFileSync(staleSvgPath, 'utf8');
      const freshSvg = fs.readFileSync(freshSvgPath, 'utf8');
      const oldSvg = fs.readFileSync(oldSvgPath, 'utf8');

      // Stale-snapshot workspace MUST render identically to fresh workspace (and NOT equal old inhibition SVG)
      expect(staleSvg).toBe(freshSvg);
      expect(staleSvg).not.toBe(oldSvg);
    });
  });

  // -------------------------------------------------------------------------
  // 6. M5 & M7: Strict ID / --ci / --format / --dpi / Notion target validation
  // -------------------------------------------------------------------------
  describe('M5 & M7: strict validation for IDs, --ci, --format, --dpi, and Notion targets', () => {
    it('rejects nonexistent --table, --plot, --analysis, and --layout IDs across commands', async () => {
      const dir = makeTempDir();
      const ws = createMultiTableWorkspace();
      const wsPath = path.join(dir, 'multi.sigcurve.json');
      fs.writeFileSync(wsPath, serializeWorkspace(ws));

      await expectCliError(
        ['eln', 'export', wsPath, '--format', 'quarto', '--plot', 'plot-does-not-exist', '--json'],
        EXIT_USAGE,
        /Plot "plot-does-not-exist" not found/i,
      );
      await expectCliError(
        ['ai-context', wsPath, '--table', 'tbl-does-not-exist', '--json'],
        EXIT_USAGE,
        /Table "tbl-does-not-exist" not found/i,
      );
      await expectCliError(
        ['ai-context', wsPath, '--plot', 'plot-does-not-exist', '--json'],
        EXIT_USAGE,
        /Plot "plot-does-not-exist" not found/i,
      );
      await expectCliError(
        ['eject', wsPath, '--table', 'tbl-does-not-exist', '--json'],
        EXIT_USAGE,
        /Table "tbl-does-not-exist" not found/i,
      );
      await expectCliError(
        ['eject', wsPath, '--analysis', 'an-does-not-exist', '--json'],
        EXIT_USAGE,
        /Analysis "an-does-not-exist" not found/i,
      );
      await expectCliError(
        ['bundle', wsPath, '--plot', 'plot-does-not-exist', '--out', path.join(dir, 'b.zip')],
        EXIT_USAGE,
        /Plot "plot-does-not-exist" not found/i,
      );
      await expectCliError(
        ['plot', wsPath, '--plot', 'plot-does-not-exist', '--out', path.join(dir, 'p.svg')],
        EXIT_USAGE,
        /Plot "plot-does-not-exist" not found/i,
      );
      await expectCliError(
        ['plot', wsPath, '--layout', 'layout-does-not-exist', '--out', path.join(dir, 'l.svg')],
        EXIT_USAGE,
        /Layout "layout-does-not-exist" not found/i,
      );
    });

    it('validates --ci strictly in sigcurve fit', async () => {
      const dir = makeTempDir();
      const wsPath = path.join(dir, 'ic50.sigcurve.json');
      fs.writeFileSync(wsPath, serializeWorkspace(createDoseResponseWorkspace()));

      await expectCliError(
        ['fit', wsPath, '--model', '4pl', '--ci', 'wald', '--json'],
        EXIT_USAGE,
        /Unsupported --ci/i,
      );

      for (const [flagVal, expected] of [
        ['profile', 'profile_likelihood'],
        ['profile_likelihood', 'profile_likelihood'],
        ['asymptotic', 'asymptotic'],
      ] as const) {
        const res = await execCli(['fit', wsPath, '--model', '4pl', '--ci', flagVal, '--json']);
        expect(res.code).toBe(EXIT_OK);
        expect(JSON.parse(res.stdout).ciMethod).toBe(expected);
      }
    });

    it('validates --format and --dpi bounds strictly in sigcurve plot (no unhandled TypeError)', async () => {
      const dir = makeTempDir();
      const wsPath = path.join(dir, 'ic50.sigcurve.json');
      fs.writeFileSync(wsPath, serializeWorkspace(createDoseResponseWorkspace()));

      await expectCliError(
        ['plot', wsPath, '--format', 'jpg', '--out', path.join(dir, 'out.jpg')],
        EXIT_USAGE,
        /Unsupported --format/i,
      );
      await expectCliError(
        ['plot', wsPath, '--format', 'png', '--dpi', '10', '--out', path.join(dir, 'low.png')],
        EXIT_USAGE,
        /Invalid --dpi/i,
      );
      await expectCliError(
        ['plot', wsPath, '--format', 'png', '--dpi', '5000', '--out', path.join(dir, 'high.png')],
        EXIT_USAGE,
        /Invalid --dpi/i,
      );

      const okRes = await execCli([
        'plot',
        wsPath,
        '--format',
        'png',
        '--dpi',
        '72',
        '--out',
        path.join(dir, 'ok.png'),
        '--json',
      ]);
      expect(okRes.code).toBe(EXIT_OK);
    });

    it('enforces single Notion target validation even when --dry-run is passed', async () => {
      const dir = makeTempDir();
      const wsPath = path.join(dir, 'ic50.sigcurve.json');
      fs.writeFileSync(wsPath, serializeWorkspace(createDoseResponseWorkspace()));

      // Zero targets -> must fail even with --dry-run
      await expectCliError(
        ['notion', 'publish', wsPath, '--dry-run', '--json'],
        EXIT_USAGE,
        /exactly one Notion target/i,
      );

      // Multiple targets -> must fail even with --dry-run
      await expectCliError(
        [
          'notion',
          'publish',
          wsPath,
          '--parent-page',
          '0123456789abcdef0123456789abcdef',
          '--database',
          'fedcba9876543210fedcba9876543210',
          '--dry-run',
          '--json',
        ],
        EXIT_USAGE,
        /exactly one Notion target/i,
      );

      // Blank --database on publish-db -> must fail even with --dry-run
      await expectCliError(
        ['notion', 'publish-db', wsPath, '--database', '   ', '--dry-run', '--json'],
        EXIT_USAGE,
        /publish-db/i,
      );

      // Single valid target with --dry-run -> succeeds
      const okDry = await execCli([
        'notion',
        'publish',
        wsPath,
        '--parent-page',
        '0123456789abcdef0123456789abcdef',
        '--dry-run',
        '--json',
      ]);
      expect(okDry.code).toBe(EXIT_OK);
      expect(JSON.parse(okDry.stdout).dryRun).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 7. M9: parseCliArgs rejects unknown flags cleanly
  // -------------------------------------------------------------------------
  describe('M9: parseCliArgs rejects unknown flags instead of turning them into booleans', () => {
    it('throws CliError (EXIT_USAGE) on unknown --flag value and --flag=value', async () => {
      expect(() =>
        parseCliArgs(['eject', 'file.sigcurve.json', '--language', 'python']),
      ).toThrowError(CliError);

      try {
        parseCliArgs(['eject', 'file.sigcurve.json', '--language', 'python']);
      } catch (err) {
        expect(err).toBeInstanceOf(CliError);
        expect((err as CliError).exitCode).toBe(EXIT_USAGE);
        expect((err as CliError).message).toMatch(/Unknown flag "--language"/);
      }

      try {
        parseCliArgs(['eject', 'file.sigcurve.json', '--language=python']);
      } catch (err) {
        expect(err).toBeInstanceOf(CliError);
        expect((err as CliError).exitCode).toBe(EXIT_USAGE);
        expect((err as CliError).message).toMatch(/Unknown flag "--language"/);
      }

      const dir = makeTempDir();
      const wsPath = path.join(dir, 'ic50.sigcurve.json');
      fs.writeFileSync(wsPath, serializeWorkspace(createDoseResponseWorkspace()));
      await expectCliError(
        ['eject', wsPath, '--language', 'python'],
        EXIT_USAGE,
        /Unknown flag "--language"/,
      );
    });

    it('still parses all legitimate boolean and value flags cleanly', () => {
      const parsed = parseCliArgs([
        'eject',
        'file.sigcurve.json',
        '--lang',
        'python',
        '--json',
        '--quiet',
        '--dry-run=false',
      ]);
      expect(parsed.command).toBe('eject');
      expect(parsed.positionals).toEqual(['file.sigcurve.json']);
      expect(parsed.flags.lang).toBe('python');
      expect(parsed.json).toBe(true);
      expect(parsed.quiet).toBe(true);
      expect(parsed.flags['dry-run']).toBe(false);
    });
  });
});
