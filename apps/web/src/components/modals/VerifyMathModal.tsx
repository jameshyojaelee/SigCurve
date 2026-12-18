import { useEffect, useState } from 'react';
import {
  formatSelfTestCertificateJson,
  formatSelfTestCertificateMarkdown,
  type ScientificSelfTestReport,
} from '@sigcurve/stat-core';
import { triggerFileDownload } from '../../store/importers';
import { useStudio } from '../../store/workspaceStore';
import { computeClient } from '../../workers/computeClient';
import { copyToClipboard, fmtNum, Icon, Modal } from '../UI';

const CATEGORIES: Array<{ id: string; label: string; sub: string }> = [
  { id: 'nist_strd', label: 'NIST StRD', sub: 'Certified nonlinear benchmarks' },
  { id: 'nlreg_pharma', label: 'Pharmacology NLReg', sub: '4PL / 5PL & profile CIs' },
  { id: 'math_distributions', label: 'Distributions', sub: 'Exact special functions' },
  { id: 'biostatistics', label: 'Biostatistics', sub: 'R 4.4.1 & SciPy parity' },
];

export function VerifyMathModal({ close }: { close: () => void }) {
  const s = useStudio();
  const [report, setReport] = useState<ScientificSelfTestReport | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [showTable, setShowTable] = useState(false);
  const [copiedCert, setCopiedCert] = useState(false);

  const runBattery = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await computeClient.runSelfTest({ engineVersion: '0.1.0' });
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  useEffect(() => {
    void runBattery();
  }, []);

  const filteredChecks = report
    ? categoryFilter === 'all'
      ? report.checks
      : report.checks.filter((c) => c.category === categoryFilter)
    : [];

  return (
    <Modal
      id="verify-math-modal"
      title="Verify Math"
      wide
      close={close}
      footer={
        <>
          <button
            type="button"
            className="sc-btn"
            disabled={running}
            onClick={() => void runBattery()}
          >
            Re-Run
          </button>
          <button
            type="button"
            className="sc-btn"
            disabled={!report}
            data-testid="verify-copy-cert"
            onClick={async () => {
              if (!report) return;
              const md = formatSelfTestCertificateMarkdown(report);
              await copyToClipboard(md);
              setCopiedCert(true);
              window.setTimeout(() => setCopiedCert(false), 1800);
              s.notify('Copied Verification Certificate (Markdown)');
            }}
          >
            <Icon name={copiedCert ? 'check' : 'copy'} size={13} />
            <span>{copiedCert ? 'Copied ✓' : 'Copy .md'}</span>
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            disabled={!report}
            data-testid="verify-download-json"
            onClick={() => {
              if (!report) return;
              triggerFileDownload(
                'sigcurve-verification-certificate.json',
                formatSelfTestCertificateJson(report),
                'application/json',
              );
              s.notify('Downloaded Verification Certificate JSON');
            }}
          >
            <Icon name="download" size={13} />
            <span>Export Certificate</span>
          </button>
        </>
      }
    >
      {running && (
        <div
          className="sc-row"
          style={{
            padding: '12px 14px',
            borderRadius: 6,
            background: 'var(--fit-bg)',
            border: '1px solid var(--fit)',
            color: 'var(--fit)',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          <Icon name="shield-check" size={15} />
          <span>Running offline numerical self-test…</span>
        </div>
      )}
      {error && <div className="sc-badge sc-badge-error">{error}</div>}

      {report && (
        <>
          {/* Hero Verification Badge */}
          <div
            data-testid="verify-summary"
            className="sc-spread"
            style={{
              padding: '14px 16px',
              borderRadius: 8,
              border: `1px solid ${report.passed ? 'var(--success)' : 'var(--error)'}`,
              background: report.passed ? 'var(--success-bg)' : 'var(--error-bg)',
              flexWrap: 'wrap',
              gap: 12,
            }}
          >
            <div className="sc-row" style={{ gap: 10 }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  background: 'var(--elev)',
                  color: report.passed ? 'var(--success)' : 'var(--error)',
                  border: `1px solid ${report.passed ? 'var(--success)' : 'var(--error)'}`,
                }}
              >
                <Icon name="shield-check" size={18} />
              </span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <div className="sc-row" style={{ gap: 8 }}>
                  <strong style={{ fontSize: 15, color: 'var(--ink)' }}>
                    {report.passedChecks} / {report.totalChecks} checks passed
                  </strong>
                  <span className={`sc-badge ${report.passed ? 'sc-badge-success' : 'sc-badge-error'}`}>
                    {report.passed ? 'PASS' : 'FAIL'}
                  </span>
                </div>
                <span style={{ fontSize: 12, color: 'var(--mute)' }}>
                  Verified in {Math.max(1, Math.round(report.totalElapsedMs))} ms · Offline Float64 engine
                </span>
              </div>
            </div>

            <button
              type="button"
              className="sc-btn sc-btn-sm"
              data-testid="verify-toggle-checks"
              onClick={() => setShowTable((v) => !v)}
            >
              {showTable
                ? `Hide all ${report.totalChecks} checks ▴`
                : `Show all ${report.totalChecks} checks ▾`}
            </button>
          </div>

          {/* 4-Category Summary Grid */}
          <div className="sc-card-grid cols-4">
            {CATEGORIES.map((cat) => {
              const catChecks = report.checks.filter((c) => c.category === cat.id);
              const catPassed = catChecks.filter((c) => c.passed).length;
              const allOk = catChecks.length > 0 && catPassed === catChecks.length;
              const maxErr = report.maxErrorByCategory[cat.id as keyof typeof report.maxErrorByCategory] ?? 0;
              const isSelected = showTable && categoryFilter === cat.id;

              return (
                <button
                  key={cat.id}
                  type="button"
                  className={`sc-kpi-card ${allOk ? 'success' : 'error'} ${isSelected ? 'accent' : ''}`}
                  style={{ textAlign: 'left', cursor: 'pointer' }}
                  onClick={() => {
                    setCategoryFilter(cat.id);
                    setShowTable(true);
                  }}
                >
                  <div className="sc-kpi-label">
                    <span>{cat.label}</span>
                    <span className={`sc-badge sc-badge-pill ${allOk ? 'sc-badge-success' : 'sc-badge-error'}`}>
                      {catPassed}/{catChecks.length}
                    </span>
                  </div>
                  <div className="sc-kpi-value sc-mono" style={{ fontSize: 14, lineHeight: '20px' }}>
                    Max Δ {fmtNum(maxErr, 2)}
                  </div>
                  <div className="sc-kpi-sub">{cat.sub}</div>
                </button>
              );
            })}
          </div>

          {/* Expandable Raw Check Table */}
          {showTable && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="sc-subtabs underline">
                {[
                  { id: 'all', label: `All (${report.checks.length})` },
                  ...CATEGORIES.map((c) => ({ id: c.id, label: c.label })),
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`sc-subtab ${categoryFilter === t.id ? 'active' : ''}`}
                    onClick={() => setCategoryFilter(t.id)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div style={{ overflowX: 'auto', maxHeight: '38dvh', border: '1px solid var(--edge)', borderRadius: 6 }}>
                <table className="sc-stat-table">
                  <thead>
                    <tr>
                      <th>Check</th>
                      <th>Reference</th>
                      <th className="num">Expected</th>
                      <th className="num">Actual</th>
                      <th className="num">Delta</th>
                      <th className="num">Tol</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredChecks.map((chk) => (
                      <tr key={chk.id}>
                        <td>
                          <strong style={{ fontWeight: 500 }}>{chk.name}</strong>
                          <div style={{ fontSize: 11, color: 'var(--mute)' }}>{chk.metric}</div>
                        </td>
                        <td style={{ fontSize: 11, color: 'var(--mute)' }}>{chk.referenceSource}</td>
                        <td className="num sc-mono">{fmtNum(chk.expected, 6)}</td>
                        <td className="num sc-mono">{fmtNum(chk.actual, 6)}</td>
                        <td className="num sc-mono">{chk.error.toExponential(1)}</td>
                        <td className="num sc-mono">{chk.tolerance.toExponential(0)}</td>
                        <td>
                          <span className={`sc-badge ${chk.passed ? 'sc-badge-success' : 'sc-badge-error'}`}>
                            {chk.passed ? 'PASS' : 'FAIL'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
