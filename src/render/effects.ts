// OWNER: map agents engineer.
/**
 * Disaster marks. Disasters are tracked renderer-side by id so that ended (or removed) disasters fade
 * out once: ids that finished fading are remembered, so a disaster the simulation still lists during its
 * own fade window (DISASTER_TUNING.fadeTicks) is never drawn again, paused or not.
 * Local disasters get a flat tint, an edge outlined in a colour per kind over a dark under-stroke, and a
 * sparse texture (cracks for drought, hatching for blight, spores for plague, sprouts for a bloom, drifts and
 * falling snow for cold). A fresh meteor impact gets a short flash, two shockwave rings and flying debris, then
 * a glowing crater that cools to a scorch mark over a few seconds, with its casualty count over it. With
 * prefers-reduced-motion the flash, rings and debris are left out and the snow hangs still. Labels say what the
 * disaster has done ("Drought: 12 starved") and stay a moment after it is over. Whole-map disasters tint the
 * world lightly and get a short note at the top of the map. Flat fills only: no gradients, glows or additive
 * blending.
 */
import { samePlace } from '../sim/disasters';
import type { Simulation } from '../sim/simulation';
import { TERRAIN, type Disaster, type DisasterKind } from '../sim/types';
import { PAL, flatPanel } from './colors';

interface Tracked {
  d: Disaster;
  firstSeen: number;
  endedAt: number; // ms, -1 while active
  stamp: number;
  /** Seen within a few ticks of its start: play the impact (meteor). */
  fresh: boolean;
  /** Plague: living creatures in its area that are infected now. */
  sick: number;
  /** Meteor: its casualty count is on the map in this frame. */
  counted: boolean;
  /** Cold snap: the snow that lies on the ground (see snowCover). */
  cover: Cover | null;
  /** How many newer ones of its kind go on at the same place. They share one name, that of the newest. */
  newer: number;
  /** Where its sign and its casualty count stood in the last frame (CSS px). */
  sign: Spot | null;
  toll: Spot | null;
}

/** Place of a sign on the canvas, and which of its texts stands there. */
interface Spot {
  x: number;
  y: number;
  text: number;
}

/** So many of one kind at one place are drawn. More would only hide the land and hold up the page. */
const MOST_ALIKE = 12;

/** A picture with one pixel for each tile, laid over the world from (x, y) at w × h world units. */
interface Cover {
  c: HTMLCanvasElement;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The note of a whole-map disaster, placed before the names so that they keep clear of it. */
interface Note {
  text: string;
  kind: DisasterKind;
  alpha: number;
  x: number;
  y: number;
  w: number;
}

const FADE_IN = 600;
const FADE_OUT = 2000;
/** A finished disaster that did harm keeps its label ("Drought over: 12 starved") this long (ms). */
const LABEL_OUT = 4500;
/** Meteor impact timeline (ms since first seen). */
const FLASH_MS = 420;
const IMPACT_MS = 1300;
const DEBRIS_MS = 900;
const GLOW_MS = 2600;
const SCORCH_MS = 7000;
/** The casualty count over a fresh impact stays this long, then fades over CASUALTY_FADE. */
const CASUALTY_MS = 4500;
const CASUALTY_FADE = 1200;
const TAU = Math.PI * 2;
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
/** The dark box in which every note about a disaster stands: its height, what it needs beside the words, its letters. */
const NOTE_H = 26;
const NOTE_PAD = 36;
const NOTE_FONT = `600 13px ${FONT}`;

function h(id: number, i: number, k: number): number {
  let x = Math.imul(id + 1, 0x9e3779b1) ^ Math.imul(i + 1, 0x85ebca6b) ^ Math.imul(k + 1, 0xc2b2ae35);
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d);
  x ^= x >>> 12;
  return (x >>> 0) / 4294967296;
}

/** Map label of each disaster kind (sentence case). */
export const DISASTER_LABEL: Record<DisasterKind, string> = {
  drought: 'Drought',
  blight: 'Blight',
  bloom: 'Abundance',
  plague: 'Plague',
  meteor: 'Meteor strike',
  coldsnap: 'Cold snap',
};

/** Muted outline colour of each disaster kind (also suits the minimap). */
export const DISASTER_COLOR: Record<DisasterKind, string> = {
  drought: '#cf9f55',
  blight: '#a3835c',
  bloom: '#8fb573',
  plague: '#c2c066',
  meteor: '#cf5b45',
  coldsnap: '#a9c4d8',
};

/** Flat tint colour and its alpha inside a local disaster. */
const TINT: Record<DisasterKind, [string, number]> = {
  drought: ['#d6a648', 0.16],
  blight: ['#6e5a40', 0.2],
  bloom: ['#8fb573', 0.14],
  plague: ['#b4b35c', 0.16],
  meteor: ['#2a1d16', 0.3],
  coldsnap: ['#dfe9f0', 0.16],
};

const DASH: Partial<Record<DisasterKind, [number, number]>> = {
  drought: [7, 4],
  plague: [4, 3],
};

/** Colours of a meteor impact. */
const IMPACT = {
  flash: '#fff2d6',
  wave: '#f6dca4',
  debris: '#3b2a1f',
  char: '#1d1510',
  pit: '#0f0b09',
  rim: '#6b5340',
  glow: '#e8743b',
  core: '#ffd27a',
  toll: '#f4c4a8',
};

