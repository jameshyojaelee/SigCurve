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
  estimateTextWidthMm,
  renderSceneToSvg,
  type SceneDocument,
  type SvgRenderOptions,
} from '@sigcurve/stat-core';

export interface PublicationSvgOptions extends SvgRenderOptions {
  /** Include Inkscape/Illustrator metadata comment header. Default: false. */
  includeGeneratorComment?: boolean;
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

function decodeBasicXmlEntities(s: string): string {
  return s
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'");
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

function computeTextBoundsMm(
  attrs: string,
  rawText: string,
  tx: number,
  ty: number,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const x = Number.parseFloat(getAttr(attrs, 'x') ?? '');
  const y = Number.parseFloat(getAttr(attrs, 'y') ?? '');
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const text = decodeBasicXmlEntities(rawText).trim();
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

/**
 * Export a `SceneDocument` to an Illustrator / Figma / Inkscape-clean SVG string.
 */
export function exportSceneToSvg(
  doc: SceneDocument,
  options: PublicationSvgOptions = {},
): string {
  const svg = renderSceneToSvg(doc, {
    xmlDeclaration: options.xmlDeclaration ?? true,
    pretty: options.pretty ?? true,
    fontSizeMode: options.fontSizeMode ?? 'mm-unitless',
    includeEmptyLayers: options.includeEmptyLayers ?? false,
    svgClassName: options.svgClassName,
  });

  if (options.includeGeneratorComment) {
    const comment = `<!-- Generated by SigCurve (${doc.widthMm}mm x ${doc.heightMm}mm) -->\n`;
    const idx = svg.indexOf('<svg');
    if (idx >= 0) {
      return svg.slice(0, idx) + comment + svg.slice(idx);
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

  const layerIds: string[] = [];
  const layerRe = /<g\s+id="(layer-[a-z0-9-]+)"/gi;
  let m: RegExpExecArray | null;
  while ((m = layerRe.exec(svg)) !== null) {
    layerIds.push(m[1]);
  }
  if (layerIds.length === 0) {
    warnings.push('SVG contains no semantic <g id="layer-..."> groups.');
  }

  const textMatches = svg.match(/<text\b[^>]*>/g) ?? [];
  const textElementCount = textMatches.length;

  const vbW = viewBoxMatch ? Number(viewBoxMatch[1]) : Number.NaN;
  const vbH = viewBoxMatch ? Number(viewBoxMatch[2]) : Number.NaN;
  const hasVb = Number.isFinite(vbW) && Number.isFinite(vbH) && vbW > 0 && vbH > 0;
  const boundsTolMm = 0.85;

  // Strip <defs>...</defs> before scanning rendered elements
  const bodySvg = svg.replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/gi, '');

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
            `<text "${decodeBasicXmlEntities(textContent).trim().slice(0, 28)}"> [${b.minX.toFixed(1)}, ${b.minY.toFixed(1)} .. ${b.maxX.toFixed(1)}, ${b.maxY.toFixed(1)}] outside [0..${vbW}, 0..${vbH}]`,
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
