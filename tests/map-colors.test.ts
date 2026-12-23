import { describe, expect, it } from 'vitest';
import { NIGHT_WASH, tribeColor, tribeOutline } from '../src/render/colors';
import { legendSteps } from '../src/render/overlays';
import { GROUND_COLORS } from '../src/render/terrainLayer';
import { TRIBE_SLOT_COUNT, paletteDistances, slotHue } from '../src/sim/tribePalette';

type C = readonly number[];
const parse = (css: string): number[] => css.match(/[\d.]+/g)!.slice(0, 3).map(Number);
const lin = (v: number): number => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const lum = (c: C): number => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const ratio = (a: C, b: C): number => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
const atNight = (c: C): number[] => c.map((v, i) => v + (NIGHT_WASH[i] - v) * NIGHT_WASH[3]);
const hex = (c: C): string => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

describe('creatures stand out on the land', () => {
  const grounds: C[] = [...GROUND_COLORS, ...GROUND_COLORS.map(atNight)];

  it('every tribe color or its outline contrasts at least 3:1 with every ground, by day and by night', () => {
    expect(grounds.length).toBeGreaterThan(30);
    for (let s = 0; s < TRIBE_SLOT_COUNT; s++) {
      const fill = parse(tribeColor(slotHue(s)));
      const line = parse(tribeOutline(slotHue(s)));
      expect(ratio(fill, line), `slot ${s}: color against its own outline`).toBeGreaterThan(4.5);
      for (const g of grounds) expect(Math.max(ratio(fill, g), ratio(line, g)), `slot ${s} on ${hex(g)}`).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('layers of the ground', () => {
  it('brighter means more in every one, in five steps that differ in lightness alone', () => {
    // CIE lightness, 0 (black) to 100 (white)
    const light = (c: C): number => 116 * Math.cbrt(lum(c)) - 16;
    for (const kind of ['food', 'fertility', 'density', 'disease'] as const) {
      const steps = legendSteps(kind).map((s) => light(parse(s!)));
      for (let i = 1; i < steps.length; i++) expect(steps[i] - steps[i - 1], `${kind}: step ${i + 1} against step ${i}`).toBeGreaterThan(9);
      expect(steps[4] - steps[0], `${kind}: most against least`).toBeGreaterThan(55);
    }
  });
});

describe('climate layer', () => {
  it('tells slower from faster regrowth in hue and lightness, for every kind of color vision', () => {
    const steps = legendSteps('climate');
    expect(steps[2]).toBeNull(); // normal regrowth leaves the ground as it is
    const c = [steps[0], steps[1], steps[3], steps[4]].map((s) => parse(s!));
    // from the slowest (darkest) to the fastest (lightest)
    for (let i = 1; i < c.length; i++) expect(lum(c[i])).toBeGreaterThan(lum(c[i - 1]) + 0.05);
    for (const slower of c.slice(0, 2)) for (const faster of c.slice(2)) expect(Math.min(...paletteDistances(hex(slower), hex(faster)))).toBeGreaterThan(40);
    expect(Math.min(...paletteDistances(hex(c[0]), hex(c[1])))).toBeGreaterThan(20);
    expect(Math.min(...paletteDistances(hex(c[2]), hex(c[3])))).toBeGreaterThan(18);
  });
});
