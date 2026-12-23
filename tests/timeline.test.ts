/**
 * The timeline: any moment of the run can be gone to, and it is the same world again to the last bit, with what
 * the user did in between; it goes on as it did until the user does something new; the run that was left stays
 * complete; and long runs keep a bounded number of points, spread so that no moment is far from one.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import type { Intervention, ScenarioDef } from '../src/sim/types';
import { History, Trip } from '../src/ui/history';

const folk = { speed: 0.5, size: 0.45, perception: 0.5, metabolism: 0.45, aggression: 0.35, sociability: 0.75, altruism: 0.5, fertility: 0.7, longevity: 0.5, immunity: 0.5, efficiency: 0.6, spread: 0.1 };
/** A small island: a day of it takes a fraction of a second. */
const ISLET: ScenarioDef = {
  id: 'islet',
  name: 'Islet',
  tagline: '',
  description: '',
  lookFor: [],
  config: { worldWidth: 60, worldHeight: 40, maxAgents: 90, disasterRate: 1 },
  world: {},
  populations: [
    { x: 180, y: 160, count: 24, radius: 50, template: folk, tribe: 'new', tribeName: 'West' },
    { x: 320, y: 170, count: 24, radius: 50, template: folk, tribe: 'new', tribeName: 'East' },
  ],
  scheduled: [{ tick: 700, intervention: { kind: 'disaster', disaster: 'bloom', x: 200, y: 160, radius: 80, intensity: 0.8, duration: 300 }, note: 'A rich season.' }],
};

/** What the app does each tick. The hashes of `watch` are noted, to be compared later. */
class Run {
  readonly hashes = new Map<number, string>();
  sim: Simulation;
  readonly h: History;
  constructor(
    private readonly watch: (tick: number) => boolean,
    limits?: ConstructorParameters<typeof History>[0],
    dayLength = 600,
  ) {
    this.sim = Simulation.create({ scenario: ISLET, seed: 11, config: { dayLength } });
    this.h = new History(limits);
    this.h.start(this.sim);
    this.note();
  }
  /** The world just before anything is done to it at this tick. */
  note(): void {
    if (this.watch(this.sim.tick) && !this.hashes.has(this.sim.tick)) this.hashes.set(this.sim.tick, this.sim.hash());
  }
  to(tick: number): void {
    while (this.sim.tick < tick) {
      this.sim.step();
      this.h.tick(this.sim);
      this.note();
    }
  }
  /** `now`: done while time stands still. Else it waits for the next tick, as in older recordings. */
  act(iv: Intervention, now = true): void {
    this.h.before(this.sim, iv, this.sim.tick * 1000);
    this.sim.enqueue(iv);
    if (now) this.sim.applyPending();
  }
  go(tick: number): Simulation {
    const trip = new Trip(this.h.route(tick, this.sim)!);
    while (!trip.run(5));
    this.sim = this.h.arrive(trip, this.sim);
    return this.sim;
  }
}

const meteor = (x: number, y: number): Intervention => ({ kind: 'disaster', disaster: 'meteor', x, y, radius: 60, intensity: 1, duration: 60 });
const food = (stroke: number, x: number): Intervention => ({ kind: 'addFood', x, y: 160, radius: 30, amount: 6, stroke });

/** Two and a half days with things done to the world, alone and several at one tick. */
function eventful(): Run {
  const r = new Run((t) => [0, 1, 3, 140, 500, 560, 640, 700, 1010, 1200, 1290, 1300, 1499, 1500].includes(t));
  r.to(130);
  r.act({ kind: 'spawn', x: 250, y: 150, count: 9, radius: 30, tribe: 'new' });
  r.to(500);
  r.act(food(1, 180));
  r.act(food(1, 190));
  r.act({ kind: 'setConfig', patch: { foodRegen: 1.7 } });
  r.to(801);
  r.act(meteor(300, 170));
  r.to(1200);
  r.act({ kind: 'paintTerrain', x: 240, y: 150, radius: 24, terrain: 1 }, false);
  r.act({ kind: 'killAgent', id: r.sim.state.agents[3].id }, false);
  r.to(1500);
  return r;
}

