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
import { detectCsvDelimiter, parseLocaleNumber, parseRfc4180 } from './csv.js';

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
  if (/^\s*Read\s+\d+\s*:/im.test(src) || /BioTek|Gen5/i.test(src)) {
    return 'biotek_gen5';
  }
  if (/Tecan|Magellan|i-control/i.test(src) || /^\s*<>\s*[\t,;]\s*1\b/m.test(src)) {
    return 'tecan_magellan';
  }
  return 'unknown';
}

const OVERFLOW_TOKEN_RE = /^(ovrflw|over|overflow|\*{4,})$/i;
const WELL_ROW_RE = /^[A-P]$/;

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
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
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
            rowVals.push(parseLocaleNumber(rawTok, '.'));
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
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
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
      // Wavelength commonly appears around token 12-15 in SoftMax Plate header
      const wlTok = plateMeta.slice(10, 16).find((t) => /^\d{3}(\.\d+)?$/.test(t.trim()));
      const wavelength = wlTok ? `${wlTok.trim()} nm` : undefined;
      i++;
      if (i >= rawLines.length) break;

      // Header row: `\tTemperature(°C)\t1\t2\t3...`
      const hdrCols = rawLines[i].split('\t');
      let dataColStart = 1;
      for (let c = 0; c < hdrCols.length; c++) {
        if (/^\d+$/.test(hdrCols[c].trim())) {
          dataColStart = c;
          break;
        }
      }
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
          return OVERFLOW_TOKEN_RE.test(t) || parseLocaleNumber(t, '.') !== null;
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
            rowVals.push(parseLocaleNumber(rawTok, '.'));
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
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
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
            rowVals.push(parseLocaleNumber(rawTok, '.'));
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
        const xVal = parseLocaleNumber(rCells[0], '.');
        if (xVal === null) break;
        xValues.push(xVal);
        for (let s = 0; s < seriesMap.length; s++) {
          seriesMap[s].subcolumns[0].push(parseLocaleNumber(rCells[s + 1], '.'));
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
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const metadata: Record<string, string> = {};
  const results: QuantStudioWellResult[] = [];
  const amplificationData: QuantStudioAmpPoint[] = [];
  const samplesSet = new Set<string>();
  const targetsSet = new Set<string>();
  const undeterminedWells: string[] = [];

  let section: 'header' | 'results' | 'amplification' | 'other' = 'header';
  let sectionHeaders: string[] = [];
  let sectionDelim: '\t' | ',' | ';' = '\t';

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
        sectionDelim = rawLine.includes('\t') ? '\t' : rawLine.includes(',') ? ',' : ';';
        sectionHeaders = (parseRfc4180(rawLine, sectionDelim)[0] ?? []).map((h) => h.trim());
        continue;
      }
      const row = parseRfc4180(rawLine, sectionDelim)[0] ?? [];
      const wellIdx = findColIdx(sectionHeaders, [/^Well$/i]);
      const posIdx = findColIdx(sectionHeaders, [/^Well Position$/i, /^Well$/i]);
      const sampleIdx = findColIdx(sectionHeaders, [/^Sample Name$/i, /^Sample$/i]);
      const targetIdx = findColIdx(sectionHeaders, [/^Target Name$/i, /^Target$/i, /^Detector$/i]);
      const taskIdx = findColIdx(sectionHeaders, [/^Task$/i]);
      const repIdx = findColIdx(sectionHeaders, [/^Reporter$/i]);
      const ctIdx = findColIdx(sectionHeaders, [/^C[tTqQ]$/i, /^C[tTqQ]\s*Value$/i]);

      const well = wellIdx >= 0 ? (row[wellIdx] ?? '').trim() : '';
      const wellPosition = posIdx >= 0 ? (row[posIdx] ?? '').trim() : well;
      const sampleName = sampleIdx >= 0 ? (row[sampleIdx] ?? '').trim() : '';
      const targetName = targetIdx >= 0 ? (row[targetIdx] ?? '').trim() : '';
      if (!sampleName && !targetName) continue;

      const task = taskIdx >= 0 ? (row[taskIdx] ?? '').trim() : 'UNKNOWN';
      const reporter = repIdx >= 0 ? (row[repIdx] ?? '').trim() : undefined;
      const rawCt = ctIdx >= 0 ? (row[ctIdx] ?? '').trim() : '';
      const undetermined = /^undetermined$/i.test(rawCt) || rawCt === '';
      const ct = undetermined ? null : parseLocaleNumber(rawCt, '.');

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
        sectionDelim = rawLine.includes('\t') ? '\t' : rawLine.includes(',') ? ',' : ';';
        sectionHeaders = (parseRfc4180(rawLine, sectionDelim)[0] ?? []).map((h) => h.trim());
        continue;
      }
      const row = parseRfc4180(rawLine, sectionDelim)[0] ?? [];
      const wellIdx = findColIdx(sectionHeaders, [/^Well$/i, /^Well Position$/i]);
      const cycIdx = findColIdx(sectionHeaders, [/^Cycle$/i]);
      const targetIdx = findColIdx(sectionHeaders, [/^Target Name$/i, /^Target$/i]);
      const rnIdx = findColIdx(sectionHeaders, [/^Rn$/i]);
      const drnIdx = findColIdx(sectionHeaders, [/^Delta Rn$/i, /^ΔRn$/i]);

      const cycle = cycIdx >= 0 ? parseLocaleNumber(row[cycIdx], '.') : null;
      if (cycle === null) continue;
      amplificationData.push({
        well: wellIdx >= 0 ? (row[wellIdx] ?? '').trim() : '',
        cycle,
        targetName: targetIdx >= 0 ? (row[targetIdx] ?? '').trim() : '',
        rn: rnIdx >= 0 ? parseLocaleNumber(row[rnIdx], '.') : null,
        deltaRn: drnIdx >= 0 ? parseLocaleNumber(row[drnIdx], '.') : null,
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

  const yTitle =
    outputMode === 'log2_fold_change'
      ? 'Log₂ Fold Change'
      : outputMode === 'delta_ct'
        ? 'ΔCt'
        : outputMode === 'delta_delta_ct'
          ? 'ΔΔCt'
          : 'Relative Expression (2⁻ΔΔCt)';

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
