// OWNER: map agents engineer.
/**
 * Tribe names on the map (screen space), at every zoom: the tribe's marker shape, its name and, closer in,
 * the food in its store. Bigger tribes choose first. A name that would run into something already written
 * tries the other sides of its camp before it is left out, and a camp without room for its name still shows
 * its marker shape, so tribes are never told apart by color alone (WCAG 1.4.1).
 */
import type { Simulation } from '../sim/simulation';
import type { Tribe } from '../sim/types';
import { ACTION_LABEL_ZOOM } from './agents';
import { PAL, drawTribeMark } from './colors';

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
/** Room for the marker shape and the gap between it and the name. */
const MARK_W = 14;
/** Free space kept around a label and between a label and its camp. */
const PAD = 3;
/** Below this zoom (a small map showing the whole world) names are written one size smaller. */
const SMALL_ZOOM = 0.45;
/** From this zoom on a second line tells the food in store. */
const STORE_ZOOM = ACTION_LABEL_ZOOM;

/** Screen area (CSS px) that belongs to a tribe: its camp, its name or its row in a legend. */
export interface TribeSpot {
  id: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Drawn over the creatures (a name, a legend row), so whoever points at it means it. */
  over?: boolean;
}

/** Tribe of the nearest spot within `reach` px of a point, or -1; of two that hold the point, the later one. */
export function spotAt(spots: readonly TribeSpot[], x: number, y: number, reach = 0, over = false): number {
  let best = -1;
  let bestD = reach;
  for (const s of spots) {
    if (over && !s.over) continue;
    const dx = x < s.x0 ? s.x0 - x : x > s.x1 ? x - s.x1 : 0;
    const dy = y < s.y0 ? s.y0 - y : y > s.y1 ? y - s.y1 : 0;
    const d = Math.max(dx, dy);
    if (d <= bestD) {
      bestD = d;
      best = s.id;
    }
  }
  return best;
}

/** Number of places a label can take around its camp. */
export const LABEL_PLACES = 8;

/**
 * Top left corner of place `i` (0 is best) of a label of w × h around a camp drawn `hx` px to each side of
 * cx and from `top` to `bottom`: below, above, right, left, then the four corners.
 */
export function labelPlace(i: number, cx: number, top: number, bottom: number, hx: number, w: number, h: number, out: { x: number; y: number }): void {
  const below = bottom + PAD;
  const above = top - PAD - h;
  out.x = i === 2 ? cx + hx + PAD : i === 3 ? cx - hx - PAD - w : i === 4 || i === 6 ? cx - hx : i === 5 || i === 7 ? cx + hx - w : cx - w / 2;
  out.y = i === 2 || i === 3 ? (top + bottom - h) / 2 : i === 0 || i === 4 || i === 5 ? below : above;
}

export class CampLabels {
  /** Camps and names drawn last frame, for clicks on them. */
  readonly spots: TribeSpot[] = [];
  private order: Tribe[] = [];
  /** The camps on screen (x0, y0, x1, y1 of each, one after the other), for what may not cover them. */
  readonly houses: number[] = [];
  private widths = new Map<string, number>();
  /** Place each tribe's name had last frame: names stay where they are while the zoom stands still. */
  private places = new Map<number, number>();
  private lastSim: Simulation | null = null;
  private lastZoom = 0;
  private at = { x: 0, y: 0 };

