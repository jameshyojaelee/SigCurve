import { useEffect, useMemo, useState } from 'react';
import {
  buildAiSubscriptionContextPack,
  safeParseAiPatchResponse,
} from '@sigcurve/stat-data';
import {
  detectAgentConfigs,
  installAgentConfigs,
  type AgentInstallReport,
  type AgentTargetId,
  type AgentTargetStatus,
} from '../../store/desktopBridge';
import {
  resolveStudioContextTargets,
  useStudio,
  type ApplyAiPatchOutcome,
} from '../../store/workspaceStore';
import { setPendingGuideChapter } from '../../guide/GuideBookModal';
import { copyToClipboard, Icon, Modal, type IconName } from '../UI';

const ALL_11_CLIENTS: Array<{ id: AgentTargetId; label: string }> = [
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'claude-desktop', label: 'Claude Desktop' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'windsurf', label: 'Windsurf' },
  { id: 'cline', label: 'Cline' },
  { id: 'continue', label: 'Continue' },
  { id: 'codex', label: 'Codex CLI' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'vscode', label: 'VS Code' },
  { id: 'gemini-cli', label: 'Gemini CLI' },
  { id: 'chatgpt', label: 'ChatGPT' },
];

const MCP_SNIPPET = JSON.stringify(
  {
    mcpServers: {
      sigcurve: {
        command: 'sigcurve-mcp',
        args: ['--stdio'],
        env: {
          SIGCURVE_WS_URL: 'ws://127.0.0.1:47841',
        },
      },
    },
  },
  null,
  2,
);

const SAMPLE_AI_PATCH = JSON.stringify(
  {
    schemaVersion: 'sigcurve-patch-v1',
    summary: 'Apply Nature 1-col Okabe-Ito publication style & safe Reviewer #2 fixes',
    actions: [
      { op: 'set_journal_preset', journalPreset: 'nature-1col' },
      { op: 'set_palette', palette: 'okabe_ito' },
      { op: 'apply_safe_fixes' },
    ],
  },
  null,
  2,
);

export type AgentTab = 'setup' | 'subscriptions' | 'endpoints';

type AssistantTarget = 'Claude.ai' | 'ChatGPT' | 'Gemini';

const WEB_ASSISTANT_LINKS: Record<AssistantTarget, { url: string; domain: string }> = {
  'Claude.ai': { url: 'https://claude.ai', domain: 'claude.ai' },
  ChatGPT: { url: 'https://chatgpt.com', domain: 'chatgpt.com' },
  Gemini: { url: 'https://gemini.google.com', domain: 'gemini.google.com' },
};

const SIGCURVE_DESKTOP_DOWNLOAD_URL = 'https://jameshyojaelee.github.io/SigCurve/download/';

interface SubscriptionCard {
  id: 'claude' | 'chatgpt' | 'ide' | 'gemini';
  title: string;
  badge: string;
  detail: string;
  tip: string;
  assistant?: AssistantTarget;
  ctaLabel: string;
}

const SUBSCRIPTION_CARDS: ReadonlyArray<SubscriptionCard> = [
  {
    id: 'claude',
    title: 'Claude (Desktop / Code / Web)',
    badge: 'Pro / Max · Zero Key',
    detail: 'Paste Context Pack into claude.ai, or use 1-Click MCP in Claude Desktop & Code.',
    tip: 'Copy a Claude-ready workspace context pack for claude.ai',
    assistant: 'Claude.ai',
    ctaLabel: 'Copy for Claude',
  },
  {
    id: 'chatgpt',
    title: 'ChatGPT & Codex',
    badge: 'Plus / Pro · Web + CLI',
    detail: 'Paste Context Pack into ChatGPT web, or connect Codex CLI to :47841 live sync.',
    tip: 'Copy a ChatGPT-ready workspace context pack for chatgpt.com',
    assistant: 'ChatGPT',
    ctaLabel: 'Copy for ChatGPT',
  },
  {
    id: 'ide',
    title: 'Cursor / Windsurf / Antigravity / VS Code',
    badge: '37 Live MCP Tools',
    detail: 'Run curve fits, Reviewer #2 audits & PNG vision directly from your editor agent.',
    tip: 'Open 1-Click MCP setup for Cursor, Windsurf, Antigravity, and VS Code',
    ctaLabel: 'Open 1-Click MCP',
  },
  {
    id: 'gemini',
    title: 'Gemini (Web / CLI)',
    badge: 'Web + CLI · Zero Key',
    detail: 'Paste Context Pack into Gemini web, or wire Gemini CLI for local 37-tool MCP.',
    tip: 'Copy a Gemini-ready workspace context pack for gemini.google.com',
    assistant: 'Gemini',
    ctaLabel: 'Copy for Gemini',
  },
];

