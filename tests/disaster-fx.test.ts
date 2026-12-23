import { describe, expect, it } from 'vitest';
import { DisasterFx, disasterText } from '../src/render/effects';
import type { Simulation } from '../src/sim/simulation';
import type { Disaster } from '../src/sim/types';

describe('disaster marks', () => {
  const fakeSim = (disasters: Disaster[], tick: number) => ({ state: { tick, disasters } }) as unknown as Simulation;
  const drought = (over: boolean): Disaster => ({ id: 3, kind: 'drought', x: 100, y: 100, radius: 80, startTick: 0, duration: 300, intensity: 0.8, active: !over });

  it('fades a finished disaster out once and never draws it again while the simulation keeps it', () => {
    const fx = new DisasterFx();
    const list = [drought(false)];
    const sim = fakeSim(list, 100);
    fx.sync(sim, 0);
    expect(fx.trackedCount).toBe(1);
    list[0] = drought(true);
    (sim.state as { tick: number }).tick = 301;
    fx.sync(sim, 1000); // ended: fades
    expect(fx.trackedCount).toBe(1);
    // paused: the same list for a long time
    for (let t = 1250; t < 30000; t += 250) {
      fx.sync(sim, t);
      if (t > 1000 + 6000) expect(fx.trackedCount).toBe(0);
    }
  });

  it('draws at most a dozen of one kind at one place, and names them once', () => {
    const many = Array.from({ length: 40 }, (_, i): Disaster => ({ ...drought(false), id: i + 1, x: 100 + (i % 10) }));
    const fx = new DisasterFx();
    fx.sync(fakeSim([...many, { ...drought(false), id: 99, x: 900 }], 100), 0);
    const drawn: number[] = [];
    fx.forEach((d) => drawn.push(d.id), 1000);
    expect(drawn).toEqual([...many.slice(-12).map((d) => d.id), 99]);
    const whole = new DisasterFx();
    whole.sync(fakeSim(many.map((d) => ({ ...d, radius: 0 })), 100), 0);
    let notes = 0;
    whole.placeNotes({ measureText: () => ({ width: 50 }) } as unknown as CanvasRenderingContext2D, 1000, 1000, 800, { top: 0, right: 0, bottom: 0, left: 0 }, 48, () => ++notes > 0);
    expect(notes).toBe(1);
  });

  it('does not show a disaster that was already over when first seen (a loaded save)', () => {
    const fx = new DisasterFx();
    fx.sync(fakeSim([drought(true)], 350), 0);
    expect(fx.trackedCount).toBe(0);
  });

  it('labels a disaster with its toll', () => {
    const d = drought(false);
    expect(disasterText(d, false)).toBe('Drought');
    d.deaths = 12;
    expect(disasterText(d, false)).toBe('Drought: 12 starved');
    expect(disasterText(d, true)).toBe('Drought over: 12 starved');
    expect(disasterText({ ...d, kind: 'meteor', killed: 45, deaths: 45 }, true)).toBe('Meteor strike: 45 killed');
    expect(disasterText({ ...d, radius: 0, kind: 'coldsnap', deaths: 0 }, true, true)).toBe('Cold snap is over');
  });
});

