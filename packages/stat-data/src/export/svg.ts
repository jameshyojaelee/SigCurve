/**
 * Illustrator / Figma / Inkscape-Clean Layered SVG Exporter & Structural Auditor.
 *
 * Guarantees publication vector fidelity:
 * - Physical `mm` width/height + matching numeric `viewBox`
 * - Semantic `<g id="layer-...">` hierarchy (background, grid, bars, axes, confidence-bands,
 *   fit-curves, error-bars, data-points, brackets, legend, annotations)
 * - Live editable `<text>` (never wrapped in superfluous `<clipPath>`, never outlined unless opt-in)
 * - `stroke-linecap="square"` on axis L-joins so corners never notch
 * - Optional programmatic audit (`auditPublicationSvg`) verifying zero Illustrator/Figma quirks
 */

import {
  PT_TO_MM,
  SIGCURVE_ENGINE_VERSION,
  estimateTextWidthMm,
  renderSceneToSvg,
  sanitizeXmlString,
  summarizeWorkspaceReproducibility,
  type ComputedWorkspaceSnapshot,
  type ReproducibilityLockStatus,
  type SceneDocument,
  type SigCurveWorkspace,
  type SvgRenderOptions,
} from '@sigcurve/stat-core';

export const SIGCURVE_PROVENANCE_NS = 'https://sigcurve.org/ns/provenance/1';

export interface FigureProvenanceMetadata {
  engineVersion: string;
  software?: string;
  workspaceId?: string;
  workspaceName?: string;
  figureTitle?: string;
  rawDataSha256?: string;
  resultsSha256?: string;
  workspaceContentSha256?: string;
  methodIds?: string[];
  lockStatus?: ReproducibilityLockStatus;
  aiDataMutationCount?: number;
  aiExclusionMutationCount?: number;
  aiTransformMutationCount?: number;
  aiUnclassifiedActionCount?: number;
  disclosure?: string;
  exportedAt?: string;
}

/**
 * Build standardized SVG/PDF figure provenance metadata from a workspace and optional fresh snapshot.
 * Always preserves the true `workspace.name` separately from `figureTitle`.
 */
export function buildFigureProvenanceMetadata(
  workspace: SigCurveWorkspace,
  snapshot?: ComputedWorkspaceSnapshot,
  options: {
    figureTitle?: string;
    exportedAt?: string;
    errors?: Record<string, string>;
  } = {},
): FigureProvenanceMetadata {
  const repro = summarizeWorkspaceReproducibility(workspace, snapshot, options.errors);
  const methodIdSet = new Set<string>();
  const resultsMap = snapshot?.results ?? {};
  for (const res of Object.values(resultsMap)) {
    const algId = res?.methodSignature?.algorithmId;
    if (algId) methodIdSet.add(algId);
  }
  const methodIds = [...methodIdSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const cleanFigureTitle = options.figureTitle?.trim();

  return {
    software: 'SigCurve',
    engineVersion: repro.engineVersion || SIGCURVE_ENGINE_VERSION,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    ...(cleanFigureTitle ? { figureTitle: cleanFigureTitle } : {}),
    rawDataSha256: repro.rawDataSha256,
    resultsSha256: repro.resultsSha256,
    workspaceContentSha256: repro.workspaceContentSha256,
    ...(methodIds.length > 0 ? { methodIds } : {}),
    ...(options.exportedAt ?? workspace.updatedAt
      ? { exportedAt: options.exportedAt ?? workspace.updatedAt }
      : {}),
    lockStatus: repro.lockVerification.status,
    aiDataMutationCount: repro.aiDataMutations.length,
    aiExclusionMutationCount: repro.aiExclusionMutations.length,
    aiTransformMutationCount: repro.aiTransformMutations.length,
    aiUnclassifiedActionCount: repro.aiUnclassifiedActions.length,
    disclosure: repro.disclosureStatement,
  };
}

export interface PublicationSvgOptions extends SvgRenderOptions {
  /** Include Inkscape/Illustrator metadata comment header. Default: false. */
  includeGeneratorComment?: boolean;
  /** Optional embedded XML `<metadata id="sigcurve-provenance">` fingerprint for reproducibility. */
  provenanceMetadata?: FigureProvenanceMetadata;
}

export interface SvgAuditResult {
  valid: boolean;
  hasPhysicalMmDimensions: boolean;
  hasMatchingViewBox: boolean;
  layerIds: string[];
  textElementCount: number;
  clippedTextCount: number;
  hasSquareAxisLinecap: boolean;
  invisibleMarkerCount: number;
  viewBoxOverflowCount: number;
  warnings: string[];
}

const XML_ENTITY_RE = /&(?:amp|lt|gt|quot|apos|#(\d+)|#x([0-9a-fA-F]+));/g;

function decodeBasicXmlEntities(s: string): string {
  return s.replace(XML_ENTITY_RE, (match, dec: string | undefined, hex: string | undefined) => {
    if (match === '&amp;') return '&';
    if (match === '&lt;') return '<';
    if (match === '&gt;') return '>';
    if (match === '&quot;') return '"';
    if (match === '&apos;') return "'";
    const code = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex!, 16);
    if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return match;
  });
}

function getAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}="([^"]*)"`, 'i');
  const m = re.exec(attrs);
  return m ? m[1] : undefined;
}

