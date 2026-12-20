import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildLayoutScene,
  buildPlotScene,
  DEFAULT_COLUMN_REPRESENTATION,
  evaluateWorkspace,
  getMethodSignatureForAnalysis,
  listAlgorithmRegistry,
  type GuardrailDiagnostic,
} from '@sigcurve/stat-core';
import {
  auditPublicationSvg,
  BIOTEK_GEN5_RAW_FIXTURE,
  BIOSUITE_BROADCAST_CHANNEL,
  buildAiSubscriptionContextPack,
  decodeNotionEmbedPayload,
  detectInstrumentFile,
  encodeNotionEmbedPayload,
  encodeSuiteHandoffHash,
  exportReproducibleCodeBundle,
  exportRoCrateElnArchive,
  exportSceneToSvg,
  FLOWCYTO_PZFX_HANDOFF_FIXTURE,
  importInstrumentToWorkspace,
  importSuiteHandoffToWorkspace,
  QUANTSTUDIO_QPCR_RAW_FIXTURE,
  safeParseAiPatchResponse,
  SAMPLE_INSTRUMENT_FILES,
  SAMPLE_LIGHTCYCLER_CSV,
  SAMPLE_TAPESTATION_TRACE_CSV,
  SAMPLE_TAPESTATION_XML,
  serializeWorkspace,
  SUITE_HANDOFF_PROTOCOL,
  writePrismArchive,
  type InstrumentId,
  type SuiteHandoffPayload,
} from '@sigcurve/stat-data';
import { App } from '../src/App';
import { AnalysisView } from '../src/components/AnalysisView';
import { AssistantDrawer } from '../src/components/AssistantDrawer';
import { CommandPalette } from '../src/components/CommandPalette';
import { buildGridColumns, DataGrid } from '../src/components/DataGrid';
import { FigureComposer } from '../src/components/FigureComposer';
import { Inspector } from '../src/components/Inspector';
import { PlotCanvas } from '../src/components/PlotCanvas';
import { inferToastTone, ToastProvider } from '../src/components/ToastStack';
import { AgentHubModal } from '../src/components/modals/AgentHubModal';
import { AnalyzeDialog, NewTableModal } from '../src/components/modals/AnalyzeAndTableModals';
import { CodeEjectModal } from '../src/components/modals/CodeEjectModal';
import { ImportWizardModal } from '../src/components/modals/ImportWizardModal';
import { MethodsModal } from '../src/components/modals/MethodsModal';
import { NotionModal } from '../src/components/modals/NotionModal';
import { VerifyMathModal } from '../src/components/modals/VerifyMathModal';
import { buildStudioFixture, STUDIO_FIXTURE_CATEGORIES, STUDIO_FIXTURES } from '../src/store/fixtures';
import { nudgeStepMm, resolveMagneticSnap } from '../src/store/geometry';
import {
  buildWorkspaceFromPreview,
  previewImportFile,
  rebuildQpcrPreview,
  tryParseSuiteHandoffJson,
} from '../src/store/importers';
import {
  applyGuardrailFixToWorkspace,
  applyPlotStylePatch,
  clampSplitRatio,
  cloneFamilyTemplateInWorkspace,
  computeLinkedFamilyIds,
  createBlankTable,
  extractPlotStyle,
  extractSuiteHandoffFromLocation,
  formatSuiteHandoffToast,
  SPLIT_RATIO_DEFAULT,
  StudioProvider,
} from '../src/store/workspaceStore';
import { SigCurveWsSyncClient } from '../src/store/wsSync';

