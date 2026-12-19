#!/usr/bin/env node
/**
 * Deterministic generator for SigCurve's two Public Dataset Benchmark figures:
 *
 *   1. assets/benchmark-coverage.{svg,png}  (880x360 @ 2.5x -> 2200x900px)
 *      Verification coverage across 319 real public datasets (26,262 checks).
 *
 *   2. assets/benchmark-hardening.{svg,png} (880x376 @ 2.5x -> 2200x940px)
 *      Quantitative speed & accuracy improvements from stress-testing.
 *
 * All numbers are grounded strictly in SigCurve's public dataset stress-test audit.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const assetsDir = path.join(repoRoot, 'assets');

const FONT_SANS =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Helvetica Neue', Arial, sans-serif";

const COVERAGE_W = 880;
const COVERAGE_H = 360;

const HARDENING_W = 880;
const HARDENING_H = 376;

const COVERAGE_ROWS = [
  {
    name: 'Clinical & Omics',
    sub: 'Survival, ROC, Fisher, PCA',
    checks: 12036,
  },
  {
    name: 'ANOVA, REML & NIST',
    sub: 'NIST StRD, mixed models',
    checks: 10299,
  },
  {
    name: 'Curves & Kinetics',
    sub: 'IC50, NIST nonlinear, Deming',
    checks: 2239,
  },
  {
    name: 'Prism & Lab Instruments',
    sub: '.pzfx/.prism, 11 devices, R/Py',
    checks: 1688,
  },
];

const RUNTIME_ROWS = [
  {
    name: 'Beeswarm (54k rows)',
    beforeSec: 24.1,
    afterSec: 0.05,
    beforeLabel: '24.1 s',
    afterLabel: '0.05 s',
    speedup: '480× faster',
  },
  {
    name: 'Kendall corr (15k pairs)',
    beforeSec: 11.6,
    afterSec: 0.014,
    beforeLabel: '11.6 s',
    afterLabel: '0.014 s',
    speedup: '840× faster',
  },
  {
    name: 'Cell exclusions (15k×2k)',
    beforeSec: 2.15,
    afterSec: 0.009,
    beforeLabel: '2.15 s',
    afterLabel: '0.009 s',
    speedup: '240× faster',
  },
  {
    name: 'Mann-Whitney (7.9k)',
    beforeSec: 1.69,
    afterSec: 0.019,
    beforeLabel: '1.69 s',
    afterLabel: '0.019 s',
    speedup: '87× faster',
  },
];

const PARITY_ROWS = [
  {
    name: 'Real .pzfx & .prism files',
    beforePct: 94,
    afterPct: 100,
    ratio: '437 / 437',
  },
  {
    name: '11 lab instrument exports',
    beforePct: 95,
    afterPct: 100,
    ratio: '330 / 330',
  },
  {
    name: 'Live R & Python scripts',
    beforePct: 98,
    afterPct: 100,
    ratio: '757 / 757',
  },
];

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtInt(n) {
  return n.toLocaleString('en-US');
}

function buildCoverageSvg() {
  const W = COVERAGE_W;
  const H = COVERAGE_H;

  const padX = 36;
  const barX0 = 268;
  const barScaleMax = 12000;
  const barScaleW = 356; // 12,000 maps to x = 624

  const rowStartY = 144;
  const rowStep = 52;
  const gridTop = 114;
  const gridBot = 324;

  const ticks = [0, 4000, 8000, 12000];
  const gridSvg = ticks
    .map((tick) => {
      const gx = barX0 + (tick / barScaleMax) * barScaleW;
      const label = tick === 0 ? '0' : `${tick / 1000}k`;
      return `
      <line x1="${gx.toFixed(1)}" y1="${gridTop}" x2="${gx.toFixed(1)}" y2="${gridBot}" stroke="${tick === 0 ? '#CBD5E1' : '#ECEEF2'}" stroke-width="1" />
      <text x="${gx.toFixed(1)}" y="344" text-anchor="middle" font-size="13" fill="#64748B" class="num">${label}</text>`;
    })
    .join('');

  const rowsSvg = COVERAGE_ROWS.map((row, idx) => {
    const cy = rowStartY + idx * rowStep;
    const bw = (row.checks / barScaleMax) * barScaleW;
    const valX = barX0 + bw + 10;
    const pillX = 738;
    const pillW = 106;

    const divider =
      idx < COVERAGE_ROWS.length - 1
        ? `<line x1="${padX}" y1="${cy + 27}" x2="${W - padX}" y2="${cy + 27}" stroke="#F1F5F9" stroke-width="1" />`
        : '';

    return `
    <g>
      <text x="${padX}" y="${cy - 3}" font-size="14.5" font-weight="600" fill="#18181B">${esc(row.name)}</text>
      <text x="${padX}" y="${cy + 15}" font-size="13" fill="#64748B">${esc(row.sub)}</text>

      <!-- Proportional check bar -->
      <rect x="${barX0}" y="${cy - 11}" width="${bw.toFixed(1)}" height="22" rx="4" fill="#0F766E" />
      <text x="${valX.toFixed(1)}" y="${cy + 5}" font-size="14" font-weight="700" fill="#18181B" class="num halo">${fmtInt(row.checks)}</text>

      <!-- Pass rate pill -->
      <rect x="${pillX}" y="${cy - 13}" width="${pillW}" height="26" rx="13" fill="#ECFDF5" stroke="#A7F3D0" stroke-width="1" />
      <path d="M${pillX + 13} ${cy + 0.5} l3 3.2 l6.2 -6.8" fill="none" stroke="#0F766E" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
      <text x="${pillX + 28}" y="${cy + 4.5}" font-size="13" font-weight="600" fill="#0F766E" class="num">100% pass</text>
      ${divider}
    </g>`;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="cov-title cov-desc">
  <title id="cov-title">Verified on 319 Real Public Datasets</title>
  <desc id="cov-desc">Horizontal bar chart showing 26,262 verified checks across 319 real public datasets with 100% pass rate across Clinical &amp; Omics (12,036), ANOVA, REML &amp; NIST (10,299), Curves &amp; Kinetics (2,239), and Prism &amp; Lab Instruments (1,688), plus 37,734 differential oracle checks with 0 failures.</desc>
  <style>
    text { font-family: ${FONT_SANS}; }
    .num { font-variant-numeric: tabular-nums; }
    .halo { paint-order: stroke; stroke: #FCFCFB; stroke-width: 4px; stroke-linejoin: round; }
  </style>

  <defs>
    <clipPath id="cov-card-clip">
      <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10" />
    </clipPath>
  </defs>

  <!-- Light Paper card -->
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10" fill="#FCFCFB" stroke="#E4E4E7" stroke-width="1" />
  <rect x="0" y="0" width="${W}" height="4" fill="#0F766E" clip-path="url(#cov-card-clip)" />

  <!-- Header -->
  <text x="${padX}" y="42" font-size="21" font-weight="700" letter-spacing="-0.3" fill="#18181B">Verified on 319 Real Public Datasets</text>
  <text x="${padX}" y="65" font-size="13" fill="#52525B">26,262 checks vs. R 4.4, SciPy &amp; NIST · plus 37,734 differential oracle checks · 0 failures</text>
  <line x1="${padX}" y1="81" x2="${W - padX}" y2="81" stroke="#E4E4E7" stroke-width="1" />

  <!-- Column headers -->
  <text x="${padX}" y="104" font-size="13" font-weight="600" fill="#64748B">Dataset domain</text>
  <text x="${barX0}" y="104" font-size="13" font-weight="600" fill="#64748B">Verified checks</text>
  <text x="${W - padX}" y="104" text-anchor="end" font-size="13" font-weight="600" fill="#64748B">Status</text>

  <!-- Gridlines & X ticks -->
  ${gridSvg}

  <!-- Rows -->
  ${rowsSvg}
</svg>
`;
}

function buildHardeningSvg() {
  const W = HARDENING_W;
  const H = HARDENING_H;

  const padX = 32;
  const dividerX = 440;

  // Left panel: Runtime on large datasets (log10 scale from 1 ms = -3 to 40 s = 1.6)
  const leftX0 = padX;
  const leftXEnd = 420;
  const logMin = -3; // 0.001 s (1 ms)
  const logMax = 1.6; // ~40 s
  const leftBarMaxW = 326; // bars occupy x = 32..358, leaving 358..420 for value labels

  const logToW = (sec) => {
    const clamped = Math.max(logMin, Math.min(logMax, Math.log10(sec)));
    return ((clamped - logMin) / (logMax - logMin)) * leftBarMaxW;
  };

  const logTicks = [
    { val: -3, label: '1 ms', anchor: 'start' },
    { val: -2, label: '10 ms', anchor: 'middle' },
    { val: -1, label: '0.1 s', anchor: 'middle' },
    { val: 0, label: '1 s', anchor: 'middle' },
    { val: 1, label: '10 s', anchor: 'middle' },
  ];

  const rowStartY = 126;
  const rowStep = 56;

  const leftGridSvg = logTicks
    .map((t) => {
      const gx = leftX0 + ((t.val - logMin) / (logMax - logMin)) * leftBarMaxW;
      return `
      <line x1="${gx.toFixed(1)}" y1="112" x2="${gx.toFixed(1)}" y2="338" stroke="${t.val === -3 ? '#CBD5E1' : '#ECEEF2'}" stroke-width="1" />
      <text x="${gx.toFixed(1)}" y="356" text-anchor="${t.anchor}" font-size="13" fill="#64748B" class="num">${t.label}</text>`;
    })
    .join('');

  const leftRowsSvg = RUNTIME_ROWS.map((r, i) => {
    const ry = rowStartY + i * rowStep;
    const beforeW = logToW(r.beforeSec);
    const afterW = logToW(r.afterSec);

    return `
    <g>
      <text x="${leftX0}" y="${ry}" font-size="13.5" font-weight="600" fill="#18181B">${esc(r.name)}</text>
      <text x="${leftXEnd}" y="${ry}" text-anchor="end" font-size="13" font-weight="700" fill="#0F766E" class="num">${esc(r.speedup)}</text>

      <!-- Before bar -->
      <rect x="${leftX0}" y="${ry + 8}" width="${beforeW.toFixed(1)}" height="11" rx="2.5" fill="#E8A855" />
      <text x="${(leftX0 + beforeW + 7).toFixed(1)}" y="${ry + 18}" font-size="13" font-weight="600" fill="#B45309" class="num halo">${esc(r.beforeLabel)}</text>

      <!-- After bar -->
      <rect x="${leftX0}" y="${ry + 24}" width="${afterW.toFixed(1)}" height="11" rx="2.5" fill="#0F766E" />
      <text x="${(leftX0 + afterW + 7).toFixed(1)}" y="${ry + 34}" font-size="13" font-weight="700" fill="#0F766E" class="num halo">${esc(r.afterLabel)}</text>
    </g>`;
  }).join('');

  // Right panel: Real-file & numerical parity
  const rightX0 = 460;
  const rightXEnd = W - padX; // 848
  const rightBarMaxW = 322; // bars occupy 460..782, leaving 790..848 for percentage labels
  const pctLabelX = rightX0 + rightBarMaxW + 10;

  const pctTicks = [
    { val: 0, label: '0%', anchor: 'start' },
    { val: 50, label: '50%', anchor: 'middle' },
    { val: 100, label: '100%', anchor: 'end' },
  ];

  const rightGridSvg = pctTicks
    .map((t) => {
      const gx = rightX0 + (t.val / 100) * rightBarMaxW;
      return `
      <line x1="${gx.toFixed(1)}" y1="112" x2="${gx.toFixed(1)}" y2="278" stroke="${t.val === 0 ? '#CBD5E1' : '#ECEEF2'}" stroke-width="1" />
      <text x="${gx.toFixed(1)}" y="294" text-anchor="${t.anchor}" font-size="13" fill="#64748B" class="num">${t.label}</text>`;
    })
    .join('');

  const rightRowsSvg = PARITY_ROWS.map((r, i) => {
    const ry = rowStartY + i * rowStep;
    const beforeW = (r.beforePct / 100) * rightBarMaxW;
    const gapW = rightBarMaxW - beforeW;

    return `
    <g>
      <text x="${rightX0}" y="${ry}" font-size="13.5" font-weight="600" fill="#18181B">${esc(r.name)}</text>
      <text x="${rightXEnd}" y="${ry}" text-anchor="end" font-size="13" font-weight="700" fill="#0F766E" class="num">${esc(r.ratio)}</text>

      <!-- Before bar with shaded failing gap to 100% -->
      <rect x="${rightX0}" y="${ry + 8}" width="${beforeW.toFixed(1)}" height="11" rx="2.5" fill="#E8A855" />
      <rect x="${(rightX0 + beforeW).toFixed(1)}" y="${ry + 8.5}" width="${Math.max(1, gapW - 0.5).toFixed(1)}" height="10" rx="2" fill="#FEF3C7" stroke="#F59E0B" stroke-width="0.9" stroke-dasharray="2.5 2" />
      <text x="${pctLabelX}" y="${ry + 18}" font-size="13" font-weight="600" fill="#B45309" class="num">${r.beforePct}%</text>

      <!-- After bar (100% pass) -->
      <rect x="${rightX0}" y="${ry + 24}" width="${rightBarMaxW}" height="11" rx="2.5" fill="#0F766E" />
      <text x="${pctLabelX}" y="${ry + 34}" font-size="13" font-weight="700" fill="#0F766E" class="num">${r.afterPct}%</text>
    </g>`;
  }).join('');

  // Row 4 in Right panel: Large-df & NIST stats (separate clean strip so bug counts don't mix with % axis)
  const boxX = rightX0;
  const boxY = 305;
  const boxW = rightXEnd - rightX0; // 388
  const boxH = 54;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="hard-title hard-desc">
  <title id="hard-title">Real-World Stress Testing: Speed &amp; Accuracy Fixes</title>
  <desc id="hard-desc">Two side-by-side quantitative charts showing 70 edge-case bugs caught across public datasets and fixed to 0 regressions. Left: log-scale runtime reductions on large datasets from 87x to 840x faster. Right: real-file and script pass rates raised from 94-98% to 100%, plus Large-df and NIST stats reduced from 70 bugs to 0 (exact to 10^-13).</desc>
  <style>
    text { font-family: ${FONT_SANS}; }
    .num { font-variant-numeric: tabular-nums; }
    .halo { paint-order: stroke; stroke: #FCFCFB; stroke-width: 4px; stroke-linejoin: round; }
  </style>

  <defs>
    <clipPath id="hard-card-clip">
      <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10" />
    </clipPath>
  </defs>

  <!-- Light Paper card -->
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10" fill="#FCFCFB" stroke="#E4E4E7" stroke-width="1" />
  <rect x="0" y="0" width="${W}" height="4" fill="#0F766E" clip-path="url(#hard-card-clip)" />

  <!-- Header -->
  <text x="${padX}" y="38" font-size="20" font-weight="700" letter-spacing="-0.3" fill="#18181B">Real-World Stress Testing: Speed &amp; Accuracy Fixes</text>
  <text x="${padX}" y="60" font-size="13" fill="#52525B">70 edge-case bugs caught across public datasets and fixed to 0 regressions</text>

  <!-- Shared compact legend (top right) -->
  <g>
    <rect x="692" y="25" width="12" height="12" rx="2.5" fill="#E8A855" />
    <text x="710" y="36" font-size="13" font-weight="600" fill="#B45309">Before</text>
    <rect x="772" y="25" width="12" height="12" rx="2.5" fill="#0F766E" />
    <text x="790" y="36" font-size="13" font-weight="600" fill="#0F766E">After</text>
  </g>

  <line x1="${padX}" y1="74" x2="${W - padX}" y2="74" stroke="#E4E4E7" stroke-width="1" />
  <line x1="${dividerX}" y1="88" x2="${dividerX}" y2="358" stroke="#E4E4E7" stroke-width="1" />

  <!-- LEFT MINI-CHART: Runtime -->
  <text x="${leftX0}" y="98" font-size="14.5" font-weight="700" fill="#18181B">Runtime on large datasets</text>
  <text x="${leftXEnd}" y="98" text-anchor="end" font-size="13" fill="#64748B">log scale</text>
  ${leftGridSvg}
  ${leftRowsSvg}

  <!-- RIGHT MINI-CHART: Parity -->
  <text x="${rightX0}" y="98" font-size="14.5" font-weight="700" fill="#18181B">Real-file &amp; numerical parity</text>
  <text x="${rightXEnd}" y="98" text-anchor="end" font-size="13" fill="#64748B">pass rate</text>
  ${rightGridSvg}
  ${rightRowsSvg}

  <!-- Right panel Row 4: Large-df & NIST stats bug closure strip -->
  <g>
    <rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" rx="7" fill="#F8FAFC" stroke="#E2E8F0" stroke-width="1" />
    <text x="${boxX + 12}" y="${boxY + 21}" font-size="13.5" font-weight="600" fill="#18181B">Large-df &amp; NIST stats</text>
    <text x="${boxX + boxW - 12}" y="${boxY + 21}" text-anchor="end" font-size="13" font-weight="700" fill="#0F766E" class="num">exact to 10<tspan dy="-4" font-size="10">−13</tspan></text>

    <!-- Visual bug drop: 70 bugs amber bar -> 0 bugs teal pill -->
    <rect x="${boxX + 12}" y="${boxY + 33}" width="146" height="11" rx="2.5" fill="#E8A855" />
    <text x="${boxX + 166}" y="${boxY + 43}" font-size="13" font-weight="600" fill="#B45309" class="num">70 bugs</text>
    <text x="${boxX + 228}" y="${boxY + 43}" font-size="13" font-weight="600" fill="#94A3B8">→</text>

    <rect x="${boxX + 248}" y="${boxY + 28}" width="128" height="21" rx="10.5" fill="#ECFDF5" stroke="#A7F3D0" stroke-width="1" />
    <path d="M${boxX + 262} ${boxY + 38.8} l2.8 3 l5.8 -6.4" fill="none" stroke="#0F766E" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
    <text x="${boxX + 276}" y="${boxY + 43}" font-size="13" font-weight="700" fill="#0F766E" class="num">0 remaining</text>
  </g>
</svg>
`;
}

async function renderFigure(browser, name, svg, width, height) {
  const svgPath = path.join(assetsDir, `${name}.svg`);
  const pngPath = path.join(assetsDir, `${name}.png`);
  fs.writeFileSync(svgPath, svg, 'utf8');

  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2.5,
  });
  try {
    const page = await context.newPage();
    const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: ${width}px; height: ${height}px; overflow: hidden; background: #FCFCFB; }
      svg { display: block; width: ${width}px; height: ${height}px; }
    </style>
  </head>
  <body>${svg}</body>
</html>`;
    await page.setContent(html, { waitUntil: 'load' });
    await page.screenshot({
      path: pngPath,
      type: 'png',
      clip: { x: 0, y: 0, width, height },
    });
  } finally {
    await context.close();
  }

  const svgBytes = fs.statSync(svgPath).size;
  const pngBytes = fs.statSync(pngPath).size;
  console.log(
    `Generated assets/${name}.svg (${svgBytes} bytes) & assets/${name}.png (${pngBytes} bytes, ${Math.round(width * 2.5)}x${Math.round(height * 2.5)}px)`
  );
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    await renderFigure(browser, 'benchmark-coverage', buildCoverageSvg(), COVERAGE_W, COVERAGE_H);
    await renderFigure(browser, 'benchmark-hardening', buildHardeningSvg(), HARDENING_W, HARDENING_H);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
