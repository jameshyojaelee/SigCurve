import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { test as base, expect, type Page } from '@playwright/test';
import {
  deserializeWorkspace,
  BIOSUITE_BROADCAST_CHANNEL,
  encodeSuiteHandoffHash,
  SUITE_HANDOFF_PROTOCOL,
  type SuiteHandoffPayload,
} from '@sigcurve/stat-data';

interface TestOptions {
  allowGitHubReleaseApi: boolean;
}

const test = base.extend<TestOptions>({
  allowGitHubReleaseApi: [false, { option: true }],
  page: async ({ page, baseURL, allowGitHubReleaseApi }, use) => {
    const errors: string[] = [];

    const attachErrorListeners = (p: Page) => {
      p.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
      p.on('console', (msg) => {
        if (msg.type() === 'error') {
          errors.push(`console.error: ${msg.text()}`);
        }
      });
    };

    attachErrorListeners(page);
    page.context().on('page', attachErrorListeners);

    // Localhost desktop/MCP live bridge is optional; never connect to a developer's live session.
    await page.context().routeWebSocket('ws://127.0.0.1:47841/**', (socket) => socket.close());

    // Enforce zero external CDN / font / script / analytics network requests!
    await page.context().route(/^https?:\/\//, (route) => {
      const url = route.request().url();
      if (baseURL && new URL(url).origin === new URL(baseURL).origin) {
        return route.continue();
      }
      if (
        allowGitHubReleaseApi &&
        url === 'https://api.github.com/repos/jameshyojaelee/SigCurve/releases/latest'
      ) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tag_name: 'v0.1.0',
            assets: [
              {
                name: 'SigCurve-macOS.dmg',
                size: 18_450_000,
                browser_download_url:
                  'https://github.com/jameshyojaelee/SigCurve/releases/download/v0.1.0/SigCurve-macOS.dmg',
              },
              {
                name: 'SigCurve-Windows-Setup.exe',
                size: 14_200_000,
                browser_download_url:
                  'https://github.com/jameshyojaelee/SigCurve/releases/download/v0.1.0/SigCurve-Windows-Setup.exe',
              },
              {
                name: 'SigCurve-Linux-x64.deb',
                size: 15_100_000,
                browser_download_url:
                  'https://github.com/jameshyojaelee/SigCurve/releases/download/v0.1.0/SigCurve-Linux-x64.deb',
              },
              {
                name: 'SigCurve-Linux-arm64.deb',
                size: 14_900_000,
                browser_download_url:
                  'https://github.com/jameshyojaelee/SigCurve/releases/download/v0.1.0/SigCurve-Linux-arm64.deb',
              },
            ],
          }),
        });
      }
      errors.push(`External request blocked: ${url}`);
      return route.abort();
    });

    await use(page);
    expect(errors, 'Expected zero console errors, page errors, and external CDN requests').toEqual([]);
  },
});

async function waitForDagSettled(page: Page) {
  await expect(page.getByTestId('status-bar')).toHaveAttribute('data-computing', 'false');
}

async function openToolsMenu(page: Page) {
  const menu = page.getByTestId('toolbar-tools-menu');
  if (!(await menu.isVisible())) {
    await page.getByTestId('toolbar-tools-btn').click();
    await expect(menu).toBeVisible();
  }
  return menu;
}

async function selectFixture(page: Page, fixtureId: string) {
  const switcher = page.getByTestId('fixture-switcher');
  await switcher.selectOption(fixtureId);
  await expect(switcher).toHaveValue(fixtureId);
  await waitForDagSettled(page);
}

async function assertCleanLayoutAndNoOverlap(page: Page, viewportLabel: string) {
  // 1. Zero unexpected horizontal scroll overflow on root / top chrome / status / inspector / navigator / canvas bar / guardrail ribbon / floating bar
  const overflow = await page
    .locator(
      'html, body, #root, .app, .sc-toolbar, .sc-status, .sc-navigator, .sc-inspector, .sc-canvas-bar, .sc-guardrail-ribbon, .sc-float-bar, .sc-inspector-tabs',
    )
    .evaluateAll((nodes) =>
      nodes
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => `${el.tagName.toLowerCase()}.${el.className} (scroll=${el.scrollWidth} > client=${el.clientWidth})`),
    );
  expect(overflow, `Horizontal overflow detected at ${viewportLabel}`).toEqual([]);

  // 2. All calm top toolbar controls stay inside the viewport without clipping or horizontal collision
  const toolbarIds = [
    'fixture-switcher',
    'undo-btn',
    'redo-btn',
    'workflow-bar',
    'toolbar-assistant-btn',
    'toolbar-cmdk-btn',
    'toolbar-import-btn',
    'toolbar-export-btn',
    'toolbar-tools-btn',
    'toolbar-help-btn',
    'theme-toggle',
  ];
  if (await page.getByTestId('toolbar-split-btn').isVisible()) {
    toolbarIds.splice(4, 0, 'toolbar-split-btn');
  }

  const boxes: Array<{ id: string; left: number; right: number; top: number; bottom: number }> = [];
  const vp = page.viewportSize()!;
  for (const id of toolbarIds) {
    const loc = page.getByTestId(id);
    await expect(loc, `Toolbar control ${id} should be visible at ${viewportLabel}`).toBeVisible();
    const box = await loc.boundingBox();
    expect(box, `Toolbar control ${id} missing bounding box at ${viewportLabel}`).not.toBeNull();
    expect(box!.x, `Toolbar control ${id} clipped left at ${viewportLabel}`).toBeGreaterThanOrEqual(0);
    expect(
      box!.x + box!.width,
      `Toolbar control ${id} clipped right at ${viewportLabel}`,
    ).toBeLessThanOrEqual(vp.width + 1);
    expect(box!.width, `Toolbar control ${id} collapsed at ${viewportLabel}`).toBeGreaterThanOrEqual(22);
    boxes.push({
      id,
      left: box!.x,
      right: box!.x + box!.width,
      top: box!.y,
      bottom: box!.y + box!.height,
    });
  }

  boxes.sort((a, b) => a.left - b.left);
  for (let i = 1; i < boxes.length; i++) {
    const prev = boxes[i - 1];
    const curr = boxes[i];
    expect(
      prev.right <= curr.left + 1,
      `Toolbar controls overlap at ${viewportLabel}: ${prev.id} (right=${prev.right.toFixed(1)}) vs ${curr.id} (left=${curr.left.toFixed(1)})`,
    ).toBe(true);
  }

  // 3. Accessibility: every visible button has a non-empty accessible name
  const unnamedButtons = await page.locator('button:visible').evaluateAll((buttons) =>
    buttons
      .filter((btn) => {
        const aria = (btn.getAttribute('aria-label') ?? '').trim();
        const text = (btn.textContent ?? '').trim();
        const title = (btn.getAttribute('title') ?? '').trim();
        return !aria && !text && !title;
      })
      .map((btn) => btn.outerHTML.slice(0, 120)),
  );
  expect(unnamedButtons, `Buttons missing accessible names at ${viewportLabel}`).toEqual([]);
}

