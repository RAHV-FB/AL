// OWNER: story page. The pictures of the story: the map as it is now, the population chart with the events marked,
// and the whole page as one tall picture (PNG). The chart's geometry is pure and shared by the page (SVG) and the
// picture (canvas), so both show the same thing.
import { AgentPainter } from '../render/agents';
import { Renderer, type ViewOptions } from '../render/renderer';
import { tribeColor, tribeMark, tribeMarkPath } from '../render/colors';
import { expressTraits } from '../sim/genetics';
import { recordOf } from '../sim/lifelog';
import type { Simulation } from '../sim/simulation';
import type { Agent, AgentId } from '../sim/types';
import { niceTicks } from './charts';
import { fmtInt } from './dom';
import type { Point } from './story-base';

/** Colors of the paper: dark ink on a warm white, one green for the line of the chart, and the plain ground of a portrait. */
export const PAPER = { sheet: '#fdfcf9', ink: '#24211c', soft: '#5c564a', line: '#d8d2c4', lead: '#a79f8d', green: '#3f6d35', wash: 'rgba(63,109,53,0.1)', ground: '#b9b29d' } as const;
/** A book face on every system; the names come first on Apple, Windows, Linux and Android in that order. */
export const SERIF = '"Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua",Cambria,"Noto Serif",Georgia,serif';

// ------------------------------------------------------------------ the map

/** What a picture needs of a creature. */
type Sitter = Pick<Agent, 'id' | 'alive' | 'x' | 'y' | 'heading' | 'age' | 'traits' | 'health' | 'carried' | 'action' | 'infection' | 'tribeId'>;

/** The same world with the sun up, and with nobody in it but `who`, if given, nor the numbers of a strike over it. Everything else is read from the simulation itself. */
function byDay(sim: Simulation, who?: Sitter): Simulation {
  const { state } = sim;
  return Object.create(sim, {
    state: { value: { ...state, env: { ...state.env, daylight: 1 }, ...(who ? { agents: [who], disasters: [] } : {}) } },
    ...(who ? { getAgent: { value: (id: AgentId) => (id === who.id ? who : undefined) } } : {}),
  }) as Simulation;
}

/**
 * The world as it is now, by day and without tools, `width` pixels wide. `cssWidth`: how wide it will be shown, so
 * that names and creatures come out as large as they are on the map in the app. `at`: only the part around a creature, with
 * nobody else on it, `ratio` times as high as it is wide.
 */
export function mapPicture(sim: Simulation, width: number, cssWidth: number, view: Partial<ViewOptions> = {}, at?: { who: Sitter; zoom: number; ratio: number }): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width);
  const ratio = at?.ratio ?? sim.worldH / sim.worldW;
  canvas.height = Math.round(width * ratio);
  const r = new Renderer(canvas);
  r.destroy(); // it is never on screen: nothing to watch
  const cam = r.camera;
  cam.viewW = cssWidth;
  cam.viewH = cssWidth * ratio;
  cam.setWorld(sim.worldW, sim.worldH);
  cam.fit(sim.worldW, sim.worldH);
  cam.zoom = cam.targetZoom = at?.zoom ?? cam.viewW / sim.worldW; // fit() leaves a margin: a picture needs none
  if (at) {
    cam.x = at.who.x;
    cam.y = at.who.y;
  }
  const day = byDay(sim, at?.who);
  const v: ViewOptions = { overlay: 'none', selectedId: -1, hoverId: -1, showVision: false, showTrails: false, showRelations: false, showConnections: false, showCamps: true, showLabels: false, brush: null, showMinimap: false, showLegend: false, ...view };
  // twice: marks of disasters fade in after the first frame
  r.render(day, v, 0);
  r.render(day, v, 4000);
  return canvas;
}

// ------------------------------------------------------------------ the portrait of a creature

