import { describe, expect, it } from 'vitest';
import { evaluateWorkspace } from '@sigcurve/stat-core';
import { parseWorkspace } from '@sigcurve/stat-core/schema';
import {
  assertLoopbackOsiUrl,
  canonicalJson,
  convertDoseResponseSyncV2ToDataset,
  convertSuperPlotSyncV2ToDataset,
  DEFAULT_OSI_MAX_AGE_MS,
  DEFAULT_OSI_MAX_FUTURE_SKEW_MS,
  fitAndBuildDoseResponseReplyEnvelopeV2,
  fitDoseResponse4plEc50V2,
  getWorkspaceHandoffMeta,
  importDoseResponseSyncV2ToWorkspace,
  importSuperPlotSyncV2ToWorkspace,
  importVerifiedOsiLiveV2EnvelopeToWorkspace,
  isLoopbackOsiUrl,
  OSI_LIVE_V2_APPS,
  OSI_LIVE_V2_PORTS,
  OSI_LIVE_V2_PROTOCOL,
  OsiLiveError,
  OsiReplayGuard,
  signOsiEnvelope,
  verifyOsiEnvelope,
  type DoseResponsePointV2,
  type SigCurveDoseResponseSyncV2,
  type SigCurveSuperPlotSyncV2,
} from '../src/index.js';

const TEST_SECRET = 'pixelogy-sigcurve-live-v2-hmac-secret-2027';
const TEST_SHA256 = 'a'.repeat(64);
const NOW_ISO = '2027-01-01T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

