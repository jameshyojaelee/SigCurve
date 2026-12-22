/**
 * Pure-TypeScript PostScript Level 2 EPS Vector Exporter for `SceneDocument`.
 *
 * Emits clean Encapsulated PostScript (`%!PS-Adobe-3.0 EPSF-3.0`) with exact
 * `%%BoundingBox` and `%%HiResBoundingBox` in typographic points for journals
 * requiring `.eps` submission (PNAS, Nature, Science, Cell).
 */

import {
  MM_TO_PT,
  hasRichTextMarkup,
  parseRichTextRuns,
  stripRichTextMarkup,
  type SceneDocument,
  type SceneNode,
  type SceneStyle,
} from '@sigcurve/stat-core';
import { hexToRgb } from '../catalogs/palettes.js';
import { SCRIPT_FONT_SCALE, SCRIPT_RISE, classifyStandardFont } from './pdf.js';

/** Standard PostScript fonts per class: regular, bold, italic. */
const EPS_FONTS = {
  sans: ['/Helvetica', '/Helvetica-Bold', '/Helvetica-Oblique'],
  serif: ['/Times-Roman', '/Times-Bold', '/Times-Italic'],
  mono: ['/Courier', '/Courier-Bold', '/Courier-Oblique'],
} as const;

function fmtPs(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const r = Math.abs(n) < 1e-6 ? 0 : Math.round(n * 1000) / 1000;
  return Number.isInteger(r) ? String(r) : r.toFixed(3).replace(/\.?0+$/, '');
}

/** Blend color over white when opacity < 1 (PostScript Level 2 has no native alpha). */
function colorToPsRgb(color: string | undefined, opacity = 1): string {
  if (!color || color === 'none' || color === 'transparent') return '0 0 0';
  const [r, g, b] = hexToRgb(color);
  const a = Math.max(0, Math.min(1, opacity));
  const br = (r * a + 255 * (1 - a)) / 255;
  const bg = (g * a + 255 * (1 - a)) / 255;
  const bb = (b * a + 255 * (1 - a)) / 255;
  return `${br.toFixed(3)} ${bg.toFixed(3)} ${bb.toFixed(3)}`;
}

const EPS_SUBSCRIPT_MAP: Record<string, string> = {
  '₀': '0',
  '₁': '1',
  '₂': '2',
  '₃': '3',
  '₄': '4',
  '₅': '5',
  '₆': '6',
  '₇': '7',
  '₈': '8',
  '₉': '9',
  '₊': '+',
  '₋': '-',
  '₍': '(',
  '₎': ')',
  'ₐ': 'a',
  'ₑ': 'e',
  'ᵢ': 'i',
  'ₙ': 'n',
  'ₓ': 'x',
};

const EPS_SUPERSCRIPT_MAP: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁺': '+',
  '⁻': '-',
  'ⁿ': 'n',
};

function escapePsString(text: string): string {
  let mapped = text.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿ]+/g, (run) => {
    let body = '';
    for (const ch of run) {
      body += EPS_SUPERSCRIPT_MAP[ch] ?? ch;
    }
    return `^${body}`;
  });
  mapped = mapped.replace(/[₀₁₂₃₄₅₆₇₈₉₊₋₍₎ₐₑᵢₙₓ]/g, (ch) => EPS_SUBSCRIPT_MAP[ch] ?? ch);

  const ascii = mapped
    .replaceAll('−', '-')
    .replaceAll('—', '-')
    .replaceAll('–', '-')
    .replaceAll('±', '+/-')
    .replaceAll('≤', '<=')
    .replaceAll('≥', '>=')
    .replaceAll('≠', '!=')
    .replaceAll('≈', '~=')
    .replaceAll('∞', 'Inf')
    .replaceAll('×', 'x')
    .replaceAll('·', '.')
    .replaceAll('°', ' deg')
    .replaceAll('µ', 'u')
    .replaceAll('μ', 'u')
    .replaceAll('α', 'alpha')
    .replaceAll('β', 'beta')
    .replaceAll('γ', 'gamma')
    .replaceAll('δ', 'delta')
    .replaceAll('Δ', 'Delta')
    .replaceAll('ε', 'eps')
    .replaceAll('η', 'eta')
    .replaceAll('κ', 'kappa')
    .replaceAll('λ', 'lambda')
    .replaceAll('π', 'pi')
    .replaceAll('ρ', 'rho')
    .replaceAll('σ', 'sigma')
    .replaceAll('τ', 'tau')
    .replaceAll('χ', 'chi')
    .replaceAll('ω', 'omega')
    .replaceAll('Ω', 'Ohm')
    .replace(/[^\x20-\x7E]/g, ' ');
  return ascii.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

