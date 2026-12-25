import { describe, expect, it } from 'vitest';
import { deflateSync, strToU8 } from 'fflate';
import { evaluateWorkspace } from '@sigcurve/stat-core';
import { createEmptyWorkspace, parseWorkspace } from '@sigcurve/stat-core/schema';
import {
  BIOSUITE_BROADCAST_CHANNEL,
  MAX_HANDOFF_ENCODED_BYTES,
  SUITE_HANDOFF_PROTOCOL,
  SuiteHandoffPayloadSchema,
  decodeSuiteHandoffHash,
  encodeSuiteHandoffHash,
  getWorkspaceHandoffMeta,
  importSuiteHandoffToWorkspace,
  safeDecodeSuiteHandoffHash,
  type SuiteHandoffPayload,
} from '../src/index.js';

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function makeFlowCytoSuperPlotPayload(
  overrides: Partial<SuiteHandoffPayload> = {},
): SuiteHandoffPayload {
  const rowTitles = [
    'D1_Ctrl_1.fcs',
    'D1_Ctrl_2.fcs',
    'D2_Ctrl_1.fcs',
    'D2_Ctrl_2.fcs',
    'D3_Ctrl_1.fcs',
    'D3_Ctrl_2.fcs',
    'D1_Stim_1.fcs',
    'D1_Stim_2.fcs',
    'D2_Stim_1.fcs',
    'D2_Stim_2.fcs',
    'D3_Stim_1.fcs',
    'D3_Stim_2.fcs',
  ];
  return {
    protocol: SUITE_HANDOFF_PROTOCOL,
    sourceApp: 'FlowCyto',
    sourceVersion: '0.3.0',
    handoffId: 'fc-study-tcell-01',
    sentAt: '2026-12-18T15:00:00.000Z',
    studyTitle: 'PBMC T-Cell Activation Panel',
    metricChannel: 'CD69-PE',
    tables: [
      {
        id: 'pct-parent',
        title: '% Parent Frequencies',
        yTitle: '% of Parent',
        yUnits: '%',
        kind: 'column',
        rowTitles,
        columns: [
          {
            id: 'cd4-cd69',
            name: 'CD4+ CD69+ T cells',
            values: [12.1, 13.4, 15.0, 14.2, 10.8, 11.5, 48.2, 51.0, 54.6, 52.3, 44.1, 46.8],
          },
          {
            id: 'cd8-cd69',
            name: 'CD8+ CD69+ T cells',
            values: [8.2, 9.1, 10.4, 9.8, 7.6, 8.3, 39.0, 41.2, 43.5, 42.0, 35.8, 37.2],
          },
        ],
      },
      {
        id: 'mfi-cd69',
        title: 'CD69 Median Fluorescence Intensity',
        yTitle: 'MFI (CD69-PE)',
        yUnits: 'AU',
        kind: 'column',
        rowTitles,
        columns: [
          {
            id: 'cd4-cd69',
            name: 'CD4+ CD69+ T cells',
            values: [820, 860, 910, 880, 790, 815, 4120, 4350, 4680, 4510, 3920, 4050],
          },
        ],
      },
    ],
    conditionAssignments: [
      { sampleName: 'D1_Ctrl_1.fcs', condition: 'Control', donor: 'Mouse 1' },
      { sampleName: 'D1_Ctrl_2.fcs', condition: 'Control', donor: 'Mouse 1' },
      { sampleName: 'D2_Ctrl_1.fcs', condition: 'Control', donor: 'Mouse 2' },
      { sampleName: 'D2_Ctrl_2.fcs', condition: 'Control', donor: 'Mouse 2' },
      { sampleName: 'D3_Ctrl_1.fcs', condition: 'Control', donor: 'Mouse 3' },
      { sampleName: 'D3_Ctrl_2.fcs', condition: 'Control', donor: 'Mouse 3' },
      { sampleName: 'D1_Stim_1.fcs', condition: 'Stimulated', donor: 'Mouse 4' },
      { sampleName: 'D1_Stim_2.fcs', condition: 'Stimulated', donor: 'Mouse 4' },
      { sampleName: 'D2_Stim_1.fcs', condition: 'Stimulated', donor: 'Mouse 5' },
      { sampleName: 'D2_Stim_2.fcs', condition: 'Stimulated', donor: 'Mouse 5' },
      { sampleName: 'D3_Stim_1.fcs', condition: 'Stimulated', donor: 'Mouse 6' },
      { sampleName: 'D3_Stim_2.fcs', condition: 'Stimulated', donor: 'Mouse 6' },
    ],
    ...overrides,
  };
}

