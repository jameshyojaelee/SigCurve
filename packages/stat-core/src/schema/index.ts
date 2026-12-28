/**
 * Canonical `.sigcurve.json` v1.0.0 Schema Barrel + Factory & Exclusion Helpers
 */

export * from './types.js';
export * from './zod.js';

import {
  DEFAULT_COLUMN_REPRESENTATION,
  SIGCURVE_SCHEMA_VERSION,
  type CellAnnotation,
  type CellExclusion,
  type CellRef,
  type CensorOperator,
  type ColumnRepresentation,
  type DataTable,
  type ErrorBarStyle,
  type JournalPresetId,
  type LayoutSpec,
  type NestedTable,
  type PaletteId,
  type PanelLabelStyle,
  type PartsOfWholeTable,
  type PlotKind,
  type PlotSpec,
  type SigCurveWorkspace,
  type SignificanceStars,
  type SubcolumnFormat,
} from './types.js';
import { PaletteIdSchema, SigCurveWorkspaceSchema } from './zod.js';

/**
 * Normalize OSI v2 hyphenated palette slugs (e.g. `okabe-ito`, `nature-npg`, `tol-bright`)
 * into canonical SigCurve `PaletteId` values (`okabe_ito`, `nature_npg`, `tol_bright`).
 */
export function normalizePaletteId(raw: string | undefined): PaletteId | undefined {
  if (typeof raw !== 'string') return undefined;
  const normalized = raw.trim().toLowerCase().replace(/-/g, '_');
  const parsed = PaletteIdSchema.safeParse(normalized);
  return parsed.success ? parsed.data : undefined;
}

export interface CreateEmptyWorkspaceOptions {
  id?: string;
  name?: string;
  description?: string;
  now?: string;
}

/**
 * Create a valid, deterministic empty `.sigcurve.json` v1.0.0 workspace.
 */
export function createEmptyWorkspace(
  options: CreateEmptyWorkspaceOptions = {},
): SigCurveWorkspace {
  const now = options.now ?? new Date().toISOString();
  const workspace: SigCurveWorkspace = {
    schemaVersion: SIGCURVE_SCHEMA_VERSION,
    id: options.id ?? 'ws-default',
    name: options.name ?? 'Untitled SigCurve Project',
    createdAt: now,
    updatedAt: now,
    tables: [],
    transforms: [],
    analyses: [],
    plots: [],
    layouts: [],
    provenance: [
      {
        id: 'prov-init',
        timestamp: now,
        actor: 'system',
        action: 'create_workspace',
        summary: 'Initialized empty SigCurve v1.0.0 workspace',
      },
    ],
  };
  if (options.description !== undefined) {
    workspace.description = options.description;
  }
  return workspace;
}

export interface CreateDefaultPlotSpecOptions {
  id: string;
  name: string;
  sourceId: string;
  kind: PlotKind;
  title?: string;
  analysisIds?: string[];
  representation?: ColumnRepresentation;
  errorBar?: ErrorBarStyle;
  palette?: PaletteId;
  journalPreset?: JournalPresetId;
  widthMm?: number;
  heightMm?: number;
  xTitle?: string;
  yTitle?: string;
}

/**
 * Create a publication-ready PlotSpec following SigCurve defaults:
 * - Column/Grouped plots default to `points_mean_sd` (individual data points overlaid on Mean ± SD)
 * - SuperPlots default to `superplot` with batch-colored technical dots + biological means
 * - Colorblind-safe Okabe-Ito palette and Nature 1-column (89 × 65 mm) dimensions
 */
