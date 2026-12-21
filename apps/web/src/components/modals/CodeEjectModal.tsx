import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ejectToPythonScript,
  ejectToRScript,
  exportReproducibleCodeBundle,
  exportTidyDataFrameSnippet,
  generateCliBatchSnippet,
} from '@sigcurve/stat-data';
import { slugFilename, triggerFileDownload } from '../../store/importers';
import { useStudio } from '../../store/workspaceStore';
import { copyToClipboard, Icon, Modal } from '../UI';

type CodeStudioTab = 'r' | 'python' | 'cli' | 'bundle';

const TABS: ReadonlyArray<{
  id: CodeStudioTab;
  label: string;
  testId: string;
  tip: string;
}> = [
  {
    id: 'r',
    label: 'R (ggplot2)',
    testId: 'eject-tab-r',
    tip: 'Standalone ggplot2 and ggprism R script with exact mm dimensions',
  },
  {
    id: 'python',
    label: 'Python (scipy)',
    testId: 'eject-tab-python',
    tip: 'Standalone numpy, pandas, scipy, and matplotlib Python script',
  },
  {
    id: 'cli',
    label: 'CLI / Batch',
    testId: 'eject-tab-cli',
    tip: 'Headless sigcurve CLI and Snakemake pipeline commands for batch plates',
  },
  {
    id: 'bundle',
    label: 'Repro .zip',
    testId: 'eject-tab-bundle',
    tip: 'Self-contained ZIP bundle with data, R/Python scripts, SVG, and methods',
  },
];

const KEYWORDS_BY_TAB: Readonly<Record<CodeStudioTab, ReadonlySet<string>>> = {
  r: new Set([
    'library',
    'requireNamespace',
    'if',
    'else',
    'for',
    'in',
    'function',
    'return',
    'TRUE',
    'FALSE',
    'NULL',
    'NA',
    'NA_real_',
    'Inf',
  ]),
  python: new Set([
    'import',
    'from',
    'as',
    'def',
    'return',
    'for',
    'in',
    'if',
    'elif',
    'else',
    'with',
    'try',
    'except',
    'continue',
    'break',
    'pass',
    'and',
    'or',
    'not',
    'is',
    'None',
    'True',
    'False',
    'lambda',
  ]),
  cli: new Set([
    'set',
    'echo',
    'for',
    'do',
    'done',
    'if',
    'then',
    'fi',
    'export',
    'rule',
    'input',
    'output',
    'shell',
    'sigcurve',
    'chmod',
  ]),
  bundle: new Set(['Rscript', 'python3', 'sigcurve', 'chmod']),
};

const TOKEN_RE =
  /(#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_.]*\b(?=\s*\())|(\b[A-Za-z_][A-Za-z0-9_.]*\b)/g;

/**
 * Pure-TS lightweight syntax highlighter using Studio's `.sc-tok-*` CSS classes.
 * Preserves exact character-for-character textContent for accessibility, copy, and tests.
 */
function highlightCode(source: string, tab: CodeStudioTab): ReactNode[] {
  const kwSet = KEYWORDS_BY_TAB[tab];
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;

  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(source)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(source.slice(lastIndex, match.index));
    }
    const [full, comment, str, num, fnIdent, ident] = match;
    if (comment) {
      nodes.push(
        <span key={key++} className="sc-tok-cm">
          {comment}
        </span>,
      );
    } else if (str) {
      nodes.push(
        <span key={key++} className="sc-tok-str">
          {str}
        </span>,
      );
    } else if (num) {
      nodes.push(
        <span key={key++} className="sc-tok-num">
          {num}
        </span>,
      );
    } else if (fnIdent) {
      nodes.push(
        <span key={key++} className={kwSet.has(fnIdent) ? 'sc-tok-kw' : 'sc-tok-fn'}>
          {fnIdent}
        </span>,
      );
    } else if (ident && kwSet.has(ident)) {
      nodes.push(
        <span key={key++} className="sc-tok-kw">
          {ident}
        </span>,
      );
    } else {
      nodes.push(full);
    }
    lastIndex = match.index + full.length;
  }

  if (lastIndex < source.length) {
    nodes.push(source.slice(lastIndex));
  }
  return nodes;
}

const BUNDLE_FILE_ROLES: Readonly<Record<string, string>> = {
  'data.csv': 'Tidy long-format dataset',
  'analysis.R': 'ggplot2 / ggprism R script',
  'analysis.py': 'scipy / matplotlib script',
  'results.json': 'Canonical results & SHA-256 digests',
  'verify_repro.py': 'One-command checksum + parity verifier',
  'requirements.txt': 'Minimum Python package versions',
  'SHA256SUMS.txt': 'Cryptographic SHA-256 manifest',
  'figure.svg': 'Publication vector figure + metadata',
  'methods.txt': 'Manuscript Methods & AI disclosure',
  'run_batch.sh': 'CLI batch & Snakemake',
  'README_REPRODUCE.md': 'Reproduction & verification guide',
  'workspace.sigcurve.json': 'Lossless project template',
};

