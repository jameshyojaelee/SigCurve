import { evaluateWorkspace } from '@sigcurve/stat-core';
import { deserializeWorkspace, exportSceneToPng } from '@sigcurve/stat-data';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, expect, it, vi } from 'vitest';
import { buildStudioFixture } from '../src/store/fixtures';
import { saveGeneratedFile } from '../src/store/importers';
import { buildResolvedLayoutScene } from '../src/store/plotScene';
import { buildPowerPointExport } from '../src/store/powerpoint';

it('recomputes the layout from the exact source even with a stale fit after an edit', async () => {
  const ws = buildStudioFixture('showcase-multipanel');
  const { id, name } = ws.layouts[0];
  const previous = evaluateWorkspace(ws);
  ws.computedSnapshot = previous.snapshot;
  const table = ws.tables[0];
  if (table.kind !== 'xy') throw new Error('Expected XY fixture');
  table.xValues = table.xValues.map((v) => typeof v === 'number' ? v * 3 : v);
  table.sourceFile = '/private/example/run.xlsx';
  ws.notes = [{ id: 'note', title: 'Internal', body: 'Private example' }];
  const files = unzipSync(await buildPowerPointExport(ws, { kind: 'layout', id, name }, true));
  const source = Object.keys(files).find((key) => key.endsWith('.sigcurve'))!;
  const project = deserializeWorkspace(strFromU8(files[source]));
  expect(project.metadata?.powerPointFigure).toBe('layout:' + id);
  expect(project.computedSnapshot).toBeUndefined();
  expect(project.tables[0].sourceFile).toBe(table.sourceFile);
  expect(project.notes).toEqual(ws.notes);
  expect(ws.metadata?.powerPointFigure).toBeUndefined();
  const deck = unzipSync(files[source.replace(/\.sigcurve$/, '.pptx')]);
  for (const [key, part] of Object.entries(deck)) {
    if (key.endsWith('.xml')) expect(strFromU8(part)).not.toMatch(/Private example|private\/example/);
  }
  const png = deck[Object.keys(deck).find((key) => key.endsWith('.png'))!];
  const render = (result: typeof previous) => exportSceneToPng(
    buildResolvedLayoutScene(project.layouts[0], project, result.snapshot, result.resolvedTables),
    { dpi: 300, supersample: 2 },
  );
  const matches = (image: Uint8Array) => png.length === image.length && png.every((b, i) => b === image[i]);
  expect(matches(render(previous))).toBe(false);
  expect(matches(render(evaluateWorkspace(project)))).toBe(true);
});

it('rejects missing layout panels instead of exporting a partial figure', async () => {
  const ws = buildStudioFixture('showcase-multipanel');
  const { id, name } = ws.layouts[0];
  ws.plots.pop();
  await expect(buildPowerPointExport(ws, { kind: 'layout', id, name }, true)).rejects.toThrow(/Missing graph/);
});

afterEach(() => vi.unstubAllGlobals());

it('asks for the destination before rendering and reports cancellation and write failure', async () => {
  const picker = vi.fn().mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
  vi.stubGlobal('navigator', { webdriver: false });
  vi.stubGlobal('window', { showSaveFilePicker: picker });
  const generate = vi.fn(async () => new Uint8Array([1]));
  const save = () => saveGeneratedFile('figure.zip', generate, 'application/zip');
  await expect(save()).resolves.toBe('cancelled');
  expect(generate).not.toHaveBeenCalled();
  const close = vi.fn().mockRejectedValueOnce(new Error('Disk full')).mockResolvedValueOnce(undefined);
  picker.mockResolvedValue({ createWritable: async () => ({ write: vi.fn(), close }) });
  await expect(save()).rejects.toThrow('Disk full');
  await expect(save()).resolves.toBe('saved');
});

it('leaves the destination unopened if the slide cannot be generated', async () => {
  const createWritable = vi.fn();
  vi.stubGlobal('navigator', { webdriver: false });
  vi.stubGlobal('window', { showSaveFilePicker: async () => ({ createWritable }) });
  await expect(saveGeneratedFile('figure.zip', async () => {
    throw new Error('Could not render');
  }, 'application/zip')).rejects.toThrow('Could not render');
  expect(createWritable).not.toHaveBeenCalled();
});
