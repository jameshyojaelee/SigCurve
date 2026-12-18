// Run after npm run build -w @sigcurve/web. Requires Playwright Chromium and
// Python 3 with Pillow/WebP. Optional --preview-mp4 <path> requires ffmpeg.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { preview } from 'vite';

const viewport = { width: 1920, height: 1080 };
const dir = await mkdtemp(join(tmpdir(), 'sigcurve-reel-'));
const output = 'assets/sigcurve-launch-reel.webp';
const fps = 25;
const frames = 24 * fps;
const ease = (x) => {
  const t = Math.max(0, Math.min(1, x));
  return t ** 3 * (10 + t * (-15 + 6 * t));
};

// Capture actual states, including each intermediate pointer-capture preview.
// Store hit targets relative to their crops so the director never guesses at a control.
async function capture(browser, url) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2, locale: 'en-US', reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(url).origin) return route.continue();
    errors.push('Unexpected request: ' + route.request().url());
    return route.abort();
  });
  const id = name => page.getByTestId(name);
  const role = name => page.locator('svg.sc-scene-svg [data-role="' + name + '"]');
  const sheet = id('paper-sheet');
  const assets = {};
  const box = async loc => {
    const b = await loc.boundingBox();
    assert(b?.width && b.height, 'Missing geometry for ' + loc);
    return b;
  };
  const settle = async () => {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    await expect(id('status-bar')).toHaveAttribute('data-computing', 'false');
  };
  async function fixture(name) {
    await id('fixture-switcher').selectOption(name);
    await settle();
    await id('canvas-zoom-fit').click();
    await settle();
  }
  async function snap(name, from, targets = {}, end = from, bottomPad = 0) {
    await from.evaluate(el => Promise.all(el.getAnimations().filter(a =>
      Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished)));
    const a = await box(from);
    const b = await box(end);
    const x = Math.floor(a.x), y = Math.floor(a.y);
    const width = Math.ceil(Math.max(a.x + a.width, b.x + b.width)) - x;
    const height = Math.ceil(b.y + b.height + bottomPad) - y;
    assert(x >= 0 && y >= 0 && x + width <= viewport.width && y + height <= viewport.height, name);
    const points = {};
    for (const [key, loc] of Object.entries(targets)) {
      const p = await box(loc);
      points[key] = [p.x + p.width / 2 - x, p.y + p.height / 2 - y];
    }
    await page.screenshot({ path: join(dir, name + '.png'), clip: { x, y, width, height }, caret: 'hide' });
    assets[name] = { width, height, points };
  }
  // Click the real tab, then sample its CSS thumb at deterministic subframes.
  // Only the visual index is retimed. The panel and selected state come from React.
  async function slide(name, track, target, crop = track, targets = {}) {
    const index = () => track.evaluate(el => Number(el.style.getPropertyValue('--seg-index')));
    const start = await index();
    await snap(name + 0, crop, targets);
    await target.click();
    await page.mouse.move(0, 0);
    await settle();
    const end = await index();
    assert.notEqual(start, end, name);
    for (let i = 1; i <= 9; i++) {
      await track.evaluate((el, value) => el.style.setProperty('--seg-index', String(value)),
        start + (end - start) * ease(i / 9));
      await snap(name + i, crop, targets);
    }
  }
  await page.goto(url);
  const shortcut = key => page.keyboard.press('Meta+' + key);
  await fixture('dose-response-4pl');
  await shortcut('\\');
  await expect(id('split-view-shell')).toBeVisible();
  await settle();
  await snap('split', id('toolbar-split-btn'));
  const cell = id('split-pane-data').locator('tbody tr').nth(4).locator('.sc-grid-cell').nth(1);
  const curve = role('fit-curve').first();
  const marker = role('ec50-node').first();
  const stat = id('split-live-stat');
  await expect(role('fit-curve')).toHaveCount(2);
  await expect(cell).toHaveText('64.5');
  await cell.click();
  const sweep = [];
  // Each pose is an independently committed synthetic edit and an actual 4PL
  // refit. Never interpolate the SVG, IC50 or R² between analytical states.
  for (let i = 0; i <= 18; i++) {
    const value = String(Number((64.5 - 50 * ease(i / 18)).toFixed(2)));
    if (i) {
      const previous = await curve.getAttribute('points');
      await cell.dblclick();
      const editor = cell.locator('input');
      await editor.fill(value);
      await editor.press('Enter');
      await expect(cell).toHaveText(value);
      await expect(curve).not.toHaveAttribute('points', previous);
      await cell.click();
    }
    await settle();
    await snap('grid' + i, page.locator('.sc-grid-th-corner'), { cell },
      page.locator('.sc-grid-table tbody tr').last().locator('.sc-grid-cell').nth(3));
    await snap('dose' + i, sheet, { marker });
    await snap('stat' + i, stat);
    sweep.push(await stat.innerText());
  }
  console.log('Compound A, synthetic sweep', sweep[0], 'to', sweep.at(-1));
  assert.notEqual(sweep[0].split('·')[0], sweep.at(-1).split('·')[0]);
  assert.notDeepEqual(assets.dose0.points.marker, assets.dose18.points.marker);
  await shortcut('\\');
  await expect(id('split-view-shell')).toBeHidden();

  await fixture('nested-superplot');
  await id('workflow-step-data').click();
  await page.mouse.move(0, 0);
  await settle();
  await slide('workflow', id('workflow-bar'), id('workflow-step-plot'));
  await id('canvas-zoom-fit').click();
  // Leave room between the chart title and the live millimetre readout.
  for (let i = 0; i < 3; i++) await id('canvas-zoom-in').click();
  await page.mouse.move(0, 0);
  await settle();
  await expect(role('bio-replicate-mean')).toHaveCount(9);
  await expect(role('technical-point')).toHaveCount(90);
  await expect(id('rep-superplot')).toHaveClass(/active/);
  await id('inspector-tab-axes-fit').click();
  await page.mouse.move(0, 0);
  await slide('inspector', id('inspector-tabs'), id('inspector-tab-style'));
  const magic = id('inspector-magic-bar');
  const copy = id('inspector-magic-copy');
  await snap('magic', magic, { copy });
  await snap('styles', page.locator('[data-section-id="representation"]'));
  await snap('plainTools', id('canvas-float-bar'));
  await copy.click();
  await expect(id('inspector-magic-apply-all')).toBeVisible();
  await page.mouse.move(0, 0);
  await settle();
  await snap('copied', magic, { copy });
  await snap('plotTools', id('canvas-float-bar'));
  const bracket = page.locator('[data-testid^="drag-bracket-"]').last();
  const legend = id('drag-legend');
  await snap('nested', sheet, { bracket, legend });
  const grabs = {};
  async function drag(key, target, dx, dy, offset) {
    const start = await box(target);
    const x = start.x + start.width / 2 + offset, y = start.y + start.height / 2;
    grabs[key] = { dx, dy, offset };
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 0; i <= 14; i++) {
      const u = ease(i / 14);
      await page.mouse.move(x + dx * u, y + dy * u);
      await settle();
      await snap(key + i, sheet);
    }
    await expect(page.locator('.sc-snap-guide').first()).toHaveCSS('opacity', '1');
    await expect(id('drag-coord-badge')).toContainText('mm');
    await expect(id('drag-snapped-chip')).toBeVisible();
    const guide = await box(target);
    await page.mouse.up();
    await settle();
    const finish = await box(target);
    assert(Math.hypot(finish.x - start.x, finish.y - start.y) > 10);
    assert(Math.hypot(finish.x - guide.x, finish.y - guide.y) < 2);
    await snap(key + 'Done', sheet, { bracket, legend });
  }
  // Grab away from p-values and donor labels. Preserve that offset throughout.
  await drag('bracket', bracket, 0, -20, -158);
  await drag('legend', legend, 38, 19, 99);

  await fixture('kaplan-meier-survival');
  await expect(role('risk-table-arm')).toHaveCount(2);
  const paper = await box(sheet);
  const svg = await box(sheet.locator('svg.sc-scene-svg'));
  for (const label of await role('risk-table-arm').all()) {
    const arm = await label.getAttribute('data-arm');
    const l = await box(label);
    const count = await box(role('risk-table-cell').and(page.locator('[data-time="0"][data-arm="' + arm + '"]')));
    const gap = (count.x - l.x - l.width) * 120 / svg.width;
    console.log('Risk table', arm, gap.toFixed(3), 'mm');
    assert(l.x > paper.x && gap >= 4.49, 'Risk table clearance: ' + arm);
  }
  await snap('survival', sheet);
  await shortcut('Shift+a');
  const drawer = id('assistant-drawer');
  await expect(drawer).toBeVisible();
  await id('assistant-nl-input').fill('Audit study integrity');
  await expect(id('assistant-nl-match')).toContainText('Reviewer #2');
  await settle();
  await id('assistant-nl-run').click();
  await expect(id('reviewer-score-badge')).toHaveAttribute('data-grade', 'A');
  await expect(id('reviewer-score-badge')).toHaveAttribute('data-score', '100');
  await expect(id('assistant-panel-reviewer')).toContainText('10 passed');
  await settle();
  const ai = id('assistant-tab-sub-ai');
  await page.mouse.move(0, 0);
  await snap('review', drawer, { ai }, id('assistant-panel-reviewer'), 14);
  await ai.click();
  await expect(id('assistant-copy-context-btn')).toBeVisible();
  await page.mouse.move(0, 0);
  await settle();
  await snap('subscription', drawer, { ai }, id('assistant-panel-sub-ai'), 14);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();

  await fixture('showcase-multipanel');
  await id('nav-layouts-layout-fig1').click();
  await expect(id('composer-journal-preset')).toHaveValue('nature-2col');
  await id('composer-grid-toggle').click();
  await id('composer-zoom-fit').click();
  const board = page.locator('.sc-composer-board-wrap');
  const figure = id('composer-artboard').locator('.sc-scene-svg');
  const light = await figure.innerHTML();
  await id('theme-toggle').click();
  await expect(id('sigcurve-studio')).toHaveAttribute('data-theme', 'dark');
  const auto = id('composer-layout-autofit');
  const vision = id('composer-cvd-deuteranopia');
  async function layout(key) {
    await settle();
    await expect(id('composer-artboard')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await snap(key, board);
    await snap(key + 'Tools', id('composer-float-bar'), { vision });
    return figure.innerHTML();
  }
  assert.equal(await layout('dark'), light);
  await snap('presets', page.locator('.sc-canvas-bar'), { auto });
  await auto.click();
  const arranged = await layout('arranged');
  assert.notEqual(arranged, light);
  await vision.click();
  await expect(vision).toHaveClass(/active/);
  assert.notEqual(await layout('cvd'), arranged);
  await id('composer-cvd-none').click();
  await settle();
  assert.equal(await figure.innerHTML(), arranged);

  await id('toolbar-tools-btn').click();
  await id('toolbar-code-btn').click();
  const code = id('code-eject-modal').locator('.sc-modal');
  const track = code.getByRole('tablist');
  const modes = Object.fromEntries(['r', 'python', 'cli', 'bundle'].map(k => [k, id('eject-tab-' + k)]));
  await page.mouse.move(0, 0);
  await expect(id('toast-stack')).toBeHidden();
  for (const mode of ['python', 'cli', 'bundle']) {
    await slide(mode, track, modes[mode], code, modes);
    await expect(modes[mode]).toHaveAttribute('aria-selected', 'true');
    await expect(id('eject-code-preview')).not.toContainText('Unable to generate');
    assert.equal(assets[mode + 0].height, assets[mode + 9].height);
  }
  await expect(id('eject-bundle-manifest')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(code).toBeHidden();

  await shortcut('e');
  const modal = id('notion-modal').locator('.sc-modal');
  await expect(id('eln-provider-tabs').getByRole('tab')).toHaveCount(6);
  await id('notion-tab-publish').click();
  await id('notion-target-type').selectOption('databaseId');
  await expect(id('notion-db-properties-preview')).toBeVisible();
  const tabs = Object.fromEntries(['notion', 'obsidian', 'benchling'].map(k => [k, id('eln-tab-' + k)]));
  await expect(id('toast-stack')).toBeHidden();
  await page.mouse.move(0, 0);
  for (const [name, tab] of Object.entries(tabs)) {
    if (name !== 'notion') await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await page.mouse.move(0, 0);
    await settle();
    if (name === 'benchling') {
      const plot = id('benchling-preview').contentFrame().locator('img, svg').first();
      await plot.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await expect(plot).toBeInViewport({ ratio: 0.99 });
    }
    await snap(name, modal, tabs);
  }

  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  assert.deepEqual(errors, []);
  await page.close();
  return { assets, grabs };
}

// Build a display list for each 40 ms sample. Only identical poses can share
// a duration. Analytical changes and dataset changes are always hard cuts.
function scene(f, { assets, grabs }) {
  if (f >= 575) f = 0;
  const act = f < 104 ? 0 : f < 238 ? 1 : f < 337 ? 2 : f < 433 ? 3 : 4;
  const dark = act >= 3;
  const ink = dark ? '#f4f4f6' : '#111114';
  const mute = dark ? '#b5b5be' : '#585861';
  const blue = dark ? '#91baff' : '#1d4ed8';
  const teal = dark ? '#66d5c5' : '#0f766e';
  const edge = dark ? '#39393e' : '#d4d4d3';
  const ops = [];
  const u = (a, b) => ease((f - a) / (b - a));
  const slide = (track, start) => track + Math.max(0, Math.min(9, f - start));
  const lerp = (p, q, a, b) => p.map((v, i) => v + (q[i] - v) * u(a, b));
  const rect = (x, y, w, h, color) => ops.push(['rect', x, y, w, h, color]);
  const text = (s, x, y, size, weight = 500, color = ink) => ops.push(['text', s, x, y, size, weight, color]);
  const image = (key, x, y, w, shadow = false, alpha = 1) => {
    const { width, height, points } = assets[key];
    const scale = w / width;
    const h = height * scale;
    assert(x >= 96 && y >= 54 && x + w <= 1824.01 && y + h <= 1026.01, key + ' outside safe area');
    ops.push(['image', key, x, y, w, h, shadow, alpha]);
    return Object.fromEntries(Object.entries(points).map(([k, [a, b]]) => [k, [x + a * scale, y + b * scale]]));
  };
  const cursor = (p, start, end, click) => {
    if (f < start || f > end) return;
    const alpha = Math.min(u(start, start + 4), 1 - u(end - 4, end));
    ops.push(['cursor', ...p, alpha, u(click, click + 10), blue]);
  };
  rect(0, 0, 1920, 1080, dark ? '#101014' : '#f4f4f2');
  image('logo', 96, 54, 56);
  text('SigCurve', 166, 96, 40, 650);
  rect(96, 139, 1728, 2, edge);
  const chapters = ['Fit', 'SuperPlot', 'Review', 'Compose', 'Share'];
  const anchors = [750, 920, 1180, 1400, 1644, 1854];
  chapters.forEach((label, i) => {
    const x = anchors[i];
    const color = act === i ? blue : mute;
    text('0' + (i + 1), x, 92, 20, 550, color);
    text(label, x + 41, 94, 25, i === act ? 650 : 450, color);
    if (i === act) rect(x, 137, anchors[i + 1] - x - 40, 5, blue);
  });

  if (act === 0) {
    const i = Math.max(0, Math.min(18, f - 38));
    text('Live Split View', 96, 232, 51, 650);
    image('split', 485, 182, 140);
    text('⌘\\', 649, 222, 34, 550, blue);
    text('4PL dose response  ·  IC₅₀', 862, 230, 40, 600);
    const { cell } = image('grid' + i, 96, 292, 720, true);
    const { marker } = image('dose' + i, 862, 292, 962, true);
    text('Compound A  ·  Synthetic data', 96, 907, 29, 600, mute);
    image('stat' + i, 96, 936, 2 * assets['stat' + i].width);
    const target = [cell[0] - 38, cell[1]];
    const p = f < 56 ? lerp([target[0] - 100, target[1] + 80], target, 16, 32) :
      lerp(target, [marker[0] + 14, marker[1] + 13], 57, 76);
    cursor(p, 12, 94, 34);
  } else if (act === 1) {
    text('SuperPlot + Style Copy', 96, 226, 49, 650);
    text('Three donors per condition', 96, 275, 29, 500, mute);
    const w = 480;
    image(slide('workflow', 108), 96, 313, w);
    image(slide('inspector', 122), 113, 390, 446);
    const style = f < 145 ? 'magic' : 'copied';
    const { copy } = image(style, 96, 450, w);
    const expanded = u(145, 154);
    const height = assets.magic.height + (assets.copied.height - assets.magic.height) * expanded;
    image('styles', 96, 450 + w * height / assets.magic.width, w);
    cursor(lerp([copy[0] - 130, copy[1] - 18], copy, 130, 143), 128, 154, 144);
    const dragKey = (key, start) => f < start + 18 ? key + Math.min(14, f - start) : key + 'Done';
    const key = f < 165 ? 'nested' : f < 199 ? dragKey('bracket', 165) : dragKey('legend', 199);
    const x = 774, y = 168, width = 1028;
    image(key, x, y, width, true);
    image(f < 145 ? 'plainTools' : 'plotTools', 776, 973, 1024);
    const at = (control, end = false) => {
      const [a, b] = assets.nested.points[control];
      const { dx, dy, offset } = grabs[control];
      const scale = width / assets.nested.width;
      return [x + (a + offset + (end ? dx : 0)) * scale, y + (b + (end ? dy : 0)) * scale];
    };
    const b = at('bracket'), l = at('legend');
    const bEnd = at('bracket', true), lEnd = at('legend', true);
    const p = f < 165 ? lerp([b[0] + 100, b[1] + 50], b, 151, 164) :
      f < 184 ? lerp(b, bEnd, 165, 179) : f < 199 ? lerp(bEnd, l, 184, 198) : lerp(l, lEnd, 199, 213);
    cursor(p, 154, 224, f < 184 ? 165 : 199);
  } else if (act === 2) {
    text('Kaplan–Meier survival', 96, 227, 45, 650);
    text('Science Assistant    ⇧⌘A', 1230, 224, 34, 600, teal);
    image('survival', 96, 272, 1080, true);
    const key = f < 295 ? 'review' : 'subscription';
    const enter = u(241, 255);
    if (enter > 0) {
      const { ai } = image(key, 1248 + 34 * (1 - enter), 272, 504, true, enter);
      cursor(lerp([ai[0] + 90, ai[1] + 60], ai, 273, 291), 269, 305, 293);
    }
  } else if (act === 3) {
    const key = f < 367 ? 'dark' : f < 402 ? 'arranged' : 'cvd';
    text('Nature  ·  183 mm', 96, 199, 37, 600);
    text(key === 'cvd' ? 'Deuteranopia preview' : 'Two-column figure', 1450, 197, 29, 550, teal);
    const { auto } = image('presets', 96, 218, 1728);
    image(key, 179, 279, 1562);
    const { vision } = image(key + 'Tools', 390, 960, 1140);
    const p = f < 367 ? lerp([auto[0] - 195, auto[1] - 24], auto, 346, 362) : lerp(auto, vision, 377, 398);
    cursor(p, 343, 417, f < 377 ? 364 : 400);
  } else if (f < 521) {
    const modes = ['r', 'python', 'cli', 'bundle'];
    const labels = ['R · ggplot2', 'Python · SciPy', 'CLI · Snakemake', 'Reproducible ZIP'];
    const index = Math.floor((f - 433) / 22);
    const start = 433 + index * 22;
    const key = index ? slide(modes[index], start - 1) : 'python0';
    text('LIVE CODE STUDIO', 96, 423, 26, 650, teal);
    text(labels[index], 96, 508, 54, 650);
    text('One workspace, four formats', 96, 569, 30, 500, mute);
    const tabs = image(key, 724, 174, 1100);
    const p = lerp(tabs[modes[index]], tabs[modes[Math.min(index + 1, 3)]], start + 8, start + 21);
    cursor(p, 436, 509, f < start + 8 ? start - 1 : start + 21);
  } else {
    const names = ['notion', 'obsidian', 'benchling'];
    const index = Math.floor((f - 521) / 18);
    const start = 521 + index * 18;
    text('MULTI-ELN HUB    ⌘E', 96, 423, 26, 650, teal);
    text(['Notion', 'Obsidian', 'Benchling'][index], 96, 508, 54, 650);
    text(['Database row', 'Markdown and SVG', 'Notebook entry'][index], 96, 569, 30, 500, mute);
    const tabs = image(names[index], 652, 184, 1172);
    const p = lerp(tabs[names[index]], tabs[names[Math.min(index + 1, 2)]], start + 5, start + 17);
    cursor(p, 522, 569, f < start + 5 ? start - 1 : start + 17);
  }
  return ops;
}

async function render(browser, data) {
  const page = await browser.newPage({ viewport });
  data.assets.logo = { width: 512, height: 512, points: {} };
  const timeline = [];
  let last;
  for (let f = 0; f < frames; f++) {
    const ops = scene(f, data);
    const signature = JSON.stringify(ops);
    if (signature === last) timeline.at(-1).duration += 1000 / fps;
    else timeline.push({ f, duration: 1000 / fps, ops });
    last = signature;
  }
  // A separate offline canvas keeps all presentation graphics out of the app.
  await page.evaluate(({ width, height }) => {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d', { alpha: false });
    ctx.imageSmoothingQuality = 'high';
    window.images = {};
    window.draw = ops => {
      for (const [kind, ...args] of ops) {
        ctx.save();
        if (kind === 'rect') {
          const [x, y, w, h, color] = args;
          ctx.fillStyle = color;
          ctx.fillRect(x, y, w, h);
        } else if (kind === 'text') {
          const [s, x, y, size, weight, color] = args;
          ctx.font = weight + ' ' + size + 'px system-ui, sans-serif';
          ctx.letterSpacing = size > 36 ? '-1.3px' : '0px';
          ctx.fillStyle = color;
          const right = x + ctx.measureText(s).width;
          if (right > 1824 || (x === 96 && y > 280 && right > 625)) throw new Error('Caption overflow: ' + s);
          ctx.fillText(s, x, y);
        } else if (kind === 'image') {
          const [key, x, y, w, h, shadow, alpha] = args;
          ctx.globalAlpha = alpha;
          if (shadow) {
            ctx.shadowColor = 'rgba(17,17,20,.13)';
            ctx.shadowBlur = 29;
            ctx.shadowOffsetY = 9;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(x, y, w, h);
            ctx.shadowColor = 'transparent';
          }
          if (key.endsWith('Tools') || key.startsWith('stat') || key === 'split') {
            ctx.beginPath();
            ctx.roundRect(x, y, w, h, key === 'split' ? 16 : h / 2);
            ctx.clip();
          }
          ctx.drawImage(window.images[key], x, y, w, h);
        } else {
          const [x, y, alpha, phase, color] = args;
          ctx.translate(x, y);
          if (phase > 0 && phase < 1) {
            ctx.globalAlpha = alpha * (1 - phase) * 0.65;
            ctx.strokeStyle = color;
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.arc(0, 0, 7 + 32 * phase, 0, 2 * Math.PI);
            ctx.stroke();
          }
          ctx.globalAlpha = alpha;
          const arrow = new Path2D('M0 0 L2 33 L10 25 L17 39 L24 35 L17 22 L29 21 Z');
          ctx.lineJoin = 'round';
          ctx.lineWidth = 4;
          ctx.shadowColor = 'rgba(0,0,0,.33)';
          ctx.shadowOffsetY = 2;
          ctx.shadowBlur = 5;
          ctx.strokeStyle = '#fff';
          ctx.stroke(arrow);
          ctx.fillStyle = '#101014';
          ctx.fill(arrow);
        }
        ctx.restore();
      }
      return c.toDataURL().split(',')[1];
    };
  }, viewport);
  for (const name of Object.keys(data.assets)) {
    const file = name === 'logo' ? 'assets/sigcurve-icon.svg' : join(dir, name + '.png');
    const mime = name === 'logo' ? 'svg+xml' : 'png';
    const src = 'data:image/' + mime + ';base64,' + await readFile(file, 'base64');
    await page.evaluate(async ({ name, src }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      window.images[name] = img;
    }, { name, src });
  }
  for (const { f, ops } of timeline) {
    const png = await page.evaluate(ops => window.draw(ops), ops);
    await writeFile(join(dir, f + '.png'), Buffer.from(png, 'base64'));
  }
  await page.close();
  console.log(timeline.length, 'poses including holds');
  await writeFile(join(dir, 'timeline.json'), JSON.stringify(timeline.map(({ f, duration }) => [f, duration])));
}

// Lossless WebP delta frames preserve hairlines, tabular digits and white paper.
// Decode every frame, including the merged holds, before publishing the asset.
async function encode() {
  execFileSync('python3', ['-c', String.raw`
import json, os, sys
from PIL import Image, ImageChops
os.chdir(sys.argv[1])
timeline = json.load(open('timeline.json'))
poses = [Image.open(str(f) + '.png') for f, _ in timeline]
assert all(im.size == (1920, 1080) for im in poses)
poses[0].save('reel.webp', save_all=True, append_images=poses[1:],
              duration=[ms for _, ms in timeline], loop=0, lossless=True,
              method=3, minimize_size=True)
size = os.stat('reel.webp').st_size
assert size <= 12000000, size
with Image.open('reel.webp') as reel:
    assert reel.is_animated and reel.info['loop'] == 0 and reel.size == (1920, 1080)
    elapsed = 0
    source = 0
    for i in range(reel.n_frames):
        reel.seek(i)
        reel.load()
        ms = reel.info['duration']
        assert ms > 0 and ms % 40 == 0
        if 'A' in reel.getbands():
            assert reel.getextrema()[3] == (255, 255)
        rgb = reel.convert('RGB')
        # The encoder may merge identical neighbouring poses. Compare each
        # original pose against the decoded frame covering its timestamp.
        while source < len(timeline) and timeline[source][0] * 40 < elapsed + ms:
            expected = poses[source].convert('RGB')
            assert ImageChops.difference(expected, rgb).getbbox() is None, ('changed pixels', source)
            poses[source].close()
            source += 1
        low, high = rgb.crop((660, 300, 1800, 900)).convert('L').getextrema()
        assert high - low > 100, ('empty frame', i)
        if i == 0:
            opening = rgb.copy()
        elapsed += ms
    assert source == len(timeline) and elapsed == 24000
    assert ImageChops.difference(opening, rgb).getbbox() is None
    print(reel.size, reel.n_frames, 'encoded frames,', elapsed, 'ms,', size, 'bytes')
`, dir], { stdio: 'inherit' });
  const option = process.argv.indexOf('--preview-mp4');
  if (option !== -1) {
    const timeline = JSON.parse(await readFile(join(dir, 'timeline.json')));
    const mp4 = resolve(process.argv[option + 1]);
    // Expand holds as hard links. Each image gets exactly one timestamp.
    for (const [f, ms] of timeline) {
      for (let i = f; i < f + ms * fps / 1000; i++) {
        await link(join(dir, f + '.png'), join(dir, 'frame-' + i + '.png'));
      }
    }
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-framerate', String(fps), '-i', join(dir, 'frame-%d.png'),
      '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4], { stdio: 'inherit' });
    const count = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
      'stream=nb_frames', '-of', 'csv=p=0', mp4], { encoding: 'utf8' });
    assert.equal(Number(count), frames);
  }
  await copyFile(join(dir, 'reel.webp'), output);
  await copyFile(join(dir, '0.png'), 'assets/sigcurve-launch-poster.png');
}

console.log(dir);
const browser = await chromium.launch();
try {
  const server = await preview({ root: 'apps/web', preview: { host: '127.0.0.1', port: 0 } });
  let data;
  try {
    data = await capture(browser, server.resolvedUrls.local[0]);
  } finally {
    await server.close();
  }
  await render(browser, data);
} finally {
  await browser.close();
}
await encode();
await rm(dir, { recursive: true, force: true });