// ============================================================================
// 1. Light Paper Mode Default, Fonts, Zero CDN & Clean Layout (1440x900 & 1280x800)
// ============================================================================

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
] as const) {
  test.describe(`Light Paper Mode & Layout Cleanliness at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test('boots in Light Paper Mode with crisp local fonts, zero CDN requests, and clean layout', async ({
      page,
    }) => {
      await page.goto('/');
      await waitForDagSettled(page);

      const studio = page.getByTestId('sigcurve-studio');
      await expect(studio).toHaveAttribute('data-theme', 'light');

      // Verify exact Light Paper tokens: #f4f4f2 studio canvas & #ffffff paper sheet
      const studioBg = await studio.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(studioBg).toBe('rgb(244, 244, 242)');

      const paperSheet = page.getByTestId('paper-sheet');
      await expect(paperSheet).toBeVisible();
      const paperBg = await paperSheet.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(paperBg).toBe('rgb(255, 255, 255)');

      // Verify SceneGraph SVG renders with non-zero dimensions
      const svgBox = await paperSheet.locator('svg.sc-scene-svg').boundingBox();
      expect(svgBox).not.toBeNull();
      expect(svgBox!.width).toBeGreaterThan(250);
      expect(svgBox!.height).toBeGreaterThan(180);

      // Verify zero broken font faces across all bundled local font presets (inside Tools ▾ popover)
      await openToolsMenu(page);
      for (const preset of ['native', 'plex', 'source', 'publication'] as const) {
        await page.getByTestId('font-preset-select').selectOption(preset);
        await expect(page.locator('html')).toHaveAttribute('data-font-preset', preset);
        const brokenFonts = await page.evaluate(async () => {
          await document.fonts.ready;
          const broken: string[] = [];
          document.fonts.forEach((f) => {
            if (f.status === 'error') broken.push(`${f.family}:${f.weight}`);
          });
          return broken;
        });
        expect(brokenFonts, `Broken fonts in preset ${preset}`).toEqual([]);
      }
      await page.getByTestId('font-preset-select').selectOption('native');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('toolbar-tools-menu')).toBeHidden();

      // Verify landmarks & zero overflow / overlap
      await expect(page.getByRole('banner')).toBeVisible();
      await expect(page.getByRole('main')).toBeVisible();
      await expect(page.getByLabel('Workspace Navigator')).toBeVisible();
      await expect(page.getByLabel('Context Inspector')).toBeVisible();
      await expect(page.getByRole('contentinfo')).toBeVisible();

      await assertCleanLayoutAndNoOverlap(page, `Light ${width}x${height}`);
    });
  });
}

// ============================================================================
// 2. Fixture Switching Across Core Biomedical Workspaces
// ============================================================================

test.describe('Biomedical Fixture Switching & Domain Verification', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('verifies 4PL IC50, Nested SuperPlot, Kaplan-Meier Survival, and Column/Grouped Points ± SD defaults', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);

    // --- 2a. 4PL/5PL IC50 Dose-Response w/ Profile-Likelihood CI + ROUT Exclusion ---
    await selectFixture(page, 'dose-response-4pl');
    const paper = page.getByTestId('paper-sheet');
    await expect(paper.locator('svg.sc-scene-svg [data-role="fit-curve"]')).toHaveCount(2);
    await expect(paper.locator('svg.sc-scene-svg [data-role="ec50-node"]')).toHaveCount(2);
    await expect(paper.locator('svg.sc-scene-svg [data-role="excluded-point"]')).toHaveCount(1);
    expect(await paper.locator('svg.sc-scene-svg [data-role="data-point"]').count()).toBeGreaterThan(20);
    await expect(page.getByTestId('status-exclusions-pill')).toContainText('1 excluded');

    // Verify Curve Inspector Equation dropdown on Axes & Fit tab resolves alias log_inhibitor_4pl -> canonical dose_response_4pl_log_inhibitor
    await page.getByTestId('inspector-tab-axes-fit').click();
    const inspectorEqSelect = page.locator('[data-section-id="curve"] select').first();
    await expect(inspectorEqSelect).toHaveValue('dose_response_4pl_log_inhibitor');

    // Inspect Analysis view: Hero KPI summary cards + 3 segmented sub-tabs (Results, Diagnostics & Assumptions, Settings)
    await page.getByTestId('nav-analyses-an-4pl').click();
    const analysisView = page.getByTestId('analysis-view');
    await expect(analysisView.getByTestId('analysis-kpi-strip')).toBeVisible();
    await expect(analysisView.locator('.sc-kpi-card')).toHaveCount(4);
    await expect(analysisView.getByTestId('analysis-tab-results')).toHaveAttribute('aria-selected', 'true');
    await expect(analysisView.getByLabel('Nonlinear curve equation')).toHaveValue(
      'dose_response_4pl_log_inhibitor',
    );
    await expect(analysisView).toContainText('Profile-Likelihood 95% CI');
    await expect(analysisView).toContainText('Converged');
    await expect(analysisView).toContainText('LogIC50');
    await expect(analysisView).toContainText('1 excl.');
    await expect(analysisView).toContainText('Model Comparison');

    // Switch through Diagnostics & Assumptions and Settings sub-tabs cleanly
    await analysisView.getByTestId('analysis-tab-diagnostics').click();
    await expect(analysisView.getByTestId('analysis-tab-diagnostics')).toHaveAttribute('aria-selected', 'true');
    await expect(analysisView).toContainText(/ROUT|Runs|Outlier|Exclu/i);
    await analysisView.getByTestId('analysis-tab-settings').click();
    await expect(analysisView.getByTestId('analysis-tab-settings')).toHaveAttribute('aria-selected', 'true');
    await expect(analysisView).toContainText(/Confidence|Weighting|Constraints/i);
    await analysisView.getByTestId('analysis-tab-results').click();
    await expect(analysisView.getByTestId('analysis-tab-results')).toHaveAttribute('aria-selected', 'true');

    // Inspect Data Table: ROUT exclusion badge & strikethrough cell
    await page.getByTestId('nav-tables-tbl-dose-response').click();
    await expect(page.getByTestId('grid-exclusion-count')).toContainText('1 excluded (non-destructive)');
    await expect(page.locator('.sc-grid-cell.excluded')).toHaveCount(1);

    // --- 2b. Nested SuperPlot (Lord et al., JCB 2020) ---
    await selectFixture(page, 'nested-superplot');
    const techDots = paper.locator('svg.sc-scene-svg [data-role="technical-point"]');
    expect(await techDots.count()).toBeGreaterThanOrEqual(60);
    const firstDotOpacity = await techDots.first().getAttribute('fill-opacity');
    expect(Number(firstDotOpacity ?? '1')).toBeLessThan(1);

    // 3 conditions × 3 biological donors = 9 bold replicate means
    await expect(paper.locator('svg.sc-scene-svg [data-role="bio-replicate-mean"]')).toHaveCount(9);
    expect(await paper.locator('svg.sc-scene-svg [data-role="significance-bracket"]').count()).toBeGreaterThanOrEqual(1);

    // Verify SuperPlot legend does NOT collide with significance brackets & X-axis labels do not collide
    const superplotOverlap = await paper.locator('svg.sc-scene-svg').evaluate((svg) => {
      const legendEl = svg.querySelector('[data-role="legend"]');
      const brackets = Array.from(svg.querySelectorAll('[data-role="significance-bracket"]'));
      let legendHitsBracket = false;
      if (legendEl) {
        const lr = legendEl.getBoundingClientRect();
        for (const br of brackets) {
          const brRect = br.getBoundingClientRect();
          const overlapX = Math.min(lr.right, brRect.right) - Math.max(lr.left, brRect.left);
          const overlapY = Math.min(lr.bottom, brRect.bottom) - Math.max(lr.top, brRect.top);
          if (overlapX > 2 && overlapY > 2) legendHitsBracket = true;
        }
      }
      const tickTexts = Array.from(svg.querySelectorAll('#layer-axes text')).filter(
        (t) =>
          !t.getAttribute('data-role') &&
          !t.getAttribute('transform') &&
          ['Vehicle', '1 µM Cpd X', '10 µM Cpd X'].includes((t.textContent ?? '').trim()),
      );
      const tickRects = tickTexts.map((t) => t.getBoundingClientRect()).sort((a, b) => a.left - b.left);
      let xTicksCollide = false;
      for (let i = 1; i < tickRects.length; i++) {
        if (tickRects[i - 1].right > tickRects[i].left - 1) xTicksCollide = true;
      }
      return { legendHitsBracket, xTicksCollide, tickCount: tickRects.length };
    });
    expect(superplotOverlap.tickCount).toBe(3);
    expect(superplotOverlap.legendHitsBracket).toBe(false);
    expect(superplotOverlap.xTicksCollide).toBe(false);

    // Verify Nested ANOVA analysis view
    await page.getByTestId('nav-analyses-an-nested').click();
    await expect(analysisView).toContainText('Hierarchical Nested Model');
    await expect(analysisView).toContainText('Biological-Level df');
    await expect(analysisView).toContainText('Never pseudoreplicated');
    await expect(analysisView).toContainText('Intraclass Correlation (ICC)');
    await expect(analysisView).toContainText('Post-Hoc Multiple Comparisons');

    // --- 2c. Kaplan-Meier Survival (step curves + censoring ticks + risk table) ---
    await selectFixture(page, 'kaplan-meier-survival');
    await expect(paper.locator('svg.sc-scene-svg [data-role="survival-curve"]')).toHaveCount(2);
    expect(await paper.locator('svg.sc-scene-svg [data-role="censor-tick"]').count()).toBeGreaterThanOrEqual(8);
    await expect(paper.locator('svg.sc-scene-svg [data-role="risk-table-header"]')).toHaveCount(1);
    await expect(paper.locator('svg.sc-scene-svg [data-role="risk-table-arm"]')).toHaveCount(2);
    expect(await paper.locator('svg.sc-scene-svg [data-role="risk-table-cell"]').count()).toBeGreaterThanOrEqual(6);
    expect(await paper.locator('svg.sc-scene-svg [data-role="survival-stat-callout"]').count()).toBeGreaterThanOrEqual(1);

    await page.getByTestId('nav-analyses-an-km').click();
    await expect(analysisView).toContainText('Kaplan–Meier Survival Analysis');
    await expect(analysisView).toContainText('Mantel-Haenszel HR');
    await expect(analysisView).toContainText('Brookmeyer-Crowley 95% CI');

    // --- 2d. Column & Grouped plots default to Individual Points overlaid on Mean ± SD ---
    await selectFixture(page, 'qpcr-quantstudio');
    await page.getByTestId('inspector-tab-style').click();
    await expect(page.getByTestId('rep-points_mean_sd')).toHaveClass(/active/);
    await expect(page.getByTestId('canvas-rep-points_mean_sd')).toHaveClass(/active/);
    await expect(page.getByTestId('status-bar')).toContainText('points mean sd');
    expect(await paper.locator('svg.sc-scene-svg [data-role="data-point"]').count()).toBeGreaterThanOrEqual(6);
    expect(await paper.locator('svg.sc-scene-svg [data-role="summary-center"]').count()).toBeGreaterThanOrEqual(3);
    await expect(paper.locator('svg.sc-scene-svg [data-role="bar"]')).toHaveCount(0);

    await selectFixture(page, 'flowcyto-pzfx');
    await expect(page.getByTestId('rep-points_mean_sd')).toHaveClass(/active/);
    expect(await paper.locator('svg.sc-scene-svg [data-role="data-point"]').count()).toBeGreaterThan(20);
    await expect(paper.locator('svg.sc-scene-svg [data-role="bar"]')).toHaveCount(0);

    // --- 2e. Smoke-check REML Mixed-Effects & ROC Diagnostic ---
    await selectFixture(page, 'two-way-rm-missing');
    await page.getByTestId('nav-analyses-an-reml').click();
    await expect(analysisView).toContainText('REML Mixed-Effects Model');
    await expect(analysisView).toContainText('REML Variance Components');

    await selectFixture(page, 'roc-diagnostic');
    await expect(paper.locator('svg.sc-scene-svg [data-role="roc-curve"]')).toHaveCount(1);
    await expect(paper.locator('svg.sc-scene-svg [data-role="roc-youden-cutoff"]')).toHaveCount(1);
  });
});

// ============================================================================
// 3. Live DataGrid Editing, Non-Destructive Exclude with Reason, & Undo/Redo
// ============================================================================

test.describe('Live DataGrid Editing, Exclusion Audit & Undo/Redo', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('edits cell & excludes with reason -> reactively updates stats & SVG -> restores via Undo/Redo', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'dose-response-4pl');

    // Capture baseline SVG curve polyline points & Analysis LogIC50
    const paper = page.getByTestId('paper-sheet');
    const initialCurvePts = await paper
      .locator('svg.sc-scene-svg [data-role="fit-curve"]')
      .first()
      .getAttribute('points');
    expect(initialCurvePts).toBeTruthy();

    await page.getByTestId('nav-analyses-an-4pl').click();
    const logIc50Cell = page
      .getByTestId('analysis-view')
      .locator('tr', { hasText: 'LogIC50' })
      .first()
      .locator('td')
      .nth(1);
    const initialLogIc50 = (await logIc50Cell.innerText()).trim();

    // Open DataGrid and edit Row 5 (index 4), Compound A Rep 1 (col index 1 in data cells -> td index 2 because col 0 is row #)
    await page.getByTestId('nav-tables-tbl-dose-response').click();
    const targetCell = page.locator('.sc-grid-table tbody tr').nth(4).locator('td.sc-grid-cell').nth(1);
    const originalVal = (await targetCell.innerText()).trim();
    expect(originalVal).toBe('64.5');

    await targetCell.dblclick();
    const editor = targetCell.locator('input.sc-grid-cell-editor');
    await expect(editor).toBeVisible();
    await editor.fill('18.2');
    await editor.press('Enter');
    await waitForDagSettled(page);

    await expect(targetCell).toHaveText('18.2');
    await expect(page.getByTestId('undo-btn')).toBeEnabled();

    // Verify downstream analysis updated reactively
    await page.getByTestId('nav-analyses-an-4pl').click();
    const editedLogIc50 = (await logIc50Cell.innerText()).trim();
    expect(editedLogIc50).not.toBe(initialLogIc50);

    // Verify downstream SVG curve polyline updated reactively
    await page.getByTestId('nav-graphs-plot-ic50').click();
    const editedCurvePts = await paper
      .locator('svg.sc-scene-svg [data-role="fit-curve"]')
      .first()
      .getAttribute('points');
    expect(editedCurvePts).not.toBe(initialCurvePts);

    // Right-click a data cell in DataGrid -> Exclude with Reason
    await page.getByTestId('nav-tables-tbl-dose-response').click();
    const exclTarget = page.locator('.sc-grid-table tbody tr').nth(3).locator('td.sc-grid-cell').nth(1);
    await exclTarget.click({ button: 'right' });
    await expect(page.getByTestId('grid-context-menu')).toBeVisible();
    await page.getByTestId('ctx-exclude-cell').click();

    const exclDialog = page.getByTestId('exclude-reason-dialog');
    await expect(exclDialog).toBeVisible();
    const reasonInput = exclDialog.locator('input.sc-input');
    await reasonInput.fill('Evaporated edge well on plate scan');
    await exclDialog.getByRole('button', { name: 'Exclude Cell' }).click();
    await waitForDagSettled(page);

    // Verify non-destructive exclusion reflected in cell, badge, formula bar, and SVG
    await expect(exclTarget).toHaveClass(/excluded/);
    await expect(exclTarget).toHaveText('86.2'); // Raw value preserved!
    await expect(page.getByTestId('grid-exclusion-count')).toContainText('2 excluded (non-destructive)');
    await expect(page.getByTestId('formula-exclusion-reason')).toContainText(
      'Evaporated edge well on plate scan',
    );

    await page.getByTestId('nav-graphs-plot-ic50').click();
    await expect(paper.locator('svg.sc-scene-svg [data-role="excluded-point"]')).toHaveCount(2);

    // Undo via keyboard shortcut (Control+z) -> exclusion reverts back to 1
    await page.locator('body').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+z');
    await waitForDagSettled(page);
    await expect(paper.locator('svg.sc-scene-svg [data-role="excluded-point"]')).toHaveCount(1);
    await expect(page.getByTestId('redo-btn')).toBeEnabled();

    // Redo via Meta+Shift+z -> exclusion returns to 2
    await page.keyboard.press('Meta+Shift+z');
    await waitForDagSettled(page);
    await expect(paper.locator('svg.sc-scene-svg [data-role="excluded-point"]')).toHaveCount(2);

    // Undo twice via Meta+z -> reverts exclusion AND cell edit back to original curve & value
    await page.keyboard.press('Meta+z');
    await waitForDagSettled(page);
    await page.keyboard.press('Meta+z');
    await waitForDagSettled(page);

    const restoredCurvePts = await paper
      .locator('svg.sc-scene-svg [data-role="fit-curve"]')
      .first()
      .getAttribute('points');
    expect(restoredCurvePts).toBe(initialCurvePts);

    await page.getByTestId('nav-tables-tbl-dose-response').click();
    await expect(targetCell).toHaveText(originalVal);
  });
});

// ============================================================================
// 4. Weissgerber Guardrail Quick-Fix (Bar-only -> Guardrail -> points_mean_sd)
// ============================================================================

test.describe('Weissgerber Guardrail Ribbon Quick-Fix', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('triggers Weissgerber small-n bar guardrail and fixes back to points_mean_sd in 1 click', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'qpcr-quantstudio');

    const paper = page.getByTestId('paper-sheet');
    await expect(page.getByTestId('guardrail-small_n_bar_hides_points')).toHaveCount(0);

    // Switch Column plot to Bar-only
    await page.getByTestId('rep-bar_only').click();
    await waitForDagSettled(page);

    await expect(page.getByTestId('rep-bar_only')).toHaveClass(/active/);
    expect(await paper.locator('svg.sc-scene-svg [data-role="bar"]').count()).toBeGreaterThanOrEqual(3);
    await expect(paper.locator('svg.sc-scene-svg [data-role="data-point"]')).toHaveCount(0);

    // Verify Weissgerber guardrail pill appears with 1-click quick-fix button
    const guardrail = page.getByTestId('guardrail-small_n_bar_hides_points');
    await expect(guardrail).toBeVisible();
    const fixBtn = page.getByTestId('guardrail-fix-small_n_bar_hides_points');
    await expect(fixBtn).toBeVisible();

    // Click 1-click quick-fix -> switches back to points_mean_sd
    await fixBtn.click();
    await waitForDagSettled(page);

    await expect(page.getByTestId('rep-points_mean_sd')).toHaveClass(/active/);
    await expect(page.getByTestId('guardrail-small_n_bar_hides_points')).toHaveCount(0);
    expect(await paper.locator('svg.sc-scene-svg [data-role="data-point"]').count()).toBeGreaterThanOrEqual(6);
    await expect(paper.locator('svg.sc-scene-svg [data-role="bar"]')).toHaveCount(0);
  });
});

// ============================================================================
// 5. Direct Manipulation on PlotCanvas (Drag Bracket & Legend + Double-Click Focus)
// ============================================================================

test.describe('PlotCanvas Direct Manipulation & Double-Click Inspector Focus', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('drags significance bracket & legend with live updates and Undo support', async ({ page }) => {
    await page.goto('/');
    await waitForDagSettled(page);

    // --- 5a. Drag a significance bracket on Nested SuperPlot (with live coordinate readout!) ---
    await selectFixture(page, 'nested-superplot');
    const paper = page.getByTestId('paper-sheet');
    await expect(page.getByTestId('canvas-float-bar')).toBeVisible();
    const bracketHandle = paper.locator('[data-testid^="drag-bracket-"]').first();
    await expect(bracketHandle).toBeVisible();

    const bracketSvgPoly = paper
      .locator('svg.sc-scene-svg [data-role="significance-bracket"] polyline')
      .first();
    const beforeBracketPoints = await bracketSvgPoly.getAttribute('points');
    expect(beforeBracketPoints).toBeTruthy();

    const bBox = (await bracketHandle.boundingBox())!;
    await page.mouse.move(bBox.x + bBox.width / 2, bBox.y + bBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(bBox.x + bBox.width / 2, bBox.y + bBox.height / 2 - 26, { steps: 10 });
    await expect(page.getByTestId('drag-coord-badge')).toBeVisible();
    await expect(page.getByTestId('drag-coord-badge')).toContainText('mm');
    await page.mouse.up();
    await waitForDagSettled(page);
    await expect(page.getByTestId('drag-coord-badge')).toHaveCount(0);

    const afterBracketPoints = await bracketSvgPoly.getAttribute('points');
    expect(afterBracketPoints).not.toBe(beforeBracketPoints);

    // Verify bracket drag is undoable
    await page.getByTestId('undo-btn').click();
    await waitForDagSettled(page);
    expect(await bracketSvgPoly.getAttribute('points')).toBe(beforeBracketPoints);

    // --- 5b. Drag Legend on 4PL IC50 (with live coordinate badge!) ---
    await selectFixture(page, 'dose-response-4pl');

    const legendHandle = paper.getByTestId('drag-legend');
    await expect(legendHandle).toBeVisible();
    const legendSvg = paper.locator('svg.sc-scene-svg [data-role="legend"]').first();
    const origLegXAttr = await legendSvg.getAttribute('data-xmm');
    const origLegYAttr = await legendSvg.getAttribute('data-ymm');
    expect(origLegXAttr).not.toBeNull();
    expect(origLegYAttr).not.toBeNull();
    const origLegX = Number(origLegXAttr);
    const origLegY = Number(origLegYAttr);
    const origLegBox = (await legendSvg.boundingBox())!;

    const lBox = (await legendHandle.boundingBox())!;
    await page.mouse.move(lBox.x + lBox.width / 2, lBox.y + lBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(lBox.x + lBox.width / 2 - 75, lBox.y + lBox.height / 2 + 55, { steps: 10 });
    await expect(page.getByTestId('drag-coord-badge')).toBeVisible();
    await page.mouse.up();
    await waitForDagSettled(page);

    const movedLegX = Number(await legendSvg.getAttribute('data-xmm'));
    const movedLegY = Number(await legendSvg.getAttribute('data-ymm'));
    const movedLegBox = (await legendSvg.boundingBox())!;
    expect(Math.hypot(movedLegX - origLegX, movedLegY - origLegY)).toBeGreaterThan(3);
    expect(Math.hypot(movedLegBox.x - origLegBox.x, movedLegBox.y - origLegBox.y)).toBeGreaterThan(15);
    await page.getByTestId('inspector-tab-style').click();
    await expect(page.locator('[data-section-id="legend"] .sc-badge')).toHaveText('custom');

    // Verify legend drag is undoable
    await page.getByTestId('undo-btn').click();
    await waitForDagSettled(page);
    expect(Number(await legendSvg.getAttribute('data-xmm'))).toBeCloseTo(origLegX, 1);
    expect(Number(await legendSvg.getAttribute('data-ymm'))).toBeCloseTo(origLegY, 1);
  });

  test('verifies Inspector 3-tab panel, visual thumbnails, palette swatches, and double-click auto-tab focus', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'dose-response-4pl');

    const paper = page.getByTestId('paper-sheet');
    const styleTab = page.getByTestId('inspector-tab-style');
    const axesFitTab = page.getByTestId('inspector-tab-axes-fit');
    const exportTab = page.getByTestId('inspector-tab-export');

    // Verify 3 Inspector tabs + visual palette swatch rows on Style tab
    await expect(styleTab).toHaveAttribute('aria-selected', 'true');
    await expect(axesFitTab).toBeVisible();
    await expect(exportTab).toBeVisible();
    expect(await page.locator('.sc-swatch-row').count()).toBeGreaterThanOrEqual(6);
    await page.getByTestId('palette-nature_npg').click();
    await expect(page.getByTestId('palette-nature_npg')).toHaveClass(/active/);

    // Double-click X axis title while on Style tab -> auto-switches to Axes & Fit and expands X Axis!
    await paper.locator('svg.sc-scene-svg [data-role="axis-x-title"]').dblclick();
    await expect(axesFitTab).toHaveAttribute('aria-selected', 'true');
    const xAxisTrigger = page.locator('[data-section-id="x_axis"] .sc-section-trigger');
    await expect(xAxisTrigger).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('context-inspector')).toContainText('axis_x');

    // Double-click Y axis title -> Inspector Y Axis section expands & focuses
    const yAxisTrigger = page.locator('[data-section-id="y_axis"] .sc-section-trigger');
    await paper.locator('svg.sc-scene-svg [data-role="axis-y-title"]').dblclick();
    await expect(axesFitTab).toHaveAttribute('aria-selected', 'true');
    await expect(yAxisTrigger).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('context-inspector')).toContainText('axis_y');

    // Collapse Curve section, switch back to Style tab, then double-click EC50 node -> auto-switches to Axes & Fit & expands Curve!
    const curveTrigger = page.locator('[data-section-id="curve"] .sc-section-trigger');
    if ((await curveTrigger.getAttribute('aria-expanded')) === 'true') {
      await curveTrigger.click();
    }
    await expect(curveTrigger).toHaveAttribute('aria-expanded', 'false');
    await styleTab.click();
    await expect(styleTab).toHaveAttribute('aria-selected', 'true');

    await paper.locator('svg.sc-scene-svg [data-role="ec50-node"]').first().dblclick({ force: true });
    await expect(axesFitTab).toHaveAttribute('aria-selected', 'true');
    await expect(curveTrigger).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('context-inspector')).toContainText('curve');

    // Double-click a data point while on Axes & Fit -> auto-switches to Style & expands Representation (with visual tiles!)
    await paper.locator('svg.sc-scene-svg [data-role="data-point"]').first().dblclick({ force: true });
    await expect(styleTab).toHaveAttribute('aria-selected', 'true');
    const repTrigger = page.locator('[data-section-id="representation"] .sc-section-trigger');
    await expect(repTrigger).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('context-inspector')).toContainText('series');

    // Check visual style thumbnail grid on Column plot
    await selectFixture(page, 'qpcr-quantstudio');
    expect(await page.locator('.sc-visual-tile').count()).toBeGreaterThanOrEqual(6);
  });
});

// ============================================================================
// 6. Multi-Panel Figure Composer (Nature 2-col 183mm, Badges a/b, CVD Simulator)
// ============================================================================

test.describe('Multi-Panel Figure Composer & Colorblind Vision Simulator', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('switches Nature 2-col (183mm) preset, applies 1-click Auto-Layout grids, renders panel badges a & b, and toggles floating Deuteranopia CVD preview', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'showcase-multipanel');

    // Navigate to Multi-Panel Figure Composer
    await page.getByTestId('nav-layouts-layout-fig1').click();
    const composer = page.getByTestId('figure-composer');
    await expect(composer).toBeVisible();
    await expect(page.getByTestId('composer-float-bar')).toBeVisible();

    const presetSelect = page.getByTestId('composer-journal-preset');
    // Switch away to Cell 2-col (174mm), then back to Nature 2-col (183mm) via visual preset pill
    await presetSelect.selectOption('cell-2col');
    await expect(page.getByTestId('status-bar')).toContainText('174 ×');
    await page.getByTestId('composer-preset-nature-2col').click();
    await expect(presetSelect).toHaveValue('nature-2col');
    await expect(page.getByTestId('status-bar')).toContainText('183 ×');
    await expect(page.getByTestId('status-bar')).toContainText('nature-2col');

    // Test 1-click Auto-Layout grid buttons (2x1 stacked -> 1x2 side-by-side -> Auto-Fit)
    const artboard = page.getByTestId('composer-artboard');
    const beforeAutoSvg = await artboard.locator('svg.sc-scene-svg').innerHTML();
    await page.getByTestId('composer-layout-2x1').click();
    await expect(page.getByTestId('studio-toast')).toContainText(/2×1|grid|layout/i);
    const stackedSvg = await artboard.locator('svg.sc-scene-svg').innerHTML();
    expect(stackedSvg).not.toBe(beforeAutoSvg);
    await page.getByTestId('composer-layout-1x2').click();
    await page.getByTestId('composer-layout-autofit').click();

    // Verify panel badges "a" and "b"
    const labels = artboard.locator('svg.sc-scene-svg [data-role="panel-label"]');
    await expect(labels).toHaveCount(2);
    expect(await labels.allTextContents()).toEqual(['a', 'b']);

    // Capture normal-vision SVG, then toggle Deuteranopia Colorblind Vision Simulator via floating pill bar
    const normalSvg = await artboard.locator('svg.sc-scene-svg').innerHTML();
    await page.getByTestId('composer-cvd-deuteranopia').click();

    await expect(page.getByTestId('composer-cvd-deuteranopia')).toHaveClass(/active/);
    await expect(page.getByTestId('status-bar')).toContainText('CVD Preview: deuteranopia');
    const deutSvg = await artboard.locator('svg.sc-scene-svg').innerHTML();
    expect(deutSvg).not.toBe(normalSvg);

    // Non-destructive reset back to Normal Vision restores exact SVG
    await page.getByTestId('composer-cvd-none').click();
    await expect(page.getByTestId('status-bar')).not.toContainText('CVD Preview:');
    expect(await artboard.locator('svg.sc-scene-svg').innerHTML()).toBe(normalSvg);
  });
});

// ============================================================================
// 7. Exports (SVG, Vector PDF 1.4, PNG 300 DPI) & All Specialized Modals
// ============================================================================

test.describe('Publication Exports & Specialized Modals', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('downloads valid SVG, Vector PDF 1.4, and PNG 300 DPI files', async ({ page }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'dose-response-4pl');

    // SVG export via minimalist PlotCanvas Export ▾ popover
    await page.getByTestId('canvas-export-trigger').click();
    const [svgDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('canvas-export-svg').click(),
    ]);
    expect(svgDownload.suggestedFilename()).toMatch(/\.svg$/);
    expect(await svgDownload.failure()).toBeNull();
    const svgPath = await svgDownload.path();
    const svgText = fs.readFileSync(svgPath!, 'utf8');
    expect(svgText).toContain('<svg');
    expect(svgText).toContain('layer-fit-curves');
    await expect(page.getByTestId('studio-toast')).toContainText(/SVG|Exported/i);

    // Vector PDF 1.4 export via PlotCanvas Export ▾ popover
    await page.getByTestId('canvas-export-trigger').click();
    const [pdfDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('canvas-export-pdf').click(),
    ]);
    expect(pdfDownload.suggestedFilename()).toMatch(/\.pdf$/);
    expect(await pdfDownload.failure()).toBeNull();
    const pdfBytes = fs.readFileSync((await pdfDownload.path())!);
    expect(pdfBytes.subarray(0, 8).toString('ascii')).toBe('%PDF-1.4');
    expect(pdfBytes.toString('latin1')).toContain('%%EOF');

    // PNG 300 DPI export from Inspector Export tab
    await page.getByTestId('inspector-tab-export').click();
    const [pngDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('context-inspector').getByRole('button', { name: 'PNG 300 DPI' }).click(),
    ]);
    expect(pngDownload.suggestedFilename()).toMatch(/\.png$/);
    expect(await pngDownload.failure()).toBeNull();
    const pngBytes = fs.readFileSync((await pngDownload.path())!);
    expect(Array.from(pngBytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(pngBytes.length).toBeGreaterThan(10_000);
  });

  test('verifies Command Palette (⌘K/Ctrl+K), 4-Step Segmented Workflow Bar, and Toast Stack', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'showcase-multipanel');

    // 1. 4-Step Segmented Workflow Bar: Data -> Analyze -> Plot -> Compose
    const stepData = page.getByTestId('workflow-step-data');
    const stepAnalyze = page.getByTestId('workflow-step-analyze');
    const stepPlot = page.getByTestId('workflow-step-plot');
    const stepCompose = page.getByTestId('workflow-step-compose');

    await stepData.click();
    await expect(stepData).toHaveAttribute('aria-current', 'step');
    await expect(page.getByTestId('data-grid')).toBeVisible();

    await stepAnalyze.click();
    await expect(stepAnalyze).toHaveAttribute('aria-current', 'step');
    await expect(page.getByTestId('analysis-view')).toBeVisible();

    await stepPlot.click();
    await expect(stepPlot).toHaveAttribute('aria-current', 'step');
    await expect(page.getByTestId('plot-canvas')).toBeVisible();

    await stepCompose.click();
    await expect(stepCompose).toHaveAttribute('aria-current', 'step');
    await expect(page.getByTestId('figure-composer')).toBeVisible();

    // 2. Command Palette open via Ctrl+K, fuzzy search, Arrow navigation & Enter execution
    await page.keyboard.press('Control+k');
    const palette = page.getByTestId('command-palette');
    await expect(palette).toBeVisible();
    const input = page.getByTestId('command-palette-input');
    await expect(input).toBeFocused();

    // Fuzzy search for "Cell Migration SuperPlot" fixture and execute via keyboard Enter
    await input.fill('Cell Migration SuperPlot');
    await expect(palette.getByTestId('cmdk-item-fixture-nested-superplot')).toBeVisible();
    await input.press('Enter');
    await expect(palette).toBeHidden();
    await waitForDagSettled(page);
    await expect(page.getByTestId('fixture-switcher')).toHaveValue('nested-superplot');
    await expect(page.getByTestId('studio-toast')).toBeVisible();

    // Re-open via toolbar ⌘K button, search "toggle light", ArrowDown/ArrowUp & Enter to toggle Dark mode
    await page.getByTestId('toolbar-cmdk-btn').click();
    await expect(palette).toBeVisible();
    await input.fill('toggle light');
    await expect(palette.getByTestId('cmdk-item-tool-theme')).toBeVisible();
    await input.press('Enter');
    await expect(palette).toBeHidden();
    await expect(page.getByTestId('sigcurve-studio')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByTestId('studio-toast')).toContainText(/Dark Graphite/i);

    // Open via Meta+k and close with Escape
    await page.keyboard.press('Meta+k');
    await expect(palette).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
  });

  test('verifies New Table & Analyze card-grid modals, Verify Math (45/45), Eject R/Python, Methods, Import Wizard, 3-tab Notion ELN, and 2-tab Agent Hub modals', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'dose-response-4pl');

    // 0a. Clean 2×4 card-grid New Table Modal (via Navigator + button)
    await page.getByRole('button', { name: 'New Data Table' }).click();
    const newTableModal = page.getByTestId('new-table-modal');
    await expect(newTableModal).toBeVisible();
    await expect(newTableModal.getByTestId('new-table-grid').locator('.sc-choice-card')).toHaveCount(8);
    await page.keyboard.press('Escape');
    await expect(newTableModal).toBeHidden();

    // 0b. Clean card-grid Run Analysis Modal with "Recommended" strip
    await openToolsMenu(page);
    await page.getByTestId('toolbar-analyze-btn').click();
    const analyzeModal = page.getByTestId('analyze-dialog');
    await expect(analyzeModal).toBeVisible();
    await expect(analyzeModal.getByTestId('analyze-recommended')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(analyzeModal).toBeHidden();

    // 1. Verify Math Modal (45/45 self-test passing)
    await openToolsMenu(page);
    await page.getByTestId('toolbar-verify-btn').click();
    const verifyModal = page.getByTestId('verify-math-modal');
    await expect(verifyModal).toBeVisible();
    await expect(verifyModal.getByTestId('verify-summary')).toContainText('PASS', { timeout: 15_000 });
    await expect(verifyModal.getByTestId('verify-summary')).toContainText('45 / 45 checks passed');
    await page.keyboard.press('Escape');
    await expect(verifyModal).toBeHidden();

    // 2. Eject to Code (both R and Python tabs)
    await openToolsMenu(page);
    await page.getByTestId('toolbar-code-btn').click();
    const codeModal = page.getByTestId('code-eject-modal');
    await expect(codeModal).toBeVisible();
    const codePreview = codeModal.getByTestId('eject-code-preview');
    await expect(codeModal.getByTestId('eject-tab-r')).toHaveClass(/active/);
    await expect(codePreview).toContainText(/ggplot|drc|library\(/);
    await codeModal.getByTestId('eject-tab-python').click();
    await expect(codeModal.getByTestId('eject-tab-python')).toHaveClass(/active/);
    await expect(codePreview).toContainText(/import numpy|matplotlib|scipy/);
    await page.keyboard.press('Escape');
    await expect(codeModal).toBeHidden();

    // 3. Copy Methods Paragraph Modal
    await openToolsMenu(page);
    await page.getByTestId('toolbar-methods-btn').click();
    const methodsModal = page.getByTestId('methods-modal');
    await expect(methodsModal).toBeVisible();
    const methodsText = await methodsModal.getByTestId('methods-prose-text').inputValue();
    expect(methodsText.length).toBeGreaterThan(120);
    expect(methodsText).toMatch(/4PL|four-parameter|profile-likelihood|IC50/i);
    expect(methodsText).toMatch(/exclud|ROUT/i);
    await page.keyboard.press('Escape');
    await expect(methodsModal).toBeHidden();

    // 4. Import Wizard Modal (3-step stepper + FlowCyto .pzfx, QuantStudio ΔΔCt, BioTek OVRFLW)
    await page.getByTestId('toolbar-import-btn').click();
    const importModal = page.getByTestId('import-wizard-modal');
    await expect(importModal).toBeVisible();
    await expect(importModal.getByTestId('import-stepper')).toBeVisible();

    await importModal.getByTestId('sample-flowcyto-pzfx').click();
    await expect(importModal.getByTestId('import-dry-run-preview')).toContainText('FlowCyto');
    await expect(importModal.getByTestId('import-dry-run-preview')).toContainText('grouped');

    await importModal.getByTestId('sample-quantstudio').click();
    await expect(importModal.getByTestId('qpcr-ddct-builder')).toBeVisible();
    await expect(importModal.getByTestId('qpcr-ddct-builder')).toContainText('Reference Gene');

    await importModal.getByTestId('sample-biotek').click();
    await expect(importModal.getByTestId('import-dry-run-preview')).toContainText('OVRFLW');
    await page.keyboard.press('Escape');
    await expect(importModal).toBeHidden();

    // 5. 3-Tab Notion ELN Modal (Copy Markdown | Live Embed | Direct Publish)
    await openToolsMenu(page);
    await page.getByTestId('toolbar-notion-btn').click();
    const notionModal = page.getByTestId('notion-modal');
    await expect(notionModal).toBeVisible();
    await expect(notionModal.getByTestId('notion-tab-markdown')).toHaveAttribute('aria-selected', 'true');
    await expect(notionModal.getByTestId('notion-markdown-preview')).toContainText('Kinase Inhibitor');
    await notionModal.getByTestId('notion-tab-embed').click();
    await expect(notionModal.getByTestId('notion-tab-embed')).toHaveAttribute('aria-selected', 'true');
    await expect(notionModal).toContainText('embed=notion');
    await notionModal.getByTestId('notion-tab-publish').click();
    await expect(notionModal.getByTestId('notion-tab-publish')).toHaveAttribute('aria-selected', 'true');
    await expect(notionModal.getByTestId('notion-direct-publish-btn')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(notionModal).toBeHidden();

    // 6. 2-Tab Agent Hub Modal (1-Click Setup + Copy Agent Prompt | Endpoints & CLI)
    await openToolsMenu(page);
    await page.getByTestId('toolbar-agent-btn').click();
    const agentModal = page.getByTestId('agent-hub-modal');
    await expect(agentModal).toBeVisible();
    await expect(agentModal).toContainText('ws://127.0.0.1:47841');
    await expect(agentModal).toContainText('http://127.0.0.1:47842/mcp');
    await expect(agentModal.getByTestId('agent-capabilities-badge')).toContainText(
      '37 Tools · 10 Resources · 7 Prompts · PNG Vision',
    );
    await expect(agentModal.getByTestId('agent-live-badge')).toBeVisible();
    await expect(agentModal.getByTestId('agent-prompt-nature')).toBeVisible();
    await expect(agentModal.getByTestId('agent-prompt-reviewer')).toBeVisible();
    await expect(agentModal.getByTestId('agent-prompt-notion')).toBeVisible();
    await expect(agentModal.getByTestId('agent-tab-setup')).toHaveAttribute('aria-selected', 'true');
    await expect(agentModal).toContainText('sigcurve install-agent all');
    await agentModal.getByTestId('agent-tab-endpoints').click();
    await expect(agentModal.getByTestId('agent-tab-endpoints')).toHaveAttribute('aria-selected', 'true');
    await expect(agentModal).toContainText('sigcurve-mcp');
    await page.keyboard.press('Escape');
    await expect(agentModal).toBeHidden();
  });
});

// ============================================================================
// 8. Dark Graphite Theme Toggle & Clean Layout at 1440x900 and 1280x800
// ============================================================================

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
] as const) {
  test.describe(`Dark Graphite Mode at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test('toggles Dark Graphite theme keeping white paper sheet invariant with clean layout', async ({
      page,
    }) => {
      await page.goto('/');
      await waitForDagSettled(page);

      const studio = page.getByTestId('sigcurve-studio');
      await expect(studio).toHaveAttribute('data-theme', 'light');

      await page.getByTestId('theme-toggle').click();
      await expect(studio).toHaveAttribute('data-theme', 'dark');

      // Dark Graphite chrome (#0c0c0e) while physical paper sheet remains pure white (#ffffff)
      await expect(studio).toHaveCSS('background-color', 'rgb(12, 12, 14)');
      await expect(page.getByTestId('paper-sheet')).toHaveCSS('background-color', 'rgb(255, 255, 255)');

      await assertCleanLayoutAndNoOverlap(page, `Dark PlotCanvas ${width}x${height}`);

      // Also check Multi-Panel Figure Composer in Dark Graphite Mode
      await page.getByTestId('nav-layouts-layout-fig1').click();
      await expect(page.getByTestId('composer-artboard')).toBeVisible();
      expect(
        await page.getByTestId('composer-artboard').evaluate((el) => getComputedStyle(el).backgroundColor),
      ).toBe('rgb(255, 255, 255)');
      await assertCleanLayoutAndNoOverlap(page, `Dark FigureComposer ${width}x${height}`);

      // Toggle back to Light Paper Mode
      await page.getByTestId('theme-toggle').click();
      await expect(studio).toHaveAttribute('data-theme', 'light');
    });
  });
}

