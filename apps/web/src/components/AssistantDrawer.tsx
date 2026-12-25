import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  applyAllSafeIntegrityFixes,
  applyPlotPatch,
  auditStudyIntegrity,
  autoAnalyzeTable,
  parseNaturalLanguageIntent,
  proposeFigureCritique,
  type AutoAnalyzeResult,
  type FigureCritiqueIssue,
  type IntegrityGrade,
  type IntegrityIssue,
  type ParsedNaturalLanguageIntent,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core';
import {
  buildAiSubscriptionContextPack,
  safeParseAiPatchResponse,
} from '@sigcurve/stat-data';
import {
  buildByokRequest,
  buildLocalCliOptions,
  BYOK_DEFAULT_MODELS,
  BYOK_EFFORT_OPTIONS,
  BYOK_MODEL_PRESETS,
  CUSTOM_MODEL_SENTINEL,
  extractLlmReplyText,
  getClaudeModelGuidance,
  groupModelPresets,
  isPresetModel,
  loadStoredAiPrefs,
  LOCAL_CLI_EFFORT_OPTIONS,
  LOCAL_CLI_MODEL_PRESETS,
  OLLAMA_MODEL_PRESETS,
  saveStoredAiPrefs,
  type AiEffortLevel,
  type ByokProvider,
  type StoredAiPrefs,
} from '../store/aiModelConfig';
import {
  detectLocalAiClis,
  invokeDesktop,
  listenLocalCliStream,
  runLocalCliPrompt,
  type LocalAiCliId,
  type LocalAiCliInfo,
  type LocalCliStreamEvent,
  type NotionProxyResponse,
} from '../store/desktopBridge';
import { buildResolvedPlotScene, resolvePlotLinkedResults } from '../store/plotScene';
import {
  resolveStudioContextTargets,
  useStudio,
  type ApplyAiPatchOutcome,
} from '../store/workspaceStore';
import { setPendingGuideChapter } from '../guide/GuideBookModal';
import { setPendingElnTarget, type ElnTabId } from './modals/NotionModal';
import { copyToClipboard, fmtP, Icon } from './UI';

export type AssistantTab = 'auto-analyze' | 'reviewer' | 'sub-ai' | 'activity';

type SubAiTarget = 'Claude.ai' | 'ChatGPT' | 'Gemini';

const SUB_AI_WEB_LINKS: Record<SubAiTarget, { url: string; domain: string }> = {
  'Claude.ai': { url: 'https://claude.ai', domain: 'claude.ai' },
  ChatGPT: { url: 'https://chatgpt.com', domain: 'chatgpt.com' },
  Gemini: { url: 'https://gemini.google.com', domain: 'gemini.google.com' },
};

const SAMPLE_DRAWER_PATCH = JSON.stringify(
  {
    schemaVersion: 'sigcurve-patch-v1',
    summary: 'Apply Nature 1-col Okabe-Ito style & safe Reviewer #2 fixes',
    actions: [
      { op: 'set_journal_preset', journalPreset: 'nature-1col' },
      { op: 'set_palette', palette: 'okabe_ito' },
      { op: 'apply_safe_fixes' },
    ],
  },
  null,
  2,
);

export interface AgentFeedEntry {
  id: string;
  tool: string;
  summary: string;
  timestamp: string;
}

export interface AssistantDrawerProps {
  open: boolean;
  onClose: () => void;
  agentFeed?: ReadonlyArray<AgentFeedEntry>;
  initialTab?: AssistantTab;
  onToggleSplitView?: () => void;
}

const GRADE_COLOR: Record<IntegrityGrade, string> = {
  A: 'var(--success)',
  B: 'var(--fit)',
  C: 'var(--amber)',
  D: 'var(--amber)',
  F: 'var(--error)',
};

const SEVERITY_BADGE: Record<'critical' | 'warning' | 'info', string> = {
  critical: 'sc-badge-error',
  warning: 'sc-badge-warn',
  info: 'sc-badge-accent',
};

