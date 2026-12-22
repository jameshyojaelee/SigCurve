import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  canonicalBracketPairKey,
  compileCustomEquation,
  getEquation,
  linkTwoSampleBrackets,
  listEquations,
  type AnalysisNode,
  type AxisSpec,
  type BarFillPattern,
  type ColumnRepresentation,
  type CvdSimulationMode,
  type DataTable,
  type ErrorBarStyle,
  type JournalPresetId,
  type LayoutSpec,
  type LegendSpec,
  type PaletteId,
  type ParameterConstraintMode,
  type PlotMarkerShape,
  type PlotSpec,
  type SeriesStyleOverride,
  type SignificanceBracketOverride,
} from '@sigcurve/stat-core';
import {
  auditPublicationSvg,
  exportSceneToSvg,
  JOURNAL_PRESETS,
  SCIENTIFIC_PALETTES,
  toSchemaEquationId,
} from '@sigcurve/stat-data';
import {
  buildFigureProvenanceMetadata,
  downloadSceneExport,
  downloadWorkspaceExport,
  slugFilename,
  triggerFileDownload,
  type SceneExportFormat,
} from '../store/importers';
import {
  buildResolvedLayoutScene,
  buildResolvedPlotScene,
  resolvePlotLinkedResults,
} from '../store/plotScene';
import {
  useStudio,
  type InspectorSectionId,
  type SelectedCanvasElement,
} from '../store/workspaceStore';
import { CollapsibleSection, Icon } from './UI';
import { formatPanelTag } from './FigureComposer';
import { listSelectableColumns } from './modals/AnalyzeAndTableModals';
import {
  chooseTwoSampleGroup,
  listTwoSampleGroups,
  shownTwoSampleGroupIds,
} from './TwoSampleGroupPicker';

type PlotInspectorTab = 'style' | 'axes_fit' | 'export';

const PLOT_INSPECTOR_TABS: ReadonlyArray<{
  id: PlotInspectorTab;
  label: string;
  testId: string;
  title: string;
}> = [
  {
    id: 'style',
    label: 'Style',
    testId: 'inspector-tab-style',
    title: 'Plot style, Style Copy formatting, error bars, palette, and annotations',
  },
  {
    id: 'axes_fit',
    label: 'Axes & Fit',
    testId: 'inspector-tab-axes-fit',
    title: 'Configure X/Y axis scales, limits, breaks, and curve fit equations',
  },
  {
    id: 'export',
    label: 'Export',
    testId: 'inspector-tab-export',
    title: 'Journal dimensions, typography, and SVG/PDF/PNG/TIFF figure export',
  },
];

const COLUMN_REPS: Array<{ id: ColumnRepresentation; label: string; short: string }> = [
  { id: 'points_mean_sd', label: 'Points + Mean±SD', short: 'Points + SD' },
  { id: 'superplot', label: 'SuperPlot', short: 'SuperPlot' },
  { id: 'bar_points_sd', label: 'Bar + Points (SD)', short: 'Bar + Points' },
  { id: 'bar_only', label: 'Bar Only', short: 'Bar Only' },
  { id: 'box_points', label: 'Box + Points', short: 'Box + Points' },
  { id: 'violin_points', label: 'Violin + Points', short: 'Violin' },
  { id: 'raincloud', label: 'Raincloud', short: 'Raincloud' },
  { id: 'points_mean_sem', label: 'Points + Mean±SEM', short: 'Points + SEM' },
];

const PRIMARY_ERROR_BARS: Array<{ id: ErrorBarStyle; label: string; title: string }> = [
  { id: 'sd', label: 'SD', title: 'Standard Deviation (biological spread · recommended)' },
  { id: 'sem', label: 'SEM', title: 'Standard Error of the Mean (precision of mean)' },
  { id: 'ci95', label: '95% CI', title: '95% Confidence Interval of the mean' },
  { id: 'iqr', label: 'IQR', title: 'Median ± Interquartile Range' },
  { id: 'none', label: 'None', title: 'Hide error bars' },
];

const FEATURED_PALETTES: Array<{ id: Exclude<PaletteId, 'custom'>; shortName: string }> = [
  { id: 'okabe_ito', shortName: 'Okabe-Ito' },
  { id: 'nature_npg', shortName: 'Nature NPG' },
  { id: 'science_aaas', shortName: 'Science AAAS' },
  { id: 'lancet', shortName: 'Lancet' },
  { id: 'viridis', shortName: 'Viridis' },
  { id: 'prism_classic', shortName: 'Prism Classic' },
];

const EXTRA_PALETTES: Array<{ id: Exclude<PaletteId, 'custom'>; shortName: string }> = [
  { id: 'tol_bright', shortName: 'Tol Bright' },
  { id: 'grayscale', shortName: 'Grayscale' },
];

const QUICK_JOURNAL_PRESETS: Array<{ id: JournalPresetId; label: string; mm: string }> = [
  { id: 'nature-1col', label: 'Nature 1c', mm: '89 mm' },
  { id: 'nature-2col', label: 'Nature 2c', mm: '183 mm' },
  { id: 'cell-1col', label: 'Cell 1c', mm: '85 mm' },
  { id: 'science-1col', label: 'Science', mm: '55 mm' },
];

const SCALE_OPTIONS: Array<{ id: AxisSpec['scale']; label: string; title: string }> = [
  { id: 'linear', label: 'Lin', title: 'Linear scale' },
  { id: 'log10', label: 'Log₁₀', title: 'Base-10 logarithmic scale' },
  { id: 'log2', label: 'Log₂', title: 'Base-2 logarithmic scale' },
  { id: 'ln', label: 'ln', title: 'Natural logarithmic scale' },
];

const MARKER_SHAPE_OPTIONS: Array<{ id: PlotMarkerShape; label: string }> = [
  { id: 'circle', label: 'Circle ●' },
  { id: 'square', label: 'Square ■' },
  { id: 'triangle', label: 'Triangle ▲' },
  { id: 'triangle-down', label: 'Triangle ▼' },
  { id: 'diamond', label: 'Diamond ◆' },
  { id: 'cross', label: 'Cross ×' },
  { id: 'plus', label: 'Plus +' },
];

const FONT_FAMILY_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'Arial, Helvetica, sans-serif', label: 'Arial / Helvetica (Sans)' },
  { value: 'Times New Roman, Times, Georgia, serif', label: 'Times New Roman (Serif)' },
  { value: 'Calibri, Segoe UI, Helvetica Neue, sans-serif', label: 'Calibri / Clean Sans' },
  { value: 'IBM Plex Sans, Arial, sans-serif', label: 'IBM Plex Sans' },
  { value: 'Courier New, Courier, monospace', label: 'Courier New (Monospace)' },
];

const BAR_FILL_PATTERN_OPTIONS: ReadonlyArray<{ id: BarFillPattern; label: string }> = [
  { id: 'solid', label: 'Solid' },
  { id: 'open', label: 'Open (White)' },
  { id: 'diagonal_right', label: 'Diagonal ///' },
  { id: 'diagonal_left', label: 'Diagonal \\\\\\' },
  { id: 'crosshatch', label: 'Crosshatch' },
  { id: 'horizontal', label: 'Horizontal' },
  { id: 'vertical', label: 'Vertical' },
  { id: 'dots', label: 'Dots' },
];

const QUICK_LAB_SYMBOLS = ['µ', '±', '°', 'α', 'β'] as const;

const COLUMN_PICKER_ANALYSIS_KINDS = new Set<AnalysisNode['spec']['kind']>([
  'one_way_anova',
  'one_sample_test',
  'descriptive',
  'assumptions',
  'outliers',
  'correlation',
  'pca',
]);

function extractSeriesEntries(table: DataTable | undefined): Array<{ id: string; name: string }> {
  if (!table) return [];
  switch (table.kind) {
    case 'xy':
      return table.series.map((ser) => ({ id: ser.id, name: ser.name }));
    case 'column':
      return table.columns.map((col) => ({ id: col.id, name: col.name }));
    case 'grouped':
      return table.groups.map((grp) => ({ id: grp.id, name: grp.name }));
    case 'nested':
      return table.groups.map((grp) => ({ id: grp.id, name: grp.name }));
    case 'contingency':
      return table.columns.map((col) => ({ id: col.id, name: col.name }));
    case 'survival':
      return table.arms.map((arm) => ({ id: arm.id, name: arm.name }));
    case 'parts_of_whole':
      return table.slices.map((sl) => ({ id: sl.id, name: sl.label }));
    default:
      return [];
  }
}

