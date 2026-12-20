/**
 * Clean-Room Agilent TapeStation 4150 / 4200 `.csv` / `.xml` Adapter.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Supports TWO native TapeStation export modes:
 * 1. Peak / Region / RINe / DIN Summary (CSV or XXE-safe XML):
 *    - Extracts RINe or DIN, Concentration (`ng/µL` or `pg/µL`), Region Molarity (`nmol/L`), Average Size (`bp`)
 *    - Adds a dashed horizontal QC threshold line (`RINe = 7.0` or `DIN = 7.0`)
 *    - Non-destructively excludes degraded / alert / out-of-range wells (`CellExclusion`)
 *    - Builds a 2-panel Nature 2-column Layout (Panel a: RINe/DIN QC; Panel b: Concentration / Region Molarity)
 * 2. Electropherogram Trace CSV (`Size [bp]` or `Size [nt]` vs sample `FU` intensity columns):
 *    - Builds an XY overlaid electropherogram trace plot (`Fragment Size (bp)` vs `Fluorescence Intensity (FU)`)
 */

import { evaluateWorkspace } from '@sigcurve/stat-core';
import {
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type CellExclusion,
  type CellValue,
  type ColumnTable,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import {
  detectCsvDelimiter,
  detectDecimalSeparator,
  parseLocaleNumber,
  parseRfc4180,
} from '../csv.js';
import { parseXml, type XmlElement } from '../xml.js';
import {
  decodeInstrumentText,
  groupSampleLabels,
  isZipBytes,
  slugifyInstrumentId,
  type InstrumentAdapter,
  type InstrumentDetection,
  type InstrumentImportResult,
} from './types.js';

export const SAMPLE_TAPESTATION_CSV = `Well,RINe,28S/18S (Area),Conc. [ng/ul],Region Molarity [nmol/l],Average Size [bp],Sample Description,Alert,Observations
EL1,-,-,152.0,-,1850,Electronic Ladder,,Ladder
A1,9.3,2.1,148.4,242.5,1920,Fresh_Frozen_1,,
B1,9.0,2.0,162.8,264.1,1895,Fresh_Frozen_2,,
C1,9.4,2.2,155.1,251.8,1940,Fresh_Frozen_3,,
D1,8.9,1.9,144.6,236.0,1870,Fresh_Frozen_4,,
E1,8.3,1.8,132.5,214.2,1780,RNAlater_1,,
F1,8.0,1.7,126.9,205.8,1745,RNAlater_2,,
G1,8.4,1.9,138.2,223.4,1810,RNAlater_3,,
H1,7.9,1.7,129.4,209.1,1730,RNAlater_4,,
A2,5.6,0.9,84.2,148.6,1120,FFPE_Block_1,,Partially degraded RNA
B2,5.2,0.8,76.5,134.2,980,FFPE_Block_2,,Partially degraded RNA
C2,5.9,1.0,91.0,159.4,1190,FFPE_Block_3,,Partially degraded RNA
D2,-,0.2,Out of Range,-,410,FFPE_Block_4,Alert!,Alert! Degraded RNA outside linear concentration range
`;

export const SAMPLE_TAPESTATION_TRACE_CSV = `Size [bp],Library_Ctrl [FU],Library_HighPCR [FU],Library_BeadClean [FU]
25,2480,2510,2460
50,65,72,58
100,48,140,44
125,62,890,52
150,54,210,49
200,115,180,108
250,420,510,395
300,1380,1490,1420
325,1890,1960,2040
350,1520,1610,1680
400,740,860,790
450,310,420,320
500,140,260,135
600,78,190,72
800,52,115,48
1000,46,68,45
1500,2190,2240,2170
`;

export const SAMPLE_TAPESTATION_XML = `<?xml version="1.0" encoding="UTF-8"?>
<File>
  <FileInformation>
    <AssayName>RNA ScreenTape</AssayName>
    <Instrument>Agilent 4200 TapeStation</Instrument>
  </FileInformation>
  <Samples>
    <Sample>
      <WellNumber>EL1</WellNumber>
      <Comment>Ladder</Comment>
      <RINe>-</RINe>
      <Concentration>140.0</Concentration>
    </Sample>
    <Sample>
      <WellNumber>A1</WellNumber>
      <Comment>Control_1</Comment>
      <RINe>9.2</RINe>
      <Concentration>164.5</Concentration>
      <RegionMolarity>268.0</RegionMolarity>
      <AverageSize>1910</AverageSize>
    </Sample>
    <Sample>
      <WellNumber>B1</WellNumber>
      <Comment>Control_2</Comment>
      <RINe>8.9</RINe>
      <Concentration>152.3</Concentration>
      <RegionMolarity>249.4</RegionMolarity>
      <AverageSize>1885</AverageSize>
    </Sample>
    <Sample>
      <WellNumber>C1</WellNumber>
      <Comment>Control_3</Comment>
      <RINe>9.1</RINe>
      <Concentration>159.0</Concentration>
      <RegionMolarity>258.2</RegionMolarity>
      <AverageSize>1900</AverageSize>
    </Sample>
    <Sample>
      <WellNumber>D1</WellNumber>
      <Comment>HeatShock_1</Comment>
      <RINe>6.2</RINe>
      <Concentration>118.4</Concentration>
      <RegionMolarity>196.0</RegionMolarity>
      <AverageSize>1320</AverageSize>
      <Observations>Partially degraded</Observations>
    </Sample>
    <Sample>
      <WellNumber>E1</WellNumber>
      <Comment>HeatShock_2</Comment>
      <RINe>5.8</RINe>
      <Concentration>110.2</Concentration>
      <RegionMolarity>184.5</RegionMolarity>
      <AverageSize>1240</AverageSize>
      <Observations>Partially degraded</Observations>
    </Sample>
    <Sample>
      <WellNumber>F1</WellNumber>
      <Comment>HeatShock_3</Comment>
      <RINe>-</RINe>
      <Concentration>Out of Range</Concentration>
      <Alert>Alert!</Alert>
      <Observations>Alert! Sample severely degraded</Observations>
    </Sample>
  </Samples>
</File>
`;

const ALERT_FLAG_RE = /\b(alert!?|error|out\s*of\s*range|too\s*low|too\s*high|no\s*peak|severely\s*degraded|outside\s+linear|failed)\b/i;
const LADDER_RE = /^(?:el\d*|electronic\s+ladder|ladder)$/i;
const WELL_TRACE_HEADER_RE = /^(?:EL\d+|[A-P]\d{1,2})\s*:/i;

type TapeStationMode = 'summary_csv' | 'summary_xml' | 'trace_csv' | 'well_trace_csv';

interface TapeStationDetectedMode {
  mode: TapeStationMode;
  confidence: number;
  summary: string;
  headerRowIndex?: number;
  headers?: string[];
  metricLabel?: 'RINe' | 'DIN';
}

function findSummaryCsvHeader(rows: readonly string[][]): {
  rowIndex: number;
  headers: string[];
  metricLabel: 'RINe' | 'DIN';
  score: number;
} | null {
  const limit = Math.min(rows.length, 25);
  for (let r = 0; r < limit; r++) {
    const headers = rows[r].map((c) => c.trim());
    if (headers.length < 2) continue;

    const hasRine = headers.some((h) => /^rine$/i.test(h) || /\brine\b/i.test(h));
    const hasDin = headers.some((h) => /^din$/i.test(h) || /\bdin\b/i.test(h));
    const hasWell = headers.some((h) => /^well(?:\s*(?:id|number|pos(?:ition)?))?$/i.test(h));
    const hasSampleDesc = headers.some((h) => /sample\s*description/i.test(h));
    const hasConc = headers.some((h) => /conc\.?\s*\[?(?:ng|pg)\/[uµμ]l\]?/i.test(h));
    const hasMolarity = headers.some((h) => /region\s*molarity|molarity\s*\[?(?:nmol\/l|nm|pm)/i.test(h));
    const hasAvgSize = headers.some((h) => /average\s*size\s*\[?bp\]?|%\s*integrated\s*area|28s\/18s/i.test(h));
    const hasAlertOrObs = headers.some((h) => /^(?:alert|observations?)$/i.test(h));

    const companionCues = [hasSampleDesc, hasConc, hasMolarity, hasAvgSize, hasWell, hasAlertOrObs].filter(Boolean).length;
    if (
      hasRine ||
      (hasDin && companionCues >= 1) ||
      (hasSampleDesc && (hasConc || hasMolarity || hasAvgSize))
    ) {
      const cues = [hasRine || hasDin, hasSampleDesc, hasConc, hasMolarity, hasAvgSize].filter(Boolean).length;
      if (cues >= 2 || hasRine) {
        return {
          rowIndex: r,
          headers,
          metricLabel: hasDin && !hasRine ? 'DIN' : 'RINe',
          score: cues,
        };
      }
    }
  }
  return null;
}

function findTraceCsvHeader(
  rows: readonly string[][],
  delim: ',' | '\t' | ';',
): {
  rowIndex: number;
  headers: string[];
  sizeUnit: string;
  hasFuCue: boolean;
} | null {
  const limit = Math.min(rows.length, 15);
  for (let r = 0; r < limit; r++) {
    const headers = rows[r].map((c) => c.trim());
    if (headers.length < 2) continue;

    const sizeMatch = /^(?:fragment\s+)?size\s*[\[(]?(bp|nt)[\])]?$/i.exec(headers[0]);
    if (!sizeMatch) continue;

    const traceCols = headers.slice(1).filter((h) => h.length > 0);
    if (traceCols.length === 0) continue;

    const hasFuCue = traceCols.some((h) => /\[\s*fu\s*\]|\(\s*fu\s*\)|\bfu\b|fluorescence/i.test(h));
    const decSep = detectDecimalSeparator(rows.slice(r + 1, r + 40), delim);
    // Verify following row has numeric X and numeric Y
    const nextRow = rows[r + 1];
    if (!nextRow) continue;
    const x0 = parseLocaleNumber(nextRow[0], decSep);
    const y0 = parseLocaleNumber(nextRow[1], decSep);
    if (x0 !== null && y0 !== null) {
      return {
        rowIndex: r,
        headers,
        sizeUnit: sizeMatch[1].toLowerCase(),
        hasFuCue,
      };
    }
  }
  return null;
}

function detectTapeStationInternal(
  input: string | Uint8Array,
  filename?: string,
): TapeStationDetectedMode | null {
  if (isZipBytes(input)) return null;
  const text = decodeInstrumentText(input);
  const trimmed = text.trim();
  if (!trimmed) return null;

  // 1. XML mode — require specific TapeStation tags (never hijack generic `<SampleDescription>` XML)
  if (trimmed.startsWith('<')) {
    const hasSpecificTag = /<(RINe|DIN|ScreenTape|TapeStation|RegionMolarity)\b/i.test(trimmed);
    const hasSampleDescCombo =
      /<SampleDescription\b/i.test(trimmed) &&
      /<Sample\b/i.test(trimmed) &&
      /<(WellNumber|Concentration|AverageSize|AssayName)\b/i.test(trimmed);
    if ((hasSpecificTag || hasSampleDescCombo) && /<Sample\b/i.test(trimmed)) {
      const metricLabel: 'RINe' | 'DIN' = /<DIN\b/i.test(trimmed) && !/<RINe\b/i.test(trimmed) ? 'DIN' : 'RINe';
      let confidence = 0.95;
      if (filename && /tapestation|screentape/i.test(filename)) confidence = 0.98;
      return {
        mode: 'summary_xml',
        confidence,
        summary: `TapeStation XML (${metricLabel} / Concentration summary)`,
        metricLabel,
      };
    }
    return null;
  }

  const delim = detectCsvDelimiter(text);
  const rows = parseRfc4180(text, delim);

  // 2. Summary CSV mode
  const sumHdr = findSummaryCsvHeader(rows);
  if (sumHdr) {
    let confidence = sumHdr.score >= 3 ? 0.97 : 0.91;
    if (filename && /tapestation|screentape|rine|din/i.test(filename)) {
      confidence = Math.min(0.99, confidence + 0.02);
    }
    const dataCount = rows.slice(sumHdr.rowIndex + 1).filter((r) => r.some((c) => c.trim() !== '')).length;
    return {
      mode: 'summary_csv',
      confidence,
      summary: `TapeStation ${sumHdr.metricLabel} Summary CSV (${dataCount} wells)`,
      headerRowIndex: sumHdr.rowIndex,
      headers: sumHdr.headers,
      metricLabel: sumHdr.metricLabel,
    };
  }

  // 3. Electropherogram Trace CSV mode (Size [bp|nt] + FU columns)
  const traceHdr = findTraceCsvHeader(rows, delim);
  if (traceHdr) {
    let confidence = traceHdr.hasFuCue ? 0.95 : 0.87;
    if (filename && /tapestation|electropherogram|trace/i.test(filename)) {
      confidence = Math.min(0.99, confidence + 0.03);
    }
    const nTraces = traceHdr.headers.slice(1).filter((h) => h.length > 0).length;
    return {
      mode: 'trace_csv',
      confidence,
      summary: `TapeStation Electropherogram Trace CSV (${nTraces} sample trace(s), Size [${traceHdr.sizeUnit}])`,
      headerRowIndex: traceHdr.rowIndex,
      headers: traceHdr.headers,
    };
  }

  // 4. Native Agilent TapeStation `_Electropherogram.csv` (Well: Label columns, no Size column)
  const wellTraceHdr = findWellTraceCsvHeader(rows, filename);
  if (wellTraceHdr) {
    let confidence = wellTraceHdr.hasLadder ? 0.96 : 0.92;
    if (filename && /tapestation|electropherogram|screentape/i.test(filename)) {
      confidence = Math.min(0.99, confidence + 0.02);
    }
    return {
      mode: 'well_trace_csv',
      confidence,
      summary: `TapeStation Electropherogram CSV (${wellTraceHdr.wellColCount} well traces)`,
      headerRowIndex: wellTraceHdr.rowIndex,
      headers: wellTraceHdr.headers,
    };
  }

  return null;
}

function findWellTraceCsvHeader(
  rows: readonly string[][],
  filename?: string,
): {
  rowIndex: number;
  headers: string[];
  wellColCount: number;
  hasLadder: boolean;
} | null {
  const limit = Math.min(rows.length, 15);
  const filenameCue = Boolean(filename && /tapestation|electropherogram|screentape/i.test(filename));
  for (let r = 0; r < limit; r++) {
    const headers = rows[r].map((c) => c.trim());
    if (headers.length < 2) continue;

    let wellColCount = 0;
    let hasLadder = false;
    const rowLetters = new Set<string>();
    for (const h of headers) {
      if (WELL_TRACE_HEADER_RE.test(h)) {
        wellColCount++;
        const m = /^([A-P])\d{1,2}\s*:/i.exec(h);
        if (m) rowLetters.add(m[1].toUpperCase());
        if (/^EL\d+\s*:/i.test(h) || /electronic\s+ladder/i.test(h)) {
          hasLadder = true;
        }
      }
    }
    if (wellColCount < 2) continue;

    // Count numeric fluorescence rows below header; real electropherograms have dense trace scans
    // (avoid hijacking small tables like `P1: Control, P2: DrugA, P3: DrugB`)
    let numericTraceRows = 0;
    for (let dr = r + 1; dr < rows.length; dr++) {
      const dataRow = rows[dr];
      if (!dataRow || dataRow.every((c) => c.trim() === '')) continue;
      let numCount = 0;
      for (let c = 0; c < Math.min(headers.length, dataRow.length); c++) {
        if (parseLocaleNumber(dataRow[c], '.') !== null || parseLocaleNumber(dataRow[c], ',') !== null) {
          numCount++;
        }
      }
      if (numCount >= 2) numericTraceRows++;
    }
    if (numericTraceRows < 2) continue;
    // Without an Electronic Ladder or TapeStation filename cue, require >= 10 scan rows
    // (or non-P well letters with >= 5 scan rows) so generic `P1: Control, P2: DrugA` CSVs are never hijacked
    const allP = rowLetters.size === 1 && rowLetters.has('P');
    if (!hasLadder && !filenameCue && (numericTraceRows < 10 || (allP && numericTraceRows < 25))) {
      continue;
    }
    return { rowIndex: r, headers, wellColCount, hasLadder };
  }
  return null;
}

export function detectTapeStation(
  input: string | Uint8Array,
  filename?: string,
): InstrumentDetection {
  const det = detectTapeStationInternal(input, filename);
  if (!det) {
    return {
      matched: false,
      confidence: 0,
      summary: 'No TapeStation RINe/DIN summary or electropherogram trace headers detected.',
    };
  }
  return {
    matched: true,
    confidence: det.confidence,
    summary: det.summary,
  };
}

interface TapeStationSummaryRow {
  well: string;
  sampleName: string;
  integrity: CellValue;
  conc: CellValue;
  molarity: CellValue;
  avgSize: CellValue;
  alertText: string;
  observations: string;
  isAlertFlagged: boolean;
  isConcFlagged: boolean;
  isMolarityFlagged: boolean;
}

function findCol(headers: readonly string[], patterns: readonly RegExp[]): number {
  for (const re of patterns) {
    const idx = headers.findIndex((h) => re.test(h.trim()));
    if (idx >= 0) return idx;
  }
  return -1;
}

function collectElementsByTagCI(root: XmlElement, tagLower: string, out: XmlElement[] = []): XmlElement[] {
  for (const ch of root.children) {
    const local = ch.tag.includes(':') ? ch.tag.slice(ch.tag.indexOf(':') + 1) : ch.tag;
    if (local.toLowerCase() === tagLower) out.push(ch);
    collectElementsByTagCI(ch, tagLower, out);
  }
  return out;
}

function getChildTextCI(el: XmlElement, candidates: readonly string[]): string {
  for (const name of candidates) {
    const target = name.toLowerCase();
    for (const ch of el.children) {
      const local = ch.tag.includes(':') ? ch.tag.slice(ch.tag.indexOf(':') + 1) : ch.tag;
      if (local.toLowerCase() === target) {
        return ch.text.trim();
      }
    }
  }
  return '';
}

function parseXmlNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^[+-]?\d+,\d+(?:[eE][+-]?\d+)?$/.test(s)) {
    return parseLocaleNumber(s, ',');
  }
  return parseLocaleNumber(s, '.');
}

