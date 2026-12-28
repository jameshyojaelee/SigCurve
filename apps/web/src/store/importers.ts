/**
 * Unified File Importers & Publication Exporters for SigCurve Web/Desktop Studio.
 *
 * Supports importing:
 * - `.sigcurve.json` / `.sigcurve`
 * - GraphPad Prism `.pzfx` (v5–v9 XML, including FlowCyto handoff)
 * - GraphPad Prism `.prism` (v10+ ZIP/JSON/CSV)
 * - Excel `.xlsx` (zero gene-date mangling)
 * - RFC 4180 `.csv` / `.tsv`
 * - Microplate & qPCR raw exports: BioTek Gen5, SoftMax Pro, Tecan Magellan, QuantStudio qPCR
 *
 * And exporting:
 * - Layered SVG, Vector PDF 1.4, PostScript Level 2 EPS, High-DPI PNG (300/600/1200 DPI), Baseline TIFF (600/1200 DPI)
 * - Canonical `.sigcurve.json`, `.pzfx`, `.prism`, `.xlsx`, `.csv`
 */

import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  evaluateWorkspace,
  parseCensoredCellText,
  summarizeCellAnnotations,
  type CellAnnotation,
  type CellExclusion,
  type CellValue,
  type ColumnTable,
  type ComputedWorkspaceSnapshot,
  type DataTable,
  type GroupedTable,
  type PlotKind,
  type SceneDocument,
  type SigCurveWorkspace,
  type XYTable,
} from '@sigcurve/stat-core';
import {
  buildFigureProvenanceMetadata as buildSharedFigureProvenanceMetadata,
  computeLivakDdCt,
  detectCsvHeaderRow,
  detectInstrumentFormat,
  exportSceneToEps,
  exportSceneToPdf,
  exportSceneToPng,
  exportSceneToSvg,
  exportSceneToTiff,
  exportWorkspaceToXlsx,
  importPlateOrQpcr,
  importSuiteHandoffToWorkspace,
  importXlsxToWorkspace,
  OSI_HANDOFF_V2_PROTOCOL,
  OSI_TABLE_V1_CONTRACT,
  parseCsvGrid,
  parseLocaleNumber,
  parseOsiTableV1ToSuiteHandoff,
  parseQuantStudioQpcr,
  readPrismArchive,
  readPzfx,
  safeDeserializeWorkspace,
  serializeWorkspace,
  SUITE_HANDOFF_PROTOCOL,
  SuiteHandoffPayloadSchema,
  writePrismArchive,
  writePzfx,
  type FigureProvenanceMetadata,
  type InstrumentImportResult,
  type LivakDdCtOptions,
  type ParsedQuantStudioQpcr,
  type PlateOverflowWell,
  type SuiteHandoffPayload,
} from '@sigcurve/stat-data';
import {
  isDesktopRuntime,
  isOsiMobileHost,
  saveFileWithDesktopDialog,
  saveOrShareFileOsi,
} from './desktopBridge';

export type DetectedImportKind =
  | 'sigcurve'
  | 'suite_handoff'
  | 'pzfx'
  | 'prism'
  | 'xlsx'
  | 'biotek_gen5'
  | 'softmax_pro'
  | 'tecan_magellan'
  | 'quantstudio_qpcr'
  | 'csv';

export interface DryRunImportPreview {
  fileName: string;
  detectedFormat: DetectedImportKind;
  formatLabel: string;
  workspace?: SigCurveWorkspace;
  handoffPayload?: SuiteHandoffPayload;
  tables: DataTable[];
  warnings: string[];
  overflowWells: PlateOverflowWell[];
  qpcr?: ParsedQuantStudioQpcr;
  rawText?: string;
}

function isSuiteHandoffProtocol(protocol: unknown): boolean {
  return protocol === SUITE_HANDOFF_PROTOCOL || protocol === OSI_HANDOFF_V2_PROTOCOL;
}

function looksLikeHandoffOrOsiTableJson(trimmed: string): boolean {
  return (
    trimmed.startsWith('{') &&
    (trimmed.includes(SUITE_HANDOFF_PROTOCOL) ||
      trimmed.includes(OSI_HANDOFF_V2_PROTOCOL) ||
      trimmed.includes(OSI_TABLE_V1_CONTRACT) ||
      trimmed.includes('osi.table.measurements/1'))
  );
}

/**
 * Inspect raw bytes or text and return a validated `sigcurve-handoff-v1`, `osi-handoff-v2`,
 * or `osi.table/1` (`OsiTableV1Document`) payload.
 */
export function tryParseSuiteHandoffJson(payload: Uint8Array | string): SuiteHandoffPayload | null {
  const text =
    typeof payload === 'string'
      ? payload
      : new TextDecoder('utf-8', { fatal: false }).decode(payload);
  const trimmed = text.trimStart();
  if (!looksLikeHandoffOrOsiTableJson(trimmed)) {
    return null;
  }
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') {
      return null;
    }
    if (isSuiteHandoffProtocol(obj.protocol)) {
      const checked = SuiteHandoffPayloadSchema.safeParse(obj);
      return checked.success ? checked.data : null;
    }
    return parseOsiTableV1ToSuiteHandoff(obj);
  } catch {
    return null;
  }
}

