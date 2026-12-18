import { describe, expect, it } from 'vitest';
import { strToU8, unzlibSync, zipSync } from 'fflate';
import {
  MM_TO_PT,
  buildColumnPlotScene,
  buildHeatmapPlotScene,
  buildLayoutScene,
  buildPcaBiplotScene,
  buildPcaScreeScene,
  buildPlotScene,
  buildRocPlotScene,
  createDefaultPlotSpec,
  getEffectiveNumericValues,
  type ColumnTable,
  type CorrelationAnalysisResult,
  type GroupedTable,
  type PcaAnalysisResult,
  type RocAnalysisResult,
  type SceneDocument,
  type XYTable,
} from '@sigcurve/stat-core';
import {
  QUANTSTUDIO_QPCR_RAW_FIXTURE,
  createDoseResponseWorkspace,
  createKaplanMeierWorkspace,
  createMultiPanelShowcaseWorkspace,
  createNestedSuperPlotWorkspace,
  createTwoWayRmMissingWorkspace,
} from '../src/fixtures/index.js';
import { parseXml } from '../src/codecs/xml.js';
import { readPzfx, writePzfx } from '../src/codecs/pzfx.js';
import { readPrismArchive } from '../src/codecs/prism.js';
import { readXlsxWorkbook, writeXlsxWorkbook } from '../src/codecs/xlsx.js';
import {
  computeLivakDdCt,
  detectInstrumentFormat,
  parseBiotekGen5,
  parseQuantStudioQpcr,
  parseSoftMaxPro,
  parseTecanMagellan,
} from '../src/codecs/plates.js';
import { auditPublicationSvg, exportSceneToSvg } from '../src/export/svg.js';
import { exportSceneToPdf } from '../src/export/pdf.js';
import { exportSceneToEps } from '../src/export/eps.js';
import { exportSceneToPng, exportSceneToTiff } from '../src/export/raster.js';

// ---------------------------------------------------------------------------
// Independent Binary Validators for PNG CRCs, PDF 1.4 xref, EPS, & TIFF 6.0
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function validatePngBinary(png: Uint8Array, expectedW: number, expectedH: number): void {
  expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let pos = 8;
  const chunkTypes: string[] = [];
  const idatParts: Uint8Array[] = [];
  let ihdrW = 0;
  let ihdrH = 0;

  while (pos < png.byteLength) {
    const len = view.getUint32(pos, false);
    const type = String.fromCharCode(png[pos + 4], png[pos + 5], png[pos + 6], png[pos + 7]);
    const data = png.subarray(pos + 8, pos + 8 + len);
    const storedCrc = view.getUint32(pos + 8 + len, false);
    const computedCrc = crc32(png.subarray(pos + 4, pos + 8 + len));
    expect(storedCrc).toBe(computedCrc);
    chunkTypes.push(type);

    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      ihdrW = dv.getUint32(0, false);
      ihdrH = dv.getUint32(4, false);
    } else if (type === 'IDAT') {
      idatParts.push(data);
    }
    pos += 12 + len;
  }

  expect(pos).toBe(png.byteLength);
  expect(chunkTypes[0]).toBe('IHDR');
  expect(chunkTypes).toContain('pHYs');
  expect(chunkTypes).toContain('IDAT');
  expect(chunkTypes[chunkTypes.length - 1]).toBe('IEND');
  expect(ihdrW).toBe(expectedW);
  expect(ihdrH).toBe(expectedH);

  // Inflate IDAT and confirm exact scanline payload length
  const totalIdat = idatParts.reduce((s, p) => s + p.byteLength, 0);
  const joined = new Uint8Array(totalIdat);
  let off = 0;
  for (const p of idatParts) {
    joined.set(p, off);
    off += p.byteLength;
  }
  const inflated = unzlibSync(joined);
  expect(inflated.byteLength).toBe((expectedW * 4 + 1) * expectedH);
}

