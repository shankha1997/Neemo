/** Chrome's zoom steps (as factors). */
export const ZOOM_LEVELS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
export const MIN_ZOOM = ZOOM_LEVELS[0];
export const MAX_ZOOM = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];

const EPSILON = 0.001;

/** The next zoom step in a direction ('reset' → 100%). Off-step values snap to the nearest step that way. */
export function stepZoom(current: number, action: 'in' | 'out' | 'reset'): number {
  if (action === 'reset' || !Number.isFinite(current) || current <= 0) return 1;
  if (action === 'in') return ZOOM_LEVELS.find(z => z > current + EPSILON) ?? MAX_ZOOM;
  for (let i = ZOOM_LEVELS.length - 1; i >= 0; i--) if (ZOOM_LEVELS[i] < current - EPSILON) return ZOOM_LEVELS[i];
  return MIN_ZOOM;
}

export function clampZoom(factor: number): number {
  if (!Number.isFinite(factor) || factor <= 0) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, factor));
}

export function zoomPercent(factor: number): number {
  return Math.round(factor * 100);
}
