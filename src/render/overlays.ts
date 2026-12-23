// OWNER: map ground engineer (terrainLayer.ts, camera.ts, minimap.ts, overlays.ts).
/**
 * Data overlays drawn over the ground, one value per tile, never blurred:
 *   food, fertility, climate  per-tile colour from flat ramps
 *   density, disease          agents counted per tile and spread over the neighbouring tiles
 *   territory                 the owning tribe's colour per tile plus crisp border lines
 * Values are grouped into the classes the legend shows (five steps; climate: two slower, two faster),
 * so every colour on the map is one of the legend's colours and smooth fields read as clear bands.
 * Every overlay is a 1 texel per tile image drawn without smoothing, so tiles stay sharp at any
 * zoom. Rebuilt at a low cadence (and only when the sim tick advanced); drawing is a single blit.
 */
import type { Simulation } from '../sim/simulation';
import { GENES, TERRAIN, type Tribe } from '../sim/types';
import { GENE_WORDS } from '../sim/words';
import type { TribeSpot } from './campLabels';
import { MARKER_FILL, makeRamp, type Ramp, drawTribeMark, tribeColor, tribeRgb } from './colors';
import { GENE_RAMP, MARKER_NAME, clip, isColorMarker } from './geneLayer';
import type { OverlayKind } from './renderer';

/** Width of the overlay legend panel (CSS px). */
export const LEGEND_WIDTH = 184;
/** Height of a legend of one line, for a small map (see OverlayLayer.line). */
export const LEGEND_LINE = 26;
/** Inner margin of the panel, height of a row of the territory legend, and the most rows it shows. */
const LEGEND_PAD = 10;
const ROW_H = 18;
const MAX_ROWS = 6;

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const LINE_STRONG = `600 12px ${FONT}`;
const LINE_PLAIN = `12px ${FONT}`;
const C_PANEL = '#1c1b18';
const C_BORDER = '#3e3b34';
const C_TEXT = '#e8e3d8';
const C_MUTED = '#aba596';

// Flat ramps (no neon). stops: [t, r, g, b, a]. In every one of them brighter means more, and the five steps
// of the legend differ clearly in lightness, so they can be told apart without colour.
const RAMP = {
  // bare dark earth to bright green
  food: makeRamp([
    [0.1, 62, 46, 36, 232],
    [0.3, 100, 82, 46, 232],
    [0.5, 122, 124, 58, 232],
    [0.7, 146, 168, 82, 232],
    [0.9, 198, 218, 136, 236],
  ]),
  // worn-out dark soil to fresh cool green
  fertility: makeRamp([
    [0.1, 56, 44, 40, 232],
    [0.3, 94, 76, 58, 232],
    [0.5, 116, 114, 78, 232],
    [0.7, 122, 154, 106, 232],
    [0.9, 154, 199, 132, 236],
  ]),
  // on the dimmed map: rust to pale yellow
  density: makeRamp([
    [0.1, 104, 50, 38, 225],
    [0.3, 156, 74, 42, 232],
    [0.5, 206, 112, 48, 236],
    [0.7, 236, 166, 70, 240],
    [0.9, 252, 226, 140, 245],
  ]),
  // on the dimmed map: dark olive to pale yellow-green
  disease: makeRamp([
    [0.1, 62, 70, 34, 225],
    [0.3, 98, 114, 42, 232],
    [0.5, 142, 160, 54, 236],
    [0.7, 194, 206, 88, 240],
    [0.9, 240, 246, 174, 245],
  ]),
  // dark orange where growth is held back, light blue where it is boosted: apart for every kind of colour
  // vision, and in lightness too (darker is slower, lighter is faster)
  climateDown: makeRamp([
    [0, 214, 128, 52, 0],
    [0.4, 214, 128, 52, 225],
    [0.8, 150, 60, 14, 235],
    [1, 134, 50, 10, 238],
  ]),
  climateUp: makeRamp([
    [0, 126, 178, 214, 0],
    [0.4, 126, 178, 214, 225],
    [0.8, 196, 230, 250, 235],
    [1, 210, 238, 252, 238],
  ]),
};

