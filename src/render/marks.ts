// OWNER: map agents engineer.
/**
 * Short, quiet marks for things that are over in a moment and easy to miss on the whole map:
 *   birth  a light green ring that opens around the newborn
 *   death  a gray dot where the creature was, with a ring that closes, fading out
 *   fight  the crossed strokes creatures get up close while they attack, above the two of them (far zoom only)
 * and a gold ring that pulses for about two seconds on a place the user asked to see (ping).
 *
 * The simulation is only read: births and deaths are found by comparing who is there with the last drawn
 * tick. With reduced motion nothing grows, closes or pulses: the same marks stand still for a moment.
 */
import { NONE } from '../sim/types';
import type { Simulation } from '../sim/simulation';
import { DETAIL_ZOOM, MIN_DOT_PX, agentRadius } from './agents';
import { PAL } from './colors';
import { reducedMotion } from './effects';

const TAU = Math.PI * 2;
const BIRTH_MS = 1100;
const DEATH_MS = 1300;
/** A fight keeps its mark this long after the last tick with a blow in reach. */
const FIGHT_MS = 500;
const PING_MS = 2200;
const PULSE_MS = 733;
/** More at once would be noise: later ones are left out. */
const MAX_MARKS = 60;
/** Ticks that may pass between two drawn frames; after a longer jump there is nothing to tell. */
const MAX_GAP = 120;
/**
 * Ticks before the first birth is marked. The creatures a world begins with have their first children all at once (26 to 77
 * of them in the first second of play, over after three): that is how it begins, not dozens of events.
 */
const BEGIN_TICKS = 100;
/**
 * Rings of births at the same time. In a growing world dozens are born within the first minutes of every morning: a few
 * rings say so, and the creatures stay visible.
 */
const MAX_BIRTHS = 6;
/** Fights closer together than this (world units) share a mark. */
const FIGHT_CELL = 22;

/** Colors of the marks (the Map key shows the same). */
export const LIFE_COLORS = { birth: '#cfe8ab', death: '#d2cdc0', fight: '#ee7a60' };
const C_PING = '#f0c364';

type Kind = 'birth' | 'death' | 'fight';

interface Mark {
  kind: Kind;
  x: number;
  y: number;
  /** Body radius (world units). */
  r: number;
  /** Shown from t0 to t1 (ms, the clock of Renderer.render). */
  t0: number;
  t1: number;
  /** Fights: the cell they are in, so that a melee has one mark. */
  cell: number;
}

export class LifeMarks {
  private marks: Mark[] = [];
  private sim: Simulation | null = null;
  private tick = -1;
  // everybody at the last drawn tick, in the order of their ids (the order of sim.state.agents)
  private ids = new Float64Array(0);
  private xs = new Float64Array(0);
  private ys = new Float64Array(0);
  private rs = new Float32Array(0);
  private n = 0;
  /** The place to point out and since when (NaN: from the next frame on, however long that takes to come). */
  private spot = { x: 0, y: 0, t0: -Infinity };

  /** Marks on the map now, by kind (for tests and checks). */
  count(kind: Kind): number {
    return this.marks.filter((m) => m.kind === kind).length;
  }

  /** Point out a place (world units) for about two seconds. */
  ping(x: number, y: number): void {
    this.spot.x = x;
    this.spot.y = y;
    this.spot.t0 = NaN;
  }

  /** True while something here changes with time alone, so that the map has to be drawn (see Renderer.due). */
  moving(time: number): boolean {
    const t = time - this.spot.t0;
    return this.marks.length > 0 || Number.isNaN(t) || (t >= 0 && t < PING_MS);
  }

  /** Look for births, deaths and fights since the last frame. `quiet`: look away, and take away what is there. */
  sync(sim: Simulation, time: number, quiet = false): void {
    if (quiet) {
      this.marks.length = 0;
      this.sim = null;
      return;
    }
    const agents = sim.state.agents;
    const tick = sim.state.tick;
    const follows = sim === this.sim && tick >= this.tick && tick - this.tick <= MAX_GAP;
    if (follows && tick === this.tick && agents.length === this.n) return;
    if (!follows) this.marks.length = 0;
    const { ids } = this;
    let births = this.count('birth');
    let i = 0;
    for (const a of agents) {
      if (!a.alive || !follows) continue;
      while (i < this.n && ids[i] < a.id) this.gone(i++, time);
      if (i < this.n && ids[i] === a.id) i++;
      else if (tick >= BEGIN_TICKS && a.parents && a.parents[0] !== NONE && births < MAX_BIRTHS) {
        births++;
        this.add('birth', a.x, a.y, agentRadius(a), time, time + BIRTH_MS);
      }
      if (a.action === 'attack' && a.targetId !== NONE) {
        const t = sim.getAgent(a.targetId);
        const reach = t ? agentRadius(a) + agentRadius(t) + 4 : 0;
        if (t && t.alive && (t.x - a.x) ** 2 + (t.y - a.y) ** 2 <= reach * reach) this.fight((a.x + t.x) / 2, (a.y + t.y) / 2, agentRadius(a), time);
      }
    }
    if (follows) while (i < this.n) this.gone(i++, time);
    this.remember(sim);
  }

