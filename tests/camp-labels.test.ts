import { describe, expect, it, vi } from 'vitest';
import { CampLabels, LABEL_PLACES, labelPlace, spotAt } from '../src/render/campLabels';
import { OverlayLayer } from '../src/render/overlays';
import type { OverlayKind } from '../src/render/renderer';
import type { Simulation } from '../src/sim/simulation';
import { GENES, type Tribe } from '../src/sim/types';

type Box = [number, number, number, number];
const hit = (a: Box, b: Box): boolean => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/** A canvas that only records the text written on it (6 px a letter). */
function fakeCanvas(): { ctx: CanvasRenderingContext2D; texts: string[]; marks: () => number } {
  const texts: string[] = [];
  let marks = 0;
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (o, k: string) => {
      if (k === 'measureText') return (s: string) => ({ width: s.length * 6 });
      if (k === 'fillText') return (s: string) => texts.push(s);
      if (k === 'fill') return () => marks++;
      return k in o ? o[k] : () => undefined;
    },
    set: (o, k: string, v) => ((o[k] = v), true),
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts, marks: () => marks };
}

const tribe = (id: number, x: number, y: number, members: number, name = `Tribe number ${id}`): Tribe => ({ id, name, hue: (id * 30) % 360, homeX: x, homeY: y, members, stockpile: 1234, extinctTick: -1 }) as Tribe;

const world = (tribes: Tribe[]): Simulation => ({ state: { tribes } }) as unknown as Simulation;

function run(tribes: Tribe[] | Simulation, z: number, vw = 390, vh = 330, taken: Box[] = [], labels = new CampLabels()) {
  const { ctx, texts, marks } = fakeCanvas();
  const boxes: Box[] = [...taken];
  const sim = Array.isArray(tribes) ? world(tribes) : tribes;
  const reserve = (x0: number, y0: number, x1: number, y1: number): boolean => {
    if (boxes.some((b) => hit(b, [x0, y0, x1, y1]))) return false;
    boxes.push([x0, y0, x1, y1]);
    return true;
  };
  labels.draw(ctx, sim, z, 7, (x) => x * z, (y) => y * z, vw, vh, reserve);
  return { texts, marks: marks(), names: boxes.slice(taken.length), labels };
}

describe('tribe names on the map', () => {
  it('writes the name and its marker shape at the zoom of a whole world on a phone', () => {
    const r = run([tribe(1, 400, 300, 50), tribe(2, 1100, 900, 20)], 0.24);
    expect(r.texts).toEqual(['Tribe number 1', 'Tribe number 2']);
    expect(r.marks).toBe(2);
  });

  it('moves a name to another side of its camp when the first place is taken, and never over a camp', () => {
    // three camps on top of each other: all names below would collide
    const r = run([tribe(1, 700, 600, 50), tribe(2, 740, 620, 40), tribe(3, 690, 650, 30)], 0.24);
    expect(r.texts.length).toBe(3);
    for (let i = 0; i < r.names.length; i++) {
      for (let j = i + 1; j < r.names.length; j++) expect(hit(r.names[i], r.names[j])).toBe(false);
      for (const [x, y] of [[700, 600], [740, 620], [690, 650]]) expect(hit(r.names[i], [x * 0.24 - 6, y * 0.24 - 6, x * 0.24 + 6, y * 0.24 + 5])).toBe(false);
      const [x0, y0, x1, y1] = r.names[i];
      expect(x0 >= 0 && y0 >= 0 && x1 <= 390 && y1 <= 330).toBe(true);
    }
  });

  it('still draws the marker shape when no place is free for the name', () => {
    const r = run([tribe(1, 700, 600, 50)], 0.24, 390, 330, [[0, 0, 390, 330]]);
    expect(r.texts).toEqual([]);
    expect(r.marks).toBe(1);
  });

  it('keeps a name where it is while the zoom stands still', () => {
    const labels = new CampLabels();
    const t = world([tribe(1, 700, 600, 50)]);
    const blocked = run(t, 0.24, 390, 330, [[100, 140, 260, 200]], labels); // the place below is taken
    const freed = run(t, 0.24, 390, 330, [], labels);
    expect(freed.names).toEqual(blocked.names);
    expect(run(t, 0.25, 390, 330, [], labels).names).not.toEqual(blocked.names); // zooming lays it out afresh
  });

  it('has eight places, none of them on the camp', () => {
    const at = { x: 0, y: 0 };
    const seen = new Set<string>();
    for (let i = 0; i < LABEL_PLACES; i++) {
      labelPlace(i, 100, 94, 105, 6.6, 80, 17, at);
      seen.add(`${at.x},${at.y}`);
      expect(hit([at.x, at.y, at.x + 80, at.y + 17], [93.4, 94, 106.6, 105])).toBe(false);
    }
    expect(seen.size).toBe(LABEL_PLACES);
  });

  it('finds the tribe under a point, by its camp or its name', () => {
    const { labels } = run([tribe(1, 400, 300, 50), tribe(2, 1100, 900, 20)], 0.24);
    const name = labels.spots.filter((s) => s.id === 2)[1];
    expect(spotAt(labels.spots, (name.x0 + name.x1) / 2, (name.y0 + name.y1) / 2)).toBe(2);
    expect(spotAt(labels.spots, 400 * 0.24, 300 * 0.24)).toBe(1);
    expect(spotAt(labels.spots, 10, 320)).toBe(-1);
    expect(spotAt(labels.spots, name.x1 + 5, name.y0 + 2)).toBe(-1);
    expect(spotAt(labels.spots, name.x1 + 5, name.y0 + 2, 8)).toBe(2);
  });
});