function ScoreRing({ score, grade }: { score: number; grade: IntegrityGrade }) {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const r = 27;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - clamped / 100);
  const strokeColor = GRADE_COLOR[grade];

  return (
    <div
      data-testid="reviewer-score-badge"
      data-score={clamped}
      data-grade={grade}
      style={{
        position: 'relative',
        width: 64,
        height: 64,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <svg width={64} height={64} viewBox="0 0 64 64" aria-hidden style={{ transform: 'rotate(-90deg)' }}>
        <circle cx="32" cy="32" r={r} fill="none" stroke="var(--line)" strokeWidth="4.5" />
        <circle
          cx="32"
          cy="32"
          r={r}
          fill="none"
          stroke={strokeColor}
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={dashOffset}
          style={{ transition: 'stroke-dashoffset 280ms var(--ease-spring)' }}
        />
      </svg>
      <div
        style={{
          position: 'absolute',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          lineHeight: 1.05,
        }}
      >
        <span className="sc-mono" style={{ fontSize: 15, fontWeight: 700, color: 'var(--ink)' }}>
          {clamped}
        </span>
        <span
          style={{
            fontSize: 8.5,
            fontWeight: 700,
            letterSpacing: '0.01em',
            color: strokeColor,
            marginTop: 1,
          }}
        >
          Grade {grade}
        </span>
      </div>
    </div>
  );
}

function mapElnFormatToTab(fmt: string | undefined): ElnTabId {
  switch (fmt) {
    case 'obsidian':
      return 'obsidian';
    case 'benchling':
      return 'benchling';
    case 'elabftw':
    case 'ro-crate-eln':
      return 'elabftw';
    case 'quarto':
    case 'jupyter':
      return 'quarto';
    case 'latex':
      return 'overleaf';
    default:
      return 'notion';
  }
}

export function redactLlmSecrets(text: string): string {
  if (!text) return text;
  return text
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]')
    .replace(/sk-ant-[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/sk-(?:proj-|live-|test-|svcacct-)[A-Za-z0-9_-]{10,}/g, '[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, '[REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED]')
    .replace(/ntn_[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/secret_[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/ya29\.[A-Za-z0-9._-]{8,}/g, '[REDACTED]')
    .replace(/1\/\/[0-9A-Za-z_-]{16,}/g, '[REDACTED]')
    .replace(/(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,})/g, '[REDACTED]')
    .replace(
      /([?&](?:key|api_key|apikey|token|access_token|refresh_token|client_secret)=)[^&\s"'<>]+/gi,
      '$1[REDACTED]',
    )
    .replace(
      /("(?:access_token|refresh_token|client_secret|api_key|apiKey)"\s*:\s*")[^"]+(")/g,
      '$1[REDACTED]$2',
    )
    .replace(/\b(client_secret=)[^&\s"'<>]+/gi, '$1[REDACTED]');
}

export function formatLlmConnectionError(
  rawMessage: string,
  status: number | undefined,
  mode: 'ollama' | 'byok',
  model: string,
  isDesktop: boolean,
): string {
  const safeMessage = redactLlmSecrets(rawMessage);
  const lower = safeMessage.toLowerCase();
  if (mode === 'ollama') {
    if (
      status === 404 ||
      (lower.includes('model') && (lower.includes('not found') || lower.includes('does not exist')))
    ) {
      return `Ollama model "${model}" is not installed. Run \`ollama pull ${model}\` in a terminal, then retry.`;
    }
    if (
      lower.includes('tcp connect') ||
      lower.includes('connection refused') ||
      lower.includes('econnrefused') ||
      lower.includes('error sending request') ||
      lower.includes('failed to fetch') ||
      lower.includes('networkerror') ||
      lower.includes('load failed')
    ) {
      return isDesktop
        ? 'Cannot connect to local Ollama at 127.0.0.1:11434. Start it with `ollama serve` (or open the Ollama app) and try again.'
        : 'Cannot reach local Ollama from the browser at 127.0.0.1:11434. Start Ollama with `OLLAMA_ORIGINS=* ollama serve`, use SigCurve Desktop, or copy the Context Pack above.';
    }
    if (lower.includes('timed out') || lower.includes('timeout')) {
      return `Ollama timed out waiting for "${model}". Cold-loading a large model can take a minute — retry once warm or try \`ollama pull llama3.2\`.`;
    }
    if (status !== undefined) {
      return `Local Ollama returned HTTP ${status}: ${safeMessage.slice(0, 180)}`;
    }
    return `Local Ollama error: ${safeMessage}`;
  }

  if (status === 401 || status === 403) {
    return `Provider rejected credentials (HTTP ${status}). Verify your memory-only API key and try again.`;
  }
  if (status === 429) {
    return 'Provider rate limit exceeded (HTTP 429). Wait a moment and retry.';
  }
  if (status === 404) {
    return `Model "${model}" was not found (HTTP 404). Check the model ID and retry.`;
  }
  if (status !== undefined) {
    return `Provider returned HTTP ${status}: ${safeMessage.slice(0, 180)}`;
  }
  return safeMessage;
}

export function AssistantDrawer({
  open,
  onClose,
  agentFeed,
  initialTab,
  onToggleSplitView,
}: AssistantDrawerProps) {
  const s = useStudio();
  const [tab, setTab] = useState<AssistantTab>(initialTab ?? 'auto-analyze');
  const [entered, setEntered] = useState(() => typeof window === 'undefined');
  const [nlQuery, setNlQuery] = useState('');
  const [lastExecuted, setLastExecuted] = useState<string | null>(null);
  const [selectedTableId, setSelectedTableId] = useState<string>('');
  const [autoResult, setAutoResult] = useState<AutoAnalyzeResult | null>(null);
  const [showCriteria, setShowCriteria] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Tab 3: Subscription-First "Use My AI" & Collapsible Local Ollama / BYOK state
  const [subTarget, setSubTarget] = useState<SubAiTarget>('Claude.ai');
  const [subGoal, setSubGoal] = useState('');
  const [patchText, setPatchText] = useState('');
  const [patchOutcome, setPatchOutcome] = useState<ApplyAiPatchOutcome | null>(null);
  const [localLlmOpen, setLocalLlmOpen] = useState(false);
  const [llmMode, setLlmMode] = useState<'ollama' | 'cli' | 'byok'>('ollama');
  const [aiPrefs, setAiPrefs] = useState<StoredAiPrefs>(() => loadStoredAiPrefs());
  const [cliCustomMode, setCliCustomMode] = useState<Record<LocalAiCliId, boolean>>(() => {
    const init = loadStoredAiPrefs();
    return {
      claude: Boolean(init.cliModels.claude && !isPresetModel(LOCAL_CLI_MODEL_PRESETS.claude, init.cliModels.claude)),
      codex: Boolean(init.cliModels.codex && !isPresetModel(LOCAL_CLI_MODEL_PRESETS.codex, init.cliModels.codex)),
      gemini: Boolean(init.cliModels.gemini && !isPresetModel(LOCAL_CLI_MODEL_PRESETS.gemini, init.cliModels.gemini)),
    };
  });
  const [byokCustomMode, setByokCustomMode] = useState<Record<ByokProvider, boolean>>(() => {
    const init = loadStoredAiPrefs();
    return {
      anthropic: !isPresetModel(BYOK_MODEL_PRESETS.anthropic, init.byokModels.anthropic),
      openai: !isPresetModel(BYOK_MODEL_PRESETS.openai, init.byokModels.openai),
      gemini: !isPresetModel(BYOK_MODEL_PRESETS.gemini, init.byokModels.gemini),
    };
  });
  const [ollamaCustomMode, setOllamaCustomMode] = useState<boolean>(() => {
    const init = loadStoredAiPrefs();
    return !isPresetModel(OLLAMA_MODEL_PRESETS, init.ollamaModel);
  });
  const [localClis, setLocalClis] = useState<LocalAiCliInfo[]>([]);
  const [selectedCli, setSelectedCli] = useState<LocalAiCliId>('claude');
  // One key per provider, so a key typed for one is never sent to another.
  const [byokApiKeys, setByokApiKeys] = useState<Record<ByokProvider, string>>({
    anthropic: '',
    openai: '',
    gemini: '',
  });
  const [llmBusy, setLlmBusy] = useState(false);
  const [llmPhase, setLlmPhase] = useState('Thinking…');
  const [llmElapsedMs, setLlmElapsedMs] = useState(0);
  const [llmStatus, setLlmStatus] = useState<{ tone: 'success' | 'warn'; text: string } | null>(null);
  const [llmReplyPreview, setLlmReplyPreview] = useState<string | null>(null);

  const ollamaModel = aiPrefs.ollamaModel;
  const byokProvider = aiPrefs.byokProvider;
  const byokModel = aiPrefs.byokModels[byokProvider];
  const byokEffort = aiPrefs.byokEfforts[byokProvider];
  const byokApiKey = byokApiKeys[byokProvider];
  const cliModel = aiPrefs.cliModels[selectedCli];
  const cliEffort = aiPrefs.cliEfforts[selectedCli];
  const cliClaudeGuidance =
    selectedCli === 'claude' ? getClaudeModelGuidance(cliModel, 'cli') : null;
  const byokClaudeGuidance =
    byokProvider === 'anthropic' ? getClaudeModelGuidance(byokModel, 'byok') : null;

  useEffect(() => {
    saveStoredAiPrefs(aiPrefs);
  }, [aiPrefs]);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const llmRequestIdRef = useRef(0);
  const activeCliStreamIdRef = useRef<string | null>(null);
  const llmReplyPreRef = useRef<HTMLPreElement | null>(null);
  const llmAbortRef = useRef<AbortController | null>(null);
  const llmModeTouchedRef = useRef(false);
  const cliManuallySelectedRef = useRef(false);

  const handleCancelLlm = () => {
    llmRequestIdRef.current += 1;
    activeCliStreamIdRef.current = null;
    if (llmAbortRef.current) {
      llmAbortRef.current.abort();
      llmAbortRef.current = null;
    }
    setLlmBusy(false);
    setLlmStatus({
      tone: 'warn',
      text: 'Request cancelled.',
    });
  };

  const flashCopied = (key: string) => {
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
  };

  // Sync optional initialTab and animate slide-in cleanly on open
  useEffect(() => {
    if (!open) {
      setEntered(false);
      return;
    }
    if (initialTab) setTab(initialTab);
    const raf = window.requestAnimationFrame(() => setEntered(true));
    return () => window.cancelAnimationFrame(raf);
  }, [open, initialTab]);

  // Detect locally installed AI CLIs on standalone Desktop as soon as drawer opens
  useEffect(() => {
    if (!open || !s.isDesktop || s.isOsiMobile) return;
    let active = true;
    void detectLocalAiClis()
      .then((list) => {
        if (!active) return;
        setLocalClis(list);
        const firstAvail = list.find((c) => c.available);
        if (firstAvail) {
          if (!cliManuallySelectedRef.current) {
            setSelectedCli(firstAvail.id);
          }
          if (!llmModeTouchedRef.current) {
            setLlmMode('cli');
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, s.isDesktop]);

  // Subscribe to real-time Local CLI NDJSON streaming events when drawer is open on Desktop
  useEffect(() => {
    if (!open || !s.isDesktop || s.isOsiMobile) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenLocalCliStream((ev: LocalCliStreamEvent) => {
      if (disposed || !activeCliStreamIdRef.current || ev.requestId !== activeCliStreamIdRef.current) {
        return;
      }
      if (ev.kind === 'status' && ev.phase) {
        setLlmPhase(ev.phase);
      } else if (ev.kind === 'tool_start') {
        setLlmPhase(ev.tool ? `Running ${ev.tool}…` : (ev.phase ?? 'Running tool…'));
      } else if (ev.kind === 'delta' && ev.text) {
        setLlmPhase('Responding…');
        setLlmReplyPreview((prev) => (prev ?? '') + ev.text);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [open, s.isDesktop, s.isOsiMobile]);

  useEffect(() => {
    if (!llmBusy) {
      setLlmElapsedMs(0);
      return;
    }
    const started = performance.now();
    setLlmElapsedMs(0);
    const id = window.setInterval(() => {
      setLlmElapsedMs(Math.max(0, performance.now() - started));
    }, 100);
    return () => window.clearInterval(id);
  }, [llmBusy]);

  useEffect(() => {
    if (llmBusy && llmReplyPreRef.current) {
      llmReplyPreRef.current.scrollTop = llmReplyPreRef.current.scrollHeight;
    }
  }, [llmReplyPreview, llmBusy]);

  // Close drawer on Escape
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const wsWithSnapshot = useMemo<SigCurveWorkspace>(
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

  // Target table for Auto-Analyze (honors explicit selector, active section, and Split View)
  const targetTable = useMemo(() => {
    if (selectedTableId) {
      const found = s.workspace.tables.find((t) => t.id === selectedTableId);
      if (found) return found;
    }
    return contextTargets.table;
  }, [selectedTableId, contextTargets.table, s.workspace.tables]);

  // Reset cached auto-analyze result when switching table or workspace
  useEffect(() => {
    setAutoResult(null);
  }, [s.workspace.id, targetTable?.id]);

  // Live offline NL intent preview
  const nlIntent = useMemo<ParsedNaturalLanguageIntent | null>(() => {
    if (!open) return null;
    return parseNaturalLanguageIntent(nlQuery, wsWithSnapshot);
  }, [open, nlQuery, wsWithSnapshot]);

  // Live Reviewer #2 Study Integrity Audit (computed only while drawer is open)
  const integrityAudit = useMemo(() => {
    if (!open) return null;
    try {
      return auditStudyIntegrity(wsWithSnapshot);
    } catch {
      return null;
    }
  }, [open, wsWithSnapshot]);

  // Live Figure Critique on active / Split View / linked plot
  const targetPlot = contextTargets.plot;
  const figureCritique = useMemo(() => {
    if (!open || !targetPlot) return null;
    try {
      const linked = resolvePlotLinkedResults(targetPlot, s.workspace, s.snapshot);
      const scene = buildResolvedPlotScene(targetPlot, s.workspace, s.snapshot, s.resolvedTables, {
        mode: 'export',
      });
      if (!scene) return null;
      return proposeFigureCritique(targetPlot, scene, linked);
    } catch {
      return null;
    }
  }, [open, targetPlot, s.workspace, s.resolvedTables, s.snapshot]);

  // Combine external agentFeed prop with local WS sync logs
  const activityFeed = useMemo<ReadonlyArray<AgentFeedEntry>>(() => {
    if (agentFeed && agentFeed.length > 0) return agentFeed;
    return s.wsLogs.map((log) => ({
      id: log.id,
      tool: log.direction === 'in' ? 'mcp:canvas-update' : 'studio:sync',
      summary: log.summary,
      timestamp: log.timestamp,
    }));
  }, [agentFeed, s.wsLogs]);

  // Subscription context pack (computed lazily only when Use My AI tab is active)
  const subContextPack = useMemo(() => {
    if (!open || tab !== 'sub-ai') return null;
    try {
      const packPlotId = selectedTableId
        ? s.workspace.plots.find((p) => p.sourceId === targetTable?.id)?.id
        : contextTargets.linkedPlot?.id;
      const packTableId = selectedTableId
        ? targetTable?.id
        : (contextTargets.sourceId ?? targetTable?.id);
      return buildAiSubscriptionContextPack(wsWithSnapshot, {
        plotId: packPlotId,
        tableId: packTableId,
        targetAssistant: subTarget,
        userGoal: subGoal.trim() || undefined,
      });
    } catch {
      return null;
    }
  }, [open, tab, wsWithSnapshot, targetPlot?.id, targetTable?.id, subTarget, subGoal]);

  const parsedSubPatch = useMemo(() => {
    if (!patchText.trim()) return null;
    return safeParseAiPatchResponse(patchText);
  }, [patchText]);

  if (!open) return null;

  const handleCopySubContext = async () => {
    const pack =
      subContextPack ??
      buildAiSubscriptionContextPack(wsWithSnapshot, {
        plotId: targetPlot?.id,
        tableId: targetTable?.id,
        targetAssistant: subTarget,
        userGoal: subGoal.trim() || undefined,
      });
    await copyToClipboard(pack.prompt);
    flashCopied('sub-context');
    s.notify(`Copied AI Context Pack for ${subTarget} (${(pack.charCount / 1024).toFixed(1)} KB)`);
    setLastExecuted(`Copied context for ${subTarget}`);
  };

  const handleApplySubPatch = () => {
    if (!patchText.trim()) return;
    const outcome = s.applyAiPatchText(patchText);
    setPatchOutcome(outcome);
    if (outcome.ok) {
      setLastExecuted(outcome.summary);
    }
  };

  const handleRunLocalOrByok = async () => {
    setLlmStatus(null);
    setLlmReplyPreview(null);

    if (llmMode === 'cli') {
      if (!s.isDesktop) {
        setLlmStatus({
          tone: 'warn',
          text: 'Direct Local CLI chat (Claude Code / Codex / Gemini CLI) requires SigCurve Desktop.',
        });
        return;
      }
      if (s.strictOffline) {
        setLlmStatus({
          tone: 'warn',
          text: 'Strict Offline Mode blocks cloud-backed local CLIs. Use Local Ollama or disable Strict Offline Mode.',
        });
        return;
      }
      const pack =
        subContextPack ??
        buildAiSubscriptionContextPack(wsWithSnapshot, {
          plotId: targetPlot?.id,
          tableId: targetTable?.id,
          targetAssistant: selectedCli,
          userGoal: subGoal.trim() || undefined,
        });
      const cliOpts = buildLocalCliOptions(selectedCli, cliModel, cliEffort);
      const cliSpecParts = [cliOpts.model, cliOpts.effort].filter(Boolean);
      const cliRunLabel =
        cliSpecParts.length > 0 ? `${selectedCli} CLI (${cliSpecParts.join(', ')})` : `${selectedCli} CLI`;
      const reqId = llmRequestIdRef.current + 1;
      llmRequestIdRef.current = reqId;
      const streamReqId = `sc-cli-${Date.now().toString(36)}-${reqId}`;
      activeCliStreamIdRef.current = streamReqId;
      setLlmPhase('Thinking…');
      setLlmBusy(true);
      try {
        const res = await runLocalCliPrompt(selectedCli, pack.prompt, {
          ...cliOpts,
          requestId: streamReqId,
        });
        if (llmRequestIdRef.current !== reqId) return;
        if (!res.ok) {
          setLlmStatus({
            tone: 'warn',
            text: (res.stderr || res.stdout || `${cliRunLabel} exited with code ${res.exitCode ?? 'unknown'}`).slice(0, 220),
          });
          return;
        }
        const replyText = res.stdout.trim();
        setLlmReplyPreview(replyText);
        const check = safeParseAiPatchResponse(replyText);
        if (check.ok) {
          setPatchText(replyText);
          setPatchOutcome(null);
          setLlmStatus({
            tone: 'success',
            text: `${cliRunLabel} returned a valid patch (${check.patch.actions.length} op) — review & click Apply above.`,
          });
        } else {
          setLlmStatus({
            tone: 'warn',
            text: `${cliRunLabel} replied without a sigcurve-patch-v1 block (${check.error}). Inspect the reply below.`,
          });
        }
      } catch (err) {
        if (llmRequestIdRef.current !== reqId) return;
        setLlmStatus({
          tone: 'warn',
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (llmRequestIdRef.current === reqId) {
          activeCliStreamIdRef.current = null;
          setLlmBusy(false);
        }
      }
      return;
    }

    if (llmMode === 'byok' && s.strictOffline) {
      setLlmStatus({
        tone: 'warn',
        text: 'Strict Offline Mode blocks Cloud BYOK. Use Local Ollama (127.0.0.1:11434) or Copy Context Pack above.',
      });
      return;
    }

    if (llmMode === 'byok' && !s.isDesktop) {
      setLlmStatus({
        tone: 'warn',
        text: 'Run SigCurve Desktop for the memory-only Cloud BYOK proxy, or copy the Context Pack above.',
      });
      return;
    }

    if (llmMode === 'byok' && !byokApiKey.trim()) {
      setLlmStatus({
        tone: 'warn',
        text: 'Enter a memory-only API key (never written to disk) or switch to Local Ollama.',
      });
      return;
    }

    const activeModel =
      llmMode === 'ollama'
        ? ollamaModel.trim() || 'llama3.2'
        : byokModel.trim() || BYOK_DEFAULT_MODELS[byokProvider];

    const pack =
      subContextPack ??
      buildAiSubscriptionContextPack(wsWithSnapshot, {
        plotId: targetPlot?.id,
        tableId: targetTable?.id,
        targetAssistant: llmMode === 'ollama' ? 'Local Ollama' : byokProvider,
        userGoal: subGoal.trim() || undefined,
      });

    const reqId = llmRequestIdRef.current + 1;
    llmRequestIdRef.current = reqId;
    if (llmAbortRef.current) {
      llmAbortRef.current.abort();
    }
    const controller = new AbortController();
    llmAbortRef.current = controller;

    setLlmPhase(llmMode === 'ollama' ? 'Thinking (Local Ollama)…' : `Thinking (${byokProvider})…`);
    setLlmBusy(true);
    try {
      let res: NotionProxyResponse;

      if (llmMode === 'ollama' && !s.isDesktop) {
        const fetchRes = await fetch('http://127.0.0.1:11434/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: activeModel,
            stream: false,
            messages: [{ role: 'user', content: pack.prompt }],
          }),
          signal: controller.signal,
        });
        const text = await fetchRes.text();
        res = {
          ok: fetchRes.ok,
          status: fetchRes.status,
          text,
          headers: Object.fromEntries(fetchRes.headers.entries()),
        };
      } else {
        let req: {
          provider: 'ollama' | ByokProvider;
          url: string;
          method: string;
          headers: Record<string, string>;
          body: string;
        };

        if (llmMode === 'ollama') {
          req = {
            provider: 'ollama',
            url: 'http://127.0.0.1:11434/api/chat',
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: activeModel,
              stream: false,
              messages: [{ role: 'user', content: pack.prompt }],
            }),
          };
        } else {
          req = buildByokRequest(byokProvider, activeModel, byokEffort, byokApiKey, pack.prompt);
        }

        res = await invokeDesktop<NotionProxyResponse>('llm_api_request', { req });
      }

      if (llmRequestIdRef.current !== reqId) return;

      if (!res.ok) {
        let detail = res.text;
        try {
          const errJson = JSON.parse(res.text) as { error?: string | { message?: string } };
          if (typeof errJson.error === 'string') detail = errJson.error;
          else if (errJson.error?.message) detail = errJson.error.message;
        } catch {
          // keep raw text
        }
        setLlmStatus({
          tone: 'warn',
          text: formatLlmConnectionError(detail, res.status, llmMode, activeModel, s.isDesktop),
        });
        return;
      }

      const replyText = extractLlmReplyText(llmMode, byokProvider, res.text);

      setLlmReplyPreview(replyText);
      const check = safeParseAiPatchResponse(replyText);
      if (check.ok) {
        setPatchText(replyText);
        setPatchOutcome(null);
        setLlmStatus({
          tone: 'success',
          text: `Received valid patch (${check.patch.actions.length} op) — review & click Apply above.`,
        });
      } else {
        setLlmStatus({
          tone: 'warn',
          text: `Reply did not contain a valid sigcurve-patch-v1 block (${check.error}). Inspect the full reply below.`,
        });
      }
    } catch (err) {
      if (llmRequestIdRef.current !== reqId) return;
      if (err instanceof DOMException && err.name === 'AbortError') {
        setLlmStatus({ tone: 'warn', text: 'Request cancelled.' });
        return;
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      setLlmStatus({
        tone: 'warn',
        text: formatLlmConnectionError(rawMsg, undefined, llmMode, activeModel, s.isDesktop),
      });
    } finally {
      if (llmRequestIdRef.current === reqId) {
        llmAbortRef.current = null;
        setLlmBusy(false);
      }
    }
  };

  const runAutoAnalyze = (tableIdOverride?: string, autoApply = false) => {
    const tid = tableIdOverride ?? targetTable?.id;
    if (!tid) {
      s.notify('No data table available to analyze');
      return;
    }
    try {
      const res = autoAnalyzeTable(wsWithSnapshot, tid);
      setAutoResult(res);
      setTab('auto-analyze');
      if (autoApply) {
        s.commitWorkspace(
          (prev) => res.applyToWorkspace(prev),
          {
            action: 'auto_analyze',
            targetId: res.optimalPlotSpec.id,
            summary: `Auto-Analyze: ${res.analysisName}`,
          },
          [tid],
        );
        s.setSelection('graphs', res.optimalPlotSpec.id);
        s.notify(`Applied ${res.analysisName} & publication plot`);
        setLastExecuted(`Applied ${res.analysisName}`);
      } else {
        s.notify(`Auto-Analyze ready: ${res.analysisName}`);
      }
    } catch (err) {
      s.notify(`Auto-Analyze failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const applyAutoAnalyzeResult = () => {
    if (!autoResult) return;
    s.commitWorkspace(
      (prev) => autoResult.applyToWorkspace(prev),
      {
        action: 'auto_analyze',
        targetId: autoResult.optimalPlotSpec.id,
        summary: `Applied Auto-Analyze (${autoResult.analysisName}) + publication plot`,
      },
      [autoResult.tableId],
    );
    s.setSelection('graphs', autoResult.optimalPlotSpec.id);
    s.notify(`Applied ${autoResult.analysisName} & publication plot`);
    setLastExecuted(`Applied ${autoResult.analysisName}`);
  };

  const handleApplyIntegrityIssue = (issue: IntegrityIssue) => {
    if (!issue.applyFix) return;
    const fixFn = issue.applyFix;
    s.commitWorkspace(
      (prev) => fixFn(prev),
      {
        action: 'reviewer_fix',
        targetId: issue.targetId,
        summary: `Reviewer #2 Fix: ${issue.fixLabel ?? issue.title}`,
      },
    );
    s.notify(`Fixed: ${issue.fixLabel ?? issue.title}`);
    setLastExecuted(issue.fixLabel ?? issue.title);
  };

  const handleApplyCritiqueIssue = (issue: FigureCritiqueIssue) => {
    if (!targetPlot) return;
    s.updatePlot(
      targetPlot.id,
      (p) => applyPlotPatch(p, issue.plotPatch),
      `Figure Critique: ${issue.patchLabel}`,
    );
    s.setSelection('graphs', targetPlot.id);
    s.notify(`Applied plot fix: ${issue.patchLabel}`);
    setLastExecuted(issue.patchLabel);
  };

  const safeFigureFixes = figureCritique?.issues.filter((issue) => issue.safeAutoFix !== false) ?? [];
  const handleFixAllSafe = () => {
    const safeStudyCount =
      integrityAudit?.issues.filter((i) => i.safeAutoFix && i.applyFix).length ?? 0;
    const critiqueCount = safeFigureFixes.length;
    if (safeStudyCount === 0 && critiqueCount === 0) {
      s.notify('All safe checks already pass');
      return;
    }

    let nextWorkspace = s.workspace;
    let totalFixes = 0;
    const summaryParts: string[] = [];

    if (safeStudyCount > 0) {
      const outcome = applyAllSafeIntegrityFixes({
        ...nextWorkspace,
        computedSnapshot: s.snapshot,
      });
      nextWorkspace = outcome.workspace;
      totalFixes += outcome.appliedFixIds.length;
      if (outcome.appliedFixIds.length > 0) {
        summaryParts.push(
          `Integrity ${outcome.beforeScore} → ${outcome.afterScore} (${outcome.appliedFixIds.join(', ')})`,
        );
      }
    }

    if (figureCritique && critiqueCount > 0 && targetPlot) {
      nextWorkspace = {
        ...nextWorkspace,
        plots: nextWorkspace.plots.map((p) =>
          p.id === targetPlot.id ? figureCritique.applyCritiqueFixes(p) : p,
        ),
      };
      totalFixes += critiqueCount;
      const labels = safeFigureFixes
        .map((issue) => issue.patchLabel)
        .filter(Boolean)
        .slice(0, 3);
      summaryParts.push(
        labels.length > 0
          ? `Plot: ${labels.join(', ')}`
          : `${critiqueCount} plot fix${critiqueCount === 1 ? '' : 'es'}`,
      );
    }

    const message =
      totalFixes > 0 && summaryParts.length > 0
        ? `Fixed ${totalFixes} issue${totalFixes === 1 ? '' : 's'} · ${summaryParts.join(' · ')}`
        : 'Applied safe Reviewer #2 fixes';

    s.commitWorkspace(
      () => nextWorkspace,
      {
        action: 'reviewer_fix_all_safe',
        summary: message,
      },
    );
    s.notify(message);
    setLastExecuted(message);
  };

  const executeIntent = (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed) return;
    const parsed = parseNaturalLanguageIntent(trimmed, wsWithSnapshot);
    const { actionKind, params } = parsed;

    if (!parsed.matched || actionKind === 'unknown') {
      s.notify('No local command matched — try one of the suggestion chips');
      return;
    }

    const activeOrFirstPlot = targetPlot;
    const resolvedTableId = params.tableId ?? targetTable?.id ?? s.workspace.tables[0]?.id;

    switch (actionKind) {
      case 'auto_analyze': {
        runAutoAnalyze(resolvedTableId, true);
        break;
      }
      case 'audit_peer_review': {
        setTab('reviewer');
        if (params.applySafeFixes) {
          handleFixAllSafe();
        } else {
          s.notify(
            `Reviewer #2 Audit: ${integrityAudit?.score ?? '—'}/100 (Grade ${integrityAudit?.grade ?? '—'})`,
          );
          setLastExecuted(parsed.title);
        }
        break;
      }
      case 'critique_figure': {
        setTab('reviewer');
        if (params.applyFixes && figureCritique && activeOrFirstPlot && safeFigureFixes.length > 0) {
          s.updatePlot(
            activeOrFirstPlot.id,
            (p) => figureCritique.applyCritiqueFixes(p),
            'Applied safe figure critique fixes',
          );
          s.notify(`Applied ${safeFigureFixes.length} figure critique fix(es)`);
        } else {
          s.notify(
            `Figure Critique: ${figureCritique?.score ?? '—'}/100 (${figureCritique?.issues.length ?? 0} issue(s))`,
          );
        }
        setLastExecuted(parsed.title);
        break;
      }
      case 'fit_nonlinear':
      case 'run_statistical_test': {
        if (resolvedTableId && params.analysisSpec) {
          s.addAnalysis(resolvedTableId, parsed.title, params.analysisSpec);
          setLastExecuted(parsed.title);
        } else {
          s.setActiveModal('analyze');
          s.notify('Opened Run Analysis dialog');
        }
        break;
      }
      case 'set_plot_style': {
        const nestedPlot =
          params.representation === 'superplot'
            ? s.workspace.plots.find((p) => {
                const tbl =
                  s.resolvedTables[p.sourceId] ?? s.workspace.tables.find((t) => t.id === p.sourceId);
                return tbl?.kind === 'nested';
              })
            : undefined;
        const pid = nestedPlot?.id ?? params.plotId ?? activeOrFirstPlot?.id;
        if (pid) {
          const targetPlotObj = s.workspace.plots.find((p) => p.id === pid);
          const targetTbl = targetPlotObj
            ? s.resolvedTables[targetPlotObj.sourceId] ??
              s.workspace.tables.find((t) => t.id === targetPlotObj.sourceId)
            : undefined;
          const allowPlotKind =
            params.plotKind &&
            (params.plotKind !== 'superplot' || targetTbl?.kind === 'nested');
          s.updatePlot(
            pid,
            (p) => ({
              ...p,
              representation: params.representation ?? p.representation,
              kind: allowPlotKind ? params.plotKind! : p.kind,
            }),
            parsed.summary,
          );
          s.setSelection('graphs', pid);
          s.notify(`Updated plot style: ${parsed.title}`);
          setLastExecuted(parsed.title);
        }
        break;
      }
      case 'set_journal_preset': {
        if (s.section === 'layouts' && s.activeLayout && params.journalPreset) {
          s.updateLayout(
            s.activeLayout.id,
            (l) => ({
              ...l,
              journalPreset: params.journalPreset ?? l.journalPreset,
              widthMm: params.widthMm ?? l.widthMm,
              heightMm: params.heightMm ?? l.heightMm,
            }),
            parsed.summary,
          );
          s.notify(`Applied ${params.journalPreset} layout preset`);
          setLastExecuted(parsed.title);
        } else if (activeOrFirstPlot && params.journalPreset) {
          s.updatePlot(
            activeOrFirstPlot.id,
            (p) => ({
              ...p,
              journalPreset: params.journalPreset ?? p.journalPreset,
              widthMm: params.widthMm ?? p.widthMm,
              heightMm: params.heightMm ?? p.heightMm,
            }),
            parsed.summary,
          );
          s.setSelection('graphs', activeOrFirstPlot.id);
          s.notify(`Applied ${params.journalPreset} figure size`);
          setLastExecuted(parsed.title);
        }
        break;
      }
      case 'set_palette': {
        const pid = params.plotId ?? activeOrFirstPlot?.id;
        if (pid && params.palette) {
          s.updatePlot(pid, (p) => ({ ...p, palette: params.palette! }), parsed.summary);
          s.setSelection('graphs', pid);
          s.notify(`Switched palette to ${params.palette.replaceAll('_', ' ')}`);
          setLastExecuted(parsed.title);
        }
        break;
      }
      case 'set_error_bar': {
        const pid = params.plotId ?? activeOrFirstPlot?.id;
        if (pid && params.errorBar) {
          s.updatePlot(pid, (p) => ({ ...p, errorBar: params.errorBar! }), parsed.summary);
          s.setSelection('graphs', pid);
          s.notify(`Switched error bars to ${params.errorBar.toUpperCase()}`);
          setLastExecuted(parsed.title);
        }
        break;
      }
      case 'toggle_brackets': {
        const pid = params.plotId ?? activeOrFirstPlot?.id;
        if (pid) {
          s.updatePlot(
            pid,
            (p) => ({
              ...p,
              autoBrackets:
                params.enabled === 'toggle' || params.enabled === undefined
                  ? p.autoBrackets === false
                  : params.enabled,
            }),
            parsed.summary,
          );
          s.notify('Updated significance brackets');
          setLastExecuted(parsed.title);
        }
        break;
      }
      case 'toggle_theme': {
        const nextTheme =
          params.theme === 'dark'
            ? 'dark'
            : params.theme === 'light'
              ? 'light'
              : s.theme === 'light'
                ? 'dark'
                : 'light';
        s.setTheme(nextTheme);
        s.notify(nextTheme === 'dark' ? 'Switched to Dark Graphite Mode' : 'Switched to Light Paper Mode');
        setLastExecuted(parsed.title);
        break;
      }
      case 'toggle_split_view': {
        if (onToggleSplitView) {
          onToggleSplitView();
        } else if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('sigcurve:toggle-split-view'));
        }
        s.notify('Toggled Live Split View');
        setLastExecuted(parsed.title);
        break;
      }
      case 'export_eln': {
        const elnTab = mapElnFormatToTab(params.elnFormat);
        const notionSub =
          params.elnMode === 'embed'
            ? 'embed'
            : params.elnMode === 'database_row'
              ? 'publish'
              : 'markdown';
        setPendingElnTarget(elnTab, elnTab === 'notion' ? notionSub : undefined);
        s.setActiveModal('notion');
        s.notify(`Opened ${elnTab.toUpperCase()} export hub`);
        setLastExecuted(parsed.title);
        break;
      }
      case 'import_notion': {
        setPendingElnTarget('notion', 'import');
        s.setActiveModal('notion');
        s.notify('Opened Import from Notion');
        setLastExecuted(parsed.title);
        break;
      }
      case 'eject_code': {
        s.setActiveModal('code-eject');
        s.notify(`Opened Eject to ${params.language === 'python' ? 'Python' : 'R'} Code`);
        setLastExecuted(parsed.title);
        break;
      }
      case 'verify_math': {
        s.setActiveModal('verify-math');
        s.notify('Opened Verify Math self-test');
        setLastExecuted(parsed.title);
        break;
      }
      case 'open_view': {
        if (params.view === 'data' && contextTargets.table) {
          s.setSelection('tables', contextTargets.table.id);
        } else if (params.view === 'analysis' && contextTargets.analysis) {
          s.setSelection('analyses', contextTargets.analysis.id);
        } else if (params.view === 'plot' && contextTargets.plot) {
          s.setSelection('graphs', contextTargets.plot.id);
        } else if (params.view === 'composer' && contextTargets.layout) {
          s.setSelection('layouts', contextTargets.layout.id);
        }
        s.notify(`Switched to ${params.view ?? 'workspace'} view`);
        setLastExecuted(parsed.title);
        break;
      }
    }

    setNlQuery('');
  };

  const handleNlSubmit = (e: FormEvent) => {
    e.preventDefault();
    executeIntent(nlQuery);
  };

  const totalReviewerIssues =
    (integrityAudit?.issues.length ?? 0) + (figureCritique?.issues.length ?? 0);
  const safeFixableCount =
    (integrityAudit?.issues.filter((i) => i.safeAutoFix && i.applyFix).length ?? 0) +
    safeFigureFixes.length;

  return (
    <>
      <div
        className="sc-assistant-backdrop"
        aria-hidden
        onClick={onClose}
        style={{
          position: 'fixed',
          inset: 'var(--toolbar) 0 var(--status) 0',
          zIndex: 54,
          background: 'rgba(17, 17, 20, 0.16)',
          opacity: entered ? 1 : 0,
          transition: 'opacity 180ms var(--ease-out)',
        }}
      />

      <aside
        className="sc-assistant-drawer"
        role="dialog"
        aria-modal="false"
        aria-label="AI Science Assistant and Reviewer #2"
        data-testid="assistant-drawer"
        style={{
          position: 'fixed',
          top: 'var(--toolbar)',
          right: 0,
          bottom: 'var(--status)',
          width: 'min(440px, 94vw)',
          zIndex: 55,
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--elev)',
          color: 'var(--text)',
          borderLeft: '1px solid var(--edge)',
          boxShadow: 'var(--shadow-lg)',
          transform: entered ? 'translate3d(0, 0, 0)' : 'translate3d(28px, 0, 0)',
          opacity: entered ? 1 : 0,
          transition: 'transform 220ms var(--ease-spring), opacity 180ms var(--ease-out)',
          willChange: 'transform, opacity',
          overflow: 'hidden',
        }}
      >
        {/* Drawer Header */}
        <div
          className="sc-spread"
          style={{
            padding: '10px 14px',
            borderBottom: '1px solid var(--line)',
            background: 'var(--panel)',
            flexShrink: 0,
          }}
        >
          <div className="sc-row" style={{ gap: 8, minWidth: 0 }}>
            <span
              style={{
                width: 26,
                height: 26,
                borderRadius: 7,
                background: 'var(--active)',
                color: 'var(--accent)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Icon name="sparkle" size={14} />
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <div className="sc-row" style={{ gap: 6 }}>
                <strong style={{ fontSize: 13.5, color: 'var(--ink)', lineHeight: '17px' }}>
                  Science Assistant
                </strong>
                {llmBusy && (
                  <span className="sc-ai-working-pill" data-testid="assistant-working-pill">
                    <span className="sc-ai-working-dot" aria-hidden="true" />
                    Working · {(llmElapsedMs / 1000).toFixed(1)}s
                  </span>
                )}
              </div>
              <span style={{ fontSize: 11, color: 'var(--mute)', lineHeight: '14px' }}>
                Local checks · optional AI connections
              </span>
            </div>
          </div>

          <button
            type="button"
            className="sc-btn sc-btn-ghost sc-btn-icon"
            aria-label="Close AI Assistant"
            title="Close (Esc)"
            data-testid="assistant-close-btn"
            onClick={onClose}
          >
            <Icon name="close" size={15} />
          </button>
        </div>

        {/* Offline Natural-Language Command Bar */}
        <div
          style={{
            padding: '10px 14px',
            borderBottom: '1px solid var(--line)',
            background: 'var(--panel)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <form onSubmit={handleNlSubmit} className="sc-row" style={{ gap: 6 }}>
            <input
              ref={inputRef}
              type="text"
              className="sc-input"
              data-testid="assistant-nl-input"
              aria-label="Offline natural-language command"
              placeholder="Offline quick command (e.g. “fit 4PL” or “Nature 1-col”)"
              value={nlQuery}
              onChange={(e) => setNlQuery(e.target.value)}
              style={{ flex: 1, minWidth: 0 }}
            />
            <button
              type="submit"
              className="sc-btn sc-btn-primary sc-btn-sm"
              data-testid="assistant-nl-run"
              title="Execute offline natural-language statistical or plot command"
              disabled={!nlQuery.trim()}
              style={{ minHeight: 28, padding: '0 10px' }}
            >
              Run
            </button>
          </form>

          {/* Live Parsed Intent Match Preview */}
          {nlQuery.trim() && nlIntent && (
            <div
              className="sc-spread"
              data-testid="assistant-nl-match"
              style={{
                padding: '6px 9px',
                borderRadius: 6,
                background: nlIntent.matched ? 'var(--active)' : 'var(--subtle-bg)',
                border: `1px solid ${nlIntent.matched ? 'color-mix(in srgb, var(--accent) 35%, transparent)' : 'var(--line)'}`,
                gap: 8,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ink)' }}>
                  {nlIntent.matched ? nlIntent.title : 'Not an offline quick command'}
                </div>
                <div style={{ fontSize: 11, lineHeight: '15px', color: 'var(--mute)', overflowWrap: 'anywhere' }}>
                  {nlIntent.matched
                    ? nlIntent.summary
                    : 'This top bar runs built-in offline shortcuts. Send open-ended questions to your own AI instead.'}
                </div>
              </div>
              <div className="sc-row" style={{ gap: 5, flexShrink: 0 }}>
                {nlIntent.matched && (
                  <button
                    type="button"
                    className="sc-btn sc-btn-primary sc-btn-sm"
                    onClick={() => executeIntent(nlQuery)}
                  >
                    Execute ↵
                  </button>
                )}
                <button
                  type="button"
                  className={`sc-btn ${nlIntent.matched ? 'sc-btn-ghost' : 'sc-btn-primary'} sc-btn-sm`}
                  data-testid="assistant-nl-ask-ai"
                  title="Send this question to Use My AI (Claude, ChatGPT, Gemini, or local CLI)"
                  onClick={() => {
                    const ask = nlQuery.trim();
                    setSubGoal(ask);
                    setTab('sub-ai');
                    setNlQuery('');
                    if (s.isDesktop && localClis.some((c) => c.available)) {
                      setLocalLlmOpen(true);
                      setLlmMode('cli');
                    }
                  }}
                >
                  {nlIntent.matched ? 'Ask AI →' : 'Ask My AI →'}
                </button>
              </div>
            </div>
          )}

          {/* Instant Suggestion Chips */}
          {nlIntent && nlIntent.suggestions.length > 0 && (
            <div
              className="sc-row"
              data-testid="assistant-nl-suggestions"
              style={{ flexWrap: 'wrap', gap: 5 }}
            >
              {nlIntent.suggestions.slice(0, 4).map((sug) => (
                <button
                  key={sug.prompt}
                  type="button"
                  className="sc-chip"
                  style={{ minHeight: 22, fontSize: 11, padding: '1px 8px' }}
                  onClick={() => executeIntent(sug.prompt)}
                >
                  {sug.label}
                </button>
              ))}
            </div>
          )}

          {lastExecuted && (
            <div className="sc-spread" style={{ fontSize: 11, color: 'var(--success)' }}>
              <span className="sc-row" style={{ gap: 5, minWidth: 0 }}>
                <Icon name="check" size={12} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {lastExecuted}
                </span>
              </span>
              {s.canUndo && (
                <button
                  type="button"
                  className="sc-btn sc-btn-ghost sc-btn-sm"
                  style={{ minHeight: 20, padding: '0 6px', fontSize: 11 }}
                  onClick={s.undo}
                >
                  Undo
                </button>
              )}
            </div>
          )}
        </div>

        {/* 4-Tab Segmented Header */}
        <div
          style={{
            padding: '10px 14px 8px',
            borderBottom: '1px solid var(--line)',
            flexShrink: 0,
          }}
        >
          <div className="sc-subtabs full" role="tablist" aria-label="Assistant sections">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'auto-analyze'}
              data-testid="assistant-tab-auto-analyze"
              title="Run deterministic statistical test and plot selection"
              className={`sc-subtab ${tab === 'auto-analyze' ? 'active' : ''}`}
              style={{ flex: '1 1 auto', padding: '0 6px', fontSize: 11.5, gap: 4 }}
              onClick={() => setTab('auto-analyze')}
            >
              Auto-Analyze
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'reviewer'}
              data-testid="assistant-tab-reviewer"
              title="Inspect Reviewer #2 statistical integrity and figure critique checks"
              className={`sc-subtab ${tab === 'reviewer' ? 'active' : ''}`}
              style={{ flex: '1 1 auto', padding: '0 6px', fontSize: 11.5, gap: 4 }}
              onClick={() => setTab('reviewer')}
            >
              <span>Reviewer #2</span>
              {integrityAudit && (
                <span
                  className={`sc-badge ${
                    integrityAudit.criticalCount > 0
                      ? 'sc-badge-error'
                      : integrityAudit.warningCount > 0
                        ? 'sc-badge-warn'
                        : 'sc-badge-success'
                  }`}
                  style={{ padding: '0 4px', fontSize: 10 }}
                >
                  {integrityAudit.grade}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'sub-ai'}
              data-testid="assistant-tab-sub-ai"
              title="Use Claude, ChatGPT, Gemini web, or local Ollama with zero API keys"
              className={`sc-subtab ${tab === 'sub-ai' ? 'active' : ''}`}
              style={{ flex: '1 1 auto', padding: '0 6px', fontSize: 11.5, gap: 4 }}
              onClick={() => setTab('sub-ai')}
            >
              Use My AI
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'activity'}
              data-testid="assistant-tab-activity"
              title="View live :47841 MCP agent tool activity and undo history"
              className={`sc-subtab ${tab === 'activity' ? 'active' : ''}`}
              style={{ flex: '1 1 auto', padding: '0 6px', fontSize: 11.5, gap: 4 }}
              onClick={() => setTab('activity')}
            >
              <span>Activity</span>
              {activityFeed.length > 0 && (
                <span className="sc-badge" style={{ padding: '0 4px', fontSize: 10 }}>
                  {activityFeed.length}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Scrollable Tab Content */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {/* =================================================================
              TAB 1: AUTO-ANALYZE
             ================================================================= */}
          {tab === 'auto-analyze' && (
            <div
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
              data-testid="assistant-panel-auto-analyze"
            >
              <div
                className="sc-card"
                style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}
              >
                <div className="sc-spread" style={{ gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink)' }}>
                      Deterministic Statistical Selection
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--mute)' }}>
                      Checks structure, normality, variance, missingness &amp; ROUT outliers.
                    </div>
                  </div>
                  {targetTable && (
                    <span className="sc-badge sc-badge-fit sc-mono">{targetTable.kind}</span>
                  )}
                </div>

                {s.workspace.tables.length > 1 && (
                  <select
                    className="sc-select"
                    aria-label="Target table for Auto-Analyze"
                    value={targetTable?.id ?? ''}
                    onChange={(e) => setSelectedTableId(e.target.value)}
                  >
                    {s.workspace.tables.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.kind})
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  className="sc-btn sc-btn-primary"
                  data-testid="assistant-auto-analyze-btn"
                  title="Check normality, variance, and outliers to pick the optimal statistical test"
                  disabled={!targetTable}
                  onClick={() => runAutoAnalyze(targetTable?.id, false)}
                  style={{ width: '100%' }}
                >
                  <Icon name="sparkle" size={13} />
                  <span>Auto-Analyze Active Table</span>
                </button>
              </div>

              {autoResult && (
                <div
                  data-testid="assistant-auto-analyze-result"
                  style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  {/* Recommended Analysis & Headline Card */}
                  <div
                    className="sc-card"
                    style={{
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      borderColor: 'color-mix(in srgb, var(--fit) 45%, transparent)',
                    }}
                  >
                    <div className="sc-spread" style={{ gap: 8 }}>
                      <strong style={{ fontSize: 13, color: 'var(--ink)' }}>
                        {autoResult.analysisName}
                      </strong>
                      <span className="sc-badge sc-badge-fit">Optimal</span>
                    </div>

                    <div
                      className="sc-mono"
                      style={{
                        fontSize: 11.5,
                        color: 'var(--fit)',
                        padding: '6px 9px',
                        borderRadius: 6,
                        background: 'var(--fit-bg)',
                      }}
                    >
                      {autoResult.headlineSummary}
                    </div>

                    {/* Assumptions Checked Pills */}
                    <div className="sc-row" style={{ flexWrap: 'wrap', gap: 5 }}>
                      <span className="sc-badge sc-mono">
                        N = {autoResult.inspection.totalObservations} ({autoResult.inspection.groupCount} grp)
                      </span>
                      {autoResult.inspection.normalityPassed !== null && (
                        <span
                          className={`sc-badge ${
                            autoResult.inspection.normalityPassed ? 'sc-badge-success' : 'sc-badge-warn'
                          }`}
                        >
                          Normality: {autoResult.inspection.normalityPassed ? 'Pass' : 'Non-normal'}
                        </span>
                      )}
                      {autoResult.inspection.homoscedasticityPassed !== null && (
                        <span
                          className={`sc-badge ${
                            autoResult.inspection.homoscedasticityPassed
                              ? 'sc-badge-success'
                              : 'sc-badge-warn'
                          }`}
                        >
                          Variance:{' '}
                          {autoResult.inspection.homoscedasticityPassed ? 'Equal' : 'Unequal'}
                          {autoResult.inspection.brownForsytheP !== null
                            ? ` (p=${fmtP(autoResult.inspection.brownForsytheP)})`
                            : ''}
                        </span>
                      )}
                      {autoResult.inspection.routOutlierCount > 0 && (
                        <span className="sc-badge sc-badge-warn">
                          {autoResult.inspection.routOutlierCount} ROUT outlier(s)
                        </span>
                      )}
                    </div>

                    {/* Concise Rationale */}
                    {autoResult.rationale.length > 0 && (
                      <ul
                        style={{
                          margin: 0,
                          paddingLeft: 16,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          fontSize: 11.5,
                          lineHeight: '16px',
                          color: 'var(--text)',
                        }}
                      >
                        {autoResult.rationale.slice(0, 4).map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    )}

                    <button
                      type="button"
                      className="sc-btn sc-btn-primary"
                      data-testid="assistant-apply-auto-analyze-btn"
                      title="Apply the recommended analysis and publication plot with full Undo"
                      onClick={applyAutoAnalyzeResult}
                      style={{ width: '100%', marginTop: 2 }}
                    >
                      <Icon name="check" size={13} />
                      <span>Apply Analysis &amp; Publication Plot</span>
                    </button>
                  </div>

                  {/* Rejected Alternatives Card */}
                  {autoResult.rejectedAlternatives.length > 0 && (
                    <div className="sc-card" style={{ overflow: 'hidden' }}>
                      <div className="sc-card-head">
                        <span className="sc-card-title">Rejected Alternatives</span>
                        <span className="sc-badge">{autoResult.rejectedAlternatives.length}</span>
                      </div>
                      <div
                        className="sc-card-body"
                        style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                      >
                        {autoResult.rejectedAlternatives.slice(0, 4).map((alt, idx) => (
                          <div
                            key={idx}
                            style={{
                              padding: '6px 8px',
                              borderRadius: 6,
                              background: 'var(--panel)',
                              border: '1px solid var(--line)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 2,
                            }}
                          >
                            <div className="sc-spread" style={{ gap: 6 }}>
                              <strong style={{ fontSize: 11.5, color: 'var(--ink)' }}>
                                {alt.method}
                              </strong>
                              {alt.metric && (
                                <span className="sc-badge sc-mono" style={{ fontSize: 10 }}>
                                  {alt.metric}
                                </span>
                              )}
                            </div>
                            <span style={{ fontSize: 11, color: 'var(--mute)', lineHeight: '15px' }}>
                              {alt.reason}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* =================================================================
              TAB 2: REVIEWER #2 (Integrity Score + Figure Critique + 1-Click Fix)
             ================================================================= */}
          {tab === 'reviewer' && (
            <div
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
              data-testid="assistant-panel-reviewer"
            >
              {/* Integrity Score Summary Header Card */}
              {integrityAudit && (
                <div
                  className="sc-card"
                  style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  <div className="sc-row" style={{ gap: 12 }}>
                    <ScoreRing score={integrityAudit.score} grade={integrityAudit.grade} />
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div className="sc-spread">
                        <strong style={{ fontSize: 13, color: 'var(--ink)' }}>
                          Study Integrity Audit
                        </strong>
                        {figureCritique && (
                          <span className="sc-badge sc-badge-fit sc-mono">
                            Plot {Math.round(figureCritique.score)}/100
                          </span>
                        )}
                      </div>
                      <div className="sc-row" style={{ flexWrap: 'wrap', gap: 5 }}>
                        <span className="sc-badge sc-badge-success">
                          {integrityAudit.passedChecks.length} passed
                        </span>
                        {integrityAudit.criticalCount > 0 && (
                          <span className="sc-badge sc-badge-error">
                            {integrityAudit.criticalCount} critical
                          </span>
                        )}
                        {integrityAudit.warningCount > 0 && (
                          <span className="sc-badge sc-badge-warn">
                            {integrityAudit.warningCount} warning
                          </span>
                        )}
                        {figureCritique && figureCritique.issues.length > 0 && (
                          <span className="sc-badge sc-badge-accent">
                            {figureCritique.issues.length} figure
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {safeFixableCount > 0 && (
                    <button
                      type="button"
                      className="sc-btn sc-btn-primary"
                      data-testid="reviewer-fix-all-btn"
                      title="Apply all safe statistical and figure-readability fixes with Undo"
                      onClick={handleFixAllSafe}
                      style={{ width: '100%' }}
                    >
                      <Icon name="shield-check" size={13} />
                      <span>Fix All Safe Issues ({safeFixableCount})</span>
                    </button>
                  )}
                </div>
              )}

              {/* Study Integrity Issues */}
              <div
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                data-testid="reviewer-integrity-issues"
              >
                <div className="sc-spread">
                  <strong style={{ fontSize: 12, color: 'var(--ink)' }}>
                    Peer-Review Criteria (10 Checks)
                  </strong>
                  <button
                    type="button"
                    className="sc-btn sc-btn-ghost sc-btn-sm"
                    onClick={() => setShowCriteria((v) => !v)}
                  >
                    {showCriteria ? 'Hide Checklist' : 'Checklist ▾'}
                  </button>
                </div>

                {showCriteria && integrityAudit && (
                  <div
                    className="sc-card"
                    style={{
                      padding: 10,
                      display: 'grid',
                      gridTemplateColumns: '1fr',
                      gap: 5,
                    }}
                  >
                    {integrityAudit.criteria.map((c) => (
                      <div key={c.index} className="sc-spread" style={{ fontSize: 11.5, gap: 8 }}>
                        <span style={{ color: 'var(--text)' }}>
                          {c.index}. {c.label}
                        </span>
                        <span
                          className={`sc-badge ${
                            c.status === 'pass'
                              ? 'sc-badge-success'
                              : c.status === 'critical'
                                ? 'sc-badge-error'
                                : 'sc-badge-warn'
                          }`}
                        >
                          {c.status === 'pass' ? 'Pass' : `${c.issueCount}`}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {integrityAudit && integrityAudit.issues.length === 0 ? (
                  <div
                    className="sc-card"
                    style={{
                      padding: '10px 12px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      color: 'var(--success)',
                      fontSize: 12,
                      fontWeight: 500,
                    }}
                  >
                    <Icon name="shield-check" size={15} />
                    <span>No issues flagged by the automated checks.</span>
                  </div>
                ) : (
                  integrityAudit?.issues.map((issue) => (
                    <div
                      key={issue.id}
                      className="sc-card"
                      data-testid={`reviewer-issue-${issue.id}`}
                      style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}
                    >
                      <div className="sc-spread" style={{ alignItems: 'flex-start', gap: 8 }}>
                        <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <span className={`sc-badge ${SEVERITY_BADGE[issue.severity]}`}>
                            {issue.severity}
                          </span>
                          <strong style={{ fontSize: 12, color: 'var(--ink)', lineHeight: '16px' }}>
                            {issue.title}
                          </strong>
                        </div>
                        {issue.applyFix && (
                          <button
                            type="button"
                            className="sc-btn sc-btn-primary sc-btn-sm"
                            data-testid={`reviewer-fix-${issue.id}`}
                            onClick={() => handleApplyIntegrityIssue(issue)}
                          >
                            Fix
                          </button>
                        )}
                      </div>
                      <p style={{ margin: 0, fontSize: 11.5, lineHeight: '16px', color: 'var(--mute)' }}>
                        {issue.detail}
                      </p>
                      {issue.citation && (
                        <span style={{ fontSize: 10.5, color: 'var(--mute)', fontStyle: 'italic' }}>
                          {issue.citation}
                        </span>
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* Figure Critique Section */}
              {figureCritique && (
                <div
                  style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                  data-testid="reviewer-figure-critique"
                >
                  <div className="sc-spread">
                    <strong style={{ fontSize: 12, color: 'var(--ink)' }}>
                      Figure Critique ({targetPlot?.name ?? 'Active Plot'})
                    </strong>
                    <span className="sc-badge sc-badge-fit sc-mono">
                      {Math.round(figureCritique.score)} / 100
                    </span>
                  </div>

                  {figureCritique.issues.length === 0 ? (
                    <div
                      className="sc-card"
                      style={{
                        padding: '10px 12px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        color: 'var(--fit)',
                        fontSize: 12,
                        fontWeight: 500,
                      }}
                    >
                      <Icon name="check" size={14} />
                      <span>Zero layout overlaps or print-readiness issues detected.</span>
                    </div>
                  ) : (
                    figureCritique.issues.map((issue) => (
                      <div
                        key={issue.id}
                        className="sc-card"
                        data-testid={`critique-issue-${issue.id}`}
                        style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}
                      >
                        <div className="sc-spread" style={{ alignItems: 'flex-start', gap: 8 }}>
                          <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                            <span className={`sc-badge ${SEVERITY_BADGE[issue.severity]}`}>
                              {issue.severity}
                            </span>
                            <strong style={{ fontSize: 12, color: 'var(--ink)', lineHeight: '16px' }}>
                              {issue.title}
                            </strong>
                          </div>
                          <button
                            type="button"
                            className="sc-btn sc-btn-primary sc-btn-sm"
                            data-testid={`critique-fix-${issue.id}`}
                            onClick={() => handleApplyCritiqueIssue(issue)}
                          >
                            Fix
                          </button>
                        </div>
                        <p style={{ margin: 0, fontSize: 11.5, lineHeight: '16px', color: 'var(--mute)' }}>
                          {issue.detail}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              )}

              {totalReviewerIssues === 0 && (
                <div style={{ fontSize: 11, color: 'var(--mute)', textAlign: 'center' }}>
                  Passed all Reviewer #2 integrity &amp; figure checks.
                </div>
              )}
            </div>
          )}

          {/* =================================================================
              TAB 3: USE MY AI (Connection Clarity + Direct In-App Chat + Copy/Paste)
             ================================================================= */}
          {tab === 'sub-ai' && (
            <div
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
              data-testid="assistant-panel-sub-ai"
            >
              {/* Connection & Workflow Clarity Banner */}
              <div
                className="sc-card"
                data-testid="assistant-ai-connection-banner"
                style={{ padding: 11, display: 'flex', flexDirection: 'column', gap: 6 }}
              >
                <div className="sc-spread" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <span
                    className={`sc-badge ${s.activeAgentLabel ? 'sc-badge-success' : ''}`}
                    data-testid="assistant-connected-ai-badge"
                  >
                    <span
                      className={`sc-status-dot ${s.activeAgentLabel ? 'online' : ''}`}
                    />
                    {s.activeAgentLabel
                      ? `Connected: ${s.activeAgentLabel} (MCP)`
                      : 'No external AI connected yet'}
                  </span>
                  <div className="sc-row" style={{ gap: 4 }}>
                    <button
                      type="button"
                      className="sc-btn sc-btn-ghost sc-btn-sm"
                      data-testid="assistant-open-ai-guide"
                      style={{ height: 22, fontSize: 11, padding: '0 6px' }}
                      title="Open Chapter 5 of the SigCurve Guide Book: Connecting Your AI"
                      onClick={() => {
                        onClose();
                        setPendingGuideChapter('ai-setup');
                        s.setActiveModal('guide-book');
                      }}
                    >
                      Guide
                    </button>
                    <button
                      type="button"
                      className="sc-btn sc-btn-ghost sc-btn-sm"
                      style={{ height: 22, fontSize: 11, padding: '0 6px' }}
                      onClick={() => setTab('activity')}
                    >
                      MCP Status
                    </button>
                  </div>
                </div>
                <p style={{ margin: 0, fontSize: 11.5, lineHeight: '16px', color: 'var(--mute)' }}>
                  {s.activeAgentLabel ? (
                    <>
                      <strong style={{ color: 'var(--ink)' }}>Where to type:</strong> chat inside{' '}
                      <strong style={{ color: 'var(--ink)' }}>{s.activeAgentLabel}</strong>—changes
                      stream into SigCurve live (<code className="sc-mono">⌘Z</code> undoes). Or run
                      an AI directly inside SigCurve below.
                    </>
                  ) : (
                    <>
                      <strong style={{ color: 'var(--ink)' }}>Two ways to use AI:</strong> (1) Run
                      directly inside SigCurve via <strong style={{ color: 'var(--ink)' }}>Ollama / Local CLI / BYOK</strong>{' '}
                      below, or (2) chat in <strong style={{ color: 'var(--ink)' }}>Claude Desktop / Cursor</strong>{' '}
                      (MCP) or web chat—changes sync or paste right back here.
                    </>
                  )}
                </p>
              </div>

              {/* Card 1: 1-Click Copy Context for Claude / ChatGPT / Gemini */}
              <div
                className="sc-card"
                style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 9 }}
              >
                <div className="sc-spread" style={{ gap: 6 }}>
                  <strong style={{ fontSize: 12.5, color: 'var(--ink)' }}>
                    Your AI Subscription (Web Chat)
                  </strong>
                  <span className="sc-badge sc-badge-success sc-badge-pill">Zero Install</span>
                </div>

                <div
                  data-testid="assistant-sub-steps"
                  style={{
                    fontSize: 11,
                    lineHeight: '16px',
                    color: 'var(--mute)',
                    background: 'var(--panel)',
                    border: '1px solid var(--line)',
                    borderRadius: 6,
                    padding: '6px 8px',
                  }}
                >
                  <strong style={{ color: 'var(--ink)' }}>1.</strong> Copy study context{' '}
                  <strong style={{ color: 'var(--ink)' }}>2.</strong> Paste in{' '}
                  <code className="sc-mono">{SUB_AI_WEB_LINKS[subTarget].domain}</code>{' '}
                  <strong style={{ color: 'var(--ink)' }}>3.</strong> Paste the reply below &amp; click Apply
                </div>

                <div className="sc-row" style={{ flexWrap: 'wrap', gap: 5 }}>
                  {(['Claude.ai', 'ChatGPT', 'Gemini'] as const).map((target) => (
                    <button
                      key={target}
                      type="button"
                      className={`sc-chip ${subTarget === target ? 'active' : ''}`}
                      title={`Format context pack for ${target}`}
                      onClick={() => setSubTarget(target)}
                    >
                      {target}
                    </button>
                  ))}
                  {subContextPack && (
                    <span className="sc-badge sc-mono" style={{ marginLeft: 'auto', fontSize: 10.5 }}>
                      {(subContextPack.charCount / 1024).toFixed(1)} KB
                    </span>
                  )}
                </div>

                <input
                  type="text"
                  className="sc-input"
                  aria-label="Optional ask for your AI chat"
                  placeholder="Optional ask (e.g. check outliers, Nature 1-col Okabe-Ito)…"
                  value={subGoal}
                  onChange={(e) => setSubGoal(e.target.value)}
                />

                <div className="sc-row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="sc-btn sc-btn-primary"
                    data-testid="assistant-copy-context-btn"
                    title="Copy compact data, stats, Reviewer #2, and reply instructions for Claude, ChatGPT, or Gemini"
                    onClick={() => void handleCopySubContext()}
                    style={{ flex: 1 }}
                  >
                    <Icon name={copiedKey === 'sub-context' ? 'check' : 'copy'} size={13} />
                    <span>
                      {copiedKey === 'sub-context'
                        ? `Copied for ${subTarget} ✓`
                        : `Copy Context for ${subTarget}`}
                    </span>
                  </button>
                  {!s.isDesktop && (
                    <a
                      href={SUB_AI_WEB_LINKS[subTarget].url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="sc-btn"
                      data-testid="assistant-open-web-ai"
                      title={`Open ${SUB_AI_WEB_LINKS[subTarget].domain} in a new tab`}
                      style={{ textDecoration: 'none', flexShrink: 0 }}
                    >
                      <span>Open ↗</span>
                    </a>
                  )}
                </div>
              </div>

              {/* Card 2: Apply AI Reply Patch */}
              <div
                className="sc-card"
                style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}
              >
                <div className="sc-spread" style={{ gap: 6 }}>
                  <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 12.5, color: 'var(--ink)' }}>
                      Apply AI Reply
                    </strong>
                    {parsedSubPatch &&
                      (parsedSubPatch.ok ? (
                        <span className="sc-badge sc-badge-success">
                          {parsedSubPatch.patch.actions.length} op
                        </span>
                      ) : (
                        <span className="sc-badge sc-badge-warn">No update block found yet</span>
                      ))}
                  </div>
                  <button
                    type="button"
                    className="sc-chip"
                    data-testid="assistant-patch-sample-btn"
                    title="Insert a sample update block to test Paste-Back"
                    onClick={() => {
                      setPatchText(SAMPLE_DRAWER_PATCH);
                      setPatchOutcome(null);
                    }}
                  >
                    Sample
                  </button>
                </div>

                <textarea
                  className="sc-sub-patch"
                  data-testid="assistant-paste-patch-input"
                  aria-label="Paste AI reply JSON patch"
                  rows={4}
                  placeholder={'Paste the full reply from Claude, ChatGPT, or Gemini — SigCurve automatically finds the update block…'}
                  value={patchText}
                  onChange={(e) => {
                    setPatchText(e.target.value);
                    setPatchOutcome(null);
                  }}
                />

                {patchOutcome && (
                  <div
                    className={`sc-badge ${patchOutcome.ok ? 'sc-badge-success' : 'sc-badge-warn'}`}
                    data-testid="assistant-patch-status"
                    style={{ whiteSpace: 'normal' }}
                  >
                    {patchOutcome.summary}
                  </div>
                )}
                {!patchOutcome && parsedSubPatch && !parsedSubPatch.ok && (
                  <div style={{ fontSize: 11, color: 'var(--amber)' }}>{parsedSubPatch.error}</div>
                )}

                <div className="sc-spread" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="sc-btn sc-btn-ghost sc-btn-sm"
                    data-testid="assistant-sub-open-hub"
                    title="Open full AI Agent Hub for 1-Click MCP client setup"
                    onClick={() => {
                      onClose();
                      s.setActiveModal('agent-hub');
                    }}
                  >
                    <Icon name="cpu" size={12} />
                    <span>MCP Hub</span>
                  </button>

                  <button
                    type="button"
                    className="sc-btn sc-btn-primary sc-btn-sm"
                    data-testid="assistant-apply-patch-btn"
                    title="Validate and apply the pasted AI JSON patch with full Undo"
                    disabled={!patchText.trim()}
                    onClick={handleApplySubPatch}
                  >
                    <Icon name="check" size={12} />
                    <span>Apply AI Reply Patch</span>
                  </button>
                </div>
              </div>

              {/* Collapsible Local Ollama (127.0.0.1:11434) / BYOK Section */}
              <div className="sc-card" style={{ overflow: 'hidden' }}>
                <button
                  type="button"
                  data-testid="assistant-ollama-toggle"
                  aria-expanded={localLlmOpen}
                  title="Expand optional local Ollama (127.0.0.1:11434) or opt-in Cloud BYOK runner"
                  onClick={() => setLocalLlmOpen((v) => !v)}
                  style={{
                    width: '100%',
                    border: 0,
                    background: 'var(--panel)',
                    padding: '9px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    cursor: 'pointer',
                    textAlign: 'left',
                    color: 'var(--ink)',
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>
                      Chat Inside SigCurve (Local CLI / Ollama / API Key)
                    </span>
                    <div className="sc-row" style={{ gap: 5, flexWrap: 'wrap' }}>
                      {localClis.some((c) => c.available) ? (
                        <span className="sc-badge sc-badge-success" style={{ fontSize: 10 }}>
                          {localClis.filter((c) => c.available).length === 1
                            ? `${localClis.find((c) => c.available)?.label} ready`
                            : `${localClis.filter((c) => c.available).length} local CLIs ready`}
                        </span>
                      ) : (
                        <span className="sc-badge sc-badge-success" style={{ fontSize: 10 }}>
                          Stay in app
                        </span>
                      )}
                      {s.strictOffline && (
                        <span className="sc-badge sc-badge-warn" style={{ fontSize: 10 }}>
                          Strict Offline on (1-click unlock inside)
                        </span>
                      )}
                    </div>
                  </div>
                  <Icon name={localLlmOpen ? 'chevron-down' : 'chevron-right'} size={13} />
                </button>

                {localLlmOpen && (
                  <div
                    data-testid="assistant-ollama-panel"
                    style={{
                      padding: 12,
                      borderTop: '1px solid var(--line)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 9,
                    }}
                  >
                    <div className="sc-subtabs full" role="tablist" aria-label="Direct model mode">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={llmMode === 'ollama'}
                        data-testid="assistant-llm-mode-ollama"
                        title="Query local Ollama on 127.0.0.1:11434 (works in Strict Offline Mode)"
                        className={`sc-subtab ${llmMode === 'ollama' ? 'active' : ''}`}
                        onClick={() => {
                          llmModeTouchedRef.current = true;
                          setLlmMode('ollama');
                          setLlmStatus(null);
                        }}
                      >
                        Local Ollama
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={llmMode === 'cli'}
                        data-testid="assistant-llm-mode-cli"
                        title="Run your installed Claude Code, Codex, or Gemini CLI directly from SigCurve Desktop"
                        className={`sc-subtab ${llmMode === 'cli' ? 'active' : ''}`}
                        onClick={() => {
                          llmModeTouchedRef.current = true;
                          setLlmMode('cli');
                          setLlmStatus(null);
                        }}
                      >
                        Local CLI
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={llmMode === 'byok'}
                        data-testid="assistant-llm-mode-byok"
                        title="Use your own cloud API key (memory-only, blocked when Strict Offline)"
                        className={`sc-subtab ${llmMode === 'byok' ? 'active' : ''}`}
                        onClick={() => {
                          llmModeTouchedRef.current = true;
                          setLlmMode('byok');
                          setLlmStatus(null);
                        }}
                      >
                        Cloud BYOK
                      </button>
                    </div>

                    {llmMode === 'cli' ? (
                      <>
                        <div className="sc-spread" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <span className="sc-badge sc-badge-accent">Desktop · Your CLI Login</span>
                          {s.isDesktop && !s.strictOffline && (
                            <label
                              className="sc-row"
                              style={{ gap: 5, fontSize: 10.5, color: 'var(--mute)', cursor: 'pointer' }}
                              title="Re-enable Strict Offline Mode to block outbound CLI calls"
                            >
                              <input
                                type="checkbox"
                                data-testid="assistant-cli-offline-checkbox"
                                checked={!s.strictOffline}
                                onChange={(e) => void s.toggleStrictOffline(!e.target.checked)}
                              />
                              <span>Allow CLI</span>
                            </label>
                          )}
                        </div>
                        {s.strictOffline && (
                          <div
                            data-testid="assistant-cli-offline-guard"
                            style={{
                              padding: '7px 9px',
                              borderRadius: 6,
                              background: 'var(--subtle-bg)',
                              border: '1px solid var(--line)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                            }}
                          >
                            <span style={{ fontSize: 11, lineHeight: '15px', color: 'var(--mute)' }}>
                              <strong style={{ color: 'var(--ink)' }}>Strict Offline Mode</strong> is on by
                              default for lab privacy.
                            </span>
                            <button
                              type="button"
                              className="sc-btn sc-btn-sm sc-btn-primary"
                              data-testid="assistant-cli-allow-btn"
                              style={{ flexShrink: 0 }}
                              onClick={() => void s.toggleStrictOffline(false)}
                            >
                              Allow CLI
                            </button>
                          </div>
                        )}
                        <div className="sc-row" style={{ gap: 5, flexWrap: 'wrap' }}>
                          {(['claude', 'codex', 'gemini'] as const).map((cliId) => {
                            const info = localClis.find((c) => c.id === cliId);
                            const label =
                              cliId === 'claude' ? 'Claude CLI' : cliId === 'codex' ? 'Codex CLI' : 'Gemini CLI';
                            return (
                              <button
                                key={cliId}
                                type="button"
                                data-testid={`assistant-cli-chip-${cliId}`}
                                className={`sc-chip ${selectedCli === cliId ? 'active' : ''}`}
                                onClick={() => {
                                  cliManuallySelectedRef.current = true;
                                  setSelectedCli(cliId);
                                }}
                              >
                                {label}
                                {info?.available ? ' ✓' : ''}
                              </button>
                            );
                          })}
                        </div>
                        {s.isDesktop && localClis.length > 0 && !localClis.some((c) => c.available) && (
                          <div style={{ fontSize: 11, lineHeight: '15px', color: 'var(--mute)' }}>
                            No CLI detected yet — install <code className="sc-mono">claude</code>,{' '}
                            <code className="sc-mono">codex</code>, or <code className="sc-mono">gemini</code>{' '}
                            CLI, or use Web Chat above.
                          </div>
                        )}
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                          <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                            <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--mute)' }}>
                              Model
                            </span>
                            <select
                              className="sc-select"
                              data-testid="assistant-cli-model-select"
                              aria-label="Local CLI model"
                              value={
                                cliCustomMode[selectedCli] ||
                                (cliModel !== '' &&
                                  !isPresetModel(LOCAL_CLI_MODEL_PRESETS[selectedCli], cliModel))
                                  ? CUSTOM_MODEL_SENTINEL
                                  : cliModel
                              }
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === CUSTOM_MODEL_SENTINEL) {
                                  setCliCustomMode((prev) => ({ ...prev, [selectedCli]: true }));
                                } else {
                                  setCliCustomMode((prev) => ({ ...prev, [selectedCli]: false }));
                                  setAiPrefs((prev) => ({
                                    ...prev,
                                    cliModels: { ...prev.cliModels, [selectedCli]: val },
                                  }));
                                }
                              }}
                            >
                              {groupModelPresets(LOCAL_CLI_MODEL_PRESETS[selectedCli]).map((grp, gIdx) =>
                                grp.label ? (
                                  <optgroup key={grp.label} label={grp.label}>
                                    {grp.options.map((opt) => (
                                      <option key={opt.value || 'default'} value={opt.value}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </optgroup>
                                ) : (
                                  grp.options.map((opt) => (
                                    <option key={`${gIdx}-${opt.value || 'default'}`} value={opt.value}>
                                      {opt.label}
                                    </option>
                                  ))
                                ),
                              )}
                              <option value={CUSTOM_MODEL_SENTINEL}>Custom model ID…</option>
                            </select>
                          </label>
                          <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                            <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--mute)' }}>
                              Effort
                            </span>
                            {LOCAL_CLI_EFFORT_OPTIONS[selectedCli].length > 0 ? (
                              <select
                                className="sc-select"
                                data-testid="assistant-cli-effort-select"
                                aria-label="Local CLI reasoning effort"
                                value={cliEffort}
                                onChange={(e) => {
                                  const nextEffort = e.target.value as AiEffortLevel;
                                  setAiPrefs((prev) => ({
                                    ...prev,
                                    cliEfforts: { ...prev.cliEfforts, [selectedCli]: nextEffort },
                                  }));
                                }}
                              >
                                {LOCAL_CLI_EFFORT_OPTIONS[selectedCli].map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <select
                                className="sc-select"
                                data-testid="assistant-cli-effort-select"
                                aria-label="Local CLI reasoning effort"
                                value="default"
                                disabled
                                title="Gemini CLI does not expose a CLI effort flag; use Cloud BYOK for thinking level control"
                              >
                                <option value="default">Default (CLI N/A)</option>
                              </select>
                            )}
                          </label>
                        </div>
                        {(cliCustomMode[selectedCli] ||
                          (cliModel !== '' &&
                            !isPresetModel(LOCAL_CLI_MODEL_PRESETS[selectedCli], cliModel))) && (
                          <input
                            type="text"
                            className="sc-input sc-mono"
                            data-testid="assistant-cli-model-custom"
                            aria-label="Custom local CLI model ID"
                            placeholder={
                              selectedCli === 'claude'
                                ? 'Model ID (e.g. claude-sonnet-5-5, claude-opus-5-5, claude-mythos-5-2[1m])'
                                : selectedCli === 'codex'
                                  ? 'Model ID (e.g. gpt-6.3-astra, gpt-6.2-sol, gpt-5.4)'
                                  : 'Model ID (e.g. gemini-4-neon, gemini-4-carbon, gemini-3.8-flash)'
                            }
                            value={cliModel}
                            onChange={(e) =>
                              setAiPrefs((prev) => ({
                                ...prev,
                                cliModels: { ...prev.cliModels, [selectedCli]: e.target.value },
                              }))
                            }
                          />
                        )}
                        {cliClaudeGuidance && (
                          <div
                            data-testid="assistant-cli-claude-guidance"
                            style={{
                              padding: '6px 8px',
                              borderRadius: 6,
                              background: 'var(--subtle-bg)',
                              border: '1px solid var(--line)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 6,
                            }}
                          >
                            <span style={{ fontSize: 10.5, lineHeight: '14px', color: 'var(--mute)' }}>
                              {cliClaudeGuidance.message}
                            </span>
                            <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="sc-btn sc-btn-sm"
                                data-testid="assistant-cli-switch-sonnet-55-btn"
                                onClick={() => {
                                  setCliCustomMode((prev) => ({ ...prev, claude: false }));
                                  setAiPrefs((prev) => ({
                                    ...prev,
                                    cliModels: {
                                      ...prev.cliModels,
                                      claude: 'claude-sonnet-5-5',
                                    },
                                  }));
                                }}
                              >
                                Use Sonnet 5.5
                              </button>
                              <button
                                type="button"
                                className="sc-btn sc-btn-sm"
                                data-testid="assistant-cli-switch-opus-55-btn"
                                onClick={() => {
                                  setCliCustomMode((prev) => ({ ...prev, claude: false }));
                                  setAiPrefs((prev) => ({
                                    ...prev,
                                    cliModels: {
                                      ...prev.cliModels,
                                      claude: 'claude-opus-5-5',
                                    },
                                  }));
                                }}
                              >
                                Use Opus 5.5
                              </button>
                            </div>
                          </div>
                        )}
                        <input
                          type="text"
                          className="sc-input"
                          aria-label="Prompt for local AI CLI"
                          placeholder="Ask inside SigCurve (e.g. fit 4PL & style for Nature 1-col)…"
                          value={subGoal}
                          onChange={(e) => setSubGoal(e.target.value)}
                        />
                        <div className="sc-row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="sc-btn sc-btn-primary sc-btn-sm"
                            data-testid="assistant-cli-run-btn"
                            disabled={llmBusy || !s.isDesktop || s.strictOffline}
                            onClick={() => void handleRunLocalOrByok()}
                            style={{ flex: 1 }}
                          >
                            {!s.isDesktop
                              ? 'Available in SigCurve Desktop'
                              : s.strictOffline
                                ? 'Blocked (Strict Offline)'
                                : llmBusy
                                  ? `Running ${selectedCli} CLI…`
                                  : `Ask ${selectedCli === 'claude' ? 'Claude' : selectedCli === 'codex' ? 'Codex' : 'Gemini'} CLI Inside SigCurve`}
                          </button>
                          {llmBusy && (
                            <button
                              type="button"
                              className="sc-btn sc-btn-sm"
                              data-testid="assistant-llm-cancel-btn"
                              title="Cancel waiting on the in-flight request"
                              onClick={handleCancelLlm}
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </>
                    ) : llmMode === 'ollama' ? (
                      <>
                        <div className="sc-spread" style={{ gap: 6 }}>
                          <span className="sc-badge sc-badge-success">Local-only · Loopback</span>
                          <code className="sc-mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                            127.0.0.1:11434
                          </code>
                        </div>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                          <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--mute)' }}>
                            Model
                          </span>
                          <select
                            className="sc-select"
                            data-testid="assistant-ollama-model-select"
                            aria-label="Local Ollama model preset"
                            value={
                              ollamaCustomMode || !isPresetModel(OLLAMA_MODEL_PRESETS, ollamaModel)
                                ? CUSTOM_MODEL_SENTINEL
                                : ollamaModel
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === CUSTOM_MODEL_SENTINEL) {
                                setOllamaCustomMode(true);
                              } else {
                                setOllamaCustomMode(false);
                                setAiPrefs((prev) => ({ ...prev, ollamaModel: val }));
                              }
                            }}
                          >
                            {OLLAMA_MODEL_PRESETS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                            <option value={CUSTOM_MODEL_SENTINEL}>Custom Ollama model…</option>
                          </select>
                        </label>
                        {(ollamaCustomMode || !isPresetModel(OLLAMA_MODEL_PRESETS, ollamaModel)) && (
                          <input
                            type="text"
                            className="sc-input sc-mono"
                            data-testid="assistant-ollama-model-custom"
                            aria-label="Local Ollama model name"
                            placeholder="Model (e.g. llama3.2, qwen2.5-coder:7b)"
                            value={ollamaModel}
                            onChange={(e) =>
                              setAiPrefs((prev) => ({ ...prev, ollamaModel: e.target.value }))
                            }
                          />
                        )}
                        <div className="sc-row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="sc-btn sc-btn-primary sc-btn-sm"
                            data-testid="assistant-ollama-run-btn"
                            title="Send workspace context pack to local Ollama on 127.0.0.1:11434"
                            disabled={llmBusy}
                            onClick={() => void handleRunLocalOrByok()}
                            style={{ flex: 1 }}
                          >
                            {llmBusy ? 'Querying Ollama…' : 'Ask Local Ollama'}
                          </button>
                          {llmBusy && (
                            <button
                              type="button"
                              className="sc-btn sc-btn-sm"
                              data-testid="assistant-llm-cancel-btn"
                              title="Abort the in-flight request"
                              onClick={handleCancelLlm}
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="sc-spread" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <span className="sc-badge sc-badge-warn">
                            Opt-in · Memory-only API Key
                          </span>
                          {!s.strictOffline ? (
                            <label
                              className="sc-row"
                              style={{ gap: 5, fontSize: 10.5, color: 'var(--mute)', cursor: 'pointer' }}
                              title="Re-enable Strict Offline Mode to block outbound API requests"
                            >
                              <input
                                type="checkbox"
                                data-testid="assistant-byok-offline-checkbox"
                                checked={!s.strictOffline}
                                onChange={(e) => void s.toggleStrictOffline(!e.target.checked)}
                              />
                              <span>Allow API</span>
                            </label>
                          ) : (
                            <span style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                              Offline active
                            </span>
                          )}
                        </div>
                        {s.strictOffline && (
                          <div
                            data-testid="assistant-byok-offline-guard"
                            style={{
                              padding: '7px 9px',
                              borderRadius: 6,
                              background: 'var(--subtle-bg)',
                              border: '1px solid var(--line)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                            }}
                          >
                            <span style={{ fontSize: 11, lineHeight: '15px', color: 'var(--mute)' }}>
                              <strong style={{ color: 'var(--ink)' }}>Strict Offline Mode</strong> blocks
                              cloud API requests.
                            </span>
                            <button
                              type="button"
                              className="sc-btn sc-btn-sm sc-btn-primary"
                              data-testid="assistant-byok-allow-btn"
                              style={{ flexShrink: 0 }}
                              onClick={() => void s.toggleStrictOffline(false)}
                            >
                              Allow API
                            </button>
                          </div>
                        )}
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                          <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                            <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--mute)' }}>
                              Provider
                            </span>
                            <select
                              className="sc-select"
                              data-testid="assistant-byok-provider-select"
                              aria-label="Cloud BYOK provider"
                              value={byokProvider}
                              onChange={(e) => {
                                const next = e.target.value as ByokProvider;
                                setAiPrefs((prev) => ({ ...prev, byokProvider: next }));
                              }}
                            >
                              <option value="anthropic">Anthropic</option>
                              <option value="openai">OpenAI</option>
                              <option value="gemini">Gemini</option>
                            </select>
                          </label>
                          <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                            <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--mute)' }}>
                              Effort
                            </span>
                            <select
                              className="sc-select"
                              data-testid="assistant-byok-effort-select"
                              aria-label="Cloud BYOK reasoning effort"
                              value={byokEffort}
                              onChange={(e) => {
                                const nextEffort = e.target.value as AiEffortLevel;
                                setAiPrefs((prev) => ({
                                  ...prev,
                                  byokEfforts: { ...prev.byokEfforts, [byokProvider]: nextEffort },
                                }));
                              }}
                            >
                              {BYOK_EFFORT_OPTIONS[byokProvider].map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                        <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                          <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--mute)' }}>
                            Model
                          </span>
                          <select
                            className="sc-select"
                            data-testid="assistant-byok-model-select"
                            aria-label="Cloud BYOK model preset"
                            value={
                              byokCustomMode[byokProvider] ||
                              !isPresetModel(BYOK_MODEL_PRESETS[byokProvider], byokModel)
                                ? CUSTOM_MODEL_SENTINEL
                                : byokModel
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === CUSTOM_MODEL_SENTINEL) {
                                setByokCustomMode((prev) => ({ ...prev, [byokProvider]: true }));
                              } else {
                                setByokCustomMode((prev) => ({ ...prev, [byokProvider]: false }));
                                setAiPrefs((prev) => ({
                                  ...prev,
                                  byokModels: { ...prev.byokModels, [byokProvider]: val },
                                }));
                              }
                            }}
                          >
                            {groupModelPresets(BYOK_MODEL_PRESETS[byokProvider]).map((grp, gIdx) =>
                              grp.label ? (
                                <optgroup key={grp.label} label={grp.label}>
                                  {grp.options.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </optgroup>
                              ) : (
                                grp.options.map((opt) => (
                                  <option key={`${gIdx}-${opt.value}`} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))
                              ),
                            )}
                            <option value={CUSTOM_MODEL_SENTINEL}>Custom model ID…</option>
                          </select>
                        </label>
                        {(byokCustomMode[byokProvider] ||
                          !isPresetModel(BYOK_MODEL_PRESETS[byokProvider], byokModel)) && (
                          <input
                            type="text"
                            className="sc-input sc-mono"
                            data-testid="assistant-byok-model-custom"
                            aria-label="Custom Cloud BYOK model ID"
                            placeholder={`Model ID (e.g. ${BYOK_DEFAULT_MODELS[byokProvider]})`}
                            value={byokModel}
                            onChange={(e) =>
                              setAiPrefs((prev) => ({
                                ...prev,
                                byokModels: { ...prev.byokModels, [byokProvider]: e.target.value },
                              }))
                            }
                          />
                        )}
                        {byokClaudeGuidance && (
                          <div
                            data-testid="assistant-byok-claude-guidance"
                            style={{
                              padding: '6px 8px',
                              borderRadius: 6,
                              background: 'var(--subtle-bg)',
                              border: '1px solid var(--line)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 6,
                            }}
                          >
                            <span style={{ fontSize: 10.5, lineHeight: '14px', color: 'var(--mute)' }}>
                              {byokClaudeGuidance.message}
                            </span>
                            <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="sc-btn sc-btn-sm"
                                data-testid="assistant-byok-switch-sonnet-55-btn"
                                onClick={() => {
                                  setByokCustomMode((prev) => ({ ...prev, anthropic: false }));
                                  setAiPrefs((prev) => ({
                                    ...prev,
                                    byokModels: {
                                      ...prev.byokModels,
                                      anthropic: 'claude-sonnet-5-5',
                                    },
                                  }));
                                }}
                              >
                                Use Sonnet 5.5
                              </button>
                              <button
                                type="button"
                                className="sc-btn sc-btn-sm"
                                data-testid="assistant-byok-switch-opus-55-btn"
                                onClick={() => {
                                  setByokCustomMode((prev) => ({ ...prev, anthropic: false }));
                                  setAiPrefs((prev) => ({
                                    ...prev,
                                    byokModels: {
                                      ...prev.byokModels,
                                      anthropic: 'claude-opus-5-5',
                                    },
                                  }));
                                }}
                              >
                                Use Opus 5.5
                              </button>
                            </div>
                          </div>
                        )}
                        <input
                          type="password"
                          className="sc-input sc-mono"
                          aria-label="Memory-only API key"
                          placeholder="API key (memory-only, never saved)"
                          value={byokApiKey}
                          onChange={(e) =>
                            setByokApiKeys((prev) => ({ ...prev, [byokProvider]: e.target.value }))
                          }
                        />
                        <div className="sc-row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="sc-btn sc-btn-primary sc-btn-sm"
                            data-testid="assistant-byok-run-btn"
                            title="Run opt-in Cloud BYOK request via Desktop proxy (blocked when Offline)"
                            disabled={llmBusy || s.strictOffline}
                            onClick={() => void handleRunLocalOrByok()}
                            style={{ flex: 1 }}
                          >
                            {s.strictOffline
                              ? 'Blocked (Strict Offline)'
                              : llmBusy
                                ? 'Querying Provider…'
                                : 'Run Cloud BYOK'}
                          </button>
                          {llmBusy && (
                            <button
                              type="button"
                              className="sc-btn sc-btn-sm"
                              data-testid="assistant-llm-cancel-btn"
                              title="Abort the in-flight request"
                              onClick={handleCancelLlm}
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </>
                    )}

                    {llmBusy && (
                      <div
                        className="sc-ai-thinking-bar"
                        role="status"
                        aria-live="polite"
                        data-testid="assistant-llm-thinking"
                      >
                        <span className="sc-ai-thinking-dots" aria-hidden="true">
                          <span />
                          <span />
                          <span />
                        </span>
                        <span className="sc-ai-thinking-phase">
                          <strong>
                            {llmMode === 'cli'
                              ? selectedCli === 'claude'
                                ? 'Claude CLI'
                                : selectedCli === 'codex'
                                  ? 'Codex CLI'
                                  : 'Gemini CLI'
                              : llmMode === 'ollama'
                                ? 'Local Ollama'
                                : byokProvider}
                          </strong>{' '}
                          · {llmPhase}
                        </span>
                        <span className="sc-mono sc-ai-thinking-timer">
                          {(llmElapsedMs / 1000).toFixed(1)}s
                        </span>
                      </div>
                    )}

                    {llmStatus && (
                      <div
                        className={`sc-badge ${llmStatus.tone === 'success' ? 'sc-badge-success' : 'sc-badge-warn'}`}
                        data-testid="assistant-llm-status"
                        style={{ whiteSpace: 'normal', lineHeight: 1.4 }}
                      >
                        {llmStatus.text}
                      </div>
                    )}

                    {llmReplyPreview && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div className="sc-spread" style={{ gap: 6 }}>
                          <span style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                            Full Model Reply ({llmReplyPreview.length.toLocaleString()} chars)
                          </span>
                          <button
                            type="button"
                            className="sc-btn sc-btn-ghost sc-btn-sm"
                            style={{ height: 20, fontSize: 10.5, padding: '0 6px' }}
                            onClick={() => {
                              void copyToClipboard(llmReplyPreview);
                              s.notify('Copied full model reply');
                            }}
                          >
                            Copy Reply
                          </button>
                        </div>
                        <pre
                          ref={llmReplyPreRef}
                          className={`sc-code-pre${llmBusy ? ' sc-ai-reply-streaming' : ''}`}
                          data-testid="assistant-llm-reply-preview"
                          style={{
                            maxHeight: 220,
                            overflowY: 'auto',
                            padding: 8,
                            fontSize: 10.5,
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                          }}
                        >
                          {llmReplyPreview}
                          {llmBusy && <span className="sc-ai-stream-cursor" aria-hidden="true" />}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* =================================================================
              TAB 4: AGENT ACTIVITY (:47841 Live MCP Stream)
             ================================================================= */}
          {tab === 'activity' && (
            <div
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
              data-testid="assistant-panel-activity"
            >
              <div
                className="sc-card"
                style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}
              >
                <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <span
                    className={`sc-badge ${
                      s.activeAgentLabel ? 'sc-badge-success' : ''
                    }`}
                    data-testid="activity-mcp-status-badge"
                  >
                    <span
                      className={`sc-status-dot ${s.activeAgentLabel ? 'online' : ''}`}
                    />
                    {s.activeAgentLabel
                      ? `Connected: ${s.activeAgentLabel} (MCP)`
                      : s.wsStatus === 'connected'
                        ? 'Bridge Ready (:47841) · Waiting for AI'
                        : 'Local Bridge Offline (:47841)'}
                  </span>

                  <div className="sc-row" style={{ gap: 6 }}>
                    {s.canUndo && (
                      <button
                        type="button"
                        className="sc-btn sc-btn-sm"
                        onClick={s.undo}
                        title="Undo last agent or user mutation (⌘Z)"
                      >
                        <Icon name="undo" size={12} />
                        <span>Undo</span>
                      </button>
                    )}
                    {!s.isOsiMobile && (
                      <button
                        type="button"
                        className="sc-btn sc-btn-primary sc-btn-sm"
                        data-testid="assistant-open-agent-hub"
                        title="Open AI Agent Hub for 1-Click MCP setup and subscription chat workflows"
                        onClick={() => {
                          onClose();
                          s.setActiveModal('agent-hub');
                        }}
                      >
                        <Icon name="cpu" size={12} />
                        <span>Agent Hub</span>
                      </button>
                    )}
                  </div>
                </div>

                <span style={{ fontSize: 11.5, color: 'var(--mute)', lineHeight: '16px' }}>
                  {s.activeAgentLabel ? (
                    <>
                      Switch to <strong style={{ color: 'var(--ink)' }}>{s.activeAgentLabel}</strong>{' '}
                      to type prompts—every MCP tool call streams live into SigCurve (
                      <code className="sc-mono">⌘Z</code> to undo).
                    </>
                  ) : (
                    <>
                      With MCP, you chat inside{' '}
                      <strong style={{ color: 'var(--ink)' }}>Claude Desktop, Cursor, or Claude Code</strong>{' '}
                      and SigCurve updates beside it. Want to type inside SigCurve instead? Open the{' '}
                      <button
                        type="button"
                        className="sc-btn sc-btn-ghost sc-btn-sm"
                        style={{ display: 'inline-flex', height: 18, padding: '0 4px', fontSize: 11 }}
                        onClick={() => {
                          setTab('sub-ai');
                          setLocalLlmOpen(true);
                        }}
                      >
                        Use My AI
                      </button>{' '}
                      tab.
                    </>
                  )}
                </span>
              </div>

              {activityFeed.length === 0 ? (
                <div
                  className="sc-card"
                  style={{
                    padding: '18px 14px',
                    textAlign: 'center',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 8,
                    color: 'var(--mute)',
                  }}
                >
                  <Icon name="activity" size={18} />
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink)' }}>
                    {s.activeAgentLabel
                      ? `${s.activeAgentLabel} is connected — try a prompt there`
                      : 'No live MCP tool calls yet'}
                  </div>
                  <div style={{ fontSize: 11.5, maxWidth: 290, lineHeight: '16px' }}>
                    {s.activeAgentLabel
                      ? `Copy a starter prompt below and paste it into ${s.activeAgentLabel}:`
                      : 'Connect Claude Desktop, Cursor, or Codex in Agent Hub, then type prompts in that app (or use Ollama / Local CLI in Use My AI).'}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5, width: '100%' }}>
                    {[
                      `Analyze "${s.workspace.name}" in SigCurve, run Reviewer #2 audit, and format for Nature 1-col`,
                      `Fit a 4PL IC50 curve with profile-likelihood 95% CIs and inspect the rendered PNG`,
                    ].map((sample, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className="sc-btn sc-btn-sm"
                        style={{ justifyContent: 'space-between', textAlign: 'left', height: 'auto', padding: '6px 8px', whiteSpace: 'normal' }}
                        onClick={() => {
                          void copyToClipboard(sample);
                          flashCopied(`mcp-prompt-${idx}`);
                          s.notify('Copied starter prompt — paste into Claude Desktop / Cursor');
                        }}
                      >
                        <span style={{ fontSize: 11, color: 'var(--text)' }}>{sample}</span>
                        <Icon name={copiedKey === `mcp-prompt-${idx}` ? 'check' : 'copy'} size={12} />
                      </button>
                    ))}
                  </div>
                  {!s.isOsiMobile && (
                    <button
                      type="button"
                      className="sc-btn sc-btn-sm"
                      onClick={() => {
                        onClose();
                        s.setActiveModal('agent-hub');
                      }}
                    >
                      Open Agent Hub
                    </button>
                  )}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {activityFeed.map((entry) => (
                    <div
                      key={entry.id}
                      className="sc-card"
                      style={{
                        padding: '8px 10px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                      }}
                    >
                      <div className="sc-spread" style={{ gap: 8 }}>
                        <span className="sc-badge sc-badge-fit sc-mono" style={{ fontSize: 10.5 }}>
                          {entry.tool}
                        </span>
                        <span className="sc-mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                          {entry.timestamp.length >= 19
                            ? entry.timestamp.slice(11, 19)
                            : entry.timestamp}
                        </span>
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--ink)', lineHeight: '16px' }}>
                        {entry.summary}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
