/** Zoom at/above which we start shrinking the 3D vehicle models. */
export const HIGH_ZOOM_REDUCE_START = 13;
/** Zoom at/above which vehicle models reach minimum scale. */
export const HIGH_ZOOM_REDUCE_END = 17;
/** Size multiplier at `HIGH_ZOOM_REDUCE_END` (1 = no extra shrink). */
export const HIGH_ZOOM_MIN_SCALE = 0.25;

/**
 * Linear size scale for zoom > 17: 1 at 17, `HIGH_ZOOM_MIN_SCALE` at 20+.
 */
export function highZoomSizeScale(zoom: number): number {
  if (zoom <= HIGH_ZOOM_REDUCE_START) return 1;
  const t = Math.min(
    1,
    (zoom - HIGH_ZOOM_REDUCE_START) /
      (HIGH_ZOOM_REDUCE_END - HIGH_ZOOM_REDUCE_START),
  );
  return 1 - t * (1 - HIGH_ZOOM_MIN_SCALE);
}
