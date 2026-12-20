import { useEffect, useMemo, useState } from 'react';
import {
  generateWorkspaceMethodsSection,
  type DataTable,
} from '@sigcurve/stat-core';
import {
  buildNotionBlocks,
  buildNotionDatabaseRowPayload,
  buildNotionEmbedUrl,
  buildNotionPagePayload,
  encodeNotionEmbedPayload,
  exportBenchlingEntry,
  exportElabFtwExperiment,
  exportJupyterNotebook,
  exportNotionMarkdown,
  exportObsidianBundle,
  exportOverleafLatex,
  exportQuartoDocument,
  exportRoCrateElnArchive,
  exportSceneToPng,
  importFromNotionTable,
  MAX_NOTION_EMBED_PAYLOAD_BYTES,
  publishNotionDatabaseRow,
  publishWorkspaceToNotion,
  validateNotionId,
} from '@sigcurve/stat-data';
import { createDesktopNotionFetch } from '../../store/desktopBridge';
import { createStarterPlotForTable, slugFilename, triggerFileDownload } from '../../store/importers';
import { buildResolvedLayoutScene, buildResolvedPlotScene } from '../../store/plotScene';
import { resolveStudioContextTargets, useStudio } from '../../store/workspaceStore';
import { copyToClipboard, fmtP, Icon, Modal } from '../UI';

export type ElnTabId = 'notion' | 'obsidian' | 'benchling' | 'elabftw' | 'quarto' | 'overleaf';
export type NotionSubTabId = 'markdown' | 'embed' | 'publish' | 'import';

export interface NotionModalProps {
  close: () => void;
  initialEln?: ElnTabId;
  initialNotionTab?: NotionSubTabId;
}

let pendingElnTarget: { eln: ElnTabId; notionTab?: NotionSubTabId } | null = null;

/**
 * Optional one-shot target setter so CommandPalette or AssistantDrawer can
 * open the Multi-ELN Hub directly on Obsidian, Benchling, eLabFTW, Quarto,
 * Overleaf, or Notion Import without requiring extra App state.
 */
export function setPendingElnTarget(eln: ElnTabId, notionTab?: NotionSubTabId): void {
  pendingElnTarget = { eln, notionTab };
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('sigcurve:select-eln', { detail: { eln, notionTab } }));
  }
}

const ELN_TABS: ReadonlyArray<{ id: ElnTabId; label: string; tip: string }> = [
  { id: 'notion', label: 'Notion', tip: 'Export Markdown, live embed, database row, or import Notion tables' },
  { id: 'obsidian', label: 'Obsidian', tip: 'Export Markdown note with YAML frontmatter and linked SVG figure' },
  { id: 'benchling', label: 'Benchling', tip: 'Copy rich HTML entry or download Benchling REST API v2 JSON' },
  { id: 'elabftw', label: 'eLabFTW / .eln', tip: 'Pack open-standard .eln RO-Crate ZIP for eLabFTW and RSpace' },
  { id: 'quarto', label: 'Quarto / Jupyter', tip: 'Export reproducible Quarto (.qmd) or Jupyter (.ipynb) notebook' },
  { id: 'overleaf', label: 'Overleaf LaTeX', tip: 'Copy publication booktabs table, figure environment, and Methods' },
];

const SAMPLE_NOTION_PIPE_TABLE = `| Log10 Dose (M) | Compound A | Compound B |
| :--- | ---: | ---: |
| -9 | 98.4 | 99.1 |
| -8 | 91.2 | 96.5 |
| -7 | 58.6 | 84.0 |
| -6 | 19.3 | 46.2 |
| -5 | 6.1 | 14.8 |`;

const SAMPLE_NOTION_DB_JSON = JSON.stringify(
  {
    results: [
      {
        properties: {
          Sample: { type: 'title', title: [{ plain_text: 'Well A1' }] },
          Control: { type: 'number', number: 12.4 },
          Treated: { type: 'number', number: 28.9 },
        },
      },
      {
        properties: {
          Sample: { type: 'title', title: [{ plain_text: 'Well A2' }] },
          Control: { type: 'number', number: 11.8 },
          Treated: { type: 'number', number: 31.2 },
        },
      },
      {
        properties: {
          Sample: { type: 'title', title: [{ plain_text: 'Well A3' }] },
          Control: { type: 'number', number: 13.1 },
          Treated: { type: 'number', number: 27.6 },
        },
      },
    ],
  },
  null,
  2,
);

const RO_CRATE_FILES = [
  'ro-crate-metadata.json',
  'index.html',
  'workspace.sigcurve.json',
  'figure.svg',
  'figure.png',
  'reproduce.R',
  'reproduce.py',
  'methods.txt',
] as const;

const RO_CRATE_PLATFORMS = [
  'eLabFTW',
  'RSpace',
  'Labfolder',
  'Chemotion',
  'OpenBIS',
  'Kadi4Mat',
] as const;

function summarizeImportedTable(table: DataTable): { cols: string[]; rows: number } {
  switch (table.kind) {
    case 'xy':
      return {
        cols: [table.xTitle ?? 'X', ...table.series.map((ser) => ser.name)],
        rows: table.xValues.length,
      };
    case 'column':
      return {
        cols: table.columns.map((c) => c.name),
        rows: Math.max(0, ...table.columns.map((c) => c.values.length)),
      };
    case 'multiple_variables':
      return {
        cols: table.columns.map((c) => c.name),
        rows: Math.max(0, ...table.columns.map((c) => c.values.length)),
      };
    default:
      return { cols: [table.name], rows: 0 };
  }
}

async function copyRichHtml(html: string, plainFallback: string): Promise<void> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === 'function' &&
    typeof ClipboardItem !== 'undefined'
  ) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plainFallback], { type: 'text/plain' }),
        }),
      ]);
      return;
    } catch {
      // Fallback to plain clipboard copy
    }
  }
  await copyToClipboard(html);
}

