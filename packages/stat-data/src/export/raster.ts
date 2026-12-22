/**
 * Pure-TypeScript Zero-Native-Dependency Headless SceneGraph Rasterizer
 * + PNG & Baseline TIFF Encoder (`fflate` zlib).
 *
 * Works identically in Browser, Tauri Desktop, CLI, and MCP Server with ZERO
 * Chromium, Cairo, Sharp, or node:zlib native dependencies!
 *
 * Features:
 * - 2× supersampled anti-aliased rendering for crisp publication edges
 * - SDF anti-aliased circles, thick anti-aliased line capsules (square/round/butt caps,
 *   dashed strokes), scanline-filled polygons/rectangles/Bezier paths, Porter-Duff alpha blending
 * - Crisp embedded geometric sans-serif + Greek & math vector-stroke font
 *   (`A-Z`, `a-z`, `0-9`, punctuation, `α β γ δ Δ ε η μ ρ σ χ Ω ± ≤ ≥ × · − °`, superscripts)
 *   supporting arbitrary rotation (e.g., -90° Y-axis titles!)
 * - Standards-compliant PNG encoder with exact `pHYs` DPI metadata chunk
 * - Standards-compliant Baseline TIFF encoder (uncompressed or zlib-deflate) with exact DPI tags
 */

import { zlibSync } from 'fflate';
import {
  PT_TO_MM,
  parseRichTextRuns,
  type PathCommand,
  type SceneDocument,
  type SceneNode,
  type SceneStyle,
} from '@sigcurve/stat-core';
import { hexToRgb } from '../catalogs/palettes.js';

export interface RasterizeOptions {
  /** Physical resolution in dots per inch. Default: 150 (300 or 600 for publication export). */
  dpi?: number;
  /**
   * Supersampling factor (1 or 2). Default: 2 for crisp anti-aliased typography & curves, or 1 at
   * >= 900 DPI. Outputs above 25 megapixels always render at 1 to bound memory.
   */
  supersample?: 1 | 2;
  /**
   * Hard cap on the longest output side in pixels, honored verbatim when given. Default: 12288 at
   * >= 900 DPI, otherwise 6144, plus a 100-megapixel total cap. A capped image reports its true DPI.
   */
  maxDimensionPx?: number;
}

const MAX_OUTPUT_PIXELS = 105_000_000;
const MAX_SUPERSAMPLED_OUTPUT_PIXELS = 25_000_000;

/** Sub/superscript glyph scale and baseline shift (y-down), as fractions of the glyph height. */
const SCRIPT_GLYPH_SCALE = 0.72;
const SCRIPT_BASELINE_SHIFT = { plain: 0, sub: 0.26, sup: -0.3 } as const;

export interface RasterImage {
  width: number;
  height: number;
  dpi: number;
  rgba: Uint8Array;
}

// ---------------------------------------------------------------------------
// Crisp Embedded Geometric Vector-Stroke Sans-Serif + Greek/Math Glyph Table
// Normalized glyph box: x in [0, 1], y in [0, 1] where y=0 is top, y=1 is baseline,
// descenders extend to y=1.22. Each glyph is a list of polylines.
// ---------------------------------------------------------------------------

type StrokePolyline = ReadonlyArray<readonly [number, number]>;
interface VectorGlyph {
  advance: number;
  strokes: readonly StrokePolyline[];
}

