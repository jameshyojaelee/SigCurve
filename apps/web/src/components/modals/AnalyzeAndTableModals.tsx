import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  classifyProvenanceEntry,
  countActiveExclusions,
  listEquations,
  type AnalysisSpec,
  type DataTable,
  type EquationId,
  type SubcolumnFormat,
  type TableKind,
} from '@sigcurve/stat-core';
import { toSchemaEquationId } from '@sigcurve/stat-data';
import { resolveStudioContextTargets, useStudio } from '../../store/workspaceStore';
import { copyToClipboard, Icon, Modal } from '../UI';

export interface SelectableColumn {
  id: string;
  name: string;
}

/**
 * Numeric columns / groups / series a test can run on. IDs match the ones the DAG evaluator filters by.
 * Correlation and PCA also treat the X column of an XY table as a variable, so it is listed for them.
 */
export function listSelectableColumns(
  table: DataTable | undefined,
  specKind?: AnalysisSpec['kind'],
): SelectableColumn[] {
  switch (table?.kind) {
    case 'column':
      return table.columns.map((c) => ({ id: c.id, name: c.name }));
    case 'multiple_variables':
      return table.columns.filter((c) => c.kind === 'numeric').map((c) => ({ id: c.id, name: c.name }));
    case 'grouped':
    case 'nested':
      return table.groups.map((g) => ({ id: g.id, name: g.name }));
    case 'xy': {
      const series = table.series.map((sr) => ({ id: sr.id, name: sr.name }));
      return specKind === 'correlation' || specKind === 'pca'
        ? [{ id: '__x__', name: table.xTitle || 'X' }, ...series]
        : series;
    }
    default:
      return [];
  }
}

export interface ColumnPair {
  a: string;
  b: string;
}

/** Fill any missing side with the first column distinct from its partner (same rule as the evaluator). */
export function resolveColumnPair(cols: readonly SelectableColumn[], a?: string, b?: string): ColumnPair {
  const resolvedA = a || cols.find((c) => c.id !== b)?.id || '';
  return { a: resolvedA, b: b || cols.find((c) => c.id !== resolvedA)?.id || '' };
}

/** Change one side of the pair; picking the other side's column swaps the two. */
export function pickColumnPair(pair: ColumnPair, side: 'a' | 'b', id: string): ColumnPair {
  if (side === 'a') return { a: id, b: id === pair.b ? pair.a : pair.b };
  return { a: id === pair.a ? pair.b : pair.a, b: id };
}

export type ColumnSubsetSpec = Extract<AnalysisSpec, { columnIds?: string[] }>;

/** Fewest columns a multi-column analysis can run on, or null when it takes no column subset. */
export function minColumnsForSpec(kind: AnalysisSpec['kind']): number | null {
  switch (kind) {
    case 'one_way_anova':
    case 'correlation':
    case 'pca':
      return 2;
    case 'one_sample_test':
    case 'descriptive':
    case 'assumptions':
    case 'outliers':
      return 1;
    default:
      return null;
  }
}

/** Selected IDs in table order, or undefined for "all" so columns added later are included. */
export function normalizeColumnIds(
  cols: readonly SelectableColumn[],
  selected: ReadonlySet<string>,
): string[] | undefined {
  const ids = cols.filter((c) => selected.has(c.id)).map((c) => c.id);
  return ids.length === cols.length ? undefined : ids;
}

