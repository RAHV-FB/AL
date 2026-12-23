// OWNER: UI shell. Gestures on the map in numbers: what counts as a drag, a double-tap or a press that
// was meant for the map, where a brush stroke leaves the map, how far a wheel step zooms and how the map
// glides on after a flick. No DOM here, so it can be tested without a browser; app.ts feeds it events.
import type { Pt } from './pinch';

/** A finger picks a creature up to this far (px) from its edge: a fingertip covers what it points at. */
export const TOUCH_REACH = 24;
/** A press that moves further than this (px) is a drag. A fingertip wobbles more than a mouse. */
export const TOUCH_SLOP = 10;
export const MOUSE_SLOP = 4;
/** A brush that keeps adding under a finger held still waits this long (ms) before it starts: a second finger makes it a pinch. */
export const BRUSH_WAIT_MS = 200;
/** A touch screen sends the click of a tap within this time (ms) after the lift; a long press may bring none. */
export const CLICK_WAIT_MS = 120;
/** Fingers that land on a button this long (ms) before or after the other one are not a pinch (a thumb holding a tablet). */
export const PINCH_GAP_MS = 400;

/** After this long (ms) without another strike the disaster tool goes back to Inspect: the next click is for looking. */
export const STRIKE_REST_MS = 3000;

/** The PointerEvent.buttons bit of each PointerEvent.button (left, middle, right). */
export const BUTTON_BIT = [1, 4, 2];

/** Where (page px) and when (ms) a tap or click happened. */
export interface TapAt extends Pt {
  t: number;
}

/** True when a press at (x, y) at time t is the second one of a double-tap or double-click that began with `first`. */
export function isSecondTap(first: TapAt | null, x: number, y: number, t: number, finger: boolean): boolean {
  if (!first) return false;
  const gap = t - first.t;
  return gap >= 0 && gap <= (finger ? 400 : 500) && Math.hypot(x - first.x, y - first.y) <= (finger ? 36 : 5);
}

/** A finger on the screen: where (map px) it is, when (ms) it came down, and where that was. */
export interface FingerAt extends TapAt {
  sx: number;
  sy: number;
}

/**
 * A tap lasts at most TAP_MS: slow and unsteady hands press for up to a second. Within EDGE_PX of the edge of the screen,
 * where the thumb of a hand that holds the device comes to lie, only a short one is a tap.
 */
const TAP_MS = 1500;
const EDGE_TAP_MS = 500;
const EDGE_PX = 48;

/** True when (x, y) is close to the edge of a screen of w by h px. */
export const atEdge = (x: number, y: number, w: number, h: number): boolean => Math.min(x, y, w - x, h - y) < EDGE_PX;

/** True when a finger that lifts after `held` ms without having moved has only rested there: that is no tap. */
export const onlyRested = (held: number, edge: boolean): boolean => held > (edge ? EDGE_TAP_MS : TAP_MS);

/**
 * Two fingers were on the map and `f` lifts. A thumb that holds a tablet rests on the map, and a browser may never
 * report the lift of a finger: every tap beside such a finger looked like a pinch, and nothing answered it. It is a
 * press of its own when neither finger has moved and the other one (`rest`) was there long before.
 */
export function isPressBeside(f: FingerAt, rest: FingerAt): boolean {
  const still = (q: FingerAt): boolean => Math.hypot(q.x - q.sx, q.y - q.sy) <= TOUCH_SLOP;
  return f.t - rest.t > PINCH_GAP_MS && still(f) && still(rest);
}

/** How long (ms) after a tap on the map, and how near to it (px), a press on something else was still meant for the map. */
const GUARD_MS = 350;
const GUARD_PX = 40;

/**
 * A tap on the map can bring a control up under the finger: the side panel opens, buttons move, a notice
 * appears. For a moment after the tap, presses there were still meant for the map and must not act.
 */
export class TapGuard {
  private at: TapAt = { x: 0, y: 0, t: -Infinity };
  private opened = false;

  /** A tap or click on the map acted at (x, y) at time t; `opened`: it brought up the side panel. */
  arm(x: number, y: number, t: number, opened: boolean): void {
    this.at = { x, y, t };
    this.opened = opened;
  }