function parseTapeStationSummaryXml(xmlText: string): {
  metricLabel: 'RINe' | 'DIN';
  concUnit: string;
  molarityUnit: string;
  rows: TapeStationSummaryRow[];
} {
  const root = parseXml(xmlText);
  const sampleEls = collectElementsByTagCI(root, 'sample');
  const assayNameText = collectElementsByTagCI(root, 'assayname')
    .map((e) => e.text.trim())
    .join(' ');
  const unitsText = collectElementsByTagCI(root, 'concentrationunit')
    .concat(collectElementsByTagCI(root, 'units'))
    .map((e) => e.text.trim())
    .join(' ');
  const isHighSensitivity =
    /\b(?:high\s*sensitivity|hs\s*(?:rna|d\d+|dna|screentape))\b/i.test(assayNameText) ||
    /pg\/[uµμ]l/i.test(unitsText);
  const concUnit = /pg\/[uµμ]l/i.test(unitsText) || isHighSensitivity ? 'pg/µL' : 'ng/µL';
  const molarityUnit = /pmol\/l|\bpm\b/i.test(unitsText) ? 'pmol/L' : 'nmol/L';

  const rows: TapeStationSummaryRow[] = [];
  let hasDin = false;
  let hasRine = false;

  for (let i = 0; i < sampleEls.length; i++) {
    const el = sampleEls[i];
    const well = getChildTextCI(el, ['WellNumber', 'Well', 'Position']) || `W${i + 1}`;
    const sampleName =
      getChildTextCI(el, ['SampleDescription', 'Comment', 'Name', 'SampleName']) || well;
    const obs = getChildTextCI(el, ['Observations', 'Observation', 'Note']);
    const alert = getChildTextCI(el, ['Alert', 'Alerts', 'Warning']);

    if (LADDER_RE.test(well) || LADDER_RE.test(sampleName) || /^ladder$/i.test(obs)) {
      continue;
    }

    const rineStr = getChildTextCI(el, ['RINe', 'RIN']);
    const dinStr = getChildTextCI(el, ['DIN']);
    if (rineStr) hasRine = true;
    if (dinStr) hasDin = true;
    const integrityRaw = rineStr || dinStr;
    const integrity = parseXmlNumber(integrityRaw);

    const concRaw = getChildTextCI(el, ['Concentration', 'Conc', 'RegionConcentration']);
    const conc = parseXmlNumber(concRaw);

    let molRaw = getChildTextCI(el, ['RegionMolarity', 'Molarity']);
    if (!molRaw) {
      const regions = collectElementsByTagCI(el, 'region');
      if (regions.length > 0) {
        molRaw = getChildTextCI(regions[0], ['Molarity', 'RegionMolarity']);
      }
    }
    const molarity = parseXmlNumber(molRaw);

    const sizeRaw = getChildTextCI(el, ['AverageSize', 'Size']);
    const avgSize = parseXmlNumber(sizeRaw);

    const generalAlert = ALERT_FLAG_RE.test(alert) || ALERT_FLAG_RE.test(obs);
    const isAlertFlagged =
      generalAlert ||
      (integrity === null && integrityRaw !== '');
    // Decouple integrity-only missing RINe/DIN from wiping valid finite Concentration / Molarity
    const isConcFlagged =
      ALERT_FLAG_RE.test(concRaw) ||
      (conc === null && (generalAlert || concRaw !== ''));
    const isMolarityFlagged =
      ALERT_FLAG_RE.test(molRaw) ||
      (molarity === null && (generalAlert || molRaw !== ''));

    rows.push({
      well,
      sampleName,
      integrity,
      conc,
      molarity,
      avgSize,
      alertText: alert,
      observations: obs,
      isAlertFlagged,
      isConcFlagged,
      isMolarityFlagged,
    });
  }

  return {
    metricLabel: hasDin && !hasRine ? 'DIN' : 'RINe',
    concUnit,
    molarityUnit,
    rows,
  };
}

