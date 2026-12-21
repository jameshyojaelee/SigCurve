/**
 * Publication & Colorblind-Safe Palettes + Complete 256-Entry Viridis LUT
 * + Color Vision Deficiency (CVD) Simulator.
 *
 * Strictly harmonized to `docs/VISUAL_DESIGN_SPEC.md` §4:
 * - Okabe-Ito (8, black first)
 * - Viridis (9 discrete samples + complete 256-entry Matplotlib 3.9.4 LUT)
 * - Nature NPG (10, ggsci::pal_npg("nrc")(10))
 * - Science AAAS (10, ggsci::pal_aaas("default")(10))
 * - Lancet (9, ggsci::pal_lancet("lanonc")(9))
 * - Prism Classic (20, ggprism_data$colour_palettes$colors)
 * - Plus Paul Tol Bright & Grayscale Print
 */

import type { CvdSimulationMode, PaletteId } from '@sigcurve/stat-core';

export type { CvdSimulationMode, PaletteId };

export interface ScientificPalette {
  id: Exclude<PaletteId, 'custom'>;
  name: string;
  description: string;
  colorblindSafe: boolean;
  colors: readonly string[];
}

export const SCIENTIFIC_PALETTES: Readonly<Record<Exclude<PaletteId, 'custom'>, ScientificPalette>> = {
  okabe_ito: {
    id: 'okabe_ito',
    name: 'Okabe-Ito (Default)',
    description: 'Colorblind-safe 8-color categorical palette (black first; Matplotlib / Wong 2011).',
    colorblindSafe: true,
    colors: [
      '#000000',
      '#E69F00',
      '#56B4E9',
      '#009E73',
      '#F0E442',
      '#0072B2',
      '#D55E00',
      '#CC79A7',
    ],
  },
  viridis: {
    id: 'viridis',
    name: 'Viridis',
    description: 'Perceptually uniform, colorblind-safe sequential palette (9 discrete samples from Matplotlib 3.9.4).',
    colorblindSafe: true,
    colors: [
      '#440154',
      '#472D7B',
      '#3B528B',
      '#2C728E',
      '#21918C',
      '#28AE80',
      '#5EC962',
      '#ADDC30',
      '#FDE725',
    ],
  },
  nature_npg: {
    id: 'nature_npg',
    name: 'Nature NPG',
    description: 'Nature Publishing Group inspired palette (ggsci::pal_npg("nrc")(10)).',
    colorblindSafe: false,
    colors: [
      '#E64B35',
      '#4DBBD5',
      '#00A087',
      '#3C5488',
      '#F39B7F',
      '#8491B4',
      '#91D1C2',
      '#DC0000',
      '#7E6148',
      '#B09C85',
    ],
  },
  science_aaas: {
    id: 'science_aaas',
    name: 'Science AAAS',
    description: 'Science / AAAS inspired palette (ggsci::pal_aaas("default")(10)).',
    colorblindSafe: false,
    colors: [
      '#3B4992',
      '#EE0000',
      '#008B45',
      '#631879',
      '#008280',
      '#BB0021',
      '#5F559B',
      '#A20056',
      '#808180',
      '#1B1919',
    ],
  },
  lancet: {
    id: 'lancet',
    name: 'Lancet',
    description: 'The Lancet Oncology inspired palette (ggsci::pal_lancet("lanonc")(9)).',
    colorblindSafe: false,
    colors: [
      '#00468B',
      '#ED0000',
      '#42B540',
      '#0099B4',
      '#925E9F',
      '#FDAF91',
      '#AD002A',
      '#ADB6B6',
      '#1B1919',
    ],
  },
  prism_classic: {
    id: 'prism_classic',
    name: 'Prism Classic',
    description: 'High-contrast 20-color palette (ggprism colour_palettes$colors).',
    colorblindSafe: false,
    colors: [
      '#0000FF',
      '#FF0000',
      '#00C000',
      '#AD07E3',
      '#FF8000',
      '#000000',
      '#94641F',
      '#000080',
      '#610051',
      '#A00000',
      '#056943',
      '#F2B77C',
      '#00FF00',
      '#90BFF9',
      '#C0C0FF',
      '#606060',
      '#FFFF00',
      '#C06000',
      '#D4D4D4',
      '#C0C000',
    ],
  },
  tol_bright: {
    id: 'tol_bright',
    name: 'Paul Tol Bright',
    description: 'High-distinctness qualitative palette engineered for colorblind accessibility.',
    colorblindSafe: true,
    colors: [
      '#4477AA',
      '#EE6677',
      '#228833',
      '#CCBB44',
      '#66CCEE',
      '#AA3377',
      '#BBBBBB',
    ],
  },
  grayscale: {
    id: 'grayscale',
    name: 'Grayscale Print',
    description: 'Monochrome print-safe shades paired with distinct marker shapes.',
    colorblindSafe: true,
    colors: [
      '#111114',
      '#52525B',
      '#8A8A93',
      '#27272A',
      '#A1A1AA',
      '#3F3F46',
    ],
  },
};

