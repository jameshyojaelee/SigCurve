import { useState } from 'react';
import {
  countActiveExclusions,
  type AnalysisNode,
  type DataTable,
  type WorkspaceNote,
} from '@sigcurve/stat-core';
import { useStudio, type StudioSection } from '../store/workspaceStore';
import { Icon, type IconName } from './UI';

function formatTableBadge(table: DataTable): string {
  switch (table.kind) {
    case 'xy':
      return `n=${table.xValues.length}`;
    case 'column': {
      const total = table.columns.reduce(
        (acc, c) => acc + c.values.filter((v) => typeof v === 'number' && Number.isFinite(v)).length,
        0,
      );
      return `n=${total}`;
    }
    case 'grouped':
      return `${table.rowLabels.length}×${table.groups.length}`;
    case 'nested': {
      const bio = table.groups.reduce((acc, g) => acc + g.replicates.length, 0);
      return `n=${bio}`;
    }
    case 'survival': {
      const total = table.arms.reduce((acc, a) => acc + a.times.length, 0);
      return `n=${total}`;
    }
    case 'contingency':
      return `${table.rowLabels.length}×${table.columns.length}`;
    case 'parts_of_whole':
      return `n=${table.slices.length}`;
    case 'multiple_variables': {
      const rows = table.columns[0]?.values.length ?? 0;
      return `n=${rows}`;
    }
  }
}

function formatAnalysisBadge(analysis: AnalysisNode): string {
  const { spec } = analysis;
  switch (spec.kind) {
    case 'nonlinear_regression': {
      const eq = spec.equationId.toLowerCase();
      if (eq.includes('5pl')) return '5PL';
      if (eq.includes('4pl')) return '4PL';
      if (eq.includes('michaelis')) return 'MM';
      return 'Fit';
    }
    case 'two_sample_test':
      if (spec.method === 'welch_t') return 'Welch';
      if (spec.method === 'mann_whitney') return 'MW';
      if (spec.method === 'wilcoxon_signed_rank') return 'Wilcox';
      return 't-test';
    case 'one_way_anova':
      return spec.method === 'kruskal_wallis' ? 'KW' : 'ANOVA';
    case 'two_way_anova':
      return '2-Way';
    case 'nested_model':
      return 'Nested';
    case 'survival':
      return 'KM';
    case 'roc':
      return 'ROC';
    case 'correlation':
      return 'Corr';
    case 'pca':
      return 'PCA';
    case 'contingency':
      return '2×2';
    case 'reml_mixed':
      return 'REML';
    case 'one_sample_test':
      return '1-Samp';
    case 'outliers':
      return 'ROUT';
    case 'assumptions':
      return 'Check';
    case 'descriptive':
      return 'Desc';
    default:
      return 'Stat';
  }
}

