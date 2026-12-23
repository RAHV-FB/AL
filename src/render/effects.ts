// OWNER: map agents engineer.
/**
 * Disaster marks. Disasters are tracked renderer-side by id so that ended (or removed) disasters fade
 * out once: ids that finished fading are remembered, so a disaster the simulation still lists during its
 * own fade window (DISASTER_TUNING.fadeTicks) is never drawn again, paused or not.
 * Local disasters get a flat tint, an edge outlined in a colour per kind over a dark under-stroke, and a
 * sparse texture (cracks for drought, hatching for blight, spores for plague, sprouts for a bloom, flakes
 * for cold). A fresh meteor impact gets a short flash, two shockwave rings and flying debris, then a
 * glowing crater that cools to a scorch mark over a few seconds, with its casualty count over it. With
 * prefers-reduced-motion the flash, rings and debris are left out. Labels say what the disaster has done
 * ("Drought: 12 starved") and stay a moment after it is over. Whole-map disasters tint the world lightly
 * and get a short note at the top of the map. Flat fills only: no gradients, glows or additive blending.
 */
import type { Simulation } from '../sim/simulation';
import type { Disaster, DisasterKind } from '../sim/types';
import { PAL, flatPanel } from './colors';

interface Tracked {
  d: Disaster;
  firstSeen: number;
  endedAt: number; // ms, -1 while active
  stamp: number;
  /** Seen within a few ticks of its start: play the impact (meteor). */
  fresh: boolean;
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
  bloom: 'Bloom',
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
  coldsnap: ['#d4e2ec', 0.18],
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
function reducedMotion(): boolean {
  if (motionQuery === undefined) motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  return motionQuery ? motionQuery.matches : false;
}

const count = (v: number | undefined): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/** What a disaster has done so far, in a few words ("12 starved"), or '' when nothing yet. */
export function disasterToll(d: Disaster): string {
  switch (d.kind) {
    case 'meteor': {
      const k = Math.max(count(d.killed), count(d.deaths));
      return k > 0 ? `${k} killed` : '';
    }
    case 'plague': {
      const n = count(d.deaths);
      const inf = count(d.infected);
      return n > 0 ? `${n} died` : inf > 0 ? `${inf} infected` : '';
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
export function disasterText(d: Disaster, ended: boolean, global = false): string {
  const name = DISASTER_LABEL[d.kind] ?? d.kind;
  const toll = disasterToll(d);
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
  /** Number of disasters currently drawn (for stats/debug). */
  visible = 0;

  /** Update the tracked set from the simulation. */
  sync(sim: Simulation, time: number): void {
    const tick = sim.state.tick;
    if (sim !== this.lastSim || tick < this.lastTick) {
      this.tracked.clear();
      this.done.clear();
      this.lastSim = sim;
    }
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
        t = { d, firstSeen: time, endedAt: -1, stamp, fresh };
        this.tracked.set(d.id, t);
      }
      t.d = d;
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
    return disasterToll(t.d) ? LABEL_OUT : FADE_OUT;
  }

  /** A fresh meteor still showing its impact, scorch or casualty count. */
  private impactLeft(t: Tracked, time: number): boolean {
    return t.fresh && t.d.kind === 'meteor' && time - t.firstSeen < Math.max(SCORCH_MS, CASUALTY_MS + CASUALTY_FADE);
  }

  private alphaOf(t: Tracked, time: number): number {
    let a = Math.min(1, Math.max(0, time - t.firstSeen) / FADE_IN);
    if (t.endedAt >= 0) a *= Math.max(0, 1 - (time - t.endedAt) / FADE_OUT);
    const inten = Number.isFinite(t.d.intensity) ? Math.max(0, Math.min(1, t.d.intensity)) : 0.7;
    return a * (0.6 + 0.4 * inten);
  }

  /** Alpha of a label: like the mark, but an ended disaster with a toll holds its label a while first. */
  private labelAlpha(t: Tracked, time: number): number {
    if (t.endedAt < 0) return this.alphaOf(t, time);
    const hold = this.lingerOf(t) - FADE_OUT;
    const since = time - t.endedAt;
    return this.alphaOf(t, since < hold ? t.endedAt : time - hold);
  }

  /**
   * World-space marks, kept inside the world rectangle. ctx must be in world space; (x0,y0)-(x1,y1) is the
   * visible world rectangle.
   */
  drawWorld(ctx: CanvasRenderingContext2D, time: number, zoom: number, x0: number, y0: number, x1: number, y1: number, worldW: number, worldH: number): void {
    this.visible = 0;
    if (!this.tracked.size) return;
    const px = 1 / zoom;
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
        if (kind === 'coldsnap') this.flakesInView(ctx, d.id, x0, y0, x1, y1, zoom, A, worldW, worldH);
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
      else if (kind === 'coldsnap') this.flakesInCircle(ctx, d, px, A);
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

  /** A few small six-armed flakes inside a local cold snap (fixed places, no animation). */
  private flakesInCircle(ctx: CanvasRenderingContext2D, d: Disaster, px: number, A: number): void {
    const R = d.radius;
    const n = Math.max(5, Math.min(22, Math.round((R * R) / 2600)));
    const s = 3.6 * px;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const a = h(d.id, i, 1) * TAU;
      const rr = Math.sqrt(h(d.id, i, 2)) * R * 0.9;
      flake(ctx, d.x + Math.cos(a) * rr, d.y + Math.sin(a) * rr, s);
    }
    this.strokeFlakes(ctx, px, A);
  }

  /** Sparse flakes over the visible part of the world during a whole-map cold snap (anchored to the ground). */
  private flakesInView(ctx: CanvasRenderingContext2D, id: number, x0: number, y0: number, x1: number, y1: number, zoom: number, A: number, worldW: number, worldH: number): void {
    const px = 1 / zoom;
    const cell = Math.pow(2, Math.round(Math.log2(150 / zoom)));
    const i0 = Math.max(0, Math.floor(x0 / cell));
    const j0 = Math.max(0, Math.floor(y0 / cell));
    const i1 = Math.min(Math.floor(worldW / cell), Math.floor(x1 / cell));
    const j1 = Math.min(Math.floor(worldH / cell), Math.floor(y1 / cell));
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > 400) return;
    const s = 3.6 * px;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const fx = (i + 0.15 + 0.7 * h(id, i * 977 + j, 1)) * cell;
        const fy = (j + 0.15 + 0.7 * h(id, i * 977 + j, 2)) * cell;
        if (fx > worldW || fy > worldH) continue;
        flake(ctx, fx, fy, s);
      }
    }
    this.strokeFlakes(ctx, px, A);
  }