function parseTapeStationSummaryCsv(
  text: string,
  headerRowIndex: number,
  headers: string[],
  metricLabel: 'RINe' | 'DIN',
): {
  metricLabel: 'RINe' | 'DIN';
  concUnit: string;
  molarityUnit: string;
  rows: TapeStationSummaryRow[];
} {
  const delim = detectCsvDelimiter(text);
  const allRows = parseRfc4180(text, delim);
  const dataRows = allRows
    .slice(headerRowIndex + 1)
    .filter((r) => r.some((c) => c.trim().length > 0));
  const decSep = detectDecimalSeparator(dataRows, delim);

  const wellCol = findCol(headers, [/^well$/i, /^well\s*id$/i, /^pos/i]);
  const descCol = findCol(headers, [/^sample\s*description$/i, /^sample\s*name$/i, /^sample$/i, /^comment$/i]);
  const intCol = findCol(headers, [/^rine$/i, /^din$/i, /\brine\b/i, /\bdin\b/i]);
  const concCol = findCol(headers, [/conc\.?\s*\[?(?:ng|pg)\/[uµμ]l\]?/i, /^conc/i]);
  const molCol = findCol(headers, [/region\s*molarity/i, /molarity/i]);
  const sizeCol = findCol(headers, [/average\s*size/i, /^size/i]);
  const alertCol = findCol(headers, [/^alert/i, /^flag$/i]);
  const obsCol = findCol(headers, [/^observations?$/i, /^notes?$/i]);

  let concUnit = 'ng/µL';
  if (concCol >= 0) {
    const m = /\[([^\]]+)\]|\(([^)]+)\)/.exec(headers[concCol]);
    if (m) concUnit = (m[1] ?? m[2] ?? 'ng/µL').replace(/ul\b/gi, 'µL').replace(/ug\b/gi, 'µg');
  }
  let molarityUnit = 'nmol/L';
  if (molCol >= 0) {
    const m = /\[([^\]]+)\]|\(([^)]+)\)/.exec(headers[molCol]);
    if (m) molarityUnit = (m[1] ?? m[2] ?? 'nmol/L').replace(/nmol\/l/i, 'nmol/L');
  }

  const rows: TapeStationSummaryRow[] = [];
  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const well = wellCol >= 0 ? (row[wellCol] ?? '').trim() : `W${i + 1}`;
    const sampleName =
      (descCol >= 0 ? row[descCol] : well)?.trim() || well || `Sample ${i + 1}`;
    const alertText = alertCol >= 0 ? (row[alertCol] ?? '').trim() : '';
    const observations = obsCol >= 0 ? (row[obsCol] ?? '').trim() : '';

    if (LADDER_RE.test(well) || LADDER_RE.test(sampleName) || /^ladder$/i.test(observations)) {
      continue;
    }

    const intRaw = intCol >= 0 ? (row[intCol] ?? '').trim() : '';
    const concRaw = concCol >= 0 ? (row[concCol] ?? '').trim() : '';
    const molRaw = molCol >= 0 ? (row[molCol] ?? '').trim() : '';
    const sizeRaw = sizeCol >= 0 ? (row[sizeCol] ?? '').trim() : '';

    const integrity = parseLocaleNumber(intRaw, decSep);
    const conc = parseLocaleNumber(concRaw, decSep);
    const molarity = parseLocaleNumber(molRaw, decSep);
    const avgSize = parseLocaleNumber(sizeRaw, decSep);

    const generalAlert = ALERT_FLAG_RE.test(alertText) || ALERT_FLAG_RE.test(observations);
    const isAlertFlagged =
      generalAlert ||
      (intCol >= 0 && integrity === null && intRaw !== '');
    // Decouple missing RINe/DIN integrity alerts from wiping valid finite Concentration / Molarity cells
    const isConcFlagged =
      ALERT_FLAG_RE.test(concRaw) ||
      (concCol >= 0 && conc === null && (generalAlert || concRaw !== ''));
    const isMolarityFlagged =
      ALERT_FLAG_RE.test(molRaw) ||
      (molCol >= 0 && molarity === null && (generalAlert || molRaw !== ''));

    rows.push({
      well,
      sampleName,
      integrity,
      conc,
      molarity,
      avgSize,
      alertText,
      observations,
      isAlertFlagged,
      isConcFlagged,
      isMolarityFlagged,
    });
  }

  return { metricLabel, concUnit, molarityUnit, rows };
}

