import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { createAgent } from '../src/sim/lifecycle';
import { randomGenes } from '../src/sim/genetics';
import { attack, foundTribe, joinTribe, leaveTribe, updateSocial } from '../src/sim/social';
import { deserializeState, loadSim, serializeSim } from '../src/sim/persistence';
import { BOOK_LIMITS, deathsOf, membersOf, tribeEnd } from '../src/sim/tribeBooks';
import { NONE, TERRAIN, type Agent, type ScenarioDef, type Tribe } from '../src/sim/types';

const EMPTY: ScenarioDef = { id: 'books-test', name: 'Books test', tagline: '', description: '', lookFor: [], config: {}, world: {}, populations: [], scheduled: [] };

/** A small, hungry and warlike world, so that a short run has births, fights, splits and tribes that end. */
const CROWDED: ScenarioDef = {
  ...EMPTY,
  config: { worldWidth: 90, worldHeight: 60, foodRegen: 0.8, disasterRate: 0, aggressionBias: 2, maxAgents: 260 },
  world: { waterLevel: 0.1, desertLevel: 0.05, mountainLevel: 0 },
  populations: [
    { x: 200, y: 250, count: 60, radius: 90, template: { aggression: 0.8, sociability: 0.7, fertility: 0.9, size: 0.8 }, tribe: 'new', tribeName: 'Raiders' },
    { x: 480, y: 250, count: 60, radius: 90, template: { aggression: 0.3, sociability: 0.8, fertility: 0.9 }, tribe: 'new', tribeName: 'Growers' },
    { x: 340, y: 120, count: 8, radius: 30, template: { aggression: 0.9, size: 0.9 }, tribe: 'new', tribeName: 'Pack' },
    { x: 340, y: 380, count: 40, radius: 60, template: { sociability: 0.6 }, tribe: 'none' },
  ],
};

function makeSim(seed = 1): Simulation {
  const sim = Simulation.create({ scenario: EMPTY, seed, config: { worldWidth: 100, worldHeight: 100, disasterRate: 0 } });
  sim.state.world.terrain.fill(TERRAIN.Grass);
  return sim;
}

function spawn(sim: Simulation, x = 300, y = 300): Agent {
  const a = createAgent(sim, { x, y, genes: randomGenes(sim.rng) });
  a.age = a.traits.maturityAge + 200;
  sim.addAgent(a);
  return a;
}

const living = (sim: Simulation, t: Tribe): number => sim.state.agents.filter((a) => a.alive && a.tribeId === t.id).length;
const sum = (list: number[]): number => list.reduce((p, v) => p + v, 0);
const tie = (t: Tribe, id: number) => t.books!.others.find((o) => o.id === id);

/** Every tribe's books against a recount of the world. */
function check(sim: Simulation): void {
  const wars = new Set(sim.state.diplomacy?.wars ?? []);
  for (const t of sim.state.tribes) {
    const b = t.books!;
    const at = `${t.name} at tick ${sim.tick}`;
    expect(membersOf(b), at).toBe(living(sim, t));
    if (b.since === t.foundedTick) {
      expect(sum(b.flow.born), at).toBe(b.births);
      expect(sum(b.flow.died), at).toBe(deathsOf(b));
      expect(sum(b.others.map((o) => o.killedBy)), at).toBe(b.deaths.combat ?? 0);
    }
    expect(b.split, at).toBeLessThanOrEqual(b.left);
    expect(sum(b.splits.map((s) => s.n)), at).toBe(b.split);
    expect(b.last.length, at).toBe(Math.min(BOOK_LIMITS.last, deathsOf(b) + b.left - b.split));
    for (const o of b.others) {
      const other = sim.getTribe(o.id);
      if (!other || other === t) continue;
      expect(o.name).toBe(other.name);
      const back = tie(other, t.id);
      expect([o.killed, o.killedBy, o.went, o.came], `${at} and ${o.name}`).toEqual(back ? [back.killedBy, back.killed, back.came, back.went] : [0, 0, 0, 0]);
      const open = o.wars.length > 0 && o.wars[o.wars.length - 1][1] === -1;
      expect(open, `war of ${at} and ${o.name}`).toBe(wars.has(Math.min(t.id, o.id) * 1048576 + Math.max(t.id, o.id)));
    }
  }
}

