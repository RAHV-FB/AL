/**
 * Dependency-free Canvas2D chart toolkit (OWNER: Analytics).
 *
 * - DPR-aware, themed from the app's CSS tokens (dark by default), recessive grid and axes,
 *   flat fills only (no gradients, no glow).
 * - Two stacked canvases per chart: the data layer is redrawn only when data
 *   changes (setData with a new key) or on resize; the hover layer (crosshair,
 *   markers) + an HTML tooltip redraw on pointer move only.
 * - Hidden charts (zero size) skip drawing and repaint when they become visible.
 *
 * Charts: LineChart (multi-series, optional ±band / area fill / reference lines),
 * StackedAreaChart, BarChart (vertical histogram or horizontal ranked bars),
 * Heatmap (x = time, y = value bins, colour = density) and Sparkline.
 */

import { chartSummary, describeTrend, liveRegion, usingPointer } from './a11y';
import { MARK_SHAPES, groupMarks, markWeight, type MarkGroup, type MarkKind } from './marks';

export interface ChartTheme {
  panel: string;
  text: string;
  muted: string;
  grid: string;
  axis: string;
  accent: string;
  /** Marks on the time axis: what happened in the world, and what the user did. */
  mark: string;
  mine: string;
  font: string;
  /** Size of text, marks and lines: 1 in the side panel, more where a chart is shown large. */
  scale: number;
  /** Another background (picture.ts): the color to use there for a chart's own color, and the heat map's ramp. */
  ink?(color: string): string;
  ramp?: string[];
}
const inked = (th: ChartTheme, color: string): string => th.ink?.(color) ?? color;

/**
 * Categorical slots from the app palette, used in fixed order: sage, ochre, rust, water, sand, moss, clay,
 * slate. Series within one chart use slots far apart in hue and lightness (see SERIES in analytics.ts).
 */
export const PALETTE = ['#8fb573', '#d6a648', '#cf5b45', '#6f9fc2', '#c8b48a', '#5e8c4a', '#a5694f', '#8b98a3'];
/** Named access to the palette slots. */
export const COLORS = {
  sage: PALETTE[0],
  ochre: PALETTE[1],
  rust: PALETTE[2],
  water: PALETTE[3],
  sand: PALETTE[4],
  moss: PALETTE[5],
  clay: PALETTE[6],
  slate: PALETTE[7],
} as const;
/** Sequential ramp for densities: near zero recedes into the background (--bg), through moss to sand. */
export const HEAT_RAMP = ['#131210', '#253021', '#3b5530', '#5e8c4a', '#97a874', '#c8b48a'];

/** Colour of the line drawn over a heatmap (the gene mean). */
const HEAT_LINE = '#e8e3d8';

export const fontOf = (scale: number): string => `${10.5 * scale}px system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, sans-serif`;

export function readTheme(el: Element): ChartTheme {
  const cs = getComputedStyle(el);
  const v = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb;
  const scale = Math.max(1, Number(v('--an-scale', '1')) || 1);
  return {
    panel: v('--panel', '#1c1b18'),
    text: v('--text', '#e8e3d8'),
    muted: v('--muted', '#b8b2a3'),
    grid: v('--border', '#302e29'),
    axis: v('--border-2', '#3e3b34'),
    accent: v('--accent', '#8fb573'),
    mark: v('--faint', '#a8a293'),
    mine: v('--ochre', '#d6a648'),
    font: fontOf(scale),
    scale,
  };
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

/** Compact number formatting: 1234 → 1.2k, 0.123 → 0.12. */
export function formatNum(v: number): string {
  if (!Number.isFinite(v)) return 'n/a';
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M';
  if (a >= 1e4) return (v / 1e3).toFixed(a % 1000 === 500 ? 1 : 0) + 'k'; // an axis line at 12,500 or 1,250 is not one at 13k or 1.3k
  if (a >= 1e3) return (v / 1e3).toFixed(a % 100 === 50 ? 2 : 1) + 'k';
  if (Number.isInteger(v)) return String(v);
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  return v.toFixed(2).replace(/\.?0+$/, '') || '0';
}

/** A value in full, for readouts, legends and screen readers: 12,345, 200.5, 0.12. */
export function formatValue(v: number): string {
  if (!Number.isFinite(v)) return 'n/a';
  if (Number.isInteger(v) || Math.abs(v) >= 1000) return Math.round(v).toLocaleString('en-US');
  return String(Number(v.toFixed(Math.abs(v) >= 10 ? 1 : 2)));
}

export function formatPct(v: number): string {
  return Number.isFinite(v) ? `${Math.round(v * 100)}%` : 'n/a';
}

/** A "nice" step (1, 2, 2.5, 5 × 10^k) splitting `range` into about `target` intervals. */
export function niceStep(range: number, target: number): number {
  if (!(range > 0)) return 1;
  const raw = range / Math.max(1, target);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = norm < 1.5 ? 1 : norm < 2.25 ? 2 : norm < 3.5 ? 2.5 : norm < 7.5 ? 5 : 10;
  return step * mag;
}

/** Nice ticks covering [min,max]. With `extend`, the domain is widened to the outer ticks. `whole`: no half creatures. */
export function niceTicks(min: number, max: number, target = 4, extend = true, whole = false): { min: number; max: number; ticks: number[] } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    min = 0;
    max = 1;
  }
  if (max <= min) max = min + (Math.abs(min) > 0 ? Math.abs(min) * 0.1 : 1);
  const nice = niceStep(max - min, target);
  const step = whole && nice < 5 ? Math.max(1, Math.ceil(nice)) : nice;
  const lo = extend ? Math.floor(min / step + 1e-9) * step : Math.ceil(min / step - 1e-9) * step;
  const hi = extend ? Math.ceil(max / step - 1e-9) * step : Math.floor(max / step + 1e-9) * step;
  const ticks: number[] = [];
  const dec = Math.max(0, -Math.floor(Math.log10(step)) + 2);
  for (let v = lo, i = 0; v <= hi + step * 1e-6 && i < 50; v = lo + ++i * step) ticks.push(Number(v.toFixed(dec)));
  return extend ? { min: lo, max: hi, ticks } : { min, max, ticks };
}

/** Index of the element in ascending `xs` nearest to v. */
export function nearestIndex(xs: ArrayLike<number>, v: number): number {
  const n = xs.length;
  if (n === 0) return -1;
  let lo = 0;
  let hi = n - 1;
  if (v <= xs[0]) return 0;
  if (v >= xs[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < v) lo = mid;
    else hi = mid;
  }
  return v - xs[lo] <= xs[hi] - v ? lo : hi;
}

