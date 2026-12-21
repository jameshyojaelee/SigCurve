import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  applyAllSafeIntegrityFixes,
  autoAnalyzeTable,
  canonicalJsonStringify,
  classifyProvenanceEntry,
  computeRawDataSha256,
  computeResultsDigests,
  createEmptyWorkspace,
  evaluateWorkspace,
  lockWorkspaceSnapshot,
  sha256Hex,
  SIGCURVE_ENGINE_VERSION,
  SigCurveWorkspaceSchema,
  summarizeWorkspaceReproducibility,
  unlockWorkspaceSnapshot,
  verifyWorkspaceLock,
  type ColumnTable,
  type ProvenanceEntry,
  type SigCurveWorkspace,
  type XYTable,
} from '../src/index.js';

function makeSampleWorkspace(): SigCurveWorkspace {
  const ws = createEmptyWorkspace({ id: 'ws-repro-test', name: 'Repro Test Study' });
  const tbl: ColumnTable = {
    id: 'tbl-col',
    name: 'Treatment Response',
    kind: 'column',
    yTitle: 'Fold Change',
    columns: [
      { id: 'c1', name: 'Vehicle', values: [1.0, 1.1, 0.9, 1.05, 0.95] },
      { id: 'c2', name: 'Drug A', values: [2.4, 2.6, 2.3, 2.5, 2.7] },
    ],
    exclusions: [],
  };
  ws.tables.push(tbl);
  ws.analyses.push({
    id: 'an-ttest',
    name: 'Welch t-test',
    sourceId: tbl.id,
    enabled: true,
    spec: {
      kind: 'two_sample_test',
      method: 'welch_t',
      groupAId: 'c1',
      groupBId: 'c2',
      alpha: 0.05,
      tail: 'two_sided',
    },
  });
  return ws;
}

describe('Pure-TS FIPS 180-4 SHA-256 & Canonical JSON', () => {
  it('matches NIST FIPS 180-4 test vectors, block boundaries, and non-zero byteOffset subarrays', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );

    const payloads = [
      'a'.repeat(55),
      'a'.repeat(56),
      'a'.repeat(63),
      'a'.repeat(64),
      'a'.repeat(65),
      'a'.repeat(119),
      'a'.repeat(120),
      'a'.repeat(128),
      'IC50 = 1.23 µM · α = 0.05 · ΔΔCt — 日本語 🧪',
    ];
    for (const p of payloads) {
      const expected = crypto.createHash('sha256').update(p, 'utf8').digest('hex');
      expect(sha256Hex(p)).toBe(expected);
    }

    // Raw binary Uint8Array & non-zero byteOffset subarray slice
    const full = new Uint8Array(40);
    for (let i = 0; i < full.length; i++) full[i] = (i * 17) & 0xff;
    const sub = full.subarray(5, 25);
    expect(sha256Hex(sub)).toBe(crypto.createHash('sha256').update(sub).digest('hex'));
  });

  it('produces order-independent canonical JSON, handles sparse arrays & non-finite tags, and rejects non-plain/circular objects', () => {
    expect(canonicalJsonStringify({ b: 1, a: { d: -0, c: NaN, e: Infinity } })).toBe(
      canonicalJsonStringify({ a: { c: null, d: 0, e: null }, b: 1 }),
    );
    expect(canonicalJsonStringify({ x: -0 })).toBe('{"x":0}');

    // Sparse arrays serialize holes as null cleanly
    const sparse = new Array(3);
    sparse[1] = 42;
    expect(canonicalJsonStringify(sparse)).toBe('[null,42,null]');

    // Distinct non-finite tags prevent NaN / +Inf / -Inf / null collisions in result digests
    const tagged = canonicalJsonStringify(
      { a: NaN, b: Infinity, c: -Infinity, d: null },
      { preserveNonFiniteTags: true },
    );
    expect(tagged).toBe(
      '{"a":"__sigcurve_NaN__","b":"__sigcurve_PosInf__","c":"__sigcurve_NegInf__","d":null}',
    );

    // Non-plain objects are rejected instead of collapsing to {}
    expect(() => canonicalJsonStringify(new Date())).toThrow(/non-plain object/i);
    expect(() => canonicalJsonStringify(new Map())).toThrow(/non-plain object/i);

    const circular: Record<string, unknown> = { name: 'loop' };
    circular.self = circular;
    expect(() => canonicalJsonStringify(circular)).toThrow(/circular/i);
  });
});

