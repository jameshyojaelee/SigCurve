import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { AnalysisView } from './components/AnalysisView';
import { AssistantDrawer } from './components/AssistantDrawer';
import { GuideBookModal, setPendingGuideChapter } from './guide/GuideBookModal';
import { CommandPalette } from './components/CommandPalette';
import { DataGrid } from './components/DataGrid';
import { FigureComposer } from './components/FigureComposer';
import { GuardrailRibbon } from './components/GuardrailRibbon';
import { Inspector } from './components/Inspector';
import { MobileHostBar } from './components/MobileHostBar';
import { NavigatorSidebar } from './components/NavigatorSidebar';
import { PlotCanvas } from './components/PlotCanvas';
import { StatusBar } from './components/StatusBar';
import { ToastProvider, ToastViewport, inferToastTone, useToast } from './components/ToastStack';
import { TopToolbar } from './components/TopToolbar';
import { TransformView } from './components/TransformView';
import { EmptyState, Icon, Modal, SegmentedControl, type IconName } from './components/UI';
import { AgentHubModal } from './components/modals/AgentHubModal';
import {
  AnalyzeDialog,
  AuditLogModal,
  NewTableModal,
} from './components/modals/AnalyzeAndTableModals';
import { CodeEjectModal } from './components/modals/CodeEjectModal';
import { ImportWizardModal } from './components/modals/ImportWizardModal';
import { MethodsModal } from './components/modals/MethodsModal';
import { NotionEmbedView } from './components/modals/NotionEmbedView';
import { NotionModal } from './components/modals/NotionModal';
import { VerifyMathModal } from './components/modals/VerifyMathModal';
import { STUDIO_FIXTURES } from './store/fixtures';
import {
  clampSplitRatio,
  isNotionEmbedMode,
  SPLIT_RATIO_DEFAULT,
  StudioProvider,
  useStudio,
} from './store/workspaceStore';
import type { DataTable, PlotSpec, SigCurveWorkspace } from '@sigcurve/stat-core';

class StudioErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: 32,
            fontFamily: 'var(--font-sans)',
            color: '#111114',
            background: '#f4f4f2',
            height: '100dvh',
          }}
          role="alert"
        >
          <h2 style={{ marginTop: 0 }}>SigCurve encountered an unexpected view error</h2>
          <pre style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{this.state.error.message}</pre>
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            onClick={() => this.setState({ error: null })}
          >
            Recover Studio
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const EMPTY_SECTION_META = {
  tables: {
    icon: 'table' as const,
    title: 'No data table selected',
    description: 'Create a structured data table or drop a TapeStation, Qubit, NanoDrop, Seahorse, qPCR, Excel, CSV, or Prism .pzfx / .prism file.',
  },
  transforms: {
    icon: 'transform' as const,
    title: 'No transform pipeline yet',
    description: 'Normalize, log-transform, or subtract baseline without mutating raw observations.',
  },
  analyses: {
    icon: 'analysis' as const,
    title: 'No statistical analysis yet',
    description: 'Run 4PL/5PL curve fits, Welch t-tests, ANOVA, REML mixed-effects, or Kaplan–Meier survival.',
  },
  graphs: {
    icon: 'graph' as const,
    title: 'No plot selected',
    description: 'Create a publication-ready figure with live error bars, SuperPlots, and vector exports.',
  },
  layouts: {
    icon: 'layout' as const,
    title: 'No multi-panel layout yet',
    description: 'Compose Nature, Cell, or Science multi-panel figures with millimeter snap guides.',
  },
};

type HelpGuideTabId = 'data' | 'analyze' | 'plot' | 'ai';

interface HelpGuideEntry {
  id: string;
  tab: HelpGuideTabId;
  icon: IconName;
  title: string;
  description: string;
  shortcut?: string;
  demoFixtureId?: string;
  demoLabel?: string;
}