function isWhiteColor(color: string | undefined): boolean {
  if (!color) return false;
  const c = color.trim().toLowerCase().replace(/\s+/g, '');
  return c === '#fff' || c === '#ffffff' || c === 'white' || c === 'rgb(255,255,255)';
}

function parseFontSizeMm(fontSizeAttr: string | undefined): number {
  if (!fontSizeAttr) return 7 * PT_TO_MM;
  const trimmed = fontSizeAttr.trim().toLowerCase();
  if (trimmed.endsWith('pt')) {
    const pt = Number.parseFloat(trimmed.slice(0, -2));
    return Number.isFinite(pt) ? pt * PT_TO_MM : 7 * PT_TO_MM;
  }
  const mm = Number.parseFloat(trimmed);
  return Number.isFinite(mm) ? mm : 7 * PT_TO_MM;
}

/** Visible characters of a `<text>` element: drop inline `<tspan>` tags, then decode entities. */
function visibleTextContent(rawText: string): string {
  return decodeBasicXmlEntities(rawText.replace(/<\/?tspan\b[^>]*>/gi, '')).trim();
}

function computeTextBoundsMm(
  attrs: string,
  rawText: string,
  tx: number,
  ty: number,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const x = Number.parseFloat(getAttr(attrs, 'x') ?? '');
  const y = Number.parseFloat(getAttr(attrs, 'y') ?? '');
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const text = visibleTextContent(rawText);
  if (!text) return null;

  const fontSizeMm = parseFontSizeMm(getAttr(attrs, 'font-size'));
  const fontSizePt = fontSizeMm / PT_TO_MM;
  const weight = getAttr(attrs, 'font-weight');
  const bold = weight === 'bold' || Number(weight) >= 600;
  const w = estimateTextWidthMm(text, fontSizePt, bold);
  const h = fontSizeMm;

  const anchor = (getAttr(attrs, 'text-anchor') ?? 'start').toLowerCase();
  let x1 = x;
  let x2 = x + w;
  if (anchor === 'middle') {
    x1 = x - w / 2;
    x2 = x + w / 2;
  } else if (anchor === 'end') {
    x1 = x - w;
    x2 = x;
  }

  const baseline = (getAttr(attrs, 'dominant-baseline') ?? 'auto').toLowerCase();
  let y1 = y - h * 0.85;
  let y2 = y + h * 0.15;
  if (baseline === 'central' || baseline === 'middle') {
    y1 = y - h * 0.5;
    y2 = y + h * 0.5;
  } else if (baseline === 'hanging') {
    y1 = y;
    y2 = y + h;
  }

  let corners: Array<[number, number]> = [
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
  ];

  const transform = getAttr(attrs, 'transform');
  if (transform) {
    const rotMatch = /rotate\(\s*(-?[0-9.]+)(?:[\s,]+(-?[0-9.]+)[\s,]+(-?[0-9.]+))?\s*\)/i.exec(transform);
    if (rotMatch) {
      const deg = Number.parseFloat(rotMatch[1]);
      const cx = rotMatch[2] !== undefined ? Number.parseFloat(rotMatch[2]) : 0;
      const cy = rotMatch[3] !== undefined ? Number.parseFloat(rotMatch[3]) : 0;
      if (Number.isFinite(deg) && Number.isFinite(cx) && Number.isFinite(cy)) {
        const rad = (deg * Math.PI) / 180;
        const cosA = Math.cos(rad);
        const sinA = Math.sin(rad);
        corners = corners.map(([px, py]) => {
          const dx = px - cx;
          const dy = py - cy;
          return [cx + dx * cosA - dy * sinA, cy + dx * sinA + dy * cosA];
        });
      }
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of corners) {
    const gx = px + tx;
    const gy = py + ty;
    if (gx < minX) minX = gx;
    if (gy < minY) minY = gy;
    if (gx > maxX) maxX = gx;
    if (gy > maxY) maxY = gy;
  }
  return { minX, minY, maxX, maxY };
}

function escapeXmlAttr(value: string): string {
  return sanitizeXmlString(value)
    .replace(/[\r\n\t]+/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .trim();
}

function buildSvgProvenanceMetadataXml(meta: FigureProvenanceMetadata): string {
  const attrs: string[] = [
    `xmlns:sigcurve="${SIGCURVE_PROVENANCE_NS}"`,
    `engine-version="${escapeXmlAttr(meta.engineVersion)}"`,
  ];
  if (meta.software) attrs.push(`software="${escapeXmlAttr(meta.software)}"`);
  if (meta.workspaceId) attrs.push(`workspace-id="${escapeXmlAttr(meta.workspaceId)}"`);
  if (meta.workspaceName) attrs.push(`workspace="${escapeXmlAttr(meta.workspaceName)}"`);
  if (meta.figureTitle) attrs.push(`figure-title="${escapeXmlAttr(meta.figureTitle)}"`);
  if (meta.rawDataSha256) attrs.push(`raw-data-sha256="${escapeXmlAttr(meta.rawDataSha256)}"`);
  if (meta.resultsSha256) attrs.push(`results-sha256="${escapeXmlAttr(meta.resultsSha256)}"`);
  if (meta.workspaceContentSha256) {
    attrs.push(`workspace-content-sha256="${escapeXmlAttr(meta.workspaceContentSha256)}"`);
  }
  if (meta.methodIds && meta.methodIds.length > 0) {
    attrs.push(`method-ids="${escapeXmlAttr(meta.methodIds.join(','))}"`);
  }
  if (meta.lockStatus) attrs.push(`lock-status="${escapeXmlAttr(meta.lockStatus)}"`);
  if (typeof meta.aiDataMutationCount === 'number' && Number.isFinite(meta.aiDataMutationCount)) {
    attrs.push(`ai-data-mutations="${Math.max(0, Math.trunc(meta.aiDataMutationCount))}"`);
  }
  if (
    typeof meta.aiExclusionMutationCount === 'number' &&
    Number.isFinite(meta.aiExclusionMutationCount)
  ) {
    attrs.push(`ai-exclusion-mutations="${Math.max(0, Math.trunc(meta.aiExclusionMutationCount))}"`);
  }
  if (
    typeof meta.aiTransformMutationCount === 'number' &&
    Number.isFinite(meta.aiTransformMutationCount)
  ) {
    attrs.push(`ai-transform-mutations="${Math.max(0, Math.trunc(meta.aiTransformMutationCount))}"`);
  }
  if (
    typeof meta.aiUnclassifiedActionCount === 'number' &&
    Number.isFinite(meta.aiUnclassifiedActionCount)
  ) {
    attrs.push(
      `ai-unclassified-actions="${Math.max(0, Math.trunc(meta.aiUnclassifiedActionCount))}"`,
    );
  }
  if (meta.disclosure) attrs.push(`disclosure="${escapeXmlAttr(meta.disclosure)}"`);
  if (meta.exportedAt) attrs.push(`exported-at="${escapeXmlAttr(meta.exportedAt)}"`);
  return `  <metadata id="sigcurve-provenance">\n    <sigcurve:provenance ${attrs.join(' ')} />\n  </metadata>\n`;
}

function parseXmlTagAttributes(rawAttrs: string): Map<string, string> {
  const map = new Map<string, string>();
  let i = 0;
  const len = rawAttrs.length;
  while (i < len) {
    while (i < len && /\s/.test(rawAttrs[i]!)) i++;
    if (i >= len || rawAttrs[i] === '/') break;
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(rawAttrs[i]!)) i++;
    const name = rawAttrs.slice(nameStart, i);
    if (!name) {
      i++;
      continue;
    }
    while (i < len && /\s/.test(rawAttrs[i]!)) i++;
    if (rawAttrs[i] !== '=') continue;
    i++;
    while (i < len && /\s/.test(rawAttrs[i]!)) i++;
    const quote = rawAttrs[i];
    if (quote !== '"' && quote !== "'") continue;
    i++;
    const valStart = i;
    while (i < len && rawAttrs[i] !== quote) i++;
    if (i >= len) break;
    const val = rawAttrs.slice(valStart, i);
    i++;
    if (!map.has(name)) {
      map.set(name, decodeBasicXmlEntities(val));
    }
  }
  return map;
}

/**
 * Linear-time, comment/CDATA-skipping, quote-aware, namespace-aware extractor for
 * embedded `<sigcurve:provenance ...>` metadata in exported SVGs.
 */
export function extractSvgProvenanceMetadata(svg: string): FigureProvenanceMetadata | null {
  const len = svg.length;
  const nsPrefixMap = new Map<string, string>();
  let i = 0;

  while (i < len) {
    const lt = svg.indexOf('<', i);
    if (lt < 0) break;

    if (svg.startsWith('<!--', lt)) {
      const end = svg.indexOf('-->', lt + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (svg.startsWith('<![CDATA[', lt)) {
      const end = svg.indexOf(']]>', lt + 9);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (svg.startsWith('<?', lt)) {
      const end = svg.indexOf('?>', lt + 2);
      if (end < 0) break;
      i = end + 2;
      continue;
    }
    if (svg.startsWith('</', lt) || svg.startsWith('<!', lt)) {
      const end = svg.indexOf('>', lt + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }

    // Read opening tag name
    let pos = lt + 1;
    while (pos < len && !/[\s/>]/.test(svg[pos]!)) pos++;
    const tagName = svg.slice(lt + 1, pos);

    // Scan quote-safely to matching `>`
    const attrStart = pos;
    let inQuote: string | null = null;
    while (pos < len) {
      const ch = svg[pos]!;
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === '>') {
        break;
      }
      pos++;
    }
    if (pos >= len) break;
    const rawAttrs = svg.slice(attrStart, pos);
    i = pos + 1;

    // Track xmlns prefix declarations from ancestor elements (e.g. ElementTree re-saves `xmlns:ns1="..."` on `<svg>`)
    if (rawAttrs.includes('xmlns')) {
      const parsed = parseXmlTagAttributes(rawAttrs);
      for (const [k, v] of parsed.entries()) {
        if (k === 'xmlns') nsPrefixMap.set('', v);
        else if (k.startsWith('xmlns:')) nsPrefixMap.set(k.slice(6), v);
      }
    }

    const colonIdx = tagName.indexOf(':');
    const prefix = colonIdx >= 0 ? tagName.slice(0, colonIdx) : '';
    const localName = colonIdx >= 0 ? tagName.slice(colonIdx + 1) : tagName;
    if (localName.toLowerCase() !== 'provenance') continue;

    const attrs = parseXmlTagAttributes(rawAttrs);
    const localNs =
      (prefix ? attrs.get(`xmlns:${prefix}`) : attrs.get('xmlns')) ??
      nsPrefixMap.get(prefix);
    const isSigCurveProvenance =
      localNs === SIGCURVE_PROVENANCE_NS ||
      (prefix.toLowerCase() === 'sigcurve' && localNs === undefined);
    if (!isSigCurveProvenance) continue;

    const engineVersion = attrs.get('engine-version');
    if (!engineVersion) continue;

    const parseNonNegInt = (raw: string | undefined): number | undefined =>
      raw !== undefined && /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : undefined;

    const validLockStatuses = new Set<ReproducibilityLockStatus>([
      'unlocked',
      'verified',
      'verified_numeric',
      'data_modified',
      'analysis_modified',
      'results_drifted',
      'invalid_lock',
    ]);
    const lockRaw = attrs.get('lock-status') as ReproducibilityLockStatus | undefined;
    const lockStatus = lockRaw && validLockStatuses.has(lockRaw) ? lockRaw : undefined;

    const software = attrs.get('software');
    const workspaceId = attrs.get('workspace-id');
    const workspaceName = attrs.get('workspace');
    const figureTitle = attrs.get('figure-title');
    const rawDataSha256 = attrs.get('raw-data-sha256');
    const resultsSha256 = attrs.get('results-sha256');
    const workspaceContentSha256 = attrs.get('workspace-content-sha256');
    const methodIdsRaw = attrs.get('method-ids');
    const aiDataMutationCount = parseNonNegInt(attrs.get('ai-data-mutations'));
    const aiExclusionMutationCount = parseNonNegInt(attrs.get('ai-exclusion-mutations'));
    const aiTransformMutationCount = parseNonNegInt(attrs.get('ai-transform-mutations'));
    const aiUnclassifiedActionCount = parseNonNegInt(attrs.get('ai-unclassified-actions'));
    const disclosure = attrs.get('disclosure');
    const exportedAt = attrs.get('exported-at');

    return {
      engineVersion,
      ...(software ? { software } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(workspaceName ? { workspaceName } : {}),
      ...(figureTitle ? { figureTitle } : {}),
      ...(rawDataSha256 ? { rawDataSha256 } : {}),
      ...(resultsSha256 ? { resultsSha256 } : {}),
      ...(workspaceContentSha256 ? { workspaceContentSha256 } : {}),
      ...(methodIdsRaw
        ? {
            methodIds: methodIdsRaw
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          }
        : {}),
      ...(lockStatus ? { lockStatus } : {}),
      ...(aiDataMutationCount !== undefined ? { aiDataMutationCount } : {}),
      ...(aiExclusionMutationCount !== undefined ? { aiExclusionMutationCount } : {}),
      ...(aiTransformMutationCount !== undefined ? { aiTransformMutationCount } : {}),
      ...(aiUnclassifiedActionCount !== undefined ? { aiUnclassifiedActionCount } : {}),
      ...(disclosure ? { disclosure } : {}),
      ...(exportedAt ? { exportedAt } : {}),
    };
  }

  return null;
}

/**
 * Export a `SceneDocument` to an Illustrator / Figma / Inkscape-clean SVG string.
 */
export function exportSceneToSvg(
  doc: SceneDocument,
  options: PublicationSvgOptions = {},
): string {
  let svg = renderSceneToSvg(doc, {
    xmlDeclaration: options.xmlDeclaration ?? true,
    pretty: options.pretty ?? true,
    fontSizeMode: options.fontSizeMode ?? 'mm-unitless',
    includeEmptyLayers: options.includeEmptyLayers ?? false,
    svgClassName: options.svgClassName,
  });

  if (options.provenanceMetadata) {
    const openMatch = /<svg\b[^>]*>/.exec(svg);
    if (openMatch && openMatch.index !== undefined) {
      let insertAt = openMatch.index + openMatch[0].length;
      // Place <metadata> immediately after <title>...</title> when present (SVG best practice)
      const afterOpen = svg.slice(insertAt);
      const titleMatch = /^\s*<title\b[^>]*>[\s\S]*?<\/title>/.exec(afterOpen);
      if (titleMatch) {
        insertAt += titleMatch[0].length;
      }
      const metaXml = `\n${buildSvgProvenanceMetadataXml(options.provenanceMetadata)}`;
      svg = svg.slice(0, insertAt) + metaXml + svg.slice(insertAt);
    }
  }

  if (options.includeGeneratorComment) {
    const comment = `<!-- Generated by SigCurve (${doc.widthMm}mm x ${doc.heightMm}mm) -->\n`;
    const idx = svg.indexOf('<svg');
    if (idx >= 0) {
      svg = svg.slice(0, idx) + comment + svg.slice(idx);
    }
  }
  return svg;
}

/**
 * Programmatically audit an SVG string for Illustrator / Figma / journal readiness.
 */
export function auditPublicationSvg(svg: string): SvgAuditResult {
  const warnings: string[] = [];

  const widthMatch = /<svg[^>]*\bwidth="([0-9.]+)mm"/.exec(svg);
  const heightMatch = /<svg[^>]*\bheight="([0-9.]+)mm"/.exec(svg);
  const viewBoxMatch = /<svg[^>]*\bviewBox="0 0 ([0-9.]+) ([0-9.]+)"/.exec(svg);

  const hasPhysicalMmDimensions = Boolean(widthMatch && heightMatch);
  if (!hasPhysicalMmDimensions) {
    warnings.push('Root <svg> is missing physical mm width/height attributes.');
  }

  let hasMatchingViewBox = false;
  if (widthMatch && heightMatch && viewBoxMatch) {
    const wDiff = Math.abs(Number(widthMatch[1]) - Number(viewBoxMatch[1]));
    const hDiff = Math.abs(Number(heightMatch[1]) - Number(viewBoxMatch[2]));
    hasMatchingViewBox = wDiff < 0.05 && hDiff < 0.05;
  }
  if (!hasMatchingViewBox) {
    warnings.push('Root <svg> viewBox does not match physical mm width/height.');
  }

  const hasInvalidXmlChars =
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
      svg,
    );
  if (hasInvalidXmlChars) {
    warnings.push('SVG contains characters disallowed by XML 1.0 (control chars, U+FFFE/U+FFFF, or lone surrogates).');
  }

  // Strip comments, then self-closing <defs/> / <metadata/>, then paired <defs> / <metadata>
  const bodySvg = svg
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<defs\b[^>]*\/\s*>/gi, '')
    .replace(/<metadata\b[^>]*\/\s*>/gi, '')
    .replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/gi, '')
    .replace(/<metadata\b[^>]*>[\s\S]*?<\/metadata>/gi, '');

  const layerIds: string[] = [];
  const layerRe = /<g\s+id="(layer-[a-z0-9-]+)"/gi;
  let m: RegExpExecArray | null;
  while ((m = layerRe.exec(bodySvg)) !== null) {
    layerIds.push(m[1]);
  }
  if (layerIds.length === 0) {
    warnings.push('SVG contains no semantic <g id="layer-..."> groups.');
  }

  const textMatches = bodySvg.match(/<text\b[^>]*>/g) ?? [];
  const textElementCount = textMatches.length;

  const vbW = viewBoxMatch ? Number(viewBoxMatch[1]) : Number.NaN;
  const vbH = viewBoxMatch ? Number(viewBoxMatch[2]) : Number.NaN;
  const hasVb = Number.isFinite(vbW) && Number.isFinite(vbH) && vbW > 0 && vbH > 0;
  const boundsTolMm = 0.85;

  // Track <g> clip-path & translate stack while auditing:
  // 1. Clipped <text> elements
  // 2. Invisible white-on-white markers (`fill="none"` with white `stroke`)
  // 3. Unclipped elements overflowing the root SVG viewBox
  let clippedTextCount = 0;
  let invisibleMarkerCount = 0;
  let viewBoxOverflowCount = 0;
  const overflowSamples: string[] = [];

  const gStack: Array<{ clipped: boolean; tx: number; ty: number }> = [];
  const currentState = () =>
    gStack.length > 0 ? gStack[gStack.length - 1] : { clipped: false, tx: 0, ty: 0 };

  const recordOverflow = (desc: string) => {
    viewBoxOverflowCount++;
    if (overflowSamples.length < 5) {
      overflowSamples.push(desc);
    }
  };

  const tokenRe =
    /<text\b([^>]*)>([\s\S]*?)<\/text>|<(\/?)(g|path|line|rect|circle|polyline|polygon)\b([^>]*)>/gi;
  let tm: RegExpExecArray | null;
  while ((tm = tokenRe.exec(bodySvg)) !== null) {
    if (tm[1] !== undefined) {
      // Matched <text attrs>content</text>
      const attrs = tm[1];
      const textContent = tm[2] ?? '';
      const st = currentState();
      const isClipped = st.clipped || /\bclip-path=/.test(attrs);
      if (isClipped) {
        clippedTextCount++;
      } else if (hasVb) {
        const b = computeTextBoundsMm(attrs, textContent, st.tx, st.ty);
        if (
          b &&
          (b.minX < -boundsTolMm ||
            b.maxX > vbW + boundsTolMm ||
            b.minY < -boundsTolMm ||
            b.maxY > vbH + boundsTolMm)
        ) {
          recordOverflow(
            `<text "${visibleTextContent(textContent).slice(0, 28)}"> [${b.minX.toFixed(1)}, ${b.minY.toFixed(1)} .. ${b.maxX.toFixed(1)}, ${b.maxY.toFixed(1)}] outside [0..${vbW}, 0..${vbH}]`,
          );
        }
      }
      continue;
    }

    const isClose = tm[3] === '/';
    const name = tm[4].toLowerCase();
    const attrs = tm[5] ?? '';
    const isSelfClose = /\/\s*$/.test(attrs);

    if (name === 'g') {
      if (isClose) {
        if (gStack.length > 0) gStack.pop();
      } else if (!isSelfClose) {
        const prev = currentState();
        let dx = 0;
        let dy = 0;
        const tr = getAttr(attrs, 'transform');
        if (tr) {
          const mTr = /translate\(\s*(-?[0-9.]+)(?:[\s,]+(-?[0-9.]+))?\s*\)/i.exec(tr);
          if (mTr) {
            dx = Number.parseFloat(mTr[1]) || 0;
            dy = mTr[2] !== undefined ? Number.parseFloat(mTr[2]) || 0 : 0;
          }
        }
        gStack.push({
          clipped: prev.clipped || /\bclip-path=/.test(attrs),
          tx: prev.tx + dx,
          ty: prev.ty + dy,
        });
      }
      continue;
    }

    if (isClose) continue;

    // Check invisible white-on-white strokes (`fill="none"` + white `stroke`)
    const fillAttr = getAttr(attrs, 'fill')?.trim().toLowerCase();
    const strokeAttr = getAttr(attrs, 'stroke');
    if (fillAttr === 'none' && isWhiteColor(strokeAttr)) {
      invisibleMarkerCount++;
    }

    // Check unclipped <rect> and <line> viewBox bounds
    const st = currentState();
    const isClipped = st.clipped || /\bclip-path=/.test(attrs);
    if (!isClipped && hasVb) {
      if (name === 'rect') {
        const x = Number.parseFloat(getAttr(attrs, 'x') ?? '');
        const y = Number.parseFloat(getAttr(attrs, 'y') ?? '');
        const w = Number.parseFloat(getAttr(attrs, 'width') ?? '');
        const h = Number.parseFloat(getAttr(attrs, 'height') ?? '');
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h)) {
          const gx1 = st.tx + x;
          const gy1 = st.ty + y;
          const gx2 = gx1 + w;
          const gy2 = gy1 + h;
          if (
            gx1 < -boundsTolMm ||
            gx2 > vbW + boundsTolMm ||
            gy1 < -boundsTolMm ||
            gy2 > vbH + boundsTolMm
          ) {
            recordOverflow(
              `<rect> [${gx1.toFixed(1)}, ${gy1.toFixed(1)} .. ${gx2.toFixed(1)}, ${gy2.toFixed(1)}] outside [0..${vbW}, 0..${vbH}]`,
            );
          }
        }
      } else if (name === 'line') {
        const x1 = Number.parseFloat(getAttr(attrs, 'x1') ?? '');
        const y1 = Number.parseFloat(getAttr(attrs, 'y1') ?? '');
        const x2 = Number.parseFloat(getAttr(attrs, 'x2') ?? '');
        const y2 = Number.parseFloat(getAttr(attrs, 'y2') ?? '');
        if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
          const minX = st.tx + Math.min(x1, x2);
          const maxX = st.tx + Math.max(x1, x2);
          const minY = st.ty + Math.min(y1, y2);
          const maxY = st.ty + Math.max(y1, y2);
          if (
            minX < -boundsTolMm ||
            maxX > vbW + boundsTolMm ||
            minY < -boundsTolMm ||
            maxY > vbH + boundsTolMm
          ) {
            recordOverflow(
              `<line> [${minX.toFixed(1)}, ${minY.toFixed(1)} .. ${maxX.toFixed(1)}, ${maxY.toFixed(1)}] outside [0..${vbW}, 0..${vbH}]`,
            );
          }
        }
      }
    }
  }

  if (clippedTextCount > 0) {
    warnings.push(`${clippedTextCount} <text> elements have superfluous clip-path attributes or clipped group ancestors.`);
  }
  if (invisibleMarkerCount > 0) {
    warnings.push(`${invisibleMarkerCount} geometry elements have invisible fill="none" with white stroke.`);
  }
  if (viewBoxOverflowCount > 0) {
    warnings.push(
      `${viewBoxOverflowCount} unclipped SVG elements overflow the viewBox bounds (${overflowSamples.join('; ')}).`,
    );
  }

  const hasSquareAxisLinecap = /stroke-linecap="square"/.test(svg);

  return {
    valid:
      !hasInvalidXmlChars &&
      hasPhysicalMmDimensions &&
      hasMatchingViewBox &&
      layerIds.length > 0 &&
      clippedTextCount === 0 &&
      invisibleMarkerCount === 0 &&
      viewBoxOverflowCount === 0,
    hasPhysicalMmDimensions,
    hasMatchingViewBox,
    layerIds,
    textElementCount,
    clippedTextCount,
    hasSquareAxisLinecap,
    invisibleMarkerCount,
    viewBoxOverflowCount,
    warnings,
  };
}
