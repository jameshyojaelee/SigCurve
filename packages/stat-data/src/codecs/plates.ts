/**
 * Auto-Detecting Microplate Reader & qPCR Instrument Parsers.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Supports:
 * 1. BioTek Gen5 (`Read N:wavelength` multi-read 96/384-well grids + automatic `OVRFLW` flagging)
 * 2. Molecular Devices SoftMax Pro (`##BLOCKS=` / `Plate:` / `~End` multi-block exports)
 * 3. Tecan Magellan / i-control (`<>` plate grid & kinetic cycle tables)
 * 4. Thermo Fisher QuantStudio qPCR (`[Results]` & `[Amplification Data]` + Livak ΔΔCt builder)
 */

import type {
  CellExclusion,
  CellValue,
  ColumnTable,
  DataTable,
  GroupedTable,
  XYTable,
} from '@sigcurve/stat-core/schema';
import {
  detectCsvDelimiter,
  detectDecimalSeparator,
  parseLocaleNumber,
  parseRfc4180,
  type DecimalSeparator,
} from './csv.js';
import { readXlsxWorkbook, type XlsxCellValue } from './xlsx.js';

export type InstrumentFormat =
  | 'biotek_gen5'
  | 'softmax_pro'
  | 'tecan_magellan'
  | 'quantstudio_qpcr'
  | 'unknown';

export interface PlateOverflowWell {
  readName: string;
  well: string;
  rowLabel: string;
  colLabel: string;
  rawToken: string;
}

export interface ParsedPlateRead {
  name: string;
  wavelength?: string;
  rowLabels: string[];
  colLabels: string[];
  /** values[rowIndex][colIndex], null for blank or overflow */
  matrix: CellValue[][];
  overflowWells: PlateOverflowWell[];
}

export interface QuantStudioWellResult {
  well: string;
  wellPosition: string;
  sampleName: string;
  targetName: string;
  task: string;
  reporter?: string;
  ct: number | null;
  undetermined: boolean;
}

export interface QuantStudioAmpPoint {
  well: string;
  cycle: number;
  targetName: string;
  rn: number | null;
  deltaRn: number | null;
}

export interface ParsedQuantStudioQpcr {
  metadata: Record<string, string>;
  results: QuantStudioWellResult[];
  amplificationData: QuantStudioAmpPoint[];
  samples: string[];
  targets: string[];
  undeterminedWells: string[];
}

export interface LivakDdCtOptions {
  referenceGene: string;
  calibratorSample: string;
  /** Amplification efficiency base (default 2.0 for 100% Livak 2^-ddCt). */
  efficiency?: number;
  /** Exclude NTC / blank task wells automatically. Default: true. */
  excludeNtc?: boolean;
  /** Output metric in generated plot tables. Default: 'fold_change'. */
  outputMode?: 'fold_change' | 'log2_fold_change' | 'delta_ct' | 'delta_delta_ct';
}

export interface LivakWellCalculation {
  wellPosition: string;
  sampleName: string;
  targetName: string;
  ct: number;
  refMeanCt: number;
  deltaCt: number;
  calibratorMeanDeltaCt: number;
  deltaDeltaCt: number;
  foldChange: number;
  log2FoldChange: number;
}

export interface LivakDdCtResult {
  referenceGene: string;
  calibratorSample: string;
  efficiency: number;
  calculations: LivakWellCalculation[];
  /** One ready-to-plot ColumnTable per non-reference target gene (columns = samples). */
  perTargetTables: ColumnTable[];
  /** Unified 2-way GroupedTable (rows = target genes, groups = samples, subcolumns = replicates). */
  groupedTable: GroupedTable;
  warnings: string[];
}

export interface PlateImportResult {
  format: InstrumentFormat;
  metadata: Record<string, string>;
  reads?: ParsedPlateRead[];
  qpcr?: ParsedQuantStudioQpcr;
  tables: DataTable[];
  overflowWells: PlateOverflowWell[];
  warnings: string[];
}

/** Auto-detect plate reader or qPCR instrument export format from text content. */
export function detectInstrumentFormat(text: string): InstrumentFormat {
  const src = text.replace(/^\uFEFF/, '');
  if (/^\s*\[Results\]/m.test(src) || /QuantStudio/i.test(src) || /^\s*\[Amplification Data\]/m.test(src)) {
    return 'quantstudio_qpcr';
  }
  if (/^\s*##BLOCKS=/m.test(src) || /^\s*Plate:\t/m.test(src) || (/^\s*Plate:/m.test(src) && /^\s*~End\b/m.test(src))) {
    return 'softmax_pro';
  }
  if (
    /^\s*Read\s+\d+\s*:/im.test(src) ||
    /BioTek|\bGen5\b/i.test(src) ||
    (/^\s*Software\s+Version[\t,]/im.test(src) &&
      (/^\s*Procedure\s+Details\b/im.test(src) || /^\s*Protocol\s+File\s+Path\s*:/im.test(src)))
  ) {
    return 'biotek_gen5';
  }
  if (/Tecan|Magellan|i-control/i.test(src) || /^\s*<>\s*[\t,;]\s*1\b/m.test(src)) {
    return 'tecan_magellan';
  }
  return 'unknown';
}

const OVERFLOW_TOKEN_RE = /^(ovrflw|over|overflow|missed|\*{4,}|\?{3,})$/i;
const WELL_ROW_RE = /^[A-P]$/;
const WELL_COORD_RE = /^([A-P])0*(\d{1,2})$/i;

function cellToTrimmedString(val: XlsxCellValue | undefined): string {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

function cellToNumber(val: XlsxCellValue | undefined): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') return parseLocaleNumber(val.trim(), '.');
  return null;
}

/**
 * Reshape a list of `(wellId, rawToken)` entries (e.g. `A1`..`H12`) into a standard
 * row × column `ParsedPlateRead` matrix with automatic overflow/missed flagging.
 */
function reshapeWellPairsToPlateRead(
  name: string,
  wavelength: string | undefined,
  entries: ReadonlyArray<{ well: string; rawToken: string; numValue?: number | null }>,
  decimalSep: DecimalSeparator = '.',
): ParsedPlateRead | null {
  const rowSet = new Set<string>();
  const colSet = new Set<number>();
  const cellMap = new Map<string, { rawToken: string; numValue?: number | null }>();

  for (const e of entries) {
    const m = WELL_COORD_RE.exec(e.well.trim());
    if (!m) continue;
    const r = m[1].toUpperCase();
    const c = Number.parseInt(m[2], 10);
    if (!Number.isFinite(c) || c < 1 || c > 24) continue;
    rowSet.add(r);
    colSet.add(c);
    cellMap.set(`${r}:${c}`, { rawToken: e.rawToken, numValue: e.numValue });
  }

  if (rowSet.size === 0 || colSet.size === 0) return null;

  const rowLabels = [...rowSet].sort();
  const colNums = [...colSet].sort((a, b) => a - b);
  const colLabels = colNums.map(String);
  const matrix: CellValue[][] = [];
  const overflowWells: PlateOverflowWell[] = [];

  for (const rLabel of rowLabels) {
    const rowVals: CellValue[] = [];
    for (const cNum of colNums) {
      const cLabel = String(cNum);
      const item = cellMap.get(`${rLabel}:${cNum}`);
      if (!item) {
        rowVals.push(null);
        continue;
      }
      const rawTok = item.rawToken.trim();
      if (OVERFLOW_TOKEN_RE.test(rawTok)) {
        rowVals.push(null);
        overflowWells.push({
          readName: name,
          well: `${rLabel}${cLabel}`,
          rowLabel: rLabel,
          colLabel: cLabel,
          rawToken: rawTok,
        });
      } else if (typeof item.numValue === 'number' && Number.isFinite(item.numValue)) {
        rowVals.push(item.numValue);
      } else {
        rowVals.push(parseLocaleNumber(rawTok, decimalSep));
      }
    }
    matrix.push(rowVals);
  }

  return { name, wavelength, rowLabels, colLabels, matrix, overflowWells };
}