describe('tribe books', () => {
  it('balance at every look, in a world of wars, splits, joining and extinction', () => {
    const sim = Simulation.create({ scenario: CROWDED, seed: 4 });
    check(sim);
    for (let k = 0; k < 31; k++) {
      sim.run(97);
      check(sim);
    }
    const all = sim.state.tribes.map((t) => t.books!);
    // the run really had something to count
    expect(sum(all.map((b) => b.births))).toBeGreaterThan(50);
    expect(sum(all.map((b) => b.deaths.combat ?? 0))).toBeGreaterThan(10);
    expect(sum(all.map((b) => b.joined - b.founders))).toBeGreaterThan(5);
    expect(sum(all.map((b) => b.splits.length))).toBeGreaterThan(0);
    expect(all.some((b) => b.others.some((o) => o.wars.length > 0))).toBe(true);
    expect(sim.state.tribes.some((t) => t.extinctTick !== -1)).toBe(true);
    const child = sim.state.tribes.find((t) => t.parentTribeId !== NONE)!;
    expect(child.books!.parent).toBe(sim.getTribe(child.parentTribeId)!.name);
    expect(sim.getTribe(child.parentTribeId)!.books!.splits.some((s) => s.id === child.id && s.name === child.name)).toBe(true);
    expect(child.books!.founder).toBe(sim.lineageById.get(child.founderId)!.name);
  }, 120_000);

  it('never change what happens: a run without them is the same run', () => {
    const a = Simulation.create({ scenario: CROWDED, seed: 6 });
    const b = Simulation.create({ scenario: CROWDED, seed: 6 });
    for (let i = 0; i < 1500; i++) {
      a.step();
      for (const t of b.state.tribes) delete t.books;
      b.step();
    }
    expect(b.hash()).toBe(a.hash());
  }, 120_000);

  it('come back from a save exactly, and are opened for a save made before tribes had them', () => {
    const sim = Simulation.create({ scenario: CROWDED, seed: 3 });
    sim.run(1500);
    const text = serializeSim(sim, { savedAt: 'x' });
    const warnings: string[] = [];
    const back = Simulation.fromState(deserializeState(text, { warnings }));
    expect(warnings).toEqual([]);
    expect(JSON.stringify(back.state.tribes)).toBe(JSON.stringify(sim.state.tribes));

    const old = JSON.parse(text);
    for (const t of old.state.tribes) delete t.books;
    const loaded = Simulation.fromState(deserializeState(JSON.stringify(old), { warnings }));
    expect(warnings).toEqual([]);
    expect(loaded.hash()).toBe(sim.hash());
    for (const t of loaded.state.tribes) expect(t.books).toMatchObject({ since: 1500, start: living(loaded, t), births: 0, joined: 0 });
    loaded.run(300);
    check(loaded);
  }, 120_000);

  it('survive damaged saves', () => {
    const sim = makeSim();
    const t = foundTribe(sim, spawn(sim), [spawn(sim), spawn(sim)]);
    sim.run(3);
    const bad: unknown[] = [null, 7, 'x', [], {}, { since: -3 }, { ...t.books, flow: null }, { ...t.books, since: 1e9 }];
    for (const books of bad) {
      const save = JSON.parse(serializeSim(sim));
      save.state.tribes[0].books = books;
      const warnings: string[] = [];
      const back = Simulation.fromState(deserializeState(JSON.stringify(save), { warnings }));
      expect(warnings.length).toBeGreaterThan(0);
      expect(membersOf(back.state.tribes[0].books!)).toBe(3);
    }
    const save = JSON.parse(serializeSim(sim));
    Object.assign(save.state.tribes[0].books, {
      births: 'many',
      deaths: { combat: -4, boredom: 3 },
      others: [{ id: 99, name: 'Nobody' }, { id: NONE, name: 5, killed: 1, killedBy: 0, went: 0, came: 0, wars: [[1, 'x'], [-1, 2]] }, 'x'],
      splits: 'none',
      last: ['combat', 'boredom', 99, NONE],
      founder: 'x'.repeat(500),
    });
    save.state.tribes[0].books.flow.born = new Array(500).fill(1);
    const b = loadSim(JSON.stringify(save)).state.tribes[0].books!;
    expect(b).toMatchObject({ births: 0, deaths: { combat: 0 }, splits: [], last: ['combat', NONE] });
    expect(b.others).toEqual([{ id: NONE, name: '', killed: 1, killedBy: 0, went: 0, came: 0, wars: [[-1, 2]] }]);
    expect(b.founder.length).toBe(60);
    expect(b.flow.born.length).toBe(BOOK_LIMITS.flow);
  });

  it('keep their size: long lists are cut, births and deaths over time are added up', () => {
    const sim = makeSim();
    const t = foundTribe(sim, spawn(sim), []);
    const b = t.books!;
    for (let i = 0; i < 60; i++) {
      const o = foundTribe(sim, spawn(sim), []);
      const m = spawn(sim);
      joinTribe(sim, m, t.id);
      joinTribe(sim, m, o.id);
    }
    expect(b.others.length).toBe(BOOK_LIMITS.others);
    expect(b.last.length).toBe(BOOK_LIMITS.last);
    let deaths = 0;
    for (let day = 0; day < 200; day++) {
      sim.state.tick = day * 600 + 10;
      const m = spawn(sim);
      joinTribe(sim, m, t.id);
      sim.killAgent(m, 'old_age');
      deaths++;
    }
    expect(b.flow.died.length).toBeLessThanOrEqual(BOOK_LIMITS.flow);
    expect(sum(b.flow.died)).toBe(deaths);
    expect(b.flow.span).toBe(600 * 8);
    expect(JSON.stringify(b).length).toBeLessThan(4000);
  });
});

