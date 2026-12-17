import { describe, expect, it } from 'vitest';
import {
  TRIBE_PALETTE,
  TRIBE_SLOT_COUNT,
  paletteDistances,
  pickTribeHue,
  slotDistance,
  slotHue,
  tribeSlot,
} from '../src/sim/tribePalette';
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
});
