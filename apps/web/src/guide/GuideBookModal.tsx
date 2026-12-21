import { useEffect, useState } from 'react';
import { useStudio } from '../store/workspaceStore';
import { GuideBookView } from './GuideBookView';
import type { GuideChapterId } from './guideContent';

let pendingGuideChapter: GuideChapterId | undefined;

export function setPendingGuideChapter(chapter: GuideChapterId) {
  pendingGuideChapter = chapter;
}

function consumePendingGuideChapter(): GuideChapterId | undefined {
  const ch = pendingGuideChapter;
  pendingGuideChapter = undefined;
  return ch;
}

export function GuideBookModal({ close }: { close: () => void }) {
  const s = useStudio();
  const [initialChapter] = useState<GuideChapterId>(
    () => consumePendingGuideChapter() ?? 'quickstart',
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close]);

  return (
    <div
      className="sc-modal-backdrop"
      data-testid="guide-book-modal"
      role="dialog"
      aria-modal="true"
      aria-label="SigCurve User and Biostatistics Guide Book"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
      style={{
        padding: 18,
      }}
    >
      <div
        style={{
          width: 'min(1180px, 95vw)',
          height: 'min(860px, 90vh)',
          borderRadius: 12,
          overflow: 'hidden',
          border: '1px solid var(--edge)',
          boxShadow: 'var(--shadow-lg)',
          background: 'var(--bg)',
        }}
      >
        <GuideBookView
          standalone={false}
          initialChapter={initialChapter}
          theme={s.theme}
          isDesktop={s.isDesktop}
          onClose={close}
        />
      </div>
    </div>
  );
}
