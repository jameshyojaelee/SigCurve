// Requires built CLI/MCP packages, Playwright Chromium, Python/Pillow and FFmpeg.
// node scripts/record-commercial-animation.mjs [--capture | --render | --encode]
// Staged runs reuse files in out/commercial-qc/master. Studio builds in isolation.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { build, preview } from 'vite';
import { ALL_SIGCURVE_TOOL_NAMES } from '../packages/mcp-server/dist/server.js';
import { ALL_AGENT_TARGETS } from '../packages/cli/dist/agent-configs.js';

const qc = resolve('out/commercial-qc');
await mkdir(qc, { recursive: true });
const dir = join(qc, 'master');
const launch = resolve('out/x-launch');
await mkdir(dir, { recursive: true });
await mkdir(launch, { recursive: true });
process.env.TMPDIR = qc;
const fps = 25, count = 22 * fps;
const viewport = { width: 1600, height: 900 };
assert.equal(new Set(ALL_SIGCURVE_TOOL_NAMES).size, 37);
assert.equal(new Set(ALL_AGENT_TARGETS).size, 11);

async function capture(browser, url) {
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2,
    locale: 'en-US', reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(url).origin) return route.continue();
    errors.push(route.request().url());
    return route.abort();
  });
  const id = name => page.getByTestId(name);
  const sheet = id('paper-sheet');
  async function settle() {
    await page.mouse.move(0, 0);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    await expect(id('status-bar')).toHaveAttribute('data-computing', 'false');
  }
  async function fixture(name) {
    await id('fixture-switcher').selectOption(name);
    await settle();
    await id('canvas-zoom-fit').click();
    await settle();
  }
  async function snap(name, from, end = from) {
    const a = await from.boundingBox(), b = await end.boundingBox();
    const x = Math.floor(a.x), y = Math.floor(a.y);
    const width = Math.ceil(b.x + b.width) - x, height = Math.ceil(b.y + b.height) - y;
    assert(x >= 0 && y >= 0 && x + width <= 1920 && y + height <= 1080, name);
    await page.screenshot({ path: join(dir, name + '.png'), clip: { x, y, width, height }, caret: 'hide' });
  }
  await page.goto(url);
  const oldLabel = new RegExp(['Prism', 'Magic'].join(' '), 'i');
  await expect(page.locator('body')).not.toContainText(oldLabel);
  await fixture('dose-response-4pl');
  await id('toolbar-split-btn').click();
  await expect(id('split-view-shell')).toBeVisible();
  const grid = id('split-pane-data');
  const cell = grid.locator('tbody tr').nth(4).locator('.sc-grid-cell').nth(1);
  const curve = sheet.locator('[data-role="fit-curve"]').first();
  const stat = id('split-live-stat');
  await expect(cell).toHaveText('64.5');
  const sweep = [];
  // Each frame is a committed synthetic edit. Never tween analytical outputs.
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const value = String(Number((64.5 - 50 * t ** 3 * (10 - 15 * t + 6 * t ** 2)).toFixed(2)));
    if (i) {
      const before = await curve.getAttribute('points');
      await cell.dblclick();
      await cell.locator('input').fill(value);
      await cell.locator('input').press('Enter');
      await expect(cell).toHaveText(value);
      await expect(curve).not.toHaveAttribute('points', before);
    }
    await cell.click();
    await settle();
    await snap('grid' + i, grid.locator('.sc-grid-th-corner'),
      grid.locator('tbody tr').last().locator('.sc-grid-cell').nth(3));
    await snap('dose' + i, sheet);
    sweep.push({ value, fit: await stat.innerText() });
  }
  assert.notEqual(sweep[0].fit.split('·')[0], sweep.at(-1).fit.split('·')[0]);
  await writeFile(join(dir, 'sweep.json'), JSON.stringify(sweep, null, 2));
  await id('toolbar-split-btn').click();
  await expect(id('split-view-shell')).toBeHidden();
  await fixture('nested-superplot');
  await id('inspector-tab-style').click();
  await id('inspector-magic-copy').click();
  await expect(id('inspector-magic-apply-all')).toBeVisible();
  await settle();
  await expect(id('inspector-magic-bar')).toContainText('Style Copy');
  await expect(id('inspector-magic-bar')).not.toContainText(oldLabel);
  await snap('style', id('inspector-magic-bar'));
  async function dropInstrument(chipId, snapName) {
    await id('toolbar-import-btn').click();
    await id(chipId).click();
    await expect(id('import-detected-instrument')).toBeVisible();
    await id('import-instant-plot-btn').click();
    await expect(id('split-view-shell')).toBeVisible();
    await id('toolbar-split-btn').click();
    await expect(id('split-view-shell')).toBeHidden();
    await settle();
    await id('canvas-zoom-fit').click();
    await settle();
    await expect(sheet).not.toContainText(oldLabel);
    if (snapName === 'tapestation-qc') {
      await expect(sheet).toContainText('RINe 7.0');
      await expect(sheet.locator('[data-role="significance-bracket"]')).toHaveCount(3);
    }
    if (snapName === 'seahorse-ocr') {
      for (const name of ['Oligomycin', 'FCCP', 'Rot/AA']) await expect(sheet).toContainText(name);
    }
    await snap(snapName, sheet);
  }
  await dropInstrument('sample-seahorse', 'seahorse-ocr');
  await dropInstrument('sample-qubit', 'qubit');
  await dropInstrument('sample-tapestation', 'tapestation-qc');
  await copyFile(join(dir, 'seahorse-ocr.png'), join(qc, 'raw-seahorse-ocr.png'));
  await copyFile(join(dir, 'qubit.png'), join(qc, 'raw-qubit.png'));
  await copyFile(join(dir, 'tapestation-qc.png'), join(qc, 'raw-tapestation-qc.png'));
  await copyFile(join(dir, 'style.png'), join(qc, 'raw-style-copy.png'));
  // A separate comparison fixture keeps post-hoc p values off the XY fit.
  await id('toolbar-split-btn').click();
  const bracket = sheet.locator('[data-role="significance-bracket"]');
  await expect(bracket).toHaveCount(3);
  const first = grid.locator('tbody tr').first().locator('.sc-grid-cell').first();
  await expect(first).toHaveText('9.3');
  const comparisons = [];
  for (const value of ['9.3', '9.1', '8.9', '8.7', '8.5', '8.3']) {
    if (comparisons.length) {
      const before = await bracket.first().textContent();
      await first.dblclick();
      await first.locator('input').fill(value);
      await first.locator('input').press('Enter');
      await expect(first).toHaveText(value);
      await expect(bracket.first()).not.toHaveText(before);
    }
    await first.click();
    await settle();
    await snap('qc-grid' + comparisons.length, grid.locator('.sc-grid-th-corner'),
      grid.locator('tbody tr').nth(3).locator('.sc-grid-cell').nth(2));
    await snap('qc-plot' + comparisons.length, sheet);
    await expect(bracket).toHaveCount(3);
    comparisons.push({ value, labels: await bracket.allTextContents() });
  }
  await writeFile(join(dir, 'comparisons.json'), JSON.stringify(comparisons, null, 2));
  await id('toolbar-split-btn').click();
  await fixture('showcase-multipanel');
  await id('nav-layouts-layout-fig1').click();
  await expect(id('composer-journal-preset')).toHaveValue('nature-2col');
  await id('composer-grid-toggle').click();
  await id('composer-zoom-fit').click();
  await id('theme-toggle').click();
  await id('composer-layout-autofit').click();
  await settle();
  await expect(id('composer-artboard')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.locator('.sc-composer-board-wrap')).not.toContainText(oldLabel);
  await snap('board', page.locator('.sc-composer-board-wrap'));
  await id('toolbar-tools-btn').click();
  await id('toolbar-code-btn').click();
  const code = id('eject-code-preview');
  for (const mode of ['r', 'python', 'bundle']) {
    await id('eject-tab-' + mode).click();
    await settle();
    const source = await code.textContent();
    assert(!source.includes('Unable to generate'));
    await writeFile(join(dir, mode + '.txt'), source);
  }
  await expect(id('eject-bundle-manifest')).toBeVisible();
  assert.deepEqual(errors, []);
  await page.close();
}