describe('Defensive Monotonic-Severity AI vs. User Provenance Audit', () => {
  it('enforces monotonic severity (scope can never downgrade unknown/transform/exclusion/data actions)', () => {
    const safePatch: ProvenanceEntry = {
      id: 'p1',
      timestamp: '2026-01-01T00:00:00.000Z',
      actor: 'agent',
      action: 'apply_ai_patch',
      channel: 'ai-patch',
      summary: 'Styled plot & ran fit',
      details: { ops: ['set_palette', 'set_journal_preset', 'run_fit'] },
    };
    expect(classifyProvenanceEntry(safePatch)).toBe('analysis');

    // apply_safe_fixes can change statistical test -> classified as analysis, not styling
    expect(
      classifyProvenanceEntry({
        ...safePatch,
        id: 'p1b',
        details: { ops: ['apply_safe_fixes'] },
      }),
    ).toBe('analysis');

    expect(
      classifyProvenanceEntry({
        ...safePatch,
        id: 'p2',
        details: { ops: ['set_palette', 'set_title', 'toggle_brackets'] },
      }),
    ).toBe('styling');

    // Spoofing attempts with scope: 'styling' MUST NOT downgrade severity
    const spoofs: Array<[string, string]> = [
      ['update_cells', 'raw_data'],
      ['toggle_exclusion', 'exclusion'],
      ['apply_transform', 'transform'],
      ['mystery_action', 'unknown'],
      ['append_rows', 'raw_data'],
      ['guardrail:exclude_points', 'exclusion'],
      ['plot:edit_cells', 'raw_data'],
    ];
    for (const [action, expectedScope] of spoofs) {
      expect(
        classifyProvenanceEntry({
          id: `spoof-${action}`,
          timestamp: '2026-01-01T00:00:00.000Z',
          actor: 'agent',
          action,
          scope: 'styling',
          summary: 'Attempted downgrade',
        }),
      ).toBe(expectedScope);
    }

    // Word-boundary check: cosmetic names containing "col" or "row" must NOT false-trigger raw_data
    expect(
      classifyProvenanceEntry({
        id: 'p-color',
        timestamp: '2026-01-01T00:00:00.000Z',
        actor: 'user',
        action: 'plot:update_color',
        summary: 'Updated color',
      }),
    ).toBe('styling');
    expect(
      classifyProvenanceEntry({
        id: 'p-arrow',
        timestamp: '2026-01-01T00:00:00.000Z',
        actor: 'user',
        action: 'plot:set_arrow',
        summary: 'Moved arrow annotation',
      }),
    ).toBe('styling');
  });

  it('tracks AI transforms separately and logs deterministic rule-based helpers as system (not agent)', () => {
    const ws = makeSampleWorkspace();

    // Deterministic rule-based autoAnalyzeTable & applyAllSafeIntegrityFixes must log actor: 'system'
    const autoRes = autoAnalyzeTable(ws, ws.tables[0]!.id);
    const afterAuto = autoRes.applyToWorkspace(ws);
    const autoSummary = summarizeWorkspaceReproducibility(afterAuto);
    expect(autoSummary.actorCounts.agent).toBe(0);
    expect(autoSummary.aiUnclassifiedActions).toHaveLength(0);

    const fixRes = applyAllSafeIntegrityFixes(afterAuto);
    const fixSummary = summarizeWorkspaceReproducibility(fixRes.workspace);
    expect(fixSummary.actorCounts.agent).toBe(0);
    expect(fixSummary.aiUnclassifiedActions).toHaveLength(0);

    // AI transform mutation (e.g. prune_rows) MUST be flagged in aiTransformMutations
    const wsWithAiTransform: SigCurveWorkspace = {
      ...ws,
      provenance: [
        ...ws.provenance,
        {
          id: 'prov-ai-tr',
          timestamp: '2026-01-01T00:00:05.000Z',
          actor: 'agent',
          action: 'apply_transform',
          channel: 'ai-mcp',
          summary: 'Pruned rows 2-4',
        },
      ],
    };
    const trSummary = summarizeWorkspaceReproducibility(wsWithAiTransform);
    expect(trSummary.aiTransformMutations).toHaveLength(1);
    expect(trSummary.aiSafeActions).toHaveLength(0);
    expect(trSummary.disclosureStatement).toContain('1 transform');
    expect(trSummary.disclosureStatement).toContain('unsigned');
    expect(trSummary.disclosureStatement).not.toContain('0 LLM-generated numbers');
  });
});

