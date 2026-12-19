/**
 * Clean-Room Qubit 4 / Qubit Flex Fluorometer `.csv` Adapter.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Features:
 * - Auto-detects Qubit CSV exports (`Original Sample Conc.`, `Qubit Tube Conc.`, `Assay Name`)
 * - Automatically groups biological/technical replicate prefixes (`Control_1`, `Control_2` -> `Control`)
 * - Normalizes concentration units (`ng/µL`, `µg/mL`, `ng/mL`, `pg/µL`, `µg/µL`)
 * - Converts `Out of Range` / `Too Low` / `Too High` into non-destructive SigCurve `CellExclusion`s
 * - Builds a publication-ready `points_mean_sd` plot + Descriptive & ANOVA/Welch t-test workspace
 */

import { evaluateWorkspace } from '@sigcurve/stat-core';
import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type CellExclusion,
  type CellValue,
  type ColumnTable,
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

export const SAMPLE_QUBIT_CSV = `Test Date,Test Name,Assay Name,Sample Name,Original Sample Conc.,Original Sample Conc. Units,Qubit Tube Conc.,Qubit Tube Conc. Units,Sample Volume (uL),Dilution Factor,Std 1 RFU,Std 2 RFU,Extended Info
2026-03-14 09:12:04,Run-01,dsDNA High Sensitivity,Vehicle_1,44.2,ng/uL,0.221,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:12:22,Run-01,dsDNA High Sensitivity,Vehicle_2,47.8,ng/uL,0.239,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:12:41,Run-01,dsDNA High Sensitivity,Vehicle_3,41.6,ng/uL,0.208,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:12:59,Run-01,dsDNA High Sensitivity,Vehicle_4,46.1,ng/uL,0.231,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:13:18,Run-01,dsDNA High Sensitivity,Column_Kit_1,68.4,ng/uL,0.342,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:13:37,Run-01,dsDNA High Sensitivity,Column_Kit_2,73.1,ng/uL,0.366,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:13:55,Run-01,dsDNA High Sensitivity,Column_Kit_3,65.9,ng/uL,0.330,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:14:14,Run-01,dsDNA High Sensitivity,Column_Kit_4,71.2,ng/uL,0.356,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:14:32,Run-01,dsDNA High Sensitivity,Bead_Cleanup_1,92.5,ng/uL,0.463,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:14:51,Run-01,dsDNA High Sensitivity,Bead_Cleanup_2,98.3,ng/uL,0.492,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:15:10,Run-01,dsDNA High Sensitivity,Bead_Cleanup_3,89.7,ng/uL,0.449,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:15:28,Run-01,dsDNA High Sensitivity,Bead_Cleanup_4,95.4,ng/uL,0.477,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:15:47,Run-01,dsDNA High Sensitivity,Low_Input_1,14.8,ng/uL,0.074,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:16:05,Run-01,dsDNA High Sensitivity,Low_Input_2,17.3,ng/uL,0.087,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:16:24,Run-01,dsDNA High Sensitivity,Low_Input_3,15.6,ng/uL,0.078,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:16:43,Run-01,dsDNA High Sensitivity,Low_Input_4,Out of Range,ng/uL,Too Low,ng/uL,1,200,82.4,14910.2,Sample too low
`;

const OOR_FLAG_RE =
  /\b(out\s*of\s*range|too\s*low|too\s*high|sample\s*too\s*low|sample\s*too\s*high|oor|below\s*range|above\s*range|saturated|overflow|error)\b|^[<>]\s*\d/i;

function normalizeQubitFlagLabel(raw: string): string {
  const s = raw.trim();
  if (/too\s*low/i.test(s) && /out\s*of\s*range/i.test(s)) return 'Out of Range (Too Low)';
  if (/too\s*high/i.test(s) && /out\s*of\s*range/i.test(s)) return 'Out of Range (Too High)';
  if (/out\s*of\s*range|\boor\b/i.test(s)) return 'Out of Range';
  if (/too\s*low|below\s*range|^</i.test(s)) return 'Too Low';
  if (/too\s*high|above\s*range|^>/i.test(s)) return 'Too High';
  return s || 'Out of Range';
}

