/**
 * Clean-Room Seahorse XF Mito Stress / Glycolysis Rate Export Adapter.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Supports both `.csv`/`.tsv` text exports and multi-sheet `.xlsx` Wave Rate workbooks
 * via SigCurve's pure-TS `readXlsxWorkbook`.
 *
 * Automatically produces:
 * 1. XY OCR kinetic trace with dashed vertical injection reference lines (`Oligomycin`, `FCCP`, `Rot/AA`)
 * 2. Derived Bioenergetic Metrics Grouped table (`Basal`, `ATP-Linked`, `Maximal`, `Spare Capacity`)
 * 3. Optional ECAR kinetic trace table (`mpH/min`)
 * 4. Crisp 2-panel Nature 2-column publication Layout (`a`: OCR trace, `b`: Bioenergetic metrics)
 */

import { evaluateWorkspace } from '@sigcurve/stat-core';
import {
  createDefaultLayoutSpec,
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type CellExclusion,
  type CellValue,
  type GroupedTable,
  type ReferenceLineSpec,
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
import { readXlsxWorkbook, type XlsxCellValue } from '../xlsx.js';
import {
  decodeInstrumentText,
  isZipBytes,
  slugifyInstrumentId,
  type InstrumentAdapter,
  type InstrumentDetection,
  type InstrumentImportResult,
} from './types.js';

const QC_FLAG_RE = /^(err(?:or)?|n\/?a|nan|over|ovrflw|overflow|invalid|out[_\s-]?of[_\s-]?range|\*{3,}|--)$/i;
const BACKGROUND_GROUP_RE = /^(background|blank|unassigned|empty|media\s*only)$/i;

/**
 * Clean-room synthetic Seahorse XFe96 Cell Mito Stress Test Rate CSV.
 * 3 experimental conditions (4 replicate wells each) + 1 Background well across
 * 12 standard measurement cycles (Basal, +Oligomycin, +FCCP, +Rot/AA), including
 * 1 QC-flagged `ERR` sensor drop for non-destructive exclusion verification.
 */
export const SAMPLE_SEAHORSE_CSV = `Assay Name,Cell_Mito_Stress_Test_XFe96
Instrument,Seahorse XFe96 Analyzer
Normalization,Normalized to 20000 cells/well

Measurement,Well,Group,Time,OCR,ECAR,PER
1,A01,Background,1.3,1.2,0.4,1.8
1,B01,Vehicle,1.3,115.2,24.1,98.4
1,B02,Vehicle,1.3,111.8,23.5,95.2
1,B03,Vehicle,1.3,118.4,25.0,101.6
1,B04,Vehicle,1.3,113.6,23.8,97.1
1,C01,Metformin 2 mM,1.3,70.4,38.2,158.0
1,C02,Metformin 2 mM,1.3,67.8,37.1,152.6
1,C03,Metformin 2 mM,1.3,72.1,39.4,162.8
1,C04,Metformin 2 mM,1.3,68.9,38.0,156.4
1,D01,PGC-1a OE,1.3,152.4,21.5,87.2
1,D02,PGC-1a OE,1.3,147.8,20.8,84.5
1,D03,PGC-1a OE,1.3,156.1,22.1,90.1
1,D04,PGC-1a OE,1.3,149.6,21.2,86.0
2,A01,Background,7.8,1.1,0.3,1.5
2,B01,Vehicle,7.8,112.4,24.5,100.1
2,B02,Vehicle,7.8,109.6,23.9,97.4
2,B03,Vehicle,7.8,115.8,25.2,102.9
2,B04,Vehicle,7.8,111.2,24.2,98.8
2,C01,Metformin 2 mM,7.8,68.2,39.1,161.2
2,C02,Metformin 2 mM,7.8,65.9,38.0,156.8
2,C03,Metformin 2 mM,7.8,70.0,40.2,165.4
2,C04,Metformin 2 mM,7.8,67.1,38.8,159.9
2,D01,PGC-1a OE,7.8,148.6,21.9,89.0
2,D02,PGC-1a OE,7.8,144.2,21.3,86.4
2,D03,PGC-1a OE,7.8,152.3,22.6,91.8
2,D04,PGC-1a OE,7.8,146.5,21.7,88.1
3,A01,Background,14.3,1.0,0.4,1.6
3,B01,Vehicle,14.3,110.8,24.8,101.2
3,B02,Vehicle,14.3,108.1,24.1,98.3
3,B03,Vehicle,14.3,114.2,25.5,104.1
3,B04,Vehicle,14.3,109.5,24.4,99.6
3,C01,Metformin 2 mM,14.3,66.5,39.8,164.0
3,C02,Metformin 2 mM,14.3,64.2,38.7,159.2
3,C03,Metformin 2 mM,14.3,68.4,40.9,168.5
3,C04,Metformin 2 mM,14.3,65.3,39.4,162.1
3,D01,PGC-1a OE,14.3,146.2,22.2,90.4
3,D02,PGC-1a OE,14.3,142.5,21.6,87.8
3,D03,PGC-1a OE,14.3,150.1,22.9,93.2
3,D04,PGC-1a OE,14.3,144.8,22.0,89.5
4,A01,Background,20.8,0.9,0.5,1.9
4,B01,Vehicle,20.8,36.2,48.4,198.6
4,B02,Vehicle,20.8,34.5,47.1,193.2
4,B03,Vehicle,20.8,37.8,49.6,203.8
4,B04,Vehicle,20.8,35.4,47.9,196.4
4,C01,Metformin 2 mM,20.8,31.2,49.8,205.2
4,C02,Metformin 2 mM,20.8,29.8,48.5,199.8
4,C03,Metformin 2 mM,20.8,32.5,51.0,210.4
4,C04,Metformin 2 mM,20.8,30.4,49.2,202.6
4,D01,PGC-1a OE,20.8,44.1,44.2,181.0
4,D02,PGC-1a OE,20.8,42.3,43.1,176.4
4,D03,PGC-1a OE,20.8,45.8,45.5,186.2
4,D04,PGC-1a OE,20.8,43.2,43.8,179.5
5,A01,Background,27.3,0.9,0.5,1.8
5,B01,Vehicle,27.3,34.1,51.2,210.4
5,B02,Vehicle,27.3,32.8,49.8,204.6
5,B03,Vehicle,27.3,35.6,52.4,215.2
5,B04,Vehicle,27.3,ERR,50.5,207.8
5,C01,Metformin 2 mM,27.3,29.6,51.5,212.1
5,C02,Metformin 2 mM,27.3,28.4,50.1,206.4
5,C03,Metformin 2 mM,27.3,30.9,52.8,217.5
5,C04,Metformin 2 mM,27.3,29.1,50.9,209.6
5,D01,PGC-1a OE,27.3,41.6,46.8,191.8
5,D02,PGC-1a OE,27.3,39.9,45.6,186.9
5,D03,PGC-1a OE,27.3,43.1,48.0,196.8
5,D04,PGC-1a OE,27.3,40.8,46.2,189.4
6,A01,Background,33.8,0.8,0.5,1.7
6,B01,Vehicle,33.8,33.0,52.1,214.0
6,B02,Vehicle,33.8,31.9,50.7,208.3
6,B03,Vehicle,33.8,34.4,53.3,219.1
6,B04,Vehicle,33.8,32.6,51.4,211.2
6,C01,Metformin 2 mM,33.8,28.8,52.2,214.9
6,C02,Metformin 2 mM,33.8,27.6,50.9,209.5
6,C03,Metformin 2 mM,33.8,30.1,53.4,219.8
6,C04,Metformin 2 mM,33.8,28.2,51.6,212.4
6,D01,PGC-1a OE,33.8,40.2,47.6,195.0
6,D02,PGC-1a OE,33.8,38.7,46.4,190.1
6,D03,PGC-1a OE,33.8,41.8,48.8,200.0
6,D04,PGC-1a OE,33.8,39.5,47.0,192.6
7,A01,Background,40.3,1.0,0.4,1.6
7,B01,Vehicle,40.3,196.4,56.8,233.2
7,B02,Vehicle,40.3,191.2,55.2,226.8
7,B03,Vehicle,40.3,202.5,58.1,238.6
7,B04,Vehicle,40.3,194.8,56.0,230.1
7,C01,Metformin 2 mM,40.3,104.2,54.6,224.8
7,C02,Metformin 2 mM,40.3,99.8,53.2,219.0
7,C03,Metformin 2 mM,40.3,108.5,55.9,230.1
7,C04,Metformin 2 mM,40.3,102.1,54.0,222.4
7,D01,PGC-1a OE,40.3,279.6,52.4,214.8
7,D02,PGC-1a OE,40.3,271.4,51.1,209.5
7,D03,PGC-1a OE,40.3,286.8,53.8,220.6
7,D04,PGC-1a OE,40.3,275.2,51.9,212.8
8,A01,Background,46.8,1.0,0.4,1.6
8,B01,Vehicle,46.8,201.8,58.2,239.0
8,B02,Vehicle,46.8,195.6,56.6,232.4
8,B03,Vehicle,46.8,207.4,59.5,244.3
8,B04,Vehicle,46.8,199.1,57.4,235.8
8,C01,Metformin 2 mM,46.8,101.5,55.1,226.9
8,C02,Metformin 2 mM,46.8,97.4,53.8,221.5
8,C03,Metformin 2 mM,46.8,105.6,56.4,232.2
8,C04,Metformin 2 mM,46.8,99.6,54.5,224.4
8,D01,PGC-1a OE,46.8,284.2,53.9,221.0
8,D02,PGC-1a OE,46.8,276.0,52.5,215.2
8,D03,PGC-1a OE,46.8,292.1,55.2,226.3
8,D04,PGC-1a OE,46.8,280.4,53.2,218.1
9,A01,Background,53.3,0.9,0.4,1.5
9,B01,Vehicle,53.3,192.0,57.0,234.1
9,B02,Vehicle,53.3,187.4,55.6,228.3
9,B03,Vehicle,53.3,197.8,58.3,239.4
9,B04,Vehicle,53.3,190.2,56.3,231.2
9,C01,Metformin 2 mM,53.3,98.2,54.2,223.1
9,C02,Metformin 2 mM,53.3,94.6,52.9,217.8
9,C03,Metformin 2 mM,53.3,102.0,55.4,228.1
9,C04,Metformin 2 mM,53.3,96.4,53.6,220.7
9,D01,PGC-1a OE,53.3,269.5,52.8,216.5
9,D02,PGC-1a OE,53.3,262.1,51.4,210.7
9,D03,PGC-1a OE,53.3,276.4,54.0,221.4
9,D04,PGC-1a OE,53.3,266.0,52.1,213.6
10,A01,Background,59.8,0.8,0.3,1.2
10,B01,Vehicle,59.8,16.8,44.2,181.5
10,B02,Vehicle,59.8,15.9,43.0,176.6
10,B03,Vehicle,59.8,17.4,45.1,185.2
10,B04,Vehicle,59.8,16.2,43.6,179.0
10,C01,Metformin 2 mM,59.8,15.4,45.8,188.5
10,C02,Metformin 2 mM,59.8,14.8,44.5,183.1
10,C03,Metformin 2 mM,59.8,16.1,46.9,193.0
10,C04,Metformin 2 mM,59.8,15.0,45.2,186.0
10,D01,PGC-1a OE,59.8,18.6,41.4,169.8
10,D02,PGC-1a OE,59.8,17.8,40.2,164.8
10,D03,PGC-1a OE,59.8,19.2,42.5,174.2
10,D04,PGC-1a OE,59.8,18.1,40.9,167.7
11,A01,Background,66.3,0.8,0.3,1.2
11,B01,Vehicle,66.3,16.1,43.5,178.6
11,B02,Vehicle,66.3,15.4,42.4,174.1
11,B03,Vehicle,66.3,16.9,44.5,182.7
11,B04,Vehicle,66.3,15.7,43.0,176.6
11,C01,Metformin 2 mM,66.3,15.0,45.0,185.2
11,C02,Metformin 2 mM,66.3,14.4,43.8,180.2
11,C03,Metformin 2 mM,66.3,15.6,46.1,189.7
11,C04,Metformin 2 mM,66.3,14.7,44.4,182.7
11,D01,PGC-1a OE,66.3,18.1,40.8,167.3
11,D02,PGC-1a OE,66.3,17.4,39.7,162.8
11,D03,PGC-1a OE,66.3,18.7,41.9,171.8
11,D04,PGC-1a OE,66.3,17.7,40.3,165.2
12,A01,Background,72.8,0.7,0.3,1.1
12,B01,Vehicle,72.8,15.8,43.0,176.6
12,B02,Vehicle,72.8,15.1,41.9,172.0
12,B03,Vehicle,72.8,16.5,44.0,180.7
12,B04,Vehicle,72.8,15.4,42.5,174.5
12,C01,Metformin 2 mM,72.8,14.6,44.5,183.1
12,C02,Metformin 2 mM,72.8,14.1,43.3,178.2
12,C03,Metformin 2 mM,72.8,15.2,45.6,187.7
12,C04,Metformin 2 mM,72.8,14.3,43.9,180.7
12,D01,PGC-1a OE,72.8,17.8,40.3,165.2
12,D02,PGC-1a OE,72.8,17.1,39.2,160.7
12,D03,PGC-1a OE,72.8,18.4,41.4,169.7
12,D04,PGC-1a OE,72.8,17.4,39.8,163.2
`;

interface SeahorseHeaderMatch {
  headerRowIndex: number;
  ocrIdx: number;
  ecarIdx: number;
  measurementIdx: number;
  timeIdx: number;
  groupIdx: number;
  wellIdx: number;
  sheetName?: string;
}

interface SeahorseInjectionPort {
  port: string; // 'A' | 'B' | 'C' | 'D'
  compound: string;
}

interface SeahorseGridExtraction {
  rows: string[][];
  header: SeahorseHeaderMatch;
  sourceKind: 'xlsx' | 'csv';
  decimalSep: DecimalSeparator;
  metadata: Record<string, string>;
  hasVendorCue: boolean;
  injectionPorts?: SeahorseInjectionPort[];
}

function extractAssayConfigPorts(wb: ReturnType<typeof readXlsxWorkbook>): SeahorseInjectionPort[] {
  const cfgSheet = wb.sheets.find((s) => /assay\s*configuration/i.test(s.name.trim()));
  if (!cfgSheet) return [];
  const ports = new Map<string, string>();
  const portOrder = ['A', 'B', 'C', 'D'];
  for (const row of cfgSheet.rows) {
    const cells = row.map((c) => normalizeCellStr(c));
    for (let c = 0; c < cells.length; c++) {
      const m = /^port\s*([A-D])(?:\s*[:\-]\s*(.+))?$/i.exec(cells[c]);
      if (m) {
        const portLetter = m[1].toUpperCase();
        const compound = (m[2] ?? cells[c + 1] ?? '').trim();
        if (compound && !/^(empty|none|n\/a|-|--)$/i.test(compound)) {
          ports.set(portLetter, compound);
        }
      }
    }
  }
  return portOrder
    .filter((p) => ports.has(p))
    .map((p) => ({ port: p, compound: ports.get(p)! }));
}

function normalizeCellStr(v: XlsxCellValue | string | undefined): string {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function findSeahorseHeaderRow(rows: readonly string[][]): SeahorseHeaderMatch | null {
  const limit = Math.min(rows.length, 30);
  for (let r = 0; r < limit; r++) {
    const cells = rows[r].map((c) => c.trim());
    const ocrIdx = cells.findIndex((c) => /^ocr(?:\s*[\(\[].*[\)\]])?$/i.test(c));
    const ecarIdx = cells.findIndex((c) => /^ecar(?:\s*[\(\[].*[\)\]])?$/i.test(c));
    if (ocrIdx < 0 || ecarIdx < 0) continue;

    const measurementIdx = cells.findIndex((c) => /^measurement(?:\s*#|\s*no\.?)?$/i.test(c));
    const timeIdx = cells.findIndex((c) => /^time(?:\s*[\(\[].*[\)\]])?$/i.test(c));
    const groupIdx = cells.findIndex((c) => /^(group|condition|sample(?:\s*group)?)$/i.test(c));
    const wellIdx = cells.findIndex((c) => /^well(?:\s*id|\s*pos(?:ition)?)?$/i.test(c));

    if (measurementIdx >= 0 || timeIdx >= 0) {
      return {
        headerRowIndex: r,
        ocrIdx,
        ecarIdx,
        measurementIdx,
        timeIdx,
        groupIdx,
        wellIdx,
      };
    }
  }
  return null;
}

const SEAHORSE_PREFERRED_SHEET_RE = /rate|assay\s*configuration|seahorse|mito|glycolysis/i;
const SEAHORSE_SKIP_SHEETS = [/^raw$/i, /^styles$/i, /^calibration$/i, /^operation\s*log$/i];

function extractSeahorseGrid(
  input: string | Uint8Array,
  options: { maxRows?: number } = {},
): SeahorseGridExtraction | null {
  if (isZipBytes(input)) {
    try {
      const bytes = input as Uint8Array;
      // Fast path: read only Rate / Assay Configuration / Seahorse sheets, skipping multi-MB Raw sensor sheets
      let wb = readXlsxWorkbook(bytes, {
        sheetFilter: (name) => SEAHORSE_PREFERRED_SHEET_RE.test(name),
        ...(options.maxRows !== undefined ? { maxRows: options.maxRows } : {}),
      });

      let hasVendorCue = wb.sheets.length > 0;
      if (wb.sheets.length === 0) {
        // Fallback for custom-named sheets (e.g. Sheet1), still skipping giant Raw/diagnostic sheets
        wb = readXlsxWorkbook(bytes, {
          skipSheets: SEAHORSE_SKIP_SHEETS,
          ...(options.maxRows !== undefined ? { maxRows: options.maxRows } : {}),
        });
        hasVendorCue = wb.sheets.some((s) => SEAHORSE_PREFERRED_SHEET_RE.test(s.name));
      }

      const metadata: Record<string, string> = {};

      // Prioritize sheets whose name suggests Rate data
      const orderedSheets = [...wb.sheets].sort((a, b) => {
        const aScore = /normalized\s*rate|^rate$/i.test(a.name.trim()) ? 2 : /rate/i.test(a.name) ? 1 : 0;
        const bScore = /normalized\s*rate|^rate$/i.test(b.name.trim()) ? 2 : /rate/i.test(b.name) ? 1 : 0;
        return bScore - aScore;
      });

      const injectionPorts = extractAssayConfigPorts(wb);

      // Extract Assay Name from Assay Configuration sheet when available
      const cfgSheet = wb.sheets.find((s) => /assay\s*configuration/i.test(s.name.trim()));
      if (cfgSheet) {
        for (const row of cfgSheet.rows.slice(0, 30)) {
          const k = normalizeCellStr(row[0]).replace(/:$/, '').trim();
          const v = normalizeCellStr(row[1]);
          if (k && v && /^assay\s*name$/i.test(k)) {
            metadata['Assay Name'] = v;
            break;
          }
        }
      }

      for (const sheet of orderedSheets) {
        const strRows = sheet.rows.map((row) => row.map((c) => normalizeCellStr(c)));
        const header = findSeahorseHeaderRow(strRows);
        if (header) {
          for (let r = 0; r < header.headerRowIndex; r++) {
            const k = strRows[r][0]?.replace(/:$/, '').trim();
            const v = strRows[r][1]?.trim();
            if (k && v) metadata[k] = v;
            if (/seahorse|wave|mito\s*stress|glycolysis|xfe\d+|xfp/i.test(strRows[r].join(' '))) {
              hasVendorCue = true;
            }
          }
          const decimalSep = detectDecimalSeparator(
            strRows.slice(header.headerRowIndex + 1, header.headerRowIndex + 61),
            '\t',
          );
          return {
            rows: strRows,
            header: { ...header, sheetName: sheet.name },
            sourceKind: 'xlsx',
            decimalSep,
            metadata,
            hasVendorCue,
            ...(injectionPorts.length > 0 ? { injectionPorts } : {}),
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  const text = decodeInstrumentText(input);
  if (!text.trim()) return null;

  // Quick pre-filter so non-Seahorse files exit in microseconds
  if (!/\bOCR\b/i.test(text) || !/\bECAR\b/i.test(text)) {
    return null;
  }

  const delim = detectCsvDelimiter(text);
  const rows = parseRfc4180(text, delim);
  const header = findSeahorseHeaderRow(rows);
  if (!header) return null;

  const metadata: Record<string, string> = {};
  let hasVendorCue = /seahorse|wave|mito\s*stress|glycolysis|xfe(?:96|24)|xfp|oligomycin|fccp/i.test(
    text.slice(0, 1500),
  );
  for (let r = 0; r < header.headerRowIndex; r++) {
    const k = (rows[r][0] ?? '').replace(/:$/, '').trim();
    const v = (rows[r][1] ?? '').trim();
    if (k && v) metadata[k] = v;
    if (/seahorse|wave|mito|glycolysis/i.test(rows[r].join(' '))) {
      hasVendorCue = true;
    }
  }

  const decimalSep = detectDecimalSeparator(
    rows.slice(header.headerRowIndex + 1, header.headerRowIndex + 61),
    delim,
  );

  return {
    rows,
    header,
    sourceKind: 'csv',
    decimalSep,
    metadata,
    hasVendorCue,
  };
}

function minOf(nums: readonly number[]): number | null {
  if (nums.length === 0) return null;
  return Math.min(...nums);
}

function maxOf(nums: readonly number[]): number | null {
  if (nums.length === 0) return null;
  return Math.max(...nums);
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function detectSeahorse(input: string | Uint8Array, filename?: string): InstrumentDetection {
  const extracted = extractSeahorseGrid(input, { maxRows: 40 });
  if (!extracted) {
    return { matched: false, confidence: 0, summary: '' };
  }

  const hasGroupOrWell = extracted.header.groupIdx >= 0 || extracted.header.wellIdx >= 0;
  const filenameCue = filename ? /seahorse|mito|glyco|xf(?:e|p)|ocr/i.test(filename) : false;

  let confidence = 0.86;
  if (hasGroupOrWell) confidence = 0.94;
  if (extracted.hasVendorCue || filenameCue) confidence = 0.98;

  const sheetHint = extracted.header.sheetName ? ` (sheet "${extracted.header.sheetName}")` : '';
  const summary = `Seahorse XF ${extracted.sourceKind.toUpperCase()} Rate export${sheetHint} with OCR/ECAR time-course`;

  return {
    matched: true,
    confidence,
    summary,
  };
}

interface ParsedSeahorseRecord {
  measurement: number;
  time: number;
  group: string;
  well: string;
  ocr: number | null;
  ocrRaw: string;
  ocrFlagged: boolean;
  ecar: number | null;
  ecarRaw: string;
  ecarFlagged: boolean;
}

export function parseSeahorseExport(
  input: string | Uint8Array,
  filename?: string,
  options: { now?: string } = {},
): InstrumentImportResult {
  const now = options.now ?? new Date().toISOString();
  const extracted = extractSeahorseGrid(input);
  if (!extracted) {
    throw new Error('Input is not a recognized Seahorse XF Rate CSV/XLSX export.');
  }

  const { rows, header, metadata, sourceKind, decimalSep, injectionPorts } = extracted;
  const warnings: string[] = [];
  const records: ParsedSeahorseRecord[] = [];
  let backgroundRowCount = 0;
  const missingWellOcc = new Map<string, number>();

  for (let r = header.headerRowIndex + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.every((c) => c.trim() === '')) continue;

    const rawGroup = header.groupIdx >= 0 ? (row[header.groupIdx] ?? '').trim() : 'Sample';
    if (BACKGROUND_GROUP_RE.test(rawGroup)) {
      backgroundRowCount++;
      continue;
    }

    const rawMeas = header.measurementIdx >= 0 ? (row[header.measurementIdx] ?? '').trim() : '';
    const rawTime = header.timeIdx >= 0 ? (row[header.timeIdx] ?? '').trim() : '';
    const measNum = parseLocaleNumber(rawMeas, decimalSep);
    const timeNum = parseLocaleNumber(rawTime, decimalSep);

    if (measNum === null && timeNum === null) continue;

    const measurement = measNum ?? Math.round((timeNum ?? r) * 100) / 100;
    const time = timeNum ?? measNum ?? r;
    const group = rawGroup || 'Sample';
    let well = header.wellIdx >= 0 ? (row[header.wellIdx] ?? '').trim() : '';
    if (!well) {
      const occKey = `${group}::${measurement}`;
      const occ = (missingWellOcc.get(occKey) ?? 0) + 1;
      missingWellOcc.set(occKey, occ);
      well = `Rep${occ}`;
    }

    const ocrRaw = (row[header.ocrIdx] ?? '').trim();
    const ecarRaw = (row[header.ecarIdx] ?? '').trim();

    const ocrFlaggedToken = ocrRaw !== '' && QC_FLAG_RE.test(ocrRaw);
    const ocrVal = ocrFlaggedToken ? null : parseLocaleNumber(ocrRaw, decimalSep);
    const ocrArtifact = ocrVal !== null && ocrVal < -25;
    const ocrFlagged = ocrFlaggedToken || ocrArtifact;

    const ecarFlaggedToken = ecarRaw !== '' && QC_FLAG_RE.test(ecarRaw);
    const ecarVal = ecarFlaggedToken ? null : parseLocaleNumber(ecarRaw, decimalSep);
    const ecarFlagged = ecarFlaggedToken;

    records.push({
      measurement,
      time,
      group,
      well,
      ocr: ocrVal,
      ocrRaw,
      ocrFlagged,
      ecar: ecarVal,
      ecarRaw,
      ecarFlagged,
    });
  }

  if (records.length === 0) {
    throw new Error('Seahorse XF export contained no experimental OCR/ECAR measurement rows.');
  }

  if (backgroundRowCount > 0) {
    warnings.push(`Excluded ${backgroundRowCount} Background/Blank well measurement row(s) from analysis.`);
  }

  // Unique sorted measurement cycles & average time per cycle
  const cycleTimes = new Map<number, number[]>();
  for (const rec of records) {
    const arr = cycleTimes.get(rec.measurement) ?? [];
    arr.push(rec.time);
    cycleTimes.set(rec.measurement, arr);
  }
  const sortedCycles = [...cycleTimes.keys()].sort((a, b) => a - b);
  const cycleToRowIdx = new Map<number, number>();
  const xValues: number[] = sortedCycles.map((m, idx) => {
    cycleToRowIdx.set(m, idx);
    const ts = cycleTimes.get(m)!;
    return round3(ts.reduce((a, b) => a + b, 0) / ts.length);
  });

  // Preserve group appearance order & distinct replicate wells per group
  const groupOrder: string[] = [];
  const groupWells = new Map<string, string[]>();
  for (const rec of records) {
    if (!groupWells.has(rec.group)) {
      groupOrder.push(rec.group);
      groupWells.set(rec.group, []);
    }
    const wells = groupWells.get(rec.group)!;
    if (!wells.includes(rec.well)) {
      wells.push(rec.well);
    }
  }

  const maxReplicates = Math.max(1, ...[...groupWells.values()].map((w) => w.length));
  const ocrExclusions: CellExclusion[] = [];
  const ecarExclusions: CellExclusion[] = [];
  let exclusionCounter = 0;

  const ocrSeries = groupOrder.map((groupName, gi) => {
    const seriesId = `ser-${gi + 1}-${slugifyInstrumentId(groupName, `group-${gi + 1}`)}`;
    const wells = groupWells.get(groupName)!;
    const subcolumns: CellValue[][] = Array.from({ length: maxReplicates }, () =>
      Array.from({ length: sortedCycles.length }, () => null),
    );
    const subcolumnLabels = Array.from(
      { length: maxReplicates },
      (_, idx) => wells[idx] ?? `Rep ${idx + 1}`,
    );

    return { seriesId, groupName, wells, subcolumns, subcolumnLabels };
  });

  const ecarSeries = groupOrder.map((groupName, gi) => {
    const seriesId = `ser-ecar-${gi + 1}-${slugifyInstrumentId(groupName, `group-${gi + 1}`)}`;
    const wells = groupWells.get(groupName)!;
    const subcolumns: CellValue[][] = Array.from({ length: maxReplicates }, () =>
      Array.from({ length: sortedCycles.length }, () => null),
    );
    const subcolumnLabels = Array.from(
      { length: maxReplicates },
      (_, idx) => wells[idx] ?? `Rep ${idx + 1}`,
    );

    return { seriesId, groupName, wells, subcolumns, subcolumnLabels };
  });

  const groupIdxMap = new Map<string, number>();
  groupOrder.forEach((g, idx) => groupIdxMap.set(g, idx));

  let hasAnyEcar = false;
  for (const rec of records) {
    const gi = groupIdxMap.get(rec.group)!;
    const ri = cycleToRowIdx.get(rec.measurement)!;
    const sOcr = ocrSeries[gi];
    const sEcar = ecarSeries[gi];
    const wi = sOcr.wells.indexOf(rec.well);
    if (wi < 0) continue;

    sOcr.subcolumns[wi][ri] = rec.ocr;
    if (rec.ocrFlagged) {
      exclusionCounter++;
      ocrExclusions.push({
        id: `ex-seahorse-ocr-${exclusionCounter}`,
        cellRef: { columnId: sOcr.seriesId, subcolumnIndex: wi, rowIndex: ri },
        active: true,
        source: 'manual',
        ruleDetail: `Seahorse QC flag (${rec.ocrRaw || 'artifact'}) in well ${rec.well} cycle ${rec.measurement}`,
        reason: `Instrument OCR flag "${rec.ocrRaw || 'negative artifact'}" in well ${rec.well} (Measurement ${rec.measurement})`,
        timestamp: now,
      });
    }

    sEcar.subcolumns[wi][ri] = rec.ecar;
    if (rec.ecar !== null) hasAnyEcar = true;
    if (rec.ecarFlagged) {
      exclusionCounter++;
      ecarExclusions.push({
        id: `ex-seahorse-ecar-${exclusionCounter}`,
        cellRef: { columnId: sEcar.seriesId, subcolumnIndex: wi, rowIndex: ri },
        active: true,
        source: 'manual',
        ruleDetail: `Seahorse ECAR QC flag (${rec.ecarRaw}) in well ${rec.well} cycle ${rec.measurement}`,
        reason: `Instrument ECAR flag "${rec.ecarRaw}" in well ${rec.well} (Measurement ${rec.measurement})`,
        timestamp: now,
      });
    }
  }

  // Drop completely empty groups (0 non-excluded finite OCR observations, e.g. all-ERR or all-artifact sensor groups)
  const activeOcrExclusions = new Set(
    ocrExclusions
      .filter((e) => e.active)
      .map((e) => `${e.cellRef.columnId}:${e.cellRef.subcolumnIndex}:${e.cellRef.rowIndex}`),
  );
  const nonEmptyOcrSeries = ocrSeries.filter((s) =>
    s.subcolumns.some((sc, wi) =>
      sc.some(
        (v, ri) =>
          typeof v === 'number' &&
          Number.isFinite(v) &&
          !activeOcrExclusions.has(`${s.seriesId}:${wi}:${ri}`),
      ),
    ),
  );
  if (nonEmptyOcrSeries.length < ocrSeries.length) {
    warnings.push(
      `Skipped ${ocrSeries.length - nonEmptyOcrSeries.length} Seahorse group(s) with no non-excluded finite OCR measurements.`,
    );
  }
  const activeOcrSeries = nonEmptyOcrSeries.length > 0 ? nonEmptyOcrSeries : ocrSeries;
  const keptOcrSeriesIds = new Set(activeOcrSeries.map((s) => s.seriesId));
  const keptOcrExclusions = ocrExclusions.filter((e) => keptOcrSeriesIds.has(e.cellRef.columnId));

  if (ocrExclusions.length > 0) {
    warnings.push(
      `Auto-excluded ${ocrExclusions.length} QC-flagged OCR reading(s) non-destructively.`,
    );
  }

  const assayTitle =
    metadata['Assay Name'] ||
    (filename ? filename.replace(/\.[^.]+$/, '') : 'Seahorse XF Mito Stress Test');

  const ocrTable: XYTable = {
    id: 'tbl-seahorse-ocr',
    name: `${assayTitle} — OCR Kinetic Profile`,
    kind: 'xy',
    sourceFile: filename,
    xTitle: 'Time',
    xUnits: 'min',
    xFormat: 'numbers',
    xValues,
    yTitle: 'OCR',
    yUnits: 'pmol/min',
    subcolumnFormat: 'replicates',
    subcolumnCount: maxReplicates,
    series: activeOcrSeries.map((s) => ({
      id: s.seriesId,
      name: s.groupName,
      subcolumns: s.subcolumns,
      subcolumnLabels: s.subcolumnLabels,
    })),
    exclusions: keptOcrExclusions,
    metadata: {
      instrument: 'Seahorse XF',
      sourceFormat: sourceKind,
      measurements: sortedCycles.length,
      groups: activeOcrSeries.length,
    },
  };

  // Determine injection phase boundaries from Assay Configuration when available, else 4-phase heuristic
  const nCycles = sortedCycles.length;
  const injectionRefLines: ReferenceLineSpec[] = [];
  let bOligo = 0;
  let bFccp = 0;
  let bRot = 0;
  let hasMitoPhases = nCycles >= 4;

  const hasAssayConfigPorts = Boolean(injectionPorts && injectionPorts.length > 0);
  if (hasAssayConfigPorts && injectionPorts && nCycles >= injectionPorts.length + 1) {
    const totalPhases = injectionPorts.length + 1;
    const phaseLen = Math.max(1, Math.floor(nCycles / totalPhases));
    const portStarts = new Map<string, number>();
    for (let pi = 0; pi < injectionPorts.length; pi++) {
      const startIdx = Math.min((pi + 1) * phaseLen, nCycles - 1);
      portStarts.set(injectionPorts[pi].port, startIdx);
      if (startIdx > 0 && startIdx < nCycles) {
        injectionRefLines.push({
          id: `inj-port-${injectionPorts[pi].port.toLowerCase()}`,
          axis: 'x',
          value: round3((xValues[startIdx - 1] + xValues[startIdx]) / 2),
          label: injectionPorts[pi].compound,
          color: '#475569',
          dashArray: '2 1.5',
          strokeWidthPt: 0.65,
        });
      }
    }
    const oligoPort = injectionPorts.find((p) => /oligo/i.test(p.compound));
    const fccpPort = injectionPorts.find((p) => /fccp|bam15|dnp|uncoupler/i.test(p.compound));
    const rotPort = injectionPorts.find((p) => /rot|antimycin|\baa\b/i.test(p.compound));
    if (oligoPort && fccpPort && rotPort) {
      bOligo = portStarts.get(oligoPort.port)!;
      bFccp = portStarts.get(fccpPort.port)!;
      bRot = portStarts.get(rotPort.port)!;
    } else {
      hasMitoPhases = false;
      warnings.push(
        `Detected non-Mito Stress Test injection protocol (${injectionPorts.map((p) => `${p.port}: ${p.compound}`).join(', ')}); skipping Mito Stress bioenergetic metrics.`,
      );
    }
  } else if (nCycles >= 4) {
    const isExplicitNonMitoTitle =
      /\b(glycolysis|glyco\s*rate|atp\s*rate|real-?time\s*atp)\b/i.test(assayTitle) &&
      !/\bmito/i.test(assayTitle);
    if (isExplicitNonMitoTitle) {
      hasMitoPhases = false;
      warnings.push(
        `Detected non-Mito Stress Test protocol ("${assayTitle}"); skipping Mito Stress bioenergetic metrics.`,
      );
    } else {
      const phaseSize = Math.max(1, Math.floor(nCycles / 4));
      bOligo = Math.min(phaseSize, nCycles - 1);
      bFccp = Math.min(phaseSize * 2, nCycles - 1);
      bRot = Math.min(phaseSize * 3, nCycles - 1);
      if (nCycles !== 12 && !hasAssayConfigPorts) {
        warnings.push(
          `No Assay Configuration injection schedule found (${nCycles} cycles); assumed equal 4-phase Mito Stress Test boundaries.`,
        );
      }
      if (bOligo > 0 && bOligo < nCycles) {
        injectionRefLines.push({
          id: 'inj-oligomycin',
          axis: 'x',
          value: round3((xValues[bOligo - 1] + xValues[bOligo]) / 2),
          label: 'Oligomycin',
          color: '#475569',
          dashArray: '2 1.5',
          strokeWidthPt: 0.65,
        });
      }
      if (nCycles >= 6 && bFccp > bOligo && bFccp < nCycles) {
        injectionRefLines.push({
          id: 'inj-fccp',
          axis: 'x',
          value: round3((xValues[bFccp - 1] + xValues[bFccp]) / 2),
          label: 'FCCP',
          color: '#475569',
          dashArray: '2 1.5',
          strokeWidthPt: 0.65,
        });
      }
      if (nCycles >= 8 && bRot > bFccp && bRot < nCycles) {
        injectionRefLines.push({
          id: 'inj-rotaa',
          axis: 'x',
          value: round3((xValues[bRot - 1] + xValues[bRot]) / 2),
          label: 'Rot/AA',
          color: '#475569',
          dashArray: '2 1.5',
          strokeWidthPt: 0.65,
        });
      }
    }
  } else {
    hasMitoPhases = false;
    warnings.push(
      `Only ${nCycles} measurement cycle(s) detected (< 4); skipping derived Mito Stress bioenergetic metrics.`,
    );
  }

  // Derive Bioenergetic Metrics GroupedTable (Basal, ATP-Linked, Maximal, Spare Capacity)
  // Agilent Wave formulas:
  //   Non-Mito = min(Rot/AA phase)  (null if Rot/AA phase has no valid readings -> Basal/Maximal/Spare = null)
  //   Basal = last_pre_Oligo - Non-Mito
  //   ATP-Linked = last_pre_Oligo - min(Oligo phase)
  //   Maximal = max(FCCP phase) - Non-Mito  (null if FCCP or Rot/AA phase has no valid readings)
  //   Spare Capacity = Maximal - Basal      (may be negative if FCCP < Basal)
  const metricLabels = ['Basal', 'ATP-Linked', 'Maximal', 'Spare Capacity'];

  const metricGroups = activeOcrSeries.map((s, gi) => {
    const subcolumns: CellValue[][] = Array.from({ length: maxReplicates }, () => [
      null,
      null,
      null,
      null,
    ]);

    if (hasMitoPhases) {
      for (let wi = 0; wi < s.wells.length; wi++) {
        const readPhase = (start: number, end: number): number[] => {
          const vals: number[] = [];
          for (let r = start; r < Math.min(end, nCycles); r++) {
            if (activeOcrExclusions.has(`${s.seriesId}:${wi}:${r}`)) continue;
            const v = s.subcolumns[wi][r];
            if (typeof v === 'number' && Number.isFinite(v)) vals.push(v);
          }
          return vals;
        };

        const pBasal = readPhase(0, bOligo);
        const pOligo = readPhase(bOligo, bFccp);
        const pFccp = readPhase(bFccp, bRot);
        const pRot = readPhase(bRot, nCycles);

        const nonMito = pRot.length > 0 ? minOf(pRot) : null;
        const basalRaw = pBasal.length > 0 ? pBasal[pBasal.length - 1] : null;
        const oligoMin = minOf(pOligo);
        const fccpMax = maxOf(pFccp);

        const basal = basalRaw !== null && nonMito !== null ? round3(basalRaw - nonMito) : null;
        const atpLinked =
          basalRaw !== null && oligoMin !== null ? round3(basalRaw - oligoMin) : null;
        const maximal = fccpMax !== null && nonMito !== null ? round3(fccpMax - nonMito) : null;
        const spareCapacity =
          maximal !== null && basal !== null ? round3(maximal - basal) : null;

        subcolumns[wi] = [basal, atpLinked, maximal, spareCapacity];
      }
    }

    return {
      id: `grp-${gi + 1}-${slugifyInstrumentId(s.groupName, `group-${gi + 1}`)}`,
      name: s.groupName,
      subcolumns,
      subcolumnLabels: s.subcolumnLabels,
    };
  });

  const nonEmptyMetricGroups = metricGroups.filter((grp) =>
    grp.subcolumns.some((sc) => sc.some((v) => typeof v === 'number' && Number.isFinite(v))),
  );
  const includeMetrics = hasMitoPhases && nonEmptyMetricGroups.length > 0;

  const metricsTable: GroupedTable = {
    id: 'tbl-seahorse-metrics',
    name: `${assayTitle} — Bioenergetic Metrics`,
    kind: 'grouped',
    sourceFile: filename,
    rowFactorName: 'Bioenergetic Metric',
    columnFactorName: 'Condition',
    yTitle: 'OCR',
    yUnits: 'pmol/min',
    rowLabels: metricLabels,
    subcolumnFormat: 'replicates',
    subcolumnCount: maxReplicates,
    groups: nonEmptyMetricGroups,
    exclusions: [],
    metadata: {
      instrument: 'Seahorse XF',
      derivedFrom: ocrTable.id,
      protocol: 'Cell Mito Stress Test',
    },
  };

  // Check if Two-Way ANOVA has >= 2 groups and >= 2 observations per cell
  let minCellCount = Number.POSITIVE_INFINITY;
  for (let r = 0; r < metricLabels.length; r++) {
    for (const grp of nonEmptyMetricGroups) {
      let n = 0;
      for (const sc of grp.subcolumns) {
        if (typeof sc[r] === 'number' && Number.isFinite(sc[r])) n++;
      }
      if (n < minCellCount) minCellCount = n;
    }
  }
  const canRunTwoWayAnova = includeMetrics && nonEmptyMetricGroups.length >= 2 && minCellCount >= 2;

  const ws: SigCurveWorkspace = createEmptyWorkspace({
    id: `ws-seahorse-${slugifyInstrumentId(assayTitle, 'mito')}`,
    name: `Seahorse XF — ${assayTitle}`,
    description: includeMetrics
      ? 'Auto-imported Seahorse XF Cell Mito Stress Test with OCR kinetic profile, injection markers (Oligomycin, FCCP, Rot/AA), and derived Bioenergetic Metrics.'
      : 'Auto-imported Seahorse XF OCR/ECAR kinetic profile.',
    now,
  });

  ws.tables.push(ocrTable);
  if (includeMetrics) {
    ws.tables.push(metricsTable);
  }

  if (hasAnyEcar) {
    const activeEcarExclusions = new Set(
      ecarExclusions
        .filter((e) => e.active)
        .map((e) => `${e.cellRef.columnId}:${e.cellRef.subcolumnIndex}:${e.cellRef.rowIndex}`),
    );
    const nonEmptyEcarSeries = ecarSeries.filter((s) =>
      s.subcolumns.some((sc, wi) =>
        sc.some(
          (v, ri) =>
            typeof v === 'number' &&
            Number.isFinite(v) &&
            !activeEcarExclusions.has(`${s.seriesId}:${wi}:${ri}`),
        ),
      ),
    );
    if (nonEmptyEcarSeries.length > 0) {
      const keptEcarIds = new Set(nonEmptyEcarSeries.map((s) => s.seriesId));
      const ecarTable: XYTable = {
        id: 'tbl-seahorse-ecar',
        name: `${assayTitle} — ECAR Kinetic Profile`,
        kind: 'xy',
        sourceFile: filename,
        xTitle: 'Time',
        xUnits: 'min',
        xFormat: 'numbers',
        xValues: [...xValues],
        yTitle: 'ECAR',
        yUnits: 'mpH/min',
        subcolumnFormat: 'replicates',
        subcolumnCount: maxReplicates,
        series: nonEmptyEcarSeries.map((s) => ({
          id: s.seriesId,
          name: s.groupName,
          subcolumns: s.subcolumns,
          subcolumnLabels: s.subcolumnLabels,
        })),
        exclusions: ecarExclusions.filter((e) => keptEcarIds.has(e.cellRef.columnId)),
        metadata: {
          instrument: 'Seahorse XF',
          channel: 'ECAR',
        },
      };
      ws.tables.push(ecarTable);
    }
  }

  ws.analyses.push({
    id: 'an-seahorse-ocr-desc',
    name: 'OCR Kinetic Descriptive Summary',
    sourceId: ocrTable.id,
    spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
    enabled: true,
  });

  if (includeMetrics) {
    ws.analyses.push({
      id: 'an-seahorse-metrics',
      name: canRunTwoWayAnova
        ? 'Two-Way ANOVA (Bioenergetic Metrics × Condition)'
        : 'Bioenergetic Metrics Summary',
      sourceId: metricsTable.id,
      spec: canRunTwoWayAnova
        ? {
            kind: 'two_way_anova',
            method: 'ordinary_type3',
            postHoc: { method: 'tukey', family: 'within_rows', alpha: 0.05 },
            alpha: 0.05,
          }
        : { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
      enabled: true,
    });
  }

  // Compute tight publication-grade axis limits so injection lines & legend never overlap
  const maxTime = xValues.length > 0 ? Math.max(...xValues) : 75;
  const xMaxNice = Math.max(20, Math.ceil((maxTime + 12) / 10) * 10);

  let maxOcr = 0;
  for (const s of activeOcrSeries) {
    for (let wi = 0; wi < s.subcolumns.length; wi++) {
      for (let ri = 0; ri < s.subcolumns[wi].length; ri++) {
        if (activeOcrExclusions.has(`${s.seriesId}:${wi}:${ri}`)) continue;
        const v = s.subcolumns[wi][ri];
        if (typeof v === 'number' && Number.isFinite(v) && v > maxOcr) maxOcr = v;
      }
    }
  }
  const ocrYMaxNice = maxOcr > 0 ? Math.ceil((maxOcr * 1.18) / 50) * 50 : 250;

  let maxMetric = 0;
  for (const grp of nonEmptyMetricGroups) {
    for (const sc of grp.subcolumns) {
      for (const v of sc) {
        if (typeof v === 'number' && Number.isFinite(v) && v > maxMetric) maxMetric = v;
      }
    }
  }
  const metricsYMaxNice = maxMetric > 0 ? Math.ceil((maxMetric * 1.24) / 50) * 50 : 250;

  const ocrPlot = createDefaultPlotSpec({
    id: 'plot-seahorse-ocr',
    name: 'OCR Kinetic Trace',
    title: includeMetrics ? 'Mito Stress Test — OCR Profile' : `${assayTitle} — OCR Profile`,
    sourceId: ocrTable.id,
    kind: 'xy',
    analysisIds: ['an-seahorse-ocr-desc'],
    errorBar: 'sd',
    palette: 'okabe_ito',
    journalPreset: 'nature-1col',
    widthMm: 94,
    heightMm: 66,
    xTitle: 'Time (min)',
    yTitle: 'OCR (pmol/min)',
  });
  ocrPlot.xAxis.min = 0;
  ocrPlot.xAxis.max = xMaxNice;
  ocrPlot.yAxis.min = 0;
  ocrPlot.yAxis.max = ocrYMaxNice;
  ocrPlot.referenceLines = injectionRefLines;
  ocrPlot.seriesStyles = activeOcrSeries.map((s) => ({
    seriesId: s.seriesId,
    lineStyle: 'solid',
    lineWidthPt: 1.2,
  }));
  // Place legend inside the open upper-right post-Rot/AA region below the Rot/AA label
  ocrPlot.legend = {
    visible: true,
    position: 'top_right',
    offsetMm: { x: 63.5, y: 16.5 },
    frame: false,
  };

  ws.plots.push(ocrPlot);

  let primaryLayoutId: string | undefined;
  if (includeMetrics) {
    const metricsPlot = createDefaultPlotSpec({
      id: 'plot-seahorse-metrics',
      name: 'Bioenergetic Metrics',
      title: 'Mitochondrial Bioenergetics',
      sourceId: metricsTable.id,
      kind: 'grouped',
      representation: 'points_mean_sd',
      errorBar: 'sd',
      analysisIds: ['an-seahorse-metrics'],
      palette: 'okabe_ito',
      journalPreset: 'nature-1col',
      widthMm: 81,
      heightMm: 66,
      xTitle: 'Parameter',
      yTitle: 'OCR (pmol/min)',
    });
    metricsPlot.yAxis.min = 0;
    metricsPlot.yAxis.max = metricsYMaxNice;
    metricsPlot.legend = { visible: true, position: 'top_left', frame: false };

    ws.plots.push(metricsPlot);

    const layout = createDefaultLayoutSpec({
      id: 'layout-seahorse-mito',
      name: 'Seahorse XF Mito Stress Figure (Nature 2-col)',
      journalPreset: 'nature-2col',
      widthMm: 183,
      heightMm: 78,
    });
    layout.panels.push(
      {
        id: 'panel-a',
        plotId: ocrPlot.id,
        xMm: 3,
        yMm: 6,
        widthMm: 94,
        heightMm: 66,
      },
      {
        id: 'panel-b',
        plotId: metricsPlot.id,
        xMm: 99,
        yMm: 6,
        widthMm: 81,
        heightMm: 66,
      },
    );
    ws.layouts.push(layout);
    primaryLayoutId = layout.id;
  }

  ws.provenance.push({
    id: 'prov-import-seahorse',
    timestamp: now,
    actor: 'importer',
    action: 'import_instrument',
    summary: `Imported Seahorse XF ${sourceKind.toUpperCase()} (${activeOcrSeries.length} groups, ${sortedCycles.length} measurements, ${ocrExclusions.length} QC flag(s))`,
  });

  const evaluated = evaluateWorkspace(ws, { now });
  ws.computedSnapshot = evaluated.snapshot;

  const autoExcludedCount = ocrExclusions.length + ecarExclusions.length;
  return {
    instrumentId: 'seahorse',
    displayName: 'Seahorse XF',
    category: 'metabolism',
    recipeLabel: includeMetrics
      ? 'Mito Stress OCR + Bioenergetics (2-Panel)'
      : 'Seahorse XF OCR Kinetic Profile',
    summary: includeMetrics
      ? `${activeOcrSeries.length} condition(s) × ${sortedCycles.length} cycles (Oligomycin / FCCP / Rot-AA + Bioenergetic Metrics)`
      : `${activeOcrSeries.length} condition(s) × ${sortedCycles.length} cycles (OCR kinetic profile)`,
    workspace: ws,
    primaryTableId: ocrTable.id,
    primaryPlotId: ocrPlot.id,
    ...(primaryLayoutId ? { primaryLayoutId } : {}),
    autoExcludedCount,
    warnings,
  };
}

export const seahorseAdapter: InstrumentAdapter = {
  id: 'seahorse',
  displayName: 'Seahorse XF',
  vendorHint: 'Agilent Seahorse XFe96 / XFe24 / XFp',
  category: 'metabolism',
  extensions: ['.xlsx', '.csv', '.tsv'],
  sampleFilename: 'seahorse_mito_stress_rate.csv',
  sampleContent: SAMPLE_SEAHORSE_CSV,
  detect: detectSeahorse,
  parse: (input, filename) => parseSeahorseExport(input, filename),
};
