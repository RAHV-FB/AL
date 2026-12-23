import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentPainter, DETAIL_ZOOM, EYE_ZOOM, SICK_COLOR, agentRadius } from '../src/render/agents';
import { PAL } from '../src/render/colors';
import { LifeMarks } from '../src/render/marks';
import { Motion } from '../src/render/motion';
import { ACTIONS, NONE, type Agent } from '../src/sim/types';
import type { Simulation } from '../src/sim/simulation';
import { TRIBE_PALETTE } from '../src/sim/tribePalette';

const creature = (id: number, x: number, y: number, more: Partial<Agent> = {}): Agent =>
  ({ id, x, y, alive: true, heading: 0, age: 1e6, traits: { size: 1, hue: 30, maturityAge: 100, maxHealth: 100 }, health: 100, action: 'wander', targetId: NONE, parents: [NONE, NONE], tribeId: NONE, carried: 0, infection: 0, ...more }) as Agent;

const world = (agents: Agent[], tick = 100): Simulation => ({ state: { agents, tick, tribes: [], world: { tileSize: 8 } }, getAgent: (id: number) => agents.find((a) => a.id === id) }) as unknown as Simulation;

/** The next tick of the same world, with other creatures in it. */
function next(sim: Simulation, agents: Agent[], ticks = 1): void {
  sim.state.agents = agents;
  sim.state.tick += ticks;
  (sim as { getAgent: unknown }).getAgent = (id: number) => agents.find((a) => a.id === id);
}

/** A canvas that records every filled or stroked circle with its colour. */
function canvas() {
  type Arc = { x: number; y: number; r: number; color: string; alpha: number; fill: boolean };
  const done: Arc[] = [];
  let path: { x: number; y: number; r: number }[] = [];
  let curves = 0;
  const flush = (o: Record<string, unknown>, fill: boolean) => done.push(...path.map((p) => ({ ...p, color: String(o[fill ? 'fillStyle' : 'strokeStyle']), alpha: Number(o.globalAlpha ?? 1), fill })));
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (o, k: string) => {
      if (k === 'beginPath') return () => (path = []);
      if (k === 'arc') return (x: number, y: number, r: number) => path.push({ x, y, r });
      if (k === 'quadraticCurveTo') return () => curves++;
      if (k === 'fill' || k === 'stroke') return () => flush(o, k === 'fill');
      return k in o ? o[k] : () => undefined;
    },
    set: (o, k: string, v) => ((o[k] = v), true),
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, done, curves: () => curves };
}

const flat = (v: number): number => v;