// ============================================================================
// 9. Frameless ?embed=notion Interactive View
// ============================================================================

test.describe('Frameless ?embed=notion Mode', () => {
  test.use({ viewport: { width: 1024, height: 720 } });

  test('renders clean interactive SVG & stats with zero studio chrome', async ({ page }) => {
    await page.goto('/?embed=notion&fixture=dose-response-4pl');

    const embed = page.getByTestId('notion-embed-view');
    await expect(embed).toBeVisible();
    await expect(embed.locator('svg.sc-scene-svg [data-role="fit-curve"]')).toHaveCount(2);
    await expect(embed.getByTestId('notion-embed-stats')).toBeVisible();
    await expect(embed.getByRole('link', { name: 'Open in SigCurve' })).toBeVisible();

    // Strictly zero studio chrome
    await expect(page.getByTestId('top-toolbar')).toHaveCount(0);
    await expect(page.getByTestId('navigator-sidebar')).toHaveCount(0);
    await expect(page.getByTestId('context-inspector')).toHaveCount(0);
    await expect(page.getByTestId('status-bar')).toHaveCount(0);
    await expect(page.getByTestId('guardrail-ribbon')).toHaveCount(0);

    // Interactive theme & stats toggle work cleanly inside embed
    await embed.getByTestId('theme-toggle').click();
    await expect(embed).toHaveAttribute('data-theme', 'dark');
    await embed.getByRole('button', { name: 'Hide Stats' }).click();
    await expect(embed.getByTestId('notion-embed-stats')).toHaveCount(0);
  });
});

// ============================================================================
// 10. Auto-OS-Detecting /download/ Portal
// ============================================================================

test.describe('Auto-OS-Detecting /download/ Portal', () => {
  test.use({ viewport: { width: 1440, height: 900 }, allowGitHubReleaseApi: true });

  test('renders cleanly with OS detection, tab switching, direct release links, and theme toggle', async ({
    page,
  }) => {
    await page.goto('/download/');

    await expect(page.getByRole('heading', { name: 'Download SigCurve' })).toBeVisible();
    await expect(page.locator('#detected-text')).toContainText(/detected/i);

    // Verify all 4 OS tabs update primary download button & href cleanly
    const checks: Array<{ tabId: string; expectedFile: string }> = [
      { tabId: '#tab-mac', expectedFile: 'SigCurve-macOS.dmg' },
      { tabId: '#tab-windows', expectedFile: 'SigCurve-Windows-Setup.exe' },
      { tabId: '#tab-linux-x64', expectedFile: 'SigCurve-Linux-x64.deb' },
      { tabId: '#tab-linux-arm64', expectedFile: 'SigCurve-Linux-arm64.deb' },
    ];
    for (const { tabId, expectedFile } of checks) {
      await page.locator(tabId).click();
      await expect(page.locator(tabId)).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#primary-btn')).toHaveAttribute('href', new RegExp(expectedFile));
      await expect(page.locator('#steps-grid .step')).toHaveCount(3);
    }

    // Expand all direct installers & checksums table
    await page.locator('details.all-files summary').click();
    await expect(page.locator('.file-table')).toContainText('SigCurve-macOS.dmg');
    await expect(page.locator('.file-table')).toContainText('SigCurve-Windows-Setup.exe');
    await expect(page.locator('.file-table')).toContainText('SigCurve-Linux-x64.deb');
    await expect(page.locator('.file-table')).toContainText('SHA256SUMS.txt');

    // Theme toggle switches Light Paper <-> Dark Graphite cleanly
    const themeBtn = page.locator('#theme-toggle');
    await themeBtn.click();
    const afterToggle = await page.locator('html').getAttribute('data-theme');
    expect(['light', 'dark']).toContain(afterToggle);
    await themeBtn.click();
    expect(await page.locator('html').getAttribute('data-theme')).not.toBe(afterToggle);
  });
});

// ============================================================================
// 11. Publication-Quality 1440x900 Full-Window Screenshots (Light & Dark)
// ============================================================================

test.describe('Publication-Quality 1440x900 Screenshots', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('renders crisp Light Paper Mode and Dark Graphite Mode 1440x900 studio captures', async ({
    page,
  }, testInfo) => {
    const writeCommitted = process.env.CAPTURE_SCREENSHOTS === '1';
    const assetsDir = path.resolve(process.cwd(), 'assets');
    const brainDir = process.env.SCREENSHOT_BRAIN_DIR;

    // --- Light Paper Mode: Nested SuperPlot with clean canvas & Inspector ---
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'nested-superplot');
    await page.getByTestId('canvas-zoom-fit').click();
    await page.getByTestId('inspector-magic-copy').click();
    await expect(page.getByTestId('inspector-magic-apply-all')).toBeVisible();
    await expect(page.getByTestId('sigcurve-studio')).toHaveAttribute('data-theme', 'light');
    // Wait for ephemeral toast to clear before publication screenshot capture
    await expect(page.getByTestId('studio-toast')).toBeHidden({ timeout: 5_000 });
    await page.mouse.move(0, 0);

    const lightOut = writeCommitted
      ? path.join(assetsDir, 'screenshot-light.png')
      : testInfo.outputPath('screenshot-light.png');
    await page.screenshot({ path: lightOut, animations: 'disabled', caret: 'hide' });
    expect(fs.statSync(lightOut).size).toBeGreaterThan(20_000);
    if (brainDir) {
      fs.mkdirSync(brainDir, { recursive: true });
      fs.copyFileSync(lightOut, path.join(brainDir, 'screenshot-light.png'));
    }

    // --- Dark Graphite Mode: Multi-Panel Nature 2-Col Figure Composer + Inspector ---
    await selectFixture(page, 'showcase-multipanel');
    await page.getByTestId('theme-toggle').click();
    await expect(page.getByTestId('sigcurve-studio')).toHaveAttribute('data-theme', 'dark');
    await page.getByTestId('nav-layouts-layout-fig1').click();
    await expect(page.getByTestId('composer-artboard')).toBeVisible();
    // Use the available width and keep construction lines off the publication preview.
    await page.getByTestId('composer-grid-toggle').click();
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await page.mouse.move(0, 0);
    // Ensure toast fades out or doesn't obscure bottom-right before final capture
    await expect(page.getByTestId('studio-toast')).toBeHidden({ timeout: 5_000 });

    const darkOut = writeCommitted
      ? path.join(assetsDir, 'screenshot-dark.png')
      : testInfo.outputPath('screenshot-dark.png');
    await page.screenshot({ path: darkOut, animations: 'disabled', caret: 'hide' });
    expect(fs.statSync(darkOut).size).toBeGreaterThan(20_000);
    if (brainDir) {
      fs.copyFileSync(darkOut, path.join(brainDir, 'screenshot-dark.png'));
    }

    // --- Additional Visual QA Captures (Code Studio, Subscription AI Hub, Split View, Split + Assistant Drawer, Kaplan-Meier Risk Table) ---
    if (brainDir) {
      await page.getByTestId('theme-toggle').click();
      await expect(page.getByTestId('sigcurve-studio')).toHaveAttribute('data-theme', 'light');
      await selectFixture(page, 'dose-response-4pl');

      // Live 4-Tab Code Studio screenshot
      await openToolsMenu(page);
      await page.getByTestId('toolbar-code-btn').click();
      await expect(page.getByTestId('code-eject-modal')).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(page.getByTestId('studio-toast')).toBeHidden({ timeout: 5_000 });
      await page.screenshot({
        path: path.join(brainDir, 'screenshot-code-studio.png'),
        animations: 'disabled',
        caret: 'hide',
      });
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('code-eject-modal')).toBeHidden();

      // Subscription-First AI Hub screenshot
      await openToolsMenu(page);
      await page.getByTestId('toolbar-agent-btn').click();
      await expect(page.getByTestId('agent-hub-modal')).toBeVisible();
      await page.getByTestId('agent-tab-subscriptions').click();
      await expect(page.getByTestId('agent-panel-subscriptions')).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(page.getByTestId('studio-toast')).toBeHidden({ timeout: 5_000 });
      await page.screenshot({
        path: path.join(brainDir, 'screenshot-ai-subs.png'),
        animations: 'disabled',
        caret: 'hide',
      });
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('agent-hub-modal')).toBeHidden();

      await page.getByTestId('toolbar-split-btn').click();
      await expect(page.getByTestId('split-view-shell')).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(page.getByTestId('studio-toast')).toBeHidden({ timeout: 5_000 });
      await page.screenshot({
        path: path.join(brainDir, 'screenshot-split.png'),
        animations: 'disabled',
        caret: 'hide',
      });

      await page.getByTestId('toolbar-assistant-btn').click();
      await expect(page.getByTestId('assistant-drawer')).toBeVisible();
      await page.getByTestId('assistant-tab-reviewer').click();
      await expect(page.getByTestId('reviewer-score-badge')).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(page.getByTestId('studio-toast')).toBeHidden({ timeout: 5_000 });
      await page.screenshot({
        path: path.join(brainDir, 'screenshot-split-assistant.png'),
        animations: 'disabled',
        caret: 'hide',
      });

      // Close assistant & split view, capture Kaplan-Meier Survival with Risk Table
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('assistant-drawer')).toBeHidden();
      await page.getByTestId('toolbar-split-btn').click();
      await expect(page.getByTestId('split-view-shell')).toBeHidden();
      await selectFixture(page, 'kaplan-meier-survival');
      await page.getByTestId('canvas-zoom-fit').click();
      await page.mouse.move(0, 0);
      await expect(page.getByTestId('studio-toast')).toBeHidden({ timeout: 5_000 });
      await page.screenshot({
        path: path.join(brainDir, 'screenshot-survival.png'),
        animations: 'disabled',
        caret: 'hide',
      });
    }
  });
});

// ============================================================================
// 12. Live Side-by-Side Split View (⌘\ / toolbar-split-btn) & Reactive Edit
// ============================================================================

test.describe('Live Side-by-Side Split View & 1-Click Auto-Analyze', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('edits a cell on the left DataGrid and reactively morphs the right PlotCanvas SVG live', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'dose-response-4pl');

    // Open Split View via toolbar Split button
    const splitBtn = page.getByTestId('toolbar-split-btn');
    await expect(splitBtn).toBeVisible();
    await splitBtn.click();
    await expect(splitBtn).toHaveAttribute('aria-pressed', 'true');

    const splitShell = page.getByTestId('split-view-shell');
    const dataPane = page.getByTestId('split-pane-data');
    const plotPane = page.getByTestId('split-pane-plot');
    const resizer = page.getByTestId('split-resizer');
    await expect(splitShell).toBeVisible();
    await expect(dataPane).toBeVisible();
    await expect(plotPane).toBeVisible();
    await expect(resizer).toBeVisible();
    await assertCleanLayoutAndNoOverlap(page, 'Live Split View 1440x900');
    const titleBox = await plotPane.getByTestId('canvas-plot-title').boundingBox();
    const exportBox = await plotPane.getByTestId('canvas-export-trigger').boundingBox();
    expect(Math.abs(titleBox!.y - exportBox!.y)).toBeLessThan(4);

    // Verify zero horizontal collision or clipping across compactSplit DataGrid action bar items
    const gridBarCollisions = await dataPane.locator('.sc-grid-actions').evaluate((bar) => {
      const barRect = bar.getBoundingClientRect();
      const items = Array.from(bar.querySelectorAll('button, .sc-badge')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden';
      });
      const rects = items
        .map((el) => ({ label: (el.textContent ?? '').trim().slice(0, 24), r: el.getBoundingClientRect() }))
        .sort((a, b) => a.r.left - b.r.left);
      const problems: string[] = [];
      for (const item of rects) {
        if (item.r.right > barRect.right + 2) {
          problems.push(`Clipped right: "${item.label}"`);
        }
      }
      for (let i = 1; i < rects.length; i++) {
        const prev = rects[i - 1];
        const curr = rects[i];
        const sameRow = Math.min(prev.r.bottom, curr.r.bottom) - Math.max(prev.r.top, curr.r.top) > 4;
        if (sameRow && prev.r.right > curr.r.left + 1) {
          problems.push(`Overlap: "${prev.label}" vs "${curr.label}"`);
        }
      }
      return problems;
    });
    expect(gridBarCollisions, 'Expected zero overlaps/clipping in compactSplit DataGrid action bar').toEqual([]);

    // Capture baseline live curve polyline points on the right pane
    const rightCurve = plotPane.locator('svg.sc-scene-svg [data-role="fit-curve"]').first();
    const initialCurvePts = await rightCurve.getAttribute('points');
    expect(initialCurvePts).toBeTruthy();
    await expect(plotPane.getByTestId('split-live-stat')).toBeVisible();

    // Edit Row 5 (index 4), Compound A Rep 1 (64.5 -> 14.5) in the left DataGrid while watching the right PlotCanvas
    const targetCell = dataPane.locator('.sc-grid-table tbody tr').nth(4).locator('td.sc-grid-cell').nth(1);
    await expect(targetCell).toHaveText('64.5');
    await targetCell.dblclick();
    const editor = targetCell.locator('input.sc-grid-cell-editor');
    await expect(editor).toBeVisible();
    await editor.fill('14.5');
    await editor.press('Enter');
    await waitForDagSettled(page);

    await expect(targetCell).toHaveText('14.5');
    // Right-pane PlotCanvas SVG curve must update reactively without leaving Split View
    await expect(rightCurve).not.toHaveAttribute('points', initialCurvePts!);

    // Keyboard resize split pane via resizer separator
    const beforeRatio = Number(await resizer.getAttribute('aria-valuenow'));
    await resizer.focus();
    await page.keyboard.press('ArrowRight');
    const afterRatio = Number(await resizer.getAttribute('aria-valuenow'));
    expect(afterRatio).toBeGreaterThan(beforeRatio);

    // At the desktop minimum, the narrowest split must still expose Fit and the live result.
    await page.setViewportSize({ width: 1200, height: 760 });
    for (let i = 0; i < 5; i++) await resizer.press('Shift+ArrowRight');
    await assertCleanLayoutAndNoOverlap(page, 'Narrow split at 1200x760');
    const stage = plotPane.locator('.sc-canvas-stage');
    await expect.poll(() => stage.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(plotPane.getByTestId('canvas-zoom-fit')).toBeInViewport({ ratio: 1 });

    // Reduced motion applies the wheel target in one step. Resizing preserves manual zoom.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const zoom = plotPane.getByTestId('canvas-zoom-reset');
    await zoom.click();
    await stage.dispatchEvent('wheel', { ctrlKey: true, deltaY: -100 });
    await expect(zoom).toHaveText('127%');
    await resizer.press('Home');
    await expect.poll(() => stage.evaluate(el => el.clientWidth)).toBeGreaterThan(350);
    await expect(zoom).toHaveText('127%');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    // Toggle Split View off with Ctrl+\ (⌘\ on macOS)
    await page.keyboard.press('Control+\\');
    await expect(splitShell).toBeHidden();
    await expect(splitBtn).toHaveAttribute('aria-pressed', 'false');

    // Verify 1-click Auto-Analyze chip in DataGrid action bar
    await selectFixture(page, 'qpcr-quantstudio');
    await page.getByTestId('workflow-step-data').click();
    const gridAutoBtn = page.getByTestId('grid-auto-analyze-btn');
    await expect(gridAutoBtn).toBeVisible();
    await gridAutoBtn.click();
    await waitForDagSettled(page);
    await expect(page.getByTestId('plot-canvas')).toBeVisible();
    await expect(page.getByTestId('studio-toast')).toContainText(/Auto-Analyze|Applied/i);
  });
});

