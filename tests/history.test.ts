/**
 * Time machine: a restore point is an exact copy, so Undo gives back the world as it was and the run that
 * goes on from it is the one that would have been without the action; points are grouped per action, thinned
 * by age and by crowding, and the world left behind can be returned to.
 */
import { describe, expect, it } from 'vitest';
import { deserializeState, serializeSim, simFromClone } from '../src/sim/persistence';
import { Simulation } from '../src/sim/simulation';
import { findScenario } from '../src/sim/presets';
import type { Intervention } from '../src/sim/types';
import { actionLabel, copyState, History, inSentence, Trip } from '../src/ui/history';
import { agoText } from '../src/ui/keep';

const make = (id: string, ticks: number, seed = 7): Simulation => {
  const sim = Simulation.create({ scenario: findScenario(id)!, seed });
  sim.run(ticks);
  return sim;
};
const meteor = (sim: Simulation): Intervention => ({ kind: 'disaster', disaster: 'meteor', x: sim.worldW / 2, y: sim.worldH / 2, radius: 200, intensity: 1, duration: 60 });
const food = (stroke: number, x = 400): Intervention => ({ kind: 'addFood', x, y: 300, radius: 40, amount: 5, stroke });

describe('A restore point', () => {
  it('is an exact copy that nothing changes any more, though it shares what is over with the world that goes on', () => {
    for (const [id, ticks] of [['two-civs', 700], ['plague-island', 450]] as const) {
      const sim = make(id, ticks);
      sim.enqueue(meteor(sim));
      sim.run(30); // some have died and left their story
      expect(sim.state.lineage.some((l) => l.story)).toBe(true);
      const p = copyState(sim);
      const then = structuredClone(sim.state);
      expect(p).toStrictEqual(then);
      sim.run(320); // over the start of a day, and through several samples
      expect(p).toStrictEqual(then);
      const again = simFromClone(p);
      again.run(320);
      expect(again.hash()).toBe(sim.hash());
      expect(p).toStrictEqual(then);
    }
  });
});

describe('Undo', () => {
  it('gives back the exact world, and it goes on as if the action had never happened', () => {
    const sim = make('two-civs', 120);
    const untouched = Simulation.fromState(copyState(sim));
    const before = sim.hash();
    const h = new History();
    expect(h.undoPoint).toBeNull();
    const iv = meteor(sim);
    expect(h.before(sim, iv, 0)).toBe(true);
    sim.enqueue(iv);
    sim.run(40);
    expect(sim.hash()).not.toBe(before);

    const p = h.undoPoint!;
    expect(p.label).toBe('Meteor');
    const back = h.goTo(p, sim);
    expect(back.tick).toBe(120);
    expect(back.hash()).toBe(before);
    back.run(60);
    untouched.run(60);
    expect(back.hash()).toBe(untouched.hash());
    expect(h.undoPoint).toBeNull(); // used up
  });

  it('the world that was left can be returned to, exactly', () => {
    const sim = make('eden', 30);
    const h = new History();
    const iv = food(1);
    h.before(sim, iv, 0);
    sim.enqueue(iv);
    sim.run(20);
    const left = sim.hash();
    const back = h.goTo(h.undoPoint!, sim);
    back.run(5);
    const l = h.points.find((q) => q.kind === 'left')!;
    expect(l.tick).toBe(50);
    expect(h.goTo(l, back).hash()).toBe(left);
  });

  it('a point is a copy: neither the running world nor a second use changes it', () => {
    const sim = make('eden', 10);
    const h = new History();
    h.tick(sim); // takes note of the day only: this world is not new
    sim.state.env.day = Math.floor(sim.state.env.day) + 1;
    h.tick(sim);
    const p = h.points[0];
    expect(p.kind).toBe('day');
    const a = h.goTo(p, sim);
    const first = a.hash();
    a.run(15);
    expect(h.goTo(p, a).hash()).toBe(first);
  });
});