let motionQuery: MediaQueryList | null | undefined;
/** The user asked for less motion: no flash, shockwave or flying debris. */
export function reducedMotion(): boolean {
  if (motionQuery === undefined) motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  return motionQuery ? motionQuery.matches : false;
}

const count = (v: number | undefined): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/**
 * What a disaster has done so far, in a few words ("12 starved"), or '' when nothing yet. `sick` is the number
 * of creatures a plague has infected now: the one stored with the disaster is from its first moment.
 */
export function disasterToll(d: Disaster, sick = 0): string {
  switch (d.kind) {
    case 'meteor': {
      const k = Math.max(count(d.killed), count(d.deaths));
      return k > 0 ? `${k} killed` : '';
    }
    case 'plague': {
      const n = count(d.deaths);
      return n > 0 ? `${n} died` : sick > 0 ? `${sick} infected` : '';
    }
    case 'bloom':
      return '';
    default: {
      const n = count(d.deaths);
      return n > 0 ? `${n} starved` : '';
    }
  }
}

/** Map label of a disaster: its name, " over" once it ended, and its toll. */
export function disasterText(d: Disaster, ended: boolean, global = false, sick = 0): string {
  const name = DISASTER_LABEL[d.kind] ?? d.kind;
  const toll = disasterToll(d, sick);
  // a meteor strike is over the moment it lands: no "over" for it
  const done = ended && d.kind !== 'meteor';
  const head = global ? (done ? `${name} is over` : `${name} across the whole map`) : done ? `${name} over` : name;
  return toll ? `${head}: ${toll}` : head;
}

export class DisasterFx {
  private tracked = new Map<number, Tracked>();
  /** Ids whose fade-out is complete: never tracked again while the simulation still lists them. */
  private done = new Set<number>();
  private stamp = 0;
  private lastSim: Simulation | null = null;
  private lastTick = -1;
  private dash = [0, 0];
  private noDash: number[] = [];
  private notes: Note[] = [];
  /** Snow: seconds it has been falling and how far (world units per px/s of speed). It stands still while the world does. */
  private snowed = 0;
  private fallen = 0;
  private fallStep = 0;
  private lastTime = 0;
  private movedAt = -Infinity;
  /** Number of disasters currently drawn (for stats/debug). */
  visible = 0;
  /** The camera stands where it stood in the last frame: signs keep their places too, unless something came to stand there. */
  still = false;