/** First index with xs[i] >= v (n when none). */
function lowerBound(xs: ArrayLike<number>, v: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(f, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** 256-entry RGB lookup table interpolated through `stops`. */
export function makeRamp(stops: string[]): Uint8ClampedArray {
  const rgb = stops.map(hexToRgb);
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * (rgb.length - 1);
    const k = Math.min(rgb.length - 2, Math.floor(t));
    const f = t - k;
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = rgb[k][c] + (rgb[k + 1][c] - rgb[k][c]) * f;
  }
  return lut;
}

// ------------------------------------------------------------------ shared resize observer

const sizeCallbacks = new WeakMap<Element, (w: number, h: number) => void>();
let sharedRO: ResizeObserver | null = null;
function observeSize(el: Element, cb: (w: number, h: number) => void): void {
  if (typeof ResizeObserver === 'undefined') {
    const r = el.getBoundingClientRect();
    cb(r.width, r.height);
    return;
  }
  sharedRO ??= new ResizeObserver((entries) => {
    for (const e of entries) sizeCallbacks.get(e.target)?.(e.contentRect.width, e.contentRect.height);
  });
  sizeCallbacks.set(el, cb);
  sharedRO.observe(el);
}
function unobserveSize(el: Element): void {
  sizeCallbacks.delete(el);
  sharedRO?.unobserve(el);
}

// ------------------------------------------------------------------ base

export interface BaseOptions {
  /** CSS height in px (default 140). */
  height?: number;
  ariaLabel?: string;
  /** Text shown when there is no data. */
  emptyText?: string;
}

interface Point {
  x: number;
  y: number;
}

interface Rect extends Point {
  w: number;
  h: number;
}

/** The chart whose readout was opened with a finger or a key: a press anywhere else closes it. */
let pinned: { el: HTMLElement; hideReadout(): void } | null = null;
let watching = false;
function pin(c: { el: HTMLElement; hideReadout(): void }): void {
  if (pinned !== c) pinned?.hideReadout();
  pinned = c;
  if (watching) return;
  watching = true;
  document.addEventListener('pointerdown', (e) => {
    if (pinned && !pinned.el.contains(e.target as Node)) pinned.hideReadout();
  }, true);
}

abstract class CanvasChart<D, O extends BaseOptions> {
  readonly el: HTMLDivElement;
  protected readonly canvas: HTMLCanvasElement;
  protected readonly overlay: HTMLCanvasElement;
  protected readonly tip: HTMLDivElement;
  protected opts: O;
  protected data: D | null = null;
  protected theme: ChartTheme | null = null;
  protected cw = 0;
  protected ch = 0;
  protected dpr = 1;
  /** ChartTheme.scale of the last drawing: every fixed size below is multiplied by it. */
  protected u = 1;
  protected hoverPt: Point | null = null;
  /** What moves the readout. A finger needs larger targets, and its readout stays until a tap elsewhere. */
  protected by: 'mouse' | 'touch' | 'key' = 'mouse';
  protected dirty = true;
  private key: unknown = undefined;
  private downX = 0;
  private live: HTMLElement | null = null;

  constructor(parent: HTMLElement, opts: O) {
    this.opts = opts;
    const el = document.createElement('div');
    el.className = 'an-chart';
    el.style.height = `${opts.height ?? 140}px`;
    if (opts.ariaLabel) {
      // the arrow keys move the readout, so screen readers must pass them on
      el.setAttribute('role', 'application');
      el.setAttribute('aria-roledescription', 'chart');
      el.setAttribute('aria-label', opts.ariaLabel);
    }
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'an-chart-base';
    this.overlay = document.createElement('canvas');
    this.overlay.className = 'an-chart-overlay';
    this.tip = document.createElement('div');
    this.tip.className = 'an-tip';
    this.tip.hidden = true;
    el.append(this.canvas, this.overlay, this.tip);
    parent.appendChild(el);
    this.el = el;
    // the readout: under the mouse, where a finger taps or drags sideways, or moved with the keyboard
    el.tabIndex = 0;
    el.addEventListener('pointerdown', (e) => {
      this.by = e.pointerType === 'touch' ? 'touch' : 'mouse';
      this.downX = e.clientX;
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'touch') this.by = 'mouse';
      else if (pinned !== this && Math.abs(e.clientX - this.downX) < 6) return; // a tap, or the start of a scroll
      this.pointAt(e);
    });
    el.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'touch') this.hideReadout(); // a finger leaves with every tap: the readout stays
    });
    el.addEventListener('click', (e) => {
      if (this.by === 'touch') this.pointAt(e);
      this.onClick(this.localPoint(e));
    });
    el.addEventListener('focus', () => {
      if (!usingPointer()) this.pointByKey('focus');
    });
    el.addEventListener('blur', () => {
      this.hideReadout();
      this.describe();
    });
    el.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      let used: boolean;
      if (e.key === 'Escape') {
        used = !!this.hoverPt;
        this.hideReadout();
      } else if (e.key === 'Enter') used = !!this.hoverPt && this.onClick(this.hoverPt);
      else used = this.pointByKey(e.key);
      if (!used) return; // the app's own shortcuts
      e.preventDefault();
      e.stopPropagation();
    });
    observeSize(el, (w, h) => this.setSize(w, h));
  }

  private localPoint(e: MouseEvent): Point {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private pointAt(e: MouseEvent): void {
    if (this.by === 'touch') pin(this);
    this.hoverPt = this.localPoint(e);
    this.drawOverlay();
  }

  /** Move the readout with a key ('focus': the keyboard reached the chart) and read it out. False: not a key of ours. */
  private pointByKey(key: string): boolean {
    const p = this.data === null || this.isEmpty(this.data) ? null : this.keyPoint(key, this.hoverPt);
    if (!p) return false;
    this.by = 'key';
    pin(this);
    this.hoverPt = p;
    this.drawOverlay();
    this.live ??= liveRegion(this.el);
    if (key !== 'focus' && !this.tip.hidden) this.live.textContent = readoutText(this.tip); // on focus the summary is read
    return true;
  }

  hideReadout(): void {
    if (pinned === this) pinned = null;
    if (!this.hoverPt) return;
    this.hoverPt = null;
    this.drawOverlay();
  }

  /** Where a key moves the readout from `from` (null: it is closed). Null: the chart has no use for this key. */
  protected abstract keyPoint(key: string, from: Point | null): Point | null;

  /** A click, a tap or Enter at a point. True: it did something. */
  protected onClick(p: Point): boolean {
    void p;
    return false;
  }

  /** Replace the data. When `key` equals the previous key, nothing is redrawn. */
  setData(data: D, key?: unknown): void {
    if (key !== undefined && key === this.key && this.data !== null) return;
    this.key = key;
    this.data = data;
    this.dirty = true;
    this.paint();
    this.describe();
  }

  /**
   * Text alternative: the chart's name, then its time span, how each line ran and its highest and lowest value.
   * As time goes on it is not renamed while it is being read; `now`: after the user's own choice it is.
   */
  describe(now = false): void {
    const base = this.opts.ariaLabel;
    if (!base || this.data === null || (!now && document.activeElement === this.el)) return;
    const o = this.opts as BaseOptions & { yFormat?: (v: number) => string; valueFormat?: (v: number) => string; xFormat?: (v: number) => string; xHoverFormat?: (v: number) => string };
    const text = this.isEmpty(this.data) ? this.opts.emptyText ?? 'No data yet' : chartSummary(this.spoken(this.data), o.yFormat ?? o.valueFormat ?? formatValue, o.xHoverFormat ?? o.xFormat);
    const label = `${base}. ${text}${this.describeMore()}`;
    if (this.el.getAttribute('aria-label') !== label) this.el.setAttribute('aria-label', label);
  }

  /** The data as the text alternative names it. */
  protected spoken(data: D): unknown {
    return data;
  }

  /** Added to the text alternative. */
  protected describeMore(): string {
    return '';
  }

  /** Merge option changes (applied on the next data change or invalidate()). */
  setOptions(patch: Partial<O>): void {
    this.opts = { ...this.opts, ...patch };
  }

  /** Force a redraw on the next paint (e.g. theme change). */
  invalidate(): void {
    this.dirty = true;
    this.paint();
  }

  destroy(): void {
    unobserveSize(this.el);
    this.el.remove();
  }

  private setSize(w: number, h: number): void {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    w = Math.floor(w);
    h = Math.floor(h);
    if (w === this.cw && h === this.ch && dpr === this.dpr) return;
    this.cw = w;
    this.ch = h;
    this.dpr = dpr;
    for (const c of [this.canvas, this.overlay]) {
      c.width = Math.max(1, Math.round(w * dpr));
      c.height = Math.max(1, Math.round(h * dpr));
    }
    this.dirty = true;
    this.paint();
  }

  marksShown(): readonly AxisMark[] {
    return [];
  }

  /** Draw the chart into another image, at this place and size and in this theme. False: it only says that it has nothing to show. */
  drawInto(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, th: ChartTheme): boolean {
    ctx.save();
    ctx.translate(x, y);
    ctx.font = th.font;
    if (this.data === null || this.isEmpty(this.data)) {
      this.drawEmpty(ctx, w, h, th);
      ctx.restore();
      return false;
    }
    this.u = th.scale;
    this.drawBase(ctx, w, h, th, this.data);
    ctx.restore();
    this.invalidate(); // its lines and marks are where they are on the screen again
    return true;
  }

  protected paint(): void {
    if (this.cw < 8 || this.ch < 8) return; // hidden: stay dirty until visible
    if (this.dirty) {
      const ctx = this.canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, this.cw, this.ch);
      const th = (this.theme = readTheme(this.el));
      this.u = th.scale;
      ctx.font = th.font;
      if (this.data !== null && !this.isEmpty(this.data)) this.drawBase(ctx, this.cw, this.ch, th, this.data);
      else this.drawEmpty(ctx, this.cw, this.ch, th);
      this.dirty = false;
    }
    this.drawOverlay();
  }

  private drawEmpty(ctx: CanvasRenderingContext2D, w: number, h: number, th: ChartTheme): void {
    ctx.fillStyle = th.muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.opts.emptyText ?? 'No data yet', w / 2, h / 2);
  }

  protected drawOverlay(): void {
    const ctx = this.overlay.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cw, this.ch);
    const th = this.theme;
    if (!this.hoverPt || this.data === null || !th || this.cw < 8 || this.isEmpty(this.data)) {
      this.tip.hidden = true;
      return;
    }
    ctx.font = th.font;
    let html = this.drawHover(ctx, this.hoverPt.x, this.hoverPt.y, th, this.data);
    if (html) html += this.hoverExtra(ctx, th);
    if (!html) {
      this.tip.hidden = true;
      return;
    }
    this.tip.innerHTML = html;
    this.tip.hidden = false;
    const tw = this.tip.offsetWidth;
    const tH = this.tip.offsetHeight;
    let x = this.hoverPt.x + 14;
    if (x + tw > this.cw) x = this.hoverPt.x - 14 - tw;
    x = Math.max(0, Math.min(x, this.cw - tw));
    let y = this.hoverPt.y - tH - 10;
    if (y < 0) y = Math.max(0, Math.min(this.ch - tH, this.hoverPt.y + 14));
    if (tH > this.ch * 0.8) {
      // taller than the plot: below the chart (or above it, near the bottom of the panel), so it hides neither line nor marks
      const r = this.el.getBoundingClientRect();
      const box = (this.el.closest('.pane, .an-big') ?? document.documentElement).getBoundingClientRect();
      const below = this.ch + 4;
      y = r.top + below + tH <= box.bottom || r.top - tH < box.top ? Math.min(below, box.bottom - r.top - tH) : -tH;
    }
    this.tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  protected isEmpty(data: D): boolean {
    void data;
    return false;
  }

  protected abstract drawBase(ctx: CanvasRenderingContext2D, w: number, h: number, th: ChartTheme, data: D): void;
  /** Draw hover marks on the overlay; return tooltip HTML (or null for none). */
  protected abstract drawHover(ctx: CanvasRenderingContext2D, x: number, y: number, th: ChartTheme, data: D): string | null;
  /** Added below the readout's values. */
  protected hoverExtra(ctx: CanvasRenderingContext2D, th: ChartTheme): string {
    void ctx;
    void th;
    return '';
  }
}

