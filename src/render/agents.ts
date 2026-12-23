// OWNER: map agents engineer.
/**
 * Batched agent drawing. Visible agents are counting-sorted into colour buckets (one per tribe,
 * then hue buckets for agents without a tribe), so at far zoom the whole population costs two
 * fills per bucket: an outline disc and the body. From DETAIL_ZOOM on, every agent gets its
 * own outline (so a crowd stays a pile of distinct bodies) and a few marks: a small snout in the
 * outline colour, a bundle behind it while carrying food and a thin health arc while clearly hurt.
 * The sick have a bright cross on the body at every zoom.
 * From EYE_ZOOM on two plain eyes look where it is heading; asleep, they are closed. The screen
 * pass adds an action glyph and outlined labels placed where they do not collide.
 * No glows, gradients or additive blending.
 */
import type { Simulation } from '../sim/simulation';
import type { ActionKind, Agent } from '../sim/types';
import { HUE_BUCKETS, MARKER_FILL, PAL, bucketPalette, hueBucket, tribeColor, tribeOutline } from './colors';
import { GENE_RAMP, GENE_RAMP_LINE, GENE_STEPS, geneStep } from './geneLayer';
import { Motion } from './motion';

const TAU = Math.PI * 2;
const NO_DASH: number[] = [];
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** CSS px per world unit from which agents get detail marks, action glyphs and labels. */
export const DETAIL_ZOOM = 2.5;
/** CSS px per world unit from which agents have eyes. */
export const EYE_ZOOM = 4;
/** CSS px per world unit from which names are written (while fewer than LABEL_MAX_AGENTS are on screen). */
export const NAME_ZOOM = 3.5;
/** CSS px per world unit from which the action is written under each name (names then show in any crowd). */
export const ACTION_LABEL_ZOOM = 6;
/** Names are written while fewer agents than this are on screen (and always from ACTION_LABEL_ZOOM on). */
export const LABEL_MAX_AGENTS = 120;
const MAX_LABELS = 160;
/** Names written in a crowd besides those of the selected creature and the favorites; more when fewer creatures are on screen. */
const FEW_NAMES = 8;
/** Smallest drawn body radius (CSS px): the whole-map view keeps every creature a visible dot. */
export const MIN_DOT_PX = 2.4;
/** Outline of a small dot (CSS px). */
export const DOT_LINE_PX = 1.1;

/** How small the whole island is on screen: 0 from the size it has on a computer (0.4 px per world unit), 1 on an upright phone (0.24). */
export function smallMap(zoom: number): number {
  return Math.min(1, Math.max(0, (0.4 - zoom) / 0.16));
}

/** Health fraction below which an agent gets a health arc at close zoom. */
const HURT = 0.75;

/** Color of the cross on the sick: a strong yellow-green, with a dark rim that sets it off from yellow and green tribes. */
export const SICK_COLOR = '#eaff3b';
/** Least width of that rim (CSS px). */
export const SICK_EDGE_PX = 2.4;

/** What an agent is doing, in two or three plain words (map labels, and the box "Following Kal: storing food"). */
export const ACTION_TEXT: Record<ActionKind, string> = {
  idle: 'Idling',
  wander: 'Wandering',
  explore: 'Exploring',
  forage: 'Looking for food',
  eat: 'Eating',
  rest: 'Resting',
  flee: 'Fleeing',
  attack: 'Fighting',
  share: 'Sharing food',
  mate: 'Courting',
  socialize: 'Socializing',
  gohome: 'Going home',
  deposit: 'Storing food',
  withdraw: 'Taking food',
};

/** Action label, naming the journey while an agent walks on a raid or a migration. */
export function actionText(a: Agent): string {
  const t = a.trek;
  if (t && (a.action === 'wander' || a.action === 'explore' || a.action === 'forage' || a.action === 'gohome' || a.action === 'idle')) {
    return t.kind === 'raid' ? (t.tribe === a.tribeId ? 'Back from a raid' : 'On a raid') : 'Migrating';
  }
  return ACTION_TEXT[a.action] ?? a.action;
}

/** Body radius in world units: 3 × size × growth (growth 0.5 → 1 by age/maturity). */
export function agentRadius(a: Agent): number {
  const t = a.traits;
  const mat = t && t.maturityAge > 0 ? t.maturityAge : 600;
  const growth = Math.min(1, 0.5 + 0.5 * (a.age / mat));
  const size = t && t.size > 0 ? t.size : 1;
  return 3 * size * (growth > 0.5 ? growth : 0.5);
}