// The clock is the frame index. The composition uses native Canvas2D paths,
// dimensioned 2x Studio crops, and no CSS timers, wall clock or video seeking.
function stage({ sweep, images, lines }) {
  const c = document.createElement('canvas');
  c.width = 1600;
  c.height = 900;
  const g = c.getContext('2d', { alpha: false });
  const ink = '#111114', paper = '#f4f4f2', blue = '#1d4ed8', teal = '#0f766e', amber = '#d97706';
  const sans = '"Helvetica Neue", Arial, sans-serif', mono = 'Menlo, monospace';
  const clamp = x => Math.min(1, Math.max(0, x));
  const ease = x => {
    const t = clamp(x);
    return t ** 3 * (10 - 15 * t + 6 * t * t);
  };
  function layer(opacity, paint) {
    if (opacity <= 0) return;
    g.save();
    g.globalAlpha *= Math.min(1, opacity);
    paint();
    g.restore();
  }
  function rect(x, y, w, h, r, color, border) {
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.fillStyle = color;
    g.fill();
    if (border) {
      g.strokeStyle = border;
      g.lineWidth = 1.5;
      g.stroke();
    }
  }
  function line(path, stroke, width = 1) {
    g.lineWidth = width;
    g.strokeStyle = stroke;
    g.stroke(new Path2D(path));
  }
  let bounds = [];
  function text(s, x, y, size, weight = 500, color = ink, align = 'left', spacing = 0, family = sans) {
    if (new RegExp(['Prism', 'Magic'].join(' '), 'i').test(s)) throw Error('Invalid label');
    g.font = weight + ' ' + size + 'px ' + family;
    g.fillStyle = color;
    g.letterSpacing = spacing + 'px';
    g.textAlign = align;
    const m = g.measureText(s);
    const a = g.getTransform().transformPoint({ x: x - m.actualBoundingBoxLeft, y: y - m.actualBoundingBoxAscent });
    const b = g.getTransform().transformPoint({ x: x + m.actualBoundingBoxRight, y: y + m.actualBoundingBoxDescent });
    if (a.x < 0 || b.x > 1600 || a.y < 0 || b.y > 900) throw Error('Outside frame: ' + s);
    for (const box of bounds) {
      if (a.x < box.b.x - 1 && a.y < box.b.y && b.x > box.a.x + 1 && b.y > box.a.y) {
        throw Error('Overlapping text: ' + s + ' / ' + box.s);
      }
    }
    bounds.push({ a, b, s });
    g.fillText(s, x, y);
    return m.width;
  }
  function photo(name, x, y, width, trim = 0) {
    const img = images[name], w = img.width - trim * 2, h = img.height - trim * 2;
    g.drawImage(img, trim, trim, w, h, x, y, width, width * h / w);
  }
  function lift(x, y, w, h, r = 24) {
    layer(1, () => {
      g.shadowColor = '#10182723';
      g.shadowOffsetY = 24;
      g.shadowBlur = 56;
      rect(x, y, w, h, r, '#fff');
      g.shadowColor = '#10182713';
      g.shadowOffsetY = 5;
      g.shadowBlur = 10;
      rect(x, y, w, h, r, '#fff', '#11111416');
    });
  }
  const grey = '#555d69', dark = '#101318', mint = '#72dbc3', sky = '#a9c4ff';
  const spring = x => {
    const t = clamp(x);
    return t === 1 ? 1 : 1 - Math.exp(-6.8 * t) * (Math.cos(10 * t) + 0.68 * Math.sin(10 * t));
  };
  const gradient = g.createLinearGradient(700, 740, 1430, 164);
  gradient.addColorStop(0, blue);
  gradient.addColorStop(1, teal);
  const path = n => 'M-10 ' + (753 + n * 12) + ' C' + (889 + n * 28) + ' ' + (753 + n * 12) +
    ' ' + (953 + n * 14) + ' ' + (753 + n * 12) + ' 1130 450 S' + (1288 - 12 * n) +
    ' ' + (147 - n * 12) + ' 1610 ' + (147 - n * 12);
  const measure = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  measure.setAttribute('d', path(0));
  const length = measure.getTotalLength();
  function brand(t, opacity = 1) {
    for (let x = 16; x < 1600; x += 32) rect(x, 0, 1, 900, 0, '#11111408');
    for (let y = 2; y < 900; y += 32) rect(0, y, 1600, 1, 0, '#11111408');
    for (let i = -6; i <= 6; i++) {
      layer(i ? 0.33 - 0.035 * Math.abs(i) : 0.76, () => line(path(i), gradient, i ? 1.6 : 5));
    }
    layer(1, () => {
      g.lineCap = 'round';
      g.setLineDash([length, length + 2]);
      g.lineDashOffset = length * (1 - ease(t / 26));
      line(path(0), gradient, 14);
    });
    layer(ease((t - 13) / 6), () => {
      g.setLineDash([6, 8]);
      line('M1130 92 V802 M935 450 H1512', amber, 2);
      g.setLineDash([]);
      const r = 24 * spring((t - 13) / 12);
      rect(1130 - r, 450 - r, 2 * r, 2 * r, r, '#fff');
      rect(1113, 433, 34, 34, 17, amber);
      rect(1124, 444, 12, 12, 6, '#fff');
      text('EC₅₀', 1171, 510, 36, 700, '#984407', 'left', -1);
    });
    layer(opacity, () => {
      text('SigCurve', 90, 328 + 18 * (1 - ease(t / 11)), 180, 700, ink, 'left', -9);
      text('Drop raw lab files.', 101, 442, 65, 700, blue, 'left', -2.8);
      text('Publish real science.', 101, 515, 65, 700, ink, 'left', -2.8);
      text('Free · MIT', 104, 611, 30, 700, teal, 'left', -0.6);
      line('M272 585 V615', '#aab2bb', 2);
      text('macOS  ·  Windows  ·  Linux  ·  Web', 301, 611, 30, 500, grey, 'left', -0.4);
    });
  }
  function wordmark(inverse = false) {
    photo('icon', 74, 43, 48);
    text('SigCurve', 133, 79, 34, 700, inverse ? '#fff' : ink, 'left', -1.5);
  }
  function tick(x, y, color) {
    layer(1, () => {
      g.translate(x, y);
      g.lineCap = g.lineJoin = 'round';
      line('M-8 0 L-2 6 L9 -6', color, 3.5);
    });
  }
  function title(a, b, t, inverse = false) {
    const x = 74 + text(a, 74, 170, 68, 700, inverse ? '#fff' : ink, 'left', -3);
    const p = spring(t / 14);
    layer(ease(t / 7), () => text(b, x + 18, 170 + 23 * (1 - p), 68, 700,
      inverse ? mint : blue, 'left', -3));
  }
  function sheet(name, x, y, w, h) {
    const img = images[name];
    const width = Math.min(w, (img.width - 10) * h / (img.height - 10));
    const height = width * (img.height - 10) / (img.width - 10);
    photo(name, x + (w - width) / 2, y + (h - height) / 2, width, 5);
  }
  const files = [
    ['TapeStation', '.csv / .xml'], ['Seahorse XF', '.xlsx / .csv'], ['Qubit', '.csv'],
    ['NanoDrop', '.tsv'], ['QuantStudio', '.xlsx'], ['Bio-Rad CFX', '.csv'],
    ['Incucyte', '.txt'], ['BMG / BioTek / SoftMax / Tecan', ''],
  ];
  function pill(i, x, y, active) {
    const [label, ext] = files[i];
    const color = active ? '#fff' : blue;
    layer(1, () => {
      g.translate(x, y);
      rect(0, 0, 494, 63, 17, active ? blue : '#fff', active ? blue : '#d6dbe2');
      g.lineJoin = 'round';
      line('M22 16 H38 L47 25 V47 H22 Z M37 16 V26 H47 M28 33 H41 M28 39 H38', color, 2.3);
      text(label, 64, 41, ext ? 28 : 25, 600, active ? '#fff' : ink, 'left', -0.7);
      if (ext) text(ext, 470, 40, 22, 500, active ? '#fff' : grey, 'right', 0, mono);
    });
  }
  function instruments(t) {
    wordmark();
    text('11 bench instruments · zero copy-paste', 1524, 79, 32, 700, teal, 'right', -0.9);
    title('Drop raw lab files.', 'Instant publication plots.', t);
    const index = t < 56 ? 0 : t < 103 ? 1 : 2;
    const age = t - [10, 56, 103][index];
    const flight = ease(age / 9);
    const arrival = spring((age - 17) / 10);
    const y = 213 + index * 80;
    const cardY = 210 + Math.round(8 * Math.sin(Math.PI * clamp((age - 11) / 7)));
    lift(608, cardY, 916, 632);
    files.forEach((_, i) => {
      const p = spring((t - i * 0.85) / 12);
      layer(ease((t - i * 0.85) / 6), () => {
        const x = 76 - Math.round(47 * (1 - p));
        if (i === index && age >= 0 && age < 13) {
          rect(x, y, 494, 63, 17, '#e1e8f6', '#c7d3f2');
        } else pill(i, x, 213 + i * 80, i === index && age >= 13);
      });
    });
    if (age < 13) {
      layer(1, () => {
        g.setLineDash([10, 9]);
        g.strokeStyle = '#a3b8e8';
        g.lineWidth = 2.5;
        g.beginPath();
        g.roundRect(641, 241, 850, 567, 18);
        g.stroke();
      });
      photo('icon', 1016, 540, 100);
      text('Drop into SigCurve', 1066, 694, 41, 700, ink, 'center', -1.5);
      rect(789, 370, 554, 108, 28, '#eef3ff', '#b7caf3');
      if (age >= 0) {
        const x = 76 + Math.round(743 * flight);
        const top = y + Math.round((392 - y) * ease((age - 6) / 6) - 9 * Math.sin(Math.PI * flight));
        layer(1, () => {
          g.shadowColor = '#193b8c30';
          g.shadowOffsetY = 11;
          g.shadowBlur = 20;
          rect(x, top, 494, 63, 17, blue);
        });
        pill(index, x, top, true);
      }
    } else {
      const plot = ['tapestation-qc', 'seahorse-ocr', 'qubit'][index];
      const label = ['TapeStation', 'Seahorse XF', 'Qubit'][index];
      rect(609, cardY + 1, 914, 68, [23, 23, 0, 0], '#e3f3ef');
      tick(646, cardY + 35, teal);
      text('Detected · ' + label, 670, cardY + 44, 26, 700, teal, 'left', -0.6);
      text(index === 1 ? 'OCR plot ready' : 'Instant QC plot ready', 1492, cardY + 44, 25, 600, teal, 'right', -0.5);
      const p = ease((age - 12) / 6);
      layer(p, () => {
        const scale = 0.92 + 0.08 * p;
        g.translate(1066, 554);
        g.scale(scale, scale);
        g.translate(-1066, -554);
        sheet(plot, 618, 289, 896, index === 2 ? 493 : 544);
      });
      if (index === 2) layer(ease((age - 17) / 5), () => {
        const dy = 10 * (1 - arrival);
        rect(845, 780 + dy, 442, 47, 23, '#fff1da');
        text('Out-of-range readings auto-excluded', 1066, 812 + dy, 23, 600, '#844008', 'center', -0.2);
      });
    }
  }
  function split(t) {
    const dose = t >= 43;
    const i = dose ? Math.round(24 * clamp((t - 56) / 30)) : Math.floor(5 * clamp((t - 8) / 10));
    wordmark();
    text('Live Split View   /   Synthetic data', 1524, 79, 30, 600, grey, 'right', -0.6);
    title('Edit a cell.', dose ? 'Refit the 4PL curve.' : 'Update Tukey comparisons.', dose ? t - 43 : t);
    lift(76, 215, 1448, 622);
    rect(77, 216, 1446, 67, [23, 23, 0, 0], '#f9fafb');
    line('M76 283 H1524 M787 215 V837', '#dce1e7', 2);
    text(dose ? 'Compound A' : 'TapeStation', 108, 260, 28, 700, ink, 'left', -0.7);
    text(dose ? 'Rep 1' : 'Fresh_Frozen', 751, 260, 25, 500, blue, 'right');
    text(dose ? 'Dose response' : 'RINe QC', 823, 260, 28, 700, ink, 'left', -0.7);
    rect(1360, 232, 135, 36, 18, '#ddf3ed');
    tick(1383, 250, teal);
    text(dose ? 'Refit' : 'Live', 1438, 258, 22, 700, teal, 'center');
    if (dose) {
      photo('grid' + i, 105, 307, 652);
      sheet('dose' + i, 796, 292, 717, 451);
      rect(838, 748, 635, 65, 15, '#e3f3ef');
      text(sweep[i].fit.replace('LogIC50', 'log IC₅₀'), 1155, 792, 33, 600, teal, 'center', -0.6, mono);
    } else {
      photo('qc-grid' + i, 102, 350, 662);
      text('Fresh_Frozen  vs  RNAlater', 432, 626, 30, 500, grey, 'center', -0.6);
      text(lines.comparisons[i].labels[0], 432, 705, 54, 700, teal, 'center', -1.8, mono);
      sheet('qc-plot' + i, 799, 300, 711, 524);
    }
  }
  function migration(t) {
    wordmark(true);
    text('Figure Composer   /   Nature · 183 mm', 1524, 79, 30, 600, sky, 'right', -0.7);
    title('Bring your Prism tables.', 'Export vector figures.', t, true);
    text('Table import/export', 78, 289, 38, 700, '#fff', 'left', -1.1);
    for (let i = 0; i < 2; i++) {
      const p = spring((t - 3 - 3 * i) / 15);
      layer(ease((t - 3 - 3 * i) / 7), () => {
        const x = 78 + (1 - p) * 28;
        const y = 318 + 84 * i;
        rect(x, y, 420, 72, 16, '#1e2632', '#354355');
        text(i ? '.prism' : '.pzfx', x + 24, y + 48, 34, 600, sky, 'left', -1, mono);
        text(i ? 'v10' : 'v5–9', x + 394, y + 47, 30, 500, '#fff', 'right');
      });
    }
    text('Style Copy · One click', 78, 556, 35, 700, '#fff', 'left', -1.1);
    rect(78, 587, 420, 101, 14, '#fafaf8');
    photo('style', 85, 595, 406);
    const tap = Math.sin(Math.PI * clamp((t - 25) / 9));
    layer(ease((t - 10) / 6) - ease((t - 36) / 6), () => {
      const p = ease((t - 10) / 14);
      g.translate(448 + 58 * (1 - p), 662 + 36 * (1 - p));
      g.scale(1 - tap * 0.15, 1 - tap * 0.15);
      g.lineJoin = 'round';
      const cursor = new Path2D('M0 0 L3 35 L12 26 L21 42 L28 38 L19 22 L32 21 Z');
      g.fillStyle = ink;
      g.fill(cursor);
      g.strokeStyle = '#fff';
      g.lineWidth = 2.5;
      g.stroke(cursor);
    });
    photo('board', 545, 263, 979);
    line('M78 738 H1522', '#39414d', 2);
    text('Layered SVG  ·  PDF 1.4', 77, 815, 43, 700, mint, 'left', -1.5);
    text('Nature  /  Cell  /  Science    ·    mm presets', 1524, 814, 33, 500, '#fff', 'right', -0.5);
  }
  function handoff(t) {
    wordmark(true);
    text('Code Studio   /   Tidy CSV auto-pivot', 1524, 79, 30, 600, sky, 'right', -0.7);
    title('One click to', 'R & Python.', t, true);
    for (let i = 0; i < 2; i++) {
      const x = 76 + i * 735;
      const y = 221;
      rect(x, y, 712, 226, 22, '#1a202b', '#354155');
      text(i ? 'analysis.py' : 'analysis.R', x + 33, y + 52, 30, 600, i ? mint : sky, 'left', -0.8, mono);
      line('M' + x + ' 297 h712', '#354155', 1.5);
      lines.code[i].forEach((s, j) => {
        const a = ease((t - i * 3 - 2 * j) / 7);
        layer(a, () => {
          let u = x + 33 + 12 * (1 - a);
          for (const token of s.split(/(library|ggplot2|ggprism|theme_prism|from|import|scipy|pandas|numpy)/)) {
            if (!token) continue;
            const color = /^(library|from|import)$/.test(token) ? sky :
              /^(ggplot2|ggprism|scipy|numpy|pandas)$/.test(token) ? mint : '#eef2f8';
            u += text(token, u, 338 + j * 39, 25, 500, color, 'left', 0, mono);
          }
          if (u > x + 697) throw Error('Code overflow: ' + s);
        });
      });
    }
    const blocks = [
      ['Multi-ELN', 'Notion · Obsidian · Benchling', '.eln archives · LaTeX'],
      ['AI without an API key', '37 MCP tools · Local Ollama', 'Reviewer #2 audit'],
    ];
    blocks.forEach(([name, a, b], i) => {
      const p = spring((t - i * 3 - 5) / 14);
      layer(ease((t - i * 3 - 5) / 7), () => {
        const x = 79 + i * 735, y = 549 + (1 - p) * 21;
        text(name, x, y, 50, 700, i ? mint : sky, 'left', -1.9);
        text(a, x, y + 64, 36, 500, '#fff', 'left', -0.8);
        text(b, x, y + 118, 36, 500, '#fff', 'left', -0.8);
      });
    });
    line('M78 739 H1522', '#39414d', 2);
    layer(ease((t - 14) / 8), () => {
      text('Copy context to your existing Claude, ChatGPT or Gemini subscription.', 800, 813, 36, 500, '#fff', 'center', -0.7);
    });
  }
  function trust(t) {
    wordmark();
    text('MIT Open Source', 1524, 79, 32, 700, teal, 'right', -0.9);
    const statements = [
      ['27,912', 'checks passed', 'R 4.4 · SciPy · NIST StRD'],
      ['113/113', 'real wet-lab exports verified', '11 bench instruments'],
    ];
    statements.forEach(([n, label, source], i) => {
      const p = spring((t - i * 4) / 16);
      const x = 76 + 762 * i;
      const y = 431 + Math.round((1 - p) * 38);
      layer(i ? ease((t - 4) / 7) : 1, () => {
        text(n, x - 7, y, 159, 700, i ? teal : blue, 'left', -8);
        text(label, x, y + 85, 45, 700, ink, 'left', -1.6);
        text(source, x, y + 149, 35, 500, grey, 'left', -0.5);
      });
    });
    line('M76 700 H1524', '#c9d1d8', 2);
    text('github.com/jameshyojaelee/SigCurve', 76, 792, 35, 600, ink, 'left', -1, mono);
    text('Free · macOS · Windows · Linux · Web', 1524, 792, 32, 500, grey, 'right', -0.6);
  }
  // Cuts keep separate analytical states distinct. Dissolve only the end card.
  const endCard = document.createElement('canvas');
  endCard.width = c.width;
  endCard.height = c.height;
  return f => {
    bounds = [];
    rect(0, 0, 1600, 900, 0, f >= 315 && f < 476 ? dark : paper);
    if (f < 45) brand(f);
    else if (f < 200) instruments(f - 45);
    else if (f < 315) split(f - 200);
    else if (f < 391) migration(f - 315);
    else if (f < 476) handoff(f - 391);
    else if (f < 535) {
      trust(f - 476);
      if (f === 534) endCard.getContext('2d').drawImage(c, 0, 0);
    } else {
      brand(0, ease((f - 541) / 6));
      layer(1 - ease((f - 534) / 7), () => g.drawImage(endCard, 0, 0));
    }
    return c.toDataURL().split(',')[1];
  };
}