function validateTiffBinary(tiff: Uint8Array, expectedW: number, expectedH: number, deflate: boolean): void {
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  expect(tiff[0]).toBe(0x49); // 'I'
  expect(tiff[1]).toBe(0x49); // 'I'
  expect(view.getUint16(2, true)).toBe(42);
  const ifdOff = view.getUint32(4, true);
  const count = view.getUint16(ifdOff, true);
  expect(count).toBe(12);

  let prevTag = -1;
  let width = 0;
  let height = 0;
  let stripOff = 0;
  let stripBytes = 0;
  let compression = 0;

  for (let i = 0; i < count; i++) {
    const base = ifdOff + 2 + i * 12;
    const tag = view.getUint16(base, true);
    const type = view.getUint16(base + 2, true);
    const val = type === 3 ? view.getUint16(base + 8, true) : view.getUint32(base + 8, true);
    expect(tag).toBeGreaterThan(prevTag); // TIFF 6.0 strictly ascending IFD tags
    prevTag = tag;
    if (tag === 256) width = val;
    if (tag === 257) height = val;
    if (tag === 259) compression = val;
    if (tag === 273) stripOff = val;
    if (tag === 279) stripBytes = val;
  }

  expect(width).toBe(expectedW);
  expect(height).toBe(expectedH);
  expect(compression).toBe(deflate ? 8 : 1);
  expect(stripOff + stripBytes).toBeLessThanOrEqual(tiff.byteLength);

  const strip = tiff.subarray(stripOff, stripOff + stripBytes);
  const rawRgb = deflate ? unzlibSync(strip) : strip;
  expect(rawRgb.byteLength).toBe(expectedW * expectedH * 3);
}

function validatePdf14Binary(pdfBytes: Uint8Array, widthMm: number, heightMm: number): void {
  const text = new TextDecoder('latin1').decode(pdfBytes);
  expect(text.startsWith('%PDF-1.4\n')).toBe(true);
  expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  expect(text).not.toMatch(/\bNaN\b|\bInfinity\b/);

  // Verify MediaBox matches physical mm -> pt
  const mbMatch = /\/MediaBox \[0 0 ([0-9.]+) ([0-9.]+)\]/.exec(text);
  expect(mbMatch).not.toBeNull();
  expect(Number(mbMatch![1])).toBeCloseTo(widthMm * MM_TO_PT, 2);
  expect(Number(mbMatch![2])).toBeCloseTo(heightMm * MM_TO_PT, 2);

  // Verify editable Type1 text operators exist
  expect(text).toMatch(/BT \/F[123] [0-9.]+ Tf .*? Tj ET/);

  // Verify xref table byte offsets point to exact `${id} 0 obj` headers
  const startxrefMatch = /startxref\n(\d+)\n%%EOF/.exec(text);
  expect(startxrefMatch).not.toBeNull();
  const xrefByteOff = Number(startxrefMatch![1]);
  const xrefSlice = new TextDecoder('latin1').decode(pdfBytes.subarray(xrefByteOff));
  expect(xrefSlice.startsWith('xref\n')).toBe(true);

  const entries = [...xrefSlice.matchAll(/^(\d{10}) 00000 n $/gm)];
  expect(entries.length).toBeGreaterThanOrEqual(7);
  entries.forEach((m, idx) => {
    const objId = idx + 1;
    const byteOff = Number(m[1]);
    const header = new TextDecoder('latin1').decode(pdfBytes.subarray(byteOff, byteOff + 16));
    expect(header.startsWith(`${objId} 0 obj`)).toBe(true);
  });
}

function validateEpsText(eps: string, widthMm: number, heightMm: number): void {
  expect(eps.startsWith('%!PS-Adobe-3.0 EPSF-3.0\n')).toBe(true);
  expect(eps.trimEnd().endsWith('%%EOF')).toBe(true);
  expect(eps).not.toMatch(/\bNaN\b|\bInfinity\b/);

  const bb = /%%BoundingBox: 0 0 (\d+) (\d+)/.exec(eps);
  expect(bb).not.toBeNull();
  expect(Number(bb![1])).toBe(Math.ceil(widthMm * MM_TO_PT));
  expect(Number(bb![2])).toBe(Math.ceil(heightMm * MM_TO_PT));

  const hiRes = /%%HiResBoundingBox: 0\.000 0\.000 ([0-9.]+) ([0-9.]+)/.exec(eps);
  expect(hiRes).not.toBeNull();
  expect(Number(hiRes![1])).toBeCloseTo(widthMm * MM_TO_PT, 2);
  expect(Number(hiRes![2])).toBeCloseTo(heightMm * MM_TO_PT, 2);
}

// ===========================================================================
// 1. `.pzfx` XML Security & Edge Cases
// ===========================================================================