/** The readout as one line for a screen reader: "Day 3, 14:00. Population: 254. War: ...". */
function readoutText(tip: HTMLElement): string {
  const parts: string[] = [];
  for (const row of tip.children) {
    const name = row.querySelector(':scope > span')?.textContent ?? row.textContent ?? '';
    const value = row.querySelector(':scope > b')?.textContent;
    parts.push(value ? `${name}: ${value}` : name);
  }
  return parts.join('. ');
}

function tipRow(color: string | null, name: string, value: string, strong = false): string {
  const sw = color ? `<i style="background:${color}"></i>` : '<i class="an-tip-nosw"></i>';
  return `<div class="an-tip-r${strong ? ' an-tip-strong' : ''}">${sw}<span>${esc(name)}</span><b>${esc(value)}</b></div>`;
}

// ------------------------------------------------------------------ XY base

/** Room above the plot for the y-axis label (px). */
const AXIS_LABEL_H = 20;
/** Room between the plot and the time labels for the marks of what happened (px). */
const LANE_H = 16;
/** Marks closer than this share one shape (px). */
const MARK_GAP = 14;
/** Inside the plot, the readout names what happened within this distance (px). */
const NEAR = 6;

/** Something that happened, on the time axis. */
export interface AxisMark {
  /** Position on the x axis. */
  pos: number;
  kind: MarkKind;
  /** One short line for the readout. */
  text: string;
  /** Major news leads a group before the rest of its kind. */
  major?: boolean;
  /** An action of the maker of the link that this world came as. */
  sender?: boolean;
}

const markPaths = new Map<MarkKind, Path2D>();
export function markPath(kind: MarkKind): Path2D {
  let p = markPaths.get(kind);
  if (!p) markPaths.set(kind, (p = new Path2D(MARK_SHAPES[kind])));
  return p;
}

/** A mark's shape as an inline picture, for the readout, the key and the list of events. */
export function markSvg(kind: MarkKind): string {
  return `<svg class="an-mk an-mk-${kind}" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path fill-rule="evenodd" d="${MARK_SHAPES[kind]}"/></svg>`;
}

/** The y-axis label ("agents", "births per day"), top left above the axis, in the muted label colour. */
function drawAxisLabel(ctx: CanvasRenderingContext2D, th: ChartTheme, label: string, w: number): void {
  ctx.save();
  ctx.fillStyle = th.muted;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  let text = label;
  if (ctx.measureText(text).width > w - 4) {
    while (text.length > 1 && ctx.measureText(`${text}…`).width > w - 4) text = text.slice(0, -1);
    text += '…';
  }
  ctx.fillText(text, 2, 2 * th.scale);
  ctx.restore();
}

export interface XYOptions extends BaseOptions {
  /** Fixed y-domain bounds (auto when undefined). */
  yMin?: number;
  yMax?: number;
  /** Include zero in the auto y-domain (default true). */
  yZero?: boolean;
  yFormat?: (v: number) => string;
  /** x tick labels. */
  /** `end`: the tick stands for the first or last moment shown, not for a round position. */
  xFormat?: (v: number, end?: boolean) => string;
  /** Tooltip header for an x value (default xFormat). */
  xHoverFormat?: (v: number) => string;
  /** Horizontal reference lines (e.g. a population cap). */
  refLines?: { y: number; label: string }[];
  yTicks?: number;
  /** It counts something: the y axis has whole numbers only. */
  whole?: boolean;
  /** What the y axis measures, with its unit ("agents", "births per day"), written above the axis. */
  yLabel?: string;
  /** Custom x tick positions for [x0, x1] with about `target` ticks (default: nice numbers). */
  xTicks?: (x0: number, x1: number, target: number) => number[];
  /** Keep a lane under the plot for marks of what happened (setMarks). */
  lane?: boolean;
  /** The marks at one spot were clicked, tapped or opened with Enter. */
  onMark?: (marks: AxisMark[]) => void;
}

interface Frame extends Rect {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

abstract class XYChart<D extends { x: ArrayLike<number> }> extends CanvasChart<D, XYOptions> {
  protected frame: Frame | null = null;
  private marks: AxisMark[] = [];
  /** The marks inside the time range shown, and how they are grouped on screen. */
  private shown: AxisMark[] = [];
  private groups: MarkGroup[] = [];

  /** The marks inside the time range shown. */
  override marksShown(): readonly AxisMark[] {
    return this.shown;
  }

  /** What happened, in order of time (needs `lane`). Drawn with the next setData that has a new key. */
  setMarks(marks: AxisMark[]): void {
    this.marks = marks;
    this.dirty = true;
  }

  override setOptions(patch: Partial<XYOptions>): void {
    // the lane is added to the chart's height: the plot stays as tall as it was
    if (patch.lane && !this.opts.lane) this.el.style.height = `${(this.opts.height ?? 140) + LANE_H}px`;
    super.setOptions(patch);
  }

  /** Center of the shapes in the lane. */
  private laneY(): number {
    const f = this.frame!;
    return f.y + f.h + 10.5 * this.u;
  }

  /** Where a mark is drawn: at its time, kept inside the plot's width. */
  private markX(i: number): number {
    const f = this.frame!;
    const half = 4.5 * this.u;
    return Math.max(f.x + half, Math.min(f.x + f.w - half, this.sx(Math.min(this.shown[i].pos, f.x1))));
  }

