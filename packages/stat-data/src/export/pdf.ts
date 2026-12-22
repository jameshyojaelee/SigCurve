/**
 * Pure-TypeScript Vector PDF 1.4 Exporter for `SceneDocument`.
 *
 * Zero external PDF dependencies, works identically in Browser, Tauri, CLI, and MCP.
 * Features:
 * - Exact physical mm MediaBox (`mm * 72 / 25.4` pt)
 * - Native PDF vector paths, cubic/quadratic Bezier curves, dashed lines, square/round caps
 * - PDF `ExtGState` alpha/opacity dictionary (`/ca` fill alpha, `/CA` stroke alpha) so
 *   confidence bands and SuperPlot technical dots stay cleanly translucent in Illustrator/Preview
 * - Standard Type1 live text with WinAnsiEncoding (`±`, `°`, `µ`, `×`, superscripts) and arbitrary
 *   rotation (Y-axis title): Helvetica (`/F1`-`/F3`), Times (`/F4`-`/F6`), Courier (`/F7`-`/F9`),
 *   each regular / bold / italic and chosen from the node's CSS `fontFamily`
 * - Native subscript / superscript runs (`OD_{600}`, `10^{-6}`) via `Tf` + `Ts` text rise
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
import type { FigureProvenanceMetadata } from './svg.js';

export interface PdfExportOptions {
  /** Optional PDF 1.4 `/Info` dictionary provenance metadata for reproducibility tracking. */
  provenanceMetadata?: FigureProvenanceMetadata;
}

function fmtPdf(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const r = Math.abs(n) < 1e-6 ? 0 : Math.round(n * 1000) / 1000;
  return Number.isInteger(r) ? String(r) : r.toFixed(3).replace(/\.?0+$/, '');
}

function colorToPdfRgb(color: string | undefined): string {
  if (!color || color === 'none' || color === 'transparent') return '0 0 0';
  const [r, g, b] = hexToRgb(color);
  return `${(r / 255).toFixed(3)} ${(g / 255).toFixed(3)} ${(b / 255).toFixed(3)}`;
}

