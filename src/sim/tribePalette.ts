// OWNER: map agents engineer.
/**
 * Tribe colour slots. A tribe's colour is one of TRIBE_SLOT_COUNT fixed palette entries, chosen to stay
 * apart for viewers with normal vision and with red-green colour blindness (deuteranopia, protanopia):
 * the entries vary in lightness and saturation as well as hue. A tribe stores its slot as a hue
 * (slot × 30°), so saves keep loading: any older hue reads as the nearest slot.
 *
 * When a tribe is founded the simulation picks its slot here, deterministically and without the RNG, as
 * far as possible from the colours of the living tribes (see pickTribeHue). With more tribes than colours
 * a colour is shared, but never together with the marker shape: the hue then also says which other shape
 * the tribe has (see tribeShape). The renderer and the panels draw the slot colours and the shapes
 * (src/render/colors.ts tribeColor, tribeMark).
 */
import type { Tribe } from './types';
import { cbrt, pow, sq } from './math';

/** Number of colour slots. Slot i is stored as hue i × TRIBE_SLOT_STEP. */
export const TRIBE_SLOT_COUNT = 12;
export const TRIBE_SLOT_STEP = 360 / TRIBE_SLOT_COUNT;
/** Number of marker shapes (their drawings are in src/render/colors.ts). */
export const TRIBE_SHAPE_COUNT = 6;
/** Added to the stored hue for each step from the shape a colour normally has: far too little to change the slot. */
const SHAPE_STEP = 1 / 8;

/**
 * sRGB colour of each slot, in hue order of the stored hue (0 red, 30 orange, 60 yellow ... 330 rose).
 * Optimised for the closest pair under normal vision, deuteranopia and protanopia (Machado 2009
 * simulation, CIE76 ΔE), and for the map: every colour is either light (drawn with a near-black outline)
 * or dark (drawn with an off-white one), never in between, because a mid tone sinks into grass or forest
 * whatever its outline. See tests/tribe-palette.test.ts for the floors it keeps.
 */
export const TRIBE_PALETTE: readonly string[] = [
  '#9a3125', // 0: brick red
  '#e0975a', // 30: apricot
  '#d3c54d', // 60: mustard
  '#d9ddbd', // 90: pale sage
  '#95d686', // 120: leaf green
  '#63b797', // 150: jade
  '#9feaeb', // 180: light teal
  '#75b7ef', // 210: sky blue
  '#4042b4', // 240: indigo
  '#614588', // 270: dusk violet
  '#d395c0', // 300: orchid
  '#91295f', // 330: plum
];

/** Palette slot of a stored tribe hue (nearest slot; any finite hue works, others read as slot 0). */
export function tribeSlot(hue: number): number {
  if (!Number.isFinite(hue)) return 0;
  const h = ((hue % 360) + 360) % 360;
  return Math.round(h / TRIBE_SLOT_STEP) % TRIBE_SLOT_COUNT;
}

/** Stored hue of a palette slot. */
export function slotHue(slot: number): number {
  return (((Math.round(slot) % TRIBE_SLOT_COUNT) + TRIBE_SLOT_COUNT) % TRIBE_SLOT_COUNT) * TRIBE_SLOT_STEP;
}

/** Marker shape (0 to 5) of a stored tribe hue: the one that goes with its colour, or another one while colours are shared. */
export function tribeShape(hue: number): number {
  const slot = tribeSlot(hue);
  const k = (hue - slotHue(slot)) / SHAPE_STEP;
  return (slot + (Number.isInteger(k) && k > 0 && k < TRIBE_SHAPE_COUNT ? k : 0)) % TRIBE_SHAPE_COUNT;
}

// ------------------------------------------------------------------ perceptual distance between slots

const DEUTAN = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];
const PROTAN = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4));

function hexToLinear(hex: string): number[] {
  const v = parseInt(hex.slice(1), 16);
  return [toLinear(((v >> 16) & 255) / 255), toLinear(((v >> 8) & 255) / 255), toLinear((v & 255) / 255)];
}

/** Linear RGB through a colour-vision matrix (clamped to the gamut). */
function simulate(lin: number[], m: number[][]): number[] {
  return m.map((r) => Math.max(0, Math.min(1, r[0] * lin[0] + r[1] * lin[1] + r[2] * lin[2])));
}