// ============================================================================
// 13. AI Science Assistant & Reviewer #2 Drawer (⇧⌘A / toolbar-assistant-btn)
// ============================================================================

test.describe('AI Science Assistant & Reviewer #2 Drawer', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('runs Auto-Analyze, inspects Reviewer #2 Integrity Score with 1-click Fix, and runs offline NL commands', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'qpcr-quantstudio');

    // Force bar-only representation so Reviewer #2 flags Weissgerber small-n bar violation
    await page.getByTestId('rep-bar_only').click();
    await waitForDagSettled(page);

    // Open Assistant Drawer via toolbar button
    await page.getByTestId('toolbar-assistant-btn').click();
    const drawer = page.getByTestId('assistant-drawer');
    await expect(drawer).toBeVisible();

    // 1. Tab 2: Reviewer #2 Integrity Score + 1-Click Fix
    await drawer.getByTestId('assistant-tab-reviewer').click();
    const scoreBadge = drawer.getByTestId('reviewer-score-badge');
    await expect(scoreBadge).toBeVisible();
    const beforeScore = Number(await scoreBadge.getAttribute('data-score'));
    expect(beforeScore).toBeLessThan(100);

    const fixAllBtn = drawer.getByTestId('reviewer-fix-all-btn');
    await expect(fixAllBtn).toBeVisible();
    await fixAllBtn.click();
    await waitForDagSettled(page);

    const afterScore = Number(await scoreBadge.getAttribute('data-score'));
    expect(afterScore).toBeGreaterThan(beforeScore);
    await expect(page.getByTestId('rep-points_mean_sd')).toHaveClass(/active/);

    // 2. Tab 1: Auto-Analyze Active Table -> inspect rationale -> Apply
    await drawer.getByTestId('assistant-tab-auto-analyze').click();
    await drawer.getByTestId('assistant-auto-analyze-btn').click();
    const autoResult = drawer.getByTestId('assistant-auto-analyze-result');
    await expect(autoResult).toBeVisible();
    await expect(autoResult).toContainText(/Optimal|ANOVA|Welch|Kruskal/i);
    await drawer.getByTestId('assistant-apply-auto-analyze-btn').click();
    await waitForDagSettled(page);
    await expect(page.getByTestId('plot-canvas')).toBeVisible();

    // 3. Offline Natural-Language Command Bar: "nature 2-col" & "switch to superplot"
    const nlInput = drawer.getByTestId('assistant-nl-input');
    const nlRun = drawer.getByTestId('assistant-nl-run');

    await nlInput.fill('nature 2-col');
    await expect(drawer.getByTestId('assistant-nl-match')).toContainText(/Nature 2-col|183/i);
    await nlRun.click();
    await waitForDagSettled(page);
    await expect(page.getByTestId('status-bar')).toContainText('183 ×');

    // Switch to Nested SuperPlot fixture, change to box_points, then command "switch to superplot"
    await page.getByTestId('assistant-close-btn').click();
    await expect(drawer).toBeHidden();
    await selectFixture(page, 'nested-superplot');
    await page.getByTestId('rep-box_points').click();
    await waitForDagSettled(page);
    await expect(page.getByTestId('paper-sheet').locator('svg.sc-scene-svg [data-role="bio-replicate-mean"]')).toHaveCount(0);

    // Re-open via Shift+Ctrl+A (⇧⌘A) shortcut
    await page.keyboard.press('Control+Shift+A');
    await expect(drawer).toBeVisible();
    await nlInput.fill('switch to superplot');
    await expect(drawer.getByTestId('assistant-nl-match')).toContainText(/SuperPlot/i);
    await nlRun.click();
    await waitForDagSettled(page);
    await expect(page.getByTestId('paper-sheet').locator('svg.sc-scene-svg [data-role="bio-replicate-mean"]')).toHaveCount(9);

    // 4. Tab 3: Agent Activity (:47841)
    await drawer.getByTestId('assistant-tab-activity').click();
    await expect(drawer.getByTestId('assistant-panel-activity')).toContainText(':47841');
    await expect(drawer.getByTestId('assistant-open-agent-hub')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
  });
});

// ============================================================================
// 14. Multi-ELN Hub (6 Platforms, Real .eln RO-Crate ZIP & Notion Table Import)
// ============================================================================

test.describe('Multi-ELN Hub, RO-Crate .eln Archive & Notion Import', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('switches across all 6 ELN platforms, downloads valid PK\\x03\\x04 .eln ZIP, and imports a Notion table', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'dose-response-4pl');

    // Open Multi-ELN Hub via Ctrl+Shift+E (⇧⌘E; ⌘E is now Prism-style Exclude)
    await page.keyboard.press('Control+Shift+e');
    const modal = page.getByTestId('notion-modal');
    await expect(modal).toBeVisible();

    // 1. Notion: Copy Markdown, Live Self-Contained Embed, Database Row Preview
    await expect(modal.getByTestId('eln-tab-notion')).toHaveAttribute('aria-selected', 'true');
    await expect(modal.getByTestId('notion-markdown-preview')).toContainText('Kinase Inhibitor');

    await modal.getByTestId('notion-tab-embed').click();
    const embedUrlText = (await modal.getByTestId('notion-embed-url').innerText()).trim();
    expect(embedUrlText).toContain('embed=notion');
    expect(embedUrlText).toContain('payload=sc1.');

    await modal.getByTestId('notion-tab-publish').click();
    await modal.getByTestId('notion-target-type').selectOption('databaseId');
    const dbPreview = modal.getByTestId('notion-db-properties-preview');
    await expect(dbPreview).toBeVisible();
    await expect(dbPreview).toContainText('Assay Type');
    await expect(dbPreview).toContainText('Headline Metric');
    await expect(dbPreview).toContainText('Sample Size (n)');
    await expect(modal).toContainText('sigcurve notion publish-db');

    // 2. Obsidian Vault Bundle
    await modal.getByTestId('eln-tab-obsidian').click();
    const obsPreview = modal.getByTestId('obsidian-preview');
    await expect(obsPreview).toBeVisible();
    await expect(obsPreview).toContainText('---');
    await expect(obsPreview).toContainText('sigcurve_version:');
    await expect(obsPreview).toContainText(/!\[\[.*figure\.svg\]\]/);

    // 3. Benchling Notebook Entry
    await modal.getByTestId('eln-tab-benchling').click();
    await expect(modal.getByTestId('benchling-preview')).toBeVisible();
    await modal.getByRole('tab', { name: 'REST API v2 JSON' }).click();
    const benchJson = (await modal.getByTestId('benchling-preview').innerText()).trim();
    expect(() => JSON.parse(benchJson)).not.toThrow();

    // 4. eLabFTW / .eln RO-Crate ZIP Archive (verify real ZIP magic bytes PK\x03\x04)
    await modal.getByTestId('eln-tab-elabftw').click();
    await expect(modal.getByTestId('elabftw-json-preview')).toBeVisible();
    const [elnDownload] = await Promise.all([
      page.waitForEvent('download'),
      modal.getByTestId('elabftw-download-eln').click(),
    ]);
    expect(elnDownload.suggestedFilename()).toMatch(/\.eln$/);
    expect(await elnDownload.failure()).toBeNull();
    const elnBytes = fs.readFileSync((await elnDownload.path())!);
    expect(Array.from(elnBytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(elnBytes.toString('latin1')).toContain('ro-crate-metadata.json');

    // 5. Quarto (.qmd) & Jupyter (.ipynb)
    await modal.getByTestId('eln-tab-quarto').click();
    await expect(modal.getByTestId('quarto-preview')).toContainText('format:');
    await modal.getByTestId('quarto-mode-ipynb').click();
    const ipynbText = (await modal.getByTestId('quarto-preview').innerText()).trim();
    const parsedIpynb = JSON.parse(ipynbText) as { nbformat: number; cells: unknown[] };
    expect(parsedIpynb.nbformat).toBe(4);
    expect(parsedIpynb.cells.length).toBeGreaterThanOrEqual(3);

    // 6. Overleaf LaTeX
    await modal.getByTestId('eln-tab-overleaf').click();
    const latexPreview = modal.getByTestId('overleaf-preview');
    await expect(latexPreview).toContainText('\\begin{table}');
    await expect(latexPreview).toContainText('\\toprule');
    await expect(latexPreview).toContainText('\\begin{figure}');

    // 7. Paste-from-Notion Table Import -> creates live DataTable in Studio
    await modal.getByTestId('eln-tab-notion').click();
    await modal.getByTestId('notion-tab-import').click();
    await modal.getByTestId('notion-import-sample-md').click();
    await expect(modal.getByTestId('notion-import-preview')).toContainText('Ready to import');
    await modal.getByTestId('notion-import-btn').click();
    await expect(modal).toBeHidden();
    await waitForDagSettled(page);
    await expect(page.getByTestId('data-grid')).toBeVisible();
    await expect(page.getByTestId('data-grid')).toContainText('Notion Dose-Response');
  });
});

// ============================================================================
// 15. Kaplan-Meier Survival Risk-Table Clearance (Default 89mm & Narrow 57mm)
// ============================================================================

test.describe('Kaplan-Meier Survival Risk-Table Label Clearance', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('ensures risk-table arm labels never collide with t=0 risk counts on standard and narrow panels', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'kaplan-meier-survival');

    const measureClearance = async () =>
      page
        .getByTestId('paper-sheet')
        .locator('svg.sc-scene-svg')
        .evaluate((svg) => {
          const svgRect = svg.getBoundingClientRect();
          const header = svg.querySelector('[data-role="risk-table-header"]');
          const arms = Array.from(svg.querySelectorAll('[data-role="risk-table-arm"]'));
          const t0Cells = Array.from(svg.querySelectorAll('[data-role="risk-table-cell"][data-time="0"]'));
          const minT0Left = Math.min(...t0Cells.map((el) => el.getBoundingClientRect().left));
          const headerRect = header ? header.getBoundingClientRect() : null;
          const armMetrics = arms.map((el) => {
            const r = el.getBoundingClientRect();
            return {
              text: (el.textContent ?? '').trim(),
              left: r.left,
              right: r.right,
              gapPx: minT0Left - r.right,
              clippedLeft: r.left < svgRect.left - 1,
            };
          });
          return {
            armCount: arms.length,
            t0Count: t0Cells.length,
            headerGapPx: headerRect ? minT0Left - headerRect.right : 0,
            armMetrics,
          };
        });

    const std = await measureClearance();
    expect(std.armCount).toBe(2);
    expect(std.t0Count).toBe(2);
    expect(std.headerGapPx).toBeGreaterThan(8);
    for (const m of std.armMetrics) {
      expect(m.clippedLeft, `Arm label "${m.text}" clipped left on default width`).toBe(false);
      expect(m.gapPx, `Arm label "${m.text}" crowds t=0 risk count`).toBeGreaterThan(8);
    }

    // Switch to narrow Science 1-col (57 mm) via Command Palette and re-verify zero collision
    await page.keyboard.press('Control+k');
    const input = page.getByTestId('command-palette-input');
    await input.fill('Science 1-col');
    await input.press('Enter');
    await waitForDagSettled(page);
    await expect(page.getByTestId('status-bar')).toContainText('57 ×');

    const narrow = await measureClearance();
    expect(narrow.armCount).toBe(2);
    expect(narrow.headerGapPx).toBeGreaterThan(4);
    for (const m of narrow.armMetrics) {
      expect(m.clippedLeft, `Arm label "${m.text}" clipped left on narrow 57mm panel`).toBe(false);
      expect(m.gapPx, `Arm label "${m.text}" overlaps t=0 count on narrow 57mm panel`).toBeGreaterThan(4);
    }
  });
});

// ============================================================================
// 16. Self-Contained ?embed=notion&payload=... Custom Figure Navigation
// ============================================================================

test.describe('Self-Contained ?embed=notion&payload=... Custom Figure', () => {
  test.use({ viewport: { width: 1024, height: 720 } });

  test('renders an encoded custom workspace payload with hover readout, Methods drawer, and zero studio chrome', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'dose-response-4pl');

    // Customize workspace title via Tools menu so payload differs from static fixture
    await openToolsMenu(page);
    const titleInput = page.getByLabel('Workspace Title');
    await titleInput.fill('Custom Kinase Plate #42');
    await titleInput.press('Enter');
    await page.keyboard.press('Escape');

    // Grab the self-contained compressed embed URL from Multi-ELN Hub -> Live Embed
    await page.keyboard.press('Control+Shift+e');
    const modal = page.getByTestId('notion-modal');
    await expect(modal).toBeVisible();
    await modal.getByTestId('notion-tab-embed').click();
    const rawEmbedUrl = (await modal.getByTestId('notion-embed-url').innerText()).trim();
    expect(rawEmbedUrl).toContain('embed=notion');
    expect(rawEmbedUrl).toContain('payload=sc1.');

    // Navigate directly to the encoded URL on the local preview server
    const parsedUrl = new URL(rawEmbedUrl);
    await page.goto(`/${parsedUrl.search}`);

    const embed = page.getByTestId('notion-embed-view');
    await expect(embed).toBeVisible();
    await expect(embed).toHaveAttribute('data-embed-mode', 'payload');
    await expect(embed.getByTestId('notion-embed-payload-badge')).toContainText('Self-contained');
    await expect(embed).toContainText('Custom Kinase Plate #42');
    await expect(embed.locator('svg.sc-scene-svg [data-role="fit-curve"]')).toHaveCount(2);

    // Strictly zero studio chrome
    await expect(page.getByTestId('top-toolbar')).toHaveCount(0);
    await expect(page.getByTestId('navigator-sidebar')).toHaveCount(0);
    await expect(page.getByTestId('context-inspector')).toHaveCount(0);
    await expect(page.getByTestId('status-bar')).toHaveCount(0);
    await expect(page.getByTestId('guardrail-ribbon')).toHaveCount(0);

    // Interactive hover readout & collapsible Stats & Methods drawer
    const embedPaper = embed.getByTestId('notion-embed-paper');
    const box = (await embedPaper.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await expect(embed.getByTestId('notion-embed-hover-readout')).toBeVisible();

    await embed.getByTestId('notion-embed-drawer-toggle').click();
    const methodsDrawer = embed.getByTestId('notion-embed-drawer');
    await expect(methodsDrawer).toBeVisible();
    await expect(methodsDrawer).toContainText(/4PL|four-parameter|IC50/i);
  });
});

// ============================================================================
// 17. 15 Categorized Pharma & Biomedical Demos, Quick Guide (?) & Tooltips
// ============================================================================

test.describe('15 Categorized Pharma Demos, Interactive Quick Guide & Help Tooltips', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('loads all 6 new pharma/clinical demos cleanly and verifies searchable Quick Guide (?) + plain-English tooltips', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);

    const switcher = page.getByTestId('fixture-switcher');
    await expect(switcher.locator('optgroup')).toHaveCount(4);
    await expect(switcher.locator('option')).toHaveCount(15);

    const newPharmaDemos: Array<{ id: string; analysisMatch: RegExp }> = [
      { id: 'pharma-michaelis-menten', analysisMatch: /Michaelis|Km|Vmax/i },
      { id: 'pharma-receptor-binding', analysisMatch: /Bmax|Kd|Binding/i },
      { id: 'pharma-pk-clearance', analysisMatch: /Half|Decay|C0|Clearance|K\b/i },
      { id: 'pharma-elisa-5pl', analysisMatch: /5PL|Five-Parameter|ELISA|LogEC50|EC50/i },
      { id: 'pharma-contingency-or', analysisMatch: /Fisher|Odds Ratio|Baptista/i },
      { id: 'pharma-before-after', analysisMatch: /Ratio Paired|Paired|Baseline|Week/i },
    ];

    for (const demo of newPharmaDemos) {
      await selectFixture(page, demo.id);
      const svgBox = await page.getByTestId('paper-sheet').locator('svg.sc-scene-svg').boundingBox();
      expect(svgBox, `SVG missing for ${demo.id}`).not.toBeNull();
      expect(svgBox!.width).toBeGreaterThan(200);
      if (demo.id === 'pharma-michaelis-menten' || demo.id === 'pharma-receptor-binding') {
        const legend = await page.getByTestId('drag-legend').boundingBox();
        expect(legend!.y).toBeGreaterThan(svgBox!.y + svgBox!.height / 2);
      }
      await page.getByTestId('workflow-step-analyze').click();
      await expect(page.getByTestId('analysis-view')).toContainText(demo.analysisMatch);
      await page.getByTestId('workflow-step-plot').click();
    }

    // Verify plain-English hover tooltips on key controls
    for (const tid of [
      'toolbar-help-btn',
      'toolbar-split-btn',
      'toolbar-assistant-btn',
      'inspector-magic-copy',
      'canvas-magic-style',
    ]) {
      const tip = await page.getByTestId(tid).getAttribute('title');
      expect((tip ?? '').trim().length, `Missing tooltip on ${tid}`).toBeGreaterThan(10);
    }

    // Open searchable Quick Guide via toolbar-help-btn
    await page.getByTestId('toolbar-help-btn').click();
    const guide = page.getByTestId('help-guide-modal');
    await expect(guide).toBeVisible();
    for (const tabId of ['help-tab-data', 'help-tab-analyze', 'help-tab-plot', 'help-tab-ai']) {
      await guide.getByTestId(tabId).click();
      await expect(guide.getByTestId(tabId)).toHaveAttribute('aria-selected', 'true');
    }

    // Search filters live across tabs and 1-click Try Demo switches workspace
    const search = guide.getByTestId('help-guide-search');
    const field = await search.boundingBox();
    await search.fill('Kinetics');
    await expect(guide.getByTestId('help-entry-help-kinetics-binding')).toBeVisible();
    expect(await search.boundingBox()).toEqual(field);
    await guide.getByTestId('help-demo-pharma-michaelis-menten').click();
    await expect(guide).toBeHidden();
    await waitForDagSettled(page);
    await expect(switcher).toHaveValue('pharma-michaelis-menten');
  });
});

