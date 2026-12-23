/**
 * "Colour by gene" data layer: every creature is coloured by one gene's value on a sequential,
 * colour-blind-safe ramp (viridis: dark blue → teal → green → yellow, lightness rising all the way), with a
 * small legend in the bottom-right corner (plain trait name, low → high, and where the founders' and today's
 * averages sit on the scale).
 *
 * The scale is fixed for a run: it spans the founding population (first stats sample) ± 2 spreads, so the
 * founders cover the whole ramp and a trait that evolves shows as the map's colours shifting over the days.
 * Values beyond the scale take the end colours. The ground is dimmed under the layer so the dots stand out.
 *
 * One gene has no low and high: the colour marker (hue). Every creature is drawn in its own colour then (the
 * painter's 'genes' mode), whatever its tribe, and the legend shows the colours there are.
 */
import type { Simulation } from '../sim/simulation';
import { GENES } from '../sim/types';
import { GENE_WORDS } from '../sim/words';
import { MARKER_FILL, PAL, flatPanel } from './colors';

/** Number of colour steps (the legend shows each). */
export const GENE_STEPS = 7;

/** Viridis samples at t = 0.2 … 1 (the darkest purples are left out: they vanish on the dark map). */
export const GENE_RAMP: readonly string[] = ['#414487', '#33638d', '#27808e', '#22a884', '#4ec36b', '#a2da37', '#fde725'];
/** Outline (and eyes) of each step: light around the dark low end, so it stands out on the dimmed map, dark around the rest. */
export const GENE_RAMP_LINE: readonly string[] = GENE_RAMP.map((_, i) => (i < 3 ? 'rgb(232,227,216)' : 'rgb(12,12,10)'));

/** Smallest half-width of the scale (gene units), so a population with almost no variety is not all extremes. */
const MIN_HALF = 0.12;

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const C_TEXT = '#e8e3d8';
const C_MUTED = '#aba596';
/** Legend width (CSS px), the same as the other data layers' legends. */
export const GENE_LEGEND_WIDTH = 184;
export const GENE_LEGEND_HEIGHT = 100;
const W = GENE_LEGEND_WIDTH;

/** Gene scale of a run: [lo, hi] in gene units (0..1). Founders' mean ± 2 spreads, at least ±MIN_HALF. */
export function geneScale(sim: Simulation, gene: number): [number, number] {
  const s0 = sim.state.stats.samples[0];
  if (!s0) return [0, 1];
  const m = s0.geneMeans[gene];
  const sd = s0.geneStd[gene];
  if (!Number.isFinite(m)) return [0, 1];
  const half = Math.max(MIN_HALF, 2 * (Number.isFinite(sd) ? sd : 0));
  let lo = m - half;
  let hi = m + half;
  // keep the full width inside 0..1
  if (lo < 0) {
    hi = Math.min(1, hi - lo);
    lo = 0;
  }
  if (hi > 1) {
    lo = Math.max(0, lo - (hi - 1));
    hi = 1;
  }
  return [lo, hi];
}

/** Colour step (0 … GENE_STEPS-1) of a gene value on the scale [lo, hi]. */
export function geneStep(v: number, lo: number, hi: number): number {
  const t = hi > lo ? (v - lo) / (hi - lo) : 0.5;
  const k = Math.floor((t > 0 ? t : 0) * GENE_STEPS);
  return k < 0 ? 0 : k >= GENE_STEPS ? GENE_STEPS - 1 : k;
}

/** Index of a gene that can be shown, or speed. */
export function geneLayerIndex(gene: number | undefined): number {
  return typeof gene === 'number' && Number.isInteger(gene) && gene >= 0 && gene < GENES.length ? gene : 0;
}

/** What the map calls the colour marker: the layer is "Color by gene" already, so "Color" alone would say nothing. */
export const MARKER_NAME = GENE_WORDS.hue.name;

/** The colour marker: creatures show the colour itself, not a place between low and high. */
export function isColorMarker(gene: number): boolean {
  return GENES[gene] === 'hue';
}

/** Dim the ground (world space, over the whole world) so the coloured creatures stand out. */
export function drawGeneWash(ctx: CanvasRenderingContext2D, worldW: number, worldH: number): void {
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, worldW, worldH);
  ctx.globalAlpha = 1;
}