function buildSummaryWorkspace(
  parsed: {
    metricLabel: 'RINe' | 'DIN';
    concUnit: string;
    molarityUnit: string;
    rows: TapeStationSummaryRow[];
  },
  filename: string | undefined,
  now: string,
): InstrumentImportResult {
  const { metricLabel, concUnit, molarityUnit, rows } = parsed;
  if (rows.length === 0) {
    throw new Error('TapeStation summary contained no non-ladder sample rows.');
  }

  const warnings: string[] = [];
  const grouping = groupSampleLabels(rows.map((r) => r.sampleName));
  const groupsOrder = grouping.grouped ? grouping.groupOrder : ['Samples'];

  const intMap = new Map<string, { id: string; name: string; values: CellValue[]; sampleNames: string[] }>();
  const concMap = new Map<string, { id: string; name: string; values: CellValue[] }>();
  const molMap = new Map<string, { id: string; name: string; values: CellValue[] }>();
  const usedIds = new Set<string>();

  for (let gi = 0; gi < groupsOrder.length; gi++) {
    const g = groupsOrder[gi];
    const baseId = grouping.grouped ? `col-${slugifyInstrumentId(g, `g-${gi + 1}`)}` : 'col-samples';
    let colId = baseId;
    let suffix = 2;
    while (usedIds.has(colId)) {
      colId = `${baseId}-${suffix++}`;
    }
    usedIds.add(colId);
    const colName = grouping.grouped ? g : 'Measured Samples';
    intMap.set(g, { id: colId, name: colName, values: [], sampleNames: [] });
    concMap.set(g, { id: colId, name: colName, values: [] });
    molMap.set(g, { id: colId, name: colName, values: [] });
  }

  const intExclusions: CellExclusion[] = [];
  const concExclusions: CellExclusion[] = [];
  const molExclusions: CellExclusion[] = [];
  let exCounter = 0;

  for (let i = 0; i < rows.length; i++) {
    const rec = rows[i];
    const grp = grouping.grouped ? grouping.groupOfIndex[i] : 'Samples';
    const iBucket = intMap.get(grp)!;
    const rowIdx = iBucket.values.length;

    iBucket.values.push(rec.isAlertFlagged ? null : rec.integrity);
    iBucket.sampleNames.push(rec.sampleName);
    concMap.get(grp)!.values.push(rec.isConcFlagged ? null : rec.conc);
    molMap.get(grp)!.values.push(rec.isMolarityFlagged ? null : rec.molarity);

    if (rec.isAlertFlagged || rec.isConcFlagged || rec.isMolarityFlagged) {
      exCounter++;
      const detail = rec.observations || rec.alertText || 'Degraded / Out of Range';
      const exclBase = {
        cellRef: { columnId: iBucket.id, subcolumnIndex: 0, rowIndex: rowIdx },
        active: true,
        source: 'manual' as const,
        ruleDetail: `Instrument flag: ${detail}`,
        reason: `TapeStation flagged "${rec.sampleName}" (well ${rec.well}): ${detail}; excluded non-destructively.`,
        timestamp: now,
      };
      if (rec.isAlertFlagged) {
        intExclusions.push({ id: `ts-int-excl-${exCounter}`, ...exclBase });
      }
      if (rec.isConcFlagged) {
        concExclusions.push({ id: `ts-conc-excl-${exCounter}`, ...exclBase });
      }
      if (rec.isMolarityFlagged) {
        molExclusions.push({ id: `ts-mol-excl-${exCounter}`, ...exclBase });
      }
      warnings.push(`Excluded "${rec.sampleName}" (${rec.well}): ${detail}`);
    }
    if (!rec.isAlertFlagged && rec.integrity !== null && rec.integrity < 7.0) {
      warnings.push(
        `Low integrity warning — "${rec.sampleName}" (${rec.well}): ${metricLabel} = ${rec.integrity.toFixed(1)} (< 7.0 QC threshold).`,
      );
    }
  }

  const nonEmptyIntGroups = groupsOrder.filter((g) =>
    intMap.get(g)!.values.some((v) => typeof v === 'number' && Number.isFinite(v)),
  );
  const nonEmptyConcGroups = groupsOrder.filter((g) =>
    concMap.get(g)!.values.some((v) => typeof v === 'number' && Number.isFinite(v)),
  );
  const nonEmptyMolGroups = groupsOrder.filter((g) =>
    molMap.get(g)!.values.some((v) => typeof v === 'number' && Number.isFinite(v)),
  );

  const hasIntegrity = nonEmptyIntGroups.length > 0;
  const hasConc = nonEmptyConcGroups.length > 0;
  const hasMolarity = nonEmptyMolGroups.length > 0;

  if (!hasIntegrity && !hasConc && !hasMolarity) {
    throw new Error('TapeStation summary contained no finite RINe/DIN, Concentration, or Molarity measurements.');
  }

  const ws = createEmptyWorkspace({
    id: `ws-tapestation-${metricLabel.toLowerCase()}`,
    name: `TapeStation ${metricLabel} & Concentration QC`,
    description: `TapeStation quality control across ${rows.length} samples (${exCounter} alert exclusion(s)) with dashed ${metricLabel} = 7.0 QC threshold.`,
    now,
  });

  const intTableId = 'tbl-tapestation-integrity';
  const concTableId = 'tbl-tapestation-conc';
  const molTableId = 'tbl-tapestation-molarity';

  const keptIntColIds = new Set(nonEmptyIntGroups.map((g) => intMap.get(g)!.id));
  const keptConcColIds = new Set(nonEmptyConcGroups.map((g) => concMap.get(g)!.id));
  const keptMolColIds = new Set(nonEmptyMolGroups.map((g) => molMap.get(g)!.id));

  const intTable: ColumnTable = {
    id: intTableId,
    name: `TapeStation ${metricLabel} Integrity`,
    kind: 'column',
    sourceFile: filename,
    yTitle: metricLabel,
    rowTitles: grouping.grouped ? undefined : intMap.get('Samples')?.sampleNames,
    columns: nonEmptyIntGroups.map((g) => {
      const b = intMap.get(g)!;
      return { id: b.id, name: b.name, values: b.values };
    }),
    exclusions: intExclusions.filter((e) => keptIntColIds.has(e.cellRef.columnId)),
    metadata: {
      instrument: 'tapestation',
      metric: metricLabel,
      autoExcludedCount: exCounter,
    },
  };

  const concTable: ColumnTable = {
    id: concTableId,
    name: `TapeStation Concentration (${concUnit})`,
    kind: 'column',
    sourceFile: filename,
    yTitle: 'Concentration',
    yUnits: concUnit,
    rowTitles: grouping.grouped ? undefined : intMap.get('Samples')?.sampleNames,
    columns: nonEmptyConcGroups.map((g) => {
      const b = concMap.get(g)!;
      return { id: b.id, name: b.name, values: b.values };
    }),
    exclusions: concExclusions.filter((e) => keptConcColIds.has(e.cellRef.columnId)),
    metadata: { instrument: 'tapestation', units: concUnit },
  };

  if (hasIntegrity) ws.tables.push(intTable);
  if (hasConc) ws.tables.push(concTable);

  if (hasMolarity) {
    const molTable: ColumnTable = {
      id: molTableId,
      name: `TapeStation Region Molarity (${molarityUnit})`,
      kind: 'column',
      sourceFile: filename,
      yTitle: 'Region Molarity',
      yUnits: molarityUnit,
      rowTitles: grouping.grouped ? undefined : intMap.get('Samples')?.sampleNames,
      columns: nonEmptyMolGroups.map((g) => {
        const b = molMap.get(g)!;
        return { id: b.id, name: b.name, values: b.values };
      }),
      exclusions: molExclusions.filter((e) => keptMolColIds.has(e.cellRef.columnId)),
      metadata: { instrument: 'tapestation', units: molarityUnit },
    };
    ws.tables.push(molTable);
  }

  // Primary table & plot selection
  const primaryTableId = hasIntegrity ? intTableId : hasConc ? concTableId : molTableId;
  const primaryTable = ws.tables.find((t) => t.id === primaryTableId) as ColumnTable;

  const intAnalysisIds: string[] = [];
  let validIntGroupCount = 0;
  if (hasIntegrity) {
    ws.analyses.push({
      id: 'an-ts-int-desc',
      name: `${metricLabel} Descriptive Statistics`,
      sourceId: intTableId,
      spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
      enabled: true,
    });
    intAnalysisIds.push('an-ts-int-desc');

    const validIntGroups = intTable.columns.filter(
      (c) => c.values.filter((v) => typeof v === 'number' && Number.isFinite(v)).length >= 2,
    );
    validIntGroupCount = validIntGroups.length;
    if (validIntGroups.length >= 3) {
      ws.analyses.push({
        id: 'an-ts-int-anova',
        name: `${metricLabel} One-Way ANOVA (Tukey)`,
        sourceId: intTableId,
        spec: {
          kind: 'one_way_anova',
          method: 'ordinary',
          alpha: 0.05,
          columnIds: validIntGroups.map((g) => g.id),
          postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
        },
        enabled: true,
      });
      intAnalysisIds.push('an-ts-int-anova');
    } else if (validIntGroups.length === 2) {
      ws.analyses.push({
        id: 'an-ts-int-ttest',
        name: `${metricLabel} Welch's t-Test`,
        sourceId: intTableId,
        spec: {
          kind: 'two_sample_test',
          method: 'welch_t',
          groupAId: validIntGroups[0].id,
          groupBId: validIntGroups[1].id,
          alpha: 0.05,
        },
        enabled: true,
      });
      intAnalysisIds.push('an-ts-int-ttest');
    }
  }

  if (hasConc) {
    ws.analyses.push({
      id: 'an-ts-conc-desc',
      name: 'Concentration Descriptive Statistics',
      sourceId: concTableId,
      spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
      enabled: true,
    });
  } else if (hasMolarity) {
    ws.analyses.push({
      id: 'an-ts-mol-desc',
      name: 'Region Molarity Descriptive Statistics',
      sourceId: molTableId,
      spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
      enabled: true,
    });
  }

  const intPlotId = 'plot-tapestation-integrity';
  if (hasIntegrity) {
    const intPlot = createDefaultPlotSpec({
      id: intPlotId,
      name: `TapeStation ${metricLabel}`,
      title: `Nucleic Acid Integrity (${metricLabel})`,
      sourceId: intTableId,
      kind: 'column',
      representation: 'points_mean_sd',
      errorBar: 'sd',
      palette: 'okabe_ito',
      journalPreset: 'nature-1col',
      widthMm: 86,
      heightMm: 65,
      xTitle: groupsOrder.length >= 4 ? '' : grouping.grouped ? 'Prep Condition' : 'Samples',
      yTitle: metricLabel,
      analysisIds: intAnalysisIds,
    });
    intPlot.yAxis.min = 0;
    // Leave clean vertical headroom above RINe/DIN 10.0 so stacked post-hoc p-value brackets never collide
    intPlot.yAxis.max = validIntGroupCount >= 3 ? 15 : validIntGroupCount === 2 ? 12.5 : 10.5;
    intPlot.referenceLines = [
      {
        id: 'tapestation-qc-threshold',
        axis: 'y',
        value: 7.0,
        label: `QC threshold (${metricLabel} 7.0)`,
        color: '#D55E00',
        dashArray: '1.6 1.2',
        strokeWidthPt: 0.75,
      },
    ];
    ws.plots.push(intPlot);
  }

  const secondarySourceId = hasConc ? concTableId : hasMolarity ? molTableId : null;
  const secondaryPlotId = 'plot-tapestation-conc';
  if (secondarySourceId) {
    const secPlot = createDefaultPlotSpec({
      id: secondaryPlotId,
      name: hasConc ? 'TapeStation Concentration' : 'TapeStation Region Molarity',
      title: hasConc ? 'Sample Concentration' : 'Region Molarity',
      sourceId: secondarySourceId,
      kind: 'column',
      representation: 'points_mean_sd',
      errorBar: 'sd',
      palette: 'okabe_ito',
      journalPreset: 'nature-1col',
      widthMm: 86,
      heightMm: 65,
      xTitle: groupsOrder.length >= 4 ? '' : grouping.grouped ? 'Prep Condition' : 'Samples',
      yTitle: hasConc ? `Concentration (${concUnit})` : `Region Molarity (${molarityUnit})`,
      analysisIds: [hasConc ? 'an-ts-conc-desc' : 'an-ts-mol-desc'],
    });
    secPlot.yAxis.min = 0;
    secPlot.autoBrackets = false;
    ws.plots.push(secPlot);
  }

  let primaryLayoutId: string | undefined;
  if (hasIntegrity && secondarySourceId) {
    primaryLayoutId = 'layout-tapestation-qc';
    const layout = createDefaultLayoutSpec({
      id: primaryLayoutId,
      name: `TapeStation ${metricLabel} & Concentration QC`,
      journalPreset: 'nature-2col',
      widthMm: 183,
      heightMm: 76,
    });
    layout.panels.push(
      { id: 'panel-a', plotId: intPlotId, label: 'a', xMm: 4, yMm: 5, widthMm: 86, heightMm: 65 },
      { id: 'panel-b', plotId: secondaryPlotId, label: 'b', xMm: 93, yMm: 5, widthMm: 86, heightMm: 65 },
    );
    ws.layouts.push(layout);
  }

  ws.provenance.push({
    id: 'prov-import-tapestation',
    timestamp: now,
    actor: 'importer',
    action: 'import_instrument',
    targetId: primaryTable.id,
    summary: `Imported TapeStation ${metricLabel} summary (${rows.length} samples, ${exCounter} alert exclusion(s))`,
  });

  const evalRes = evaluateWorkspace(ws, { now });
  ws.computedSnapshot = evalRes.snapshot;

  const primaryPlotId = hasIntegrity ? intPlotId : secondaryPlotId;
  return {
    instrumentId: 'tapestation',
    displayName: 'TapeStation CSV/XML',
    category: 'nucleic_acid_qc',
    recipeLabel: `TapeStation ${metricLabel} QC · Dashed 7.0 Threshold`,
    summary: `Parsed ${rows.length} samples (${groupsOrder.length} group(s), ${exCounter} alert exclusion(s)) with ${metricLabel} = 7.0 QC threshold.`,
    workspace: ws,
    primaryTableId,
    primaryPlotId,
    ...(primaryLayoutId ? { primaryLayoutId } : {}),
    autoExcludedCount: exCounter,
    warnings,
  };
}

