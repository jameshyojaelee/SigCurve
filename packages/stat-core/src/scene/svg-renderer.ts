/**
 * Deterministic, Illustrator/Figma/Inkscape-Clean SVG Renderer for SceneDocument.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Key publication guarantees:
 * - Physical width/height in `mm` + matching numeric `viewBox="0 0 W H"` (1 user unit = 1 mm)
 * - Semantic `<g id="layer-...">` groups (never flattened)
 * - Live editable `<text>` elements in physical `pt` (converted accurately to mm font-size or pt)
 *   with ZERO superfluous `<clipPath>` wrappers around text!
 * - `stroke-linecap="square"` supported natively on axis joins
 * - Deterministic fixed-precision formatting for clean git diffs
 */

import {
  PT_TO_MM,
  type PathCommand,
  type SceneDocument,
  type SceneNode,
  type SceneStyle,
} from './types.js';
import {
  RICH_TEXT_BASELINE_OFFSET,
  RICH_TEXT_SCRIPT_SCALE,
  hasRichTextMarkup,
  parseRichTextRuns,
  stripRichTextMarkup,
} from './rich-text.js';

export interface SvgRenderOptions {
  /** Include XML declaration (`<?xml version="1.0" encoding="UTF-8"?>`). Default: true. */
  xmlDeclaration?: boolean;
  /** Pretty-print with 2-space indentation. Default: true. */
  pretty?: boolean;
  /** Emit font-size in user-unit mm (`pt * 25.4/72`, exact across SVG engines/Illustrator/browsers) or CSS `pt`. Default: 'mm-unitless' (exact in viewBox mm space). */
  fontSizeMode?: 'mm-unitless' | 'pt';
  /** Optional custom CSS class on root `<svg>`. */
  svgClassName?: string;
  /** Emit empty semantic layers so Illustrator layer tree is always complete. Default: false. */
  includeEmptyLayers?: boolean;
  /**
   * Prefix for every `<clipPath>` id and its references. Set a unique value per SVG when several are
   * inlined in one DOM page, where ids are shared. Default: ''.
   */
  clipIdPrefix?: string;
}

/**
 * Replace characters disallowed in XML 1.0 (control chars except TAB/LF/CR, U+FFFE, U+FFFF,
 * and lone UTF-16 surrogates) with U+FFFD so exported SVGs are always well-formed XML.
 */
export function sanitizeXmlString(value: string): string {
  // Replace lone surrogates and invalid XML 1.0 scalar values cleanly
  return value.replace(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '\uFFFD',
  );
}

