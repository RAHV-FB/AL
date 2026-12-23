import { describe, expect, it } from 'vitest';
import {
  TRIBE_PALETTE,
  TRIBE_SLOT_COUNT,
  paletteDistances,
  pickTribeHue,
  slotDistance,
  slotHue,
  tribeShape,
  tribeSlot,
} from '../src/sim/tribePalette';
import { LIMITS } from '../src/sim/constants';
import { Simulation } from '../src/sim/simulation';
import type { Tribe } from '../src/sim/types';
import { tribeColor, tribeMark, tribeRgb } from '../src/render/colors';
import { tribeColor as panelTribeColor } from '../src/ui/analytics';

const tribe = (id: number, hue: number, extinct = false): Tribe => ({ id, hue, extinctTick: extinct ? 5 : -1 }) as Tribe;

/** Closest pair over a set of slots: [normal, deuteranopia, protanopia] CIE76 ΔE. */
function closest(slots: number[]): [number, number, number] {
  const m: [number, number, number] = [Infinity, Infinity, Infinity];
  for (let i = 0; i < slots.length; i++)
    for (let j = i + 1; j < slots.length; j++) {
      const d = paletteDistances(TRIBE_PALETTE[slots[i]], TRIBE_PALETTE[slots[j]]);
      for (let k = 0; k < 3; k++) m[k] = Math.min(m[k], d[k]);
    }
  return m;
}