describe('sigcurve-handoff-v1 codec & schema', () => {
  it('exports protocol constants and enforces strict Zod caps', () => {
    expect(SUITE_HANDOFF_PROTOCOL).toBe('sigcurve-handoff-v1');
    expect(BIOSUITE_BROADCAST_CHANNEL).toBe('biosuite-handoff-v1');

    const valid = makeFlowCytoSuperPlotPayload();
    expect(SuiteHandoffPayloadSchema.safeParse(valid).success).toBe(true);

    // Reject unknown top-level keys (strict schema)
    expect(
      SuiteHandoffPayloadSchema.safeParse({ ...valid, injected: 'evil' }).success,
    ).toBe(false);

    // Reject > 24 tables
    const tooManyTables = {
      ...valid,
      tables: Array.from({ length: 25 }, (_, i) => ({
        ...valid.tables[0]!,
        id: `tbl-${i}`,
      })),
    };
    expect(SuiteHandoffPayloadSchema.safeParse(tooManyTables).success).toBe(false);

    // Reject > 256 columns
    const tooManyCols = {
      ...valid,
      tables: [
        {
          ...valid.tables[0]!,
          columns: Array.from({ length: 257 }, (_, i) => ({
            id: `c-${i}`,
            name: `Col ${i}`,
            values: [1],
          })),
        },
      ],
    };
    expect(SuiteHandoffPayloadSchema.safeParse(tooManyCols).success).toBe(false);

    // Reject > 5000 rows
    const tooManyRows = {
      ...valid,
      tables: [
        {
          ...valid.tables[0]!,
          rowTitles: Array.from({ length: 5001 }, (_, i) => `R${i}`),
          columns: [{ id: 'c1', name: 'Col 1', values: [1] }],
        },
      ],
    };
    expect(SuiteHandoffPayloadSchema.safeParse(tooManyRows).success).toBe(false);

    // Reject non-finite values
    const withNaN = {
      ...valid,
      tables: [
        {
          ...valid.tables[0]!,
          columns: [{ id: 'c1', name: 'Col 1', values: [Number.NaN] }],
        },
      ],
    };
    expect(SuiteHandoffPayloadSchema.safeParse(withNaN).success).toBe(false);
  });

  it('roundtrips deflate + base64url hash tokens across raw, #handoff=, ?handoff=, and full URLs', () => {
    const payload = makeFlowCytoSuperPlotPayload();
    const token = encodeSuiteHandoffHash(payload);
    expect(token.startsWith('z1.')).toBe(true);
    expect(token).toMatch(/^z1\.[A-Za-z0-9\-_]+$/);

    expect(decodeSuiteHandoffHash(token)).toEqual(payload);
    expect(decodeSuiteHandoffHash(`#handoff=${token}`)).toEqual(payload);
    expect(decodeSuiteHandoffHash(`?handoff=${token}`)).toEqual(payload);
    expect(decodeSuiteHandoffHash(`https://sigcurve.app/?foo=bar#handoff=${token}`)).toEqual(
      payload,
    );
    expect(decodeSuiteHandoffHash(`https://sigcurve.app/?handoff=${token}`)).toEqual(payload);

    const safe = safeDecodeSuiteHandoffHash(`#handoff=${token}`);
    expect(safe.ok).toBe(true);
    if (safe.ok) {
      expect(safe.payload.handoffId).toBe(payload.handoffId);
    }
  });

  it('blocks deflate bombs (>50x compression ratio), oversized encoded tokens, and invalid encodings', () => {
    // 1. Deflate bomb: 200 KB of repeated ASCII zeros compresses to ~250 bytes (~800x ratio!)
    const bombRaw = strToU8('0'.repeat(200_000));
    const bombCompressed = deflateSync(bombRaw, { level: 9 });
    expect(bombCompressed.byteLength).toBeLessThan(1000);
    const bombToken = `z1.${toBase64Url(bombCompressed)}`;
    expect(() => decodeSuiteHandoffHash(bombToken)).toThrow(/compression ratio/i);

    const safeBomb = safeDecodeSuiteHandoffHash(bombToken);
    expect(safeBomb.ok).toBe(false);

    // 2. Oversized encoded token (> 128 KB)
    const oversizedToken = `z1.${'A'.repeat(MAX_HANDOFF_ENCODED_BYTES + 100)}`;
    expect(() => decodeSuiteHandoffHash(oversizedToken)).toThrow(/exceeds/i);

    // 3. Wrong prefix / malformed base64url / empty
    expect(() => decodeSuiteHandoffHash('v2.abc')).toThrow();
    expect(() => decodeSuiteHandoffHash('z1.***not-b64***')).toThrow();
    expect(() => decodeSuiteHandoffHash('')).toThrow();
  });
});