describe('restore points', () => {
  const sim = make('eden', 5);

  it('one per brush stroke and per slider drag, else one per action', () => {
    const h = new History();
    expect(h.before(sim, food(1), 0)).toBe(true);
    expect(h.before(sim, food(1, 420), 40)).toBe(false);
    expect(h.before(sim, food(2), 900)).toBe(true);
    const cfg = (v: number): Intervention => ({ kind: 'setConfig', patch: { foodRegen: v } });
    expect(h.before(sim, cfg(1.1), 2000)).toBe(true);
    expect(h.before(sim, cfg(1.3), 2200)).toBe(false);
    expect(h.before(sim, cfg(2), 9000)).toBe(true); // later: a change of its own
    const id = sim.state.agents[0].id;
    expect(h.before(sim, { kind: 'boostAgent', id }, 9100)).toBe(true);
    expect(h.before(sim, { kind: 'boostAgent', id }, 9200)).toBe(true);
    expect(h.points.map((p) => p.kind)).toEqual(Array(6).fill('action'));
  });

  it('keeps fewer in a crowded world: the latest actions for Undo, the first moment, and always the newest', () => {
    const limit = (points: number) => ({ undo: 3, runs: 2, creatures: (sim.population + 110) * points });
    const h = new History(limit(4.5));
    h.start(sim);
    for (let i = 1; i <= 6; i++) h.before(sim, food(i), i);
    expect(h.points.map((p) => p.kind)).toEqual(['action', 'action', 'action', 'moment']);
    const small = new History(limit(2.5));
    small.start(sim);
    for (let i = 1; i <= 6; i++) small.before(sim, food(i), i);
    expect(small.points.map((p) => p.kind)).toEqual(['action', 'action']);
    const tiny = new History(limit(0));
    tiny.before(sim, food(1), 0);
    expect(tiny.points.length).toBe(1);
  });

  it('yesterday stays near on a full phone: at most half a day to calculate, whatever was done before', () => {
    const day = 120;
    let w = Simulation.create({ scenario: findScenario('eden')!, seed: 7, config: { dayLength: day, worldWidth: 60, worldHeight: 40, maxAgents: 50 } });
    const limits = { undo: 3, runs: 2, creatures: 1080 }; // the first moment and five or six more, as on a phone with 1,000 creatures
    const h = new History(limits);
    const farthest = (): number => {
      const { from, now } = h.span(w);
      let most = 0;
      for (let t = Math.max(from, now - day); t < now; t += 5) {
        const r = h.route(t, w)!;
        most = Math.max(most, r.tick - r.base.tick);
      }
      return most;
    };
    const size = () => h.path.reduce((n, p) => n + p.size, 0);
    const seen = new Map<number, string>();
    h.start(w);
    let clock = 0;
    let most = 0;
    let largest = 0;
    while (w.tick < 14 * day) {
      if ([3 * day, 9.6 * day].includes(w.tick)) {
        for (let i = 1; i <= 3; i++) {
          h.before(w, food(++clock), clock * 10_000);
          w.enqueue(food(clock));
          w.applyPending();
        }
      }
      w.step();
      h.tick(w);
      largest = Math.max(largest, size());
      if (w.tick % 12 === 0) most = Math.max(most, farthest());
      if (w.tick % (day / 2) === 0) seen.set(w.tick, w.hash());
    }
    expect(most).toBeLessThanOrEqual(day / 2);
    expect(largest).toBeLessThanOrEqual(limits.creatures);
    expect(h.points.length).toBeLessThan(10);
    expect(h.path[0].tick).toBe(0);
    // a long way back leaves points close to its end, exact ones, and the last day of the run stays near as well
    const go = (tick: number) => {
      const trip = new Trip(h.route(tick, w)!);
      while (!trip.run(1000)) expect(size()).toBeLessThanOrEqual(limits.creatures);
      w = h.arrive(trip, w);
    };
    go(7 * day);
    expect(w.hash()).toBe(seen.get(7 * day));
    expect(farthest()).toBeLessThanOrEqual(day / 2);
    go(6.5 * day);
    expect(w.hash()).toBe(seen.get(6.5 * day));
    w = h.goTo(h.end!, w);
    expect(w.hash()).toBe(seen.get(14 * day));
    expect(farthest()).toBeLessThanOrEqual(1.5 * day); // room was short, and where the user was went first
  });

  it('an action that changed nothing leaves no point, and Undo goes on to the one before', () => {
    const sim = make('eden', 0);
    const h = new History();
    h.before(sim, { kind: 'removeFood', x: 100, y: 100, radius: 20, stroke: 1 }, 0);
    h.before(sim, { kind: 'remove', x: 1, y: 1, radius: 5, stroke: 2 }, 1);
    h.dropAction();
    expect(h.points.map((p) => p.label)).toEqual(['Removed food']);
    h.dropAction();
    h.dropAction();
    expect(h.undoPoint).toBeNull();
  });

  it('an action that changed nothing at an earlier moment begins no other run: that moment is still only watched again', () => {
    let w = make('eden', 0);
    const h = new History();
    h.start(w);
    const go = (n: number) => {
      for (let i = 0; i < n; i++) {
        w.step();
        h.tick(w);
      }
    };
    go(20);
    h.before(w, food(1), 0);
    w.enqueue(food(1));
    w.applyPending();
    go(20);
    const end = w.hash();
    const trip = new Trip(h.route(10, w)!);
    while (!trip.run(1000));
    w = h.arrive(trip, w);
    const there = w.hash();
    const nothing: Intervention = { kind: 'remove', x: 1, y: 1, radius: 2, stroke: 2 };
    h.before(w, nothing, 10_000);
    w.enqueue(nothing);
    w.applyPending();
    expect(h.end).toBeNull();
    w = h.dropAction()!;
    expect(w.hash()).toBe(there);
    expect(h.left).toEqual([]);
    expect(h.end?.tick).toBe(40);
    go(30); // what the user did later happens again, as in the run itself
    expect(h.end?.tick).toBe(40);
    expect(w.tick).toBe(40);
    expect(w.hash()).toBe(end);
  });

  it('going back to a day forgets the points after it but keeps that day', () => {
    const w = make('eden', 0);
    const h = new History();
    h.tick(w); // a brand new world: day 1 is a point
    h.before(w, food(1), 0);
    const day1 = h.points.find((p) => p.kind === 'day')!;
    h.goTo(day1, w);
    expect(h.points.map((p) => p.kind)).toEqual(['left', 'day']);
  });

  it('says in plain words what each action was', () => {
    const a = sim.state.agents[0];
    expect(actionLabel({ kind: 'killAgent', id: a.id }, sim)).toBe(`Killed ${a.name}`);
    expect(inSentence('Killed Bein')).toBe('killed Bein'); // a name keeps its capital letter
    expect(actionLabel({ kind: 'boostAgent', id: 999999 }, sim)).toBe('Fed and healed a creature');
    expect(actionLabel(meteor(sim), sim)).toBe('Meteor');
    expect(actionLabel({ kind: 'paintTerrain', x: 1, y: 1, radius: 9, terrain: 0 }, sim)).toBe('Turned land into deep water');
    expect(actionLabel({ kind: 'setConfig', patch: { foodRegen: 2 } }, sim)).toBe('Changed plant regrowth');
    expect(actionLabel({ kind: 'setConfig', patch: { seasons: false } }, sim)).toBe('Changed a world rule');
  });
});

