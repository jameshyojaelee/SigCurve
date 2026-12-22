#!/usr/bin/env node
/**
 * Builds SigCurve's self-contained OpenScienceInfra-iOS Studio Module into
 * `apps/web/dist-ios/` conforming to `OpenScienceInfra-iOS/STUDIO_CONTRACT.md` (v1).
 *
 * - Builds Vite with `base: "./"`, `VITE_OSI_MOBILE=1`, main studio entrypoint only
 *   (omitting desktop `download/` and `guide/` pages to keep the iOS IPA lean).
 * - Copies `apps/web/public/sigcurve-icon.svg` -> `apps/web/dist-ios/icon.svg`.
 * - Emits `apps/web/dist-ios/studio.manifest.json` (`schemaVersion: 1`, `slug: "sigcurve"`,
 *   `discipline: "analysis"`, `accentHex: "#60a5fa"`).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIR = path.join(ROOT, 'apps', 'web');
const DIST_IOS = path.join(WEB_DIR, 'dist-ios');
const ROOT_PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = String(ROOT_PKG.version || '0.3.2');

console.log(`[build:ios-module] Building SigCurve v${VERSION} mobile module -> ${path.relative(ROOT, DIST_IOS)}`);

execFileSync(
  process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['run', 'build', '-w', '@sigcurve/web'],
  {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      VITE_OSI_MOBILE: '1',
    },
  },
);

// Remove desktop-only static public subdirs copied by Vite (`guide/`, `download/`)
for (const desktopDir of ['guide', 'download']) {
  const target = path.join(DIST_IOS, desktopDir);
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
  }
}

// Emit square brand icon (`icon.svg`)
const srcIcon = path.join(WEB_DIR, 'public', 'sigcurve-icon.svg');
const destIcon = path.join(DIST_IOS, 'icon.svg');
if (!fs.existsSync(srcIcon)) {
  throw new Error(`Missing SigCurve brand icon at ${srcIcon}`);
}
fs.copyFileSync(srcIcon, destIcon);

// Emit `studio.manifest.json` matching STUDIO_CONTRACT.md v1 & studios.lock.json
const manifest = {
  schemaVersion: 1,
  slug: 'sigcurve',
  name: 'SigCurve',
  version: VERSION,
  discipline: 'analysis',
  tagline: 'Biostatistics, 43 curve models & publication graphing',
  replaces: 'GraphPad Prism & OriginPro',
  accentHex: '#60a5fa',
  icon: 'icon.svg',
  entry: 'index.html',
  pluginName: 'sigcurve',
  supportedExtensions: ['sigcurve', 'pzfx', 'prism', 'csv', 'tsv', 'xlsx'],
  handoffIn: [
    'application/x-prism-pzfx',
    'text/csv',
    'application/vnd.sigcurve.table+json',
  ],
  handoffOut: ['image/svg+xml', 'application/pdf', 'text/x-python', 'text/x-r'],
  minRamMb: 256,
  supportsApplePencil: true,
  requiresCamera: false,
  requiresVideoExport: false,
  odrPacks: [],
};

const manifestPath = path.join(DIST_IOS, 'studio.manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

// Sanity verify emitted artifacts
for (const requiredFile of ['index.html', 'icon.svg', 'studio.manifest.json']) {
  const fullPath = path.join(DIST_IOS, requiredFile);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Expected iOS module output missing: ${fullPath}`);
  }
}
for (const forbiddenDir of ['download', 'guide']) {
  const fullPath = path.join(DIST_IOS, forbiddenDir);
  if (fs.existsSync(fullPath)) {
    throw new Error(`Desktop-only directory must not appear in dist-ios: ${fullPath}`);
  }
}

console.log(
  `[build:ios-module] Emitted ${path.relative(ROOT, manifestPath)}, icon.svg, and lean mobile bundle (${VERSION}).`,
);
