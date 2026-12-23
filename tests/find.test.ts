/**
 * Finding a creature: by name, tribe and state, in every order, alive or dead; and the records of a world. The counts
 * are checked against a plain count of the same thing, and the time against a full world.
 */
import { describe, expect, it } from 'vitest';
import { createAgent, senescence } from '../src/sim/lifecycle';
import { ageDays } from '../src/sim/logtext';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { NONE, type Agent, type AgentId, type LineageRecord } from '../src/sim/types';
import { setFavorite } from '../src/ui/favorites';
import { EVERYBODY, SORTS, countText, find, livingDescendants, named, recordText, stillKnown, worldRecords, type Found, type Query } from '../src/ui/find';
import { hungerOf } from '../src/ui/kindness';
import { descendantsOf } from '../src/ui/story';
import { cpuMs, timeBudget } from './timing';

/** A child as genetics.reproduce registers it, without its conditions. */
function birth(sim: Simulation, a: Agent, b: Agent): void {
  const c = createAgent(sim, { x: a.x, y: a.y, genes: [...a.genes], parents: [a.id, b.id], generation: 1, tribeId: a.tribeId, age: 0, food: 50 });
  sim.addAgent(c);
  for (const p of [a, b]) {
    p.offspring++;
    p.children.push(c.id);
  }
}
/** One world with entangled families, fighters and dead of both kinds, read by all tests. */
let shared: Simulation | null = null;
const world = (): Simulation => {
  if (shared) return shared;
  const sim = (shared = Simulation.create({ scenario: findScenario('two-civs')!, seed: 7 }));
  sim.run(3);
  for (let i = 0; i < 120; i++) {
    const all = sim.state.agents;
    const [a, b] = [all[(i * 7) % all.length], all[(i * 11 + 3) % all.length]];
    a.stats.kills = i % 5;
    b.stats.shared += i;
    if (a !== b) birth(sim, a, b);
    if (i % 4 === 3) sim.killAgent(all[(i * 5) % all.length], i % 8 === 3 ? 'combat' : 'starvation');
  }
  return shared;
};
const q = (more: Partial<Query>): Query => ({ ...EVERYBODY, ...more });
const ids = (list: readonly Found[]): AgentId[] => list.map((f) => f.id);

