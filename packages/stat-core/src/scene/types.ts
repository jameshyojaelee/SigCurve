/**
 * Headless Physical-Millimeter SceneGraph Types for SigCurve
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * All coordinates are expressed in physical print millimeters (mm),
 * with origin (0, 0) at the top-left of the figure artboard,
 * and typography sizes in typographic points (pt, 1 pt = 25.4 / 72 mm).
 */

export const PT_TO_MM = 25.4 / 72;
export const MM_TO_PT = 72 / 25.4;

export type SemanticLayerId =
  | 'background'
  | 'grid'
  | 'bars'
  | 'confidence-bands'
  | 'axes'
  | 'fit-curves'
  | 'error-bars'
  | 'data-points'
  | 'brackets'
  | 'legend'
  | 'annotations';

export const SEMANTIC_LAYER_ORDER: readonly SemanticLayerId[] = [
  'background',
  'grid',
  // Bars, violins and bands paint before the axes so the spines are never masked
  'bars',
  'confidence-bands',
  'axes',
  'fit-curves',
  'error-bars',
  'data-points',
  'brackets',
  'legend',
  'annotations',
] as const;

/**
 * Min and max of an array of any length. Spreading row-scaled arrays into `Math.min` / `Math.max`
 * overflows the call stack at roughly 10^5 values. Empty input yields `{ min: Infinity, max: -Infinity }`.
 */
export function arrayMinMax(values: readonly number[]): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max };
}

export type StrokeLineCap = 'butt' | 'round' | 'square';
export type StrokeLineJoin = 'miter' | 'round' | 'bevel';
export type TextAnchor = 'start' | 'middle' | 'end';
export type DominantBaseline = 'auto' | 'middle' | 'hanging' | 'central';
export type FontWeight = 'normal' | 'bold' | 400 | 500 | 600 | 700;
export type FontStyle = 'normal' | 'italic';

export type MarkerShape =
  | 'circle'
  | 'square'
  | 'triangle'
  | 'triangle-down'
  | 'diamond'
  | 'cross'
  | 'plus';

export interface SceneStyle {
  fill?: string;
  fillOpacity?: number;
  stroke?: string;
  strokeWidth?: number; // in mm
  strokeOpacity?: number;
  strokeDasharray?: number[]; // in mm
  strokeLinecap?: StrokeLineCap;
  strokeLinejoin?: StrokeLineJoin;
  opacity?: number;
}

export interface SceneRectNode extends SceneStyle {
  kind: 'rect';
  id?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rx?: number;
  ry?: number;
  clipId?: string;
  dataAttr?: Record<string, string>;
}

export interface SceneLineNode extends SceneStyle {
  kind: 'line';
  id?: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  clipId?: string;
  dataAttr?: Record<string, string>;
}

export interface SceneCircleNode extends SceneStyle {
  kind: 'circle';
  id?: string;
  cx: number;
  cy: number;
  r: number;
  clipId?: string;
  dataAttr?: Record<string, string>;
}

export interface ScenePolylineNode extends SceneStyle {
  kind: 'polyline';
  id?: string;
  points: ReadonlyArray<readonly [number, number]>;
  clipId?: string;
  dataAttr?: Record<string, string>;
}

export interface ScenePolygonNode extends SceneStyle {
  kind: 'polygon';
  id?: string;
  points: ReadonlyArray<readonly [number, number]>;
  clipId?: string;
  dataAttr?: Record<string, string>;
}