const HELP_GUIDE_ENTRIES: readonly HelpGuideEntry[] = [
  // 1. Data & Tables
  {
    id: 'help-prism-tables',
    tab: 'data',
    icon: 'table',
    title: '8 GraphPad Prism Table Archetypes',
    description: 'XY, Column, Grouped, Nested (SuperPlot), Contingency, Survival, Parts of Whole, and Multi-Variable.',
    shortcut: '⌘1',
  },
  {
    id: 'help-exclusions',
    tab: 'data',
    icon: 'warning',
    title: 'Non-Destructive Cell Exclusions',
    description: 'Exclude pipetting bubbles or ROUT outliers with strikethrough audit trails — raw values stay intact.',
    demoFixtureId: 'dose-response-4pl',
    demoLabel: 'Try 4PL IC50',
  },
  {
    id: 'help-clone-family',
    tab: 'data',
    icon: 'copy',
    title: 'Clone Family Template (Repeating Plates)',
    description: 'Duplicate a table together with its linked transforms, analyses, and styled graphs in 1 click.',
  },
  {
    id: 'help-tidy-import',
    tab: 'data',
    icon: 'upload',
    title: 'Import Lab Instruments, Prism .pzfx / .prism Tables, Excel & Tidy CSV',
    description: 'Drop TapeStation CSV/XML, Qubit CSV, NanoDrop TSV, Seahorse XF, Incucyte, Bio-Rad CFX, QuantStudio, plate readers, Tidy CSV, or Prism .pzfx / .prism table import/export.',
    demoFixtureId: 'flowcyto-pzfx',
    demoLabel: 'Try .pzfx Demo',
  },
  {
    id: 'help-split-view',
    tab: 'data',
    icon: 'layout',
    title: 'Live Side-by-Side Split View',
    description: 'Edit numbers in the Data Grid while curves, error bars, and p-value brackets morph live on the right.',
    shortcut: '⌘\\',
  },
  // 2. Analyze & Pharma Fits
  {
    id: 'help-4pl-5pl',
    tab: 'analyze',
    icon: 'flask',
    title: '4PL / 5PL Dose–Response & ELISA Curves',
    description: 'Asymmetrical profile-likelihood 95% CIs, LogIC50/EC50, Hill slope, and 1-click Unknowns Interpolation.',
    shortcut: '⌘3',
    demoFixtureId: 'pharma-elisa-5pl',
    demoLabel: 'Try 5PL ELISA',
  },
  {
    id: 'help-kinetics-binding',
    tab: 'analyze',
    icon: 'activity',
    title: 'Enzyme Kinetics, Receptor Binding & PK Decay',
    description: 'Michaelis–Menten (Km, Vmax), One-Site Binding (Bmax, Kd), and One-Phase PK Clearance (t½, C0).',
    demoFixtureId: 'pharma-michaelis-menten',
    demoLabel: 'Try Kinetics',
  },
  {
    id: 'help-compare-curves',
    tab: 'analyze',
    icon: 'analysis',
    title: 'Compare Curves (Extra Sum-of-Squares F-Test & AICc)',
    description: 'Test whether two compounds share LogIC50/EC50 or differ significantly with global shared-parameter fitting.',
    demoFixtureId: 'dose-response-4pl',
    demoLabel: 'Try 2-Curve Fit',
  },
  {
    id: 'help-clinical-stats',
    tab: 'analyze',
    icon: 'shield-check',
    title: 'Nested ANOVA, REML, Survival, ROC & Contingency',
    description: 'Biological-replicate REML prevents pseudoreplication; includes Kaplan–Meier HR, DeLong ROC, and Fisher OR.',
    demoFixtureId: 'kaplan-meier-survival',
    demoLabel: 'Try Survival',
  },
  // 3. Plot & Style Copy
  {
    id: 'help-style-copy',
    tab: 'plot',
    icon: 'wand',
    title: 'Style Copy (Copy & Apply Graph Style)',
    description: 'Copy palette, representation, error bars, fonts, and journal dimensions from one plot and unify all graphs.',
    shortcut: '⌘K',
  },
  {
    id: 'help-superplot',
    tab: 'plot',
    icon: 'layers',
    title: 'First-Class SuperPlots & Before–After Plots',
    description: 'Default individual points + Mean ± SD, color-coded donor SuperPlots (Lord et al.), and paired trajectory lines.',
    shortcut: '⌘4',
    demoFixtureId: 'nested-superplot',
    demoLabel: 'Try SuperPlot',
  },
  {
    id: 'help-direct-manip',
    tab: 'plot',
    icon: 'sliders',
    title: 'Direct Canvas Manipulation & Magnetic Snap',
    description: 'Drag significance brackets, legends, and labels with 6 px magnetic snap (hold Alt to bypass) and 0.1 mm arrow nudge.',
  },
  {
    id: 'help-composer',
    tab: 'plot',
    icon: 'grid',
    title: 'Multi-Panel Journal Composer & Vector Export',
    description: 'Exact Nature, Cell, and Science millimeter artboards with CVD preview plus SVG, Vector PDF 1.4, 300/600 DPI PNG.',
    shortcut: '⌘5',
    demoFixtureId: 'showcase-multipanel',
    demoLabel: 'Try Multi-Panel',
  },
  // 4. R/Python, ELN & AI
  {
    id: 'help-code-studio',
    tab: 'ai',
    icon: 'code',
    title: 'Live R / Python Code Studio & Repro .zip',
    description: 'Eject ggplot2/drc and matplotlib/scipy scripts, copy tidy DataFrames, or download a runnable .zip bundle.',
  },
  {
    id: 'help-ai-sub',
    tab: 'ai',
    icon: 'sparkle',
    title: 'Use With Your Existing AI Subscription (Zero API Key)',
    description: 'Copy an AI Context Pack into Claude.ai, ChatGPT, or Gemini, then paste back its JSON patch with full Undo.',
    shortcut: '⇧⌘A',
  },
  {
    id: 'help-mcp-ollama',
    tab: 'ai',
    icon: 'cpu',
    title: 'Local MCP Server (37 Tools) & Loopback Ollama',
    description: 'Connect Claude Desktop, Cursor, Codex, or Antigravity live over localhost, or use local Ollama strictly offline.',
  },
  {
    id: 'help-eln-roundtrip',
    tab: 'ai',
    icon: 'notion',
    title: 'Multi-ELN Hub & Prism .pzfx / .prism Table Import/Export',
    description: 'Publish to Notion, Obsidian, Benchling, eLabFTW (.eln), Quarto, Overleaf LaTeX, or use Prism .pzfx / .prism table import/export.',
    shortcut: '⌘E',
  },
];