const GLYPHS: Record<string, VectorGlyph> = {
  ' ': { advance: 0.45, strokes: [] },
  '0': {
    advance: 0.72,
    strokes: [
      [[0.15, 0.16], [0.3, 0.04], [0.55, 0.04], [0.7, 0.16], [0.7, 0.84], [0.55, 0.96], [0.3, 0.96], [0.15, 0.84], [0.15, 0.16]],
    ],
  },
  '1': {
    advance: 0.62,
    strokes: [
      [[0.22, 0.2], [0.44, 0.04], [0.44, 0.96]],
      [[0.2, 0.96], [0.68, 0.96]],
    ],
  },
  '2': {
    advance: 0.72,
    strokes: [
      [[0.14, 0.24], [0.28, 0.05], [0.56, 0.05], [0.7, 0.2], [0.7, 0.36], [0.14, 0.96], [0.72, 0.96]],
    ],
  },
  '3': {
    advance: 0.72,
    strokes: [
      [[0.15, 0.16], [0.3, 0.05], [0.56, 0.05], [0.7, 0.18], [0.7, 0.34], [0.54, 0.47], [0.34, 0.47]],
      [[0.54, 0.47], [0.72, 0.6], [0.72, 0.82], [0.56, 0.96], [0.28, 0.96], [0.14, 0.84]],
    ],
  },
  '4': {
    advance: 0.72,
    strokes: [
      [[0.58, 0.96], [0.58, 0.05], [0.12, 0.68], [0.74, 0.68]],
    ],
  },
  '5': {
    advance: 0.72,
    strokes: [
      [[0.68, 0.05], [0.2, 0.05], [0.16, 0.44], [0.54, 0.42], [0.7, 0.56], [0.7, 0.8], [0.54, 0.96], [0.26, 0.96], [0.14, 0.84]],
    ],
  },
  '6': {
    advance: 0.72,
    strokes: [
      [[0.66, 0.14], [0.52, 0.04], [0.28, 0.04], [0.14, 0.24], [0.14, 0.82], [0.28, 0.96], [0.56, 0.96], [0.7, 0.82], [0.7, 0.58], [0.56, 0.44], [0.28, 0.44], [0.14, 0.58]],
    ],
  },
  '7': {
    advance: 0.7,
    strokes: [
      [[0.14, 0.05], [0.72, 0.05], [0.34, 0.96]],
    ],
  },
  '8': {
    advance: 0.72,
    strokes: [
      [[0.28, 0.47], [0.16, 0.34], [0.16, 0.16], [0.3, 0.04], [0.54, 0.04], [0.68, 0.16], [0.68, 0.34], [0.56, 0.47], [0.28, 0.47], [0.14, 0.6], [0.14, 0.82], [0.28, 0.96], [0.56, 0.96], [0.7, 0.82], [0.7, 0.6], [0.56, 0.47]],
    ],
  },
  '9': {
    advance: 0.72,
    strokes: [
      [[0.7, 0.44], [0.56, 0.56], [0.28, 0.56], [0.14, 0.42], [0.14, 0.18], [0.28, 0.04], [0.56, 0.04], [0.7, 0.18], [0.7, 0.78], [0.54, 0.96], [0.26, 0.96], [0.16, 0.88]],
    ],
  },
  'A': {
    advance: 0.78,
    strokes: [
      [[0.08, 0.96], [0.42, 0.04], [0.76, 0.96]],
      [[0.21, 0.66], [0.63, 0.66]],
    ],
  },
  'B': {
    advance: 0.76,
    strokes: [
      [[0.14, 0.96], [0.14, 0.04], [0.54, 0.04], [0.68, 0.16], [0.68, 0.34], [0.54, 0.47], [0.14, 0.47]],
      [[0.54, 0.47], [0.72, 0.6], [0.72, 0.82], [0.56, 0.96], [0.14, 0.96]],
    ],
  },
  'C': {
    advance: 0.76,
    strokes: [
      [[0.72, 0.2], [0.56, 0.04], [0.3, 0.04], [0.14, 0.22], [0.14, 0.78], [0.3, 0.96], [0.56, 0.96], [0.72, 0.8]],
    ],
  },
  'D': {
    advance: 0.78,
    strokes: [
      [[0.14, 0.96], [0.14, 0.04], [0.48, 0.04], [0.72, 0.24], [0.72, 0.76], [0.48, 0.96], [0.14, 0.96]],
    ],
  },
  'E': {
    advance: 0.72,
    strokes: [
      [[0.68, 0.04], [0.14, 0.04], [0.14, 0.96], [0.68, 0.96]],
      [[0.14, 0.48], [0.58, 0.48]],
    ],
  },
  'F': {
    advance: 0.68,
    strokes: [
      [[0.66, 0.04], [0.14, 0.04], [0.14, 0.96]],
      [[0.14, 0.48], [0.56, 0.48]],
    ],
  },
  'G': {
    advance: 0.8,
    strokes: [
      [[0.72, 0.2], [0.56, 0.04], [0.3, 0.04], [0.14, 0.22], [0.14, 0.78], [0.3, 0.96], [0.58, 0.96], [0.74, 0.8], [0.74, 0.52], [0.46, 0.52]],
    ],
  },
  'H': {
    advance: 0.78,
    strokes: [
      [[0.14, 0.04], [0.14, 0.96]],
      [[0.7, 0.04], [0.7, 0.96]],
      [[0.14, 0.48], [0.7, 0.48]],
    ],
  },
  'I': {
    advance: 0.42,
    strokes: [
      [[0.22, 0.04], [0.22, 0.96]],
      [[0.1, 0.04], [0.34, 0.04]],
      [[0.1, 0.96], [0.34, 0.96]],
    ],
  },
  'J': {
    advance: 0.64,
    strokes: [
      [[0.58, 0.04], [0.58, 0.76], [0.44, 0.96], [0.24, 0.96], [0.12, 0.8]],
    ],
  },
  'K': {
    advance: 0.76,
    strokes: [
      [[0.14, 0.04], [0.14, 0.96]],
      [[0.7, 0.04], [0.14, 0.56]],
      [[0.34, 0.38], [0.72, 0.96]],
    ],
  },
  'L': {
    advance: 0.66,
    strokes: [
      [[0.14, 0.04], [0.14, 0.96], [0.64, 0.96]],
    ],
  },
  'M': {
    advance: 0.9,
    strokes: [
      [[0.12, 0.96], [0.12, 0.04], [0.48, 0.64], [0.84, 0.04], [0.84, 0.96]],
    ],
  },
  'N': {
    advance: 0.78,
    strokes: [
      [[0.14, 0.96], [0.14, 0.04], [0.7, 0.96], [0.7, 0.04]],
    ],
  },
  'O': {
    advance: 0.82,
    strokes: [
      [[0.3, 0.04], [0.56, 0.04], [0.74, 0.22], [0.74, 0.78], [0.56, 0.96], [0.3, 0.96], [0.12, 0.78], [0.12, 0.22], [0.3, 0.04]],
    ],
  },
  'P': {
    advance: 0.74,
    strokes: [
      [[0.14, 0.96], [0.14, 0.04], [0.54, 0.04], [0.7, 0.18], [0.7, 0.38], [0.54, 0.52], [0.14, 0.52]],
    ],
  },
  'Q': {
    advance: 0.82,
    strokes: [
      [[0.3, 0.04], [0.56, 0.04], [0.74, 0.22], [0.74, 0.78], [0.56, 0.96], [0.3, 0.96], [0.12, 0.78], [0.12, 0.22], [0.3, 0.04]],
      [[0.5, 0.74], [0.76, 1.02]],
    ],
  },
  'R': {
    advance: 0.76,
    strokes: [
      [[0.14, 0.96], [0.14, 0.04], [0.54, 0.04], [0.7, 0.18], [0.7, 0.38], [0.54, 0.52], [0.14, 0.52]],
      [[0.46, 0.52], [0.72, 0.96]],
    ],
  },
  'S': {
    advance: 0.74,
    strokes: [
      [[0.68, 0.18], [0.54, 0.04], [0.28, 0.04], [0.14, 0.18], [0.14, 0.34], [0.28, 0.46], [0.56, 0.52], [0.7, 0.64], [0.7, 0.82], [0.56, 0.96], [0.26, 0.96], [0.12, 0.82]],
    ],
  },
  'T': {
    advance: 0.72,
    strokes: [
      [[0.08, 0.04], [0.68, 0.04]],
      [[0.38, 0.04], [0.38, 0.96]],
    ],
  },
  'U': {
    advance: 0.78,
    strokes: [
      [[0.14, 0.04], [0.14, 0.76], [0.3, 0.96], [0.54, 0.96], [0.7, 0.76], [0.7, 0.04]],
    ],
  },
  'V': {
    advance: 0.76,
    strokes: [
      [[0.1, 0.04], [0.4, 0.96], [0.7, 0.04]],
    ],
  },
  'W': {
    advance: 0.94,
    strokes: [
      [[0.08, 0.04], [0.26, 0.96], [0.48, 0.36], [0.7, 0.96], [0.88, 0.04]],
    ],
  },
  'X': {
    advance: 0.74,
    strokes: [
      [[0.12, 0.04], [0.68, 0.96]],
      [[0.68, 0.04], [0.12, 0.96]],
    ],
  },
  'Y': {
    advance: 0.74,
    strokes: [
      [[0.1, 0.04], [0.4, 0.5], [0.7, 0.04]],
      [[0.4, 0.5], [0.4, 0.96]],
    ],
  },
  'Z': {
    advance: 0.72,
    strokes: [
      [[0.12, 0.04], [0.68, 0.04], [0.12, 0.96], [0.68, 0.96]],
    ],
  },
  'a': {
    advance: 0.66,
    strokes: [
      [[0.16, 0.4], [0.3, 0.3], [0.5, 0.3], [0.6, 0.42], [0.6, 0.96]],
      [[0.6, 0.6], [0.26, 0.6], [0.14, 0.72], [0.14, 0.86], [0.26, 0.96], [0.48, 0.96], [0.6, 0.84]],
    ],
  },
  'b': {
    advance: 0.68,
    strokes: [
      [[0.14, 0.04], [0.14, 0.96]],
      [[0.14, 0.46], [0.28, 0.3], [0.5, 0.3], [0.62, 0.46], [0.62, 0.82], [0.5, 0.96], [0.28, 0.96], [0.14, 0.82]],
    ],
  },
  'c': {
    advance: 0.62,
    strokes: [
      [[0.58, 0.44], [0.46, 0.3], [0.26, 0.3], [0.14, 0.46], [0.14, 0.8], [0.26, 0.96], [0.46, 0.96], [0.58, 0.82]],
    ],
  },
  'd': {
    advance: 0.68,
    strokes: [
      [[0.6, 0.04], [0.6, 0.96]],
      [[0.6, 0.46], [0.46, 0.3], [0.26, 0.3], [0.14, 0.46], [0.14, 0.82], [0.26, 0.96], [0.46, 0.96], [0.6, 0.82]],
    ],
  },
  'e': {
    advance: 0.66,
    strokes: [
      [[0.14, 0.62], [0.6, 0.62], [0.6, 0.44], [0.46, 0.3], [0.26, 0.3], [0.14, 0.46], [0.14, 0.82], [0.28, 0.96], [0.5, 0.96], [0.6, 0.86]],
    ],
  },
  'f': {
    advance: 0.46,
    strokes: [
      [[0.44, 0.06], [0.3, 0.06], [0.22, 0.16], [0.22, 0.96]],
      [[0.1, 0.34], [0.4, 0.34]],
    ],
  },
  'g': {
    advance: 0.68,
    strokes: [
      [[0.6, 0.3], [0.6, 1.06], [0.46, 1.2], [0.22, 1.2], [0.14, 1.12]],
      [[0.6, 0.44], [0.46, 0.3], [0.26, 0.3], [0.14, 0.44], [0.14, 0.8], [0.26, 0.94], [0.46, 0.94], [0.6, 0.8]],
    ],
  },
  'h': {
    advance: 0.66,
    strokes: [
      [[0.14, 0.04], [0.14, 0.96]],
      [[0.14, 0.46], [0.28, 0.3], [0.48, 0.3], [0.58, 0.44], [0.58, 0.96]],
    ],
  },
  'i': {
    advance: 0.34,
    strokes: [
      [[0.18, 0.32], [0.18, 0.96]],
      [[0.18, 0.08], [0.18, 0.14]],
    ],
  },
  'j': {
    advance: 0.38,
    strokes: [
      [[0.24, 0.32], [0.24, 1.08], [0.14, 1.2], [0.06, 1.18]],
      [[0.24, 0.08], [0.24, 0.14]],
    ],
  },
  'k': {
    advance: 0.62,
    strokes: [
      [[0.14, 0.04], [0.14, 0.96]],
      [[0.56, 0.3], [0.14, 0.68]],
      [[0.3, 0.54], [0.58, 0.96]],
    ],
  },
  'l': {
    advance: 0.34,
    strokes: [
      [[0.18, 0.04], [0.18, 0.96]],
    ],
  },
  'm': {
    advance: 0.92,
    strokes: [
      [[0.12, 0.96], [0.12, 0.3]],
      [[0.12, 0.44], [0.24, 0.3], [0.4, 0.3], [0.48, 0.44], [0.48, 0.96]],
      [[0.48, 0.44], [0.6, 0.3], [0.76, 0.3], [0.84, 0.44], [0.84, 0.96]],
    ],
  },
  'n': {
    advance: 0.66,
    strokes: [
      [[0.14, 0.96], [0.14, 0.3]],
      [[0.14, 0.44], [0.28, 0.3], [0.48, 0.3], [0.58, 0.44], [0.58, 0.96]],
    ],
  },
  'o': {
    advance: 0.68,
    strokes: [
      [[0.28, 0.3], [0.48, 0.3], [0.62, 0.46], [0.62, 0.8], [0.48, 0.96], [0.28, 0.96], [0.14, 0.8], [0.14, 0.46], [0.28, 0.3]],
    ],
  },
  'p': {
    advance: 0.68,
    strokes: [
      [[0.14, 0.3], [0.14, 1.22]],
      [[0.14, 0.44], [0.28, 0.3], [0.48, 0.3], [0.62, 0.46], [0.62, 0.8], [0.48, 0.96], [0.28, 0.96], [0.14, 0.82]],
    ],
  },
  'q': {
    advance: 0.68,
    strokes: [
      [[0.6, 0.3], [0.6, 1.22]],
      [[0.6, 0.44], [0.46, 0.3], [0.26, 0.3], [0.14, 0.46], [0.14, 0.8], [0.26, 0.96], [0.46, 0.96], [0.6, 0.82]],
    ],
  },
  'r': {
    advance: 0.46,
    strokes: [
      [[0.14, 0.96], [0.14, 0.3]],
      [[0.14, 0.48], [0.28, 0.3], [0.42, 0.3]],
    ],
  },
  's': {
    advance: 0.6,
    strokes: [
      [[0.54, 0.4], [0.44, 0.3], [0.24, 0.3], [0.14, 0.4], [0.14, 0.52], [0.26, 0.6], [0.46, 0.64], [0.56, 0.74], [0.56, 0.86], [0.44, 0.96], [0.22, 0.96], [0.12, 0.86]],
    ],
  },
  't': {
    advance: 0.46,
    strokes: [
      [[0.22, 0.1], [0.22, 0.84], [0.32, 0.96], [0.42, 0.96]],
      [[0.1, 0.34], [0.38, 0.34]],
    ],
  },
  'u': {
    advance: 0.66,
    strokes: [
      [[0.14, 0.3], [0.14, 0.8], [0.26, 0.96], [0.46, 0.96], [0.58, 0.82]],
      [[0.58, 0.3], [0.58, 0.96]],
    ],
  },
  'v': {
    advance: 0.62,
    strokes: [
      [[0.1, 0.3], [0.32, 0.96], [0.54, 0.3]],
    ],
  },
  'w': {
    advance: 0.84,
    strokes: [
      [[0.08, 0.3], [0.24, 0.96], [0.42, 0.46], [0.6, 0.96], [0.76, 0.3]],
    ],
  },
  'x': {
    advance: 0.6,
    strokes: [
      [[0.12, 0.3], [0.52, 0.96]],
      [[0.52, 0.3], [0.12, 0.96]],
    ],
  },
  'y': {
    advance: 0.62,
    strokes: [
      [[0.1, 0.3], [0.34, 0.94]],
      [[0.56, 0.3], [0.24, 1.2], [0.12, 1.2]],
    ],
  },
  'z': {
    advance: 0.58,
    strokes: [
      [[0.12, 0.3], [0.52, 0.3], [0.12, 0.96], [0.52, 0.96]],
    ],
  },
  '.': { advance: 0.34, strokes: [[[0.16, 0.88], [0.16, 0.96]]] },
  ',': { advance: 0.36, strokes: [[[0.18, 0.86], [0.18, 0.96], [0.1, 1.12]]] },
  ':': { advance: 0.36, strokes: [[[0.18, 0.4], [0.18, 0.48]], [[0.18, 0.86], [0.18, 0.94]]] },
  ';': { advance: 0.36, strokes: [[[0.18, 0.4], [0.18, 0.48]], [[0.18, 0.86], [0.18, 0.96], [0.1, 1.12]]] },
  '-': { advance: 0.52, strokes: [[[0.12, 0.56], [0.42, 0.56]]] },
  '−': { advance: 0.58, strokes: [[[0.1, 0.56], [0.5, 0.56]]] },
  '–': { advance: 0.62, strokes: [[[0.08, 0.56], [0.54, 0.56]]] },
  '—': { advance: 0.78, strokes: [[[0.06, 0.56], [0.72, 0.56]]] },
  '+': { advance: 0.66, strokes: [[[0.1, 0.56], [0.56, 0.56]], [[0.33, 0.32], [0.33, 0.8]]] },
  '=': { advance: 0.66, strokes: [[[0.1, 0.44], [0.56, 0.44]], [[0.1, 0.68], [0.56, 0.68]]] },
  '<': { advance: 0.66, strokes: [[[0.56, 0.28], [0.12, 0.56], [0.56, 0.84]]] },
  '>': { advance: 0.66, strokes: [[[0.12, 0.28], [0.56, 0.56], [0.12, 0.84]]] },
  '≤': { advance: 0.66, strokes: [[[0.56, 0.2], [0.12, 0.46], [0.56, 0.72]], [[0.12, 0.88], [0.56, 0.88]]] },
  '≥': { advance: 0.66, strokes: [[[0.12, 0.2], [0.56, 0.46], [0.12, 0.72]], [[0.12, 0.88], [0.56, 0.88]]] },
  '±': { advance: 0.66, strokes: [[[0.1, 0.46], [0.56, 0.46]], [[0.33, 0.22], [0.33, 0.7]], [[0.1, 0.88], [0.56, 0.88]]] },
  '×': { advance: 0.64, strokes: [[[0.14, 0.34], [0.52, 0.74]], [[0.52, 0.34], [0.14, 0.74]]] },
  '·': { advance: 0.36, strokes: [[[0.18, 0.52], [0.18, 0.58]]] },
  '°': { advance: 0.48, strokes: [[[0.14, 0.14], [0.24, 0.04], [0.34, 0.14], [0.24, 0.24], [0.14, 0.14]]] },
  '*': {
    advance: 0.56,
    strokes: [
      [[0.28, 0.12], [0.28, 0.52]],
      [[0.1, 0.22], [0.46, 0.42]],
      [[0.46, 0.22], [0.1, 0.42]],
    ],
  },
  '/': { advance: 0.48, strokes: [[[0.4, 0.04], [0.1, 1.02]]] },
  '%': {
    advance: 0.86,
    strokes: [
      [[0.72, 0.06], [0.16, 0.96]],
      [[0.14, 0.18], [0.24, 0.08], [0.34, 0.18], [0.24, 0.28], [0.14, 0.18]],
      [[0.56, 0.84], [0.66, 0.74], [0.76, 0.84], [0.66, 0.94], [0.56, 0.84]],
    ],
  },
  '(': { advance: 0.44, strokes: [[[0.34, 0.02], [0.16, 0.28], [0.16, 0.8], [0.34, 1.06]]] },
  ')': { advance: 0.44, strokes: [[[0.1, 0.02], [0.28, 0.28], [0.28, 0.8], [0.1, 1.06]]] },
  '[': { advance: 0.44, strokes: [[[0.34, 0.02], [0.14, 0.02], [0.14, 1.06], [0.34, 1.06]]] },
  ']': { advance: 0.44, strokes: [[[0.1, 0.02], [0.3, 0.02], [0.3, 1.06], [0.1, 1.06]]] },
  '_': { advance: 0.64, strokes: [[[0.06, 1.02], [0.58, 1.02]]] },
  '^': { advance: 0.56, strokes: [[[0.12, 0.34], [0.28, 0.08], [0.44, 0.34]]] },
  '#': {
    advance: 0.72,
    strokes: [
      [[0.26, 0.06], [0.18, 0.96]],
      [[0.54, 0.06], [0.46, 0.96]],
      [[0.08, 0.36], [0.66, 0.36]],
      [[0.06, 0.68], [0.64, 0.68]],
    ],
  },
  '!': { advance: 0.34, strokes: [[[0.18, 0.06], [0.18, 0.72]], [[0.18, 0.88], [0.18, 0.96]]] },
  '?': { advance: 0.64, strokes: [[[0.14, 0.24], [0.28, 0.06], [0.48, 0.06], [0.58, 0.2], [0.58, 0.36], [0.34, 0.54], [0.34, 0.72]], [[0.34, 0.88], [0.34, 0.96]]] },
  // Greek scientific symbols
  'α': {
    advance: 0.72,
    strokes: [
      [[0.64, 0.32], [0.46, 0.76], [0.3, 0.94], [0.16, 0.88], [0.12, 0.64], [0.18, 0.38], [0.34, 0.32], [0.48, 0.46], [0.58, 0.92], [0.66, 0.96]],
    ],
  },
  'β': {
    advance: 0.68,
    strokes: [
      [[0.14, 1.2], [0.14, 0.14], [0.28, 0.04], [0.48, 0.04], [0.58, 0.16], [0.58, 0.32], [0.42, 0.44], [0.26, 0.44]],
      [[0.42, 0.44], [0.62, 0.58], [0.62, 0.8], [0.46, 0.96], [0.24, 0.96], [0.14, 0.86]],
    ],
  },
  'γ': {
    advance: 0.64,
    strokes: [
      [[0.1, 0.32], [0.34, 0.94], [0.34, 1.2]],
      [[0.58, 0.32], [0.34, 0.94]],
    ],
  },
  'δ': {
    advance: 0.66,
    strokes: [
      [[0.54, 0.12], [0.32, 0.06], [0.2, 0.16], [0.26, 0.32], [0.56, 0.52], [0.6, 0.76], [0.46, 0.96], [0.24, 0.96], [0.12, 0.8], [0.14, 0.58], [0.32, 0.46], [0.52, 0.5]],
    ],
  },
  'Δ': {
    advance: 0.78,
    strokes: [
      [[0.08, 0.96], [0.4, 0.06], [0.72, 0.96], [0.08, 0.96]],
    ],
  },
  'ε': {
    advance: 0.6,
    strokes: [
      [[0.52, 0.36], [0.36, 0.3], [0.18, 0.38], [0.16, 0.54], [0.44, 0.6]],
      [[0.22, 0.6], [0.14, 0.76], [0.24, 0.94], [0.46, 0.96], [0.56, 0.88]],
    ],
  },
  'η': {
    advance: 0.68,
    strokes: [
      [[0.14, 0.96], [0.14, 0.3]],
      [[0.14, 0.46], [0.3, 0.3], [0.48, 0.3], [0.58, 0.44], [0.58, 1.2]],
    ],
  },
  'μ': {
    advance: 0.7,
    strokes: [
      [[0.14, 0.3], [0.14, 1.22]],
      [[0.14, 0.78], [0.28, 0.96], [0.46, 0.96], [0.58, 0.8]],
      [[0.58, 0.3], [0.58, 0.96]],
    ],
  },
  'µ': {
    advance: 0.7,
    strokes: [
      [[0.14, 0.3], [0.14, 1.22]],
      [[0.14, 0.78], [0.28, 0.96], [0.46, 0.96], [0.58, 0.8]],
      [[0.58, 0.3], [0.58, 0.96]],
    ],
  },
  'ρ': {
    advance: 0.66,
    strokes: [
      [[0.16, 1.2], [0.16, 0.56], [0.28, 0.32], [0.48, 0.32], [0.6, 0.5], [0.58, 0.8], [0.44, 0.96], [0.24, 0.96], [0.16, 0.8]],
    ],
  },
  'σ': {
    advance: 0.72,
    strokes: [
      [[0.68, 0.32], [0.3, 0.32], [0.14, 0.48], [0.14, 0.8], [0.28, 0.96], [0.48, 0.96], [0.6, 0.78], [0.58, 0.48], [0.44, 0.32]],
    ],
  },
  'χ': {
    advance: 0.66,
    strokes: [
      [[0.12, 0.32], [0.56, 1.18]],
      [[0.56, 0.32], [0.12, 1.18]],
    ],
  },
  'Ω': {
    advance: 0.82,
    strokes: [
      [[0.1, 0.96], [0.28, 0.96], [0.14, 0.64], [0.14, 0.28], [0.32, 0.06], [0.54, 0.06], [0.72, 0.28], [0.72, 0.64], [0.58, 0.96], [0.76, 0.96]],
    ],
  },
  'ω': {
    advance: 0.82,
    strokes: [
      [[0.14, 0.34], [0.1, 0.72], [0.22, 0.96], [0.36, 0.96], [0.42, 0.62], [0.48, 0.96], [0.64, 0.96], [0.74, 0.72], [0.68, 0.34]],
    ],
  },
  '&': {
    advance: 0.72,
    strokes: [
      [[0.64, 0.96], [0.18, 0.36], [0.18, 0.16], [0.32, 0.06], [0.46, 0.16], [0.44, 0.34], [0.12, 0.68], [0.16, 0.9], [0.36, 0.96], [0.56, 0.82], [0.64, 0.6]],
    ],
  },
  '"': {
    advance: 0.44,
    strokes: [
      [[0.14, 0.06], [0.14, 0.32]],
      [[0.3, 0.06], [0.3, 0.32]],
    ],
  },
  "'": {
    advance: 0.28,
    strokes: [[[0.14, 0.06], [0.14, 0.32]]],
  },
  '$': {
    advance: 0.68,
    strokes: [
      [[0.56, 0.24], [0.44, 0.14], [0.24, 0.14], [0.12, 0.26], [0.14, 0.42], [0.54, 0.58], [0.56, 0.76], [0.42, 0.88], [0.22, 0.88], [0.1, 0.76]],
      [[0.34, 0.02], [0.34, 1.02]],
    ],
  },
  '~': {
    advance: 0.68,
    strokes: [[[0.08, 0.58], [0.22, 0.44], [0.46, 0.64], [0.6, 0.5]]],
  },
  '@': {
    advance: 0.86,
    strokes: [
      [[0.58, 0.4], [0.42, 0.32], [0.28, 0.42], [0.28, 0.66], [0.44, 0.74], [0.58, 0.62], [0.58, 0.34]],
      [[0.58, 0.62], [0.64, 0.74], [0.76, 0.62], [0.76, 0.28], [0.58, 0.1], [0.28, 0.1], [0.1, 0.3], [0.1, 0.74], [0.28, 0.94], [0.64, 0.94]],
    ],
  },
  '\\': {
    advance: 0.48,
    strokes: [[[0.1, 0.04], [0.4, 1.02]]],
  },
  '{': {
    advance: 0.46,
    strokes: [[[0.36, 0.04], [0.22, 0.12], [0.22, 0.44], [0.1, 0.54], [0.22, 0.64], [0.22, 0.96], [0.36, 1.04]]],
  },
  '}': {
    advance: 0.46,
    strokes: [[[0.1, 0.04], [0.24, 0.12], [0.24, 0.44], [0.36, 0.54], [0.24, 0.64], [0.24, 0.96], [0.1, 1.04]]],
  },
  '|': {
    advance: 0.32,
    strokes: [[[0.16, 0.02], [0.16, 1.06]]],
  },
};

