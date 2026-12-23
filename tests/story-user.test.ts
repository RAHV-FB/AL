/**
 * What the user does, in the log and in the world: the world's own disasters go on whatever the user starts, healing
 * cures, brush entries give the true numbers, and nothing is told that did not happen or told twice.
 */
import { describe, expect, it } from 'vitest';
import { infect } from '../src/sim/disease';
import { applyIntervention } from '../src/sim/interventions';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { startDisaster } from '../src/sim/disasters';
import { TERRAIN, type Intervention, type ScenarioDef, type SimConfig, type SimEvent } from '../src/sim/types';

const EMPTY: ScenarioDef = { id: 'user-test', name: 'User test', tagline: '', description: '', lookFor: [], config: { disasterRate: 0 }, world: {}, populations: [], scheduled: [] };

function makeSim(config: Partial<SimConfig> = {}, seed = 5, scenario: Partial<ScenarioDef> = {}): Simulation {
  const sim = Simulation.create({ scenario: { ...EMPTY, ...scenario }, seed, config: { worldWidth: 60, worldHeight: 60, ...config } });
  sim.state.world.terrain.fill(TERRAIN.Grass);
  return sim;
}
const add = (sim: Simulation, count: number, x: number, y: number, radius = 20): void => {
  applyIntervention(sim, { kind: 'spawn', x, y, count, radius });
  sim.flush();
};
const log = (sim: Simulation, re: RegExp): string[] => sim.state.events.filter((e) => re.test(e.message)).map((e) => e.message);
const last = (sim: Simulation): SimEvent => sim.state.events[sim.state.events.length - 1];

describe('the world goes its own way', () => {
  it("the user's disasters do not hold back the world's own", () => {
    const run = (busy: boolean) => {
      const sim = makeSim({ disasterRate: 6 });
      const theirs: string[] = [];
      const seen = new Set<number>();
      for (let t = 0; t < 1500; t++) {
        if (busy && t % 300 === 0) for (let k = 0; k < 8; k++) sim.enqueue({ kind: 'disaster', disaster: 'drought', x: 20 + k * 40, y: 20, radius: 10, intensity: 0.5, duration: 400 });
        sim.step();
        for (const d of sim.state.disasters) {
          if (seen.has(d.id) || d.origin === 'user') continue;
          seen.add(d.id);
          theirs.push(`${d.startTick} ${d.kind} ${Math.round(d.radius)} ${d.intensity.toFixed(3)} ${d.duration}`);
        }
      }
      return theirs;
    };
    const quiet = run(false);
    expect(quiet.length).toBeGreaterThan(4);
    expect(run(true)).toEqual(quiet);
  });

  it('a season is told when time passes into it, not when the settings change; the new year in the same entry', () => {
    const sim = makeSim({ dayLength: 20, daysPerSeason: 1 });
    const seasons = () => log(sim, /^(Year|Spring|Summer|Autumn|Winter)/);
    sim.run(3 * 20);
    expect(seasons()).toEqual(['Summer: warm weather and steady plant growth.', 'Autumn: plant growth slows down.', 'Winter: plants grow slowly until spring.']);
    applyIntervention(sim, { kind: 'setConfig', patch: { seasons: false } });
    sim.run(3);
    applyIntervention(sim, { kind: 'setConfig', patch: { seasons: true } });
    sim.run(3);
    applyIntervention(sim, { kind: 'setConfig', patch: { daysPerSeason: 2 } });
    sim.run(3);
    applyIntervention(sim, { kind: 'setConfig', patch: { daysPerSeason: 1 } });
    sim.run(3);
    expect(seasons()).toHaveLength(3);
    sim.run(20);
    expect(seasons().slice(3)).toEqual(['Year 2 begins. Spring: plants grow fastest.']);
  });

  it('a meteor that hits nobody is no major news', () => {
    const sim = makeSim();
    startDisaster(sim, 'meteor', 240, 240, 40, 0.7, 60);
    expect([last(sim).severity, last(sim).message]).toEqual(['info', 'Meteor strike in the center (10 tiles wide): nobody was hit.']);
    applyIntervention(sim, { kind: 'disaster', disaster: 'meteor', x: 240, y: 240, radius: 40, intensity: 0.7, duration: 60 });
    expect(last(sim).message).toBe('You dropped a meteor in the center (10 tiles wide): nobody was hit.');
  });

  it('a plague says how many caught it, in plain words', () => {
    const sim = makeSim();
    add(sim, 20, 240, 240, 10);
    applyIntervention(sim, { kind: 'disaster', disaster: 'plague', x: 240, y: 240, radius: 40, intensity: 1, duration: 600 });
    expect(last(sim).message).toMatch(/^You started a plague in the center \(10 tiles wide, for 1 day\): \d+ infected\.$/);
  });
});