function QuickStartStrip({
  onNewTable,
  onImport,
  onOpenAi,
  onDismiss,
}: {
  onNewTable: () => void;
  onImport: () => void;
  onOpenAi: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      className="sc-welcome-strip"
      data-testid="quick-start-strip"
      role="region"
      aria-label="Quick Start"
    >
      <div className="sc-row" style={{ gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 11.5,
            fontWeight: 600,
            color: 'var(--ink)',
            letterSpacing: '-0.01em',
          }}
        >
          <Icon name="sparkle" size={13} />
          <span>Quick Start</span>
        </span>
        <button
          type="button"
          className="sc-btn sc-btn-sm sc-btn-primary"
          data-testid="quick-start-new-table"
          title="Start a blank XY, Column, Grouped, Nested, or Survival table"
          onClick={onNewTable}
        >
          <Icon name="plus" size={12} />
          <span>New Prism Table</span>
        </button>
        <button
          type="button"
          className="sc-btn sc-btn-sm"
          data-testid="quick-start-import"
          title="Import TapeStation, Qubit, NanoDrop, Seahorse XF, Incucyte, Bio-Rad CFX, Prism .pzfx / .prism tables, Excel, or Tidy CSV"
          onClick={onImport}
        >
          <Icon name="upload" size={12} />
          <span>Import Lab File / Prism / CSV</span>
        </button>
        <button
          type="button"
          className="sc-btn sc-btn-sm"
          data-testid="quick-start-ai"
          title="Use SigCurve with Claude, ChatGPT, Gemini, Cursor, or local Ollama"
          onClick={onOpenAi}
        >
          <Icon name="cpu" size={12} />
          <span>Use With Your AI Subscription</span>
        </button>
      </div>
      <button
        type="button"
        className="sc-btn sc-btn-ghost sc-btn-icon sc-btn-sm"
        data-testid="quick-start-dismiss"
        aria-label="Dismiss Quick Start"
        title="Dismiss Quick Start strip"
        onClick={onDismiss}
      >
        <Icon name="close" size={13} />
      </button>
    </div>
  );
}