function normalizeUnitDisplay(unit: string): string {
  const u = unit.trim();
  if (!u) return 'ng/µL';
  return u
    .replace(/uL\b/g, 'µL')
    .replace(/ul\b/g, 'µL')
    .replace(/ug\b/gi, 'µg')
    .replace(/um\b/gi, 'µM');
}

function convertToNgPerUl(
  value: number,
  unit: string,
): { value: number; converted: boolean; unit: string; isMassUnit: boolean } {
  const norm = unit.trim().toLowerCase().replace(/µ|μ/g, 'u');
  if (!norm || norm === 'ng/ul' || norm === 'ug/ml') {
    return { value, converted: false, unit: 'ng/µL', isMassUnit: true };
  }
  if (norm === 'ng/ml' || norm === 'pg/ul') {
    return { value: value * 0.001, converted: true, unit: 'ng/µL', isMassUnit: true };
  }
  if (norm === 'ug/ul' || norm === 'mg/ml') {
    return { value: value * 1000, converted: true, unit: 'ng/µL', isMassUnit: true };
  }
  if (norm === 'pg/ml') {
    return { value: value * 1e-6, converted: true, unit: 'ng/µL', isMassUnit: true };
  }
  return { value, converted: false, unit: normalizeUnitDisplay(unit), isMassUnit: false };
}

interface QubitHeaderMatch {
  rowIndex: number;
  headers: string[];
  hasOrigConc: boolean;
  hasTubeConc: boolean;
  hasAssayName: boolean;
  hasQubitCue: boolean;
  hasStdRfu: boolean;
  hasDilution: boolean;
}

function findQubitHeader(rows: readonly string[][]): QubitHeaderMatch | null {
  const limit = Math.min(rows.length, 25);
  for (let r = 0; r < limit; r++) {
    const headers = rows[r].map((c) => c.trim());
    if (headers.length < 2) continue;

    const joined = headers.join(' | ');
    // Reject obvious non-Qubit formats
    if (/\b(A?260\/A?280|RINe|DIN|OCR|ECAR)\b/i.test(joined)) continue;

    const hasOrigConc = headers.some((h) => /original\s+sample\s+conc/i.test(h));
    const hasQubitTubeConc = headers.some((h) => /qubit\s*®?\s*tube\s+conc/i.test(h));
    const hasAssayConc = headers.some((h) => /\bassay\s+conc\b/i.test(h));
    const hasTubeConc = hasQubitTubeConc || (hasAssayConc && headers.some((h) => /qubit|std\s*1\s*rfu|standard\s*1|sample\s*volume|original\s+sample/i.test(h)));
    const hasAssayName = headers.some((h) => /^assay(\s+name)?$/i.test(h));
    const hasQubitCue = headers.some((h) => /qubit/i.test(h));
    const hasStdRfu = headers.some((h) => /std\s*1\s*rfu|standard\s*1/i.test(h));
    const hasDilution = headers.some((h) => /dilution\s*factor|sample\s*volume/i.test(h));

    if (hasOrigConc || hasTubeConc || (hasAssayName && (hasStdRfu || hasQubitCue))) {
      return {
        rowIndex: r,
        headers,
        hasOrigConc,
        hasTubeConc,
        hasAssayName,
        hasQubitCue,
        hasStdRfu,
        hasDilution,
      };
    }
  }
  return null;
}

function xlsxCellToStr(v: XlsxCellValue | undefined): string {
  if (v === null || v === undefined) return '';
  return String(v);
}

interface QubitExtractedTable {
  rows: string[][];
  hdr: QubitHeaderMatch;
  sourceKind: 'xlsx' | 'csv';
  delim: ',' | '\t' | ';';
  sheetName?: string;
}

