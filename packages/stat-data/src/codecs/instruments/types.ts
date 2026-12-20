/**
 * Clean-Room Bench Instrument Auto-Detection & Drop-to-Plot Adapter Interfaces.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Shared across all bench instrument adapters, the unified instrument registry,
 * Web Studio, CLI, and MCP server.
 */

import type { SigCurveWorkspace } from '@sigcurve/stat-core/schema';

export type InstrumentId =
  | 'qubit'
  | 'nanodrop'
  | 'tapestation'
  | 'biorad_cfx'
  | 'seahorse'
  | 'incucyte'
  | 'bmg'
  | 'quantstudio'
  | 'biotek_gen5'
  | 'softmax_pro'
  | 'tecan_magellan';

export type InstrumentCategory =
  | 'nucleic_acid_qc'
  | 'qpcr'
  | 'metabolism'
  | 'live_cell'
  | 'plate_reader';

export interface InstrumentDetection {
  matched: boolean;
  /** Detection confidence score in [0, 1]. */
  confidence: number;
  summary: string;
}

export interface InstrumentImportResult {
  instrumentId: InstrumentId;
  displayName: string;
  category: InstrumentCategory;
  recipeLabel: string;
  summary: string;
  workspace: SigCurveWorkspace;
  primaryTableId: string;
  primaryPlotId: string;
  primaryLayoutId?: string;
  autoExcludedCount: number;
  warnings: string[];
}

export interface InstrumentAdapter {
  id: InstrumentId;
  displayName: string;
  vendorHint: string;
  category: InstrumentCategory;
  extensions: string[];
  sampleFilename: string;
  sampleContent: string;
  detect(input: string | Uint8Array, filename?: string): InstrumentDetection;
  parse(input: string | Uint8Array, filename?: string): InstrumentImportResult;
}

/** Return true if binary bytes begin with a ZIP local-file header (`PK\x03\x04`, e.g. `.xlsx`). */
export function isZipBytes(input: string | Uint8Array): boolean {
  if (typeof input === 'string') return false;
  return (
    input.length >= 4 &&
    input[0] === 0x50 &&
    input[1] === 0x4b &&
    input[2] === 0x03 &&
    input[3] === 0x04
  );
}

/**
 * Decode a raw text or binary (`Uint8Array`) instrument export into a clean UTF-8 string
 * with BOM stripped. Handles UTF-8, UTF-16LE, and UTF-16BE BOMs cleanly without Node builtins.
 */
export function decodeInstrumentText(input: string | Uint8Array): string {
  if (typeof input === 'string') {
    return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  }
  if (input.length === 0) return '';

  // UTF-16 LE BOM (FF FE)
  if (input.length >= 2 && input[0] === 0xff && input[1] === 0xfe) {
    const decoder = new TextDecoder('utf-16le');
    return decoder.decode(input.subarray(2));
  }
  // UTF-16 BE BOM (FE FF)
  if (input.length >= 2 && input[0] === 0xfe && input[1] === 0xff) {
    const decoder = new TextDecoder('utf-16be');
    return decoder.decode(input.subarray(2));
  }
  // UTF-8 BOM (EF BB BF) — strip BOM then decode with strict UTF-8 + windows-1252 fallback
  const payload =
    input.length >= 3 && input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf
      ? input.subarray(3)
      : input;

  // Try strict UTF-8 first; on invalid byte sequences (e.g. Latin-1 / Windows-1252 `0xB5` `µ`
  // or `0xB0` `°` from Agilent TapeStation, NanoDrop, or plate readers), fall back to windows-1252.
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(payload);
  } catch {
    try {
      return new TextDecoder('windows-1252').decode(payload);
    } catch {
      return new TextDecoder('utf-8').decode(payload);
    }
  }
}

/** Build a deterministic schema-safe slug ID from an arbitrary instrument label. */
export function slugifyInstrumentId(raw: string, fallback = 'item'): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 48) : fallback;
}

/**
 * Biological, chemical, and experimental prefixes whose trailing number is part of the
 * entity identity (e.g., `IL-6`, `MCF-7`, `HT-29`, `Caco-2`, `PC-3`, `SK-BR-3`, `CASP-3`,
 * `CD-4`, `miR-21`, `Day 0`, `Compound 1`, `pH 6`) rather than a replicate index.
 */
