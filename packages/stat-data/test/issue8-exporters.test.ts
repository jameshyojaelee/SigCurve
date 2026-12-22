/**
 * Issue #8 exporters: true 1200 DPI raster output, sub/superscript runs, and standard
 * serif / monospace font families in PDF 1.4 and EPS.
 */
import { describe, expect, it } from 'vitest';
import type { SceneDocument, SceneNode, SceneTextNode } from '@sigcurve/stat-core';
import {
  auditPublicationSvg,
  classifyStandardFont,
  exportSceneToEps,
  exportSceneToPdf,
  exportSceneToPng,
  exportSceneToSvg,
  exportSceneToTiff,
  rasterizeScene,
} from '../src/index.js';

const SERIF = "Georgia, 'Times New Roman', serif";
const MONO = "'Courier New', monospace";
const SANS = 'Arial, Helvetica, sans-serif';

function scene(
  widthMm: number,
  heightMm: number,
  nodes: SceneNode[],
  extra: Partial<SceneDocument> = {},
): SceneDocument {
  return {
    widthMm,
    heightMm,
    backgroundColor: '#FFFFFF',
    layers: [{ id: 'annotations', nodes }],
    ...extra,
  };
}

function textNode(text: string, extra: Partial<SceneTextNode> = {}): SceneTextNode {
  return { kind: 'text', x: 40, y: 30, text, fontSizePt: 10, ...extra };
}

function figure(widthMm: number, heightMm: number): SceneDocument {
  return scene(widthMm, heightMm, [
    { kind: 'line', x1: 12, y1: 5, x2: 12, y2: heightMm - 12, stroke: '#111114', strokeWidth: 0.25 },
    { kind: 'circle', cx: widthMm / 2, cy: heightMm / 2, r: 1, fill: '#D55E00' },
    textNode('OD_{600}', { x: 5, y: heightMm / 2, rotateDeg: -90, textAnchor: 'middle' }),
  ]);
}

function pngInfo(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  expect(String.fromCharCode(...png.subarray(37, 41))).toBe('pHYs');
  return {
    width: view.getUint32(16),
    height: view.getUint32(20),
    ppmX: view.getUint32(41),
    ppmY: view.getUint32(45),
    unit: png[49],
  };
}

function tiffTags(tiff: Uint8Array): (tag: number) => number {
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const ifd = view.getUint32(4, true);
  const tags = new Map<number, number>();
  for (let i = 0; i < view.getUint16(ifd, true); i++) {
    const p = ifd + 2 + i * 12;
    const type = view.getUint16(p + 2, true);
    let value = type === 3 ? view.getUint16(p + 8, true) : view.getUint32(p + 8, true);
    if (type === 5) value = view.getUint32(value, true) / view.getUint32(value + 4, true);
    tags.set(view.getUint16(p, true), value);
  }
  return (tag) => tags.get(tag)!;
}

/** Bounding box (px) and mean row of ink inside an x range of a raster image. */
function inkBox(img: { width: number; height: number; rgba: Uint8Array }, x0 = 0, x1 = img.width) {
  const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (let y = 0; y < img.height; y++) {
    for (let x = x0; x < x1; x++) {
      if (img.rgba[(y * img.width + x) * 4] < 128) {
        box.minX = Math.min(box.minX, x);
        box.maxX = Math.max(box.maxX, x);
        box.minY = Math.min(box.minY, y);
        box.maxY = Math.max(box.maxY, y);
      }
    }
  }
  return box;
}