interface QuickAgentPrompt {
  id: 'nature' | 'reviewer' | 'notion';
  title: string;
  tag: string;
  tip: string;
  icon: IconName;
  buildPrompt: (workspaceName: string) => string;
}

const QUICK_AGENT_PROMPTS: ReadonlyArray<QuickAgentPrompt> = [
  {
    id: 'nature',
    title: 'Analyze this plate & audit for Nature',
    tag: 'Auto-Analyze',
    tip: 'Copy MCP prompt to run Auto-Analyze, format for Nature, and inspect PNG',
    icon: 'flask',
    buildPrompt: (wsName) =>
      `Using the SigCurve MCP server on workspace "${wsName}": run auto_analyze_study on the active table, format the figure to a Nature 2-col (183 mm) Okabe-Ito publication layout, run audit_peer_review, and inspect the rendered PNG via render_plot.`,
  },
  {
    id: 'reviewer',
    title: 'Check Reviewer #2 issues & fix plot',
    tag: 'Reviewer #2',
    tip: 'Copy MCP prompt to audit study integrity and apply safe figure fixes',
    icon: 'shield-check',
    buildPrompt: (wsName) =>
      `Using SigCurve MCP on "${wsName}": run audit_peer_review and critique_and_fix_figure to flag pseudoreplication, normality/variance mismatches, and label collisions, apply all safe fixes, and verify the updated plot with render_plot.`,
  },
  {
    id: 'notion',
    title: 'Publish results to Notion DB',
    tag: 'ELN Sync',
    tip: 'Copy MCP prompt to publish stats, Methods, code, and PNG to Notion ELN',
    icon: 'notion',
    buildPrompt: (wsName) =>
      `Using SigCurve MCP on "${wsName}": run notion_publish_database_row to publish headline statistics, Methods paragraph, collapsible R/Python code, and high-DPI PNG figure to my Notion ELN database (or eln_export for other ELN bundles).`,
  },
];

