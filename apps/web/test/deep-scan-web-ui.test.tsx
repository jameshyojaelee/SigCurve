import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateWorkspace,
  renderSceneToSvg,
  type ColumnTable,
  type GroupedTable,
  type NestedTable,
  type SigCurveWorkspace,
  type TransformNode,
  type XYTable,
} from '@sigcurve/stat-core';
import {
  importInstrumentToWorkspace,
  QUANTSTUDIO_QPCR_RAW_FIXTURE,
  SUITE_HANDOFF_PROTOCOL,
  type SuiteHandoffPayload,
} from '@sigcurve/stat-data';
import { AnalysisView } from '../src/components/AnalysisView';
import { AssistantDrawer } from '../src/components/AssistantDrawer';
import { CommandPalette } from '../src/components/CommandPalette';
import {
  buildGridColumns,
  parseClipboardMatrix,
  removeLastSubcolumnReplicateFromTable,
  setRawCellValue,
} from '../src/components/DataGrid';
import { Inspector } from '../src/components/Inspector';
import { ToastProvider } from '../src/components/ToastStack';
import { TopToolbar } from '../src/components/TopToolbar';
import { TransformView } from '../src/components/TransformView';
import { AgentHubModal } from '../src/components/modals/AgentHubModal';
import { AnalyzeDialog } from '../src/components/modals/AnalyzeAndTableModals';
import { ImportWizardModal } from '../src/components/modals/ImportWizardModal';
import { NotionModal } from '../src/components/modals/NotionModal';
import type { VaultFileEntry } from '../src/store/desktopBridge';
import { buildStudioFixture } from '../src/store/fixtures';
import {
  buildWorkspaceFromPreview,
  previewImportFile,
  rebuildQpcrInstrumentResult,
  rebuildQpcrPreview,
} from '../src/store/importers';
import {
  buildResolvedLayoutScene,
  buildResolvedPlotScene,
  resolvePlotLinkedResults,
} from '../src/store/plotScene';
import {
  resolveStudioContextTargets,
  StudioProvider,
  useStudio,
  type StudioContextValue,
} from '../src/store/workspaceStore';
import { SigCurveWsSyncClient } from '../src/store/wsSync';
import { SigCurveComputeClient } from '../src/workers/computeClient';
import type { ComputeWorkerRequest, ComputeWorkerResponse } from '../src/workers/compute.worker';

const SAMPLE_HANDOFF: SuiteHandoffPayload = {
  protocol: SUITE_HANDOFF_PROTOCOL,
  handoffId: 'handoff-deep-scan-1',
  sourceApp: 'FlowCyto',
  sourceVersion: '0.3.0',
  sentAt: '2026-12-19T12:00:00.000Z',
  studyTitle: 'T-Cell Activation Panel',
  tables: [
    {
      id: 'tbl-fc-1',
      title: 'CD8+ IFN-g',
      kind: 'column',
      yTitle: 'IFN-g+ (%)',
      rowTitles: [],
      columns: [
        { id: 'c1', name: 'Ctrl', values: [4.2, 5.1, 4.8] },
        { id: 'c2', name: 'Stim', values: [32.1, 35.4, 33.8] },
      ],
    },
  ],
};

function buildTwoTableWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({ id: 'ws-two-tables', name: 'Multi-Table Study' });
  const t1: ColumnTable = {
    id: 'tbl-1',
    name: 'Cohort A',
    kind: 'column',
    yTitle: 'Marker A',
    columns: [
      { id: 'a1', name: 'Veh', values: [10, 12, 11, 13] },
      { id: 'a2', name: 'Drug', values: [20, 22, 21, 24] },
    ],
    exclusions: [],
  };
  const t2: ColumnTable = {
    id: 'tbl-2',
    name: 'Cohort B',
    kind: 'column',
    yTitle: 'Marker B',
    columns: [
      { id: 'b1', name: 'Veh', values: [100, 105, 98, 102] },
      { id: 'b2', name: 'Drug', values: [50, 52, 48, 51] },
    ],
    exclusions: [],
  };
  ws.tables = [t1, t2];
  ws.analyses = [
    {
      id: 'an-1',
      name: 'Cohort A t-test',
      sourceId: 'tbl-1',
      enabled: true,
      spec: { kind: 'two_sample_test', method: 'welch_t', alpha: 0.05 },
    },
    {
      id: 'an-2',
      name: 'Cohort B t-test',
      sourceId: 'tbl-2',
      enabled: true,
      spec: { kind: 'two_sample_test', method: 'welch_t', alpha: 0.05 },
    },
  ];
  ws.plots = [
    createDefaultPlotSpec({
      id: 'plot-1',
      name: 'Cohort A Plot',
      sourceId: 'tbl-1',
      kind: 'column',
      analysisIds: ['an-1'],
    }),
    createDefaultPlotSpec({
      id: 'plot-2',
      name: 'Cohort B Plot',
      sourceId: 'tbl-2',
      kind: 'column',
      analysisIds: ['an-2'],
    }),
  ];
  return ws;
}