export function ColumnSelect({
  cols,
  value,
  onChange,
  label,
  testId,
}: {
  cols: readonly SelectableColumn[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  testId: string;
}) {
  return (
    <select
      className="sc-select"
      aria-label={label}
      title={`${label}: ${cols.find((c) => c.id === value)?.name || 'missing column'}`}
      data-testid={testId}
      style={{ maxWidth: 180 }}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {!cols.some((c) => c.id === value) && (
        <option value={value} disabled>
          Missing column
        </option>
      )}
      {cols.map((c, i) => (
        <option key={c.id} value={c.id}>
          {c.name || `Column ${i + 1}`}
        </option>
      ))}
    </select>
  );
}

export function ColumnChips({
  cols,
  selected,
  min,
  onChange,
  testIdPrefix,
  lockedId,
}: {
  cols: readonly SelectableColumn[];
  selected: ReadonlySet<string>;
  min: number;
  onChange: (columnIds: string[] | undefined) => void;
  testIdPrefix: string;
  /** Column that must stay included (the post-hoc control group). */
  lockedId?: string;
}) {
  const count = cols.filter((c) => selected.has(c.id)).length;
  return (
    <>
      <div className="sc-row" style={{ gap: 6, overflowX: 'auto', minWidth: 0, flex: 1 }}>
        {cols.map((c, i) => {
          const on = selected.has(c.id);
          const isControl = on && c.id === lockedId;
          const locked = isControl || (on && count <= min);
          return (
            <button
              key={c.id}
              type="button"
              className={`sc-chip ${on ? 'active' : ''}`}
              style={{ flexShrink: 0 }}
              aria-pressed={on}
              disabled={locked}
              data-testid={`${testIdPrefix}-column-chip-${c.id}`}
              title={
                isControl
                  ? 'This is the post-hoc control group, so it must stay included'
                  : locked
                    ? `This analysis needs at least ${min} column${min === 1 ? '' : 's'}`
                    : on
                      ? 'Click to leave this column out'
                      : 'Click to include this column'
              }
              onClick={() => {
                const next = new Set(selected);
                if (on) next.delete(c.id);
                else next.add(c.id);
                onChange(normalizeColumnIds(cols, next));
              }}
            >
              {on && <Icon name="check" size={11} />}
              {c.name || `Column ${i + 1}`}
            </button>
          );
        })}
      </div>
      {count < cols.length && (
        <button
          type="button"
          className="sc-btn sc-btn-sm"
          style={{ flexShrink: 0 }}
          data-testid={`${testIdPrefix}-columns-select-all`}
          onClick={() => onChange(undefined)}
        >
          Select All
        </button>
      )}
    </>
  );
}

type AnalysisGroupKey = 'compare' | 'curve' | 'survival_diag';

interface AnalysisPresetOption {
  id: string;
  label: string;
  shortTitle: string;
  subtitle: string;
  group: AnalysisGroupKey;
  glyph: 'curve' | 'bars' | 'nested' | 'matrix' | 'survival' | 'roc' | 'qc';
  buildSpec: () => AnalysisSpec;
}

const ANALYSIS_GROUP_META: Array<{ key: AnalysisGroupKey; title: string }> = [
  { key: 'compare', title: 'Compare Groups' },
  { key: 'curve', title: 'Curve Fitting' },
  { key: 'survival_diag', title: 'Survival & Diagnostics' },
];

function canonicalizeEquationId(id: EquationId): EquationId {
  return toSchemaEquationId(id);
}

const ANALYSIS_PRESETS: AnalysisPresetOption[] = [
  {
    id: 'nlreg_4pl',
    label: '4PL Variable Slope Dose–Response (IC50 / EC50)',
    shortTitle: '4PL Dose–Response',
    subtitle: 'IC50 / EC50 · Profile-likelihood CI',
    group: 'curve',
    glyph: 'curve',
    buildSpec: () => ({
      kind: 'nonlinear_regression',
      equationId: canonicalizeEquationId('log_inhibitor_4pl'),
      ciMethod: 'profile_likelihood',
      weighting: 'none',
      robustLoss: 'none',
      alpha: 0.05,
    }),
  },
  {
    id: 'nlreg_5pl',
    label: '5PL Asymmetric Sigmoidal Dose–Response',
    shortTitle: '5PL Asymmetric Sigmoid',
    subtitle: 'Richards 5-parameter asymmetric fit',
    group: 'curve',
    glyph: 'curve',
    buildSpec: () => ({
      kind: 'nonlinear_regression',
      equationId: canonicalizeEquationId('asymmetric_5pl'),
      ciMethod: 'profile_likelihood',
      alpha: 0.05,
    }),
  },
  {
    id: 'nlreg_mm',
    label: 'Michaelis–Menten Enzyme Kinetics (Vmax, Km)',
    shortTitle: 'Michaelis–Menten',
    subtitle: 'Enzyme saturation · Vmax & Km',
    group: 'curve',
    glyph: 'curve',
    buildSpec: () => ({
      kind: 'nonlinear_regression',
      equationId: canonicalizeEquationId('michaelis_menten'),
      ciMethod: 'profile_likelihood',
      alpha: 0.05,
    }),
  },
  {
    id: 'two_sample_welch',
    label: "Welch's Unpaired t-Test (Unequal Variances)",
    shortTitle: "Welch's t-Test",
    subtitle: '2 groups · Unequal variances',
    group: 'compare',
    glyph: 'bars',
    buildSpec: () => ({ kind: 'two_sample_test', method: 'welch_t', alpha: 0.05, tail: 'two_sided' }),
  },
  {
    id: 'two_sample_mw',
    label: 'Mann–Whitney U Test (Exact / Tie-Corrected)',
    shortTitle: 'Mann–Whitney U',
    subtitle: '2 groups · Nonparametric ranks',
    group: 'compare',
    glyph: 'bars',
    buildSpec: () => ({ kind: 'two_sample_test', method: 'mann_whitney', alpha: 0.05, tail: 'two_sided' }),
  },
  {
    id: 'one_way_anova',
    label: '1-Way Ordinary ANOVA + Tukey HSD',
    shortTitle: '1-Way ANOVA',
    subtitle: '3+ groups · Tukey HSD post-hoc',
    group: 'compare',
    glyph: 'bars',
    buildSpec: () => ({
      kind: 'one_way_anova',
      method: 'ordinary',
      postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    }),
  },
  {
    id: 'one_way_kw',
    label: "Kruskal–Wallis + Dunn's Post-Hoc",
    shortTitle: 'Kruskal–Wallis',
    subtitle: '3+ groups · Dunn rank post-hoc',
    group: 'compare',
    glyph: 'bars',
    buildSpec: () => ({
      kind: 'one_way_anova',
      method: 'kruskal_wallis',
      postHoc: { method: 'dunn', family: 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    }),
  },
  {
    id: 'two_way_anova',
    label: '2-Way Ordinary ANOVA (Type III SS)',
    shortTitle: '2-Way ANOVA',
    subtitle: 'Row × Column · Type III SS',
    group: 'compare',
    glyph: 'matrix',
    buildSpec: () => ({
      kind: 'two_way_anova',
      method: 'ordinary_type3',
      postHoc: { method: 'tukey', family: 'within_rows', alpha: 0.05 },
      alpha: 0.05,
    }),
  },
  {
    id: 'reml_mixed',
    label: 'REML Mixed-Effects Model (Handles Missing RM Cells)',
    shortTitle: 'REML Mixed-Effects',
    subtitle: 'Missing-cell RM · Satterthwaite df',
    group: 'compare',
    glyph: 'matrix',
    buildSpec: () => ({
      kind: 'reml_mixed',
      design: 'two_way_rm_row',
      dfMethod: 'satterthwaite',
      postHoc: { method: 'sidak', family: 'within_rows', alpha: 0.05 },
      alpha: 0.05,
    }),
  },
  {
    id: 'nested_anova',
    label: 'Nested 1-Way ANOVA (Anti-Pseudoreplication)',
    shortTitle: 'Nested 1-Way ANOVA',
    subtitle: 'Biological-level df · SuperPlot ICC',
    group: 'compare',
    glyph: 'nested',
    buildSpec: () => ({
      kind: 'nested_model',
      method: 'nested_one_way_anova',
      postHoc: { method: 'tukey', family: 'all_pairs', alpha: 0.05 },
      alpha: 0.05,
    }),
  },
  {
    id: 'survival',
    label: 'Kaplan–Meier Survival + Log-Rank & Hazard Ratio',
    shortTitle: 'Kaplan–Meier Survival',
    subtitle: 'Log-rank p-value & hazard ratio',
    group: 'survival_diag',
    glyph: 'survival',
    buildSpec: () => ({ kind: 'survival', comparisonTest: 'log_rank', ciType: 'log_log', alpha: 0.05 }),
  },
  {
    id: 'roc',
    label: 'ROC Diagnostic Curve (DeLong AUC & Youden J)',
    shortTitle: 'ROC Diagnostic Curve',
    subtitle: 'DeLong AUC CI & Youden cutoff',
    group: 'survival_diag',
    glyph: 'roc',
    buildSpec: () => ({ kind: 'roc', seMethod: 'delong', direction: 'auto', alpha: 0.05 }),
  },
  {
    id: 'contingency',
    label: 'Contingency Table (Fisher Exact & Baptista-Pike OR)',
    shortTitle: 'Fisher Exact / OR',
    subtitle: 'R × C counts · Baptista-Pike CI',
    group: 'survival_diag',
    glyph: 'matrix',
    buildSpec: () => ({ kind: 'contingency', method: 'fisher_exact', ciMethod: 'baptista_pike', alpha: 0.05 }),
  },
  {
    id: 'correlation',
    label: 'Correlation Matrix (Pearson / Spearman + BH-FDR)',
    shortTitle: 'Correlation Matrix',
    subtitle: 'Pearson / Spearman · BH-FDR q',
    group: 'survival_diag',
    glyph: 'matrix',
    buildSpec: () => ({ kind: 'correlation', method: 'pearson', fdrAdjust: true, alpha: 0.05 }),
  },
  {
    id: 'pca',
    label: 'Principal Component Analysis (Standardized SVD)',
    shortTitle: 'PCA (SVD)',
    subtitle: 'Scores, loadings & scree variance',
    group: 'survival_diag',
    glyph: 'roc',
    buildSpec: () => ({ kind: 'pca', standardize: true, maxComponents: 4 }),
  },
  {
    id: 'assumptions',
    label: 'Normality & Variance Assumptions Battery',
    shortTitle: 'Assumptions Battery',
    subtitle: 'Shapiro-Wilk & Brown-Forsythe',
    group: 'survival_diag',
    glyph: 'qc',
    buildSpec: () => ({ kind: 'assumptions', alpha: 0.05 }),
  },
  {
    id: 'rout_outliers',
    label: 'ROUT Outlier Detection (Motulsky & Brown, Q = 1%)',
    shortTitle: 'ROUT Outliers',
    subtitle: 'Q = 1% · Non-destructive flagging',
    group: 'survival_diag',
    glyph: 'qc',
    buildSpec: () => ({ kind: 'outliers', method: 'rout', qPercent: 1.0 }),
  },
  {
    id: 'descriptive',
    label: 'Descriptive Statistics (Mean, SD, SEM, 95% CI, Median/IQR)',
    shortTitle: 'Descriptive Stats',
    subtitle: 'Mean, SD, SEM, Median & IQR',
    group: 'survival_diag',
    glyph: 'qc',
    buildSpec: () => ({ kind: 'descriptive', ciLevel: 0.95 }),
  },
];

function recommendedPresetIdsForKind(kind?: TableKind): string[] {
  switch (kind) {
    case 'xy':
      return ['nlreg_4pl', 'nlreg_5pl', 'nlreg_mm'];
    case 'nested':
      return ['nested_anova', 'assumptions', 'descriptive'];
    case 'grouped':
      return ['reml_mixed', 'two_way_anova', 'assumptions'];
    case 'survival':
      return ['survival', 'descriptive'];
    case 'contingency':
      return ['contingency', 'descriptive'];
    case 'multiple_variables':
      return ['pca', 'correlation', 'descriptive'];
    case 'parts_of_whole':
      return ['contingency', 'descriptive'];
    case 'column':
    default:
      return ['one_way_anova', 'two_sample_welch', 'one_way_kw'];
  }
}

function AnalysisGlyph({ kind, active }: { kind: AnalysisPresetOption['glyph']; active: boolean }) {
  const stroke = active ? 'var(--accent)' : 'var(--mute)';
  const accent = active ? 'var(--accent)' : 'var(--fit)';
  return (
    <svg width="24" height="20" viewBox="0 0 24 20" fill="none" aria-hidden style={{ flexShrink: 0 }}>
      {kind === 'curve' && (
        <>
          <path d="M3 16.5H21" stroke={stroke} strokeWidth="1.2" opacity="0.45" />
          <path d="M4 15C8.5 15 10 5 14 5C17 5 18 5 20.5 5" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="11.5" cy="10" r="2.2" fill="var(--elev)" stroke={accent} strokeWidth="1.5" />
        </>
      )}
      {kind === 'bars' && (
        <>
          <path d="M3 16.5H21" stroke={stroke} strokeWidth="1.2" opacity="0.45" />
          <line x1="7" y1="6.5" x2="7" y2="14.5" stroke={stroke} strokeWidth="1.3" />
          <line x1="5" y1="10.5" x2="9" y2="10.5" stroke={accent} strokeWidth="2" strokeLinecap="round" />
          <circle cx="7" cy="8" r="1.3" fill={accent} />
          <line x1="17" y1="4" x2="17" y2="12" stroke={stroke} strokeWidth="1.3" />
          <line x1="15" y1="7.5" x2="19" y2="7.5" stroke={accent} strokeWidth="2" strokeLinecap="round" />
          <circle cx="17" cy="5.5" r="1.3" fill={accent} />
        </>
      )}
      {kind === 'nested' && (
        <>
          <circle cx="6.5" cy="12" r="1.4" fill={stroke} opacity="0.45" />
          <circle cx="9.2" cy="10.5" r="1.4" fill={stroke} opacity="0.45" />
          <circle cx="7.8" cy="11.2" r="2.4" fill="var(--elev)" stroke={accent} strokeWidth="1.6" />
          <circle cx="15.2" cy="7.2" r="1.4" fill={stroke} opacity="0.45" />
          <circle cx="17.8" cy="8.6" r="1.4" fill={stroke} opacity="0.45" />
          <circle cx="16.5" cy="7.8" r="2.4" fill="var(--elev)" stroke={accent} strokeWidth="1.6" />
        </>
      )}
      {kind === 'matrix' && (
        <>
          <rect x="3.5" y="3.5" width="7" height="5.5" rx="1.2" stroke={accent} strokeWidth="1.4" />
          <rect x="13.5" y="3.5" width="7" height="5.5" rx="1.2" stroke={stroke} strokeWidth="1.4" />
          <rect x="3.5" y="11" width="7" height="5.5" rx="1.2" stroke={stroke} strokeWidth="1.4" />
          <rect x="13.5" y="11" width="7" height="5.5" rx="1.2" stroke={accent} strokeWidth="1.4" />
        </>
      )}
      {kind === 'survival' && (
        <>
          <path d="M3 4.5H8V8.5H13.5V12.5H18.5V15.5H21" stroke={accent} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="11" y1="7" x2="11" y2="10" stroke={stroke} strokeWidth="1.4" />
          <line x1="16" y1="11" x2="16" y2="14" stroke={stroke} strokeWidth="1.4" />
        </>
      )}
      {kind === 'roc' && (
        <>
          <line x1="4" y1="16" x2="20" y2="4" stroke={stroke} strokeWidth="1.1" strokeDasharray="2 2" opacity="0.55" />
          <path d="M4 16C5 8 9.5 4.8 20 4" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="9.2" cy="7.2" r="2" fill={accent} />
        </>
      )}
      {kind === 'qc' && (
        <>
          <path d="M12 3L19 5.8V10.5C19 14.1 16 16.5 12 17.6C8 16.5 5 14.1 5 10.5V5.8L12 3Z" stroke={stroke} strokeWidth="1.4" />
          <path d="M9 10.4L11 12.4L15.2 8.2" stroke={accent} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
    </svg>
  );
}

export function AnalyzeDialog({ close }: { close: () => void }) {
  const s = useStudio();
  const contextTargets = resolveStudioContextTargets({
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
  });
  const defaultSource =
    s.activeTransform?.id ??
    s.activeTable?.id ??
    contextTargets.sourceId ??
    contextTargets.table?.id ??
    '';
  const [sourceId, setSourceId] = useState(defaultSource);

  const selectedTable = useMemo(
    () =>
      s.resolvedTables[sourceId] ??
      s.workspace.tables.find((t) => t.id === sourceId),
    [s.resolvedTables, s.workspace.tables, sourceId],
  );

  const recommendedIds = useMemo(
    () => recommendedPresetIdsForKind(selectedTable?.kind),
    [selectedTable?.kind],
  );

  const [selectedPreset, setSelectedPreset] = useState<string>(
    () => recommendedPresetIdsForKind(selectedTable?.kind)[0] ?? 'one_way_anova',
  );
  const [customEquationId, setCustomEquationId] = useState<EquationId>(() =>
    canonicalizeEquationId('log_inhibitor_4pl'),
  );

  const [pairPick, setPairPick] = useState<Partial<ColumnPair>>({});
  /** Picked columns for multi-column tests; null means every column. */
  const [columnPick, setColumnPick] = useState<string[] | null>(null);

  const preset = ANALYSIS_PRESETS.find((p) => p.id === selectedPreset) ?? ANALYSIS_PRESETS[0];
  const presetKind = useMemo(() => preset.buildSpec().kind, [preset]);
  const equations = listEquations();
  const recommendedPresets = useMemo(
    () =>
      recommendedIds
        .map((id) => ANALYSIS_PRESETS.find((p) => p.id === id))
        .filter((p): p is AnalysisPresetOption => Boolean(p)),
    [recommendedIds],
  );

  const handleSourceChange = (nextId: string) => {
    setSourceId(nextId);
    setPairPick({});
    setColumnPick(null);
    const tbl = s.resolvedTables[nextId] ?? s.workspace.tables.find((t) => t.id === nextId);
    const nextRecs = recommendedPresetIdsForKind(tbl?.kind);
    if (nextRecs[0]) setSelectedPreset(nextRecs[0]);
  };

  // Picks are re-checked against the live columns, so a stale or repeated ID can never reach a spec.
  const pairCols = useMemo(() => listSelectableColumns(selectedTable), [selectedTable]);
  const pair = useMemo(() => {
    const valid = (id?: string) => (pairCols.some((c) => c.id === id) ? id : undefined);
    return resolveColumnPair(pairCols, valid(pairPick.a), valid(pairPick.b));
  }, [pairCols, pairPick]);

  const resolveSubset = useCallback(
    (kind: AnalysisSpec['kind']) => {
      const cols = listSelectableColumns(selectedTable, kind);
      const min = minColumnsForSpec(kind) ?? 1;
      const picked = columnPick ? cols.filter((c) => columnPick.includes(c.id)) : cols;
      // A pick made for another test can be too small for this one: fall back to every column.
      const active = picked.length >= min ? picked : cols;
      return { cols, min, selected: new Set(active.map((c) => c.id)) };
    },
    [selectedTable, columnPick],
  );

  const runPreset = useCallback(
    (opt: AnalysisPresetOption) => {
      if (!sourceId) return;
      let spec = opt.buildSpec();
      if (spec.kind === 'nonlinear_regression') {
        const targetEq = opt.id === 'nlreg_4pl' ? customEquationId : spec.equationId;
        spec = { ...spec, equationId: canonicalizeEquationId(targetEq) };
      } else if (spec.kind === 'reml_mixed' && selectedTable?.kind === 'column') {
        spec = {
          ...spec,
          design: 'one_way_rm',
          postHoc: { method: 'tukey', family: 'all_pairs', alpha: spec.alpha ?? 0.05 },
        };
      } else if (spec.kind === 'two_sample_test' && pairCols.length >= 2) {
        spec = { ...spec, groupAId: pair.a, groupBId: pair.b };
      } else if (spec.kind === 'roc' && pairCols.length >= 2) {
        spec = { ...spec, controlColumnId: pair.a, caseColumnId: pair.b };
      } else if (minColumnsForSpec(spec.kind) !== null) {
        const { cols, selected } = resolveSubset(spec.kind);
        const columnIds = normalizeColumnIds(cols, selected);
        if (columnIds) spec = { ...spec, columnIds } as ColumnSubsetSpec;
      }
      s.addAnalysis(sourceId, opt.label, spec);
      close();
    },
    [sourceId, customEquationId, selectedTable?.kind, pairCols, pair, resolveSubset, s, close],
  );

  const handleRun = useCallback(() => runPreset(preset), [runPreset, preset]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === 'Enter') {
        const tag = (e.target as HTMLElement | null)?.tagName ?? '';
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          handleRun();
        } else if (tag !== 'SELECT' && tag !== 'BUTTON' && tag !== 'TEXTAREA') {
          e.preventDefault();
          handleRun();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close, handleRun]);

  const renderCard = (opt: AnalysisPresetOption, badge?: string, recommended?: boolean) => {
    const active = selectedPreset === opt.id;
    return (
      <button
        key={opt.id}
        type="button"
        className={`sc-choice-card ${recommended ? 'recommended' : ''} ${active ? 'active' : ''}`}
        aria-pressed={active}
        data-testid={`analyze-preset-${opt.id}`}
        title={`${opt.label} — click to select, double-click or press Enter again to run`}
        onClick={() => setSelectedPreset(opt.id)}
        onDoubleClick={() => {
          setSelectedPreset(opt.id);
          runPreset(opt);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && active) {
            e.preventDefault();
            handleRun();
          }
        }}
      >
        <div className="sc-spread" style={{ width: '100%', gap: 6 }}>
          <span className="sc-choice-card-icon">
            <AnalysisGlyph kind={opt.glyph} active={active} />
          </span>
          {badge && <span className="sc-badge sc-badge-accent sc-badge-pill">{badge}</span>}
        </div>
        <span className="sc-choice-card-title">{opt.shortTitle}</span>
        <span className="sc-choice-card-sub">{opt.subtitle}</span>
      </button>
    );
  };

  const renderColumnPicker = () => {
    if (presetKind === 'two_sample_test' || presetKind === 'roc') {
      const isRoc = presetKind === 'roc';
      const labelA = isRoc ? 'Control Column' : 'Group A';
      const labelB = isRoc ? 'Case Column' : 'Group B';
      return (
        <>
          <strong style={{ fontSize: 12, color: 'var(--ink)' }}>Compare Columns</strong>
          <div className="sc-row" style={{ gap: 8, minWidth: 0 }}>
            <span className="sc-section-muted">{labelA}</span>
            <ColumnSelect
              cols={pairCols}
              value={pair.a}
              label={labelA}
              testId={isRoc ? 'analyze-roc-control-select' : 'analyze-group-a-select'}
              onChange={(id) => setPairPick(pickColumnPair(pair, 'a', id))}
            />
            <span className="sc-section-muted">vs</span>
            <span className="sc-section-muted">{labelB}</span>
            <ColumnSelect
              cols={pairCols}
              value={pair.b}
              label={labelB}
              testId={isRoc ? 'analyze-roc-case-select' : 'analyze-group-b-select'}
              onChange={(id) => setPairPick(pickColumnPair(pair, 'b', id))}
            />
          </div>
        </>
      );
    }
    if (minColumnsForSpec(presetKind) !== null) {
      const { cols, min, selected } = resolveSubset(presetKind);
      return (
        <>
          <strong style={{ fontSize: 12, color: 'var(--ink)', flexShrink: 0 }}>
            Columns to Analyze ({selected.size}/{cols.length})
          </strong>
          <ColumnChips
            cols={cols}
            selected={selected}
            min={min}
            testIdPrefix="analyze"
            onChange={(ids) => setColumnPick(ids ?? null)}
          />
        </>
      );
    }
    return <span className="sc-section-muted">{preset.shortTitle} has no column picker</span>;
  };

  return (
    <Modal
      id="analyze-dialog"
      title="Run Analysis"
      wide
      close={close}
      footer={
        <>
          <button
            type="button"
            className="sc-btn"
            title="Close without adding an analysis (Esc)"
            onClick={close}
          >
            Cancel
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            data-testid="analyze-run-btn"
            title="Run the selected statistical test or curve fit (Enter)"
            disabled={!sourceId}
            onClick={handleRun}
          >
            Run {preset.shortTitle}
          </button>
        </>
      }
    >
      {/* Source Picker Bar */}
      <div
        className="sc-spread"
        style={{
          padding: '8px 12px',
          borderRadius: 6,
          background: 'var(--panel)',
          border: '1px solid var(--edge)',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div className="sc-row" style={{ gap: 8 }}>
          <Icon name="table" size={14} />
          <strong style={{ fontSize: 12, color: 'var(--ink)' }}>Source Data</strong>
          {selectedTable && <span className="sc-badge">{selectedTable.kind}</span>}
        </div>
        <select
          className="sc-select"
          aria-label="Data table or transform source"
          style={{ minWidth: 240 }}
          value={sourceId}
          onChange={(e) => handleSourceChange(e.target.value)}
        >
          {s.workspace.tables.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({t.kind})
            </option>
          ))}
          {s.workspace.transforms.map((tr) => (
            <option key={tr.id} value={tr.id}>
              Transform: {tr.name}
            </option>
          ))}
        </select>
      </div>

      {/* Recommended for this table */}
      <section data-testid="analyze-recommended" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="sc-row" style={{ gap: 6 }}>
          <Icon name="sparkle" size={13} />
          <span className="sc-section-muted" style={{ color: 'var(--accent)' }}>
            Recommended for this table
          </span>
        </div>
        <div className="sc-card-grid cols-3">
          {recommendedPresets.map((opt, idx) => renderCard(opt, idx === 0 ? 'Best match' : undefined, true))}
        </div>
      </section>

      {/* Column picker. Always takes up the same height, so selecting a card never moves the
          cards below it between the two clicks of a double-click. */}
      {pairCols.length >= 2 && selectedPreset !== 'nlreg_4pl' && (
        <div
          className="sc-spread"
          data-testid="analyze-column-picker"
          style={{
            height: 48,
            flexShrink: 0,
            padding: '0 12px',
            borderRadius: 6,
            background: 'var(--active)',
            border: '1px solid var(--accent)',
            gap: 10,
          }}
        >
          {renderColumnPicker()}
        </div>
      )}

      {/* Equation Selector for 4PL / 25+ Model Catalog */}
      {selectedPreset === 'nlreg_4pl' && (
        <div
          className="sc-spread"
          style={{
            padding: '8px 12px',
            borderRadius: 6,
            background: 'var(--active)',
            border: '1px solid var(--accent)',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <strong style={{ fontSize: 12, color: 'var(--ink)' }}>Curve Model (25+ Catalog)</strong>
          <select
            className="sc-select"
            aria-label="Curve equation model"
            style={{ minWidth: 260 }}
            value={canonicalizeEquationId(customEquationId)}
            onChange={(e) => setCustomEquationId(canonicalizeEquationId(e.target.value as EquationId))}
          >
            {equations.map((eq) => (
              <option key={eq.id} value={eq.id}>
                {eq.name} ({eq.category})
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Grouped Visual Cards */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {ANALYSIS_GROUP_META.map((grp) => {
          const items = ANALYSIS_PRESETS.filter((p) => p.group === grp.key);
          return (
            <section key={grp.key} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <span className="sc-section-muted">{grp.title}</span>
              <div className="sc-card-grid">
                {items.map((opt) => renderCard(opt))}
              </div>
            </section>
          );
        })}
      </div>
    </Modal>
  );
}

interface TableArchetypeMeta {
  kind: TableKind;
  title: string;
  subtitle: string;
  tooltip: string;
  renderIcon: (active: boolean) => ReactNode;
}

const TABLE_ARCHETYPES: TableArchetypeMeta[] = [
  {
    kind: 'xy',
    title: 'XY',
    subtitle: 'XY · Dose-response / ELISA',
    tooltip: 'Numeric X vs replicate Y curves for IC50, ELISA, kinetics, and PK decay',
    renderIcon: (active) => {
      const c = active ? 'var(--accent)' : 'var(--fit)';
      const m = active ? 'var(--accent)' : 'var(--mute)';
      return (
        <svg width="32" height="22" viewBox="0 0 32 22" fill="none" aria-hidden>
          <path d="M4 3V18H29" stroke={m} strokeWidth="1.2" opacity="0.55" />
          <path d="M6 16C11 16 13 6 18 6C21.5 6 24 6 27 6" stroke={c} strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="10" cy="14.5" r="1.5" fill={c} />
          <circle cx="15.5" cy="9.2" r="1.5" fill={c} />
          <circle cx="22.5" cy="6" r="1.5" fill={c} />
        </svg>
      );
    },
  },
  {
    kind: 'column',
    title: 'Column',
    subtitle: 'Column · 1-way groups / t-test',
    tooltip: 'Independent or paired group columns for t-tests, before–after plots, and 1-way ANOVA',
    renderIcon: (active) => {
      const c = active ? 'var(--accent)' : 'var(--fit)';
      const m = active ? 'var(--accent)' : 'var(--mute)';
      return (
        <svg width="32" height="22" viewBox="0 0 32 22" fill="none" aria-hidden>
          <path d="M4 18H28" stroke={m} strokeWidth="1.2" opacity="0.55" />
          <line x1="9" y1="8" x2="9" y2="16" stroke={m} strokeWidth="1.2" />
          <line x1="6.5" y1="12" x2="11.5" y2="12" stroke={c} strokeWidth="2" strokeLinecap="round" />
          <circle cx="9" cy="9.5" r="1.4" fill={c} />
          <line x1="16" y1="5" x2="16" y2="13" stroke={m} strokeWidth="1.2" />
          <line x1="13.5" y1="9" x2="18.5" y2="9" stroke={c} strokeWidth="2" strokeLinecap="round" />
          <circle cx="16" cy="6.5" r="1.4" fill={c} />
          <line x1="23" y1="7" x2="23" y2="15" stroke={m} strokeWidth="1.2" />
          <line x1="20.5" y1="11" x2="25.5" y2="11" stroke={c} strokeWidth="2" strokeLinecap="round" />
          <circle cx="23" cy="13.2" r="1.4" fill={c} />
        </svg>
      );
    },
  },
  {
    kind: 'grouped',
    title: 'Grouped',
    subtitle: 'Grouped · 2-way row × col',
    tooltip: 'Two-factor matrix for 2-way ANOVA, REML mixed-effects, and grouped comparisons',
    renderIcon: (active) => {
      const c = active ? 'var(--accent)' : 'var(--fit)';
      const m = active ? 'var(--accent)' : 'var(--mute)';
      return (
        <svg width="32" height="22" viewBox="0 0 32 22" fill="none" aria-hidden>
          <path d="M4 18H28" stroke={m} strokeWidth="1.2" opacity="0.55" />
          <rect x="6" y="10" width="4" height="8" rx="1" fill={c} opacity="0.85" />
          <rect x="11" y="6" width="4" height="12" rx="1" fill={m} opacity="0.45" />
          <rect x="18" y="8" width="4" height="10" rx="1" fill={c} opacity="0.85" />
          <rect x="23" y="4" width="4" height="14" rx="1" fill={m} opacity="0.45" />
        </svg>
      );
    },
  },
  {
    kind: 'nested',
    title: 'Nested / SuperPlot',
    subtitle: 'Nested · SuperPlot / Donors',
    tooltip: 'Biological donors with technical replicates for nested ANOVA and SuperPlots',
    renderIcon: (active) => {
      const c = active ? 'var(--accent)' : 'var(--fit)';
      const m = active ? 'var(--accent)' : 'var(--mute)';
      return (
        <svg width="32" height="22" viewBox="0 0 32 22" fill="none" aria-hidden>
          <circle cx="8" cy="13.5" r="1.3" fill={m} opacity="0.45" />
          <circle cx="11.5" cy="12" r="1.3" fill={m} opacity="0.45" />
          <circle cx="9.8" cy="15.5" r="1.3" fill={m} opacity="0.45" />
          <circle cx="9.8" cy="13.3" r="2.6" fill="var(--elev)" stroke={c} strokeWidth="1.6" />
          <circle cx="20.5" cy="7.5" r="1.3" fill={m} opacity="0.45" />
          <circle cx="24" cy="9" r="1.3" fill={m} opacity="0.45" />
          <circle cx="22.2" cy="5.5" r="1.3" fill={m} opacity="0.45" />
          <circle cx="22.2" cy="7.5" r="2.6" fill="var(--elev)" stroke={c} strokeWidth="1.6" />
        </svg>
      );
    },
  },
  {
    kind: 'survival',
    title: 'Survival',
    subtitle: 'Survival · Kaplan–Meier / HR',
    tooltip: 'Time-to-event and censoring codes (1=event, 0=censored) for survival curves',
    renderIcon: (active) => {
      const c = active ? 'var(--accent)' : 'var(--fit)';
      const m = active ? 'var(--accent)' : 'var(--mute)';
      return (
        <svg width="32" height="22" viewBox="0 0 32 22" fill="none" aria-hidden>
          <path d="M4 3V18H28" stroke={m} strokeWidth="1.2" opacity="0.55" />
          <path d="M4 5H11V9H17V13H23V16H27" stroke={c} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="14" y1="7.5" x2="14" y2="10.5" stroke={m} strokeWidth="1.4" />
          <line x1="20" y1="11.5" x2="20" y2="14.5" stroke={m} strokeWidth="1.4" />
        </svg>
      );
    },
  },
  {
    kind: 'contingency',
    title: 'Contingency',
    subtitle: 'Contingency · 2×2 Fisher / OR',
    tooltip: 'Row × column count table for Fisher exact test, Chi-square, and odds ratios',
    renderIcon: (active) => {
      const c = active ? 'var(--accent)' : 'var(--fit)';
      const m = active ? 'var(--accent)' : 'var(--mute)';
      return (
        <svg width="32" height="22" viewBox="0 0 32 22" fill="none" aria-hidden>
          <rect x="5" y="3.5" width="9.5" height="6.5" rx="1.2" fill={c} opacity="0.22" stroke={c} strokeWidth="1.3" />
          <rect x="17.5" y="3.5" width="9.5" height="6.5" rx="1.2" stroke={m} strokeWidth="1.3" />
          <rect x="5" y="12" width="9.5" height="6.5" rx="1.2" stroke={m} strokeWidth="1.3" />
          <rect x="17.5" y="12" width="9.5" height="6.5" rx="1.2" fill={c} opacity="0.22" stroke={c} strokeWidth="1.3" />
        </svg>
      );
    },
  },
  {
    kind: 'parts_of_whole',
    title: 'Parts of Whole',
    subtitle: 'Parts · Donut / proportions',
    tooltip: 'Categorical counts or fractions for donut charts and stacked proportion bars',
    renderIcon: (active) => {
      const c = active ? 'var(--accent)' : 'var(--fit)';
      const m = active ? 'var(--accent)' : 'var(--mute)';
      return (
        <svg width="32" height="22" viewBox="0 0 32 22" fill="none" aria-hidden>
          <circle cx="16" cy="11" r="7.5" stroke={m} strokeWidth="3.2" opacity="0.32" />
          <path d="M16 3.5A7.5 7.5 0 0 1 23.1 13.4" stroke={c} strokeWidth="3.2" strokeLinecap="round" />
        </svg>
      );
    },
  },
  {
    kind: 'multiple_variables',
    title: 'Multi-Variable',
    subtitle: 'Multi-Var · Tidy PCA / corr',
    tooltip: 'Tidy rows-as-samples table for standardized PCA and correlation matrices',
    renderIcon: (active) => {
      const c = active ? 'var(--accent)' : 'var(--fit)';
      const m = active ? 'var(--accent)' : 'var(--mute)';
      return (
        <svg width="32" height="22" viewBox="0 0 32 22" fill="none" aria-hidden>
          <rect x="4.5" y="3.5" width="23" height="15" rx="2" stroke={m} strokeWidth="1.2" opacity="0.6" />
          <line x1="4.5" y1="8.5" x2="27.5" y2="8.5" stroke={m} strokeWidth="1.1" opacity="0.45" />
          <line x1="12" y1="3.5" x2="12" y2="18.5" stroke={m} strokeWidth="1.1" opacity="0.45" />
          <line x1="20" y1="3.5" x2="20" y2="18.5" stroke={m} strokeWidth="1.1" opacity="0.45" />
          <circle cx="8.2" cy="13.5" r="1.4" fill={c} />
          <circle cx="16" cy="11.5" r="1.4" fill={c} />
          <circle cx="23.8" cy="15" r="1.4" fill={c} />
        </svg>
      );
    },
  },
];

export function NewTableModal({ close }: { close: () => void }) {
  const s = useStudio();
  const [kind, setKind] = useState<TableKind>('column');
  const [name, setName] = useState('');
  const [prefillSampleData, setPrefillSampleData] = useState(false);
  const [replicateCount, setReplicateCount] = useState(3);
  const [subcolumnFormat, setSubcolumnFormat] =
    useState<Exclude<SubcolumnFormat, 'mean_ci_n'>>('replicates');

  const supportsSubcolumnFormat = kind === 'xy' || kind === 'grouped';
  const supportsReplicates =
    (supportsSubcolumnFormat && subcolumnFormat === 'replicates') || kind === 'nested';

  const handleCreate = useCallback(
    (targetKind: TableKind = kind) => {
      s.createTable(targetKind, name, {
        prefillSampleData,
        replicateCount,
        subcolumnFormat,
      });
      close();
    },
    [s, kind, name, prefillSampleData, replicateCount, subcolumnFormat, close],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === 'Enter') {
        const tag = (e.target as HTMLElement | null)?.tagName ?? '';
        if (e.metaKey || e.ctrlKey) {
          e.preventDefault();
          handleCreate(kind);
        } else if (tag !== 'BUTTON' && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault();
          handleCreate(kind);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close, handleCreate, kind]);

  return (
    <Modal
      id="new-table-modal"
      title="New Data Table"
      close={close}
      footer={
        <>
          <button
            type="button"
            className="sc-btn"
            title="Cancel creating a new table (Esc)"
            onClick={close}
          >
            Cancel
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            data-testid="new-table-create-btn"
            title="Create the selected Prism data table (Enter)"
            onClick={() => handleCreate(kind)}
          >
            Create {TABLE_ARCHETYPES.find((a) => a.kind === kind)?.title} Table
          </button>
        </>
      }
    >
      <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
        <strong style={{ color: 'var(--ink)' }}>Table Name</strong>
        <input
          className="sc-input"
          placeholder="Optional title (auto-named if blank)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleCreate(kind);
            }
          }}
        />
      </label>

      {/* 2 × 4 Visual Card Grid for all 8 Prism Table Archetypes */}
      <div className="sc-card-grid cols-4" data-testid="new-table-grid">
        {TABLE_ARCHETYPES.map((arch) => {
          const active = kind === arch.kind;
          return (
            <button
              key={arch.kind}
              type="button"
              className={`sc-choice-card ${active ? 'active' : ''}`}
              aria-pressed={active}
              data-testid={`table-archetype-${arch.kind}`}
              title={arch.tooltip}
              onClick={() => setKind(arch.kind)}
              onDoubleClick={() => handleCreate(arch.kind)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && active) {
                  e.preventDefault();
                  handleCreate(arch.kind);
                }
              }}
            >
              <span className="sc-choice-card-icon" style={{ width: 38, height: 28 }}>
                {arch.renderIcon(active)}
              </span>
              <span className="sc-choice-card-title">{arch.title}</span>
              <span className="sc-choice-card-sub">{arch.subtitle}</span>
            </button>
          );
        })}
      </div>

      {/* Prism Table Entry Options: Subcolumn Format, Replicates 1..6 & Blank vs Sample Toggle */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          padding: '10px 12px',
          borderRadius: 6,
          background: 'var(--panel)',
          border: '1px solid var(--edge)',
          fontSize: 12,
        }}
      >
        {supportsSubcolumnFormat && (
          <div className="sc-spread" style={{ gap: 10, flexWrap: 'wrap' }}>
            <strong style={{ color: 'var(--ink)' }}>Y Subcolumns</strong>
            <select
              className="sc-select"
              aria-label="Y subcolumn entry format"
              data-testid="new-table-subcol-format"
              value={subcolumnFormat}
              onChange={(e) =>
                setSubcolumnFormat(e.target.value as Exclude<SubcolumnFormat, 'mean_ci_n'>)
              }
            >
              <option value="replicates">Replicates (side-by-side)</option>
              <option value="mean_sd_n">Mean ± SD, N</option>
              <option value="mean_sem_n">Mean ± SEM, N</option>
            </select>
          </div>
        )}

        {supportsReplicates && (
          <div className="sc-spread" style={{ gap: 10, flexWrap: 'wrap' }}>
            <strong style={{ color: 'var(--ink)' }}>
              {kind === 'nested' ? 'Biological Replicates / Donors' : 'Replicate Subcolumns'}
            </strong>
            <select
              className="sc-select"
              aria-label="Replicate count"
              data-testid="new-table-replicates-select"
              value={replicateCount}
              onChange={(e) => setReplicateCount(Number(e.target.value))}
            >
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n} {kind === 'nested' ? (n === 1 ? 'donor' : 'donors') : n === 1 ? 'replicate' : 'replicates'}
                </option>
              ))}
            </select>
          </div>
        )}

        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            cursor: 'pointer',
            color: 'var(--text)',
          }}
        >
          <input
            type="checkbox"
            data-testid="new-table-prefill-checkbox"
            checked={prefillSampleData}
            onChange={(e) => setPrefillSampleData(e.target.checked)}
          />
          <span>Pre-fill sample data</span>
          <span style={{ color: 'var(--mute)', fontSize: 11 }}>
            (unchecked creates blank cells ready to paste)
          </span>
        </label>
      </div>
    </Modal>
  );
}

