/**
 * Fast 100% Offline Deterministic Natural-Language Intent Parser (`parseNaturalLanguageIntent`).
 *
 * Parses realistic wet-lab, biostatistics, publication-figure, theme/layout,
 * code-ejection, verification, and Multi-ELN prompts into strongly typed
 * executable intents with zero external API calls, zero DOM, and zero `eval`.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 */

import type {
  AnalysisSpec,
  ColumnRepresentation,
  EquationId,
  ErrorBarStyle,
  JournalPresetId,
  PaletteId,
  PlotKind,
  PostHocMethod,
  SigCurveWorkspace,
  WeightingMode,
} from '../schema/index.js';
import { BUILTIN_JOURNAL_ARTBOARDS } from '../scene/multi-panel.js';

export type ElnExportFormat =
  | 'notion'
  | 'obsidian'
  | 'benchling'
  | 'elabftw'
  | 'ro-crate-eln'
  | 'quarto'
  | 'jupyter'
  | 'latex';

export type IntentActionKind =
  | 'auto_analyze'
  | 'audit_peer_review'
  | 'critique_figure'
  | 'fit_nonlinear'
  | 'run_statistical_test'
  | 'set_plot_style'
  | 'set_journal_preset'
  | 'set_palette'
  | 'set_error_bar'
  | 'toggle_brackets'
  | 'toggle_theme'
  | 'toggle_split_view'
  | 'export_eln'
  | 'import_notion'
  | 'eject_code'
  | 'verify_math'
  | 'open_view'
  | 'unknown';

export interface IntentSuggestion {
  readonly label: string;
  readonly prompt: string;
  readonly actionKind: IntentActionKind;
}

export interface ParsedIntentParams {
  readonly tableId?: string;
  readonly plotId?: string;
  readonly analysisSpec?: AnalysisSpec;
  readonly equationId?: EquationId;
  readonly routQPercent?: number;
  readonly robustLoss?: 'none' | 'lorentzian' | 'huber' | 'tukey';
  readonly weighting?: WeightingMode;
  readonly ciMethod?: 'profile_likelihood' | 'asymptotic';
  readonly sharedParams?: readonly string[];
  readonly preferNonparametric?: boolean;
  readonly intentHint?: 'auto' | 'roc' | 'dose_response' | 'regression' | 'pca' | 'correlation';
  readonly applySafeFixes?: boolean;
  readonly applyFixes?: boolean;
  readonly representation?: ColumnRepresentation;
  readonly plotKind?: PlotKind;
  readonly errorBar?: ErrorBarStyle;
  readonly journalPreset?: JournalPresetId;
  readonly widthMm?: number;
  readonly heightMm?: number;
  readonly palette?: PaletteId;
  readonly enabled?: boolean | 'toggle';
  readonly theme?: 'dark' | 'light' | 'toggle';
  readonly elnFormat?: ElnExportFormat;
  readonly elnMode?: 'page' | 'database_row' | 'embed' | 'bundle';
  readonly language?: 'r' | 'python';
  readonly view?: 'data' | 'analysis' | 'plot' | 'composer';
}

export interface ParsedNaturalLanguageIntent {
  readonly matched: boolean;
  readonly confidence: number;
  readonly title: string;
  readonly summary: string;
  readonly actionKind: IntentActionKind;
  readonly params: ParsedIntentParams;
  readonly suggestions: readonly IntentSuggestion[];
}

function resolveTargetTableId(
  norm: string,
  workspace: SigCurveWorkspace,
  preferredKind?: SigCurveWorkspace['tables'][number]['kind'],
): string | undefined {
  for (const t of workspace.tables) {
    if (norm.includes(t.id.toLowerCase()) || norm.includes(t.name.toLowerCase())) {
      return t.id;
    }
  }
  if (preferredKind) {
    const byKind = workspace.tables.find((t) => t.kind === preferredKind);
    if (byKind) return byKind.id;
  }
  return workspace.tables[0]?.id;
}

function resolveTargetPlotId(norm: string, workspace: SigCurveWorkspace): string | undefined {
  for (const p of workspace.plots) {
    if (norm.includes(p.id.toLowerCase()) || norm.includes(p.name.toLowerCase())) {
      return p.id;
    }
  }
  return workspace.plots[0]?.id;
}

function buildContextualSuggestions(
  workspace: SigCurveWorkspace,
  excludeKind?: IntentActionKind,
): IntentSuggestion[] {
  const pool: IntentSuggestion[] = [];
  const firstTable = workspace.tables[0];

  pool.push({
    label: 'Auto-Analyze',
    prompt: 'auto analyze',
    actionKind: 'auto_analyze',
  });
  pool.push({
    label: 'Reviewer #2 Audit',
    prompt: 'run reviewer 2 audit',
    actionKind: 'audit_peer_review',
  });

  if (firstTable?.kind === 'xy') {
    pool.push({
      label: 'Fit 4PL + ROUT 1%',
      prompt: 'fit 4pl ic50 with rout 1%',
      actionKind: 'fit_nonlinear',
    });
  } else if (firstTable?.kind === 'nested') {
    pool.push({
      label: 'Switch to SuperPlot',
      prompt: 'switch to superplot',
      actionKind: 'set_plot_style',
    });
  } else {
    pool.push({
      label: "Welch's t-test",
      prompt: 'run welch t-test',
      actionKind: 'run_statistical_test',
    });
  }

  pool.push(
    {
      label: 'Nature 2-col',
      prompt: 'make nature 2-col figure',
      actionKind: 'set_journal_preset',
    },
    {
      label: 'Okabe-Ito Palette',
      prompt: 'change palette to okabe-ito',
      actionKind: 'set_palette',
    },
    {
      label: 'Critique Figure',
      prompt: 'critique figure',
      actionKind: 'critique_figure',
    },
    {
      label: 'Live Split View',
      prompt: 'open split view',
      actionKind: 'toggle_split_view',
    },
    {
      label: 'Export Obsidian',
      prompt: 'export to obsidian',
      actionKind: 'export_eln',
    },
    {
      label: 'Eject R Code',
      prompt: 'eject r code',
      actionKind: 'eject_code',
    },
  );

  return pool.filter((s) => s.actionKind !== excludeKind).slice(0, 5);
}