describe('changed settings', () => {
  it('tell from what to what, and a slider that is dragged slowly has one entry', () => {
    const sim = makeSim({ foodRegen: 1 });
    const set = (patch: Partial<SimConfig>) => applyIntervention(sim, { kind: 'setConfig', patch });
    const said = () => log(sim, /^Settings changed/);
    for (const foodRegen of [1.05, 1.1, 1.4]) {
      set({ foodRegen });
      sim.run(3);
    }
    expect(said()).toEqual(['Settings changed: Plant regrowth from 1 to 1.4.']);
    set({ foodRegen: 1 }); // and back to where it was
    expect(said()).toEqual(['Settings changed: Plant regrowth is 1 again.']);
    set({ foodRegen: 2 }); // the same drag goes on
    set({ difficulty: 1.5 }); // another setting is another change
    set({ foodRegen: 2.5 });
    sim.run(sim.config.dayLength / 2);
    set({ foodRegen: 3 }); // and so is the same one hours later
    set({ foodRegen: 1, tribesEnabled: false });
    expect(said()).toEqual([
      'Settings changed: Plant regrowth from 1 to 2.',
      'Settings changed: Environmental harshness from 1 to 1.5.',
      'Settings changed: Plant regrowth from 2 to 2.5.',
      'Settings changed: Plant regrowth from 2.5 to 3.',
      'Settings changed: Plant regrowth from 3 to 1, Tribes off.',
    ]);
    set({ foodRegen: 1 });
    expect(said()).toHaveLength(5);
  });
});

describe('healing', () => {
  it('cures: the disease is over, the creature is immune, and it counts as recovered', () => {
    const sim = makeSim({ reproductionRate: 0 });
    add(sim, 3, 240, 240);
    const [a, b] = sim.state.agents;
    infect(sim, a, 0.6);
    for (const x of [a, b]) [x.health, x.food, x.energy] = [0.5 * x.traits.maxHealth, 0.3 * x.traits.maxFood, 1];
    const [before, recovered] = [sim.rng.getState(), sim.state.stats.counters.recoveries ?? 0];
    applyIntervention(sim, { kind: 'boostAgent', id: a.id });
    expect([a.infection, a.virulence, a.diseaseHp]).toEqual([0, 0, undefined]);
    expect(a.immuneTicks).toBeGreaterThan(1000);
    expect(infect(sim, a, 0.9)).toBe(false);
    expect(sim.state.stats.counters.recoveries).toBe(recovered + 1);
    expect(sim.rng.getState()).toEqual(before); // nobody else's luck changes
    expect(last(sim).message).toBe(`${a.name} was healed and fed by you and is no longer ill.`);
    applyIntervention(sim, { kind: 'boostAgent', id: b.id });
    expect(b.immuneTicks).toBe(0);
    expect(last(sim).message).toBe(`${b.name} was healed and fed by you.`);
  });
});