describe('find', () => {
  it('lists everybody alive, the oldest first, and in every other order', () => {
    const sim = world();
    const all = find(sim, EVERYBODY);
    expect(all).toHaveLength(sim.population);
    expect(all[0].id).toBe(sim.state.agents.reduce((p, a) => (a.age > p.age ? a : p)).id);
    expect(all[0].value).toBe(sim.getAgent(all[0].id)!.age);
    for (const sort of SORTS) {
      const v = find(sim, q({ sort })).map((f) => f.value!);
      expect(v, sort).toEqual([...v].sort((a, b) => (sort === 'young' ? a - b : b - a)));
    }
    const kids = find(sim, q({ sort: 'children' }))[0];
    expect(kids.value).toBe(Math.max(...sim.state.agents.map((a) => a.offspring)));
  });

  it('finds a name, whole before part, and the dead after the living', () => {
    const sim = world();
    const a = sim.state.agents[3];
    const dead = sim.state.lineage.find((l) => l.deathTick !== -1 && !sim.state.agents.some((x) => x.name === l.name))!;
    expect(find(sim, q({ text: ` ${a.name.toUpperCase()} ` }))[0].name).toBe(a.name);
    const f = find(sim, q({ text: dead.name }))[0];
    expect([f.name, f.alive]).toEqual([dead.name, false]);
    const middle = a.name.toLowerCase().slice(1, 3);
    const part = find(sim, q({ text: middle }));
    expect(ids(part).sort()).toEqual(sim.state.lineage.filter((l) => l.name.toLowerCase().includes(middle)).map((l) => l.id).sort());
    const firstDead = part.findIndex((x) => !x.alive);
    expect(firstDead === -1 || part.slice(firstDead).every((x) => !x.alive)).toBe(true);
    expect(find(sim, q({ text: 'nobody at all' }))).toEqual([]);
  });

  it('filters by tribe and by state', () => {
    const sim = world();
    const t = sim.state.tribes.find((x) => x.extinctTick === -1 && x.members > 3)!;
    expect(ids(find(sim, q({ tribe: t.id }))).sort()).toEqual(sim.state.agents.filter((a) => a.tribeId === t.id).map((a) => a.id).sort());
    expect(find(sim, q({ tribe: NONE }))).toHaveLength(sim.state.agents.filter((a) => a.tribeId === NONE).length);
    const [a, b] = sim.state.agents;
    const was = [a.food, a.infection, b.age];
    b.age = 0.97 * b.traits.longevity;
    expect(ids(find(sim, q({ who: 'old' }))).sort()).toEqual(sim.state.agents.filter((x) => senescence(x) > 0).map((x) => x.id).sort());
    expect(ids(find(sim, q({ who: 'old' })))).toContain(b.id);
    a.food = 0;
    a.infection = 50;
    expect(ids(find(sim, q({ who: 'hungry' })))).toEqual(expect.arrayContaining([a.id]));
    expect(find(sim, q({ who: 'hungry' })).every((f) => hungerOf(sim.getAgent(f.id)!) >= 0.35)).toBe(true);
    expect(ids(find(sim, q({ who: 'ill' })))).toEqual(sim.state.agents.filter((x) => x.infection > 0).map((x) => x.id).sort((p, r) => sim.getAgent(r)!.age - sim.getAgent(p)!.age || p - r));
    expect(find(sim, q({ who: 'ill' })).find((f) => f.id === a.id)!.need).toBe('starving'); // the worst first
    [a.food, a.infection, b.age] = was;
    expect(find(sim, q({ who: 'dead' })).every((f) => !f.alive)).toBe(true);
    expect(find(sim, q({ who: 'all' }))).toHaveLength(sim.state.lineage.length);
  });

  it('lists favorites, dead ones too, and the living descendants of one creature', () => {
    const sim = world();
    const dead = sim.state.lineage.find((l) => l.deathTick !== -1 && l.offspring > 0)!;
    setFavorite(sim, sim.state.agents[5].id, true);
    setFavorite(sim, dead.id, true);
    expect(ids(find(sim, q({ who: 'favorites' })))).toEqual([sim.state.agents[5].id, dead.id]);
    const family = find(sim, q({ of: dead.id }));
    expect(ids(family).sort()).toEqual([...descendantsOf(sim, dead.id).ids].sort());
    expect(countText(sim, q({ of: dead.id }), family)).toMatch(new RegExp(`^(No|\\d+) living descendants? of ${dead.name}\\.$`));
    for (const id of [...sim.state.favorites!]) setFavorite(sim, id, false);
    expect(find(sim, q({ who: 'favorites' }))).toEqual([]);
  });
});

describe('what the search in Events offers', () => {
  it('an exact name first, dead or alive, then tribes, then the others, and says how many there are', () => {
    const sim = world();
    const living = new Set(sim.state.agents.map((a) => a.name));
    const dead = sim.state.lineage.find((l) => l.deathTick !== -1 && !living.has(l.name))!;
    const { list, creatures } = named(sim, ` ${dead.name.toUpperCase()}`);
    expect([list[0].id, list[0].alive, list[0].tribe]).toEqual([dead.id, false, false]);
    expect(list[0].text).toBe(`died ${ageDays(dead.deathTick - dead.birthTick, sim.config.dayLength)} old, ${sim.getTribe(dead.tribeId)?.name ?? 'no tribe'}`);
    expect(creatures).toBe(find(sim, q({ text: dead.name, who: 'all' })).length);
    const a = sim.state.agents[3];
    expect(named(sim, a.name).list.find((n) => n.id === a.id)!.text).toMatch(/ old, \S/);
    const t = sim.state.tribes[0];
    for (const text of [t.name, `the ${t.name.toLowerCase()}`]) expect(named(sim, text).list[0]).toMatchObject({ id: t.id, tribe: true, text: `a tribe of ${t.members}` });
    const many = named(sim, a.name.slice(0, 2));
    expect(many.list.length).toBeLessThanOrEqual(5);
    for (const nothing of ['', ' ', a.name[0], 'nobody at all']) expect(named(sim, nothing)).toEqual({ list: [], creatures: 0, tribes: 0 });
  });
});

