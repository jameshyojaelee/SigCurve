/**
 * Clean-Room Incucyte Live-Cell Analysis Time-Course Adapter.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Parses Sartorius Incucyte `.txt` / `.csv` confluence and fluorescence kinetic exports
 * (`Elapsed` time column + grouped replicate or Mean/SEM columns) and automatically builds:
 * 1. XY Kinetic Growth Table (`Elapsed Time (h)` vs `Confluence (%)` / Fluorescence)
 * 2. Logistic / Sigmoidal Growth Nonlinear Regression Fit (`logistic_growth`)
 * 3. Publication-ready XY Growth Plot (Mean ± SD error bars + smooth logistic curve + 95% CI band)
 */

import { evaluateWorkspace } from '@sigcurve/stat-core';
import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type CellExclusion,
  type CellValue,
  type SigCurveWorkspace,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import {
  detectCsvDelimiter,
  detectDecimalSeparator,
  parseLocaleNumber,
  parseRfc4180,
  type DecimalSeparator,
} from '../csv.js';
import {
  decodeInstrumentText,
  inferReplicateGroupName,
  isZipBytes,
  slugifyInstrumentId,
  type InstrumentAdapter,
  type InstrumentDetection,
  type InstrumentImportResult,
} from './types.js';

const QC_FLAG_RE = /^(out\s*of\s*focus|n\/?a|nan|err(?:or)?|over|ovrflw|invalid|--)$/i;
const BARE_ERR_COL_RE = /^(?:std\.?\s*err(?:or)?|std\.?\s*dev(?:iation)?|st\.?\s*dev|sem|sd|error)$/i;
const EXPLICIT_ERR_SUFFIX_RE =
  /(?:^|[\s,_\-\(\[])(?:std\.?\s*err(?:or)?|std\.?\s*dev(?:iation)?|st\.?\s*dev|standard\s*(?:err(?:or)?|dev(?:iation)?)|error)\s*[\)\]]?\s*$/i;
const SHORT_ERR_SUFFIX_RE =
  /^(.+?)(?:[\s,_\-]+|\s*[\(\[]\s*)(sem|sd)\s*[\)\]]?\s*$/i;
const MEAN_SUFFIX_RE = /(?:[\s,_\-]+|\s*[\(\[]\s*)(?:mean|avg|average)\s*[\)\]]?\s*$/i;

function isIncucyteErrorColumn(header: string, allHeaders: readonly string[]): boolean {
  const h = header.trim();
  if (!h) return false;
  if (BARE_ERR_COL_RE.test(h) || EXPLICIT_ERR_SUFFIX_RE.test(h)) return true;
  const m = SHORT_ERR_SUFFIX_RE.exec(h);
  if (!m) return false;
  const base = m[1].trim().toLowerCase();
  if (!base) return false;
  // Only treat trailing SD / SEM as a pre-computed error column when a sibling base column exists
  return allHeaders.some((other) => {
    const ot = other.trim();
    if (!ot || ot === h) return false;
    const normOther = ot.replace(MEAN_SUFFIX_RE, '').trim().toLowerCase();
    return normOther === base;
  });
}

/**
 * Clean-room synthetic Incucyte S3 Live-Cell Phase Confluence export (72 h proliferation assay).
 * 3 conditions × 3 replicate wells (0–72 h every 6 h) with 1 `Out of Focus` QC flag for
 * non-destructive exclusion testing.
 */
