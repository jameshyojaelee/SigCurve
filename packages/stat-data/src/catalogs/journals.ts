/**
 * Publication Journal Figure Presets (Exact Physical Dimensions & Typography).
 *
 * Dimensions follow official author submission guidelines for Nature, Cell,
 * Science, PNAS, eLife, NEJM, and general presentation / wide layouts.
 */

export type JournalPresetId =
  | 'nature-1col'
  | 'nature-1.5col'
  | 'nature-2col'
  | 'cell-1col'
  | 'cell-2col'
  | 'science-1col'
  | 'science-2col'
  | 'pnas-1col'
  | 'pnas-2col'
  | 'elife-1col'
  | 'elife-2col'
  | 'presentation-16x9'
  | 'custom';

export interface JournalPreset {
  id: JournalPresetId;
  journal: string;
  label: string;
  columns: 'single' | '1.5-col' | 'double' | 'slide' | 'custom';
  widthMm: number;
  defaultHeightMm: number;
  maxHeightMm: number;
  fontFamily: string;
  panelLabelStyle: 'lowercase-bold' | 'uppercase-bold' | 'uppercase-regular';
  panelLabelSizePt: number;
  axisTitleSizePt: number;
  tickLabelSizePt: number;
  legendSizePt: number;
  annotationSizePt: number;
  axisLineWidthMm: number;
  dataLineWidthMm: number;
  markerRadiusMm: number;
  minDpi: number;
  recommendedFormats: readonly ('svg' | 'pdf' | 'eps' | 'tiff' | 'png')[];
  notes: string;
}

