import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { installAgentConfigs } from '../../cli/src/agent-configs.js';
import {
  CanvasWsBridge,
  createWsBridgeOrRelay,
  SIGCURVE_TOOL_DEFINITIONS,
  SigCurveMcpEngine,
  startHttpMcpServer,
  type RunningHttpMcpServer,
  type WsBridgeMessage,
} from '../src/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MCP_DIST_ENTRY = path.resolve(__dirname, '../dist/index.js');

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

function makeTempDir(prefix = 'sigcurve-osi-p0-'): string {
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

function parseToolJson(res: { content: Array<Record<string, unknown>> }) {
  const textBlock = res.content.find((c) => c.type === 'text');
  return JSON.parse(String(textBlock?.text ?? '{}'));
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

function encodeWsClientTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = 0x80 | len;
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const mask = crypto.randomBytes(4);
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i]! ^ mask[i & 3]!;
  }
  return Buffer.concat([header, mask, masked]);
}

function openWsWithAuth(
  port: number,
  opts: { bearerToken?: string; queryToken?: string; origin?: string } = {},
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.createConnection({ host: '127.0.0.1', port });
    let buf = '';
    const onData = (chunk: Buffer) => {
      buf += chunk.toString('latin1');
      if (buf.includes('\r\n\r\n')) {
        sock.off('data', onData);
        if (buf.startsWith('HTTP/1.1 101')) {
          resolve(sock);
        } else {
          sock.destroy();
          reject(new Error(`WS rejected: ${buf.split('\r\n')[0]}`));
        }
      }
    };
    sock.on('connect', () => {
      const urlPath = opts.queryToken ? `/?token=${encodeURIComponent(opts.queryToken)}` : '/';
      const lines = [
        `GET ${urlPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        `Origin: ${opts.origin ?? 'tauri://localhost'}`,
      ];
      if (opts.bearerToken) lines.push(`Authorization: Bearer ${opts.bearerToken}`);
      lines.push('', '');
      sock.write(lines.join('\r\n'));
    });
    sock.on('data', onData);
    sock.on('error', reject);
  });
}

describe('OSI Phase 0 P0 Regressions — SigCurve MCP, Security, Privacy & Design', () => {
  it('P0-SC-1: enforces additionalProperties:false on all 37 tools and rejects unknown args with UNKNOWN_ARGUMENT + did_you_mean + executed:false', async () => {
    expect(SIGCURVE_TOOL_DEFINITIONS).toHaveLength(37);
    for (const def of SIGCURVE_TOOL_DEFINITIONS) {
      expect(
        def.inputSchema.additionalProperties,
        `Tool ${def.name} must declare additionalProperties: false`,
      ).toBe(false);
    }

    const root = makeTempDir();
    const engine = new SigCurveMcpEngine({ workspaceRoot: root });
    await engine.executeTool('create_table', {
      id: 't-col',
      name: 'Two Groups',
      kind: 'column',
      columns: [
        { id: 'c1', name: 'Ctrl', values: [10, 11, 12, 10.5, 11.2] },
        { id: 'c2', name: 'Trt', values: [18, 19, 20, 18.5, 19.2] },
      ],
    });

    // Misspelled `tails` instead of `tail` MUST refuse before running the test
    const badArgRes = await engine.executeTool('run_hypothesis_test', {
      sourceId: 't-col',
      kind: 'two_sample_test',
      method: 'welch_t',
      tails: 'one_tailed_greater',
    });
    expect(badArgRes.isError).toBe(true);
    const badJson = parseToolJson(badArgRes);
    expect(badJson.code).toBe('UNKNOWN_ARGUMENT');
    expect(badJson.executed).toBe(false);
    expect(badJson.unknownArguments).toContain('tails');
    expect(badJson.did_you_mean).toContain('tail');
    expect(engine.getWorkspace().analyses).toHaveLength(0);
    expect(engine.getAttemptLedger()).toHaveLength(0);
  });

  it('P0-SC-1: defaults saveAnalysis:true, logs unsaved attempts to hash-chained Attempt Ledger, returns pseudoreplicationDiagnostics, and enforces StudyDesign', async () => {
    const root = makeTempDir();
    const engine = new SigCurveMcpEngine({ workspaceRoot: root });

    await engine.executeTool('create_table', {
      id: 't-exp',
      name: 'Cell Assay',
      kind: 'column',
      columns: [
        { id: 'ctrl', name: 'Vehicle', values: [10, 11, 10.5, 11.2, 9.8, 10.7] },
        { id: 'drug', name: 'Drug', values: [18, 19.5, 17.8, 20.1, 18.9, 19.2] },
      ],
    });

    // 1. Default saveAnalysis MUST be true
    const savedRun = await engine.executeTool('run_hypothesis_test', {
      sourceId: 't-exp',
      kind: 'two_sample_test',
      method: 'welch_t',
    });
    expect(savedRun.isError).toBeUndefined();
    const savedJson = parseToolJson(savedRun);
    expect(savedJson.analysisId).toBeTruthy();
    expect(engine.getWorkspace().analyses).toHaveLength(1);
    expect(savedJson.attemptIndex).toBe(1);
    expect(savedJson.attemptCount).toBe(1);
    expect(savedJson.attemptEntryHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Array.isArray(savedJson.pseudoreplicationDiagnostics)).toBe(true);

    // 2. Unsaved exploratory attempt (saveAnalysis: false) MUST still append to hash-chained Attempt Ledger & provenance
    const unsavedRun = await engine.executeTool('run_hypothesis_test', {
      sourceId: 't-exp',
      kind: 'two_sample_test',
      method: 'mann_whitney',
      saveAnalysis: false,
    });
    expect(unsavedRun.isError).toBeUndefined();
    const unsavedJson = parseToolJson(unsavedRun);
    expect(unsavedJson.analysisId).toBeUndefined();
    expect(unsavedJson.attemptIndex).toBe(2);
    expect(unsavedJson.attemptCount).toBe(2);
    const ledger = engine.getAttemptLedger();
    expect(ledger).toHaveLength(2);
    expect(ledger[1]!.prevHash).toBe(ledger[0]!.entryHash);
    expect(ledger[1]!.saved).toBe(false);
    expect(
      engine.getWorkspace().provenance.some((p) => p.action === 'run_analysis_adhoc'),
    ).toBe(true);

    // 3. StudyDesign with source: 'inferred_from_filename' MUST refuse inferential tests
    await engine.executeTool('create_table', {
      id: 't-unconfirmed',
      name: 'Inferred Design Table',
      kind: 'column',
      columns: [
        { id: 'c1', name: 'Ctrl', values: [10, 11, 12] },
        { id: 'c2', name: 'Trt', values: [20, 21, 22] },
      ],
      design: {
        schemaVersion: 'design.v1',
        source: 'inferred_from_filename',
        experimentalUnit: 'mouse',
        unitVsCondition: 'nested',
        samples: [
          { sampleId: 's1', unitId: 'm1', condition: 'Ctrl' },
          { sampleId: 's2', unitId: 'm2', condition: 'Trt' },
        ],
      },
    });
    const unconfirmedRefusal = await engine.executeTool('run_hypothesis_test', {
      sourceId: 't-unconfirmed',
      kind: 'two_sample_test',
      method: 'welch_t',
    });
    expect(unconfirmedRefusal.isError).toBe(true);
    const unconfJson = parseToolJson(unconfirmedRefusal);
    expect(unconfJson.code).toBe('DESIGN_UNCONFIRMED');
    expect(unconfJson.executed).toBe(false);

    // 4. Nested design where the same biological unit appears across conditions MUST refuse (DESIGN_CROSSED_CONFLICT)
    await engine.executeTool('create_table', {
      id: 't-crossed-conflict',
      name: 'Crossed Unit Declared Nested',
      kind: 'column',
      columns: [
        { id: 'c1', name: 'Ctrl', values: [10, 11, 12] },
        { id: 'c2', name: 'Trt', values: [20, 21, 22] },
      ],
      design: {
        schemaVersion: 'design.v1',
        source: 'user_confirmed',
        experimentalUnit: 'donor',
        unitVsCondition: 'nested',
        samples: [
          { sampleId: 's1', unitId: 'Donor_1', condition: 'Ctrl' },
          { sampleId: 's2', unitId: 'Donor_1', condition: 'Trt' },
        ],
      },
    });
    const conflictRefusal = await engine.executeTool('run_hypothesis_test', {
      sourceId: 't-crossed-conflict',
      kind: 'two_sample_test',
      method: 'welch_t',
    });
    expect(conflictRefusal.isError).toBe(true);
    expect(parseToolJson(conflictRefusal).code).toBe('DESIGN_CROSSED_CONFLICT');
  });

  it('P0-SC-3: requires WS upgrade token (401 without), strips token before broadcast, and blocks port-squat relay', async () => {
    const received: WsBridgeMessage[] = [];
    const bridge = new CanvasWsBridge({
      port: 0,
      onMessage: (msg) => received.push(msg),
    });
    const port = await bridge.start();
    cleanups.push(() => bridge.stop());

    // 1. No token / wrong token -> 401
    await expect(openWsWithAuth(port)).rejects.toThrow(/401/);
    await expect(openWsWithAuth(port, { bearerToken: 'forged-token' })).rejects.toThrow(/401/);
    await expect(openWsWithAuth(port, { queryToken: 'forged-token' })).rejects.toThrow(/401/);

    // 2. Valid query token connects cleanly and strips `token` field from inbound messages
    const sock = await openWsWithAuth(port, { queryToken: bridge.token });
    cleanups.push(async () => {
      sock.destroy();
    });
    sock.write(
      encodeWsClientTextFrame(
        JSON.stringify({
          type: 'workspace:update',
          token: 'leaked-secret-must-be-stripped',
          payload: { ok: true },
        }),
      ),
    );
    const deadline = Date.now() + 2000;
    while (received.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(received.length).toBeGreaterThanOrEqual(1);
    const msg = received[0] as Record<string, unknown>;
    expect(msg.type).toBe('workspace:update');
    expect('token' in msg).toBe(false);

    // 3. Port-squat defense: rogue TCP server occupying a port MUST cause createWsBridgeOrRelay to refuse
    const rogue = net.createServer((s) => {
      s.on('data', () => {
        // Pretends to accept upgrade or hangs/rejects
        s.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      });
    });
    await new Promise<void>((resolve) => rogue.listen(0, '127.0.0.1', () => resolve()));
    const roguePort = (rogue.address() as net.AddressInfo).port;
    cleanups.push(
      () => new Promise<void>((resolve) => rogue.close(() => resolve())),
    );
    await expect(
      createWsBridgeOrRelay({ port: roguePort, authToken: 'my-secret-token' }),
    ).rejects.toThrow(/refusing relay|cannot verify/i);
  });

  it('P0-SC-4: isolates SigCurveMcpEngine per Mcp-Session-Id in Streamable HTTP with TTL cleanup', async () => {
    const root = makeTempDir();
    const token = 'p0-sc4-isolation-token';
    const srv: RunningHttpMcpServer = await startHttpMcpServer({
      port: 0,
      workspaceRoot: root,
      token,
      sessionTtlMs: 120,
    });
    cleanups.push(() => srv.close());

    const initA = await httpPostJson(
      srv.port,
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { Authorization: `Bearer ${token}` },
    );
    const initB = await httpPostJson(
      srv.port,
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { Authorization: `Bearer ${token}` },
    );
    const sessionA = String(initA.headers['mcp-session-id']);
    const sessionB = String(initB.headers['mcp-session-id']);
    expect(sessionA).not.toBe(sessionB);
    expect(srv.getSessionCount()).toBe(2);

    // Session A creates a confidential table
    const createA = await httpPostJson(
      srv.port,
      '/mcp',
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'create_table',
          arguments: {
            id: 'secret-table-a',
            name: 'Session A Confidential',
            kind: 'column',
            columns: [{ id: 'c1', name: 'A', values: [1, 2, 3] }],
          },
        },
      },
      { Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sessionA },
    );
    expect(createA.status).toBe(200);
    expect(JSON.parse(createA.body).result.isError).toBeUndefined();

    // Session B MUST see 0 tables — zero cross-session bleed
    const infoB = await httpPostJson(
      srv.port,
      '/mcp',
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'workspace_info', arguments: {} },
      },
      { Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sessionB },
    );
    expect(infoB.status).toBe(200);
    const infoBJson = parseToolJson(JSON.parse(infoB.body).result);
    expect(infoBJson.tables).toHaveLength(0);

    // Session A still sees its own table
    const infoA = await httpPostJson(
      srv.port,
      '/mcp',
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'workspace_info', arguments: {} },
      },
      { Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sessionA },
    );
    const infoAJson = parseToolJson(JSON.parse(infoA.body).result);
    expect(infoAJson.tables).toHaveLength(1);
    expect(infoAJson.tables[0].id).toBe('secret-table-a');

    // Wait past sessionTtlMs -> expired sessions return 404
    await new Promise((r) => setTimeout(r, 180));
    const expiredA = await httpPostJson(
      srv.port,
      '/mcp',
      { jsonrpc: '2.0', id: 5, method: 'ping' },
      { Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sessionA },
    );
    expect(expiredA.status).toBe(404);
  });

  it('P0-SC-5: sets 0600 permissions on agent config writes and timestamped backups with zero npx fallback', () => {
    const dir = makeTempDir('sigcurve-p0-sc5-');
    const cursorDir = path.join(dir, 'cursor');
    const cfgPath = path.join(cursorDir, 'mcp.json');
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify({ mcpServers: { existing: { command: 'node' } } }), {
      mode: 0o644,
    });

    const results = installAgentConfigs({ targets: ['cursor'], configDir: dir });
    expect(results).toHaveLength(1);
    const written = fs.readFileSync(cfgPath, 'utf8');
    expect(written).not.toContain('npx');

    if (process.platform !== 'win32') {
      expect(fs.statSync(cfgPath).mode & 0o777).toBe(0o600);
      const backups = fs.readdirSync(cursorDir).filter((f) => f.includes('.bak'));
      expect(backups.length).toBeGreaterThanOrEqual(1);
      for (const bak of backups) {
        expect(fs.statSync(path.join(cursorDir, bak)).mode & 0o777).toBe(0o600);
      }
    }
  });

  it('P0-SC-6 + P0-SC-7 + OSI v2: lazy startup, compact fit_curve, Summary-Only hash-bound render_plot, strict_offline Notion block, okabe-ito alias, and 4PL log10 enforcement', async () => {
    const root = makeTempDir();
    // 1. Default engine starts EMPTY (lazy startup, preloadStarterFixture: false) and summary_only privacy
    const engine = new SigCurveMcpEngine({ workspaceRoot: root });
    expect(engine.getWorkspace().tables).toHaveLength(0);
    expect(engine.privacyTier).toBe('summary_only');

    // 2. P0-SC-7: linear X dose-response MUST be refused by log_inhibitor_4pl; log10 transform fixes it and isolates 0 vehicle control
    await engine.executeTool('create_table', {
      id: 'xy-linear',
      name: 'Linear Dose Assay',
      kind: 'xy',
      xScale: 'linear',
      xUnits: 'nM',
      xValues: [0, 0.1, 1, 10, 100, 1000, 10000],
      series: [
        {
          id: 's1',
          name: 'Compound X',
          subcolumns: [[100, 99, 95, 72, 24, 5, 1]],
        },
      ],
    });
    const linearFitRefusal = await engine.executeTool('fit_curve', {
      sourceId: 'xy-linear',
      equationId: 'log_inhibitor_4pl',
    });
    expect(linearFitRefusal.isError).toBe(true);
    expect(parseToolJson(linearFitRefusal).error).toMatch(/linear|log10/i);

    const logTr = await engine.executeTool('apply_transform', {
      id: 'tr-logx',
      sourceId: 'xy-linear',
      steps: [{ id: 'st-logx', kind: 'log10', target: 'x' }],
    });
    expect(logTr.isError).toBeUndefined();

    // Double-log10 transform on already log10 X MUST fail
    const doubleLog = await engine.executeTool('apply_transform', {
      id: 'tr-double-logx',
      sourceId: 'tr-logx',
      steps: [{ id: 'st-logx-2', kind: 'log10', target: 'x' }],
    });
    expect(doubleLog.isError).toBe(true);
    expect(parseToolJson(doubleLog).error).toMatch(/double|already log10/i);

    // 3. Compact fit_curve omits curvePoints/residuals by default; includeArrays:true returns them
    const compactFit = await engine.executeTool('fit_curve', {
      sourceId: 'tr-logx',
      equationId: 'log_inhibitor_4pl',
    });
    expect(compactFit.isError).toBeUndefined();
    const compactJson = parseToolJson(compactFit);
    expect(compactJson.result.fits[0].curvePoints).toBeUndefined();
    expect(compactJson.result.fits[0].residuals).toBeUndefined();
    expect(compactJson.result.fits[0].curvePointsCount).toBeGreaterThan(20);
    expect(compactJson.result.fits[0].residualsCount).toBeGreaterThan(0);

    const fullFit = await engine.executeTool('fit_curve', {
      sourceId: 'tr-logx',
      equationId: 'log_inhibitor_4pl',
      includeArrays: true,
    });
    expect(fullFit.isError).toBeUndefined();
    const fullJson = parseToolJson(fullFit);
    expect(Array.isArray(fullJson.result.fits[0].curvePoints)).toBe(true);
    expect(Array.isArray(fullJson.result.fits[0].residuals)).toBe(true);

    // 4. OSI v2 palette alias 'okabe-ito' normalized to 'okabe_ito'
    const plotCfg = await engine.executeTool('configure_plot', {
      id: 'plot-dr',
      sourceId: 'tr-logx',
      title: 'Compound X IC50',
      palette: 'okabe-ito',
    });
    expect(plotCfg.isError).toBeUndefined();
    expect(parseToolJson(plotCfg).plot.palette).toBe('okabe_ito');

    // 5. Summary-Only render_plot omits inline image bytes by default, writes artifact PNG,
    // refuses agent self-echo of approvedSha256, and releases ONLY after out-of-band human approval
    const renderDefault = await engine.executeTool('render_plot', {
      plotId: 'plot-dr',
      dpi: 96,
    });
    expect(renderDefault.isError).toBeUndefined();
    expect(renderDefault.content.some((c) => c.type === 'image')).toBe(false);
    const renderMeta = parseToolJson(renderDefault);
    expect(renderMeta.pixelsOmitted).toBe(true);
    expect(renderMeta.approvalHint).toBeUndefined();
    expect(renderMeta.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.existsSync(path.join(root, renderMeta.artifactPath))).toBe(true);

    // Wrong approvedSha256 still omits pixels
    const renderWrongHash = await engine.executeTool('render_plot', {
      plotId: 'plot-dr',
      dpi: 96,
      approvedSha256: '0'.repeat(64),
    });
    expect(renderWrongHash.content.some((c) => c.type === 'image')).toBe(false);

    // Turn-2 agent self-echo of sha256 WITHOUT out-of-band human grant MUST still omit pixels
    const renderSelfEcho = await engine.executeTool('render_plot', {
      plotId: 'plot-dr',
      dpi: 96,
      approvedSha256: renderMeta.sha256,
    });
    expect(renderSelfEcho.content.some((c) => c.type === 'image')).toBe(false);

    // Out-of-band human approval grant unlocks inline image/png for that exact sha256
    engine.grantHumanImageApproval(renderMeta.sha256);
    const renderApproved = await engine.executeTool('render_plot', {
      plotId: 'plot-dr',
      dpi: 96,
      approvedSha256: renderMeta.sha256,
    });
    const imgBlock = renderApproved.content.find((c) => c.type === 'image');
    expect(imgBlock?.mimeType).toBe('image/png');

    // 6. strict_offline blocks remote Notion API publish and never releases inline pixels
    const strictEngine = new SigCurveMcpEngine({
      workspaceRoot: root,
      preloadStarterFixture: true,
      privacyTier: 'strict_offline',
    });
    const strictNotion = await strictEngine.executeTool('notion_publish', {
      mode: 'api',
      parentPageId: '0123456789abcdef0123456789abcdef',
    });
    expect(strictNotion.isError).toBe(true);
    expect(parseToolJson(strictNotion).error).toMatch(/strict[ _]offline/i);
  });

  it('OSI v2 CLI flags: live STDIO spawn with --no-ws --no-fixtures --workspace-root starts empty without binding :47841', async () => {
    const root = makeTempDir('sigcurve-stdio-cli-');
    expect(fs.existsSync(MCP_DIST_ENTRY)).toBe(true);

    const child = spawn(
      process.execPath,
      [MCP_DIST_ENTRY, '--no-ws', '--no-fixtures', '--workspace-root', root],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    cleanups.push(async () => {
      if (!child.killed) child.kill('SIGTERM');
    });

    const lines: string[] = [];
    let stdoutBuf = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      let idx: number;
      while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (line) lines.push(line);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    const rpc = async (req: Record<string, unknown>) => {
      const prev = lines.length;
      child.stdin.write(JSON.stringify(req) + '\n');
      const deadline = Date.now() + 5000;
      while (lines.length <= prev && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(lines.length, `Timed out waiting for RPC response; stderr=${stderr}`).toBeGreaterThan(prev);
      return JSON.parse(lines[lines.length - 1]!);
    };

    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(init.result.serverInfo.name).toBe('sigcurve-mcp');

    const tools = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(tools.result.tools).toHaveLength(37);

    const wsInfo = await rpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'workspace_info', arguments: {} },
    });
    const infoJson = parseToolJson(wsInfo.result);
    expect(infoJson.tables).toHaveLength(0);
    expect(stderr).not.toContain('Canvas WS bridge');

    child.stdin.end();
  });

  it('SC-P0-1: deeply rejects nested unknown keys with UNKNOWN_ARGUMENT + did_you_mean and enforces constraint/compareWith superRefines', async () => {
    // 1. Nested object schemas in tools/list advertise additionalProperties: false
    const fitDef = SIGCURVE_TOOL_DEFINITIONS.find((d) => d.name === 'fit_curve')!;
    const fitProps = fitDef.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(fitProps.compareWith?.additionalProperties).toBe(false);
    expect(fitProps.interpolateUnknowns?.additionalProperties).toBe(false);
    expect(
      (fitProps.constraints?.additionalProperties as Record<string, unknown>)?.additionalProperties,
    ).toBe(false);

    const anovaDef = SIGCURVE_TOOL_DEFINITIONS.find((d) => d.name === 'run_anova_reml')!;
    const anovaProps = anovaDef.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(anovaProps.postHoc?.additionalProperties).toBe(false);

    const root = makeTempDir('sigcurve-sc-p0-1-');
    const engine = new SigCurveMcpEngine({ workspaceRoot: root });

    const createdXy = await engine.executeTool('create_table', {
      id: 't-xy',
      name: 'Dose Curve',
      kind: 'xy',
      xValues: [-9, -8, -7, -6, -5, -4],
      series: [
        {
          id: 's1',
          name: 'DrugA',
          subcolumns: [[100, 95, 75, 35, 10, 5]],
        },
      ],
    });
    expect(createdXy.isError).toBeUndefined();

    // Nested typo in constraints.Top: `fixed: 50` instead of `value: 50`
    const badConstraintKey = await engine.executeTool('fit_curve', {
      sourceId: 't-xy',
      equationId: 'log_inhibitor_4pl',
      constraints: { Top: { mode: 'fixed', fixed: 50 } },
    });
    expect(badConstraintKey.isError).toBe(true);
    const badConstraintJson = parseToolJson(badConstraintKey);
    expect(badConstraintJson.code).toBe('UNKNOWN_ARGUMENT');
    expect(badConstraintJson.executed).toBe(false);
    expect(badConstraintJson.unknownArguments).toContain('constraints.Top.fixed');

    // Missing `value` when mode === 'fixed' MUST fail closed instead of silently fitting free Top
    const missingFixedVal = await engine.executeTool('fit_curve', {
      sourceId: 't-xy',
      equationId: 'log_inhibitor_4pl',
      constraints: { Top: { mode: 'fixed' } },
    });
    expect(missingFixedVal.isError).toBe(true);
    expect(parseToolJson(missingFixedVal).error).toMatch(/requires a finite numeric "value"/i);

    // Nested typo in compareWith: `nullEquation` instead of `nullEquationId`
    const badCompareKey = await engine.executeTool('fit_curve', {
      sourceId: 't-xy',
      equationId: 'log_inhibitor_4pl',
      compareWith: { mode: 'null_equation', nullEquation: 'log_inhibitor_3pl' },
    });
    expect(badCompareKey.isError).toBe(true);
    const badCompareJson = parseToolJson(badCompareKey);
    expect(badCompareJson.code).toBe('UNKNOWN_ARGUMENT');
    expect(badCompareJson.unknownArguments).toContain('compareWith.nullEquation');
    expect(badCompareJson.did_you_mean).toContain('nullEquationId');

    // Nested typo in postHoc: `controlGroup` instead of `controlGroupId`
    await engine.executeTool('create_table', {
      id: 't-3grp',
      name: 'Three Groups',
      kind: 'column',
      columns: [
        { id: 'g1', name: 'Ctrl', values: [10, 11, 12] },
        { id: 'g2', name: 'Low', values: [14, 15, 16] },
        { id: 'g3', name: 'High', values: [22, 23, 24] },
      ],
    });
    const badPostHoc = await engine.executeTool('run_anova_reml', {
      sourceId: 't-3grp',
      kind: 'one_way_anova',
      method: 'ordinary',
      postHoc: { method: 'dunnett', controlGroup: 'g2' },
    });
    expect(badPostHoc.isError).toBe(true);
    const badPostHocJson = parseToolJson(badPostHoc);
    expect(badPostHocJson.code).toBe('UNKNOWN_ARGUMENT');
    expect(badPostHocJson.unknownArguments).toContain('postHoc.controlGroup');
    expect(badPostHocJson.did_you_mean).toContain('controlGroupId');

    // Nested typo in design.samples[0] and update_cells.updates[0]
    const badDesignSample = await engine.executeTool('run_hypothesis_test', {
      sourceId: 't-3grp',
      kind: 'two_sample_test',
      method: 'welch_t',
      design: {
        schemaVersion: 'design.v1',
        source: 'user_confirmed',
        experimentalUnit: 'mouse',
        unitVsCondition: 'nested',
        samples: [{ sampleId: 's1', unit: 'M1', condition: 'Ctrl' }],
      },
    });
    expect(badDesignSample.isError).toBe(true);
    expect(parseToolJson(badDesignSample).code).toBe('UNKNOWN_ARGUMENT');

    const badUpdateCell = await engine.executeTool('update_cells', {
      tableId: 't-3grp',
      updates: [{ colId: 'g1', rowIndex: 0, value: 99 }],
    });
    expect(badUpdateCell.isError).toBe(true);
    const badUpdateJson = parseToolJson(badUpdateCell);
    expect(badUpdateJson.code).toBe('UNKNOWN_ARGUMENT');
    expect(badUpdateJson.did_you_mean).toContain('columnId');
  });

  it('SC-P0-2 & SC-P1-1: auto_analyze_study enforces StudyDesign guardrails and fit_curve / auto_analyze_study surface curve-fit metrology diagnostics', async () => {
    const root = makeTempDir('sigcurve-sc-p0-2-p1-1-');
    const engine = new SigCurveMcpEngine({ workspaceRoot: root });

    // 1. Pseudoreplicated column table MUST be refused by auto_analyze_study without mutating workspace
    await engine.executeTool('create_table', {
      id: 't-pseudo-auto',
      name: 'Pseudoreplicated Wells',
      kind: 'column',
      design: {
        schemaVersion: 'design.v1',
        source: 'user_confirmed',
        experimentalUnit: 'donor',
        unitVsCondition: 'nested',
        samples: [
          { sampleId: 's1', unitId: 'D1', condition: 'Ctrl' },
          { sampleId: 's2', unitId: 'D1', condition: 'Ctrl', technicalRepOf: 's1' },
          { sampleId: 's3', unitId: 'D2', condition: 'Ctrl' },
          { sampleId: 's4', unitId: 'D2', condition: 'Ctrl', technicalRepOf: 's3' },
          { sampleId: 's5', unitId: 'D3', condition: 'Drug' },
          { sampleId: 's6', unitId: 'D3', condition: 'Drug', technicalRepOf: 's5' },
          { sampleId: 's7', unitId: 'D4', condition: 'Drug' },
          { sampleId: 's8', unitId: 'D4', condition: 'Drug', technicalRepOf: 's7' },
        ],
      },
      columns: [
        { id: 'c1', name: 'Ctrl', values: [10, 10.2, 11, 11.1] },
        { id: 'c2', name: 'Drug', values: [22, 22.3, 24, 24.1] },
      ],
    });
    const autoRefused = await engine.executeTool('auto_analyze_study', {
      tableId: 't-pseudo-auto',
      apply: true,
    });
    expect(autoRefused.isError).toBe(true);
    const autoRefusedJson = parseToolJson(autoRefused);
    expect(autoRefusedJson.code).toBe('DESIGN_PSEUDOREPLICATION_REFUSED');
    expect(autoRefusedJson.executed).toBe(false);
    expect(engine.getWorkspace().analyses).toHaveLength(0);

    // 2. Valid 2-unit paired design passes and surfaces designSummary + n_bio === 2 warning
    await engine.executeTool('create_table', {
      id: 't-2unit-ok',
      name: 'Two Donors Paired',
      kind: 'column',
      design: {
        schemaVersion: 'design.v1',
        source: 'user_confirmed',
        experimentalUnit: 'donor',
        unitVsCondition: 'crossed',
        samples: [
          { sampleId: 's1', unitId: 'D1', condition: 'Pre' },
          { sampleId: 's2', unitId: 'D2', condition: 'Pre' },
          { sampleId: 's3', unitId: 'D1', condition: 'Post' },
          { sampleId: 's4', unitId: 'D2', condition: 'Post' },
        ],
      },
      columns: [
        { id: 'c1', name: 'Pre', values: [10, 12] },
        { id: 'c2', name: 'Post', values: [25, 29] },
      ],
    });
    const twoUnitRes = await engine.executeTool('run_hypothesis_test', {
      sourceId: 't-2unit-ok',
      kind: 'two_sample_test',
      method: 'paired_t',
    });
    expect(twoUnitRes.isError).toBeUndefined();
    const twoUnitJson = parseToolJson(twoUnitRes);
    expect(twoUnitJson.designSummary?.distinctBiologicalUnits).toBe(2);
    expect(
      (twoUnitJson.designWarnings as string[]).some((w) => w.includes('n_bio = 2')),
    ).toBe(true);

    // 3. Incomplete 4PL curve surfaces guardrailDiagnostics + fitBoundarySummary even when saveAnalysis: false
    const createdInc = await engine.executeTool('create_table', {
      id: 't-incomplete-4pl',
      name: 'Incomplete 4PL',
      kind: 'xy',
      xValues: [-9, -8, -7, -6, -5],
      series: [
        {
          id: 's1',
          name: 'Weak Inhibitor',
          subcolumns: [[100, 99, 98, 95, 88]],
        },
      ],
    });
    expect(createdInc.isError).toBeUndefined();
    const adhocFit = await engine.executeTool('fit_curve', {
      sourceId: 't-incomplete-4pl',
      equationId: 'log_inhibitor_4pl',
      saveAnalysis: false,
    });
    expect(adhocFit.isError).toBeUndefined();
    const adhocJson = parseToolJson(adhocFit);
    expect(Array.isArray(adhocJson.guardrailDiagnostics)).toBe(true);
    expect(adhocJson.guardrailDiagnostics.length).toBeGreaterThan(0);
    const diagCodes = new Set(
      (adhocJson.guardrailDiagnostics as Array<{ code: string }>).map((d) => d.code),
    );
    expect(
      diagCodes.has('unbounded_profile_ci') ||
        diagCodes.has('collinear_parameters') ||
        diagCodes.has('ambiguous_fit'),
    ).toBe(true);
    expect(adhocJson.fitBoundarySummary).toBeDefined();
    expect(adhocJson.fitBoundarySummary.hasBoundaryOrQualityWarnings).toBe(true);
    expect(adhocJson.fitBoundarySummary.anyEc50OutsideDataRange).toBe(true);
    expect(adhocJson.fitBoundarySummary.perSeries[0].ec50OutsideDataRange).toBe(true);
    expect(adhocJson.result.fits[0].fitQualityFlags.ec50OutsideDataRange).toBe(true);
  });
});