function defaultPlotKindForTable(table: DataTable): PlotKind {
  switch (table.kind) {
    case 'xy':
      return 'xy';
    case 'grouped':
      return 'grouped';
    case 'nested':
      return 'superplot';
    case 'survival':
      return 'survival';
    case 'contingency':
      return 'contingency';
    case 'parts_of_whole':
      return 'parts_of_whole';
    case 'multiple_variables':
      return 'column';
    default:
      return 'column';
  }
}

export function createStarterPlotForTable(table: DataTable, index = 0) {
  const kind = defaultPlotKindForTable(table);
  return createDefaultPlotSpec({
    id: `plot-${table.id}-${index + 1}`,
    name: `${table.name} Plot`,
    title: table.name,
    sourceId: table.id,
    kind,
    representation: kind === 'superplot' ? 'superplot' : 'points_mean_sd',
    errorBar: 'sd',
    yTitle:
      'yTitle' in table && table.yTitle
        ? table.yUnits
          ? `${table.yTitle} (${table.yUnits})`
          : table.yTitle
        : undefined,
    xTitle:
      'xTitle' in table && table.xTitle
        ? table.xUnits
          ? `${table.xTitle} (${table.xUnits})`
          : table.xTitle
        : undefined,
  });
}

function csvTextToTable(text: string, fileName: string): DataTable {
  const parsed = parseCsvGrid(text);
  const rows = parsed.rows;
  const baseName = fileName.replace(/\.[^.]+$/, '') || 'Imported CSV';
  const id = `tbl-csv-${Date.now().toString(36)}`;

  if (rows.length === 0) {
    return {
      id,
      name: baseName,
      kind: 'column',
      exclusions: [],
      columns: [{ id: 'col-1', name: 'Group A', values: [] }],
    };
  }

  // parseCsvGrid has already taken the first line as the header where there is one. A title, a blank
  // line or Excel's `sep=;` can sit above the real headings, so step down one row when that row is
  // labels and either the line above names at most one column or the labels sit on numbers. Under a
  // full set of names, a row that holds a number is data ("ctl,x,1" above "101,y,2").
  const numCols = parsed.headers.length;
  const filled = rows[0].filter((c) => c !== '');
  const labels = filled.filter((c) => parseLocaleNumber(c, parsed.decimalSeparator) === null).length;
  const named = parsed.headers.filter((h, i) => h !== `Column ${i + 1}`).length;
  const headerIsNext =
    labels > rows[0].length / 2 &&
    ((numCols > 1 && named < 2) ||
      ((named < numCols || labels === filled.length) && detectCsvHeaderRow(rows) === true));
  const headers = headerIsNext ? parsed.headers.map((_, i) => rows[0][i] || `Column ${i + 1}`) : parsed.headers;
  const dataRows = headerIsNext ? rows.slice(1) : rows;

  // Heuristic: if col 0 header looks like X / Dose / Conc / Time, create XYTable
  const firstHeader = (headers[0] ?? '').toLowerCase();
  const looksLikeXy =
    numCols >= 2 &&
    /\b(x|dose|conc|concentration|log|time|day|hour|min|sec|wavelength|cycle)\b/.test(firstHeader);

  const cellAnnotations: CellAnnotation[] = [];
  const parseCsvNumericWithCensored = (
    raw: string | undefined,
    columnId: string,
    subcolumnIndex: number,
    rowIndex: number,
  ): CellValue => {
    const val = parseLocaleNumber(raw ?? '', parsed.decimalSeparator);
    if (val !== null) return val;
    if (raw) {
      const ann = parseCensoredCellText(raw, parsed.decimalSeparator);
      if (ann) {
        cellAnnotations.push({
          cellRef: { columnId, subcolumnIndex, rowIndex },
          ...ann,
        });
      }
    }
    return null;
  };

  if (looksLikeXy) {
    const xValues = dataRows.map((r, rowIdx) => parseCsvNumericWithCensored(r[0], '__x__', 0, rowIdx));
    const series = [];
    for (let c = 1; c < numCols; c++) {
      const sid = `series-${c}`;
      series.push({
        id: sid,
        name: headers[c] ?? `Series ${c}`,
        subcolumns: [
          dataRows.map((r, rowIdx) => parseCsvNumericWithCensored(r[c], sid, 0, rowIdx)),
        ],
      });
    }
    const xy: XYTable = {
      id,
      name: baseName,
      kind: 'xy',
      xTitle: headers[0] ?? 'X',
      xFormat: 'numbers',
      xValues,
      yTitle: 'Response',
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series,
      exclusions: [],
      ...(cellAnnotations.length > 0 ? { cellAnnotations } : {}),
    };
    return xy;
  }

  // Loop 14 P1-1: Tokenize col 0 header on non-alphanumerics (handles snake_case like `sample_id`,
  // `donor_id`, `unit_id`, `sample_name` where regex `\b` fails because `_` is a word char).
  const ROW_LABEL_HEADER_TOKENS = new Set([
    'donor', 'sample', 'subject', 'replicate', 'unit', 'id', 'row',
    'label', 'name', 'patient', 'mouse', 'animal', 'pair', 'matched',
  ]);
  const PAIRED_UNIT_HEADER_TOKENS = new Set([
    'donor', 'subject', 'patient', 'mouse', 'animal', 'pair', 'matched', 'unit', 'replicate',
  ]);
  const firstHeaderClean = (headers[0] ?? '').trim().toLowerCase();
  const firstHeaderTokens = firstHeaderClean.split(/[^a-z0-9]+/).filter(Boolean);
  const looksLikeRowLabelHeader =
    numCols >= 2 && firstHeaderTokens.some((tok) => ROW_LABEL_HEADER_TOKENS.has(tok));
  if (looksLikeRowLabelHeader) {
    const col0Raw = dataRows.map((r) => (r[0] ?? '').trim());
    const col0NonEmpty = col0Raw.filter((v) => v.length > 0);
    const col0AllNonNumeric =
      col0NonEmpty.length > 0 &&
      col0NonEmpty.every((v) => parseLocaleNumber(v, parsed.decimalSeparator) === null);
    const uniqueNonEmpty = new Set(col0NonEmpty).size === col0NonEmpty.length;
    const col0UniqueIntegers =
      numCols >= 3 &&
      col0NonEmpty.length > 0 &&
      uniqueNonEmpty &&
      col0NonEmpty.every((v) => /^\d+$/.test(v)) &&
      (firstHeaderTokens.some((tok) => PAIRED_UNIT_HEADER_TOKENS.has(tok)) ||
        firstHeaderTokens[firstHeaderTokens.length - 1] === 'id');
    const otherColsHaveNumeric = dataRows.some((r) => {
      for (let c = 1; c < numCols; c++) {
        if (parseLocaleNumber(r[c] ?? '', parsed.decimalSeparator) !== null) return true;
      }
      return false;
    });

    if ((col0AllNonNumeric || col0UniqueIntegers) && otherColsHaveNumeric) {
      const isPairedUnitHeader =
        numCols >= 3 &&
        uniqueNonEmpty &&
        firstHeaderTokens.some((tok) => PAIRED_UNIT_HEADER_TOKENS.has(tok));
      const colTable: ColumnTable = {
        id,
        name: baseName,
        kind: 'column',
        ...(isPairedUnitHeader ? { matchedRows: true } : {}),
        yTitle: 'Value',
        rowTitles: col0Raw,
        columns: Array.from({ length: numCols - 1 }, (_, i) => {
          const cid = `col-${i + 1}`;
          return {
            id: cid,
            name: headers[i + 1] ?? `Group ${i + 1}`,
            values: dataRows.map((r, rowIdx) => parseCsvNumericWithCensored(r[i + 1], cid, 0, rowIdx)),
          };
        }),
        exclusions: [],
        ...(cellAnnotations.length > 0 ? { cellAnnotations } : {}),
      };
      return colTable;
    }
  }

  const colTable: ColumnTable = {
    id,
    name: baseName,
    kind: 'column',
    yTitle: 'Value',
    columns: Array.from({ length: numCols }, (_, c) => {
      const cid = `col-${c + 1}`;
      return {
        id: cid,
        name: headers[c] ?? `Group ${c + 1}`,
        values: dataRows.map((r, rowIdx) => parseCsvNumericWithCensored(r[c], cid, 0, rowIdx)),
      };
    }),
    exclusions: [],
    ...(cellAnnotations.length > 0 ? { cellAnnotations } : {}),
  };
  return colTable;
}

