import { expect, test, type Page } from '@playwright/test';
import { createEmptyWorkspace } from '@sigcurve/stat-core';
import { serializeWorkspace } from '@sigcurve/stat-data';

const STORAGE_KEY = 'sigcurve:workspace:v1';

// Invented data. A and B interleave; every C value is above every A value.
function buildWorkspace(): string {
  const ws = createEmptyWorkspace({ id: 'ws-abc', name: 'Invented ABC' });
  ws.tables = [
    {
      id: 'tbl-abc',
      name: 'Invented ABC',
      kind: 'column',
      yTitle: 'Signal',
      columns: [
        { id: 'col-a', name: 'A', values: [1, 2, 3, 4, 5, 6] },
        { id: 'col-b', name: 'B', values: [1.5, 2.5, 3.5, 4.5, 5.5, 6.5] },
        { id: 'col-c', name: 'C', values: [11, 12, 13, 14, 15, 16] },
      ],
      exclusions: [],
    },
  ];
  ws.analyses = [
    {
      id: 'an-mw',
      name: 'Mann-Whitney',
      sourceId: 'tbl-abc',
      enabled: true,
      spec: { kind: 'two_sample_test', method: 'mann_whitney', alpha: 0.05 },
    },
  ];
  return serializeWorkspace(ws);
}

async function readSaved(page: Page) {
  const saved = JSON.parse((await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY))!);
  const { groupAId, groupBId } = saved.analyses[0].spec;
  return { pair: [groupAId, groupBId], tables: saved.tables };
}

async function openComparison(page: Page, baseURL: string, seed: string) {
  await page.context().routeWebSocket('ws://127.0.0.1:47841/**', (socket) => socket.close());
  await page.context().route(/^https?:\/\//, (route) =>
    new URL(route.request().url()).origin === new URL(baseURL).origin ? route.continue() : route.abort(),
  );
  await page.addInitScript(
    ([key, value]) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, value);
    },
    [STORAGE_KEY, seed] as const,
  );
  await page.goto('/');
  await page.getByTestId('nav-analyses-an-mw').click();
}

test('compares nonadjacent columns A and C, with undo, redo and reload', async ({ page, baseURL }) => {
  const seed = buildWorkspace();
  await openComparison(page, baseURL!, seed);
  const view = page.getByTestId('analysis-view');
  const groupA = view.getByLabel('Group A', { exact: true });
  const groupB = view.getByLabel('Group B', { exact: true });
  const statistic = view.getByRole('cell', { name: /^U = / });
  await expect(groupA).toHaveValue('col-a');
  await expect(groupB).toHaveValue('col-b');
  await expect(view).toContainText('MANN WHITNEY · A vs. B');
  await expect(statistic).toHaveText('U = 15');
  await expect(groupB.locator('option[value="col-a"]')).toBeDisabled();

  await view.getByRole('button', { name: 'Swap comparison groups' }).click();
  await expect(groupA).toHaveValue('col-b');
  await expect(groupB).toHaveValue('col-a');
  await expect(view).toContainText('MANN WHITNEY · B vs. A');
  await page.getByTestId('undo-btn').click();
  await expect(groupA).toHaveValue('col-a');
  await expect(groupB).toHaveValue('col-b');

  await groupB.selectOption('col-c');
  await expect(view).toContainText('MANN WHITNEY · A vs. C');
  await expect(statistic).toHaveText('U = 0');
  await expect(groupA.locator('option[value="col-c"]')).toBeDisabled();
  await page.getByTestId('analysis-tab-diagnostics').click();
  await expect(view).toContainText('2 group(s)');
  await expect(view.getByRole('cell', { name: 'C', exact: true }).first()).toBeVisible();
  await expect(view.getByRole('cell', { name: 'B', exact: true })).toHaveCount(0);
  await page.getByTestId('analysis-tab-results').click();

  await page.getByTestId('undo-btn').click();
  await expect(groupB).toHaveValue('col-b');
  await expect(statistic).toHaveText('U = 15');
  await page.getByTestId('redo-btn').click();
  await expect(groupB).toHaveValue('col-c');
  await expect(statistic).toHaveText('U = 0');

  await expect.poll(async () => (await readSaved(page)).pair).toEqual(['col-a', 'col-c']);
  expect((await readSaved(page)).tables).toEqual(JSON.parse(seed).tables);

  await page.reload();
  await page.getByTestId('nav-analyses-an-mw').click();
  await expect(groupA).toHaveValue('col-a');
  await expect(groupB).toHaveValue('col-c');
  await expect(statistic).toHaveText('U = 0');
});

test('can reverse a comparison when the table has only two columns', async ({ page, baseURL }) => {
  const seed = JSON.parse(buildWorkspace());
  seed.tables[0].columns.pop();
  await openComparison(page, baseURL!, JSON.stringify(seed));
  const view = page.getByTestId('analysis-view');
  await expect(view).toContainText('MANN WHITNEY · A vs. B');
  await view.getByRole('button', { name: 'Swap comparison groups' }).click();
  await expect(view).toContainText('MANN WHITNEY · B vs. A');
  await expect.poll(async () => (await readSaved(page)).pair).toEqual(['col-b', 'col-a']);
  expect((await readSaved(page)).tables).toEqual(seed.tables);
});