export function createDefaultPlotSpec(options: CreateDefaultPlotSpecOptions): PlotSpec {
  const representation: ColumnRepresentation =
    options.representation ??
    (options.kind === 'superplot' ? 'superplot' : DEFAULT_COLUMN_REPRESENTATION);

  const spec: PlotSpec = {
    id: options.id,
    name: options.name,
    kind: options.kind,
    sourceId: options.sourceId,
    analysisIds: options.analysisIds ? [...options.analysisIds] : [],
    representation,
    errorBar: options.errorBar ?? 'sd',
    palette: options.palette ?? 'okabe_ito',
    cvdSimulation: 'none',
    widthMm: options.widthMm ?? 89,
    heightMm: options.heightMm ?? 65,
    journalPreset: options.journalPreset ?? 'nature-1col',
    fontFamily: 'Arial, Helvetica, sans-serif',
    fontSizePt: 7,
    xAxis: {
      title: options.xTitle ?? '',
      scale: 'linear',
      showGrid: false,
    },
    yAxis: {
      title: options.yTitle ?? '',
      scale: 'linear',
      showGrid: false,
    },
    showExcludedPoints: true,
    showConfidenceBands: options.kind === 'xy' || options.kind === 'survival',
    autoBrackets: options.kind === 'column' || options.kind === 'grouped' || options.kind === 'superplot',
    seriesStyles: [],
    brackets: [],
    legend: {
      visible: options.kind !== 'column',
      position: options.kind === 'roc' ? 'bottom_right' : 'top_right',
      frame: false,
    },
    annotations: [],
    referenceLines: [],
    insets: [],
  };

  if (options.title !== undefined) {
    spec.title = options.title;
  }

  if (options.kind === 'superplot' || representation === 'superplot') {
    spec.superplot = {
      showTechDots: true,
      techDotOpacity: 0.35,
      techDotSizePt: 2.5,
      bioMeanSizePt: 5.5,
      colorBy: 'batch',
      showConnectingLines: false,
    };
  }

  if (options.kind === 'survival') {
    spec.survival = {
      showCensorTicks: true,
      showConfidenceBand: true,
      showRiskTable: true,
      showMedianLines: false,
      showLogRankP: true,
      showHazardRatio: true,
    };
  }

  return spec;
}

const JOURNAL_LAYOUT_DEFAULTS: Readonly<
  Record<
    JournalPresetId,
    { widthMm: number; heightMm: number; panelLabelStyle: PanelLabelStyle; panelLabelFontSizePt: number }
  >
> = {
  'nature-1col': { widthMm: 89, heightMm: 65, panelLabelStyle: 'lowercase-bold', panelLabelFontSizePt: 8 },
  'nature-1.5col': { widthMm: 120, heightMm: 80, panelLabelStyle: 'lowercase-bold', panelLabelFontSizePt: 8 },
  'nature-2col': { widthMm: 183, heightMm: 120, panelLabelStyle: 'lowercase-bold', panelLabelFontSizePt: 8 },
  'cell-1col': { widthMm: 85, heightMm: 65, panelLabelStyle: 'uppercase-bold', panelLabelFontSizePt: 12 },
  'cell-2col': { widthMm: 174, heightMm: 125, panelLabelStyle: 'uppercase-bold', panelLabelFontSizePt: 12 },
  'science-1col': { widthMm: 57, heightMm: 50, panelLabelStyle: 'uppercase-bold', panelLabelFontSizePt: 9 },
  'science-2col': { widthMm: 184, heightMm: 120, panelLabelStyle: 'uppercase-bold', panelLabelFontSizePt: 9 },
  'pnas-1col': { widthMm: 87, heightMm: 65, panelLabelStyle: 'uppercase-bold', panelLabelFontSizePt: 9 },
  'pnas-2col': { widthMm: 178, heightMm: 120, panelLabelStyle: 'uppercase-bold', panelLabelFontSizePt: 9 },
  'elife-1col': { widthMm: 90, heightMm: 68, panelLabelStyle: 'uppercase-bold', panelLabelFontSizePt: 10 },
  'elife-2col': { widthMm: 180, heightMm: 120, panelLabelStyle: 'uppercase-bold', panelLabelFontSizePt: 10 },
  'presentation-16x9': { widthMm: 160, heightMm: 90, panelLabelStyle: 'uppercase-bold', panelLabelFontSizePt: 12 },
  custom: { widthMm: 100, heightMm: 75, panelLabelStyle: 'lowercase-bold', panelLabelFontSizePt: 9 },
};

export interface CreateDefaultLayoutSpecOptions {
  id: string;
  name: string;
  journalPreset?: JournalPresetId;
  widthMm?: number;
  heightMm?: number;
}

/**
 * Create a Multi-Panel Figure Composer LayoutSpec pre-configured with exact journal dimensions.
 */
export function createDefaultLayoutSpec(options: CreateDefaultLayoutSpecOptions): LayoutSpec {
  const preset = options.journalPreset ?? 'nature-2col';
  const defaults = JOURNAL_LAYOUT_DEFAULTS[preset];
  return {
    id: options.id,
    name: options.name,
    journalPreset: preset,
    widthMm: options.widthMm ?? defaults.widthMm,
    heightMm: options.heightMm ?? defaults.heightMm,
    marginMm: { top: 4, right: 4, bottom: 4, left: 4 },
    panelLabelStyle: defaults.panelLabelStyle,
    panelLabelFontSizePt: defaults.panelLabelFontSizePt,
    backgroundColor: '#ffffff',
    panels: [],
  };
}

