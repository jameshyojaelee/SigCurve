import { useMemo, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  buildLayoutScene,
  buildPlotScene,
  evaluateWorkspace,
  generateWorkspaceMethodsSection,
  renderSceneToSvg,
  type AnalysisResult,
  type DataTable,
  type SceneDocument,
  type SigCurveWorkspace,
} from '@sigcurve/stat-core';
import { decodeNotionEmbedPayload } from '@sigcurve/stat-data';
import { useStudio } from '../../store/workspaceStore';
import { copyToClipboard, fmtNum, fmtP, Icon, SigCurveLogoMark } from '../UI';

interface HoverReadout {
  label: string;
  detail: string;
  xPx: number;
  yPx: number;
}

function describeSvgTarget(el: Element | null, scene: SceneDocument, relX: number, relY: number): {
  label: string;
  detail: string;
} {
  const xMm = (relX * scene.widthMm).toFixed(1);
  const yMm = (relY * scene.heightMm).toFixed(1);
  let cur: Element | null = el;
  while (cur && cur.tagName.toLowerCase() !== 'svg') {
    const role = cur.getAttribute('data-role');
    if (role) {
      const series = cur.getAttribute('data-series') ?? cur.getAttribute('data-group') ?? '';
      const valText =
        cur.getAttribute('data-value') ??
        cur.getAttribute('aria-label') ??
        cur.querySelector('title')?.textContent?.trim() ??
        '';
      const roleLabels: Record<string, string> = {
        'fit-curve': 'Fitted Curve',
        'ec50-node': 'IC50 / EC50 Inflection',
        'data-point': 'Observation',
        'technical-point': 'Technical Replicate',
        'bio-replicate-mean': 'Biological Replicate Mean',
        'excluded-point': 'Excluded Observation (Audit)',
        'significance-bracket': 'Statistical Comparison',
        'survival-curve': 'Kaplan–Meier Survival Curve',
        'censor-tick': 'Censored Subject',
        'roc-curve': 'ROC Curve',
        'roc-youden-cutoff': 'Optimal Youden Cutoff',
        legend: 'Figure Legend',
        bar: 'Group Summary',
        'summary-center': 'Group Mean / Median',
      };
      const label = roleLabels[role] ?? role.replaceAll('-', ' ');
      const parts = [series, valText, `${xMm}, ${yMm} mm`].filter(Boolean);
      return { label, detail: parts.join(' · ') };
    }
    cur = cur.parentElement;
  }
  return {
    label: 'Figure Canvas',
    detail: `${xMm} × ${yMm} mm`,
  };
}

/**
 * Frameless `?embed=notion` Interactive View.
 * Supports self-contained compressed `?embed=notion&payload=...` custom figures
 * as well as `?fixture=...` embeds, with live hover readout and a collapsible
 * "Stats & Methods ▾" drawer.
 */