function makeSuperPlotPayload(
  overrides: Partial<SigCurveSuperPlotSyncV2> = {},
): SigCurveSuperPlotSyncV2 {
  // 2 conditions × 3 biological replicates × 4 objects = 24 objects
  const observations = [
    // Vehicle: Donor_1 (~10), Donor_2 (~12), Donor_3 (~11)
    { condition: 'Vehicle', biologicalReplicateId: 'Donor_1', objectId: 'cell-1', value: 9.8 },
    { condition: 'Vehicle', biologicalReplicateId: 'Donor_1', objectId: 'cell-2', value: 10.4 },
    { condition: 'Vehicle', biologicalReplicateId: 'Donor_1', objectId: 'cell-3', value: 10.1 },
    { condition: 'Vehicle', biologicalReplicateId: 'Donor_1', objectId: 'cell-4', value: 9.7 },
    { condition: 'Vehicle', biologicalReplicateId: 'Donor_2', objectId: 'cell-5', value: 11.9 },
    { condition: 'Vehicle', biologicalReplicateId: 'Donor_2', objectId: 'cell-6', value: 12.2 },
    { condition: 'Vehicle', biologicalReplicateId: 'Donor_2', objectId: 'cell-7', value: 12.5 },
    { condition: 'Vehicle', biologicalReplicateId: 'Donor_2', objectId: 'cell-8', value: 11.4 },
    { condition: 'Vehicle', biologicalReplicateId: 'Donor_3', objectId: 'cell-9', value: 10.8 },
    { condition: 'Vehicle', biologicalReplicateId: 'Donor_3', objectId: 'cell-10', value: 11.2 },
    { condition: 'Vehicle', biologicalReplicateId: 'Donor_3', objectId: 'cell-11', value: 11.1 },
    { condition: 'Vehicle', biologicalReplicateId: 'Donor_3', objectId: 'cell-12', value: 10.9 },
    // Treated: Donor_1 (~28), Donor_2 (~31), Donor_3 (~29)
    { condition: 'Treated', biologicalReplicateId: 'Donor_1', objectId: 'cell-13', value: 27.6 },
    { condition: 'Treated', biologicalReplicateId: 'Donor_1', objectId: 'cell-14', value: 28.4 },
    { condition: 'Treated', biologicalReplicateId: 'Donor_1', objectId: 'cell-15', value: 28.1 },
    { condition: 'Treated', biologicalReplicateId: 'Donor_1', objectId: 'cell-16', value: 27.9 },
    { condition: 'Treated', biologicalReplicateId: 'Donor_2', objectId: 'cell-17', value: 30.8 },
    { condition: 'Treated', biologicalReplicateId: 'Donor_2', objectId: 'cell-18', value: 31.3 },
    { condition: 'Treated', biologicalReplicateId: 'Donor_2', objectId: 'cell-19', value: 31.0 },
    { condition: 'Treated', biologicalReplicateId: 'Donor_2', objectId: 'cell-20', value: 30.9 },
    { condition: 'Treated', biologicalReplicateId: 'Donor_3', objectId: 'cell-21', value: 28.7 },
    { condition: 'Treated', biologicalReplicateId: 'Donor_3', objectId: 'cell-22', value: 29.4 },
    { condition: 'Treated', biologicalReplicateId: 'Donor_3', objectId: 'cell-23', value: 29.1 },
    { condition: 'Treated', biologicalReplicateId: 'Donor_3', objectId: 'cell-24', value: 28.8 },
  ];

  return {
    kind: 'sigcurve.superplot_sync.v2',
    studyId: 'px-study-mito-01',
    studyTitle: 'Mitochondrial Fragmentation Assay',
    metricName: 'Aspect Ratio',
    metricUnits: 'AU',
    sourceSha256: TEST_SHA256,
    observations,
    replicateSummaries: [
      { condition: 'Vehicle', biologicalReplicateId: 'Donor_1', nObjects: 4, mean: 10.0, median: 9.95, sd: 0.32 },
      { condition: 'Vehicle', biologicalReplicateId: 'Donor_2', nObjects: 4, mean: 12.0, median: 12.05, sd: 0.47 },
      { condition: 'Vehicle', biologicalReplicateId: 'Donor_3', nObjects: 4, mean: 11.0, median: 11.0, sd: 0.18 },
      { condition: 'Treated', biologicalReplicateId: 'Donor_1', nObjects: 4, mean: 28.0, median: 28.0, sd: 0.34 },
      { condition: 'Treated', biologicalReplicateId: 'Donor_2', nObjects: 4, mean: 31.0, median: 30.95, sd: 0.22 },
      { condition: 'Treated', biologicalReplicateId: 'Donor_3', nObjects: 4, mean: 29.0, median: 28.95, sd: 0.32 },
    ],
    nestedLme: {
      modelFormula: 'Aspect Ratio ~ condition + (1 | biologicalReplicateId)',
      fixedEffectCondition: 'Treated',
      referenceCondition: 'Vehicle',
      randomEffectGroup: 'biologicalReplicateId',
      estimate: 18.333333,
      stdError: 0.333333,
      df: 2,
      tStatistic: 55.0,
      pValue: 0.00033,
      multipleTestingMethod: 'BH',
      nBiologicalReplicates: 3,
      nTotalObjects: 24,
      icc: 0.91,
    },
    ...overrides,
  };
}