describe('tribe palette', () => {
  it('keeps every pair of slots apart with normal vision and red-green colour blindness', () => {
    const all = Array.from({ length: TRIBE_SLOT_COUNT }, (_, i) => i);
    const [n, deu, pro] = closest(all);
    expect(n).toBeGreaterThanOrEqual(25);
    expect(deu).toBeGreaterThanOrEqual(15);
    expect(pro).toBeGreaterThanOrEqual(15);
  });

  it('maps any stored hue (old saves) to the nearest slot', () => {
    expect(tribeSlot(0)).toBe(0);
    expect(tribeSlot(14.9)).toBe(0);
    expect(tribeSlot(15.1)).toBe(1);
    expect(tribeSlot(359)).toBe(0);
    expect(tribeSlot(-30)).toBe(11);
    expect(tribeSlot(NaN)).toBe(0);
    for (let s = 0; s < TRIBE_SLOT_COUNT; s++) expect(tribeSlot(slotHue(s))).toBe(s);
  });

  it('keeps a preferred colour that is clearly apart, else picks the most distinct slot', () => {
    expect(pickTribeHue([], 180)).toBe(180);
    expect(pickTribeHue([tribe(1, 0)], 120)).toBe(120); // red then green: both kept
    // the same colour as a living tribe is never kept
    expect(tribeSlot(pickTribeHue([tribe(1, 120)], 120))).not.toBe(4);
    // an extinct tribe does not block its colour
    expect(pickTribeHue([tribe(1, 120, true)], 120)).toBe(120);
  });

  it('gives a split-off tribe the slot farthest from its parent', () => {
    for (let p = 0; p < TRIBE_SLOT_COUNT; p++) {
      const hue = pickTribeHue([tribe(1, slotHue(p))], slotHue(p) + 30, true);
      const s = tribeSlot(hue);
      let best = 0;
      for (let q = 0; q < TRIBE_SLOT_COUNT; q++) best = Math.max(best, slotDistance(p, q));
      expect(slotDistance(p, s)).toBe(best);
    }
  });

  it('keeps up to 8 tribes founded one after another at least ΔE 10 apart in every view', () => {
    for (let start = 0; start < 360; start += 17) {
      const tribes: Tribe[] = [];
      for (let k = 0; k < 8; k++) tribes.push(tribe(k + 1, pickTribeHue(tribes, (start + k * 137.5) % 360, k % 2 === 1)));
      const slots = tribes.map((t) => tribeSlot(t.hue));
      expect(new Set(slots).size).toBe(8);
      const [n, deu, pro] = closest(slots);
      expect(Math.min(n, deu, pro)).toBeGreaterThanOrEqual(10);
    }
  });

  it('draws the same colour on the map, in the territory fill and in the panels', () => {
    for (let s = 0; s < TRIBE_SLOT_COUNT; s++) {
      const hex = TRIBE_PALETTE[s];
      const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      expect(tribeRgb(slotHue(s))).toEqual(rgb);
      expect(tribeColor(slotHue(s))).toBe(`rgb(${rgb.join(',')})`);
      expect(panelTribeColor(slotHue(s))).toBe(tribeColor(slotHue(s)));
      expect(tribeColor(slotHue(s) + 7)).toBe(tribeColor(slotHue(s))); // an old, off-slot hue
    }
    // neighbouring slots never share a marker shape
    for (let s = 0; s < TRIBE_SLOT_COUNT; s++) expect(tribeMark(slotHue(s))).not.toBe(tribeMark(slotHue(s + 1)));
  });

  // ------------------------------------------------------------ more tribes than colours

  const at = (id: number, hue: number, x: number, y: number, members: number): Tribe => ({ ...tribe(id, hue), homeX: x, homeY: y, members }) as Tribe;
  const look = (t: Tribe): string => `${tribeColor(t.hue)} ${tribeMark(t.hue)}`;

  it('with every colour taken, shares the colour of a small tribe far away, in another shape', () => {
    // twelve camps in a row, one per colour, bigger ones to the left
    const row = Array.from({ length: TRIBE_SLOT_COUNT }, (_, s) => at(s + 1, slotHue(s), s * 100, 0, 60 - s));
    const right = pickTribeHue(row, 0, false, 0, 0);
    expect(tribeSlot(right)).toBe(11); // the smallest, and the farthest from a camp at the left end
    const left = pickTribeHue(row, 330, false, 1100, 0);
    expect(tribeSlot(left)).toBe(5); // from the right end: the smallest one that is at least half as far as the farthest
    for (const [h, s] of [[right, 11], [left, 5]]) {
      expect(tribeColor(h)).toBe(tribeColor(slotHue(s)));
      expect(tribeMark(h)).not.toBe(tribeMark(slotHue(s)));
    }
    // equally small tribes: the one farthest away
    const even = row.map((t) => ({ ...t, members: 20 }));
    expect(tribeSlot(pickTribeHue(even, 0, false, 0, 0))).toBe(11);
    expect(tribeSlot(pickTribeHue(even, 0, false, 1100, 0))).toBe(0);
    // a colour that is free again is taken on its own, in its own shape
    row[7].extinctTick = 5;
    expect(pickTribeHue(row, 0, true, 0, 0)).toBe(slotHue(7));
  });

  it('never gives two living tribes the same colour and shape, up to the limit of living tribes', () => {
    let seed = 7;
    const roll = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const tribes: Tribe[] = [];
    for (let k = 0; k < 400; k++) {
      const living = tribes.filter((t) => t.extinctTick === -1);
      if (living.length >= LIMITS.tribesKept) living[roll(living.length)].extinctTick = k;
      const x = roll(1600);
      const y = roll(1000);
      tribes.push(at(k, pickTribeHue(tribes, roll(360), k % 2 === 1, x, y), x, y, roll(120)));
      const now = tribes.filter((t) => t.extinctTick === -1).map(look);
      expect(new Set(now).size).toBe(now.length);
    }
  });

  it('keeps 24 tribes founded in one world apart', () => {
    const populations = Array.from({ length: 24 }, (_, k) => ({ x: 300 + (k % 6) * 200, y: 250 + Math.floor(k / 6) * 160, count: 4, radius: 15, tribe: 'new' as const }));
    const sim = Simulation.create({ scenario: { id: 't', name: 'T', tagline: '', description: '', lookFor: [], config: {}, world: {}, populations, scheduled: [] }, seed: 3 });
    const living = sim.state.tribes.filter((t) => t.extinctTick === -1);
    expect(living.length).toBeGreaterThan(18);
    expect(new Set(living.map(look)).size).toBe(living.length);
    expect(new Set(living.map((t) => tribeColor(t.hue))).size).toBe(TRIBE_SLOT_COUNT);
  });

  it('reads the hues of older saves as before: their colour with its usual shape', () => {
    for (const hue of [0, 7, 29, 31, 137, 203.4, 359, 300.7]) expect(tribeShape(hue)).toBe(tribeSlot(hue) % 6);
  });
});
