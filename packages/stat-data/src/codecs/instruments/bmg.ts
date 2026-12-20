/**
 * Clean-Room BMG LABTECH CLARIOstar / PHERAstar Plate-Reader Export Adapter.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Supports BOTH:
 * 1. BMG MARS 96/384-well Plate Matrix exports (with optional `Content` plate map block)
 * 2. BMG MARS Well Table exports (`Well`, `Content`, `Raw Data (450 nm)`, ...)
 *
 * Automatically flags detector saturation / overflow markers (`OVER`, `OVRFLW`, `*****`)
 * as non-destructive `CellExclusion`s and builds a ready-to-plot Grouped table + `points_mean_sd` plot.
 */

import { evaluateWorkspace } from '@sigcurve/stat-core';
import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type CellExclusion,
  type CellValue,
  type GroupedTable,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core/schema';
import {
  detectCsvDelimiter,
  detectDecimalSeparator,
  parseLocaleNumber,
  parseRfc4180,
  type DecimalSeparator,
} from '../csv.js';
import { readXlsxWorkbook, type XlsxCellValue } from '../xlsx.js';
import {
  decodeInstrumentText,
  groupSampleLabels,
  isZipBytes,
  slugifyInstrumentId,
  type InstrumentAdapter,
  type InstrumentDetection,
  type InstrumentImportResult,
} from './types.js';

const BMG_VENDOR_RE =
  /\b(bmg\s*labtech|bmg(?:[\s\\/_-]+)smart\s*control|clariostar|pherastar|fluostar|spectrostar|nephelo(?:star)?)\b/i;
const BMG_NON_SIGNAL_MATRIX_RE =
  /^(?:\d+\.\s*)?(?:standard\s+concentrations?|dilutions?)\b/i;
const BMG_OVERFLOW_RE = /^(over|ovrflw|overflow|sat(?:urated)?|\*{3,}|>max|n\/?a|nan)$/i;
const WELL_ROW_RE = /^[A-P]$/;

/**
 * Clean-room synthetic BMG LABTECH CLARIOstar Plus 96-well Absorbance export.
 * Contains MARS metadata headers (`User:`, `Test Name:`, `Chromatic:`), a `Content` layout
 * block, and a `Raw Data (450 nm)` plate matrix with 2 detector overflow markers (`OVER` and `*****`)
 * for non-destructive exclusion verification.
 */
export const SAMPLE_BMG_CSV = `User: Lab Researcher
Path: C:\\MARS\\Data\\Cytokine_ELISA
Test ID: 4082
Test Name: CLARIOstar_ELISA_Abs450
Instrument: BMG LABTECH CLARIOstar Plus
Date: 2026-02-14
Time: 10:15:30
ID1: Plate_01_IL6
Chromatic: 450 nm

Content
,1,2,3,4,5,6
A,Blank,Vehicle,Drug 10 nM,Drug 100 nM,Drug 1 uM,Pos Ctrl
B,Blank,Vehicle,Drug 10 nM,Drug 100 nM,Drug 1 uM,Pos Ctrl
C,Blank,Vehicle,Drug 10 nM,Drug 100 nM,Drug 1 uM,Pos Ctrl
D,Blank,Vehicle,Drug 10 nM,Drug 100 nM,Drug 1 uM,Pos Ctrl

Raw Data (450 nm)
,1,2,3,4,5,6
A,0.068,0.242,0.584,1.215,2.148,OVER
B,0.071,0.256,0.612,1.264,2.210,3.412
C,0.065,0.238,0.571,1.188,2.095,3.385
D,0.069,0.249,0.596,1.239,2.172,*****
`;

interface BmgMatrixBlock {
  title: string;
  colLabels: string[];
  rowLabels: string[];
  rawCells: string[][];
}

interface BmgWellRow {
  well: string;
  content: string;
  channelValues: Array<{ raw: string; value: number | null; overflow: boolean }>;
}

interface BmgParsedData {
  metadata: Record<string, string>;
  chromatic: string;
  decimalSep: DecimalSeparator;
  hasVendorCue: boolean;
  marsHeaderHits: number;
  contentMatrix?: BmgMatrixBlock;
  dataMatrices: BmgMatrixBlock[];
  wellTable?: {
    channels: string[];
    rows: BmgWellRow[];
  };
}