function extractQubitTable(
  input: string | Uint8Array,
  maxRows?: number,
): QubitExtractedTable | null {
  if (isZipBytes(input)) {
    try {
      const wb = readXlsxWorkbook(input as Uint8Array, {
        skipSheets: [/^raw$/i, /^amplification\s+data$/i, /^multicomponent\s+data$/i],
        ...(maxRows !== undefined ? { maxRows } : {}),
      });
      for (const sheet of wb.sheets) {
        const strRows = sheet.rows.map((row) => row.map(xlsxCellToStr));
        const hdr = findQubitHeader(strRows);
        if (hdr) {
          return {
            rows: strRows,
            hdr,
            sourceKind: 'xlsx',
            delim: '\t',
            sheetName: sheet.name,
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  const text = decodeInstrumentText(input);
  if (!text.trim() || /^\s*</.test(text)) {
    return null;
  }

  const delim = detectCsvDelimiter(text);
  const rows = parseRfc4180(text, delim);
  const hdr = findQubitHeader(rows);
  if (!hdr) return null;

  return {
    rows,
    hdr,
    sourceKind: 'csv',
    delim,
  };
}

export function detectQubit(
  input: string | Uint8Array,
  filename?: string,
): InstrumentDetection {
  const extracted = extractQubitTable(input, 45);
  if (!extracted) {
    return { matched: false, confidence: 0, summary: 'No Qubit concentration headers detected.' };
  }

  const { rows, hdr, sourceKind } = extracted;
  let confidence = 0.85;
  if (hdr.hasOrigConc && (hdr.hasTubeConc || hdr.hasAssayName || hdr.hasStdRfu)) {
    confidence = 0.97;
  } else if (hdr.hasOrigConc || hdr.hasTubeConc) {
    confidence = 0.91;
  } else if (hdr.hasAssayName && (hdr.hasStdRfu || hdr.hasDilution)) {
    confidence = 0.88;
  }
  if (filename && /qubit/i.test(filename)) {
    confidence = Math.min(0.99, confidence + 0.02);
  }

  const dataRowCount = rows.slice(hdr.rowIndex + 1).filter((r) => r.some((c) => c.trim() !== '')).length;
  if (dataRowCount === 0) {
    return { matched: false, confidence: 0, summary: 'Qubit header found with no measurement rows.' };
  }
  return {
    matched: true,
    confidence,
    summary: `Qubit Fluorometer ${sourceKind.toUpperCase()} (${dataRowCount} measurement rows)`,
  };
}

function findColumnIndex(headers: readonly string[], patterns: readonly RegExp[]): number {
  for (const re of patterns) {
    const idx = headers.findIndex((h) => re.test(h.trim()));
    if (idx >= 0) return idx;
  }
  return -1;
}

export function parseQubit(
  input: string | Uint8Array,
  filename?: string,
): InstrumentImportResult {
  const now = new Date().toISOString();
  const extracted = extractQubitTable(input);
  if (!extracted) {
    throw new Error('Could not locate Qubit header row (expected Original Sample Conc. / Qubit Tube Conc. / Assay Name).');
  }

  const { rows: allRows, hdr, sourceKind, delim } = extracted;
  const headers = hdr.headers;
  const dataRows = allRows
    .slice(hdr.rowIndex + 1)
    .filter((row) => row.some((c) => c.trim().length > 0));
  const decSep: DecimalSeparator =
    sourceKind === 'xlsx' ? '.' : detectDecimalSeparator(dataRows, delim);

  const sampleCol = findColumnIndex(headers, [
    /^sample\s*name$/i,
    /^sample\s*id$/i,
    /^sample$/i,
    /^test\s*name$/i,
    /^name$/i,
  ]);
  const origConcCol = findColumnIndex(headers, [/original\s+sample\s+conc\.?(?:\s*\(|$)/i, /original\s+sample\s+conc/i]);
  const tubeConcCol = findColumnIndex(headers, [
    /qubit\s*®?\s*tube\s+conc\.?(?:\s*\(|$)/i,
    /tube\s+conc/i,
    /assay\s+conc\.?(?:\s*\(|$)/i,
    /assay\s+conc/i,
  ]);
  // Qubit 4 XLSX exports repeat a generic "Units" header immediately after each concentration column
  // (e.g. `Qubit® tube conc. | Units | Original sample conc. | Units`); prefer the adjacent unit column!
  const explicitOrigUnitCol = findColumnIndex(headers, [/original\s+sample\s+conc\.?\s*units?/i]);
  const origUnitCol =
    explicitOrigUnitCol >= 0
      ? explicitOrigUnitCol
      : origConcCol >= 0 && /^units?$/i.test((headers[origConcCol + 1] ?? '').trim())
        ? origConcCol + 1
        : findColumnIndex(headers, [/^units?$/i]);
  const explicitTubeUnitCol = findColumnIndex(headers, [/tube\s+conc\.?\s*units?/i]);
  const tubeUnitCol =
    explicitTubeUnitCol >= 0
      ? explicitTubeUnitCol
      : tubeConcCol >= 0 && /^units?$/i.test((headers[tubeConcCol + 1] ?? '').trim())
        ? tubeConcCol + 1
        : -1;
  const assayCol = findColumnIndex(headers, [/^assay(\s+name)?$/i]);
  const infoCol = findColumnIndex(headers, [/extended\s*info/i, /flag|status|note|comment|alert/i]);

  const useOrig = origConcCol >= 0;
  const concCol = useOrig ? origConcCol : tubeConcCol;
  const unitCol = useOrig ? (origUnitCol >= 0 ? origUnitCol : tubeUnitCol) : tubeUnitCol;

  // Detect unit embedded in header e.g. "Original Sample Conc. (ng/uL)"
  let headerUnit = 'ng/µL';
  if (concCol >= 0) {
    const um = /\(([^)]+)\)|\[([^\]]+)\]/.exec(headers[concCol]);
    if (um) headerUnit = normalizeUnitDisplay(um[1] ?? um[2] ?? 'ng/µL');
  }

  interface ParsedQubitRow {
    sampleName: string;
    assayName: string;
    value: CellValue;
    flagLabel: string | null;
    rawFlagText: string | null;
  }

  const parsedRows: ParsedQubitRow[] = [];
  const warnings: string[] = [];
  const assayNames = new Set<string>();
  let convertedUnitCount = 0;
  let massUnitCount = 0;
  const nonMassUnits = new Set<string>();
  let resolvedUnit = headerUnit;

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const sampleName =
      (sampleCol >= 0 ? row[sampleCol] : row[0])?.trim() || `Sample ${i + 1}`;
    // Skip standard/blank calibration rows if labeled explicitly as Standard 1 / Standard 2
    if (/^std\s*[12]$/i.test(sampleName) || /^standard\s*[12]$/i.test(sampleName)) {
      continue;
    }

    const assayName = assayCol >= 0 ? (row[assayCol] ?? '').trim() : '';
    if (assayName) assayNames.add(assayName);

    const rawConc = concCol >= 0 ? (row[concCol] ?? '').trim() : '';
    const rawTube = tubeConcCol >= 0 ? (row[tubeConcCol] ?? '').trim() : '';
    const rawInfo = infoCol >= 0 ? (row[infoCol] ?? '').trim() : '';
    const rawUnit = unitCol >= 0 ? (row[unitCol] ?? '').trim() : headerUnit;

    const flagSource = [rawConc, rawTube, rawInfo].find((tok) => OOR_FLAG_RE.test(tok));
    const parsedNum = parseLocaleNumber(rawConc, decSep);

    if (flagSource || parsedNum === null) {
      const combinedFlag =
        rawConc && OOR_FLAG_RE.test(rawConc)
          ? rawConc
          : flagSource || rawConc || 'Out of Range';
      const flagLabel = normalizeQubitFlagLabel(combinedFlag);
      parsedRows.push({
        sampleName,
        assayName,
        value: null,
        flagLabel,
        rawFlagText: rawInfo && rawInfo.toUpperCase() !== 'OK' ? `${combinedFlag} (${rawInfo})` : combinedFlag,
      });
      continue;
    }

    const conv = convertToNgPerUl(parsedNum, rawUnit || headerUnit);
    if (conv.isMassUnit) {
      massUnitCount++;
      if (conv.converted) convertedUnitCount++;
      resolvedUnit = 'ng/µL';
    } else {
      nonMassUnits.add(conv.unit);
      if (massUnitCount === 0) {
        resolvedUnit = conv.unit;
      }
    }
    const rounded = conv.value === 0 ? 0 : Number(conv.value.toPrecision(6));
    parsedRows.push({
      sampleName,
      assayName,
      value: rounded,
      flagLabel: null,
      rawFlagText: null,
    });
  }

  if (parsedRows.length === 0) {
    throw new Error('Qubit CSV contained no sample rows after header.');
  }

  if (massUnitCount > 0 && nonMassUnits.size > 0) {
    resolvedUnit = 'ng/µL';
    warnings.push(
      `Incompatible mass (ng/µL) and non-mass/molar (${[...nonMassUnits].join(', ')}) concentration units detected in the same Qubit export; molar values cannot be converted to ng/µL without fragment molecular weight.`,
    );
  }
  if (convertedUnitCount > 0) {
    warnings.push(`Normalized ${convertedUnitCount} measurement(s) to ng/µL.`);
  }

  const grouping = groupSampleLabels(parsedRows.map((r) => r.sampleName));
  const groupColsMap = new Map<string, { id: string; name: string; values: CellValue[]; sampleNames: string[] }>();
  const usedIds = new Set<string>();
  const columnsOrder: string[] = [];

  if (grouping.grouped) {
    for (const grp of grouping.groupOrder) {
      const baseId = `col-${slugifyInstrumentId(grp, `grp-${columnsOrder.length + 1}`)}`;
      let uniqueId = baseId;
      let suffix = 2;
      while (usedIds.has(uniqueId)) {
        uniqueId = `${baseId}-${suffix++}`;
      }
      usedIds.add(uniqueId);
      groupColsMap.set(grp, { id: uniqueId, name: grp, values: [], sampleNames: [] });
      columnsOrder.push(grp);
    }
  } else {
    groupColsMap.set('Samples', {
      id: 'col-samples',
      name: 'Measured Samples',
      values: [],
      sampleNames: [],
    });
    columnsOrder.push('Samples');
  }

  const exclusions: CellExclusion[] = [];
  let exCounter = 0;

  for (let i = 0; i < parsedRows.length; i++) {
    const rec = parsedRows[i];
    const targetGroup = grouping.grouped ? grouping.groupOfIndex[i] : 'Samples';
    const bucket = groupColsMap.get(targetGroup)!;
    const rowIndex = bucket.values.length;
    bucket.values.push(rec.value);
    bucket.sampleNames.push(rec.sampleName);

    if (rec.flagLabel) {
      exCounter++;
      exclusions.push({
        id: `qubit-excl-${exCounter}`,
        cellRef: { columnId: bucket.id, subcolumnIndex: 0, rowIndex },
        active: true,
        source: 'manual',
        ruleDetail: `Instrument flag: ${rec.flagLabel}`,
        reason: `Qubit flagged "${rec.sampleName}" as ${rec.rawFlagText ?? rec.flagLabel}; excluded non-destructively.`,
        timestamp: now,
      });
      warnings.push(`Excluded "${rec.sampleName}": ${rec.rawFlagText ?? rec.flagLabel}`);
    }
  }

  const nonEmptyColumnsOrder = columnsOrder.filter((gName) => {
    const b = groupColsMap.get(gName)!;
    return b.values.some((v) => typeof v === 'number' && Number.isFinite(v));
  });
  if (nonEmptyColumnsOrder.length === 0) {
    throw new Error('Qubit CSV contained no finite numeric concentration values.');
  }
  const keptColumnIds = new Set(nonEmptyColumnsOrder.map((g) => groupColsMap.get(g)!.id));
  const totalAutoExcluded = exclusions.length;
  const keptExclusions = exclusions.filter((e) => keptColumnIds.has(e.cellRef.columnId));

  const assayTitle =
    assayNames.size === 1 ? [...assayNames][0] : assayNames.size > 1 ? 'Nucleic Acid' : 'Qubit';

  const tableId = 'tbl-qubit-conc';
  const table: ColumnTable = {
    id: tableId,
    name: `Qubit ${assayTitle} Concentration`,
    kind: 'column',
    sourceFile: filename,
    yTitle: 'Concentration',
    yUnits: resolvedUnit,
    rowTitles: grouping.grouped
      ? undefined
      : groupColsMap.get('Samples')?.sampleNames,
    columns: nonEmptyColumnsOrder.map((gName) => {
      const b = groupColsMap.get(gName)!;
      return {
        id: b.id,
        name: b.name,
        values: b.values,
      };
    }),
    exclusions: keptExclusions,
    metadata: {
      instrument: 'qubit',
      assayName: assayTitle,
      units: resolvedUnit,
      autoExcludedCount: totalAutoExcluded,
    },
  };

  const ws = createEmptyWorkspace({
    id: `ws-qubit-${slugifyInstrumentId(assayTitle, 'qc')}`,
    name: `Qubit ${assayTitle} QC`,
    description: `Imported Qubit fluorometer concentration measurements (${parsedRows.length} samples, ${exclusions.length} non-destructive QC flag exclusion(s)).`,
    now,
  });
  ws.tables.push(table);

  const analysisIds: string[] = [];
  ws.analyses.push({
    id: 'an-qubit-desc',
    name: 'Descriptive Statistics',
    sourceId: tableId,
    spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
    enabled: true,
  });
  analysisIds.push('an-qubit-desc');

  // Attach statistical group comparison when >= 2 groups have >= 2 valid observations
  const validGroups = table.columns.filter(
    (c) => c.values.filter((v) => typeof v === 'number' && Number.isFinite(v)).length >= 2,
  );
  if (validGroups.length >= 3) {
    const useDunnett = validGroups.length >= 4;
    const ctrlGroup =
      validGroups.find((g) => /^(vehicle|veh|control|ctrl|wt|untreated|mock|dmso)\b/i.test(g.name)) ??
      validGroups[0];
    ws.analyses.push({
      id: 'an-qubit-anova',
      name: useDunnett
        ? `One-Way ANOVA (Dunnett vs ${ctrlGroup.name})`
        : 'One-Way ANOVA (Tukey Post-Hoc)',
      sourceId: tableId,
      spec: {
        kind: 'one_way_anova',
        method: 'ordinary',
        alpha: 0.05,
        columnIds: validGroups.map((g) => g.id),
        postHoc: useDunnett
          ? { method: 'dunnett', family: 'vs_control', controlGroupId: ctrlGroup.id, alpha: 0.05 }
          : { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
      },
      enabled: true,
    });
    analysisIds.push('an-qubit-anova');
  } else if (validGroups.length === 2) {
    ws.analyses.push({
      id: 'an-qubit-ttest',
      name: "Welch's Unpaired t-Test",
      sourceId: tableId,
      spec: {
        kind: 'two_sample_test',
        method: 'welch_t',
        groupAId: validGroups[0].id,
        groupBId: validGroups[1].id,
        alpha: 0.05,
      },
      enabled: true,
    });
    analysisIds.push('an-qubit-ttest');
  }

  const plotId = 'plot-qubit-conc';
  const plot = createDefaultPlotSpec({
    id: plotId,
    name: 'Qubit Concentration',
    title: `Qubit ${assayTitle} Concentration`,
    sourceId: tableId,
    kind: 'column',
    representation: 'points_mean_sd',
    errorBar: 'sd',
    palette: 'okabe_ito',
    journalPreset: 'nature-1col',
    widthMm: 89,
    heightMm: 65,
    xTitle: '',
    yTitle: `Concentration (${resolvedUnit})`,
    analysisIds,
  });
  plot.yAxis.min = 0;
  plot.autoBrackets = validGroups.length >= 2;
  ws.plots.push(plot);

  ws.provenance.push({
    id: 'prov-import-qubit',
    timestamp: now,
    actor: 'importer',
    action: 'import_instrument',
    targetId: tableId,
    summary: `Imported Qubit CSV (${parsedRows.length} samples across ${table.columns.length} group(s); ${exclusions.length} QC exclusion(s))`,
  });

  const evalRes = evaluateWorkspace(ws, { now });
  ws.computedSnapshot = evalRes.snapshot;

  const exclMsg =
    exclusions.length > 0
      ? `, ${exclusions.length} Out-of-Range excluded`
      : '';
  return {
    instrumentId: 'qubit',
    displayName: 'Qubit CSV',
    category: 'nucleic_acid_qc',
    recipeLabel: `Qubit ${assayTitle} · Points + Mean ± SD`,
    summary: `Parsed ${parsedRows.length} samples across ${table.columns.length} group(s) (${resolvedUnit}${exclMsg}).`,
    workspace: ws,
    primaryTableId: tableId,
    primaryPlotId: plotId,
    autoExcludedCount: exclusions.length,
    warnings,
  };
}

export const qubitAdapter: InstrumentAdapter = {
  id: 'qubit',
  displayName: 'Qubit CSV',
  vendorHint: 'Qubit 4 / Qubit Flex Fluorometer',
  category: 'nucleic_acid_qc',
  extensions: ['.csv', '.tsv', '.txt', '.xlsx'],
  sampleFilename: 'qubit-dsdna-hs-qc.csv',
  sampleContent: SAMPLE_QUBIT_CSV,
  detect: detectQubit,
  parse: parseQubit,
};