interface ExclusionIndexCacheEntry {
  exclusionsRef: readonly CellExclusion[];
  length: number;
  firstRef: CellExclusion | undefined;
  lastRef: CellExclusion | undefined;
  byKey: Map<string, CellExclusion | CellExclusion[]>;
}

const exclusionIndexCache = new WeakMap<
  Pick<DataTable, 'exclusions'>,
  ExclusionIndexCacheEntry
>();

function makeExclusionKey(columnId: string, subcolumnIndex: number, rowIndex: number): string {
  return `${columnId}\0${subcolumnIndex}\0${rowIndex}`;
}

function getExclusionIndex(
  table: Pick<DataTable, 'exclusions'>,
): Map<string, CellExclusion | CellExclusion[]> {
  const exclusions = table.exclusions;
  const len = exclusions.length;
  const firstRef = len > 0 ? exclusions[0] : undefined;
  const lastRef = len > 0 ? exclusions[len - 1] : undefined;

  const cached = exclusionIndexCache.get(table);
  if (
    cached &&
    cached.exclusionsRef === exclusions &&
    cached.length === len &&
    cached.firstRef === firstRef &&
    cached.lastRef === lastRef
  ) {
    return cached.byKey;
  }

  const byKey = new Map<string, CellExclusion | CellExclusion[]>();
  for (let i = 0; i < len; i += 1) {
    const ex = exclusions[i]!;
    const key = makeExclusionKey(
      ex.cellRef.columnId,
      ex.cellRef.subcolumnIndex,
      ex.cellRef.rowIndex,
    );
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, ex);
    } else if (Array.isArray(existing)) {
      existing.push(ex);
    } else {
      byKey.set(key, [existing, ex]);
    }
  }

  exclusionIndexCache.set(table, {
    exclusionsRef: exclusions,
    length: len,
    firstRef,
    lastRef,
    byKey,
  });
  return byKey;
}

/**
 * Canonical layout indices for pre-summarized XY / Grouped subcolumns:
 * - `mean_sd_n`: `[mean, sd, n]`
 * - `mean_sem_n`: `[mean, sem, n]`
 * - 3-subcolumn `mean_ci_n`: `[mean, halfwidth, n]`
 * - 4-subcolumn `mean_ci_n`: `[mean, ci_lower, ci_upper, n]` (with `n` nullable)
 */
export interface SummarySubcolumnLayout {
  readonly meanIndex: 0;
  readonly errorIndex: 1;
  readonly ciUpperIndex: 2 | null;
  readonly nIndex: 2 | 3;
  readonly isFourColMeanCiN: boolean;
}

/**
 * Return true when an XY or Grouped table stores pre-summarized statistics
 * (`mean_sd_n`, `mean_sem_n`, `mean_ci_n`) rather than raw replicates.
 */
export function isSummarySubcolumnFormat(table: DataTable): boolean {
  return (
    (table.kind === 'xy' || table.kind === 'grouped') &&
    table.subcolumnFormat !== 'replicates'
  );
}

/**
 * Resolve canonical subcolumn indices for a pre-summarized format, supporting
 * both 3-subcolumn (`[mean, halfwidth, n]`) and 4-subcolumn (`[mean, ci_lower, ci_upper, n]`)
 * `mean_ci_n` layouts.
 */
export function getSummarySubcolumnLayout(
  format: SubcolumnFormat,
  subcolumnCount: number,
): SummarySubcolumnLayout {
  const isFourColMeanCiN = format === 'mean_ci_n' && subcolumnCount >= 4;
  return {
    meanIndex: 0,
    errorIndex: 1,
    ciUpperIndex: isFourColMeanCiN ? 2 : null,
    nIndex: isFourColMeanCiN ? 3 : 2,
    isFourColMeanCiN,
  };
}

function getExactActiveExclusion(
  table: Pick<DataTable, 'exclusions'>,
  ref: CellRef,
): CellExclusion | undefined {
  if (table.exclusions.length === 0) return undefined;
  const byKey = getExclusionIndex(table);
  const key = makeExclusionKey(ref.columnId, ref.subcolumnIndex, ref.rowIndex);
  const hit = byKey.get(key);
  if (hit === undefined) return undefined;

  if (!Array.isArray(hit)) {
    if (
      hit.active &&
      hit.cellRef.columnId === ref.columnId &&
      hit.cellRef.subcolumnIndex === ref.subcolumnIndex &&
      hit.cellRef.rowIndex === ref.rowIndex
    ) {
      return hit;
    }
    return undefined;
  }

  for (let i = hit.length - 1; i >= 0; i -= 1) {
    const ex = hit[i]!;
    if (
      ex.active &&
      ex.cellRef.columnId === ref.columnId &&
      ex.cellRef.subcolumnIndex === ref.subcolumnIndex &&
      ex.cellRef.rowIndex === ref.rowIndex
    ) {
      return ex;
    }
  }
  return undefined;
}