describe('Cross-Version Study Snapshot Lock, Cross-Engine Tolerance & Tamper Detection', () => {
  it('distinguishes unlocked, verified, verified_numeric, data_modified, analysis_modified, results_drifted, invalid_lock, and provenance deletion', () => {
    const ws = makeSampleWorkspace();

    // 1. Unlocked
    expect(verifyWorkspaceLock(ws).status).toBe('unlocked');

    // 2. Lock snapshot (does NOT embed stale computedSnapshot)
    const locked = lockWorkspaceSnapshot(ws, { note: 'Nature submission v1' });
    expect(locked.workspace.computedSnapshot).toBeUndefined();
    expect(locked.verification.status).toBe('verified');
    expect(locked.verification.provenanceIntact).toBe(true);
    expect(locked.lock.engineVersion).toBe(SIGCURVE_ENGINE_VERSION);
    expect(locked.lock.transformsSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(locked.lock.analysisSpecsSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(locked.lock.numericSummaries?.['an-ttest']).toBeDefined();

    // Validates cleanly under strict Zod schema roundtrip
    const reparsed = SigCurveWorkspaceSchema.parse(JSON.parse(JSON.stringify(locked.workspace)));
    expect(verifyWorkspaceLock(reparsed).status).toBe('verified');

    // 3. Cosmetic edit (renaming table or adding inactive exclusion) does NOT falsely trigger data_modified
    const cosmeticWs: SigCurveWorkspace = JSON.parse(JSON.stringify(locked.workspace));
    cosmeticWs.tables[0]!.name = 'Renamed Display Title';
    cosmeticWs.tables[0]!.exclusions.push({
      id: 'ex-inactive',
      cellRef: { columnId: 'c1', subcolumnIndex: 0, rowIndex: 0 },
      active: false,
      source: 'manual',
      reason: 'Restored',
      timestamp: '2026-01-01T00:00:00.000Z',
    });
    expect(verifyWorkspaceLock(cosmeticWs).status).toBe('verified');

    // 4. Modify raw cell -> data_modified
    const dataModWs: SigCurveWorkspace = JSON.parse(JSON.stringify(locked.workspace));
    (dataModWs.tables[0] as ColumnTable).columns[1]!.values[0] = 9.9;
    const afterDataChange = verifyWorkspaceLock(dataModWs);
    expect(afterDataChange.status).toBe('data_modified');
    expect(afterDataChange.dataMatches).toBe(false);
    expect(afterDataChange.driftedAnalysisIds).toContain('an-ttest');

    // 5. Modify analysis spec (welch_t -> student_t) -> analysis_modified (NOT fake engine drift!)
    const specModWs: SigCurveWorkspace = JSON.parse(JSON.stringify(locked.workspace));
    if (specModWs.analyses[0]!.spec.kind === 'two_sample_test') {
      specModWs.analyses[0]!.spec.method = 'student_t';
    }
    const afterSpecChange = verifyWorkspaceLock(specModWs);
    expect(afterSpecChange.status).toBe('analysis_modified');
    expect(afterSpecChange.dataMatches).toBe(true);
    expect(afterSpecChange.specsMatch).toBe(false);

    // 6. Modify transform (add transform) -> analysis_modified
    const tfModWs: SigCurveWorkspace = JSON.parse(JSON.stringify(locked.workspace));
    tfModWs.transforms.push({
      id: 'tr-log',
      name: 'Log10',
      sourceId: 'tbl-col',
      enabled: true,
      steps: [{ id: 's1', kind: 'log10', target: 'y' }],
    });
    expect(verifyWorkspaceLock(tfModWs).status).toBe('analysis_modified');

    // 7. Cross-JS-engine tiny ULP hash difference with matching numericSummaries -> verified_numeric
    const crossEngineWs: SigCurveWorkspace = JSON.parse(JSON.stringify(locked.workspace));
    crossEngineWs.reproducibilityLock = {
      ...crossEngineWs.reproducibilityLock!,
      resultsSha256: '1'.repeat(64),
      analysisDigests: { 'an-ttest': '1'.repeat(64) },
    };
    const crossVer = verifyWorkspaceLock(crossEngineWs);
    expect(crossVer.status).toBe('verified_numeric');
    expect(crossVer.numericEquivalent).toBe(true);

    // 8. Genuine numerical drift exceeding tolerance -> results_drifted
    const driftedWs: SigCurveWorkspace = JSON.parse(JSON.stringify(locked.workspace));
    driftedWs.reproducibilityLock = {
      ...driftedWs.reproducibilityLock!,
      engineVersion: '0.2.0',
      resultsSha256: '0'.repeat(64),
      analysisDigests: { 'an-ttest': '0'.repeat(64) },
      numericSummaries: {
        'an-ttest': {
          ...driftedWs.reproducibilityLock!.numericSummaries!['an-ttest']!,
          pValue: 0.42,
        },
      },
    };
    const afterEngineDrift = verifyWorkspaceLock(driftedWs);
    expect(afterEngineDrift.status).toBe('results_drifted');
    expect(afterEngineDrift.driftedAnalysisIds).toEqual(['an-ttest']);

    // 9. Internally inconsistent lock (top hash matches, per-analysis digest corrupted) -> invalid_lock
    const badLockWs: SigCurveWorkspace = JSON.parse(JSON.stringify(locked.workspace));
    badLockWs.reproducibilityLock = {
      ...badLockWs.reproducibilityLock!,
      analysisDigests: { 'an-ttest': 'f'.repeat(64) },
    };
    expect(verifyWorkspaceLock(badLockWs).status).toBe('invalid_lock');

    // 10. Deleting a pre-lock provenance entry sets provenanceIntact === false
    const strippedProvWs: SigCurveWorkspace = JSON.parse(JSON.stringify(locked.workspace));
    strippedProvWs.provenance = [];
    expect(verifyWorkspaceLock(strippedProvWs).provenanceIntact).toBe(false);

    // 11. Unlock -> unlocked
    const unlockedWs = unlockWorkspaceSnapshot(locked.workspace);
    expect(unlockedWs.reproducibilityLock).toBeUndefined();
    expect(verifyWorkspaceLock(unlockedWs).status).toBe('unlocked');

    // Verify digest stability
    const ev = evaluateWorkspace(ws);
    expect(computeRawDataSha256(ws)).toBe(locked.lock.rawDataSha256);
    expect(computeResultsDigests(ev.snapshot).resultsSha256).toBe(locked.lock.resultsSha256);
  });

  it('keeps global-fit sharedParameters order deterministic across sorted-key JSON serialization', () => {
    const ws = createEmptyWorkspace({ id: 'ws-global', name: 'Global 4PL' });
    const tbl: XYTable = {
      id: 'tbl-xy',
      name: 'Curves',
      kind: 'xy',
      xFormat: 'numbers',
      xValues: [-9, -8, -7, -6, -5, -4],
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: [
        { id: 's1', name: 'A', subcolumns: [[98, 92, 68, 28, 8, 3]] },
        { id: 's2', name: 'B', subcolumns: [[97, 84, 48, 16, 5, 2]] },
      ],
      exclusions: [],
    };
    ws.tables.push(tbl);
    ws.analyses.push({
      id: 'an-g4pl',
      name: 'Global 4PL',
      sourceId: tbl.id,
      enabled: true,
      spec: {
        kind: 'nonlinear_regression',
        equationId: 'log_inhibitor_4pl',
        // Deliberately non-alphabetical key order { Top, Bottom }
        constraints: {
          Top: { mode: 'shared' },
          Bottom: { mode: 'shared' },
        },
      },
    });
    const locked = lockWorkspaceSnapshot(ws);
    // Reorder constraint keys alphabetically (as serializeWorkspace does)
    const reloaded: SigCurveWorkspace = JSON.parse(JSON.stringify(locked.workspace));
    if (reloaded.analyses[0]!.spec.kind === 'nonlinear_regression') {
      reloaded.analyses[0]!.spec.constraints = {
        Bottom: { mode: 'shared' },
        Top: { mode: 'shared' },
      };
    }
    expect(verifyWorkspaceLock(reloaded).status).toBe('verified');
  });
});
