import { expect, test, type Page } from '@playwright/test';

/**
 * Layout contract for the OpenScienceInfra-iOS shell (`window.__OSI_HOST__`).
 * Vitest renders without layout, so row order, overlap, and plot fit are checked here.
 */
test.use({ hasTouch: true, isMobile: true });

const SIZES = [
  { name: 'iPhone SE', width: 375, height: 667 },
  { name: 'iPhone', width: 390, height: 844 },
  { name: 'iPhone Pro Max', width: 430, height: 932 },
  { name: 'iPhone landscape', width: 844, height: 390 },
  { name: 'iPad mini', width: 744, height: 1133 },
  { name: 'iPad portrait', width: 834, height: 1194 },
  { name: 'iPad landscape', width: 1024, height: 768 },
];

async function openMobileShell(page: Page) {
  await page.routeWebSocket('ws://127.0.0.1:47841/**', (socket) => socket.close());
  await page.addInitScript(() => {
    Object.assign(window, {
      __OSI_HOST__: {
        schemaVersion: 1,
        hostVersion: 'test',
        platform: 'ios',
        studioSlug: 'sigcurve',
        vaultRoot: 'OSI-Vault',
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
        applePencilConnected: false,
        pendingOpenFile: null,
        pendingHandoffId: null,
        returnToHub: () => {},
        openStudio: async () => {},
      },
    });
  });
  await page.goto('/');
  await expect(page.getByTestId('osi-mobile-host-bar')).toBeVisible();
}

function readLayout(page: Page) {
  return page.evaluate(() => {
    const rect = (selector: string) => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`Missing ${selector}`);
      const { left, top, right, bottom } = el.getBoundingClientRect();
      return { left, top, right, bottom };
    };
    const buttons = Array.from(
      document.querySelectorAll('.sc-osi-host-bar button, .sc-toolbar button, .sc-toolbar select'),
    )
      .map((el) => ({ name: el.getAttribute('data-testid') ?? el.getAttribute('aria-label'), box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0);
    const problems: string[] = [];
    buttons.forEach((a, i) => {
      if (a.box.left < 0 || a.box.right > window.innerWidth) problems.push(`${a.name} is off screen`);
      for (const b of buttons.slice(i + 1)) {
        const x = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
        const y = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
        if (x > 0.5 && y > 0.5) problems.push(`${a.name} overlaps ${b.name}`);
      }
    });
    return {
      problems,
      scrollWidth: document.querySelector('.app')!.scrollWidth,
      host: rect('.sc-osi-host-bar'),
      toolbar: rect('.sc-toolbar'),
      center: rect('.sc-center'),
      status: rect('.sc-status'),
    };
  });
}

for (const { name, width, height } of SIZES) {
  test(`${name} (${width}x${height}): ordered rows, no toolbar overlap, whole plot visible`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openMobileShell(page);

    for (const step of ['data', 'analyze', 'compose', 'plot']) {
      await page.getByTestId(`workflow-step-${step}`).click();
      const layout = await readLayout(page);
      expect(layout.problems, step).toEqual([]);
      expect(layout.scrollWidth, step).toBeLessThanOrEqual(width);
      expect(layout.host.top).toBe(0);
      expect(layout.toolbar.top).toBeCloseTo(layout.host.bottom, 0);
      expect(layout.center.top).toBeCloseTo(layout.toolbar.bottom, 0);
      expect(layout.status.top).toBeCloseTo(layout.center.bottom, 0);
      expect(layout.status.bottom).toBeCloseTo(height, 0);
    }

    await expect(async () => {
      const sheet = (await page.getByTestId('paper-sheet').boundingBox())!;
      const stage = (await page.locator('.sc-canvas-stage').boundingBox())!;
      const floatBar = (await page.getByTestId('canvas-float-bar').boundingBox())!;
      expect(sheet.x).toBeGreaterThanOrEqual(stage.x);
      expect(sheet.x + sheet.width).toBeLessThanOrEqual(stage.x + stage.width);
      expect(sheet.y).toBeGreaterThanOrEqual(stage.y);
      expect(sheet.y + sheet.height).toBeLessThanOrEqual(floatBar.y);
      if (width < 640) expect(sheet.width).toBeGreaterThan(width * 0.85);
    }).toPass({ timeout: 5_000 });
  });
}

test('iPhone Tools menu reaches the actions the compact toolbar hides', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openMobileShell(page);

  await page.getByTestId('toolbar-tools-btn').click();
  for (const id of ['undo', 'redo', 'import', 'export', 'split', 'help', 'theme']) {
    await expect(page.getByTestId(`tools-${id}-btn`)).toBeVisible();
  }
  await page.getByTestId('tools-export-btn').click();
  const lastItem = page.getByTestId('export-menu-eln');
  await lastItem.scrollIntoViewIfNeeded();
  await expect(lastItem).toBeInViewport({ ratio: 1 });
});

test('iPhone menus open above drawers and stay fully reachable', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await openMobileShell(page);

  // The canvas Export menu is taller than an iPhone SE canvas, so it has to scroll.
  await page.getByTestId('canvas-export-trigger').click();
  await page.getByTestId('canvas-export-prism').click({ trial: true });
  await page.getByTestId('canvas-export-trigger').click();

  // `trial` runs the hit test: it fails when the drawer covers the menu.
  await page.getByRole('button', { name: 'Toggle Inspector' }).click();
  await page.getByTestId('toolbar-tools-btn').click();
  await page.getByTestId('tools-import-btn').click({ trial: true });
});

test('composer fits the artboard on a phone and still zooms out from there', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await openMobileShell(page);
  await page.getByTestId('workflow-step-compose').click();

  const floatBar = page.getByTestId('composer-float-bar');
  const zoom = async () =>
    Number.parseInt((await floatBar.getByRole('button', { name: 'Reset zoom to 100%' }).textContent())!, 10);
  await expect.poll(zoom).toBeLessThan(100);
  const fitted = await zoom();
  await floatBar.getByRole('button', { name: 'Zoom out' }).click();
  expect(await zoom()).toBeLessThan(fitted);
});