const SUBSCRIPT_MAP: Record<string, string> = {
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

const SUPERSCRIPT_MAP: Record<string, string> = {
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

/**
 * Convert Unicode scientific strings to PDF WinAnsiEncoding literal string bytes for page text.
 * Supports NFC-normalized Latin-1 (`0xA0..0xFF`), WinAnsi punctuation (`‘’“”–—•…€™`),
 * subscripts (`IC₅₀` -> `IC50`), superscript runs (`10⁻⁶` -> `10^-6`), and Greek transliteration.
 */
const WINANSI_CP1252_EXTRA: Readonly<Record<number, number>> = {
  0x20ac: 0x80, // €
  0x201a: 0x82, // ‚
  0x0192: 0x83, // ƒ
  0x201e: 0x84, // „
  0x2026: 0x85, // …
  0x2020: 0x86, // †
  0x2021: 0x87, // ‡
  0x02c6: 0x88, // ˆ
  0x2030: 0x89, // ‰
  0x0160: 0x8a, // Š
  0x2039: 0x8b, // ‹
  0x0152: 0x8c, // Œ
  0x017d: 0x8e, // Ž
  0x2018: 0x91, // ‘
  0x2019: 0x92, // ’
  0x201c: 0x93, // “
  0x201d: 0x94, // ”
  0x2022: 0x95, // •
  0x2013: 0x96, // –
  0x2014: 0x97, // —
  0x02dc: 0x98, // ˜
  0x2122: 0x99, // ™
  0x0161: 0x9a, // š
  0x203a: 0x9b, // ›
  0x0153: 0x9c, // œ
  0x017e: 0x9e, // ž
  0x0178: 0x9f, // Ÿ
};

function encodePdfWinAnsi(text: string): string {
  // Apply NFC normalization first so decomposed accents (e.g. u + combining diaeresis) map to Latin-1
  let mapped = text.normalize('NFC');

  // Collapse contiguous superscript runs of >= 1 non-WinAnsi superscript chars into `^...`
  mapped = mapped.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿ]+/g, (run) => {
    if (run === '²' || run === '³') return run;
    let body = '';
    for (const ch of run) {
      body += SUPERSCRIPT_MAP[ch] ?? ch;
    }
    return `^${body}`;
  });
  mapped = mapped.replace(/[₀₁₂₃₄₅₆₇₈₉₊₋₍₎ₐₑᵢₙₓ]/g, (ch) => SUBSCRIPT_MAP[ch] ?? ch);

  mapped = mapped
    .replaceAll('−', '-')
    .replaceAll('≤', '<=')
    .replaceAll('≥', '>=')
    .replaceAll('≠', '!=')
    .replaceAll('≈', '~=')
    .replaceAll('∞', 'Inf')
    .replaceAll('α', 'alpha')
    .replaceAll('β', 'beta')
    .replaceAll('γ', 'gamma')
    .replaceAll('δ', 'delta')
    .replaceAll('Δ', 'Delta')
    .replaceAll('ε', 'eps')
    .replaceAll('ζ', 'zeta')
    .replaceAll('η', 'eta')
    .replaceAll('θ', 'theta')
    .replaceAll('Θ', 'Theta')
    .replaceAll('ι', 'iota')
    .replaceAll('κ', 'kappa')
    .replaceAll('λ', 'lambda')
    .replaceAll('Λ', 'Lambda')
    .replaceAll('μ', 'µ')
    .replaceAll('ν', 'nu')
    .replaceAll('ξ', 'xi')
    .replaceAll('π', 'pi')
    .replaceAll('Π', 'Pi')
    .replaceAll('ρ', 'rho')
    .replaceAll('σ', 'sigma')
    .replaceAll('ς', 'sigma')
    .replaceAll('Σ', 'Sigma')
    .replaceAll('τ', 'tau')
    .replaceAll('υ', 'upsilon')
    .replaceAll('φ', 'phi')
    .replaceAll('Φ', 'Phi')
    .replaceAll('χ', 'chi')
    .replaceAll('ψ', 'psi')
    .replaceAll('Ψ', 'Psi')
    .replaceAll('ω', 'omega')
    .replaceAll('Ω', 'Ohm')
    .replaceAll('Γ', 'Gamma');

  let out = '';
  for (let i = 0; i < mapped.length; i++) {
    const code = mapped.charCodeAt(i);
    if (code === 0x5c) {
      out += '\\\\';
    } else if (code === 0x28) {
      out += '\\(';
    } else if (code === 0x29) {
      out += '\\)';
    } else if (code >= 0x20 && code <= 0x7e) {
      out += mapped[i];
    } else if (code >= 0xa0 && code <= 0xff) {
      out += '\\' + code.toString(8).padStart(3, '0');
    } else if (WINANSI_CP1252_EXTRA[code] !== undefined) {
      out += '\\' + WINANSI_CP1252_EXTRA[code]!.toString(8).padStart(3, '0');
    } else {
      out += ' ';
    }
  }
  return out;
}

/**
 * Encode a PDF 1.4 `/Info` dictionary string per PDF 1.4 §3.8.1 (Text Strings):
 * - Pure printable ASCII -> escaped literal string `(...)`
 * - Any non-ASCII Unicode -> UTF-16BE hex string with BOM `<FEFF...>` (lossless, pure ASCII bytes)
 */
function encodePdfInfoString(raw: string, maxChars = 4096): string {
  const clean = raw.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, maxChars);
  let pureAscii = true;
  for (let i = 0; i < clean.length; i++) {
    const c = clean.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) {
      pureAscii = false;
      break;
    }
  }
  if (pureAscii) {
    let escaped = '';
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i]!;
      if (ch === '\\') escaped += '\\\\';
      else if (ch === '(') escaped += '\\(';
      else if (ch === ')') escaped += '\\)';
      else escaped += ch;
    }
    return `(${escaped})`;
  }
  // UTF-16BE with FEFF BOM — JS strings are already UTF-16 code units!
  let hex = 'FEFF';
  for (let i = 0; i < clean.length; i++) {
    hex += clean.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  }
  return `<${hex}>`;
}