function plateReadToGroupedTable(
  read: ParsedPlateRead,
  tableId: string,
  now: string,
): GroupedTable {
  const exclusions: CellExclusion[] = [];
  const groups = read.colLabels.map((colLabel, cIdx) => {
    const gid = `col-${colLabel.replace(/[^a-zA-Z0-9_-]/g, '_') || cIdx + 1}`;
    const values: CellValue[] = read.rowLabels.map((_, rIdx) => read.matrix[rIdx]?.[cIdx] ?? null);
    return {
      id: gid,
      name: `Col ${colLabel}`,
      subcolumns: [values],
    };
  });

  // Record OVRFLW wells as non-destructive candidate exclusions
  let exIdx = 0;
  for (const ov of read.overflowWells) {
    const rIdx = read.rowLabels.indexOf(ov.rowLabel);
    const cIdx = read.colLabels.indexOf(ov.colLabel);
    if (rIdx >= 0 && cIdx >= 0) {
      exIdx++;
      exclusions.push({
        id: `plate-ovrflw-${tableId}-${exIdx}`,
        cellRef: { columnId: groups[cIdx].id, subcolumnIndex: 0, rowIndex: rIdx },
        active: true,
        source: 'manual',
        ruleDetail: `${ov.readName} ${ov.well}: ${ov.rawToken}`,
        reason: `Detector saturation (${ov.rawToken}) flagged automatically in well ${ov.well}`,
        timestamp: now,
      });
    }
  }

  return {
    id: tableId,
    name: read.name,
    kind: 'grouped',
    rowFactorName: 'Plate Row',
    columnFactorName: 'Plate Column',
    yTitle: read.wavelength ? `Signal (${read.wavelength})` : 'Signal',
    rowLabels: [...read.rowLabels],
    subcolumnFormat: 'replicates',
    subcolumnCount: 1,
    groups,
    exclusions,
    metadata: {
      plateRead: read.name,
      ...(read.wavelength ? { wavelength: read.wavelength } : {}),
      overflowCount: read.overflowWells.length,
    },
  };
}

// ---------------------------------------------------------------------------
// 1. BioTek Gen5 Parser (`Read N:wavelength` + `OVRFLW` flagging)
// ---------------------------------------------------------------------------