describe('the legend of the territory layer', () => {
  it('keeps names and tile counts apart, writes thousands with a comma, and knows whose row a point is on', () => {
    const { ctx } = fakeCanvas();
    const written: { s: string; x: number }[] = [];
    const g = new Proxy(ctx as unknown as Record<string, unknown>, {
      get: (o, k: string) => (k === 'fillText' ? (s: string, x: number) => written.push({ s, x }) : o[k]),
      set: (o, k: string, v) => ((o[k] = v), true),
    }) as unknown as CanvasRenderingContext2D;
    const names = ['Verdant Foragers', 'Crimson Raiders', 'The wanderers of the northern hills'];
    const tribes = names.map((name, i) => ({ ...tribe(i + 1, 0, 0, 10, name), territory: [1433, 2102, 7][i] }) as Tribe);
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({}) }) });
    const o = new OverlayLayer();
    vi.unstubAllGlobals();
    o.drawLegend(g, world(tribes), 'territory', 300, 200);
    const text = written.map((w) => w.s);
    expect(text.slice(0, 2)).toEqual(['Tribal territory', 'tiles']);
    expect(text.filter((_, i) => i > 1 && i % 2 === 1)).toEqual(['2,102', '1,433', '7']); // the largest first
    for (let i = 2; i < written.length; i += 2) expect(written[i].x + written[i].s.length * 6, written[i].s).toBeLessThan(written[i + 1].x);
    expect(text[2]).toBe('Crimson Raiders');
    expect(text[6]).toMatch(/^The wanderers.*…$/);
    expect(o.rows.map((r) => r.id)).toEqual([2, 1, 3]);
    for (const r of o.rows) expect(spotAt(o.rows, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2)).toBe(r.id);
    o.drawLegend(g, world(tribes), 'food', 300, 200);
    expect(o.rows).toEqual([]);
  });

  it('is one line on a small phone, as is every other one: it fits beside the buttons, nothing in it overlaps, a tap opens its tribe', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({}) }) });
    const o = new OverlayLayer();
    vi.unstubAllGlobals();
    const { ctx, texts } = fakeCanvas();
    const room = 284; // 360 px without the zoom buttons
    const sim = world([{ ...tribe(1, 0, 0, 10, 'Verdant Foragers'), territory: 1433 }, { ...tribe(2, 0, 0, 10, 'The wanderers of the northern hills'), territory: 2102 }] as Tribe[]);
    const layers: [OverlayKind, number][] = [['food', 0], ['fertility', 0], ['density', 0], ['territory', 0], ['disease', 0], ['climate', 0], ...GENES.map((_, i): [OverlayKind, number] => ['gene', i])];
    for (const [kind, gene] of layers) {
      const line = o.line(ctx, sim, kind, gene, room);
      const what = `${kind} ${gene}: ${line.words.map((w) => w.text).join(' ')}`;
      expect(line.w, what).toBeLessThanOrEqual(room);
      const parts = [...line.words.map((w) => [w.at, w.at + w.text.length * 6]), ...(line.scale ? [[line.scale.at, line.scale.at + line.scale.w]] : []), ...(line.tribe ? [[line.tribe.at - 5, line.tribe.at + 5]] : [])].sort((a, b) => a[0] - b[0]);
      expect(parts.length, what).toBeGreaterThan(2);
      parts.forEach(([x0, x1], i) => expect(x0 >= (i ? parts[i - 1][1] + 4 : 8) && x1 <= line.w - 8, what).toBe(true));
    }
    const line = o.line(ctx, sim, 'territory', 0, room);
    texts.length = 0;
    o.drawLine(ctx, line, 20, 400);
    expect(texts).toEqual(['Most land', expect.stringMatching(/^The wanderers.*…$/), '2,102 tiles']);
    expect(spotAt(o.rows, 60, 413)).toBe(2);
    expect(o.line(ctx, world([]), 'territory', 0, room).words.map((w) => w.text)).toEqual(['No tribes yet']);
  });
});