/**
 * Parse raw file bytes or text into a dry-run preview without mutating workspace state.
 */
export function previewImportFile(
  fileName: string,
  payload: Uint8Array | string,
): DryRunImportPreview {
  const lower = fileName.toLowerCase();
  const isText = typeof payload === 'string';
  const decodeText = () =>
    isText ? payload : new TextDecoder('utf-8', { fatal: false }).decode(payload);
  const toBytes = () => (isText ? new TextEncoder().encode(payload) : payload);

  if (
    lower.endsWith('.sigcurve-handoff.json') ||
    lower.endsWith('.osi-handoff.json') ||
    lower.endsWith('.osi-table.json') ||
    lower.endsWith('.table.json') ||
    lower.endsWith('.sigcurve.json') ||
    lower.endsWith('.sigcurve') ||
    lower.endsWith('.json')
  ) {
    const text = decodeText();
    const trimmed = text.trimStart();
    const isHandoffName =
      lower.endsWith('.sigcurve-handoff.json') ||
      lower.endsWith('.osi-handoff.json') ||
      lower.endsWith('.osi-table.json') ||
      lower.endsWith('.table.json');
    if (isHandoffName || looksLikeHandoffOrOsiTableJson(trimmed)) {
      let rawObj: unknown;
      try {
        rawObj = JSON.parse(trimmed);
      } catch (err) {
        if (isHandoffName) {
          throw new Error(
            `Invalid OSI/SigCurve handoff file: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        rawObj = null;
      }
      if (rawObj && typeof rawObj === 'object' && !Array.isArray(rawObj)) {
        const rec = rawObj as Record<string, unknown>;
        if (isSuiteHandoffProtocol(rec.protocol)) {
          const checked = SuiteHandoffPayloadSchema.safeParse(rec);
          if (checked.success) {
            const imported = importSuiteHandoffToWorkspace(checked.data);
            const extLabel =
              checked.data.protocol === OSI_HANDOFF_V2_PROTOCOL
                ? 'OSI Handoff v2'
                : 'Live Handoff (.sigcurve-handoff.json)';
            return {
              fileName,
              detectedFormat: 'suite_handoff',
              formatLabel: `${checked.data.sourceApp} ${extLabel}`,
              workspace: imported.workspace,
              handoffPayload: checked.data,
              tables: imported.workspace.tables,
              warnings: [],
              overflowWells: [],
              rawText: text,
            };
          }
          throw new Error(`Invalid handoff payload: ${checked.error.message}`);
        }

        const osiTablePayload = parseOsiTableV1ToSuiteHandoff(rec);
        if (osiTablePayload) {
          const imported = importSuiteHandoffToWorkspace(osiTablePayload);
          return {
            fileName,
            detectedFormat: 'suite_handoff',
            formatLabel: `${osiTablePayload.sourceApp} OSI Table (${OSI_TABLE_V1_CONTRACT})`,
            workspace: imported.workspace,
            handoffPayload: osiTablePayload,
            tables: imported.workspace.tables,
            warnings: [],
            overflowWells: [],
            rawText: text,
          };
        }
      }
      if (isHandoffName) {
        throw new Error(
          `Invalid handoff file "${fileName}": expected protocol "${SUITE_HANDOFF_PROTOCOL}" / "${OSI_HANDOFF_V2_PROTOCOL}" or schemaVersion "${OSI_TABLE_V1_CONTRACT}".`,
        );
      }
    }
    const parsed = safeDeserializeWorkspace(text);
    if (parsed.success) {
      return {
        fileName,
        detectedFormat: 'sigcurve',
        formatLabel: 'SigCurve Workspace (.sigcurve.json v1.0.0)',
        workspace: parsed.data,
        tables: parsed.data.tables,
        warnings: [],
        overflowWells: [],
        rawText: text,
      };
    }
    throw new Error(`Invalid .sigcurve.json file: ${parsed.error.message}`);
  }

  if (lower.endsWith('.pzfx') || (isText && payload.trimStart().startsWith('<?xml') && payload.includes('GraphPadPrismFile'))) {
    const text = decodeText();
    const res = readPzfx(text, { workspaceName: fileName.replace(/\.pzfx$/i, '') });
    return {
      fileName,
      detectedFormat: 'pzfx',
      formatLabel: res.createdByProgram
        ? `GraphPad Prism .pzfx (${res.createdByProgram} ${res.createdByVersion ?? ''})`.trim()
        : 'GraphPad Prism XML (.pzfx)',
      workspace: res.workspace,
      tables: res.workspace.tables,
      warnings: res.warnings,
      overflowWells: [],
      rawText: text,
    };
  }

  if (lower.endsWith('.prism')) {
    const res = readPrismArchive(toBytes(), { workspaceName: fileName.replace(/\.prism$/i, '') });
    return {
      fileName,
      detectedFormat: 'prism',
      formatLabel: `GraphPad Prism 10 Archive (.prism ${res.formatVersion ?? ''})`.trim(),
      workspace: res.workspace,
      tables: res.workspace.tables,
      warnings: res.warnings,
      overflowWells: [],
    };
  }

  if (lower.endsWith('.xlsx')) {
    const ws = importXlsxToWorkspace(toBytes(), {
      workspaceName: fileName.replace(/\.xlsx$/i, ''),
    });
    const xlsxWarnings: string[] = [];
    for (const tbl of ws.tables) {
      const summary = summarizeCellAnnotations(tbl);
      if (summary.total > 0) {
        const sampleStr =
          summary.samples.length > 0
            ? ` (e.g., ${summary.samples.map((s) => `"${s}"`).join(', ')})`
            : '';
        xlsxWarnings.push(
          `Table "${tbl.name}": preserved ${summary.total} censored/non-numeric cell(s)${sampleStr}; excluded from numeric analyses unless transformed.`,
        );
      }
    }
    return {
      fileName,
      detectedFormat: 'xlsx',
      formatLabel: 'Excel Workbook (.xlsx, string-safe gene headers)',
      workspace: ws,
      tables: ws.tables,
      warnings: xlsxWarnings,
      overflowWells: [],
    };
  }

  const text = decodeText();
  const instrument = detectInstrumentFormat(text);

  if (instrument === 'quantstudio_qpcr') {
    const qpcr = parseQuantStudioQpcr(text);
    const refGene =
      qpcr.targets.find((t) => /^(gapdh|actb|b-actin|18s|rplp0|hprt1?|tbp)$/i.test(t)) ??
      qpcr.targets[0] ??
      '';
    const calibrator =
      qpcr.samples.find((s) => /^(untreated|control|ctrl|wt|vehicle|mock|baseline)$/i.test(s)) ??
      qpcr.samples[0] ??
      '';
    const ddct =
      refGene && calibrator
        ? computeLivakDdCt(qpcr, {
            referenceGene: refGene,
            calibratorSample: calibrator,
            efficiency: 2.0,
            outputMode: 'fold_change',
          })
        : null;
    return {
      fileName,
      detectedFormat: 'quantstudio_qpcr',
      formatLabel: 'Thermo Fisher QuantStudio qPCR (Livak ΔΔCt Ready)',
      tables: ddct ? [...ddct.perTargetTables, ddct.groupedTable] : [],
      warnings: ddct ? ddct.warnings : [],
      overflowWells: [],
      qpcr,
      rawText: text,
    };
  }

  if (instrument === 'biotek_gen5' || instrument === 'softmax_pro' || instrument === 'tecan_magellan') {
    const res = importPlateOrQpcr(text);
    const labels: Record<string, string> = {
      biotek_gen5: 'BioTek Gen5 Microplate Reader',
      softmax_pro: 'Molecular Devices SoftMax Pro',
      tecan_magellan: 'Tecan Magellan / i-control',
    };
    return {
      fileName,
      detectedFormat: instrument,
      formatLabel: labels[instrument] ?? instrument,
      tables: res.tables,
      warnings: res.warnings,
      overflowWells: res.overflowWells,
      rawText: text,
    };
  }

  // Fallback: RFC 4180 CSV / TSV
  const table = csvTextToTable(text, fileName);
  const csvWarnings: string[] = [];
  const csvAnn = summarizeCellAnnotations(table);
  if (csvAnn.total > 0) {
    const sampleStr =
      csvAnn.samples.length > 0
        ? ` (e.g., ${csvAnn.samples.map((s) => `"${s}"`).join(', ')})`
        : '';
    csvWarnings.push(
      `Table "${table.name}": preserved ${csvAnn.total} censored/non-numeric cell(s)${sampleStr}; excluded from numeric analyses unless transformed.`,
    );
  }
  return {
    fileName,
    detectedFormat: 'csv',
    formatLabel: 'Delimited Table (CSV / TSV)',
    tables: [table],
    warnings: csvWarnings,
    overflowWells: [],
    rawText: text,
  };
}

export function buildRawCtTableFromQpcr(
  qpcr: ParsedQuantStudioQpcr,
  fileName?: string,
): GroupedTable {
  const now = new Date().toISOString();
  const expName =
    qpcr.metadata['Experiment Name'] ||
    (fileName ? fileName.replace(/\.[^.]+$/, '') : 'QuantStudio qPCR');

  const samplesWithFiniteCt = qpcr.samples.filter((sample) =>
    qpcr.results.some((r) => r.sampleName === sample && r.ct !== null && Number.isFinite(r.ct)),
  );
  const rawSamples = samplesWithFiniteCt.length > 0 ? samplesWithFiniteCt : qpcr.samples;
  let maxRawRep = 1;
  for (const t of qpcr.targets) {
    for (const s of rawSamples) {
      const cnt = qpcr.results.filter((r) => r.targetName === t && r.sampleName === s).length;
      if (cnt > maxRawRep) maxRawRep = cnt;
    }
  }
  const exclusions: CellExclusion[] = [];
  let exIdx = 0;
  return {
    id: 'tbl-quantstudio-raw-ct',
    name: `${expName} — Raw Ct`,
    kind: 'grouped',
    sourceFile: fileName,
    rowFactorName: 'Target Gene',
    columnFactorName: 'Sample',
    yTitle: 'Ct',
    rowLabels: [...qpcr.targets],
    subcolumnFormat: 'replicates',
    subcolumnCount: maxRawRep,
    groups: rawSamples.map((sample, si) => {
      const gid = `qs-raw-${si + 1}-${sample.toLowerCase().replace(/[^a-z0-9]+/g, '-') || `s-${si + 1}`}`;
      const subcolumns: CellValue[][] = Array.from({ length: maxRawRep }, () => []);
      for (let ti = 0; ti < qpcr.targets.length; ti++) {
        const target = qpcr.targets[ti];
        const rows = qpcr.results.filter((r) => r.targetName === target && r.sampleName === sample);
        for (let rep = 0; rep < maxRawRep; rep++) {
          const item = rows[rep];
          subcolumns[rep].push(item ? item.ct : null);
          if (item && item.undetermined) {
            exIdx++;
            exclusions.push({
              id: `ex-qs-undet-${exIdx}`,
              cellRef: { columnId: gid, subcolumnIndex: rep, rowIndex: ti },
              active: true,
              source: 'manual',
              ruleDetail: `QuantStudio Undetermined well ${item.wellPosition} (${sample} / ${target})`,
              reason: `Undetermined Ct flagged automatically in well ${item.wellPosition}`,
              timestamp: now,
            });
          }
        }
      }
      return { id: gid, name: sample, subcolumns };
    }),
    exclusions,
  };
}

export function rebuildQpcrPreview(
  preview: DryRunImportPreview,
  options: LivakDdCtOptions,
  config: { autoComputeDdCt?: boolean } = {},
): DryRunImportPreview {
  if (!preview.qpcr) return preview;
  const autoCompute = config.autoComputeDdCt ?? true;
  if (!autoCompute) {
    const rawTable = buildRawCtTableFromQpcr(preview.qpcr, preview.fileName);
    return {
      ...preview,
      workspace: undefined,
      formatLabel: 'Thermo Fisher QuantStudio qPCR (Raw Ct)',
      tables: [rawTable],
      warnings: [],
    };
  }
  const ddct = computeLivakDdCt(preview.qpcr, {
    ...options,
    excludeNtc: options.excludeNtc ?? true,
  });
  return {
    ...preview,
    workspace: undefined,
    formatLabel: `Thermo Fisher QuantStudio qPCR (Livak ΔΔCt · Ref: ${options.referenceGene}, Cal: ${options.calibratorSample})`,
    tables: [...ddct.perTargetTables, ddct.groupedTable],
    warnings: ddct.warnings,
  };
}

export function rebuildQpcrInstrumentResult(
  base: InstrumentImportResult,
  qpcr: ParsedQuantStudioQpcr,
  options: LivakDdCtOptions,
  autoComputeDdCt = true,
  fileName?: string,
): InstrumentImportResult {
  const now = new Date().toISOString();
  const rawCtTable = buildRawCtTableFromQpcr(qpcr, fileName);
  const ws = createEmptyWorkspace({
    id: base.workspace.id,
    name: base.workspace.name,
    description: autoComputeDdCt
      ? `QuantStudio qPCR export with Livak ΔΔCt (ref: ${options.referenceGene}, calibrator: ${options.calibratorSample}, E=${(options.efficiency ?? 2.0).toFixed(2)}, mode=${options.outputMode ?? 'fold_change'}).`
      : `QuantStudio qPCR export (Raw Ct, ΔΔCt normalization disabled).`,
    now,
  });

  if (!autoComputeDdCt) {
    const plot = createStarterPlotForTable(rawCtTable, 0);
    ws.tables = [rawCtTable];
    ws.plots = [plot];
    const evaluated = evaluateWorkspace(ws, { generateMethods: true });
    ws.computedSnapshot = evaluated.snapshot;
    return {
      ...base,
      workspace: ws,
      primaryTableId: rawCtTable.id,
      primaryPlotId: plot.id,
      warnings: [],
      autoExcludedCount: rawCtTable.exclusions.filter((ex) => ex.active).length,
      recipeLabel: 'Raw Ct (ΔΔCt disabled)',
      summary: `${qpcr.targets.length} target(s) × ${rawCtTable.groups.length} sample(s) · Raw Ct`,
    };
  }

  const ddct = computeLivakDdCt(qpcr, {
    ...options,
    excludeNtc: options.excludeNtc ?? true,
  });

  const nonEmptyPerTarget = ddct.perTargetTables
    .map((tbl) => ({
      ...tbl,
      sourceFile: fileName,
      columns: tbl.columns.filter((c) =>
        c.values.some((v) => typeof v === 'number' && Number.isFinite(v)),
      ),
    }))
    .filter((tbl) => tbl.columns.length > 0);

  const nonEmptyGroupedGroups = ddct.groupedTable.groups.filter((g) =>
    g.subcolumns.some((sc) => sc.some((v) => typeof v === 'number' && Number.isFinite(v))),
  );
  const cleanedGrouped: GroupedTable = {
    ...ddct.groupedTable,
    sourceFile: fileName,
    groups: nonEmptyGroupedGroups,
  };

  let primaryTable: DataTable;
  if (nonEmptyPerTarget.length === 1) {
    primaryTable = nonEmptyPerTarget[0];
    ws.tables = [primaryTable, rawCtTable];
  } else if (cleanedGrouped.groups.length > 0) {
    primaryTable = cleanedGrouped;
    ws.tables = [cleanedGrouped, ...nonEmptyPerTarget, rawCtTable];
  } else {
    primaryTable = rawCtTable;
    ws.tables = [rawCtTable];
  }

  const primaryPlot = createStarterPlotForTable(primaryTable, 0);
  ws.plots = [primaryPlot];
  const evaluated = evaluateWorkspace(ws, { generateMethods: true });
  ws.computedSnapshot = evaluated.snapshot;

  const autoExcludedCount = ws.tables.reduce(
    (sum, t) => sum + t.exclusions.filter((ex) => ex.active).length,
    0,
  );
  const modeLabel =
    options.outputMode === 'log2_fold_change'
      ? 'Log₂ Fold Change'
      : options.outputMode === 'delta_ct'
        ? 'ΔCt'
        : options.outputMode === 'delta_delta_ct'
          ? 'ΔΔCt'
          : '2⁻ΔΔCt Fold Change';

  return {
    ...base,
    workspace: ws,
    primaryTableId: primaryTable.id,
    primaryPlotId: primaryPlot.id,
    warnings: ddct.warnings,
    autoExcludedCount,
    recipeLabel: `Livak ${modeLabel} (Ref: ${options.referenceGene} · Cal: ${options.calibratorSample})`,
    summary: `${modeLabel} · Ref ${options.referenceGene} · Calibrator ${options.calibratorSample} · E=${(options.efficiency ?? 2.0).toFixed(2)}`,
  };
}

export function buildWorkspaceFromPreview(preview: DryRunImportPreview): SigCurveWorkspace {
  if (preview.workspace) {
    const ws: SigCurveWorkspace = {
      ...preview.workspace,
      plots:
        preview.workspace.plots.length > 0
          ? preview.workspace.plots
          : preview.workspace.tables.slice(0, 2).map((t, i) => createStarterPlotForTable(t, i)),
    };
    return ws;
  }

  const ws = createEmptyWorkspace({
    id: `ws-import-${Date.now().toString(36)}`,
    name: preview.fileName.replace(/\.[^.]+$/, '') || 'Imported Study',
    description: `Imported from ${preview.fileName} (${preview.formatLabel})`,
  });
  ws.tables = [...preview.tables];
  ws.plots = preview.tables.slice(0, 2).map((t, i) => createStarterPlotForTable(t, i));
  return ws;
}

// ============================================================================
// Browser Download & Publication Export Helpers
// ============================================================================

interface SaveFilePickerWritable {
  write: (data: Blob | Uint8Array | string) => Promise<void>;
  close: () => Promise<void>;
}

interface SaveFilePickerHandle {
  createWritable: () => Promise<SaveFilePickerWritable>;
}

interface SaveFilePickerAcceptType {
  description?: string;
  accept: Record<string, string[]>;
}

interface WindowWithSaveFilePicker extends Window {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: SaveFilePickerAcceptType[];
  }) => Promise<SaveFilePickerHandle>;
}

function buildSaveFilePickerTypes(
  filename: string,
  mimeType: string,
): SaveFilePickerAcceptType[] | undefined {
  const baseMime = mimeType.split(';')[0]?.trim() || 'application/octet-stream';
  const extMatch = filename.match(/(\.[a-z0-9]+)$/i);
  if (!extMatch) return undefined;
  const ext = extMatch[1].toLowerCase();
  const descriptions: Record<string, string> = {
    '.svg': 'SVG Vector Image',
    '.pdf': 'Vector PDF Document',
    '.eps': 'PostScript EPS Image',
    '.png': 'PNG Image',
    '.tiff': 'TIFF Image',
    '.tif': 'TIFF Image',
    '.pptx': 'PowerPoint Presentation',
    '.json': 'SigCurve / JSON File',
    '.pzfx': 'GraphPad Prism XML (.pzfx)',
    '.prism': 'GraphPad Prism 10 Archive (.prism)',
    '.xlsx': 'Excel Workbook (.xlsx)',
    '.csv': 'CSV Table (.csv)',
    '.tsv': 'TSV Table (.tsv)',
    '.zip': 'ZIP Archive (.zip)',
    '.eln': 'RO-Crate ELN Archive (.eln)',
    '.md': 'Markdown Document (.md)',
    '.tex': 'LaTeX Document (.tex)',
    '.qmd': 'Quarto Document (.qmd)',
    '.ipynb': 'Jupyter Notebook (.ipynb)',
    '.r': 'R Script (.R)',
    '.py': 'Python Script (.py)',
  };
  return [
    {
      description: descriptions[ext] ?? `${ext.slice(1).toUpperCase()} File`,
      accept: { [baseMime]: [ext] },
    },
  ];
}

function triggerAnchorDownload(
  filename: string,
  content: string | Uint8Array,
  mimeType: string,
): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blobPart: BlobPart =
    typeof content === 'string' ? content : new Uint8Array(content).buffer;
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function isAbortError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'name' in err &&
      (err as { name?: unknown }).name === 'AbortError',
  );
}

// Generate the file payload BEFORE opening showSaveFilePicker() so a render or
// validation error can never truncate an existing user file in Chromium. If the
// picker rejects for a non-abort reason (e.g. SecurityError in an iframe or lost
// user activation after async generation), fall back to an anchor download.
export async function saveGeneratedFile(
  filename: string,
  generate: () => Promise<Uint8Array>,
  mimeType: string,
): Promise<'saved' | 'cancelled' | 'requested'> {
  const bytes = await generate();
  if (isOsiMobileHost()) {
    const res = await saveOrShareFileOsi(filename, bytes, mimeType);
    return res.shared || res.path ? 'saved' : 'cancelled';
  }
  if (isDesktopRuntime()) {
    const path = await saveFileWithDesktopDialog(filename, bytes, mimeType);
    return !path ? 'cancelled' : 'saved';
  }
  const pickerWin = typeof window !== 'undefined' ? (window as WindowWithSaveFilePicker) : undefined;
  const isWebdriver = typeof navigator !== 'undefined' && Boolean(navigator.webdriver);
  if (pickerWin && typeof pickerWin.showSaveFilePicker === 'function' && !isWebdriver) {
    let handle: SaveFilePickerHandle;
    try {
      handle = await pickerWin.showSaveFilePicker({
        suggestedName: filename,
        types: buildSaveFilePickerTypes(filename, mimeType),
      });
    } catch (err) {
      if (isAbortError(err)) return 'cancelled';
      triggerAnchorDownload(filename, bytes, mimeType);
      return 'requested';
    }
    const writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
    return 'saved';
  }
  triggerAnchorDownload(filename, bytes, mimeType);
  return 'requested';
}

export function triggerFileDownload(
  filename: string,
  content: string | Uint8Array,
  mimeType: string,
): void {
  if (typeof window === 'undefined') return;
  const generate = async () => typeof content === 'string' ? new TextEncoder().encode(content) : content;
  void saveGeneratedFile(filename, generate, mimeType).catch(() => {
    triggerAnchorDownload(filename, content, mimeType);
  });
}

export function slugFilename(name: string, ext: string): string {
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'sigcurve-figure';
  return `${base}.${ext.replace(/^\./, '')}`;
}

export function buildFigureProvenanceMetadata(
  workspace: SigCurveWorkspace,
  snapshot?: ComputedWorkspaceSnapshot,
  figureTitle?: string,
): FigureProvenanceMetadata {
  return buildSharedFigureProvenanceMetadata(workspace, snapshot, {
    figureTitle,
  });
}

export type SceneExportFormat =
  | 'svg'
  | 'pdf'
  | 'eps'
  | 'png300'
  | 'png600'
  | 'png1200'
  | 'tiff600'
  | 'tiff1200';

export function downloadSceneExport(
  scene: SceneDocument,
  baseName: string,
  format: SceneExportFormat,
  options?: {
    provenanceMetadata?: FigureProvenanceMetadata;
    workspace?: SigCurveWorkspace;
    snapshot?: ComputedWorkspaceSnapshot;
    snapshotFresh?: boolean;
  },
): void {
  const needsProvenance = format === 'svg' || format === 'pdf';
  const effectiveSnapshot = options?.snapshotFresh === false ? undefined : options?.snapshot;
  const provenanceMetadata = needsProvenance
    ? (options?.provenanceMetadata ??
      (options?.workspace
        ? buildFigureProvenanceMetadata(options.workspace, effectiveSnapshot, baseName)
        : undefined))
    : undefined;

  switch (format) {
    case 'svg': {
      const svg = exportSceneToSvg(scene, {
        includeGeneratorComment: true,
        ...(provenanceMetadata ? { provenanceMetadata } : {}),
      });
      triggerFileDownload(slugFilename(baseName, 'svg'), svg, 'image/svg+xml;charset=utf-8');
      break;
    }
    case 'pdf': {
      const pdf = exportSceneToPdf(
        scene,
        provenanceMetadata ? { provenanceMetadata } : undefined,
      );
      triggerFileDownload(slugFilename(baseName, 'pdf'), pdf, 'application/pdf');
      break;
    }
    case 'eps': {
      const eps = exportSceneToEps(scene);
      triggerFileDownload(slugFilename(baseName, 'eps'), eps, 'application/postscript');
      break;
    }
    case 'png300': {
      const png = exportSceneToPng(scene, { dpi: 300, supersample: 2 });
      triggerFileDownload(slugFilename(baseName, 'png'), png, 'image/png');
      break;
    }
    case 'png600': {
      const png = exportSceneToPng(scene, { dpi: 600, supersample: 1 });
      triggerFileDownload(slugFilename(baseName, 'png'), png, 'image/png');
      break;
    }
    case 'png1200': {
      const png = exportSceneToPng(scene, { dpi: 1200, supersample: 1 });
      triggerFileDownload(slugFilename(baseName, 'png'), png, 'image/png');
      break;
    }
    case 'tiff600': {
      const tiff = exportSceneToTiff(scene, { dpi: 600, supersample: 1, compression: 'deflate' });
      triggerFileDownload(slugFilename(baseName, 'tiff'), tiff, 'image/tiff');
      break;
    }
    case 'tiff1200': {
      const tiff = exportSceneToTiff(scene, { dpi: 1200, supersample: 1, compression: 'deflate' });
      triggerFileDownload(slugFilename(baseName, 'tiff'), tiff, 'image/tiff');
      break;
    }
  }
}

export function downloadWorkspaceExport(
  workspace: SigCurveWorkspace,
  format: 'sigcurve' | 'pzfx' | 'prism' | 'xlsx',
): void {
  switch (format) {
    case 'sigcurve': {
      const json = serializeWorkspace(workspace, { stripComputedSnapshot: true });
      triggerFileDownload(
        slugFilename(workspace.name, 'sigcurve.json'),
        json,
        'application/json;charset=utf-8',
      );
      break;
    }
    case 'pzfx': {
      const xml = writePzfx(workspace);
      triggerFileDownload(slugFilename(workspace.name, 'pzfx'), xml, 'application/xml;charset=utf-8');
      break;
    }
    case 'prism': {
      const zip = writePrismArchive(workspace);
      triggerFileDownload(slugFilename(workspace.name, 'prism'), zip, 'application/zip');
      break;
    }
    case 'xlsx': {
      const bytes = exportWorkspaceToXlsx(workspace);
      triggerFileDownload(
        slugFilename(workspace.name, 'xlsx'),
        bytes,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      break;
    }
  }
}
