import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  type AnalysisSpec,
  type ColumnRepresentation,
  type DataTable,
  type ErrorBarStyle,
  type JournalPresetId,
  type TableKind,
} from '@sigcurve/stat-core';
import {
  buildAiSubscriptionContextPack,
  exportReproducibleCodeBundle,
  JOURNAL_PRESETS,
} from '@sigcurve/stat-data';
import { STUDIO_FIXTURES } from '../store/fixtures';
import { downloadWorkspaceExport, triggerFileDownload } from '../store/importers';
import { resolveStudioContextTargets, useStudio } from '../store/workspaceStore';
import { setPendingElnTarget, type ElnTabId, type NotionSubTabId } from './modals/NotionModal';
import { useToast } from './ToastStack';
import { setPendingGuideChapter } from '../guide/GuideBookModal';
import { copyToClipboard, Icon, type IconName } from './UI';

export interface CommandItem {
  id: string;
  group:
    | 'Switch Workflow View'
    | 'Quick Plot Styles'
    | 'Run Analysis'
    | 'Journal Presets'
    | 'Tools & Export'
    | 'Switch Biomedical Demo Workspace';
  label: string;
  subtitle?: string;
  badge?: string;
  shortcut?: string;
  icon: IconName;
  keywords: string;
  active?: boolean;
  run: () => void;
}

const GROUP_ORDER: ReadonlyArray<CommandItem['group']> = [
  'Switch Workflow View',
  'Quick Plot Styles',
  'Run Analysis',
  'Journal Presets',
  'Tools & Export',
  'Switch Biomedical Demo Workspace',
];

function scoreToken(text: string, token: string): number {
  const idx = text.indexOf(token);
  if (idx === 0) return 100;
  if (idx > 0) {
    const prev = text[idx - 1];
    if (prev === ' ' || prev === '-' || prev === '/' || prev === '·' || prev === '(') {
      return 85;
    }
    return 60 - Math.min(idx, 30) * 0.5;
  }
  // Ordered subsequence fuzzy match
  let ti = 0;
  let streak = 0;
  let score = 0;
  for (let i = 0; i < text.length && ti < token.length; i++) {
    if (text[i] === token[ti]) {
      ti += 1;
      streak += 1;
      score += 10 + streak * 3;
    } else {
      streak = 0;
    }
  }
  return ti === token.length ? Math.min(45, score / Math.max(1, token.length)) : -1;
}

function scoreCommand(item: CommandItem, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 1;
  const tokens = q.split(/\s+/).filter(Boolean);
  const label = item.label.toLowerCase();
  const hay = `${item.label} ${item.subtitle ?? ''} ${item.group} ${item.keywords}`.toLowerCase();

  let total = 0;
  for (const tok of tokens) {
    const labelScore = scoreToken(label, tok);
    if (labelScore >= 0) {
      total += labelScore * 1.6;
      continue;
    }
    const hayScore = scoreToken(hay, tok);
    if (hayScore < 0) return -1;
    total += hayScore;
  }
  return total;
}

function pickTableForKinds(
  tables: readonly DataTable[],
  activeTable: DataTable | undefined,
  preferredKinds: readonly TableKind[],
): DataTable | undefined {
  if (activeTable && preferredKinds.includes(activeTable.kind)) return activeTable;
  const matched = tables.find((t) => preferredKinds.includes(t.kind));
  return matched ?? activeTable ?? tables[0];
}

