import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  formatSelfTestCertificateMarkdown,
  listAlgorithmRegistry,
  SIGCURVE_ENGINE_VERSION,
  type MethodSignature,
  type ParityStatus,
  type ScientificSelfTestReport,
} from '@sigcurve/stat-core';
import { triggerFileDownload } from '../../store/importers';
import { useStudio } from '../../store/workspaceStore';
import { computeClient } from '../../workers/computeClient';
import { copyToClipboard, fmtNum, Icon, Modal } from '../UI';

type VerifyModalTab = 'selftest' | 'registry';
type ParityFilter = 'all' | ParityStatus;

const CATEGORIES: Array<{ id: string; label: string; sub: string }> = [
  { id: 'nist_strd', label: 'NIST StRD', sub: 'Certified nonlinear benchmarks' },
  { id: 'nlreg_pharma', label: 'Pharmacology NLReg', sub: '4PL / 5PL & profile CIs' },
  { id: 'math_distributions', label: 'Distributions', sub: 'Exact special functions' },
  { id: 'biostatistics', label: 'Biostatistics', sub: 'R 4.4.1 & SciPy parity' },
];

// FIPS 180-4 SHA-256 round constants (pure-JS fallback when Web Crypto SubtleCrypto is unavailable)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8ToBytes(str: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }
  const out: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = ((cp - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

function sha256PureJsHex(bytes: Uint8Array): string {
  const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000);
  const bitLenLo = (bytes.length * 8) >>> 0;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(off + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const a15 = w[i - 15]!;
      const a2 = w[i - 2]!;
      const s0 = ((a15 >>> 7) | (a15 << 25)) ^ ((a15 >>> 18) | (a15 << 14)) ^ (a15 >>> 3);
      const s1 = ((a2 >>> 17) | (a2 << 15)) ^ ((a2 >>> 19) | (a2 << 13)) ^ (a2 >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('');
}

async function computeSha256HexAsync(input: string): Promise<string> {
  const bytes = utf8ToBytes(input);
  try {
    const subtle = typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;
    if (subtle && typeof subtle.digest === 'function') {
      const buf = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(buf).set(bytes);
      const digest = await subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fall back cleanly to pure-JS FIPS 180-4 SHA-256
  }
  return sha256PureJsHex(bytes);
}

function buildValidationCertificatePayload(
  report: ScientificSelfTestReport,
  algorithmRegistry: MethodSignature[],
) {
  return {
    schema: 'sigcurve-validation-certificate-v1' as const,
    engineName: report.engineName,
    engineVersion: report.engineVersion || SIGCURVE_ENGINE_VERSION,
    schemaVersion: report.schemaVersion,
    generatedAt: report.timestamp,
    status: report.passed ? ('PASS' as const) : ('FAIL' as const),
    summary: {
      passed: report.passedChecks,
      failed: report.failedChecks,
      total: report.totalChecks,
      passRate: report.totalChecks > 0 ? report.passedChecks / report.totalChecks : 0,
      allPassed: report.passed,
      elapsedMs: report.totalElapsedMs,
      algorithmRegistryCount: algorithmRegistry.length,
    },
    checks: report.checks,
    algorithmRegistry,
  };
}

function parityBadgeInfo(status: ParityStatus): { label: string; className: string } {
  switch (status) {
    case 'exact':
      return { label: 'R / SciPy Verified', className: 'sc-badge sc-badge-pill sc-badge-success' };
    case 'documented_variant':
      return { label: 'Documented Variant', className: 'sc-badge sc-badge-pill sc-badge-accent' };
    case 'sigcurve_enhanced':
      return { label: 'SigCurve Enhanced', className: 'sc-badge sc-badge-pill sc-badge-fit' };
  }
}

export function VerifyMathModal({ close }: { close: () => void }) {
  const s = useStudio();
  const [activeTab, setActiveTab] = useState<VerifyModalTab>('selftest');
  const [report, setReport] = useState<ScientificSelfTestReport | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [showTable, setShowTable] = useState(false);
  const [copiedCert, setCopiedCert] = useState(false);
  const [certCache, setCertCache] = useState<{ sha256: string; json: string } | null>(null);

  // Algorithm Registry tab state
  const registry = useMemo(() => listAlgorithmRegistry(), []);
  const [registryQuery, setRegistryQuery] = useState('');
  const [parityFilter, setParityFilter] = useState<ParityFilter>('all');
  const [expandedAlgoId, setExpandedAlgoId] = useState<string | null>(null);

  const runBattery = async () => {
    setRunning(true);
    setError(null);
    setCertCache(null);
    try {
      const res = await computeClient.runSelfTest({ engineVersion: SIGCURVE_ENGINE_VERSION });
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

  useEffect(() => {
    if (!report) {
      setCertCache(null);
      return;
    }
    let cancelled = false;
    const payload = buildValidationCertificatePayload(report, registry);
    const canonical = JSON.stringify(payload);
    void computeSha256HexAsync(canonical).then((sha256) => {
      if (cancelled) return;
      const json = JSON.stringify({ ...payload, sha256 }, null, 2) + '\n';
      setCertCache({ sha256, json });
    });
    return () => {
      cancelled = true;
    };
  }, [report, registry]);

  const filteredChecks = report
    ? categoryFilter === 'all'
      ? report.checks
      : report.checks.filter((c) => c.category === categoryFilter)
    : [];

  const filteredRegistry = useMemo(() => {
    const q = registryQuery.trim().toLowerCase();
    return registry.filter((entry) => {
      if (parityFilter !== 'all' && entry.prismParityStatus !== parityFilter) return false;
      if (!q) return true;
      return (
        entry.displayName.toLowerCase().includes(q) ||
        entry.algorithmId.toLowerCase().includes(q) ||
        entry.variant.toLowerCase().includes(q) ||
        entry.citation.toLowerCase().includes(q) ||
        entry.rEquivalent.toLowerCase().includes(q) ||
        entry.pythonEquivalent.toLowerCase().includes(q) ||
        entry.prismParityNote.toLowerCase().includes(q)
      );
    });
  }, [registry, registryQuery, parityFilter]);

  const handleDownloadCertificate = () => {
    if (!report) return;
    let json = certCache?.json;
    if (!json) {
      const payload = buildValidationCertificatePayload(report, registry);
      const sha256 = sha256PureJsHex(utf8ToBytes(JSON.stringify(payload)));
      json = JSON.stringify({ ...payload, sha256 }, null, 2) + '\n';
    }
    triggerFileDownload(
      'sigcurve-validation-certificate.json',
      json,
      'application/json',
    );
    s.notify('Downloaded GxP Validation Certificate (SHA-256 JSON)');
  };

  return (
    <Modal
      id="verify-math-modal"
      title="Verify Math & Algorithm Registry"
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
            onClick={handleDownloadCertificate}
          >
            <Icon name="download" size={13} />
            <span>Download Certificate</span>
          </button>
        </>
      }
    >
      {/* Sleek 2-Tab Switch: Self-Test Checks | Algorithm Registry & Parity */}
      <div className="sc-verify-toolbar">
        <div
          className="sc-subtabs"
          role="tablist"
          aria-label="Verification sections"
          data-active-index={activeTab === 'selftest' ? 0 : 1}
          style={{
            ['--seg-index' as string]: activeTab === 'selftest' ? 0 : 1,
            ['--seg-count' as string]: 2,
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'selftest'}
            className={`sc-subtab ${activeTab === 'selftest' ? 'active' : ''}`}
            data-testid="verify-tab-selftest"
            onClick={() => setActiveTab('selftest')}
          >
            <Icon name="shield-check" size={12} />
            <span>Self-Test Checks</span>
            {report && (
              <span
                className={`sc-badge sc-badge-pill ${report.passed ? 'sc-badge-success' : 'sc-badge-error'}`}
                style={{ marginLeft: 2 }}
              >
                {report.passedChecks}/{report.totalChecks}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'registry'}
            className={`sc-subtab ${activeTab === 'registry' ? 'active' : ''}`}
            data-testid="verify-tab-registry"
            onClick={() => setActiveTab('registry')}
          >
            <Icon name="file-text" size={12} />
            <span>Algorithm Registry &amp; Parity</span>
            <span className="sc-badge sc-badge-pill" style={{ marginLeft: 2 }}>
              {registry.length}
            </span>
          </button>
        </div>

        {certCache && (
          <span
            className="sc-verify-sha-pill"
            data-testid="verify-sha256"
            title={`SHA-256 Validation Certificate Digest: ${certCache.sha256}`}
          >
            SHA-256: {certCache.sha256.slice(0, 16)}…
          </span>
        )}
      </div>

      {/* Tab 1: Self-Test Checks */}
      {activeTab === 'selftest' && (
        <>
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
                      Verified in {Math.max(1, Math.round(report.totalElapsedMs))} ms · Offline Float64 engine ·{' '}
                      {registry.length} documented algorithms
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
                  const maxErr =
                    report.maxErrorByCategory[cat.id as keyof typeof report.maxErrorByCategory] ?? 0;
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
        </>
      )}

      {/* Tab 2: Algorithm Registry & Parity */}
      {activeTab === 'registry' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }} data-testid="verify-registry-panel">
          <div className="sc-verify-toolbar">
            <div className="sc-verify-search">
              <span className="sc-verify-search-icon">
                <Icon name="search" size={13} />
              </span>
              <input
                type="search"
                className="sc-input sc-verify-search-input"
                data-testid="verify-registry-search"
                aria-label="Filter algorithm registry"
                placeholder="Filter method, variant, citation, R or Python call…"
                value={registryQuery}
                onChange={(e) => setRegistryQuery(e.target.value)}
              />
            </div>

            <div className="sc-row" style={{ gap: 5, flexWrap: 'wrap' }}>
              {(
                [
                  ['all', `All (${registry.length})`],
                  ['exact', 'R / SciPy Verified'],
                  ['documented_variant', 'Documented Variant'],
                  ['sigcurve_enhanced', 'Enhanced'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`sc-chip ${parityFilter === id ? 'active' : ''}`}
                  onClick={() => setParityFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="sc-spread" style={{ fontSize: 11.5, color: 'var(--mute)' }}>
            <span>
              Showing <strong style={{ color: 'var(--ink)' }}>{filteredRegistry.length}</strong> of {registry.length}{' '}
              verified methods · Click any row to inspect formula, R 4.4 / Python calls &amp; divergence notes
            </span>
          </div>

          <div
            data-testid="verify-registry-scope-note"
            style={{
              fontSize: 11.5,
              color: 'var(--mute)',
              lineHeight: 1.45,
              padding: '7px 10px',
              borderRadius: 6,
              border: '1px solid var(--edge)',
              background: 'var(--surface-2, var(--bg))',
            }}
          >
            <strong style={{ color: 'var(--ink)' }}>Clean-room verification scope: </strong>
            R 4.4, Python (SciPy/statsmodels/lifelines), and NIST StRD parity are continuously machine-verified in CI.
            Prism 10 notes compare against GraphPad&rsquo;s publicly documented guides and peer-reviewed papers&mdash;SigCurve
            does not reverse-engineer or execute proprietary Prism binaries, so unpublished Prism solver heuristics
            (REML, ROUT, LM/profile-CI edge cases, small-sample exact tie cutoffs, missing-cell 2-way ANOVA) may differ
            slightly.
          </div>

          <div
            style={{
              overflowX: 'auto',
              maxHeight: '46dvh',
              border: '1px solid var(--edge)',
              borderRadius: 6,
            }}
          >
            <table className="sc-stat-table sc-registry-table" data-testid="verify-registry-table">
              <thead>
                <tr>
                  <th style={{ width: '24%' }}>Method</th>
                  <th style={{ width: '34%' }}>Exact Variant</th>
                  <th style={{ width: '24%' }}>Citation</th>
                  <th style={{ width: '18%' }}>Prism / R / Python</th>
                </tr>
              </thead>
              <tbody>
                {filteredRegistry.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ textAlign: 'center', color: 'var(--mute)', padding: '20px 12px' }}>
                      No algorithms match &ldquo;{registryQuery}&rdquo;.
                    </td>
                  </tr>
                ) : (
                  filteredRegistry.map((entry) => {
                    const expanded = expandedAlgoId === entry.algorithmId;
                    const badge = parityBadgeInfo(entry.prismParityStatus);
                    return (
                      <Fragment key={entry.algorithmId}>
                        <tr
                          className="sc-registry-row"
                          aria-expanded={expanded}
                          data-testid={`registry-row-${entry.algorithmId}`}
                          onClick={() => setExpandedAlgoId(expanded ? null : entry.algorithmId)}
                        >
                          <td>
                            <div className="sc-row" style={{ gap: 5, alignItems: 'flex-start' }}>
                              <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} />
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 600, color: 'var(--ink)' }}>{entry.displayName}</div>
                                <div className="sc-mono" style={{ fontSize: 10.5, color: 'var(--mute)' }}>
                                  {entry.algorithmId}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td style={{ fontSize: 11.5, color: 'var(--text)' }}>{entry.variant}</td>
                          <td style={{ fontSize: 11.5, color: 'var(--mute)' }}>{entry.citation}</td>
                          <td>
                            <span className={badge.className}>{badge.label}</span>
                          </td>
                        </tr>
                        {expanded && (
                          <tr className="sc-registry-detail-row" data-testid={`registry-detail-${entry.algorithmId}`}>
                            <td colSpan={4}>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
                                <div className="sc-provenance-field">
                                  <span className="sc-provenance-k">Formula Summary</span>
                                  <pre className="sc-provenance-code">{entry.formulaSummary}</pre>
                                </div>
                                <div className="sc-provenance-grid">
                                  <div className="sc-provenance-field">
                                    <span className="sc-provenance-k">R 4.4 Equivalent</span>
                                    <pre className="sc-provenance-code">{entry.rEquivalent}</pre>
                                  </div>
                                  <div className="sc-provenance-field">
                                    <span className="sc-provenance-k">Python Equivalent</span>
                                    <pre className="sc-provenance-code">{entry.pythonEquivalent}</pre>
                                  </div>
                                </div>
                                <div className="sc-provenance-note">
                                  <strong style={{ color: 'var(--ink)' }}>Prism 10 Parity (Published Spec): </strong>
                                  {entry.prismParityNote}
                                </div>
                                {entry.knownDivergences.length > 0 && (
                                  <div className="sc-provenance-divergences">
                                    <div className="sc-provenance-divergences-title">
                                      <Icon name="info" size={12} />
                                      <span>Known Cross-Software Divergences</span>
                                    </div>
                                    <ul className="sc-provenance-divergences-list">
                                      {entry.knownDivergences.map((note, idx) => (
                                        <li key={idx}>{note}</li>
                                      ))}
                                    </ul>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
