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
import { readXlsxSheetNames, readXlsxWorkbook, type XlsxCellValue } from './xlsx.js';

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

const GEN5_HMS_RE = /^(\d{1,4}):(\d{2}):(\d{2})(?:\.(\d+))?$/;
const GEN5_MS_RE = /^(\d{1,3}):(\d{2})(?:\.(\d+))?$/;

function parseGen5KineticTimeMinutes(
  raw: string,
  decimalSep: DecimalSeparator,
): { minutes: number; isClockTime: boolean } | null {
  const s = raw.trim();
  if (!s) return null;
  const hms = GEN5_HMS_RE.exec(s);
  if (hms) {
    const h = Number.parseInt(hms[1], 10);
    const m = Number.parseInt(hms[2], 10);
    const sec = Number.parseFloat(hms[4] ? `${hms[3]}.${hms[4]}` : hms[3]);
    return { minutes: h * 60 + m + sec / 60, isClockTime: true };
  }
  const ms = GEN5_MS_RE.exec(s);
  if (ms) {
    const m = Number.parseInt(ms[1], 10);
    const sec = Number.parseFloat(ms[3] ? `${ms[2]}.${ms[3]}` : ms[2]);
    return { minutes: m + sec / 60, isClockTime: true };
  }
  const num = parseLocaleNumber(s, decimalSep);
  if (num !== null && Number.isFinite(num)) {
    return { minutes: num, isClockTime: false };
  }
  return null;
}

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
  const kineticTables: XYTable[] = [];
  const allOverflows: PlateOverflowWell[] = [];
  const warnings: string[] = [];

  let lastSectionLabel = '';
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
      lastSectionLabel = readName;
      i++;

      // Skip blank lines before column header row
      while (i < rawLines.length && rawLines[i].trim() === '') i++;
      if (i >= rawLines.length) break;

      const headerCells = parseRfc4180(rawLines[i], delim)[0] ?? [];
      // Locate the first non-empty plate column header (handles leading blank indent columns)
      const firstDataColIdx = headerCells.findIndex((c) => c.trim().length > 0);
      const colDefs: Array<{ colIdx: number; label: string }> = [];
      if (firstDataColIdx >= 0) {
        for (let c = firstDataColIdx; c < headerCells.length; c++) {
          const lbl = headerCells[c].trim();
          if (lbl.length > 0) colDefs.push({ colIdx: c, label: lbl });
        }
      }
      const colLabels = colDefs.map((d) => d.label);
      const expectedRowColOffset = firstDataColIdx > 0 ? firstDataColIdx - 1 : 0;
      i++;

      const rowLabels: string[] = [];
      const matrix: CellValue[][] = [];
      const overflowWells: PlateOverflowWell[] = [];

      while (i < rawLines.length) {
        const cur = rawLines[i];
        if (cur.trim() === '' || /^Read\s+\d+\s*:/i.test(cur.trim())) break;
        const cells = parseRfc4180(cur, delim)[0] ?? [];
        let rLabel = (cells[expectedRowColOffset] ?? '').trim();
        if (!WELL_ROW_RE.test(rLabel) && expectedRowColOffset > 0) {
          for (let rc = 0; rc < firstDataColIdx; rc++) {
            const cand = (cells[rc] ?? '').trim();
            if (WELL_ROW_RE.test(cand)) {
              rLabel = cand;
              break;
            }
          }
        }
        if (!WELL_ROW_RE.test(rLabel)) break;

        rowLabels.push(rLabel);
        const rowVals: CellValue[] = [];
        for (let c = 0; c < colDefs.length; c++) {
          const rawTok = (cells[colDefs[c].colIdx] ?? '').trim();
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

    // Kinetic time-series block: `Time\tT° 600\tA1\tA2\t...\tD6` (or `Time\tA1\tA2...`)
    const lineCells = parseRfc4180(rawLines[i], delim)[0] ?? [];
    const firstHeader = (lineCells[0] ?? '').trim();
    if (/^Time(?:\s*[\(\[].*[\)\]])?$/i.test(firstHeader)) {
      const wellCols: Array<{ colIdx: number; label: string; rowLabel: string; colLabel: string }> = [];
      let headerWavelength: string | undefined;
      for (let c = 1; c < lineCells.length; c++) {
        const tok = (lineCells[c] ?? '').trim();
        if (!tok) continue;
        const wm = WELL_COORD_RE.exec(tok);
        if (wm) {
          const rLbl = wm[1].toUpperCase();
          const cLbl = String(Number.parseInt(wm[2], 10));
          wellCols.push({ colIdx: c, label: `${rLbl}${cLbl}`, rowLabel: rLbl, colLabel: cLbl });
        } else if (!headerWavelength && /^T(?:[^\w\s]|emp)/i.test(tok)) {
          const wl = /(\d{3}(?:\s*[,/]\s*\d{3})?)/.exec(tok);
          if (wl) headerWavelength = `${wl[1]} nm`;
        }
      }

      if (wellCols.length >= 2) {
        if (!headerWavelength && lastSectionLabel) {
          const wl = /(\d{3}(?:\s*[,/]\s*\d{3})?)/.exec(lastSectionLabel);
          if (wl) headerWavelength = `${wl[1]} nm`;
        }
        const readName = headerWavelength
          ? `BioTek Gen5 Kinetic (${headerWavelength})`
          : lastSectionLabel
            ? `BioTek Gen5 Kinetic (${lastSectionLabel})`
            : `BioTek Gen5 Kinetic ${kineticTables.length + 1}`;
        i++;

        const rawTimes: number[] = [];
        let sawClockTime = false;
        const colData: CellValue[][] = wellCols.map(() => []);
        const kineticOverflowCells: Array<{ wellIdx: number; rowIdx: number; well: PlateOverflowWell }> = [];

        while (i < rawLines.length) {
          const cur = rawLines[i];
          const curTrim = cur.trim();
          if (curTrim === '') {
            i++;
            break;
          }
          if (/^(Results|Read\s+\d+\s*:|Layout|Procedure\s+Details|Summary|Curve)\b/i.test(curTrim)) {
            break;
          }
          const cells = parseRfc4180(cur, delim)[0] ?? [];
          const parsedTime = parseGen5KineticTimeMinutes(cells[0] ?? '', decimalSep);
          if (!parsedTime) break;

          // Check whether this row carries at least one finite numeric or overflow reading
          // (BioTek Gen5 pads aborted/truncated kinetic runs with trailing `0:00:00` empty rows)
          let rowHasData = false;
          const rowParsed: Array<{ val: CellValue; overflowRaw?: string }> = [];
          for (let w = 0; w < wellCols.length; w++) {
            const rawTok = (cells[wellCols[w].colIdx] ?? '').trim();
            if (!rawTok) {
              rowParsed.push({ val: null });
            } else if (OVERFLOW_TOKEN_RE.test(rawTok)) {
              rowHasData = true;
              rowParsed.push({ val: null, overflowRaw: rawTok });
            } else {
              const num = parseLocaleNumber(rawTok, decimalSep);
              if (num !== null) rowHasData = true;
              rowParsed.push({ val: num });
            }
          }

          if (!rowHasData) {
            i++;
            continue;
          }

          const rowIdx = rawTimes.length;
          if (parsedTime.isClockTime) sawClockTime = true;
          rawTimes.push(parsedTime.minutes);
          for (let w = 0; w < wellCols.length; w++) {
            colData[w].push(rowParsed[w].val);
            if (rowParsed[w].overflowRaw) {
              const wc = wellCols[w];
              const ov: PlateOverflowWell = {
                readName,
                well: wc.label,
                rowLabel: wc.rowLabel,
                colLabel: wc.colLabel,
                rawToken: rowParsed[w].overflowRaw!,
              };
              kineticOverflowCells.push({ wellIdx: w, rowIdx, well: ov });
              allOverflows.push(ov);
            }
          }
          i++;
        }

        if (rawTimes.length >= 2) {
          const maxTime = Math.max(...rawTimes);
          let xTitle = firstHeader;
          let xValues: CellValue[];
          if (sawClockTime) {
            if (maxTime >= 180) {
              xTitle = 'Time (h)';
              xValues = rawTimes.map((m) => Math.round((m / 60) * 10000) / 10000);
            } else {
              xTitle = 'Time (min)';
              xValues = rawTimes.map((m) => Math.round(m * 10000) / 10000);
            }
          } else {
            xValues = rawTimes;
          }

          const activeWellIndices = wellCols
            .map((_, idx) => idx)
            .filter((idx) => colData[idx].some((v) => typeof v === 'number' && Number.isFinite(v)));

          if (activeWellIndices.length > 0) {
            const exclusions: CellExclusion[] = [];
            let exIdx = 0;
            let series: XYTable['series'];
            let subcolumnCount = 1;

            if (activeWellIndices.length > 12) {
              // Group >12 unlabeled plate wells by plate row (Row A..Row H) as replicate subcolumns
              // so 100% of measurements are preserved and publication plots stay crisp & legible.
              const rowBuckets = new Map<string, number[]>();
              for (const wIdx of activeWellIndices) {
                const rLbl = wellCols[wIdx].rowLabel;
                const list = rowBuckets.get(rLbl) ?? [];
                list.push(wIdx);
                rowBuckets.set(rLbl, list);
              }
              const sortedRows = [...rowBuckets.keys()].sort();
              subcolumnCount = Math.max(1, ...sortedRows.map((r) => rowBuckets.get(r)!.length));
              const wellToSeriesSub = new Map<number, { seriesId: string; subIdx: number }>();

              series = sortedRows.map((rLbl) => {
                const sid = `row-${rLbl.toLowerCase()}`;
                const members = rowBuckets.get(rLbl)!;
                members.forEach((wIdx, sIdx) => wellToSeriesSub.set(wIdx, { seriesId: sid, subIdx: sIdx }));
                const subcolumns: CellValue[][] = Array.from({ length: subcolumnCount }, (_, sIdx) =>
                  members[sIdx] !== undefined
                    ? colData[members[sIdx]]
                    : Array.from({ length: xValues.length }, () => null),
                );
                const subcolumnLabels = Array.from({ length: subcolumnCount }, (_, sIdx) =>
                  members[sIdx] !== undefined ? wellCols[members[sIdx]].label : `Rep ${sIdx + 1}`,
                );
                return { id: sid, name: `Row ${rLbl}`, subcolumns, subcolumnLabels };
              });

              for (const ovEntry of kineticOverflowCells) {
                const mapped = wellToSeriesSub.get(ovEntry.wellIdx);
                if (mapped) {
                  exIdx++;
                  exclusions.push({
                    id: `gen5-kin-ovrflw-${kineticTables.length + 1}-${exIdx}`,
                    cellRef: {
                      columnId: mapped.seriesId,
                      subcolumnIndex: mapped.subIdx,
                      rowIndex: ovEntry.rowIdx,
                    },
                    active: true,
                    source: 'manual',
                    ruleDetail: `${ovEntry.well.readName} ${ovEntry.well.well}: ${ovEntry.well.rawToken}`,
                    reason: `Detector saturation (${ovEntry.well.rawToken}) flagged automatically in well ${ovEntry.well.well}`,
                    timestamp: now,
                  });
                }
              }
            } else {
              const wellToSeriesId = new Map<number, string>();
              series = activeWellIndices.map((wIdx) => {
                const sid = `well-${wellCols[wIdx].label.toLowerCase()}`;
                wellToSeriesId.set(wIdx, sid);
                return {
                  id: sid,
                  name: wellCols[wIdx].label,
                  subcolumns: [colData[wIdx]],
                };
              });
              for (const ovEntry of kineticOverflowCells) {
                const sid = wellToSeriesId.get(ovEntry.wellIdx);
                if (sid) {
                  exIdx++;
                  exclusions.push({
                    id: `gen5-kin-ovrflw-${kineticTables.length + 1}-${exIdx}`,
                    cellRef: { columnId: sid, subcolumnIndex: 0, rowIndex: ovEntry.rowIdx },
                    active: true,
                    source: 'manual',
                    ruleDetail: `${ovEntry.well.readName} ${ovEntry.well.well}: ${ovEntry.well.rawToken}`,
                    reason: `Detector saturation (${ovEntry.well.rawToken}) flagged automatically in well ${ovEntry.well.well}`,
                    timestamp: now,
                  });
                }
              }
            }

            if (kineticOverflowCells.length > 0) {
              warnings.push(
                `${readName}: detected ${kineticOverflowCells.length} overflow reading(s).`,
              );
            }

            kineticTables.push({
              id: `gen5-kinetic-${kineticTables.length + 1}`,
              name: readName,
              kind: 'xy',
              xTitle,
              xFormat: 'numbers',
              xValues,
              yTitle: headerWavelength ? `Signal (${headerWavelength})` : 'Signal',
              subcolumnFormat: 'replicates',
              subcolumnCount,
              series,
              exclusions,
              metadata: {
                plateRead: readName,
                ...(headerWavelength ? { wavelength: headerWavelength } : {}),
                timepoints: xValues.length,
                wells: activeWellIndices.length,
              },
            });
          }
        }
        lastSectionLabel = '';
        continue;
      }
    }

    // Modern Agilent BioTek Gen5 default export: `Results` block followed by `\t1\t2...\t12`
    // and rows `A\t<vals...>\t<readName:wl>` with optional blank-col0 continuation sub-rows per plate row.
    if (/^Results$/i.test(line)) {
      i++;
      while (i < rawLines.length && rawLines[i].trim() === '') i++;
      if (i >= rawLines.length) break;

      const headerCells = parseRfc4180(rawLines[i], delim)[0] ?? [];
      const firstNumColIdx = headerCells.findIndex((c) => /^\d{1,2}$/.test(c.trim()));
      const colDefs: Array<{ colIdx: number; label: string }> = [];
      if (firstNumColIdx >= 0) {
        for (let c = firstNumColIdx; c < headerCells.length; c++) {
          const lbl = headerCells[c].trim();
          if (/^\d{1,2}$/.test(lbl)) colDefs.push({ colIdx: c, label: lbl });
        }
      }
      const colLabels = colDefs.map((d) => d.label);
      const expectedRowColOffset = firstNumColIdx > 0 ? firstNumColIdx - 1 : 0;
      const lastDataColIdx = colDefs.length > 0 ? colDefs[colDefs.length - 1].colIdx : colLabels.length;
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
          let firstCell = (cells[expectedRowColOffset] ?? '').trim();
          if (!WELL_ROW_RE.test(firstCell) && firstCell === '' && expectedRowColOffset > 0) {
            for (let rc = 0; rc < firstNumColIdx; rc++) {
              const cand = (cells[rc] ?? '').trim();
              if (cand !== '') {
                firstCell = cand;
                break;
              }
            }
          }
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

          const labelCell = (cells[lastDataColIdx + 1] ?? '').trim();
          const readName = labelCell || `Results Read ${reads.length + 1}`;
          // Check that this row actually carries at least one numeric or overflow token
          const hasAnySignal = colDefs.some((d) => {
            const t = (cells[d.colIdx] ?? '').trim();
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
          for (let c = 0; c < colDefs.length; c++) {
            const rawTok = (cells[colDefs[c].colIdx] ?? '').trim();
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
              rowVals.push(parseLocaleNumber(rawTok, decimalSep));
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
          const hasFiniteNumeric = b.matrix.some((row) =>
            row.some((v) => typeof v === 'number' && Number.isFinite(v)),
          );
          if (!hasFiniteNumeric && kineticTables.length > 0) {
            // Skip all-null summary blocks (e.g., timestamp-only Lagtime with a single `?????`)
            // when primary kinetic curves are already present, while preserving overflow warnings above.
            continue;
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

    // Metadata key-value line or standalone section/wavelength label (e.g., `600`)
    const parts = lineCells;
    const nonEmptyParts = parts.map((p) => p.trim()).filter(Boolean);
    if (nonEmptyParts.length === 1 && !/^(End\s+Kinetic|Procedure\s+Details)$/i.test(nonEmptyParts[0])) {
      lastSectionLabel = nonEmptyParts[0];
    } else if (parts.length >= 2 && parts[0].trim() && parts[1].trim()) {
      metadata[parts[0].trim().replace(/:$/, '')] = parts[1].trim();
    }
    i++;
  }

  const readTables: DataTable[] = reads.map((r, idx) =>
    plateReadToGroupedTable(r, `gen5-read-${idx + 1}`, now),
  );
  const tables: DataTable[] =
    kineticTables.length > 0 ? [...kineticTables, ...readTables] : readTables;

  return {
    format: 'biotek_gen5',
    metadata,
    // When kinetic XY time-series tables are present, leave `reads` empty so downstream
    // workspace builders (`plateResultToImport`) preserve the primary kinetic XY curves
    // alongside any trailing Results summary tables instead of discarding `tables`.
    reads: kineticTables.length > 0 ? [] : reads,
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

      // PlateFormat: `\tTemperature(°C)\t1\t2\t3...` (or dual/multi-wavelength `\t1\t2\t3\t\t1\t2\t3`)
      const isKinetic = plateMeta.some((tok) => /^Kinetic$/i.test(tok.trim()));
      const dataColStart = firstNumColIdx >= 0 ? firstNumColIdx : 1;

      // Partition header columns into contiguous segments separated by empty tab columns
      const rawSegments: Array<Array<{ colIdx: number; rawLabel: string }>> = [];
      let curSeg: Array<{ colIdx: number; rawLabel: string }> = [];
      for (let c = dataColStart; c < hdrCols.length; c++) {
        const rawLbl = hdrCols[c].trim();
        if (!rawLbl) {
          if (curSeg.length > 0) {
            rawSegments.push(curSeg);
            curSeg = [];
          }
          continue;
        }
        curSeg.push({ colIdx: c, rawLabel: rawLbl });
      }
      if (curSeg.length > 0) rawSegments.push(curSeg);

      const shouldSplitMultiWl =
        rawSegments.length > 1 &&
        wavelengths.length >= rawSegments.length &&
        new Set(wavelengths.slice(0, rawSegments.length)).size === rawSegments.length;

      const segmentDefs: Array<{
        colDefs: Array<{ colIdx: number; label: string; rawLabel: string }>;
        colLabels: string[];
        wavelength?: string;
      }> = [];

      if (shouldSplitMultiWl) {
        for (let s = 0; s < rawSegments.length; s++) {
          const seg = rawSegments[s];
          const segCounts = new Map<string, number>();
          const segCols = seg.map((item) => {
            const cnt = (segCounts.get(item.rawLabel) ?? 0) + 1;
            segCounts.set(item.rawLabel, cnt);
            return {
              colIdx: item.colIdx,
              rawLabel: item.rawLabel,
              label: cnt === 1 ? item.rawLabel : `${item.rawLabel} (${cnt})`,
            };
          });
          segmentDefs.push({
            colDefs: segCols,
            colLabels: segCols.map((d) => d.label),
            wavelength: wavelengths[s] ?? wavelength,
          });
        }
      } else {
        const colDefs: Array<{ colIdx: number; label: string; rawLabel: string }> = [];
        const colLabelCounts = new Map<string, number>();
        for (const seg of rawSegments) {
          for (const item of seg) {
            const count = (colLabelCounts.get(item.rawLabel) ?? 0) + 1;
            colLabelCounts.set(item.rawLabel, count);
            colDefs.push({
              colIdx: item.colIdx,
              rawLabel: item.rawLabel,
              label: count === 1 ? item.rawLabel : `${item.rawLabel} (${count})`,
            });
          }
        }
        segmentDefs.push({
          colDefs,
          colLabels: colDefs.map((d) => d.label),
          wavelength,
        });
      }

      const allColDefs = segmentDefs.flatMap((s) => s.colDefs);
      i++;

      const isBlockBoundaryLine = (trimmedLine: string): boolean =>
        trimmedLine.startsWith('~End') ||
        trimmedLine.startsWith('Plate:') ||
        trimmedLine.startsWith('Group:') ||
        trimmedLine.startsWith('##') ||
        /^Original Filename:/i.test(trimmedLine) ||
        /^Reduced\b/i.test(trimmedLine);

      const isRepeatedColHeaderLine = (cells: readonly string[]): boolean => {
        if (allColDefs.length < 2) return false;
        const nonEmptyAfterStart = cells
          .slice(dataColStart)
          .map((c) => c.trim())
          .filter((c) => c.length > 0);
        if (nonEmptyAfterStart.length < 2) return false;
        // Must be integer column indices matching the leading column header sequence (e.g. `1 2 ... 12`)
        const matchesHeaderSeq = nonEmptyAfterStart.every(
          (tok, idx) => idx < allColDefs.length && /^\d{1,2}$/.test(tok) && tok === allColDefs[idx].rawLabel,
        );
        if (!matchesHeaderSeq) return false;
        // Ensure prefix columns before dataColStart don't look like a kinetic timestamp
        const c0 = (cells[0] ?? '').trim();
        return c0 === '' || /^Temperature/i.test(c0) || /^Reduced/i.test(c0);
      };

      const skipRemainingPlateBlock = (): void => {
        while (i < rawLines.length) {
          const t = rawLines[i].trim();
          if (
            t.startsWith('~End') ||
            t.startsWith('Plate:') ||
            t.startsWith('Group:') ||
            t.startsWith('##') ||
            /^Original Filename:/i.test(t)
          ) {
            break;
          }
          i++;
        }
      };

      const SOFTMAX_TIME_RE = /^\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?$/;
      let rowLabels: string[] = [];
      let segMatrices: CellValue[][][] = segmentDefs.map(() => []);
      let segOverflows: PlateOverflowWell[][] = segmentDefs.map(() => []);
      let rowNum = 0;
      let currentReadName = plateName;

      const flushCurrentPlateRead = (): void => {
        if (rowLabels.length === 0) return;
        for (let s = 0; s < segmentDefs.length; s++) {
          const seg = segmentDefs[s];
          const segReadName =
            segmentDefs.length > 1
              ? seg.wavelength
                ? `${currentReadName} (${seg.wavelength})`
                : `${currentReadName} #${s + 1}`
              : currentReadName;
          const ovs = segOverflows[s];
          if (ovs.length > 0) {
            warnings.push(
              `${segReadName}: detected ${ovs.length} overflow well(s): ${ovs.map((w) => w.well).join(', ')}`,
            );
          }
          reads.push({
            name: segReadName,
            wavelength: seg.wavelength,
            rowLabels: [...rowLabels],
            colLabels: seg.colLabels,
            matrix: segMatrices[s],
            overflowWells: ovs,
          });
        }
        rowLabels = [];
        segMatrices = segmentDefs.map(() => []);
        segOverflows = segmentDefs.map(() => []);
        rowNum = 0;
      };

      while (i < rawLines.length) {
        const cur = rawLines[i];
        const curTrim = cur.trim();
        if (isBlockBoundaryLine(curTrim)) {
          if (/^Reduced\b/i.test(curTrim)) {
            flushCurrentPlateRead();
            skipRemainingPlateBlock();
          }
          break;
        }
        if (curTrim === '') {
          if (rowNum === 0) {
            i++;
            continue;
          }
          // Blank line terminates the current Raw plate matrix cleanly so Reduced sub-matrices
          // or literal `[1..12]` headers are NEVER concatenated onto the Raw plate as Rows I..Q.
          flushCurrentPlateRead();
          while (i < rawLines.length && rawLines[i].trim() === '') i++;
          if (i >= rawLines.length) break;

          const nextTrim = rawLines[i].trim();
          if (isBlockBoundaryLine(nextTrim)) {
            if (/^Reduced\b/i.test(nextTrim)) skipRemainingPlateBlock();
            break;
          }
          const nextCells = rawLines[i].split('\t');
          if (isRepeatedColHeaderLine(nextCells)) {
            // Reached the Reduced-data sub-matrix header (`\t\t1\t2\t...`) — skip until `~End`
            skipRemainingPlateBlock();
            break;
          }
          // In Kinetic PlateFormat blocks, a new timestamped sub-plate (`00:01:30\t35\t...`) starts a separate read
          const nextTime = (nextCells[0] ?? '').trim();
          if (isKinetic && SOFTMAX_TIME_RE.test(nextTime)) {
            currentReadName = `${plateName} (${nextTime})`;
            continue;
          }
          // Any other trailing sub-block after blank line (e.g., headerless Reduced matrix) is skipped
          skipRemainingPlateBlock();
          break;
        }

        const cells = cur.split('\t');
        if (rowNum > 0 && isRepeatedColHeaderLine(cells)) {
          flushCurrentPlateRead();
          skipRemainingPlateBlock();
          break;
        }

        // Stop cleanly if a non-data trailer row contains zero numeric or overflow tokens
        const hasSignal = allColDefs.some((d) => {
          const t = (cells[d.colIdx] ?? '').trim();
          return OVERFLOW_TOKEN_RE.test(t) || parseLocaleNumber(t, decimalSep) !== null;
        });
        if (!hasSignal && !cur.startsWith('\t')) {
          break;
        }

        if (rowNum === 0 && isKinetic) {
          const firstTime = (cells[0] ?? '').trim();
          if (SOFTMAX_TIME_RE.test(firstTime)) {
            currentReadName = `${plateName} (${firstTime})`;
          }
        }

        const rLabel = String.fromCharCode(65 + rowNum); // A, B, C...
        rowLabels.push(rLabel);
        for (let s = 0; s < segmentDefs.length; s++) {
          const seg = segmentDefs[s];
          const segReadName =
            segmentDefs.length > 1
              ? seg.wavelength
                ? `${currentReadName} (${seg.wavelength})`
                : `${currentReadName} #${s + 1}`
              : currentReadName;
          const rowVals: CellValue[] = [];
          for (let c = 0; c < seg.colDefs.length; c++) {
            const rawTok = (cells[seg.colDefs[c].colIdx] ?? '').trim();
            if (OVERFLOW_TOKEN_RE.test(rawTok)) {
              rowVals.push(null);
              const ov: PlateOverflowWell = {
                readName: segReadName,
                well: `${rLabel}${seg.colLabels[c]}`,
                rowLabel: rLabel,
                colLabel: seg.colLabels[c],
                rawToken: rawTok,
              };
              segOverflows[s].push(ov);
              allOverflows.push(ov);
            } else {
              rowVals.push(parseLocaleNumber(rawTok, decimalSep));
            }
          }
          segMatrices[s].push(rowVals);
        }
        rowNum++;
        i++;
      }

      flushCurrentPlateRead();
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

    // Kinetic cycle block (`Cycle Nr.` / `Time [s]` / `Time (min)`)
    if (/^Cycle\s+Nr/i.test(firstCell) || /^Time\s*[\[(]/i.test(firstCell)) {
      const header = cells.map((c) => c.trim());
      let timeColIdx = /^Time\b/i.test(firstCell) ? 0 : -1;
      let timeUnit: 's' | 'min' | 'h' = 's';
      if (timeColIdx === 0) {
        if (/[\[(]\s*min(?:s|utes?)?\s*[\])]/i.test(firstCell)) timeUnit = 'min';
        else if (/[\[(]\s*(?:h|hr|hrs|hours?)\s*[\])]/i.test(firstCell)) timeUnit = 'h';
      }
      const wellCols: Array<{ colIdx: number; label: string }> = [];
      for (let c = 1; c < header.length; c++) {
        const h = header[c];
        if (!h) continue;
        if (/^Time\b/i.test(h)) {
          timeColIdx = c;
          if (/[\[(]\s*min(?:s|utes?)?\s*[\])]/i.test(h)) timeUnit = 'min';
          else if (/[\[(]\s*(?:h|hr|hrs|hours?)\s*[\])]/i.test(h)) timeUnit = 'h';
          continue;
        }
        if (/^Temp/i.test(h)) continue;
        wellCols.push({ colIdx: c, label: h });
      }
      const xIdx = timeColIdx >= 0 ? timeColIdx : 0;
      const readName = 'Tecan Kinetic Read';
      i++;
      const rawX: number[] = [];
      const seriesMap = wellCols.map((wc, idx) => ({
        id: `well-${wc.label.replace(/[^a-zA-Z0-9_-]/g, '_') || idx}`,
        name: wc.label || `Well ${idx + 1}`,
        colIdx: wc.colIdx,
        subcolumns: [[]] as CellValue[][],
      }));
      const exclusions: CellExclusion[] = [];
      const kineticOverflows: PlateOverflowWell[] = [];
      let exCounter = 0;

      while (i < rawLines.length && rawLines[i].trim() !== '') {
        const rCells = parseRfc4180(rawLines[i], delim)[0] ?? [];
        const xVal = parseLocaleNumber(rCells[xIdx], decimalSep);
        if (xVal === null) break;
        const rowIdx = rawX.length;
        rawX.push(xVal);
        for (let s = 0; s < seriesMap.length; s++) {
          const rawTok = (rCells[seriesMap[s].colIdx] ?? '').trim();
          if (OVERFLOW_TOKEN_RE.test(rawTok)) {
            seriesMap[s].subcolumns[0].push(null);
            const wm = WELL_COORD_RE.exec(seriesMap[s].name);
            const ov: PlateOverflowWell = {
              readName,
              well: seriesMap[s].name,
              rowLabel: wm ? wm[1].toUpperCase() : seriesMap[s].name,
              colLabel: wm ? String(Number.parseInt(wm[2], 10)) : String(s + 1),
              rawToken: rawTok,
            };
            kineticOverflows.push(ov);
            allOverflows.push(ov);
            exCounter++;
            exclusions.push({
              id: `tecan-kin-ovr-${tables.length + 1}-${exCounter}`,
              cellRef: { columnId: seriesMap[s].id, subcolumnIndex: 0, rowIndex: rowIdx },
              active: true,
              source: 'manual',
              ruleDetail: `${readName} ${ov.well}: ${rawTok}`,
              reason: `Detector saturation (${rawTok}) flagged automatically in well ${ov.well}`,
              timestamp: now,
            });
          } else {
            seriesMap[s].subcolumns[0].push(parseLocaleNumber(rawTok, decimalSep));
          }
        }
        i++;
      }

      if (kineticOverflows.length > 0) {
        warnings.push(
          `${readName}: detected ${kineticOverflows.length} overflow reading(s): ${kineticOverflows.map((w) => w.well).join(', ')}`,
        );
      }

      const maxX = rawX.length > 0 ? Math.max(...rawX) : 0;
      let xTitle = timeColIdx >= 0 ? header[timeColIdx] : header[0];
      const xValues: CellValue[] =
        timeColIdx >= 0 && timeUnit === 's' && maxX >= 3600
          ? ((xTitle = 'Time (h)'), rawX.map((v) => v / 3600))
          : rawX;

      const xy: XYTable = {
        id: `tecan-kinetic-${tables.length + 1}`,
        name: readName,
        kind: 'xy',
        xTitle,
        xFormat: 'numbers',
        xValues,
        subcolumnFormat: 'replicates',
        subcolumnCount: 1,
        series: seriesMap.map(({ id, name, subcolumns }) => ({ id, name, subcolumns })),
        exclusions,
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
      const omitIdx = findColIdx(sectionHeaders, [/^Omit$/i]);
      const sampleIdx = findColIdx(sectionHeaders, [/^Sample Name$/i, /^Sample$/i]);
      const targetIdx = findColIdx(sectionHeaders, [/^Target Name$/i, /^Target$/i, /^Detector$/i]);
      const taskIdx = findColIdx(sectionHeaders, [/^Task$/i]);
      const repIdx = findColIdx(sectionHeaders, [/^Reporter$/i]);
      // Match Latin Ct/Cq/Crt as well as ABI Cyrillic Cт/CТ (C\u0442/C\u0422) and Greek Cτ/CΤ
      const ctIdx = findColIdx(sectionHeaders, [
        /^C[rR]?[tTqQ\u0442\u0422\u03c4\u03a4]$/i,
        /^C[rR]?[tTqQ\u0442\u0422\u03c4\u03a4]\s*Value$/i,
      ]);

      const well = wellIdx >= 0 ? (row[wellIdx] ?? '').trim() : '';
      const wellPosition = posIdx >= 0 ? (row[posIdx] ?? '').trim() : well;
      const sampleName = sampleIdx >= 0 ? (row[sampleIdx] ?? '').trim() : '';
      const targetName = targetIdx >= 0 ? (row[targetIdx] ?? '').trim() : '';
      if (!sampleName && !targetName) continue;

      const task = taskIdx >= 0 ? (row[taskIdx] ?? '').trim() : 'UNKNOWN';
      const reporter = repIdx >= 0 ? (row[repIdx] ?? '').trim() : undefined;
      const omitStr = omitIdx >= 0 ? (row[omitIdx] ?? '').trim().toLowerCase() : '';
      const isOmitted = omitStr === 'true' || omitStr === '1' || omitStr === 'yes';
      const rawCt = ctIdx >= 0 ? (row[ctIdx] ?? '').trim() : '';
      const ct =
        isOmitted || /^undetermined$/i.test(rawCt) || rawCt === ''
          ? null
          : parseLocaleNumber(rawCt, sectionDecSep);
      const undetermined = ct === null;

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

function findQuantStudioResultsSheet(
  wb: ReturnType<typeof readXlsxWorkbook>,
  allSheetNames?: readonly string[],
): {
  sheetName: string;
  headerRowIdx: number;
  headers: string[];
  hasVendorCue: boolean;
  metadata: Record<string, string>;
} | null {
  const knownSheetNames = allSheetNames ?? wb.sheets.map((s) => s.name);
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
      const hasCt = trimmed.some((h) => /^C[rR]?[tTqQ\u0442\u0422\u03c4\u03a4](?:\s*Value)?$/i.test(h));
      const hasWell = trimmed.some((h) => /^Well(?:\s*Position)?$/i.test(h));
      const hasQpcrCompanion = trimmed.some((h) =>
        /^(?:Task|Reporter|Quencher|Quantity|C[rR]?[tTqQ\u0442\u0422\u03c4\u03a4]\s*(?:Mean|SD|Threshold)|Omit|Amp\s*Status)$/i.test(h),
      );
      const hasAuxSheet = knownSheetNames.some((n) =>
        /^(?:amplification\s+data|sample\s+setup|multicomponent\s+data)$/i.test(n.trim()),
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
    const sheetNames = readXlsxSheetNames(bytes);
    if (sheetNames.length === 0) return { matched: false, confidence: 0, summary: '' };
    const wb = readXlsxWorkbook(bytes, {
      skipSheets: [/^raw$/i, /^amplification\s+data$/i, /^multicomponent\s+data$/i],
      maxRows: 85,
    });
    const hit = findQuantStudioResultsSheet(wb, sheetNames);
    if (!hit) return { matched: false, confidence: 0, summary: '' };

    const hasAmpSheet = sheetNames.some((n) => /^amplification\s+data$/i.test(n.trim()));
    const hasSetupSheet = sheetNames.some((n) => /^sample\s+setup$/i.test(n.trim()));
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
  const sheetNames = readXlsxSheetNames(bytes);
  const wb = readXlsxWorkbook(bytes, {
    skipSheets: [/^raw$/i, /^amplification\s+data$/i, /^multicomponent\s+data$/i],
  });
  const hit = findQuantStudioResultsSheet(wb, sheetNames);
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
  const ctIdx = findColIdx([
    /^C[rR]?[tTqQ\u0442\u0422\u03c4\u03a4]$/i,
    /^C[rR]?[tTqQ\u0442\u0422\u03c4\u03a4]\s*Value$/i,
  ]);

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
    const sheetNames = readXlsxSheetNames(bytes).map((n) => n.trim());
    if (sheetNames.length === 0) return { matched: false, confidence: 0, summary: '' };

    // Never steal Seahorse Wave or QuantStudio `.xlsx` workbooks
    if (
      sheetNames.some((n) => /^Assay Configuration$/i.test(n)) ||
      (sheetNames.some((n) => /^Rate$/i.test(n)) && sheetNames.some((n) => /^Normalized Rate$/i.test(n))) ||
      (sheetNames.some((n) => /^Results$/i.test(n)) && sheetNames.some((n) => /^Amplification Data$/i.test(n)))
    ) {
      return { matched: false, confidence: 0, summary: '' };
    }

    const wb = readXlsxWorkbook(bytes, {
      sheetFilter: (_, idx) => idx < 3,
      skipSheets: [/^raw$/i],
      maxRows: 65,
    });
    if (wb.sheets.length === 0) return { matched: false, confidence: 0, summary: '' };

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
        if (/^Cycle\s+Nr\.?$/i.test(row[0] ?? '') && row.some((c) => /^Time\s*[\[(]/i.test(c) || WELL_COORD_RE.test(c))) {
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

    // Mode 2: i-control Kinetic Cycle Table (`Cycle Nr.` + `Time [s]`/`Time (min)` + `A1..H12`)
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
          if (/[\[(]\s*min(?:s|utes?)?\s*[\])]/i.test(h)) timeUnit = 'min';
          else if (/[\[(]\s*(?:h|hr|hrs|hours?)\s*[\])]/i.test(h)) timeUnit = 'h';
          continue;
        }
        if (/^Temp/i.test(h)) continue;
        wellCols.push({ colIdx: c, label: h });
      }
      if (wellCols.length < 1) continue;

      const xIdx = timeColIdx >= 0 ? timeColIdx : 0;
      const rawX: number[] = [];
      const colData: CellValue[][] = wellCols.map(() => []);
      const kineticOverflowCells: Array<{ wellIdx: number; rowIdx: number; well: PlateOverflowWell }> = [];
      const readName = sheetWavelength
        ? `Tecan Kinetic (${sheetWavelength})`
        : `Tecan Kinetic — ${sheet.name}`;

      for (let dr = r + 1; dr < rows.length; dr++) {
        const row = rows[dr] ?? [];
        const xv = cellToNumber(row[xIdx]);
        if (xv === null) {
          if (rawX.length > 0) break;
          continue;
        }
        const rowIdx = rawX.length;
        rawX.push(xv);
        for (let w = 0; w < wellCols.length; w++) {
          const cell = row[wellCols[w].colIdx];
          const rawTok = cellToTrimmedString(cell);
          if (OVERFLOW_TOKEN_RE.test(rawTok)) {
            colData[w].push(null);
            const wm = WELL_COORD_RE.exec(wellCols[w].label);
            const ov: PlateOverflowWell = {
              readName,
              well: wellCols[w].label,
              rowLabel: wm ? wm[1].toUpperCase() : wellCols[w].label,
              colLabel: wm ? String(Number.parseInt(wm[2], 10)) : String(w + 1),
              rawToken: rawTok,
            };
            kineticOverflowCells.push({ wellIdx: w, rowIdx, well: ov });
            allOverflows.push(ov);
          } else {
            colData[w].push(cellToNumber(cell));
          }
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

      // Filter out completely empty well columns (retaining wells with finite values)
      const activeWells = wellCols
        .map((wc, idx) => ({ ...wc, origIdx: idx, values: colData[idx] }))
        .filter((w) => w.values.some((v) => v !== null));
      if (activeWells.length === 0) continue;

      // When >12 unlabeled plate wells (`A1..H12`) are present, group by plate row (`Row A`..`Row H`)
      // as replicate subcolumns so 100% of measurements are preserved and plots stay crisp & legible.
      const allWellCoords = activeWells.every((w) => WELL_COORD_RE.test(w.label));
      let series: XYTable['series'];
      let subcolumnCount = 1;
      const exclusions: CellExclusion[] = [];
      let exCounter = 0;

      if (activeWells.length > 12 && allWellCoords) {
        const rowBuckets = new Map<string, Array<{ origIdx: number; label: string; values: CellValue[] }>>();
        for (const w of activeWells) {
          const rowLetter = WELL_COORD_RE.exec(w.label)![1].toUpperCase();
          const list = rowBuckets.get(rowLetter) ?? [];
          list.push({ origIdx: w.origIdx, label: w.label, values: w.values });
          rowBuckets.set(rowLetter, list);
        }
        const sortedRowKeys = [...rowBuckets.keys()].sort();
        subcolumnCount = Math.max(1, ...sortedRowKeys.map((k) => rowBuckets.get(k)!.length));
        const wellToSeriesSub = new Map<number, { seriesId: string; subIdx: number }>();
        series = sortedRowKeys.map((rowLetter) => {
          const sid = `row-${rowLetter.toLowerCase()}`;
          const members = rowBuckets.get(rowLetter)!;
          members.forEach((m, sIdx) => wellToSeriesSub.set(m.origIdx, { seriesId: sid, subIdx: sIdx }));
          const subcolumns: CellValue[][] = Array.from({ length: subcolumnCount }, (_, sIdx) =>
            members[sIdx] ? members[sIdx].values : Array.from({ length: xValues.length }, () => null),
          );
          return {
            id: sid,
            name: `Row ${rowLetter}`,
            subcolumns,
          };
        });
        for (const ovEntry of kineticOverflowCells) {
          const mapped = wellToSeriesSub.get(ovEntry.wellIdx);
          if (mapped) {
            exCounter++;
            exclusions.push({
              id: `tecan-xlsx-kin-ovr-${tables.length + 1}-${exCounter}`,
              cellRef: {
                columnId: mapped.seriesId,
                subcolumnIndex: mapped.subIdx,
                rowIndex: ovEntry.rowIdx,
              },
              active: true,
              source: 'manual',
              ruleDetail: `${ovEntry.well.readName} ${ovEntry.well.well}: ${ovEntry.well.rawToken}`,
              reason: `Detector saturation (${ovEntry.well.rawToken}) flagged automatically in well ${ovEntry.well.well}`,
              timestamp: now,
            });
          }
        }
      } else {
        const wellToSeriesId = new Map<number, string>();
        series = activeWells.map((w, idx) => {
          const sid = `well-${w.label.replace(/[^a-zA-Z0-9_-]/g, '_') || idx}`;
          wellToSeriesId.set(w.origIdx, sid);
          return {
            id: sid,
            name: w.label,
            subcolumns: [w.values],
          };
        });
        for (const ovEntry of kineticOverflowCells) {
          const sid = wellToSeriesId.get(ovEntry.wellIdx);
          if (sid) {
            exCounter++;
            exclusions.push({
              id: `tecan-xlsx-kin-ovr-${tables.length + 1}-${exCounter}`,
              cellRef: { columnId: sid, subcolumnIndex: 0, rowIndex: ovEntry.rowIdx },
              active: true,
              source: 'manual',
              ruleDetail: `${ovEntry.well.readName} ${ovEntry.well.well}: ${ovEntry.well.rawToken}`,
              reason: `Detector saturation (${ovEntry.well.rawToken}) flagged automatically in well ${ovEntry.well.well}`,
              timestamp: now,
            });
          }
        }
      }

      if (kineticOverflowCells.length > 0) {
        warnings.push(
          `${readName}: detected ${kineticOverflowCells.length} overflow reading(s): ${kineticOverflowCells.map((o) => o.well.well).join(', ')}`,
        );
      }

      const xy: XYTable = {
        id: `tecan-kinetic-${tables.length + 1}`,
        name: readName,
        kind: 'xy',
        xTitle,
        xFormat: 'numbers',
        xValues,
        subcolumnFormat: 'replicates',
        subcolumnCount,
        series,
        exclusions,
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
    let skippedCyclesInSheet = 0;
    let r = 0;
    while (r < rows.length) {
      const cells = (rows[r] ?? []).map(cellToTrimmedString);
      if (cells[0] === '<>' && /^\d+$/.test(cells[1] ?? '')) {
        const colLabels = cells.slice(1).filter((c) => /^\d{1,2}$/.test(c));
        r++;
        if (cycleInSheet >= 12) {
          // Advance past truncated cycle matrix and count it for a clear warning
          let hasRows = false;
          while (r < rows.length) {
            const rLabel = cellToTrimmedString((rows[r] ?? [])[0]);
            if (!WELL_ROW_RE.test(rLabel)) break;
            hasRows = true;
            r++;
          }
          if (hasRows && colLabels.length > 0) {
            skippedCyclesInSheet++;
          }
          continue;
        }

        cycleInSheet++;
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
        } else {
          cycleInSheet--;
        }
        continue;
      }
      r++;
    }
    if (skippedCyclesInSheet > 0) {
      warnings.push(
        `Sheet "${sheet.name}": truncated ${skippedCyclesInSheet} additional SparkControl cycle(s) beyond the 12-cycle summary limit (${cycleInSheet + skippedCyclesInSheet} total cycles).`,
      );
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