/** Ramp offsets (into a 256-entry RGBA table) of the legend's five classes: the colour at each class centre. */
const CLASS_OFS = [0, 1, 2, 3, 4].map((k) => Math.round(((k + 0.5) / 5) * 255) * 4);

/** Offset of the class that holds v (0..1): five equal classes, as in the legend. */
function classOfs(v: number): number {
  return CLASS_OFS[v >= 1 ? 4 : v > 0 ? Math.floor(v * 5) : 0];
}

/** Climate classes: mild and strong, the legend's inner and outer steps on each side of normal. */
const CLIMATE_MILD = Math.round(0.4 * 255) * 4;
const CLIMATE_STRONG = Math.round(0.8 * 255) * 4;

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

interface LegendSpec {
  title: string;
  /** The title in a legend of one line, before the two ends of the scale. */
  short?: string;
  ramp: Ramp | null;
  lo: string;
  hi: string;
  note?: string;
}

const LEGENDS: Record<Exclude<OverlayKind, 'none' | 'territory' | 'gene'>, LegendSpec> = {
  food: { title: 'Food', ramp: RAMP.food, lo: 'bare', hi: 'abundant' },
  fertility: { title: 'Soil fertility', short: 'Soil', ramp: RAMP.fertility, lo: 'degraded', hi: 'fertile' },
  density: { title: 'Population density', short: 'Density', ramp: RAMP.density, lo: 'empty', hi: 'crowded' },
  disease: { title: 'Disease', ramp: RAMP.disease, lo: 'healthy', hi: 'outbreak', note: 'A cross marks the sick' },
  climate: { title: 'Climate effect on regrowth', short: 'Plants grow', ramp: null, lo: 'slower', hi: 'faster' },
};

/** The scale of a layer: its title (and a short one), the words at both ends, and its colors from low to high. */
export interface LayerScale {
  title: string;
  short: string;
  lo: string;
  hi: string;
  colors: readonly string[];
}

/** The scale of the layer that is on, in the words and colors of its legend: for the map key, a small map and a picture (null: it has none). */
export function layerScale(kind: OverlayKind, gene: number): LayerScale | null {
  if (kind === 'none' || kind === 'territory' || (kind === 'gene' && isColorMarker(gene))) return null;
  if (kind === 'gene') {
    const { name, lo, hi } = GENE_WORDS[GENES[gene]];
    return { title: name, short: name, lo, hi, colors: GENE_RAMP };
  }
  const { title, short, lo, hi } = LEGENDS[kind];
  return { title, short: short ?? title, lo, hi, colors: legendSteps(kind).filter((c) => c !== null) };
}

/** A legend of one line, and where on it (px from its left end) each part begins. */
export interface LegendLine {
  w: number;
  words: { at: number; text: string; strong: boolean }[];
  scale: { at: number; w: number; colors: readonly string[] } | null;
  tribe: { at: number; who: Tribe } | null;
}

export class OverlayLayer {
  private tileC = canvas(1, 1);
  private tileCtx = this.tileC.getContext('2d')!;
  private tileImg: ImageData | null = null;
  private grid = new Float32Array(0);
  private tmp = new Float32Array(0);
  private kind: OverlayKind = 'none';
  private lastFrame = -1e9;
  private lastTick = -1;
  private lastSim: Simulation | null = null;
  // territory
  private borders = new Map<number, Path2D>();
  private territorySig = -1;
  private tribeTiles = new Map<number, number>();
  private rgb = [0, 0, 0];
  /** Rows of the territory legend drawn last (screen area of each tribe), for clicks on them. */
  readonly rows: TribeSpot[] = [];
  private listed: Tribe[] = [];

  /** The world changed although no tick passed (an edit while paused): rebuild at the next update. */
  invalidate(): void {
    this.lastTick = -1;
    this.lastFrame = -1e9;
  }

