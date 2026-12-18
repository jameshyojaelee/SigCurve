import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';

export type IconName =
  | 'table'
  | 'transform'
  | 'analysis'
  | 'graph'
  | 'layout'
  | 'undo'
  | 'redo'
  | 'sun'
  | 'moon'
  | 'upload'
  | 'download'
  | 'plus'
  | 'chevron-right'
  | 'chevron-down'
  | 'arrow-right'
  | 'close'
  | 'check'
  | 'warning'
  | 'info'
  | 'code'
  | 'file-text'
  | 'shield-check'
  | 'notion'
  | 'cpu'
  | 'sliders'
  | 'sidebar'
  | 'history'
  | 'eye'
  | 'copy'
  | 'zoom-in'
  | 'zoom-out'
  | 'maximize'
  | 'trash'
  | 'sparkle'
  | 'search'
  | 'command'
  | 'more-horizontal'
  | 'grid'
  | 'layers'
  | 'palette'
  | 'flask'
  | 'activity'
  | 'external-link'
  | 'keyboard'
  | 'help'
  | 'wand';

/**
 * 16 px scientific-editorial stroke icons (1.5 px stroke weight per VISUAL_DESIGN_SPEC §2).
 * Zero external icon fonts or CDNs.
 */
export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    style: { flexShrink: 0 },
  };

  switch (name) {
    case 'table':
      return (
        <svg {...common}>
          <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
          <line x1="2" y1="6" x2="14" y2="6" />
          <line x1="6.5" y1="6" x2="6.5" y2="13.5" />
          <line x1="2" y1="9.75" x2="14" y2="9.75" />
        </svg>
      );
    case 'transform':
      return (
        <svg {...common}>
          <path d="M2.5 5h8.5M8.5 2.5L11 5 8.5 7.5" />
          <path d="M13.5 11H5M7.5 8.5L5 11l2.5 2.5" />
        </svg>
      );
    case 'analysis':
      return (
        <svg {...common}>
          <path d="M2.5 13.5h11" />
          <path d="M3.5 11.5c2 0 2.5-7 4.5-7s2.5 7 4.5 7" />
          <line x1="8" y1="2.5" x2="8" y2="13.5" strokeDasharray="1.5 1.5" />
        </svg>
      );
    case 'graph':
      return (
        <svg {...common}>
          <path d="M2.5 2.5v11h11" />
          <path d="M4.5 11.5c1.8 0 2.2-7 4.2-7 1.7 0 2.3 3.2 4.3 3.2" />
          <circle cx="8.7" cy="4.5" r="1.1" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'layout':
      return (
        <svg {...common}>
          <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
          <line x1="8" y1="2.5" x2="8" y2="13.5" />
          <line x1="8" y1="8" x2="14" y2="8" />
        </svg>
      );
    case 'undo':
      return (
        <svg {...common}>
          <path d="M5.5 4.5L2.5 7.5l3 3" />
          <path d="M3 7.5h6.5a3.5 3.5 0 0 1 0 7H7.5" />
        </svg>
      );
    case 'redo':
      return (
        <svg {...common}>
          <path d="M10.5 4.5l3 3-3 3" />
          <path d="M13 7.5H6.5a3.5 3.5 0 0 0 0 7H8.5" />
        </svg>
      );
    case 'sun':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="2.8" />
          <path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1" />
        </svg>
      );
    case 'moon':
      return (
        <svg {...common}>
          <path d="M13 9.8A5.2 5.2 0 0 1 6.2 3a5.5 5.5 0 1 0 6.8 6.8Z" />
        </svg>
      );
    case 'upload':
      return (
        <svg {...common}>
          <path d="M8 10.5V3M5 5.5L8 2.5l3 3" />
          <path d="M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" />
        </svg>
      );
    case 'download':
      return (
        <svg {...common}>
          <path d="M8 2.5v7.5M5 7.5l3 3 3-3" />
          <path d="M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...common}>
          <path d="M8 3.2v9.6M3.2 8h9.6" />
        </svg>
      );
    case 'chevron-right':
      return (
        <svg {...common}>
          <path d="M6 3.5L10.5 8 6 12.5" />
        </svg>
      );
    case 'chevron-down':
      return (
        <svg {...common}>
          <path d="M3.5 6L8 10.5 12.5 6" />
        </svg>
      );
    case 'arrow-right':
      return (
        <svg {...common}>
          <path d="M3 8h10M9 4l4 4-4 4" />
        </svg>
      );
    case 'close':
      return (
        <svg {...common}>
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common}>
          <path d="M3 8.5l3.2 3.2L13 4.5" />
        </svg>
      );
    case 'warning':
      return (
        <svg {...common}>
          <path d="M8 2.2L14 13H2L8 2.2Z" />
          <line x1="8" y1="6.3" x2="8" y2="9.4" />
          <circle cx="8" cy="11.4" r="0.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'info':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6" />
          <line x1="8" y1="7.2" x2="8" y2="11" />
          <circle cx="8" cy="5.1" r="0.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'code':
      return (
        <svg {...common}>
          <path d="M5.2 4.5L2 8l3.2 3.5M10.8 4.5L14 8l-3.2 3.5M9 3l-2 10" />
        </svg>
      );
    case 'file-text':
      return (
        <svg {...common}>
          <path d="M4 2h5.5L13 5.5V14H4V2Z" />
          <path d="M9.5 2v3.5H13M6 8h5M6 10.8h4" />
        </svg>
      );
    case 'shield-check':
      return (
        <svg {...common}>
          <path d="M8 1.8l5 2v4c0 3.2-2.2 5.4-5 6.4-2.8-1-5-3.2-5-6.4v-4l5-2Z" />
          <path d="M5.7 8.2l1.6 1.6 3.2-3.3" />
        </svg>
      );
    case 'notion':
      return (
        <svg {...common}>
          <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
          <path d="M5.5 11V5l5 6V5" />
        </svg>
      );
    case 'cpu':
      return (
        <svg {...common}>
          <rect x="4.5" y="4.5" width="7" height="7" rx="1" />
          <path d="M6.5 2v2.5M9.5 2v2.5M6.5 11.5V14M9.5 11.5V14M2 6.5h2.5M2 9.5h2.5M11.5 6.5H14M11.5 9.5H14" />
        </svg>
      );
    case 'sliders':
      return (
        <svg {...common}>
          <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
          <circle cx="6" cy="4.5" r="1.4" fill="var(--panel)" />
          <circle cx="10.5" cy="8" r="1.4" fill="var(--panel)" />
          <circle cx="5" cy="11.5" r="1.4" fill="var(--panel)" />
        </svg>
      );
    case 'sidebar':
      return (
        <svg {...common}>
          <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
          <line x1="6" y1="2.5" x2="6" y2="13.5" />
        </svg>
      );
    case 'history':
      return (
        <svg {...common}>
          <path d="M3 8a5 5 0 1 0 1.4-3.5L3 6" />
          <path d="M3 3v3h3M8 5.2V8l2 1.2" />
        </svg>
      );
    case 'eye':
      return (
        <svg {...common}>
          <path d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8Z" />
          <circle cx="8" cy="8" r="1.8" />
        </svg>
      );
    case 'copy':
      return (
        <svg {...common}>
          <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
          <path d="M10.5 5.5V3.7a1.2 1.2 0 0 0-1.2-1.2H3.7a1.2 1.2 0 0 0-1.2 1.2v5.6a1.2 1.2 0 0 0 1.2 1.2h1.8" />
        </svg>
      );
    case 'zoom-in':
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="4.5" />
          <path d="M10.5 10.5L13.8 13.8M7 5v4M5 7h4" />
        </svg>
      );
    case 'zoom-out':
      return (
        <svg {...common}>
          <circle cx="7" cy="7" r="4.5" />
          <path d="M10.5 10.5L13.8 13.8M5 7h4" />
        </svg>
      );
    case 'maximize':
      return (
        <svg {...common}>
          <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
        </svg>
      );
    case 'trash':
      return (
        <svg {...common}>
          <path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" />
        </svg>
      );
    case 'sparkle':
      return (
        <svg {...common}>
          <path d="M8 2l1.4 4.1L13.5 7.5l-4.1 1.4L8 13l-1.4-4.1L2.5 7.5l4.1-1.4L8 2Z" />
        </svg>
      );
    case 'search':
      return (
        <svg {...common}>
          <circle cx="7.2" cy="7.2" r="4.6" />
          <path d="M10.7 10.7L13.8 13.8" />
        </svg>
      );
    case 'command':
      return (
        <svg {...common}>
          <path d="M5.5 5.5V4a1.5 1.5 0 1 0-1.5 1.5h1.5Zm0 0h5m0 0V4A1.5 1.5 0 1 1 12 5.5h-1.5Zm0 0v5m0 0H12a1.5 1.5 0 1 1-1.5 1.5v-1.5Zm0 0h-5m0 0V12A1.5 1.5 0 1 1 4 10.5h1.5Zm0 0v-5" />
        </svg>
      );
    case 'more-horizontal':
      return (
        <svg {...common}>
          <circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none" />
          <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
          <circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'grid':
      return (
        <svg {...common}>
          <rect x="2.2" y="2.2" width="4.6" height="4.6" rx="1" />
          <rect x="9.2" y="2.2" width="4.6" height="4.6" rx="1" />
          <rect x="2.2" y="9.2" width="4.6" height="4.6" rx="1" />
          <rect x="9.2" y="9.2" width="4.6" height="4.6" rx="1" />
        </svg>
      );
    case 'layers':
      return (
        <svg {...common}>
          <path d="M8 2.4L13.8 5.6 8 8.8 2.2 5.6 8 2.4Z" />
          <path d="M2.2 8.6L8 11.8l5.8-3.2" />
          <path d="M2.2 11.4L8 14.2l5.8-2.8" />
        </svg>
      );
    case 'palette':
      return (
        <svg {...common}>
          <path d="M8 2.2a5.8 5.8 0 1 0 0 11.6h1a1.5 1.5 0 0 0 1.2-2.4 1.3 1.3 0 0 1 1-2.1h1A1.6 1.6 0 0 0 13.8 7.7 5.8 5.8 0 0 0 8 2.2Z" />
          <circle cx="5.5" cy="6.6" r="0.7" fill="currentColor" stroke="none" />
          <circle cx="8" cy="5.1" r="0.7" fill="currentColor" stroke="none" />
          <circle cx="10.4" cy="6.6" r="0.7" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'flask':
      return (
        <svg {...common}>
          <path d="M6 2.5h4M6.8 2.5v3.8L3.4 12a1.3 1.3 0 0 0 1.1 2h7a1.3 1.3 0 0 0 1.1-2L9.2 6.3V2.5" />
          <path d="M4.8 10.2h6.4" />
        </svg>
      );
    case 'activity':
      return (
        <svg {...common}>
          <path d="M2 8.5h2.6l1.7-4.3 3 7.6 1.8-3.3H14" />
        </svg>
      );
    case 'external-link':
      return (
        <svg {...common}>
          <path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5" />
          <path d="M12.5 9.2v3.3a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3.3" />
        </svg>
      );
    case 'keyboard':
      return (
        <svg {...common}>
          <rect x="1.8" y="3.5" width="12.4" height="9" rx="1.5" />
          <path d="M4.2 6.5h1M7 6.5h2M10.8 6.5h1M4.2 9.5h7.6" />
        </svg>
      );
    case 'help':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6" />
          <path d="M6.2 6.2a1.9 1.9 0 0 1 3.6.7c0 1.2-1.8 1.4-1.8 2.4" />
          <circle cx="8" cy="11.4" r="0.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'wand':
      return (
        <svg {...common}>
          <path d="M2.5 13.5l7.2-7.2" />
          <path d="M10.5 2.2v2M10.5 6.8v1.4M7.5 5.2h1.6M12.2 5.2h1.8" />
          <path d="M12.4 2.8l-.8.8M8.8 6.4l-.6.6" />
        </svg>
      );
  }
}

