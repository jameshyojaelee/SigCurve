import { describe, expect, it } from 'vitest';
import {
  buildOsiHandoffV2Envelope,
  formatCsvField,
  importSuiteHandoffToWorkspace,
  rfc8785CanonicalJson,
  serializeCsvGrid,
} from '../src/index.js';

describe('Loop 9 @sigcurve/stat-data CSV Formula Hardening & OSI Handoff v2 Parity', () => {
  it('P2-SC2-1: neutralizeFormulas catches leading whitespace/control chars before =,+,-,@ while preserving signed numbers', () => {
    expect(formatCsvField(' =CMD()', { neutralizeFormulas: true })).toBe("' =CMD()");
    expect(formatCsvField('  \t@SUM(A1:A5)', { neutralizeFormulas: true })).toBe("'  \t@SUM(A1:A5)");
    expect(formatCsvField('\n=1+1', { neutralizeFormulas: true })).toBe('"\'\n=1+1"');
    expect(formatCsvField(' +1+1', { neutralizeFormulas: true })).toBe("' +1+1");
    expect(formatCsvField(' -2+3', { neutralizeFormulas: true })).toBe("' -2+3");

    // Strict signed numeric literals remain untouched
    expect(formatCsvField('-1.25', { neutralizeFormulas: true })).toBe('-1.25');
    expect(formatCsvField('+3.5e-2', { neutralizeFormulas: true })).toBe('+3.5e-2');

    const csv = serializeCsvGrid(['Sample', 'Note'], [['S1', ' =HYPERLINK("http://evil")']], {
      neutralizeFormulas: true,
    });
    expect(csv).toContain(',"\' =HYPERLINK');
  });

  it('P0-XS-5: rfc8785CanonicalJson & buildOsiHandoffV2Envelope enforce osi-core handoff.v2 schema parity', () => {
    expect(rfc8785CanonicalJson({ z: 1, a: -0, m: [true, null, 'ok'] })).toBe(
      '{"a":0,"m":[true,null,"ok"],"z":1}',
    );
    expect(() => rfc8785CanonicalJson({ bad: Number.NaN })).toThrow(TypeError);

    // Valid SVG envelope with empty label "", auto-generated UUIDv7 artifactId, cleanSha256, fontFloorPt >= 7
    const env = buildOsiHandoffV2Envelope({
      handoffId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
      fromApp: 'sigcurve',
      toApp: 'figsmith',
      payloadContract: 'osi.panel.svg/1',
      mimeType: 'image/svg+xml',
      label: '',
      fileName: 'panel.svg',
      sizeBytes: 512,
      rawSha256: 'a'.repeat(64),
      cleanSha256: 'b'.repeat(64),
      styleContract: { paletteId: 'okabe-ito', fontFloorPt: 7 },
      calibration: { status: 'refused', umPerPx: null },
      provenance: {
        sourceSha256: 'a'.repeat(64),
        rawInputSha256s: [],
      },
    });
    expect(env.artifactId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );

    // Reject missing cleanSha256 on SVG
    expect(() =>
      buildOsiHandoffV2Envelope({
        ...env,
        cleanSha256: undefined,
      }),
    ).toThrow(/cleanSha256/i);

    // Reject leading dot, colon, or uppercase ENVELOPE.JSON fileName
    for (const badName of ['.hidden.svg', 'C:panel.svg', 'ENVELOPE.JSON', 'HANDOFF.JSON']) {
      expect(() =>
        buildOsiHandoffV2Envelope({
          ...env,
          fileName: badName,
        }),
      ).toThrow();
    }

    // Reject fontFloorPt < 7
    expect(() =>
      buildOsiHandoffV2Envelope({
        ...env,
        styleContract: { paletteId: 'okabe-ito', fontFloorPt: 6 },
      }),
    ).toThrow();

    // Reject calibration.status="refused" with non-null umPerPx
    expect(() =>
      buildOsiHandoffV2Envelope({
        ...env,
        calibration: { status: 'refused', umPerPx: 0.5 },
      }),
    ).toThrow();

    // Reject forbidden provenance.appVersion and absolute/home-relative path tokens
    expect(() =>
      buildOsiHandoffV2Envelope({
        ...env,
        provenance: {
          sourceSha256: 'a'.repeat(64),
          rawInputSha256s: [],
          ...({ appVersion: '0.3.2' } as Record<string, unknown>),
        },
      }),
    ).toThrow();

    for (const leakedLabel of ['/Users/researcher/secret.svg', 'Exported from ~/OSI-Vault/a.svg', 'file:///tmp/a.svg']) {
      expect(() =>
        buildOsiHandoffV2Envelope({
          ...env,
          label: leakedLabel,
        }),
      ).toThrow(/path/i);
    }

    // Linear O(N) MIME validation resists ReDoS on repeated ';a=1' parameters + trailing control byte
    const t0 = performance.now();
    expect(() =>
      buildOsiHandoffV2Envelope({
        ...env,
        mimeType: 'text/plain' + ';a=1'.repeat(40) + '\u0001',
      }),
    ).toThrow(/mimeType/i);
    expect(performance.now() - t0).toBeLessThan(20);

    // Reject C1 control U+0085 & NFD in label, trailing dot/space & NFD in fileName,
    // calibration status="bound" with umPerPx=null, and status="refused" with umPerExportedPx
    expect(() => buildOsiHandoffV2Envelope({ ...env, label: 'Panel\u0085A' })).toThrow();
    expect(() => buildOsiHandoffV2Envelope({ ...env, label: 'Cafe\u0301' })).toThrow();
    for (const badFile of ['data.', 'panel.svg.', 'panel.svg ', ' panel.svg', 'cafe\u0301.svg']) {
      expect(() => buildOsiHandoffV2Envelope({ ...env, fileName: badFile })).toThrow();
    }
    expect(() =>
      buildOsiHandoffV2Envelope({
        ...env,
        calibration: { status: 'bound', umPerPx: null },
      }),
    ).toThrow(/umPerPx/i);
    expect(() =>
      buildOsiHandoffV2Envelope({
        ...env,
        calibration: { status: 'refused', umPerPx: null, umPerExportedPx: 0.5 },
      }),
    ).toThrow(/umPerExportedPx/i);
  });

  it('Cross-Studio Seam: importSuiteHandoffToWorkspace accepts Pixelogy/FlowCyto/pStash osi-handoff-v2 payloads with yUnits:null and technicalReplicateId', () => {
    const pixelogyHandoff = {
      protocol: 'osi-handoff-v2' as const,
      sourceApp: 'pixelogy',
      handoffId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      sentAt: '2026-12-25T10:00:00Z',
      studyTitle: 'Confocal Nuclear Intensity SuperPlot',
      payloadContract: 'osi.table/1' as const,
      tables: [
        {
          id: 'tbl-roi-summary',
          title: 'Nuclear GFP Intensity',
          yTitle: 'Mean Intensity',
          yUnits: null,
          kind: 'column' as const,
          rowTitles: ['FOV1', 'FOV2', 'FOV3', 'FOV4', 'FOV5', 'FOV6', 'FOV7', 'FOV8'],
          columns: [
            { id: 'gfp', name: 'Mean GFP', values: [110, 118, 125, 130, 240, 255, 260, 275] },
          ],
        },
      ],
      sampleMetadata: [
        { sampleId: 'FOV1', condition: 'Vehicle', biologicalReplicateId: 'Mouse1', technicalReplicateId: 'Tech1' },
        { sampleId: 'FOV2', condition: 'Vehicle', biologicalReplicateId: 'Mouse1', technicalReplicateId: 'Tech2' },
        { sampleId: 'FOV3', condition: 'Vehicle', biologicalReplicateId: 'Mouse2', technicalReplicateId: 'Tech1' },
        { sampleId: 'FOV4', condition: 'Vehicle', biologicalReplicateId: 'Mouse2', technicalReplicateId: 'Tech2' },
        { sampleId: 'FOV5', condition: 'Stimulated', biologicalReplicateId: 'Mouse3', technicalReplicateId: 'Tech1' },
        { sampleId: 'FOV6', condition: 'Stimulated', biologicalReplicateId: 'Mouse3', technicalReplicateId: 'Tech2' },
        { sampleId: 'FOV7', condition: 'Stimulated', biologicalReplicateId: 'Mouse4', technicalReplicateId: 'Tech1' },
        { sampleId: 'FOV8', condition: 'Stimulated', biologicalReplicateId: 'Mouse4', technicalReplicateId: 'Tech2' },
      ],
    };

    const imported = importSuiteHandoffToWorkspace(pixelogyHandoff);
    expect(imported.biologicalMode).toBe('superplot');
    expect(imported.workspace.tables[0]!.kind).toBe('nested');

    // When the same donors appear across both conditions (crossed design with technical replicates),
    // donor pairing MUST be preserved (`paired_crossed`, aggregated to biological-unit means).
    const crossedPixelogy = {
      ...pixelogyHandoff,
      handoffId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6e',
      sampleMetadata: [
        { sampleId: 'FOV1', condition: 'Vehicle', biologicalReplicateId: 'Donor1', technicalReplicateId: 'Tech1' },
        { sampleId: 'FOV2', condition: 'Vehicle', biologicalReplicateId: 'Donor1', technicalReplicateId: 'Tech2' },
        { sampleId: 'FOV3', condition: 'Vehicle', biologicalReplicateId: 'Donor2', technicalReplicateId: 'Tech1' },
        { sampleId: 'FOV4', condition: 'Vehicle', biologicalReplicateId: 'Donor2', technicalReplicateId: 'Tech2' },
        { sampleId: 'FOV5', condition: 'Stimulated', biologicalReplicateId: 'Donor1', technicalReplicateId: 'Tech1' },
        { sampleId: 'FOV6', condition: 'Stimulated', biologicalReplicateId: 'Donor1', technicalReplicateId: 'Tech2' },
        { sampleId: 'FOV7', condition: 'Stimulated', biologicalReplicateId: 'Donor2', technicalReplicateId: 'Tech1' },
        { sampleId: 'FOV8', condition: 'Stimulated', biologicalReplicateId: 'Donor2', technicalReplicateId: 'Tech2' },
      ],
    };
    const crossedImported = importSuiteHandoffToWorkspace(crossedPixelogy);
    expect(crossedImported.biologicalMode).toBe('paired_crossed');
    expect(crossedImported.workspace.tables[0]!.kind).toBe('column');
    if (crossedImported.workspace.tables[0]!.kind === 'column') {
      expect(crossedImported.workspace.tables[0]!.matchedRows).toBe(true);
    }
  });
});