function isPartsOfWholeTable(
  table: Pick<DataTable, 'exclusions'>,
): table is PartsOfWholeTable {
  return (
    'kind' in table &&
    (table as Partial<DataTable>).kind === 'parts_of_whole' &&
    Array.isArray((table as Partial<PartsOfWholeTable>).slices)
  );
}

/**
 * Return the active CellExclusion matching a cell reference, if any.
 * Uses a WeakMap-backed per-table index for O(1) lookups while automatically
 * invalidating when `table.exclusions` reference, length, or endpoints change.
 * For `PartsOfWholeTable`, unifies `'values'`, `'slices'`, and `slice.id`
 * (at `rowIndex: 0` or `sliceIdx`) addressing schemes.
 */
export function getActiveExclusion(
  table: Pick<DataTable, 'exclusions'>,
  ref: CellRef,
): CellExclusion | undefined {
  if (table.exclusions.length === 0) return undefined;
  const direct = getExactActiveExclusion(table, ref);
  if (direct !== undefined) return direct;

  if (ref.subcolumnIndex === 0 && isPartsOfWholeTable(table)) {
    let sliceIdx = -1;
    if (ref.columnId === 'values' || ref.columnId === 'slices') {
      sliceIdx = ref.rowIndex;
    } else {
      const idx = table.slices.findIndex((s) => s.id === ref.columnId);
      if (idx !== -1 && (ref.rowIndex === 0 || ref.rowIndex === idx)) {
        sliceIdx = idx;
      }
    }
    if (sliceIdx >= 0 && sliceIdx < table.slices.length) {
      const slice = table.slices[sliceIdx]!;
      return (
        getExactActiveExclusion(table, { columnId: 'values', subcolumnIndex: 0, rowIndex: sliceIdx }) ??
        getExactActiveExclusion(table, { columnId: 'slices', subcolumnIndex: 0, rowIndex: sliceIdx }) ??
        getExactActiveExclusion(table, { columnId: slice.id, subcolumnIndex: 0, rowIndex: 0 }) ??
        (sliceIdx !== 0
          ? getExactActiveExclusion(table, { columnId: slice.id, subcolumnIndex: 0, rowIndex: sliceIdx })
          : undefined)
      );
    }
  }
  return undefined;
}

/**
 * Return true when a cell has an active non-destructive exclusion.
 */
export function isCellExcluded(table: Pick<DataTable, 'exclusions'>, ref: CellRef): boolean {
  return getActiveExclusion(table, ref) !== undefined;
}

/**
 * Count active non-destructive exclusions in a data table.
 */
export function countActiveExclusions(table: Pick<DataTable, 'exclusions'>): number {
  let count = 0;
  for (const ex of table.exclusions) {
    if (ex.active) count += 1;
  }
  return count;
}

// ============================================================================
// Cell Annotations (Censored Values & Preserved Non-Numeric Text)
// ============================================================================

export type ParsedCellAnnotation = Omit<CellAnnotation, 'cellRef'>;

const BOUND_STD_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const BOUND_US_THOUSANDS_RE = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+(?:[eE][+-]?\d+)?|,\d{3}(?:[eE][+-]?\d+)?)$/;
const BOUND_US_SINGLE_THOUSAND_RE = /^[+-]?[1-9]\d{0,2},\d{3}$/;
const BOUND_EURO_THOUSANDS_RE = /^[+-]?\d{1,3}(?:\.\d{3})+,\d+(?:[eE][+-]?\d+)?$/;
const BOUND_EURO_DECIMAL_RE = /^[+-]?(?:\d+,\d*|,\d+)(?:[eE][+-]?\d+)?$/;
const INEQUALITY_PREFIX_RE = /^(<=|>=|<|>|≤|≥)\s*(.+)$/;
const IEEE_NON_FINITE_SENTINEL_RE = /^[+-]?(?:nan|inf|infinity)$/i;

const LEFT_CENSORED_TEXT_RE =
  /^(?:blq|bql|bdl|bloq|lloq|llq|nd|n\.d\.|undetermined|below\s+(?:lod|lloq|loq|dl|detection|limit|quantitation)|not\s+detected|non[- ]?detect|oor\s*<|oor\s*\(<\)|(?:<=|<|≤)\s*(?:lod|lloq|loq|dl|llq|blq))$/i;

