/**
 * Touch screens and trackpads: pinch geometry, taps and double-taps, presses that were meant for the map,
 * the glide after a flick, and the mouse wording rewritten for fingers.
 */
import { describe, expect, it } from 'vitest';
import { Camera } from '../src/render/camera';
import { pinchStep } from '../src/ui/pinch';
import { atEdge, clipToMap, Glide, isPressBeside, isSecondTap, onlyRested, TapGuard, wheelZoom } from '../src/ui/gesture';
import { forPointer, mediaMatches, touchWording } from '../src/ui/dom';
import { DEFAULT_SETTINGS, tapText, toolById, TOOLS } from '../src/ui/tools';

describe('pinchStep', () => {
  it('spreading the fingers zooms in by the distance ratio around their midpoint', () => {
    const st = pinchStep({ x: 90, y: 100 }, { x: 110, y: 100 }, { x: 60, y: 100 }, { x: 140, y: 100 });
    expect(st.factor).toBeCloseTo(4, 9);
    expect(st.cx).toBe(100);
    expect(st.cy).toBe(100);
    expect(st.dx).toBe(0);
    expect(st.dy).toBe(0);
  });

  it('moving one finger keeps the other fixed: zoom and a half-way pan of the midpoint', () => {
    const st = pinchStep({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 50, y: 0 });
    expect(st.factor).toBeCloseTo(0.5, 9);
    expect(st.cx).toBe(25);
    expect(st.dx).toBe(-25);
  });

  it('two fingers dragged together pan without zooming', () => {
    const st = pinchStep({ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 30, y: 50 }, { x: 80, y: 50 });
    expect(st.factor).toBeCloseTo(1, 9);
    expect(st.dx).toBe(20);
    expect(st.dy).toBe(40);
  });

  it('fingers on top of each other give no zoom (no division by zero)', () => {
    const st = pinchStep({ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 0, y: 5 }, { x: 40, y: 5 });
    expect(st.factor).toBe(1);
    expect(Number.isFinite(st.cx)).toBe(true);
  });
});

describe('taps', () => {
  it('a still press beside a finger that rests on the map is meant for the map, not for a pinch', () => {
    const rest = { x: 20, y: 350, sx: 21, sy: 351, t: 1000 };
    const tap = { x: 270, y: 409, sx: 268, sy: 407, t: 5000 };
    expect(isPressBeside(tap, rest)).toBe(true);
    expect(isPressBeside({ ...tap, t: 1200 }, rest)).toBe(false); // both came down together: two fingers for the map
    expect(isPressBeside({ ...tap, x: 300 }, rest)).toBe(false); // the map was pinched or turned with it
    expect(isPressBeside(tap, { ...rest, x: 60 })).toBe(false);
    expect(isPressBeside(rest, tap)).toBe(false); // the resting finger lifts first
  });

  it('a finger that only rests is no tap, least of all at the edge of the screen; a slow tap is one', () => {
    const [w, h] = [540, 720];
    const isTap = (held: number, x: number, y: number): boolean => !onlyRested(held, atEdge(x, y, w, h));
    // the thumb of a hand that holds the device
    expect(isTap(2500, 14, 430)).toBe(false);
    expect(isTap(2500, 270, 360)).toBe(false);
    // slow and unsteady hands, away from the edge
    for (const held of [60, 300, 500, 800, 1000, 1400]) expect(isTap(held, 270, 360), `${held} ms`).toBe(true);
    // at every edge only a short one
    for (const [x, y] of [[14, 360], [526, 360], [270, 706], [270, 10]]) {
      expect(isTap(400, x, y), `${x}, ${y}`).toBe(true);
      expect(isTap(700, x, y), `${x}, ${y}`).toBe(false);
    }
  });

  it('after a press too long for a tap every tool says, in words for fingers, what a tap does', () => {
    for (const t of TOOLS) expect(touchWording(tapText(t, DEFAULT_SETTINGS)), t.id).toMatch(/^Tap [^.]+\.$/);
    expect(touchWording(tapText(toolById('disaster'), DEFAULT_SETTINGS))).toBe('Tap to drop it.');
    expect(touchWording(tapText(toolById('disaster'), { ...DEFAULT_SETTINGS, disaster: 'plague' }))).toBe('Tap to start it.');
  });

  it('under a finger that does not move only the tools go on that promise it', () => {
    const promised = TOOLS.filter((t) => /Hold the button still/.test(t.how)).map((t) => t.id);
    expect(TOOLS.filter((t) => t.fingerHold).map((t) => t.id)).toEqual(promised);
    expect(promised).toEqual(['addFood', 'fertilize']);
  });

  it('a second tap counts within 400 ms and a fingertip of the first, a second click within 500 ms on the spot', () => {
    const first = { x: 100, y: 100, t: 1000 };
    expect(isSecondTap(first, 118, 82, 1350, true)).toBe(true);
    expect(isSecondTap(first, 118, 82, 1450, true)).toBe(false);
    expect(isSecondTap(first, 160, 100, 1200, true)).toBe(false);
    expect(isSecondTap(first, 102, 101, 1480, false)).toBe(true);
    expect(isSecondTap(first, 118, 82, 1200, false)).toBe(false);
    expect(isSecondTap(null, 100, 100, 1000, true)).toBe(false);
  });

  it('after a tap that opened the side panel, the whole panel ignores presses for a moment', () => {
    const g = new TapGuard();
    expect(g.blocks(0, 0, 0, true)).toBe(false);
    g.arm(200, 300, 1000, true);
    expect(g.blocks(354, 500, 1200, true)).toBe(true); // Kill, far from the finger
    expect(g.blocks(354, 500, 1200, false)).toBe(false); // a tool button there works
    expect(g.blocks(354, 500, 1400, true)).toBe(false); // the moment is over
  });

  it('whatever comes up right under the finger ignores presses too, the open panel elsewhere does not', () => {
    const g = new TapGuard();
    g.arm(200, 300, 1000, false);
    expect(g.blocks(210, 320, 1200, false)).toBe(true);
    expect(g.blocks(354, 500, 1200, true)).toBe(false);
    // a press made before the tap had acted (a busy page) was meant for the map as well
    expect(g.blocks(210, 320, 980, false)).toBe(true);
  });
});

