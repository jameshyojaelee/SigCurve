import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SigCurveMcpEngine } from '../src/server.js';
import {
  installAgentConfigs,
  mergeCodexTomlConfig,
  stripJsonCommentsAndTrailingCommas,
} from '../../cli/src/agent-configs.js';

const tempDirs: string[] = [];
function makeTempDir(prefix = 'sigcurve-mcp-privacy-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('@sigcurve/mcp-server & @sigcurve/cli Privacy & Security Hardening', () => {
  it('default summary_only privacy redacts sigcurve://workspace/current, blocks outbound Notion, prevents agent render_plot self-approval, and withholds inline raw exports', async () => {
    const root = makeTempDir();
    const secret = 'test-out-of-band-human-secret-key';
    let networkCalled = false;
    const engine = new SigCurveMcpEngine({
      workspaceRoot: root,
      humanApprovalSecret: secret,
      notionFetch: async () => {
        networkCalled = true;
        throw new Error('Network must never be invoked under summary_only');
      },
    });
    expect(engine.privacyTier).toBe('summary_only');

    await engine.executeTool('create_table', {
      id: 'tbl-secret',
      name: 'Confidential Donor Cohort',
      kind: 'column',
      columns: [
        { id: 'c1', name: 'Control', values: [42.1337, 43.9876, 41.5555] },
        { id: 'c2', name: 'Drug', values: [88.4242, 91.7777, 89.3141] },
      ],
    });
    // Attach confidential note and exclusion reason directly to verify redaction
    const ws = engine.getWorkspace();
    ws.notes = [{ id: 'n1', title: 'Private', body: 'CONFIDENTIAL_PATIENT_IDENTIFIER_XYZ99' }];
    ws.tables[0]!.exclusions.push({
      id: 'ex1',
      cellRef: { columnId: 'c1', subcolumnIndex: 0, rowIndex: 0 },
      active: true,
      source: 'manual',
      reason: 'SECRET_EXCLUSION_NOTE_ABC77',
      timestamp: '2026-12-25T00:00:00Z',
    });

    // 1. sigcurve://workspace/current is redacted under summary_only
    const resRead = await engine.handleRequestAsync({
      jsonrpc: '2.0',
      id: 1,
      method: 'resources/read',
      params: { uri: 'sigcurve://workspace/current' },
    });
    const currentText = (resRead?.result as { contents: Array<{ text: string }> }).contents[0]!.text;
    const currentObj = JSON.parse(currentText);
    expect(currentObj.redacted).toBe(true);
    expect(currentText).not.toContain('42.1337');
    expect(currentText).not.toContain('88.4242');
    expect(currentText).not.toContain('CONFIDENTIAL_PATIENT_IDENTIFIER_XYZ99');
    expect(currentText).not.toContain('SECRET_EXCLUSION_NOTE_ABC77');

    // sigcurve://workspace/provenance also strips free-text exclusion reason
    const provRead = await engine.handleRequestAsync({
      jsonrpc: '2.0',
      id: 2,
      method: 'resources/read',
      params: { uri: 'sigcurve://workspace/provenance' },
    });
    const provText = (provRead?.result as { contents: Array<{ text: string }> }).contents[0]!.text;
    expect(provText).not.toContain('SECRET_EXCLUSION_NOTE_ABC77');

    // 2. workspace_info redacts host workspaceRoot
    const infoRes = await engine.executeTool('workspace_info', {});
    const infoObj = JSON.parse(String(infoRes.content[0]!.text));
    expect(infoObj.workspaceRoot).toBe('[REDACTED_SUMMARY_ONLY]');
    expect(JSON.stringify(infoObj)).not.toContain(root);

    // 3. notion_publish and notion_publish_database_row block outbound network under summary_only
    const npRes = await engine.executeTool('notion_publish', {
      mode: 'publish',
      parentPageId: '0123456789abcdef0123456789abcdef',
    });
    expect(npRes.isError).toBe(true);
    expect(JSON.parse(String(npRes.content[0]!.text)).code).toBe('PRIVACY_TIER_CLOUD_BLOCKED');
    expect(networkCalled).toBe(false);

    const npDbRes = await engine.executeTool('notion_publish_database_row', {
      databaseId: '0123456789abcdef0123456789abcdef',
      dryRun: false,
    });
    expect(npDbRes.isError).toBe(true);
    expect(JSON.parse(String(npDbRes.content[0]!.text)).code).toBe('PRIVACY_TIER_CLOUD_BLOCKED');
    expect(networkCalled).toBe(false);

    // 4. render_plot & critique_and_fix_figure block turn-2 self-approval and unlock on HMAC token
    const r1 = await engine.executeTool('render_plot', { dpi: 96 });
    expect(r1.content.some((c) => c.type === 'image')).toBe(false);
    const r1Meta = JSON.parse(String(r1.content[0]!.text));
    expect(r1Meta.approvalHint).toBeUndefined();
    expect(r1Meta.humanApprovalRequired).toBe(true);

    const rSelfEcho = await engine.executeTool('render_plot', {
      dpi: 96,
      approvedSha256: r1Meta.sha256,
    });
    expect(rSelfEcho.content.some((c) => c.type === 'image')).toBe(false);

    const validHmac = SigCurveMcpEngine.computeHumanImageApprovalToken(r1Meta.sha256, secret);
    const rHmacApproved = await engine.executeTool('render_plot', {
      dpi: 96,
      approvedSha256: r1Meta.sha256,
      humanApprovalToken: validHmac,
    });
    expect(rHmacApproved.content.some((c) => c.type === 'image')).toBe(true);

    const critSelfEcho = await engine.executeTool('critique_and_fix_figure', {
      dpi: 96,
      approvedSha256: r1Meta.sha256,
    });
    expect(critSelfEcho.content.some((c) => c.type === 'image')).toBe(false);

    // 5. eln_export, export_repro_bundle, and eject_code omit inline raw data under summary_only
    const elnRes = await engine.executeTool('eln_export', { format: 'obsidian' });
    const elnText = String(elnRes.content[0]!.text);
    const elnObj = JSON.parse(elnText);
    expect(elnObj.inlineOmitted).toBe(true);
    expect(elnObj.text).toBeUndefined();
    expect(elnText).not.toContain('42.1337');
    expect(fs.existsSync(path.join(root, elnObj.artifactPath))).toBe(true);

    const bundleRes = await engine.executeTool('export_repro_bundle', {});
    const bundleObj = JSON.parse(String(bundleRes.content[0]!.text));
    expect(bundleObj.inlineOmitted).toBe(true);
    expect(bundleObj.bytesBase64).toBeUndefined();
    expect(fs.existsSync(path.join(root, bundleObj.artifactPath))).toBe(true);

    const ejectRes = await engine.executeTool('eject_code', { language: 'both' });
    const ejectText = String(ejectRes.content[0]!.text);
    const ejectObj = JSON.parse(ejectText);
    expect(ejectObj.rawDataRedacted).toBe(true);
    expect(ejectText).not.toContain('42.1337');
    expect(ejectText).not.toContain('88.4242');
    expect(fs.existsSync(path.join(root, ejectObj.rArtifactPath))).toBe(true);
    expect(fs.existsSync(path.join(root, ejectObj.pythonArtifactPath))).toBe(true);

    // 6. export_file CSV neutralizes leading-whitespace formula triggers by default
    await engine.executeTool('create_table', {
      id: 'tbl-csv-formula',
      name: 'Formula Export Test',
      kind: 'column',
      columns: [{ id: '  =CMD()', name: '  =CMD()', values: [1, 2] }],
    });
    const expCsv = await engine.executeTool('export_file', {
      filePath: 'safe.csv',
      tableId: 'tbl-csv-formula',
    });
    expect(expCsv.isError).toBeUndefined();
    const expCsvObj = JSON.parse(String(expCsv.content[0]!.text));
    expect(expCsvObj.path).toBe('safe.csv');
    expect(String(expCsv.content[0]!.text)).not.toContain(root);
    const exportedCsv = fs.readFileSync(path.join(root, 'safe.csv'), 'utf8');
    expect(exportedCsv).toContain("'  =CMD()");

    // 7. Explicit outPath/filePath exports redact host workspaceRoot under summary_only across
    //    export_figure, eln_export (including attachmentPaths), and export_repro_bundle
    const expFig = await engine.executeTool('export_figure', {
      format: 'svg',
      filePath: 'sub/fig.svg',
    });
    expect(expFig.isError).toBeUndefined();
    const expFigText = String(expFig.content[0]!.text);
    expect(expFigText).not.toContain(root);
    expect(JSON.parse(expFigText).path).toBe(path.join('sub', 'fig.svg'));

    const expElnOut = await engine.executeTool('eln_export', {
      format: 'obsidian',
      outPath: 'sub/out.md',
    });
    expect(expElnOut.isError).toBeUndefined();
    const expElnText = String(expElnOut.content[0]!.text);
    expect(expElnText).not.toContain(root);
    const expElnObj = JSON.parse(expElnText);
    expect(expElnObj.path).toBe(path.join('sub', 'out.md'));
    for (const att of expElnObj.attachmentPaths ?? []) {
      expect(path.isAbsolute(att)).toBe(false);
      expect(String(att)).not.toContain(root);
    }

    const expBundleOut = await engine.executeTool('export_repro_bundle', {
      outPath: 'sub/bundle.zip',
    });
    expect(expBundleOut.isError).toBeUndefined();
    const expBundleText = String(expBundleOut.content[0]!.text);
    expect(expBundleText).not.toContain(root);
    expect(JSON.parse(expBundleText).path).toBe(path.join('sub', 'bundle.zip'));
  });

  it('P0-SC2-2: apply_ai_patch enforces design.v1 pseudoreplication/n_bio>=2 guardrails and records Attempt Ledger across apply_ai_patch, detect_outliers, and compare_models', async () => {
    const root = makeTempDir();
    const engine = new SigCurveMcpEngine({ workspaceRoot: root });

    // Repro from P0-SC2-2: 1 mouse per arm x 8 technical wells (n_bio = 1) MUST be refused by apply_ai_patch(auto_analyze)
    const createdPseudorep = await engine.executeTool('create_table', {
      table: {
        id: 'tbl-pseudorep',
        name: '1 Mouse Per Arm Assay',
        kind: 'column',
        columns: [
          { id: 'ctrl', name: 'Ctrl', values: [10, 10.2, 9.9, 10.1, 10.0, 10.3, 9.8, 10.1] },
          { id: 'drug', name: 'Drug', values: [20, 20.1, 19.8, 20.2, 20.0, 19.9, 20.3, 20.1] },
        ],
        exclusions: [],
        design: {
          schemaVersion: 'design.v1',
          experimentalUnit: 'mouse',
          unitVsCondition: 'nested',
          source: 'user_confirmed',
          samples: [
            ...Array.from({ length: 8 }, (_, i) => ({
              sampleId: `c${i}`,
              unitId: 'Mouse1',
              condition: 'Ctrl',
            })),
            ...Array.from({ length: 8 }, (_, i) => ({
              sampleId: `d${i}`,
              unitId: 'Mouse2',
              condition: 'Drug',
            })),
          ],
        },
      },
    });
    expect(createdPseudorep.isError).toBeUndefined();

    const patchRefusal = await engine.executeTool('apply_ai_patch', {
      patch: {
        schemaVersion: 'sigcurve-patch-v1',
        actions: [{ op: 'auto_analyze', tableId: 'tbl-pseudorep' }],
      },
    });
    expect(patchRefusal.isError).toBe(true);
    const refusalJson = JSON.parse(String(patchRefusal.content[0]!.text));
    expect(refusalJson.status).toBe('refused');
    expect(refusalJson.executed).toBe(false);
    expect(refusalJson.code).toMatch(/^DESIGN_/);
    expect(engine.getWorkspace().analyses).toHaveLength(0);

    // Valid XY table: detect_outliers (autoExclude: false), compare_models, and apply_ai_patch(run_fit) all log to Attempt Ledger
    await engine.executeTool('create_table', {
      id: 'xy-ledger',
      name: 'Dose Curve',
      kind: 'xy',
      xScale: 'log10',
      xValues: [-9, -8, -7, -6, -5, -4],
      series: [{ id: 's1', name: 'Cmpd', subcolumns: [[99, 92, 65, 28, 8, 2]] }],
    });

    const ledgerBefore = engine.getAttemptLedger().length;
    await engine.executeTool('detect_outliers', {
      sourceId: 'xy-ledger',
      method: 'rout',
      qPercent: 0.5,
      autoExclude: false,
    });
    await engine.executeTool('detect_outliers', {
      sourceId: 'xy-ledger',
      method: 'rout',
      qPercent: 5.0,
      autoExclude: false,
    });
    expect(engine.getAttemptLedger().length).toBe(ledgerBefore + 2);

    const cmp = await engine.executeTool('compare_models', {
      sourceId: 'xy-ledger',
      nullEquationId: 'log_inhibitor_3pl',
      altEquationId: 'log_inhibitor_4pl',
    });
    expect(cmp.isError).toBeUndefined();
    expect(engine.getAttemptLedger().length).toBe(ledgerBefore + 3);

    const fitPatch = await engine.executeTool('apply_ai_patch', {
      patch: {
        schemaVersion: 'sigcurve-patch-v1',
        actions: [{ op: 'run_fit', tableId: 'xy-ledger', equationId: 'log_inhibitor_4pl' }],
      },
    });
    expect(fitPatch.isError).toBeUndefined();
    expect(engine.getAttemptLedger().length).toBe(ledgerBefore + 4);
    expect(engine.getAttemptLedger()[engine.getAttemptLedger().length - 1]!.tool).toBe(
      'apply_ai_patch',
    );
  });

  it('P0-XS-1..3 & P1-XS-2..3: installAgentConfigs enforces safe --workspace-root, JSONC comments/trailing commas, $CODEX_HOME, 4/5-quote TOML closers, and refuses top-level inline mcp_servers', () => {
    const dir = makeTempDir('sigcurve-agent-cfg-');
    const safeVault = path.join(dir, 'MyLabVault');

    // Refuses unsafe broad/sensitive roots
    for (const badRoot of ['/', os.homedir(), os.tmpdir(), '/etc', path.join(os.homedir(), '.ssh')]) {
      expect(() =>
        installAgentConfigs({
          targets: ['cursor'],
          configDir: dir,
          workspaceRoot: badRoot,
        }),
      ).toThrow(/refusing/i);
    }

    // Strips JSONC line/block comments and trailing commas while preserving URLs inside strings
    const jsonc = `{
      // Existing VS Code MCP configuration
      "servers": {
        "existing": {
          "url": "http://127.0.0.1:9999/mcp", /* keep URL intact */
        },
      },
    }`;
    const cleaned = JSON.parse(stripJsonCommentsAndTrailingCommas(jsonc));
    expect(cleaned.servers.existing.url).toBe('http://127.0.0.1:9999/mcp');

    const vscodeDir = path.join(dir, 'vscode');
    fs.mkdirSync(vscodeDir, { recursive: true });
    fs.writeFileSync(path.join(vscodeDir, 'mcp.json'), jsonc, 'utf8');
    installAgentConfigs({
      targets: ['vscode'],
      configDir: dir,
      workspaceRoot: safeVault,
    });
    const mergedVscode = JSON.parse(fs.readFileSync(path.join(vscodeDir, 'mcp.json'), 'utf8'));
    expect(mergedVscode.servers.existing.url).toBe('http://127.0.0.1:9999/mcp');
    expect(mergedVscode.servers.sigcurve.args).toContain('--workspace-root');
    expect(mergedVscode.servers.sigcurve.args).toContain(path.resolve(fs.realpathSync(dir), 'MyLabVault'));

    // Honors $CODEX_HOME when configDir is omitted
    const customCodexHome = makeTempDir('sigcurve-codex-home-');
    const prevCodexHome = process.env.CODEX_HOME;
    try {
      process.env.CODEX_HOME = customCodexHome;
      const rep = installAgentConfigs({
        targets: ['codex'],
        workspaceRoot: safeVault,
      });
      expect(fs.realpathSync(path.dirname(rep[0]!.configPath))).toBe(
        fs.realpathSync(customCodexHome),
      );
    } finally {
      if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = prevCodexHome;
    }

    // 4-quote and 5-quote TOML multiline string closers do not corrupt [mcp_servers.sigcurve] deduplication
    const trickyToml = [
      'prompt = """hello "world""""',
      'literal_prompt = \'\'\'quote at end\'\'\'\'',
      '[mcp_servers.sigcurve]',
      'command = "stale-cmd"',
      'args = []',
      '',
    ].join('\n');
    const mergedToml = mergeCodexTomlConfig(trickyToml, {
      command: '/usr/local/bin/sigcurve-mcp',
      args: ['--workspace-root', safeVault],
      workspaceRoot: safeVault,
    });
    expect(mergedToml).not.toContain('stale-cmd');
    expect(mergedToml.match(/^\[mcp_servers\.sigcurve\]/gm)).toHaveLength(1);

    // Top-level inline mcp_servers = { ... } refuses non-destructively instead of emitting invalid duplicate TOML keys
    expect(() =>
      mergeCodexTomlConfig('mcp_servers = { other = { command = "x" } }\n'),
    ).toThrow(/mcp_servers/);
  });
});