export const SAMPLE_INCUCYTE_TXT = `Asset Name\tHeLa_Proliferation_CompoundA_S3
Instrument\tIncucyte S3 Live-Cell Analysis System
Metric\tPhase Object Confluence (Percent)
Plate Map\t96-Well Clear Flat Bottom
Date Time\tElapsed\tVehicle (A1)\tVehicle (A2)\tVehicle (A3)\tCompound A 100 nM (B1)\tCompound A 100 nM (B2)\tCompound A 100 nM (B3)\tCompound A 1 uM (C1)\tCompound A 1 uM (C2)\tCompound A 1 uM (C3)
2026-02-10 09:00\t0\t8.1\t7.8\t8.4\t8.0\t7.9\t8.3\t8.2\t7.7\t8.1
2026-02-10 15:00\t6\t14.4\t13.9\t15.1\t11.8\t11.4\t12.2\t10.1\t9.7\t10.4
2026-02-10 21:00\t12\t24.6\t23.8\t25.5\t17.2\t16.6\t17.8\t12.4\t11.9\t12.8
2026-02-11 03:00\t18\t39.2\t38.0\t40.6\t24.4\t23.6\t25.2\t15.1\t14.5\t15.6
2026-02-11 09:00\t24\t56.1\t54.5\t57.8\t33.4\t32.4\t34.5\t18.1\t17.4\t18.7
2026-02-11 15:00\t30\t71.2\t69.6\t72.9\t43.5\t42.2\t44.8\t21.3\tOut of Focus\t22.0
2026-02-11 21:00\t36\t82.0\t80.5\t83.6\t53.6\t52.1\t55.1\t24.6\t23.8\t25.3
2026-02-12 03:00\t42\t88.6\t87.4\t89.9\t62.4\t60.9\t63.9\t27.7\t26.9\t28.5
2026-02-12 09:00\t48\t92.2\t91.1\t93.3\t69.6\t68.1\t71.1\t30.6\t29.7\t31.4
2026-02-12 15:00\t54\t94.0\t93.1\t94.9\t75.0\t73.6\t76.4\t33.1\t32.2\t33.9
2026-02-12 21:00\t60\t94.9\t94.1\t95.6\t78.8\t77.5\t80.1\t35.1\t34.3\t35.9
2026-02-13 03:00\t66\t95.3\t94.6\t96.0\t81.3\t80.1\t82.5\t36.8\t36.0\t37.5
2026-02-13 09:00\t72\t95.5\t94.9\t96.2\t82.9\t81.8\t84.0\t38.1\t37.3\t38.8
`;

interface IncucyteExtraction {
  rows: string[][];
  headerRowIndex: number;
  elapsedIdx: number;
  dateTimeIdx: number;
  dataColumnIndices: number[];
  decimalSep: DecimalSeparator;
  metadata: Record<string, string>;
  hasMetricCue: boolean;
  hasVendorCue: boolean;
}

function extractIncucyteGrid(input: string | Uint8Array): IncucyteExtraction | null {
  if (isZipBytes(input)) return null;
  const text = decodeInstrumentText(input);
  if (!text.trim()) return null;

  // Quick pre-filter: must contain Elapsed header
  if (!/\bElapsed\b/i.test(text.slice(0, 8000))) return null;

  const delim = detectCsvDelimiter(text);
  const rows = parseRfc4180(text, delim);
  const limit = Math.min(rows.length, 60);

  for (let r = 0; r < limit; r++) {
    const cells = rows[r].map((c) => c.trim());
    const elapsedIdx = cells.findIndex((c) =>
      /^elapsed(?:\s*time)?(?:\s*[\(\[](?:h|hr|hrs|hours?)[\)\]])?$/i.test(c),
    );
    if (elapsedIdx < 0) continue;

    const dateTimeIdx = cells.findIndex((c) => /^date(?:\s*[/&-]?\s*time)?$/i.test(c));
    const dataColumnIndices: number[] = [];
    for (let c = 0; c < cells.length; c++) {
      if (c === elapsedIdx || c === dateTimeIdx) continue;
      if (cells[c].length > 0) dataColumnIndices.push(c);
    }
    if (dataColumnIndices.length < 1) continue;

    const decimalSep: DecimalSeparator = detectDecimalSeparator(rows.slice(r + 1, r + 61), delim);

    // Confirm at least 2 numeric elapsed rows follow
    let numericElapsedCount = 0;
    for (let dr = r + 1; dr < Math.min(rows.length, r + 20); dr++) {
      const ev = parseLocaleNumber(rows[dr]?.[elapsedIdx], decimalSep);
      if (ev !== null) numericElapsedCount++;
    }
    if (numericElapsedCount < 2) continue;

    const metadata: Record<string, string> = {};
    for (let mr = 0; mr < r; mr++) {
      const k = (rows[mr][0] ?? '').replace(/:$/, '').trim();
      const v = (rows[mr][1] ?? '').trim();
      if (k && v) metadata[k] = v;
    }

    const preamble = rows
      .slice(0, r + 1)
      .map((row) => row.join(' '))
      .join('\n');
    const hasVendorCue = /\bincucyte\b/i.test(preamble);
    const hasMetricCue =
      /\b(confluence|phase\s*object|phase\s*area|green\s*(?:object|calibrated|fluorescence|intensity|area|count|confluence)|red\s*(?:object|calibrated|fluorescence|intensity|area|count|confluence)|orange\s*(?:object|fluorescence|intensity)|nir\s*(?:object|fluorescence|intensity)|gcu|rcu|live[-\s]?cell|cell\s*count|object\s*count)\b/i.test(
        preamble,
      );

    return {
      rows,
      headerRowIndex: r,
      elapsedIdx,
      dateTimeIdx,
      dataColumnIndices,
      decimalSep,
      metadata,
      hasMetricCue,
      hasVendorCue,
    };
  }

  return null;
}