describe('clipToMap', () => {
  it('gives the point where a line leaves the map, on every side', () => {
    expect(clipToMap({ x: 90, y: 50 }, { x: 190, y: 50 }, 100, 80)).toEqual({ x: 100, y: 50 });
    expect(clipToMap({ x: 50, y: 40 }, { x: 50, y: -40 }, 100, 80)).toEqual({ x: 50, y: 0 });
    const c = clipToMap({ x: 50, y: 40 }, { x: 250, y: 240 }, 100, 80);
    expect(c.y).toBeCloseTo(80, 9);
    expect(c.x).toBeCloseTo(90, 9);
  });

  it('leaves a line that stays on the map alone', () => {
    expect(clipToMap({ x: 10, y: 10 }, { x: 90, y: 70 }, 100, 80)).toEqual({ x: 90, y: 70 });
    expect(clipToMap({ x: 0, y: 0 }, { x: 0, y: 0 }, 100, 80)).toEqual({ x: 0, y: 0 });
  });
});

describe('wheelZoom', () => {
  it('follows the fingers of a trackpad pinch exactly: twice the distance is twice the size', () => {
    let zoom = 1;
    for (let i = 0; i < 20; i++) zoom *= wheelZoom((-100 * Math.LN2) / 20, true).factor;
    expect(zoom).toBeCloseTo(2, 9);
    expect(wheelZoom(-4, true).smooth).toBe(false);
  });

  it('a mouse wheel notch zooms gently, with Ctrl held as well', () => {
    for (const ctrl of [false, true]) {
      const z = wheelZoom(-100, ctrl);
      expect(z.factor).toBeCloseTo(1.35, 2);
      expect(z.smooth).toBe(true);
    }
    expect(wheelZoom(-100000, false).factor).toBeCloseTo(Math.exp(0.9), 9);
  });
});

describe('Glide', () => {
  /** A drag of `v` px per ms to the right, a sample every 16 ms, lifted `rest` ms after the last one. */
  const flick = (v: number, rest = 8): Glide => {
    const g = new Glide();
    for (let t = 0; t <= 160; t += 16) g.track(t * v, 0, 1000 + t);
    g.release(1160 + rest);
    return g;
  };
  const run = (g: Glide, dt: number): number => {
    let x = 0;
    for (let i = 0; i < 1000 && g.moving; i++) x += g.step(dt)?.x ?? 0;
    return x;
  };

  it('goes on in the direction of the flick, slows down and stops', () => {
    const g = flick(1);
    expect(g.fast).toBe(true);
    const x = run(g, 16);
    expect(x).toBeGreaterThan(200);
    expect(x).toBeLessThan(320);
    expect(g.moving).toBe(false);
    expect(g.step(16)).toBeNull();
  });

  it('goes equally far on a slow and on a fast screen', () => {
    expect(run(flick(1), 50)).toBeCloseTo(run(flick(1), 8), -1);
  });

  it('does not start after a rest, a slow drag or a single touch, and has a top speed', () => {
    expect(flick(1, 90).moving).toBe(false);
    expect(flick(0.1).moving).toBe(false);
    const g = new Glide();
    g.track(5, 5, 1000);
    g.release(1010);
    expect(g.moving).toBe(false);
    expect(run(flick(40), 16)).toBeLessThan(1000);
  });
});

