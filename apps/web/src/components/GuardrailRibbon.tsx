import { useEffect, useRef, useState } from 'react';
import type { GuardrailDiagnostic } from '@sigcurve/stat-core';
import { useStudio } from '../store/workspaceStore';
import { Icon } from './UI';

function shortHeadline(diag: GuardrailDiagnostic): string {
  switch (diag.code) {
    case 'small_n_bar_hides_points':
      return 'Bar chart hides individual data points';
    case 'sem_vs_sd_caution':
      return 'SEM error bars shown instead of SD';
    case 'suspected_pseudoreplication':
      return 'Possible pseudoreplication in flat table';
    case 'homoscedasticity_violation':
      return 'Unequal variances detected across groups';
    default: {
      const words = diag.title.trim().split(/\s+/);
      return words.length <= 10 ? diag.title : `${words.slice(0, 9).join(' ')}…`;
    }
  }
}

function shortFixLabel(diag: GuardrailDiagnostic): string {
  if (!diag.quickFix) return '';
  if (diag.code === 'small_n_bar_hides_points') return 'Overlay Data Points';
  if (diag.code === 'sem_vs_sd_caution') return 'Switch to SD';
  if (diag.code === 'suspected_pseudoreplication') return 'Convert to SuperPlot';
  if (diag.quickFix.actionType === 'switch_analysis_method') {
    const method = String(diag.quickFix.payload?.method ?? '');
    if (method === 'welch_t') return "Switch to Welch's t";
    if (method === 'welch') return 'Switch to Welch ANOVA';
    if (method === 'mann_whitney') return 'Switch to Mann-Whitney';
    if (method === 'kruskal_wallis') return 'Switch to Kruskal-Wallis';
    if (method === 'wilcoxon_signed_rank') return 'Switch to Wilcoxon';
  }
  return diag.quickFix.label;
}

interface PopoverAnchor {
  diag: GuardrailDiagnostic;
  left: number;
  top: number;
}

/**
 * Concise 1-line actionable methodological guardrail ribbon.
 * Keeps the top strip free of multi-sentence text walls by tucking full statistical
 * rationale and citations behind an expandable `?` info popover.
 */
export function GuardrailRibbon() {
  const s = useStudio();
  const [infoPopover, setInfoPopover] = useState<PopoverAnchor | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const visible = s.snapshot.diagnostics.filter((d) => {
    if (s.dismissedGuardrails.has(d.id)) return false;
    if (d.targetType === 'workspace') return true;
    if (s.section === 'graphs' && s.activePlot) {
      return (
        d.targetId === s.activePlot.id ||
        d.targetId === s.activePlot.sourceId ||
        s.activePlot.analysisIds.includes(d.targetId)
      );
    }
    if (s.section === 'analyses' && s.activeAnalysis) {
      return d.targetId === s.activeAnalysis.id || d.targetId === s.activeAnalysis.sourceId;
    }
    if (s.section === 'tables' && s.activeTable) {
      return d.targetId === s.activeTable.id;
    }
    return true;
  });

  useEffect(() => {
    if (!infoPopover) return;
    if (!visible.some((d) => d.id === infoPopover.diag.id)) {
      setInfoPopover(null);
      return;
    }
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (popoverRef.current?.contains(target)) return;
      if (target?.closest('[data-guardrail-info-trigger="true"]')) return;
      setInfoPopover(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInfoPopover(null);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [infoPopover, visible]);

  const toggleInfo = (diag: GuardrailDiagnostic, btn: HTMLButtonElement) => {
    if (infoPopover?.diag.id === diag.id) {
      setInfoPopover(null);
      return;
    }
    const rect = btn.getBoundingClientRect();
    const popW = 320;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const left = Math.max(12, Math.min(rect.left - popW / 2 + rect.width / 2, vw - popW - 12));
    setInfoPopover({ diag, left, top: rect.bottom + 6 });
  };

  if (visible.length === 0) {
    return (
      <div
        className="sc-guardrail-ribbon empty"
        role="status"
        aria-live="polite"
        data-testid="guardrail-ribbon"
      >
        <Icon name="check" size={12} />
        <span>Guardrails clear</span>
      </div>
    );
  }

  return (
    <div
      className="sc-guardrail-ribbon"
      role="status"
      aria-live="polite"
      data-testid="guardrail-ribbon"
    >
      {visible.map((diag) => {
        const headline = shortHeadline(diag);
        const infoOpen = infoPopover?.diag.id === diag.id;
        return (
          <div
            key={diag.id}
            className={`sc-guardrail-pill ${diag.severity}`}
            data-testid={`guardrail-${diag.code}`}
          >
            <Icon name={diag.severity === 'info' ? 'info' : 'warning'} size={13} />
            <span className="sc-guardrail-title">{headline}</span>

            {diag.quickFix && (
              <button
                type="button"
                className="sc-guardrail-fix"
                data-testid={`guardrail-fix-${diag.code}`}
                onClick={() => {
                  setInfoPopover(null);
                  s.applyGuardrailFix(diag);
                }}
              >
                {shortFixLabel(diag)}
              </button>
            )}

            <button
              type="button"
              className="sc-guardrail-info-btn sc-guardrail-dismiss"
              data-guardrail-info-trigger="true"
              data-testid={`guardrail-info-${diag.code}`}
              aria-label={`Statistical details: ${headline}`}
              aria-expanded={infoOpen}
              title="Why this check matters"
              onClick={(e) => toggleInfo(diag, e.currentTarget)}
            >
              ?
            </button>

            <button
              type="button"
              className="sc-guardrail-dismiss"
              aria-label={`Dismiss ${headline}`}
              onClick={() => {
                if (infoOpen) setInfoPopover(null);
                s.dismissGuardrail(diag.id);
              }}
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        );
      })}

      {infoPopover && (
        <div
          ref={popoverRef}
          className="sc-popover-menu sc-guardrail-popover sc-helper-tip"
          role="dialog"
          aria-label="Statistical rationale"
          data-testid={`guardrail-tooltip-${infoPopover.diag.code}`}
          style={{
            position: 'fixed',
            left: infoPopover.left,
            right: 'auto',
            top: infoPopover.top,
            width: 320,
            maxWidth: 'calc(100vw - 24px)',
            zIndex: 85,
            padding: '10px 12px',
            whiteSpace: 'normal',
          }}
        >
          <div style={{ fontWeight: 600, fontSize: 12, color: 'var(--ink)', marginBottom: 4 }}>
            {infoPopover.diag.title}
          </div>
          <p style={{ margin: 0, fontSize: 12, lineHeight: '17px', color: 'var(--text)' }}>
            {infoPopover.diag.message}
          </p>
          {infoPopover.diag.citation && (
            <div className="sc-section-muted" style={{ marginTop: 6, fontSize: 11 }}>
              {infoPopover.diag.citation}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
