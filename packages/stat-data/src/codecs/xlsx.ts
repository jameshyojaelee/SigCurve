/**
 * Pure-TS Multi-Sheet OOXML `.xlsx` Reader & Writer via `fflate` + XXE-Safe XML Parser.
 *
 * Zero DOM / Zero Node builtins / Zero external SheetJS dependency.
 * CRITICAL SCIENTIFIC GUARANTEE:
 * - String headers and gene symbols (e.g., `SEPT7`, `MARCH1`, `OCT4`, `DEC1`) are strictly
 *   written as OOXML shared strings (`t="s"`) and read back verbatim as strings — NEVER
 *   silently converted into Excel calendar dates!
 */

import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import {
  createEmptyWorkspace,
  getCellAnnotation,
  parseCensoredCellText,
  type CellAnnotation,
  type CellRef,
  type ColumnTable,
  type DataTable,
  type MultipleVariablesTable,
  type SigCurveWorkspace,
  type TableKind,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import {
  assertXmlSafe,
  decodeXmlEntities,
  escapeXml,
  findChild,
  findChildren,
  getAllText,
  parseXml,
  parseXmlAttrs,
  type XmlElement,
} from './xml.js';

export type XlsxCellValue = string | number | boolean | null;

export interface XlsxSheet {
  name: string;
  rows: XlsxCellValue[][];
}

export interface XlsxWorkbook {
  sheets: XlsxSheet[];
}

export interface ReadXlsxOptions {
  maxUncompressedBytes?: number;
  /** Optional predicate selecting which sheets to parse (receives sheet name and 0-based index). */
  sheetFilter?: (name: string, index: number) => boolean;
  /** Optional list of sheet names (exact case-insensitive string or RegExp) to skip parsing. */
  skipSheets?: ReadonlyArray<string | RegExp>;
  /** Optional maximum number of rows (1-based Excel row count) to parse per sheet. */
  maxRows?: number;
}

const MAX_XLSX_BYTES = 100 * 1024 * 1024;
const MAX_XLSX_ENTRIES = 10_000;
const MAX_XLSX_RATIO = 200;
const RATIO_CHECK_MIN_BYTES = 1024 * 1024;
const MAX_EXCEL_ROW = 1_048_576;
const MAX_EXCEL_COL = 16_384;
const MAX_XLSX_MATERIALIZED_CELLS = 5_000_000;

/** Convert 0-based column index to Excel column letters (0 -> 'A', 25 -> 'Z', 26 -> 'AA'). */
export function colIndexToLetters(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/** Convert Excel cell reference (e.g., `AB12`) to 0-based `{ row, col }`. */
export function parseCellReference(ref: string): { row: number; col: number } | null {
  const m = /^([A-Za-z]{1,3})(\d{1,7})$/.exec(ref.trim());
  if (!m) return null;
  const colLetters = m[1].toUpperCase();
  const rowNum = Number.parseInt(m[2], 10);
  if (!Number.isFinite(rowNum) || rowNum < 1 || rowNum > MAX_EXCEL_ROW) return null;
  let col = 0;
  for (let i = 0; i < colLetters.length; i++) {
    col = col * 26 + (colLetters.charCodeAt(i) - 64);
  }
  if (col < 1 || col > MAX_EXCEL_COL) return null;
  return { row: rowNum - 1, col: col - 1 };
}

function assertSafeXlsxPath(name: string): void {
  const normalized = name.replace(/\\/g, '/');
  if (
    normalized.includes('\0') ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split('/').some((seg) => seg === '..')
  ) {
    throw new Error(`XLSX security error: forbidden path "${name}"`);
  }
}

function safeUnzipXlsx(
  bytes: Uint8Array,
  maxUncompressedBytes = MAX_XLSX_BYTES,
): Record<string, Uint8Array> {
  let plannedBytes = 0;
  let plannedCompressedBytes = 0;
  let entryCount = 0;
  const archiveCompressedBytes = bytes.byteLength;
  const entries = unzipSync(bytes, {
    filter(file) {
      assertSafeXlsxPath(file.name);
      entryCount++;
      if (entryCount > MAX_XLSX_ENTRIES) {
        throw new Error(`XLSX security error: entry count exceeds limit (${MAX_XLSX_ENTRIES})`);
      }
      if (file.originalSize > maxUncompressedBytes) {
        throw new Error('XLSX security error: entry decompressed size exceeds limit');
      }
      plannedBytes += file.originalSize;
      plannedCompressedBytes += file.size;
      if (plannedBytes > maxUncompressedBytes) {
        throw new Error('XLSX security error: decompressed workbook exceeds size limit');
      }
      if (
        file.originalSize >= RATIO_CHECK_MIN_BYTES &&
        file.size > 0 &&
        file.originalSize / file.size > MAX_XLSX_RATIO
      ) {
        throw new Error('XLSX security error: suspicious decompression ratio (ZIP bomb protection)');
      }
      if (
        plannedBytes >= RATIO_CHECK_MIN_BYTES &&
        ((plannedCompressedBytes > 0 && plannedBytes / plannedCompressedBytes > MAX_XLSX_RATIO) ||
          (archiveCompressedBytes > 0 && plannedBytes / archiveCompressedBytes > MAX_XLSX_RATIO))
      ) {
        throw new Error('XLSX security error: suspicious archive decompression ratio (ZIP bomb protection)');
      }
      return true;
    },
  });
  let total = 0;
  for (const [k, v] of Object.entries(entries)) {
    assertSafeXlsxPath(k);
    total += v.byteLength;
    if (total > maxUncompressedBytes) {
      throw new Error('XLSX security error: decompressed workbook exceeds size limit');
    }
  }
  if (
    total >= RATIO_CHECK_MIN_BYTES &&
    archiveCompressedBytes > 0 &&
    total / archiveCompressedBytes > MAX_XLSX_RATIO
  ) {
    throw new Error('XLSX security error: suspicious archive decompression ratio (ZIP bomb protection)');
  }
  return entries;
}

function normalizeZipPath(baseDir: string, target: string): string {
  const raw = target.replace(/\\/g, '/');
  const rawParts = raw.startsWith('/')
    ? raw.replace(/^\/+/, '').split('/')
    : raw.startsWith('xl/')
      ? raw.split('/')
      : (baseDir ? `${baseDir}/${raw}` : raw).split('/');
  const resolved: string[] = [];
  for (const seg of rawParts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  return resolved.join('/');
}

function extractSharedStringText(si: XmlElement): string {
  const rChildren = findChildren(si, 'r');
  if (rChildren.length > 0) {
    return rChildren
      .map((r) => {
        const t = findChild(r, 't');
        return t ? getAllText(t) : '';
      })
      .join('');
  }
  const tChild = findChild(si, 't');
  if (tChild) return getAllText(tChild);
  return getAllText(si);
}

const MAX_WORKSHEET_XML_DEPTH = 128;
const EXCEL_ERROR_TOKEN_RE =
  /^#(?:DIV\/0!|N\/A|VALUE!|REF!|NAME\?|NUM!|NULL!|SPILL!|CALC!|FIELD!|CONNECT!|BLOCKED!|UNKNOWN!|GETTING_DATA)$/i;

function getZipEntryCaseInsensitive(
  entries: Record<string, Uint8Array>,
  targetPath: string,
): Uint8Array | undefined {
  if (entries[targetPath]) return entries[targetPath];
  const lower = targetPath.toLowerCase();
  for (const [k, v] of Object.entries(entries)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function parseWorkbookRelationships(entries: Record<string, Uint8Array>): {
  relMap: Map<string, string>;
  sharedStringsPath?: string;
} {
  const relMap = new Map<string, string>();
  let sharedStringsPath: string | undefined;
  const relBytes = getZipEntryCaseInsensitive(entries, 'xl/_rels/workbook.xml.rels');
  if (relBytes) {
    const relRoot = parseXml(strFromU8(relBytes));
    for (const rel of findChildren(relRoot, 'Relationship')) {
      const id = rel.attrs.Id;
      const target = rel.attrs.Target;
      const type = (rel.attrs.Type ?? '').toLowerCase();
      if (target) {
        const resolved = normalizeZipPath('xl', target);
        if (id) {
          relMap.set(id, resolved);
        }
        if (type.endsWith('/sharedstrings') || type.includes('sharedstrings')) {
          sharedStringsPath = resolved;
        }
      }
    }
  }
  return { relMap, sharedStringsPath };
}

function resolveWorkbookSheetDefs(
  entries: Record<string, Uint8Array>,
  preParsedRelMap?: Map<string, string>,
): Array<{ name: string; path: string }> {
  // Parse workbook relationships (rId -> worksheet target path)
  const relMap = preParsedRelMap ?? parseWorkbookRelationships(entries).relMap;

  // Parse workbook.xml for sheet names & order
  const sheetDefs: Array<{ name: string; path: string }> = [];
  const wbBytes = getZipEntryCaseInsensitive(entries, 'xl/workbook.xml');
  if (wbBytes) {
    const wbRoot = parseXml(strFromU8(wbBytes));
    const sheetsEl = findChild(wbRoot, 'sheets');
    if (sheetsEl) {
      let idx = 1;
      for (const sh of findChildren(sheetsEl, 'sheet')) {
        const name = sh.attrs.name || `Sheet${idx}`;
        // Match r:id, id, or any XML-namespace-prefixed *:id attribute (e.g., ns1:id)
        let rId = sh.attrs['r:id'] ?? sh.attrs.id ?? '';
        if (!rId || !relMap.has(rId)) {
          for (const [attrKey, attrVal] of Object.entries(sh.attrs)) {
            if ((attrKey === 'id' || attrKey.endsWith(':id')) && relMap.has(attrVal)) {
              rId = attrVal;
              break;
            }
          }
          if (!rId) {
            rId =
              Object.entries(sh.attrs).find(([attrKey]) => attrKey.endsWith(':id'))?.[1] ?? '';
          }
        }
        const target = relMap.get(rId) ?? `xl/worksheets/sheet${idx}.xml`;
        sheetDefs.push({ name, path: target });
        idx++;
      }
    }
  } else {
    // Fallback: scan xl/worksheets/sheet*.xml
    const wsPaths = Object.keys(entries)
      .filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p))
      .sort();
    wsPaths.forEach((path, i) => sheetDefs.push({ name: `Sheet${i + 1}`, path }));
  }
  return sheetDefs;
}

function shouldSkipSheet(
  name: string,
  index: number,
  options: ReadXlsxOptions,
): boolean {
  if (options.sheetFilter && !options.sheetFilter(name, index)) {
    return true;
  }
  if (options.skipSheets && options.skipSheets.length > 0) {
    const lower = name.trim().toLowerCase();
    for (const rule of options.skipSheets) {
      if (typeof rule === 'string') {
        if (lower === rule.trim().toLowerCase()) return true;
      } else if (rule.test(name)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Fast, streaming, XXE-safe OOXML `<sheetData>` cell extractor.
 * Avoids allocating full DOM `XmlElement` trees for hundreds of thousands of
 * worksheet cells (e.g., high-frequency Agilent Seahorse Raw sensor sheets)
 * while preserving strict XXE/DOCTYPE blocking, nesting-depth caps, and
 * sparse-cell materialization bounds protection.
 */
function parseWorksheetSheetData(
  wsXml: string,
  sharedStrings: readonly string[],
  sheetName: string,
  maxRows?: number,
): XlsxCellValue[][] {
  assertXmlSafe(wsXml);

  const src = wsXml.charCodeAt(0) === 0xfeff ? wsXml.slice(1) : wsXml;
  const len = src.length;
  let pos = 0;
  let depth = 0;

  const rowMap = new Map<number, Map<number, XlsxCellValue>>();
  let maxRow = -1;
  let maxCol = -1;

  let inSheetData = false;
  let sheetDataDepth = -1;
  let inRow = false;
  let rowDepth = -1;
  let currentRowIdx = -1;
  let implicitRow = 0;
  let implicitCol = 0;

  let inCell = false;
  let cellDepth = -1;
  let cellRow = 0;
  let cellCol = 0;
  let cellType = 'n';
  let cellValueBuf = '';
  let hasValueTag = false;
  let inInlineStr = false;
  let inlineStrDepth = -1;
  let inRPh = false;
  let rPhDepth = -1;
  let capturingText = false;
  let captureDepth = -1;

  const recordCell = (r: number, c: number, value: XlsxCellValue): void => {
    if (r < 0 || c < 0) return;
    if (r > maxRow) maxRow = r;
    if (c > maxCol) maxCol = c;
    const projectedCells = (maxRow + 1) * (maxCol + 1);
    if (projectedCells > MAX_XLSX_MATERIALIZED_CELLS) {
      throw new Error(
        `XLSX security error: worksheet "${sheetName}" bounds (${maxRow + 1}x${maxCol + 1} = ${projectedCells} cells) exceed safe materialization limit (${MAX_XLSX_MATERIALIZED_CELLS})`,
      );
    }
    let colMap = rowMap.get(r);
    if (!colMap) {
      colMap = new Map();
      rowMap.set(r, colMap);
    }
    colMap.set(c, value);
  };

  const resolveCellValue = (): XlsxCellValue => {
    if (cellType === 's') {
      const idx = hasValueTag ? Number.parseInt(cellValueBuf.trim(), 10) : Number.NaN;
      return Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length
        ? sharedStrings[idx]
        : '';
    }
    if (cellType === 'inlineStr') {
      return cellValueBuf;
    }
    if (cellType === 'str' || cellType === 'e') {
      return hasValueTag ? cellValueBuf : '';
    }
    if (cellType === 'b') {
      if (!hasValueTag) return null;
      const norm = cellValueBuf.trim().toLowerCase();
      if (norm === '') return null;
      if (norm === '1' || norm === 'true') return true;
      if (norm === '0' || norm === 'false') return false;
      return null;
    }
    const raw = hasValueTag ? cellValueBuf.trim() : '';
    if (raw === '') return null;
    const num = Number(raw);
    return Number.isFinite(num) ? num : raw;
  };

  while (pos < len) {
    const lt = src.indexOf('<', pos);
    if (lt === -1) break;

    if (capturingText && lt > pos) {
      const rawChunk = src.slice(pos, lt);
      cellValueBuf += rawChunk.includes('&') ? decodeXmlEntities(rawChunk) : rawChunk;
    }

    // Comment <!-- ... -->
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end === -1) throw new Error('Malformed XML: unterminated comment');
      pos = end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      if (end === -1) throw new Error('Malformed XML: unterminated CDATA');
      if (capturingText) {
        cellValueBuf += src.slice(lt + 9, end);
      }
      pos = end + 3;
      continue;
    }

    // Processing instruction <? ... ?>
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      if (end === -1) throw new Error('Malformed XML: unterminated processing instruction');
      pos = end + 2;
      continue;
    }

    // Find closing `>` respecting quotes
    let gt = lt + 1;
    let inQuote: '"' | "'" | null = null;
    while (gt < len) {
      const ch = src[gt];
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === '>') {
        break;
      }
      gt++;
    }
    if (gt >= len) {
      throw new Error('Malformed XML: unterminated tag');
    }

    const inner = src.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (!inner) continue;

    // Closing tag </tag>
    if (inner.charCodeAt(0) === 47) {
      if (capturingText && depth === captureDepth) {
        capturingText = false;
        captureDepth = -1;
      }
      if (inRPh && depth === rPhDepth) {
        inRPh = false;
        rPhDepth = -1;
      }
      if (inInlineStr && depth === inlineStrDepth) {
        inInlineStr = false;
        inlineStrDepth = -1;
      }
      if (inCell && depth === cellDepth) {
        recordCell(cellRow, cellCol, resolveCellValue());
        inCell = false;
        cellDepth = -1;
      }
      if (inRow && depth === rowDepth) {
        inRow = false;
        rowDepth = -1;
      }
      if (inSheetData && depth === sheetDataDepth) {
        inSheetData = false;
        sheetDataDepth = -1;
        break;
      }
      if (depth > 0) depth--;
      continue;
    }

    const selfClosing = inner.charCodeAt(inner.length - 1) === 47;
    const body = selfClosing ? inner.slice(0, -1).trim() : inner;
    let spaceIdx = -1;
    for (let k = 0; k < body.length; k++) {
      if (body.charCodeAt(k) <= 32) {
        spaceIdx = k;
        break;
      }
    }
    const rawTag = spaceIdx === -1 ? body : body.slice(0, spaceIdx);
    const colonIdx = rawTag.indexOf(':');
    const localTag = colonIdx >= 0 ? rawTag.slice(colonIdx + 1) : rawTag;
    const attrStr = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);

    const elemDepth = depth + 1;
    if (!selfClosing) {
      if (elemDepth > MAX_WORKSHEET_XML_DEPTH) {
        throw new Error(`XML security error: exceeded maximum nesting depth (${MAX_WORKSHEET_XML_DEPTH})`);
      }
      depth = elemDepth;
    }

    if (!inSheetData) {
      if (localTag === 'sheetData' && !selfClosing) {
        inSheetData = true;
        sheetDataDepth = elemDepth;
      }
      continue;
    }

    if (!inRow) {
      if (localTag === 'row') {
        const attrs = attrStr ? parseXmlAttrs(attrStr) : {};
        const rowIdx = attrs.r ? Number.parseInt(attrs.r, 10) - 1 : implicitRow;
        implicitRow = rowIdx + 1;
        if (maxRows !== undefined && rowIdx >= maxRows) {
          break;
        }
        currentRowIdx = rowIdx;
        implicitCol = 0;
        if (!selfClosing && rowIdx >= 0) {
          inRow = true;
          rowDepth = elemDepth;
        }
      }
      continue;
    }

    if (!inCell) {
      if (localTag === 'c') {
        const attrs = attrStr ? parseXmlAttrs(attrStr) : {};
        const parsedRef = attrs.r ? parseCellReference(attrs.r) : null;
        cellRow = parsedRef ? parsedRef.row : currentRowIdx;
        cellCol = parsedRef ? parsedRef.col : implicitCol;
        implicitCol = cellCol + 1;
        cellType = attrs.t ?? 'n';
        cellValueBuf = '';
        hasValueTag = false;
        inInlineStr = false;
        inlineStrDepth = -1;
        inRPh = false;
        rPhDepth = -1;
        capturingText = false;
        captureDepth = -1;

        if (maxRows !== undefined && cellRow >= maxRows) {
          if (!selfClosing) {
            // Still consume until matching </c> without recording
            inCell = false;
          }
          continue;
        }

        if (selfClosing) {
          recordCell(cellRow, cellCol, resolveCellValue());
        } else {
          inCell = true;
          cellDepth = elemDepth;
        }
      }
      continue;
    }

    // Inside <c ...> ... </c>
    if (localTag === 'v' && !inInlineStr) {
      hasValueTag = true;
      if (!selfClosing) {
        capturingText = true;
        captureDepth = elemDepth;
      }
    } else if (localTag === 'is' && cellType === 'inlineStr' && !selfClosing) {
      inInlineStr = true;
      inlineStrDepth = elemDepth;
    } else if (localTag === 'rPh' && inInlineStr && !selfClosing) {
      inRPh = true;
      rPhDepth = elemDepth;
    } else if (localTag === 't' && inInlineStr && !inRPh && !selfClosing) {
      capturingText = true;
      captureDepth = elemDepth;
    }
  }

  const rows: XlsxCellValue[][] = [];
  for (let r = 0; r <= maxRow; r++) {
    const colMap = rowMap.get(r);
    const rowArr = new Array<XlsxCellValue>(maxCol + 1).fill(null);
    if (colMap) {
      for (const [c, v] of colMap.entries()) {
        rowArr[c] = v;
      }
    }
    rows.push(rowArr);
  }
  return rows;
}

/**
 * Quickly read only the sheet names of an `.xlsx` workbook without parsing any worksheet XML.
 */
export function readXlsxSheetNames(
  bytes: Uint8Array,
  options: { maxUncompressedBytes?: number } = {},
): string[] {
  const entries = safeUnzipXlsx(bytes, options.maxUncompressedBytes);
  return resolveWorkbookSheetDefs(entries).map((d) => d.name);
}

/**
 * Read a multi-sheet OOXML `.xlsx` `Uint8Array` into raw `XlsxWorkbook` sheets.
 * Preserves all strings verbatim without date mangling.
 * Supports selective sheet reading (`sheetFilter`, `skipSheets`) and `maxRows` for fast detection.
 */
export function readXlsxWorkbook(
  bytes: Uint8Array,
  options: ReadXlsxOptions = {},
): XlsxWorkbook {
  const entries = safeUnzipXlsx(bytes, options.maxUncompressedBytes);

  // 1. Parse workbook relationships & resolve sheet names/paths first so we can skip sharedStrings if 0 sheets match
  const { relMap, sharedStringsPath } = parseWorkbookRelationships(entries);
  const sheetDefs = resolveWorkbookSheetDefs(entries, relMap);
  const selectedDefs = sheetDefs.filter((def, idx) => !shouldSkipSheet(def.name, idx, options));

  if (selectedDefs.length === 0) {
    return { sheets: [] };
  }

  // 2. Parse optional sharedStrings.xml using relationship target (with case-insensitive fallback)
  const sharedStrings: string[] = [];
  const sstBytes =
    (sharedStringsPath ? getZipEntryCaseInsensitive(entries, sharedStringsPath) : undefined) ??
    getZipEntryCaseInsensitive(entries, 'xl/sharedStrings.xml');
  if (sstBytes) {
    const sstRoot = parseXml(strFromU8(sstBytes));
    for (const si of findChildren(sstRoot, 'si')) {
      sharedStrings.push(extractSharedStringText(si));
    }
  }

  // 3. Stream-parse each selected worksheet `<sheetData>` cleanly without building huge DOM trees
  const sheets: XlsxSheet[] = [];
  for (const def of selectedDefs) {
    const rawSheet = getZipEntryCaseInsensitive(entries, def.path);
    if (!rawSheet) continue;
    const rows = parseWorksheetSheetData(
      strFromU8(rawSheet),
      sharedStrings,
      def.name,
      options.maxRows,
    );
    sheets.push({ name: def.name, rows });
  }

  return { sheets };
}

function sanitizeSheetName(name: string, index: number, used: Set<string>): string {
  // Excel rules: max 31 chars, forbidden chars \ / ? * [ ] :, no leading/trailing apostrophe
  let clean = name
    .replace(/[\\/?*[\]:]/g, '_')
    .trim()
    .replace(/^'+|'+$/g, '')
    .trim();
  if (!clean) clean = `Sheet${index + 1}`;
  clean = clean.slice(0, 31).replace(/^'+|'+$/g, '').trim() || `Sheet${index + 1}`;
  if (!used.has(clean.toLowerCase())) {
    used.add(clean.toLowerCase());
    return clean;
  }
  let counter = index + 1;
  while (true) {
    const suffix = `_${counter}`;
    const base = clean.slice(0, 31 - suffix.length).replace(/^'+|'+$/g, '') || 'Sheet';
    const dedup = `${base}${suffix}`;
    if (!used.has(dedup.toLowerCase())) {
      used.add(dedup.toLowerCase());
      return dedup;
    }
    counter++;
  }
}

/**
 * Write a multi-sheet `XlsxWorkbook` to a standards-compliant OOXML `.xlsx` `Uint8Array`.
 * All strings are explicitly encoded in `xl/sharedStrings.xml` (`t="s"`) to prevent
 * Excel from auto-converting gene symbols like `SEPT7` or `MARCH1` into dates.
 */
export function writeXlsxWorkbook(workbook: XlsxWorkbook): Uint8Array {
  const sheets = workbook.sheets.length > 0 ? workbook.sheets : [{ name: 'Sheet1', rows: [] }];
  const sharedStrings: string[] = [];
  const ssIndex = new Map<string, number>();

  const internString = (s: string): number => {
    const existing = ssIndex.get(s);
    if (existing !== undefined) return existing;
    const idx = sharedStrings.length;
    sharedStrings.push(s);
    ssIndex.set(s, idx);
    return idx;
  };

  const files: Zippable = {};
  const usedNames = new Set<string>();
  const sheetEntries: Array<{ name: string; sheetId: number; rId: string; file: string }> = [];

  for (let si = 0; si < sheets.length; si++) {
    const sh = sheets[si];
    const safeName = sanitizeSheetName(sh.name, si, usedNames);
    const sheetNum = si + 1;
    const file = `worksheets/sheet${sheetNum}.xml`;
    sheetEntries.push({ name: safeName, sheetId: sheetNum, rId: `rId${sheetNum}`, file });

    const rowXmlParts: string[] = [];
    for (let r = 0; r < sh.rows.length; r++) {
      const row = sh.rows[r];
      const cellsXml: string[] = [];
      for (let c = 0; c < row.length; c++) {
        const val = row[c];
        if (val === null || val === undefined || val === '') continue;
        const ref = `${colIndexToLetters(c)}${r + 1}`;
        if (typeof val === 'number') {
          if (Number.isFinite(val)) {
            cellsXml.push(`<c r="${ref}"><v>${val}</v></c>`);
          }
        } else if (typeof val === 'boolean') {
          cellsXml.push(`<c r="${ref}" t="b"><v>${val ? 1 : 0}</v></c>`);
        } else {
          const idx = internString(String(val));
          cellsXml.push(`<c r="${ref}" t="s"><v>${idx}</v></c>`);
        }
      }
      if (cellsXml.length > 0) {
        rowXmlParts.push(`<row r="${r + 1}">${cellsXml.join('')}</row>`);
      }
    }

    const wsXml = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
      '<sheetData>',
      ...rowXmlParts,
      '</sheetData>',
      '</worksheet>',
    ].join('');

    files[`xl/${file}`] = strToU8(wsXml);
  }

  // xl/sharedStrings.xml
  const sstItems = sharedStrings
    .map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`)
    .join('');
  files['xl/sharedStrings.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">` +
      sstItems +
      '</sst>',
  );

  // xl/styles.xml (minimal valid stylesheet)
  files['xl/styles.xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="1"><font><sz val="11"/><name val="Arial"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
      '</styleSheet>',
  );

  // xl/workbook.xml
  const wbSheetsXml = sheetEntries
    .map(
      (s) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${s.sheetId}" r:id="${s.rId}"/>`,
    )
    .join('');
  files['xl/workbook.xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets>${wbSheetsXml}</sheets>` +
      '</workbook>',
  );

  // xl/_rels/workbook.xml.rels
  const wbRels = [
    ...sheetEntries.map(
      (s) =>
        `<Relationship Id="${s.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${s.file}"/>`,
    ),
    `<Relationship Id="rIdSharedStrings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`,
    `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
  ].join('');
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRels}</Relationships>`,
  );

  // _rels/.rels
  files['_rels/.rels'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
  );

  // [Content_Types].xml
  const sheetOverrides = sheetEntries
    .map(
      (s) =>
        `<Override PartName="/xl/${s.file}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('');
  files['[Content_Types].xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      sheetOverrides +
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>',
  );

  return zipSync(files, { level: 6 });
}

function resolveXlsxCellOutput(
  table: DataTable,
  ref: CellRef,
  val: XlsxCellValue | undefined,
): XlsxCellValue {
  if (val !== null && val !== undefined) return val;
  return getCellAnnotation(table, ref)?.rawText ?? null;
}

/** Convert a `DataTable` into a clean `XlsxSheet` preserving all string identifiers and censored annotations verbatim. */
export function dataTableToXlsxSheet(table: DataTable): XlsxSheet {
  const rows: XlsxCellValue[][] = [];
  switch (table.kind) {
    case 'xy': {
      const header: XlsxCellValue[] = [table.xTitle ?? 'X'];
      for (const s of table.series) {
        if (s.subcolumns.length <= 1) header.push(s.name);
        else s.subcolumns.forEach((_, idx) => header.push(`${s.name} (${idx + 1})`));
      }
      rows.push(header);
      const nRows = Math.max(
        table.xValues.length,
        ...table.series.flatMap((s) => s.subcolumns.map((sc) => sc.length)),
        ...(table.cellAnnotations ?? []).map((a) => a.cellRef.rowIndex + 1),
      );
      for (let r = 0; r < nRows; r++) {
        const row: XlsxCellValue[] = [
          resolveXlsxCellOutput(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }, table.xValues[r]),
        ];
        for (const s of table.series) {
          s.subcolumns.forEach((sc, sci) => {
            row.push(
              resolveXlsxCellOutput(table, { columnId: s.id, subcolumnIndex: sci, rowIndex: r }, sc[r]),
            );
          });
        }
        rows.push(row);
      }
      break;
    }
    case 'column': {
      rows.push(table.columns.map((c) => c.name));
      const nRows = Math.max(
        0,
        ...table.columns.map((c) => c.values.length),
        ...(table.cellAnnotations ?? []).map((a) => a.cellRef.rowIndex + 1),
      );
      for (let r = 0; r < nRows; r++) {
        rows.push(
          table.columns.map((c) =>
            resolveXlsxCellOutput(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r }, c.values[r]),
          ),
        );
      }
      break;
    }
    case 'grouped': {
      const header: XlsxCellValue[] = [table.rowFactorName ?? 'Row'];
      for (const g of table.groups) {
        g.subcolumns.forEach((_, idx) => header.push(`${g.name} (${idx + 1})`));
      }
      rows.push(header);
      for (let r = 0; r < table.rowLabels.length; r++) {
        const row: XlsxCellValue[] = [table.rowLabels[r]];
        for (const g of table.groups) {
          g.subcolumns.forEach((sc, sci) => {
            row.push(
              resolveXlsxCellOutput(table, { columnId: g.id, subcolumnIndex: sci, rowIndex: r }, sc[r]),
            );
          });
        }
        rows.push(row);
      }
      break;
    }
    case 'nested': {
      const header: XlsxCellValue[] = [];
      let maxRows = 0;
      for (const g of table.groups) {
        for (const rep of g.replicates) {
          header.push(`${g.name} — ${rep.name}`);
          if (rep.values.length > maxRows) maxRows = rep.values.length;
        }
      }
      for (const a of table.cellAnnotations ?? []) {
        if (a.cellRef.rowIndex + 1 > maxRows) maxRows = a.cellRef.rowIndex + 1;
      }
      rows.push(header);
      for (let r = 0; r < maxRows; r++) {
        const row: XlsxCellValue[] = [];
        for (const g of table.groups) {
          g.replicates.forEach((rep, ri) => {
            row.push(
              resolveXlsxCellOutput(table, { columnId: g.id, subcolumnIndex: ri, rowIndex: r }, rep.values[r]),
            );
          });
        }
        rows.push(row);
      }
      break;
    }
    case 'contingency': {
      rows.push([table.rowFactorName ?? 'Row', ...table.columns.map((c) => c.name)]);
      for (let r = 0; r < table.rowLabels.length; r++) {
        rows.push([
          table.rowLabels[r],
          ...table.columns.map((c) =>
            resolveXlsxCellOutput(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r }, c.counts[r]),
          ),
        ]);
      }
      break;
    }
    case 'survival': {
      const header: XlsxCellValue[] = [];
      let maxRows = 0;
      for (const arm of table.arms) {
        header.push(`${arm.name} Time`, `${arm.name} Event`);
        maxRows = Math.max(maxRows, arm.times.length, arm.status.length);
      }
      rows.push(header);
      for (let r = 0; r < maxRows; r++) {
        const row: XlsxCellValue[] = [];
        for (const arm of table.arms) {
          row.push(
            resolveXlsxCellOutput(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r }, arm.times[r]),
            resolveXlsxCellOutput(table, { columnId: arm.id, subcolumnIndex: 1, rowIndex: r }, arm.status[r]),
          );
        }
        rows.push(row);
      }
      break;
    }
    case 'parts_of_whole': {
      rows.push(['Category', table.valueTitle ?? 'Value']);
      table.slices.forEach((sl, r) => {
        rows.push([
          sl.label,
          resolveXlsxCellOutput(table, { columnId: 'values', subcolumnIndex: 0, rowIndex: r }, sl.value),
        ]);
      });
      break;
    }
    case 'multiple_variables': {
      rows.push(table.columns.map((c) => c.name));
      const nRows = Math.max(
        0,
        ...table.columns.map((c) => c.values.length),
        ...(table.cellAnnotations ?? []).map((a) => a.cellRef.rowIndex + 1),
      );
      for (let r = 0; r < nRows; r++) {
        rows.push(
          table.columns.map((c) =>
            resolveXlsxCellOutput(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r }, c.values[r]),
          ),
        );
      }
      break;
    }
  }
  return { name: table.name, rows };
}

/** Export every `DataTable` in a `SigCurveWorkspace` into a multi-sheet `.xlsx` archive. */
export function exportWorkspaceToXlsx(workspace: SigCurveWorkspace): Uint8Array {
  return writeXlsxWorkbook({
    sheets: workspace.tables.map((t) => dataTableToXlsxSheet(t)),
  });
}

/** Import an `.xlsx` file into a `SigCurveWorkspace`, preserving all string columns/headers verbatim. */
export function importXlsxToWorkspace(
  bytes: Uint8Array,
  options: { tableKind?: TableKind; workspaceName?: string; now?: string } = {},
): SigCurveWorkspace {
  const wb = readXlsxWorkbook(bytes);
  const now = options.now ?? new Date().toISOString();
  const ws = createEmptyWorkspace({
    id: 'ws-xlsx-import',
    name: options.workspaceName ?? (wb.sheets[0]?.name || 'Excel Import'),
    now,
  });

  for (let si = 0; si < wb.sheets.length; si++) {
    const sheet = wb.sheets[si];
    if (sheet.rows.length === 0) continue;

    // Skip leading empty rows before locating the header row
    const firstNonEmptyRowIdx = sheet.rows.findIndex((row) =>
      row.some((v) => v !== null && v !== undefined && String(v).trim() !== ''),
    );
    if (firstNonEmptyRowIdx === -1) continue;

    const rawHeaderRow = sheet.rows[firstNonEmptyRowIdx];
    const dataRows = sheet.rows.slice(firstNonEmptyRowIdx + 1);
    // The worksheet reader pads every row to the width of the widest row.
    const totalCols = rawHeaderRow.length;

    // Ignore completely blank spacer columns (empty header AND all-empty data)
    const activeColIndices: number[] = [];
    for (let c = 0; c < totalCols; c++) {
      const hdr = rawHeaderRow[c];
      const hasHeader = hdr !== null && hdr !== undefined && String(hdr).trim() !== '';
      const hasData = dataRows.some((r) => {
        const v = r[c];
        return v !== null && v !== undefined && String(v).trim() !== '';
      });
      if (hasHeader || hasData) {
        activeColIndices.push(c);
      }
    }
    if (activeColIndices.length === 0) continue;

    const headerRow = activeColIndices.map((c, idx) => {
      const v = rawHeaderRow[c];
      return v !== null && v !== undefined && String(v).trim() !== '' ? String(v) : `Col ${idx + 1}`;
    });
    const nCols = activeColIndices.length;

    // Inspect each column to see if numeric (including censored tokens) or string/gene IDs, ignoring blank columns & Excel error tokens
    const colStats = activeColIndices.map((c) => {
      let numCount = 0;
      let censoredCount = 0;
      let nonEmptyNonError = 0;
      for (const r of dataRows) {
        const v = r[c];
        if (v === null || v === undefined || v === '') continue;
        if (typeof v === 'string' && EXCEL_ERROR_TOKEN_RE.test(v.trim())) continue;
        nonEmptyNonError++;
        if (typeof v === 'number' && Number.isFinite(v)) numCount++;
        else if (typeof v === 'string' && parseCensoredCellText(v) !== null) censoredCount++;
      }
      return { numCount, censoredCount, nonEmptyNonError };
    });

    const colIsNumeric = colStats.map(
      ({ numCount, censoredCount, nonEmptyNonError }) =>
        nonEmptyNonError === 0 || (numCount > 0 && numCount + censoredCount === nonEmptyNonError),
    );
    const hasStringDataCol = colStats.some(
      ({ numCount, censoredCount, nonEmptyNonError }) =>
        nonEmptyNonError > 0 && (numCount === 0 || numCount + censoredCount < nonEmptyNonError),
    );
    const targetKind: TableKind =
      options.tableKind ?? (hasStringDataCol ? 'multiple_variables' : 'column');

    const cellAnnotations: CellAnnotation[] = [];
    const readNumericWithCensored = (
      rawVal: XlsxCellValue | undefined,
      columnId: string,
      subcolumnIndex: number,
      rowIndex: number,
    ): number | null => {
      if (typeof rawVal === 'number' && Number.isFinite(rawVal)) return rawVal;
      if (typeof rawVal === 'string') {
        const parsedAnn = parseCensoredCellText(rawVal);
        if (parsedAnn) {
          cellAnnotations.push({
            cellRef: { columnId, subcolumnIndex, rowIndex },
            ...parsedAnn,
          });
        }
      }
      return null;
    };

    if (targetKind === 'xy' && nCols >= 2) {
      const xCol = activeColIndices[0];
      const xy: XYTable = {
        id: `xlsx-tbl-${si + 1}`,
        name: sheet.name,
        kind: 'xy',
        xTitle: headerRow[0],
        xFormat: 'numbers',
        xValues: dataRows.map((r, rowIdx) => readNumericWithCensored(r[xCol], '__x__', 0, rowIdx)),
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: headerRow.slice(1).map((h, idx) => {
          const c = activeColIndices[idx + 1];
          const sid = `ser-${idx}`;
          return {
            id: sid,
            name: h,
            subcolumns: [
              dataRows.map((r, rowIdx) => readNumericWithCensored(r[c], sid, 0, rowIdx)),
            ],
          };
        }),
        exclusions: [],
        ...(cellAnnotations.length > 0 ? { cellAnnotations } : {}),
      };
      ws.tables.push(xy);
    } else if (targetKind === 'multiple_variables') {
      const mv: MultipleVariablesTable = {
        id: `xlsx-tbl-${si + 1}`,
        name: sheet.name,
        kind: 'multiple_variables',
        columns: headerRow.map((h, idx) => {
          const c = activeColIndices[idx];
          const isNum = colIsNumeric[idx];
          const cid = `var-${idx}`;
          return {
            id: cid,
            name: h,
            kind: isNum ? 'numeric' : 'categorical',
            values: dataRows.map((r, rowIdx) => {
              const v = r[c];
              if (v === null || v === undefined) return null;
              if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
              if (isNum) {
                if (typeof v === 'string' && EXCEL_ERROR_TOKEN_RE.test(v.trim())) return null;
                return readNumericWithCensored(v, cid, 0, rowIdx);
              }
              return v;
            }),
          };
        }),
        exclusions: [],
        ...(cellAnnotations.length > 0 ? { cellAnnotations } : {}),
      };
      ws.tables.push(mv);
    } else {
      const colTable: ColumnTable = {
        id: `xlsx-tbl-${si + 1}`,
        name: sheet.name,
        kind: 'column',
        columns: headerRow.map((h, idx) => {
          const c = activeColIndices[idx];
          const cid = `col-${idx}`;
          return {
            id: cid,
            name: h,
            values: dataRows.map((r, rowIdx) => readNumericWithCensored(r[c], cid, 0, rowIdx)),
          };
        }),
        exclusions: [],
        ...(cellAnnotations.length > 0 ? { cellAnnotations } : {}),
      };
      ws.tables.push(colTable);
    }
  }

  ws.provenance.push({
    id: 'prov-import-xlsx',
    timestamp: now,
    actor: 'importer',
    action: 'import_xlsx',
    summary: `Imported ${ws.tables.length} sheet(s) from OOXML .xlsx (strings preserved verbatim)`,
  });
  return ws;
}