  /** True when a press at (x, y) at time t on something other than the map must not act. */
  blocks(x: number, y: number, t: number, inSidePanel: boolean): boolean {
    if (t - this.at.t > GUARD_MS) return false;
    return (this.opened && inSidePanel) || Math.hypot(x - this.at.x, y - this.at.y) <= GUARD_PX;
  }
}

/** The last point on the line from `from` to `to` that is still on a map of w by h px (`from` is on it). */
export function clipToMap(from: Pt, to: Pt, w: number, h: number): Pt {
  let k = 1;
  const cut = (a: number, b: number, hi: number): void => {
    if (b < 0) k = Math.min(k, a / (a - b));
    else if (b > hi) k = Math.min(k, (hi - a) / (b - a));
  };
  cut(from.x, to.x, w);
  cut(from.y, to.y, h);
  return { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k };
}

/**
 * Zoom of one wheel event of `dy` px. Browsers report a pinch on a trackpad as wheel events with Ctrl whose
 * steps add up to 100 times the logarithm of the finger distance: following it exactly, without easing, keeps
 * the map under the fingers. A mouse wheel notch (100 px) zooms about 1.35x, eased.
 */
export function wheelZoom(dy: number, ctrl: boolean): { factor: number; smooth: boolean } {
  if (ctrl && Math.abs(dy) < 50) return { factor: Math.exp(-dy * 0.01), smooth: false };
  return { factor: Math.exp(-Math.max(-300, Math.min(300, dy)) * 0.003), smooth: true };
}

/** Finger speed at the lift is measured over this long (ms); a finger that rested this long (ms) does not flick. */
const FLICK_LOOK_MS = 100;
const FLICK_REST_MS = 60;
/** Slowest and fastest flick (px per ms), how fast it fades (ms to fall to 37%), where it is at rest, and up to where it looks still. */
const FLICK_MIN = 0.15;
const FLICK_MAX = 3;
const GLIDE_FADE_MS = 300;
const GLIDE_REST = 0.02;
const GLIDE_CALM = 0.1;

/** The map gliding on after a flick: fed with the finger while it drags, then slowing down by itself. */
export class Glide {
  private pts: TapAt[] = [];
  private vx = 0;
  private vy = 0;

  get moving(): boolean {
    return this.vx !== 0 || this.vy !== 0;
  }

  /** Moving fast enough to see: a finger put down now means to stop the map. */
  get fast(): boolean {
    return Math.hypot(this.vx, this.vy) > GLIDE_CALM;
  }

  /** Come to rest and forget the finger. */
  stop(): void {
    this.pts.length = 0;
    this.vx = this.vy = 0;
  }

  /** The dragging finger is at (x, y) at time t (ms). */
  track(x: number, y: number, t: number): void {
    this.pts.push({ x, y, t });
    while (this.pts.length > 2 && t - this.pts[0].t > FLICK_LOOK_MS) this.pts.shift();
  }

  /** The finger lifts at time t: the map glides on when it was still moving. */
  release(t: number): void {
    const a = this.pts[0];
    const b = this.pts[this.pts.length - 1];
    this.stop();
    if (!a || t - b.t > FLICK_REST_MS || b.t - a.t < 8) return;
    const vx = (b.x - a.x) / (b.t - a.t);
    const vy = (b.y - a.y) / (b.t - a.t);
    const speed = Math.hypot(vx, vy);
    if (speed < FLICK_MIN) return;
    const k = Math.min(1, FLICK_MAX / speed);
    this.vx = vx * k;
    this.vy = vy * k;
  }

  /** How far (px) the map moves in the next dt ms; null at rest. */
  step(dt: number): Pt | null {
    if (!this.moving) return null;
    const k = Math.exp(-Math.max(0, dt) / GLIDE_FADE_MS);
    const d = { x: this.vx * GLIDE_FADE_MS * (1 - k), y: this.vy * GLIDE_FADE_MS * (1 - k) };
    this.vx *= k;
    this.vy *= k;
    if (Math.hypot(this.vx, this.vy) < GLIDE_REST) this.stop();
    return d;
  }
}
