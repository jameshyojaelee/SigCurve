/**
 * Unified Pointer Events gesture recognizer for SigCurve canvases & lists on iPadOS & iOS.
 *
 * Handles:
 * - 2-finger pinch-zoom + pan (with focal point preservation)
 * - 500ms stationary touch long-press -> opens context menu (with haptic tick)
 * - Apple Pencil (`pointerType === 'pen'`) palm rejection while pen is active
 */

import { triggerOsiHaptic } from './desktopBridge';

export interface CanvasGestureCallbacks {
  onPinchZoom?: (ev: {
    scaleDelta: number;
    centerX: number;
    centerY: number;
    panDeltaX: number;
    panDeltaY: number;
  }) => void;
  onLongPress?: (ev: { clientX: number; clientY: number; pointerType: string }) => void;
  onPenHover?: (ev: { clientX: number; clientY: number; pressure: number }) => void;
  /** Ignore 1-finger touch while Apple Pencil is down (default: true). */
  palmRejection?: boolean;
  /** Long-press threshold in ms (default: 500). */
  longPressMs?: number;
}

interface ActivePoint {
  x: number;
  y: number;
  pointerType: string;
}

export function attachCanvasGestures(
  element: HTMLElement,
  callbacks: CanvasGestureCallbacks,
): () => void {
  const points = new Map<number, ActivePoint>();
  let penActive = false;
  let lastPinchDist = 0;
  let lastCenter = { x: 0, y: 0 };
  let longPressTimer: ReturnType<typeof setTimeout> | null = null;
  let longPressOrigin: { x: number; y: number } | null = null;
  const thresholdMs = callbacks.longPressMs ?? 500;

  const clearLongPress = () => {
    if (longPressTimer !== null) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
    longPressOrigin = null;
  };

  const twoPointMetrics = () => {
    const [a, b] = Array.from(points.values());
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    return {
      dist: Math.hypot(dx, dy),
      cx: (a.x + b.x) / 2,
      cy: (a.y + b.y) / 2,
    };
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'pen') {
      penActive = true;
    } else if (e.pointerType === 'touch' && penActive && callbacks.palmRejection !== false) {
      return;
    }

    points.set(e.pointerId, { x: e.clientX, y: e.clientY, pointerType: e.pointerType });

    if (points.size === 1 && e.pointerType !== 'mouse' && callbacks.onLongPress) {
      clearLongPress();
      longPressOrigin = { x: e.clientX, y: e.clientY };
      const pointerType = e.pointerType;
      longPressTimer = setTimeout(() => {
        if (points.size === 1 && longPressOrigin) {
          void triggerOsiHaptic('medium');
          callbacks.onLongPress?.({
            clientX: longPressOrigin.x,
            clientY: longPressOrigin.y,
            pointerType,
          });
        }
        clearLongPress();
      }, thresholdMs);
    } else if (points.size >= 2) {
      clearLongPress();
      const { dist, cx, cy } = twoPointMetrics();
      lastPinchDist = Math.max(dist, 1);
      lastCenter = { x: cx, y: cy };
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!points.has(e.pointerId)) {
      if (e.pointerType === 'pen' && e.buttons === 0) {
        callbacks.onPenHover?.({
          clientX: e.clientX,
          clientY: e.clientY,
          pressure: e.pressure,
        });
      }
      return;
    }

    points.set(e.pointerId, { x: e.clientX, y: e.clientY, pointerType: e.pointerType });

    if (points.size === 1 && longPressOrigin) {
      const moved = Math.hypot(e.clientX - longPressOrigin.x, e.clientY - longPressOrigin.y);
      if (moved > 10) {
        clearLongPress();
      }
    } else if (points.size === 2 && callbacks.onPinchZoom) {
      const { dist, cx, cy } = twoPointMetrics();
      const safeDist = Math.max(dist, 1);
      const scaleDelta = lastPinchDist > 0 ? safeDist / lastPinchDist : 1;
      const panDeltaX = cx - lastCenter.x;
      const panDeltaY = cy - lastCenter.y;
      lastPinchDist = safeDist;
      lastCenter = { x: cx, y: cy };
      callbacks.onPinchZoom({
        scaleDelta,
        centerX: cx,
        centerY: cy,
        panDeltaX,
        panDeltaY,
      });
    }
  };

  const onPointerEnd = (e: PointerEvent) => {
    points.delete(e.pointerId);
    if (e.pointerType === 'pen') {
      penActive = Array.from(points.values()).some((p) => p.pointerType === 'pen');
    }
    if (points.size < 2) {
      lastPinchDist = 0;
    }
    if (points.size === 0) {
      clearLongPress();
    }
  };

  element.addEventListener('pointerdown', onPointerDown, { passive: true });
  element.addEventListener('pointermove', onPointerMove, { passive: true });
  element.addEventListener('pointerup', onPointerEnd, { passive: true });
  element.addEventListener('pointercancel', onPointerEnd, { passive: true });

  return () => {
    clearLongPress();
    element.removeEventListener('pointerdown', onPointerDown);
    element.removeEventListener('pointermove', onPointerMove);
    element.removeEventListener('pointerup', onPointerEnd);
    element.removeEventListener('pointercancel', onPointerEnd);
  };
}

/**
 * Lightweight long-press tracker for React elements (e.g., DataGrid cells, Navigator rows,
 * FigureComposer panels) that triggers `onLongPress` after 500ms of stationary touch/pen hold.
 */
export interface LongPressTracker {
  onPointerDown: (e: { pointerType: string; clientX: number; clientY: number }) => void;
  onPointerMove: (e: { clientX: number; clientY: number }) => void;
  cancel: () => void;
}

export function createLongPressTracker(
  onLongPress: (clientX: number, clientY: number) => void,
  delayMs = 500,
): LongPressTracker {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let origin: { x: number; y: number } | null = null;

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    origin = null;
  };

  return {
    onPointerDown: (e) => {
      if (e.pointerType === 'mouse') return;
      cancel();
      origin = { x: e.clientX, y: e.clientY };
      timer = setTimeout(() => {
        if (origin) {
          void triggerOsiHaptic('medium');
          onLongPress(origin.x, origin.y);
        }
        cancel();
      }, delayMs);
    },
    onPointerMove: (e) => {
      if (!origin) return;
      if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 10) {
        cancel();
      }
    },
    cancel,
  };
}
