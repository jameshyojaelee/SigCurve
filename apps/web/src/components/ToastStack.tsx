import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Icon, type IconName } from './UI';

export type ToastTone = 'default' | 'success' | 'info' | 'warning' | 'error';

export interface ToastOptions {
  tone?: ToastTone;
  durationMs?: number;
  description?: string;
}

export interface ToastItem {
  id: string;
  message: string;
  description?: string;
  tone: ToastTone;
  createdAt: number;
  exiting?: boolean;
}

export interface ToastContextValue {
  toasts: readonly ToastItem[];
  push: (message: string, options?: ToastOptions) => string;
  toast: (message: string, options?: ToastOptions) => string;
  success: (message: string, description?: string) => string;
  info: (message: string, description?: string) => string;
  warn: (message: string, description?: string) => string;
  error: (message: string, description?: string) => string;
  dismiss: (id: string) => void;
  clear: () => void;
}

const DEFAULT_DURATION_MS = 2600;
const EXIT_ANIMATION_MS = 160;
const MAX_TOASTS = 3;

const NOOP_CONTEXT: ToastContextValue = {
  toasts: [],
  push: () => '',
  toast: () => '',
  success: () => '',
  info: () => '',
  warn: () => '',
  error: () => '',
  dismiss: () => {},
  clear: () => {},
};

const ToastContext = createContext<ToastContextValue>(NOOP_CONTEXT);

/**
 * Infers a crisp visual tone from existing plain-text studio notifications.
 */
export function inferToastTone(message: string): ToastTone {
  const lower = message.toLowerCase();
  if (
    lower.includes('error') ||
    lower.includes('failed') ||
    lower.includes('could not') ||
    lower.includes('invalid')
  ) {
    return 'error';
  }
  if (
    lower.includes('not connected') ||
    lower.includes('warning') ||
    lower.includes('no automated') ||
    lower.includes('disabled')
  ) {
    return 'warning';
  }
  if (
    lower.includes('undid') ||
    lower.includes('redid') ||
    lower.includes('switched') ||
    lower.includes('theme') ||
    lower.includes('mode')
  ) {
    return 'info';
  }
  if (
    lower.includes('copied') ||
    lower.includes('exported') ||
    lower.includes('saved') ||
    lower.includes('created') ||
    lower.includes('loaded') ||
    lower.includes('opened') ||
    lower.includes('updated') ||
    lower.includes('applied') ||
    lower.includes('ran ') ||
    lower.includes('synced') ||
    lower.includes('excluded') ||
    lower.includes('restored') ||
    lower.includes('constrained') ||
    lower.includes('enabled')
  ) {
    return 'success';
  }
  return 'default';
}

const TONE_ICON: Record<ToastTone, IconName> = {
  default: 'sparkle',
  success: 'check',
  info: 'info',
  warning: 'warning',
  error: 'warning',
};

const TONE_CLASS: Record<ToastTone, string> = {
  default: '',
  success: 'sc-toast-success',
  info: 'sc-toast-info',
  warning: 'sc-toast-warn',
  error: 'sc-toast-error',
};