const SUPER_DIGITS: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁺': '+',
  '⁻': '-',
  'ⁿ': 'n',
};

const SUB_DIGITS: Record<string, string> = {
  '₀': '0',
  '₁': '1',
  '₂': '2',
  '₃': '3',
  '₄': '4',
  '₅': '5',
  '₆': '6',
  '₇': '7',
  '₈': '8',
  '₉': '9',
  '₊': '+',
  '₋': '-',
  '₍': '(',
  '₎': ')',
  'ₐ': 'a',
  'ₑ': 'e',
  'ᵢ': 'i',
  'ₙ': 'n',
  'ₓ': 'x',
};

function measureVectorTextPx(text: string, heightPx: number): number {
  let w = 0;
  for (const ch of text) {
    if (ch in SUPER_DIGITS) {
      const base = GLYPHS[SUPER_DIGITS[ch]] ?? GLYPHS[' '];
      w += base.advance * heightPx * 0.62;
    } else if (ch in SUB_DIGITS) {
      const base = GLYPHS[SUB_DIGITS[ch]] ?? GLYPHS[' '];
      w += base.advance * heightPx * 0.62;
    } else {
      const g = GLYPHS[ch] ?? GLYPHS[' '];
      w += g.advance * heightPx;
    }
  }
  return w;
}