export function AgentHubModal({
  close,
  initialTab = 'setup',
}: {
  close: () => void;
  initialTab?: AgentTab;
}) {
  const s = useStudio();
  const [tab, setTab] = useState<AgentTab>(initialTab);
  const [statuses, setStatuses] = useState<AgentTargetStatus[]>([]);
  const [reports, setReports] = useState<AgentInstallReport[]>([]);
  const [busy, setBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Subscription-first zero-setup chat state
  const [targetAssistant, setTargetAssistant] = useState<AssistantTarget>('Claude.ai');
  const [contextGoal, setContextGoal] = useState('');
  const [showPackPreview, setShowPackPreview] = useState(false);
  const [patchInput, setPatchInput] = useState('');
  const [patchOutcome, setPatchOutcome] = useState<ApplyAiPatchOutcome | null>(null);

  const flashCopied = (key: string) => {
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
  };

  useEffect(() => {
    if (!s.isDesktop) return;
    void detectAgentConfigs()
      .then((list) => setStatuses(list))
      .catch(() => {});
  }, [s.isDesktop]);

  const wsWithSnapshot = useMemo(
    () => ({ ...s.workspace, computedSnapshot: s.snapshot }),
    [s.workspace, s.snapshot],
  );

  const contextTargets = useMemo(
    () =>
      resolveStudioContextTargets({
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
      }),
    [
      s.workspace,
      s.section,
      s.activeId,
      s.activeTable,
      s.activeTransform,
      s.activeAnalysis,
      s.activePlot,
      s.activeLayout,
      s.splitView,
      s.splitTable,
      s.splitPlot,
    ],
  );
  const packPlotId = contextTargets.linkedPlot?.id;
  const packTableId = contextTargets.sourceId ?? contextTargets.table?.id;

  const contextPack = useMemo(() => {
    if (tab !== 'subscriptions') return null;
    try {
      return buildAiSubscriptionContextPack(wsWithSnapshot, {
        plotId: packPlotId,
        tableId: packTableId,
        targetAssistant,
        userGoal: contextGoal.trim() || undefined,
      });
    } catch {
      return null;
    }
  }, [tab, wsWithSnapshot, packPlotId, packTableId, targetAssistant, contextGoal]);

  const parsedPatchPreview = useMemo(() => {
    if (!patchInput.trim()) return null;
    return safeParseAiPatchResponse(patchInput);
  }, [patchInput]);

  const handleCopyContextPack = async (assistantOverride?: AssistantTarget, key = 'context-pack') => {
    const assistant = assistantOverride ?? targetAssistant;
    if (assistantOverride) setTargetAssistant(assistantOverride);
    const pack =
      !assistantOverride && contextPack
        ? contextPack
        : buildAiSubscriptionContextPack(wsWithSnapshot, {
            plotId: packPlotId,
            tableId: packTableId,
            targetAssistant: assistant,
            userGoal: contextGoal.trim() || undefined,
          });
    await copyToClipboard(pack.prompt);
    flashCopied(key);
    s.notify(`Copied AI Context Pack for ${assistant} (${(pack.charCount / 1024).toFixed(1)} KB)`);
  };

  const handleApplyPatch = () => {
    if (!patchInput.trim()) return;
    const outcome = s.applyAiPatchText(patchInput);
    setPatchOutcome(outcome);
  };

  const handleInstall = async (targets: AgentTargetId[], dryRun: boolean) => {
    setBusy(true);
    try {
      const res = await installAgentConfigs(targets, dryRun);
      setReports(res);
      const updated = await detectAgentConfigs();
      setStatuses(updated);
      s.notify(
        dryRun
          ? `Dry-run checked ${res.length} AI client config(s)`
          : `Configured ${res.length} AI client(s) with .bak backups`,
      );
    } catch (err) {
      s.notify(`Install failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const statusByTarget = useMemo(() => new Map(statuses.map((st) => [st.target, st])), [statuses]);

  const installedMcpLabels = useMemo(() => {
    const labelMap = new Map(ALL_11_CLIENTS.map((c) => [c.id, c.label]));
    return reports
      .filter((r) => !r.dryRun && r.target !== 'chatgpt')
      .map((r) => labelMap.get(r.target) ?? r.target);
  }, [reports]);

  const onlyChatgptGuideSaved = useMemo(
    () => reports.length > 0 && reports.every((r) => !r.dryRun && r.target === 'chatgpt'),
    [reports],
  );

  const liveBadgeClass =
    s.wsStatus === 'connected'
      ? 'sc-badge sc-badge-success'
      : s.wsStatus === 'connecting'
        ? 'sc-badge sc-badge-fit'
        : 'sc-badge';

  const liveStateText =
    s.wsStatus === 'connected'
      ? 'Connected · ws://127.0.0.1:47841'
      : s.wsStatus === 'connecting'
        ? 'Connecting · ws://127.0.0.1:47841'
        : 'Live Canvas · ws://127.0.0.1:47841';

  return (
    <Modal
      id="agent-hub-modal"
      title="AI Agent Hub"
      subtitle="Use SigCurve with Claude, ChatGPT, Gemini, Codex, Cursor, or any MCP client — zero API keys"
      wide
      close={close}
    >
      {/* Compact Status Header Pills */}
      <div className="sc-row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <span className={liveBadgeClass} data-testid="agent-live-badge" data-ws-status={s.wsStatus}>
          <span
            className={`sc-status-dot ${
              s.wsStatus === 'connected' ? 'online' : s.wsStatus === 'connecting' ? 'computing' : ''
            }`}
          />
          {liveStateText}
        </span>
        <span className="sc-badge sc-badge-fit">MCP HTTP · http://127.0.0.1:47842/mcp</span>
        <span className="sc-badge sc-badge-accent" data-testid="agent-capabilities-badge">
          37 Tools · 10 Resources · 7 Prompts · PNG Vision
        </span>
        <button
          type="button"
          className="sc-btn sc-btn-ghost sc-btn-sm"
          data-testid="agent-open-ai-guide"
          style={{ marginLeft: 'auto', height: 24, fontSize: 11.5 }}
          title="Open Chapter 5 of the SigCurve Guide Book: Connecting Claude, ChatGPT, Gemini & Local Ollama"
          onClick={() => {
            setPendingGuideChapter('ai-setup');
            s.setActiveModal('guide-book');
          }}
        >
          <Icon name="file-text" size={12} />
          <span>AI Setup Guide</span>
        </button>
      </div>

      {/* 3-Tab Segmented Switcher */}
      <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="sc-subtabs" role="tablist" aria-label="Agent Hub views">
          {(
            [
              {
                id: 'setup',
                label: '1-Click Setup',
                tip: 'Auto-configure local MCP across 11 desktop & IDE AI clients',
              },
              {
                id: 'subscriptions',
                label: 'Your AI Chat (Zero Setup)',
                tip: 'Copy context for Claude.ai, ChatGPT, or Gemini web and paste patches back',
              },
              {
                id: 'endpoints',
                label: 'Endpoints & CLI',
                tip: 'Copy raw MCP JSON config and inspect live :47841 canvas sync events',
              },
            ] as const
          ).map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`agent-tab-${t.id}`}
                title={t.tip}
                className={`sc-subtab ${active ? 'active' : ''}`}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {tab === 'setup' && s.isDesktop && (
          <div className="sc-row" style={{ gap: 6 }}>
            <button
              type="button"
              className="sc-btn sc-btn-sm"
              title="Preview MCP config changes without modifying files"
              disabled={busy}
              onClick={() =>
                void handleInstall(
                  ALL_11_CLIENTS.map((c) => c.id),
                  true,
                )
              }
            >
              Dry-Run
            </button>
            <button
              type="button"
              className="sc-btn sc-btn-primary sc-btn-sm"
              title="Configure SigCurve MCP across all 11 AI clients with .bak backups"
              disabled={busy}
              onClick={() =>
                void handleInstall(
                  ALL_11_CLIENTS.map((c) => c.id),
                  false,
                )
              }
            >
              Install All 11
            </button>
          </div>
        )}
      </div>

      {/* =====================================================================
          Tab 1: 1-Click Setup + Copy Agent Prompt Strip
         ===================================================================== */}
      {tab === 'setup' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Ready-to-Paste Agent Prompts Strip */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="agent-prompts-strip">
            <div className="sc-spread">
              <div className="sc-row" style={{ gap: 6 }}>
                <Icon name="sparkle" size={13} />
                <strong style={{ fontSize: 12.5, color: 'var(--ink)' }}>Copy Agent Prompt</strong>
              </div>
              <span style={{ fontSize: 11, color: 'var(--mute)' }}>
                1-click paste for Claude, Codex &amp; Cursor
              </span>
            </div>

            <div className="sc-card-grid cols-3">
              {QUICK_AGENT_PROMPTS.map((item) => {
                const isCopied = copiedKey === `prompt:${item.id}`;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`agent-prompt-${item.id}`}
                    title={item.tip}
                    className={`sc-choice-card ${isCopied ? 'active' : ''}`}
                    style={{ padding: '10px 12px', gap: 6 }}
                    onClick={async () => {
                      await copyToClipboard(item.buildPrompt(s.workspace.name));
                      flashCopied(`prompt:${item.id}`);
                      s.notify(`Copied prompt: ${item.title}`);
                    }}
                  >
                    <div className="sc-spread" style={{ width: '100%' }}>
                      <span className="sc-badge sc-badge-pill">{item.tag}</span>
                      <span
                        className="sc-row"
                        style={{
                          gap: 4,
                          fontSize: 11,
                          fontWeight: 600,
                          color: isCopied ? 'var(--success)' : 'var(--accent)',
                        }}
                      >
                        <Icon name={isCopied ? 'check' : 'copy'} size={11} />
                        <span>{isCopied ? 'Copied ✓' : 'Copy'}</span>
                      </span>
                    </div>
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        lineHeight: '16px',
                        color: 'var(--ink)',
                      }}
                    >
                      {item.title}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Web-mode clarity banner so browser users aren't stuck on disabled desktop install tiles */}
          {!s.isDesktop && (
            <div
              className="sc-card"
              data-testid="agent-web-setup-callout"
              style={{
                padding: '10px 12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 10,
                background: 'var(--panel)',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 220, flex: 1 }}>
                <strong style={{ fontSize: 12, color: 'var(--ink)' }}>
                  1-Click live app setup runs in SigCurve Desktop
                </strong>
                <span style={{ fontSize: 11.5, color: 'var(--mute)', lineHeight: '16px' }}>
                  In your browser, use Claude.ai, ChatGPT, or Gemini right now with zero install—or
                  download SigCurve Desktop for live 1-click MCP sync.
                </span>
              </div>
              <div className="sc-row" style={{ gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  className="sc-btn sc-btn-primary sc-btn-sm"
                  data-testid="agent-web-switch-sub"
                  onClick={() => setTab('subscriptions')}
                >
                  Use Web Chat Now →
                </button>
                <a
                  href={SIGCURVE_DESKTOP_DOWNLOAD_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="sc-btn sc-btn-sm"
                  style={{ textDecoration: 'none' }}
                >
                  Download Desktop ↗
                </a>
              </div>
            </div>
          )}

          {/* 11-Client Auto-Configurator Grid */}
          <div className="sc-card-grid">
            {ALL_11_CLIENTS.map((client) => {
              const st = statusByTarget.get(client.id);
              const isChatgptGuide = client.id === 'chatgpt';
              const configured = Boolean(st?.configured);
              const detected = Boolean(st?.exists && !st?.configured);
              const stateLabel = isChatgptGuide
                ? configured
                  ? 'Guide Ready'
                  : s.isDesktop
                    ? 'Save Guide'
                    : 'Web Chat'
                : configured
                  ? 'Configured'
                  : detected
                    ? 'Detected'
                    : s.isDesktop
                      ? 'Configure'
                      : 'Desktop / CLI';

              const canClick = s.isDesktop || isChatgptGuide;

              return (
                <button
                  key={client.id}
                  type="button"
                  data-testid={`agent-client-${client.id}`}
                  disabled={busy || !canClick}
                  title={
                    isChatgptGuide
                      ? s.isDesktop
                        ? 'Saves a SIGCURVE_CHATGPT.md setup guide (for live ChatGPT web use, open Your AI Chat tab)'
                        : 'Open Your AI Chat tab to copy your study context into chatgpt.com'
                      : s.isDesktop
                        ? `Configure SigCurve MCP for ${client.label} with .bak backup (quit & reopen ${client.label} afterwards)`
                        : `${client.label} live MCP setup requires SigCurve Desktop or the SigCurve CLI`
                  }
                  className={`sc-choice-card ${configured && !isChatgptGuide ? 'active' : ''}`}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '9px 11px',
                    cursor: canClick ? 'pointer' : 'default',
                    opacity: 1,
                  }}
                  onClick={() => {
                    if (s.isDesktop) {
                      void handleInstall([client.id], false);
                    } else if (isChatgptGuide) {
                      setTargetAssistant('ChatGPT');
                      setTab('subscriptions');
                    }
                  }}
                >
                  <span className="sc-row" style={{ gap: 6, minWidth: 0 }}>
                    <span
                      className={`sc-status-dot ${configured && !isChatgptGuide ? 'online' : ''}`}
                      style={
                        detected || (configured && isChatgptGuide)
                          ? { background: 'var(--amber)' }
                          : undefined
                      }
                    />
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: 'var(--ink)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {client.label}
                    </span>
                  </span>
                  <span
                    style={{
                      fontSize: 10,
                      color:
                        configured && !isChatgptGuide
                          ? 'var(--success)'
                          : configured && isChatgptGuide
                            ? 'var(--amber)'
                            : 'var(--mute)',
                    }}
                  >
                    {stateLabel}
                  </span>
                </button>
              );
            })}
          </div>

          {reports.length > 0 && reports[0].dryRun && (
            <div className="sc-badge sc-badge-success" style={{ alignSelf: 'flex-start' }}>
              Dry-run verified {reports.length} client(s) — no files changed yet
            </div>
          )}

          {reports.length > 0 && !reports[0].dryRun && (
            <div
              className="sc-card"
              data-testid="agent-post-install-steps"
              style={{
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                borderColor: 'color-mix(in srgb, var(--success) 45%, var(--edge))',
                background: 'color-mix(in srgb, var(--success) 6%, var(--panel))',
              }}
            >
              <div className="sc-spread" style={{ gap: 8, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: 12, color: 'var(--ink)' }}>
                  {onlyChatgptGuideSaved
                    ? 'ChatGPT guide saved — use Web Chat for instant replies'
                    : `Configured ${reports.length} client(s)${reports.some((r) => r.backupPath) ? ' (with .bak backups)' : ''} — next steps:`}
                </strong>
                {onlyChatgptGuideSaved && (
                  <button
                    type="button"
                    className="sc-btn sc-btn-primary sc-btn-sm"
                    onClick={() => {
                      setTargetAssistant('ChatGPT');
                      setTab('subscriptions');
                    }}
                  >
                    Open Your AI Chat →
                  </button>
                )}
              </div>
              {onlyChatgptGuideSaved ? (
                <div style={{ fontSize: 11.5, color: 'var(--mute)', lineHeight: '16px' }}>
                  ChatGPT Desktop does not connect to local stdio MCP configs directly. Use the{' '}
                  <strong style={{ color: 'var(--ink)' }}>Your AI Chat (Zero Setup)</strong> tab to
                  copy your study context into <code className="sc-mono">chatgpt.com</code> and
                  paste updates back.
                </div>
              ) : (
                <ol
                  style={{
                    margin: 0,
                    paddingLeft: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                    fontSize: 11.5,
                    color: 'var(--mute)',
                    lineHeight: '16px',
                  }}
                >
                  <li>
                    <strong style={{ color: 'var(--ink)' }}>Quit &amp; reopen</strong>{' '}
                    {installedMcpLabels.length <= 3
                      ? installedMcpLabels.join(', ')
                      : `${installedMcpLabels.slice(0, 3).join(', ')} (+${installedMcpLabels.length - 3} more)`}{' '}
                    so it loads SigCurve&apos;s live tools.
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink)' }}>Keep SigCurve open</strong>, then copy a
                    starter prompt above and paste it into your AI app.
                  </li>
                  <li>
                    <strong style={{ color: 'var(--ink)' }}>Watch edits stream live</strong> onto your
                    canvas—press <code className="sc-mono">⌘Z</code> anytime to undo.
                  </li>
                </ol>
              )}
            </div>
          )}

          {/* 1-Line CLI Install Bar */}
          <div
            className="sc-spread"
            style={{
              background: 'var(--panel)',
              padding: '9px 12px',
              borderRadius: 7,
              border: '1px solid var(--edge)',
            }}
          >
            <div className="sc-row" style={{ gap: 8 }}>
              <span className="sc-badge">CLI</span>
              <code className="sc-mono" style={{ fontSize: 12, color: 'var(--ink)' }}>
                sigcurve install-agent all
              </code>
            </div>
            <button
              type="button"
              className="sc-btn sc-btn-sm"
              title="Copy 1-line CLI command to configure all local AI clients"
              onClick={async () => {
                await copyToClipboard('sigcurve install-agent all');
                flashCopied('cli');
                s.notify('Copied install command');
              }}
            >
              <Icon name={copiedKey === 'cli' ? 'check' : 'copy'} size={12} />
              <span>{copiedKey === 'cli' ? 'Copied ✓' : 'Copy'}</span>
            </button>
          </div>
        </div>
      )}

      {/* =====================================================================
          Tab 2: Your AI Chat (Zero Setup — Claude.ai / ChatGPT / Gemini Web)
         ===================================================================== */}
      {tab === 'subscriptions' && (
        <div
          style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
          data-testid="agent-panel-subscriptions"
        >
          {/* Plain-English 3-Step Walkthrough */}
          <div
            data-testid="agent-web-steps"
            style={{
              fontSize: 11.5,
              lineHeight: '17px',
              color: 'var(--mute)',
              background: 'var(--panel)',
              border: '1px solid var(--edge)',
              borderRadius: 7,
              padding: '8px 11px',
            }}
          >
            <strong style={{ color: 'var(--ink)' }}>How it works (no API key or install):</strong>{' '}
            <strong style={{ color: 'var(--ink)' }}>1.</strong> Copy your study context below{' '}
            <strong style={{ color: 'var(--ink)' }}>→ 2.</strong> Paste into{' '}
            <code className="sc-mono">{WEB_ASSISTANT_LINKS[targetAssistant].domain}</code>{' '}
            <strong style={{ color: 'var(--ink)' }}>→ 3.</strong> Paste the reply into Step 2 to apply
            changes live (<code className="sc-mono">⌘Z</code> undoes).
          </div>

          {/* 4 Minimalist Subscription Cards */}
          <div className="sc-sub-card-grid">
            {SUBSCRIPTION_CARDS.map((card) => {
              const isCopied = copiedKey === `sub:${card.id}`;
              const isSelected = Boolean(card.assistant && targetAssistant === card.assistant);
              return (
                <button
                  key={card.id}
                  type="button"
                  data-testid={`agent-sub-card-${card.id}`}
                  title={card.tip}
                  className={`sc-sub-card ${isSelected || isCopied ? 'active' : ''}`}
                  onClick={() => {
                    if (card.assistant) {
                      void handleCopyContextPack(card.assistant, `sub:${card.id}`);
                    } else {
                      setTab('setup');
                    }
                  }}
                >
                  <div className="sc-spread" style={{ width: '100%', gap: 8 }}>
                    <strong style={{ fontSize: 12.5, color: 'var(--ink)' }}>{card.title}</strong>
                    <span className="sc-badge sc-badge-pill">{card.badge}</span>
                  </div>
                  <span style={{ fontSize: 11.5, color: 'var(--mute)', lineHeight: '16px' }}>
                    {card.detail}
                  </span>
                  <span
                    className="sc-row"
                    style={{
                      gap: 4,
                      fontSize: 11,
                      fontWeight: 600,
                      color: isCopied ? 'var(--success)' : 'var(--accent)',
                    }}
                  >
                    <Icon name={isCopied ? 'check' : card.assistant ? 'copy' : 'arrow-right'} size={11} />
                    <span>{isCopied ? 'Context Pack Copied ✓' : card.ctaLabel}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* Step 1: 1-Click Copy AI Context Pack */}
          <div className="sc-card" style={{ overflow: 'hidden' }}>
            <div className="sc-card-head" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div className="sc-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <span className="sc-card-title">1. Copy AI Context Pack</span>
                {contextPack && (
                  <>
                    <span className="sc-badge sc-badge-fit sc-mono">
                      Grade {contextPack.snapshot.reviewerGrade} · {contextPack.snapshot.reviewerScore}/100
                    </span>
                    <span className="sc-badge sc-mono">
                      {(contextPack.charCount / 1024).toFixed(1)} KB · {targetAssistant}
                    </span>
                  </>
                )}
              </div>
              <button
                type="button"
                className="sc-btn sc-btn-ghost sc-btn-sm"
                title="Toggle preview of the compact Markdown and JSON prompt pack"
                onClick={() => setShowPackPreview((v) => !v)}
              >
                {showPackPreview ? 'Hide Preview' : 'Preview ▾'}
              </button>
            </div>

            <div className="sc-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="sc-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input
                  type="text"
                  className="sc-input"
                  data-testid="agent-context-goal-input"
                  aria-label="Optional instruction for your AI chat"
                  placeholder="Optional ask (e.g. audit outliers, Nature 1-col Okabe-Ito, tighten title)…"
                  value={contextGoal}
                  onChange={(e) => setContextGoal(e.target.value)}
                  style={{ flex: '1 1 240px', minWidth: 0 }}
                />
                <button
                  type="button"
                  className="sc-btn sc-btn-primary"
                  data-testid="agent-copy-context-pack"
                  title="Copy compact data, stats, Reviewer #2 findings, and reply instructions for your AI chat"
                  onClick={() => void handleCopyContextPack(undefined, 'context-pack')}
                >
                  <Icon name={copiedKey === 'context-pack' ? 'check' : 'copy'} size={13} />
                  <span>
                    {copiedKey === 'context-pack'
                      ? `Copied for ${targetAssistant} ✓`
                      : `Copy Context for ${targetAssistant}`}
                  </span>
                </button>
                {!s.isDesktop && (
                  <a
                    href={WEB_ASSISTANT_LINKS[targetAssistant].url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="sc-btn"
                    data-testid="agent-open-web-ai"
                    title={`Open ${WEB_ASSISTANT_LINKS[targetAssistant].domain} in a new tab`}
                    style={{ textDecoration: 'none' }}
                  >
                    <span>Open {targetAssistant} ↗</span>
                  </a>
                )}
              </div>

              {showPackPreview && contextPack && (
                <pre
                  className="sc-code-pre"
                  data-testid="agent-context-pack-preview"
                  style={{ maxHeight: 160, padding: 10, fontSize: 11 }}
                >
                  {contextPack.prompt}
                </pre>
              )}
            </div>
          </div>

          {/* Step 2: Paste-Back Safe AI Reply Patch */}
          <div className="sc-card" style={{ overflow: 'hidden' }}>
            <div className="sc-card-head" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div className="sc-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <span className="sc-card-title">2. Apply AI Reply Patch</span>
                {parsedPatchPreview &&
                  (parsedPatchPreview.ok ? (
                    <span className="sc-badge sc-badge-success">
                      Valid · {parsedPatchPreview.patch.actions.length} action
                      {parsedPatchPreview.patch.actions.length === 1 ? '' : 's'}
                    </span>
                  ) : (
                    <span className="sc-badge sc-badge-warn">Needs valid JSON patch</span>
                  ))}
              </div>
              <button
                type="button"
                className="sc-chip"
                data-testid="agent-patch-sample-btn"
                title="Insert a sample sigcurve-patch-v1 JSON block to test Paste-Back"
                onClick={() => {
                  setPatchInput(SAMPLE_AI_PATCH);
                  setPatchOutcome(null);
                }}
              >
                Sample Patch
              </button>
            </div>

            <div className="sc-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <textarea
                className="sc-sub-patch"
                data-testid="agent-paste-patch-input"
                aria-label="Paste AI reply JSON patch"
                rows={4}
                placeholder={'Paste the full reply from Claude, ChatGPT, or Gemini — SigCurve automatically finds the update block…'}
                value={patchInput}
                onChange={(e) => {
                  setPatchInput(e.target.value);
                  setPatchOutcome(null);
                }}
              />

              <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div style={{ minWidth: 0, flex: '1 1 220px' }}>
                  {patchOutcome ? (
                    <span
                      className={`sc-badge ${patchOutcome.ok ? 'sc-badge-success' : 'sc-badge-warn'}`}
                      data-testid="agent-patch-status"
                      style={{ whiteSpace: 'normal' }}
                    >
                      {patchOutcome.summary}
                    </span>
                  ) : parsedPatchPreview && !parsedPatchPreview.ok ? (
                    <span style={{ fontSize: 11.5, color: 'var(--amber)' }}>
                      {parsedPatchPreview.error}
                    </span>
                  ) : (
                    <span style={{ fontSize: 11.5, color: 'var(--mute)' }}>
                      Strict allow-list validation · applies live with full <code className="sc-mono">⌘Z</code> Undo
                    </span>
                  )}
                </div>

                <div className="sc-row" style={{ gap: 6 }}>
                  {patchOutcome?.ok && s.canUndo && (
                    <button
                      type="button"
                      className="sc-btn sc-btn-sm"
                      title="Undo the applied AI patch (⌘Z)"
                      onClick={s.undo}
                    >
                      <Icon name="undo" size={12} />
                      <span>Undo</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="sc-btn sc-btn-primary"
                    data-testid="agent-apply-patch-btn"
                    title="Validate and apply the pasted AI JSON patch with full Undo"
                    disabled={!patchInput.trim()}
                    onClick={handleApplyPatch}
                  >
                    <Icon name="check" size={13} />
                    <span>Apply AI Reply Patch</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          Tab 3: Endpoints & CLI
         ===================================================================== */}
      {tab === 'endpoints' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* MCP JSON Config Card */}
          <div className="sc-card">
            <div className="sc-card-head">
              <span className="sc-card-title">MCP Client Config (JSON)</span>
              <button
                type="button"
                className="sc-btn sc-btn-sm"
                title="Copy raw MCP server JSON snippet for manual client setup"
                onClick={async () => {
                  await copyToClipboard(MCP_SNIPPET);
                  flashCopied('mcp');
                  s.notify('Copied MCP JSON snippet');
                }}
              >
                <Icon name={copiedKey === 'mcp' ? 'check' : 'copy'} size={12} />
                <span>{copiedKey === 'mcp' ? 'Copied ✓' : 'Copy JSON'}</span>
              </button>
            </div>
            <pre className="sc-code-pre" style={{ border: 0, borderRadius: 0, maxHeight: 170 }}>
              {MCP_SNIPPET}
            </pre>
          </div>

          {/* Live Sync Controls & Activity */}
          <div className="sc-card">
            <div className="sc-card-head">
              <div className="sc-row" style={{ gap: 8 }}>
                <span className="sc-card-title">Live Canvas Sync (:47841)</span>
                <span className="sc-badge">{s.wsLogs.length} event(s)</span>
              </div>
              <div className="sc-row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  title="Reconnect to the local :47841 WebSocket canvas bridge"
                  onClick={s.reconnectWs}
                >
                  Reconnect
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  title="Push current workspace state to connected MCP agents"
                  disabled={s.wsStatus !== 'connected'}
                  onClick={() => s.syncWorkspaceToWs()}
                >
                  Push Workspace
                </button>
              </div>
            </div>
            <div className="sc-card-body" style={{ maxHeight: 140, overflowY: 'auto' }}>
              {s.wsLogs.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--mute)' }}>
                  Waiting for <code className="sc-mono">sigcurve-mcp</code> or{' '}
                  <code className="sc-mono">sigcurve --sync</code> events.
                </div>
              ) : (
                s.wsLogs.map((entry) => (
                  <div
                    key={entry.id}
                    className="sc-spread"
                    style={{ fontSize: 11, padding: '3px 0', borderBottom: '1px solid var(--line)' }}
                  >
                    <span className="sc-mono">
                      [{entry.direction.toUpperCase()}] {entry.summary}
                    </span>
                    <span style={{ color: 'var(--mute)' }}>{entry.timestamp.slice(11, 19)}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