export function SigCurveLogoMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden style={{ flexShrink: 0 }}>
      <rect x="1.5" y="1.5" width="29" height="29" rx="7" fill="var(--elev)" stroke="var(--edge)" strokeWidth="1.5" />
      <line x1="16" y1="6.5" x2="16" y2="25.5" stroke="var(--fit)" strokeWidth="1" strokeDasharray="2 2" opacity="0.65" />
      <line x1="6.5" y1="16" x2="25.5" y2="16" stroke="var(--fit)" strokeWidth="1" strokeDasharray="2 2" opacity="0.65" />
      <path d="M6.5 23.5 C12 23.5, 13.5 16, 16 16 C18.5 16, 20 8.5, 25.5 8.5" stroke="var(--ink)" strokeWidth="2.1" strokeLinecap="round" />
      <circle cx="16" cy="16" r="3.1" fill="var(--elev)" stroke="var(--accent)" strokeWidth="2" />
    </svg>
  );
}

/**
 * Animated collapsible inspector section matching VISUAL_DESIGN_SPEC §5:
 * - Toggles `aria-expanded` immediately
 * - Animates measured section height + 90° disclosure chevron over 160 ms `--ease-panel`
 * - Removes collapsed controls from tab order via `visibility` & conditional mount
 */
export function CollapsibleSection({
  id,
  title,
  badge,
  open,
  highlighted,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  badge?: string;
  open: boolean;
  highlighted?: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<string>(open ? 'auto' : '0px');

  useEffect(() => {
    const el = innerRef.current;
    if (!el) {
      setHeight(open ? 'auto' : '0px');
      return;
    }
    if (open) {
      const h = el.scrollHeight;
      setHeight(`${h}px`);
      const timer = window.setTimeout(() => setHeight('auto'), 180);
      return () => window.clearTimeout(timer);
    } else {
      const h = el.scrollHeight;
      setHeight(`${h}px`);
      const raf = window.requestAnimationFrame(() => setHeight('0px'));
      return () => window.cancelAnimationFrame(raf);
    }
  }, [open]);

  return (
    <section
      className={`sc-section${highlighted ? ' highlighted' : ''}`}
      data-section-id={id}
      data-highlighted={highlighted ? 'true' : undefined}
    >
      <button
        type="button"
        className="sc-section-trigger"
        aria-expanded={open}
        aria-controls={`sc-sec-${id}`}
        onClick={onToggle}
      >
        <span className="sc-row" style={{ gap: 6 }}>
          <span className={`sc-section-chevron ${open ? 'open' : ''}`}>
            <Icon name="chevron-right" size={13} />
          </span>
          <span>{title}</span>
        </span>
        {badge && <span className="sc-badge">{badge}</span>}
      </button>
      <div
        id={`sc-sec-${id}`}
        className="sc-section-body-wrap"
        style={{ height }}
        aria-hidden={!open}
      >
        <div ref={innerRef} className="sc-section-body" style={{ visibility: open ? 'visible' : 'hidden' }}>
          {open ? children : null}
        </div>
      </div>
    </section>
  );
}

/**
 * Refined accessible Modal dialog with crisp entrance animation,
 * clean header hierarchy, optional subtitle/badge, and subtle footer separation.
 */
export function Modal({
  id,
  title,
  subtitle,
  badge,
  wide,
  close,
  footer,
  children,
}: {
  id: string;
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  wide?: boolean;
  close: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    if (typeof window === 'undefined') return;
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
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      data-testid={id}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className={`sc-modal ${wide ? 'sc-modal-wide' : ''}`}>
        <div
          className="sc-modal-head"
          style={subtitle ? { height: 'auto', minHeight: 52, paddingTop: 10, paddingBottom: 10 } : undefined}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <div className="sc-row" style={{ gap: 8 }}>
              <h2 id={`${id}-title`} className="sc-modal-title" style={{ margin: 0 }}>
                {title}
              </h2>
              {badge}
            </div>
            {subtitle && (
              <span
                className="sc-section-muted"
                style={{ fontSize: 12, color: 'var(--mute)', lineHeight: '16px' }}
              >
                {subtitle}
              </span>
            )}
          </div>
          <button
            type="button"
            className="sc-btn sc-btn-ghost sc-btn-icon"
            aria-label="Close modal"
            title="Close (Esc)"
            onClick={close}
          >
            <Icon name="close" size={15} />
          </button>
        </div>
        <div className="sc-modal-body">{children}</div>
        {footer && <div className="sc-modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/* ============================================================================
 * Modern Reusable Primitives (SegmentedControl, KpiCard, EmptyState, TooltipHint)
 * ============================================================================ */

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
  badge?: string | number;
  disabled?: boolean;
  title?: string;
  testId?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  variant = 'pill',
  fullWidth = false,
  className,
  testId,
}: {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  size?: 'sm' | 'md';
  variant?: 'pill' | 'underline';
  fullWidth?: boolean;
  className?: string;
  testId?: string;
}) {
  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const enabled = options.filter((o) => !o.disabled);
    if (enabled.length === 0) return;
    const currentIdx = enabled.findIndex((o) => o.value === value);
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = enabled[(currentIdx + 1) % enabled.length];
      if (next) onChange(next.value);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = enabled[(currentIdx - 1 + enabled.length) % enabled.length];
      if (prev) onChange(prev.value);
    }
  };

  const activeIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const segCount = Math.max(1, options.length);
  const segStyle = {
    '--seg-index': activeIndex,
    '--seg-count': segCount,
  } as CSSProperties;

  return (
    <div
      className={[
        'sc-subtabs',
        fullWidth ? 'full' : '',
        variant === 'underline' ? 'underline' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      role="tablist"
      aria-label={ariaLabel}
      data-testid={testId}
      data-active-index={activeIndex}
      style={segStyle}
      onKeyDown={handleKeyDown}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={opt.disabled}
            title={opt.title}
            data-testid={opt.testId}
            className={`sc-subtab ${active ? 'active' : ''}`}
            style={
              size === 'sm'
                ? { padding: '3px 8px', fontSize: 11, minHeight: 24 }
                : undefined
            }
            onClick={() => onChange(opt.value)}
          >
            {opt.icon && <Icon name={opt.icon} size={size === 'sm' ? 12 : 13} />}
            <span>{opt.label}</span>
            {opt.badge !== undefined && (
              <span className="sc-badge" style={{ marginLeft: 2 }}>
                {opt.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export type KpiTone = 'default' | 'accent' | 'fit' | 'success' | 'warn' | 'error';

const KPI_TONE_COLOR: Record<KpiTone, string> = {
  default: 'var(--ink)',
  accent: 'var(--accent)',
  fit: 'var(--fit)',
  success: 'var(--success)',
  warn: 'var(--amber)',
  error: 'var(--error)',
};

export function KpiCard({
  label,
  value,
  sub,
  badge,
  tone = 'default',
  mono = true,
  className,
  testId,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  badge?: ReactNode;
  tone?: KpiTone;
  mono?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <div
      className={['sc-kpi-card', 'sc-kpi', tone !== 'default' ? tone : '', className]
        .filter(Boolean)
        .join(' ')}
      data-tone={tone}
      data-testid={testId}
    >
      <div className="sc-spread" style={{ gap: 6, marginBottom: 2 }}>
        <span className="sc-kpi-label" style={{ marginBottom: 0 }}>
          {label}
        </span>
        {badge}
      </div>
      <div
        className={`sc-kpi-value ${mono ? 'sc-mono' : ''}`}
        style={{ color: KPI_TONE_COLOR[tone] }}
      >
        {value}
      </div>
      {sub && <div className="sc-kpi-sub">{sub}</div>}
    </div>
  );
}

export function EmptyState({
  icon = 'sparkle',
  title,
  description,
  actions,
  compact = false,
  className,
  testId,
}: {
  icon?: IconName;
  title: string;
  description?: string;
  actions?: ReactNode;
  compact?: boolean;
  className?: string;
  testId?: string;
}) {
  return (
    <div
      className={['sc-empty-state', className].filter(Boolean).join(' ')}
      data-testid={testId}
      style={{
        flex: compact ? undefined : 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        gap: compact ? 8 : 12,
        padding: compact ? '20px 16px' : '40px 24px',
        color: 'var(--mute)',
      }}
    >
      <div
        aria-hidden
        style={{
          width: compact ? 34 : 44,
          height: compact ? 34 : 44,
          borderRadius: 12,
          border: '1px solid var(--edge)',
          background: 'var(--elev)',
          color: 'var(--accent)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: 'var(--shadow-sm)',
        }}
      >
        <Icon name={icon} size={compact ? 16 : 20} />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'center' }}>
        <p className="sc-empty-state-title">{title}</p>
        {description && <p className="sc-empty-state-sub">{description}</p>}
      </div>
      {actions && (
        <div className="sc-row" style={{ gap: 8, marginTop: 2, flexWrap: 'wrap', justifyContent: 'center' }}>
          {actions}
        </div>
      )}
    </div>
  );
}

export function TooltipHint({
  text,
  label = 'More information',
  align = 'right',
  className,
}: {
  text: string;
  label?: string;
  align?: 'left' | 'center' | 'right';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const tipId = useId();
  const wrapRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const posStyle =
    align === 'left'
      ? { left: 0 }
      : align === 'center'
        ? { left: '50%', transform: 'translateX(-50%)' }
        : { right: 0 };

  return (
    <span
      ref={wrapRef}
      className={['sc-helper-tip', className].filter(Boolean).join(' ')}
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        className="sc-btn sc-btn-ghost sc-btn-icon"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        style={{ width: 20, height: 20, minWidth: 20, minHeight: 20, color: 'var(--mute)' }}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <Icon name="info" size={13} />
      </button>
      {open && (
        <span
          id={tipId}
          role="tooltip"
          className="sc-popover-menu"
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            zIndex: 90,
            width: 'max-content',
            maxWidth: 280,
            padding: '8px 10px',
            fontSize: 11.5,
            lineHeight: '16px',
            fontWeight: 400,
            color: 'var(--text)',
            whiteSpace: 'normal',
            textAlign: 'left',
            ...posStyle,
          }}
        >
          {text}
        </span>
      )}
    </span>
  );
}

/**
 * Lightweight zero-layout-shift hover/focus tooltip wrapper for studio buttons.
 * Displays a crisp 1-line plain-English guide + optional shortcut pill.
 */
export function ActionTooltip({
  tip,
  shortcut,
  align = 'center',
  position = 'bottom',
  className,
  children,
}: {
  tip: string;
  shortcut?: string;
  align?: 'left' | 'center' | 'right';
  position?: 'top' | 'bottom';
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const tipId = useId();

  const horizStyle: CSSProperties =
    align === 'left'
      ? { left: 0 }
      : align === 'right'
        ? { right: 0 }
        : { left: '50%', transform: 'translateX(-50%)' };

  const vertStyle: CSSProperties =
    position === 'top'
      ? { bottom: 'calc(100% + 6px)' }
      : { top: 'calc(100% + 6px)' };

  return (
    <span
      className={['sc-action-tip-wrap', className].filter(Boolean).join(' ')}
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      aria-describedby={open ? tipId : undefined}
    >
      {children}
      {open && (
        <span
          id={tipId}
          role="tooltip"
          style={{
            position: 'absolute',
            zIndex: 95,
            pointerEvents: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            width: 'max-content',
            maxWidth: 260,
            padding: '4px 8px',
            borderRadius: 'var(--radius)',
            border: '1px solid var(--edge)',
            background: 'var(--ink)',
            color: 'var(--inverse)',
            fontSize: 11,
            fontWeight: 500,
            lineHeight: '15px',
            whiteSpace: 'nowrap',
            boxShadow: 'var(--shadow-md)',
            ...vertStyle,
            ...horizStyle,
          }}
        >
          <span>{tip}</span>
          {shortcut && (
            <kbd
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '0 4px',
                height: 15,
                borderRadius: 3,
                border: '1px solid color-mix(in srgb, var(--inverse) 28%, transparent)',
                background: 'color-mix(in srgb, var(--inverse) 12%, transparent)',
                fontFamily: 'var(--font-mono)',
                fontSize: 9.5,
                fontWeight: 600,
                color: 'var(--inverse)',
              }}
            >
              {shortcut}
            </kbd>
          )}
        </span>
      )}
    </span>
  );
}

/**
 * Compact minimalist "?" help indicator with 1-line plain-English guide & optional shortcut.
 */
export function HelpTip({
  text,
  shortcut,
  label = 'Feature guide',
  align = 'right',
  className,
}: {
  text: string;
  shortcut?: string;
  label?: string;
  align?: 'left' | 'center' | 'right';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const tipId = useId();
  const wrapRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const posStyle: CSSProperties =
    align === 'left'
      ? { left: 0 }
      : align === 'center'
        ? { left: '50%', transform: 'translateX(-50%)' }
        : { right: 0 };

  return (
    <span
      ref={wrapRef}
      className={className}
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        className="sc-btn sc-btn-ghost sc-btn-icon"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        title={shortcut ? `${text} (${shortcut})` : text}
        style={{ width: 18, height: 18, minWidth: 18, minHeight: 18, color: 'var(--mute)' }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <Icon name="help" size={12} />
      </button>
      {open && (
        <span
          id={tipId}
          role="tooltip"
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            zIndex: 95,
            pointerEvents: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            width: 'max-content',
            maxWidth: 260,
            padding: '5px 8px',
            borderRadius: 'var(--radius)',
            border: '1px solid var(--edge)',
            background: 'var(--ink)',
            color: 'var(--inverse)',
            fontSize: 11,
            fontWeight: 500,
            lineHeight: '15px',
            whiteSpace: 'normal',
            textAlign: 'left',
            boxShadow: 'var(--shadow-md)',
            ...posStyle,
          }}
        >
          <span>{text}</span>
          {shortcut && (
            <kbd
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '0 4px',
                height: 15,
                borderRadius: 3,
                border: '1px solid color-mix(in srgb, var(--inverse) 28%, transparent)',
                background: 'color-mix(in srgb, var(--inverse) 12%, transparent)',
                fontFamily: 'var(--font-mono)',
                fontSize: 9.5,
                fontWeight: 600,
                color: 'var(--inverse)',
                flexShrink: 0,
              }}
            >
              {shortcut}
            </kbd>
          )}
        </span>
      )}
    </span>
  );
}

/** Format numbers cleanly with true minus sign and tabular precision; never round tiny p-values to zero. */
export function fmtNum(val: number | null | undefined, digits = 4): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const safeDigits = Math.max(1, Math.min(100, Math.round(Number.isFinite(digits) ? digits : 4)));
  const sign = val < 0 ? '−' : '';
  const abs = Math.abs(val);
  if (abs === 0) return '0';
  if (abs < 1e-4 || abs >= 1e6) {
    return sign + abs.toExponential(Math.max(1, safeDigits - 1));
  }
  return sign + Number(abs.toPrecision(safeDigits)).toString();
}

export function fmtP(p: number | null | undefined): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return '—';
  if (p < 1e-16) return '< 1e-16';
  if (p < 0.0001) return p.toExponential(2);
  return p.toPrecision(3);
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