// ---------------------------------------------------------------------------
// Software Rasterizer Canvas (Porter-Duff SrcOver Alpha Blending)
// ---------------------------------------------------------------------------

interface ClipBoxPx {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

class SoftwareCanvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;

  constructor(width: number, height: number, bgRgb: [number, number, number]) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      this.data[i * 4] = bgRgb[0];
      this.data[i * 4 + 1] = bgRgb[1];
      this.data[i * 4 + 2] = bgRgb[2];
      this.data[i * 4 + 3] = 255;
    }
  }

  blendPixel(x: number, y: number, r: number, g: number, b: number, alpha: number, clip?: ClipBoxPx): void {
    if (alpha <= 0.002) return;
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    if (clip && (x < clip.x0 || x >= clip.x1 || y < clip.y0 || y >= clip.y1)) return;
    const a = alpha >= 1 ? 1 : alpha;
    const off = (y * this.width + x) * 4;
    if (a >= 0.998) {
      this.data[off] = r;
      this.data[off + 1] = g;
      this.data[off + 2] = b;
      this.data[off + 3] = 255;
      return;
    }
    const inv = 1 - a;
    this.data[off] = Math.round(r * a + this.data[off] * inv);
    this.data[off + 1] = Math.round(g * a + this.data[off + 1] * inv);
    this.data[off + 2] = Math.round(b * a + this.data[off + 2] * inv);
    this.data[off + 3] = 255;
  }

  fillRect(x: number, y: number, w: number, h: number, rgb: [number, number, number], alpha: number, clip?: ClipBoxPx): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    for (let py = y0; py < y1; py++) {
      const covY = Math.min(py + 1, y + h) - Math.max(py, y);
      if (covY <= 0) continue;
      for (let px = x0; px < x1; px++) {
        const covX = Math.min(px + 1, x + w) - Math.max(px, x);
        if (covX <= 0) continue;
        this.blendPixel(px, py, rgb[0], rgb[1], rgb[2], alpha * covX * covY, clip);
      }
    }
  }

  drawCircle(
    cx: number,
    cy: number,
    r: number,
    fillRgb: [number, number, number] | null,
    fillAlpha: number,
    strokeRgb: [number, number, number] | null,
    strokeAlpha: number,
    strokeW: number,
    clip?: ClipBoxPx,
  ): void {
    const halfS = strokeRgb ? strokeW / 2 : 0;
    const outerR = r + halfS + 1.2;
    const x0 = Math.max(0, Math.floor(cx - outerR));
    const y0 = Math.max(0, Math.floor(cy - outerR));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + outerR));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + outerR));

    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - cx;
        const dy = py + 0.5 - cy;
        const dist = Math.hypot(dx, dy);
        if (fillRgb && fillAlpha > 0) {
          const cov = Math.max(0, Math.min(1, r + 0.5 - dist));
          if (cov > 0) {
            this.blendPixel(px, py, fillRgb[0], fillRgb[1], fillRgb[2], fillAlpha * cov, clip);
          }
        }
        if (strokeRgb && strokeAlpha > 0 && strokeW > 0) {
          const ringDist = Math.abs(dist - r);
          const cov = Math.max(0, Math.min(1, halfS + 0.5 - ringDist));
          if (cov > 0) {
            this.blendPixel(px, py, strokeRgb[0], strokeRgb[1], strokeRgb[2], strokeAlpha * cov, clip);
          }
        }
      }
    }
  }

  /** SDF Anti-aliased line segment with thickness & cap mode. */
  drawSegment(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    widthPx: number,
    rgb: [number, number, number],
    alpha: number,
    linecap: 'butt' | 'round' | 'square' = 'round',
    clip?: ClipBoxPx,
  ): void {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    const halfW = Math.max(0.45, widthPx / 2);

    if (len < 1e-4) {
      this.drawCircle(x1, y1, halfW, rgb, alpha, null, 0, 0, clip);
      return;
    }

    const ux = dx / len;
    const uy = dy / len;
    const ext = linecap === 'square' ? halfW : 0;
    const ax = x1 - ux * ext;
    const ay = y1 - uy * ext;
    const bx = x2 + ux * ext;
    const by = y2 + uy * ext;
    const abLen = len + 2 * ext;

    const pad = halfW + 1.5;
    const minX = Math.max(0, Math.floor(Math.min(ax, bx) - pad));
    const maxX = Math.min(this.width - 1, Math.ceil(Math.max(ax, bx) + pad));
    const minY = Math.max(0, Math.floor(Math.min(ay, by) - pad));
    const maxY = Math.min(this.height - 1, Math.ceil(Math.max(ay, by) + pad));

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const vx = px + 0.5 - ax;
        const vy = py + 0.5 - ay;
        const proj = vx * ux + vy * uy;
        let dist: number;
        if (linecap === 'round') {
          const clamped = Math.max(0, Math.min(abLen, proj));
          const cx = ax + ux * clamped;
          const cy = ay + uy * clamped;
          dist = Math.hypot(px + 0.5 - cx, py + 0.5 - cy);
        } else {
          if (proj < -0.5 || proj > abLen + 0.5) continue;
          const perp = Math.abs(vx * -uy + vy * ux);
          const endCov = Math.min(1, Math.min(proj + 0.5, abLen - proj + 0.5));
          const sideCov = Math.max(0, Math.min(1, halfW + 0.5 - perp));
          const cov = Math.max(0, endCov * sideCov);
          if (cov > 0) {
            this.blendPixel(px, py, rgb[0], rgb[1], rgb[2], alpha * cov, clip);
          }
          continue;
        }
        const cov = Math.max(0, Math.min(1, halfW + 0.5 - dist));
        if (cov > 0) {
          this.blendPixel(px, py, rgb[0], rgb[1], rgb[2], alpha * cov, clip);
        }
      }
    }
  }

  /** Draw a dashed or solid polyline. */
  drawPolyline(
    pts: ReadonlyArray<readonly [number, number]>,
    widthPx: number,
    rgb: [number, number, number],
    alpha: number,
    dashPx: readonly number[] | undefined,
    linecap: 'butt' | 'round' | 'square' = 'round',
    clip?: ClipBoxPx,
  ): void {
    if (pts.length < 2) return;
    if (!dashPx || dashPx.length === 0) {
      for (let i = 0; i < pts.length - 1; i++) {
        this.drawSegment(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], widthPx, rgb, alpha, linecap, clip);
      }
      return;
    }

    let dashIdx = 0;
    let dashRemain = Math.max(0.5, dashPx[0]);
    let drawing = true;

    for (let i = 0; i < pts.length - 1; i++) {
      let x0 = pts[i][0];
      let y0 = pts[i][1];
      const x1 = pts[i + 1][0];
      const y1 = pts[i + 1][1];
      let segLen = Math.hypot(x1 - x0, y1 - y0);
      if (segLen < 1e-6) continue;
      const ux = (x1 - x0) / segLen;
      const uy = (y1 - y0) / segLen;

      while (segLen > 1e-6) {
        const step = Math.min(segLen, dashRemain);
        const nx = x0 + ux * step;
        const ny = y0 + uy * step;
        if (drawing) {
          this.drawSegment(x0, y0, nx, ny, widthPx, rgb, alpha, 'butt', clip);
        }
        x0 = nx;
        y0 = ny;
        segLen -= step;
        dashRemain -= step;
        if (dashRemain <= 1e-6) {
          dashIdx = (dashIdx + 1) % dashPx.length;
          dashRemain = Math.max(0.5, dashPx[dashIdx]);
          drawing = !drawing;
        }
      }
    }
  }

  /** Scanline polygon fill (even-odd rule). */
  fillPolygon(
    pts: ReadonlyArray<readonly [number, number]>,
    rgb: [number, number, number],
    alpha: number,
    clip?: ClipBoxPx,
  ): void {
    const n = pts.length;
    if (n < 3) return;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [, y] of pts) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const yStart = Math.max(0, Math.floor(minY));
    const yEnd = Math.min(this.height - 1, Math.ceil(maxY));
    const xs: number[] = [];

    for (let py = yStart; py <= yEnd; py++) {
      const scanY = py + 0.5;
      xs.length = 0;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const yi = pts[i][1];
        const yj = pts[j][1];
        if ((yi > scanY) !== (yj > scanY)) {
          const xi = pts[i][0];
          const xj = pts[j][0];
          xs.push(xi + ((scanY - yi) * (xj - xi)) / (yj - yi));
        }
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const x0 = Math.max(0, Math.floor(xs[k]));
        const x1 = Math.min(this.width - 1, Math.ceil(xs[k + 1]));
        for (let px = x0; px <= x1; px++) {
          const cov = Math.min(px + 1, xs[k + 1]) - Math.max(px, xs[k]);
          if (cov > 0) {
            this.blendPixel(px, py, rgb[0], rgb[1], rgb[2], alpha * Math.min(1, cov), clip);
          }
        }
      }
    }
  }

  drawText(
    text: string,
    xPx: number,
    yPx: number,
    heightPx: number,
    rgb: [number, number, number],
    alpha: number,
    options: {
      bold?: boolean;
      textAnchor?: 'start' | 'middle' | 'end';
      dominantBaseline?: 'auto' | 'middle' | 'hanging' | 'central';
      rotateDeg?: number;
    } = {},
  ): void {
    if (!text) return;
    const runs = parseRichTextRuns(text).map((run) => ({
      text: run.text,
      heightPx: run.kind === 'plain' ? heightPx : heightPx * SCRIPT_GLYPH_SCALE,
      shiftPx: heightPx * SCRIPT_BASELINE_SHIFT[run.kind],
    }));
    const totalW = runs.reduce((w, run) => w + measureVectorTextPx(run.text, run.heightPx), 0);
    let dx = 0;
    if (options.textAnchor === 'middle') dx = -totalW / 2;
    else if (options.textAnchor === 'end') dx = -totalW;

    let dy = -heightPx; // baseline is at y=1 in glyph space
    if (options.dominantBaseline === 'central' || options.dominantBaseline === 'middle') {
      dy = -heightPx * 0.5;
    } else if (options.dominantBaseline === 'hanging') {
      dy = 0;
    }

    const rad = ((options.rotateDeg ?? 0) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    const xform = (lx: number, ly: number): [number, number] => {
      const rx = lx * cos - ly * sin;
      const ry = lx * sin + ly * cos;
      return [xPx + rx, yPx + ry];
    };

    let cursor = dx;
    for (const run of runs) {
      const strokeW = Math.max(1.0, run.heightPx * (options.bold ? 0.145 : 0.105));
      // Every run shares the full-size baseline (dy + heightPx), offset by its script shift
      const top = dy + heightPx - run.heightPx + run.shiftPx;
      for (const ch of run.text) {
        const isSup = ch in SUPER_DIGITS;
        const isSub = !isSup && ch in SUB_DIGITS;
        const glyph = isSup
          ? (GLYPHS[SUPER_DIGITS[ch]] ?? GLYPHS[' '])
          : isSub
            ? (GLYPHS[SUB_DIGITS[ch]] ?? GLYPHS[' '])
            : (GLYPHS[ch] ?? GLYPHS[' ']);
        const scale = isSup || isSub ? 0.6 : 1.0;
        const yShift = isSup ? -run.heightPx * 0.18 : isSub ? run.heightPx * 0.44 : 0;

        for (const stroke of glyph.strokes) {
          if (stroke.length === 1) {
            const [px, py] = xform(
              cursor + stroke[0][0] * run.heightPx * scale,
              top + yShift + stroke[0][1] * run.heightPx * scale,
            );
            this.drawCircle(px, py, strokeW * 0.65, rgb, alpha, null, 0, 0);
            continue;
          }
          for (let i = 0; i < stroke.length - 1; i++) {
            const [ax, ay] = xform(
              cursor + stroke[i][0] * run.heightPx * scale,
              top + yShift + stroke[i][1] * run.heightPx * scale,
            );
            const [bx, by] = xform(
              cursor + stroke[i + 1][0] * run.heightPx * scale,
              top + yShift + stroke[i + 1][1] * run.heightPx * scale,
            );
            this.drawSegment(ax, ay, bx, by, strokeW * (isSup || isSub ? 0.85 : 1), rgb, alpha, 'round');
          }
        }
        cursor += glyph.advance * run.heightPx * scale;
      }
    }
  }
}

