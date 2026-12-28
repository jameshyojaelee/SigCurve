import { useMemo, useState } from 'react';
import {
  summarizeCellAnnotations,
  type CensoredSubstitutionRule,
  type TransformNode,
  type TransformStep,
} from '@sigcurve/stat-core';
import { useStudio } from '../store/workspaceStore';
import { buildGridColumns, DataGrid, getRawCellValue } from './DataGrid';
import { Icon } from './UI';

const PREVIEW_ROW_LIMIT = 8;

interface StepOptionMeta {
  kind: TransformStep['kind'];
  label: string;
  hint: string;
}

const STEP_OPTIONS: readonly StepOptionMeta[] = [
  { kind: 'log10', label: 'Log₁₀(X / Y)', hint: 'Base-10 log scale' },
  { kind: 'ln', label: 'Natural Log (ln)', hint: 'Base-e log scale' },
  { kind: 'normalize_0_100', label: 'Normalize 0–100%', hint: 'Scale min to max' },
  { kind: 'baseline_subtract', label: 'Baseline Subtract', hint: 'Offset or % change' },
  { kind: 'fold_change', label: 'Fold-Change', hint: 'Ratio vs control' },
  { kind: 'ddCt', label: 'qPCR ΔΔCt', hint: 'Livak 2^(−ΔΔCt)' },
  { kind: 'handle_censored', label: 'Handle Censored / BLQ', hint: 'LOD/2, LOD/√2, LOD, custom' },
  { kind: 'prune_rows', label: 'Prune Rows', hint: 'Drop missing or slice' },
  { kind: 'formula_col', label: 'Formula Column', hint: 'Safe fx expression' },
];

