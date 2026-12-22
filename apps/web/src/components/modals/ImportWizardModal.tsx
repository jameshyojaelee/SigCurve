import { useMemo, useRef, useState } from 'react';
import type { DataTable } from '@sigcurve/stat-core';
import {
  autoDetectTidyMapping,
  BIOTEK_GEN5_RAW_FIXTURE,
  detectInstrumentFile,
  FLOWCYTO_PZFX_HANDOFF_FIXTURE,
  importInstrumentToWorkspace,
  pivotTidyCsvToPrismTable,
  QUANTSTUDIO_QPCR_RAW_FIXTURE,
  SAMPLE_INSTRUMENT_FILES,
  SAMPLE_TIDY_CSV_DOSE_RESPONSE,
  SAMPLE_TIDY_CSV_SUPERPLOT,
  SOFTMAX_PRO_RAW_FIXTURE,
  TECAN_MAGELLAN_RAW_FIXTURE,
  type InstrumentFileDetectionMatch,
  type InstrumentId,
  type InstrumentImportResult,
  type LivakDdCtOptions,
  type TidyAutoDetectResult,
  type TidyColumnMapping,
  type TidyTargetKind,
} from '@sigcurve/stat-data';
import { isOsiMobileHost, pickOsiFiles, readOsiVaultBytes } from '../../store/desktopBridge';
import {
  buildWorkspaceFromPreview,
  createStarterPlotForTable,
  previewImportFile,
  rebuildQpcrInstrumentResult,
  rebuildQpcrPreview,
  type DryRunImportPreview,
} from '../../store/importers';
import { useStudio } from '../../store/workspaceStore';
import { fmtNum, Icon, Modal } from '../UI';

const SUPPORTED_FORMATS = [
  'TapeStation CSV/XML',
  'Qubit CSV',
  'NanoDrop TSV',
  'Seahorse XF',
  'Incucyte',
  'Bio-Rad CFX',
  'QuantStudio qPCR',
  'BioTek Gen5',
  'BMG',
  '.pzfx / .prism',
  '.xlsx',
  'Tidy CSV',
];

interface InstrumentPreviewState {
  fileName: string;
  detection: InstrumentFileDetectionMatch;
  result: InstrumentImportResult;
  detectMs: number;
}

function isExplicitWorkspaceOrPrismFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return (
    lower.endsWith('.sigcurve.json') ||
    lower.endsWith('.sigcurve') ||
    lower.endsWith('.json') ||
    lower.endsWith('.pzfx') ||
    lower.endsWith('.prism')
  );
}

function isZipContainerBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

function hasUtf16Bom(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
  );
}

function validateImportPayload(fileName: string, payload: Uint8Array | string): string | null {
  if (typeof payload === 'string') {
    if (payload.trim().length === 0) {
      return `"${fileName}" is empty (0 bytes). Choose a file containing numeric measurements.`;
    }
    if (payload.includes('\u0000')) {
      return `"${fileName}" contains binary NUL bytes and cannot be imported as a scientific table.`;
    }
    return null;
  }

  if (payload.byteLength === 0) {
    return `"${fileName}" is empty (0 bytes). Choose a non-empty lab export or table file.`;
  }

  const lower = fileName.toLowerCase();
  const expectsZip = lower.endsWith('.xlsx') || lower.endsWith('.prism');
  if (isZipContainerBytes(payload)) {
    return null;
  }
  if (expectsZip) {
    return `"${fileName}" is not a valid ZIP-based ${lower.endsWith('.prism') ? '.prism' : '.xlsx'} archive.`;
  }

  // Allow UTF-16 BOM text exports (e.g. QuantStudio), otherwise reject binary garbage / NUL bytes
  if (!hasUtf16Bom(payload)) {
    const sampleLen = Math.min(payload.byteLength, 4096);
    let controlCount = 0;
    for (let i = 0; i < sampleLen; i++) {
      const b = payload[i]!;
      if (b === 0x00) {
        return `"${fileName}" appears to be binary or corrupted (contains NUL bytes) and cannot be imported.`;
      }
      if (b < 0x09 || b === 0x0b || b === 0x0c || (b >= 0x0e && b <= 0x1f)) {
        controlCount++;
      }
    }
    if (sampleLen > 0 && controlCount / sampleLen > 0.05) {
      return `"${fileName}" appears to be binary or non-text data and cannot be imported as a table.`;
    }
    // Check UTF-8 / Windows-1252 whitespace-only files
    let decoded = '';
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(payload);
    } catch {
      // Non-UTF-8 non-ZIP: allow Latin-1 / Windows-1252 text only if printable characters dominate
      let nonPrintableHigh = 0;
      for (let i = 0; i < sampleLen; i++) {
        const b = payload[i]!;
        if (b >= 0x80 && b <= 0x9f) nonPrintableHigh++;
      }
      if (sampleLen >= 16 && nonPrintableHigh / sampleLen > 0.15) {
        return `"${fileName}" is not valid UTF-8 text or a supported archive and cannot be imported.`;
      }
      decoded = new TextDecoder('latin1').decode(payload);
    }
    if (decoded.trim().length === 0) {
      return `"${fileName}" contains only whitespace and no data rows.`;
    }
  }

  return null;
}