  private strokeFlakes(ctx: CanvasRenderingContext2D, px: number, A: number): void {
    ctx.lineCap = 'round';
    ctx.globalAlpha = A * 0.45;
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = 2.6 * px;
    ctx.stroke();
    ctx.globalAlpha = A * 0.95;
    ctx.strokeStyle = '#e3edf3';
    ctx.lineWidth = 1.1 * px;
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  /**
   * Labels of local disasters (screen space, CSS px): above the top of the mark, or, when that is above the
   * map area (zoomed in inside a disaster), just inside the top of the map area where it crosses the mark.
   * A fresh meteor impact also gets its casualty count over the crater. `view` is the visible world
   * rectangle, `top` the first free CSS px row of the map area. `reserve` records each label box so agent
   * labels keep clear of it; when it returns false (the box is taken) the label moves up a row, so labels
   * of nearby disasters do not print over each other.
   */
  drawLabels(
    ctx: CanvasRenderingContext2D,
    time: number,
    toSX: (x: number) => number,
    toSY: (y: number) => number,
    zoom: number,
    viewW: number,
    viewH: number,
    view?: { x0: number; y0: number; x1: number; y1: number },
    worldW = Infinity,
    worldH = Infinity,
    top = 0,
    reserve?: (x0: number, y0: number, x1: number, y1: number) => boolean | void,
  ): void {
    if (!this.tracked.size || zoom < 0.3) return;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineJoin = 'round';
    const calm = reducedMotion();
    // casualty counts first, so the names make room for them
    for (const t of this.tracked.values()) {
      const d = t.d;
      if (!(t.fresh && d.kind === 'meteor' && d.radius > 0 && d.killed !== undefined)) continue;
      const age = time - t.firstSeen;
      const A = age < CASUALTY_MS ? 1 : 1 - (age - CASUALTY_MS) / CASUALTY_FADE;
      if (A <= 0.02) continue;
      const sx = toSX(d.x);
      // over the crater, clear of the camp name a strike on a camp would put just below it
      const sy = toSY(d.y) - 22 - (calm ? 0 : 12 * Math.min(1, age / 700));
      if (sx < -100 || sx > viewW + 100 || sy < top || sy > viewH + 40) continue;
      const killed = count(d.killed);
      const injured = count(d.injured);
      const big = killed > 0 ? `${killed} killed` : 'No one killed';
      const small = injured > 0 ? `${injured} injured` : '';
      ctx.globalAlpha = Math.min(1, A);
      ctx.font = `700 17px ${FONT}`;
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = 4.5;
      ctx.strokeText(big, sx, sy);
      ctx.fillStyle = killed > 0 ? IMPACT.toll : PAL.text;
      ctx.fillText(big, sx, sy);
      let w = ctx.measureText(big).width / 2 + 3;
      if (small) {
        ctx.font = `500 12px ${FONT}`;
        ctx.lineWidth = 3.2;
        ctx.strokeText(small, sx, sy + 16);
        ctx.fillStyle = PAL.text;
        ctx.fillText(small, sx, sy + 16);
        w = Math.max(w, ctx.measureText(small).width / 2 + 3);
      }
      if (reserve) reserve(sx - w, sy - 20, sx + w, sy + (small ? 17 : 1));
    }
    ctx.font = `500 12px ${FONT}`;
    // inside labels go below the controls at the top of the map and below any whole-map notes
    let notes = 0;
    for (const t of this.tracked.values()) if (!(t.d.radius > 0) && this.labelAlpha(t, time) >= 0.05) notes++;
    const inside = top + 62 + 32 * notes;
    for (const t of this.tracked.values()) {
      const d = t.d;
      const R = d.radius;
      if (!(R > 0)) continue;
      const A = this.labelAlpha(t, time);
      if (A < 0.05) continue;
      const text = disasterText(d, t.endedAt >= 0);
      // the top of the mark inside the world
      let sx = toSX(Math.max(0, Math.min(worldW, d.x)));
      let sy = toSY(Math.max(0, d.y - R)) - 5;
      if (sy < top + 14) {
        // the top is above the map area: write the label inside the mark, at the top of the map area
        if (!view) continue;
        sy = inside;
        const wy = view.y0 + (sy - 14) / zoom;
        const dy = wy - d.y;
        if (Math.abs(dy) >= R || wy < 0 || wy > worldH) continue;
        const half = (ctx.measureText(text).width / 2 + 10) / zoom;
        const hw = Math.sqrt(R * R - dy * dy);
        const lo = Math.max(d.x - hw + half, view.x0 + half + 8 / zoom, half);
        const hi = Math.min(d.x + hw - half, view.x1 - half - 8 / zoom, worldW - half);
        if (lo > hi) continue;
        sx = toSX(Math.max(lo, Math.min(hi, d.x)));
      } else {
        if (sx < -80 || sx > viewW + 80 || sy > viewH + 40) continue;
        // keep the label on the canvas, still above the mark
        const half = ctx.measureText(text).width / 2 + 4;
        const lo = Math.max(half, toSX(d.x - R));
        const hi = Math.min(viewW - half, toSX(d.x + R));
        if (lo <= hi) sx = Math.max(lo, Math.min(hi, sx));
      }
      const w = ctx.measureText(text).width / 2 + 3;
      if (reserve) {
        // move up a row while the place is taken (another disaster's label); give up after a few rows
        let k = 0;
        while (k < 4 && reserve(sx - w, sy - 16, sx + w, sy + 1) === false) {
          sy -= 17;
          k++;
        }
        if (k === 4) continue;
      }
      ctx.globalAlpha = Math.min(1, A * 1.2);
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = 3.2;
      ctx.strokeText(text, sx, sy);
      ctx.fillStyle = PAL.text;
      ctx.fillText(text, sx, sy);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /** Notes for whole-map disasters, at the top centre of the map (screen space, CSS px). */
  drawScreen(ctx: CanvasRenderingContext2D, time: number, viewW: number, viewH: number, insets: { top: number; right: number; bottom: number; left: number }): void {
    if (!this.tracked.size) return;
    let y = insets.top + 48;
    const cx = (insets.left + viewW - insets.right) / 2;
    ctx.font = `500 12px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (const t of this.tracked.values()) {
      const d = t.d;
      if (d.radius > 0) continue;
      const A = this.labelAlpha(t, time);
      if (A < 0.05) continue;
      if (y > viewH * 0.4) break;
      const text = disasterText(d, t.endedAt >= 0, true);
      const w = ctx.measureText(text).width + 34;
      const x = Math.round(cx - w / 2) + 0.5;
      ctx.globalAlpha = Math.min(1, A * 1.3);
      flatPanel(ctx, x, y + 0.5, w, 26);
      ctx.fillStyle = DISASTER_COLOR[d.kind] ?? PAL.ochre;
      ctx.fillRect(x + 11, y + 9.5, 8, 8);
      ctx.fillStyle = PAL.text;
      ctx.fillText(text, x + 25, y + 14);
      y += 32;
    }
    ctx.globalAlpha = 1;
    ctx.textBaseline = 'alphabetic';
  }

  /** Disasters on the map with their current alpha (for the minimap). */
  forEach(cb: (d: Disaster, alpha: number) => void, time: number): void {
    for (const t of this.tracked.values()) cb(t.d, this.alphaOf(t, time));
  }
}

/** Six-armed flake: three lines through the centre. */
function flake(ctx: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  for (let k = 0; k < 3; k++) {
    const a = (k * Math.PI) / 3 + Math.PI / 2;
    const c = Math.cos(a) * s;
    const sn = Math.sin(a) * s;
    ctx.moveTo(x - c, y - sn);
    ctx.lineTo(x + c, y + sn);
  }
}