describe('worlds kept on this device', () => {
  it('says how long ago in words', () => {
    const now = 1_800_000_000_000;
    const min = 60_000;
    expect(agoText(now - 20_000, now)).toBe('just now');
    expect(agoText(now - 5 * min, now)).toBe('5 minutes ago');
    expect(agoText(now - 61 * min, now)).toBe('an hour ago');
    expect(agoText(now - 26 * 60 * min, now)).toBe('yesterday');
    expect(agoText(now - 75 * 60 * min, now)).toBe('3 days ago');
  });
});

describe('settings chosen for a run', () => {
  it('survive a save, a restore point and a kept world, so a replay is the same run', () => {
    const sim = Simulation.create({ scenario: findScenario('fittest')!, seed: 3, config: { disasterRate: 0 } });
    expect(sim.state.startConfig).toEqual({ disasterRate: 0 });
    sim.enqueue({ kind: 'setConfig', patch: { disasterRate: 1 } });
    sim.run(5);
    expect(simFromClone(copyState(sim)).state.startConfig).toEqual({ disasterRate: 0 }); // not the setting in force
    const warnings: string[] = [];
    const file = JSON.parse(serializeSim(sim));
    file.state.startConfig = { disasterRate: 'lots', nonsense: 4 };
    const odd = deserializeState(JSON.stringify(file), { warnings });
    expect(Object.keys(odd.startConfig!)).toEqual(['disasterRate']);
    expect(Number.isFinite(odd.startConfig!.disasterRate)).toBe(true);
    expect(warnings.length).toBeGreaterThan(0);
    // a run without own settings stays as it was before this field existed
    expect(Simulation.create({ scenario: findScenario('eden')! }).state.startConfig).toBeUndefined();
  });
});
