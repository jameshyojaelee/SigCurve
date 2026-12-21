import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { SIGCURVE_APP_VERSION } from '../store/updateChecker';
import {
  GUIDE_CHAPTERS,
  searchGuideChapters,
  type GuideBlock,
  type GuideChapter,
  type GuideChapterId,
} from './guideContent';
import './guide.css';

export interface GuideBookViewProps {
  /** True when mounted on the standalone /guide/ web portal; false inside Studio modal */
  standalone?: boolean;
  /** Optional chapter to open initially */
  initialChapter?: GuideChapterId;
  /** Current theme when embedded inside Studio ('light' | 'dark') */
  theme?: 'light' | 'dark';
  /** Callback to close when embedded inside a Studio modal */
  onClose?: () => void;
  /** True when running inside Tauri Desktop runtime (suppresses external web tab links) */
  isDesktop?: boolean;
}

const VALID_CHAPTER_IDS = new Set<string>(GUIDE_CHAPTERS.map((c) => c.id));

function resolveChapterFromHash(): GuideChapterId | null {
  if (typeof window === 'undefined') return null;
  const raw = window.location.hash.replace(/^#/, '').trim();
  if (!raw) return null;
  if (VALID_CHAPTER_IDS.has(raw)) return raw as GuideChapterId;
  for (const ch of GUIDE_CHAPTERS) {
    if (ch.sections.some((s) => s.id === raw)) return ch.id;
  }
  return null;
}

function readInitialStandaloneTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = localStorage.getItem('sigcurve:theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function renderInlineText(text: string) {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={idx} className="sc-guide-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function resolveFigureSrc(rawSrc: string, standalone: boolean): string {
  const filename = rawSrc.replace(/^(\.\.\/guide\/|\.\/guide\/|\.\/)/, '');
  return standalone ? `./${filename}` : `./guide/${filename}`;
}

function GuideBlockRenderer({
  block,
  standalone,
  copiedCode,
  onCopyCode,
  printMode = false,
}: {
  block: GuideBlock;
  standalone: boolean;
  copiedCode: string | null;
  onCopyCode: (code: string) => void;
  printMode?: boolean;
}) {
  switch (block.type) {
    case 'p':
      return <p className="sc-guide-p">{renderInlineText(block.text)}</p>;

    case 'bullets':
      return (
        <ul className="sc-guide-bullets">
          {block.items.map((item, idx) => (
            <li key={idx}>
              {item.lead ? <strong>{item.lead} </strong> : null}
              {renderInlineText(item.text)}
            </li>
          ))}
        </ul>
      );

    case 'steps':
      return (
        <ol className="sc-guide-steps">
          {block.items.map((step, idx) => (
            <li key={idx} className="sc-guide-step">
              <span className="sc-guide-step-num">{idx + 1}</span>
              <div>
                <div className="sc-guide-step-title">{step.title}</div>
                <div className="sc-guide-step-body">{renderInlineText(step.body)}</div>
              </div>
            </li>
          ))}
        </ol>
      );

    case 'callout':
      return (
        <div className={`sc-guide-callout ${block.tone}`}>
          <div className="sc-guide-callout-title">{block.title}</div>
          <div className="sc-guide-callout-text">{renderInlineText(block.text)}</div>
        </div>
      );

    case 'table':
      return (
        <div className="sc-guide-table-wrap">
          <table className="sc-guide-table">
            <thead>
              <tr>
                {block.headers.map((h, i) => (
                  <th key={i}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci}>{renderInlineText(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );

    case 'cards':
      return (
        <div className="sc-guide-cards">
          {block.items.map((card, idx) => (
            <div key={idx} className="sc-guide-card">
              <div className="sc-guide-card-head">
                <span className="sc-guide-card-badge">{card.badge}</span>
                <span className="sc-guide-card-title">{card.title}</span>
              </div>
              <div className="sc-guide-card-detail">{renderInlineText(card.detail)}</div>
            </div>
          ))}
        </div>
      );

    case 'code': {
      const isCopied = copiedCode === block.code;
      return (
        <div className="sc-guide-code-box">
          <div className="sc-guide-code-head">
            <span>{block.label}</span>
            {!printMode && (
              <button
                type="button"
                className="sc-guide-code-copy"
                data-testid="guide-copy-code"
                onClick={() => onCopyCode(block.code)}
              >
                {isCopied ? 'Copied ✓' : 'Copy'}
              </button>
            )}
          </div>
          <pre className="sc-guide-code-pre">{block.code}</pre>
        </div>
      );
    }

    case 'figure':
      return (
        <figure className="sc-guide-figure">
          <img
            src={resolveFigureSrc(block.src, standalone)}
            alt={block.alt}
            loading="lazy"
          />
          <figcaption>{block.caption}</figcaption>
        </figure>
      );
  }
}

function ChapterContent({
  chapter,
  standalone,
  copiedCode,
  onCopyCode,
  printMode = false,
}: {
  chapter: GuideChapter;
  standalone: boolean;
  copiedCode: string | null;
  onCopyCode: (code: string) => void;
  printMode?: boolean;
}) {
  return (
    <>
      <div className="sc-guide-eyebrow-row">
        <span className="sc-guide-eyebrow">
          Chapter {chapter.number} · {chapter.eyebrow}
        </span>
        <span className="sc-guide-meta-pill">{chapter.readMinutes} min read</span>
      </div>
      {printMode ? (
        <h2 className="sc-guide-h1">{chapter.title}</h2>
      ) : (
        <h1 className="sc-guide-h1" data-testid="guide-chapter-heading">
          {chapter.title}
        </h1>
      )}
      <p className="sc-guide-lead">{chapter.summary}</p>

      {chapter.sections.map((section) => (
        <section
          key={section.id}
          id={printMode ? undefined : section.id}
          className="sc-guide-section"
          data-testid={printMode ? undefined : `guide-section-${section.id}`}
        >
          <h2 className="sc-guide-h2">{section.title}</h2>
          {section.blocks.map((block, bIdx) => (
            <GuideBlockRenderer
              key={bIdx}
              block={block}
              standalone={standalone}
              copiedCode={copiedCode}
              onCopyCode={onCopyCode}
              printMode={printMode}
            />
          ))}
        </section>
      ))}
    </>
  );
}

export function GuideBookView({
  standalone = false,
  initialChapter,
  theme: externalTheme,
  onClose,
  isDesktop = false,
}: GuideBookViewProps) {
  const [chapterId, setChapterId] = useState<GuideChapterId>(() => {
    if (standalone) {
      return resolveChapterFromHash() ?? initialChapter ?? 'quickstart';
    }
    return initialChapter ?? 'quickstart';
  });
  const [search, setSearch] = useState('');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [standaloneTheme, setStandaloneTheme] = useState<'light' | 'dark'>(() =>
    readInitialStandaloneTheme(),
  );
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);

  const effectiveTheme = standalone ? standaloneTheme : (externalTheme ?? 'light');

  useEffect(() => {
    if (!standalone) return;
    document.documentElement.setAttribute('data-theme', standaloneTheme);
  }, [standalone, standaloneTheme]);

  useEffect(() => {
    if (!standalone) return;
    const onHashChange = () => {
      const next = resolveChapterFromHash();
      if (next) setChapterId(next);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [standalone]);

  useEffect(() => {
    if (!standalone) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') || (!inInput && e.key === '/')) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [standalone]);

  const searchMatches = useMemo(() => searchGuideChapters(search), [search]);

  const activeChapter = useMemo(
    () => GUIDE_CHAPTERS.find((c) => c.id === chapterId) ?? GUIDE_CHAPTERS[0]!,
    [chapterId],
  );

  const activeIndex = GUIDE_CHAPTERS.findIndex((c) => c.id === activeChapter.id);
  const prevChapter = activeIndex > 0 ? GUIDE_CHAPTERS[activeIndex - 1] : null;
  const nextChapter =
    activeIndex >= 0 && activeIndex < GUIDE_CHAPTERS.length - 1
      ? GUIDE_CHAPTERS[activeIndex + 1]
      : null;

  const selectChapter = (id: GuideChapterId, sectionAnchor?: string) => {
    setChapterId(id);
    setMobileNavOpen(false);
    if (standalone && typeof window !== 'undefined') {
      const targetHash = sectionAnchor ? `#${sectionAnchor}` : `#${id}`;
      window.history.replaceState(null, '', targetHash);
    }
    if (typeof window !== 'undefined') {
      if (sectionAnchor) {
        window.requestAnimationFrame(() => {
          document.getElementById(sectionAnchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      } else if (standalone) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        bodyScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  };

  const handleCopyCode = (code: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(code).catch(() => {});
    }
    setCopiedCode(code);
    window.setTimeout(() => {
      setCopiedCode((cur) => (cur === code ? null : cur));
    }, 1800);
  };

  const handleToggleTheme = () => {
    const next = standaloneTheme === 'dark' ? 'light' : 'dark';
    setStandaloneTheme(next);
    try {
      localStorage.setItem('sigcurve:theme', next);
    } catch {
      // ignore
    }
  };

  const handlePrintPdf = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  const iconHref = standalone ? '../sigcurve-icon.svg' : './sigcurve-icon.svg';

  return (
    <div
      className={`sc-guide-root ${standalone ? 'standalone' : 'embedded'}`}
      data-guide-theme={effectiveTheme}
      data-testid="sigcurve-guide-book"
    >
      {/* Interactive Screen Shell */}
      <div className="sc-guide-shell" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
        <header className="sc-guide-header">
          <div className="sc-guide-header-inner">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
              <button
                type="button"
                className="sc-guide-btn sc-guide-mobile-toggle"
                aria-expanded={mobileNavOpen}
                onClick={() => setMobileNavOpen((v) => !v)}
              >
                {mobileNavOpen ? 'Close Chapters' : 'Chapters ▾'}
              </button>
              {standalone ? (
                <a className="sc-guide-brand" href="../">
                  <img src={iconHref} alt="SigCurve" />
                  <span>SigCurve</span>
                  <span className="sc-guide-brand-pill">Guide Book</span>
                </a>
              ) : (
                <div className="sc-guide-brand">
                  <img src={iconHref} alt="SigCurve" />
                  <span>SigCurve Guide Book</span>
                  <span className="sc-guide-brand-pill">v{SIGCURVE_APP_VERSION}</span>
                </div>
              )}
            </div>

            <div className="sc-guide-search-wrap">
              <span className="sc-guide-search-icon" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
              </span>
              <input
                ref={searchInputRef}
                type="search"
                className="sc-guide-search"
                data-testid="guide-search-input"
                aria-label="Search SigCurve Guide Book"
                placeholder="Search guide (e.g. 4PL, Claude, Prism, SuperPlot)…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {standalone && !search && <span className="sc-guide-search-kbd">/</span>}
            </div>

            <div className="sc-guide-actions">
              <button
                type="button"
                className="sc-guide-btn"
                data-testid="guide-print-btn"
                title="Print or save the complete 8-chapter handbook as a clean PDF"
                onClick={handlePrintPdf}
              >
                Print / Save PDF
              </button>

              {standalone ? (
                <>
                  <button
                    type="button"
                    className="sc-guide-btn"
                    data-testid="guide-theme-toggle"
                    onClick={handleToggleTheme}
                  >
                    {standaloneTheme === 'dark' ? 'Light Paper' : 'Dark Graphite'}
                  </button>
                  <a className="sc-guide-btn" href="../download/">
                    Download
                  </a>
                  <a className="sc-guide-btn primary" href="../">
                    Launch Web Studio →
                  </a>
                </>
              ) : (
                <>
                  {!isDesktop && (
                    <a
                      className="sc-guide-btn"
                      data-testid="guide-open-standalone"
                      href={`./guide/#${activeChapter.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open Page ↗
                    </a>
                  )}
                  {onClose && (
                    <button
                      type="button"
                      className="sc-guide-btn primary"
                      data-testid="guide-close-btn"
                      onClick={onClose}
                    >
                      Done
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </header>

        <div className="sc-guide-body" ref={bodyScrollRef}>
          {/* Left Chapter Navigation */}
          <aside className={`sc-guide-sidebar ${mobileNavOpen ? 'open' : ''}`} aria-label="Guide chapters">
            <div className="sc-guide-nav-label">Handbook Chapters</div>
            <ul className="sc-guide-nav-list">
              {GUIDE_CHAPTERS.map((ch) => {
                const isActive = ch.id === activeChapter.id;
                return (
                  <li key={ch.id}>
                    <button
                      type="button"
                      data-testid={`guide-nav-${ch.id}`}
                      aria-current={isActive ? 'page' : undefined}
                      className={`sc-guide-nav-item ${isActive ? 'active' : ''}`}
                      onClick={() => selectChapter(ch.id)}
                    >
                      <span className="sc-guide-nav-num">{ch.number}</span>
                      <span>{ch.shortTitle}</span>
                    </button>
                  </li>
                );
              })}
            </ul>

            <div className="sc-guide-sidebar-foot">
              <span>SigCurve v{SIGCURVE_APP_VERSION} · MIT Open Source</span>
              <span>Local-first · Zero telemetry</span>
            </div>
          </aside>

          {/* Main Reading Column */}
          <article className="sc-guide-article">
            {search.trim() && (
              <div className="sc-guide-search-results" data-testid="guide-search-results">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <strong style={{ fontSize: 12.5, color: 'var(--g-ink)' }}>
                    {searchMatches.length === 0
                      ? `No handbook sections match “${search.trim()}”.`
                      : `Matching chapters (${searchMatches.length}) for “${search.trim()}”:`}
                  </strong>
                  <button
                    type="button"
                    className="sc-guide-code-copy"
                    onClick={() => setSearch('')}
                  >
                    Clear
                  </button>
                </div>
                {searchMatches.length > 0 && (
                  <div className="sc-guide-search-chips">
                    {searchMatches.map(({ chapter, matchedSections }) => (
                      <button
                        key={chapter.id}
                        type="button"
                        data-testid={`guide-search-hit-${chapter.id}`}
                        className="sc-guide-search-chip"
                        onClick={() => selectChapter(chapter.id, matchedSections[0]?.id)}
                      >
                        {chapter.number}. {chapter.shortTitle}
                        {matchedSections[0] ? ` → ${matchedSections[0].title}` : ''}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <ChapterContent
              chapter={activeChapter}
              standalone={standalone}
              copiedCode={copiedCode}
              onCopyCode={handleCopyCode}
            />

            <nav className="sc-guide-pager" aria-label="Chapter pagination">
              <div>
                {prevChapter && (
                  <button
                    type="button"
                    className="sc-guide-pager-btn"
                    data-testid="guide-prev-chapter"
                    onClick={() => selectChapter(prevChapter.id)}
                  >
                    <span className="sc-guide-pager-dir">← Previous</span>
                    <span className="sc-guide-pager-title">
                      {prevChapter.number}. {prevChapter.shortTitle}
                    </span>
                  </button>
                )}
              </div>
              <div>
                {nextChapter && (
                  <button
                    type="button"
                    className="sc-guide-pager-btn next"
                    data-testid="guide-next-chapter"
                    onClick={() => selectChapter(nextChapter.id)}
                  >
                    <span className="sc-guide-pager-dir">Next →</span>
                    <span className="sc-guide-pager-title">
                      {nextChapter.number}. {nextChapter.shortTitle}
                    </span>
                  </button>
                )}
              </div>
            </nav>
          </article>

          {/* Right On-This-Page Outline (standalone wide viewport) */}
          {standalone && (
            <aside className="sc-guide-toc" aria-label="On this page">
              <div className="sc-guide-toc-title">On This Page</div>
              {activeChapter.sections.map((sec) => (
                <a
                  key={sec.id}
                  href={`#${sec.id}`}
                  className="sc-guide-toc-link"
                  onClick={(e) => {
                    e.preventDefault();
                    selectChapter(activeChapter.id, sec.id);
                  }}
                >
                  {sec.title}
                </a>
              ))}
            </aside>
          )}
        </div>
      </div>

      {/* Print-Only Complete 8-Chapter Handbook (rendered cleanly on Print / Save PDF) */}
      <div className="sc-guide-print-book" aria-hidden="true">
        <div className="sc-guide-print-cover">
          <div style={{ fontSize: 12, fontWeight: 700, color: '#1d4ed8', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
            SigCurve v{SIGCURVE_APP_VERSION} · MIT Open Source
          </div>
          <h1 style={{ fontSize: 28, margin: '4px 0 6px', color: '#111114' }}>
            SigCurve User &amp; Biostatistics Guide Book
          </h1>
          <p style={{ margin: 0, fontSize: 13.5, color: '#4b5563' }}>
            Local-first biostatistics, nonlinear regression, 11-instrument drop-to-plot, publication graphing,
            reproducible R/Python export, and zero-API-key AI workflows.
          </p>
        </div>
        {GUIDE_CHAPTERS.map((ch) => (
          <div key={ch.id} className="sc-guide-print-chapter">
            <ChapterContent
              chapter={ch}
              standalone={standalone}
              copiedCode={null}
              onCopyCode={() => {}}
              printMode
            />
          </div>
        ))}
      </div>
    </div>
  );
}