describe('importSuiteHandoffToWorkspace — Smart Biological Modes', () => {
  it('builds NestedTable + SuperPlot + Nested REML for ALL population columns and secondary MFI tables without pseudoreplication', () => {
    const payload = makeFlowCytoSuperPlotPayload();
    const res = importSuiteHandoffToWorkspace(payload);

    expect(res.mode).toBe('created');
    expect(res.biologicalMode).toBe('superplot');
    expect(res.handoffId).toBe('fc-study-tcell-01');
    expect(res.sourceApp).toBe('FlowCyto');

    // Strictly schema-valid workspace preserving ALL 3 population columns (CD4+ %, CD8+ %, CD4+ MFI)
    const parsedWs = parseWorkspace(res.workspace);
    expect(parsedWs.tables).toHaveLength(3);
    expect(parsedWs.plots).toHaveLength(3);
    expect(parsedWs.analyses).toHaveLength(3);

    // Primary table (% Parent — CD4+) -> NestedTable + SuperPlot + nested_model
    const primaryTable = parsedWs.tables[0]!;
    expect(primaryTable.kind).toBe('nested');
    if (primaryTable.kind === 'nested') {
      expect(primaryTable.groups).toHaveLength(2);
      expect(primaryTable.groups[0]!.name).toBe('Control');
      expect(primaryTable.groups[0]!.replicates).toHaveLength(3);
      expect(primaryTable.groups[0]!.replicates[0]!.batchId).toBe('Mouse 1');
      expect(primaryTable.groups[0]!.replicates[0]!.values).toEqual([12.1, 13.4]);
    }
    expect(parsedWs.plots[0]!.kind).toBe('superplot');
    expect(parsedWs.plots[0]!.representation).toBe('superplot');
    expect(parsedWs.analyses[0]!.spec.kind).toBe('nested_model');

    // Secondary population column (% Parent — CD8+) preserved as NestedTable + nested_model
    expect(parsedWs.tables[1]!.kind).toBe('nested');
    expect(parsedWs.tables[1]!.name).toContain('CD8+');
    expect(parsedWs.analyses[1]!.spec.kind).toBe('nested_model');

    // Secondary table (MFI) -> NestedTable + SuperPlot + nested_model (NEVER pseudoreplicated Welch's t-test!)
    const mfiTable = parsedWs.tables[2]!;
    expect(mfiTable.kind).toBe('nested');
    if (mfiTable.kind === 'nested') {
      expect(mfiTable.groups.map((g) => g.name)).toEqual(['Control', 'Stimulated']);
      expect(mfiTable.groups[0]!.replicates).toHaveLength(3);
      expect(mfiTable.groups[1]!.replicates).toHaveLength(3);
    }
    expect(parsedWs.plots[2]!.kind).toBe('superplot');
    expect(parsedWs.plots[2]!.representation).toBe('superplot');
    expect(parsedWs.analyses[2]!.spec.kind).toBe('nested_model');

    // Multi-panel Nature 2-col (183 mm) layout includes all 3 plots
    expect(parsedWs.layouts).toHaveLength(1);
    expect(parsedWs.layouts[0]!.journalPreset).toBe('nature-2col');
    expect(parsedWs.layouts[0]!.widthMm).toBe(183);
    expect(parsedWs.layouts[0]!.panels).toHaveLength(3);
    expect(parsedWs.layouts[0]!.panels[0]!.plotId).toBe(parsedWs.plots[0]!.id);
    expect(parsedWs.layouts[0]!.panels[1]!.plotId).toBe(parsedWs.plots[1]!.id);
    expect(parsedWs.layouts[0]!.panels[2]!.plotId).toBe(parsedWs.plots[2]!.id);

    // Evaluates cleanly through @sigcurve/stat-core DAG
    const evaluated = evaluateWorkspace(parsedWs);
    expect(evaluated.errors).toEqual({});
    const nestedResult = evaluated.snapshot.results[parsedWs.analyses[0]!.id];
    expect(nestedResult?.kind).toBe('nested_model');
    if (nestedResult?.kind === 'nested_model') {
      expect(Number.isFinite(nestedResult.fixedEffect.pValue)).toBe(true);
      expect(nestedResult.fixedEffect.pValue).toBeLessThan(0.01);
    }
    const mfiResult = evaluated.snapshot.results[parsedWs.analyses[2]!.id];
    expect(mfiResult?.kind).toBe('nested_model');
    if (mfiResult?.kind === 'nested_model') {
      expect(Number.isFinite(mfiResult.fixedEffect.pValue)).toBe(true);
      expect(mfiResult.fixedEffect.pValue).toBeLessThan(0.01);
    }

    // Handoff metadata extraction works both via metadata and note fallback
    const meta = getWorkspaceHandoffMeta(parsedWs);
    expect(meta).toMatchObject({
      protocol: SUITE_HANDOFF_PROTOCOL,
      handoffId: 'fc-study-tcell-01',
      sourceApp: 'FlowCyto',
      sourceVersion: '0.3.0',
      lastSyncedAt: '2026-12-18T15:00:00.000Z',
      mode: 'superplot',
    });
    const withoutMetadata = { ...parsedWs, metadata: undefined };
    expect(getWorkspaceHandoffMeta(withoutMetadata)?.handoffId).toBe('fc-study-tcell-01');
    expect(getWorkspaceHandoffMeta(createEmptyWorkspace())).toBeNull();
  });

  it('pivots by condition into ColumnTables with Welch t-test (2 conditions) or 1-way ANOVA + Tukey (3+ conditions)', () => {
    const payload3Cond: SuiteHandoffPayload = {
      protocol: SUITE_HANDOFF_PROTOCOL,
      sourceApp: 'FlowCyto',
      handoffId: 'fc-dose-3cond',
      sentAt: '2026-12-18T15:05:00.000Z',
      studyTitle: 'Cytokine Dose Escalation',
      tables: [
        {
          id: 'ifng-pct',
          title: 'IFN-γ+ % Parent',
          yTitle: '% IFN-γ+',
          yUnits: '%',
          kind: 'column',
          rowTitles: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9'],
          columns: [
            {
              id: 'cd8',
              name: 'CD8+ T',
              values: [5.1, 6.2, 5.8, 22.4, 24.1, 23.0, 48.5, 51.2, 49.7],
            },
          ],
        },
      ],
      conditionAssignments: [
        { sampleName: 'S1', condition: 'Vehicle' },
        { sampleName: 'S2', condition: 'Vehicle' },
        { sampleName: 'S3', condition: 'Vehicle' },
        { sampleName: 'S4', condition: 'Low Dose' },
        { sampleName: 'S5', condition: 'Low Dose' },
        { sampleName: 'S6', condition: 'Low Dose' },
        { sampleName: 'S7', condition: 'High Dose' },
        { sampleName: 'S8', condition: 'High Dose' },
        { sampleName: 'S9', condition: 'High Dose' },
      ],
    };

    const res = importSuiteHandoffToWorkspace(payload3Cond);
    expect(res.biologicalMode).toBe('condition_grouped');
    const ws = parseWorkspace(res.workspace);
    expect(ws.tables[0]!.kind).toBe('column');
    if (ws.tables[0]!.kind === 'column') {
      expect(ws.tables[0]!.columns.map((c) => c.name)).toEqual([
        'Vehicle',
        'Low Dose',
        'High Dose',
      ]);
    }
    expect(ws.plots[0]!.representation).toBe('points_mean_sd');
    expect(ws.analyses[0]!.spec.kind).toBe('one_way_anova');
    if (ws.analyses[0]!.spec.kind === 'one_way_anova') {
      expect(ws.analyses[0]!.spec.postHoc?.method).toBe('tukey');
    }

    const evaluated = evaluateWorkspace(ws);
    expect(evaluated.errors).toEqual({});
    const anovaRes = evaluated.snapshot.results[ws.analyses[0]!.id];
    expect(anovaRes?.kind).toBe('one_way_anova');
    if (anovaRes?.kind === 'one_way_anova') {
      expect(anovaRes.omnibus.pValue).toBeLessThan(0.0001);
      expect(anovaRes.postHoc?.comparisons.length).toBe(3);
    }

    // Also test 2 conditions without donor -> Welch's t-test
    const payload2Cond: SuiteHandoffPayload = {
      ...payload3Cond,
      handoffId: 'fc-dose-2cond',
      tables: [
        {
          ...payload3Cond.tables[0]!,
          rowTitles: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'],
          columns: [{ id: 'cd8', name: 'CD8+ T', values: [5.1, 6.2, 5.8, 22.4, 24.1, 23.0] }],
        },
      ],
      conditionAssignments: payload3Cond.conditionAssignments!.slice(0, 6),
    };
    const res2 = importSuiteHandoffToWorkspace(payload2Cond);
    expect(res2.biologicalMode).toBe('condition_grouped');
    expect(res2.workspace.analyses[0]!.spec.kind).toBe('two_sample_test');
    if (res2.workspace.analyses[0]!.spec.kind === 'two_sample_test') {
      expect(res2.workspace.analyses[0]!.spec.method).toBe('welch_t');
    }
  });

  it('imports direct populations with clean column ID deduplication when no conditionAssignments are present', () => {
    const directPayload: SuiteHandoffPayload = {
      protocol: SUITE_HANDOFF_PROTOCOL,
      sourceApp: 'FlowCyto',
      handoffId: 'fc-direct-01',
      sentAt: '2026-12-18T15:10:00.000Z',
      studyTitle: 'Immunophenotyping Direct Export',
      tables: [
        {
          id: 'populations',
          title: 'Gated Populations',
          yTitle: '% of Lymphocytes',
          yUnits: '%',
          kind: 'column',
          rowTitles: ['Tube_1.fcs', 'Tube_2.fcs', 'Tube_3.fcs'],
          columns: [
            { id: 'pop', name: 'CD4+ T', values: [42.0, 44.1, 41.5] },
            { id: 'pop', name: 'CD8+ T', values: [25.2, 26.8, 24.9] },
            { id: 'pop', name: 'CD19+ B', values: [12.1, 11.4, 13.0] },
          ],
        },
      ],
    };

    const res = importSuiteHandoffToWorkspace(directPayload);
    expect(res.biologicalMode).toBe('direct');
    const ws = parseWorkspace(res.workspace);
    expect(ws.tables[0]!.kind).toBe('column');
    if (ws.tables[0]!.kind === 'column') {
      const colIds = ws.tables[0]!.columns.map((c) => c.id);
      expect(new Set(colIds).size).toBe(3);
      expect(colIds).toEqual(['pop', 'pop-2', 'pop-3']);
      expect(ws.tables[0]!.rowTitles).toEqual(['Tube_1.fcs', 'Tube_2.fcs', 'Tube_3.fcs']);
    }
    expect(ws.plots[0]!.representation).toBe('points_mean_sd');
    expect(ws.analyses[0]!.spec.kind).toBe('one_way_anova');
    const evaluated = evaluateWorkspace(ws);
    expect(evaluated.errors).toEqual({});
    expect(evaluated.snapshot.results[ws.analyses[0]!.id]?.kind).toBe('one_way_anova');
  });

  it('performs in-place live re-sync preserving 100% of custom plot styles, palettes, axis ranges, brackets, annotations, and layouts', () => {
    const initialPayload = makeFlowCytoSuperPlotPayload();
    const initialRes = importSuiteHandoffToWorkspace(initialPayload);
    const customizedWs = structuredClone(initialRes.workspace);

    // User customizes plots & layout extensively
    customizedWs.plots[0]!.palette = 'nature_npg';
    customizedWs.plots[0]!.title = 'Custom Manuscript Panel A';
    customizedWs.plots[0]!.yAxis.min = 0;
    customizedWs.plots[0]!.yAxis.max = 100;
    customizedWs.plots[0]!.brackets.push({
      id: 'brk-manual-1',
      groupAId: 'grp-control',
      groupBId: 'grp-stimulated',
      labelMode: 'custom',
      customLabel: 'p < 0.001 (Nested REML)',
      visible: true,
      yMmOffset: 14,
    });
    customizedWs.plots[0]!.annotations.push({
      id: 'ann-1',
      kind: 'callout',
      text: 'n = 3 donors',
      xMm: 22,
      yMm: 12,
    });
    customizedWs.plots[1]!.palette = 'viridis';
    customizedWs.plots[1]!.yAxis.scale = 'log10';
    customizedWs.layouts[0]!.name = 'Figure 2 — Custom Editorial Layout';
    customizedWs.layouts[0]!.panels[0]!.xMm = 6;

    // FlowCyto user adjusts a gate and clicks "Send to SigCurve" again with same handoffId
    const updatedPayload = makeFlowCytoSuperPlotPayload({
      sentAt: '2026-12-18T15:25:00.000Z',
      tables: [
        {
          ...initialPayload.tables[0]!,
          columns: [
            {
              id: 'cd4-cd69',
              name: 'CD4+ CD69+ T cells',
              values: [14.0, 15.0, 16.0, 15.5, 12.0, 13.0, 68.0, 71.0, 74.0, 72.0, 65.0, 67.0],
            },
            initialPayload.tables[0]!.columns[1]!,
          ],
        },
        {
          ...initialPayload.tables[1]!,
          columns: [
            {
              id: 'cd4-cd69',
              name: 'CD4+ CD69+ T cells',
              values: [900, 920, 950, 940, 880, 910, 6200, 6400, 6800, 6600, 5900, 6100],
            },
          ],
        },
      ],
    });

    const synced = importSuiteHandoffToWorkspace(updatedPayload, customizedWs);
    expect(synced.mode).toBe('updated');
    expect(synced.handoffId).toBe(initialPayload.handoffId);

    const nextWs = parseWorkspace(synced.workspace);

    // 1. Data updated in place
    expect(nextWs.tables[0]!.kind).toBe('nested');
    if (nextWs.tables[0]!.kind === 'nested') {
      expect(nextWs.tables[0]!.groups[0]!.replicates[0]!.values).toEqual([14.0, 15.0]);
      expect(nextWs.tables[0]!.groups[1]!.replicates[0]!.values).toEqual([68.0, 71.0]);
    }
    expect(nextWs.tables[2]!.kind).toBe('nested');
    if (nextWs.tables[2]!.kind === 'nested') {
      expect(nextWs.tables[2]!.groups[1]!.replicates[0]!.values[0]).toBe(6200);
    }

    // 2. 100% of plot styles, palettes, axis ranges, manual brackets, annotations & layouts preserved!
    expect(nextWs.plots[0]!.palette).toBe('nature_npg');
    expect(nextWs.plots[0]!.title).toBe('Custom Manuscript Panel A');
    expect(nextWs.plots[0]!.yAxis.min).toBe(0);
    expect(nextWs.plots[0]!.yAxis.max).toBe(100);
    expect(nextWs.plots[0]!.brackets).toEqual(customizedWs.plots[0]!.brackets);
    expect(nextWs.plots[0]!.annotations).toEqual(customizedWs.plots[0]!.annotations);
    expect(nextWs.plots[1]!.palette).toBe('viridis');
    expect(nextWs.plots[1]!.yAxis.scale).toBe('log10');
    expect(nextWs.layouts[0]!.name).toBe('Figure 2 — Custom Editorial Layout');
    expect(nextWs.layouts[0]!.panels[0]!.xMm).toBe(6);

    // 3. Provenance & sync timestamp updated
    expect(getWorkspaceHandoffMeta(nextWs)?.lastSyncedAt).toBe('2026-12-18T15:25:00.000Z');
    expect(nextWs.provenance.at(-1)?.action).toBe('suite_handoff_sync');

    // 4. Different handoffId creates a fresh workspace instead of overwriting
    const otherPayload = makeFlowCytoSuperPlotPayload({ handoffId: 'fc-different-study' });
    const otherRes = importSuiteHandoffToWorkspace(otherPayload, customizedWs);
    expect(otherRes.mode).toBe('created');
    expect(otherRes.workspace.plots[0]!.palette).toBe('okabe_ito');
  });
});
