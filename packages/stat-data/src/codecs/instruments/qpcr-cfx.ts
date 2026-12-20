/**
 * Clean-Room Bio-Rad CFX96 / CFX384 & Roche LightCycler 480 qPCR `.csv` Adapter.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Features:
 * - Auto-detects Bio-Rad CFX (`Well`, `Fluor`, `Target`, `Sample`, `Cq`) and
 *   Roche LightCycler 480 (`Pos`, `Name`, `Cp`) exports
 * - Non-destructively excludes `N/A` / `NaN` / `Undetermined` wells (`CellExclusion`)
 * - Auto-detects housekeeping gene (`GAPDH` / `ACTB` / `18S` / `RPLP0` / ...) and
 *   control calibrator group (`Vehicle` / `Control` / `WT` / `Untreated` / ...)
 * - Computes Livak 2^(-ΔΔCt) relative expression and outputs a ready-to-plot
 *   Grouped/Column fold-change workspace + statistical test + 1.0× calibrator reference line
 */

import { evaluateWorkspace } from '@sigcurve/stat-core';
import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type CellExclusion,
  type CellValue,
  type ColumnTable,
  type GroupedTable,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import {
  detectCsvDelimiter,
  detectDecimalSeparator,
  parseLocaleNumber,
  parseRfc4180,
} from '../csv.js';
import {
  computeLivakDdCt,
  type ParsedQuantStudioQpcr,
  type QuantStudioWellResult,
} from '../plates.js';
import {
  decodeInstrumentText,
  groupSampleLabels,
  isZipBytes,
  slugifyInstrumentId,
  type InstrumentAdapter,
  type InstrumentDetection,
  type InstrumentImportResult,
} from './types.js';

export const SAMPLE_BIORAD_CFX_CSV = `Well,Fluor,Target,Content,Sample,Biological Set Name,Cq,SQ
A01,SYBR,GAPDH,Unkn,Vehicle,Vehicle,18.42,
A02,SYBR,GAPDH,Unkn,Vehicle,Vehicle,18.51,
A03,SYBR,GAPDH,Unkn,Vehicle,Vehicle,18.38,
A04,SYBR,GAPDH,Unkn,LPS_Stim,LPS_Stim,18.47,
A05,SYBR,GAPDH,Unkn,LPS_Stim,LPS_Stim,18.55,
A06,SYBR,GAPDH,Unkn,LPS_Stim,LPS_Stim,18.41,
A07,SYBR,GAPDH,Unkn,LPS_Drug,LPS_Drug,18.49,
A08,SYBR,GAPDH,Unkn,LPS_Drug,LPS_Drug,18.44,
A09,SYBR,GAPDH,Unkn,LPS_Drug,LPS_Drug,18.52,
B01,SYBR,IL6,Unkn,Vehicle,Vehicle,26.15,
B02,SYBR,IL6,Unkn,Vehicle,Vehicle,26.32,
B03,SYBR,IL6,Unkn,Vehicle,Vehicle,26.08,
B04,SYBR,IL6,Unkn,LPS_Stim,LPS_Stim,22.58,
B05,SYBR,IL6,Unkn,LPS_Stim,LPS_Stim,22.71,
B06,SYBR,IL6,Unkn,LPS_Stim,LPS_Stim,22.49,
B07,SYBR,IL6,Unkn,LPS_Drug,LPS_Drug,24.62,
B08,SYBR,IL6,Unkn,LPS_Drug,LPS_Drug,24.79,
B09,SYBR,IL6,Unkn,LPS_Drug,LPS_Drug,24.55,
C01,SYBR,TNFA,Unkn,Vehicle,Vehicle,25.44,
C02,SYBR,TNFA,Unkn,Vehicle,Vehicle,25.60,
C03,SYBR,TNFA,Unkn,Vehicle,Vehicle,25.38,
C04,SYBR,TNFA,Unkn,LPS_Stim,LPS_Stim,22.42,
C05,SYBR,TNFA,Unkn,LPS_Stim,LPS_Stim,22.58,
C06,SYBR,TNFA,Unkn,LPS_Stim,LPS_Stim,22.36,
C07,SYBR,TNFA,Unkn,LPS_Drug,LPS_Drug,24.31,
C08,SYBR,TNFA,Unkn,LPS_Drug,LPS_Drug,24.48,
C09,SYBR,TNFA,Unkn,LPS_Drug,LPS_Drug,24.22,
D01,SYBR,CXCL10,Unkn,Vehicle,Vehicle,27.18,
D02,SYBR,CXCL10,Unkn,Vehicle,Vehicle,27.35,
D03,SYBR,CXCL10,Unkn,Vehicle,Vehicle,27.12,
D04,SYBR,CXCL10,Unkn,LPS_Stim,LPS_Stim,23.82,
D05,SYBR,CXCL10,Unkn,LPS_Stim,LPS_Stim,23.96,
D06,SYBR,CXCL10,Unkn,LPS_Stim,LPS_Stim,23.74,
D07,SYBR,CXCL10,Unkn,LPS_Drug,LPS_Drug,25.49,
D08,SYBR,CXCL10,Unkn,LPS_Drug,LPS_Drug,25.63,
D09,SYBR,CXCL10,Unkn,LPS_Drug,LPS_Drug,N/A,
H12,SYBR,IL6,NTC,NTC,NTC,N/A,
`;

export const SAMPLE_LIGHTCYCLER_CSV = `Pos,Name,Target,Cp,Status
A1,Control,ACTB,19.12,
A2,Control,ACTB,19.24,
A3,Control,ACTB,19.18,
A4,Treated,ACTB,19.21,
A5,Treated,ACTB,19.15,
A6,Treated,ACTB,19.29,
B1,Control,MYC,24.35,
B2,Control,MYC,24.48,
B3,Control,MYC,24.29,
B4,Treated,MYC,22.14,
B5,Treated,MYC,22.28,
B6,Treated,MYC,22.09,
C1,Control,BCL2,25.10,
C2,Control,BCL2,25.22,
C3,Control,BCL2,25.04,
C4,Treated,BCL2,26.88,
C5,Treated,BCL2,26.95,
C6,Treated,BCL2,NaN,
`;

const HOUSEKEEPING_PATTERNS: readonly RegExp[] = [
  /^gapdh$/i,
  /^actb$/i,
  /^(?:beta|b)[-\s]?actin$/i,
  /^(?:18s|rn18s|18s\s*rrna)$/i,
  /^rplp0$/i,
  /^rpl13a$/i,
  /^hprt1?$/i,
  /^b2m$/i,
  /^tbp$/i,
  /^ppia$/i,
  /^ywhaz$/i,
  /^ubc$/i,
  /^pgk1$/i,
  /^hmbs$/i,
  /^sdha$/i,
];

