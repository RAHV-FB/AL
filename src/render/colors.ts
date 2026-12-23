// OWNER: map agents engineer. Palette tokens, colour helpers, cached CSS strings, ramp tables and a flat panel.
import { TRIBE_PALETTE, TRIBE_SLOT_COUNT, tribeShape, tribeSlot } from '../sim/tribePalette';

/** Palette tokens shared by the canvas layers (same values as the CSS tokens of the UI). */
export const PAL = {
  bg: '#131210',
  panel: '#1c1b18',
  border: '#302e29',
  border2: '#3e3b34',
  text: '#e8e3d8',
  muted: '#aba596',
  faint: '#938d7f',
  sage: '#8fb573',
  ochre: '#d6a648',
  rust: '#cf5b45',
  water: '#6f9fc2',
  sand: '#c8b48a',
  /** Dark ink for outlines under text and marks. */
  ink: 'rgba(19,18,16,0.88)',
} as const;

/** Flat wash over the land in the middle of the night: [r, g, b, opacity]. */
export const NIGHT_WASH: readonly [number, number, number, number] = [10, 11, 14, 0.52];

/** Line colours of the connections between agents. */
export const TIE = {
  family: PAL.sand,
  friend: PAL.sage,
  enemy: PAL.rust,
} as const;

/** HSL (h 0..360, s/l 0..1) → packed [r,g,b] 0..255 written into `out`. */
export function hslToRgb(h: number, s: number, l: number, out: number[] = [0, 0, 0]): number[] {
  h = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  out[0] = Math.round(f(h + 1 / 3) * 255);
  out[1] = Math.round(f(h) * 255);
  out[2] = Math.round(f(h - 1 / 3) * 255);
  return out;
}

/** Number of hue buckets used for batched agent drawing. */
export const HUE_BUCKETS = 36;

export function hueBucket(h: number): number {
  const b = Math.floor(((((h % 360) + 360) % 360) / 360) * HUE_BUCKETS);
  return b < 0 ? 0 : b >= HUE_BUCKETS ? HUE_BUCKETS - 1 : b;
}

/** Cached `hsl()` strings per hue bucket for a fixed saturation/lightness (no per-frame allocation). */
export function bucketPalette(s: number, l: number, a = 1): string[] {
  const out: string[] = [];
  for (let i = 0; i < HUE_BUCKETS; i++) {
    const h = ((i + 0.5) / HUE_BUCKETS) * 360;
    out.push(a >= 1 ? `hsl(${h.toFixed(0)},${(s * 100).toFixed(0)}%,${(l * 100).toFixed(0)}%)` : `hsla(${h.toFixed(0)},${(s * 100).toFixed(0)}%,${(l * 100).toFixed(0)}%,${a})`);
  }
  return out;
}

/** Bodies in the colour each creature was born with (the hue gene), per hue bucket. */
export const MARKER_FILL: readonly string[] = bucketPalette(0.45, 0.58);

const strCache = new Map<number, string>();
/** Cached `hsla()` string for an arbitrary hue (rounded to 1°) and a style slot (s,l,a combos). */
export function hueColor(h: number, s: number, l: number, a = 1): string {
  const hi = ((Math.round(h) % 360) + 360) % 360;
  const key = hi * 1e6 + Math.round(s * 99) * 1e4 + Math.round(l * 99) * 100 + Math.round(a * 99);
  let v = strCache.get(key);
  if (v === undefined) {
    v = `hsla(${hi},${Math.round(s * 100)}%,${Math.round(l * 100)}%,${Math.round(a * 100) / 100})`;
    if (strCache.size > 4000) strCache.clear();
    strCache.set(key, v);
  }
  return v;
}

/**
 * Earlier fold of the hue wheel into earthy bands (reds to yellows, yellow-greens to greens, a muted blue).
 * Tribes no longer use it (see tribeColor); kept for callers that colour by a raw hue.
 */
export function earthyHue(hue: number): number {
  const h = Number.isFinite(hue) ? (((hue % 360) + 360) % 360) : 0;
  const t = (h / 360) * 170; // 55 + 85 + 30 degrees of allowed bands
  return t < 55 ? t : t < 140 ? 65 + (t - 55) : 195 + (t - 140);
}

