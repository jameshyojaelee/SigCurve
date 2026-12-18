/**
 * Multi-Panel Publication Figure Composer (`SceneDocument` Combiner).
 *
 * Composes multiple panel `SceneDocument`s onto a single exact-mm journal artboard
 * (Nature 89/183mm lowercase bold 8pt `a, b, c`; Cell 85/174mm uppercase 12pt `A, B, C`;
 * Science 57/184mm; PNAS 87/178mm; eLife 90/180mm) with automatic panel labels,
 * zero clip-ID collisions, and optional shared figure title / legend.
 */

import type { PanelLabelStyle } from '../schema/types.js';
import {
  DEFAULT_TYPOGRAPHY,
  renderLegendToScene,
  type LegendItem,
  type TypographySpec,
} from './layout.js';
import {
  createEmptySceneDocument,
  getOrCreateLayer,
  type SceneDocument,
  type SceneNode,
} from './types.js';

export interface JournalFigureMetrics {
  presetId: string;
  widthMm: number;
  heightMm: number;
  panelLabelStyle: PanelLabelStyle;
  panelLabelSizePt: number;
  fontFamily: string;
}

export const BUILTIN_JOURNAL_ARTBOARDS: Readonly<Record<string, JournalFigureMetrics>> = {
  'nature-1col': {
    presetId: 'nature-1col',
    widthMm: 89,
    heightMm: 65,
    panelLabelStyle: 'lowercase-bold',
    panelLabelSizePt: 8,
    fontFamily: 'Arial, Helvetica, sans-serif',
  },
  'nature-1.5col': {
    presetId: 'nature-1.5col',
    widthMm: 120,
    heightMm: 80,
    panelLabelStyle: 'lowercase-bold',
    panelLabelSizePt: 8,
    fontFamily: 'Arial, Helvetica, sans-serif',
  },
  'nature-2col': {
    presetId: 'nature-2col',
    widthMm: 183,
    heightMm: 120,
    panelLabelStyle: 'lowercase-bold',
    panelLabelSizePt: 8,
    fontFamily: 'Arial, Helvetica, sans-serif',
  },
  'cell-1col': {
    presetId: 'cell-1col',
    widthMm: 85,
    heightMm: 65,
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 12,
    fontFamily: 'Arial, Helvetica, sans-serif',
  },
  'cell-2col': {
    presetId: 'cell-2col',
    widthMm: 174,
    heightMm: 125,
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 12,
    fontFamily: 'Arial, Helvetica, sans-serif',
  },
  'science-1col': {
    presetId: 'science-1col',
    widthMm: 57,
    heightMm: 50,
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 9,
    fontFamily: 'Helvetica, Arial, sans-serif',
  },
  'science-2col': {
    presetId: 'science-2col',
    widthMm: 184,
    heightMm: 120,
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 9,
    fontFamily: 'Helvetica, Arial, sans-serif',
  },
  'pnas-1col': {
    presetId: 'pnas-1col',
    widthMm: 87,
    heightMm: 65,
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 9,
    fontFamily: 'Arial, Helvetica, sans-serif',
  },
  'pnas-2col': {
    presetId: 'pnas-2col',
    widthMm: 178,
    heightMm: 120,
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 9,
    fontFamily: 'Arial, Helvetica, sans-serif',
  },
  'elife-1col': {
    presetId: 'elife-1col',
    widthMm: 90,
    heightMm: 68,
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 10,
    fontFamily: 'Arial, Helvetica, sans-serif',
  },
  'elife-2col': {
    presetId: 'elife-2col',
    widthMm: 180,
    heightMm: 120,
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 10,
    fontFamily: 'Arial, Helvetica, sans-serif',
  },
  'presentation-16x9': {
    presetId: 'presentation-16x9',
    widthMm: 160,
    heightMm: 90,
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 12,
    fontFamily: 'Arial, Helvetica, sans-serif',
  },
  custom: {
    presetId: 'custom',
    widthMm: 100,
    heightMm: 75,
    panelLabelStyle: 'lowercase-bold',
    panelLabelSizePt: 9,
    fontFamily: 'Arial, Helvetica, sans-serif',
  },
};

export interface MultiPanelPlacement {
  id: string;
  /** Optional explicit badge label (defaults to auto a,b,c or A,B,C from journal preset) */
  label?: string;
  xMm: number;
  yMm: number;
  scene: SceneDocument;
}

export interface MultiPanelComposeInput {
  title?: string;
  journalPreset?: string;
  widthMm?: number;
  heightMm?: number;
  panelLabelStyle?: PanelLabelStyle;
  panelLabelSizePt?: number;
  backgroundColor?: string;
  panels: MultiPanelPlacement[];
  sharedLegend?: {
    items: LegendItem[];
    xMm: number;
    yMm: number;
  };
  typography?: Partial<TypographySpec>;
}

/** Rewrite all clipId references inside a panel subtree so panels never collide in `<defs>`. */
function namespaceClipIds(node: SceneNode, prefix: string): SceneNode {
  const clone: SceneNode = { ...node };
  if ('clipId' in clone && clone.clipId) {
    clone.clipId = `${prefix}-${clone.clipId}`;
  }
  if (clone.id) {
    clone.id = `${prefix}-${clone.id}`;
  }
  if (clone.kind === 'group') {
    clone.children = clone.children.map((c) => namespaceClipIds(c, prefix));
  }
  return clone;
}

function autoPanelBadge(index: number, style: PanelLabelStyle): string {
  if (style === 'none') return '';
  const ch = String.fromCharCode(65 + (index % 26));
  const suffix = index >= 26 ? String(Math.floor(index / 26)) : '';
  const raw = ch + suffix;
  return style === 'lowercase-bold' || style === 'lowercase-regular' ? raw.toLowerCase() : raw.toUpperCase();
}

