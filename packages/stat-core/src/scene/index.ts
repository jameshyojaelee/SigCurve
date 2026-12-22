/**
 * Headless Physical-Millimeter SceneGraph & Publication SVG Engine Barrel.
 *
 * Pure TypeScript (zero DOM, zero Node builtins).
 * Note: Axis types are exported as `SceneAxisSpec` / `SceneAxisBreakSpec` to avoid
 * colliding with canonical schema `AxisSpec` / `AxisBreakSpec` in `@sigcurve/stat-core`.
 */

export * from './types.js';
export * from './layout.js';
export * from './bracket-links.js';
export * from './rich-text.js';
export * from './superplot.js';
export * from './survival-plot.js';
export * from './multi-panel.js';
export * from './plots.js';
export * from './svg-renderer.js';