const INCUCYTE_WELL_TAG_RE = /^[A-P](?:2[0-4]|1\d|0?[1-9])$/i;
const INCUCYTE_BIO_PROTEIN_PREFIX_RE =
  /\b(cyclin|apo|ifn|hla|annexin|vitamin|collagen|laminin|integrin|tubulin|actin|myosin|keratin|histone|caspase|interferon|complement|factor|isoform|subtype|clade|serotype|strain|variant|class|type|group|chain|subunit|complex|receptor|channel|kinase|cdk|gata|sox|pax|hox|wnt|bmp|fgf|tgf|tnf|il|cd)$/i;

/**
 * Strip `, Image N` suffixes and well coordinate tags like `(A1)`, `[B12]`, `, C3`, `_D4`
 * or replicate tags from an Incucyte column header to infer the condition/well group name.
 */
function inferIncucyteConditionName(header: string): { groupName: string; wellTag?: string } {
  const trimmed = header.trim();

  // Handle Incucyte ZOOM per-image replicate columns like "B2, Image 1" or "Vehicle (A1), Image 2"
  const imgMatch = /^(.+?)(?:,\s*|\s*[\(\[]|\s+|_)(image\s*#?\d+)\s*[\)\]]?$/i.exec(trimmed);
  const baseHeader = imgMatch && imgMatch[1].trim().length >= 1 ? imgMatch[1].trim() : trimmed;
  const imgTag = imgMatch ? imgMatch[2].trim() : undefined;

  const parenWell = /^(.+?)\s*[\(\[]\s*([A-P](?:2[0-4]|1\d|0?[1-9]))\s*[\)\]]$/i.exec(baseHeader);
  if (parenWell && parenWell[1].trim().length >= 1) {
    const wt = parenWell[2].toUpperCase();
    return { groupName: parenWell[1].trim(), wellTag: imgTag ? `${wt} ${imgTag}` : wt };
  }

  // Strip unparenthesized well coordinates after `,`, `_`, or spaced hyphen ` - ` (consistent for 1- and 2-digit wells)
  const sepWell = /^(.+?)([,_\-\s]+)([A-P](?:2[0-4]|1\d|0?[1-9]))$/i.exec(baseHeader);
  if (sepWell && sepWell[1].trim().length >= 2) {
    const prefix = sepWell[1].trim();
    const sep = sepWell[2];
    const wt = sepWell[3].toUpperCase();
    const isSpacedHyphen = /\s-\s|-\s|\s-/.test(sep);
    const isDelimitedWell = sep.includes(',') || sep.includes('_') || isSpacedHyphen;
    if (isDelimitedWell || !INCUCYTE_BIO_PROTEIN_PREFIX_RE.test(prefix)) {
      // For bare space/tight-hyphen single-digit tags like "Apo E3" or "Cyclin D1", be extra conservative
      if (isDelimitedWell || sepWell[3].length >= 3 || /^0/.test(sepWell[3].slice(1))) {
        return { groupName: prefix, wellTag: imgTag ? `${wt} ${imgTag}` : wt };
      }
    }
  }

  // If the remaining base header is a pure well coordinate (e.g., "B2" from "B2, Image 1"), group by well
  if (INCUCYTE_WELL_TAG_RE.test(baseHeader)) {
    return { groupName: baseHeader.toUpperCase(), wellTag: imgTag ?? baseHeader.toUpperCase() };
  }

  return { groupName: inferReplicateGroupName(baseHeader), wellTag: imgTag };
}

function inferMetricMeta(
  metadata: Record<string, string>,
  headers: readonly string[],
): { yTitle: string; yUnits: string } {
  const haystack = `${metadata.Metric ?? ''} ${metadata['Assay Type'] ?? ''} ${headers.join(' ')}`;
  if (/confluence/i.test(haystack) || /phase\s*object/i.test(haystack)) {
    return { yTitle: 'Confluence', yUnits: '%' };
  }
  if (/green|gcu/i.test(haystack)) {
    return { yTitle: 'Green Fluorescence', yUnits: 'GCU × µm²/Image' };
  }
  if (/red|rcu/i.test(haystack)) {
    return { yTitle: 'Red Fluorescence', yUnits: 'RCU × µm²/Image' };
  }
  if (/count|object/i.test(haystack)) {
    return { yTitle: 'Cell Count', yUnits: 'Objects/Image' };
  }
  return { yTitle: 'Confluence', yUnits: '%' };
}

export function detectIncucyte(input: string | Uint8Array, filename?: string): InstrumentDetection {
  const extracted = extractIncucyteGrid(input);
  if (!extracted) {
    return { matched: false, confidence: 0, summary: '' };
  }

  const filenameCue = filename ? /incucyte|confluence|live.?cell/i.test(filename) : false;
  const hasWellPattern = extracted.dataColumnIndices.some((ci) => {
    const h = (extracted.rows[extracted.headerRowIndex][ci] ?? '').trim();
    return (
      /[\(\[]\s*[A-P](?:2[0-4]|1\d|0?[1-9])\s*[\)\]]$/i.test(h) ||
      /(?:[,_]|\s-\s*)[A-P](?:2[0-4]|1\d|0?[1-9])$/i.test(h) ||
      /^[A-P](?:2[0-4]|1\d|0?[1-9])(?:,|\s+image|\s*$)/i.test(h) ||
      /,\s*image\s*#?\d+$/i.test(h)
    );
  });

  if (!extracted.hasVendorCue && !extracted.hasMetricCue && !filenameCue && !hasWellPattern) {
    return { matched: false, confidence: 0, summary: '' };
  }

  let confidence = 0.85;
  if (extracted.hasMetricCue || (extracted.dateTimeIdx >= 0 && hasWellPattern)) confidence = 0.93;
  if (extracted.hasVendorCue || (extracted.hasMetricCue && filenameCue)) confidence = 0.97;

  return {
    matched: true,
    confidence,
    summary: `Incucyte live-cell time-course (${extracted.dataColumnIndices.length} trace columns)`,
  };
}

export function parseIncucyteExport(
  input: string | Uint8Array,
  filename?: string,
  options: { now?: string } = {},
): InstrumentImportResult {
  const now = options.now ?? new Date().toISOString();
  const extracted = extractIncucyteGrid(input);
  if (!extracted) {
    throw new Error('Input is not a recognized Incucyte live-cell time-course export.');
  }

  const { rows, headerRowIndex, elapsedIdx, dataColumnIndices, decimalSep, metadata } = extracted;
  const headerRow = rows[headerRowIndex].map((c) => c.trim());
  const warnings: string[] = [];

  // Filter out separate Std Err / SD summary columns if raw mean columns exist
  const dataColHeaders = dataColumnIndices.map((ci) => headerRow[ci]);
  const activeColIndices = dataColumnIndices.filter(
    (ci) => !isIncucyteErrorColumn(headerRow[ci], dataColHeaders),
  );
  const skippedErrorCols = dataColumnIndices.length - activeColIndices.length;
  if (skippedErrorCols > 0) {
    warnings.push(
      `Detected ${skippedErrorCols} pre-computed Std Err / SD summary column(s); using primary trace columns.`,
    );
  }

  // Group replicate columns by condition name
  const groupOrder: string[] = [];
  const groupCols = new Map<string, Array<{ colIdx: number; label: string }>>();
  for (const ci of activeColIndices) {
    const rawHeader = headerRow[ci];
    const { groupName, wellTag } = inferIncucyteConditionName(rawHeader);
    if (!groupCols.has(groupName)) {
      groupOrder.push(groupName);
      groupCols.set(groupName, []);
    }
    groupCols.get(groupName)!.push({
      colIdx: ci,
      label: wellTag ?? rawHeader,
    });
  }

  const maxReplicates = Math.max(1, ...[...groupCols.values()].map((arr) => arr.length));
  const xValues: CellValue[] = [];
  const rawDataRows: string[][] = [];

  for (let r = headerRowIndex + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.every((c) => c.trim() === '')) continue;
    const elapsed = parseLocaleNumber(row[elapsedIdx], decimalSep);
    if (elapsed === null) continue;
    xValues.push(elapsed);
    rawDataRows.push(row);
  }

  if (xValues.length === 0) {
    throw new Error('Incucyte export contained no numeric Elapsed time rows.');
  }

  const exclusions: CellExclusion[] = [];
  let exCounter = 0;

  const series = groupOrder.map((groupName, gi) => {
    const seriesId = `ser-${gi + 1}-${slugifyInstrumentId(groupName, `cond-${gi + 1}`)}`;
    const cols = groupCols.get(groupName)!;
    const subcolumns: CellValue[][] = Array.from({ length: maxReplicates }, () =>
      Array.from({ length: rawDataRows.length }, () => null),
    );
    const subcolumnLabels = Array.from(
      { length: maxReplicates },
      (_, idx) => cols[idx]?.label ?? `Rep ${idx + 1}`,
    );

    for (let wi = 0; wi < cols.length; wi++) {
      const ci = cols[wi].colIdx;
      for (let ri = 0; ri < rawDataRows.length; ri++) {
        const rawTok = (rawDataRows[ri][ci] ?? '').trim();
        if (rawTok === '') {
          subcolumns[wi][ri] = null;
          continue;
        }
        if (QC_FLAG_RE.test(rawTok)) {
          subcolumns[wi][ri] = null;
          exCounter++;
          exclusions.push({
            id: `ex-incucyte-${exCounter}`,
            cellRef: { columnId: seriesId, subcolumnIndex: wi, rowIndex: ri },
            active: true,
            source: 'manual',
            ruleDetail: `Incucyte QC flag (${rawTok}) in ${cols[wi].label} at t=${xValues[ri]} h`,
            reason: `Instrument image QC flag "${rawTok}" in ${cols[wi].label} at Elapsed ${xValues[ri]} h`,
            timestamp: now,
          });
          continue;
        }
        subcolumns[wi][ri] = parseLocaleNumber(rawTok, decimalSep);
      }
    }

    return {
      id: seriesId,
      name: groupName,
      subcolumns,
      subcolumnLabels,
    };
  });

  // Drop completely empty series (0 finite observations) so descriptive/NLReg never emits NaN
  const nonEmptySeries = series.filter((s) =>
    s.subcolumns.some((sc) => sc.some((v) => typeof v === 'number' && Number.isFinite(v))),
  );
  const droppedEmptyCount = series.length - nonEmptySeries.length;
  if (droppedEmptyCount > 0) {
    warnings.push(`Skipped ${droppedEmptyCount} empty time-course column(s) with no numeric observations.`);
  }
  if (nonEmptySeries.length === 0) {
    throw new Error('Incucyte export contained no finite numeric trace observations.');
  }
  const retainedSeriesIds = new Set(nonEmptySeries.map((s) => s.id));
  const retainedExclusions = exclusions.filter((ex) => retainedSeriesIds.has(ex.cellRef.columnId));

  if (exclusions.length > 0) {
    warnings.push(
      `Auto-excluded ${exclusions.length} QC-flagged imaging timepoint(s) non-destructively.`,
    );
  }

  const { yTitle, yUnits } = inferMetricMeta(metadata, activeColIndices.map((ci) => headerRow[ci]));
  const assetName =
    metadata['Asset Name'] ||
    (filename ? filename.replace(/\.[^.]+$/, '') : 'Incucyte Live-Cell Kinetics');

  const growthTable: XYTable = {
    id: 'tbl-incucyte-growth',
    name: `${assetName} — ${yTitle} Kinetics`,
    kind: 'xy',
    sourceFile: filename,
    xTitle: 'Elapsed Time',
    xUnits: 'h',
    xFormat: 'numbers',
    xValues,
    yTitle,
    yUnits,
    subcolumnFormat: 'replicates',
    subcolumnCount: maxReplicates,
    series: nonEmptySeries,
    exclusions: retainedExclusions,
    metadata: {
      instrument: 'Incucyte',
      metric: metadata.Metric ?? yTitle,
      timepoints: xValues.length,
      conditions: nonEmptySeries.length,
    },
  };

  // Check whether logistic_growth nonlinear regression is appropriate (>=4 positive varied points per series)
  const canFitLogistic =
    xValues.length >= 4 &&
    nonEmptySeries.length <= 12 &&
    nonEmptySeries.every((s) => {
      let validCount = 0;
      let minVal = Number.POSITIVE_INFINITY;
      let maxVal = Number.NEGATIVE_INFINITY;
      for (const sc of s.subcolumns) {
        for (const v of sc) {
          if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
            validCount++;
            if (v < minVal) minVal = v;
            if (v > maxVal) maxVal = v;
          }
        }
      }
      return validCount >= 4 && maxVal - minVal > 1e-6;
    });

  const ws: SigCurveWorkspace = createEmptyWorkspace({
    id: `ws-incucyte-${slugifyInstrumentId(assetName, 'growth')}`,
    name: `Incucyte — ${assetName}`,
    description:
      'Auto-imported Incucyte live-cell kinetic proliferation dataset with Mean ± SD error bars and logistic growth curve fitting.',
    now,
  });

  ws.tables.push(growthTable);

  const analysisId = canFitLogistic ? 'an-incucyte-logistic' : 'an-incucyte-desc';
  ws.analyses.push(
    canFitLogistic
      ? {
          id: analysisId,
          name: 'Logistic Growth Curve Fit (YM, Y0, k)',
          sourceId: growthTable.id,
          spec: {
            kind: 'nonlinear_regression',
            equationId: 'logistic_growth',
            ciMethod: 'asymptotic',
            weighting: 'none',
            robustLoss: 'none',
            alpha: 0.05,
          },
          enabled: true,
        }
      : {
          id: analysisId,
          name: 'Kinetic Growth Descriptive Summary',
          sourceId: growthTable.id,
          spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
          enabled: true,
        },
  );

  const yAxisTitle = yUnits ? `${yTitle} (${yUnits})` : yTitle;
  const plot = createDefaultPlotSpec({
    id: 'plot-incucyte-growth',
    name: 'Live-Cell Kinetic Growth Curve',
    title: `${yTitle} Growth Kinetics`,
    sourceId: growthTable.id,
    kind: 'xy',
    analysisIds: [analysisId],
    errorBar: 'sd',
    palette: 'okabe_ito',
    journalPreset: 'nature-1.5col',
    widthMm: 110,
    heightMm: 72,
    xTitle: 'Elapsed Time (h)',
    yTitle: yAxisTitle,
  });
  plot.showConfidenceBands = true;
  plot.legend = { visible: true, position: 'top_left', frame: false };
  ws.plots.push(plot);

  ws.provenance.push({
    id: 'prov-import-incucyte',
    timestamp: now,
    actor: 'importer',
    action: 'import_instrument',
    summary: `Imported Incucyte time-course (${groupOrder.length} conditions, ${xValues.length} timepoints, ${exclusions.length} QC flag(s))`,
  });

  const evaluated = evaluateWorkspace(ws, { now });
  ws.computedSnapshot = evaluated.snapshot;

  return {
    instrumentId: 'incucyte',
    displayName: 'Incucyte Live-Cell',
    category: 'live_cell',
    recipeLabel: 'XY Kinetic Growth + Logistic Fit',
    summary: `${groupOrder.length} condition(s) across ${xValues.length} timepoints (${xValues[0]}–${xValues[xValues.length - 1]} h) with logistic growth fit`,
    workspace: ws,
    primaryTableId: growthTable.id,
    primaryPlotId: plot.id,
    autoExcludedCount: exclusions.length,
    warnings,
  };
}

export const incucyteAdapter: InstrumentAdapter = {
  id: 'incucyte',
  displayName: 'Incucyte Live-Cell',
  vendorHint: 'Sartorius Incucyte S3 / SX5 / Zoom',
  category: 'live_cell',
  extensions: ['.txt', '.csv', '.tsv'],
  sampleFilename: 'incucyte_confluence_72h.txt',
  sampleContent: SAMPLE_INCUCYTE_TXT,
  detect: detectIncucyte,
  parse: (input, filename) => parseIncucyteExport(input, filename),
};
