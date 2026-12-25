import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  applyTransformStep,
  evaluateGuardrails,
  evaluateWorkspace,
  prepareLogConcentrationSeries,
  validateLogConcentrationX,
  type XYTable,
} from '@sigcurve/stat-core';
import {
  buildOsiHandoffV2Envelope,
  importSuiteHandoffToWorkspace,
  OSI_HANDOFF_V2_PROTOCOL,
  pivotTidyCsvToPrismTable,
  readPrismArchive,
} from '../src/index.js';

describe('OSI Phase 0 P0 Regressions — Codecs, Pivot, Prism 10, Handoff v2 & 4PL Log10', () => {
  it('P0-SC-1: pivotTidyCsvToPrismTable auto-recognizes biological_replicate_id / unit_id and refuses nested pivot without a bio-replicate column', () => {
    // 4 biological replicates per condition × 3 technical fields = 4 NestedBioReplicates (never collapsed to 1)
    const csvWithBioRep = [
      'condition,biological_replicate_id,field_idx,cell_count',
      'Vehicle,Mouse_1,1,102',
      'Vehicle,Mouse_1,2,98',
      'Vehicle,Mouse_1,3,105',
      'Vehicle,Mouse_2,1,110',
      'Vehicle,Mouse_2,2,108',
      'Vehicle,Mouse_2,3,112',
      'Vehicle,Mouse_3,1,95',
      'Vehicle,Mouse_3,2,97',
      'Vehicle,Mouse_3,3,99',
      'Vehicle,Mouse_4,1,104',
      'Vehicle,Mouse_4,2,101',
      'Vehicle,Mouse_4,3,106',
      'Treated,Mouse_5,1,150',
      'Treated,Mouse_5,2,155',
      'Treated,Mouse_5,3,148',
      'Treated,Mouse_6,1,162',
      'Treated,Mouse_6,2,158',
      'Treated,Mouse_6,3,165',
      'Treated,Mouse_7,1,142',
      'Treated,Mouse_7,2,146',
      'Treated,Mouse_7,3,149',
      'Treated,Mouse_8,1,154',
      'Treated,Mouse_8,2,151',
      'Treated,Mouse_8,3,157',
    ].join('\n');

    const nestedTbl = pivotTidyCsvToPrismTable(csvWithBioRep, {
      targetKind: 'nested',
      tableName: 'CytoCount Nested',
    });
    expect(nestedTbl.kind).toBe('nested');
    if (nestedTbl.kind === 'nested') {
      expect(nestedTbl.groups).toHaveLength(2);
      expect(nestedTbl.groups[0]!.replicates).toHaveLength(4);
      expect(nestedTbl.groups[1]!.replicates).toHaveLength(4);
      expect(nestedTbl.groups[0]!.replicates[0]!.values).toHaveLength(3);
    }

    // Also accepts `unit_id`
    const csvWithUnitId = csvWithBioRep.replace('biological_replicate_id', 'unit_id');
    const unitTbl = pivotTidyCsvToPrismTable(csvWithUnitId, { targetKind: 'nested' });
    expect(unitTbl.kind).toBe('nested');
    if (unitTbl.kind === 'nested') {
      expect(unitTbl.groups[0]!.replicates).toHaveLength(4);
    }

    // Refuses nested pivot when no biological replicate column exists (instead of silently collapsing to 1 replicate)
    const flatCsv = [
      'condition,cell_count',
      'Vehicle,100',
      'Vehicle,105',
      'Treated,150',
      'Treated,160',
    ].join('\n');
    expect(() => pivotTidyCsvToPrismTable(flatCsv, { targetKind: 'nested' })).toThrow(
      /biological replicate/i,
    );
  });

  it('P0-SC-1 & OSI v2: importSuiteHandoffToWorkspace supports osi-handoff-v2 crossed paired donors, BondSmith XY NMR tables, and buildOsiHandoffV2Envelope', () => {
    const nowIso = new Date().toISOString();

    // Crossed paired donors (same 5 donors measured in Pre and Post) MUST preserve pairing (`paired_crossed`, `paired_t`)
    const pairedPayload = {
      protocol: OSI_HANDOFF_V2_PROTOCOL,
      handoffId: 'handoff-paired-donors-1',
      sentAt: nowIso,
      sourceApp: 'FlowCyto',
      sourceVersion: '0.4.0',
      studyTitle: 'Donor Paired Activation Assay',
      design: {
        schemaVersion: 'design.v1' as const,
        source: 'user_confirmed' as const,
        experimentalUnit: 'donor',
        unitVsCondition: 'crossed' as const,
        samples: [
          { sampleId: 'D1_Pre', unitId: 'Donor1', condition: 'Baseline' },
          { sampleId: 'D2_Pre', unitId: 'Donor2', condition: 'Baseline' },
          { sampleId: 'D3_Pre', unitId: 'Donor3', condition: 'Baseline' },
          { sampleId: 'D4_Pre', unitId: 'Donor4', condition: 'Baseline' },
          { sampleId: 'D5_Pre', unitId: 'Donor5', condition: 'Baseline' },
          { sampleId: 'D1_Post', unitId: 'Donor1', condition: 'Stimulated' },
          { sampleId: 'D2_Post', unitId: 'Donor2', condition: 'Stimulated' },
          { sampleId: 'D3_Post', unitId: 'Donor3', condition: 'Stimulated' },
          { sampleId: 'D4_Post', unitId: 'Donor4', condition: 'Stimulated' },
          { sampleId: 'D5_Post', unitId: 'Donor5', condition: 'Stimulated' },
        ],
      },
      sampleMetadata: [
        { sampleId: 'D1_Pre', biologicalReplicateId: 'Donor1', condition: 'Baseline' },
        { sampleId: 'D2_Pre', biologicalReplicateId: 'Donor2', condition: 'Baseline' },
        { sampleId: 'D3_Pre', biologicalReplicateId: 'Donor3', condition: 'Baseline' },
        { sampleId: 'D4_Pre', biologicalReplicateId: 'Donor4', condition: 'Baseline' },
        { sampleId: 'D5_Pre', biologicalReplicateId: 'Donor5', condition: 'Baseline' },
        { sampleId: 'D1_Post', biologicalReplicateId: 'Donor1', condition: 'Stimulated' },
        { sampleId: 'D2_Post', biologicalReplicateId: 'Donor2', condition: 'Stimulated' },
        { sampleId: 'D3_Post', biologicalReplicateId: 'Donor3', condition: 'Stimulated' },
        { sampleId: 'D4_Post', biologicalReplicateId: 'Donor4', condition: 'Stimulated' },
        { sampleId: 'D5_Post', biologicalReplicateId: 'Donor5', condition: 'Stimulated' },
      ],
      provenance: {
        sourceSha256: 'a'.repeat(64),
        recipeSha256: 'b'.repeat(64),
        appVersion: '0.4.0',
      },
      styleContract: {
        paletteId: 'okabe-ito',
        fontFloorPt: 6,
        journalPreset: 'nature-1col',
      },
      tables: [
        {
          id: 'tbl-cd69',
          title: 'CD69+ Fraction',
          yTitle: 'CD69+ (%)',
          kind: 'column' as const,
          rowTitles: [
            'D1_Pre', 'D2_Pre', 'D3_Pre', 'D4_Pre', 'D5_Pre',
            'D1_Post', 'D2_Post', 'D3_Post', 'D4_Post', 'D5_Post',
          ],
          columns: [
            {
              id: 'cd69',
              name: 'CD69+',
              // High inter-donor baseline variance (10..50), consistent +5 treatment shift!
              values: [10, 20, 30, 40, 50, 15, 25, 35, 45, 55],
            },
          ],
        },
      ],
    };

    const pairedRes = importSuiteHandoffToWorkspace(pairedPayload);
    expect(pairedRes.biologicalMode).toBe('paired_crossed');
    const colTbl = pairedRes.workspace.tables[0]!;
    expect(colTbl.kind).toBe('column');
    if (colTbl.kind === 'column') {
      expect(colTbl.matchedRows).toBe(true);
    }
    expect(pairedRes.workspace.analyses[0]!.spec).toMatchObject({
      kind: 'two_sample_test',
      method: 'paired_t',
    });
    expect(pairedRes.workspace.plots[0]!.palette).toBe('okabe_ito');

    // BondSmith XY NMR spectrum handoff
    const nmrPayload = {
      protocol: OSI_HANDOFF_V2_PROTOCOL,
      handoffId: 'handoff-bondsmith-nmr',
      sentAt: nowIso,
      sourceApp: 'BondSmith',
      studyTitle: '1H NMR Relaxation Curve',
      tables: [
        {
          id: 'nmr-t1',
          title: 'T1 Inversion Recovery',
          kind: 'xy' as const,
          xTitle: 'Delay',
          xUnits: 'ms',
          xScale: 'linear' as const,
          xValues: [10, 50, 100, 250, 500, 1000],
          yTitle: 'Intensity',
          rowTitles: ['10', '50', '100', '250', '500', '1000'],
          columns: [{ id: 'peak1', name: 'Peak 7.24 ppm', values: [-0.9, -0.5, -0.1, 0.4, 0.78, 0.96] }],
        },
      ],
    };
    const nmrRes = importSuiteHandoffToWorkspace(nmrPayload);
    expect(nmrRes.workspace.tables[0]!.kind).toBe('xy');
    if (nmrRes.workspace.tables[0]!.kind === 'xy') {
      expect(nmrRes.workspace.tables[0]!.xValues).toEqual([10, 50, 100, 250, 500, 1000]);
      expect(nmrRes.workspace.tables[0]!.xUnits).toBe('ms');
    }

    // Vault osi-handoff-v2 envelope builder accepts valid payload (UUIDv7 artifactId, cleanSha256, closed provenance) and rejects unknown payload contracts / absolute paths
    const env = buildOsiHandoffV2Envelope({
      handoffId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
      fromApp: 'sigcurve',
      toApp: 'figsmith',
      payloadContract: 'osi.panel.svg/1',
      mimeType: 'image/svg+xml',
      label: 'Figure 1 Panel A',
      artifactId: '0193f1a0-0000-7000-8000-000000000001',
      fileName: 'panel.svg',
      sizeBytes: 1234,
      rawSha256: 'c'.repeat(64),
      cleanSha256: 'c'.repeat(64),
      provenance: {
        sourceSha256: 'c'.repeat(64),
        rawInputSha256s: ['a'.repeat(64)],
      },
    });
    expect(env.schemaVersion).toBe('osi-handoff-v2');
    expect(() =>
      buildOsiHandoffV2Envelope({
        ...env,
        payloadContract: 'osi.unknown/99' as unknown as 'osi.panel.svg/1',
      }),
    ).toThrow();
    expect(() =>
      buildOsiHandoffV2Envelope({
        ...env,
        fileName: '/Users/alice/panel.svg',
      }),
    ).toThrow();
  });

  it('P0-SC-2: readPrismArchive extracts *-marked CSV exclusions and JSON exclusions into non-destructive exclusions and emits unimported sheet warnings', () => {
    const docJson = {
      formatVersion: '10.2',
      title: { string: 'Prism 10 Study' },
      sheets: {
        data: ['sheet-1'],
        info: ['info-1'],
        graphs: ['graph-1', 'graph-2'],
        analyses: ['an-1'],
        layouts: ['lay-1'],
      },
    };
    const sheetJson = {
      uid: 'sheet-1',
      title: { string: 'Cytokine Assay' },
      table: {
        '@class': 'OneWay',
        uid: 'tbl-1',
        dataFormat: 'OneWay',
        dataSets: ['ds-ctrl', 'ds-trt'],
      },
    };
    const dsCtrl = {
      uid: 'ds-ctrl',
      title: { string: 'Control' },
      excludedRows: [2],
    };
    const dsTrt = {
      uid: 'ds-trt',
      title: { string: 'Treated' },
    };
    // Native Prism 10 data.csv has no header row (titles live in data/sets/*.json);
    // Treated row 1 has Prism `*` exclusion marker (`*999.5`)
    const csv = ['10.1,20.2', '10.4,*999.5', '10.8,21.0', '10.2,20.7'].join('\n');

    const zipBytes = zipSync({
      'document.json': strToU8(JSON.stringify(docJson)),
      'data/sheets/sheet-1/sheet.json': strToU8(JSON.stringify(sheetJson)),
      'data/sets/ds-ctrl.json': strToU8(JSON.stringify(dsCtrl)),
      'data/sets/ds-trt.json': strToU8(JSON.stringify(dsTrt)),
      'data/tables/tbl-1/data.csv': strToU8(csv),
    });

    const parsed = readPrismArchive(zipBytes);
    expect(parsed.workspace.tables).toHaveLength(1);
    const tbl = parsed.workspace.tables[0]!;
    expect(tbl.kind).toBe('column');
    if (tbl.kind === 'column') {
      // Underlying numeric values preserved!
      expect(tbl.columns[0]!.values[2]).toBe(10.8);
      expect(tbl.columns[1]!.values[1]).toBe(999.5);
    }

    // Both exclusions (JSON excludedRows: [2] on Control AND CSV `*999.5` on Treated row 1) recorded non-destructively!
    expect(tbl.exclusions.length).toBeGreaterThanOrEqual(2);
    expect(tbl.exclusions.every((e) => e.reason === 'prism_excluded' && e.active)).toBe(true);
    expect(
      tbl.exclusions.some((e) => e.cellRef.columnId === tbl.columns[0]!.id && e.cellRef.rowIndex === 2),
    ).toBe(true);
    expect(
      tbl.exclusions.some((e) => e.cellRef.columnId === tbl.columns[1]!.id && e.cellRef.rowIndex === 1),
    ).toBe(true);

    // Explicit warnings for unimported Prism 10 sheet categories (info, graphs, analyses, layouts)
    const joinedWarnings = parsed.warnings.join(' | ').toLowerCase();
    expect(joinedWarnings).toContain('info');
    expect(joinedWarnings).toContain('graph');
    expect(joinedWarnings).toContain('analys');
    expect(joinedWarnings).toContain('layout');
  });

  it('P0-SC-7: validates xScale for log-concentration 4PL, isolates 0 vehicle controls, rejects double-log10, and emits concentration_scale_warning', () => {
    const linearXy: XYTable = {
      id: 'xy-lin',
      name: 'Linear nM',
      kind: 'xy',
      xFormat: 'numbers',
      xScale: 'linear',
      xUnits: 'nM',
      xValues: [0, 0.1, 1, 10, 100, 1000],
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: [{ id: 's1', name: 'Drug', subcolumns: [[100, 98, 92, 55, 14, 3]] }],
      exclusions: [],
    };

    // Explicit linear scale rejected for log_inhibitor_4pl
    const checkLin = validateLogConcentrationX({
      equationId: 'log_inhibitor_4pl',
      xValues: linearXy.xValues,
      xScale: linearXy.xScale,
      xUnits: linearXy.xUnits,
      xTitle: linearXy.xTitle,
    });
    expect(checkLin.ok).toBe(false);

    // prepareLogConcentrationSeries cleanly isolates 0 vehicle control and transforms positive concentrations
    const prep = prepareLogConcentrationSeries(linearXy.xValues, linearXy.series[0]!.subcolumns[0]!, {
      xScale: 'linear',
      xUnits: 'nM',
    });
    expect(prep.vehicleControls).toEqual([{ rowIndex: 0, y: 100 }]);
    expect(prep.logX).toHaveLength(5);
    expect(prep.logX[0]).toBeCloseTo(-1, 6);
    expect(prep.logX[4]).toBeCloseTo(3, 6);

    // Double-log10 rejected by prepareLogConcentrationSeries & applyTransformStep
    expect(() =>
      prepareLogConcentrationSeries(prep.logX, prep.y, { xScale: 'log10', autoLogTransform: true }),
    ).toThrow(/double|already.*log10/i);

    const logTable = applyTransformStep(linearXy, { id: 's1', kind: 'log10', target: 'x' }) as XYTable;
    expect(logTable.xScale).toBe('log10');
    expect(logTable.xValues[0]).toBeNull(); // vehicle 0 isolated cleanly
    expect(logTable.metadata?.xLog10Applied).toBe(true);
    expect(logTable.metadata?.zeroVehicleControlsIsolated).toBe(1);
    expect(() => applyTransformStep(logTable, { id: 's2', kind: 'log10', target: 'x' })).toThrow(
      /double|already.*log10/i,
    );

    // Unmarked large positive linear concentrations emit `concentration_scale_warning` guardrail
    const unmarkedLinear: XYTable = {
      ...linearXy,
      id: 'xy-unmarked',
      xScale: undefined,
      xValues: [0.01, 0.1, 1, 10, 100, 1000, 10000],
      series: [{ id: 's1', name: 'Drug', subcolumns: [[100, 99, 92, 60, 20, 5, 1]] }],
    };
    const ws = {
      schemaVersion: '1.0.0' as const,
      id: 'ws-warn',
      name: 'Warn Study',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      tables: [unmarkedLinear],
      transforms: [],
      analyses: [
        {
          id: 'an-1',
          name: '4PL',
          sourceId: 'xy-unmarked',
          enabled: true,
          spec: { kind: 'nonlinear_regression' as const, equationId: 'log_inhibitor_4pl' as const },
        },
      ],
      plots: [],
      layouts: [],
      provenance: [],
    };
    const evalOut = evaluateWorkspace(ws);
    const guardrails = evaluateGuardrails({
      workspace: ws,
      resolvedTables: evalOut.resolvedTables,
      results: evalOut.snapshot.results,
    });
    expect(guardrails.some((g) => g.code === 'concentration_scale_warning')).toBe(true);
  });
});