/** Parse a PDF through its xref table, checking every offset and the content stream length. */
function parsePdf(bytes: Uint8Array) {
  const text = new TextDecoder('latin1').decode(bytes);
  const xrefPos = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
  const xref = /^xref\n0 (\d+)\n0000000000 65535 f \n((?:\d{10} 00000 n \n)+)trailer\n<< (.*) >>\n/.exec(
    text.slice(xrefPos),
  )!;
  const offsets = [...xref[2].matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
  const objects = new Map<number, string>();
  offsets.forEach((off, i) => {
    const end = offsets[i + 1] ?? xrefPos;
    const raw = text.slice(off, end);
    expect(raw.startsWith(`${i + 1} 0 obj\n`)).toBe(true);
    expect(raw.endsWith('endobj\n')).toBe(true);
    objects.set(i + 1, raw);
  });
  expect(Number(xref[1])).toBe(offsets.length + 1);
  expect(xref[3]).toContain(`/Size ${offsets.length + 1} /Root 1 0 R`);

  const page = objects.get(3)!;
  const contents = objects.get(Number(/\/Contents (\d+) 0 R/.exec(page)![1]))!;
  const [, length, stream] = /<< \/Length (\d+) >>\nstream\n([\s\S]*)endstream\nendobj\n$/.exec(contents)!;
  expect(stream.length).toBe(Number(length));
  return { text, trailer: xref[3], objects, page, stream };
}

describe('Issue #8: true 1200 DPI raster export', () => {
  it.each([
    ['1-column 89x65 mm', 89, 65, 4205, 3071],
    ['2-column 183x120 mm', 183, 120, 8646, 5669],
  ])('writes exact pixels and resolution tags for %s', (_label, wMm, hMm, wPx, hPx) => {
    const doc = figure(wMm, hMm);

    const png = pngInfo(exportSceneToPng(doc, { dpi: 1200 }));
    expect(png).toEqual({ width: wPx, height: hPx, ppmX: 47244, ppmY: 47244, unit: 1 });

    const tag = tiffTags(exportSceneToTiff(doc, { dpi: 1200 }));
    expect([tag(256), tag(257)]).toEqual([wPx, hPx]);
    expect([tag(282), tag(283), tag(296)]).toEqual([1200, 1200, 2]);
  }, 20_000);

  it('reports dpi 1200 on a 2-column figure even when 2x supersampling is requested', () => {
    const img = rasterizeScene(figure(183, 120), { dpi: 1200, supersample: 2 });
    expect([img.width, img.height, img.dpi]).toEqual([8646, 5669, 1200]);
    expect(img.rgba.length).toBe(8646 * 5669 * 4);
  }, 20_000);

  it('no longer downscales a 2-column figure at 600 DPI', () => {
    const img = rasterizeScene(figure(183, 120), { dpi: 600, supersample: 1 });
    expect([img.width, img.height, img.dpi]).toEqual([4323, 2835, 600]);
  });

  it('caps total pixels with an honest DPI, and honors an explicit maxDimensionPx', () => {
    const huge = rasterizeScene(scene(400, 400, []), { dpi: 1200 });
    expect(huge.width * huge.height).toBeLessThanOrEqual(105_000_000);
    expect(huge.dpi).toBeCloseTo((huge.width / 400) * 25.4, 0);

    const capped = rasterizeScene(figure(183, 120), { dpi: 1200, maxDimensionPx: 1024 });
    expect(capped.width).toBe(1024);
    expect(capped.dpi).toBeCloseTo(142.1, 1);
  });
});

describe('Issue #8: PDF 1.4 rich text and standard fonts', () => {
  it('keeps every offset, length and reference valid with rich text, fonts, alpha and /Info', () => {
    const pdf = parsePdf(
      exportSceneToPdf(
        scene(89, 65, [
          { kind: 'rect', x: 5, y: 5, width: 20, height: 10, fill: '#0072B2', fillOpacity: 0.25 },
          { kind: 'rect', x: 9, y: 5, width: 20, height: 10, fill: '#D55E00', opacity: 0.5 },
          textNode('OD_{600} (µ)', { rotateDeg: -90, textAnchor: 'middle', fontFamily: SANS }),
          textNode('10^{-6} M', { fontFamily: SERIF }),
          textNode('Serif bold', { fontFamily: SERIF, fontWeight: 'bold' }),
          textNode('Serif italic', { fontFamily: SERIF, fontStyle: 'italic' }),
          textNode('Mono', { fontFamily: MONO }),
          textNode('Mono bold', { fontFamily: MONO, fontWeight: 700 }),
          textNode('Mono italic', { fontFamily: MONO, fontStyle: 'italic' }),
        ]),
        {
          provenanceMetadata: {
            engineVersion: '0.3.1',
            figureTitle: 'Müller OD₆₀₀',
            exportedAt: '2026-12-21T00:00:00Z',
          },
        },
      ),
    );

    // Every font and graphics-state name resolves to the right object
    const fontNames = [...pdf.page.matchAll(/\/F(\d) (\d+) 0 R/g)].map(
      (m) => /\/BaseFont \/([\w-]+)/.exec(pdf.objects.get(Number(m[2]))!)![1],
    );
    expect(fontNames).toEqual([
      'Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique',
      'Times-Roman', 'Times-Bold', 'Times-Italic',
      'Courier', 'Courier-Bold', 'Courier-Oblique',
    ]);
    const states = [...pdf.page.matchAll(/\/GS\d (\d+) 0 R/g)].map((m) => pdf.objects.get(Number(m[1]))!);
    expect(states).toHaveLength(2);
    expect(states[0]).toContain('/Type /ExtGState /ca 0.25');
    expect(states[1]).toContain('/Type /ExtGState /ca 0.50');
    const infoId = Number(/\/Info (\d+) 0 R/.exec(pdf.trailer)![1]);
    expect(infoId).toBe(pdf.objects.size);
    expect(pdf.objects.get(infoId)).toContain('/Producer (SigCurve');

    // Rotated subscript title: one BT/ET block, scaled font, lowered then restored baseline
    expect(pdf.stream).toMatch(
      /BT \/F1 10 Tf 0 1 -1 0 [\d.]+ [\d.]+ Tm \/F1 10 Tf 0 Ts \(OD\) Tj \/F1 7\.2 Tf -2\.2 Ts \(600\) Tj \/F1 10 Tf 0 Ts \( \\\(\\265\\\)\) Tj ET/,
    );
    expect(pdf.stream).toContain('/F4 10 Tf 0 Ts (10) Tj /F4 7.2 Tf 3.2 Ts (-6) Tj /F4 10 Tf 0 Ts ( M) Tj ET');
    for (const [font, label] of [
      ['/F5', 'Serif bold'], ['/F6', 'Serif italic'],
      ['/F7', 'Mono'], ['/F8', 'Mono bold'], ['/F9', 'Mono italic'],
    ]) {
      expect(pdf.stream).toMatch(new RegExp(`BT ${font} 10 Tf [^()]* Tm \\(${label}\\) Tj ET`));
    }
  });

  it('aligns on the rendered run widths, not the markup source', () => {
    const originX = (text: string, extra: Partial<SceneTextNode> = {}) => {
      const { stream } = parsePdf(
        exportSceneToPdf(scene(89, 65, [textNode(text, { textAnchor: 'end', ...extra })])),
      );
      return Number(/1 0 0 1 ([\d.]+) [\d.]+ Tm/.exec(stream)![1]);
    };
    const anchor = (40 * 72) / 25.4;
    // Courier: "OD" at 10 pt + "600" at 7.2 pt, 0.6 em per character
    expect(anchor - originX('OD_{600}', { fontFamily: MONO })).toBeCloseTo(2 * 6 + 3 * 4.32, 2);
    expect(originX('OD_{600}')).toBeGreaterThan(originX('OD600'));
  });

  it('leaves unmarked text as a single run and drops markup escapes', () => {
    const { stream } = parsePdf(
      exportSceneToPdf(scene(89, 65, [textNode('Group_1 10⁻⁶'), textNode('a\\_{b}')])),
    );
    expect(stream).toContain('Tm (Group_1 10^-6) Tj ET');
    expect(stream).toContain('Tm (a_{b}) Tj ET');
    expect(stream).not.toContain(' Ts ');
  });
});

describe('Issue #8: font family classification', () => {
  it.each([
    [SANS, 'sans'],
    [undefined, 'sans'],
    ['Inter', 'sans'],
    ["Arial, 'Times New Roman', serif", 'sans'],
    [SERIF, 'serif'],
    ['TIMES', 'serif'],
    ['Cambria, serif', 'serif'],
    [MONO, 'mono'],
    ['Consolas, monospace', 'mono'],
  ])('maps %s to %s', (family, expected) => {
    expect(classifyStandardFont(family)).toBe(expected);
  });

  it('uses the document default family when a text node has none', () => {
    const doc = scene(89, 65, [textNode('Dose')], { defaultFontFamily: SERIF });
    expect(parsePdf(exportSceneToPdf(doc)).stream).toContain('BT /F4 ');
    expect(exportSceneToEps(doc)).toContain('/Times-Roman findfont');
  });
});

describe('Issue #8: EPS rich text and standard fonts', () => {
  it('shifts and restores the baseline around scaled runs', () => {
    const eps = exportSceneToEps(
      scene(89, 65, [
        textNode('OD_{600}', { rotateDeg: -90, textAnchor: 'middle', fontFamily: SERIF }),
        textNode('10^{-6} M', { fontFamily: MONO, fontWeight: 'bold' }),
        textNode('Dose', { fontFamily: SANS }),
      ]),
    );
    expect(eps).toContain(
      [
        '90 rotate',
        '0',
        '/Times-Roman findfont 10 scalefont setfont (OD) stringwidth pop add',
        '/Times-Roman findfont 7.2 scalefont setfont (600) stringwidth pop add',
        '0.5 mul neg 0 moveto',
        '/Times-Roman findfont 10 scalefont setfont (OD) show',
        '/Times-Roman findfont 7.2 scalefont setfont 0 -2.2 rmoveto (600) show 0 2.2 rmoveto',
        'grestore',
      ].join('\n'),
    );
    expect(eps).toContain(
      '/Courier-Bold findfont 7.2 scalefont setfont 0 3.2 rmoveto (-6) show 0 -3.2 rmoveto',
    );
    expect(eps).toContain('/Helvetica findfont 10 scalefont setfont');
    expect(eps).toContain('(Dose) 0 scShowAlign');
    expect(eps).not.toMatch(/[_^]\{/);
  });
});

describe('Issue #8: raster rich text', () => {
  const render = (text: string, extra: Partial<SceneTextNode> = {}) =>
    rasterizeScene(scene(80, 60, [textNode(text, { fontSizePt: 24, ...extra })]), { dpi: 150 });

  it('lowers subscripts, raises superscripts, and draws them smaller', () => {
    const plain = inkBox(render('H'));
    const sub = inkBox(render('H_{H}'));
    const sup = inkBox(render('H^{H}'));
    expect(sub.maxY).toBeGreaterThan(plain.maxY + 5);
    expect(sub.minY).toBe(plain.minY);
    expect(sup.minY).toBeLessThan(plain.minY);
    expect(sup.maxY).toBe(plain.maxY);
    expect(sub.maxX).toBeLessThan(inkBox(render('HH')).maxX);
  });

  it('centers and right-aligns on the rendered width, including rotated titles', () => {
    const anchorX = (40 / 25.4) * 150;
    const anchorY = (30 / 25.4) * 150;
    const middle = inkBox(render('OD_{600}', { textAnchor: 'middle' }));
    expect(Math.abs((middle.minX + middle.maxX) / 2 - anchorX)).toBeLessThan(6);
    const end = inkBox(render('OD_{600}', { textAnchor: 'end' }));
    expect(Math.abs(end.maxX - anchorX)).toBeLessThan(6);
    const rotated = inkBox(render('OD_{600}', { textAnchor: 'middle', rotateDeg: -90 }));
    expect(Math.abs((rotated.minY + rotated.maxY) / 2 - anchorY)).toBeLessThan(6);
    // "Down" for a -90 degree title is +x, so the subscript extends right of the baseline
    expect(rotated.maxX).toBeGreaterThan(anchorX + 5);
  });
});

describe('Issue #8: SVG audit with sub/superscript tspans', () => {
  it('passes exported SVG containing sub/sup axis titles', () => {
    const svg = exportSceneToSvg(
      scene(89, 65, [
        textNode('OD_{600}', { x: 4, y: 30, rotateDeg: -90, textAnchor: 'middle' }),
        textNode('[Drug] (10^{-6} M)', { x: 45, y: 62, textAnchor: 'middle' }),
      ]),
    );
    expect(svg).toContain('<tspan');
    const audit = auditPublicationSvg(svg);
    expect(audit.warnings).toEqual([]);
    expect(audit.valid).toBe(true);
    expect(audit.textElementCount).toBe(2);
  });

  it('measures visible characters only, and still reports real overflow without tags', () => {
    const wrap = (x: number) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="20mm" viewBox="0 0 40 20"><g id="layer-axes">` +
      `<text x="${x}" y="10" font-size="3">OD<tspan dy="0.78" font-size="2.16">600</tspan> &lt;a&gt;</text></g></svg>`;
    expect(auditPublicationSvg(wrap(5)).valid).toBe(true);
    const overflow = auditPublicationSvg(wrap(36));
    expect(overflow.viewBoxOverflowCount).toBe(1);
    expect(overflow.warnings.join()).toContain('<text "OD600 <a>">');
  });
});