function countFiniteNumericCells(tables: readonly DataTable[]): number {
  let count = 0;
  for (const tbl of tables) {
    switch (tbl.kind) {
      case 'xy':
        for (const x of tbl.xValues) {
          if (typeof x === 'number' && Number.isFinite(x)) count++;
        }
        for (const ser of tbl.series) {
          for (const sc of ser.subcolumns) {
            for (const v of sc) {
              if (typeof v === 'number' && Number.isFinite(v)) count++;
            }
          }
        }
        break;
      case 'column':
        for (const col of tbl.columns) {
          for (const v of col.values) {
            if (typeof v === 'number' && Number.isFinite(v)) count++;
          }
        }
        break;
      case 'grouped':
        for (const grp of tbl.groups) {
          for (const sc of grp.subcolumns) {
            for (const v of sc) {
              if (typeof v === 'number' && Number.isFinite(v)) count++;
            }
          }
        }
        break;
      case 'nested':
        for (const grp of tbl.groups) {
          for (const rep of grp.replicates) {
            for (const v of rep.values) {
              if (typeof v === 'number' && Number.isFinite(v)) count++;
            }
          }
        }
        break;
      case 'contingency':
        for (const col of tbl.columns) {
          for (const v of col.counts) {
            if (typeof v === 'number' && Number.isFinite(v)) count++;
          }
        }
        break;
      case 'survival':
        for (const arm of tbl.arms) {
          for (const t of arm.times) {
            if (typeof t === 'number' && Number.isFinite(t)) count++;
          }
        }
        break;
      case 'parts_of_whole':
        for (const sl of tbl.slices) {
          if (typeof sl.value === 'number' && Number.isFinite(sl.value)) count++;
        }
        break;
      case 'multiple_variables':
        for (const col of tbl.columns) {
          for (const v of col.values) {
            if (typeof v === 'number' && Number.isFinite(v)) count++;
          }
        }
        break;
    }
  }
  return count;
}

const TIDY_KIND_LABELS: Record<TidyTargetKind, string> = {
  xy: 'XY (Dose / Kinetics)',
  column: 'Column (1-Way Groups)',
  grouped: 'Grouped (2-Way Matrix)',
  nested: 'Nested / SuperPlot',
};

interface PivotPreviewGrid {
  headers: string[];
  rows: string[][];
  summary: string;
}

function buildPivotPreviewGrid(table: DataTable | undefined): PivotPreviewGrid | null {
  if (!table) return null;
  switch (table.kind) {
    case 'xy': {
      const series = table.series.slice(0, 5);
      const headers = [table.xTitle || 'X', ...series.map((s) => s.name)];
      const maxRows = Math.min(table.xValues.length, 5);
      const rows: string[][] = [];
      for (let r = 0; r < maxRows; r++) {
        const xv = table.xValues[r];
        const cells = series.map((ser) => {
          const vals = ser.subcolumns
            .map((sc) => sc[r])
            .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
          if (vals.length === 0) return '—';
          if (vals.length === 1) return fmtNum(vals[0]!, 3);
          const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
          return `${fmtNum(mean, 3)} (n=${vals.length})`;
        });
        rows.push([xv !== null && xv !== undefined ? fmtNum(xv, 3) : '—', ...cells]);
      }
      return {
        headers,
        rows,
        summary: `${table.xValues.length} X level(s) · ${table.series.length} series · ${table.subcolumnCount} rep(s)/pt`,
      };
    }
    case 'column': {
      const cols = table.columns.slice(0, 6);
      const headers = cols.map((c) => c.name);
      const maxLen = Math.max(0, ...cols.map((c) => c.values.length));
      const rowCap = Math.min(maxLen, 5);
      const rows: string[][] = [];
      for (let r = 0; r < rowCap; r++) {
        rows.push(
          cols.map((c) => {
            const v = c.values[r];
            return typeof v === 'number' && Number.isFinite(v) ? fmtNum(v, 3) : '—';
          }),
        );
      }
      return {
        headers,
        rows,
        summary: `${table.columns.length} group(s) · up to ${maxLen} value(s)/group`,
      };
    }
    case 'grouped': {
      const grps = table.groups.slice(0, 5);
      const headers = [table.rowFactorName || 'Row', ...grps.map((g) => g.name)];
      const rowCap = Math.min(table.rowLabels.length, 5);
      const rows: string[][] = [];
      for (let r = 0; r < rowCap; r++) {
        const cells = grps.map((g) => {
          const vals = g.subcolumns
            .map((sc) => sc[r])
            .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
          if (vals.length === 0) return '—';
          const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
          return vals.length > 1 ? `${fmtNum(mean, 3)} (n=${vals.length})` : fmtNum(vals[0]!, 3);
        });
        rows.push([table.rowLabels[r] ?? `Row ${r + 1}`, ...cells]);
      }
      return {
        headers,
        rows,
        summary: `${table.rowLabels.length} row level(s) × ${table.groups.length} group(s)`,
      };
    }
    case 'nested': {
      const grps = table.groups.slice(0, 5);
      const donorNames: string[] = [];
      for (const g of grps) {
        for (const rep of g.replicates) {
          if (!donorNames.includes(rep.name)) donorNames.push(rep.name);
        }
      }
      const shownDonors = donorNames.slice(0, 5);
      const headers = ['Donor / Batch', ...grps.map((g) => g.name)];
      const rows = shownDonors.map((dName) => [
        dName,
        ...grps.map((g) => {
          const rep = g.replicates.find((r) => r.name === dName);
          const vals = (rep?.values ?? []).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
          if (vals.length === 0) return '—';
          const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
          return `${fmtNum(mean, 3)} (n=${vals.length})`;
        }),
      ]);
      const totalTech = table.groups.reduce(
        (acc, g) => acc + g.replicates.reduce((ra, rep) => ra + rep.values.filter((v) => v !== null).length, 0),
        0,
      );
      return {
        headers,
        rows,
        summary: `${table.groups.length} condition(s) · ${donorNames.length} biological donor(s) · ${totalTech} cells`,
      };
    }
    default:
      return null;
  }
}