export function CommandPalette({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const s = useStudio();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const contextTargets = useMemo(
    () =>
      resolveStudioContextTargets({
        workspace: s.workspace,
        section: s.section,
        activeId: s.activeId,
        activeTable: s.activeTable,
        activeTransform: s.activeTransform,
        activeAnalysis: s.activeAnalysis,
        activePlot: s.activePlot,
        activeLayout: s.activeLayout,
        splitView: s.splitView,
        splitTable: s.splitTable,
        splitPlot: s.splitPlot,
      }),
    [
      s.workspace,
      s.section,
      s.activeId,
      s.activeTable,
      s.activeTransform,
      s.activeAnalysis,
      s.activePlot,
      s.activeLayout,
      s.splitView,
      s.splitTable,
      s.splitPlot,
    ],
  );

  const applyPlotStyle = useCallback(
    (rep: ColumnRepresentation, label: string, errorBar?: ErrorBarStyle) => {
      const targetPlot = contextTargets.plot;
      if (!targetPlot) {
        const firstTbl = contextTargets.table;
        if (!firstTbl) {
          toast.warn('Create or import a data table first');
          return;
        }
        const created = s.addPlot(firstTbl.id);
        s.updatePlot(
          created.id,
          (p) => ({ ...p, representation: rep, errorBar: errorBar ?? p.errorBar }),
          `Applied plot style: ${label}`,
        );
        return;
      }

      if (rep === 'superplot') {
        const existingSuper = s.workspace.plots.find((p) => {
          const tbl = s.workspace.tables.find((t) => t.id === p.sourceId);
          return p.representation === 'superplot' || tbl?.kind === 'nested';
        });
        if (existingSuper) {
          s.updatePlot(
            existingSuper.id,
            (p) => ({ ...p, kind: 'superplot', representation: 'superplot' }),
            'Switched plot to First-Class SuperPlot',
          );
          s.setSelection('graphs', existingSuper.id);
          toast.success('Switched to First-Class SuperPlot');
          return;
        }
      }

      s.updatePlot(
        targetPlot.id,
        (p) => ({
          ...p,
          representation: rep,
          errorBar: errorBar ?? p.errorBar,
        }),
        `Applied plot style: ${label}`,
      );
      s.setSelection('graphs', targetPlot.id);
      toast.success(`Plot style: ${label}`);
    },
    [s, toast, contextTargets],
  );

  const applyKaplanMeierStyle = useCallback(() => {
    const existingKm = s.workspace.plots.find((p) => p.kind === 'survival');
    if (existingKm) {
      s.setSelection('graphs', existingKm.id);
      toast.info(`Focused "${existingKm.name}"`);
      return;
    }
    const survTable = s.workspace.tables.find((t) => t.kind === 'survival');
    if (survTable) {
      const created = s.addPlot(survTable.id, { name: 'Kaplan–Meier Survival' });
      s.updatePlot(created.id, (p) => ({ ...p, kind: 'survival' }), 'Switched plot to Kaplan–Meier');
      return;
    }
    s.loadFixture('kaplan-meier-survival');
  }, [s, toast]);

  const runQuickAnalysis = useCallback(
    (label: string, spec: AnalysisSpec, preferredKinds: readonly TableKind[]) => {
      const targetTable = pickTableForKinds(s.workspace.tables, contextTargets.table, preferredKinds);
      if (!targetTable) {
        s.setActiveModal('new-table');
        toast.warn('Create a data table to run an analysis');
        return;
      }
      s.addAnalysis(targetTable.id, label, spec);
    },
    [s, toast, contextTargets.table],
  );

  const applyJournalPreset = useCallback(
    (presetId: JournalPresetId) => {
      const preset = JOURNAL_PRESETS[presetId];
      if (!preset) return;

      if (s.section === 'layouts' && s.activeLayout) {
        s.updateLayout(
          s.activeLayout.id,
          (l) => ({
            ...l,
            journalPreset: presetId,
            widthMm: preset.widthMm,
            heightMm: Math.min(l.heightMm, preset.maxHeightMm),
          }),
          `Applied ${preset.label} (${preset.widthMm} mm)`,
        );
        toast.success(`${preset.label}`, `Layout resized to ${preset.widthMm} mm`);
        return;
      }

      const targetPlot = contextTargets.plot;
      if (targetPlot) {
        const nextHeight = Math.round(Math.min(preset.maxHeightMm, Math.max(54, preset.widthMm * 0.72)));
        s.updatePlot(
          targetPlot.id,
          (p) => ({
            ...p,
            journalPreset: presetId,
            widthMm: preset.widthMm,
            heightMm: nextHeight,
          }),
          `Applied ${preset.label} (${preset.widthMm} mm)`,
        );
        s.setSelection('graphs', targetPlot.id);
        toast.success(`${preset.label}`, `Figure width set to ${preset.widthMm} mm`);
        return;
      }

      const layout = s.addLayout(`${preset.label} Figure`);
      s.updateLayout(layout.id, (l) => ({
        ...l,
        journalPreset: presetId,
        widthMm: preset.widthMm,
      }));
    },
    [s, toast, contextTargets.plot],
  );

  const openElnTarget = useCallback(
    (eln: ElnTabId, notionTab?: NotionSubTabId) => {
      setPendingElnTarget(eln, notionTab);
      s.setActiveModal('notion');
    },
    [s],
  );

  const handleCopyAiContextPack = useCallback(() => {
    const pack = buildAiSubscriptionContextPack(
      { ...s.workspace, computedSnapshot: s.snapshot },
      {
        plotId: contextTargets.linkedPlot?.id,
        tableId: contextTargets.sourceId ?? contextTargets.table?.id,
      },
    );
    void copyToClipboard(pack.prompt).then((ok) => {
      if (ok) {
        toast.success('Copied AI Context Pack', 'Paste directly into Claude.ai, ChatGPT, or Gemini');
      } else if (!s.isOsiMobile) {
        s.setActiveModal('agent-hub');
        toast.info('Opened Agent Hub to copy AI Context Pack');
      } else {
        s.openAssistant('auto-analyze');
        toast.info('Opened Assistant to copy AI Context Pack');
      }
    });
  }, [s, toast, contextTargets]);

  const handleExportReproBundle = useCallback(() => {
    try {
      const bundle = exportReproducibleCodeBundle(
        { ...s.workspace, computedSnapshot: s.snapshot },
        {
          plotId: contextTargets.linkedPlot?.id,
          tableId: contextTargets.sourceId ?? contextTargets.table?.id,
          analysisId: contextTargets.linkedAnalysis?.id,
        },
      );
      triggerFileDownload(bundle.filename, bundle.bytes, bundle.mimeType);
      toast.success(
        'Downloaded Reproducible .zip Bundle',
        `${bundle.filename} (${bundle.files.length} files)`,
      );
    } catch (err) {
      toast.error(`Repro bundle export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [s.workspace, s.snapshot, contextTargets, toast]);

  const handleCloneActiveFamily = useCallback(() => {
    const targetTable = contextTargets.table;
    if (!targetTable) {
      s.setActiveModal('new-table');
      toast.warn('Create or import a data table first');
      return;
    }
    s.cloneFamilyTemplate(targetTable.id);
  }, [s, toast, contextTargets.table]);

  const allCommands = useMemo<CommandItem[]>(() => {
    const activePlot = contextTargets.plot;
    const items: CommandItem[] = [
      // 1. Switch Workflow View
      {
        id: 'view-split',
        group: 'Switch Workflow View',
        label: 'Toggle Live Split View',
        subtitle: s.splitView
          ? 'Return to single-pane Data or Plot view'
          : 'Edit DataGrid on the left while PlotCanvas morphs live on the right',
        badge: s.splitView ? 'Active' : 'Side-by-Side',
        shortcut: '⌘\\',
        icon: 'layout',
        keywords: 'split view side by side live data plot simultaneous dual pane',
        active: s.splitView,
        run: () => s.toggleSplitView(),
      },
      {
        id: 'view-assistant',
        group: 'Switch Workflow View',
        label: 'Open AI Assistant / Reviewer #2',
        subtitle: `Auto-Analyze, integrity score (${s.integrityAudit.score}/100 · Grade ${s.integrityAudit.grade}), figure critique & NL bar`,
        badge: s.integrityAudit.issues.length > 0 ? `${s.integrityAudit.score}/100` : 'Local AI',
        shortcut: '⇧⌘A',
        icon: 'sparkle',
        keywords: 'ai assistant reviewer 2 peer review integrity audit natural language nl chat local',
        active: s.assistantOpen,
        run: () => s.openAssistant('auto-analyze'),
      },
      {
        id: 'view-data',
        group: 'Switch Workflow View',
        label: 'Data Table',
        subtitle: contextTargets.table?.name ?? 'Edit spreadsheet values & exclusions',
        shortcut: '⌘1',
        icon: 'table',
        keywords: 'data grid table spreadsheet cells values exclusions',
        active: s.section === 'tables',
        run: () => {
          const tbl = contextTargets.table;
          if (tbl) {
            s.setSelection('tables', tbl.id);
            toast.info(`Data Table · ${tbl.name}`);
          } else {
            s.setActiveModal('new-table');
          }
        },
      },
      {
        id: 'view-analyze',
        group: 'Switch Workflow View',
        label: 'Analysis Results',
        subtitle: contextTargets.analysis?.name ?? 'Statistical parameters, CIs & assumptions',
        shortcut: '⌘3',
        icon: 'analysis',
        keywords: 'analyze statistics results p-value ic50 anova diagnostics',
        active: s.section === 'analyses',
        run: () => {
          const an = contextTargets.analysis;
          if (an) {
            s.setSelection('analyses', an.id);
            toast.info(`Analysis · ${an.name}`);
          } else {
            s.setActiveModal('analyze');
          }
        },
      },
      {
        id: 'view-plot',
        group: 'Switch Workflow View',
        label: 'Plot Canvas',
        subtitle: activePlot?.name ?? 'Interactive publication figure canvas',
        shortcut: '⌘4',
        icon: 'graph',
        keywords: 'plot graph chart canvas figure svg style',
        active: s.section === 'graphs',
        run: () => {
          if (activePlot) {
            s.setSelection('graphs', activePlot.id);
            toast.info(`Plot Canvas · ${activePlot.name}`);
          } else if (contextTargets.table) {
            s.addPlot(contextTargets.table.id);
          } else {
            s.setActiveModal('new-table');
          }
        },
      },
      {
        id: 'view-compose',
        group: 'Switch Workflow View',
        label: 'Multi-Panel Composer',
        subtitle: s.workspace.layouts[0]?.name ?? 'Arrange a, b, c journal figure panels',
        shortcut: '⌘5',
        icon: 'layout',
        keywords: 'compose layout multi-panel figure panels journal grid',
        active: s.section === 'layouts',
        run: () => {
          const lay = s.activeLayout ?? s.workspace.layouts[0];
          if (lay) {
            s.setSelection('layouts', lay.id);
            toast.info(`Composer · ${lay.name}`);
          } else {
            s.addLayout();
          }
        },
      },

      // 2. Quick Plot Styles
      {
        id: 'style-points-sd',
        group: 'Quick Plot Styles',
        label: 'Points + Mean ± SD',
        subtitle: 'Individual observations overlaid on Mean ± SD',
        badge: 'Recommended',
        icon: 'sparkle',
        keywords: 'scatter dot plot points mean sd weissgerber recommended default',
        active: activePlot?.representation === 'points_mean_sd',
        run: () => applyPlotStyle('points_mean_sd', 'Points + Mean ± SD', 'sd'),
      },
      {
        id: 'style-superplot',
        group: 'Quick Plot Styles',
        label: 'First-Class SuperPlot',
        subtitle: 'Color-coded biological replicates over technical cells (Lord et al.)',
        icon: 'layers',
        keywords: 'superplot nested donors replicates pseudoreplication jcb',
        active: activePlot?.representation === 'superplot',
        run: () => applyPlotStyle('superplot', 'First-Class SuperPlot'),
      },
      {
        id: 'style-bar-points',
        group: 'Quick Plot Styles',
        label: 'Bar + Points',
        subtitle: 'Summary bars with transparent individual data points',
        icon: 'graph',
        keywords: 'bar chart points sd column overlay',
        active: activePlot?.representation === 'bar_points_sd',
        run: () => applyPlotStyle('bar_points_sd', 'Bar + Points (SD)', 'sd'),
      },
      {
        id: 'style-box-points',
        group: 'Quick Plot Styles',
        label: 'Box + Points',
        subtitle: 'Median, IQR quartiles, whiskers & raw observations',
        icon: 'grid',
        keywords: 'boxplot box whisker median iqr quartiles nonparametric',
        active: activePlot?.representation === 'box_points',
        run: () => applyPlotStyle('box_points', 'Box + Points'),
      },
      {
        id: 'style-violin',
        group: 'Quick Plot Styles',
        label: 'Violin + Points',
        subtitle: 'Kernel density distribution with overlaid data points',
        icon: 'activity',
        keywords: 'violin density distribution kde points',
        active: activePlot?.representation === 'violin_points',
        run: () => applyPlotStyle('violin_points', 'Violin + Points'),
      },
      {
        id: 'style-km',
        group: 'Quick Plot Styles',
        label: 'Kaplan–Meier',
        subtitle: 'Step survival curves, censoring ticks & number-at-risk table',
        icon: 'activity',
        keywords: 'kaplan meier km survival hazard oncology risk table censoring',
        active: activePlot?.kind === 'survival',
        run: applyKaplanMeierStyle,
      },

      // 3. Run Analysis
      {
        id: 'run-auto-analyze',
        group: 'Run Analysis',
        label: 'Auto-Analyze Current Table',
        subtitle: 'Inspect structure & assumptions, run optimal test + build publication plot',
        badge: 'Recommended',
        icon: 'sparkle',
        keywords: 'auto analyze automatic smart test optimal statistics 1-click figure',
        run: () => s.runAutoAnalyze(),
      },
      {
        id: 'run-4pl',
        group: 'Run Analysis',
        label: '4PL Dose-Response Fit',
        subtitle: 'IC50 / EC50 with asymmetrical profile-likelihood 95% CIs',
        icon: 'flask',
        keywords: '4pl nonlinear regression nlreg dose response ic50 ec50 hill sigmoid',
        run: () =>
          runQuickAnalysis(
            '4PL Dose–Response (IC50 / EC50)',
            {
              kind: 'nonlinear_regression',
              equationId: 'log_inhibitor_4pl',
              ciMethod: 'profile_likelihood',
              weighting: 'none',
              robustLoss: 'none',
              alpha: 0.05,
            },
            ['xy'],
          ),
      },
      {
        id: 'run-welch-t',
        group: 'Run Analysis',
        label: 'Unpaired / Welch t-test',
        subtitle: 'Unequal-variance t-test, 95% CI & Hedges g effect size',
        icon: 'analysis',
        keywords: 't-test ttest welch unpaired two sample compare groups',
        run: () =>
          runQuickAnalysis(
            "Welch's Unpaired t-Test",
            { kind: 'two_sample_test', method: 'welch_t', alpha: 0.05, tail: 'two_sided' },
            ['column'],
          ),
      },
      {
        id: 'run-one-way-anova',
        group: 'Run Analysis',
        label: 'One-Way ANOVA',
        subtitle: 'Omnibus F-test + exact Tukey HSD multiple comparisons',
        icon: 'analysis',
        keywords: 'one way 1-way anova tukey post-hoc multiple comparisons',
        run: () =>
          runQuickAnalysis(
            '1-Way Ordinary ANOVA (Tukey HSD)',
            {
              kind: 'one_way_anova',
              method: 'ordinary',
              postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
              alpha: 0.05,
            },
            ['column'],
          ),
      },
      {
        id: 'run-nested-anova',
        group: 'Run Analysis',
        label: 'Nested ANOVA',
        subtitle: 'Hierarchical REML biological-replicate df & ICC',
        icon: 'layers',
        keywords: 'nested anova hierarchical reml superplot pseudoreplication icc',
        run: () =>
          runQuickAnalysis(
            'Nested 1-Way ANOVA (REML)',
            {
              kind: 'nested_model',
              method: 'nested_one_way_anova',
              postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
              alpha: 0.05,
            },
            ['nested'],
          ),
      },
      {
        id: 'run-survival',
        group: 'Run Analysis',
        label: 'Survival Log-Rank',
        subtitle: 'Kaplan–Meier curves, Log-rank p-value & Mantel–Haenszel HR',
        icon: 'activity',
        keywords: 'survival log-rank logrank kaplan meier hazard ratio hr',
        run: () =>
          runQuickAnalysis(
            'Kaplan–Meier Survival + Log-Rank',
            { kind: 'survival', comparisonTest: 'log_rank', ciType: 'log_log', alpha: 0.05 },
            ['survival'],
          ),
      },
      {
        id: 'run-roc',
        group: 'Run Analysis',
        label: 'ROC Curve',
        subtitle: 'Exact DeLong AUC 95% CI & Youden J optimal cutoff',
        icon: 'graph',
        keywords: 'roc auc delong sensitivity specificity youden diagnostic biomarker',
        run: () =>
          runQuickAnalysis(
            'ROC Diagnostic Curve (DeLong AUC)',
            { kind: 'roc', seMethod: 'delong', direction: 'auto', alpha: 0.05 },
            ['column'],
          ),
      },
      {
        id: 'open-analyze-dialog',
        group: 'Run Analysis',
        label: 'Open Full Analyze Catalog…',
        subtitle: '5PL, Michaelis–Menten, REML, Mann–Whitney, ROUT, PCA & more',
        icon: 'plus',
        keywords: 'analyze dialog all tests modal equations',
        run: () => s.setActiveModal('analyze'),
      },

      // 4. Journal Presets
      {
        id: 'preset-nature-1col',
        group: 'Journal Presets',
        label: 'Nature 1-col (89 mm)',
        subtitle: 'Single-column Nature / Nature Medicine width',
        badge: '89 mm',
        icon: 'maximize',
        keywords: 'nature 1-col single column 89mm journal preset print',
        run: () => applyJournalPreset('nature-1col'),
      },
      {
        id: 'preset-nature-2col',
        group: 'Journal Presets',
        label: 'Nature 2-col (183 mm)',
        subtitle: 'Full-width double-column Nature figure',
        badge: '183 mm',
        icon: 'maximize',
        keywords: 'nature 2-col double full width 183mm journal preset print',
        run: () => applyJournalPreset('nature-2col'),
      },
      {
        id: 'preset-cell-2col',
        group: 'Journal Presets',
        label: 'Cell 2-col (174 mm)',
        subtitle: 'Full-width Cell Press double-column figure',
        badge: '174 mm',
        icon: 'maximize',
        keywords: 'cell press 2-col double width 174mm journal preset print',
        run: () => applyJournalPreset('cell-2col'),
      },
      {
        id: 'preset-science-1col',
        group: 'Journal Presets',
        label: 'Science 1-col (57 mm)',
        subtitle: 'Compact single-column Science / AAAS figure',
        badge: '57 mm',
        icon: 'maximize',
        keywords: 'science aaas 1-col single column 57mm journal preset print',
        run: () => applyJournalPreset('science-1col'),
      },

      // 5. Tools & Export
      {
        id: 'magic-copy-style',
        group: 'Tools & Export',
        label: 'Style Copy: Copy Graph Style',
        subtitle: 'Copy palette, representation, error bars, font, dimensions & legend style',
        badge: s.copiedPlotStyle ? 'Copied' : 'Style Copy',
        icon: 'wand',
        keywords: 'style copy graph format painter palette font error bar legend',
        run: () => s.copyPlotStyle(),
      },
      {
        id: 'magic-apply-all',
        group: 'Tools & Export',
        label: 'Style Copy: Apply Style to All Graphs',
        subtitle: s.copiedPlotStyle
          ? 'Unify every graph in this workspace with the copied style'
          : 'Copy a graph style first, then unify every graph in 1 click',
        badge: s.copiedPlotStyle ? 'Ready' : 'Style Copy',
        icon: 'wand',
        keywords: 'style copy apply all graphs unify consistent format painter',
        run: () => s.applyCopiedPlotStyle('all'),
      },
      {
        id: 'clone-family',
        group: 'Tools & Export',
        label: 'Clone Family Template (Duplicate Table + Analysis + Graph)',
        subtitle: 'Duplicate current table with all linked transforms, analyses & graphs for repeating plates',
        badge: 'Prism Family',
        icon: 'copy',
        keywords: 'clone duplicate family template repeating plate table analysis graph prism',
        run: handleCloneActiveFamily,
      },
      {
        id: 'copy-ai-context',
        group: 'Tools & Export',
        label: 'Copy AI Context Pack (Claude / ChatGPT / Gemini Web)',
        subtitle: 'Copy compact data, stats, Reviewer #2 & JSON patch schema for any AI subscription',
        badge: 'Zero API Key',
        icon: 'sparkle',
        keywords: 'copy ai context pack claude chatgpt gemini web subscription prompt zero api key patch',
        run: handleCopyAiContextPack,
      },
      {
        id: 'export-repro-zip',
        group: 'Tools & Export',
        label: 'Export Reproducible R/Python .zip Bundle',
        subtitle: 'Download data.csv, analysis.R, analysis.py, figure.svg, methods.txt & batch runner',
        badge: '.zip',
        icon: 'download',
        keywords: 'export reproducible r python zip bundle code data script svg methods batch snakemake',
        run: handleExportReproBundle,
      },
      {
        id: 'export-pzfx',
        group: 'Tools & Export',
        label: 'Export Prism .pzfx Tables (v5–9)',
        subtitle: 'Prism .pzfx / .prism table import/export — save data tables as .pzfx XML',
        badge: '.pzfx',
        icon: 'download',
        keywords: 'save export prism pzfx table xml 5 6 7 8 9 roundtrip',
        run: () => {
          downloadWorkspaceExport(s.workspace, 'pzfx');
          toast.success('Exported Prism .pzfx (v5–9) tables');
        },
      },
      {
        id: 'export-prism',
        group: 'Tools & Export',
        label: 'Export Prism .prism Tables (v10)',
        subtitle: 'Prism .pzfx / .prism table import/export — save data tables as .prism archive',
        badge: '.prism',
        icon: 'download',
        keywords: 'save export prism 10 table archive zip roundtrip',
        run: () => {
          downloadWorkspaceExport(s.workspace, 'prism');
          toast.success('Exported Prism .prism (v10) tables');
        },
      },
      {
        id: 'tool-quick-start',
        group: 'Tools & Export',
        label: 'Quick Start',
        subtitle: 'Show calm 3-choice launcher: New Prism Table, Import File, or Use With Your AI',
        icon: 'sparkle',
        keywords: 'quick start welcome launcher onboarding strip fresh start',
        run: () => {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('sigcurve:open-quick-start'));
          }
        },
      },
      {
        id: 'tool-help-guide',
        group: 'Tools & Export',
        label: 'Quick Guide & Keyboard Shortcuts',
        subtitle: 'Searchable visual guide with 1-click pharmacology demo launchers',
        shortcut: '?',
        icon: 'help',
        keywords: 'help guide shortcuts manual tutorial docs pharma demo learn',
        run: () => s.setActiveModal('help-guide'),
      },
      {
        id: 'tool-check-updates',
        group: 'Tools & Export',
        label: 'Check for Updates',
        subtitle: `Current version v${s.appVersion} · GitHub Releases (respects Strict Offline Mode)`,
        icon: 'download',
        keywords: 'update release version upgrade download github offline',
        run: () => {
          s.setActiveModal('help-guide');
          if (!s.strictOffline) {
            void s.checkForUpdatesNow();
          }
        },
      },
      {
        id: 'tool-critique-figure',
        group: 'Tools & Export',
        label: 'Critique & Auto-Fix Figure',
        subtitle: 'Audit bounding boxes, legend overlap, palette safety & journal sizing',
        badge: 'Reviewer #2',
        icon: 'shield-check',
        keywords: 'critique auto fix figure plot polish overlap legend palette journal reviewer',
        run: () => s.critiqueAndFixActivePlot(),
      },
      {
        id: 'tool-import-instrument',
        group: 'Tools & Export',
        label: 'Import Lab Instrument File (TapeStation / Qubit / NanoDrop / Seahorse / qPCR)',
        subtitle: 'Drop TapeStation CSV/XML, Qubit CSV, NanoDrop TSV, Seahorse XF, Incucyte, Bio-Rad CFX, QuantStudio, or plate reader files for instant plots',
        badge: 'Instant Plot',
        icon: 'upload',
        keywords: 'import lab instrument tapestation qubit nanodrop seahorse xf incucyte biorad cfx quantstudio qpcr bmg biotek gen5 softmax tecan instant plot',
        run: () => s.setActiveModal('import-wizard'),
      },
      {
        id: 'tool-import',
        group: 'Tools & Export',
        label: 'Import File / Prism .pzfx & .prism Tables',
        subtitle: 'Prism .pzfx / .prism table import/export, .xlsx, Tidy CSV, and 11 bench instruments',
        icon: 'upload',
        keywords: 'import open upload prism pzfx table excel csv plate reader qpcr migration',
        run: () => s.setActiveModal('import-wizard'),
      },
      {
        id: 'tool-new-table',
        group: 'Tools & Export',
        label: 'New Data Table',
        subtitle: 'Create any of the 8 Prism-compatible table archetypes',
        icon: 'plus',
        keywords: 'new create table xy column grouped nested survival contingency',
        run: () => s.setActiveModal('new-table'),
      },
      {
        id: 'tool-verify',
        group: 'Tools & Export',
        label: 'Verify Math',
        subtitle: 'Run 45/45 NIST StRD, pharmacology & biostatistics self-test',
        icon: 'shield-check',
        keywords: 'verify math validation nist audit benchmark self test certificate',
        run: () => s.setActiveModal('verify-math'),
      },
      {
        id: 'tool-code',
        group: 'Tools & Export',
        label: 'Eject R / Python Code',
        subtitle: 'Self-contained ggplot2/drc and matplotlib/scipy scripts',
        icon: 'code',
        keywords: 'eject code r python ggplot2 matplotlib scipy reproducible script export',
        run: () => s.setActiveModal('code-eject'),
      },
      {
        id: 'tool-methods',
        group: 'Tools & Export',
        label: 'Copy Methods Paragraph',
        subtitle: 'Publication-ready statistical methods & exclusion disclosures',
        icon: 'file-text',
        keywords: 'methods paragraph prose manuscript copy citations text',
        run: () => s.setActiveModal('methods'),
      },
      {
        id: 'tool-notion',
        group: 'Tools & Export',
        label: 'Multi-ELN Hub (Notion / Obsidian / Benchling / .eln)',
        subtitle: 'Publish to Notion Page/DB, Obsidian, Benchling, eLabFTW, Quarto or LaTeX',
        shortcut: '⌘E',
        icon: 'notion',
        keywords: 'notion eln lab notebook embed markdown publish hub export',
        run: () => openElnTarget('notion'),
      },
      {
        id: 'tool-import-notion',
        group: 'Tools & Export',
        label: 'Import Table from Notion',
        subtitle: 'Paste a Notion Markdown pipe-table or Notion Database JSON into SigCurve',
        icon: 'upload',
        keywords: 'import table from notion markdown database json paste eln',
        run: () => openElnTarget('notion', 'import'),
      },
      {
        id: 'tool-export-obsidian',
        group: 'Tools & Export',
        label: 'Export to Obsidian Vault',
        subtitle: 'YAML frontmatter Markdown, wikilinks (![[figure.svg]]) & callouts',
        badge: 'ELN',
        icon: 'file-text',
        keywords: 'export obsidian vault markdown frontmatter wikilinks eln notes',
        run: () => openElnTarget('obsidian'),
      },
      {
        id: 'tool-export-benchling',
        group: 'Tools & Export',
        label: 'Export to Benchling Notebook',
        subtitle: 'Rich HTML5 entry with inline SVG figure & Benchling REST API JSON',
        badge: 'ELN',
        icon: 'flask',
        keywords: 'export benchling notebook html api json eln biotech',
        run: () => openElnTarget('benchling'),
      },
      {
        id: 'tool-export-elabftw',
        group: 'Tools & Export',
        label: 'Export to eLabFTW / .eln RO-Crate Archive',
        subtitle: 'Standard open .eln ZIP (RO-Crate 1.1) + native eLabFTW JSON',
        badge: '.eln ZIP',
        icon: 'download',
        keywords: 'export elabftw eln ro-crate zip archive rspace labfolder openbis chemotion',
        run: () => openElnTarget('elabftw'),
      },
      {
        id: 'tool-export-quarto-jupyter',
        group: 'Tools & Export',
        label: 'Export to Quarto (.qmd) / Jupyter (.ipynb)',
        subtitle: 'Runnable computational manuscript & nbformat 4.5 notebook',
        badge: 'Notebook',
        icon: 'code',
        keywords: 'export quarto qmd jupyter ipynb notebook python r computational manuscript',
        run: () => openElnTarget('quarto'),
      },
      {
        id: 'tool-export-overleaf',
        group: 'Tools & Export',
        label: 'Export to Overleaf LaTeX',
        subtitle: 'Publication booktabs statistical table, figure environment & methods .tex',
        badge: 'LaTeX',
        icon: 'file-text',
        keywords: 'export overleaf latex tex booktabs manuscript table figure',
        run: () => openElnTarget('overleaf'),
      },
      ...(s.isOsiMobile
        ? [
            {
              id: 'tool-send-figsmith',
              group: 'Tools & Export' as const,
              label: 'Send Figure to FigSmith',
              subtitle: 'Hand off the active publication SVG straight into FigSmith',
              badge: 'Handoff',
              icon: 'external-link' as const,
              keywords: 'figsmith handoff send figure svg plate multi-panel ios',
              run: () => {
                void s.sendFigureToFigSmith();
              },
            },
          ]
        : [
            {
              id: 'tool-agent-hub',
              group: 'Tools & Export' as const,
              label: 'Agent Hub',
              subtitle: 'Live Canvas WS (:47841) & local MCP server (:47842)',
              icon: 'cpu' as const,
              keywords: 'agent hub mcp claude codex cursor live canvas bridge websocket',
              run: () => s.setActiveModal('agent-hub'),
            },
          ]),
      {
        id: 'tool-guide-book',
        group: 'Tools & Export',
        label: 'Open SigCurve Guide Book',
        subtitle: '8-chapter User Manual, Biostatistics Guide, AI Setup & Printable PDF Cheat Sheet',
        badge: 'Handbook',
        icon: 'file-text',
        keywords: 'guide book manual handbook biostatistics tutorial docs ai setup pdf cheat sheet help',
        run: () => {
          setPendingGuideChapter('quickstart');
          s.setActiveModal('guide-book');
        },
      },
      {
        id: 'tool-audit-log',
        group: 'Tools & Export',
        label: 'Audit Log & Guardrails',
        subtitle: 'Inspect provenance trail, exclusions & methodological checks',
        icon: 'history',
        keywords: 'audit log provenance history diagnostics guardrails exclusions',
        run: () => s.setActiveModal('audit-log'),
      },
      {
        id: 'tool-theme',
        group: 'Tools & Export',
        label: 'Toggle Light / Dark Theme',
        subtitle:
          s.theme === 'light'
            ? 'Switch to Dark Graphite Mode (paper stays pure white)'
            : 'Switch to Light Paper Mode',
        badge: s.theme === 'light' ? 'Light' : 'Dark',
        icon: s.theme === 'light' ? 'moon' : 'sun',
        keywords: 'theme light dark graphite paper mode appearance',
        run: () => {
          const next = s.theme === 'light' ? 'dark' : 'light';
          s.setTheme(next);
          toast.info(next === 'dark' ? 'Switched to Dark Graphite Mode' : 'Switched to Light Paper Mode');
        },
      },
    ];

    if (s.canUndo) {
      items.push({
        id: 'tool-undo',
        group: 'Tools & Export',
        label: 'Undo Last Change',
        subtitle: `${s.undoCount} step${s.undoCount === 1 ? '' : 's'} available`,
        shortcut: '⌘Z',
        icon: 'undo',
        keywords: 'undo revert history',
        run: s.undo,
      });
    }
    if (s.canRedo) {
      items.push({
        id: 'tool-redo',
        group: 'Tools & Export',
        label: 'Redo Change',
        subtitle: `${s.redoCount} step${s.redoCount === 1 ? '' : 's'} available`,
        shortcut: '⇧⌘Z',
        icon: 'redo',
        keywords: 'redo forward history',
        run: s.redo,
      });
    }

    // 6. Switch Biomedical Demo Workspace (all 9 fixtures!)
    for (const fixture of STUDIO_FIXTURES) {
      items.push({
        id: `fixture-${fixture.id}`,
        group: 'Switch Biomedical Demo Workspace',
        label: fixture.name,
        subtitle: fixture.description,
        badge: s.activeFixtureId === fixture.id ? 'Active' : fixture.category,
        icon: 'flask',
        keywords: `fixture demo sample workspace biomedical ${fixture.id} ${fixture.category}`,
        active: s.activeFixtureId === fixture.id,
        run: () => s.loadFixture(fixture.id),
      });
    }

    return items;
  }, [
    s,
    toast,
    applyPlotStyle,
    applyKaplanMeierStyle,
    runQuickAnalysis,
    applyJournalPreset,
    openElnTarget,
    handleCopyAiContextPack,
    handleExportReproBundle,
    handleCloneActiveFamily,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) return allCommands;
    return allCommands
      .map((item) => ({ item, score: scoreCommand(item, q) }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);
  }, [allCommands, query]);

  const groupedSections = useMemo(() => {
    const q = query.trim();
    if (q) {
      // Preserve relevance ranking while grouping cleanly by first appearance
      const byGroup = new Map<CommandItem['group'], CommandItem[]>();
      for (const item of filtered) {
        const list = byGroup.get(item.group);
        if (list) list.push(item);
        else byGroup.set(item.group, [item]);
      }
      return Array.from(byGroup.entries()).map(([group, items]) => ({ group, items }));
    }
    return GROUP_ORDER.map((group) => ({
      group,
      items: filtered.filter((item) => item.group === group),
    })).filter((sec) => sec.items.length > 0);
  }, [filtered, query]);

  const flatOrdered = useMemo(
    () => groupedSections.flatMap((sec) => sec.items),
    [groupedSections],
  );

  // Reset state and auto-focus input whenever opened
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIndex(0);
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  // Keep selected index within bounds when query changes
  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  // Scroll highlighted option into view cleanly
  useEffect(() => {
    if (!open) return;
    const activeItem = flatOrdered[selectedIndex];
    if (!activeItem || !listRef.current) return;
    const node = listRef.current.querySelector<HTMLElement>(
      `[data-cmdk-index="${selectedIndex}"]`,
    );
    node?.scrollIntoView({ block: 'nearest' });
  }, [open, selectedIndex, flatOrdered]);

  // Intercept Escape before studio-level modal handler when palette is open
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => window.removeEventListener('keydown', onWindowKeyDown, true);
  }, [open, onClose]);

  const executeItem = useCallback(
    (item: CommandItem | undefined) => {
      if (!item) return;
      onClose();
      item.run();
    },
    [onClose],
  );

  const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatOrdered.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % flatOrdered.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatOrdered.length > 0) {
        setSelectedIndex((prev) => (prev - 1 + flatOrdered.length) % flatOrdered.length);
      }
    } else if (e.key === 'Home') {
      e.preventDefault();
      setSelectedIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      if (flatOrdered.length > 0) setSelectedIndex(flatOrdered.length - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      executeItem(flatOrdered[selectedIndex]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  if (!open) return null;

  const activeItem = flatOrdered[selectedIndex];
  let runningIdx = 0;

  return (
    <div
      className="sc-cmdk-backdrop"
      data-testid="command-palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="sc-cmdk-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command Palette"
        data-testid="command-palette"
      >
        <div className="sc-cmdk-header">
          <span style={{ color: 'var(--mute)', display: 'inline-flex' }}>
            <Icon name="search" size={16} />
          </span>
          <input
            ref={inputRef}
            type="text"
            className="sc-cmdk-input"
            role="combobox"
            aria-expanded="true"
            aria-controls="sc-cmdk-listbox"
            aria-activedescendant={activeItem ? `cmdk-opt-${activeItem.id}` : undefined}
            aria-label="Search commands, plots, analyses, presets, and fixtures"
            data-testid="command-palette-input"
            placeholder="Type a command, plot style, analysis, journal preset, or fixture…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
          />
          {query && (
            <button
              type="button"
              className="sc-btn sc-btn-ghost sc-btn-icon"
              aria-label="Clear search"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              style={{ width: 22, height: 22, minWidth: 22, minHeight: 22 }}
            >
              <Icon name="close" size={12} />
            </button>
          )}
          <kbd className="sc-cmdk-kbd">Esc</kbd>
        </div>

        <div
          ref={listRef}
          id="sc-cmdk-listbox"
          role="listbox"
          className="sc-cmdk-list"
          data-testid="command-palette-list"
        >
          {groupedSections.length === 0 ? (
            <div className="sc-cmdk-empty">
              No matching actions for <strong style={{ color: 'var(--ink)' }}>“{query}”</strong>
            </div>
          ) : (
            groupedSections.map((sec) => (
              <div key={sec.group} role="group" aria-label={sec.group}>
                <div className="sc-cmdk-group">{sec.group}</div>
                {sec.items.map((item) => {
                  const idx = runningIdx;
                  runningIdx += 1;
                  const isSelected = idx === selectedIndex;
                  return (
                    <button
                      key={item.id}
                      id={`cmdk-opt-${item.id}`}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-selected={isSelected ? 'true' : undefined}
                      data-cmdk-index={idx}
                      data-testid={`cmdk-item-${item.id}`}
                      className={`sc-cmdk-item ${isSelected ? 'active' : ''}`}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => executeItem(item)}
                    >
                      <span className="sc-cmdk-item-main">
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            width: 24,
                            height: 24,
                            borderRadius: 6,
                            background: isSelected ? 'var(--active)' : 'var(--panel)',
                            color: isSelected ? 'var(--accent)' : 'var(--mute)',
                            flexShrink: 0,
                          }}
                        >
                          <Icon name={item.icon} size={14} />
                        </span>
                        <span
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            minWidth: 0,
                            flex: 1,
                            gap: 1,
                          }}
                        >
                          <span className="sc-cmdk-item-title">{item.label}</span>
                          {item.subtitle && (
                            <span className="sc-cmdk-item-sub">{item.subtitle}</span>
                          )}
                        </span>
                      </span>
                      <span className="sc-row" style={{ gap: 6, flexShrink: 0 }}>
                        {item.badge && (
                          <span
                            className={`sc-badge ${
                              item.active || item.badge === 'Recommended' ? 'sc-badge-accent' : ''
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                        {item.shortcut && <kbd className="sc-cmdk-kbd">{item.shortcut}</kbd>}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="sc-cmdk-footer">
          <span className="sc-row" style={{ gap: 10 }}>
            <span className="sc-row" style={{ gap: 4 }}>
              <kbd className="sc-cmdk-kbd">↑</kbd>
              <kbd className="sc-cmdk-kbd">↓</kbd>
              <span>Navigate</span>
            </span>
            <span className="sc-row" style={{ gap: 4 }}>
              <kbd className="sc-cmdk-kbd">↵</kbd>
              <span>Run</span>
            </span>
            <span className="sc-row" style={{ gap: 4 }}>
              <kbd className="sc-cmdk-kbd">Esc</kbd>
              <span>Close</span>
            </span>
          </span>
          <span>
            {flatOrdered.length} action{flatOrdered.length === 1 ? '' : 's'}
          </span>
        </div>
      </div>
    </div>
  );
}