  /** Update the tracked set from the simulation. */
  sync(sim: Simulation, time: number): void {
    const tick = sim.state.tick;
    if (sim !== this.lastSim || tick < this.lastTick) {
      this.tracked.clear();
      this.done.clear();
      this.lastSim = sim;
    }
    const ticked = tick !== this.lastTick;
    if (ticked) this.movedAt = time;
    this.fallStep = time - this.movedAt < 500 && !reducedMotion() ? Math.max(0, Math.min(50, time - this.lastTime)) / 1000 : 0;
    this.lastTime = time;
    this.lastTick = tick;
    const stamp = ++this.stamp;
    const list = sim.state.disasters ?? [];
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      if (this.done.has(d.id)) continue;
      const over = !d.active || (d.duration > 0 && tick >= d.startTick + d.duration);
      let t = this.tracked.get(d.id);
      if (!t) {
        const fresh = tick - d.startTick < 40;
        // already over when first seen (a loaded save, or it came and went between two frames): not
        // drawn, except a meteor that just struck, which still gets its impact
        if (over && !(fresh && d.kind === 'meteor')) {
          this.done.add(d.id);
          continue;
        }
        t = { d, firstSeen: time, endedAt: -1, stamp, fresh, sick: 0, counted: false, cover: d.kind === 'coldsnap' ? snowCover(sim, d) : null, newer: 0, sign: null, toll: null };
        this.tracked.set(d.id, t);
      }
      t.d = d;
      if (d.kind === 'plague' && (ticked || t.firstSeen === time)) t.sick = over ? 0 : infectedIn(sim, d);
      t.stamp = stamp;
      if (over && t.endedAt < 0) t.endedAt = time;
      else if (!over && t.endedAt >= 0) t.endedAt = -1;
    }
    for (const [id, t] of this.tracked) {
      if (t.stamp !== stamp && t.endedAt < 0) t.endedAt = time;
      if (t.endedAt >= 0 && time - t.endedAt > this.lingerOf(t) && !this.impactLeft(t, time)) {
        this.tracked.delete(id);
        this.done.add(id);
      }
    }
    for (const t of this.tracked.values()) {
      t.newer = 0;
      if (t.endedAt < 0) for (const o of this.tracked.values()) if (o.d.id > t.d.id && o.endedAt < 0 && samePlace(o.d, t.d)) t.newer++;
    }
    // forget finished ids the simulation no longer lists (it drops them after its own fade window)
    if (this.done.size > list.length + 32) {
      const keep = new Set<number>();
      for (const d of list) if (this.done.has(d.id)) keep.add(d.id);
      this.done = keep;
    }
  }

  /** True while a mark or label changes with time alone: fading in or out, or a fresh impact. */
  moving(time: number): boolean {
    for (const t of this.tracked.values()) if (t.endedAt >= 0 || time - t.firstSeen <= FADE_IN || this.impactLeft(t, time)) return true;
    return false;
  }

  /** Disasters currently tracked (drawn or fading), for tests and debugging. */
  get trackedCount(): number {
    return this.tracked.size;
  }

  /** How long an ended disaster stays on the map (ms after it ended): longer when its label has a toll. */
  private lingerOf(t: Tracked): number {
    return disasterToll(t.d, t.sick) ? LABEL_OUT : FADE_OUT;
  }

  /** A fresh meteor still showing its impact, scorch or casualty count. */
  private impactLeft(t: Tracked, time: number): boolean {
    return t.fresh && t.d.kind === 'meteor' && time - t.firstSeen < Math.max(SCORCH_MS, CASUALTY_MS + CASUALTY_FADE);
  }

  /** How strongly a disaster shows; `hold` keeps an ended one that long (ms) before it fades out. */
  private alphaOf(t: Tracked, time: number, hold = 0): number {
    let a = Math.min(1, Math.max(0, time - t.firstSeen) / FADE_IN);
    if (t.endedAt >= 0) a *= Math.max(0, Math.min(1, 1 - (time - t.endedAt - hold) / FADE_OUT));
    const inten = Number.isFinite(t.d.intensity) ? Math.max(0, Math.min(1, t.d.intensity)) : 0.7;
    return a * (0.6 + 0.4 * inten);
  }

  /** Alpha of a label: like the mark, but an ended disaster with a toll holds its label a while first. */
  private labelAlpha(t: Tracked, time: number): number {
    return this.alphaOf(t, time, this.lingerOf(t) - FADE_OUT);
  }

  /**
   * World-space marks, kept inside the world rectangle. ctx must be in world space; (x0,y0)-(x1,y1) is the
   * visible world rectangle.
   */
  drawWorld(ctx: CanvasRenderingContext2D, time: number, zoom: number, x0: number, y0: number, x1: number, y1: number, worldW: number, worldH: number): void {
    this.visible = 0;
    if (!this.tracked.size) return;
    const px = 1 / zoom;
    this.snowed += this.fallStep;
    this.fallen += this.fallStep * px;
    // a disaster near the edge must not spill its tint and outline over the empty canvas around the world
    let clip = false;
    for (const t of this.tracked.values()) {
      const d = t.d;
      const R = d.kind === 'meteor' && t.fresh ? d.radius * 2.2 : d.radius;
      if (R > 0 && (d.x - R < 0 || d.y - R < 0 || d.x + R > worldW || d.y + R > worldH)) {
        clip = true;
        break;
      }
    }
    if (clip) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, worldW, worldH);
      ctx.clip();
    }
    ctx.lineCap = 'butt';
    const calm = reducedMotion();
    for (const t of this.tracked.values()) {
      if (t.newer >= MOST_ALIKE) continue;
      const d = t.d;
      const kind = d.kind;
      const R = d.radius;
      const impact = kind === 'meteor' && t.fresh && R > 0;
      if (impact && d.x + 2.2 * R >= x0 && d.x - 2.2 * R <= x1 && d.y + 2.2 * R >= y0 && d.y - 2.2 * R <= y1) {
        this.drawImpact(ctx, t, time, px, calm);
      }
      const A = this.alphaOf(t, time);
      if (A <= 0.003) continue;
      const tint = TINT[kind] ?? TINT.drought;
      if (!(R > 0)) {
        // whole map: a light flat tint of the world (and sparse flakes in a cold snap)
        this.visible++;
        ctx.globalAlpha = A * tint[1] * 0.55;
        ctx.fillStyle = tint[0];
        ctx.fillRect(0, 0, worldW, worldH);
        if (kind === 'coldsnap') this.snow(ctx, t, Math.max(0, x0), Math.max(0, y0), Math.min(worldW, x1), Math.min(worldH, y1), px, A);
        continue;
      }
      if (d.x + R < x0 || d.x - R > x1 || d.y + R < y0 || d.y - R > y1) continue;
      this.visible++;
      if (!impact) {
        // a fresh impact has its own scorch instead of the flat tint
        ctx.beginPath();
        ctx.arc(d.x, d.y, R, 0, TAU);
        ctx.globalAlpha = A * tint[1];
        ctx.fillStyle = tint[0];
        ctx.fill();
      }
      const col = DISASTER_COLOR[kind] ?? PAL.ochre;
      if (kind === 'blight') this.hatch(ctx, d.x, d.y, R, Math.max(10 * px, R / 9), col, A * 0.55, px);
      else if (kind === 'coldsnap') this.snow(ctx, t, Math.max(x0, d.x - R), Math.max(y0, d.y - R), Math.min(x1, d.x + R), Math.min(y1, d.y + R), px, A);
      else if (kind === 'drought') this.cracks(ctx, d, px, zoom, A);
      else if (kind === 'plague') this.spores(ctx, d, px, zoom, A);
      else if (kind === 'bloom') this.sprouts(ctx, d, px, zoom, A);
      // outline: a dark under-stroke so the edge reads on any ground, then the colour of the kind
      const dash = DASH[kind];
      if (dash) {
        this.dash[0] = dash[0] * px;
        this.dash[1] = dash[1] * px;
        ctx.setLineDash(this.dash);
      }
      ctx.beginPath();
      ctx.arc(d.x, d.y, R, 0, TAU);
      ctx.globalAlpha = A * 0.45;
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = 3.4 * px;
      ctx.stroke();
      ctx.globalAlpha = A;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.8 * px;
      ctx.stroke();
      if (dash) ctx.setLineDash(this.noDash);
    }
    ctx.globalAlpha = 1;
    ctx.lineCap = 'butt';
    if (clip) ctx.restore();
  }

  /**
   * A fresh meteor impact (world space): flash, two shockwave rings and debris in the first second, a
   * glowing crater that cools over a few seconds, and a scorch mark with splash rays that fades last.
   */
  private drawImpact(ctx: CanvasRenderingContext2D, t: Tracked, time: number, px: number, calm: boolean): void {
    const d = t.d;
    const R = d.radius;
    const age = time - t.firstSeen;
    if (age < 0 || age > SCORCH_MS) return;
    const x = d.x;
    const y = d.y;
    const id = d.id;
    // scorch: splash rays, charred ground, the pit and its rim; holds, then fades over the last 45%
    const sf = age < SCORCH_MS * 0.55 ? 1 : Math.max(0, 1 - (age - SCORCH_MS * 0.55) / (SCORCH_MS * 0.45));
    if (sf > 0) {
      ctx.beginPath();
      const rays = 13;
      for (let i = 0; i < rays; i++) {
        const a = (i / rays) * TAU + h(id, i, 3) * 0.4;
        const len = R * (0.68 + 0.42 * h(id, i, 4));
        const w = 0.16 + 0.1 * h(id, i, 5);
        ctx.moveTo(x + Math.cos(a - w) * R * 0.5, y + Math.sin(a - w) * R * 0.5);
        ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
        ctx.lineTo(x + Math.cos(a + w) * R * 0.5, y + Math.sin(a + w) * R * 0.5);
        ctx.closePath();
      }
      ctx.globalAlpha = 0.4 * sf;
      ctx.fillStyle = IMPACT.char;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, R * 0.58, 0, TAU);
      ctx.globalAlpha = 0.5 * sf;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, R * 0.3, 0, TAU);
      ctx.globalAlpha = 0.6 * sf;
      ctx.fillStyle = IMPACT.pit;
      ctx.fill();
      ctx.globalAlpha = 0.75 * sf;
      ctx.strokeStyle = IMPACT.rim;
      ctx.lineWidth = Math.max(1.5 * px, R * 0.045);
      ctx.stroke();
    }
    // the crater glows and cools; embers die out a little later
    if (age < GLOW_MS) {
      const u = age / GLOW_MS;
      ctx.beginPath();
      ctx.arc(x, y, R * 0.27, 0, TAU);
      ctx.globalAlpha = 0.9 * Math.pow(1 - u, 1.5);
      ctx.fillStyle = IMPACT.glow;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, R * 0.13, 0, TAU);
      ctx.globalAlpha = Math.pow(1 - u, 2.5);
      ctx.fillStyle = IMPACT.core;
      ctx.fill();
    }
    const eu = age / (GLOW_MS * 1.3);
    if (eu < 1) {
      ctx.beginPath();
      const s = Math.max(1.6 * px, R * 0.018);
      for (let i = 0; i < 16; i++) {
        const a = h(id, i, 6) * TAU;
        const rr = R * (0.3 + 0.45 * Math.sqrt(h(id, i, 7)));
        const ex = x + Math.cos(a) * rr;
        const ey = y + Math.sin(a) * rr;
        ctx.moveTo(ex + s, ey);
        ctx.arc(ex, ey, s, 0, TAU);
      }
      ctx.globalAlpha = 0.9 * (1 - eu);
      ctx.fillStyle = IMPACT.glow;
      ctx.fill();
    }
    if (calm) {
      ctx.globalAlpha = 1;
      return;
    }
    // flash
    if (age < FLASH_MS) {
      const u = age / FLASH_MS;
      ctx.beginPath();
      ctx.arc(x, y, R * (0.45 + 0.8 * Math.sqrt(u)), 0, TAU);
      ctx.globalAlpha = 0.85 * (1 - u) * (1 - u);
      ctx.fillStyle = IMPACT.flash;
      ctx.fill();
    }
    // shockwaves: a bright one past the edge of the area, a fainter one further out
    for (let k = 0; k < 2; k++) {
      const delay = k * 220;
      const u = (age - delay) / IMPACT_MS;
      if (u <= 0 || u >= 1) continue;
      const e = 1 - (1 - u) * (1 - u) * (1 - u);
      const r = R * (k === 0 ? 0.2 + 1.45 * e : 0.15 + 2.05 * e);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.globalAlpha = (k === 0 ? 0.4 : 0.25) * (1 - u);
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = ((k === 0 ? 6 : 3.5) * (1 - u) + 2) * px;
      ctx.stroke();
      ctx.globalAlpha = (k === 0 ? 0.95 : 0.6) * (1 - u);
      ctx.strokeStyle = k === 0 ? IMPACT.wave : PAL.ochre;
      ctx.lineWidth = ((k === 0 ? 3.5 : 1.6) * (1 - u) + 1) * px;
      ctx.stroke();
    }
    // debris flung out of the crater
    if (age < DEBRIS_MS) {
      const u = age / DEBRIS_MS;
      const e = 1 - (1 - u) * (1 - u);
      ctx.beginPath();
      for (let i = 0; i < 18; i++) {
        const a = h(id, i, 8) * TAU;
        const sp = 0.6 + 0.7 * h(id, i, 9);
        const r0 = R * (0.25 + 1.15 * e * sp);
        const r1 = Math.max(R * 0.2, r0 - R * 0.16 * (1 - u));
        ctx.moveTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1);
        ctx.lineTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
      }
      ctx.globalAlpha = 1 - u;
      ctx.strokeStyle = IMPACT.debris;
      ctx.lineWidth = 2.2 * px;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.lineCap = 'butt';
    }
    ctx.globalAlpha = 1;
  }

  /** Number of texture marks in a local disaster: about one per 50 screen px square, capped. */
  private markCount(R: number, zoom: number): number {
    const rs = R * zoom;
    return Math.max(5, Math.min(36, Math.round((rs * rs) / 2600)));
  }

  /** Short forked cracks of dry ground inside a drought (fixed places). */
  private cracks(ctx: CanvasRenderingContext2D, d: Disaster, px: number, zoom: number, A: number): void {
    const n = this.markCount(d.radius, zoom);
    const s = 5 * px;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const a = h(d.id, i, 1) * TAU;
      const rr = Math.sqrt(h(d.id, i, 2)) * d.radius * 0.9;
      const cx = d.x + Math.cos(a) * rr;
      const cy = d.y + Math.sin(a) * rr;
      const o = h(d.id, i, 3) * TAU;
      ctx.moveTo(cx - Math.cos(o) * s, cy - Math.sin(o) * s);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + Math.cos(o + 0.6) * s, cy + Math.sin(o + 0.6) * s);
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(o - 0.7) * s * 0.7, cy + Math.sin(o - 0.7) * s * 0.7);
    }
    ctx.globalAlpha = A * 0.7;
    ctx.strokeStyle = '#7a5a2e';
    ctx.lineWidth = 1.3 * px;
    ctx.stroke();
  }

  /** Small rings (spores) inside a plague area (fixed places). */
  private spores(ctx: CanvasRenderingContext2D, d: Disaster, px: number, zoom: number, A: number): void {
    const n = this.markCount(d.radius, zoom);
    const s = 2.6 * px;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const a = h(d.id, i, 1) * TAU;
      const rr = Math.sqrt(h(d.id, i, 2)) * d.radius * 0.9;
      const cx = d.x + Math.cos(a) * rr;
      const cy = d.y + Math.sin(a) * rr;
      ctx.moveTo(cx + s, cy);
      ctx.arc(cx, cy, s, 0, TAU);
    }
    ctx.globalAlpha = A * 0.5;
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = 2.6 * px;
    ctx.stroke();
    ctx.globalAlpha = A * 0.95;
    ctx.strokeStyle = DISASTER_COLOR.plague;
    ctx.lineWidth = 1.2 * px;
    ctx.stroke();
  }

  /** Small sprouts (a V with a stem) inside a bloom (fixed places). */
  private sprouts(ctx: CanvasRenderingContext2D, d: Disaster, px: number, zoom: number, A: number): void {
    const n = this.markCount(d.radius, zoom);
    const s = 3.6 * px;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const a = h(d.id, i, 1) * TAU;
      const rr = Math.sqrt(h(d.id, i, 2)) * d.radius * 0.9;
      const cx = d.x + Math.cos(a) * rr;
      const cy = d.y + Math.sin(a) * rr;
      ctx.moveTo(cx, cy + s);
      ctx.lineTo(cx, cy);
      ctx.moveTo(cx - s, cy - s * 0.8);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + s, cy - s * 0.8);
    }
    ctx.lineCap = 'round';
    ctx.globalAlpha = A * 0.45;
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = 2.8 * px;
    ctx.stroke();
    ctx.globalAlpha = A * 0.95;
    ctx.strokeStyle = '#a6d08a';
    ctx.lineWidth = 1.3 * px;
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  /** Sparse diagonal hatching clipped to a circle (analytic chords, no clip path). */
  private hatch(ctx: CanvasRenderingContext2D, cx: number, cy: number, R: number, gap: number, col: string, alpha: number, px: number): void {
    const k = Math.SQRT1_2;
    ctx.beginPath();
    for (let u = -R + gap * 0.5; u < R; u += gap) {
      const L = Math.sqrt(R * R - u * u);
      // chord at offset u along the normal (k, -k), running along (k, k)
      const mx = cx + u * k;
      const my = cy - u * k;
      ctx.moveTo(mx - L * k, my - L * k);
      ctx.lineTo(mx + L * k, my + L * k);
    }
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = col;
    ctx.lineWidth = px;
    ctx.stroke();
  }

  /**
   * Snow over the part (x0,y0)-(x1,y1) of a cold snap: drifts lie on the ground, and three sheets of white
   * flakes fall, the bigger ones faster, each as one piece, so that it snows evenly at every zoom.
   */
  private snow(ctx: CanvasRenderingContext2D, t: Tracked, x0: number, y0: number, x1: number, y1: number, px: number, A: number): void {
    const { d, cover } = t;
    const R = d.radius > 0 ? d.radius : Infinity;
    if (cover) {
      ctx.globalAlpha = Math.min(1, A);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(cover.c, cover.x, cover.y, cover.w, cover.h);
    }
    ctx.fillStyle = '#ffffff';
    // the room each flake of a sheet has to itself: 30 to 42 px on screen, the same land for a range of zooms
    const cell = Math.pow(2, Math.round(2 * Math.log2((R < Infinity ? 36 : 44) * px)) / 2);
    for (let k = 0; k < 3; k++) {
      const r = (1 + 0.6 * k) * px;
      const dx = 6 * Math.sin(this.snowed * 0.5 + k * 2) * px + this.fallen * 3 * (k - 1);
      const dy = this.fallen * (13 + 8 * k);
      ctx.beginPath();
      for (let j = Math.floor((y0 - dy) / cell); j * cell + dy < y1; j++) {
        for (let i = Math.floor((x0 - dx) / cell); i * cell + dx < x1; i++) {
          const x = (i + h(d.id + k, i * 977 + j, 1)) * cell + dx;
          const y = (j + h(d.id + k, i * 977 + j, 2)) * cell + dy;
          if (x < x0 || x > x1 || y < y0 || y > y1 || Math.hypot(x - d.x, y - d.y) + r > R) continue;
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      }
      ctx.globalAlpha = Math.min(1, A * (0.7 + 0.12 * k));
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Labels of local disasters (screen space, CSS px): above the top of the mark, or, when that is above the
   * map area (zoomed in inside a disaster), just inside the top of the map area where it crosses the mark.
   * A fresh meteor impact also gets its casualty count over the crater; its label then leaves the toll out.
   * `top` is the first free CSS px row of the map area. `reserve` takes a label box when it is free, so agent
   * labels keep clear of it; when it returns false the label moves along its mark, under it or into it, or gets
   * shorter, so it never lies under a control or over a camp, a name or another label.
   */
  drawLabels(
    ctx: CanvasRenderingContext2D,
    time: number,
    toSX: (x: number) => number,
    toSY: (y: number) => number,
    zoom: number,
    viewW: number,
    viewH: number,
    worldW = Infinity,
    worldH = Infinity,
    top = 0,
    reserve?: (x0: number, y0: number, x1: number, y1: number) => boolean | void,
  ): void {
    if (!this.tracked.size) return;
    const calm = reducedMotion();
    // casualty counts first, so the labels make room for them
    for (const t of this.tracked.values()) {
      const d = t.d;
      t.counted = false;
      if (!(t.fresh && d.kind === 'meteor' && d.radius > 0 && d.killed !== undefined)) continue;
      const age = time - t.firstSeen;
      const A = age < CASUALTY_MS ? 1 : 1 - (age - CASUALTY_MS) / CASUALTY_FADE;
      if (A <= 0.02) continue;
      const cx = toSX(d.x);
      const cy = toSY(d.y);
      if (cx < -40 || cx > viewW + 40 || cy < top - 40 || cy > viewH + 40) continue;
      const killed = count(d.killed);
      const injured = count(d.injured);
      const big = killed > 0 ? `${killed} killed` : 'No one killed';
      const small = injured > 0 ? `${injured} injured` : '';
      ctx.font = `700 17px ${FONT}`;
      let w = ctx.measureText(big).width / 2 + 11;
      ctx.font = `500 12px ${FONT}`;
      if (small) w = Math.max(w, ctx.measureText(small).width / 2 + 11);
      const hh = small ? 45 : 29;
      // over the crater, or the nearest place above, below or beside it where it covers no camp and no name
      const R = d.radius * zoom;
      const home = Math.max(4, Math.min(viewW - 4 - 2 * w, cx - w));
      const was = this.still ? t.toll : null;
      let at = null as Spot | null;
      const put = (x: number, y: number): boolean => {
        if (reserve && reserve(x, y, x + 2 * w, y + hh) === false) return false;
        at = { x, y, text: 0 };
        return true;
      };
      if (!was || !put(was.x, was.y))
        for (const dy of [-56, -86, 14, -116, 44]) {
          const y = Math.max(top + 4, Math.min(viewH - 4 - hh, cy + dy));
          if (slide(home, Math.max(4, cx - R - w), Math.min(viewW - 4 - 2 * w, cx + R - w), (x) => put(x, y)) !== null) break;
        }
      t.toll = at;
      if (!at) continue; // the label below tells the toll
      const x = at.x;
      let y = at.y;
      if (!calm) y += 12 * (1 - Math.min(1, age / 700)); // it rises to its place
      t.counted = true;
      ctx.globalAlpha = Math.min(1, A);
      flatPanel(ctx, x, y, 2 * w, hh);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 17px ${FONT}`;
      ctx.fillStyle = killed > 0 ? IMPACT.toll : PAL.text;
      ctx.fillText(big, x + w, y + 15.5);
      if (small) {
        ctx.font = `500 12px ${FONT}`;
        ctx.fillStyle = PAL.text;
        ctx.fillText(small, x + w, y + 33.5);
      }
    }
    ctx.font = NOTE_FONT;
    // inside labels go below the controls at the top of the map and below any whole-map notes
    let notes = 0;
    for (const t of this.tracked.values()) if (!(t.d.radius > 0) && !t.newer && this.labelAlpha(t, time) >= 0.05) notes++;
    const inside = top + 62 + NOTE_H + 32 * notes;
    for (const t of this.tracked.values()) {
      const d = t.d;
      const R = d.radius;
      if (!(R > 0) || t.newer) continue;
      const A = this.labelAlpha(t, time);
      if (A < 0.05) continue;
      const texts = [t.counted ? DISASTER_LABEL[d.kind] : disasterText(d, t.endedAt >= 0, false, t.sick), DISASTER_LABEL[d.kind], ''];
      const widths = texts.map((v) => noteWidth(ctx, v));
      const r = R * zoom;
      const mx = toSX(d.x);
      const my = toSY(d.y);
      // the part of the mark that lies in the world
      const high = Math.max(my - r, toSY(0));
      const low = Math.min(my + r, toSY(worldH));
      if (mx + r < 0 || mx - r > viewW || low < top || high > viewH) continue;
      const was = this.still ? t.sign : null;
      let at = null as Spot | null; // (x: its middle, y: its lower edge)
      const put = (i: number, x: number, y: number): boolean => {
        const w = widths[i] / 2;
        if (y - NOTE_H - 2 < top || y + 2 > viewH) return false;
        if (reserve && reserve(x - w - 2, y - NOTE_H - 2, x + w + 2, y + 2) === false) return false;
        at = { x, y, text: i };
        return true;
      };
      // in one of these rows (as its lower edge), as near to the middle of the mark as it goes
      const row = (i: number, y: number): boolean => {
        const half = widths[i] / 2 + 4;
        const reach = r < 40 ? r + half - 8 : r; // a small mark may have it at one of its corners
        let lo = mx - reach;
        let hi = mx + reach;
        if (y > high && y - NOTE_H < low) {
          // inside: both ends of it within the circle, and within the world
          const dy = Math.max(Math.abs(y - my), Math.abs(y - NOTE_H - my));
          const chord = dy < r ? Math.sqrt(r * r - dy * dy) : 0;
          lo = Math.max(mx - chord, toSX(0)) + half;
          hi = Math.min(mx + chord, toSX(worldW)) - half;
          if (lo > hi) return false;
        }
        lo = Math.max(lo, half);
        hi = Math.min(hi, viewW - half);
        // on the canvas at all events: over a small mark at the edge as well as it goes
        const home = Math.max(half, Math.min(viewW - half, Math.max(lo, Math.min(hi, mx))));
        return slide(home, lo, hi, (x) => put(i, x, y)) !== null;
      };
      // to the right or the left of the mark
      const beside = (i: number, dy: number): boolean => {
        const d = r + widths[i] / 2 + 4;
        return [mx + d, mx - d].some((x) => x - d + r >= 0 && x + d - r <= viewW && put(i, x, my + NOTE_H / 2 + dy));
      };
      const rows = (from: number, step: number, n: number): number[] => Array.from({ length: Math.max(0, n) }, (_, k) => from + k * step);
      const open = high - 5 >= top + NOTE_H + 4;
      const under = rows(low + NOTE_H + 5, 12, 3);
      const first = open ? high + NOTE_H + 8 : Math.max(inside, high + NOTE_H + 8);
      const within = rows(first, 12, Math.min(20, Math.floor((low - 8 - first) / 12) + 1));
      // the best places first: over the mark, under it, beside it, inside. Where the top of the mark is beyond the map area:
      // inside, from the controls at the top down
      const [out, inn] = open ? [[...rows(high - 5, -12, 3), ...under], within] : [within, under];
      const near = (i: number): boolean => (was?.text === i && put(i, was.x, was.y)) || out.some((y) => row(i, y)) || [0, -14, 14].some((dy) => beside(i, dy)) || inn.some((y) => row(i, y));
      const above = (i: number): boolean => open && rows(high - 41, -12, 4).some((y) => row(i, y));
      // with its toll or its name alone, else both further above, else as the triangle alone
      void (near(0) || near(1) || above(0) || above(1) || near(2) || above(2));
      t.sign = at;
      if (!at) continue;
      ctx.globalAlpha = Math.min(1, A * 1.2);
      drawNote(ctx, d.kind, texts[at.text], Math.round(at.x - widths[at.text] / 2) + 0.5, Math.round(at.y - NOTE_H) + 0.5, widths[at.text]);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /**
   * Find room for the notes of whole-map disasters: in the row at `first` or close below it, in the middle of the map or
   * beside it; the short form ("Drought") where the whole sentence has no room, at last the triangle alone, down to the
   * middle of the map. `reserve` takes a box when it is free (screen space, CSS px): call it after what a note may not cover.
   */
  placeNotes(ctx: CanvasRenderingContext2D, time: number, viewW: number, viewH: number, insets: { top: number; right: number; bottom: number; left: number }, first: number, reserve: (x0: number, y0: number, x1: number, y1: number) => boolean): void {
    this.notes.length = 0;
    if (!this.tracked.size) return;
    const cx = (insets.left + viewW - insets.right) / 2;
    ctx.font = NOTE_FONT;
    for (const t of this.tracked.values()) {
      const d = t.d;
      if (d.radius > 0 || t.newer) continue;
      const A = this.labelAlpha(t, time);
      if (A < 0.05) continue;
      const over = t.endedAt >= 0;
      const texts = [disasterText(d, over, true, t.sick), disasterText(d, over, false, t.sick), ''];
      const widths = texts.map((v) => noteWidth(ctx, v));
      const was = this.still ? t.sign : null;
      let at = null as Spot | null;
      const put = (text: number, x: number, y: number): boolean => {
        if (!reserve(x - 2, y - 2, x + widths[text] + 2, y + NOTE_H + 2)) return false;
        at = { x, y, text };
        return true;
      };
      for (let i = 0; i < 3 && !at; i++) {
        if (was?.text === i && put(i, was.x, was.y)) break;
        const low = i ? Math.max(first, viewH * 0.6) : first + 64;
        for (let y = first; !at && y <= low && y + NOTE_H + 2 <= viewH; y += 16) slide(Math.round(cx - widths[i] / 2), 8, viewW - 8 - widths[i], (x) => put(i, x, y));
      }
      t.sign = at;
      if (!at) continue;
      this.notes.push({ text: texts[at.text], kind: d.kind, alpha: Math.min(1, A * 1.3), x: at.x + 0.5, y: at.y, w: widths[at.text] });
      first = at.y + 32; // the next one stands below it
    }
  }

  /** Draw the notes of whole-map disasters where placeNotes put them (screen space, CSS px). */
  drawScreen(ctx: CanvasRenderingContext2D): void {
    if (!this.notes.length) return;
    ctx.font = NOTE_FONT;
    for (const n of this.notes) {
      ctx.globalAlpha = n.alpha;
      drawNote(ctx, n.kind, n.text, n.x, n.y + 0.5, n.w);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /** Disasters on the map with their current alpha (for the minimap). */
  forEach(cb: (d: Disaster, alpha: number) => void, time: number): void {
    for (const t of this.tracked.values()) if (t.newer < MOST_ALIKE) cb(t.d, this.alphaOf(t, time));
  }
}

/** Width of a note in its box (font set by the caller). Without words it is a square. */
function noteWidth(ctx: CanvasRenderingContext2D, text: string): number {
  return text ? ctx.measureText(text).width + NOTE_PAD : NOTE_H;
}

/** A note in its dark box (font set by the caller): the triangle of a disaster, or a leaf for a time of plenty (as in ui/marks.ts), then the words. */
function drawNote(ctx: CanvasRenderingContext2D, kind: DisasterKind, text: string, x: number, y: number, w: number): void {
  flatPanel(ctx, x, y, w, NOTE_H);
  const mx = x + (text ? 10 : 8);
  const my = y + NOTE_H / 2 - 5;
  ctx.beginPath();
  if (kind === 'bloom') {
    ctx.moveTo(mx + 0.8, my + 9.2);
    ctx.bezierCurveTo(mx + 0.2, my + 3.4, mx + 3.4, my + 0.6, mx + 9.4, my + 0.6);
    ctx.bezierCurveTo(mx + 9.8, my + 6.4, mx + 6.6, my + 9.8, mx + 0.8, my + 9.2);
  } else {
    ctx.moveTo(mx + 5, my + 0.4);
    ctx.lineTo(mx + 10, my + 9.4);
    ctx.lineTo(mx, my + 9.4);
  }
  ctx.closePath();
  ctx.fillStyle = DISASTER_COLOR[kind] ?? PAL.ochre;
  ctx.fill();
  ctx.fillStyle = PAL.text;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 26, y + NOTE_H / 2 + 1);
}

/**
 * Snow that lies on the land in a cold snap: soft drifts, thinner toward its edge and none on water. A small
 * picture with one pixel for each tile, made once.
 */
function snowCover(sim: Simulation, d: Disaster): Cover | null {
  if (typeof document === 'undefined') return null;
  const { width, height, tileSize: ts, terrain } = sim.state.world;
  const R = d.radius > 0 ? d.radius : Infinity;
  const i0 = Math.max(0, Math.floor((d.x - R) / ts));
  const j0 = Math.max(0, Math.floor((d.y - R) / ts));
  const w = Math.min(width, Math.ceil((d.x + R) / ts)) - i0;
  const hh = Math.min(height, Math.ceil((d.y + R) / ts)) - j0;
  if (!(w > 0) || !(hh > 0)) return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = hh;
  const g = c.getContext('2d');
  if (!g) return null;
  const img = g.createImageData(w, hh);
  for (let j = 0; j < hh; j++) {
    for (let i = 0; i < w; i++) {
      const o = (j * w + i) * 4;
      const x = i0 + i;
      const y = j0 + j;
      img.data[o] = 244;
      img.data[o + 1] = 248;
      img.data[o + 2] = 251;
      const ground = terrain[y * width + x];
      if (ground === TERRAIN.DeepWater || ground === TERRAIN.Water) continue;
      const edge = R < Infinity ? 1 - step(0.72, 1, Math.hypot((x + 0.5) * ts - d.x, (y + 0.5) * ts - d.y) / R) : 1;
      const n = 0.62 * noise(d.id, x / 5, y / 4.5) + 0.38 * noise(d.id + 1, x / 2.2, y / 2);
      img.data[o + 3] = 185 * edge * step(0.33, 0.6, n);
    }
  }
  g.putImageData(img, 0, 0);
  return { c, x: i0 * ts, y: j0 * ts, w: w * ts, h: hh * ts };
}

/** 0 below a, 1 above b, smooth between them. */
function step(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Smooth noise from 0 to 1. */
function noise(id: number, x: number, y: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = step(0, 1, x - i);
  const v = step(0, 1, y - j);
  const at = (a: number, b: number) => h(id, a * 977 + b, 6);
  return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
}

/** The place nearest to `x` between `lo` and `hi` that `take` accepts, in steps of 12 px to both sides; null when there is none. */
function slide(x: number, lo: number, hi: number, take: (x: number) => boolean): number | null {
  if (take(x)) return x;
  for (let d = 12; x - d >= lo || x + d <= hi; d += 12) {
    if (x - d >= lo && take(x - d)) return x - d;
    if (x + d <= hi && take(x + d)) return x + d;
  }
  return null;
}

/** Living creatures inside a plague's area that are infected now. */
function infectedIn(sim: Simulation, d: Disaster): number {
  const R2 = d.radius > 0 ? d.radius * d.radius : Infinity;
  let n = 0;
  for (const a of sim.state.agents) if (a.alive && a.infection > 0 && (a.x - d.x) ** 2 + (a.y - d.y) ** 2 <= R2) n++;
  return n;
}
