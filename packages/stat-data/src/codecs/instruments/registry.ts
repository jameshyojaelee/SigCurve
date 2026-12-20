/**
 * Unified 11-Instrument Auto-Detecting Bench Instrument Registry.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Combines:
 * - 4 Nucleic Acid QC & qPCR adapters (`tapestation`, `qubit`, `nanodrop`, `biorad_cfx`)
 * - 3 Cell-Metabolism, Live-Cell & BMG Plate-Reader adapters (`seahorse`, `incucyte`, `bmg`)
 * - 4 Wrapped Microplate-Reader & QuantStudio qPCR adapters (`quantstudio`, `biotek_gen5`, `softmax_pro`, `tecan_magellan`)
 */

import { evaluateWorkspace } from '@sigcurve/stat-core';
import {
  createDefaultPlotSpec,
  createEmptyWorkspace,
  type CellExclusion,
  type CellValue,
  type DataTable,
  type GroupedTable,
  type SigCurveWorkspace,
  type XYTable,
} from '@sigcurve/stat-core/schema';
import {
  BIOTEK_GEN5_RAW_FIXTURE,
  QUANTSTUDIO_QPCR_RAW_FIXTURE,
  SOFTMAX_PRO_RAW_FIXTURE,
  TECAN_MAGELLAN_RAW_FIXTURE,
} from '../../fixtures/fixtures.js';
import {
  computeLivakDdCt,
  detectQuantStudioXlsx,
  detectTecanXlsx,
  parseBiotekGen5,
  parseQuantStudioQpcr,
  parseQuantStudioXlsx,
  parseSoftMaxPro,
  parseTecanMagellan,
  parseTecanXlsx,
  type ParsedPlateRead,
  type PlateImportResult,
} from '../plates.js';
import { bmgAdapter } from './bmg.js';
import { incucyteAdapter } from './incucyte.js';
import { nanoDropAdapter } from './nanodrop.js';
import { bioRadCfxAdapter } from './qpcr-cfx.js';
import { qubitAdapter } from './qubit.js';
import { seahorseAdapter } from './seahorse.js';
import { tapeStationAdapter } from './tapestation.js';
import {
  decodeInstrumentText,
  isZipBytes,
  slugifyInstrumentId,
  type InstrumentAdapter,
  type InstrumentCategory,
  type InstrumentDetection,
  type InstrumentId,
  type InstrumentImportResult,
} from './types.js';

// ============================================================================
// Shared Plate-Reader Workspace Builder (for BioTek Gen5, SoftMax Pro, Tecan)
// ============================================================================

function buildGroupedTableFromPlateReads(
  reads: readonly ParsedPlateRead[],
  tableId: string,
  tableName: string,
  instrumentLabel: string,
  filename: string | undefined,
  now: string,
): { table: GroupedTable; autoExcludedCount: number } {
  // Take the union of rowLabels and colLabels across ALL reads so rows/cols/overflows in reads[1..K] are never dropped
  const allRowLabels: string[] = [];
  const rowLabelSet = new Set<string>();
  const allColLabels: string[] = [];
  const colLabelSet = new Set<string>();

  for (const read of reads) {
    for (const rl of read.rowLabels) {
      if (!rowLabelSet.has(rl)) {
        rowLabelSet.add(rl);
        allRowLabels.push(rl);
      }
    }
    for (const cl of read.colLabels) {
      if (!colLabelSet.has(cl)) {
        colLabelSet.add(cl);
        allColLabels.push(cl);
      }
    }
  }
  if (allRowLabels.length > 1 && allRowLabels.every((r) => /^[A-P]$/i.test(r))) {
    allRowLabels.sort((a, b) => a.localeCompare(b));
  }
  if (allColLabels.length > 1 && allColLabels.every((c) => /^\d+$/.test(c))) {
    allColLabels.sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10));
  }

  const nReps = Math.max(1, allRowLabels.length);
  const rowLabels = reads.map((r, idx) => r.name || `Read ${idx + 1}`);
  const exclusions: CellExclusion[] = [];
  let exCounter = 0;

  const groups = allColLabels.map((colLabel, cIdx) => {
    const gid = `col-${slugifyInstrumentId(colLabel, `${cIdx + 1}`)}`;
    const subcolumns: CellValue[][] = Array.from({ length: nReps }, () =>
      Array.from({ length: reads.length }, () => null),
    );
    const subcolumnLabels = allRowLabels.map((r) => `${r}${colLabel}`);

    for (let rIdx = 0; rIdx < allRowLabels.length; rIdx++) {
      const rLabel = allRowLabels[rIdx];
      for (let mIdx = 0; mIdx < reads.length; mIdx++) {
        const read = reads[mIdx];
        const rr = read.rowLabels.indexOf(rLabel);
        const cc = read.colLabels.indexOf(colLabel);
        if (rr >= 0 && cc >= 0) {
          subcolumns[rIdx][mIdx] = read.matrix[rr]?.[cc] ?? null;
        }
        const ov = read.overflowWells.find(
          (w) => w.rowLabel === rLabel && w.colLabel === colLabel,
        );
        if (ov) {
          exCounter++;
          exclusions.push({
            id: `ex-${tableId}-ovr-${exCounter}`,
            cellRef: { columnId: gid, subcolumnIndex: rIdx, rowIndex: mIdx },
            active: true,
            source: 'manual',
            ruleDetail: `${ov.readName} ${ov.well}: ${ov.rawToken}`,
            reason: `Detector saturation (${ov.rawToken}) auto-flagged in well ${ov.well}`,
            timestamp: now,
          });
        }
      }
    }

    return {
      id: gid,
      name: `Col ${colLabel}`,
      subcolumns,
      subcolumnLabels,
    };
  });

  // Filter out completely blank plate columns (0 finite values across all reads/rows) so descriptive stats never emit NaN
  const nonEmptyGroups = groups.filter((grp) =>
    grp.subcolumns.some((sc) => sc.some((v) => typeof v === 'number' && Number.isFinite(v))),
  );
  if (nonEmptyGroups.length === 0) {
    throw new Error(`${instrumentLabel} plate export contained no finite numeric readings.`);
  }
  const retainedIds = new Set(nonEmptyGroups.map((g) => g.id));
  const retainedExclusions = exclusions.filter((ex) => retainedIds.has(ex.cellRef.columnId));

  const wavelength = reads.find((r) => r.wavelength)?.wavelength;
  const table: GroupedTable = {
    id: tableId,
    name: tableName,
    kind: 'grouped',
    sourceFile: filename,
    rowFactorName: 'Plate Read',
    columnFactorName: 'Plate Column',
    yTitle: wavelength ? `Signal (${wavelength})` : 'Signal',
    rowLabels,
    subcolumnFormat: 'replicates',
    subcolumnCount: nReps,
    groups: nonEmptyGroups,
    exclusions: retainedExclusions,
    metadata: {
      instrument: instrumentLabel,
      reads: reads.length,
      overflowCount: exCounter,
    },
  };

  return { table, autoExcludedCount: exCounter };
}