function buildTraceWorkspace(
  text: string,
  headerRowIndex: number,
  headers: string[],
  filename: string | undefined,
  now: string,
): InstrumentImportResult {
  const delim = detectCsvDelimiter(text);
  const allRows = parseRfc4180(text, delim);
  const dataRows = allRows
    .slice(headerRowIndex + 1)
    .filter((r) => r.some((c) => c.trim().length > 0));
  const decSep = detectDecimalSeparator(dataRows, delim);

  const unitMatch = /[\[(](bp|nt)[\])]/i.exec(headers[0]);
  const sizeUnit = unitMatch ? unitMatch[1].toLowerCase() : 'bp';

  const seriesMeta = headers
    .slice(1)
    .map((h, idx) => ({
      colIdx: idx + 1,
      rawName: h.trim(),
      cleanName: h.replace(/\s*[\[(]\s*fu\s*[\])]\s*/gi, '').trim() || `Sample ${idx + 1}`,
    }))
    .filter((s) => s.rawName.length > 0);

  const xValues: CellValue[] = [];
  const seriesValues: CellValue[][] = seriesMeta.map(() => []);

  for (const row of dataRows) {
    const xNum = parseLocaleNumber(row[0], decSep);
    if (xNum === null) continue;
    xValues.push(xNum);
    for (let s = 0; s < seriesMeta.length; s++) {
      seriesValues[s].push(parseLocaleNumber(row[seriesMeta[s].colIdx], decSep));
    }
  }

  if (xValues.length === 0) {
    throw new Error('TapeStation electropherogram CSV contained no numeric Size/FU data points.');
  }

  // Filter out completely empty trace lanes (0 finite readings) so descriptive stats never emit NaN
  const nonEmptyTraces = seriesMeta
    .map((meta, idx) => ({ meta, values: seriesValues[idx] }))
    .filter((t) => t.values.some((v) => typeof v === 'number' && Number.isFinite(v)));
  if (nonEmptyTraces.length === 0) {
    throw new Error('TapeStation electropherogram CSV contained no finite fluorescence readings.');
  }
  const warnings: string[] = [];
  const droppedEmptyCount = seriesMeta.length - nonEmptyTraces.length;
  if (droppedEmptyCount > 0) {
    warnings.push(
      `Skipped ${droppedEmptyCount} empty TapeStation electropherogram lane(s) with no finite readings.`,
    );
  }

  const tableId = 'tbl-tapestation-trace';
  const traceTable: XYTable = {
    id: tableId,
    name: 'TapeStation Electropherogram Traces',
    kind: 'xy',
    sourceFile: filename,
    xTitle: 'Fragment Size',
    xUnits: sizeUnit,
    xFormat: 'numbers',
    xValues,
    yTitle: 'Fluorescence Intensity',
    yUnits: 'FU',
    subcolumnFormat: 'replicates',
    subcolumnCount: 1,
    series: nonEmptyTraces.map((t, idx) => ({
      id: `ser-${idx + 1}-${slugifyInstrumentId(t.meta.cleanName, `trace-${idx + 1}`)}`,
      name: t.meta.cleanName,
      subcolumns: [t.values],
      subcolumnLabels: ['FU'],
    })),
    exclusions: [],
    metadata: {
      instrument: 'tapestation',
      mode: 'electropherogram_trace',
      sizeUnit,
      traceCount: nonEmptyTraces.length,
    },
  };

  const ws = createEmptyWorkspace({
    id: 'ws-tapestation-trace',
    name: 'TapeStation Electropherogram Traces',
    description: `Overlaid TapeStation electropherogram intensity profiles (${nonEmptyTraces.length} trace(s), ${xValues.length} size points).`,
    now,
  });
  ws.tables.push(traceTable);

  ws.analyses.push({
    id: 'an-ts-trace-desc',
    name: 'Trace Intensity Descriptive Statistics',
    sourceId: tableId,
    spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
    enabled: true,
  });

  const plotId = 'plot-tapestation-trace';
  const tracePlot = createDefaultPlotSpec({
    id: plotId,
    name: 'Electropherogram Traces',
    title: 'TapeStation Electropherogram Overlay',
    sourceId: tableId,
    kind: 'xy',
    errorBar: 'none',
    palette: 'okabe_ito',
    journalPreset: 'nature-1.5col',
    widthMm: 120,
    heightMm: 75,
    xTitle: `Size (${sizeUnit})`,
    yTitle: 'Fluorescence Intensity (FU)',
    analysisIds: ['an-ts-trace-desc'],
  });
  tracePlot.showConfidenceBands = false;
  tracePlot.yAxis.min = 0;
  tracePlot.legend = { visible: true, position: 'top_right', frame: false };
  tracePlot.seriesStyles = traceTable.series.map((s) => ({
    seriesId: s.id,
    lineStyle: 'solid',
    lineWidthPt: 1.2,
    symbolSizePt: 2.2,
  }));
  ws.plots.push(tracePlot);

  ws.provenance.push({
    id: 'prov-import-tapestation-trace',
    timestamp: now,
    actor: 'importer',
    action: 'import_instrument',
    targetId: tableId,
    summary: `Imported TapeStation electropherogram CSV (${nonEmptyTraces.length} traces, ${xValues.length} Size [${sizeUnit}] points)`,
  });

  const evalRes = evaluateWorkspace(ws, { now });
  ws.computedSnapshot = evalRes.snapshot;

  return {
    instrumentId: 'tapestation',
    displayName: 'TapeStation CSV/XML',
    category: 'nucleic_acid_qc',
    recipeLabel: `TapeStation Electropherogram · Size (${sizeUnit}) vs FU`,
    summary: `Parsed ${nonEmptyTraces.length} electropherogram trace(s) across ${xValues.length} fragment size points (${sizeUnit}).`,
    workspace: ws,
    primaryTableId: tableId,
    primaryPlotId: plotId,
    autoExcludedCount: 0,
    warnings,
  };
}