export function ImportWizardModal({ close }: { close: () => void }) {
  const s = useStudio();
  const initialTidy = useMemo(() => {
    const p = s.pendingImportPreview;
    if (p?.detectedFormat === 'csv' && p.rawText) {
      const det = autoDetectTidyMapping(p.rawText);
      if (det.headers.length >= 2 && det.rowCount > 0) return det;
    }
    return null;
  }, [s.pendingImportPreview]);

  const [preview, setPreview] = useState<DryRunImportPreview | null>(() => {
    const p = s.pendingImportPreview;
    if (!p) return null;
    if (p.tables.length > 0 && countFiniteNumericCells(p.tables) === 0) {
      return null;
    }
    if (p.detectedFormat === 'csv' && p.rawText && initialTidy?.isTidyLongFormat) {
      try {
        const baseName = p.fileName.replace(/\.[^.]+$/, '') || 'Tidy Import';
        const pivoted = pivotTidyCsvToPrismTable(p.rawText, {
          ...initialTidy.mapping,
          tableName: baseName,
        });
        return {
          ...p,
          formatLabel: `Tidy CSV (R / pandas) → ${TIDY_KIND_LABELS[initialTidy.mapping.targetKind]}`,
          tables: [pivoted],
          warnings: [],
        };
      } catch {
        return p;
      }
    }
    return p;
  });
  const [error, setError] = useState<string | null>(() => {
    const p = s.pendingImportPreview;
    if (p && p.tables.length > 0 && countFiniteNumericCells(p.tables) === 0) {
      return `"${p.fileName}" parsed to 0 finite numeric values. Verify the file contains numeric measurements.`;
    }
    return null;
  });
  const [dragOver, setDragOver] = useState(false);
  const [instrumentPreview, setInstrumentPreview] = useState<InstrumentPreviewState | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // QuantStudio qPCR ΔΔCt Livak Builder options
  const [refGene, setRefGene] = useState<string>(() => preview?.qpcr?.targets[0] ?? 'GAPDH');
  const [calibrator, setCalibrator] = useState<string>(() => preview?.qpcr?.samples[0] ?? 'Untreated');
  const [efficiency, setEfficiency] = useState<number>(2.0);
  const [outputMode, setOutputMode] = useState<NonNullable<LivakDdCtOptions['outputMode']>>('fold_change');
  const [autoComputeDdCt, setAutoComputeDdCt] = useState<boolean>(true);

  // Tidy Long-Format (R / pandas) CSV auto-pivot state
  const [wideFallbackTables, setWideFallbackTables] = useState<DataTable[]>(() => s.pendingImportPreview?.tables ?? []);
  const [tidyDetect, setTidyDetect] = useState<TidyAutoDetectResult | null>(() => initialTidy);
  const [tidyEnabled, setTidyEnabled] = useState<boolean>(() => Boolean(initialTidy?.isTidyLongFormat));
  const [tidyMapping, setTidyMapping] = useState<TidyColumnMapping | null>(() => initialTidy?.mapping ?? null);

  const activeStep: 1 | 2 | 3 = !preview ? 1 : preview.tables.length > 0 ? 2 : 1;

  const pivotWithMapping = (
    basePreview: DryRunImportPreview,
    mapping: TidyColumnMapping,
  ): DryRunImportPreview => {
    if (!basePreview.rawText) return basePreview;
    const baseName = basePreview.fileName.replace(/\.[^.]+$/, '') || 'Tidy Import';
    const pivoted = pivotTidyCsvToPrismTable(basePreview.rawText, {
      ...mapping,
      tableName: baseName,
    });
    return {
      ...basePreview,
      formatLabel: `Tidy CSV (R / pandas) → ${TIDY_KIND_LABELS[mapping.targetKind]}`,
      tables: [pivoted],
      warnings: [],
    };
  };

  const applyPreview = (next: DryRunImportPreview) => {
    setError(null);
    setInstrumentPreview(null);

    if (next.tables.length > 0 && countFiniteNumericCells(next.tables) === 0) {
      setPreview(null);
      setWideFallbackTables([]);
      setTidyDetect(null);
      setTidyMapping(null);
      setTidyEnabled(false);
      setError(
        `"${next.fileName}" parsed to 0 finite numeric values. Verify the file contains numeric measurements before importing.`,
      );
      return;
    }

    setWideFallbackTables(next.tables);

    if (next.detectedFormat === 'csv' && next.rawText) {
      const det = autoDetectTidyMapping(next.rawText);
      const canTidy = det.headers.length >= 2 && det.rowCount > 0;
      setTidyDetect(canTidy ? det : null);
      setTidyMapping(canTidy ? det.mapping : null);
      if (canTidy && det.isTidyLongFormat) {
        setTidyEnabled(true);
        try {
          const pivotedPreview = pivotWithMapping(next, det.mapping);
          if (countFiniteNumericCells(pivotedPreview.tables) === 0) {
            setTidyEnabled(false);
            setPreview(next);
          } else {
            setPreview(pivotedPreview);
          }
        } catch (err) {
          setTidyEnabled(false);
          setPreview(next);
          setError(err instanceof Error ? err.message : String(err));
        }
      } else {
        setTidyEnabled(false);
        setPreview(next);
      }
    } else {
      setTidyDetect(null);
      setTidyMapping(null);
      setTidyEnabled(false);
      setPreview(next);
    }

    if (next.qpcr) {
      const defRef =
        next.qpcr.targets.find((t) => /^(gapdh|actb|18s|rplp0|hprt1?)$/i.test(t)) ??
        next.qpcr.targets[0] ??
        '';
      const defCal =
        next.qpcr.samples.find((smp) => /^(untreated|control|ctrl|wt|vehicle)$/i.test(smp)) ??
        next.qpcr.samples[0] ??
        '';
      setRefGene(defRef);
      setCalibrator(defCal);
    }
  };

  const toggleTidyMode = (enable: boolean) => {
    if (!preview || !tidyDetect || !tidyMapping) return;
    setTidyEnabled(enable);
    if (!enable) {
      setError(null);
      setPreview({
        ...preview,
        formatLabel: 'Delimited Table (CSV / TSV)',
        tables: wideFallbackTables,
      });
      return;
    }
    try {
      setPreview(pivotWithMapping(preview, tidyMapping));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const updateTidyMapping = (patch: Partial<TidyColumnMapping>) => {
    if (!preview || !tidyMapping) return;
    const nextMap: TidyColumnMapping = { ...tidyMapping, ...patch };
    setTidyMapping(nextMap);
    if (tidyEnabled) {
      try {
        setPreview(pivotWithMapping(preview, nextMap));
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const pivotPreviewGrid = useMemo(
    () => (tidyEnabled && preview?.tables[0] ? buildPivotPreviewGrid(preview.tables[0]) : null),
    [tidyEnabled, preview],
  );

  const inspectPayload = (
    fileName: string,
    payload: Uint8Array | string,
    explicitAdapterId?: InstrumentId,
  ) => {
    setError(null);

    const validationError = validateImportPayload(fileName, payload);
    if (validationError) {
      setPreview(null);
      setInstrumentPreview(null);
      setWideFallbackTables([]);
      setTidyDetect(null);
      setTidyMapping(null);
      setTidyEnabled(false);
      setError(validationError);
      return;
    }

    if (!explicitAdapterId && isExplicitWorkspaceOrPrismFile(fileName)) {
      applyPreview(previewImportFile(fileName, payload));
      return;
    }

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const detected = detectInstrumentFile(payload, fileName);
    const detectMs = Math.max(
      0.1,
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
    );
    const matchedId =
      explicitAdapterId ??
      (detected && detected.matched && detected.confidence >= 0.7 ? detected.instrumentId : undefined);

    if (matchedId) {
      const instResult = importInstrumentToWorkspace(payload, fileName, matchedId);
      const effectiveDetection: InstrumentFileDetectionMatch =
        detected && detected.instrumentId === matchedId
          ? detected
          : {
              matched: true,
              confidence: 1,
              summary: instResult.summary,
              instrumentId: instResult.instrumentId,
              displayName: instResult.displayName,
              vendorHint: instResult.displayName,
              category: instResult.category,
              adapter: detected?.adapter as InstrumentFileDetectionMatch['adapter'],
            };

      // Preserve interactive QuantStudio ΔΔCt mapping controls and BioTek overflow readout
      const legacyPreview =
        matchedId === 'quantstudio' || matchedId === 'biotek_gen5'
          ? previewImportFile(fileName, payload)
          : null;

      const nextPreview: DryRunImportPreview = {
        fileName,
        detectedFormat:
          matchedId === 'quantstudio'
            ? 'quantstudio_qpcr'
            : matchedId === 'biotek_gen5' ||
                matchedId === 'softmax_pro' ||
                matchedId === 'tecan_magellan'
              ? matchedId
              : 'csv',
        formatLabel: `${instResult.displayName} · ${instResult.recipeLabel}`,
        workspace: instResult.workspace,
        tables: legacyPreview?.qpcr ? legacyPreview.tables : instResult.workspace.tables,
        warnings: instResult.warnings,
        overflowWells: legacyPreview?.overflowWells ?? [],
        qpcr: legacyPreview?.qpcr,
      };

      setInstrumentPreview({
        fileName,
        detection: effectiveDetection,
        result: instResult,
        detectMs,
      });
      setWideFallbackTables(nextPreview.tables);
      setTidyDetect(null);
      setTidyMapping(null);
      setTidyEnabled(false);
      setPreview(nextPreview);

      if (nextPreview.qpcr) {
        const defRef =
          nextPreview.qpcr.targets.find((t) => /^(gapdh|actb|18s|rplp0|hprt1?)$/i.test(t)) ??
          nextPreview.qpcr.targets[0] ??
          '';
        const defCal =
          nextPreview.qpcr.samples.find((smp) => /^(untreated|control|ctrl|wt|vehicle)$/i.test(smp)) ??
          nextPreview.qpcr.samples[0] ??
          '';
        setRefGene(defRef);
        setCalibrator(defCal);
        setEfficiency(2.0);
        setOutputMode('fold_change');
        setAutoComputeDdCt(true);
      }
      return;
    }

    applyPreview(previewImportFile(fileName, payload));
  };

  const handleFiles = async (files: FileList | File[]) => {
    const file = Array.from(files)[0];
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      inspectPayload(file.name, bytes);
    } catch (err) {
      setPreview(null);
      setInstrumentPreview(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const loadInstrumentSample = (id: InstrumentId) => {
    try {
      const sample = SAMPLE_INSTRUMENT_FILES[id];
      inspectPayload(sample.filename, sample.content, id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const updateQpcr = (
    nextRef: string,
    nextCal: string,
    nextEff: number,
    nextMode: NonNullable<LivakDdCtOptions['outputMode']>,
    nextAutoCompute = autoComputeDdCt,
  ) => {
    setRefGene(nextRef);
    setCalibrator(nextCal);
    setEfficiency(nextEff);
    setOutputMode(nextMode);
    setAutoComputeDdCt(nextAutoCompute);
    if (preview?.qpcr && (nextAutoCompute ? Boolean(nextRef && nextCal) : true)) {
      try {
        const ddctOpts: LivakDdCtOptions = {
          referenceGene: nextRef,
          calibratorSample: nextCal,
          efficiency: nextEff,
          outputMode: nextMode,
        };
        const rebuiltPreview = rebuildQpcrPreview(preview, ddctOpts, {
          autoComputeDdCt: nextAutoCompute,
        });
        setPreview(rebuiltPreview);
        if (instrumentPreview && instrumentPreview.result.instrumentId === 'quantstudio') {
          const rebuiltInst = rebuildQpcrInstrumentResult(
            instrumentPreview.result,
            preview.qpcr,
            ddctOpts,
            nextAutoCompute,
            preview.fileName,
          );
          setInstrumentPreview({
            ...instrumentPreview,
            result: rebuiltInst,
          });
        }
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const commitInstantInstrumentPlot = () => {
    if (!instrumentPreview) {
      commitAsNewWorkspace();
      return;
    }
    s.openInstrumentImport(instrumentPreview.result);
    close();
  };

  const autoExcludedItems = useMemo(() => {
    if (!instrumentPreview) return [];
    const seen = new Set<string>();
    const items: Array<{ id: string; tableName: string; detail: string }> = [];
    for (const tbl of instrumentPreview.result.workspace.tables) {
      for (const ex of tbl.exclusions) {
        if (!ex.active) continue;
        const detail = (ex.ruleDetail || ex.reason).trim();
        const key = [
          ex.reason.trim().toLowerCase(),
          detail.toLowerCase(),
          ex.cellRef.columnId,
          ex.cellRef.subcolumnIndex,
          ex.cellRef.rowIndex,
        ].join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ id: ex.id, tableName: tbl.name, detail });
      }
    }
    return items;
  }, [instrumentPreview]);

  const commitAsNewWorkspace = () => {
    if (!preview) return;
    const ws = buildWorkspaceFromPreview(preview);
    s.setPendingImportPreview(null);
    s.replaceWorkspace(ws, `Imported ${preview.fileName} (${preview.tables.length} table(s))`);
    close();
  };

  const appendToCurrentWorkspace = () => {
    if (!preview || preview.tables.length === 0) return;
    s.commitWorkspace(
      (prev) => {
        const addedTables = preview.tables.map((t, idx) => ({
          ...t,
          id: `${t.id}-${Date.now().toString(36)}-${idx}`,
        }));
        const addedPlots = addedTables.slice(0, 1).map((t, i) => createStarterPlotForTable(t, i));
        return {
          ...prev,
          tables: [...prev.tables, ...addedTables],
          plots: [...prev.plots, ...addedPlots],
        };
      },
      {
        action: 'import_append',
        summary: `Appended ${preview.tables.length} table(s) from ${preview.fileName}`,
      },
    );
    s.setPendingImportPreview(null);
    s.notify(`Appended ${preview.tables.length} table(s) from ${preview.fileName}`);
    close();
  };

  const canCommitPreview = Boolean(
    preview && preview.tables.length > 0 && countFiniteNumericCells(preview.tables) > 0 && !error,
  );

  const steps: Array<{ num: 1 | 2 | 3; label: string; state: 'done' | 'active' | 'pending' }> = [
    { num: 1, label: '1. Drop File', state: preview ? 'done' : 'active' },
    { num: 2, label: '2. Preview', state: activeStep === 2 ? 'active' : 'pending' },
    { num: 3, label: '3. Import', state: canCommitPreview ? 'pending' : 'pending' },
  ];

  return (
    <Modal
      id="import-wizard-modal"
      title="Import Data"
      wide
      close={() => {
        s.setPendingImportPreview(null);
        close();
      }}
      footer={
        <>
          <button
            type="button"
            className="sc-btn"
            title="Close import wizard without changing the workspace (Esc)"
            onClick={() => {
              s.setPendingImportPreview(null);
              close();
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="sc-btn"
            disabled={!canCommitPreview}
            data-testid="import-append-btn"
            title="Add the previewed tables and starter plot into your current workspace"
            onClick={appendToCurrentWorkspace}
          >
            Append Tables
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            disabled={!canCommitPreview}
            data-testid="import-commit-btn"
            title="Replace the workspace with the previewed tables and linked graphs"
            onClick={commitAsNewWorkspace}
          >
            Open as New Workspace
          </button>
        </>
      }
    >
      {/* 3-Step Visual Progress Bar */}
      <div className="sc-stepper" data-testid="import-stepper">
        {steps.map((st, idx) => {
          const isDone = st.state === 'done';
          const isActive = st.state === 'active';
          return (
            <div key={st.num} className="sc-row" style={{ gap: 8, flex: idx < steps.length - 1 ? '1 1 auto' : '0 0 auto' }}>
              <div className={`sc-step-pill ${isActive ? 'active' : ''} ${isDone ? 'done' : ''}`}>
                {isDone && <Icon name="check" size={12} />}
                <span>{st.label}</span>
              </div>
              {idx < steps.length - 1 && <span className="sc-step-line" aria-hidden />}
            </div>
          );
        })}
      </div>

      {/* Minimalist Dashed Dropzone */}
      <div
        className={`sc-dropzone-lg ${dragOver ? 'drag-over' : ''}`}
        style={preview ? { padding: '14px 18px', gap: 6 } : undefined}
        onClick={() => {
          if (isOsiMobileHost()) {
            void (async () => {
              try {
                const picked = await pickOsiFiles(
                  ['sigcurve', 'json', 'pzfx', 'prism', 'xlsx', 'csv', 'tsv', 'txt', 'xml'],
                  true,
                );
                if (!picked || picked.length === 0) return;
                const files: File[] = [];
                for (const item of picked) {
                  const bytes = await readOsiVaultBytes(item.path);
                  const copy = new Uint8Array(bytes.byteLength);
                  copy.set(bytes);
                  files.push(new File([copy.buffer], item.name));
                }
                if (files.length > 0) {
                  await handleFiles(files);
                }
              } catch {
                fileInputRef.current?.click();
              }
            })();
            return;
          }
          fileInputRef.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragOver(false);
          if (e.dataTransfer.files.length > 0) void handleFiles(e.dataTransfer.files);
        }}
      >
        <div className="sc-row" style={{ gap: 8 }}>
          <Icon name="upload" size={16} />
          <strong style={{ fontSize: 13, color: 'var(--ink)' }}>
            {preview ? 'Drop another lab file to replace preview' : 'Drop any lab instrument export or table file'}
          </strong>
        </div>
        <div className="sc-row" style={{ flexWrap: 'wrap', justifyContent: 'center', gap: 5 }}>
          {SUPPORTED_FORMATS.map((fmt) => (
            <span key={fmt} className="sc-badge sc-badge-pill sc-mono" style={{ fontSize: 10 }}>
              {fmt}
            </span>
          ))}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          hidden
          accept=".sigcurve.json,.sigcurve,.json,.pzfx,.prism,.xlsx,.csv,.tsv,.txt,.xml"
          onChange={(e) => {
            if (e.target.files) {
              void handleFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />
      </div>

      {/* 1-Click Synthetic Lab Instrument Demo Chips */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div className="sc-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <span className="sc-section-muted">Lab instruments</span>
          <button
            type="button"
            className="sc-chip"
            data-testid="sample-tapestation"
            title="Load TapeStation CSV/XML RINe & Molarity QC export with dashed 7.0 QC threshold"
            onClick={() => loadInstrumentSample('tapestation')}
          >
            TapeStation
          </button>
          <button
            type="button"
            className="sc-chip"
            data-testid="sample-qubit"
            title="Load Qubit CSV fluorometry export with automatic Out-of-Range QC exclusion"
            onClick={() => loadInstrumentSample('qubit')}
          >
            Qubit
          </button>
          <button
            type="button"
            className="sc-chip"
            data-testid="sample-nanodrop"
            title="Load NanoDrop TSV export with Concentration + A260/A280 Purity (1.8 / 2.0 QC lines)"
            onClick={() => loadInstrumentSample('nanodrop')}
          >
            NanoDrop
          </button>
          <button
            type="button"
            className="sc-chip"
            data-testid="sample-seahorse"
            title="Load Seahorse XF Mito Stress export with Oligomycin, FCCP, Rot/AA injection lines"
            onClick={() => loadInstrumentSample('seahorse')}
          >
            Seahorse XF
          </button>
          <button
            type="button"
            className="sc-chip"
            data-testid="sample-incucyte"
            title="Load Incucyte live-cell confluence time-course with logistic growth curve fit"
            onClick={() => loadInstrumentSample('incucyte')}
          >
            Incucyte
          </button>
          <button
            type="button"
            className="sc-chip"
            data-testid="sample-biorad-cfx"
            title="Load Bio-Rad CFX qPCR Cq export with automatic Livak 2^-ΔΔCt fold-change"
            onClick={() => loadInstrumentSample('biorad_cfx')}
          >
            Bio-Rad CFX
          </button>
          <button
            type="button"
            className="sc-chip"
            data-testid="sample-quantstudio"
            title="Load QuantStudio qPCR run with interactive Livak ΔΔCt controls"
            onClick={() => inspectPayload('quantstudio-il6.txt', QUANTSTUDIO_QPCR_RAW_FIXTURE, 'quantstudio')}
          >
            QuantStudio qPCR
          </button>
          <button
            type="button"
            className="sc-chip"
            data-testid="sample-biotek"
            title="Load BioTek Gen5 microplate ELISA export with overflow flagging"
            onClick={() => inspectPayload('biotek-gen5-elisa.txt', BIOTEK_GEN5_RAW_FIXTURE, 'biotek_gen5')}
          >
            BioTek Gen5
          </button>
          <button
            type="button"
            className="sc-chip"
            data-testid="sample-bmg"
            title="Load BMG CLARIOstar / PHERAstar microplate export with overflow exclusion"
            onClick={() => loadInstrumentSample('bmg')}
          >
            BMG Plate
          </button>
          <button
            type="button"
            className="sc-chip"
            title="Load SoftMax Pro microplate export"
            onClick={() => inspectPayload('softmax-pro-plate.txt', SOFTMAX_PRO_RAW_FIXTURE, 'softmax_pro')}
          >
            SoftMax Pro
          </button>
          <button
            type="button"
            className="sc-chip"
            title="Load Tecan Magellan microplate export"
            onClick={() => inspectPayload('tecan-magellan.txt', TECAN_MAGELLAN_RAW_FIXTURE, 'tecan_magellan')}
          >
            Tecan Magellan
          </button>
        </div>

        <div className="sc-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <span className="sc-section-muted">Tables &amp; Prism</span>
          <button
            type="button"
            className="sc-chip"
            data-testid="sample-tidy-csv"
            title="Load long-format R/pandas tidy CSV and auto-pivot into a SuperPlot table"
            onClick={() => applyPreview(previewImportFile('superplot-tidy-pandas.csv', SAMPLE_TIDY_CSV_SUPERPLOT))}
          >
            Load Tidy R/pandas Demo
          </button>
          <button
            type="button"
            className="sc-chip"
            data-testid="sample-tidy-dose-csv"
            title="Load tidy R/pandas dose-response CSV and auto-pivot into an XY curve table"
            onClick={() => applyPreview(previewImportFile('dose-response-tidy.csv', SAMPLE_TIDY_CSV_DOSE_RESPONSE))}
          >
            Tidy Dose–Response
          </button>
          <button
            type="button"
            className="sc-chip"
            data-testid="sample-flowcyto-pzfx"
            title="Prism .pzfx / .prism table import/export — load FlowCyto .pzfx immunophenotyping table"
            onClick={() => applyPreview(previewImportFile('flowcyto-handoff.pzfx', FLOWCYTO_PZFX_HANDOFF_FIXTURE))}
          >
            FlowCyto .pzfx
          </button>
        </div>
      </div>

      {error && (
        <div
          className="sc-badge sc-badge-error"
          role="alert"
          data-testid="import-error-banner"
          style={{ whiteSpace: 'normal', padding: '8px 10px', lineHeight: 1.4 }}
        >
          {error}
        </div>
      )}

      {/* Compact Dry-Run Preview Card */}
      {preview && (
        <div className="sc-card" data-testid="import-dry-run-preview">
          <div className="sc-card-head">
            <div className="sc-row" style={{ gap: 8 }}>
              <span className="sc-card-title">{preview.fileName}</span>
              <span className="sc-badge sc-badge-fit">{preview.formatLabel}</span>
            </div>
            <span className="sc-badge">{preview.tables.length} table(s)</span>
          </div>
          <div className="sc-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Auto-Detected Bench Instrument Banner + 1-Click Instant Plot CTA */}
            {instrumentPreview && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--accent)',
                  background: 'var(--active)',
                }}
              >
                <div className="sc-spread" style={{ gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: '1 1 240px' }}>
                    <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <span
                        className="sc-badge sc-badge-success"
                        data-testid="import-detected-instrument"
                      >
                        <Icon name="sparkle" size={11} />
                        <span>
                          Detected: {instrumentPreview.result.displayName} · Instant{' '}
                          {instrumentPreview.result.category === 'nucleic_acid_qc' ? 'QC ' : ''}Plot Ready
                        </span>
                      </span>
                      <span className="sc-badge sc-mono" style={{ fontSize: 10 }}>
                        {Math.round(instrumentPreview.detection.confidence * 100)}% match ·{' '}
                        {instrumentPreview.detectMs < 1
                          ? '<1 ms'
                          : `${instrumentPreview.detectMs.toFixed(1)} ms`}
                      </span>
                    </div>
                    <span style={{ fontSize: 11.5, color: 'var(--ink)', fontWeight: 500 }}>
                      {instrumentPreview.result.recipeLabel}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--mute)' }}>
                      {instrumentPreview.result.summary} ·{' '}
                      {instrumentPreview.result.workspace.plots.length} plot(s)
                      {instrumentPreview.result.workspace.layouts.length > 0
                        ? ` · ${instrumentPreview.result.workspace.layouts.length} multi-panel layout`
                        : ''}
                    </span>
                  </div>

                  <button
                    type="button"
                    className="sc-btn sc-btn-primary"
                    data-testid="import-instant-plot-btn"
                    title="Load this lab instrument workspace directly into Live Split View (Data + Live Plot)"
                    onClick={commitInstantInstrumentPlot}
                    style={{ flexShrink: 0 }}
                  >
                    <Icon name="graph" size={13} />
                    <span>Import &amp; Plot Now →</span>
                  </button>
                </div>

                {autoExcludedItems.length > 0 && (
                  <div
                    className="sc-badge sc-badge-warn"
                    data-testid="import-qc-exclusions"
                    style={{ whiteSpace: 'normal', alignSelf: 'flex-start', fontSize: 11 }}
                  >
                    <Icon name="warning" size={12} />
                    <span>
                      {autoExcludedItems.length} QC flag{autoExcludedItems.length === 1 ? '' : 's'} auto-excluded
                      (non-destructive):{' '}
                      {autoExcludedItems
                        .slice(0, 4)
                        .map((item) => item.detail)
                        .join(' · ')}
                      {autoExcludedItems.length > 4 ? ` (+${autoExcludedItems.length - 4} more)` : ''}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Tidy Long-Format R / pandas CSV Auto-Pivot Mapper */}
            {preview.detectedFormat === 'csv' && tidyDetect && tidyMapping && (
              <div
                data-testid="tidy-csv-mapper"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  padding: '10px 12px',
                  borderRadius: 6,
                  border: `1px solid ${tidyEnabled ? 'var(--accent)' : 'var(--edge)'}`,
                  background: 'var(--panel)',
                }}
              >
                <div className="sc-spread" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <div className="sc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className={`sc-chip ${tidyEnabled ? 'active' : ''}`}
                      data-testid="csv-mode-tidy"
                      title="Auto-pivot tidy long-format R or pandas CSV columns into a Prism table"
                      onClick={() => toggleTidyMode(true)}
                    >
                      <Icon name="transform" size={12} />
                      <span>Tidy CSV (R / pandas)</span>
                    </button>
                    <button
                      type="button"
                      className={`sc-chip ${!tidyEnabled ? 'active' : ''}`}
                      data-testid="csv-mode-wide"
                      title="Import CSV columns directly as a standard wide table"
                      onClick={() => toggleTidyMode(false)}
                    >
                      <span>Wide Table</span>
                    </button>
                    {tidyDetect.isTidyLongFormat && (
                      <span className="sc-badge sc-badge-success">
                        Auto-detected · {tidyDetect.rowCount} rows
                      </span>
                    )}
                  </div>

                  {tidyEnabled && (
                    <label className="sc-row" style={{ gap: 6, fontSize: 11.5 }}>
                      <span style={{ color: 'var(--mute)', fontWeight: 600 }}>Target</span>
                      <select
                        className="sc-select"
                        data-testid="tidy-target-kind"
                        aria-label="Target Prism table type"
                        title="Choose which Prism table layout to pivot tidy rows into"
                        style={{ height: 24, fontSize: 11.5 }}
                        value={tidyMapping.targetKind}
                        onChange={(e) =>
                          updateTidyMapping({ targetKind: e.target.value as TidyTargetKind })
                        }
                      >
                        <option value="xy">XY (Dose / Kinetics)</option>
                        <option value="column">Column (1-Way Groups)</option>
                        <option value="grouped">Grouped (2-Way Matrix)</option>
                        <option value="nested">Nested / SuperPlot</option>
                      </select>
                    </label>
                  )}
                </div>

                {tidyEnabled && (
                  <>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(148px, 1fr))',
                        gap: 8,
                      }}
                    >
                      <label
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          fontSize: 11,
                        }}
                      >
                        <strong style={{ color: 'var(--mute)', textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 10 }}>
                          X / Row
                        </strong>
                        <select
                          className="sc-select"
                          data-testid="tidy-role-x"
                          aria-label="X or Row column"
                          title="Numeric X (dose/time) for XY tables or row factor for Grouped tables"
                          value={tidyMapping.xOrRowColumn ?? ''}
                          onChange={(e) =>
                            updateTidyMapping({ xOrRowColumn: e.target.value || null })
                          }
                        >
                          <option value="">— None —</option>
                          {tidyDetect.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          fontSize: 11,
                        }}
                      >
                        <strong style={{ color: 'var(--mute)', textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 10 }}>
                          Group / Series
                        </strong>
                        <select
                          className="sc-select"
                          data-testid="tidy-role-group"
                          aria-label="Group or Series column"
                          title="Treatment, compound, or condition column forming Prism series or groups"
                          value={tidyMapping.groupColumn ?? ''}
                          onChange={(e) =>
                            updateTidyMapping({ groupColumn: e.target.value || null })
                          }
                        >
                          <option value="">— None —</option>
                          {tidyDetect.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          fontSize: 11,
                        }}
                      >
                        <strong style={{ color: 'var(--mute)', textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 10 }}>
                          Value
                        </strong>
                        <select
                          className="sc-select"
                          data-testid="tidy-role-value"
                          aria-label="Value column"
                          title="Numeric measurement column (response, OD, viability, speed)"
                          value={tidyMapping.valueColumn}
                          onChange={(e) => updateTidyMapping({ valueColumn: e.target.value })}
                        >
                          {tidyDetect.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          fontSize: 11,
                        }}
                      >
                        <strong style={{ color: 'var(--mute)', textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 10 }}>
                          Donor / Batch (Opt.)
                        </strong>
                        <select
                          className="sc-select"
                          data-testid="tidy-role-batch"
                          aria-label="Donor or Batch column"
                          title="Biological donor, batch, or replicate column for Nested SuperPlots"
                          value={tidyMapping.batchOrReplicateColumn ?? ''}
                          onChange={(e) =>
                            updateTidyMapping({ batchOrReplicateColumn: e.target.value || null })
                          }
                        >
                          <option value="">— None —</option>
                          {tidyDetect.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    {pivotPreviewGrid && (
                      <div
                        data-testid="tidy-pivot-preview"
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          borderTop: '1px solid var(--line)',
                          paddingTop: 8,
                        }}
                      >
                        <div className="sc-spread" style={{ gap: 6, flexWrap: 'wrap' }}>
                          <span className="sc-section-muted">
                            Pivoted {TIDY_KIND_LABELS[tidyMapping.targetKind]} Preview
                          </span>
                          <span className="sc-badge">{pivotPreviewGrid.summary}</span>
                        </div>
                        <div style={{ overflowX: 'auto' }}>
                          <table className="sc-stat-table">
                            <thead>
                              <tr>
                                {pivotPreviewGrid.headers.map((hdr, idx) => (
                                  <th key={`${hdr}-${idx}`} className={idx > 0 ? 'num' : undefined}>
                                    {hdr}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {pivotPreviewGrid.rows.map((row, rIdx) => (
                                <tr key={rIdx}>
                                  {row.map((cell, cIdx) => (
                                    <td
                                      key={cIdx}
                                      className={cIdx > 0 ? 'num sc-mono' : undefined}
                                      style={cIdx === 0 ? { fontWeight: 500 } : undefined}
                                    >
                                      {cell}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Clean QuantStudio qPCR ΔΔCt Mapping Cards */}
            {preview.qpcr && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
                data-testid="qpcr-ddct-builder"
              >
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--ink)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    data-testid="qpcr-auto-ddct-toggle"
                    checked={autoComputeDdCt}
                    onChange={(e) =>
                      updateQpcr(refGene, calibrator, efficiency, outputMode, e.target.checked)
                    }
                  />
                  <span>Auto-compute Livak ΔΔCt normalization</span>
                </label>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                    gap: 8,
                    opacity: autoComputeDdCt ? 1 : 0.55,
                  }}
                >
                  <label
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                      padding: '8px 10px',
                      borderRadius: 6,
                      border: '1px solid var(--edge)',
                      background: 'var(--panel)',
                      fontSize: 11,
                    }}
                  >
                    <strong style={{ color: 'var(--mute)', textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 10 }}>
                      Reference Gene
                    </strong>
                    <select
                      className="sc-select"
                      data-testid="qpcr-ref-gene-select"
                      disabled={!autoComputeDdCt}
                      value={refGene}
                      onChange={(e) => updateQpcr(e.target.value, calibrator, efficiency, outputMode)}
                    >
                      {preview.qpcr.targets.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                      padding: '8px 10px',
                      borderRadius: 6,
                      border: '1px solid var(--edge)',
                      background: 'var(--panel)',
                      fontSize: 11,
                    }}
                  >
                    <strong style={{ color: 'var(--mute)', textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 10 }}>
                      Calibrator Sample
                    </strong>
                    <select
                      className="sc-select"
                      data-testid="qpcr-calibrator-select"
                      disabled={!autoComputeDdCt}
                      value={calibrator}
                      onChange={(e) => updateQpcr(refGene, e.target.value, efficiency, outputMode)}
                    >
                      {preview.qpcr.samples.map((smp) => (
                        <option key={smp} value={smp}>
                          {smp}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                      padding: '8px 10px',
                      borderRadius: 6,
                      border: '1px solid var(--edge)',
                      background: 'var(--panel)',
                      fontSize: 11,
                    }}
                  >
                    <strong style={{ color: 'var(--mute)', textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 10 }}>
                      Efficiency Base
                    </strong>
                    <input
                      type="number"
                      step="0.05"
                      min="1.1"
                      max="2.5"
                      className="sc-input"
                      data-testid="qpcr-efficiency-input"
                      disabled={!autoComputeDdCt}
                      value={efficiency}
                      onChange={(e) =>
                        updateQpcr(refGene, calibrator, Number(e.target.value) || 2.0, outputMode)
                      }
                    />
                  </label>

                  <label
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                      padding: '8px 10px',
                      borderRadius: 6,
                      border: '1px solid var(--edge)',
                      background: 'var(--panel)',
                      fontSize: 11,
                    }}
                  >
                    <strong style={{ color: 'var(--mute)', textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 10 }}>
                      Output Metric
                    </strong>
                    <select
                      className="sc-select"
                      data-testid="qpcr-output-mode-select"
                      disabled={!autoComputeDdCt}
                      value={outputMode}
                      onChange={(e) =>
                        updateQpcr(
                          refGene,
                          calibrator,
                          efficiency,
                          e.target.value as NonNullable<LivakDdCtOptions['outputMode']>,
                        )
                      }
                    >
                      <option value="fold_change">Fold-Change (2^-ΔΔCt)</option>
                      <option value="log2_fold_change">Log₂ Fold-Change</option>
                      <option value="delta_ct">ΔCt</option>
                      <option value="delta_delta_ct">ΔΔCt</option>
                    </select>
                  </label>
                </div>
              </div>
            )}

            {preview.overflowWells.length > 0 && (
              <div className="sc-badge sc-badge-warn" style={{ whiteSpace: 'normal', alignSelf: 'flex-start' }}>
                <Icon name="warning" size={12} />
                <span>
                  {preview.overflowWells.length} overflow well(s) flagged:{' '}
                  {preview.overflowWells.map((w) => `${w.well} (${w.rawToken})`).join(', ')}
                </span>
              </div>
            )}

            {preview.warnings.length > 0 && (
              <div style={{ fontSize: 11, color: 'var(--amber)' }}>
                {preview.warnings.join(' · ')}
              </div>
            )}

            <table className="sc-stat-table">
              <thead>
                <tr>
                  <th>Table</th>
                  <th>Archetype</th>
                  <th className="num">Exclusions</th>
                </tr>
              </thead>
              <tbody>
                {preview.tables.map((t) => (
                  <tr key={t.id}>
                    <td style={{ fontWeight: 500 }}>{t.name}</td>
                    <td>
                      <span className="sc-badge">{t.kind}</span>
                    </td>
                    <td className="num sc-mono">{t.exclusions.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