// ============================================================================
// 18. Veteran UX: Style Copy, Clone Family, Linked Hover & Sliding Pills
// ============================================================================

test.describe('Style Copy, Clone Family Template, Linked Hover & Sliding Pills', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('verifies sliding workflow/inspector pills, Linked Family hover, Clone Family Template, Style Copy, Subcolumn Format, and Prism .pzfx/.prism exports', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'showcase-multipanel');

    // Legal hygiene: ensure zero user-facing "Prism Magic" occurrences remain
    const bodyText = await page.evaluate(() => document.body.innerText);
    expect(bodyText.toLowerCase()).not.toContain('prism magic');

    // 1. Sliding segmented indicators on Workflow Bar & Inspector Tabs
    const workflowBar = page.getByTestId('workflow-bar');
    await page.getByTestId('workflow-step-data').click();
    await expect(workflowBar).toHaveAttribute('data-active-index', '0');
    await page.getByTestId('workflow-step-analyze').click();
    await expect(workflowBar).toHaveAttribute('data-active-index', '1');
    await page.getByTestId('workflow-step-plot').click();
    await expect(workflowBar).toHaveAttribute('data-active-index', '2');
    await page.getByTestId('workflow-step-compose').click();
    await expect(workflowBar).toHaveAttribute('data-active-index', '3');

    await page.getByTestId('workflow-step-plot').click();
    const inspectorTabs = page.getByTestId('inspector-tabs');
    await expect(inspectorTabs).toHaveAttribute('data-active-index', '0');
    await page.getByTestId('inspector-tab-axes-fit').click();
    await expect(inspectorTabs).toHaveAttribute('data-active-index', '1');
    await page.getByTestId('inspector-tab-export').click();
    await expect(inspectorTabs).toHaveAttribute('data-active-index', '2');
    await page.getByTestId('inspector-tab-style').click();
    await expect(inspectorTabs).toHaveAttribute('data-active-index', '0');

    // 2. Style Copy: Copy style from Plot 1 and Apply All to Plot 2
    const navPlots = page.locator('[data-testid^="nav-graphs-"]');
    expect(await navPlots.count()).toBeGreaterThanOrEqual(2);
    await navPlots.nth(0).click();
    await page.getByTestId('palette-nature_npg').click();
    await expect(page.getByTestId('palette-nature_npg')).toHaveClass(/active/);

    await expect(page.getByTestId('inspector-magic-bar')).toContainText(/Style Copy/i);
    await page.getByTestId('inspector-magic-copy').click();
    await expect(page.getByTestId('inspector-magic-apply')).toBeVisible();
    await expect(page.getByTestId('inspector-magic-apply-all')).toBeVisible();
    await expect(page.getByTestId('canvas-magic-style')).toHaveClass(/sc-magic-active/);

    await page.getByTestId('inspector-magic-apply-all').click();
    await waitForDagSettled(page);
    await navPlots.nth(1).click();
    await expect(page.getByTestId('palette-nature_npg')).toHaveClass(/active/);

    // 3. Linked Family Hover Highlighting & Clone Family Template
    await selectFixture(page, 'dose-response-4pl');
    const tblNav = page.getByTestId('nav-tables-tbl-dose-response');
    await tblNav.hover();
    await expect(tblNav).toHaveAttribute('data-family-linked', 'true');
    await expect(page.getByTestId('nav-analyses-an-4pl')).toHaveAttribute('data-family-linked', 'true');
    await expect(page.getByTestId('nav-graphs-plot-ic50')).toHaveAttribute('data-family-linked', 'true');

    const beforeTableCount = await page.locator('[data-testid^="nav-tables-"]').count();
    const beforeAnalysisCount = await page.locator('[data-testid^="nav-analyses-"]').count();
    const beforeGraphCount = await page.locator('[data-testid^="nav-graphs-"]').count();

    await page.getByTestId('nav-clone-family-tbl-dose-response').click();
    await waitForDagSettled(page);
    await expect(page.locator('[data-testid^="nav-tables-"]')).toHaveCount(beforeTableCount + 1);
    await expect(page.locator('[data-testid^="nav-analyses-"]')).toHaveCount(beforeAnalysisCount + 1);
    await expect(page.locator('[data-testid^="nav-graphs-"]')).toHaveCount(beforeGraphCount + 1);

    // Undo reverts cloned family cleanly
    await page.getByTestId('undo-btn').click();
    await waitForDagSettled(page);
    await expect(page.locator('[data-testid^="nav-tables-"]')).toHaveCount(beforeTableCount);

    // 4. DataGrid Subcolumn Entry Format switcher (Replicates <-> Mean, SD, N)
    await page.getByTestId('workflow-step-data').click();
    const subcolBtn = page.getByTestId('grid-subcol-format');
    await expect(subcolBtn).toBeVisible();
    await subcolBtn.click();
    await expect(page.getByTestId('grid-subcol-format-menu')).toBeVisible();
    await page.getByTestId('grid-subcol-opt-mean_sd_n').click();
    await expect(page.getByTestId('data-grid')).toContainText('Mean');
    await expect(page.getByTestId('data-grid')).toContainText('SD');
    await subcolBtn.click();
    await page.getByTestId('grid-subcol-opt-replicates').click();

    // 5. Prism .pzfx and .prism round-trip exports from TopToolbar Export ▾ menu
    await page.getByTestId('toolbar-export-btn').click();
    const [pzfxDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-menu-pzfx').click(),
    ]);
    expect(pzfxDownload.suggestedFilename()).toMatch(/\.pzfx$/);
    expect(fs.readFileSync((await pzfxDownload.path())!, 'utf8')).toContain('<GraphPadPrismFile');

    await page.getByTestId('toolbar-export-btn').click();
    const [prismDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-menu-prism').click(),
    ]);
    expect(prismDownload.suggestedFilename()).toMatch(/\.prism$/);
    const prismBytes = fs.readFileSync((await prismDownload.path())!);
    expect(Array.from(prismBytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });
});

// ============================================================================
// 19. Pharmacology Unknowns Interpolation, Compare Curves & Tidy CSV Auto-Pivot
// ============================================================================

test.describe('Pharmacology Analysis Tools & Tidy R/pandas CSV Auto-Pivot', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('runs Unknowns Interpolation + Compare Fits (F-test/AICc) and auto-pivots Tidy R/pandas CSV into a SuperPlot', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'dose-response-4pl');

    // 1. Unknowns Interpolation & Compare Curves on 4PL Dose-Response
    await page.getByTestId('nav-analyses-an-4pl').click();
    const analysisView = page.getByTestId('analysis-view');

    await analysisView.getByTestId('analysis-interpolate-toggle').click();
    const interpInput = analysisView.getByTestId('analysis-interp-input');
    await expect(interpInput).toBeVisible();
    await interpInput.fill('50, 75, 25');
    const interpTable = analysisView.getByTestId('analysis-interp-table');
    await expect(interpTable).toBeVisible();
    await expect(interpTable.locator('tbody tr')).toHaveCount(3);
    await expect(interpTable).toContainText(/nM|µM|pM|In range/i);

    const compareCard = analysisView.getByTestId('analysis-compare-fits-card');
    await expect(compareCard).toBeVisible();
    await compareCard.getByTestId('analysis-compare-fits-btn').click();
    const verdict = compareCard.getByTestId('analysis-compare-verdict');
    await expect(verdict).toBeVisible();
    await expect(verdict).toContainText(/F\s*=|AICc|p\s*[=<]/i);

    // 2. 5PL ELISA standard curve Unknowns Interpolation
    await selectFixture(page, 'pharma-elisa-5pl');
    await page.getByTestId('workflow-step-analyze').click();
    await analysisView.getByTestId('analysis-interpolate-toggle').click();
    await expect(analysisView.getByTestId('analysis-interp-table')).toBeVisible();

    // 3. Import Wizard: Tidy R/pandas CSV Auto-Pivot -> Live Nested SuperPlot
    await page.getByTestId('toolbar-import-btn').click();
    const importModal = page.getByTestId('import-wizard-modal');
    await expect(importModal).toBeVisible();
    await importModal.getByTestId('sample-tidy-csv').click();
    await expect(importModal.getByTestId('tidy-csv-mapper')).toBeVisible();
    await expect(importModal.getByTestId('tidy-target-kind')).toHaveValue('nested');
    await expect(importModal.getByTestId('tidy-pivot-preview')).toBeVisible();
    await importModal.getByTestId('import-commit-btn').click();
    await expect(importModal).toBeHidden();
    await waitForDagSettled(page);
    expect(
      await page.getByTestId('paper-sheet').locator('svg.sc-scene-svg [data-role="bio-replicate-mean"]').count(),
    ).toBeGreaterThanOrEqual(4);
  });
});

// ============================================================================
// 20. Live 4-Tab Code Studio (.zip Bundle) & Subscription-First AI Hub / Drawer
// ============================================================================

