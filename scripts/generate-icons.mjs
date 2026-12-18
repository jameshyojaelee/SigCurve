#!/usr/bin/env node
/**
 * Deterministic Tauri v2 platform icon generator for SigCurve.
 *
 * Source of truth: `assets/sigcurve-icon.svg`.
 * Generates:
 *   - apps/desktop/src-tauri/icons/32x32.png
 *   - apps/desktop/src-tauri/icons/128x128.png
 *   - apps/desktop/src-tauri/icons/128x128@2x.png
 *   - apps/desktop/src-tauri/icons/icon.png
 *   - apps/desktop/src-tauri/icons/icon.icns
 *   - apps/desktop/src-tauri/icons/icon.ico
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const svgPath = path.join(repoRoot, 'assets', 'sigcurve-icon.svg');
const outDir = path.join(repoRoot, 'apps', 'desktop', 'src-tauri', 'icons');

function commandExists(cmd) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Decode a non-interlaced 8-bit RGB/RGBA PNG into `{ width, height, rgba: Uint8Array }`.
 */
function decodePngRgba(buf) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i += 1) {
    if (buf[i] !== sig[i]) throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  let offset = 8;

  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType})`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const raw = new Uint8Array(height * stride);

  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  let inPos = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[inPos++];
    const rowStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const byte = inflated[inPos++];
      const left = x >= bpp ? raw[rowStart + x - bpp] : 0;
      const up = y > 0 ? raw[rowStart - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? raw[rowStart - stride + x - bpp] : 0;
      let recon = byte;
      if (filter === 1) recon = (byte + left) & 0xff;
      else if (filter === 2) recon = (byte + up) & 0xff;
      else if (filter === 3) recon = (byte + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) recon = (byte + paeth(left, up, upLeft)) & 0xff;
      raw[rowStart + x] = recon;
    }
  }

  if (colorType === 6) {
    return { width, height, rgba: raw };
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < raw.length; i += 3, j += 4) {
    rgba[j] = raw[i];
    rgba[j + 1] = raw[i + 1];
    rgba[j + 2] = raw[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const dst = y * (stride + 1);
    raw[dst] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), dst + 1);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * High-quality premultiplied area-average box downscaler from source RGBA image.
 */
function downscaleRgba(src, targetSize) {
  if (src.width === targetSize && src.height === targetSize) {
    return src.rgba;
  }
  const dst = new Uint8Array(targetSize * targetSize * 4);
  const scaleX = src.width / targetSize;
  const scaleY = src.height / targetSize;

  for (let ty = 0; ty < targetSize; ty += 1) {
    const sy0 = ty * scaleY;
    const sy1 = (ty + 1) * scaleY;
    const yStart = Math.floor(sy0);
    const yEnd = Math.min(src.height - 1, Math.ceil(sy1) - 1);

    for (let tx = 0; tx < targetSize; tx += 1) {
      const sx0 = tx * scaleX;
      const sx1 = (tx + 1) * scaleX;
      const xStart = Math.floor(sx0);
      const xEnd = Math.min(src.width - 1, Math.ceil(sx1) - 1);

      let pr = 0;
      let pg = 0;
      let pb = 0;
      let pa = 0;
      let wSum = 0;

      for (let sy = yStart; sy <= yEnd; sy += 1) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        for (let sx = xStart; sx <= xEnd; sx += 1) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0) continue;
          const w = wx * wy;
          const idx = (sy * src.width + sx) * 4;
          const a = src.rgba[idx + 3] / 255;
          pr += src.rgba[idx] * a * w;
          pg += src.rgba[idx + 1] * a * w;
          pb += src.rgba[idx + 2] * a * w;
          pa += a * w;
          wSum += w;
        }
      }

      const outIdx = (ty * targetSize + tx) * 4;
      const alpha = wSum > 0 ? pa / wSum : 0;
      if (alpha > 1e-6) {
        dst[outIdx] = Math.round(Math.min(255, Math.max(0, pr / pa)));
        dst[outIdx + 1] = Math.round(Math.min(255, Math.max(0, pg / pa)));
        dst[outIdx + 2] = Math.round(Math.min(255, Math.max(0, pb / pa)));
        dst[outIdx + 3] = Math.round(Math.min(255, Math.max(0, alpha * 255)));
      }
    }
  }
  return dst;
}

/**
 * Pure-Node analytical fallback rasterizer matching `assets/sigcurve-icon.svg`
 * when neither `rsvg-convert` nor macOS `qlmanage` is installed.
 */
function renderSvgFallback(size = 1024) {
  const rgba = new Uint8Array(size * size * 4);
  const scale = 512 / size;
  const sub = 2;

  const evalBezier = (p0, p1, p2, p3, t) => {
    const u = 1 - t;
    const x =
      u * u * u * p0[0] +
      3 * u * u * t * p1[0] +
      3 * u * t * t * p2[0] +
      t * t * t * p3[0];
    const y =
      u * u * u * p0[1] +
      3 * u * u * t * p1[1] +
      3 * u * t * t * p2[1] +
      t * t * t * p3[1];
    return [x, y];
  };

  // Sample the exact two cubic Bezier segments from sigcurve-icon.svg:
  // M84 384 C208 384 220 346 256 256 S304 128 428 128
  const curvePts = [];
  const N = 160;
  for (let i = 0; i <= N; i += 1) {
    curvePts.push(evalBezier([84, 384], [208, 384], [220, 346], [256, 256], i / N));
  }
  for (let i = 1; i <= N; i += 1) {
    curvePts.push(evalBezier([256, 256], [292, 166], [304, 128], [428, 128], i / N));
  }

  const distSeg = (px, py, ax, ay, bx, by) => {
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    const cx = ax + t * dx;
    const cy = ay + t * dy;
    return Math.hypot(px - cx, py - cy);
  };

  const blend = (dstR, dstG, dstB, dstA, srcR, srcG, srcB, srcA) => {
    const outA = srcA + dstA * (1 - srcA);
    if (outA < 1e-6) return [0, 0, 0, 0];
    return [
      (srcR * srcA + dstR * dstA * (1 - srcA)) / outA,
      (srcG * srcA + dstG * dstA * (1 - srcA)) / outA,
      (srcB * srcA + dstB * dstA * (1 - srcA)) / outA,
      outA,
    ];
  };

  const smooth = (edge0, edge1, x) => {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  };

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < sub; sy += 1) {
        for (let sx = 0; sx < sub; sx += 1) {
          const x = (px + (sx + 0.5) / sub) * scale;
          const y = (py + (sy + 0.5) / sub) * scale;

          // Rounded superellipse badge approx matching SVG squircle (10..502, radius ~112)
          const dx = Math.abs(x - 256) - 134;
          const dy = Math.abs(y - 256) - 134;
          const sdBox = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - 112;

          let r = 0;
          let g = 0;
          let b = 0;
          let a = 0;

          const fillCov = 1 - smooth(-0.7, 0.7, sdBox);
          if (fillCov > 0) {
            const gt = Math.max(0, Math.min(1, (x * 0.35 + y) / (512 * 1.35)));
            const br = 254 + gt * (235 - 254);
            const bg = 254 + gt * (242 - 254);
            const bb = 252 + gt * (246 - 252);
            [r, g, b, a] = blend(r, g, b, a, br, bg, bb, fillCov);
          }

          // Border stroke (#CFDDE6, stroke-width 4)
          const borderCov = 1 - smooth(1.5, 2.5, Math.abs(sdBox));
          if (borderCov > 0) {
            [r, g, b, a] = blend(r, g, b, a, 207, 221, 230, borderCov);
          }

          // Crosshairs (#7394AC, width 12)
          const dH = distSeg(x, y, 104, 256, 408, 256);
          const dV = distSeg(x, y, 256, 104, 256, 408);
          const crossCov = 1 - smooth(5.3, 6.7, Math.min(dH, dV));
          if (crossCov > 0) {
            [r, g, b, a] = blend(r, g, b, a, 115, 148, 172, crossCov);
          }

          // Sigmoid curve (#1D4ED8 -> #126BA1 -> #078477, stroke-width 44)
          let minD = 1e9;
          for (let i = 0; i < curvePts.length - 1; i += 1) {
            const d = distSeg(x, y, curvePts[i][0], curvePts[i][1], curvePts[i + 1][0], curvePts[i + 1][1]);
            if (d < minD) minD = d;
          }
          const curveCov = 1 - smooth(21.3, 22.7, minD);
          if (curveCov > 0) {
            const ct = Math.max(0, Math.min(1, ((x - 112) * 288 + (y - 380) * -248) / (288 * 288 + 248 * 248)));
            let cr, cg, cb;
            if (ct <= 0.48) {
              const u = ct / 0.48;
              cr = 29 + u * (18 - 29);
              cg = 78 + u * (107 - 78);
              cb = 216 + u * (161 - 216);
            } else {
              const u = (ct - 0.48) / 0.52;
              cr = 18 + u * (7 - 18);
              cg = 107 + u * (132 - 107);
              cb = 161 + u * (119 - 161);
            }
            [r, g, b, a] = blend(r, g, b, a, cr, cg, cb, curveCov);
          }

          // Center EC50 marker: white stroke r=54, navy fill r=48, amber core r=27
          const dc = Math.hypot(x - 256, y - 256);
          const ringCov = 1 - smooth(53.3, 54.7, dc);
          if (ringCov > 0) [r, g, b, a] = blend(r, g, b, a, 255, 255, 255, ringCov);
          const navyCov = 1 - smooth(47.3, 48.7, dc);
          if (navyCov > 0) [r, g, b, a] = blend(r, g, b, a, 23, 54, 82, navyCov);
          const amberCov = 1 - smooth(26.3, 27.7, dc);
          if (amberCov > 0) [r, g, b, a] = blend(r, g, b, a, 255, 191, 71, amberCov);

          accR += r * a;
          accG += g * a;
          accB += b * a;
          accA += a;
        }
      }

      const idx = (py * size + px) * 4;
      const n = sub * sub;
      const outA = accA / n;
      if (outA > 1e-6) {
        rgba[idx] = Math.round(Math.min(255, Math.max(0, accR / accA)));
        rgba[idx + 1] = Math.round(Math.min(255, Math.max(0, accG / accA)));
        rgba[idx + 2] = Math.round(Math.min(255, Math.max(0, accB / accA)));
        rgba[idx + 3] = Math.round(Math.min(255, Math.max(0, outA * 255)));
      }
    }
  }

  return { width: size, height: size, rgba };
}

function rasterizeMaster1024() {
  if (!fs.existsSync(svgPath)) {
    throw new Error(`Missing source icon SVG: ${svgPath}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sigcurve-icons-'));
  try {
    if (commandExists('rsvg-convert')) {
      const outPng = path.join(tmpDir, 'master.png');
      execFileSync('rsvg-convert', ['-w', '1024', '-h', '1024', '-o', outPng, svgPath], {
        stdio: 'ignore',
      });
      return decodePngRgba(fs.readFileSync(outPng));
    }

    if (process.platform === 'darwin' && commandExists('qlmanage')) {
      execFileSync('qlmanage', ['-t', '-s', '1024', '-o', tmpDir, svgPath], { stdio: 'ignore' });
      const rendered = path.join(tmpDir, `${path.basename(svgPath)}.png`);
      if (fs.existsSync(rendered)) {
        return decodePngRgba(fs.readFileSync(rendered));
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.warn('Warning: rsvg-convert/qlmanage unavailable; using deterministic analytical fallback renderer.');
  return renderSvgFallback(1024);
}

/**
 * Pack PNG frames into a standard Apple `.icns` container.
 */
function buildIcns(pngBySize) {
  const entries = [
    ['icp4', pngBySize.get(16)],
    ['icp5', pngBySize.get(32)],
    ['icp6', pngBySize.get(64)],
    ['ic07', pngBySize.get(128)],
    ['ic08', pngBySize.get(256)],
    ['ic09', pngBySize.get(512)],
    ['ic10', pngBySize.get(1024)],
  ].filter(([, data]) => Boolean(data));

  const chunks = [];
  let totalLen = 8;
  for (const [tag, data] of entries) {
    const hdr = Buffer.alloc(8);
    hdr.write(tag, 0, 4, 'ascii');
    hdr.writeUInt32BE(8 + data.length, 4);
    chunks.push(hdr, data);
    totalLen += 8 + data.length;
  }

  const fileHdr = Buffer.alloc(8);
  fileHdr.write('icns', 0, 4, 'ascii');
  fileHdr.writeUInt32BE(totalLen, 4);
  return Buffer.concat([fileHdr, ...chunks]);
}

/**
 * Pack PNG frames into a standard Windows `.ico` container (Vista+ PNG-in-ICO format).
 */
function buildIco(pngBySize) {
  const sizes = [16, 32, 48, 64, 128, 256];
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon type
  header.writeUInt16LE(sizes.length, 4);

  const dirEntries = [];
  const payloads = [];
  let offset = 6 + sizes.length * 16;

  for (const s of sizes) {
    const png = pngBySize.get(s);
    const entry = Buffer.alloc(16);
    entry[0] = s >= 256 ? 0 : s;
    entry[1] = s >= 256 ? 0 : s;
    entry[2] = 0; // palette count
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    payloads.push(png);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...payloads]);
}

function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const master = rasterizeMaster1024();
  const sizes = [16, 32, 48, 64, 128, 256, 512, 1024];
  const pngBySize = new Map();

  for (const s of sizes) {
    const rgba = downscaleRgba(master, s);
    pngBySize.set(s, encodePngRgba(s, s, rgba));
  }

  const outputs = [
    ['32x32.png', pngBySize.get(32)],
    ['128x128.png', pngBySize.get(128)],
    ['128x128@2x.png', pngBySize.get(256)],
    ['icon.png', pngBySize.get(512)],
    ['icon.icns', buildIcns(pngBySize)],
    ['icon.ico', buildIco(pngBySize)],
  ];

  for (const [name, buf] of outputs) {
    const target = path.join(outDir, name);
    fs.writeFileSync(target, buf);
    console.log(`wrote ${path.relative(repoRoot, target)} (${buf.length} bytes)`);
  }
}

main();