export function parseBiotekGen5(text: string, options: { now?: string } = {}): PlateImportResult {
  const now = options.now ?? new Date().toISOString();
  const delim = detectCsvDelimiter(text);
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const sampleRows = rawLines
    .filter((l) => l.trim() !== '')
    .slice(0, 120)
    .map((l) => parseRfc4180(l, delim)[0] ?? []);
  const decimalSep = detectDecimalSeparator(sampleRows, delim);
  const metadata: Record<string, string> = {};
  const reads: ParsedPlateRead[] = [];
  const allOverflows: PlateOverflowWell[] = [];
  const warnings: string[] = [];

  let i = 0;
  while (i < rawLines.length) {
    const line = rawLines[i].trim();
    if (!line) {
      i++;
      continue;
    }

    const readMatch = /^(Read\s+\d+\s*:\s*.*)$/i.exec(line);
    if (readMatch) {
      const readName = readMatch[1].trim();
      const wlMatch = /:\s*(.+)$/.exec(readName);
      const wavelength = wlMatch ? wlMatch[1].trim() : undefined;
      i++;

      // Skip blank lines before column header row
      while (i < rawLines.length && rawLines[i].trim() === '') i++;
      if (i >= rawLines.length) break;

      const headerCells = parseRfc4180(rawLines[i], delim)[0] ?? [];
      // First cell is empty/blank corner, remaining are plate columns 1..12/24
      const colLabels = headerCells
        .slice(1)
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
      i++;

      const rowLabels: string[] = [];
      const matrix: CellValue[][] = [];
      const overflowWells: PlateOverflowWell[] = [];

      while (i < rawLines.length) {
        const cur = rawLines[i];
        if (cur.trim() === '' || /^Read\s+\d+\s*:/i.test(cur.trim())) break;
        const cells = parseRfc4180(cur, delim)[0] ?? [];
        const rLabel = (cells[0] ?? '').trim();
        if (!WELL_ROW_RE.test(rLabel)) break;

        rowLabels.push(rLabel);
        const rowVals: CellValue[] = [];
        for (let c = 0; c < colLabels.length; c++) {
          const rawTok = (cells[c + 1] ?? '').trim();
          if (OVERFLOW_TOKEN_RE.test(rawTok)) {
            rowVals.push(null);
            const ov: PlateOverflowWell = {
              readName,
              well: `${rLabel}${colLabels[c]}`,
              rowLabel: rLabel,
              colLabel: colLabels[c],
              rawToken: rawTok,
            };
            overflowWells.push(ov);
            allOverflows.push(ov);
          } else {
            rowVals.push(parseLocaleNumber(rawTok, decimalSep));
          }
        }
        matrix.push(rowVals);
        i++;
      }

      if (overflowWells.length > 0) {
        warnings.push(
          `${readName}: detected ${overflowWells.length} overflow well(s): ${overflowWells.map((w) => w.well).join(', ')}`,
        );
      }
      reads.push({ name: readName, wavelength, rowLabels, colLabels, matrix, overflowWells });
      continue;
    }

    // Modern Agilent BioTek Gen5 default export: `Results` block followed by `\t1\t2...\t12`
    // and rows `A\t<vals...>\t<readName:wl>` with optional blank-col0 continuation sub-rows per plate row.
    if (/^Results$/i.test(line)) {
      i++;
      while (i < rawLines.length && rawLines[i].trim() === '') i++;
      if (i >= rawLines.length) break;

      const headerCells = parseRfc4180(rawLines[i], delim)[0] ?? [];
      const colLabels = headerCells
        .slice(1)
        .map((c) => c.trim())
        .filter((c) => /^\d{1,2}$/.test(c));
      if (colLabels.length >= 2) {
        i++;
        const readOrder: string[] = [];
        const byRead = new Map<
          string,
          {
            rowLabels: string[];
            matrix: CellValue[][];
            overflowWells: PlateOverflowWell[];
          }
        >();
        let currentRowLabel = '';

        while (i < rawLines.length) {
          const cur = rawLines[i];
          const curTrim = cur.trim();
          if (curTrim === '') {
            i++;
            continue;
          }
          if (/^(Read\s+\d+\s*:|Layout|Procedure\s+Details|Summary|Curve)/i.test(curTrim)) {
            break;
          }

          const cells = parseRfc4180(cur, delim)[0] ?? [];
          const firstCell = (cells[0] ?? '').trim();
          if (WELL_ROW_RE.test(firstCell)) {
            currentRowLabel = firstCell;
          } else if (firstCell !== '') {
            // Reached a non-plate section (e.g., standard curve summary table)
            break;
          }
          if (!currentRowLabel) {
            i++;
            continue;
          }

          const labelCell = (cells[colLabels.length + 1] ?? '').trim();
          const readName = labelCell || `Results Read ${reads.length + 1}`;
          // Check that this row actually carries at least one numeric or overflow token
          const dataSlice = cells.slice(1, 1 + colLabels.length);
          const hasAnySignal = dataSlice.some((tok) => {
            const t = tok.trim();
            return OVERFLOW_TOKEN_RE.test(t) || parseLocaleNumber(t, decimalSep) !== null;
          });
          if (!hasAnySignal) {
            i++;
            continue;
          }

          let bucket = byRead.get(readName);
          if (!bucket) {
            bucket = { rowLabels: [], matrix: [], overflowWells: [] };
            byRead.set(readName, bucket);
            readOrder.push(readName);
          }

          bucket.rowLabels.push(currentRowLabel);
          const rowVals: CellValue[] = [];
          for (let c = 0; c < colLabels.length; c++) {
            const rawTok = (cells[c + 1] ?? '').trim();
            if (OVERFLOW_TOKEN_RE.test(rawTok)) {
              rowVals.push(null);
              const ov: PlateOverflowWell = {
                readName,
                well: `${currentRowLabel}${colLabels[c]}`,
                rowLabel: currentRowLabel,
                colLabel: colLabels[c],
                rawToken: rawTok,
              };
              bucket.overflowWells.push(ov);
              allOverflows.push(ov);
            } else {
              rowVals.push(parseLocaleNumber(rawTok, '.'));
            }
          }
          bucket.matrix.push(rowVals);
          i++;
        }

        for (const rName of readOrder) {
          const b = byRead.get(rName)!;
          if (b.rowLabels.length === 0) continue;
          const wlMatch = /:([^:]+)$/.exec(rName);
          const wavelength = wlMatch ? wlMatch[1].trim() : undefined;
          if (b.overflowWells.length > 0) {
            warnings.push(
              `${rName}: detected ${b.overflowWells.length} overflow/missed well(s): ${b.overflowWells.map((w) => w.well).join(', ')}`,
            );
          }
          reads.push({
            name: rName,
            wavelength,
            rowLabels: b.rowLabels,
            colLabels,
            matrix: b.matrix,
            overflowWells: b.overflowWells,
          });
        }
        continue;
      }
    }

    // Metadata key-value line
    const parts = parseRfc4180(rawLines[i], delim)[0] ?? [];
    if (parts.length >= 2 && parts[0].trim() && parts[1].trim()) {
      metadata[parts[0].trim().replace(/:$/, '')] = parts[1].trim();
    }
    i++;
  }

  const tables: DataTable[] = reads.map((r, idx) =>
    plateReadToGroupedTable(r, `gen5-read-${idx + 1}`, now),
  );

  return {
    format: 'biotek_gen5',
    metadata,
    reads,
    tables,
    overflowWells: allOverflows,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 2. Molecular Devices SoftMax Pro Parser (`##BLOCKS=` / `~End`)
// ---------------------------------------------------------------------------

export function parseSoftMaxPro(text: string, options: { now?: string } = {}): PlateImportResult {
  const now = options.now ?? new Date().toISOString();
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const sampleRows = rawLines
    .filter((l) => l.trim() !== '')
    .slice(0, 120)
    .map((l) => l.split('\t'));
  const decimalSep = detectDecimalSeparator(sampleRows, '\t');
  const metadata: Record<string, string> = {};
  const reads: ParsedPlateRead[] = [];
  const allOverflows: PlateOverflowWell[] = [];
  const warnings: string[] = [];

  let i = 0;
  let blockIdx = 0;
  while (i < rawLines.length) {
    const trimmed = rawLines[i].trim();
    if (trimmed.startsWith('##BLOCKS=')) {
      metadata.blocks = trimmed.replace('##BLOCKS=', '').trim();
      i++;
      continue;
    }
    if (trimmed.startsWith('Plate:')) {
      blockIdx++;
      const plateMeta = rawLines[i].split('\t');
      const plateName = plateMeta[1]?.trim() || `Plate ${blockIdx}`;
      const isTimeFormat = plateMeta.some((tok) => /^TimeFormat$/i.test(tok.trim()));
      // Wavelength(s) commonly appear around token 10-16 in SoftMax Plate header (e.g. `450 ` or `260 280 340 `)
      const wlRawTok = plateMeta
        .slice(10, 17)
        .find((t) => /^\d{3}(\.\d+)?(?:\s+\d{3}(\.\d+)?)*$/.test(t.trim()));
      const wavelengths = wlRawTok
        ? wlRawTok
            .trim()
            .split(/\s+/)
            .map((w) => `${w} nm`)
        : [];
      const wavelength = wavelengths[0];
      i++;
      if (i >= rawLines.length) break;

      // Header row:
      // - PlateFormat: `\tTemperature(°C)\t1\t2\t3...`
      // - TimeFormat:  `\tTemperature(°C)\tA1\tA2\tA3...\tH12`
      const hdrCols = rawLines[i].split('\t');
      const firstWellIdx = hdrCols.findIndex((c) => WELL_COORD_RE.test(c.trim()));
      const firstNumColIdx = hdrCols.findIndex((c) => /^\d+$/.test(c.trim()));

      if ((isTimeFormat || firstWellIdx >= 0) && firstWellIdx >= 0) {
        // TimeFormat: each data row holds a full/partial plate across columns A1..H12
        const wellHeaders: Array<{ colIdx: number; well: string }> = [];
        for (let c = firstWellIdx; c < hdrCols.length; c++) {
          const tok = hdrCols[c].trim();
          if (WELL_COORD_RE.test(tok)) {
            wellHeaders.push({ colIdx: c, well: tok.toUpperCase() });
          }
        }
        i++;
        let rowInBlock = 0;
        while (i < rawLines.length) {
          const cur = rawLines[i];
          const curTrim = cur.trim();
          if (
            curTrim.startsWith('~End') ||
            curTrim.startsWith('Plate:') ||
            curTrim.startsWith('Group:') ||
            curTrim.startsWith('##') ||
            /^Original Filename:/i.test(curTrim)
          ) {
            break;
          }
          if (curTrim === '') {
            i++;
            continue;
          }
          const cells = cur.split('\t');
          // Stop cleanly if SoftMax emits a duplicate reduced/summary well-header row (`\t\tA1\tA2...`)
          const repeatedWellHeaders = cells.filter((c) => WELL_COORD_RE.test(c.trim())).length;
          if (repeatedWellHeaders >= 4) {
            // Skip remaining summary rows inside this block until `~End` or next `Plate:`
            while (i < rawLines.length) {
              const t = rawLines[i].trim();
              if (t.startsWith('~End') || t.startsWith('Plate:') || t.startsWith('Group:') || t.startsWith('##')) {
                break;
              }
              i++;
            }
            break;
          }

          const entries: Array<{ well: string; rawToken: string }> = [];
          let finiteSignals = 0;
          for (const wh of wellHeaders) {
            const rawTok = (cells[wh.colIdx] ?? '').trim();
            if (rawTok) {
              entries.push({ well: wh.well, rawToken: rawTok });
              if (OVERFLOW_TOKEN_RE.test(rawTok) || parseLocaleNumber(rawTok, decimalSep) !== null) {
                finiteSignals++;
              }
            }
          }

          if (finiteSignals > 0) {
            const rowWl = wavelengths[rowInBlock] ?? wavelength;
            const readLabel =
              wavelengths.length > 1 && rowWl
                ? `${plateName} (${rowWl})`
                : rowInBlock > 0
                  ? `${plateName} #${rowInBlock + 1}`
                  : plateName;
            const reshaped = reshapeWellPairsToPlateRead(readLabel, rowWl, entries, decimalSep);
            if (reshaped) {
              if (reshaped.overflowWells.length > 0) {
                allOverflows.push(...reshaped.overflowWells);
                warnings.push(
                  `${readLabel}: detected ${reshaped.overflowWells.length} overflow well(s): ${reshaped.overflowWells.map((w) => w.well).join(', ')}`,
                );
              }
              reads.push(reshaped);
            }
            rowInBlock++;
          }
          i++;
        }

        if (i < rawLines.length && rawLines[i].trim().startsWith('Plate:')) {
          warnings.push(`SoftMax Pro block "${plateName}" ended without ~End before next Plate: block.`);
          continue;
        }
        i++;
        continue;
      }

      // PlateFormat: `\tTemperature(°C)\t1\t2\t3...`
      const dataColStart = firstNumColIdx >= 0 ? firstNumColIdx : 1;
      const colLabels = hdrCols
        .slice(dataColStart)
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
      i++;

      const rowLabels: string[] = [];
      const matrix: CellValue[][] = [];
      const overflowWells: PlateOverflowWell[] = [];
      let rowNum = 0;

      while (i < rawLines.length) {
        const cur = rawLines[i];
        const curTrim = cur.trim();
        if (
          curTrim.startsWith('~End') ||
          curTrim.startsWith('Plate:') ||
          curTrim.startsWith('##') ||
          /^Original Filename:/i.test(curTrim)
        ) {
          break;
        }
        if (curTrim === '') {
          i++;
          continue;
        }
        const cells = cur.split('\t');
        // Stop cleanly if a non-data trailer row contains zero numeric or overflow tokens
        const dataSlice = cells.slice(dataColStart, dataColStart + colLabels.length);
        const hasSignal = dataSlice.some((tok) => {
          const t = tok.trim();
          return OVERFLOW_TOKEN_RE.test(t) || parseLocaleNumber(t, decimalSep) !== null;
        });
        if (!hasSignal && !cur.startsWith('\t')) {
          break;
        }
        const rLabel = String.fromCharCode(65 + rowNum); // A, B, C...
        rowLabels.push(rLabel);
        const rowVals: CellValue[] = [];
        for (let c = 0; c < colLabels.length; c++) {
          const rawTok = (cells[dataColStart + c] ?? '').trim();
          if (OVERFLOW_TOKEN_RE.test(rawTok)) {
            rowVals.push(null);
            const ov: PlateOverflowWell = {
              readName: plateName,
              well: `${rLabel}${colLabels[c]}`,
              rowLabel: rLabel,
              colLabel: colLabels[c],
              rawToken: rawTok,
            };
            overflowWells.push(ov);
            allOverflows.push(ov);
          } else {
            rowVals.push(parseLocaleNumber(rawTok, decimalSep));
          }
        }
        matrix.push(rowVals);
        rowNum++;
        i++;
      }

      if (overflowWells.length > 0) {
        warnings.push(
          `${plateName}: detected ${overflowWells.length} overflow well(s): ${overflowWells.map((w) => w.well).join(', ')}`,
        );
      }
      reads.push({ name: plateName, wavelength, rowLabels, colLabels, matrix, overflowWells });
      if (i < rawLines.length && rawLines[i].trim().startsWith('Plate:')) {
        warnings.push(`SoftMax Pro block "${plateName}" ended without ~End before next Plate: block.`);
        continue; // Do NOT increment past the next Plate: header!
      }
    }
    i++;
  }

  const tables: DataTable[] = reads.map((r, idx) =>
    plateReadToGroupedTable(r, `softmax-plate-${idx + 1}`, now),
  );

  return {
    format: 'softmax_pro',
    metadata,
    reads,
    tables,
    overflowWells: allOverflows,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 3. Tecan Magellan / i-control Parser (`<>` grid & kinetic tables)
// ---------------------------------------------------------------------------

export function parseTecanMagellan(text: string, options: { now?: string } = {}): PlateImportResult {
  const now = options.now ?? new Date().toISOString();
  const delim = detectCsvDelimiter(text);
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const sampleRows = rawLines
    .filter((l) => l.trim() !== '')
    .slice(0, 120)
    .map((l) => parseRfc4180(l, delim)[0] ?? []);
  const decimalSep = detectDecimalSeparator(sampleRows, delim);
  const metadata: Record<string, string> = {};
  const reads: ParsedPlateRead[] = [];
  const tables: DataTable[] = [];
  const allOverflows: PlateOverflowWell[] = [];
  const warnings: string[] = [];

  let i = 0;
  while (i < rawLines.length) {
    const line = rawLines[i].trim();
    if (!line) {
      i++;
      continue;
    }

    const cells = parseRfc4180(rawLines[i], delim)[0] ?? [];
    const firstCell = (cells[0] ?? '').trim();

    // Standard Tecan plate grid starts with `<>` followed by `1, 2, 3...`
    if (firstCell === '<>' || (firstCell === '' && /^\d+$/.test((cells[1] ?? '').trim()))) {
      const colLabels = cells
        .slice(1)
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
      i++;
      const rowLabels: string[] = [];
      const matrix: CellValue[][] = [];
      const overflowWells: PlateOverflowWell[] = [];
      const readName = metadata.Wavelength
        ? `Tecan Read (${metadata.Wavelength})`
        : `Tecan Plate ${reads.length + 1}`;

      while (i < rawLines.length) {
        const cur = rawLines[i];
        if (cur.trim() === '') break;
        const rCells = parseRfc4180(cur, delim)[0] ?? [];
        const rLabel = (rCells[0] ?? '').trim();
        if (!WELL_ROW_RE.test(rLabel)) break;
        rowLabels.push(rLabel);
        const rowVals: CellValue[] = [];
        for (let c = 0; c < colLabels.length; c++) {
          const rawTok = (rCells[c + 1] ?? '').trim();
          if (OVERFLOW_TOKEN_RE.test(rawTok)) {
            rowVals.push(null);
            const ov: PlateOverflowWell = {
              readName,
              well: `${rLabel}${colLabels[c]}`,
              rowLabel: rLabel,
              colLabel: colLabels[c],
              rawToken: rawTok,
            };
            overflowWells.push(ov);
            allOverflows.push(ov);
          } else {
            rowVals.push(parseLocaleNumber(rawTok, decimalSep));
          }
        }
        matrix.push(rowVals);
        i++;
      }

      const read: ParsedPlateRead = {
        name: readName,
        wavelength: metadata.Wavelength,
        rowLabels,
        colLabels,
        matrix,
        overflowWells,
      };
      reads.push(read);
      tables.push(plateReadToGroupedTable(read, `tecan-plate-${reads.length}`, now));
      continue;
    }

    // Kinetic cycle block (`Cycle Nr.` / `Time [s]`)
    if (/^Cycle\s+Nr/i.test(firstCell) || /^Time\s*\[/i.test(firstCell)) {
      const header = cells.map((c) => c.trim());
      i++;
      const xValues: CellValue[] = [];
      const seriesMap = header.slice(1).map((h, idx) => ({
        id: `well-${h.replace(/[^a-zA-Z0-9_-]/g, '_') || idx}`,
        name: h || `Well ${idx + 1}`,
        subcolumns: [[]] as CellValue[][],
      }));
      while (i < rawLines.length && rawLines[i].trim() !== '') {
        const rCells = parseRfc4180(rawLines[i], delim)[0] ?? [];
        const xVal = parseLocaleNumber(rCells[0], decimalSep);
        if (xVal === null) break;
        xValues.push(xVal);
        for (let s = 0; s < seriesMap.length; s++) {
          seriesMap[s].subcolumns[0].push(parseLocaleNumber(rCells[s + 1], decimalSep));
        }
        i++;
      }
      const xy: XYTable = {
        id: `tecan-kinetic-${tables.length + 1}`,
        name: 'Tecan Kinetic Read',
        kind: 'xy',
        xTitle: header[0],
        xFormat: 'numbers',
        xValues,
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: seriesMap,
        exclusions: [],
      };
      tables.push(xy);
      continue;
    }

    const kv = /^([^:]+):\s*(.+)$/.exec(line);
    if (kv) {
      metadata[kv[1].trim()] = kv[2].trim();
    }
    i++;
  }

  return {
    format: 'tecan_magellan',
    metadata,
    reads,
    tables,
    overflowWells: allOverflows,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 4. Thermo Fisher QuantStudio qPCR Parser + Livak ΔΔCt Builder
// ---------------------------------------------------------------------------

export function parseQuantStudioQpcr(text: string): ParsedQuantStudioQpcr {
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const metadata: Record<string, string> = {};
  const results: QuantStudioWellResult[] = [];
  const amplificationData: QuantStudioAmpPoint[] = [];
  const samplesSet = new Set<string>();
  const targetsSet = new Set<string>();
  const undeterminedWells: string[] = [];

  let section: 'header' | 'results' | 'amplification' | 'other' = 'header';
  let sectionHeaders: string[] = [];
  let sectionDelim: '\t' | ',' | ';' = '\t';
  let sectionDecSep: DecimalSeparator = '.';

  const findColIdx = (headers: string[], candidates: RegExp[]): number => {
    for (const re of candidates) {
      const idx = headers.findIndex((h) => re.test(h.trim()));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('*')) {
      const m = /^\*\s*([^=]+?)\s*=\s*(.*)$/.exec(trimmed);
      if (m) metadata[m[1].trim()] = m[2].trim();
      continue;
    }

    if (/^\[Results\]$/i.test(trimmed)) {
      section = 'results';
      sectionHeaders = [];
      continue;
    }
    if (/^\[Amplification Data\]$/i.test(trimmed)) {
      section = 'amplification';
      sectionHeaders = [];
      continue;
    }
    if (/^\[[^\]]+\]$/.test(trimmed)) {
      section = 'other';
      sectionHeaders = [];
      continue;
    }

    if (section === 'results') {
      if (sectionHeaders.length === 0) {
        sectionDelim = rawLine.includes('\t') ? '\t' : rawLine.includes(';') ? ';' : ',';
        sectionHeaders = (parseRfc4180(rawLine, sectionDelim)[0] ?? []).map((h) => h.trim());
        const peekRows: string[][] = [];
        for (let p = i + 1; p < rawLines.length && peekRows.length < 40; p++) {
          const pt = rawLines[p].trim();
          if (!pt) continue;
          if (/^\[[^\]]+\]$/.test(pt)) break;
          peekRows.push(parseRfc4180(rawLines[p], sectionDelim)[0] ?? []);
        }
        sectionDecSep = detectDecimalSeparator(peekRows, sectionDelim);
        continue;
      }
      const row = parseRfc4180(rawLine, sectionDelim)[0] ?? [];
      const wellIdx = findColIdx(sectionHeaders, [/^Well$/i]);
      const posIdx = findColIdx(sectionHeaders, [/^Well Position$/i, /^Well$/i]);
      const sampleIdx = findColIdx(sectionHeaders, [/^Sample Name$/i, /^Sample$/i]);
      const targetIdx = findColIdx(sectionHeaders, [/^Target Name$/i, /^Target$/i, /^Detector$/i]);
      const taskIdx = findColIdx(sectionHeaders, [/^Task$/i]);
      const repIdx = findColIdx(sectionHeaders, [/^Reporter$/i]);
      const ctIdx = findColIdx(sectionHeaders, [/^C[rR]?[tTqQ]$/i, /^C[rR]?[tTqQ]\s*Value$/i]);

      const well = wellIdx >= 0 ? (row[wellIdx] ?? '').trim() : '';
      const wellPosition = posIdx >= 0 ? (row[posIdx] ?? '').trim() : well;
      const sampleName = sampleIdx >= 0 ? (row[sampleIdx] ?? '').trim() : '';
      const targetName = targetIdx >= 0 ? (row[targetIdx] ?? '').trim() : '';
      if (!sampleName && !targetName) continue;

      const task = taskIdx >= 0 ? (row[taskIdx] ?? '').trim() : 'UNKNOWN';
      const reporter = repIdx >= 0 ? (row[repIdx] ?? '').trim() : undefined;
      const rawCt = ctIdx >= 0 ? (row[ctIdx] ?? '').trim() : '';
      const undetermined = /^undetermined$/i.test(rawCt) || rawCt === '';
      const ct = undetermined ? null : parseLocaleNumber(rawCt, sectionDecSep);

      if (undetermined && wellPosition) undeterminedWells.push(wellPosition);
      if (sampleName) samplesSet.add(sampleName);
      if (targetName) targetsSet.add(targetName);

      results.push({
        well,
        wellPosition,
        sampleName,
        targetName,
        task,
        reporter,
        ct,
        undetermined,
      });
    } else if (section === 'amplification') {
      if (sectionHeaders.length === 0) {
        sectionDelim = rawLine.includes('\t') ? '\t' : rawLine.includes(';') ? ';' : ',';
        sectionHeaders = (parseRfc4180(rawLine, sectionDelim)[0] ?? []).map((h) => h.trim());
        const peekRows: string[][] = [];
        for (let p = i + 1; p < rawLines.length && peekRows.length < 40; p++) {
          const pt = rawLines[p].trim();
          if (!pt) continue;
          if (/^\[[^\]]+\]$/.test(pt)) break;
          peekRows.push(parseRfc4180(rawLines[p], sectionDelim)[0] ?? []);
        }
        sectionDecSep = detectDecimalSeparator(peekRows, sectionDelim);
        continue;
      }
      const row = parseRfc4180(rawLine, sectionDelim)[0] ?? [];
      const wellIdx = findColIdx(sectionHeaders, [/^Well$/i, /^Well Position$/i]);
      const cycIdx = findColIdx(sectionHeaders, [/^Cycle$/i]);
      const targetIdx = findColIdx(sectionHeaders, [/^Target Name$/i, /^Target$/i]);
      const rnIdx = findColIdx(sectionHeaders, [/^Rn$/i]);
      const drnIdx = findColIdx(sectionHeaders, [/^Delta Rn$/i, /^ΔRn$/i]);

      const cycle = cycIdx >= 0 ? parseLocaleNumber(row[cycIdx], sectionDecSep) : null;
      if (cycle === null) continue;
      amplificationData.push({
        well: wellIdx >= 0 ? (row[wellIdx] ?? '').trim() : '',
        cycle,
        targetName: targetIdx >= 0 ? (row[targetIdx] ?? '').trim() : '',
        rn: rnIdx >= 0 ? parseLocaleNumber(row[rnIdx], sectionDecSep) : null,
        deltaRn: drnIdx >= 0 ? parseLocaleNumber(row[drnIdx], sectionDecSep) : null,
      });
    }
  }

  return {
    metadata,
    results,
    amplificationData,
    samples: [...samplesSet],
    targets: [...targetsSet],
    undeterminedWells,
  };
}

/**
 * Compute Livak & Schmittgen (2001) ΔΔCt relative expression (`E^(-ΔΔCt)`)
 * from parsed QuantStudio qPCR results and output ready-to-plot SigCurve tables.
 */
export function computeLivakDdCt(
  qpcr: ParsedQuantStudioQpcr,
  options: LivakDdCtOptions,
): LivakDdCtResult {
  const efficiency = options.efficiency ?? 2.0;
  if (!Number.isFinite(efficiency) || efficiency <= 0) {
    throw new Error(
      `Invalid PCR amplification efficiency (${efficiency}): must be a finite positive number (e.g. 2.0 for 100% efficiency).`,
    );
  }
  const excludeNtc = options.excludeNtc !== false;
  const outputMode = options.outputMode ?? 'fold_change';
  const warnings: string[] = [];

  const validRows = qpcr.results.filter((r) => {
    if (r.ct === null || !Number.isFinite(r.ct)) return false;
    if (excludeNtc && (r.task.toUpperCase() === 'NTC' || r.sampleName.toUpperCase() === 'NTC')) {
      return false;
    }
    return true;
  });

  // 1. Compute reference gene mean Ct per sample
  const refBySample = new Map<string, number[]>();
  for (const r of validRows) {
    if (r.targetName === options.referenceGene) {
      const list = refBySample.get(r.sampleName) ?? [];
      list.push(r.ct!);
      refBySample.set(r.sampleName, list);
    }
  }

  const refMeanBySample = new Map<string, number>();
  for (const [sample, cts] of refBySample.entries()) {
    refMeanBySample.set(sample, cts.reduce((a, b) => a + b, 0) / cts.length);
  }
  if (!refMeanBySample.has(options.calibratorSample)) {
    warnings.push(
      `Reference gene "${options.referenceGene}" has no valid Ct in calibrator sample "${options.calibratorSample}".`,
    );
  }

  // 2. Compute calibrator mean ΔCt per non-reference target gene
  const targetGenes = qpcr.targets.filter((t) => t !== options.referenceGene);
  const calMeanDeltaCtByTarget = new Map<string, number>();
  for (const target of targetGenes) {
    const calRefMean = refMeanBySample.get(options.calibratorSample);
    if (calRefMean === undefined) continue;
    const calTargetRows = validRows.filter(
      (r) => r.targetName === target && r.sampleName === options.calibratorSample,
    );
    if (calTargetRows.length === 0) {
      warnings.push(`Target "${target}" has no observations in calibrator "${options.calibratorSample}".`);
      continue;
    }
    const dCts = calTargetRows.map((r) => r.ct! - calRefMean);
    calMeanDeltaCtByTarget.set(target, dCts.reduce((a, b) => a + b, 0) / dCts.length);
  }

  // 3. Calculate per-well ΔCt, ΔΔCt, and Fold Change
  const calculations: LivakWellCalculation[] = [];
  for (const r of validRows) {
    if (r.targetName === options.referenceGene) continue;
    const refMeanCt = refMeanBySample.get(r.sampleName);
    const calMeanDeltaCt = calMeanDeltaCtByTarget.get(r.targetName);
    if (refMeanCt === undefined || calMeanDeltaCt === undefined) continue;
    const deltaCt = r.ct! - refMeanCt;
    const deltaDeltaCt = deltaCt - calMeanDeltaCt;
    const foldChange = Math.pow(efficiency, -deltaDeltaCt);
    const log2FoldChange = Math.log2(foldChange);
    calculations.push({
      wellPosition: r.wellPosition,
      sampleName: r.sampleName,
      targetName: r.targetName,
      ct: r.ct!,
      refMeanCt,
      deltaCt,
      calibratorMeanDeltaCt: calMeanDeltaCt,
      deltaDeltaCt,
      foldChange,
      log2FoldChange,
    });
  }

  const pickVal = (c: LivakWellCalculation): number => {
    if (outputMode === 'log2_fold_change') return c.log2FoldChange;
    if (outputMode === 'delta_ct') return c.deltaCt;
    if (outputMode === 'delta_delta_ct') return c.deltaDeltaCt;
    return c.foldChange;
  };

  const effBaseLabel = Math.abs(efficiency - 2.0) < 1e-9 ? '2' : String(Number(efficiency.toFixed(3)));
  const yTitle =
    outputMode === 'log2_fold_change'
      ? 'Log₂ Fold Change'
      : outputMode === 'delta_ct'
        ? 'ΔCt'
        : outputMode === 'delta_delta_ct'
          ? 'ΔΔCt'
          : `Relative Expression (${effBaseLabel}⁻ΔΔCt)`;

  const sampleList = qpcr.samples.filter(
    (s) => !excludeNtc || s.toUpperCase() !== 'NTC',
  );

  // Per-target ColumnTables
  const perTargetTables: ColumnTable[] = targetGenes.map((target) => ({
    id: `qpcr-${target.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    name: `${target} Relative Expression (ref: ${options.referenceGene})`,
    kind: 'column',
    yTitle,
    columns: sampleList.map((sample, si) => ({
      id: `samp-${si}-${sample.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name: sample,
      values: calculations
        .filter((c) => c.targetName === target && c.sampleName === sample)
        .map(pickVal),
    })),
    exclusions: [],
    metadata: {
      targetGene: target,
      referenceGene: options.referenceGene,
      calibratorSample: options.calibratorSample,
      efficiency,
    },
  }));

  // Unified 2-way GroupedTable (rows = targets, groups = samples, subcolumns = replicates)
  let maxRep = 1;
  for (const target of targetGenes) {
    for (const sample of sampleList) {
      const cnt = calculations.filter((c) => c.targetName === target && c.sampleName === sample).length;
      if (cnt > maxRep) maxRep = cnt;
    }
  }

  const groupedTable: GroupedTable = {
    id: 'qpcr-ddct-grouped',
    name: `qPCR ΔΔCt Summary (ref: ${options.referenceGene}, cal: ${options.calibratorSample})`,
    kind: 'grouped',
    rowFactorName: 'Target Gene',
    columnFactorName: 'Sample',
    yTitle,
    rowLabels: [...targetGenes],
    subcolumnFormat: 'replicates',
    subcolumnCount: maxRep,
    groups: sampleList.map((sample, si) => {
      const subcolumns: CellValue[][] = Array.from({ length: maxRep }, () => []);
      for (const target of targetGenes) {
        const vals = calculations
          .filter((c) => c.targetName === target && c.sampleName === sample)
          .map(pickVal);
        for (let rep = 0; rep < maxRep; rep++) {
          subcolumns[rep].push(vals[rep] ?? null);
        }
      }
      return {
        id: `samp-${si}-${sample.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        name: sample,
        subcolumns,
      };
    }),
    exclusions: [],
    metadata: {
      referenceGene: options.referenceGene,
      calibratorSample: options.calibratorSample,
      efficiency,
    },
  };

  return {
    referenceGene: options.referenceGene,
    calibratorSample: options.calibratorSample,
    efficiency,
    calculations,
    perTargetTables,
    groupedTable,
    warnings,
  };
}

/**
 * Unified auto-detecting plate reader & qPCR importer.
 */
export function importPlateOrQpcr(
  text: string,
  options: {
    format?: InstrumentFormat;
    qpcrDdCt?: LivakDdCtOptions;
    now?: string;
  } = {},
): PlateImportResult {
  const format = options.format ?? detectInstrumentFormat(text);
  switch (format) {
    case 'biotek_gen5':
      return parseBiotekGen5(text, { now: options.now });
    case 'softmax_pro':
      return parseSoftMaxPro(text, { now: options.now });
    case 'tecan_magellan':
      return parseTecanMagellan(text, { now: options.now });
    case 'quantstudio_qpcr': {
      const qpcr = parseQuantStudioQpcr(text);
      const warnings: string[] = [];
      if (qpcr.undeterminedWells.length > 0) {
        warnings.push(
          `QuantStudio export contains ${qpcr.undeterminedWells.length} Undetermined well(s): ${qpcr.undeterminedWells.join(', ')}`,
        );
      }
      const tables: DataTable[] = [];
      if (options.qpcrDdCt) {
        const ddct = computeLivakDdCt(qpcr, options.qpcrDdCt);
        warnings.push(...ddct.warnings);
        tables.push(ddct.groupedTable, ...ddct.perTargetTables);
      } else {
        // Raw Ct GroupedTable (rows = targets, groups = samples)
        const activeSamples = qpcr.samples.filter((s) => s.toUpperCase() !== 'NTC');
        let maxRep = 1;
        for (const t of qpcr.targets) {
          for (const s of activeSamples) {
            const c = qpcr.results.filter((r) => r.targetName === t && r.sampleName === s).length;
            if (c > maxRep) maxRep = c;
          }
        }
        const rawCtTable: GroupedTable = {
          id: 'quantstudio-raw-ct',
          name: qpcr.metadata['Experiment Name'] || 'QuantStudio Raw Ct',
          kind: 'grouped',
          rowFactorName: 'Target Gene',
          columnFactorName: 'Sample',
          yTitle: 'Ct',
          rowLabels: [...qpcr.targets],
          subcolumnFormat: 'replicates',
          subcolumnCount: maxRep,
          groups: activeSamples.map((sample, si) => {
            const subcolumns: CellValue[][] = Array.from({ length: maxRep }, () => []);
            for (const target of qpcr.targets) {
              const vals = qpcr.results
                .filter((r) => r.targetName === target && r.sampleName === sample)
                .map((r) => r.ct);
              for (let rep = 0; rep < maxRep; rep++) {
                subcolumns[rep].push(vals[rep] ?? null);
              }
            }
            return {
              id: `qs-samp-${si}`,
              name: sample,
              subcolumns,
            };
          }),
          exclusions: [],
        };
        tables.push(rawCtTable);
      }
      return {
        format: 'quantstudio_qpcr',
        metadata: qpcr.metadata,
        qpcr,
        tables,
        overflowWells: [],
        warnings,
      };
    }
    default:
      return {
        format: 'unknown',
        metadata: {},
        tables: [],
        overflowWells: [],
        warnings: ['Unable to recognize plate reader or qPCR format; try CSV/TSV or XLSX import.'],
      };
  }
}

// ---------------------------------------------------------------------------
// 5. Native OOXML `.xlsx` Detection & Parsing for QuantStudio & Tecan
// ---------------------------------------------------------------------------

export interface XlsxInstrumentDetection {
  matched: boolean;
  confidence: number;
  summary: string;
}

function findQuantStudioResultsSheet(wb: ReturnType<typeof readXlsxWorkbook>): {
  sheetName: string;
  headerRowIdx: number;
  headers: string[];
  hasVendorCue: boolean;
  metadata: Record<string, string>;
} | null {
  // Prefer sheet explicitly named "Results", then scan others
  const ordered = [
    ...wb.sheets.filter((s) => /^results$/i.test(s.name.trim())),
    ...wb.sheets.filter((s) => !/^results$/i.test(s.name.trim())),
  ];

  for (const sheet of ordered) {
    const metadata: Record<string, string> = {};
    let hasVendorCue = false;
    const scanLimit = Math.min(sheet.rows.length, 80);

    for (let r = 0; r < scanLimit; r++) {
      const row = sheet.rows[r] ?? [];
      const trimmed = row.map(cellToTrimmedString);
      const nonEmpty = trimmed.filter(Boolean);
      if (nonEmpty.length === 0) continue;

      if (nonEmpty.some((c) => /QuantStudio|StepOne|ViiA\s*7|7500\s*Fast|Applied\s*Biosystems/i.test(c))) {
        hasVendorCue = true;
      }

      const hasSample = trimmed.some((h) => /^Sample(?:\s*Name)?$/i.test(h));
      const hasTarget = trimmed.some((h) => /^Target(?:\s*Name)?$/i.test(h));
      const hasCt = trimmed.some((h) => /^C[rR]?[tTqQ](?:\s*Value)?$/i.test(h));
      const hasWell = trimmed.some((h) => /^Well(?:\s*Position)?$/i.test(h));
      const hasQpcrCompanion = trimmed.some((h) =>
        /^(?:Task|Reporter|Quencher|Quantity|C[rR]?[tTqQ]\s*(?:Mean|SD|Threshold)|Omit|Amp\s*Status)$/i.test(h),
      );
      const hasAuxSheet = wb.sheets.some((s) =>
        /^(?:amplification\s+data|sample\s+setup|multicomponent\s+data)$/i.test(s.name.trim()),
      );

      if (hasSample && hasTarget && hasCt && (hasWell || hasVendorCue || hasQpcrCompanion || hasAuxSheet)) {
        return {
          sheetName: sheet.name,
          headerRowIdx: r,
          headers: trimmed,
          hasVendorCue,
          metadata,
        };
      }

      if (trimmed[0] && trimmed[1] && trimmed[0].length < 60) {
        metadata[trimmed[0].replace(/:$/, '')] = trimmed[1];
      }
    }
  }

  return null;
}

/** Detect native Thermo Fisher QuantStudio `.xlsx` multi-sheet workbooks (`Results` / `Amplification Data`). */
export function detectQuantStudioXlsx(bytes: Uint8Array, filename?: string): XlsxInstrumentDetection {
  try {
    const wb = readXlsxWorkbook(bytes);
    const hit = findQuantStudioResultsSheet(wb);
    if (!hit) return { matched: false, confidence: 0, summary: '' };

    const hasAmpSheet = wb.sheets.some((s) => /^amplification\s+data$/i.test(s.name.trim()));
    const hasSetupSheet = wb.sheets.some((s) => /^sample\s+setup$/i.test(s.name.trim()));
    const filenameCue = filename ? /quantstudio|qs\d|qpcr/i.test(filename) : false;

    let confidence = 0.92;
    if (hit.hasVendorCue || hasAmpSheet || hasSetupSheet) confidence = 0.97;
    if (hit.hasVendorCue && (hasAmpSheet || filenameCue)) confidence = 0.99;

    return {
      matched: true,
      confidence,
      summary: 'QuantStudio qPCR Excel (.xlsx) export (Livak 2⁻ΔΔCt ready)',
    };
  } catch {
    return { matched: false, confidence: 0, summary: '' };
  }
}

/** Parse a native Thermo Fisher QuantStudio `.xlsx` export into `ParsedQuantStudioQpcr`. */
export function parseQuantStudioXlsx(bytes: Uint8Array): ParsedQuantStudioQpcr {
  const wb = readXlsxWorkbook(bytes);
  const hit = findQuantStudioResultsSheet(wb);
  if (!hit) {
    throw new Error('QuantStudio XLSX workbook contained no readable Results sheet.');
  }

  const sheet = wb.sheets.find((s) => s.name === hit.sheetName)!;
  const headers = hit.headers;
  const findColIdx = (candidates: RegExp[]): number => {
    for (const re of candidates) {
      const idx = headers.findIndex((h) => re.test(h));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const wellIdx = findColIdx([/^Well$/i]);
  const posIdx = findColIdx([/^Well\s*Position$/i, /^Well$/i]);
  const omitIdx = findColIdx([/^Omit$/i]);
  const sampleIdx = findColIdx([/^Sample\s*Name$/i, /^Sample$/i]);
  const targetIdx = findColIdx([/^Target\s*Name$/i, /^Target$/i, /^Detector$/i]);
  const taskIdx = findColIdx([/^Task$/i]);
  const repIdx = findColIdx([/^Reporter$/i]);
  const ctIdx = findColIdx([/^C[rR]?[tTqQ]$/i, /^C[rR]?[tTqQ]\s*Value$/i]);

  const results: QuantStudioWellResult[] = [];
  const samplesSet = new Set<string>();
  const targetsSet = new Set<string>();
  const undeterminedWells: string[] = [];

  for (let r = hit.headerRowIdx + 1; r < sheet.rows.length; r++) {
    const row = sheet.rows[r] ?? [];
    const sampleName = sampleIdx >= 0 ? cellToTrimmedString(row[sampleIdx]) : '';
    const targetName = targetIdx >= 0 ? cellToTrimmedString(row[targetIdx]) : '';
    if (!sampleName && !targetName) continue;

    const rawWell = wellIdx >= 0 ? cellToTrimmedString(row[wellIdx]) : '';
    const well = /^\d+\.0+$/.test(rawWell) ? rawWell.replace(/\.0+$/, '') : rawWell;
    const wellPosition = posIdx >= 0 ? cellToTrimmedString(row[posIdx]) || well : well;
    const task = taskIdx >= 0 ? cellToTrimmedString(row[taskIdx]) || 'UNKNOWN' : 'UNKNOWN';
    const reporter = repIdx >= 0 ? cellToTrimmedString(row[repIdx]) || undefined : undefined;
    const omitStr = omitIdx >= 0 ? cellToTrimmedString(row[omitIdx]).toLowerCase() : '';
    const isOmitted = omitStr === 'true' || omitStr === '1' || omitStr === 'yes';

    const rawCtCell = ctIdx >= 0 ? row[ctIdx] : null;
    const rawCtStr = cellToTrimmedString(rawCtCell);
    const numCt = isOmitted || /^undetermined$/i.test(rawCtStr) || rawCtStr === ''
      ? null
      : cellToNumber(rawCtCell);
    const undetermined = numCt === null;

    if (undetermined && wellPosition) undeterminedWells.push(wellPosition);
    if (sampleName) samplesSet.add(sampleName);
    if (targetName) targetsSet.add(targetName);

    results.push({
      well,
      wellPosition,
      sampleName,
      targetName,
      task,
      reporter,
      ct: numCt,
      undetermined,
    });
  }

  return {
    metadata: hit.metadata,
    results,
    amplificationData: [],
    samples: [...samplesSet],
    targets: [...targetsSet],
    undeterminedWells,
  };
}

/** Detect native Tecan Magellan / i-control / SparkControl `.xlsx` exports. */
export function detectTecanXlsx(bytes: Uint8Array, filename?: string): XlsxInstrumentDetection {
  try {
    const wb = readXlsxWorkbook(bytes);
    if (wb.sheets.length === 0) return { matched: false, confidence: 0, summary: '' };

    // Never steal Seahorse Wave or QuantStudio `.xlsx` workbooks
    const sheetNames = wb.sheets.map((s) => s.name.trim());
    if (
      sheetNames.some((n) => /^Assay Configuration$/i.test(n)) ||
      (sheetNames.some((n) => /^Rate$/i.test(n)) && sheetNames.some((n) => /^Normalized Rate$/i.test(n))) ||
      (sheetNames.some((n) => /^Results$/i.test(n)) && sheetNames.some((n) => /^Amplification Data$/i.test(n)))
    ) {
      return { matched: false, confidence: 0, summary: '' };
    }

    const hasMagellanSheet = sheetNames.some((n) => /\bmagellan\b/i.test(n));
    let hasVendorMeta = false;
    let hasCornerGrid = false;
    let hasCycleTable = false;
    let hasWellPositions = false;

    for (const sheet of wb.sheets.slice(0, 3)) {
      const scanLimit = Math.min(sheet.rows.length, 60);
      for (let r = 0; r < scanLimit; r++) {
        const row = (sheet.rows[r] ?? []).map(cellToTrimmedString);
        const joined = row.join(' ');
        if (/\b(Tecan|Magellan|i-control|SparkControl)\b/i.test(joined) || /\bDevice:\s*(Spark|infinite)\b/i.test(joined)) {
          hasVendorMeta = true;
        }
        if (row[0] === '<>' && /^\d+$/.test(row[1] ?? '')) {
          hasCornerGrid = true;
        }
        if (/^Cycle\s+Nr\.?$/i.test(row[0] ?? '') && row.some((c) => /^Time\s*\[/i.test(c) || WELL_COORD_RE.test(c))) {
          hasCycleTable = true;
        }
        if (row.some((c) => /^Well\s*positions?$/i.test(c))) {
          hasWellPositions = true;
        }
      }
    }

    const hasStructuralPlateData = hasCornerGrid || hasCycleTable || hasWellPositions;
    if (!hasStructuralPlateData) {
      return { matched: false, confidence: 0, summary: '' };
    }
    if (!hasMagellanSheet && !hasVendorMeta && !hasCornerGrid) {
      return { matched: false, confidence: 0, summary: '' };
    }

    const filenameCue = filename ? /tecan|magellan|icontrol|infinite|spark/i.test(filename) : false;
    let confidence = 0.91;
    if (hasMagellanSheet && hasWellPositions) confidence = 0.97;
    if (hasVendorMeta && (hasCornerGrid || hasCycleTable || hasWellPositions)) confidence = 0.98;
    if (filenameCue) confidence = Math.min(0.99, confidence + 0.01);

    return {
      matched: true,
      confidence,
      summary: 'Tecan Magellan / i-control / SparkControl Excel (.xlsx) export',
    };
  } catch {
    return { matched: false, confidence: 0, summary: '' };
  }
}

/**
 * Parse a native Tecan Magellan / i-control / SparkControl `.xlsx` workbook.
 * Handles:
 * 1. Magellan well-position list tables (`Well positions`, `Label1`, `Raw data`, ...)
 * 2. i-control kinetic cycle tables (`Cycle Nr.`, `Time [s]`, `Temp. [°C]`, `A1..H12`)
 * 3. SparkControl / Magellan `<>` 96/384-well plate matrices (single or multi-sheet/cycle)
 */
export function parseTecanXlsx(
  bytes: Uint8Array,
  options: { now?: string } = {},
): PlateImportResult {
  const now = options.now ?? new Date().toISOString();
  const wb = readXlsxWorkbook(bytes);
  const metadata: Record<string, string> = {};
  const reads: ParsedPlateRead[] = [];
  const tables: DataTable[] = [];
  const allOverflows: PlateOverflowWell[] = [];
  const warnings: string[] = [];

  for (const sheet of wb.sheets) {
    const rows = sheet.rows;
    if (rows.length === 0) continue;

    // Extract sheet-level metadata from leading rows
    let sheetWavelength: string | undefined;
    let sheetReadLabel: string | undefined;
    for (let r = 0; r < Math.min(rows.length, 45); r++) {
      const cells = (rows[r] ?? []).map(cellToTrimmedString);
      const c0 = cells[0] ?? '';
      if (!c0) continue;
      const nonEmptyRest = cells.slice(1).filter(Boolean);
      const val = nonEmptyRest[0] ?? '';
      const colonMatch = /^([^:]+):\s*(.+)$/.exec(c0);
      if (colonMatch) {
        const k = colonMatch[1].trim();
        const v = colonMatch[2].trim();
        if (!metadata[k]) metadata[k] = v;
      } else if (val && c0.length < 45) {
        const k = c0.replace(/:$/, '').trim();
        if (!metadata[k]) metadata[k] = val;
        if (/wavelength/i.test(k) && /^\d{3}(\.\d+)?$/.test(val)) {
          sheetWavelength = `${val} nm`;
        }
        if (/^Name$/i.test(k) && val) {
          sheetReadLabel = val;
        }
      }
    }

    // Mode 1: Magellan Well-Position Column Table (`Well positions` + numeric data columns)
    let handledSheet = false;
    for (let r = 0; r < Math.min(rows.length, 25); r++) {
      const hdr = (rows[r] ?? []).map(cellToTrimmedString);
      const wellColIdx = hdr.findIndex((h) => /^Well\s*positions?$/i.test(h));
      if (wellColIdx < 0) continue;

      // Scan rows below header to collect well rows
      const wellRowIndices: number[] = [];
      for (let dr = r + 1; dr < rows.length; dr++) {
        const wellTok = cellToTrimmedString(rows[dr]?.[wellColIdx]);
        if (WELL_COORD_RE.test(wellTok)) {
          wellRowIndices.push(dr);
        }
      }
      if (wellRowIndices.length === 0) continue;

      // Identify every non-well column that carries numeric or overflow values
      for (let c = 0; c < hdr.length; c++) {
        if (c === wellColIdx) continue;
        const colName = hdr[c] || `Read ${c + 1}`;
        if (/^plate$/i.test(colName)) continue;

        const entries: Array<{ well: string; rawToken: string; numValue?: number | null }> = [];
        let finiteCount = 0;
        for (const dr of wellRowIndices) {
          const well = cellToTrimmedString(rows[dr]?.[wellColIdx]).toUpperCase();
          const cell = rows[dr]?.[c];
          const rawToken = cellToTrimmedString(cell);
          const numValue = cellToNumber(cell);
          if (numValue !== null) finiteCount++;
          entries.push({ well, rawToken, numValue });
        }
        if (finiteCount === 0) continue;

        const readName =
          wb.sheets.length > 1 ? `${sheet.name} — ${colName}` : colName;
        const parsedRead = reshapeWellPairsToPlateRead(readName, sheetWavelength, entries);
        if (parsedRead) {
          if (parsedRead.overflowWells.length > 0) {
            allOverflows.push(...parsedRead.overflowWells);
            warnings.push(
              `${readName}: detected ${parsedRead.overflowWells.length} overflow well(s): ${parsedRead.overflowWells.map((w) => w.well).join(', ')}`,
            );
          }
          reads.push(parsedRead);
          tables.push(plateReadToGroupedTable(parsedRead, `tecan-plate-${reads.length}`, now));
        }
      }
      handledSheet = reads.length > 0;
      if (handledSheet) break;
    }
    if (handledSheet) continue;

    // Mode 2: i-control Kinetic Cycle Table (`Cycle Nr.` + `Time [s]` + `A1..H12`)
    for (let r = 0; r < Math.min(rows.length, 60); r++) {
      const hdr = (rows[r] ?? []).map(cellToTrimmedString);
      if (!/^Cycle\s+Nr\.?$/i.test(hdr[0] ?? '')) continue;
      const wellCols: Array<{ colIdx: number; label: string }> = [];
      let timeColIdx = -1;
      let timeUnit = 's';
      for (let c = 1; c < hdr.length; c++) {
        const h = hdr[c];
        if (!h) continue;
        if (/^Time\b/i.test(h)) {
          timeColIdx = c;
          if (/\[min\]/i.test(h)) timeUnit = 'min';
          else if (/\[h/i.test(h)) timeUnit = 'h';
          continue;
        }
        if (/^Temp/i.test(h)) continue;
        wellCols.push({ colIdx: c, label: h });
      }
      if (wellCols.length < 1) continue;

      const xIdx = timeColIdx >= 0 ? timeColIdx : 0;
      const rawX: number[] = [];
      const colData: CellValue[][] = wellCols.map(() => []);

      for (let dr = r + 1; dr < rows.length; dr++) {
        const row = rows[dr] ?? [];
        const xv = cellToNumber(row[xIdx]);
        if (xv === null) {
          if (rawX.length > 0) break;
          continue;
        }
        rawX.push(xv);
        for (let w = 0; w < wellCols.length; w++) {
          colData[w].push(cellToNumber(row[wellCols[w].colIdx]));
        }
      }

      if (rawX.length < 2) continue;

      // Convert seconds to hours when run spans >= 3600s for publication-ready X-axis ticks
      const maxX = Math.max(...rawX);
      let xTitle = timeColIdx >= 0 ? hdr[timeColIdx] : 'Cycle Nr.';
      const xValues: CellValue[] =
        timeColIdx >= 0 && timeUnit === 's' && maxX >= 3600
          ? ((xTitle = 'Time (h)'), rawX.map((v) => v / 3600))
          : rawX;

      // Filter out completely empty well columns
      const activeWells = wellCols
        .map((wc, idx) => ({ ...wc, values: colData[idx] }))
        .filter((w) => w.values.some((v) => v !== null));
      if (activeWells.length === 0) continue;

      // When >12 unlabeled plate wells (`A1..H12`) are present, group by plate row (`Row A`..`Row H`)
      // as replicate subcolumns so 100% of measurements are preserved and plots stay crisp & legible.
      const allWellCoords = activeWells.every((w) => WELL_COORD_RE.test(w.label));
      let series: XYTable['series'];
      let subcolumnCount = 1;

      if (activeWells.length > 12 && allWellCoords) {
        const rowBuckets = new Map<string, Array<{ label: string; values: CellValue[] }>>();
        for (const w of activeWells) {
          const rowLetter = WELL_COORD_RE.exec(w.label)![1].toUpperCase();
          const list = rowBuckets.get(rowLetter) ?? [];
          list.push({ label: w.label, values: w.values });
          rowBuckets.set(rowLetter, list);
        }
        const sortedRowKeys = [...rowBuckets.keys()].sort();
        subcolumnCount = Math.max(1, ...sortedRowKeys.map((k) => rowBuckets.get(k)!.length));
        series = sortedRowKeys.map((rowLetter) => {
          const members = rowBuckets.get(rowLetter)!;
          const subcolumns: CellValue[][] = Array.from({ length: subcolumnCount }, (_, sIdx) =>
            members[sIdx] ? members[sIdx].values : Array.from({ length: xValues.length }, () => null),
          );
          return {
            id: `row-${rowLetter.toLowerCase()}`,
            name: `Row ${rowLetter}`,
            subcolumns,
          };
        });
      } else {
        series = activeWells.map((w, idx) => ({
          id: `well-${w.label.replace(/[^a-zA-Z0-9_-]/g, '_') || idx}`,
          name: w.label,
          subcolumns: [w.values],
        }));
      }

      const xy: XYTable = {
        id: `tecan-kinetic-${tables.length + 1}`,
        name: sheetWavelength
          ? `Tecan Kinetic (${sheetWavelength})`
          : `Tecan Kinetic — ${sheet.name}`,
        kind: 'xy',
        xTitle,
        xFormat: 'numbers',
        xValues,
        subcolumnFormat: 'replicates',
        subcolumnCount,
        series,
        exclusions: [],
        metadata: {
          sheet: sheet.name,
          ...(sheetWavelength ? { wavelength: sheetWavelength } : {}),
        },
      };
      tables.push(xy);
      handledSheet = true;
      break;
    }
    if (handledSheet) continue;

    // Mode 3: SparkControl / Magellan `<>` Plate Matrix blocks (1+ per sheet)
    let cycleInSheet = 0;
    let r = 0;
    while (r < rows.length) {
      const cells = (rows[r] ?? []).map(cellToTrimmedString);
      if (cells[0] === '<>' && /^\d+$/.test(cells[1] ?? '')) {
        cycleInSheet++;
        const colLabels = cells.slice(1).filter((c) => /^\d{1,2}$/.test(c));
        r++;
        const rowLabels: string[] = [];
        const matrix: CellValue[][] = [];
        const overflowWells: PlateOverflowWell[] = [];
        const readLabelBase = sheetReadLabel
          ? `${sheet.name} (${sheetReadLabel}${sheetWavelength ? ` ${sheetWavelength}` : ''})`
          : sheetWavelength
            ? `${sheet.name} (${sheetWavelength})`
            : sheet.name;
        const readName =
          cycleInSheet > 1 ? `${readLabelBase} #${cycleInSheet}` : readLabelBase;

        while (r < rows.length) {
          const rCells = rows[r] ?? [];
          const rLabel = cellToTrimmedString(rCells[0]);
          if (!WELL_ROW_RE.test(rLabel)) break;
          rowLabels.push(rLabel);
          const rowVals: CellValue[] = [];
          for (let c = 0; c < colLabels.length; c++) {
            const cell = rCells[c + 1];
            const rawTok = cellToTrimmedString(cell);
            if (OVERFLOW_TOKEN_RE.test(rawTok)) {
              rowVals.push(null);
              const ov: PlateOverflowWell = {
                readName,
                well: `${rLabel}${colLabels[c]}`,
                rowLabel: rLabel,
                colLabel: colLabels[c],
                rawToken: rawTok,
              };
              overflowWells.push(ov);
              allOverflows.push(ov);
            } else {
              rowVals.push(cellToNumber(cell));
            }
          }
          matrix.push(rowVals);
          r++;
        }

        if (rowLabels.length > 0 && colLabels.length > 0) {
          const read: ParsedPlateRead = {
            name: readName,
            wavelength: sheetWavelength,
            rowLabels,
            colLabels,
            matrix,
            overflowWells,
          };
          reads.push(read);
          tables.push(plateReadToGroupedTable(read, `tecan-plate-${reads.length}`, now));
          // Cap multi-cycle SparkControl matrices to first 12 reads to keep summary readable
          if (cycleInSheet >= 12) break;
        }
        continue;
      }
      r++;
    }
  }

  return {
    format: 'tecan_magellan',
    metadata,
    reads,
    tables,
    overflowWells: allOverflows,
    warnings,
  };
}