function parseRoutQPercent(norm: string): number | undefined {
  const m = norm.match(/rout(?:\s*(?:q\s*=\s*)?)(\d+(?:\.\d+)?)\s*%?/);
  if (m && m[1]) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && val > 0 && val <= 20) return val;
  }
  if (/\brout\b/.test(norm)) return 1.0;
  return undefined;
}

function parseWeighting(norm: string): WeightingMode | undefined {
  if (/1\s*\/\s*y\s*(?:\^?2|²)/.test(norm)) return '1/Y2';
  if (/1\s*\/\s*y\b/.test(norm)) return '1/Y';
  if (/1\s*\/\s*x\s*(?:\^?2|²)/.test(norm)) return '1/X2';
  if (/1\s*\/\s*x\b/.test(norm)) return '1/X';
  if (/1\s*\/\s*sd\s*(?:\^?2|²)/.test(norm)) return '1/SD2';
  return undefined;
}

function parsePostHoc(norm: string): PostHocMethod | undefined {
  if (/\btukey\b/.test(norm)) return 'tukey';
  if (/\bdunnett[\s_-]*t3\b/.test(norm)) return 'dunnett_t3';
  if (/\bdunnett\b/.test(norm)) return 'dunnett';
  if (/\bgames[\s_-]*howell\b/.test(norm)) return 'games_howell';
  if (/\bholm[\s_-]*sidak\b|\bholm\b/.test(norm)) return 'holm_sidak';
  if (/\bsidak\b|šídák/.test(norm)) return 'sidak';
  if (/\bbonferroni\b/.test(norm)) return 'bonferroni';
  if (/\bdunn\b/.test(norm)) return 'dunn';
  if (/\bbky\b/.test(norm)) return 'bky_fdr';
  if (/\bfdr\b|\bbenjamini\b|\bbh\b/.test(norm)) return 'bh_fdr';
  return undefined;
}

function parseJournalPreset(norm: string): JournalPresetId | null {
  const twoCol = /\b(2[\s-]*col|two[\s-]*col|double[\s-]*col|full[\s-]*width)\b/.test(norm);
  const oneHalfCol = /\b(1\.5[\s-]*col|1\.5|one[\s-]*and[\s-]*half)\b/.test(norm);
  const oneCol = /\b(1[\s-]*col|one[\s-]*col|single[\s-]*col)\b/.test(norm);

  if (/\b(presentation|slide|16[:x×]9|widescreen)\b/.test(norm)) return 'presentation-16x9';
  if (/\bnature\b/.test(norm)) {
    if (oneHalfCol) return 'nature-1.5col';
    if (twoCol) return 'nature-2col';
    if (oneCol || /\b(figure|preset|width|size|layout|mm)\b/.test(norm)) return 'nature-1col';
  }
  if (/\bcell\b/.test(norm) && (oneCol || twoCol || /\b(figure|preset|width|size|layout|press)\b/.test(norm))) {
    return twoCol ? 'cell-2col' : 'cell-1col';
  }
  if (/\bscience\b/.test(norm) && (oneCol || twoCol || /\b(figure|preset|width|size|layout)\b/.test(norm))) {
    return twoCol ? 'science-2col' : 'science-1col';
  }
  if (/\bpnas\b/.test(norm)) {
    return twoCol ? 'pnas-2col' : 'pnas-1col';
  }
  if (/\belife\b/.test(norm)) {
    return twoCol ? 'elife-2col' : 'elife-1col';
  }
  return null;
}

function parsePalette(norm: string): PaletteId | null {
  if (/\bokabe[\s_-]*ito\b|\bcolorblind\b|\bcvd[\s_-]*safe\b/.test(norm)) return 'okabe_ito';
  if (/\bviridis\b/.test(norm)) return 'viridis';
  if (/\bnature[\s_-]*npg\b|\bnpg\b/.test(norm)) return 'nature_npg';
  if (/\bscience[\s_-]*aaas\b|\baaas\b/.test(norm)) return 'science_aaas';
  if (/\blancet\b/.test(norm)) return 'lancet';
  if (/\btol[\s_-]*bright\b|\bpaul[\s_-]*tol\b/.test(norm)) return 'tol_bright';
  if (/\bgray\s*scale\b|\bgrey\s*scale\b|\bmonochrome\b|\bb&w\b/.test(norm)) return 'grayscale';
  if (/\bprism[\s_-]*classic\b/.test(norm)) return 'prism_classic';
  return null;
}

/**
 * Parse a free-form scientist command into a deterministic executable intent.
 */
