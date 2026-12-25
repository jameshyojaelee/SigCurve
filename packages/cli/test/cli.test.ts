import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDoseResponseWorkspace,
  deserializeWorkspace,
  parseRfc4180,
  SAMPLE_INSTRUMENT_FILES,
  SAMPLE_LIGHTCYCLER_CSV,
  SAMPLE_SEAHORSE_CSV,
  SAMPLE_TAPESTATION_TRACE_CSV,
  SAMPLE_TAPESTATION_XML,
  serializeWorkspace,
  writeXlsxWorkbook,
  type InstrumentId,
} from '@sigcurve/stat-data';
import {
  ALL_AGENT_TARGETS,
  EXIT_OK,
  EXIT_USAGE,
  EXIT_VERIFY_FAIL,
  installAgentConfigs,
  runCli,
  type CliIo,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'sigcurve-cli-test-'): string {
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
  notionFetch?: typeof fetch,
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
    ...(notionFetch ? { notionFetch } : {}),
  };
  const code = await runCli(argv, io);
  return { code, stdout, stderr };
}

describe('@sigcurve/cli headless commands & JSON contracts', () => {
  it('keeps paired readings on the same CSV row when a text ID column is present', async () => {
    const file = path.join(makeTempDir(), 'readings.csv');
    fs.writeFileSync(file, [
      'unit,A,B',
      'u1,,12',
      'u2,20,21',
      'u3,28,30',
      'u4,36,39',
      'u5,44,48',
      'u6,52,57',
      'u7,60,66',
      'u8,68,',
    ].join('\n'));

    const output = await execCli(['analyze', file, '--test', 'paired_t', '--json']);
    expect(output.code).toBe(EXIT_OK);
    const { result } = JSON.parse(output.stdout);
    // Only u2 through u7 are complete. Their B - A differences are 1 through 6.
    expect(result).toMatchObject({
      method: 'paired_t', groupAName: 'A', groupBName: 'B', nA: 6, nB: 6, df: 5, difference: 3.5,
    });
    expect(result.statistic).toBeCloseTo(Math.sqrt(21), 12);
    expect(result.pValue).toBeCloseTo(0.005933544517592254, 12);
  });

  it('supports inspect, analyze, fit, compare, eject, verify, notion export, and schema', async () => {
    const dir = makeTempDir();
    const wsPath = path.join(dir, 'ic50.sigcurve.json');
    fs.writeFileSync(wsPath, serializeWorkspace(createDoseResponseWorkspace()));

    // 1. inspect --json
    const insp = await execCli(['inspect', wsPath, '--json']);
    expect(insp.code).toBe(EXIT_OK);
    const inspJson = JSON.parse(insp.stdout);
    expect(inspJson.schemaVersion).toBe('1.0.0');
    expect(inspJson.tables.length).toBeGreaterThan(0);

    // 2. analyze --test descriptive --json
    const an = await execCli(['analyze', wsPath, '--test', 'descriptive', '--json']);
    expect(an.code).toBe(EXIT_OK);
    const anJson = JSON.parse(an.stdout);
    expect(anJson.kind).toBe('descriptive');
    expect(typeof anJson.methodsParagraph).toBe('string');

    // 3. fit --model 4pl --ci profile --json
    const fit = await execCli(['fit', wsPath, '--model', '4pl', '--ci', 'profile', '--json']);
    expect(fit.code).toBe(EXIT_OK);
    const fitJson = JSON.parse(fit.stdout);
    expect(fitJson.equationId).toBe('log_inhibitor_4pl');
    expect(fitJson.ciMethod).toBe('profile_likelihood');
    expect(fitJson.result.kind).toBe('nonlinear_regression');

    // 4. compare --null log_inhibitor_3pl --alt log_inhibitor_4pl --json
    const cmp = await execCli([
      'compare',
      wsPath,
      '--null',
      'log_inhibitor_3pl',
      '--alt',
      'log_inhibitor_4pl',
      '--json',
    ]);
    expect(cmp.code).toBe(EXIT_OK);
    const cmpJson = JSON.parse(cmp.stdout);
    expect(cmpJson.comparison.preferredModel).toMatch(/null|alternative/);

    // 5. eject --lang r & --lang python
    const ejR = await execCli(['eject', wsPath, '--lang', 'r', '--json']);
    expect(ejR.code).toBe(EXIT_OK);
    expect(JSON.parse(ejR.stdout).code).toContain('ggplot');

    const ejPy = await execCli(['eject', wsPath, '--lang', 'python', '--json']);
    expect(ejPy.code).toBe(EXIT_OK);
    expect(JSON.parse(ejPy.stdout).code).toContain('matplotlib');

    // 6. verify --json (exit code 0 on pass)
    const ver = await execCli(['verify', '--json']);
    expect(ver.code).toBe(EXIT_OK);
    const verJson = JSON.parse(ver.stdout);
    expect(verJson.passed).toBe(true);
    expect(verJson.failedChecks).toBe(0);

    // 7. notion export & notion publish --dry-run
    const notExp = await execCli(['notion', 'export', wsPath, '--json']);
    expect(notExp.code).toBe(EXIT_OK);
    expect(JSON.parse(notExp.stdout).markdown).toContain('# ');

    const notDry = await execCli([
      'notion',
      'publish',
      wsPath,
      '--parent-page',
      '0123456789abcdef0123456789abcdef',
      '--plots',
      '--dry-run',
      '--json',
    ]);
    expect(notDry.code).toBe(EXIT_OK);
    expect(JSON.parse(notDry.stdout).dryRun).toBe(true);

    // 8. schema
    const schAll = await execCli(['schema']);
    expect(schAll.code).toBe(EXIT_OK);
    const schJson = JSON.parse(schAll.stdout);
    expect(schJson.toolCount).toBe(37);
    expect(schJson.tools.map((t: { name: string }) => t.name)).toEqual(
      expect.arrayContaining([
        'copy_graph_style',
        'clone_family_template',
        'pivot_tidy_csv',
        'export_repro_bundle',
        'apply_ai_patch',
      ]),
    );

    const schOne = await execCli(['schema', 'render_plot']);
    expect(schOne.code).toBe(EXIT_OK);
    expect(JSON.parse(schOne.stdout).name).toBe('render_plot');
  });

  it('renders SVG, PDF, EPS, PNG, TIFF figures and converts losslessly across formats', async () => {
    const dir = makeTempDir();
    const wsPath = path.join(dir, 'study.sigcurve.json');
    fs.writeFileSync(wsPath, serializeWorkspace(createDoseResponseWorkspace()));

    // Plot all 5 publication formats
    for (const [ext, check] of [
      ['svg', (b: Buffer) => b.toString('utf8').includes('<svg')],
      ['pdf', (b: Buffer) => b.subarray(0, 8).toString('ascii') === '%PDF-1.4'],
      ['eps', (b: Buffer) => b.toString('utf8').startsWith('%!PS-Adobe-3.0 EPSF-3.0')],
      ['png', (b: Buffer) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))],
      ['tiff', (b: Buffer) => b.subarray(0, 4).equals(Buffer.from([0x49, 0x49, 0x2a, 0x00]))],
    ] as const) {
      const outPath = path.join(dir, `fig.${ext}`);
      const res = await execCli([
        'plot',
        wsPath,
        '--journal',
        'nature-1col',
        '--dpi',
        '100',
        '--out',
        outPath,
        '--json',
      ]);
      expect(res.code).toBe(EXIT_OK);
      const buf = fs.readFileSync(outPath);
      expect(check(buf)).toBe(true);
    }

    // Convert roundtrip: .sigcurve.json -> .pzfx -> .prism -> .xlsx -> .csv -> .sigcurve.json
    const pzfxPath = path.join(dir, 'study.pzfx');
    const prismPath = path.join(dir, 'study.prism');
    const xlsxPath = path.join(dir, 'study.xlsx');
    const csvPath = path.join(dir, 'study.csv');
    const finalPath = path.join(dir, 'roundtrip.sigcurve.json');

    expect((await execCli(['convert', wsPath, pzfxPath, '--json'])).code).toBe(EXIT_OK);
    expect((await execCli(['convert', pzfxPath, prismPath, '--json'])).code).toBe(EXIT_OK);
    expect((await execCli(['convert', prismPath, xlsxPath, '--json'])).code).toBe(EXIT_OK);
    expect((await execCli(['convert', xlsxPath, csvPath, '--json'])).code).toBe(EXIT_OK);
    expect((await execCli(['convert', csvPath, finalPath, '--json'])).code).toBe(EXIT_OK);
    expect(fs.existsSync(finalPath)).toBe(true);
  });

  it('runs batch templating, semantic diff, and git-init', async () => {
    const dir = makeTempDir();
    const ws1 = createDoseResponseWorkspace();
    const ws2 = structuredClone(ws1);
    if (ws2.tables[0]?.kind === 'xy') {
      ws2.tables[0].series[0]!.subcolumns[0]![0] = 88.5;
      ws2.tables[0].exclusions.push({
        id: 'excl-cli-1',
        cellRef: { columnId: ws2.tables[0].series[0]!.id, subcolumnIndex: 0, rowIndex: 1 },
        active: true,
        source: 'manual',
        reason: 'Pipetting bubble',
        timestamp: new Date().toISOString(),
      });
    }

    const p1 = path.join(dir, 'before.sigcurve.json');
    const p2 = path.join(dir, 'after.sigcurve.json');
    fs.writeFileSync(p1, serializeWorkspace(ws1));
    fs.writeFileSync(p2, serializeWorkspace(ws2));

    // diff --json
    const diffRes = await execCli(['diff', p1, p2, '--json']);
    expect(diffRes.code).toBe(EXIT_OK);
    const diffObj = JSON.parse(diffRes.stdout);
    expect(diffObj.cellChanges.length).toBeGreaterThanOrEqual(1);
    expect(diffObj.exclusionChanges.length).toBe(1);

    // batch
    const batchOut = path.join(dir, 'batch-results');
    const batchRes = await execCli([
      'batch',
      p1,
      p1,
      p2,
      '--out',
      batchOut,
      '--format',
      'svg',
      '--json',
    ]);
    expect(batchRes.code).toBe(EXIT_OK);
    const batchObj = JSON.parse(batchRes.stdout);
    expect(batchObj.processed).toBe(2);
    expect(fs.existsSync(batchObj.items[0].figureOut)).toBe(true);

    // git-init
    const gitDir = path.join(dir, 'repo');
    fs.mkdirSync(path.join(gitDir, '.git'), { recursive: true });
    fs.writeFileSync(path.join(gitDir, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n');
    const gitRes = await execCli(['git-init', gitDir, '--json']);
    expect(gitRes.code).toBe(EXIT_OK);
    expect(fs.readFileSync(path.join(gitDir, '.gitattributes'), 'utf8')).toContain(
      '*.sigcurve.json diff=sigcurve',
    );
    expect(fs.readFileSync(path.join(gitDir, '.git', 'config'), 'utf8')).toContain(
      '[diff "sigcurve"]',
    );
  });

  it('install-agent configures all 11 AI clients with dry-run, .bak backups, and symlink refusal', async () => {
    const dir = makeTempDir();
    expect(ALL_AGENT_TARGETS).toHaveLength(11);

    // 1. Dry-run writes zero files
    const dryRes = await execCli([
      'install-agent',
      'all',
      '--dry-run',
      '--config-dir',
      dir,
      '--json',
    ]);
    expect(dryRes.code).toBe(EXIT_OK);
    const dryObj = JSON.parse(dryRes.stdout);
    expect(dryObj.count).toBe(11);
    for (const r of dryObj.results) {
      expect(r.action).toBe('dry-run');
      expect(fs.existsSync(r.configPath)).toBe(false);
    }

    // 2. Live install across all 11 clients
    const liveRes = await execCli(['install-agent', 'all', '--config-dir', dir, '--json']);
    expect(liveRes.code).toBe(EXIT_OK);
    const liveObj = JSON.parse(liveRes.stdout);
    expect(liveObj.count).toBe(11);
    for (const r of liveObj.results) {
      expect(r.action).toBe('created');
      expect(fs.existsSync(r.configPath)).toBe(true);
      const raw = fs.readFileSync(r.configPath, 'utf8');
      expect(raw).toContain('47841');
    }

    // Verify specific schemas (VS Code, Cline, Continue, Codex TOML, ChatGPT Markdown)
    const vscodeCfg = JSON.parse(fs.readFileSync(path.join(dir, 'vscode/mcp.json'), 'utf8'));
    expect(vscodeCfg.servers.sigcurve.type).toBe('stdio');
    expect(vscodeCfg.servers.sigcurve.env.SIGCURVE_WS_URL).toBe('ws://127.0.0.1:47841');

    const clineCfg = JSON.parse(
      fs.readFileSync(path.join(dir, 'cline/cline_mcp_settings.json'), 'utf8'),
    );
    expect(clineCfg.mcpServers.sigcurve.disabled).toBe(false);

    const contCfg = JSON.parse(fs.readFileSync(path.join(dir, 'continue/config.json'), 'utf8'));
    expect(Array.isArray(contCfg.mcpServers)).toBe(true);
    expect(contCfg.mcpServers[0].name).toBe('sigcurve');

    const codexRaw = fs.readFileSync(path.join(dir, 'codex/config.toml'), 'utf8');
    expect(codexRaw).toContain('[mcp_servers.sigcurve]');
    expect(codexRaw).toContain('SIGCURVE_WS_PORT = "47841"');

    const chatgptRaw = fs.readFileSync(path.join(dir, 'chatgpt/SIGCURVE_CHATGPT.md'), 'utf8');
    expect(chatgptRaw).toContain('http://127.0.0.1:47842/mcp');

    // 3. Re-run creates timestamped .bak backups and stays idempotent
    const updateRes = await execCli(['install-agent', 'all', '--config-dir', dir, '--json']);
    expect(updateRes.code).toBe(EXIT_OK);
    const updateObj = JSON.parse(updateRes.stdout);
    for (const r of updateObj.results) {
      expect(r.action).toBe('updated');
      expect(r.backupPath).toBeTruthy();
      expect(fs.existsSync(r.backupPath)).toBe(true);
      expect(r.backupPath.endsWith('.bak')).toBe(true);
    }

    // 4. Symlink refusal on target & parent subdir
    if (process.platform !== 'win32') {
      const symBase = makeTempDir('sigcurve-sym-');
      const outside = makeTempDir('sigcurve-sym-out-');
      const victim = path.join(outside, 'victim.json');
      fs.writeFileSync(victim, '{"keep":true}');

      const claudeDir = path.join(symBase, 'claude-code');
      fs.mkdirSync(claudeDir, { recursive: true });
      fs.symlinkSync(victim, path.join(claudeDir, '.claude.json'));

      expect(() =>
        installAgentConfigs({ targets: ['claude-code'], configDir: symBase }),
      ).toThrow(/symbolic link/i);
      expect(fs.readFileSync(victim, 'utf8')).toBe('{"keep":true}');

      fs.symlinkSync(outside, path.join(symBase, 'cursor'));
      expect(() =>
        installAgentConfigs({ targets: ['cursor'], configDir: symBase }),
      ).toThrow(/symbolic link/i);
    }
  });

  it('runs auto, audit (CI gate exit 0/3), eln export (all 8 formats), notion import, and notion publish-db', async () => {
    const dir = makeTempDir();
    const wsPath = path.join(dir, 'ic50.sigcurve.json');
    const cleanWs = createDoseResponseWorkspace();
    fs.writeFileSync(wsPath, serializeWorkspace(cleanWs));

    // 1. sigcurve auto <file> --apply --out <ws> --json
    const autoOut = path.join(dir, 'ic50-auto.sigcurve.json');
    const autoRes = await execCli(['auto', wsPath, '--apply', '--out', autoOut, '--json']);
    expect(autoRes.code).toBe(EXIT_OK);
    const autoJson = JSON.parse(autoRes.stdout);
    expect(autoJson.ok).toBe(true);
    expect(autoJson.applied).toBe(true);
    expect(fs.existsSync(autoOut)).toBe(true);
    expect(typeof autoJson.headlineSummary).toBe('string');

    // 2. sigcurve audit <file> --min-score 60 --json (pass -> 0) and critical/threshold fail (-> 3)
    const auditPass = await execCli(['audit', autoOut, '--min-score', '60', '--json']);
    expect(auditPass.code).toBe(EXIT_OK);
    const auditPassJson = JSON.parse(auditPass.stdout);
    expect(auditPassJson.passed).toBe(true);
    expect(auditPassJson.score).toBeGreaterThanOrEqual(60);

    // Trigger exit code 3 when threshold exceeds actual score or critical issue exists
    const flawedWs = structuredClone(cleanWs);
    if (flawedWs.plots[0]) {
      flawedWs.plots[0].representation = 'bar_only';
      flawedWs.plots[0].palette = 'prism_classic';
    }
    const flawedPath = path.join(dir, 'flawed.sigcurve.json');
    fs.writeFileSync(flawedPath, serializeWorkspace(flawedWs));
    const auditFail = await execCli(['audit', flawedPath, '--min-score', '100', '--json']);
    expect(auditFail.code).toBe(EXIT_VERIFY_FAIL);
    const auditFailJson = JSON.parse(auditFail.stdout);
    expect(auditFailJson.passed).toBe(false);
    expect(auditFailJson.issues.length).toBeGreaterThan(0);

    // 3. sigcurve eln export across all 8 formats
    const formatChecks: Array<[string, string, (buf: Buffer) => boolean]> = [
      ['notion', 'out.notion.md', (b) => b.toString('utf8').includes('# ')],
      ['obsidian', 'out.obsidian.md', (b) => b.toString('utf8').startsWith('---')],
      ['benchling', 'out.benchling.html', (b) => b.toString('utf8').includes('<html') || b.toString('utf8').includes('<svg')],
      ['elabftw', 'out.elabftw.json', (b) => typeof JSON.parse(b.toString('utf8')).title === 'string'],
      ['ro-crate', 'out.eln', (b) => b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))],
      ['quarto', 'out.qmd', (b) => b.toString('utf8').includes('---')],
      ['jupyter', 'out.ipynb', (b) => JSON.parse(b.toString('utf8')).nbformat === 4],
      ['latex', 'out.tex', (b) => b.toString('utf8').includes('\\begin{')],
    ];
    for (const [fmt, fileName, verifyFn] of formatChecks) {
      const outPath = path.join(dir, fileName);
      const res = await execCli(['eln', 'export', autoOut, '--format', fmt, '--out', outPath, '--json']);
      expect(res.code, `eln export failed for ${fmt}`).toBe(EXIT_OK);
      const outObj = JSON.parse(res.stdout);
      expect(outObj.ok).toBe(true);
      expect(fs.existsSync(outPath)).toBe(true);
      expect(verifyFn(fs.readFileSync(outPath)), `content check failed for ${fmt}`).toBe(true);
    }

    // 4. sigcurve notion import <md-or-json> --out <ws.sigcurve.json> --json
    const mdPath = path.join(dir, 'notion-table.md');
    fs.writeFileSync(
      mdPath,
      [
        '## Cytokine Assay',
        '| Replicate | Vehicle | Drug A |',
        '| --- | --- | --- |',
        '| R1 | 10.1 | 19.4 |',
        '| R2 | 10.8 | 20.1 |',
        '| R3 | 9.9 | 18.7 |',
      ].join('\n'),
    );
    const importedWsPath = path.join(dir, 'imported.sigcurve.json');
    const impRes = await execCli(['notion', 'import', mdPath, '--out', importedWsPath, '--json']);
    expect(impRes.code).toBe(EXIT_OK);
    const impJson = JSON.parse(impRes.stdout);
    expect(impJson.ok).toBe(true);
    expect(impJson.kind).toBe('column');
    expect(fs.existsSync(importedWsPath)).toBe(true);

    // 5. sigcurve notion publish-db (--dry-run + live mocked fetch with --plots)
    const dbId = '0123456789abcdef0123456789abcdef';
    const dryDb = await execCli([
      'notion',
      'publish-db',
      autoOut,
      '--database',
      dbId,
      '--plots',
      '--dry-run',
      '--json',
    ]);
    expect(dryDb.code).toBe(EXIT_OK);
    const dryDbJson = JSON.parse(dryDb.stdout);
    expect(dryDbJson.dryRun).toBe(true);
    expect(dryDbJson.propertiesPreview.assayType).toBeTruthy();

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/v1/file_uploads')) {
        return new Response(JSON.stringify({ id: 'fu-cli-1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/send')) {
        return new Response(JSON.stringify({ id: 'fu-cli-1', status: 'uploaded' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({ id: 'cli-page-db-1', url: 'https://www.notion.so/cli-page-db-1' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const prevToken = process.env.NOTION_TOKEN;
    process.env.NOTION_TOKEN = 'ntn_cli_mock_token';
    try {
      const liveDb = await execCli(
        ['notion', 'publish-db', autoOut, '--database', dbId, '--plots', '--json'],
        mockFetch,
      );
      expect(liveDb.code).toBe(EXIT_OK);
      const liveDbJson = JSON.parse(liveDb.stdout);
      expect(liveDbJson.ok).toBe(true);
      expect(liveDbJson.pageId).toBe('cli-page-db-1');
      expect(liveDbJson.uploadedFileIds.length).toBeGreaterThan(0);
    } finally {
      if (prevToken === undefined) delete process.env.NOTION_TOKEN;
      else process.env.NOTION_TOKEN = prevToken;
    }
  });

  it('runs bundle (repro .zip PK\\x03\\x04), pivot (tidy R/pandas CSV -> nested/xy), and ai-context (subscription prompt pack)', async () => {
    const dir = makeTempDir('sigcurve-cli-v2-');
    const wsPath = path.join(dir, 'ic50.sigcurve.json');
    fs.writeFileSync(wsPath, serializeWorkspace(createDoseResponseWorkspace()));

    // 1. sigcurve bundle <file> --out <repro.zip> --json
    const zipOut = path.join(dir, 'repro-bundle.zip');
    const bundleRes = await execCli(['bundle', wsPath, '--out', zipOut, '--json']);
    expect(bundleRes.code).toBe(EXIT_OK);
    const bundleJson = JSON.parse(bundleRes.stdout);
    expect(bundleJson.ok).toBe(true);
    expect(bundleJson.files).toEqual(
      expect.arrayContaining([
        'data.csv',
        'analysis.R',
        'analysis.py',
        'figure.svg',
        'methods.txt',
        'run_batch.sh',
        'README_REPRODUCE.md',
      ]),
    );
    expect(fs.existsSync(zipOut)).toBe(true);
    const zipBuf = fs.readFileSync(zipOut);
    expect(zipBuf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    // 2. sigcurve pivot <tidy.csv> (auto-detect nested SuperPlot & explicit --target xy)
    const superCsv = path.join(dir, 'tidy-superplot.csv');
    fs.writeFileSync(
      superCsv,
      [
        'group,donor,migration_um',
        'Vehicle,Donor1,12.1',
        'Vehicle,Donor1,13.4',
        'Vehicle,Donor2,11.5',
        'Vehicle,Donor2,12.0',
        'Inhibitor,Donor1,28.5',
        'Inhibitor,Donor1,29.9',
        'Inhibitor,Donor2,27.1',
        'Inhibitor,Donor2,28.0',
      ].join('\n'),
    );
    const pivotedNestedPath = path.join(dir, 'pivoted-nested.sigcurve.json');
    const pivotNestedRes = await execCli(['pivot', superCsv, '--out', pivotedNestedPath, '--json']);
    expect(pivotNestedRes.code).toBe(EXIT_OK);
    const pivotNestedJson = JSON.parse(pivotNestedRes.stdout);
    expect(pivotNestedJson.ok).toBe(true);
    expect(pivotNestedJson.kind).toBe('nested');
    expect(pivotNestedJson.detected.isTidyLongFormat).toBe(true);
    expect(fs.existsSync(pivotedNestedPath)).toBe(true);

    const doseCsv = path.join(dir, 'tidy-dose.csv');
    fs.writeFileSync(
      doseCsv,
      [
        'dose,compound,response',
        '-9,CpdA,98.2',
        '-8,CpdA,81.4',
        '-7,CpdA,48.6',
        '-6,CpdA,10.5',
        '-9,CpdB,99.0',
        '-8,CpdB,90.1',
        '-7,CpdB,68.2',
        '-6,CpdB,28.4',
      ].join('\n'),
    );
    const pivotedXyPath = path.join(dir, 'pivoted-xy.sigcurve.json');
    const pivotXyRes = await execCli([
      'pivot',
      doseCsv,
      '--target',
      'xy',
      '--out',
      pivotedXyPath,
      '--json',
    ]);
    expect(pivotXyRes.code).toBe(EXIT_OK);
    const pivotXyJson = JSON.parse(pivotXyRes.stdout);
    expect(pivotXyJson.ok).toBe(true);
    expect(pivotXyJson.kind).toBe('xy');
    expect(fs.existsSync(pivotedXyPath)).toBe(true);

    // 3. sigcurve ai-context <file> --out <prompt.md> --json and stdout --json
    const ctxOut = path.join(dir, 'ai-prompt.md');
    const ctxFileRes = await execCli([
      'ai-context',
      wsPath,
      '--assistant',
      'Claude.ai',
      '--out',
      ctxOut,
      '--json',
    ]);
    expect(ctxFileRes.code).toBe(EXIT_OK);
    const ctxFileJson = JSON.parse(ctxFileRes.stdout);
    expect(ctxFileJson.ok).toBe(true);
    expect(ctxFileJson.charCount).toBeGreaterThan(200);
    expect(fs.existsSync(ctxOut)).toBe(true);
    const promptMd = fs.readFileSync(ctxOut, 'utf8');
    expect(promptMd).toContain('sigcurve-patch-v1');

    const ctxStdoutRes = await execCli(['ai-context', wsPath, '--json']);
    expect(ctxStdoutRes.code).toBe(EXIT_OK);
    const ctxStdoutJson = JSON.parse(ctxStdoutRes.stdout);
    expect(ctxStdoutJson.prompt).toContain('sigcurve-patch-v1');
    expect(typeof ctxStdoutJson.snapshot.reviewerScore).toBe('number');
  });

  it('auto-detects and processes all 11 bench instruments + Trace/XML/LightCycler/Seahorse .xlsx via inspect, convert, auto, and plot', async () => {
    const dir = makeTempDir('sigcurve-cli-instruments-');
    const allIds: readonly InstrumentId[] = [
      'tapestation',
      'qubit',
      'nanodrop',
      'biorad_cfx',
      'quantstudio',
      'seahorse',
      'incucyte',
      'bmg',
      'biotek_gen5',
      'softmax_pro',
      'tecan_magellan',
    ];

    // 1. Auto-detect all 11 instrument exports via `sigcurve inspect`
    for (const id of allIds) {
      const sample = SAMPLE_INSTRUMENT_FILES[id];
      const filePath = path.join(dir, sample.filename);
      fs.writeFileSync(filePath, sample.content, 'utf8');

      const insp = await execCli(['inspect', filePath, '--json']);
      expect(insp.code, `inspect failed for ${id}: ${insp.stderr}`).toBe(EXIT_OK);
      const inspJson = JSON.parse(insp.stdout);
      expect(inspJson.detectedFormat).toBe(id);
      expect(inspJson.instrument.instrumentId).toBe(id);
      expect(inspJson.tables.length).toBeGreaterThanOrEqual(1);
      expect(inspJson.plots.length).toBeGreaterThanOrEqual(1);
      expect(inspJson.diagnostics.filter((d: { severity: string }) => d.severity === 'error')).toEqual([]);
    }

    // 2. Specialized variants: TapeStation Electropherogram Trace CSV, TapeStation XML, LightCycler CSV, Seahorse .xlsx
    const tracePath = path.join(dir, 'tapestation_trace.csv');
    fs.writeFileSync(tracePath, SAMPLE_TAPESTATION_TRACE_CSV, 'utf8');
    const traceInsp = await execCli(['inspect', tracePath, '--json']);
    expect(traceInsp.code).toBe(EXIT_OK);
    expect(JSON.parse(traceInsp.stdout).detectedFormat).toBe('tapestation');

    const xmlPath = path.join(dir, 'tapestation_rine.xml');
    fs.writeFileSync(xmlPath, SAMPLE_TAPESTATION_XML, 'utf8');
    const xmlInsp = await execCli(['inspect', xmlPath, '--json']);
    expect(xmlInsp.code).toBe(EXIT_OK);
    expect(JSON.parse(xmlInsp.stdout).detectedFormat).toBe('tapestation');

    const lcPath = path.join(dir, 'lightcycler_cp.csv');
    fs.writeFileSync(lcPath, SAMPLE_LIGHTCYCLER_CSV, 'utf8');
    const lcInsp = await execCli(['inspect', lcPath, '--json']);
    expect(lcInsp.code).toBe(EXIT_OK);
    expect(JSON.parse(lcInsp.stdout).detectedFormat).toBe('biorad_cfx');

    const csvRows = parseRfc4180(SAMPLE_SEAHORSE_CSV, ',');
    const xlsxRows = csvRows.map((row) =>
      row.map((cell) => {
        const trimmed = cell.trim();
        if (trimmed === '') return null;
        const n = Number(trimmed);
        return Number.isFinite(n) ? n : trimmed;
      }),
    );
    const seahorseXlsxPath = path.join(dir, 'seahorse_mito_stress.xlsx');
    fs.writeFileSync(
      seahorseXlsxPath,
      writeXlsxWorkbook({
        sheets: [
          { name: 'Assay Configuration', rows: [['Instrument', 'Seahorse XFe96']] },
          { name: 'Rate', rows: xlsxRows },
        ],
      }),
    );
    const xlsxInsp = await execCli(['inspect', seahorseXlsxPath, '--json']);
    expect(xlsxInsp.code).toBe(EXIT_OK);
    const xlsxJson = JSON.parse(xlsxInsp.stdout);
    expect(xlsxJson.detectedFormat).toBe('seahorse');
    expect(xlsxJson.layouts).toBeGreaterThanOrEqual(1);

    // 3. Explicit --instrument override + `sigcurve auto --apply` & `sigcurve convert` & `sigcurve render`
    const featuredIds: readonly InstrumentId[] = [
      'tapestation',
      'qubit',
      'nanodrop',
      'seahorse',
      'incucyte',
      'biorad_cfx',
    ];
    for (const id of featuredIds) {
      const sample = SAMPLE_INSTRUMENT_FILES[id];
      const inPath = path.join(dir, sample.filename);
      const outWsPath = path.join(dir, `${id}-auto.sigcurve.json`);
      const autoRes = await execCli(['auto', inPath, '--apply', '--out', outWsPath, '--json']);
      expect(autoRes.code, `auto failed for ${id}: ${autoRes.stderr}`).toBe(EXIT_OK);
      const autoJson = JSON.parse(autoRes.stdout);
      expect(autoJson.ok).toBe(true);
      expect(autoJson.detectedFormat).toBe(id);
      expect(autoJson.instrument.instrumentId).toBe(id);
      expect(autoJson.plotsCount).toBeGreaterThanOrEqual(1);
      expect(fs.existsSync(outWsPath)).toBe(true);

      const convertedWsPath = path.join(dir, `${id}-converted.sigcurve.json`);
      const convRes = await execCli([
        'convert',
        inPath,
        convertedWsPath,
        '--instrument',
        id,
        '--json',
      ]);
      expect(convRes.code, `convert failed for ${id}: ${convRes.stderr}`).toBe(EXIT_OK);
      const convJson = JSON.parse(convRes.stdout);
      expect(convJson.inputFormat).toBe(id);
      const loadedWs = deserializeWorkspace(fs.readFileSync(convertedWsPath, 'utf8'));

      // Verify instrument-specific reference lines, layouts & non-destructive QC exclusions
      if (id === 'nanodrop') {
        expect(loadedWs.layouts.length).toBeGreaterThanOrEqual(1);
        const purityPlot = loadedWs.plots.find((p) => p.referenceLines.length >= 2);
        expect(purityPlot).toBeDefined();
        expect(purityPlot!.referenceLines.map((r) => r.value)).toEqual(expect.arrayContaining([1.8, 2.0]));
      }
      if (id === 'seahorse') {
        expect(loadedWs.layouts.length).toBeGreaterThanOrEqual(1);
        const ocrPlot = loadedWs.plots.find((p) => p.referenceLines.length >= 3);
        expect(ocrPlot).toBeDefined();
        expect(ocrPlot!.referenceLines.every((r) => r.axis === 'x')).toBe(true);
        const svgOut = path.join(dir, 'seahorse.svg');
        const rnd = await execCli(['plot', inPath, '--out', svgOut, '--json']);
        expect(rnd.code).toBe(EXIT_OK);
        const svgText = fs.readFileSync(svgOut, 'utf8');
        expect(svgText).toContain('data-role="reference-line"');
        expect(svgText).toContain('stroke-dasharray');
      }
      if (id === 'qubit') {
        const totalExcl = loadedWs.tables.reduce((acc, t) => acc + t.exclusions.filter((e) => e.active).length, 0);
        expect(totalExcl).toBeGreaterThanOrEqual(1);
      }
      if (id === 'biorad_cfx') {
        const refPlot = loadedWs.plots.find((p) => p.referenceLines.some((r) => r.value === 1));
        expect(refPlot).toBeDefined();
      }
    }
  });

  it('hardens runGitInit against .git symlinks and omits broken npx sigcurve from ChatGPT config', async () => {
    const dir = makeTempDir('sigcurve-cli-hardening-');
    const cfgDir = path.join(dir, 'agents');

    // install-agent for chatgpt must not emit broken npx sigcurve
    const res = await execCli(['install-agent', '--target', 'chatgpt', '--config-dir', cfgDir, '--json']);
    expect(res.code).toBe(EXIT_OK);
    const mdText = fs.readFileSync(path.join(cfgDir, 'chatgpt', 'SIGCURVE_CHATGPT.md'), 'utf8');
    expect(mdText).not.toContain('npx sigcurve');
    expect(mdText).toContain('sigcurve mcp --http --port 47842');

    // git-init must refuse symlinked .git directory
    if (process.platform !== 'win32') {
      const outside = makeTempDir('sigcurve-cli-git-outside-');
      fs.writeFileSync(path.join(outside, 'config'), '[core]\n\trepositoryformatversion = 0\n', 'utf8');
      const repoDir = path.join(dir, 'repo-with-symlink-git');
      fs.mkdirSync(repoDir, { recursive: true });
      fs.symlinkSync(outside, path.join(repoDir, '.git'));

      await expect(execCli(['git-init', repoDir, '--json'])).rejects.toThrow(/symbolic link/i);
      expect(fs.readFileSync(path.join(outside, 'config'), 'utf8')).not.toContain('[diff "sigcurve"]');
    }
  });

  it('exports SHA-256 GxP validation certificate (--certificate) and runs live Python/R parity cross-check (--parity)', async () => {
    const dir = makeTempDir('sigcurve-cli-verify-');
    const certPath = path.join(dir, 'sigcurve-validation-certificate.json');

    // 1. verify --certificate <path> --json
    const certRes = await execCli(['verify', '--certificate', certPath, '--json']);
    expect(certRes.code).toBe(EXIT_OK);
    const certOut = JSON.parse(certRes.stdout);
    expect(certOut.passed).toBe(true);
    expect(certOut.certificateSchema).toBe('sigcurve-validation-certificate-v1');
    expect(certOut.certificatePath).toBe(path.resolve(certPath));
    expect(certOut.algorithmRegistryCount).toBeGreaterThanOrEqual(25);
    expect(certOut.sha256).toMatch(/^[0-9a-f]{64}$/);

    expect(fs.existsSync(certPath)).toBe(true);
    const certDoc = JSON.parse(fs.readFileSync(certPath, 'utf8'));
    expect(certDoc.schema).toBe('sigcurve-validation-certificate-v1');
    expect(certDoc.engineVersion).toBe('0.3.2');
    expect(typeof certDoc.generatedAt).toBe('string');
    expect(certDoc.summary.passed).toBe(certDoc.summary.total);
    expect(certDoc.summary.passRate).toBe(1);
    expect(certDoc.checks.length).toBeGreaterThanOrEqual(45);
    expect(certDoc.algorithmRegistry.length).toBeGreaterThanOrEqual(25);
    expect(certDoc.sha256).toBe(certOut.sha256);

    // Independently verify SHA-256 over canonical payload (exact certificate without sha256)
    const { sha256, ...canonicalPayload } = certDoc;
    const recomputed = crypto
      .createHash('sha256')
      .update(JSON.stringify(canonicalPayload), 'utf8')
      .digest('hex');
    expect(sha256).toBe(recomputed);

    // 2. verify --parity --json (live Python/R cross-check on built-in reference workspaces)
    const parityRes = await execCli(['verify', '--parity', '--json']);
    expect(parityRes.code).toBe(EXIT_OK);
    const parityJson = JSON.parse(parityRes.stdout);
    expect(parityJson.passed).toBe(true);
    expect(parityJson.parity).toBeDefined();
    expect(parityJson.parity.passed).toBe(true);
    expect(parityJson.parity.checks.length).toBeGreaterThanOrEqual(10);
    for (const chk of parityJson.parity.checks) {
      expect(Number.isFinite(chk.sigcurve)).toBe(true);
      expect(['pass', 'skipped']).toContain(chk.python.status);
      expect(['pass', 'skipped']).toContain(chk.r.status);
      expect(chk.passed).toBe(true);
    }

    // Also verify human output renders cleanly
    const parityHuman = await execCli(['verify', '--parity']);
    expect(parityHuman.code).toBe(EXIT_OK);
    expect(parityHuman.stdout).toContain('Live External Parity Cross-Check: PASS');

    // 3. Graceful skip behavior when external runtimes are unavailable
    const prevPy = process.env.SIGCURVE_PYTHON;
    const prevR = process.env.SIGCURVE_RSCRIPT;
    process.env.SIGCURVE_PYTHON = 'none';
    process.env.SIGCURVE_RSCRIPT = 'none';
    try {
      const skippedRes = await execCli(['verify', '--parity', '--json']);
      expect(skippedRes.code).toBe(EXIT_OK);
      const skippedJson = JSON.parse(skippedRes.stdout);
      expect(skippedJson.parity.passed).toBe(true);
      expect(skippedJson.parity.engines.python.status).toBe('skipped');
      expect(skippedJson.parity.engines.r.status).toBe('skipped');
    } finally {
      if (prevPy === undefined) delete process.env.SIGCURVE_PYTHON;
      else process.env.SIGCURVE_PYTHON = prevPy;
      if (prevR === undefined) delete process.env.SIGCURVE_RSCRIPT;
      else process.env.SIGCURVE_RSCRIPT = prevR;
    }
  });

  it('P0-SC-1: sigcurve pivot --target nested auto-recognizes biological_replicate_id and refuses flat CSV without bio-replicate column', async () => {
    const dir = makeTempDir('sigcurve-cli-pivot-nested-');
    const nestedCsv = path.join(dir, 'cytocount.csv');
    fs.writeFileSync(
      nestedCsv,
      [
        'condition,biological_replicate_id,count',
        'Ctrl,M1,100',
        'Ctrl,M1,102',
        'Ctrl,M2,110',
        'Ctrl,M2,112',
        'Ctrl,M3,95',
        'Ctrl,M3,98',
        'Ctrl,M4,104',
        'Ctrl,M4,106',
        'Drug,M5,150',
        'Drug,M5,154',
        'Drug,M6,160',
        'Drug,M6,162',
        'Drug,M7,145',
        'Drug,M7,148',
        'Drug,M8,155',
        'Drug,M8,158',
      ].join('\n'),
    );
    const outNested = path.join(dir, 'nested.sigcurve.json');
    const okRes = await execCli(['pivot', nestedCsv, '--target', 'nested', '--out', outNested, '--json']);
    expect(okRes.code).toBe(EXIT_OK);
    const ws = JSON.parse(fs.readFileSync(outNested, 'utf8'));
    expect(ws.tables[0].kind).toBe('nested');
    expect(ws.tables[0].groups[0].replicates).toHaveLength(4);
    expect(ws.tables[0].groups[1].replicates).toHaveLength(4);

    // Refuses --target nested when no biological replicate column exists
    const flatCsv = path.join(dir, 'flat.csv');
    fs.writeFileSync(flatCsv, 'condition,count\nCtrl,100\nCtrl,105\nDrug,150\nDrug,160\n');
    await expect(
      execCli(['pivot', flatCsv, '--target', 'nested', '--out', path.join(dir, 'bad.sigcurve.json'), '--json']),
    ).rejects.toMatchObject({
      exitCode: EXIT_USAGE,
      message: expect.stringMatching(/biological replicate/i),
    });
  });

  it('SC-P1-4: installAgentConfigs deduplicates quoted, inline, dotted, and multi-line Codex TOML entries with 0600 permissions and non-clobbering backups', () => {
    const dir = makeTempDir('sigcurve-codex-toml-');
    const codexDir = path.join(dir, 'codex');
    fs.mkdirSync(codexDir, { recursive: true });
    const configPath = path.join(codexDir, 'config.toml');

    // Case 1: Double-quoted [mcp_servers."sigcurve"] with multi-line array + sibling server
    fs.writeFileSync(
      configPath,
      [
        'model = "gpt-5-codex"',
        '',
        '[mcp_servers."sigcurve"]',
        'command = "old-node"',
        'args = [',
        '  "/stale/entry.js",',
        '  "--flag [not-a-header]"',
        ']',
        '',
        '[mcp_servers."other-tool"]',
        'command = "npx"',
        'args = ["other-mcp"]',
        '',
      ].join('\n'),
      'utf8',
    );

    const res1 = installAgentConfigs({
      targets: ['codex'],
      configDir: dir,
    });
    expect(res1[0]!.action).toBe('updated');
    expect(res1[0]!.backupPath).toBeTruthy();

    const toml1 = fs.readFileSync(configPath, 'utf8');
    // Must contain only ONE sigcurve table header, and preserve [mcp_servers."other-tool"]
    const sigcurveHeaders1 = toml1.match(/^\[mcp_servers\.(?:"sigcurve"|'sigcurve'|sigcurve)\]/gm) ?? [];
    expect(sigcurveHeaders1).toHaveLength(1);
    expect(toml1).not.toContain('old-node');
    expect(toml1).not.toContain('/stale/entry.js');
    expect(toml1).toContain('[mcp_servers."other-tool"]');
    expect(toml1).toContain('command = "sigcurve-mcp"');
    if (process.platform !== 'win32') {
      expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
      expect(fs.statSync(res1[0]!.backupPath!).mode & 0o777).toBe(0o600);
    }

    // Case 2: Inline table under [mcp_servers] + single-quoted subtable -> repeat install creates distinct backup
    fs.writeFileSync(
      configPath,
      [
        '[mcp_servers]',
        'sigcurve = { command = "inline-old", args = ["--old"] }',
        'keep_me = { command = "keep", args = [] }',
        '',
        "[mcp_servers.'sigcurve'.env]",
        'OLD_ENV = "1"',
        '',
      ].join('\n'),
      'utf8',
    );
    const res2 = installAgentConfigs({
      targets: ['codex'],
      configDir: dir,
    });
    expect(res2[0]!.backupPath).toBeTruthy();
    expect(res2[0]!.backupPath).not.toBe(res1[0]!.backupPath);
    expect(fs.existsSync(res1[0]!.backupPath!)).toBe(true);
    expect(fs.existsSync(res2[0]!.backupPath!)).toBe(true);

    const toml2 = fs.readFileSync(configPath, 'utf8');
    const sigcurveHeaders2 = toml2.match(/^\[mcp_servers\.(?:"sigcurve"|'sigcurve'|sigcurve)\]/gm) ?? [];
    expect(sigcurveHeaders2).toHaveLength(1);
    expect(toml2).not.toContain('inline-old');
    expect(toml2).not.toContain('OLD_ENV');
    expect(toml2).toContain('keep_me = { command = "keep", args = [] }');
    expect(toml2).toContain('command = "sigcurve-mcp"');

    // Case 3: Symlink target MUST be refused
    const victim = path.join(dir, 'victim.toml');
    fs.writeFileSync(victim, 'secret = true\n', 'utf8');
    fs.unlinkSync(configPath);
    fs.symlinkSync(victim, configPath);
    expect(() =>
      installAgentConfigs({
        targets: ['codex'],
        configDir: dir,
      }),
    ).toThrow(/symbolic link|symlink/i);
    expect(fs.readFileSync(victim, 'utf8')).toBe('secret = true\n');
  });
});