  /** The lane: a short line at the time of every event, and a shape for the weightiest where they are crowded. */
  private drawMarks(ctx: CanvasRenderingContext2D, th: ChartTheme): void {
    const f = this.frame!;
    this.shown = this.marks.filter((m) => m.pos >= f.x0 - 1e-6);
    const xs = this.shown.map((_, i) => this.markX(i));
    this.groups = groupMarks(xs, (i) => markWeight(this.shown[i]), MARK_GAP * this.u, Math.max(4, Math.floor(f.w / (26 * this.u))));
    const mine = this.groups.filter((g) => this.shown[g.lead].kind === 'you');
    if (mine.length <= 6) {
      // what the user did: a faint line up to the data, to compare before and after
      ctx.save();
      ctx.strokeStyle = th.mine;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = this.u;
      ctx.setLineDash([2 * this.u, 3 * this.u]);
      for (const g of mine) {
        const x = Math.round(xs[g.lead]) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, f.y);
        ctx.lineTo(x, f.y + f.h);
        ctx.stroke();
      }
      ctx.restore();
    }
    for (const g of this.groups) this.drawMark(ctx, th, g, false);
  }

  private drawMark(ctx: CanvasRenderingContext2D, th: ChartTheme, g: MarkGroup, active: boolean): void {
    const f = this.frame!;
    const colorOf = (kind: MarkKind) => (active ? th.text : kind === 'you' ? th.mine : th.mark);
    ctx.save();
    for (const i of g.all) {
      ctx.fillStyle = colorOf(this.shown[i].kind);
      ctx.fillRect(Math.round(this.markX(i) - 0.5), Math.round(f.y + f.h) + 2, Math.max(1, Math.round(this.u)), 3 * this.u);
    }
    const lead = this.shown[g.lead].kind;
    ctx.translate(this.markX(g.lead) - 4.5 * this.u, this.laneY() - 4.5 * this.u);
    ctx.scale(0.9 * this.u, 0.9 * this.u);
    ctx.fillStyle = colorOf(lead);
    ctx.fill(markPath(lead), 'evenodd');
    ctx.restore();
  }

  private inLane(p: Point): boolean {
    const f = this.frame;
    return !!f && p.y >= f.y + f.h - (this.by === 'touch' ? 14 : 3);
  }

  /** The group a point belongs to: generous in the lane (more so for a finger), close by inside the plot. */
  private groupAt(p: Point): MarkGroup | null {
    if (!this.frame) return null;
    let best: MarkGroup | null = null;
    let d = this.inLane(p) ? (this.by === 'touch' ? 22 : 12 * this.u) : NEAR * this.u;
    for (const g of this.groups) {
      for (const i of g.all) {
        const e = Math.abs(this.markX(i) - p.x);
        if (e < d) {
          d = e;
          best = g;
        }
      }
    }
    return best;
  }

  protected override hoverExtra(ctx: CanvasRenderingContext2D, th: ChartTheme): string {
    const p = this.hoverPt!;
    const g = this.groupAt(p);
    const lane = this.inLane(p);
    this.overlay.classList.toggle('an-on-mark', !!g && lane && !!this.opts.onMark);
    if (!g) return '';
    this.drawMark(ctx, th, g, true);
    // on a mark: everything it stands for. Inside the plot: what happened right there. The weightiest, in order of time.
    const near = lane ? g.all : this.shown.map((_, i) => i).filter((i) => Math.abs(this.markX(i) - p.x) < NEAR * this.u);
    const main = [...near].sort((a, b) => markWeight(this.shown[a]) - markWeight(this.shown[b]) || a - b).slice(0, lane ? 3 : 2);
    let html = lane && near.length > 1 ? `<div class="an-tip-n">${near.length} events</div>` : '';
    for (const i of near) if (main.includes(i)) html += `<div class="an-tip-e">${markSvg(this.shown[i].kind)}<span>${esc(this.shown[i].text)}</span></div>`;
    if (near.length > main.length) html += `<div class="an-tip-note">and ${near.length - main.length} more</div>`;
    if (this.opts.onMark && (this.by === 'key' || (lane && this.by === 'mouse'))) html += `<div class="an-tip-note">${this.by === 'key' ? 'Press Enter' : 'Click'} to see where.</div>`;
    return html;
  }

  protected override onClick(p: Point): boolean {
    const g = this.opts.onMark && (this.by === 'key' || this.inLane(p)) ? this.groupAt(p) : null;
    if (!g) return false;
    if (this.by !== 'key') this.hideReadout(); // the list that opens says more
    this.opts.onMark!(g.all.map((i) => this.shown[i]));
    return true;
  }