test.describe('Live 4-Tab Code Studio (.zip) & Subscription-First AI Ergonomics', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('verifies 4-tab syntax-highlighted Code Studio, PK\\x03\\x04 Repro .zip download, Methods LaTeX/MD toggle, and Subscription-First AI Copy Context + Apply Patch', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);
    await selectFixture(page, 'dose-response-4pl');

    // 1. Live 4-Tab Code Studio + real PK\x03\x04 .zip Reproducible Bundle download
    await openToolsMenu(page);
    await page.getByTestId('toolbar-code-btn').click();
    const codeModal = page.getByTestId('code-eject-modal');
    await expect(codeModal).toBeVisible();
    await expect(codeModal.locator('.sc-tok-cm').first()).toBeVisible();
    await expect(codeModal.getByTestId('eject-copy-df')).toBeVisible();

    await codeModal.getByTestId('eject-tab-python').click();
    await expect(codeModal.getByTestId('eject-code-preview')).toContainText('# pip install');
    await expect(codeModal.locator('.sc-tok-kw').first()).toBeVisible();

    await codeModal.getByTestId('eject-tab-cli').click();
    await expect(codeModal.getByTestId('eject-code-preview')).toContainText('sigcurve');

    await codeModal.getByTestId('eject-tab-bundle').click();
    const manifest = codeModal.getByTestId('eject-bundle-manifest');
    await expect(manifest).toBeVisible();
    for (const file of ['data.csv', 'analysis.R', 'analysis.py', 'figure.svg', 'methods.txt', 'run_batch.sh', 'README_REPRODUCE.md']) {
      await expect(manifest).toContainText(file);
    }

    const [zipDownload] = await Promise.all([
      page.waitForEvent('download'),
      codeModal.getByTestId('eject-download-bundle').click(),
    ]);
    expect(zipDownload.suggestedFilename()).toMatch(/\.zip$/);
    const zipBytes = fs.readFileSync((await zipDownload.path())!);
    expect(Array.from(zipBytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const zipLatin1 = zipBytes.toString('latin1');
    expect(zipLatin1).toContain('analysis.R');
    expect(zipLatin1).toContain('analysis.py');
    expect(zipLatin1).toContain('README_REPRODUCE.md');

    await page.keyboard.press('Escape');
    await expect(codeModal).toBeHidden();

    // 2. Methods Modal: Journal Prose <-> LaTeX + BibTeX <-> Markdown Citations
    await openToolsMenu(page);
    await page.getByTestId('toolbar-methods-btn').click();
    const methodsModal = page.getByTestId('methods-modal');
    await expect(methodsModal).toBeVisible();
    await methodsModal.getByTestId('methods-format-latex').click();
    await expect(methodsModal.getByTestId('methods-prose-text')).toHaveValue(/\\subsection\*|@software\{sigcurve/);
    await methodsModal.getByTestId('methods-format-markdown').click();
    await expect(methodsModal.getByTestId('methods-prose-text')).toHaveValue(/References|SigCurve/i);
    await page.keyboard.press('Escape');
    await expect(methodsModal).toBeHidden();

    // 3. Subscription-First AI Hub (Web callout + Your AI Chat Zero Setup: Copy Context Pack + Paste & Apply Patch)
    await openToolsMenu(page);
    await page.getByTestId('toolbar-agent-btn').click();
    const agentModal = page.getByTestId('agent-hub-modal');
    await expect(agentModal).toBeVisible();
    await expect(agentModal.getByTestId('agent-web-setup-callout')).toBeVisible();
    await expect(agentModal.getByTestId('agent-client-chatgpt')).toContainText('Web Chat');
    await agentModal.getByTestId('agent-web-switch-sub').click();
    await expect(agentModal.getByTestId('agent-panel-subscriptions')).toBeVisible();
    await expect(agentModal.getByTestId('agent-web-steps')).toBeVisible();
    await expect(agentModal.getByTestId('agent-open-web-ai')).toBeVisible();
    for (const cardId of ['claude', 'chatgpt', 'ide', 'gemini']) {
      await expect(agentModal.getByTestId(`agent-sub-card-${cardId}`)).toBeVisible();
    }

    await agentModal.getByTestId('agent-copy-context-pack').click();
    await agentModal.getByTestId('agent-patch-sample-btn').click();
    await expect(agentModal.getByTestId('agent-paste-patch-input')).toHaveValue(/sigcurve-patch-v1/);
    await agentModal.getByTestId('agent-apply-patch-btn').click();
    await waitForDagSettled(page);
    await expect(agentModal.getByTestId('agent-patch-status')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(agentModal).toBeHidden();

    // 4. Assistant Drawer: Unmatched NL -> "Ask My AI" handoff + Use My AI + Local CLI / Cloud BYOK controls
    await page.getByTestId('toolbar-assistant-btn').click();
    const drawer = page.getByTestId('assistant-drawer');
    await expect(drawer).toBeVisible();
    await drawer.getByTestId('assistant-nl-input').fill('write a figure legend for my manuscript');
    await expect(drawer.getByTestId('assistant-nl-ask-ai')).toBeVisible();
    await drawer.getByTestId('assistant-nl-ask-ai').click();
    await expect(drawer.getByTestId('assistant-panel-sub-ai')).toBeVisible();
    await expect(drawer.getByLabel('Optional ask for your AI chat')).toHaveValue(
      'write a figure legend for my manuscript',
    );
    await expect(drawer.getByTestId('assistant-sub-steps')).toBeVisible();
    await expect(drawer.getByTestId('assistant-open-web-ai')).toBeVisible();
    await expect(drawer.getByTestId('assistant-copy-context-btn')).toBeVisible();
    await drawer.getByTestId('assistant-patch-sample-btn').click();
    await drawer.getByTestId('assistant-apply-patch-btn').click();
    await expect(drawer.getByTestId('assistant-patch-status')).toBeVisible();

    await drawer.getByTestId('assistant-ollama-toggle').click();
    const ollamaPanel = drawer.getByTestId('assistant-ollama-panel');
    await expect(ollamaPanel).toBeVisible();
    await expect(ollamaPanel).toContainText(/Local-only|127\.0\.0\.1:11434/);
    await expect(drawer.getByTestId('assistant-ollama-model-select')).toBeVisible();
    await drawer.getByTestId('assistant-ollama-model-select').selectOption('qwen2.5-coder:7b');

    await drawer.getByTestId('assistant-llm-mode-cli').click();
    await expect(drawer.getByTestId('assistant-cli-model-select')).toBeVisible();
    await expect(drawer.getByTestId('assistant-cli-model-select')).toHaveValue('claude-sonnet-5-5');
    await expect(drawer.getByTestId('assistant-cli-claude-guidance')).toBeHidden();
    await expect(drawer.getByTestId('assistant-cli-effort-select')).toBeEnabled();
    // Selecting Claude 5.6 shows the science guidance banner with 1-click switch buttons to 5.5
    await drawer.getByTestId('assistant-cli-model-select').selectOption('claude-opus-5-6');
    await expect(drawer.getByTestId('assistant-cli-claude-guidance')).toBeVisible();
    await expect(drawer.getByTestId('assistant-cli-switch-sonnet-55-btn')).toBeVisible();
    await drawer.getByTestId('assistant-cli-switch-opus-55-btn').click();
    await expect(drawer.getByTestId('assistant-cli-model-select')).toHaveValue('claude-opus-5-5');
    await expect(drawer.getByTestId('assistant-cli-claude-guidance')).toBeHidden();
    // Pinned Claude 5.2 (1M) & 5 series & Fable alias work cleanly too
    await drawer.getByTestId('assistant-cli-model-select').selectOption('claude-mythos-5-2[1m]');
    await expect(drawer.getByTestId('assistant-cli-claude-guidance')).toBeHidden();
    await drawer.getByTestId('assistant-cli-model-select').selectOption('claude-opus-5');
    await expect(drawer.getByTestId('assistant-cli-claude-guidance')).toBeHidden();
    await drawer.getByTestId('assistant-cli-model-select').selectOption('fable');
    await drawer.getByTestId('assistant-cli-effort-select').selectOption('xhigh');
    await drawer.getByTestId('assistant-cli-chip-gemini').click();
    await expect(drawer.getByTestId('assistant-cli-effort-select')).toBeDisabled();

    await drawer.getByTestId('assistant-llm-mode-byok').click();
    await expect(ollamaPanel).toContainText(/Offline|API Key|Anthropic|OpenAI/i);
    await expect(drawer.getByTestId('assistant-byok-model-select')).toBeVisible();
    await expect(drawer.getByTestId('assistant-byok-model-select')).toHaveValue('claude-sonnet-5-5');
    await expect(drawer.getByTestId('assistant-byok-effort-select')).toBeVisible();
    await drawer.getByTestId('assistant-byok-model-select').selectOption('claude-sonnet-5-6');
    await expect(drawer.getByTestId('assistant-byok-claude-guidance')).toBeVisible();
    await expect(drawer.getByTestId('assistant-byok-switch-opus-55-btn')).toBeVisible();
    await drawer.getByTestId('assistant-byok-switch-sonnet-55-btn').click();
    await expect(drawer.getByTestId('assistant-byok-model-select')).toHaveValue('claude-sonnet-5-5');
    await expect(drawer.getByTestId('assistant-byok-claude-guidance')).toBeHidden();
    await drawer.getByTestId('assistant-byok-model-select').selectOption('claude-fable-5-2');
    await drawer.getByTestId('assistant-byok-effort-select').selectOption('high');
    await drawer.getByTestId('assistant-byok-model-select').selectOption('__custom__');
    await expect(drawer.getByTestId('assistant-byok-model-custom')).toBeVisible();
    // Toggle Strict Offline ON and verify inline unlock restores Allow API right inside the panel
    await drawer.getByTestId('assistant-byok-offline-checkbox').click();
    await expect(drawer.getByTestId('assistant-byok-offline-guard')).toBeVisible();
    await expect(drawer.getByTestId('assistant-byok-run-btn')).toBeDisabled();
    await drawer.getByTestId('assistant-byok-allow-btn').click();
    await expect(drawer.getByTestId('assistant-byok-offline-guard')).toBeHidden();
    await expect(drawer.getByTestId('assistant-byok-run-btn')).toBeEnabled();

    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
  });
});

// ============================================================================
// 21. Bench-Instrument Drop-to-Plot Suite (All 11 Instruments -> Live Split View)
// ============================================================================

const E2E_QUBIT_CSV = `Test Date,Test Name,Assay Name,Sample Name,Original Sample Conc.,Original Sample Conc. Units,Qubit Tube Conc.,Qubit Tube Conc. Units,Sample Volume (uL),Dilution Factor,Std 1 RFU,Std 2 RFU,Extended Info
2026-03-14 09:12:04,Run-01,dsDNA High Sensitivity,Vehicle_1,44.2,ng/uL,0.221,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:12:22,Run-01,dsDNA High Sensitivity,Vehicle_2,47.8,ng/uL,0.239,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:12:41,Run-01,dsDNA High Sensitivity,Vehicle_3,41.6,ng/uL,0.208,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:13:18,Run-01,dsDNA High Sensitivity,Treated_1,78.4,ng/uL,0.392,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:13:37,Run-01,dsDNA High Sensitivity,Treated_2,82.1,ng/uL,0.411,ng/uL,1,200,82.4,14910.2,OK
2026-03-14 09:13:55,Run-01,dsDNA High Sensitivity,Treated_3,Out of Range,ng/uL,Too Low,ng/uL,1,200,82.4,14910.2,Sample too low
`;

const E2E_TAPESTATION_TRACE_CSV = `Size [bp],Library_Ctrl [FU],Library_HighPCR [FU],Library_BeadClean [FU]
25,2480,2510,2460
100,48,140,44
200,115,180,108
300,1380,1490,1420
325,1890,1960,2040
400,740,860,790
600,78,190,72
1500,2190,2240,2170
`;

const E2E_TAPESTATION_XML = `<?xml version="1.0" encoding="UTF-8"?>
<File>
  <FileInformation>
    <AssayName>RNA ScreenTape</AssayName>
    <Instrument>Agilent 4200 TapeStation</Instrument>
  </FileInformation>
  <Samples>
    <Sample><WellNumber>EL1</WellNumber><Comment>Ladder</Comment><RINe>-</RINe><Concentration>140.0</Concentration></Sample>
    <Sample><WellNumber>A1</WellNumber><Comment>Control_1</Comment><RINe>9.2</RINe><Concentration>164.5</Concentration><RegionMolarity>268.0</RegionMolarity><AverageSize>1910</AverageSize></Sample>
    <Sample><WellNumber>B1</WellNumber><Comment>Control_2</Comment><RINe>8.9</RINe><Concentration>152.3</Concentration><RegionMolarity>249.4</RegionMolarity><AverageSize>1885</AverageSize></Sample>
    <Sample><WellNumber>C1</WellNumber><Comment>Control_3</Comment><RINe>9.1</RINe><Concentration>159.0</Concentration><RegionMolarity>258.2</RegionMolarity><AverageSize>1900</AverageSize></Sample>
    <Sample><WellNumber>D1</WellNumber><Comment>HeatShock_1</Comment><RINe>6.2</RINe><Concentration>118.4</Concentration><RegionMolarity>196.0</RegionMolarity><AverageSize>1320</AverageSize></Sample>
    <Sample><WellNumber>E1</WellNumber><Comment>HeatShock_2</Comment><RINe>5.8</RINe><Concentration>109.7</Concentration><RegionMolarity>182.5</RegionMolarity><AverageSize>1240</AverageSize></Sample>
    <Sample><WellNumber>F1</WellNumber><Comment>HeatShock_3</Comment><RINe>6.5</RINe><Concentration>122.1</Concentration><RegionMolarity>201.3</RegionMolarity><AverageSize>1390</AverageSize></Sample>
  </Samples>
</File>
`;

async function dispatchCanvasFileDrop(page: Page, fileName: string, content: string, mimeType = 'text/csv') {
  await page.evaluate(
    ({ name, text, type }) => {
      const target = document.querySelector('.app');
      if (!target) throw new Error('Missing .app drop target');
      const dt = new DataTransfer();
      dt.items.add(new File([text], name, { type }));
      const ev = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
      target.dispatchEvent(ev);
    },
    { name: fileName, text: content, type: mimeType },
  );
}

test.describe('Bench-Instrument Drop-to-Plot Suite (All 11 Lab Instruments)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('runs 1-click Import & Plot Now -> Live Split View across TapeStation, Qubit, NanoDrop, Seahorse XF, Incucyte, and Bio-Rad CFX', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);

    const openWizard = async () => {
      await page.getByTestId('toolbar-import-btn').click();
      const modal = page.getByTestId('import-wizard-modal');
      await expect(modal).toBeVisible();
      return modal;
    };

    // 1. Agilent TapeStation (RINe dashed 7.0 QC line + alert exclusion + 2-panel layout)
    {
      const modal = await openWizard();
      await modal.getByTestId('sample-tapestation').click();
      await expect(modal.getByTestId('import-detected-instrument')).toContainText(/TapeStation/i);
      await expect(modal.getByTestId('import-qc-exclusions')).toBeVisible();
      await modal.getByTestId('import-instant-plot-btn').click();
      await expect(modal).toBeHidden();
      await waitForDagSettled(page);
      await expect(page.getByTestId('split-view-shell')).toBeVisible();
      await expect(page.getByTestId('data-grid')).toBeVisible();
      const refLines = page.getByTestId('paper-sheet').locator('svg.sc-scene-svg [data-role="reference-line"]');
      expect(await refLines.count()).toBeGreaterThanOrEqual(1);
      await expect(refLines.first()).toHaveAttribute('stroke-dasharray', /\d/);

      await page.getByTestId('workflow-step-compose').click();
      await expect(page.locator('svg.sc-scene-svg text', { hasText: /^a$/ }).first()).toBeVisible();
      await expect(page.locator('svg.sc-scene-svg text', { hasText: /^b$/ }).first()).toBeVisible();
    }

    // 2. Qubit Fluorometer (Out-of-Range non-destructive exclusion + points_mean_sd plot)
    {
      const modal = await openWizard();
      await modal.getByTestId('sample-qubit').click();
      await expect(modal.getByTestId('import-detected-instrument')).toContainText(/Qubit/i);
      await expect(modal.getByTestId('import-qc-exclusions')).toContainText(/Out of Range|Too Low/i);
      await modal.getByTestId('import-instant-plot-btn').click();
      await expect(modal).toBeHidden();
      await waitForDagSettled(page);
      await expect(page.getByTestId('split-view-shell')).toBeVisible();
      await expect(page.getByTestId('data-grid').locator('.excluded').first()).toBeVisible();
      await expect(page.getByTestId('paper-sheet').locator('svg.sc-scene-svg')).toBeVisible();
    }

    // 3. NanoDrop One/2000 (Concentration + A260/A280 Purity w/ dashed 1.8 & 2.0 QC lines + 2-panel layout)
    {
      const modal = await openWizard();
      await modal.getByTestId('sample-nanodrop').click();
      await expect(modal.getByTestId('import-detected-instrument')).toContainText(/NanoDrop/i);
      await modal.getByTestId('import-instant-plot-btn').click();
      await expect(modal).toBeHidden();
      await waitForDagSettled(page);
      await expect(page.getByTestId('split-view-shell')).toBeVisible();

      // Switch to Purity plot (2nd graph) and confirm both 1.8 and 2.0 dashed QC reference lines
      const navPlots = page.locator('[data-testid^="nav-graphs-"]');
      expect(await navPlots.count()).toBeGreaterThanOrEqual(2);
      await navPlots.nth(1).click();
      await waitForDagSettled(page);
      const yRefLines = page
        .getByTestId('paper-sheet')
        .locator('svg.sc-scene-svg [data-role="reference-line"][data-axis="y"]');
      await expect(yRefLines).toHaveCount(2);
      await expect(yRefLines.nth(0)).toHaveAttribute('stroke-dasharray', /\d/);
      await expect(yRefLines.nth(1)).toHaveAttribute('stroke-dasharray', /\d/);
      await expect(page.getByTestId('paper-sheet').locator('svg.sc-scene-svg')).toContainText('1.8');
      await expect(page.getByTestId('paper-sheet').locator('svg.sc-scene-svg')).toContainText('2.0');

      await page.getByTestId('workflow-step-compose').click();
      await expect(page.locator('svg.sc-scene-svg')).toContainText('1.8');
    }

    // 4. Seahorse XF Mito Stress (3 dashed vertical injection lines: Oligomycin, FCCP, Rot/AA + 2-panel layout)
    {
      const modal = await openWizard();
      await modal.getByTestId('sample-seahorse').click();
      await expect(modal.getByTestId('import-detected-instrument')).toContainText(/Seahorse/i);
      await expect(modal.getByTestId('import-qc-exclusions')).toBeVisible();
      await modal.getByTestId('import-instant-plot-btn').click();
      await expect(modal).toBeHidden();
      await waitForDagSettled(page);
      await expect(page.getByTestId('split-view-shell')).toBeVisible();

      const xRefLines = page
        .getByTestId('paper-sheet')
        .locator('svg.sc-scene-svg [data-role="reference-line"][data-axis="x"]');
      expect(await xRefLines.count()).toBeGreaterThanOrEqual(3);
      const svgText = await page.getByTestId('paper-sheet').locator('svg.sc-scene-svg').textContent();
      expect(svgText).toMatch(/Oligo(mycin)?/);
      expect(svgText).toContain('FCCP');
      expect(svgText).toContain('Rot/AA');

      await page.getByTestId('workflow-step-compose').click();
      await expect(page.locator('svg.sc-scene-svg')).toContainText('Bioenergetics');
    }

    // 5. Incucyte Live-Cell Confluence (XY kinetic growth + converged logistic curve fit)
    {
      const modal = await openWizard();
      await modal.getByTestId('sample-incucyte').click();
      await expect(modal.getByTestId('import-detected-instrument')).toContainText(/Incucyte/i);
      await expect(modal.getByTestId('import-qc-exclusions')).toBeVisible();
      await modal.getByTestId('import-instant-plot-btn').click();
      await expect(modal).toBeHidden();
      await waitForDagSettled(page);
      await expect(page.getByTestId('split-view-shell')).toBeVisible();
      expect(
        await page.getByTestId('paper-sheet').locator('svg.sc-scene-svg [data-role="fit-curve"]').count(),
      ).toBeGreaterThanOrEqual(2);
    }

    // 6. Bio-Rad CFX qPCR (Livak 2^-ΔΔCt fold-change + 1.0x reference line + excluded Undetermined/N/A)
    {
      const modal = await openWizard();
      await modal.getByTestId('sample-biorad-cfx').click();
      await expect(modal.getByTestId('import-detected-instrument')).toContainText(/Bio-Rad CFX/i);
      await expect(modal.getByTestId('import-qc-exclusions')).toBeVisible();
      await modal.getByTestId('import-instant-plot-btn').click();
      await expect(modal).toBeHidden();
      await waitForDagSettled(page);
      await expect(page.getByTestId('split-view-shell')).toBeVisible();
      expect(
        await page.getByTestId('paper-sheet').locator('svg.sc-scene-svg [data-role="reference-line"]').count(),
      ).toBeGreaterThanOrEqual(1);
    }
  });

  test('verifies remaining 5 lab instruments, direct canvas Drag-and-Drop (Qubit CSV, TapeStation Trace & XML), and Command Palette entry', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);

    // 1. Remaining 5 instruments via ImportWizardModal
    const remaining: Array<{
      label: string;
      testId?: string;
      expectRegex: RegExp;
      extraCheck?: (modal: ReturnType<Page['getByTestId']>) => Promise<void>;
    }> = [
      {
        label: 'QuantStudio qPCR',
        testId: 'sample-quantstudio',
        expectRegex: /QuantStudio/i,
        extraCheck: async (m) => {
          await expect(m.getByTestId('qpcr-ddct-builder')).toBeVisible();
        },
      },
      {
        label: 'BioTek Gen5',
        testId: 'sample-biotek',
        expectRegex: /BioTek Gen5/i,
        extraCheck: async (m) => {
          await expect(m).toContainText(/OVRFLW|overflow/i);
        },
      },
      { label: 'BMG Plate', testId: 'sample-bmg', expectRegex: /BMG/i },
      { label: 'SoftMax Pro', expectRegex: /SoftMax Pro/i },
      { label: 'Tecan Magellan', expectRegex: /Tecan Magellan/i },
    ];

    for (const item of remaining) {
      await page.getByTestId('toolbar-import-btn').click();
      const modal = page.getByTestId('import-wizard-modal');
      await expect(modal).toBeVisible();
      if (item.testId) {
        await modal.getByTestId(item.testId).click();
      } else {
        await modal.getByRole('button', { name: item.label }).click();
      }
      await expect(modal.getByTestId('import-detected-instrument')).toContainText(item.expectRegex);
      if (item.extraCheck) await item.extraCheck(modal);
      await modal.getByTestId('import-instant-plot-btn').click();
      await expect(modal).toBeHidden();
      await waitForDagSettled(page);
      await expect(page.getByTestId('split-view-shell')).toBeVisible();
      await expect(page.getByTestId('paper-sheet').locator('svg.sc-scene-svg')).toBeVisible();
    }

    // 2. Direct Drag-and-Drop onto main app canvas (Qubit CSV, TapeStation Trace CSV, TapeStation XML)
    await dispatchCanvasFileDrop(page, 'qubit_run.csv', E2E_QUBIT_CSV, 'text/csv');
    await waitForDagSettled(page);
    await expect(page.getByTestId('split-view-shell')).toBeVisible();
    await expect(page.getByTestId('toast-stack')).toContainText(/Qubit/i);
    await expect(page.getByTestId('data-grid').locator('.excluded').first()).toBeVisible();

    await dispatchCanvasFileDrop(page, 'tapestation_trace.csv', E2E_TAPESTATION_TRACE_CSV, 'text/csv');
    await waitForDagSettled(page);
    await expect(page.getByTestId('split-view-shell')).toBeVisible();
    await expect(page.getByTestId('paper-sheet').locator('svg.sc-scene-svg')).toContainText(/Size|FU/i);

    await dispatchCanvasFileDrop(page, 'tapestation_rine.xml', E2E_TAPESTATION_XML, 'application/xml');
    await waitForDagSettled(page);
    await expect(page.getByTestId('split-view-shell')).toBeVisible();
    expect(
      await page.getByTestId('paper-sheet').locator('svg.sc-scene-svg [data-role="reference-line"]').count(),
    ).toBeGreaterThanOrEqual(1);

    // 3. Command Palette entry opens Import Lab Instrument File wizard
    await page.getByTestId('toolbar-cmdk-btn').click();
    const cmdk = page.getByTestId('command-palette');
    await expect(cmdk).toBeVisible();
    await cmdk.getByTestId('command-palette-input').fill('Instrument');
    await cmdk.getByTestId('cmdk-item-tool-import-instrument').click();
    await expect(page.getByTestId('import-wizard-modal')).toBeVisible();
    await page.keyboard.press('Escape');
  });
});

test.describe('Bench-Instrument Import Wizard & Live Split View Layout Cleanliness (1280x800)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('keeps ImportWizardModal & post-drop Live Split View unclipped with zero overflow and zero Prism Magic strings', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);

    await page.getByTestId('toolbar-import-btn').click();
    const modal = page.getByTestId('import-wizard-modal');
    await expect(modal).toBeVisible();
    await modal.getByTestId('sample-seahorse').click();
    await expect(modal.getByTestId('import-detected-instrument')).toBeVisible();
    await expect(modal.getByTestId('import-instant-plot-btn')).toBeVisible();

    // Check modal stays inside 1280x800 viewport with zero horizontal overflow
    const modalBox = await modal.boundingBox();
    expect(modalBox).not.toBeNull();
    expect(modalBox!.x).toBeGreaterThanOrEqual(0);
    expect(modalBox!.x + modalBox!.width).toBeLessThanOrEqual(1281);
    expect(modalBox!.y).toBeGreaterThanOrEqual(0);
    expect(modalBox!.y + modalBox!.height).toBeLessThanOrEqual(801);

    const modalOverflow = await modal.evaluate((el) => el.scrollWidth > el.clientWidth + 2);
    expect(modalOverflow, 'ImportWizardModal should not overflow horizontally at 1280x800').toBe(false);

    // Verify zero "Prism Magic" strings inside the modal
    const modalText = await modal.innerText();
    expect(modalText.toLowerCase()).not.toContain('prism magic');

    // Click Import & Plot Now -> verify clean Live Split View layout at 1280x800
    await modal.getByTestId('import-instant-plot-btn').click();
    await expect(modal).toBeHidden();
    await waitForDagSettled(page);
    await expect(page.getByTestId('split-view-shell')).toBeVisible();
    await assertCleanLayoutAndNoOverlap(page, '1280x800-instrument-split');

    const bodyText = await page.evaluate(() => document.body.innerText);
    expect(bodyText.toLowerCase()).not.toContain('prism magic');
  });
});

// ============================================================================
// 21. Dedicated Pharma Dose-Response / IC50 End-to-End Torture Test
// ============================================================================