function makeCellPaintingDoseResponsePayload(
  overrides: Partial<SigCurveDoseResponseSyncV2> = {},
): SigCurveDoseResponseSyncV2 {
  // True 4PL Hill agonist model: Bottom = 0.8, Top = 12.5, EC50 = 0.5 uM, HillSlope = 1.6
  // True viability inhibitor model: Bottom = 5, Top = 100, IC50 = 10.0 uM, HillSlope = 1.8
  const trueBottom = 0.8;
  const trueTop = 12.5;
  const trueEc50 = 0.5;
  const trueHill = 1.6;
  const trueViabIc50 = 10.0;

  const concs = [0, 0.01, 0.05, 0.15, 0.5, 1.5, 5, 15, 50];
  const bioReps = ['Plate_1', 'Plate_2', 'Plate_3'];
  const repJitter = [-0.08, 0.0, 0.08];

  const points: DoseResponsePointV2[] = [];
  for (let ci = 0; ci < concs.length; ci += 1) {
    const c = concs[ci]!;
    const expectedDist =
      c === 0
        ? trueBottom
        : trueBottom + (trueTop - trueBottom) / (1 + Math.pow(trueEc50 / c, trueHill));
    const expectedViab =
      c === 0
        ? 100
        : 5 + 95 / (1 + Math.pow(c / trueViabIc50, 1.8));

    for (let ri = 0; ri < bioReps.length; ri += 1) {
      points.push({
        concentration: c,
        biologicalReplicateId: bioReps[ri]!,
        wellId: `${String.fromCharCode(65 + ri)}${ci + 1}`,
        phenotypicDistance: Math.max(0, Number((expectedDist + repJitter[ri]!).toFixed(4))),
        viabilityPct: Math.max(0, Math.min(100, Number((expectedViab + repJitter[ri]! * 5).toFixed(2)))),
        cellCount: Math.max(10, Math.round(expectedViab * 12)),
        qcPass: true,
      });
    }
  }

  // Add one QC-failed outlier well that MUST be excluded from the 4PL dataset & fit
  points.push({
    concentration: 0.01,
    biologicalReplicateId: 'Plate_1',
    wellId: 'H12',
    phenotypicDistance: 999.0,
    viabilityPct: 1.0,
    cellCount: 0,
    qcPass: false,
  });

  return {
    kind: 'sigcurve.dose_response_sync.v2',
    studyId: 'cp-jump-screen-09',
    compoundId: 'CMP-4421',
    compoundName: 'Nocodazole-Analog-9',
    concentrationUnit: 'uM',
    distanceMetric: 'mahalanobis',
    controlLabel: 'DMSO',
    sourceSha256: TEST_SHA256,
    points,
    ...overrides,
  };
}