/** Complete 256-entry Viridis continuous colormap table (Matplotlib 3.9.4, VISUAL_DESIGN_SPEC §4). */
export const VIRIDIS_256: readonly string[] = [
  '#440154', '#440256', '#450457', '#450559', '#46075A', '#46085C', '#460A5D', '#460B5E',
  '#470D60', '#470E61', '#471063', '#471164', '#471365', '#481467', '#481668', '#481769',
  '#48186A', '#481A6C', '#481B6D', '#481C6E', '#481D6F', '#481F70', '#482071', '#482173',
  '#482374', '#482475', '#482576', '#482677', '#482878', '#482979', '#472A7A', '#472C7A',
  '#472D7B', '#472E7C', '#472F7D', '#46307E', '#46327E', '#46337F', '#463480', '#453581',
  '#453781', '#453882', '#443983', '#443A83', '#443B84', '#433D84', '#433E85', '#423F85',
  '#424086', '#424186', '#414287', '#414487', '#404588', '#404688', '#3F4788', '#3F4889',
  '#3E4989', '#3E4A89', '#3E4C8A', '#3D4D8A', '#3D4E8A', '#3C4F8A', '#3C508B', '#3B518B',
  '#3B528B', '#3A538B', '#3A548C', '#39558C', '#39568C', '#38588C', '#38598C', '#375A8C',
  '#375B8D', '#365C8D', '#365D8D', '#355E8D', '#355F8D', '#34608D', '#34618D', '#33628D',
  '#33638D', '#32648E', '#32658E', '#31668E', '#31678E', '#31688E', '#30698E', '#306A8E',
  '#2F6B8E', '#2F6C8E', '#2E6D8E', '#2E6E8E', '#2E6F8E', '#2D708E', '#2D718E', '#2C718E',
  '#2C728E', '#2C738E', '#2B748E', '#2B758E', '#2A768E', '#2A778E', '#2A788E', '#29798E',
  '#297A8E', '#297B8E', '#287C8E', '#287D8E', '#277E8E', '#277F8E', '#27808E', '#26818E',
  '#26828E', '#26828E', '#25838E', '#25848E', '#25858E', '#24868E', '#24878E', '#23888E',
  '#23898E', '#238A8D', '#228B8D', '#228C8D', '#228D8D', '#218E8D', '#218F8D', '#21908D',
  '#21918C', '#20928C', '#20928C', '#20938C', '#1F948C', '#1F958B', '#1F968B', '#1F978B',
  '#1F988B', '#1F998A', '#1F9A8A', '#1E9B8A', '#1E9C89', '#1E9D89', '#1F9E89', '#1F9F88',
  '#1FA088', '#1FA188', '#1FA187', '#1FA287', '#20A386', '#20A486', '#21A585', '#21A685',
  '#22A785', '#22A884', '#23A983', '#24AA83', '#25AB82', '#25AC82', '#26AD81', '#27AD81',
  '#28AE80', '#29AF7F', '#2AB07F', '#2CB17E', '#2DB27D', '#2EB37C', '#2FB47C', '#31B57B',
  '#32B67A', '#34B679', '#35B779', '#37B878', '#38B977', '#3ABA76', '#3BBB75', '#3DBC74',
  '#3FBC73', '#40BD72', '#42BE71', '#44BF70', '#46C06F', '#48C16E', '#4AC16D', '#4CC26C',
  '#4EC36B', '#50C46A', '#52C569', '#54C568', '#56C667', '#58C765', '#5AC864', '#5CC863',
  '#5EC962', '#60CA60', '#63CB5F', '#65CB5E', '#67CC5C', '#69CD5B', '#6CCD5A', '#6ECE58',
  '#70CF57', '#73D056', '#75D054', '#77D153', '#7AD151', '#7CD250', '#7FD34E', '#81D34D',
  '#84D44B', '#86D549', '#89D548', '#8BD646', '#8ED645', '#90D743', '#93D741', '#95D840',
  '#98D83E', '#9BD93C', '#9DD93B', '#A0DA39', '#A2DA37', '#A5DB36', '#A8DB34', '#AADC32',
  '#ADDC30', '#B0DD2F', '#B2DD2D', '#B5DE2B', '#B8DE29', '#BADE28', '#BDDF26', '#C0DF25',
  '#C2DF23', '#C5E021', '#C8E020', '#CAE11F', '#CDE11D', '#D0E11C', '#D2E21B', '#D5E21A',
  '#D8E219', '#DAE319', '#DDE318', '#DFE318', '#E2E418', '#E5E419', '#E7E419', '#EAE51A',
  '#ECE51B', '#EFE51C', '#F1E51D', '#F4E61E', '#F6E620', '#F8E621', '#FBE723', '#FDE725',
];

