/**
 * RFC 4180 CSV/TSV Codec with Delimiter & European Locale Auto-Detection,
 * Tidy Long-Format (R / pandas) -> Prism Table Pivoting, and Tidy CSV Serialization.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Features:
 * - Automatic delimiter detection (comma, tab, semicolon)
 * - Automatic European decimal-comma detection (`1,23` with `;` or `\t` delimiters)
 * - Preserves string headers (e.g., `SEPT7`, `MARCH1`) verbatim
 * - Optional spreadsheet formula-injection prefix neutralization on export
 * - `autoDetectTidyMapping(csvText)`: detects tidy R/pandas long-format schemas
 * - `pivotTidyCsvToPrismTable(csvText, mapping)`: pivots tidy CSV into XY/Column/Grouped/Nested DataTable
 * - `serializeTableToTidyCsv(table)`: exports any SigCurve DataTable to tidy long-format CSV
 */

import {
  getCellAnnotation,
  isCellExcluded,
  parseCensoredCellText,
  type CellAnnotation,
  type CellValue,
  type ColumnTable,
  type DataTable,
  type GroupedDataColumn,
  type GroupedTable,
  type NestedBioReplicate,
  type NestedGroupColumn,
  type NestedTable,
  type NumericDataColumn,
  type ParsedCellAnnotation,
  type XYSeriesColumn,
  type XYTable,
} from '@sigcurve/stat-core/schema';

export type CsvDelimiter = ',' | '\t' | ';';
export type DecimalSeparator = '.' | ',';

export interface CsvParseOptions {
  delimiter?: CsvDelimiter;
  decimalSeparator?: DecimalSeparator;
  hasHeader?: boolean;
  trimCells?: boolean;
}

export interface ParsedCsvGrid {
  delimiter: CsvDelimiter;
  decimalSeparator: DecimalSeparator;
  headers: string[];
  rows: string[][];
}

const EURO_DECIMAL_RE = /^[+-]?(?:\d+,\d+|\d{1,3}(?:\.\d{3})+,\d+)(?:[eE][+-]?\d+)?$/;
const STD_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Extract up to `maxRecords` non-empty logical CSV records while keeping quoted
 * multiline fields intact so embedded newlines do not break delimiter detection.
 */
function extractQuoteAwareRecords(text: string, maxRecords = 60): string[] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: string[] = [];
  const len = src.length;
  let recStart = 0;
  let inQuotes = false;
  let atFieldStart = true;
  let quoteStartPos = -1;
  const MAX_QUOTED_SPAN = 65_536;

  for (let i = 0; i < len && records.length < maxRecords; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          i++;
        } else {
          inQuotes = false;
          atFieldStart = false;
        }
      } else if (i - quoteStartPos > MAX_QUOTED_SPAN) {
        // Guard against genuinely unclosed quotes in malformed files
        inQuotes = false;
        atFieldStart = false;
      }
    } else if (ch === '"' && atFieldStart) {
      inQuotes = true;
      quoteStartPos = i;
    } else if (ch === ',' || ch === ';' || ch === '\t') {
      atFieldStart = true;
    } else if (ch === ' ') {
      // Leading spaces before an opening quote keep atFieldStart true
    } else if (ch === '\r' || ch === '\n') {
      const rec = src.slice(recStart, i).trim();
      if (rec.length > 0) records.push(rec);
      if (ch === '\r' && src[i + 1] === '\n') i++;
      recStart = i + 1;
      atFieldStart = true;
    } else {
      atFieldStart = false;
    }
  }

  if (records.length < maxRecords && recStart < len) {
    const rec = src.slice(recStart).trim();
    if (rec.length > 0) records.push(rec);
  }
  return records;
}

/** Detect the most likely delimiter from the first non-empty lines of text. */
export function detectCsvDelimiter(text: string): CsvDelimiter {
  const sampleLines = extractQuoteAwareRecords(text, 60);

  if (sampleLines.length === 0) return ',';

  const candidates: CsvDelimiter[] = ['\t', ',', ';'];
  let bestDelim: CsvDelimiter = ',';
  let bestScore = -1;

  const scoreLines = (lines: string[], delim: CsvDelimiter): number => {
    const counts = lines.map((line) =>
      delim === ',' ? countUnquotedCommasExcludingEuroDecimals(line) : countUnquoted(line, delim),
    );
    const nonZero = counts.filter((c) => c > 0);
    if (nonZero.length === 0) return -1;
    const avg = nonZero.reduce((a, b) => a + b, 0) / lines.length;
    // Use modal non-zero delimiter count so leading metadata lines do not penalize consistency
    const freq = new Map<number, number>();
    let modeCount = 0;
    for (const c of nonZero) {
      const next = (freq.get(c) ?? 0) + 1;
      freq.set(c, next);
      if (next > modeCount) modeCount = next;
    }
    const consistency = modeCount / lines.length;
    // Slight preference for tab and comma when scores tie
    const tieBonus = delim === '\t' ? 0.05 : delim === ',' ? 0.03 : 0;
    // Bonus when splitting by `;` or `\t` reveals European decimal-comma numbers
    let euroBonus = 0;
    if (delim === ';' || delim === '\t') {
      let euroCells = 0;
      for (const line of lines) {
        if (countUnquoted(line, delim) === 0) continue;
        for (const f of splitUnquotedFields(line, delim)) {
          if (EURO_DECIMAL_RE.test(f.trim())) euroCells++;
        }
      }
      if (euroCells >= 2) euroBonus = 0.5;
    }
    return avg * (0.4 + 0.6 * consistency) + tieBonus + euroBonus;
  };

  // When a file has leading metadata lines, the actual table appears in the trailing lines of the window.
  const tailLines = sampleLines.length > 12 ? sampleLines.slice(-10) : sampleLines;

  for (const delim of candidates) {
    const fullScore = scoreLines(sampleLines, delim);
    const tailScore = tailLines === sampleLines ? fullScore : scoreLines(tailLines, delim);
    const score = tailLines === sampleLines ? fullScore : Math.max(fullScore, tailScore * 1.15);
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }
  return bestDelim;
}

function countUnquoted(line: string, delim: string): number {
  let inQuotes = false;
  let atFieldStart = true;
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          i++;
        } else {
          inQuotes = false;
          atFieldStart = false;
        }
      }
    } else if (ch === '"' && atFieldStart) {
      inQuotes = true;
    } else if (ch === delim) {
      count++;
      atFieldStart = true;
    } else if (ch !== ' ' && (delim === '\t' || ch !== '\t')) {
      atFieldStart = false;
    }
  }
  return count;
}

function splitUnquotedFields(line: string, delim: string): string[] {
  const fields: string[] = [];
  let inQuotes = false;
  let atFieldStart = true;
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          i++;
        } else {
          inQuotes = false;
          atFieldStart = false;
        }
      }
    } else if (ch === '"' && atFieldStart) {
      inQuotes = true;
    } else if (ch === delim) {
      fields.push(line.slice(start, i));
      start = i + 1;
      atFieldStart = true;
    } else if (ch !== ' ' && (delim === '\t' || ch !== '\t')) {
      atFieldStart = false;
    }
  }
  fields.push(line.slice(start));
  return fields;
}

/**
 * Count unquoted commas while ignoring decimal commas inside European-formatted numbers
 * (e.g., `0,452;0,812;1,234` or `1,1\t2,2`) when `;` or `\t` is also present on the line.
 */
function countUnquotedCommasExcludingEuroDecimals(line: string): number {
  const rawCommas = countUnquoted(line, ',');
  if (rawCommas === 0) return 0;
  const altDelim =
    countUnquoted(line, ';') > 0 ? ';' : countUnquoted(line, '\t') > 0 ? '\t' : null;
  if (!altDelim) return rawCommas;
  const fields = splitUnquotedFields(line, altDelim);
  let euroDecimalCommas = 0;
  for (const field of fields) {
    const trimmed = field.trim();
    if (EURO_DECIMAL_RE.test(trimmed)) {
      euroDecimalCommas++;
    }
  }
  return Math.max(0, rawCommas - euroDecimalCommas);
}

/** Detect whether numeric cells use European decimal comma (`,` instead of `.`). */
export function detectDecimalSeparator(
  rows: readonly string[][],
  delimiter: CsvDelimiter,
): DecimalSeparator {
  if (delimiter === ',') return '.';
  let euroMatches = 0;
  let dotMatches = 0;
  const maxRows = Math.min(rows.length, 60);
  for (let r = 0; r < maxRows; r++) {
    for (const raw of rows[r]) {
      const s = raw.trim();
      if (!s) continue;
      if (EURO_DECIMAL_RE.test(s)) euroMatches++;
      else if (STD_NUMBER_RE.test(s) && s.includes('.')) dotMatches++;
    }
  }
  return euroMatches > 0 && euroMatches >= dotMatches ? ',' : '.';
}