describe('brush entries', () => {
  const stroke = (sim: Simulation, iv: Intervention, n: number, move = 0): SimEvent => {
    for (let k = 0; k < n; k++) applyIntervention(sim, { ...iv, x: (iv as { x: number }).x + k * move, stroke: 7 } as Intervention);
    return last(sim);
  };

  it('fertilize gives the mean of what the soil really gained, and says nothing when it gained nothing', () => {
    const sim = makeSim();
    const w = sim.state.world;
    w.fertility.fill(0.5);
    w.baseFertility.fill(0.5);
    const e = stroke(sim, { kind: 'fertilize', x: 240, y: 240, radius: 20, amount: 0.3 }, 4);
    const n = w.fertility.reduce((k, f) => k + (f > 0.6 ? 1 : 0), 0);
    expect(e.message).toBe(`Fertilized ${n} tiles (fertility +70% on average).`);
    const many = sim.state.events.length;
    applyIntervention(sim, { kind: 'fertilize', x: 240, y: 240, radius: 15, amount: 0.3 });
    expect(sim.state.events).toHaveLength(many);
    applyIntervention(sim, { kind: 'fertilize', x: 240, y: 240, radius: 20, amount: -0.25 });
    expect([last(sim).severity, last(sim).message]).toEqual(['bad', `Depleted ${n} tiles (fertility -25% on average).`]);
  });

  it('a wall that pushes the same creatures along counts each of them once', () => {
    const sim = makeSim();
    add(sim, 12, 200, 240, 12);
    const e = stroke(sim, { kind: 'paintTerrain', x: 200, y: 240, radius: 24, terrain: TERRAIN.Wall }, 8, 16);
    const moved = Number(/(\d+) creatures? had to move/.exec(e.message)![1]);
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThanOrEqual(12);
    expect(log(sim, /^You (?:built|turned)/)).toHaveLength(1);
  });

  it('creatures walled in with nowhere to go were killed by the user, not by a disaster', () => {
    const sim = makeSim();
    add(sim, 5, 240, 240);
    const w = sim.state.world;
    w.terrain.fill(TERRAIN.Wall);
    for (let y = 28; y < 32; y++) for (let x = 28; x < 32; x++) w.terrain[y * w.width + x] = TERRAIN.Grass;
    for (const a of sim.state.agents) Object.assign(a, { x: 240, y: 240 });
    applyIntervention(sim, { kind: 'paintTerrain', x: 240, y: 240, radius: 40, terrain: TERRAIN.Wall });
    sim.flush();
    expect(sim.population).toBe(0);
    expect(sim.state.stats.counters.deathsByCause).toMatchObject({ disaster: 0, smitten: 5 });
    expect(last(sim).message).toMatch(/^You built a wall of \d+ tiles\. 5 creatures had nowhere to go and died\.$/);
  });
});

describe('arrivals', () => {
  it('the start is one entry, with who begins the run', () => {
    const start = (id: string) => log(Simulation.create({ scenario: findScenario(id)!, seed: 42 }), /started/);
    expect(start('fittest')).toEqual(['Experiment "Survival of the Fittest" started (seed 42) with 180 creatures.']);
    expect(start('two-civs')).toEqual(['Experiment "Two Civilizations" started (seed 42) with 220 creatures in two tribes: the Verdant Foragers (110) and the Crimson Raiders (110).']);
    expect(start('collapse')).toEqual(['Experiment "Civilization Collapse" started (seed 42) with 90 creatures in one tribe, the Golden Realm.']);
    const wolves = Simulation.create({ scenario: findScenario('predators')!, seed: 42 });
    expect(wolves.state.events).toHaveLength(1);
    expect(wolves.state.events[0].message).toContain('and 60 without a tribe.');
    expect(wolves.state.events[0].id).toBe(1);
  });

  it('a group that arrives by the script shares the entry of its note', () => {
    const pack = { kind: 'spawn' as const, x: 240, y: 240, count: 6, radius: 20, tribe: 'new' as const, tribeName: 'The Second Pack' };
    const sim = makeSim({}, 5, { scheduled: [{ tick: 2, intervention: pack, note: 'Day 1: more raiders appear.' }] });
    sim.run(4);
    const t = sim.state.tribes[0];
    const e = sim.state.events.find((x) => x.tick === 2)!;
    expect([e.category, e.severity, e.message, e.tribeId]).toEqual(['environment', 'major', 'Day 1: more raiders appear. They are the Second Pack.', t.id]);
    expect(log(sim, /Added|founding/)).toEqual([]);
  });

  it('creatures the user adds to a tribe are no growth of its own', () => {
    const sim = makeSim();
    applyIntervention(sim, { kind: 'spawn', x: 240, y: 240, count: 10, radius: 20, tribe: 'new', tribeName: 'Reeds' });
    const t = sim.state.tribes[0];
    sim.state.tick += 600;
    applyIntervention(sim, { kind: 'spawn', x: 240, y: 240, count: 20, radius: 20, tribe: t.id });
    expect(last(sim).message).toBe('Added 20 creatures to the Reeds.');
    sim.run(31);
    expect(t.members).toBeGreaterThan(25);
    expect(log(sim, /grown to/)).toEqual([]);
  });
});