test.describe('Pharma Dose-Response / IC50 End-to-End Workflow', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('executes full blank XY 3-rep -> paste -> inline rename -> xUnits M -> 4PL -> constraints/F-test/interp persist -> Cmd+E Split View -> CVD-clean SVG -> runnable R & Python eject', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForDagSettled(page);

    // 1. Open New Data Table -> select XY with 3 replicates and genuinely blank cells
    await page.getByRole('button', { name: 'New Data Table' }).click();
    const newTableModal = page.getByTestId('new-table-modal');
    await expect(newTableModal).toBeVisible();
    await newTableModal.getByTestId('table-archetype-xy').click();
    await expect(newTableModal.getByTestId('new-table-subcol-format')).toHaveValue('replicates');
    await expect(newTableModal.getByTestId('new-table-replicates-select')).toHaveValue('3');
    await expect(newTableModal.getByTestId('new-table-prefill-checkbox')).not.toBeChecked();
    await newTableModal.getByTestId('new-table-create-btn').click();
    await expect(newTableModal).toBeHidden();
    await waitForDagSettled(page);

    const grid = page.getByTestId('data-grid');
    await expect(grid).toBeVisible();

    // Verify ZERO pre-filled fake numbers in the new blank XY table!
    const nonEmptyCount = await grid.locator('tbody td.sc-grid-cell').evaluateAll((cells) =>
      cells.filter((td) => (td.textContent ?? '').trim().length > 0).length,
    );
    expect(nonEmptyCount, 'New blank XY table must have 0 pre-filled cells').toBe(0);

    // 2. Paste log10 concentrations (-10 to -5) & 3 replicate Y responses for 2 compounds
    //    Compound X: true LogIC50 = -7.5 (31.6 nM), Compound Y: true LogIC50 = -6.2 (631 nM)
    const tsvPayload = [
      '-10\t99.1\t98.4\t100.3\t99.5\t98.8\t100.1',
      '-9\t97.2\t96.5\t98.1\t98.9\t99.2\t97.8',
      '-8\t78.4\t76.1\t80.2\t97.5\t96.4\t98.0',
      '-7.5\t51.2\t49.8\t52.6\t93.1\t94.2\t92.4',
      '-7\t25.1\t23.8\t26.4\t84.5\t83.2\t85.9',
      '-6.5\t10.4\t9.8\t11.2\t66.8\t65.2\t68.1',
      '-6\t5.1\t4.8\t5.5\t38.4\t37.1\t39.9',
      '-5\t3.2\t2.9\t3.5\t8.4\t7.9\t9.1',
    ].join('\n');

    const firstCell = grid.locator('tbody tr').nth(0).locator('td.sc-grid-cell').nth(0);
    await firstCell.click();
    await grid.evaluate((el, text) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, tsvPayload);
    await waitForDagSettled(page);

    // Verify pasted data landed cleanly (row 0 col 0 = -10, row 7 col 0 = -5)
    await expect(grid.locator('tbody tr').nth(0).locator('td.sc-grid-cell').nth(0)).toHaveText('-10');
    await expect(grid.locator('tbody tr').nth(7).locator('td.sc-grid-cell').nth(0)).toHaveText('-5');

    // 3. Double-click inline rename Y series headers (index 0 is X column) to "Compound X" and "Compound Y"
    const groupHeaders = grid.locator('[data-testid^="grid-group-header-"]');
    expect(await groupHeaders.count()).toBeGreaterThanOrEqual(3);
    await groupHeaders.nth(1).dblclick();
    const headerEditor = grid.getByTestId('grid-header-editor');
    await expect(headerEditor).toBeVisible();
    await headerEditor.fill('Compound X');
    await headerEditor.press('Enter');
    await waitForDagSettled(page);
    await expect(groupHeaders.nth(1)).toContainText('Compound X');

    await groupHeaders.nth(2).dblclick();
    await expect(grid.getByTestId('grid-header-editor')).toBeVisible();
    await grid.getByTestId('grid-header-editor').fill('Compound Y');
    await grid.getByTestId('grid-header-editor').press('Enter');
    await waitForDagSettled(page);
    await expect(groupHeaders.nth(2)).toContainText('Compound Y');

    // 4. Set xUnits = 'M' in Table Inspector
    const xUnitsInput = page.getByTestId('table-meta-x-units');
    await expect(xUnitsInput).toBeVisible();
    await xUnitsInput.fill('M');
    await xUnitsInput.blur();
    await waitForDagSettled(page);

    // 5. Run 4PL Dose-Response nonlinear regression
    await grid.getByTestId('grid-analyze-btn').click();
    const analyzeDialog = page.getByTestId('analyze-dialog');
    await expect(analyzeDialog).toBeVisible();
    await analyzeDialog.getByTestId('analyze-preset-nlreg_4pl').first().click();
    await analyzeDialog.getByTestId('analyze-run-btn').click();
    await expect(analyzeDialog).toBeHidden();
    await waitForDagSettled(page);

    // 6. Verify accurate LogIC50, derived antilog IC50 (nM) + non-zero-width profile-likelihood 95% CI, Span, R² > 0.98
    const analysisView = page.getByTestId('analysis-view');
    await expect(analysisView).toBeVisible();
    await expect(analysisView).toContainText('Compound X');
    await expect(analysisView).toContainText('Compound Y');
    await expect(analysisView).toContainText('Profile-Likelihood 95% CI');
    await expect(analysisView).toContainText('LogIC50');

    const derivedIc50Row = analysisView.getByTestId('derived-row-ic50').first();
    await expect(derivedIc50Row).toBeVisible();
    const ic50Cells = await derivedIc50Row.locator('td').allInnerTexts();
    // Estimate should be in nM (~31.6 nM for LogIC50 ≈ -7.5) with distinct lower & upper CI bounds
    expect(ic50Cells[1]).toMatch(/nM/);
    expect(ic50Cells[3]).toMatch(/nM/);
    expect(ic50Cells[4]).toMatch(/nM/);
    expect(ic50Cells[3]).not.toBe(ic50Cells[4]);

    await expect(analysisView.getByTestId('derived-row-span').first()).toBeVisible();
    const kpiText = await analysisView.getByTestId('analysis-kpi-strip').innerText();
    const r2Match = kpiText.match(/0\.\d{3,}/);
    expect(r2Match, `Expected R² > 0.98 in KPI strip, got: ${kpiText}`).not.toBeNull();
    expect(Number(r2Match![0])).toBeGreaterThan(0.98);

    // 7. Verify dynamic parameter constraints on Settings tab + F-test/AICc & interpolateUnknowns persist across tab switches
    await analysisView.getByTestId('analysis-tab-settings').click();
    await expect(analysisView).toContainText('Parameter Constraints');
    await expect(analysisView).toContainText('Bottom');
    await expect(analysisView).toContainText('Top');
    await expect(analysisView).toContainText('LogIC50');
    await expect(analysisView).toContainText('HillSlope');

    await analysisView.getByTestId('analysis-tab-results').click();
    await analysisView.getByTestId('analysis-compare-fits-btn').click();
    await waitForDagSettled(page);
    await expect(analysisView.getByTestId('analysis-compare-verdict')).toBeVisible();
    await expect(analysisView.getByTestId('analysis-compare-verdict')).toContainText(/Curves differ significantly/i);

    await analysisView.getByTestId('analysis-interpolate-toggle').click();
    const interpInput = analysisView.getByTestId('analysis-interp-input');
    await expect(interpInput).toBeVisible();
    await interpInput.fill('50');
    await waitForDagSettled(page);
    await expect(analysisView.getByTestId('analysis-interp-table')).toContainText(/[−-]7\.4\d/);
    await expect(analysisView.getByTestId('analysis-interp-table')).toContainText('nM');
    await expect(analysisView.getByTestId('analysis-interp-table')).toContainText('In range');

    // Switch away to Data Table and back to our newly created Analysis -> compareWith & interpolateUnknowns must persist!
    await page.getByTestId('workflow-step-data').click();
    await expect(page.getByTestId('data-grid')).toBeVisible();
    await page.locator('[data-testid^="nav-analyses-"]').last().click();
    await waitForDagSettled(page);
    await expect(analysisView).toContainText('Compound X');
    await expect(analysisView.getByTestId('analysis-compare-verdict')).toBeVisible();
    await expect(analysisView.getByTestId('analysis-interp-table')).toBeVisible();

    // 8. Open Graph & Live Split View -> spike a cell, press Ctrl+E (⌘E) to exclude non-destructively -> curve & IC50 update live!
    await analysisView.getByTestId('analysis-plot-results').click();
    await waitForDagSettled(page);
    const paper = page.getByTestId('paper-sheet');
    await expect(paper.locator('svg.sc-scene-svg [data-role="fit-curve"]')).toHaveCount(2);

    // Capture real (non-CVD) stroke color of second fit curve (Okabe-Ito index 0 is black, index 1 is chromatic)
    const realStroke = await paper
      .locator('svg.sc-scene-svg [data-role="fit-curve"]')
      .nth(1)
      .getAttribute('stroke');
    expect(realStroke).toBeTruthy();

    // Enter Live Split View
    await page.getByTestId('toolbar-split-btn').click();
    await expect(page.getByTestId('split-view-shell')).toBeVisible();
    const splitGrid = page.getByTestId('data-grid');

    // Spike Row 4 (index 4, -7) Compound X Rep 1 to 195 -> curve shifts
    const outlierCell = splitGrid.locator('tbody tr').nth(4).locator('td.sc-grid-cell').nth(1);
    await outlierCell.dblclick();
    const cellEditor = outlierCell.locator('input.sc-grid-cell-editor');
    await cellEditor.fill('195');
    await cellEditor.press('Enter');
    await waitForDagSettled(page);

    const spikedCurvePts = await paper
      .locator('svg.sc-scene-svg [data-role="fit-curve"]')
      .first()
      .getAttribute('points');
    const spikedStat = (await page.getByTestId('split-live-stat').innerText()).trim();

    // Press Ctrl+E (⌘E) on the selected spiked cell -> instant non-destructive exclusion!
    await outlierCell.click();
    await page.keyboard.press('Control+e');
    await waitForDagSettled(page);

    await expect(outlierCell).toHaveClass(/excluded/);
    await expect(outlierCell).toHaveText('195'); // Raw value preserved!
    await expect(paper.locator('svg.sc-scene-svg [data-role="excluded-point"]')).toHaveCount(1);
    const cleanedCurvePts = await paper
      .locator('svg.sc-scene-svg [data-role="fit-curve"]')
      .first()
      .getAttribute('points');
    const cleanedStat = (await page.getByTestId('split-live-stat').innerText()).trim();
    expect(cleanedCurvePts).not.toBe(spikedCurvePts);
    expect(cleanedStat).not.toBe(spikedStat);

    // Exit Split View
    await page.getByTestId('toolbar-split-btn').click();
    await expect(page.getByTestId('split-view-shell')).toBeHidden();

    // 9. Toggle CVD preview on -> exported SVG must keep REAL (non-CVD-mutated) colors!
    await page.getByTestId('inspector-tab-style').click();
    const cvdAccordionBtn = page.getByRole('button', { name: /More Palettes & CVD/i });
    if ((await cvdAccordionBtn.getAttribute('aria-expanded')) !== 'true') {
      await cvdAccordionBtn.click();
    }
    await page.getByTestId('inspector-cvd-select').selectOption('deuteranopia');
    await waitForDagSettled(page);
    const cvdStroke = await paper
      .locator('svg.sc-scene-svg [data-role="fit-curve"]')
      .nth(1)
      .getAttribute('stroke');
    expect(cvdStroke).toBeTruthy();
    expect(cvdStroke).not.toBe(realStroke);

    await page.getByTestId('toolbar-export-btn').click();
    const [svgDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-menu-svg').click(),
    ]);
    const exportedSvg = fs.readFileSync((await svgDownload.path())!, 'utf8');
    expect(exportedSvg).toContain(realStroke!);
    expect(exportedSvg).not.toContain(cvdStroke!);

    // Reset CVD preview back to none
    await page.getByTestId('inspector-cvd-select').selectOption('none');
    await waitForDagSettled(page);

    // 10. Eject R & Python scripts and verify BOTH execute cleanly!
    await openToolsMenu(page);
    await page.getByTestId('toolbar-code-btn').click();
    const codeModal = page.getByTestId('code-eject-modal');
    await expect(codeModal).toBeVisible();

    await codeModal.getByTestId('eject-tab-r').click();
    const rCode = await codeModal.getByTestId('eject-code-preview').innerText();
    expect(rCode).toContain('Compound X');

    await codeModal.getByTestId('eject-tab-python').click();
    const pyCode = await codeModal.getByTestId('eject-code-preview').innerText();
    expect(pyCode).toContain('Compound X');

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigcurve-e2e-pharma-'));
    try {
      const pyBin = path.resolve(process.cwd(), '.venv/bin/python');
      if (fs.existsSync(pyBin)) {
        const pyFile = path.join(workDir, 'pharma_4pl.py');
        fs.writeFileSync(pyFile, pyCode, 'utf8');
        execFileSync(pyBin, [pyFile], { cwd: workDir, stdio: 'pipe', timeout: 30_000 });
      }
      let rBin: string | null = null;
      try {
        rBin = execFileSync('which', ['Rscript'], { encoding: 'utf8' }).trim() || null;
      } catch {
        rBin = null;
      }
      if (rBin) {
        const rFile = path.join(workDir, 'pharma_4pl.R');
        fs.writeFileSync(rFile, rCode, 'utf8');
        execFileSync(rBin, ['--vanilla', rFile], { cwd: workDir, stdio: 'pipe', timeout: 30_000 });
      }
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
    await page.keyboard.press('Escape');
  });
});

// ============================================================================
// 22. 1024x700 TopToolbar Cleanliness, ImportWizard Corrupt Rejection & Zero WS Errors
// ============================================================================

base.describe('1024x700 Toolbar, Corrupt Import Guard & Silent Standalone Web Preview', () => {
  base.use({ viewport: { width: 1024, height: 700 } });

  base('has 0 TopToolbar overlaps at 1024x700, rejects empty/corrupt imports, and attempts 0 ws://127.0.0.1:47841 connections', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    let wsAttempts = 0;
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`console.error: ${msg.text()}`);
    });
    page.on('websocket', (ws) => {
      if (ws.url().includes('127.0.0.1:47841')) wsAttempts += 1;
    });

    await page.goto('/');
    await waitForDagSettled(page);
    // Give any rogue auto-connect timer a moment to fire (must remain 0!)
    await page.waitForTimeout(400);
    expect(wsAttempts, 'Standalone browser preview must not auto-connect to ws://127.0.0.1:47841').toBe(0);
    expect(consoleErrors, 'Expected zero console/WS errors in standalone browser preview').toEqual([]);

    // 0 button overlaps in TopToolbar at 1024x700
    await assertCleanLayoutAndNoOverlap(page, '1024x700');

    // ImportWizardModal rejects empty.txt and corrupt binary with error banner + disabled Commit
    await page.getByTestId('toolbar-import-btn').click();
    const modal = page.getByTestId('import-wizard-modal');
    await expect(modal).toBeVisible();
    const fileInput = modal.locator('input[type="file"]');

    await fileInput.setInputFiles({
      name: 'empty.txt',
      mimeType: 'text/plain',
      buffer: Buffer.alloc(0),
    });
    await expect(modal.getByTestId('import-error-banner')).toBeVisible();
    await expect(modal.getByTestId('import-commit-btn')).toBeDisabled();

    await fileInput.setInputFiles({
      name: 'corrupt-binary.csv',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from([0x00, 0xff, 0xfe, 0x00, 0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]),
    });
    await expect(modal.getByTestId('import-error-banner')).toBeVisible();
    await expect(modal.getByTestId('import-commit-btn')).toBeDisabled();

    await page.keyboard.press('Escape');
    expect(consoleErrors).toEqual([]);
  });
});

// ============================================================================
// 23. FlowCyto -> SigCurve 1-Click Live Handoff (#handoff=z1. + BroadcastChannel)
// ============================================================================

test.describe('FlowCyto -> SigCurve 1-Click Live Handoff (URL Hash & BroadcastChannel Re-Sync)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('auto-loads #handoff=z1. into Live Split View, strips hash, shows Linked badge, and preserves custom palette/title on live BroadcastChannel re-sync with ACK', async ({
    page,
  }) => {
    const handoffId = 'flowcyto-e2e-live-01';
    const payloadV1: SuiteHandoffPayload = {
      protocol: SUITE_HANDOFF_PROTOCOL,
      sourceApp: 'FlowCyto',
      sourceVersion: '0.4.0',
      handoffId,
      sentAt: '2026-12-18T16:10:00.000Z',
      studyTitle: 'CD8 Exhaustion Panel',
      metricChannel: 'PE-Cy7-A',
      tables: [
        {
          id: 'pct-parent',
          title: 'CD8+ T cells (% Parent)',
          yTitle: '% Parent',
          yUnits: '%',
          kind: 'column',
          rowTitles: ['Veh_1.fcs', 'Veh_2.fcs', 'Veh_3.fcs', 'Drug_1.fcs', 'Drug_2.fcs', 'Drug_3.fcs'],
          columns: [
            { id: 'cd8', name: 'CD8+ T cells', values: [22.0, 24.0, 23.0, 27.5, 29.0, 28.2] },
          ],
        },
        {
          id: 'mfi-pd1',
          title: 'PD-1 MFI',
          yTitle: 'Median FI',
          yUnits: 'a.u.',
          kind: 'column',
          rowTitles: ['Veh_1.fcs', 'Veh_2.fcs', 'Veh_3.fcs', 'Drug_1.fcs', 'Drug_2.fcs', 'Drug_3.fcs'],
          columns: [
            { id: 'pd1', name: 'PD-1', values: [1200, 1260, 1230, 1850, 1920, 1880] },
          ],
        },
      ],
      conditionAssignments: [
        { sampleName: 'Veh_1.fcs', condition: 'Vehicle' },
        { sampleName: 'Veh_2.fcs', condition: 'Vehicle' },
        { sampleName: 'Veh_3.fcs', condition: 'Vehicle' },
        { sampleName: 'Drug_1.fcs', condition: 'Drug' },
        { sampleName: 'Drug_2.fcs', condition: 'Drug' },
        { sampleName: 'Drug_3.fcs', condition: 'Drug' },
      ],
    };

    const encodedToken = encodeSuiteHandoffHash(payloadV1);
    expect(encodedToken.startsWith('z1.')).toBe(true);

    // 1. Open SigCurve directly with `#handoff=z1.<encoded-flowcyto-payload>`
    await page.goto(`/#handoff=${encodedToken}`);
    await waitForDagSettled(page);

    // Must strip `#handoff=...` cleanly so refreshes do not overwrite subsequent edits
    expect(new URL(page.url()).hash).toBe('');

    // Must auto-open in Live Split View with both DataGrid and PlotCanvas visible
    await expect(page.getByTestId('split-view-shell')).toBeVisible();
    await expect(page.getByTestId('split-pane-data')).toBeVisible();
    await expect(page.getByTestId('split-pane-plot')).toBeVisible();
    await expect(page.getByTestId('toolbar-split-btn')).toHaveAttribute('aria-pressed', 'true');

    // Must show "Linked: FlowCyto" badge with sourceApp + sync timestamp tooltip
    const badge = page.getByTestId('suite-handoff-badge');
    await expect(badge).toBeVisible();
    await expect(badge).toContainText('Linked: FlowCyto');
    const badgeTitle = await badge.getAttribute('title');
    expect(badgeTitle).toContain('FlowCyto');
    expect(badgeTitle).toContain('2026-12-18T16:10:00.000Z');

    // Both % Parent and MFI tables + plots must be created
    const navTables = page.locator('[data-testid^="nav-tables-"]');
    const navGraphs = page.locator('[data-testid^="nav-graphs-"]');
    await expect(navTables).toHaveCount(2);
    await expect(navGraphs).toHaveCount(2);
    await expect(page.getByTestId('navigator-sidebar')).toContainText('% Parent');
    await expect(page.getByTestId('navigator-sidebar')).toContainText('PD-1 MFI');
    await expect(page.getByTestId('split-pane-data')).toContainText('27.5');

    // Verify clean layout & zero toolbar overlap at both 1440x900 and 1024x700 with badge active
    await assertCleanLayoutAndNoOverlap(page, 'Handoff Split 1440x900');
    await page.setViewportSize({ width: 1024, height: 700 });
    await expect(badge).toBeVisible();
    await assertCleanLayoutAndNoOverlap(page, 'Handoff Split 1024x700');
    const badgeAndNeighborsOverlap = await page.evaluate(() => {
      const ids = ['fixture-switcher', 'suite-handoff-badge', 'undo-btn'];
      const rects = ids.map((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        return { id, r: el!.getBoundingClientRect() };
      });
      return rects[0]!.r.right > rects[1]!.r.left + 1 || rects[1]!.r.right > rects[2]!.r.left + 1;
    });
    expect(badgeAndNeighborsOverlap, 'suite-handoff-badge must not overlap neighbors at 1024x700').toBe(false);
    await page.setViewportSize({ width: 1440, height: 900 });

    // 2. Customize active plot palette (`nature_npg`) AND custom title
    await page.getByTestId('inspector-tab-style').click();
    await page.getByTestId('palette-nature_npg').click();
    await expect(page.getByTestId('palette-nature_npg')).toHaveClass(/active/);

    const customTitle = 'Custom Nature Figure — CD8+ Activation';
    const quickTitleInput = page.getByTestId('inspector-quick-title');
    await quickTitleInput.fill(customTitle);
    await waitForDagSettled(page);
    await expect(page.getByTestId('split-pane-plot')).toContainText(customTitle);

    const beforeStatText = (await page.getByTestId('split-live-stat').innerText()).trim();
    expect(beforeStatText.length).toBeGreaterThan(0);

    // 3. Send updated live BroadcastChannel('biosuite-handoff-v1') handoff with SAME handoffId
    const payloadV2: SuiteHandoffPayload = {
      ...payloadV1,
      sentAt: '2026-12-18T16:12:00.000Z',
      tables: [
        {
          ...payloadV1.tables[0]!,
          columns: [
            { id: 'cd8', name: 'CD8+ T cells', values: [22.0, 24.0, 23.0, 68.5, 71.2, 69.8] },
          ],
        },
        {
          ...payloadV1.tables[1]!,
          columns: [
            { id: 'pd1', name: 'PD-1', values: [1200, 1260, 1230, 5400, 5620, 5510] },
          ],
        },
      ],
    };

    const ackReply = await page.evaluate(
      async ({ channelName, payload }) => {
        return await new Promise<Record<string, unknown> | null>((resolve) => {
          const sender = new BroadcastChannel(channelName);
          const timer = window.setTimeout(() => {
            sender.close();
            resolve(null);
          }, 4000);
          sender.onmessage = (ev) => {
            const data = ev.data as Record<string, unknown> | null;
            if (data && data.type === 'suite_handoff_ack') {
              window.clearTimeout(timer);
              sender.close();
              resolve(data);
            }
          };
          sender.postMessage({ type: 'suite_handoff', payload });
        });
      },
      { channelName: BIOSUITE_BROADCAST_CHANNEL, payload: payloadV2 },
    );

    // Must reply immediately with { type: 'suite_handoff_ack', handoffId, ok: true }
    expect(ackReply).toEqual({
      type: 'suite_handoff_ack',
      handoffId,
      ok: true,
    });

    await waitForDagSettled(page);

    // Toast confirms live re-sync with styles preserved
    await expect(page.getByTestId('studio-toast')).toContainText(
      'Synced live from FlowCyto (plot styles preserved)',
    );

    // Data & live stat/p-value updated in place
    await expect(page.getByTestId('split-pane-data')).toContainText('68.5');
    const afterStatText = (await page.getByTestId('split-live-stat').innerText()).trim();
    expect(afterStatText).not.toBe(beforeStatText);

    // Badge timestamp updated to V2
    await expect(badge).toHaveAttribute('title', /2026-12-18T16:12:00\.000Z/);

    // User's custom plot palette & custom plot title MUST be preserved 100%!
    await expect(page.getByTestId('palette-nature_npg')).toHaveClass(/active/);
    await expect(quickTitleInput).toHaveValue(customTitle);
    await expect(page.getByTestId('split-pane-plot')).toContainText(customTitle);

    // Undo reverts the live re-sync cleanly
    await expect(page.getByTestId('undo-btn')).toBeEnabled();
    await page.getByTestId('undo-btn').click();
    await waitForDagSettled(page);
    await expect(page.getByTestId('split-pane-data')).toContainText('27.5');
  });
});

// ============================================================================
// 24. Algorithm Provenance Pill, Registry Modal & GxP SHA-256 Certificate
// ============================================================================