function isPlateHeaderRow(cells: readonly string[]): string[] | null {
  if (cells.length < 3) return null;
  const first = cells[0].trim();
  if (first !== '' && !/^well/i.test(first) && !/^row$/i.test(first)) return null;
  const cols = cells
    .slice(1)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  if (cols.length < 2) return null;
  const numericCols = cols.filter((c) => /^\d{1,2}$/.test(c));
  if (numericCols.length < Math.min(2, cols.length) || numericCols.length / cols.length < 0.8) {
    return null;
  }
  return cols;
}

function xlsxCellToTrimmedStr(v: XlsxCellValue | undefined): string {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function extractBmgFromGrid(
  gridRows: readonly string[][],
  decimalSep: DecimalSeparator,
): BmgParsedData | null {
  // Build compact head text from the first ~50 rows for vendor/MARS header sniffing
  const headLines: string[] = [];
  for (let r = 0; r < Math.min(gridRows.length, 60); r++) {
    const joined = gridRows[r].filter(Boolean).join('\t');
    if (joined) headLines.push(joined);
  }
  const head = headLines.join('\n').slice(0, 3500);
  if (!head.trim()) return null;

  // Exclude competing instrument formats cleanly
  if (
    /^\s*\[Results\]/m.test(head) ||
    /^\s*##BLOCKS=/m.test(head) ||
    /^\s*Read\s+\d+\s*:/im.test(head) ||
    /^\s*<>\s*[\t,;]\s*1\b/m.test(head) ||
    (/\bOCR\b/i.test(head) && /\bECAR\b/i.test(head))
  ) {
    return null;
  }

  const hasVendorCue = BMG_VENDOR_RE.test(head);
  const hasMarsTableViewCue = /\bWell\s*Row\b/i.test(head) && /\bWell\s*Col(?:umn)?\b/i.test(head);
  let marsHeaderHits = 0;
  if (/^\s*User\s*[:\t,]/im.test(head)) marsHeaderHits++;
  if (/^\s*Test\s+Name\s*[:\t,]/im.test(head)) marsHeaderHits++;
  if (/^\s*Test\s+ID\s*[:\t,]/im.test(head)) marsHeaderHits++;
  if (/^\s*Chromatic\s*[:\t,]/im.test(head)) marsHeaderHits++;
  if (/^\s*ID1\s*[:\t,]/im.test(head)) marsHeaderHits++;
  if (/\bRaw\s+Data\b/im.test(head)) marsHeaderHits++;
  if (hasMarsTableViewCue) marsHeaderHits += 2;

  if (!hasVendorCue && marsHeaderHits < 2) {
    return null;
  }

  const metadata: Record<string, string> = {};
  let contentMatrix: BmgMatrixBlock | undefined;
  const allCandidateMatrices: BmgMatrixBlock[] = [];
  let wellTable: { channels: string[]; rows: BmgWellRow[] } | undefined;

  let currentSectionTitle = '';
  let i = 0;
  while (i < gridRows.length) {
    const cells = gridRows[i];
    const nonEmptyCells = cells.filter((c) => c !== '');
    if (nonEmptyCells.length === 0) {
      i++;
      continue;
    }

    // 1a. Check for Vertical Well Table header (`Well`, `Content`, `Raw Data (...)`)
    //     or BMG MARS Table View (`Well Row`, `Well Col`, `Content`, `Raw Data (...)`)
    const wellIdx = cells.findIndex((c) => /^well(?:\s*id|\s*pos(?:ition)?)?$/i.test(c));
    const wellRowIdx = cells.findIndex((c) => /^well\s*row$/i.test(c));
    const wellColIdx = cells.findIndex((c) => /^well\s*col(?:umn)?$/i.test(c));
    const hasSplitWell = wellRowIdx >= 0 && wellColIdx >= 0;
    const rawDataIndices = cells
      .map((c, idx) => ({ c, idx }))
      .filter(
        ({ c, idx }) =>
          idx !== wellIdx &&
          idx !== wellRowIdx &&
          idx !== wellColIdx &&
          /raw\s*data|blank\s*corrected|absorbance|fluorescence|luminescence|\d{3}\s*nm/i.test(c),
      );

    if ((wellIdx >= 0 || hasSplitWell) && rawDataIndices.length >= 1) {
      const contentIdx = cells.findIndex((c) => /^(content|group|sample(?:\s*name)?)$/i.test(c));
      const channels = rawDataIndices.map((x) => x.c);
      const parsedRows: BmgWellRow[] = [];
      i++;
      while (i < gridRows.length && gridRows[i].some((c) => c !== '')) {
        const rCells = gridRows[i];
        let well = '';
        if (hasSplitWell) {
          const rTok = (rCells[wellRowIdx] ?? '').trim().toUpperCase();
          const cTok = (rCells[wellColIdx] ?? '').trim();
          if (!WELL_ROW_RE.test(rTok) || !/^\d{1,2}$/.test(cTok)) break;
          well = `${rTok}${cTok}`;
        } else {
          well = (rCells[wellIdx] ?? '').trim();
          if (!/^[A-P]\d{1,2}$/i.test(well)) break;
        }
        const content = contentIdx >= 0 ? (rCells[contentIdx] ?? '').trim() || well : well;
        const channelValues = rawDataIndices.map(({ idx }) => {
          const raw = (rCells[idx] ?? '').trim();
          const overflow = raw !== '' && BMG_OVERFLOW_RE.test(raw);
          const value = overflow ? null : parseLocaleNumber(raw, decimalSep);
          return { raw, value, overflow };
        });
        parsedRows.push({ well: well.toUpperCase(), content, channelValues });
        i++;
      }
      if (parsedRows.length > 0) {
        wellTable = { channels, rows: parsedRows };
      }
      continue;
    }

    // 1b. Check for Transposed Horizontal Well Table (BMG SMART Control `Table End point`:
    // Row `Well | A01 | A02 | ...`, followed by `Content | ...` and `Raw Data (...) | ...`)
    if (wellIdx === 0 && cells.slice(1).filter((c) => /^[A-P]\d{1,2}$/i.test(c)).length >= 2) {
      const wellCols: Array<{ colIdx: number; well: string }> = [];
      for (let c = 1; c < cells.length; c++) {
        if (/^[A-P]\d{1,2}$/i.test(cells[c])) {
          wellCols.push({ colIdx: c, well: cells[c].toUpperCase() });
        }
      }
      i++;
      let contentRow: string[] | undefined;
      const channelRows: Array<{ name: string; cells: string[] }> = [];
      while (i < gridRows.length && gridRows[i].some((c) => c !== '')) {
        const rCells = gridRows[i];
        const label = (rCells[0] ?? '').trim();
        if (/^(content|group|sample(?:\s*name)?)$/i.test(label)) {
          contentRow = rCells;
        } else if (/raw\s*data|blank\s*corrected|absorbance|fluorescence|luminescence|\d{3}\s*nm/i.test(label)) {
          channelRows.push({ name: label, cells: rCells });
        }
        i++;
      }
      if (channelRows.length > 0 && wellCols.length > 0) {
        const channels = channelRows.map((ch) => ch.name);
        const parsedRows: BmgWellRow[] = wellCols.map(({ colIdx, well }) => {
          const content = contentRow ? (contentRow[colIdx] ?? '').trim() || well : well;
          const channelValues = channelRows.map((ch) => {
            const raw = (ch.cells[colIdx] ?? '').trim();
            const overflow = raw !== '' && BMG_OVERFLOW_RE.test(raw);
            const value = overflow ? null : parseLocaleNumber(raw, decimalSep);
            return { raw, value, overflow };
          });
          return { well, content, channelValues };
        });
        if (!wellTable) {
          wellTable = { channels, rows: parsedRows };
        }
      }
      continue;
    }

    // 2. Check for Plate Matrix header (`,1,2,3...`)
    const colLabels = isPlateHeaderRow(cells);
    if (colLabels) {
      i++;
      const rowLabels: string[] = [];
      const rawCells: string[][] = [];
      while (i < gridRows.length && gridRows[i].some((c) => c !== '')) {
        const rCells = gridRows[i];
        const rLabel = (rCells[0] ?? '').toUpperCase();
        if (!WELL_ROW_RE.test(rLabel)) break;
        rowLabels.push(rLabel);
        rawCells.push(colLabels.map((_, cIdx) => (rCells[cIdx + 1] ?? '').trim()));
        i++;
      }

      if (rowLabels.length > 0) {
        // Distinguish a Content / Layout map block (non-numeric labels) from numeric Raw Data matrix
        let numericTokens = 0;
        let nonEmptyTokens = 0;
        for (const r of rawCells) {
          for (const tok of r) {
            if (!tok) continue;
            nonEmptyTokens++;
            if (BMG_OVERFLOW_RE.test(tok) || parseLocaleNumber(tok, decimalSep) !== null) {
              numericTokens++;
            }
          }
        }
        const isContentBlock =
          /^(?:\d+\.\s*)?(?:content|layout|well\s*layout|plate\s*map)\b/i.test(currentSectionTitle) ||
          (nonEmptyTokens > 0 && numericTokens / nonEmptyTokens < 0.35);

        const block: BmgMatrixBlock = {
          title: currentSectionTitle || `Read ${allCandidateMatrices.length + 1}`,
          colLabels,
          rowLabels,
          rawCells,
        };
        if (isContentBlock && !contentMatrix) {
          contentMatrix = block;
        } else {
          allCandidateMatrices.push(block);
        }
        currentSectionTitle = '';
      }
      continue;
    }

    // 3. Metadata `Key: Value` or section label line (handles `[null, "1. Layout"]` in XLSX too)
    const firstNonEmpty = nonEmptyCells[0];
    if (nonEmptyCells.length === 1) {
      const kvColon = /^([^:,;\t]+):\s*(.*)$/.exec(firstNonEmpty);
      if (kvColon) {
        const k = kvColon[1].trim();
        const v = kvColon[2].trim();
        if (v) metadata[k] = v;
        else currentSectionTitle = k;
      } else {
        currentSectionTitle = firstNonEmpty;
      }
    } else if (cells.length >= 2 && cells[0] && cells[1]) {
      metadata[cells[0].replace(/:$/, '')] = cells[1];
    }
    i++;
  }

  // Prefer actual optical signal matrices over Standard Concentrations / Dilutions metadata matrices
  const signalMatrices = allCandidateMatrices.filter(
    (m) => !BMG_NON_SIGNAL_MATRIX_RE.test(m.title.trim()),
  );
  const dataMatrices = signalMatrices.length > 0 ? signalMatrices : allCandidateMatrices;

  if (dataMatrices.length === 0 && !wellTable) {
    return null;
  }

  const chromatic =
    metadata.Chromatic ||
    metadata.Wavelength ||
    (dataMatrices[0]?.title.match(/\(([^)]+)\)/)?.[1] ?? '') ||
    (wellTable?.channels[0]?.match(/\(([^)]+)\)/)?.[1] ?? '') ||
    'Signal';

  return {
    metadata,
    chromatic,
    decimalSep,
    hasVendorCue,
    marsHeaderHits,
    contentMatrix,
    dataMatrices,
    wellTable,
  };
}