function HelpGuideModal({ close }: { close: () => void }) {
  const s = useStudio();
  const [tab, setTab] = useState<HelpGuideTabId>('data');
  const [search, setSearch] = useState('');

  const availableFixtureIds = useMemo(
    () => new Set(STUDIO_FIXTURES.map((f) => f.id)),
    [],
  );

  const visibleEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return HELP_GUIDE_ENTRIES.filter((entry) => entry.tab === tab);
    return HELP_GUIDE_ENTRIES.filter((entry) =>
      `${entry.title} ${entry.description} ${entry.shortcut ?? ''}`.toLowerCase().includes(q),
    );
  }, [search, tab]);

  const featuredDemos = useMemo(
    () =>
      [
        { id: 'dose-response-4pl', label: '4PL IC50' },
        { id: 'pharma-michaelis-menten', label: 'Michaelis–Menten' },
        { id: 'pharma-receptor-binding', label: 'Receptor Binding' },
        { id: 'pharma-pk-clearance', label: 'PK Decay t½' },
        { id: 'pharma-elisa-5pl', label: '5PL ELISA' },
        { id: 'nested-superplot', label: 'SuperPlot' },
        { id: 'kaplan-meier-survival', label: 'Kaplan–Meier' },
        { id: 'pharma-before-after', label: 'Before–After' },
      ].filter((d) => availableFixtureIds.has(d.id)),
    [availableFixtureIds],
  );

  const launchDemo = (fixtureId: string) => {
    s.loadFixture(fixtureId);
    close();
  };

  return (
    <Modal
      id="help-guide-modal"
      title="Quick Guide & Shortcuts"
      subtitle="Search across all sections or open a sample workspace."
      badge={<span className="sc-badge sc-badge-accent">?</span>}
      wide
      close={close}
      footer={
        <div className="sc-spread" style={{ width: '100%', flexWrap: 'wrap', gap: 8 }}>
          <span className="sc-section-muted">
            Tip: Press <kbd className="sc-cmdk-kbd">⌘K</kbd> anytime to search every command or{' '}
            <kbd className="sc-cmdk-kbd">?</kbd> to toggle this guide.
          </span>
          <div className="sc-row" style={{ gap: 8 }}>
            <button
              type="button"
              className="sc-btn"
              data-testid="help-open-guide-book"
              onClick={() => {
                setPendingGuideChapter('quickstart');
                s.setActiveModal('guide-book');
              }}
            >
              <Icon name="file-text" size={13} />
              <span>Open Guide Book</span>
            </button>
            <button type="button" className="sc-btn sc-btn-primary" onClick={close}>
              Done
            </button>
          </div>
        </div>
      }
    >
      <div className="sc-spread" style={{ gap: 10, flexWrap: 'wrap' }}>
        <SegmentedControl<HelpGuideTabId>
          ariaLabel="Quick Guide sections"
          testId="help-guide-tabs"
          size="sm"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'data', label: '1. Data & Tables', testId: 'help-tab-data' },
            { value: 'analyze', label: '2. Analyze & Pharma Fits', testId: 'help-tab-analyze' },
            { value: 'plot', label: '3. Plot & Style', testId: 'help-tab-plot' },
            { value: 'ai', label: '4. R/Python, ELN & AI', testId: 'help-tab-ai' },
          ]}
        />
        <div style={{ position: 'relative', minWidth: 210, flex: '1 1 210px', maxWidth: 280 }}>
          <input
            type="text"
            className="sc-input"
            data-testid="help-guide-search"
            aria-label="Search Quick Guide"
            placeholder="Filter features or shortcuts…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: '100%', paddingLeft: 28 }}
          />
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: 9,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--mute)',
              display: 'inline-flex',
              pointerEvents: 'none',
            }}
          >
            <Icon name="search" size={13} />
          </span>
        </div>
      </div>

      <div className="sc-guide-results" key={search || tab}>
        {visibleEntries.length === 0 ? (
          <div className="sc-section-muted" style={{ padding: '18px 8px', textAlign: 'center' }}>
            No guide topics match “{search}”.
          </div>
        ) : (
          visibleEntries.map((entry) => {
            const hasDemo = Boolean(entry.demoFixtureId && availableFixtureIds.has(entry.demoFixtureId));
            return (
              <div
                key={entry.id}
                data-testid={`help-entry-${entry.id}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--line)',
                  background: 'var(--panel)',
                }}
              >
                <div className="sc-row" style={{ gap: 10, minWidth: 0, alignItems: 'flex-start' }}>
                  <span
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 'var(--radius)',
                      border: '1px solid var(--edge)',
                      background: 'var(--elev)',
                      color: 'var(--accent)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      marginTop: 1,
                    }}
                  >
                    <Icon name={entry.icon} size={14} />
                  </span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink)' }}>
                      {entry.title}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--mute)', lineHeight: '16px' }}>
                      {entry.description}
                    </span>
                  </div>
                </div>
                <div className="sc-row" style={{ gap: 6, flexShrink: 0 }}>
                  {hasDemo && entry.demoFixtureId && (
                    <button
                      type="button"
                      className="sc-btn sc-btn-sm"
                      data-testid={`help-demo-${entry.demoFixtureId}`}
                      onClick={() => launchDemo(entry.demoFixtureId!)}
                    >
                      <span>{entry.demoLabel ?? 'Try Demo'}</span>
                    </button>
                  )}
                  {entry.shortcut && <kbd className="sc-cmdk-kbd">{entry.shortcut}</kbd>}
                </div>
              </div>
            );
          })
        )}
      </div>

      {featuredDemos.length > 0 && (
        <div
          style={{
            paddingTop: 10,
            borderTop: '1px solid var(--line)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <span className="sc-section-muted" style={{ fontWeight: 600 }}>
            Featured demos ({featuredDemos.length} of {STUDIO_FIXTURES.length})
          </span>
          <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {featuredDemos.map((demo) => (
              <button
                key={demo.id}
                type="button"
                className="sc-chip"
                data-testid={`help-quick-demo-${demo.id}`}
                onClick={() => launchDemo(demo.id)}
              >
                <Icon name="flask" size={11} />
                <span>{demo.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Version & Privacy-Respecting Release Update Checker (hidden under OSI iOS host) */}
      {!s.isOsiMobile && (
      <div className="sc-updates-card" data-testid="updates-section">
        <div className="sc-spread" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="sc-row" style={{ gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink)' }}>
              SigCurve
            </span>
            <span className="sc-badge sc-mono" data-testid="app-version-badge">
              v{s.appVersion}
            </span>
            <span
              className={`sc-badge ${
                s.strictOffline
                  ? 'sc-badge-warn'
                  : s.updateStatus === 'update-available'
                    ? 'sc-badge-accent'
                    : s.updateStatus === 'up-to-date'
                      ? 'sc-badge-success'
                      : s.updateStatus === 'error'
                        ? 'sc-badge-error'
                        : ''
              }`}
              data-testid="update-status-badge"
            >
              {s.strictOffline
                ? 'Offline mode active'
                : s.updateStatus === 'checking'
                  ? 'Checking...'
                  : s.updateStatus === 'update-available' && s.availableRelease
                    ? `v${s.availableRelease.version} available`
                    : s.updateStatus === 'up-to-date'
                      ? 'Up to date'
                      : s.updateStatus === 'error'
                        ? 'Check failed'
                        : 'Manual check only'}
            </span>
          </div>

          <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {!s.strictOffline &&
              s.updateStatus === 'update-available' &&
              s.availableRelease && (
                <>
                  <a
                    className="sc-btn sc-btn-sm sc-btn-primary"
                    data-testid="update-download-link"
                    href={s.availableRelease.downloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ textDecoration: 'none' }}
                    onClick={(e) => {
                      if (s.isDesktop) {
                        e.preventDefault();
                        void s.openUpdateUrl(s.availableRelease!.downloadUrl);
                      }
                    }}
                  >
                    <Icon name="download" size={12} />
                    <span>Download v{s.availableRelease.version}</span>
                  </a>
                  <a
                    className="sc-btn sc-btn-sm"
                    data-testid="update-release-notes-link"
                    href={s.availableRelease.htmlUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ textDecoration: 'none' }}
                    onClick={(e) => {
                      if (s.isDesktop) {
                        e.preventDefault();
                        void s.openUpdateUrl(s.availableRelease!.htmlUrl);
                      }
                    }}
                  >
                    <Icon name="external-link" size={12} />
                    <span>Release notes</span>
                  </a>
                </>
              )}

            <button
              type="button"
              className="sc-btn sc-btn-sm"
              data-testid="check-updates-btn"
              disabled={s.strictOffline || s.updateStatus === 'checking'}
              title={
                s.strictOffline
                  ? 'Disable Strict Offline Mode to check GitHub Releases'
                  : 'Check GitHub Releases for a newer version of SigCurve'
              }
              onClick={() => void s.checkForUpdatesNow()}
            >
              <Icon name="history" size={12} />
              <span>{s.updateStatus === 'checking' ? 'Checking...' : 'Check for updates'}</span>
            </button>
          </div>
        </div>

        <div className="sc-spread" style={{ gap: 12, flexWrap: 'wrap', marginTop: 8 }}>
          <label
            className="sc-row"
            style={{
              gap: 6,
              fontSize: 11.5,
              color: s.strictOffline ? 'var(--mute)' : 'var(--text)',
              cursor: s.strictOffline ? 'not-allowed' : 'pointer',
            }}
            title={
              s.strictOffline
                ? 'Blocked while Strict Offline Mode is active'
                : 'Opt-in: check GitHub Releases once on launch (off by default)'
            }
          >
            <input
              type="checkbox"
              data-testid="startup-update-toggle"
              checked={s.checkUpdatesOnStartup}
              disabled={s.strictOffline}
              onChange={(e) => s.setCheckUpdatesOnStartup(e.target.checked)}
            />
            <span>Check for updates on startup</span>
          </label>

          <label
            className="sc-row"
            style={{ gap: 6, fontSize: 11.5, color: 'var(--mute)', cursor: 'pointer' }}
            title="Block all outbound network requests including GitHub release checks"
          >
            <input
              type="checkbox"
              data-testid="updates-strict-offline-toggle"
              checked={s.strictOffline}
              onChange={(e) => void s.toggleStrictOffline(e.target.checked)}
            />
            <span>Strict Offline Mode</span>
          </label>
        </div>

        {!s.strictOffline && s.updateStatus === 'error' && s.updateError && (
          <div
            data-testid="update-error-msg"
            style={{ marginTop: 6, fontSize: 11.5, color: 'var(--error)' }}
          >
            {s.updateError}
          </div>
        )}

        <div
          style={{
            marginTop: 6,
            fontSize: 11,
            color: 'var(--mute)',
            lineHeight: '15px',
          }}
        >
          Local-first by design: zero background network requests unless you opt in above, and always disabled in Strict Offline Mode.
        </div>
      </div>
      )}
    </Modal>
  );
}

function SplitWorkspaceView({
  table,
  plot,
  ratio,
  onCommitRatio,
  reactivePulseKey,
  onCreatePlot,
}: {
  table: DataTable;
  plot: PlotSpec | undefined;
  ratio: number;
  onCommitRatio: (next: number) => void;
  reactivePulseKey: number;
  onCreatePlot: () => void;
}) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingRatioRef = useRef<number>(ratio);
  const [liveRatio, setLiveRatio] = useState<number>(ratio);
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    if (!resizing) {
      pendingRatioRef.current = ratio;
      setLiveRatio(ratio);
    }
  }, [ratio, resizing]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const updateFromClientX = (clientX: number) => {
    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    if (rect.width <= 0) return;
    const next = clampSplitRatio((clientX - rect.left) / rect.width);
    pendingRatioRef.current = next;
    if (rafRef.current === null) {
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        setLiveRatio(pendingRatioRef.current);
      });
    }
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    setResizing(true);
    updateFromClientX(e.clientX);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!resizing) return;
    updateFromClientX(e.clientX);
  };

  const finishResize = () => {
    if (!resizing) return;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const finalRatio = pendingRatioRef.current;
    setLiveRatio(finalRatio);
    setResizing(false);
    onCommitRatio(finalRatio);
  };

  const handleResizerKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.05 : 0.02;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = clampSplitRatio(liveRatio - step);
      setLiveRatio(next);
      onCommitRatio(next);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = clampSplitRatio(liveRatio + step);
      setLiveRatio(next);
      onCommitRatio(next);
    } else if (e.key === 'Home' || e.key === '0') {
      e.preventDefault();
      setLiveRatio(SPLIT_RATIO_DEFAULT);
      onCommitRatio(SPLIT_RATIO_DEFAULT);
    }
  };

  return (
    <div
      ref={shellRef}
      className="sc-split-shell"
      data-testid="split-view-shell"
      data-resizing={resizing ? 'true' : undefined}
    >
      <div
        className="sc-split-pane sc-split-left"
        data-testid="split-pane-data"
        style={{ flex: `0 0 ${(liveRatio * 100).toFixed(2)}%` }}
      >
        <DataGrid table={table} compactSplit />
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize data and plot panes"
        aria-valuenow={Math.round(liveRatio * 100)}
        aria-valuemin={28}
        aria-valuemax={68}
        tabIndex={0}
        className="sc-split-resizer"
        data-testid="split-resizer"
        title="Drag to resize · Double-click to reset"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishResize}
        onPointerCancel={finishResize}
        onDoubleClick={() => {
          setLiveRatio(SPLIT_RATIO_DEFAULT);
          onCommitRatio(SPLIT_RATIO_DEFAULT);
        }}
        onKeyDown={handleResizerKeyDown}
      >
        <span className="sc-split-resizer-grip" aria-hidden="true" />
      </div>

      <div
        className="sc-split-pane sc-split-right"
        data-testid="split-pane-plot"
        style={{ flex: '1 1 0' }}
      >
        {plot ? (
          <PlotCanvas
            plot={plot}
            compactSplit
            reactivePulseKey={reactivePulseKey}
          />
        ) : (
          <EmptyState
            icon="graph"
            title="No linked plot yet"
            description="Create a publication figure to watch curves, error bars, and brackets update live as you edit cells."
            actions={
              <button
                type="button"
                className="sc-btn sc-btn-primary"
                onClick={onCreatePlot}
              >
                <Icon name="plus" size={14} />
                <span>Create Linked Plot</span>
              </button>
            }
          />
        )}
      </div>
    </div>
  );
}

export function StudioShell({ forceEmbed }: { forceEmbed?: boolean } = {}) {
  const s = useStudio();
  const toast = useToast();
  const [draggingFile, setDraggingFile] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [quickStartVisible, setQuickStartVisible] = useState(false);
  const [quickStartDismissedEmpty, setQuickStartDismissedEmpty] = useState(false);
  const dragDepthRef = useRef(0);
  const lastBridgedToastRef = useRef<string | null>(null);

  const openCommandPalette = useCallback(() => setCommandPaletteOpen(true), []);
  const closeCommandPalette = useCallback(() => setCommandPaletteOpen(false), []);

  // Bridge StudioProvider's s.toast notifications into the animated ToastStack
  useEffect(() => {
    if (s.toast && s.toast !== lastBridgedToastRef.current) {
      lastBridgedToastRef.current = s.toast;
      toast.push(s.toast, { tone: inferToastTone(s.toast) });
    } else if (!s.toast) {
      lastBridgedToastRef.current = null;
    }
  }, [s.toast, toast]);

  // Global Cmd+K / Ctrl+K shortcut & custom trigger event for Command Palette
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    const onOpenEvent = () => setCommandPaletteOpen(true);
    const onOpenQuickStart = () => {
      setQuickStartVisible(true);
      setQuickStartDismissedEmpty(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('sigcurve:open-command-palette', onOpenEvent);
    window.addEventListener('sigcurve:open-quick-start', onOpenQuickStart);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('sigcurve:open-command-palette', onOpenEvent);
      window.removeEventListener('sigcurve:open-quick-start', onOpenQuickStart);
    };
  }, []);

  // Clean responsive drawer reset when resizing past breakpoints (prevents stale backdrop/jitter)
  useEffect(() => {
    if (typeof window === 'undefined' || s.openDrawer === 'none') return;
    const onResize = () => {
      const navBreakpoint = s.isOsiMobile ? 1023 : 820;
      if (s.openDrawer === 'inspector' && window.innerWidth > 1100) {
        s.setOpenDrawer('none');
      } else if (s.openDrawer === 'navigator' && window.innerWidth > navBreakpoint) {
        s.setOpenDrawer('none');
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [s]);

  if (forceEmbed || isNotionEmbedMode()) {
    return <NotionEmbedView />;
  }

  const appClasses = [
    'app',
    s.isOsiMobile ? 'osi-mobile-shell' : '',
    s.openDrawer === 'navigator' ? 'drawer-navigator' : '',
    s.openDrawer === 'inspector' ? 'drawer-inspector' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const isSplitActive =
    s.splitView &&
    (s.section === 'tables' || s.section === 'graphs') &&
    Boolean(s.splitTable);

  const isEmptySelection =
    !isSplitActive &&
    ((s.section === 'tables' && !s.activeTable) ||
      (s.section === 'transforms' && !s.activeTransform) ||
      (s.section === 'analyses' && !s.activeAnalysis) ||
      (s.section === 'graphs' && !s.activePlot) ||
      (s.section === 'layouts' && !s.activeLayout));

  const emptyMeta = EMPTY_SECTION_META[s.section];
  const paneTransitionKey = isSplitActive
    ? `split:${s.splitTable?.id ?? 'none'}:${s.splitPlot?.id ?? 'none'}`
    : `${s.section}:${s.activeId || 'empty'}`;

  return (
    <div
      className={appClasses}
      data-theme={s.theme}
      data-split-view={isSplitActive ? 'true' : undefined}
      data-agent-pulse={s.agentPulseActive ? 'true' : undefined}
      data-testid="sigcurve-studio"
      onDragEnter={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          dragDepthRef.current += 1;
          setDraggingFile(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
        }
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDraggingFile(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDraggingFile(false);
        if (s.activeModal === 'import-wizard') return;
        if (e.dataTransfer.files.length > 0) {
          void s.handleDropFiles(e.dataTransfer.files);
        }
      }}
    >
      <MobileHostBar />
      <TopToolbar onOpenCommandPalette={openCommandPalette} />
      <NavigatorSidebar />

      <main className="sc-center">
        <GuardrailRibbon />
        {(quickStartVisible || (s.workspace.tables.length === 0 && !quickStartDismissedEmpty)) && (
          <QuickStartStrip
            onNewTable={() => {
              setQuickStartVisible(false);
              s.setActiveModal('new-table');
            }}
            onImport={() => {
              setQuickStartVisible(false);
              if (s.isOsiMobile) {
                void s.importFilesWithOsiPicker();
              } else {
                s.setActiveModal('import-wizard');
              }
            }}
            onOpenAi={() => {
              setQuickStartVisible(false);
              if (s.isOsiMobile) {
                s.openAssistant('auto-analyze');
              } else {
                s.setActiveModal('agent-hub');
              }
            }}
            onDismiss={() => {
              setQuickStartVisible(false);
              setQuickStartDismissedEmpty(true);
            }}
          />
        )}
        <div className="sc-work-area">
          <div
            key={paneTransitionKey}
            className="sc-view-enter"
            data-active-section={s.section}
            style={{
              flex: 1,
              minHeight: 0,
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              height: '100%',
            }}
          >
            {isSplitActive && s.splitTable ? (
              <SplitWorkspaceView
                table={s.splitTable}
                plot={s.splitPlot}
                ratio={s.splitRatio}
                onCommitRatio={s.setSplitRatio}
                reactivePulseKey={s.lastReactiveEditAt}
                onCreatePlot={() => s.splitTable && s.addPlot(s.splitTable.id)}
              />
            ) : (
              <>
                {s.section === 'tables' && s.activeTable && <DataGrid table={s.activeTable} />}
                {s.section === 'transforms' && s.activeTransform && (
                  <TransformView transform={s.activeTransform} />
                )}
                {s.section === 'analyses' && s.activeAnalysis && (
                  <AnalysisView analysis={s.activeAnalysis} />
                )}
                {s.section === 'graphs' && s.activePlot && <PlotCanvas plot={s.activePlot} />}
                {s.section === 'layouts' && s.activeLayout && <FigureComposer layout={s.activeLayout} />}
              </>
            )}

            {isEmptySelection && (
              <EmptyState
                icon={emptyMeta.icon}
                title={emptyMeta.title}
                description={emptyMeta.description}
                actions={
                  <>
                    <button
                      type="button"
                      className="sc-btn sc-btn-primary"
                      onClick={() => s.setActiveModal('new-table')}
                    >
                      <Icon name="plus" size={14} />
                      <span>New Data Table</span>
                    </button>
                    <button
                      type="button"
                      className="sc-btn"
                      onClick={() => s.setActiveModal('import-wizard')}
                    >
                      <Icon name="upload" size={14} />
                      <span>Import File</span>
                    </button>
                  </>
                }
              />
            )}
          </div>
        </div>
      </main>

      <Inspector />
      <StatusBar onOpenCommandPalette={openCommandPalette} />

      {s.openDrawer !== 'none' && (
        <div
          className="sc-drawer-backdrop"
          aria-hidden
          onClick={() => s.setOpenDrawer('none')}
        />
      )}

      {draggingFile && (
        <div
          style={{
            position: 'fixed',
            inset: 14,
            zIndex: 88,
            border: '2px dashed var(--accent)',
            borderRadius: 'var(--radius-lg)',
            background: 'var(--glass-bg)',
            backdropFilter: 'blur(10px)',
            WebkitBackdropFilter: 'blur(10px)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            color: 'var(--ink)',
            fontSize: 15,
            fontWeight: 600,
            pointerEvents: 'none',
          }}
        >
          <Icon name="upload" size={24} />
          <span>Drop FlowCyto (.sigcurve-handoff.json), TapeStation, Qubit, NanoDrop, Seahorse XF, Incucyte, Bio-Rad CFX, QuantStudio, Plate, .pzfx/.prism, .xlsx, or CSV to plot</span>
        </div>
      )}

      {/* Command Palette (Cmd+K / Ctrl+K) */}
      <CommandPalette open={commandPaletteOpen} onClose={closeCommandPalette} />

      {/* Slide-Over AI Science Assistant & Reviewer #2 Drawer (Shift+Cmd+A) */}
      <AssistantDrawer
        open={s.assistantOpen}
        onClose={s.closeAssistant}
        agentFeed={s.agentFeed}
        initialTab={s.assistantTab}
        onToggleSplitView={s.toggleSplitView}
      />

      {/* Modals */}
      {s.activeModal === 'analyze' && <AnalyzeDialog close={() => s.setActiveModal(null)} />}
      {s.activeModal === 'new-table' && <NewTableModal close={() => s.setActiveModal(null)} />}
      {s.activeModal === 'audit-log' && <AuditLogModal close={() => s.setActiveModal(null)} />}
      {s.activeModal === 'verify-math' && <VerifyMathModal close={() => s.setActiveModal(null)} />}
      {s.activeModal === 'code-eject' && <CodeEjectModal close={() => s.setActiveModal(null)} />}
      {s.activeModal === 'methods' && <MethodsModal close={() => s.setActiveModal(null)} />}
      {s.activeModal === 'import-wizard' && (
        <ImportWizardModal close={() => s.setActiveModal(null)} />
      )}
      {s.activeModal === 'notion' && <NotionModal close={() => s.setActiveModal(null)} />}
      {s.activeModal === 'agent-hub' && !s.isOsiMobile && (
        <AgentHubModal close={() => s.setActiveModal(null)} />
      )}
      {s.activeModal === 'help-guide' && <HelpGuideModal close={() => s.setActiveModal(null)} />}
      {s.activeModal === 'guide-book' && <GuideBookModal close={() => s.setActiveModal(null)} />}

      {/* Animated Bottom-Right Toast Stack */}
      <ToastViewport />
    </div>
  );
}

export function App({
  initialWorkspace,
  forceEmbed,
}: {
  initialWorkspace?: SigCurveWorkspace;
  forceEmbed?: boolean;
} = {}) {
  return (
    <StudioErrorBoundary>
      <ToastProvider renderStack={false}>
        <StudioProvider initialWorkspace={initialWorkspace}>
          <StudioShell forceEmbed={forceEmbed} />
        </StudioProvider>
      </ToastProvider>
    </StudioErrorBoundary>
  );
}

export default App;
