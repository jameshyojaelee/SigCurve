/**
 * Pure-TS GraphPad Prism v10+ `.prism` (ZIP / JSON / CSV) Reader & Writer.
 *
 * Uses `fflate` (zero DOM, zero Node builtins — runs identically in Browser, Tauri, CLI, MCP).
 * Archive structure:
 * - `document.json`: root manifest (`formatVersion`, `sheets[]`, `metadata`)
 * - `data/sheets/<sheetUid>/sheet.json`: sheet title, `tableUid`, `tableType`
 * - `data/tables/<tableUid>/content.json`: structured Prism 10 schema (columns, subcolumns, exclusions, rowTitles)
 * - `data/tables/<tableUid>/data.csv`: RFC 4180 table grid
 *
 * Includes defensive fallback traversal across Prism 10.0–10.4 minor variations and ZIP-bomb/path guards.
 */

import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { SIGCURVE_ENGINE_VERSION } from '@sigcurve/stat-core';
import {
  createEmptyWorkspace,
  getCellAnnotation,
  parseCensoredCellText,
  parsePrismNonNumericAnnotation,
  summarizeCellAnnotations,
  type CellAnnotation,
  type CellExclusion,
  type CellRef,
  type CellValue,
  type ColumnTable,
  type ContingencyTable,
  type DataTable,
  type GroupedTable,
  type MultipleVariablesTable,
  type NestedTable,
  type ParsedCellAnnotation,
  type PartsOfWholeTable,
  type SigCurveWorkspace,
  type SubcolumnFormat,
  type SurvivalEventStatus,
  type SurvivalTable,
  type TableKind,
  type XColumnFormat,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import { parseCsvGrid, parseLocaleNumber, serializeCsvGrid } from './csv.js';

const MAX_ZIP_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MB safety ceiling
const MAX_ZIP_ENTRIES = 10_000;
const MAX_ZIP_RATIO = 200;
const RATIO_CHECK_MIN_BYTES = 1024 * 1024; // enforce ratio guard for > 1 MB declared entries

type PrismRichTitle = string | { string?: string } | null | undefined;

interface PrismNativeTableRef {
  '@class'?: string;
  uid?: string;
  format?: string;
  dataFormat?: string;
  replicatesCount?: number;
  xDataSet?: string;
  xDataSetFormat?: string;
  rowTitlesDataSet?: string;
  dataSets?: string[];
}

interface PrismNativeDataSetJson {
  uid?: string;
  title?: PrismRichTitle;
  format?: string;
  attributes?: string[];
  excluded?: Array<number | string | { row?: number; rowIndex?: number; subcolumn?: number; replicate?: number }>;
  excludedRows?: number[];
  cellAttributes?: Array<{
    row?: number;
    rowIndex?: number;
    subcolumn?: number;
    replicate?: number;
    excluded?: boolean;
    attributes?: string[];
  }>;
  replicates?: Array<{
    valueType?: string;
    title?: PrismRichTitle;
    excluded?: number[];
    excludedRows?: number[];
  }>;
  'replicate ranges'?: Array<{
    range?: string;
    replicate?: { valueType?: string };
  }>;
}

interface PrismDocumentJson {
  formatVersion?: string;
  application?: string;
  title?: PrismRichTitle;
  sheets?:
    | Array<{ uid?: string; id?: string; path?: string; tableUid?: string; title?: PrismRichTitle }>
    | Record<
        string,
        | string[]
        | { uid?: string; title?: PrismRichTitle; tableUid?: string; table_uid?: string }
      >;
}

interface PrismSheetJson {
  uid?: string;
  title?: PrismRichTitle;
  name?: PrismRichTitle;
  tableUid?: string;
  table_uid?: string;
  dataTableUid?: string;
  tableId?: string;
  tableType?: string;
  kind?: string;
  table?: PrismNativeTableRef;
}

interface PrismTableContentJson {
  uid?: string;
  title?: string;
  tableType?: string;
  kind?: TableKind;
  subcolumnFormat?: SubcolumnFormat;
  subcolumnCount?: number;
  nativeDataFormat?: string;
  nativeXDataFormat?: string;
  xFormat?: XColumnFormat;
  hasXError?: boolean;
  hasXErrorUpper?: boolean;
  hasRowTitles?: boolean;
  hasHeader?: boolean;
  nativePrism10?: boolean;
  xTitle?: string;
  xUnits?: string;
  yTitle?: string;
  yUnits?: string;
  rowFactorName?: string;
  columnFactorName?: string;
  groupFactorName?: string;
  bioReplicateLabel?: string;
  rowLabels?: string[];
  rowTitles?: string[];
  matchedRows?: boolean;
  repeatedMeasures?: GroupedTable['repeatedMeasures'];
  columns?: Array<{
    id?: string;
    title?: string;
    name?: string;
    subcolumns?: number;
    subcolumnLabels?: string[];
    replicateIds?: string[];
    replicateLengths?: number[];
    batchIds?: Array<string | null>;
    kind?: 'numeric' | 'categorical' | 'ordinal' | 'id';
    units?: string;
    levels?: string[];
    ordinalNumeric?: boolean[];
    rowCount?: number;
    nativeFormat?: string;
  }>;
  dataSets?: Array<{
    id?: string;
    title?: string;
    name?: string;
    subcolumns?: number;
    subcolumnLabels?: string[];
    replicateIds?: string[];
    replicateLengths?: number[];
    batchIds?: Array<string | null>;
    kind?: 'numeric' | 'categorical' | 'ordinal' | 'id';
    units?: string;
    levels?: string[];
    ordinalNumeric?: boolean[];
    rowCount?: number;
    nativeFormat?: string;
  }>;
  exclusions?: CellExclusion[];
  cellAnnotations?: CellAnnotation[];
  excluded?: unknown[];
  excludedCells?: unknown[];
  cellAttributes?: unknown[];
  nativeExclusionHints?: Array<{
    columnId: string;
    subcolumnIndex: number;
    rowIndex: number;
    ruleDetail?: string;
  }>;
  numberOfColumns?: number;
  numberOfRows?: number;
}

export interface PrismArchiveReadResult {
  workspace: SigCurveWorkspace;
  formatVersion?: string;
  warnings: string[];
}

function assertSafeArchiveEntryPath(name: string): void {
  const normalized = name.replace(/\\/g, '/');
  if (
    normalized.includes('\0') ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split('/').some((seg) => seg === '..')
  ) {
    throw new Error(`Archive security error: forbidden path "${name}"`);
  }
}

function safeUnzipEntries(
  bytes: Uint8Array,
  maxUncompressedBytes = MAX_ZIP_UNCOMPRESSED_BYTES,
): Record<string, Uint8Array> {
  let plannedBytes = 0;
  let plannedCompressedBytes = 0;
  let entryCount = 0;
  const archiveCompressedBytes = bytes.byteLength;
  const entries = unzipSync(bytes, {
    filter(file) {
      assertSafeArchiveEntryPath(file.name);
      entryCount++;
      if (entryCount > MAX_ZIP_ENTRIES) {
        throw new Error(`Archive security error: entry count exceeds limit (${MAX_ZIP_ENTRIES})`);
      }
      if (file.originalSize > maxUncompressedBytes) {
        throw new Error('Archive security error: entry decompressed size exceeds safety limit');
      }
      plannedBytes += file.originalSize;
      plannedCompressedBytes += file.size;
      if (plannedBytes > maxUncompressedBytes) {
        throw new Error('Archive security error: total decompressed size exceeds safety limit');
      }
      if (
        file.originalSize >= RATIO_CHECK_MIN_BYTES &&
        file.size > 0 &&
        file.originalSize / file.size > MAX_ZIP_RATIO
      ) {
        throw new Error('Archive security error: suspicious decompression ratio (ZIP bomb protection)');
      }
      if (
        plannedBytes >= RATIO_CHECK_MIN_BYTES &&
        ((plannedCompressedBytes > 0 && plannedBytes / plannedCompressedBytes > MAX_ZIP_RATIO) ||
          (archiveCompressedBytes > 0 && plannedBytes / archiveCompressedBytes > MAX_ZIP_RATIO))
      ) {
        throw new Error('Archive security error: suspicious archive decompression ratio (ZIP bomb protection)');
      }
      return true;
    },
  });

  // Post-inflate actual-size verification (defends against spoofed ZIP headers)
  let actualBytes = 0;
  for (const [name, data] of Object.entries(entries)) {
    assertSafeArchiveEntryPath(name);
    actualBytes += data.byteLength;
    if (actualBytes > maxUncompressedBytes) {
      throw new Error('Archive security error: decompressed size exceeds safety limit');
    }
  }
  return entries;
}

function parseJsonEntry<T>(entries: Record<string, Uint8Array>, path: string): T | undefined {
  const raw = entries[path];
  if (!raw) return undefined;
  try {
    return JSON.parse(strFromU8(raw)) as T;
  } catch {
    return undefined;
  }
}

function unwrapPrismTitle(raw: PrismRichTitle): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (raw && typeof raw === 'object' && typeof raw.string === 'string') {
    const trimmed = raw.string.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function normalizePrismTableKind(raw?: string): TableKind {
  const s = (raw ?? '').toLowerCase().replace(/[^a-z_]/g, '');
  if (s === 'xy') return 'xy';
  if (s === 'grouped' || s === 'twoway') return 'grouped';
  if (s === 'nested') return 'nested';
  if (s === 'contingency') return 'contingency';
  if (s === 'survival') return 'survival';
  if (s === 'partsofwhole' || s === 'parts_of_whole') return 'parts_of_whole';
  if (s === 'multiplevariables' || s === 'multiple_variables') return 'multiple_variables';
  return 'column';
}

function mapPrism10DataFormat(dataFormat?: string): SubcolumnFormat {
  const f = (dataFormat ?? '').toLowerCase().trim();
  // Prism displays CV but stores the spread as SD in the native dataset.
  if (f === 'y_cv' || f === 'y_cv_n') return 'mean_sd_n';
  if (f === 'y_sd_n' || f === 'y_sd' || f === 'sdn' || f === 'sd' || f === 'mean_sd_n') {
    return 'mean_sd_n';
  }
  if (
    f === 'y_se_n' ||
    f === 'y_se' ||
    f === 'y_sem_n' ||
    f === 'y_sem' ||
    f === 'sen' ||
    f === 'se' ||
    f === 'semn' ||
    f === 'sem' ||
    f === 'mean_sem_n'
  ) {
    return 'mean_sem_n';
  }
  if (
    f === 'y_high_low' ||
    f === 'y_low_high' ||
    f === 'y_upper_lower' ||
    f === 'y_plus_minus' ||
    f === 'y_ci' ||
    f === 'mean_ci_n'
  ) {
    return 'mean_ci_n';
  }
  return 'replicates';
}

function impliedSubcolumnCountForDataFormat(dataFormat?: string): number {
  const f = (dataFormat ?? '').toLowerCase().trim();
  if (
    f === 'y_sd_n' ||
    f === 'y_se_n' ||
    f === 'y_sem_n' ||
    f === 'y_cv_n' ||
    f === 'y_high_low' ||
    f === 'y_low_high' ||
    f === 'y_upper_lower' ||
    f === 'y_plus_minus' ||
    f === 'x_sd_n' ||
    f === 'x_se_n' ||
    f === 'x_sem_n' ||
    f === 'x_high_low' ||
    f === 'x_low_high' ||
    f === 'x_upper_lower' ||
    f === 'x_plus_minus'
  ) {
    return 3;
  }
  if (
    f === 'y_sd' ||
    f === 'y_se' ||
    f === 'y_sem' ||
    f === 'y_cv' ||
    f === 'x_sd' ||
    f === 'x_se' ||
    f === 'x_sem'
  ) {
    return 2;
  }
  return 1;
}

function countNativeDataSetSubcolumns(
  dsJson: PrismNativeDataSetJson | undefined,
  fallbackReplicates?: number,
  dataFormat?: string,
): number {
  if (Array.isArray(dsJson?.replicates) && dsJson.replicates.length > 0) {
    return dsJson.replicates.length;
  }
  const ranges = dsJson?.['replicate ranges'];
  if (Array.isArray(ranges) && ranges.length > 0) {
    let maxEnd = -1;
    for (const rr of ranges) {
      const rng = rr?.range;
      if (typeof rng !== 'string') continue;
      const tildeIdx = rng.indexOf('~');
      const endStr = tildeIdx >= 0 ? rng.slice(tildeIdx + 1) : rng;
      const parsed = Number.parseInt(endStr, 10);
      if (Number.isFinite(parsed) && parsed > maxEnd) maxEnd = parsed;
    }
    if (maxEnd >= 0) {
      return Math.max(maxEnd + 1, fallbackReplicates ?? 1);
    }
  }
  // Check implied summary subcolumn count BEFORE falling back to fallbackReplicates (e.g. replicatesCount: 1)
  const impliedFromDs = impliedSubcolumnCountForDataFormat(dsJson?.format);
  if (impliedFromDs > 1) return impliedFromDs;
  const impliedFromTable = impliedSubcolumnCountForDataFormat(dataFormat);
  if (impliedFromTable > 1) return impliedFromTable;

  if (typeof fallbackReplicates === 'number' && fallbackReplicates >= 1) {
    return Math.floor(fallbackReplicates);
  }
  return 1;
}

function normalizeNativeAsymSubcolumns(
  rawFormat: string | undefined,
  subcolumns: CellValue[][],
): CellValue[][] {
  const f = (rawFormat ?? '').toLowerCase().trim();
  if (subcolumns.length < 3) return subcolumns;
  const rowLen = Math.max(...subcolumns.map((sc) => sc.length), 0);
  const pad = (sc: CellValue[] | undefined): CellValue[] =>
    Array.from({ length: rowLen }, (_, r) => sc?.[r] ?? null);

  if (f === 'y_upper_lower' || f === 'y_high_low') {
    // [mean, upper, lower] -> canonical 4-subcol [mean, ci_lower, ci_upper, nulls]
    return [pad(subcolumns[0]), pad(subcolumns[2]), pad(subcolumns[1]), new Array<CellValue>(rowLen).fill(null)];
  }
  if (f === 'y_low_high') {
    // [mean, lower, upper] -> canonical 4-subcol [mean, ci_lower, ci_upper, nulls]
    return [pad(subcolumns[0]), pad(subcolumns[1]), pad(subcolumns[2]), new Array<CellValue>(rowLen).fill(null)];
  }
  if (f === 'y_plus_minus') {
    // [mean, +err, -err] -> canonical 4-subcol [mean, mean - |errMinus|, mean + |errPlus|, nulls]
    const means = pad(subcolumns[0]);
    const errPlus = pad(subcolumns[1]);
    const errMinus = pad(subcolumns[2]);
    const lowers: CellValue[] = means.map((m, r) => {
      const em = errMinus[r];
      return m !== null && em !== null && Number.isFinite(m) && Number.isFinite(em)
        ? m - Math.abs(em)
        : null;
    });
    const uppers: CellValue[] = means.map((m, r) => {
      const ep = errPlus[r];
      return m !== null && ep !== null && Number.isFinite(m) && Number.isFinite(ep)
        ? m + Math.abs(ep)
        : null;
    });
    return [means, lowers, uppers, new Array<CellValue>(rowLen).fill(null)];
  }
  return subcolumns;
}

function mapPrism10XFormat(xDataSetFormat: string | undefined, xSubCount: number): XColumnFormat {
  if (xSubCount >= 3) return 'mean_ci';
  if (xSubCount === 2) {
    const f = (xDataSetFormat ?? '').toLowerCase();
    if (f.includes('se')) return 'mean_sem';
    return 'mean_sd';
  }
  return 'numbers';
}

function extractPrism10DataSheetUids(docJson: PrismDocumentJson | undefined): string[] | undefined {
  const sheets = docJson?.sheets;
  if (!sheets || Array.isArray(sheets) || typeof sheets !== 'object') return undefined;
  const record = sheets as Record<string, unknown>;
  if (Array.isArray(record.data)) {
    return record.data.filter((u): u is string => typeof u === 'string' && u.length > 0);
  }
  // Native Prism 10 archives with graphs/info/analyses arrays but no data array (0 data tables)
  const vals = Object.values(record);
  if (vals.length > 0 && vals.every((v) => Array.isArray(v))) {
    return [];
  }
  return undefined;
}

function collectUnimportedPrism10SheetWarnings(
  docJson: PrismDocumentJson | undefined,
  warnings: string[],
): void {
  const sheets = docJson?.sheets;
  if (!sheets || Array.isArray(sheets) || typeof sheets !== 'object') return;
  const record = sheets as Record<string, unknown>;
  const skippedCategories: string[] = [];
  for (const key of ['info', 'graphs', 'analyses', 'layouts']) {
    const val = record[key];
    if (Array.isArray(val) && val.length > 0) {
      skippedCategories.push(`${key} (${val.length})`);
    }
  }
  for (const [key, val] of Object.entries(record)) {
    if (key === 'data' || key === 'info' || key === 'graphs' || key === 'analyses' || key === 'layouts') {
      continue;
    }
    if (Array.isArray(val) && val.length > 0) {
      skippedCategories.push(`${key} (${val.length})`);
    }
  }
  if (skippedCategories.length > 0) {
    warnings.push(
      `Prism 10 archive contains unimported sheet(s): ${skippedCategories.join(', ')} (only data tables are imported).`,
    );
  }
}

/**
 * Parse a Prism 10 CSV numeric cell, detecting Prism's `*` excluded-value marker
 * (e.g. `42.5*`, `*42.5`, `<3.2*`, `*<3.2`) and preserving censored/non-numeric
 * text annotations (e.g. `<3.2`, `>100`, `BLQ`, `ND`) for lossless round-tripping.
 */
function parsePrismNumericCell(raw: string | undefined): {
  value: CellValue;
  excluded: boolean;
  annotation?: ParsedCellAnnotation;
} {
  if (raw === undefined || raw === null) return { value: null, excluded: false };
  const trimmed = raw.trim();
  if (!trimmed) return { value: null, excluded: false };

  const trailingStar = trimmed.endsWith('*') && trimmed.length > 1;
  const leadingStar = !trailingStar && trimmed.startsWith('*') && trimmed.length > 1;
  if (trailingStar || leadingStar) {
    const core = trailingStar ? trimmed.slice(0, -1).trim() : trimmed.slice(1).trim();
    const num = parseLocaleNumber(core, '.');
    if (num !== null) {
      return { value: num, excluded: true };
    }
    const cens = parseCensoredCellText(core, '.');
    if (cens) {
      return { value: null, excluded: true, annotation: cens };
    }
  }
  const num = parseLocaleNumber(trimmed, '.');
  if (num !== null) {
    return { value: num, excluded: false };
  }
  const annotation = parsePrismNonNumericAnnotation(trimmed, '.');
  return { value: null, excluded: false, ...(annotation ? { annotation } : {}) };
}

function extractNativeDataSetExclusionHints(
  dsId: string,
  dsJson: PrismNativeDataSetJson | undefined,
): Array<{ columnId: string; subcolumnIndex: number; rowIndex: number; ruleDetail?: string }> {
  const hints: Array<{ columnId: string; subcolumnIndex: number; rowIndex: number; ruleDetail?: string }> = [];
  if (!dsJson) return hints;

  const pushHint = (subcolumnIndex: number, rowIndex: number, ruleDetail?: string) => {
    if (!Number.isInteger(subcolumnIndex) || subcolumnIndex < 0) return;
    if (!Number.isInteger(rowIndex) || rowIndex < 0) return;
    hints.push({ columnId: dsId, subcolumnIndex, rowIndex, ...(ruleDetail ? { ruleDetail } : {}) });
  };

  if (Array.isArray(dsJson.excludedRows)) {
    for (const r of dsJson.excludedRows) {
      if (typeof r === 'number') pushHint(0, r, 'Prism 10 dataset excludedRows');
    }
  }
  if (Array.isArray(dsJson.excluded)) {
    for (const item of dsJson.excluded) {
      if (typeof item === 'number') {
        pushHint(0, item, 'Prism 10 dataset excluded');
      } else if (item && typeof item === 'object') {
        const row = typeof item.rowIndex === 'number' ? item.rowIndex : item.row;
        const sub = typeof item.subcolumn === 'number' ? item.subcolumn : (typeof item.replicate === 'number' ? item.replicate : 0);
        if (typeof row === 'number') pushHint(sub, row, 'Prism 10 dataset excluded cell');
      }
    }
  }
  if (Array.isArray(dsJson.replicates)) {
    dsJson.replicates.forEach((rep, repIdx) => {
      if (Array.isArray(rep?.excluded)) {
        for (const r of rep.excluded) {
          if (typeof r === 'number') pushHint(repIdx, r, 'Prism 10 replicate excluded');
        }
      }
      if (Array.isArray(rep?.excludedRows)) {
        for (const r of rep.excludedRows) {
          if (typeof r === 'number') pushHint(repIdx, r, 'Prism 10 replicate excludedRows');
        }
      }
    });
  }
  if (Array.isArray(dsJson.cellAttributes)) {
    for (const attr of dsJson.cellAttributes) {
      const isExcl =
        attr?.excluded === true ||
        (Array.isArray(attr?.attributes) &&
          attr.attributes.some((a) => typeof a === 'string' && a.toLowerCase() === 'excluded'));
      if (!isExcl) continue;
      const row = typeof attr.rowIndex === 'number' ? attr.rowIndex : attr.row;
      const sub = typeof attr.subcolumn === 'number' ? attr.subcolumn : (typeof attr.replicate === 'number' ? attr.replicate : 0);
      if (typeof row === 'number') pushHint(sub, row, 'Prism 10 dataset cellAttributes');
    }
  }
  return hints;
}

function collectRawTableExclusionCoords(
  rawList: unknown,
): Array<{ colIdx: number; rowIdx: number; subIdx?: number; dataSetId?: string }> {
  const out: Array<{ colIdx: number; rowIdx: number; subIdx?: number; dataSetId?: string }> = [];
  if (!Array.isArray(rawList)) return out;
  for (const item of rawList) {
    if (Array.isArray(item) && item.length >= 2 && typeof item[0] === 'number' && typeof item[1] === 'number') {
      out.push({ colIdx: item[0], rowIdx: item[1] });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    // Skip entries that are already canonical SigCurve CellExclusion objects
    if (rec.cellRef && typeof rec.cellRef === 'object') continue;
    if (rec.excluded === false) continue;
    if (
      Array.isArray(rec.attributes) &&
      !rec.attributes.some((a) => typeof a === 'string' && a.toLowerCase() === 'excluded') &&
      rec.excluded !== true
    ) {
      continue;
    }
    const row =
      typeof rec.rowIndex === 'number'
        ? rec.rowIndex
        : typeof rec.row === 'number'
          ? rec.row
          : undefined;
    if (row === undefined || !Number.isInteger(row) || row < 0) continue;
    const dsId =
      typeof rec.dataSet === 'string'
        ? rec.dataSet
        : typeof rec.columnId === 'string'
          ? rec.columnId
          : undefined;
    const col =
      typeof rec.column === 'number'
        ? rec.column
        : typeof rec.col === 'number'
          ? rec.col
          : typeof rec.columnIndex === 'number'
            ? rec.columnIndex
            : -1;
    const sub =
      typeof rec.subcolumn === 'number'
        ? rec.subcolumn
        : typeof rec.subcolumnIndex === 'number'
          ? rec.subcolumnIndex
          : typeof rec.replicate === 'number'
            ? rec.replicate
            : undefined;
    if (dsId || col >= 0) {
      out.push({ colIdx: col, rowIdx: row, ...(sub !== undefined ? { subIdx: sub } : {}), ...(dsId ? { dataSetId: dsId } : {}) });
    }
  }
  return out;
}

function reconstructTableFromPrismParts(
  uid: string,
  title: string,
  content: PrismTableContentJson | undefined,
  csvText: string | undefined,
  warnings: string[],
  now = new Date().toISOString(),
): DataTable {
  const kind = content?.kind ?? normalizePrismTableKind(content?.tableType);
  const hasHeader = content?.hasHeader ?? true;
  const grid = csvText ? parseCsvGrid(csvText, { delimiter: ',', hasHeader }) : { headers: [], rows: [] };
  const exclusions: CellExclusion[] = Array.isArray(content?.exclusions) ? [...content.exclusions] : [];
  const cellAnnotations: CellAnnotation[] = Array.isArray(content?.cellAnnotations)
    ? [...content.cellAnnotations]
    : [];
  const subcolumnFormat: SubcolumnFormat = content?.subcolumnFormat ?? 'replicates';
  const normalizedDataSets = content?.dataSets ?? content?.columns;

  const exclusionKeySet = new Set<string>(
    exclusions.map((e) => `${e.cellRef.columnId}\u0000${e.cellRef.subcolumnIndex}\u0000${e.cellRef.rowIndex}`),
  );
  const annotationKeySet = new Set<string>(
    cellAnnotations.map(
      (a) => `${a.cellRef.columnId}\u0000${a.cellRef.subcolumnIndex}\u0000${a.cellRef.rowIndex}`,
    ),
  );
  let prismExclSeq = 1;
  const addPrismExclusion = (
    columnId: string,
    subcolumnIndex: number,
    rowIndex: number,
    ruleDetail = 'Excluded cell in GraphPad Prism 10 archive',
  ): void => {
    const key = `${columnId}\u0000${subcolumnIndex}\u0000${rowIndex}`;
    if (exclusionKeySet.has(key)) return;
    exclusionKeySet.add(key);
    exclusions.push({
      id: `excl-prism-${prismExclSeq++}`,
      cellRef: { columnId, subcolumnIndex, rowIndex },
      active: true,
      source: 'manual',
      reason: 'prism_excluded',
      ruleDetail,
      timestamp: now,
    });
  };

  const addCellAnnotation = (
    columnId: string,
    subcolumnIndex: number,
    rowIndex: number,
    parsed: ParsedCellAnnotation,
  ): void => {
    const key = `${columnId}\u0000${subcolumnIndex}\u0000${rowIndex}`;
    if (annotationKeySet.has(key)) return;
    annotationKeySet.add(key);
    cellAnnotations.push({
      cellRef: { columnId, subcolumnIndex, rowIndex },
      ...parsed,
    });
  };

  const hasAnnotationAt = (columnId: string, subcolumnIndex: number, rowIndex: number): boolean =>
    annotationKeySet.has(`${columnId}\u0000${subcolumnIndex}\u0000${rowIndex}`);

  const swapSubcolumnMetadata = (columnId: string): void => {
    for (const ann of cellAnnotations) {
      if (ann.cellRef.columnId === columnId) {
        if (ann.cellRef.subcolumnIndex === 1) ann.cellRef.subcolumnIndex = 2;
        else if (ann.cellRef.subcolumnIndex === 2) ann.cellRef.subcolumnIndex = 1;
      }
    }
    annotationKeySet.clear();
    for (const ann of cellAnnotations) {
      annotationKeySet.add(
        `${ann.cellRef.columnId}\u0000${ann.cellRef.subcolumnIndex}\u0000${ann.cellRef.rowIndex}`,
      );
    }
    for (const ex of exclusions) {
      if (ex.cellRef.columnId === columnId) {
        if (ex.cellRef.subcolumnIndex === 1) ex.cellRef.subcolumnIndex = 2;
        else if (ex.cellRef.subcolumnIndex === 2) ex.cellRef.subcolumnIndex = 1;
      }
    }
    exclusionKeySet.clear();
    for (const ex of exclusions) {
      exclusionKeySet.add(
        `${ex.cellRef.columnId}\u0000${ex.cellRef.subcolumnIndex}\u0000${ex.cellRef.rowIndex}`,
      );
    }
  };

  const finalizeTable = <T extends DataTable>(tbl: T): T => {
    if (cellAnnotations.length > 0) {
      const summary = summarizeCellAnnotations({ cellAnnotations });
      const sampleStr =
        summary.samples.length > 0
          ? ` (e.g., ${summary.samples.map((s) => `"${s}"`).join(', ')})`
          : '';
      warnings.push(
        `Table "${title}": preserved ${summary.total} censored/non-numeric cell(s)${sampleStr}; they remain excluded from numeric analyses unless transformed.`,
      );
      return { ...tbl, cellAnnotations };
    }
    return tbl;
  };

  if (Array.isArray(content?.nativeExclusionHints)) {
    for (const hint of content.nativeExclusionHints) {
      addPrismExclusion(
        hint.columnId,
        hint.subcolumnIndex,
        hint.rowIndex,
        hint.ruleDetail ?? 'Excluded in GraphPad Prism 10 dataset metadata',
      );
    }
  }

  // Track mapping from raw CSV column index -> SigCurve (columnId, subcolumnIndex) for JSON table exclusions
  const csvColToCellTarget = new Map<number, { columnId: string; subcolumnIndex: number }>();

  const colAt = (
    colIdx: number,
    target?: { columnId: string; subcolumnIndex: number },
  ): CellValue[] => {
    if (target) {
      csvColToCellTarget.set(colIdx, target);
    }
    return grid.rows.map((r, rowIdx) => {
      const parsed = parsePrismNumericCell(r[colIdx]);
      if (parsed.excluded && target) {
        addPrismExclusion(
          target.columnId,
          target.subcolumnIndex,
          rowIdx,
          'Marked excluded (*) in GraphPad Prism 10 CSV',
        );
      }
      if (parsed.annotation && target) {
        addCellAnnotation(target.columnId, target.subcolumnIndex, rowIdx, parsed.annotation);
      }
      return parsed.value;
    });
  };

  const applyTableLevelJsonExclusions = () => {
    const rawCoords = [
      ...collectRawTableExclusionCoords(content?.excludedCells),
      ...collectRawTableExclusionCoords(content?.excluded),
      ...collectRawTableExclusionCoords(content?.cellAttributes),
    ];
    for (const c of rawCoords) {
      if (c.dataSetId) {
        addPrismExclusion(
          c.dataSetId,
          c.subIdx ?? 0,
          c.rowIdx,
          'Excluded in GraphPad Prism 10 table metadata',
        );
      } else if (c.colIdx >= 0) {
        const mapped = csvColToCellTarget.get(c.colIdx);
        if (mapped) {
          addPrismExclusion(
            mapped.columnId,
            c.subIdx ?? mapped.subcolumnIndex,
            c.rowIdx,
            'Excluded in GraphPad Prism 10 table metadata',
          );
        }
      }
    }
  };

  const rawColAt = (colIdx: number): (string | null)[] =>
    grid.rows.map((r) => {
      const s = (r[colIdx] ?? '').trim();
      return s === '' ? null : s;
    });

  switch (kind) {
    case 'xy': {
      const hasRowTitleCol = grid.headers[0] === '__rowTitle__' || Boolean(content?.hasRowTitles);
      const offset = hasRowTitleCol ? 1 : 0;
      const rawRowTitles = hasRowTitleCol ? grid.rows.map((r) => r[0] ?? '') : content?.rowTitles;
      const rowTitles =
        grid.headers[0] === '__rowTitle__'
          ? rawRowTitles
          : rawRowTitles && rawRowTitles.some((rt) => rt.trim() !== '')
            ? rawRowTitles
            : undefined;
      let cursor = offset;
      const xValues = colAt(cursor++, { columnId: '__x__', subcolumnIndex: 0 });
      let xError: CellValue[] | undefined;
      let xErrorUpper: CellValue[] | undefined;
      if (grid.headers[cursor] === '__xError__' || content?.hasXError) {
        xError = colAt(cursor++, { columnId: '__x__', subcolumnIndex: 1 });
      }
      if (grid.headers[cursor] === '__xErrorUpper__' || content?.hasXErrorUpper) {
        xErrorUpper = colAt(cursor++, { columnId: '__x__', subcolumnIndex: 2 });
      }
      if (content?.nativePrism10 && xError && xErrorUpper) {
        const xf = (content.nativeXDataFormat ?? '').toLowerCase().trim();
        if (xf === 'x_upper_lower' || xf === 'x_high_low' || xf === 'y_upper_lower' || xf === 'y_high_low') {
          const tmp = xError;
          xError = xErrorUpper;
          xErrorUpper = tmp;
          swapSubcolumnMetadata('__x__');
        } else if (xf === 'x_plus_minus' || xf === 'y_plus_minus') {
          const errPlus = xError;
          const errMinus = xErrorUpper;
          xError = xValues.map((x, r) => {
            const em = errMinus[r];
            return x !== null && em !== null && Number.isFinite(x) && Number.isFinite(em)
              ? x - Math.abs(em)
              : null;
          });
          xErrorUpper = xValues.map((x, r) => {
            const ep = errPlus[r];
            return x !== null && ep !== null && Number.isFinite(x) && Number.isFinite(ep)
              ? x + Math.abs(ep)
              : null;
          });
          swapSubcolumnMetadata('__x__');
        }
      }
      const xFormat: XColumnFormat =
        content?.xFormat ?? (xErrorUpper ? 'mean_ci' : xError ? 'mean_sd' : 'numbers');

      const dataSets = normalizedDataSets;
      const series: XYTable['series'] = [];

      if (dataSets && dataSets.length > 0) {
        for (let i = 0; i < dataSets.length; i++) {
          const ds = dataSets[i];
          const seriesId = ds.id ?? `ser-${i}`;
          const scCount = Math.max(1, ds.subcolumns ?? content?.subcolumnCount ?? 1);
          let subcolumns: CellValue[][] = [];
          for (let sc = 0; sc < scCount; sc++) {
            subcolumns.push(colAt(cursor++, { columnId: seriesId, subcolumnIndex: sc }));
          }
          if (content?.nativePrism10) {
            const rawFmt = (ds.nativeFormat ?? content.nativeDataFormat ?? '').toLowerCase().trim();
            subcolumns = normalizeNativeAsymSubcolumns(
              ds.nativeFormat ?? content.nativeDataFormat,
              subcolumns,
            );
            if (rawFmt === 'y_upper_lower' || rawFmt === 'y_high_low' || rawFmt === 'y_plus_minus') {
              swapSubcolumnMetadata(seriesId);
            }
          }
          series.push({
            id: seriesId,
            name: ds.name ?? ds.title ?? `Series ${i + 1}`,
            subcolumns,
            ...(ds.subcolumnLabels ? { subcolumnLabels: ds.subcolumnLabels } : {}),
          });
        }
      } else {
        // Fallback: each remaining CSV column is a 1-replicate XY series
        for (let c = cursor; c < grid.headers.length; c++) {
          const seriesId = `ser-${c - cursor}`;
          series.push({
            id: seriesId,
            name: hasHeader ? grid.headers[c] || `Series ${c - cursor + 1}` : `Series ${c - cursor + 1}`,
            subcolumns: [colAt(c, { columnId: seriesId, subcolumnIndex: 0 })],
          });
        }
      }

      applyTableLevelJsonExclusions();
      return finalizeTable({
        id: uid,
        name: title,
        kind: 'xy',
        xTitle: content?.xTitle ?? (hasHeader ? grid.headers[offset] : undefined) ?? 'X',
        xUnits: content?.xUnits,
        yTitle: content?.yTitle,
        yUnits: content?.yUnits,
        xFormat,
        xValues,
        ...(xError ? { xError } : {}),
        ...(xErrorUpper ? { xErrorUpper } : {}),
        subcolumnFormat,
        subcolumnCount: Math.max(1, content?.subcolumnCount ?? 1, ...series.map((s) => s.subcolumns.length)),
        series,
        ...(rowTitles && rowTitles.length > 0 ? { rowTitles } : {}),
        exclusions,
      });
    }

    case 'grouped': {
      const hasRowCol =
        grid.headers[0] === '__rowLabel__' || Boolean(content?.hasRowTitles);
      const rowLabels =
        !content?.nativePrism10 && Array.isArray(content?.rowLabels)
          ? [...content.rowLabels]
          : hasRowCol
            ? grid.rows.map((r, i) => (content?.nativePrism10 ? r[0] || `Row ${i + 1}` : (r[0] ?? '')))
            : (content?.rowLabels ?? grid.rows.map((_, i) => `Row ${i + 1}`));
      let cursor = hasRowCol ? 1 : 0;
      const groups: GroupedTable['groups'] = [];
      const dataSets = normalizedDataSets;

      if (dataSets && dataSets.length > 0) {
        for (let i = 0; i < dataSets.length; i++) {
          const ds = dataSets[i];
          const grpId = ds.id ?? `grp-${i}`;
          const scCount = Math.max(1, ds.subcolumns ?? content?.subcolumnCount ?? 1);
          let subcolumns: CellValue[][] = [];
          for (let sc = 0; sc < scCount; sc++) {
            subcolumns.push(colAt(cursor++, { columnId: grpId, subcolumnIndex: sc }));
          }
          if (content?.nativePrism10) {
            const rawFmt = (ds.nativeFormat ?? content.nativeDataFormat ?? '').toLowerCase().trim();
            subcolumns = normalizeNativeAsymSubcolumns(
              ds.nativeFormat ?? content.nativeDataFormat,
              subcolumns,
            );
            if (rawFmt === 'y_upper_lower' || rawFmt === 'y_high_low' || rawFmt === 'y_plus_minus') {
              swapSubcolumnMetadata(grpId);
            }
          }
          groups.push({
            id: grpId,
            name: ds.name ?? ds.title ?? `Group ${i + 1}`,
            subcolumns,
            ...(ds.subcolumnLabels ? { subcolumnLabels: ds.subcolumnLabels } : {}),
          });
        }
      } else {
        for (let c = cursor; c < grid.headers.length; c++) {
          const grpId = `grp-${c - cursor}`;
          groups.push({
            id: grpId,
            name: hasHeader ? grid.headers[c] || `Group ${c - cursor + 1}` : `Group ${c - cursor + 1}`,
            subcolumns: [colAt(c, { columnId: grpId, subcolumnIndex: 0 })],
          });
        }
      }

      if (!hasRowCol && !content?.rowLabels && groups.length === 0) {
        warnings.push(`Grouped table "${title}" had no columns in data.csv.`);
      }

      applyTableLevelJsonExclusions();
      return finalizeTable({
        id: uid,
        name: title,
        kind: 'grouped',
        rowFactorName: content?.rowFactorName,
        columnFactorName: content?.columnFactorName,
        yTitle: content?.yTitle,
        yUnits: content?.yUnits,
        rowLabels,
        subcolumnFormat,
        subcolumnCount: Math.max(1, content?.subcolumnCount ?? 1, ...groups.map((g) => g.subcolumns.length)),
        ...(content?.repeatedMeasures ? { repeatedMeasures: content.repeatedMeasures } : {}),
        groups,
        exclusions,
      });
    }

    case 'nested': {
      let cursor = content?.hasRowTitles ? 1 : 0;
      const groups: NestedTable['groups'] = [];
      const dataSets = normalizedDataSets;
      if (dataSets && dataSets.length > 0) {
        for (let i = 0; i < dataSets.length; i++) {
          const ds = dataSets[i];
          const grpId = ds.id ?? `grp-${i}`;
          const repCount = Math.max(1, ds.subcolumns ?? 1);
          const replicates = [];
          for (let ri = 0; ri < repCount; ri++) {
            const rawVals = colAt(cursor, { columnId: grpId, subcolumnIndex: ri });
            const savedLen = ds.replicateLengths?.[ri];
            let values: CellValue[];
            if (typeof savedLen === 'number' && savedLen >= 0) {
              values = Array.from({ length: savedLen }, (_, r) => rawVals[r] ?? null);
            } else {
              // Trim trailing nulls from ragged nested replicate lengths without dropping trailing annotated cells
              let end = rawVals.length;
              while (end > 0 && rawVals[end - 1] === null && !hasAnnotationAt(grpId, ri, end - 1)) {
                end--;
              }
              values = rawVals.slice(0, end);
            }
            const repLabel =
              ds.subcolumnLabels?.[ri] ??
              (hasHeader ? grid.headers[cursor] : undefined) ??
              `Replicate ${ri + 1}`;
            const hasBatchArray = Array.isArray(ds.batchIds);
            const resolvedBatchId = hasBatchArray
              ? (ds.batchIds![ri] ?? undefined)
              : repLabel;
            replicates.push({
              id: ds.replicateIds?.[ri] ?? `${grpId}-rep-${ri}`,
              name: repLabel,
              ...(resolvedBatchId !== undefined ? { batchId: resolvedBatchId } : {}),
              values,
            });
            cursor++;
          }
          groups.push({
            id: grpId,
            name: ds.name ?? ds.title ?? `Group ${i + 1}`,
            replicates,
          });
        }
      }
      applyTableLevelJsonExclusions();
      return finalizeTable({
        id: uid,
        name: title,
        kind: 'nested',
        yTitle: content?.yTitle,
        yUnits: content?.yUnits,
        ...(content?.groupFactorName ? { groupFactorName: content.groupFactorName } : {}),
        ...(content?.bioReplicateLabel ? { bioReplicateLabel: content.bioReplicateLabel } : {}),
        groups,
        exclusions,
      });
    }

    case 'contingency': {
      const hasRowCol = grid.headers[0] === '__rowLabel__' || Boolean(content?.hasRowTitles);
      const rowLabels =
        !content?.nativePrism10 && Array.isArray(content?.rowLabels)
          ? [...content.rowLabels]
          : hasRowCol
            ? grid.rows.map((r, i) => (content?.nativePrism10 ? r[0] || `Row ${i + 1}` : (r[0] ?? '')))
            : (content?.rowLabels ?? grid.rows.map((_, i) => `Row ${i + 1}`));
      let cursor = hasRowCol ? 1 : 0;
      const columns: ContingencyTable['columns'] = [];
      const dataSets = normalizedDataSets;
      if (dataSets && dataSets.length > 0) {
        for (let i = 0; i < dataSets.length; i++) {
          const ds = dataSets[i];
          const colId = ds.id ?? `ccol-${i}`;
          columns.push({
            id: colId,
            name: ds.name ?? ds.title ?? `Col ${i + 1}`,
            counts: colAt(cursor, { columnId: colId, subcolumnIndex: 0 }),
          });
          cursor += Math.max(1, ds.subcolumns ?? 1);
        }
      } else {
        for (let c = cursor; c < grid.headers.length; c++) {
          const colId = `ccol-${c - cursor}`;
          columns.push({
            id: colId,
            name: hasHeader ? grid.headers[c] ?? `Col ${c - cursor + 1}` : `Col ${c - cursor + 1}`,
            counts: colAt(c, { columnId: colId, subcolumnIndex: 0 }),
          });
        }
      }
      applyTableLevelJsonExclusions();
      return finalizeTable({
        id: uid,
        name: title,
        kind: 'contingency',
        rowFactorName: content?.rowFactorName,
        columnFactorName: content?.columnFactorName,
        rowLabels,
        columns,
        exclusions,
      });
    }

    case 'survival': {
      const arms: SurvivalTable['arms'] = [];
      const dataSets = normalizedDataSets;
      if (content?.nativePrism10) {
        // Real Prism 10 survival CSV: [optional RowTitle], X Time col, Arm 0..K status cols (0/1/blank)
        let cursor = content.hasRowTitles ? 1 : 0;
        const timeColIdx = cursor++;
        const timeCells = grid.rows.map((r) => parsePrismNumericCell(r[timeColIdx]));
        if (dataSets && dataSets.length > 0) {
          for (let i = 0; i < dataSets.length; i++) {
            const ds = dataSets[i];
            const armId = ds.id ?? `arm-${i}`;
            const stColIdx = cursor;
            csvColToCellTarget.set(stColIdx, { columnId: armId, subcolumnIndex: 0 });
            const stCells = grid.rows.map((r) => parsePrismNumericCell(r[stColIdx]));
            cursor += Math.max(1, ds.subcolumns ?? 1);
            const times: CellValue[] = [];
            const status: SurvivalEventStatus[] = [];
            let obsIdx = 0;
            for (let r = 0; r < Math.max(timeCells.length, stCells.length); r++) {
              const stParsed = stCells[r] ?? { value: null, excluded: false };
              const tParsed = timeCells[r] ?? { value: null, excluded: false };
              if (stParsed.value === null && !stParsed.annotation) continue;
              times.push(tParsed.value);
              status.push(stParsed.value === 1 ? 1 : stParsed.value === 0 ? 0 : null);
              if (tParsed.annotation) addCellAnnotation(armId, 0, obsIdx, tParsed.annotation);
              if (stParsed.annotation) addCellAnnotation(armId, 1, obsIdx, stParsed.annotation);
              if (stParsed.excluded || tParsed.excluded) {
                addPrismExclusion(armId, 0, obsIdx, 'Marked excluded (*) in GraphPad Prism 10 CSV');
              }
              obsIdx++;
            }
            arms.push({
              id: armId,
              name: ds.name ?? ds.title ?? `Arm ${i + 1}`,
              times,
              status,
            });
          }
        } else {
          for (let c = cursor; c < grid.headers.length; c++) {
            const armId = `arm-${c - cursor}`;
            const stCells = grid.rows.map((r) => parsePrismNumericCell(r[c]));
            const times: CellValue[] = [];
            const status: SurvivalEventStatus[] = [];
            let obsIdx = 0;
            for (let r = 0; r < timeCells.length; r++) {
              const stParsed = stCells[r] ?? { value: null, excluded: false };
              const tParsed = timeCells[r] ?? { value: null, excluded: false };
              if (stParsed.value === null && !stParsed.annotation) continue;
              times.push(tParsed.value);
              status.push(stParsed.value === 1 ? 1 : stParsed.value === 0 ? 0 : null);
              if (tParsed.annotation) addCellAnnotation(armId, 0, obsIdx, tParsed.annotation);
              if (stParsed.annotation) addCellAnnotation(armId, 1, obsIdx, stParsed.annotation);
              obsIdx++;
            }
            arms.push({
              id: armId,
              name: `Arm ${c - cursor + 1}`,
              times,
              status,
            });
          }
        }
      } else if (dataSets && dataSets.length > 0) {
        let cursor = 0;
        for (let i = 0; i < dataSets.length; i++) {
          const ds = dataSets[i];
          const armId = ds.id ?? `arm-${i}`;
          const tCol = colAt(cursor++, { columnId: armId, subcolumnIndex: 0 });
          const sCol = colAt(cursor++, { columnId: armId, subcolumnIndex: 1 });
          const times: CellValue[] = [];
          const status: SurvivalEventStatus[] = [];
          let targetLen: number;
          if (typeof ds.rowCount === 'number' && ds.rowCount >= 0) {
            targetLen = ds.rowCount;
          } else {
            // Trim ONLY trailing (null, null) CSV padding without dropping trailing annotated rows
            targetLen = Math.max(tCol.length, sCol.length);
            while (
              targetLen > 0 &&
              (tCol[targetLen - 1] ?? null) === null &&
              (sCol[targetLen - 1] ?? null) === null &&
              !hasAnnotationAt(armId, 0, targetLen - 1) &&
              !hasAnnotationAt(armId, 1, targetLen - 1)
            ) {
              targetLen--;
            }
          }
          for (let r = 0; r < targetLen; r++) {
            const tVal = tCol[r] ?? null;
            const sVal = sCol[r] ?? null;
            times.push(tVal);
            status.push(sVal === 1 ? 1 : sVal === 0 ? 0 : null);
          }
          arms.push({
            id: armId,
            name: ds.name ?? ds.title ?? `Arm ${i + 1}`,
            times,
            status,
          });
        }
      } else if (grid.headers.length >= 2) {
        // Prism native survival CSV: Col 0 = Time, Col 1..K = Arm event status (0/1/blank)
        const timeCells = grid.rows.map((r) => parsePrismNumericCell(r[0]));
        for (let c = 1; c < grid.headers.length; c++) {
          const armId = `arm-${c - 1}`;
          const stCells = grid.rows.map((r) => parsePrismNumericCell(r[c]));
          const times: CellValue[] = [];
          const status: SurvivalEventStatus[] = [];
          let obsIdx = 0;
          for (let r = 0; r < timeCells.length; r++) {
            const stParsed = stCells[r] ?? { value: null, excluded: false };
            const tParsed = timeCells[r] ?? { value: null, excluded: false };
            if (stParsed.value === null && !stParsed.annotation) continue;
            times.push(tParsed.value);
            status.push(stParsed.value === 1 ? 1 : stParsed.value === 0 ? 0 : null);
            if (tParsed.annotation) addCellAnnotation(armId, 0, obsIdx, tParsed.annotation);
            if (stParsed.annotation) addCellAnnotation(armId, 1, obsIdx, stParsed.annotation);
            obsIdx++;
          }
          arms.push({
            id: armId,
            name: grid.headers[c] || `Arm ${c}`,
            times,
            status,
          });
        }
      }
      applyTableLevelJsonExclusions();
      return finalizeTable({
        id: uid,
        name: title,
        kind: 'survival',
        timeTitle: content?.xTitle ?? 'Time',
        timeUnits: content?.xUnits,
        arms,
        exclusions,
      });
    }

    case 'parts_of_whole': {
      const labelCol = content?.nativePrism10 && !content.hasRowTitles ? -1 : 0;
      const valCol = labelCol === 0 ? 1 : 0;
      const slices: PartsOfWholeTable['slices'] = grid.rows.map((r, i) => {
        const ds = content?.dataSets?.[i];
        const label =
          (labelCol >= 0 ? r[labelCol] : undefined) ||
          (!content?.nativePrism10 ? ds?.name || ds?.title : undefined) ||
          `Slice ${i + 1}`;
        const parsed = parsePrismNumericCell(r[valCol]);
        if (parsed.excluded) {
          addPrismExclusion('values', 0, i, 'Marked excluded (*) in GraphPad Prism 10 CSV');
        }
        if (parsed.annotation) {
          addCellAnnotation('values', 0, i, parsed.annotation);
        }
        return {
          id: (!content?.nativePrism10 ? ds?.id : undefined) ?? `slice-${i}`,
          label,
          value: parsed.value,
        };
      });
      return finalizeTable({
        id: uid,
        name: title,
        kind: 'parts_of_whole',
        valueTitle:
          content?.yTitle ??
          (content?.nativePrism10
            ? content.dataSets?.[0]?.name ?? content.dataSets?.[0]?.title
            : grid.headers[1] && grid.headers[1] !== 'Value'
              ? grid.headers[1]
              : undefined),
        valueUnits: content?.yUnits,
        slices,
        exclusions,
      });
    }

    case 'multiple_variables': {
      const start = content?.hasRowTitles ? 1 : 0;
      const dataSets = normalizedDataSets;
      const inferMultiVarKind = (colIdx: number): MultipleVariablesTable['columns'][number]['kind'] => {
        const raw = rawColAt(colIdx).filter((v): v is string => v !== null);
        if (raw.length === 0) return 'numeric';
        let nums = 0;
        let cens = 0;
        for (const v of raw) {
          if (parsePrismNumericCell(v).value !== null) nums++;
          else if (parseCensoredCellText(v, '.') !== null) cens++;
        }
        return nums > 0 && nums + cens >= raw.length * 0.6 ? 'numeric' : 'categorical';
      };
      const columns: MultipleVariablesTable['columns'] =
        dataSets && dataSets.length > 0
          ? dataSets.map((ds, i) => {
              const colIdx = start + i;
              const colId = ds.id ?? `var-${i}`;
              const colKind = ds.kind ?? inferMultiVarKind(colIdx);
              const rawVals = rawColAt(colIdx);
              const numVals =
                colKind === 'numeric'
                  ? colAt(colIdx, { columnId: colId, subcolumnIndex: 0 })
                  : colAt(colIdx);
              const targetLen =
                typeof ds.rowCount === 'number' && ds.rowCount >= 0
                  ? ds.rowCount
                  : rawVals.length;
              let values: (number | string | null)[];
              if (colKind === 'numeric') {
                values = Array.from({ length: targetLen }, (_, r) => numVals[r] ?? null);
              } else if (colKind === 'ordinal') {
                if (Array.isArray(ds.ordinalNumeric)) {
                  values = Array.from({ length: targetLen }, (_, r) => {
                    if (ds.ordinalNumeric![r]) return numVals[r] ?? null;
                    return rawVals[r] ?? null;
                  });
                } else {
                  const nonNullRaw = rawVals.filter((v): v is string => v !== null);
                  const allNum =
                    nonNullRaw.length > 0 &&
                    nonNullRaw.every((v) => !/^0\d+$/.test(v) && parseLocaleNumber(v, '.') !== null);
                  values = Array.from({ length: targetLen }, (_, r) =>
                    allNum ? (numVals[r] ?? null) : (rawVals[r] ?? null),
                  );
                }
              } else {
                values = Array.from({ length: targetLen }, (_, r) => rawVals[r] ?? null);
              }
              return {
                id: colId,
                name: ds.name ?? ds.title ?? `Var ${i + 1}`,
                kind: colKind,
                ...(ds.units !== undefined ? { units: ds.units } : {}),
                ...(ds.levels !== undefined ? { levels: ds.levels } : {}),
                values,
              };
            })
          : grid.headers.slice(start).map((h, i) => {
              const colIdx = start + i;
              const colId = `var-${i}`;
              const colKind = inferMultiVarKind(colIdx);
              return {
                id: colId,
                name: hasHeader ? h : `Var ${i + 1}`,
                kind: colKind,
                values:
                  colKind === 'numeric'
                    ? colAt(colIdx, { columnId: colId, subcolumnIndex: 0 })
                    : rawColAt(colIdx),
              };
            });
      const mvRowTitles =
        content?.rowTitles && content.rowTitles.length > 0 ? content.rowTitles : undefined;
      applyTableLevelJsonExclusions();
      return finalizeTable({
        id: uid,
        name: title,
        kind: 'multiple_variables',
        ...(mvRowTitles ? { rowTitles: mvRowTitles } : {}),
        columns,
        exclusions,
      });
    }

    case 'column':
    default: {
      const hasRowTitleCol = grid.headers[0] === '__rowTitle__' || Boolean(content?.hasRowTitles);
      const rawRowTitles = hasRowTitleCol ? grid.rows.map((r) => r[0] ?? '') : content?.rowTitles;
      const rowTitles =
        rawRowTitles && rawRowTitles.some((rt) => rt.trim() !== '') ? rawRowTitles : undefined;
      let cursor = hasRowTitleCol ? 1 : 0;
      const dataSets = normalizedDataSets;
      const columns: ColumnTable['columns'] = [];

      if (dataSets && dataSets.length > 0) {
        for (let i = 0; i < dataSets.length; i++) {
          const ds = dataSets[i];
          const colId = ds.id ?? `col-${i}`;
          const vals = colAt(cursor, { columnId: colId, subcolumnIndex: 0 });
          cursor += Math.max(1, ds.subcolumns ?? 1);
          let colValues: CellValue[];
          if (typeof ds.rowCount === 'number' && ds.rowCount >= 0) {
            colValues = Array.from({ length: ds.rowCount }, (_, r) => vals[r] ?? null);
          } else {
            let end = vals.length;
            while (end > 0 && vals[end - 1] === null && !hasAnnotationAt(colId, 0, end - 1)) {
              end--;
            }
            colValues = vals.slice(0, end);
          }
          columns.push({
            id: colId,
            name: ds.name ?? ds.title ?? (hasHeader ? grid.headers[i] : undefined) ?? `Column ${i + 1}`,
            values: colValues,
          });
        }
      } else {
        for (let c = cursor; c < grid.headers.length; c++) {
          const colId = `col-${c - cursor}`;
          const vals = colAt(c, { columnId: colId, subcolumnIndex: 0 });
          let end = vals.length;
          while (end > 0 && vals[end - 1] === null && !hasAnnotationAt(colId, 0, end - 1)) {
            end--;
          }
          columns.push({
            id: colId,
            name: hasHeader ? grid.headers[c] || `Column ${c - cursor + 1}` : `Column ${c - cursor + 1}`,
            values: vals.slice(0, end),
          });
        }
      }
      applyTableLevelJsonExclusions();
      return finalizeTable({
        id: uid,
        name: title,
        kind: 'column',
        yTitle: content?.yTitle,
        yUnits: content?.yUnits,
        ...(content?.matchedRows ? { matchedRows: true } : {}),
        ...(rowTitles && rowTitles.length > 0 ? { rowTitles } : {}),
        columns,
        exclusions,
      });
    }
  }
}

/**
 * Read a GraphPad Prism v10+ `.prism` ZIP archive into a `SigCurveWorkspace`.
 */
export function readPrismArchive(
  bytes: Uint8Array,
  options: { now?: string; workspaceName?: string; maxUncompressedBytes?: number } = {},
): PrismArchiveReadResult {
  const entries = safeUnzipEntries(bytes, options.maxUncompressedBytes);
  const now = options.now ?? new Date().toISOString();
  const warnings: string[] = [];

  const docJson = parseJsonEntry<PrismDocumentJson>(entries, 'document.json');
  const tables: DataTable[] = [];
  const seenTableUids = new Set<string>();

  const SAFE_TABLE_UID_RE = /^[A-Za-z0-9._-]+$/;
  const isSafeUid = (uid: string): boolean =>
    SAFE_TABLE_UID_RE.test(uid) && uid !== '.' && uid !== '..' && !uid.includes('..');

  // Detect real GraphPad Prism 10 categorized sheets map: { data: [...], graphs: [...], info: [...], analyses: [...] }
  const prism10DataSheetUids = extractPrism10DataSheetUids(docJson);
  const isNativePrism10Doc = prism10DataSheetUids !== undefined;
  if (isNativePrism10Doc) {
    collectUnimportedPrism10SheetWarnings(docJson, warnings);
  }

  // 1. Traverse data/sheets/*/sheet.json, honoring document.json sheet order when present
  const discoveredSheetPaths = Object.keys(entries)
    .filter((p) => /^data\/sheets\/[^/]+\/sheet\.json$/i.test(p))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const orderedSheetPaths: string[] = [];
  const addedSheetPaths = new Set<string>();
  if (isNativePrism10Doc) {
    for (const uid of prism10DataSheetUids) {
      if (!isSafeUid(uid)) {
        warnings.push(`Skipped document.json data sheet with unsafe uid "${uid}".`);
        continue;
      }
      const candidate = `data/sheets/${uid}/sheet.json`;
      if (entries[candidate] && !addedSheetPaths.has(candidate)) {
        orderedSheetPaths.push(candidate);
        addedSheetPaths.add(candidate);
      }
    }
  } else {
    if (Array.isArray(docJson?.sheets)) {
      for (const ref of docJson.sheets) {
        const candidate =
          ref.path ?? (ref.uid ? `data/sheets/${ref.uid}/sheet.json` : undefined);
        if (candidate && entries[candidate] && !addedSheetPaths.has(candidate)) {
          orderedSheetPaths.push(candidate);
          addedSheetPaths.add(candidate);
        }
      }
    }
    for (const p of discoveredSheetPaths) {
      if (!addedSheetPaths.has(p)) {
        orderedSheetPaths.push(p);
        addedSheetPaths.add(p);
      }
    }
  }

  for (const sheetPath of orderedSheetPaths) {
    const sheet = parseJsonEntry<PrismSheetJson>(entries, sheetPath);
    if (!sheet) continue;

    // Native GraphPad Prism 10 schema: nested sheet.table.{uid, format, dataFormat, dataSets, xDataSet, rowTitlesDataSet}
    const nativeTable =
      sheet.table && typeof sheet.table === 'object' ? sheet.table : undefined;

    if (nativeTable) {
      const tableUid = nativeTable.uid;
      if (!tableUid) continue;
      if (!isSafeUid(tableUid)) {
        warnings.push(`Skipped sheet "${sheetPath}" with unsafe table.uid "${tableUid}".`);
        continue;
      }
      // Record tableUid before skipping view tables so fallback scanning never imports view tables
      seenTableUids.add(tableUid);

      const rawFormat = (nativeTable.format ?? '').toLowerCase().trim();
      if (rawFormat === 'view') {
        continue;
      }

      const csvEntry = entries[`data/tables/${tableUid}/data.csv`];
      const storageContent = parseJsonEntry<PrismTableContentJson>(
        entries,
        `data/tables/${tableUid}/content.json`,
      );
      if (!storageContent && !csvEntry) {
        warnings.push(
          `Skipped sheet "${sheetPath}" because table "${tableUid}" data files were missing.`,
        );
        continue;
      }

      // Resolve xDataSet metadata (title & subcolumn count for X error bars)
      let xTitle: string | undefined;
      let xSubCount = 0;
      let resolvedXFormatRaw: string | undefined = nativeTable.xDataSetFormat;
      const nativeExclusionHints: NonNullable<PrismTableContentJson['nativeExclusionHints']> = [];
      if (nativeTable.xDataSet && isSafeUid(nativeTable.xDataSet)) {
        const xDsJson = parseJsonEntry<PrismNativeDataSetJson>(
          entries,
          `data/sets/${nativeTable.xDataSet}.json`,
        );
        xTitle = unwrapPrismTitle(xDsJson?.title);
        resolvedXFormatRaw = xDsJson?.format ?? nativeTable.xDataSetFormat;
        xSubCount = countNativeDataSetSubcolumns(xDsJson, undefined, nativeTable.xDataSetFormat);
        nativeExclusionHints.push(...extractNativeDataSetExclusionHints('__x__', xDsJson));
      }

      // Resolve Y dataSets metadata from data/sets/<dsUid>.json
      const resolvedDataSets: NonNullable<PrismTableContentJson['dataSets']> = [];
      let fallbackDsFormat: string | undefined;
      for (const dsUid of nativeTable.dataSets ?? []) {
        if (typeof dsUid !== 'string' || !isSafeUid(dsUid)) continue;
        const dsJson = parseJsonEntry<PrismNativeDataSetJson>(entries, `data/sets/${dsUid}.json`);
        if (dsJson?.format && !fallbackDsFormat) {
          fallbackDsFormat = dsJson.format;
        }
        nativeExclusionHints.push(...extractNativeDataSetExclusionHints(dsUid, dsJson));
        const scCount = countNativeDataSetSubcolumns(
          dsJson,
          nativeTable.replicatesCount,
          nativeTable.dataFormat,
        );
        const dsTitle = unwrapPrismTitle(dsJson?.title);
        const rawRepTitles = Array.isArray(dsJson?.replicates)
          ? dsJson.replicates.map((rep) => unwrapPrismTitle(rep?.title))
          : undefined;
        const hasAnyRepTitle = Boolean(rawRepTitles && rawRepTitles.some((t) => Boolean(t)));
        const subcolumnLabels = hasAnyRepTitle
          ? rawRepTitles!.map((t, idx) => t ?? `Subcol ${idx + 1}`)
          : undefined;
        const firstValType = dsJson?.replicates?.[0]?.valueType;
        resolvedDataSets.push({
          id: dsUid,
          ...(dsTitle ? { name: dsTitle, title: dsTitle } : {}),
          subcolumns: scCount,
          ...(dsJson?.format ? { nativeFormat: dsJson.format } : {}),
          ...(subcolumnLabels ? { subcolumnLabels } : {}),
          ...(firstValType === 'string' ? { kind: 'categorical' } : {}),
        });
      }

      const sheetTitle =
        unwrapPrismTitle(sheet.title) ??
        unwrapPrismTitle(sheet.name) ??
        storageContent?.title ??
        tableUid;

      // Fall back to dsJson.format when nativeTable.dataFormat is absent or differs (e.g. summary format in dsJson)
      const firstSummaryDsFormat = resolvedDataSets.find(
        (d) => d.nativeFormat && mapPrism10DataFormat(d.nativeFormat) !== 'replicates',
      )?.nativeFormat;
      const effectiveDataFormat =
        nativeTable.dataFormat && mapPrism10DataFormat(nativeTable.dataFormat) !== 'replicates'
          ? nativeTable.dataFormat
          : (firstSummaryDsFormat ?? fallbackDsFormat ?? nativeTable.dataFormat);

      const sidecarExclusions =
        parseJsonEntry<unknown>(entries, `data/tables/${tableUid}/exclusions.json`) ??
        parseJsonEntry<unknown>(entries, `data/tables/${tableUid}/excluded.json`);
      const sidecarExclArray = Array.isArray(sidecarExclusions)
        ? sidecarExclusions
        : sidecarExclusions &&
            typeof sidecarExclusions === 'object' &&
            Array.isArray((sidecarExclusions as { excluded?: unknown[] }).excluded)
          ? (sidecarExclusions as { excluded: unknown[] }).excluded
          : undefined;

      const nativeContent: PrismTableContentJson = {
        uid: tableUid,
        title: sheetTitle,
        tableType: nativeTable.format,
        kind: normalizePrismTableKind(nativeTable.format),
        subcolumnFormat: mapPrism10DataFormat(effectiveDataFormat),
        nativeDataFormat: effectiveDataFormat,
        nativeXDataFormat: resolvedXFormatRaw,
        subcolumnCount: Math.max(
          1,
          nativeTable.replicatesCount ?? 1,
          ...resolvedDataSets.map((d) => d.subcolumns ?? 1),
        ),
        hasHeader: false,
        nativePrism10: true,
        hasRowTitles: Boolean(nativeTable.rowTitlesDataSet),
        ...(xTitle ? { xTitle } : {}),
        ...(nativeTable.xDataSet
          ? { xFormat: mapPrism10XFormat(resolvedXFormatRaw, xSubCount) }
          : {}),
        ...(xSubCount >= 2 ? { hasXError: true } : {}),
        ...(xSubCount >= 3 ? { hasXErrorUpper: true } : {}),
        dataSets: resolvedDataSets,
        ...(Array.isArray(storageContent?.exclusions) ? { exclusions: storageContent.exclusions } : {}),
        ...(Array.isArray(storageContent?.excludedCells) ? { excludedCells: storageContent.excludedCells } : {}),
        ...(Array.isArray(storageContent?.excluded) || sidecarExclArray
          ? { excluded: [...(storageContent?.excluded ?? []), ...(sidecarExclArray ?? [])] }
          : {}),
        ...(Array.isArray(storageContent?.cellAttributes) ? { cellAttributes: storageContent.cellAttributes } : {}),
        ...(nativeExclusionHints.length > 0 ? { nativeExclusionHints } : {}),
      };

      const csvText = csvEntry ? strFromU8(csvEntry) : undefined;
      tables.push(
        reconstructTableFromPrismParts(tableUid, sheetTitle, nativeContent, csvText, warnings, now),
      );
      continue;
    }

    // Legacy / SigCurve writer schema: flat sheet.tableUid + structured content.json + headered CSV
    const tableUid = sheet.tableUid ?? sheet.table_uid ?? sheet.dataTableUid ?? sheet.tableId;
    if (!tableUid) continue;
    if (!isSafeUid(tableUid)) {
      warnings.push(`Skipped sheet "${sheetPath}" with unsafe tableUid "${tableUid}".`);
      continue;
    }
    seenTableUids.add(tableUid);

    const content = parseJsonEntry<PrismTableContentJson>(entries, `data/tables/${tableUid}/content.json`);
    const csvEntry = entries[`data/tables/${tableUid}/data.csv`];
    if (!content && !csvEntry) {
      warnings.push(`Skipped sheet "${sheetPath}" because table "${tableUid}" data files were missing.`);
      continue;
    }
    const csvText = csvEntry ? strFromU8(csvEntry) : undefined;
    const title =
      unwrapPrismTitle(sheet.title) ??
      unwrapPrismTitle(sheet.name) ??
      content?.title ??
      tableUid;

    tables.push(
      reconstructTableFromPrismParts(
        content?.uid ?? tableUid,
        title,
        { ...content, tableType: content?.tableType ?? sheet.tableType },
        csvText,
        warnings,
      ),
    );
  }

  // 2. Fallback scan: pick up any data/tables/*/data.csv not referenced by a sheet.json
  // Skip fallback for native Prism 10 archives whose document.json explicitly lists data sheets
  // (their remaining data/tables/* CSVs are analysis views / internal results, not data tables).
  if (!isNativePrism10Doc) {
    const tableCsvPaths = Object.keys(entries)
      .filter((p) => /^data\/tables\/([^/]+)\/data\.csv$/i.test(p))
      .sort();

    for (const csvPath of tableCsvPaths) {
      const match = /^data\/tables\/([^/]+)\/data\.csv$/i.exec(csvPath);
      if (!match) continue;
      const tableUid = match[1];
      if (seenTableUids.has(tableUid)) continue;
      seenTableUids.add(tableUid);

      const content = parseJsonEntry<PrismTableContentJson>(entries, `data/tables/${tableUid}/content.json`);
      const csvText = strFromU8(entries[csvPath]);
      tables.push(
        reconstructTableFromPrismParts(
          tableUid,
          content?.title ?? tableUid,
          content,
          csvText,
          warnings,
        ),
      );
    }
  }

  if (tables.length === 0) {
    warnings.push('No data tables were found inside the .prism archive.');
  }

  const wsName =
    options.workspaceName ??
    unwrapPrismTitle(docJson?.title) ??
    (tables.length === 1 ? tables[0].name : 'Prism 10 Import');
  const ws = createEmptyWorkspace({
    id: `ws-prism-${wsName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24) || 'import'}`,
    name: wsName,
    now,
  });
  ws.tables = tables;
  ws.metadata = {
    importedFormat: 'prism',
    ...(docJson?.formatVersion ? { prismFormatVersion: docJson.formatVersion } : {}),
  };
  ws.provenance.push({
    id: 'prov-import-prism',
    timestamp: now,
    actor: 'importer',
    action: 'import_prism',
    summary: `Imported ${tables.length} table(s) from GraphPad Prism 10 .prism archive`,
  });

  return {
    workspace: ws,
    formatVersion: docJson?.formatVersion,
    warnings,
  };
}

function resolvePrismCellOutput(
  table: DataTable,
  ref: CellRef,
  val: number | string | null | undefined,
): string | number | null {
  if (val !== null && val !== undefined) {
    if (typeof val === 'number') {
      if (Number.isFinite(val)) return val;
    } else {
      return val;
    }
  }
  return getCellAnnotation(table, ref)?.rawText ?? null;
}

function maxPrismAnnotatedRowLen(
  table: DataTable,
  columnId: string,
  subcolumnIndex: number,
  currentLen: number,
): number {
  const anns = table.cellAnnotations;
  if (!anns || anns.length === 0) return currentLen;
  let maxLen = currentLen;
  for (const ann of anns) {
    if (ann.cellRef.columnId === columnId && ann.cellRef.subcolumnIndex === subcolumnIndex) {
      if (ann.cellRef.rowIndex + 1 > maxLen) maxLen = ann.cellRef.rowIndex + 1;
    }
  }
  return maxLen;
}

function serializeTableToPrismParts(table: DataTable): {
  content: PrismTableContentJson;
  csv: string;
  prismTableType: string;
} {
  const headers: string[] = [];
  const rows: Array<Array<string | number | null>> = [];
  let dataSets: PrismTableContentJson['dataSets'] = [];
  let prismTableType = 'OneWay';

  switch (table.kind) {
    case 'xy': {
      prismTableType = 'XY';
      const hasRowTitles = Boolean(table.rowTitles && table.rowTitles.length > 0);
      const hasXError = table.xError !== undefined;
      const hasXErrorUpper = table.xErrorUpper !== undefined;
      if (hasRowTitles) headers.push('__rowTitle__');
      headers.push(table.xTitle ?? 'X');
      if (hasXError) headers.push('__xError__');
      if (hasXErrorUpper) headers.push('__xErrorUpper__');
      for (const s of table.series) {
        const scCount = Math.max(1, s.subcolumns.length);
        dataSets.push({
          id: s.id,
          name: s.name,
          title: s.name,
          subcolumns: scCount,
          subcolumnLabels: s.subcolumnLabels,
        });
        for (let sc = 0; sc < scCount; sc++) {
          headers.push(scCount === 1 ? s.name : `${s.name}_${sc + 1}`);
        }
      }
      const nRows = Math.max(
        maxPrismAnnotatedRowLen(table, '__x__', 0, table.xValues.length),
        hasXError ? maxPrismAnnotatedRowLen(table, '__x__', 1, table.xError?.length ?? 0) : 0,
        hasXErrorUpper ? maxPrismAnnotatedRowLen(table, '__x__', 2, table.xErrorUpper?.length ?? 0) : 0,
        ...table.series.flatMap((s) =>
          s.subcolumns.map((sc, sci) => maxPrismAnnotatedRowLen(table, s.id, sci, sc.length)),
        ),
      );
      for (let r = 0; r < nRows; r++) {
        const row: Array<string | number | null> = [];
        if (hasRowTitles) row.push(table.rowTitles?.[r] ?? '');
        row.push(resolvePrismCellOutput(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }, table.xValues[r]));
        if (hasXError) {
          row.push(resolvePrismCellOutput(table, { columnId: '__x__', subcolumnIndex: 1, rowIndex: r }, table.xError?.[r]));
        }
        if (hasXErrorUpper) {
          row.push(resolvePrismCellOutput(table, { columnId: '__x__', subcolumnIndex: 2, rowIndex: r }, table.xErrorUpper?.[r]));
        }
        for (const s of table.series) {
          const scCount = Math.max(1, s.subcolumns.length);
          for (let sc = 0; sc < scCount; sc++) {
            row.push(resolvePrismCellOutput(table, { columnId: s.id, subcolumnIndex: sc, rowIndex: r }, s.subcolumns[sc]?.[r]));
          }
        }
        rows.push(row);
      }
      break;
    }

    case 'grouped': {
      prismTableType = 'TwoWay';
      headers.push('__rowLabel__');
      for (const g of table.groups) {
        const scCount = Math.max(1, g.subcolumns.length);
        dataSets.push({
          id: g.id,
          name: g.name,
          title: g.name,
          subcolumns: scCount,
          subcolumnLabels: g.subcolumnLabels,
        });
        for (let sc = 0; sc < scCount; sc++) {
          headers.push(`${g.name}_${sc + 1}`);
        }
      }
      const nRows = Math.max(
        table.rowLabels.length,
        ...table.groups.flatMap((g) =>
          g.subcolumns.map((sc, sci) => maxPrismAnnotatedRowLen(table, g.id, sci, sc.length)),
        ),
      );
      for (let r = 0; r < nRows; r++) {
        const row: Array<string | number | null> = [table.rowLabels[r] ?? ''];
        for (const g of table.groups) {
          const scCount = Math.max(1, g.subcolumns.length);
          for (let sc = 0; sc < scCount; sc++) {
            row.push(resolvePrismCellOutput(table, { columnId: g.id, subcolumnIndex: sc, rowIndex: r }, g.subcolumns[sc]?.[r]));
          }
        }
        rows.push(row);
      }
      break;
    }

    case 'nested': {
      prismTableType = 'Nested';
      let maxRows = 0;
      for (const g of table.groups) {
        const repLens = g.replicates.map((rep, ri) =>
          Math.max(
            maxPrismAnnotatedRowLen(table, g.id, ri, rep.values.length),
            maxPrismAnnotatedRowLen(table, rep.id, 0, rep.values.length),
          ),
        );
        dataSets.push({
          id: g.id,
          name: g.name,
          title: g.name,
          subcolumns: g.replicates.length,
          subcolumnLabels: g.replicates.map((rep) => rep.name),
          replicateIds: g.replicates.map((rep) => rep.id),
          replicateLengths: repLens,
          batchIds: g.replicates.map((rep) => rep.batchId ?? null),
        });
        g.replicates.forEach((rep, ri) => {
          headers.push(`${g.name}:${rep.name}`);
          if (repLens[ri]! > maxRows) maxRows = repLens[ri]!;
        });
      }
      for (let r = 0; r < maxRows; r++) {
        const row: Array<string | number | null> = [];
        for (const g of table.groups) {
          g.replicates.forEach((rep, ri) => {
            row.push(resolvePrismCellOutput(table, { columnId: g.id, subcolumnIndex: ri, rowIndex: r }, rep.values[r]));
          });
        }
        rows.push(row);
      }
      break;
    }

    case 'contingency': {
      prismTableType = 'Contingency';
      headers.push('__rowLabel__');
      for (const c of table.columns) {
        headers.push(c.name);
        dataSets.push({ id: c.id, name: c.name, title: c.name, subcolumns: 1 });
      }
      const nRows = Math.max(
        table.rowLabels.length,
        ...table.columns.map((c) => maxPrismAnnotatedRowLen(table, c.id, 0, c.counts.length)),
      );
      for (let r = 0; r < nRows; r++) {
        rows.push([
          table.rowLabels[r] ?? '',
          ...table.columns.map((c) =>
            resolvePrismCellOutput(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r }, c.counts[r]),
          ),
        ]);
      }
      break;
    }

    case 'survival': {
      prismTableType = 'Survival';
      let maxRows = 0;
      for (const arm of table.arms) {
        const armLen = Math.max(
          maxPrismAnnotatedRowLen(table, arm.id, 0, arm.times.length),
          maxPrismAnnotatedRowLen(table, arm.id, 1, arm.status.length),
        );
        headers.push(`${arm.name}_Time`, `${arm.name}_Status`);
        dataSets.push({ id: arm.id, name: arm.name, title: arm.name, subcolumns: 2, rowCount: armLen });
        maxRows = Math.max(maxRows, armLen);
      }
      for (let r = 0; r < maxRows; r++) {
        const row: Array<string | number | null> = [];
        for (const arm of table.arms) {
          row.push(
            resolvePrismCellOutput(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r }, arm.times[r]),
            resolvePrismCellOutput(table, { columnId: arm.id, subcolumnIndex: 1, rowIndex: r }, arm.status[r]),
          );
        }
        rows.push(row);
      }
      break;
    }

    case 'parts_of_whole': {
      prismTableType = 'PartsOfWhole';
      headers.push('Label', table.valueTitle ?? 'Value');
      table.slices.forEach((sl, r) => {
        dataSets.push({ id: sl.id, name: sl.label, title: sl.label, subcolumns: 1 });
        rows.push([
          sl.label,
          resolvePrismCellOutput(table, { columnId: 'values', subcolumnIndex: 0, rowIndex: r }, sl.value),
        ]);
      });
      break;
    }

    case 'multiple_variables': {
      prismTableType = 'MultipleVariables';
      let maxRows = 0;
      for (const c of table.columns) {
        const colLen = maxPrismAnnotatedRowLen(table, c.id, 0, c.values.length);
        headers.push(c.name);
        dataSets.push({
          id: c.id,
          name: c.name,
          title: c.name,
          kind: c.kind,
          ...(c.units !== undefined ? { units: c.units } : {}),
          ...(c.levels !== undefined ? { levels: c.levels } : {}),
          ...(c.kind === 'ordinal' ? { ordinalNumeric: c.values.map((v) => typeof v === 'number') } : {}),
          rowCount: colLen,
          subcolumns: 1,
        });
        if (colLen > maxRows) maxRows = colLen;
      }
      for (let r = 0; r < maxRows; r++) {
        rows.push(
          table.columns.map((c) =>
            resolvePrismCellOutput(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r }, c.values[r]),
          ),
        );
      }
      break;
    }

    case 'column':
    default: {
      prismTableType = 'OneWay';
      let maxRows = 0;
      for (const c of table.columns) {
        const colLen = maxPrismAnnotatedRowLen(table, c.id, 0, c.values.length);
        headers.push(c.name);
        dataSets.push({ id: c.id, name: c.name, title: c.name, subcolumns: 1, rowCount: colLen });
        if (colLen > maxRows) maxRows = colLen;
      }
      for (let r = 0; r < maxRows; r++) {
        rows.push(
          table.columns.map((c) =>
            resolvePrismCellOutput(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r }, c.values[r]),
          ),
        );
      }
      break;
    }
  }

  const content: PrismTableContentJson = {
    uid: table.id,
    title: table.name,
    tableType: prismTableType,
    kind: table.kind,
    ...('subcolumnFormat' in table ? { subcolumnFormat: table.subcolumnFormat } : {}),
    ...('subcolumnCount' in table ? { subcolumnCount: table.subcolumnCount } : {}),
    ...(table.kind === 'xy' ? { xFormat: table.xFormat } : {}),
    ...(table.kind === 'xy' && table.xError !== undefined ? { hasXError: true } : {}),
    ...(table.kind === 'xy' && table.xErrorUpper !== undefined ? { hasXErrorUpper: true } : {}),
    ...('xTitle' in table && table.xTitle ? { xTitle: table.xTitle } : {}),
    ...('xUnits' in table && table.xUnits ? { xUnits: table.xUnits } : {}),
    ...('timeTitle' in table && table.timeTitle ? { xTitle: table.timeTitle } : {}),
    ...('timeUnits' in table && table.timeUnits ? { xUnits: table.timeUnits } : {}),
    ...('yTitle' in table && table.yTitle ? { yTitle: table.yTitle } : {}),
    ...('yUnits' in table && table.yUnits ? { yUnits: table.yUnits } : {}),
    ...('valueTitle' in table && table.valueTitle ? { yTitle: table.valueTitle } : {}),
    ...('valueUnits' in table && table.valueUnits ? { yUnits: table.valueUnits } : {}),
    ...('rowFactorName' in table && table.rowFactorName ? { rowFactorName: table.rowFactorName } : {}),
    ...('columnFactorName' in table && table.columnFactorName ? { columnFactorName: table.columnFactorName } : {}),
    ...(table.kind === 'nested' && table.groupFactorName ? { groupFactorName: table.groupFactorName } : {}),
    ...(table.kind === 'nested' && table.bioReplicateLabel ? { bioReplicateLabel: table.bioReplicateLabel } : {}),
    ...('rowLabels' in table ? { rowLabels: table.rowLabels } : {}),
    ...(table.kind === 'grouped' && table.repeatedMeasures ? { repeatedMeasures: table.repeatedMeasures } : {}),
    ...('matchedRows' in table && table.matchedRows ? { matchedRows: true } : {}),
    ...(table.rowTitles ? { rowTitles: table.rowTitles } : {}),
    dataSets,
    exclusions: table.exclusions,
    ...(table.cellAnnotations && table.cellAnnotations.length > 0
      ? { cellAnnotations: table.cellAnnotations }
      : {}),
  };

  return {
    content,
    csv: serializeCsvGrid(headers, rows, { delimiter: ',' }),
    prismTableType,
  };
}

