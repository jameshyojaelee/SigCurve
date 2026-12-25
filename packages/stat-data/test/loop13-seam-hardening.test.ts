import { describe, expect, it } from 'vitest';
import { evaluateWorkspace } from '@sigcurve/stat-core';
import {
  OSI_HANDOFF_V2_PROTOCOL,
  extractWorkspaceRawInputSha256s,
  importSuiteHandoffToWorkspace,
  type SuiteHandoffPayload,
} from '../src/index.js';

describe('Loop 13 @sigcurve/stat-data Cross-Studio Seam Hardening', () => {
  it('P0-1 (QC-failed & excluded samples): excludes qcPassed=false and role=excluded even when also listed in design.samples or conditionAssignments', () => {
    const payload: SuiteHandoffPayload = {
      protocol: OSI_HANDOFF_V2_PROTOCOL,
      sourceApp: 'flowcyto',
      handoffId: 'fc-qc-exclude-13',
      sentAt: '2026-12-25T13:00:00.000Z',
      studyTitle: 'FlowCyto QC Exclusion Test',
      tables: [
        {
          id: 'pct-parent',
          title: '% Parent',
          yTitle: '% of Parent',
          yUnits: '%',
          kind: 'column',
          rowTitles: [
            'D1_Ctrl.fcs',
            'D2_Ctrl.fcs',
            'D3_Ctrl_QcFail.fcs',
            'D4_Ctrl_Excluded.fcs',
            'D1_Trt.fcs',
            'D2_Trt.fcs',
            'D3_Trt.fcs',
            'D4_Trt.fcs',
          ],
          columns: [
            {
              id: 'cd4',
              name: 'CD4+ T cells',
              values: [20, 22, 999, 888, 40, 42, 44, 46],
            },
          ],
        },
      ],
      design: {
        schemaVersion: 'design.v1',
        source: 'user_confirmed',
        experimentalUnit: 'donor',
        unitVsCondition: 'crossed',
        samples: [
          { sampleId: 'D1_Ctrl.fcs', unitId: 'D1', condition: 'Control' },
          { sampleId: 'D2_Ctrl.fcs', unitId: 'D2', condition: 'Control' },
          // Present in design.samples without qcPassed field, but failed QC in sampleMetadata
          { sampleId: 'D3_Ctrl_QcFail.fcs', unitId: 'D3', condition: 'Control' },
          { sampleId: 'D4_Ctrl_Excluded.fcs', unitId: 'D4', condition: 'Control', role: 'excluded' },
          { sampleId: 'D1_Trt.fcs', unitId: 'D1', condition: 'Treated' },
          { sampleId: 'D2_Trt.fcs', unitId: 'D2', condition: 'Treated' },
          { sampleId: 'D3_Trt.fcs', unitId: 'D3', condition: 'Treated' },
          { sampleId: 'D4_Trt.fcs', unitId: 'D4', condition: 'Treated' },
        ],
      },
      sampleMetadata: [
        { sampleId: 'D1_Ctrl.fcs', unitId: 'D1', condition: 'Control', qcPassed: true },
        { sampleId: 'D2_Ctrl.fcs', unitId: 'D2', condition: 'Control', qcPassed: true },
        { sampleId: 'D3_Ctrl_QcFail.fcs', unitId: 'D3', condition: 'Control', qcPassed: false },
        { sampleId: 'D4_Ctrl_Excluded.fcs', unitId: 'D4', condition: 'Control', role: 'excluded' },
        { sampleId: 'D1_Trt.fcs', unitId: 'D1', condition: 'Treated', qcPassed: true },
        { sampleId: 'D2_Trt.fcs', unitId: 'D2', condition: 'Treated', qcPassed: true },
        { sampleId: 'D3_Trt.fcs', unitId: 'D3', condition: 'Treated', qcPassed: true },
        { sampleId: 'D4_Trt.fcs', unitId: 'D4', condition: 'Treated', qcPassed: true },
      ],
      // Redundant conditionAssignments trying to re-introduce the excluded samples
      conditionAssignments: [
        { sampleName: 'D1_Ctrl.fcs', condition: 'Control', donor: 'D1' },
        { sampleName: 'D2_Ctrl.fcs', condition: 'Control', donor: 'D2' },
        { sampleName: 'D3_Ctrl_QcFail.fcs', condition: 'Control', donor: 'D3' },
        { sampleName: 'D4_Ctrl_Excluded.fcs', condition: 'Control', donor: 'D4' },
        { sampleName: 'D1_Trt.fcs', condition: 'Treated', donor: 'D1' },
        { sampleName: 'D2_Trt.fcs', condition: 'Treated', donor: 'D2' },
        { sampleName: 'D3_Trt.fcs', condition: 'Treated', donor: 'D3' },
        { sampleName: 'D4_Trt.fcs', condition: 'Treated', donor: 'D4' },
      ],
    };

    const res = importSuiteHandoffToWorkspace(payload);
    expect(res.biologicalMode).toBe('paired_crossed');
    const tbl = res.workspace.tables[0]!;
    expect(tbl.kind).toBe('column');
    if (tbl.kind === 'column') {
      const ctrlCol = tbl.columns.find((c) => c.name === 'Control')!;
      // Neither 999 (qcPassed=false) nor 888 (role=excluded) may appear in Control values!
      expect(ctrlCol.values).not.toContain(999);
      expect(ctrlCol.values).not.toContain(888);
      expect(ctrlCol.values.filter((v) => v !== null)).toEqual([20, 22]);
    }
    expect(evaluateWorkspace(res.workspace).errors).toEqual({});
  });

  it('P0-2 (pStash / designEligible=false): keeps plasmid feature tables in direct/descriptive mode even with sampleMetadata', () => {
    const basePstash: SuiteHandoffPayload = {
      protocol: OSI_HANDOFF_V2_PROTOCOL,
      sourceApp: 'pstash',
      handoffId: 'pstash-design-ineligible-13',
      sentAt: '2026-12-25T13:05:00.000Z',
      studyTitle: 'pUC19 Annotated Features',
      designEligible: false,
      tables: [
        {
          id: 'features',
          title: 'Plasmid Features',
          yTitle: 'Value',
          kind: 'column',
          rowTitles: ['AmpR', 'ori', 'lacZ', 'MCS'],
          columns: [
            { id: 'start', name: 'Start (bp)', values: [100, 1200, 2100, 2650] },
            { id: 'end', name: 'End (bp)', values: [960, 1800, 2600, 2720] },
            { id: 'len', name: 'Length (bp)', values: [860, 600, 500, 70] },
          ],
        },
      ],
      sampleMetadata: [
        { sampleId: 'AmpR', unitId: 'pUC19', condition: 'resistance' },
        { sampleId: 'ori', unitId: 'pUC19', condition: 'replication' },
        { sampleId: 'lacZ', unitId: 'pUC19', condition: 'reporter' },
        { sampleId: 'MCS', unitId: 'pUC19', condition: 'reporter' },
      ],
    };

    const resExplicit = importSuiteHandoffToWorkspace(basePstash);
    expect(resExplicit.biologicalMode).toBe('direct');
    expect(resExplicit.workspace.tables[0]!.kind).toBe('column');
    expect(resExplicit.workspace.analyses[0]!.spec.kind).toBe('descriptive');

    // Even if designEligible is omitted on a pStash descriptor table, never infer nested REML
    const { designEligible: _omit, ...implicitPstash } = basePstash;
    const resImplicit = importSuiteHandoffToWorkspace(implicitPstash);
    expect(resImplicit.biologicalMode).toBe('direct');
    expect(resImplicit.workspace.tables[0]!.kind).toBe('column');
    expect(resImplicit.workspace.analyses[0]!.spec.kind).toBe('descriptive');

    // Even from a non-pStash app, designEligible: false forces direct mode
    const resOtherApp = importSuiteHandoffToWorkspace({
      ...basePstash,
      sourceApp: 'pixelogy',
      designEligible: false,
    });
    expect(resOtherApp.biologicalMode).toBe('direct');
    expect(resOtherApp.workspace.tables[0]!.kind).toBe('column');
  });

  it('P1-4 (3-studio provenance): preserves upstream rawInputSha256s + sourceSha256 on workspace metadata and extracts deduplicated lowercase digests', () => {
    const raw1 = 'a'.repeat(64);
    const raw2 = 'b'.repeat(64);
    const srcSha = 'c'.repeat(64);

    const payload: SuiteHandoffPayload = {
      protocol: OSI_HANDOFF_V2_PROTOCOL,
      sourceApp: 'flowcyto',
      handoffId: 'fc-3hop-prov-13',
      sentAt: '2026-12-25T13:10:00.000Z',
      studyTitle: '3-Studio Provenance Chain',
      provenance: {
        sourceSha256: srcSha,
        rawInputSha256s: [raw1, raw1, raw2],
      },
      tables: [
        {
          id: 't1',
          title: 'CD4+',
          yTitle: '%',
          kind: 'column',
          rowTitles: ['S1', 'S2', 'S3'],
          columns: [
            { id: 'c1', name: 'Ctrl', values: [10, 12, 11] },
            { id: 'c2', name: 'Drug', values: [22, 24, 23] },
          ],
        },
      ],
    };

    const { workspace } = importSuiteHandoffToWorkspace(payload);
    expect(workspace.metadata?.suiteHandoffSourceSha256).toBe(srcSha);
    expect(workspace.metadata?.suiteHandoffRawInputSha256s).toBe(`${raw1},${raw2}`);

    const extracted = extractWorkspaceRawInputSha256s(workspace.metadata);
    expect(extracted).toEqual([raw1, raw2, srcSha]);

    // Defensive normalization & filtering when reading raw workspace metadata directly
    expect(
      extractWorkspaceRawInputSha256s({
        suiteHandoffRawInputSha256s: `${'A'.repeat(64)}, ${raw1}, invalid-short, ${raw2}`,
        suiteHandoffSourceSha256: srcSha,
      }),
    ).toEqual([raw1, raw2, srcSha]);
  });
});