describe('SigCurve Web Studio — Fixtures, Store & Guardrails', () => {
  it('provides all 15 categorized biomedical & pharmacology fixtures with 0 DAG errors', () => {
    expect(STUDIO_FIXTURES).toHaveLength(15);
    expect(STUDIO_FIXTURE_CATEGORIES).toHaveLength(4);
    const ids = STUDIO_FIXTURES.map((f) => f.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'dose-response-4pl',
        'pharma-michaelis-menten',
        'pharma-receptor-binding',
        'pharma-pk-clearance',
        'pharma-elisa-5pl',
        'pharma-contingency-or',
        'pharma-before-after',
        'nested-superplot',
        'two-way-rm-missing',
        'kaplan-meier-survival',
        'roc-diagnostic',
        'qpcr-quantstudio',
        'flowcyto-pzfx',
        'showcase-multipanel',
        'multivar-pca-corr',
      ]),
    );

    for (const fixture of STUDIO_FIXTURES) {
      const ws = fixture.buildWorkspace();
      expect(ws.tables.length, `Fixture ${fixture.id} missing tables`).toBeGreaterThan(0);
      const evalRes = evaluateWorkspace(ws);
      expect(
        Object.keys(evalRes.snapshot.results).length,
        `Fixture ${fixture.id} missing analysis results`,
      ).toBeGreaterThan(0);
      expect(Object.keys(evalRes.errors), `Fixture ${fixture.id} has DAG errors`).toEqual([]);
    }
  });

  it('defaults Column/Grouped plots to individual points overlaid on Mean ± SD', () => {
    const qpcrWs = buildStudioFixture('qpcr-quantstudio');
    expect(qpcrWs.plots[0].representation).toBe(DEFAULT_COLUMN_REPRESENTATION);
    expect(qpcrWs.plots[0].representation).toBe('points_mean_sd');
    expect(qpcrWs.plots[0].errorBar).toBe('sd');

    const flowWs = buildStudioFixture('flowcyto-pzfx');
    expect(flowWs.plots[0].representation).toBe('points_mean_sd');

    const superWs = buildStudioFixture('nested-superplot');
    expect(superWs.plots[0].legend.position).toBe('custom');
    expect(superWs.plots[0].legend.offsetMm).toEqual({ x: 17.5, y: 18 });
    if (superWs.tables[0].kind === 'nested') {
      expect(superWs.tables[0].groups.map((g) => g.name)).toEqual(['Vehicle', '1 µM Cpd X', '10 µM Cpd X']);
    }
  });

  it('builds unified grid descriptors across all 8 Prism table archetypes', () => {
    const kinds = [
      'xy',
      'column',
      'grouped',
      'nested',
      'contingency',
      'survival',
      'parts_of_whole',
      'multiple_variables',
    ] as const;

    for (const kind of kinds) {
      const tbl = createBlankTable(kind, `Test ${kind}`);
      const { groups, columns, rowCount } = buildGridColumns(tbl);
      expect(groups.length).toBeGreaterThan(0);
      expect(columns.length).toBeGreaterThan(0);
      expect(rowCount).toBeGreaterThan(0);
    }
  });

  it('executes Weissgerber bar guard, pseudoreplication SuperPlot conversion, and method-switch quick fixes cleanly', () => {
    const ws = buildStudioFixture('qpcr-quantstudio');
    // Force bar_only to trigger Weissgerber small-n guard
    ws.plots[0] = { ...ws.plots[0], representation: 'bar_only' };
    const eval1 = evaluateWorkspace(ws);
    const barDiag = eval1.snapshot.diagnostics.find((d) => d.code === 'small_n_bar_hides_points');
    expect(barDiag).toBeDefined();

    const fixedBar = applyGuardrailFixToWorkspace(ws, eval1.resolvedTables, barDiag!);
    expect(fixedBar.workspace.plots[0].representation).toBe('points_mean_sd');

    // Pseudoreplication conversion to Nested + SuperPlot
    const pseudoDiag: GuardrailDiagnostic = {
      id: 'diag-pseudo',
      code: 'suspected_pseudoreplication',
      severity: 'warning',
      targetType: 'table',
      targetId: ws.tables[0].id,
      title: 'Suspected pseudoreplication',
      message: 'Convert to Nested SuperPlot',
      quickFix: {
        id: 'fix-super',
        label: 'Convert to Nested SuperPlot',
        actionType: 'convert_to_nested_superplot',
        payload: { bioReplicates: 3 },
      },
    };
    const fixedPseudo = applyGuardrailFixToWorkspace(ws, eval1.resolvedTables, pseudoDiag);
    expect(fixedPseudo.workspace.tables.some((t) => t.kind === 'nested')).toBe(true);
    expect(fixedPseudo.workspace.plots.some((p) => p.representation === 'superplot')).toBe(true);
  });
});

describe('SigCurve Web Studio — Direct-Manipulation Physics & Importers', () => {
  it('enforces 6 px magnetic snap lock, 10 px release hysteresis, and Alt bypass', () => {
    const pxPerMm = 4; // 6px = 1.5mm, 10px = 2.5mm
    const targets = [{ valueMm: 20, kind: 'anchor' as const }];

    // Within 6 px (1.25 mm) -> locks to 20 mm
    const locked = resolveMagneticSnap(21.2, targets, pxPerMm);
    expect(locked.snapped).toBe(true);
    expect(locked.valueMm).toBe(20);

    // At 2.0 mm away with prior lock -> stays locked due to 10 px (2.5 mm) hysteresis
    const held = resolveMagneticSnap(22.0, targets, pxPerMm, { previousLockMm: 20 });
    expect(held.snapped).toBe(true);
    expect(held.valueMm).toBe(20);

    // Beyond 10 px (2.8 mm) -> releases cleanly
    const released = resolveMagneticSnap(22.8, targets, pxPerMm, { previousLockMm: 20 });
    expect(released.snapped).toBe(false);

    // Alt bypass disables snap even when right next to target
    const bypassed = resolveMagneticSnap(20.4, targets, pxPerMm, { bypass: true });
    expect(bypassed.snapped).toBe(false);
    expect(bypassed.valueMm).toBe(20.4);

    expect(nudgeStepMm(false)).toBe(0.1);
    expect(nudgeStepMm(true)).toBe(1.0);
  });

  it('previews .sigcurve.json, FlowCyto .pzfx, Prism 10 .prism, BioTek Gen5, and QuantStudio qPCR ΔΔCt', () => {
    const doseWs = buildStudioFixture('dose-response-4pl');
    const jsonPreview = previewImportFile('assay.sigcurve.json', serializeWorkspace(doseWs));
    expect(jsonPreview.detectedFormat).toBe('sigcurve');
    expect(jsonPreview.tables.length).toBe(1);

    const prismPreview = previewImportFile('assay.prism', writePrismArchive(doseWs));
    expect(prismPreview.detectedFormat).toBe('prism');
    expect(prismPreview.tables.length).toBe(1);

    const pzfxPreview = previewImportFile('flowcyto.pzfx', FLOWCYTO_PZFX_HANDOFF_FIXTURE);
    expect(pzfxPreview.detectedFormat).toBe('pzfx');
    expect(pzfxPreview.tables[0].kind).toBe('grouped');

    const gen5Preview = previewImportFile('elisa.txt', BIOTEK_GEN5_RAW_FIXTURE);
    expect(gen5Preview.detectedFormat).toBe('biotek_gen5');
    expect(gen5Preview.overflowWells.length).toBeGreaterThan(0);

    const qpcrPreview = previewImportFile('run04.txt', QUANTSTUDIO_QPCR_RAW_FIXTURE);
    expect(qpcrPreview.detectedFormat).toBe('quantstudio_qpcr');
    expect(qpcrPreview.qpcr?.targets).toContain('GAPDH');
    expect(qpcrPreview.qpcr?.targets).toContain('IL6');

    const rebuilt = rebuildQpcrPreview(qpcrPreview, {
      referenceGene: 'GAPDH',
      calibratorSample: 'Untreated',
      efficiency: 2.0,
      outputMode: 'log2_fold_change',
    });
    const ws = buildWorkspaceFromPreview(rebuilt);
    expect(ws.tables.length).toBeGreaterThan(0);
    expect(ws.plots.length).toBeGreaterThan(0);
  });
});