const PROTECTED_BIO_PREFIX_RE =
  /^(?:day|days|week|weeks|wk|month|months|mo|year|years|yr|hour|hours|hr|hrs|min|mins|sec|time|tp|timepoint|dose|conc|concentration|compound|cmpd|drug|agent|inhibitor|agonist|antagonist|ph|temp|temperature|stage|grade|phase|type|class|tier|level|cycle|passage|clone|strain|cohort|arm|cluster|patient|donor|subject|animal|mouse|mice|rat|plate|batch|lot|lane|run|exp|expt|panel|channel|probe|site|region|zone|layer|bin|standard|standards|calibrator|cal|ifn|tnf|tgf|il|cd|casp|mir|let|mmp|bcl|cdk|her|pd|tlr|cxcl|ccl|fgf|egf|vegf|igf|bmp|wnt|notch|stat|jak|mapk|erk|akt|nfkb|hla|mcf|ht|caco|pc|sk-br|bt|du|hep|hepg|hek|nih|hct|sw|colo|lovo|sh|mda|mda-mb|raw|thp|cho|bhk|vero|cos|hela|jurkat|k562|pc12|c2c12|3t3|b16|4t1|cyclin|apo|histone|hsp|cyp|abc|slc|gata|sox|oct|klf|myc|fox|pax|hox|tbx|smad|sirt|hdac|dnmt|parp|atm|atr|chk|wee|plk|aurk|pik3|mtor|pten|tp|rb|brca|kras|nras|hras|braf|egfr|erbb|fgfr|vegfr|pdgfr|met|alk|ros|ret|kit|flt)$/i;

const PROTECTED_BIO_ENTITY_RE =
  /^(?:il|cd|casp|mir|let|mmp|bcl|cdk|her|pd|tlr|cxcl|ccl|ifn|tnf|tgf|hla|mcf|ht|caco|pc|sk-br|mda-mb|hek|hct|thp|bhk|ph)$/i;

function isSepChar(ch: string): boolean {
  return ch === '_' || ch === '-' || ch === ' ' || ch === '\t';
}

/**
 * Split a sample label like `Control_1`, `TRIzol-3`, `WT Rep 2`, or `DonorA (4)` into
 * its base condition group name (`Control`, `TRIzol`, `WT`, `DonorA`) and replicate suffix.
 *
 * Strictly O(N) linear scan (zero catastrophic regex backtracking) and guards biological
 * identifiers (`IL-6`, `MCF-7`, `HT-29`, `Caco-2`, `PC-3`, `SK-BR-3`, `CASP-3`, `CD-4`,
 * `miR-21`, `Day 0/7`, `Compound 1/2`, `pH 5/6`) against accidental truncation.
 */