/** Flatten SVG PathCommands into subpaths (polylines) with Bezier tessellation. */
function flattenPathCommands(
  commands: readonly PathCommand[],
  ox: number,
  oy: number,
  scale: number,
): Array<{ points: Array<[number, number]>; closed: boolean }> {
  const subpaths: Array<{ points: Array<[number, number]>; closed: boolean }> = [];
  let cur: Array<[number, number]> = [];
  let cx = 0;
  let cy = 0;

  for (const cmd of commands) {
    if (cmd.op === 'M') {
      if (cur.length > 0) subpaths.push({ points: cur, closed: false });
      cx = cmd.x;
      cy = cmd.y;
      cur = [[(cx + ox) * scale, (cy + oy) * scale]];
    } else if (cmd.op === 'L') {
      cx = cmd.x;
      cy = cmd.y;
      cur.push([(cx + ox) * scale, (cy + oy) * scale]);
    } else if (cmd.op === 'Q') {
      const steps = 10;
      const sx = cx;
      const sy = cy;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const mt = 1 - t;
        const px = mt * mt * sx + 2 * mt * t * cmd.x1 + t * t * cmd.x;
        const py = mt * mt * sy + 2 * mt * t * cmd.y1 + t * t * cmd.y;
        cur.push([(px + ox) * scale, (py + oy) * scale]);
      }
      cx = cmd.x;
      cy = cmd.y;
    } else if (cmd.op === 'C') {
      const steps = 12;
      const sx = cx;
      const sy = cy;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const mt = 1 - t;
        const px =
          mt * mt * mt * sx +
          3 * mt * mt * t * cmd.x1 +
          3 * mt * t * t * cmd.x2 +
          t * t * t * cmd.x;
        const py =
          mt * mt * mt * sy +
          3 * mt * mt * t * cmd.y1 +
          3 * mt * t * t * cmd.y2 +
          t * t * t * cmd.y;
        cur.push([(px + ox) * scale, (py + oy) * scale]);
      }
      cx = cmd.x;
      cy = cmd.y;
    } else if (cmd.op === 'Z') {
      if (cur.length > 0) {
        cur.push([cur[0][0], cur[0][1]]);
        subpaths.push({ points: cur, closed: true });
        cur = [];
      }
    }
  }
  if (cur.length > 0) subpaths.push({ points: cur, closed: false });
  return subpaths;
}

