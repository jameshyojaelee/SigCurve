import { afterEach, describe, expect, it, vi } from 'vitest';
import { OSI_HANDOFF_V2_PROTOCOL, OSI_TABLE_V1_CONTRACT } from '@sigcurve/stat-data';
import { previewImportFile, tryParseSuiteHandoffJson } from '../src/store/importers';
import { createOsiHandoff, type OsiHostContext } from '../src/store/desktopBridge';

const origWindow = (globalThis as Record<string, unknown>).window;

afterEach(() => {
  if (origWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = origWindow;
  }
});

describe('Loop 11 Web Importers & OSI v2 Desktop Bridge Hardening (P0-SC-11-2)', () => {
  it('accepts osi-handoff-v2 payloads from FlowCyto and pStash in tryParseSuiteHandoffJson and previewImportFile', () => {
    const flowcytoV2 = {
      protocol: OSI_HANDOFF_V2_PROTOCOL,
      sourceApp: 'flowcyto',
      handoffId: 'fc-v2-001',
      sentAt: '2026-12-25T12:00:00.000Z',
      studyTitle: 'FlowCyto v2 Crossed Panel',
      tables: [
        {
          id: 'pct-parent',
          title: '% Parent',
          yTitle: '% of Parent',
          yUnits: '%',
          kind: 'column',
          rowTitles: ['D1_Ctrl', 'D2_Ctrl', 'D1_Stim', 'D2_Stim'],
          columns: [{ id: 'cd4', name: 'CD4+', values: [22.1, 25.4, 48.2, 51.9] }],
        },
      ],
      conditionAssignments: [
        { sampleName: 'D1_Ctrl', condition: 'Control', donor: 'D1' },
        { sampleName: 'D2_Ctrl', condition: 'Control', donor: 'D2' },
        { sampleName: 'D1_Stim', condition: 'Stimulated', donor: 'D1' },
        { sampleName: 'D2_Stim', condition: 'Stimulated', donor: 'D2' },
      ],
    };

    const jsonText = JSON.stringify(flowcytoV2);
    const parsed = tryParseSuiteHandoffJson(jsonText);
    expect(parsed).not.toBeNull();
    expect(parsed!.protocol).toBe(OSI_HANDOFF_V2_PROTOCOL);
    expect(parsed!.handoffId).toBe('fc-v2-001');

    for (const fileName of ['flowcyto-v2.json', 'fc-v2-001.sigcurve.json', 'study.osi-handoff.json']) {
      const preview = previewImportFile(fileName, jsonText);
      expect(preview.detectedFormat).toBe('suite_handoff');
      expect(preview.handoffPayload?.protocol).toBe(OSI_HANDOFF_V2_PROTOCOL);
      expect(preview.tables).toHaveLength(1);
    }
  });

  it('natively ingests osi.table/1 JSON files (.table.json / .osi-table.json) via tryParseSuiteHandoffJson and previewImportFile', () => {
    const osiTableV1 = {
      schemaVersion: OSI_TABLE_V1_CONTRACT,
      sourceApp: 'flowcyto',
      studyTitle: 'Gated Populations Table',
      columns: [
        { name: 'sample_name', type: 'string' },
        { name: 'condition', type: 'string' },
        { name: 'unit_id', type: 'string' },
        { name: 'cd4_pct', type: 'number', unit: '%' },
      ],
      rows: [
        { sample_name: 'S1', condition: 'Vehicle', unit_id: 'D1', cd4_pct: 12.5 },
        { sample_name: 'S2', condition: 'Vehicle', unit_id: 'D2', cd4_pct: 14.0 },
        { sample_name: 'S3', condition: 'Treated', unit_id: 'D1', cd4_pct: 36.2 },
        { sample_name: 'S4', condition: 'Treated', unit_id: 'D2', cd4_pct: 39.8 },
      ],
    };

    const raw = JSON.stringify(osiTableV1);
    expect(tryParseSuiteHandoffJson(raw)?.sourceApp).toBe('flowcyto');

    for (const fileName of ['measurements.table.json', 'gated-populations.osi-table.json']) {
      const preview = previewImportFile(fileName, raw);
      expect(preview.detectedFormat).toBe('suite_handoff');
      expect(preview.tables).toHaveLength(1);
      const tbl = preview.tables[0]!;
      expect(tbl.kind).toBe('column');
      if (tbl.kind === 'column') {
        expect(tbl.matchedRows).toBe(true);
        expect(tbl.columns.map((c) => c.name)).toEqual(['Vehicle', 'Treated']);
      }
    }
  });

  it('promotes non-numeric donor/sample column 0 in CSV into rowTitles + matchedRows instead of a null-filled group column', () => {
    const csv = 'donor,Control,Treated\nDonor1,10.5,20.5\nDonor2,12,22\nDonor3,11,21\n';
    const preview = previewImportFile('measurements.csv', csv);
    expect(preview.detectedFormat).toBe('csv');
    expect(preview.tables).toHaveLength(1);
    const tbl = preview.tables[0]!;
    expect(tbl.kind).toBe('column');
    if (tbl.kind === 'column') {
      expect(tbl.rowTitles).toEqual(['Donor1', 'Donor2', 'Donor3']);
      expect(tbl.matchedRows).toBe(true);
      expect(tbl.columns.map((c) => c.name)).toEqual(['Control', 'Treated']);
      expect(tbl.columns[0]!.values).toEqual([10.5, 12, 11]);
      expect(tbl.columns[1]!.values).toEqual([20.5, 22, 21]);
    }
  });

  it('forwards top-level osi-handoff-v2 fields in createOsiHandoff instead of burying them in metadata', async () => {
    const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      return {
        schemaVersion: 'osi-handoff-v2',
        handoffId: 'ho-v2-1',
        fromStudio: 'sigcurve',
        toStudio: 'figsmith',
        mimeType: 'image/svg+xml',
        label: 'Figure 1',
        fileName: 'fig1.svg',
        filePath: 'Handoff/ho-v2-1/payload/fig1.svg',
        createdAtIso: '2026-12-25T12:00:00Z',
      };
    });

    const host: OsiHostContext = {
      schemaVersion: 1,
      hostVersion: '0.2.0',
      platform: 'macos',
      studioSlug: 'sigcurve',
      vaultRoot: 'OSI-Vault',
      safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      applePencilConnected: false,
      returnToHub: vi.fn(),
      openStudio: vi.fn(async () => {}),
    };

    (globalThis as Record<string, unknown>).window = {
      __TAURI__: { core: { invoke } },
      __OSI_HOST__: host,
    };

    await createOsiHandoff({
      fromStudio: 'sigcurve',
      toStudio: 'figsmith',
      mimeType: 'image/svg+xml',
      label: 'Figure 1',
      fileName: 'fig1.svg',
      bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      payloadContract: 'osi.panel.svg/1',
      sourceSha256: 'a'.repeat(64),
      rawInputSha256s: ['b'.repeat(64)],
      cleanSha256: 'c'.repeat(64),
      styleContract: { paletteId: 'okabe-ito', fontFloorPt: 7, journalPreset: 'nature-1col' },
      calibration: { status: 'refused', umPerPx: null },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.cmd).toBe('plugin:osi-platform|create_handoff');
    const sentInput = (calls[0]!.args as { input: Record<string, unknown> }).input;
    expect(sentInput.payloadContract).toBe('osi.panel.svg/1');
    expect(sentInput.sourceSha256).toBe('a'.repeat(64));
    expect(sentInput.rawInputSha256s).toEqual(['b'.repeat(64)]);
    expect(sentInput.cleanSha256).toBe('c'.repeat(64));
    expect(sentInput.styleContract).toEqual({
      paletteId: 'okabe-ito',
      fontFloorPt: 7,
      journalPreset: 'nature-1col',
    });
    expect(sentInput.calibration).toEqual({ status: 'refused', umPerPx: null });
  });
});