describe('touch wording', () => {
  it('rewrites the map hint', () => {
    expect(touchWording('Scroll to zoom, drag to move. Click an agent to see what it is doing.')).toBe('Pinch to zoom, drag to move. Tap an agent to see what it is doing.');
  });

  it('leaves no mouse words in any tool description', () => {
    for (const t of TOOLS) {
      const s = touchWording(t.how);
      expect(s, t.id).not.toMatch(/click|scroll|mouse|shift/i);
    }
  });

  it('tells touch users how to smite without a Shift key', () => {
    const bless = TOOLS.find((t) => t.id === 'bless')!;
    expect(touchWording(bless.how)).toContain('press Kill this creature');
  });

  it('keeps double-click and past tense readable', () => {
    expect(touchWording('Double-click to follow; double-click again.')).toBe('Double-tap to follow; double-tap again.');
    expect(touchWording('It clicked.')).toBe('It tapped.');
  });

  it('is a no-op without a window (tests, node)', () => {
    expect(mediaMatches('(pointer: coarse)')).toBe(false);
    expect(forPointer('Click here')).toBe('Click here');
  });
});

describe('how far the map goes', () => {
  const camera = (viewW: number, viewH: number): Camera => {
    const c = new Camera();
    c.viewW = viewW;
    c.viewH = viewH;
    c.setWorld(1600, 1000);
    return c;
  };

  it('zooming out ends when the whole world fits, with a small margin', () => {
    for (const [w, h] of [[390, 664], [844, 390], [1366, 768]]) {
      const c = camera(w, h);
      c.setZoom(0.001, false);
      const part = Math.max((1600 * c.zoom) / w, (1000 * c.zoom) / h);
      expect(part).toBeCloseTo(0.9, 5);
      c.fit(1600, 1000);
      expect(c.zoom).toBeGreaterThan(c.minZoom); // the button for the whole map never asks for less
    }
  });

  it('zooming out from a corner ends with the whole world in view, and gets there without a jump', () => {
    for (const [w, h] of [[390, 664], [844, 390], [1366, 768]]) {
      const c = camera(w, h);
      c.setZoom(3, false);
      c.centerOn(20, 980);
      let jump = 0;
      while (c.zoom > c.minZoom) {
        const was = { x: c.x, y: c.y };
        c.zoomAt(w * 0.2, h * 0.9, 0.97, false);
        jump = Math.max(jump, Math.hypot(c.x - was.x, c.y - was.y) * c.zoom);
      }
      const a = c.worldToScreen(0, 0);
      const b = c.worldToScreen(1600, 1000);
      expect(Math.min(a.x, a.y, w - b.x, h - b.y)).toBeGreaterThan(0);
      expect(jump).toBeLessThan(0.1 * Math.max(w, h));
    }
  });

  it('zooming out far from that leaves the point under the fingers where it is', () => {
    const c = camera(1366, 768);
    c.setZoom(4, false);
    c.centerOn(100, 100);
    const p = c.screenToWorld(300, 200);
    c.zoomAt(300, 200, 0.5, false);
    const q = c.screenToWorld(300, 200);
    expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeLessThan(1e-6);
  });

  it('a place at the edge is shown with the world still filling the view', () => {
    const c = camera(400, 600);
    c.setZoom(2, false);
    const middle = c.near(800, 500);
    expect(middle).toEqual({ x: 800, y: 500 });
    for (const [x, y] of [[0, 0], [1600, 1000], [10, 990]]) {
      Object.assign(c, c.near(x, y));
      const a = c.worldToScreen(0, 0);
      const b = c.worldToScreen(1600, 1000);
      const p = c.worldToScreen(x, y);
      expect(Math.max(a.x, a.y, 400 - b.x, 600 - b.y)).toBeLessThanOrEqual(56.001); // px of nothing beside the world
      expect(Math.min(p.x, p.y, 400 - p.x, 600 - p.y)).toBeGreaterThanOrEqual(55.999); // and the place is well inside
    }
  });

  it('a world that fits stands in the middle', () => {
    const c = camera(1366, 768);
    c.setZoom(0.5, false);
    expect(c.near(0, 0)).toEqual({ x: 800, y: 500 });
  });
});