function buildWellTraceWorkspace(
  text: string,
  headerRowIndex: number,
  headers: string[],
  filename: string | undefined,
  now: string,
): InstrumentImportResult {
  const delim = detectCsvDelimiter(text);
  const allRows = parseRfc4180(text, delim);
  const dataRows = allRows
    .slice(headerRowIndex + 1)
    .filter((r) => r.some((c) => c.trim().length > 0));
  const decSep = detectDecimalSeparator(dataRows, delim);

  const warnings: string[] = [];
  const allCols = headers
    .map((h, idx) => {
      const raw = h.trim();
      const isLadder = /^EL\d+\s*:/i.test(raw) || /electronic\s+ladder/i.test(raw);
      const cleanName = raw.replace(/^(?:EL\d+|[A-P]\d{1,2})\s*:\s*/i, '').trim() || raw || `Trace ${idx + 1}`;
      return { colIdx: idx, raw, cleanName, isLadder };
    })
    .filter((c) => c.raw.length > 0);

  const nonLadderCols = allCols.filter((c) => !c.isLadder);
  const ladderCols = allCols.filter((c) => c.isLadder);
  const candidateCols = nonLadderCols.length > 0 ? nonLadderCols : allCols;
  if (nonLadderCols.length > 0 && ladderCols.length > 0) {
    warnings.push(`Omitted ${ladderCols.length} electronic ladder trace(s) (${ladderCols.map((c) => c.raw).join(', ')}) from sample overlay.`);
  }

  // Extract raw fluorescence columns
  const rawSeries: CellValue[][] = candidateCols.map(() => []);
  const rawIndices: number[] = [];
  for (let r = 0; r < dataRows.length; r++) {
    const row = dataRows[r];
    let hasAnyNum = false;
    const rowVals: CellValue[] = [];
    for (let c = 0; c < candidateCols.length; c++) {
      const v = parseLocaleNumber(row[candidateCols[c].colIdx], decSep);
      if (v !== null) hasAnyNum = true;
      rowVals.push(v);
    }
    if (!hasAnyNum) continue;
    rawIndices.push(rawIndices.length + 1);
    for (let c = 0; c < candidateCols.length; c++) {
      rawSeries[c].push(rowVals[c]);
    }
  }

  // Filter out empty series (0 finite values)
  const keptIndices: number[] = [];
  for (let c = 0; c < candidateCols.length; c++) {
    if (rawSeries[c].some((v) => typeof v === 'number' && Number.isFinite(v))) {
      keptIndices.push(c);
    }
  }
  if (rawIndices.length === 0 || keptIndices.length === 0) {
    throw new Error('TapeStation electropherogram CSV contained no finite numeric intensity values.');
  }

  // Cap plotted scan points cleanly to <= 200 peak-preserving bins for crisp SVG output
  const maxBins = 200;
  const xValues: CellValue[] = [];
  const finalSeries: CellValue[][] = keptIndices.map(() => []);
  if (rawIndices.length <= maxBins) {
    for (let r = 0; r < rawIndices.length; r++) {
      xValues.push(rawIndices[r]);
      for (let k = 0; k < keptIndices.length; k++) {
        finalSeries[k].push(rawSeries[keptIndices[k]][r]);
      }
    }
  } else {
    const stride = Math.ceil(rawIndices.length / maxBins);
    for (let start = 0; start < rawIndices.length; start += stride) {
      const end = Math.min(rawIndices.length, start + stride);
      // Representative index in bin (midpoint) with peak intensity preserved per trace
      const mid = start + Math.floor((end - start) / 2);
      xValues.push(rawIndices[mid]);
      for (let k = 0; k < keptIndices.length; k++) {
        const src = rawSeries[keptIndices[k]];
        let best: number | null = null;
        for (let idx = start; idx < end; idx++) {
          const val = src[idx];
          if (typeof val === 'number' && Number.isFinite(val)) {
            if (best === null || Math.abs(val) > Math.abs(best)) best = val;
          }
        }
        finalSeries[k].push(best);
      }
    }
  }

  // Limit legend density cleanly if > 16 traces by showing first 16 or keeping all with compact labels
  const tableId = 'tbl-tapestation-trace';
  const traceTable: XYTable = {
    id: tableId,
    name: 'TapeStation Electropherogram Traces',
    kind: 'xy',
    sourceFile: filename,
    xTitle: 'Migration Index',
    xFormat: 'numbers',
    xValues,
    yTitle: 'Fluorescence Intensity',
    yUnits: 'FU',
    subcolumnFormat: 'replicates',
    subcolumnCount: 1,
    series: keptIndices.map((ci, idx) => {
      const meta = candidateCols[ci];
      return {
        id: `ser-${idx + 1}-${slugifyInstrumentId(meta.cleanName, `trace-${idx + 1}`)}`,
        name: meta.cleanName,
        subcolumns: [finalSeries[idx]],
        subcolumnLabels: ['FU'],
      };
    }),
    exclusions: [],
    metadata: {
      instrument: 'tapestation',
      mode: 'well_electropherogram_trace',
      rawPointCount: rawIndices.length,
      plottedPointCount: xValues.length,
      traceCount: keptIndices.length,
    },
  };

  const ws = createEmptyWorkspace({
    id: 'ws-tapestation-trace',
    name: 'TapeStation Electropherogram Traces',
    description: `Overlaid TapeStation electropherogram intensity profiles (${keptIndices.length} trace(s), ${rawIndices.length} scan points).`,
    now,
  });
  ws.tables.push(traceTable);

  ws.analyses.push({
    id: 'an-ts-trace-desc',
    name: 'Trace Intensity Descriptive Statistics',
    sourceId: tableId,
    spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
    enabled: true,
  });

  const plotId = 'plot-tapestation-trace';
  const tracePlot = createDefaultPlotSpec({
    id: plotId,
    name: 'Electropherogram Traces',
    title: 'TapeStation Electropherogram Overlay',
    sourceId: tableId,
    kind: 'xy',
    errorBar: 'none',
    palette: 'okabe_ito',
    journalPreset: 'nature-1.5col',
    widthMm: 120,
    heightMm: 75,
    xTitle: 'Migration Index',
    yTitle: 'Fluorescence Intensity (FU)',
    analysisIds: ['an-ts-trace-desc'],
  });
  tracePlot.showConfidenceBands = false;
  tracePlot.legend = { visible: keptIndices.length <= 12, position: 'top_right', frame: false };
  tracePlot.seriesStyles = traceTable.series.map((s) => ({
    seriesId: s.id,
    lineStyle: 'solid',
    lineWidthPt: 1.0,
    symbolSizePt: 1.4,
  }));
  ws.plots.push(tracePlot);

  ws.provenance.push({
    id: 'prov-import-tapestation-trace',
    timestamp: now,
    actor: 'importer',
    action: 'import_instrument',
    targetId: tableId,
    summary: `Imported TapeStation electropherogram CSV (${keptIndices.length} traces, ${rawIndices.length} scan points)`,
  });

  const evalRes = evaluateWorkspace(ws, { now });
  ws.computedSnapshot = evalRes.snapshot;

  return {
    instrumentId: 'tapestation',
    displayName: 'TapeStation CSV/XML',
    category: 'nucleic_acid_qc',
    recipeLabel: 'TapeStation Electropherogram · Migration Index vs FU',
    summary: `Parsed ${keptIndices.length} electropherogram trace(s) across ${rawIndices.length} scan points.`,
    workspace: ws,
    primaryTableId: tableId,
    primaryPlotId: plotId,
    autoExcludedCount: 0,
    warnings,
  };
}

