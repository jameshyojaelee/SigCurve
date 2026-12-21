import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GUIDE_CHAPTERS, searchGuideChapters } from '../src/guide/guideContent';
import { GuideBookView } from '../src/guide/GuideBookView';

describe('SigCurve Guide Book', () => {
  it('defines 8 structured chapters with unique IDs and non-empty sections', () => {
    expect(GUIDE_CHAPTERS).toHaveLength(8);
    const ids = new Set(GUIDE_CHAPTERS.map((c) => c.id));
    expect(ids.size).toBe(8);
    for (const ch of GUIDE_CHAPTERS) {
      expect(ch.sections.length).toBeGreaterThanOrEqual(2);
      for (const sec of ch.sections) {
        expect(sec.blocks.length).toBeGreaterThan(0);
      }
    }
  });

  it('searches across chapters, keywords, tables, and code blocks accurately', () => {
    const aiHits = searchGuideChapters('fable effort');
    expect(aiHits.map((h) => h.chapter.id)).toContain('ai-setup');

    const nlregHits = searchGuideChapters('4pl profile-likelihood');
    expect(nlregHits.map((h) => h.chapter.id)).toContain('biostatistics');

    const instHits = searchGuideChapters('tapestation seahorse');
    expect(instHits.map((h) => h.chapter.id)).toContain('import-instruments');

    const offlineHits = searchGuideChapters('strict offline');
    expect(offlineHits.map((h) => h.chapter.id)).toContain('privacy-verification');

    expect(searchGuideChapters('nonexistent_xyzzy_token_999')).toEqual([]);
  });

  it('renders zero-crash SSR HTML in standalone and embedded modes with full print handbook', () => {
    const standaloneHtml = renderToStaticMarkup(<GuideBookView standalone />);
    expect(standaloneHtml).toContain('data-testid="sigcurve-guide-book"');
    expect(standaloneHtml).toContain('data-testid="guide-print-btn"');
    expect(standaloneHtml).toContain('data-testid="guide-theme-toggle"');
    expect(standaloneHtml).toContain('SigCurve User &amp; Biostatistics Guide Book');
    expect(standaloneHtml).toContain('5-Minute Quickstart');

    const embeddedHtml = renderToStaticMarkup(
      <GuideBookView standalone={false} initialChapter="ai-setup" theme="dark" isDesktop onClose={() => {}} />,
    );
    expect(embeddedHtml).toContain('Connecting Claude, ChatGPT, Gemini or Local Ollama');
    expect(embeddedHtml).toContain('data-guide-theme="dark"');
    // Desktop embedded mode hides external browser-tab link
    expect(embeddedHtml).not.toContain('data-testid="guide-open-standalone"');
  });
});