export function ToastViewport() {
  const { toasts, dismiss } = useContext(ToastContext);

  if (toasts.length === 0) return null;

  return (
    <div
      className="sc-toast-stack"
      role="region"
      aria-label="Notifications"
      aria-live="polite"
      data-testid="toast-stack"
    >
      {toasts.map((item, idx) => {
        const isLatest = idx === toasts.length - 1;
        return (
          <div
            key={item.id}
            className={['sc-toast', TONE_CLASS[item.tone], item.exiting ? 'sc-toast--exiting' : '']
              .filter(Boolean)
              .join(' ')}
            role={item.tone === 'error' ? 'alert' : 'status'}
            data-testid={isLatest ? 'studio-toast' : `studio-toast-${item.id}`}
            data-tone={item.tone}
            style={{
              opacity: item.exiting ? 0 : 1,
              transform: item.exiting ? 'translateY(6px) scale(0.97)' : undefined,
              transition: 'opacity 160ms ease, transform 160ms ease',
            }}
          >
            <span
              aria-hidden
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 16,
                height: 16,
                color: 'currentColor',
                opacity: 0.9,
                flexShrink: 0,
              }}
            >
              <Icon name={TONE_ICON[item.tone]} size={13} />
            </span>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, flex: 1 }}>
              <span style={{ lineHeight: '16px' }}>{item.message}</span>
              {item.description && (
                <span style={{ fontSize: 11, opacity: 0.78, lineHeight: '14px' }}>
                  {item.description}
                </span>
              )}
            </div>

            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => dismiss(item.id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 20,
                height: 20,
                border: 0,
                borderRadius: 4,
                background: 'transparent',
                color: 'inherit',
                opacity: 0.65,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function ToastProvider({
  children,
  renderStack = true,
  defaultDurationMs = DEFAULT_DURATION_MS,
}: {
  children: ReactNode;
  /** Set false when rendering `<ToastViewport />` explicitly inside `.app[data-theme]`. */
  renderStack?: boolean;
  defaultDurationMs?: number;
}) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());
  const exitTimersRef = useRef<Map<string, number>>(new Map());
  const seqRef = useRef(0);
  const lastPushRef = useRef<{ message: string; id: string; at: number } | null>(null);

  const clearTimersFor = useCallback((id: string) => {
    if (typeof window === 'undefined') return;
    const t = timersRef.current.get(id);
    if (t !== undefined) {
      window.clearTimeout(t);
      timersRef.current.delete(id);
    }
    const et = exitTimersRef.current.get(id);
    if (et !== undefined) {
      window.clearTimeout(et);
      exitTimersRef.current.delete(id);
    }
  }, []);

  const dismiss = useCallback((id: string) => {
    if (typeof window === 'undefined') {
      setToasts((prev) => prev.filter((item) => item.id !== id));
      return;
    }
    const existingTimer = timersRef.current.get(id);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      timersRef.current.delete(id);
    }
    if (exitTimersRef.current.has(id)) return;

    setToasts((prev) =>
      prev.map((item) => (item.id === id ? { ...item, exiting: true } : item)),
    );
    const exitTimer = window.setTimeout(() => {
      exitTimersRef.current.delete(id);
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, EXIT_ANIMATION_MS);
    exitTimersRef.current.set(id, exitTimer);
  }, []);

  const scheduleAutoDismiss = useCallback(
    (id: string, durationMs: number) => {
      if (typeof window === 'undefined' || durationMs <= 0) return;
      const prevTimer = timersRef.current.get(id);
      if (prevTimer !== undefined) window.clearTimeout(prevTimer);
      const timer = window.setTimeout(() => {
        timersRef.current.delete(id);
        dismiss(id);
      }, durationMs);
      timersRef.current.set(id, timer);
    },
    [dismiss],
  );

  const push = useCallback(
    (message: string, options: ToastOptions = {}): string => {
      const trimmed = message.trim();
      if (!trimmed) return '';
      const now = Date.now();
      const tone = options.tone ?? inferToastTone(trimmed);
      const durationMs = options.durationMs ?? defaultDurationMs;

      // Dedupe rapid identical toasts within 350ms
      const last = lastPushRef.current;
      if (last && last.message === trimmed && now - last.at < 350) {
        lastPushRef.current = { ...last, at: now };
        scheduleAutoDismiss(last.id, durationMs);
        return last.id;
      }

      seqRef.current += 1;
      const id = `toast-${seqRef.current}`;
      lastPushRef.current = { message: trimmed, id, at: now };

      const nextItem: ToastItem = {
        id,
        message: trimmed,
        description: options.description,
        tone,
        createdAt: now,
      };

      setToasts((prev) => {
        const combined = [...prev.filter((item) => !item.exiting), nextItem];
        if (combined.length > MAX_TOASTS) {
          const evicted = combined.slice(0, combined.length - MAX_TOASTS);
          for (const ev of evicted) clearTimersFor(ev.id);
          return combined.slice(-MAX_TOASTS);
        }
        return combined;
      });

      scheduleAutoDismiss(id, durationMs);
      return id;
    },
    [clearTimersFor, defaultDurationMs, scheduleAutoDismiss],
  );

  const clear = useCallback(() => {
    if (typeof window !== 'undefined') {
      for (const timer of timersRef.current.values()) window.clearTimeout(timer);
      for (const timer of exitTimersRef.current.values()) window.clearTimeout(timer);
    }
    timersRef.current.clear();
    exitTimersRef.current.clear();
    lastPushRef.current = null;
    setToasts([]);
  }, []);

  useEffect(() => clear, [clear]);

  const value = useMemo<ToastContextValue>(
    () => ({
      toasts,
      push,
      toast: push,
      success: (msg, description) => push(msg, { tone: 'success', description }),
      info: (msg, description) => push(msg, { tone: 'info', description }),
      warn: (msg, description) => push(msg, { tone: 'warning', description }),
      error: (msg, description) => push(msg, { tone: 'error', description }),
      dismiss,
      clear,
    }),
    [toasts, push, dismiss, clear],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {renderStack && <ToastViewport />}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}