  private gone(i: number, time: number): void {
    this.add('death', this.xs[i], this.ys[i], this.rs[i], time, time + DEATH_MS);
  }

  private fight(x: number, y: number, r: number, time: number): void {
    const cell = Math.floor(x / FIGHT_CELL) * 8192 + Math.floor(y / FIGHT_CELL);
    for (const m of this.marks)
      if (m.kind === 'fight' && m.cell === cell) {
        m.t1 = time + FIGHT_MS;
        return;
      }
    this.add('fight', x, y, r, time, time + FIGHT_MS, cell);
  }

  private add(kind: Kind, x: number, y: number, r: number, t0: number, t1: number, cell = -1): void {
    if (this.marks.length < MAX_MARKS) this.marks.push({ kind, x, y, r, t0, t1, cell });
  }

  private remember(sim: Simulation): void {
    const agents = sim.state.agents;
    if (this.ids.length < agents.length) {
      const m = Math.max(256, agents.length * 2);
      this.ids = new Float64Array(m);
      this.xs = new Float64Array(m);
      this.ys = new Float64Array(m);
      this.rs = new Float32Array(m);
    }
    let n = 0;
    for (const a of agents) {
      if (!a.alive) continue;
      this.ids[n] = a.id;
      this.xs[n] = a.x;
      this.ys[n] = a.y;
      this.rs[n] = agentRadius(a);
      n++;
    }
    this.n = n;
    this.sim = sim;
    this.tick = sim.state.tick;
  }

  /** Draw the marks (ctx in world units, z CSS px per unit), over the creatures. */
  draw(ctx: CanvasRenderingContext2D, time: number, z: number): void {
    const marks = this.marks;
    let w = 0;
    for (const m of marks) if (time < m.t1 && time >= m.t0 - 1000) marks[w++] = m;
    marks.length = w;
    if (!w) return;
    const px = 1 / z;
    const still = reducedMotion();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const m of marks) {
      const u = Math.max(0, (time - m.t0) / (m.t1 - m.t0));
      const ease = 1 - (1 - u) ** 3;
      const r = Math.max(m.r, MIN_DOT_PX * px);
      if (m.kind === 'birth') {
        ctx.globalAlpha = u < 0.5 ? 1 : 2 - 2 * u;
        ring(ctx, m.x, m.y, r + (still ? 5 : 2 + 7 * ease) * px, LIFE_COLORS.birth, 1.6, px);
      } else if (m.kind === 'death') {
        const a = u < 0.3 ? 1 : (1 - u) / 0.7;
        // up close a full disc would be as loud as a living creature: only a trace of it stays
        ctx.globalAlpha = z < DETAIL_ZOOM ? a : a * 0.35;
        ctx.beginPath();
        ctx.arc(m.x, m.y, r, 0, TAU);
        ctx.fillStyle = LIFE_COLORS.death;
        ctx.fill();
        ctx.lineWidth = 1.1 * px;
        ctx.strokeStyle = PAL.ink;
        ctx.stroke();
        ctx.globalAlpha = a;
        ring(ctx, m.x, m.y, r + (still ? 4 : 8 - 6.5 * ease) * px, LIFE_COLORS.death, 1.2, px);
      } else if (z < DETAIL_ZOOM) {
        // up close every attacker has this mark beside it (AgentPainter.drawGlyphs)
        ctx.globalAlpha = Math.min(1, (m.t1 - time) / 250);
        const q = 3.4 * px;
        const y = m.y - r - 6.5 * px;
        ctx.beginPath();
        ctx.moveTo(m.x - q, y - q);
        ctx.lineTo(m.x + q, y + q);
        ctx.moveTo(m.x + q, y - q);
        ctx.lineTo(m.x - q, y + q);
        ctx.strokeStyle = PAL.ink;
        ctx.lineWidth = 4.2 * px;
        ctx.stroke();
        ctx.strokeStyle = LIFE_COLORS.fight;
        ctx.lineWidth = 2 * px;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Draw the ring of a ping (ctx in CSS px), over everything else on the map. */
  drawPing(ctx: CanvasRenderingContext2D, time: number, toSX: (x: number) => number, toSY: (y: number) => number): void {
    if (Number.isNaN(this.spot.t0)) this.spot.t0 = time;
    const t = time - this.spot.t0;
    if (!(t >= 0 && t < PING_MS)) return;
    const x = toSX(this.spot.x);
    const y = toSY(this.spot.y);
    const out = Math.min(1, (PING_MS - t) / 350);
    if (reducedMotion()) {
      ctx.globalAlpha = 1;
      ring(ctx, x, y, 18, C_PING, 2.4, 1);
      return;
    }
    ctx.globalAlpha = out;
    ring(ctx, x, y, 12, C_PING, 2.2, 1);
    const u = (t % PULSE_MS) / PULSE_MS;
    ctx.globalAlpha = (1 - u) * out;
    ring(ctx, x, y, 12 + 26 * (1 - (1 - u) ** 2), C_PING, 2.2, 1);
    ctx.globalAlpha = 1;
  }
}

/** A thin ring with a dark casing, `lw` px wide. */
function ring(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, lw: number, px: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.strokeStyle = PAL.ink;
  ctx.lineWidth = (lw + 1.8) * px;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = lw * px;
  ctx.stroke();
}