export const JOURNAL_PRESETS: Readonly<Record<JournalPresetId, JournalPreset>> = {
  'nature-1col': {
    id: 'nature-1col',
    journal: 'Nature',
    label: 'Nature — Single Column (89 mm)',
    columns: 'single',
    widthMm: 89,
    defaultHeightMm: 65,
    maxHeightMm: 247,
    fontFamily: 'Arial, Helvetica, sans-serif',
    panelLabelStyle: 'lowercase-bold',
    panelLabelSizePt: 8,
    axisTitleSizePt: 7,
    tickLabelSizePt: 6,
    legendSizePt: 6,
    annotationSizePt: 6,
    axisLineWidthMm: 0.25,
    dataLineWidthMm: 0.4,
    markerRadiusMm: 0.85,
    minDpi: 300,
    recommendedFormats: ['pdf', 'eps', 'svg', 'tiff'],
    notes: 'Nature Portfolio single column (89 mm); lowercase bold 8 pt panel labels (a, b, c); min 5–7 pt text.',
  },
  'nature-1.5col': {
    id: 'nature-1.5col',
    journal: 'Nature',
    label: 'Nature — 1.5 Column (120 mm)',
    columns: '1.5-col',
    widthMm: 120,
    defaultHeightMm: 80,
    maxHeightMm: 247,
    fontFamily: 'Arial, Helvetica, sans-serif',
    panelLabelStyle: 'lowercase-bold',
    panelLabelSizePt: 8,
    axisTitleSizePt: 7,
    tickLabelSizePt: 6.5,
    legendSizePt: 6.5,
    annotationSizePt: 6,
    axisLineWidthMm: 0.25,
    dataLineWidthMm: 0.42,
    markerRadiusMm: 0.9,
    minDpi: 300,
    recommendedFormats: ['pdf', 'eps', 'svg', 'tiff'],
    notes: 'Nature Portfolio intermediate 1.5 column (120 mm); lowercase bold 8 pt panel labels.',
  },
  'nature-2col': {
    id: 'nature-2col',
    journal: 'Nature',
    label: 'Nature — Double Column (183 mm)',
    columns: 'double',
    widthMm: 183,
    defaultHeightMm: 120,
    maxHeightMm: 247,
    fontFamily: 'Arial, Helvetica, sans-serif',
    panelLabelStyle: 'lowercase-bold',
    panelLabelSizePt: 8,
    axisTitleSizePt: 7,
    tickLabelSizePt: 6.5,
    legendSizePt: 6.5,
    annotationSizePt: 6,
    axisLineWidthMm: 0.25,
    dataLineWidthMm: 0.45,
    markerRadiusMm: 0.9,
    minDpi: 300,
    recommendedFormats: ['pdf', 'eps', 'svg', 'tiff'],
    notes: 'Nature Portfolio full-page double column (183 mm × up to 247 mm); lowercase bold 8 pt a, b, c.',
  },
  'cell-1col': {
    id: 'cell-1col',
    journal: 'Cell',
    label: 'Cell — Single Column (85 mm)',
    columns: 'single',
    widthMm: 85,
    defaultHeightMm: 65,
    maxHeightMm: 230,
    fontFamily: 'Arial, Helvetica, sans-serif',
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 12,
    axisTitleSizePt: 8,
    tickLabelSizePt: 7,
    legendSizePt: 7,
    annotationSizePt: 7,
    axisLineWidthMm: 0.28,
    dataLineWidthMm: 0.45,
    markerRadiusMm: 0.85,
    minDpi: 300,
    recommendedFormats: ['pdf', 'eps', 'tiff', 'svg'],
    notes: 'Cell Press single column (85 mm); uppercase 12 pt panel labels (A, B, C); 6–8 pt axis labels.',
  },
  'cell-2col': {
    id: 'cell-2col',
    journal: 'Cell',
    label: 'Cell — Double Column (174 mm)',
    columns: 'double',
    widthMm: 174,
    defaultHeightMm: 125,
    maxHeightMm: 230,
    fontFamily: 'Arial, Helvetica, sans-serif',
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 12,
    axisTitleSizePt: 8,
    tickLabelSizePt: 7,
    legendSizePt: 7,
    annotationSizePt: 7,
    axisLineWidthMm: 0.28,
    dataLineWidthMm: 0.45,
    markerRadiusMm: 0.9,
    minDpi: 300,
    recommendedFormats: ['pdf', 'eps', 'tiff', 'svg'],
    notes: 'Cell Press double column (174 mm); uppercase 12 pt panel labels (A, B, C).',
  },
  'science-1col': {
    id: 'science-1col',
    journal: 'Science',
    label: 'Science — Single Column (57 mm)',
    columns: 'single',
    widthMm: 57,
    defaultHeightMm: 50,
    maxHeightMm: 225,
    fontFamily: 'Helvetica, Arial, sans-serif',
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 9,
    axisTitleSizePt: 7,
    tickLabelSizePt: 6,
    legendSizePt: 6,
    annotationSizePt: 5.5,
    axisLineWidthMm: 0.22,
    dataLineWidthMm: 0.35,
    markerRadiusMm: 0.72,
    minDpi: 300,
    recommendedFormats: ['pdf', 'eps', 'svg'],
    notes: 'Science 1-column width (57 mm / 2.25 in); Helvetica/Arial, uppercase bold panel labels.',
  },
  'science-2col': {
    id: 'science-2col',
    journal: 'Science',
    label: 'Science — Full Width (184 mm)',
    columns: 'double',
    widthMm: 184,
    defaultHeightMm: 120,
    maxHeightMm: 225,
    fontFamily: 'Helvetica, Arial, sans-serif',
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 9,
    axisTitleSizePt: 7.5,
    tickLabelSizePt: 6.5,
    legendSizePt: 6.5,
    annotationSizePt: 6,
    axisLineWidthMm: 0.25,
    dataLineWidthMm: 0.42,
    markerRadiusMm: 0.85,
    minDpi: 300,
    recommendedFormats: ['pdf', 'eps', 'svg'],
    notes: 'Science 3-column full page width (184 mm / 7.25 in); uppercase bold panel labels.',
  },
  'pnas-1col': {
    id: 'pnas-1col',
    journal: 'PNAS',
    label: 'PNAS — Single Column (87 mm)',
    columns: 'single',
    widthMm: 87,
    defaultHeightMm: 65,
    maxHeightMm: 228,
    fontFamily: 'Arial, Helvetica, sans-serif',
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 9,
    axisTitleSizePt: 8,
    tickLabelSizePt: 7,
    legendSizePt: 7,
    annotationSizePt: 6.5,
    axisLineWidthMm: 0.25,
    dataLineWidthMm: 0.42,
    markerRadiusMm: 0.85,
    minDpi: 300,
    recommendedFormats: ['eps', 'pdf', 'tiff', 'svg'],
    notes: 'PNAS single column (87 mm / 3.42 in); uppercase bold panel labels (A, B, C).',
  },
  'pnas-2col': {
    id: 'pnas-2col',
    journal: 'PNAS',
    label: 'PNAS — Double Column (178 mm)',
    columns: 'double',
    widthMm: 178,
    defaultHeightMm: 120,
    maxHeightMm: 228,
    fontFamily: 'Arial, Helvetica, sans-serif',
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 9,
    axisTitleSizePt: 8,
    tickLabelSizePt: 7,
    legendSizePt: 7,
    annotationSizePt: 6.5,
    axisLineWidthMm: 0.25,
    dataLineWidthMm: 0.45,
    markerRadiusMm: 0.9,
    minDpi: 300,
    recommendedFormats: ['eps', 'pdf', 'tiff', 'svg'],
    notes: 'PNAS double column (178 mm / 7.0 in); uppercase bold panel labels.',
  },
  'elife-1col': {
    id: 'elife-1col',
    journal: 'eLife',
    label: 'eLife — Single Column (90 mm)',
    columns: 'single',
    widthMm: 90,
    defaultHeightMm: 68,
    maxHeightMm: 230,
    fontFamily: 'Arial, Helvetica, sans-serif',
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 10,
    axisTitleSizePt: 8,
    tickLabelSizePt: 7,
    legendSizePt: 7,
    annotationSizePt: 6.5,
    axisLineWidthMm: 0.25,
    dataLineWidthMm: 0.45,
    markerRadiusMm: 0.9,
    minDpi: 300,
    recommendedFormats: ['svg', 'pdf', 'eps', 'png'],
    notes: 'eLife single column (90 mm); encourages individual data points & SuperPlots over bar-only charts.',
  },
  'elife-2col': {
    id: 'elife-2col',
    journal: 'eLife',
    label: 'eLife — Full Width (180 mm)',
    columns: 'double',
    widthMm: 180,
    defaultHeightMm: 120,
    maxHeightMm: 230,
    fontFamily: 'Arial, Helvetica, sans-serif',
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 10,
    axisTitleSizePt: 8,
    tickLabelSizePt: 7,
    legendSizePt: 7,
    annotationSizePt: 6.5,
    axisLineWidthMm: 0.25,
    dataLineWidthMm: 0.45,
    markerRadiusMm: 0.9,
    minDpi: 300,
    recommendedFormats: ['svg', 'pdf', 'eps', 'png'],
    notes: 'eLife double column (180 mm); uppercase bold 10 pt panel labels.',
  },
  'presentation-16x9': {
    id: 'presentation-16x9',
    journal: 'Slide',
    label: 'Presentation — Widescreen (160 × 90 mm)',
    columns: 'slide',
    widthMm: 160,
    defaultHeightMm: 90,
    maxHeightMm: 160,
    fontFamily: 'Arial, Helvetica, sans-serif',
    panelLabelStyle: 'uppercase-bold',
    panelLabelSizePt: 12,
    axisTitleSizePt: 10,
    tickLabelSizePt: 8.5,
    legendSizePt: 8.5,
    annotationSizePt: 8,
    axisLineWidthMm: 0.35,
    dataLineWidthMm: 0.6,
    markerRadiusMm: 1.15,
    minDpi: 300,
    recommendedFormats: ['png', 'svg', 'pdf'],
    notes: 'High-legibility slide dimensions with thicker strokes and larger typography.',
  },
  custom: {
    id: 'custom',
    journal: 'Custom',
    label: 'Custom Dimensions',
    columns: 'custom',
    widthMm: 100,
    defaultHeightMm: 75,
    maxHeightMm: 300,
    fontFamily: 'Arial, Helvetica, sans-serif',
    panelLabelStyle: 'lowercase-bold',
    panelLabelSizePt: 9,
    axisTitleSizePt: 8,
    tickLabelSizePt: 7,
    legendSizePt: 7,
    annotationSizePt: 6.5,
    axisLineWidthMm: 0.25,
    dataLineWidthMm: 0.42,
    markerRadiusMm: 0.85,
    minDpi: 300,
    recommendedFormats: ['svg', 'pdf', 'png', 'tiff'],
    notes: 'User-defined physical millimeter dimensions.',
  },
};

export function getJournalPreset(id?: string): JournalPreset {
  if (id && id in JOURNAL_PRESETS) {
    return JOURNAL_PRESETS[id as JournalPresetId];
  }
  return JOURNAL_PRESETS['nature-1col'];
}

export function listJournalPresets(): JournalPreset[] {
  return Object.values(JOURNAL_PRESETS);
}

/** Format a 0-based panel index into a journal-compliant panel label (`a, b, c` or `A, B, C`). */
export function formatPanelLabel(
  index: number,
  style: JournalPreset['panelLabelStyle'],
): string {
  const letter = String.fromCharCode(65 + (index % 26));
  const suffix = index >= 26 ? String(Math.floor(index / 26)) : '';
  const raw = letter + suffix;
  return style === 'lowercase-bold' ? raw.toLowerCase() : raw.toUpperCase();
}