/** [r,g,b] 0..255 of each tribe colour slot, and of its outline on the map. */
const SLOT_RGB: number[][] = TRIBE_PALETTE.map((hex) => {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
});
// light colours get a near-black outline, dark ones an off-white one: on any ground, by day or night, either
// the colour or its outline contrasts at least 3:1 (tests/tribe-palette.test.ts)
const isLight = (c: number[]): boolean => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 128;
const SLOT_LINE: number[][] = SLOT_RGB.map((c) => (isLight(c) ? c.map((v) => Math.round(v * 0.06)) : [248, 244, 236].map((w, i) => Math.round(w * 0.95 + c[i] * 0.05))));
const tribeStrCache = new Map<number, string>();

function slotCss(rgb: number[], key: number, a: number): string {
  const ak = Math.round(Math.max(0, Math.min(1, a)) * 100);
  const k = key * 101 + ak;
  let v = tribeStrCache.get(k);
  if (v === undefined) {
    v = ak >= 100 ? `rgb(${rgb[0]},${rgb[1]},${rgb[2]})` : `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${ak / 100})`;
    tribeStrCache.set(k, v);
  }
  return v;
}

/**
 * Tribe colour, the same everywhere (map bodies, camps, territory fill and borders, minimap, legends,
 * panels): the palette slot of the tribe's stored hue (src/sim/tribePalette.ts), a colour-blind-safe set.
 */
export function tribeColor(hue: number, a = 1): string {
  const s = tribeSlot(hue);
  return slotCss(SLOT_RGB[s], s, a);
}

/** Outline of a tribe colour on the map: near black around a light colour, off-white around a dark one. */
export function tribeOutline(hue: number, a = 1): string {
  const s = tribeSlot(hue);
  return slotCss(SLOT_LINE[s], s + TRIBE_SLOT_COUNT, a);
}

/** [r,g,b] 0..255 of a tribe colour, written into `out` (for pixel buffers). */
export function tribeRgb(hue: number, out: number[] = [0, 0, 0]): number[] {
  const c = SLOT_RGB[tribeSlot(hue)];
  out[0] = c[0];
  out[1] = c[1];
  out[2] = c[2];
  return out;
}

/**
 * Second cue besides colour (WCAG 1.4.1): every tribe colour slot also has a marker shape, drawn on the
 * map next to the camp name and in legends and panel swatches. Slots six apart share a shape but have
 * opposite colours; tribes that have to share a colour get different shapes.
 */
export type TribeMark = 'circle' | 'square' | 'triangle' | 'diamond' | 'down' | 'cross';
const MARKS: readonly TribeMark[] = ['circle', 'square', 'triangle', 'diamond', 'down', 'cross'];

export function tribeMark(hue: number): TribeMark {
  return MARKS[tribeShape(hue)];
}

/** Add the path of a tribe marker centred on (x,y) with half-size r (call fill/stroke after). */
export function tribeMarkPath(ctx: CanvasRenderingContext2D, mark: TribeMark, x: number, y: number, r: number): void {
  ctx.beginPath();
  switch (mark) {
    case 'circle':
      ctx.arc(x, y, r * 0.92, 0, Math.PI * 2);
      break;
    case 'square':
      ctx.rect(x - r * 0.8, y - r * 0.8, r * 1.6, r * 1.6);
      break;
    case 'triangle':
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y + r * 0.78);
      ctx.lineTo(x - r, y + r * 0.78);
      break;
    case 'down':
      ctx.moveTo(x - r, y - r * 0.78);
      ctx.lineTo(x + r, y - r * 0.78);
      ctx.lineTo(x, y + r);
      break;
    case 'diamond':
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y);
      break;
    case 'cross': {
      const w = r * 0.36;
      ctx.moveTo(x - w, y - r);
      ctx.lineTo(x + w, y - r);
      ctx.lineTo(x + w, y - w);
      ctx.lineTo(x + r, y - w);
      ctx.lineTo(x + r, y + w);
      ctx.lineTo(x + w, y + w);
      ctx.lineTo(x + w, y + r);
      ctx.lineTo(x - w, y + r);
      ctx.lineTo(x - w, y + w);
      ctx.lineTo(x - r, y + w);
      ctx.lineTo(x - r, y - w);
      ctx.lineTo(x - w, y - w);
      break;
    }
  }
  ctx.closePath();
}

/**
 * Draw a tribe marker like the label text beside it: a dark halo, the tribe colour, and a thin light rim
 * so it never reads as an agent body (any transform; `px` is one screen pixel).
 */