test.describe('Algorithm Provenance Pill, Registry Modal & GxP SHA-256 Validation Certificate', () => {
  for (const [width, height] of [
    [1280, 800],
    [1440, 900],
  ] as const) {
    test(`verifies Formula & Parity pill collapsed-by-default, clean expansion with citation & Prism/R/Python notes, and 0 overflow at ${width}x${height}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.goto('/');
      await waitForDagSettled(page);

      // 1. 4PL Dose-Response Analysis: Formula & Parity pill collapsed by default
      await selectFixture(page, 'dose-response-4pl');
      await page.getByTestId('nav-analyses-an-4pl').click();
      const analysisView = page.getByTestId('analysis-view');
      await expect(analysisView).toBeVisible();

      const pill = analysisView.getByTestId('analysis-provenance-pill');
      await expect(pill).toBeVisible();
      await expect(pill).toContainText('Formula & Parity');
      await expect(pill).toHaveAttribute('aria-expanded', 'false');
      await expect(analysisView.getByTestId('analysis-provenance-detail')).toHaveCount(0);

      // Expand and verify non-collapsed visible geometry + citation + Prism/R/Python parity notes
      await pill.click();
      await expect(pill).toHaveAttribute('aria-expanded', 'true');
      const detail = analysisView.getByTestId('analysis-provenance-detail');
      await expect(detail).toBeVisible();

      const detailMetrics = await detail.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return {
          height: rect.height,
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
        };
      });
      expect(detailMetrics.height, `Provenance panel collapsed at ${width}x${height}`).toBeGreaterThan(150);
      expect(detailMetrics.scrollHeight - detailMetrics.clientHeight).toBeLessThanOrEqual(2);
      expect(detailMetrics.scrollWidth - detailMetrics.clientWidth).toBeLessThanOrEqual(2);

      await expect(detail).toContainText('Exact Algorithm Variant');
      await expect(detail).toContainText('Literature Citation');
      await expect(detail).toContainText('Formula Summary');
      await expect(detail).toContainText('R 4.4 Equivalent');
      await expect(detail).toContainText('Python Equivalent');
      await expect(detail).toContainText('GraphPad Prism 10 Parity (Published Spec):');
      await expect(detail).toContainText(/Verification scope:/i);
      await expect(detail).toContainText(/does not reverse-engineer or execute proprietary Prism binaries/i);
      await expect(detail).toContainText(/Motulsky|Bates|profile-likelihood|Wald/i);

      // Zero horizontal overflow across studio, analysis container, and provenance panel
      await assertCleanLayoutAndNoOverlap(page, `Provenance Expanded ${width}x${height}`);
      const analysisOverflow = await page
        .locator('.sc-analysis-wrap, .sc-analysis-body, .sc-provenance-panel')
        .evaluateAll((nodes) =>
          nodes
            .filter((el) => el.scrollWidth > el.clientWidth + 2)
            .map((el) => `${el.className} (${el.scrollWidth} > ${el.clientWidth})`),
        );
      expect(analysisOverflow, `Horizontal overflow in Analysis provenance at ${width}x${height}`).toEqual([]);

      // Verify clean Dark Graphite rendering with zero overflow as well
      await page.getByTestId('theme-toggle').click();
      await expect(page.getByTestId('sigcurve-studio')).toHaveAttribute('data-theme', 'dark');
      await expect(detail).toBeVisible();
      await assertCleanLayoutAndNoOverlap(page, `Provenance Expanded Dark ${width}x${height}`);
      await page.getByTestId('theme-toggle').click();

      // Collapse back cleanly
      await pill.click();
      await expect(pill).toHaveAttribute('aria-expanded', 'false');
      await expect(analysisView.getByTestId('analysis-provenance-detail')).toHaveCount(0);

      // 2. Switch to 2x2 Contingency fixture -> verifies Baptista-Pike vs Cornfield divergence notes
      await selectFixture(page, 'pharma-contingency-or');
      await page.getByTestId('workflow-step-analyze').click();
      await expect(pill).toHaveAttribute('aria-expanded', 'false');
      await pill.click();
      await expect(detail).toBeVisible();
      await expect(detail).toContainText(/Baptista|Fisher/i);
      await expect(detail).toContainText(/Cornfield|fisher\.test/i);
      await expect(detail).toContainText('GraphPad Prism 10 Parity (Published Spec):');
      await expect(detail).toContainText(/Verification scope:/i);
    });
  }

  test('verifies VerifyMathModal Self-Test Checks & Algorithm Registry tabs, method filtering, and SHA-256 GxP certificate download', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await waitForDagSettled(page);

    await openToolsMenu(page);
    await page.getByTestId('toolbar-verify-btn').click();
    const modal = page.getByTestId('verify-math-modal');
    await expect(modal).toBeVisible();

    // 1. Self-Test Checks tab active by default, passes 45/45 checks, displays SHA-256 preview
    const selfTestTab = modal.getByTestId('verify-tab-selftest');
    const registryTab = modal.getByTestId('verify-tab-registry');
    await expect(selfTestTab).toHaveAttribute('aria-selected', 'true');
    await expect(registryTab).toHaveAttribute('aria-selected', 'false');
    await expect(modal.getByTestId('verify-summary')).toContainText('PASS', { timeout: 15_000 });
    await expect(modal.getByTestId('verify-summary')).toContainText('45 / 45 checks passed');
    await expect(modal.getByTestId('verify-sha256')).toContainText(/SHA-256:\s*[0-9a-f]{16}/);

    // 2. Switch to Algorithm Registry & Parity tab
    await registryTab.click();
    await expect(registryTab).toHaveAttribute('aria-selected', 'true');
    await expect(modal.getByTestId('verify-registry-panel')).toBeVisible();

    const allRows = modal.locator('[data-testid^="registry-row-"]');
    const totalCount = await allRows.count();
    expect(totalCount).toBeGreaterThanOrEqual(46);

    // Zero horizontal overflow in VerifyMathModal at 1280x800
    const modalOverflow = await modal.evaluate((el) => el.scrollWidth > el.clientWidth + 2);
    expect(modalOverflow, 'VerifyMathModal should not overflow horizontally at 1280x800').toBe(false);

    // 3. Filter methods cleanly via search input and expand row details
    const searchInput = modal.getByTestId('verify-registry-search');
    await searchInput.fill('Baptista');
    await expect(allRows).toHaveCount(1);
    const bpRow = modal.getByTestId('registry-row-baptista_pike_or');
    await expect(bpRow).toBeVisible();
    await bpRow.click();
    const bpDetail = modal.getByTestId('registry-detail-baptista_pike_or');
    await expect(bpDetail).toBeVisible();
    await expect(bpDetail).toContainText('Formula Summary');
    await expect(modal.getByTestId('verify-registry-scope-note')).toContainText(/Clean-room verification scope:/i);
    await expect(bpDetail).toContainText('R 4.4 Equivalent');
    await expect(bpDetail).toContainText('Python Equivalent');
    await expect(bpDetail).toContainText('Prism 10 Parity (Published Spec):');

    await searchInput.fill('DeLong');
    expect(await allRows.count()).toBeGreaterThanOrEqual(1);
    await expect(modal.getByTestId('registry-row-roc_delong')).toBeVisible();

    // Clear search and verify parity chip filter narrows cleanly
    await searchInput.fill('');
    await expect(allRows).toHaveCount(totalCount);
    await modal.getByRole('button', { name: 'Documented Variant' }).click();
    const docVariantCount = await allRows.count();
    expect(docVariantCount).toBeGreaterThan(0);
    expect(docVariantCount).toBeLessThan(totalCount);

    // Switch back to Self-Test Checks cleanly
    await selfTestTab.click();
    await expect(selfTestTab).toHaveAttribute('aria-selected', 'true');
    await expect(modal.getByTestId('verify-summary')).toContainText('45 / 45 checks passed');

    // 4. Download sigcurve-validation-certificate.json and verify schema + exact SHA-256 integrity
    const [certDownload] = await Promise.all([
      page.waitForEvent('download'),
      modal.getByTestId('verify-download-json').click(),
    ]);
    expect(certDownload.suggestedFilename()).toBe('sigcurve-validation-certificate.json');
    expect(await certDownload.failure()).toBeNull();

    const certRaw = fs.readFileSync((await certDownload.path())!, 'utf8');
    const cert = JSON.parse(certRaw) as Record<string, unknown>;
    expect(cert.schema).toBe('sigcurve-validation-certificate-v1');
    expect(cert.engineVersion).toBe('0.3.2');
    expect(cert.status).toBe('PASS');

    const summary = cert.summary as {
      passed: number;
      failed: number;
      total: number;
      passRate: number;
      allPassed: boolean;
      algorithmRegistryCount: number;
    };
    expect(summary.passed).toBe(45);
    expect(summary.failed).toBe(0);
    expect(summary.total).toBe(45);
    expect(summary.passRate).toBe(1);
    expect(summary.allPassed).toBe(true);
    expect(summary.algorithmRegistryCount).toBe(totalCount);

    expect(Array.isArray(cert.checks)).toBe(true);
    expect((cert.checks as unknown[]).length).toBe(45);
    expect(Array.isArray(cert.algorithmRegistry)).toBe(true);
    expect((cert.algorithmRegistry as unknown[]).length).toBe(totalCount);

    const sha256 = cert.sha256;
    expect(typeof sha256).toBe('string');
    expect(sha256).toMatch(/^[0-9a-f]{64}$/);

    // Independently recompute canonical SHA-256 digest and assert exact byte-for-byte match
    const { sha256: _digest, ...payloadWithoutSha256 } = cert;
    const expectedSha = crypto
      .createHash('sha256')
      .update(JSON.stringify(payloadWithoutSha256))
      .digest('hex');
    expect(sha256).toBe(expectedSha);

    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
  });
});

// ============================================================================
// 25. Privacy-Respecting GitHub Release Update Checker (Zero-Background + Offline Guard)
// ============================================================================

test.describe('25. GitHub Release Update Checker', () => {
  test('makes zero background requests on launch, respects Strict Offline Mode, and shows dismissible Update pill', async ({
    page,
  }) => {
    let releaseApiCalls = 0;
    // openscienceinfra.com is asked first; GitHub is only the fallback. Any extra data in the URL fails the test.
    await page.route(
      /^https:\/\/(openscienceinfra\.com\/api\/updates\/sigcurve\?v=[\d.]+&os=web&arch=unknown|api\.github\.com\/repos\/jameshyojaelee\/SigCurve\/releases\/latest)$/,
      async (route) => {
        releaseApiCalls += 1;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tag_name: 'v0.4.0',
            html_url: 'https://github.com/jameshyojaelee/SigCurve/releases/tag/v0.4.0',
            published_at: '2026-04-15T12:00:00Z',
            body: 'New pharmacology curves and desktop refinements.',
          }),
        });
      },
    );

    await page.goto('/');
    await expect(page.getByTestId('sigcurve-studio')).toBeVisible();
    await waitForDagSettled(page);

    // Zero background calls by default, and no update pill on launch
    expect(releaseApiCalls).toBe(0);
    await expect(page.getByTestId('toolbar-update-pill')).toHaveCount(0);

    // Open Help & Updates modal
    await page.getByTestId('toolbar-help-btn').click();
    const guide = page.getByTestId('help-guide-modal');
    await expect(guide).toBeVisible();
    await expect(guide.getByTestId('app-version-badge')).toHaveText('v0.3.2');
    await expect(guide.getByTestId('startup-update-toggle')).not.toBeChecked();

    // Enable Strict Offline Mode -> button disabled, status says Offline mode active, 0 API calls
    await guide.getByTestId('updates-strict-offline-toggle').check();
    await expect(guide.getByTestId('update-status-badge')).toHaveText('Offline mode active');
    await expect(guide.getByTestId('check-updates-btn')).toBeDisabled();
    expect(releaseApiCalls).toBe(0);

    // Disable Strict Offline Mode -> manual check detects v0.4.0
    await guide.getByTestId('updates-strict-offline-toggle').uncheck();
    await expect(guide.getByTestId('check-updates-btn')).toBeEnabled();
    await guide.getByTestId('check-updates-btn').click();

    await expect(guide.getByTestId('update-status-badge')).toHaveText('v0.4.0 available');
    expect(releaseApiCalls).toBe(1);

    const downloadLink = guide.getByTestId('update-download-link');
    await expect(downloadLink).toBeVisible();
    await expect(downloadLink).toHaveAttribute(
      'href',
      'https://jameshyojaelee.github.io/SigCurve/download/',
    );
    await expect(downloadLink).toHaveAttribute('rel', 'noopener noreferrer');

    await page.keyboard.press('Escape');
    await expect(guide).toBeHidden();

    // Compact non-intrusive Update pill appears in TopToolbar and is dismissible per version
    const pill = page.getByTestId('toolbar-update-pill');
    await expect(pill).toBeVisible();
    await expect(pill.getByTestId('toolbar-update-link')).toContainText('Update v0.4.0');
    await pill.getByTestId('toolbar-update-dismiss').click();
    await expect(pill).toHaveCount(0);
  });
});

// ============================================================================
// 26. SigCurve Guide Book (/guide/ Standalone Portal + In-App Offline Reader)
// ============================================================================

test.describe('26. SigCurve Guide Book', () => {
  test('renders standalone /guide/ with zero CDN requests, search, hash navigation, theme toggle, image loading, and opens from Studio', async ({
    page,
  }) => {
    // 1. Standalone /guide/ deep-linked to #ai-setup
    await page.goto('/guide/#ai-setup');
    const guideBook = page.getByTestId('sigcurve-guide-book');
    await expect(guideBook).toBeVisible();
    await expect(guideBook.getByTestId('guide-chapter-heading')).toContainText(
      'Connecting Claude, ChatGPT, Gemini or Local Ollama',
    );

    // Search filters and jumps cleanly to Biostatistics
    await guideBook.getByTestId('guide-search-input').fill('4PL profile-likelihood');
    await expect(guideBook.getByTestId('guide-search-results')).toBeVisible();
    await guideBook.getByTestId('guide-search-hit-biostatistics').click();
    await expect(guideBook.getByTestId('guide-chapter-heading')).toContainText(
      'Biostatistics, Curve Fitting',
    );

    // Navigate to Figures chapter and verify bundled screenshot image loads crisply
    await guideBook.getByTestId('guide-nav-figures-composer').click();
    const figImg = guideBook.locator('figure.sc-guide-figure img').first();
    await expect(figImg).toBeVisible();
    await expect.poll(async () => figImg.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(200);

    // Copy button updates label and theme toggle flips Light Paper <-> Dark Graphite
    await guideBook.getByTestId('guide-nav-cheatsheet').click();
    const copyBtn = guideBook.getByTestId('guide-copy-code').first();
    await copyBtn.click();
    await expect(copyBtn).toContainText('Copied');

    const beforeTheme = await guideBook.getAttribute('data-guide-theme');
    await guideBook.getByTestId('guide-theme-toggle').click();
    const afterTheme = await guideBook.getAttribute('data-guide-theme');
    expect(afterTheme).not.toBe(beforeTheme);

    // 2. Inside Studio: Quick Guide (?) -> Open Guide Book & Agent Hub -> AI Setup Guide
    await page.goto('/');
    await expect(page.getByTestId('sigcurve-studio')).toBeVisible();
    await waitForDagSettled(page);

    await page.getByTestId('toolbar-help-btn').click();
    const helpModal = page.getByTestId('help-guide-modal');
    await expect(helpModal).toBeVisible();
    await helpModal.getByTestId('help-open-guide-book').click();
    const modalBook = page.getByTestId('guide-book-modal');
    await expect(modalBook).toBeVisible();
    await expect(modalBook.getByTestId('guide-chapter-heading')).toContainText('5-Minute Quickstart');
    await page.keyboard.press('Escape');
    await expect(modalBook).toBeHidden();

    await openToolsMenu(page);
    await page.getByTestId('toolbar-agent-btn').click();
    const agentModal = page.getByTestId('agent-hub-modal');
    await expect(agentModal).toBeVisible();
    await agentModal.getByTestId('agent-open-ai-guide').click();
    await expect(modalBook).toBeVisible();
    await expect(modalBook.getByTestId('guide-chapter-heading')).toContainText(
      'Connecting Claude, ChatGPT, Gemini or Local Ollama',
    );
    await modalBook.getByTestId('guide-close-btn').click();
    await expect(modalBook).toBeHidden();
  });
});

test('PowerPoint pairs the exported PNG with a reopenable copy of the current workspace', async ({ page }) => {
  await page.goto('/');
  await waitForDagSettled(page);
  await selectFixture(page, 'showcase-multipanel');
  await page.getByTestId('nav-graphs-plot-superplot').click();
  const open = async () => {
    await page.getByTestId('toolbar-export-btn').click();
    await page.getByTestId('export-menu-powerpoint').click();
  };
  await open();
  const prompt = page.getByRole('dialog', { name: 'PowerPoint export' });
  await expect(prompt).toContainText('Migration SuperPlot');
  await expect(prompt).toContainText('entire workspace');
  await expect(prompt).toContainText('private file paths');
  await expect(page.getByTestId('powerpoint-slide')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('toolbar-export-btn')).toBeFocused();
  await open();
  await prompt.getByText('Cancel').click();
  await expect(prompt).toBeHidden();

  const download = async (id: string) => {
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId(id).click(),
    ]);
    return fs.readFileSync((await file.path())!);
  };
  await open();
  const files = unzipSync(await download('powerpoint-download'));
  await expect(page.getByTestId('toolbar-export-btn')).toBeFocused();
  await expect(page.getByTestId('powerpoint-progress')).toHaveText('');
  await expect(page.getByTestId('toolbar-export-btn').locator('[role=status]')).toHaveCount(0);
  expect(Object.keys(files)).toHaveLength(2);
  const source = Object.keys(files).find((name) => name.endsWith('.sigcurve'))!;
  const deck = unzipSync(files[source.replace(/\.sigcurve$/, '.pptx')]);
  const slide = strFromU8(deck['ppt/slides/slide1.xml']);
  const links = strFromU8(deck['ppt/slides/_rels/slide1.xml.rels']);
  expect(Object.keys(deck)[0]).toBe('[Content_Types].xml');
  expect(Object.keys(deck).some((name) => name.endsWith('/'))).toBe(false);
  expect(strFromU8(deck['docProps/core.xml'])).toContain('<dc:title>Migration SuperPlot</dc:title>');
  expect(strFromU8(deck['docProps/app.xml'])).toContain('<Company>SigCurve</Company>');
  const notes = strFromU8(deck['ppt/notesSlides/notesSlide1.xml']);
  expect(notes).toContain(source);
  expect(notes).toContain('Import');
  expect(slide).toContain(source);
  const id = slide.match(/<a:hlinkClick r:id="([^"]+)"/)?.[1];
  expect(id).toBeTruthy();
  const link = links.split('<Relationship ').find((r) => r.includes(`Id="${id}"`));
  expect(link).toContain(`Target="${source}"`);
  expect(link).toContain('TargetMode="External"');

  await page.getByTestId('toolbar-export-btn').click();
  const png = await download('export-menu-png');
  const media = Object.keys(deck).find((name) => name.endsWith('.png'))!;
  expect(Buffer.from(deck[media]).equals(png)).toBe(true);
  await page.getByTestId('toolbar-export-btn').click();
  const project = await download('export-menu-sigcurve');
  const original = deserializeWorkspace(project.toString());
  const paired = deserializeWorkspace(strFromU8(files[source]));
  expect(paired).toEqual({
    ...original,
    metadata: { ...original.metadata, powerPointFigure: 'graph:plot-superplot' },
  });

  await page.getByTestId('nav-layouts-layout-fig1').click();
  await open();
  await expect(prompt).toContainText('Figure 1 — Pharmacology & Cell Migration');
  const standalone = unzipSync(await download('powerpoint-slide'));
  expect(strFromU8(standalone['ppt/slides/slide1.xml'])).not.toContain('hlinkClick');
  expect(strFromU8(standalone['ppt/slides/_rels/slide1.xml.rels'])).not.toContain('External');
  expect(strFromU8(standalone['ppt/notesSlides/notesSlide1.xml'])).not.toContain('.sigcurve');
  await page.getByTestId('toolbar-export-btn').click();
  const layout = await download('export-menu-png');
  expect(Buffer.from(standalone[media]).equals(layout)).toBe(true);

  // Reopen the saved project and exercise the browser ZIP encoder on malformed UTF-16.
  paired.plots[1].name = 'A&B <trial> 🧪\ud800\u0007\ufffe';
  paired.plots.shift();
  paired.layouts = [];
  await page.evaluate((json) => localStorage.setItem('sigcurve:workspace:v1', json), JSON.stringify(paired));
  await page.reload();
  await waitForDagSettled(page);
  await open();
  const hostile = unzipSync(await download('powerpoint-slide'));
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(hostile['ppt/slides/slide1.xml']);
  expect(xml).toContain('A&amp;B &lt;trial&gt; 🧪');
  expect(xml).not.toMatch(/[\u0007\ufffe]/);
  await page.getByTestId('nav-tables-tbl-dose-response').click();
  await page.getByTestId('toolbar-export-btn').click();
  await expect(page.getByTestId('export-menu-powerpoint')).toBeDisabled();

  // Simulate Desktop receiving the paired file while a different study is open.
  await page.addInitScript(({ source, json }) => {
    Object.assign(window, {
      __TAURI__: {
        core: {
          async invoke(command: string) {
            if (command === 'get_opened_files') return [{ name: source, path: source }];
            if (command === 'read_opened_file') return Array.from(new TextEncoder().encode(json));
            if (command === 'get_strict_offline') return true;
            return null;
          },
        },
      },
    });
  }, { source, json: strFromU8(files[source]) });
  await page.goto('/?fixture=dose-response-4pl');
  await expect(page.getByTestId('nav-graphs-plot-superplot')).toHaveClass(/active/);
  await page.getByTestId('undo-btn').click();
  await expect(page.getByTestId('nav-graphs-plot-superplot')).toHaveCount(0);
  await expect(page.getByTestId('nav-graphs-plot-ic50')).toBeVisible();
});