export function NotionEmbedView() {
  const s = useStudio();
  const [showStats, setShowStats] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [copiedMethods, setCopiedMethods] = useState(false);
  const [hoverReadout, setHoverReadout] = useState<HoverReadout | null>(null);

  // Decode self-contained `?payload=...` when present (zero backend!)
  const decodedEmbed = useMemo(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const rawPayload = params.get('payload');
    if (!rawPayload) return null;
    try {
      const decoded = decodeNotionEmbedPayload(rawPayload);
      if (!decoded) return null;
      const evaluated = evaluateWorkspace(decoded.workspace, { generateMethods: true });
      const wsWithSnap: SigCurveWorkspace = {
        ...decoded.workspace,
        computedSnapshot: evaluated.snapshot,
      };
      const urlLayout = params.get('layout') ?? decoded.layoutId;
      const urlPlot = params.get('plot') ?? decoded.plotId;
      const initialSection: 'graphs' | 'layouts' =
        urlLayout && wsWithSnap.layouts.some((l) => l.id === urlLayout)
          ? 'layouts'
          : urlPlot && wsWithSnap.plots.some((p) => p.id === urlPlot)
            ? 'graphs'
            : wsWithSnap.plots[0]
              ? 'graphs'
              : 'layouts';
      const initialId =
        initialSection === 'layouts'
          ? (urlLayout && wsWithSnap.layouts.some((l) => l.id === urlLayout)
              ? urlLayout
              : wsWithSnap.layouts[0]?.id ?? '')
          : (urlPlot && wsWithSnap.plots.some((p) => p.id === urlPlot)
              ? urlPlot
              : wsWithSnap.plots[0]?.id ?? '');
      return {
        workspace: wsWithSnap,
        snapshot: evaluated.snapshot,
        resolvedTables: evaluated.resolvedTables as Record<string, DataTable>,
        initialSection,
        initialId,
      };
    } catch {
      return null;
    }
  }, []);

  const [embedSelection, setEmbedSelection] = useState<{
    section: 'graphs' | 'layouts';
    id: string;
  } | null>(null);

  const activeWs = decodedEmbed?.workspace ?? s.workspace;
  const activeSnap = decodedEmbed?.snapshot ?? s.snapshot;
  const activeTables = decodedEmbed?.resolvedTables ?? s.resolvedTables;

  const currentSection: 'graphs' | 'layouts' = decodedEmbed
    ? (embedSelection?.section ?? decodedEmbed.initialSection)
    : s.section === 'layouts'
      ? 'layouts'
      : 'graphs';

  const currentId = decodedEmbed
    ? (embedSelection?.id ?? decodedEmbed.initialId)
    : s.activeId;

  const openHref = (() => {
    if (typeof window === 'undefined') return './';
    const u = new URL(window.location.href);
    u.searchParams.delete('embed');
    u.searchParams.delete('payload');
    return u.toString();
  })();

  const activeScene = useMemo(() => {
    const wsWithSnap: SigCurveWorkspace = { ...activeWs, computedSnapshot: activeSnap };
    if (currentSection === 'layouts') {
      const layout = activeWs.layouts.find((l) => l.id === currentId) ?? activeWs.layouts[0];
      if (layout) return buildLayoutScene(layout, wsWithSnap);
    }
    const plot = activeWs.plots.find((p) => p.id === currentId) ?? activeWs.plots[0];
    if (!plot) return null;
    const tbl = activeTables[plot.sourceId] ?? activeWs.tables.find((t) => t.id === plot.sourceId);
    if (!tbl) return null;
    const linkedResults: AnalysisResult[] = plot.analysisIds
      .map((id) => activeSnap.results[id])
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
    return buildPlotScene(plot, tbl, linkedResults);
  }, [activeWs, activeSnap, activeTables, currentSection, currentId]);

  const svgMarkup = useMemo(
    () =>
      activeScene
        ? renderSceneToSvg(activeScene, {
            xmlDeclaration: false,
            pretty: false,
            svgClassName: 'sc-scene-svg',
          })
        : '',
    [activeScene],
  );

  const statRows = useMemo(() => {
    const rows: Array<{ name: string; method: string; pill: string }> = [];
    for (const an of activeWs.analyses) {
      const r = activeSnap.results[an.id];
      if (!r) continue;
      if (r.kind === 'nonlinear_regression' && r.fits[0]) {
        const f = r.fits[0];
        const keyP = f.parameters.find((p) => /ic50|ec50|km/i.test(p.name));
        rows.push({
          name: an.name,
          method: r.equationName,
          pill: `${f.seriesName}: ${keyP ? `${keyP.name}=${fmtNum(keyP.value, 3)}, ` : ''}R²=${fmtNum(f.rSquared, 3)}`,
        });
      } else if (r.kind === 'two_sample_test') {
        rows.push({
          name: an.name,
          method: r.method,
          pill: `${r.statisticName}=${fmtNum(r.statistic, 3)}, p=${fmtP(r.pValue)} (${r.stars})`,
        });
      } else if (r.kind === 'one_way_anova') {
        rows.push({
          name: an.name,
          method: r.method,
          pill: `${r.omnibus.statisticName}=${fmtNum(r.omnibus.statistic, 3)}, p=${fmtP(r.omnibus.pValue)}`,
        });
      } else if (r.kind === 'nested_model') {
        rows.push({
          name: an.name,
          method: r.method,
          pill: `Nested ${r.fixedEffect.statisticName}=${fmtNum(r.fixedEffect.statistic, 3)}, p=${fmtP(r.fixedEffect.pValue)}, ICC=${fmtNum(r.icc, 2)}`,
        });
      } else if (r.kind === 'reml_mixed' && r.fixedEffects[0]) {
        const fx = [...r.fixedEffects].sort((a, b) => a.pValue - b.pValue)[0];
        rows.push({
          name: an.name,
          method: `REML (${r.design})`,
          pill: `${fx.source}: F=${fmtNum(fx.f, 3)}, p=${fmtP(fx.pValue)} (${fx.stars})`,
        });
      } else if (r.kind === 'survival' && r.comparison) {
        rows.push({
          name: an.name,
          method: r.comparisonTest,
          pill: `Log-rank p=${fmtP(r.comparison.pValue)}${r.hazardRatio ? `, HR=${fmtNum(r.hazardRatio.mantelHaenszel.hr, 2)}` : ''}`,
        });
      } else if (r.kind === 'roc' && r.curves[0]) {
        rows.push({
          name: an.name,
          method: `ROC (${r.seMethod})`,
          pill: `AUC=${fmtNum(r.curves[0].auc, 3)} [${fmtNum(r.curves[0].ciLower, 3)}, ${fmtNum(r.curves[0].ciUpper, 3)}]`,
        });
      } else if (r.kind === 'contingency') {
        rows.push({
          name: an.name,
          method: r.method,
          pill: `p=${fmtP(r.pValue)} (${r.stars}), N=${r.totalN}`,
        });
      }
    }
    return rows;
  }, [activeWs.analyses, activeSnap.results]);

  const headlineStats = useMemo(() => statRows.slice(0, 3).map((r) => r.pill), [statRows]);

  const methodsText = useMemo(() => {
    try {
      return generateWorkspaceMethodsSection(activeWs, activeSnap.results, activeTables).fullText;
    } catch {
      return 'Analyzed and rendered with SigCurve.';
    }
  }, [activeWs, activeSnap.results, activeTables]);

  const handlePaperMouseMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!activeScene) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const relY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const info = describeSvgTarget(e.target as Element, activeScene, relX, relY);
    setHoverReadout({
      label: info.label,
      detail: info.detail,
      xPx: e.clientX - rect.left,
      yPx: e.clientY - rect.top,
    });
  };

  return (
    <div
      className="app sc-notion-embed"
      data-theme={s.theme}
      data-testid="notion-embed-view"
      data-embed-mode={decodedEmbed ? 'payload' : 'workspace'}
      style={{ display: 'flex', flexDirection: 'column', height: '100dvh' }}
    >
      <div className="sc-notion-embed-bar">
        <div className="sc-row" style={{ gap: 8, minWidth: 0 }}>
          <SigCurveLogoMark size={18} />
          <strong
            style={{
              color: 'var(--ink)',
              fontSize: 13,
              fontWeight: 600,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {activeWs.name}
          </strong>
          {decodedEmbed && (
            <span className="sc-badge sc-badge-fit sc-badge-pill" data-testid="notion-embed-payload-badge">
              Self-contained
            </span>
          )}
        </div>

        <div className="sc-row" style={{ gap: 6 }}>
          {(activeWs.plots.length > 1 || activeWs.layouts.length > 0) && (
            <select
              className="sc-select"
              aria-label="Select figure"
              value={`${currentSection}:${currentId}`}
              onChange={(e) => {
                const [sec, id] = e.target.value.split(':');
                if ((sec === 'graphs' || sec === 'layouts') && id) {
                  if (decodedEmbed) {
                    setEmbedSelection({ section: sec, id });
                  } else {
                    s.setSelection(sec, id);
                  }
                }
              }}
            >
              {activeWs.plots.map((p) => (
                <option key={p.id} value={`graphs:${p.id}`}>
                  {p.name}
                </option>
              ))}
              {activeWs.layouts.map((l) => (
                <option key={l.id} value={`layouts:${l.id}`}>
                  Layout: {l.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            className="sc-btn sc-btn-sm"
            onClick={() => setShowStats((v) => !v)}
          >
            {showStats ? 'Hide Stats' : 'Show Stats'}
          </button>

          <button
            type="button"
            className={`sc-btn sc-btn-sm ${drawerOpen ? 'sc-btn-active' : ''}`}
            data-testid="notion-embed-drawer-toggle"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen((v) => !v)}
          >
            <span>Stats &amp; Methods {drawerOpen ? '▴' : '▾'}</span>
          </button>

          <button
            type="button"
            className="sc-btn sc-btn-icon"
            data-testid="theme-toggle"
            aria-label="Toggle theme"
            onClick={() => s.setTheme(s.theme === 'light' ? 'dark' : 'light')}
          >
            <Icon name={s.theme === 'light' ? 'moon' : 'sun'} size={14} />
          </button>

          <a
            href={openHref}
            target="_blank"
            rel="noreferrer"
            className="sc-btn sc-btn-sm sc-btn-primary"
            style={{ textDecoration: 'none' }}
          >
            Open in SigCurve
          </a>
        </div>
      </div>

      <div className="sc-notion-embed-body" style={{ justifyContent: drawerOpen ? 'flex-start' : 'center' }}>
        {activeScene ? (
          <div
            className="sc-paper-sheet"
            data-testid="notion-embed-paper"
            style={{
              position: 'relative',
              width: `min(94vw, ${Math.round(activeScene.widthMm * 4.5)}px)`,
              aspectRatio: `${activeScene.widthMm} / ${activeScene.heightMm}`,
              borderRadius: 4,
              flexShrink: 0,
            }}
            onMouseMove={handlePaperMouseMove}
            onMouseLeave={() => setHoverReadout(null)}
          >
            <div style={{ width: '100%', height: '100%' }} dangerouslySetInnerHTML={{ __html: svgMarkup }} />
            {hoverReadout && (
              <div
                data-testid="notion-embed-hover-readout"
                style={{
                  position: 'absolute',
                  left: Math.min(hoverReadout.xPx + 12, Math.max(8, activeScene.widthMm * 4.5 - 210)),
                  top: Math.max(8, hoverReadout.yPx - 36),
                  pointerEvents: 'none',
                  zIndex: 20,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '3px 9px',
                  borderRadius: 9999,
                  background: 'var(--ink)',
                  color: 'var(--inverse)',
                  fontSize: 11,
                  lineHeight: '15px',
                  boxShadow: 'var(--shadow-md)',
                  whiteSpace: 'nowrap',
                }}
              >
                <strong style={{ fontWeight: 600 }}>{hoverReadout.label}</strong>
                <span className="sc-mono" style={{ opacity: 0.86 }}>
                  {hoverReadout.detail}
                </span>
              </div>
            )}
          </div>
        ) : (
          <div style={{ color: 'var(--mute)', fontSize: 13 }}>No figure available.</div>
        )}

        {showStats && headlineStats.length > 0 && (
          <div
            className="sc-row"
            style={{ flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}
            data-testid="notion-embed-stats"
          >
            {headlineStats.map((pill, i) => (
              <span key={i} className="sc-badge sc-badge-fit sc-mono" style={{ fontSize: 11 }}>
                {pill}
              </span>
            ))}
          </div>
        )}

        {/* Collapsible Stats & Methods Drawer */}
        {drawerOpen && (
          <section
            data-testid="notion-embed-drawer"
            aria-label="Statistics and Methods"
            style={{
              width: 'min(94vw, 760px)',
              borderRadius: 10,
              border: '1px solid var(--edge)',
              background: 'var(--elev)',
              boxShadow: 'var(--shadow-sm)',
              overflow: 'hidden',
              flexShrink: 0,
            }}
          >
            <div
              className="sc-spread"
              style={{
                padding: '9px 14px',
                borderBottom: '1px solid var(--line)',
                background: 'var(--panel)',
              }}
            >
              <div className="sc-row" style={{ gap: 8 }}>
                <Icon name="file-text" size={13} />
                <strong style={{ fontSize: 12.5, color: 'var(--ink)' }}>
                  Statistics &amp; Reproducible Methods
                </strong>
                <span className="sc-badge">{statRows.length} analysis</span>
              </div>
              <button
                type="button"
                className="sc-btn sc-btn-sm"
                onClick={async () => {
                  await copyToClipboard(methodsText);
                  setCopiedMethods(true);
                  window.setTimeout(() => setCopiedMethods(false), 1800);
                }}
              >
                <Icon name={copiedMethods ? 'check' : 'copy'} size={12} />
                <span>{copiedMethods ? 'Copied ✓' : 'Copy Methods'}</span>
              </button>
            </div>

            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {statRows.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {statRows.map((row, idx) => (
                    <div
                      key={idx}
                      className="sc-spread"
                      style={{
                        padding: '6px 10px',
                        borderRadius: 6,
                        background: 'var(--panel)',
                        border: '1px solid var(--line)',
                        gap: 10,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div className="sc-row" style={{ gap: 6 }}>
                        <strong style={{ fontSize: 12, color: 'var(--ink)' }}>{row.name}</strong>
                        <span className="sc-badge">{row.method}</span>
                      </div>
                      <span className="sc-mono" style={{ fontSize: 11.5, color: 'var(--fit)' }}>
                        {row.pill}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <p
                style={{
                  margin: 0,
                  fontSize: 12,
                  lineHeight: '18px',
                  color: 'var(--text)',
                  padding: '10px 12px',
                  borderRadius: 6,
                  background: 'var(--panel)',
                  border: '1px solid var(--line)',
                }}
              >
                {methodsText}
              </p>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
