import { describe, expect, it } from 'vitest';
import {
  applyTransformNode,
  applyTransformStep,
  computeRawDataSha256,
  createEmptyWorkspace,
  evaluateGuardrails,
  evaluateWorkspace,
  generateWorkspaceMethodsSection,
  getCellAnnotation,
  parseCensoredCellText,
  parsePrismNonNumericAnnotation,
  parseWorkspace,
  removeCellAnnotation,
  summarizeCellAnnotations,
  upsertCellAnnotation,
  type ColumnTable,
  type NestedTable,
  type PartsOfWholeTable,
  type TransformNode,
  type XYTable,
} from '../src/index.js';

const NOW = '2026-12-28T00:00:00.000Z';

describe('Censored & Non-Numeric Cell Annotations + Handle Censored Transform (stat-core)', () => {
  it('parses bounded and bound-less censored tokens cleanly while rejecting plain text', () => {
    expect(parseCensoredCellText('<3.2')).toEqual({
      rawText: '<3.2',
      kind: 'left_censored',
      operator: '<',
      limit: 3.2,
    });
    expect(parseCensoredCellText(' <= 0.05 ')).toEqual({
      rawText: '<= 0.05',
      kind: 'left_censored',
      operator: '<=',
      limit: 0.05,
    });
    expect(parseCensoredCellText('≤3,2')).toEqual({
      rawText: '≤3,2',
      kind: 'left_censored',
      operator: '<=',
      limit: 3.2,
    });
    expect(parseCensoredCellText('>100')).toEqual({
      rawText: '>100',
      kind: 'right_censored',
      operator: '>',
      limit: 100,
    });
    expect(parseCensoredCellText('≥ 1,234.5')).toEqual({
      rawText: '≥ 1,234.5',
      kind: 'right_censored',
      operator: '>=',
      limit: 1234.5,
    });
    expect(parseCensoredCellText('<1e-3')).toEqual({
      rawText: '<1e-3',
      kind: 'left_censored',
      operator: '<',
      limit: 0.001,
    });

    for (const tok of ['BLQ', 'bdl', 'ND', 'N.D.', '<LOD', '<LLOQ', 'Undetermined', 'OOR <']) {
      const parsed = parseCensoredCellText(tok);
      expect(parsed?.kind).toBe('left_censored');
      expect(parsed?.limit).toBeUndefined();
    }
    for (const tok of ['OVRFLW', 'ALQ', '>ULOQ', 'OOR >', 'TNTC', 'Saturated']) {
      const parsed = parseCensoredCellText(tok);
      expect(parsed?.kind).toBe('right_censored');
      expect(parsed?.limit).toBeUndefined();
    }

    // Plain numbers & unrecognized prose return null for parseCensoredCellText
    expect(parseCensoredCellText('3.2')).toBeNull();
    expect(parseCensoredCellText('contaminated')).toBeNull();
    expect(parseCensoredCellText('')).toBeNull();

    // Prism non-numeric helper preserves arbitrary lab text while ignoring IEEE NaN/Inf sentinels
    expect(parsePrismNonNumericAnnotation('contaminated')).toEqual({
      rawText: 'contaminated',
      kind: 'non_numeric',
    });
    expect(parsePrismNonNumericAnnotation('NaN')).toBeNull();
    expect(parsePrismNonNumericAnnotation('-Infinity')).toBeNull();
    expect(parsePrismNonNumericAnnotation('Inf')).toBeNull();
  });

  it('validates cellAnnotations and handle_censored via Zod and unifies Nested/PartsOfWhole lookups', () => {
    const ws = createEmptyWorkspace({ id: 'ws-cens', name: 'ELISA Study', now: NOW });
    const col: ColumnTable = {
      id: 'tbl-elisa',
      name: 'Cytokine pg/mL',
      kind: 'column',
      columns: [
        { id: 'ctrl', name: 'Control', values: [12.4, null, 15.1, null] },
        { id: 'trt', name: 'Treated', values: [42.0, 38.5, null, 45.2] },
      ],
      exclusions: [],
      cellAnnotations: [
        { cellRef: { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 1 }, rawText: '<3.2', kind: 'left_censored', operator: '<', limit: 3.2 },
        { cellRef: { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 3 }, rawText: 'BLQ', kind: 'left_censored' },
        { cellRef: { columnId: 'trt', subcolumnIndex: 0, rowIndex: 2 }, rawText: '>100', kind: 'right_censored', operator: '>', limit: 100 },
      ],
    };
    const tr: TransformNode = {
      id: 'tr-cens',
      name: 'Substitute BLQ',
      sourceId: col.id,
      enabled: true,
      steps: [
        {
          id: 'st-1',
          kind: 'handle_censored',
          leftRule: 'half_limit',
          leftFallbackLimit: 3.2,
          rightRule: 'limit',
        },
      ],
    };
    ws.tables = [col];
    ws.transforms = [tr];
    expect(() => parseWorkspace(ws)).not.toThrow();

    // Upsert & remove helpers
    const added = upsertCellAnnotation(col.cellAnnotations, {
      cellRef: { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 1 },
      rawText: '<1.0',
      kind: 'left_censored',
      operator: '<',
      limit: 1.0,
    });
    expect(added).toHaveLength(3);
    expect(getCellAnnotation({ cellAnnotations: added }, { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 1 })?.limit).toBe(1.0);
    const removed = removeCellAnnotation(added, { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 1 });
    expect(removed).toHaveLength(2);

    // Unified PartsOfWhole and Nested addressing
    const pow: PartsOfWholeTable = {
      id: 'pow-1',
      name: 'Slices',
      kind: 'parts_of_whole',
      slices: [
        { id: 's-0', label: 'A', value: 10 },
        { id: 's-1', label: 'B', value: null },
      ],
      exclusions: [],
      cellAnnotations: [
        { cellRef: { columnId: 'values', subcolumnIndex: 0, rowIndex: 1 }, rawText: '<0.5', kind: 'left_censored', operator: '<', limit: 0.5 },
      ],
    };
    expect(getCellAnnotation(pow, { columnId: 's-1', subcolumnIndex: 0, rowIndex: 0 })?.rawText).toBe('<0.5');

    const nested: NestedTable = {
      id: 'nst-1',
      name: 'Nested',
      kind: 'nested',
      groups: [
        {
          id: 'g0',
          name: 'WT',
          replicates: [{ id: 'rep-0', name: 'M1', values: [5.0, null] }],
        },
      ],
      exclusions: [],
      cellAnnotations: [
        { cellRef: { columnId: 'g0', subcolumnIndex: 0, rowIndex: 1 }, rawText: '<2.0', kind: 'left_censored', operator: '<', limit: 2.0 },
      ],
    };
    expect(getCellAnnotation(nested, { columnId: 'rep-0', subcolumnIndex: 0, rowIndex: 1 })?.rawText).toBe('<2.0');
  });

  it('applies handle_censored across rules (exclude, half_limit, limit_div_sqrt2, limit, zero, constant), respects exclusions & columnIds, and chains cleanly', () => {
    const col: ColumnTable = {
      id: 'tbl-bio',
      name: 'IL-6 Assay',
      kind: 'column',
      columns: [
        { id: 'ctrl', name: 'Control', values: [10, null, null, null] },
        { id: 'trt', name: 'Treated', values: [80, null, 95, null] },
      ],
      exclusions: [
        {
          id: 'ex-1',
          cellRef: { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 3 },
          active: true,
          source: 'manual',
          reason: 'Pipetting error',
          timestamp: NOW,
        },
      ],
      cellAnnotations: [
        { cellRef: { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 1 }, rawText: '<3.2', kind: 'left_censored', operator: '<', limit: 3.2 },
        { cellRef: { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 2 }, rawText: 'BLQ', kind: 'left_censored' },
        // Actively excluded censored cell MUST NOT be substituted!
        { cellRef: { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 3 }, rawText: '<3.2', kind: 'left_censored', operator: '<', limit: 3.2 },
        { cellRef: { columnId: 'trt', subcolumnIndex: 0, rowIndex: 1 }, rawText: '>100', kind: 'right_censored', operator: '>', limit: 100 },
        { cellRef: { columnId: 'trt', subcolumnIndex: 0, rowIndex: 3 }, rawText: 'contaminated', kind: 'non_numeric' },
      ],
    };

    // 1. Exclude keeps everything null
    const excludedOut = applyTransformStep(col, {
      id: 's-ex',
      kind: 'handle_censored',
      leftRule: 'exclude',
      rightRule: 'exclude',
    }) as ColumnTable;
    expect(excludedOut.columns[0]!.values).toEqual([10, null, null, null]);
    expect(excludedOut.cellAnnotations).toHaveLength(5);

    // 2. LOD/2 without fallback substitutes <3.2 -> 1.6, leaves BLQ null, leaves excluded cell null, leaves >100 & contaminated untouched
    const halfNoFallback = applyTransformStep(col, {
      id: 's-half',
      kind: 'handle_censored',
      leftRule: 'half_limit',
      rightRule: 'exclude',
    }) as ColumnTable;
    expect(halfNoFallback.columns[0]!.values[1]).toBeCloseTo(1.6, 10);
    expect(halfNoFallback.columns[0]!.values[2]).toBeNull();
    expect(halfNoFallback.columns[0]!.values[3]).toBeNull();
    expect(halfNoFallback.columns[1]!.values[1]).toBeNull();
    expect(halfNoFallback.cellAnnotations).toHaveLength(4);
    expect(halfNoFallback.metadata?.censoredSubstitutedCount).toBe(1);

    // 3. LOD/sqrt(2) with fallback 3.2 + rightRule limit -> substitutes <3.2, BLQ, and >100
    const sqrt2Out = applyTransformStep(col, {
      id: 's-sqrt2',
      kind: 'handle_censored',
      leftRule: 'limit_div_sqrt2',
      leftFallbackLimit: 3.2,
      rightRule: 'limit',
    }) as ColumnTable;
    expect(sqrt2Out.columns[0]!.values[1]).toBeCloseTo(3.2 / Math.SQRT2, 10);
    expect(sqrt2Out.columns[0]!.values[2]).toBeCloseTo(3.2 / Math.SQRT2, 10);
    expect(sqrt2Out.columns[0]!.values[3]).toBeNull(); // excluded!
    expect(sqrt2Out.columns[1]!.values[1]).toBe(100);
    expect(sqrt2Out.columns[1]!.values[3]).toBeNull(); // non_numeric
    expect(sqrt2Out.cellAnnotations).toHaveLength(2); // only excluded cell + contaminated remain
    expect(sqrt2Out.metadata?.censoredSubstitutedCount).toBe(3);
    expect(sqrt2Out.metadata?.censoredLeftSubstitutedCount).toBe(2);
    expect(sqrt2Out.metadata?.censoredRightSubstitutedCount).toBe(1);

    // 4. Constant & zero rules
    const zeroOut = applyTransformStep(col, {
      id: 's-zero',
      kind: 'handle_censored',
      leftRule: 'zero',
      rightRule: 'constant',
      rightFallbackLimit: 120,
    }) as ColumnTable;
    expect(zeroOut.columns[0]!.values[1]).toBe(0);
    expect(zeroOut.columns[0]!.values[2]).toBe(0);
    expect(zeroOut.columns[1]!.values[1]).toBe(120);

    // 5. Chained two handle_censored steps preserve both rules in metadata
    const chainedNode: TransformNode = {
      id: 'tr-chain',
      name: 'Chain Censored + Log10',
      sourceId: col.id,
      enabled: true,
      steps: [
        { id: 'st-l', kind: 'handle_censored', leftRule: 'half_limit', leftFallbackLimit: 3.2 },
        { id: 'st-r', kind: 'handle_censored', leftRule: 'exclude', rightRule: 'limit' },
        { id: 'st-log', kind: 'log10', target: 'columns' },
      ],
    };
    const chained = applyTransformNode(col, chainedNode) as ColumnTable;
    expect(chained.columns[0]!.values[1]).toBeCloseTo(Math.log10(1.6), 10);
    expect(chained.columns[1]!.values[1]).toBeCloseTo(2, 10);
    expect(chained.metadata?.censoredLeftRule).toBe('half_limit');
    expect(chained.metadata?.censoredRightRule).toBe('limit');
    expect(chained.metadata?.censoredSubstitutedCount).toBe(3);

    // 6. XY includeX toggle
    const xy: XYTable = {
      id: 'xy-c',
      name: 'XY Censored',
      kind: 'xy',
      xFormat: 'numbers',
      xValues: [null, 10],
      subcolumnFormat: 'replicates',
      subcolumnCount: 1,
      series: [{ id: 's1', name: 'Resp', subcolumns: [[null, 50]] }],
      exclusions: [],
      cellAnnotations: [
        { cellRef: { columnId: '__x__', subcolumnIndex: 0, rowIndex: 0 }, rawText: '<0.1', kind: 'left_censored', operator: '<', limit: 0.1 },
        { cellRef: { columnId: 's1', subcolumnIndex: 0, rowIndex: 0 }, rawText: '<2.0', kind: 'left_censored', operator: '<', limit: 2.0 },
      ],
    };
    const xyDefault = applyTransformStep(xy, { id: 'sx1', kind: 'handle_censored', leftRule: 'half_limit' }) as XYTable;
    expect(xyDefault.xValues[0]).toBeNull();
    expect(xyDefault.series[0]!.subcolumns[0]![0]).toBe(1.0);
    const xyWithX = applyTransformStep(xy, { id: 'sx2', kind: 'handle_censored', leftRule: 'half_limit', includeX: true }) as XYTable;
    expect(xyWithX.xValues[0]).toBeCloseTo(0.05, 10);
    expect(xyWithX.series[0]!.subcolumns[0]![0]).toBe(1.0);

    // 7. prune_rows remaps cellAnnotations cleanly
    const pruned = applyTransformStep(col, {
      id: 's-prune',
      kind: 'prune_rows',
      mode: 'range',
      startRow: 1,
      endRow: 2,
    }) as ColumnTable;
    expect(pruned.cellAnnotations?.map((a) => `${a.cellRef.columnId}:${a.cellRef.rowIndex}:${a.rawText}`)).toEqual([
      'ctrl:0:<3.2',
      'ctrl:1:BLQ',
      'trt:0:>100',
    ]);
  });

  it('tracks cellAnnotations in rawDataSha256, guardrails, and Methods prose (both un-imputed and substituted)', () => {
    const ws = createEmptyWorkspace({ id: 'ws-prose', name: 'Biomarker Study', now: NOW });
    const tbl: ColumnTable = {
      id: 'tbl-1',
      name: 'TNF-alpha',
      kind: 'column',
      columns: [
        { id: 'c0', name: 'Vehicle', values: [10, 12, 14, null] },
        { id: 'c1', name: 'Drug', values: [30, 34, 38, 40] },
      ],
      exclusions: [],
    };
    ws.tables = [tbl];
    const hashNoAnn = computeRawDataSha256(ws);

    // Adding <3.2 MUST change canonical raw data SHA-256
    tbl.cellAnnotations = [
      { cellRef: { columnId: 'c0', subcolumnIndex: 0, rowIndex: 3 }, rawText: '<3.2', kind: 'left_censored', operator: '<', limit: 3.2 },
    ];
    const hashWith32 = computeRawDataSha256(ws);
    expect(hashWith32).not.toBe(hashNoAnn);

    // Changing <3.2 to <1.0 MUST also change canonical raw data SHA-256
    tbl.cellAnnotations = [
      { cellRef: { columnId: 'c0', subcolumnIndex: 0, rowIndex: 3 }, rawText: '<1.0', kind: 'left_censored', operator: '<', limit: 1.0 },
    ];
    expect(computeRawDataSha256(ws)).not.toBe(hashWith32);

    // Restore <3.2 and evaluate both raw analysis and transformed analysis
    tbl.cellAnnotations = [
      { cellRef: { columnId: 'c0', subcolumnIndex: 0, rowIndex: 3 }, rawText: '<3.2', kind: 'left_censored', operator: '<', limit: 3.2 },
    ];
    ws.transforms = [
      {
        id: 'tr-lod2',
        name: 'Impute LOD/2',
        sourceId: 'tbl-1',
        enabled: true,
        steps: [{ id: 'st-1', kind: 'handle_censored', leftRule: 'half_limit' }],
      },
    ];
    ws.analyses = [
      {
        id: 'an-raw',
        name: 'Welch Raw',
        sourceId: 'tbl-1',
        enabled: true,
        spec: { kind: 'two_sample_test', method: 'welch_t' },
      },
      {
        id: 'an-imp',
        name: 'Welch LOD/2',
        sourceId: 'tr-lod2',
        enabled: true,
        spec: { kind: 'two_sample_test', method: 'welch_t' },
      },
    ];

    const evalOut = evaluateWorkspace(ws);
    const guardrails = evaluateGuardrails({
      workspace: ws,
      resolvedTables: evalOut.resolvedTables,
      results: evalOut.snapshot.results,
    });
    expect(guardrails.some((g) => g.code === 'censored_values_present')).toBe(true);

    // Raw analysis excludes <3.2 (nA = 3); imputed analysis includes 1.6 (nA = 4)
    const rawRes = evalOut.snapshot.results['an-raw'];
    const impRes = evalOut.snapshot.results['an-imp'];
    expect(rawRes?.kind === 'two_sample_test' && rawRes.nA).toBe(3);
    expect(impRes?.kind === 'two_sample_test' && impRes.nA).toBe(4);
    expect(impRes?.kind === 'two_sample_test' && impRes.estimateA).toBeCloseTo((10 + 12 + 14 + 1.6) / 4, 8);

    const prose = generateWorkspaceMethodsSection(ws, evalOut.snapshot.results, evalOut.resolvedTables);
    expect(prose.perAnalysis['an-raw']).toContain('left-censored');
    expect(prose.perAnalysis['an-raw']).toContain('<3.2');
    expect(prose.perAnalysis['an-raw']).toContain('omitted from numeric calculations');
    expect(prose.perAnalysis['an-imp']).toContain('LOD/2');
    expect(prose.perAnalysis['an-imp']).toContain('substituted');
    expect(summarizeCellAnnotations(tbl)).toEqual({
      total: 1,
      leftCensored: 1,
      rightCensored: 0,
      nonNumeric: 0,
      samples: ['<3.2'],
    });
  });
});