/** Linear RGB → CIELAB (D65). */
function lab(lin: number[]): number[] {
  const [r, g, b] = lin;
  const x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  const y = r * 0.2126 + g * 0.7152 + b * 0.0722;
  const z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

const dist = (a: number[], b: number[]): number => Math.sqrt(sq(a[0] - b[0]) + sq(a[1] - b[1]) + sq(a[2] - b[2]));

/** CIE76 ΔE between two palette entries as seen with normal vision, deuteranopia and protanopia. */
export function paletteDistances(a: string, b: string): [number, number, number] {
  const la = hexToLinear(a);
  const lb = hexToLinear(b);
  return [
    dist(lab(la), lab(lb)),
    dist(lab(simulate(la, DEUTAN)), lab(simulate(lb, DEUTAN))),
    dist(lab(simulate(la, PROTAN)), lab(simulate(lb, PROTAN))),
  ];
}

/**
 * Slot distance used to pick colours: the worst of the three views, rounded to a whole ΔE so the choice is
 * the same on every JavaScript engine. 0 on the diagonal.
 */
const SLOT_DIST: number[][] = TRIBE_PALETTE.map((a, i) =>
  TRIBE_PALETTE.map((b, j) => (i === j ? 0 : Math.round(Math.min(...paletteDistances(a, b))))),
);

export function slotDistance(a: number, b: number): number {
  return SLOT_DIST[a]?.[b] ?? 0;
}

/** A preferred colour is kept when it is at least this far (ΔE, worst view) from every living tribe. */
export const KEEP_PREFERRED_DE = 24;

/**
 * Hue (a slot) for a new tribe, given the tribes that exist now. Every slot is scored by its distance to
 * the closest colour among the living tribes; the best score wins.
 * - `distinct` (splinter and player-founded tribes): always the best slot; ties go to the slot nearest
 *   `preferred`, then to the lower slot.
 * - otherwise the slot of `preferred` (a scenario's chosen colour, or a random roll) is kept when it is
 *   clearly apart from every living tribe (KEEP_PREFERRED_DE, or as far as any slot gets), else the best.
 * - when every slot is taken, one is shared with a small tribe far from (x, y), the new camp (see sharedHue).
 * Pure and deterministic: no RNG.
 */
export function pickTribeHue(tribes: readonly Tribe[], preferred: number, distinct = false, x = 0, y = 0): number {
  const living = tribes.filter((t) => t.extinctTick === -1);
  const used = living.map((t) => tribeSlot(t.hue));
  const score = (s: number): number => {
    let m = Infinity;
    for (const u of used) m = Math.min(m, slotDistance(s, u));
    return m;
  };
  const pref = tribeSlot(preferred);
  const near = (s: number): number => {
    const d = Math.abs(s - pref) % TRIBE_SLOT_COUNT;
    return Math.min(d, TRIBE_SLOT_COUNT - d);
  };
  let best = -1;
  let bestScore = -1;
  for (let s = 0; s < TRIBE_SLOT_COUNT; s++) {
    const sc = score(s);
    if (sc > bestScore || (sc === bestScore && near(s) < near(best))) {
      best = s;
      bestScore = sc;
    }
  }
  if (bestScore === 0) return sharedHue(living, x, y);
  if (!distinct) {
    const ps = score(pref);
    if (ps >= Math.min(KEEP_PREFERRED_DE, bestScore)) return slotHue(pref);
  }
  return slotHue(best);
}

/**
 * Hue for a tribe with its camp at (x, y) when every colour is taken. The colours of camps nearby are left
 * out: only those count whose nearest camp is at least half as far away as for the farthest colour. Of these
 * it takes the one with the fewest living members, then the farthest, then the lower slot, and the marker
 * shape whose other owners look least like it. Two living tribes never get the same colour and the same shape
 * (LIMITS.tribesKept is below the number of pairs).
 */
function sharedHue(living: readonly Tribe[], x: number, y: number): number {
  const members = new Array<number>(TRIBE_SLOT_COUNT).fill(0);
  const near = new Array<number>(TRIBE_SLOT_COUNT).fill(Infinity); // squared distance to the nearest camp
  const shapes = TRIBE_PALETTE.map(() => new Set<number>());
  for (const t of living) {
    const s = tribeSlot(t.hue);
    members[s] += t.members;
    near[s] = Math.min(near[s], sq(t.homeX - x) + sq(t.homeY - y));
    shapes[s].add(tribeShape(t.hue));
  }
  const free = near.map((_, s) => s).filter((s) => shapes[s].size < TRIBE_SHAPE_COUNT);
  const far = Math.max(...free.map((s) => near[s]));
  const [slot = 0] = free.filter((s) => near[s] * 4 >= far).sort((a, b) => members[a] - members[b] || near[b] - near[a] || a - b);
  let step = 0;
  let apart = -1;
  for (let k = 0; k < TRIBE_SHAPE_COUNT; k++) {
    let d = Infinity;
    for (const t of living) if (tribeShape(t.hue) === (slot + k) % TRIBE_SHAPE_COUNT) d = Math.min(d, slotDistance(slot, tribeSlot(t.hue)));
    if (d > apart) {
      apart = d;
      step = k;
    }
  }
  return slotHue(slot) + step * SHAPE_STEP;
}
