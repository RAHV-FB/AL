/**
 * Picking agents under the pointer, measured in screen pixels so the reach is the same at every zoom.
 *
 * A dot is drawn with radius max(MIN_DOT_PX, agentRadius × zoom) (see AgentPainter.collect), so the gap
 * between the pointer and a dot is the distance to that drawn edge (0 when the pointer is on the dot).
 * An agent is pickable when the gap is at most `maxPx` (default PICK_PX). Candidates are ordered by gap; of
 * several dots under the pointer the one drawn on top comes first (`drawnAt`, see AgentPainter), then by
 * distance to the centre.
 * `at` holds the places the agents are drawn at (between two ticks, see motion.ts); without it, where they are.
 */
import type { Agent } from '../sim/types';
import type { Camera } from './camera';
import { MIN_DOT_PX, agentRadius } from './agents';
import type { Motion } from './motion';

/** Reach of a click or hover beyond a dot's drawn edge, in CSS pixels (independent of zoom). */
export const PICK_PX = 12;

/** Drawn radius of an agent's dot in CSS pixels. */
export function dotRadiusPx(cam: Camera, a: Agent): number {
  const r = agentRadius(a) * cam.zoom;
  return r > MIN_DOT_PX ? r : MIN_DOT_PX;
}

/** Screen distance (CSS px) from (sx,sy) to the drawn edge of an agent's dot; 0 when on the dot. */
export function screenGapPx(cam: Camera, a: Agent, sx: number, sy: number, at?: Motion): number {
  const dx = ((at ? at.x(a) : a.x) - cam.x) * cam.zoom + cam.viewW / 2 - sx;
  const dy = ((at ? at.y(a) : a.y) - cam.y) * cam.zoom + cam.viewH / 2 - sy;
  const g = Math.sqrt(dx * dx + dy * dy) - dotRadiusPx(cam, a);
  return g > 0 ? g : 0;
}

/**
 * Living agents within `maxPx` of a screen point, nearest first (at most `limit`). Pure: reads the
 * camera, the agents and how they were drawn only, so it gives the same answer wherever it is called from.
 */
export function pickAgents(cam: Camera, agents: readonly Agent[], sx: number, sy: number, maxPx = PICK_PX, limit = 8, at?: Motion, drawnAt?: (id: number) => number): Agent[] {
  const z = cam.zoom > 0 && Number.isFinite(cam.zoom) ? cam.zoom : 1;
  const wx = (sx - cam.viewW / 2) / z + cam.x;
  const wy = (sy - cam.viewH / 2) / z + cam.y;
  // cheap world-space cull: the reach plus the largest plausible body radius
  const cull = maxPx / z + 12;
  const found: { a: Agent; gap: number; d: number; top: number }[] = [];
  for (let i = 0; i < agents.length; i++) {
    const a = agents[i];
    if (!a.alive) continue;
    const ddx = (at ? at.xs[i] : a.x) - wx;
    const ddy = (at ? at.ys[i] : a.y) - wy;
    if (ddx > cull || ddx < -cull || ddy > cull || ddy < -cull) continue;
    const d = Math.sqrt(ddx * ddx + ddy * ddy) * z;
    const r = dotRadiusPx(cam, a);
    const gap = d > r ? d - r : 0;
    if (gap <= maxPx) found.push({ a, gap, d, top: gap === 0 && drawnAt ? drawnAt(a.id) : 0 });
  }
  found.sort((p, q) => p.gap - q.gap || q.top - p.top || p.d - q.d || p.a.id - q.a.id);
  const out: Agent[] = [];
  for (let i = 0; i < found.length && i < limit; i++) out.push(found[i].a);
  return out;
}

/** The nearest living agent within `maxPx` of a screen point, or null. */
export function pickAgentAt(cam: Camera, agents: readonly Agent[], sx: number, sy: number, maxPx = PICK_PX, at?: Motion, drawnAt?: (id: number) => number): Agent | null {
  return pickAgents(cam, agents, sx, sy, maxPx, 1, at, drawnAt)[0] ?? null;
}

/**
 * Screen point to zoom the +/- buttons around, so zooming never lands on empty ground:
 *  - the selected or followed agent, when it is on screen;
 *  - else the view centre, when creatures are near it;
 *  - else the densest group of creatures on screen;
 *  - else null: no creature is on screen (the caller may fly to one).
 * `rect` is the usable part of the view in CSS px (the map minus overlaid controls).
 */
export function zoomAnchor(
  cam: Camera,
  agents: readonly Agent[],
  focus: Agent | undefined,
  rect: { x0: number; y0: number; x1: number; y1: number },
  at?: Motion,
): { sx: number; sy: number } | null {
  const inside = (x: number, y: number): boolean => x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1;
  const toSX = (wx: number): number => (wx - cam.x) * cam.zoom + cam.viewW / 2;
  const toSY = (wy: number): number => (wy - cam.y) * cam.zoom + cam.viewH / 2;
  if (focus && focus.alive) {
    const fx = toSX(at ? at.x(focus) : focus.x);
    const fy = toSY(at ? at.y(focus) : focus.y);
    if (inside(fx, fy)) return { sx: fx, sy: fy };
  }
  const cx = (rect.x0 + rect.x1) / 2;
  const cy = (rect.y0 + rect.y1) / 2;
  const near = Math.max(24, 0.15 * Math.min(rect.x1 - rect.x0, rect.y1 - rect.y0));
  // bin the creatures on screen into cells; the fullest 3×3 block of cells is the densest group
  const CELL = 48;
  const cols = Math.max(1, Math.ceil((rect.x1 - rect.x0) / CELL));
  const rows = Math.max(1, Math.ceil((rect.y1 - rect.y0) / CELL));
  const count = new Int32Array(cols * rows);
  const sumX = new Float64Array(cols * rows);
  const sumY = new Float64Array(cols * rows);
  let onScreen = 0;
  for (let i = 0; i < agents.length; i++) {
    const a = agents[i];
    if (!a.alive) continue;
    const x = toSX(a.x);
    const y = toSY(a.y);
    if (!inside(x, y)) continue;
    if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= near * near) return { sx: cx, sy: cy };
    const c = Math.min(cols - 1, Math.floor((x - rect.x0) / CELL)) + Math.min(rows - 1, Math.floor((y - rect.y0) / CELL)) * cols;
    count[c]++;
    sumX[c] += x;
    sumY[c] += y;
    onScreen++;
  }
  if (!onScreen) return null;
  let best = -1;
  let bestN = 0;
  let bx = 0;
  let by = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let n = 0;
      let x = 0;
      let y = 0;
      for (let dr = -1; dr <= 1; dr++) {
        const rr = r + dr;
        if (rr < 0 || rr >= rows) continue;
        for (let dc = -1; dc <= 1; dc++) {
          const cc = c + dc;
          if (cc < 0 || cc >= cols) continue;
          const k = cc + rr * cols;
          n += count[k];
          x += sumX[k];
          y += sumY[k];
        }
      }
      if (n > bestN) {
        bestN = n;
        best = c + r * cols;
        bx = x / n;
        by = y / n;
      }
    }
  }
  return best >= 0 ? { sx: bx, sy: by } : null;
}