describe('living descendants', () => {
  it('are counted for everybody at once as they are counted for one', () => {
    const sim = world();
    const list = sim.state.lineage;
    const counts = livingDescendants(list);
    for (let i = 0; i < list.length; i += 7) expect(counts[i], list[i].name).toBe(descendantsOf(sim, list[i].id).living);
  });

  it('nobody is counted twice in an entangled family, and parents without a record do no harm', () => {
    const rec = (id: number, p: number, r: number, deathTick = -1): LineageRecord => ({ id, name: `N${id}`, parents: [p, r], generation: 0, birthTick: id, deathTick, deathCause: null, hue: 0, tribeId: NONE, offspring: 0 });
    // 1 and 2 have 3 and 4; those two have 5; 5 and 1 have 6; 7 has a parent nobody knows any more
    const list = [rec(1, NONE, NONE), rec(2, NONE, NONE, 50), rec(3, 1, 2), rec(4, 1, 2, 60), rec(5, 3, 4), rec(6, 5, 1), rec(7, 900, 6)];
    expect([...livingDescendants(list)]).toEqual([4, 4, 3, 3, 2, 1, 0]);
  });
});

describe('the records of a world', () => {
  it('are held by whoever has the most, alive or dead', () => {
    const sim = world();
    const all = worldRecords(sim);
    const now = sim.state.tick;
    const kills = (l: LineageRecord): number => (sim.getAgent(l.id) ?? l.story)?.stats.kills ?? 0;
    const of: Record<string, (l: LineageRecord) => number> = {
      life: (l) => (l.deathTick === -1 ? now : l.deathTick) - l.birthTick,
      children: (l) => l.offspring,
      descendants: (l) => descendantsOf(sim, l.id).living,
      kills,
    };
    for (const [kind, value] of Object.entries(of)) {
      const values = sim.state.lineage.map(value);
      const top = Math.max(...values);
      const r = all.find((x) => x.kind === kind);
      if (top < 2) expect(r, kind).toBeUndefined(); // one of something is no record
      else expect([r?.value, r?.others], kind).toEqual([top, values.filter((v) => v === top).length - 1]);
    }
    expect(recordText(sim, { ...all[0], name: 'Tigyr', kind: 'children', value: 5, alive: false, others: 3 })).toBe('Tigyr (dead) and 3 others, 5 each');
  });

  it('say so when they are counted among those still on record only', () => {
    const sim = world();
    expect(stillKnown(sim)).toBeNull();
    sim.state.nextAgentId += 5; // as if five had been forgotten
    expect(stillKnown(sim)).toBe(sim.state.lineage.length);
    sim.state.nextAgentId -= 5;
    expect(countText(sim, q({ who: 'dead' }), find(sim, q({ who: 'dead' })))).toMatch(/^[\d,]+ dead creatures on record\.$/);
  });

  it('there are none in a world without anything to record', () => {
    const sim = Simulation.create({ scenario: findScenario('eden')!, seed: 7 });
    expect(worldRecords(sim).map((r) => r.kind)).toEqual(['life']);
  });
});

it('is quick in a world of 2,000 with 6,000 on record', () => {
  const list: LineageRecord[] = [];
  for (let id = 1; id <= 6000; id++) list.push({ id, name: `Name${id}`, parents: id < 40 ? [NONE, NONE] : [id - 1 - ((id * 7) % 38), id - 1 - ((id * 13) % 38)], generation: 0, birthTick: id, deathTick: id <= 4000 ? id + 900 : -1, deathCause: null, hue: 0, tribeId: NONE, offspring: 0 });
  const times: number[] = [];
  for (let i = 0; i < 6; i++) {
    const t = cpuMs();
    livingDescendants(list);
    times.push(cpuMs() - t);
  }
  expect(Math.min(...times)).toBeLessThan(timeBudget(100)); // about 15 ms
});