/** What is known of its looks: it lives, all of it was kept when it died, or, long after, only its color is left. */
export type Likeness = 'living' | 'kept' | 'color';

/** Someone who stands there and looks up at the reader, a little to the side. */
const POSE = { alive: true, heading: 1.15, carried: 0, action: 'idle', infection: 0 } as const;

/**
 * Who sits for the portrait of a creature: itself, or, after its death, what was kept of it: the body its genes gave
 * it, as large as it had grown, in the color of its tribe and where it died. Null when there is no record of it.
 */
export function sitterOf(sim: Simulation, id: AgentId): { who: Sitter; known: Likeness } | null {
  const a = sim.getAgent(id);
  if (a) return { who: a, known: 'living' };
  const rec = recordOf(sim, id);
  if (!rec) return null;
  const kept = rec.story;
  // without its genes: a grown body of middling size, in the color that is on record for everybody
  const traits = kept ? expressTraits(kept.genes) : { ...expressTraits([]), hue: rec.hue };
  const age = kept ? rec.deathTick - rec.birthTick : traits.maturityAge;
  return { who: { ...POSE, id, traits, age, health: traits.maxHealth, tribeId: rec.tribeId, x: kept?.x ?? 0, y: kept?.y ?? 0 }, known: kept ? 'kept' : 'color' };
}

/**
 * A creature from close by, as on the map: the ground around it, `across` world units from side to side, and nobody
 * else. Where only its color is known there is no place either, so it stands on plain ground. Null: not on record.
 */
export function portraitOf(sim: Simulation, id: AgentId, width: number, cssWidth: number, ratio: number, across: number): HTMLCanvasElement | null {
  const it = sitterOf(sim, id);
  if (!it) return null;
  const zoom = cssWidth / across;
  if (it.known !== 'color') return mapPicture(sim, width, cssWidth, { showCamps: false }, { who: it.who, zoom, ratio });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width);
  canvas.height = Math.round(width * ratio);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = PAPER.ground;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const px = width / across;
  ctx.setTransform(px, 0, 0, px, canvas.width / 2, canvas.height / 2);
  const painter = new AgentPainter();
  const alone = byDay(sim, it.who);
  painter.collect(alone, zoom, -across, -across, across, across);
  painter.draw(ctx, alone, zoom);
  return canvas;
}

// ------------------------------------------------------------------ the chart

export interface ChartBox {
  w: number;
  h: number;
  /** Room for the numbers on the left and for the last value on the right. */
  left: number;
  right: number;
  /** Room for the numbered events above and for the days below. */
  top: number;
  bottom: number;
  /** Least distance between the centers of two event numbers. */
  gap: number;
  /** Rough width of a day label. */
  label: number;
}

export interface ChartMark {
  n: number;
  /** The event on the line. */
  x: number;
  y: number;
  /** Center of its number in the row above. */
  cx: number;
}

export interface ChartShape {
  box: ChartBox;
  line: [number, number][];
  yTicks: { y: number; label: string }[];
  xTicks: { x: number; label: string; align: 'start' | 'middle' | 'end' }[];
  marks: ChartMark[];
  /** Creatures alive now, written at the end of the line. */
  end: string;
  x(tick: number): number;
  y(population: number): number;
}

/** Spread sorted positions so that neighbors are at least `gap` apart, moving them as little as possible, within lo..hi. */
export function spread(xs: readonly number[], gap: number, lo: number, hi: number): number[] {
  // positions less their place in the row must not fall: pool neighbors that do (isotonic regression)
  const pools: { sum: number; n: number }[] = [];
  xs.forEach((x, i) => {
    pools.push({ sum: x - i * gap, n: 1 });
    while (pools.length > 1) {
      const b = pools[pools.length - 1];
      const a = pools[pools.length - 2];
      if (a.sum / a.n <= b.sum / b.n) break;
      a.sum += b.sum;
      a.n += b.n;
      pools.pop();
    }
  });
  const top = Math.max(lo, hi - (xs.length - 1) * gap);
  return pools.flatMap((p) => Array.from({ length: p.n }, () => Math.max(lo, Math.min(top, p.sum / p.n)))).map((z, i) => z + i * gap);
}