  /**
   * Write the names. `s` is the half-size of a camp in px (see Renderer.drawCamps for its outline) and
   * `reserve` takes a label box when it is free (AgentPainter.reserve).
   */
  draw(
    ctx: CanvasRenderingContext2D,
    sim: Simulation,
    z: number,
    s: number,
    toSX: (x: number) => number,
    toSY: (y: number) => number,
    vw: number,
    vh: number,
    reserve: (x0: number, y0: number, x1: number, y1: number) => boolean,
  ): void {
    const { order, houses, places, spots, at } = this;
    if (sim !== this.lastSim || z !== this.lastZoom) places.clear();
    this.lastSim = sim;
    this.lastZoom = z;
    order.length = 0;
    houses.length = 0;
    spots.length = 0;
    const hx = s * 0.8 + 1;
    for (const t of sim.state.tribes) {
      if (t.extinctTick !== -1 || !Number.isFinite(t.homeX) || !Number.isFinite(t.homeY)) continue;
      const x = toSX(t.homeX);
      const y = toSY(t.homeY);
      if (x < -hx || x > vw + hx || y < -s || y > vh + s) continue;
      order.push(t);
      houses.push(x - hx, y - s * 0.88, x + hx, y + s * 0.72);
      spots.push({ id: t.id, x0: x - hx, y0: y - s * 0.88, x1: x + hx, y1: y + s * 0.72 });
    }
    order.sort((a, b) => (b.members || 0) - (a.members || 0) || a.id - b.id);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    const size = z < SMALL_ZOOM ? 11 : 12;
    const nameFont = `600 ${size}px ${FONT}`;
    const second = z >= STORE_ZOOM;
    const h = second ? size + 19 : size + 5;
    for (const t of order) {
      const cx = toSX(t.homeX);
      const cy = toSY(t.homeY);
      const top = cy - s * 0.88;
      const bottom = cy + s * 0.72;
      ctx.font = nameFont;
      const nw = MARK_W + this.width(ctx, t.name, size);
      let line = '';
      let lw = 0;
      if (second) {
        const stock = Math.round(Math.max(0, t.stockpile || 0));
        line = stock > 0 ? `${stock.toLocaleString('en-US')} food stored` : 'No food stored';
        lw = line.length * 5.8;
      }
      const w = Math.max(nw, lw) + PAD * 2;
      const kept = places.get(t.id) ?? 0;
      let place = -1;
      for (let k = 0; k < LABEL_PLACES && place < 0; k++) {
        // the place it had first, then the others from the best on
        const i = k === 0 ? kept : k <= kept ? k - 1 : k;
        labelPlace(i, cx, top, bottom, hx, w, h, at);
        if (at.x < 1 || at.y < 1 || at.x + w > vw - 1 || at.y + h > vh - 1) continue;
        if (this.onHouse(at.x, at.y, at.x + w, at.y + h)) continue;
        if (reserve(at.x, at.y, at.x + w, at.y + h)) place = i;
      }
      if (place < 0) {
        // no room for the name: the marker shape alone, on the corner of the camp
        drawTribeMark(ctx, t.hue, cx + hx, top + 1, Math.min(4.5, s * 0.9));
        reserve(cx + hx - 6, top - 5, cx + hx + 6, top + 7);
        continue;
      }
      places.set(t.id, place);
      spots.push({ id: t.id, x0: at.x, y0: at.y, x1: at.x + w, y1: at.y + h, over: true });
      const nx = at.x + (w - nw) / 2;
      const ny = at.y + 2;
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = 3.2;
      ctx.strokeText(t.name, nx + MARK_W, ny);
      ctx.fillStyle = PAL.text;
      ctx.fillText(t.name, nx + MARK_W, ny);
      drawTribeMark(ctx, t.hue, nx + 5, ny + size / 2 + 0.5, 5);
      if (second) {
        ctx.font = `400 11px ${FONT}`;
        const lx = at.x + (w - ctx.measureText(line).width) / 2;
        ctx.strokeStyle = PAL.ink;
        ctx.lineWidth = 3;
        ctx.strokeText(line, lx, ny + size + 3);
        ctx.fillStyle = '#cbc4b4';
        ctx.fillText(line, lx, ny + size + 3);
      }
    }
    ctx.textBaseline = 'alphabetic';
  }

  /** True when a box covers part of any camp. */
  private onHouse(x0: number, y0: number, x1: number, y1: number): boolean {
    const b = this.houses;
    for (let i = 0; i < b.length; i += 4) if (x0 < b[i + 2] && x1 > b[i] && y0 < b[i + 3] && y1 > b[i + 1]) return true;
    return false;
  }

  private width(ctx: CanvasRenderingContext2D, name: string, size: number): number {
    const key = `${size} ${name}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      w = ctx.measureText(name).width;
      if (this.widths.size > 1000) this.widths.clear();
      this.widths.set(key, w);
    }
    return w;
  }
}