  /** Rebuild overlay pixels if due. `frame` is the renderer's frame counter. */
  update(sim: Simulation, kind: OverlayKind, frame: number): void {
    if (kind === 'none') {
      this.kind = kind;
      return;
    }
    const tick = sim.state.tick;
    const changed = kind !== this.kind || sim !== this.lastSim;
    const cadence = kind === 'density' || kind === 'disease' ? 3 : kind === 'territory' ? 12 : 10;
    if (!changed && (tick === this.lastTick || frame - this.lastFrame < cadence)) return;
    this.kind = kind;
    this.lastSim = sim;
    this.lastFrame = frame;
    this.lastTick = tick;
    const world = sim.state.world;
    const W = world.width;
    const H = world.height;
    if (!this.tileImg || this.tileImg.width !== W || this.tileImg.height !== H) {
      this.tileC.width = W;
      this.tileC.height = H;
      this.tileImg = this.tileCtx.createImageData(W, H);
    }
    if (kind === 'territory') {
      this.buildTerritory(sim, changed);
      return;
    }
    if (kind === 'density' || kind === 'disease') {
      this.buildDensity(sim, kind);
      return;
    }
    const d = this.tileImg.data;
    const N = W * H;
    const terr = world.terrain;
    const put = (o: number, lut: Ramp, li: number) => {
      d[o] = lut[li];
      d[o + 1] = lut[li + 1];
      d[o + 2] = lut[li + 2];
      d[o + 3] = lut[li + 3];
    };
    if (kind === 'food') {
      const food = world.food;
      const cap = 16 * (sim.state.config.foodCapacity || 1);
      for (let i = 0; i < N; i++) {
        const o = i * 4;
        const t = terr[i];
        if (t === TERRAIN.DeepWater || t === TERRAIN.Water || t === TERRAIN.Wall) {
          d[o + 3] = 0;
          continue;
        }
        let v = food[i] / cap;
        v = v > 0 ? Math.sqrt(v > 1 ? 1 : v) : 0;
        put(o, RAMP.food, classOfs(v));
      }
    } else if (kind === 'fertility') {
      const fert = world.fertility;
      for (let i = 0; i < N; i++) {
        const o = i * 4;
        const t = terr[i];
        if (t === TERRAIN.DeepWater || t === TERRAIN.Water || t === TERRAIN.Wall) {
          d[o + 3] = 0;
          continue;
        }
        let v = fert[i];
        v = v > 1 ? 1 : v > 0 ? v : 0;
        put(o, RAMP.fertility, classOfs(v));
      }
    } else if (kind === 'climate') {
      const cm = world.climateMod;
      for (let i = 0; i < N; i++) {
        const o = i * 4;
        const v = cm[i];
        const t = terr[i];
        // nothing grows on water or walls, so their regrowth rate means nothing
        if (!(Math.abs(v - 1) > 0.02) || t === TERRAIN.DeepWater || t === TERRAIN.Water || t === TERRAIN.Wall) {
          d[o + 3] = 0;
          continue;
        }
        // strong: regrowth at half or less, or at 1.75x or more
        if (v < 1) put(o, RAMP.climateDown, 1 - v >= 0.5 ? CLIMATE_STRONG : CLIMATE_MILD);
        else put(o, RAMP.climateUp, v - 1 >= 0.75 ? CLIMATE_STRONG : CLIMATE_MILD);
      }
    }
    this.tileCtx.putImageData(this.tileImg, 0, 0);
  }