export type PathCommand =
  | { op: 'M'; x: number; y: number }
  | { op: 'L'; x: number; y: number }
  | { op: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { op: 'Q'; x1: number; y1: number; x: number; y: number }
  | { op: 'Z' };

export interface ScenePathNode extends SceneStyle {
  kind: 'path';
  id?: string;
  commands: readonly PathCommand[];
  clipId?: string;
  dataAttr?: Record<string, string>;
}

export interface SceneTextNode {
  kind: 'text';
  id?: string;
  x: number;
  y: number;
  text: string;
  fontFamily?: string;
  fontSizePt: number;
  fontWeight?: FontWeight;
  fontStyle?: FontStyle;
  fill?: string;
  opacity?: number;
  textAnchor?: TextAnchor;
  dominantBaseline?: DominantBaseline;
  rotateDeg?: number; // rotation around (x, y) in degrees
  dataAttr?: Record<string, string>;
}

export interface SceneGroupNode {
  kind: 'group';
  id?: string;
  className?: string;
  translateX?: number;
  translateY?: number;
  clipId?: string;
  opacity?: number;
  children: SceneNode[];
  dataAttr?: Record<string, string>;
}

export type SceneNode =
  | SceneRectNode
  | SceneLineNode
  | SceneCircleNode
  | ScenePolylineNode
  | ScenePolygonNode
  | ScenePathNode
  | SceneTextNode
  | SceneGroupNode;

export interface SceneClipRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SceneLayer {
  id: SemanticLayerId | string;
  label?: string;
  nodes: SceneNode[];
}

export interface SceneAxisDomainMeta {
  min: number;
  max: number;
  scale: 'linear' | 'log10' | 'log2' | 'ln';
  reverse?: boolean;
}

export interface SceneMetadata {
  title?: string;
  description?: string;
  journalPreset?: string;
  paletteId?: string;
  generator?: string;
  dpiHint?: number;
  /** Physical plot frame bounds in mm for interactive UI hit-testing & snap guides */
  plotBoxMm?: { x: number; y: number; width: number; height: number };
  /** Rendered axis domains for interactive UI hit-testing (e.g. ref-line drag) */
  xDomain?: SceneAxisDomainMeta;
  yDomain?: SceneAxisDomainMeta;
  /** Rendered panel boxes for multi-panel layouts */
  panels?: Array<{
    panelId: string;
    label: string;
    xMm: number;
    yMm: number;
    widthMm: number;
    heightMm: number;
  }>;
}

export interface SceneDocument {
  widthMm: number;
  heightMm: number;
  backgroundColor?: string;
  defaultFontFamily?: string;
  clips?: SceneClipRect[];
  layers: SceneLayer[];
  metadata?: SceneMetadata;
}

/**
 * Helper to create a clean empty SceneDocument with all canonical semantic layers.
 */
export function createEmptySceneDocument(
  widthMm: number,
  heightMm: number,
  options: {
    backgroundColor?: string;
    defaultFontFamily?: string;
    metadata?: SceneMetadata;
  } = {},
): SceneDocument {
  return {
    widthMm,
    heightMm,
    backgroundColor: options.backgroundColor ?? '#ffffff',
    defaultFontFamily: options.defaultFontFamily ?? 'Arial, Helvetica, sans-serif',
    clips: [],
    layers: SEMANTIC_LAYER_ORDER.map((id) => ({ id, nodes: [] })),
    metadata: {
      generator: 'SigCurve',
      ...options.metadata,
    },
  };
}

/** Get or create a semantic layer on a SceneDocument. */
export function getOrCreateLayer(doc: SceneDocument, id: SemanticLayerId | string): SceneLayer {
  let layer = doc.layers.find((l) => l.id === id);
  if (!layer) {
    layer = { id, nodes: [] };
    doc.layers.push(layer);
  }
  return layer;
}

/** Convenience marker builder returning a SceneNode centered at (cx, cy) with radius r (mm). */
export function createMarkerNode(
  shape: MarkerShape,
  cx: number,
  cy: number,
  r: number,
  style: SceneStyle & { id?: string; clipId?: string; dataAttr?: Record<string, string> },
): SceneNode {
  switch (shape) {
    case 'circle':
      return { kind: 'circle', cx, cy, r, ...style };
    case 'square':
      return {
        kind: 'rect',
        x: cx - r * 0.88,
        y: cy - r * 0.88,
        width: r * 1.76,
        height: r * 1.76,
        ...style,
      };
    case 'triangle': {
      const h = r * 1.15;
      const w = r * 1.05;
      return {
        kind: 'polygon',
        points: [
          [cx, cy - h],
          [cx + w, cy + h * 0.72],
          [cx - w, cy + h * 0.72],
        ],
        ...style,
      };
    }
    case 'triangle-down': {
      const h = r * 1.15;
      const w = r * 1.05;
      return {
        kind: 'polygon',
        points: [
          [cx, cy + h],
          [cx + w, cy - h * 0.72],
          [cx - w, cy - h * 0.72],
        ],
        ...style,
      };
    }
    case 'diamond': {
      const d = r * 1.18;
      return {
        kind: 'polygon',
        points: [
          [cx, cy - d],
          [cx + d, cy],
          [cx, cy + d],
          [cx - d, cy],
        ],
        ...style,
      };
    }
    case 'cross': {
      const d = r * 0.85;
      const fillColor = style.fill && style.fill !== 'none' ? style.fill : undefined;
      const isWhiteStroke =
        typeof style.stroke === 'string' &&
        /^#(?:fff|ffffff)$/i.test(style.stroke.trim());
      const strokeColor =
        fillColor ??
        (!isWhiteStroke && style.stroke && style.stroke !== 'none'
          ? style.stroke
          : '#111114');
      const strokeW = fillColor
        ? Math.max(0.35, r * 0.45)
        : Math.max(style.strokeWidth ?? 0, Math.max(0.22, r * 0.36));
      return {
        kind: 'path',
        commands: [
          { op: 'M', x: cx - d, y: cy - d },
          { op: 'L', x: cx + d, y: cy + d },
          { op: 'M', x: cx + d, y: cy - d },
          { op: 'L', x: cx - d, y: cy + d },
        ],
        ...style,
        fill: 'none',
        fillOpacity: undefined,
        stroke: strokeColor,
        strokeWidth: strokeW,
        strokeOpacity: style.strokeOpacity ?? style.fillOpacity,
        strokeLinecap: style.strokeLinecap ?? 'round',
      };
    }
    case 'plus': {
      const d = r * 0.95;
      const fillColor = style.fill && style.fill !== 'none' ? style.fill : undefined;
      const isWhiteStroke =
        typeof style.stroke === 'string' &&
        /^#(?:fff|ffffff)$/i.test(style.stroke.trim());
      const strokeColor =
        fillColor ??
        (!isWhiteStroke && style.stroke && style.stroke !== 'none'
          ? style.stroke
          : '#111114');
      const strokeW = fillColor
        ? Math.max(0.35, r * 0.45)
        : Math.max(style.strokeWidth ?? 0, Math.max(0.22, r * 0.36));
      return {
        kind: 'path',
        commands: [
          { op: 'M', x: cx - d, y: cy },
          { op: 'L', x: cx + d, y: cy },
          { op: 'M', x: cx, y: cy - d },
          { op: 'L', x: cx, y: cy + d },
        ],
        ...style,
        fill: 'none',
        fillOpacity: undefined,
        stroke: strokeColor,
        strokeWidth: strokeW,
        strokeOpacity: style.strokeOpacity ?? style.fillOpacity,
        strokeLinecap: style.strokeLinecap ?? 'round',
      };
    }
  }
}
