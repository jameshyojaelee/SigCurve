import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  parseRfc4180,
  SAMPLE_INSTRUMENT_FILES,
  SAMPLE_LIGHTCYCLER_CSV,
  SAMPLE_SEAHORSE_CSV,
  SAMPLE_TAPESTATION_TRACE_CSV,
  SAMPLE_TAPESTATION_XML,
  writeXlsxWorkbook,
  type InstrumentId,
} from '@sigcurve/stat-data';
import {
  ALL_SIGCURVE_TOOL_NAMES,
  CanvasWsBridge,
  createWsBridgeOrRelay,
  hasDuplicateHostHeader,
  hasDuplicateOriginHeader,
  isAllowedHost,
  isAllowedOrigin,
  MCP_PROMPT_DEFINITIONS,
  MCP_PROTOCOL_VERSION,
  MCP_RESOURCE_DEFINITIONS,
  pushWsBridgeEvent,
  resolveSafeWorkspacePath,
  SIGCURVE_TOOL_DEFINITIONS,
  SigCurveMcpEngine,
  startHttpMcpServer,
  startStdioMcpServer,
  verifyBearerToken,
  type RunningHttpMcpServer,
  type WsBridgeMessage,
} from '../src/index.js';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

function makeTempDir(prefix = 'sigcurve-mcp-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn().catch(() => {});
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function rawHttpRequest(port: number, raw: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    const chunks: Buffer[] = [];
    sock.on('connect', () => sock.write(raw));
    sock.on('data', (c) => chunks.push(c));
    sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    sock.on('error', reject);
    setTimeout(() => {
      sock.destroy();
      resolve(Buffer.concat(chunks).toString('utf8'));
    }, 1500);
  });
}