describe('words of a disaster on the map', () => {
  type Box = [number, number, number, number];
  const world = (disasters: Disaster[], agents: unknown[] = []) => ({ state: { tick: 100, disasters, agents } }) as unknown as Simulation;
  /** A canvas that records the words written on it (6 px a letter), and boxes that are taken once. */
  const paper = (taken: Box[] = []) => {
    const words: { s: string; x: number; y: number }[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (o, k: string) => (k === 'measureText' ? (s: string) => ({ width: s.length * 6 }) : k === 'fillText' ? (s: string, x: number, y: number) => words.push({ s, x, y }) : k in o ? o[k] : () => undefined),
      set: (o, k: string, v) => ((o[k] = v), true),
    }) as unknown as CanvasRenderingContext2D;
    const reserve = (x0: number, y0: number, x1: number, y1: number): boolean => {
      if (taken.some((b) => x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1])) return false;
      taken.push([x0, y0, x1, y1]);
      return true;
    };
    return { ctx, reserve, words, said: () => words.map((w) => w.s) };
  };
  const labels = (fx: DisasterFx, time: number, taken: Box[] = []) => {
    const p = paper(taken);
    fx.drawLabels(p.ctx, time, (x) => x, (y) => y, 1, 1000, 700, 1000, 700, 0, p.reserve);
    return p;
  };
  const INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

  it('says what a meteor did once: over the crater first, in its label when that count is gone or has no room', () => {
    const meteor = { id: 1, kind: 'meteor', x: 400, y: 300, radius: 60, startTick: 98, duration: 60, intensity: 1, active: true, killed: 76, injured: 105, deaths: 76 } as Disaster;
    const over = { ...meteor, active: false };
    const fx = new DisasterFx();
    const sim = world([meteor]);
    fx.sync(sim, 0);
    expect(labels(fx, 1000).said()).toEqual(['76 killed', '105 injured', 'Meteor strike']);
    // (names above and below leave one row over the crater: too low for the count, high enough for the label)
    expect(labels(fx, 1000, [[0, 0, 1000, 205], [0, 240, 1000, 700]]).said()).toEqual(['Meteor strike: 76 killed']);
    sim.state.disasters = [over];
    fx.sync(sim, 3000);
    expect(labels(fx, 6000).said()).toEqual(['Meteor strike: 76 killed']);
    // at top speed it is over before its label has faded in
    const fast = new DisasterFx();
    fast.sync(world([over]), 0);
    expect(labels(fast, 1000).said()).toEqual(['76 killed', '105 injured', 'Meteor strike']);
  });

  it('counts the dead of a meteor at every zoom, inside the picture', () => {
    const fx = new DisasterFx();
    fx.sync(world([{ id: 1, kind: 'meteor', x: 20, y: 300, radius: 60, startTick: 98, duration: 60, intensity: 1, active: true, killed: 75, deaths: 75 } as Disaster]), 0);
    const taken: Box[] = [];
    const p = paper(taken);
    const z = 0.24; // the whole island on a phone
    fx.drawLabels(p.ctx, 1000, (x) => x * z, (y) => y * z, z, 390, 244, 1600, 1000, 0, p.reserve);
    expect(p.said()[0]).toBe('75 killed');
    for (const b of taken) expect(b[0] >= 0 && b[1] >= 0 && b[2] <= 390 && b[3] <= 244).toBe(true);
  });

  it('counts the creatures a plague infects now, and says nothing of them when there are none', () => {
    const plague = { id: 2, kind: 'plague', x: 400, y: 300, radius: 80, startTick: 90, duration: 500, intensity: 1, active: true, infected: 27 } as Disaster;
    const at = (x: number, infection: number, alive = true) => ({ x, y: 300, infection, alive });
    const fx = new DisasterFx();
    const sim = world([plague], [at(390, 1), at(410, 1), at(420, 0), at(430, 1, false), at(900, 1)]);
    fx.sync(sim, 0);
    expect(labels(fx, 1000).said()).toEqual(['Plague: 2 infected']);
    sim.state.agents = [];
    sim.state.tick++;
    fx.sync(sim, 1016);
    expect(labels(fx, 1016).said()).toEqual(['Plague']);
  });

  it('writes beside what covers the map: a label over its mark, the note of a whole-map disaster near the top', () => {
    const fx = new DisasterFx();
    fx.sync(world([{ id: 3, kind: 'blight', x: 400, y: 300, radius: 100, startTick: 90, duration: 500, intensity: 1, active: true } as Disaster, { id: 4, kind: 'drought', x: 500, y: 350, radius: 0, startTick: 90, duration: 500, intensity: 1, active: true } as Disaster]), 0);
    const free: Box[] = [];
    labels(fx, 1000, free);
    const taken: Box[] = [[300, 150, 410, 210]];
    expect(labels(fx, 1000, taken).said()).toEqual(['Blight']);
    expect((free[0][0] + free[0][2]) / 2).toBe(400);
    expect(taken[1][1]).toBe(free[0][1]);
    expect(taken[1][0]).toBeGreaterThanOrEqual(410);
    const p = paper([[0, 0, 620, 600]]);
    fx.placeNotes(p.ctx, 1000, 1000, 700, INSETS, 48, p.reserve);
    fx.drawScreen(p.ctx);
    expect(p.said()).toEqual(['Drought across the whole map']);
    expect(p.words[0].x).toBeGreaterThan(620);
    const full = paper([[0, 0, 1000, 700]]);
    fx.placeNotes(full.ctx, 1000, 1000, 700, INSETS, 48, full.reserve);
    fx.drawScreen(full.ctx);
    expect(full.said()).toEqual([]);
  });

  /** The place that the last sign took, or null. */
  const sign = (fx: DisasterFx, taken: Box[]) => {
    const n = taken.length;
    const said = labels(fx, 1000, taken).said();
    return taken.length > n ? { said, box: taken[n] } : null;
  };
  const plague = (radius: number) => {
    const fx = new DisasterFx();
    const sick = Array.from({ length: 12 }, () => ({ x: 400, y: 300, infection: 1, alive: true }));
    fx.sync(world([{ id: 2, kind: 'plague', x: 400, y: 300, radius, startTick: 90, duration: 500, intensity: 1, active: true } as Disaster], sick), 0);
    return fx;
  };

  it('has its sign over its area, else under it, beside it or in it, and never on what is there', () => {
    const fx = plague(60);
    const [over, under, right] = [[0, 0, 1000, 240], [0, 360, 1000, 700], [460, 240, 1000, 360]] as Box[];
    expect(sign(fx, [])!.box[3]).toBeLessThanOrEqual(240);
    expect(sign(fx, [over])!.box[1]).toBeGreaterThanOrEqual(360);
    expect(sign(fx, [over, under])!.box[0]).toBeGreaterThanOrEqual(460);
    expect(sign(fx, [over, under, right])!.box[2]).toBeLessThanOrEqual(340);
    // with something on every side and a camp in the middle it has room inside only without its toll, then as its triangle alone
    const around: Box[] = [over, under, right, [0, 240, 340, 360]];
    const name = sign(fx, [...around, [385, 292, 415, 312]])!;
    expect(name.said).toEqual(['Plague']);
    expect(name.box[0] >= 340 && name.box[2] <= 460).toBe(true);
    expect(sign(fx, [...around, [340, 285, 460, 330]])!.said).toEqual(['']);
    expect(sign(fx, [[0, 0, 1000, 700]])).toBe(null);
  });

  it('keeps its sign where it is while the camera stands still, and gives it its words back when there is room', () => {
    const fx = plague(60);
    const passer: Box = [390, 200, 410, 240]; // a favorite on its way
    const aside = sign(fx, [passer])!.box;
    expect(aside[0] >= 410 || aside[2] <= 390 || aside[1] >= 240 || aside[3] <= 200).toBe(true);
    fx.still = true;
    expect(sign(fx, [])!.box).toEqual(aside);
    expect(sign(fx, [aside])!.box).not.toEqual(aside);
    fx.still = false;
    const home = sign(fx, [])!.box;
    expect((home[0] + home[2]) / 2).toBe(400);
    fx.still = true;
    expect(sign(fx, [[0, 0, 1000, 278], [0, 322, 1000, 700], [0, 0, 380, 700], [420, 0, 1000, 700]])!.said).toEqual(['']);
    expect(sign(fx, [])!.said).toEqual(['Plague: 12 infected']);
  });

  it('writes the short form of a whole-map disaster where the sentence has no room, the triangle at last, near the top', () => {
    const fx = new DisasterFx();
    fx.sync(world([{ id: 4, kind: 'drought', x: 500, y: 350, radius: 0, startTick: 90, duration: 500, intensity: 1, active: true } as Disaster]), 0);
    const note = (taken: Box[]) => {
      const p = paper(taken);
      const n = taken.length;
      fx.placeNotes(p.ctx, 1000, 390, 640, INSETS, 48, p.reserve);
      fx.drawScreen(p.ctx);
      return { said: p.said(), y: taken[n]?.[1] };
    };
    expect(note([])).toEqual({ said: ['Drought across the whole map'], y: 46 });
    const names: Box[] = [[0, 90, 390, 640], [0, 40, 120, 90], [260, 40, 390, 90]]; // buttons at the top, camps below them
    expect(note([...names])).toEqual({ said: ['Drought'], y: 46 });
    expect(note([...names, [120, 40, 150, 90], [190, 40, 260, 90]])).toEqual({ said: [''], y: 46 });
  });
});

