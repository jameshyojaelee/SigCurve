/**
 * Pure-TypeScript Vector PDF 1.4 Exporter for `SceneDocument`.
 *
 * Zero external PDF dependencies, works identically in Browser, Tauri, CLI, and MCP.
 * Features:
 * - Exact physical mm MediaBox (`mm * 72 / 25.4` pt)
 * - Native PDF vector paths, cubic/quadratic Bezier curves, dashed lines, square/round caps
 * - PDF `ExtGState` alpha/opacity dictionary (`/ca` fill alpha, `/CA` stroke alpha) so
 *   confidence bands and SuperPlot technical dots stay cleanly translucent in Illustrator/Preview
 * - Standard Type1 Helvetica (`/F1`), Helvetica-Bold (`/F2`), Helvetica-Oblique (`/F3`) live text
 *   with WinAnsiEncoding (`±`, `°`, `µ`, `×`, superscripts) and arbitrary text rotation (Y-axis title)
 */

import {
  MM_TO_PT,
  type SceneDocument,
  type SceneNode,
  type SceneStyle,
} from '@sigcurve/stat-core';
import { hexToRgb } from '../catalogs/palettes.js';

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
 * Convert Unicode scientific strings to PDF WinAnsiEncoding literal string bytes.
 * WinAnsi natively supports `±` (0xB1), `µ` (0xB5), `×` (0xD7), `°` (0xB0), `²` (0xB2), `³` (0xB3), `·` (0xB7), `–` (0x96).
 * Preserves subscripts (`IC₅₀` -> `IC50`, `log₁₀` -> `log10`), collapses contiguous superscript
 * runs (`10⁻⁶` -> `10^-6`, `10⁻¹⁰` -> `10^-10`), and transliterates Greek (`Δ` -> `Delta`, `η` -> `eta`).
 */
function encodePdfWinAnsi(text: string): string {
  // Collapse contiguous superscript runs of >= 1 non-WinAnsi superscript chars (or multi-char runs like ⁻⁶, ⁻¹⁰) into a single `^...`
  let mapped = text.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿ]+/g, (run) => {
    // Keep standalone WinAnsi-native `²` or `³` intact
    if (run === '²' || run === '³') return run;
    let body = '';
    for (const ch of run) {
      body += SUPERSCRIPT_MAP[ch] ?? ch;
    }
    return `^${body}`;
  });
  // Transliterate Unicode subscripts cleanly (so `IC₅₀` -> `IC50`, `log₁₀` -> `log10`)
  mapped = mapped.replace(/[₀₁₂₃₄₅₆₇₈₉₊₋₍₎ₐₑᵢₙₓ]/g, (ch) => SUBSCRIPT_MAP[ch] ?? ch);

  mapped = mapped
    .replaceAll('−', '-')
    .replaceAll('—', '-')
    .replaceAll('–', '-')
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
    .replaceAll('η', 'eta')
    .replaceAll('κ', 'kappa')
    .replaceAll('λ', 'lambda')
    .replaceAll('μ', 'µ')
    .replaceAll('π', 'pi')
    .replaceAll('ρ', 'rho')
    .replaceAll('σ', 'sigma')
    .replaceAll('τ', 'tau')
    .replaceAll('χ', 'chi')
    .replaceAll('ω', 'omega')
    .replaceAll('Ω', 'Ohm');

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
    } else if (
      code === 0xb0 || // °
      code === 0xb1 || // ±
      code === 0xb2 || // ²
      code === 0xb3 || // ³
      code === 0xb5 || // µ
      code === 0xb7 || // ·
      code === 0xd7 // ×
    ) {
      out += '\\' + code.toString(8).padStart(3, '0');
    } else {
      out += ' ';
    }
  }
  return out;
}

/** Approximate text width in PDF points for Type1 Helvetica (used for middle/end alignment). */
function approxHelveticaWidthPt(text: string, fontSizePt: number, bold: boolean): number {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if ('ilIjtfr1|.,:;!\' '.includes(ch)) w += 0.33;
    else if ('mwMW@%'.includes(ch)) w += 0.83;
    else if (ch >= 'A' && ch <= 'Z') w += 0.67;
    else w += 0.55;
  }
  return w * fontSizePt * (bold ? 1.05 : 1.0);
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
export function exportSceneToPdf(doc: SceneDocument): Uint8Array {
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
        const fontRef = isBold ? '/F2' : isItalic ? '/F3' : '/F1';
        const sizePt = Math.max(2, node.fontSizePt);
        const approxW = approxHelveticaWidthPt(node.text, sizePt, isBold);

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
        cmds.push(
          `BT ${fontRef} ${fmtPdf(sizePt)} Tf ${fmtPdf(cos)} ${fmtPdf(sin)} ${fmtPdf(-sin)} ${fmtPdf(cos)} ${fmtPdf(tx)} ${fmtPdf(ty)} Tm (${encodePdfWinAnsi(node.text)}) Tj ET`,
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

  // Build ExtGState entries if any alpha states were used
  let extGsResource = '';
  const extraObjects: string[] = [];
  if (gsMap.size > 0) {
    const entries: string[] = [];
    let objId = 8;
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
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmtPdf(widthPt)} ${fmtPdf(heightPt)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R >>${extGsResource} >> /Contents 7 0 R >>\nendobj\n`,
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n',
    '6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>\nendobj\n',
    `7 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n${streamContent}endstream\nendobj\n`,
    ...extraObjects,
  ];

  // Assemble PDF with exact byte offsets in xref table
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(enc.encode(pdf).length);
    pdf += obj;
  }
  const xrefPos = enc.encode(pdf).length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  return enc.encode(pdf);
}