describe('Adversarial .pzfx XML Security & Edge Cases', () => {
  it('blocks XXE DOCTYPE/ENTITY, Billion Laughs entity expansion, and excessive nesting DoS', () => {
    const xxe = `<?xml version="1.0"?>
<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<GraphPadPrismFile><Table><Title>&xxe;</Title></Table></GraphPadPrismFile>`;
    expect(() => readPzfx(xxe)).toThrow(/XXE protection/i);

    const billionLaughs = `<?xml version="1.0"?>
<!DOCTYPE lolz [
  <!ENTITY lol "lol">
  <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
  <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
  <!ENTITY lol4 "&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;&lol3;">
]>
<GraphPadPrismFile><Table><Title>&lol4;</Title></Table></GraphPadPrismFile>`;
    expect(() => readPzfx(billionLaughs)).toThrow(/XXE protection/i);

    // Deep nesting DoS (300 nested tags) rejected cleanly without JS RangeError stack overflow
    const deepXml = `${'<a>'.repeat(300)}payload${'</a>'.repeat(300)}`;
    expect(() => parseXml(deepXml)).toThrow(/nesting depth/i);
  });

  it('rejects malformed, unclosed, and mismatched XML tags cleanly', () => {
    expect(() => parseXml('<GraphPadPrismFile><Table><Title>Unclosed</Table></GraphPadPrismFile>')).toThrow(/mismatched closing tag/i);
    expect(() => parseXml('<GraphPadPrismFile><Table>')).toThrow(/unclosed tag/i);
    expect(() => parseXml('<GraphPadPrismFile><!-- unterminated comment')).toThrow(/unterminated comment/i);
    expect(() => parseXml('<GraphPadPrismFile><![CDATA[unterminated')).toThrow(/unterminated CDATA/i);
    expect(() => parseXml('   ')).toThrow(/empty document/i);
  });

  it('handles huge/tiny floats, NaN/Inf/OVRFLW, special XML entities, uneven replicates, and all-excluded columns', () => {
    const pzfx = `<?xml version="1.0" encoding="UTF-8"?>
<GraphPadPrismFile PrismXMLVersion="5.00">
  <Info ID="Info0">
    <Title>Buffer &amp; &lt;Conditions&gt; &quot;Alpha&quot; &apos;Beta&apos;</Title>
    <Notes>pH &lt; 7.4 &amp; [Na+] &gt; 150 mM</Notes>
  </Info>
  <Table ID="T_EDGE" XFormat="none" TableType="TwoWay">
    <Title>A &amp; B &lt;Test&gt; &quot;Quotes&quot; &apos;Single&apos;</Title>
    <RowTitlesColumn Width="120">
      <Subcolumn>
        <d>Row &lt;1&gt;</d>
        <d>Row &amp; 2</d>
        <d>Row &quot;3&quot;</d>
      </Subcolumn>
    </RowTitlesColumn>
    <YColumn Width="90" Subcolumns="3">
      <Title>Extreme &amp; Bad Tokens</Title>
      <Subcolumn>
        <d>1e300</d>
        <d>1e-15</d>
        <d>NaN</d>
      </Subcolumn>
      <Subcolumn>
        <d>Inf</d>
        <d>-Infinity</d>
        <d>OVRFLW</d>
      </Subcolumn>
      <Subcolumn>
        <d>42.5</d>
      </Subcolumn>
    </YColumn>
    <YColumn Width="90" Subcolumns="1">
      <Title>All Excluded Column</Title>
      <Subcolumn>
        <d Excluded="1">10.1</d>
        <d Excluded="1">20.2</d>
        <d Excluded="1">30.3</d>
      </Subcolumn>
    </YColumn>
  </Table>
</GraphPadPrismFile>`;

    const res = readPzfx(pzfx);
    expect(res.workspace.notes?.[0].title).toBe(`Buffer & <Conditions> "Alpha" 'Beta'`);
    expect(res.workspace.notes?.[0].body).toBe('pH < 7.4 & [Na+] > 150 mM');

    const tbl = res.workspace.tables[0] as GroupedTable;
    expect(tbl.name).toBe(`A & B <Test> "Quotes" 'Single'`);
    expect(tbl.rowLabels).toEqual(['Row <1>', 'Row & 2', 'Row "3"']);

    // Extreme finite floats preserved; NaN / Inf / -Infinity / OVRFLW coerced safely to null
    expect(tbl.groups[0].subcolumns[0][0]).toBe(1e300);
    expect(tbl.groups[0].subcolumns[0][1]).toBe(1e-15);
    expect(tbl.groups[0].subcolumns[0][2]).toBeNull();
    expect(tbl.groups[0].subcolumns[1]).toEqual([null, null, null]);
    expect(tbl.groups[0].subcolumns[2]).toEqual([42.5]); // uneven replicate length preserved

    // All-excluded column keeps raw values + creates 3 active exclusions + effective numeric values = []
    expect(tbl.groups[1].subcolumns[0]).toEqual([10.1, 20.2, 30.3]);
    expect(tbl.exclusions).toHaveLength(3);
    expect(getEffectiveNumericValues(tbl, tbl.groups[1].id, 0)).toEqual([]);

    // Lossless round-trip of special XML entities & exclusions
    const roundTripped = readPzfx(writePzfx(res.workspace));
    expect(roundTripped.workspace.tables[0].name).toBe(tbl.name);
    expect(roundTripped.workspace.notes?.[0].title).toBe(res.workspace.notes?.[0].title);
    expect(roundTripped.workspace.tables[0].exclusions).toHaveLength(3);

    // Rendering an all-excluded ColumnTable produces clean SVG with zero NaN
    const allExCol: ColumnTable = {
      id: 'col-all-ex',
      name: 'All Excluded',
      kind: 'column',
      columns: [{ id: 'c0', name: 'OnlyGroup', values: [1, 2, 3] }],
      exclusions: [0, 1, 2].map((r) => ({
        id: `ex-${r}`,
        cellRef: { columnId: 'c0', subcolumnIndex: 0, rowIndex: r },
        active: true,
        source: 'manual',
        reason: 'Excluded',
        timestamp: '2026-01-15T00:00:00.000Z',
      })),
    };
    const scene = buildColumnPlotScene({ table: allExCol });
    const svg = exportSceneToSvg(scene);
    expect(auditPublicationSvg(svg).valid).toBe(true);
    expect(svg).not.toMatch(/\bNaN\b|\bInfinity\b/);
  });
});