/** Parse RFC 4180 CSV/TSV text into a 2D array of raw cell strings. */
export function parseRfc4180(text: string, delimiter: CsvDelimiter): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"' && (field.length === 0 || field.trim() === '')) {
        field = '';
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        if (src[i + 1] === '\n') i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Strip trailing completely empty rows
  while (rows.length > 0 && rows[rows.length - 1].every((c) => c.trim() === '')) {
    rows.pop();
  }
  return rows;
}

const MISSING_VALUE =
  /^(n\/?[ad]|nan|null|none|missing|bdl|undetermined|ovrflw|#n\/a|#\S+[!?]|[<>]\s*\S+|[-.*?]+)$/i;

/**
 * Decide from the cells themselves whether the first row is a header.
 * Counting numbers per row is not enough, because blank cells lower the count.
 * Returns undefined when the cells do not settle it.
 */
export function detectCsvHeaderRow(rows: readonly string[][]): boolean | undefined {
  const isNumber = (c: string) => parseLocaleNumber(c, '.') !== null || parseLocaleNumber(c, ',') !== null;
  const first = rows[0].map((c) => c.trim());
  const isLabel = (c: string) => c !== '' && !isNumber(c) && !MISSING_VALUE.test(c);
  const labels = first.filter(isLabel).length;
  // A label above a column that otherwise holds only numbers is a heading, unless it is a lone
  // note such as "failed" in a row of readings.
  if (isLabel(first[0]) || labels > first.filter(isNumber).length) {
    const labelled = first.some((c, i) => {
      if (!isLabel(c)) return false;
      let seen = false;
      for (let r = 1; r < rows.length; r++) {
        const v = (rows[r][i] ?? '').trim();
        if (v === '' || MISSING_VALUE.test(v)) continue;
        if (!isNumber(v)) return false;
        seen = true;
      }
      return seen;
    });
    if (labelled) return true;
  }
  // A row that starts with a number and has no labels is data, however sparse. Three layouts stay
  // open: a blank corner, merged headings ("0,,10,,") and a header one cell short (R's write.table).
  const filled = first.flatMap((c, i) => (c === '' ? [] : [i]));
  const gap = first.length / filled.length;
  const merged = filled.length > 1 && gap > 1 && filled.every((at, k) => at === k * gap);
  const short = rows.length > 1 && first.length < rows[1].length;
  if (isNumber(first[0]) && labels === 0 && !merged && !short) return false;
  return undefined;
}

/** Parse a CSV/TSV string with automatic delimiter & locale detection. */
export function parseCsvGrid(text: string, options: CsvParseOptions = {}): ParsedCsvGrid {
  const delimiter = options.delimiter ?? detectCsvDelimiter(text);
  const rawRows = parseRfc4180(text, delimiter);
  const trim = options.trimCells ?? true;
  const normalized = trim
    ? rawRows.map((r) => r.map((c) => c.trim()))
    : rawRows;

  if (normalized.length === 0) {
    return {
      delimiter,
      decimalSeparator: options.decimalSeparator ?? '.',
      headers: [],
      rows: [],
    };
  }

  // Auto-detect header if not specified: header row has fewer numeric values than row 1
  let hasHeader = options.hasHeader;
  if (hasHeader === undefined) {
    if (normalized.length === 1) {
      const nonEmpty = normalized[0].filter((c) => c.trim() !== '');
      const numCount = nonEmpty.filter(
        (c) => parseLocaleNumber(c, '.') !== null || parseLocaleNumber(c, ',') !== null,
      ).length;
      hasHeader = nonEmpty.length > 0 && numCount === 0;
    } else {
      const firstRowNums = normalized[0].filter((c) => parseLocaleNumber(c, '.') !== null || parseLocaleNumber(c, ',') !== null).length;
      const secondRowNums = normalized[1].filter((c) => parseLocaleNumber(c, '.') !== null || parseLocaleNumber(c, ',') !== null).length;
      hasHeader = detectCsvHeaderRow(normalized) ?? (firstRowNums < secondRowNums || firstRowNums === 0);
    }
  }

  // Compute max column count across all rows so narrow banner/metadata leading
  // rows (e.g., a 1-cell section title followed by 18-col rows) do not truncate headers.
  let maxCols = 0;
  for (const r of normalized) {
    if (r.length > maxCols) maxCols = r.length;
  }

  const headers = Array.from({ length: maxCols }, (_, i) => {
    if (hasHeader) {
      const h = normalized[0][i];
      return h || `Column ${i + 1}`;
    }
    return `Column ${i + 1}`;
  });
  const dataRows = hasHeader ? normalized.slice(1) : normalized;
  const decimalSeparator =
    options.decimalSeparator ?? detectDecimalSeparator(dataRows, delimiter);

  return {
    delimiter,
    decimalSeparator,
    headers,
    rows: dataRows,
  };
}

/** Parse a number string respecting decimal separator (returns null if blank or non-numeric). */
export function parseLocaleNumber(
  raw: string | number | null | undefined,
  decimalSeparator: DecimalSeparator = '.',
): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const trimmed = raw.trim();
  if (!trimmed || /^(na|n\/a|nan|null|nd|undetermined|ovrflw|-|--)$/i.test(trimmed)) {
    return null;
  }
  // Guard >15-digit raw integer IDs / barcodes against IEEE 754 float64 precision loss
  if (/^[+-]?\d+$/.test(trimmed) && trimmed.replace(/^[+-]/, '').length > 15) {
    return null;
  }
  let cleaned = trimmed;
  if (decimalSeparator === ',') {
    // Strip thousands dot/space if comma is decimal
    cleaned = cleaned.replace(/\s+/g, '');
    if (cleaned.includes(',') && cleaned.includes('.')) {
      cleaned = cleaned.replaceAll('.', '').replace(',', '.');
    } else if (cleaned.includes(',')) {
      cleaned = cleaned.replace(',', '.');
    } else if (/^[+-]?\d{1,3}(?:\.\d{3}){2,}(?:[eE][+-]?\d+)?$/.test(cleaned)) {
      // Unambiguous European multi-dot thousands (e.g., 1.234.567 or 1.234.567e2)
      cleaned = cleaned.replaceAll('.', '');
    }
  } else {
    // Strip thousands commas (e.g., 1,234.56 or 1,234.56e2 or 1,234,567)
    if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(cleaned)) {
      cleaned = cleaned.replaceAll(',', '');
    }
  }
  if (!STD_NUMBER_RE.test(cleaned)) return null;
  const val = Number(cleaned);
  if (!Number.isFinite(val)) return null;
  if (/^[+-]?\d+$/.test(cleaned) && !Number.isSafeInteger(val)) return null;
  return val;
}

const FORMULA_LEADING_TRIGGER_RE = /^[\s\u0000-\u001f]*[=+\-@|]|^[\t\r]/;

function shouldNeutralizeFormulaString(s: string): boolean {
  if (!FORMULA_LEADING_TRIGGER_RE.test(s)) return false;
  // Exempt strict signed numeric literals (e.g. "-1.25", "+3.5e-2") so genuine numeric strings
  // stay unprefixed while formulas like "=CMD()", "  =CMD()", "+SUM(A1)", "-1+1" are neutralized.
  const trimmed = s.trim();
  if (STD_NUMBER_RE.test(trimmed) || EURO_DECIMAL_RE.test(trimmed)) {
    return false;
  }
  return true;
}

export interface CsvSerializeOptions {
  delimiter?: CsvDelimiter;
  decimalSeparator?: DecimalSeparator;
  /** Neutralize spreadsheet formula prefixes (=, +, -, @, including leading whitespace) on string cells. */
  neutralizeFormulas?: boolean;
  lineEnding?: '\n' | '\r\n';
}

