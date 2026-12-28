import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  createEmptyWorkspace,
  evaluateWorkspace,
  getCellAnnotation,
  type ColumnTable,
  type TransformNode,
} from '@sigcurve/stat-core';
import { writePrismArchive, writePzfx } from '@sigcurve/stat-data';
import {
  buildGridColumns,
  DataGrid,
  getRawCellValue,
  setRawCellValue,
} from '../src/components/DataGrid';
import { TransformView } from '../src/components/TransformView';
import { ToastProvider } from '../src/components/ToastStack';
import { previewImportFile } from '../src/store/importers';
import { StudioProvider, type StudioContextValue } from '../src/store/workspaceStore';

let studioOverride: Partial<StudioContextValue> | null = null;

vi.mock('../src/store/workspaceStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/store/workspaceStore')>();
  return {
    ...actual,
    useStudio: () => {
      const base = actual.useStudio();
      return studioOverride ? { ...base, ...studioOverride } : base;
    },
  };
});

afterEach(() => {
  studioOverride = null;
});

describe('Censored Value UI & Import Preview Integration (DataGrid + Importers)', () => {
  it('accepts censored values in DataGrid numeric cells, displays/clears them cleanly, and rejects gibberish', () => {
    const table: ColumnTable = {
      id: 'tbl-grid',
      name: 'Cytokine Panel',
      kind: 'column',
      columns: [
        { id: 'c1', name: 'Control', values: [12.5, 14.0] },
        { id: 'c2', name: 'Treated', values: [40.0, 45.0] },
      ],
      exclusions: [],
    };
    const { columns } = buildGridColumns(table);
    const ctrlCol = columns[0]!;

    // Typing <3.2 stores null numerically + left_censored annotation with parseError=false
    const resCens = setRawCellValue(table, ctrlCol, 1, '<3.2');
    expect(resCens.parseError).toBe(false);
    const tblCens = resCens.table as ColumnTable;
    expect(tblCens.columns[0]!.values[1]).toBeNull();
    expect(getCellAnnotation(tblCens, { columnId: 'c1', subcolumnIndex: 0, rowIndex: 1 })).toMatchObject({
      rawText: '<3.2',
      kind: 'left_censored',
      operator: '<',
      limit: 3.2,
    });
    // getRawCellValue returns "<3.2" for display, edit, and clipboard copy
    expect(getRawCellValue(tblCens, ctrlCol, 1)).toBe('<3.2');

    // Typing BLQ and >100 also succeeds
    const resBlq = setRawCellValue(tblCens, columns[1]!, 0, 'BLQ');
    expect(resBlq.parseError).toBe(false);
    expect(getRawCellValue(resBlq.table, columns[1]!, 0)).toBe('BLQ');

    // Typing gibberish still triggers parseError=true
    const resBad = setRawCellValue(tblCens, ctrlCol, 0, 'not-a-number');
    expect(resBad.parseError).toBe(true);

    // Overwriting <3.2 with a valid number removes the annotation
    const resNum = setRawCellValue(tblCens, ctrlCol, 1, '8.75');
    expect(resNum.parseError).toBe(false);
    expect((resNum.table as ColumnTable).columns[0]!.values[1]).toBe(8.75);
    expect(resNum.table.cellAnnotations).toBeUndefined();
    expect(getRawCellValue(resNum.table, ctrlCol, 1)).toBe(8.75);

    // Clearing <3.2 with empty string also removes the annotation
    const resClear = setRawCellValue(tblCens, ctrlCol, 1, '');
    expect(resClear.parseError).toBe(false);
    expect(resClear.table.cellAnnotations).toBeUndefined();
    expect(getRawCellValue(resClear.table, ctrlCol, 1)).toBeNull();
  });

  it('surfaces censored-value warnings in previewImportFile for .pzfx, .prism, and .csv', () => {
    const col: ColumnTable = {
      id: 'tbl-src',
      name: 'Assay',
      kind: 'column',
      columns: [
        { id: 'c0', name: 'Ctrl', values: [10, null] },
        { id: 'c1', name: 'Drug', values: [30, 35] },
      ],
      exclusions: [],
      cellAnnotations: [
        { cellRef: { columnId: 'c0', subcolumnIndex: 0, rowIndex: 1 }, rawText: '<3.2', kind: 'left_censored', operator: '<', limit: 3.2 },
      ],
    };

    const pzfxPrev = previewImportFile('assay.pzfx', writePzfx([col]));
    expect(pzfxPrev.warnings.join(' ')).toContain('<3.2');
    expect(pzfxPrev.tables[0]!.cellAnnotations).toHaveLength(1);

    const prismPrev = previewImportFile('assay.prism', writePrismArchive([col]));
    expect(prismPrev.warnings.join(' ')).toContain('<3.2');
    expect(prismPrev.tables[0]!.cellAnnotations).toHaveLength(1);

    const csvPrev = previewImportFile('assay.csv', 'Ctrl,Drug\n10,30\n<3.2,35\n');
    expect(csvPrev.warnings.join(' ')).toContain('<3.2');
    expect(csvPrev.tables[0]!.cellAnnotations).toHaveLength(1);
  });

  it('renders censored cells in DataGrid and Handle Censored / BLQ step controls in TransformView', () => {
    const ws = createEmptyWorkspace({ id: 'ws-ui', name: 'UI Censored Test' });
    const tbl: ColumnTable = {
      id: 'tbl-ui',
      name: 'ELISA',
      kind: 'column',
      columns: [
        { id: 'c0', name: 'Control', values: [12.0, null] },
        { id: 'c1', name: 'Treated', values: [40.0, null] },
      ],
      exclusions: [],
      cellAnnotations: [
        { cellRef: { columnId: 'c0', subcolumnIndex: 0, rowIndex: 1 }, rawText: '<3.2', kind: 'left_censored', operator: '<', limit: 3.2 },
        { cellRef: { columnId: 'c1', subcolumnIndex: 0, rowIndex: 1 }, rawText: '>100', kind: 'right_censored', operator: '>', limit: 100 },
      ],
    };
    const tr: TransformNode = {
      id: 'tr-ui',
      name: 'Handle Censored',
      sourceId: tbl.id,
      enabled: true,
      steps: [
        { id: 'st-1', kind: 'handle_censored', leftRule: 'half_limit', rightRule: 'limit' },
      ],
    };
    ws.tables = [tbl];
    ws.transforms = [tr];
    const evalOut = evaluateWorkspace(ws);

    studioOverride = {
      workspace: ws,
      resolvedTables: evalOut.resolvedTables,
    };

    const gridHtml = renderToStaticMarkup(
      <ToastProvider>
        <StudioProvider>
          <DataGrid table={tbl} />
        </StudioProvider>
      </ToastProvider>,
    );
    expect(gridHtml).toContain('censored-cell');
    expect(gridHtml).toContain('data-censored="left_censored"');
    expect(gridHtml).toContain('&lt;3.2');
    expect(gridHtml).toContain('data-censored="right_censored"');
    expect(gridHtml).toContain('&gt;100');

    const trHtml = renderToStaticMarkup(
      <ToastProvider>
        <StudioProvider>
          <TransformView transform={tr} />
        </StudioProvider>
      </ToastProvider>,
    );
    expect(trHtml).toContain('Handle Censored / BLQ');
    expect(trHtml).toContain('data-testid="censored-left-rule-select"');
    expect(trHtml).toContain('data-testid="censored-right-rule-select"');
    expect(trHtml).toContain('2 censored substituted');
    expect(trHtml).toContain('1.6');
    expect(trHtml).toContain('100');
  });
});