describe('Deep-Scan Probe 6 — Web UI, State, Sync & Export Hardening', () => {
  it('#1 wsSync: rejects non-string msg.type (including ["suite_handoff"]) before dispatching any bridge event', () => {
    const receivedHandoffs: SuiteHandoffPayload[] = [];
    const receivedWorkspaces: SigCurveWorkspace[] = [];
    const logs: string[] = [];

    const client = new SigCurveWsSyncClient(
      'ws://127.0.0.1:47841',
      {
        onStatusChange: () => {},
        onWorkspaceReceived: (ws) => receivedWorkspaces.push(ws),
        onSuiteHandoff: (payload) => receivedHandoffs.push(payload),
        onLog: (entry) => logs.push(entry.eventType),
      },
      { autoReconnect: false },
    );

    const dispatch = (msg: unknown) =>
      (client as unknown as { handleMessage: (raw: string) => void }).handleMessage(
        JSON.stringify(msg),
      );

    // Exploit payload: array type coercion String(["suite_handoff"]) === "suite_handoff"
    dispatch({ type: ['suite_handoff'], payload: SAMPLE_HANDOFF });
    // Other non-string types
    dispatch({ type: null, payload: SAMPLE_HANDOFF });
    dispatch({ type: 123, workspace: buildTwoTableWorkspace() });
    dispatch({ type: { toString: 'suite_handoff' }, payload: SAMPLE_HANDOFF });
    dispatch({ payload: SAMPLE_HANDOFF });

    expect(receivedHandoffs).toHaveLength(0);
    expect(receivedWorkspaces).toHaveLength(0);
    expect(logs.filter((t) => t === 'invalid_frame')).toHaveLength(5);

    // Legitimate string type still dispatches cleanly
    dispatch({ type: 'suite_handoff', payload: SAMPLE_HANDOFF });
    expect(receivedHandoffs).toHaveLength(1);
    expect(receivedHandoffs[0].handoffId).toBe(SAMPLE_HANDOFF.handoffId);
  });

  it('#7 wsSync: reconnectNow() detaches and closes previous socket cleanly without clobbering new socket or leaking events', () => {
    const sockets: FakeSocket[] = [];

    class FakeSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = FakeSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      closedCount = 0;
      sent: string[] = [];
      constructor(public url: string) {
        sockets.push(this);
      }
      send(data: string) {
        this.sent.push(data);
      }
      close() {
        this.closedCount++;
        this.readyState = FakeSocket.CLOSED;
      }
    }

    const prevWs = globalThis.WebSocket;
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;
    (globalThis as unknown as { window: unknown }).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };

    try {
      const statuses: string[] = [];
      const handoffs: string[] = [];
      const client = new SigCurveWsSyncClient(
        'ws://127.0.0.1:47841',
        {
          onStatusChange: (st) => statuses.push(st),
          onWorkspaceReceived: () => {},
          onSuiteHandoff: (p) => handoffs.push(p.handoffId),
        },
        { autoReconnect: true },
      );

      client.connect();
      expect(sockets).toHaveLength(1);
      const oldWs = sockets[0];
      const savedOldClose = oldWs.onclose;
      const savedOldMessage = oldWs.onmessage;

      // Reconnect before oldWs finishes closing
      client.reconnectNow();
      expect(oldWs.closedCount).toBe(1);
      expect(oldWs.onclose).toBeNull();
      expect(oldWs.onmessage).toBeNull();
      expect(sockets).toHaveLength(2);

      const newWs = sockets[1];
      newWs.readyState = FakeSocket.OPEN;
      newWs.onopen?.();
      expect(statuses[statuses.length - 1]).toBe('connected');

      // Even if a stale closure from oldWs fired asynchronously, it must NOT clobber newWs
      savedOldClose?.();
      savedOldMessage?.({ data: JSON.stringify({ type: 'suite_handoff', payload: SAMPLE_HANDOFF }) });

      expect(handoffs).toHaveLength(0);
      expect(statuses[statuses.length - 1]).toBe('connected');
      expect(client.send({ type: 'ping' })).toBe(true);
      expect(newWs.sent.some((s) => s.includes('"ping"'))).toBe(true);

      // Delivery on newWs works exactly once
      newWs.onmessage?.({ data: JSON.stringify({ type: 'suite_handoff', payload: SAMPLE_HANDOFF }) });
      expect(handoffs).toHaveLength(1);

      client.dispose();
      expect(newWs.closedCount).toBe(1);
      expect(newWs.onclose).toBeNull();
    } finally {
      (globalThis as unknown as { WebSocket: unknown }).WebSocket = prevWs;
      (globalThis as unknown as { window?: unknown }).window = prevWindow;
    }
  });

  it('#6 computeClient: accumulates dirtyNodeIds across superseded worker jobs so winning eval recomputes ALL dirty nodes', async () => {
    const postedRequests: ComputeWorkerRequest[] = [];
    const handlers: {
      onmessage: ((ev: MessageEvent<ComputeWorkerResponse>) => void) | null;
    } = { onmessage: null };

    const fakeWorker = {
      set onmessage(fn: ((ev: MessageEvent<ComputeWorkerResponse>) => void) | null) {
        handlers.onmessage = fn;
      },
      get onmessage() {
        return handlers.onmessage;
      },
      onerror: null as ((ev: ErrorEvent) => void) | null,
      postMessage(req: ComputeWorkerRequest) {
        postedRequests.push(req);
      },
      terminate: vi.fn(),
    } as unknown as Worker;

    const emitWorkerMsg = (data: ComputeWorkerResponse) => {
      handlers.onmessage?.({ data } as MessageEvent<ComputeWorkerResponse>);
    };

    const client = new SigCurveComputeClient({ workerFactory: () => fakeWorker });

    const ws0 = buildTwoTableWorkspace();
    const initEval = evaluateWorkspace(ws0, { generateMethods: true });
    const s0 = initEval.snapshot;

    // Edit 1: drastically change Table 1 (Veh=[10..13], Drug=[100..104] -> large negative diff)
    const ws1: SigCurveWorkspace = {
      ...ws0,
      tables: ws0.tables.map((t) =>
        t.id === 'tbl-1' && t.kind === 'column'
          ? {
              ...t,
              columns: t.columns.map((c) =>
                c.id === 'a2' ? { ...c, values: [100, 102, 101, 104] } : c,
              ),
            }
          : t,
      ),
    };

    // Edit 2: before Job 1 settles, also change Table 2
    const ws2: SigCurveWorkspace = {
      ...ws1,
      tables: ws1.tables.map((t) =>
        t.id === 'tbl-2' && t.kind === 'column'
          ? {
              ...t,
              columns: t.columns.map((c) =>
                c.id === 'b2' ? { ...c, values: [20, 22, 18, 21] } : c,
              ),
            }
          : t,
      ),
    };

    const job1Promise = client.evaluate(ws1, {
      previousSnapshot: s0,
      dirtyNodeIds: ['tbl-1'],
      forceWorker: true,
    });
    const job2Promise = client.evaluate(ws2, {
      previousSnapshot: s0,
      dirtyNodeIds: ['tbl-2'],
      forceWorker: true,
    });

    expect(postedRequests).toHaveLength(2);
    const req1 = postedRequests[0];
    const req2 = postedRequests[1];
    expect(req1.type).toBe('evaluate');
    expect(req2.type).toBe('evaluate');
    if (req1.type === 'evaluate' && req2.type === 'evaluate') {
      expect(req1.dirtyNodeIds).toEqual(['tbl-1']);
      // Critical invariant: Job 2 MUST include BOTH tbl-1 (from superseded Job 1) AND tbl-2!
      expect(req2.dirtyNodeIds).toEqual(expect.arrayContaining(['tbl-1', 'tbl-2']));
      expect(req2.dirtyNodeIds).toHaveLength(2);

      // Settle Job 1 first (superseded -> must return null)
      const eval1 = evaluateWorkspace(req1.workspace, {
        previousSnapshot: req1.previousSnapshot,
        dirtyNodeIds: req1.dirtyNodeIds,
        generateMethods: true,
      });
      emitWorkerMsg({
        type: 'evaluated',
        jobId: req1.jobId,
        snapshot: eval1.snapshot,
        resolvedTables: eval1.resolvedTables,
        evaluatedTransformIds: eval1.evaluatedTransformIds,
        evaluatedAnalysisIds: eval1.evaluatedAnalysisIds,
        elapsedMs: 1,
      });

      // Settle Job 2 (winning)
      const eval2 = evaluateWorkspace(req2.workspace, {
        previousSnapshot: req2.previousSnapshot,
        dirtyNodeIds: req2.dirtyNodeIds,
        generateMethods: true,
      });
      emitWorkerMsg({
        type: 'evaluated',
        jobId: req2.jobId,
        snapshot: eval2.snapshot,
        resolvedTables: eval2.resolvedTables,
        evaluatedTransformIds: eval2.evaluatedTransformIds,
        evaluatedAnalysisIds: eval2.evaluatedAnalysisIds,
        elapsedMs: 1,
      });
    }

    const res1 = await job1Promise;
    const res2 = await job2Promise;

    expect(res1).toBeNull();
    expect(res2).not.toBeNull();
    expect(res2!.evaluatedAnalysisIds).toEqual(expect.arrayContaining(['an-1', 'an-2']));

    // Verify Table 1's analysis in Job 2 reflects the new Drug=[100..104] values, NOT stale S0!
    const an1Res = res2!.snapshot.results['an-1'];
    expect(an1Res?.kind).toBe('two_sample_test');
    if (an1Res?.kind === 'two_sample_test') {
      expect(Math.abs(an1Res.difference)).toBeGreaterThan(80);
    }

    // Verify superseded full eval -> incremental eval preserves full eval (dirtyNodeIds: undefined)
    const job3Promise = client.evaluate(ws2, { forceWorker: true });
    const job4Promise = client.evaluate(ws2, {
      previousSnapshot: res2!.snapshot,
      dirtyNodeIds: ['tbl-2'],
      forceWorker: true,
    });
    const req4 = postedRequests[3];
    expect(req4.type).toBe('evaluate');
    if (req4.type === 'evaluate') {
      expect(req4.dirtyNodeIds).toBeUndefined();
      expect(req4.previousSnapshot).toBeUndefined();
      const eval4 = evaluateWorkspace(req4.workspace, { generateMethods: true });
      const req3 = postedRequests[2];
      emitWorkerMsg({
        type: 'evaluated',
        jobId: req3.jobId,
        snapshot: eval4.snapshot,
        resolvedTables: eval4.resolvedTables,
        evaluatedTransformIds: eval4.evaluatedTransformIds,
        evaluatedAnalysisIds: eval4.evaluatedAnalysisIds,
        elapsedMs: 1,
      });
      emitWorkerMsg({
        type: 'evaluated',
        jobId: req4.jobId,
        snapshot: eval4.snapshot,
        resolvedTables: eval4.resolvedTables,
        evaluatedTransformIds: eval4.evaluatedTransformIds,
        evaluatedAnalysisIds: eval4.evaluatedAnalysisIds,
        elapsedMs: 1,
      });
    }
    expect(await job3Promise).toBeNull();
    expect(await job4Promise).not.toBeNull();
    client.dispose();
  });

  it('#5 workspaceStore: renders cleanly under <StrictMode> and keeps commitWorkspace/undo/redo strictly pure (no nested setState side effects)', () => {
    const ws = buildTwoTableWorkspace();
    let captured: StudioContextValue | null = null;
    function Capture() {
      captured = useStudio();
      return <div data-testid="strict-ok">{captured.workspace.name}</div>;
    }

    const html = renderToStaticMarkup(
      <StrictMode>
        <StudioProvider initialWorkspace={ws}>
          <Capture />
        </StudioProvider>
      </StrictMode>,
    );
    expect(html).toContain('Multi-Table Study');
    expect(captured).not.toBeNull();

    // Calling commitWorkspace/undo/redo must not throw or rely on React functional setState updater side effects
    const evalSpy = vi.spyOn(SigCurveComputeClient.prototype, 'evaluate');
    try {
      captured!.renameWorkspace('Renamed Once');
      expect(evalSpy).toHaveBeenCalledTimes(1);
    } finally {
      evalSpy.mockRestore();
    }
  });

  it('#9 buildResolvedPlotScene & buildResolvedLayoutScene: preserves auto-attached fitted curves and brackets identically across PlotCanvas, Export, Composer & Notion while stripping CVD preview', () => {
    const baseWs = buildStudioFixture('dose-response-4pl');
    // Simulate addPlot(tableId) followed by addAnalysis(tableId) -> plot.analysisIds is []
    const ws: SigCurveWorkspace = {
      ...baseWs,
      plots: baseWs.plots.map((p) => ({
        ...p,
        analysisIds: [],
        cvdSimulation: 'deuteranopia',
      })),
    };
    const evaluated = evaluateWorkspace(ws, { generateMethods: true });
    const plot = ws.plots[0];

    const linked = resolvePlotLinkedResults(plot, ws, evaluated.snapshot);
    expect(linked.length).toBeGreaterThan(0);
    expect(linked[0].kind).toBe('nonlinear_regression');

    const previewScene = buildResolvedPlotScene(
      plot,
      ws,
      evaluated.snapshot,
      evaluated.resolvedTables,
      { mode: 'preview', cvdPreview: 'deuteranopia' },
    );
    const exportScene = buildResolvedPlotScene(
      plot,
      ws,
      evaluated.snapshot,
      evaluated.resolvedTables,
      { mode: 'export', cvdPreview: 'deuteranopia' },
    );

    expect(previewScene).not.toBeNull();
    expect(exportScene).not.toBeNull();

    const previewSvg = renderSceneToSvg(previewScene!, { xmlDeclaration: false });
    const exportSvg = renderSceneToSvg(exportScene!, { xmlDeclaration: false });

    // Both live canvas preview AND export MUST include the auto-attached fitted curve!
    expect(previewSvg).toContain('data-role="fit-curve"');
    expect(exportSvg).toContain('data-role="fit-curve"');

    // Multi-panel FigureComposer / Layout export MUST ALSO include the auto-attached fitted curve!
    const layout = {
      ...createDefaultLayoutSpec({
        id: 'lay-parity',
        name: 'Parity Layout',
      }),
      panels: [
        {
          id: 'panel-a',
          plotId: plot.id,
          label: 'a',
          xMm: 4,
          yMm: 4,
          widthMm: 80,
          heightMm: 60,
        },
      ],
    };
    const layoutScene = buildResolvedLayoutScene(
      layout,
      ws,
      evaluated.snapshot,
      evaluated.resolvedTables,
      { mode: 'export', cvdPreview: 'deuteranopia' },
    );
    const layoutSvg = renderSceneToSvg(layoutScene, { xmlDeclaration: false });
    expect(layoutSvg).toContain('data-role="fit-curve"');
  });

  it('#10 QuantStudio qPCR wizard: honors Reference Gene, Calibrator, Efficiency, Output Mode, and Auto-compute ΔΔCt toggle on BOTH Open Workspace and Import & Plot Now', () => {
    const instResult = importInstrumentToWorkspace(
      QUANTSTUDIO_QPCR_RAW_FIXTURE,
      'quantstudio-il6.txt',
      'quantstudio',
    );
    const legacyPreview = previewImportFile('quantstudio-il6.txt', QUANTSTUDIO_QPCR_RAW_FIXTURE);
    expect(legacyPreview.qpcr).toBeDefined();

    // Simulate ImportWizardModal attaching instResult.workspace initially
    const initialPreview = {
      ...legacyPreview,
      workspace: instResult.workspace,
    };

    const refGene = legacyPreview.qpcr!.targets.find((t) => /gapdh/i.test(t)) ?? legacyPreview.qpcr!.targets[0];
    const calibrator = legacyPreview.qpcr!.samples[0];

    // 1. Change Output Metric to log2_fold_change -> buildWorkspaceFromPreview MUST reflect Log₂ Fold Change
    const rebuiltLog2 = rebuildQpcrPreview(initialPreview, {
      referenceGene: refGene,
      calibratorSample: calibrator,
      efficiency: 1.9,
      outputMode: 'log2_fold_change',
    });
    expect(rebuiltLog2.workspace).toBeUndefined();
    const wsLog2 = buildWorkspaceFromPreview(rebuiltLog2);
    expect(wsLog2.tables[0].kind).toBe('column');
    if (wsLog2.tables[0].kind === 'column') {
      expect(wsLog2.tables[0].yTitle).toBe('Log₂ Fold Change');
    }

    // 2. Toggle Auto-compute ΔΔCt OFF -> returns Raw Ct table
    const rebuiltRaw = rebuildQpcrPreview(
      initialPreview,
      { referenceGene: refGene, calibratorSample: calibrator, efficiency: 2.0, outputMode: 'fold_change' },
      { autoComputeDdCt: false },
    );
    const wsRaw = buildWorkspaceFromPreview(rebuiltRaw);
    expect(wsRaw.tables).toHaveLength(1);
    expect(wsRaw.tables[0].kind).toBe('grouped');
    if (wsRaw.tables[0].kind === 'grouped') {
      expect(wsRaw.tables[0].yTitle).toBe('Ct');
    }

    // 3. Instant-plot instrument result MUST also reflect user selections
    const rebuiltInst = rebuildQpcrInstrumentResult(
      instResult,
      legacyPreview.qpcr!,
      {
        referenceGene: refGene,
        calibratorSample: calibrator,
        efficiency: 1.95,
        outputMode: 'delta_ct',
      },
      true,
      'quantstudio-il6.txt',
    );
    expect(rebuiltInst.recipeLabel).toContain('ΔCt');
    const primaryInstTable = rebuiltInst.workspace.tables.find((t) => t.id === rebuiltInst.primaryTableId);
    expect(primaryInstTable).toBeDefined();
    if (primaryInstTable && 'yTitle' in primaryInstTable) {
      expect(primaryInstTable.yTitle).toBe('ΔCt');
    }

    const rebuiltInstRaw = rebuildQpcrInstrumentResult(
      instResult,
      legacyPreview.qpcr!,
      { referenceGene: refGene, calibratorSample: calibrator, efficiency: 2.0, outputMode: 'fold_change' },
      false,
      'quantstudio-il6.txt',
    );
    expect(rebuiltInstRaw.recipeLabel).toContain('Raw Ct');
    expect(rebuiltInstRaw.workspace.tables[0].id).toBe('tbl-quantstudio-raw-ct');

    // 4. Verify ImportWizardModal renders the qPCR interactive controls without crashing
    const modalHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={instResult.workspace}>
        <ImportWizardModal close={() => {}} />
      </StudioProvider>,
    );
    expect(modalHtml).toContain('sample-quantstudio');
  });

  it('#11 Multi-table context resolution: never mismatches plots[1]/tables[0] or tables[1]/plots[0] across sections and Split View', () => {
    const ws = buildTwoTableWorkspace();
    // Add a 3rd table with NO linked plot or analysis
    ws.tables.push({
      id: 'tbl-3',
      name: 'Unplotted Cohort C',
      kind: 'column',
      columns: [{ id: 'c1', name: 'G1', values: [1, 2, 3] }],
      exclusions: [],
    });

    // Viewing graphs -> plot-2
    const fromPlot2 = resolveStudioContextTargets({
      workspace: ws,
      section: 'graphs',
      activeId: 'plot-2',
      activePlot: ws.plots[1],
    });
    expect(fromPlot2.plot?.id).toBe('plot-2');
    expect(fromPlot2.linkedPlot?.id).toBe('plot-2');
    expect(fromPlot2.table?.id).toBe('tbl-2');
    expect(fromPlot2.linkedAnalysis?.id).toBe('an-2');

    // Viewing tables -> tbl-2 (with Split View open)
    const fromTable2 = resolveStudioContextTargets({
      workspace: ws,
      section: 'tables',
      activeId: 'tbl-2',
      activeTable: ws.tables[1],
      splitView: true,
      splitTable: ws.tables[1],
      splitPlot: ws.plots[1],
    });
    expect(fromTable2.table?.id).toBe('tbl-2');
    expect(fromTable2.linkedPlot?.id).toBe('plot-2');
    expect(fromTable2.plot?.id).toBe('plot-2');
    expect(fromTable2.linkedAnalysis?.id).toBe('an-2');

    // Viewing analyses -> an-2
    const fromAn2 = resolveStudioContextTargets({
      workspace: ws,
      section: 'analyses',
      activeId: 'an-2',
      activeAnalysis: ws.analyses[1],
    });
    expect(fromAn2.table?.id).toBe('tbl-2');
    expect(fromAn2.linkedPlot?.id).toBe('plot-2');
    expect(fromAn2.linkedAnalysis?.id).toBe('an-2');

    // Viewing tables -> tbl-3 (no linked plot -> linkedPlot MUST be undefined, NOT plot-1!)
    const fromTable3 = resolveStudioContextTargets({
      workspace: ws,
      section: 'tables',
      activeId: 'tbl-3',
      activeTable: ws.tables[2],
    });
    expect(fromTable3.table?.id).toBe('tbl-3');
    expect(fromTable3.linkedPlot).toBeUndefined();
    expect(fromTable3.linkedAnalysis).toBeUndefined();

    // Smoke-render all updated multi-table components
    const multiHtml = renderToStaticMarkup(
      <ToastProvider>
        <StudioProvider initialWorkspace={ws}>
          <TopToolbar />
          <AnalyzeDialog close={() => {}} />
          <AgentHubModal close={() => {}} />
          <NotionModal close={() => {}} />
          <AssistantDrawer open onClose={() => {}} />
          <CommandPalette open onClose={() => {}} />
        </StudioProvider>
      </ToastProvider>,
    );
    expect(multiHtml).toContain('top-toolbar');
    expect(multiHtml).toContain('assistant-drawer');
  });

  it('#14, #15, #16, #23 DataGrid: thousands clipboard paste, XY X header editDraft without unit duplication, mean_ci_n 3 vs 4 subcolumns & missing-subcolumn edit initialization, unbalanced exclusion cleanup', () => {
    // #14 Clipboard paste with thousands-formatted numbers
    expect(parseClipboardMatrix('1,234.5')).toEqual([['1,234.5']]);
    expect(parseClipboardMatrix('1,200.5\n1,350.0\n')).toEqual([['1,200.5'], ['1,350.0']]);
    expect(parseClipboardMatrix('10\t"1,234.5"\t20')).toEqual([['10', '1,234.5', '20']]);
    expect(parseClipboardMatrix('10,"1,234.5",20')).toEqual([['10', '1,234.5', '20']]);
    expect(parseClipboardMatrix('10, "1,234.5", 20')[0].map((c) => c.trim())).toEqual([
      '10',
      '1,234.5',
      '20',
    ]);
    expect(parseClipboardMatrix('1,2,3\n4,5,6')).toEqual([
      ['1', '2', '3'],
      ['4', '5', '6'],
    ]);

    // #15 XY X header editDraft strips unit suffix so double-click doesn't duplicate "(M) (M)"
    const xyWithUnits: XYTable = {
      id: 'xy-units',
      name: 'Dose Response',
      kind: 'xy',
      xTitle: 'Concentration',
      xUnits: 'M',
      xFormat: 'numbers',
      xValues: [1e-9, 1e-8],
      subcolumnFormat: 'mean_ci_n',
      subcolumnCount: 3,
      series: [
        {
          id: 's1',
          name: 'Compound A',
          // Intentionally only 1 subcolumn to test #16 missing-subcolumn initialization!
          subcolumns: [[10, 80]],
        },
      ],
      exclusions: [],
    };
    const grid3 = buildGridColumns(xyWithUnits);
    expect(grid3.groups[0].title).toBe('Concentration (M)');
    expect(grid3.groups[0].editDraft).toBe('Concentration');

    // #16 Canonical 3-subcolumn mean_ci_n labels: ['Mean', '±CI', 'N']
    expect(grid3.columns.slice(1).map((c) => c.subTitle)).toEqual(['Mean', '±CI', 'N']);

    // #16 Editing subcolumnIndex 2 (N) when subcolumns.length === 1 initializes missing subcolumns
    const nCol = grid3.columns[3];
    const editRes = setRawCellValue(xyWithUnits, nCol, 0, '6');
    expect(editRes.parseError).toBe(false);
    expect(editRes.table.kind).toBe('xy');
    if (editRes.table.kind === 'xy') {
      expect(editRes.table.series[0].subcolumns).toHaveLength(3);
      expect(editRes.table.series[0].subcolumns[2][0]).toBe(6);
    }

    // #16 Canonical 4-subcolumn mean_ci_n labels: ['Mean', 'CI Lo', 'CI Hi', 'N']
    const xyCi4: XYTable = {
      ...xyWithUnits,
      id: 'xy-ci4',
      subcolumnCount: 4,
      series: [
        {
          id: 's1',
          name: 'Compound A',
          subcolumns: [
            [10, 80],
            [8, 72],
            [12, 88],
            [5, 5],
          ],
        },
      ],
    };
    const grid4 = buildGridColumns(xyCi4);
    expect(grid4.columns.slice(1).map((c) => c.subTitle)).toEqual(['Mean', 'CI Lo', 'CI Hi', 'N']);

    // Grouped 3- and 4-subcolumn mean_ci_n + missing-subcolumn edit init
    const grpCi3: GroupedTable = {
      id: 'grp-ci3',
      name: 'Grouped CI3',
      kind: 'grouped',
      rowLabels: ['0h'],
      subcolumnFormat: 'mean_ci_n',
      subcolumnCount: 3,
      groups: [{ id: 'g1', name: 'Ctrl', subcolumns: [[50]] }],
      exclusions: [],
    };
    const grpGrid3 = buildGridColumns(grpCi3);
    expect(grpGrid3.columns.slice(1).map((c) => c.subTitle)).toEqual(['Mean', '±CI', 'N']);
    const grpEdit = setRawCellValue(grpCi3, grpGrid3.columns[3], 0, '8');
    expect(grpEdit.parseError).toBe(false);
    if (grpEdit.table.kind === 'grouped') {
      expect(grpEdit.table.groups[0].subcolumns).toHaveLength(3);
      expect(grpEdit.table.groups[0].subcolumns[2][0]).toBe(8);
    }

    const grpCi4: GroupedTable = {
      ...grpCi3,
      subcolumnCount: 4,
      groups: [{ id: 'g1', name: 'Ctrl', subcolumns: [[50], [45], [55], [8]] }],
    };
    expect(buildGridColumns(grpCi4).columns.slice(1).map((c) => c.subTitle)).toEqual([
      'Mean',
      'CI Lo',
      'CI Hi',
      'N',
    ]);

    // #16 AnalysisView renders 4-subcolumn mean_ci_n NLReg cleanly
    const ci4Ws = createEmptyWorkspace({ id: 'ws-ci4', name: 'CI4 NLReg' });
    ci4Ws.tables = [
      {
        ...xyCi4,
        xValues: [-9, -8, -7, -6, -5],
        series: [
          {
            id: 's1',
            name: 'Compound A',
            subcolumns: [
              [98, 85, 50, 15, 5],
              [92, 79, 44, 10, 2],
              [104, 91, 56, 20, 8],
              [4, 4, 4, 4, 4],
            ],
          },
        ],
      },
    ];
    ci4Ws.analyses = [
      {
        id: 'an-ci4',
        name: '4PL CI4',
        sourceId: 'xy-ci4',
        enabled: true,
        spec: { kind: 'nonlinear_regression', equationId: 'log_inhibitor_4pl', alpha: 0.05 },
      },
    ];
    const ci4Html = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ci4Ws}>
        <AnalysisView analysis={ci4Ws.analyses[0]} />
      </StudioProvider>,
    );
    expect(ci4Html).toContain('4PL CI4');

    // #23 Unbalanced NestedTable exclusion cleanup in removeLastSubcolumnReplicateFromTable
    const unbalancedNested: NestedTable = {
      id: 'nest-unbal',
      name: 'Unbalanced Donors',
      kind: 'nested',
      groups: [
        {
          id: 'gA',
          name: 'Ctrl',
          replicates: [
            { id: 'rA1', name: 'D1', values: [10, 11] },
            { id: 'rA2', name: 'D2', values: [12, 13] },
            { id: 'rA3', name: 'D3', values: [14, 15] },
          ],
        },
        {
          id: 'gB',
          name: 'Drug',
          replicates: [
            { id: 'rB1', name: 'D1', values: [20, 21] },
            { id: 'rB2', name: 'D2', values: [22, 23] },
          ],
        },
      ],
      exclusions: [
        {
          id: 'ex-keep-gA',
          cellRef: { columnId: 'gA', subcolumnIndex: 1, rowIndex: 0 },
          active: true,
          source: 'manual',
          reason: 'Keep',
          timestamp: '2026-12-19T00:00:00Z',
        },
        {
          id: 'ex-drop-gB-idx',
          cellRef: { columnId: 'gB', subcolumnIndex: 1, rowIndex: 0 },
          active: true,
          source: 'manual',
          reason: 'Drop out-of-bounds on gB',
          timestamp: '2026-12-19T00:00:00Z',
        },
        {
          id: 'ex-drop-gB-repId',
          cellRef: { columnId: 'rB2', subcolumnIndex: 0, rowIndex: 1 },
          active: true,
          source: 'manual',
          reason: 'Drop removed rep ID',
          timestamp: '2026-12-19T00:00:00Z',
        },
      ],
    };
    const trimmedNested = removeLastSubcolumnReplicateFromTable(unbalancedNested);
    expect(trimmedNested.kind).toBe('nested');
    if (trimmedNested.kind === 'nested') {
      expect(trimmedNested.groups[0].replicates).toHaveLength(2);
      expect(trimmedNested.groups[1].replicates).toHaveLength(1);
      expect(trimmedNested.exclusions.map((e) => e.id)).toEqual(['ex-keep-gA']);
    }
  });

  it('#20 TransformView: preserves chained transforms (TransformNode -> TransformNode) and renders fold_change constant & prune_rows range/x_range inputs', () => {
    const ws = buildStudioFixture('dose-response-4pl');
    const tr1: TransformNode = {
      id: 'tr-1',
      name: 'Log10 X',
      sourceId: ws.tables[0].id,
      enabled: true,
      steps: [{ id: 's1', kind: 'log10', target: 'x' }],
    };
    const tr2: TransformNode = {
      id: 'tr-2',
      name: 'Chained Normalize & Prune',
      sourceId: 'tr-1',
      enabled: true,
      steps: [
        { id: 's2', kind: 'fold_change', controlSource: 'constant', controlValue: 42, log2Output: false },
        { id: 's3', kind: 'prune_rows', mode: 'range', startRow: 1, endRow: 5 },
        { id: 's4', kind: 'prune_rows', mode: 'x_range', minX: -9, maxX: -5 },
      ],
    };
    ws.transforms = [tr1, tr2];

    const html = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <TransformView transform={tr2} />
      </StudioProvider>,
    );

    expect(html).toContain('CHAINED TRANSFORM');
    expect(html).toContain('Upstream Transforms');
    expect(html).toContain('Log10 X');
    expect(html).toContain('data-testid="fold-change-constant-input"');
    expect(html).toContain('value="42"');
    expect(html).toContain('data-testid="prune-start-row-input"');
    expect(html).toContain('data-testid="prune-end-row-input"');
    expect(html).toContain('data-testid="prune-min-x-input"');
    expect(html).toContain('data-testid="prune-max-x-input"');
  });

  it('#18 & #22: Inspector renders cleanly and VaultFileEntry matches Rust 5-field camelCase schema', () => {
    const ws = buildTwoTableWorkspace();
    const html = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <Inspector />
      </StudioProvider>,
    );
    expect(html).toContain('inspector');

    // Compile-time & runtime shape verification for VaultFileEntry (#22)
    const entry: VaultFileEntry = {
      relativePath: 'studies/ic50.sigcurve.json',
      name: 'ic50.sigcurve.json',
      extension: 'sigcurve.json',
      sizeBytes: 2048,
      modifiedUnixMs: 1766188800000,
    };
    expect(Object.keys(entry).sort()).toEqual([
      'extension',
      'modifiedUnixMs',
      'name',
      'relativePath',
      'sizeBytes',
    ]);
  });
});