describe('marks for births, deaths and fights', () => {
  it('marks a newborn and the place where a creature died, once each', () => {
    const m = new LifeMarks();
    const [a, b, c] = [creature(1, 10, 10), creature(2, 50, 50), creature(3, 90, 90)];
    const sim = world([a, b, c]);
    m.sync(sim, 0);
    expect([m.count('birth'), m.count('death')]).toEqual([0, 0]);
    next(sim, [a, c, creature(4, 12, 12, { parents: [1, 3] })]);
    m.sync(sim, 16);
    m.sync(sim, 32); // the same tick again: nothing new
    expect([m.count('birth'), m.count('death')]).toEqual([1, 1]);
    const g = canvas();
    m.draw(g.ctx, 40, 0.4);
    expect(g.done.some((r) => r.x === 50 && r.y === 50)).toBe(true);
    m.draw(canvas().ctx, 3000, 0.4);
    expect([m.count('birth'), m.count('death')]).toEqual([0, 0]);
  });

  it('shows nothing for a creature the user added, another world, a step back in time or a long jump', () => {
    const m = new LifeMarks();
    const a = creature(1, 10, 10);
    const sim = world([a, creature(2, 50, 50)]);
    m.sync(sim, 0);
    next(sim, [a, creature(2, 50, 50), creature(9, 70, 70)]);
    m.sync(sim, 16);
    expect(m.count('birth')).toBe(0);
    next(sim, [a], 5000);
    m.sync(sim, 32);
    expect(m.count('death')).toBe(0);
    next(sim, [], -40);
    m.sync(sim, 48);
    expect(m.count('death')).toBe(0);
    m.sync(world([creature(5, 1, 1, { parents: [1, 2] })], 200), 64);
    expect(m.count('birth')).toBe(0);
  });

  it('does not mark the many first children of a world that begins, only those born later', () => {
    const m = new LifeMarks();
    const [a, b] = [creature(1, 10, 10), creature(2, 50, 50)];
    const sim = world([a, b], 0);
    m.sync(sim, 0);
    const first = Array.from({ length: 30 }, (_, i) => creature(3 + i, 12 + i, 12, { parents: [1, 2] }));
    next(sim, [a, b, ...first], 5);
    m.sync(sim, 16);
    expect(m.count('birth')).toBe(0);
    next(sim, [a, b, ...first], 100);
    m.sync(sim, 32); // and they are not made up for afterwards
    expect(m.count('birth')).toBe(0);
    next(sim, [a, b, ...first, creature(40, 20, 20, { parents: [1, 2] })]);
    m.sync(sim, 48);
    expect(m.count('birth')).toBe(1);
  });

  it('shows none of them in a quiet view, not even those it finds there, and starts afresh after it', () => {
    const m = new LifeMarks();
    const [a, b, c] = [creature(1, 10, 10), creature(2, 50, 50), creature(3, 12, 12, { parents: [1, 2] })];
    const sim = world([a, b]);
    m.sync(sim, 0);
    next(sim, [a, c]);
    m.sync(sim, 16);
    expect([m.count('birth'), m.count('death')]).toEqual([1, 1]);
    next(sim, [a, c, creature(4, 14, 14, { parents: [1, 2] })]);
    m.sync(sim, 32, true);
    expect([m.count('birth'), m.count('death')]).toEqual([0, 0]);
    m.sync(sim, 48);
    expect(m.count('birth')).toBe(0);
  });

  it('gives a melee one mark, only while a blow can land, and leaves it to the glyphs up close', () => {
    const m = new LifeMarks();
    const foe = creature(1, 11, 10);
    const sim = world([foe]);
    m.sync(sim, 0);
    next(sim, [foe, creature(2, 14, 10, { action: 'attack', targetId: 1 }), creature(3, 11, 13, { action: 'attack', targetId: 1 }), creature(4, 300, 10, { action: 'attack', targetId: 1 })]);
    m.sync(sim, 16);
    expect(m.count('fight')).toBe(1);
    const count = (z: number) => {
      let strokes = 0;
      const g = canvas();
      const ctx = new Proxy(g.ctx, { get: (o, k: string) => (k === 'stroke' ? () => strokes++ : Reflect.get(o, k)), set: (o, k, v) => Reflect.set(o, k, v) });
      m.draw(ctx, 20, z);
      return strokes;
    };
    expect(count(0.4)).toBe(2);
    expect(count(DETAIL_ZOOM)).toBe(0);
  });

  it('never keeps more than a handful of marks in a disaster', () => {
    const m = new LifeMarks();
    const all = Array.from({ length: 800 }, (_, i) => creature(i + 1, i, i));
    const sim = world(all);
    m.sync(sim, 0);
    next(sim, []);
    m.sync(sim, 16);
    expect(m.count('death')).toBeLessThanOrEqual(60);
  });
});

describe('the ring on a place the user asked to see', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('pulses there for about two seconds', () => {
    const m = new LifeMarks();
    const sim = world([]);
    m.sync(sim, 1000);
    m.ping(30, 40);
    const rings = (t: number) => {
      const g = canvas();
      m.drawPing(g.ctx, t, flat, flat);
      return g.done;
    };
    const early = rings(1100);
    expect(early.length).toBeGreaterThan(0);
    expect(early.every((r) => r.x === 30 && r.y === 40)).toBe(true);
    expect(Math.max(...rings(1400).map((r) => r.r))).toBeGreaterThan(Math.max(...early.map((r) => r.r)));
    expect(rings(2900).length).toBeGreaterThan(0);
    expect(rings(3300).length).toBe(0);
    // on a busy machine the next frame may come late: the two seconds start with it
    m.ping(30, 40);
    expect(rings(9000).length).toBeGreaterThan(0);
    expect(rings(10900).length).toBeGreaterThan(0);
    expect(rings(11300).length).toBe(0);
  });

  it('stands still with reduced motion', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.resetModules();
    const { LifeMarks: Calm } = await import('../src/render/marks');
    const m = new Calm();
    m.sync(world([]), 0);
    m.ping(30, 40);
    const rings = (t: number) => {
      const g = canvas();
      m.drawPing(g.ctx, t, flat, flat);
      return JSON.stringify(g.done);
    };
    expect(rings(100)).not.toBe('[]');
    expect(rings(1900)).toBe(rings(100));
    expect(rings(2600)).toBe('[]');
  });
});