export function formatCsvField(
  val: string | number | null | undefined,
  options: CsvSerializeOptions = {},
): string {
  if (val === null || val === undefined) return '';
  const delim = options.delimiter ?? ',';
  const dec = options.decimalSeparator ?? '.';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '';
    const s = dec === ',' ? String(val).replace('.', ',') : String(val);
    return s.includes(delim) ? `"${s}"` : s;
  }
  let s = String(val);
  if (options.neutralizeFormulas && shouldNeutralizeFormulaString(s)) {
    s = `'${s}`;
  }
  if (s.includes(delim) || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

export function serializeCsvGrid(
  headers: readonly string[] | null,
  rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>,
  options: CsvSerializeOptions = {},
): string {
  const delim = options.delimiter ?? ',';
  const eol = options.lineEnding ?? '\n';
  const lines: string[] = [];
  if (headers && headers.length > 0) {
    lines.push(headers.map((h) => formatCsvField(h, options)).join(delim));
  }
  for (const row of rows) {
    lines.push(row.map((cell) => formatCsvField(cell, options)).join(delim));
  }
  return lines.join(eol) + eol;
}

// ============================================================================
// Tidy Long-Format (R / pandas) CSV -> Prism DataTable Auto-Detection & Pivot
// ============================================================================

export type TidyTargetKind = 'xy' | 'column' | 'grouped' | 'nested';

export interface TidyColumnProfile {
  name: string;
  index: number;
  numericRatio: number;
  uniqueCount: number;
  nonEmptyCount: number;
  sampleValues: string[];
}

export interface TidyColumnMapping {
  targetKind: TidyTargetKind;
  /** Column header for numeric response / measurement value (required). */
  valueColumn: string;
  /** Column header for primary group / treatment / condition / series. */
  groupColumn?: string | null;
  /** Column header for numeric X (dose/conc/time) in `xy` OR row factor in `grouped`. */
  xOrRowColumn?: string | null;
  /** Column header for biological replicate / donor / batch (`nested` SuperPlot) or replicate ID. */
  batchOrReplicateColumn?: string | null;
  /** Optional resulting table name override. */
  tableName?: string;
  /** Optional resulting table ID override. */
  tableId?: string;
  /** Optional CSV parse options override. */
  csvOptions?: CsvParseOptions;
}

export interface TidyAutoDetectResult {
  /** True when the CSV appears to be long-format tidy R/pandas data rather than wide Prism columns. */
  isTidyLongFormat: boolean;
  /** Heuristic confidence score in [0, 1]. */
  confidence: number;
  /** Recommended SigCurve table archetype (`xy`, `column`, `grouped`, or `nested`). */
  recommendedKind: TidyTargetKind;
  /** Pre-populated column mapping ready for `pivotTidyCsvToPrismTable`. */
  mapping: TidyColumnMapping;
  /** Parsed CSV column headers. */
  headers: string[];
  /** Number of parsed data rows. */
  rowCount: number;
  /** Column-level summary profiles for interactive UI mapping dropdowns. */
  columns: TidyColumnProfile[];
  /** Plain-English explanation of the recommended mapping. */
  rationale: string;
}

/** Realistic tidy R / pandas SuperPlot sample CSV (group × donor × technical cells). */
export const SAMPLE_TIDY_CSV_SUPERPLOT = `treatment,donor,migration_speed
Vehicle,Donor_1,18.4
Vehicle,Donor_1,21.2
Vehicle,Donor_1,19.6
Vehicle,Donor_1,20.8
Vehicle,Donor_2,24.1
Vehicle,Donor_2,26.8
Vehicle,Donor_2,23.5
Vehicle,Donor_2,25.2
Vehicle,Donor_3,15.8
Vehicle,Donor_3,17.4
Vehicle,Donor_3,16.2
Vehicle,Donor_3,18.1
Drug_1uM,Donor_1,29.5
Drug_1uM,Donor_1,31.8
Drug_1uM,Donor_1,28.9
Drug_1uM,Donor_1,30.6
Drug_1uM,Donor_2,35.4
Drug_1uM,Donor_2,38.1
Drug_1uM,Donor_2,34.8
Drug_1uM,Donor_2,36.9
Drug_1uM,Donor_3,25.6
Drug_1uM,Donor_3,27.8
Drug_1uM,Donor_3,24.9
Drug_1uM,Donor_3,26.5
Drug_10uM,Donor_1,42.3
Drug_10uM,Donor_1,45.6
Drug_10uM,Donor_1,41.8
Drug_10uM,Donor_1,43.9
Drug_10uM,Donor_2,48.5
Drug_10uM,Donor_2,51.2
Drug_10uM,Donor_2,47.9
Drug_10uM,Donor_2,49.6
Drug_10uM,Donor_3,38.2
Drug_10uM,Donor_3,40.9
Drug_10uM,Donor_3,37.6
Drug_10uM,Donor_3,39.4
`;

/** Realistic tidy R / pandas dose-response sample CSV (dose × compound × replicate × response). */
export const SAMPLE_TIDY_CSV_DOSE_RESPONSE = `log10_dose,compound,replicate,viability
-9.0,Compound_A,1,98.2
-9.0,Compound_A,2,99.5
-8.0,Compound_A,1,66.4
-8.0,Compound_A,2,63.8
-7.0,Compound_A,1,16.2
-7.0,Compound_A,2,14.9
-6.0,Compound_A,1,6.4
-6.0,Compound_A,2,5.9
-9.0,Compound_B,1,97.6
-9.0,Compound_B,2,98.4
-8.0,Compound_B,1,91.8
-8.0,Compound_B,2,90.2
-7.0,Compound_B,1,71.5
-7.0,Compound_B,2,73.1
-6.0,Compound_B,1,29.4
-6.0,Compound_B,2,31.2
`;

const VALUE_NAME_EXACT_RE =
  /^(value|val|response|resp|viability|intensity|signal|od|od450|absorbance|fluorescence|luminescence|measurement|measure|metric|y|y_val|y_value|expression|fold_change|velocity|speed|migration_speed|binding|volume|area|count|reading|score|result|pct|percent|activity|cfu|mfi|ct|delta_ct|conc_measured)$/i;
const VALUE_NAME_PARTIAL_RE =
  /(value|response|viability|speed|velocity|binding|absorbance|fluorescen|luminescen|od\d*|signal|expression|volume|activity|measure|reading|intensity|fold|pct|percent|score|result)/i;

const X_NUMERIC_NAME_EXACT_RE =
  /^(x|dose|conc|concentration|log_dose|log10_dose|log_conc|log10_conc|log_x|log10_x|time|time_h|time_min|time_d|hour|hours|hr|day|days|min|minute|minutes|sec|substrate|ligand|dilution|molarity)$/i;
const X_NUMERIC_NAME_PARTIAL_RE =
  /(dose|conc|substrate|ligand|dilution|log10|log_x|time_h|time_min|hours|minutes)/i;

const ROW_FACTOR_NAME_RE =
  /(timepoint|time_point|day|week|visit|stage|phase|row_factor|marker|gene|target|cytokine|tissue|cell_type|population|assay|stimulus|genotype|sex|age_group|factor_?b|row)/i;

const BATCH_EXACT_RE =
  /^(donor|donor_id|batch|batch_id|bio_rep|bio_rep_id|bio_replicate|bio_replicate_id|biorep|biological_replicate|biological_replicate_id|biologicalreplicateid|unit|unit_id|unitid|experimental_unit|experimental_unit_id|experiment|exp|exp_id|plate|plate_id|mouse|mouse_id|animal|animal_id|subject|subject_id|patient|patient_id|specimen|specimen_id|litter|litter_id|cage|cage_id|slide|slide_id|rep|replicate|run|block)$/i;
const BATCH_STRONG_NESTED_RE =
  /(donor|batch|bio(?:logical)?_?rep(?:licate)?(?:_?id)?|unit_?id|experimental_?unit|experiment|exp_?id|litter|animal|mouse|patient|subject|specimen|plate|slide|cage)/i;

const GROUP_NAME_RE =
  /(group|treatment|treat|condition|cond|drug|compound|series|arm|strain|cell_line|line|category|class|cohort|agent|inhibitor|agonist|sample_group|col_factor|genotype|therapy)/i;

function slugifyCsvId(raw: string, fallback: string): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return clean || fallback;
}

function makeUniqueIds(names: readonly string[], prefix: string): string[] {
  const seen = new Map<string, number>();
  return names.map((name, idx) => {
    const base = `${prefix}-${slugifyCsvId(name, String(idx + 1))}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count + 1}`;
  });
}

function deduplicateTidyHeaders(rawHeaders: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return rawHeaders.map((raw, idx) => {
    const base = raw.trim() || `Column ${idx + 1}`;
    const key = base.toLowerCase();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? base : `${base} (${count})`;
  });
}

function stripDedupSuffix(name: string): string {
  return name.replace(/\s+\(\d+\)$/, '');
}

function profileCsvColumns(grid: ParsedCsvGrid, headersOverride?: readonly string[]): TidyColumnProfile[] {
  const effectiveHeaders = headersOverride ?? grid.headers;
  return effectiveHeaders.map((name, index) => {
    let nonEmptyCount = 0;
    let numericCount = 0;
    let censoredCount = 0;
    const uniqueSet = new Set<string>();
    const sampleValues: string[] = [];

    for (const row of grid.rows) {
      const cell = (row[index] ?? '').trim();
      if (!cell) continue;
      nonEmptyCount += 1;
      if (parseLocaleNumber(cell, grid.decimalSeparator) !== null) {
        numericCount += 1;
      } else if (parseCensoredCellText(cell, grid.decimalSeparator) !== null) {
        censoredCount += 1;
      }
      if (!uniqueSet.has(cell)) {
        uniqueSet.add(cell);
        if (sampleValues.length < 5) sampleValues.push(cell);
      }
    }

    const effectiveNumeric = numericCount > 0 ? numericCount + censoredCount : numericCount;
    return {
      name,
      index,
      numericRatio: nonEmptyCount > 0 ? effectiveNumeric / nonEmptyCount : 0,
      uniqueCount: uniqueSet.size,
      nonEmptyCount,
      sampleValues,
    };
  });
}