/** Downsample a 2× supersampled RGBA buffer cleanly using 2×2 box averaging. */
function downsample2x(src: Uint8Array, outW: number, outH: number): Uint8Array {
  const dst = new Uint8Array(outW * outH * 4);
  const srcW = outW * 2;
  for (let y = 0; y < outH; y++) {
    const sy0 = y * 2;
    const sy1 = sy0 + 1;
    for (let x = 0; x < outW; x++) {
      const sx0 = x * 2;
      const sx1 = sx0 + 1;
      const o00 = (sy0 * srcW + sx0) * 4;
      const o10 = (sy0 * srcW + sx1) * 4;
      const o01 = (sy1 * srcW + sx0) * 4;
      const o11 = (sy1 * srcW + sx1) * 4;
      const dstOff = (y * outW + x) * 4;
      dst[dstOff] = (src[o00] + src[o10] + src[o01] + src[o11] + 2) >> 2;
      dst[dstOff + 1] = (src[o00 + 1] + src[o10 + 1] + src[o01 + 1] + src[o11 + 1] + 2) >> 2;
      dst[dstOff + 2] = (src[o00 + 2] + src[o10 + 2] + src[o01 + 2] + src[o11 + 2] + 2) >> 2;
      dst[dstOff + 3] = 255;
    }
  }
  return dst;
}