export function inferReplicateGroupName(sampleName: string): string {
  const trimmed = sampleName.trim();
  if (!trimmed || trimmed.length > 512) return trimmed || 'Sample';

  // Pattern 1: trailing parenthesized replicate number, e.g. "Control (2)" or "Control (rep 2)"
  if (trimmed.endsWith(')')) {
    const openIdx = trimmed.lastIndexOf('(');
    if (openIdx >= 2) {
      const inside = trimmed.slice(openIdx + 1, -1).trim();
      if (/^(?:(?:rep(?:licate)?|r|#)\s*)?\d{1,3}$/i.test(inside)) {
        const prefix = trimmed.slice(0, openIdx).trim();
        if (prefix.length >= 2) return prefix;
      }
    }
  }

  // Scan trailing 1-2 ASCII digits right-to-left (strictly O(N))
  let idx = trimmed.length - 1;
  let digitCount = 0;
  while (idx >= 0 && trimmed.charCodeAt(idx) >= 48 && trimmed.charCodeAt(idx) <= 57) {
    idx--;
    digitCount++;
  }
  if (digitCount < 1 || digitCount > 2 || idx < 2) {
    return trimmed;
  }
  const numVal = Number.parseInt(trimmed.slice(idx + 1), 10);

  // Skip optional whitespace directly before the trailing digits
  let beforeDigits = idx;
  while (beforeDigits >= 0 && (trimmed[beforeDigits] === ' ' || trimmed[beforeDigits] === '\t')) {
    beforeDigits--;
  }
  if (beforeDigits < 1) return trimmed;

  // Pattern 2: explicit replicate marker before digits (`rep`, `replicate`, `r`, `#`) preceded by separator
  const lowerBefore = trimmed.slice(0, beforeDigits + 1).toLowerCase();
  const explicitMarkers = ['replicate', 'rep', 'r', '#'] as const;
  for (const marker of explicitMarkers) {
    if (lowerBefore.endsWith(marker)) {
      const markerStart = beforeDigits + 1 - marker.length;
      if (markerStart >= 2 && isSepChar(trimmed[markerStart - 1])) {
        let pEnd = markerStart - 1;
        while (pEnd >= 0 && isSepChar(trimmed[pEnd])) pEnd--;
        const prefix = trimmed.slice(0, pEnd + 1).trim();
        if (prefix.length >= 2) {
          return prefix;
        }
      }
    }
  }

  // Pattern 3: bare separator + 1-2 digits (`Control_1`, `TRIzol-3`, `WT 2`)
  if (!isSepChar(trimmed[idx])) {
    return trimmed;
  }
  const primarySep = trimmed[idx];
  let pEnd = idx;
  while (pEnd >= 0 && isSepChar(trimmed[pEnd])) pEnd--;
  const prefix = trimmed.slice(0, pEnd + 1).trim();
  if (prefix.length < 2) return trimmed;

  // Never strip `0` (replicates are 1-based; `Day 0`, `T-0`, `Conc_0` are baselines)
  if (numVal === 0) return trimmed;

  // Protect biological / condition identifiers
  if (primarySep === '_' ) {
    if (PROTECTED_BIO_ENTITY_RE.test(prefix)) return trimmed;
    return prefix;
  }

  // Space or hyphen separator: protect known biological & experimental condition prefixes
  if (PROTECTED_BIO_PREFIX_RE.test(prefix)) return trimmed;

  // Hyphenated biological names (e.g. `SK-BR-3`, `IL-6`, `PC-3`, `HT-29`, `MCF-7`, `A-549`, `U-87`)
  if (primarySep === '-') {
    if (prefix.includes('-')) return trimmed;
    if (prefix.length <= 2) return trimmed;
    // Numbers > 12 after a hyphen are almost always catalog/cell-line/gene numbers, not replicate counts
    if (numVal > 12) return trimmed;
  }

  // Space-separated numbers > 12 (e.g., `Day 14`, `Batch 24`) are unlikely to be replicate indices
  if ((primarySep === ' ' || primarySep === '\t') && numVal > 12) {
    return trimmed;
  }

  return prefix;
}

/**
 * Decide whether a list of sample names should be grouped by inferred replicate prefixes.
 * Groups only when at least one group contains >= 2 replicates and the grouping collapses
 * individual replicates cleanly.
 */
export function groupSampleLabels(sampleNames: readonly string[]): {
  grouped: boolean;
  groupOrder: string[];
  groupOfIndex: string[];
} {
  const inferred = sampleNames.map(inferReplicateGroupName);
  const counts = new Map<string, number>();
  const order: string[] = [];
  for (const g of inferred) {
    if (!counts.has(g)) order.push(g);
    counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  const maxPerGroup = Math.max(0, ...counts.values());
  const shouldGroup = maxPerGroup >= 2 && order.length < sampleNames.length;
  if (shouldGroup) {
    return { grouped: true, groupOrder: order, groupOfIndex: inferred };
  }

  // Fall back to keeping unique sample names as-is (or a single group if all identical)
  const rawOrder: string[] = [];
  const seen = new Set<string>();
  const rawNames = sampleNames.map((s, i) => s.trim() || `Sample ${i + 1}`);
  for (const name of rawNames) {
    if (!seen.has(name)) {
      seen.add(name);
      rawOrder.push(name);
    }
  }
  return { grouped: false, groupOrder: rawOrder, groupOfIndex: rawNames };
}