export function drawTribeMark(ctx: CanvasRenderingContext2D, hue: number, x: number, y: number, r: number, px = 1): void {
  tribeMarkPath(ctx, tribeMark(hue), x, y, r);
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3.2 * px;
  ctx.strokeStyle = PAL.ink;
  ctx.stroke();
  ctx.fillStyle = tribeColor(hue);
  ctx.fill();
  ctx.lineWidth = 1.1 * px;
  ctx.strokeStyle = PAL.text;
  ctx.stroke();
}

const MARK_CLIP: Record<TribeMark, string> = {
  circle: 'border-radius:50%',
  square: 'border-radius:1px',
  triangle: 'clip-path:polygon(50% 0,100% 90%,0 90%)',
  down: 'clip-path:polygon(0 10%,100% 10%,50% 100%)',
  diamond: 'clip-path:polygon(50% 0,100% 50%,50% 100%,0 50%)',
  cross: 'clip-path:polygon(32% 0,68% 0,68% 32%,100% 32%,100% 68%,68% 68%,68% 100%,32% 100%,32% 68%,0 68%,0 32%,32% 32%)',
};

/** A tribe colour too dark for the panels has the light outline there that it has on the map (3:1 at least), along the inside of its shape. */
function swatchFill(hue: number): string {
  const color = tribeColor(hue);
  if (isLight(SLOT_RGB[tribeSlot(hue)])) return color;
  const mark = tribeMark(hue);
  const shape = /polygon\((.*)\)/.exec(MARK_CLIP[mark]);
  const line = shape ? `<polygon points='${shape[1].replace(/%/g, '')}'` : mark === 'circle' ? "<circle cx='50' cy='50' r='50'" : "<path d='M0 0h100v100H0z'";
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100' preserveAspectRatio='none'>${line} fill='none' stroke='${tribeOutline(hue)}' stroke-width='${mark === 'cross' ? 17 : 21}'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 0 0/100% 100% ${color}`;
}

/** Inline CSS for an HTML tribe swatch: the tribe colour cut to the tribe's marker shape. */
export function tribeSwatchStyle(hue: number): string {
  return `background:${swatchFill(hue)};${MARK_CLIP[tribeMark(hue)]}`;
}

/** Colour an HTML swatch element as a tribe (colour and marker shape); writes only on change. */
export function paintTribeSwatch(el: HTMLElement, hue: number): void {
  const key = `t${tribeSlot(hue)}`;
  if (el.dataset.tribeSw === key) return;
  el.dataset.tribeSw = key;
  const clip = MARK_CLIP[tribeMark(hue)];
  el.style.background = swatchFill(hue);
  el.style.borderRadius = clip.startsWith('border-radius:') ? clip.slice(14) : '0';
  el.style.clipPath = clip.startsWith('clip-path:') ? clip.slice(10) : '';
}

/** Colour of an agent without a tribe on the map (pale, by its hue gene; same as the map bodies). */
export function lonerColor(hue: number): string {
  return hueColor(((hueBucket(hue) + 0.5) / HUE_BUCKETS) * 360, 0.2, 0.68);
}

/** Plain HTML swatch for an agent without a tribe (round, pale). */
export function paintLonerSwatch(el: HTMLElement, hue: number): void {
  const key = `l${hueBucket(hue)}`;
  if (el.dataset.tribeSw === key) return;
  el.dataset.tribeSw = key;
  el.style.background = lonerColor(hue);
  el.style.borderRadius = '50%';
  el.style.clipPath = '';
}

/** 256-entry RGBA lookup table (Uint8ClampedArray, 1024 bytes) built from colour stops. */
export type Ramp = Uint8ClampedArray;

export function makeRamp(stops: [number, number, number, number, number][]): Ramp {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let j = 0;
    while (j < stops.length - 2 && t > stops[j + 1][0]) j++;
    const a = stops[j];
    const b = stops[Math.min(stops.length - 1, j + 1)];
    const span = b[0] - a[0];
    const u = span > 0 ? Math.min(1, Math.max(0, (t - a[0]) / span)) : 0;
    for (let c = 0; c < 4; c++) lut[i * 4 + c] = a[c + 1] + (b[c + 1] - a[c + 1]) * u;
  }
  return lut;
}

/** Plain panel for canvas legends and notes: flat fill, 1px border, 2px radius (screen space). */
export function flatPanel(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const r = 2;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fillStyle = PAL.panel;
  ctx.fill();
  ctx.strokeStyle = PAL.border2;
  ctx.lineWidth = 1;
  ctx.stroke();
}