/**
 * Write a `SigCurveWorkspace` (or `DataTable[]`) to a Prism 10–compatible `.prism` ZIP `Uint8Array`.
 */
export function writePrismArchive(input: SigCurveWorkspace | readonly DataTable[]): Uint8Array {
  const tables = Array.isArray(input) ? input : (input as SigCurveWorkspace).tables;
  const title = Array.isArray(input) ? 'SigCurve Export' : (input as SigCurveWorkspace).name;

  const files: Zippable = {};
  const sheetRefs: NonNullable<PrismDocumentJson['sheets']> = [];
  const usedUids = new Set<string>();

  for (let i = 0; i < tables.length; i++) {
    const tbl = tables[i];
    const baseUid = tbl.id.replace(/[^a-zA-Z0-9_-]/g, '_') || `table_${i}`;
    let tableUid = baseUid;
    let suffix = 2;
    while (usedUids.has(tableUid)) {
      tableUid = `${baseUid}_${suffix++}`;
    }
    usedUids.add(tableUid);
    const sheetUid = `sheet_${i}_${tableUid}`;
    const { content, csv, prismTableType } = serializeTableToPrismParts(tbl);

    const sheetJson: PrismSheetJson = {
      uid: sheetUid,
      title: tbl.name,
      tableUid,
      tableType: prismTableType,
      kind: tbl.kind,
    };

    sheetRefs.push({
      uid: sheetUid,
      path: `data/sheets/${sheetUid}/sheet.json`,
      tableUid,
      title: tbl.name,
    });

    files[`data/sheets/${sheetUid}/sheet.json`] = strToU8(JSON.stringify(sheetJson, null, 2) + '\n');
    files[`data/tables/${tableUid}/content.json`] = strToU8(JSON.stringify(content, null, 2) + '\n');
    files[`data/tables/${tableUid}/data.csv`] = strToU8(csv);
  }

  const docJson: PrismDocumentJson = {
    formatVersion: '1.0',
    application: `SigCurve ${SIGCURVE_ENGINE_VERSION} (Prism 10 Compatible)`,
    title,
    sheets: sheetRefs,
  };
  files['document.json'] = strToU8(JSON.stringify(docJson, null, 2) + '\n');

  return zipSync(files, { level: 6 });
}