  /** Left and right: one sample. Page Up, Page Down: a tenth of the range. Up, down: the next mark. */
  protected override keyPoint(key: string, from: Point | null): Point | null {
    const f = this.frame;
    const xs = this.data!.x;
    if (!f) return null;
    const n = xs.length;
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      if (!this.groups.length) return null;
      const at = from ? from.x : Infinity;
      const xsG = this.groups.map((g) => this.markX(g.lead));
      const next = key === 'ArrowUp' ? xsG.find((x) => x > at + 0.5) ?? xsG[xsG.length - 1] : [...xsG].reverse().find((x) => x < at - 0.5) ?? xsG[0];
      return { x: next, y: this.laneY() };
    }
    const cur = from ? nearestIndex(xs, f.x0 + ((from.x - f.x) / f.w) * (f.x1 - f.x0)) : n - 1;
    const page = Math.max(1, Math.round(n / 10));
    const to = { focus: n - 1, ArrowLeft: from ? cur - 1 : cur, ArrowRight: from ? cur + 1 : cur, PageUp: cur + page, PageDown: cur - page, Home: 0, End: n - 1 }[key];
    if (to === undefined) return null;
    return { x: this.sx(xs[Math.max(0, Math.min(n - 1, to))]), y: f.y + f.h / 2 };
  }

  protected override isEmpty(data: D): boolean {
    return data.x.length === 0;
  }

  protected override describeMore(): string {
    const n = this.marks.length ? this.marks.filter((m) => m.pos >= this.data!.x[0] - 1e-6).length : 0;
    return n ? ` ${n} ${n === 1 ? 'event is' : 'events are'} marked. The up and down arrow keys go from one to the next.` : '';
  }

  protected sx(v: number): number {
    const f = this.frame!;
    return f.x + ((v - f.x0) / (f.x1 - f.x0)) * f.w;
  }

  protected sy(v: number): number {
    const f = this.frame!;
    return f.y + f.h - ((v - f.y0) / (f.y1 - f.y0)) * f.h;
  }

  /** Compute the frame for a y-range and draw grid, axes and labels. */
  protected layoutAxes(ctx: CanvasRenderingContext2D, w: number, h: number, th: ChartTheme, xs: ArrayLike<number>, lo: number, hi: number): Frame {
    const o = this.opts;
    if (o.yZero !== false) {
      lo = Math.min(lo, 0);
      hi = Math.max(hi, 0);
    }
    if (o.refLines && o.yMax === undefined) for (const r of o.refLines) hi = Math.max(hi, r.y);
    if (o.yMin !== undefined) lo = o.yMin;
    if (o.yMax !== undefined) hi = Math.max(o.yMax, o.yMin !== undefined ? o.yMin + 1e-9 : hi);
    const fixed = o.yMin !== undefined && o.yMax !== undefined;
    const u = this.u;
    const target = o.yTicks ?? Math.max(2, Math.min(5, Math.floor(h / (32 * u))));
    const yt = niceTicks(lo, hi, target, !fixed, o.whole);
    const yFmt = o.yFormat ?? formatNum;
    let labelW = 0;
    for (const t of yt.ticks) labelW = Math.max(labelW, ctx.measureText(yFmt(t)).width);
    const x0 = xs[0];
    let x1 = xs[xs.length - 1];
    if (!(x1 > x0)) x1 = x0 + 1;
    const f: Frame = { x: Math.ceil(labelW) + 8 * u, y: (o.yLabel ? AXIS_LABEL_H : 6) * u, w: 0, h: 0, x0, x1, y0: yt.min, y1: yt.max };
    const lane = o.lane ? LANE_H * u : 0;
    f.w = Math.max(10, w - f.x - 8 * u);
    f.h = Math.max(10, h - f.y - 18 * u - lane);
    this.frame = f;
    if (o.yLabel) drawAxisLabel(ctx, th, o.yLabel, w);

    // grid + y labels
    ctx.lineWidth = 1;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const t of yt.ticks) {
      if (t < f.y0 - 1e-9 || t > f.y1 + 1e-9) continue;
      const y = Math.round(this.sy(t)) + 0.5;
      ctx.strokeStyle = t === 0 ? th.axis : th.grid;
      ctx.beginPath();
      ctx.moveTo(f.x, y);
      ctx.lineTo(f.x + f.w, y);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.fillText(yFmt(t), f.x - 5 * u, y);
    }
    // x labels: both ends first (the first and the last day), then those between them that fit
    const xTarget = Math.max(3, Math.floor(f.w / (70 * u)));
    const end = xs[xs.length - 1]; // with a single value the axis names its moment, not a day still to come
    const inside = (o.xTicks ? o.xTicks(f.x0, end, xTarget) : niceTicks(f.x0, end, xTarget, false).ticks).filter((t) => t >= f.x0 - 1e-9 && t <= end + 1e-9);
    const xFmt = o.xFormat ?? formatNum;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillStyle = th.muted;
    ctx.strokeStyle = th.axis;
    const taken: [number, number][] = [];
    for (const t of [inside[0], inside[inside.length - 1], ...inside.slice(1, -1)]) {
      if (t === undefined) break;
      const x = this.sx(t);
      const label = xFmt(t, Math.abs(t - f.x0) < 1e-9 || Math.abs(t - f.x1) < 1e-9);
      const lw = ctx.measureText(label).width;
      const lx = Math.max(f.x - 2, Math.min(x - lw / 2, f.x + f.w - lw + 2));
      if (taken.some(([a, b]) => lx < b + 6 * u && lx + lw > a - 6 * u)) continue;
      taken.push([lx, lx + lw]);
      ctx.fillText(label, lx, f.y + f.h + lane + 5 * u);
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, f.y + f.h);
      ctx.lineTo(Math.round(x) + 0.5, f.y + f.h + 3 * u);
      ctx.stroke();
    }
    // baseline
    ctx.strokeStyle = th.axis;
    ctx.beginPath();
    ctx.moveTo(f.x, Math.round(f.y + f.h) + 0.5);
    ctx.lineTo(f.x + f.w, Math.round(f.y + f.h) + 0.5);
    ctx.stroke();
    // reference lines
    if (o.refLines) {
      for (const r of o.refLines) {
        if (r.y < f.y0 || r.y > f.y1) continue;
        const y = Math.round(this.sy(r.y)) + 0.5;
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = th.axis;
        ctx.beginPath();
        ctx.moveTo(f.x, y);
        ctx.lineTo(f.x + f.w, y);
        ctx.stroke();
        ctx.restore();
      }
    }
    if (lane) this.drawMarks(ctx, th);
    return f;
  }

  /** Name the reference lines, after the data: above the line, at a place that no data line runs through. */
  protected labelRefLines(ctx: CanvasRenderingContext2D, th: ChartTheme, xs: ArrayLike<number>, lines: readonly ArrayLike<number>[]): void {
    const f = this.frame!;
    const u = this.u;
    for (const r of this.opts.refLines ?? []) {
      if (r.y < f.y0 || r.y > f.y1) continue;
      const y = this.sy(r.y);
      const w = ctx.measureText(r.label).width;
      const h = 12 * u;
      const crossed = (x: number, top: number): number => {
        let n = 0;
        for (const ys of lines) {
          for (let i = 0; i < ys.length; i++) {
            const X = this.sx(xs[i]);
            const Y = this.sy(ys[i]);
            if (X > x - 4 * u && X < x + w + 4 * u && Y > top - 2 * u && Y < top + h + 2 * u) n++;
          }
        }
        return n;
      };
      let best = { x: 0, top: 0, n: Infinity };
      for (const top of [y - h - 2 * u, y + 3 * u]) {
        if (top < 0) continue;
        for (const x of [f.x + (f.w - w) / 2, f.x + 4 * u, f.x + f.w - w - 2 * u]) {
          const n = crossed(x, top);
          if (n < best.n) best = { x, top, n };
        }
      }
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = th.panel;
      ctx.lineWidth = 3 * u;
      ctx.strokeText(r.label, best.x, best.top + u);
      ctx.fillStyle = th.muted;
      ctx.fillText(r.label, best.x, best.top + u);
    }
  }

  /** Stretches of a line without a gap: [first, last] index of each. */
  protected runs(ys: ArrayLike<number>, n: number, also?: ArrayLike<number>): [number, number][] {
    const out: [number, number][] = [];
    let from = -1;
    for (let i = 0; i <= n; i++) {
      const ok = i < n && Number.isFinite(ys[i]) && (!also || Number.isFinite(also[i]));
      if (ok && from < 0) from = i;
      if (!ok && from >= 0) {
        out.push([from, i - 1]);
        from = -1;
      }
    }
    return out;
  }

  /** Trace a polyline through (xs, ys), min/max-decimated per pixel column when dense. NaN breaks the line. */
  protected trace(ctx: CanvasRenderingContext2D, xs: ArrayLike<number>, ys: ArrayLike<number>): void {
    const n = Math.min(xs.length, ys.length);
    const f = this.frame!;
    let started = false;
    if (n <= f.w * 1.5) {
      for (let i = 0; i < n; i++) {
        const v = ys[i];
        if (!Number.isFinite(v)) {
          started = false;
          continue;
        }
        const X = this.sx(xs[i]);
        const Y = this.sy(v);
        if (started) ctx.lineTo(X, Y);
        else ctx.moveTo(X, Y);
        started = true;
      }
      return;
    }
    let col = NaN;
    let mn = 0;
    let mx = 0;
    let first = 0;
    let last = 0;
    const flush = () => {
      if (Number.isNaN(col)) return;
      const X = col + 0.5;
      if (started) ctx.lineTo(X, this.sy(first));
      else ctx.moveTo(X, this.sy(first));
      started = true;
      if (mx !== mn) {
        ctx.lineTo(X, this.sy(mn));
        ctx.lineTo(X, this.sy(mx));
      }
      ctx.lineTo(X, this.sy(last));
    };
    for (let i = 0; i < n; i++) {
      const v = ys[i];
      if (!Number.isFinite(v)) {
        flush();
        col = NaN;
        started = false;
        continue;
      }
      const px = Math.floor(this.sx(xs[i]));
      if (px !== col) {
        flush();
        col = px;
        mn = mx = first = last = v;
      } else {
        if (v < mn) mn = v;
        if (v > mx) mx = v;
        last = v;
      }
    }
    flush();
  }

  protected crosshair(ctx: CanvasRenderingContext2D, th: ChartTheme, X: number): void {
    const f = this.frame!;
    ctx.strokeStyle = th.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(X) + 0.5, f.y);
    ctx.lineTo(Math.round(X) + 0.5, f.y + f.h);
    ctx.stroke();
  }

  protected marker(ctx: CanvasRenderingContext2D, th: ChartTheme, X: number, Y: number, color: string): void {
    ctx.beginPath();
    ctx.arc(X, Y, 3 * this.u, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = th.panel;
    ctx.stroke();
  }

  /** Index under the pointer, or -1 when outside the frame. */
  protected hoverIndex(xs: ArrayLike<number>, x: number, y: number): number {
    const f = this.frame;
    if (!f || x < f.x - 6 || x > f.x + f.w + 6 || y < 0 || y > f.y + f.h + (16 + (this.opts.lane ? LANE_H : 0)) * this.u) return -1;
    const v = f.x0 + ((x - f.x) / f.w) * (f.x1 - f.x0);
    return nearestIndex(xs, v);
  }

  protected header(v: number): string {
    const fmt = this.opts.xHoverFormat ?? this.opts.xFormat ?? formatNum;
    return `<div class="an-tip-h">${esc(fmt(v))}</div>`;
  }
}

// ------------------------------------------------------------------ line chart

export interface LineSeries {
  name: string;
  color: string;
  values: ArrayLike<number>;
  width?: number;
  dash?: number[];
  /** Fill the area under the line (soft). */
  fill?: boolean;
  /** Shaded band (e.g. mean ± std). */
  band?: { lo: ArrayLike<number>; hi: ArrayLike<number> };
  format?: (v: number) => string;
}

export interface LineData {
  x: ArrayLike<number>;
  series: LineSeries[];
}

export class LineChart extends XYChart<LineData> {
  constructor(parent: HTMLElement, opts: XYOptions = {}) {
    super(parent, opts);
  }