export function tribeHueOf(sim: Simulation, tribeId: number): number {
  const t = sim.getTribe(tribeId);
  return t ? t.hue : (tribeId * 137.508) % 360;
}

/** How agents are coloured: by tribe (agents without a tribe by their hue gene, paler), or all by the hue gene. */
export type AgentColorMode = 'tribe' | 'genes';

export class AgentPainter {
  /** Indices (into sim.state.agents) of visible agents, and their radii (world units). */
  vis = new Int32Array(1024);
  /** Id of each visible agent, for picking after the list of agents has changed. */
  private ids = new Int32Array(1024);
  rad = new Float32Array(1024);
  /** Drawn place (world units) and heading of each visible agent, between two ticks (see motion.ts): never use a.x, a.y to draw. */
  xs = new Float64Array(1024);
  ys = new Float64Array(1024);
  hs = new Float64Array(1024);
  visN = 0;
  /** Smallest drawn radius and the outline of a dot (CSS px), see sizeDots. */
  minDot = MIN_DOT_PX;
  dotLine = DOT_LINE_PX;
  /** Visible agents inside the viewport itself (`vis` also holds a margin around it). */
  onScreen = 0;
  /** Labels written last frame. */
  labelsDrawn = 0;
  private bucketOf = new Int16Array(1024);
  private order = new Int32Array(1024);
  private counts = new Int32Array(HUE_BUCKETS + 64);
  private pos = new Int32Array(HUE_BUCKETS + 64);
  private nb = 0;
  private fills: string[] = [];
  private lines: string[] = [];
  private slot = new Map<number, number>();
  private readonly lonerFill = bucketPalette(0.2, 0.68);
  private readonly lonerLine = bucketPalette(0.12, 0.06);
  private readonly geneLine = bucketPalette(0.4, 0.06);
  // label layout (reused)
  private boxes: number[] = [];
  private lx: number[] = [];
  private ly: number[] = [];
  private lname: string[] = [];
  private lact: (string | null)[] = [];
  private widths = new Map<string, number>();

  constructor(private readonly motion = new Motion()) {}

  /**
   * Choose the size of dots. Many creatures on a small map would run together into one blob with a thick edge,
   * so there both the dot and its outline get smaller, with the number of creatures. Under the density layer
   * dots are small anyway, or they would hide it.
   */
  sizeDots(zoom: number, population: number, density: boolean): void {
    const tight = smallMap(zoom) * Math.min(1, Math.max(0, (population - 100) / 500));
    this.minDot = Math.min(density ? 1.2 : MIN_DOT_PX, MIN_DOT_PX - 1.05 * tight);
    this.dotLine = Math.min(density ? 0.6 : DOT_LINE_PX, DOT_LINE_PX - 0.75 * tight);
  }

  /** Take a part of the screen that lies under something else (a control, a legend), whatever is there already. */
  block(x0: number, y0: number, x1: number, y1: number): void {
    this.boxes.push(x0, y0, x1, y1);
  }

  /** Start a frame of labels: forget the boxes taken last frame. */
  beginLabels(): void {
    this.boxes.length = 0;
    this.labelsDrawn = 0;
  }

  /** True if a label box (CSS px) is free; then it is taken. */
  reserve(x0: number, y0: number, x1: number, y1: number): boolean {
    if (overlaps(this.boxes, x0, y0, x1, y1)) return false;
    this.boxes.push(x0, y0, x1, y1);
    return true;
  }

  private ensure(n: number): void {
    if (this.vis.length >= n) return;
    const m = Math.max(n, this.vis.length * 2);
    this.vis = new Int32Array(m);
    this.ids = new Int32Array(m);
    this.rad = new Float32Array(m);
    this.xs = new Float64Array(m);
    this.ys = new Float64Array(m);
    this.hs = new Float64Array(m);
    this.bucketOf = new Int16Array(m);
    this.order = new Int32Array(m);
  }