/** Sample the continuous 256-entry Viridis LUT at normalized t in [0, 1]. */
export function sampleViridisContinuous(t: number): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  const idx = Math.min(255, Math.floor(256 * clamped));
  return VIRIDIS_256[idx];
}

export function getPalette(id?: string): ScientificPalette {
  if (id && id in SCIENTIFIC_PALETTES) {
    return SCIENTIFIC_PALETTES[id as Exclude<PaletteId, 'custom'>];
  }
  return SCIENTIFIC_PALETTES.okabe_ito;
}

export function listPalettes(): ScientificPalette[] {
  return Object.values(SCIENTIFIC_PALETTES);
}

export function getSeriesColor(
  index: number,
  paletteId?: string,
  customColors?: readonly string[],
): string {
  if (paletteId === 'custom' && customColors && customColors.length > 0) {
    return customColors[((index % customColors.length) + customColors.length) % customColors.length];
  }
  const pal = getPalette(paletteId);
  return pal.colors[((index % pal.colors.length) + pal.colors.length) % pal.colors.length];
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    const r = Number.parseInt(clean[0] + clean[0], 16);
    const g = Number.parseInt(clean[1] + clean[1], 16);
    const b = Number.parseInt(clean[2] + clean[2], 16);
    return [r, g, b];
  }
  if (/^[0-9a-f]{6}/i.test(clean)) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return [r, g, b];
    }
  }
  return [17, 17, 20];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

/**
 * Simulate color vision deficiency (Brettel/Viénot linear-RGB approximation)
 * for non-destructive live accessibility preview.
 */
export function simulateCvdHex(hex: string, mode: CvdSimulationMode): string {
  if (mode === 'none') return hex;
  const [r8, g8, b8] = hexToRgb(hex);
  const srgbToLin = (c: number) => {
    const x = c / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  const linToSrgb = (x: number) => {
    const cl = Math.max(0, Math.min(1, x));
    return (cl <= 0.0031308 ? 12.92 * cl : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055) * 255;
  };
  const r = srgbToLin(r8);
  const g = srgbToLin(g8);
  const b = srgbToLin(b8);

  let nr = r;
  let ng = g;
  let nb = b;
  if (mode === 'protanopia') {
    nr = 0.152286 * r + 1.052583 * g - 0.204868 * b;
    ng = 0.114503 * r + 0.786281 * g + 0.099216 * b;
    nb = -0.003882 * r - 0.048116 * g + 1.051998 * b;
  } else if (mode === 'deuteranopia') {
    nr = 0.367322 * r + 0.860646 * g - 0.227968 * b;
    ng = 0.280085 * r + 0.672501 * g + 0.047413 * b;
    nb = -0.01182 * r + 0.04294 * g + 0.968881 * b;
  } else if (mode === 'tritanopia') {
    nr = 1.255528 * r - 0.076749 * g - 0.178779 * b;
    ng = -0.078411 * r + 0.930809 * g + 0.147602 * b;
    nb = 0.004733 * r + 0.691367 * g + 0.3039 * b;
  } else if (mode === 'achromatopsia') {
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    nr = lum;
    ng = lum;
    nb = lum;
  }
  return rgbToHex(linToSrgb(nr), linToSrgb(ng), linToSrgb(nb));
}

/** Sample a diverging blue-white-red colormap for correlation heatmaps (v in [-1, 1]). */
export function sampleDivergingColor(v: number): string {
  const t = Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0));
  if (t >= 0) {
    const r = 255 + t * (185 - 255);
    const g = 255 + t * (28 - 255);
    const b = 255 + t * (28 - 255);
    return rgbToHex(r, g, b);
  }
  const u = -t;
  const r = 255 + u * (29 - 255);
  const g = 255 + u * (78 - 255);
  const b = 255 + u * (216 - 255);
  return rgbToHex(r, g, b);
}