function httpPostJson(
  port: number,
  urlPath: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: urlPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

describe('@sigcurve/mcp-server security guards', () => {
  it('enforces strict Origin, Host, duplicate header, and Bearer token checks', () => {
    expect(isAllowedOrigin(undefined)).toBe(true);
    expect(isAllowedOrigin('tauri://localhost')).toBe(true);
    expect(isAllowedOrigin('http://tauri.localhost')).toBe(true);
    expect(isAllowedOrigin('https://tauri.localhost')).toBe(true);

    // Wildcard localhost ports must be rejected by default, and accepted only if explicitly configured
    expect(isAllowedOrigin('http://localhost')).toBe(false);
    expect(isAllowedOrigin('http://localhost:5173')).toBe(false);
    expect(isAllowedOrigin('http://127.0.0.1:47841')).toBe(false);
    expect(isAllowedOrigin('http://localhost:5173', ['http://localhost:5173'])).toBe(true);
    expect(isAllowedOrigin('http://localhost:9999', ['http://localhost:5173'])).toBe(false);

    for (const bad of [
      '',
      'null',
      'http://localhost.evil.com',
      'http://127.0.0.1.evil.com:5173',
      'https://evil.example',
      'http://localhost:5173/path',
      'http://localhost@evil.com',
      'http://localhost:0',
      'http://localhost:5173, http://evil.com',
    ]) {
      expect(isAllowedOrigin(bad)).toBe(false);
    }
    expect(isAllowedOrigin(['tauri://localhost', 'https://evil.example'])).toBe(false);

    expect(isAllowedHost('127.0.0.1:47842', 47842)).toBe(true);
    expect(isAllowedHost('localhost:47842', 47842)).toBe(true);
    expect(isAllowedHost('[::1]:47842', 47842)).toBe(true);
    expect(isAllowedHost('evil.example:47842', 47842)).toBe(false);
    expect(isAllowedHost('127.0.0.1:9999', 47842)).toBe(false);

    expect(hasDuplicateOriginHeader(['Origin', 'http://localhost:5173', 'origin', 'https://evil.com'])).toBe(true);
    expect(hasDuplicateHostHeader(['Host', '127.0.0.1:47842', 'host', 'evil.com'])).toBe(true);

    expect(verifyBearerToken(undefined, undefined)).toBe(true);
    expect(verifyBearerToken('Bearer secret-123', 'secret-123')).toBe(true);
    expect(verifyBearerToken('Bearer wrong', 'secret-123')).toBe(false);
    expect(verifyBearerToken('Bearer ', '')).toBe(false);
  });

  it('blocks path traversal and symlink escapes in resolveSafeWorkspacePath', () => {
    const root = makeTempDir('sigcurve-sec-root-');
    const outside = makeTempDir('sigcurve-sec-out-');
    const secretFile = path.join(outside, 'secret.txt');
    fs.writeFileSync(secretFile, 'secret');

    const safe = resolveSafeWorkspacePath(root, 'nested/study.sigcurve.json');
    expect(safe.startsWith(fs.realpathSync(root))).toBe(true);

    expect(() => resolveSafeWorkspacePath(root, '../secret.txt')).toThrow(/traversal/i);
    expect(() => resolveSafeWorkspacePath(root, secretFile)).toThrow(/traversal/i);
    expect(() => resolveSafeWorkspacePath(root, 'bad\0file.json')).toThrow(/invalid/i);

    if (process.platform !== 'win32') {
      const linkPath = path.join(root, 'escape.json');
      fs.symlinkSync(secretFile, linkPath);
      expect(() => resolveSafeWorkspacePath(root, 'escape.json')).toThrow(/symlink/i);

      const dangling = path.join(root, 'dangling.json');
      fs.symlinkSync(path.join(outside, 'nonexistent.json'), dangling);
      expect(() => resolveSafeWorkspacePath(root, 'dangling.json')).toThrow(/dangling/i);
    }
  });
});

describe('@sigcurve/mcp-server STDIO, 37 tools, multimodal PNG, resources & prompts', () => {
  it('registers exact 37 annotated tools, 10 resources, and 7 prompts over STDIO', async () => {
    const root = makeTempDir();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    startStdioMcpServer({
      workspaceRoot: root,
      input: stdin,
      output: stdout,
      preloadStarterFixture: true,
      privacyTier: 'open_local_default',
    });

    const lines: string[] = [];
    stdout.on('data', (chunk: Buffer) => {
      for (const l of chunk.toString('utf8').split('\n')) {
        if (l.trim()) lines.push(l);
      }
    });

    const rpc = async (req: Record<string, unknown>) => {
      const prevLen = lines.length;
      stdin.write(JSON.stringify(req) + '\n');
      const deadline = Date.now() + 3000;
      while (lines.length <= prevLen && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15));
      }
      return JSON.parse(lines[lines.length - 1]!);
    };

    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(init.result.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(init.result.serverInfo.name).toBe('sigcurve-mcp');

    const toolsResp = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(toolsResp.result.tools).toHaveLength(37);
    expect(ALL_SIGCURVE_TOOL_NAMES).toHaveLength(37);
    expect(ALL_SIGCURVE_TOOL_NAMES).toEqual(
      expect.arrayContaining([
        'copy_graph_style',
        'clone_family_template',
        'pivot_tidy_csv',
        'export_repro_bundle',
        'apply_ai_patch',
      ]),
    );
    for (const tool of toolsResp.result.tools) {
      expect(typeof tool.annotations.readOnlyHint).toBe('boolean');
      expect(typeof tool.annotations.destructiveHint).toBe('boolean');
      expect(typeof tool.annotations.idempotentHint).toBe('boolean');
      expect(typeof tool.annotations.openWorldHint).toBe('boolean');
    }

    const resList = await rpc({ jsonrpc: '2.0', id: 3, method: 'resources/list' });
    expect(resList.result.resources).toHaveLength(10);
    for (const def of MCP_RESOURCE_DEFINITIONS) {
      const readResp = await rpc({
        jsonrpc: '2.0',
        id: `res-${def.uri}`,
        method: 'resources/read',
        params: { uri: def.uri },
      });
      expect(readResp.error).toBeUndefined();
      expect(readResp.result.contents[0].mimeType).toBe('application/json');
      expect(() => JSON.parse(readResp.result.contents[0].text)).not.toThrow();
    }

    const promptList = await rpc({ jsonrpc: '2.0', id: 4, method: 'prompts/list' });
    expect(promptList.result.prompts).toHaveLength(7);
    for (const def of MCP_PROMPT_DEFINITIONS) {
      const got = await rpc({
        jsonrpc: '2.0',
        id: `prompt-${def.name}`,
        method: 'prompts/get',
        params: { name: def.name, arguments: { filePath: 'demo.pzfx' } },
      });
      expect(got.error).toBeUndefined();
      expect(got.result.messages.length).toBeGreaterThan(0);
    }

    // Call render_plot over STDIO and verify native multimodal PNG magic bytes
    const plotResp = await rpc({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'render_plot', arguments: { dpi: 100 } },
    });
    expect(plotResp.result.isError).toBeUndefined();
    const imgBlock = plotResp.result.content.find((c: { type: string }) => c.type === 'image');
    expect(imgBlock).toBeDefined();
    expect(imgBlock.mimeType).toBe('image/png');
    const pngBuf = Buffer.from(imgBlock.data, 'base64');
    expect(pngBuf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  });

  it('executes core scientific tools, codec I/O, code ejection, self-test, and Notion export', async () => {
    const root = makeTempDir();
    const engine = new SigCurveMcpEngine({
      workspaceRoot: root,
      preloadStarterFixture: true,
      privacyTier: 'open_local_default',
    });

    const info = await engine.executeTool('workspace_info', { includeResults: true });
    expect(info.isError).toBeUndefined();

    const fit = await engine.executeTool('fit_curve', {
      equationId: 'log_inhibitor_4pl',
      ciMethod: 'profile_likelihood',
    });
    expect(fit.isError).toBeUndefined();

    const cmp = await engine.executeTool('compare_models', {
      nullEquationId: 'log_inhibitor_3pl',
      altEquationId: 'log_inhibitor_4pl',
    });
    expect(cmp.isError).toBeUndefined();

    const interp = await engine.executeTool('interpolate_unknowns', {
      direction: 'x_from_y',
      values: [50],
    });
    expect(interp.isError).toBeUndefined();

    const expSvg = await engine.executeTool('export_figure', {
      filePath: 'figures/fig1.svg',
      format: 'svg',
    });
    expect(expSvg.isError).toBeUndefined();
    expect(fs.readFileSync(path.join(root, 'figures/fig1.svg'), 'utf8')).toContain('<svg');

    // Path traversal blocked cleanly
    const badExp = await engine.executeTool('export_figure', {
      filePath: '../escape.svg',
      format: 'svg',
    });
    expect(badExp.isError).toBe(true);

    // Export and re-import .pzfx
    const expPzfx = await engine.executeTool('export_file', { filePath: 'out.pzfx' });
    expect(expPzfx.isError).toBeUndefined();
    const impPzfx = await engine.executeTool('import_file', { filePath: 'out.pzfx' });
    expect(impPzfx.isError).toBeUndefined();

    // Eject R & Python + generate methods + self-test + Notion offline export
    const ejected = await engine.executeTool('eject_code', { language: 'both' });
    const ejectedObj = JSON.parse(String(ejected.content[0]!.text));
    expect(ejectedObj.r).toContain('ggplot');
    expect(ejectedObj.python).toContain('matplotlib');

    const methods = await engine.executeTool('generate_methods', {});
    expect(methods.isError).toBeUndefined();

    const selfTest = await engine.executeTool('run_self_test', {});
    const stObj = JSON.parse(String(selfTest.content[0]!.text));
    expect(stObj.passed).toBe(true);

    const notion = await engine.executeTool('notion_publish', { mode: 'export' });
    const notionObj = JSON.parse(String(notion.content[0]!.text));
    expect(notionObj.markdown).toContain('# ');
  });

  it('executes remaining table, transform, statistics, survival, ROC, PCA, plot, and layout tools', async () => {
    const root = makeTempDir();
    const engine = new SigCurveMcpEngine({
      workspaceRoot: root,
      preloadStarterFixture: true,
      privacyTier: 'open_local_default',
    });

    // 1. create_table (column) + update_cells + toggle_exclusion
    const createdCol = await engine.executeTool('create_table', {
      id: 'tbl-col-test',
      name: 'Cytokine Panel',
      kind: 'column',
      columns: [
        { id: 'c-ctrl', name: 'Vehicle', values: [10.1, 11.4, 9.8, 10.6, 10.2, 11.0] },
        { id: 'c-trt', name: 'Drug A', values: [18.5, 19.2, 17.8, 20.1, 18.9, 19.6] },
        { id: 'c-high', name: 'Drug B', values: [25.2, 26.4, 24.8, 27.0, 25.9, 85.0] },
      ],
    });
    expect(createdCol.isError).toBeUndefined();

    const upd = await engine.executeTool('update_cells', {
      tableId: 'tbl-col-test',
      updates: [{ columnId: 'c-ctrl', rowIndex: 0, value: 10.3 }],
    });
    expect(upd.isError).toBeUndefined();

    const excl = await engine.executeTool('toggle_exclusion', {
      tableId: 'tbl-col-test',
      columnId: 'c-high',
      rowIndex: 5,
      active: true,
      source: 'manual',
      reason: 'Known contaminated well',
    });
    expect(excl.isError).toBeUndefined();

    // 2. apply_transform
    const tr = await engine.executeTool('apply_transform', {
      id: 'tr-norm',
      name: 'Normalized Dose Response',
      sourceId: engine.getWorkspace().tables[0]!.id,
      steps: [{ kind: 'normalize_0_100', mode: 'min_max' }],
    });
    expect(tr.isError).toBeUndefined();

    // 3. run_descriptive, check_assumptions, detect_outliers, run_hypothesis_test, run_anova_reml
    const desc = await engine.executeTool('run_descriptive', { sourceId: 'tbl-col-test' });
    expect(desc.isError).toBeUndefined();

    const assump = await engine.executeTool('check_assumptions', { sourceId: 'tbl-col-test' });
    expect(assump.isError).toBeUndefined();

    const outl = await engine.executeTool('detect_outliers', {
      sourceId: 'tbl-col-test',
      method: 'rout',
      qPercent: 1,
    });
    expect(outl.isError).toBeUndefined();

    const htest = await engine.executeTool('run_hypothesis_test', {
      sourceId: 'tbl-col-test',
      kind: 'two_sample_test',
      method: 'welch_t',
      groupAId: 'c-ctrl',
      groupBId: 'c-trt',
    });
    expect(htest.isError).toBeUndefined();

    const anova = await engine.executeTool('run_anova_reml', {
      sourceId: 'tbl-col-test',
      kind: 'one_way_anova',
      method: 'ordinary',
      postHoc: { method: 'tukey', alpha: 0.05 },
    });
    expect(anova.isError).toBeUndefined();

    // 4. run_roc + run_correlation_pca
    const roc = await engine.executeTool('run_roc', {
      sourceId: 'tbl-col-test',
      controlColumnId: 'c-ctrl',
      caseColumnId: 'c-trt',
    });
    expect(roc.isError).toBeUndefined();

    const corr = await engine.executeTool('run_correlation_pca', {
      sourceId: 'tbl-col-test',
      kind: 'correlation',
      method: 'pearson',
    });
    expect(corr.isError).toBeUndefined();

    const pca = await engine.executeTool('run_correlation_pca', {
      sourceId: 'tbl-col-test',
      kind: 'pca',
      standardize: true,
    });
    expect(pca.isError).toBeUndefined();

    // 5. Survival table + run_survival
    const survTbl = await engine.executeTool('create_table', {
      id: 'tbl-surv-test',
      name: 'Xenograft Survival',
      kind: 'survival',
      arms: [
        {
          id: 'arm-ctrl',
          name: 'Control',
          observations: [
            { time: 10, event: 1 },
            { time: 14, event: 1 },
            { time: 18, event: 1 },
            { time: 22, event: 0 },
            { time: 25, event: 1 },
          ],
        },
        {
          id: 'arm-trt',
          name: 'Treated',
          observations: [
            { time: 20, event: 1 },
            { time: 28, event: 0 },
            { time: 35, event: 1 },
            { time: 42, event: 0 },
            { time: 50, event: 0 },
          ],
        },
      ],
    });
    expect(survTbl.isError).toBeUndefined();
    const surv = await engine.executeTool('run_survival', { sourceId: 'tbl-surv-test' });
    expect(surv.isError).toBeUndefined();

    // 6. configure_plot + compose_layout + render_plot(layoutId)
    const cfgPlot = await engine.executeTool('configure_plot', {
      id: 'plot-col-1',
      sourceId: 'tbl-col-test',
      title: 'Cytokine Response',
      kind: 'column_beeswarm',
      journalPreset: 'nature-1col',
    });
    expect(cfgPlot.isError).toBeUndefined();

    const lay = await engine.executeTool('compose_layout', {
      id: 'layout-fig1',
      name: 'Figure 1',
      journalPreset: 'nature-2col',
      plotIds: [engine.getWorkspace().plots[0]!.id, 'plot-col-1'],
    });
    expect(lay.isError).toBeUndefined();

    const layRender = await engine.executeTool('render_plot', {
      layoutId: 'layout-fig1',
      dpi: 96,
    });
    expect(layRender.isError).toBeUndefined();
    const pngBlock = layRender.content.find((c) => c.type === 'image');
    expect(pngBlock?.mimeType).toBe('image/png');
  });

  it('executes agentic tools, multi-ELN exports, Notion DB row publish/import, and broadcasts agent_activity over WS', async () => {
    const root = makeTempDir();
    const broadcasted: WsBridgeMessage[] = [];
    const mockBridge = {
      broadcast(msg: WsBridgeMessage): number {
        broadcasted.push(msg);
        return 1;
      },
    };

    const notionCalls: Array<{ url: string; method: string }> = [];
    const mockNotionFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      notionCalls.push({ url, method });
      if (url.endsWith('/v1/file_uploads')) {
        return new Response(JSON.stringify({ id: 'fu-test-123' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/v1/file_uploads/') && url.endsWith('/send')) {
        return new Response(JSON.stringify({ id: 'fu-test-123', status: 'uploaded' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/v1/pages')) {
        return new Response(
          JSON.stringify({
            id: 'page-db-row-99',
            url: 'https://www.notion.so/page-db-row-99',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const engine = new SigCurveMcpEngine({
      workspaceRoot: root,
      wsBridge: mockBridge,
      notionFetch: mockNotionFetch,
      preloadStarterFixture: true,
      privacyTier: 'open_local_default',
    });

    // 1. notion_import (Markdown pipe-table + Database Query JSON)
    const mdImport = await engine.executeTool('notion_import', {
      tableName: 'Notion Cytokine Table',
      input: [
        '| Sample | Vehicle | Compound X |',
        '| --- | --- | --- |',
        '| R1 | 10.2 | 21.5 |',
        '| R2 | 11.1 | 22.8 |',
        '| R3 | 9.8 | 20.4 |',
        '| R4 | 10.6 | 23.1 |',
        '| R5 | 10.9 | 21.9 |',
      ].join('\n'),
    });
    expect(mdImport.isError).toBeUndefined();
    const mdObj = JSON.parse(String(mdImport.content[0]!.text));
    expect(mdObj.ok).toBe(true);
    expect(mdObj.kind).toBe('column');

    const dbQueryImport = await engine.executeTool('notion_import', {
      tableName: 'Notion DB Query',
      input: {
        results: [
          {
            properties: {
              Name: { type: 'title', title: [{ plain_text: 'Run 1' }] },
              Group: { type: 'select', select: { name: 'Control' } },
              Response: { type: 'number', number: 12.4 },
            },
          },
          {
            properties: {
              Name: { type: 'title', title: [{ plain_text: 'Run 2' }] },
              Group: { type: 'select', select: { name: 'Treated' } },
              Response: { type: 'number', number: 24.8 },
            },
          },
        ],
      },
    });
    expect(dbQueryImport.isError).toBeUndefined();

    // Traversal blocked in notion_import filePath
    const badNotionImport = await engine.executeTool('notion_import', {
      filePath: '../escape.md',
    });
    expect(badNotionImport.isError).toBe(true);

    // 2. auto_analyze_study -> applies to workspace + emits workspace:update with agentAction & agent_activity
    const autoRes = await engine.executeTool('auto_analyze_study', {
      tableId: mdObj.tableId,
      apply: true,
    });
    expect(autoRes.isError).toBeUndefined();
    const autoJson = JSON.parse(String(autoRes.content[0]!.text));
    expect(autoJson.ok).toBe(true);
    expect(autoJson.applied).toBe(true);
    expect(autoJson.headlineSummary.length).toBeGreaterThan(5);
    expect(
      broadcasted.some(
        (m) =>
          m.type === 'workspace:update' &&
          (m.payload as Record<string, unknown>)?.agentAction === 'auto_analyze_study',
      ),
    ).toBe(true);
    expect(
      broadcasted.some(
        (m) =>
          m.type === 'agent_activity' &&
          (m.payload as Record<string, unknown>)?.tool === 'auto_analyze_study',
      ),
    ).toBe(true);

    // 3. Inject an intentional bar_only + non-CVD palette plot, then run audit_peer_review + critique_and_fix_figure
    const cfgBadPlot = await engine.executeTool('configure_plot', {
      id: 'plot-needs-fix',
      sourceId: mdObj.tableId,
      title: 'Flawed Bar Plot',
      kind: 'column',
      representation: 'bar_only',
      palette: 'prism_classic',
    });
    expect(cfgBadPlot.isError).toBeUndefined();

    const auditDry = await engine.executeTool('audit_peer_review', { applySafeFixes: false });
    expect(auditDry.isError).toBeUndefined();
    const auditDryJson = JSON.parse(String(auditDry.content[0]!.text));
    expect(auditDryJson.audit.score).toBeLessThan(100);
    expect(auditDryJson.audit.issues.length).toBeGreaterThan(0);

    const critiqueRes = await engine.executeTool('critique_and_fix_figure', {
      plotId: 'plot-needs-fix',
      applyFixes: true,
      includeVisualConfirmation: true,
      dpi: 96,
    });
    expect(critiqueRes.isError).toBeUndefined();
    const pngBlocks = critiqueRes.content.filter((c) => c.type === 'image');
    expect(pngBlocks).toHaveLength(2); // before + after multimodal PNG visual confirmation
    for (const img of pngBlocks) {
      expect(img.mimeType).toBe('image/png');
      const buf = Buffer.from(String(img.data), 'base64');
      expect(buf.subarray(0, 8)).toEqual(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
    }
    const critiqueText = critiqueRes.content.find((c) => c.type === 'text');
    const critiqueJson = JSON.parse(String(critiqueText?.text));
    expect(critiqueJson.appliedFixes).toBe(true);
    expect(critiqueJson.afterScore).toBeGreaterThanOrEqual(critiqueJson.beforeScore);

    const auditFix = await engine.executeTool('audit_peer_review', { applySafeFixes: true });
    expect(auditFix.isError).toBeUndefined();
    const auditFixJson = JSON.parse(String(auditFix.content[0]!.text));
    expect(auditFixJson.afterScore).toBeGreaterThanOrEqual(auditFixJson.beforeScore);

    // 4. eln_export across all 8 formats + RO-Crate ZIP magic bytes + traversal block
    for (const fmt of [
      'notion',
      'obsidian',
      'benchling',
      'elabftw',
      'ro-crate-eln',
      'quarto',
      'jupyter',
      'latex',
    ] as const) {
      const expRes = await engine.executeTool('eln_export', { format: fmt });
      expect(expRes.isError, `eln_export failed for ${fmt}`).toBeUndefined();
      const expObj = JSON.parse(String(expRes.content[0]!.text));
      expect(expObj.ok).toBe(true);
      if (fmt === 'ro-crate-eln') {
        const zipBuf = Buffer.from(String(expObj.bytesBase64), 'base64');
        expect(zipBuf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
      }
    }

    const elnFileRes = await engine.executeTool('eln_export', {
      format: 'ro-crate-eln',
      outPath: 'exports/study.eln',
    });
    expect(elnFileRes.isError).toBeUndefined();
    const elnDisk = fs.readFileSync(path.join(root, 'exports/study.eln'));
    expect(elnDisk.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    const badElnPath = await engine.executeTool('eln_export', {
      format: 'obsidian',
      outPath: '../escape.md',
    });
    expect(badElnPath.isError).toBe(true);

    // 5. notion_publish_database_row (dryRun + live mocked fetch with PNG uploads)
    const dbId = '0123456789abcdef0123456789abcdef';
    const dryDb = await engine.executeTool('notion_publish_database_row', {
      databaseId: dbId,
      dryRun: true,
    });
    expect(dryDb.isError).toBeUndefined();
    const dryDbJson = JSON.parse(String(dryDb.content[0]!.text));
    expect(dryDbJson.dryRun).toBe(true);
    expect(dryDbJson.propertiesPreview.assayType).toBeTruthy();

    const prevToken = process.env.NOTION_TOKEN;
    process.env.NOTION_TOKEN = 'ntn_mock_secret_token';
    try {
      const liveDb = await engine.executeTool('notion_publish_database_row', {
        databaseId: dbId,
        includePlots: true,
      });
      expect(liveDb.isError).toBeUndefined();
      const liveDbJson = JSON.parse(String(liveDb.content[0]!.text));
      expect(liveDbJson.ok).toBe(true);
      expect(liveDbJson.pageId).toBe('page-db-row-99');
      expect(liveDbJson.uploadedFileIds.length).toBeGreaterThan(0);
      expect(notionCalls.some((c) => c.url.endsWith('/v1/pages') && c.method === 'POST')).toBe(true);
    } finally {
      if (prevToken === undefined) delete process.env.NOTION_TOKEN;
      else process.env.NOTION_TOKEN = prevToken;
    }

    // 6. Verify agent_activity events have required { tool, summary, timestamp } fields
    const activityEvents = broadcasted.filter((m) => m.type === 'agent_activity');
    expect(activityEvents.length).toBeGreaterThanOrEqual(4);
    for (const ev of activityEvents) {
      const p = ev.payload as Record<string, unknown>;
      expect(typeof p.tool).toBe('string');
      expect(typeof p.summary).toBe('string');
      expect(typeof p.timestamp).toBe('string');
    }
  });

  it('executes Style Copy copy_graph_style, clone_family_template, pivot_tidy_csv, export_repro_bundle, and apply_ai_patch with security guards', async () => {
    // Legal hygiene: ensure tool metadata uses "Style Copy" and zero occurrences of "Prism Magic"
    const copyStyleDef = SIGCURVE_TOOL_DEFINITIONS.find((t) => t.name === 'copy_graph_style');
    expect(copyStyleDef?.description).toContain('Style Copy');
    for (const def of SIGCURVE_TOOL_DEFINITIONS) {
      expect(def.description.toLowerCase()).not.toContain('prism magic');
    }

    const root = makeTempDir('sigcurve-mcp-v2-');
    const broadcasted: WsBridgeMessage[] = [];
    const mockBridge = {
      broadcast(msg: WsBridgeMessage): number {
        broadcasted.push(msg);
        return 1;
      },
    };
    const engine = new SigCurveMcpEngine({
      workspaceRoot: root,
      wsBridge: mockBridge,
      preloadStarterFixture: true,
      privacyTier: 'open_local_default',
    });

    // 1. clone_family_template (with data & with clearData: true)
    const srcTableId = engine.getWorkspace().tables[0]!.id;
    const cloneWithData = await engine.executeTool('clone_family_template', {
      tableId: srcTableId,
      newTableName: 'Plate 2 (Cloned)',
      clearData: false,
    });
    expect(cloneWithData.isError).toBeUndefined();
    const cloneJson = JSON.parse(String(cloneWithData.content[0]!.text));
    expect(cloneJson.ok).toBe(true);
    expect(cloneJson.newTableId).toBeTruthy();
    expect(cloneJson.clonedAnalysisIds.length).toBeGreaterThanOrEqual(1);
    expect(cloneJson.clonedPlotIds.length).toBeGreaterThanOrEqual(1);

    const cloneEmpty = await engine.executeTool('clone_family_template', {
      tableId: srcTableId,
      newTableName: 'Plate 3 Blank Template',
      clearData: true,
    });
    expect(cloneEmpty.isError).toBeUndefined();
    const cloneEmptyJson = JSON.parse(String(cloneEmpty.content[0]!.text));
    const blankTable = engine.getWorkspace().tables.find((t) => t.id === cloneEmptyJson.newTableId);
    expect(blankTable?.kind).toBe('xy');
    if (blankTable?.kind === 'xy') {
      expect(blankTable.series[0]!.subcolumns[0]!.every((v) => v === null)).toBe(true);
    }

    // 2. copy_graph_style (Style Copy: copy styled source plot onto target & 'all')
    const sourcePlotId = engine.getWorkspace().plots[0]!.id;
    const targetPlotId = cloneJson.clonedPlotIds[0] as string;
    const cfgSrc = await engine.executeTool('configure_plot', {
      id: sourcePlotId,
      palette: 'nature_npg',
      journalPreset: 'nature-2col',
      errorBar: 'ci95',
    });
    expect(cfgSrc.isError).toBeUndefined();

    const magicOne = await engine.executeTool('copy_graph_style', {
      sourcePlotId,
      targetPlotId,
      includeDimensions: true,
      includeAxisFormatting: true,
    });
    expect(magicOne.isError).toBeUndefined();
    const magicOneJson = JSON.parse(String(magicOne.content[0]!.text));
    expect(magicOneJson.ok).toBe(true);
    const updatedTarget = engine.getWorkspace().plots.find((p) => p.id === targetPlotId);
    expect(updatedTarget?.palette).toBe('nature_npg');
    expect(updatedTarget?.journalPreset).toBe('nature-2col');
    expect(updatedTarget?.errorBar).toBe('ci95');

    const magicAll = await engine.executeTool('copy_graph_style', {
      sourcePlotId,
      targetPlotId: 'all',
    });
    expect(magicAll.isError).toBeUndefined();
    for (const p of engine.getWorkspace().plots) {
      expect(p.palette).toBe('nature_npg');
    }

    // 3. pivot_tidy_csv (inline SuperPlot CSV -> nested, inline dose CSV -> xy, workspace filePath, traversal guard)
    const tidySuperCsv = [
      'treatment,donor,speed_um_min',
      'Vehicle,Donor1,10.2',
      'Vehicle,Donor1,11.1',
      'Vehicle,Donor2,9.8',
      'Vehicle,Donor2,10.5',
      'DrugA,Donor1,22.4',
      'DrugA,Donor1,23.1',
      'DrugA,Donor2,21.0',
      'DrugA,Donor2,22.0',
    ].join('\n');
    const pivotInline = await engine.executeTool('pivot_tidy_csv', {
      csvText: tidySuperCsv,
      tableName: 'Tidy SuperPlot Import',
    });
    expect(pivotInline.isError).toBeUndefined();
    const pivotInlineJson = JSON.parse(String(pivotInline.content[0]!.text));
    expect(pivotInlineJson.ok).toBe(true);
    expect(pivotInlineJson.kind).toBe('nested');

    const tidyDosePath = path.join(root, 'tidy-dose.csv');
    fs.writeFileSync(
      tidyDosePath,
      [
        'dose,compound,response',
        '-9,CompoundA,99.1',
        '-8,CompoundA,82.4',
        '-7,CompoundA,49.5',
        '-6,CompoundA,12.3',
        '-9,CompoundB,98.0',
        '-8,CompoundB,91.2',
        '-7,CompoundB,70.1',
        '-6,CompoundB,30.4',
      ].join('\n'),
    );
    const pivotFile = await engine.executeTool('pivot_tidy_csv', {
      filePath: 'tidy-dose.csv',
      targetKind: 'xy',
      tableName: 'Tidy Dose XY',
    });
    expect(pivotFile.isError).toBeUndefined();
    const pivotFileJson = JSON.parse(String(pivotFile.content[0]!.text));
    expect(pivotFileJson.ok).toBe(true);
    expect(pivotFileJson.kind).toBe('xy');

    const badPivotPath = await engine.executeTool('pivot_tidy_csv', {
      filePath: '../outside.csv',
    });
    expect(badPivotPath.isError).toBe(true);

    // 4. export_repro_bundle (base64 ZIP + safe filePath ZIP + path traversal rejection)
    const bundleB64 = await engine.executeTool('export_repro_bundle', {});
    expect(bundleB64.isError).toBeUndefined();
    const bundleB64Json = JSON.parse(String(bundleB64.content[0]!.text));
    expect(bundleB64Json.ok).toBe(true);
    const zipMem = Buffer.from(String(bundleB64Json.bytesBase64), 'base64');
    expect(zipMem.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(bundleB64Json.files).toEqual(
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

    const bundleFile = await engine.executeTool('export_repro_bundle', {
      outPath: 'exports/repro-study.zip',
    });
    expect(bundleFile.isError).toBeUndefined();
    const zipDisk = fs.readFileSync(path.join(root, 'exports/repro-study.zip'));
    expect(zipDisk.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    const badBundle = await engine.executeTool('export_repro_bundle', {
      outPath: '../escape.zip',
    });
    expect(badBundle.isError).toBe(true);

    // 5. apply_ai_patch (fenced Markdown rawText + structured object + unsafe op rejection)
    const fencedReply = [
      'Here is your publication formatting patch:',
      '```json',
      JSON.stringify({
        schemaVersion: 'sigcurve-patch-v1',
        summary: 'Apply Okabe-Ito Science 1-col formatting and concise title',
        actions: [
          { op: 'set_journal_preset', journalPreset: 'science-1col' },
          { op: 'set_palette', palette: 'okabe_ito' },
          { op: 'set_title', title: 'Kinase IC50 (AI Patched)' },
        ],
      }),
      '```',
    ].join('\n');
    const patchRes = await engine.executeTool('apply_ai_patch', { rawText: fencedReply });
    expect(patchRes.isError).toBeUndefined();
    const patchJson = JSON.parse(String(patchRes.content[0]!.text));
    expect(patchJson.ok).toBe(true);
    expect(patchJson.appliedActions.length).toBe(3);
    expect(engine.getWorkspace().plots[0]!.palette).toBe('okabe_ito');
    expect(engine.getWorkspace().plots[0]!.journalPreset).toBe('science-1col');

    const badPatch = await engine.executeTool('apply_ai_patch', {
      patch: {
        schemaVersion: 'sigcurve-patch-v1',
        summary: 'Evil',
        actions: [{ op: 'exec_shell', cmd: 'rm -rf /' }],
      },
    });
    expect(badPatch.isError).toBe(true);

    // Verify all 5 new tools emitted structured agent_activity broadcasts on :47841
    const activityTools = new Set(
      broadcasted
        .filter((m) => m.type === 'agent_activity')
        .map((m) => String((m.payload as Record<string, unknown>)?.tool ?? '')),
    );
    expect(activityTools).toEqual(
      expect.objectContaining({}),
    );
    for (const toolName of [
      'clone_family_template',
      'copy_graph_style',
      'pivot_tidy_csv',
      'export_repro_bundle',
      'apply_ai_patch',
    ]) {
      expect(activityTools.has(toolName), `Expected agent_activity broadcast for ${toolName}`).toBe(true);
    }
  });

  it('auto-detects and imports all 11 bench instruments + Trace/XML/LightCycler/Seahorse .xlsx via MCP import_file & renders valid publication SVGs', async () => {
    const root = makeTempDir('sigcurve-mcp-instruments-');
    const engine = new SigCurveMcpEngine({ workspaceRoot: root, privacyTier: 'open_local_default' });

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

    for (const id of allIds) {
      const sample = SAMPLE_INSTRUMENT_FILES[id];
      fs.writeFileSync(path.join(root, sample.filename), sample.content, 'utf8');

      const res = await engine.executeTool('import_file', { filePath: sample.filename });
      expect(res.isError, `import_file failed for ${id}: ${res.content[0]?.text}`).toBeUndefined();
      const json = JSON.parse(String(res.content[0]!.text));
      expect(json.detectedFormat).toBe(id);
      expect(json.instrument.instrumentId).toBe(id);
      expect(json.tableIds.length).toBeGreaterThanOrEqual(1);
      expect(json.plotIds.length).toBeGreaterThanOrEqual(1);

      const ws = engine.getWorkspace();
      if (id === 'nanodrop') {
        expect(json.layoutIds.length).toBeGreaterThanOrEqual(1);
        const purityPlot = ws.plots.find((p) => p.referenceLines.length >= 2);
        expect(purityPlot).toBeDefined();
        expect(purityPlot!.referenceLines.map((r) => r.value)).toEqual(expect.arrayContaining([1.8, 2.0]));
        const exported = await engine.executeTool('export_figure', {
          filePath: 'figures/nanodrop-purity.svg',
          plotId: purityPlot!.id,
          format: 'svg',
        });
        expect(exported.isError).toBeUndefined();
        const svg = fs.readFileSync(path.join(root, 'figures/nanodrop-purity.svg'), 'utf8');
        expect(svg).toContain('data-role="reference-line"');
        expect(svg).toContain('stroke-dasharray');
      } else if (id === 'seahorse') {
        expect(json.layoutIds.length).toBeGreaterThanOrEqual(1);
        const ocrPlot = ws.plots.find((p) => p.referenceLines.length >= 3);
        expect(ocrPlot).toBeDefined();
        const exported = await engine.executeTool('export_figure', {
          filePath: 'figures/seahorse-ocr.svg',
          plotId: ocrPlot!.id,
          format: 'svg',
        });
        expect(exported.isError).toBeUndefined();
        const svg = fs.readFileSync(path.join(root, 'figures/seahorse-ocr.svg'), 'utf8');
        expect(svg).toContain('data-role="reference-line"');
        expect(svg).toMatch(/Oligo(mycin)?/);
        const pngRes = await engine.executeTool('render_plot', {
          layoutId: json.layoutIds[0],
          dpi: 96,
        });
        expect(pngRes.isError).toBeUndefined();
        expect(pngRes.content.some((c) => c.type === 'image' && c.mimeType === 'image/png')).toBe(true);
      } else if (id === 'tapestation') {
        expect(json.layoutIds.length).toBeGreaterThanOrEqual(1);
        expect(json.instrument.autoExcludedCount).toBeGreaterThanOrEqual(1);
      } else if (id === 'qubit') {
        expect(json.instrument.autoExcludedCount).toBeGreaterThanOrEqual(1);
      } else if (id === 'biorad_cfx') {
        expect(json.instrument.autoExcludedCount).toBeGreaterThanOrEqual(1);
        expect(ws.plots.some((p) => p.referenceLines.some((r) => r.value === 1))).toBe(true);
      } else if (id === 'incucyte') {
        expect(ws.analyses.some((a) => a.spec.kind === 'nonlinear_regression')).toBe(true);
      }
    }

    // Specialized format variants + explicit instrumentId override + path traversal guard
    fs.writeFileSync(path.join(root, 'tapestation-trace.csv'), SAMPLE_TAPESTATION_TRACE_CSV, 'utf8');
    const traceRes = await engine.executeTool('import_file', {
      filePath: 'tapestation-trace.csv',
      instrumentId: 'tapestation',
    });
    expect(traceRes.isError).toBeUndefined();
    expect(JSON.parse(String(traceRes.content[0]!.text)).detectedFormat).toBe('tapestation');
    expect(engine.getWorkspace().tables[0]!.kind).toBe('xy');

    fs.writeFileSync(path.join(root, 'tapestation.xml'), SAMPLE_TAPESTATION_XML, 'utf8');
    const xmlRes = await engine.executeTool('import_file', { filePath: 'tapestation.xml' });
    expect(xmlRes.isError).toBeUndefined();
    expect(JSON.parse(String(xmlRes.content[0]!.text)).detectedFormat).toBe('tapestation');

    fs.writeFileSync(path.join(root, 'lightcycler.csv'), SAMPLE_LIGHTCYCLER_CSV, 'utf8');
    const lcRes = await engine.executeTool('import_file', { filePath: 'lightcycler.csv' });
    expect(lcRes.isError).toBeUndefined();
    expect(JSON.parse(String(lcRes.content[0]!.text)).detectedFormat).toBe('biorad_cfx');

    const csvRows = parseRfc4180(SAMPLE_SEAHORSE_CSV, ',');
    const xlsxRows = csvRows.map((row) =>
      row.map((cell) => {
        const trimmed = cell.trim();
        if (trimmed === '') return null;
        const n = Number(trimmed);
        return Number.isFinite(n) ? n : trimmed;
      }),
    );
    fs.writeFileSync(
      path.join(root, 'seahorse-rate.xlsx'),
      writeXlsxWorkbook({
        sheets: [
          { name: 'Assay Configuration', rows: [['Instrument', 'Seahorse XFe96']] },
          { name: 'Rate', rows: xlsxRows },
        ],
      }),
    );
    const xlsxRes = await engine.executeTool('import_file', { filePath: 'seahorse-rate.xlsx' });
    expect(xlsxRes.isError).toBeUndefined();
    expect(JSON.parse(String(xlsxRes.content[0]!.text)).detectedFormat).toBe('seahorse');

    const escapeRes = await engine.executeTool('import_file', { filePath: '../outside.csv' });
    expect(escapeRes.isError).toBe(true);
  });
});

describe('@sigcurve/mcp-server Streamable HTTP hardening & WS bridge relay', () => {
  it('hardens Streamable HTTP against spoofed/null/duplicate Origins, DNS rebinding, and bad tokens', async () => {
    const root = makeTempDir();
    const srv: RunningHttpMcpServer = await startHttpMcpServer({
      port: 0,
      workspaceRoot: root,
      token: 'top-secret-token',
      preloadStarterFixture: true,
      privacyTier: 'open_local_default',
    });
    cleanups.push(() => srv.close());

    // 1. Health endpoint succeeds on valid loopback Host
    const healthRaw = await rawHttpRequest(
      srv.port,
      `GET /health HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nConnection: close\r\n\r\n`,
    );
    expect(healthRaw).toContain('200 OK');
    expect(healthRaw).toContain('"server":"sigcurve-mcp"');
    expect(healthRaw).toContain(`"tools":${SIGCURVE_TOOL_DEFINITIONS.length}`);

    // 2. Spoofed Origin -> 403
    const spoofOrigin = await httpPostJson(
      srv.port,
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { Origin: 'http://localhost.evil.com', Authorization: 'Bearer top-secret-token' },
    );
    expect(spoofOrigin.status).toBe(403);

    // 3. Null Origin -> 403
    const nullOrigin = await httpPostJson(
      srv.port,
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { Origin: 'null', Authorization: 'Bearer top-secret-token' },
    );
    expect(nullOrigin.status).toBe(403);

    // 4. Duplicate Origin headers -> 403
    const dupOriginRaw = await rawHttpRequest(
      srv.port,
      `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nOrigin: http://localhost:5173\r\nOrigin: https://evil.example\r\nAuthorization: Bearer top-secret-token\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
    );
    expect(dupOriginRaw).toContain('403 Forbidden');

    // 5. DNS rebinding Host -> 403
    const rebindRaw = await rawHttpRequest(
      srv.port,
      `POST /mcp HTTP/1.1\r\nHost: evil.example:${srv.port}\r\nAuthorization: Bearer top-secret-token\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
    );
    expect(rebindRaw).toContain('403 Forbidden');

    // 6. Missing/wrong Bearer token -> 401
    const unauth = await httpPostJson(srv.port, '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(unauth.status).toBe(401);

    // 7. Wildcard localhost origin rejected by default -> 403; Tauri origin + valid initialize + session header + render_plot call -> 200
    const wildcardOrigin = await httpPostJson(
      srv.port,
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { Origin: 'http://localhost:5173', Authorization: 'Bearer top-secret-token' },
    );
    expect(wildcardOrigin.status).toBe(403);

    const initResp = await httpPostJson(
      srv.port,
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { Origin: 'tauri://localhost', Authorization: 'Bearer top-secret-token' },
    );
    expect(initResp.status).toBe(200);
    const sessionId = String(initResp.headers['mcp-session-id'] ?? '');
    expect(sessionId.length).toBeGreaterThan(8);

    const callResp = await httpPostJson(
      srv.port,
      '/mcp',
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'render_plot', arguments: { dpi: 96 } } },
      { Authorization: 'Bearer top-secret-token', 'Mcp-Session-Id': sessionId },
    );
    expect(callResp.status).toBe(200);
    const callJson = JSON.parse(callResp.body);
    expect(callJson.result.content[0].type).toBe('image');
    expect(callJson.result.content[0].mimeType).toBe('image/png');
  });

  it('auto-generates 0600 Bearer token by default on HTTP MCP unless insecureNoAuth is set', async () => {
    const root = makeTempDir();
    const tokenFile = path.join(root, 'mcp-http.token');
    const savedEnv = process.env.SIGCURVE_MCP_TOKEN;
    delete process.env.SIGCURVE_MCP_TOKEN;
    try {
      const srv = await startHttpMcpServer({
        port: 0,
        workspaceRoot: root,
        tokenFilePath: tokenFile,
      });
      cleanups.push(() => srv.close());

      expect(srv.token).toMatch(/^[0-9a-f]{64}$/);
      expect(srv.tokenPath).toBe(tokenFile);
      expect(fs.readFileSync(tokenFile, 'utf8').trim()).toBe(srv.token);
      if (process.platform !== 'win32') {
        const mode = fs.statSync(tokenFile).mode & 0o777;
        expect(mode).toBe(0o600);
      }

      const unauth = await httpPostJson(srv.port, '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' });
      expect(unauth.status).toBe(401);

      const authed = await httpPostJson(
        srv.port,
        '/mcp',
        { jsonrpc: '2.0', id: 1, method: 'ping' },
        { Authorization: `Bearer ${srv.token}` },
      );
      expect(authed.status).toBe(200);

      // Explicit insecureNoAuth opt-in allows unauthenticated access for test harnesses
      const insecureSrv = await startHttpMcpServer({
        port: 0,
        workspaceRoot: root,
        insecureNoAuth: true,
      });
      cleanups.push(() => insecureSrv.close());
      expect(insecureSrv.token).toBeUndefined();
      const openResp = await httpPostJson(insecureSrv.port, '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' });
      expect(openResp.status).toBe(200);
    } finally {
      if (savedEnv !== undefined) process.env.SIGCURVE_MCP_TOKEN = savedEnv;
    }
  });

  it('respects exclusions, constraints, custom equations, and strict validation in compare_models, interpolate_unknowns, create_table, and update_cells', async () => {
    const root = makeTempDir();
    const engine = new SigCurveMcpEngine({ workspaceRoot: root });

    // Create a clean dose-response XY table with one massive pipetting outlier (99999)
    const createRes = await engine.executeTool('create_table', {
      id: 'tbl-dr-excl',
      name: 'IC50 With Outlier',
      kind: 'xy',
      xValues: [-9, -8, -7, -6, -5, -4],
      series: [
        {
          id: 'ser-1',
          name: 'Drug A',
          subcolumns: [
            [98, 95, 78, 30, 8, 2],
            [101, 93, 99999, 28, 10, 3],
          ],
        },
      ],
    });
    expect(createRes.isError).toBeUndefined();

    // Non-destructively exclude the 99999 outlier at (ser-1, sub 1, row 2)
    const exclRes = await engine.executeTool('toggle_exclusion', {
      tableId: 'tbl-dr-excl',
      columnId: 'ser-1',
      subcolumnIndex: 1,
      rowIndex: 2,
      active: true,
      source: 'manual',
      reason: 'Pipetting bubble outlier',
    });
    expect(exclRes.isError).toBeUndefined();

    // compare_models MUST respect the active exclusion (R^2 > 0.98, not ~0.31)
    const cmpRes = await engine.executeTool('compare_models', {
      sourceId: 'tbl-dr-excl',
      seriesId: 'ser-1',
      nullEquationId: 'log_inhibitor_3pl',
      altEquationId: 'log_inhibitor_4pl',
    });
    expect(cmpRes.isError).toBeUndefined();
    const cmpJson = JSON.parse(String(cmpRes.content[0]!.text));
    expect(cmpJson.altFit.rSquared).toBeGreaterThan(0.98);

    // Missing seriesId must error explicitly (no silent [0] fallback)
    const badSeriesCmp = await engine.executeTool('compare_models', {
      sourceId: 'tbl-dr-excl',
      seriesId: 'nonexistent-series',
      nullEquationId: 'log_inhibitor_3pl',
      altEquationId: 'log_inhibitor_4pl',
    });
    expect(badSeriesCmp.isError).toBe(true);

    // Fit with custom AST equation and interpolate unknowns -> must succeed without crashing
    const customFit = await engine.executeTool('fit_curve', {
      id: 'an-custom-fit',
      sourceId: 'tbl-dr-excl',
      equationId: 'custom',
      customExpression: 'Bottom + (Top - Bottom) / (1 + 10^((x - LogIC50) * HillSlope))',
      constraints: {
        Bottom: { mode: 'fixed', value: 0 },
        Top: { mode: 'free', initialGuess: 100 },
        LogIC50: { mode: 'free', initialGuess: -6.5 },
        HillSlope: { mode: 'free', initialGuess: 1 },
      },
      saveAnalysis: true,
    });
    expect(customFit.isError).toBeUndefined();

    const interpCustom = await engine.executeTool('interpolate_unknowns', {
      analysisId: 'an-custom-fit',
      seriesId: 'ser-1',
      direction: 'x_from_y',
      values: [50],
    });
    expect(interpCustom.isError).toBeUndefined();
    const interpJson = JSON.parse(String(interpCustom.content[0]!.text));
    expect(interpJson.interpolated[0].interpolated).toBeGreaterThan(-7.5);
    expect(interpJson.interpolated[0].interpolated).toBeLessThan(-5.5);

    // Missing analysisId or seriesId in interpolate_unknowns must error explicitly
    expect(
      (
        await engine.executeTool('interpolate_unknowns', {
          analysisId: 'missing-an',
          values: [50],
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await engine.executeTool('interpolate_unknowns', {
          analysisId: 'an-custom-fit',
          seriesId: 'missing-ser',
          values: [50],
        })
      ).isError,
    ).toBe(true);

    // update_cells integer bounds check (no OOM allocation)
    expect(
      (
        await engine.executeTool('update_cells', {
          tableId: 'tbl-dr-excl',
          updates: [{ columnId: 'ser-1', subcolumnIndex: 1_000_000, rowIndex: 0, value: 1 }],
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await engine.executeTool('update_cells', {
          tableId: 'tbl-dr-excl',
          updates: [{ columnId: 'ser-1', subcolumnIndex: 0, rowIndex: -1, value: 1 }],
        })
      ).isError,
    ).toBe(true);

    // create_table DataTableSchema validation rejects corrupt table without mutating workspace
    const beforeCount = engine.getWorkspace().tables.length;
    const corruptTable = await engine.executeTool('create_table', {
      table: { id: 'corrupt-1', kind: 'column', name: 'Corrupt Missing Columns' },
    });
    expect(corruptTable.isError).toBe(true);
    expect(engine.getWorkspace().tables.length).toBe(beforeCount);

    // NaN DPI rejected on render_plot & nonexistent explicit plotId rejected
    expect((await engine.executeTool('render_plot', { dpi: 'abc' })).isError).toBe(true);
    expect((await engine.executeTool('render_plot', { plotId: 'does-not-exist-999' })).isError).toBe(true);
  });

  it('enforces WS bridge Origin/Host security and auto-relays when port is already bound', async () => {
    const received: WsBridgeMessage[] = [];
    const primary = new CanvasWsBridge({
      port: 0,
      onMessage: (msg) => received.push(msg),
    });
    const port = await primary.start();
    cleanups.push(() => primary.stop());

    // Spoofed origin rejected with 403
    const evilPush = await pushWsBridgeEvent(
      { type: 'curve:fit', payload: { test: 1 } },
      { port, origin: 'http://localhost.evil.com' },
    );
    expect(evilPush.ok).toBe(false);
    expect(evilPush.statusCode).toBe(403);

    // Null origin rejected with 403
    const nullPush = await pushWsBridgeEvent(
      { type: 'curve:fit', payload: { test: 2 } },
      { port, origin: 'null' },
    );
    expect(nullPush.ok).toBe(false);
    expect(nullPush.statusCode).toBe(403);

    // Duplicate Origin raw TCP upgrade rejected with 403
    const dupWsResp = await rawHttpRequest(
      port,
      `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: http://localhost:5173\r\nOrigin: https://evil.example\r\n\r\n`,
    );
    expect(dupWsResp).toContain('403 Forbidden');

    // createWsBridgeOrRelay refuses unauthenticated relay on EADDRINUSE (port-squat defense)
    await expect(createWsBridgeOrRelay({ port })).rejects.toThrow(/refusing unauthenticated/i);

    // createWsBridgeOrRelay falls back to client relay mode on EADDRINUSE when verified token matches
    const secondary = await createWsBridgeOrRelay({ port, authToken: primary.token });
    expect(secondary.mode).toBe('relay');
    secondary.bridge.broadcast({ type: 'workspace:update', payload: { fromRelay: true } });
    await secondary.bridge.flush?.();

    expect(received.some((m) => m.type === 'workspace:update')).toBe(true);
  });

  it('attaches methodSignature provenance to MCP analysis tools and SHA-256 certificate digest to run_self_test', async () => {
    const root = makeTempDir('sigcurve-mcp-provenance-');
    const engine = new SigCurveMcpEngine({ workspaceRoot: root, preloadStarterFixture: true });

    // 1. fit_curve returns methodSignature on top-level and inside result
    const fitRes = await engine.executeTool('fit_curve', {
      equationId: 'log_inhibitor_4pl',
      ciMethod: 'profile_likelihood',
    });
    expect(fitRes.isError).toBeUndefined();
    const fitJson = JSON.parse(String(fitRes.content[0]!.text));
    expect(fitJson.methodSignature).toBeDefined();
    expect(fitJson.result.methodSignature).toBeDefined();
    expect(typeof fitJson.methodSignature.algorithmId).toBe('string');
    expect(typeof fitJson.methodSignature.formulaSummary).toBe('string');
    expect(typeof fitJson.methodSignature.citation).toBe('string');
    expect(typeof fitJson.methodSignature.rEquivalent).toBe('string');
    expect(typeof fitJson.methodSignature.pythonEquivalent).toBe('string');
    expect(Array.isArray(fitJson.methodSignature.knownDivergences)).toBe(true);

    // 2. compare_models returns methodSignature
    const cmpRes = await engine.executeTool('compare_models', {
      nullEquationId: 'log_inhibitor_3pl',
      altEquationId: 'log_inhibitor_4pl',
    });
    expect(cmpRes.isError).toBeUndefined();
    const cmpJson = JSON.parse(String(cmpRes.content[0]!.text));
    expect(cmpJson.methodSignature?.algorithmId).toBe('nlreg_model_compare');

    // 3. Column table analyses (descriptive, assumptions, outliers, hypothesis test, ANOVA, auto_analyze_study)
    await engine.executeTool('create_table', {
      id: 'tbl-prov-col',
      name: 'Provenance Test',
      kind: 'column',
      columns: [
        { id: 'g1', name: 'Ctrl', values: [10.2, 11.1, 9.8, 10.6, 10.9, 10.4] },
        { id: 'g2', name: 'Trt', values: [16.4, 17.2, 15.9, 16.8, 17.5, 16.1] },
      ],
    });

    const descRes = await engine.executeTool('run_descriptive', { sourceId: 'tbl-prov-col' });
    expect(JSON.parse(String(descRes.content[0]!.text)).methodSignature?.algorithmId).toBe('descriptive');

    const outlRes = await engine.executeTool('detect_outliers', { sourceId: 'tbl-prov-col', method: 'rout' });
    const outlJson = JSON.parse(String(outlRes.content[0]!.text));
    expect(outlJson.methodSignature?.algorithmId).toBe('rout_outliers');
    expect(outlJson.result.methodSignature?.algorithmId).toBe('rout_outliers');

    const htestRes = await engine.executeTool('run_hypothesis_test', {
      sourceId: 'tbl-prov-col',
      kind: 'two_sample_test',
      method: 'welch_t',
      groupAId: 'g1',
      groupBId: 'g2',
    });
    const htestJson = JSON.parse(String(htestRes.content[0]!.text));
    expect(htestJson.methodSignature?.algorithmId).toBe('welch_t');
    expect(htestJson.result.methodSignature?.algorithmId).toBe('welch_t');

    const autoRes = await engine.executeTool('auto_analyze_study', {
      tableId: 'tbl-prov-col',
      apply: false,
    });
    const autoJson = JSON.parse(String(autoRes.content[0]!.text));
    expect(autoJson.methodSignature).toBeDefined();
    expect(autoJson.evaluatedResult.methodSignature).toBeDefined();

    // 4. run_self_test includes algorithmRegistryCount, certificateSchema, and deterministic 64-hex sha256
    const stRes = await engine.executeTool('run_self_test', {});
    expect(stRes.isError).toBeUndefined();
    const stJson = JSON.parse(String(stRes.content[0]!.text));
    expect(stJson.passed).toBe(true);
    expect(stJson.certificateSchema).toBe('sigcurve-validation-certificate-v1');
    expect(stJson.algorithmRegistryCount).toBeGreaterThanOrEqual(25);
    expect(stJson.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