const RIGHT_CENSORED_TEXT_RE =
  /^(?:alq|aql|uloq|ulq|ovrflw|overflow|saturated|tntc|too\s+numerous\s+to\s+count|above\s+(?:uloq|loq|lod|range|limit)|oor\s*>|oor\s*\(>\)|(?:>=|>|≥)\s*(?:uloq|ulq|loq|lod|alq))$/i;

function parseCensorBoundNumber(
  rawNum: string,
  decimalSeparator?: '.' | ',',
): number | null {
  const txt = rawNum.trim();
  if (!txt) return null;
  if (BOUND_STD_NUMBER_RE.test(txt)) {
    const val = Number(txt);
    return Number.isFinite(val) ? val : null;
  }
  if (BOUND_US_THOUSANDS_RE.test(txt)) {
    const val = Number(txt.replaceAll(',', ''));
    return Number.isFinite(val) ? val : null;
  }
  if (BOUND_EURO_THOUSANDS_RE.test(txt)) {
    const val = Number(txt.replaceAll('.', '').replace(',', '.'));
    return Number.isFinite(val) ? val : null;
  }
  if (BOUND_US_SINGLE_THOUSAND_RE.test(txt) && decimalSeparator === '.') {
    const val = Number(txt.replaceAll(',', ''));
    return Number.isFinite(val) ? val : null;
  }
  if (BOUND_EURO_DECIMAL_RE.test(txt)) {
    const val = Number(txt.replace(',', '.'));
    return Number.isFinite(val) ? val : null;
  }
  return null;
}

/**
 * Parse a recognized censored/limit-of-detection cell token (e.g. `<3.2`, `<=0.05`,
 * `>100`, `BLQ`, `BDL`, `ND`, `Undetermined`, `OVRFLW`, `ALQ`, `OOR <`).
 * Returns `null` for plain numbers, blanks, or unrecognized free text.
 */
export function parseCensoredCellText(
  raw: string,
  decimalSeparator?: '.' | ',',
): ParsedCellAnnotation | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const ineq = INEQUALITY_PREFIX_RE.exec(trimmed);
  if (ineq) {
    const rawOp = ineq[1]!;
    const operator: CensorOperator =
      rawOp === '≤' ? '<=' : rawOp === '≥' ? '>=' : (rawOp as CensorOperator);
    const kind = operator.startsWith('<') ? 'left_censored' : 'right_censored';
    const limit = parseCensorBoundNumber(ineq[2]!, decimalSeparator);
    if (limit !== null) {
      return {
        rawText: trimmed,
        kind,
        operator,
        limit,
      };
    }
  }

  if (LEFT_CENSORED_TEXT_RE.test(trimmed)) {
    return { rawText: trimmed, kind: 'left_censored' };
  }
  if (RIGHT_CENSORED_TEXT_RE.test(trimmed)) {
    return { rawText: trimmed, kind: 'right_censored' };
  }
  return null;
}

/**
 * Parse any non-empty, non-numeric Prism cell token for lossless round-tripping.
 * Recognizes censored bounds/tokens first, ignores IEEE non-finite sentinels
 * (`NaN`, `Inf`, `-Infinity`), and preserves all other text as `non_numeric`.
 */
export function parsePrismNonNumericAnnotation(
  raw: string,
  decimalSeparator?: '.' | ',',
): ParsedCellAnnotation | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (IEEE_NON_FINITE_SENTINEL_RE.test(trimmed)) return null;
  return parseCensoredCellText(trimmed, decimalSeparator) ?? {
    rawText: trimmed,
    kind: 'non_numeric',
  };
}

interface AnnotationIndexCacheEntry {
  annotationsRef: readonly CellAnnotation[];
  length: number;
  firstRef: CellAnnotation | undefined;
  lastRef: CellAnnotation | undefined;
  byKey: Map<string, CellAnnotation>;
}

const annotationIndexCache = new WeakMap<
  Pick<DataTable, 'cellAnnotations'>,
  AnnotationIndexCacheEntry
>();

function getAnnotationIndex(
  table: Pick<DataTable, 'cellAnnotations'>,
): Map<string, CellAnnotation> | undefined {
  const annotations = table.cellAnnotations;
  if (!annotations || annotations.length === 0) return undefined;
  const len = annotations.length;
  const firstRef = annotations[0];
  const lastRef = annotations[len - 1];

  const cached = annotationIndexCache.get(table);
  if (
    cached &&
    cached.annotationsRef === annotations &&
    cached.length === len &&
    cached.firstRef === firstRef &&
    cached.lastRef === lastRef
  ) {
    return cached.byKey;
  }

  const byKey = new Map<string, CellAnnotation>();
  for (let i = 0; i < len; i += 1) {
    const ann = annotations[i]!;
    const key = makeExclusionKey(
      ann.cellRef.columnId,
      ann.cellRef.subcolumnIndex,
      ann.cellRef.rowIndex,
    );
    byKey.set(key, ann);
  }

  annotationIndexCache.set(table, {
    annotationsRef: annotations,
    length: len,
    firstRef,
    lastRef,
    byKey,
  });
  return byKey;
}