describe('creatures up close', () => {
  const draw = (a: Agent, zoom: number) => {
    const sim = world([a]);
    const p = new AgentPainter(new Motion());
    p.collect(sim, zoom, -1000, -1000, 1000, 1000, 0, 'tribe');
    const g = canvas();
    p.draw(g.ctx, sim, zoom);
    return g;
  };

  it('looks where it is heading, and closes its eyes to sleep', () => {
    const r = agentRadius(creature(1, 0, 0));
    const eyes = (h: number, action: Agent['action']) => draw(creature(1, 0, 0, { heading: h, action }), EYE_ZOOM).done.filter((c) => c.r < r * 0.4);
    const ahead = eyes(0, 'wander');
    expect(ahead.length).toBe(2);
    expect(ahead.every((e) => e.x > r * 0.3)).toBe(true);
    expect(eyes(Math.PI, 'wander').every((e) => e.x < -r * 0.3)).toBe(true);
    expect(eyes(0, 'rest').length).toBe(0);
    expect(draw(creature(1, 0, 0, { action: 'rest' }), EYE_ZOOM).curves()).toBe(4);
    expect(draw(creature(1, 0, 0), DETAIL_ZOOM).done.filter((c) => c.r < r * 0.4).length).toBe(0);
    expect(ACTIONS).toContain('rest');
  });

  it('has a cross when it is sick, large enough to see at every zoom, and no ring', () => {
    const marks = (infection: number, zoom: number) => {
      const sim = world([creature(1, 0, 0, { infection })]);
      const p = new AgentPainter(new Motion());
      p.collect(sim, zoom, -1000, -1000, 1000, 1000, 0, 'tribe');
      const g = canvas();
      const bars: number[] = [];
      (g.ctx as unknown as { fillRect: unknown }).fillRect = (_x: number, _y: number, w: number, h: number) => void bars.push(Math.max(w, h) * zoom);
      p.draw(g.ctx, sim, zoom);
      return { bars, rings: g.done.filter((c) => !c.fill).length };
    };
    for (const zoom of [0.24, 1, DETAIL_ZOOM, 8]) {
      expect(marks(0, zoom).bars).toEqual([]);
      const { bars, rings } = marks(0.5, zoom);
      expect(bars.length).toBe(4); // two bars, each on its dark edge
      expect(bars[2]).toBeGreaterThanOrEqual(6); // smaller only on the smallest map
      expect(bars[0] - bars[2]).toBeGreaterThanOrEqual(3.3); // the edge that tells it apart on a yellow tribe
      expect(rings).toBe(marks(0, zoom).rings);
    }
  });

  it('has a cross that stands out from every tribe color, by itself or by its dark edge', () => {
    const light = (hex: string): number => [0.2126, 0.7152, 0.0722].reduce((sum, w, i) => sum + w * (parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255) ** 2.2, 0);
    const contrast = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const ink = light('#131210');
    expect(PAL.ink).toMatch(/^rgba\(19,18,16,0\.[89]/);
    expect(contrast(light(SICK_COLOR), ink)).toBeGreaterThan(12);
    for (const color of TRIBE_PALETTE) expect(Math.max(contrast(light(color), light(SICK_COLOR)), contrast(light(color), ink)), color).toBeGreaterThan(5);
  });

  it('carries food outside its body, more of it as a bigger bundle', () => {
    const r = agentRadius(creature(1, 0, 0));
    const load = (carried: number) => draw(creature(1, 0, 0, { carried }), 8).done.filter((c) => c.color === PAL.ochre && c.fill);
    expect(load(0).length).toBe(0);
    const [small] = load(1);
    const [big] = load(9);
    expect(Math.hypot(small.x, small.y) + small.r).toBeGreaterThan(r * 1.2);
    expect(Math.hypot(small.x, small.y)).toBeGreaterThan(r);
    expect(big.r).toBeGreaterThan(small.r);
  });
});