// ===========================================================================
// 2. `.prism` & `.xlsx` ZIP / OOXML Security & Schema Variants
// ===========================================================================

describe('Adversarial .prism & .xlsx ZIP/OOXML Security & Edge Cases', () => {
  it('blocks zip-slip paths (../, absolute, drive letter, NUL) in both .prism and .xlsx', () => {
    const evilPaths = [
      '../../evil.txt',
      'data/../../escape.json',
      '/etc/passwd',
      'C:\\Windows\\system.ini',
      'nested/file\0.csv',
    ];
    for (const p of evilPaths) {
      const z = zipSync({ [p]: strToU8('evil') });
      expect(() => readPrismArchive(z)).toThrow(/security error/i);
      expect(() => readXlsxWorkbook(z)).toThrow(/security error/i);
    }
  });

  it('blocks ZIP decompression bombs and oversized entries before memory exhaustion', () => {
    // 2 MB of zeros compresses to ~2 KB (ratio > 800x -> triggers ZIP bomb ratio guard!)
    const zeroBomb = new Uint8Array(2 * 1024 * 1024);
    const bombZip = zipSync({ 'data/tables/t1/data.csv': zeroBomb }, { level: 9 });
    expect(bombZip.byteLength).toBeLessThan(10_000);
    expect(() => readPrismArchive(bombZip)).toThrow(/ZIP bomb|size exceeds/i);
    expect(() => readXlsxWorkbook(bombZip)).toThrow(/ZIP bomb|size exceeds/i);

    // Explicit maxUncompressedBytes ceiling guard
    const mediumZip = zipSync({ 'data/tables/t1/data.csv': strToU8('A,B\n' + '1,2\n'.repeat(2000)) });
    expect(() => readPrismArchive(mediumZip, { maxUncompressedBytes: 512 })).toThrow(/size exceeds/i);
    expect(() => readXlsxWorkbook(mediumZip, { maxUncompressedBytes: 512 })).toThrow(/size exceeds/i);
  });

  it('handles Prism 10.0–10.4 schema variants and missing optional metadata JSONs', () => {
    // Variant A: document.json has sheets as object map; sheet.json uses table_uid; content.json uses `columns`
    const variantA = zipSync({
      'document.json': strToU8(
        JSON.stringify({
          formatVersion: '10.4',
          title: 'Prism 10.4 Variant',
          sheets: { sh1: { title: 'Dose Curve', table_uid: 'tbl_xy_104' } },
        }),
      ),
      'data/sheets/sh1/sheet.json': strToU8(
        JSON.stringify({ title: 'Dose Curve', table_uid: 'tbl_xy_104', tableType: 'XY' }),
      ),
      'data/tables/tbl_xy_104/content.json': strToU8(
        JSON.stringify({
          tableType: 'XY',
          xTitle: 'Conc',
          columns: [
            { id: 'sA', title: 'Drug A', subcolumns: 2 },
            { id: 'sB', title: 'Drug B', subcolumns: 1 },
          ],
        }),
      ),
      'data/tables/tbl_xy_104/data.csv': strToU8('Conc,Drug A_1,Drug A_2,Drug B\n-9,98,99,97\n-7,45,47,82\n'),
    });
    const parsedA = readPrismArchive(variantA);
    expect(parsedA.formatVersion).toBe('10.4');
    expect(parsedA.workspace.tables).toHaveLength(1);
    const xy = parsedA.workspace.tables[0] as XYTable;
    expect(xy.kind).toBe('xy');
    expect(xy.series).toHaveLength(2);
    expect(xy.series[0].subcolumns).toHaveLength(2);
    expect(xy.series[0].subcolumns[1][1]).toBe(47);
    expect(xy.series[1].subcolumns[0][1]).toBe(82);

    // Variant B: missing document.json & missing content.json (only raw CSV inside data/tables/*)
    const variantB = zipSync({
      'data/tables/bare_tbl/data.csv': strToU8('Ctrl,Treated\n5.1,12.4\n6.2,14.8\n'),
    });
    const parsedB = readPrismArchive(variantB);
    expect(parsedB.workspace.tables).toHaveLength(1);
    expect((parsedB.workspace.tables[0] as ColumnTable).columns[0].values).toEqual([5.1, 6.2]);
  });

  it('preserves Excel gene names (SEPT7, MARCH1, OCT4, DEC1, 2-Mar) and handles formulas, inlineStr, booleans, & empty rows', () => {
    const genes = ['SEPT7', 'MARCH1', 'OCT4', 'DEC1', '2-Mar', '1-Sep'];
    const xlsxBytes = writeXlsxWorkbook({
      sheets: [
        {
          name: 'Genes & Types',
          rows: [
            ['Symbol', 'Expr', 'Passed'],
            ...genes.map((g, i) => [g, i * 1.5 + 0.25, i % 2 === 0]),
            [null, null, null], // explicit empty row
            ['GAPDH', 18.4, true],
          ],
        },
      ],
    });
    const wb = readXlsxWorkbook(xlsxBytes);
    expect(wb.sheets[0].rows[0]).toEqual(['Symbol', 'Expr', 'Passed']);
    for (let i = 0; i < genes.length; i++) {
      expect(wb.sheets[0].rows[i + 1][0]).toBe(genes[i]);
      expect(typeof wb.sheets[0].rows[i + 1][0]).toBe('string');
      expect(wb.sheets[0].rows[i + 1][2]).toBe(i % 2 === 0);
    }
    expect(wb.sheets[0].rows[genes.length + 1]).toEqual([null, null, null]);
    expect(wb.sheets[0].rows[genes.length + 2]).toEqual(['GAPDH', 18.4, true]);

    // Also test hand-crafted OOXML with inlineStr, cached formula str (t="str"), and sparse row indices
    const customXlsx = zipSync({
      'xl/workbook.xml': strToU8(
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Formulas" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
          '<row r="1"><c r="A1" t="inlineStr"><is><t>MARCH1</t></is></c><c r="B1" t="str"><f>"SEPT"&amp;"7"</f><v>SEPT7</v></c></row>' +
          '<row r="4"><c r="A4" t="b"><v>1</v></c><c r="C4"><v>99.5</v></c></row>' +
          '</sheetData></worksheet>',
      ),
    });
    const customWb = readXlsxWorkbook(customXlsx);
    expect(customWb.sheets[0].rows[0]).toEqual(['MARCH1', 'SEPT7', null]);
    expect(customWb.sheets[0].rows[1]).toEqual([null, null, null]);
    expect(customWb.sheets[0].rows[3]).toEqual([true, null, 99.5]);
  });
});