async function render(browser) {
  const page = await browser.newPage({ viewport });
  const sweep = JSON.parse(await readFile(join(dir, 'sweep.json')));
  const comparisons = JSON.parse(await readFile(join(dir, 'comparisons.json')));
  const names = ['qubit', 'seahorse-ocr', 'tapestation-qc', 'style', 'board',
    ...comparisons.flatMap((_, i) => ['qc-grid' + i, 'qc-plot' + i]),
    ...sweep.flatMap((_, i) => ['grid' + i, 'dose' + i])];
  const images = { icon: 'data:image/svg+xml;base64,' + await readFile('assets/sigcurve-icon.svg', 'base64') };
  for (const name of names) images[name] = 'data:image/png;base64,' + await readFile(join(dir, name + '.png'), 'base64');
  const source = async name => (await readFile(join(dir, name + '.txt'), 'utf8')).split('\n').map(s => s.trim());
  const r = await source('r'), py = await source('python');
  const snippets = [r.find(s => s.startsWith('library(ggplot2)')),
    r.find(s => s.startsWith('ggprism::theme_prism(')), py.find(s => s.startsWith('from scipy import'))];
  assert(snippets.every(Boolean));
  const lines = { comparisons, code: [
    [snippets[0], ...snippets[1].replace(', base_family', ',\n  base_family').split('\n')],
    [py.find(s => s.startsWith('import numpy')), py.find(s => s.startsWith('import pandas')), snippets[2]],
  ] };
  assert((await source('bundle')).some(s => s.includes('.zip')));
  await page.evaluate(async data => {
    await Promise.all(Object.entries(data.images).map(async ([name, src]) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      data.images[name] = img;
    }));
    window.data = data;
  }, { images, sweep, lines });
  await page.addScriptTag({ content: 'window.draw = (' + stage.toString() + ')(window.data)' });
  const timeline = [];
  let prev;
  for (let f = 0; f < count; f++) {
    const png = await page.evaluate(i => window.draw(i), f).catch(e => {
      throw Error('Frame ' + f + ': ' + e.message);
    });
    if (png === prev) {
      timeline.at(-1)[1] += 1000 / fps;
    } else {
      await writeFile(join(dir, f + '.png'), Buffer.from(png, 'base64'));
      timeline.push([f, 1000 / fps]);
      prev = png;
    }
  }
  await writeFile(join(dir, 'timeline.json'), JSON.stringify(timeline));
  console.log(timeline.length, 'distinct poses including holds');
  await page.close();
}

