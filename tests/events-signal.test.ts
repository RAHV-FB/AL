/**
 * Event-log signal: one entry per brush stroke, no zero-effect entries, one start and one end entry per
 * disaster, setup and scripted actions filed under 'scenario' (not the user's interventions), and the
 * early chronicle (first birth, daily summary, …) that keeps the log alive from the first minute.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { applyIntervention, normalizeIntervention } from '../src/sim/interventions';
import { findPassableNear } from '../src/sim/world';
import { getScenario } from '../src/sim/presets';
import { serializeSim, deserializeState } from '../src/sim/persistence';
import { Painter } from '../src/ui/tools';
import { TERRAIN, type ScenarioDef, type SimEvent } from '../src/sim/types';

const SCENARIO: ScenarioDef = {
  id: 'events-test',
  name: 'Events test',
  tagline: '',
  description: '',
  lookFor: [],
  config: { disasterRate: 0 },
  world: {},
  populations: [],
  scheduled: [],
};

const makeSim = (seed = 3): Simulation => Simulation.create({ scenario: SCENARIO, seed });

function landPoint(sim: Simulation, fx = 0.5, fy = 0.5): { x: number; y: number } {
  const p = findPassableNear(sim, sim.worldW * fx, sim.worldH * fy, 4000, true);
  if (!p) throw new Error('no land');
  return p;
}

const since = (sim: Simulation, id: number): SimEvent[] => sim.state.events.filter((e) => e.id > id);
const lastId = (sim: Simulation): number => sim.state.events[sim.state.events.length - 1]?.id ?? 0;

describe('brush strokes', () => {
  it('a remove-food drag logs one entry with the totals; bare-ground stamps log nothing', () => {
    const sim = makeSim();
    const p = landPoint(sim);
    const w = sim.state.world;
    const before = lastId(sim);
    // bare ground first: nothing to destroy, nothing logged
    w.food.fill(0);
    sim.enqueue({ kind: 'removeFood', x: p.x, y: p.y, radius: 30, stroke: 1 });
    sim.step();
    expect(since(sim, before)).toEqual([]);
    // the drag: 12 stamps along a line over food, spread over several ticks
    w.food.fill(3);
    for (let k = 0; k < 12; k++) {
      sim.enqueue({ kind: 'removeFood', x: p.x + k * 8, y: p.y, radius: 30, stroke: 7 });
      if (k % 3 === 2) sim.step();
    }
    sim.step();
    const mine = since(sim, before).filter((e) => e.category === 'intervention');
    expect(mine).toHaveLength(1);
    expect(mine[0].message).toMatch(/^Destroyed \d+ food over \d+ tiles\.$/);
    expect(mine[0].message).not.toMatch(/Destroyed 0 food/);
    // a new stroke gets its own entry; stamps without a stroke id each log (if they did anything)
    sim.enqueue({ kind: 'removeFood', x: p.x - 200, y: p.y, radius: 30, stroke: 8 });
    sim.step();
    sim.enqueue({ kind: 'removeFood', x: p.x - 200, y: p.y, radius: 30, stroke: 8 }); // already bare
    sim.step();
    expect(since(sim, before).filter((e) => e.category === 'intervention')).toHaveLength(2);
  });

  it('every brush tool logs one entry per stroke, and a replay of the log groups the same way', () => {
    const sim = makeSim(5);
    const p = landPoint(sim);
    applyIntervention(sim, { kind: 'spawn', x: p.x, y: p.y, count: 30, radius: 80 });
    sim.flush();
    const before = lastId(sim);
    const strokes = [
      (k: number) => ({ kind: 'addFood' as const, x: p.x + k * 6, y: p.y, radius: 25, amount: 4, stroke: 21 }),
      (k: number) => ({ kind: 'fertilize' as const, x: p.x + k * 6, y: p.y, radius: 25, amount: 0.2, stroke: 22 }),
      (k: number) => ({ kind: 'paintTerrain' as const, x: p.x + k * 6, y: p.y + 200, radius: 15, terrain: TERRAIN.Sand, stroke: 23 }),
      (k: number) => ({ kind: 'remove' as const, x: p.x + k * 6, y: p.y, radius: 40, stroke: 24 }),
    ];
    for (const make of strokes) {
      for (let k = 0; k < 8; k++) {
        sim.enqueue(make(k));
        sim.step();
      }
    }
    const mine = since(sim, before).filter((e) => e.category === 'intervention');
    expect(mine.map((e) => e.message.split(' ')[0])).toEqual(['Added', 'Fertilized', 'Painted', 'Removed']);
    // the stroke id is part of the recorded (canonical) intervention, so a replay merges the same stamps
    expect(sim.state.interventionLog.every((r) => r.intervention.kind === 'spawn' || 'stroke' in r.intervention)).toBe(true);
    const replay = Simulation.create({ scenario: SCENARIO, seed: 5, replay: sim.state.interventionLog });
    // the spawn above was applied directly (not recorded): do the same before replaying
    applyIntervention(replay, { kind: 'spawn', x: p.x, y: p.y, count: 30, radius: 80 });
    replay.flush();
    replay.run(sim.tick);
    expect(replay.state.events.map((e) => e.message)).toEqual(sim.state.events.map((e) => e.message));
  });

  it('the stroke id is canonical data: kept for brush kinds, dropped elsewhere and when invalid', () => {
    const b = { worldW: 1000, worldH: 1000 };
    expect(normalizeIntervention({ kind: 'removeFood', x: 1, y: 2, radius: 3, stroke: 9 }, b)).toEqual({ kind: 'removeFood', x: 1, y: 2, radius: 3, stroke: 9 });
    expect(normalizeIntervention({ kind: 'removeFood', x: 1, y: 2, radius: 3, stroke: 0.5 }, b)).toEqual({ kind: 'removeFood', x: 1, y: 2, radius: 3 });
    expect(normalizeIntervention({ kind: 'boostAgent', id: 4, stroke: 9 }, b)).toEqual({ kind: 'boostAgent', id: 4 });
  });

  it('the Painter gives every stamp of one drag the same stroke id, and the next drag a new one', () => {
    const got: number[][] = [];
    const p = new Painter((x, _y, s) => got.push([x, s]), 1);
    p.begin(0, 0, 0);
    p.move(100, 0, 10, 100, false);
    p.end(150, 0, 10, 200);
    p.begin(0, 0, 300);
    p.end();
    const ids = new Set(got.slice(0, -1).map(([, s]) => s));
    expect(ids).toEqual(new Set([1]));
    expect(got[got.length - 1][1]).toBe(2);
  });

  it('the editing counter changes when a stroke entry is updated in place', () => {
    const sim = makeSim();
    const p = landPoint(sim);
    sim.state.world.food.fill(3);
    sim.enqueue({ kind: 'removeFood', x: p.x, y: p.y, radius: 20, stroke: 3 });
    sim.step();
    const edits = sim.eventEdits;
    sim.enqueue({ kind: 'removeFood', x: p.x + 60, y: p.y, radius: 20, stroke: 3 });
    sim.step();
    expect(sim.eventEdits).toBeGreaterThan(edits);
  });
});

describe('disasters: one start entry and one end entry', () => {
  it('a user drought logs "You started …" with its area, then one end entry with the outcome', () => {
    const sim = makeSim();
    const p = landPoint(sim);
    const before = lastId(sim);
    sim.enqueue({ kind: 'disaster', disaster: 'drought', x: p.x, y: p.y, radius: 90, intensity: 0.7, duration: 100 });
    sim.run(120);
    const evs = since(sim, before).filter((e) => /drought/i.test(e.message));
    expect(evs).toHaveLength(2);
    // its width in tiles and its length in days, as the tool gives them (radius 90 units, 100 ticks)
    expect(evs[0].message).toMatch(/^You started a drought in the [a-z-]+ \(23 tiles wide, for 0\.17 days\)\. Plant regrowth is down 90%\.$/);
    expect(evs[0].category).toBe('disaster');
    // the user's own disaster is answered with what came of it (here: nobody lives in this world)
    expect(evs[1].message).toMatch(/^Your drought in the [a-z-]+ is over\. Plant regrowth is back to normal\. No creature was there when it began, and no one starved\.$/);
    expect(since(sim, before).some((e) => /triggered/.test(e.message))).toBe(false);
  });

  it('a scheduled disaster merges the scenario note into its start entry (one entry, not three)', () => {
    const sc: ScenarioDef = {
      ...SCENARIO,
      scheduled: [{ tick: 5, note: 'Day 1: the rain fails.', intervention: { kind: 'disaster', disaster: 'drought', x: 500, y: 500, radius: 0, intensity: 0.5, duration: 50 } }],
    };
    const sim = Simulation.create({ scenario: sc, seed: 2 });
    sim.run(80);
    const evs = sim.state.events.filter((e) => /rain|drought/i.test(e.message));
    expect(evs.map((e) => e.message)).toEqual([
      'Day 1: the rain fails. Drought: plant regrowth is down 49%.', // the note's own words, then the name the end entry uses
      // whoever read the announcement is told what came of it (here: nobody lives in this world)
      'The drought is over. Plant regrowth is back to normal. No one starved while it lasted. The population is 0, as when it began.',
    ]);
    expect(evs[0].severity).toBe('major');
    expect(sim.state.events.some((e) => e.category === 'intervention')).toBe(false);
  });

  it('a local plague counts the disease deaths in its area; the toll is told once, when nobody is ill any more', () => {
    const sim = makeSim();
    const p = landPoint(sim);
    applyIntervention(sim, { kind: 'spawn', x: p.x, y: p.y, count: 10, radius: 30 });
    sim.flush();
    applyIntervention(sim, { kind: 'disaster', disaster: 'plague', x: p.x, y: p.y, radius: 120, intensity: 1, duration: 30 });
    const d = sim.state.disasters[sim.state.disasters.length - 1];
    const victim = sim.state.agents.find((a) => a.alive)!;
    victim.x = p.x;
    victim.y = p.y;
    sim.killAgent(victim, 'disease');
    sim.killAgent(sim.state.agents.find((a) => a.alive)!, 'old_age'); // not the plague's doing
    expect(d.deaths).toBe(1);
    sim.run(40);
    // the area is no longer contagious, but the sick are: the entry about it says so and gives no toll yet
    const area = sim.state.events.filter((e) => /plague area/.test(e.message));
    expect(area).toHaveLength(1);
    expect(area[0].message).toMatch(/^Your plague area in the [a-z-]+ is no longer contagious, but \d+ creatures? (is|are) still ill and can pass it on\.$/);
    for (let k = 0; k < 2000 && sim.state.agents.some((a) => a.infection > 0); k++) sim.step();
    const end = sim.state.events.filter((e) => /^Your plague in the [a-z-]+ is over\. There were \d+ cases: /.test(e.message));
    expect(end).toHaveLength(1);
  });
});

describe('scenario setup is not "You"', () => {
  it('founders, the start entry and scripted events are filed under scenario', () => {
    const sim = Simulation.create({ scenario: getScenario('two-civs'), seed: 42 });
    expect(sim.state.events.filter((e) => e.category === 'intervention')).toEqual([]);
    expect(sim.state.events.filter((e) => e.category === 'scenario')).toHaveLength(1); // one entry for the start, with the founding groups
    // the user's own actions still count as interventions
    const p = landPoint(sim);
    sim.enqueue({ kind: 'spawn', x: p.x, y: p.y, count: 2, radius: 20 });
    sim.step();
    expect(sim.state.events.filter((e) => e.category === 'intervention')).toHaveLength(1);
  });
});

describe('chronicle: the log is alive from the first minute', () => {
  it('Garden of Eden logs a first birth and a daily summary in its first day, and few entries overall', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 42 });
    const dl = sim.config.dayLength;
    sim.run(dl + 31);
    const pop = sim.state.events.filter((e) => e.category === 'population');
    expect(pop.some((e) => e.message.startsWith('First birth: '))).toBe(true);
    expect(pop.some((e) => /^The first hours: \d+ born/.test(e.message))).toBe(true);
    expect(pop.some((e) => /^The first day: \d+ born, \d+ died/.test(e.message))).toBe(true);
    // rate-limited: a handful of entries, not a flood
    expect(pop.length).toBeLessThanOrEqual(8);
  });

  it('a slow halving is announced once; a crash is not announced twice', () => {
    const sim = Simulation.create({ scenario: SCENARIO, seed: 4, config: { reproductionRate: 0 } });
    const p = landPoint(sim);
    applyIntervention(sim, { kind: 'spawn', x: p.x, y: p.y, count: 100, radius: 120 });
    sim.flush();
    sim.run(31);
    const cull = (frac: number) => {
      const live = sim.state.agents.filter((a) => a.alive);
      for (let i = 0; i < Math.ceil(live.length * frac); i++) sim.killAgent(live[i], 'removed');
    };
    cull(0.3);
    sim.run(330); // no crash: less than 40% within the crash window
    cull(0.3);
    sim.run(60);
    const halved = sim.state.events.filter((e) => e.message.startsWith('Population has halved'));
    expect(sim.state.events.some((e) => e.message.startsWith('Population crashed'))).toBe(false);
    expect(halved).toHaveLength(1);
    expect(halved[0].category).toBe('population');
    // a fast crash soon after: the crash entry speaks for it, and halvings are at least two days apart
    cull(0.6);
    sim.run(60);
    expect(sim.state.events.filter((e) => e.message.startsWith('Population has halved'))).toHaveLength(1);
  });

  it('continues exactly through a save and load', () => {
    const a = Simulation.create({ scenario: getScenario('eden'), seed: 9 });
    a.run(330);
    const loaded = Simulation.fromState(deserializeState(serializeSim(a)));
    a.run(400);
    loaded.run(400);
    expect(loaded.state.events.map((e) => e.message)).toEqual(a.state.events.map((e) => e.message));
    expect(a.state.events.some((e) => e.message.startsWith('The first day: '))).toBe(true);
  });

  it('an older save without the chronicle does not repeat the firsts', () => {
    const a = Simulation.create({ scenario: getScenario('eden'), seed: 9 });
    a.run(400);
    delete a.state.stats.chronicle;
    const count = (re: RegExp) => a.state.events.filter((e) => re.test(e.message)).length;
    const n = [count(/^First /), count(/^The first hours/)];
    a.run(300);
    expect([count(/^First /), count(/^The first hours/)]).toEqual(n);
  });
});
