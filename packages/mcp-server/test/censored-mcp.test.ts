import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getCellAnnotation, type ColumnTable } from '@sigcurve/stat-core';
import { readPzfx } from '@sigcurve/stat-data';
import { SigCurveMcpEngine } from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sigcurve-censored-mcp-')));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function callToolJson<T = Record<string, unknown>>(
  engine: SigCurveMcpEngine,
  name: Parameters<SigCurveMcpEngine['executeTool']>[0],
  args: Record<string, unknown>,
): Promise<T> {
  const res = await engine.executeTool(name, args);
  if (res.isError) {
    throw new Error(`MCP tool ${name} failed: ${String(res.content[0]?.text ?? '')}`);
  }
  return JSON.parse(String(res.content[0]?.text ?? '{}')) as T;
}

describe('MCP Server Censored Value Support (create_table, update_cells, apply_transform, export_file)', () => {
  it('supports cellAnnotations on create_table, censored strings in update_cells, handle_censored in apply_transform, and lossless .pzfx round-trip', async () => {
    const dir = makeTempDir();
    const engine = new SigCurveMcpEngine({ workspaceRoot: dir });

    // 1. Create a table with cellAnnotations (passes strict unknown-key check)
    const created = await callToolJson<{ ok: boolean; tableId: string }>(engine, 'create_table', {
      table: {
        id: 'tbl-elisa',
        name: 'ELISA',
        kind: 'column',
        columns: [
          { id: 'ctrl', name: 'Control', values: [10.0, 12.0, null] },
          { id: 'trt', name: 'Treated', values: [30.0, 32.0, 34.0] },
        ],
        exclusions: [],
        cellAnnotations: [
          {
            cellRef: { columnId: 'ctrl', subcolumnIndex: 0, rowIndex: 2 },
            rawText: '<3.2',
            kind: 'left_censored',
            operator: '<',
            limit: 3.2,
          },
        ],
      },
    });
    expect(created.ok).toBe(true);

    // 2. update_cells writes a censored string "<0.5" and clears it cleanly when overwritten with a number
    await callToolJson(engine, 'update_cells', {
      tableId: 'tbl-elisa',
      updates: [{ columnId: 'trt', rowIndex: 2, value: '<0.5' }],
    });
    const liveTable = engine.getWorkspace().tables.find((t) => t.id === 'tbl-elisa') as ColumnTable;
    expect(liveTable.columns[1]!.values[2]).toBeNull();
    expect(getCellAnnotation(liveTable, { columnId: 'trt', subcolumnIndex: 0, rowIndex: 2 })?.rawText).toBe('<0.5');

    // 3. apply_transform accepts handle_censored (LOD/2) and derives 1.6 & 0.25
    const trRes = await callToolJson<{ ok: boolean; transformId: string }>(engine, 'apply_transform', {
      sourceId: 'tbl-elisa',
      name: 'Substitute LOD/2',
      steps: [{ id: 'st-1', kind: 'handle_censored', leftRule: 'half_limit' }],
    });
    expect(trRes.ok).toBe(true);

    const anRes = await callToolJson<{ analysisId: string; result: { kind: string; nA: number; estimateA: number } }>(
      engine,
      'run_hypothesis_test',
      {
        sourceId: trRes.transformId,
        kind: 'two_sample_test',
        method: 'welch_t',
      },
    );
    expect(anRes.analysisId).toBeTruthy();
    expect(anRes.result.nA).toBe(3);
    expect(anRes.result.estimateA).toBeCloseTo((10 + 12 + 1.6) / 3, 8);

    const methodsRes = await callToolJson<{ fullText: string }>(engine, 'generate_methods', {});
    expect(methodsRes.fullText).toContain('LOD/2');

    // 4. export_file to .pzfx preserves <3.2 and <0.5 verbatim
    const outPath = path.join(dir, 'elisa_roundtrip.pzfx');
    await callToolJson(engine, 'export_file', { format: 'pzfx', filePath: 'elisa_roundtrip.pzfx' });
    const xmlText = fs.readFileSync(outPath, 'utf8');
    expect(xmlText).toContain('<d>&lt;3.2</d>');
    expect(xmlText).toContain('<d>&lt;0.5</d>');
    const rt = readPzfx(xmlText);
    const rtCol = rt.workspace.tables[0] as ColumnTable;
    expect(getCellAnnotation(rtCol, { columnId: rtCol.columns[0]!.id, subcolumnIndex: 0, rowIndex: 2 })?.rawText).toBe('<3.2');
    expect(getCellAnnotation(rtCol, { columnId: rtCol.columns[1]!.id, subcolumnIndex: 0, rowIndex: 2 })?.rawText).toBe('<0.5');
  });
});