function formatKb(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

export function CodeEjectModal({ close }: { close: () => void }) {
  const s = useStudio();
  const [tab, setTab] = useState<CodeStudioTab>('r');
  const [copied, setCopied] = useState(false);
  const [copiedDf, setCopiedDf] = useState(false);

  const sourceId = s.activeTable?.id ?? s.activePlot?.sourceId ?? s.activeAnalysis?.sourceId ?? s.activeTransform?.id;
  const plot = s.activePlot ?? (sourceId
    ? s.workspace.plots.find((p) => p.sourceId === sourceId)
    : s.workspace.plots[0]);
  const plotId = plot?.id;
  const analysisId = s.activeAnalysis?.id;
  const selectedId = sourceId ?? plot?.sourceId;
  const activeTable = selectedId
    ? s.resolvedTables[selectedId] ?? s.workspace.tables.find((t) => t.id === selectedId)
    : s.workspace.tables[0];
  const tableId = selectedId ?? activeTable?.id;
  const widthMm = Math.round(plot?.widthMm ?? 89);

  // Lazy bundle synthesis only when inspecting the Repro .zip tab
  const bundlePreview = useMemo(() => {
    if (tab !== 'bundle') return null;
    try {
      return exportReproducibleCodeBundle(s.workspace, { plotId, analysisId, tableId });
    } catch {
      return null;
    }
  }, [tab, s.workspace, plotId, analysisId, tableId]);

  const scriptWorkspace = useMemo(
    () => ({
      ...s.workspace,
      computedSnapshot: s.snapshotFresh ? s.snapshot : undefined,
    }),
    [s.workspace, s.snapshot, s.snapshotFresh],
  );

  const code = useMemo(() => {
    try {
      if (tab === 'r') {
        return ejectToRScript(scriptWorkspace, { plotId, analysisId, tableId });
      }
      if (tab === 'python') {
        return ejectToPythonScript(scriptWorkspace, { plotId, analysisId, tableId });
      }
      if (tab === 'cli') {
        return generateCliBatchSnippet(s.workspace, {
          figureFormat: 'svg',
          includeSnakemake: true,
        });
      }
      const files = bundlePreview?.files ?? [
        'data.csv',
        'analysis.R',
        'analysis.py',
        'results.json',
        'verify_repro.py',
        'requirements.txt',
        'SHA256SUMS.txt',
        'figure.svg',
        'methods.txt',
        'run_batch.sh',
        'README_REPRODUCE.md',
        'workspace.sigcurve.json',
      ];
      const summary = bundlePreview?.summary;
      return [
        `# Reproducible Code Bundle — ${s.workspace.name}`,
        `# Archive: ${bundlePreview?.filename ?? slugFilename(s.workspace.name, 'repro-bundle.zip')}`,
        ...(summary
          ? [
              `# Table: ${summary.tableName} (${summary.tableKind}) | Reviewer #2: ${summary.reviewerScore}/100 (Grade ${summary.reviewerGrade}) | Size: ${formatKb(summary.byteLength)}`,
              `# Engine v${summary.engineVersion} | Data SHA-256: ${summary.rawDataSha256.slice(0, 16)}... | Lock: ${summary.lockStatus}`,
            ]
          : []),
        '',
        '# Included files:',
        ...files.map((f) => `#   - ${f.padEnd(24)} ${BUNDLE_FILE_ROLES[f] ?? 'Bundle artifact'}`),
        '',
        '# 1. Verify SHA-256 checksums & Python numerical parity in one command:',
        'python3 verify_repro.py',
        '',
        '# 2. Reproduce figure in R (ggplot2 + ggprism):',
        'Rscript analysis.R figure_r.pdf',
        '',
        '# 3. Reproduce figure in Python (numpy + scipy + matplotlib):',
        'python3 analysis.py figure_py.svg',
        '',
        '# 4. Run multi-plate batch pipeline via SigCurve CLI:',
        'chmod +x run_batch.sh',
        './run_batch.sh plates/*.csv',
      ].join('\n');
    } catch (err) {
      return `# Unable to generate script: ${err instanceof Error ? err.message : String(err)}`;
    }
  }, [tab, scriptWorkspace, s.workspace, plotId, analysisId, tableId, bundlePreview]);

  const highlightedCode = useMemo(() => highlightCode(code, tab), [code, tab]);

  const activeTabIndex = TABS.findIndex((t) => t.id === tab);
  const segStyle = {
    '--seg-index': activeTabIndex >= 0 ? activeTabIndex : 0,
    '--seg-count': TABS.length,
  } as CSSProperties;

  const dfLang: 'r' | 'python' = tab === 'python' ? 'python' : 'r';
  const ext = tab === 'r' ? 'R' : tab === 'python' ? 'py' : 'sh';

  const handleCopyCode = async () => {
    const ok = await copyToClipboard(code);
    if (!ok) {
      s.notify('Clipboard copy blocked — please copy the code manually');
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
    const label =
      tab === 'r'
        ? 'R script'
        : tab === 'python'
          ? 'Python script'
          : tab === 'cli'
            ? 'CLI / Snakemake snippet'
            : 'reproduction commands';
    s.notify(`Copied reproducible ${label}`);
  };

  const handleCopyTidyDf = async () => {
    if (!activeTable) {
      s.notify('No active data table to export');
      return;
    }
    try {
      const snippet = exportTidyDataFrameSnippet(activeTable, dfLang);
      const ok = await copyToClipboard(snippet);
      if (!ok) {
        s.notify('Clipboard copy blocked — please copy the DataFrame manually');
        return;
      }
      setCopiedDf(true);
      window.setTimeout(() => setCopiedDf(false), 1800);
      s.notify(
        dfLang === 'r'
          ? 'Copied tidy R tibble() data frame'
          : 'Copied tidy pandas DataFrame snippet',
      );
    } catch (err) {
      s.notify(`Could not export DataFrame: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDownloadBundle = () => {
    try {
      const bundle =
        bundlePreview ?? exportReproducibleCodeBundle(s.workspace, { plotId, analysisId, tableId });
      triggerFileDownload(bundle.filename, bundle.bytes, bundle.mimeType);
      s.notify(
        `Downloaded ${bundle.filename} (${bundle.summary.fileCount} files · ${formatKb(bundle.summary.byteLength)})`,
      );
    } catch (err) {
      s.notify(`Bundle export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <Modal
      id="code-eject-modal"
      title="Live Code Studio"
      wide
      close={close}
      footer={
        <>
          <button
            type="button"
            className="sc-btn"
            data-testid="eject-copy-df"
            disabled={!activeTable}
            title={
              dfLang === 'r'
                ? 'Copy inline R tibble() data frame with exclusions applied'
                : 'Copy inline pandas DataFrame snippet with exclusions applied'
            }
            onClick={() => void handleCopyTidyDf()}
          >
            <Icon name={copiedDf ? 'check' : 'table'} size={13} />
            <span>{copiedDf ? 'Copied DataFrame ✓' : 'Copy Tidy DataFrame'}</span>
          </button>

          <button
            type="button"
            className="sc-btn"
            data-testid="eject-copy-btn"
            title="Copy the active reproducible script or commands to clipboard"
            onClick={() => void handleCopyCode()}
          >
            <Icon name={copied ? 'check' : 'copy'} size={13} />
            <span>{copied ? 'Copied ✓' : tab === 'bundle' ? 'Copy Guide' : 'Copy Script'}</span>
          </button>

          {tab !== 'bundle' && (
            <button
              type="button"
              className="sc-btn sc-btn-primary"
              data-testid="eject-download-btn"
              title={`Download standalone reproducible .${ext} script file`}
              onClick={() => {
                triggerFileDownload(
                  slugFilename(s.workspace.name, ext),
                  code,
                  'text/plain;charset=utf-8',
                );
                s.notify(`Downloaded .${ext} script`);
              }}
            >
              <Icon name="download" size={13} />
              <span>Download .{ext}</span>
            </button>
          )}

          <button
            type="button"
            className={`sc-btn ${tab === 'bundle' ? 'sc-btn-primary' : ''}`}
            data-testid="eject-download-bundle"
            title="Download reproducible ZIP with CSV, R/Python scripts, SVG, and methods"
            onClick={handleDownloadBundle}
          >
            <Icon name="download" size={13} />
            <span>Download Reproducible .zip</span>
          </button>
        </>
      }
    >
      <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 10 }}>
        {/* Crisp 4-Mode Segmented Code Studio Tabs with sliding indicator */}
        <div
          className="sc-subtabs"
          role="tablist"
          aria-label="Code export mode"
          data-active-index={activeTabIndex}
          style={segStyle}
        >
          {TABS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`sc-subtab ${active ? 'active' : ''}`}
                data-testid={item.testId}
                title={item.tip}
                onClick={() => {
                  setTab(item.id);
                  setCopied(false);
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <span className="sc-badge sc-badge-fit sc-badge-pill">
          {tab === 'bundle' && bundlePreview
            ? `${bundlePreview.summary.fileCount} files · ${formatKb(bundlePreview.summary.byteLength)} · Grade ${bundlePreview.summary.reviewerGrade}`
            : tab === 'cli'
              ? 'Headless CLI · Snakemake ready'
              : `Self-contained · Exact ${widthMm} mm dimensions`}
        </span>
      </div>

      {tab === 'bundle' && bundlePreview && (
        <div
          data-testid="eject-bundle-manifest"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
            padding: '8px 10px',
            borderRadius: 7,
            border: '1px solid var(--edge)',
            background: 'var(--panel)',
          }}
        >
          {bundlePreview.files.map((filename) => (
            <span
              key={filename}
              className="sc-badge sc-mono"
              title={BUNDLE_FILE_ROLES[filename] ?? 'Included bundle artifact'}
              style={{ fontSize: 11 }}
            >
              {filename}
            </span>
          ))}
        </div>
      )}

      <pre
        className="sc-code-pre sc-code-viewer"
        data-testid="eject-code-preview"
        style={{ padding: 16, borderRadius: 7, maxHeight: '50dvh', lineHeight: '19px' }}
      >
        <code>{highlightedCode}</code>
      </pre>
    </Modal>
  );
}