const CALIBRATOR_PATTERNS: readonly RegExp[] = [
  /^(?:vehicle|veh)$/i,
  /^(?:control|ctrl|con)$/i,
  /^(?:wt|wild[-_\s]?type)$/i,
  /^(?:untreated|untx|mock|dmso|pbs|baseline|naive)$/i,
  /^(?:vehicle|control|ctrl|wt|untreated|mock|dmso)\b/i,
];

const UNDETERMINED_CQ_RE = /^(?:n\/a|na|nan|undetermined|no\s*ct|no\s*cq|-|--|\*+)$/i;
const WELL_ID_RE = /^[A-P]0?\d{1,2}$/i;

type QpcrDialect = 'biorad_cfx' | 'lightcycler_480' | 'biorad_cfx_amp' | 'biorad_cfx_melt';

interface QpcrHeaderMatch {
  dialect: QpcrDialect;
  rowIndex: number;
  headers: string[];
  xColIndex?: number;
  confidence: number;
}

function findQpcrHeader(text: string, rows: readonly string[][]): QpcrHeaderMatch | null {
  // Never steal QuantStudio section-based exports
  if (/^\s*\[Results\]/m.test(text) || /QuantStudio/i.test(text) || /^\s*\[Amplification Data\]/m.test(text)) {
    return null;
  }

  const limit = Math.min(rows.length, 30);
  for (let r = 0; r < limit; r++) {
    const headers = rows[r].map((c) => c.trim());
    if (headers.length < 3) continue;

    const hasWell = headers.some((h) => /^well$/i.test(h));
    const hasFluor = headers.some((h) => /^fluor(?:ophore)?$/i.test(h));
    const hasTarget = headers.some((h) => /^target(?:\s*name)?$/i.test(h));
    const hasSample = headers.some((h) => /^sample(?:\s*name)?$/i.test(h));
    const hasCq = headers.some((h) => /^cq(?:\s*(?:value|mean))?$/i.test(h));
    const hasContent = headers.some((h) => /^content$/i.test(h));

    if (hasCq && (hasWell || hasFluor || hasTarget || hasSample || hasContent)) {
      const cues = [hasWell, hasFluor, hasTarget, hasSample, hasContent].filter(Boolean).length;
      const confidence = cues >= 3 ? 0.97 : cues >= 2 ? 0.93 : 0.88;
      return { dialect: 'biorad_cfx', rowIndex: r, headers, confidence };
    }

    const hasPos = headers.some((h) => /^pos(?:ition)?$/i.test(h));
    const hasName = headers.some((h) => /^name$/i.test(h));
    const hasCp = headers.some((h) => /^cp$/i.test(h));
    const hasNonQpcrCol = headers.some((h) => /\b(time_?h|time\s*\(?h|plasma|pk|dose|auc|cmax)\b/i.test(h));

    if (hasPos && hasName && hasCp && !hasNonQpcrCol) {
      // Confirm LightCycler structure: Pos column has plate well coords (e.g. A1..P24) or LightCycler metadata/columns exist
      const posIdx = headers.findIndex((h) => /^pos(?:ition)?$/i.test(h));
      const hasLcCue =
        /lightcycler|roche|qpcr/i.test(text.slice(0, 2000)) ||
        headers.some((h) => /^(?:include|color|filter|status|standard|call|conc|target|gene|sample)$/i.test(h));
      const sampleDataRows = rows.slice(r + 1, r + 15).filter((row) => row.some((c) => c.trim() !== ''));
      const hasWellPos =
        posIdx >= 0 &&
        sampleDataRows.length > 0 &&
        sampleDataRows.some((row) => WELL_ID_RE.test((row[posIdx] ?? '').trim()));
      if (hasLcCue || hasWellPos) {
        return { dialect: 'lightcycler_480', rowIndex: r, headers, confidence: 0.95 };
      }
    }

    // Bio-Rad CFX Amplification Curve (`["", "Cycle", "A1", "A2", ...]`) or Melt Curve (`["", "Temperature", "A1", "A2", ...]`)
    // Exclude Tecan kinetic tables (`Cycle Nr.` + `Time [s]`) and Incucyte (`Elapsed`)
    if (!headers.some((h) => /^time\s*\[|^elapsed$/i.test(h))) {
      for (const xIdx of [0, 1]) {
        const xHdr = headers[xIdx] ?? '';
        const isCycle = /^cycle$/i.test(xHdr);
        const isTemp = /^temperature(?:\s*\(?°?c\)?)?$/i.test(xHdr);
        if (!isCycle && !isTemp) continue;
        const wellCols = headers.slice(xIdx + 1).filter((h) => WELL_ID_RE.test(h));
        if (wellCols.length < 2) continue;
        const nextRow = rows[r + 1];
        if (!nextRow) continue;
        const decSep = detectDecimalSeparator(rows.slice(r + 1, r + 40), detectCsvDelimiter(text));
        const x0 = parseLocaleNumber(nextRow[xIdx], decSep);
        if (x0 === null) continue;
        const hasNumY = headers
          .slice(xIdx + 1)
          .some((_, off) => parseLocaleNumber(nextRow[xIdx + 1 + off], decSep) !== null);
        if (!hasNumY) continue;
        return {
          dialect: isCycle ? 'biorad_cfx_amp' : 'biorad_cfx_melt',
          rowIndex: r,
          headers,
          xColIndex: xIdx,
          confidence: 0.94,
        };
      }
    }
  }
  return null;
}

export function detectBioRadCfx(
  input: string | Uint8Array,
  filename?: string,
): InstrumentDetection {
  if (isZipBytes(input)) {
    return { matched: false, confidence: 0, summary: 'Binary archive (not Bio-Rad CFX / LightCycler CSV).' };
  }
  const text = decodeInstrumentText(input);
  if (!text.trim() || /^\s*</.test(text)) {
    return { matched: false, confidence: 0, summary: 'Not a Bio-Rad CFX / LightCycler CSV export.' };
  }

  const delim = detectCsvDelimiter(text);
  const rows = parseRfc4180(text, delim);
  const match = findQpcrHeader(text, rows);
  if (!match) {
    return { matched: false, confidence: 0, summary: 'No Bio-Rad CFX (Cq/Amp/Melt) or LightCycler (Cp) headers detected.' };
  }

  let confidence = match.confidence;
  if (filename && /cfx|biorad|bio-rad|lightcycler|qpcr|amplification|melt/i.test(filename)) {
    confidence = Math.min(0.99, confidence + 0.02);
  }
  const label =
    match.dialect === 'lightcycler_480'
      ? 'Roche LightCycler 480 qPCR CSV'
      : match.dialect === 'biorad_cfx_amp'
        ? 'Bio-Rad CFX Amplification Curve CSV'
        : match.dialect === 'biorad_cfx_melt'
          ? 'Bio-Rad CFX Melt Curve CSV'
          : 'Bio-Rad CFX qPCR CSV';
  const rowCount = rows.slice(match.rowIndex + 1).filter((r) => r.some((c) => c.trim() !== '')).length;
  return {
    matched: true,
    confidence,
    summary: `${label} (${rowCount} rows)`,
  };
}

function findCol(headers: readonly string[], patterns: readonly RegExp[]): number {
  for (const re of patterns) {
    const idx = headers.findIndex((h) => re.test(h.trim()));
    if (idx >= 0) return idx;
  }
  return -1;
}

function pickHousekeepingGene(
  targets: readonly string[],
  results: readonly QuantStudioWellResult[],
): { gene: string | null; inferredByVariance: boolean } {
  for (const pat of HOUSEKEEPING_PATTERNS) {
    const found = targets.find((t) => pat.test(t.trim()));
    if (found) return { gene: found, inferredByVariance: false };
  }
  if (targets.length < 2) return { gene: null, inferredByVariance: false };

  // Fallback: lowest SD across valid non-NTC wells
  let bestTarget: string | null = null;
  let bestSd = Number.POSITIVE_INFINITY;
  for (const t of targets) {
    const vals = results
      .filter((r) => r.targetName === t && r.ct !== null && r.task.toUpperCase() !== 'NTC' && r.sampleName.toUpperCase() !== 'NTC')
      .map((r) => r.ct!);
    if (vals.length < 2) continue;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (vals.length - 1));
    if (sd < bestSd) {
      bestSd = sd;
      bestTarget = t;
    }
  }
  return { gene: bestTarget, inferredByVariance: bestTarget !== null };
}

function pickCalibratorSample(samples: readonly string[]): { sample: string; autoMatched: boolean } {
  for (const pat of CALIBRATOR_PATTERNS) {
    const found = samples.find((s) => pat.test(s.trim()));
    if (found) return { sample: found, autoMatched: true };
  }
  return { sample: samples[0] ?? 'Control', autoMatched: false };
}

function buildCfxCurveWorkspace(
  match: QpcrHeaderMatch,
  allRows: readonly string[][],
  delim: ',' | '\t' | ';',
  filename: string | undefined,
  now: string,
): InstrumentImportResult {
  const xCol = match.xColIndex ?? 0;
  const headers = match.headers;
  const dataRows = allRows
    .slice(match.rowIndex + 1)
    .filter((r) => r.some((c) => c.trim().length > 0));
  const decSep = detectDecimalSeparator(dataRows, delim);

  const wellCols: Array<{ colIdx: number; well: string; plateRow: string }> = [];
  for (let c = xCol + 1; c < headers.length; c++) {
    const h = headers[c].trim();
    if (!WELL_ID_RE.test(h)) continue;
    wellCols.push({ colIdx: c, well: h.toUpperCase(), plateRow: h[0].toUpperCase() });
  }

  const rawX: number[] = [];
  const rawY: CellValue[][] = wellCols.map(() => []);
  for (const row of dataRows) {
    const xv = parseLocaleNumber(row[xCol], decSep);
    if (xv === null) continue;
    rawX.push(xv);
    for (let w = 0; w < wellCols.length; w++) {
      rawY[w].push(parseLocaleNumber(row[wellCols[w].colIdx], decSep));
    }
  }

  // Keep only wells with >= 1 finite reading
  const nonEmptyWells: Array<{ well: string; plateRow: string; values: CellValue[] }> = [];
  for (let w = 0; w < wellCols.length; w++) {
    if (rawY[w].some((v) => typeof v === 'number' && Number.isFinite(v))) {
      nonEmptyWells.push({ well: wellCols[w].well, plateRow: wellCols[w].plateRow, values: rawY[w] });
    }
  }
  if (rawX.length === 0 || nonEmptyWells.length === 0) {
    throw new Error('Bio-Rad CFX curve CSV contained no finite numeric readings.');
  }

  // Gently subsample very dense melt curves (> 150 rows) to preserve peaks & snappy SVG rendering
  const maxRows = 150;
  const rowIndices: number[] = [];
  if (rawX.length <= maxRows) {
    for (let i = 0; i < rawX.length; i++) rowIndices.push(i);
  } else {
    const step = (rawX.length - 1) / (maxRows - 1);
    for (let i = 0; i < maxRows; i++) {
      rowIndices.push(Math.round(i * step));
    }
  }
  const xValues: CellValue[] = rowIndices.map((idx) => rawX[idx]);

  const groupByRow = nonEmptyWells.length > 12;
  const series: XYTable['series'] = [];
  let maxSub = 1;

  if (groupByRow) {
    const byRow = new Map<string, Array<{ well: string; values: CellValue[] }>>();
    for (const w of nonEmptyWells) {
      const list = byRow.get(w.plateRow) ?? [];
      list.push({ well: w.well, values: w.values });
      byRow.set(w.plateRow, list);
    }
    const sortedRows = [...byRow.keys()].sort();
    for (const rLetter of sortedRows) {
      const wellsInRow = byRow.get(rLetter)!;
      if (wellsInRow.length > maxSub) maxSub = wellsInRow.length;
      series.push({
        id: `row-${rLetter.toLowerCase()}`,
        name: `Row ${rLetter}`,
        subcolumns: wellsInRow.map((w) => rowIndices.map((idx) => w.values[idx] ?? null)),
        subcolumnLabels: wellsInRow.map((w) => w.well),
      });
    }
  } else {
    for (const w of nonEmptyWells) {
      series.push({
        id: `well-${w.well.toLowerCase()}`,
        name: w.well,
        subcolumns: [rowIndices.map((idx) => w.values[idx] ?? null)],
        subcolumnLabels: [w.well],
      });
    }
  }

  const isAmp = match.dialect === 'biorad_cfx_amp';
  const isDerivMelt = !isAmp && Boolean(filename && /deriv|peak|-d\(/i.test(filename));
  const xTitle = isAmp ? 'Cycle' : 'Temperature';
  const xUnits = isAmp ? undefined : '°C';
  const yTitle = isDerivMelt ? 'Melt Derivative' : 'Fluorescence';
  const yUnits = isDerivMelt ? '-d(RFU)/dT' : 'RFU';

  const tableId = isAmp ? 'tbl-cfx-amp-curve' : 'tbl-cfx-melt-curve';
  const xyTable: XYTable = {
    id: tableId,
    name: isAmp ? 'Bio-Rad CFX Amplification Curves' : 'Bio-Rad CFX Melt Curves',
    kind: 'xy',
    sourceFile: filename,
    xTitle,
    ...(xUnits ? { xUnits } : {}),
    xFormat: 'numbers',
    xValues,
    yTitle,
    yUnits,
    subcolumnFormat: 'replicates',
    subcolumnCount: maxSub,
    series,
    exclusions: [],
    metadata: {
      instrument: 'biorad_cfx',
      dialect: match.dialect,
      wellCount: nonEmptyWells.length,
      groupedByPlateRow: groupByRow,
    },
  };

  const ws = createEmptyWorkspace({
    id: isAmp ? 'ws-cfx-amp' : 'ws-cfx-melt',
    name: isAmp ? 'Bio-Rad CFX Amplification Curves' : 'Bio-Rad CFX Melt Curves',
    description: `${isAmp ? 'Amplification' : 'Melt'} fluorescence profiles across ${nonEmptyWells.length} well(s)${groupByRow ? ` grouped into ${series.length} plate rows` : ''}.`,
    now,
  });
  ws.tables.push(xyTable);

  ws.analyses.push({
    id: 'an-cfx-curve-desc',
    name: 'Curve Intensity Descriptive Statistics',
    sourceId: tableId,
    spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
    enabled: true,
  });

  const plotId = isAmp ? 'plot-cfx-amp' : 'plot-cfx-melt';
  const plot = createDefaultPlotSpec({
    id: plotId,
    name: isAmp ? 'Amplification Curves' : 'Melt Curves',
    title: isAmp ? 'Bio-Rad CFX Amplification Curves' : 'Bio-Rad CFX Melt Curves',
    sourceId: tableId,
    kind: 'xy',
    errorBar: groupByRow ? 'sd' : 'none',
    palette: 'okabe_ito',
    journalPreset: 'nature-1.5col',
    widthMm: 120,
    heightMm: 75,
    xTitle: xUnits ? `${xTitle} (${xUnits})` : xTitle,
    yTitle: `${yTitle} (${yUnits})`,
    analysisIds: ['an-cfx-curve-desc'],
  });
  plot.showConfidenceBands = false;
  plot.legend = { visible: true, position: isAmp ? 'top_left' : 'top_right', frame: false };
  plot.seriesStyles = xyTable.series.map((s) => ({
    seriesId: s.id,
    lineStyle: 'solid',
    lineWidthPt: 1.1,
    symbolSizePt: 1.8,
  }));
  ws.plots.push(plot);

  ws.provenance.push({
    id: 'prov-import-cfx-curve',
    timestamp: now,
    actor: 'importer',
    action: 'import_instrument',
    targetId: tableId,
    summary: `Imported Bio-Rad CFX ${isAmp ? 'Amplification' : 'Melt'} CSV (${nonEmptyWells.length} wells, ${rawX.length} points)`,
  });

  const evalRes = evaluateWorkspace(ws, { now });
  ws.computedSnapshot = evalRes.snapshot;

  return {
    instrumentId: 'biorad_cfx',
    displayName: 'Bio-Rad CFX qPCR',
    category: 'qpcr',
    recipeLabel: isAmp ? 'Bio-Rad CFX · Amplification Curves' : 'Bio-Rad CFX · Melt Curves',
    summary: `Parsed ${nonEmptyWells.length} well ${isAmp ? 'amplification' : 'melt'} curves across ${rawX.length} ${isAmp ? 'cycles' : 'temperature steps'}${groupByRow ? ` (grouped into ${series.length} plate rows)` : ''}.`,
    workspace: ws,
    primaryTableId: tableId,
    primaryPlotId: plotId,
    autoExcludedCount: 0,
    warnings: [],
  };
}

export function parseBioRadCfx(
  input: string | Uint8Array,
  filename?: string,
): InstrumentImportResult {
  const now = new Date().toISOString();
  const text = decodeInstrumentText(input);
  const delim = detectCsvDelimiter(text);
  const allRows = parseRfc4180(text, delim);
  const match = findQpcrHeader(text, allRows);
  if (!match) {
    throw new Error('Could not locate Bio-Rad CFX (Well/Fluor/Target/Sample/Cq or Amp/Melt Curve) or LightCycler (Pos/Name/Cp) header row.');
  }

  if (match.dialect === 'biorad_cfx_amp' || match.dialect === 'biorad_cfx_melt') {
    return buildCfxCurveWorkspace(match, allRows, delim, filename, now);
  }

  const headers = match.headers;
  const dataRows = allRows
    .slice(match.rowIndex + 1)
    .filter((r) => r.some((c) => c.trim().length > 0));
  const decSep = detectDecimalSeparator(dataRows, delim);

  const wellCol = findCol(headers, [/^well$/i, /^pos(?:ition)?$/i]);
  const fluorCol = findCol(headers, [/^fluor(?:ophore)?$/i]);
  const targetCol = findCol(headers, [/^target(?:\s*name)?$/i, /^gene$/i, /^detector$/i]);
  const contentCol = findCol(headers, [/^content$/i, /^task$/i, /^type$/i]);
  const sampleCol = findCol(headers, [/^sample(?:\s*name)?$/i, /^name$/i]);
  const bioSetCol = findCol(headers, [/^biological\s*set\s*name$/i, /^group$/i]);
  const cqCol = findCol(headers, [/^cq(?:\s*value)?$/i, /^cp$/i, /^cq\s*mean$/i]);

  const results: QuantStudioWellResult[] = [];
  const samplesSet = new Set<string>();
  const targetsSet = new Set<string>();
  const undeterminedWells: string[] = [];
  const undeterminedDetail = new Map<string, string>();
  const ntcWells: string[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const well = wellCol >= 0 ? (row[wellCol] ?? '').trim() : `W${i + 1}`;
    const rawSampleCell = sampleCol >= 0 ? (row[sampleCol] ?? '').trim() : '';
    const rawBioSet = bioSetCol >= 0 ? (row[bioSetCol] ?? '').trim() : '';
    // Honor Bio-Rad CFX Biological Set Name as the experimental condition group when populated
    // (while keeping NTC/No Template labels from Sample column intact).
    const sampleCellIsNtc = /^ntc\b/i.test(rawSampleCell) || /^no\s*template/i.test(rawSampleCell);
    const rawSample = (!sampleCellIsNtc && rawBioSet) ? rawBioSet : (rawSampleCell || rawBioSet || '');
    const rawTarget = targetCol >= 0 ? (row[targetCol] ?? '').trim() : '';
    const content = contentCol >= 0 ? (row[contentCol] ?? '').trim() : 'Unkn';
    const fluor = fluorCol >= 0 ? (row[fluorCol] ?? '').trim() : undefined;
    const rawCq = cqCol >= 0 ? (row[cqCol] ?? '').trim() : '';

    if (!rawSample && !rawTarget && !rawCq) continue;

    // Handle LightCycler single-column "Gene:Sample" (split on FIRST colon so "ACTB:Patient:01" keeps "Patient:01")
    let sampleName = rawSample;
    let targetName = rawTarget;
    if (!targetName && sampleName.includes(':')) {
      const colonIdx = sampleName.indexOf(':');
      targetName = sampleName.slice(0, colonIdx).trim();
      sampleName = sampleName.slice(colonIdx + 1).trim();
    }
    if (!targetName) targetName = 'Target';
    if (!sampleName) sampleName = well;

    const isNtc =
      /^ntc$/i.test(content) ||
      /^ntc\b/i.test(sampleName) ||
      /^no\s*template/i.test(sampleName);
    const task = isNtc ? 'NTC' : content || 'Unkn';

    const isUndet = rawCq === '' || UNDETERMINED_CQ_RE.test(rawCq);
    const parsedCq = isUndet ? null : parseLocaleNumber(rawCq, decSep);
    const undetermined = isUndet || parsedCq === null;

    if (isNtc) {
      ntcWells.push(well);
    } else if (undetermined) {
      undeterminedWells.push(well);
      undeterminedDetail.set(well, rawCq || 'Undetermined');
    }

    samplesSet.add(sampleName);
    targetsSet.add(targetName);

    results.push({
      well,
      wellPosition: well,
      sampleName,
      targetName,
      task,
      reporter: fluor,
      ct: parsedCq,
      undetermined,
    });
  }

  if (results.length === 0) {
    throw new Error('qPCR CSV contained no valid well rows.');
  }

  const parsedQpcr: ParsedQuantStudioQpcr = {
    metadata: {
      dialect: match.dialect,
      ...(filename ? { sourceFile: filename } : {}),
    },
    results,
    amplificationData: [],
    samples: [...samplesSet],
    targets: [...targetsSet],
    undeterminedWells,
  };

  const activeSamples = parsedQpcr.samples.filter(
    (s) => !/^ntc\b/i.test(s) && !/^no\s*template/i.test(s),
  );
  const targets = parsedQpcr.targets;
  const metricName = match.dialect === 'lightcycler_480' ? 'Cp' : 'Cq';

  // Build Raw Cq/Cp GroupedTable with non-destructive exclusions for N/A / NaN / Undetermined wells
  let maxRawRep = 1;
  for (const t of targets) {
    for (const s of activeSamples) {
      const cnt = results.filter((r) => r.targetName === t && r.sampleName === s && r.task !== 'NTC').length;
      if (cnt > maxRawRep) maxRawRep = cnt;
    }
  }

  const rawExclusions: CellExclusion[] = [];
  let exCounter = 0;
  const rawGroups = activeSamples.map((sample, si) => {
    const gid = `samp-${si}-${slugifyInstrumentId(sample, `s-${si + 1}`)}`;
    const subcolumns: CellValue[][] = Array.from({ length: maxRawRep }, () => []);
    for (let rIdx = 0; rIdx < targets.length; rIdx++) {
      const target = targets[rIdx];
      const matches = results.filter(
        (r) => r.targetName === target && r.sampleName === sample && r.task !== 'NTC',
      );
      for (let rep = 0; rep < maxRawRep; rep++) {
        const rec = matches[rep];
        if (!rec) {
          subcolumns[rep].push(null);
          continue;
        }
        subcolumns[rep].push(rec.ct);
        if (rec.undetermined || rec.ct === null) {
          exCounter++;
          const rawTok = undeterminedDetail.get(rec.wellPosition) ?? 'Undetermined';
          rawExclusions.push({
            id: `cfx-excl-${exCounter}`,
            cellRef: { columnId: gid, subcolumnIndex: rep, rowIndex: rIdx },
            active: true,
            source: 'manual',
            ruleDetail: `Instrument flag: ${rawTok} ${metricName}`,
            reason: `Well ${rec.wellPosition} (${sample} / ${target}) reported ${rawTok} ${metricName}; excluded non-destructively.`,
            timestamp: now,
          });
          warnings.push(`Excluded well ${rec.wellPosition} (${sample} · ${target}): ${rawTok} ${metricName}`);
        }
      }
    }
    return { id: gid, name: sample, subcolumns };
  });

  if (ntcWells.length > 0) {
    warnings.push(`Filtered ${ntcWells.length} NTC control well(s) (${ntcWells.join(', ')}) from relative expression calculation.`);
  }

  // Filter out empty sample groups (0 finite Cq values across all targets) & empty targets so descriptive stats never emit NaN
  const nonEmptyRawGroups = rawGroups.filter((g) =>
    g.subcolumns.some((sc) => sc.some((v) => typeof v === 'number' && Number.isFinite(v))),
  );
  const keptRawGroupIds = new Set(nonEmptyRawGroups.map((g) => g.id));
  const droppedEmptyRawGroups = rawGroups.length - nonEmptyRawGroups.length;
  if (droppedEmptyRawGroups > 0) {
    warnings.push(
      `Omitted ${droppedEmptyRawGroups} unamplified sample group(s) with 0 finite ${metricName} readings.`,
    );
  }
  const totalAutoExcluded = rawExclusions.length;

  const rawCqTableId = 'tbl-cfx-raw-cq';
  const rawCqTable: GroupedTable = {
    id: rawCqTableId,
    name: `${match.dialect === 'lightcycler_480' ? 'LightCycler' : 'Bio-Rad CFX'} Raw ${metricName}`,
    kind: 'grouped',
    sourceFile: filename,
    rowFactorName: 'Target Gene',
    columnFactorName: 'Sample',
    yTitle: metricName,
    rowLabels: [...targets],
    subcolumnFormat: 'replicates',
    subcolumnCount: maxRawRep,
    groups: nonEmptyRawGroups,
    exclusions: rawExclusions.filter((e) => keptRawGroupIds.has(e.cellRef.columnId)),
    metadata: {
      instrument: 'biorad_cfx',
      dialect: match.dialect,
      autoExcludedCount: totalAutoExcluded,
    },
  };

  if (nonEmptyRawGroups.length === 0) {
    throw new Error(`qPCR CSV contained no finite numeric ${metricName} values across any non-NTC wells.`);
  }

  // Detect housekeeping gene & calibrator group for Livak 2^(-ddCt) using non-empty samples
  const validSampleNames = nonEmptyRawGroups.map((g) => g.name);
  const hk = pickHousekeepingGene(targets, results);
  const cal = pickCalibratorSample(validSampleNames);
  const nonRefTargets = hk.gene ? targets.filter((t) => t !== hk.gene) : [];

  const instrumentTitle =
    match.dialect === 'lightcycler_480' ? 'LightCycler 480 qPCR' : 'Bio-Rad CFX qPCR';
  const ws = createEmptyWorkspace({
    id: 'ws-biorad-cfx-qpcr',
    name: `${instrumentTitle} ΔΔCt Expression`,
    description: hk.gene
      ? `Livak 2⁻ΔΔCt relative expression normalized to ${hk.gene} and calibrated to ${cal.sample}.`
      : `Raw ${metricName} quantification across ${validSampleNames.length} sample group(s).`,
    now,
  });

  if (hk.gene && nonRefTargets.length >= 1) {
    if (hk.inferredByVariance) {
      warnings.push(`Auto-selected "${hk.gene}" as reference gene (lowest across-sample ${metricName} SD).`);
    }
    if (!cal.autoMatched) {
      warnings.push(`Auto-selected "${cal.sample}" as calibrator baseline (1.0×).`);
    }

    const ddct = computeLivakDdCt(parsedQpcr, {
      referenceGene: hk.gene,
      calibratorSample: cal.sample,
      efficiency: 2.0,
      excludeNtc: true,
      outputMode: 'fold_change',
    });
    warnings.push(...ddct.warnings);

    // Filter out empty sample groups and empty target rows from Livak tables to guarantee zero NaN stats
    const keptTargetIndices: number[] = [];
    for (let rIdx = 0; rIdx < ddct.groupedTable.rowLabels.length; rIdx++) {
      const hasFinite = ddct.groupedTable.groups.some((g) =>
        g.subcolumns.some((sc) => {
          const v = sc[rIdx];
          return typeof v === 'number' && Number.isFinite(v);
        }),
      );
      if (hasFinite) keptTargetIndices.push(rIdx);
    }

    const cleanedDdctGroups = ddct.groupedTable.groups
      .map((g) => ({
        ...g,
        subcolumns: g.subcolumns.map((sc) => keptTargetIndices.map((idx) => sc[idx] ?? null)),
      }))
      .filter((g) => g.subcolumns.some((sc) => sc.some((v) => typeof v === 'number' && Number.isFinite(v))));
    const cleanedDdctRowLabels = keptTargetIndices.map((idx) => ddct.groupedTable.rowLabels[idx]);
    const cleanedPerTargetTables: ColumnTable[] = ddct.perTargetTables
      .map((t) => ({
        ...t,
        columns: t.columns.filter((c) => c.values.some((v) => typeof v === 'number' && Number.isFinite(v))),
      }))
      .filter((t) => t.columns.length > 0);

    // Multi-target -> GroupedTable primary; single-target -> ColumnTable primary
    if (cleanedDdctRowLabels.length >= 2 && cleanedDdctGroups.length >= 1) {
      const groupedTableId = 'tbl-cfx-ddct-grouped';
      const groupedTable: GroupedTable = {
        ...ddct.groupedTable,
        id: groupedTableId,
        sourceFile: filename,
        rowLabels: cleanedDdctRowLabels,
        groups: cleanedDdctGroups,
        metadata: {
          ...ddct.groupedTable.metadata,
          instrument: 'biorad_cfx',
          dialect: match.dialect,
        },
      };
      ws.tables.push(groupedTable, rawCqTable, ...cleanedPerTargetTables);

      const analysisIds: string[] = ['an-cfx-desc'];
      ws.analyses.push({
        id: 'an-cfx-desc',
        name: 'Fold-Change Descriptive Statistics',
        sourceId: groupedTableId,
        spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
        enabled: true,
      });

      // Verify sufficient replicates per cell before adding 2-way ANOVA
      const canTwoWay =
        groupedTable.rowLabels.length >= 2 &&
        groupedTable.groups.length >= 2 &&
        groupedTable.rowLabels.every((_, rIdx) =>
          groupedTable.groups.every((g) => {
            let n = 0;
            for (const sub of g.subcolumns) {
              const v = sub[rIdx];
              if (typeof v === 'number' && Number.isFinite(v)) n++;
            }
            return n >= 2;
          }),
        );

      if (canTwoWay) {
        ws.analyses.push({
          id: 'an-cfx-twoway',
          name: 'Two-Way ANOVA (Target × Condition, Tukey)',
          sourceId: groupedTableId,
          spec: {
            kind: 'two_way_anova',
            method: 'ordinary_type3',
            alpha: 0.05,
            postHoc: { method: 'tukey', family: 'within_rows', alpha: 0.05 },
          },
          enabled: true,
        });
        analysisIds.push('an-cfx-twoway');
      }

      const plotId = 'plot-cfx-ddct';
      const plot = createDefaultPlotSpec({
        id: plotId,
        name: 'qPCR Relative Expression (2⁻ΔΔCt)',
        title: `Relative Expression (ref: ${hk.gene}, cal: ${cal.sample})`,
        sourceId: groupedTableId,
        kind: 'grouped',
        representation: 'points_mean_sd',
        errorBar: 'sd',
        palette: 'okabe_ito',
        journalPreset: 'nature-1.5col',
        widthMm: 120,
        heightMm: 75,
        xTitle: 'Target Gene',
        yTitle: 'Relative Expression (2⁻ΔΔCt)',
        analysisIds,
      });
      plot.yAxis.min = 0;
      plot.legend = { visible: cleanedDdctGroups.length <= 10, position: 'top_right', frame: false };
      plot.referenceLines = [
        {
          id: 'cfx-calibrator-baseline',
          axis: 'y',
          value: 1.0,
          label: `${cal.sample} (1.0×)`,
          color: '#64748B',
          dashArray: '1.6 1.2',
          strokeWidthPt: 0.7,
        },
      ];
      ws.plots.push(plot);

      ws.provenance.push({
        id: 'prov-import-cfx',
        timestamp: now,
        actor: 'importer',
        action: 'import_instrument',
        targetId: groupedTableId,
        summary: `Imported ${instrumentTitle} (${results.length} wells; Livak 2⁻ΔΔCt ref=${hk.gene}, cal=${cal.sample}; ${totalAutoExcluded} excluded)`,
      });

      const evalRes = evaluateWorkspace(ws, { now });
      ws.computedSnapshot = evalRes.snapshot;

      return {
        instrumentId: 'biorad_cfx',
        displayName: 'Bio-Rad CFX qPCR',
        category: 'qpcr',
        recipeLabel: `Livak 2⁻ΔΔCt (ref: ${hk.gene} · cal: ${cal.sample})`,
        summary: `Computed 2⁻ΔΔCt for ${cleanedDdctRowLabels.length} target(s) (${cleanedDdctRowLabels.join(', ')}) normalized to ${hk.gene} vs ${cal.sample} (${totalAutoExcluded} undetermined well(s) excluded).`,
        workspace: ws,
        primaryTableId: groupedTableId,
        primaryPlotId: plotId,
        autoExcludedCount: totalAutoExcluded,
        warnings,
      };
    }

    // Single non-reference target -> ColumnTable
    if (cleanedPerTargetTables.length >= 1) {
      const targetTableId = 'tbl-cfx-ddct-target';
      const targetNameLabel = cleanedDdctRowLabels[0] ?? nonRefTargets[0];
      const singleTargetTable: ColumnTable = {
        ...cleanedPerTargetTables[0],
        id: targetTableId,
        sourceFile: filename,
        metadata: {
          ...cleanedPerTargetTables[0].metadata,
          instrument: 'biorad_cfx',
          dialect: match.dialect,
        },
      };
      ws.tables.push(singleTargetTable, rawCqTable);

      const analysisIds: string[] = ['an-cfx-desc'];
      ws.analyses.push({
        id: 'an-cfx-desc',
        name: 'Fold-Change Descriptive Statistics',
        sourceId: targetTableId,
        spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
        enabled: true,
      });

      const validCols = singleTargetTable.columns.filter(
        (c) => c.values.filter((v) => typeof v === 'number' && Number.isFinite(v)).length >= 2,
      );
      if (validCols.length >= 3) {
        ws.analyses.push({
          id: 'an-cfx-anova',
          name: 'One-Way ANOVA (Tukey)',
          sourceId: targetTableId,
          spec: {
            kind: 'one_way_anova',
            method: 'ordinary',
            alpha: 0.05,
            columnIds: validCols.map((c) => c.id),
            postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
          },
          enabled: true,
        });
        analysisIds.push('an-cfx-anova');
      } else if (validCols.length === 2) {
        ws.analyses.push({
          id: 'an-cfx-ttest',
          name: "Welch's Unpaired t-Test",
          sourceId: targetTableId,
          spec: {
            kind: 'two_sample_test',
            method: 'welch_t',
            groupAId: validCols[0].id,
            groupBId: validCols[1].id,
            alpha: 0.05,
          },
          enabled: true,
        });
        analysisIds.push('an-cfx-ttest');
      }

      const plotId = 'plot-cfx-ddct';
      const plot = createDefaultPlotSpec({
        id: plotId,
        name: `${targetNameLabel} Relative Expression`,
        title: `${targetNameLabel} Fold Change (ref: ${hk.gene})`,
        sourceId: targetTableId,
        kind: 'column',
        representation: 'points_mean_sd',
        errorBar: 'sd',
        palette: 'okabe_ito',
        journalPreset: 'nature-1col',
        widthMm: 89,
        heightMm: 65,
        xTitle: singleTargetTable.columns.length >= 4 ? '' : 'Condition',
        yTitle: 'Relative Expression (2⁻ΔΔCt)',
        analysisIds,
      });
      plot.yAxis.min = 0;
      plot.autoBrackets = validCols.length >= 2 && validCols.length <= 4;
      plot.referenceLines = [
        {
          id: 'cfx-calibrator-baseline',
          axis: 'y',
          value: 1.0,
          label: `${cal.sample} (1.0×)`,
          color: '#64748B',
          dashArray: '1.6 1.2',
          strokeWidthPt: 0.7,
        },
      ];
      ws.plots.push(plot);

      ws.provenance.push({
        id: 'prov-import-cfx',
        timestamp: now,
        actor: 'importer',
        action: 'import_instrument',
        targetId: targetTableId,
        summary: `Imported ${instrumentTitle} (${targetNameLabel} normalized to ${hk.gene} vs ${cal.sample})`,
      });

      const evalRes = evaluateWorkspace(ws, { now });
      ws.computedSnapshot = evalRes.snapshot;

      return {
        instrumentId: 'biorad_cfx',
        displayName: 'Bio-Rad CFX qPCR',
        category: 'qpcr',
        recipeLabel: `Livak 2⁻ΔΔCt (${targetNameLabel} / ${hk.gene})`,
        summary: `Computed 2⁻ΔΔCt for ${targetNameLabel} normalized to ${hk.gene} vs ${cal.sample} (${totalAutoExcluded} excluded).`,
        workspace: ws,
        primaryTableId: targetTableId,
        primaryPlotId: plotId,
        autoExcludedCount: totalAutoExcluded,
        warnings,
      };
    }
  }

  // Multi-target fallback (when ΔΔCt could not be computed, e.g. missing calibrator ref Ct):
  // NEVER pool distinct genes into a single ColumnTable — plot `rawCqTable` (GroupedTable: rows=Target Gene, groups=Sample)!
  if (targets.length > 1) {
    warnings.push(
      `Could not compute Livak 2⁻ΔΔCt across ${targets.length} targets; displaying unnormalized Raw ${metricName} grouped by Target Gene and Sample.`,
    );
    ws.tables.push(rawCqTable);
    ws.analyses.push({
      id: 'an-cfx-raw-grouped-desc',
      name: `Raw ${metricName} Descriptive Statistics`,
      sourceId: rawCqTableId,
      spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
      enabled: true,
    });
    const plotId = 'plot-cfx-raw-grouped';
    const plot = createDefaultPlotSpec({
      id: plotId,
      name: `qPCR Raw ${metricName} by Target`,
      title: `${instrumentTitle} Raw ${metricName}`,
      sourceId: rawCqTableId,
      kind: 'grouped',
      representation: 'points_mean_sd',
      errorBar: 'sd',
      palette: 'okabe_ito',
      journalPreset: 'nature-1.5col',
      widthMm: 115,
      heightMm: 70,
      xTitle: 'Target Gene',
      yTitle: metricName,
      analysisIds: ['an-cfx-raw-grouped-desc'],
    });
    plot.legend = { visible: true, position: 'outside_right', frame: false };
    ws.plots.push(plot);

    ws.provenance.push({
      id: 'prov-import-cfx-raw-grouped',
      timestamp: now,
      actor: 'importer',
      action: 'import_instrument',
      targetId: rawCqTableId,
      summary: `Imported ${instrumentTitle} Raw ${metricName} (${targets.length} targets × ${nonEmptyRawGroups.length} sample(s))`,
    });

    const evalRes = evaluateWorkspace(ws, { now });
    ws.computedSnapshot = evalRes.snapshot;

    return {
      instrumentId: 'biorad_cfx',
      displayName: 'Bio-Rad CFX qPCR',
      category: 'qpcr',
      recipeLabel: `${instrumentTitle} · Raw ${metricName} (Multi-Target)`,
      summary: `Parsed raw ${metricName} across ${targets.length} targets and ${nonEmptyRawGroups.length} sample(s) (${totalAutoExcluded} excluded).`,
      workspace: ws,
      primaryTableId: rawCqTableId,
      primaryPlotId: plotId,
      autoExcludedCount: totalAutoExcluded,
      warnings,
    };
  }

  // Single-target fallback: plot Raw Cq/Cp ColumnTable
  if (targets.length === 1) {
    warnings.push(
      `Only one target ("${targets[0] ?? 'Target'}") detected; displaying raw ${metricName} values without ΔΔCt reference normalization.`,
    );
  }
  const nonNtcRows = results.filter((r) => r.task !== 'NTC');
  // If > 16 unlabeled well-IDs (A01..H12), group by plate row (`Row A`..`Row H`) cleanly
  const allWellIds = nonNtcRows.length > 16 && nonNtcRows.every((r) => WELL_ID_RE.test(r.sampleName));
  const grouping = allWellIds
    ? {
        grouped: true,
        groupOrder: [...new Set(nonNtcRows.map((r) => `Row ${r.sampleName[0].toUpperCase()}`))].sort(),
        groupOfIndex: nonNtcRows.map((r) => `Row ${r.sampleName[0].toUpperCase()}`),
      }
    : groupSampleLabels(nonNtcRows.map((r) => r.sampleName));
  const grpOrder = grouping.grouped ? grouping.groupOrder : activeSamples;

  const colMap = new Map<string, { id: string; name: string; values: CellValue[] }>();
  for (let i = 0; i < grpOrder.length; i++) {
    const g = grpOrder[i];
    colMap.set(g, { id: `col-${i}-${slugifyInstrumentId(g, `g-${i + 1}`)}`, name: g, values: [] });
  }
  const colExclusions: CellExclusion[] = [];
  let cEx = 0;
  for (let i = 0; i < nonNtcRows.length; i++) {
    const r = nonNtcRows[i];
    const g = grouping.grouped ? grouping.groupOfIndex[i] : r.sampleName;
    const bucket = colMap.get(g);
    if (!bucket) continue;
    const rowIdx = bucket.values.length;
    bucket.values.push(r.ct);
    if (r.undetermined || r.ct === null) {
      cEx++;
      const rawTok = undeterminedDetail.get(r.wellPosition) ?? 'Undetermined';
      colExclusions.push({
        id: `cfx-raw-excl-${cEx}`,
        cellRef: { columnId: bucket.id, subcolumnIndex: 0, rowIndex: rowIdx },
        active: true,
        source: 'manual',
        ruleDetail: `Instrument flag: ${rawTok} ${metricName}`,
        reason: `Well ${r.wellPosition} (${r.sampleName}) reported ${rawTok} ${metricName}; excluded non-destructively.`,
        timestamp: now,
      });
    }
  }

  // CRITICAL: drop empty columns (0 finite numeric Cq values) so descriptive stats never emit NaN!
  const nonEmptyColOrder = grpOrder.filter((g) => {
    const col = colMap.get(g);
    return col !== undefined && col.values.some((v) => typeof v === 'number' && Number.isFinite(v));
  });
  if (nonEmptyColOrder.length === 0) {
    throw new Error(`qPCR CSV contained no finite numeric ${metricName} values.`);
  }
  const keptColIds = new Set(nonEmptyColOrder.map((g) => colMap.get(g)!.id));
  const keptColExclusions = colExclusions.filter((e) => keptColIds.has(e.cellRef.columnId));

  const rawColId = 'tbl-cfx-raw-col';
  const rawColTable: ColumnTable = {
    id: rawColId,
    name: `${instrumentTitle} Raw ${metricName}`,
    kind: 'column',
    sourceFile: filename,
    yTitle: metricName,
    columns: nonEmptyColOrder.map((g) => colMap.get(g)!),
    exclusions: keptColExclusions,
    metadata: {
      instrument: 'biorad_cfx',
      dialect: match.dialect,
      autoExcludedCount: Math.max(colExclusions.length, totalAutoExcluded),
    },
  };
  ws.tables.push(rawColTable);

  const analysisIds: string[] = ['an-cfx-raw-desc'];
  ws.analyses.push({
    id: 'an-cfx-raw-desc',
    name: `${metricName} Descriptive Statistics`,
    sourceId: rawColId,
    spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
    enabled: true,
  });

  const validCols = rawColTable.columns.filter(
    (c) => c.values.filter((v) => typeof v === 'number' && Number.isFinite(v)).length >= 2,
  );
  if (validCols.length >= 3) {
    ws.analyses.push({
      id: 'an-cfx-raw-anova',
      name: 'One-Way ANOVA (Tukey)',
      sourceId: rawColId,
      spec: {
        kind: 'one_way_anova',
        method: 'ordinary',
        alpha: 0.05,
        columnIds: validCols.map((c) => c.id),
        postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
      },
      enabled: true,
    });
    analysisIds.push('an-cfx-raw-anova');
  } else if (validCols.length === 2) {
    ws.analyses.push({
      id: 'an-cfx-raw-ttest',
      name: "Welch's Unpaired t-Test",
      sourceId: rawColId,
      spec: {
        kind: 'two_sample_test',
        method: 'welch_t',
        groupAId: validCols[0].id,
        groupBId: validCols[1].id,
        alpha: 0.05,
      },
      enabled: true,
    });
    analysisIds.push('an-cfx-raw-ttest');
  }

  const plotId = 'plot-cfx-raw';
  const plot = createDefaultPlotSpec({
    id: plotId,
    name: `qPCR Raw ${metricName}`,
    title: `${instrumentTitle} Raw ${metricName}`,
    sourceId: rawColId,
    kind: 'column',
    representation: 'points_mean_sd',
    errorBar: 'sd',
    palette: 'okabe_ito',
    journalPreset: 'nature-1col',
    widthMm: 89,
    heightMm: 65,
    xTitle: rawColTable.columns.length >= 4 ? '' : 'Condition',
    yTitle: metricName,
    analysisIds,
  });
  plot.autoBrackets = validCols.length >= 2 && validCols.length <= 4;
  ws.plots.push(plot);

  const evalRes = evaluateWorkspace(ws, { now });
  ws.computedSnapshot = evalRes.snapshot;

  const finalExcluded = Math.max(colExclusions.length, totalAutoExcluded);
  return {
    instrumentId: 'biorad_cfx',
    displayName: 'Bio-Rad CFX qPCR',
    category: 'qpcr',
    recipeLabel: `${instrumentTitle} · Raw ${metricName}`,
    summary: `Parsed ${nonNtcRows.length} wells across ${nonEmptyColOrder.length} group(s) (${finalExcluded} undetermined excluded).`,
    workspace: ws,
    primaryTableId: rawColId,
    primaryPlotId: plotId,
    autoExcludedCount: finalExcluded,
    warnings,
  };
}

export const bioRadCfxAdapter: InstrumentAdapter = {
  id: 'biorad_cfx',
  displayName: 'Bio-Rad CFX qPCR',
  vendorHint: 'Bio-Rad CFX96 / CFX384 & Roche LightCycler 480',
  category: 'qpcr',
  extensions: ['.csv', '.tsv', '.txt'],
  sampleFilename: 'biorad-cfx-cytokine-qpcr.csv',
  sampleContent: SAMPLE_BIORAD_CFX_CSV,
  detect: detectBioRadCfx,
  parse: parseBioRadCfx,
};
