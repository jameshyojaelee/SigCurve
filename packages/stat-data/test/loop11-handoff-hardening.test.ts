import { describe, expect, it } from 'vitest';
import { evaluateWorkspace, validateStudyDesignForInference } from '@sigcurve/stat-core';
import {
  OSI_HANDOFF_V2_PROTOCOL,
  OSI_TABLE_V1_CONTRACT,
  importSuiteHandoffToWorkspace,
  parseOsiTableV1ToSuiteHandoff,
  type SuiteHandoffPayload,
} from '../src/index.js';

describe('Loop 11 @sigcurve/stat-data Cross-Studio Handoff & Pseudoreplication Hardening', () => {
  it('P0-SC-11-3 & #90 P1-3: preserves crossed-donor pairing with tech reps, preserves all columns/MFI without pseudoreplication, and passes StudyDesign inference gate', () => {
    const rowTitles = [
      'D1_Veh_1.fcs',
      'D1_Veh_2.fcs',
      'D2_Veh_1.fcs',
      'D2_Veh_2.fcs',
      'D1_Drug_1.fcs',
      'D1_Drug_2.fcs',
      'D2_Drug_1.fcs',
      'D2_Drug_2.fcs',
    ];

    // 1. Crossed 2-donor × 2-condition × 2-tech-rep FlowCyto handoff WITHOUT explicit design
    const crossedNoDesign: SuiteHandoffPayload = {
      protocol: OSI_HANDOFF_V2_PROTOCOL,
      sourceApp: 'flowcyto',
      handoffId: 'fc-crossed-techrep-11',
      sentAt: '2026-12-25T12:00:00.000Z',
      studyTitle: 'Crossed Donor Multi-Pop FlowCyto Panel',
      tables: [
        {
          id: 'pct-parent',
          title: '% Parent',
          yTitle: '% of Parent',
          yUnits: '%',
          kind: 'column',
          rowTitles,
          columns: [
            { id: 'cd4', name: 'CD4+ T cells', values: [20, 22, 40, 42, 35, 37, 55, 57] },
            { id: 'cd8', name: 'CD8+ T cells', values: [15, 17, 25, 27, 28, 30, 38, 40] },
            { id: 'nk', name: 'NK cells', values: [8, 9, 12, 13, 10, 11, 14, 15] },
          ],
        },
        {
          id: 'cd69-mfi',
          title: 'CD69 MFI',
          yTitle: 'Median FI',
          yUnits: 'RFU',
          kind: 'column',
          rowTitles,
          columns: [
            { id: 'cd4', name: 'CD4+ T cells', values: [500, 520, 700, 720, 1800, 1840, 2100, 2140] },
            { id: 'cd8', name: 'CD8+ T cells', values: [400, 410, 600, 620, 1400, 1450, 1650, 1700] },
          ],
        },
      ],
      conditionAssignments: [
        { sampleName: 'D1_Veh_1.fcs', condition: 'Vehicle', donor: 'D1' },
        { sampleName: 'D1_Veh_2.fcs', condition: 'Vehicle', donor: 'D1' },
        { sampleName: 'D2_Veh_1.fcs', condition: 'Vehicle', donor: 'D2' },
        { sampleName: 'D2_Veh_2.fcs', condition: 'Vehicle', donor: 'D2' },
        { sampleName: 'D1_Drug_1.fcs', condition: 'Drug', donor: 'D1' },
        { sampleName: 'D1_Drug_2.fcs', condition: 'Drug', donor: 'D1' },
        { sampleName: 'D2_Drug_1.fcs', condition: 'Drug', donor: 'D2' },
        { sampleName: 'D2_Drug_2.fcs', condition: 'Drug', donor: 'D2' },
      ],
    };

    const resCrossed = importSuiteHandoffToWorkspace(crossedNoDesign);
    expect(resCrossed.biologicalMode).toBe('paired_crossed');
    // ALL 5 population columns (3 from % Parent + 2 from CD69 MFI) preserved!
    expect(resCrossed.workspace.tables).toHaveLength(5);
    expect(resCrossed.workspace.analyses).toHaveLength(5);

    for (let i = 0; i < 5; i++) {
      const tbl = resCrossed.workspace.tables[i]!;
      expect(tbl.kind).toBe('column');
      if (tbl.kind === 'column') {
        expect(tbl.matchedRows).toBe(true);
        expect(tbl.rowTitles).toEqual(['D1', 'D2']);
        expect(tbl.columns[0]!.values).toHaveLength(2);
        expect(tbl.columns[1]!.values).toHaveLength(2);
      }
      expect(tbl.metadata?.technicalReplicatesAggregated).toBe('true');
      expect(resCrossed.workspace.analyses[i]!.spec).toMatchObject({
        kind: 'two_sample_test',
        method: 'paired_t',
      });
    }
    // Verify technical replicates were averaged to biological-unit means (not pooled!)
    const cd4Tbl = resCrossed.workspace.tables[0]!;
    if (cd4Tbl.kind === 'column') {
      expect(cd4Tbl.columns[0]!.values).toEqual([21, 41]);
      expect(cd4Tbl.columns[1]!.values).toEqual([36, 56]);
    }
    expect(evaluateWorkspace(resCrossed.workspace).errors).toEqual({});

    // 2. #90 P1-3: Crossed donor with explicit user_confirmed StudyDesign & technicalRepOf
    // MUST NOT self-contradict with DESIGN_PSEUDOREPLICATION_REFUSED after unit-mean aggregation!
    const crossedWithDesign: SuiteHandoffPayload = {
      ...crossedNoDesign,
      design: {
        schemaVersion: 'design.v1',
        source: 'user_confirmed',
        experimentalUnit: 'donor',
        unitVsCondition: 'crossed',
        samples: [
          { sampleId: 'D1_Veh_1.fcs', unitId: 'D1', condition: 'Vehicle' },
          { sampleId: 'D1_Veh_2.fcs', unitId: 'D1', condition: 'Vehicle', technicalRepOf: 'D1_Veh_1.fcs' },
          { sampleId: 'D2_Veh_1.fcs', unitId: 'D2', condition: 'Vehicle' },
          { sampleId: 'D2_Veh_2.fcs', unitId: 'D2', condition: 'Vehicle', technicalRepOf: 'D2_Veh_1.fcs' },
          { sampleId: 'D1_Drug_1.fcs', unitId: 'D1', condition: 'Drug' },
          { sampleId: 'D1_Drug_2.fcs', unitId: 'D1', condition: 'Drug', technicalRepOf: 'D1_Drug_1.fcs' },
          { sampleId: 'D2_Drug_1.fcs', unitId: 'D2', condition: 'Drug' },
          { sampleId: 'D2_Drug_2.fcs', unitId: 'D2', condition: 'Drug', technicalRepOf: 'D2_Drug_1.fcs' },
        ],
      },
    };
    const resConfirmed = importSuiteHandoffToWorkspace(crossedWithDesign);
    const tbl0 = resConfirmed.workspace.tables[0]!;
    const an0 = resConfirmed.workspace.analyses[0]!;
    expect(tbl0.design).toBeDefined();
    const gateConfirmed = validateStudyDesignForInference(tbl0.design!, tbl0, an0.spec);
    expect(gateConfirmed.ok).toBe(true);
    expect(gateConfirmed.status).toBe('confirmed');

    // Filename-inferred design STILL fails closed with DESIGN_UNCONFIRMED!
    const resUnconfirmed = importSuiteHandoffToWorkspace({
      ...crossedWithDesign,
      design: { ...crossedWithDesign.design!, source: 'inferred_from_filename' },
    });
    const gateUnconfirmed = validateStudyDesignForInference(
      resUnconfirmed.workspace.tables[0]!.design!,
      resUnconfirmed.workspace.tables[0]!,
      resUnconfirmed.workspace.analyses[0]!.spec,
    );
    expect(gateUnconfirmed.ok).toBe(false);
    expect(gateUnconfirmed.code).toBe('DESIGN_UNCONFIRMED');

    // 3. Nested biological replicates (distinct mice per condition) -> superplot mode preserves ALL 5 columns
    // as NestedTables + nested_model (NEVER pooling secondary MFI into Welch's t-test!)
    const nestedSuperplot: SuiteHandoffPayload = {
      ...crossedNoDesign,
      handoffId: 'fc-nested-superplot-11',
      conditionAssignments: [
        { sampleName: 'D1_Veh_1.fcs', condition: 'Vehicle', donor: 'M1' },
        { sampleName: 'D1_Veh_2.fcs', condition: 'Vehicle', donor: 'M1' },
        { sampleName: 'D2_Veh_1.fcs', condition: 'Vehicle', donor: 'M2' },
        { sampleName: 'D2_Veh_2.fcs', condition: 'Vehicle', donor: 'M2' },
        { sampleName: 'D1_Drug_1.fcs', condition: 'Drug', donor: 'M3' },
        { sampleName: 'D1_Drug_2.fcs', condition: 'Drug', donor: 'M3' },
        { sampleName: 'D2_Drug_1.fcs', condition: 'Drug', donor: 'M4' },
        { sampleName: 'D2_Drug_2.fcs', condition: 'Drug', donor: 'M4' },
      ],
    };
    const resNested = importSuiteHandoffToWorkspace(nestedSuperplot);
    expect(resNested.biologicalMode).toBe('superplot');
    expect(resNested.workspace.tables).toHaveLength(5);
    for (let i = 0; i < 5; i++) {
      expect(resNested.workspace.tables[i]!.kind).toBe('nested');
      expect(resNested.workspace.analyses[i]!.spec.kind).toBe('nested_model');
      expect(resNested.workspace.plots[i]!.kind).toBe('superplot');
    }
    expect(evaluateWorkspace(resNested.workspace).errors).toEqual({});
  });

  it('P0-SC-11-2 & #90 P1-1: parseOsiTableV1ToSuiteHandoff natively ingests FlowCyto OsiTableV1Document, CLI wrappers, and generic osi.table/1 JSONs', () => {
    // 1. FlowCyto OsiTableV1Document with sigcurveTables + mismatched design sampleIds vs rowTitles
    const flowcytoOsiTable = {
      schemaVersion: OSI_TABLE_V1_CONTRACT,
      sourceApp: 'flowcyto',
      studyTitle: 'FlowCyto Gated Summary',
      experimentalUnit: 'donor',
      biologicalUnitCount: 2,
      sampleCount: 4,
      pseudoreplicationWarning: null,
      qcFilterApplied: true,
      design: {
        schemaVersion: 'design.v1',
        experimentalUnit: 'donor',
        unitVsCondition: 'crossed',
        source: 'user_confirmed',
        samples: [
          { sampleId: 's-1', unitId: 'Donor1', condition: 'Control' },
          { sampleId: 's-2', unitId: 'Donor2', condition: 'Control' },
          { sampleId: 's-3', unitId: 'Donor1', condition: 'Treated' },
          { sampleId: 's-4', unitId: 'Donor2', condition: 'Treated' },
        ],
      },
      columns: [
        { name: 'sample_id', type: 'string' },
        { name: 'sample_name', type: 'string' },
        { name: 'unit_id', type: 'string' },
        { name: 'condition', type: 'string' },
        { name: 'pct_parent', type: 'number', unit: '%' },
      ],
      rows: [
        { sampleId: 's-1', sampleName: 'Ctrl_D1.fcs', unitId: 'Donor1', condition: 'Control', gateId: 'g1', gateName: 'CD4+', pctParent: 41.2 },
        { sampleId: 's-2', sampleName: 'Ctrl_D2.fcs', unitId: 'Donor2', condition: 'Control', gateId: 'g1', gateName: 'CD4+', pctParent: 38.5 },
        { sampleId: 's-3', sampleName: 'Trt_D1.fcs', unitId: 'Donor1', condition: 'Treated', gateId: 'g1', gateName: 'CD4+', pctParent: 59.4 },
        { sampleId: 's-4', sampleName: 'Trt_D2.fcs', unitId: 'Donor2', condition: 'Treated', gateId: 'g1', gateName: 'CD4+', pctParent: 56.1 },
      ],
      sigcurveTables: [
        {
          id: 'fc-pct-parent',
          title: 'Populations - % Parent',
          yTitle: '% of Parent',
          yUnits: '%',
          kind: 'column',
          rowTitles: ['Ctrl_D1.fcs', 'Ctrl_D2.fcs', 'Trt_D1.fcs', 'Trt_D2.fcs'],
          columns: [{ id: 'pct-g1', name: 'CD4+', values: [41.2, 38.5, 59.4, 56.1] }],
        },
      ],
    };

    const parsedFc = parseOsiTableV1ToSuiteHandoff(flowcytoOsiTable);
    expect(parsedFc).not.toBeNull();
    expect(parsedFc!.protocol).toBe(OSI_HANDOFF_V2_PROTOCOL);
    expect(parsedFc!.sourceApp).toBe('flowcyto');
    const importedFc = importSuiteHandoffToWorkspace(parsedFc!);
    expect(importedFc.biologicalMode).toBe('paired_crossed');
    expect(importedFc.workspace.tables[0]!.kind).toBe('column');

    // 2. FlowCyto OsiTableV1Document WITHOUT sigcurveTables (reconstructs from tidy rows)
    const { sigcurveTables: _drop, ...tidyOnly } = flowcytoOsiTable;
    const parsedTidy = parseOsiTableV1ToSuiteHandoff(tidyOnly);
    expect(parsedTidy).not.toBeNull();
    expect(parsedTidy!.tables[0]!.columns[0]!.values).toEqual([41.2, 38.5, 59.4, 56.1]);

    // 3. Generic / Pixelogy osi.table/1 JSON
    const genericOsiTable = {
      schemaVersion: OSI_TABLE_V1_CONTRACT,
      sourceApp: 'pixelogy',
      studyTitle: 'Western Blot Normalized Density',
      columns: [
        { name: 'donor', type: 'string' },
        { name: 'condition', type: 'string' },
        { name: 'band_density', type: 'number', unit: 'AU' },
      ],
      rows: [
        { donor: 'D1', condition: 'Ctrl', band_density: 100 },
        { donor: 'D2', condition: 'Ctrl', band_density: 112 },
        { donor: 'D1', condition: 'Drug', band_density: 240 },
        { donor: 'D2', condition: 'Drug', band_density: 265 },
      ],
    };
    const parsedPix = parseOsiTableV1ToSuiteHandoff(genericOsiTable);
    expect(parsedPix).not.toBeNull();
    expect(parsedPix!.sourceApp).toBe('pixelogy');
    const importedPix = importSuiteHandoffToWorkspace(parsedPix!);
    expect(importedPix.biologicalMode).toBe('paired_crossed');

    // 4. CamelCase osi.table/1 (sampleId/unitId/technicalRepOf/qcPassed + numeric string IDs)
    // MUST preserve donor pairing, propagate metadata fields, and NEVER import IDs as numeric measurement columns!
    const camelCaseOsiTable = {
      schemaVersion: OSI_TABLE_V1_CONTRACT,
      sourceApp: 'flowcyto',
      studyTitle: 'CamelCase Paired Study',
      rows: [
        { sampleId: 'S1', unitId: 'D1', condition: 'Ctrl', batch: 'B1', timepoint: 'T0', signal: 10 },
        { sampleId: 'S2', unitId: 'D2', condition: 'Ctrl', batch: 'B1', timepoint: 'T0', signal: 12 },
        { sampleId: 'S3', unitId: 'D1', condition: 'Treated', batch: 'B1', timepoint: 'T1', signal: 20 },
        { sampleId: 'S4', unitId: 'D2', condition: 'Treated', batch: 'B1', timepoint: 'T1', signal: 24 },
      ],
    };
    const parsedCamel = parseOsiTableV1ToSuiteHandoff(camelCaseOsiTable)!;
    expect(parsedCamel.tables[0]!.rowTitles).toEqual(['S1', 'S2', 'S3', 'S4']);
    expect(parsedCamel.tables[0]!.columns.map((c) => c.name)).toEqual(['signal']);
    expect(parsedCamel.sampleMetadata).toHaveLength(4);
    expect(parsedCamel.sampleMetadata![0]).toMatchObject({
      sampleId: 'S1',
      unitId: 'D1',
      condition: 'Ctrl',
      batch: 'B1',
      timepoint: 'T0',
    });
    const importedCamel = importSuiteHandoffToWorkspace(parsedCamel);
    expect(importedCamel.biologicalMode).toBe('paired_crossed');
    expect(importedCamel.workspace.tables[0]!.kind).toBe('column');
    if (importedCamel.workspace.tables[0]!.kind === 'column') {
      expect(importedCamel.workspace.tables[0]!.matchedRows).toBe(true);
      expect(importedCamel.workspace.tables[0]!.rowTitles).toEqual(['D1', 'D2']);
    }
    expect(importedCamel.workspace.analyses[0]!.spec).toMatchObject({
      kind: 'two_sample_test',
      method: 'paired_t',
    });

    // Numeric string sampleId/unitId must NEVER be misclassified as numeric measurement columns
    const numericIdsCamel = {
      schemaVersion: OSI_TABLE_V1_CONTRACT,
      sourceApp: 'flowcyto',
      studyTitle: 'Numeric IDs CamelCase',
      rows: [
        { sampleId: '1', unitId: '101', condition: 'Ctrl', technicalRepOf: '1', qcPassed: true, signal: 10 },
        { sampleId: '2', unitId: '102', condition: 'Ctrl', qcPassed: true, signal: 12 },
        { sampleId: '3', unitId: '101', condition: 'Treated', qcPassed: true, signal: 20 },
        { sampleId: '4', unitId: '102', condition: 'Treated', qcPassed: true, signal: 24 },
      ],
    };
    const parsedNumIds = parseOsiTableV1ToSuiteHandoff(numericIdsCamel)!;
    expect(parsedNumIds.tables[0]!.columns.map((c) => c.name)).toEqual(['signal']);
    expect(parsedNumIds.sampleMetadata![0]).toMatchObject({
      sampleId: '1',
      unitId: '101',
      technicalRepOf: '1',
      qcPassed: true,
    });
    expect(importSuiteHandoffToWorkspace(parsedNumIds).biologicalMode).toBe('paired_crossed');
  });

  it('#90 P1-2 & P2-SC-11-8: pStash plasmid descriptors default to descriptive stats and live re-sync preserves osi-handoff-v2 protocol', () => {
    const pstashPayload: SuiteHandoffPayload = {
      protocol: OSI_HANDOFF_V2_PROTOCOL,
      sourceApp: 'pstash',
      handoffId: 'pstash-puc19-01',
      sentAt: '2026-12-25T12:10:00.000Z',
      studyTitle: 'pUC19 Plasmid Features',
      tables: [
        {
          id: 'features',
          title: 'Annotated Features',
          yTitle: 'Value',
          kind: 'column',
          rowTitles: ['AmpR', 'ori', 'lacZ'],
          columns: [
            { id: 'start', name: 'Start (bp)', values: [100, 1200, 2100] },
            { id: 'end', name: 'End (bp)', values: [960, 1800, 2600] },
            { id: 'len', name: 'Length (bp)', values: [860, 600, 500] },
            { id: 'strand', name: 'Strand', values: [1, 1, -1] },
          ],
        },
      ],
    };

    const created = importSuiteHandoffToWorkspace(pstashPayload);
    expect(created.biologicalMode).toBe('direct');
    // Must NOT auto-run one_way_anova + Tukey on plasmid coordinates!
    expect(created.workspace.analyses[0]!.spec.kind).toBe('descriptive');

    // P2-SC-11-8: Live re-sync preserves osi-handoff-v2 in provenance details
    const synced = importSuiteHandoffToWorkspace(
      { ...pstashPayload, sentAt: '2026-12-25T12:15:00.000Z' },
      created.workspace,
    );
    expect(synced.mode).toBe('updated');
    const syncProv = synced.workspace.provenance.at(-1);
    expect(syncProv?.action).toBe('suite_handoff_sync');
    expect(syncProv?.details?.protocol).toBe(OSI_HANDOFF_V2_PROTOCOL);
  });
});