/**
 * Rasterize a `SceneDocument` into an RGBA pixel buffer (pure TS, zero native deps).
 */
export function rasterizeScene(
  doc: SceneDocument,
  options: RasterizeOptions = {},
): RasterImage {
  const dpi = Math.max(36, Math.min(1200, options.dpi ?? 150));
  const maxDim = options.maxDimensionPx ?? (dpi >= 900 ? 12288 : 6144);

  let outW = Math.max(16, Math.round((doc.widthMm / 25.4) * dpi));
  let outH = Math.max(16, Math.round((doc.heightMm / 25.4) * dpi));
  let effectiveDpi = dpi;
  let ratio = Math.min(1, maxDim / Math.max(outW, outH));
  if (options.maxDimensionPx === undefined) {
    ratio = Math.min(ratio, Math.sqrt(MAX_OUTPUT_PIXELS / (outW * outH)));
  }
  if (ratio < 1) {
    outW = Math.max(16, Math.round(outW * ratio));
    outH = Math.max(16, Math.round(outH * ratio));
    if (options.maxDimensionPx === undefined && outW * outH > MAX_OUTPUT_PIXELS) {
      const s = Math.sqrt(MAX_OUTPUT_PIXELS / (outW * outH));
      outW = Math.max(16, Math.floor(outW * s));
      outH = Math.max(16, Math.floor(outH * s));
    }
    effectiveDpi = Math.round(((outW / doc.widthMm) * 25.4) * 10) / 10;
  }
  const ss: 1 | 2 =
    outW * outH > MAX_SUPERSAMPLED_OUTPUT_PIXELS ? 1 : (options.supersample ?? (dpi >= 900 ? 1 : 2));

  const renderW = outW * ss;
  const renderH = outH * ss;
  const pxPerMm = renderW / doc.widthMm;
  const bgRgb = hexToRgb(doc.backgroundColor ?? '#FFFFFF');
  const canvas = new SoftwareCanvas(renderW, renderH, bgRgb);

  const clipMap = new Map<string, ClipBoxPx>();
  for (const c of doc.clips ?? []) {
    clipMap.set(c.id, {
      x0: c.x * pxPerMm,
      y0: c.y * pxPerMm,
      x1: (c.x + c.width) * pxPerMm,
      y1: (c.y + c.height) * pxPerMm,
    });
  }

  const resolveStyle = (style: SceneStyle, defaultFill: string | undefined, parentOp: number) => {
    const baseOp = (style.opacity ?? 1) * parentOp;
    const fillStr = style.fill ?? defaultFill;
    const fillRgb =
      fillStr && fillStr !== 'none' && fillStr !== 'transparent' ? hexToRgb(fillStr) : null;
    const fillAlpha = fillRgb ? baseOp * (style.fillOpacity ?? 1) : 0;
    const strokeStr = style.stroke;
    const strokeRgb =
      strokeStr && strokeStr !== 'none' && strokeStr !== 'transparent' ? hexToRgb(strokeStr) : null;
    const strokeAlpha = strokeRgb ? baseOp * (style.strokeOpacity ?? 1) : 0;
    const strokeW = (style.strokeWidth ?? 0.25) * pxPerMm;
    const dashPx = style.strokeDasharray?.map((d) => d * pxPerMm);
    return { fillRgb, fillAlpha, strokeRgb, strokeAlpha, strokeW, dashPx };
  };

  const renderNode = (node: SceneNode, ox: number, oy: number, parentOp: number, inheritedClip?: ClipBoxPx): void => {
    const clipOx = node.kind === 'group' ? ox + (node.translateX ?? 0) : ox;
    const clipOy = node.kind === 'group' ? oy + (node.translateY ?? 0) : oy;
    const rawClip = 'clipId' in node && node.clipId ? clipMap.get(node.clipId) : undefined;
    const ownClip: ClipBoxPx | undefined = rawClip
      ? {
          x0: rawClip.x0 + clipOx * pxPerMm,
          y0: rawClip.y0 + clipOy * pxPerMm,
          x1: rawClip.x1 + clipOx * pxPerMm,
          y1: rawClip.y1 + clipOy * pxPerMm,
        }
      : undefined;
    const clip = ownClip ?? inheritedClip;

    switch (node.kind) {
      case 'rect': {
        const st = resolveStyle(node, undefined, parentOp);
        const rx = (node.x + ox) * pxPerMm;
        const ry = (node.y + oy) * pxPerMm;
        const rw = node.width * pxPerMm;
        const rh = node.height * pxPerMm;
        if (st.fillRgb && st.fillAlpha > 0) {
          canvas.fillRect(rx, ry, rw, rh, st.fillRgb, st.fillAlpha, clip);
        }
        if (st.strokeRgb && st.strokeAlpha > 0) {
          const pts: Array<[number, number]> = [
            [rx, ry],
            [rx + rw, ry],
            [rx + rw, ry + rh],
            [rx, ry + rh],
            [rx, ry],
          ];
          canvas.drawPolyline(pts, st.strokeW, st.strokeRgb, st.strokeAlpha, st.dashPx, node.strokeLinecap ?? 'square', clip);
        }
        break;
      }
      case 'line': {
        const st = resolveStyle(node, undefined, parentOp);
        if (st.strokeRgb && st.strokeAlpha > 0) {
          const p0: [number, number] = [(node.x1 + ox) * pxPerMm, (node.y1 + oy) * pxPerMm];
          const p1: [number, number] = [(node.x2 + ox) * pxPerMm, (node.y2 + oy) * pxPerMm];
          canvas.drawPolyline([p0, p1], st.strokeW, st.strokeRgb, st.strokeAlpha, st.dashPx, node.strokeLinecap ?? 'butt', clip);
        }
        break;
      }
      case 'circle': {
        const st = resolveStyle(node, '#111114', parentOp);
        canvas.drawCircle(
          (node.cx + ox) * pxPerMm,
          (node.cy + oy) * pxPerMm,
          node.r * pxPerMm,
          st.fillRgb,
          st.fillAlpha,
          st.strokeRgb,
          st.strokeAlpha,
          st.strokeW,
          clip,
        );
        break;
      }
      case 'polyline': {
        const st = resolveStyle(node, undefined, parentOp);
        const pts = node.points.map(([x, y]) => [(x + ox) * pxPerMm, (y + oy) * pxPerMm] as const);
        if (st.strokeRgb && st.strokeAlpha > 0) {
          canvas.drawPolyline(pts, st.strokeW, st.strokeRgb, st.strokeAlpha, st.dashPx, node.strokeLinecap ?? 'round', clip);
        }
        break;
      }
      case 'polygon': {
        const st = resolveStyle(node, undefined, parentOp);
        const pts = node.points.map(([x, y]) => [(x + ox) * pxPerMm, (y + oy) * pxPerMm] as const);
        if (st.fillRgb && st.fillAlpha > 0) {
          canvas.fillPolygon(pts, st.fillRgb, st.fillAlpha, clip);
        }
        if (st.strokeRgb && st.strokeAlpha > 0 && pts.length >= 2) {
          canvas.drawPolyline([...pts, pts[0]], st.strokeW, st.strokeRgb, st.strokeAlpha, st.dashPx, node.strokeLinecap ?? 'round', clip);
        }
        break;
      }
      case 'path': {
        const st = resolveStyle(node, undefined, parentOp);
        const subpaths = flattenPathCommands(node.commands, ox, oy, pxPerMm);
        for (const sp of subpaths) {
          if (st.fillRgb && st.fillAlpha > 0 && sp.points.length >= 3) {
            canvas.fillPolygon(sp.points, st.fillRgb, st.fillAlpha, clip);
          }
          if (st.strokeRgb && st.strokeAlpha > 0 && sp.points.length >= 2) {
            canvas.drawPolyline(sp.points, st.strokeW, st.strokeRgb, st.strokeAlpha, st.dashPx, node.strokeLinecap ?? 'round', clip);
          }
        }
        break;
      }
      case 'text': {
        const rgb = hexToRgb(node.fill ?? '#111114');
        const alpha = (node.opacity ?? 1) * parentOp;
        const heightPx = node.fontSizePt * PT_TO_MM * pxPerMm * 0.78;
        const isBold =
          node.fontWeight === 'bold' ||
          (typeof node.fontWeight === 'number' && node.fontWeight >= 600);
        canvas.drawText(
          node.text,
          (node.x + ox) * pxPerMm,
          (node.y + oy) * pxPerMm,
          heightPx,
          rgb,
          alpha,
          {
            bold: isBold,
            textAnchor: node.textAnchor,
            dominantBaseline: node.dominantBaseline,
            rotateDeg: node.rotateDeg,
          },
        );
        break;
      }
      case 'group': {
        const nextOx = ox + (node.translateX ?? 0);
        const nextOy = oy + (node.translateY ?? 0);
        const nextOp = parentOp * (node.opacity ?? 1);
        for (const child of node.children) {
          renderNode(child, nextOx, nextOy, nextOp, clip);
        }
        break;
      }
    }
  };

  for (const layer of doc.layers) {
    for (const node of layer.nodes) {
      renderNode(node, 0, 0, 1);
    }
  }

  const rgba = ss === 2 ? downsample2x(canvas.data, outW, outH) : canvas.data;
  return { width: outW, height: outH, dpi: effectiveDpi, rgba };
}