  /** Agents (or infected agents, weighted by virulence) per tile, spread over the neighbouring tiles. */
  private buildDensity(sim: Simulation, kind: OverlayKind): void {
    const world = sim.state.world;
    const W = world.width;
    const H = world.height;
    const ts = world.tileSize > 0 ? world.tileSize : 8;
    const N = W * H;
    if (this.grid.length !== N) {
      this.grid = new Float32Array(N);
      this.tmp = new Float32Array(N);
    }
    const g = this.grid;
    g.fill(0);
    const agents = sim.state.agents;
    const disease = kind === 'disease';
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      if (!a.alive) continue;
      let w = 1;
      if (disease) {
        if (!(a.infection > 0)) continue;
        w = 0.6 + (a.virulence || 0.5);
      }
      let cx = (a.x / ts) | 0;
      let cy = (a.y / ts) | 0;
      cx = cx < 0 ? 0 : cx >= W ? W - 1 : cx;
      cy = cy < 0 ? 0 : cy >= H ? H - 1 : cy;
      g[cy * W + cx] += w;
    }
    // three separable [1 2 1] passes: a smooth field about two tiles wide
    const t = this.tmp;
    for (let pass = 0; pass < 3; pass++) {
      for (let y = 0; y < H; y++) {
        const row = y * W;
        for (let x = 0; x < W; x++) {
          const l = g[row + (x > 0 ? x - 1 : x)];
          const r = g[row + (x < W - 1 ? x + 1 : x)];
          t[row + x] = (l + 2 * g[row + x] + r) * 0.25;
        }
      }
      for (let y = 0; y < H; y++) {
        const up = (y > 0 ? y - 1 : y) * W;
        const dn = (y < H - 1 ? y + 1 : y) * W;
        const row = y * W;
        for (let x = 0; x < W; x++) g[row + x] = (t[up + x] + 2 * t[row + x] + t[dn + x]) * 0.25;
      }
    }
    let max = 0;
    for (let i = 0; i < N; i++) if (g[i] > max) max = g[i];
    const norm = 1 / Math.max(disease ? 0.08 : 0.25, max);
    const lut = disease ? RAMP.disease : RAMP.density;
    // below this a tile stays clear (a lone agent spread over its neighbours does not tint the land)
    const floor = disease ? 0.1 : 0.15;
    const d = this.tileImg!.data;
    for (let i = 0; i < N; i++) {
      let v = g[i] * norm;
      v = v > 1 ? 1 : v;
      v = Math.sqrt(v); // so that one big crowd does not leave every other place in the lowest step
      const o = i * 4;
      if (v < floor) {
        d[o + 3] = 0;
        continue;
      }
      const li = classOfs(v);
      d[o] = lut[li];
      d[o + 1] = lut[li + 1];
      d[o + 2] = lut[li + 2];
      d[o + 3] = lut[li + 3];
    }
    this.tileCtx.putImageData(this.tileImg!, 0, 0);
  }

  private buildTerritory(sim: Simulation, force: boolean): void {
    const world = sim.state.world;
    const W = world.width;
    const H = world.height;
    const ter = world.territory;
    if (!ter || ter.length !== W * H) return;
    // signature of territory + tribe hues
    let sig = 0;
    for (let i = 0; i < ter.length; i += 1) sig = (Math.imul(sig, 31) + ter[i] + 7) | 0;
    for (const t of sim.state.tribes) sig = (Math.imul(sig, 17) + t.id * 1000 + Math.round(t.hue)) | 0;
    if (!force && sig === this.territorySig) return;
    this.territorySig = sig;
    const d = this.tileImg!.data;
    const counts = this.tribeTiles;
    counts.clear();
    let lastId = -2;
    let lr = 0;
    let lg = 0;
    let lb = 0;
    for (let i = 0; i < ter.length; i++) {
      const id = ter[i];
      const o = i * 4;
      if (id < 0) {
        d[o + 3] = 0;
        continue;
      }
      counts.set(id, (counts.get(id) ?? 0) + 1);
      if (id !== lastId) {
        lastId = id;
        const tr = sim.getTribe(id);
        // the tribe colour used everywhere (colors.ts tribeColor)
        tribeRgb(tr ? tr.hue : (id * 137.5) % 360, this.rgb);
        lr = this.rgb[0];
        lg = this.rgb[1];
        lb = this.rgb[2];
      }
      d[o] = lr;
      d[o + 1] = lg;
      d[o + 2] = lb;
      d[o + 3] = 92;
    }
    this.tileCtx.putImageData(this.tileImg!, 0, 0);

    // vector borders along tile edges, merged into runs, one Path2D per tribe
    this.borders.clear();
    const ts = world.tileSize;
    const own = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? -1 : ter[y * W + x]);
    const pathOf = (id: number): Path2D => {
      let p = this.borders.get(id);
      if (!p) {
        p = new Path2D();
        this.borders.set(id, p);
      }
      return p;
    };
    const emit = (a: number, b: number, x0: number, y0: number, x1: number, y1: number) => {
      if (a >= 0) {
        const p = pathOf(a);
        p.moveTo(x0, y0);
        p.lineTo(x1, y1);
      }
      if (b >= 0 && b !== a) {
        const p = pathOf(b);
        p.moveTo(x0, y0);
        p.lineTo(x1, y1);
      }
    };
    // horizontal edges (between row y-1 and y), y = 0..H
    for (let y = 0; y <= H; y++) {
      let runA = -2;
      let runB = -2;
      let runStart = 0;
      for (let x = 0; x <= W; x++) {
        const a = x < W ? own(x, y - 1) : -3;
        const b = x < W ? own(x, y) : -3;
        const boundary = x < W && a !== b;
        if (runA !== -2 && (!boundary || a !== runA || b !== runB)) {
          emit(runA, runB, runStart * ts, y * ts, x * ts, y * ts);
          runA = -2;
        }
        if (boundary && runA === -2) {
          runA = a;
          runB = b;
          runStart = x;
        }
      }
    }
    // vertical edges (between col x-1 and x), x = 0..W
    for (let x = 0; x <= W; x++) {
      let runA = -2;
      let runB = -2;
      let runStart = 0;
      for (let y = 0; y <= H; y++) {
        const a = y < H ? own(x - 1, y) : -3;
        const b = y < H ? own(x, y) : -3;
        const boundary = y < H && a !== b;
        if (runA !== -2 && (!boundary || a !== runA || b !== runB)) {
          emit(runA, runB, x * ts, runStart * ts, x * ts, y * ts);
          runA = -2;
        }
        if (boundary && runA === -2) {
          runA = a;
          runB = b;
          runStart = y;
        }
      }
    }
  }

  /** Draw the overlay in world space (crisp: one texel per tile, no smoothing). */
  draw(ctx: CanvasRenderingContext2D, sim: Simulation, kind: OverlayKind, zoom: number): void {
    if (kind === 'none' || kind !== this.kind) return;
    const smooth = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = kind === 'territory' ? 1 : 0.9;
    if (kind === 'density' || kind === 'disease') {
      // these cover only the land where creatures are: the rest of the map steps back
      ctx.fillStyle = 'rgba(19,18,16,0.55)';
      ctx.fillRect(0, 0, sim.worldW, sim.worldH);
    }
    ctx.drawImage(this.tileC, 0, 0, sim.worldW, sim.worldH);
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = smooth;
    if (kind === 'territory' && this.borders.size) {
      const ts = sim.state.world.tileSize || 8;
      const tilePx = ts * zoom;
      // 1 px lines from afar, up to 2 px once tiles are large
      const lw = tilePx < 12 ? 1 : tilePx < 40 ? 1.5 : 2;
      ctx.lineJoin = 'miter';
      ctx.lineCap = 'square';
      ctx.lineWidth = lw / zoom;
      for (const [id, path] of this.borders) {
        const tr = sim.getTribe(id);
        const hue = tr ? tr.hue : (id * 137.5) % 360;
        ctx.strokeStyle = tribeColor(hue, 0.95);
        ctx.stroke(path);
      }
      ctx.lineCap = 'butt';
    }
  }

  /** Tiles a tribe holds, as last counted for the map. */
  private tilesOf(t: Tribe): number {
    return this.tribeTiles.get(t.id) ?? t.territory ?? 0;
  }

  /** Height of a layer's legend (CSS px), known before it is drawn so that names on the map keep clear of it. */
  legendHeight(sim: Simulation, kind: OverlayKind): number {
    if (kind === 'none' || kind === 'gene') return 0; // the gene layer draws its own legend (geneLayer.ts)
    if (kind !== 'territory') return LEGENDS[kind].note ? 74 : 58;
    this.list(sim);
    const n = this.listed.length;
    return LEGEND_PAD * 2 + 16 + Math.max(1, Math.min(MAX_ROWS, n)) * ROW_H + (n > MAX_ROWS ? 16 : 0);
  }

  /** The tribes that live or still hold land, the one with the most land first. */
  private list(sim: Simulation): void {
    this.listed = sim.state.tribes.filter((t) => t.extinctTick === -1 || (this.tribeTiles.get(t.id) ?? 0) > 0).sort((a, b) => this.tilesOf(b) - this.tilesOf(a));
  }

  /**
   * The legend as one line, at most `room` px wide, for a map so small that a list would hide what it explains:
   * the ends of the scale with its colors between them, or the tribe with the most land.
   */
  line(ctx: CanvasRenderingContext2D, sim: Simulation, kind: OverlayKind, gene: number, room: number): LegendLine {
    const out: LegendLine = { w: 0, words: [], scale: null, tribe: null };
    let x = LEGEND_PAD;
    const wide = (text: string, strong: boolean): number => ((ctx.font = strong ? LINE_STRONG : LINE_PLAIN), ctx.measureText(text).width);
    const say = (text: string, strong = false, gap = 7): void => {
      out.words.push({ at: x, text, strong });
      x += wide(text, strong) + gap;
    };
    if (kind === 'territory') {
      this.list(sim);
      const who = this.listed[0];
      if (!who) say('No tribes yet', false, 0);
      else {
        const tiles = `${this.tilesOf(who).toLocaleString('en-US')} tiles`;
        say('Most land', false, 9);
        out.tribe = { at: x + 5, who };
        x += 15;
        const left = room - x - 7 - wide(tiles, false) - LEGEND_PAD;
        ctx.font = LINE_STRONG;
        say(clip(ctx, who.name, left), true);
        say(tiles, false, 0);
      }
    } else {
      const s = layerScale(kind, gene);
      const [title, lo, hi, colors] = s ? [s.short, s.lo, s.hi, s.colors] : [MARKER_NAME, '', 'inherited', MARKER_FILL];
      const text = wide(title, true) + wide(lo, false) + wide(hi, false) + 2 * LEGEND_PAD + (lo ? 21 : 14);
      say(title, true);
      if (lo) say(lo);
      out.scale = { at: x, w: Math.max(24, Math.min(56, Math.floor(room - text))), colors };
      x += out.scale.w + 7;
      say(hi, false, 0);
    }
    out.w = Math.ceil(x + LEGEND_PAD);
    return out;
  }

  /** Draw a legend of one line with its top left corner at (x, y) in CSS px. */
  drawLine(ctx: CanvasRenderingContext2D, line: LegendLine, x: number, y: number): void {
    legendPanel(ctx, x, y, line.w, LEGEND_LINE);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    for (const p of line.words) {
      ctx.font = p.strong ? LINE_STRONG : LINE_PLAIN;
      ctx.fillStyle = p.strong ? C_TEXT : C_MUTED;
      ctx.fillText(p.text, x + p.at, y + 17);
    }
    const s = line.scale;
    if (s) {
      const n = s.colors.length;
      const at = (i: number): number => Math.round(x + s.at + (i * s.w) / n);
      s.colors.forEach((c, i) => {
        ctx.fillStyle = c;
        ctx.fillRect(at(i), y + 8, at(i + 1) - at(i), 10);
      });
    }
    const t = line.tribe;
    if (!t) return;
    drawTribeMark(ctx, t.who.hue, x + t.at, y + 13, 5.5);
    this.rows.push({ id: t.who.id, x0: x, y0: y, x1: x + line.w, y1: y + LEGEND_LINE });
  }

  /**
   * Draw a compact legend with its bottom-right corner at (right, bottom) in CSS px
   * (ctx in CSS-pixel screen space).
   */
  drawLegend(ctx: CanvasRenderingContext2D, sim: Simulation, kind: OverlayKind, right: number, bottom: number): void {
    this.rows.length = 0;
    if (kind === 'none' || kind === 'gene') return;
    const pad = LEGEND_PAD;
    const w = LEGEND_WIDTH;
    const h = this.legendHeight(sim, kind);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    if (kind === 'territory') {
      const tribes = this.listed;
      const shown = Math.min(MAX_ROWS, tribes.length);
      const x = right - w;
      const y = bottom - h;
      const end = x + w - pad;
      legendPanel(ctx, x, y, w, h);
      ctx.font = `600 12px ${FONT}`;
      ctx.fillStyle = C_TEXT;
      ctx.fillText('Tribal territory', x + pad, y + pad + 11);
      ctx.font = `12px ${FONT}`;
      ctx.fillStyle = C_MUTED;
      if (shown) ctx.fillText('tiles', end - ctx.measureText('tiles').width, y + pad + 11);
      else ctx.fillText('No tribes yet', x + pad, y + pad + 32);
      for (let i = 0; i < shown; i++) {
        const t = tribes[i];
        const yy = y + pad + 32 + i * ROW_H;
        const tiles = this.tilesOf(t).toLocaleString('en-US');
        const tx = end - ctx.measureText(tiles).width;
        drawTribeMark(ctx, t.hue, x + pad + 5, yy - 4, 5.5);
        ctx.fillStyle = C_TEXT;
        ctx.fillText(clip(ctx, t.name, tx - 8 - (x + pad + 18)), x + pad + 18, yy);
        ctx.fillStyle = C_MUTED;
        ctx.fillText(tiles, tx, yy);
        this.rows.push({ id: t.id, x0: x, y0: yy - 13, x1: x + w, y1: yy + 5 });
      }
      if (tribes.length > shown) {
        ctx.fillStyle = C_MUTED;
        ctx.fillText(`${tribes.length - shown} more`, x + pad, y + h - pad);
      }
      return;
    }
    const spec = LEGENDS[kind];
    const x = right - w;
    const y = bottom - h;
    legendPanel(ctx, x, y, w, h);
    ctx.font = `600 12px ${FONT}`;
    ctx.fillStyle = C_TEXT;
    ctx.fillText(spec.title, x + pad, y + pad + 11);
    // the scale as five flat steps
    const bw = w - pad * 2;
    const by = y + 28;
    const colors = legendSteps(kind);
    const steps = colors.length;
    for (let s = 0; s < steps; s++) {
      const sx = x + pad + Math.round((s * bw) / steps);
      const ex = x + pad + Math.round(((s + 1) * bw) / steps);
      const color = colors[s];
      if (!color) {
        // normal regrowth has no colour on the map: an empty box
        ctx.strokeStyle = C_BORDER;
        ctx.lineWidth = 1;
        ctx.strokeRect(sx + 0.5, by + 0.5, ex - sx - 1, 7);
        continue;
      }
      ctx.fillStyle = color;
      ctx.fillRect(sx, by, ex - sx, 8);
    }
    ctx.font = `11px ${FONT}`;
    ctx.fillStyle = C_MUTED;
    ctx.fillText(spec.lo, x + pad, y + 50);
    ctx.fillText(spec.hi, x + w - pad - ctx.measureText(spec.hi).width, y + 50);
    if (kind === 'climate') {
      const s = 'normal';
      ctx.fillText(s, x + w / 2 - ctx.measureText(s).width / 2, y + 50);
    }
    if (spec.note) {
      ctx.fillStyle = C_MUTED;
      ctx.fillText(spec.note, x + pad, y + 66);
    }
  }
}

/** The five colours of a layer's scale from low to high, as its legend shows them (null: no colour on the map). */
export function legendSteps(kind: keyof typeof LEGENDS): (string | null)[] {
  const css = (lut: Ramp, o: number): string => `rgb(${lut[o]},${lut[o + 1]},${lut[o + 2]})`;
  const { ramp } = LEGENDS[kind];
  if (ramp) return CLASS_OFS.map((o) => css(ramp, o));
  return [css(RAMP.climateDown, CLIMATE_STRONG), css(RAMP.climateDown, CLIMATE_MILD), null, css(RAMP.climateUp, CLIMATE_MILD), css(RAMP.climateUp, CLIMATE_STRONG)];
}

/** Plain panel: flat fill, 1 px border, 2 px radius, no shadow (screen space). */
function legendPanel(ctx: CanvasRenderingContext2D, x0: number, y0: number, w0: number, h0: number): void {
  // half-pixel aligned so the 1 px border stays sharp
  const x = Math.round(x0) + 0.5;
  const y = Math.round(y0) + 0.5;
  const w = Math.round(w0) - 1;
  const h = Math.round(h0) - 1;
  const r = 2;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fillStyle = C_PANEL;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = C_BORDER;
  ctx.stroke();
}