// ===========================================================================
// 3. Plate-Reader & QuantStudio qPCR Adversarial Fuzzing
// ===========================================================================

describe('Adversarial Plate-Reader & QuantStudio qPCR Fuzzing', () => {
  it('parses full 384-well BioTek Gen5 plates (A–P × 1–24) with multiple OVRFLW/OVER/***** wells', () => {
    const colHeader = '\t' + Array.from({ length: 24 }, (_, c) => String(c + 1)).join('\t');
    const plateRows: string[] = [];
    for (let r = 0; r < 16; r++) {
      const rowLetter = String.fromCharCode(65 + r);
      const cells: string[] = [];
      for (let c = 1; c <= 24; c++) {
        if (rowLetter === 'A' && c === 1) cells.push('OVRFLW');
        else if (rowLetter === 'H' && c === 12) cells.push('OVER');
        else if (rowLetter === 'P' && c === 24) cells.push('*****');
        else cells.push(((r * 24 + c) * 0.005).toFixed(3));
      }
      plateRows.push(`${rowLetter}\t${cells.join('\t')}`);
    }
    const gen5_384 = `Software Version\t3.12\n\nRead 1:450\n${colHeader}\n${plateRows.join('\n')}\n`;
    expect(detectInstrumentFormat(gen5_384)).toBe('biotek_gen5');

    const res = parseBiotekGen5(gen5_384);
    expect(res.reads).toHaveLength(1);
    expect(res.reads![0].rowLabels).toHaveLength(16);
    expect(res.reads![0].colLabels).toHaveLength(24);
    expect(res.overflowWells.map((w) => w.well)).toEqual(['A1', 'H12', 'P24']);
    expect(res.reads![0].matrix[0][0]).toBeNull();
    expect(res.reads![0].matrix[7][11]).toBeNull();
    expect(res.reads![0].matrix[15][23]).toBeNull();
    expect(res.reads![0].matrix[0][1]).toBeCloseTo(0.01, 6);
    expect(res.tables[0].exclusions).toHaveLength(3);
  });

  it('parses multi-block SoftMax Pro cleanly even when ~End delimiters are missing', () => {
    const softMaxNoEnd = [
      '##BLOCKS= 2',
      'Plate:\tPlate_450\t1.3\tPlateFormat\tEndpoint\tAbsorbance\tRaw\tFALSE\t1\t\t\t\t1\t450\t\t1\t2\t3',
      '\tTemperature(C)\t1\t2\t3',
      '\t25.0\t0.111\t0.222\tOVRFLW',
      '\t\t0.115\t0.228\t0.333',
      // Missing ~End right before second Plate:!
      'Plate:\tPlate_570\t1.3\tPlateFormat\tEndpoint\tAbsorbance\tRaw\tFALSE\t1\t\t\t\t1\t570\t\t1\t2\t3',
      '\tTemperature(C)\t1\t2\t3',
      '\t25.1\t0.041\t0.042\t0.043',
      '\t\t0.044\t0.045\t0.046',
      'Original Filename: MissingEnd.sda; Date Last Saved: 1/15/2026',
    ].join('\n');

    expect(detectInstrumentFormat(softMaxNoEnd)).toBe('softmax_pro');
    const res = parseSoftMaxPro(softMaxNoEnd);
    expect(res.reads).toHaveLength(2);
    expect(res.reads![0].name).toBe('Plate_450');
    expect(res.reads![0].wavelength).toBe('450 nm');
    expect(res.reads![0].matrix).toEqual([
      [0.111, 0.222, null],
      [0.115, 0.228, 0.333],
    ]);
    expect(res.overflowWells).toHaveLength(1);
    expect(res.overflowWells[0].well).toBe('A3');

    expect(res.reads![1].name).toBe('Plate_570');
    expect(res.reads![1].wavelength).toBe('570 nm');
    expect(res.reads![1].matrix).toEqual([
      [0.041, 0.042, 0.043],
      [0.044, 0.045, 0.046],
    ]);
    expect(res.warnings.some((w) => w.includes('without ~End'))).toBe(true);
  });

  it('parses Tecan kinetic blocks into XYTable time-series curves', () => {
    const tecanKinetic = [
      'Application: Tecan i-control 2.0',
      'Mode: Fluorescence Kinetic',
      '',
      'Cycle Nr.\tA1\tA2\tB1',
      '1\t105\t112\t98',
      '2\t240\t255\t110',
      '3\t520\t545\t122',
      '4\t910\t940\t131',
    ].join('\n');

    expect(detectInstrumentFormat(tecanKinetic)).toBe('tecan_magellan');
    const res = parseTecanMagellan(tecanKinetic);
    expect(res.tables).toHaveLength(1);
    const xy = res.tables[0] as XYTable;
    expect(xy.kind).toBe('xy');
    expect(xy.xValues).toEqual([1, 2, 3, 4]);
    expect(xy.series.map((s) => s.name)).toEqual(['A1', 'A2', 'B1']);
    expect(xy.series[0].subcolumns[0]).toEqual([105, 240, 520, 910]);
  });

  it('handles QuantStudio qPCR Undetermined Ct values and missing reference genes gracefully', () => {
    const qpcr = parseQuantStudioQpcr(QUANTSTUDIO_QPCR_RAW_FIXTURE);
    // Request a reference gene that does NOT exist in the export
    const missingRef = computeLivakDdCt(qpcr, {
      referenceGene: 'ACTB_MISSING',
      calibratorSample: 'Untreated',
    });
    expect(missingRef.calculations).toHaveLength(0);
    expect(missingRef.warnings.length).toBeGreaterThan(0);

    // All-Undetermined target/sample export
    const allUndetText = `* Instrument Type = QuantStudio 7
[Results]
Well\tWell Position\tSample Name\tTarget Name\tTask\tCT
1\tA1\tCtrl\tGAPDH\tUNKNOWN\t18.5
2\tA2\tCtrl\tGENE_X\tUNKNOWN\tUndetermined
3\tA3\tDrug\tGAPDH\tUNKNOWN\t18.6
4\tA4\tDrug\tGENE_X\tUNKNOWN\tUndetermined
`;
    const parsedUndet = parseQuantStudioQpcr(allUndetText);
    expect(parsedUndet.undeterminedWells).toEqual(['A2', 'A4']);
    const ddctUndet = computeLivakDdCt(parsedUndet, {
      referenceGene: 'GAPDH',
      calibratorSample: 'Ctrl',
    });
    expect(ddctUndet.calculations).toHaveLength(0);
    expect(ddctUndet.warnings.some((w) => w.includes('GENE_X'))).toBe(true);
  });
});