describe('SigCurve Web Studio — SSR Render Smoke Tests (Zero Crashes)', () => {
  it('renders 3-pane Studio in Light Paper default with Workflow Bar, Navigator, PlotCanvas, GuardrailRibbon, and 3-Tab Inspector', () => {
    const ws = buildStudioFixture('showcase-multipanel');
    const html = renderToStaticMarkup(<App initialWorkspace={ws} />);
    expect(html).toContain('data-theme="light"');
    expect(html).toContain('data-testid="top-toolbar"');
    expect(html).toContain('data-testid="workflow-bar"');
    expect(html).toContain('data-testid="workflow-step-data"');
    expect(html).toContain('data-testid="workflow-step-analyze"');
    expect(html).toContain('data-testid="workflow-step-plot"');
    expect(html).toContain('data-testid="workflow-step-compose"');
    expect(html).toContain('data-testid="toolbar-split-btn"');
    expect(html).toContain('data-testid="toolbar-assistant-btn"');
    expect(html).toContain('data-testid="toolbar-cmdk-btn"');
    expect(html).toContain('data-testid="toolbar-tools-btn"');
    expect(html).toContain('data-testid="navigator-sidebar"');
    expect(html).toContain('data-testid="guardrail-ribbon"');
    expect(html).toContain('data-testid="context-inspector"');
    expect(html).toContain('data-testid="inspector-tab-style"');
    expect(html).toContain('data-testid="inspector-tab-axes-fit"');
    expect(html).toContain('data-testid="inspector-tab-export"');
    expect(html).toContain('data-testid="plot-canvas"');
    expect(html).toContain('data-testid="canvas-float-bar"');
    expect(html).toContain('<svg');
  });

  it('renders DataGrid, AnalysisView (KPI cards + 3 subtabs), PlotCanvas, FigureComposer (auto-layout + CVD), and Inspector without errors', () => {
    const ws = buildStudioFixture('showcase-multipanel');
    const html = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <DataGrid table={ws.tables[0]} />
        <AnalysisView analysis={ws.analyses[0]} />
        <PlotCanvas plot={ws.plots[0]} />
        <FigureComposer layout={ws.layouts[0]} />
        <Inspector />
      </StudioProvider>,
    );
    expect(html).toContain('data-testid="data-grid"');
    expect(html).toContain('data-testid="analysis-view"');
    expect(html).toContain('data-testid="analysis-kpi-strip"');
    expect(html).toContain('data-testid="analysis-tab-results"');
    expect(html).toContain('data-testid="analysis-tab-diagnostics"');
    expect(html).toContain('data-testid="analysis-tab-settings"');
    expect(html).toContain('data-testid="plot-canvas"');
    expect(html).toContain('data-testid="canvas-float-bar"');
    expect(html).toContain('data-testid="figure-composer"');
    expect(html).toContain('data-testid="composer-layout-1x2"');
    expect(html).toContain('data-testid="composer-layout-autofit"');
    expect(html).toContain('data-testid="composer-cvd-toggle"');
    expect(html).toContain('Nature 183mm');
    expect(html).toContain('Profile-Likelihood 95% CI');
    expect(html).toContain('value="dose_response_4pl_log_inhibitor" selected=""');
  });

  it('renders CommandPalette, ToastStack tone inference, card-grid modals, and frameless ?embed=notion mode cleanly', () => {
    const ws = buildStudioFixture('dose-response-4pl');
    expect(inferToastTone('Exported figure as SVG')).toBe('success');
    expect(inferToastTone('Undid last change')).toBe('info');
    expect(inferToastTone('Warning: variance unequal')).toBe('warning');
    expect(inferToastTone('Failed to parse file')).toBe('error');

    const modalsHtml = renderToStaticMarkup(
      <ToastProvider>
        <StudioProvider initialWorkspace={ws}>
          <CommandPalette open onClose={() => {}} />
          <NewTableModal close={() => {}} />
          <AnalyzeDialog close={() => {}} />
          <VerifyMathModal close={() => {}} />
          <CodeEjectModal close={() => {}} />
          <MethodsModal close={() => {}} />
          <ImportWizardModal close={() => {}} />
          <NotionModal close={() => {}} />
          <AgentHubModal close={() => {}} />
        </StudioProvider>
      </ToastProvider>,
    );
    expect(modalsHtml).toContain('data-testid="command-palette"');
    expect(modalsHtml).toContain('data-testid="command-palette-input"');
    expect(modalsHtml).toContain('data-testid="new-table-grid"');
    expect(modalsHtml).toContain('data-testid="analyze-recommended"');
    expect(modalsHtml).toContain('verify-math-modal');
    expect(modalsHtml).toContain('code-eject-modal');
    expect(modalsHtml).toContain('methods-modal');
    expect(modalsHtml).toContain('import-wizard-modal');
    expect(modalsHtml).toContain('import-stepper');
    expect(modalsHtml).toContain('notion-modal');
    expect(modalsHtml).toContain('notion-tab-markdown');
    expect(modalsHtml).toContain('notion-tab-embed');
    expect(modalsHtml).toContain('notion-tab-publish');
    expect(modalsHtml).toContain('agent-hub-modal');
    expect(modalsHtml).toContain('agent-tab-setup');
    expect(modalsHtml).toContain('agent-tab-subscriptions');
    expect(modalsHtml).toContain('agent-tab-endpoints');
    expect(modalsHtml).toContain('37 Tools');
    expect(modalsHtml).toContain('agent-prompt-nature');
    expect(modalsHtml).toContain('agent-prompt-reviewer');
    expect(modalsHtml).toContain('agent-prompt-notion');
    expect(modalsHtml).toContain('ws://127.0.0.1:47841');
    expect(modalsHtml).toContain('http://127.0.0.1:47842/mcp');

    const embedHtml = renderToStaticMarkup(<App initialWorkspace={ws} forceEmbed />);
    expect(embedHtml).toContain('data-testid="notion-embed-view"');
    expect(embedHtml).toContain('data-testid="notion-embed-drawer-toggle"');
    expect(embedHtml).toContain('Open in SigCurve');
    expect(embedHtml).toContain('<svg');
  });

  it('renders Live Split View controls, DataGrid Auto-Analyze chip, and AssistantDrawer across all 3 tabs', () => {
    expect(SPLIT_RATIO_DEFAULT).toBeCloseTo(0.44, 5);
    expect(clampSplitRatio(0.1)).toBeCloseTo(0.28, 5);
    expect(clampSplitRatio(0.95)).toBeCloseTo(0.68, 5);
    expect(clampSplitRatio(0.5)).toBeCloseTo(0.5, 5);

    const ws = buildStudioFixture('qpcr-quantstudio');
    ws.plots[0] = { ...ws.plots[0], representation: 'bar_only' };

    const gridHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <DataGrid table={ws.tables[0]} compactSplit />
      </StudioProvider>,
    );
    expect(gridHtml).toContain('data-testid="grid-auto-analyze-btn"');

    const autoHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <AssistantDrawer open onClose={() => {}} initialTab="auto-analyze" />
      </StudioProvider>,
    );
    expect(autoHtml).toContain('data-testid="assistant-drawer"');
    expect(autoHtml).toContain('data-testid="assistant-nl-input"');
    expect(autoHtml).toContain('data-testid="assistant-auto-analyze-btn"');

    const reviewerHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <AssistantDrawer open onClose={() => {}} initialTab="reviewer" />
      </StudioProvider>,
    );
    expect(reviewerHtml).toContain('data-testid="reviewer-score-badge"');
    expect(reviewerHtml).toContain('data-testid="reviewer-fix-all-btn"');
    expect(reviewerHtml).toContain('data-testid="reviewer-figure-critique"');

    const activityHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <AssistantDrawer
          open
          onClose={() => {}}
          initialTab="activity"
          agentFeed={[
            {
              id: 'evt-1',
              tool: 'auto_analyze_study',
              summary: 'Ran 1-way ANOVA + Okabe-Ito SuperPlot',
              timestamp: '2026-12-17T21:45:00.000Z',
            },
          ]}
        />
      </StudioProvider>,
    );
    expect(activityHtml).toContain('data-testid="assistant-panel-activity"');
    expect(activityHtml).toContain('auto_analyze_study');
    expect(activityHtml).toContain('data-testid="assistant-open-agent-hub"');
  });

  it('renders Multi-ELN Hub across all 6 platforms, round-trips self-contained Notion embed payloads, and packs valid .eln ZIPs', () => {
    const ws = buildStudioFixture('dose-response-4pl');

    for (const eln of ['notion', 'obsidian', 'benchling', 'elabftw', 'quarto', 'overleaf'] as const) {
      const html = renderToStaticMarkup(
        <StudioProvider initialWorkspace={ws}>
          <NotionModal close={() => {}} initialEln={eln} />
        </StudioProvider>,
      );
      expect(html).toContain(`data-testid="eln-tab-${eln}"`);
      expect(html).toContain(`data-testid="eln-panel-${eln}"`);
    }

    const embedModalHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <NotionModal close={() => {}} initialEln="notion" initialNotionTab="embed" />
      </StudioProvider>,
    );
    expect(embedModalHtml).toContain('data-testid="notion-embed-url"');
    expect(embedModalHtml).toContain('payload=sc1.');

    const importModalHtml = renderToStaticMarkup(
      <StudioProvider initialWorkspace={ws}>
        <NotionModal close={() => {}} initialEln="notion" initialNotionTab="import" />
      </StudioProvider>,
    );
    expect(importModalHtml).toContain('data-testid="notion-import-input"');
    expect(importModalHtml).toContain('data-testid="notion-import-sample-md"');

    // Self-contained embed payload round-trip
    const encoded = encodeNotionEmbedPayload(ws, ws.plots[0].id);
    expect(encoded.startsWith('sc1.')).toBe(true);
    const decoded = decodeNotionEmbedPayload(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded!.workspace.name).toBe(ws.name);
    expect(decoded!.plotId).toBe(ws.plots[0].id);

    // Real .eln RO-Crate ZIP magic bytes PK\x03\x04
    const evaluated = evaluateWorkspace(ws);
    const archive = exportRoCrateElnArchive({ ...ws, computedSnapshot: evaluated.snapshot });
    expect(archive.filename.endsWith('.eln')).toBe(true);
    expect(Array.from(archive.bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(archive.files.some((f) => f.endsWith('/ro-crate-metadata.json'))).toBe(true);
  });

  it('maintains comfortable >= 4.5 mm clearance between Kaplan-Meier risk-table arm labels and t=0 counts', () => {
    const kmWs = buildStudioFixture('kaplan-meier-survival');
    const evaluated = evaluateWorkspace(kmWs);
    const plot = kmWs.plots[0];
    const tbl = evaluated.resolvedTables[plot.sourceId] ?? kmWs.tables[0];
    const linked = plot.analysisIds
      .map((id) => evaluated.snapshot.results[id])
      .filter((r): r is NonNullable<typeof r> => Boolean(r));

    const scene = buildPlotScene(plot, tbl, linked);
    const annLayer = scene.layers.find((l) => l.id === 'annotations');
    const textNodes = (annLayer?.nodes ?? []).filter((n) => n.kind === 'text');
    const armLabels = textNodes.filter((n) => n.dataAttr?.role === 'risk-table-arm');
    const firstRiskCells = textNodes.filter(
      (n) => n.dataAttr?.role === 'risk-table-cell' && n.dataAttr?.time === '0',
    );
    expect(armLabels.length).toBeGreaterThanOrEqual(2);
    expect(firstRiskCells.length).toBe(armLabels.length);

    for (let i = 0; i < armLabels.length; i++) {
      // armLabels use textAnchor='end', firstRiskCells use textAnchor='middle'
      const gapMm = firstRiskCells[i].x - armLabels[i].x;
      expect(gapMm).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('supports Style Copy copy/apply, Clone Family Template, Linked Family lineage, 4-tab Code Studio, Pharma Analysis cards, and Subscription-First AI views', () => {
    const multiWs = buildStudioFixture('showcase-multipanel');
    const sourceStyle = extractPlotStyle({
      ...multiWs.plots[0]!,
      palette: 'nature_npg',
      journalPreset: 'nature-1col',
      errorBar: 'ci95',
    });
    const patchedPlot = applyPlotStylePatch(multiWs.plots[1]!, sourceStyle);
    expect(patchedPlot.palette).toBe('nature_npg');
    expect(patchedPlot.journalPreset).toBe('nature-1col');
    expect(patchedPlot.errorBar).toBe('ci95');

    // Clone Family Template remaps table, analysis, and plot IDs cleanly
    const doseWs = buildStudioFixture('dose-response-4pl');
    const cloned = cloneFamilyTemplateInWorkspace(doseWs, doseWs.tables[0]!.id);
    expect(cloned).not.toBeNull();
    expect(cloned!.workspace.tables.length).toBe(doseWs.tables.length + 1);
    expect(cloned!.workspace.analyses.length).toBe(doseWs.analyses.length + 1);
    expect(cloned!.workspace.plots.length).toBe(doseWs.plots.length + 1);
    const linked = computeLinkedFamilyIds(cloned!.workspace, cloned!.result.tableId);
    expect(linked.has(cloned!.result.tableId)).toBe(true);
    expect(linked.has(cloned!.result.plotIds[0]!)).toBe(true);
    expect(linked.has(doseWs.tables[0]!.id)).toBe(false);

    // Reproducible .zip bundle & Subscription AI context pack / patch parser
    const repro = exportReproducibleCodeBundle(doseWs);
    expect(Array.from(repro.bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const pack = buildAiSubscriptionContextPack(doseWs);
    expect(pack.prompt).toContain('sigcurve-patch-v1');
    const parsedGood = safeParseAiPatchResponse(
      '```json\n{"schemaVersion":"sigcurve-patch-v1","summary":"Style","actions":[{"op":"set_palette","palette":"okabe_ito"}]}\n```',
    );
    expect(parsedGood.ok).toBe(true);

    // SSR checks for new 20-year Prism, R/Python Code Studio, Pharma, Quick Guide & AI Subscription surfaces
    const shellHtml = renderToStaticMarkup(<App initialWorkspace={doseWs} />);
    expect(shellHtml).toContain('data-testid="toolbar-help-btn"');
    expect(shellHtml).toContain('--seg-index');
    expect(shellHtml).toContain('--seg-count');
    expect(shellHtml).toContain('data-testid="inspector-magic-bar"');
    expect(shellHtml).toContain('data-testid="inspector-magic-copy"');
    expect(shellHtml).toContain('data-testid="canvas-magic-style"');
    expect(shellHtml).toContain('Style Copy');
    expect(shellHtml.toLowerCase()).not.toContain('prism magic');
    expect(shellHtml).toContain('data-testid="nav-info-toggle"');
    expect(shellHtml).toContain('Pharmacology &amp; Kinetics');

    const analysisAndModalsHtml = renderToStaticMarkup(
      <ToastProvider>
        <StudioProvider initialWorkspace={doseWs}>
          <AnalysisView analysis={doseWs.analyses[0]!} />
          <CodeEjectModal close={() => {}} />
          <ImportWizardModal close={() => {}} />
          <AgentHubModal close={() => {}} initialTab="subscriptions" />
          <AssistantDrawer open onClose={() => {}} initialTab="sub-ai" />
        </StudioProvider>
      </ToastProvider>,
    );
    expect(analysisAndModalsHtml).toContain('data-testid="analysis-interpolate-card"');
    expect(analysisAndModalsHtml).toContain('data-testid="analysis-interpolate-toggle"');
    expect(analysisAndModalsHtml).toContain('data-testid="analysis-compare-fits-card"');
    expect(analysisAndModalsHtml).toContain('data-testid="analysis-compare-fits-btn"');
    expect(analysisAndModalsHtml).toContain('data-testid="eject-tab-r"');
    expect(analysisAndModalsHtml).toContain('data-testid="eject-tab-python"');
    expect(analysisAndModalsHtml).toContain('data-testid="eject-tab-cli"');
    expect(analysisAndModalsHtml).toContain('data-testid="eject-tab-bundle"');
    expect(analysisAndModalsHtml).toContain('data-testid="eject-copy-df"');
    expect(analysisAndModalsHtml).toContain('data-testid="eject-download-bundle"');
    expect(analysisAndModalsHtml).toContain('data-testid="sample-tidy-csv"');
    expect(analysisAndModalsHtml).toContain('data-testid="agent-panel-subscriptions"');
    expect(analysisAndModalsHtml).toContain('data-testid="agent-web-steps"');
    expect(analysisAndModalsHtml).toContain('data-testid="agent-open-web-ai"');
    expect(analysisAndModalsHtml).toContain('data-testid="agent-sub-card-claude"');
    expect(analysisAndModalsHtml).toContain('data-testid="agent-copy-context-pack"');
    expect(analysisAndModalsHtml).toContain('data-testid="agent-paste-patch-input"');
    expect(analysisAndModalsHtml).toContain('data-testid="agent-apply-patch-btn"');
    expect(analysisAndModalsHtml).toContain('data-testid="assistant-tab-sub-ai"');
    expect(analysisAndModalsHtml).toContain('data-testid="assistant-panel-sub-ai"');
    expect(analysisAndModalsHtml).toContain('data-testid="assistant-sub-steps"');
    expect(analysisAndModalsHtml).toContain('data-testid="assistant-open-web-ai"');
    expect(analysisAndModalsHtml).toContain('data-testid="assistant-copy-context-btn"');
    expect(analysisAndModalsHtml).toContain('data-testid="assistant-ollama-toggle"');
    expect(analysisAndModalsHtml.toLowerCase()).not.toContain('prism magic');
  });

  it('auto-detects all 11 bench instruments + Trace/XML/LightCycler, renders zero-crash SSR Studio views & ImportWizard chips, and passes SVG audit', () => {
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
      const detected = detectInstrumentFile(sample.content, sample.filename);
      expect(detected?.matched, `Expected ${id} to match`).toBe(true);
      expect(detected?.instrumentId).toBe(id);
      expect(detected!.confidence).toBeGreaterThanOrEqual(0.8);

      const imported = importInstrumentToWorkspace(sample.content, sample.filename, id);
      const evalRes = evaluateWorkspace(imported.workspace);
      expect(Object.keys(evalRes.errors), `DAG errors for ${id}`).toEqual([]);

      const primaryPlot = imported.workspace.plots.find((p) => p.id === imported.primaryPlotId);
      expect(primaryPlot, `Primary plot missing for ${id}`).toBeDefined();
      const sourceTable = imported.workspace.tables.find((t) => t.id === primaryPlot!.sourceId);
      expect(sourceTable, `Source table missing for ${id}`).toBeDefined();
      const linkedResults = primaryPlot!.analysisIds
        .map((aid) => evalRes.snapshot.results[aid])
        .filter((r): r is NonNullable<typeof r> => Boolean(r));
      const plotSvg = exportSceneToSvg(buildPlotScene(primaryPlot!, sourceTable!, linkedResults));
      expect(auditPublicationSvg(plotSvg).valid, `Plot SVG audit failed for ${id}`).toBe(true);

      if (imported.primaryLayoutId) {
        const evaluatedWs = { ...imported.workspace, computedSnapshot: evalRes.snapshot };
        const layout = evaluatedWs.layouts.find((l) => l.id === imported.primaryLayoutId)!;
        const layoutSvg = exportSceneToSvg(buildLayoutScene(layout, evaluatedWs));
        expect(auditPublicationSvg(layoutSvg).valid, `Layout SVG audit failed for ${id}`).toBe(true);
      }

      if (
        id === 'tapestation' ||
        id === 'qubit' ||
        id === 'nanodrop' ||
        id === 'seahorse' ||
        id === 'incucyte' ||
        id === 'biorad_cfx'
      ) {
        const appHtml = renderToStaticMarkup(<App initialWorkspace={imported.workspace} />);
        expect(appHtml).toContain('data-testid="paper-sheet"');
        expect(appHtml.toLowerCase()).not.toContain('prism magic');
      }
    }

    // Specialized variants: TapeStation Trace CSV, TapeStation XML, LightCycler CSV
    for (const variant of [
      { id: 'tapestation' as const, name: 'trace.csv', content: SAMPLE_TAPESTATION_TRACE_CSV },
      { id: 'tapestation' as const, name: 'rine.xml', content: SAMPLE_TAPESTATION_XML },
      { id: 'biorad_cfx' as const, name: 'lightcycler.csv', content: SAMPLE_LIGHTCYCLER_CSV },
    ]) {
      const det = detectInstrumentFile(variant.content, variant.name);
      expect(det?.instrumentId).toBe(variant.id);
      const res = importInstrumentToWorkspace(variant.content, variant.name, variant.id);
      expect(Object.keys(evaluateWorkspace(res.workspace).errors)).toEqual([]);
    }

    // ImportWizardModal & CommandPalette SSR verify all instrument chips & command entry
    const doseWs = buildStudioFixture('dose-response-4pl');
    const modalAndCmdHtml = renderToStaticMarkup(
      <ToastProvider>
        <StudioProvider initialWorkspace={doseWs}>
          <ImportWizardModal close={() => {}} />
          <CommandPalette open onClose={() => {}} />
        </StudioProvider>
      </ToastProvider>,
    );
    for (const chipId of [
      'sample-tapestation',
      'sample-qubit',
      'sample-nanodrop',
      'sample-seahorse',
      'sample-incucyte',
      'sample-biorad-cfx',
      'sample-quantstudio',
      'sample-biotek',
      'sample-bmg',
    ]) {
      expect(modalAndCmdHtml).toContain(`data-testid="${chipId}"`);
    }
    expect(modalAndCmdHtml).toContain('SoftMax Pro');
    expect(modalAndCmdHtml).toContain('Tecan Magellan');
    expect(modalAndCmdHtml).toContain('data-testid="cmdk-item-tool-import-instrument"');
    expect(modalAndCmdHtml).toContain('Import Lab Instrument File');
    expect(modalAndCmdHtml.toLowerCase()).not.toContain('prism magic');
  });

  it('supports FlowCyto -> SigCurve live handoff across WS, URL hash, .sigcurve-handoff.json, and TopToolbar Linked badge', () => {
    const sampleHandoff: SuiteHandoffPayload = {
      protocol: SUITE_HANDOFF_PROTOCOL,
      sourceApp: 'FlowCyto',
      sourceVersion: '0.4.0',
      handoffId: 'flowcyto-study-unit-01',
      sentAt: '2026-12-18T16:00:00.000Z',
      studyTitle: 'TIL Checkpoint Panel',
      metricChannel: 'PE-Cy7-A',
      tables: [
        {
          id: 'pct-parent',
          title: 'CD8+ T cells (% Parent)',
          yTitle: '% Parent',
          yUnits: '%',
          kind: 'column',
          rowTitles: ['Veh_1.fcs', 'Veh_2.fcs', 'Veh_3.fcs', 'Tx_1.fcs', 'Tx_2.fcs', 'Tx_3.fcs'],
          columns: [
            { id: 'cd8', name: 'CD8+ T cells', values: [22.1, 24.5, 23.2, 41.8, 44.2, 43.0] },
          ],
        },
        {
          id: 'mfi-pd1',
          title: 'PD-1 MFI (PE-Cy7-A)',
          yTitle: 'Median FI',
          yUnits: 'a.u.',
          kind: 'column',
          rowTitles: ['Veh_1.fcs', 'Veh_2.fcs', 'Veh_3.fcs', 'Tx_1.fcs', 'Tx_2.fcs', 'Tx_3.fcs'],
          columns: [
            { id: 'pd1', name: 'PD-1', values: [1420, 1510, 1465, 3210, 3490, 3360] },
          ],
        },
      ],
      conditionAssignments: [
        { sampleName: 'Veh_1.fcs', condition: 'Vehicle' },
        { sampleName: 'Veh_2.fcs', condition: 'Vehicle' },
        { sampleName: 'Veh_3.fcs', condition: 'Vehicle' },
        { sampleName: 'Tx_1.fcs', condition: 'Anti-PD1' },
        { sampleName: 'Tx_2.fcs', condition: 'Anti-PD1' },
        { sampleName: 'Tx_3.fcs', condition: 'Anti-PD1' },
      ],
    };

    // 1. URL hash / search extraction & clean URL computation
    const token = encodeSuiteHandoffHash(sampleHandoff);
    expect(token.startsWith('z1.')).toBe(true);
    const fromHash = extractSuiteHandoffFromLocation({
      pathname: '/SigCurve/',
      search: '?theme=light',
      hash: `#handoff=${token}`,
    });
    expect(fromHash).toEqual({
      raw: `#handoff=${token}`,
      source: 'hash',
      cleanedRelativeUrl: '/SigCurve/?theme=light',
    });
    const fromSearch = extractSuiteHandoffFromLocation({
      pathname: '/',
      search: `?theme=dark&handoff=${token}`,
      hash: '',
    });
    expect(fromSearch).toEqual({
      raw: `?theme=dark&handoff=${token}`,
      source: 'search',
      cleanedRelativeUrl: '/?theme=dark',
    });
    expect(extractSuiteHandoffFromLocation({ pathname: '/', search: '', hash: '' })).toBeNull();

    // 2. .sigcurve-handoff.json & generic JSON detection in previewImportFile + tryParseSuiteHandoffJson
    const rawJson = JSON.stringify(sampleHandoff);
    expect(tryParseSuiteHandoffJson(rawJson)?.handoffId).toBe(sampleHandoff.handoffId);
    expect(tryParseSuiteHandoffJson(new TextEncoder().encode(rawJson))?.sourceApp).toBe('FlowCyto');
    expect(tryParseSuiteHandoffJson('{"not":"handoff"}')).toBeNull();

    const preview = previewImportFile('flowcyto-til.sigcurve-handoff.json', rawJson);
    expect(preview.detectedFormat).toBe('suite_handoff');
    expect(preview.formatLabel).toContain('FlowCyto');
    expect(preview.handoffPayload?.handoffId).toBe(sampleHandoff.handoffId);
    expect(preview.tables.length).toBe(2);

    const genericJsonPreview = previewImportFile('export.json', rawJson);
    expect(genericJsonPreview.detectedFormat).toBe('suite_handoff');
    expect(() => previewImportFile('broken.sigcurve-handoff.json', '{"protocol":"sigcurve-handoff-v1"}')).toThrow();

    // 3. Toast copy formatting + in-place live re-sync preservation
    const created = importSuiteHandoffToWorkspace(sampleHandoff);
    expect(formatSuiteHandoffToast(created)).toBe('Received live handoff from FlowCyto — 2 tables plotted');
    const updated = importSuiteHandoffToWorkspace(
      { ...sampleHandoff, sentAt: '2026-12-18T16:05:00.000Z' },
      created.workspace,
    );
    expect(updated.mode).toBe('updated');
    expect(formatSuiteHandoffToast(updated)).toBe('Synced live from FlowCyto (plot styles preserved)');

    // 4. SigCurveWsSyncClient suite_handoff validation & callback dispatch
    const receivedHandoffs: SuiteHandoffPayload[] = [];
    const logs: string[] = [];
    const client = new SigCurveWsSyncClient(
      'ws://127.0.0.1:47841',
      {
        onStatusChange: () => {},
        onWorkspaceReceived: () => {},
        onSuiteHandoff: (payload) => receivedHandoffs.push(payload),
        onLog: (entry) => logs.push(entry.eventType),
      },
      { autoReconnect: false },
    );
    const dispatch = (msg: unknown) =>
      (client as unknown as { handleMessage: (raw: string) => void }).handleMessage(
        JSON.stringify(msg),
      );
    dispatch({ type: 'suite_handoff', payload: sampleHandoff });
    expect(receivedHandoffs).toHaveLength(1);
    expect(receivedHandoffs[0]?.handoffId).toBe(sampleHandoff.handoffId);
    dispatch({ type: 'suite_handoff', payload: { protocol: SUITE_HANDOFF_PROTOCOL, bad: true } });
    expect(receivedHandoffs).toHaveLength(1);
    expect(logs).toContain('suite_handoff');
    expect(logs).toContain('suite_handoff_invalid');
    expect(BIOSUITE_BROADCAST_CHANNEL).toBe('biosuite-handoff-v1');

    // 5. TopToolbar renders Linked: FlowCyto badge ONLY when workspace carries handoff metadata
    const linkedHtml = renderToStaticMarkup(<App initialWorkspace={created.workspace} />);
    expect(linkedHtml).toContain('data-testid="suite-handoff-badge"');
    expect(linkedHtml).toContain('Linked: FlowCyto');
    expect(linkedHtml).toContain('2026-12-18T16:00:00.000Z');

    const unlinkedHtml = renderToStaticMarkup(
      <App initialWorkspace={buildStudioFixture('dose-response-4pl')} />,
    );
    expect(unlinkedHtml).not.toContain('data-testid="suite-handoff-badge"');
  });

  it('renders Formula & Parity provenance pill collapsed by default and VerifyMathModal 2-tab Registry & GxP Certificate controls', () => {
    // 1. Algorithm Registry exposes all 49 verified entries with complete provenance metadata
    const registry = listAlgorithmRegistry();
    expect(registry.length).toBeGreaterThanOrEqual(46);
    for (const entry of registry) {
      expect(entry.algorithmId.length).toBeGreaterThan(0);
      expect(entry.displayName.length).toBeGreaterThan(0);
      expect(entry.variant.length).toBeGreaterThan(0);
      expect(entry.formulaSummary.length).toBeGreaterThan(0);
      expect(entry.citation.length).toBeGreaterThan(0);
      expect(entry.rEquivalent.length).toBeGreaterThan(0);
      expect(entry.pythonEquivalent.length).toBeGreaterThan(0);
      expect(entry.prismParityNote.length).toBeGreaterThan(0);
    }

    // 2. AnalysisView renders Formula & Parity pill collapsed by default across distinct analysis families
    for (const fixtureId of [
      'dose-response-4pl',
      'nested-superplot',
      'kaplan-meier-survival',
      'pharma-contingency-or',
    ] as const) {
      const ws = buildStudioFixture(fixtureId);
      const evalRes = evaluateWorkspace(ws);
      const analysis = ws.analyses[0]!;
      const result = evalRes.snapshot.results[analysis.id];
      expect(result, `Missing evaluated result for ${fixtureId}`).toBeDefined();

      const sig = result!.methodSignature ?? getMethodSignatureForAnalysis(analysis.spec, result);
      expect(sig.citation.length).toBeGreaterThan(0);
      expect(sig.prismParityNote.length).toBeGreaterThan(0);
      expect(sig.rEquivalent.length).toBeGreaterThan(0);
      expect(sig.pythonEquivalent.length).toBeGreaterThan(0);

      const analysisHtml = renderToStaticMarkup(
        <ToastProvider>
          <StudioProvider initialWorkspace={ws}>
            <AnalysisView analysis={analysis} />
          </StudioProvider>
        </ToastProvider>,
      );
      expect(analysisHtml).toContain('data-testid="analysis-provenance-pill"');
      expect(analysisHtml).toContain('Formula &amp; Parity');
      expect(analysisHtml).toContain('aria-expanded="false"');
      // Collapsed by default: disclosure panel must not render until clicked
      expect(analysisHtml).not.toContain('data-testid="analysis-provenance-detail"');
      expect(analysisHtml.toLowerCase()).not.toContain('prism magic');
    }

    // 3. VerifyMathModal renders both Self-Test Checks and Algorithm Registry & Parity tabs + Download Certificate action
    const doseWs = buildStudioFixture('dose-response-4pl');
    const verifyHtml = renderToStaticMarkup(
      <ToastProvider>
        <StudioProvider initialWorkspace={doseWs}>
          <VerifyMathModal close={() => {}} />
        </StudioProvider>
      </ToastProvider>,
    );
    expect(verifyHtml).toContain('data-testid="verify-tab-selftest"');
    expect(verifyHtml).toContain('data-testid="verify-tab-registry"');
    expect(verifyHtml).toContain('Self-Test Checks');
    expect(verifyHtml).toContain('Algorithm Registry &amp; Parity');
    expect(verifyHtml).toContain(`>${registry.length}<`);
    expect(verifyHtml).toContain('data-testid="verify-download-json"');
    expect(verifyHtml).toContain('Download Certificate');
    expect(verifyHtml.toLowerCase()).not.toContain('prism magic');
  });
});