// ---------------------------------------------------------------------------
// Pure-TS CRC32 & PNG Encoder (with pHYs physical DPI metadata chunk)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32Bytes(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC32_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeU32BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  writeU32BE(out, 0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32Bytes(out.subarray(4, 8 + data.length));
  writeU32BE(out, 8 + data.length, crc);
  return out;
}

/**
 * Encode an RGBA image buffer to a standards-compliant PNG with exact physical DPI (`pHYs` chunk).
 */
export function encodeRgbaToPng(
  width: number,
  height: number,
  rgba: Uint8Array,
  dpi = 300,
): Uint8Array {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // pHYs chunk: pixels per meter (exact physical print dimensions in Illustrator/Word/Preview)
  const ppm = Math.round(dpi / 0.0254);
  const phys = new Uint8Array(9);
  writeU32BE(phys, 0, ppm);
  writeU32BE(phys, 4, ppm);
  phys[8] = 1; // unit = meter

  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const compressed = zlibSync(raw, { level: 6 });

  const chunks = [
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('pHYs', phys),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', new Uint8Array(0)),
  ];
  const totalLen = chunks.reduce((s, c) => s + c.length, 0);
  const result = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    result.set(c, pos);
    pos += c.length;
  }
  return result;
}

/**
 * Encode an RGBA image buffer to a Baseline TIFF 6.0 (RGB, little-endian `II*\0`)
 * with exact physical DPI tags (supporting uncompressed or Adobe Deflate compression).
 */
export function encodeRgbaToTiff(
  width: number,
  height: number,
  rgba: Uint8Array,
  options: { dpi?: number; compression?: 'none' | 'deflate' } = {},
): Uint8Array {
  const dpi = Math.round(options.dpi ?? 300);
  const compression = options.compression ?? 'deflate';

  // Convert RGBA -> RGB (3 samples/pixel, standard journal print TIFF)
  const rgbRaw = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    rgbRaw[i * 3] = rgba[i * 4];
    rgbRaw[i * 3 + 1] = rgba[i * 4 + 1];
    rgbRaw[i * 3 + 2] = rgba[i * 4 + 2];
  }
  const stripData = compression === 'deflate' ? zlibSync(rgbRaw, { level: 6 }) : rgbRaw;
  const compressionTag = compression === 'deflate' ? 8 : 1; // 8 = Adobe Deflate, 1 = Uncompressed

  // Header (8) + IFD (2 + 12*12 + 4 = 150) + extra values (BitsPerSample 6 + XRes 8 + YRes 8 = 22)
  const ifdOffset = 8;
  const entryCount = 12;
  const bpsOffset = ifdOffset + 2 + entryCount * 12 + 4;
  const xResOffset = bpsOffset + 6;
  const yResOffset = xResOffset + 8;
  const stripOffset = yResOffset + 8;
  const totalSize = stripOffset + stripData.length;

  const buf = new Uint8Array(totalSize);
  const view = new DataView(buf.buffer);

  // Little-endian TIFF header
  buf[0] = 0x49; // 'I'
  buf[1] = 0x49; // 'I'
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);

  let pos = ifdOffset;
  view.setUint16(pos, entryCount, true);
  pos += 2;

  const writeEntry = (tag: number, type: number, count: number, valOrOff: number) => {
    view.setUint16(pos, tag, true);
    view.setUint16(pos + 2, type, true);
    view.setUint32(pos + 4, count, true);
    if (type === 3 && count === 1) {
      view.setUint16(pos + 8, valOrOff, true);
      view.setUint16(pos + 10, 0, true);
    } else {
      view.setUint32(pos + 8, valOrOff, true);
    }
    pos += 12;
  };

  // IFD tags MUST be sorted strictly ascending by tag ID (TIFF 6.0 spec)
  writeEntry(256, 4, 1, width); // ImageWidth
  writeEntry(257, 4, 1, height); // ImageLength
  writeEntry(258, 3, 3, bpsOffset); // BitsPerSample (8, 8, 8)
  writeEntry(259, 3, 1, compressionTag); // Compression
  writeEntry(262, 3, 1, 2); // PhotometricInterpretation = RGB
  writeEntry(273, 4, 1, stripOffset); // StripOffsets
  writeEntry(277, 3, 1, 3); // SamplesPerPixel = 3
  writeEntry(278, 4, 1, height); // RowsPerStrip
  writeEntry(279, 4, 1, stripData.length); // StripByteCounts
  writeEntry(282, 5, 1, xResOffset); // XResolution (RATIONAL)
  writeEntry(283, 5, 1, yResOffset); // YResolution (RATIONAL)
  writeEntry(296, 3, 1, 2); // ResolutionUnit = Inch

  view.setUint32(pos, 0, true); // Next IFD = 0

  // Extra tag payload
  view.setUint16(bpsOffset, 8, true);
  view.setUint16(bpsOffset + 2, 8, true);
  view.setUint16(bpsOffset + 4, 8, true);
  view.setUint32(xResOffset, dpi, true);
  view.setUint32(xResOffset + 4, 1, true);
  view.setUint32(yResOffset, dpi, true);
  view.setUint32(yResOffset + 4, 1, true);

  buf.set(stripData, stripOffset);
  return buf;
}

/** High-level helper: render a `SceneDocument` directly to PNG bytes (zero DOM/native deps). */
export function exportSceneToPng(
  doc: SceneDocument,
  options: RasterizeOptions = {},
): Uint8Array {
  const img = rasterizeScene(doc, options);
  return encodeRgbaToPng(img.width, img.height, img.rgba, img.dpi);
}

/** High-level helper: render a `SceneDocument` directly to Baseline TIFF bytes (zero DOM/native deps). */
export function exportSceneToTiff(
  doc: SceneDocument,
  options: RasterizeOptions & { compression?: 'none' | 'deflate' } = {},
): Uint8Array {
  const img = rasterizeScene(doc, options);
  return encodeRgbaToTiff(img.width, img.height, img.rgba, {
    dpi: img.dpi,
    compression: options.compression ?? 'deflate',
  });
}