  /**
   * Cull and bucket the agents inside the world rectangle (x0,y0)-(x1,y1), which includes a margin of
   * `margin` world units around the viewport.
   */
  collect(sim: Simulation, zoom: number, x0: number, y0: number, x1: number, y1: number, margin = 0, colorBy: AgentColorMode = 'tribe'): void {
    const agents = sim.state.agents;
    this.ensure(agents.length);
    // buckets: one per tribe (colour by tribe), then HUE_BUCKETS gene-hue buckets
    const slot = this.slot;
    slot.clear();
    const fills = this.fills;
    const lines = this.lines;
    let nb = 0;
    const genes = colorBy === 'genes';
    if (!genes) {
      for (const t of sim.state.tribes) {
        if (slot.has(t.id)) continue;
        slot.set(t.id, nb);
        fills[nb] = tribeColor(t.hue);
        lines[nb] = tribeOutline(t.hue);
        nb++;
      }
    }
    const base = nb;
    const pf = genes ? MARKER_FILL : this.lonerFill;
    const pl = genes ? this.geneLine : this.lonerLine;
    for (let i = 0; i < HUE_BUCKETS; i++) {
      fills[nb] = pf[i];
      lines[nb] = pl[i];
      nb++;
    }
    this.nb = nb;
    if (this.counts.length < nb + 1) {
      this.counts = new Int32Array(nb + 33);
      this.pos = new Int32Array(nb + 33);
    }
    const counts = this.counts;
    counts.fill(0);
    const minR = this.minDot / zoom;
    const at = this.motion.sync(sim);
    const ix0 = x0 + margin;
    const iy0 = y0 + margin;
    const ix1 = x1 - margin;
    const iy1 = y1 - margin;
    let n = 0;
    let on = 0;
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      if (!a.alive) continue;
      const x = at.xs[i];
      const y = at.ys[i];
      if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      if (x >= ix0 && x <= ix1 && y >= iy0 && y <= iy1) on++;
      let r = agentRadius(a);
      if (r < minR) r = minR;
      this.vis[n] = i;
      this.ids[n] = a.id;
      this.rad[n] = r;
      this.xs[n] = x;
      this.ys[n] = y;
      this.hs[n] = at.hs[i];
      let b = -1;
      if (!genes && a.tribeId >= 0) {
        const s = slot.get(a.tribeId);
        if (s !== undefined) b = s;
      }
      if (b < 0) b = base + hueBucket(a.traits ? a.traits.hue : 0);
      this.bucketOf[n] = b;
      counts[b + 1]++;
      n++;
    }
    this.visN = n;
    this.onScreen = on;
    for (let b = 0; b < nb; b++) counts[b + 1] += counts[b];
    const pos = this.pos;
    pos.set(counts);
    for (let k = 0; k < n; k++) this.order[pos[this.bucketOf[k]]++] = k;
  }

  /**
   * Like collect, for the "Colour by gene" layer: one bucket per colour step of gene `gene` on the scale
   * [lo, hi] (see geneLayer.ts), whatever the tribe. The draw passes are the same.
   */
  collectGene(sim: Simulation, zoom: number, x0: number, y0: number, x1: number, y1: number, margin: number, gene: number, lo: number, hi: number): void {
    const agents = sim.state.agents;
    this.ensure(agents.length);
    const nb = GENE_STEPS;
    for (let i = 0; i < nb; i++) {
      this.fills[i] = GENE_RAMP[i];
      this.lines[i] = GENE_RAMP_LINE[i];
    }
    this.nb = nb;
    if (this.counts.length < nb + 1) {
      this.counts = new Int32Array(nb + 33);
      this.pos = new Int32Array(nb + 33);
    }
    const counts = this.counts;
    counts.fill(0);
    const minR = this.minDot / zoom;
    const at = this.motion.sync(sim);
    let n = 0;
    let on = 0;
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      if (!a.alive) continue;
      const x = at.xs[i];
      const y = at.ys[i];
      if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      if (x >= x0 + margin && x <= x1 - margin && y >= y0 + margin && y <= y1 - margin) on++;
      const r = agentRadius(a);
      this.vis[n] = i;
      this.ids[n] = a.id;
      this.rad[n] = r < minR ? minR : r;
      this.xs[n] = x;
      this.ys[n] = y;
      this.hs[n] = at.hs[i];
      const b = geneStep(a.genes ? a.genes[gene] : 0.5, lo, hi);
      this.bucketOf[n] = b;
      counts[b + 1]++;
      n++;
    }
    this.visN = n;
    this.onScreen = on;
    for (let b = 0; b < nb; b++) counts[b + 1] += counts[b];
    const pos = this.pos;
    pos.set(counts);
    for (let k = 0; k < n; k++) this.order[pos[this.bucketOf[k]]++] = k;
  }

  /** Place of an agent in the drawing order of the last frame (the higher, the more on top), -1 when it was not drawn. */
  drawnAt(id: number): number {
    for (let j = this.visN - 1; j >= 0; j--) if (this.ids[this.order[j]] === id) return j;
    return -1;
  }

  /** World-space pass (ctx in world units). */
  draw(ctx: CanvasRenderingContext2D, sim: Simulation, zoom: number): void {
    const n = this.visN;
    if (!n) return;
    const agents = sim.state.agents;
    const { vis, rad, xs, ys, hs, order, counts } = this;
    const px = 1 / zoom;
    const detail = zoom >= DETAIL_ZOOM;
    ctx.globalAlpha = 1;
    ctx.setLineDash(NO_DASH);

    if (!detail) {
      // far and mid zoom: per bucket, an outline disc then the body
      const ow = this.dotLine * px;
      for (let b = 0; b < this.nb; b++) {
        const s = counts[b];
        const e = counts[b + 1];
        if (e <= s) continue;
        ctx.fillStyle = this.lines[b];
        ctx.beginPath();
        for (let j = s; j < e; j++) {
          const k = order[j];
          const r = rad[k] + Math.max(ow, rad[k] * 0.12);
          ctx.moveTo(xs[k] + r, ys[k]);
          ctx.arc(xs[k], ys[k], r, 0, TAU);
        }
        ctx.fill();
        ctx.fillStyle = this.fills[b];
        ctx.beginPath();
        for (let j = s; j < e; j++) {
          const k = order[j];
          const r = rad[k];
          ctx.moveTo(xs[k] + r, ys[k]);
          ctx.arc(xs[k], ys[k], r, 0, TAU);
        }
        ctx.fill();
      }
      // the crosses of the sick on top of all dots, larger than the smallest ones
      const k0 = 1 - 0.3 * smallMap(zoom);
      for (let k = 0; k < n; k++) if (agents[vis[k]].infection > 0) drawCross(ctx, xs[k], ys[k], rad[k], px * k0);
    } else {
      this.drawLoads(ctx, agents, px);
      const eyes = zoom >= EYE_ZOOM;
      for (let b = 0; b < this.nb; b++) {
        const s = counts[b];
        const e = counts[b + 1];
        if (e <= s) continue;
        // One creature after the other, so that overlapping ones stay distinct, with two fills each: the
        // outline with the snout (and the eyes of the one before, which have the same colour), then the body.
        const fill = this.fills[b];
        const line = this.lines[b];
        ctx.beginPath();
        for (let j = s; j < e; j++) {
          const k = order[j];
          const x = xs[k];
          const y = ys[k];
          const r = rad[k];
          const half = Math.min(px, Math.max(0.6 * px, r * 0.08));
          const c = Math.cos(hs[k]);
          const sn = Math.sin(hs[k]);
          const w = r * 0.34;
          ctx.moveTo(x + c * r * 1.38, y + sn * r * 1.38);
          ctx.lineTo(x + c * r * 0.7 - sn * w, y + sn * r * 0.7 + c * w);
          ctx.lineTo(x + c * r * 0.7 + sn * w, y + sn * r * 0.7 - c * w);
          ctx.closePath();
          ctx.moveTo(x + r + half, y);
          ctx.arc(x, y, r + half, 0, TAU);
          ctx.fillStyle = line;
          ctx.fill();
          ctx.beginPath();
          ctx.arc(x, y, r - half, 0, TAU);
          ctx.fillStyle = fill;
          ctx.fill();
          if (agents[vis[k]].infection > 0) {
            // on its body, before the next one covers it, and set back from the eyes
            const back = eyes ? r * 0.34 : 0;
            drawCross(ctx, x - c * back, y - sn * back, r, px);
          }
          ctx.beginPath();
          if (eyes) addEyes(ctx, x, y, c, sn, r, px, agents[vis[k]].action === 'rest');
        }
        ctx.fillStyle = line;
        ctx.fill();
      }
      // health arcs while clearly hurt: dark track, then the remaining health (light, ochre below half, rust below a quarter)
      this.healthArcs(ctx, agents, zoom);
    }

  }

  /**
   * Carried food: a small bundle at the creature's back, outside its body (so it never reads as an eye),
   * bigger with a bigger load. Drawn before the bodies: it peeks out from behind them.
   */
  private drawLoads(ctx: CanvasRenderingContext2D, agents: Agent[], px: number): void {
    const { vis, rad, xs, ys, hs } = this;
    let any = false;
    ctx.beginPath();
    for (let k = 0; k < this.visN; k++) {
      const load = agents[vis[k]].carried;
      if (!(load > 0.5)) continue;
      any = true;
      const r = rad[k];
      const cr = Math.max(1.8 * px, r * (0.24 + 0.14 * Math.min(1, load / 10)));
      const d = r + cr * 0.5;
      const cx = xs[k] - Math.cos(hs[k]) * d;
      const cy = ys[k] - Math.sin(hs[k]) * d;
      ctx.moveTo(cx + cr, cy);
      ctx.arc(cx, cy, cr, 0, TAU);
    }
    if (!any) return;
    ctx.fillStyle = PAL.ochre;
    ctx.fill();
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = 1.2 * px;
    ctx.stroke();
  }

  private healthArcs(ctx: CanvasRenderingContext2D, agents: Agent[], zoom: number): void {
    const px = 1 / zoom;
    const n = this.visN;
    const { vis, rad, xs, ys } = this;
    let any = false;
    ctx.beginPath();
    for (let k = 0; k < n; k++) {
      const a = agents[vis[k]];
      const mh = a.traits?.maxHealth || 100;
      if (!(a.health < mh * HURT)) continue;
      any = true;
      const r = rad[k] * 1.08 + 2.2 * px;
      ctx.moveTo(xs[k] + r, ys[k]);
      ctx.arc(xs[k], ys[k], r, 0, TAU);
    }
    if (!any) return;
    ctx.lineCap = 'butt';
    ctx.strokeStyle = 'rgba(19,18,16,0.5)';
    ctx.lineWidth = 2.4 * px;
    ctx.stroke();
    ctx.lineWidth = 1.4 * px;
    for (let level = 0; level < 3; level++) {
      ctx.beginPath();
      let drew = false;
      for (let k = 0; k < n; k++) {
        const a = agents[vis[k]];
        const mh = a.traits?.maxHealth || 100;
        const f = a.health / mh;
        if (!(f < HURT)) continue;
        const lv = f >= 0.5 ? 0 : f >= 0.25 ? 1 : 2;
        if (lv !== level) continue;
        const fr = f > 0 ? f : 0;
        if (fr <= 0.01) continue;
        drew = true;
        const r = rad[k] * 1.08 + 2.2 * px;
        const a0 = -Math.PI / 2;
        ctx.moveTo(xs[k] + Math.cos(a0) * r, ys[k] + Math.sin(a0) * r);
        ctx.arc(xs[k], ys[k], r, a0, a0 + fr * TAU);
      }
      if (!drew) continue;
      ctx.strokeStyle = level === 0 ? PAL.text : level === 1 ? PAL.ochre : PAL.rust;
      ctx.stroke();
    }
  }

  /**
   * Screen-space pass (ctx in CSS px; camX/camY/zoom/vw/vh describe the camera): action glyphs and labels
   * at close zoom, in the places left free (see beginLabels, reserve, drawSelectedName). `showLabels` false
   * writes no names, `restMarks` false draws no moon by those who sleep. No name covers `huts` (boxes in CSS px).
   */
  drawScreen(
    ctx: CanvasRenderingContext2D,
    sim: Simulation,
    zoom: number,
    camX: number,
    camY: number,
    vw: number,
    vh: number,
    showLabels: boolean,
    selId: number,
    restMarks = true,
    huts: readonly number[] = [],
  ): void {
    const agents = sim.state.agents;
    const hx = vw / 2;
    const hy = vh / 2;
    const boxes = this.boxes;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash(NO_DASH);
    ctx.globalAlpha = 1;
    const n = this.visN;
    if (!n || zoom < DETAIL_ZOOM) return;
    if (n < 700) this.drawGlyphs(ctx, agents, zoom, camX, camY, vw, vh, restMarks);
    const names = showLabels && ((zoom >= NAME_ZOOM && this.onScreen < LABEL_MAX_AGENTS) || zoom >= ACTION_LABEL_ZOOM);
    if (!names) return;
    const withAction = zoom >= ACTION_LABEL_ZOOM;
    ctx.font = `500 11px ${FONT}`;
    const lx = this.lx;
    const ly = this.ly;
    const lname = this.lname;
    const lact = this.lact;
    for (const v of huts) boxes.push(v);
    const stars = sim.state.favorites ?? [];
    let m = 0;
    // favorites first, then the others where a name covers nobody: everyone in the open, a few in a crowd
    let few = Math.max(FEW_NAMES, 4 * FEW_NAMES - n);
    for (let i = 0; i < 2 * n && m < MAX_LABELS && few > 0; i++) {
      const k = i % n;
      const a = agents[this.vis[k]];
      if (a.id === selId || stars.includes(a.id) !== i < n) continue;
      const sx = (this.xs[k] - camX) * zoom + hx;
      const sy = (this.ys[k] - camY) * zoom + hy;
      if (sx < -40 || sx > vw + 40 || sy < -20 || sy > vh + 20) continue;
      const name = a.name || `Creature ${a.id}`;
      let w = this.widths.get(name);
      if (w === undefined) {
        w = ctx.measureText(name).width;
        if (this.widths.size > 3000) this.widths.clear();
        this.widths.set(name, w);
      }
      const act = withAction ? actionText(a) : null;
      const ty = sy + this.rad[k] * zoom + 4;
      const half = Math.max(w, act ? act.length * 5.6 : 0) / 2 + 2;
      const bx0 = sx - half;
      const bx1 = sx + half;
      const by0 = ty - 1;
      const by1 = ty + (act ? 27 : 14);
      if (overlaps(boxes, bx0, by0, bx1, by1) || (i >= n && this.coversOther(k, zoom, hx - camX * zoom, hy - camY * zoom, bx0, by0, bx1, by1))) continue;
      boxes.push(bx0, by0, bx1, by1);
      if (i >= n) few--;
      lx[m] = sx;
      ly[m] = ty;
      lname[m] = name;
      lact[m] = act;
      m++;
    }
    this.labelsDrawn += m;
    if (!m) return;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = 3;
    for (let i = 0; i < m; i++) ctx.strokeText(lname[i], lx[i], ly[i]);
    ctx.fillStyle = PAL.text;
    for (let i = 0; i < m; i++) ctx.fillText(lname[i], lx[i], ly[i]);
    if (withAction) {
      ctx.font = `400 11px ${FONT}`;
      for (let i = 0; i < m; i++) if (lact[i]) ctx.strokeText(lact[i]!, lx[i], ly[i] + 13);
      ctx.fillStyle = '#cbc4b4';
      for (let i = 0; i < m; i++) if (lact[i]) ctx.fillText(lact[i]!, lx[i], ly[i] + 13);
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /**
   * Name (and from zoom 1.4 the action) of the selected agent, at every zoom while names are on (screen
   * space). Call it before the other labels: its place is taken first.
   */
  drawSelectedName(ctx: CanvasRenderingContext2D, sim: Simulation, zoom: number, camX: number, camY: number, vw: number, vh: number, showLabels: boolean, selId: number): void {
    const sel = selId >= 0 && showLabels ? sim.getAgent(selId) : undefined;
    if (!sel) return;
    const at = this.motion.sync(sim);
    const sx = (at.x(sel) - camX) * zoom + vw / 2;
    const sy = (at.y(sel) - camY) * zoom + vh / 2;
    if (sx < -80 || sx > vw + 80 || sy < -40 || sy > vh + 40) return;
    const rs = Math.max(MIN_DOT_PX, agentRadius(sel) * zoom);
    ctx.lineJoin = 'round';
    ctx.globalAlpha = 1;
    this.drawSelectedLabel(ctx, sel, sx, sy + rs * 1.1 + 8, zoom >= 1.4);
  }

  private drawSelectedLabel(ctx: CanvasRenderingContext2D, a: Agent, sx: number, ty: number, withAction: boolean): void {
    const name = a.name || `Creature ${a.id}`;
    const act = withAction ? actionText(a) : null;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = `600 12px ${FONT}`;
    const w = ctx.measureText(name).width;
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = 3.2;
    ctx.strokeText(name, sx, ty);
    ctx.fillStyle = PAL.text;
    ctx.fillText(name, sx, ty);
    let h = 15;
    if (act) {
      ctx.font = `400 11px ${FONT}`;
      ctx.strokeText(act, sx, ty + 14);
      ctx.fillStyle = '#d9d2c3';
      ctx.fillText(act, sx, ty + 14);
      h += 13;
    }
    const half = Math.max(w, act ? act.length * 5.6 : 0) / 2 + 2;
    this.boxes.push(sx - half, ty - 1, sx + half, ty + h);
    this.labelsDrawn++;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  /**
   * While `place` runs, the `huts` (boxes in CSS px) and these creatures are taken, each with its star or ring and the
   * name under it: a sign may not cover them. Afterwards they are free again, for names and marks (see drawScreen).
   */
  around(sim: Simulation, ids: readonly number[], huts: readonly number[], zoom: number, toSX: (x: number) => number, toSY: (y: number) => number, place: () => void): void {
    const at = this.motion.sync(sim);
    const from = this.boxes.length;
    for (const v of huts) this.boxes.push(v);
    for (const id of ids) {
      const a = sim.getAgent(id);
      if (!a) continue;
      const x = toSX(at.x(a));
      const y = toSY(at.y(a));
      const r = Math.max(MIN_DOT_PX, agentRadius(a) * zoom) + 7;
      this.boxes.push(x - r * 0.72 - 11, y - r * 0.72 - 11, x + r, y + r);
      if (zoom < NAME_ZOOM) continue;
      const act = zoom >= ACTION_LABEL_ZOOM;
      const half = Math.max((a.name.length || 14) * 6.5, act ? 90 : 0) / 2 + 2;
      this.boxes.push(x - half, y + r - 4, x + half, y + r + (act ? 26 : 13));
    }
    const taken = this.boxes.length - from;
    place();
    this.boxes.splice(from, taken);
  }

  /** Whether a box on screen lies over the body of a creature other than the `k`th on screen; `ox`, `oy`: where the corner of the world is. */
  private coversOther(k: number, zoom: number, ox: number, oy: number, x0: number, y0: number, x1: number, y1: number): boolean {
    for (let j = 0; j < this.visN; j++) {
      if (j === k) continue;
      const x = this.xs[j] * zoom + ox;
      const y = this.ys[j] * zoom + oy;
      const r = this.rad[j] * zoom * 0.85; // a touch is fine
      const dx = Math.max(x0 - x, 0, x - x1);
      const dy = Math.max(y0 - y, 0, y - y1);
      if (dx * dx + dy * dy < r * r) return true;
    }
    return false;
  }

  /**
   * Small vector glyphs for eating, resting (with `restMarks`), attacking, fleeing and courting, batched per kind.
   */
  private drawGlyphs(ctx: CanvasRenderingContext2D, agents: Agent[], zoom: number, camX: number, camY: number, vw: number, vh: number, restMarks: boolean): void {
    const hx = vw / 2;
    const hy = vh / 2;
    let eat: Path2D | null = null;
    let rest: Path2D | null = null;
    let fight: Path2D | null = null;
    let flee: Path2D | null = null;
    let mate: Path2D | null = null;
    for (let k = 0; k < this.visN; k++) {
      const a = agents[this.vis[k]];
      const act = a.action;
      if (act !== 'eat' && act !== 'attack' && act !== 'flee' && act !== 'mate' && !(act === 'rest' && restMarks)) continue;
      const sx = (this.xs[k] - camX) * zoom + hx;
      const sy = (this.ys[k] - camY) * zoom + hy;
      if (sx < -20 || sx > vw + 20 || sy < -20 || sy > vh + 20) continue;
      const rs = this.rad[k] * zoom;
      // glyph half-size grows a little with the body, within 4.6 to 11 px
      const s = Math.min(11, Math.max(4.6, rs * 0.3));
      // up and to the right of the body; the lines of one that flees trail behind it
      const back = act === 'flee' ? rs + 3 + s * 0.6 : 0;
      const gx = back ? sx - Math.cos(this.hs[k]) * back : sx + rs * 0.74 + s * 0.9;
      const gy = back ? sy - Math.sin(this.hs[k]) * back : sy - rs * 0.74 - s * 0.9;
      const half = back ? Math.max(2.2, rs * 0.32) + s * 0.6 : s;
      if (overlaps(this.boxes, gx - half, gy - half, gx + half, gy + half)) continue; // names stay readable
      switch (act) {
        case 'eat': {
          const p = (eat ??= new Path2D());
          // a leaf with its midrib
          p.moveTo(gx - s * 0.8, gy + s * 0.6);
          p.quadraticCurveTo(gx - s * 0.7, gy - s * 0.7, gx + s * 0.8, gy - s * 0.6);
          p.quadraticCurveTo(gx + s * 0.7, gy + s * 0.7, gx - s * 0.8, gy + s * 0.6);
          p.lineTo(gx + s * 0.15, gy - s * 0.1);
          break;
        }
        case 'rest': {
          const p = (rest ??= new Path2D());
          // a crescent moon
          const R = s * 0.78;
          p.moveTo(gx + R * Math.cos(-1.15), gy + R * Math.sin(-1.15));
          p.arc(gx, gy, R, -1.15, 1.15, true);
          p.arc(gx + 0.75 * R, gy, 0.971 * R, 1.928, TAU - 1.928, false);
          p.closePath();
          break;
        }
        case 'attack': {
          const p = (fight ??= new Path2D());
          const q = s * 0.62;
          p.moveTo(gx - q, gy - q);
          p.lineTo(gx + q, gy + q);
          p.moveTo(gx + q, gy - q);
          p.lineTo(gx - q, gy + q);
          break;
        }
        case 'flee': {
          // speed lines trailing behind the body
          const p = (flee ??= new Path2D());
          const c = Math.cos(this.hs[k]);
          const sn = Math.sin(this.hs[k]);
          for (let i = -1; i <= 1; i += 2) {
            const off = i * Math.max(2.2, rs * 0.32);
            const bx = sx - c * (rs + 3) - sn * off;
            const by = sy - sn * (rs + 3) + c * off;
            const len = s * 1.2;
            p.moveTo(bx, by);
            p.lineTo(bx - c * len, by - sn * len);
          }
          break;
        }
        case 'mate': {
          const p = (mate ??= new Path2D());
          p.moveTo(gx, gy + s * 0.72);
          p.bezierCurveTo(gx - s * 1.15, gy - s * 0.05, gx - s * 0.55, gy - s * 0.95, gx, gy - s * 0.32);
          p.bezierCurveTo(gx + s * 0.55, gy - s * 0.95, gx + s * 1.15, gy - s * 0.05, gx, gy + s * 0.72);
          p.closePath();
          break;
        }
      }
    }
    if (!eat && !rest && !fight && !flee && !mate) return;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = 3.4;
    if (eat) ctx.stroke(eat);
    if (rest) ctx.stroke(rest);
    if (fight) ctx.stroke(fight);
    if (flee) ctx.stroke(flee);
    if (mate) ctx.stroke(mate);
    ctx.lineWidth = 1.5;
    if (eat) {
      ctx.strokeStyle = PAL.sage;
      ctx.stroke(eat);
    }
    if (rest) {
      ctx.strokeStyle = PAL.text;
      ctx.stroke(rest);
    }
    if (fight) {
      ctx.strokeStyle = PAL.rust;
      ctx.stroke(fight);
    }
    if (flee) {
      ctx.strokeStyle = PAL.text;
      ctx.stroke(flee);
    }
    if (mate) {
      ctx.strokeStyle = PAL.sand;
      ctx.stroke(mate);
    }
  }
}

/**
 * The upright cross of a sick creature of radius `r`, with its dark edge. A cross and not a ring: the selected one has a
 * ring, the dark tribes a light edge, and to weak eyes every rim is the same. The edge is as wide as that because a yellow
 * tribe is nearly as bright as the cross: there the dark around it tells the sick apart. One after the other, so that a
 * crowd stays many crosses and does not become one blot.
 */
function drawCross(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, px: number): void {
  const long = Math.max(r * 0.6, 4.5 * px);
  const half = Math.max(r * 0.22, 1.7 * px);
  const rim = Math.min(4 * px, Math.max(r * 0.16, SICK_EDGE_PX * px));
  ctx.fillStyle = PAL.ink;
  ctx.fillRect(x - long - rim, y - half - rim, 2 * (long + rim), 2 * (half + rim));
  ctx.fillRect(x - half - rim, y - long - rim, 2 * (half + rim), 2 * (long + rim));
  ctx.fillStyle = SICK_COLOR;
  ctx.fillRect(x - long, y - half, 2 * long, 2 * half);
  ctx.fillRect(x - half, y - long, 2 * half, 2 * long);
}

/**
 * Add a creature's eyes to the current path (its place, the cosine and sine of its heading, its radius):
 * two plain dots near the front, or two lashes while it sleeps. Wound like an arc from 0 to TAU, so that
 * shapes of one colour can share a fill.
 */
function addEyes(ctx: CanvasRenderingContext2D, x: number, y: number, c: number, sn: number, r: number, px: number, asleep: boolean): void {
  // straight ahead and to the side of the middle of the body, in radii
  const ahead = r * 0.53;
  const aside = r * 0.325;
  for (let side = -1; side <= 1; side += 2) {
    const ex = x + c * ahead - sn * aside * side;
    const ey = y + sn * ahead + c * aside * side;
    if (!asleep) {
      const er = Math.max(0.9 * px, r * 0.125);
      ctx.moveTo(ex + er, ey);
      ctx.arc(ex, ey, er, 0, TAU);
      continue;
    }
    // a thin crescent across the heading, bulging forward
    const w = r * 0.18;
    const out = r * 0.17;
    const back = out - 2 * Math.max(0.8 * px, r * 0.065);
    ctx.moveTo(ex + sn * w, ey - c * w);
    ctx.quadraticCurveTo(ex + c * out, ey + sn * out, ex - sn * w, ey + c * w);
    ctx.quadraticCurveTo(ex + c * back, ey + sn * back, ex + sn * w, ey - c * w);
  }
}

function overlaps(boxes: number[], x0: number, y0: number, x1: number, y1: number): boolean {
  for (let i = 0; i < boxes.length; i += 4) {
    if (x0 < boxes[i + 2] && x1 > boxes[i] && y0 < boxes[i + 3] && y1 > boxes[i + 1]) return true;
  }
  return false;
}