function plateResultToImport(
  parsed: PlateImportResult,
  meta: {
    instrumentId: InstrumentId;
    displayName: string;
    recipeLabel: string;
    filename?: string;
    now: string;
  },
): InstrumentImportResult {
  const { instrumentId, displayName, recipeLabel, filename, now } = meta;
  const baseName =
    parsed.metadata['Experiment File Path']?.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') ||
    parsed.metadata.Device ||
    (filename ? filename.replace(/\.[^.]+$/, '') : displayName);

  const ws: SigCurveWorkspace = createEmptyWorkspace({
    id: `ws-${instrumentId}-${slugifyInstrumentId(baseName, 'plate')}`,
    name: `${displayName} — ${baseName}`,
    description: `Auto-imported ${displayName} plate-reader export with non-destructive overflow exclusions.`,
    now,
  });

  let primaryTableId = '';
  let primaryPlotId = '';
  let autoExcludedCount = parsed.overflowWells.length;

  const validReads = (parsed.reads ?? []).filter(
    (r) => r.rowLabels.length > 0 && r.colLabels.length > 0,
  );

  let extraKineticCount = 0;

  if (validReads.length > 0) {
    const built = buildGroupedTableFromPlateReads(
      validReads,
      `tbl-${instrumentId}-plate`,
      `${displayName} Plate Summary`,
      displayName,
      filename,
      now,
    );
    ws.tables.push(built.table);
    primaryTableId = built.table.id;
    autoExcludedCount = built.autoExcludedCount;

    // Preserve any non-read kinetic XY tables alongside plate summary tables (e.g., mixed Tecan exports)
    const kineticTables: XYTable[] = [];
    for (const t of parsed.tables) {
      if (t.kind !== 'xy') continue;
      const nonEmptySeries = t.series.filter((s) =>
        s.subcolumns.some((sc) => sc.some((v) => typeof v === 'number' && Number.isFinite(v))),
      );
      if (nonEmptySeries.length === 0) continue;
      const keptSeriesIds = new Set(nonEmptySeries.map((s) => s.id));
      const resolvedSourceFile = filename ?? t.sourceFile;
      kineticTables.push({
        ...t,
        ...(resolvedSourceFile !== undefined ? { sourceFile: resolvedSourceFile } : {}),
        series: nonEmptySeries,
        exclusions: t.exclusions.filter((ex) => keptSeriesIds.has(ex.cellRef.columnId)),
      });
    }

    if (kineticTables.length > 0) {
      ws.tables.push(...kineticTables);
      extraKineticCount = kineticTables.length;
      for (const kt of kineticTables) {
        autoExcludedCount += kt.exclusions.length;
      }
    }

    const analysisId = `an-${instrumentId}-desc`;
    ws.analyses.push({
      id: analysisId,
      name: `${displayName} Plate Descriptive Summary`,
      sourceId: built.table.id,
      spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
      enabled: true,
    });

    const plot = createDefaultPlotSpec({
      id: `plot-${instrumentId}-plate`,
      name: `${displayName} Plate Signal`,
      title: `${displayName} — ${validReads[0].name}`,
      sourceId: built.table.id,
      kind: 'grouped',
      representation: 'points_mean_sd',
      errorBar: 'sd',
      analysisIds: [analysisId],
      palette: 'okabe_ito',
      journalPreset: 'nature-1.5col',
      widthMm: 115,
      heightMm: 70,
      xTitle: 'Plate Read',
      yTitle: built.table.yTitle ?? 'Signal',
    });
    plot.legend = { visible: true, position: 'outside_right', frame: false };
    ws.plots.push(plot);
    primaryPlotId = plot.id;
  } else if (parsed.tables.length > 0) {
    // Fallback for kinetic-only Tecan exports (XY table); prune empty series so descriptive stats never emit NaN
    const cleanedTables: DataTable[] = parsed.tables.map((t) => {
      if (t.kind === 'xy') {
        const nonEmptySeries = t.series.filter((s) =>
          s.subcolumns.some((sc) => sc.some((v) => typeof v === 'number' && Number.isFinite(v))),
        );
        if (nonEmptySeries.length > 0) {
          return { ...t, series: nonEmptySeries };
        }
      }
      if (t.kind === 'grouped') {
        const nonEmptyGroups = t.groups.filter((g) =>
          g.subcolumns.some((sc) => sc.some((v) => typeof v === 'number' && Number.isFinite(v))),
        );
        if (nonEmptyGroups.length > 0) {
          return { ...t, groups: nonEmptyGroups };
        }
      }
      return t;
    });
    const firstTbl: DataTable = cleanedTables[0];
    ws.tables.push(...cleanedTables);
    primaryTableId = firstTbl.id;

    const analysisId = `an-${instrumentId}-desc`;
    ws.analyses.push({
      id: analysisId,
      name: `${displayName} Descriptive Summary`,
      sourceId: firstTbl.id,
      spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
      enabled: true,
    });

    const isXy = firstTbl.kind === 'xy';
    const plot = createDefaultPlotSpec({
      id: `plot-${instrumentId}-main`,
      name: `${displayName} Kinetic Trace`,
      title: firstTbl.name,
      sourceId: firstTbl.id,
      kind: isXy ? 'xy' : 'grouped',
      representation: 'points_mean_sd',
      errorBar: 'sd',
      analysisIds: [analysisId],
      palette: 'okabe_ito',
      journalPreset: 'nature-1.5col',
      widthMm: 115,
      heightMm: 70,
      xTitle: isXy ? firstTbl.xTitle ?? 'Time' : 'Read',
      yTitle: 'Signal',
    });
    plot.legend = { visible: true, position: 'outside_right', frame: false };
    ws.plots.push(plot);
    primaryPlotId = plot.id;
  } else {
    throw new Error(`${displayName} export contained no readable plate or kinetic data.`);
  }

  ws.provenance.push({
    id: `prov-import-${instrumentId}`,
    timestamp: now,
    actor: 'importer',
    action: 'import_instrument',
    summary: `Imported ${displayName} (${validReads.length || parsed.tables.length} block(s), ${autoExcludedCount} overflow exclusion(s))`,
  });

  const evaluated = evaluateWorkspace(ws, { now });
  ws.computedSnapshot = evaluated.snapshot;

  return {
    instrumentId,
    displayName,
    category: 'plate_reader',
    recipeLabel,
    summary: `${validReads.length > 0 ? `${validReads.length} plate read(s)${extraKineticCount > 0 ? ` + ${extraKineticCount} kinetic table(s)` : ''}` : `${parsed.tables.length} kinetic table(s)`}${autoExcludedCount > 0 ? `, ${autoExcludedCount} overflow well(s) auto-excluded` : ''}`,
    workspace: ws,
    primaryTableId,
    primaryPlotId,
    autoExcludedCount,
    warnings: parsed.warnings,
  };
}