/**
 * Compute uniform grid placement rects for `count` panels on an artboard.
 */
export function computePanelGrid(
  artboardWidthMm: number,
  artboardHeightMm: number,
  cols: number,
  rows: number,
  options: { marginMm?: number; gapMm?: number; headerMm?: number } = {},
): Array<{ xMm: number; yMm: number; widthMm: number; heightMm: number }> {
  const margin = options.marginMm ?? 3.0;
  const gap = options.gapMm ?? 4.0;
  const header = options.headerMm ?? 0;
  const usableW = Math.max(10, artboardWidthMm - 2 * margin - (cols - 1) * gap);
  const usableH = Math.max(10, artboardHeightMm - 2 * margin - header - (rows - 1) * gap);
  const cellW = usableW / cols;
  const cellH = usableH / rows;
  const cells: Array<{ xMm: number; yMm: number; widthMm: number; heightMm: number }> = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cells.push({
        xMm: margin + c * (cellW + gap),
        yMm: margin + header + r * (cellH + gap),
        widthMm: cellW,
        heightMm: cellH,
      });
    }
  }
  return cells;
}

/**
 * Compose multiple panel `SceneDocument`s into one unified journal-ready `SceneDocument`.
 */
export function composeMultiPanelFigure(input: MultiPanelComposeInput): SceneDocument {
  const preset =
    (input.journalPreset && BUILTIN_JOURNAL_ARTBOARDS[input.journalPreset]) ||
    BUILTIN_JOURNAL_ARTBOARDS['nature-2col'];
  const widthMm = input.widthMm ?? preset.widthMm;
  const heightMm = input.heightMm ?? preset.heightMm;
  const labelStyle = input.panelLabelStyle ?? preset.panelLabelStyle;
  const labelSizePt = input.panelLabelSizePt ?? preset.panelLabelSizePt;
  const typo: TypographySpec = {
    ...DEFAULT_TYPOGRAPHY,
    fontFamily: preset.fontFamily,
    ...input.typography,
  };
  const bgColor = input.backgroundColor ?? typo.backgroundColor;

  const doc = createEmptySceneDocument(widthMm, heightMm, {
    backgroundColor: bgColor,
    defaultFontFamily: typo.fontFamily,
    metadata: {
      title: input.title ?? 'Multi-Panel Figure',
      journalPreset: input.journalPreset ?? preset.presetId,
      panels: [],
    },
  });

  getOrCreateLayer(doc, 'background').nodes.push({
    kind: 'rect',
    x: 0,
    y: 0,
    width: widthMm,
    height: heightMm,
    fill: bgColor,
  });

  const panelMeta: NonNullable<SceneDocument['metadata']>['panels'] = [];
  const annLayer = getOrCreateLayer(doc, 'annotations');

  for (let i = 0; i < input.panels.length; i++) {
    const p = input.panels[i];
    const prefix = `p${i}_${p.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const badge = p.label ?? autoPanelBadge(i, labelStyle);

    // Namespace clip rects in local panel coordinates (child nodes sit inside translated `<g>`).
    for (const c of p.scene.clips ?? []) {
      if (!doc.clips) doc.clips = [];
      doc.clips.push({
        id: `${prefix}-${c.id}`,
        x: c.x,
        y: c.y,
        width: c.width,
        height: c.height,
      });
    }

    // Merge each semantic layer into the corresponding top-level semantic layer
    // so Illustrator / Figma retain clean semantic layers across the whole multi-panel figure!
    for (const childLayer of p.scene.layers) {
      if (childLayer.nodes.length === 0) continue;
      // Skip opaque child panel background rects if identical to artboard background
      const nodes =
        childLayer.id === 'background'
          ? childLayer.nodes.filter(
              (n) => !(n.kind === 'rect' && n.x === 0 && n.y === 0 && n.fill === bgColor),
            )
          : childLayer.nodes;
      if (nodes.length === 0) continue;

      const targetLayer = getOrCreateLayer(doc, childLayer.id);
      targetLayer.nodes.push({
        kind: 'group',
        id: `${prefix}-${childLayer.id}`,
        translateX: p.xMm,
        translateY: p.yMm,
        dataAttr: { panelId: p.id, panelLabel: badge },
        children: nodes.map((n) => namespaceClipIds(n, prefix)),
      });
    }

    // Panel label badge (e.g., bold lowercase `a` for Nature, uppercase 12pt `A` for Cell)
    if (badge) {
      annLayer.nodes.push({
        kind: 'text',
        id: `panel-label-${p.id}`,
        x: p.xMm + 0.8,
        y: p.yMm + 0.6,
        text: badge,
        fontFamily: typo.fontFamily,
        fontSizePt: labelSizePt,
        fontWeight:
          labelStyle === 'uppercase-regular' || labelStyle === 'lowercase-regular'
            ? 'normal'
            : 'bold',
        fill: typo.inkColor,
        textAnchor: 'start',
        dominantBaseline: 'hanging',
        dataAttr: { role: 'panel-label', panelId: p.id },
      });
    }

    panelMeta.push({
      panelId: p.id,
      label: badge,
      xMm: p.xMm,
      yMm: p.yMm,
      widthMm: p.scene.widthMm,
      heightMm: p.scene.heightMm,
    });
  }

  if (input.sharedLegend && input.sharedLegend.items.length > 0) {
    renderLegendToScene(
      doc,
      input.sharedLegend.items,
      { x: 0, y: 0, width: widthMm, height: heightMm },
      typo,
      {
        overrideXMm: input.sharedLegend.xMm,
        overrideYMm: input.sharedLegend.yMm,
      },
    );
  }

  doc.metadata = {
    ...doc.metadata,
    panels: panelMeta,
  };

  return doc;
}