export function NotionModal({ close, initialEln, initialNotionTab }: NotionModalProps) {
  const s = useStudio();

  const consumedInitial = useMemo(() => {
    const queued = pendingElnTarget;
    pendingElnTarget = null;
    return {
      eln: initialEln ?? queued?.eln ?? 'notion',
      notionTab: initialNotionTab ?? queued?.notionTab ?? 'markdown',
    };
    // Consume once per modal mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [elnTab, setElnTab] = useState<ElnTabId>(consumedInitial.eln);
  const [notionTab, setNotionTab] = useState<NotionSubTabId>(consumedInitial.notionTab);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSelectEln = (ev: Event) => {
      const detail = (ev as CustomEvent<{ eln?: ElnTabId; notionTab?: NotionSubTabId }>).detail;
      if (detail?.eln) setElnTab(detail.eln);
      if (detail?.notionTab) setNotionTab(detail.notionTab);
      pendingElnTarget = null;
    };
    window.addEventListener('sigcurve:select-eln', onSelectEln);
    return () => window.removeEventListener('sigcurve:select-eln', onSelectEln);
  }, []);

  // Shared report metadata
  const [title, setTitle] = useState(() => `${s.workspace.name} · SigCurve Report`);
  const [notes, setNotes] = useState('');

  // Notion Embed state
  const [embedSelfContained, setEmbedSelfContained] = useState(true);

  // Notion Publish state
  const [targetType, setTargetType] = useState<'parentPageId' | 'databaseId' | 'appendToPageId'>('parentPageId');
  const [targetId, setTargetId] = useState('');
  const [token, setToken] = useState('');
  const [includePng, setIncludePng] = useState(true);
  const [includeCodeToggles, setIncludeCodeToggles] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [publishResult, setPublishResult] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);

  // Notion Import state
  const [importRaw, setImportRaw] = useState('');
  const [importName, setImportName] = useState('');

  // Benchling state
  const [benchlingView, setBenchlingView] = useState<'preview' | 'html' | 'json'>('preview');
  const [benchlingFolderId, setBenchlingFolderId] = useState('');
  const [benchlingPublishMsg, setBenchlingPublishMsg] = useState<string | null>(null);

  // eLabFTW / RO-Crate state
  const [packingEln, setPackingEln] = useState(false);

  // Quarto / Jupyter state
  const [notebookMode, setNotebookMode] = useState<'qmd' | 'ipynb'>('qmd');
  const [quartoEngine, setQuartoEngine] = useState<'python' | 'r' | 'both'>('python');

  // Overleaf LaTeX state
  const [latexView, setLatexView] = useState<'full' | 'table' | 'figure' | 'methods'>('full');

  // Unified copied indicator
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const flashCopied = (key: string) => {
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
  };

  const isWebOrigin =
    typeof window !== 'undefined' &&
    /^https:\/\//i.test(window.location.origin) &&
    !/tauri\.localhost$/i.test(window.location.hostname);
  const origin = isWebOrigin
    ? window.location.origin + window.location.pathname
    : 'https://jameshyojaelee.github.io/SigCurve/';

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
  const activePlotId = contextTargets.plot?.id;
  const activeLayoutId = s.activeLayout?.id;

  const wsWithSnapshot = useMemo(
    () => ({ ...s.workspace, computedSnapshot: s.snapshot }),
    [s.workspace, s.snapshot],
  );

  const methodsParagraph = useMemo(
    () => generateWorkspaceMethodsSection(s.workspace, s.snapshot.results, s.resolvedTables).fullText,
    [s.workspace, s.snapshot.results, s.resolvedTables],
  );

  // Self-contained compressed `?embed=notion&payload=...` token
  const encodedEmbed = useMemo(() => {
    try {
      const tokenStr = encodeNotionEmbedPayload(wsWithSnapshot, activePlotId);
      return { token: tokenStr, byteLen: tokenStr.length, error: null as string | null };
    } catch (err) {
      return {
        token: null as string | null,
        byteLen: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [wsWithSnapshot, activePlotId]);

  const usingPayloadEmbed = embedSelfContained && Boolean(encodedEmbed.token);

  const embedUrl = useMemo(
    () =>
      buildNotionEmbedUrl(origin, {
        payload: usingPayloadEmbed ? (encodedEmbed.token ?? undefined) : undefined,
        fixture: !usingPayloadEmbed && s.activeFixtureId !== 'custom' ? s.activeFixtureId : undefined,
        plotId: activePlotId,
        layoutId: activeLayoutId,
        theme: s.theme,
      }),
    [origin, usingPayloadEmbed, encodedEmbed.token, s.activeFixtureId, activePlotId, activeLayoutId, s.theme],
  );

  const markdown = useMemo(
    () =>
      exportNotionMarkdown({
        workspace: wsWithSnapshot,
        title,
        notes: notes.trim() || undefined,
        methodsParagraph,
        embedUrl,
      }),
    [wsWithSnapshot, title, notes, methodsParagraph, embedUrl],
  );

  const dbRowPreview = useMemo(() => {
    if (elnTab !== 'notion' || notionTab !== 'publish') return null;
    return buildNotionDatabaseRowPayload(wsWithSnapshot, {
      title,
      notes: notes.trim() || undefined,
      methodsParagraph,
      embedUrl,
      includeCodeToggles,
    });
  }, [elnTab, notionTab, wsWithSnapshot, title, notes, methodsParagraph, embedUrl, includeCodeToggles]);

  // Live Notion Import dry-run parse
  const importParsed = useMemo(() => {
    const raw = importRaw.trim();
    if (!raw) return { table: null as DataTable | null, error: null as string | null };
    try {
      const table = importFromNotionTable(raw, {
        tableName: importName.trim() || undefined,
      });
      return { table, error: null as string | null };
    } catch (err) {
      return {
        table: null as DataTable | null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [importRaw, importName]);

  // Lazy per-tab ELN bundles (computed only when that tab is active)
  const obsidianBundle = useMemo(() => {
    if (elnTab !== 'obsidian') return null;
    return exportObsidianBundle(wsWithSnapshot, {
      title,
      notes: notes.trim() || undefined,
      methodsParagraph,
      plotId: activePlotId,
      layoutId: activeLayoutId,
      includePng: false,
    });
  }, [elnTab, wsWithSnapshot, title, notes, methodsParagraph, activePlotId, activeLayoutId]);

  const benchlingBundle = useMemo(() => {
    if (elnTab !== 'benchling') return null;
    return exportBenchlingEntry(wsWithSnapshot, {
      title,
      notes: notes.trim() || undefined,
      methodsParagraph,
      plotId: activePlotId,
      layoutId: activeLayoutId,
      benchlingFolderId: benchlingFolderId.trim() || undefined,
    });
  }, [elnTab, wsWithSnapshot, title, notes, methodsParagraph, activePlotId, activeLayoutId, benchlingFolderId]);

  const elabFtwBundle = useMemo(() => {
    if (elnTab !== 'elabftw') return null;
    return exportElabFtwExperiment(wsWithSnapshot, {
      title,
      notes: notes.trim() || undefined,
      methodsParagraph,
      plotId: activePlotId,
      layoutId: activeLayoutId,
    });
  }, [elnTab, wsWithSnapshot, title, notes, methodsParagraph, activePlotId, activeLayoutId]);

  const quartoDoc = useMemo(() => {
    if (elnTab !== 'quarto' || notebookMode !== 'qmd') return null;
    return exportQuartoDocument(wsWithSnapshot, {
      title,
      notes: notes.trim() || undefined,
      methodsParagraph,
      plotId: activePlotId,
      layoutId: activeLayoutId,
      quartoEngine,
    });
  }, [elnTab, notebookMode, wsWithSnapshot, title, notes, methodsParagraph, activePlotId, activeLayoutId, quartoEngine]);

  const jupyterDoc = useMemo(() => {
    if (elnTab !== 'quarto' || notebookMode !== 'ipynb') return null;
    return exportJupyterNotebook(wsWithSnapshot, {
      title,
      notes: notes.trim() || undefined,
      methodsParagraph,
      plotId: activePlotId,
      layoutId: activeLayoutId,
    });
  }, [elnTab, notebookMode, wsWithSnapshot, title, notes, methodsParagraph, activePlotId, activeLayoutId]);

  const latexDoc = useMemo(() => {
    if (elnTab !== 'overleaf') return null;
    return exportOverleafLatex(wsWithSnapshot, {
      title,
      notes: notes.trim() || undefined,
      methodsParagraph,
      plotId: activePlotId,
      layoutId: activeLayoutId,
    });
  }, [elnTab, wsWithSnapshot, title, notes, methodsParagraph, activePlotId, activeLayoutId]);

  const activeLatexSnippet = useMemo(() => {
    if (!latexDoc) return '';
    switch (latexView) {
      case 'table':
        return latexDoc.tableTex;
      case 'figure':
        return latexDoc.figureTex;
      case 'methods':
        return latexDoc.methodsTex;
      default:
        return latexDoc.fullTex;
    }
  }, [latexDoc, latexView]);

  const cliSubCmd = targetType === 'databaseId' ? 'publish-db' : 'publish';
  const cliFlag =
    targetType === 'databaseId'
      ? '--database'
      : targetType === 'appendToPageId'
        ? '--append-page'
        : '--parent-page';
  const cliCmd = `NOTION_TOKEN="ntn_..." sigcurve notion ${cliSubCmd} project.sigcurve.json ${cliFlag} ${targetId.trim() || '<32-hex-id>'} --plots`;

  const renderPngAttachments = () => {
    const plots: Array<{ filename: string; caption: string; pngBytes: Uint8Array }> = [];
    if (!includePng) return plots;
    if (s.activeLayout) {
      const doc = buildResolvedLayoutScene(
        s.activeLayout,
        s.workspace,
        s.snapshot,
        s.resolvedTables,
        { mode: 'export' },
      );
      plots.push({
        filename: slugFilename(s.activeLayout.name, 'png'),
        caption: s.activeLayout.name,
        pngBytes: exportSceneToPng(doc, { dpi: 180, supersample: 2 }),
      });
    } else {
      const plot = contextTargets.plot;
      if (plot) {
        const doc = buildResolvedPlotScene(plot, s.workspace, s.snapshot, s.resolvedTables, {
          mode: 'export',
        });
        if (doc) {
          plots.push({
            filename: slugFilename(plot.name, 'png'),
            caption: plot.title ?? plot.name,
            pngBytes: exportSceneToPng(doc, { dpi: 180, supersample: 2 }),
          });
        }
      }
    }
    return plots;
  };

  const handleDirectPublish = async () => {
    setPublishError(null);
    setPublishResult(null);

    if (!s.isDesktop) {
      setPublishError('Use the SigCurve Desktop app or CLI command below (Notion blocks browser CORS).');
      return;
    }

    if (s.strictOffline) {
      setPublishError('Strict Offline Mode is active. Allow api.notion.com proxy above to publish.');
      return;
    }

    if (!token.trim()) {
      setPublishError('Enter your Notion Integration Token (memory-only, never saved to disk).');
      return;
    }

    let validId: string;
    try {
      validId = validateNotionId(targetId);
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : String(err));
      return;
    }

    setPublishing(true);
    try {
      const plots = renderPngAttachments();
      const res =
        targetType === 'databaseId'
          ? await publishNotionDatabaseRow(wsWithSnapshot, {
              token: token.trim(),
              databaseId: validId,
              title,
              notes: notes.trim() || undefined,
              methodsParagraph,
              embedUrl,
              includeCodeToggles,
              plots,
              fetchImpl: createDesktopNotionFetch(),
            })
          : await publishWorkspaceToNotion(
              {
                workspace: wsWithSnapshot,
                title,
                notes: notes.trim() || undefined,
                methodsParagraph,
                embedUrl,
              },
              {
                token: token.trim(),
                parentPageId: targetType === 'parentPageId' ? validId : undefined,
                appendToPageId: targetType === 'appendToPageId' ? validId : undefined,
                plots,
                fetchImpl: createDesktopNotionFetch(),
              },
            );

      setPublishResult(
        `Published ${res.totalBlocks} blocks${res.uploadedFileIds.length > 0 ? ` + ${res.uploadedFileIds.length} PNG` : ''} (${res.pageId}).`,
      );
      s.notify(
        targetType === 'databaseId'
          ? 'Published Database Row to Notion ELN'
          : 'Published report to Notion ELN',
      );
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : String(err));
    } finally {
      setPublishing(false);
    }
  };

  const handleDownloadJson = () => {
    let validTarget: string | undefined;
    try {
      if (targetId.trim()) validTarget = validateNotionId(targetId);
    } catch {
      // fallback to placeholder UUID
    }
    const placeholderUuid = '00000000-0000-0000-0000-000000000000';
    let payload: unknown;
    if (targetType === 'databaseId') {
      payload = buildNotionDatabaseRowPayload(wsWithSnapshot, {
        databaseId: validTarget,
        title,
        notes: notes.trim() || undefined,
        methodsParagraph,
        embedUrl,
        includeCodeToggles,
      });
    } else if (targetType === 'appendToPageId') {
      const allBlocks = buildNotionBlocks({
        workspace: wsWithSnapshot,
        title,
        notes: notes.trim() || undefined,
        methodsParagraph,
        embedUrl,
      });
      const firstChunk = allBlocks.slice(0, 100);
      const remainingChunks: typeof allBlocks[] = [];
      for (let i = 100; i < allBlocks.length; i += 100) {
        remainingChunks.push(allBlocks.slice(i, i + 100));
      }
      const blockId = validTarget ?? placeholderUuid;
      payload = {
        endpoint: `PATCH /v1/blocks/${blockId}/children`,
        block_id: blockId,
        payload: { children: firstChunk },
        remainingChunks,
        totalBlocks: allBlocks.length,
      };
    } else {
      payload = buildNotionPagePayload(
        { workspace: wsWithSnapshot, title, notes: notes.trim() || undefined, methodsParagraph, embedUrl },
        {
          parentPageId: validTarget ?? placeholderUuid,
          databaseId: undefined,
        },
      );
    }
    triggerFileDownload(
      slugFilename(s.workspace.name, 'notion.json'),
      JSON.stringify(payload, null, 2),
      'application/json',
    );
    s.notify(
      targetType === 'appendToPageId'
        ? 'Downloaded Notion append-blocks JSON'
        : 'Downloaded Notion API blocks JSON',
    );
  };

  const handleImportNotionTable = () => {
    if (!importParsed.table) return;
    const tbl = importParsed.table;
    const starterPlot = createStarterPlotForTable(tbl, s.workspace.plots.length);
    s.commitWorkspace(
      (prev) => ({
        ...prev,
        tables: [...prev.tables, tbl],
        plots: [...prev.plots, starterPlot],
      }),
      {
        action: 'import_notion_table',
        targetId: tbl.id,
        summary: `Imported "${tbl.name}" (${tbl.kind}) from Notion`,
      },
      [tbl.id],
    );
    s.setSelection('tables', tbl.id);
    s.notify(`Imported "${tbl.name}" from Notion`);
    close();
  };

  const handleDownloadObsidianBundle = () => {
    if (!obsidianBundle) return;
    triggerFileDownload(obsidianBundle.filename, obsidianBundle.markdown, 'text/markdown;charset=utf-8');
    const svgEntry = Object.entries(obsidianBundle.attachments).find(([k]) => k.endsWith('.svg'));
    if (svgEntry && typeof svgEntry[1] === 'string') {
      const svgName = svgEntry[0].split('/').pop() || 'figure.svg';
      triggerFileDownload(svgName, svgEntry[1], 'image/svg+xml;charset=utf-8');
      s.notify(`Downloaded Obsidian bundle (${obsidianBundle.filename} + ${svgName})`);
    } else {
      s.notify(`Downloaded Obsidian bundle (${obsidianBundle.filename})`);
    }
  };

  const handleDownloadRoCrateEln = () => {
    setPackingEln(true);
    try {
      const archive = exportRoCrateElnArchive(wsWithSnapshot, {
        title,
        notes: notes.trim() || undefined,
        methodsParagraph,
        plotId: activePlotId,
        layoutId: activeLayoutId,
        pngDpi: 150,
      });
      triggerFileDownload(archive.filename, archive.bytes, 'application/zip');
      s.notify(`Downloaded ${archive.filename} (${archive.files.length} RO-Crate files)`);
    } catch (err) {
      s.notify(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPackingEln(false);
    }
  };

  const handleBenchlingDirectPublish = () => {
    if (s.strictOffline) {
      setBenchlingPublishMsg(
        'Strict Offline Mode is active. Outbound Benchling requests are blocked — use Copy Rich Entry or Download Benchling JSON.',
      );
      return;
    }
    if (!s.isDesktop) {
      setBenchlingPublishMsg(
        'Web mode blocks cross-origin Benchling API calls. Use Copy Rich Entry or Download Benchling JSON (REST API v2).',
      );
      return;
    }
    setBenchlingPublishMsg(
      'Benchling API v2 payload ready. Download Benchling JSON to submit via your lab Benchling connector or CLI.',
    );
  };

  const notionSubTabs: ReadonlyArray<{ id: NotionSubTabId; label: string; tip: string }> = [
    { id: 'markdown', label: 'Copy Markdown', tip: 'Copy formatted Notion Markdown with LaTeX statistics and Methods' },
    { id: 'embed', label: 'Live Embed', tip: 'Generate a self-contained interactive URL for Notion /embed' },
    { id: 'publish', label: 'Direct Publish', tip: 'Publish a page or structured database row via Notion API' },
    { id: 'import', label: 'Import from Notion', tip: 'Paste a Notion Markdown table or database JSON into SigCurve' },
  ];

  // Contextual Modal Footer
  const footer = (() => {
    if (elnTab === 'notion') {
      if (notionTab === 'markdown') {
        return (
          <>
            <button
              type="button"
              className="sc-btn"
              data-testid="notion-download-json"
              title="Download structured Notion API blocks payload as JSON"
              onClick={handleDownloadJson}
            >
              <Icon name="download" size={13} />
              <span>Download .notion.json</span>
            </button>
            <button
              type="button"
              className="sc-btn sc-btn-primary"
              data-testid="notion-copy-md"
              title="Copy Notion-ready Markdown report with LaTeX equations"
              onClick={async () => {
                await copyToClipboard(markdown);
                flashCopied('md');
                s.notify('Copied Notion Markdown + LaTeX');
              }}
            >
              <Icon name={copiedKey === 'md' ? 'check' : 'copy'} size={13} />
              <span>{copiedKey === 'md' ? 'Copied ✓' : 'Copy Markdown'}</span>
            </button>
          </>
        );
      }
      if (notionTab === 'embed') {
        return (
          <>
            <a
              href={embedUrl}
              target="_blank"
              rel="noreferrer"
              className="sc-btn"
              title="Open interactive frameless Notion embed in a new tab"
              style={{ textDecoration: 'none' }}
            >
              <Icon name="external-link" size={13} />
              <span>Preview Embed</span>
            </a>
            <button
              type="button"
              className="sc-btn sc-btn-primary"
              data-testid="notion-copy-embed"
              title="Copy self-contained URL to paste into Notion /embed"
              onClick={async () => {
                await copyToClipboard(embedUrl);
                flashCopied('embed');
                s.notify('Copied ?embed=notion live URL');
              }}
            >
              <Icon name={copiedKey === 'embed' ? 'check' : 'copy'} size={13} />
              <span>{copiedKey === 'embed' ? 'Copied ✓' : 'Copy Embed URL'}</span>
            </button>
          </>
        );
      }
      if (notionTab === 'publish') {
        return (
          <>
            <button
              type="button"
              className="sc-btn"
              title="Download Notion page or database row JSON payload"
              onClick={handleDownloadJson}
            >
              <Icon name="download" size={13} />
              <span>Download Payload JSON</span>
            </button>
            <button
              type="button"
              className="sc-btn sc-btn-primary"
              data-testid="notion-direct-publish-btn"
              title="Publish report and optional PNG figure directly to Notion"
              disabled={publishing}
              onClick={() => void handleDirectPublish()}
            >
              {publishing
                ? 'Publishing…'
                : targetType === 'databaseId'
                  ? 'Publish Database Row'
                  : 'Publish to Notion'}
            </button>
          </>
        );
      }
      return (
        <>
          <button type="button" className="sc-btn" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            data-testid="notion-import-btn"
            title="Create a live SigCurve data table and starter plot from pasted data"
            disabled={!importParsed.table}
            onClick={handleImportNotionTable}
          >
            <Icon name="table" size={13} />
            <span>Import as SigCurve Table</span>
          </button>
        </>
      );
    }

    if (elnTab === 'obsidian') {
      return (
        <>
          <button
            type="button"
            className="sc-btn"
            data-testid="obsidian-download-bundle"
            title="Download Obsidian Markdown note plus linked figure.svg"
            onClick={handleDownloadObsidianBundle}
          >
            <Icon name="download" size={13} />
            <span>Download Vault Bundle (.md + .svg)</span>
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            data-testid="obsidian-copy-md"
            title="Copy Obsidian Markdown with YAML frontmatter and wikilinks"
            onClick={async () => {
              if (!obsidianBundle) return;
              await copyToClipboard(obsidianBundle.markdown);
              flashCopied('obsidian');
              s.notify('Copied Obsidian Markdown + YAML frontmatter');
            }}
          >
            <Icon name={copiedKey === 'obsidian' ? 'check' : 'copy'} size={13} />
            <span>{copiedKey === 'obsidian' ? 'Copied ✓' : 'Copy Markdown'}</span>
          </button>
        </>
      );
    }

    if (elnTab === 'benchling') {
      return (
        <>
          <button
            type="button"
            className="sc-btn"
            data-testid="benchling-download-json"
            title="Download Benchling REST API v2 JSON payload"
            onClick={() => {
              if (!benchlingBundle) return;
              triggerFileDownload(
                benchlingBundle.jsonFilename,
                JSON.stringify(benchlingBundle.apiPayload, null, 2),
                'application/json;charset=utf-8',
              );
              s.notify(`Downloaded ${benchlingBundle.jsonFilename}`);
            }}
          >
            <Icon name="download" size={13} />
            <span>Download Benchling JSON</span>
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            data-testid="benchling-copy-html"
            title="Copy formatted rich HTML entry to paste into Benchling Notebook"
            onClick={async () => {
              if (!benchlingBundle) return;
              await copyRichHtml(benchlingBundle.html, markdown);
              flashCopied('benchling');
              s.notify('Copied rich Benchling entry');
            }}
          >
            <Icon name={copiedKey === 'benchling' ? 'check' : 'copy'} size={13} />
            <span>{copiedKey === 'benchling' ? 'Copied ✓' : 'Copy Rich Entry'}</span>
          </button>
        </>
      );
    }

    if (elnTab === 'elabftw') {
      return (
        <>
          <button
            type="button"
            className="sc-btn"
            data-testid="elabftw-download-json"
            title="Download eLabFTW experiment metadata as JSON"
            onClick={() => {
              if (!elabFtwBundle) return;
              triggerFileDownload(elabFtwBundle.filename, elabFtwBundle.json, 'application/json;charset=utf-8');
              s.notify(`Downloaded ${elabFtwBundle.filename}`);
            }}
          >
            <Icon name="download" size={13} />
            <span>Download eLabFTW JSON</span>
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            data-testid="elabftw-download-eln"
            title="Download standards-compliant .eln RO-Crate ZIP archive"
            disabled={packingEln}
            onClick={handleDownloadRoCrateEln}
          >
            <Icon name="download" size={13} />
            <span>{packingEln ? 'Packing .eln…' : 'Download .eln RO-Crate Archive'}</span>
          </button>
        </>
      );
    }

    if (elnTab === 'quarto') {
      const sourceText = notebookMode === 'qmd' ? (quartoDoc?.qmd ?? '') : (jupyterDoc?.json ?? '');
      const fileName =
        notebookMode === 'qmd'
          ? (quartoDoc?.filename ?? slugFilename(s.workspace.name, 'qmd'))
          : (jupyterDoc?.filename ?? slugFilename(s.workspace.name, 'ipynb'));
      const mimeType =
        notebookMode === 'qmd' ? 'text/markdown;charset=utf-8' : 'application/x-ipynb+json;charset=utf-8';
      return (
        <>
          <button
            type="button"
            className="sc-btn"
            data-testid="quarto-copy-btn"
            title="Copy executable notebook source code to clipboard"
            onClick={async () => {
              await copyToClipboard(sourceText);
              flashCopied('quarto');
              s.notify(`Copied ${notebookMode === 'qmd' ? 'Quarto .qmd' : 'Jupyter .ipynb'}`);
            }}
          >
            <Icon name={copiedKey === 'quarto' ? 'check' : 'copy'} size={13} />
            <span>{copiedKey === 'quarto' ? 'Copied ✓' : 'Copy Source'}</span>
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            data-testid="quarto-download-btn"
            title="Download reproducible notebook file with data and scripts"
            onClick={() => {
              triggerFileDownload(fileName, sourceText, mimeType);
              s.notify(`Downloaded ${fileName}`);
            }}
          >
            <Icon name="download" size={13} />
            <span>Download {notebookMode === 'qmd' ? '.qmd' : '.ipynb'}</span>
          </button>
        </>
      );
    }

    // Overleaf LaTeX
    return (
      <>
        <button
          type="button"
          className="sc-btn"
          data-testid="overleaf-download-tex"
          title="Download complete Overleaf-ready .tex manuscript snippet"
          onClick={() => {
            if (!latexDoc) return;
            triggerFileDownload(latexDoc.filename, latexDoc.fullTex, 'application/x-tex;charset=utf-8');
            s.notify(`Downloaded ${latexDoc.filename}`);
          }}
        >
          <Icon name="download" size={13} />
          <span>Download .tex</span>
        </button>
        <button
          type="button"
          className="sc-btn sc-btn-primary"
          data-testid="overleaf-copy-tex"
          title="Copy selected LaTeX snippet for Overleaf"
          onClick={async () => {
            await copyToClipboard(activeLatexSnippet);
            flashCopied('latex');
            s.notify('Copied Overleaf LaTeX snippet');
          }}
        >
          <Icon name={copiedKey === 'latex' ? 'check' : 'copy'} size={13} />
          <span>{copiedKey === 'latex' ? 'Copied ✓' : 'Copy LaTeX'}</span>
        </button>
      </>
    );
  })();

  return (
    <Modal
      id="notion-modal"
      title="ELN & Publication Hub"
      subtitle="Export figures, stats, methods, and scripts across 6 ELN & manuscript platforms"
      wide
      close={close}
      footer={footer}
    >
      {/* Top 6-Platform Segmented ELN Selector */}
      <div
        className="sc-subtabs"
        role="tablist"
        aria-label="ELN destination"
        data-testid="eln-provider-tabs"
        style={{ flexWrap: 'wrap', width: '100%' }}
      >
        {ELN_TABS.map((item) => {
          const active = elnTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`eln-tab-${item.id}`}
              title={item.tip}
              className={`sc-subtab ${active ? 'active' : ''}`}
              style={{ flex: '1 1 auto' }}
              onClick={() => setElnTab(item.id)}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {/* =====================================================================
          1. NOTION TAB (Copy Markdown | Live Embed | Direct Publish | Import)
         ===================================================================== */}
      {elnTab === 'notion' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="eln-panel-notion">
          <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div className="sc-subtabs" role="tablist" aria-label="Notion workflow">
              {notionSubTabs.map((t) => {
                const active = notionTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`notion-tab-${t.id}`}
                    title={t.tip}
                    className={`sc-subtab ${active ? 'active' : ''}`}
                    onClick={() => setNotionTab(t.id)}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>

            <span className="sc-badge sc-badge-fit sc-badge-pill">
              Markdown + LaTeX · Zero-Server Embed
            </span>
          </div>

          {/* Notion Sub-Tab 1: Copy Markdown */}
          {notionTab === 'markdown' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                  gap: 10,
                }}
              >
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                  <strong style={{ color: 'var(--ink)' }}>Report Title</strong>
                  <input className="sc-input" value={title} onChange={(e) => setTitle(e.target.value)} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                  <strong style={{ color: 'var(--ink)' }}>Experiment Notes</strong>
                  <input
                    className="sc-input"
                    placeholder="Optional assay context…"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </label>
              </div>

              <pre
                className="sc-code-pre"
                style={{ maxHeight: '38dvh', padding: 14, borderRadius: 7 }}
                data-testid="notion-markdown-preview"
              >
                {markdown}
              </pre>
            </div>
          )}

          {/* Notion Sub-Tab 2: Live Self-Contained Embed */}
          {notionTab === 'embed' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div
                className="sc-card"
                style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}
              >
                <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <div className="sc-row" style={{ gap: 8 }}>
                    <strong style={{ fontSize: 13, color: 'var(--ink)' }}>Interactive Embed URL</strong>
                    {usingPayloadEmbed ? (
                      <span className="sc-badge sc-badge-success sc-badge-pill">
                        Self-contained · {(encodedEmbed.byteLen / 1024).toFixed(1)} /{' '}
                        {Math.round(MAX_NOTION_EMBED_PAYLOAD_BYTES / 1024)} KB
                      </span>
                    ) : (
                      <span className="sc-badge sc-badge-fit sc-badge-pill">
                        Fixture URL · {s.theme} theme
                      </span>
                    )}
                  </div>

                  {s.activeFixtureId !== 'custom' && encodedEmbed.token && (
                    <label className="sc-row" style={{ gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={embedSelfContained}
                        onChange={(e) => setEmbedSelfContained(e.target.checked)}
                      />
                      <span>Embed custom payload</span>
                    </label>
                  )}
                </div>

                {encodedEmbed.error && (
                  <div className="sc-badge sc-badge-warn" style={{ whiteSpace: 'normal' }}>
                    Workspace exceeds 32 KB URL payload limit ({encodedEmbed.error}); using lightweight URL.
                  </div>
                )}

                <div
                  className="sc-spread"
                  style={{
                    padding: '9px 12px',
                    borderRadius: 6,
                    background: 'var(--panel)',
                    border: '1px solid var(--edge)',
                    gap: 10,
                  }}
                >
                  <code
                    className="sc-mono"
                    data-testid="notion-embed-url"
                    style={{
                      fontSize: 12,
                      color: 'var(--ink)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {embedUrl}
                  </code>
                  <button
                    type="button"
                    className="sc-btn sc-btn-sm"
                    title="Copy interactive Notion embed URL"
                    onClick={async () => {
                      await copyToClipboard(embedUrl);
                      flashCopied('embed');
                      s.notify('Copied ?embed=notion live URL');
                    }}
                  >
                    <Icon name={copiedKey === 'embed' ? 'check' : 'copy'} size={12} />
                    <span>{copiedKey === 'embed' ? 'Copied ✓' : 'Copy'}</span>
                  </button>
                </div>

                <span className="sc-helper-tip" style={{ fontSize: 11.5, color: 'var(--mute)' }}>
                  In Notion, type <code className="sc-mono">/embed</code> and paste — live figure with hover readout &amp; Methods, zero server.
                </span>
              </div>
            </div>
          )}

          {/* Notion Sub-Tab 3: Direct Publish (Page + Database Row) */}
          {notionTab === 'publish' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 8 }}>
                <strong style={{ fontSize: 13, color: 'var(--ink)' }}>Notion API Target</strong>
                {s.isDesktop ? (
                  <label className="sc-row" style={{ gap: 6, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={!s.strictOffline}
                      onChange={(e) => void s.toggleStrictOffline(!e.target.checked)}
                    />
                    <span>{s.strictOffline ? 'Strict Offline (blocked)' : 'Allow api.notion.com proxy'}</span>
                  </label>
                ) : (
                  <span className="sc-badge">Web Mode · Use Desktop App or CLI</span>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, 155px) minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
                <select
                  className="sc-select"
                  aria-label="Notion target type"
                  data-testid="notion-target-type"
                  value={targetType}
                  onChange={(e) => setTargetType(e.target.value as typeof targetType)}
                >
                  <option value="parentPageId">Parent Page</option>
                  <option value="databaseId">Database Row</option>
                  <option value="appendToPageId">Append to Page</option>
                </select>
                <input
                  className="sc-input sc-mono"
                  placeholder="32-char Page or DB ID"
                  value={targetId}
                  onChange={(e) => setTargetId(e.target.value)}
                />
                <input
                  type="password"
                  className="sc-input sc-mono"
                  placeholder="Token (ntn_… / secret_…)"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
              </div>

              <div className="sc-row" style={{ gap: 16, flexWrap: 'wrap' }}>
                <label className="sc-row" style={{ gap: 6, fontSize: 12, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={includePng}
                    onChange={(e) => setIncludePng(e.target.checked)}
                  />
                  <span>Attach rendered PNG figure</span>
                </label>
                {targetType === 'databaseId' && (
                  <label className="sc-row" style={{ gap: 6, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={includeCodeToggles}
                      onChange={(e) => setIncludeCodeToggles(e.target.checked)}
                    />
                    <span>Include collapsible R &amp; Python code toggles</span>
                  </label>
                )}
              </div>

              {/* Structured Database Row Properties Preview */}
              {targetType === 'databaseId' && dbRowPreview && (
                <div
                  className="sc-card"
                  data-testid="notion-db-properties-preview"
                  style={{ overflow: 'hidden' }}
                >
                  <div className="sc-card-head">
                    <span className="sc-card-title">Database Row Properties Preview</span>
                    <span className="sc-badge sc-badge-fit">{dbRowPreview.totalBlocks} blocks</span>
                  </div>
                  <div
                    className="sc-card-body"
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                      gap: 8,
                    }}
                  >
                    {[
                      { label: 'Name', value: dbRowPreview.propertiesPreview.name },
                      { label: 'Assay Type', value: dbRowPreview.propertiesPreview.assayType },
                      { label: 'Headline Metric', value: dbRowPreview.propertiesPreview.headlineMetric },
                      {
                        label: 'Primary p-value',
                        value:
                          dbRowPreview.propertiesPreview.primaryPValue !== null
                            ? fmtP(dbRowPreview.propertiesPreview.primaryPValue)
                            : 'N/A',
                      },
                      { label: 'Sample Size (n)', value: String(dbRowPreview.propertiesPreview.sampleSize) },
                      {
                        label: 'Integrity / Assumptions',
                        value: dbRowPreview.propertiesPreview.integrityAssumptions,
                      },
                      { label: 'Software', value: dbRowPreview.propertiesPreview.software },
                      { label: 'Date', value: dbRowPreview.propertiesPreview.date },
                    ].map((prop) => (
                      <div
                        key={prop.label}
                        title={`${prop.label}: ${prop.value}`}
                        style={{
                          padding: '6px 9px',
                          borderRadius: 6,
                          background: 'var(--panel)',
                          border: '1px solid var(--line)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 2,
                          minWidth: 0,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 600,
                            letterSpacing: '0.03em',
                            textTransform: 'uppercase',
                            color: 'var(--mute)',
                          }}
                        >
                          {prop.label}
                        </span>
                        <span
                          className="sc-mono"
                          style={{
                            fontSize: 11.5,
                            fontWeight: 500,
                            color: 'var(--ink)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {prop.value}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {publishResult && <div className="sc-badge sc-badge-success">{publishResult}</div>}
              {publishError && (
                <div className="sc-badge sc-badge-warn" style={{ whiteSpace: 'normal' }}>
                  {publishError}
                </div>
              )}

              {/* Compact CLI One-Liner */}
              <div
                className="sc-spread"
                style={{
                  padding: '8px 10px',
                  borderRadius: 6,
                  background: 'var(--panel)',
                  border: '1px solid var(--edge)',
                  gap: 8,
                }}
              >
                <code
                  className="sc-mono"
                  style={{
                    fontSize: 11,
                    color: 'var(--mute)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {cliCmd}
                </code>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  title="Copy sigcurve CLI command to publish from terminal"
                  onClick={async () => {
                    await copyToClipboard(cliCmd);
                    flashCopied('cli');
                    s.notify('Copied Notion CLI command');
                  }}
                >
                  <Icon name={copiedKey === 'cli' ? 'check' : 'copy'} size={12} />
                  <span>{copiedKey === 'cli' ? 'Copied ✓' : 'CLI'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Notion Sub-Tab 4: Import from Notion */}
          {notionTab === 'import' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 8 }}>
                <strong style={{ fontSize: 12.5, color: 'var(--ink)' }}>
                  Paste Notion Markdown Table or Database Query JSON
                </strong>
                <div className="sc-row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="sc-chip"
                    data-testid="notion-import-sample-md"
                    title="Fill sample Notion Markdown pipe table to preview import"
                    onClick={() => {
                      setImportRaw(SAMPLE_NOTION_PIPE_TABLE);
                      if (!importName) setImportName('Notion Dose-Response');
                    }}
                  >
                    Sample Pipe Table
                  </button>
                  <button
                    type="button"
                    className="sc-chip"
                    data-testid="notion-import-sample-json"
                    title="Fill sample Notion Database JSON response to preview import"
                    onClick={() => {
                      setImportRaw(SAMPLE_NOTION_DB_JSON);
                      if (!importName) setImportName('Notion Assay DB');
                    }}
                  >
                    Sample DB JSON
                  </button>
                </div>
              </div>

              <input
                className="sc-input"
                placeholder="Optional table name (e.g. Dose-Response Plate 4)"
                value={importName}
                onChange={(e) => setImportName(e.target.value)}
              />

              <textarea
                className="sc-textarea sc-mono"
                data-testid="notion-import-input"
                rows={7}
                placeholder={'| Dose | Rep 1 | Rep 2 |\n| --- | --- | --- |\n| -9 | 98 | 97 |'}
                value={importRaw}
                onChange={(e) => setImportRaw(e.target.value)}
                style={{ fontSize: 12 }}
              />

              {importParsed.error && (
                <div className="sc-badge sc-badge-warn" style={{ whiteSpace: 'normal' }}>
                  {importParsed.error}
                </div>
              )}

              {importParsed.table && (
                <div
                  className="sc-card"
                  data-testid="notion-import-preview"
                  style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}
                >
                  {(() => {
                    const summary = summarizeImportedTable(importParsed.table);
                    return (
                      <>
                        <div className="sc-spread">
                          <div className="sc-row" style={{ gap: 8 }}>
                            <span className="sc-badge sc-badge-success">Ready to import</span>
                            <strong style={{ fontSize: 12.5, color: 'var(--ink)' }}>
                              {importParsed.table.name}
                            </strong>
                          </div>
                          <span className="sc-badge sc-badge-fit sc-mono">
                            {importParsed.table.kind} · {summary.rows} rows · {summary.cols.length} cols
                          </span>
                        </div>
                        <div className="sc-row" style={{ flexWrap: 'wrap', gap: 5 }}>
                          {summary.cols.map((col, idx) => (
                            <span key={idx} className="sc-badge">
                              {col}
                            </span>
                          ))}
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          2. OBSIDIAN TAB
         ===================================================================== */}
      {elnTab === 'obsidian' && obsidianBundle && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="eln-panel-obsidian">
          <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="sc-row" style={{ flexWrap: 'wrap', gap: 6 }}>
              <span className="sc-badge sc-badge-fit">{obsidianBundle.frontmatter.assay}</span>
              <span className="sc-badge sc-mono">n = {obsidianBundle.frontmatter.n}</span>
              {obsidianBundle.frontmatter.p_value !== null && (
                <span className="sc-badge sc-mono">p = {fmtP(obsidianBundle.frontmatter.p_value)}</span>
              )}
              <span
                className={`sc-badge ${obsidianBundle.frontmatter.verified ? 'sc-badge-success' : 'sc-badge-warn'}`}
              >
                {obsidianBundle.frontmatter.verified ? 'Verified' : 'Check Guardrails'}
              </span>
            </div>
            <span className="sc-badge sc-mono">![[figure.svg]]</span>
          </div>

          <pre
            className="sc-code-pre"
            data-testid="obsidian-preview"
            style={{ maxHeight: '42dvh', padding: 14, borderRadius: 7 }}
          >
            {obsidianBundle.markdown}
          </pre>
        </div>
      )}

      {/* =====================================================================
          3. BENCHLING TAB
         ===================================================================== */}
      {elnTab === 'benchling' && benchlingBundle && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="eln-panel-benchling">
          <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="sc-subtabs" role="tablist" aria-label="Benchling preview mode">
              {(
                [
                  { id: 'preview', label: 'Rich Entry Preview' },
                  { id: 'html', label: 'HTML5 Source' },
                  { id: 'json', label: 'REST API v2 JSON' },
                ] as const
              ).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  role="tab"
                  aria-selected={benchlingView === v.id}
                  className={`sc-subtab ${benchlingView === v.id ? 'active' : ''}`}
                  onClick={() => setBenchlingView(v.id)}
                >
                  {v.label}
                </button>
              ))}
            </div>

            <div className="sc-row" style={{ gap: 6 }}>
              <input
                className="sc-input sc-mono"
                style={{ width: 150 }}
                placeholder="Folder ID (optional)"
                value={benchlingFolderId}
                onChange={(e) => setBenchlingFolderId(e.target.value)}
              />
              <button
                type="button"
                className="sc-btn sc-btn-sm"
                data-testid="benchling-direct-publish-btn"
                title="Check Benchling desktop publish readiness or offline guardrail"
                onClick={handleBenchlingDirectPublish}
              >
                {s.strictOffline ? 'Offline Guarded' : 'Desktop Publish'}
              </button>
            </div>
          </div>

          {benchlingPublishMsg && (
            <div className="sc-badge sc-badge-warn" style={{ whiteSpace: 'normal' }}>
              {benchlingPublishMsg}
            </div>
          )}

          {benchlingView === 'preview' ? (
            <iframe
              title="Benchling Notebook Entry Preview"
              data-testid="benchling-preview"
              sandbox=""
              srcDoc={benchlingBundle.html}
              style={{
                width: '100%',
                height: '40dvh',
                border: '1px solid var(--edge)',
                borderRadius: 7,
                background: '#ffffff',
              }}
            />
          ) : (
            <pre
              className="sc-code-pre"
              data-testid="benchling-preview"
              style={{ maxHeight: '40dvh', padding: 14, borderRadius: 7 }}
            >
              {benchlingView === 'html'
                ? benchlingBundle.html
                : JSON.stringify(benchlingBundle.apiPayload, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* =====================================================================
          4. eLabFTW / .eln RO-Crate TAB
         ===================================================================== */}
      {elnTab === 'elabftw' && elabFtwBundle && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="eln-panel-elabftw">
          <div className="sc-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div className="sc-row" style={{ gap: 8 }}>
                <strong style={{ fontSize: 13, color: 'var(--ink)' }}>
                  Open-Standard .eln RO-Crate 1.1 Archive
                </strong>
                <span className="sc-badge sc-badge-success">8 files · ZIP</span>
              </div>
              <div className="sc-row" style={{ flexWrap: 'wrap', gap: 4 }}>
                {RO_CRATE_PLATFORMS.map((p) => (
                  <span key={p} className="sc-badge sc-badge-pill">
                    {p}
                  </span>
                ))}
              </div>
            </div>

            <div className="sc-row" style={{ flexWrap: 'wrap', gap: 6 }}>
              {RO_CRATE_FILES.map((file) => (
                <span key={file} className="sc-badge sc-mono">
                  {file}
                </span>
              ))}
            </div>
          </div>

          <pre
            className="sc-code-pre"
            data-testid="elabftw-json-preview"
            style={{ maxHeight: '30dvh', padding: 14, borderRadius: 7 }}
          >
            {elabFtwBundle.json}
          </pre>
        </div>
      )}

      {/* =====================================================================
          5. QUARTO / JUPYTER TAB
         ===================================================================== */}
      {elnTab === 'quarto' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="eln-panel-quarto">
          <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="sc-subtabs" role="tablist" aria-label="Notebook format">
              <button
                type="button"
                role="tab"
                aria-selected={notebookMode === 'qmd'}
                data-testid="quarto-mode-qmd"
                className={`sc-subtab ${notebookMode === 'qmd' ? 'active' : ''}`}
                onClick={() => setNotebookMode('qmd')}
              >
                Quarto (.qmd)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={notebookMode === 'ipynb'}
                data-testid="quarto-mode-ipynb"
                className={`sc-subtab ${notebookMode === 'ipynb' ? 'active' : ''}`}
                onClick={() => setNotebookMode('ipynb')}
              >
                Jupyter (.ipynb)
              </button>
            </div>

            {notebookMode === 'qmd' ? (
              <div className="sc-row" style={{ gap: 5 }}>
                {(['python', 'r', 'both'] as const).map((eng) => (
                  <button
                    key={eng}
                    type="button"
                    className={`sc-chip ${quartoEngine === eng ? 'active' : ''}`}
                    onClick={() => setQuartoEngine(eng)}
                  >
                    {eng === 'python' ? 'Python' : eng === 'r' ? 'R' : 'R + Python'}
                  </button>
                ))}
              </div>
            ) : (
              <span className="sc-badge sc-badge-fit sc-mono">
                nbformat 4.5 · {jupyterDoc?.notebook.cells.length ?? 0} cells
              </span>
            )}
          </div>

          <pre
            className="sc-code-pre"
            data-testid="quarto-preview"
            style={{ maxHeight: '42dvh', padding: 14, borderRadius: 7 }}
          >
            {notebookMode === 'qmd' ? quartoDoc?.qmd : jupyterDoc?.json}
          </pre>
        </div>
      )}

      {/* =====================================================================
          6. OVERLEAF LaTeX TAB
         ===================================================================== */}
      {elnTab === 'overleaf' && latexDoc && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="eln-panel-overleaf">
          <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div className="sc-subtabs" role="tablist" aria-label="LaTeX section">
              {(
                [
                  { id: 'full', label: 'Full .tex' },
                  { id: 'table', label: 'Booktabs Table' },
                  { id: 'figure', label: '\\begin{figure}' },
                  { id: 'methods', label: 'Methods' },
                ] as const
              ).map((sec) => (
                <button
                  key={sec.id}
                  type="button"
                  role="tab"
                  aria-selected={latexView === sec.id}
                  className={`sc-subtab ${latexView === sec.id ? 'active' : ''}`}
                  onClick={() => setLatexView(sec.id)}
                >
                  {sec.label}
                </button>
              ))}
            </div>

            <span className="sc-badge sc-badge-fit sc-mono">booktabs · physical mm</span>
          </div>

          <pre
            className="sc-code-pre"
            data-testid="overleaf-preview"
            style={{ maxHeight: '42dvh', padding: 14, borderRadius: 7 }}
          >
            {activeLatexSnippet}
          </pre>
        </div>
      )}
    </Modal>
  );
}