/** The whole numbers of days between two labels of the time axis. */
const DAY_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];

/**
 * Where everything goes. `dayAt`: calendar position of a tick (its whole part is the day the clock shows). The first
 * and the last day always have a label, the days between them where there is room.
 */
export function chartShape(series: readonly Point[], events: readonly { n: number; tick: number; population: number }[], dayAt: (tick: number) => number, box: ChartBox): ChartShape {
  const x0 = box.left;
  const x1 = box.w - box.right;
  const y0 = box.h - box.bottom;
  const y1 = box.top;
  const t0 = series[0].tick;
  const t1 = Math.max(t0 + 1, series[series.length - 1].tick);
  const most = series.reduce((m, p) => Math.max(m, p.population), 0);
  const scale = niceTicks(0, Math.max(4, most), 3);
  const x = (t: number): number => x0 + ((x1 - x0) * (Math.max(t0, Math.min(t1, t)) - t0)) / (t1 - t0);
  const y = (v: number): number => y0 - ((y0 - y1) * v) / scale.max;
  // at most four points in every column of pixels: the first, the lowest, the highest and the last
  const line: [number, number][] = [];
  let col: { x: number; p: Point }[] = [];
  const flush = (): void => {
    if (!col.length) return;
    const low = col.reduce((a, b) => (b.p.population < a.p.population ? b : a));
    const high = col.reduce((a, b) => (b.p.population > a.p.population ? b : a));
    for (const c of [...new Set([col[0], low, high, col[col.length - 1]])].sort((a, b) => a.p.tick - b.p.tick)) line.push([c.x, y(c.p.population)]);
    col = [];
  };
  for (const p of series) {
    const px = x(p.tick);
    if (col.length && Math.floor(px) !== Math.floor(col[0].x)) flush();
    col.push({ x: px, p });
  }
  flush();

  const first = Math.floor(dayAt(t0) + 1e-9);
  const last = Math.floor(dayAt(t1) + 1e-9);
  const xTicks: ChartShape['xTicks'] = [{ x: x0, label: `Day ${fmtInt(first)}`, align: 'start' }];
  const perDay = (x1 - x0) / Math.max(1e-9, dayAt(t1) - dayAt(t0));
  const step = DAY_STEPS.find((s) => s * perDay >= 1.35 * box.label) ?? DAY_STEPS[DAY_STEPS.length - 1];
  for (let d = Math.ceil((first + 1) / step) * step; d < last; d += step) {
    const at = x0 + (d - dayAt(t0)) * perDay; // where that day begins
    if (at > x0 + 1.4 * box.label && at < x1 - 1.4 * box.label) xTicks.push({ x: at, label: fmtInt(d), align: 'middle' });
  }
  if (last > first && x1 - x0 > 2.2 * box.label) xTicks.push({ x: x1, label: `Day ${fmtInt(last)}`, align: 'end' });

  const at = events.map((e) => x(e.tick));
  const cx = spread(at, box.gap, x0 + box.gap / 2, box.w - box.gap / 2);
  return { box, line, yTicks: scale.ticks.map((v) => ({ y: y(v), label: fmtInt(v) })), xTicks, marks: events.map((e, i) => ({ n: e.n, x: at[i], y: y(e.population), cx: cx[i] })), end: fmtInt(series[series.length - 1].population), x, y };
}

// ------------------------------------------------------------------ a tall picture: type and columns on a canvas

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  color?: string;
}

/** Writes from top to bottom. The first pass (draw = false) only measures, so that the picture can be given its height. */
export class Sheet {
  y = 0;