// ============================================================================
// Wrapped Adapters for Existing `plates.ts` Parsers
// ============================================================================

const HOUSEKEEPING_GENES = [
  'GAPDH',
  'ACTB',
  'BETA-ACTIN',
  'B-ACTIN',
  'Β-ACTIN',
  'B2M',
  '18S',
  '18S RRNA',
  'RN18S1',
  'RPLP0',
  'HPRT',
  'HPRT1',
  'TBP',
  'YWHAZ',
  'UBC',
  'PPIA',
  'RPL13A',
  'TUBA1A',
  'SDHA',
  'HMBS',
  'PGK1',
  'GUSB',
];

const CALIBRATOR_PATTERNS = [
  /^untreated$/i,
  /^vehicle$/i,
  /^control$/i,
  /^ctrl$/i,
  /^wt$/i,
  /^wild[\s_-]?type$/i,
  /^mock$/i,
  /^dmso$/i,
  /^baseline$/i,
];

function detectQuantStudio(input: string | Uint8Array, filename?: string): InstrumentDetection {
  if (isZipBytes(input)) {
    return detectQuantStudioXlsx(input as Uint8Array, filename);
  }
  const text = decodeInstrumentText(input);
  if (!text.trim()) return { matched: false, confidence: 0, summary: '' };

  const hasResults = /(?:^|[\r\n])\s*\[Results\]/i.test(text);
  const hasAmp = /(?:^|[\r\n])\s*\[Amplification Data\]/i.test(text);
  const hasVendor = /QuantStudio/i.test(text);
  const hasQpcrHeaders =
    /\b(?:Sample\s*Name|Target\s*Name|Well\s*Position)\b/i.test(text) &&
    /(?:^|[\s,\t;])(?:C[rR]?[tTqQ\u0442\u0422\u03c4\u03a4]|Cycle|Delta\s*Rn|ΔRn|Reporter|Task)(?:$|[\s,\t;])/i.test(text);
  const hasAmpHeaders = /\bCycle\b/i.test(text) && /\b(?:Rn|Delta\s*Rn|ΔRn)\b/i.test(text);

  // Require actual QuantStudio section/header structure (never hijack plain CSV notes or generic INI `[Results]`)
  if (!((hasResults && hasQpcrHeaders) || (hasAmp && hasAmpHeaders))) {
    return { matched: false, confidence: 0, summary: '' };
  }

  const filenameCue = filename ? /quantstudio|qs\d|qpcr/i.test(filename) : false;
  let confidence = 0.88;
  if (hasResults && (hasAmp || /Target\s*Name/i.test(text))) confidence = 0.94;
  if (hasVendor || (hasResults && hasAmp) || filenameCue) confidence = 0.98;

  return {
    matched: true,
    confidence,
    summary: 'QuantStudio qPCR Results / Amplification export (Livak 2⁻ΔΔCt ready)',
  };
}