export function NavigatorSidebar() {
  const s = useStudio();
  const [collapsed, setCollapsed] = useState<Record<StudioSection, boolean>>({
    tables: false,
    transforms: false,
    analyses: false,
    graphs: false,
    layouts: false,
  });
  const [dragOver, setDragOver] = useState(false);
  const [hoveredTableId, setHoveredTableId] = useState<string | null>(null);
  const [focusedCloneId, setFocusedCloneId] = useState<string | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);

  const toggleGroup = (sec: StudioSection) => {
    setCollapsed((prev) => ({ ...prev, [sec]: !prev[sec] }));
  };

  const totalExclusions = s.workspace.tables.reduce((acc, t) => acc + countActiveExclusions(t), 0);
  const diagCount = s.snapshot.diagnostics.filter((d) => !s.dismissedGuardrails.has(d.id)).length;
  const hasTransforms = s.workspace.transforms.length > 0;

  const primaryNote: WorkspaceNote | undefined = s.workspace.notes?.[0];
  const infoProtocol = primaryNote?.constants?.protocol ?? '';
  const infoLot = primaryNote?.constants?.lot ?? '';
  const infoNotes = primaryNote?.body ?? s.workspace.description ?? '';
  const hasInfoContent = Boolean(infoProtocol.trim() || infoLot.trim() || infoNotes.trim());

  const updateExperimentInfo = (patch: { protocol?: string; lot?: string; body?: string }) => {
    s.commitWorkspace((prev) => {
      const existing = prev.notes?.[0];
      const nextConstants: Record<string, string> = {
        ...(existing?.constants ?? {}),
      };
      if (patch.protocol !== undefined) nextConstants.protocol = patch.protocol;
      if (patch.lot !== undefined) nextConstants.lot = patch.lot;
      const nextBody = patch.body !== undefined ? patch.body : (existing?.body ?? prev.description ?? '');
      const updatedNote: WorkspaceNote = {
        id: existing?.id ?? 'info-main',
        title: existing?.title ?? 'Experiment Info',
        body: nextBody,
        constants: nextConstants,
      };
      const restNotes = prev.notes ? prev.notes.slice(1) : [];
      return {
        ...prev,
        description: nextBody || undefined,
        notes: [updatedNote, ...restNotes],
      };
    });
  };

  const renderGroupHeader = (
    sec: StudioSection,
    label: string,
    count: number,
    onAdd?: () => void,
    addLabel?: string,
  ) => (
    <div className="sc-nav-group-header">
      <button
        type="button"
        className="sc-nav-group-toggle"
        aria-expanded={!collapsed[sec]}
        onClick={() => toggleGroup(sec)}
      >
        <span
          style={{
            display: 'inline-flex',
            transform: collapsed[sec] ? 'rotate(0deg)' : 'rotate(90deg)',
            transition: 'transform var(--dur-fast, 120ms) var(--ease-out)',
          }}
        >
          <Icon name="chevron-right" size={11} />
        </span>
        <span>{label}</span>
        {count > 0 && (
          <span style={{ opacity: 0.6, fontWeight: 500, fontSize: 10.5 }}>{count}</span>
        )}
      </button>
      {onAdd && (
        <button
          type="button"
          className="sc-btn sc-btn-ghost sc-btn-icon sc-nav-add-btn"
          style={{ width: 20, height: 20 }}
          title={addLabel ?? `Add ${label}`}
          aria-label={addLabel ?? `Add ${label}`}
          onClick={onAdd}
        >
          <Icon name="plus" size={12} />
        </button>
      )}
    </div>
  );

  const renderItem = (
    sec: StudioSection,
    id: string,
    name: string,
    icon: IconName,
    badge?: string,
    warnCount?: number,
  ) => {
    const active = s.section === sec && s.activeId === id;
    const familyLinked = s.hoveredFamilyIds.has(id);
    return (
      <button
        key={id}
        type="button"
        className={`sc-nav-row ${active ? 'active' : ''} ${familyLinked ? 'sc-family-linked' : ''}`}
        data-testid={`nav-${sec}-${id}`}
        data-family-linked={familyLinked ? 'true' : undefined}
        title={`${name} — hover to highlight linked Prism family`}
        onMouseEnter={() => s.setHoveredEntity(id)}
        onMouseLeave={() => s.setHoveredEntity(null)}
        onClick={() => s.setSelection(sec, id)}
      >
        <Icon name={icon} size={14} />
        <span className="sc-nav-row-label">{name}</span>
        {warnCount && warnCount > 0 ? (
          <span
            className="sc-nav-row-meta"
            style={{ color: 'var(--amber)', fontWeight: 600 }}
            title={`${warnCount} excluded`}
          >
            {warnCount}×
          </span>
        ) : null}
        {badge && <span className="sc-nav-row-meta">{badge}</span>}
      </button>
    );
  };

  const renderTableItem = (t: DataTable) => {
    const active = s.section === 'tables' && s.activeId === t.id;
    const familyLinked = s.hoveredFamilyIds.has(t.id);
    const warnCount = countActiveExclusions(t);
    const showClone = hoveredTableId === t.id || focusedCloneId === t.id;
    const badge = formatTableBadge(t);

    return (
      <div
        key={t.id}
        className="sc-nav-row-wrap"
        style={{ position: 'relative', display: 'flex', alignItems: 'center', marginBottom: 2 }}
        onMouseEnter={() => {
          setHoveredTableId(t.id);
          s.setHoveredEntity(t.id);
        }}
        onMouseLeave={() => {
          setHoveredTableId((cur) => (cur === t.id ? null : cur));
          s.setHoveredEntity(null);
        }}
      >
        <button
          type="button"
          className={`sc-nav-row ${active ? 'active' : ''} ${familyLinked ? 'sc-family-linked' : ''}`}
          data-testid={`nav-tables-${t.id}`}
          data-family-linked={familyLinked ? 'true' : undefined}
          title={`${t.name} — hover to highlight linked Prism family`}
          style={{
            marginBottom: 0,
            paddingRight: showClone ? 30 : 8,
          }}
          onClick={() => s.setSelection('tables', t.id)}
        >
          <Icon name="table" size={14} />
          <span className="sc-nav-row-label">{t.name}</span>
          {warnCount > 0 && !showClone ? (
            <span
              className="sc-nav-row-meta"
              style={{ color: 'var(--amber)', fontWeight: 600 }}
              title={`${warnCount} excluded`}
            >
              {warnCount}×
            </span>
          ) : null}
          {!showClone && <span className="sc-nav-row-meta">{badge}</span>}
        </button>

        <button
          type="button"
          className="sc-btn sc-btn-ghost sc-btn-icon sc-nav-clone-btn"
          data-testid={`nav-clone-family-${t.id}`}
          aria-label={`Clone Table + Analysis + Graph template for ${t.name}`}
          title="Clone Table + Analysis + Graph template"
          onFocus={() => {
            setFocusedCloneId(t.id);
            s.setHoveredEntity(t.id);
          }}
          onBlur={() => {
            setFocusedCloneId((cur) => (cur === t.id ? null : cur));
            s.setHoveredEntity(null);
          }}
          onClick={(e) => {
            e.stopPropagation();
            s.cloneFamilyTemplate(t.id);
          }}
          style={{
            position: 'absolute',
            right: 4,
            top: '50%',
            transform: 'translateY(-50%)',
            width: 22,
            height: 22,
            minWidth: 22,
            minHeight: 22,
            opacity: showClone ? 1 : 0,
            background: showClone ? 'var(--elev)' : 'transparent',
            borderColor: showClone ? 'var(--edge)' : 'transparent',
            color: 'var(--text)',
            transition: 'opacity var(--dur-fast, 120ms) var(--ease-out)',
          }}
        >
          <Icon name="copy" size={11} />
        </button>
      </div>
    );
  };

  return (
    <aside className="sc-navigator" aria-label="Workspace Navigator" data-testid="navigator-sidebar">
      <div className="sc-nav-scroll">
        {/* 1. Data Tables */}
        <div className="sc-nav-group">
          {renderGroupHeader(
            'tables',
            'Data Tables',
            s.workspace.tables.length,
            () => s.setActiveModal('new-table'),
            'New Data Table',
          )}
          {!collapsed.tables &&
            (s.workspace.tables.length === 0 ? (
              <div className="sc-nav-empty">No tables yet</div>
            ) : (
              s.workspace.tables.map((t) => renderTableItem(t))
            ))}

          {!hasTransforms && s.workspace.tables[0] && !collapsed.tables && (
            <button
              type="button"
              className="sc-btn sc-btn-ghost sc-btn-sm"
              data-testid="nav-add-transform-btn"
              style={{
                width: '100%',
                justifyContent: 'flex-start',
                paddingLeft: 12,
                marginTop: 2,
                color: 'var(--mute)',
                fontSize: 11.5,
              }}
              onClick={() => s.addTransform(s.workspace.tables[0].id)}
            >
              <Icon name="plus" size={11} />
              <span>Transform</span>
            </button>
          )}
        </div>

        {/* 2. Transforms (progressive disclosure: only shown when a transform exists) */}
        {hasTransforms && (
          <div className="sc-nav-group">
            {renderGroupHeader(
              'transforms',
              'Transforms',
              s.workspace.transforms.length,
              s.workspace.tables[0] ? () => s.addTransform(s.workspace.tables[0].id) : undefined,
              'New Transform Pipeline',
            )}
            {!collapsed.transforms &&
              s.workspace.transforms.map((tr) =>
                renderItem('transforms', tr.id, tr.name, 'transform', `${tr.steps.length}×`),
              )}
          </div>
        )}

        {/* 3. Analyses */}
        <div className="sc-nav-group">
          {renderGroupHeader(
            'analyses',
            'Analyses',
            s.workspace.analyses.length,
            () => s.setActiveModal('analyze'),
            'New Statistical Analysis',
          )}
          {!collapsed.analyses &&
            (s.workspace.analyses.length === 0 ? (
              <div className="sc-nav-empty">No analyses yet</div>
            ) : (
              s.workspace.analyses.map((a) =>
                renderItem('analyses', a.id, a.name, 'analysis', formatAnalysisBadge(a)),
              )
            ))}
        </div>

        {/* 4. Graphs */}
        <div className="sc-nav-group">
          {renderGroupHeader(
            'graphs',
            'Graphs',
            s.workspace.plots.length,
            s.workspace.tables[0] ? () => s.addPlot(s.workspace.tables[0].id) : undefined,
            'New Publication Graph',
          )}
          {!collapsed.graphs &&
            (s.workspace.plots.length === 0 ? (
              <div className="sc-nav-empty">No graphs yet</div>
            ) : (
              s.workspace.plots.map((p) =>
                renderItem('graphs', p.id, p.name, 'graph', `${p.widthMm}mm`),
              )
            ))}
        </div>

        {/* 5. Layouts */}
        <div className="sc-nav-group">
          {renderGroupHeader(
            'layouts',
            'Layouts',
            s.workspace.layouts.length,
            () => s.addLayout(),
            'New Multi-Panel Figure Layout',
          )}
          {!collapsed.layouts &&
            (s.workspace.layouts.length === 0 ? (
              <div className="sc-nav-empty">No layouts yet</div>
            ) : (
              s.workspace.layouts.map((l) =>
                renderItem('layouts', l.id, l.name, 'layout', `${l.panels.length}p`),
              )
            ))}
        </div>
      </div>

      {/* Bottom Experiment Info Sheet + Drop-Import Card + Compact Audit & Diagnostics Pills */}
      <div className="sc-nav-pinned">
        <div
          style={{
            border: '1px solid var(--line)',
            borderRadius: 'var(--radius)',
            background: 'var(--elev)',
            overflow: 'hidden',
          }}
        >
          <button
            type="button"
            data-testid="nav-info-toggle"
            aria-expanded={infoOpen}
            title="View or edit Prism-style experiment constants and protocol notes"
            onClick={() => setInfoOpen((v) => !v)}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              padding: '5px 8px',
              border: 0,
              background: 'transparent',
              color: infoOpen ? 'var(--ink)' : 'var(--text)',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <span className="sc-row" style={{ gap: 5, minWidth: 0 }}>
              <Icon name="info" size={12} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                Experiment Info
              </span>
              {hasInfoContent && (
                <span
                  aria-hidden
                  style={{
                    width: 5,
                    height: 5,
                    borderRadius: '50%',
                    background: 'var(--fit)',
                    flexShrink: 0,
                  }}
                />
              )}
            </span>
            <span
              style={{
                display: 'inline-flex',
                color: 'var(--mute)',
                transform: infoOpen ? 'rotate(90deg)' : 'rotate(0deg)',
                transition: 'transform var(--dur-fast, 120ms) var(--ease-out)',
              }}
            >
              <Icon name="chevron-right" size={11} />
            </span>
          </button>

          <div
            className={`sc-accordion-panel ${infoOpen ? 'open' : ''}`}
            data-open={infoOpen ? 'true' : 'false'}
            aria-hidden={!infoOpen}
          >
            <div className="sc-accordion-inner">
              {infoOpen && (
                <div
                  data-testid="nav-info-card"
                  style={{
                    padding: '4px 8px 8px',
                    borderTop: '1px solid var(--line)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                      gap: 5,
                    }}
                  >
                    <input
                      type="text"
                      className="sc-input"
                      data-testid="nav-info-protocol"
                      aria-label="Experiment protocol or assay ID"
                      placeholder="Protocol / ID"
                      title="Assay protocol, ELN page, or experiment ID"
                      value={infoProtocol}
                      onChange={(e) => updateExperimentInfo({ protocol: e.target.value })}
                      style={{ height: 24, padding: '0 6px', fontSize: 11, width: '100%', minWidth: 0 }}
                    />
                    <input
                      type="text"
                      className="sc-input"
                      data-testid="nav-info-lot"
                      aria-label="Reagent lot or batch"
                      placeholder="Lot / Batch"
                      title="Reagent lot, donor batch, or cell passage"
                      value={infoLot}
                      onChange={(e) => updateExperimentInfo({ lot: e.target.value })}
                      style={{ height: 24, padding: '0 6px', fontSize: 11, width: '100%', minWidth: 0 }}
                    />
                  </div>
                  <textarea
                    className="sc-textarea"
                    data-testid="nav-info-notes"
                    aria-label="Experiment notes"
                    rows={3}
                    placeholder="Protocol notes, reagent lots, dilution scheme…"
                    title="Saved inside .sigcurve.json alongside your Prism family"
                    value={infoNotes}
                    onChange={(e) => updateExperimentInfo({ body: e.target.value })}
                    style={{
                      width: '100%',
                      minWidth: 0,
                      padding: '5px 7px',
                      fontSize: 11,
                      lineHeight: '15px',
                      resize: 'none',
                    }}
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          className={`sc-nav-dropzone ${dragOver ? 'drag-over' : ''}`}
          data-testid="nav-import-dropzone"
          title="Import GraphPad Prism (.pzfx/.prism), Excel, tidy CSV, or plate reader files"
          style={{ whiteSpace: 'normal', textAlign: 'center', lineHeight: '15px' }}
          onClick={() => s.setActiveModal('import-wizard')}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (e.dataTransfer.files.length > 0) {
              void s.handleDropFiles(e.dataTransfer.files);
            }
          }}
        >
          <Icon name="upload" size={14} />
          <span>Drop Prism, Excel, CSV or Plate file</span>
        </button>

        <div className="sc-nav-footer-pills">
          <button
            type="button"
            className="sc-btn sc-btn-sm"
            data-testid="audit-log-pill"
            style={{ padding: '0 6px', gap: 4, minWidth: 0 }}
            onClick={() => s.setActiveModal('audit-log')}
            title={`Audit trail: ${s.workspace.provenance.length} events${totalExclusions > 0 ? `, ${totalExclusions} active exclusion(s)` : ''}`}
          >
            <Icon name="history" size={12} />
            <span>Audit</span>
            <span className="sc-section-muted" style={{ fontSize: 10.5 }}>
              {s.workspace.provenance.length}
              {totalExclusions > 0 ? `·${totalExclusions}×` : ''}
            </span>
          </button>

          <button
            type="button"
            className={`sc-btn sc-btn-sm ${diagCount > 0 ? 'sc-badge-warn' : ''}`}
            data-testid="diagnostics-pill"
            aria-label={`Diagnostics (${diagCount})`}
            style={{ padding: '0 6px', gap: 4, minWidth: 0 }}
            onClick={() => s.setActiveModal('audit-log')}
            title={`Methodological diagnostics: ${diagCount} active`}
          >
            <Icon name={diagCount > 0 ? 'warning' : 'check'} size={12} />
            <span>Checks</span>
            <span style={{ fontSize: 10.5, opacity: 0.8 }}>{diagCount}</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