describe('disaster tolls in the simulation', () => {
  const SCENARIO = { id: 'toll-test', name: 'Toll test', tagline: '', description: '', lookFor: [], config: {}, world: {}, populations: [], scheduled: [] };

  it('records meteor casualties and counts deaths of the right cause inside an area', async () => {
    const { Simulation } = await import('../src/sim/simulation');
    const { createAgent } = await import('../src/sim/lifecycle');
    const { randomGenes } = await import('../src/sim/genetics');
    const { startDisaster } = await import('../src/sim/disasters');
    const sim = Simulation.create({ scenario: SCENARIO as never, seed: 3, config: { disasterRate: 0 } });
    const add = (x: number, y: number) => {
      const a = createAgent(sim, { x, y, genes: randomGenes(sim.rng) });
      sim.addAgent(a);
      return a;
    };
    for (let i = 0; i < 6; i++) add(800 + i, 500);
    const m = startDisaster(sim, 'meteor', 800, 500, 100, 1, 1);
    expect(m.killed).toBe(6);
    expect(m.deaths).toBe(6);
    expect(m.injured).toBe(0);
    const d = startDisaster(sim, 'drought', 300, 300, 100, 1, 500);
    const inside = add(310, 300);
    const outside = add(700, 700);
    sim.killAgent(inside, 'starvation');
    sim.killAgent(outside, 'starvation');
    sim.killAgent(add(305, 300), 'old_age'); // not a drought death
    expect(d.deaths).toBe(1);
  });
});