function parseQuantStudioAdapter(
  input: string | Uint8Array,
  filename?: string,
  options: { now?: string } = {},
): InstrumentImportResult {
  const now = options.now ?? new Date().toISOString();
  const qpcr = isZipBytes(input)
    ? parseQuantStudioXlsx(input as Uint8Array)
    : parseQuantStudioQpcr(decodeInstrumentText(input));

  if (qpcr.results.length === 0) {
    throw new Error('QuantStudio export contained no [Results] well rows.');
  }

  const warnings: string[] = [];
  // Only retain samples that have at least one finite Ct value so descriptive stats never emit NaN
  const samplesWithFiniteCt = qpcr.samples.filter((s) =>
    qpcr.results.some((r) => r.sampleName === s && r.ct !== null && Number.isFinite(r.ct)),
  );
  const droppedAllUndetSamples = qpcr.samples.length - samplesWithFiniteCt.length;
  const activeSamples = samplesWithFiniteCt.filter((s) => s.toUpperCase() !== 'NTC');
  const ntcUndetermined = qpcr.results.filter(
    (r) => r.undetermined && (r.task.toUpperCase() === 'NTC' || r.sampleName.toUpperCase() === 'NTC'),
  );
  const nonNtcUndetermined = qpcr.results.filter(
    (r) => r.undetermined && r.task.toUpperCase() !== 'NTC' && r.sampleName.toUpperCase() !== 'NTC',
  );

  if (qpcr.undeterminedWells.length > 0) {
    warnings.push(
      `Excluded ${qpcr.undeterminedWells.length} Undetermined well(s): ${qpcr.undeterminedWells.join(', ')}`,
    );
  }
  if (droppedAllUndetSamples > 0) {
    warnings.push(
      `Omitted ${droppedAllUndetSamples} sample group(s) with 0 finite Ct values (e.g. NTC/NAC controls) from summary plots.`,
    );
  }

  // Pick housekeeping reference gene (canonical list, then lowest-SD variance fallback with explicit warning)
  let referenceGene = qpcr.targets.find((t) =>
    HOUSEKEEPING_GENES.includes(t.trim().toUpperCase()),
  );
  if (!referenceGene && qpcr.targets.length >= 2) {
    let bestTarget: string | undefined;
    let bestSd = Number.POSITIVE_INFINITY;
    for (const t of qpcr.targets) {
      const vals = qpcr.results
        .filter(
          (r) =>
            r.targetName === t &&
            r.ct !== null &&
            Number.isFinite(r.ct) &&
            r.task.toUpperCase() !== 'NTC' &&
            r.sampleName.toUpperCase() !== 'NTC',
        )
        .map((r) => r.ct!);
      if (vals.length < 2) continue;
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const sd = Math.sqrt(vals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (vals.length - 1));
      if (sd < bestSd) {
        bestSd = sd;
        bestTarget = t;
      }
    }
    referenceGene = bestTarget ?? qpcr.targets[0];
    warnings.push(
      `No canonical housekeeping gene matched; auto-selected "${referenceGene}" as reference gene${bestTarget ? ` (lowest Ct SD = ${bestSd.toFixed(2)})` : ''}. Verify reference gene selection before publication.`,
    );
  } else if (!referenceGene) {
    referenceGene = qpcr.targets[0];
  }
  const calibratorSample =
    activeSamples.find((s) => CALIBRATOR_PATTERNS.some((re) => re.test(s.trim()))) ??
    activeSamples[0];

  const expName =
    qpcr.metadata['Experiment Name'] ||
    (filename ? filename.replace(/\.[^.]+$/, '') : 'QuantStudio qPCR');

  const ws: SigCurveWorkspace = createEmptyWorkspace({
    id: `ws-quantstudio-${slugifyInstrumentId(expName, 'qpcr')}`,
    name: `QuantStudio qPCR — ${expName}`,
    description: `Auto-imported QuantStudio qPCR export with Livak 2⁻ΔΔCt relative expression (ref: ${referenceGene}, calibrator: ${calibratorSample ?? 'N/A'}).`,
    now,
  });

  // Always retain a Raw Ct audit table with non-destructive exclusions for Undetermined wells
  // (excluding completely all-Undetermined sample groups like NTC/NAC to guarantee finite stats)
  const rawSamples = samplesWithFiniteCt.length > 0 ? samplesWithFiniteCt : qpcr.samples;
  let maxRawRep = 1;
  for (const t of qpcr.targets) {
    for (const s of rawSamples) {
      const cnt = qpcr.results.filter((r) => r.targetName === t && r.sampleName === s).length;
      if (cnt > maxRawRep) maxRawRep = cnt;
    }
  }
  const rawExclusions: CellExclusion[] = [];
  let rawExIdx = 0;
  const rawCtTable: GroupedTable = {
    id: 'tbl-quantstudio-raw-ct',
    name: `${expName} — Raw Ct`,
    kind: 'grouped',
    sourceFile: filename,
    rowFactorName: 'Target Gene',
    columnFactorName: 'Sample',
    yTitle: 'Ct',
    rowLabels: [...qpcr.targets],
    subcolumnFormat: 'replicates',
    subcolumnCount: maxRawRep,
    groups: rawSamples.map((sample, si) => {
      const gid = `qs-raw-${si + 1}-${slugifyInstrumentId(sample, `s-${si + 1}`)}`;
      const subcolumns: CellValue[][] = Array.from({ length: maxRawRep }, () => []);
      for (let ti = 0; ti < qpcr.targets.length; ti++) {
        const target = qpcr.targets[ti];
        const rows = qpcr.results.filter((r) => r.targetName === target && r.sampleName === sample);
        for (let rep = 0; rep < maxRawRep; rep++) {
          const item = rows[rep];
          subcolumns[rep].push(item ? item.ct : null);
          if (item && item.undetermined) {
            rawExIdx++;
            rawExclusions.push({
              id: `ex-qs-undet-${rawExIdx}`,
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
    exclusions: rawExclusions,
  };

  let primaryTableId = rawCtTable.id;
  let primaryPlotId = 'plot-quantstudio-ddct';

  const nonRefTargets = qpcr.targets.filter((t) => t !== referenceGene);
  if (nonRefTargets.length > 0 && referenceGene && calibratorSample) {
    const ddct = computeLivakDdCt(qpcr, {
      referenceGene,
      calibratorSample,
      excludeNtc: true,
      outputMode: 'fold_change',
    });
    warnings.push(...ddct.warnings);

    // Filter out any empty sample columns/groups (0 finite fold-change values) so stats never emit NaN
    const nonEmptyPerTarget = ddct.perTargetTables
      .map((tbl) => ({
        ...tbl,
        sourceFile: filename,
        columns: tbl.columns.filter((c) =>
          c.values.some((v) => typeof v === 'number' && Number.isFinite(v)),
        ),
      }))
      .filter((tbl) => tbl.columns.length > 0);

    // Prune ghost all-null target rows and empty sample groups so grouped ΔΔCt stats never emit NaN
    const keptTargetIndices: number[] = [];
    for (let rIdx = 0; rIdx < ddct.groupedTable.rowLabels.length; rIdx++) {
      const hasFinite = ddct.groupedTable.groups.some((g) =>
        g.subcolumns.some((sc) => {
          const v = sc[rIdx];
          return typeof v === 'number' && Number.isFinite(v);
        }),
      );
      if (hasFinite) keptTargetIndices.push(rIdx);
    }

    const nonEmptyGroupedGroups = ddct.groupedTable.groups
      .map((g) => ({
        ...g,
        subcolumns: g.subcolumns.map((sc) => keptTargetIndices.map((idx) => sc[idx] ?? null)),
      }))
      .filter((g) =>
        g.subcolumns.some((sc) => sc.some((v) => typeof v === 'number' && Number.isFinite(v))),
      );
    const cleanedGrouped = {
      ...ddct.groupedTable,
      sourceFile: filename,
      rowLabels: keptTargetIndices.map((idx) => ddct.groupedTable.rowLabels[idx]),
      groups: nonEmptyGroupedGroups,
    };

    if (nonEmptyPerTarget.length === 1 && ddct.calculations.length > 0) {
      const targetTable = nonEmptyPerTarget[0];
      const resolvedTargetName =
        (typeof targetTable.metadata?.targetGene === 'string' && targetTable.metadata.targetGene) ||
        targetTable.name.replace(/\s+Relative Expression.*$/, '').trim() ||
        nonRefTargets[0];
      ws.tables.push(targetTable, rawCtTable);
      primaryTableId = targetTable.id;

      const minGroupN = Math.min(...targetTable.columns.map((c) => c.values.filter((v) => v !== null).length));
      const canAnova = targetTable.columns.length >= 3 && minGroupN >= 2;
      const canTTest = targetTable.columns.length === 2 && minGroupN >= 2;

      const analysisId = 'an-quantstudio-stat';
      ws.analyses.push(
        canAnova
          ? {
              id: analysisId,
              name: `One-Way ANOVA (${resolvedTargetName} 2⁻ΔΔCt)`,
              sourceId: targetTable.id,
              spec: {
                kind: 'one_way_anova',
                method: 'ordinary',
                postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
                alpha: 0.05,
              },
              enabled: true,
            }
          : canTTest
            ? {
                id: analysisId,
                name: `Welch's t-Test (${resolvedTargetName} 2⁻ΔΔCt)`,
                sourceId: targetTable.id,
                spec: {
                  kind: 'two_sample_test',
                  method: 'welch_t',
                  groupAId: targetTable.columns[0].id,
                  groupBId: targetTable.columns[1].id,
                  alpha: 0.05,
                },
                enabled: true,
              }
            : {
                id: analysisId,
                name: 'Relative Expression Summary',
                sourceId: targetTable.id,
                spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
                enabled: true,
              },
      );

      const plot = createDefaultPlotSpec({
        id: primaryPlotId,
        name: `${resolvedTargetName} Relative Expression`,
        title: `${resolvedTargetName} mRNA Expression (ref: ${referenceGene})`,
        sourceId: targetTable.id,
        kind: 'column',
        representation: 'points_mean_sd',
        errorBar: 'sd',
        analysisIds: [analysisId],
        palette: 'okabe_ito',
        journalPreset: 'nature-1col',
        widthMm: 89,
        heightMm: 66,
        xTitle: targetTable.columns.length >= 4 ? '' : 'Condition',
        yTitle: 'Relative Expression (2⁻ΔΔCt)',
      });
      plot.referenceLines = [
        {
          id: 'ref-calibrator',
          axis: 'y',
          value: 1.0,
          label: `${calibratorSample} = 1.0`,
          color: '#64748b',
          dashArray: '2 1.5',
          strokeWidthPt: 0.6,
        },
      ];
      ws.plots.push(plot);
    } else if (cleanedGrouped.groups.length > 0 && ddct.calculations.length > 0) {
      ws.tables.push(cleanedGrouped, rawCtTable);
      primaryTableId = cleanedGrouped.id;

      const analysisId = 'an-quantstudio-stat';
      ws.analyses.push({
        id: analysisId,
        name: 'ΔΔCt Relative Expression Summary',
        sourceId: cleanedGrouped.id,
        spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
        enabled: true,
      });

      const plot = createDefaultPlotSpec({
        id: primaryPlotId,
        name: 'qPCR ΔΔCt Relative Expression',
        title: `${expName} (ref: ${referenceGene})`,
        sourceId: cleanedGrouped.id,
        kind: 'grouped',
        representation: 'points_mean_sd',
        errorBar: 'sd',
        analysisIds: [analysisId],
        palette: 'okabe_ito',
        journalPreset: 'nature-1.5col',
        widthMm: 115,
        heightMm: 70,
        xTitle: 'Target Gene',
        yTitle: 'Relative Expression (2⁻ΔΔCt)',
      });
      plot.referenceLines = [
        {
          id: 'ref-calibrator',
          axis: 'y',
          value: 1.0,
          label: `${calibratorSample} = 1.0`,
          color: '#64748b',
          dashArray: '2 1.5',
          strokeWidthPt: 0.6,
        },
      ];
      plot.legend = { visible: true, position: 'outside_right', frame: false };
      ws.plots.push(plot);
    } else {
      ws.tables.push(rawCtTable);
    }
  } else {
    ws.tables.push(rawCtTable);
  }

  if (ws.plots.length === 0) {
    ws.analyses.push({
      id: 'an-quantstudio-raw',
      name: 'Raw Ct Summary',
      sourceId: rawCtTable.id,
      spec: { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 },
      enabled: true,
    });
    const plot = createDefaultPlotSpec({
      id: primaryPlotId,
      name: 'QuantStudio Raw Ct',
      title: `${expName} — Raw Ct`,
      sourceId: rawCtTable.id,
      kind: 'grouped',
      representation: 'points_mean_sd',
      errorBar: 'sd',
      analysisIds: ['an-quantstudio-raw'],
      palette: 'okabe_ito',
      journalPreset: 'nature-1.5col',
      widthMm: 115,
      heightMm: 70,
      xTitle: 'Target Gene',
      yTitle: 'Ct',
    });
    plot.legend = { visible: true, position: 'outside_right', frame: false };
    ws.plots.push(plot);
  }

  ws.provenance.push({
    id: 'prov-import-quantstudio',
    timestamp: now,
    actor: 'importer',
    action: 'import_instrument',
    summary: `Imported QuantStudio qPCR (${activeSamples.length} samples, ${qpcr.targets.length} targets, ref=${referenceGene}, cal=${calibratorSample})`,
  });

  const evaluated = evaluateWorkspace(ws, { now });
  ws.computedSnapshot = evaluated.snapshot;

  const autoExcludedCount = ntcUndetermined.length + nonNtcUndetermined.length;
  const isRawCtFallback = primaryTableId === rawCtTable.id;
  return {
    instrumentId: 'quantstudio',
    displayName: 'QuantStudio qPCR',
    category: 'qpcr',
    recipeLabel: isRawCtFallback ? 'QuantStudio Raw Ct (Unnormalized)' : 'Livak 2⁻ΔΔCt Fold-Change + ANOVA',
    summary: isRawCtFallback
      ? `Raw Ct across ${activeSamples.length} sample(s) and ${qpcr.targets.length} target(s)`
      : `${nonRefTargets.join(', ') || qpcr.targets.join(', ')} across ${activeSamples.length} sample(s) (ref: ${referenceGene}, cal: ${calibratorSample})`,
    workspace: ws,
    primaryTableId,
    primaryPlotId,
    autoExcludedCount,
    warnings,
  };
}

export const quantStudioAdapter: InstrumentAdapter = {
  id: 'quantstudio',
  displayName: 'QuantStudio qPCR',
  vendorHint: 'Thermo Fisher QuantStudio 3 / 5 / 6 / 7 / 12K',
  category: 'qpcr',
  extensions: ['.txt', '.tsv', '.csv', '.xlsx'],
  sampleFilename: 'quantstudio_qpcr_run.txt',
  sampleContent: QUANTSTUDIO_QPCR_RAW_FIXTURE,
  detect: detectQuantStudio,
  parse: (input, filename) => parseQuantStudioAdapter(input, filename),
};

export const biotekGen5Adapter: InstrumentAdapter = {
  id: 'biotek_gen5',
  displayName: 'BioTek Gen5',
  vendorHint: 'Agilent BioTek Synergy / Cytation (Gen5)',
  category: 'plate_reader',
  extensions: ['.txt', '.tsv', '.csv'],
  sampleFilename: 'biotek_gen5_elisa.txt',
  sampleContent: BIOTEK_GEN5_RAW_FIXTURE,
  detect(input, filename) {
    if (isZipBytes(input)) return { matched: false, confidence: 0, summary: '' };
    const text = decodeInstrumentText(input);
    if (!text.trim()) return { matched: false, confidence: 0, summary: '' };

    const head = text.slice(0, 6000);
    const hasReadBlock = /(?:^|[\r\n])\s*Read\s+\d+\s*:/i.test(text);
    const hasStrongVendor = /\bBioTek\b|\bGen5\b|\bCytation\b|\bSynergy\s*(?:H[14]|HTX?|MX|Neo\d?|LX|2)\b|\bEpoch\s*2?\s*(?:Reader|Microplate|BioTek)\b/i.test(head);
    const hasPlateMatrix = /(?:^|[\r\n])\s*[\t,;]\s*1[\t,;]\s*2[\t,;]\s*3\b/.test(text) && /(?:^|[\r\n])\s*A[\t,;]/i.test(text);
    const hasModernGen5Header =
      /Software\s+Version/i.test(head) &&
      /(?:Procedure\s+Details|Protocol\s+File\s+Path\s*:|Experiment\s+File\s+Path\s*:)/i.test(head) &&
      /(?:Plate\s+Number|Reader\s+Type\s*:|(?:^|[\r\n])\s*Results\b)/i.test(head);

    if (!hasReadBlock && !hasModernGen5Header && !(hasStrongVendor && hasPlateMatrix)) {
      return { matched: false, confidence: 0, summary: '' };
    }
    const filenameCue = filename ? /biotek|gen5|synergy|cytation|epoch/i.test(filename) : false;
    const confidence =
      (hasReadBlock || hasModernGen5Header) && (hasStrongVendor || filenameCue)
        ? 0.97
        : hasReadBlock || hasModernGen5Header
          ? 0.94
          : 0.9;
    return {
      matched: true,
      confidence,
      summary: 'BioTek Gen5 multi-read plate export with automatic OVRFLW flagging',
    };
  },
  parse(input, filename) {
    const now = new Date().toISOString();
    const parsed = parseBiotekGen5(decodeInstrumentText(input), { now });
    return plateResultToImport(parsed, {
      instrumentId: 'biotek_gen5',
      displayName: 'BioTek Gen5',
      recipeLabel: 'Multi-Read Plate + OVRFLW Exclusion',
      filename,
      now,
    });
  },
};

export const softMaxProAdapter: InstrumentAdapter = {
  id: 'softmax_pro',
  displayName: 'SoftMax Pro',
  vendorHint: 'Molecular Devices SpectraMax (SoftMax Pro)',
  category: 'plate_reader',
  extensions: ['.txt', '.tsv'],
  sampleFilename: 'softmax_pro_plate.txt',
  sampleContent: SOFTMAX_PRO_RAW_FIXTURE,
  detect(input, filename) {
    if (isZipBytes(input)) return { matched: false, confidence: 0, summary: '' };
    const text = decodeInstrumentText(input);
    if (!text.trim()) return { matched: false, confidence: 0, summary: '' };
    const hasBlocks = /^\s*##BLOCKS=/m.test(text);
    const hasPlateTab = /^\s*Plate:\t/m.test(text);
    const hasPlateEnd = /^\s*Plate:/m.test(text) && /^\s*~End\b/m.test(text);
    if (!hasBlocks && !hasPlateTab && !hasPlateEnd) {
      return { matched: false, confidence: 0, summary: '' };
    }
    const filenameCue = filename ? /softmax|spectramax/i.test(filename) : false;
    const confidence = hasBlocks && (hasPlateTab || hasPlateEnd) ? 0.98 : filenameCue ? 0.96 : 0.93;
    return {
      matched: true,
      confidence,
      summary: 'SoftMax Pro multi-block plate export',
    };
  },
  parse(input, filename) {
    const now = new Date().toISOString();
    const parsed = parseSoftMaxPro(decodeInstrumentText(input), { now });
    return plateResultToImport(parsed, {
      instrumentId: 'softmax_pro',
      displayName: 'SoftMax Pro',
      recipeLabel: 'SpectraMax Plate Matrix (Points ± SD)',
      filename,
      now,
    });
  },
};

export const tecanMagellanAdapter: InstrumentAdapter = {
  id: 'tecan_magellan',
  displayName: 'Tecan Magellan / i-control',
  vendorHint: 'Tecan Infinite / Spark (Magellan / i-control)',
  category: 'plate_reader',
  extensions: ['.txt', '.tsv', '.csv', '.xlsx'],
  sampleFilename: 'tecan_icontrol_plate.txt',
  sampleContent: TECAN_MAGELLAN_RAW_FIXTURE,
  detect(input, filename) {
    if (isZipBytes(input)) {
      return detectTecanXlsx(input as Uint8Array, filename);
    }
    const text = decodeInstrumentText(input);
    if (!text.trim()) return { matched: false, confidence: 0, summary: '' };
    const hasVendor = /\b(?:Tecan|Magellan|i-control|SparkControl)\b/i.test(text);
    const hasCornerGrid = /(?:^|[\r\n])\s*<>\s*[\t,;]\s*1\b/.test(text);
    const hasCycleHeader = /(?:^|[\r\n])\s*Cycle\s+Nr\.?[\t,;]/i.test(text);
    const hasPlateGrid = /(?:^|[\r\n])\s*[\t,;]\s*1[\t,;]\s*2\b/.test(text) && /(?:^|[\r\n])\s*A[\t,;]/i.test(text);
    if (!hasCornerGrid && !(hasVendor && (hasCycleHeader || hasPlateGrid))) {
      return { matched: false, confidence: 0, summary: '' };
    }
    const filenameCue = filename ? /tecan|magellan|icontrol|infinite|spark/i.test(filename) : false;
    const confidence = hasVendor && hasCornerGrid ? 0.98 : hasCornerGrid || filenameCue ? 0.94 : 0.9;
    return {
      matched: true,
      confidence,
      summary: 'Tecan Magellan / i-control plate or kinetic export',
    };
  },
  parse(input, filename) {
    const now = new Date().toISOString();
    const parsed = isZipBytes(input)
      ? parseTecanXlsx(input as Uint8Array, { now })
      : parseTecanMagellan(decodeInstrumentText(input), { now });
    return plateResultToImport(parsed, {
      instrumentId: 'tecan_magellan',
      displayName: 'Tecan Magellan / i-control',
      recipeLabel: 'Tecan Plate Grid (Points ± SD)',
      filename,
      now,
    });
  },
};

// ============================================================================
// Unified 11-Instrument Registry API
// ============================================================================

export const INSTRUMENT_ADAPTERS: readonly InstrumentAdapter[] = [
  tapeStationAdapter,
  qubitAdapter,
  nanoDropAdapter,
  bioRadCfxAdapter,
  quantStudioAdapter,
  seahorseAdapter,
  incucyteAdapter,
  bmgAdapter,
  biotekGen5Adapter,
  softMaxProAdapter,
  tecanMagellanAdapter,
];

export interface InstrumentAdapterMetadata {
  id: InstrumentId;
  displayName: string;
  vendorHint: string;
  category: InstrumentCategory;
  extensions: string[];
  sampleFilename: string;
}

export interface SampleInstrumentFile {
  id: InstrumentId;
  displayName: string;
  category: InstrumentCategory;
  filename: string;
  content: string;
}

export interface InstrumentFileDetectionMatch extends InstrumentDetection {
  instrumentId: InstrumentId;
  displayName: string;
  vendorHint: string;
  category: InstrumentCategory;
  adapter: InstrumentAdapter;
}

/** Built-in clean-room synthetic sample exports for all 11 supported bench instruments. */
export const SAMPLE_INSTRUMENT_FILES: Readonly<Record<InstrumentId, SampleInstrumentFile>> =
  INSTRUMENT_ADAPTERS.reduce(
    (acc, adapter) => {
      acc[adapter.id] = {
        id: adapter.id,
        displayName: adapter.displayName,
        category: adapter.category,
        filename: adapter.sampleFilename,
        content: adapter.sampleContent,
      };
      return acc;
    },
    {} as Record<InstrumentId, SampleInstrumentFile>,
  );

/** Retrieve a registered adapter by `InstrumentId`. */
export function getInstrumentAdapter(id: InstrumentId): InstrumentAdapter | undefined {
  return INSTRUMENT_ADAPTERS.find((a) => a.id === id);
}

/** Return JSON-serializable metadata for all 11 registered bench instrument adapters. */
export function listInstrumentAdapters(): InstrumentAdapterMetadata[] {
  return INSTRUMENT_ADAPTERS.map(
    ({ id, displayName, vendorHint, category, extensions, sampleFilename }) => ({
      id,
      displayName,
      vendorHint,
      category,
      extensions: [...extensions],
      sampleFilename,
    }),
  );
}

/**
 * Auto-detect which of the 11 supported bench instruments produced `input`.
 * Returns the highest-confidence match, or `null` if no adapter matches.
 */
export function detectInstrumentFile(
  input: string | Uint8Array,
  filename?: string,
): InstrumentFileDetectionMatch | null {
  let best: InstrumentFileDetectionMatch | null = null;

  for (const adapter of INSTRUMENT_ADAPTERS) {
    let detection: InstrumentDetection;
    try {
      detection = adapter.detect(input, filename);
    } catch {
      continue;
    }
    if (!detection.matched || detection.confidence <= 0) continue;
    if (!best || detection.confidence > best.confidence) {
      best = {
        ...detection,
        instrumentId: adapter.id,
        displayName: adapter.displayName,
        vendorHint: adapter.vendorHint,
        category: adapter.category,
        adapter,
      };
    }
  }

  return best;
}

/**
 * Auto-detect (or use an explicit `adapterId`) and import a raw bench instrument export
 * directly into a publication-ready `SigCurveWorkspace` with pre-evaluated statistics and plots.
 */
export function importInstrumentToWorkspace(
  input: string | Uint8Array,
  filename?: string,
  adapterId?: InstrumentId,
): InstrumentImportResult {
  const adapter = adapterId
    ? getInstrumentAdapter(adapterId)
    : detectInstrumentFile(input, filename)?.adapter;

  if (!adapter) {
    throw new Error(
      adapterId
        ? `Unknown bench instrument adapter "${adapterId}".`
        : `Unable to auto-detect a supported bench instrument format${filename ? ` for "${filename}"` : ''}.`,
    );
  }

  return adapter.parse(input, filename);
}