function computeAvgRowsPerCell(
  grid: ParsedCsvGrid,
  colAIdx: number,
  colBIdx: number,
): { avgObs: number; uniquePairs: number; maxBatchesPerGroup: number } {
  const pairCounts = new Map<string, number>();
  const batchesByGroup = new Map<string, Set<string>>();

  for (const row of grid.rows) {
    const a = (row[colAIdx] ?? '').trim();
    const b = (row[colBIdx] ?? '').trim();
    if (!a || !b) continue;
    const key = `${a}\u0000${b}`;
    pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
    let set = batchesByGroup.get(a);
    if (!set) {
      set = new Set<string>();
      batchesByGroup.set(a, set);
    }
    set.add(b);
  }

  let total = 0;
  for (const c of pairCounts.values()) total += c;
  let maxBatchesPerGroup = 0;
  for (const set of batchesByGroup.values()) {
    if (set.size > maxBatchesPerGroup) maxBatchesPerGroup = set.size;
  }
  return {
    avgObs: pairCounts.size > 0 ? total / pairCounts.size : 0,
    uniquePairs: pairCounts.size,
    maxBatchesPerGroup,
  };
}

/**
 * Inspect a CSV/TSV string to detect whether it is R / pandas tidy long-format data
 * and recommend the optimal Prism table archetype (`xy`, `column`, `grouped`, or `nested`)
 * along with its pre-mapped column roles.
 */
export function autoDetectTidyMapping(
  csvText: string,
  options: CsvParseOptions = {},
): TidyAutoDetectResult {
  const grid = parseCsvGrid(csvText, options);
  const headers = deduplicateTidyHeaders(grid.headers);
  const columns = profileCsvColumns(grid, headers);
  const rowCount = grid.rows.length;

  if (headers.length < 2 || rowCount === 0) {
    const fallbackVal = headers[headers.length - 1] ?? 'value';
    return {
      isTidyLongFormat: false,
      confidence: 0,
      recommendedKind: 'column',
      mapping: { targetKind: 'column', valueColumn: fallbackVal },
      headers,
      rowCount,
      columns,
      rationale: 'Too few columns or rows for tidy long-format auto-pivoting.',
    };
  }

  const numericCols = columns.filter((c) => c.numericRatio >= 0.75 && c.nonEmptyCount > 0);
  const categoricalCols = columns.filter((c) => c.numericRatio < 0.75 && c.nonEmptyCount > 0);

  // 1. Pick Value / Response column
  const scoreValueCol = (c: TidyColumnProfile): number => {
    if (c.numericRatio < 0.75) return -100;
    const baseName = stripDedupSuffix(c.name);
    let s = 10;
    if (VALUE_NAME_EXACT_RE.test(baseName)) s += 50;
    else if (VALUE_NAME_PARTIAL_RE.test(baseName)) s += 30;
    if (X_NUMERIC_NAME_EXACT_RE.test(baseName)) s -= 40;
    if (BATCH_EXACT_RE.test(baseName)) s -= 35;
    // Prefer higher-cardinality continuous column on the right
    s += (c.index / Math.max(1, columns.length)) * 8;
    if (c.uniqueCount > Math.min(4, rowCount * 0.4)) s += 6;
    return s;
  };

  let valueCol: TidyColumnProfile | undefined;
  let bestValScore = -999;
  for (const c of numericCols) {
    const sc = scoreValueCol(c);
    if (sc > bestValScore) {
      bestValScore = sc;
      valueCol = c;
    }
  }
  if (!valueCol) {
    valueCol = columns[columns.length - 1];
  }

  const remaining = columns.filter((c) => c.index !== valueCol!.index);

  // 2. Look for numeric X column (`dose`, `conc`, `x`, `time`, `substrate`, `ligand`)
  let xNumCol: TidyColumnProfile | undefined;
  let bestXScore = 0;
  for (const c of remaining) {
    if (c.numericRatio < 0.75) continue;
    const baseName = stripDedupSuffix(c.name);
    let sc = 0;
    if (X_NUMERIC_NAME_EXACT_RE.test(baseName)) sc += 60;
    else if (X_NUMERIC_NAME_PARTIAL_RE.test(baseName)) sc += 40;
    if (BATCH_EXACT_RE.test(baseName)) sc -= 50;
    if (sc > bestXScore) {
      bestXScore = sc;
      xNumCol = c;
    }
  }

  // 3. Look for Batch / Donor / Replicate column
  let batchCol: TidyColumnProfile | undefined;
  let bestBatchScore = 0;
  for (const c of remaining) {
    if (xNumCol && c.index === xNumCol.index) continue;
    const baseName = stripDedupSuffix(c.name);
    let sc = 0;
    if (BATCH_EXACT_RE.test(baseName)) sc += 55;
    else if (BATCH_STRONG_NESTED_RE.test(baseName)) sc += 40;
    if (sc > bestBatchScore) {
      bestBatchScore = sc;
      batchCol = c;
    }
  }

  // 4. Look for Primary Group / Treatment / Series column
  let groupCol: TidyColumnProfile | undefined;
  let bestGroupScore = 0;
  for (const c of remaining) {
    if (xNumCol && c.index === xNumCol.index) continue;
    if (batchCol && c.index === batchCol.index) continue;
    const baseName = stripDedupSuffix(c.name);
    let sc = 0;
    if (GROUP_NAME_RE.test(baseName)) sc += 55;
    if (c.numericRatio < 0.5) sc += 25;
    if (c.uniqueCount >= 2 && c.uniqueCount < rowCount) sc += 15;
    if (ROW_FACTOR_NAME_RE.test(baseName)) sc -= 10;
    if (sc > bestGroupScore) {
      bestGroupScore = sc;
      groupCol = c;
    }
  }

  // 5. Look for Secondary Categorical Row Factor (for `grouped` 2-way tables)
  let rowFactorCol: TidyColumnProfile | undefined;
  let bestRowScore = 0;
  for (const c of remaining) {
    if (xNumCol && c.index === xNumCol.index) continue;
    if (batchCol && c.index === batchCol.index) continue;
    if (groupCol && c.index === groupCol.index) continue;
    if (c.uniqueCount < 2 || c.uniqueCount >= rowCount) continue;
    const baseName = stripDedupSuffix(c.name);
    let sc = 0;
    if (ROW_FACTOR_NAME_RE.test(baseName)) sc += 50;
    if (c.numericRatio < 0.5) sc += 20;
    if (sc > bestRowScore) {
      bestRowScore = sc;
      rowFactorCol = c;
    }
  }

  // Fallback: if we had a rowFactorCol-named column that didn't get assigned to groupCol
  if (!groupCol && rowFactorCol) {
    groupCol = rowFactorCol;
    rowFactorCol = undefined;
  }

  // Decide target archetype
  let recommendedKind: TidyTargetKind = 'column';
  let xOrRowColumn: string | null = null;
  let batchOrReplicateColumn: string | null = batchCol?.name ?? null;
  let rationale = '';
  let confidence = 0.5;

  if (xNumCol) {
    recommendedKind = 'xy';
    xOrRowColumn = xNumCol.name;
    confidence = groupCol ? 0.94 : 0.84;
    rationale = groupCol
      ? `Detected numeric X ("${xNumCol.name}"), series ("${groupCol.name}"), and response ("${valueCol.name}") -> XY table.`
      : `Detected numeric X ("${xNumCol.name}") and response ("${valueCol.name}") -> XY table.`;
  } else if (groupCol && batchCol) {
    const nesting = computeAvgRowsPerCell(grid, groupCol.index, batchCol.index);
    const strongNestedName = BATCH_STRONG_NESTED_RE.test(batchCol.name);
    if (nesting.avgObs > 1.2 && (strongNestedName || nesting.maxBatchesPerGroup >= 2)) {
      recommendedKind = 'nested';
      batchOrReplicateColumn = batchCol.name;
      confidence = 0.95;
      rationale = `Detected hierarchical condition ("${groupCol.name}") × biological replicate ("${batchCol.name}", ~${nesting.avgObs.toFixed(1)} technical obs/replicate) -> Nested SuperPlot table.`;
    } else if (rowFactorCol) {
      recommendedKind = 'grouped';
      xOrRowColumn = rowFactorCol.name;
      confidence = 0.92;
      rationale = `Detected two factors ("${rowFactorCol.name}" × "${groupCol.name}") with replicate ID ("${batchCol.name}") -> Grouped 2-way table.`;
    } else {
      recommendedKind = 'column';
      confidence = 0.86;
      rationale = `Detected group ("${groupCol.name}") and response ("${valueCol.name}") with 1 observation per replicate ("${batchCol.name}") -> Column table.`;
    }
  } else if (groupCol && rowFactorCol) {
    recommendedKind = 'grouped';
    xOrRowColumn = rowFactorCol.name;
    confidence = 0.9;
    rationale = `Detected two categorical factors ("${rowFactorCol.name}" × "${groupCol.name}") and response ("${valueCol.name}") -> Grouped 2-way table.`;
  } else if (groupCol) {
    recommendedKind = 'column';
    confidence = 0.88;
    rationale = `Detected categorical group ("${groupCol.name}") and numeric response ("${valueCol.name}") -> Column table.`;
  } else {
    recommendedKind = 'column';
    confidence = 0.2;
    rationale = 'All columns appear numeric (wide format) rather than tidy long-format.';
  }

  // Wide Prism tables have all-numeric columns and no categorical factor or explicit tidy X/value pair
  const hasExplicitTidyX =
    Boolean(xNumCol) &&
    (Boolean(groupCol) ||
      (VALUE_NAME_EXACT_RE.test(stripDedupSuffix(valueCol.name)) &&
        X_NUMERIC_NAME_EXACT_RE.test(stripDedupSuffix(xNumCol!.name))));
  const hasRepeatingCategoricalGroup =
    Boolean(groupCol) &&
    groupCol!.numericRatio < 0.5 &&
    groupCol!.uniqueCount >= 1 &&
    groupCol!.uniqueCount < rowCount;

  const isTidyLongFormat =
    numericCols.length > 0 &&
    (hasRepeatingCategoricalGroup || hasExplicitTidyX) &&
    (categoricalCols.length > 0 || hasExplicitTidyX);

  if (!isTidyLongFormat) {
    confidence = Math.min(confidence, 0.35);
  }

  const mapping: TidyColumnMapping = {
    targetKind: recommendedKind,
    valueColumn: valueCol.name,
    groupColumn: groupCol?.name ?? null,
    xOrRowColumn,
    batchOrReplicateColumn,
  };

  return {
    isTidyLongFormat,
    confidence,
    recommendedKind,
    mapping,
    headers,
    rowCount,
    columns,
    rationale,
  };
}