  protected drawBase(ctx: CanvasRenderingContext2D, w: number, h: number, th: ChartTheme, d: LineData): void {
    let lo = Infinity;
    let hi = -Infinity;
    const scan = (a: ArrayLike<number>) => {
      for (let i = 0; i < a.length; i++) {
        const v = a[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    };
    for (const s of d.series) {
      scan(s.values);
      if (s.band) {
        scan(s.band.lo);
        scan(s.band.hi);
      }
    }
    if (!Number.isFinite(lo)) {
      lo = 0;
      hi = 1;
    }
    const f = this.layoutAxes(ctx, w, h, th, d.x, lo, hi);
    ctx.save();
    ctx.beginPath();
    ctx.rect(f.x, f.y - 2, f.w, f.h + 4);
    ctx.clip();
    const n = d.x.length;
    for (const s of d.series) {
      if (s.band && n > 0) {
        ctx.beginPath();
        for (const [a, b] of this.runs(s.band.hi, n, s.band.lo)) {
          for (let i = a; i <= b; i++) {
            const X = this.sx(d.x[i]);
            const Y = this.sy(s.band.hi[i]);
            if (i === a) ctx.moveTo(X, Y);
            else ctx.lineTo(X, Y);
          }
          for (let i = b; i >= a; i--) ctx.lineTo(this.sx(d.x[i]), this.sy(s.band.lo[i]));
          ctx.closePath();
        }
        ctx.globalAlpha = 0.16;
        ctx.fillStyle = inked(th, s.color);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      if (s.fill && n > 1) {
        const floor = this.sy(Math.max(f.y0, 0));
        ctx.beginPath();
        for (const [a, b] of this.runs(s.values, n)) {
          ctx.moveTo(this.sx(d.x[a]), floor);
          for (let i = a; i <= b; i++) ctx.lineTo(this.sx(d.x[i]), this.sy(s.values[i]));
          ctx.lineTo(this.sx(d.x[b]), floor);
          ctx.closePath();
        }
        ctx.globalAlpha = 0.1;
        ctx.fillStyle = inked(th, s.color);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const s of d.series) {
      ctx.beginPath();
      if (n === 1) {
        ctx.arc(this.sx(d.x[0]), this.sy(s.values[0]), 2.5 * this.u, 0, Math.PI * 2);
        ctx.fillStyle = inked(th, s.color);
        ctx.fill();
        continue;
      }
      this.trace(ctx, d.x, s.values);
      ctx.strokeStyle = inked(th, s.color);
      ctx.lineWidth = (s.width ?? 1.5) * this.u;
      ctx.setLineDash((s.dash ?? []).map((v) => v * this.u));
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();
    this.labelRefLines(ctx, th, d.x, d.series.map((s) => s.values));
  }

  protected drawHover(ctx: CanvasRenderingContext2D, x: number, y: number, th: ChartTheme, d: LineData): string | null {
    const i = this.hoverIndex(d.x, x, y);
    if (i < 0) return null;
    const X = this.sx(d.x[i]);
    this.crosshair(ctx, th, X);
    let html = this.header(d.x[i]);
    const yFmt = this.opts.yFormat ?? formatValue;
    for (const s of d.series) {
      const v = s.values[i];
      if (!Number.isFinite(v)) continue;
      this.marker(ctx, th, X, this.sy(v), s.color);
      let val = (s.format ?? yFmt)(v);
      if (s.band) val += `, spread ${(s.format ?? yFmt)((s.band.hi[i] - s.band.lo[i]) / 2)}`;
      html += tipRow(s.color, s.name, val);
    }
    return html;
  }
}

// ------------------------------------------------------------------ stacked area

export interface StackSeries {
  name: string;
  color: string;
  values: ArrayLike<number>;
}

export interface StackData {
  x: ArrayLike<number>;
  /** Bottom → top. */
  series: StackSeries[];
  totalLabel?: string;
}

export class StackedAreaChart extends XYChart<StackData> {
  private cum: Float64Array[] = [];

  constructor(parent: HTMLElement, opts: XYOptions = {}) {
    super(parent, opts);
  }

  protected drawBase(ctx: CanvasRenderingContext2D, w: number, h: number, th: ChartTheme, d: StackData): void {
    const n = d.x.length;
    const cum: Float64Array[] = [];
    let prev = new Float64Array(n);
    let hi = 0;
    for (const s of d.series) {
      const c = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const v = s.values[i];
        c[i] = prev[i] + (v > 0 ? v : 0);
        if (c[i] > hi) hi = c[i];
      }
      cum.push(c);
      prev = c;
    }
    this.cum = cum;
    const f = this.layoutAxes(ctx, w, h, th, d.x, 0, hi > 0 ? hi : 1);
    ctx.save();
    ctx.beginPath();
    ctx.rect(f.x, f.y, f.w, f.h);
    ctx.clip();
    const base = new Float64Array(n);
    for (let k = 0; k < cum.length; k++) {
      const top = cum[k];
      const bot = k > 0 ? cum[k - 1] : base;
      ctx.beginPath();
      if (n === 1) {
        const X = this.sx(d.x[0]);
        ctx.rect(X - 2, this.sy(top[0]), 4, this.sy(bot[0]) - this.sy(top[0]));
      } else {
        for (let i = 0; i < n; i++) {
          const X = this.sx(d.x[i]);
          if (i === 0) ctx.moveTo(X, this.sy(top[i]));
          else ctx.lineTo(X, this.sy(top[i]));
        }
        for (let i = n - 1; i >= 0; i--) ctx.lineTo(this.sx(d.x[i]), this.sy(bot[i]));
        ctx.closePath();
      }
      ctx.fillStyle = inked(th, d.series[k].color);
      ctx.fill();
    }
    // 1px surface separators between layers
    if (n > 1) {
      ctx.strokeStyle = th.panel;
      ctx.lineWidth = 1;
      for (let k = 0; k < cum.length - 1; k++) {
        ctx.beginPath();
        this.trace(ctx, d.x, cum[k]);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  protected drawHover(ctx: CanvasRenderingContext2D, x: number, y: number, th: ChartTheme, d: StackData): string | null {
    const i = this.hoverIndex(d.x, x, y);
    if (i < 0 || !this.cum.length) return null;
    const X = this.sx(d.x[i]);
    this.crosshair(ctx, th, X);
    const yFmt = this.opts.yFormat ?? formatValue;
    let html = this.header(d.x[i]);
    let total = 0;
    for (let k = d.series.length - 1; k >= 0; k--) {
      const v = d.series[k].values[i];
      if (!(v > 0)) continue;
      total += v;
      this.marker(ctx, th, X, this.sy(this.cum[k][i]), d.series[k].color);
      html += tipRow(d.series[k].color, d.series[k].name, yFmt(v));
    }
    html += tipRow(null, d.totalLabel ?? 'Total', yFmt(total), true);
    return html;
  }
}

// ------------------------------------------------------------------ bars

export interface BarDatum {
  label: string;
  value: number;
  color?: string;
  /** Extra tooltip line. */
  note?: string;
}

export interface BarData {
  bars: BarDatum[];
}

export interface BarOptions extends BaseOptions {
  orientation?: 'vertical' | 'horizontal';
  color?: string;
  valueFormat?: (v: number) => string;
  /** Show every k-th category label on the vertical axis (auto when omitted). */
  labelEvery?: number;
  /** Tooltip header for a bar (default its label). */
  tipHeader?: (d: BarDatum, i: number) => string;
  /** Show percentages of the total in the tooltip. */
  showShare?: boolean;
  /** Vertical bars: what the y axis counts ("agents"), written above the axis. */
  yLabel?: string;
}

export class BarChart extends CanvasChart<BarData, BarOptions> {
  private rects: Rect[] = [];

  constructor(parent: HTMLElement, opts: BarOptions = {}) {
    super(parent, opts);
  }

  protected override isEmpty(d: BarData): boolean {
    return d.bars.length === 0;
  }

  /** "Gene value 0.7 to 0.8: 21", not "0.7 21". */
  protected override spoken(d: BarData): unknown {
    const { tipHeader } = this.opts;
    return tipHeader ? { bars: d.bars.map((b, i) => ({ label: `${tipHeader(b, i)}:`, value: b.value })) } : d;
  }

  protected override keyPoint(key: string, from: Point | null): Point | null {
    const n = this.rects.length;
    if (!n) return null;
    const cur = from ? this.rects.findIndex((r) => from.x >= r.x && from.x < r.x + r.w && from.y >= r.y && from.y < r.y + r.h) : 0;
    const to = { focus: 0, ArrowLeft: cur - 1, ArrowUp: cur - 1, ArrowRight: cur + 1, ArrowDown: cur + 1, Home: 0, End: n - 1 }[key];
    if (to === undefined) return null;
    const r = this.rects[Math.max(0, Math.min(n - 1, from ? to : key === 'End' ? n - 1 : 0))];
    return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  }

  protected drawBase(ctx: CanvasRenderingContext2D, w: number, h: number, th: ChartTheme, d: BarData): void {
    const o = this.opts;
    const fmt = o.valueFormat ?? formatNum;
    const color = o.color ? inked(th, o.color) : th.accent;
    const bars = d.bars;
    const n = bars.length;
    let max = 0;
    for (const b of bars) if (b.value > max) max = b.value;
    this.rects = [];
    if (o.orientation === 'horizontal') {
      let labelW = 0;
      let valW = 0;
      for (const b of bars) {
        labelW = Math.max(labelW, ctx.measureText(b.label).width);
        valW = Math.max(valW, ctx.measureText(fmt(b.value)).width);
      }
      const x0 = Math.ceil(labelW) + 8;
      const maxW = Math.max(10, w - x0 - valW - 10);
      const rowH = Math.min(18 * this.u, h / Math.max(1, n));
      const barH = Math.max(3, rowH - 5 * this.u);
      ctx.textBaseline = 'middle';
      for (let i = 0; i < n; i++) {
        const b = bars[i];
        const cy = i * rowH + rowH / 2;
        const bw = max > 0 ? Math.max(b.value > 0 ? 2 : 0, (b.value / max) * maxW) : 0;
        ctx.fillStyle = th.muted;
        ctx.textAlign = 'right';
        ctx.fillText(b.label, x0 - 6, cy);
        ctx.fillStyle = b.color ? inked(th, b.color) : color;
        if (bw > 0) ctx.fillRect(x0, Math.round(cy - barH / 2), bw, barH);
        ctx.fillStyle = th.text;
        ctx.textAlign = 'left';
        ctx.fillText(fmt(b.value), x0 + bw + 4, cy);
        this.rects.push({ x: 0, y: cy - rowH / 2, w, h: rowH });
      }
      return;
    }
    // vertical
    const u = this.u;
    const yt = niceTicks(0, max > 0 ? max : 1, Math.max(2, Math.min(4, Math.floor(h / (34 * u)))), true, d.bars.every((b) => Number.isInteger(b.value)));
    let labelW = 0;
    for (const t of yt.ticks) labelW = Math.max(labelW, ctx.measureText(fmt(t)).width);
    const fx = Math.ceil(labelW) + 8 * u;
    const fy = (o.yLabel ? AXIS_LABEL_H : 6) * u;
    if (o.yLabel) drawAxisLabel(ctx, th, o.yLabel, w);
    const fw = Math.max(10, w - fx - 6 * u);
    const fh = Math.max(10, h - fy - 18 * u);
    const sy = (v: number) => fy + fh - (v / yt.max) * fh;
    ctx.lineWidth = 1;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const t of yt.ticks) {
      const y = Math.round(sy(t)) + 0.5;
      ctx.strokeStyle = t === 0 ? th.axis : th.grid;
      ctx.beginPath();
      ctx.moveTo(fx, y);
      ctx.lineTo(fx + fw, y);
      ctx.stroke();
      ctx.fillStyle = th.muted;
      ctx.fillText(fmt(t), fx - 5 * u, y);
    }
    const slot = fw / Math.max(1, n);
    const gap = Math.min(2 * u, slot * 0.2);
    const every = o.labelEvery ?? Math.max(1, Math.ceil(n / Math.max(1, Math.floor(fw / (30 * u)))));
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    for (let i = 0; i < n; i++) {
      const b = bars[i];
      const x = fx + i * slot + gap / 2;
      const top = sy(Math.max(0, b.value));
      const bh = fy + fh - top;
      ctx.fillStyle = b.color ? inked(th, b.color) : color;
      if (bh > 0.5) ctx.fillRect(x, top, Math.max(1, slot - gap), bh);
      if (i % every === 0) {
        ctx.fillStyle = th.muted;
        ctx.fillText(b.label, x + (slot - gap) / 2, fy + fh + 5 * u);
      }
      this.rects.push({ x: fx + i * slot, y: fy, w: slot, h: fh + 16 * u });
    }
  }

  protected drawHover(ctx: CanvasRenderingContext2D, x: number, y: number, th: ChartTheme, d: BarData): string | null {
    let idx = -1;
    for (let i = 0; i < this.rects.length; i++) {
      const r = this.rects[i];
      if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) {
        idx = i;
        break;
      }
    }
    if (idx < 0 || idx >= d.bars.length) return null;
    const r = this.rects[idx];
    ctx.fillStyle = 'rgba(232,227,216,0.06)';
    ctx.fillRect(r.x, r.y, r.w, r.h);
    void th;
    const b = d.bars[idx];
    const fmt = this.opts.valueFormat ?? formatValue;
    let total = 0;
    for (const bb of d.bars) total += bb.value > 0 ? bb.value : 0;
    const head = this.opts.tipHeader ? this.opts.tipHeader(b, idx) : b.label;
    let html = `<div class="an-tip-h">${esc(head)}</div>` + tipRow(b.color ?? this.opts.color ?? th.accent, 'Count', fmt(b.value));
    if (this.opts.showShare && total > 0) html += tipRow(null, 'Share', formatPct(b.value / total));
    if (b.note) html += `<div class="an-tip-note">${esc(b.note)}</div>`;
    return html;
  }
}

// ------------------------------------------------------------------ heatmap

export interface HeatmapData {
  /** Column end positions (ascending), e.g. sample times in days. */
  x: ArrayLike<number>;
  rows: number;
  /** Column-major values: values[col * rows + row] (row 0 = bottom). Shown as density. */
  values: ArrayLike<number>;
  /** Optional overlay line in y-domain units (0..1), e.g. the gene mean. */
  overlay?: ArrayLike<number>;
  overlayLabel?: string;
  /** Tooltip label for a row. */
  rowLabel?: (row: number) => string;
  /** Tooltip label for a cell value. */
  valueLabel?: (v: number) => string;
}

export interface HeatmapOptions extends XYOptions {
  ramp?: string[];
  /** 'column' (default) normalises each column to its max, emphasising the distribution's shape. */
  normalize?: 'column' | 'global';
}

export class Heatmap extends XYChart<HeatmapData> {
  private lut: Uint8ClampedArray;
  private off: HTMLCanvasElement | null = null;
  private hopts: HeatmapOptions;

  constructor(parent: HTMLElement, opts: HeatmapOptions = {}) {
    super(parent, { yMin: 0, yMax: 1, yZero: false, ...opts });
    this.hopts = opts;
    this.lut = makeRamp(opts.ramp ?? HEAT_RAMP);
  }

  /** The keyboard reads the most common value at each moment. */
  protected override keyPoint(key: string, from: Point | null): Point | null {
    const p = super.keyPoint(key, from);
    const f = this.frame;
    const d = this.data!;
    if (!p || !f || p.y > f.y + f.h) return p;
    const c = nearestIndex(d.x, f.x0 + ((p.x - f.x) / f.w) * (f.x1 - f.x0));
    let r = 0;
    for (let k = 1; k < d.rows; k++) if (d.values[c * d.rows + k] > d.values[c * d.rows + r]) r = k;
    return { x: p.x, y: f.y + f.h - ((r + 0.5) / d.rows) * f.h };
  }

  protected drawBase(ctx: CanvasRenderingContext2D, w: number, h: number, th: ChartTheme, d: HeatmapData): void {
    const f = this.layoutAxes(ctx, w, h, th, d.x, 0, 1);
    const n = d.x.length;
    const rows = Math.max(1, d.rows);
    // per-column (or global) maxima
    const colMax = new Float64Array(n);
    let gMax = 0;
    for (let c = 0; c < n; c++) {
      let m = 0;
      for (let r = 0; r < rows; r++) {
        const v = d.values[c * rows + r];
        if (v > m) m = v;
      }
      colMax[c] = m;
      if (m > gMax) gMax = m;
    }
    const global = this.hopts.normalize === 'global';
    const pw = Math.max(1, Math.round(f.w * this.dpr));
    const off = (this.off ??= document.createElement('canvas'));
    if (off.width !== pw) off.width = pw;
    if (off.height !== rows) off.height = rows;
    const octx = off.getContext('2d');
    if (!octx) return;
    const img = octx.createImageData(pw, rows);
    const px = img.data;
    const lut = th.ramp ? makeRamp(th.ramp) : this.lut;
    const span = f.x1 - f.x0;
    for (let p = 0; p < pw; p++) {
      const t = f.x0 + ((p + 0.5) / pw) * span;
      let c = n === 1 ? 0 : lowerBound(d.x, t);
      if (c >= n) c = n - 1;
      const m = global ? gMax : colMax[c];
      for (let r = 0; r < rows; r++) {
        const v = m > 0 ? d.values[c * rows + r] / m : 0;
        const li = Math.max(0, Math.min(255, Math.round(Math.sqrt(v > 0 ? v : 0) * 255)));
        const o = ((rows - 1 - r) * pw + p) * 4;
        px[o] = lut[li * 3];
        px[o + 1] = lut[li * 3 + 1];
        px[o + 2] = lut[li * 3 + 2];
        px[o + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, 0, 0, pw, rows, f.x, f.y, f.w, f.h);
    ctx.restore();
    if (d.overlay && n > 1) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(f.x, f.y, f.w, f.h);
      ctx.clip();
      ctx.lineJoin = 'round';
      ctx.beginPath();
      this.trace(ctx, d.x, d.overlay);
      // a crisp dark casing keeps the light line readable over the light end of the ramp
      ctx.strokeStyle = th.ramp ? th.panel : 'rgba(19,18,16,0.8)';
      ctx.lineWidth = 2.75 * this.u;
      ctx.stroke();
      ctx.strokeStyle = th.ramp ? th.text : HEAT_LINE;
      ctx.lineWidth = 1.25 * this.u;
      ctx.stroke();
      ctx.restore();
    }
  }

  protected drawHover(ctx: CanvasRenderingContext2D, x: number, y: number, th: ChartTheme, d: HeatmapData): string | null {
    const f = this.frame;
    if (!f || x < f.x - 0.5 || x > f.x + f.w + 0.5 || y < f.y || y > f.y + f.h + (this.opts.lane ? (LANE_H + 16) * this.u : 0)) return null;
    const n = d.x.length;
    const t = f.x0 + ((x - f.x) / f.w) * (f.x1 - f.x0);
    let c = n === 1 ? 0 : lowerBound(d.x, t);
    if (c >= n) c = n - 1;
    const rows = Math.max(1, d.rows);
    const r = Math.max(0, Math.min(rows - 1, Math.floor(((f.y + f.h - y) / f.h) * rows)));
    const rh = f.h / rows;
    ctx.strokeStyle = th.text;
    ctx.lineWidth = 1;
    ctx.strokeRect(f.x + 0.5, Math.round(f.y + f.h - (r + 1) * rh) + 0.5, f.w - 1, Math.round(rh) - 1);
    this.crosshair(ctx, th, x);
    const v = d.values[c * rows + r];
    let html = this.header(d.x[c]);
    html += tipRow(null, d.rowLabel ? d.rowLabel(r) : `Row ${r}`, d.valueLabel ? d.valueLabel(v) : formatValue(v));
    if (d.overlay && Number.isFinite(d.overlay[c])) html += tipRow(HEAT_LINE, d.overlayLabel ?? 'Mean', formatValue(d.overlay[c]));
    return html;
  }
}

// ------------------------------------------------------------------ sparkline

export interface SparklineOptions {
  height?: number;
  color?: string;
  /** Fixed y bounds (auto when undefined). */
  min?: number;
  max?: number;
  /** Minimum auto y-range (keeps flat-ish series from exaggerating noise). */
  minRange?: number;
  /** Flat translucent fill under the line (default false). */
  fill?: boolean;
  /** Keep 0 inside the y range, so the line shows size as well as change (counts). */
  zero?: boolean;
  /** Line width in CSS px (default 1.25). */
  width?: number;
}

/** Tiny axis-less trend line (KPI tiles, small multiples). */
export class Sparkline {
  readonly el: HTMLCanvasElement;
  private values: ArrayLike<number> = [];
  private color: string;
  private cw = 0;
  private ch = 0;
  private dpr = 1;
  private key: unknown = undefined;

  constructor(parent: HTMLElement, private opts: SparklineOptions = {}) {
    this.color = opts.color ?? PALETTE[0];
    const el = document.createElement('canvas');
    el.className = 'an-spark';
    el.setAttribute('role', 'img');
    el.style.height = `${opts.height ?? 26}px`;
    parent.appendChild(el);
    this.el = el;
    observeSize(el, (w, h) => {
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      if (Math.floor(w) === this.cw && Math.floor(h) === this.ch && dpr === this.dpr) return;
      this.cw = Math.floor(w);
      this.ch = Math.floor(h);
      this.dpr = dpr;
      el.width = Math.max(1, Math.round(this.cw * dpr));
      el.height = Math.max(1, Math.round(this.ch * dpr));
      this.draw();
    });
  }

  set(values: ArrayLike<number>, key?: unknown, color?: string): void {
    if (key !== undefined && key === this.key) return;
    this.key = key;
    this.values = values;
    if (color) this.color = color;
    this.draw();
    const label = `Trend: ${describeTrend(values, formatValue)}`;
    if (this.el.getAttribute('aria-label') !== label) this.el.setAttribute('aria-label', label);
  }

  destroy(): void {
    unobserveSize(this.el);
    this.el.remove();
  }

  private draw(): void {
    const w = this.cw;
    const h = this.ch;
    if (w < 4 || h < 4) return;
    const ctx = this.el.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const v = this.values;
    const n = v.length;
    if (n === 0) return;
    let lo = this.opts.min ?? Infinity;
    let hi = this.opts.max ?? -Infinity;
    if (this.opts.min === undefined || this.opts.max === undefined) {
      for (let i = 0; i < n; i++) {
        if (this.opts.min === undefined && v[i] < lo) lo = v[i];
        if (this.opts.max === undefined && v[i] > hi) hi = v[i];
      }
    }
    if (this.opts.zero) {
      if (lo > 0) lo = 0;
      if (hi < 0) hi = 0;
    }
    const minRange = this.opts.minRange ?? 0;
    if (hi - lo < minRange) {
      const c = (hi + lo) / 2;
      lo = c - minRange / 2;
      hi = c + minRange / 2;
    }
    if (!(hi > lo)) {
      // a flat series: at the bottom when it is all zeros (and zero is kept in range), else in the middle
      if (this.opts.zero && lo === 0) hi = 1;
      else {
        lo -= 0.5;
        hi = lo + 1;
      }
    }
    const pad = 2.5;
    const X = (i: number) => (n === 1 ? w - pad : pad + (i / (n - 1)) * (w - pad * 2));
    const Y = (val: number) => pad + (1 - (val - lo) / (hi - lo)) * (h - pad * 2);
    // decimate to ~2 points per pixel
    const step = Math.max(1, Math.floor(n / (w * 2)));
    ctx.beginPath();
    let first = true;
    for (let i = 0; i < n; i += step) {
      const yy = Y(v[i]);
      if (first) ctx.moveTo(X(i), yy);
      else ctx.lineTo(X(i), yy);
      first = false;
    }
    ctx.lineTo(X(n - 1), Y(v[n - 1]));
    ctx.strokeStyle = this.color;
    ctx.lineWidth = this.opts.width ?? 1.25;
    ctx.lineJoin = 'round';
    ctx.stroke();
    if (this.opts.fill) {
      ctx.lineTo(X(n - 1), h);
      ctx.lineTo(X(0), h);
      ctx.closePath();
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = this.color;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    ctx.arc(X(n - 1), Y(v[n - 1]), 1.8, 0, Math.PI * 2);
    ctx.fillStyle = this.color;
    ctx.fill();
  }
}