describe('going to a moment', () => {
  it('is the same world again, and it goes on the same way, with everything the user did', () => {
    const r = eventful();
    for (const [there, on] of [[640, 1010], [1200, 1290], [500, 560], [1499, 1500], [3, 140], [0, 1]] as const) {
      const w = r.go(there);
      expect(w.tick).toBe(there);
      expect(w.hash(), `arriving at ${there}`).toBe(r.hashes.get(there));
      r.to(on);
      expect(r.sim.hash(), `from ${there} on to ${on}`).toBe(r.hashes.get(on));
    }
  });

  it('several times in a row, forward too, and back to the end that was left: not a tick is lost', () => {
    const r = eventful();
    const end = r.sim.hash();
    r.go(300);
    r.go(1100);
    r.go(900);
    expect(r.h.span(r.sim)).toEqual({ from: 0, to: 1500, now: 900 });
    expect(r.h.end!.tick).toBe(1500);
    expect(r.h.left).toEqual([]); // only looked at: no other run came of it
    const back = r.h.goTo(r.h.end!, r.sim);
    expect(back.tick).toBe(1500);
    expect(back.hash()).toBe(end);
    expect(r.h.end).toBeNull();
    expect(r.h.undoPoint!.label).toMatch(/^Killed/);
  });

  it('watched again to its end, it is the run itself once more', () => {
    const r = eventful();
    r.go(1100);
    const straight = Simulation.fromState(structuredClone(r.h.end!.state));
    straight.run(120);
    r.to(1620);
    expect(r.h.end).toBeNull();
    expect(r.sim.state.pendingReplay).toBeUndefined();
    expect(r.sim.hash()).toBe(straight.hash());
  });
});

describe('a new branch', () => {
  it('starts with the first new thing the user does: later actions stay with the old run, which stays complete', () => {
    const r = eventful();
    const end = r.sim.hash();
    r.go(700);
    expect(r.sim.state.pendingReplay!.length).toBe(3);
    r.act(food(7, 330));
    expect(r.sim.state.pendingReplay).toBeUndefined();
    expect(r.h.end).toBeNull();
    r.to(1000);
    const labels = r.h.points.filter((p) => p.kind === 'action').map((p) => p.label);
    expect(labels).toEqual(['Added food', 'Changed plant regrowth', 'Added food', 'Added creatures']); // no meteor here
    expect(r.h.span(r.sim).to).toBe(1000);

    // from one run to the other and back
    const [old] = r.h.left;
    const branch = r.sim.hash();
    r.sim = r.h.goTo(old, r.sim);
    expect(r.sim.hash()).toBe(end);
    expect(r.h.points.some((p) => p.label === 'Meteor')).toBe(true);
    r.sim = r.h.goTo(r.h.left[0], r.sim);
    expect(r.sim.hash()).toBe(branch);
    // and any moment of the branch is as exact as those of the first run
    r.to(1100);
    const h1100 = r.sim.hash();
    r.go(700);
    expect(r.sim.hash()).toBe(r.hashes.get(700));
    r.to(1100);
    expect(r.sim.hash()).toBe(h1100);
  });

  it('undone again, the old run is being watched as before', () => {
    const r = eventful();
    r.go(700);
    r.act(food(7, 330));
    r.to(760);
    r.sim = r.h.goTo(r.h.undoPoint!, r.sim);
    expect(r.h.end!.tick).toBe(1500);
    r.to(1300);
    expect(r.sim.hash()).toBe(r.hashes.get(1300));
  });

  it('Undo a few times in a row, and one step returns to where it began', () => {
    const r = eventful();
    const end = r.sim.hash();
    for (let i = 0; i < 3; i++) {
      r.sim = r.h.goTo(r.h.undoPoint!, r.sim);
      r.to(r.sim.tick + 4); // a moment passes between two clicks
    }
    expect(r.sim.tick).toBe(805);
    expect(r.h.left.length).toBe(1);
    r.sim = r.h.goTo(r.h.left[0], r.sim);
    expect(r.sim.hash()).toBe(end);
  });
});

describe('a long run', () => {
  it('keeps its first moment and a bounded number of points, and no moment is far from one', () => {
    const day = 150;
    const r = new Run((t) => t % 100 === 0, { undo: 3, runs: 2, creatures: 2600 }, day);
    const days = 40;
    for (let d = 1; d <= days; d++) {
      r.to(d * day);
      if (d % 9 === 0) r.act(food(d, 200));
      let size = 0;
      for (const p of r.h.path) size += p.size;
      expect(size).toBeLessThanOrEqual(2600);
    }
    const ticks = r.h.path.map((p) => p.tick);
    expect(ticks[0]).toBe(0);
    expect(ticks.length).toBeGreaterThan(6);
    const gaps = ticks.map((t, i) => (ticks[i + 1] ?? r.sim.tick) - t);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(12 * day);
    expect(gaps.at(-1)!).toBeLessThanOrEqual(day);
    // still exact, from a point many days earlier
    const t = Math.ceil((ticks[gaps.indexOf(Math.max(...gaps))] + day) / 100) * 100;
    expect(r.go(t).hash()).toBe(r.hashes.get(t));
  });

  it('goes to the kept points alone where the record of actions no longer reaches back', () => {
    const r = eventful();
    // as if thousands of brush stamps had pushed the older entries out
    r.sim.state.interventionLogDropped = 5;
    r.sim.state.interventionLog.splice(0, 5);
    const route = r.h.route(900, r.sim)!;
    expect(route.tick).toBeLessThan(900);
    expect(route.again).toEqual([]);
    expect(r.h.route(1300, r.sim)!.tick).toBe(1300);
  });
});