function resolveHeaderIndex(
  dedupHeaders: readonly string[],
  rawHeaders: readonly string[],
  colName: string | null | undefined,
  profiles?: readonly TidyColumnProfile[],
  preferNumeric?: boolean,
): number {
  if (!colName) return -1;
  // 1. Exact match on deduplicated headers (handles e.g. "Value (2)")
  const exactDedup = dedupHeaders.indexOf(colName);
  // Check whether rawHeaders had multiple columns sharing this exact un-deduplicated name
  const lower = colName.trim().toLowerCase();
  const rawMatches: number[] = [];
  for (let i = 0; i < rawHeaders.length; i++) {
    if (rawHeaders[i].trim().toLowerCase() === lower) rawMatches.push(i);
  }
  if (rawMatches.length > 1 && profiles && preferNumeric !== undefined) {
    // Disambiguate duplicate raw header by numeric profile when caller passed un-deduplicated name
    let bestIdx = rawMatches[0];
    let bestRatio = profiles[bestIdx]?.numericRatio ?? 0;
    for (const idx of rawMatches.slice(1)) {
      const r = profiles[idx]?.numericRatio ?? 0;
      if (preferNumeric ? r > bestRatio : r < bestRatio) {
        bestRatio = r;
        bestIdx = idx;
      }
    }
    return bestIdx;
  }
  if (exactDedup !== -1) return exactDedup;
  const ciDedup = dedupHeaders.findIndex((h) => h.trim().toLowerCase() === lower);
  if (ciDedup !== -1) return ciDedup;
  return rawMatches.length > 0 ? rawMatches[0] : -1;
}

/**
 * Pivot a tidy long-format R / pandas CSV into a strongly-typed SigCurve Prism `DataTable`
 * (`XYTable`, `ColumnTable`, `GroupedTable`, or `NestedTable` for SuperPlots).
 */
