/**
 * Direct-Manipulation Physics & Magnetic Snap Helpers (docs/VISUAL_DESIGN_SPEC.md §5).
 *
 * - 6 screen px magnetic lock threshold, 10 screen px release hysteresis (prevents chatter)
 * - Hold Alt/Option to bypass snapping
 * - Tie priority: anchor -> plot edge -> grid
 * - Keyboard nudging: 0.1 mm (Arrows), 1 mm (Shift+Arrows)
 */

export const SNAP_LOCK_PX = 6;
export const SNAP_RELEASE_PX = 10;
export const DRAG_THRESHOLD_PX = 3;

export type SnapTargetKind = 'anchor' | 'edge' | 'grid';

export interface SnapTarget {
  valueMm: number;
  kind: SnapTargetKind;
  label?: string;
}

export interface SnapResult {
  valueMm: number;
  snapped: boolean;
  guideMm: number | null;
  targetKind: SnapTargetKind | null;
}

const KIND_PRIORITY: Record<SnapTargetKind, number> = {
  anchor: 0,
  edge: 1,
  grid: 2,
};

/**
 * Resolve a single axis coordinate in physical mm against candidate snap targets,
 * applying 6 px lock / 10 px release hysteresis and Alt bypass.
 */
export function resolveMagneticSnap(
  rawMm: number,
  targets: readonly SnapTarget[],
  pxPerMm: number,
  options: {
    bypass?: boolean;
    previousLockMm?: number | null;
    gridStepMm?: number;
  } = {},
): SnapResult {
  if (options.bypass || !Number.isFinite(pxPerMm) || pxPerMm <= 0) {
    return { valueMm: rawMm, snapped: false, guideMm: null, targetKind: null };
  }

  const lockMm = SNAP_LOCK_PX / pxPerMm;
  const releaseMm = SNAP_RELEASE_PX / pxPerMm;

  // Hysteresis: stay locked until pointer moves > 10 px away from current lock
  if (options.previousLockMm !== null && options.previousLockMm !== undefined) {
    if (Math.abs(rawMm - options.previousLockMm) <= releaseMm) {
      return {
        valueMm: options.previousLockMm,
        snapped: true,
        guideMm: options.previousLockMm,
        targetKind: 'anchor',
      };
    }
  }

  const allTargets: SnapTarget[] = [...targets];
  if (options.gridStepMm && options.gridStepMm > 0) {
    const snappedGrid = Math.round(rawMm / options.gridStepMm) * options.gridStepMm;
    allTargets.push({ valueMm: snappedGrid, kind: 'grid' });
  }

  let best: { target: SnapTarget; dist: number } | null = null;
  for (const t of allTargets) {
    const dist = Math.abs(rawMm - t.valueMm);
    if (dist > lockMm) continue;
    if (!best) {
      best = { target: t, dist };
      continue;
    }
    const prioDiff = KIND_PRIORITY[t.kind] - KIND_PRIORITY[best.target.kind];
    if (prioDiff < 0 || (prioDiff === 0 && dist < best.dist)) {
      best = { target: t, dist };
    }
  }

  if (best) {
    return {
      valueMm: best.target.valueMm,
      snapped: true,
      guideMm: best.target.valueMm,
      targetKind: best.target.kind,
    };
  }

  return { valueMm: rawMm, snapped: false, guideMm: null, targetKind: null };
}

export function clampMm(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(val * 100) / 100));
}

export function nudgeStepMm(shiftKey: boolean): number {
  return shiftKey ? 1.0 : 0.1;
}