describe('osi-live-v2 protocol constants, loopback enforcement, HMAC-SHA256 & replay cache', () => {
  it('matches Pixelogy canonical protocol constants and port mapping', () => {
    expect(OSI_LIVE_V2_PROTOCOL).toBe('osi-live-v2');
    expect(OSI_LIVE_V2_PORTS.sigcurve).toBe(47841);
    expect(OSI_LIVE_V2_PORTS.pixelogy).toBe(47851);
    expect(OSI_LIVE_V2_PORTS.flowcyto).toBe(47831);
    expect(OSI_LIVE_V2_APPS).toEqual([
      'pixelogy',
      'flowcyto',
      'pstash',
      'figsmith',
      'sigcurve',
      'openscienceinfra-ios',
    ]);
  });

  it('enforces strict loopback-only URL validation and rejects bypasses', () => {
    expect(isLoopbackOsiUrl('ws://127.0.0.1:47841')).toBe(true);
    expect(isLoopbackOsiUrl('ws://127.0.0.1:47851')).toBe(true);
    expect(isLoopbackOsiUrl('ws://localhost:47841/osi-live-v2')).toBe(true);
    expect(isLoopbackOsiUrl('ws://[::1]:47851')).toBe(true);
    expect(isLoopbackOsiUrl('https://127.0.0.1:47841')).toBe(true);

    const rejected = [
      '',
      'ws://192.168.1.50:47841',
      'ws://10.0.0.5:47851',
      'ws://0.0.0.0:47841',
      'ws://evil.example.com:47841',
      'ws://0177.0.0.1:47841',
      'ws://2130706433:47841',
      'ws://127.1:47841',
      'ws://localhost.:47841',
      'ws://[::ffff:127.0.0.1]:47841',
      'ws://user:pass@127.0.0.1:47841',
      'ws://127.0.0.1:0',
      'ws://127.0.0.1:70000',
      'file:///etc/passwd',
      'ftp://127.0.0.1:47841',
      'ws://127.0.0.1:47841\r\nX-Test: 1',
    ];
    for (const url of rejected) {
      expect(isLoopbackOsiUrl(url), `URL "${url}" must be rejected`).toBe(false);
      expect(() => assertLoopbackOsiUrl(url)).toThrow(OsiLiveError);
    }
  });

  it('produces deterministic RFC 8785 canonical JSON and verifies HMAC-SHA256 + replay cache', async () => {
    expect(canonicalJson({ z: 1, a: -0, nested: { b: true, a: [1, 2] } })).toBe(
      '{"a":0,"nested":{"a":[1,2],"b":true},"z":1}',
    );

    const payload = makeSuperPlotPayload();
    const signed = await signOsiEnvelope(
      {
        sourceApp: 'pixelogy',
        targetApp: 'sigcurve',
        payload,
        sentAtIso: NOW_ISO,
        nonce: 'test_nonce_0123456789_abcdef',
        envelopeId: 'osi_env_test_1',
      },
      TEST_SECRET,
    );

    expect(signed.protocol).toBe('osi-live-v2');
    expect(signed.hmacAlg).toBe('HMAC-SHA256');
    expect(signed.hmacSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(signed.messageType).toBe('sigcurve.superplot_sync.v2');

    const replayGuard = new OsiReplayGuard();

    // 1. Tampered payload fails HMAC and MUST NOT poison replay cache
    const tampered = {
      ...signed,
      payload: { ...signed.payload, studyTitle: 'Tampered Study Title' },
    };
    await expect(
      verifyOsiEnvelope(tampered, TEST_SECRET, {
        replayGuard,
        nowMs: NOW_MS,
        expectedSourceApp: 'pixelogy',
        expectedTargetApp: 'sigcurve',
        originUrl: 'ws://127.0.0.1:47851',
      }),
    ).rejects.toMatchObject({ code: 'OSI_INVALID_SIGNATURE' });
    expect(replayGuard.size).toBe(0);

    // 2. Valid envelope passes cleanly
    const verified = await verifyOsiEnvelope(signed, TEST_SECRET, {
      replayGuard,
      nowMs: NOW_MS,
      expectedSourceApp: 'pixelogy',
      expectedTargetApp: 'sigcurve',
      originUrl: 'ws://127.0.0.1:47851',
    });
    expect(verified.valid).toBe(true);
    expect(verified.envelope.envelopeId).toBe('osi_env_test_1');
    expect(replayGuard.size).toBe(1);

    // 3. Replaying exact same nonce is blocked
    await expect(
      verifyOsiEnvelope(signed, TEST_SECRET, {
        replayGuard,
        nowMs: NOW_MS + 1000,
        expectedTargetApp: 'sigcurve',
      }),
    ).rejects.toMatchObject({ code: 'OSI_REPLAY_DETECTED' });

    // 4. Expired & future timestamps rejected
    await expect(
      verifyOsiEnvelope(signed, TEST_SECRET, { nowMs: NOW_MS + DEFAULT_OSI_MAX_AGE_MS + 1000 }),
    ).rejects.toMatchObject({ code: 'OSI_EXPIRED_ENVELOPE' });

    await expect(
      verifyOsiEnvelope(signed, TEST_SECRET, {
        nowMs: NOW_MS - DEFAULT_OSI_MAX_FUTURE_SKEW_MS - 1000,
      }),
    ).rejects.toMatchObject({ code: 'OSI_FUTURE_TIMESTAMP' });

    // 5. Non-loopback origin, weak secret, app mismatch, and reflection rejected
    await expect(
      verifyOsiEnvelope(signed, TEST_SECRET, { nowMs: NOW_MS, originUrl: 'ws://evil.com:47851' }),
    ).rejects.toMatchObject({ code: 'OSI_NON_LOOPBACK_HOST' });

    await expect(
      verifyOsiEnvelope(signed, 'too-short', { nowMs: NOW_MS }),
    ).rejects.toMatchObject({ code: 'OSI_WEAK_SECRET' });

    await expect(
      verifyOsiEnvelope(signed, TEST_SECRET, { nowMs: NOW_MS, expectedTargetApp: 'flowcyto' }),
    ).rejects.toMatchObject({ code: 'OSI_APP_MISMATCH' });

    await expect(
      signOsiEnvelope(
        { sourceApp: 'pixelogy', targetApp: 'pixelogy', payload },
        TEST_SECRET,
      ),
    ).rejects.toMatchObject({ code: 'OSI_APP_MISMATCH' });
  });
});

describe('SigCurveSuperPlotSyncV2 hierarchical SuperPlot conversion & anti-pseudoreplication', () => {
  it('converts hierarchical observations into a NestedTable + SuperPlot preserving biologicalReplicateId and evaluates via Nested REML', async () => {
    const payload = makeSuperPlotPayload();
    const signed = await signOsiEnvelope(
      {
        sourceApp: 'pixelogy',
        targetApp: 'sigcurve',
        payload,
        sentAtIso: NOW_ISO,
      },
      TEST_SECRET,
    );

    const { envelope, result } = await importVerifiedOsiLiveV2EnvelopeToWorkspace(
      signed,
      TEST_SECRET,
      undefined,
      { nowMs: NOW_MS, originUrl: 'ws://127.0.0.1:47851' },
    );

    expect(envelope.sourceApp).toBe('pixelogy');
    expect(result.kind).toBe('sigcurve.superplot_sync.v2');
    expect(result.mode).toBe('created');
    if (result.kind !== 'sigcurve.superplot_sync.v2') return;

    const ws = parseWorkspace(result.workspace);
    expect(ws.tables).toHaveLength(1);
    expect(ws.plots).toHaveLength(1);
    expect(ws.analyses).toHaveLength(1);

    const nestedTbl = ws.tables[0]!;
    expect(nestedTbl.kind).toBe('nested');
    if (nestedTbl.kind === 'nested') {
      expect(nestedTbl.groups.map((g) => g.name)).toEqual(['Vehicle', 'Treated']);
      expect(nestedTbl.groups[0]!.replicates.map((r) => r.name)).toEqual([
        'Donor_1',
        'Donor_2',
        'Donor_3',
      ]);
      expect(nestedTbl.groups[0]!.replicates.map((r) => r.batchId)).toEqual([
        'Donor_1',
        'Donor_2',
        'Donor_3',
      ]);
      expect(nestedTbl.groups[0]!.replicates[0]!.values).toEqual([9.8, 10.4, 10.1, 9.7]);
      expect(nestedTbl.groups[1]!.replicates[2]!.values).toEqual([28.7, 29.4, 29.1, 28.8]);
    }

    expect(ws.plots[0]!.kind).toBe('superplot');
    expect(ws.plots[0]!.representation).toBe('superplot');
    expect(ws.analyses[0]!.spec.kind).toBe('nested_model');

    // Evaluates cleanly through @sigcurve/stat-core DAG
    const evaluated = evaluateWorkspace(ws);
    expect(evaluated.errors).toEqual({});
    const nestedRes = evaluated.snapshot.results[ws.analyses[0]!.id];
    expect(nestedRes?.kind).toBe('nested_model');
    if (nestedRes?.kind === 'nested_model') {
      expect(Number.isFinite(nestedRes.fixedEffect.pValue)).toBe(true);
      expect(nestedRes.fixedEffect.pValue).toBeLessThan(0.01);
    }

    // Metadata integrates cleanly with getWorkspaceHandoffMeta
    expect(getWorkspaceHandoffMeta(ws)).toMatchObject({
      protocol: 'osi-live-v2',
      handoffId: 'px-study-mito-01',
      sourceApp: 'pixelogy',
      mode: 'superplot',
    });

    // Live in-place re-sync preserves user plot customizations
    const customized = structuredClone(ws);
    customized.plots[0]!.palette = 'nature_npg';
    customized.plots[0]!.title = 'Figure 3A — Custom SuperPlot';
    const updatedPayload = makeSuperPlotPayload({
      observations: payload.observations.map((o) =>
        o.condition === 'Treated' ? { ...o, value: o.value + 5 } : o,
      ),
    });
    const resynced = importSuperPlotSyncV2ToWorkspace(updatedPayload, customized, {
      sourceApp: 'pixelogy',
      syncedAtIso: '2027-01-01T12:02:00.000Z',
    });
    expect(resynced.mode).toBe('updated');
    expect(resynced.workspace.plots[0]!.palette).toBe('nature_npg');
    expect(resynced.workspace.plots[0]!.title).toBe('Figure 3A — Custom SuperPlot');
    if (resynced.workspace.tables[0]!.kind === 'nested') {
      expect(resynced.workspace.tables[0]!.groups[1]!.replicates[0]!.values[0]).toBeCloseTo(32.6, 5);
    }
  });

  it('blocks pseudoreplication whenever any condition has fewer than 2 biological replicates', () => {
    const pseudorepPayload = makeSuperPlotPayload({
      observations: [
        // Only 1 biological replicate in Vehicle despite 4 objects!
        { condition: 'Vehicle', biologicalReplicateId: 'Donor_1', objectId: 'c1', value: 10.1 },
        { condition: 'Vehicle', biologicalReplicateId: 'Donor_1', objectId: 'c2', value: 10.3 },
        { condition: 'Vehicle', biologicalReplicateId: 'Donor_1', objectId: 'c3', value: 9.9 },
        { condition: 'Vehicle', biologicalReplicateId: 'Donor_1', objectId: 'c4', value: 10.0 },
        { condition: 'Treated', biologicalReplicateId: 'Donor_1', objectId: 'c5', value: 25.0 },
        { condition: 'Treated', biologicalReplicateId: 'Donor_2', objectId: 'c6', value: 26.0 },
      ],
    });

    expect(() => convertSuperPlotSyncV2ToDataset(pseudorepPayload)).toThrow(OsiLiveError);
    try {
      convertSuperPlotSyncV2ToDataset(pseudorepPayload);
    } catch (err) {
      expect(err).toBeInstanceOf(OsiLiveError);
      expect((err as OsiLiveError).code).toBe('OSI_PSEUDOREPLICATION_BLOCKED');
    }
  });
});

describe('SigCurveDoseResponseSyncV2 Cell Painting 4PL Hill EC50 round-trip', () => {
  it('converts Cell Painting concentration-response points to XYTable, fits 4PL EC50 + viability IC50, and signs a verified osi-live-v2 reply', async () => {
    const inboundPayload = makeCellPaintingDoseResponsePayload();
    const inboundEnvelope = await signOsiEnvelope(
      {
        sourceApp: 'pixelogy',
        targetApp: 'sigcurve',
        payload: inboundPayload,
        sentAtIso: NOW_ISO,
      },
      TEST_SECRET,
    );

    // 1. Verify inbound envelope from Pixelogy
    const verifiedInbound = await verifyOsiEnvelope(inboundEnvelope, TEST_SECRET, {
      nowMs: NOW_MS,
      expectedSourceApp: 'pixelogy',
      expectedTargetApp: 'sigcurve',
      originUrl: 'ws://127.0.0.1:47851',
    });
    expect(verifiedInbound.envelope.payload.kind).toBe('sigcurve.dose_response_sync.v2');

    // 2. Run SigCurve 4PL EC50 fit & build signed reply envelope back to Pixelogy
    const roundTrip = await fitAndBuildDoseResponseReplyEnvelopeV2(
      verifiedInbound.envelope.payload as SigCurveDoseResponseSyncV2,
      TEST_SECRET,
      { sentAtIso: '2027-01-01T12:00:05.000Z' },
    );

    expect(roundTrip.targetWsUrl).toBe('ws://127.0.0.1:47851');
    const { importResult, replyEnvelope } = roundTrip;
    expect(importResult.mode).toBe('created');
    expect(importResult.dataset.qcExcludedCount).toBe(1);
    expect(importResult.dataset.distinctConcentrations).toEqual([
      0, 0.01, 0.05, 0.15, 0.5, 1.5, 5, 15, 50,
    ]);
    expect(importResult.dataset.biologicalReplicateIds).toEqual(['Plate_1', 'Plate_2', 'Plate_3']);

    // Check 4PL Hill EC50 recovery against true generating parameters (EC50 = 0.5 uM, HillSlope = 1.6)
    const fit = importResult.fourPlFit;
    expect(fit.converged).toBe(true);
    expect(fit.ec50).toBeGreaterThan(0.42);
    expect(fit.ec50).toBeLessThan(0.58);
    expect(fit.hillSlope).toBeGreaterThan(1.3);
    expect(fit.hillSlope).toBeLessThan(1.9);
    expect(fit.bottom).toBeCloseTo(0.8, 1);
    expect(fit.top).toBeCloseTo(12.5, 1);
    expect(fit.rSquared).toBeGreaterThan(0.99);
    expect(fit.ec50Ci95).toBeDefined();
    if (fit.ec50Ci95) {
      expect(fit.ec50Ci95[0]).toBeGreaterThan(0);
      expect(fit.ec50Ci95[0]).toBeLessThan(fit.ec50);
      expect(fit.ec50Ci95[1]).toBeGreaterThan(fit.ec50);
    }

    // Check cytotoxicity detection & viability IC50 (~10 uM)
    expect(fit.cytotoxicityFlagged).toBe(true);
    expect(fit.viabilityIc50).toBeDefined();
    expect(fit.viabilityIc50!).toBeGreaterThan(8.0);
    expect(fit.viabilityIc50!).toBeLessThan(12.5);

    // Check SigCurve workspace validity & DAG evaluation
    const ws = parseWorkspace(importResult.workspace);
    expect(ws.tables).toHaveLength(1);
    expect(ws.tables[0]!.kind).toBe('xy');
    expect(ws.analyses).toHaveLength(2);
    expect(ws.plots).toHaveLength(2);
    expect(ws.layouts).toHaveLength(1);
    const evaluated = evaluateWorkspace(ws);
    expect(evaluated.errors).toEqual({});
    const nlRes = evaluated.snapshot.results[ws.analyses[0]!.id];
    expect(nlRes?.kind).toBe('nonlinear_regression');

    // 3. Verify outbound signed reply envelope as Pixelogy receiver
    const pixelogyReplayGuard = new OsiReplayGuard();
    const verifiedReply = await verifyOsiEnvelope(replyEnvelope, TEST_SECRET, {
      replayGuard: pixelogyReplayGuard,
      nowMs: Date.parse('2027-01-01T12:00:06.000Z'),
      expectedSourceApp: 'sigcurve',
      expectedTargetApp: 'pixelogy',
      originUrl: 'ws://127.0.0.1:47841',
    });
    expect(verifiedReply.valid).toBe(true);
    expect(verifiedReply.envelope.payload.kind).toBe('sigcurve.dose_response_sync.v2');
    if (verifiedReply.envelope.payload.kind === 'sigcurve.dose_response_sync.v2') {
      expect(verifiedReply.envelope.payload.fourPlFit).toEqual(fit);
    }

    // 4. Live re-sync updates XYTable in place without clobbering user plot styling
    const customizedWs = structuredClone(ws);
    customizedWs.plots[0]!.palette = 'viridis';
    const resynced = importDoseResponseSyncV2ToWorkspace(inboundPayload, customizedWs, {
      sourceApp: 'pixelogy',
      syncedAtIso: '2027-01-01T12:01:00.000Z',
    });
    expect(resynced.mode).toBe('updated');
    expect(resynced.workspace.plots[0]!.palette).toBe('viridis');
  });

  it('rejects dose-response payloads with fewer than 4 distinct QC-passed concentrations', () => {
    const sparse = makeCellPaintingDoseResponsePayload({
      points: [
        { concentration: 0, biologicalReplicateId: 'P1', phenotypicDistance: 0.5, viabilityPct: 100, cellCount: 1000, qcPass: true },
        { concentration: 0.1, biologicalReplicateId: 'P1', phenotypicDistance: 2.0, viabilityPct: 98, cellCount: 980, qcPass: true },
        { concentration: 1.0, biologicalReplicateId: 'P1', phenotypicDistance: 8.0, viabilityPct: 95, cellCount: 950, qcPass: true },
        { concentration: 10.0, biologicalReplicateId: 'P1', phenotypicDistance: 12.0, viabilityPct: 80, cellCount: 800, qcPass: false },
      ],
    });
    expect(() => convertDoseResponseSyncV2ToDataset(sparse)).toThrow(OsiLiveError);
    expect(() => fitDoseResponse4plEc50V2(sparse)).toThrow(OsiLiveError);
  });
});