  constructor(
    readonly ctx: CanvasRenderingContext2D,
    readonly w: number,
    readonly margin: number,
    private readonly draw: boolean,
  ) {
    ctx.textBaseline = 'alphabetic';
  }

  private font(run: Run, size: number): string {
    return `${run.italic ? 'italic ' : ''}${run.bold ? '600 ' : ''}${size}px ${SERIF}`;
  }

  /** A paragraph of runs in one size, wrapped to `width` from `x`. Returns its height; `this.y` moves below it. */
  text(runs: string | readonly Run[], size: number, o: { x?: number; width?: number; lead?: number; color?: string; align?: 'left' | 'right' | 'center'; after?: number } = {}): number {
    const { ctx } = this;
    const x = o.x ?? this.margin;
    const width = o.width ?? this.w - this.margin - x;
    const lead = Math.round(size * (o.lead ?? 1.45));
    const list = typeof runs === 'string' ? [{ text: runs }] : runs;
    const lines: { items: { text: string; run: Run; x: number }[]; w: number }[] = [{ items: [], w: 0 }];
    for (const run of list) {
      ctx.font = this.font(run, size);
      for (const word of run.text.match(/\s+|[^\s]+/g) ?? []) {
        const w = ctx.measureText(word).width;
        let line = lines[lines.length - 1];
        const blank = /^\s+$/.test(word);
        if (!blank && line.w + w > width && line.items.length) {
          line = { items: [], w: 0 };
          lines.push(line);
        }
        if (blank && !line.items.length) continue;
        line.items.push({ text: word, run, x: line.w });
        line.w += w;
      }
    }
    const top = this.y;
    lines.forEach((line, i) => {
      const last = line.items[line.items.length - 1];
      if (last && /^\s+$/.test(last.text)) line.w = last.x;
      const from = o.align === 'right' ? x + width - line.w : o.align === 'center' ? x + (width - line.w) / 2 : x;
      const base = top + lead * i + Math.round(lead / 2 + size * 0.33);
      if (!this.draw) return;
      for (const it of line.items) {
        ctx.font = this.font(it.run, size);
        ctx.fillStyle = it.run.color ?? o.color ?? PAPER.ink;
        ctx.fillText(it.text, from + it.x, base);
      }
    });
    const height = lead * lines.length;
    this.y = top + height + (o.after ?? 0);
    return height;
  }

  /** A column of this sheet, from the present height down: a sheet of its own, `width` wide from `x` on. */
  column(x: number, width: number): Sheet {
    const c = new Sheet(this.ctx, 2 * x + width, x, this.draw);
    c.y = this.y;
    return c;
  }

  rule(after = 0): void {
    if (this.draw) {
      this.ctx.fillStyle = PAPER.line;
      this.ctx.fillRect(this.margin, Math.round(this.y), this.w - 2 * this.margin, 2);
    }
    this.y += 2 + after;
  }

  /** Something drawn by hand, `height` tall. */
  block(height: number, paint: (ctx: CanvasRenderingContext2D, y: number) => void, after = 0): void {
    if (this.draw) {
      this.ctx.save();
      paint(this.ctx, this.y);
      this.ctx.restore();
    }
    this.y += height + after;
  }
}

/** Lay a picture out once to measure it and once to draw it. */
export function tallPicture(width: number, margin: number, write: (s: Sheet) => void): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 8;
  canvas.height = 8;
  const probe = new Sheet(canvas.getContext('2d')!, width, margin, false);
  write(probe);
  canvas.width = width;
  canvas.height = Math.ceil(probe.y);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = PAPER.sheet;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  write(new Sheet(ctx, width, margin, true));
  return canvas;
}

/** How tall it will be, without painting anything. */
export function tallHeight(width: number, margin: number, write: (s: Sheet) => void): number {
  const probe = new Sheet(document.createElement('canvas').getContext('2d')!, width, margin, false);
  write(probe);
  return Math.ceil(probe.y);
}

