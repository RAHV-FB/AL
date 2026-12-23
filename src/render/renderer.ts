// OWNER: map agents engineer (renderer.ts, agents.ts, effects.ts, colors.ts).
/**
 * World renderer (Canvas 2D). Frame order:
 *   ground (terrain layer) → winter frost → night (flat darkening) → data overlay → disasters
 *   → territory edges (close zoom) → selection extras (vision, trail, route) → camps (close zoom)
 *   → connections → agents (batched; detail at close zoom) → partner rings → camps (far zoom) → brush
 *   → screen pass (camp labels, disaster labels, rings, agent glyphs and labels, tie markers,
 *     whole-map disaster notes, overlay legend, minimap, connections legend).
 * Flat colours only: no gradients, glows, shadows or additive blending.
 * The simulation is read-only here; every cache is renderer-side and rebuilt lazily.
 */
import type { Simulation } from '../sim/simulation';
import type { Agent, EnvState } from '../sim/types';
import { SOCIAL_TUNING } from '../sim/social';
import { isAdult } from '../sim/lifecycle';
import { Camera } from './camera';
import { TerrainLayer, type GroundView } from './terrainLayer';
import { LEGEND_LINE, LEGEND_WIDTH, OverlayLayer } from './overlays';
import { Care } from './care';
import { DisasterFx, reducedMotion } from './effects';
import { AgentPainter, DETAIL_ZOOM, MIN_DOT_PX, agentRadius, smallMap, type AgentColorMode } from './agents';
import { CampLabels, spotAt } from './campLabels';
import { LifeMarks } from './marks';
import { Minimap, minimapFits } from './minimap';
import { Motion } from './motion';
import { GENE_LEGEND_HEIGHT, GENE_LEGEND_WIDTH, drawGeneLegend, drawGeneWash, geneLayerIndex, geneScale, isColorMarker } from './geneLayer';
import { GENE_WORDS } from '../ui/evolution';
import { GENES } from '../sim/types';
import { PICK_PX, pickAgents } from './pick';
import { NIGHT_WASH, PAL, TIE, flatPanel, tribeColor, tribeOutline } from './colors';

export type OverlayKind = 'none' | 'food' | 'fertility' | 'density' | 'territory' | 'disease' | 'climate' | 'gene';

export interface ViewOptions {
  overlay: OverlayKind;
  /** Gene (index into GENES) the creatures are coloured by while `overlay` is 'gene' (default speed). */
  geneLayer?: number;
  selectedId: number; // -1 none
  hoverId: number; // -1 none
  showVision: boolean; // draw selected agent's perception radius
  showTrails: boolean; // trail and planned route of the selected agent
  /** Lines from the selected agent to its family, friends and enemies (default true; showConnections false hides them too). */
  showRelations?: boolean;
  /**
   * Connections between agents (default true when undefined): at close zoom, lines between visible agents
   * with strong ties (mother and child, friends, enemies); the selected agent's ties at every zoom.
   */
  showConnections?: boolean;
  showCamps: boolean; // tribe camp markers (and territory edges at close zoom)
  showLabels: boolean; // names at close zoom
  /** Colour agents by tribe (default) or every agent by its hue gene, which shows lineages. */
  colorBy?: AgentColorMode;
  /** Brush preview circle (world coords & radius) for the active tool, or null. */
  brush: { x: number; y: number; radius: number; color: string } | null;
  /** Minimap in the bottom-left corner (default true). */
  showMinimap?: boolean;
  /** Overlay legend in the bottom-right corner (default true). */
  showLegend?: boolean;
  /** ... as one line: on a map too small for a list. */
  legendLine?: boolean;
  /** Keep the map in even daylight, for speeds at which nights would flash by and for people who asked for less motion. */
  steadyLight?: boolean;
  /** The days fly by: no mark that comes and goes with them, or it would blink. */
  daysFlyBy?: boolean;
  /** No marks for births, deaths and fights (the look ahead behind the start screen). */
  quiet?: boolean;
  /** One frame for a picture to keep: with the sun up (a night is nearly black on paper), all of the ground painted, and no controls to stay clear of. */
  picture?: boolean;
  /** Legend of the connection lines at the left edge (default true; off where the tools need the room). */
  tiesLegend?: boolean;
  /** Screen areas (CSS px) covered by UI panels; minimap & legends stay clear of them (`legend`: at the bottom, for the legend of the data layer alone). */
  insets?: { top: number; right: number; bottom: number; left: number; legend?: number };
  /** Parts of the map under controls and open panels (x0, y0, x1, y1 in CSS px, one after the other): no names there. */
  covers?: readonly number[];
}

export interface RenderStats {
  /** Frames drawn so far; those that would have looked the same as the one before are skipped. */
  drawn: number;
  /** Smoothed frames per second (from the `time` passed to render). */
  fps: number;
  /** Smoothed CPU time spent inside render() in ms. */
  drawMs: number;
  /** Agents drawn last frame (after culling). */
  agentsDrawn: number;
  /** Connection lines drawn last frame. */
  connections: number;
  /** Agent labels written last frame. */
  labels: number;
}

const TAU = Math.PI * 2;
const TRAIL_N = 240;
const NO_INSETS: NonNullable<ViewOptions['insets']> = { top: 0, right: 0, bottom: 0, left: 0 };
/** Frames drawn after the last change: the ground, the data layers and the minimap catch up within 60 frames. */
const SETTLE_FRAMES = 64;
/** A world that stands still is drawn this often (ms) all the same, in case a change went unnoticed. */
const STILL_MS = 1000;
/** Time (ms) in which the map's light goes over to the even daylight of ViewOptions.steadyLight, or back. */
const LIGHT_MS = 500;
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
/** Lines between agents per frame at most (the selected agent's ties come on top). */
const MAX_LINES = 600;
/** Personal affinity from which two agents count as friends / enemies (the simulation's own thresholds). */
const FRIEND = SOCIAL_TUNING.friend;
const ENEMY = SOCIAL_TUNING.grudge;
/** Stronger thresholds for the network of lines between other agents, which keep it readable in a crowd. */
const STRONG_FRIEND = FRIEND;
const STRONG_ENEMY = -0.5;
/** Lines between other agents longer than this (world units) are left out. */
const MAX_LINE = 160;
/** Legend row for the territory edges drawn at close zoom. */
const EDGE_LABEL = 'Territory edge';
/** Measures of the connections legend (CSS px): inner margin, row, title, space above the territory row. */
const TIES_LEGEND = { pad: 8, row: 17, title: 14, gap: 5 };

