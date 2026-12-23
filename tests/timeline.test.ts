/**
 * The timeline: any moment of the run can be gone to, and it is the same world again to the last bit, with what
 * the user did in between; it goes on as it did until the user does something new; the run that was left stays
 * complete; and long runs keep a bounded number of points, spread so that no moment is far from one.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import type { Intervention, ScenarioDef } from '../src/sim/types';
import { History, Trip, undoneWords } from '../src/ui/history';
import { clockOfTick, dayOfTick, seasonOfDay } from '../src/ui/analytics';
import { justBefore, momentWords, openedNote, spacedOut } from '../src/ui/timeline';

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

describe('the words of the timeline', () => {
  it('tells an event of the log as something still to come', () => {
    const is = (text: string, words: string) => expect(justBefore(text)).toBe(`just before ${words}`);
    is('You started a plague in the south: 122 infected.', 'you started a plague in the south: 122 infected');
    is('The Dil-kin split from the Meadowkin: 33 members follow Huxpoux.', 'the Dil-kin split from the Meadowkin: 33 members follow Huxpoux');
    is('War: the Boatmurdered and the Crimson Raiders are now at war, after Broukthei killed Vunbrian.', 'the war between the Boatmurdered and the Crimson Raiders, after Broukthei killed Vunbrian');
    is('Broukthei of the Boatmurdered was killed by you.', 'Broukthei of the Boatmurdered was killed by you');
    is('Added 5 creatures, founding the Teisani.', 'you added 5 creatures, founding the Teisani');
    is('Meteor strike in the north: 5 killed, 3 injured.', 'the meteor strike in the north: 5 killed, 3 injured');
    is('The Edenites have died out after 1.2 days.', 'the Edenites died out after 1.2 days');
    is('Epidemic spreading: 30 infected.', 'the epidemic spread: 30 infected'); // (as a world of an older version says it)
    is('A meteor strikes in the north (30 tiles wide): 5 killed, 3 injured.', 'a meteor strikes in the north: 5 killed, 3 injured');
    is('The plague spreads: 30 infected.', 'the plague spreads: 30 infected');
    is('Day 5: abundance across the center of the island.', 'abundance across the center of the island');
    is('Settings changed: food growth 1.2.', 'the settings changed: food growth 1.2');
    is('Day 5: plants bloom across the center of the island.', 'plants bloom across the center of the island');
    is('A drought begins in the west. Plant regrowth is down 60%.', 'a drought begins in the west');
  });

  it('writes only labels that do not touch: days before hours, and the ends before what lies between', () => {
    // "07:10" at the start stands to the right of its place and would run into "12:00"
    const at = (left: number, width: number, rank: number) => ({ left, right: left + width, rank });
    expect(spacedOut([at(0, 34, 2), at(35, 34, 3), at(140, 40, 1), at(250, 34, 3), at(560, 40, 0)], 10)).toEqual([true, false, true, true, true]);
    expect(spacedOut([at(0, 34, 2), at(30, 40, 1), at(75, 34, 3)], 10)).toEqual([false, true, false]);
    expect(spacedOut([], 10)).toEqual([]);
  });

  it('says who is alive again after Undo, whether time stood still or ran, and else what was taken back', () => {
    for (const now of [true, false]) {
      const r = new Run(() => false);
      r.to(40);
      const undo = (iv: Intervention, later: number): string => {
        const from = r.sim.tick;
        r.act(iv, now);
        r.to(from + later);
        const p = r.h.undoPoint!;
        const left = r.sim;
        r.sim = r.h.goTo(p, left);
        return undoneWords(left, r.sim, p.label);
      };
      const { name, id } = r.sim.state.agents[2];
      expect(undo({ kind: 'killAgent', id }, 30)).toBe(`${name} is alive again`);
      const n = r.sim.population;
      const { x, y } = r.sim.state.agents[0];
      const all = undo({ kind: 'remove', x, y, radius: 4000 }, 1);
      expect(all).toBe(`all ${n} are alive again`);
      expect(undo(food(9, 100), 5)).toBe('added food');
    }
  });

  it('says why the way back is longer in a world that was opened again, or ends there', () => {
    const first = Simulation.create({ scenario: ISLET, seed: 11 });
    const sim = Simulation.create({ scenario: ISLET, seed: 11 });
    const h = new History();
    h.start(sim);
    expect(openedNote(sim, h)).toBe(''); // it began here
    sim.run(20);
    h.start(sim);
    expect(openedNote(sim, h)).toBe(`Earlier moments are kept only while a world is on screen. You opened this one on ${momentWords(sim, 20)}, and that is as far back as you can go.`);
    h.startsWith(first);
    expect(openedNote(sim, h)).toMatch(/ on day 1, \d\d:\d\d: any moment before that is worked out again from day 1, which can take a while\.$/);
  });

  it('has one clock: what is done now stands in the log at the time it is now, also across ten minutes and midnight', () => {
    const r = new Run(() => false);
    const said = (tick: number) => clockOfTick(r.sim, tick).toLowerCase();
    // 11:00 becomes 11:10 with tick 100, and day 1 day 2 with tick 420
    for (const [at, now] of [[99, 'day 1, 11:00'], [100, 'day 1, 11:10'], [419, 'day 1, 23:50'], [420, 'day 2, 00:00']] as const) {
      r.to(at);
      expect(momentWords(r.sim, r.sim.tick)).toBe(now);
      r.act(food(at, 180)); // while time stands still
      expect(said(r.sim.state.events.at(-1)!.tick)).toBe(now);
      expect(momentWords(r.sim, r.h.undoPoint!.tick)).toBe(now);
    }
    r.act(food(7, 200), false); // while time runs: with the next tick, and by then it is at least as late
    r.to(421);
    const { tick } = r.sim.state.interventionLog.at(-1)!;
    expect(tick).toBeLessThanOrEqual(r.sim.tick);
    expect(said(tick) <= momentWords(r.sim, r.sim.tick)).toBe(true);
  });

  it('dates a tick as the simulation does, with its season and year', () => {
    const sim = Simulation.create({ scenario: ISLET, seed: 3, config: { dayLength: 20, daysPerSeason: 2 } });
    for (let t = 0; t < 400; t++) {
      sim.step();
      const { env } = sim.state;
      const day = dayOfTick(sim, t);
      expect([day, seasonOfDay(sim, day)]).toEqual([env.day + 1, { season: env.season, year: env.year + 1 }]);
    }
    expect(sim.state.env.year).toBe(2);
  });

  it('remembers of each world that was left what was done last in it', () => {
    const r = new Run(() => false);
    r.to(40);
    const { name, id } = r.sim.state.agents[2];
    for (const iv of [{ kind: 'killAgent', id }, meteor(300, 170)] as Intervention[]) {
      r.act(iv);
      r.to(r.sim.tick + 60);
      r.sim = r.h.goTo(r.h.undoPoint!, r.sim);
    }
    expect(r.h.left.map((p) => p.label)).toEqual(['Meteor', `Killed ${name}`]);
  });
});