export function pivotTidyCsvToPrismTable(
  csvText: string,
  mapping?: Partial<TidyColumnMapping>,
): XYTable | ColumnTable | GroupedTable | NestedTable {
  const auto = autoDetectTidyMapping(csvText, mapping?.csvOptions);
  const resolved: TidyColumnMapping = {
    targetKind: mapping?.targetKind ?? auto.mapping.targetKind,
    valueColumn: mapping?.valueColumn ?? auto.mapping.valueColumn,
    groupColumn:
      mapping?.groupColumn !== undefined ? mapping.groupColumn : auto.mapping.groupColumn,
    xOrRowColumn:
      mapping?.xOrRowColumn !== undefined ? mapping.xOrRowColumn : auto.mapping.xOrRowColumn,
    batchOrReplicateColumn:
      mapping?.batchOrReplicateColumn !== undefined
        ? mapping.batchOrReplicateColumn
        : auto.mapping.batchOrReplicateColumn,
    tableName: mapping?.tableName,
    tableId: mapping?.tableId,
    csvOptions: mapping?.csvOptions,
  };

  const grid = parseCsvGrid(csvText, resolved.csvOptions);
  const dedupHeaders = deduplicateTidyHeaders(grid.headers);
  const profiles = profileCsvColumns(grid, dedupHeaders);
  const valIdx = resolveHeaderIndex(dedupHeaders, grid.headers, resolved.valueColumn, profiles, true);
  if (valIdx === -1) {
    throw new Error(
      `Tidy CSV pivot failed: valueColumn "${resolved.valueColumn}" not found in headers [${dedupHeaders.join(', ')}]`,
    );
  }

  const grpIdx = resolveHeaderIndex(dedupHeaders, grid.headers, resolved.groupColumn, profiles, false);
  const xRowIdx = resolveHeaderIndex(
    dedupHeaders,
    grid.headers,
    resolved.xOrRowColumn,
    profiles,
    resolved.targetKind === 'xy' ? true : undefined,
  );
  const batchIdx = resolveHeaderIndex(dedupHeaders, grid.headers, resolved.batchOrReplicateColumn, profiles);

  const tableName =
    resolved.tableName?.trim() ||
    `${grid.headers[valIdx] || resolved.valueColumn} (${resolved.targetKind === 'nested' ? 'SuperPlot' : resolved.targetKind.toUpperCase()} Pivot)`;
  const tableId = resolved.tableId?.trim() || `tbl-tidy-${slugifyCsvId(tableName, 'import')}`;

  if (resolved.targetKind === 'xy') {
    if (xRowIdx === -1) {
      throw new Error(
        `Tidy CSV pivot to XY requires a valid xOrRowColumn (got "${resolved.xOrRowColumn ?? ''}")`,
      );
    }

    const xSet = new Set<number>();
    const seriesOrder: string[] = [];
    const seriesSeen = new Set<string>();
    const cellMap = new Map<
      string,
      Array<{ repKey: string; value: CellValue; annotation?: ParsedCellAnnotation }>
    >();

    let usedRows = 0;
    for (let r = 0; r < grid.rows.length; r++) {
      const row = grid.rows[r];
      const xNum = parseLocaleNumber(row[xRowIdx], grid.decimalSeparator);
      const yNum = parseLocaleNumber(row[valIdx], grid.decimalSeparator);
      const yAnn = yNum === null ? parseCensoredCellText(row[valIdx] ?? '', grid.decimalSeparator) : null;
      if (xNum === null || (yNum === null && !yAnn)) continue;
      const seriesName = (grpIdx !== -1 ? row[grpIdx]?.trim() : '') || resolved.valueColumn;
      const repKey = batchIdx !== -1 ? (row[batchIdx]?.trim() || String(r)) : String(r);

      xSet.add(xNum);
      if (!seriesSeen.has(seriesName)) {
        seriesSeen.add(seriesName);
        seriesOrder.push(seriesName);
      }
      const key = `${seriesName}\u0000${xNum}`;
      let list = cellMap.get(key);
      if (!list) {
        list = [];
        cellMap.set(key, list);
      }
      list.push({ repKey, value: yNum, ...(yAnn ? { annotation: yAnn } : {}) });
      usedRows += 1;
    }

    const xValues = Array.from(xSet).sort((a, b) => a - b);
    let subcolumnCount = 1;
    for (const list of cellMap.values()) {
      if (list.length > subcolumnCount) subcolumnCount = list.length;
    }

    const seriesIds = makeUniqueIds(seriesOrder, 'ser');
    const cellAnnotations: CellAnnotation[] = [];
    const series: XYSeriesColumn[] = seriesOrder.map((name, sIdx) => {
      const sid = seriesIds[sIdx];
      const subcolumns: CellValue[][] = Array.from({ length: subcolumnCount }, () =>
        Array<CellValue>(xValues.length).fill(null),
      );
      for (let xi = 0; xi < xValues.length; xi++) {
        const entries = cellMap.get(`${name}\u0000${xValues[xi]}`);
        if (!entries) continue;
        for (let rep = 0; rep < entries.length && rep < subcolumnCount; rep++) {
          subcolumns[rep][xi] = entries[rep].value;
          if (entries[rep].annotation) {
            cellAnnotations.push({
              cellRef: { columnId: sid, subcolumnIndex: rep, rowIndex: xi },
              ...entries[rep].annotation!,
            });
          }
        }
      }
      return {
        id: sid,
        name,
        subcolumns,
        subcolumnLabels: Array.from({ length: subcolumnCount }, (_, i) => `Rep ${i + 1}`),
      };
    });

    return {
      id: tableId,
      name: tableName,
      kind: 'xy',
      xTitle: grid.headers[xRowIdx],
      yTitle: grid.headers[valIdx],
      xFormat: 'numbers',
      xValues,
      subcolumnFormat: 'replicates',
      subcolumnCount,
      series,
      exclusions: [],
      ...(cellAnnotations.length > 0 ? { cellAnnotations } : {}),
      metadata: {
        tidySource: true,
        inputRows: grid.rows.length,
        usedRows,
      },
    };
  }

  if (resolved.targetKind === 'nested') {
    if (batchIdx === -1) {
      throw new Error(
        `Tidy CSV pivot to nested requires an explicit biological replicate / unit column (e.g. biological_replicate_id, unit_id, donor, mouse, batch, or pass --batch-col). Refusing to collapse observations into 1 replicate (headers: [${dedupHeaders.join(', ')}]).`,
      );
    }
    const groupOrder: string[] = [];
    const groupBatches = new Map<
      string,
      Map<string, Array<{ value: CellValue; annotation?: ParsedCellAnnotation }>>
    >();
    let usedRows = 0;
    let missingReplicateRows = 0;

    for (const row of grid.rows) {
      const yNum = parseLocaleNumber(row[valIdx], grid.decimalSeparator);
      const yAnn = yNum === null ? parseCensoredCellText(row[valIdx] ?? '', grid.decimalSeparator) : null;
      if (yNum === null && !yAnn) continue;
      const gName = (grpIdx !== -1 ? row[grpIdx]?.trim() : '') || 'Group 1';
      const bName = row[batchIdx]?.trim() ?? '';
      if (!bName) {
        missingReplicateRows += 1;
        continue;
      }
      let bMap = groupBatches.get(gName);
      if (!bMap) {
        bMap = new Map<string, Array<{ value: CellValue; annotation?: ParsedCellAnnotation }>>();
        groupBatches.set(gName, bMap);
        groupOrder.push(gName);
      }
      let vals = bMap.get(bName);
      if (!vals) {
        vals = [];
        bMap.set(bName, vals);
      }
      vals.push({ value: yNum, ...(yAnn ? { annotation: yAnn } : {}) });
      usedRows += 1;
    }

    if (usedRows === 0) {
      throw new Error(
        `Tidy CSV pivot to nested found 0 rows with valid numeric "${resolved.valueColumn}" and non-empty biological replicate ID in "${grid.headers[batchIdx]}"${missingReplicateRows > 0 ? ` (${missingReplicateRows} row(s) missing replicate ID)` : ''}.`,
      );
    }

    const groupIds = makeUniqueIds(groupOrder, 'grp');
    const cellAnnotations: CellAnnotation[] = [];
    const groups: NestedGroupColumn[] = groupOrder.map((gName, gIdx) => {
      const gid = groupIds[gIdx];
      const bMap = groupBatches.get(gName)!;
      const bNames = Array.from(bMap.keys());
      const repIds = makeUniqueIds(bNames, `${gid}-rep`);
      const replicates: NestedBioReplicate[] = bNames.map((bName, bIdx) => {
        const entries = bMap.get(bName)!;
        entries.forEach((entry, rIdx) => {
          if (entry.annotation) {
            cellAnnotations.push({
              cellRef: { columnId: gid, subcolumnIndex: bIdx, rowIndex: rIdx },
              ...entry.annotation,
            });
          }
        });
        return {
          id: repIds[bIdx],
          name: bName,
          batchId: bName,
          values: entries.map((e) => e.value),
        };
      });
      return {
        id: gid,
        name: gName,
        replicates,
      };
    });

    return {
      id: tableId,
      name: tableName,
      kind: 'nested',
      groupFactorName: grpIdx !== -1 ? grid.headers[grpIdx] : 'Condition',
      bioReplicateLabel: batchIdx !== -1 ? grid.headers[batchIdx] : 'Donor',
      yTitle: grid.headers[valIdx],
      groups,
      exclusions: [],
      ...(cellAnnotations.length > 0 ? { cellAnnotations } : {}),
      metadata: {
        tidySource: true,
        inputRows: grid.rows.length,
        usedRows,
      },
    };
  }

  if (resolved.targetKind === 'grouped') {
    if (xRowIdx === -1) {
      throw new Error(
        `Tidy CSV pivot to Grouped requires a valid xOrRowColumn (got "${resolved.xOrRowColumn ?? ''}")`,
      );
    }
    const rowLabels: string[] = [];
    const rowSeen = new Set<string>();
    const groupOrder: string[] = [];
    const groupSeen = new Set<string>();
    const cellMap = new Map<
      string,
      Array<{ subj?: string; value: CellValue; annotation?: ParsedCellAnnotation }>
    >();
    const subjectOrder: string[] = [];
    const subjectSeen = new Set<string>();
    const subjectsByGroup = new Map<string, Set<string>>();
    const cellSubjectSeen = new Set<string>();
    let hasDuplicateSubjectInCell = false;
    let usedRows = 0;

    for (const row of grid.rows) {
      const yNum = parseLocaleNumber(row[valIdx], grid.decimalSeparator);
      const yAnn = yNum === null ? parseCensoredCellText(row[valIdx] ?? '', grid.decimalSeparator) : null;
      if (yNum === null && !yAnn) continue;
      const rLabel = row[xRowIdx]?.trim();
      if (!rLabel) continue;
      const gName = (grpIdx !== -1 ? row[grpIdx]?.trim() : '') || 'Group 1';
      if (!rowSeen.has(rLabel)) {
        rowSeen.add(rLabel);
        rowLabels.push(rLabel);
      }
      if (!groupSeen.has(gName)) {
        groupSeen.add(gName);
        groupOrder.push(gName);
      }
      const key = `${gName}\u0000${rLabel}`;
      let list = cellMap.get(key);
      if (!list) {
        list = [];
        cellMap.set(key, list);
      }
      const subj = batchIdx !== -1 ? row[batchIdx]?.trim() || undefined : undefined;
      if (subj) {
        const cellSubjKey = `${key}\u0000${subj}`;
        if (cellSubjectSeen.has(cellSubjKey)) {
          hasDuplicateSubjectInCell = true;
        } else {
          cellSubjectSeen.add(cellSubjKey);
        }
        if (!subjectSeen.has(subj)) {
          subjectSeen.add(subj);
          subjectOrder.push(subj);
        }
        let gSet = subjectsByGroup.get(gName);
        if (!gSet) {
          gSet = new Set<string>();
          subjectsByGroup.set(gName, gSet);
        }
        gSet.add(subj);
      }
      list.push({ subj, value: yNum, ...(yAnn ? { annotation: yAnn } : {}) });
      usedRows += 1;
    }

    const alignBySubject =
      batchIdx !== -1 && subjectOrder.length > 0 && !hasDuplicateSubjectInCell;

    const groupSubjectsMap = new Map<string, string[]>();
    let subcolumnCount = 1;
    for (const list of cellMap.values()) {
      if (list.length > subcolumnCount) subcolumnCount = list.length;
    }
    if (alignBySubject) {
      for (const gName of groupOrder) {
        const gSet = subjectsByGroup.get(gName);
        const gSubjects = gSet ? subjectOrder.filter((s) => gSet.has(s)) : [];
        groupSubjectsMap.set(gName, gSubjects);
        if (gSubjects.length > subcolumnCount) subcolumnCount = gSubjects.length;
      }
    }

    const groupIds = makeUniqueIds(groupOrder, 'grp');
    const cellAnnotations: CellAnnotation[] = [];
    const groups: GroupedDataColumn[] = groupOrder.map((gName, gIdx) => {
      const gid = groupIds[gIdx];
      const subcolumns: CellValue[][] = Array.from({ length: subcolumnCount }, () =>
        Array<CellValue>(rowLabels.length).fill(null),
      );
      const occupied = Array.from({ length: subcolumnCount }, () =>
        Array<boolean>(rowLabels.length).fill(false),
      );
      const gSubjects = groupSubjectsMap.get(gName) ?? [];
      const subjToIdx = new Map<string, number>();
      gSubjects.forEach((s, idx) => subjToIdx.set(s, idx));

      for (let ri = 0; ri < rowLabels.length; ri++) {
        const entries = cellMap.get(`${gName}\u0000${rowLabels[ri]}`);
        if (!entries) continue;
        if (alignBySubject) {
          const unlabeled: Array<{ value: CellValue; annotation?: ParsedCellAnnotation }> = [];
          for (const entry of entries) {
            if (entry.subj !== undefined && subjToIdx.has(entry.subj)) {
              const sc = subjToIdx.get(entry.subj)!;
              subcolumns[sc][ri] = entry.value;
              occupied[sc][ri] = true;
              if (entry.annotation) {
                cellAnnotations.push({
                  cellRef: { columnId: gid, subcolumnIndex: sc, rowIndex: ri },
                  ...entry.annotation,
                });
              }
            } else {
              unlabeled.push(entry);
            }
          }
          // Place any rows lacking a subject ID into remaining empty slots
          let nextFree = 0;
          for (const entry of unlabeled) {
            while (nextFree < subcolumnCount && occupied[nextFree][ri]) nextFree++;
            if (nextFree < subcolumnCount) {
              subcolumns[nextFree][ri] = entry.value;
              occupied[nextFree][ri] = true;
              if (entry.annotation) {
                cellAnnotations.push({
                  cellRef: { columnId: gid, subcolumnIndex: nextFree, rowIndex: ri },
                  ...entry.annotation,
                });
              }
              nextFree++;
            }
          }
        } else {
          for (let sc = 0; sc < entries.length && sc < subcolumnCount; sc++) {
            subcolumns[sc][ri] = entries[sc].value;
            if (entries[sc].annotation) {
              cellAnnotations.push({
                cellRef: { columnId: gid, subcolumnIndex: sc, rowIndex: ri },
                ...entries[sc].annotation!,
              });
            }
          }
        }
      }
      return {
        id: gid,
        name: gName,
        subcolumns,
        subcolumnLabels: Array.from(
          { length: subcolumnCount },
          (_, i) => (alignBySubject && gSubjects[i] ? gSubjects[i] : `Rep ${i + 1}`),
        ),
      };
    });

    const isRmCandidate =
      alignBySubject &&
      subjectOrder.length >= 2 &&
      subjectOrder.length <= subcolumnCount * groupOrder.length &&
      rowLabels.length >= 2;

    const firstGroupSubjects = groupOrder.length > 0 ? (groupSubjectsMap.get(groupOrder[0]) ?? []) : [];

    return {
      id: tableId,
      name: tableName,
      kind: 'grouped',
      rowFactorName: grid.headers[xRowIdx],
      columnFactorName: grpIdx !== -1 ? grid.headers[grpIdx] : 'Group',
      yTitle: grid.headers[valIdx],
      rowLabels,
      subcolumnFormat: 'replicates',
      subcolumnCount,
      ...(isRmCandidate
        ? {
            repeatedMeasures: {
              rowFactor: true,
              columnFactor: false,
              subjectIds: (firstGroupSubjects.length > 0 ? firstGroupSubjects : subjectOrder).slice(
                0,
                subcolumnCount,
              ),
            },
          }
        : {}),
      groups,
      exclusions: [],
      ...(cellAnnotations.length > 0 ? { cellAnnotations } : {}),
      metadata: {
        tidySource: true,
        inputRows: grid.rows.length,
        usedRows,
      },
    };
  }

  // Default: `column`
  const groupOrder: string[] = [];
  const groupValues = new Map<
    string,
    Array<{ value: CellValue; annotation?: ParsedCellAnnotation }>
  >();
  const subjectByGroup = new Map<
    string,
    Map<string, { value: CellValue; annotation?: ParsedCellAnnotation }>
  >();
  const subjectOrder: string[] = [];
  const subjectSeen = new Set<string>();
  let hasDuplicateSubjectInGroup = false;
  let usedRows = 0;

  for (const row of grid.rows) {
    const yNum = parseLocaleNumber(row[valIdx], grid.decimalSeparator);
    const yAnn = yNum === null ? parseCensoredCellText(row[valIdx] ?? '', grid.decimalSeparator) : null;
    if (yNum === null && !yAnn) continue;
    const gName = (grpIdx !== -1 ? row[grpIdx]?.trim() : '') || resolved.valueColumn;
    let list = groupValues.get(gName);
    if (!list) {
      list = [];
      groupValues.set(gName, list);
      groupOrder.push(gName);
    }
    const item = { value: yNum, ...(yAnn ? { annotation: yAnn } : {}) };
    list.push(item);

    if (batchIdx !== -1) {
      const subj = row[batchIdx]?.trim();
      if (subj) {
        if (!subjectSeen.has(subj)) {
          subjectSeen.add(subj);
          subjectOrder.push(subj);
        }
        let sMap = subjectByGroup.get(gName);
        if (!sMap) {
          sMap = new Map<string, { value: CellValue; annotation?: ParsedCellAnnotation }>();
          subjectByGroup.set(gName, sMap);
        }
        if (sMap.has(subj)) hasDuplicateSubjectInGroup = true;
        else sMap.set(subj, item);
      }
    }
    usedRows += 1;
  }

  // Detect true matched/paired subjects across groups
  let sharedSubjects = 0;
  if (batchIdx !== -1 && !hasDuplicateSubjectInGroup && groupOrder.length >= 2) {
    for (const subj of subjectOrder) {
      let present = 0;
      for (const gName of groupOrder) {
        if (subjectByGroup.get(gName)?.has(subj)) present += 1;
      }
      if (present >= 2) sharedSubjects += 1;
    }
  }
  const matchedRows = sharedSubjects >= 2;

  const colIds = makeUniqueIds(groupOrder, 'col');
  const cellAnnotations: CellAnnotation[] = [];
  const columns: NumericDataColumn[] = groupOrder.map((gName, idx) => {
    const cid = colIds[idx];
    const items = matchedRows
      ? subjectOrder.map((subj) => subjectByGroup.get(gName)?.get(subj))
      : groupValues.get(gName)!;
    const values: CellValue[] = items.map((entry, rIdx) => {
      if (entry?.annotation) {
        cellAnnotations.push({
          cellRef: { columnId: cid, subcolumnIndex: 0, rowIndex: rIdx },
          ...entry.annotation,
        });
      }
      return entry?.value ?? null;
    });
    return {
      id: cid,
      name: gName,
      values,
    };
  });

  return {
    id: tableId,
    name: tableName,
    kind: 'column',
    yTitle: grid.headers[valIdx],
    ...(matchedRows ? { matchedRows: true, rowTitles: subjectOrder } : {}),
    columns,
    exclusions: [],
    ...(cellAnnotations.length > 0 ? { cellAnnotations } : {}),
    metadata: {
      tidySource: true,
      inputRows: grid.rows.length,
      usedRows,
    },
  };
}

