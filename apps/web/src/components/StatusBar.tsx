import { countActiveExclusions, type DataTable } from '@sigcurve/stat-core';
import { useStudio } from '../store/workspaceStore';

export interface StatusBarProps {
  onOpenCommandPalette?: () => void;
}

function getDatasetCount(table: DataTable | undefined): number {
  if (!table) return 0;
  switch (table.kind) {
    case 'xy':
      return table.xValues.length;
    case 'column':
      return table.columns.reduce(
        (acc, c) => acc + c.values.filter((v) => typeof v === 'number' && Number.isFinite(v)).length,
        0,
      );
    case 'grouped':
      return table.rowLabels.length * table.groups.length;
    case 'nested':
      return table.groups.reduce((acc, g) => acc + g.replicates.length, 0);
    case 'survival':
      return table.arms.reduce((acc, a) => acc + a.times.length, 0);
    case 'contingency':
      return table.columns.reduce(
        (acc, c) => acc + c.counts.reduce<number>((sum, n) => sum + (n ?? 0), 0),
        0,
      );
    case 'parts_of_whole':
      return table.slices.length;
    case 'multiple_variables':
      return table.columns[0]?.values.length ?? 0;
  }
}

export function StatusBar({ onOpenCommandPalette }: StatusBarProps = {}) {
  const s = useStudio();
  const totalExclusions = s.workspace.tables.reduce((acc, t) => acc + countActiveExclusions(t), 0);

  const sourceTable =
    s.activeTable ??
    (s.activePlot ? s.resolvedTables[s.activePlot.sourceId] : undefined) ??
    (s.activeAnalysis ? s.resolvedTables[s.activeAnalysis.sourceId] : undefined) ??
    s.workspace.tables[0];

  const datasetN = getDatasetCount(sourceTable);

  const contextSummary = (() => {
    if (s.section === 'layouts' && s.activeLayout) {
      return `${s.activeLayout.widthMm} × ${s.activeLayout.heightMm} mm · ${s.activeLayout.panels.length} panel${s.activeLayout.panels.length === 1 ? '' : 's'} · ${s.activeLayout.journalPreset}`;
    }
    if (s.section === 'graphs' && s.activePlot) {
      return `${s.activePlot.widthMm} × ${s.activePlot.heightMm} mm · ${s.activePlot.representation.replaceAll('_', ' ')}`;
    }
    if (s.section === 'analyses' && s.activeAnalysis) {
      return `${s.activeAnalysis.name}${datasetN > 0 ? ` · n = ${datasetN}` : ''}`;
    }
    if (sourceTable) {
      return `${sourceTable.name} · n = ${datasetN}`;
    }
    return 'Empty workspace';
  })();

  const triggerCommandPalette = () => {
    if (onOpenCommandPalette) {
      onOpenCommandPalette();
    } else if (typeof window !== 'undefined') {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    }
  };

  const syncLabel =
    s.wsStatus === 'connected'
      ? 'Live Sync'
      : s.isDesktop && !s.strictOffline
        ? 'Proxy Ready'
        : 'Offline';

  return (
    <footer
      className="sc-status"
      data-testid="status-bar"
      data-computing={s.computing ? 'true' : 'false'}
    >
      {/* Left: Live compute dot, active dataset summary, active exclusions pill */}
      <div className="sc-row" style={{ gap: 10, minWidth: 0, overflow: 'hidden' }}>
        <span
          className="sc-row"
          style={{ gap: 5, flexShrink: 0 }}
          title={s.computing ? 'Recomputing statistics…' : `Computed in ${s.computeMs.toFixed(1)} ms`}
        >
          <span className={`sc-status-dot ${s.computing ? 'computing' : 'online'}`} />
          <span>{s.computing ? 'Computing…' : 'Ready'}</span>
        </span>

        <span className="sc-divider-v" style={{ height: 11 }} />

        <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {contextSummary}
        </span>

        {totalExclusions > 0 && (
          <button
            type="button"
            className="sc-badge sc-badge-warn"
            data-testid="status-exclusions-pill"
            style={{ cursor: 'pointer' }}
            title={`${totalExclusions} non-destructive exclusion${totalExclusions === 1 ? '' : 's'} — click to view Audit Log`}
            onClick={() => s.setActiveModal('audit-log')}
          >
            {totalExclusions} excluded
          </button>
        )}
      </div>

      {/* Right: Optional CVD badge, ⌘K Command Palette hint, Offline/Sync status dot */}
      <div className="sc-row" style={{ gap: 10, flexShrink: 0 }}>
        {s.cvdPreview !== 'none' && (
          <span className="sc-badge sc-badge-warn">CVD Preview: {s.cvdPreview}</span>
        )}

        <button
          type="button"
          className="sc-btn sc-btn-ghost sc-btn-sm"
          data-testid="status-cmdk-btn"
          style={{ height: 20, minHeight: 20, padding: '0 6px', fontSize: 11, color: 'var(--mute)' }}
          onClick={triggerCommandPalette}
          title="Open Command Palette (⌘K)"
        >
          <kbd className="sc-cmdk-kbd" style={{ height: 16, fontSize: 10, minWidth: 18 }}>
            ⌘K
          </kbd>
          <span>Command Palette</span>
        </button>

        {s.isOsiMobile ? (
          <span
            className="sc-row"
            data-testid="status-sync-btn"
            data-offline={s.strictOffline}
            style={{ height: 20, padding: '0 6px', fontSize: 11, gap: 5, color: 'var(--mute)' }}
            title="Local on-device compute"
          >
            <span className="sc-status-dot online" />
            <span>{s.strictOffline ? 'Offline' : 'Proxy Ready'}</span>
          </span>
        ) : (
          <button
            type="button"
            className="sc-btn sc-btn-ghost sc-btn-sm"
            data-testid="status-sync-btn"
            style={{ height: 20, minHeight: 20, padding: '0 6px', fontSize: 11 }}
            onClick={() => s.setActiveModal('agent-hub')}
            title={`Local compute · Live Canvas bridge :47841 (${s.wsStatus})`}
          >
            <span
              className={`sc-status-dot ${s.wsStatus === 'connected' ? 'online' : ''}`}
            />
            <span>{syncLabel}</span>
          </button>
        )}
      </div>
    </footer>
  );
}