/** Kinds of ties between agents (index into TIE_COLOR). */
const FAMILY = 0;
const FRIENDS = 1;
const ENEMIES = 2;
type TieKind = typeof FAMILY | typeof FRIENDS | typeof ENEMIES;
const TIE_COLOR = [TIE.family, TIE.friend, TIE.enemy];

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly camera = new Camera();
  readonly stats: RenderStats = { drawn: 0, fps: 0, drawMs: 0, agentsDrawn: 0, connections: 0, labels: 0 };
  /** Effective device pixel ratio (capped at 2). */
  dpr = 1;
  /** Where creatures are drawn between two ticks: the app captures and poses it, everything here reads it. */
  readonly motion = new Motion();
  /** The signs of care: favorites' stars, the glow of a healed creature, falling food. */
  readonly care = new Care();

  private terrain = new TerrainLayer();
  private overlays = new OverlayLayer();
  private fx = new DisasterFx();
  private painter = new AgentPainter(this.motion);
  /** Births, deaths and fights as they happen, and the ring on a place the user asked to see. */
  readonly marks = new LifeMarks();
  private minimap = new Minimap();
  private frame = 0;
  private lastTime = -1;
  private lastSim: Simulation | null = null;
  // what the last frame showed, to skip the ones that would look the same (see due)
  private shown: unknown[] = [];
  private settle = 0;
  private lastDrawn = -Infinity;
  private outdated = true;
  /** How even the light is: 0 follows day and night, 1 is steady daylight (-1: nothing drawn yet). */
  private steady = -1;
  /** Opacity of the night over the map in the last frame. */
  private dark = 0;
  private bounds = { x0: 0, y0: 0, x1: 0, y1: 0 };
  private viewRect = { x0: 0, y0: 0, x1: 0, y1: 0 };
  private ground: GroundView = { x0: 0, y0: 0, x1: 0, y1: 0, zoom: 1 };
  private tmp = { x: 0, y: 0 };
  private dash = [0, 0];
  private noDash: number[] = [];
  private ro: ResizeObserver | null = null;
  // selected-agent trail ring buffer
  private trail = new Float32Array(TRAIL_N * 2);
  private trailHead = 0;
  private trailLen = 0;
  private trailId = -1;
  // the selected agent's ties (filled while drawing its lines; used for rings and edge markers)
  private tieAgents: Agent[] = [];
  private tieKinds: number[] = [];
  private tieSeen = new Set<number>();
  // territory edges per tribe (reused segment lists)
  private readonly campLabels = new CampLabels();
  // camera snapshot for screen-space helpers
  private camX = 0;
  private camY = 0;
  private camZ = 1;
  private readonly toSX = (x: number) => (x - this.camX) * this.camZ + this.camera.viewW / 2;
  private readonly toSY = (y: number) => (y - this.camY) * this.camZ + this.camera.viewH / 2;
  private readonly drawnAt = (id: number) => this.painter.drawnAt(id);
  /** Keeps agent labels clear of a label box (CSS px) written by another layer. */
  private readonly reserveLabel = (x0: number, y0: number, x1: number, y1: number): boolean => this.painter.reserve(x0, y0, x1, y1);

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D not supported');
    this.ctx = ctx;
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(canvas);
    }
    this.watchDpr();
  }

  /** Stop observing canvas size and pixel density changes. */
  destroy(): void {
    this.ro?.disconnect();
    this.ro = null;
    this.dprQuery?.removeEventListener('change', this.onDprChange);
    this.dprQuery = null;
  }

  // Moving the window to a screen with another pixel density keeps the CSS size (no ResizeObserver
  // callback) but changes devicePixelRatio: a resolution media query for the current ratio fires then.
  private dprQuery: MediaQueryList | null = null;
  private readonly onDprChange = (): void => {
    this.watchDpr();
    this.resize();
  };

  /** (Re-)arm the media query that matches only the current devicePixelRatio. */
  private watchDpr(): void {
    this.dprQuery?.removeEventListener('change', this.onDprChange);
    this.dprQuery = null;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const q = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    if (typeof q.addEventListener !== 'function') return;
    q.addEventListener('change', this.onDprChange);
    this.dprQuery = q;
  }

  /** Match the backing store to the element size × devicePixelRatio (capped at 2). */
  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor(r.width * dpr));
    const h = Math.max(1, Math.floor(r.height * dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.dpr = dpr;
    this.camera.viewW = Math.max(1, r.width);
    this.camera.viewH = Math.max(1, r.height);
  }

  /** World point under a screen point (CSS px) if it lies on the minimap, else null. */
  minimapToWorld(sx: number, sy: number): { x: number; y: number } | null {
    const sim = this.lastSim;
    if (!sim) return null;
    return this.minimap.hit(sx, sy, sim.worldW, sim.worldH);
  }

  /** Alias of minimapToWorld (UI feature detection looks for this name). */
  minimapHit(sx: number, sy: number): { x: number; y: number } | null {
    return this.minimapToWorld(sx, sy);
  }

  /** Minimap placement in CSS px (visible=false when hidden). */
  get minimapRect(): { x: number; y: number; w: number; h: number; visible: boolean } {
    return this.minimap.rect;
  }

  /** Overlay legend placement in CSS px from the last frame (visible=false when not drawn). */
  readonly legendRect = { x: 0, y: 0, w: 0, h: 0, visible: false };

  /** Connections legend placement in CSS px from the last frame (visible while connection lines are drawn). */
  readonly connectionsLegendRect = { x: 0, y: 0, w: 0, h: 0, visible: false };

  /**
   * The world changed although no tick passed (an edit while paused). The ground, the data layers and the
   * minimap look for changes once per tick, so without this they would show the old world until the next one.
   */
  invalidate(): void {
    this.outdated = true;
    this.terrain.vegTick = -1;
    this.overlays.invalidate();
    this.minimap.invalidate();
  }

  /**
   * Whether the next frame would look different from the last one. It compares the tick, the moment between
   * ticks, the favorites, the camera, the canvas size and every value of `view`, and goes on while something moves with time
   * alone. A new kind of animation has to be named here; whoever changes the world without a tick calls
   * invalidate().
   */
  private due(sim: Simulation, view: ViewOptions, time: number, moving: boolean): boolean {
    const cam = this.camera;
    const now: unknown[] = [sim, sim.state.tick, sim.state.favorites, this.motion.moment, cam.x, cam.y, cam.zoom, cam.viewW, cam.viewH, this.canvas.width, this.canvas.height];
    for (const v of Object.values(view)) {
      if (v !== null && typeof v === 'object') now.push(...Object.values(v));
      else now.push(v);
    }
    const was = this.shown;
    this.shown = now;
    const same = now.length === was.length && now.every((v, i) => Object.is(v, was[i]));
    if (!same || moving || this.outdated || this.terrain.busy || this.fx.moving(time) || this.marks.moving(time) || this.care.moving()) this.settle = SETTLE_FRAMES;
    else if (this.settle > 0) this.settle--;
    this.outdated = false;
    return this.settle > 0 || !(time >= this.lastDrawn && time - this.lastDrawn < STILL_MS);
  }

  /** Draw one frame, unless it would look like the last one. `time` is a monotonically increasing ms clock for animation only. */
  render(sim: Simulation, view: ViewOptions, time: number): void {
    const t0 = performance.now();
    const ctx = this.ctx;
    const cam = this.camera;
    if (sim !== this.lastSim) {
      this.lastSim = sim;
      this.terrain.reset();
      this.trailId = -1;
      this.trailLen = 0;
    }
    this.motion.sync(sim);
    const dt = this.lastTime < 0 ? 16 : Math.max(0, Math.min(250, time - this.lastTime));
    this.lastTime = time;
    if (dt > 0) {
      const inst = 1000 / dt;
      this.stats.fps = this.stats.fps > 0 ? this.stats.fps * 0.93 + inst * 0.07 : inst;
    }
    if (cam.viewW <= 1 || this.canvas.width <= 1) this.resize();

    const zooming = cam.animating;
    cam.setWorld(sim.worldW, sim.worldH);
    cam.update(dt);
    const even = view.steadyLight ? 1 : 0;
    const lighting = this.steady !== even;
    if (this.steady < 0) this.steady = even;
    else if (lighting) this.steady = even ? Math.min(1, this.steady + dt / LIGHT_MS) : Math.max(0, this.steady - dt / LIGHT_MS);
    if (!this.due(sim, view, time, zooming || lighting)) return;
    this.lastDrawn = time;
    this.stats.drawn++;
    this.frame++;
    const dpr = this.canvas.width / Math.max(1, cam.viewW);
    const z = cam.zoom;
    const vw = cam.viewW;
    const vh = cam.viewH;
    this.fx.still = this.camX === cam.x && this.camY === cam.y && this.camZ === z;
    this.camX = cam.x;
    this.camY = cam.y;
    this.camZ = z;
    const state = sim.state;
    const world = state.world;
    const env = state.env;
    const WW = sim.worldW;
    const WH = sim.worldH;

    // ---- caches
    this.terrain.syncTerrain(world, env, state.config?.foodCapacity);
    if (this.frame % 8 === 0 || this.terrain.vegTick < 0) this.terrain.updateVegetation(world, env, state.config?.foodCapacity ?? 1, state.tick);
    // the gene layer colours the creatures, not the ground: no tile overlay under it
    const geneOn = view.overlay === 'gene';
    const ground: OverlayKind = geneOn ? 'none' : view.overlay;
    const gene = geneLayerIndex(view.geneLayer);
    this.overlays.update(sim, ground, this.frame);
    this.fx.sync(sim, time);
    this.marks.sync(sim, time, view.quiet);

    // ---- background: flat, no pattern
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = PAL.bg;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // ---- world space
    const ox = vw / 2 - cam.x * z;
    const oy = vh / 2 - cam.y * z;
    ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * ox, dpr * oy);
    const b = cam.visibleBounds(10, this.bounds);
    const vr = cam.visibleBounds(0, this.viewRect);
    const px = 1 / z;

    const g = this.ground;
    g.x0 = vr.x0;
    g.y0 = vr.y0;
    g.x1 = vr.x1;
    g.y1 = vr.y1;
    g.zoom = z;
    g.whole = view.picture;
    this.terrain.draw(ctx, WW, WH, g);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    this.drawFrost(ctx, env, WW, WH);
    const dark = view.picture ? 0 : this.drawNight(ctx, env, sim, even === 1, WW, WH);
    ctx.strokeStyle = PAL.border2;
    ctx.lineWidth = px;
    ctx.strokeRect(0, 0, WW, WH);

    this.overlays.draw(ctx, sim, ground, z);
    if (geneOn) drawGeneWash(ctx, WW, WH);
    ctx.globalAlpha = 1;
    this.fx.drawWorld(ctx, time, z, b.x0, b.y0, b.x1, b.y1, WW, WH);
    const edges = view.showCamps && z >= DETAIL_ZOOM && view.overlay !== 'territory' && this.drawTerritoryEdges(ctx, sim, z);

    const sel = view.selectedId >= 0 ? sim.getAgent(view.selectedId) : undefined;
    this.updateTrail(sel);
    if (sel) this.drawSelectionWorld(ctx, sel, view, z);

    this.painter.sizeDots(z, sim.population, view.overlay === 'density');
    const marker = geneOn && isColorMarker(gene);
    if (geneOn && !marker) {
      const [glo, ghi] = geneScale(sim, gene);
      this.painter.collectGene(sim, z, b.x0, b.y0, b.x1, b.y1, 10, gene, glo, ghi);
    } else this.painter.collect(sim, z, b.x0, b.y0, b.x1, b.y1, 10, marker ? 'genes' : (view.colorBy ?? 'tribe'));
    // camps: on the ground under the agents up close, on top of the crowd from afar so they stay visible
    const campsUnder = z >= DETAIL_ZOOM;
    if (view.showCamps && campsUnder) this.drawCamps(ctx, sim, z);
    const lines = this.drawConnections(ctx, sim, view, sel, z);
    this.painter.draw(ctx, sim, z);
    this.stats.agentsDrawn = this.painter.visN;
    this.stats.connections = lines;
    if (sel && this.tieAgents.length) this.drawPartnerRings(ctx, z);
    if (view.showCamps && !campsUnder) this.drawCamps(ctx, sim, z);
    this.marks.draw(ctx, time, z);
    if (view.brush) this.drawBrush(ctx, view.brush, z);

    // ---- screen space (CSS px)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    const ins = view.insets ?? NO_INSETS;
    this.care.draw(ctx, sim, this.motion, this.toSX, this.toSY, z, vw, vh, sel ? sel.id : -1, time, reducedMotion());
    this.painter.beginLabels();
    // what will lie over the map takes its place before anything is written: controls, minimap, legends, notes
    const covers = view.covers ?? [];
    for (let i = 0; i + 3 < covers.length; i += 4) this.painter.block(covers[i], covers[i + 1], covers[i + 2], covers[i + 3]);
    const mm = this.minimap.rect;
    mm.visible = view.showMinimap !== false && minimapFits(vw, vh);
    if (mm.visible) {
      mm.w = Math.round(Math.max(130, Math.min(220, vw * 0.15)));
      mm.h = Math.round((mm.w * WH) / WW);
      mm.x = ins.left + 14;
      mm.y = vh - ins.bottom - 14 - mm.h;
      this.painter.block(mm.x - 4, mm.y - 4, mm.x + mm.w + 4, mm.y + mm.h + 4);
    }
    const lr = this.legendRect;
    lr.visible = view.showLegend !== false && view.overlay !== 'none';
    const line = lr.visible && view.legendLine ? this.overlays.line(ctx, sim, view.overlay, gene, vw - ins.right - 20) : null;
    if (lr.visible) {
      lr.w = line ? line.w : geneOn ? GENE_LEGEND_WIDTH : LEGEND_WIDTH;
      lr.h = line ? LEGEND_LINE : geneOn ? GENE_LEGEND_HEIGHT : this.overlays.legendHeight(sim, ground);
      lr.x = vw - ins.right - 12 - lr.w;
      lr.y = vh - Math.max(ins.bottom, ins.legend ?? 0) - 12 - lr.h;
      if (mm.visible && lr.x < mm.x + mm.w + 12) lr.y = Math.min(lr.y, mm.y - 12 - lr.h); // a narrow map: above the minimap
      this.painter.block(lr.x, lr.y, lr.x + lr.w, lr.y + lr.h);
    }
    const cr = this.connectionsLegendRect;
    this.placeConnectionsLegend(ctx, lines > 0 && view.tiesLegend !== false, edges, ins, vh);
    if (cr.visible) this.painter.block(cr.x, cr.y, cr.x + cr.w, cr.y + cr.h);
    this.painter.drawSelectedName(ctx, sim, z, cam.x, cam.y, vw, vh, view.showLabels, sel ? sel.id : -1);
    if (view.showCamps) this.campLabels.draw(ctx, sim, z, this.campSize(z) * z, this.toSX, this.toSY, vw, vh, this.reserveLabel);
    else this.campLabels.spots.length = this.campLabels.houses.length = 0;
    const huts = this.campLabels.houses;
    // the signs of disasters take what is left: they cover no camp, no name, no favorite and not the selected creature
    this.painter.around(sim, sel ? [sel.id, ...(state.favorites ?? [])] : (state.favorites ?? []), huts, z, this.toSX, this.toSY, () => {
      this.fx.placeNotes(ctx, time, vw, vh, ins, ins.top + (view.picture ? 8 : 48), this.reserveLabel);
      this.fx.drawLabels(ctx, time, this.toSX, this.toSY, z, vw, vh, WW, WH, ins.top, this.reserveLabel);
    });
    const hov = view.hoverId >= 0 && view.hoverId !== view.selectedId ? sim.getAgent(view.hoverId) : undefined;
    if (hov) this.drawRing(ctx, hov, false);
    if (sel) this.drawRing(ctx, sel, true);
    // sleepers are marked while the map is light: a dark one says it already, and nearly everyone sleeps then
    const restMarks = dark < 0.5 && !view.daysFlyBy;
    this.painter.drawScreen(ctx, sim, z, cam.x, cam.y, vw, vh, view.showLabels, sel ? sel.id : -1, restMarks, huts);
    this.stats.labels = this.painter.labelsDrawn;
    if (sel && this.tieAgents.length) this.drawTieMarkers(ctx, sel, vw, vh, ins);
    this.marks.drawPing(ctx, time, this.toSX, this.toSY);
    this.fx.drawScreen(ctx);

    this.overlays.rows.length = 0; // (of a list that is not there no row can be clicked)
    if (lr.visible) {
      const right = lr.x + lr.w;
      const bottom = lr.y + lr.h;
      if (line) this.overlays.drawLine(ctx, line, lr.x, lr.y);
      else if (geneOn) drawGeneLegend(ctx, sim, gene, GENE_WORDS[GENES[gene]], right, bottom);
      else this.overlays.drawLegend(ctx, sim, ground, right, bottom);
    }
    if (mm.visible) {
      this.minimap.update(sim, this.terrain, this.fx, this.frame, time, mm.w, mm.h, dpr);
      this.minimap.draw(ctx, cam, sim, mm.x, mm.y, mm.w, mm.h);
    }
    if (cr.visible) this.drawConnectionsLegend(ctx, edges);

    const ms = performance.now() - t0;
    this.stats.drawMs = this.stats.drawMs > 0 ? this.stats.drawMs * 0.9 + ms * 0.1 : ms;
  }

  /** Nearest agent within `maxPx` screen pixels of a point (CSS px) beyond its drawn dot, or null (see pick.ts). */
  pickAgent(sim: Simulation, sx: number, sy: number, maxPx = PICK_PX): Agent | null {
    return this.pickAgents(sim, sx, sy, maxPx, 1)[0] ?? null;
  }

  /** Agents within `maxPx` screen pixels of a point, the one on top there first (at most `limit`): none under a legend. */
  pickAgents(sim: Simulation, sx: number, sy: number, maxPx = PICK_PX, limit = 8): Agent[] {
    for (const r of [this.legendRect, this.connectionsLegendRect, this.minimapRect]) if (r.visible && sx >= r.x && sx <= r.x + r.w && sy >= r.y && sy <= r.y + r.h) return [];
    return pickAgents(this.camera, sim.state.agents, sx, sy, maxPx, limit, this.motion.sync(sim), sim === this.lastSim ? this.drawnAt : undefined);
  }

  /**
   * Tribe whose row in the territory legend, camp or name on the map is within `reach` px of a point (CSS
   * px), or -1. For clicks and hints: a creature under the pointer should win over a camp, but not over what is
   * drawn on top of the creatures (`over`: names and legend rows only).
   */
  tribeAt(sx: number, sy: number, reach = 0, over = false): number {
    const row = this.legendRect.visible ? spotAt(this.overlays.rows, sx, sy) : -1;
    return row >= 0 ? row : spotAt(this.campLabels.spots, sx, sy, reach, over);
  }

  // ------------------------------------------------------------ lighting

  /** Light frost in winter and during strong cold (flat, very faint). */
  private drawFrost(ctx: CanvasRenderingContext2D, env: EnvState | undefined, WW: number, WH: number): void {
    if (!env) return;
    const s = env.season & 3;
    const p = Math.max(0, Math.min(1, env.seasonProgress || 0));
    let w = 0;
    if (s === 3) w = p > 0.7 ? 1 - (p - 0.7) / 0.3 : 1;
    else if (s === 2 && p > 0.7) w = (p - 0.7) / 0.3;
    const cold = env.tempOffset < -2 ? Math.min(0.06, -env.tempOffset * 0.005) : 0;
    const a = w * 0.05 + cold;
    if (a < 0.004) return;
    ctx.globalAlpha = a;
    ctx.fillStyle = PAL.text;
    ctx.fillRect(0, 0, WW, WH);
    ctx.globalAlpha = 1;
  }

  /**
   * Flat darkening of the world at night (no tint, vignette or gradient). On the way to a steady light it
   * only ever gets lighter, however fast the nights come. Returns how dark the map is, 0 to 1.
   */
  private drawNight(ctx: CanvasRenderingContext2D, env: EnvState | undefined, sim: Simulation, steady: boolean, WW: number, WH: number): number {
    const day = env && sim.state.config?.dayNight !== false && Number.isFinite(env.daylight) ? Math.max(0, Math.min(1, env.daylight)) : 1;
    let n = 1 - day;
    n = n * n * (3 - 2 * n);
    if (n < 0.01) n = 0;
    const [r, g, b, a] = NIGHT_WASH;
    const s = this.steady;
    const dark = n * a * (1 - s * s * (3 - 2 * s));
    this.dark = steady ? Math.min(dark, this.dark) : dark;
    if (this.dark < 0.005) return 0;
    ctx.fillStyle = `rgba(${r},${g},${b},${this.dark.toFixed(3)})`;
    ctx.fillRect(0, 0, WW, WH);
    return this.dark / a;
  }

  // ------------------------------------------------------------ camps and territory

  /** Half-size of a camp marker in world units (about 7 px on screen, less on a small map, growing with the land up close). */
  private campSize(z: number): number {
    return Math.max((7 - 2.5 * smallMap(z)) / z, 4.5);
  }

  /** A small hut in the tribe colour at each camp (world space). */
  private drawCamps(ctx: CanvasRenderingContext2D, sim: Simulation, z: number): void {
    const b = this.bounds;
    const px = 1 / z;
    const s = this.campSize(z);
    ctx.lineJoin = 'round';
    ctx.setLineDash(this.noDash);
    for (const t of sim.state.tribes) {
      if (t.extinctTick !== -1) continue;
      const x = t.homeX;
      const y = t.homeY;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < b.x0 - s || x > b.x1 + s || y < b.y0 - s || y > b.y1 + s) continue;
      ctx.beginPath();
      ctx.moveTo(x - s * 0.8, y + s * 0.72);
      ctx.lineTo(x - s * 0.8, y - s * 0.12);
      ctx.lineTo(x, y - s * 0.88);
      ctx.lineTo(x + s * 0.8, y - s * 0.12);
      ctx.lineTo(x + s * 0.8, y + s * 0.72);
      ctx.closePath();
      ctx.fillStyle = tribeColor(t.hue);
      ctx.fill();
      ctx.strokeStyle = tribeOutline(t.hue);
      ctx.lineWidth = Math.max(Math.min(1.5 * px, s * 0.24), s * 0.13);
      ctx.stroke();
      ctx.fillStyle = tribeOutline(t.hue);
      ctx.fillRect(x - s * 0.2, y + s * 0.18, s * 0.4, s * 0.54);
    }
  }

  /**
   * Territory edges of the visible tiles (close zoom, without the territory overlay): a thin line in each
   * tribe's colour on its own side of the border. Returns true when any edge was drawn.
   */
  private drawTerritoryEdges(ctx: CanvasRenderingContext2D, sim: Simulation, z: number): boolean {
    const world = sim.state.world;
    const W = world.width;
    const H = world.height;
    const ter = world.territory;
    if (!ter || ter.length !== W * H) return false;
    const ts = world.tileSize;
    const vr = this.viewRect;
    const tx0 = Math.max(0, Math.floor(vr.x0 / ts) - 1);
    const ty0 = Math.max(0, Math.floor(vr.y0 / ts) - 1);
    const tx1 = Math.min(W - 1, Math.floor(vr.x1 / ts) + 1);
    const ty1 = Math.min(H - 1, Math.floor(vr.y1 / ts) + 1);
    if (tx1 < tx0 || ty1 < ty0) return false;
    const segs = new Map<number, number[]>();
    const off = 1.6 / z;
    const push = (id: number, x0: number, y0: number, x1: number, y1: number) => {
      let v = segs.get(id);
      if (!v) {
        v = [];
        segs.set(id, v);
      }
      v.push(x0, y0, x1, y1);
    };
    let any = false;
    for (let ty = ty0; ty <= ty1; ty++) {
      const row = ty * W;
      for (let tx = tx0; tx <= tx1; tx++) {
        const id = ter[row + tx];
        if (tx + 1 < W) {
          const r = ter[row + tx + 1];
          if (r !== id) {
            const ex = (tx + 1) * ts;
            if (id >= 0) push(id, ex - off, ty * ts, ex - off, (ty + 1) * ts);
            if (r >= 0) push(r, ex + off, ty * ts, ex + off, (ty + 1) * ts);
            any = true;
          }
        }
        if (ty + 1 < H) {
          const d = ter[row + W + tx];
          if (d !== id) {
            const ey = (ty + 1) * ts;
            if (id >= 0) push(id, tx * ts, ey - off, (tx + 1) * ts, ey - off);
            if (d >= 0) push(d, tx * ts, ey + off, (tx + 1) * ts, ey + off);
            any = true;
          }
        }
      }
    }
    if (!any) return false;
    // solid and faint, so they never read as the dashed enemy lines
    ctx.lineCap = 'butt';
    ctx.lineWidth = 1 / z;
    ctx.setLineDash(this.noDash);
    ctx.globalAlpha = 0.55;
    let drawn = false;
    for (const [id, v] of segs) {
      if (!v.length) continue;
      const tr = sim.getTribe(id);
      if (!tr || tr.extinctTick !== -1) continue;
      ctx.strokeStyle = tribeColor(tr.hue);
      ctx.beginPath();
      for (let i = 0; i < v.length; i += 4) {
        ctx.moveTo(v[i], v[i + 1]);
        ctx.lineTo(v[i + 2], v[i + 3]);
      }
      ctx.stroke();
      drawn = true;
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash(this.noDash);
    return drawn;
  }

  // ------------------------------------------------------------ connections

  /**
   * Lines between agents with strong ties (world space, under the bodies). At close zoom: every mother and
   * child, close friends and bitter enemies among the visible agents (nearby pairs only, capped). At every
   * zoom: all of the selected agent's ties, drawn wider; the others are dimmed while an agent is selected.
   * Returns the number of lines drawn.
   */
  private drawConnections(ctx: CanvasRenderingContext2D, sim: Simulation, view: ViewOptions, sel: Agent | undefined, z: number): number {
    this.tieAgents.length = 0;
    this.tieKinds.length = 0;
    if (view.showConnections === false) return 0;
    const px = 1 / z;
    let count = 0;
    ctx.lineCap = 'round';
    ctx.setLineDash(this.noDash);
    if (z >= DETAIL_ZOOM) {
      const b = this.bounds;
      const agents = sim.state.agents;
      const vis = this.painter.vis;
      const { xs, ys } = this.painter;
      const at = this.motion;
      const n = this.painter.visN;
      const fam = new Path2D();
      const fr = new Path2D();
      const en = new Path2D();
      let nf = 0;
      let nr = 0;
      let ne = 0;
      const L2 = MAX_LINE * MAX_LINE;
      for (let k = 0; k < n && count < MAX_LINES; k++) {
        const a = agents[vis[k]];
        const ax = xs[k];
        const ay = ys[k];
        // family lines link a mother to her children that are not yet grown (adult kin show for the selected agent)
        const mid = a.parents && !isAdult(a) ? a.parents[0] : -1;
        if (mid >= 0) {
          const m = sim.getAgent(mid);
          if (m && m.x >= b.x0 && m.x <= b.x1 && m.y >= b.y0 && m.y <= b.y1 && (m.x - a.x) ** 2 + (m.y - a.y) ** 2 <= L2) {
            fam.moveTo(ax, ay);
            fam.lineTo(at.x(m), at.y(m));
            nf++;
            count++;
          }
        }
        const rels = a.relationships;
        if (!rels) continue;
        for (let i = 0; i < rels.length; i++) {
          const r = rels[i];
          const aff = r.affinity;
          const enemy = aff <= STRONG_ENEMY;
          if (!enemy && !(r.kin === 0 && aff >= STRONG_FRIEND)) continue;
          const o = sim.getAgent(r.id);
          if (!o || o.x < b.x0 || o.x > b.x1 || o.y < b.y0 || o.y > b.y1) continue;
          if ((o.x - a.x) ** 2 + (o.y - a.y) ** 2 > L2) continue;
          // a pair both sides list is drawn once, from the lower id
          if (a.id > o.id && strongTie(o, a.id)) continue;
          if (enemy) {
            en.moveTo(ax, ay);
            en.lineTo(at.x(o), at.y(o));
            ne++;
          } else {
            fr.moveTo(ax, ay);
            fr.lineTo(at.x(o), at.y(o));
            nr++;
          }
          count++;
        }
      }
      const dim = sel ? 0.3 : 1;
      if (nf) {
        ctx.globalAlpha = 0.8 * dim;
        ctx.strokeStyle = TIE.family;
        ctx.lineWidth = 1.3 * px;
        ctx.stroke(fam);
      }
      if (nr) {
        ctx.globalAlpha = 0.8 * dim;
        ctx.strokeStyle = TIE.friend;
        ctx.lineWidth = 1 * px;
        ctx.stroke(fr);
      }
      if (ne) {
        ctx.globalAlpha = 0.9 * dim;
        ctx.strokeStyle = TIE.enemy;
        ctx.lineWidth = 1.3 * px;
        ctx.lineCap = 'butt';
        this.dash[0] = 4 * px;
        this.dash[1] = 3 * px;
        ctx.setLineDash(this.dash);
        ctx.stroke(en);
        ctx.setLineDash(this.noDash);
        ctx.lineCap = 'round';
      }
      ctx.globalAlpha = 1;
    }
    if (sel && view.showRelations !== false) count += this.drawSelectedTies(ctx, sim, sel, z);
    return count;
  }

  /** The selected agent's family, friends and enemies: wide lines, flat lower alpha toward agents off screen. */
  private drawSelectedTies(ctx: CanvasRenderingContext2D, sim: Simulation, a: Agent, z: number): number {
    const ta = this.tieAgents;
    const tk = this.tieKinds;
    const seen = this.tieSeen;
    seen.clear();
    seen.add(a.id);
    const add = (id: number, kind: TieKind) => {
      if (id < 0 || seen.has(id)) return;
      const o = sim.getAgent(id);
      if (!o) return;
      seen.add(id);
      ta.push(o);
      tk.push(kind);
    };
    // personal grudges first (an enemy sibling is shown as an enemy), then family, then friends
    const rels = a.relationships ?? [];
    for (const r of rels) if (r.affinity <= ENEMY) add(r.id, ENEMIES);
    if (a.parents) {
      add(a.parents[0], FAMILY);
      add(a.parents[1], FAMILY);
    }
    if (a.children) for (const c of a.children) add(c, FAMILY);
    for (const r of rels) if (r.kin > 0) add(r.id, FAMILY);
    for (const r of rels) if (r.kin === 0 && r.affinity >= FRIEND) add(r.id, FRIENDS);
    if (!ta.length) return 0;
    const px = 1 / z;
    const vr = this.viewRect;
    const at = this.motion;
    const ax = at.x(a);
    const ay = at.y(a);
    for (let pass = 0; pass < 2; pass++) {
      // pass 0: ties to agents off screen (flat, lower alpha); pass 1: ties on screen
      for (let kind = 0; kind < 3; kind++) {
        ctx.beginPath();
        let any = false;
        for (let i = 0; i < ta.length; i++) {
          if (tk[i] !== kind) continue;
          const ox = at.x(ta[i]);
          const oy = at.y(ta[i]);
          const on = ox >= vr.x0 && ox <= vr.x1 && oy >= vr.y0 && oy <= vr.y1;
          if ((pass === 1) !== on) continue;
          ctx.moveTo(ax, ay);
          ctx.lineTo(ox, oy);
          any = true;
        }
        if (!any) continue;
        ctx.globalAlpha = pass === 0 ? 0.5 : 1;
        ctx.strokeStyle = TIE_COLOR[kind];
        ctx.lineWidth = (kind === FRIENDS ? 1.6 : 2) * px;
        if (kind === ENEMIES) {
          ctx.lineCap = 'butt';
          this.dash[0] = 5 * px;
          this.dash[1] = 3.5 * px;
          ctx.setLineDash(this.dash);
        }
        ctx.stroke();
        if (kind === ENEMIES) {
          ctx.setLineDash(this.noDash);
          ctx.lineCap = 'round';
        }
      }
    }
    ctx.globalAlpha = 1;
    return ta.length;
  }

  /** Rings around the selected agent's partners that are on screen (world space, over the bodies). */
  private drawPartnerRings(ctx: CanvasRenderingContext2D, z: number): void {
    const px = 1 / z;
    const ta = this.tieAgents;
    const tk = this.tieKinds;
    const vr = this.viewRect;
    ctx.setLineDash(this.noDash);
    for (let kind = 0; kind < 3; kind++) {
      ctx.beginPath();
      let any = false;
      for (let i = 0; i < ta.length; i++) {
        if (tk[i] !== kind) continue;
        const o = ta[i];
        const ox = this.motion.x(o);
        const oy = this.motion.y(o);
        if (ox < vr.x0 || ox > vr.x1 || oy < vr.y0 || oy > vr.y1) continue;
        const r = Math.max(agentRadius(o), MIN_DOT_PX * px) * 1.1 + 3 * px;
        ctx.moveTo(ox + r, oy);
        ctx.arc(ox, oy, r, 0, TAU);
        any = true;
      }
      if (!any) continue;
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = 3.2 * px;
      ctx.stroke();
      ctx.strokeStyle = TIE_COLOR[kind];
      ctx.lineWidth = 1.6 * px;
      ctx.stroke();
    }
  }

  /** Small dots at the edge of the map area where a tie of the selected agent leaves the view (screen space). */
  private drawTieMarkers(ctx: CanvasRenderingContext2D, a: Agent, vw: number, vh: number, ins: { top: number; right: number; bottom: number; left: number }): void {
    const ax = this.toSX(this.motion.x(a));
    const ay = this.toSY(this.motion.y(a));
    const m = 8;
    const L = ins.left + m;
    const T = ins.top + m;
    const R = vw - ins.right - m;
    const B = vh - ins.bottom - m;
    if (ax < L || ay < T || ax > R || ay > B) return;
    const ta = this.tieAgents;
    const tk = this.tieKinds;
    for (let i = 0; i < ta.length; i++) {
      const o = ta[i];
      const ox = this.toSX(this.motion.x(o));
      const oy = this.toSY(this.motion.y(o));
      if (ox >= L && oy >= T && ox <= R && oy <= B) continue;
      // clip the segment a→o to the inset map area
      const dx = ox - ax;
      const dy = oy - ay;
      let t = 1;
      if (dx > 0) t = Math.min(t, (R - ax) / dx);
      else if (dx < 0) t = Math.min(t, (L - ax) / dx);
      if (dy > 0) t = Math.min(t, (B - ay) / dy);
      else if (dy < 0) t = Math.min(t, (T - ay) / dy);
      const ex = ax + dx * t;
      const ey = ay + dy * t;
      ctx.beginPath();
      ctx.arc(ex, ey, 3.5, 0, TAU);
      ctx.fillStyle = TIE_COLOR[tk[i]];
      ctx.fill();
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  /**
   * Legend for the lines on the map, above the minimap (screen space), while connection lines are drawn:
   * the three connection styles, plus the territory edge when territory edges are on the map too.
   */
  private placeConnectionsLegend(
    ctx: CanvasRenderingContext2D,
    lines: boolean,
    edges: boolean,
    ins: { top: number; right: number; bottom: number; left: number },
    vh: number,
  ): void {
    const r = this.connectionsLegendRect;
    r.visible = false;
    if (!lines) return;
    const { pad, row, title } = TIES_LEGEND;
    ctx.font = `400 11px ${FONT}`;
    let tw = ctx.measureText('Enemies').width;
    if (edges) tw = Math.max(tw, ctx.measureText(EDGE_LABEL).width);
    r.w = Math.max(112, Math.ceil(pad + 30 + tw + pad + 2));
    r.h = pad * 2 + title + row * (3 + (edges ? 1 : 0)) + (edges ? TIES_LEGEND.gap : 0);
    const mm = this.minimap.rect;
    const bottom = mm.visible ? mm.y - 4 - 8 : vh - ins.bottom - 14;
    r.x = ins.left + 14 - (mm.visible ? 4 : 0);
    r.y = bottom - r.h;
    r.visible = r.y >= ins.top + 8;
  }

  private drawConnectionsLegend(ctx: CanvasRenderingContext2D, edges: boolean): void {
    const { pad, row, title, gap } = TIES_LEGEND;
    const { x, y, w, h } = this.connectionsLegendRect;
    flatPanel(ctx, x, y, w, h);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = `600 11px ${FONT}`;
    ctx.fillStyle = PAL.text;
    ctx.fillText('Connections', x + pad, y + pad + 6);
    const labels = ['Family', 'Friends', 'Enemies'];
    ctx.font = `400 11px ${FONT}`;
    for (let i = 0; i < 3; i++) {
      const yy = y + pad + title + row * i + row / 2 + 1;
      ctx.beginPath();
      ctx.moveTo(x + pad, yy);
      ctx.lineTo(x + pad + 22, yy);
      ctx.strokeStyle = TIE_COLOR[i];
      ctx.lineWidth = i === FRIENDS ? 1.2 : 1.8;
      if (i === ENEMIES) {
        ctx.lineCap = 'butt';
        this.dash[0] = 4;
        this.dash[1] = 3;
        ctx.setLineDash(this.dash);
      } else ctx.lineCap = 'round';
      ctx.stroke();
      ctx.setLineDash(this.noDash);
      ctx.fillStyle = PAL.muted;
      ctx.fillText(labels[i], x + pad + 30, yy);
    }
    if (edges) {
      // a short run of tile edges, the shape territory edges have on the map
      const yy = y + pad + title + row * 3 + gap + row / 2 + 1;
      const x0 = Math.round(x + pad) + 0.5;
      const y0 = Math.round(yy) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x0, y0 + 4);
      ctx.lineTo(x0 + 7, y0 + 4);
      ctx.lineTo(x0 + 7, y0);
      ctx.lineTo(x0 + 15, y0);
      ctx.lineTo(x0 + 15, y0 - 4);
      ctx.lineTo(x0 + 22, y0 - 4);
      ctx.strokeStyle = PAL.muted;
      ctx.lineWidth = 1;
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
      ctx.stroke();
      ctx.font = `400 11px ${FONT}`;
      ctx.fillStyle = PAL.muted;
      ctx.fillText(EDGE_LABEL, x + pad + 30, yy);
    }
    ctx.textBaseline = 'alphabetic';
  }

  // ------------------------------------------------------------ selection

  private updateTrail(sel: Agent | undefined): void {
    if (!sel) {
      this.trailId = -1;
      this.trailLen = 0;
      return;
    }
    const tr = this.trail;
    const x = this.motion.x(sel);
    const y = this.motion.y(sel);
    if (sel.id !== this.trailId) {
      this.trailId = sel.id;
      this.trailLen = 0;
      this.trailHead = 0;
    }
    if (this.trailLen > 0) {
      const li = ((this.trailHead - 1 + TRAIL_N) % TRAIL_N) * 2;
      const dx = x - tr[li];
      const dy = y - tr[li + 1];
      const d2 = dx * dx + dy * dy;
      if (d2 > 80 * 80) this.trailLen = 0; // teleported
      else if (d2 < 1.5 * 1.5) return;
    }
    tr[this.trailHead * 2] = x;
    tr[this.trailHead * 2 + 1] = y;
    this.trailHead = (this.trailHead + 1) % TRAIL_N;
    if (this.trailLen < TRAIL_N) this.trailLen++;
  }

  /** Vision radius, trail and planned route of the selected agent (world space, under the agents). */
  private drawSelectionWorld(ctx: CanvasRenderingContext2D, a: Agent, view: ViewOptions, z: number): void {
    const px = 1 / z;
    const ax = this.motion.x(a);
    const ay = this.motion.y(a);
    if (view.showVision && a.traits && a.traits.perception > 0) {
      const R = a.traits.perception;
      ctx.beginPath();
      ctx.arc(ax, ay, R, 0, TAU);
      ctx.globalAlpha = 0.05;
      ctx.fillStyle = PAL.text;
      ctx.fill();
      ctx.globalAlpha = 0.6;
      ctx.strokeStyle = PAL.text;
      ctx.lineWidth = px;
      this.dash[0] = 5 * px;
      this.dash[1] = 4 * px;
      ctx.setLineDash(this.dash);
      ctx.stroke();
      ctx.setLineDash(this.noDash);
      ctx.globalAlpha = 1;
    }
    if (view.showTrails && this.trailLen > 1) {
      // where it has been: a light line, fainter toward the older end (flat steps)
      const tr = this.trail;
      const n = this.trailLen;
      const start = (this.trailHead - n + TRAIL_N) % TRAIL_N;
      ctx.strokeStyle = PAL.text;
      ctx.lineWidth = 1.5 * px;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      const chunks = 4;
      for (let c = 0; c < chunks; c++) {
        const i0 = Math.floor((c * (n - 1)) / chunks);
        const i1 = Math.floor(((c + 1) * (n - 1)) / chunks);
        if (i1 <= i0) continue;
        ctx.globalAlpha = 0.18 + 0.14 * c;
        ctx.beginPath();
        for (let i = i0; i <= i1; i++) {
          const k = ((start + i) % TRAIL_N) * 2;
          if (i === i0) ctx.moveTo(tr[k], tr[k + 1]);
          else ctx.lineTo(tr[k], tr[k + 1]);
        }
        if (c === chunks - 1) ctx.lineTo(ax, ay);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    // planned route (around a river via a ford, round a lake or wall): the remaining waypoints, then the goal
    const rt = a.route;
    // (only while the agent is actually on the move: a route left over after arriving is not shown)
    if (view.showTrails && rt && !rt.fail && rt.pts.length >= 2 && rt.i < rt.pts.length && (a.vx !== 0 || a.vy !== 0)) {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      for (let k = rt.i; k + 1 < rt.pts.length; k += 2) ctx.lineTo(rt.pts[k], rt.pts[k + 1]);
      ctx.lineTo(rt.gx, rt.gy);
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = 3.2 * px;
      ctx.globalAlpha = 0.45;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = PAL.ochre;
      ctx.lineWidth = 1.6 * px;
      this.dash[0] = 6 * px;
      this.dash[1] = 4 * px;
      ctx.setLineDash(this.dash);
      ctx.stroke();
      ctx.setLineDash(this.noDash);
      ctx.fillStyle = PAL.ochre;
      ctx.beginPath();
      for (let k = rt.i; k + 1 < rt.pts.length - 2; k += 2) {
        ctx.moveTo(rt.pts[k] + 2.4 * px, rt.pts[k + 1]);
        ctx.arc(rt.pts[k], rt.pts[k + 1], 2.4 * px, 0, TAU);
      }
      ctx.fill();
      ctx.beginPath(); // goal marker
      ctx.arc(rt.gx, rt.gy, 4.5 * px, 0, TAU);
      ctx.strokeStyle = PAL.ochre;
      ctx.lineWidth = 1.6 * px;
      ctx.stroke();
    }
  }

  /** Ring around the hovered (light) or selected (ochre) agent (screen space). */
  private drawRing(ctx: CanvasRenderingContext2D, a: Agent, selected: boolean): void {
    const sx = this.toSX(this.motion.x(a));
    const sy = this.toSY(this.motion.y(a));
    const vw = this.camera.viewW;
    const vh = this.camera.viewH;
    if (sx < -40 || sy < -40 || sx > vw + 40 || sy > vh + 40) return;
    const rs = Math.max(MIN_DOT_PX, agentRadius(a) * this.camZ) * 1.1;
    ctx.setLineDash(this.noDash);
    ctx.beginPath();
    ctx.arc(sx, sy, rs + (selected ? 4.5 : 3.5), 0, TAU);
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = selected ? 4.4 : 3.4;
    ctx.stroke();
    ctx.strokeStyle = selected ? PAL.ochre : PAL.text;
    ctx.lineWidth = selected ? 2.2 : 1.4;
    ctx.stroke();
  }

  private drawBrush(ctx: CanvasRenderingContext2D, br: NonNullable<ViewOptions['brush']>, z: number): void {
    if (!Number.isFinite(br.x) || !Number.isFinite(br.y)) return;
    const px = 1 / z;
    const R = Math.max(0.5, br.radius || 0);
    ctx.setLineDash(this.noDash);
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.arc(br.x, br.y, R, 0, TAU);
    const c = 4 * px;
    ctx.moveTo(br.x - c, br.y);
    ctx.lineTo(br.x + c, br.y);
    ctx.moveTo(br.x, br.y - c);
    ctx.lineTo(br.x, br.y + c);
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = 3 * px;
    ctx.stroke();
    ctx.globalAlpha = 0.95;
    ctx.strokeStyle = PAL.text;
    ctx.lineWidth = px;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

/** True when `o` counts `id` as a close friend (not kin) or a bitter enemy (the network thresholds). */
function strongTie(o: Agent, id: number): boolean {
  const rels = o.relationships;
  if (!rels) return false;
  for (let i = 0; i < rels.length; i++) {
    const r = rels[i];
    if (r.id !== id) continue;
    return r.affinity <= STRONG_ENEMY || (r.kin === 0 && r.affinity >= STRONG_FRIEND);
  }
  return false;
}
