// The lists of tribes: a place for each, the user's own always among them, and an order that holds still.
import { describe, expect, it } from 'vitest';
import { foundTribe } from '../src/sim/social';
import { PAL, tribeColor, tribeOutline, tribeSwatchStyle } from '../src/render/colors';
import { tribeSummaries } from '../src/ui/analytics';
import { setMyTribe, standing } from '../src/ui/mytribe';
import { tribesToShow } from '../src/ui/tribelist';
import { makeSim, spawn } from './behavior-helpers';

describe('lists of tribes', () => {
  it('show the largest and always the user\'s own', () => {
    const ranked = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21];
    expect(tribesToShow(ranked, 8, undefined)).toEqual(ranked.slice(0, 8));
    expect(tribesToShow(ranked, 8, 12)).toEqual(ranked.slice(0, 8));
    expect(tribesToShow(ranked, 8, 19)).toEqual([...ranked.slice(0, 8), 19]);
    expect(tribesToShow(ranked, 8, 99)).toEqual(ranked.slice(0, 8)); // gone: the line on top tells of it
    expect(tribesToShow(ranked, Infinity, 19)).toEqual(ranked);
  });

  it('keep their order while somebody is in them', () => {
    expect(tribesToShow([3, 1, 2], 8, undefined, [1, 2, 3])).toEqual([1, 2, 3]);
    expect(tribesToShow([4, 3, 1], 8, undefined, [1, 2, 3])).toEqual([1, 2, 3, 4]); // 2 died out, 4 is new
    expect(tribesToShow([3, 1, 2, 4], 3, 4, [1, 2, 3])).toEqual([1, 2, 3, 4]);
  });

  it('count places as the top bar does, also when tribes are of one size', () => {
    const sim = makeSim(3, 120, 80);
    [4, 9, 12, 9].forEach((n, k) => {
      const list = Array.from({ length: n }, (_, i) => spawn(sim, 100 + k * 220 + (i % 6) * 6, 200 + Math.floor(i / 6) * 6));
      foundTribe(sim, list[0], list.slice(1), `Tribe ${k}`);
    });
    const list = tribeSummaries(sim);
    expect(list.map((t) => [t.name, t.members, t.place])).toEqual([['Tribe 2', 12, 1], ['Tribe 1', 9, 2], ['Tribe 3', 9, 2], ['Tribe 0', 4, 4]]);
    for (const t of list) {
      setMyTribe(sim, t.id);
      const s = standing(sim)!;
      expect([t.place, list.length], t.name).toEqual([s.rank, s.of]);
    }
  });

  it('show every mark at 3:1 or better on the panel, by its color or by its light edge', () => {
    const lum = (css: string) => {
      const c = css.startsWith('#') ? [1, 3, 5].map((i) => parseInt(css.slice(i, i + 2), 16)) : css.match(/\d+/g)!.map(Number);
      const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const onPanel = (css: string) => (lum(css) + 0.05) / (lum(PAL.panel) + 0.05);
    let edged = 0;
    for (let slot = 0; slot < 12; slot++) {
      const hue = (slot + 0.5) * 30;
      const css = tribeSwatchStyle(hue).replace(/url\("(.*?)"\)/, (_, u) => decodeURIComponent(u));
      const edge = css.includes('<svg');
      if (edge) edged++;
      expect(css).toContain(tribeColor(hue));
      if (edge) expect(css).toContain(tribeOutline(hue));
      expect(onPanel(edge ? tribeOutline(hue) : tribeColor(hue)), `${slot}: ${tribeColor(hue)}`).toBeGreaterThan(3);
    }
    expect(edged).toBeGreaterThan(1);
    expect(edged).toBeLessThan(12);
  });
});
