import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { STUDIO_FIXTURES, STUDIO_FIXTURE_CATEGORIES } from '../store/fixtures';
import {
  downloadSceneExport,
  downloadWorkspaceExport,
  saveGeneratedFile,
  slugFilename,
  type SceneExportFormat,
} from '../store/importers';
import type { PowerPointTarget } from '../store/powerpoint';
import { buildResolvedLayoutScene, buildResolvedPlotScene } from '../store/plotScene';
import { resolveStudioContextTargets, useStudio, type FontPreset } from '../store/workspaceStore';
import { Icon, SigCurveLogoMark, type IconName } from './UI';

export interface TopToolbarProps {
  onOpenCommandPalette?: () => void;
}

type WorkflowStepId = 'data' | 'analyze' | 'plot' | 'compose';
type OpenMenu = null | 'export' | 'tools' | PowerPointTarget;

const WORKFLOW_STEPS: ReadonlyArray<{
  id: WorkflowStepId;
  label: string;
  icon: IconName;
  shortcut: string;
  tip: string;
}> = [
  {
    id: 'data',
    label: 'Data',
    icon: 'table',
    shortcut: '⌘1',
    tip: 'Edit raw observations, replicates, and exclusions (⌘1)',
  },
  {
    id: 'analyze',
    label: 'Analyze',
    icon: 'analysis',
    shortcut: '⌘3',
    tip: 'Inspect curve fits, p-values, CIs, and diagnostics (⌘3)',
  },
  {
    id: 'plot',
    label: 'Plot',
    icon: 'graph',
    shortcut: '⌘4',
    tip: 'Style publication graphs, error bars, and brackets (⌘4)',
  },
  {
    id: 'compose',
    label: 'Compose',
    icon: 'layout',
    shortcut: '⌘5',
    tip: 'Arrange multi-panel journal figures with snap guides (⌘5)',
  },
];

function formatHandoffSyncTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function TopToolbar({ onOpenCommandPalette }: TopToolbarProps = {}) {
  const s = useStudio();
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const exportButton = useRef<HTMLButtonElement>(null);
  const [preparing, setPreparing] = useState(false);
  const powerPoint = typeof openMenu === 'object' ? openMenu : null;
  const exportOpen = openMenu === 'export' || !!powerPoint;
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const menusRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menusRef.current && !menusRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (openMenu !== 'tools') exportButton.current?.focus();
        setTitleDraft(null);
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openMenu]);

  const activeStep: WorkflowStepId =
    s.section === 'analyses'
      ? 'analyze'
      : s.section === 'graphs'
        ? 'plot'
        : s.section === 'layouts'
          ? 'compose'
          : 'data';

  const activeStepIndex = Math.max(
    0,
    WORKFLOW_STEPS.findIndex((step) => step.id === activeStep),
  );
  const workflowSegStyle = {
    '--seg-index': activeStepIndex,
    '--seg-count': WORKFLOW_STEPS.length,
  } as CSSProperties;

  const contextTargets = resolveStudioContextTargets({
    workspace: s.workspace,
    section: s.section,
    activeId: s.activeId,
    activeTable: s.activeTable,
    activeTransform: s.activeTransform,
    activeAnalysis: s.activeAnalysis,
    activePlot: s.activePlot,
    activeLayout: s.activeLayout,
    splitView: s.splitView,
    splitTable: s.splitTable,
    splitPlot: s.splitPlot,
  });

  const handleWorkflowStep = (step: WorkflowStepId) => {
    setOpenMenu(null);
    if (step === 'data') {
      const tbl = contextTargets.table;
      if (tbl) s.setSelection('tables', tbl.id);
      else s.setActiveModal('new-table');
      return;
    }
    if (step === 'analyze') {
      const an = contextTargets.analysis;
      if (an) s.setSelection('analyses', an.id);
      else s.setActiveModal('analyze');
      return;
    }
    if (step === 'plot') {
      const plot = contextTargets.plot;
      if (plot) s.setSelection('graphs', plot.id);
      else if (contextTargets.table) s.addPlot(contextTargets.table.id);
      else s.setActiveModal('new-table');
      return;
    }
    const layout = contextTargets.layout;
    if (layout) s.setSelection('layouts', layout.id);
    else s.addLayout();
  };

  const triggerCommandPalette = () => {
    setOpenMenu(null);
    if (onOpenCommandPalette) {
      onOpenCommandPalette();
    } else if (typeof window !== 'undefined') {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    }
  };

  const getExportTarget = () => {
    if (s.section === 'layouts' && s.activeLayout) {
      return {
        label: s.activeLayout.name,
        build: () =>
          buildResolvedLayoutScene(s.activeLayout!, s.workspace, s.snapshot, s.resolvedTables, {
            mode: 'export',
          }),
      };
    }
    const plot = contextTargets.plot;
    if (plot) {
      const scene = buildResolvedPlotScene(plot, s.workspace, s.snapshot, s.resolvedTables, {
        mode: 'export',
      });
      if (scene) {
        return {
          label: plot.name,
          build: () => scene,
        };
      }
    }
    return null;
  };

  const handleFigureExport = (format: SceneExportFormat) => {
    const target = getExportTarget();
    setOpenMenu(null);
    if (!target) {
      s.notify('Create a graph or layout to export a figure');
      return;
    }
    downloadSceneExport(target.build(), target.label, format, {
      workspace: s.workspace,
      snapshot: s.snapshot,
      snapshotFresh: s.snapshotFresh,
    });
    const labelMap: Record<SceneExportFormat, string> = {
      svg: 'SVG',
      pdf: 'PDF',
      eps: 'EPS',
      png300: 'PNG (300 DPI)',
      png600: 'PNG (600 DPI)',
      png1200: 'PNG (1200 DPI)',
      tiff600: 'TIFF (600 DPI)',
      tiff1200: 'TIFF (1200 DPI)',
    };
    s.notify(`Exported ${target.label} as ${labelMap[format]}`);
  };

  // Navigation can fall back to an unrelated first plot. Only offer an
  // active figure or a graph linked to the current selection for PowerPoint.
  const linked = contextTargets.linkedPlot;
  const activeAnalysis =
    s.section === 'analyses'
      ? s.activeAnalysis?.id === s.activeId
        ? s.activeAnalysis
        : s.workspace.analyses.find((a) => a.id === s.activeId)
      : undefined;
  const matchesActiveAnalysis = (p: { analysisIds: string[]; sourceId: string }) =>
    p.analysisIds.includes(s.activeId) ||
    (p.analysisIds.length === 0 && Boolean(activeAnalysis) && p.sourceId === activeAnalysis!.sourceId);
  const analysisLinkedPlot =
    s.section === 'analyses'
      ? linked && matchesActiveAnalysis(linked)
        ? linked
        : s.workspace.plots.find(matchesActiveAnalysis)
      : undefined;
  const powerPointTarget: PowerPointTarget | null =
    s.section === 'layouts'
      ? s.activeLayout?.id === s.activeId && s.activeLayout.panels.length
        ? { kind: 'layout', id: s.activeId, name: s.activeLayout.name }
        : null
      : s.section === 'analyses'
        ? analysisLinkedPlot
          ? { kind: 'graph', id: analysisLinkedPlot.id, name: analysisLinkedPlot.name }
          : null
        : linked &&
            ((s.section === 'graphs' && linked.id === s.activeId) ||
              (s.section === 'tables' && s.activeTable?.id === s.activeId) ||
              (s.section === 'transforms' && linked.sourceId === s.activeId))
          ? { kind: 'graph', id: linked.id, name: linked.name }
          : null;

  useEffect(() => {
    // A keyboard shortcut or external file can change the selection mid-dialog.
    setOpenMenu((menu) => typeof menu === 'object' ? null : menu);
  }, [s.activeId, s.section, s.workspace]);

  const handlePowerPointExport = async (includeProject: boolean) => {
    if (!powerPoint || preparing) return;
    exportButton.current?.focus();
    setPreparing(true);
    setOpenMenu(null);
    try {
      const filename = slugFilename(powerPoint.name.slice(0, 90), includeProject ? 'powerpoint.zip' : 'pptx');
      const mime = includeProject ? 'application/zip'
        : 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
      const result = await saveGeneratedFile(filename, async () => {
        const { buildPowerPointExport } = await import('../store/powerpoint');
        return buildPowerPointExport(s.workspace, powerPoint, includeProject);
      }, mime);
      if (result === 'cancelled') {
        s.notify('PowerPoint export cancelled');
      } else {
        const status = result === 'saved' ? 'PowerPoint export saved' : 'Download requested';
        s.notify(includeProject ? `${status}. Unzip and keep both files together.` : status);
      }
    } catch (error) {
      s.notify(`PowerPoint export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setPreparing(false);
    }
  };

  const handleWorkspaceExport = (format: 'sigcurve' | 'pzfx' | 'prism') => {
    setOpenMenu(null);
    downloadWorkspaceExport(s.workspace, format);
    if (format === 'pzfx') {
      s.notify('Exported Prism .pzfx (v5–9) tables');
    } else if (format === 'prism') {
      s.notify('Exported Prism .prism (v10) tables');
    } else {
      s.notify('Saved workspace (.sigcurve.json)');
    }
  };

  const openToolModal = (
    modal: 'analyze' | 'verify-math' | 'code-eject' | 'methods' | 'notion' | 'agent-hub' | 'audit-log',
  ) => {
    setOpenMenu(null);
    s.setActiveModal(modal);
  };

  const hasFigureTarget = Boolean(
    (s.section === 'layouts' && s.activeLayout) || contextTargets.plot,
  );

  const fixtureOptions = (
    <>
      {s.activeFixtureId === 'custom' && <option value="custom">{s.workspace.name}</option>}
      {STUDIO_FIXTURE_CATEGORIES.map((category) => {
        const group = STUDIO_FIXTURES.filter((f) => f.category === category);
        if (group.length === 0) return null;
        return (
          <optgroup key={category} label={category}>
            {group.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </optgroup>
        );
      })}
    </>
  );

  return (
    <header className="sc-toolbar" data-testid="top-toolbar">
      {/* Left: Brand, Workspace/Sample Switcher Pill, Undo/Redo */}
      <div className="sc-toolbar-left">
        <button
          type="button"
          className="sc-btn sc-btn-ghost sc-btn-icon sc-drawer-btn sc-drawer-btn-navigator"
          aria-label="Toggle Navigator"
          title="Show or hide Workspace Navigator sidebar"
          onClick={() => s.setOpenDrawer(s.openDrawer === 'navigator' ? 'none' : 'navigator')}
        >
          <Icon name="sidebar" size={16} />
        </button>

        <div className="sc-brand">
          <SigCurveLogoMark size={20} />
          <span className="sc-brand-label">SigCurve</span>
        </div>

        <select
          className="sc-select sc-toolbar-switcher"
          aria-label="Workspace or sample study"
          title="Switch between categorized biomedical and pharmacology demo workspaces"
          data-testid="fixture-switcher"
          value={s.activeFixtureId}
          onChange={(e) => {
            if (e.target.value !== 'custom') {
              s.loadFixture(e.target.value);
            }
          }}
        >
          {fixtureOptions}
        </select>

        {s.handoffMeta && (
          <span
            className="sc-handoff-pill"
            data-testid="suite-handoff-badge"
            role="status"
            aria-label={`Linked to ${s.handoffMeta.sourceApp}`}
            title={`Linked live with ${s.handoffMeta.sourceApp}${s.handoffMeta.sourceVersion ? ` v${s.handoffMeta.sourceVersion}` : ''} · Last synced ${formatHandoffSyncTime(s.handoffMeta.lastSyncedAt)} (${s.handoffMeta.lastSyncedAt})${s.handoffMeta.studyTitle ? ` · ${s.handoffMeta.studyTitle}` : ''}`}
          >
            <span className="sc-handoff-dot" aria-hidden="true" />
            <span className="sc-handoff-label">Linked: {s.handoffMeta.sourceApp}</span>
          </span>
        )}

        <span className="sc-divider-v" />

        <div className="sc-row" style={{ gap: 2 }}>
          <button
            type="button"
            className="sc-btn sc-btn-ghost sc-btn-icon"
            title={`Undo last change (⌘Z) · ${s.undoCount} step${s.undoCount === 1 ? '' : 's'}`}
            aria-label="Undo"
            data-testid="undo-btn"
            disabled={!s.canUndo}
            onClick={s.undo}
          >
            <Icon name="undo" size={15} />
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-ghost sc-btn-icon"
            title={`Redo undone change (⇧⌘Z) · ${s.redoCount} step${s.redoCount === 1 ? '' : 's'}`}
            aria-label="Redo"
            data-testid="redo-btn"
            disabled={!s.canRedo}
            onClick={s.redo}
          >
            <Icon name="redo" size={15} />
          </button>
        </div>
      </div>

      {/* Center: 4-Step Segmented Workflow Bar + Live Split View Toggle */}
      <div className="sc-toolbar-center">
        <nav
          className="sc-workflow-seg"
          aria-label="Workflow steps"
          data-testid="workflow-bar"
          data-active-index={activeStepIndex}
          style={workflowSegStyle}
        >
          {WORKFLOW_STEPS.map((step) => {
            const isActive = activeStep === step.id;
            return (
              <button
                key={step.id}
                type="button"
                className={`sc-workflow-step ${isActive ? 'active' : ''}`}
                data-testid={`workflow-step-${step.id}`}
                aria-current={isActive ? 'step' : undefined}
                title={step.tip}
                onClick={() => handleWorkflowStep(step.id)}
              >
                <Icon name={step.icon} size={13} />
                <span>{step.label}</span>
              </button>
            );
          })}
        </nav>

        {(activeStep === 'data' || activeStep === 'plot') && (
          <button
            type="button"
            className={`sc-btn sc-btn-subtle sc-toolbar-split-btn ${s.splitView ? 'sc-btn-active' : ''}`}
            data-testid="toolbar-split-btn"
            aria-label="Toggle Live Split View (⌘\)"
            aria-pressed={s.splitView}
            title="Edit data side-by-side while the graph updates live (⌘\)"
            onClick={() => {
              setOpenMenu(null);
              s.toggleSplitView();
            }}
          >
            <svg
              width={13}
              height={13}
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ flexShrink: 0 }}
            >
              <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
              <line x1="8" y1="2.5" x2="8" y2="13.5" />
            </svg>
            <span className="sc-toolbar-label-secondary">Split</span>
          </button>
        )}
      </div>

      {/* Right: Assistant, ⌘K Quick Actions, Import, Export, Tools ▾, Theme Toggle */}
      <div className="sc-toolbar-right" ref={menusRef}>
        <button
          type="button"
          className={`sc-btn sc-btn-subtle sc-toolbar-assistant-btn ${s.assistantOpen ? 'sc-btn-active' : ''}`}
          data-testid="toolbar-assistant-btn"
          aria-label="AI Science Assistant & Reviewer #2 (⇧⌘A)"
          aria-pressed={s.assistantOpen}
          title={
            s.activeAgentLabel
              ? `Connected to ${s.activeAgentLabel} (MCP) — type prompts in ${s.activeAgentLabel} to drive SigCurve live · Integrity ${s.integrityAudit.score}/100`
              : `AI Science Assistant & Reviewer #2 (⇧⌘A) · Integrity ${s.integrityAudit.score}/100 (Grade ${s.integrityAudit.grade})`
          }
          onClick={() => {
            setOpenMenu(null);
            s.toggleAssistant();
          }}
        >
          <Icon name="sparkle" size={13} />
          <span className="sc-toolbar-label-secondary">
            {s.activeAgentLabel ? s.activeAgentLabel : 'Assistant'}
          </span>
          {s.integrityAudit.issues.length > 0 && (
            <span
              className={`sc-assistant-score-badge ${
                s.integrityAudit.criticalCount > 0
                  ? 'critical'
                  : s.integrityAudit.warningCount === 0
                    ? 'good'
                    : ''
              }`}
              data-testid="assistant-score-badge"
              title={`Reviewer #2 Integrity Score: ${s.integrityAudit.score}/100 (${s.integrityAudit.issues.length} item${s.integrityAudit.issues.length === 1 ? '' : 's'})`}
            >
              {s.integrityAudit.score}
            </span>
          )}
          {(s.agentPulseActive || s.connectedAgents.length > 0) && (
            <span
              className={`sc-agent-dot ${s.agentPulseActive ? 'pulsing' : ''}`}
              data-testid="assistant-agent-pulse"
              aria-hidden="true"
            />
          )}
        </button>

        <button
          type="button"
          className="sc-btn sc-btn-subtle"
          data-testid="toolbar-cmdk-btn"
          aria-label="Quick Actions (⌘K)"
          title="Search commands, Style Copy, analyses, and demos (⌘K)"
          style={{ gap: 5, padding: '0 7px' }}
          onClick={triggerCommandPalette}
        >
          <Icon name="search" size={12} />
          <kbd className="sc-cmdk-kbd" style={{ height: 18, fontSize: 10 }}>
            ⌘K
          </kbd>
        </button>

        <button
          type="button"
          className="sc-btn sc-btn-primary"
          data-testid="toolbar-import-btn"
          aria-label="Import data or workspace"
          title="Import lab instrument files (TapeStation, Qubit, NanoDrop, Seahorse, qPCR), Prism .pzfx / .prism tables, Excel, or Tidy CSV"
          onClick={() => {
            setOpenMenu(null);
            s.setActiveModal('import-wizard');
          }}
        >
          <Icon name="upload" size={13} />
          <span className="sc-toolbar-label-secondary">Import</span>
        </button>

        {/* Export Quick Action Popover */}
        <div className="sc-popover-wrap">
          <button
            type="button"
            ref={exportButton}
            aria-disabled={preparing}
            data-busy={preparing ? 'true' : undefined}
            className={`sc-btn ${exportOpen ? 'sc-btn-active' : ''}`}
            data-testid="toolbar-export-btn"
            aria-label={preparing ? 'Preparing PowerPoint…' : 'Export figure or workspace'}
            title="Export SVG, PDF, PNG, TIFF (600 / 1200 DPI), PowerPoint with project, Prism .pzfx / .prism tables, or SigCurve JSON"
            aria-haspopup="menu"
            aria-expanded={exportOpen}
            onClick={() => !preparing && setOpenMenu(exportOpen ? null : 'export')}
          >
            <Icon name="download" size={13} />
            <span className="sc-toolbar-label-secondary">{preparing ? 'Preparing…' : 'Export'}</span>
          </button>

          <span role="status" data-testid="powerpoint-progress"
            style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>
            {preparing ? 'Preparing PowerPoint…' : ''}
          </span>
          {powerPoint && (
            <div
              className="sc-popover-menu sc-ppt-dialog"
              role="dialog"
              aria-label="PowerPoint export"
              aria-describedby="powerpoint-summary"
            >
              <div className="sc-popover-label">PowerPoint Export</div>
              <div id="powerpoint-summary">
                <p>
                  Static slide of {powerPoint.kind} <strong>{powerPoint.name}</strong>.
                </p>
                <p className="sc-ppt-warning">
                  The ZIP includes the <strong>entire workspace</strong>, including all tables,
                  excluded data, notes, provenance and AI edit history, and potentially private file
                  paths.
                </p>
                <p className="sc-ppt-hint">
                  Unzip both files together. Click the figure in Slide Show or choose Import in
                  SigCurve to open the <code>.sigcurve</code> file.
                </p>
              </div>
              <div className="sc-popover-sep" />
              <button
                type="button"
                className="sc-popover-item"
                data-testid="powerpoint-slide"
                autoFocus
                onClick={() => handlePowerPointExport(false)}
              >
                <span>Slide only </span>
                <span className="sc-section-muted">(.pptx)</span>
              </button>
              <button
                type="button"
                className="sc-popover-item"
                data-testid="powerpoint-download"
                onClick={() => handlePowerPointExport(true)}
              >
                <span>Slide + project </span>
                <span className="sc-section-muted">(.zip)</span>
              </button>
              <div className="sc-popover-sep" />
              <button
                type="button"
                className="sc-popover-item"
                onClick={() => {
                  setOpenMenu(null);
                  exportButton.current?.focus();
                }}
              >
                Cancel
              </button>
            </div>
          )}

          {openMenu === 'export' && (
            <div
              className="sc-popover-menu"
              role="menu"
              aria-label="Export options"
              data-testid="toolbar-export-menu"
            >
              {hasFigureTarget && (
                <>
                  <div className="sc-popover-label">Publication Figure</div>
                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item"
                    data-testid="export-menu-svg"
                    onClick={() => handleFigureExport('svg')}
                  >
                    <span className="sc-row" style={{ gap: 7 }}>
                      <Icon name="download" size={13} />
                      <span>SVG Vector</span>
                    </span>
                    <span className="sc-section-muted">Editable</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item"
                    data-testid="export-menu-pdf"
                    onClick={() => handleFigureExport('pdf')}
                  >
                    <span className="sc-row" style={{ gap: 7 }}>
                      <Icon name="file-text" size={13} />
                      <span>Vector PDF 1.4</span>
                    </span>
                    <span className="sc-section-muted">Print</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item"
                    data-testid="export-menu-png"
                    onClick={() => handleFigureExport('png300')}
                  >
                    <span className="sc-row" style={{ gap: 7 }}>
                      <Icon name="graph" size={13} />
                      <span>PNG Image</span>
                    </span>
                    <span className="sc-section-muted">300 DPI</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item"
                    data-testid="export-menu-png1200"
                    onClick={() => handleFigureExport('png1200')}
                  >
                    <span className="sc-row" style={{ gap: 7 }}>
                      <Icon name="graph" size={13} />
                      <span>PNG 1200 DPI</span>
                    </span>
                    <span className="sc-section-muted">1200 DPI</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item"
                    data-testid="export-menu-tiff"
                    onClick={() => handleFigureExport('tiff600')}
                  >
                    <span className="sc-row" style={{ gap: 7 }}>
                      <Icon name="graph" size={13} />
                      <span>TIFF Print</span>
                    </span>
                    <span className="sc-section-muted">600 DPI</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item"
                    data-testid="export-menu-tiff1200"
                    onClick={() => handleFigureExport('tiff1200')}
                  >
                    <span className="sc-row" style={{ gap: 7 }}>
                      <Icon name="graph" size={13} />
                      <span>TIFF 1200 DPI</span>
                    </span>
                    <span className="sc-section-muted">1200 DPI</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item"
                    data-testid="export-menu-powerpoint"
                    disabled={!powerPointTarget}
                    title={powerPointTarget ? undefined : 'Select a graph or a non-empty layout first'}
                    onClick={() => setOpenMenu(powerPointTarget)}
                  >
                    <span className="sc-row" style={{ gap: 7 }}>
                      <Icon name="graph" size={13} />
                      <span>PowerPoint…</span>
                    </span>
                    <span className="sc-section-muted">PPTX / ZIP</span>
                  </button>
                  {s.isOsiMobile && (
                    <button
                      type="button"
                      role="menuitem"
                      className="sc-popover-item"
                      data-testid="export-menu-figsmith"
                      onClick={() => {
                        setOpenMenu(null);
                        void s.sendFigureToFigSmith();
                      }}
                    >
                      <span className="sc-row" style={{ gap: 7 }}>
                        <Icon name="external-link" size={13} />
                        <span>Send Figure to FigSmith</span>
                      </span>
                      <span className="sc-section-muted">Handoff</span>
                    </button>
                  )}
                  <div className="sc-popover-sep" />
                </>
              )}

              <div className="sc-popover-label">Workspace &amp; Prism Table Export</div>
              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="export-menu-sigcurve"
                title="Save canonical lossless SigCurve project (.sigcurve.json)"
                onClick={() => handleWorkspaceExport('sigcurve')}
              >
                <span className="sc-row" style={{ gap: 7 }}>
                  <Icon name="code" size={13} />
                  <span>SigCurve JSON</span>
                </span>
                <span className="sc-section-muted">.sigcurve</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="export-menu-pzfx"
                title="Prism .pzfx / .prism table import/export — save tables as .pzfx (v5–9 XML)"
                onClick={() => handleWorkspaceExport('pzfx')}
              >
                <span className="sc-row" style={{ gap: 7 }}>
                  <Icon name="table" size={13} />
                  <span>Prism Tables (5–9)</span>
                </span>
                <span className="sc-section-muted">.pzfx</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="export-menu-prism"
                title="Prism .pzfx / .prism table import/export — save tables as .prism (v10 archive)"
                onClick={() => handleWorkspaceExport('prism')}
              >
                <span className="sc-row" style={{ gap: 7 }}>
                  <Icon name="table" size={13} />
                  <span>Prism 10 Tables</span>
                </span>
                <span className="sc-section-muted">.prism</span>
              </button>

              <div className="sc-popover-sep" />
              <div className="sc-popover-label">Lab Notebooks &amp; Manuscripts</div>
              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="export-menu-eln"
                onClick={() => openToolModal('notion')}
              >
                <span className="sc-row" style={{ gap: 7 }}>
                  <Icon name="notion" size={13} />
                  <span>ELN / Notion Hub…</span>
                </span>
                <span className="sc-section-muted">⇧⌘E</span>
              </button>
            </div>
          )}
        </div>

        {/* Tools ▾ Popover Menu */}
        <div className="sc-popover-wrap">
          <button
            type="button"
            className={`sc-btn ${openMenu === 'tools' ? 'sc-btn-active' : ''}`}
            data-testid="toolbar-tools-btn"
            aria-label="Studio Tools"
            title="Run analyses, verify math, eject R/Python code, or open Agent Hub"
            aria-haspopup="menu"
            aria-expanded={openMenu === 'tools'}
            onClick={() => setOpenMenu((prev) => (prev === 'tools' ? null : 'tools'))}
          >
            {s.isOsiMobile && (
              <span className="sc-osi-tools-glyph" aria-hidden="true">
                <Icon name="more-horizontal" size={16} />
              </span>
            )}
            <span className="sc-toolbar-tools-label">Tools</span>
            <span
              className="sc-toolbar-tools-label"
              style={{
                display: 'inline-flex',
                transform: openMenu === 'tools' ? 'rotate(-90deg)' : 'rotate(90deg)',
                transition: 'transform var(--dur-fast, 120ms) var(--ease-out)',
              }}
            >
              <Icon name="chevron-right" size={11} />
            </span>
          </button>

          {openMenu === 'tools' && (
            <div
              className="sc-popover-menu"
              role="menu"
              aria-label="Studio Tools menu"
              data-testid="toolbar-tools-menu"
              style={{ minWidth: 236 }}
            >
              <div style={{ padding: '4px 6px 6px' }}>
                <input
                  type="text"
                  className="sc-input"
                  aria-label="Workspace Title"
                  placeholder="Workspace name…"
                  style={{ width: '100%', height: 26, fontSize: 12 }}
                  value={titleDraft ?? s.workspace.name}
                  onFocus={() => setTitleDraft(s.workspace.name)}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => {
                    if (titleDraft !== null) {
                      s.renameWorkspace(titleDraft);
                      setTitleDraft(null);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      (e.target as HTMLInputElement).blur();
                    } else if (e.key === 'Escape') {
                      setTitleDraft(null);
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                />
              </div>

              <div className="sc-popover-sep" />

              {/* Actions the compact iPhone/iPad toolbar has no room for (visibility set in studio.css) */}
              {s.isOsiMobile && (
                <div className="sc-osi-tools" data-testid="toolbar-compact-tools">
                  <div className="sc-osi-tools-pair sc-osi-phone-only">
                    <button
                      type="button"
                      role="menuitem"
                      className="sc-popover-item"
                      data-testid="tools-undo-btn"
                      disabled={!s.canUndo}
                      onClick={s.undo}
                    >
                      <span className="sc-row" style={{ gap: 7 }}>
                        <Icon name="undo" size={14} />
                        <span>Undo</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="sc-popover-item"
                      data-testid="tools-redo-btn"
                      disabled={!s.canRedo}
                      onClick={s.redo}
                    >
                      <span className="sc-row" style={{ gap: 7 }}>
                        <Icon name="redo" size={14} />
                        <span>Redo</span>
                      </span>
                    </button>
                  </div>

                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item"
                    data-testid="tools-import-btn"
                    onClick={() => {
                      setOpenMenu(null);
                      s.setActiveModal('import-wizard');
                    }}
                  >
                    <span className="sc-row" style={{ gap: 7 }}>
                      <Icon name="upload" size={14} />
                      <span>Import…</span>
                    </span>
                    <span className="sc-section-muted">Files</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item sc-osi-phone-only"
                    data-testid="tools-export-btn"
                    disabled={preparing}
                    onClick={() => setOpenMenu('export')}
                  >
                    <span className="sc-row" style={{ gap: 7 }}>
                      <Icon name="download" size={14} />
                      <span>Export…</span>
                    </span>
                    <span className="sc-section-muted">{preparing ? 'Preparing…' : 'Figure / tables'}</span>
                  </button>

                  {(activeStep === 'data' || activeStep === 'plot') && (
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={s.splitView}
                      className={`sc-popover-item sc-osi-phone-only ${s.splitView ? 'active' : ''}`}
                      data-testid="tools-split-btn"
                      onClick={() => {
                        setOpenMenu(null);
                        s.toggleSplitView();
                      }}
                    >
                      <span className="sc-row" style={{ gap: 7 }}>
                        <Icon name="layout" size={14} />
                        <span>Live Split View</span>
                      </span>
                      <span className="sc-section-muted">{s.splitView ? 'On' : 'Off'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item"
                    data-testid="tools-help-btn"
                    onClick={() => {
                      setOpenMenu(null);
                      s.setActiveModal('help-guide');
                    }}
                  >
                    <span className="sc-row" style={{ gap: 7 }}>
                      <Icon name="help" size={14} />
                      <span>Quick Guide</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    className="sc-popover-item"
                    data-testid="tools-theme-btn"
                    onClick={() => s.setTheme(s.theme === 'light' ? 'dark' : 'light')}
                  >
                    <span className="sc-row" style={{ gap: 7 }}>
                      <Icon name={s.theme === 'light' ? 'moon' : 'sun'} size={14} />
                      <span>{s.theme === 'light' ? 'Dark Mode' : 'Light Mode'}</span>
                    </span>
                  </button>

                  <div className="sc-spread" style={{ padding: '4px 8px' }}>
                    <span className="sc-section-muted" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                      Sample Study
                    </span>
                    <select
                      className="sc-select"
                      aria-label="Workspace or sample study"
                      data-testid="tools-fixture-switcher"
                      style={{ width: 128, height: 32 }}
                      value={s.activeFixtureId}
                      onChange={(e) => {
                        if (e.target.value === 'custom') return;
                        setOpenMenu(null);
                        s.loadFixture(e.target.value);
                      }}
                    >
                      {fixtureOptions}
                    </select>
                  </div>

                  <div className="sc-popover-sep" />
                </div>
              )}

              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="toolbar-analyze-btn"
                onClick={() => openToolModal('analyze')}
              >
                <span className="sc-row" style={{ gap: 7 }}>
                  <Icon name="analysis" size={14} />
                  <span>Run Analysis…</span>
                </span>
                <span className="sc-section-muted">Stats</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="toolbar-verify-btn"
                onClick={() => openToolModal('verify-math')}
              >
                <span className="sc-row" style={{ gap: 7 }}>
                  <Icon name="shield-check" size={14} />
                  <span>Verify Math</span>
                </span>
                <span className="sc-section-muted">45 checks</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="toolbar-code-btn"
                onClick={() => openToolModal('code-eject')}
              >
                <span className="sc-row" style={{ gap: 7 }}>
                  <Icon name="code" size={14} />
                  <span>Eject Code</span>
                </span>
                <span className="sc-section-muted">R / Python</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="toolbar-methods-btn"
                onClick={() => openToolModal('methods')}
              >
                <span className="sc-row" style={{ gap: 7 }}>
                  <Icon name="file-text" size={14} />
                  <span>Methods</span>
                </span>
                <span className="sc-section-muted">Prose</span>
              </button>

              <div className="sc-popover-sep" />

              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="toolbar-notion-btn"
                onClick={() => openToolModal('notion')}
              >
                <span className="sc-row" style={{ gap: 7 }}>
                  <Icon name="notion" size={14} />
                  <span>ELN / Notion</span>
                </span>
                <span className="sc-section-muted">⇧⌘E</span>
              </button>

              {!s.isOsiMobile && (
                <button
                  type="button"
                  role="menuitem"
                  className="sc-popover-item"
                  data-testid="toolbar-agent-btn"
                  onClick={() => openToolModal('agent-hub')}
                >
                  <span className="sc-row" style={{ gap: 7 }}>
                    <Icon name="cpu" size={14} />
                    <span>Agent Hub</span>
                  </span>
                  <span className="sc-section-muted">MCP</span>
                </button>
              )}

              <button
                type="button"
                role="menuitem"
                className="sc-popover-item"
                data-testid="toolbar-audit-btn"
                onClick={() => openToolModal('audit-log')}
              >
                <span className="sc-row" style={{ gap: 7 }}>
                  <Icon name="history" size={14} />
                  <span>Audit Log</span>
                </span>
                <span className="sc-section-muted">{s.workspace.provenance.length}</span>
              </button>

              <div className="sc-popover-sep" />

              <div
                className="sc-spread"
                style={{ padding: '4px 8px' }}
              >
                <span className="sc-section-muted" style={{ fontSize: 11 }}>
                  Interface Font
                </span>
                <select
                  className="sc-select"
                  aria-label="Studio font preset"
                  data-testid="font-preset-select"
                  value={s.fontPreset}
                  onChange={(e) => s.setFontPreset(e.target.value as FontPreset)}
                  style={{ width: 108, height: 24, fontSize: 11 }}
                >
                  <option value="native">Native UI</option>
                  <option value="plex">IBM Plex</option>
                  <option value="source">Source</option>
                  <option value="publication">Helvetica</option>
                </select>
              </div>
            </div>
          )}
        </div>

        {s.hasVisibleUpdateBanner && s.availableRelease && (
          <span
            className="sc-update-pill"
            data-testid="toolbar-update-pill"
            role="status"
            aria-label={`Update v${s.availableRelease.version} available`}
          >
            <a
              className="sc-update-pill-link"
              data-testid="toolbar-update-link"
              href={s.availableRelease.downloadUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={`Download SigCurve v${s.availableRelease.version} (current v${s.appVersion})`}
              onClick={(e) => {
                if (s.isDesktop) {
                  e.preventDefault();
                  void s.openUpdateUrl(s.availableRelease!.downloadUrl);
                }
              }}
            >
              <Icon name="download" size={11} />
              <span>Update v{s.availableRelease.version}</span>
            </a>
            <button
              type="button"
              className="sc-update-pill-dismiss"
              data-testid="toolbar-update-dismiss"
              aria-label={`Dismiss update v${s.availableRelease.version}`}
              title={`Dismiss update notice for v${s.availableRelease.version}`}
              onClick={() => s.dismissUpdateVersion(s.availableRelease!.version)}
            >
              <Icon name="close" size={10} />
            </button>
          </span>
        )}

        <button
          type="button"
          className={`sc-btn sc-btn-ghost sc-btn-icon ${s.activeModal === 'help-guide' ? 'sc-btn-active' : ''}`}
          data-testid="toolbar-help-btn"
          title="Open searchable Quick Guide, pharma demos & shortcuts (?)"
          aria-label="Quick Guide & Shortcuts (?)"
          onClick={() => {
            setOpenMenu(null);
            s.setActiveModal(s.activeModal === 'help-guide' ? null : 'help-guide');
          }}
        >
          <Icon name="help" size={15} />
        </button>

        <button
          type="button"
          className="sc-btn sc-btn-ghost sc-btn-icon"
          data-testid="theme-toggle"
          title={s.theme === 'light' ? 'Switch to Dark Graphite Mode' : 'Switch to Light Paper Mode'}
          aria-label={s.theme === 'light' ? 'Switch to Dark Graphite Mode' : 'Switch to Light Paper Mode'}
          onClick={() => s.setTheme(s.theme === 'light' ? 'dark' : 'light')}
        >
          <Icon name={s.theme === 'light' ? 'moon' : 'sun'} size={15} />
        </button>

        <button
          type="button"
          className="sc-btn sc-btn-ghost sc-btn-icon sc-drawer-btn sc-drawer-btn-inspector"
          aria-label="Toggle Inspector"
          title="Show or hide Context Inspector panel"
          onClick={() => s.setOpenDrawer(s.openDrawer === 'inspector' ? 'none' : 'inspector')}
        >
          <Icon name="sliders" size={16} />
        </button>
      </div>
    </header>
  );
}