// ===========================================================================
// 4. Full Vector & Raster Export QA Across ALL Plot Types
// ===========================================================================

describe('Vector/Raster Publication Export QA Across Every Plot Type', () => {
  function buildAllPlotScenes(): Array<{ name: string; scene: SceneDocument }> {
    const drWs = createDoseResponseWorkspace();
    const xyScene = buildPlotScene(drWs.plots[0], drWs.tables[0]);

    const colTbl: ColumnTable = {
      id: 'col-qa',
      name: 'Column Default QA',
      kind: 'column',
      yTitle: 'Response',
      columns: [
        { id: 'g1', name: 'Ctrl', values: [10, 12, 11, 13, 12] },
        { id: 'g2', name: 'Treat', values: [22, 25, 24, 23, 26] },
      ],
      exclusions: [],
    };
    const colScene = buildPlotScene(
      createDefaultPlotSpec({ id: 'p-col', name: 'Column', sourceId: colTbl.id, kind: 'column', yTitle: 'Response' }),
      colTbl,
    );

    const rmWs = createTwoWayRmMissingWorkspace();
    const groupedScene = buildPlotScene(rmWs.plots[0], rmWs.tables[0]);

    const spWs = createNestedSuperPlotWorkspace();
    const superplotScene = buildPlotScene(spWs.plots[0], spWs.tables[0]);

    const kmWs = createKaplanMeierWorkspace();
    const survivalScene = buildPlotScene(kmWs.plots[0], kmWs.tables[0]);

    const rocRes: RocAnalysisResult = {
      kind: 'roc',
      alpha: 0.05,
      seMethod: 'delong',
      curves: [
        {
          id: 'c1',
          name: 'Biomarker',
          nControl: 20,
          nCase: 20,
          auc: 0.89,
          se: 0.045,
          ciLower: 0.80,
          ciUpper: 0.98,
          pValue: 1e-5,
          optimalCutoff: { threshold: 5.0, sensitivity: 0.85, specificity: 0.85, youdenJ: 0.70 },
          points: [
            { threshold: 10, sensitivity: 0, specificity: 1, fpr: 0, sensCiLower: 0, sensCiUpper: 0.1, specCiLower: 0.9, specCiUpper: 1 },
            { threshold: 5, sensitivity: 0.85, specificity: 0.85, fpr: 0.15, sensCiLower: 0.65, sensCiUpper: 0.96, specCiLower: 0.65, specCiUpper: 0.96 },
            { threshold: 0, sensitivity: 1, specificity: 0, fpr: 1, sensCiLower: 0.9, sensCiUpper: 1, specCiLower: 0, specCiUpper: 0.1 },
          ],
        },
      ],
    };
    const rocScene = buildRocPlotScene({ result: rocRes });

    const corrRes: CorrelationAnalysisResult = {
      kind: 'correlation',
      method: 'pearson',
      alpha: 0.05,
      variableIds: ['a', 'b', 'c'],
      variableNames: ['IL-6', 'TNF', 'IL-10'],
      rMatrix: [
        [1, 0.85, -0.72],
        [0.85, 1, -0.65],
        [-0.72, -0.65, 1],
      ],
      pMatrix: [
        [0, 0.001, 0.01],
        [0.001, 0, 0.02],
        [0.01, 0.02, 0],
      ],
      nMatrix: [
        [10, 10, 10],
        [10, 10, 10],
        [10, 10, 10],
      ],
      pairs: [],
    };
    const heatmapScene = buildHeatmapPlotScene({ result: corrRes });

    const pcaRes: PcaAnalysisResult = {
      kind: 'pca',
      standardize: true,
      nSamples: 4,
      nVariables: 3,
      variableIds: ['a', 'b', 'c'],
      variableNames: ['IL-6', 'TNF', 'IL-10'],
      sampleLabels: ['S1', 'S2', 'S3', 'S4'],
      sampleGroups: ['Ctrl', 'Ctrl', 'Treat', 'Treat'],
      eigenvalues: [2.1, 0.6, 0.3],
      varianceExplained: [0.7, 0.2, 0.1],
      cumulativeVariance: [0.7, 0.9, 1.0],
      scores: [
        [-1.4, 0.2],
        [-1.2, -0.2],
        [1.3, 0.3],
        [1.3, -0.3],
      ],
      loadings: [
        [0.6, 0.2],
        [0.55, -0.35],
        [-0.58, 0.4],
      ],
    };
    const pcaBiplotScene = buildPcaBiplotScene({ result: pcaRes });
    const pcaScreeScene = buildPcaScreeScene({ result: pcaRes });

    const mpWs = createMultiPanelShowcaseWorkspace();
    const multiPanelScene = buildLayoutScene(mpWs.layouts[0], mpWs);

    return [
      { name: 'XY Dose-Response', scene: xyScene },
      { name: 'Column (points_mean_sd)', scene: colScene },
      { name: 'Grouped 2-Way RM', scene: groupedScene },
      { name: 'Nested SuperPlot', scene: superplotScene },
      { name: 'Kaplan-Meier Survival + RiskTable', scene: survivalScene },
      { name: 'ROC Diagnostic', scene: rocScene },
      { name: 'Correlation Heatmap', scene: heatmapScene },
      { name: 'PCA Biplot', scene: pcaBiplotScene },
      { name: 'PCA Scree', scene: pcaScreeScene },
      { name: 'Multi-Panel Nature 2-col', scene: multiPanelScene },
    ];
  }

  it('passes SVG audit, PDF 1.4 xref/text validation, EPS BoundingBox, PNG CRC/IDAT, & TIFF 6.0 IFD across all 10 plot types', () => {
    const scenes = buildAllPlotScenes();
    const dpi = 72; // crisp & fast full binary verification across all 10 plot types

    for (const { name, scene } of scenes) {
      // 1. Illustrator/Figma SVG Audit
      const svg = exportSceneToSvg(scene);
      const audit = auditPublicationSvg(svg);
      expect(audit.valid, `SVG audit failed for ${name}: ${audit.warnings.join('; ')}`).toBe(true);
      expect(audit.hasPhysicalMmDimensions, `${name} missing mm`).toBe(true);
      expect(audit.hasMatchingViewBox, `${name} viewBox mismatch`).toBe(true);
      expect(audit.clippedTextCount, `${name} clipped <text>`).toBe(0);
      expect(audit.hasSquareAxisLinecap, `${name} missing square axis linecap`).toBe(true);
      expect(audit.textElementCount, `${name} missing live <text>`).toBeGreaterThan(0);
      expect(svg, `${name} SVG has NaN/Infinity`).not.toMatch(/\bNaN\b|\bInfinity\b/);

      // 2. Vector PDF 1.4 Binary + xref offset + editable Type1 text validation
      const pdfBytes = exportSceneToPdf(scene);
      validatePdf14Binary(pdfBytes, scene.widthMm, scene.heightMm);

      // 3. PostScript Level 2 EPS BoundingBox & HiResBoundingBox validation
      const eps = exportSceneToEps(scene);
      validateEpsText(eps, scene.widthMm, scene.heightMm);

      // 4. PNG Signature + Every Chunk CRC-32 + IHDR Dimensions + IDAT Decompression
      const expectedW = Math.max(16, Math.round((scene.widthMm / 25.4) * dpi));
      const expectedH = Math.max(16, Math.round((scene.heightMm / 25.4) * dpi));
      const pngBytes = exportSceneToPng(scene, { dpi, supersample: 1 });
      validatePngBinary(pngBytes, expectedW, expectedH);

      // 5. Baseline TIFF 6.0 Header + Ascending IFD Tags + Deflate Strip Decompression
      const tiffBytes = exportSceneToTiff(scene, { dpi, supersample: 1, compression: 'deflate' });
      validateTiffBinary(tiffBytes, expectedW, expectedH, true);
    }
  });

  it('catches clipped <text> inside a clipped <g> group in auditPublicationSvg', () => {
    const badSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="89mm" height="65mm" viewBox="0 0 89 65">
  <g id="layer-axes"><line x1="10" y1="10" x2="10" y2="50" stroke="#111" stroke-linecap="square"/></g>
  <g id="layer-annotations" clip-path="url(#bad-clip)"><text x="20" y="20">Clipped Label</text></g>
</svg>`;
    const audit = auditPublicationSvg(badSvg);
    expect(audit.valid).toBe(false);
    expect(audit.clippedTextCount).toBe(1);
  });
});
