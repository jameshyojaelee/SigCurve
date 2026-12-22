import { useState } from 'react';
import { getOsiHost, triggerOsiHaptic } from '../store/desktopBridge';
import { useStudio } from '../store/workspaceStore';

/**
 * Compact, safe-area-aware mobile host bar rendered ONLY when SigCurve runs inside
 * the unified OpenScienceInfra-iOS host (`window.__OSI_HOST__`).
 *
 * Exposes: `← Hub`, `SigCurve` brand pill, 1-tap `Send to FigSmith` handoff, and native `Share`.
 */
export function MobileHostBar() {
  const s = useStudio();
  const host = getOsiHost();
  const [sending, setSending] = useState(false);
  const [sharing, setSharing] = useState(false);

  if (!host) return null;

  const handleReturnToHub = () => {
    void triggerOsiHaptic('selection');
    host.returnToHub();
  };

  const handleSendToFigSmith = async () => {
    if (sending) return;
    setSending(true);
    try {
      void triggerOsiHaptic('light');
      await s.sendFigureToFigSmith();
    } finally {
      setSending(false);
    }
  };

  const handleShare = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      void triggerOsiHaptic('light');
      await s.shareActiveFigure();
    } finally {
      setSharing(false);
    }
  };

  return (
    <div
      className="sc-osi-host-bar"
      role="banner"
      aria-label="SigCurve mobile host bar"
      data-testid="osi-mobile-host-bar"
    >
      <button
        type="button"
        className="sc-osi-host-btn sc-osi-host-hub"
        data-testid="osi-return-hub-btn"
        onClick={handleReturnToHub}
      >
        ← Hub
      </button>

      <div className="sc-osi-host-title" data-testid="osi-studio-title">
        <span className="sc-osi-host-dot" aria-hidden="true" />
        <span>SigCurve</span>
      </div>

      <div className="sc-osi-host-actions">
        <button
          type="button"
          className="sc-osi-host-btn"
          data-testid="osi-send-figsmith-btn"
          aria-label="Send to FigSmith"
          disabled={sending}
          title="Send active figure SVG straight to FigSmith"
          onClick={() => void handleSendToFigSmith()}
        >
          {sending ? 'Sending…' : 'FigSmith'}
        </button>

        <button
          type="button"
          className="sc-osi-host-btn sc-osi-host-share"
          data-testid="osi-share-btn"
          disabled={sharing}
          title="Share active figure or project via iOS Share Sheet"
          onClick={() => void handleShare()}
        >
          {sharing ? 'Sharing…' : 'Share'}
        </button>
      </div>
    </div>
  );
}