function isNestedTableLike(
  table: Pick<DataTable, 'cellAnnotations'>,
): table is NestedTable {
  return (
    'kind' in table &&
    (table as Partial<DataTable>).kind === 'nested' &&
    Array.isArray((table as Partial<NestedTable>).groups)
  );
}

function getExactCellAnnotation(
  table: Pick<DataTable, 'cellAnnotations'>,
  ref: CellRef,
): CellAnnotation | undefined {
  const byKey = getAnnotationIndex(table);
  if (!byKey) return undefined;
  return byKey.get(makeExclusionKey(ref.columnId, ref.subcolumnIndex, ref.rowIndex));
}

/**
 * Look up a preserved cell annotation (censored bound or raw text) for a CellRef,
 * unifying `PartsOfWholeTable` (`'values'` / `'slices'` / `slice.id`) and
 * `NestedTable` (`group.id` + `repIdx` / `rep.id` + `0`) addressing schemes.
 */
export function getCellAnnotation(
  table: Pick<DataTable, 'cellAnnotations'>,
  ref: CellRef,
): CellAnnotation | undefined {
  if (!table.cellAnnotations || table.cellAnnotations.length === 0) return undefined;
  const direct = getExactCellAnnotation(table, ref);
  if (direct !== undefined) return direct;

  if (ref.subcolumnIndex === 0 && isPartsOfWholeTable(table as Pick<DataTable, 'exclusions'>)) {
    const pow = table as unknown as PartsOfWholeTable;
    let sliceIdx = -1;
    if (ref.columnId === 'values' || ref.columnId === 'slices') {
      sliceIdx = ref.rowIndex;
    } else {
      const idx = pow.slices.findIndex((s) => s.id === ref.columnId);
      if (idx !== -1 && (ref.rowIndex === 0 || ref.rowIndex === idx)) {
        sliceIdx = idx;
      }
    }
    if (sliceIdx >= 0 && sliceIdx < pow.slices.length) {
      const slice = pow.slices[sliceIdx]!;
      return (
        getExactCellAnnotation(table, { columnId: 'values', subcolumnIndex: 0, rowIndex: sliceIdx }) ??
        getExactCellAnnotation(table, { columnId: 'slices', subcolumnIndex: 0, rowIndex: sliceIdx }) ??
        getExactCellAnnotation(table, { columnId: slice.id, subcolumnIndex: 0, rowIndex: 0 }) ??
        (sliceIdx !== 0
          ? getExactCellAnnotation(table, { columnId: slice.id, subcolumnIndex: 0, rowIndex: sliceIdx })
          : undefined)
      );
    }
  }

  if (isNestedTableLike(table)) {
    const grp = table.groups.find((g) => g.id === ref.columnId);
    if (grp) {
      const rep = grp.replicates[ref.subcolumnIndex];
      if (rep) {
        return getExactCellAnnotation(table, {
          columnId: rep.id,
          subcolumnIndex: 0,
          rowIndex: ref.rowIndex,
        });
      }
    } else if (ref.subcolumnIndex === 0) {
      for (const g of table.groups) {
        const repIdx = g.replicates.findIndex((r) => r.id === ref.columnId);
        if (repIdx !== -1) {
          return getExactCellAnnotation(table, {
            columnId: g.id,
            subcolumnIndex: repIdx,
            rowIndex: ref.rowIndex,
          });
        }
      }
    }
  }

  return undefined;
}

export interface CellAnnotationSummary {
  total: number;
  leftCensored: number;
  rightCensored: number;
  nonNumeric: number;
  samples: string[];
}

/**
 * Summarize preserved cell annotations in a DataTable (counts by kind + up to 3 distinct samples).
 */