export function escapeXmlAttr(value: string): string {
  return sanitizeXmlString(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function escapeXmlText(value: string): string {
  return sanitizeXmlString(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function fmt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.abs(n) < 1e-6 ? 0 : Math.round(n * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(3).replace(/\.?0+$/, '');
}

function serializeDataAttrs(dataAttr?: Record<string, string>): string {
  if (!dataAttr) return '';
  const keys = Object.keys(dataAttr).sort();
  let out = '';
  for (const k of keys) {
    const safeKey = k.replace(/[^a-zA-Z0-9_-]/g, '-');
    out += ` data-${safeKey}="${escapeXmlAttr(dataAttr[k])}"`;
  }
  return out;
}

function serializeStyleAttrs(style: SceneStyle, defaultFill = 'none'): string {
  const attrs: string[] = [];
  const fill = style.fill ?? defaultFill;
  attrs.push(`fill="${escapeXmlAttr(fill)}"`);
  if (style.fillOpacity !== undefined && style.fillOpacity < 1) {
    attrs.push(`fill-opacity="${fmt(style.fillOpacity)}"`);
  }
  if (style.stroke && style.stroke !== 'none') {
    attrs.push(`stroke="${escapeXmlAttr(style.stroke)}"`);
    if (style.strokeWidth !== undefined) {
      attrs.push(`stroke-width="${fmt(style.strokeWidth)}"`);
    }
    if (style.strokeOpacity !== undefined && style.strokeOpacity < 1) {
      attrs.push(`stroke-opacity="${fmt(style.strokeOpacity)}"`);
    }
    if (style.strokeDasharray && style.strokeDasharray.length > 0) {
      attrs.push(`stroke-dasharray="${style.strokeDasharray.map(fmt).join(' ')}"`);
    }
    if (style.strokeLinecap) {
      attrs.push(`stroke-linecap="${style.strokeLinecap}"`);
    }
    if (style.strokeLinejoin) {
      attrs.push(`stroke-linejoin="${style.strokeLinejoin}"`);
    }
  }
  if (style.opacity !== undefined && style.opacity < 1) {
    attrs.push(`opacity="${fmt(style.opacity)}"`);
  }
  return attrs.join(' ');
}

export function serializePathCommands(commands: readonly PathCommand[]): string {
  const parts: string[] = [];
  for (const cmd of commands) {
    switch (cmd.op) {
      case 'M':
        parts.push(`M${fmt(cmd.x)} ${fmt(cmd.y)}`);
        break;
      case 'L':
        parts.push(`L${fmt(cmd.x)} ${fmt(cmd.y)}`);
        break;
      case 'C':
        parts.push(
          `C${fmt(cmd.x1)} ${fmt(cmd.y1)} ${fmt(cmd.x2)} ${fmt(cmd.y2)} ${fmt(cmd.x)} ${fmt(cmd.y)}`,
        );
        break;
      case 'Q':
        parts.push(`Q${fmt(cmd.x1)} ${fmt(cmd.y1)} ${fmt(cmd.x)} ${fmt(cmd.y)}`);
        break;
      case 'Z':
        parts.push('Z');
        break;
    }
  }
  return parts.join(' ');
}

/**
 * Inner XML of a `<text>` element. Sub/sup runs become `<tspan>` children on a single line,
 * because whitespace between tspans would render as a visible space.
 */
function renderTextContent(text: string, baseSize: number, unit: string): string {
  // Stripping only resolves escapes and empty groups; any other plain text is unchanged.
  if (!hasRichTextMarkup(text)) return escapeXmlText(stripRichTextMarkup(text));
  let currentOffset = 0;
  return parseRichTextRuns(text)
    .map((run) => {
      // Round absolute offsets, not deltas, so emitted dy values return exactly to the baseline.
      const targetOffset = Number(fmt(RICH_TEXT_BASELINE_OFFSET[run.kind] * baseSize));
      const delta = targetOffset - currentOffset;
      currentOffset = targetOffset;
      const dy = fmt(delta) !== '0' ? ` dy="${fmt(delta)}${unit}"` : '';
      const size =
        run.kind === 'plain' ? '' : ` font-size="${fmt(RICH_TEXT_SCRIPT_SCALE * baseSize)}${unit}"`;
      return `<tspan${dy}${size}>${escapeXmlText(run.text)}</tspan>`;
    })
    .join('');
}

function clipPathAttr(clipId: string, opts: Required<SvgRenderOptions>): string {
  return `clip-path="url(#${escapeXmlAttr(opts.clipIdPrefix + clipId)})"`;
}

function renderNode(
  node: SceneNode,
  indent: string,
  opts: Required<SvgRenderOptions>,
  defaultFontFamily: string,
): string {
  const idAttr = node.id ? ` id="${escapeXmlAttr(node.id)}"` : '';
  const dataAttrs = serializeDataAttrs(node.dataAttr);

  switch (node.kind) {
    case 'rect': {
      const clip = node.clipId ? ` ${clipPathAttr(node.clipId, opts)}` : '';
      const rx = node.rx ? ` rx="${fmt(node.rx)}"` : '';
      const ry = node.ry ? ` ry="${fmt(node.ry)}"` : '';
      return `${indent}<rect${idAttr} x="${fmt(node.x)}" y="${fmt(node.y)}" width="${fmt(node.width)}" height="${fmt(node.height)}"${rx}${ry} ${serializeStyleAttrs(node, 'none')}${clip}${dataAttrs}/>`;
    }
    case 'line': {
      const clip = node.clipId ? ` ${clipPathAttr(node.clipId, opts)}` : '';
      return `${indent}<line${idAttr} x1="${fmt(node.x1)}" y1="${fmt(node.y1)}" x2="${fmt(node.x2)}" y2="${fmt(node.y2)}" ${serializeStyleAttrs(node, 'none')}${clip}${dataAttrs}/>`;
    }
    case 'circle': {
      const clip = node.clipId ? ` ${clipPathAttr(node.clipId, opts)}` : '';
      return `${indent}<circle${idAttr} cx="${fmt(node.cx)}" cy="${fmt(node.cy)}" r="${fmt(node.r)}" ${serializeStyleAttrs(node, '#111114')}${clip}${dataAttrs}/>`;
    }
    case 'polyline':
    case 'polygon': {
      if (node.points.length === 0) return '';
      const clip = node.clipId ? ` ${clipPathAttr(node.clipId, opts)}` : '';
      // Rounding X to 0.001 mm can collapse adjacent samples on steep fits.
      const role = node.dataAttr?.role;
      const coord = role === 'fit-curve' || role === 'confidence-band'
        ? (n: number) => Number.isFinite(n) ? String(Number(n.toFixed(6))) : '0'
        : fmt;
      const pts = node.points.map(([x, y]) => `${coord(x)},${coord(y)}`).join(' ');
      return `${indent}<${node.kind}${idAttr} points="${pts}" ${serializeStyleAttrs(node, 'none')}${clip}${dataAttrs}/>`;
    }
    case 'path': {
      if (node.commands.length === 0) return '';
      const clip = node.clipId ? ` ${clipPathAttr(node.clipId, opts)}` : '';
      const d = serializePathCommands(node.commands);
      return `${indent}<path${idAttr} d="${d}" ${serializeStyleAttrs(node, 'none')}${clip}${dataAttrs}/>`;
    }
    case 'text': {
      // Text is NEVER wrapped in superfluous clipPath so Illustrator/Figma keep it cleanly editable.
      const unit = opts.fontSizeMode === 'pt' ? 'pt' : '';
      const baseSize = opts.fontSizeMode === 'pt' ? node.fontSizePt : node.fontSizePt * PT_TO_MM;
      const fontSizeAttr = `${fmt(baseSize)}${unit}`;
      const isRich = hasRichTextMarkup(node.text);
      // For rich text with non-auto dominant-baseline, shift y explicitly and omit dominant-baseline
      // so browsers don't independently re-center smaller sub/sup <tspan> runs.
      let effectiveY = node.y;
      let emitDominantBaseline = Boolean(node.dominantBaseline && node.dominantBaseline !== 'auto');
      if (isRich && emitDominantBaseline) {
        const sizeMm = node.fontSizePt * PT_TO_MM;
        if (node.dominantBaseline === 'central' || node.dominantBaseline === 'middle') {
          effectiveY = node.y + sizeMm * 0.32;
          emitDominantBaseline = false;
        } else if (node.dominantBaseline === 'hanging') {
          effectiveY = node.y + sizeMm * 0.78;
          emitDominantBaseline = false;
        }
      }
      const attrs: string[] = [
        `x="${fmt(node.x)}"`,
        `y="${fmt(effectiveY)}"`,
        `font-family="${escapeXmlAttr(node.fontFamily ?? defaultFontFamily)}"`,
        `font-size="${fontSizeAttr}"`,
      ];
      if (node.fontWeight && node.fontWeight !== 'normal' && node.fontWeight !== 400) {
        attrs.push(`font-weight="${node.fontWeight}"`);
      }
      if (node.fontStyle && node.fontStyle !== 'normal') {
        attrs.push(`font-style="${node.fontStyle}"`);
      }
      attrs.push(`fill="${escapeXmlAttr(node.fill ?? '#111114')}"`);
      if (node.opacity !== undefined && node.opacity < 1) {
        attrs.push(`opacity="${fmt(node.opacity)}"`);
      }
      if (node.textAnchor && node.textAnchor !== 'start') {
        attrs.push(`text-anchor="${node.textAnchor}"`);
      }
      if (emitDominantBaseline && node.dominantBaseline) {
        attrs.push(`dominant-baseline="${node.dominantBaseline}"`);
      }
      if (node.rotateDeg && Math.abs(node.rotateDeg) > 1e-6) {
        attrs.push(`transform="rotate(${fmt(node.rotateDeg)} ${fmt(node.x)} ${fmt(node.y)})"`);
      }
      return `${indent}<text${idAttr} ${attrs.join(' ')}${dataAttrs}>${renderTextContent(node.text, baseSize, unit)}</text>`;
    }
    case 'group': {
      const attrs: string[] = [];
      if (node.className) attrs.push(`class="${escapeXmlAttr(node.className)}"`);
      if (
        (node.translateX && Math.abs(node.translateX) > 1e-6) ||
        (node.translateY && Math.abs(node.translateY) > 1e-6)
      ) {
        attrs.push(`transform="translate(${fmt(node.translateX ?? 0)} ${fmt(node.translateY ?? 0)})"`);
      }
      if (node.clipId) {
        attrs.push(clipPathAttr(node.clipId, opts));
      }
      if (node.opacity !== undefined && node.opacity < 1) {
        attrs.push(`opacity="${fmt(node.opacity)}"`);
      }
      const attrStr = attrs.length > 0 ? ' ' + attrs.join(' ') : '';
      const childIndent = opts.pretty ? indent + '  ' : '';
      const sep = opts.pretty ? '\n' : '';
      const inner = node.children
        .map((c) => renderNode(c, childIndent, opts, defaultFontFamily))
        .filter((s) => s.length > 0)
        .join(sep);
      if (!inner) return '';
      return `${indent}<g${idAttr}${attrStr}${dataAttrs}>${sep}${inner}${sep}${indent}</g>`;
    }
  }
}

/**
 * Render a `SceneDocument` to a deterministic, Illustrator/Figma/Inkscape-clean SVG string.
 */
export function renderSceneToSvg(doc: SceneDocument, options: SvgRenderOptions = {}): string {
  const opts: Required<SvgRenderOptions> = {
    xmlDeclaration: options.xmlDeclaration ?? true,
    pretty: options.pretty ?? true,
    fontSizeMode: options.fontSizeMode ?? 'mm-unitless',
    svgClassName: options.svgClassName ?? '',
    includeEmptyLayers: options.includeEmptyLayers ?? false,
    clipIdPrefix: options.clipIdPrefix ?? '',
  };

  const nl = opts.pretty ? '\n' : '';
  const i1 = opts.pretty ? '  ' : '';
  const i2 = opts.pretty ? '    ' : '';
  const defaultFont = doc.defaultFontFamily ?? 'Arial, Helvetica, sans-serif';

  const lines: string[] = [];
  if (opts.xmlDeclaration) {
    lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  }

  const classAttr = opts.svgClassName ? ` class="${escapeXmlAttr(opts.svgClassName)}"` : '';
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(doc.widthMm)}mm" height="${fmt(doc.heightMm)}mm" viewBox="0 0 ${fmt(doc.widthMm)} ${fmt(doc.heightMm)}"${classAttr}>`,
  );

  if (doc.metadata?.title) {
    lines.push(`${i1}<title>${escapeXmlText(stripRichTextMarkup(doc.metadata.title))}</title>`);
  }

  // Only emit clipPath defs actually referenced by non-text geometry
  if (doc.clips && doc.clips.length > 0) {
    lines.push(`${i1}<defs>`);
    for (const c of doc.clips) {
      lines.push(
        `${i2}<clipPath id="${escapeXmlAttr(opts.clipIdPrefix + c.id)}"><rect x="${fmt(c.x)}" y="${fmt(c.y)}" width="${fmt(c.width)}" height="${fmt(c.height)}"/></clipPath>`,
      );
    }
    lines.push(`${i1}</defs>`);
  }

  for (const layer of doc.layers) {
    if (layer.nodes.length === 0 && !opts.includeEmptyLayers) continue;
    const layerId = layer.id.startsWith('layer-') ? layer.id : `layer-${layer.id}`;
    const inner = layer.nodes
      .map((n) => renderNode(n, i2, opts, defaultFont))
      .filter((s) => s.length > 0);
    if (inner.length === 0 && !opts.includeEmptyLayers) continue;
    lines.push(`${i1}<g id="${escapeXmlAttr(layerId)}">`);
    if (inner.length > 0) {
      lines.push(inner.join(nl));
    }
    lines.push(`${i1}</g>`);
  }

  lines.push('</svg>');
  return lines.join(nl) + '\n';
}
