/**
 * Multi-ELN Publication & Archival Exporter Suite (`@sigcurve/stat-data`).
 *
 * Pure TypeScript (zero DOM, zero Node builtins; `fflate` for ZIP RO-Crate packing).
 * Supports every major academic, biotech, and computational ELN ecosystem:
 * - **Obsidian (`exportObsidianBundle`)**: Vault-ready Markdown + YAML frontmatter + `![[figure.svg]]` / `![[figure.png]]` wikilinks + `> [!summary]` / `> [!methods]` callouts + `[[@Related]]` links + attachment map
 * - **Benchling (`exportBenchlingEntry`)**: Clean HTML5 Notebook entry (inline SVG + tables + methods) + Benchling REST API v2 Entry JSON payload
 * - **eLabFTW (`exportElabFtwExperiment`)**: Native eLabFTW Experiment JSON with `extra_fields` metadata schema
 * - **Open `.eln` RO-Crate 1.1 (`exportRoCrateElnArchive`)**: Consortium-standard `.eln` ZIP archive (`ro-crate-metadata.json`, `index.html`, `workspace.sigcurve.json`, `figure.svg`, `figure.png`, `reproduce.R`, `reproduce.py`, `methods.txt`) compatible with eLabFTW, RSpace, Labfolder, Chemotion, OpenBIS, and Kadi4Mat
 * - **Quarto (`exportQuartoDocument`)**: Runnable `.qmd` R / Python scientific manuscript
 * - **Jupyter (`exportJupyterNotebook`)**: Standards-compliant nbformat 4.5 `.ipynb` notebook
 * - **Overleaf LaTeX (`exportOverleafLatex`)**: Publication `booktabs` table + `\begin{figure}` + methods `.tex`
 * - **Unified Dispatcher (`exportElnPackage`)** + `ELN_FORMAT_CATALOG`
 */