export function summarizeCellAnnotations(
  table: Pick<DataTable, 'cellAnnotations'>,
): CellAnnotationSummary {
  const annotations = table.cellAnnotations;
  if (!annotations || annotations.length === 0) {
    return { total: 0, leftCensored: 0, rightCensored: 0, nonNumeric: 0, samples: [] };
  }
  let leftCensored = 0;
  let rightCensored = 0;
  let nonNumeric = 0;
  const samples: string[] = [];
  const seenSamples = new Set<string>();
  for (const ann of annotations) {
    if (ann.kind === 'left_censored') leftCensored++;
    else if (ann.kind === 'right_censored') rightCensored++;
    else nonNumeric++;
    if (samples.length < 3 && !seenSamples.has(ann.rawText)) {
      seenSamples.add(ann.rawText);
      samples.push(ann.rawText);
    }
  }
  return {
    total: annotations.length,
    leftCensored,
    rightCensored,
    nonNumeric,
    samples,
  };
}

function sameCellRef(a: CellRef, b: CellRef): boolean {
  return (
    a.columnId === b.columnId &&
    a.subcolumnIndex === b.subcolumnIndex &&
    a.rowIndex === b.rowIndex
  );
}

/**
 * Immutably upsert a CellAnnotation into an annotations list.
 */
export function upsertCellAnnotation(
  annotations: readonly CellAnnotation[] | undefined,
  nextAnnotation: CellAnnotation,
): CellAnnotation[] {
  const list = annotations ? annotations.filter((a) => !sameCellRef(a.cellRef, nextAnnotation.cellRef)) : [];
  list.push(nextAnnotation);
  return list;
}

/**
 * Immutably remove any CellAnnotation matching a CellRef (returns `undefined` if empty).
 */
export function removeCellAnnotation(
  annotations: readonly CellAnnotation[] | undefined,
  ref: CellRef,
): CellAnnotation[] | undefined {
  if (!annotations || annotations.length === 0) return undefined;
  const next = annotations.filter((a) => !sameCellRef(a.cellRef, ref));
  return next.length > 0 ? next : undefined;
}

function normalizeCellValue(val: number | string | null | undefined): number | string | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  return val;
}

/**
 * Read the effective cell value from any of the 8 DataTable archetypes,
 * returning `null` when the cell is empty, out-of-bounds, non-finite,
 * or masked by an active non-destructive `CellExclusion`.
 */
export function getEffectiveCellValue(
  table: DataTable,
  ref: CellRef,
): number | string | null {
  if (
    !Number.isInteger(ref.rowIndex) ||
    ref.rowIndex < 0 ||
    !Number.isInteger(ref.subcolumnIndex) ||
    ref.subcolumnIndex < 0
  ) {
    return null;
  }

  if (isCellExcluded(table, ref)) {
    return null;
  }

  switch (table.kind) {
    case 'xy': {
      if (ref.columnId === '__x__') {
        if (ref.subcolumnIndex === 0) return normalizeCellValue(table.xValues[ref.rowIndex]);
        if (ref.subcolumnIndex === 1) return normalizeCellValue(table.xError?.[ref.rowIndex]);
        if (ref.subcolumnIndex === 2) return normalizeCellValue(table.xErrorUpper?.[ref.rowIndex]);
        return null;
      }
      const series = table.series.find((s) => s.id === ref.columnId);
      if (!series) return null;
      return normalizeCellValue(series.subcolumns[ref.subcolumnIndex]?.[ref.rowIndex]);
    }

    case 'column': {
      if (ref.subcolumnIndex !== 0) return null;
      const col = table.columns.find((c) => c.id === ref.columnId);
      if (!col) return null;
      return normalizeCellValue(col.values[ref.rowIndex]);
    }

    case 'grouped': {
      const grp = table.groups.find((g) => g.id === ref.columnId);
      if (!grp) return null;
      return normalizeCellValue(grp.subcolumns[ref.subcolumnIndex]?.[ref.rowIndex]);
    }

    case 'nested': {
      const grp = table.groups.find((g) => g.id === ref.columnId);
      if (grp) {
        const rep = grp.replicates[ref.subcolumnIndex];
        if (!rep) return null;
        if (isCellExcluded(table, { columnId: rep.id, subcolumnIndex: 0, rowIndex: ref.rowIndex })) {
          return null;
        }
        return normalizeCellValue(rep.values[ref.rowIndex]);
      }
      // Also support addressing a biological replicate directly by replicate.id (subcolumnIndex 0)
      if (ref.subcolumnIndex === 0) {
        for (const g of table.groups) {
          const repIdx = g.replicates.findIndex((r) => r.id === ref.columnId);
          if (repIdx !== -1) {
            if (isCellExcluded(table, { columnId: g.id, subcolumnIndex: repIdx, rowIndex: ref.rowIndex })) {
              return null;
            }
            return normalizeCellValue(g.replicates[repIdx].values[ref.rowIndex]);
          }
        }
      }
      return null;
    }

    case 'contingency': {
      if (ref.subcolumnIndex !== 0) return null;
      const col = table.columns.find((c) => c.id === ref.columnId);
      if (!col) return null;
      return normalizeCellValue(col.counts[ref.rowIndex]);
    }

    case 'survival': {
      const arm = table.arms.find((a) => a.id === ref.columnId);
      if (!arm) return null;
      // Excluding subcolumn 0 (observation row) masks both time and event status
      if (
        ref.subcolumnIndex === 1 &&
        isCellExcluded(table, { columnId: arm.id, subcolumnIndex: 0, rowIndex: ref.rowIndex })
      ) {
        return null;
      }
      if (ref.subcolumnIndex === 0) return normalizeCellValue(arm.times[ref.rowIndex]);
      if (ref.subcolumnIndex === 1) return normalizeCellValue(arm.status[ref.rowIndex]);
      return null;
    }

    case 'parts_of_whole': {
      if (ref.subcolumnIndex !== 0) return null;
      if (ref.columnId === 'values' || ref.columnId === 'slices') {
        const slice = table.slices[ref.rowIndex];
        if (!slice) return null;
        return normalizeCellValue(slice.value);
      }
      const sliceIdx = table.slices.findIndex((s) => s.id === ref.columnId);
      if (sliceIdx === -1) return null;
      if (ref.rowIndex !== 0 && ref.rowIndex !== sliceIdx) return null;
      return normalizeCellValue(table.slices[sliceIdx].value);
    }

    case 'multiple_variables': {
      if (ref.subcolumnIndex !== 0) return null;
      const col = table.columns.find((c) => c.id === ref.columnId);
      if (!col) return null;
      return normalizeCellValue(col.values[ref.rowIndex]);
    }
  }
}