export function AuditLogModal({ close }: { close: () => void }) {
  const s = useStudio();
  const [lockNote, setLockNote] = useState(s.workspace.reproducibilityLock?.note ?? '');
  const [copiedDisclosure, setCopiedDisclosure] = useState(false);

  // Keep lock note synced when switching studies or locking/unlocking externally
  useEffect(() => {
    setLockNote(s.workspace.reproducibilityLock?.note ?? '');
  }, [s.workspace.id, s.workspace.reproducibilityLock?.lockedAt, s.workspace.reproducibilityLock?.note]);

  const totalEx = s.workspace.tables.reduce((acc, t) => acc + countActiveExclusions(t), 0);
  const repro = s.reproducibilitySummary;
  const lock = repro.lockVerification;
  const hasAiDataRisk =
    repro.aiDataMutations.length > 0 ||
    repro.aiExclusionMutations.length > 0 ||
    repro.aiTransformMutations.length > 0 ||
    repro.aiUnclassifiedActions.length > 0;

  const isVerifying = s.computing && !s.snapshotFresh;
  const lockBadgeClass = isVerifying
    ? ''
    : s.evaluationFailed
      ? 'sc-badge-warn'
      : lock.status === 'verified' || lock.status === 'verified_numeric'
        ? lock.provenanceIntact
          ? 'sc-badge-success'
          : 'sc-badge-warn'
        : lock.status === 'unlocked'
          ? ''
          : 'sc-badge-warn';

  const lockStatusLabel = isVerifying
    ? 'Verifying snapshot…'
    : s.evaluationFailed
      ? 'Unable to verify (compute error)'
      : lock.status === 'verified'
        ? `Verified against locked v${lock.lockedEngineVersion}`
        : lock.status === 'verified_numeric'
          ? `Numerically equivalent to locked v${lock.lockedEngineVersion}`
          : lock.status === 'data_modified'
            ? `Data Modified since v${lock.lockedEngineVersion} lock`
            : lock.status === 'analysis_modified'
              ? `Analysis/Transform Modified since v${lock.lockedEngineVersion} lock`
              : lock.status === 'results_drifted'
                ? `Results Drifted since v${lock.lockedEngineVersion} lock`
                : lock.status === 'invalid_lock'
                  ? 'Invalid / Inconsistent Lock'
                  : 'Snapshot Unlocked';

  const handleCopyDisclosure = async () => {
    const ok = await copyToClipboard(repro.disclosureStatement);
    if (!ok) {
      s.notify('Clipboard copy blocked — please copy the disclosure text manually');
      return;
    }
    setCopiedDisclosure(true);
    window.setTimeout(() => setCopiedDisclosure(false), 1800);
    s.notify('Copied manuscript reproducibility & AI disclosure');
  };

  return (
    <Modal id="audit-log-modal" title="Audit Trail & Reproducibility" wide close={close}>
      {/* Compact KPI Header Strip */}
      <div className="sc-row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <span className={`sc-badge ${s.snapshot.diagnostics.length === 0 ? 'sc-badge-success' : 'sc-badge-warn'}`}>
          {s.snapshot.diagnostics.length} guardrail finding(s)
        </span>
        <span className={`sc-badge ${lockBadgeClass}`} data-testid="audit-lock-status-badge">
          {lockStatusLabel}
        </span>
        <span
          className={`sc-badge ${hasAiDataRisk ? 'sc-badge-warn' : ''}`}
          data-testid="audit-ai-integrity-badge"
        >
          {hasAiDataRisk
            ? `AI log: ${repro.aiDataMutations.length} data / ${repro.aiExclusionMutations.length} excl. / ${repro.aiTransformMutations.length} transform / ${repro.aiUnclassifiedActions.length} other`
            : 'No AI data/transform edits logged'}
        </span>
        <span className="sc-badge">{s.workspace.provenance.length} audit entries</span>
        <span className="sc-badge sc-badge-fit">{totalEx} active exclusion(s)</span>
      </div>

      {/* Study Snapshot Lock & Cross-Version Verification */}
      <div className="sc-card" data-testid="audit-snapshot-lock-card">
        <div className="sc-card-head">
          <span className="sc-card-title">Study Snapshot Lock (Unsigned SHA-256 Checksum)</span>
          <span className="sc-mono" style={{ fontSize: 11, color: 'var(--mute)' }}>
            Engine v{repro.engineVersion}
          </span>
        </div>
        <div className="sc-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12, color: 'var(--text)' }}>
            {isVerifying
              ? 'Recomputing statistics before verifying snapshot digests…'
              : s.evaluationFailed
                ? 'Last evaluation failed — resolve analysis errors before verifying snapshot.'
                : lock.summary}
          </div>
          <div
            className="sc-row sc-mono"
            style={{ flexWrap: 'wrap', gap: 10, fontSize: 11, color: 'var(--mute)' }}
          >
            <span>Table Digest: {repro.rawDataSha256.slice(0, 16)}…</span>
            <span>Results Digest: {repro.resultsSha256.slice(0, 16)}…</span>
            {lock.lockedAt && (
              <span>Locked: {lock.lockedAt.slice(0, 19).replace('T', ' ')} UTC</span>
            )}
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--mute)' }}>
            Unsigned integrity checksum (not a 21 CFR Part 11 e-signature). For tamper-evident publishing, anchor the exported Repro .zip SHA-256 in Zenodo, OSF, or your ELN.
          </div>
          <div className="sc-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input
              type="text"
              className="sc-input"
              aria-label="Snapshot lock note"
              data-testid="snapshot-lock-note"
              value={lockNote}
              onChange={(e) => setLockNote(e.target.value)}
              placeholder="Optional note (e.g., Nature submission v1, internal review copy)"
              style={{ flex: '1 1 220px', fontSize: 12 }}
            />
            <button
              type="button"
              className="sc-btn sc-btn-sm sc-btn-primary"
              data-testid="snapshot-lock-btn"
              onClick={() => s.lockStudySnapshot(lockNote)}
            >
              {lock.locked ? 'Re-Lock Snapshot' : 'Lock Study Snapshot'}
            </button>
            {lock.locked && (
              <button
                type="button"
                className="sc-btn sc-btn-sm"
                data-testid="snapshot-unlock-btn"
                onClick={() => s.unlockStudySnapshot()}
              >
                Unlock
              </button>
            )}
          </div>
        </div>
      </div>

      {/* AI vs. User Provenance & Reproducibility Disclosure */}
      <div className="sc-card" data-testid="audit-repro-integrity-card">
        <div className="sc-card-head">
          <span className="sc-card-title">Reproducibility &amp; AI Activity Log Summary</span>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            data-testid="audit-copy-disclosure-btn"
            onClick={() => void handleCopyDisclosure()}
          >
            <Icon name={copiedDisclosure ? 'check' : 'copy'} size={12} />
            <span>{copiedDisclosure ? 'Copied ✓' : 'Copy Disclosure'}</span>
          </button>
        </div>
        <div className="sc-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="sc-row" style={{ flexWrap: 'wrap', gap: 8, fontSize: 11 }}>
            <span className="sc-badge">User: {repro.actorCounts.user}</span>
            <span className="sc-badge">AI Agent: {repro.actorCounts.agent}</span>
            <span className="sc-badge">Importer: {repro.actorCounts.importer}</span>
            <span className="sc-badge">System: {repro.actorCounts.system}</span>
          </div>
          <div
            data-testid="audit-disclosure-statement"
            style={{
              fontSize: 11.5,
              lineHeight: 1.45,
              padding: '8px 10px',
              borderRadius: 5,
              border: '1px solid var(--edge)',
              background: 'var(--panel)',
              color: 'var(--text)',
            }}
          >
            {repro.disclosureStatement}
          </div>
        </div>
      </div>

      <div className="sc-card">
        <div className="sc-card-head">
          <span className="sc-card-title">Methodological Guardrails</span>
        </div>
        <div className="sc-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {s.snapshot.diagnostics.length === 0 ? (
            <span style={{ fontSize: 12, color: 'var(--mute)' }}>All methodological checks passed.</span>
          ) : (
            s.snapshot.diagnostics.map((d) => (
              <div
                key={d.id}
                className="sc-spread"
                style={{ padding: '8px 10px', border: '1px solid var(--edge)', borderRadius: 5 }}
              >
                <div style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 12, color: 'var(--ink)' }}>{d.title}</strong>
                  <div style={{ fontSize: 11, color: 'var(--mute)' }}>{d.message}</div>
                </div>
                {d.quickFix && (
                  <button
                    type="button"
                    className="sc-btn sc-btn-sm sc-btn-primary"
                    onClick={() => s.applyGuardrailFix(d)}
                  >
                    {d.quickFix.label}
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      <div className="sc-card">
        <div className="sc-card-head">
          <span className="sc-card-title">Provenance History</span>
        </div>
        <div style={{ maxHeight: '30dvh', overflowY: 'auto' }}>
          <table className="sc-stat-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Actor</th>
                <th>Scope</th>
                <th>Action</th>
                <th>Summary</th>
              </tr>
            </thead>
            <tbody>
              {[...s.workspace.provenance].reverse().map((p) => {
                const scope = classifyProvenanceEntry(p);
                const isRisk =
                  p.actor === 'agent' &&
                  (scope === 'raw_data' ||
                    scope === 'exclusion' ||
                    scope === 'transform' ||
                    scope === 'unknown');
                return (
                  <tr key={p.id}>
                    <td className="sc-mono" style={{ fontSize: 11 }}>{p.timestamp.slice(0, 19).replace('T', ' ')}</td>
                    <td>
                      <span className={`sc-badge ${p.actor === 'agent' ? 'sc-badge-fit' : ''}`}>
                        {p.actor}
                      </span>
                    </td>
                    <td>
                      <span className={`sc-badge ${isRisk ? 'sc-badge-warn' : ''}`}>
                        {scope}
                      </span>
                    </td>
                    <td className="sc-mono" style={{ fontSize: 11 }}>{p.action}</td>
                    <td>{p.summary}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
}