// Encode in scratch first. Publish only when all three decoded loops pass.
async function encode() {
  execFileSync('python3', ['-c', String.raw`
import json, os, subprocess, sys
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageFont

os.chdir(sys.argv[1])
qc = Path.cwd().parent
timeline = json.load(open('timeline.json'))
webp, gif, mp4 = map(Path, ['film.webp', 'sigcurve-x.gif', 'sigcurve-x.mp4'])
samples = [0, 32, 62, 89, 136, 182, 204, 231, 251, 270, 302, 344, 442, 512, 541, 549]
labels = ['Brand', 'Hook', 'Drop', 'TapeStation', 'Seahorse', 'Qubit', 'Tukey', 'Tukey edit',
          '4PL', 'Refit', '4PL result', 'Export', 'Code / AI', 'Trust', 'Dissolve', 'Return']
ticks = int(sys.argv[2])
duration = ticks * 40
metrics = {}
contact = Image.new('RGB', (3 * 480, len(samples) * 300), '#171b22')
draw = ImageDraw.Draw(contact)
font = ImageFont.load_default(size=16)

def record(label, frame, tick, hold):
    for i, target in enumerate(samples):
        if tick <= target < tick + hold:
            col = ['WebP', 'GIF', 'MP4'].index(label)
            path = ('frame-' if not col else 'x-' + label.lower() + '-frame-') + f'{target:03d}.png'
            frame.save(qc / path)
            x, y = col * 480, i * 300
            draw.text((x+10, y+5), f'{label}   {target/25:.2f} s   {labels[i]}', font=font, fill='white')
            contact.paste(frame.resize((480, 270), Image.Resampling.LANCZOS), (x, y+30))

def audit(label, path, frames, size, loop=None):
    count = elapsed = 0
    minimum = 255
    for rgb, ms in frames:
        assert rgb.size == size and ms > 0 and ms % 40 == 0
        if count == 0:
            first = rgb.copy()
        lo, hi = rgb.convert('L').getextrema()
        minimum = min(minimum, hi-lo)
        assert hi-lo >= 80, (label, elapsed, hi-lo)
        record(label, rgb, elapsed//40, ms//40)
        elapsed += ms
        count += 1
    assert elapsed == duration, (label, elapsed)
    diff = ImageChops.difference(first, rgb)
    bands = diff.split()
    changed = size[0]*size[1] - ImageChops.lighter(ImageChops.lighter(*bands[:2]), bands[2]).histogram()[0]
    row = dict(width=size[0], height=size[1], fps=25, duration_ms=elapsed, ticks=ticks,
               encoded_frames=count, loop=loop, seam_changed_pixels=changed, min_luma_range=minimum,
               blank_ticks=0, bytes=path.stat().st_size)
    print(label, row, flush=True)
    assert changed == 0, (label, changed)
    metrics[label] = row

def decode(path, check=False):
    with Image.open(path) as im:
        assert im.info['loop'] == 0 and im.is_animated
        elapsed = source = 0
        for i in range(im.n_frames):
            im.seek(i)
            im.load()
            ms = im.info.get('duration', 40)
            rgb = im.convert('RGB')
            if check:
                if 'A' in im.getbands():
                    assert im.getextrema()[3] == (255,255)
                while source < len(timeline) and timeline[source][0] * 40 < elapsed + ms:
                    with Image.open(f'{timeline[source][0]}.png') as expected:
                        assert not ImageChops.difference(rgb, expected.convert('RGB')).getbbox(), source
                    source += 1
            elapsed += ms
            yield rgb, ms
        if check:
            assert source == len(timeline)

# Encode lossless, variable-duration holds. Re-expand *decoded* durations before
# either FFmpeg pass. Passing one PNG per pose shortens every static hold.
poses = [Image.open(f'{f}.png') for f, _ in timeline]
poses[0].save(webp, save_all=True, append_images=poses[1:], loop=0,
              duration=[ms for _, ms in timeline], lossless=True, method=4, minimize_size=True)
for pose in poses:
    pose.close()
audit('WebP', webp, decode(webp, True), (1600,900), 0)
assert webp.stat().st_size <= 4500000
scale = 'scale=1280:720:flags=lanczos'
def stream(args):
    cmd = ['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s','1600x900','-r','25','-i','-']
    with subprocess.Popen(cmd + args, stdin=subprocess.PIPE) as ff:
        sent = 0
        for rgb, dur_ms in decode(webp):
            raw = rgb.tobytes()
            reps = max(1, round(dur_ms / 40))
            for _ in range(reps):
                ff.stdin.write(raw)
            sent += reps
        ff.stdin.close()
        assert sent == ticks and ff.wait() == 0

# Constant QP and a forced final IDR keep the two decoded loop endpoints identical.
stream(['-map','0:v','-c:v','libx264','-preset','fast','-qp','15','-pix_fmt','yuv420p',
        '-r','25','-movflags','+faststart','-force_key_frames',f'expr:eq(n,{ticks-1})',str(mp4),
        '-map','0:v','-vf',scale+',palettegen=reserve_transparent=1','-frames:v','1','palette.png'])
stream(['-i','palette.png','-filter_complex',
        '[0:v]'+scale+'[small];[small][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
        '-loop','0','-final_delay','4',str(gif)])
audit('GIF', gif, decode(gif), (1280,720), 0)
assert gif.stat().st_size < 14000000

video = json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',mp4]))['streams']
assert len(video) == 1
v = video[0]
assert v['codec_name'] == 'h264' and v['pix_fmt'] == 'yuv420p' and v['r_frame_rate'] == v['avg_frame_rate'] == '25/1'
assert int(v['nb_frames']) == ticks and round(float(v['duration'])*1000) == duration
container = mp4.read_bytes()
assert 0 < container.index(b'moov') < container.index(b'mdat')
def video_frames():
    with subprocess.Popen(['ffmpeg','-v','error','-i',mp4,'-f','rawvideo','-pix_fmt','rgb24','-'],
                          stdout=subprocess.PIPE) as ff:
        while True:
            raw = ff.stdout.read(1600*900*3)
            if not raw:
                break
            yield Image.frombytes('RGB', (1600,900), raw), 40
        assert ff.wait() == 0
audit('MP4', mp4, video_frames(), (1600,900))
metrics['MP4'].update(codec=v['codec_name'], pixel_format=v['pix_fmt'], faststart=True)
metrics['poster'] = dict(source_tick=89, bytes=(qc/'frame-089.png').stat().st_size)
metrics['samples'] = samples
contact.save(qc/'contact.png')
(qc/'metrics.json').write_text(json.dumps(metrics, indent=2)+'\n')
`, dir, String(count)], { stdio: 'inherit' });
  for (const name of ['sweep.json', 'comparisons.json']) {
    await copyFile(join(dir, name), join(qc, name));
  }
  await copyFile(join(dir, 'film.webp'), 'assets/sigcurve-commercial.webp');
  await copyFile(join(qc, 'frame-089.png'), 'assets/sigcurve-commercial-poster.png');
  for (const name of ['sigcurve-x.gif', 'sigcurve-x.mp4']) {
    await copyFile(join(dir, name), join(launch, name));
  }
}

async function studio(browser) {
  const config = { root: 'apps/web', configLoader: 'runner', logLevel: 'warn',
    cacheDir: join(qc, 'vite-cache'), build: { outDir: join(qc, 'studio'), emptyOutDir: true } };
  await build(config);
  const server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } });
  try {
    await capture(browser, server.resolvedUrls.local[0]);
  } finally {
    await server.close();
  }
}
const mode = process.argv[2];
assert([undefined, '--capture', '--render', '--encode'].includes(mode));
if (mode !== '--encode') {
  const browser = await chromium.launch();
  try {
    if (mode !== '--render') await studio(browser);
    if (mode !== '--capture') await render(browser);
  } finally {
    await browser.close();
  }
}
if (!mode || mode === '--encode') await encode();
