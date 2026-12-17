// OWNER: UI shell. Two-finger pinch and pan on the map: pure geometry, so it can be tested
// without a browser. The app tracks touch points and applies each step to the camera.

export interface Pt {
  x: number;
  y: number;
}

export interface PinchStep {
  /** Zoom by this factor around (cx, cy). */
  factor: number;
  /** The new midpoint of the two fingers (screen px). */
  cx: number;
  cy: number;
  /** How far the midpoint moved (screen px): pan the map by this much first. */
  dx: number;
  dy: number;
}

/** Fingers closer than this (px) give no zoom: the distance ratio would be noise. */
const MIN_SPAN = 8;

/**
 * One step of a two-finger gesture from finger positions (a0, b0) to (a1, b1). Applying it as
 * "pan by (dx, dy), then zoom by `factor` around (cx, cy)" keeps the world point that was under
 * the old midpoint under the new one, and scales with the change in finger distance.
 */
export function pinchStep(a0: Pt, b0: Pt, a1: Pt, b1: Pt): PinchStep {
  const d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y);
  const d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y);
  const m0x = (a0.x + b0.x) / 2;
  const m0y = (a0.y + b0.y) / 2;
  const cx = (a1.x + b1.x) / 2;
  const cy = (a1.y + b1.y) / 2;
  let factor = d0 >= MIN_SPAN && d1 >= MIN_SPAN ? d1 / d0 : 1;
  if (!Number.isFinite(factor) || factor <= 0) factor = 1;
  return { factor, cx, cy, dx: cx - m0x, dy: cy - m0y };
}