/** A tribe's mark on paper: its shape and color with a dark edge. */
export function paintMark(ctx: CanvasRenderingContext2D, hue: number, x: number, y: number, r: number): void {
  tribeMarkPath(ctx, tribeMark(hue), x, y, r);
  ctx.fillStyle = tribeColor(hue);
  ctx.fill();
  ctx.lineWidth = Math.max(1, r * 0.16);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = PAPER.ink;
  ctx.stroke();
}

/** The chart on a canvas, with its top left corner at (ox, oy). `k`: size of one unit of the page in pixels. */
export function paintChart(ctx: CanvasRenderingContext2D, c: ChartShape, ox: number, oy: number, k: number): void {
  const { box } = c;
  const type = (size: number, bold = false): string => `${bold ? '600 ' : ''}${size * k}px ${SERIF}`;
  ctx.translate(ox, oy);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const right = box.w - box.right;
  ctx.fillStyle = PAPER.line;
  for (const t of c.yTicks) ctx.fillRect(box.left, Math.round(t.y), right - box.left, Math.max(1, Math.round(k)));
  ctx.fillStyle = PAPER.soft;
  ctx.font = type(13);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  for (const t of c.yTicks) ctx.fillText(t.label, box.left - 8 * k, t.y);
  ctx.textBaseline = 'alphabetic';
  for (const t of c.xTicks) {
    ctx.textAlign = t.align === 'middle' ? 'center' : t.align;
    ctx.fillText(t.label, t.x, box.h - 5 * k);
  }
  // area and line
  const base = box.h - box.bottom;
  ctx.beginPath();
  ctx.moveTo(c.line[0][0], base);
  for (const [x, y] of c.line) ctx.lineTo(x, y);
  ctx.lineTo(c.line[c.line.length - 1][0], base);
  ctx.closePath();
  ctx.fillStyle = PAPER.wash;
  ctx.fill();
  // from each number down to its place on the line
  ctx.strokeStyle = PAPER.lead;
  ctx.lineWidth = k;
  for (const m of c.marks) {
    ctx.beginPath();
    ctx.moveTo(m.cx, NUMBER_R * 2 * k + k);
    ctx.lineTo(m.x, box.top - 6 * k);
    ctx.lineTo(m.x, m.y);
    ctx.stroke();
  }
  ctx.beginPath();
  c.line.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.strokeStyle = PAPER.green;
  ctx.lineWidth = 2 * k;
  ctx.stroke();
  for (const m of c.marks) {
    ctx.beginPath();
    ctx.arc(m.x, m.y, 6 * k, 0, Math.PI * 2);
    ctx.fillStyle = PAPER.sheet;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(m.x, m.y, 4 * k, 0, Math.PI * 2);
    ctx.fillStyle = PAPER.green;
    ctx.fill();
    paintNumber(ctx, m.n, m.cx, NUMBER_R * k + k, k);
  }
  const [ex, ey] = c.line[c.line.length - 1];
  ctx.fillStyle = PAPER.ink;
  ctx.font = type(14, true);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(c.end, ex + 9 * k, Math.min(ey, base - 7 * k));
  ctx.textBaseline = 'alphabetic';
}

/** Radius of a numbered circle, in units of the page. */
export const NUMBER_R = 11;

/** A small circle with the number of an event. */
export function paintNumber(ctx: CanvasRenderingContext2D, n: number, x: number, y: number, k: number): void {
  ctx.beginPath();
  ctx.arc(x, y, NUMBER_R * k, 0, Math.PI * 2);
  ctx.fillStyle = PAPER.sheet;
  ctx.fill();
  ctx.lineWidth = 1.2 * k;
  ctx.strokeStyle = PAPER.ink;
  ctx.stroke();
  ctx.fillStyle = PAPER.ink;
  ctx.font = `600 ${13 * k}px ${SERIF}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(n), x, y + 0.8 * k);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}
