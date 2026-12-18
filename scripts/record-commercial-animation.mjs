// npm run build && node scripts/record-commercial-animation.mjs
// Uses Playwright Chromium and Python 3 with Pillow's animated WebP support.
// Inspect decoded frames and the synthetic sweep in out/commercial-qc/.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { preview } from 'vite';
import { ALL_SIGCURVE_TOOL_NAMES } from '../packages/mcp-server/dist/server.js';
import { ALL_AGENT_TARGETS } from '../packages/cli/dist/agent-configs.js';

const qc = resolve('out/commercial-qc');
await mkdir(qc, { recursive: true });
const dir = await mkdtemp(join(tmpdir(), 'sigcurve-commercial-'));
const fps = 25, count = 19 * fps;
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
  await fixture('dose-response-4pl');
  await expect(id('fixture-switcher').locator('option[value]:not([value=""])')).toHaveCount(15);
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
  for (const name of ['nested-superplot', 'pharma-michaelis-menten', 'pharma-pk-clearance', 'pharma-elisa-5pl']) {
    await fixture(name);
    await snap(name, sheet);
    if (name === 'nested-superplot') {
      await id('inspector-tab-style').click();
      await id('inspector-magic-copy').click();
      await expect(id('inspector-magic-apply-all')).toBeVisible();
      await settle();
      await snap('magic', id('inspector-magic-bar'));
    }
  }
  await fixture('showcase-multipanel');
  await id('nav-layouts-layout-fig1').click();
  await expect(id('composer-journal-preset')).toHaveValue('nature-2col');
  await id('composer-grid-toggle').click();
  await id('composer-zoom-fit').click();
  await id('theme-toggle').click();
  await id('composer-layout-autofit').click();
  await settle();
  await expect(id('composer-artboard')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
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
  function text(s, x, y, size, weight = 500, color = ink, align = 'left', spacing = 0, family = sans) {
    g.font = weight + ' ' + size + 'px ' + family;
    g.fillStyle = color;
    g.letterSpacing = spacing + 'px';
    g.textAlign = align;
    const m = g.measureText(s);
    if (x - m.actualBoundingBoxLeft < -1 || x + m.actualBoundingBoxRight > 1601)
      throw new Error('Text outside stage: ' + s);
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
  function caption(s, dark = false) {
    const fg = dark ? '#efeff1' : '#fff';
    g.font = '500 29px ' + sans;
    g.letterSpacing = '0px';
    const w = Math.ceil(g.measureText(s).width) + 76;
    rect(800 - w / 2, 788, w, 68, 34, dark ? '#1d1d21' : ink, dark ? '#39393e' : null);
    text(s, 800, 832, 29, 500, fg, 'center');
  }
  function heading(title, meta, dark = false) {
    const fg = dark ? '#fff' : ink;
    text(title, 88, 100, 64, 700, fg, 'left', -2.8);
    text(meta, 1512, 92, 27, 500, dark ? '#b9b9c3' : '#505059', 'right', -0.5);
  }
  const gradient = g.createLinearGradient(480, 750, 1400, 140);
  gradient.addColorStop(0, blue);
  gradient.addColorStop(1, teal);
  // A family of sigmoids sharing one inflection point. Draw the central trace
  // over the fine construction paths with an animated dash offset.
  const sigmoid = i => 'M-12 ' + (738 + i * 12) + ' C' + (798 + i * 29) + ' ' + (738 + i * 12) +
    ' ' + (948 + i * 13) + ' ' + (738 + i * 12) + ' 1090 444 S' +
    (1230 - i * 12) + ' ' + (150 - i * 12) + ' 1612 ' + (150 - i * 12);
  const measure = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  measure.setAttribute('d', sigmoid(0));
  const length = measure.getTotalLength();
  function brand(f) {
    const tail = f >= 400;
    const t = tail ? 474 - f : f;
    const trace = ease(t / 32), lock = ease((t - 15) / 13);
    for (let x = 8; x < 1600; x += 24) rect(x, 0, 1, 900, 0, '#11111409');
    for (let y = 18; y < 900; y += 24) rect(0, y, 1600, 1, 0, '#11111409');
    for (let i = -7; i <= 7; i++) {
      layer(i ? 0.27 - Math.abs(i) * 0.023 : 0.46, () => line(sigmoid(i), gradient, i ? 1.6 : 3));
    }
    layer(1, () => {
      g.setLineDash([length, length + 2]);
      g.lineDashOffset = length * (1 - trace);
      g.lineCap = 'round';
      line(sigmoid(0), gradient, 12);
    });
    layer(lock, () => {
      g.setLineDash([6, 8]);
      line('M1090 92 V812 M886 444 H1512', amber, 2);
      g.setLineDash([]);
      const pulse = 24 + 34 * ease((t - 22) / 15);
      layer(1 - ease((t - 22) / 15), () => rect(1090 - pulse, 444 - pulse, pulse * 2, pulse * 2, pulse, '#d977061c', amber));
      rect(1067, 421, 46, 46, 23, paper);
      rect(1073, 427, 34, 34, 17, amber);
      rect(1084, 438, 12, 12, 6, '#fff');
      text('EC₅₀', 1134, 506, 38, 700, '#a44e03', 'left', -1);
    });
    const sig = text('Sig', 97, 380 + 28 * (1 - ease(t / 12)), 180, 700, ink, 'left', -8);
    text('Curve', 97 + sig, 380 + 28 * (1 - ease((t - 3) / 12)), 180, 700, ink, 'left', -8);
    const sub = ease((t - 6) / 12), last = ease((t - 10) / 12);
    layer(sub, () => text(tail ? 'macOS · Windows · Linux · Web · CLI · MCP' :
      'Open-source biostatistics & curve fitting.', 106, 477 + 18 * (1 - sub), 39, 500, '#38383f', 'left', -1.1));
    layer(last, () => text(tail ? 'MIT Open Source · Free Forever' : 'Zero subscriptions.',
      106, 533 + 18 * (1 - last), 39, 700, teal, 'left', -1.1));
  }
  function split(f) {
    const enter = ease((f - 55) / 14);
    const zoom = 0.91 + 0.09 * ease((f - 61) / 10);
    layer(ease((f - 65) / 8) - ease((f - 140) / 6), () => heading('Live Split View', '4PL dose–response  /  Demo data'));
    layer(enter - ease((f - 147) / 5), () => {
      g.translate(800, 445 + 92 * (1 - enter));
      g.scale(zoom, zoom);
      g.translate(-800, -445);
      lift(103, 148, 1394, 589);
      rect(104, 149, 1392, 63, [23, 23, 0, 0], '#fafaf9');
      ['#ff6058', '#ffbd44', '#27c840'].forEach((color, i) => rect(133 + 29 * i, 172, 17, 17, 9, color));
      text('SigCurve', 800, 191, 28, 700, ink, 'center', -0.8);
      line('M104 212 H1496 M776 212 V737', '#dcdcdf', 1.5);
      const index = Math.max(0, Math.min(24, f - 92));
      photo('grid' + index, 123, 230, 632);
      photo('dose' + index, 846, 219, 583, 4);
      rect(865, 653, 545, 61, 16, '#e8f4f1');
      text(sweep[index].fit, 1137, 694, 30, 600, teal, 'center', -1, mono);
    });
    layer(ease((f - 65) / 12) - ease((f - 147) / 7), () => caption('Edit data left · Watch curves morph live right'));
  }
  function workflows(f) {
    layer(ease((f - 146) / 7) - ease((f - 228) / 6), () => heading('15 Pharma & Lab Demos', 'Biology  /  Kinetics  /  Pharmacology'));
    const copy = ease((f - 152) / 13);
    layer(copy, () => {
      g.translate(42 * (1 - copy), 0);
      text('SuperPlot', 90, 310, 77, 700, ink, 'left', -3.6);
      text('Prism Magic', 90, 399, 77, 700, teal, 'left', -3.6);
      lift(94, 448, 421, 101, 18);
      photo('magic', 103, 457, 403);
      ['.pzfx', '.prism'].forEach((s, i) => {
        const x = 94 + i * 177;
        rect(x, 604, 160, 62, 14, '#e4ebf9', '#c9d7f2');
        text(s, x + 80, 645, 30, 600, blue, 'center', -1, mono);
      });
    });
    const plots = ['nested-superplot', 'pharma-michaelis-menten', 'pharma-pk-clearance', 'pharma-elisa-5pl'];
    plots.forEach((name, i) => {
      const p = ease((f - 152 - i * 3) / 10);
      const x = 607 + i % 2 * 461 + 75 * (1 - p), y = 143 + Math.floor(i / 2) * 312;
      layer(p, () => {
        lift(x, y, 443, 298, 19);
        const w = i ? 368 : 354;
        const title = ['SuperPlot', 'Michaelis–Menten', 'PK Half-Life', '5PL ELISA'][i];
        text(title, x + 221.5, y + 34, 26, 700, ink, 'center', -0.7);
        // Replace only the fixture title strip with the short workflow name.
        wipe(x, y + 44, 443, 250 * ease((f - 160 - i * 3) / 9), () =>
          photo(name, x + (443 - w) / 2, y + 19, w, 5));
      });
    });
    layer(ease((f - 156) / 11), () => caption('Built for 20-year Prism users · Lossless .pzfx & .prism tables'));
  }
  function paperFigure(f) {
    layer(1 - ease((f - 308) / 7), () => heading('Figure Composer', 'Nature  /  183 mm  /  2 columns', true));
    const p = ease((f - 235) / 11);
    layer(p - ease((f - 313) / 5), () => {
      const w = 1250 + 100 * p;
      photo('board', 800 - w / 2, 442 - w * images.board.height / images.board.width / 2 + 84 * (1 - p), w);
    });
    layer(ease((f - 244) / 12) - ease((f - 319) / 6), () => caption('Publication Vector SVG · PDF 1.4 · Nature / Cell / Science', true));
  }
  function bento(f) {
    const icons = [
      'M1 21 L14 34 L39 6', 'M14 7 L1 20 L14 33 M27 7 L40 20 L27 33',
      'M1 4 H14 Q20 4 20 10 Q20 4 26 4 H39 V34 H26 Q20 34 20 39 Q20 34 14 34 H1 Z M20 10 V38',
      'M20 2 L38 12 V31 L20 41 L2 31 V12 Z M2 12 L20 22 L38 12 M20 22 V41',
    ];
    const titles = ['Verified math', 'Live R & Python Code Studio', 'Multi-ELN Hub', 'AI-Native · 37 MCP Tools'];
    const colors = ['#83d6c1', '#a5bbff', '#a5bbff', '#83d6c1'];
    titles.forEach((title, i) => {
      const t = clamp((f - 318 - i * 4) / 16);
      const p = 1 - Math.exp(-7 * t) * (Math.cos(8 * t) + 7 / 8 * Math.sin(8 * t));
      layer(ease(t * 2), () => {
        g.translate(84 + i % 2 * 728, 89 + Math.floor(i / 2) * 373 + Math.round((1 - p) * 96));
        rect(0, 0, 704, 349, 32, '#19191d', '#343438');
        layer(1, () => {
          g.translate(44, 46);
          g.lineJoin = g.lineCap = 'round';
          line(icons[i], colors[i], 3.5);
        });
        text(title, 106, 81, 39, 700, '#fafafa', 'left', -1.3);
        line('M44 117 H660', '#37373d', 1.5);
        if (!i) {
          // Release benchmark: scripts/r_scipy_diff_fuzz.py --seed 42 --cases 2000
          // R 4.4.1 and SciPy 1.17.1, 2,007 cases including NIST and stress checks.
          text('27,912 / 27,912', 41, 214, 78, 700, colors[i], 'left', -3);
          text('R 4.4 + SciPy · Analytic error < 1e-10', 44, 282, 33, 500, '#dfdfe5', 'left', -0.7);
        } else if (i === 1) {
          lines.forEach((s, j) => {
            let x = 44;
            for (const token of s.split(/(library|ggplot2|ggprism|theme_prism|from|import|scipy)/)) {
              const color = /^(library|from|import)$/.test(token) ? '#a5bbff' :
                /^(ggplot2|ggprism|scipy)$/.test(token) ? '#83d6c1' : '#efeff2';
              x += text(token, x, 155 + j * 37, 24, 500, color, 'left', 0, mono);
            }
            if (x > 670) throw new Error('Code overflow: ' + s);
          });
          text('Reproducible .zip bundle', 44, 311, 26, 500, '#bdbdc8');
        } else {
          const words = i === 2 ? ['Notion · Obsidian · Benchling', 'eLabFTW · .eln · Quarto', 'Jupyter · LaTeX'] :
            ['Claude · ChatGPT · Codex', 'Cursor · Antigravity', 'Local Ollama'];
          words.forEach((s, j) => text(s, 44, 180 + 57 * j, 36, 500, j === 2 ? colors[i] : '#eeeef1', 'left', -0.6));
        }
      });
    });
  }
  // The iris opens at the EC50 marker. Opaque mattes keep outgoing labels
  // separate from incoming ones and avoid re-encoding static typography.
  function iris(p, paint) {
    if (p <= 0) return;
    layer(1, () => {
      g.beginPath();
      g.arc(1090, 444, 1210 * p, 0, 2 * Math.PI);
      g.strokeStyle = '#d97706';
      g.lineWidth = 6;
      g.stroke();
      g.clip();
      rect(0, 0, 1600, 900, 0, paper);
      paint();
    });
  }
  function wipe(x, y, w, h, paint) {
    if (w <= 0 || h <= 0) return;
    layer(1, () => {
      g.beginPath();
      g.rect(x, y, w, h);
      g.clip();
      paint();
    });
  }
  return f => {
    const cut = (a, b) => ease((f - a) / (b - a));
    rect(0, 0, 1600, 900, 0, paper);
    if (f < 68) brand(f);
    if (f >= 55 && f < 155) iris(cut(55, 68), () => split(f));
    if (f >= 146 && f < 236) layer(1 - cut(231, 236), () => workflows(f));
    layer(cut(230, 238), () => rect(0, 0, 1600, 900, 0, '#0c0c0e'));
    if (f >= 234 && f < 326) paperFigure(f);
    if (f >= 318 && f < 420) bento(f);
    iris(cut(405, 420), () => brand(f));
    return c.toDataURL().split(',')[1];
  };
}

async function render(browser) {
  const page = await browser.newPage({ viewport });
  const sweep = JSON.parse(await readFile(join(dir, 'sweep.json')));
  const names = ['nested-superplot', 'pharma-michaelis-menten', 'pharma-pk-clearance', 'pharma-elisa-5pl',
    'magic', 'board', ...sweep.flatMap((_, i) => ['grid' + i, 'dose' + i])];
  const images = {};
  for (const name of names) images[name] = 'data:image/png;base64,' + await readFile(join(dir, name + '.png'), 'base64');
  const source = async name => (await readFile(join(dir, name + '.txt'), 'utf8')).split('\n').map(s => s.trim());
  const r = await source('r'), py = await source('python');
  const lines = [r.find(s => s.startsWith('library(ggplot2)')),
    r.find(s => s.startsWith('ggprism::theme_prism(')), py.find(s => s.startsWith('from scipy import'))];
  assert(lines.every(Boolean));
  lines.splice(1, 1, ...lines[1].replace(', base_family', ',\n  base_family').split('\n'));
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
    const png = await page.evaluate(i => window.draw(i), f);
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

// Use the same Pillow/libwebp lossless delta encoder as the workbench recorder.
async function encode() {
  execFileSync('python3', ['-c', String.raw`
import json, os, sys
from pathlib import Path
from PIL import Image, ImageChops

os.chdir(sys.argv[1])
qc = Path(sys.argv[2])
timeline = json.load(open('timeline.json'))
poses = [Image.open(f'{f}.png') for f, _ in timeline]
poses[0].save('film.webp', save_all=True, append_images=poses[1:],
              duration=[ms for _, ms in timeline], loop=0,
              lossless=True, method=3, minimize_size=True)
size = os.stat('film.webp').st_size
samples = [0, 18, 43, 63, 83, 104, 128, 167, 202, 233, 238, 250, 292, 322, 330, 381, 430, 450, 474]
elapsed = source = 0
contrast = []
with Image.open('film.webp') as film:
    assert film.size == (1600, 900) and film.is_animated and film.info['loop'] == 0
    for i in range(film.n_frames):
        film.seek(i)
        film.load()
        ms = film.info['duration']
        assert ms > 0 and ms % 40 == 0
        if 'A' in film.getbands():
            assert film.getextrema()[3] == (255, 255)
        rgb = film.convert('RGB')
        if i == 0:
            first = rgb.copy()
        # Account for encoders merging identical poses into longer holds.
        while source < len(poses) and timeline[source][0] * 40 < elapsed + ms:
            expected = poses[source].convert('RGB')
            assert ImageChops.difference(expected, rgb).getbbox() is None, ('pixel mismatch', source)
            poses[source].close()
            source += 1
        lo, hi = rgb.convert('L').getextrema()
        contrast.extend([hi - lo] * (ms // 40))
        for f in samples:
            if elapsed <= f * 40 < elapsed + ms:
                rgb.save(qc / f'frame-{f:03d}.png')
        elapsed += ms
    assert source == len(poses) and elapsed == 19000
    assert ImageChops.difference(first, rgb).getbbox() is None
    result = dict(width=film.width, height=film.height, fps=25, duration_ms=elapsed,
                  ticks=len(contrast), encoded_frames=film.n_frames, loop=film.info['loop'],
                  seam_changed_pixels=0, min_luma_range=min(contrast),
                  blank_ticks=sum(x < 80 for x in contrast), bytes=size, samples=samples)
    print(result)
    assert len(contrast) == 475 and result['blank_ticks'] == 0
    assert size <= 4500000, size
    (qc / 'metrics.json').write_text(json.dumps(result, indent=2) + '\n')
`, dir, qc], { stdio: 'inherit' });
  await copyFile(join(dir, 'sweep.json'), join(qc, 'sweep.json'));
  await copyFile(join(dir, 'film.webp'), 'assets/sigcurve-commercial.webp');
  await copyFile(join(qc, 'frame-043.png'), 'assets/sigcurve-commercial-poster.png');
}

async function main() {
  console.log(dir);
  const browser = await chromium.launch();
  try {
    const server = await preview({ root: 'apps/web', preview: { host: '127.0.0.1', port: 0 } });
    try {
      await capture(browser, server.resolvedUrls.local[0]);
    } finally {
      await server.close();
    }
    await render(browser);
  } finally {
    await browser.close();
  }
}
try {
  await main();
  await encode();
} finally {
  await rm(dir, { recursive: true, force: true });
}