/**
 * Convenience extractor returning all non-excluded finite numeric values
 * for a given columnId (and optional subcolumnIndex) in a DataTable.
 */
export function getEffectiveNumericValues(
  table: DataTable,
  columnId: string,
  subcolumnIndex = 0,
): number[] {
  let rowCount = 0;
  switch (table.kind) {
    case 'xy':
      rowCount =
        columnId === '__x__'
          ? table.xValues.length
          : (table.series.find((s) => s.id === columnId)?.subcolumns[subcolumnIndex]?.length ?? 0);
      break;
    case 'column':
      rowCount = table.columns.find((c) => c.id === columnId)?.values.length ?? 0;
      break;
    case 'grouped':
      rowCount =
        table.groups.find((g) => g.id === columnId)?.subcolumns[subcolumnIndex]?.length ?? 0;
      break;
    case 'nested': {
      const grp = table.groups.find((g) => g.id === columnId);
      if (grp) {
        rowCount = grp.replicates[subcolumnIndex]?.values.length ?? 0;
      } else {
        for (const g of table.groups) {
          const rep = g.replicates.find((r) => r.id === columnId);
          if (rep) {
            rowCount = rep.values.length;
            break;
          }
        }
      }
      break;
    }
    case 'contingency':
      rowCount = table.columns.find((c) => c.id === columnId)?.counts.length ?? 0;
      break;
    case 'survival': {
      const arm = table.arms.find((a) => a.id === columnId);
      rowCount = arm ? (subcolumnIndex === 1 ? arm.status.length : arm.times.length) : 0;
      break;
    }
    case 'parts_of_whole':
      rowCount = columnId === 'values' || columnId === 'slices' ? table.slices.length : 1;
      break;
    case 'multiple_variables':
      rowCount = table.columns.find((c) => c.id === columnId)?.values.length ?? 0;
      break;
  }

  const out: number[] = [];
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const v = getEffectiveCellValue(table, { columnId, subcolumnIndex, rowIndex });
    if (typeof v === 'number' && Number.isFinite(v)) {
      out.push(v);
    }
  }
  return out;
}

/**
 * Standard Prism / Nature publication significance star thresholds.
 */
export function formatSignificanceStars(pValue: number): SignificanceStars {
  if (!Number.isFinite(pValue) || pValue >= 0.05) return 'ns';
  if (pValue < 0.0001) return '****';
  if (pValue < 0.001) return '***';
  if (pValue < 0.01) return '**';
  return '*';
}

/**
 * Parse and validate an unknown JSON payload into a typed SigCurveWorkspace v1.0.0.
 */
export function parseWorkspace(input: unknown): SigCurveWorkspace {
  return SigCurveWorkspaceSchema.parse(input);
}

/**
 * Safely parse an unknown JSON payload into a SigCurveWorkspace without throwing.
 */
export function safeParseWorkspace(input: unknown) {
  return SigCurveWorkspaceSchema.safeParse(input);
}