/**
 * Export a `SceneDocument` to a PostScript Level 2 EPS string.
 */
export function exportSceneToEps(doc: SceneDocument): string {
  const widthPt = doc.widthMm * MM_TO_PT;
  const heightPt = doc.heightMm * MM_TO_PT;
  const toX = (xMm: number) => xMm * MM_TO_PT;
  const toY = (yMm: number) => heightPt - yMm * MM_TO_PT;

  const clipMap = new Map<string, { x: number; y: number; width: number; height: number }>();
  for (const c of doc.clips ?? []) {
    clipMap.set(c.id, c);
  }

  const lines: string[] = [
    '%!PS-Adobe-3.0 EPSF-3.0',
    `%%BoundingBox: 0 0 ${Math.ceil(widthPt)} ${Math.ceil(heightPt)}`,
    `%%HiResBoundingBox: 0.000 0.000 ${fmtPs(widthPt)} ${fmtPs(heightPt)}`,
    `%%Title: ${(doc.metadata?.title ?? 'SigCurve Figure').replace(/[\r\n]/g, ' ')}`,
    '%%Creator: SigCurve',
    '%%LanguageLevel: 2',
    '%%Pages: 1',
    '%%EndComments',
    '%%BeginProlog',
    '/scRect { /h exch def /w exch def /y exch def /x exch def newpath x y moveto w 0 rlineto 0 h rlineto w neg 0 rlineto closepath } def',
    '/scShowAlign { /align exch def /str exch def str stringwidth pop align mul neg 0 rmoveto str show } def',
    '%%EndProlog',
    '%%Page: 1 1',
    'gsave',
  ];

  if (doc.backgroundColor && doc.backgroundColor !== 'none' && doc.backgroundColor !== 'transparent') {
    lines.push(`${colorToPsRgb(doc.backgroundColor)} setrgbcolor 0 0 ${fmtPs(widthPt)} ${fmtPs(heightPt)} scRect fill`);
  }

  const paintShape = (
    style: SceneStyle,
    defaultFill: string | undefined,
    emitPath: () => void,
    clipId: string | undefined,
    parentOp: number,
    ox = 0,
    oy = 0,
  ): void => {
    const fill = style.fill ?? defaultFill;
    const hasFill = Boolean(fill && fill !== 'none' && fill !== 'transparent');
    const hasStroke = Boolean(style.stroke && style.stroke !== 'none' && style.stroke !== 'transparent');
    if (!hasFill && !hasStroke) return;

    const baseOp = (style.opacity ?? 1) * parentOp;
    lines.push('gsave');
    if (clipId && clipMap.has(clipId)) {
      const c = clipMap.get(clipId)!;
      lines.push(
        `${fmtPs(toX(c.x + ox))} ${fmtPs(toY(c.y + oy + c.height))} ${fmtPs(c.width * MM_TO_PT)} ${fmtPs(c.height * MM_TO_PT)} scRect clip newpath`,
      );
    }

    emitPath();

    if (hasFill) {
      if (hasStroke) lines.push('gsave');
      lines.push(`${colorToPsRgb(fill, baseOp * (style.fillOpacity ?? 1))} setrgbcolor fill`);
      if (hasStroke) lines.push('grestore');
    }
    if (hasStroke) {
      lines.push(`${colorToPsRgb(style.stroke, baseOp * (style.strokeOpacity ?? 1))} setrgbcolor`);
      lines.push(`${fmtPs((style.strokeWidth ?? 0.25) * MM_TO_PT)} setlinewidth`);
      const cap = style.strokeLinecap === 'round' ? 1 : style.strokeLinecap === 'square' ? 2 : 0;
      const join = style.strokeLinejoin === 'round' ? 1 : style.strokeLinejoin === 'bevel' ? 2 : 0;
      lines.push(`${cap} setlinecap ${join} setlinejoin`);
      if (style.strokeDasharray && style.strokeDasharray.length > 0) {
        const dash = style.strokeDasharray.map((d) => fmtPs(d * MM_TO_PT)).join(' ');
        lines.push(`[${dash}] 0 setdash`);
      }
      lines.push('stroke');
    }
    lines.push('grestore');
  };

  const emitNode = (node: SceneNode, ox: number, oy: number, parentOp: number): void => {
    switch (node.kind) {
      case 'rect':
        paintShape(
          node,
          undefined,
          () => {
            lines.push(
              `${fmtPs(toX(node.x + ox))} ${fmtPs(toY(node.y + oy + node.height))} ${fmtPs(node.width * MM_TO_PT)} ${fmtPs(node.height * MM_TO_PT)} scRect`,
            );
          },
          node.clipId,
          parentOp,
          ox,
          oy,
        );
        break;
      case 'line':
        paintShape(
          node,
          undefined,
          () => {
            lines.push(
              `newpath ${fmtPs(toX(node.x1 + ox))} ${fmtPs(toY(node.y1 + oy))} moveto ${fmtPs(toX(node.x2 + ox))} ${fmtPs(toY(node.y2 + oy))} lineto`,
            );
          },
          node.clipId,
          parentOp,
          ox,
          oy,
        );
        break;
      case 'circle':
        paintShape(
          node,
          '#111114',
          () => {
            lines.push(
              `newpath ${fmtPs(toX(node.cx + ox))} ${fmtPs(toY(node.cy + oy))} ${fmtPs(node.r * MM_TO_PT)} 0 360 arc closepath`,
            );
          },
          node.clipId,
          parentOp,
          ox,
          oy,
        );
        break;
      case 'polyline':
        if (node.points.length < 2) break;
        paintShape(
          node,
          undefined,
          () => {
            const [x0, y0] = node.points[0];
            lines.push(`newpath ${fmtPs(toX(x0 + ox))} ${fmtPs(toY(y0 + oy))} moveto`);
            for (let i = 1; i < node.points.length; i++) {
              lines.push(`${fmtPs(toX(node.points[i][0] + ox))} ${fmtPs(toY(node.points[i][1] + oy))} lineto`);
            }
          },
          node.clipId,
          parentOp,
          ox,
          oy,
        );
        break;
      case 'polygon':
        if (node.points.length < 3) break;
        paintShape(
          node,
          undefined,
          () => {
            const [x0, y0] = node.points[0];
            lines.push(`newpath ${fmtPs(toX(x0 + ox))} ${fmtPs(toY(y0 + oy))} moveto`);
            for (let i = 1; i < node.points.length; i++) {
              lines.push(`${fmtPs(toX(node.points[i][0] + ox))} ${fmtPs(toY(node.points[i][1] + oy))} lineto`);
            }
            lines.push('closepath');
          },
          node.clipId,
          parentOp,
          ox,
          oy,
        );
        break;
      case 'path':
        if (node.commands.length === 0) break;
        paintShape(
          node,
          undefined,
          () => {
            lines.push('newpath');
            let cx = 0;
            let cy = 0;
            for (const c of node.commands) {
              if (c.op === 'M') {
                cx = c.x;
                cy = c.y;
                lines.push(`${fmtPs(toX(c.x + ox))} ${fmtPs(toY(c.y + oy))} moveto`);
              } else if (c.op === 'L') {
                cx = c.x;
                cy = c.y;
                lines.push(`${fmtPs(toX(c.x + ox))} ${fmtPs(toY(c.y + oy))} lineto`);
              } else if (c.op === 'C') {
                cx = c.x;
                cy = c.y;
                lines.push(
                  `${fmtPs(toX(c.x1 + ox))} ${fmtPs(toY(c.y1 + oy))} ${fmtPs(toX(c.x2 + ox))} ${fmtPs(toY(c.y2 + oy))} ${fmtPs(toX(c.x + ox))} ${fmtPs(toY(c.y + oy))} curveto`,
                );
              } else if (c.op === 'Q') {
                const cp1x = cx + (2 / 3) * (c.x1 - cx);
                const cp1y = cy + (2 / 3) * (c.y1 - cy);
                const cp2x = c.x + (2 / 3) * (c.x1 - c.x);
                const cp2y = c.y + (2 / 3) * (c.y1 - c.y);
                cx = c.x;
                cy = c.y;
                lines.push(
                  `${fmtPs(toX(cp1x + ox))} ${fmtPs(toY(cp1y + oy))} ${fmtPs(toX(cp2x + ox))} ${fmtPs(toY(cp2y + oy))} ${fmtPs(toX(c.x + ox))} ${fmtPs(toY(c.y + oy))} curveto`,
                );
              } else if (c.op === 'Z') {
                lines.push('closepath');
              }
            }
          },
          node.clipId,
          parentOp,
          ox,
          oy,
        );
        break;
      case 'text': {
        if (!node.text) break;
        const isBold =
          node.fontWeight === 'bold' ||
          (typeof node.fontWeight === 'number' && node.fontWeight >= 600);
        const fontName =
          EPS_FONTS[classifyStandardFont(node.fontFamily ?? doc.defaultFontFamily)][
            isBold ? 1 : node.fontStyle === 'italic' ? 2 : 0
          ];
        const align = node.textAnchor === 'middle' ? 0.5 : node.textAnchor === 'end' ? 1.0 : 0.0;
        let dy = 0;
        if (node.dominantBaseline === 'central' || node.dominantBaseline === 'middle') {
          dy = -node.fontSizePt * 0.32;
        } else if (node.dominantBaseline === 'hanging') {
          dy = -node.fontSizePt * 0.78;
        }
        lines.push('gsave');
        lines.push(`${colorToPsRgb(node.fill ?? '#111114', (node.opacity ?? 1) * parentOp)} setrgbcolor`);
        lines.push(`${fontName} findfont ${fmtPs(node.fontSizePt)} scalefont setfont`);
        lines.push(`${fmtPs(toX(node.x + ox))} ${fmtPs(toY(node.y + oy))} translate`);
        if (node.rotateDeg && Math.abs(node.rotateDeg) > 1e-6) {
          lines.push(`${fmtPs(-node.rotateDeg)} rotate`);
        }
        if (hasRichTextMarkup(node.text)) {
          const runs = parseRichTextRuns(node.text).map((run) => ({
            setFont: `${fontName} findfont ${fmtPs(run.kind === 'plain' ? node.fontSizePt : node.fontSizePt * SCRIPT_FONT_SCALE)} scalefont setfont`,
            str: `(${escapePsString(run.text)})`,
            rise: node.fontSizePt * SCRIPT_RISE[run.kind],
          }));
          // Sum exact run widths on the operand stack, then start at x = -(align * width)
          lines.push('0');
          for (const run of runs) lines.push(`${run.setFont} ${run.str} stringwidth pop add`);
          lines.push(`${align} mul neg ${fmtPs(dy)} moveto`);
          for (const run of runs) {
            lines.push(
              run.rise === 0
                ? `${run.setFont} ${run.str} show`
                : `${run.setFont} 0 ${fmtPs(run.rise)} rmoveto ${run.str} show 0 ${fmtPs(-run.rise)} rmoveto`,
            );
          }
        } else {
          lines.push(`0 ${fmtPs(dy)} moveto (${escapePsString(stripRichTextMarkup(node.text))}) ${align} scShowAlign`);
        }
        lines.push('grestore');
        break;
      }
      case 'group': {
        const nextX = ox + (node.translateX ?? 0);
        const nextY = oy + (node.translateY ?? 0);
        const nextOp = parentOp * (node.opacity ?? 1);
        const hasClip = Boolean(node.clipId && clipMap.has(node.clipId));
        if (hasClip) {
          const c = clipMap.get(node.clipId!)!;
          lines.push(
            `gsave ${fmtPs(toX(c.x + nextX))} ${fmtPs(toY(c.y + nextY + c.height))} ${fmtPs(c.width * MM_TO_PT)} ${fmtPs(c.height * MM_TO_PT)} scRect clip newpath`,
          );
        }
        for (const ch of node.children) {
          emitNode(ch, nextX, nextY, nextOp);
        }
        if (hasClip) lines.push('grestore');
        break;
      }
    }
  };

  for (const layer of doc.layers) {
    lines.push(`% Layer: ${layer.id.replace(/[\r\n\u2028\u2029]+/g, ' ')}`);
    for (const node of layer.nodes) {
      emitNode(node, 0, 0, 1);
    }
  }

  lines.push('grestore', 'showpage', '%%Trailer', '%%EOF', '');
  return lines.join('\n');
}