import { strToU8, zipSync, type Zippable } from 'fflate';
import {
  buildLayoutScene,
  buildPlotScene,
  createEmptySceneDocument,
  getOrCreateLayer,
  type AnalysisResult,
  type SceneDocument,
} from '@sigcurve/stat-core';
import {
  countActiveExclusions,
  type DataTable,
  type NonlinearRegressionResult,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core/schema';
import { serializeWorkspace } from '../codecs/workspace.js';
import { ejectToRScript } from './eject-r.js';
import { ejectToPythonScript } from './eject-python.js';
import { exportSceneToPng } from './raster.js';
import { exportSceneToSvg } from './svg.js';
import {
  buildNotionDatabaseRowPayload,
  exportNotionMarkdown,
  extractWorkspaceExperimentSummary,
  type NotionDatabaseRowPayloadResult,
  type WorkspaceExperimentSummary,
} from './notion.js';

export type NormalizedElnFormat =
  | 'notion'
  | 'obsidian'
  | 'benchling'
  | 'elabftw'
  | 'ro-crate-eln'
  | 'quarto'
  | 'jupyter'
  | 'latex';

export type ElnFormat = NormalizedElnFormat | 'ro-crate';

export interface ElnFormatCatalogEntry {
  id: NormalizedElnFormat;
  aliases: readonly string[];
  name: string;
  extension: string;
  mimeType: string;
  binary: boolean;
  description: string;
  compatiblePlatforms: readonly string[];
}

export const ELN_FORMAT_CATALOG: readonly ElnFormatCatalogEntry[] = [
  {
    id: 'notion',
    aliases: ['notion'],
    name: 'Notion ELN',
    extension: '.md',
    mimeType: 'text/markdown',
    binary: false,
    description:
      'Notion-pasteable Markdown + LaTeX equations, Database Row JSON payload, and self-contained live embed URLs.',
    compatiblePlatforms: ['Notion'],
  },
  {
    id: 'obsidian',
    aliases: ['obsidian'],
    name: 'Obsidian Vault Bundle',
    extension: '.md',
    mimeType: 'text/markdown',
    binary: false,
    description:
      'Vault-ready Markdown with YAML frontmatter, ![[figure.svg]] / ![[figure.png]] wikilinks, callouts, [[@Related]] links, and attachments.',
    compatiblePlatforms: ['Obsidian', 'Logseq', 'Foam'],
  },
  {
    id: 'benchling',
    aliases: ['benchling'],
    name: 'Benchling Notebook Entry',
    extension: '.benchling.html',
    mimeType: 'text/html',
    binary: false,
    description:
      'Clean Benchling HTML5 Notebook entry with inline vector SVG figure, statistical tables, methods block, and Benchling REST API v2 Entry JSON.',
    compatiblePlatforms: ['Benchling'],
  },
  {
    id: 'elabftw',
    aliases: ['elabftw'],
    name: 'eLabFTW Experiment JSON',
    extension: '.elabftw.json',
    mimeType: 'application/json',
    binary: false,
    description:
      'Native eLabFTW Experiment JSON payload with HTML5 body, tags, and structured extra_fields scientific metadata.',
    compatiblePlatforms: ['eLabFTW'],
  },
  {
    id: 'ro-crate-eln',
    aliases: ['ro-crate-eln', 'ro-crate', 'eln'],
    name: 'RO-Crate 1.1 Open .eln Archive',
    extension: '.eln',
    mimeType: 'application/zip',
    binary: true,
    description:
      'Consortium-standard .eln RO-Crate 1.1 ZIP archive containing ro-crate-metadata.json, index.html, workspace.sigcurve.json, figure.svg, figure.png, reproduce.R, reproduce.py, and methods.txt.',
    compatiblePlatforms: ['eLabFTW', 'RSpace', 'Labfolder', 'Chemotion', 'OpenBIS', 'Kadi4Mat'],
  },
  {
    id: 'quarto',
    aliases: ['quarto', 'qmd'],
    name: 'Quarto Manuscript (.qmd)',
    extension: '.qmd',
    mimeType: 'text/markdown',
    binary: false,
    description:
      'Runnable Quarto scientific manuscript with YAML metadata, narrative callouts, statistical tables, and executable R/Python code chunks.',
    compatiblePlatforms: ['Quarto', 'RStudio', 'Positron', 'VS Code'],
  },
  {
    id: 'jupyter',
    aliases: ['jupyter', 'ipynb'],
    name: 'Jupyter Notebook (.ipynb)',
    extension: '.ipynb',
    mimeType: 'application/x-ipynb+json',
    binary: false,
    description:
      'Standards-compliant nbformat 4.5 Jupyter Notebook with markdown header, inline data/stats code cell, matplotlib figure cell, and methods cell.',
    compatiblePlatforms: ['JupyterLab', 'Jupyter Notebook', 'VS Code', 'Google Colab'],
  },
  {
    id: 'latex',
    aliases: ['latex', 'overleaf', 'tex'],
    name: 'Overleaf / LaTeX Manuscript (.tex)',
    extension: '.tex',
    mimeType: 'application/x-tex',
    binary: false,
    description:
      'Publication-ready booktabs statistical table, physical-mm \\begin{figure} environment, and clean manuscript Statistical Methods .tex.',
    compatiblePlatforms: ['Overleaf', 'TeX Live', 'LaTeX'],
  },
] as const;

export interface ElnExportOptions {
  /** Override experiment / report title (defaults to `workspace.name`). */
  title?: string;
  /** Optional bench notes or experimental commentary. */
  notes?: string;
  /** Target plot ID (defaults to first plot in workspace). */
  plotId?: string;
  /** Target table or transform ID (scopes summary, figure, scripts, and tables). */
  tableId?: string;
  /** Target analysis ID (scopes summary, methods, and scripts). */
  analysisId?: string;
  /** Target multi-panel layout ID (overrides single plot when set). */
  layoutId?: string;
  /** Override manuscript Methods paragraph. */
  methodsParagraph?: string;
  /** Researcher / author name for frontmatter, Quarto, and RO-Crate metadata. */
  author?: string;
  /** Deterministic ISO-8601 date/timestamp override. */
  createdAt?: string;
  /** Optional pre-rendered SVG markup (auto-rendered from workspace SceneGraph if omitted). */
  figureSvg?: string;
  /** Optional pre-rendered PNG bytes (auto-rendered via pure-TS rasterizer when needed). */
  figurePng?: Uint8Array;
  /** PNG rasterization DPI when auto-rendering PNGs. Default: 150. */
  pngDpi?: number;
  /** Include PNG rendering in bundles where optional (e.g. Obsidian). Default: true. */
  includePng?: boolean;
  /** Obsidian `[[@...]]` related note names (default: `['Related', 'SigCurve-Methods']`). */
  relatedLinks?: string[];
  /** Custom tags for Obsidian / eLabFTW / RO-Crate keywords. */
  tags?: string[];
  /** Benchling REST API v2 folderId (optional). */
  benchlingFolderId?: string;
  /** Benchling REST API v2 schemaId (optional). */
  benchlingSchemaId?: string;
  /** eLabFTW category ID (optional). */
  elabFtwCategoryId?: number;
  /** Quarto execution engine (`'r' | 'python' | 'both'`). Default: `'python'`. */
  quartoEngine?: 'r' | 'python' | 'both';
  /** LaTeX figure label override (e.g. `fig:ic50`). */
  latexLabel?: string;
  /** LaTeX figure caption override. */
  latexCaption?: string;
  /** Optional live Notion embed URL (used for Notion package or cross-reference). */
  embedUrl?: string;
  /** Optional Notion database ID when exporting `format: 'notion'`. */
  notionDatabaseId?: string;
}

export interface ObsidianBundleResult {
  format: 'obsidian';
  filename: string;
  markdown: string;
  frontmatter: {
    title: string;
    date: string;
    tags: string[];
    assay: string;
    headline_metric: string;
    p_value: number | null;
    n: number;
    sigcurve_version: string;
    verified: boolean;
  };
  attachments: Record<string, string | Uint8Array>;
}

export interface BenchlingEntryResult {
  format: 'benchling';
  filename: string;
  jsonFilename: string;
  html: string;
  apiPayload: {
    name: string;
    folderId?: string;
    schemaId?: string;
    fields: Record<string, { value: string | number | boolean | null }>;
    days: Array<{
      notes: Array<Record<string, unknown>>;
    }>;
  };
}

export interface ElabFtwExperimentResult {
  format: 'elabftw';
  filename: string;
  experiment: {
    title: string;
    date: string;
    body: string;
    tags: string[];
    category_id?: number;
    metadata: {
      extra_fields: Record<
        string,
        { type: string; value: string | number | boolean | null; description?: string }
      >;
    };
  };
  json: string;
}

export interface RoCrateElnArchiveResult {
  format: 'ro-crate-eln';
  filename: string;
  bytes: Uint8Array;
  metadata: Record<string, unknown>;
  files: string[];
}

export interface QuartoDocumentResult {
  format: 'quarto';
  filename: string;
  qmd: string;
  engine: 'r' | 'python' | 'both';
}

export interface JupyterNotebookCell {
  id: string;
  cell_type: 'markdown' | 'code';
  metadata: Record<string, unknown>;
  source: string[];
  execution_count?: null;
  outputs?: unknown[];
}

export interface JupyterNotebookDocument {
  nbformat: 4;
  nbformat_minor: 5;
  metadata: Record<string, unknown>;
  cells: JupyterNotebookCell[];
}

export interface JupyterNotebookResult {
  format: 'jupyter';
  filename: string;
  notebook: JupyterNotebookDocument;
  json: string;
}

export interface OverleafLatexResult {
  format: 'latex';
  filename: string;
  tableTex: string;
  figureTex: string;
  methodsTex: string;
  fullTex: string;
}

export interface ElnPackageOutput {
  format: NormalizedElnFormat;
  filename: string;
  mimeType: string;
  text?: string;
  bytes?: Uint8Array;
  attachments?: Record<string, string | Uint8Array>;
  detail:
    | {
        format: 'notion';
        markdown: string;
        databaseRowPayload: NotionDatabaseRowPayloadResult;
        embedUrl?: string;
      }
    | ObsidianBundleResult
    | BenchlingEntryResult
    | ElabFtwExperimentResult
    | RoCrateElnArchiveResult
    | QuartoDocumentResult
    | JupyterNotebookResult
    | OverleafLatexResult;
}

// ============================================================================
// Shared Formatting, Escaping & Scene Resolution Helpers
// ============================================================================

function slugifyFile(raw: string, fallback = 'sigcurve-study'): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return clean || fallback;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function yamlQuote(val: string): string {
  return JSON.stringify(val);
}

function sanitizeSingleLine(raw: string): string {
  return raw.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
}

function sanitizeQuartoMarkdown(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    // Escape any fenced code block delimiter (3+ backticks or tildes anywhere, including blockquotes/lists)
    .replace(/(`{3,}|~{3,})/g, (fence) =>
      fence
        .split('')
        .map((ch) => `\\${ch}`)
        .join(''),
    )
    // Neutralize inline executable Quarto/knitr code expressions (`{lang} ...` or `r ...`) without double-escaping fences
    .replace(/(?<!\\)`(\{[a-zA-Z0-9_+-]+\}|r\s+)/g, '\\`$1');
}

function formatCiPercent(alpha: number | undefined): string {
  const a = typeof alpha === 'number' && Number.isFinite(alpha) && alpha > 0 && alpha < 1 ? alpha : 0.05;
  const pct = (1 - a) * 100;
  const rounded = Math.round(pct * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function formatPValueDisplay(p: number | null): string {
  if (p === null || !Number.isFinite(p)) return 'N/A';
  if (p < 0.0001) return p.toExponential(2);
  if (p < 0.001) return p.toFixed(4);
  return p.toPrecision(3);
}

function stripXmlDeclaration(svg: string): string {
  return svg.replace(/^\s*<\?xml[^?]*\?>\s*/i, '').trim();
}

function buildFallbackScene(title: string): SceneDocument {
  const doc = createEmptySceneDocument(89, 65, {
    backgroundColor: '#FFFFFF',
    metadata: { title },
  });
  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: 89,
    height: 65,
    fill: '#FFFFFF',
  });
  getOrCreateLayer(doc, 'annotations').nodes.push({
    kind: 'text',
    x: 44.5,
    y: 32.5,
    text: title.slice(0, 60),
    fontFamily: 'Arial, Helvetica, sans-serif',
    fontSizePt: 9,
    fontWeight: 'bold',
    fill: '#111114',
    textAnchor: 'middle',
  });
  return doc;
}

function resolvePrimaryScene(
  summary: WorkspaceExperimentSummary,
  options: ElnExportOptions,
): { scene: SceneDocument; widthMm: number; heightMm: number; caption: string } {
  const ws = summary.evaluatedWorkspace;
  const results = ws.computedSnapshot?.results ?? {};

  if (options.layoutId) {
    const layout = ws.layouts.find((l) => l.id === options.layoutId);
    if (layout) {
      const scene = buildLayoutScene(layout, ws);
      return {
        scene,
        widthMm: scene.widthMm,
        heightMm: scene.heightMm,
        caption: layout.name,
      };
    }
  }

  const plot =
    summary.selectedPlot ??
    (options.plotId ? ws.plots.find((p) => p.id === options.plotId) : undefined) ??
    ws.plots[0];
  if (plot) {
    const tbl =
      summary.resolvedTables[plot.sourceId] ??
      (summary.selectedTable?.id === plot.sourceId ? summary.selectedTable : undefined) ??
      ws.tables.find((t) => t.id === plot.sourceId);
    if (tbl) {
      const linkedResults: AnalysisResult[] = (
        plot.analysisIds.length > 0
          ? plot.analysisIds
          : ws.analyses.filter((a) => a.sourceId === tbl.id || a.sourceId === plot.sourceId).map((a) => a.id)
      )
        .map((id) => results[id])
        .filter((r): r is AnalysisResult => Boolean(r));
      const scene = buildPlotScene(plot, tbl, linkedResults);
      return {
        scene,
        widthMm: scene.widthMm,
        heightMm: scene.heightMm,
        caption: plot.title ?? plot.name,
      };
    }
  }

  if (ws.layouts[0]) {
    const scene = buildLayoutScene(ws.layouts[0], ws);
    return {
      scene,
      widthMm: scene.widthMm,
      heightMm: scene.heightMm,
      caption: ws.layouts[0].name,
    };
  }

  const fallback = buildFallbackScene(summary.title);
  return {
    scene: fallback,
    widthMm: fallback.widthMm,
    heightMm: fallback.heightMm,
    caption: summary.title,
  };
}

function resolveFigureAssets(
  summary: WorkspaceExperimentSummary,
  options: ElnExportOptions,
  needPng: boolean,
): { svg: string; inlineSvg: string; pngBytes?: Uint8Array; widthMm: number; heightMm: number; caption: string } {
  const resolved = resolvePrimaryScene(summary, options);
  const svg =
    options.figureSvg ??
    exportSceneToSvg(resolved.scene, {
      xmlDeclaration: true,
      pretty: true,
      includeGeneratorComment: true,
    });
  const inlineSvg = stripXmlDeclaration(svg);

  let pngBytes: Uint8Array | undefined = options.figurePng;
  if (needPng && !pngBytes) {
    const dpi = options.pngDpi ?? 150;
    pngBytes = exportSceneToPng(resolved.scene, {
      dpi,
      supersample: dpi >= 300 ? 2 : 1,
    });
  }

  return {
    svg,
    inlineSvg,
    pngBytes,
    widthMm: resolved.widthMm,
    heightMm: resolved.heightMm,
    caption: resolved.caption,
  };
}

function safeEjectScripts(ws: SigCurveWorkspace, options: ElnExportOptions): {
  rScript: string;
  pyScript: string;
} {
  let rScript = '# No data tables present in workspace to eject.\n';
  let pyScript = '# No data tables present in workspace to eject.\n';
  const scriptOpts = {
    plotId: options.plotId,
    tableId: options.tableId,
    analysisId: options.analysisId,
  };
  if (ws.tables.length > 0) {
    try {
      rScript = ejectToRScript(ws, scriptOpts);
    } catch {
      // keep fallback comment
    }
    try {
      pyScript = ejectToPythonScript(ws, scriptOpts);
    } catch {
      // keep fallback comment
    }
  }
  return { rScript, pyScript };
}

function buildCleanElnHtmlBody(
  summary: WorkspaceExperimentSummary,
  inlineSvg: string,
  caption: string,
  notes?: string,
  includeFullDocument = true,
): string {
  const ws = summary.evaluatedWorkspace;
  const scopedTables = summary.scopedTables ?? ws.tables;
  const exEntries = scopedTables.flatMap((t) =>
    t.exclusions.filter((e) => e.active).map((e) => ({ table: t.name, ex: e })),
  );

  const tableRowsHtml = scopedTables
    .map(
      (t) =>
        `<tr><td>${escapeHtml(t.name)}</td><td><code>${escapeHtml(t.kind)}</code></td><td style="text-align:right">${countActiveExclusions(t)}</td></tr>`,
    )
    .join('\n');

  const analysisRowsHtml = summary.analysisRows
    .map(
      (r) =>
        `<tr><td>${escapeHtml(r.analysis)}</td><td><code>${escapeHtml(r.kind)}</code></td><td>${escapeHtml(r.headline)}</td><td style="text-align:right">${escapeHtml(formatPValueDisplay(r.pValue))}</td></tr>`,
    )
    .join('\n');

  const exclusionHtml =
    exEntries.length > 0
      ? `<section class="sigcurve-exclusions">
  <h2>Non-Destructive Exclusion Audit Trail</h2>
  <table>
    <thead><tr><th>Table</th><th>Cell</th><th>Source</th><th>Reason</th></tr></thead>
    <tbody>
      ${exEntries
        .map(
          ({ table, ex }) =>
            `<tr><td>${escapeHtml(table)}</td><td><code>${escapeHtml(ex.cellRef.columnId)}[${ex.cellRef.subcolumnIndex}, ${ex.cellRef.rowIndex}]</code></td><td><code>${escapeHtml(ex.source)}</code></td><td>${escapeHtml(ex.reason)}</td></tr>`,
        )
        .join('\n      ')}
    </tbody>
  </table>
</section>`
      : '';

  const diagnosticsHtml =
    summary.diagnostics.length > 0
      ? `<section class="sigcurve-guardrails">
  <h2>Integrity &amp; Methodological Guardrails</h2>
  <ul>
    ${summary.diagnostics
      .map(
        (d) =>
          `<li><strong>[${escapeHtml(d.severity.toUpperCase())}] ${escapeHtml(d.title)}:</strong> ${escapeHtml(d.message)}</li>`,
      )
      .join('\n    ')}
  </ul>
</section>`
      : '';

  const innerBody = `<article class="sigcurve-eln-entry">
  <header>
    <h1>${escapeHtml(summary.title)}</h1>
    <p class="sigcurve-meta">
      <strong>Assay:</strong> ${escapeHtml(summary.assayType)} &middot;
      <strong>Headline:</strong> ${escapeHtml(summary.headlineMetric)} &middot;
      <strong>p-value:</strong> ${escapeHtml(formatPValueDisplay(summary.primaryPValue))} &middot;
      <strong>n:</strong> ${summary.sampleSize} &middot;
      <strong>Integrity:</strong> ${escapeHtml(summary.integrityLabel)} &middot;
      <strong>Software:</strong> ${escapeHtml(summary.software)} &middot;
      <strong>Date:</strong> ${escapeHtml(summary.dateIso)}
    </p>
    ${notes || ws.description ? `<p class="sigcurve-notes">${escapeHtml(notes ?? ws.description ?? '')}</p>` : ''}
  </header>

  <section class="sigcurve-figure">
    <h2>Publication Figure</h2>
    <figure>
      ${inlineSvg}
      <figcaption>${escapeHtml(caption)}</figcaption>
    </figure>
  </section>

  ${
    scopedTables.length > 0
      ? `<section class="sigcurve-tables">
    <h2>Data Tables</h2>
    <table>
      <thead><tr><th>Table</th><th>Archetype</th><th style="text-align:right">Active Exclusions</th></tr></thead>
      <tbody>${tableRowsHtml}</tbody>
    </table>
  </section>`
      : ''
  }

  ${
    summary.analysisRows.length > 0
      ? `<section class="sigcurve-stats">
    <h2>Statistical Results</h2>
    <table>
      <thead><tr><th>Analysis</th><th>Method</th><th>Headline Summary</th><th style="text-align:right">p-value</th></tr></thead>
      <tbody>${analysisRowsHtml}</tbody>
    </table>
  </section>`
      : ''
  }

  ${exclusionHtml}
  ${diagnosticsHtml}

  <section class="sigcurve-methods">
    <h2>Methods</h2>
    <p>${escapeHtml(summary.methodsParagraph)}</p>
  </section>
</article>`;

  if (!includeFullDocument) return innerBody;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(summary.title)} — SigCurve ELN Entry</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif; color: #111114; background: #ffffff; margin: 24px auto; max-width: 900px; padding: 0 18px; line-height: 1.5; }
    h1 { font-size: 1.5rem; margin: 0 0 8px; }
    h2 { font-size: 1.1rem; margin: 22px 0 8px; border-bottom: 1px solid #e2e4e9; padding-bottom: 4px; }
    .sigcurve-meta { background: #f6f7f9; border: 1px solid #e2e4e9; border-radius: 6px; padding: 10px 14px; font-size: 0.88rem; }
    figure { margin: 12px 0; padding: 12px; border: 1px solid #e2e4e9; border-radius: 6px; text-align: center; background: #fff; }
    figure svg { max-width: 100%; height: auto; }
    figcaption { margin-top: 8px; font-size: 0.85rem; color: #4a4c55; }
    table { width: 100%; border-collapse: collapse; font-size: 0.88rem; margin: 8px 0 14px; }
    th, td { border: 1px solid #e2e4e9; padding: 6px 10px; text-align: left; }
    th { background: #f6f7f9; font-weight: 600; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.85em; background: #f3f4f6; padding: 1px 4px; border-radius: 3px; }
    .sigcurve-methods p { background: #f8fafc; border-left: 3px solid #0072b2; padding: 10px 14px; }
  </style>
</head>
<body>
${innerBody}
</body>
</html>
`;
}

// ============================================================================
// 1. Obsidian Vault Bundle Exporter
// ============================================================================

/**
 * Export an Obsidian Vault-ready Markdown note with rich YAML frontmatter,
 * `![[figure.svg]]` / `![[figure.png]]` wikilinks, `> [!summary]` / `> [!methods]` callouts,
 * `[[@Related]]` links, and a complete attachment file map.
 */
export function exportObsidianBundle(
  workspace: SigCurveWorkspace,
  options: ElnExportOptions = {},
): ObsidianBundleResult {
  const summary = extractWorkspaceExperimentSummary(workspace, {
    title: options.title,
    methodsParagraph: options.methodsParagraph,
    createdAt: options.createdAt,
    plotId: options.plotId,
    tableId: options.tableId,
    analysisId: options.analysisId,
  });
  const includePng = options.includePng !== false;
  const assets = resolveFigureAssets(summary, options, includePng);
  const ws = summary.evaluatedWorkspace;
  const scopedTables = summary.scopedTables ?? ws.tables;

  const noteSlug = slugifyFile(summary.title);
  const svgAssetName = `${noteSlug}-figure.svg`;
  const pngAssetName = `${noteSlug}-figure.png`;
  const wsAssetName = `${noteSlug}.sigcurve.json`;

  const assaySlug = slugifyFile(summary.assayType, 'biostatistics');
  const slugifyObsidianTag = (raw: string): string => {
    const parts = raw
      .split('/')
      .map((seg) => slugifyFile(seg, ''))
      .filter((seg) => seg.length > 0);
    return parts.length > 0 ? parts.join('/') : 'note';
  };
  const escapeMdCell = (raw: string): string =>
    raw.replace(/[\r\n]+/g, ' ').replaceAll('|', '\\|').trim();
  const tags = Array.from(
    new Set([
      'sigcurve',
      'biostatistics',
      assaySlug,
      ...(options.tags ?? []).map(slugifyObsidianTag),
    ]),
  );

  const frontmatter = {
    title: summary.title,
    date: summary.dateIso,
    tags,
    assay: summary.assayType,
    headline_metric: summary.headlineMetric,
    p_value:
      summary.primaryPValue !== null && Number.isFinite(summary.primaryPValue)
        ? Number(summary.primaryPValue.toPrecision(6))
        : null,
    n: summary.sampleSize,
    sigcurve_version: summary.softwareVersion,
    verified: summary.criticalCount === 0,
  };

  const relatedRaw =
    options.relatedLinks && options.relatedLinks.length > 0
      ? options.relatedLinks
      : ['Related', 'SigCurve-Methods'];
  const relatedWikilinks = relatedRaw.map((item) => {
    const clean = item.trim().replace(/^\[\[|\]\]$/g, '');
    return clean.startsWith('@') ? `[[${clean}]]` : `[[@${clean}]]`;
  });

  const yamlLines = [
    '---',
    `title: ${yamlQuote(frontmatter.title)}`,
    `date: ${frontmatter.date}`,
    'tags:',
    ...frontmatter.tags.map((t) => `  - ${t}`),
    `assay: ${yamlQuote(frontmatter.assay)}`,
    `headline_metric: ${yamlQuote(frontmatter.headline_metric)}`,
    `p_value: ${frontmatter.p_value === null ? 'null' : frontmatter.p_value}`,
    `n: ${frontmatter.n}`,
    `sigcurve_version: ${yamlQuote(frontmatter.sigcurve_version)}`,
    `verified: ${frontmatter.verified}`,
    '---',
    '',
  ];

  const lines: string[] = [
    ...yamlLines,
    `# ${sanitizeSingleLine(summary.title)}`,
    '',
    '> [!summary] Headline Results',
    `> - **Assay:** ${sanitizeSingleLine(summary.assayType)}`,
    `> - **Headline Metric:** ${sanitizeSingleLine(summary.headlineMetric)}`,
    `> - **Primary p-value:** ${formatPValueDisplay(summary.primaryPValue)}`,
    `> - **Sample Size (n):** ${summary.sampleSize}`,
    `> - **Integrity / Assumptions:** ${sanitizeSingleLine(summary.integrityLabel)}`,
    `> - **Software:** ${sanitizeSingleLine(summary.software)}`,
    '',
  ];

  if (options.notes || ws.description) {
    lines.push(options.notes ?? ws.description ?? '', '');
  }

  lines.push('## Publication Figure', '', `![[${svgAssetName}]]`, '');
  if (includePng && assets.pngBytes) {
    lines.push(`*Raster preview:* ![[${pngAssetName}]]`, '');
  }

  if (summary.analysisRows.length > 0) {
    lines.push(
      '## Statistical Results',
      '',
      '| Analysis | Method | Headline Summary | p-value |',
      '| :--- | :--- | :--- | ---: |',
    );
    for (const r of summary.analysisRows) {
      lines.push(
        `| ${escapeMdCell(r.analysis)} | \`${r.kind}\` | ${escapeMdCell(r.headline)} | ${formatPValueDisplay(r.pValue)} |`,
      );
    }
    const eqs = summary.analysisRows.filter((r) => r.latex);
    if (eqs.length > 0) {
      lines.push('');
      for (const eq of eqs) {
        lines.push(`$$${eq.latex}$$`, '');
      }
    }
  }

  const exEntries = scopedTables.flatMap((t) =>
    t.exclusions.filter((e) => e.active).map((e) => ({ table: t.name, ex: e })),
  );
  if (exEntries.length > 0) {
    lines.push(
      '## Non-Destructive Exclusion Audit Trail',
      '',
      '| Table | Cell | Source | Reason |',
      '| :--- | :--- | :--- | :--- |',
    );
    for (const { table, ex } of exEntries) {
      lines.push(
        `| ${escapeMdCell(table)} | ${escapeMdCell(ex.cellRef.columnId)}[${ex.cellRef.subcolumnIndex}, ${ex.cellRef.rowIndex}] | \`${ex.source}\` | ${escapeMdCell(ex.reason)} |`,
      );
    }
    lines.push('');
  }

  if (summary.diagnostics.length > 0) {
    lines.push('> [!warning] Methodological Guardrails');
    for (const d of summary.diagnostics) {
      lines.push(`> - **[${d.severity.toUpperCase()}] ${sanitizeSingleLine(d.title)}:** ${sanitizeSingleLine(d.message)}`);
    }
    lines.push('');
  }

  lines.push('> [!methods] Statistical Methods');
  for (const paraLine of summary.methodsParagraph.split(/\r?\n/)) {
    lines.push(`> ${paraLine}`);
  }
  lines.push('');

  lines.push('## Related Notes', '', relatedWikilinks.join(' · '), '');

  const attachments: Record<string, string | Uint8Array> = {
    [svgAssetName]: assets.svg,
    [wsAssetName]: serializeWorkspace(ws, { pretty: true }),
  };
  if (includePng && assets.pngBytes) {
    attachments[pngAssetName] = assets.pngBytes;
  }

  return {
    format: 'obsidian',
    filename: `${noteSlug}.md`,
    markdown: lines.join('\n'),
    frontmatter,
    attachments,
  };
}

// ============================================================================
// 2. Benchling Notebook HTML5 & REST API v2 Entry Exporter
// ============================================================================

/**
 * Export a clean Benchling Notebook HTML5 entry (inline SVG figure + statistical tables + methods)
 * AND a Benchling REST API v2 Entry JSON payload.
 */
export function exportBenchlingEntry(
  workspace: SigCurveWorkspace,
  options: ElnExportOptions = {},
): BenchlingEntryResult {
  const summary = extractWorkspaceExperimentSummary(workspace, {
    title: options.title,
    methodsParagraph: options.methodsParagraph,
    createdAt: options.createdAt,
    plotId: options.plotId,
    tableId: options.tableId,
    analysisId: options.analysisId,
  });
  const assets = resolveFigureAssets(summary, options, false);
  const html = buildCleanElnHtmlBody(
    summary,
    assets.inlineSvg,
    assets.caption,
    options.notes,
    true,
  );

  const notesBlocks: Array<Record<string, unknown>> = [
    {
      type: 'text',
      text: `${summary.assayType} — ${summary.headlineMetric} (p = ${formatPValueDisplay(summary.primaryPValue)}, n = ${summary.sampleSize}, ${summary.integrityLabel})`,
    },
  ];

  if (summary.analysisRows.length > 0) {
    notesBlocks.push({
      type: 'table',
      name: 'Statistical Results',
      columns: ['Analysis', 'Method', 'Headline Summary', 'p-value'],
      rows: summary.analysisRows.map((r) => [
        r.analysis,
        r.kind,
        r.headline,
        formatPValueDisplay(r.pValue),
      ]),
    });
  }

  notesBlocks.push({
    type: 'text',
    text: `Methods: ${summary.methodsParagraph}`,
  });

  const apiPayload: BenchlingEntryResult['apiPayload'] = {
    name: summary.title,
    ...(options.benchlingFolderId ? { folderId: options.benchlingFolderId } : {}),
    ...(options.benchlingSchemaId ? { schemaId: options.benchlingSchemaId } : {}),
    fields: {
      assayType: { value: summary.assayType },
      headlineMetric: { value: summary.headlineMetric },
      primaryPValue: { value: summary.primaryPValue },
      sampleSize: { value: summary.sampleSize },
      integrityStatus: { value: summary.integrityLabel },
      software: { value: summary.software },
      date: { value: summary.dateIso },
    },
    days: [{ notes: notesBlocks }],
  };

  const slug = slugifyFile(summary.title);
  return {
    format: 'benchling',
    filename: `${slug}.benchling.html`,
    jsonFilename: `${slug}.benchling.json`,
    html,
    apiPayload,
  };
}

// ============================================================================
// 3. eLabFTW Experiment JSON & Open `.eln` RO-Crate 1.1 ZIP Archive Exporter
// ============================================================================

/**
 * Export a native eLabFTW Experiment JSON payload (HTML5 body + tags + structured `extra_fields`).
 */
export function exportElabFtwExperiment(
  workspace: SigCurveWorkspace,
  options: ElnExportOptions = {},
): ElabFtwExperimentResult {
  const summary = extractWorkspaceExperimentSummary(workspace, {
    title: options.title,
    methodsParagraph: options.methodsParagraph,
    createdAt: options.createdAt,
    plotId: options.plotId,
    tableId: options.tableId,
    analysisId: options.analysisId,
  });
  const assets = resolveFigureAssets(summary, options, false);
  const bodyHtml = buildCleanElnHtmlBody(
    summary,
    assets.inlineSvg,
    assets.caption,
    options.notes,
    false,
  );

  const tags = Array.from(
    new Set([
      'SigCurve',
      summary.assayType,
      ...(options.tags ?? []),
    ]),
  );

  const experiment: ElabFtwExperimentResult['experiment'] = {
    title: summary.title,
    date: summary.dateIso,
    body: bodyHtml,
    tags,
    ...(options.elabFtwCategoryId !== undefined
      ? { category_id: options.elabFtwCategoryId }
      : {}),
    metadata: {
      extra_fields: {
        'Assay Type': {
          type: 'text',
          value: summary.assayType,
          description: 'Primary statistical / experimental assay classification',
        },
        'Headline Metric': {
          type: 'text',
          value: summary.headlineMetric,
          description: 'Primary statistical estimate or curve fit summary',
        },
        'Primary p-value': {
          type: 'number',
          value:
            summary.primaryPValue !== null && Number.isFinite(summary.primaryPValue)
              ? Number(summary.primaryPValue.toPrecision(6))
              : null,
          description: 'Primary inferential p-value',
        },
        'Sample Size (n)': {
          type: 'number',
          value: summary.sampleSize,
          description: 'Total non-excluded observations',
        },
        'Integrity / Assumptions': {
          type: 'text',
          value: summary.integrityLabel,
          description: 'SigCurve methodological guardrails & exclusion audit status',
        },
        Software: {
          type: 'text',
          value: summary.software,
          description: 'Analysis software version',
        },
      },
    },
  };

  return {
    format: 'elabftw',
    filename: `${slugifyFile(summary.title)}.elabftw.json`,
    experiment,
    json: JSON.stringify(experiment, null, 2) + '\n',
  };
}

/**
 * Export an open-standard **`.eln` RO-Crate 1.1 ZIP archive** (`ro-crate-metadata.json`,
 * `index.html`, `workspace.sigcurve.json`, `figure.svg`, `figure.png`, `reproduce.R`,
 * `reproduce.py`, `methods.txt`) packed via pure-TS `fflate`.
 * Compatible with eLabFTW, RSpace, Labfolder, Chemotion, OpenBIS, and Kadi4Mat.
 */
export function exportRoCrateElnArchive(
  workspace: SigCurveWorkspace,
  options: ElnExportOptions = {},
): RoCrateElnArchiveResult {
  const summary = extractWorkspaceExperimentSummary(workspace, {
    title: options.title,
    methodsParagraph: options.methodsParagraph,
    createdAt: options.createdAt,
    plotId: options.plotId,
    tableId: options.tableId,
    analysisId: options.analysisId,
  });
  const ws = summary.evaluatedWorkspace;
  const assets = resolveFigureAssets(summary, options, true);
  const { rScript, pyScript } = safeEjectScripts(ws, options);

  const indexHtml = buildCleanElnHtmlBody(
    summary,
    assets.inlineSvg,
    assets.caption,
    options.notes,
    true,
  );
  const workspaceJson = serializeWorkspace(ws, { pretty: true });
  const methodsTxt = [
    `${summary.title}`,
    `Date: ${summary.dateIso} | Software: ${summary.software}`,
    `Assay: ${summary.assayType} | Sample Size (n): ${summary.sampleSize} | Active Exclusions: ${summary.activeExclusions}`,
    `Headline Metric: ${summary.headlineMetric}`,
    `Primary p-value: ${formatPValueDisplay(summary.primaryPValue)}`,
    `Integrity / Assumptions: ${summary.integrityLabel}`,
    '',
    'STATISTICAL METHODS',
    '===================',
    summary.methodsParagraph,
    '',
  ].join('\n');

  const indexBytes = strToU8(indexHtml);
  const wsBytes = strToU8(workspaceJson);
  const svgBytes = strToU8(assets.svg);
  const pngBytes = assets.pngBytes ?? new Uint8Array(0);
  const rBytes = strToU8(rScript);
  const pyBytes = strToU8(pyScript);
  const methodsBytes = strToU8(methodsTxt);

  const authorName = options.author?.trim() || 'SigCurve Researcher';
  const datePublished = options.createdAt ?? ws.updatedAt ?? `${summary.dateIso}T00:00:00.000Z`;
  const keywords = Array.from(
    new Set(['SigCurve', 'Biostatistics', summary.assayType, ...(options.tags ?? [])]),
  );

  const fileManifest = [
    { id: 'index.html', name: 'ELN Experiment Report (HTML5)', encodingFormat: 'text/html', size: indexBytes.byteLength },
    { id: 'workspace.sigcurve.json', name: 'Canonical SigCurve Workspace', encodingFormat: 'application/json', size: wsBytes.byteLength },
    { id: 'figure.svg', name: 'Publication Vector Figure (SVG)', encodingFormat: 'image/svg+xml', size: svgBytes.byteLength },
    { id: 'figure.png', name: 'Publication Raster Figure (PNG)', encodingFormat: 'image/png', size: pngBytes.byteLength },
    { id: 'reproduce.R', name: 'Reproducible R Script', encodingFormat: 'text/x-r-source', size: rBytes.byteLength },
    { id: 'reproduce.py', name: 'Reproducible Python Script', encodingFormat: 'text/x-python', size: pyBytes.byteLength },
    { id: 'methods.txt', name: 'Manuscript Statistical Methods', encodingFormat: 'text/plain', size: methodsBytes.byteLength },
  ];

  const licenseUrl = 'https://creativecommons.org/licenses/by/4.0/';
  const metadata: Record<string, unknown> = {
    '@context': 'https://w3id.org/ro/crate/1.1/context',
    '@graph': [
      {
        '@id': 'ro-crate-metadata.json',
        '@type': 'CreativeWork',
        conformsTo: { '@id': 'https://w3id.org/ro/crate/1.1' },
        about: { '@id': './' },
        sdPublisher: { '@id': '#sigcurve-org' },
        version: '1.0',
      },
      {
        '@id': './',
        '@type': 'Dataset',
        name: summary.title,
        description:
          options.notes ??
          ws.description ??
          `${summary.assayType} — ${summary.headlineMetric} (n = ${summary.sampleSize})`,
        datePublished,
        license: { '@id': licenseUrl },
        creator: { '@id': '#author' },
        isBasedOn: { '@id': '#sigcurve' },
        keywords,
        hasPart: fileManifest.map((f) => ({ '@id': f.id })),
      },
      ...fileManifest.map((f) => ({
        '@id': f.id,
        '@type': 'File',
        name: f.name,
        encodingFormat: f.encodingFormat,
        contentSize: String(f.size),
      })),
      {
        '@id': '#author',
        '@type': 'Person',
        name: authorName,
      },
      {
        '@id': '#sigcurve-org',
        '@type': 'Organization',
        name: 'SigCurve',
        url: 'https://github.com/jameshyojaelee/SigCurve',
      },
      {
        '@id': licenseUrl,
        '@type': 'CreativeWork',
        name: 'Creative Commons Attribution 4.0 International',
      },
      {
        '@id': '#sigcurve',
        '@type': 'SoftwareApplication',
        name: 'SigCurve',
        version: summary.softwareVersion,
        url: 'https://github.com/jameshyojaelee/SigCurve',
      },
    ],
  };

  const metadataBytes = strToU8(JSON.stringify(metadata, null, 2) + '\n');
  const crateDir = slugifyFile(summary.title, 'sigcurve-crate');

  const entries: Zippable = {
    [`${crateDir}/ro-crate-metadata.json`]: metadataBytes,
    [`${crateDir}/index.html`]: indexBytes,
    [`${crateDir}/workspace.sigcurve.json`]: wsBytes,
    [`${crateDir}/figure.svg`]: svgBytes,
    [`${crateDir}/figure.png`]: pngBytes,
    [`${crateDir}/reproduce.R`]: rBytes,
    [`${crateDir}/reproduce.py`]: pyBytes,
    [`${crateDir}/methods.txt`]: methodsBytes,
  };

  const bytes = zipSync(entries, { level: 6 });

  return {
    format: 'ro-crate-eln',
    filename: `${crateDir}.eln`,
    bytes,
    metadata,
    files: Object.keys(entries),
  };
}

// ============================================================================
// 4. Quarto Document (.qmd) & Jupyter Notebook (.ipynb nbformat 4.5) Exporters
// ============================================================================

function escapeMdTableCell(raw: string): string {
  return raw.replace(/[\r\n]+/g, ' ').replaceAll('|', '\\|').trim();
}

function adaptPythonForInlineExecution(pyScript: string): string {
  return pyScript
    .replace(/^#!\/usr\/bin\/env python3\r?\n/, '')
    .replace(/matplotlib\.use\("Agg"\)\r?\n/, '')
    .replace(
      /out_path = sys\.argv\[1\] if len\(sys\.argv\) >= 2 else .*\r?\nfig\.savefig\(out_path\)\r?\nprint\(f"Saved figure.*\)/,
      'plt.show()',
    )
    .trim();
}

function adaptRForQuartoExecution(rScript: string): string {
  return rScript
    .replace(
      /args <- commandArgs\(trailingOnly = TRUE\)\r?\nout_file <- .*\r?\nggsave\(.*\)\r?\ncat\(sprintf\("Saved figure.*\)\)/,
      'print(p)',
    )
    .trim();
}

/**
 * Export a runnable Quarto (`.qmd`) scientific manuscript with YAML frontmatter,
 * statistical summary tables, executable R and/or Python chunks, and manuscript Methods.
 */
export function exportQuartoDocument(
  workspace: SigCurveWorkspace,
  options: ElnExportOptions = {},
): QuartoDocumentResult {
  const summary = extractWorkspaceExperimentSummary(workspace, {
    title: options.title,
    methodsParagraph: options.methodsParagraph,
    createdAt: options.createdAt,
    plotId: options.plotId,
    tableId: options.tableId,
    analysisId: options.analysisId,
  });
  const ws = summary.evaluatedWorkspace;
  const engine = options.quartoEngine ?? 'python';
  const author = options.author?.trim() || 'SigCurve Researcher';
  const { rScript, pyScript } = safeEjectScripts(ws, options);

  const frontmatter: string[] = [
    '---',
    `title: ${yamlQuote(sanitizeSingleLine(summary.title))}`,
    `author: ${yamlQuote(sanitizeSingleLine(author))}`,
    `date: ${yamlQuote(summary.dateIso)}`,
    'format:',
    '  html:',
    '    toc: true',
    '    code-fold: true',
    '    embed-resources: true',
    '  pdf:',
    '    documentclass: article',
    ...(engine === 'r' || engine === 'both'
      ? [
          'engine: knitr',
          ...(engine === 'both'
            ? ['# Uses knitr + reticulate so both {r} and {python} chunks execute cleanly in Quarto']
            : []),
        ]
      : ['jupyter: python3']),
    '---',
    '',
  ];

  const lines: string[] = [
    ...frontmatter,
    '::: {.callout-note title="SigCurve Executive Summary"}',
    `- **Assay:** ${sanitizeSingleLine(summary.assayType)}`,
    `- **Headline Metric:** ${sanitizeSingleLine(summary.headlineMetric)}`,
    `- **Primary p-value:** ${formatPValueDisplay(summary.primaryPValue)}`,
    `- **Sample Size (n):** ${summary.sampleSize} (${summary.activeExclusions} active exclusion${summary.activeExclusions === 1 ? '' : 's'})`,
    `- **Integrity / Assumptions:** ${sanitizeSingleLine(summary.integrityLabel)}`,
    `- **Software:** ${sanitizeSingleLine(summary.software)}`,
    ':::',
    '',
  ];

  if (options.notes || ws.description) {
    lines.push(sanitizeQuartoMarkdown(options.notes ?? ws.description ?? ''), '');
  }

  if (summary.analysisRows.length > 0) {
    lines.push(
      '## Statistical Summary',
      '',
      '| Analysis | Method | Headline Summary | p-value |',
      '| :--- | :--- | :--- | ---: |',
    );
    for (const r of summary.analysisRows) {
      lines.push(
        `| ${escapeMdTableCell(r.analysis)} | \`${r.kind}\` | ${escapeMdTableCell(r.headline)} | ${formatPValueDisplay(r.pValue)} |`,
      );
    }
    lines.push('');
    for (const r of summary.analysisRows) {
      if (r.latex) {
        lines.push('$$', r.latex, '$$', '');
      }
    }
  }

  const figCaption = sanitizeSingleLine(
    options.latexCaption ??
      summary.selectedPlot?.title ??
      summary.selectedPlot?.name ??
      ws.plots[0]?.title ??
      summary.title,
  );

  if (engine === 'python' || engine === 'both') {
    lines.push(
      '## Reproducible Python Analysis & Publication Figure',
      '',
      '```{python}',
      '#| label: fig-sigcurve-py',
      `#| fig-cap: ${yamlQuote(figCaption)}`,
      '#| echo: true',
      adaptPythonForInlineExecution(pyScript),
      '```',
      '',
    );
  }

  if (engine === 'r' || engine === 'both') {
    lines.push(
      '## Reproducible R Analysis & Publication Figure',
      '',
      '```{r}',
      '#| label: fig-sigcurve-r',
      `#| fig-cap: ${yamlQuote(figCaption)}`,
      '#| echo: true',
      adaptRForQuartoExecution(rScript),
      '```',
      '',
    );
  }

  lines.push('## Methods', '', summary.methodsParagraph, '');

  return {
    format: 'quarto',
    filename: `${slugifyFile(summary.title)}.qmd`,
    qmd: lines.join('\n'),
    engine,
  };
}

function toNotebookSourceLines(text: string): string[] {
  const raw = text.replace(/\r\n/g, '\n').split('\n');
  return raw.map((line, idx) => (idx < raw.length - 1 ? `${line}\n` : line));
}

function splitPythonScriptForNotebook(
  pyScript: string,
  table?: DataTable,
): { dataStatsCode: string; figureCode: string } {
  const cleaned = adaptPythonForInlineExecution(pyScript);
  const paletteMarker = '\nPALETTE = ';
  const splitIdx = cleaned.indexOf(paletteMarker);

  if (splitIdx < 0) {
    return {
      dataStatsCode: cleaned,
      figureCode: 'import matplotlib.pyplot as plt\nplt.show()',
    };
  }

  const headAndData = cleaned.slice(0, splitIdx).trim();
  const plotAndAnalysis = cleaned.slice(splitIdx + 1).trim();

  // Cell 2: Data loading & explicit descriptive summary
  const summarySnippet =
    table?.kind === 'xy'
      ? '\nprint("Dataset shape:", df.shape)\nprint(df.groupby("series")["y"].agg(["count", "mean", "std"]))'
      : table?.kind === 'column'
        ? '\nprint("Dataset shape:", df.shape)\nprint(df.groupby("group")["value"].agg(["count", "mean", "std"]))'
        : table?.kind === 'grouped'
          ? '\nprint("Dataset shape:", df.shape)\nprint(df.groupby(["row_factor", "col_factor"])["value"].agg(["count", "mean", "std"]))'
          : table?.kind === 'nested'
            ? '\nprint("Dataset shape:", df.shape)\nprint(df.groupby(["condition", "bio_replicate"])["value"].agg(["count", "mean", "std"]))'
            : table?.kind === 'survival'
              ? '\nprint("Dataset shape:", df.shape)\nprint(df.groupby("arm").agg(n=("time", "count"), events=("status", "sum"), median_time=("time", "median")))'
              : '\nprint("Dataset shape:", df.shape)\nprint(df.head())';

  const dataStatsCode = `${headAndData}\n${summarySnippet}`.trim();
  const figureCode = `# Publication-sized Matplotlib figure (exact physical mm dimensions)\n${plotAndAnalysis}`;

  return { dataStatsCode, figureCode };
}

/**
 * Export a valid Jupyter Notebook (`.ipynb`, nbformat 4.5) containing:
 * 1. Markdown study header & summary tables
 * 2. Data & statistical summary code cell
 * 3. Matplotlib publication figure code cell
 * 4. Manuscript Methods markdown cell
 */
export function exportJupyterNotebook(
  workspace: SigCurveWorkspace,
  options: ElnExportOptions = {},
): JupyterNotebookResult {
  const summary = extractWorkspaceExperimentSummary(workspace, {
    title: options.title,
    methodsParagraph: options.methodsParagraph,
    createdAt: options.createdAt,
    plotId: options.plotId,
    tableId: options.tableId,
    analysisId: options.analysisId,
  });
  const ws = summary.evaluatedWorkspace;
  const { pyScript } = safeEjectScripts(ws, options);
  const targetTable = summary.selectedTable ?? ws.tables[0];
  const { dataStatsCode, figureCode } = splitPythonScriptForNotebook(pyScript, targetTable);

  const headerMdLines: string[] = [
    `# ${summary.title}`,
    '',
    `> **SigCurve Reproducible Notebook** · ${summary.dateIso} · **Assay:** ${summary.assayType} · **n =** ${summary.sampleSize} · **Integrity:** ${summary.integrityLabel}`,
    '',
    `**Headline Metric:** ${summary.headlineMetric}  `,
    `**Primary p-value:** ${formatPValueDisplay(summary.primaryPValue)}`,
    '',
  ];
  if (options.notes || ws.description) {
    headerMdLines.push(options.notes ?? ws.description ?? '', '');
  }
  if (summary.analysisRows.length > 0) {
    headerMdLines.push(
      '| Analysis | Method | Headline Summary | p-value |',
      '| :--- | :--- | :--- | ---: |',
      ...summary.analysisRows.map(
        (r) =>
          `| ${escapeMdTableCell(r.analysis)} | \`${r.kind}\` | ${escapeMdTableCell(r.headline)} | ${formatPValueDisplay(r.pValue)} |`,
      ),
    );
  }

  const methodsMdLines: string[] = [
    '## Methods',
    '',
    summary.methodsParagraph,
    '',
    ...(summary.diagnostics.length > 0
      ? [
          '### Methodological Guardrails',
          '',
          ...summary.diagnostics.map(
            (d) => `- **[${d.severity.toUpperCase()}] ${d.title}:** ${d.message}`,
          ),
          '',
        ]
      : []),
    `*Generated deterministically by ${summary.software} on ${summary.dateIso}.*`,
  ];

  const cells: JupyterNotebookCell[] = [
    {
      id: 'cell-header',
      cell_type: 'markdown',
      metadata: { tags: ['sigcurve-header'] },
      source: toNotebookSourceLines(headerMdLines.join('\n')),
    },
    {
      id: 'cell-data-stats',
      cell_type: 'code',
      metadata: { tags: ['sigcurve-data', 'sigcurve-stats'] },
      execution_count: null,
      outputs: [],
      source: toNotebookSourceLines(dataStatsCode),
    },
    {
      id: 'cell-figure',
      cell_type: 'code',
      metadata: { tags: ['sigcurve-figure'] },
      execution_count: null,
      outputs: [],
      source: toNotebookSourceLines(figureCode),
    },
    {
      id: 'cell-methods',
      cell_type: 'markdown',
      metadata: { tags: ['sigcurve-methods'] },
      source: toNotebookSourceLines(methodsMdLines.join('\n')),
    },
  ];

  const notebook: JupyterNotebookDocument = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: {
        display_name: 'Python 3 (ipykernel)',
        language: 'python',
        name: 'python3',
      },
      language_info: {
        name: 'python',
        version: '3.11.0',
        mimetype: 'text/x-python',
        file_extension: '.py',
      },
      sigcurve: {
        workspaceId: ws.id,
        assayType: summary.assayType,
        software: summary.software,
        date: summary.dateIso,
      },
    },
    cells,
  };

  return {
    format: 'jupyter',
    filename: `${slugifyFile(summary.title)}.ipynb`,
    notebook,
    json: JSON.stringify(notebook, null, 2) + '\n',
  };
}

// ============================================================================
// 5. Overleaf / LaTeX Publication Exporter (`booktabs` + `\begin{figure}` + Methods)
// ============================================================================

const LATEX_SPECIAL_MAP: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '&': '\\&',
  '%': '\\%',
  '$': '\\$',
  '#': '\\#',
  '_': '\\_',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
  '<': '$<$',
  '>': '$>$',
};

function escapeLatexText(raw: string): string {
  // Single-pass escaping of LaTeX special chars so replacement braces (`\textbackslash{}`) and `<`/`>` are never re-escaped
  const escaped = raw.replace(/[\\{}&%$#_^~<>]/g, (ch) => LATEX_SPECIAL_MAP[ch] ?? ch);
  return escaped
    .replaceAll('±', '$\\pm$')
    .replaceAll('≤', '$\\le$')
    .replaceAll('≥', '$\\ge$')
    .replaceAll('≠', '$\\neq$')
    .replaceAll('≈', '$\\approx$')
    .replaceAll('×', '$\\times$')
    .replaceAll('·', '$\\cdot$')
    .replaceAll('°', '$^\\circ$')
    .replaceAll('χ²', '$\\chi^2$')
    .replaceAll('R²', '$R^2$')
    .replaceAll('²', '$^2$')
    .replaceAll('³', '$^3$')
    .replaceAll('Δ', '$\\Delta$')
    .replaceAll('α', '$\\alpha$')
    .replaceAll('β', '$\\beta$')
    .replaceAll('γ', '$\\gamma$')
    .replaceAll('δ', '$\\delta$')
    .replaceAll('ε', '$\\varepsilon$')
    .replaceAll('η', '$\\eta$')
    .replaceAll('µ', '$\\mu$')
    .replaceAll('μ', '$\\mu$')
    .replaceAll('ρ', '$\\rho$')
    .replaceAll('σ', '$\\sigma$')
    .replaceAll('χ', '$\\chi$')
    .replaceAll('ω', '$\\omega$')
    .replaceAll('Ω', '$\\Omega$')
    .replaceAll('₁₀', '$_{10}$')
    .replaceAll('₅₀', '$_{50}$')
    .replaceAll('₀', '$_0$')
    .replaceAll('₁', '$_1$')
    .replaceAll('₂', '$_2$')
    .replaceAll('₃', '$_3$')
    .replaceAll('₄', '$_4$')
    .replaceAll('₅', '$_5$')
    .replaceAll('₆', '$_6$')
    .replaceAll('₇', '$_7$')
    .replaceAll('₈', '$_8$')
    .replaceAll('₉', '$_9$')
    .replaceAll('–', '--')
    .replaceAll('—', '---')
    .replaceAll('−', '$-$');
}

function sanitizeLatexLabel(raw: string, fallback: string): string {
  const clean = raw.trim().replace(/[^A-Za-z0-9:_-]+/g, '-').replace(/^-+|-+$/g, '');
  return clean || fallback;
}

function buildDetailedNonlinearLatexRows(
  results: Record<string, AnalysisResult>,
  allowedIds?: readonly string[],
): { rows: string[]; ciLabel: string } {
  const rows: string[] = [];
  const alphas = new Set<string>();
  const filter = allowedIds ? new Set(allowedIds) : null;
  for (const [id, res] of Object.entries(results)) {
    if (filter && !filter.has(id)) continue;
    if (res.kind !== 'nonlinear_regression') continue;
    const nl = res as NonlinearRegressionResult;
    alphas.add(formatCiPercent(nl.alpha));
    for (const fit of nl.fits) {
      const paramStr = fit.parameters
        .map((p) => {
          const valStr = Number.isFinite(p.value) ? p.value.toPrecision(4) : '---';
          const ci =
            p.ciLower !== null &&
            p.ciUpper !== null &&
            Number.isFinite(p.ciLower) &&
            Number.isFinite(p.ciUpper)
              ? ` [${p.ciLower.toPrecision(3)}, ${p.ciUpper.toPrecision(3)}]`
              : '';
          return `${p.name} = ${valStr}${ci}`;
        })
        .join('; ');
      const r2Str = Number.isFinite(fit.rSquared) ? fit.rSquared.toFixed(4) : '---';
      rows.push(
        `    ${escapeLatexText(fit.seriesName)} & ${escapeLatexText(nl.equationName)} & ${escapeLatexText(paramStr)} & ${r2Str} \\\\`,
      );
    }
  }
  const ciLabel = alphas.size === 1 ? `${Array.from(alphas)[0]}\\%` : '95\\%';
  return { rows, ciLabel };
}

/**
 * Export publication-ready Overleaf / LaTeX snippets:
 * - `booktabs` statistical summary table
 * - `\begin{figure}[htbp]` environment with exact physical width in mm
 * - Clean `\subsection*{Statistical Methods}` `.tex` block
 */
export function exportOverleafLatex(
  workspace: SigCurveWorkspace,
  options: ElnExportOptions = {},
): OverleafLatexResult {
  const summary = extractWorkspaceExperimentSummary(workspace, {
    title: options.title,
    methodsParagraph: options.methodsParagraph,
    createdAt: options.createdAt,
    plotId: options.plotId,
    tableId: options.tableId,
    analysisId: options.analysisId,
  });
  const ws = summary.evaluatedWorkspace;
  const slug = slugifyFile(summary.title);
  const plot =
    summary.selectedPlot ??
    (options.plotId ? ws.plots.find((p) => p.id === options.plotId) : undefined) ??
    ws.plots[0];
  const widthMm = plot?.widthMm ?? 89;
  const figLabel = sanitizeLatexLabel(options.latexLabel ?? `fig:${slug}`, `fig:${slug}`);
  const tabLabel = sanitizeLatexLabel(`tab:${slug}`, 'tab:sigcurve');
  const figCaptionTex = options.latexCaption
    ? escapeLatexText(options.latexCaption)
    : `${escapeLatexText(summary.title)}. ${escapeLatexText(summary.headlineMetric)}${
        summary.primaryPValue !== null
          ? ` ($p = ${escapeLatexText(formatPValueDisplay(summary.primaryPValue))}$)`
          : ''
      }.`;

  const statRows =
    summary.analysisRows.length > 0
      ? summary.analysisRows.map(
          (r) =>
            `    ${escapeLatexText(r.analysis)} & ${escapeLatexText(r.kind)} & ${escapeLatexText(r.headline)} & ${escapeLatexText(formatPValueDisplay(r.pValue))} \\\\`,
        )
      : [
          `    ${escapeLatexText(summary.title)} & ${escapeLatexText(summary.assayType)} & ${escapeLatexText(summary.headlineMetric)} & ${escapeLatexText(formatPValueDisplay(summary.primaryPValue))} \\\\`,
        ];

  const isScoped = Boolean(options.plotId || options.tableId || options.analysisId);
  const { rows: nlDetailRows, ciLabel: nlCiLabel } = buildDetailedNonlinearLatexRows(
    ws.computedSnapshot?.results ?? {},
    isScoped ? (summary.scopedAnalysisIds ?? []) : undefined,
  );

  const tableLines: string[] = [
    '\\begin{table}[htbp]',
    '  \\centering',
    `  \\caption{Statistical summary for ${escapeLatexText(summary.title)} ($n = ${summary.sampleSize}$).}`,
    `  \\label{${tabLabel}}`,
    '  \\begin{tabular}{llp{6.5cm}r}',
    '    \\toprule',
    '    Analysis & Method & Summary Metric & $p$-value \\\\',
    '    \\midrule',
    ...statRows,
    '    \\bottomrule',
    '  \\end{tabular}',
    '\\end{table}',
  ];

  if (nlDetailRows.length > 0) {
    tableLines.push(
      '',
      '\\begin{table}[htbp]',
      '  \\centering',
      `  \\caption{Nonlinear regression parameter estimates with ${nlCiLabel} confidence intervals (${escapeLatexText(summary.title)}).}`,
      `  \\label{${tabLabel}-params}`,
      '  \\begin{tabular}{llp{6.5cm}r}',
      '    \\toprule',
      `    Series & Model & Parameter Estimates (${nlCiLabel} CI) & $R^2$ \\\\`,
      '    \\midrule',
      ...nlDetailRows,
      '    \\bottomrule',
      '  \\end{tabular}',
      '\\end{table}',
    );
  }

  const tableTex = tableLines.join('\n') + '\n';

  const figureTex = [
    '\\begin{figure}[htbp]',
    '  \\centering',
    `  \\includegraphics[width=${widthMm}mm]{${slug}.pdf}`,
    `  \\caption{${figCaptionTex}}`,
    `  \\label{${figLabel}}`,
    '\\end{figure}',
    '',
  ].join('\n');

  const methodsTex = [
    '\\subsection*{Statistical Analysis}',
    escapeLatexText(summary.methodsParagraph),
    '',
  ].join('\n');

  const fullTex = [
    `% Generated by ${summary.software} on ${summary.dateIso}`,
    '% Required preamble packages: \\usepackage{booktabs,graphicx,amsmath}',
    '',
    tableTex.trimEnd(),
    '',
    figureTex.trimEnd(),
    '',
    methodsTex.trimEnd(),
    '',
  ].join('\n');

  return {
    format: 'latex',
    filename: `${slug}.tex`,
    tableTex,
    figureTex,
    methodsTex,
    fullTex,
  };
}

// ============================================================================
// 6. Unified Multi-ELN Dispatcher (`exportElnPackage`)
// ============================================================================

function normalizeElnFormat(format: ElnFormat | string): NormalizedElnFormat {
  const norm = format.trim().toLowerCase();
  switch (norm) {
    case 'notion':
      return 'notion';
    case 'obsidian':
      return 'obsidian';
    case 'benchling':
      return 'benchling';
    case 'elabftw':
      return 'elabftw';
    case 'ro-crate-eln':
    case 'ro-crate':
    case 'eln':
      return 'ro-crate-eln';
    case 'quarto':
    case 'qmd':
      return 'quarto';
    case 'jupyter':
    case 'ipynb':
      return 'jupyter';
    case 'latex':
    case 'overleaf':
    case 'tex':
      return 'latex';
    default:
      throw new Error(
        `Unsupported ELN export format "${format}". Expected one of: notion, obsidian, benchling, elabftw, ro-crate-eln, ro-crate, quarto, jupyter, latex.`,
      );
  }
}

/**
 * Unified Multi-ELN exporter dispatching any `SigCurveWorkspace` to Notion, Obsidian,
 * Benchling, eLabFTW, RO-Crate 1.1 `.eln`, Quarto `.qmd`, Jupyter `.ipynb`, or Overleaf LaTeX `.tex`.
 */
export function exportElnPackage(
  workspace: SigCurveWorkspace,
  format: ElnFormat,
  options: ElnExportOptions = {},
): ElnPackageOutput {
  const norm = normalizeElnFormat(format);

  switch (norm) {
    case 'notion': {
      const summary = extractWorkspaceExperimentSummary(workspace, {
        title: options.title,
        methodsParagraph: options.methodsParagraph,
        createdAt: options.createdAt,
        plotId: options.plotId,
        tableId: options.tableId,
        analysisId: options.analysisId,
      });
      const markdown = exportNotionMarkdown({
        workspace: summary.evaluatedWorkspace,
        title: summary.title,
        notes: options.notes,
        methodsParagraph: summary.methodsParagraph,
        embedUrl: options.embedUrl,
        createdAt: options.createdAt,
        plotId: options.plotId,
        tableId: options.tableId,
        analysisId: options.analysisId,
      });
      const databaseRowPayload = buildNotionDatabaseRowPayload(summary.evaluatedWorkspace, {
        databaseId: options.notionDatabaseId,
        title: summary.title,
        notes: options.notes,
        methodsParagraph: summary.methodsParagraph,
        embedUrl: options.embedUrl,
        createdAt: options.createdAt,
        plotId: options.plotId,
        tableId: options.tableId,
        analysisId: options.analysisId,
      });
      return {
        format: 'notion',
        filename: `${slugifyFile(summary.title)}.notion.md`,
        mimeType: 'text/markdown',
        text: markdown,
        attachments: {
          'database-row.notion.json': JSON.stringify(databaseRowPayload.payload, null, 2) + '\n',
        },
        detail: {
          format: 'notion',
          markdown,
          databaseRowPayload,
          embedUrl: options.embedUrl,
        },
      };
    }

    case 'obsidian': {
      const bundle = exportObsidianBundle(workspace, options);
      return {
        format: 'obsidian',
        filename: bundle.filename,
        mimeType: 'text/markdown',
        text: bundle.markdown,
        attachments: bundle.attachments,
        detail: bundle,
      };
    }

    case 'benchling': {
      const entry = exportBenchlingEntry(workspace, options);
      return {
        format: 'benchling',
        filename: entry.filename,
        mimeType: 'text/html',
        text: entry.html,
        attachments: {
          [entry.jsonFilename]: JSON.stringify(entry.apiPayload, null, 2) + '\n',
        },
        detail: entry,
      };
    }

    case 'elabftw': {
      const exp = exportElabFtwExperiment(workspace, options);
      return {
        format: 'elabftw',
        filename: exp.filename,
        mimeType: 'application/json',
        text: exp.json,
        detail: exp,
      };
    }

    case 'ro-crate-eln': {
      const archive = exportRoCrateElnArchive(workspace, options);
      return {
        format: 'ro-crate-eln',
        filename: archive.filename,
        mimeType: 'application/zip',
        bytes: archive.bytes,
        text: JSON.stringify(archive.metadata, null, 2) + '\n',
        detail: archive,
      };
    }

    case 'quarto': {
      const doc = exportQuartoDocument(workspace, options);
      return {
        format: 'quarto',
        filename: doc.filename,
        mimeType: 'text/markdown',
        text: doc.qmd,
        detail: doc,
      };
    }

    case 'jupyter': {
      const nb = exportJupyterNotebook(workspace, options);
      return {
        format: 'jupyter',
        filename: nb.filename,
        mimeType: 'application/x-ipynb+json',
        text: nb.json,
        detail: nb,
      };
    }

    case 'latex': {
      const tex = exportOverleafLatex(workspace, options);
      return {
        format: 'latex',
        filename: tex.filename,
        mimeType: 'application/x-tex',
        text: tex.fullTex,
        detail: tex,
      };
    }
  }
}