function extractBmgData(
  input: string | Uint8Array,
  options: { maxRows?: number } = {},
): BmgParsedData | null {
  if (isZipBytes(input)) {
    try {
      const wb = readXlsxWorkbook(input as Uint8Array, {
        skipSheets: [/^raw$/i, /^amplification\s+data$/i, /^multicomponent\s+data$/i],
        ...(options.maxRows !== undefined ? { maxRows: options.maxRows } : {}),
      });
      if (wb.sheets.length === 0) return null;

      // Prioritize microplate / plate matrix sheets before well table sheets
      const orderedSheets = [...wb.sheets].sort((a, b) => {
        const score = (name: string) =>
          /microplate|plate|raw\s*data/i.test(name) ? 2 : /table|end\s*point|mars/i.test(name) ? 1 : 0;
        return score(b.name) - score(a.name);
      });

      for (const sheet of orderedSheets) {
        const strRows = sheet.rows.map((row) => row.map(xlsxCellToTrimmedStr));
        const parsed = extractBmgFromGrid(strRows, '.');
        if (parsed) return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  const text = decodeInstrumentText(input);
  if (!text.trim()) return null;

  const delim = detectCsvDelimiter(text);
  const rawLines = text.split(/\r\n|\r|\n/);
  const gridRows = rawLines.map((l) =>
    l.trim() === '' ? [] : (parseRfc4180(l, delim)[0] ?? []).map((c) => c.trim()),
  );
  const sampleGrid = gridRows.filter((r) => r.some((c) => c !== '')).slice(0, 80);
  const decimalSep: DecimalSeparator = detectDecimalSeparator(sampleGrid, delim);
  return extractBmgFromGrid(gridRows, decimalSep);
}

function formatBmgReadoutLabel(title: string, chromatic: string, idx: number): string {
  let clean = title.trim().replace(/^\d+\.\s*/, '');
  if (!clean) return `Read ${idx + 1}`;
  if (/^blank\s+corrected\b/i.test(clean)) {
    clean = clean.replace(/\s+based\s+on\s+raw\s+data\b.*$/i, '').trim();
    if (/^blank\s+corrected$/i.test(clean)) return 'Blank Corrected';
  }
  if (chromatic && chromatic !== 'Signal') {
    const escaped = chromatic.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const stripped = clean.replace(new RegExp(`\\s*\\(${escaped}\\)\\s*$`, 'i'), '').trim();
    if (stripped.length >= 4 && clean.length > 22) {
      clean = stripped;
    }
  }
  return clean;
}

export function detectBmg(input: string | Uint8Array, filename?: string): InstrumentDetection {
  const parsed = extractBmgData(input, { maxRows: 120 });
  if (!parsed) {
    return { matched: false, confidence: 0, summary: '' };
  }

  const filenameCue = filename ? /bmg|clariostar|pherastar|fluostar|mars/i.test(filename) : false;
  let confidence = 0.88;
  if (parsed.marsHeaderHits >= 3) confidence = 0.93;
  if (parsed.hasVendorCue || filenameCue) confidence = 0.97;

  const mode = parsed.wellTable
    ? `${parsed.wellTable.rows.length}-well table`
    : `${parsed.dataMatrices[0].rowLabels.length}×${parsed.dataMatrices[0].colLabels.length} plate matrix`;

  return {
    matched: true,
    confidence,
    summary: `BMG LABTECH ${mode} (${parsed.chromatic})`,
  };
}

export function parseBmgExport(
  input: string | Uint8Array,
  filename?: string,
  options: { now?: string } = {},
): InstrumentImportResult {
  const now = options.now ?? new Date().toISOString();
  const parsed = extractBmgData(input);
  if (!parsed) {
    throw new Error('Input is not a recognized BMG LABTECH plate-reader export.');
  }

  const warnings: string[] = [];
  const exclusions: CellExclusion[] = [];
  const overflowWells: string[] = [];
  let exCounter = 0;

  let groupedTable: GroupedTable;
  const testTitle =
    parsed.metadata['Test Name'] ||
    parsed.metadata.ID1 ||
    (filename ? filename.replace(/\.[^.]+$/, '') : 'BMG Plate Assay');

  if (parsed.wellTable && parsed.dataMatrices.length === 0) {
    // Well Table mode: rows = channels, groups = Content conditions, subcolumns = replicate wells
    const wt = parsed.wellTable;
    const wtGrouping = groupSampleLabels(wt.rows.map((row) => row.content));
    const groupOrder: string[] = [];
    const groupRows = new Map<string, BmgWellRow[]>();

    for (let ri = 0; ri < wt.rows.length; ri++) {
      const row = wt.rows[ri];
      const grp = wtGrouping.groupOfIndex[ri] || row.content;
      if (!groupRows.has(grp)) {
        groupOrder.push(grp);
        groupRows.set(grp, []);
      }
      groupRows.get(grp)!.push(row);
    }

    const maxRep = Math.max(1, ...[...groupRows.values()].map((list) => list.length));
    const groups = groupOrder.map((grpName, gi) => {
      const gid = `grp-${gi + 1}-${slugifyInstrumentId(grpName, `grp-${gi + 1}`)}`;
      const entries = groupRows.get(grpName)!;
      const subcolumns: CellValue[][] = Array.from({ length: maxRep }, () =>
        Array.from({ length: wt.channels.length }, () => null),
      );
      const subcolumnLabels = Array.from(
        { length: maxRep },
        (_, idx) => entries[idx]?.well ?? `Rep ${idx + 1}`,
      );

      for (let wi = 0; wi < entries.length; wi++) {
        const entry = entries[wi];
        for (let ci = 0; ci < wt.channels.length; ci++) {
          const cell = entry.channelValues[ci];
          subcolumns[wi][ci] = cell.value;
          if (cell.overflow) {
            exCounter++;
            overflowWells.push(entry.well);
            exclusions.push({
              id: `ex-bmg-ovr-${exCounter}`,
              cellRef: { columnId: gid, subcolumnIndex: wi, rowIndex: ci },
              active: true,
              source: 'manual',
              ruleDetail: `BMG overflow (${cell.raw}) in well ${entry.well}`,
              reason: `Detector saturation (${cell.raw}) auto-flagged in well ${entry.well}`,
              timestamp: now,
            });
          }
        }
      }

      return { id: gid, name: grpName, subcolumns, subcolumnLabels };
    });

    groupedTable = {
      id: 'tbl-bmg-plate',
      name: `${testTitle} (${parsed.chromatic})`,
      kind: 'grouped',
      sourceFile: filename,
      rowFactorName: 'Readout',
      columnFactorName: 'Condition',
      yTitle: parsed.chromatic === 'Signal' ? 'Signal' : `Signal (${parsed.chromatic})`,
      rowLabels: wt.channels.map((ch, idx) => formatBmgReadoutLabel(ch, parsed.chromatic, idx)),
      subcolumnFormat: 'replicates',
      subcolumnCount: maxRep,
      groups,
      exclusions,
      metadata: {
        instrument: 'BMG LABTECH',
        chromatic: parsed.chromatic,
        overflowCount: overflowWells.length,
      },
    };
  } else {
    // Plate Matrix mode: if a Content matrix maps wells to named conditions, group by Content;
    // otherwise treat plate rows as replicate subcolumns across plate columns (and each matrix block as a row readout).
    const firstMatrix = parsed.dataMatrices[0];
    const rowLabels = parsed.dataMatrices.map((m, idx) =>
      formatBmgReadoutLabel(m.title, parsed.chromatic, idx),
    );

    if (parsed.contentMatrix) {
      const contentMat = parsed.contentMatrix;
      // Match Content and Raw Data matrices by (rowLabel, colLabel) rather than raw array index
      const contentRowMap = new Map<string, number>();
      contentMat.rowLabels.forEach((rl, idx) => contentRowMap.set(rl.toUpperCase(), idx));
      const contentColMap = new Map<string, number>();
      contentMat.colLabels.forEach((cl, idx) => contentColMap.set(cl.trim(), idx));

      const dataMatrixMaps = parsed.dataMatrices.map((mat) => {
        const rMap = new Map<string, number>();
        mat.rowLabels.forEach((rl, idx) => rMap.set(rl.toUpperCase(), idx));
        const cMap = new Map<string, number>();
        mat.colLabels.forEach((cl, idx) => cMap.set(cl.trim(), idx));
        return { mat, rMap, cMap };
      });

      const cellEntries: Array<{ rowLabel: string; colLabel: string; well: string; rawLabel: string }> = [];

      for (let c = 0; c < firstMatrix.colLabels.length; c++) {
        const colLabel = firstMatrix.colLabels[c].trim();
        for (let r = 0; r < firstMatrix.rowLabels.length; r++) {
          const rowLabel = firstMatrix.rowLabels[r].toUpperCase();
          const cr = contentRowMap.get(rowLabel);
          const cc = contentColMap.get(colLabel);
          const rawLabel =
            (cr !== undefined && cc !== undefined ? (contentMat.rawCells[cr]?.[cc] ?? '').trim() : '') ||
            `Col ${colLabel}`;
          const well = `${rowLabel}${colLabel}`;
          cellEntries.push({ rowLabel, colLabel, well, rawLabel });
        }
      }
      const matGrouping = groupSampleLabels(cellEntries.map((e) => e.rawLabel));
      const groupOrder: string[] = [];
      const groupCoordMap = new Map<string, Array<{ rowLabel: string; colLabel: string; well: string }>>();
      for (let idx = 0; idx < cellEntries.length; idx++) {
        const entry = cellEntries[idx];
        const grpName = matGrouping.groupOfIndex[idx] || entry.rawLabel;
        if (!groupCoordMap.has(grpName)) {
          groupOrder.push(grpName);
          groupCoordMap.set(grpName, []);
        }
        groupCoordMap.get(grpName)!.push({
          rowLabel: entry.rowLabel,
          colLabel: entry.colLabel,
          well: entry.well,
        });
      }

      const maxRep = Math.max(1, ...[...groupCoordMap.values()].map((arr) => arr.length));
      const groups = groupOrder.map((grpName, gi) => {
        const gid = `grp-${gi + 1}-${slugifyInstrumentId(grpName, `grp-${gi + 1}`)}`;
        const coords = groupCoordMap.get(grpName)!;
        const subcolumns: CellValue[][] = Array.from({ length: maxRep }, () =>
          Array.from({ length: parsed.dataMatrices.length }, () => null),
        );
        const subcolumnLabels = Array.from(
          { length: maxRep },
          (_, idx) => coords[idx]?.well ?? `Rep ${idx + 1}`,
        );

        for (let wi = 0; wi < coords.length; wi++) {
          const { rowLabel, colLabel, well } = coords[wi];
          for (let mi = 0; mi < dataMatrixMaps.length; mi++) {
            const { mat, rMap, cMap } = dataMatrixMaps[mi];
            const mr = rMap.get(rowLabel);
            const mc = cMap.get(colLabel);
            const rawTok = mr !== undefined && mc !== undefined ? (mat.rawCells[mr]?.[mc] ?? '') : '';
            if (rawTok !== '' && BMG_OVERFLOW_RE.test(rawTok)) {
              subcolumns[wi][mi] = null;
              exCounter++;
              overflowWells.push(well);
              exclusions.push({
                id: `ex-bmg-ovr-${exCounter}`,
                cellRef: { columnId: gid, subcolumnIndex: wi, rowIndex: mi },
                active: true,
                source: 'manual',
                ruleDetail: `BMG overflow (${rawTok}) in well ${well}`,
                reason: `Detector saturation (${rawTok}) auto-flagged in well ${well}`,
                timestamp: now,
              });
            } else {
              subcolumns[wi][mi] = parseLocaleNumber(rawTok, parsed.decimalSep);
            }
          }
        }

        return { id: gid, name: grpName, subcolumns, subcolumnLabels };
      });

      groupedTable = {
        id: 'tbl-bmg-plate',
        name: `${testTitle} (${parsed.chromatic})`,
        kind: 'grouped',
        sourceFile: filename,
        rowFactorName: 'Readout',
        columnFactorName: 'Condition',
        yTitle: parsed.chromatic === 'Signal' ? 'Absorbance / Signal' : `Signal (${parsed.chromatic})`,
        rowLabels,
        subcolumnFormat: 'replicates',
        subcolumnCount: maxRep,
        groups,
        exclusions,
        metadata: {
          instrument: 'BMG LABTECH',
          chromatic: parsed.chromatic,
          overflowCount: overflowWells.length,
        },
      };
    } else {
      // Pure numeric matrix: columns = groups, rows A..H = replicate subcolumns
      const nReps = Math.max(1, firstMatrix.rowLabels.length);
      const groups = firstMatrix.colLabels.map((colLabel, cIdx) => {
        const gid = `col-${slugifyInstrumentId(colLabel, `${cIdx + 1}`)}`;
        const subcolumns: CellValue[][] = Array.from({ length: nReps }, () =>
          Array.from({ length: parsed.dataMatrices.length }, () => null),
        );
        const subcolumnLabels = firstMatrix.rowLabels.map((r) => `${r}${colLabel}`);

        for (let rIdx = 0; rIdx < firstMatrix.rowLabels.length; rIdx++) {
          const well = `${firstMatrix.rowLabels[rIdx]}${colLabel}`;
          for (let mi = 0; mi < parsed.dataMatrices.length; mi++) {
            const rawTok = parsed.dataMatrices[mi].rawCells[rIdx]?.[cIdx] ?? '';
            if (rawTok !== '' && BMG_OVERFLOW_RE.test(rawTok)) {
              subcolumns[rIdx][mi] = null;
              exCounter++;
              overflowWells.push(well);
              exclusions.push({
                id: `ex-bmg-ovr-${exCounter}`,
                cellRef: { columnId: gid, subcolumnIndex: rIdx, rowIndex: mi },
                active: true,
                source: 'manual',
                ruleDetail: `BMG overflow (${rawTok}) in well ${well}`,
                reason: `Detector saturation (${rawTok}) auto-flagged in well ${well}`,
                timestamp: now,
              });
            } else {
              subcolumns[rIdx][mi] = parseLocaleNumber(rawTok, parsed.decimalSep);
            }
          }
        }

        return { id: gid, name: `Col ${colLabel}`, subcolumns, subcolumnLabels };
      });

      groupedTable = {
        id: 'tbl-bmg-plate',
        name: `${testTitle} (${parsed.chromatic})`,
        kind: 'grouped',
        sourceFile: filename,
        rowFactorName: 'Readout',
        columnFactorName: 'Plate Column',
        yTitle: parsed.chromatic === 'Signal' ? 'Signal' : `Signal (${parsed.chromatic})`,
        rowLabels,
        subcolumnFormat: 'replicates',
        subcolumnCount: nReps,
        groups,
        exclusions,
        metadata: {
          instrument: 'BMG LABTECH',
          chromatic: parsed.chromatic,
          overflowCount: overflowWells.length,
        },
      };
    }
  }

  // Filter out empty/blank columns/groups (e.g. partial 384-well plates) so descriptive stats never emit NaN
  const nonEmptyGroups = groupedTable.groups.filter((grp) =>
    grp.subcolumns.some((sc) => sc.some((v) => typeof v === 'number' && Number.isFinite(v))),
  );
  const droppedBlankCount = groupedTable.groups.length - nonEmptyGroups.length;
  if (droppedBlankCount > 0) {
    warnings.push(`Skipped ${droppedBlankCount} blank plate column(s)/group(s) with no numeric readings.`);
  }
  if (nonEmptyGroups.length === 0) {
    throw new Error('BMG LABTECH plate export contained no finite numeric readings.');
  }
  const retainedGroupIds = new Set(nonEmptyGroups.map((g) => g.id));
  groupedTable = {
    ...groupedTable,
    groups: nonEmptyGroups,
    exclusions: groupedTable.exclusions.filter((ex) => retainedGroupIds.has(ex.cellRef.columnId)),
  };

  if (overflowWells.length > 0) {
    warnings.push(
      `Auto-excluded ${overflowWells.length} overflow/saturated well(s): ${overflowWells.join(', ')}`,
    );
  }

  const ws: SigCurveWorkspace = createEmptyWorkspace({
    id: `ws-bmg-${slugifyInstrumentId(testTitle, 'plate')}`,
    name: `BMG LABTECH — ${testTitle}`,
    description:
      'Auto-imported BMG LABTECH CLARIOstar / PHERAstar plate-reader dataset with non-destructive overflow exclusions.',
    now,
  });

  ws.tables.push(groupedTable);

  ws.analyses.push({
    id: 'an-bmg-desc',
    name: 'Plate Group Descriptive Summary',
    sourceId: groupedTable.id,
    spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
    enabled: true,
  });

  const plot = createDefaultPlotSpec({
    id: 'plot-bmg-plate',
    name: 'BMG Plate Reader Signal',
    title: `${testTitle} (${parsed.chromatic})`,
    sourceId: groupedTable.id,
    kind: 'grouped',
    representation: 'points_mean_sd',
    errorBar: 'sd',
    analysisIds: ['an-bmg-desc'],
    palette: 'okabe_ito',
    journalPreset: 'nature-1.5col',
    widthMm: 115,
    heightMm: 70,
    xTitle: groupedTable.rowFactorName ?? 'Readout',
    yTitle: groupedTable.yTitle ?? 'Signal',
  });
  plot.legend = { visible: true, position: 'outside_right', frame: false };
  ws.plots.push(plot);

  ws.provenance.push({
    id: 'prov-import-bmg',
    timestamp: now,
    actor: 'importer',
    action: 'import_instrument',
    summary: `Imported BMG LABTECH plate (${groupedTable.groups.length} groups, ${exclusions.length} overflow exclusion(s))`,
  });

  const evaluated = evaluateWorkspace(ws, { now });
  ws.computedSnapshot = evaluated.snapshot;

  return {
    instrumentId: 'bmg',
    displayName: 'BMG CLARIOstar / PHERAstar',
    category: 'plate_reader',
    recipeLabel: 'Plate Matrix + Overflow Exclusion (Points ± SD)',
    summary: `${groupedTable.groups.length} group(s), ${parsed.chromatic}${exclusions.length > 0 ? `, ${exclusions.length} overflow well(s) auto-excluded` : ''}`,
    workspace: ws,
    primaryTableId: groupedTable.id,
    primaryPlotId: plot.id,
    autoExcludedCount: exclusions.length,
    warnings,
  };
}

export const bmgAdapter: InstrumentAdapter = {
  id: 'bmg',
  displayName: 'BMG CLARIOstar / PHERAstar',
  vendorHint: 'BMG LABTECH CLARIOstar / PHERAstar / FLUOstar',
  category: 'plate_reader',
  extensions: ['.csv', '.txt', '.tsv', '.xlsx'],
  sampleFilename: 'bmg_clariostar_elisa_450nm.csv',
  sampleContent: SAMPLE_BMG_CSV,
  detect: detectBmg,
  parse: (input, filename) => parseBmgExport(input, filename),
};