function createDefaultStep(kind: TransformStep['kind']): TransformStep {
  const id = `step-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
  switch (kind) {
    case 'log10':
      return { id, kind: 'log10', target: 'x' };
    case 'ln':
      return { id, kind: 'ln', target: 'y' };
    case 'normalize_0_100':
      return {
        id,
        kind: 'normalize_0_100',
        zeroDef: 'smallest_in_series',
        hundredDef: 'largest_in_series',
        outputScale: 'percent',
      };
    case 'baseline_subtract':
      return { id, kind: 'baseline_subtract', mode: 'subtract', baselineSource: 'first_row' };
    case 'fold_change':
      return { id, kind: 'fold_change', controlSource: 'first_column', log2Output: false };
    case 'ddCt':
      return { id, kind: 'ddCt', efficiency: 2.0, outputMode: 'fold_change' };
    case 'handle_censored':
      return { id, kind: 'handle_censored', leftRule: 'half_limit', rightRule: 'exclude' };
    case 'prune_rows':
      return { id, kind: 'prune_rows', mode: 'drop_missing' };
    case 'formula_col':
      return { id, kind: 'formula_col', outputColumnName: 'Derived', expression: 'y * 2' };
  }
}

function targetLabel(target: 'x' | 'y' | 'both' | 'columns'): string {
  switch (target) {
    case 'x':
      return 'X';
    case 'y':
      return 'Y';
    case 'both':
      return 'X & Y';
    case 'columns':
      return 'All Cols';
  }
}

function getStepTitle(step: TransformStep): string {
  switch (step.kind) {
    case 'log10':
      return `Log10(${targetLabel(step.target)})`;
    case 'ln':
      return `ln(${targetLabel(step.target)})`;
    case 'normalize_0_100':
      return step.outputScale === 'fraction' ? 'Normalize 0–1' : 'Normalize 0–100%';
    case 'baseline_subtract':
      return step.mode === 'ratio'
        ? 'Baseline Ratio'
        : step.mode === 'percent_change'
          ? '% Change'
          : 'Baseline Subtract';
    case 'fold_change':
      return step.log2Output ? 'Log₂ Fold-Change' : 'Fold-Change';
    case 'ddCt':
      return 'qPCR ΔΔCt';
    case 'handle_censored':
      return 'Handle Censored / BLQ';
    case 'prune_rows':
      return 'Prune Rows';
    case 'formula_col':
      return `fx · ${step.outputColumnName || 'Derived'}`;
  }
}

function formatCensoredRuleShort(rule: CensoredSubstitutionRule | undefined, fallback?: number): string {
  switch (rule) {
    case 'half_limit':
      return 'LOD / 2';
    case 'limit_div_sqrt2':
      return 'LOD / √2';
    case 'limit':
      return 'LOD';
    case 'zero':
      return '0';
    case 'constant':
      return fallback !== undefined ? String(fallback) : 'Constant';
    case 'exclude':
    default:
      return 'Exclude (NA)';
  }
}

function getStepSummary(step: TransformStep): string {
  switch (step.kind) {
    case 'log10':
      return `Base-10 log on ${targetLabel(step.target)}`;
    case 'ln':
      return `Natural log on ${targetLabel(step.target)}`;
    case 'normalize_0_100': {
      const scope = step.zeroDef === 'smallest_overall' ? 'global range' : 'each series';
      const scale = step.outputScale === 'fraction' ? '0–1 fraction' : '0–100%';
      return `Scale ${scope} to ${scale}`;
    }
    case 'baseline_subtract': {
      const verb =
        step.mode === 'ratio' ? 'Divide by' : step.mode === 'percent_change' ? '% change from' : 'Subtract';
      const src =
        step.baselineSource === 'first_row'
          ? 'first row'
          : step.baselineSource === 'column_mean'
            ? 'column mean'
            : step.baselineSource === 'constant'
              ? `constant (${step.baselineValue ?? 0})`
              : `row ${(step.baselineRowIndex ?? 0) + 1}`;
      return `${verb} ${src}`;
    }
    case 'fold_change': {
      const ctrl =
        step.controlSource === 'first_column'
          ? 'first column'
          : step.controlSource === 'first_row'
            ? 'first row'
            : step.controlSource === 'constant'
              ? `constant (${step.controlValue ?? 1})`
              : 'control column';
      return `${step.log2Output ? 'Log₂ ratio' : 'Ratio'} vs ${ctrl}`;
    }
    case 'ddCt': {
      const mode =
        step.outputMode === 'log2_fold_change'
          ? 'Log₂ FC'
          : step.outputMode === 'delta_ct'
            ? 'ΔCt'
            : step.outputMode === 'delta_delta_ct'
              ? 'ΔΔCt'
              : '2^(−ΔΔCt)';
      return `Livak ${mode} · E = ${(step.efficiency ?? 2.0).toFixed(1)}`;
    }
    case 'handle_censored': {
      const leftTxt = `<L → ${formatCensoredRuleShort(step.leftRule, step.leftFallbackLimit)}`;
      const rightTxt =
        step.rightRule && step.rightRule !== 'exclude'
          ? ` · >U → ${formatCensoredRuleShort(step.rightRule, step.rightFallbackLimit)}`
          : '';
      return `${leftTxt}${rightTxt}`;
    }
    case 'prune_rows':
      if (step.mode === 'every_kth') return `Keep every ${step.step ?? 2} rows`;
      if (step.mode === 'range') return `Rows ${(step.startRow ?? 0) + 1}–${(step.endRow ?? 10) + 1}`;
      if (step.mode === 'x_range') return `Filter X ∈ [${step.minX ?? '−∞'}, ${step.maxX ?? '∞'}]`;
      return 'Drop rows with missing values';
    case 'formula_col':
      return `${step.outputColumnName || 'Derived'} = ${step.expression || '—'}`;
  }
}

function collectDescendantTransformIds(
  transforms: readonly TransformNode[],
  rootId: string,
): Set<string> {
  const blocked = new Set<string>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const tr of transforms) {
      if (blocked.has(tr.sourceId) && !blocked.has(tr.id)) {
        blocked.add(tr.id);
        grew = true;
      }
    }
  }
  return blocked;
}

export function TransformView({ transform }: { transform: TransformNode }) {
  const s = useStudio();
  const derivedTable = s.resolvedTables[transform.id];
  const sourceTable =
    s.resolvedTables[transform.sourceId] ??
    s.workspace.tables.find((t) => t.id === transform.sourceId);
  const isChainedSource = s.workspace.transforms.some((tr) => tr.id === transform.sourceId);
  const upstreamTransforms = useMemo(() => {
    const blocked = collectDescendantTransformIds(s.workspace.transforms, transform.id);
    return s.workspace.transforms.filter((tr) => !blocked.has(tr.id));
  }, [s.workspace.transforms, transform.id]);

  const [addMenuPos, setAddMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [previewMode, setPreviewMode] = useState<'mini' | 'full' | 'collapsed'>('mini');

  const sourceMeta = useMemo(() => {
    if (!sourceTable) return null;
    const { columns, rowCount } = buildGridColumns(sourceTable);
    return { rows: rowCount, cols: columns.length };
  }, [sourceTable]);

  const previewGrid = useMemo(() => {
    if (!derivedTable) return null;
    return buildGridColumns(derivedTable);
  }, [derivedTable]);

  const addStep = (kind: TransformStep['kind']) => {
    s.updateTransform(transform.id, (tr) => ({
      ...tr,
      steps: [...tr.steps, createDefaultStep(kind)],
    }));
    setAddMenuPos(null);
  };

  const removeStep = (stepId: string) => {
    s.updateTransform(transform.id, (tr) => ({
      ...tr,
      steps: tr.steps.filter((st) => st.id !== stepId),
    }));
  };

  const moveStep = (index: number, delta: -1 | 1) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= transform.steps.length) return;
    s.updateTransform(transform.id, (tr) => {
      const next = [...tr.steps];
      const [item] = next.splice(index, 1);
      next.splice(nextIndex, 0, item);
      return { ...tr, steps: next };
    });
  };

  const updateStep = (stepId: string, updater: (st: TransformStep) => TransformStep) => {
    s.updateTransform(transform.id, (tr) => ({
      ...tr,
      steps: tr.steps.map((st) => (st.id === stepId ? updater(st) : st)),
    }));
  };

  return (
    <div
      className="sc-analysis-wrap"
      data-testid="transform-view"
      onClick={() => {
        if (addMenuPos) setAddMenuPos(null);
      }}
    >
      {/* Clean 1-Row Top Bar */}
      <div className="sc-analysis-bar">
        <div className="sc-row" style={{ gap: 8 }}>
          <span className="sc-badge sc-badge-pill sc-badge-fit">Pipeline</span>
          <strong style={{ color: 'var(--ink)', fontSize: 13 }}>{transform.name}</strong>
          <span className="sc-badge sc-badge-pill">
            {transform.steps.length} {transform.steps.length === 1 ? 'step' : 'steps'}
          </span>
        </div>

        <div className="sc-row" style={{ gap: 6 }}>
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            onClick={() => s.setActiveModal('analyze')}
          >
            <span>Analyze →</span>
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-primary sc-btn-sm"
            onClick={() => s.addPlot(transform.id, { name: `${transform.name} Plot` })}
          >
            <span>Plot Derived →</span>
          </button>
        </div>
      </div>

      {/* Visual Pipeline Track: Raw Table -> Step 1 -> Step 2 -> + Add Step */}
      <div
        style={{
          padding: '14px 16px',
          borderBottom: '1px solid var(--edge)',
          background: 'var(--bg)',
          overflowX: 'auto',
          flexShrink: 0,
        }}
      >
        <div
          className="sc-pipeline-track horizontal"
          data-testid="transform-pipeline-track"
          style={{
            flexWrap: 'nowrap',
            minWidth: 'min-content',
          }}
        >
          {/* Origin Node: Raw Table or Chained Upstream Transform */}
          <div
            className="sc-pipeline-card source"
            data-testid="transform-source-card"
            style={{ width: 212, flexShrink: 0 }}
          >
            <div className="sc-pipeline-card-head">
              <span className="sc-row" style={{ gap: 5, fontSize: 11, fontWeight: 600, color: 'var(--mute)' }}>
                <Icon name={isChainedSource ? 'transform' : 'table'} size={12} />
                <span>{isChainedSource ? 'CHAINED TRANSFORM' : 'RAW TABLE'}</span>
              </span>
              {sourceMeta && (
                <span className="sc-badge sc-badge-pill sc-mono">
                  {sourceMeta.rows}×{sourceMeta.cols}
                </span>
              )}
            </div>
            <select
              className="sc-select"
              aria-label="Transform source table"
              style={{ width: '100%' }}
              value={transform.sourceId}
              onChange={(e) =>
                s.updateTransform(transform.id, (tr) => ({ ...tr, sourceId: e.target.value }))
              }
            >
              <optgroup label="Data Tables">
                {s.workspace.tables.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </optgroup>
              {upstreamTransforms.length > 0 && (
                <optgroup label="Upstream Transforms">
                  {upstreamTransforms.map((tr) => (
                    <option key={tr.id} value={tr.id}>
                      ↳ {tr.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <span className="sc-helper-tip">
              {isChainedSource ? 'Chained upstream pipeline' : 'Reactive upstream source'}
            </span>
          </div>

          {/* Pipeline Step Cards */}
          {transform.steps.map((step, idx) => (
            <div key={step.id} style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
              <span className="sc-pipeline-connector" aria-hidden style={{ height: 'auto', width: 16 }}>
                →
              </span>

              <div
                className="sc-pipeline-card"
                data-testid="transform-step-card"
                style={{ width: 252, flexShrink: 0 }}
              >
                {/* Card Header: Step Index + Human Title + Reorder / Remove */}
                <div className="sc-pipeline-card-head">
                  <div className="sc-row" style={{ gap: 6, minWidth: 0 }}>
                    <span className="sc-pipeline-step-badge">{idx + 1}</span>
                    <strong
                      style={{
                        fontSize: 12,
                        color: 'var(--ink)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {getStepTitle(step)}
                    </strong>
                  </div>

                  <div className="sc-row" style={{ gap: 2, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="sc-btn sc-btn-ghost sc-btn-icon"
                      style={{ width: 22, height: 22 }}
                      aria-label="Move step earlier"
                      title="Move earlier"
                      disabled={idx === 0}
                      onClick={() => moveStep(idx, -1)}
                    >
                      <span style={{ fontSize: 11 }}>←</span>
                    </button>
                    <button
                      type="button"
                      className="sc-btn sc-btn-ghost sc-btn-icon"
                      style={{ width: 22, height: 22 }}
                      aria-label="Move step later"
                      title="Move later"
                      disabled={idx === transform.steps.length - 1}
                      onClick={() => moveStep(idx, 1)}
                    >
                      <span style={{ fontSize: 11 }}>→</span>
                    </button>
                    <button
                      type="button"
                      className="sc-btn sc-btn-ghost sc-btn-icon"
                      style={{ width: 22, height: 22 }}
                      aria-label="Remove transform step"
                      title="Remove step"
                      onClick={() => removeStep(step.id)}
                    >
                      <Icon name="trash" size={12} />
                    </button>
                  </div>
                </div>

                {/* 1-Line Human Summary */}
                <div
                  className="sc-helper-tip"
                  style={{
                    fontSize: 11,
                    color: 'var(--mute)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {getStepSummary(step)}
                </div>

                {/* Inline Compact Parameter Controls */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  {(step.kind === 'log10' || step.kind === 'ln') && (
                    <select
                      className="sc-select"
                      aria-label="Transform target axis"
                      style={{ flex: 1, minWidth: 120 }}
                      value={step.target}
                      onChange={(e) =>
                        updateStep(step.id, (st) =>
                          st.kind === 'log10' || st.kind === 'ln'
                            ? { ...st, target: e.target.value as typeof st.target }
                            : st,
                        )
                      }
                    >
                      <option value="x">Target: X</option>
                      <option value="y">Target: Y</option>
                      <option value="both">Target: X &amp; Y</option>
                      <option value="columns">Target: All Cols</option>
                    </select>
                  )}

                  {step.kind === 'normalize_0_100' && (
                    <>
                      <select
                        className="sc-select"
                        aria-label="Normalization zero definition"
                        style={{ flex: 1, minWidth: 112 }}
                        value={step.zeroDef}
                        onChange={(e) =>
                          updateStep(step.id, (st) =>
                            st.kind === 'normalize_0_100'
                              ? {
                                  ...st,
                                  zeroDef: e.target.value as typeof st.zeroDef,
                                  hundredDef:
                                    e.target.value === 'smallest_overall'
                                      ? 'largest_overall'
                                      : 'largest_in_series',
                                }
                              : st,
                          )
                        }
                      >
                        <option value="smallest_in_series">Per-series min/max</option>
                        <option value="smallest_overall">Global min/max</option>
                        <option value="first_row">First row = 0%</option>
                      </select>
                      <select
                        className="sc-select"
                        aria-label="Normalization scale"
                        style={{ width: 82 }}
                        value={step.outputScale ?? 'percent'}
                        onChange={(e) =>
                          updateStep(step.id, (st) =>
                            st.kind === 'normalize_0_100'
                              ? { ...st, outputScale: e.target.value as 'percent' | 'fraction' }
                              : st,
                          )
                        }
                      >
                        <option value="percent">0–100%</option>
                        <option value="fraction">0–1</option>
                      </select>
                    </>
                  )}

                  {step.kind === 'baseline_subtract' && (
                    <>
                      <select
                        className="sc-select"
                        aria-label="Baseline mode"
                        style={{ flex: 1, minWidth: 96 }}
                        value={step.mode}
                        onChange={(e) =>
                          updateStep(step.id, (st) =>
                            st.kind === 'baseline_subtract'
                              ? { ...st, mode: e.target.value as typeof st.mode }
                              : st,
                          )
                        }
                      >
                        <option value="subtract">Subtract</option>
                        <option value="ratio">Ratio</option>
                        <option value="percent_change">% Change</option>
                      </select>
                      <select
                        className="sc-select"
                        aria-label="Baseline source"
                        style={{ flex: 1, minWidth: 96 }}
                        value={step.baselineSource}
                        onChange={(e) =>
                          updateStep(step.id, (st) =>
                            st.kind === 'baseline_subtract'
                              ? { ...st, baselineSource: e.target.value as typeof st.baselineSource }
                              : st,
                          )
                        }
                      >
                        <option value="first_row">First row</option>
                        <option value="column_mean">Col mean</option>
                        <option value="constant">Constant</option>
                      </select>
                      {step.baselineSource === 'constant' && (
                        <input
                          type="number"
                          className="sc-input sc-mono"
                          aria-label="Baseline constant value"
                          style={{ width: 76 }}
                          value={step.baselineValue ?? 0}
                          onChange={(e) =>
                            updateStep(step.id, (st) =>
                              st.kind === 'baseline_subtract'
                                ? { ...st, baselineValue: Number(e.target.value) || 0 }
                                : st,
                            )
                          }
                        />
                      )}
                    </>
                  )}

                  {step.kind === 'fold_change' && (
                    <>
                      <select
                        className="sc-select"
                        aria-label="Control reference"
                        style={{ flex: 1, minWidth: 112 }}
                        value={step.controlSource}
                        onChange={(e) =>
                          updateStep(step.id, (st) =>
                            st.kind === 'fold_change'
                              ? { ...st, controlSource: e.target.value as typeof st.controlSource }
                              : st,
                          )
                        }
                      >
                        <option value="first_column">vs 1st Col</option>
                        <option value="first_row">vs 1st Row</option>
                        <option value="constant">vs Constant</option>
                      </select>
                      {step.controlSource === 'constant' && (
                        <input
                          type="number"
                          step="any"
                          className="sc-input sc-mono"
                          aria-label="Fold-change constant baseline"
                          data-testid="fold-change-constant-input"
                          style={{ width: 76 }}
                          value={step.controlValue ?? 1}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            updateStep(step.id, (st) =>
                              st.kind === 'fold_change'
                                ? { ...st, controlValue: Number.isFinite(val) ? val : 1 }
                                : st,
                            );
                          }}
                        />
                      )}
                      <button
                        type="button"
                        className={`sc-btn sc-btn-sm ${step.log2Output ? 'sc-btn-active' : ''}`}
                        aria-pressed={Boolean(step.log2Output)}
                        onClick={() =>
                          updateStep(step.id, (st) =>
                            st.kind === 'fold_change' ? { ...st, log2Output: !st.log2Output } : st,
                          )
                        }
                      >
                        Log₂
                      </button>
                    </>
                  )}

                  {step.kind === 'ddCt' && (
                    <>
                      <select
                        className="sc-select"
                        aria-label="ddCt output mode"
                        style={{ flex: 1, minWidth: 110 }}
                        value={step.outputMode ?? 'fold_change'}
                        onChange={(e) =>
                          updateStep(step.id, (st) =>
                            st.kind === 'ddCt'
                              ? { ...st, outputMode: e.target.value as NonNullable<typeof st.outputMode> }
                              : st,
                          )
                        }
                      >
                        <option value="fold_change">Fold-Change</option>
                        <option value="log2_fold_change">Log₂ FC</option>
                        <option value="delta_ct">ΔCt</option>
                        <option value="delta_delta_ct">ΔΔCt</option>
                      </select>
                      <input
                        type="number"
                        step="0.05"
                        min="1.1"
                        max="2.5"
                        className="sc-input sc-mono"
                        aria-label="PCR efficiency"
                        title="Amplification efficiency (default 2.0)"
                        style={{ width: 64 }}
                        value={step.efficiency ?? 2.0}
                        onChange={(e) =>
                          updateStep(step.id, (st) =>
                            st.kind === 'ddCt'
                              ? { ...st, efficiency: Math.max(1.01, Number(e.target.value) || 2.0) }
                              : st,
                          )
                        }
                      />
                    </>
                  )}

                  {step.kind === 'prune_rows' && (
                    <>
                      <select
                        className="sc-select"
                        aria-label="Prune rows mode"
                        style={{ flex: 1, minWidth: 120 }}
                        value={step.mode}
                        onChange={(e) =>
                          updateStep(step.id, (st) =>
                            st.kind === 'prune_rows'
                              ? { ...st, mode: e.target.value as typeof st.mode }
                              : st,
                          )
                        }
                      >
                        <option value="drop_missing">Drop missing</option>
                        <option value="every_kth">Every k-th row</option>
                        <option value="range">Row range</option>
                        <option value="x_range">X range</option>
                      </select>
                      {step.mode === 'every_kth' && (
                        <input
                          type="number"
                          min={2}
                          className="sc-input sc-mono"
                          aria-label="Keep every k rows"
                          style={{ width: 58 }}
                          value={step.step ?? 2}
                          onChange={(e) =>
                            updateStep(step.id, (st) =>
                              st.kind === 'prune_rows'
                                ? { ...st, step: Math.max(2, Number(e.target.value) || 2) }
                                : st,
                            )
                          }
                        />
                      )}
                      {step.mode === 'range' && (
                        <div className="sc-row" style={{ gap: 4, width: '100%' }}>
                          <input
                            type="number"
                            min={1}
                            className="sc-input sc-mono"
                            aria-label="Start row (1-based)"
                            data-testid="prune-start-row-input"
                            placeholder="From"
                            style={{ flex: 1, minWidth: 64 }}
                            value={(step.startRow ?? 0) + 1}
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              const val = raw === '' ? undefined : Math.max(0, Math.floor(Number(raw)) - 1);
                              updateStep(step.id, (st) =>
                                st.kind === 'prune_rows'
                                  ? { ...st, startRow: val !== undefined && Number.isFinite(val) ? val : undefined }
                                  : st,
                              );
                            }}
                          />
                          <span style={{ fontSize: 11, color: 'var(--mute)' }}>–</span>
                          <input
                            type="number"
                            min={1}
                            className="sc-input sc-mono"
                            aria-label="End row (1-based)"
                            data-testid="prune-end-row-input"
                            placeholder="To"
                            style={{ flex: 1, minWidth: 64 }}
                            value={step.endRow !== undefined ? step.endRow + 1 : ''}
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              const val = raw === '' ? undefined : Math.max(0, Math.floor(Number(raw)) - 1);
                              updateStep(step.id, (st) =>
                                st.kind === 'prune_rows'
                                  ? { ...st, endRow: val !== undefined && Number.isFinite(val) ? val : undefined }
                                  : st,
                              );
                            }}
                          />
                        </div>
                      )}
                      {step.mode === 'x_range' && (
                        <div className="sc-row" style={{ gap: 4, width: '100%' }}>
                          <input
                            type="number"
                            step="any"
                            className="sc-input sc-mono"
                            aria-label="Minimum X"
                            data-testid="prune-min-x-input"
                            placeholder="Min X"
                            style={{ flex: 1, minWidth: 64 }}
                            value={step.minX ?? ''}
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              const val = raw === '' ? undefined : Number(raw);
                              updateStep(step.id, (st) =>
                                st.kind === 'prune_rows'
                                  ? { ...st, minX: val !== undefined && Number.isFinite(val) ? val : undefined }
                                  : st,
                              );
                            }}
                          />
                          <span style={{ fontSize: 11, color: 'var(--mute)' }}>–</span>
                          <input
                            type="number"
                            step="any"
                            className="sc-input sc-mono"
                            aria-label="Maximum X"
                            data-testid="prune-max-x-input"
                            placeholder="Max X"
                            style={{ flex: 1, minWidth: 64 }}
                            value={step.maxX ?? ''}
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              const val = raw === '' ? undefined : Number(raw);
                              updateStep(step.id, (st) =>
                                st.kind === 'prune_rows'
                                  ? { ...st, maxX: val !== undefined && Number.isFinite(val) ? val : undefined }
                                  : st,
                              );
                            }}
                          />
                        </div>
                      )}
                    </>
                  )}

                  {step.kind === 'handle_censored' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <select
                          className="sc-select"
                          aria-label="Left-censored substitution rule"
                          data-testid="censored-left-rule-select"
                          style={{ flex: 1 }}
                          value={step.leftRule}
                          onChange={(e) =>
                            updateStep(step.id, (st) =>
                              st.kind === 'handle_censored'
                                ? { ...st, leftRule: e.target.value as CensoredSubstitutionRule }
                                : st,
                            )
                          }
                        >
                          <option value="exclude">&lt;L: Keep excluded (NA)</option>
                          <option value="half_limit">&lt;L: LOD / 2</option>
                          <option value="limit_div_sqrt2">&lt;L: LOD / √2</option>
                          <option value="limit">&lt;L: LOD (limit)</option>
                          <option value="zero">&lt;L: Zero (0)</option>
                          <option value="constant">&lt;L: Custom constant</option>
                        </select>
                        {step.leftRule !== 'exclude' && step.leftRule !== 'zero' && (
                          <input
                            type="number"
                            step="any"
                            className="sc-input sc-mono"
                            aria-label={step.leftRule === 'constant' ? 'Left constant value' : 'Fallback LLOQ / LOD'}
                            data-testid="censored-left-limit-input"
                            placeholder={step.leftRule === 'constant' ? 'Value' : 'BLQ LOD'}
                            style={{ width: 78 }}
                            value={step.leftFallbackLimit ?? ''}
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              const val = raw === '' ? undefined : Number(raw);
                              updateStep(step.id, (st) =>
                                st.kind === 'handle_censored'
                                  ? {
                                      ...st,
                                      leftFallbackLimit:
                                        val !== undefined && Number.isFinite(val) ? val : undefined,
                                    }
                                  : st,
                              );
                            }}
                          />
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <select
                          className="sc-select"
                          aria-label="Right-censored substitution rule"
                          data-testid="censored-right-rule-select"
                          style={{ flex: 1 }}
                          value={step.rightRule ?? 'exclude'}
                          onChange={(e) =>
                            updateStep(step.id, (st) =>
                              st.kind === 'handle_censored'
                                ? { ...st, rightRule: e.target.value as CensoredSubstitutionRule }
                                : st,
                            )
                          }
                        >
                          <option value="exclude">&gt;U: Keep excluded (NA)</option>
                          <option value="limit">&gt;U: ULOQ (limit)</option>
                          <option value="constant">&gt;U: Custom constant</option>
                        </select>
                        {step.rightRule && step.rightRule !== 'exclude' && step.rightRule !== 'zero' && (
                          <input
                            type="number"
                            step="any"
                            className="sc-input sc-mono"
                            aria-label={step.rightRule === 'constant' ? 'Right constant value' : 'Fallback ULOQ'}
                            data-testid="censored-right-limit-input"
                            placeholder={step.rightRule === 'constant' ? 'Value' : 'ULOQ'}
                            style={{ width: 78 }}
                            value={step.rightFallbackLimit ?? ''}
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              const val = raw === '' ? undefined : Number(raw);
                              updateStep(step.id, (st) =>
                                st.kind === 'handle_censored'
                                  ? {
                                      ...st,
                                      rightFallbackLimit:
                                        val !== undefined && Number.isFinite(val) ? val : undefined,
                                    }
                                  : st,
                              );
                            }}
                          />
                        )}
                      </div>
                      {sourceTable?.kind === 'xy' && (
                        <label
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 11,
                            color: 'var(--mute)',
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(step.includeX)}
                            onChange={(e) =>
                              updateStep(step.id, (st) =>
                                st.kind === 'handle_censored'
                                  ? { ...st, includeX: e.target.checked }
                                  : st,
                              )
                            }
                          />
                          <span>Also substitute censored X values</span>
                        </label>
                      )}
                    </div>
                  )}

                  {step.kind === 'formula_col' && (
                    <>
                      <input
                        className="sc-input"
                        aria-label="Derived column name"
                        placeholder="Col name"
                        style={{ width: 84 }}
                        value={step.outputColumnName}
                        onChange={(e) =>
                          updateStep(step.id, (st) =>
                            st.kind === 'formula_col'
                              ? { ...st, outputColumnName: e.target.value }
                              : st,
                          )
                        }
                      />
                      <input
                        className="sc-input sc-mono"
                        aria-label="Formula expression"
                        placeholder="y * 2"
                        style={{ flex: 1, minWidth: 112 }}
                        value={step.expression}
                        onChange={(e) =>
                          updateStep(step.id, (st) =>
                            st.kind === 'formula_col'
                              ? { ...st, expression: e.target.value }
                              : st,
                          )
                        }
                      />
                    </>
                  )}
                </div>
              </div>
            </div>
          ))}

          {/* Connector + Add Transform Step Card */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            <span className="sc-pipeline-connector" aria-hidden style={{ height: 'auto', width: 16 }}>
              →
            </span>

            <div style={{ alignSelf: 'stretch', display: 'flex' }}>
              <button
                type="button"
                className="sc-pipeline-add"
                data-testid="add-transform-step-btn"
                aria-label="Add transform step"
                aria-expanded={Boolean(addMenuPos)}
                style={{
                  width: 176,
                  minHeight: 104,
                  flexDirection: 'column',
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (addMenuPos) {
                    setAddMenuPos(null);
                    return;
                  }
                  const rect = e.currentTarget.getBoundingClientRect();
                  const menuW = 248;
                  const menuH = 290;
                  const margin = 12;
                  const left =
                    typeof window !== 'undefined'
                      ? Math.max(margin, Math.min(rect.left, window.innerWidth - menuW - margin))
                      : rect.left;
                  const top =
                    typeof window !== 'undefined'
                      ? Math.max(margin, Math.min(rect.bottom + 6, window.innerHeight - menuH - margin))
                      : rect.bottom + 6;
                  setAddMenuPos({ left, top });
                }}
              >
                <Icon name="plus" size={16} />
                <span>Add Transform Step</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Live Output Mini-Preview Section */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--elev)',
        }}
      >
        <div
          className="sc-spread"
          style={{
            height: 36,
            padding: '0 16px',
            borderBottom: '1px solid var(--edge)',
            background: 'var(--panel)',
            flexShrink: 0,
          }}
        >
          <div className="sc-row" style={{ gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink)' }}>Live Output</span>
            {previewGrid && (
              <span className="sc-badge sc-mono">
                {previewGrid.rowCount} rows × {previewGrid.columns.length} cols
              </span>
            )}
            {typeof derivedTable?.metadata?.censoredSubstitutedCount === 'number' &&
              derivedTable.metadata.censoredSubstitutedCount > 0 && (
                <span className="sc-badge sc-badge-fit" data-testid="censored-substituted-badge">
                  {derivedTable.metadata.censoredSubstitutedCount} censored substituted
                </span>
              )}
            {sourceTable && summarizeCellAnnotations(sourceTable).total > 0 && (
              <span className="sc-badge">
                {summarizeCellAnnotations(sourceTable).total} raw censored
              </span>
            )}
          </div>

          <div className="sc-subtabs" role="tablist" aria-label="Preview display mode">
            <button
              type="button"
              role="tab"
              aria-selected={previewMode === 'mini'}
              className={`sc-subtab ${previewMode === 'mini' ? 'active' : ''}`}
              onClick={() => setPreviewMode('mini')}
            >
              First {PREVIEW_ROW_LIMIT} rows
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={previewMode === 'full'}
              className={`sc-subtab ${previewMode === 'full' ? 'active' : ''}`}
              onClick={() => setPreviewMode('full')}
            >
              Full grid
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={previewMode === 'collapsed'}
              className={`sc-subtab ${previewMode === 'collapsed' ? 'active' : ''}`}
              onClick={() => setPreviewMode('collapsed')}
            >
              Hide
            </button>
          </div>
        </div>

        {!derivedTable || !previewGrid ? (
          <div style={{ padding: 24, fontSize: 12, color: 'var(--mute)' }}>
            Select a valid source table to preview derived output.
          </div>
        ) : previewMode === 'collapsed' ? (
          <div style={{ padding: '18px 16px', fontSize: 12, color: 'var(--mute)' }}>
            Preview collapsed ({previewGrid.rowCount} rows ready).
          </div>
        ) : previewMode === 'full' ? (
          <div style={{ flex: 1, minHeight: 0 }}>
            <DataGrid table={derivedTable} readOnly />
          </div>
        ) : (
          <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }} data-testid="transform-mini-preview">
            <table className="sc-grid-table" role="grid" aria-label={`${transform.name} preview`}>
              <thead>
                <tr>
                  <th className="sc-grid-th-corner">#</th>
                  {previewGrid.columns.map((col) => (
                    <th
                      key={col.key}
                      className="sc-grid-th-sub"
                      style={{ top: 0, width: col.width, minWidth: col.width }}
                    >
                      {col.groupTitle !== col.subTitle ? `${col.groupTitle} · ${col.subTitle}` : col.groupTitle}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Array.from(
                  { length: Math.min(PREVIEW_ROW_LIMIT, previewGrid.rowCount) },
                  (_, r) => (
                    <tr key={`prev-${r}`}>
                      <td className="sc-grid-row-idx">{r + 1}</td>
                      {previewGrid.columns.map((col) => {
                        const val = getRawCellValue(derivedTable, col, r);
                        const formatted =
                          val === null || val === ''
                            ? ''
                            : typeof val === 'number'
                              ? Number.isInteger(val)
                                ? String(val)
                                : Number(val.toPrecision(5)).toString()
                              : String(val);
                        return (
                          <td
                            key={`${r}-${col.key}`}
                            className={`sc-grid-cell ${col.isText ? 'text-cell' : ''}`}
                            style={{ width: col.width, minWidth: col.width, cursor: 'default' }}
                          >
                            {formatted}
                          </td>
                        );
                      })}
                    </tr>
                  ),
                )}
              </tbody>
            </table>

            {previewGrid.rowCount > PREVIEW_ROW_LIMIT && (
              <div
                style={{
                  padding: '8px 16px',
                  borderTop: '1px solid var(--line)',
                  background: 'var(--panel)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 11,
                  color: 'var(--mute)',
                }}
              >
                <span>
                  Showing first {PREVIEW_ROW_LIMIT} of {previewGrid.rowCount} rows
                </span>
                <button
                  type="button"
                  className="sc-btn sc-btn-ghost sc-btn-sm"
                  onClick={() => setPreviewMode('full')}
                >
                  Expand all {previewGrid.rowCount} rows →
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      {/* Floating Add Step Popover (never clipped by pipeline horizontal scroll) */}
      {addMenuPos && (
        <div
          className="sc-context-menu"
          role="menu"
          data-testid="add-transform-step-menu"
          style={{ left: addMenuPos.left, top: addMenuPos.top, width: 248 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="sc-popover-label">Add Pipeline Step</div>
          {STEP_OPTIONS.map((opt) => (
            <button
              key={opt.kind}
              type="button"
              className="sc-popover-item"
              data-testid={`add-step-${opt.kind}`}
              onClick={() => addStep(opt.kind)}
            >
              <span style={{ fontWeight: 500, color: 'var(--ink)' }}>{opt.label}</span>
              <span style={{ fontSize: 11, color: 'var(--mute)' }}>{opt.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