/**
 * Serialize any SigCurve `DataTable` into a clean RFC 4180 tidy long-format CSV
 * (ready for R `readr::read_csv()` or Python `pd.read_csv()`).
 */
export function serializeTableToTidyCsv(
  table: DataTable,
  options: CsvSerializeOptions = {},
): string {
  const hasAnnotations = Boolean(table.cellAnnotations && table.cellAnnotations.length > 0);
  switch (table.kind) {
    case 'xy': {
      if (table.subcolumnFormat && table.subcolumnFormat !== 'replicates') {
        const errHeader =
          table.subcolumnFormat === 'mean_sem_n'
            ? 'sem'
            : table.subcolumnFormat === 'mean_ci_n'
              ? 'ci_error'
              : 'sd';
        const isAsymCi =
          table.subcolumnFormat === 'mean_ci_n' &&
          table.series.some((s) => s.subcolumns.length >= 4);
        const headers = isAsymCi
          ? ['x', 'series', 'mean', 'ci_lower', 'ci_upper', 'n', 'excluded']
          : ['x', 'series', 'mean', errHeader, 'n', 'excluded'];
        if (hasAnnotations) headers.push('censored_raw');
        const rows: Array<Array<string | number | null>> = [];
        for (const s of table.series) {
          for (let r = 0; r < table.xValues.length; r++) {
            const x = table.xValues[r];
            const mean = s.subcolumns[0]?.[r];
            const meanAnn = getCellAnnotation(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r });
            if (x === null || ((mean === null || mean === undefined) && !meanAnn)) continue;
            const ex =
              isCellExcluded(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ||
              isCellExcluded(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r });
            const row: Array<string | number | null> = isAsymCi
              ? [
                  x,
                  s.name,
                  mean ?? null,
                  s.subcolumns[1]?.[r] ?? null,
                  s.subcolumns[2]?.[r] ?? null,
                  s.subcolumns[3]?.[r] ?? null,
                  ex ? 'true' : 'false',
                ]
              : [
                  x,
                  s.name,
                  mean ?? null,
                  s.subcolumns[1]?.[r] ?? null,
                  s.subcolumns[2]?.[r] ?? null,
                  ex ? 'true' : 'false',
                ];
            if (hasAnnotations) row.push(meanAnn?.rawText ?? null);
            rows.push(row);
          }
        }
        return serializeCsvGrid(headers, rows, options);
      }
      const headers = hasAnnotations
        ? ['x', 'series', 'replicate', 'y', 'excluded', 'censored_raw']
        : ['x', 'series', 'replicate', 'y', 'excluded'];
      const rows: Array<Array<string | number | null>> = [];
      for (const s of table.series) {
        for (let sc = 0; sc < s.subcolumns.length; sc++) {
          for (let r = 0; r < table.xValues.length; r++) {
            const x = table.xValues[r];
            const y = s.subcolumns[sc]?.[r];
            const yAnn = getCellAnnotation(table, { columnId: s.id, subcolumnIndex: sc, rowIndex: r });
            if (x === null || ((y === null || y === undefined) && !yAnn)) continue;
            const ex =
              isCellExcluded(table, { columnId: '__x__', subcolumnIndex: 0, rowIndex: r }) ||
              isCellExcluded(table, { columnId: s.id, subcolumnIndex: sc, rowIndex: r });
            const row: Array<string | number | null> = [x, s.name, sc + 1, y ?? null, ex ? 'true' : 'false'];
            if (hasAnnotations) row.push(yAnn?.rawText ?? null);
            rows.push(row);
          }
        }
      }
      return serializeCsvGrid(headers, rows, options);
    }

    case 'column': {
      const headers = hasAnnotations
        ? ['group', 'subject', 'value', 'excluded', 'censored_raw']
        : ['group', 'subject', 'value', 'excluded'];
      const rows: Array<Array<string | number | null>> = [];
      for (const col of table.columns) {
        const len = Math.max(
          col.values.length,
          ...(table.cellAnnotations ?? [])
            .filter((a) => a.cellRef.columnId === col.id && a.cellRef.subcolumnIndex === 0)
            .map((a) => a.cellRef.rowIndex + 1),
        );
        for (let r = 0; r < len; r++) {
          const v = col.values[r];
          const ann = getCellAnnotation(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r });
          if ((v === null || v === undefined) && !ann) continue;
          const ex = isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r });
          const subj = table.rowTitles?.[r] ?? String(r + 1);
          const row: Array<string | number | null> = [col.name, subj, v ?? null, ex ? 'true' : 'false'];
          if (hasAnnotations) row.push(ann?.rawText ?? null);
          rows.push(row);
        }
      }
      return serializeCsvGrid(headers, rows, options);
    }

    case 'grouped': {
      if (table.subcolumnFormat && table.subcolumnFormat !== 'replicates') {
        const errHeader =
          table.subcolumnFormat === 'mean_sem_n'
            ? 'sem'
            : table.subcolumnFormat === 'mean_ci_n'
              ? 'ci_error'
              : 'sd';
        const isAsymCi =
          table.subcolumnFormat === 'mean_ci_n' &&
          table.groups.some((g) => g.subcolumns.length >= 4);
        const headers = isAsymCi
          ? ['row_factor', 'col_factor', 'mean', 'ci_lower', 'ci_upper', 'n', 'excluded']
          : ['row_factor', 'col_factor', 'mean', errHeader, 'n', 'excluded'];
        if (hasAnnotations) headers.push('censored_raw');
        const rows: Array<Array<string | number | null>> = [];
        for (const g of table.groups) {
          for (let r = 0; r < table.rowLabels.length; r++) {
            const mean = g.subcolumns[0]?.[r];
            const ann = getCellAnnotation(table, { columnId: g.id, subcolumnIndex: 0, rowIndex: r });
            if ((mean === null || mean === undefined) && !ann) continue;
            const ex = isCellExcluded(table, { columnId: g.id, subcolumnIndex: 0, rowIndex: r });
            const row: Array<string | number | null> = isAsymCi
              ? [
                  table.rowLabels[r],
                  g.name,
                  mean ?? null,
                  g.subcolumns[1]?.[r] ?? null,
                  g.subcolumns[2]?.[r] ?? null,
                  g.subcolumns[3]?.[r] ?? null,
                  ex ? 'true' : 'false',
                ]
              : [
                  table.rowLabels[r],
                  g.name,
                  mean ?? null,
                  g.subcolumns[1]?.[r] ?? null,
                  g.subcolumns[2]?.[r] ?? null,
                  ex ? 'true' : 'false',
                ];
            if (hasAnnotations) row.push(ann?.rawText ?? null);
            rows.push(row);
          }
        }
        return serializeCsvGrid(headers, rows, options);
      }
      const headers = hasAnnotations
        ? ['row_factor', 'col_factor', 'subject', 'value', 'excluded', 'censored_raw']
        : ['row_factor', 'col_factor', 'subject', 'value', 'excluded'];
      const rows: Array<Array<string | number | null>> = [];
      for (const g of table.groups) {
        for (let sc = 0; sc < g.subcolumns.length; sc++) {
          for (let r = 0; r < table.rowLabels.length; r++) {
            const v = g.subcolumns[sc]?.[r];
            const ann = getCellAnnotation(table, { columnId: g.id, subcolumnIndex: sc, rowIndex: r });
            if ((v === null || v === undefined) && !ann) continue;
            const ex = isCellExcluded(table, { columnId: g.id, subcolumnIndex: sc, rowIndex: r });
            const row: Array<string | number | null> = [
              table.rowLabels[r],
              g.name,
              `${g.id}_S${sc + 1}`,
              v ?? null,
              ex ? 'true' : 'false',
            ];
            if (hasAnnotations) row.push(ann?.rawText ?? null);
            rows.push(row);
          }
        }
      }
      return serializeCsvGrid(headers, rows, options);
    }

    case 'nested': {
      const headers = hasAnnotations
        ? ['condition', 'bio_replicate', 'value', 'excluded', 'censored_raw']
        : ['condition', 'bio_replicate', 'value', 'excluded'];
      const rows: Array<Array<string | number | null>> = [];
      for (const g of table.groups) {
        for (let ri = 0; ri < g.replicates.length; ri++) {
          const rep = g.replicates[ri];
          for (let r = 0; r < rep.values.length; r++) {
            const v = rep.values[r];
            const ann = getCellAnnotation(table, { columnId: g.id, subcolumnIndex: ri, rowIndex: r });
            if ((v === null || v === undefined) && !ann) continue;
            const ex =
              isCellExcluded(table, { columnId: g.id, subcolumnIndex: ri, rowIndex: r }) ||
              isCellExcluded(table, { columnId: rep.id, subcolumnIndex: 0, rowIndex: r });
            const row: Array<string | number | null> = [
              g.name,
              rep.batchId ?? rep.name,
              v ?? null,
              ex ? 'true' : 'false',
            ];
            if (hasAnnotations) row.push(ann?.rawText ?? null);
            rows.push(row);
          }
        }
      }
      return serializeCsvGrid(headers, rows, options);
    }

    case 'survival': {
      const headers = ['arm', 'time', 'status'];
      const rows: Array<Array<string | number | null>> = [];
      for (const arm of table.arms) {
        const len = Math.min(arm.times.length, arm.status.length);
        for (let r = 0; r < len; r++) {
          if (arm.times[r] === null || arm.status[r] === null) continue;
          if (
            isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: r }) ||
            isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 1, rowIndex: r })
          ) {
            continue;
          }
          rows.push([arm.name, arm.times[r], arm.status[r]]);
        }
      }
      return serializeCsvGrid(headers, rows, options);
    }

    case 'contingency': {
      const headers = ['outcome', 'group', 'count'];
      const rows: Array<Array<string | number | null>> = [];
      for (const col of table.columns) {
        for (let r = 0; r < table.rowLabels.length; r++) {
          if (isCellExcluded(table, { columnId: col.id, subcolumnIndex: 0, rowIndex: r })) continue;
          const c = col.counts[r];
          if (c === null || c === undefined) continue;
          rows.push([table.rowLabels[r], col.name, c]);
        }
      }
      return serializeCsvGrid(headers, rows, options);
    }

    case 'parts_of_whole': {
      const headers = ['slice', 'value'];
      const rows: Array<Array<string | number | null>> = [];
      for (let r = 0; r < table.slices.length; r++) {
        const s = table.slices[r];
        const ex =
          isCellExcluded(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: 0 }) ||
          isCellExcluded(table, { columnId: s.id, subcolumnIndex: 0, rowIndex: r }) ||
          isCellExcluded(table, { columnId: 'values', subcolumnIndex: 0, rowIndex: r }) ||
          isCellExcluded(table, { columnId: 'slices', subcolumnIndex: 0, rowIndex: r });
        if (ex) continue;
        rows.push([s.label, s.value]);
      }
      return serializeCsvGrid(headers, rows, options);
    }

    case 'multiple_variables': {
      const headers = table.columns.map((c) => c.name);
      const maxRows = table.columns.reduce((m, c) => Math.max(m, c.values.length), 0);
      const rows: Array<Array<string | number | null>> = [];
      for (let r = 0; r < maxRows; r++) {
        rows.push(
          table.columns.map((c) =>
            isCellExcluded(table, { columnId: c.id, subcolumnIndex: 0, rowIndex: r })
              ? null
              : (c.values[r] ?? null),
          ),
        );
      }
      return serializeCsvGrid(headers, rows, options);
    }
  }
}