/** Plain words of the legend: title and the words at the low and high end. */
export interface GeneLegendWords {
  name: string;
  lo: string;
  hi: string;
}

/**
 * Legend with its bottom-right corner at (right, bottom) in CSS px (screen space). Shows the plain gene name,
 * the steps from low to high and two marks under the scale: the founders' average ("start") and today's.
 * Returns its height.
 */
export function drawGeneLegend(ctx: CanvasRenderingContext2D, sim: Simulation, gene: number, words: GeneLegendWords, right: number, bottom: number): number {
  const pad = 10;
  const h = GENE_LEGEND_HEIGHT;
  const x = right - W;
  const y = bottom - h;
  flatPanel(ctx, x, y, W, h);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = `11px ${FONT}`;
  ctx.fillStyle = C_MUTED;
  ctx.fillText('Color by gene', x + pad, y + pad + 9);
  ctx.font = `600 12px ${FONT}`;
  ctx.fillStyle = C_TEXT;
  ctx.fillText(clip(ctx, isColorMarker(gene) ? MARKER_NAME : words.name, W - pad * 2), x + pad, y + pad + 25);
  const bw = W - pad * 2;
  const bx = x + pad;
  const by = y + 42;
  if (isColorMarker(gene)) {
    const n = MARKER_FILL.length;
    for (let s = 0; s < n; s++) {
      const sx = bx + Math.round((s * bw) / n);
      ctx.fillStyle = MARKER_FILL[s];
      ctx.fillRect(sx, by, bx + Math.round(((s + 1) * bw) / n) - sx, 10);
    }
    ctx.font = `11px ${FONT}`;
    ctx.fillStyle = C_MUTED;
    ctx.fillText('Inherited, with no other use:', bx, by + 27);
    ctx.fillText('relatives have a similar color.', bx, by + 42);
    return h;
  }
  for (let s = 0; s < GENE_STEPS; s++) {
    const sx = bx + Math.round((s * bw) / GENE_STEPS);
    const ex = bx + Math.round(((s + 1) * bw) / GENE_STEPS);
    ctx.fillStyle = GENE_RAMP[s];
    ctx.fillRect(sx, by, ex - sx, 10);
  }
  // averages under the scale: hollow mark for the founders, filled for today
  const [lo, hi] = geneScale(sim, gene);
  const samples = sim.state.stats.samples;
  const pos = (v: number) => bx + Math.max(0, Math.min(1, hi > lo ? (v - lo) / (hi - lo) : 0.5)) * bw;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const my = by + 12;
  if (first && Number.isFinite(first.geneMeans[gene])) mark(ctx, pos(first.geneMeans[gene]), my, false);
  if (last && last !== first && last.population > 0 && Number.isFinite(last.geneMeans[gene])) mark(ctx, pos(last.geneMeans[gene]), my, true);
  ctx.font = `11px ${FONT}`;
  ctx.fillStyle = C_MUTED;
  ctx.fillText(words.lo, bx, by + 32);
  ctx.fillText(words.hi, bx + bw - ctx.measureText(words.hi).width, by + 32);
  // key for the marks
  const ky = y + h - pad;
  mark(ctx, bx + 4, ky - 8, false);
  ctx.fillStyle = C_MUTED;
  ctx.fillText('average at start', bx + 13, ky);
  const nowX = bx + 13 + ctx.measureText('average at start').width + 14;
  mark(ctx, nowX, ky - 8, true);
  ctx.fillStyle = C_MUTED;
  ctx.fillText('now', nowX + 9, ky);
  return h;
}

/** A small triangle pointing up at (cx, top). */
function mark(ctx: CanvasRenderingContext2D, cx: number, top: number, filled: boolean): void {
  const x = Math.round(cx) + 0.5;
  ctx.beginPath();
  ctx.moveTo(x, top);
  ctx.lineTo(x + 4.5, top + 7);
  ctx.lineTo(x - 4.5, top + 7);
  ctx.closePath();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = C_TEXT;
  ctx.fillStyle = C_TEXT;
  if (filled) ctx.fill();
  else {
    ctx.fillStyle = PAL.panel;
    ctx.fill();
    ctx.stroke();
  }
}

export function clip(ctx: CanvasRenderingContext2D, s: string, maxW: number): string {
  if (ctx.measureText(s).width <= maxW) return s;
  let t = s;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
  return `${t}…`;
}