function formatPdfDate(iso?: string): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `D:${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

export type StandardFontClass = 'sans' | 'serif' | 'mono';

/**
 * Map a CSS `font-family` stack to a standard PDF/PostScript font class. The first recognized
 * family wins, so the generic `sans-serif` fallback is never mistaken for a serif face.
 */
export function classifyStandardFont(fontFamily: string | undefined): StandardFontClass {
  for (const family of (fontFamily ?? '').toLowerCase().split(',')) {
    if (/courier|mono|consolas|menlo/.test(family)) return 'mono';
    if (/sans|arial|helvetica/.test(family)) return 'sans';
    if (/times|georgia|serif/.test(family)) return 'serif';
  }
  return 'sans';
}

/** Standard Type1 fonts in `/F1`..`/F9` order: regular, bold, italic for each font class. */
const PDF_BASE_FONTS = [
  'Helvetica',
  'Helvetica-Bold',
  'Helvetica-Oblique',
  'Times-Roman',
  'Times-Bold',
  'Times-Italic',
  'Courier',
  'Courier-Bold',
  'Courier-Oblique',
] as const;

const PDF_FONT_CLASS_OFFSET: Record<StandardFontClass, number> = { sans: 1, serif: 4, mono: 7 };

/** Sub/superscript font scale and baseline shifts, as fractions of the parent font size. */
export const SCRIPT_FONT_SCALE = 0.72;
export const SCRIPT_RISE = { plain: 0, sub: -0.22, sup: 0.32 } as const;

/** Approximate rendered width in PDF points (for middle/end alignment), ignoring sub/sup markup. */
function approxTextWidthPt(
  text: string,
  fontSizePt: number,
  bold: boolean,
  fontClass: StandardFontClass,
): number {
  let w = 0;
  for (const run of parseRichTextRuns(text)) {
    const size = run.kind === 'plain' ? fontSizePt : fontSizePt * SCRIPT_FONT_SCALE;
    w += approxRunWidthPt(run.text, size, bold, fontClass);
  }
  return w;
}

function approxRunWidthPt(
  text: string,
  fontSizePt: number,
  bold: boolean,
  fontClass: StandardFontClass,
): number {
  // Courier is fixed-pitch (600/1000 em) in every weight
  if (fontClass === 'mono') return text.length * 0.6 * fontSizePt;
  // Times sets roughly 10% narrower than Helvetica
  const classScale = fontClass === 'serif' ? 0.9 : 1;
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if ('ilIjtfr1|.,:;!\' '.includes(ch)) w += 0.33;
    else if ('mwMW@%'.includes(ch)) w += 0.83;
    else if (ch >= 'A' && ch <= 'Z') w += 0.67;
    else w += 0.55;
  }
  return w * fontSizePt * (bold ? 1.05 : 1.0) * classScale;
}

/** Emit a 4-segment cubic Bezier circle path in PDF space (exact kappa = 0.55228475). */
function circlePathCmds(cxPt: number, cyPt: number, rPt: number): string[] {
  const k = rPt * 0.55228475;
  return [
    `${fmtPdf(cxPt + rPt)} ${fmtPdf(cyPt)} m`,
    `${fmtPdf(cxPt + rPt)} ${fmtPdf(cyPt + k)} ${fmtPdf(cxPt + k)} ${fmtPdf(cyPt + rPt)} ${fmtPdf(cxPt)} ${fmtPdf(cyPt + rPt)} c`,
    `${fmtPdf(cxPt - k)} ${fmtPdf(cyPt + rPt)} ${fmtPdf(cxPt - rPt)} ${fmtPdf(cyPt + k)} ${fmtPdf(cxPt - rPt)} ${fmtPdf(cyPt)} c`,
    `${fmtPdf(cxPt - rPt)} ${fmtPdf(cyPt - k)} ${fmtPdf(cxPt - k)} ${fmtPdf(cyPt - rPt)} ${fmtPdf(cxPt)} ${fmtPdf(cyPt - rPt)} c`,
    `${fmtPdf(cxPt + k)} ${fmtPdf(cyPt - rPt)} ${fmtPdf(cxPt + rPt)} ${fmtPdf(cyPt - k)} ${fmtPdf(cxPt + rPt)} ${fmtPdf(cyPt)} c`,
    'h',
  ];
}

/**
 * Export a `SceneDocument` to a standards-compliant Vector PDF 1.4 `Uint8Array`.
 */
export function exportSceneToPdf(
  doc: SceneDocument,
  options: PdfExportOptions = {},
): Uint8Array {
  const widthPt = doc.widthMm * MM_TO_PT;
  const heightPt = doc.heightMm * MM_TO_PT;

  const toX = (xMm: number) => xMm * MM_TO_PT;
  // PDF origin is bottom-left; SceneGraph origin is top-left
  const toY = (yMm: number) => heightPt - yMm * MM_TO_PT;

  const clipMap = new Map<string, { x: number; y: number; width: number; height: number }>();
  for (const c of doc.clips ?? []) {
    clipMap.set(c.id, c);
  }

  // Track unique alpha graphics states for ExtGState dictionary
  const gsMap = new Map<string, { name: string; ca: number; CA: number }>();
  const getGsName = (ca: number, CA: number): string | null => {
    const rca = Math.round(Math.max(0, Math.min(1, ca)) * 100) / 100;
    const rCA = Math.round(Math.max(0, Math.min(1, CA)) * 100) / 100;
    if (rca >= 0.999 && rCA >= 0.999) return null;
    const key = `${rca.toFixed(2)}_${rCA.toFixed(2)}`;
    let entry = gsMap.get(key);
    if (!entry) {
      entry = { name: `GS${gsMap.size + 1}`, ca: rca, CA: rCA };
      gsMap.set(key, entry);
    }
    return entry.name;
  };

  const cmds: string[] = [];

  // Optional opaque canvas background
  if (doc.backgroundColor && doc.backgroundColor !== 'none' && doc.backgroundColor !== 'transparent') {
    cmds.push(`${colorToPdfRgb(doc.backgroundColor)} rg 0 0 ${fmtPdf(widthPt)} ${fmtPdf(heightPt)} re f`);
  }

  const applyStyleAndPaint = (
    style: SceneStyle,
    defaultFill: string | undefined,
    emitPath: () => void,
    clipId: string | undefined,
    parentOpacity: number,
    offsetXMm = 0,
    offsetYMm = 0,
  ): void => {
    const fill = style.fill ?? defaultFill;
    const hasFill = Boolean(fill && fill !== 'none' && fill !== 'transparent');
    const hasStroke = Boolean(style.stroke && style.stroke !== 'none' && style.stroke !== 'transparent');
    if (!hasFill && !hasStroke) return;

    const baseOp = (style.opacity ?? 1) * parentOpacity;
    const fillAlpha = baseOp * (style.fillOpacity ?? 1);
    const strokeAlpha = baseOp * (style.strokeOpacity ?? 1);
    const gsName = getGsName(hasFill ? fillAlpha : 1, hasStroke ? strokeAlpha : 1);

    cmds.push('q');
    if (clipId && clipMap.has(clipId)) {
      const c = clipMap.get(clipId)!;
      cmds.push(
        `${fmtPdf(toX(c.x + offsetXMm))} ${fmtPdf(toY(c.y + offsetYMm + c.height))} ${fmtPdf(c.width * MM_TO_PT)} ${fmtPdf(c.height * MM_TO_PT)} re W n`,
      );
    }
    if (gsName) {
      cmds.push(`/${gsName} gs`);
    }
    if (hasFill) {
      cmds.push(`${colorToPdfRgb(fill)} rg`);
    }
    if (hasStroke) {
      cmds.push(`${colorToPdfRgb(style.stroke)} RG`);
      cmds.push(`${fmtPdf((style.strokeWidth ?? 0.25) * MM_TO_PT)} w`);
      if (style.strokeLinecap === 'round') cmds.push('1 J');
      else if (style.strokeLinecap === 'square') cmds.push('2 J');
      else cmds.push('0 J');
      if (style.strokeLinejoin === 'round') cmds.push('1 j');
      else if (style.strokeLinejoin === 'bevel') cmds.push('2 j');
      else cmds.push('0 j');
      if (style.strokeDasharray && style.strokeDasharray.length > 0) {
        const dashPt = style.strokeDasharray.map((d) => fmtPdf(d * MM_TO_PT)).join(' ');
        cmds.push(`[${dashPt}] 0 d`);
      }
    }

    emitPath();

    if (hasFill && hasStroke) cmds.push('B');
    else if (hasFill) cmds.push('f');
    else cmds.push('S');
    cmds.push('Q');
  };

  const emitNode = (node: SceneNode, offsetXMm: number, offsetYMm: number, parentOpacity: number): void => {
    switch (node.kind) {
      case 'rect': {
        applyStyleAndPaint(
          node,
          undefined,
          () => {
            const rx = toX(node.x + offsetXMm);
            const ry = toY(node.y + offsetYMm + node.height);
            const rw = node.width * MM_TO_PT;
            const rh = node.height * MM_TO_PT;
            cmds.push(`${fmtPdf(rx)} ${fmtPdf(ry)} ${fmtPdf(rw)} ${fmtPdf(rh)} re`);
          },
          node.clipId,
          parentOpacity,
          offsetXMm,
          offsetYMm,
        );
        break;
      }
      case 'line': {
        applyStyleAndPaint(
          node,
          undefined,
          () => {
            cmds.push(
              `${fmtPdf(toX(node.x1 + offsetXMm))} ${fmtPdf(toY(node.y1 + offsetYMm))} m ${fmtPdf(toX(node.x2 + offsetXMm))} ${fmtPdf(toY(node.y2 + offsetYMm))} l`,
            );
          },
          node.clipId,
          parentOpacity,
          offsetXMm,
          offsetYMm,
        );
        break;
      }
      case 'circle': {
        applyStyleAndPaint(
          node,
          '#111114',
          () => {
            const cxPt = toX(node.cx + offsetXMm);
            const cyPt = toY(node.cy + offsetYMm);
            const rPt = node.r * MM_TO_PT;
            cmds.push(...circlePathCmds(cxPt, cyPt, rPt));
          },
          node.clipId,
          parentOpacity,
          offsetXMm,
          offsetYMm,
        );
        break;
      }
      case 'polyline': {
        if (node.points.length < 2) break;
        applyStyleAndPaint(
          node,
          undefined,
          () => {
            const [x0, y0] = node.points[0];
            cmds.push(`${fmtPdf(toX(x0 + offsetXMm))} ${fmtPdf(toY(y0 + offsetYMm))} m`);
            for (let i = 1; i < node.points.length; i++) {
              const [px, py] = node.points[i];
              cmds.push(`${fmtPdf(toX(px + offsetXMm))} ${fmtPdf(toY(py + offsetYMm))} l`);
            }
          },
          node.clipId,
          parentOpacity,
          offsetXMm,
          offsetYMm,
        );
        break;
      }
      case 'polygon': {
        if (node.points.length < 3) break;
        applyStyleAndPaint(
          node,
          undefined,
          () => {
            const [x0, y0] = node.points[0];
            cmds.push(`${fmtPdf(toX(x0 + offsetXMm))} ${fmtPdf(toY(y0 + offsetYMm))} m`);
            for (let i = 1; i < node.points.length; i++) {
              const [px, py] = node.points[i];
              cmds.push(`${fmtPdf(toX(px + offsetXMm))} ${fmtPdf(toY(py + offsetYMm))} l`);
            }
            cmds.push('h');
          },
          node.clipId,
          parentOpacity,
          offsetXMm,
          offsetYMm,
        );
        break;
      }
      case 'path': {
        if (node.commands.length === 0) break;
        applyStyleAndPaint(
          node,
          undefined,
          () => {
            let curX = 0;
            let curY = 0;
            for (const c of node.commands) {
              if (c.op === 'M') {
                curX = c.x;
                curY = c.y;
                cmds.push(`${fmtPdf(toX(c.x + offsetXMm))} ${fmtPdf(toY(c.y + offsetYMm))} m`);
              } else if (c.op === 'L') {
                curX = c.x;
                curY = c.y;
                cmds.push(`${fmtPdf(toX(c.x + offsetXMm))} ${fmtPdf(toY(c.y + offsetYMm))} l`);
              } else if (c.op === 'C') {
                curX = c.x;
                curY = c.y;
                cmds.push(
                  `${fmtPdf(toX(c.x1 + offsetXMm))} ${fmtPdf(toY(c.y1 + offsetYMm))} ${fmtPdf(toX(c.x2 + offsetXMm))} ${fmtPdf(toY(c.y2 + offsetYMm))} ${fmtPdf(toX(c.x + offsetXMm))} ${fmtPdf(toY(c.y + offsetYMm))} c`,
                );
              } else if (c.op === 'Q') {
                // Elevate quadratic Bezier to cubic Bezier
                const cp1x = curX + (2 / 3) * (c.x1 - curX);
                const cp1y = curY + (2 / 3) * (c.y1 - curY);
                const cp2x = c.x + (2 / 3) * (c.x1 - c.x);
                const cp2y = c.y + (2 / 3) * (c.y1 - c.y);
                curX = c.x;
                curY = c.y;
                cmds.push(
                  `${fmtPdf(toX(cp1x + offsetXMm))} ${fmtPdf(toY(cp1y + offsetYMm))} ${fmtPdf(toX(cp2x + offsetXMm))} ${fmtPdf(toY(cp2y + offsetYMm))} ${fmtPdf(toX(c.x + offsetXMm))} ${fmtPdf(toY(c.y + offsetYMm))} c`,
                );
              } else if (c.op === 'Z') {
                cmds.push('h');
              }
            }
          },
          node.clipId,
          parentOpacity,
          offsetXMm,
          offsetYMm,
        );
        break;
      }
      case 'text': {
        if (!node.text) break;
        const isBold =
          node.fontWeight === 'bold' ||
          (typeof node.fontWeight === 'number' && node.fontWeight >= 600);
        const isItalic = node.fontStyle === 'italic';
        const fontClass = classifyStandardFont(node.fontFamily ?? doc.defaultFontFamily);
        const fontRef = `/F${PDF_FONT_CLASS_OFFSET[fontClass] + (isBold ? 1 : isItalic ? 2 : 0)}`;
        const sizePt = Math.max(2, node.fontSizePt);
        const approxW = approxTextWidthPt(node.text, sizePt, isBold, fontClass);

        let localDx = 0;
        if (node.textAnchor === 'middle') localDx = -approxW / 2;
        else if (node.textAnchor === 'end') localDx = -approxW;

        let localDy = 0;
        if (node.dominantBaseline === 'central' || node.dominantBaseline === 'middle') {
          localDy = -sizePt * 0.32;
        } else if (node.dominantBaseline === 'hanging') {
          localDy = -sizePt * 0.78;
        }

        const axPt = toX(node.x + offsetXMm);
        const ayPt = toY(node.y + offsetYMm);
        // SVG clockwise rotateDeg corresponds to counter-clockwise -rotateDeg in PDF bottom-left space
        const rad = -((node.rotateDeg ?? 0) * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const tx = axPt + localDx * cos - localDy * sin;
        const ty = ayPt + localDx * sin + localDy * cos;

        const alpha = (node.opacity ?? 1) * parentOpacity;
        const gsName = getGsName(alpha, alpha);

        cmds.push('q');
        if (gsName) cmds.push(`/${gsName} gs`);
        cmds.push(`${colorToPdfRgb(node.fill ?? '#111114')} rg`);
        const showOps = hasRichTextMarkup(node.text)
          ? parseRichTextRuns(node.text)
              .map((run) => {
                const runPt = run.kind === 'plain' ? sizePt : sizePt * SCRIPT_FONT_SCALE;
                const risePt = sizePt * SCRIPT_RISE[run.kind];
                return `${fontRef} ${fmtPdf(runPt)} Tf ${fmtPdf(risePt)} Ts (${encodePdfWinAnsi(run.text)}) Tj`;
              })
              .join(' ')
          : `(${encodePdfWinAnsi(stripRichTextMarkup(node.text))}) Tj`;
        cmds.push(
          `BT ${fontRef} ${fmtPdf(sizePt)} Tf ${fmtPdf(cos)} ${fmtPdf(sin)} ${fmtPdf(-sin)} ${fmtPdf(cos)} ${fmtPdf(tx)} ${fmtPdf(ty)} Tm ${showOps} ET`,
        );
        cmds.push('Q');
        break;
      }
      case 'group': {
        const nextX = offsetXMm + (node.translateX ?? 0);
        const nextY = offsetYMm + (node.translateY ?? 0);
        const nextOp = parentOpacity * (node.opacity ?? 1);
        const hasClip = Boolean(node.clipId && clipMap.has(node.clipId));
        if (hasClip) {
          const c = clipMap.get(node.clipId!)!;
          cmds.push(
            `q ${fmtPdf(toX(c.x + nextX))} ${fmtPdf(toY(c.y + nextY + c.height))} ${fmtPdf(c.width * MM_TO_PT)} ${fmtPdf(c.height * MM_TO_PT)} re W n`,
          );
        }
        for (const ch of node.children) {
          emitNode(ch, nextX, nextY, nextOp);
        }
        if (hasClip) {
          cmds.push('Q');
        }
        break;
      }
    }
  };

  for (const layer of doc.layers) {
    for (const node of layer.nodes) {
      emitNode(node, 0, 0, 1);
    }
  }

  const streamContent = cmds.join('\n') + '\n';
  const enc = new TextEncoder();
  const streamBytes = enc.encode(streamContent);

  // Object layout: 1 catalog, 2 pages, 3 page, 4-6 Helvetica, 7 content stream,
  // 8-13 Times + Courier, 14+ ExtGState, then optional /Info
  const fontObjIds = [4, 5, 6, 8, 9, 10, 11, 12, 13];
  const fontObjects = PDF_BASE_FONTS.map(
    (name, i) =>
      `${fontObjIds[i]} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>\nendobj\n`,
  );
  const fontResource = fontObjIds.map((id, i) => `/F${i + 1} ${id} 0 R`).join(' ');

  // Build ExtGState entries if any alpha states were used
  let extGsResource = '';
  const extraObjects: string[] = [];
  if (gsMap.size > 0) {
    const entries: string[] = [];
    let objId = 14;
    for (const gs of gsMap.values()) {
      entries.push(`/${gs.name} ${objId} 0 R`);
      extraObjects.push(
        `${objId} 0 obj\n<< /Type /ExtGState /ca ${gs.ca.toFixed(2)} /CA ${gs.CA.toFixed(2)} >>\nendobj\n`,
      );
      objId++;
    }
    extGsResource = ` /ExtGState << ${entries.join(' ')} >>`;
  }

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmtPdf(widthPt)} ${fmtPdf(heightPt)}] /Resources << /Font << ${fontResource} >>${extGsResource} >> /Contents 7 0 R >>\nendobj\n`,
    ...fontObjects.slice(0, 3),
    `7 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n${streamContent}endstream\nendobj\n`,
    ...fontObjects.slice(3),
    ...extraObjects,
  ];

  let infoTrailerRef = '';
  if (options.provenanceMetadata) {
    const meta = options.provenanceMetadata;
    const infoObjId = objects.length + 1;
    const subjectParts: string[] = [`engine=SigCurve v${meta.engineVersion}`];
    if (meta.workspaceName?.trim()) subjectParts.push(`workspace=${meta.workspaceName.trim().slice(0, 200)}`);
    if (meta.rawDataSha256) subjectParts.push(`rawDataSha256=${meta.rawDataSha256}`);
    if (meta.resultsSha256) subjectParts.push(`resultsSha256=${meta.resultsSha256}`);
    if (meta.workspaceContentSha256) subjectParts.push(`contentSha256=${meta.workspaceContentSha256}`);
    if (meta.lockStatus) subjectParts.push(`lockStatus=${meta.lockStatus}`);
    if (meta.methodIds && meta.methodIds.length > 0) {
      subjectParts.push(`methods=${meta.methodIds.slice(0, 32).join(',')}`);
    }
    if (typeof meta.aiDataMutationCount === 'number' && Number.isFinite(meta.aiDataMutationCount)) {
      subjectParts.push(`aiDataMutations=${Math.max(0, Math.trunc(meta.aiDataMutationCount))}`);
    }
    if (
      typeof meta.aiExclusionMutationCount === 'number' &&
      Number.isFinite(meta.aiExclusionMutationCount)
    ) {
      subjectParts.push(
        `aiExclusionMutations=${Math.max(0, Math.trunc(meta.aiExclusionMutationCount))}`,
      );
    }
    if (
      typeof meta.aiTransformMutationCount === 'number' &&
      Number.isFinite(meta.aiTransformMutationCount)
    ) {
      subjectParts.push(
        `aiTransformMutations=${Math.max(0, Math.trunc(meta.aiTransformMutationCount))}`,
      );
    }
    if (
      typeof meta.aiUnclassifiedActionCount === 'number' &&
      Number.isFinite(meta.aiUnclassifiedActionCount)
    ) {
      subjectParts.push(
        `aiUnclassifiedActions=${Math.max(0, Math.trunc(meta.aiUnclassifiedActionCount))}`,
      );
    }
    if (meta.disclosure?.trim()) {
      subjectParts.push(`disclosure=${meta.disclosure.trim().slice(0, 800)}`);
    }

    const infoFields: string[] = [
      `  /Creator ${encodePdfInfoString(`SigCurve v${meta.engineVersion}`, 256)}`,
      `  /Producer ${encodePdfInfoString('SigCurve Pure-TS Vector PDF 1.4', 256)}`,
    ];
    const cleanTitle = stripRichTextMarkup(meta.figureTitle ?? meta.workspaceName ?? '')
      .replace(/[\x00-\x1f\x7f]/g, ' ')
      .trim();
    if (cleanTitle.length > 0) {
      infoFields.push(`  /Title ${encodePdfInfoString(cleanTitle, 512)}`);
    }
    infoFields.push(`  /Subject ${encodePdfInfoString(subjectParts.join('; '), 4096)}`);
    infoFields.push(
      `  /Keywords ${encodePdfInfoString(['SigCurve', 'Reproducible Biostatistics', ...(meta.methodIds ?? []).slice(0, 24)].join(', '), 1024)}`,
    );
    const pdfDate = formatPdfDate(meta.exportedAt);
    if (pdfDate) {
      infoFields.push(`  /CreationDate (${pdfDate})`);
    }
    objects.push(`${infoObjId} 0 obj\n<<\n${infoFields.join('\n')}\n>>\nendobj\n`);
    infoTrailerRef = ` /Info ${infoObjId} 0 R`;
  }

  // Assemble PDF with O(n) exact byte offsets in xref table
  const header = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const chunks: string[] = [header];
  let byteOffset = enc.encode(header).length;
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(byteOffset);
    chunks.push(obj);
    byteOffset += enc.encode(obj).length;
  }
  const xrefPos = byteOffset;
  let trailerBlock = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    trailerBlock += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  trailerBlock += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${infoTrailerRef} >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  chunks.push(trailerBlock);

  return enc.encode(chunks.join(''));
}
