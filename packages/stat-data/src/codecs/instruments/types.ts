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
  // UTF-8 BOM (EF BB BF)
  if (input.length >= 3 && input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(input.subarray(3));
  }

  // Try strict UTF-8 first; on invalid byte sequences (e.g. Latin-1 / Windows-1252 `0xB5` `µ`
  // or `0xB0` `°` from Agilent TapeStation, NanoDrop, or plate readers), fall back to windows-1252.
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(input);
  } catch {
    try {
      return new TextDecoder('windows-1252').decode(input);
    } catch {
      return new TextDecoder('utf-8').decode(input);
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
 * Split a sample label like `Control_1`, `TRIzol-3`, `WT Rep 2`, or `DonorA (4)` into
 * its base condition group name (`Control`, `TRIzol`, `WT`, `DonorA`) and replicate suffix.
 */
export function inferReplicateGroupName(sampleName: string): string {
  const trimmed = sampleName.trim();
  if (!trimmed) return 'Sample';

  // Pattern 1: trailing parenthesized replicate number, e.g. "Control (2)"
  const paren = /^(.+?)\s*\(\s*(?:rep\s*)?\d+\s*\)$/i.exec(trimmed);
  if (paren && paren[1].trim().length >= 2) {
    return paren[1].trim();
  }

  // Pattern 2: separator + optional rep/r/# prefix + 1-2 digits, e.g. "Control_1", "WT-R2", "Prep Rep 3"
  const sep = /^(.+?)[_\-\s]+(?:rep(?:licate)?|r|#)?\s*\d{1,2}$/i.exec(trimmed);
  if (sep && sep[1].trim().length >= 2) {
    return sep[1].trim();
  }

  return trimmed;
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