export function parseTapeStation(
  input: string | Uint8Array,
  filename?: string,
): InstrumentImportResult {
  const now = new Date().toISOString();
  const det = detectTapeStationInternal(input, filename);
  if (!det) {
    throw new Error('Input is not a recognized TapeStation RINe/DIN summary (CSV/XML) or Electropherogram Trace CSV.');
  }

  const text = decodeInstrumentText(input);
  if (det.mode === 'summary_xml') {
    const parsed = parseTapeStationSummaryXml(text);
    return buildSummaryWorkspace(parsed, filename, now);
  }
  if (det.mode === 'trace_csv') {
    return buildTraceWorkspace(text, det.headerRowIndex ?? 0, det.headers ?? [], filename, now);
  }
  if (det.mode === 'well_trace_csv') {
    return buildWellTraceWorkspace(text, det.headerRowIndex ?? 0, det.headers ?? [], filename, now);
  }
  const parsed = parseTapeStationSummaryCsv(
    text,
    det.headerRowIndex ?? 0,
    det.headers ?? [],
    det.metricLabel ?? 'RINe',
  );
  return buildSummaryWorkspace(parsed, filename, now);
}

export const tapeStationAdapter: InstrumentAdapter = {
  id: 'tapestation',
  displayName: 'TapeStation CSV/XML',
  vendorHint: 'Agilent TapeStation 4150 / 4200',
  category: 'nucleic_acid_qc',
  extensions: ['.csv', '.xml', '.tsv', '.txt'],
  sampleFilename: 'tapestation-rna-rine-qc.csv',
  sampleContent: SAMPLE_TAPESTATION_CSV,
  detect: detectTapeStation,
  parse: parseTapeStation,
};
