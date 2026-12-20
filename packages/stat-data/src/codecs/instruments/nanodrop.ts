/**
 * Clean-Room NanoDrop One / NanoDrop 2000 `.tsv` / `.csv` Adapter.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Features:
 * - Auto-detects NanoDrop UV-Vis exports (`Nucleic Acid` + `A260/A280` + `A260/A230`)
 * - Builds Concentration (`ng/µL`) table + Purity (`A260/A280`, `A260/A230`) tables
 * - Builds a 2-panel Nature 2-column Layout:
 *   - Panel a: Concentration (`ng/µL`, `points_mean_sd`)
 *   - Panel b: `A260/A280` Purity (`points_mean_sd`) with dashed QC reference lines at 1.8 and 2.0
 * - Flags low-purity (`A260/A280 < 1.8`, `A260/A230 < 1.8`) warnings and non-destructively
 *   excludes saturated / out-of-range / invalid readings
 */

import { evaluateWorkspace } from '@sigcurve/stat-core';
import {
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type CellExclusion,
  type CellValue,
  type ColumnTable,
  type GroupedTable,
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

export const SAMPLE_NANODROP_TSV = `Date\tSample ID\tNucleic Acid\tUnit\tA260/A280\tA260/A230\tA260\tA280\tNucleic Acid Factor\tBaseline Correction (nm)
2026-03-14 10:02:11\tTRIzol_1\t284.5\tng/uL\t1.91\t1.88\t7.11\t3.72\t40.0\t340
2026-03-14 10:02:35\tTRIzol_2\t262.1\tng/uL\t1.84\t1.72\t6.55\t3.56\t40.0\t340
2026-03-14 10:02:58\tTRIzol_3\t248.8\tng/uL\t1.64\t1.38\t6.22\t3.79\t40.0\t340
2026-03-14 10:03:20\tTRIzol_4\t271.4\tng/uL\t1.73\t1.52\t6.79\t3.92\t40.0\t340
2026-03-14 10:04:01\tColumn_Kit_1\t196.2\tng/uL\t2.04\t2.12\t4.91\t2.41\t40.0\t340
2026-03-14 10:04:24\tColumn_Kit_2\t212.6\tng/uL\t2.07\t2.18\t5.32\t2.57\t40.0\t340
2026-03-14 10:04:49\tColumn_Kit_3\t188.9\tng/uL\t2.02\t2.06\t4.72\t2.34\t40.0\t340
2026-03-14 10:05:12\tColumn_Kit_4\t204.3\tng/uL\t2.05\t2.14\t5.11\t2.49\t40.0\t340
2026-03-14 10:05:54\tBead_Prep_1\t348.7\tng/uL\t2.06\t2.19\t8.72\t4.23\t40.0\t340
2026-03-14 10:06:18\tBead_Prep_2\t364.2\tng/uL\t2.09\t2.24\t9.11\t4.36\t40.0\t340
2026-03-14 10:06:41\tBead_Prep_3\t336.5\tng/uL\t2.03\t2.11\t8.41\t4.14\t40.0\t340
2026-03-14 10:07:05\tBead_Prep_4\t355.9\tng/uL\t2.08\t2.21\t8.90\t4.28\t40.0\t340
`;

const INVALID_READING_RE = /\b(out\s*of\s*range|saturated|overflow|error|blank|invalid|n\/a|nan)\b/i;

interface NanoDropHeaderMatch {
  rowIndex: number;
  headers: string[];
  hasNucleicAcid: boolean;
  has260280: boolean;
  has260230: boolean;
  hasA260: boolean;
  hasNanoDrop8000Cue: boolean;
}

const RATIO_260_280_RE = /a?\(?260\)?\s*\/\s*a?\(?280\)?/i;
const RATIO_260_230_RE = /a?\(?260\)?\s*\/\s*a?\(?230\)?/i;

function findNanoDropHeader(rows: readonly string[][]): NanoDropHeaderMatch | null {
  const limit = Math.min(rows.length, 30);
  for (let r = 0; r < limit; r++) {
    const headers = rows[r].map((c) => c.trim());
    if (headers.length < 3) continue;

    const hasNucleicAcid = headers.some((h) => /nucleic\s*acid(?:\s*conc)?/i.test(h));
    const has260280 = headers.some((h) => RATIO_260_280_RE.test(h));
    const has260230 = headers.some((h) => RATIO_260_230_RE.test(h));
    const hasA260 = headers.some((h) => /^a?260(?:\s*[\(\[]|$|\s+10mm)|^a?280(?:\s*[\(\[]|$|\s+10mm)/i.test(h));
    const hasConc = headers.some((h) => /^conc(?:entration)?\.?(?:\s*[\(\[]|$)/i.test(h) || /^protein\b/i.test(h));
    const hasUnits = headers.some((h) => /^units?$/i.test(h));
    const hasSampleId = headers.some((h) => /^sample\s*id$/i.test(h));
    const hasCursorCol = headers.some((h) => /^cursor\s*(?:pos\.?|nm|abs\.?)$/i.test(h));
    const hasNanoDrop8000Cue =
      headers.some((h) => /^plate\s*id$/i.test(h)) ||
      hasCursorCol ||
      headers.some((h) => /^a280\s*10mm$/i.test(h));
    const isNanoDrop8000Custom =
      hasNanoDrop8000Cue && hasConc && hasUnits && hasSampleId && hasCursorCol;

    if (
      (hasNucleicAcid && has260280) ||
      (has260280 && has260230) ||
      (has260280 && (hasConc || hasUnits || hasA260 || hasNanoDrop8000Cue)) ||
      isNanoDrop8000Custom
    ) {
      return {
        rowIndex: r,
        headers,
        hasNucleicAcid,
        has260280,
        has260230,
        hasA260,
        hasNanoDrop8000Cue,
      };
    }
  }
  return null;
}

function xlsxCellToStr(v: XlsxCellValue | undefined): string {
  if (v === null || v === undefined) return '';
  return String(v);
}

interface NanoDropExtractedTable {
  rows: string[][];
  hdr: NanoDropHeaderMatch;
  sourceKind: 'xlsx' | 'text';
  delim: ',' | '\t' | ';';
  sheetName?: string;
}

function extractNanoDropTable(
  input: string | Uint8Array,
  maxRows?: number,
): NanoDropExtractedTable | null {
  if (isZipBytes(input)) {
    try {
      const wb = readXlsxWorkbook(input as Uint8Array, {
        skipSheets: [/^raw$/i, /^amplification\s+data$/i, /^multicomponent\s+data$/i],
        ...(maxRows !== undefined ? { maxRows } : {}),
      });
      for (const sheet of wb.sheets) {
        const strRows = sheet.rows.map((row) => row.map(xlsxCellToStr));
        const hdr = findNanoDropHeader(strRows);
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
  const hdr = findNanoDropHeader(rows);
  if (!hdr) return null;

  return {
    rows,
    hdr,
    sourceKind: 'text',
    delim,
  };
}

export function detectNanoDrop(
  input: string | Uint8Array,
  filename?: string,
): InstrumentDetection {
  const extracted = extractNanoDropTable(input, 50);
  if (!extracted) {
    return { matched: false, confidence: 0, summary: 'No NanoDrop A260/A280 headers detected.' };
  }

  const { rows, hdr, sourceKind } = extracted;
  let confidence = 0.88;
  if (hdr.hasNucleicAcid && hdr.has260280 && hdr.has260230) {
    confidence = 0.97;
  } else if (hdr.has260280 && hdr.has260230 && hdr.hasA260) {
    confidence = 0.95;
  } else if (hdr.hasNanoDrop8000Cue) {
    confidence = hdr.has260280 ? 0.94 : 0.92;
  } else if (hdr.has260280 && hdr.has260230) {
    confidence = 0.92;
  }
  if (filename && /nanodrop/i.test(filename)) {
    confidence = Math.min(0.99, confidence + 0.02);
  }

  const dataRows = rows.slice(hdr.rowIndex + 1).filter((r) => r.some((c) => c.trim() !== '')).length;
  if (dataRows === 0) {
    return { matched: false, confidence: 0, summary: 'NanoDrop header found with no measurement rows.' };
  }
  const fmtTag = sourceKind === 'xlsx' ? 'XLSX ' : '';
  return {
    matched: true,
    confidence,
    summary: `NanoDrop UV-Vis Spectrophotometer ${fmtTag}export (${dataRows} samples)`,
  };
}

function findCol(headers: readonly string[], patterns: readonly RegExp[]): number {
  for (const re of patterns) {
    const idx = headers.findIndex((h) => re.test(h.trim()));
    if (idx >= 0) return idx;
  }
  return -1;
}

function findAllCols(headers: readonly string[], pattern: RegExp): number[] {
  const out: number[] = [];
  for (let i = 0; i < headers.length; i++) {
    if (pattern.test(headers[i].trim())) out.push(i);
  }
  return out;
}

function normalizeUnit(u: string): string {
  const s = u.trim();
  if (!s) return 'ng/µL';
  return s.replace(/uL\b/gi, 'µL').replace(/ul\b/g, 'µL').replace(/ug\b/gi, 'µg').replace(/ml\b/g, 'mL');
}

function convertNanoDropUnit(
  value: number,
  rawUnit: string,
  targetIsMgPerMl: boolean,
): { value: number; converted: boolean; unit: string } {
  const norm = rawUnit.trim().toLowerCase().replace(/µ|μ/g, 'u');
  if (targetIsMgPerMl) {
    if (!norm || norm === 'mg/ml' || norm === 'ug/ul' || norm === 'g/l') {
      return { value, converted: false, unit: 'mg/mL' };
    }
    if (norm === 'ug/ml' || norm === 'ng/ul') {
      return { value: value * 0.001, converted: true, unit: 'mg/mL' };
    }
    if (norm === 'ng/ml' || norm === 'pg/ul') {
      return { value: value * 1e-6, converted: true, unit: 'mg/mL' };
    }
    return { value, converted: false, unit: normalizeUnit(rawUnit) };
  }
  // Canonical nucleic acid unit: ng/µL (= µg/mL)
  if (!norm || norm === 'ng/ul' || norm === 'ug/ml') {
    return { value, converted: false, unit: 'ng/µL' };
  }
  if (norm === 'ug/ul' || norm === 'mg/ml' || norm === 'g/l') {
    return { value: value * 1000, converted: true, unit: 'ng/µL' };
  }
  if (norm === 'ng/ml' || norm === 'pg/ul') {
    return { value: value * 0.001, converted: true, unit: 'ng/µL' };
  }
  if (norm === 'pg/ml') {
    return { value: value * 1e-6, converted: true, unit: 'ng/µL' };
  }
  return { value, converted: false, unit: normalizeUnit(rawUnit) };
}

export function parseNanoDrop(
  input: string | Uint8Array,
  filename?: string,
): InstrumentImportResult {
  const now = new Date().toISOString();
  const extracted = extractNanoDropTable(input);
  if (!extracted) {
    throw new Error('Could not locate NanoDrop header row (expected Nucleic Acid / Conc. + A260/A280).');
  }

  const { rows: allRows, hdr, sourceKind, delim } = extracted;
  const headers = hdr.headers;
  const dataRows = allRows
    .slice(hdr.rowIndex + 1)
    .filter((r) => r.some((c) => c.trim().length > 0));
  const decSep: DecimalSeparator =
    sourceKind === 'xlsx' ? '.' : detectDecimalSeparator(dataRows, delim);

  const sampleCol = findCol(headers, [
    /^sample\s*id$/i,
    /^sample\s*name$/i,
    /^sample$/i,
    /^name$/i,
  ]);
  const concCol = findCol(headers, [
    /^nucleic\s*acid(?:\s*conc(?:entration)?\.?)?(?:\s*[\(\[]|$)/i,
    /nucleic\s*acid/i,
    /^protein(?:\s*a280|\s*conc(?:entration)?\.?)?(?:\s*[\(\[]|$)/i,
    /^protein\b/i,
    /^conc(?:entration)?\.?(?:\s*[\(\[]|$)/i,
  ]);
  const unitCol = findCol(headers, [/^unit$/i, /^units$/i]);
  const r260280Cols = findAllCols(headers, RATIO_260_280_RE);
  const r260230Cols = findAllCols(headers, RATIO_260_230_RE);
  // NanoDrop 8000 Custom method exports embed purity ratios under Formula Name N / Formula N / Formula Value N
  const formulaTriples: Array<{ nameCol: number; exprCol: number; valCol: number }> = [];
  for (let i = 0; i < headers.length; i++) {
    const m = /^formula\s*name\s*(\d+)?$/i.exec(headers[i]);
    if (!m) continue;
    const suffix = m[1] ? `\\s*${m[1]}` : '';
    const exprCol = headers.findIndex((h) => new RegExp(`^formula${suffix}$`, 'i').test(h));
    const valCol = headers.findIndex((h) => new RegExp(`^formula\\s*value${suffix}$`, 'i').test(h));
    if (valCol >= 0) {
      formulaTriples.push({ nameCol: i, exprCol, valCol });
    }
  }

  let headerConcUnit = '';
  if (concCol >= 0) {
    const um = /\(([^)]+)\)|\[([^\]]+)\]/.exec(headers[concCol]);
    if (um) headerConcUnit = (um[1] ?? um[2] ?? '').trim();
  }

  const hasNucleicAcidHeader = headers.some((h) => /nucleic\s*acid/i.test(h));
  const hasProteinHeader = headers.some(
    (h) => /^a280\s*10mm$/i.test(h) || /^mol\.?\s*wt/i.test(h) || /^protein\b/i.test(h) || /^e1%$/i.test(h),
  );
  const hasStandaloneA280 = headers.some((h) => /^a?280(?:\s*[\(\[]|\s+10mm|$)/i.test(h));
  const hasStandaloneA260 = headers.some((h) => /^a?260(?:\s*[\(\[]|\s+10mm|$)/i.test(h));
  const hasA280WithoutA260 = hasStandaloneA280 && !hasStandaloneA260;

  let mgMlRowCount = 0;
  let ngUlRowCount = 0;
  for (const row of dataRows) {
    const sName = (sampleCol >= 0 ? row[sampleCol] : row[0])?.trim() || '';
    if (/^blank$/i.test(sName)) continue;
    const rawConc = concCol >= 0 ? (row[concCol] ?? '').trim() : '';
    if (INVALID_READING_RE.test(rawConc)) continue;
    const num = parseLocaleNumber(rawConc, decSep);
    if (num === null || num < 0) continue;
    const u = ((unitCol >= 0 && row[unitCol]?.trim()) ? row[unitCol].trim() : headerConcUnit)
      .toLowerCase()
      .replace(/µ|μ/g, 'u');
    if (u === 'mg/ml' || u === 'ug/ul' || u === 'g/l') mgMlRowCount++;
    else if (u === 'ng/ul' || u === 'ug/ml' || u === 'ng/ml' || u === 'pg/ul') ngUlRowCount++;
  }
  const mgMlPredominates =
    (mgMlRowCount > 0 && mgMlRowCount >= ngUlRowCount) ||
    (mgMlRowCount === 0 &&
      ngUlRowCount === 0 &&
      /^(?:mg\/ml|ug\/ul|g\/l)$/i.test(headerConcUnit.replace(/µ|μ/g, 'u')));
  const isProteinA280 =
    hasProteinHeader || (!hasNucleicAcidHeader && (hasA280WithoutA260 || mgMlPredominates));

  const canonicalUnit = isProteinA280 ? 'mg/mL' : 'ng/µL';
  const initialUnitLabel = headerConcUnit ? normalizeUnit(headerConcUnit) : canonicalUnit;
  let unitLabel = initialUnitLabel;

  interface ParsedNanoDropRow {
    sampleName: string;
    conc: CellValue;
    concFlag: string | null;
    a260280: CellValue;
    a260230: CellValue;
  }

  const parsed: ParsedNanoDropRow[] = [];
  const warnings: string[] = [];
  let convertedUnitCount = 0;

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const sampleName =
      (sampleCol >= 0 ? row[sampleCol] : row[0])?.trim() || `Sample ${i + 1}`;
    // Skip blank calibration rows
    if (/^blank$/i.test(sampleName)) continue;

    const rowUnit = (unitCol >= 0 && row[unitCol]?.trim()) ? row[unitCol].trim() : initialUnitLabel;

    const rawConc = concCol >= 0 ? (row[concCol] ?? '').trim() : '';
    const isRawInvalid = INVALID_READING_RE.test(rawConc);
    const concNumRaw = isRawInvalid ? null : parseLocaleNumber(rawConc, decSep);
    let concNum: number | null = concNumRaw;
    if (concNumRaw !== null && concNumRaw >= 0) {
      const conv = convertNanoDropUnit(concNumRaw, rowUnit, isProteinA280);
      concNum = conv.value === 0 ? 0 : Number(conv.value.toPrecision(6));
      if (conv.converted) convertedUnitCount++;
      unitLabel = conv.unit;
    }

    let r280Num: number | null = null;
    for (const cIdx of r260280Cols) {
      const candidate = parseLocaleNumber(row[cIdx], decSep);
      if (candidate !== null && Number.isFinite(candidate)) {
        r280Num = candidate;
        break;
      }
    }
    let r230Num: number | null = null;
    for (const cIdx of r260230Cols) {
      const candidate = parseLocaleNumber(row[cIdx], decSep);
      if (candidate !== null && Number.isFinite(candidate)) {
        r230Num = candidate;
        break;
      }
    }
    if ((r280Num === null || r230Num === null) && formulaTriples.length > 0) {
      for (const ft of formulaTriples) {
        const fName = (row[ft.nameCol] ?? '').trim();
        const fExpr = ft.exprCol >= 0 ? (row[ft.exprCol] ?? '').trim() : '';
        const fVal = parseLocaleNumber(row[ft.valCol], decSep);
        if (fVal === null || !Number.isFinite(fVal)) continue;
        if (r280Num === null && (RATIO_260_280_RE.test(fName) || RATIO_260_280_RE.test(fExpr))) {
          r280Num = fVal;
        } else if (r230Num === null && (RATIO_260_230_RE.test(fName) || RATIO_260_230_RE.test(fExpr))) {
          r230Num = fVal;
        }
      }
    }

    let concFlag: string | null = null;
    let concVal: CellValue = concNum;

    if (INVALID_READING_RE.test(rawConc) || concNum === null) {
      concFlag = rawConc || 'Invalid reading';
      concVal = null;
    } else if (concNum < 0) {
      concFlag = `Negative concentration (${concNum})`;
      concVal = null;
    }

    if (!isProteinA280 && r280Num !== null && r280Num < 1.8) {
      warnings.push(
        `Low purity warning — "${sampleName}": A260/A280 = ${r280Num.toFixed(2)} (< 1.80; possible protein or phenol carryover).`,
      );
    }
    if (!isProteinA280 && r230Num !== null && r230Num < 1.8) {
      warnings.push(
        `Low purity warning — "${sampleName}": A260/A230 = ${r230Num.toFixed(2)} (< 1.80; possible guanidine/salt or organic carryover).`,
      );
    }

    parsed.push({
      sampleName,
      conc: concVal,
      concFlag,
      a260280: r280Num,
      a260230: r230Num,
    });
  }

  if (parsed.length === 0) {
    throw new Error('NanoDrop export contained no sample measurements.');
  }

  if (convertedUnitCount > 0) {
    unitLabel = canonicalUnit;
    warnings.push(`Normalized ${convertedUnitCount} NanoDrop concentration measurement(s) to ${canonicalUnit}.`);
  }

  const grouping = groupSampleLabels(parsed.map((r) => r.sampleName));
  const groupsOrder = grouping.grouped ? grouping.groupOrder : ['Samples'];

  const concColsMap = new Map<string, { id: string; name: string; values: CellValue[]; sampleNames: string[] }>();
  const r280ColsMap = new Map<string, { id: string; name: string; values: CellValue[] }>();
  const r230ColsMap = new Map<string, { id: string; name: string; values: CellValue[] }>();
  const usedIds = new Set<string>();

  for (let gi = 0; gi < groupsOrder.length; gi++) {
    const g = groupsOrder[gi];
    const baseId = grouping.grouped ? `col-${slugifyInstrumentId(g, `g-${gi + 1}`)}` : 'col-samples';
    let uid = baseId;
    let suffix = 2;
    while (usedIds.has(uid)) {
      uid = `${baseId}-${suffix++}`;
    }
    usedIds.add(uid);
    concColsMap.set(g, {
      id: uid,
      name: grouping.grouped ? g : 'Measured Samples',
      values: [],
      sampleNames: [],
    });
    r280ColsMap.set(g, {
      id: uid,
      name: grouping.grouped ? g : 'Measured Samples',
      values: [],
    });
    r230ColsMap.set(g, {
      id: uid,
      name: grouping.grouped ? g : 'Measured Samples',
      values: [],
    });
  }

  const concExclusions: CellExclusion[] = [];
  let exCounter = 0;

  for (let i = 0; i < parsed.length; i++) {
    const rec = parsed[i];
    const grp = grouping.grouped ? grouping.groupOfIndex[i] : 'Samples';
    const cBucket = concColsMap.get(grp)!;
    const rowIdx = cBucket.values.length;
    cBucket.values.push(rec.conc);
    cBucket.sampleNames.push(rec.sampleName);
    r280ColsMap.get(grp)!.values.push(rec.a260280);
    r230ColsMap.get(grp)!.values.push(rec.a260230);

    if (rec.concFlag) {
      exCounter++;
      concExclusions.push({
        id: `nanodrop-excl-${exCounter}`,
        cellRef: { columnId: cBucket.id, subcolumnIndex: 0, rowIndex: rowIdx },
        active: true,
        source: 'manual',
        ruleDetail: `Instrument flag: ${rec.concFlag}`,
        reason: `NanoDrop flagged "${rec.sampleName}" (${rec.concFlag}); excluded non-destructively.`,
        timestamp: now,
      });
      warnings.push(`Excluded "${rec.sampleName}": ${rec.concFlag}`);
    }
  }

  // Filter out completely empty groups (0 finite numeric values) so descriptive stats never emit NaN
  const nonEmptyConcGroups = groupsOrder.filter((g) =>
    concColsMap.get(g)!.values.some((v) => typeof v === 'number' && Number.isFinite(v)),
  );
  const nonEmpty280Groups = groupsOrder.filter((g) =>
    r280ColsMap.get(g)!.values.some((v) => typeof v === 'number' && Number.isFinite(v)),
  );
  if (nonEmptyConcGroups.length === 0 && nonEmpty280Groups.length === 0) {
    throw new Error('NanoDrop export contained no finite numeric concentration or purity measurements.');
  }

  const keptConcColIds = new Set(nonEmptyConcGroups.map((g) => concColsMap.get(g)!.id));
  const keptConcExclusions = concExclusions.filter((e) => keptConcColIds.has(e.cellRef.columnId));

  // 1. Concentration ColumnTable
  const concTableId = 'tbl-nanodrop-conc';
  const hasConcTable = nonEmptyConcGroups.length > 0;
  const concTable: ColumnTable = {
    id: concTableId,
    name: isProteinA280 ? 'NanoDrop Protein Concentration' : 'NanoDrop Nucleic Acid Concentration',
    kind: 'column',
    sourceFile: filename,
    yTitle: 'Concentration',
    yUnits: unitLabel,
    rowTitles: grouping.grouped ? undefined : concColsMap.get('Samples')?.sampleNames,
    columns: nonEmptyConcGroups.map((g) => {
      const b = concColsMap.get(g)!;
      return { id: b.id, name: b.name, values: b.values };
    }),
    exclusions: keptConcExclusions,
    metadata: {
      instrument: 'nanodrop',
      units: unitLabel,
      autoExcludedCount: concExclusions.length,
    },
  };

  // 2. A260/A280 Purity ColumnTable (drives Panel b directly when finite values exist)
  const hasPurity280 = nonEmpty280Groups.length > 0;
  const purity280TableId = 'tbl-nanodrop-a260-280';
  const purity280Table: ColumnTable = {
    id: purity280TableId,
    name: 'NanoDrop A260/A280 Purity',
    kind: 'column',
    sourceFile: filename,
    yTitle: 'A260/A280 Ratio',
    rowTitles: grouping.grouped ? undefined : concColsMap.get('Samples')?.sampleNames,
    columns: nonEmpty280Groups.map((g) => {
      const b = r280ColsMap.get(g)!;
      return { id: b.id, name: b.name, values: b.values };
    }),
    exclusions: [],
    metadata: { instrument: 'nanodrop', metric: 'A260/A280' },
  };

  // 3. Combined Purity GroupedTable (A260/A280 & optional A260/A230)
  const has230 = nonEmpty280Groups.some((g) =>
    r230ColsMap.get(g)!.values.some((v) => typeof v === 'number' && Number.isFinite(v)),
  );
  const maxRep = Math.max(1, ...nonEmpty280Groups.map((g) => r280ColsMap.get(g)!.values.length));
  const purityGroupedTableId = 'tbl-nanodrop-purity';
  const purityGroupedTable: GroupedTable = {
    id: purityGroupedTableId,
    name: has230 ? 'NanoDrop Purity Ratios (A260/A280 & A260/A230)' : 'NanoDrop Purity Ratio (A260/A280)',
    kind: 'grouped',
    sourceFile: filename,
    rowFactorName: 'Purity Ratio',
    columnFactorName: grouping.grouped ? 'Condition' : 'Samples',
    yTitle: 'Absorbance Ratio',
    rowLabels: has230 ? ['A260/A280', 'A260/A230'] : ['A260/A280'],
    subcolumnFormat: 'replicates',
    subcolumnCount: maxRep,
    groups: nonEmpty280Groups.map((g) => {
      const b280 = r280ColsMap.get(g)!;
      const b230 = r230ColsMap.get(g)!;
      const subcolumns: CellValue[][] = [];
      for (let rep = 0; rep < maxRep; rep++) {
        subcolumns.push(
          has230 ? [b280.values[rep] ?? null, b230.values[rep] ?? null] : [b280.values[rep] ?? null],
        );
      }
      return { id: b280.id, name: b280.name, subcolumns };
    }),
    exclusions: [],
    metadata: { instrument: 'nanodrop', metrics: has230 ? 'A260/A280,A260/A230' : 'A260/A280' },
  };

  const ws = createEmptyWorkspace({
    id: 'ws-nanodrop-qc',
    name: isProteinA280 ? 'NanoDrop Protein A280 QC' : 'NanoDrop Nucleic Acid Concentration & Purity QC',
    description: `NanoDrop UV-Vis QC across ${parsed.length} samples (${Math.max(nonEmptyConcGroups.length, nonEmpty280Groups.length)} group(s)).`,
    now,
  });
  if (hasConcTable) ws.tables.push(concTable);
  if (hasPurity280) ws.tables.push(purity280Table, purityGroupedTable);

  // Analyses
  const concAnalysisIds: string[] = [];
  const validConcGroups = hasConcTable
    ? concTable.columns.filter(
        (c) => c.values.filter((v) => typeof v === 'number' && Number.isFinite(v)).length >= 2,
      )
    : [];
  if (hasConcTable) {
    concAnalysisIds.push('an-nanodrop-conc-desc');
    ws.analyses.push({
      id: 'an-nanodrop-conc-desc',
      name: 'Concentration Descriptive Statistics',
      sourceId: concTableId,
      spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
      enabled: true,
    });

    if (validConcGroups.length >= 3) {
      ws.analyses.push({
        id: 'an-nanodrop-conc-anova',
        name: 'Concentration One-Way ANOVA (Tukey)',
        sourceId: concTableId,
        spec: {
          kind: 'one_way_anova',
          method: 'ordinary',
          alpha: 0.05,
          columnIds: validConcGroups.map((g) => g.id),
          postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
        },
        enabled: true,
      });
      concAnalysisIds.push('an-nanodrop-conc-anova');
    } else if (validConcGroups.length === 2) {
      ws.analyses.push({
        id: 'an-nanodrop-conc-ttest',
        name: "Concentration Welch's t-Test",
        sourceId: concTableId,
        spec: {
          kind: 'two_sample_test',
          method: 'welch_t',
          groupAId: validConcGroups[0].id,
          groupBId: validConcGroups[1].id,
          alpha: 0.05,
        },
        enabled: true,
      });
      concAnalysisIds.push('an-nanodrop-conc-ttest');
    }
  }

  if (hasPurity280) {
    ws.analyses.push({
      id: 'an-nanodrop-purity-desc',
      name: 'A260/A280 Purity Descriptive Statistics',
      sourceId: purity280TableId,
      spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
      enabled: true,
    });
  }

  // Panel a: Concentration plot
  const concPlotId = 'plot-nanodrop-conc';
  const defaultXTitle =
    nonEmptyConcGroups.length >= 4 ? '' : grouping.grouped ? 'Extraction Method' : 'Samples';
  if (hasConcTable) {
    const concPlot = createDefaultPlotSpec({
      id: concPlotId,
      name: isProteinA280 ? 'Protein Concentration' : 'Nucleic Acid Concentration',
      title: isProteinA280 ? 'Protein Concentration (A280)' : 'Nucleic Acid Yield',
      sourceId: concTableId,
      kind: 'column',
      representation: 'points_mean_sd',
      errorBar: 'sd',
      palette: 'okabe_ito',
      journalPreset: 'nature-1col',
      widthMm: 86,
      heightMm: 65,
      xTitle: defaultXTitle,
      yTitle: `Concentration (${unitLabel})`,
      analysisIds: concAnalysisIds,
    });
    concPlot.yAxis.min = 0;
    concPlot.autoBrackets = validConcGroups.length >= 2 && validConcGroups.length <= 4;
    ws.plots.push(concPlot);
  }

  // Panel b: A260/A280 Purity plot with dashed QC lines at 1.8 and 2.0
  const purityPlotId = 'plot-nanodrop-purity';
  if (hasPurity280) {
    const r280Vals = parsed
      .map((p) => p.a260280)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const minR = r280Vals.length > 0 ? Math.min(...r280Vals) : 1.5;
    const maxR = r280Vals.length > 0 ? Math.max(...r280Vals) : 2.2;

    const purityPlot = createDefaultPlotSpec({
      id: purityPlotId,
      name: 'A260/A280 Purity QC',
      title: isProteinA280 ? 'A260/A280 Ratio' : 'A260/A280 Purity (DNA 1.8 · RNA 2.0)',
      sourceId: purity280TableId,
      kind: 'column',
      representation: 'points_mean_sd',
      errorBar: 'sd',
      palette: 'okabe_ito',
      journalPreset: 'nature-1col',
      widthMm: 86,
      heightMm: 65,
      xTitle: nonEmpty280Groups.length >= 4 ? '' : grouping.grouped ? 'Extraction Method' : 'Samples',
      yTitle: 'A260/A280 Ratio',
      analysisIds: ['an-nanodrop-purity-desc'],
    });
    purityPlot.autoBrackets = false;
    purityPlot.yAxis.min = Number(Math.min(isProteinA280 ? 0.4 : 1.4, minR - 0.12).toFixed(2));
    purityPlot.yAxis.max = Number(Math.max(isProteinA280 ? 2.1 : 2.3, maxR + 0.14).toFixed(2));
    purityPlot.referenceLines = [
      {
        id: 'nanodrop-qc-dna-18',
        axis: 'y',
        value: 1.8,
        label: '1.8',
        color: '#0072B2',
        dashArray: '1.6 1.2',
        strokeWidthPt: 0.7,
      },
      {
        id: 'nanodrop-qc-rna-20',
        axis: 'y',
        value: 2.0,
        label: '2.0',
        color: '#009E73',
        dashArray: '1.6 1.2',
        strokeWidthPt: 0.7,
      },
    ];
    ws.plots.push(purityPlot);
  }

  // 2-Panel Nature 2-column Layout when both Concentration and Purity panels exist
  let primaryLayoutId: string | undefined;
  if (hasConcTable && hasPurity280) {
    primaryLayoutId = 'layout-nanodrop-qc';
    const layout = createDefaultLayoutSpec({
      id: primaryLayoutId,
      name: 'NanoDrop Concentration & Purity QC',
      journalPreset: 'nature-2col',
      widthMm: 183,
      heightMm: 76,
    });
    layout.panels.push(
      { id: 'panel-a', plotId: concPlotId, label: 'a', xMm: 4, yMm: 5, widthMm: 86, heightMm: 65 },
      { id: 'panel-b', plotId: purityPlotId, label: 'b', xMm: 93, yMm: 5, widthMm: 86, heightMm: 65 },
    );
    ws.layouts.push(layout);
  }

  const primaryTableId = hasConcTable ? concTableId : purity280TableId;
  const primaryPlotId = hasConcTable ? concPlotId : purityPlotId;

  ws.provenance.push({
    id: 'prov-import-nanodrop',
    timestamp: now,
    actor: 'importer',
    action: 'import_instrument',
    targetId: primaryTableId,
    summary: `Imported NanoDrop UV-Vis export (${parsed.length} samples${primaryLayoutId ? ', 2-panel Concentration + A260/A280 Purity layout' : ''})`,
  });

  const evalRes = evaluateWorkspace(ws, { now });
  ws.computedSnapshot = evalRes.snapshot;

  const lowPurityCount = warnings.filter((w) => w.startsWith('Low purity warning')).length;
  return {
    instrumentId: 'nanodrop',
    displayName: 'NanoDrop TSV',
    category: 'nucleic_acid_qc',
    recipeLabel: primaryLayoutId
      ? 'NanoDrop 2-Panel · Yield + A260/A280 Purity (1.8 / 2.0 QC)'
      : 'NanoDrop Concentration · Points + Mean ± SD',
    summary: `Parsed ${parsed.length} samples (${Math.max(nonEmptyConcGroups.length, nonEmpty280Groups.length)} group(s), ${lowPurityCount} low-purity warning(s))${primaryLayoutId ? ' into 2-panel Concentration & Purity layout' : ''}.`,
    workspace: ws,
    primaryTableId,
    primaryPlotId,
    ...(primaryLayoutId ? { primaryLayoutId } : {}),
    autoExcludedCount: concExclusions.length,
    warnings,
  };
}

export const nanoDropAdapter: InstrumentAdapter = {
  id: 'nanodrop',
  displayName: 'NanoDrop TSV',
  vendorHint: 'NanoDrop One / 2000 UV-Vis Spectrophotometer',
  category: 'nucleic_acid_qc',
  extensions: ['.tsv', '.csv', '.txt', '.xlsx'],
  sampleFilename: 'nanodrop-rna-qc.tsv',
  sampleContent: SAMPLE_NANODROP_TSV,
  detect: detectNanoDrop,
  parse: parseNanoDrop,
};