export function parseNaturalLanguageIntent(
  prompt: string,
  workspace: SigCurveWorkspace,
): ParsedNaturalLanguageIntent {
  const raw = prompt.trim();
  const norm = raw.toLowerCase().replace(/\s+/g, ' ');

  if (!norm) {
    return {
      matched: false,
      confidence: 0,
      title: 'Ask SigCurve Assistant',
      summary: 'Type an analysis, plotting, peer-review, code-ejection, or ELN export command.',
      actionKind: 'unknown',
      params: {},
      suggestions: buildContextualSuggestions(workspace),
    };
  }

  const defaultTableId = resolveTargetTableId(norm, workspace);
  const defaultPlotId = resolveTargetPlotId(norm, workspace);

  // 1. Auto-Analyze
  if (
    /\b(auto[\s-]*analy[sz]e|smart[\s-]*analy[sz]e|recommend\s+(a\s+|the\s+)?(best\s+)?test|optimal\s+(test|analysis)|what\s+test\s+should|analy[sz]e\s+(this|active|current)?\s*(table|data|study|plate)?\s*(automatically)?)\b/.test(
      norm,
    ) ||
    norm === 'auto'
  ) {
    const preferNonparametric = /\bnon[\s-]*parametric\b/.test(norm);
    const intentHint = /\broc\b/.test(norm)
      ? 'roc'
      : /\bpca\b/.test(norm)
        ? 'pca'
        : /\bcorrelat/.test(norm)
          ? 'correlation'
          : /\b(dose|ic50|ec50|4pl|5pl)\b/.test(norm)
            ? 'dose_response'
            : 'auto';
    return {
      matched: true,
      confidence: 0.96,
      title: 'Auto-Analyze Table',
      summary: `Inspect assumptions, select the statistically optimal analysis, and build a publication plot${defaultTableId ? ` for table "${defaultTableId}"` : ''}.`,
      actionKind: 'auto_analyze',
      params: {
        tableId: defaultTableId,
        preferNonparametric,
        intentHint,
      },
      suggestions: buildContextualSuggestions(workspace, 'auto_analyze'),
    };
  }

  // 2. Reviewer #2 Study Integrity Audit
  if (
    /\b(reviewer\s*#?\s*2|peer[\s-]*review|study\s+integrity|integrity\s+(audit|check|score)|pre[\s-]*submission|audit\s+(study|workspace|paper|integrity)|fix\s+all\s+safe\s+(issues|fixes))\b/.test(
      norm,
    )
  ) {
    const applySafeFixes = /\b(fix|auto[\s-]*fix|repair|resolve)\b/.test(norm);
    return {
      matched: true,
      confidence: 0.97,
      title: applySafeFixes ? 'Reviewer #2 Audit + Safe Auto-Fixes' : 'Run Reviewer #2 Integrity Audit',
      summary: applySafeFixes
        ? 'Run 10-point journal peer-review audit and apply all safe non-destructive fixes.'
        : 'Evaluate workspace across 10 journal peer-review criteria and compute 0–100 Integrity Score.',
      actionKind: 'audit_peer_review',
      params: { applySafeFixes },
      suggestions: buildContextualSuggestions(workspace, 'audit_peer_review'),
    };
  }

  // 3. Figure Critique & Auto-Fix
  if (
    /\b(critique|inspect|polish|check|auto[\s-]*fix)\s+(my\s+|the\s+|active\s+)?(figure|plot|graph|chart)\b/.test(norm) ||
    /\b(figure\s+critique|plot\s+critique|legend\s+overlap|tick\s+crowding|fix\s+(plot|figure)\s+overlap)\b/.test(norm)
  ) {
    const applyFixes = /\b(fix|auto[\s-]*fix|patch|polish|repair)\b/.test(norm);
    return {
      matched: true,
      confidence: 0.94,
      title: applyFixes ? 'Critique & Auto-Fix Figure' : 'Critique Active Figure',
      summary: applyFixes
        ? 'Inspect SceneGraph bounding boxes and automatically patch overlap, palette, and sizing issues.'
        : 'Inspect SceneGraph bounding boxes for legend overlap, tick crowding, palette, and aspect ratio.',
      actionKind: 'critique_figure',
      params: { plotId: defaultPlotId, applyFixes },
      suggestions: buildContextualSuggestions(workspace, 'critique_figure'),
    };
  }

  // 4. Verify Math / Self-Test
  if (
    /\b(verify\s+math|self[\s-]*test|validate\s+(math|algorithms|engine)|math\s+(parity|verification|benchmark))\b/.test(
      norm,
    )
  ) {
    return {
      matched: true,
      confidence: 0.97,
      title: 'Run Scientific Verification Suite',
      summary: 'Execute built-in NIST StRD, R, and SciPy parity benchmarks locally with live pass/fail report.',
      actionKind: 'verify_math',
      params: {},
      suggestions: buildContextualSuggestions(workspace, 'verify_math'),
    };
  }

  // 5. Eject Reproducible R / Python Code (checked before ELN export)
  if (
    /\b(eject|export|generate|show|copy|download|reproduce)\b/.test(norm) &&
    (/\b(r\s+(code|script)|in\s+r)\b/.test(norm) || /\b(python|scipy|statsmodels|matplotlib)\b/.test(norm)) &&
    !/\b(quarto|qmd|jupyter|ipynb|notebook)\b/.test(norm)
  ) {
    const language: 'r' | 'python' = /\b(python|scipy|statsmodels|matplotlib)\b/.test(norm)
      ? 'python'
      : 'r';
    return {
      matched: true,
      confidence: 0.96,
      title: language === 'r' ? 'Eject Reproducible R Script' : 'Eject Reproducible Python Script',
      summary:
        language === 'r'
          ? 'Generate standalone CRAN/tidyverse/drc/lme4 R script reproducing active analyses.'
          : 'Generate standalone NumPy/SciPy/statsmodels/matplotlib Python script reproducing active analyses.',
      actionKind: 'eject_code',
      params: { language },
      suggestions: buildContextualSuggestions(workspace, 'eject_code'),
    };
  }

  // 6. Import from Notion
  if (/\b(import|paste|load)\b/.test(norm) && /\bnotion\b/.test(norm)) {
    return {
      matched: true,
      confidence: 0.95,
      title: 'Import Table from Notion',
      summary: 'Open Multi-ELN Hub on Notion Import to parse pasted Notion Markdown tables or Database JSON.',
      actionKind: 'import_notion',
      params: { elnFormat: 'notion' },
      suggestions: buildContextualSuggestions(workspace, 'import_notion'),
    };
  }

  // 7. Multi-ELN Export (Notion / Obsidian / Benchling / eLabFTW / .eln RO-Crate / Quarto / Jupyter / Overleaf LaTeX)
  if (
    /\b(obsidian|benchling|elabftw|ro[\s-]*crate|\.eln\b|overleaf|latex|quarto|\.qmd\b|jupyter|\.ipynb\b)\b/.test(norm) ||
    (/\b(export|publish|share|send|push|embed|open)\b/.test(norm) && /\b(notion|eln)\b/.test(norm))
  ) {
    let elnFormat: ElnExportFormat = 'notion';
    let label = 'Notion';
    if (/\bobsidian\b/.test(norm)) {
      elnFormat = 'obsidian';
      label = 'Obsidian Vault Bundle';
    } else if (/\bbenchling\b/.test(norm)) {
      elnFormat = 'benchling';
      label = 'Benchling Entry';
    } else if (/\b(ro[\s-]*crate|\.eln\b)\b/.test(norm)) {
      elnFormat = 'ro-crate-eln';
      label = 'Open .eln RO-Crate ZIP Archive';
    } else if (/\belabftw\b/.test(norm)) {
      elnFormat = 'elabftw';
      label = 'eLabFTW / .eln RO-Crate';
    } else if (/\b(quarto|\.qmd\b)\b/.test(norm)) {
      elnFormat = 'quarto';
      label = 'Quarto Manuscript (.qmd)';
    } else if (/\b(jupyter|\.ipynb\b)\b/.test(norm)) {
      elnFormat = 'jupyter';
      label = 'Jupyter Notebook (.ipynb)';
    } else if (/\b(overleaf|latex|\.tex\b)\b/.test(norm)) {
      elnFormat = 'latex';
      label = 'Overleaf LaTeX (booktabs + figure)';
    }

    const elnMode: ParsedIntentParams['elnMode'] =
      elnFormat === 'notion'
        ? /\b(db|database|row)\b/.test(norm)
          ? 'database_row'
          : /\bembed\b/.test(norm)
            ? 'embed'
            : 'page'
        : 'bundle';

    return {
      matched: true,
      confidence: 0.96,
      title: `Export to ${label}`,
      summary: `Open Multi-ELN Publish Hub targeting ${label} with figures, tables, and reproducible methods.`,
      actionKind: 'export_eln',
      params: { elnFormat, elnMode, plotId: defaultPlotId },
      suggestions: buildContextualSuggestions(workspace, 'export_eln'),
    };
  }

  // 8. Live Side-by-Side Split View
  if (/\b(split[\s-]*view|side[\s-]*by[\s-]*side|split[\s-]*screen|split[\s-]*pane)\b/.test(norm)) {
    const enabled: boolean | 'toggle' = /\b(close|exit|hide|disable|off)\b/.test(norm)
      ? false
      : /\b(open|show|enable|enter|on)\b/.test(norm)
        ? true
        : 'toggle';
    return {
      matched: true,
      confidence: 0.96,
      title: enabled === false ? 'Close Split View' : enabled === true ? 'Open Live Split View' : 'Toggle Live Split View',
      summary: 'Show DataGrid and live SVG PlotCanvas side-by-side for instant 60 fps reactive edits.',
      actionKind: 'toggle_split_view',
      params: { enabled },
      suggestions: buildContextualSuggestions(workspace, 'toggle_split_view'),
    };
  }

  // 9. Theme (Dark Graphite / Light Paper)
  if (/\b(dark\s*mode|dark\s*theme|light\s*mode|light\s*theme|light\s*paper|dark\s*graphite|toggle\s+theme|switch\s+theme)\b/.test(norm)) {
    const theme: 'dark' | 'light' | 'toggle' = /\btoggle\b/.test(norm)
      ? 'toggle'
      : /\bdark\b/.test(norm)
        ? 'dark'
        : /\blight\b/.test(norm)
          ? 'light'
          : 'toggle';
    return {
      matched: true,
      confidence: 0.96,
      title: theme === 'dark' ? 'Switch to Dark Graphite Theme' : theme === 'light' ? 'Switch to Light Paper Theme' : 'Toggle Dark / Light Theme',
      summary: 'Switch SigCurve Studio theme immediately.',
      actionKind: 'toggle_theme',
      params: { theme },
      suggestions: buildContextualSuggestions(workspace, 'toggle_theme'),
    };
  }

  // 10. Palette Change
  const paletteMatch = parsePalette(norm);
  if (
    paletteMatch &&
    (/\b(palette|color|colour|theme|switch|change|set|use|apply|okabe|viridis|npg|aaas|lancet|tol|grayscale|greyscale|prism)\b/.test(
      norm,
    ))
  ) {
    return {
      matched: true,
      confidence: 0.95,
      title: `Set Palette to ${paletteMatch.replace(/_/g, ' ')}`,
      summary: `Apply "${paletteMatch}" color palette to the active figure.`,
      actionKind: 'set_palette',
      params: { palette: paletteMatch, plotId: defaultPlotId },
      suggestions: buildContextualSuggestions(workspace, 'set_palette'),
    };
  }

  // 11. Physical Journal Width Preset
  const presetMatch = parseJournalPreset(norm);
  if (presetMatch) {
    const dims = BUILTIN_JOURNAL_ARTBOARDS[presetMatch] ?? BUILTIN_JOURNAL_ARTBOARDS['nature-1col']!;
    return {
      matched: true,
      confidence: 0.95,
      title: `Apply ${presetMatch} Preset (${dims.widthMm} × ${dims.heightMm} mm)`,
      summary: `Resize active figure to exact physical ${presetMatch} print column dimensions (${dims.widthMm} × ${dims.heightMm} mm).`,
      actionKind: 'set_journal_preset',
      params: {
        journalPreset: presetMatch,
        widthMm: dims.widthMm,
        heightMm: dims.heightMm,
        plotId: defaultPlotId,
      },
      suggestions: buildContextualSuggestions(workspace, 'set_journal_preset'),
    };
  }

  // 12. Plot Style / Representation
  if (
    /\b(super[\s-]*plot|rain[\s-]*cloud|violin|box[\s-]*plot|before[\s-]*after|bar\s*\+\s*points|bar[\s-]*points|bar[\s-]*only|points[\s-]*mean|median[\s-]*iqr|scatter[\s-]*bar)\b/.test(
      norm,
    )
  ) {
    let representation: ColumnRepresentation = 'points_mean_sd';
    let plotKind: PlotKind | undefined;
    let errorBar: ErrorBarStyle | undefined;
    let label = 'Points + Mean ± SD';

    if (/\bsuper[\s-]*plot\b/.test(norm)) {
      representation = 'superplot';
      plotKind = 'superplot';
      errorBar = 'sd';
      label = 'SuperPlot';
    } else if (/\brain[\s-]*cloud\b/.test(norm)) {
      representation = 'raincloud';
      label = 'Raincloud Plot';
    } else if (/\bviolin\b/.test(norm)) {
      representation = 'violin_points';
      label = 'Violin + Points';
    } else if (/\bbox[\s-]*plot\b/.test(norm)) {
      representation = 'box_points';
      errorBar = 'iqr';
      label = 'Box + Points';
    } else if (/\bbefore[\s-]*after\b/.test(norm)) {
      representation = 'before_after';
      label = 'Before-After Paired Lines';
    } else if (/\bmedian[\s-]*iqr\b/.test(norm)) {
      representation = 'points_median_iqr';
      errorBar = 'iqr';
      label = 'Points + Median & IQR';
    } else if (/\bbar\s*\+\s*points|\bbar[\s-]*points|\bscatter[\s-]*bar\b/.test(norm)) {
      representation = /\bsem\b/.test(norm) ? 'bar_points_sem' : 'bar_points_sd';
      errorBar = /\bsem\b/.test(norm) ? 'sem' : 'sd';
      label = 'Bar + Points';
    } else if (/\bbar[\s-]*only\b/.test(norm)) {
      representation = 'bar_only';
      label = 'Bar Only';
    } else if (/\bpoints[\s-]*mean\b/.test(norm)) {
      representation = /\bsem\b/.test(norm) ? 'points_mean_sem' : 'points_mean_sd';
      errorBar = /\bsem\b/.test(norm) ? 'sem' : 'sd';
      label = representation === 'points_mean_sem' ? 'Points + Mean ± SEM' : 'Points + Mean ± SD';
    }

    return {
      matched: true,
      confidence: 0.95,
      title: `Switch Plot to ${label}`,
      summary: `Update active figure visual representation to ${label}.`,
      actionKind: 'set_plot_style',
      params: {
        plotId: defaultPlotId,
        representation,
        ...(plotKind ? { plotKind } : {}),
        ...(errorBar ? { errorBar } : {}),
      },
      suggestions: buildContextualSuggestions(workspace, 'set_plot_style'),
    };
  }

  // 13. Error Bars / Significance Brackets Toggles
  if (/\berror\s*bars?\b/.test(norm)) {
    const errorBar: ErrorBarStyle = /\b(ci\s*95|95%?\s*ci|confidence)\b/.test(norm)
      ? 'ci95'
      : /\bsem\b/.test(norm)
        ? 'sem'
        : /\biqr\b/.test(norm)
          ? 'iqr'
          : /\brange\b/.test(norm)
            ? 'range'
            : /\b(none|hide|remove|off)\b/.test(norm)
              ? 'none'
              : 'sd';
    return {
      matched: true,
      confidence: 0.92,
      title: `Set Error Bars to ${errorBar.toUpperCase()}`,
      summary: `Update active plot error-bar metric to ${errorBar.toUpperCase()}.`,
      actionKind: 'set_error_bar',
      params: { errorBar, plotId: defaultPlotId },
      suggestions: buildContextualSuggestions(workspace, 'set_error_bar'),
    };
  }

  if (/\bbrackets?\b/.test(norm)) {
    const enabled: boolean | 'toggle' = /\b(hide|remove|off|disable)\b/.test(norm)
      ? false
      : /\b(show|add|enable|on)\b/.test(norm)
        ? true
        : 'toggle';
    return {
      matched: true,
      confidence: 0.92,
      title: enabled === false ? 'Hide Significance Brackets' : 'Show Significance Brackets',
      summary: 'Toggle automatic collision-free significance brackets on the active figure.',
      actionKind: 'toggle_brackets',
      params: { enabled, plotId: defaultPlotId },
      suggestions: buildContextualSuggestions(workspace, 'toggle_brackets'),
    };
  }

  // 14. Nonlinear Curve Fitting (4PL / 5PL / 3PL / IC50 / EC50 / Michaelis-Menten / Decay / Deming / etc.)
  if (
    /\b(fit|4pl|5pl|3pl|ic50|ec50|dose[\s-]*response|michaelis|menten|hill\s*slope|one[\s-]*phase|two[\s-]*phase|decay|binding|deming|passing[\s-]*bablok|bell[\s-]*shaped|biphasic|gompertz|gaussian\s+peak|linear\s+regression|curve\s+fit)\b/.test(
      norm,
    )
  ) {
    let equationId: EquationId = 'log_inhibitor_4pl';
    if (/\b(5pl|asymmetric)\b/.test(norm)) {
      equationId = 'asymmetric_5pl';
    } else if (/\b3pl\b/.test(norm)) {
      equationId = /\b(agonist|ec50)\b/.test(norm) && !/\b(inhibitor|ic50)\b/.test(norm)
        ? 'log_agonist_3pl'
        : 'log_inhibitor_3pl';
    } else if (/\b(4pl|ic50|ec50|dose[\s-]*response|hill)\b/.test(norm)) {
      equationId = /\b(agonist|ec50)\b/.test(norm) && !/\b(inhibitor|ic50)\b/.test(norm)
        ? 'log_agonist_4pl'
        : 'log_inhibitor_4pl';
    } else if (/\b(allosteric)\b/.test(norm)) {
      equationId = 'allosteric_sigmoidal';
    } else if (/\b(michaelis|menten|enzyme|km|vmax)\b/.test(norm)) {
      equationId = 'michaelis_menten';
    } else if (/\b(two[\s-]*phase|bi[\s-]*exponential)\b/.test(norm) && /\bdecay\b/.test(norm)) {
      equationId = 'two_phase_decay';
    } else if (/\b(one[\s-]*phase\s+decay|exponential\s+decay|half[\s-]*life|decay)\b/.test(norm)) {
      equationId = 'one_phase_decay';
    } else if (/\b(one[\s-]*phase\s+association|exponential\s+association)\b/.test(norm)) {
      equationId = 'one_phase_association';
    } else if (/\b(two[\s-]*site)\b/.test(norm)) {
      equationId = 'two_site_specific';
    } else if (/\b(one[\s-]*site|binding|kd)\b/.test(norm)) {
      equationId = 'one_site_specific';
    } else if (/\bdeming\b/.test(norm)) {
      equationId = 'deming';
    } else if (/\b(passing|bablok)\b/.test(norm)) {
      equationId = 'passing_bablok';
    } else if (/\bbell[\s-]*shaped\b/.test(norm)) {
      equationId = 'bell_shaped_dose_response';
    } else if (/\bbiphasic\b/.test(norm)) {
      equationId = 'biphasic_dose_response';
    } else if (/\bgompertz\b/.test(norm)) {
      equationId = 'gompertz_growth';
    } else if (/\bgaussian\b/.test(norm)) {
      equationId = 'gaussian_peak';
    } else if (/\bquadratic\b/.test(norm)) {
      equationId = 'quadratic';
    } else if (/\bcubic\b/.test(norm)) {
      equationId = 'cubic';
    } else if (/\blinear\b/.test(norm)) {
      equationId = 'linear';
    }

    const routQPercent = parseRoutQPercent(norm);
    const robustLoss: ParsedIntentParams['robustLoss'] =
      routQPercent !== undefined || /\b(robust|lorentzian)\b/.test(norm)
        ? 'lorentzian'
        : /\bhuber\b/.test(norm)
          ? 'huber'
          : 'none';
    const weighting = parseWeighting(norm) ?? 'none';
    const ciMethod: 'profile_likelihood' | 'asymptotic' = /\b(wald|asymptotic)\b/.test(norm)
      ? 'asymptotic'
      : 'profile_likelihood';

    const sharedParams: string[] = [];
    if (/\b(shared|global)\b/.test(norm)) {
      if (/\b(ic50|logic50)\b/.test(norm)) sharedParams.push('LogIC50');
      if (/\b(ec50|logec50)\b/.test(norm)) sharedParams.push('LogEC50');
      if (/\bbottom\b/.test(norm)) sharedParams.push('Bottom');
      if (/\btop\b/.test(norm)) sharedParams.push('Top');
      if (/\bhill\b/.test(norm)) sharedParams.push('HillSlope');
    }

    const xyTableId = resolveTargetTableId(norm, workspace, 'xy');
    const analysisSpec: AnalysisSpec = {
      kind: 'nonlinear_regression',
      equationId,
      ciMethod,
      weighting,
      robustLoss,
      ...(routQPercent !== undefined ? { routQPercent } : {}),
      ...(sharedParams.length > 0
        ? {
            constraints: Object.fromEntries(sharedParams.map((p) => [p, { mode: 'shared' as const }])),
          }
        : {}),
      alpha: 0.05,
    };

    return {
      matched: true,
      confidence: 0.95,
      title: `Fit ${equationId.replace(/_/g, ' ')}${routQPercent !== undefined ? ` + ROUT ${routQPercent}%` : ''}`,
      summary: `Run nonlinear regression (${equationId}, ${ciMethod === 'profile_likelihood' ? 'profile-likelihood 95% CIs' : 'asymptotic CIs'}${routQPercent !== undefined ? `, ROUT Q = ${routQPercent}%` : ''}${weighting !== 'none' ? `, ${weighting} weighting` : ''}).`,
      actionKind: 'fit_nonlinear',
      params: {
        tableId: xyTableId,
        equationId,
        ...(routQPercent !== undefined ? { routQPercent } : {}),
        robustLoss,
        weighting,
        ciMethod,
        ...(sharedParams.length > 0 ? { sharedParams } : {}),
        analysisSpec,
      },
      suggestions: buildContextualSuggestions(workspace, 'fit_nonlinear'),
    };
  }

  // 15. Classical, Nonparametric, REML, Nested, Survival, ROC, Contingency, Multivariate Tests
  const postHoc = parsePostHoc(norm);
  let statSpec: AnalysisSpec | null = null;
  let statTitle = '';
  let preferredKind: SigCurveWorkspace['tables'][number]['kind'] | undefined;

  if (/\bwelch[\s']*s?\s*t[\s-]*test|\bwelch[\s']*s?\s*t\b/.test(norm)) {
    statSpec = { kind: 'two_sample_test', method: 'welch_t', alpha: 0.05 };
    statTitle = "Run Welch's t-test";
    preferredKind = 'column';
  } else if (/\bratio[\s-]*paired[\s-]*t\b/.test(norm)) {
    statSpec = { kind: 'two_sample_test', method: 'ratio_paired_t', alpha: 0.05 };
    statTitle = 'Run Ratio Paired t-test';
    preferredKind = 'column';
  } else if (/\bpaired[\s-]*t\b/.test(norm)) {
    statSpec = { kind: 'two_sample_test', method: 'paired_t', alpha: 0.05 };
    statTitle = 'Run Paired Student t-test';
    preferredKind = 'column';
  } else if (/\bmann[\s-]*whitney|\bu[\s-]*test\b/.test(norm)) {
    statSpec = { kind: 'two_sample_test', method: 'mann_whitney', alpha: 0.05 };
    statTitle = 'Run Mann-Whitney U Test';
    preferredKind = 'column';
  } else if (/\bwilcoxon\b/.test(norm)) {
    statSpec = { kind: 'two_sample_test', method: 'wilcoxon_signed_rank', alpha: 0.05 };
    statTitle = 'Run Wilcoxon Signed-Rank Test';
    preferredKind = 'column';
  } else if (/\bstudent[\s']*s?\s*t|\bunpaired\s*t|\bt[\s-]*test\b/.test(norm)) {
    statSpec = { kind: 'two_sample_test', method: 'student_t', alpha: 0.05 };
    statTitle = "Run Student's t-test";
    preferredKind = 'column';
  } else if (/\bnested\s+(1[\s-]*way\s+|one[\s-]*way\s+)?anova\b/.test(norm)) {
    statSpec = {
      kind: 'nested_model',
      method: 'nested_one_way_anova',
      postHoc: { method: postHoc ?? 'tukey', family: 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    };
    statTitle = 'Run Nested 1-Way ANOVA (REML)';
    preferredKind = 'nested';
  } else if (/\bnested\s+t\b/.test(norm)) {
    statSpec = { kind: 'nested_model', method: 'nested_t', alpha: 0.05 };
    statTitle = 'Run Nested t-test (REML)';
    preferredKind = 'nested';
  } else if (/\b(reml|mixed[\s-]*effects?|lmm)\b/.test(norm)) {
    const hasGrouped = workspace.tables.some((t) => t.kind === 'grouped');
    statSpec = {
      kind: 'reml_mixed',
      design: hasGrouped ? 'two_way_rm_row' : 'one_way_rm',
      dfMethod: 'satterthwaite',
      postHoc: { method: postHoc ?? (hasGrouped ? 'sidak' : 'tukey'), family: hasGrouped ? 'within_rows' : 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    };
    statTitle = 'Run REML Mixed-Effects Model';
    preferredKind = hasGrouped ? 'grouped' : 'column';
  } else if (/\bkruskal[\s-]*wallis\b/.test(norm)) {
    statSpec = {
      kind: 'one_way_anova',
      method: 'kruskal_wallis',
      postHoc: { method: postHoc ?? 'dunn', family: 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    };
    statTitle = "Run Kruskal-Wallis + Dunn's Test";
    preferredKind = 'column';
  } else if (/\bfriedman\b/.test(norm)) {
    statSpec = {
      kind: 'one_way_anova',
      method: 'friedman',
      postHoc: { method: postHoc ?? 'dunn', family: 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    };
    statTitle = "Run Friedman RM Test + Dunn's";
    preferredKind = 'column';
  } else if (/\bwelch\s+(1[\s-]*way\s+|one[\s-]*way\s+)?anova\b/.test(norm)) {
    statSpec = {
      kind: 'one_way_anova',
      method: 'welch',
      postHoc: { method: postHoc ?? 'games_howell', family: 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    };
    statTitle = "Run Welch's 1-Way ANOVA + Games-Howell";
    preferredKind = 'column';
  } else if (/\bbrown[\s-]*forsythe\s+anova\b/.test(norm)) {
    statSpec = {
      kind: 'one_way_anova',
      method: 'brown_forsythe',
      postHoc: { method: postHoc ?? 'dunnett_t3', family: 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    };
    statTitle = "Run Brown-Forsythe ANOVA + Dunnett's T3";
    preferredKind = 'column';
  } else if (/\b(2[\s-]*way|two[\s-]*way)\b/.test(norm) && /\banova\b/.test(norm)) {
    const isRm = /\b(rm|repeated[\s-]*measures)\b/.test(norm);
    statSpec = {
      kind: 'two_way_anova',
      method: isRm ? 'rm_row' : 'ordinary_type3',
      ...(isRm ? { sphericityCorrection: 'geisser_greenhouse' } : {}),
      postHoc: { method: postHoc ?? (isRm ? 'sidak' : 'tukey'), family: 'within_rows', alpha: 0.05 },
      alpha: 0.05,
    };
    statTitle = isRm ? 'Run 2-Way RM ANOVA' : 'Run 2-Way ANOVA (Type III)';
    preferredKind = 'grouped';
  } else if (/\b(rm|repeated[\s-]*measures)\s+(1[\s-]*way\s+)?anova\b/.test(norm)) {
    statSpec = {
      kind: 'one_way_anova',
      method: 'rm_one_way',
      sphericityCorrection: 'geisser_greenhouse',
      postHoc: { method: postHoc ?? 'tukey', family: 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    };
    statTitle = 'Run 1-Way RM ANOVA (Geisser-Greenhouse)';
    preferredKind = 'column';
  } else if (/\banova\b/.test(norm)) {
    statSpec = {
      kind: 'one_way_anova',
      method: 'ordinary',
      postHoc: { method: postHoc ?? 'tukey', family: 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    };
    statTitle = `Run 1-Way ANOVA (+ ${(postHoc ?? 'tukey').replace(/_/g, ' ')})`;
    preferredKind = 'column';
  } else if (/\b(kaplan[\s-]*meier|survival|log[\s-]*rank|mantel[\s-]*cox)\b/.test(norm)) {
    const cmp = /\b(gehan|breslow)\b/.test(norm) ? 'gehan_breslow_wilcoxon' : 'log_rank';
    statSpec = { kind: 'survival', comparisonTest: cmp, ciType: 'log_log', alpha: 0.05 };
    statTitle = 'Run Kaplan-Meier Survival Analysis';
    preferredKind = 'survival';
  } else if (/\b(roc|delong|auc)\b/.test(norm)) {
    statSpec = { kind: 'roc', seMethod: 'delong', direction: 'auto', alpha: 0.05 };
    statTitle = 'Run DeLong ROC Curve Analysis';
    preferredKind = 'column';
  } else if (/\bfisher\b/.test(norm)) {
    statSpec = { kind: 'contingency', method: 'fisher_exact', ciMethod: 'baptista_pike', alpha: 0.05 };
    statTitle = "Run Fisher's Exact Test";
    preferredKind = 'contingency';
  } else if (/\bchi[\s-]*square|\bchi2\b/.test(norm)) {
    statSpec = { kind: 'contingency', method: 'chi_square', yatesCorrection: false, alpha: 0.05 };
    statTitle = "Run Pearson's Chi-Square Test";
    preferredKind = 'contingency';
  } else if (/\b(pca|principal\s+component)\b/.test(norm)) {
    statSpec = { kind: 'pca', standardize: true };
    statTitle = 'Run Principal Component Analysis (PCA)';
    preferredKind = 'multiple_variables';
  } else if (/\b(correlat|pearson|spearman|kendall)\b/.test(norm)) {
    const method = /\bspearman\b/.test(norm)
      ? 'spearman'
      : /\bkendall\b/.test(norm)
        ? 'kendall'
        : 'pearson';
    statSpec = { kind: 'correlation', method, fdrAdjust: true, alpha: 0.05 };
    statTitle = `Run ${method[0]!.toUpperCase()}${method.slice(1)} Correlation Matrix (BH-FDR)`;
    preferredKind = 'multiple_variables';
  } else if (/\b(rout|grubbs|outlier)\b/.test(norm)) {
    const isGrubbs = /\bgrubbs\b/.test(norm);
    const qPercent = parseRoutQPercent(norm) ?? 1.0;
    statSpec = isGrubbs
      ? { kind: 'outliers', method: 'grubbs', alpha: 0.05 }
      : { kind: 'outliers', method: 'rout', qPercent };
    statTitle = isGrubbs ? "Run Grubbs' Outlier Screen" : `Run ROUT Outlier Screen (Q = ${qPercent}%)`;
    preferredKind = 'column';
  } else if (/\b(shapiro|normality|homoscedasticity|assumptions|levene|brown[\s-]*forsythe)\b/.test(norm)) {
    statSpec = {
      kind: 'assumptions',
      alpha: 0.05,
      tests: ['shapiro_wilk', 'dagostino_pearson', 'brown_forsythe', 'lognormality'],
    };
    statTitle = 'Run Normality & Variance Assumption Tests';
    preferredKind = 'column';
  } else if (/\b(descriptive|summary\s+stats?)\b/.test(norm)) {
    statSpec = { kind: 'descriptive', alpha: 0.05, ciLevel: 0.95 };
    statTitle = 'Compute Descriptive Statistics';
  }

  if (statSpec) {
    const targetTableId = resolveTargetTableId(norm, workspace, preferredKind);
    return {
      matched: true,
      confidence: 0.94,
      title: statTitle,
      summary: `Execute ${statTitle} on ${targetTableId ? `table "${targetTableId}"` : 'the active table'}.`,
      actionKind: 'run_statistical_test',
      params: {
        tableId: targetTableId,
        analysisSpec: statSpec,
      },
      suggestions: buildContextualSuggestions(workspace, 'run_statistical_test'),
    };
  }

  // 16. View Navigation
  if (/\b(composer|multi[\s-]*panel)\b/.test(norm)) {
    return {
      matched: true,
      confidence: 0.9,
      title: 'Open Multi-Panel Figure Composer',
      summary: 'Switch to the multi-panel journal figure layout composer.',
      actionKind: 'open_view',
      params: { view: 'composer' },
      suggestions: buildContextualSuggestions(workspace, 'open_view'),
    };
  }
  if (/\b(go\s+to|open|show|switch\s+to)\s+(data|table|grid|analysis|results|plot|figure)\b/.test(norm)) {
    const view: ParsedIntentParams['view'] = /\b(data|table|grid)\b/.test(norm)
      ? 'data'
      : /\b(analysis|results)\b/.test(norm)
        ? 'analysis'
        : 'plot';
    return {
      matched: true,
      confidence: 0.88,
      title: `Open ${view[0]!.toUpperCase()}${view.slice(1)} View`,
      summary: `Navigate to the ${view} workspace view.`,
      actionKind: 'open_view',
      params: { view },
      suggestions: buildContextualSuggestions(workspace, 'open_view'),
    };
  }

  return {
    matched: false,
    confidence: 0,
    title: 'Command not recognized locally',
    summary: `Could not match "${raw}" offline. Try one of the suggested scientific commands below.`,
    actionKind: 'unknown',
    params: {},
    suggestions: buildContextualSuggestions(workspace),
  };
}