function parsePositivePt(raw: string, min: number, max: number): number | undefined | null {
  if (raw.trim() === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.max(min, Math.min(max, n));
}

function sectionToPlotTab(sec: InspectorSectionId): PlotInspectorTab {
  if (sec === 'x_axis' || sec === 'y_axis' || sec === 'curve') return 'axes_fit';
  if (sec === 'export') return 'export';
  return 'style';
}

function selectedKindToSection(kind: SelectedCanvasElement['kind']): InspectorSectionId | null {
  switch (kind) {
    case 'axis_x':
      return 'x_axis';
    case 'axis_y':
      return 'y_axis';
    case 'curve':
      return 'curve';
    case 'bracket':
      return 'brackets';
    case 'legend':
      return 'legend';
    case 'title':
      return 'title';
    case 'annotation':
    case 'refline':
    case 'inset':
      return 'annotations';
    case 'error_bar':
      return 'error_bars';
    case 'series':
      return 'representation';
    default:
      return null;
  }
}

/** Crisp inline SVG micro-illustrations for each scientific plot representation. */
function PlotStyleThumb({ id, active }: { id: ColumnRepresentation; active: boolean }) {
  const accent = active ? 'var(--accent)' : 'currentColor';
  const muted = active ? 'var(--accent)' : 'var(--mute)';
  const baseLine = (
    <line x1="4" y1="22.5" x2="40" y2="22.5" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1" />
  );

  switch (id) {
    case 'points_mean_sd':
      return (
        <svg width="44" height="26" viewBox="0 0 44 26" fill="none" aria-hidden>
          {baseLine}
          {/* Group 1 */}
          <line x1="14" y1="9" x2="14" y2="19" stroke={accent} strokeWidth="1.2" />
          <line x1="11.5" y1="9" x2="16.5" y2="9" stroke={accent} strokeWidth="1.1" />
          <line x1="11.5" y1="19" x2="16.5" y2="19" stroke={accent} strokeWidth="1.1" />
          <line x1="9.5" y1="14" x2="18.5" y2="14" stroke={accent} strokeWidth="1.9" strokeLinecap="round" />
          <circle cx="12" cy="11.5" r="1.5" fill={muted} fillOpacity="0.72" />
          <circle cx="16.2" cy="12.5" r="1.5" fill={muted} fillOpacity="0.72" />
          <circle cx="13.2" cy="16.8" r="1.5" fill={muted} fillOpacity="0.72" />
          <circle cx="16" cy="15.8" r="1.5" fill={muted} fillOpacity="0.72" />
          {/* Group 2 */}
          <line x1="30" y1="4.5" x2="30" y2="14.5" stroke={accent} strokeWidth="1.2" />
          <line x1="27.5" y1="4.5" x2="32.5" y2="4.5" stroke={accent} strokeWidth="1.1" />
          <line x1="27.5" y1="14.5" x2="32.5" y2="14.5" stroke={accent} strokeWidth="1.1" />
          <line x1="25.5" y1="9.5" x2="34.5" y2="9.5" stroke={accent} strokeWidth="1.9" strokeLinecap="round" />
          <circle cx="28" cy="7.2" r="1.5" fill={muted} fillOpacity="0.72" />
          <circle cx="32.2" cy="8.2" r="1.5" fill={muted} fillOpacity="0.72" />
          <circle cx="28.6" cy="12" r="1.5" fill={muted} fillOpacity="0.72" />
          <circle cx="31.8" cy="11.4" r="1.5" fill={muted} fillOpacity="0.72" />
        </svg>
      );

    case 'superplot':
      return (
        <svg width="44" height="26" viewBox="0 0 44 26" fill="none" aria-hidden>
          {baseLine}
          {/* Faint technical dots */}
          <circle cx="10.5" cy="16.5" r="1.15" fill="#56B4E9" fillOpacity="0.45" />
          <circle cx="13" cy="18.5" r="1.15" fill="#E69F00" fillOpacity="0.45" />
          <circle cx="16.5" cy="15" r="1.15" fill="#009E73" fillOpacity="0.45" />
          <circle cx="12" cy="12.5" r="1.15" fill="#56B4E9" fillOpacity="0.45" />
          <circle cx="15.5" cy="17.8" r="1.15" fill="#009E73" fillOpacity="0.45" />
          <circle cx="27" cy="11.5" r="1.15" fill="#56B4E9" fillOpacity="0.45" />
          <circle cx="30" cy="6.2" r="1.15" fill="#E69F00" fillOpacity="0.45" />
          <circle cx="33.5" cy="9.8" r="1.15" fill="#009E73" fillOpacity="0.45" />
          <circle cx="28.2" cy="7.5" r="1.15" fill="#56B4E9" fillOpacity="0.45" />
          <circle cx="32.4" cy="12.2" r="1.15" fill="#009E73" fillOpacity="0.45" />
          {/* Summary lines */}
          <line x1="9" y1="15.2" x2="19" y2="15.2" stroke={accent} strokeWidth="1.4" strokeLinecap="round" />
          <line x1="25" y1="9.2" x2="35" y2="9.2" stroke={accent} strokeWidth="1.4" strokeLinecap="round" />
          {/* Bold biological replicate means */}
          <circle cx="11.5" cy="14.6" r="2.1" fill="#56B4E9" stroke="var(--elev)" strokeWidth="0.9" />
          <circle cx="14.2" cy="16.4" r="2.1" fill="#E69F00" stroke="var(--elev)" strokeWidth="0.9" />
          <circle cx="16.8" cy="14.2" r="2.1" fill="#009E73" stroke="var(--elev)" strokeWidth="0.9" />
          <circle cx="27.5" cy="9.6" r="2.1" fill="#56B4E9" stroke="var(--elev)" strokeWidth="0.9" />
          <circle cx="30.2" cy="7.8" r="2.1" fill="#E69F00" stroke="var(--elev)" strokeWidth="0.9" />
          <circle cx="32.8" cy="10.2" r="2.1" fill="#009E73" stroke="var(--elev)" strokeWidth="0.9" />
        </svg>
      );

    case 'bar_points_sd':
      return (
        <svg width="44" height="26" viewBox="0 0 44 26" fill="none" aria-hidden>
          {baseLine}
          <rect x="9" y="13" width="10" height="9.5" rx="1.2" fill={accent} fillOpacity="0.18" stroke={accent} strokeWidth="1.15" />
          <line x1="14" y1="9.5" x2="14" y2="13" stroke={accent} strokeWidth="1.15" />
          <line x1="11.8" y1="9.5" x2="16.2" y2="9.5" stroke={accent} strokeWidth="1.1" />
          <circle cx="12" cy="12" r="1.4" fill={accent} />
          <circle cx="15.8" cy="15.2" r="1.4" fill={accent} />
          <circle cx="13.8" cy="17.8" r="1.4" fill={accent} />

          <rect x="25" y="8" width="10" height="14.5" rx="1.2" fill={accent} fillOpacity="0.18" stroke={accent} strokeWidth="1.15" />
          <line x1="30" y1="4.5" x2="30" y2="8" stroke={accent} strokeWidth="1.15" />
          <line x1="27.8" y1="4.5" x2="32.2" y2="4.5" stroke={accent} strokeWidth="1.1" />
          <circle cx="28" cy="7.2" r="1.4" fill={accent} />
          <circle cx="31.8" cy="10.4" r="1.4" fill={accent} />
          <circle cx="29.6" cy="13.5" r="1.4" fill={accent} />
        </svg>
      );

    case 'bar_only':
      return (
        <svg width="44" height="26" viewBox="0 0 44 26" fill="none" aria-hidden>
          {baseLine}
          <rect x="9" y="13.5" width="10" height="9" rx="1.2" fill={accent} fillOpacity="0.3" stroke={accent} strokeWidth="1.2" />
          <line x1="14" y1="10" x2="14" y2="13.5" stroke={accent} strokeWidth="1.2" />
          <line x1="11.5" y1="10" x2="16.5" y2="10" stroke={accent} strokeWidth="1.2" />

          <rect x="25" y="8" width="10" height="14.5" rx="1.2" fill={accent} fillOpacity="0.3" stroke={accent} strokeWidth="1.2" />
          <line x1="30" y1="4.5" x2="30" y2="8" stroke={accent} strokeWidth="1.2" />
          <line x1="27.5" y1="4.5" x2="32.5" y2="4.5" stroke={accent} strokeWidth="1.2" />
        </svg>
      );

    case 'box_points':
      return (
        <svg width="44" height="26" viewBox="0 0 44 26" fill="none" aria-hidden>
          {baseLine}
          <line x1="14" y1="8" x2="14" y2="11.5" stroke={accent} strokeWidth="1.1" />
          <line x1="14" y1="18" x2="14" y2="20.8" stroke={accent} strokeWidth="1.1" />
          <rect x="10" y="11.5" width="8" height="6.5" rx="1" fill={accent} fillOpacity="0.16" stroke={accent} strokeWidth="1.15" />
          <line x1="10" y1="14.8" x2="18" y2="14.8" stroke={accent} strokeWidth="1.7" />
          <circle cx="12.5" cy="13" r="1.2" fill={muted} />
          <circle cx="15.8" cy="16.5" r="1.2" fill={muted} />

          <line x1="30" y1="4.5" x2="30" y2="7.5" stroke={accent} strokeWidth="1.1" />
          <line x1="30" y1="14.5" x2="30" y2="18.5" stroke={accent} strokeWidth="1.1" />
          <rect x="26" y="7.5" width="8" height="7" rx="1" fill={accent} fillOpacity="0.16" stroke={accent} strokeWidth="1.15" />
          <line x1="26" y1="10.8" x2="34" y2="10.8" stroke={accent} strokeWidth="1.7" />
          <circle cx="28.5" cy="9.2" r="1.2" fill={muted} />
          <circle cx="31.5" cy="12.8" r="1.2" fill={muted} />
        </svg>
      );

    case 'violin_points':
      return (
        <svg width="44" height="26" viewBox="0 0 44 26" fill="none" aria-hidden>
          {baseLine}
          <path
            d="M14 7.5 C16.5 10, 18.5 12.2, 18.5 14.5 C18.5 16.8, 16.5 18.5, 14 21 C11.5 18.5, 9.5 16.8, 9.5 14.5 C9.5 12.2, 11.5 10, 14 7.5 Z"
            fill={accent}
            fillOpacity="0.22"
            stroke={accent}
            strokeWidth="1.15"
          />
          <circle cx="14" cy="14.5" r="1.6" fill={accent} />
          <path
            d="M30 4 C33 6.8, 35 8.8, 35 11.5 C35 14.2, 32.5 16.5, 30 19.2 C27.5 16.5, 25 14.2, 25 11.5 C25 8.8, 27 6.8, 30 4 Z"
            fill={accent}
            fillOpacity="0.22"
            stroke={accent}
            strokeWidth="1.15"
          />
          <circle cx="30" cy="11.5" r="1.6" fill={accent} />
        </svg>
      );

    case 'raincloud':
      return (
        <svg width="44" height="26" viewBox="0 0 44 26" fill="none" aria-hidden>
          {baseLine}
          {/* Half-violin cloud left + rain dots right */}
          <path
            d="M14 7.5 C10 9.5, 8 12.5, 8 14.8 C8 17.2, 10 19, 14 20.8 Z"
            fill={accent}
            fillOpacity="0.26"
            stroke={accent}
            strokeWidth="1.1"
          />
          <circle cx="16.5" cy="12" r="1.25" fill={accent} />
          <circle cx="18.2" cy="14.8" r="1.25" fill={accent} />
          <circle cx="16.3" cy="17.5" r="1.25" fill={accent} />
          <circle cx="18.5" cy="16.8" r="1.25" fill={accent} />

          <path
            d="M30 4.5 C26 6.8, 24 9.5, 24 12 C24 14.5, 26 16.8, 30 18.8 Z"
            fill={accent}
            fillOpacity="0.26"
            stroke={accent}
            strokeWidth="1.1"
          />
          <circle cx="32.5" cy="9" r="1.25" fill={accent} />
          <circle cx="34.2" cy="11.8" r="1.25" fill={accent} />
          <circle cx="32.4" cy="14.6" r="1.25" fill={accent} />
          <circle cx="34.6" cy="13.4" r="1.25" fill={accent} />
        </svg>
      );

    case 'points_mean_sem':
    default:
      return (
        <svg width="44" height="26" viewBox="0 0 44 26" fill="none" aria-hidden>
          {baseLine}
          <line x1="14" y1="11.8" x2="14" y2="16.2" stroke={accent} strokeWidth="1.2" />
          <line x1="11.8" y1="11.8" x2="16.2" y2="11.8" stroke={accent} strokeWidth="1.1" />
          <line x1="11.8" y1="16.2" x2="16.2" y2="16.2" stroke={accent} strokeWidth="1.1" />
          <line x1="9.5" y1="14" x2="18.5" y2="14" stroke={accent} strokeWidth="1.9" strokeLinecap="round" />
          <circle cx="11.5" cy="10.2" r="1.4" fill={muted} fillOpacity="0.65" />
          <circle cx="16.5" cy="17.6" r="1.4" fill={muted} fillOpacity="0.65" />
          <circle cx="12.6" cy="16.2" r="1.4" fill={muted} fillOpacity="0.65" />

          <line x1="30" y1="7.4" x2="30" y2="11.6" stroke={accent} strokeWidth="1.2" />
          <line x1="27.8" y1="7.4" x2="32.2" y2="7.4" stroke={accent} strokeWidth="1.1" />
          <line x1="27.8" y1="11.6" x2="32.2" y2="11.6" stroke={accent} strokeWidth="1.1" />
          <line x1="25.5" y1="9.5" x2="34.5" y2="9.5" stroke={accent} strokeWidth="1.9" strokeLinecap="round" />
          <circle cx="27.8" cy="5.8" r="1.4" fill={muted} fillOpacity="0.65" />
          <circle cx="32.4" cy="13.2" r="1.4" fill={muted} fillOpacity="0.65" />
          <circle cx="28.6" cy="11.5" r="1.4" fill={muted} fillOpacity="0.65" />
        </svg>
      );
  }
}

/** Sleek collapsed-by-default progressive-disclosure accordion using CSS grid-row spring animation. */
function SubAccordion({
  title,
  badge,
  defaultOpen = false,
  testId,
  children,
}: {
  title: string;
  badge?: string;
  defaultOpen?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div
      data-testid={testId}
      style={{
        marginTop: 2,
        borderTop: '1px solid var(--line)',
        paddingTop: 6,
      }}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
          padding: '2px 0',
          border: 0,
          background: 'transparent',
          color: 'var(--mute)',
          fontSize: 11,
          fontWeight: 600,
          cursor: 'pointer',
          textAlign: 'left',
        }}
      >
        <span className="sc-row" style={{ gap: 5 }}>
          <span className={`sc-section-chevron ${open ? 'open' : ''}`}>
            <Icon name="chevron-right" size={11} />
          </span>
          <span>{title}</span>
        </span>
        {badge && <span className="sc-badge">{badge}</span>}
      </button>
      <div
        className={`sc-accordion-panel ${open ? 'open' : ''}`}
        data-open={open ? 'true' : 'false'}
        aria-hidden={!open}
      >
        <div className="sc-accordion-inner">
          {open && (
            <div
              style={{
                paddingTop: 8,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              {children}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Compact ? tooltip badge explaining statistical concepts without inline walls of text. */
function HelpTip({
  label,
  text,
  testId,
}: {
  label: string;
  text: string;
  testId?: string;
}) {
  const [shown, setShown] = useState(false);
  return (
    <span
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}
      onMouseEnter={() => setShown(true)}
      onMouseLeave={() => setShown(false)}
    >
      <button
        type="button"
        aria-label={label}
        title={text}
        data-testid={testId}
        onFocus={() => setShown(true)}
        onBlur={() => setShown(false)}
        onClick={() => setShown((v) => !v)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 16,
          height: 16,
          padding: 0,
          borderRadius: '50%',
          border: '1px solid var(--edge)',
          background: 'var(--elev)',
          color: 'var(--mute)',
          fontSize: 10,
          fontWeight: 700,
          lineHeight: 1,
          cursor: 'help',
          flexShrink: 0,
        }}
      >
        ?
      </button>
      {shown && (
        <div
          role="tooltip"
          className="sc-helper-tip"
          style={{
            position: 'absolute',
            right: 0,
            top: 'calc(100% + 6px)',
            width: 224,
            zIndex: 55,
            padding: '8px 10px',
            borderRadius: 'var(--radius-md)',
            color: 'var(--text)',
            pointerEvents: 'none',
            whiteSpace: 'normal',
          }}
        >
          {text}
        </div>
      )}
    </span>
  );
}

/** Compact scientific text input with inline subscript/superscript wrap & quick lab symbol helpers. */
function RichTextInput({
  value,
  onChange,
  testPrefix,
  ariaLabel,
  placeholder,
  title,
  inputTestId,
  inputStyle,
}: {
  value: string;
  onChange: (next: string) => void;
  testPrefix: string;
  ariaLabel?: string;
  placeholder?: string;
  title?: string;
  inputTestId?: string;
  inputStyle?: CSSProperties;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pendingCaretRef = useRef<number | null>(null);

  useEffect(() => {
    if (pendingCaretRef.current === null) return;
    const caret = pendingCaretRef.current;
    pendingCaretRef.current = null;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    try {
      el.setSelectionRange(caret, caret);
    } catch {
      // ignore unsupported selection APIs
    }
  }, [value]);

  const wrapOrInsertScript = (marker: '_' | '^') => {
    const el = inputRef.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    if (end > start) {
      const selected = value.slice(start, end);
      // Avoid nested markup like `^{OD_{600}}`: unwrap if the exact selection is already wrapped
      // with the same marker, or strip inner script markers before wrapping cleanly.
      const exactSame = selected.startsWith(`${marker}{`) && selected.endsWith('}') && !selected.slice(2, -1).includes('}');
      if (exactSame) {
        const unwrapped = selected.slice(2, -1);
        const next = value.slice(0, start) + unwrapped + value.slice(end);
        pendingCaretRef.current = start + unwrapped.length;
        onChange(next);
        return;
      }
      const cleaned = selected.replace(/[_^]\{([^{}]*)\}/g, '$1').replace(/<\/?(?:sub|sup)>/gi, '');
      const wrapped = `${marker}{${cleaned}}`;
      const next = value.slice(0, start) + wrapped + value.slice(end);
      pendingCaretRef.current = start + wrapped.length;
      onChange(next);
    } else {
      const snippet = `${marker}{}`;
      const next = value.slice(0, start) + snippet + value.slice(end);
      pendingCaretRef.current = start + 2;
      onChange(next);
    }
  };

  const insertSymbol = (sym: string) => {
    const el = inputRef.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const next = value.slice(0, start) + sym + value.slice(end);
    pendingCaretRef.current = start + sym.length;
    onChange(next);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, width: '100%', minWidth: 0 }}>
      <input
        ref={inputRef}
        className="sc-input"
        aria-label={ariaLabel}
        data-testid={inputTestId}
        placeholder={placeholder}
        title={title}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{ width: '100%', minWidth: 0, ...inputStyle }}
      />
      <div
        role="toolbar"
        aria-label={`${ariaLabel ?? 'Text'} formatting helpers`}
        data-testid={`${testPrefix}-toolbar`}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 3,
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          className="sc-btn sc-btn-ghost sc-btn-sm"
          title="Subscript selection or insert _{…} (e.g. OD_{600})"
          aria-label="Subscript selection or insert subscript"
          data-testid={`${testPrefix}-sub-btn`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => wrapOrInsertScript('_')}
          style={{
            height: 19,
            minHeight: 19,
            padding: '0 5px',
            fontSize: 10.5,
            fontWeight: 600,
            border: '1px solid var(--line)',
            background: 'var(--elev)',
          }}
        >
          x₂
        </button>
        <button
          type="button"
          className="sc-btn sc-btn-ghost sc-btn-sm"
          title="Superscript selection or insert ^{…} (e.g. 10^{-6})"
          aria-label="Superscript selection or insert superscript"
          data-testid={`${testPrefix}-sup-btn`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => wrapOrInsertScript('^')}
          style={{
            height: 19,
            minHeight: 19,
            padding: '0 5px',
            fontSize: 10.5,
            fontWeight: 600,
            border: '1px solid var(--line)',
            background: 'var(--elev)',
          }}
        >
          x²
        </button>
        <span
          aria-hidden="true"
          style={{ width: 1, height: 12, background: 'var(--line)', marginInline: 1 }}
        />
        {QUICK_LAB_SYMBOLS.map((sym) => (
          <button
            key={sym}
            type="button"
            className="sc-btn sc-btn-ghost sc-btn-sm"
            title={`Insert ${sym}`}
            aria-label={`Insert ${sym}`}
            data-testid={`${testPrefix}-sym-${sym}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insertSymbol(sym)}
            style={{
              height: 19,
              minHeight: 19,
              minWidth: 19,
              padding: '0 4px',
              fontSize: 11,
              border: '1px solid var(--line)',
              background: 'var(--elev)',
            }}
          >
            {sym}
          </button>
        ))}
      </div>
    </div>
  );
}

function AxisEditor({
  axis,
  axisKey,
  onChange,
}: {
  axis: AxisSpec;
  axisKey: 'x' | 'y';
  onChange: (next: AxisSpec) => void;
}) {
  const hasAdvanced =
    axis.tickStep != null ||
    (axis.tickFormat && axis.tickFormat !== 'auto') ||
    Boolean(axis.reverse) ||
    Boolean(axis.axisBreak);

  return (
    <>
      <div className="sc-field-row-2" style={{ alignItems: 'start' }}>
        <span className="sc-field-label" style={{ paddingTop: 5 }}>
          Title
        </span>
        <RichTextInput
          value={axis.title}
          onChange={(title) => onChange({ ...axis, title })}
          testPrefix={`${axisKey}-axis-title`}
          ariaLabel={`${axisKey.toUpperCase()} axis title`}
        />
      </div>

      {/* Segmented Scale Switcher */}
      <div className="sc-field-row-2">
        <span className="sc-field-label">Scale</span>
        <div
          className="sc-subtabs full"
          role="radiogroup"
          aria-label={`${axisKey.toUpperCase()} axis scale`}
          style={{ padding: 2 }}
        >
          {SCALE_OPTIONS.map((opt) => {
            const active = axis.scale === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                title={opt.title}
                className={`sc-subtab ${active ? 'active' : ''}`}
                onClick={() => onChange({ ...axis, scale: opt.id })}
                style={{ minHeight: 22, padding: '0 3px', fontSize: 11 }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Compact 2-up Min / Max row */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
          gap: 6,
        }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
          <span className="sc-section-muted" style={{ fontSize: 11, color: 'var(--mute)' }}>
            Min
          </span>
          <input
            type="number"
            step="any"
            className="sc-input"
            aria-label={`${axisKey.toUpperCase()} axis minimum`}
            placeholder="Auto"
            value={axis.min ?? ''}
            onChange={(e) =>
              onChange({ ...axis, min: e.target.value === '' ? null : Number(e.target.value) })
            }
            style={{ width: '100%', textAlign: 'right' }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
          <span className="sc-section-muted" style={{ fontSize: 11, color: 'var(--mute)' }}>
            Max
          </span>
          <input
            type="number"
            step="any"
            className="sc-input"
            aria-label={`${axisKey.toUpperCase()} axis maximum`}
            placeholder="Auto"
            value={axis.max ?? ''}
            onChange={(e) =>
              onChange({ ...axis, max: e.target.value === '' ? null : Number(e.target.value) })
            }
            style={{ width: '100%', textAlign: 'right' }}
          />
        </label>
      </div>

      <div className="sc-row" style={{ gap: 14 }}>
        <label className="sc-row" style={{ gap: 5, fontSize: 12, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={Boolean(axis.showMinorTicks)}
            onChange={(e) => onChange({ ...axis, showMinorTicks: e.target.checked })}
          />
          <span>Minor ticks</span>
        </label>
        <label className="sc-row" style={{ gap: 5, fontSize: 12, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={Boolean(axis.showGrid)}
            onChange={(e) => onChange({ ...axis, showGrid: e.target.checked })}
          />
          <span>Gridlines</span>
        </label>
      </div>

      {/* Progressive Disclosure: Power-user axis knobs */}
      <SubAccordion
        title="Ticks & Axis Break"
        badge={hasAdvanced ? 'Custom' : undefined}
        testId={`${axisKey}-axis-advanced`}
      >
        <div className="sc-field-row">
          <span className="sc-field-label">Tick Step</span>
          <input
            type="number"
            step="any"
            className="sc-input"
            aria-label={`${axisKey.toUpperCase()} tick step`}
            placeholder="Auto"
            value={axis.tickStep ?? ''}
            onChange={(e) =>
              onChange({
                ...axis,
                tickStep: e.target.value === '' ? null : Number(e.target.value),
              })
            }
          />
          <span className="sc-field-unit">val</span>
        </div>

        <div className="sc-field-row-2">
          <span className="sc-field-label">Number Format</span>
          <select
            className="sc-select"
            aria-label={`${axisKey.toUpperCase()} tick format`}
            value={axis.tickFormat ?? 'auto'}
            onChange={(e) =>
              onChange({ ...axis, tickFormat: e.target.value as AxisSpec['tickFormat'] })
            }
          >
            <option value="auto">Auto</option>
            <option value="integer">Integer</option>
            <option value="scientific">Scientific (1e−6)</option>
            <option value="power10">Powers of 10</option>
            <option value="percent">Percent (%)</option>
          </select>
        </div>

        <label className="sc-row" style={{ gap: 6, fontSize: 12, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={Boolean(axis.reverse)}
            onChange={(e) => onChange({ ...axis, reverse: e.target.checked })}
          />
          <span>Reverse axis direction</span>
        </label>

        <label className="sc-row" style={{ gap: 6, fontSize: 12, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={Boolean(axis.axisBreak)}
            onChange={(e) =>
              onChange({
                ...axis,
                axisBreak: e.target.checked ? { start: 20, end: 60, gapMm: 2.2 } : undefined,
              })
            }
          />
          <span>Split axis break</span>
        </label>

        {axis.axisBreak && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 5,
            }}
          >
            <label style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 10, color: 'var(--mute)' }}>From</span>
              <input
                type="number"
                className="sc-input"
                aria-label={`${axisKey.toUpperCase()} break start`}
                value={axis.axisBreak.start}
                onChange={(e) =>
                  onChange({
                    ...axis,
                    axisBreak: { ...axis.axisBreak!, start: Number(e.target.value) },
                  })
                }
                style={{ width: '100%', textAlign: 'right', padding: '0 6px' }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 10, color: 'var(--mute)' }}>To</span>
              <input
                type="number"
                className="sc-input"
                aria-label={`${axisKey.toUpperCase()} break end`}
                value={axis.axisBreak.end}
                onChange={(e) =>
                  onChange({
                    ...axis,
                    axisBreak: { ...axis.axisBreak!, end: Number(e.target.value) },
                  })
                }
                style={{ width: '100%', textAlign: 'right', padding: '0 6px' }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 10, color: 'var(--mute)' }}>Gap mm</span>
              <input
                type="number"
                step="0.2"
                min="1"
                max="8"
                className="sc-input"
                aria-label={`${axisKey.toUpperCase()} break gap mm`}
                value={axis.axisBreak.gapMm ?? 2.2}
                onChange={(e) =>
                  onChange({
                    ...axis,
                    axisBreak: { ...axis.axisBreak!, gapMm: Number(e.target.value) || 2.2 },
                  })
                }
                style={{ width: '100%', textAlign: 'right', padding: '0 6px' }}
              />
            </label>
          </div>
        )}
      </SubAccordion>
    </>
  );
}

function PlotInspector({
  plot,
  scrollRef,
}: {
  plot: PlotSpec;
  scrollRef: React.RefObject<HTMLDivElement | null>;
}) {
  const s = useStudio();
  const [activeTab, setActiveTab] = useState<PlotInspectorTab>(() => {
    if (
      s.focusedInspectorSection &&
      s.selectedElement &&
      selectedKindToSection(s.selectedElement.kind) === s.focusedInspectorSection
    ) {
      return sectionToPlotTab(s.focusedInspectorSection);
    }
    return 'style';
  });
  const mountedWithFocusRef = useRef<boolean>(
    Boolean(
      s.focusedInspectorSection &&
        s.selectedElement &&
        selectedKindToSection(s.selectedElement.kind) === s.focusedInspectorSection,
    ),
  );
  const prevFocusedRef = useRef<InspectorSectionId | null>(s.focusedInspectorSection);
  const prevSelectedRef = useRef<SelectedCanvasElement | null>(s.selectedElement);

  // Auto-switch to the exact tab & scroll section into view on double-click / focus (including Split View mount!)
  useEffect(() => {
    const focusChanged = s.focusedInspectorSection !== prevFocusedRef.current;
    const selChanged = s.selectedElement !== prevSelectedRef.current;
    const initialMountFocus = mountedWithFocusRef.current;
    mountedWithFocusRef.current = false;
    prevFocusedRef.current = s.focusedInspectorSection;
    prevSelectedRef.current = s.selectedElement;

    const targetSec = s.focusedInspectorSection;
    if (!targetSec) return;

    const repeatedSameFocus =
      selChanged &&
      s.selectedElement !== null &&
      selectedKindToSection(s.selectedElement.kind) === targetSec &&
      Boolean(s.inspectorOpenMap[`plot:${targetSec}`]);

    if (initialMountFocus || focusChanged || repeatedSameFocus) {
      const nextTab = sectionToPlotTab(targetSec);
      setActiveTab(nextTab);
      if (typeof window !== 'undefined') {
        const domId = targetSec === 'annotations' ? 'title' : targetSec;
        window.requestAnimationFrame(() => {
          const targetEl = scrollRef.current?.querySelector(`[data-section-id="${domId}"]`);
          if (targetEl && typeof targetEl.scrollIntoView === 'function') {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        });
      }
    }
  }, [s.focusedInspectorSection, s.selectedElement, s.inspectorOpenMap, scrollRef]);

  // Reset to Style tab when switching to a different plot cleanly
  const prevPlotIdRef = useRef(plot.id);
  useEffect(() => {
    if (prevPlotIdRef.current !== plot.id) {
      prevPlotIdRef.current = plot.id;
      if (!s.selectedElement) {
        setActiveTab('style');
      }
    }
  }, [plot.id, s.selectedElement]);

  const [fontSectionOpen, setFontSectionOpen] = useState(true);

  const isOpen = (sec: string) => Boolean(s.inspectorOpenMap[`plot:${sec}`]);
  const toggle = (sec: string) => s.toggleInspectorSection(`plot:${sec}`);

  const linkedNlAnalysis = s.workspace.analyses.find(
    (a) =>
      a.spec.kind === 'nonlinear_regression' &&
      (plot.analysisIds.includes(a.id) || a.sourceId === plot.sourceId),
  );
  const equations = listEquations();

  const sourceTable =
    s.resolvedTables[plot.sourceId] ?? s.workspace.tables.find((t) => t.id === plot.sourceId);
  const seriesEntries = extractSeriesEntries(sourceTable);
  const hasBarsShown =
    plot.representation === 'bar_points_sd' ||
    plot.representation === 'bar_points_sem' ||
    plot.representation === 'bar_only' ||
    plot.kind === 'contingency';
  const isViolinOrRaincloud =
    plot.representation === 'violin_points' || plot.representation === 'raincloud';
  const showFillPattern =
    plot.kind === 'contingency' ||
    ((plot.kind === 'column' || plot.kind === 'grouped') &&
      (hasBarsShown || plot.representation === 'box_points' || isViolinOrRaincloud));
  const patternOptionsForPlot = isViolinOrRaincloud
    ? BAR_FILL_PATTERN_OPTIONS.filter((opt) => opt.id === 'solid' || opt.id === 'open')
    : BAR_FILL_PATTERN_OPTIONS;
  const supportsManualBrackets =
    (plot.kind === 'column' || plot.kind === 'grouped' || plot.kind === 'superplot') &&
    seriesEntries.length >= 2;
  const defaultOpenSeriesStyles = seriesEntries.length <= 6 || hasBarsShown;

  const linkedResults = resolvePlotLinkedResults(plot, s.workspace, s.snapshot);
  const bracketLinks = linkTwoSampleBrackets(linkedResults, plot.brackets);

  const livePostHoc = linkedResults.flatMap((res) =>
    res.kind === 'one_way_anova' ||
    res.kind === 'two_way_anova' ||
    res.kind === 'reml_mixed' ||
    res.kind === 'nested_model'
      ? (res.postHoc?.comparisons ?? [])
      : [],
  );
  // Current post-hoc p-values by comparison ID and by pair. The pair key includes the slice, because a
  // two-way post-hoc test compares the same two groups once per row or column. Two-sample tests are left
  // out: like the figure, the editor links those by ID only (bracketLinks).
  const liveComparisonPValues = (() => {
    const map = new Map<string, number>();
    const add = (key: string, p: number) => {
      if (Number.isFinite(p) && !map.has(key)) map.set(key, p);
    };
    for (const cmp of livePostHoc) {
      add(cmp.id, cmp.adjustedPValue);
      // Reordering columns flips the ID of the same comparison.
      add(
        cmp.id.replace(`${cmp.groupAId}__vs__${cmp.groupBId}`, () => `${cmp.groupBId}__vs__${cmp.groupAId}`),
        cmp.adjustedPValue,
      );
      add(canonicalBracketPairKey(cmp.groupAId, cmp.groupBId, cmp.sliceLabel), cmp.adjustedPValue);
    }
    return map;
  })();

  /** The p-value the figure draws for a linked bracket. A dragged bracket has blank groups, so try its ID first. */
  const livePValueFor = (br: SignificanceBracketOverride): number | undefined => {
    const test = bracketLinks.resultFor(br);
    if (test) return test.pValue;
    const byId = liveComparisonPValues.get(br.comparisonId ?? br.id);
    if (byId !== undefined || (!br.sourceAnalysisId && !br.comparisonId)) return byId;
    return liveComparisonPValues.get(canonicalBracketPairKey(br.groupAId, br.groupBId, br.sliceLabel));
  };

  const addManualSignificanceBar = () => {
    if (!supportsManualBrackets) return;
    // Ignore slices here: prefer a pair that has no bracket or live comparison in any slice.
    const livePairs =
      plot.autoBrackets !== false
        ? [...linkedResults.filter((res) => res.kind === 'two_sample_test'), ...livePostHoc]
        : [];
    const existingPairs = new Set(
      [...plot.brackets, ...livePairs].map((b) => canonicalBracketPairKey(b.groupAId, b.groupBId)),
    );
    let groupAId = seriesEntries[0]!.id;
    let groupBId = seriesEntries[1]!.id;
    outer: for (let i = 0; i < seriesEntries.length; i++) {
      for (let j = i + 1; j < seriesEntries.length; j++) {
        const a = seriesEntries[i]!.id;
        const b = seriesEntries[j]!.id;
        if (!existingPairs.has(canonicalBracketPairKey(a, b))) {
          groupAId = a;
          groupBId = b;
          break outer;
        }
      }
    }
    const newBracket: SignificanceBracketOverride = {
      id: `br-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      groupAId,
      groupBId,
      labelMode: 'custom',
      customLabel: '*',
      visible: true,
    };
    s.updatePlot(
      plot.id,
      (p) => ({
        ...p,
        brackets: [...p.brackets, newBracket],
      }),
      'Added manual significance bar',
    );
    s.setSelectedElement({ kind: 'bracket', id: newBracket.id });
  };

  const buildCurrentScene = () =>
    buildResolvedPlotScene(plot, s.workspace, s.snapshot, s.resolvedTables, {
      mode: 'export',
    });

  const handleExport = (fmt: SceneExportFormat) => {
    const doc = buildCurrentScene();
    if (!doc) return;
    const exportMeta = {
      workspace: s.workspace,
      snapshot: s.snapshot,
      snapshotFresh: s.snapshotFresh,
    };
    if (fmt === 'svg') {
      const provenanceMetadata = buildFigureProvenanceMetadata(
        s.workspace,
        s.snapshotFresh ? s.snapshot : undefined,
        plot.name,
      );
      const svg = exportSceneToSvg(doc, {
        includeGeneratorComment: true,
        provenanceMetadata,
      });
      const audit = auditPublicationSvg(svg);
      triggerFileDownload(slugFilename(plot.name, 'svg'), svg, 'image/svg+xml;charset=utf-8');
      s.notify(
        audit.valid
          ? `Exported layered SVG (${audit.layerIds.length} layers, ${audit.textElementCount} texts)`
          : `Exported SVG (${audit.warnings[0] ?? 'check warnings'})`,
      );
      return;
    }
    downloadSceneExport(doc, plot.name, fmt, exportMeta);
    s.notify(`Exported ${fmt.toUpperCase()} (${plot.widthMm}×${plot.heightMm} mm)`);
  };

  const activePaletteId = plot.palette === 'custom' ? 'okabe_ito' : plot.palette;
  const activePaletteColors = SCIENTIFIC_PALETTES[activePaletteId]?.colors ?? ['#0072B2', '#D55E00', '#009E73'];
  const activePaletteLabel = SCIENTIFIC_PALETTES[activePaletteId]?.name.split(' ')[0] ?? 'Palette';
  const bracketMode =
    plot.defaultBracketLabelMode ??
    plot.brackets.find((b) => b.labelMode !== 'custom')?.labelMode ??
    'exact_p';
  const activeConstraintCount =
    linkedNlAnalysis && linkedNlAnalysis.spec.kind === 'nonlinear_regression'
      ? Object.values(linkedNlAnalysis.spec.constraints ?? {}).filter((c) => c && c.mode !== 'free').length
      : 0;

  const updateSeriesStyleById = (
    seriesId: string,
    patch: Partial<Omit<SeriesStyleOverride, 'seriesId'>>,
    summary?: string,
  ) => {
    s.updatePlot(
      plot.id,
      (p) => {
        const idx = p.seriesStyles.findIndex((st) => st.seriesId === seriesId);
        if (idx >= 0) {
          return {
            ...p,
            seriesStyles: p.seriesStyles.map((st, i) => (i === idx ? { ...st, ...patch } : st)),
          };
        }
        return {
          ...p,
          seriesStyles: [...p.seriesStyles, { seriesId, ...patch }],
        };
      },
      summary,
    );
  };

  const firstSeriesId = seriesEntries[0]?.id ?? plot.seriesStyles[0]?.seriesId ?? 'series-1';
  const primarySeriesOverride =
    plot.seriesStyles.find((st) => st.seriesId === firstSeriesId) ?? plot.seriesStyles[0];
  const updatePrimarySeriesStyle = (patch: Partial<{ lineWidthPt: number; symbolSizePt: number }>) => {
    updateSeriesStyleById(firstSeriesId, patch);
  };

  const constraintParamNames: string[] = (() => {
    if (!linkedNlAnalysis || linkedNlAnalysis.spec.kind !== 'nonlinear_regression') return [];
    const nlSpec = linkedNlAnalysis.spec;
    if (nlSpec.equationId === 'custom') {
      try {
        const compiled = compileCustomEquation(nlSpec.customExpression ?? '');
        if (compiled.parameters.length > 0) return compiled.parameters.map((p) => p.name);
      } catch {
        // fall through to fitted result
      }
    } else if (nlSpec.equationId !== 'deming' && nlSpec.equationId !== 'passing_bablok') {
      const eq = getEquation(nlSpec.equationId);
      if (eq && eq.parameters.length > 0) {
        return eq.parameters.map((p) => p.name);
      }
    }
    const evalRes = s.snapshot.results[linkedNlAnalysis.id];
    if (evalRes?.kind === 'nonlinear_regression' && evalRes.fits[0]) {
      return evalRes.fits[0].parameters.map((p) => p.name);
    }
    return ['Bottom', 'Top', 'LogIC50', 'HillSlope'];
  })();

  const activeTabIndex = Math.max(
    0,
    PLOT_INSPECTOR_TABS.findIndex((t) => t.id === activeTab),
  );
  const segVars = {
    '--seg-index': activeTabIndex,
    '--seg-count': PLOT_INSPECTOR_TABS.length,
  } as CSSProperties;

  return (
    <>
      {/* Sticky 3-Tab Segmented Inspector Header (exposes --seg-index / --seg-count for smooth sliding pill) */}
      <div
        className="sc-inspector-tabs"
        data-active-index={activeTabIndex}
        style={segVars}
      >
        <div
          className="sc-subtabs full"
          role="tablist"
          aria-label="Plot Inspector sections"
          data-testid="inspector-tabs"
          data-active-index={activeTabIndex}
          style={segVars}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              setActiveTab(PLOT_INSPECTOR_TABS[(activeTabIndex + 1) % PLOT_INSPECTOR_TABS.length].id);
            } else if (e.key === 'ArrowLeft') {
              e.preventDefault();
              setActiveTab(
                PLOT_INSPECTOR_TABS[
                  (activeTabIndex - 1 + PLOT_INSPECTOR_TABS.length) % PLOT_INSPECTOR_TABS.length
                ].id,
              );
            }
          }}
        >
          {PLOT_INSPECTOR_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={tab.testId}
                title={tab.title}
                className={`sc-subtab ${active ? 'active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
                style={{ padding: '0 6px' }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Tab Body */}
      <div ref={scrollRef} className="sc-inspector-scroll">
        {activeTab === 'style' && (
          <div key="tab-style" className="sc-view-enter">
            {/* Style Copy: 1-Click Format Copy & Apply Control */}
            <div
              data-testid="inspector-magic-bar"
              style={{
                padding: '7px 12px',
                borderBottom: '1px solid var(--line)',
                background: 'var(--panel)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div className="sc-spread" style={{ gap: 6 }}>
                <span
                  className="sc-row"
                  style={{ gap: 5, fontSize: 11, fontWeight: 600, color: 'var(--mute)', minWidth: 0 }}
                >
                  <Icon name="wand" size={12} />
                  <span>Style Copy</span>
                  {s.copiedPlotStyle && (
                    <span className="sc-badge sc-badge-fit" style={{ fontSize: 9.5, padding: '1px 5px' }}>
                      Copied
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  className={`sc-magic-pill ${s.copiedPlotStyle ? 'sc-magic-active' : ''}`}
                  aria-pressed={Boolean(s.copiedPlotStyle)}
                  data-testid="inspector-magic-copy"
                  title="Copy this graph's palette, plot style, error bars, and journal dimensions"
                  onClick={() => s.copyPlotStyle(plot.id)}
                >
                  <Icon name="copy" size={11} />
                  <span>Copy Style</span>
                </button>
              </div>

              {s.copiedPlotStyle && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                    gap: 5,
                  }}
                >
                  <button
                    type="button"
                    className="sc-btn sc-btn-sm sc-btn-fit"
                    data-testid="inspector-magic-apply"
                    title="Apply the copied style to this active graph"
                    onClick={() => s.applyCopiedPlotStyle(plot.id)}
                  >
                    <Icon name="check" size={11} />
                    <span>Apply Here</span>
                  </button>
                  <button
                    type="button"
                    className="sc-btn sc-btn-sm sc-btn-primary"
                    data-testid="inspector-magic-apply-all"
                    title={`Apply the copied style to all ${s.workspace.plots.length} graphs in this project`}
                    onClick={() => s.applyCopiedPlotStyle('all')}
                  >
                    <Icon name="layers" size={11} />
                    <span>Apply All</span>
                  </button>
                </div>
              )}
            </div>

            {/* Quick Everyday Title Bar */}
            <div
              style={{
                padding: '10px 12px 8px',
                borderBottom: '1px solid var(--line)',
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
              }}
            >
              <span className="sc-field-label" style={{ flexShrink: 0, paddingTop: 5 }}>
                Title
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <RichTextInput
                  value={plot.title ?? ''}
                  onChange={(title) => s.updatePlot(plot.id, (p) => ({ ...p, title }))}
                  testPrefix="plot-title"
                  ariaLabel="Figure title"
                  inputTestId="inspector-quick-title"
                  title={plot.title}
                  placeholder="Add figure title…"
                  inputStyle={{ textOverflow: 'ellipsis' }}
                />
              </div>
            </div>

            {/* 1. Plot Style Visual Thumbnail Grid */}
            <CollapsibleSection
              id="representation"
              title="Plot Style"
              badge={COLUMN_REPS.find((r) => r.id === plot.representation)?.short ?? plot.representation}
              open={isOpen('representation')}
              highlighted={s.focusedInspectorSection === 'representation'}
              onToggle={() => toggle('representation')}
            >
              <div className="sc-visual-grid cols-2">
                {COLUMN_REPS.map((r) => {
                  const active = plot.representation === r.id;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      className={`sc-visual-tile ${active ? 'active' : ''}`}
                      data-testid={`rep-${r.id}`}
                      aria-pressed={active}
                      title={r.label}
                      onClick={() =>
                        s.updatePlot(
                          plot.id,
                          (p) => ({
                            ...p,
                            representation: r.id,
                            kind:
                              r.id === 'superplot'
                                ? 'superplot'
                                : p.kind === 'superplot'
                                  ? 'column'
                                  : p.kind,
                          }),
                          `Switched plot style to ${r.label}`,
                        )
                      }
                    >
                      <PlotStyleThumb id={r.id} active={active} />
                      <span
                        style={{
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          maxWidth: '100%',
                        }}
                      >
                        {r.short}
                      </span>
                    </button>
                  );
                })}
              </div>
            </CollapsibleSection>

            {/* 2. Error Bars Segmented Control + Compact ? Tooltip */}
            <CollapsibleSection
              id="error_bars"
              title="Error Bars"
              badge={plot.errorBar === 'ci95' ? '95% CI' : plot.errorBar.toUpperCase()}
              open={isOpen('error_bars')}
              highlighted={s.focusedInspectorSection === 'error_bars'}
              onToggle={() => toggle('error_bars')}
            >
              <div className="sc-spread" style={{ gap: 6 }}>
                <span className="sc-section-muted">Summary Interval</span>
                <div className="sc-row" style={{ gap: 5 }}>
                  {plot.errorBar === 'sem' && (
                    <span className="sc-badge sc-badge-warn" style={{ fontSize: 10 }}>
                      Mean precision
                    </span>
                  )}
                  <HelpTip
                    label="About SD vs SEM error bars"
                    testId="errorbar-help-tip"
                    text="SD shows biological spread (recommended). SEM shrinks as √n and reflects precision of the mean rather than data variability."
                  />
                </div>
              </div>

              <div
                className="sc-subtabs full"
                role="radiogroup"
                aria-label="Error bar interval"
                data-testid="error-bar-segmented"
                style={{ padding: 2 }}
              >
                {PRIMARY_ERROR_BARS.map((opt) => {
                  const active = plot.errorBar === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      title={opt.title}
                      data-testid={`errorbar-${opt.id}`}
                      className={`sc-subtab ${active ? 'active' : ''}`}
                      onClick={() =>
                        s.updatePlot(
                          plot.id,
                          (p) => ({ ...p, errorBar: opt.id }),
                          `Set error bars to ${opt.label}`,
                        )
                      }
                      style={{ minHeight: 24, padding: '0 2px', fontSize: 11 }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label className="sc-row" style={{ gap: 6, fontSize: 12, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={plot.showExcludedPoints !== false}
                    onChange={(e) =>
                      s.updatePlot(plot.id, (p) => ({ ...p, showExcludedPoints: e.target.checked }))
                    }
                  />
                  <span>Show excluded outliers (×)</span>
                </label>

                <label className="sc-row" style={{ gap: 6, fontSize: 12, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(plot.showConfidenceBands)}
                    onChange={(e) =>
                      s.updatePlot(plot.id, (p) => ({ ...p, showConfidenceBands: e.target.checked }))
                    }
                  />
                  <span>95% confidence band</span>
                </label>
              </div>

              <SubAccordion
                title="Advanced Overlay"
                badge={plot.errorBar === 'range' ? 'Range' : undefined}
                testId="error-bars-advanced"
              >
                <div className="sc-spread">
                  <span className="sc-field-label">Min–Max whiskers</span>
                  <button
                    type="button"
                    className={`sc-btn sc-btn-sm ${plot.errorBar === 'range' ? 'sc-btn-active' : ''}`}
                    onClick={() =>
                      s.updatePlot(
                        plot.id,
                        (p) => ({ ...p, errorBar: p.errorBar === 'range' ? 'sd' : 'range' }),
                        'Toggled Min–Max range whiskers',
                      )
                    }
                  >
                    {plot.errorBar === 'range' ? 'Active' : 'Use Range'}
                  </button>
                </div>

                {plot.representation === 'superplot' && (
                  <div className="sc-field-row">
                    <span className="sc-field-label">Dot Opacity</span>
                    <input
                      type="number"
                      min="0.1"
                      max="1"
                      step="0.05"
                      className="sc-input"
                      aria-label="SuperPlot technical dot opacity"
                      value={plot.superplot?.techDotOpacity ?? 0.3}
                      onChange={(e) => {
                        const val = Math.max(0.1, Math.min(1, Number(e.target.value) || 0.3));
                        s.updatePlot(plot.id, (p) => ({
                          ...p,
                          superplot: {
                            showTechDots: p.superplot?.showTechDots ?? true,
                            techDotOpacity: val,
                            techDotSizePt: p.superplot?.techDotSizePt ?? 2.4,
                            bioMeanSizePt: p.superplot?.bioMeanSizePt ?? 5.5,
                            colorBy: p.superplot?.colorBy ?? 'batch',
                            showConnectingLines: p.superplot?.showConnectingLines,
                          },
                        }));
                      }}
                    />
                    <span className="sc-field-unit">α</span>
                  </div>
                )}
              </SubAccordion>
            </CollapsibleSection>

            {/* 3. Visual Colorblind Palette Swatch Picker */}
            <CollapsibleSection
              id="palette"
              title="Color Palette"
              badge={activePaletteLabel}
              open={isOpen('palette')}
              highlighted={s.focusedInspectorSection === 'palette'}
              onToggle={() => toggle('palette')}
            >
              <div className="sc-swatch-strip">
                {FEATURED_PALETTES.map(({ id: pid, shortName }) => {
                  const pal = SCIENTIFIC_PALETTES[pid];
                  const active = plot.palette === pid;
                  return (
                    <button
                      key={pid}
                      type="button"
                      className={`sc-swatch-row ${active ? 'active' : ''}`}
                      data-testid={`palette-${pid}`}
                      aria-pressed={active}
                      title={pal.description}
                      onClick={() =>
                        s.updatePlot(plot.id, (p) => ({ ...p, palette: pid }), `Applied ${shortName} palette`)
                      }
                    >
                      <span
                        className="sc-row"
                        style={{ gap: 5, minWidth: 0, overflow: 'hidden' }}
                      >
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {shortName}
                        </span>
                        {pal.colorblindSafe && (
                          <span
                            title="Colorblind-safe"
                            style={{
                              fontSize: 9,
                              fontWeight: 700,
                              padding: '0 4px',
                              borderRadius: 99,
                              background: 'var(--fit-bg)',
                              color: 'var(--fit)',
                              lineHeight: '14px',
                              flexShrink: 0,
                            }}
                          >
                            CB
                          </span>
                        )}
                      </span>
                      <span className="sc-palette-swatches" style={{ gap: 3 }}>
                        {pal.colors.slice(0, 6).map((hex, i) => (
                          <span
                            key={`${pid}-${i}`}
                            className="sc-swatch"
                            style={{
                              width: 10,
                              height: 10,
                              borderRadius: '50%',
                              background: hex,
                            }}
                          />
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>

              <SubAccordion
                title="More Palettes & CVD"
                badge={s.cvdPreview !== 'none' ? s.cvdPreview.slice(0, 4) : undefined}
                defaultOpen={
                  plot.palette === 'tol_bright' ||
                  plot.palette === 'grayscale' ||
                  s.cvdPreview !== 'none'
                }
                testId="palette-advanced"
              >
                <div className="sc-swatch-strip">
                  {EXTRA_PALETTES.map(({ id: pid, shortName }) => {
                    const pal = SCIENTIFIC_PALETTES[pid];
                    const active = plot.palette === pid;
                    return (
                      <button
                        key={pid}
                        type="button"
                        className={`sc-swatch-row ${active ? 'active' : ''}`}
                        data-testid={`palette-${pid}`}
                        aria-pressed={active}
                        onClick={() =>
                          s.updatePlot(plot.id, (p) => ({ ...p, palette: pid }), `Applied ${shortName} palette`)
                        }
                      >
                        <span>{shortName}</span>
                        <span className="sc-palette-swatches" style={{ gap: 3 }}>
                          {pal.colors.slice(0, 6).map((hex, i) => (
                            <span
                              key={`${pid}-${i}`}
                              className="sc-swatch"
                              style={{
                                width: 10,
                                height: 10,
                                borderRadius: '50%',
                                background: hex,
                              }}
                            />
                          ))}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="sc-field-row-2">
                  <span className="sc-field-label">CVD Preview</span>
                  <select
                    className="sc-select"
                    aria-label="Colorblind simulator preview"
                    data-testid="inspector-cvd-select"
                    value={s.cvdPreview}
                    onChange={(e) => s.setCvdPreview(e.target.value as CvdSimulationMode)}
                  >
                    <option value="none">Normal Vision</option>
                    <option value="deuteranopia">Deuteranopia</option>
                    <option value="protanopia">Protanopia</option>
                    <option value="tritanopia">Tritanopia</option>
                    <option value="achromatopsia">Grayscale</option>
                  </select>
                </div>
              </SubAccordion>

              {seriesEntries.length > 0 && (
                <SubAccordion
                  key={`per-series-${plot.id}`}
                  title="Series Colors, Fill & Symbols"
                  defaultOpen={defaultOpenSeriesStyles}
                  badge={
                    plot.seriesStyles.filter(
                      (st) => st.color || st.symbol || st.lineStyle || st.fillPattern,
                    ).length > 0
                      ? `${
                          plot.seriesStyles.filter(
                            (st) => st.color || st.symbol || st.lineStyle || st.fillPattern,
                          ).length
                        } custom`
                      : `${seriesEntries.length}`
                  }
                  testId="per-series-style-accordion"
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {seriesEntries.map((ser, idx) => {
                      const ov = plot.seriesStyles.find((st) => st.seriesId === ser.id);
                      const fallbackColor = activePaletteColors[idx % activePaletteColors.length] ?? '#0072B2';
                      const curColor = ov?.color ?? fallbackColor;
                      const showLineStyle = plot.kind === 'xy' || plot.kind === 'survival';
                      return (
                        <div
                          key={ser.id}
                          data-testid={`series-style-row-${idx}`}
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                            padding: '5px 6px',
                            borderRadius: 'var(--radius)',
                            border: '1px solid var(--line)',
                            background: 'var(--elev)',
                          }}
                        >
                          <div className="sc-spread" style={{ gap: 6 }}>
                            <span
                              style={{
                                fontSize: 11.5,
                                fontWeight: 600,
                                color: 'var(--ink)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                minWidth: 0,
                              }}
                              title={ser.name}
                            >
                              {ser.name}
                            </span>
                            <div className="sc-row" style={{ gap: 4, flexShrink: 0 }}>
                              <input
                                type="color"
                                aria-label={`${ser.name} color`}
                                data-testid={`series-color-${idx}`}
                                value={/^#[0-9a-f]{6}$/i.test(curColor) ? curColor : '#0072B2'}
                                onChange={(e) =>
                                  updateSeriesStyleById(
                                    ser.id,
                                    { color: e.target.value },
                                    `Set ${ser.name} color to ${e.target.value}`,
                                  )
                                }
                                style={{
                                  width: 22,
                                  height: 20,
                                  padding: 0,
                                  border: '1px solid var(--edge)',
                                  borderRadius: 4,
                                  background: 'transparent',
                                  cursor: 'pointer',
                                }}
                              />
                              {(ov?.color || ov?.symbol || ov?.lineStyle || ov?.fillPattern) && (
                                <button
                                  type="button"
                                  className="sc-btn sc-btn-ghost sc-btn-sm"
                                  title={`Reset ${ser.name} style to palette default`}
                                  style={{ height: 20, padding: '0 5px', fontSize: 10 }}
                                  onClick={() =>
                                    updateSeriesStyleById(
                                      ser.id,
                                      {
                                        color: undefined,
                                        symbol: undefined,
                                        lineStyle: undefined,
                                        fillPattern: undefined,
                                      },
                                      `Reset ${ser.name} style`,
                                    )
                                  }
                                >
                                  Reset
                                </button>
                              )}
                            </div>
                          </div>
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns:
                                showLineStyle || showFillPattern
                                  ? 'minmax(0, 1fr) minmax(0, 1fr)'
                                  : 'minmax(0, 1fr)',
                              gap: 5,
                            }}
                          >
                            <select
                              className="sc-select"
                              aria-label={`${ser.name} symbol shape`}
                              data-testid={`series-symbol-${idx}`}
                              value={ov?.symbol ?? ''}
                              onChange={(e) =>
                                updateSeriesStyleById(
                                  ser.id,
                                  {
                                    symbol:
                                      e.target.value === ''
                                        ? undefined
                                        : (e.target.value as PlotMarkerShape),
                                  },
                                  `Set ${ser.name} symbol to ${e.target.value || 'auto'}`,
                                )
                              }
                              style={{ height: 22, fontSize: 11 }}
                            >
                              <option value="">Symbol: Auto</option>
                              {MARKER_SHAPE_OPTIONS.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                            {showFillPattern && (
                              <select
                                className="sc-select"
                                aria-label={`${ser.name} fill pattern`}
                                data-testid={`series-pattern-${idx}`}
                                value={ov?.fillPattern ?? ''}
                                onChange={(e) =>
                                  updateSeriesStyleById(
                                    ser.id,
                                    {
                                      fillPattern:
                                        e.target.value === ''
                                          ? undefined
                                          : (e.target.value as BarFillPattern),
                                    },
                                    `Set ${ser.name} fill pattern to ${e.target.value || 'solid'}`,
                                  )
                                }
                                style={{ height: 22, fontSize: 11 }}
                              >
                                <option value="">Fill: Solid</option>
                                {patternOptionsForPlot.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            )}
                            {showLineStyle && (
                              <select
                                className="sc-select"
                                aria-label={`${ser.name} line style`}
                                value={ov?.lineStyle ?? ''}
                                onChange={(e) =>
                                  updateSeriesStyleById(
                                    ser.id,
                                    {
                                      lineStyle:
                                        e.target.value === ''
                                          ? undefined
                                          : (e.target.value as SeriesStyleOverride['lineStyle']),
                                    },
                                    `Set ${ser.name} line style`,
                                  )
                                }
                                style={{ height: 22, fontSize: 11 }}
                              >
                                <option value="">Line: Auto</option>
                                <option value="solid">Solid</option>
                                <option value="dashed">Dashed</option>
                                <option value="dotted">Dotted</option>
                                <option value="none">None</option>
                              </select>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </SubAccordion>
              )}
            </CollapsibleSection>

            {/* Font & Text */}
            <CollapsibleSection
              id="typography"
              title="Font & Text"
              badge={`${plot.fontSizePt ?? 7}pt`}
              open={fontSectionOpen}
              onToggle={() => setFontSectionOpen((v) => !v)}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(0, 1fr) 70px',
                  gap: 6,
                  alignItems: 'end',
                }}
              >
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                  <span style={{ fontSize: 11, color: 'var(--mute)' }}>Font Family</span>
                  <select
                    className="sc-select"
                    aria-label="Plot font family"
                    data-testid="inspector-font-family"
                    value={plot.fontFamily ?? 'Arial, Helvetica, sans-serif'}
                    onChange={(e) =>
                      s.updatePlot(
                        plot.id,
                        (p) => ({ ...p, fontFamily: e.target.value }),
                        'Updated plot font family',
                      )
                    }
                  >
                    {FONT_FAMILY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                    {plot.fontFamily &&
                      !FONT_FAMILY_OPTIONS.some((opt) => opt.value === plot.fontFamily) && (
                        <option value={plot.fontFamily}>{plot.fontFamily}</option>
                      )}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                  <span style={{ fontSize: 11, color: 'var(--mute)' }}>Size (pt)</span>
                  <input
                    type="number"
                    step="0.5"
                    min="5"
                    max="14"
                    className="sc-input"
                    aria-label="Base font size (pt)"
                    data-testid="inspector-font-size"
                    placeholder="7"
                    value={plot.fontSizePt ?? ''}
                    onChange={(e) => {
                      const parsed = parsePositivePt(e.target.value, 5, 14);
                      if (parsed === null) return;
                      s.updatePlot(plot.id, (p) => ({ ...p, fontSizePt: parsed }));
                    }}
                    style={{ width: '100%', textAlign: 'right' }}
                  />
                </label>
              </div>
            </CollapsibleSection>

            {/* 4. Significance Brackets */}
            <CollapsibleSection
              id="brackets"
              title="Significance"
              badge={plot.autoBrackets !== false ? 'Auto' : 'Manual'}
              open={isOpen('brackets')}
              highlighted={s.focusedInspectorSection === 'brackets'}
              onToggle={() => toggle('brackets')}
            >
              <div className="sc-field-row-2">
                <span className="sc-field-label">Display</span>
                <div
                  className="sc-subtabs full"
                  role="radiogroup"
                  aria-label="Bracket label style"
                  data-testid="bracket-style-segmented"
                  style={{ padding: 2 }}
                >
                  {(
                    [
                      { id: 'exact_p', label: 'p = …' },
                      { id: 'stars', label: '∗ ∗ ∗' },
                      { id: 'both', label: 'Both' },
                    ] as const
                  ).map((opt) => {
                    const active = bracketMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={`sc-subtab ${active ? 'active' : ''}`}
                        onClick={() =>
                          s.updatePlot(
                            plot.id,
                            (p) => ({
                              ...p,
                              defaultBracketLabelMode: opt.id,
                              brackets:
                                p.brackets.length > 0
                                  ? p.brackets.map((b) =>
                                      b.labelMode === 'custom' && b.pValue === undefined
                                        ? b
                                        : { ...b, labelMode: opt.id },
                                    )
                                  : p.brackets,
                            }),
                            `Set bracket labels to ${opt.id}`,
                          )
                        }
                        style={{ minHeight: 22, padding: '0 4px', fontSize: 11 }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="sc-row" style={{ gap: 6, fontSize: 12, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={plot.autoBrackets !== false}
                  onChange={(e) =>
                    s.updatePlot(plot.id, (p) => ({ ...p, autoBrackets: e.target.checked }))
                  }
                />
                <span>Auto-bind from analysis</span>
              </label>

              {supportsManualBrackets && (
                <button
                  type="button"
                  className="sc-btn sc-btn-sm sc-btn-primary"
                  data-testid="inspector-add-bracket-btn"
                  style={{ width: '100%' }}
                  onClick={addManualSignificanceBar}
                >
                  + Add Significance Bar
                </button>
              )}

              {plot.brackets.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 2 }}>
                  {plot.brackets.map((br, idx) => {
                    const linkedTest = bracketLinks.resultFor(br);
                    const liveP = livePValueFor(br);
                    const isLive = liveP !== undefined;
                    const isUnlinked = !isLive && Boolean(br.comparisonId?.startsWith('two-'));
                    const { groupAId, groupBId } = linkedTest ?? br;
                    const nameA =
                      seriesEntries.find((se) => se.id === groupAId)?.name ?? (groupAId || 'Group A');
                    const nameB =
                      seriesEntries.find((se) => se.id === groupBId)?.name ?? (groupBId || 'Group B');
                    return (
                      <div
                        key={br.id}
                        data-testid={`bracket-editor-${idx}`}
                        style={{
                          padding: '6px 7px',
                          borderRadius: 'var(--radius)',
                          border: '1px solid var(--line)',
                          background: 'var(--elev)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 5,
                        }}
                      >
                        <div className="sc-spread" style={{ gap: 4 }}>
                          <label className="sc-row" style={{ gap: 5, fontSize: 11, minWidth: 0, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              aria-label={`Show bracket ${nameA} vs ${nameB}`}
                              checked={br.visible}
                              onChange={(e) =>
                                s.updatePlot(
                                  plot.id,
                                  (p) => ({
                                    ...p,
                                    brackets: p.brackets.map((b) =>
                                      b.id === br.id ? { ...b, visible: e.target.checked } : b,
                                    ),
                                  }),
                                  `Toggled bracket visibility`,
                                )
                              }
                            />
                            <span
                              style={{
                                fontWeight: 600,
                                color: 'var(--ink)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={`${nameA} vs ${nameB}`}
                            >
                              {nameA} vs {nameB}
                            </span>
                          </label>
                          <button
                            type="button"
                            className="sc-btn sc-btn-ghost sc-btn-icon"
                            aria-label={`Delete bracket ${idx + 1}`}
                            data-testid={`bracket-delete-${idx}`}
                            title="Delete bracket"
                            onClick={() =>
                              s.updatePlot(
                                plot.id,
                                (p) => ({
                                  ...p,
                                  brackets: p.brackets.filter((b) => b.id !== br.id),
                                }),
                                'Deleted significance bracket',
                              )
                            }
                          >
                            <Icon name="trash" size={12} />
                          </button>
                        </div>

                        {seriesEntries.length >= 2 && !br.comparisonId && (
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                            <select
                              className="sc-select"
                              aria-label={`Bracket ${idx + 1} group A`}
                              value={br.groupAId}
                              onChange={(e) => {
                                const nextA = e.target.value;
                                s.updatePlot(plot.id, (p) => ({
                                  ...p,
                                  brackets: p.brackets.map((b) =>
                                    b.id === br.id
                                      ? {
                                          ...b,
                                          groupAId: nextA,
                                          groupBId: nextA === b.groupBId ? b.groupAId : b.groupBId,
                                        }
                                      : b,
                                  ),
                                }));
                              }}
                              style={{ height: 22, fontSize: 10.5 }}
                            >
                              {seriesEntries.map((se) => (
                                <option key={se.id} value={se.id}>
                                  {se.name}
                                </option>
                              ))}
                            </select>
                            <select
                              className="sc-select"
                              aria-label={`Bracket ${idx + 1} group B`}
                              value={br.groupBId}
                              onChange={(e) => {
                                const nextB = e.target.value;
                                s.updatePlot(plot.id, (p) => ({
                                  ...p,
                                  brackets: p.brackets.map((b) =>
                                    b.id === br.id
                                      ? {
                                          ...b,
                                          groupAId: nextB === b.groupAId ? b.groupBId : b.groupAId,
                                          groupBId: nextB,
                                        }
                                      : b,
                                  ),
                                }));
                              }}
                              style={{ height: 22, fontSize: 10.5 }}
                            >
                              {seriesEntries.map((se) => (
                                <option key={se.id} value={se.id}>
                                  {se.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}

                        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 4 }}>
                          <select
                            className="sc-select"
                            aria-label={`Bracket ${idx + 1} label mode`}
                            value={br.labelMode}
                            onChange={(e) => {
                              const nextMode = e.target.value as 'exact_p' | 'stars' | 'both' | 'custom';
                              s.updatePlot(plot.id, (p) => ({
                                ...p,
                                brackets: p.brackets.map((b) =>
                                  b.id === br.id
                                    ? {
                                        ...b,
                                        labelMode: nextMode,
                                        customLabel:
                                          nextMode === 'custom' ? (b.customLabel ?? 'ns') : b.customLabel,
                                      }
                                    : b,
                                ),
                              }));
                            }}
                            style={{ height: 22, fontSize: 10.5 }}
                          >
                            <option value="exact_p">p = …</option>
                            <option value="stars">∗ ∗ ∗</option>
                            <option value="both">Both</option>
                            <option value="custom">Custom</option>
                          </select>
                          {br.labelMode === 'custom' ? (
                            <input
                              type="text"
                              className="sc-input"
                              aria-label={`Bracket ${idx + 1} custom label`}
                              data-testid={`bracket-custom-label-${idx}`}
                              placeholder="ns, *, p=…"
                              value={br.customLabel ?? ''}
                              onChange={(e) =>
                                s.updatePlot(plot.id, (p) => ({
                                  ...p,
                                  brackets: p.brackets.map((b) =>
                                    b.id === br.id ? { ...b, customLabel: e.target.value } : b,
                                  ),
                                }))
                              }
                              style={{ height: 22, fontSize: 11, padding: '0 5px' }}
                            />
                          ) : (
                            <input
                              type="number"
                              step="0.001"
                              min="0"
                              max="1"
                              className="sc-input sc-mono"
                              aria-label={`Bracket ${idx + 1} p-value`}
                              placeholder="p-value"
                              readOnly={isLive}
                              title={
                                isLive
                                  ? 'From the current test. Choose Custom to write your own label.'
                                  : undefined
                              }
                              value={
                                liveP === undefined
                                  ? (br.pValue ?? '')
                                  : Number.isFinite(liveP)
                                    ? Number(liveP.toPrecision(3))
                                    : ''
                              }
                              onChange={(e) => {
                                const val = e.target.value === '' ? undefined : Number(e.target.value);
                                s.updatePlot(plot.id, (p) => ({
                                  ...p,
                                  brackets: p.brackets.map((b) =>
                                    b.id === br.id
                                      ? {
                                          ...b,
                                          pValue:
                                            val !== undefined && Number.isFinite(val)
                                              ? Math.max(0, Math.min(1, val))
                                              : undefined,
                                        }
                                      : b,
                                  ),
                                }));
                              }}
                              style={{ height: 22, fontSize: 11, padding: '0 5px' }}
                            />
                          )}
                        </div>
                        {isUnlinked && (
                          <div
                            data-testid={`bracket-unlinked-${idx}`}
                            style={{ fontSize: 10.5, color: 'var(--amber)' }}
                          >
                            Not linked to a current test. Any p-value here is fixed.
                          </div>
                        )}
                        {br.labelMode === 'custom' && (
                          <div className="sc-row" style={{ gap: 3, flexWrap: 'wrap' }}>
                            {(['*', '**', '***', '****', 'ns'] as const).map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                className={`sc-btn sc-btn-sm ${
                                  br.customLabel === preset ? 'sc-btn-active' : 'sc-btn-ghost'
                                }`}
                                style={{
                                  height: 18,
                                  minHeight: 18,
                                  padding: '0 5px',
                                  fontSize: 10,
                                  border: '1px solid var(--line)',
                                }}
                                onClick={() =>
                                  s.updatePlot(plot.id, (p) => ({
                                    ...p,
                                    brackets: p.brackets.map((b) =>
                                      b.id === br.id ? { ...b, customLabel: preset } : b,
                                    ),
                                  }))
                                }
                              >
                                {preset}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    className="sc-btn sc-btn-sm"
                    onClick={() =>
                      s.updatePlot(
                        plot.id,
                        (p) => ({
                          ...p,
                          brackets: p.brackets.map((b) => ({
                            ...b,
                            yMmOffset: undefined,
                            xShiftMm: undefined,
                          })),
                        }),
                        'Reset bracket drag positions',
                      )
                    }
                  >
                    Reset Auto-Stack Positions
                  </button>
                </div>
              )}
            </CollapsibleSection>

            {/* 5. Legend */}
            <CollapsibleSection
              id="legend"
              title="Legend"
              badge={plot.legend.visible ? plot.legend.position.replace('_', ' ') : 'Hidden'}
              open={isOpen('legend')}
              highlighted={s.focusedInspectorSection === 'legend'}
              onToggle={() => toggle('legend')}
            >
              <div className="sc-row" style={{ gap: 14 }}>
                <label className="sc-row" style={{ gap: 5, fontSize: 12, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={plot.legend.visible}
                    onChange={(e) =>
                      s.updatePlot(plot.id, (p) => ({
                        ...p,
                        legend: { ...p.legend, visible: e.target.checked },
                      }))
                    }
                  />
                  <span>Visible</span>
                </label>

                <label className="sc-row" style={{ gap: 5, fontSize: 12, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(plot.legend.frame)}
                    onChange={(e) =>
                      s.updatePlot(plot.id, (p) => ({
                        ...p,
                        legend: { ...p.legend, frame: e.target.checked },
                      }))
                    }
                  />
                  <span>Frame</span>
                </label>
              </div>

              <div className="sc-field-row-2">
                <span className="sc-field-label">Anchor</span>
                <select
                  className="sc-select"
                  aria-label="Legend anchor"
                  value={plot.legend.position}
                  onChange={(e) =>
                    s.updatePlot(plot.id, (p) => ({
                      ...p,
                      legend: {
                        ...p.legend,
                        position: e.target.value as LegendSpec['position'],
                        offsetMm: e.target.value === 'custom' ? p.legend.offsetMm : undefined,
                      },
                    }))
                  }
                >
                  <option value="top_right">Top Right</option>
                  <option value="top_left">Top Left</option>
                  <option value="bottom_right">Bottom Right</option>
                  <option value="bottom_left">Bottom Left</option>
                  <option value="outside_right">Outside Right</option>
                  <option value="outside_top">Outside Top</option>
                  <option value="custom">Custom (Dragged)</option>
                </select>
              </div>

              <SubAccordion
                title="Exact Position & Font"
                badge={plot.legend.offsetMm ? 'mm' : undefined}
                testId="legend-advanced"
              >
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                    gap: 6,
                  }}
                >
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: 10, color: 'var(--mute)' }}>X (mm)</span>
                    <input
                      type="number"
                      step="0.5"
                      className="sc-input"
                      aria-label="Legend X mm"
                      placeholder="Auto"
                      value={plot.legend.offsetMm?.x ?? ''}
                      onChange={(e) => {
                        const x = Number(e.target.value);
                        s.updatePlot(plot.id, (p) => ({
                          ...p,
                          legend: {
                            ...p.legend,
                            position: 'custom',
                            offsetMm: { x: Number.isFinite(x) ? x : 12, y: p.legend.offsetMm?.y ?? 10 },
                          },
                        }));
                      }}
                      style={{ width: '100%', textAlign: 'right' }}
                    />
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: 10, color: 'var(--mute)' }}>Y (mm)</span>
                    <input
                      type="number"
                      step="0.5"
                      className="sc-input"
                      aria-label="Legend Y mm"
                      placeholder="Auto"
                      value={plot.legend.offsetMm?.y ?? ''}
                      onChange={(e) => {
                        const y = Number(e.target.value);
                        s.updatePlot(plot.id, (p) => ({
                          ...p,
                          legend: {
                            ...p.legend,
                            position: 'custom',
                            offsetMm: { x: p.legend.offsetMm?.x ?? 12, y: Number.isFinite(y) ? y : 10 },
                          },
                        }));
                      }}
                      style={{ width: '100%', textAlign: 'right' }}
                    />
                  </label>
                </div>

                <div className="sc-field-row">
                  <span className="sc-field-label">Font Size</span>
                  <input
                    type="number"
                    step="0.5"
                    min="4.5"
                    max="14"
                    className="sc-input"
                    aria-label="Legend font size"
                    placeholder="Auto"
                    value={plot.legend.fontSizePt ?? ''}
                    onChange={(e) => {
                      const parsed = parsePositivePt(e.target.value, 4.5, 14);
                      if (parsed === null) return;
                      s.updatePlot(plot.id, (p) => ({
                        ...p,
                        legend: {
                          ...p.legend,
                          fontSizePt: parsed,
                        },
                      }));
                    }}
                  />
                  <span className="sc-field-unit">pt</span>
                </div>
              </SubAccordion>
            </CollapsibleSection>

            {/* 6. Title & Annotations */}
            <CollapsibleSection
              id="title"
              title="Annotations & Layers"
              badge={`${plot.annotations.length + plot.referenceLines.length + plot.insets.length}`}
              open={isOpen('title') || isOpen('annotations')}
              highlighted={
                s.focusedInspectorSection === 'title' || s.focusedInspectorSection === 'annotations'
              }
              onToggle={() => toggle('title')}
            >
              <div className="sc-field-row-2" style={{ alignItems: 'start' }}>
                <span className="sc-field-label" style={{ paddingTop: 5 }}>
                  Title
                </span>
                <RichTextInput
                  value={plot.title ?? ''}
                  onChange={(title) => s.updatePlot(plot.id, (p) => ({ ...p, title }))}
                  testPrefix="ann-plot-title"
                  ariaLabel="Plot title"
                  placeholder="Optional title"
                />
              </div>

              {plot.annotations.length === 0 &&
                plot.referenceLines.length === 0 &&
                plot.insets.length === 0 && (
                  <div className="sc-section-muted" style={{ fontSize: 11, color: 'var(--mute)' }}>
                    Use the canvas bar to add text callouts, reference lines, or zoom insets.
                  </div>
                )}

              {plot.annotations.map((ann, annIdx) => (
                <div key={ann.id} className="sc-row" style={{ gap: 4, alignItems: 'flex-start' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <RichTextInput
                      value={ann.text}
                      onChange={(text) =>
                        s.updatePlot(plot.id, (p) => ({
                          ...p,
                          annotations: p.annotations.map((a) =>
                            a.id === ann.id ? { ...a, text } : a,
                          ),
                        }))
                      }
                      testPrefix={`annotation-${annIdx}`}
                      ariaLabel="Annotation text"
                    />
                  </div>
                  <button
                    type="button"
                    className="sc-btn sc-btn-ghost sc-btn-icon"
                    aria-label="Delete annotation"
                    style={{ marginTop: 2 }}
                    onClick={() =>
                      s.updatePlot(plot.id, (p) => ({
                        ...p,
                        annotations: p.annotations.filter((a) => a.id !== ann.id),
                      }))
                    }
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>
              ))}

              {plot.referenceLines.map((rl) => (
                <div key={rl.id} className="sc-spread" style={{ fontSize: 12 }}>
                  <span>
                    Ref ({rl.axis.toUpperCase()} = {rl.value})
                  </span>
                  <button
                    type="button"
                    className="sc-btn sc-btn-ghost sc-btn-icon"
                    aria-label="Delete reference line"
                    onClick={() =>
                      s.updatePlot(plot.id, (p) => ({
                        ...p,
                        referenceLines: p.referenceLines.filter((r) => r.id !== rl.id),
                      }))
                    }
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>
              ))}

              {plot.insets.map((ins) => (
                <div key={ins.id} className="sc-spread" style={{ fontSize: 12 }}>
                  <span>
                    Inset ({ins.boxMm.width}×{ins.boxMm.height} mm)
                  </span>
                  <button
                    type="button"
                    className="sc-btn sc-btn-ghost sc-btn-icon"
                    aria-label="Delete inset zoom"
                    onClick={() =>
                      s.updatePlot(plot.id, (p) => ({
                        ...p,
                        insets: p.insets.filter((x) => x.id !== ins.id),
                      }))
                    }
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>
              ))}
            </CollapsibleSection>
          </div>
        )}

        {activeTab === 'axes_fit' && (
          <div key="tab-axes-fit" className="sc-view-enter">
            <CollapsibleSection
              id="x_axis"
              title="X Axis"
              badge={plot.xAxis.scale}
              open={isOpen('x_axis')}
              highlighted={s.focusedInspectorSection === 'x_axis'}
              onToggle={() => toggle('x_axis')}
            >
              <AxisEditor
                axis={plot.xAxis}
                axisKey="x"
                onChange={(xAxis) => s.updatePlot(plot.id, (p) => ({ ...p, xAxis }))}
              />
            </CollapsibleSection>

            <CollapsibleSection
              id="y_axis"
              title="Y Axis"
              badge={plot.yAxis.scale}
              open={isOpen('y_axis')}
              highlighted={s.focusedInspectorSection === 'y_axis'}
              onToggle={() => toggle('y_axis')}
            >
              <AxisEditor
                axis={plot.yAxis}
                axisKey="y"
                onChange={(yAxis) => s.updatePlot(plot.id, (p) => ({ ...p, yAxis }))}
              />
            </CollapsibleSection>

            {linkedNlAnalysis && linkedNlAnalysis.spec.kind === 'nonlinear_regression' ? (
              <CollapsibleSection
                id="curve"
                title="Curve Fit"
                badge={getEquation(linkedNlAnalysis.spec.equationId)?.id ?? linkedNlAnalysis.spec.equationId}
                open={isOpen('curve')}
                highlighted={s.focusedInspectorSection === 'curve'}
                onToggle={() => toggle('curve')}
              >
                <div className="sc-field-row-2">
                  <span className="sc-field-label">Equation</span>
                  <select
                    className="sc-select"
                    aria-label="Curve equation"
                    value={
                      getEquation(linkedNlAnalysis.spec.equationId)?.id ??
                      linkedNlAnalysis.spec.equationId
                    }
                    onChange={(e) => {
                      const schemaEqId = toSchemaEquationId(e.target.value);
                      s.updateAnalysis(
                        linkedNlAnalysis.id,
                        (a) =>
                          a.spec.kind === 'nonlinear_regression'
                            ? {
                                ...a,
                                spec: {
                                  ...a.spec,
                                  equationId: schemaEqId,
                                },
                              }
                            : a,
                        `Switched curve equation to ${schemaEqId}`,
                      );
                    }}
                  >
                    {equations.map((eq) => (
                      <option key={eq.id} value={eq.id}>
                        {eq.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sc-field-row-2">
                  <span className="sc-field-label">95% CI</span>
                  <div
                    className="sc-subtabs full"
                    role="radiogroup"
                    aria-label="Confidence interval method"
                    style={{ padding: 2 }}
                  >
                    {(
                      [
                        { id: 'profile_likelihood', label: 'Profile-Lik' },
                        { id: 'asymptotic', label: 'Asymptotic' },
                      ] as const
                    ).map((opt) => {
                      const cur =
                        linkedNlAnalysis.spec.kind === 'nonlinear_regression'
                          ? (linkedNlAnalysis.spec.ciMethod ?? 'profile_likelihood')
                          : 'profile_likelihood';
                      const active = cur === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`sc-subtab ${active ? 'active' : ''}`}
                          onClick={() =>
                            s.updateAnalysis(linkedNlAnalysis.id, (a) =>
                              a.spec.kind === 'nonlinear_regression'
                                ? { ...a, spec: { ...a.spec, ciMethod: opt.id } }
                                : a,
                            )
                          }
                          style={{ minHeight: 22, padding: '0 4px', fontSize: 11 }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Power-user Parameter Constraints dynamically driven from active equation */}
                <SubAccordion
                  title="Parameter Constraints"
                  badge={activeConstraintCount > 0 ? `${activeConstraintCount} active` : undefined}
                  testId="curve-constraints-advanced"
                >
                  {constraintParamNames.map((paramName) => {
                    const c =
                      linkedNlAnalysis.spec.kind === 'nonlinear_regression'
                        ? linkedNlAnalysis.spec.constraints?.[paramName]
                        : undefined;
                    const mode: ParameterConstraintMode = c?.mode ?? 'free';
                    const nlRes = s.snapshot.results[linkedNlAnalysis.id];
                    const fittedVal =
                      nlRes?.kind === 'nonlinear_regression'
                        ? nlRes.fits[0]?.parameters.find((fp) => fp.name === paramName)?.value
                        : undefined;
                    return (
                      <div key={paramName} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div className="sc-field-row">
                          <span className="sc-field-label sc-mono" title={paramName}>
                            {paramName}
                          </span>
                          <select
                            className="sc-select"
                            aria-label={`${paramName} constraint mode`}
                            value={mode}
                            onChange={(e) => {
                              const nextMode = e.target.value as ParameterConstraintMode;
                              s.updateAnalysis(linkedNlAnalysis.id, (a) => {
                                if (a.spec.kind !== 'nonlinear_regression') return a;
                                const defaultFixed =
                                  fittedVal !== undefined && Number.isFinite(fittedVal)
                                    ? Number(fittedVal.toPrecision(4))
                                    : paramName === 'Top'
                                      ? 100
                                      : paramName === 'HillSlope'
                                        ? -1
                                        : 0;
                                return {
                                  ...a,
                                  spec: {
                                    ...a.spec,
                                    constraints: {
                                      ...(a.spec.constraints ?? {}),
                                      [paramName]:
                                        nextMode === 'fixed'
                                          ? { mode: 'fixed', value: c?.value ?? defaultFixed }
                                          : nextMode === 'bounded'
                                            ? { mode: 'bounded', min: c?.min, max: c?.max }
                                            : { mode: nextMode },
                                    },
                                  },
                                };
                              });
                            }}
                          >
                            <option value="free">Free</option>
                            <option value="fixed">Fixed</option>
                            <option value="bounded">Bounded</option>
                            <option value="shared">Shared</option>
                          </select>
                          {mode === 'fixed' ? (
                            <input
                              type="number"
                              step="any"
                              className="sc-input"
                              aria-label={`${paramName} fixed value`}
                              value={c?.value ?? 0}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                s.updateAnalysis(linkedNlAnalysis.id, (a) => {
                                  if (a.spec.kind !== 'nonlinear_regression') return a;
                                  return {
                                    ...a,
                                    spec: {
                                      ...a.spec,
                                      constraints: {
                                        ...(a.spec.constraints ?? {}),
                                        [paramName]: { mode: 'fixed', value: Number.isFinite(val) ? val : 0 },
                                      },
                                    },
                                  };
                                });
                              }}
                              style={{ padding: '0 4px', width: '100%' }}
                            />
                          ) : (
                            <span className="sc-field-unit" />
                          )}
                        </div>
                        {mode === 'bounded' && (
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                              gap: 5,
                              paddingLeft: 4,
                            }}
                          >
                            <input
                              type="number"
                              step="any"
                              className="sc-input sc-mono"
                              aria-label={`${paramName} lower bound`}
                              placeholder="Min (−∞)"
                              value={c?.min ?? ''}
                              onChange={(e) => {
                                const raw = e.target.value;
                                const parsed = raw === '' ? undefined : Number(raw);
                                s.updateAnalysis(linkedNlAnalysis.id, (a) => {
                                  if (a.spec.kind !== 'nonlinear_regression') return a;
                                  const prev = a.spec.constraints?.[paramName];
                                  return {
                                    ...a,
                                    spec: {
                                      ...a.spec,
                                      constraints: {
                                        ...(a.spec.constraints ?? {}),
                                        [paramName]: {
                                          mode: 'bounded',
                                          min:
                                            parsed !== undefined && Number.isFinite(parsed)
                                              ? parsed
                                              : undefined,
                                          max: prev?.max,
                                        },
                                      },
                                    },
                                  };
                                });
                              }}
                              style={{ height: 22, fontSize: 11, padding: '0 5px' }}
                            />
                            <input
                              type="number"
                              step="any"
                              className="sc-input sc-mono"
                              aria-label={`${paramName} upper bound`}
                              placeholder="Max (+∞)"
                              value={c?.max ?? ''}
                              onChange={(e) => {
                                const raw = e.target.value;
                                const parsed = raw === '' ? undefined : Number(raw);
                                s.updateAnalysis(linkedNlAnalysis.id, (a) => {
                                  if (a.spec.kind !== 'nonlinear_regression') return a;
                                  const prev = a.spec.constraints?.[paramName];
                                  return {
                                    ...a,
                                    spec: {
                                      ...a.spec,
                                      constraints: {
                                        ...(a.spec.constraints ?? {}),
                                        [paramName]: {
                                          mode: 'bounded',
                                          min: prev?.min,
                                          max:
                                            parsed !== undefined && Number.isFinite(parsed)
                                              ? parsed
                                              : undefined,
                                        },
                                      },
                                    },
                                  };
                                });
                              }}
                              style={{ height: 22, fontSize: 11, padding: '0 5px' }}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </SubAccordion>
              </CollapsibleSection>
            ) : (
              <div
                style={{
                  margin: '12px',
                  padding: '10px 12px',
                  borderRadius: 'var(--radius)',
                  border: '1px dashed var(--edge)',
                  background: 'var(--elev)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <span className="sc-section-muted" style={{ fontSize: 11, color: 'var(--mute)' }}>
                  No curve fit linked
                </span>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  onClick={() => s.setActiveModal('analyze')}
                >
                  Run Fit…
                </button>
              </div>
            )}
          </div>
        )}

        {activeTab === 'export' && (
          <div key="tab-export" className="sc-view-enter">
            <CollapsibleSection
            id="export"
            title="Dimensions & Export"
            badge={`${plot.widthMm}×${plot.heightMm}mm`}
            open={isOpen('export')}
            highlighted={s.focusedInspectorSection === 'export'}
            onToggle={() => toggle('export')}
          >
            {/* Quick 1-click Journal Preset Chips */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: 5,
              }}
            >
              {QUICK_JOURNAL_PRESETS.map((qp) => {
                const active = plot.journalPreset === qp.id;
                const pr = JOURNAL_PRESETS[qp.id];
                return (
                  <button
                    key={qp.id}
                    type="button"
                    className={`sc-btn sc-btn-sm ${active ? 'sc-btn-active' : ''}`}
                    style={{ justifyContent: 'space-between', padding: '0 7px' }}
                    onClick={() =>
                      s.updatePlot(
                        plot.id,
                        (p) => ({
                          ...p,
                          journalPreset: qp.id,
                          widthMm: pr.widthMm,
                          heightMm: pr.defaultHeightMm,
                        }),
                        `Sized to ${pr.label}`,
                      )
                    }
                  >
                    <span>{qp.label}</span>
                    <span className="sc-mono" style={{ fontSize: 10, opacity: 0.72 }}>
                      {qp.mm}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="sc-field-row-2">
              <span className="sc-field-label">All Presets</span>
              <select
                className="sc-select"
                aria-label="Journal preset"
                value={plot.journalPreset ?? 'nature-1col'}
                onChange={(e) => {
                  const id = e.target.value as JournalPresetId;
                  const pr = JOURNAL_PRESETS[id];
                  s.updatePlot(plot.id, (p) => ({
                    ...p,
                    journalPreset: id,
                    widthMm: pr.widthMm,
                    heightMm: pr.defaultHeightMm,
                  }));
                }}
              >
                {Object.values(JOURNAL_PRESETS).map((pr) => (
                  <option key={pr.id} value={pr.id}>
                    {pr.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Compact 2-up Width × Height */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                gap: 6,
              }}
            >
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                <span style={{ fontSize: 11, color: 'var(--mute)' }}>Width (mm)</span>
                <input
                  type="number"
                  className="sc-input"
                  aria-label="Plot width mm"
                  value={plot.widthMm}
                  onChange={(e) =>
                    s.updatePlot(plot.id, (p) => ({
                      ...p,
                      journalPreset: 'custom',
                      widthMm: Math.max(35, Math.min(280, Number(e.target.value) || 89)),
                    }))
                  }
                  style={{ width: '100%', textAlign: 'right' }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                <span style={{ fontSize: 11, color: 'var(--mute)' }}>Height (mm)</span>
                <input
                  type="number"
                  className="sc-input"
                  aria-label="Plot height mm"
                  value={plot.heightMm}
                  onChange={(e) =>
                    s.updatePlot(plot.id, (p) => ({
                      ...p,
                      journalPreset: 'custom',
                      heightMm: Math.max(30, Math.min(260, Number(e.target.value) || 65)),
                    }))
                  }
                  style={{ width: '100%', textAlign: 'right' }}
                />
              </label>
            </div>

            {/* Power-user Typography & Stroke overrides */}
            <SubAccordion title="Typography & Stroke" testId="export-typography-advanced">
              <div className="sc-field-row">
                <span className="sc-field-label">Base Font</span>
                <input
                  type="number"
                  step="0.5"
                  min="5"
                  max="14"
                  className="sc-input"
                  aria-label="Plot base font size pt"
                  placeholder="7"
                  value={plot.fontSizePt ?? ''}
                  onChange={(e) => {
                    const parsed = parsePositivePt(e.target.value, 5, 14);
                    if (parsed === null) return;
                    s.updatePlot(plot.id, (p) => ({ ...p, fontSizePt: parsed }));
                  }}
                />
                <span className="sc-field-unit">pt</span>
              </div>

              <div className="sc-field-row">
                <span className="sc-field-label">Stroke Width</span>
                <input
                  type="number"
                  step="0.25"
                  min="0.25"
                  max="4"
                  className="sc-input"
                  aria-label="Series stroke width pt"
                  placeholder="Auto"
                  value={primarySeriesOverride?.lineWidthPt ?? ''}
                  onChange={(e) =>
                    updatePrimarySeriesStyle({
                      lineWidthPt: e.target.value === '' ? undefined : Number(e.target.value),
                    })
                  }
                />
                <span className="sc-field-unit">pt</span>
              </div>

              <div className="sc-field-row">
                <span className="sc-field-label">Marker Size</span>
                <input
                  type="number"
                  step="0.5"
                  min="1.5"
                  max="10"
                  className="sc-input"
                  aria-label="Series marker size pt"
                  placeholder="Auto"
                  value={primarySeriesOverride?.symbolSizePt ?? ''}
                  onChange={(e) =>
                    updatePrimarySeriesStyle({
                      symbolSizePt: e.target.value === '' ? undefined : Number(e.target.value),
                    })
                  }
                />
                <span className="sc-field-unit">pt</span>
              </div>
            </SubAccordion>

            {/* Primary Vector & Raster Downloads */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
              <button
                type="button"
                className="sc-btn sc-btn-primary"
                data-testid="export-svg"
                style={{ width: '100%', height: 30 }}
                title="Download layered publication-ready vector SVG for Illustrator or Inkscape"
                onClick={() => handleExport('svg')}
              >
                <Icon name="download" size={13} />
                <span>Export SVG</span>
              </button>

              <div className="sc-rep-grid">
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  data-testid="export-pdf"
                  title="Download vector PDF at exact millimeter journal dimensions"
                  onClick={() => handleExport('pdf')}
                >
                  Export PDF
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  data-testid="export-eps"
                  title="Download print-ready vector EPS for journal production"
                  onClick={() => handleExport('eps')}
                >
                  Export EPS
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  data-testid="export-png300"
                  title="Download 300 DPI PNG raster image for manuscripts and slides"
                  onClick={() => handleExport('png300')}
                >
                  PNG 300 DPI
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  data-testid="export-png600"
                  title="Download ultra-crisp 600 DPI PNG for print submission"
                  onClick={() => handleExport('png600')}
                >
                  PNG 600 DPI
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  data-testid="export-png1200"
                  style={{ gridColumn: '1 / -1' }}
                  title="Download ultra-high-resolution 1200 DPI PNG (uses crisp built-in stroke font; use SVG/PDF for exact custom font faces)"
                  onClick={() => handleExport('png1200')}
                >
                  PNG 1200 DPI
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  data-testid="export-tiff600"
                  title="Download lossless 600 DPI TIFF (Deflate; built-in stroke font)"
                  onClick={() => handleExport('tiff600')}
                >
                  600 DPI TIFF
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  data-testid="export-tiff1200"
                  title="Download lossless 1200 DPI TIFF (Deflate; built-in stroke font; use SVG/PDF for exact custom font faces)"
                  onClick={() => handleExport('tiff1200')}
                >
                  1200 DPI TIFF
                </button>
              </div>
            </div>

            <div
              className="sc-rep-grid"
              style={{ marginTop: 4, paddingTop: 8, borderTop: '1px solid var(--line)' }}
            >
              <button
                type="button"
                className="sc-btn sc-btn-sm"
                title="Open live reproducible R, Python, CLI, and ZIP Code Studio"
                onClick={() => s.setActiveModal('code-eject')}
              >
                <Icon name="code" size={12} />
                <span>R / Python</span>
              </button>
              <button
                type="button"
                className="sc-btn sc-btn-sm"
                title="Copy manuscript-ready Methods paragraph with exact tests and exclusions"
                onClick={() => s.setActiveModal('methods')}
              >
                <Icon name="file-text" size={12} />
                <span>Methods</span>
              </button>
            </div>
          </CollapsibleSection>
          </div>
        )}
      </div>
    </>
  );
}

function LayoutInspector({ layout }: { layout: LayoutSpec }) {
  const s = useStudio();
  const selPanel =
    s.selectedElement?.kind === 'panel'
      ? layout.panels.find((p) => p.id === s.selectedElement?.id)
      : layout.panels[0];

  const exportLayout = (fmt: SceneExportFormat) => {
    const doc = buildResolvedLayoutScene(layout, s.workspace, s.snapshot, s.resolvedTables, {
      mode: 'export',
    });
    downloadSceneExport(doc, layout.name, fmt, {
      workspace: s.workspace,
      snapshot: s.snapshot,
      snapshotFresh: s.snapshotFresh,
    });
    s.notify(`Exported Multi-Panel ${fmt.toUpperCase()}`);
  };

  return (
    <div className="sc-inspector-scroll">
      <CollapsibleSection
        id="layout"
        title="Artboard Geometry"
        badge={`${layout.widthMm}×${layout.heightMm}mm`}
        open={Boolean(s.inspectorOpenMap['layout:layout'])}
        onToggle={() => s.toggleInspectorSection('layout:layout')}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
            gap: 6,
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
            <span style={{ fontSize: 11, color: 'var(--mute)' }}>Width (mm)</span>
            <input
              type="number"
              className="sc-input"
              aria-label="Artboard width mm"
              value={layout.widthMm}
              onChange={(e) =>
                s.updateLayout(layout.id, (l) => ({
                  ...l,
                  widthMm: Math.max(50, Math.min(300, Number(e.target.value) || 183)),
                }))
              }
              style={{ width: '100%', textAlign: 'right' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
            <span style={{ fontSize: 11, color: 'var(--mute)' }}>Height (mm)</span>
            <input
              type="number"
              className="sc-input"
              aria-label="Artboard height mm"
              value={layout.heightMm}
              onChange={(e) =>
                s.updateLayout(layout.id, (l) => ({
                  ...l,
                  heightMm: Math.max(40, Math.min(280, Number(e.target.value) || 120)),
                }))
              }
              style={{ width: '100%', textAlign: 'right' }}
            />
          </label>
        </div>

        <div className="sc-field-row">
          <span className="sc-field-label">Badge Size</span>
          <input
            type="number"
            className="sc-input"
            aria-label="Panel badge font size pt"
            value={layout.panelLabelFontSizePt}
            onChange={(e) =>
              s.updateLayout(layout.id, (l) => ({
                ...l,
                panelLabelFontSizePt: Math.max(6, Math.min(18, Number(e.target.value) || 8)),
              }))
            }
          />
          <span className="sc-field-unit">pt</span>
        </div>

        {selPanel && (
          <div
            style={{
              marginTop: 4,
              paddingTop: 8,
              borderTop: '1px solid var(--line)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div className="sc-spread">
              <strong style={{ fontSize: 12, color: 'var(--ink)' }}>
                Panel {selPanel.label ?? formatPanelTag(layout.panels.indexOf(selPanel), layout.panelLabelStyle)}
              </strong>
              <button
                type="button"
                className="sc-btn sc-btn-ghost sc-btn-icon"
                aria-label="Remove panel"
                onClick={() =>
                  s.updateLayout(layout.id, (l) => ({
                    ...l,
                    panels: l.panels.filter((p) => p.id !== selPanel.id),
                  }))
                }
              >
                <Icon name="trash" size={13} />
              </button>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: 6,
              }}
            >
              {(
                [
                  { field: 'xMm', label: 'X (mm)' },
                  { field: 'yMm', label: 'Y (mm)' },
                  { field: 'widthMm', label: 'W (mm)' },
                  { field: 'heightMm', label: 'H (mm)' },
                ] as const
              ).map(({ field, label }) => (
                <label
                  key={field}
                  style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}
                >
                  <span style={{ fontSize: 10, color: 'var(--mute)' }}>{label}</span>
                  <input
                    type="number"
                    step="0.5"
                    className="sc-input"
                    aria-label={`Selected panel ${label}`}
                    value={selPanel[field]}
                    onChange={(e) =>
                      s.updateLayout(layout.id, (l) => ({
                        ...l,
                        panels: l.panels.map((p) =>
                          p.id === selPanel.id ? { ...p, [field]: Number(e.target.value) || 0 } : p,
                        ),
                      }))
                    }
                    style={{ width: '100%', textAlign: 'right' }}
                  />
                </label>
              ))}
            </div>
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection
        id="layout-export"
        title="Export Multi-Panel"
        open={Boolean(s.inspectorOpenMap['layout:export'])}
        onToggle={() => s.toggleInspectorSection('layout:export')}
      >
        <button
          type="button"
          className="sc-btn sc-btn-primary"
          data-testid="export-svg"
          style={{ width: '100%', height: 30 }}
          onClick={() => exportLayout('svg')}
        >
          <Icon name="download" size={13} />
          <span>Export SVG</span>
        </button>
        <div className="sc-rep-grid">
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            data-testid="export-pdf"
            onClick={() => exportLayout('pdf')}
          >
            PDF
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            data-testid="export-eps"
            onClick={() => exportLayout('eps')}
          >
            EPS
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            data-testid="export-png300"
            onClick={() => exportLayout('png300')}
          >
            PNG 300
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            data-testid="export-png600"
            onClick={() => exportLayout('png600')}
          >
            PNG 600
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            data-testid="export-png1200"
            style={{ gridColumn: '1 / -1' }}
            title="Download ultra-high-resolution 1200 DPI multi-panel PNG for journal line art"
            onClick={() => exportLayout('png1200')}
          >
            PNG 1200 DPI
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            data-testid="export-tiff600"
            title="Download lossless 600 DPI TIFF (Deflate) for Nature/Cell/Science production"
            onClick={() => exportLayout('tiff600')}
          >
            600 DPI TIFF
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            data-testid="export-tiff1200"
            title="Download lossless 1200 DPI TIFF (Deflate) for journal line-art production"
            onClick={() => exportLayout('tiff1200')}
          >
            1200 DPI TIFF
          </button>
        </div>
      </CollapsibleSection>
    </div>
  );
}

function TableInspector({ table }: { table: DataTable }) {
  const s = useStudio();
  return (
    <div className="sc-inspector-scroll">
      <CollapsibleSection
        id="table_meta"
        title="Table Properties"
        badge={table.kind}
        open={Boolean(s.inspectorOpenMap['table:table_meta'])}
        onToggle={() => s.toggleInspectorSection('table:table_meta')}
      >
        <div className="sc-field-row-2">
          <span className="sc-field-label">Name</span>
          <input
            className="sc-input"
            aria-label="Table name"
            value={table.name}
            onChange={(e) => s.updateTable(table.id, (t) => ({ ...t, name: e.target.value }))}
          />
        </div>

        {table.kind === 'xy' && (
          <>
            <div className="sc-field-row-2">
              <span className="sc-field-label">X Title</span>
              <input
                className="sc-input"
                aria-label="X column title"
                data-testid="table-meta-x-title"
                placeholder="e.g. Concentration, Time"
                value={table.xTitle ?? ''}
                onChange={(e) => s.updateTableMetadata(table.id, { xTitle: e.target.value })}
              />
            </div>
            <div className="sc-field-row-2">
              <span className="sc-field-label">X Units</span>
              <input
                className="sc-input"
                aria-label="X column units"
                data-testid="table-meta-x-units"
                placeholder="e.g. M, nM, pg/mL, min"
                value={table.xUnits ?? ''}
                onChange={(e) => s.updateTableMetadata(table.id, { xUnits: e.target.value })}
              />
            </div>
          </>
        )}

        {(table.kind === 'xy' ||
          table.kind === 'column' ||
          table.kind === 'grouped' ||
          table.kind === 'nested') && (
          <>
            <div className="sc-field-row-2">
              <span className="sc-field-label">Y Title</span>
              <input
                className="sc-input"
                aria-label="Y response title"
                data-testid="table-meta-y-title"
                placeholder="e.g. Response, OD450"
                value={table.yTitle ?? ''}
                onChange={(e) => s.updateTableMetadata(table.id, { yTitle: e.target.value })}
              />
            </div>
            <div className="sc-field-row-2">
              <span className="sc-field-label">Y Units</span>
              <input
                className="sc-input"
                aria-label="Y response units"
                data-testid="table-meta-y-units"
                placeholder="e.g. %, RFU, pg/mL"
                value={table.yUnits ?? ''}
                onChange={(e) => s.updateTableMetadata(table.id, { yUnits: e.target.value })}
              />
            </div>
          </>
        )}

        {table.kind === 'survival' && (
          <>
            <div className="sc-field-row-2">
              <span className="sc-field-label">Time Title</span>
              <input
                className="sc-input"
                aria-label="Survival time title"
                data-testid="table-meta-time-title"
                placeholder="e.g. Survival Time"
                value={table.timeTitle ?? ''}
                onChange={(e) => s.updateTableMetadata(table.id, { timeTitle: e.target.value })}
              />
            </div>
            <div className="sc-field-row-2">
              <span className="sc-field-label">Time Units</span>
              <input
                className="sc-input"
                aria-label="Survival time units"
                data-testid="table-meta-time-units"
                placeholder="e.g. days, months"
                value={table.timeUnits ?? ''}
                onChange={(e) => s.updateTableMetadata(table.id, { timeUnits: e.target.value })}
              />
            </div>
          </>
        )}

        {table.kind === 'parts_of_whole' && (
          <>
            <div className="sc-field-row-2">
              <span className="sc-field-label">Value Title</span>
              <input
                className="sc-input"
                aria-label="Parts value title"
                data-testid="table-meta-value-title"
                placeholder="e.g. Cell Fraction"
                value={table.valueTitle ?? ''}
                onChange={(e) => s.updateTableMetadata(table.id, { valueTitle: e.target.value })}
              />
            </div>
            <div className="sc-field-row-2">
              <span className="sc-field-label">Value Units</span>
              <input
                className="sc-input"
                aria-label="Parts value units"
                data-testid="table-meta-value-units"
                placeholder="e.g. %, count"
                value={table.valueUnits ?? ''}
                onChange={(e) => s.updateTableMetadata(table.id, { valueUnits: e.target.value })}
              />
            </div>
          </>
        )}
        <div className="sc-rep-grid">
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            title="Prism .pzfx / .prism table import/export — save tables as .pzfx (v5–9 XML)"
            onClick={() => downloadWorkspaceExport(s.workspace, 'pzfx')}
          >
            Export .pzfx
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            title="Prism .pzfx / .prism table import/export — save tables as .prism (v10 archive)"
            onClick={() => downloadWorkspaceExport(s.workspace, 'prism')}
          >
            Export .prism
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            title="Export raw table sheets to Excel (.xlsx)"
            onClick={() => downloadWorkspaceExport(s.workspace, 'xlsx')}
          >
            Export .xlsx
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            title="Export canonical reproducible workspace (.sigcurve.json)"
            onClick={() => downloadWorkspaceExport(s.workspace, 'sigcurve')}
          >
            Export JSON
          </button>
        </div>
      </CollapsibleSection>

      <CollapsibleSection
        id="exclusions"
        title="Exclusions"
        badge={`${table.exclusions.filter((e) => e.active).length} active`}
        open={Boolean(s.inspectorOpenMap['table:exclusions'])}
        onToggle={() => s.toggleInspectorSection('table:exclusions')}
      >
        {table.exclusions.length === 0 ? (
          <div className="sc-section-muted" style={{ fontSize: 11, color: 'var(--mute)' }}>
            Right-click any cell to exclude non-destructively with a reason.
          </div>
        ) : (
          table.exclusions.map((ex) => (
            <div
              key={ex.id}
              style={{
                padding: '6px 8px',
                borderRadius: 'var(--radius)',
                border: '1px solid var(--edge)',
                background: ex.active ? 'var(--warning-bg)' : 'var(--elev)',
                fontSize: 11,
              }}
            >
              <div className="sc-spread">
                <strong className="sc-mono">
                  {ex.cellRef.columnId}[{ex.cellRef.subcolumnIndex}, R{ex.cellRef.rowIndex + 1}]
                </strong>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  onClick={() => s.toggleCellExclusion(table.id, ex.cellRef, ex.reason, ex.source)}
                >
                  {ex.active ? 'Restore' : 'Re-exclude'}
                </button>
              </div>
              <div style={{ marginTop: 3, color: 'var(--text)' }}>{ex.reason}</div>
            </div>
          ))
        )}
      </CollapsibleSection>
    </div>
  );
}

function AnalysisInspector({ analysis }: { analysis: AnalysisNode }) {
  const s = useStudio();
  const sourceTable =
    s.resolvedTables[analysis.sourceId] ??
    s.workspace.tables.find((t) => t.id === analysis.sourceId);
  const analyzableCols = listSelectableColumns(sourceTable, analysis.spec.kind);
  const supportsColumnIds = COLUMN_PICKER_ANALYSIS_KINDS.has(analysis.spec.kind);
  const lockedControlGroupId =
    analysis.spec.kind === 'one_way_anova' && analysis.spec.postHoc?.controlGroupId
      ? analysis.spec.postHoc.controlGroupId
      : undefined;

  const twoSampleSpec = analysis.spec.kind === 'two_sample_test' ? analysis.spec : null;
  const twoSampleGroups = listTwoSampleGroups(sourceTable);

  const selectedColumnIds = (() => {
    if (!supportsColumnIds || analyzableCols.length < 2) return null;
    const raw =
      'columnIds' in analysis.spec && Array.isArray(analysis.spec.columnIds)
        ? analysis.spec.columnIds
        : undefined;
    if (!raw || raw.length === 0) return analyzableCols.map((c) => c.id);
    const valid = raw.filter((id) => analyzableCols.some((c) => c.id === id));
    return valid.length > 0 ? valid : analyzableCols.map((c) => c.id);
  })();

  const minRequiredCols =
    analysis.spec.kind === 'one_way_anova' ||
    analysis.spec.kind === 'correlation' ||
    analysis.spec.kind === 'pca'
      ? 2
      : 1;

  const toggleAnalyzedColumn = (colId: string) => {
    if (!selectedColumnIds) return;
    const isSelected = selectedColumnIds.includes(colId);
    if (isSelected && (selectedColumnIds.length <= minRequiredCols || colId === lockedControlGroupId)) return;
    const nextSelected = isSelected
      ? selectedColumnIds.filter((id) => id !== colId)
      : analyzableCols.map((c) => c.id).filter((id) => id === colId || selectedColumnIds.includes(id));
    const nextColumnIds =
      nextSelected.length === analyzableCols.length ? undefined : nextSelected;
    s.updateAnalysis(
      analysis.id,
      (a) =>
        COLUMN_PICKER_ANALYSIS_KINDS.has(a.spec.kind)
          ? {
              ...a,
              spec: {
                ...a.spec,
                columnIds: nextColumnIds,
              } as AnalysisNode['spec'],
            }
          : a,
      'Updated analyzed columns',
    );
  };

  return (
    <div className="sc-inspector-scroll">
      <CollapsibleSection
        id="analysis_params"
        title="Analysis"
        badge={analysis.spec.kind.replaceAll('_', ' ')}
        open={Boolean(s.inspectorOpenMap['analysis:analysis_params'])}
        onToggle={() => s.toggleInspectorSection('analysis:analysis_params')}
      >
        <div className="sc-field-row-2">
          <span className="sc-field-label">Name</span>
          <input
            className="sc-input"
            aria-label="Analysis name"
            value={analysis.name}
            onChange={(e) => s.updateAnalysis(analysis.id, (a) => ({ ...a, name: e.target.value }))}
          />
        </div>
        <div className="sc-field-row-2">
          <span className="sc-field-label">Source</span>
          <select
            className="sc-select"
            aria-label="Analysis source table"
            value={analysis.sourceId}
            onChange={(e) => {
              const nextSourceId = e.target.value;
              s.updateAnalysis(analysis.id, (a) => {
                if (a.spec.kind === 'two_sample_test') {
                  return {
                    ...a,
                    sourceId: nextSourceId,
                    spec: { ...a.spec, groupAId: undefined, groupBId: undefined },
                  };
                }
                if (a.spec.kind === 'roc') {
                  return {
                    ...a,
                    sourceId: nextSourceId,
                    spec: { ...a.spec, controlColumnId: undefined, caseColumnId: undefined, curves: undefined },
                  };
                }
                if (COLUMN_PICKER_ANALYSIS_KINDS.has(a.spec.kind)) {
                  return {
                    ...a,
                    sourceId: nextSourceId,
                    spec: { ...a.spec, columnIds: undefined } as AnalysisNode['spec'],
                  };
                }
                return { ...a, sourceId: nextSourceId };
              });
            }}
          >
            {s.workspace.tables.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
            {s.workspace.transforms.map((tr) => (
              <option key={tr.id} value={tr.id}>
                Transform: {tr.name}
              </option>
            ))}
          </select>
        </div>

        {twoSampleSpec &&
          twoSampleGroups.length > 0 &&
          (['A', 'B'] as const).map((side) => {
            const shown = shownTwoSampleGroupIds(twoSampleGroups, twoSampleSpec);
            const value = shown[side];
            const partner = shown[side === 'A' ? 'B' : 'A'];
            const isListed = twoSampleGroups.some((g) => g.id === value);
            return (
              <div key={side} className="sc-field-row-2">
                <span className="sc-field-label">Group {side}</span>
                <select
                  className="sc-select"
                  aria-label={`Inspector Group ${side}`}
                  data-testid={`inspector-group-${side.toLowerCase()}`}
                  aria-invalid={!isListed || value === partner}
                  value={value}
                  onChange={(e) => {
                    const next = chooseTwoSampleGroup(twoSampleSpec, twoSampleGroups, side, e.target.value);
                    if (next === twoSampleSpec) return;
                    s.updateAnalysis(
                      analysis.id,
                      (a) => (a.spec.kind === 'two_sample_test' ? { ...a, spec: next } : a),
                      'Updated comparison groups',
                    );
                  }}
                >
                  {!isListed && (
                    <option value={value} disabled>
                      {value ? `Missing column (${value})` : 'Choose a group'}
                    </option>
                  )}
                  {twoSampleGroups.map((g) => (
                    <option key={g.id} value={g.id} disabled={g.id === partner}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}

        {selectedColumnIds && (
          <div
            data-testid="inspector-column-picker"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 5,
              paddingTop: 4,
              borderTop: '1px solid var(--line)',
            }}
          >
            <div className="sc-spread" style={{ gap: 6 }}>
              <span className="sc-field-label">Columns</span>
              <div className="sc-row" style={{ gap: 5 }}>
                <span className="sc-badge" style={{ fontSize: 10 }}>
                  {selectedColumnIds.length}/{analyzableCols.length}
                </span>
                {selectedColumnIds.length < analyzableCols.length && (
                  <button
                    type="button"
                    className="sc-btn sc-btn-ghost sc-btn-sm"
                    data-testid="inspector-columns-select-all"
                    style={{ height: 18, minHeight: 18, padding: '0 5px', fontSize: 10 }}
                    onClick={() =>
                      s.updateAnalysis(
                        analysis.id,
                        (a) =>
                          COLUMN_PICKER_ANALYSIS_KINDS.has(a.spec.kind)
                            ? { ...a, spec: { ...a.spec, columnIds: undefined } as AnalysisNode['spec'] }
                            : a,
                        'Selected all columns for analysis',
                      )
                    }
                  >
                    All
                  </button>
                )}
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                padding: '5px 7px',
                borderRadius: 'var(--radius)',
                border: '1px solid var(--line)',
                background: 'var(--elev)',
                maxHeight: 148,
                overflowY: 'auto',
              }}
            >
              {analyzableCols.map((col) => {
                const checked = selectedColumnIds.includes(col.id);
                const isLockedControl = checked && col.id === lockedControlGroupId;
                const disableUncheck =
                  checked && (selectedColumnIds.length <= minRequiredCols || isLockedControl);
                return (
                  <label
                    key={col.id}
                    className="sc-row"
                    title={
                      isLockedControl
                        ? 'Locked as post-hoc control group'
                        : disableUncheck
                          ? `At least ${minRequiredCols} column${minRequiredCols > 1 ? 's' : ''} required`
                          : col.name
                    }
                    style={{
                      gap: 6,
                      fontSize: 11.5,
                      cursor: disableUncheck ? 'not-allowed' : 'pointer',
                      opacity: disableUncheck ? 0.72 : 1,
                      minWidth: 0,
                    }}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Include column ${col.name}`}
                      data-testid={`inspector-col-check-${col.id}`}
                      checked={checked}
                      disabled={disableUncheck}
                      onChange={() => toggleAnalyzedColumn(col.id)}
                    />
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {col.name}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}
        <div className="sc-rep-grid" style={{ marginTop: 4 }}>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            onClick={() => s.setActiveModal('methods')}
          >
            <Icon name="file-text" size={12} />
            <span>Methods</span>
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            onClick={() => s.setActiveModal('code-eject')}
          >
            <Icon name="code" size={12} />
            <span>R / Python</span>
          </button>
        </div>
      </CollapsibleSection>
    </div>
  );
}

export function Inspector() {
  const s = useStudio();
  const plotScrollRef = useRef<HTMLDivElement | null>(null);
  const title =
    s.section === 'graphs'
      ? 'Properties'
      : s.section === 'layouts'
        ? 'Layout'
        : s.section === 'analyses'
          ? 'Analysis'
          : s.section === 'transforms'
            ? 'Transform'
            : 'Table';

  return (
    <aside className="sc-inspector" aria-label="Context Inspector" data-testid="context-inspector">
      <div className="sc-inspector-head">
        <span className="sc-inspector-title">{title}</span>
        {s.selectedElement && (
          <span className="sc-badge sc-badge-accent">{s.selectedElement.kind}</span>
        )}
      </div>

      {s.section === 'graphs' && s.activePlot && (
        <PlotInspector plot={s.activePlot} scrollRef={plotScrollRef} />
      )}
      {s.section === 'layouts' && s.activeLayout && <LayoutInspector layout={s.activeLayout} />}
      {s.section === 'tables' && s.activeTable && <TableInspector table={s.activeTable} />}
      {s.section === 'analyses' && s.activeAnalysis && (
        <AnalysisInspector analysis={s.activeAnalysis} />
      )}
      {s.section === 'transforms' && s.activeTransform && (
        <div className="sc-inspector-scroll">
          <div className="sc-section-muted" style={{ padding: 14, fontSize: 12, color: 'var(--mute)' }}>
            Configure reactive pipeline steps in the center track. Outputs update downstream analyses and graphs live.
          </div>
        </div>
      )}
    </aside>
  );
}