describe('how a tribe ended', () => {
  const tribeOf = (sim: Simulation, n: number, x: number): [Tribe, Agent[]] => {
    const all = Array.from({ length: n }, () => spawn(sim, x, 300));
    const t = foundTribe(sim, all[0], all.slice(1));
    return [t, all];
  };
  const kill = (sim: Simulation, killer: Agent, victim: Agent): void => {
    for (let i = 0; i < 400 && victim.alive; i++) {
      killer.health = killer.traits.maxHealth;
      killer.energy = 1;
      victim.health = 1;
      attack(sim, killer, victim);
    }
    expect(victim.alive).toBe(false);
  };

  it('killed by another tribe', () => {
    const sim = makeSim(3);
    const [a, pack] = tribeOf(sim, 6, 300);
    const [b, wolves] = tribeOf(sim, 2, 310);
    sim.killAgent(pack[0], 'starvation');
    for (const v of pack.slice(1)) kill(sim, wolves[0], v);
    expect(tie(a, b.id)).toMatchObject({ killed: 0, killedBy: 5, name: b.name });
    expect(tie(b, a.id)).toMatchObject({ killed: 5, killedBy: 0 });
    sim.state.tick = 600;
    updateSocial(sim);
    expect(a.extinctTick).toBe(600);
    expect(tribeEnd(a)).toEqual({ died: 3, left: 0, cause: 'combat', causeN: 3, killer: { id: b.id, name: b.name, n: 5, of: 5 }, last: { n: 6, how: 'died' } });
    // the war ended with them, in both books
    for (const o of [...a.books!.others, ...b.books!.others]) for (const w of o.wars) expect(w[1]).not.toBe(-1);
  });

  it('broke up: the last ones joined another tribe or went off alone', () => {
    const sim = makeSim(4);
    const [a, band] = tribeOf(sim, 5, 300);
    const [b] = tribeOf(sim, 2, 310);
    sim.state.tick = 50; // later than the founding: those who come now are not founders
    sim.killAgent(band[0], 'starvation');
    leaveTribe(sim, band[1]);
    for (const m of band.slice(2)) joinTribe(sim, m, b.id);
    expect(tribeEnd(a)).toEqual({ died: 0, left: 3, cause: null, causeN: 0, last: { n: 3, how: 'joined', to: { id: b.id, name: b.name } } });
    expect(b.books).toMatchObject({ founders: 2, joined: 5 });
    expect(tie(b, a.id)).toMatchObject({ came: 3, went: 0 });
    const [c, two] = tribeOf(sim, 2, 320);
    sim.killAgent(two[0], 'disease');
    leaveTribe(sim, two[1]);
    expect(tribeEnd(c)).toMatchObject({ died: 1, left: 1, cause: 'disease', last: { n: 1, how: 'alone' } });
  });
});

describe('names in events', () => {
  it('keep the ids of everyone they name through a save, and lose damaged ones', () => {
    const sim = makeSim();
    const [a, b] = [spawn(sim), spawn(sim)];
    sim.log('conflict', 'bad', `${a.name} met ${b.name}.`, { agentId: a.id, agents: [b.id], tribes: [] });
    const save = JSON.parse(serializeSim(sim));
    expect(loadSim(JSON.stringify(save)).state.events.at(-1)).toMatchObject({ agentId: a.id, agents: [b.id], tribes: [] });
    save.state.events.at(-1).agents = ['x'];
    save.state.events.at(-1).tribes = new Array(5000).fill(1);
    const ev = loadSim(JSON.stringify(save)).state.events.at(-1)!;
    expect(ev.agents).toBeUndefined();
    expect(ev.tribes).toBeUndefined();
  });
});
