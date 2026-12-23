/**
 * Life logs, the kept stories of the dead and the user's favorites: what is kept and for how long, that saves
 * (new, old and damaged) and restore points carry it, and that none of it touches how a world goes on.
 */
import { describe, expect, it } from 'vitest';
import { weakness } from '../src/sim/brain';
import { LIMITS } from '../src/sim/constants';
import { addHistory } from '../src/sim/lifecycle';
import { pruneStories } from '../src/sim/lifelog';
import { deserializeState, loadSim, serializeSim } from '../src/sim/persistence';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { adjustRelationship, attack } from '../src/sim/social';
import type { LineageRecord } from '../src/sim/types';
import { carryFavorites, favoritesOf, isFavorite, setFavorite } from '../src/ui/favorites';
import { copyState, History } from '../src/ui/history';

const make = (id = 'two-civs', ticks = 30, seed = 7): Simulation => {
  const sim = Simulation.create({ scenario: findScenario(id)!, seed });
  sim.run(ticks);
  return sim;
};

/** A dead creature's record as an old world would hold it. */
const record = (id: number, deathTick: number, offspring = 0): LineageRecord => ({
  id, name: `N${id}`, parents: [-1, -1], generation: 0, birthTick: deathTick - 10, deathTick, deathCause: 'old_age', hue: 0, tribeId: -1, offspring,
});

describe('the life log', () => {
  it('lets go of births and brawls before milestones when it is full', () => {
    const sim = make();
    const a = sim.state.agents[0];
    a.history = [];
    addHistory(sim, a, 'Born to X and Y (generation 1)');
    addHistory(sim, a, 'Came of age');
    addHistory(sim, a, 'Had a child, Ba, with Y');
    for (let i = 0; i < 40; i++) addHistory(sim, a, `Attacked by Foe${i}`);
    addHistory(sim, a, 'Began to grow old');
    expect(a.history).toHaveLength(LIMITS.history);
    expect(a.history[0].text).toBe('Came of age');
    expect(a.history.at(-1)!.text).toBe('Began to grow old');
    expect(a.history.at(-2)!.text).toBe('Attacked by Foe39');
  });
});

describe('why it is weak', () => {
  it('names wounds only when somebody struck it within the day, old age only when it is old', () => {
    const sim = make();
    const day = sim.config.dayLength;
    const [a, foe] = sim.state.agents;
    a.memory.danger = [];
    a.relationships = [];
    a.age = a.traits.longevity * 0.5;
    const say = () => weakness(a, sim.state.tick, day);
    expect(say()).toBe('Weak');
    a.age = a.traits.longevity * 0.9;
    expect(say()).toBe('Frail with age');
    attack(sim, foe, a);
    expect(say()).toBe('Wounded');
    sim.state.tick += day + 1;
    expect(say()).toBe('Frail with age');
  });
});

describe('the story of the dead', () => {
  it('stays with the record, with what is written just after the death', () => {
    const sim = make();
    const [a, friend, foe, kin] = sim.state.agents;
    a.relationships = [];
    for (let i = 0; i < 10; i++) adjustRelationship(sim, a, friend, 0.1);
    for (let i = 0; i < 10; i++) adjustRelationship(sim, a, foe, -0.1);
    for (let i = 0; i < 10; i++) adjustRelationship(sim, a, kin, 0.1, 2);
    a.stats.kills = 2;
    addHistory(sim, a, 'Came of age');
    const hash = sim.hash();
    sim.state.lineage[0].story = undefined;
    expect(sim.hash()).toBe(hash);
    sim.killAgent(a, 'combat');
    addHistory(sim, a, 'Killed by Seix');
    expect(sim.getAgent(a.id)).toBeUndefined();
    const story = sim.lineageById.get(a.id)!.story!;
    expect(story.history.map((e) => e.text).slice(-2)).toEqual(['Came of age', 'Killed by Seix']);
    expect(story.genes).toHaveLength(a.genes.length);
    expect(story.role).toBe(a.role);
    expect(story.stats.kills).toBe(2);
    expect(story.friends).toEqual([friend.id]); // family is known from the records
    expect(story.enemies).toEqual([foe.id]);
    // what is kept is not part of what the world is
    const dead = sim.hash();
    sim.lineageById.get(a.id)!.story = undefined;
    expect(sim.hash()).toBe(dead);
  });

  it('is kept longest for the latest dead, a day longer per child, and always for favorites and their families', () => {
    const sim = make();
    const day = sim.config.dayLength;
    const story = { role: 'none' as const, genes: [], history: [], stats: { foodEaten: 0, distance: 0, kills: 0, shared: 0, received: 0, fights: 0 }, skills: { forage: 0, combat: 0, social: 0 }, friends: [], enemies: [], x: 0, y: 0 };
    const old = record(9001, 100);
    const parent = record(9002, 100, 5);
    const beloved = record(9003, 1);
    const child: LineageRecord = { ...record(9004, 2), parents: [9003, 9001] };
    const recent = [0, 1, 2].map((i) => record(9010 + i, 100 + day + i));
    sim.state.lineage = [old, parent, beloved, child, ...recent].map((l) => ({ ...l, story: { ...story } }));
    sim.reindex();
    sim.state.favorites = [9003];
    expect(pruneStories(sim.state, 3)).toBe(5);
    expect(sim.state.lineage.filter((l) => l.story).map((l) => l.id)).toEqual([9002, 9003, 9004, 9011, 9012]);
  });

  it('and their records outlast a full registry', () => {
    const sim = make();
    const extra: LineageRecord[] = [];
    for (let i = 0; i < LIMITS.lineage + 5; i++) extra.push(record(50_000 + i, 1));
    sim.state.lineage = [...extra, ...sim.state.lineage];
    sim.reindex();
    expect(setFavorite(sim, 50_000, true)).toBe(true);
    sim.flush();
    expect(sim.state.lineage.length).toBeLessThanOrEqual(LIMITS.lineage);
    expect(sim.lineageById.has(50_000)).toBe(true);
    expect(sim.lineageById.has(50_001)).toBe(false);
  });
});

describe('favorites', () => {
  it('are marked once, up to the limit, and only creatures the world knows', () => {
    const sim = make();
    const ids = sim.state.agents.map((a) => a.id);
    expect(setFavorite(sim, ids[0], true)).toBe(true);
    expect(setFavorite(sim, ids[0], true)).toBe(false);
    expect(setFavorite(sim, 123_456, true)).toBe(false);
    for (const id of ids.slice(1)) setFavorite(sim, id, true);
    expect(favoritesOf(sim)).toHaveLength(LIMITS.favorites);
    expect(setFavorite(sim, ids[0], false)).toBe(true);
    expect(isFavorite(sim, ids[0])).toBe(false);
    for (const id of ids) setFavorite(sim, id, false);
    expect(sim.state.favorites).toBeUndefined();
  });

  it('do not change how the world goes on', () => {
    const plain = make('two-civs', 200);
    const loved = make('two-civs', 0);
    for (const a of loved.state.agents.slice(0, 20)) setFavorite(loved, a.id, true);
    loved.run(200);
    expect(loved.hash()).toBe(plain.hash());
  });

  it('survive undo and going back, also the return to the world that was left', () => {
    const sim = make('two-civs', 60);
    const h = new History();
    const iv = { kind: 'disaster', disaster: 'meteor', x: 400, y: 300, radius: 80, intensity: 1, duration: 60 } as const;
    h.before(sim, iv, 0);
    const [a, b] = sim.state.agents;
    setFavorite(sim, a.id, true);
    setFavorite(sim, b.id, true);
    sim.enqueue(iv);
    sim.run(400);
    const newborn = sim.state.agents.find((x) => x.birthTick > 60)!;
    setFavorite(sim, newborn.id, true);
    setFavorite(sim, b.id, false);
    const back = h.goTo(h.undoPoint!, sim);
    carryFavorites(sim, back, false);
    expect(favoritesOf(back)).toEqual([a.id]); // the newborn is not born yet, b was unmarked
    back.run(400);
    // an id is given again to somebody else after going back: a mark does not jump to a stranger
    const stranger = back.state.agents.find((x) => x.birthTick > 60 && sim.lineageById.has(x.id) && x.name !== sim.lineageById.get(x.id)!.name)!;
    setFavorite(back, stranger.id, true);
    const left = h.goTo(h.points.find((p) => p.kind === 'left')!, back);
    carryFavorites(back, left, true);
    expect(favoritesOf(left)).toEqual([a.id, newborn.id]);
  });
});

describe('saves and restore points', () => {
  const sim = make('two-civs', 100);
  const [a, b] = sim.state.agents;
  setFavorite(sim, a.id, true);
  setFavorite(sim, b.id, true);
  addHistory(sim, a, 'Came of age');
  sim.killAgent(a, 'smitten');

  it('carry stories and favorites', () => {
    const warnings: string[] = [];
    const state = deserializeState(serializeSim(sim), { warnings });
    expect(warnings).toEqual([]);
    expect(state.favorites).toEqual([a.id, b.id]);
    const story = state.lineage.find((l) => l.id === a.id)!.story;
    expect(story).toEqual(sim.lineageById.get(a.id)!.story);
    expect(loadSim(serializeSim(sim)).hash()).toBe(sim.hash());
  });

  it('from before stories and favorites load without a word', () => {
    const file = JSON.parse(serializeSim(sim));
    delete file.state.favorites;
    for (const l of file.state.lineage) delete l.story;
    const warnings: string[] = [];
    const state = deserializeState(JSON.stringify(file), { warnings });
    expect(warnings).toEqual([]);
    expect(state.favorites).toBeUndefined();
    expect(state.lineage.every((l) => l.story === undefined)).toBe(true);
  });

  it('that are damaged are repaired', () => {
    const file = JSON.parse(serializeSim(sim));
    file.state.favorites = [b.id, b.id, 'x', 987_654];
    const rec = (id: number) => file.state.lineage.find((l: LineageRecord) => l.id === id);
    rec(a.id).story = { role: 'king', genes: 'none', history: [{ tick: 'x', text: 'Came of age' }, 5], friends: [b.id, -4], x: 1e9 };
    rec(b.id).story = { role: 'none' }; // it lives
    const state = deserializeState(JSON.stringify(file));
    expect(state.favorites).toEqual([b.id]);
    const story = state.lineage.find((l) => l.id === a.id)!.story!;
    expect(story.role).toBe('none');
    expect(story.genes).toHaveLength(a.genes.length);
    expect(story.history).toEqual([{ tick: 0, text: 'Came of age' }]);
    expect(story.friends).toEqual([b.id]);
    expect(story.enemies).toEqual([]);
    expect(story.stats.kills).toBe(0);
    expect(story.x).toBeLessThanOrEqual(sim.worldW);
    expect(state.lineage.find((l) => l.id === b.id)!.story).toBeUndefined();
  });

  it('restore points share the stories, which never change again', () => {
    const copy = copyState(sim);
    const mine = sim.lineageById.get(a.id)!;
    const theirs = copy.lineage.find((l) => l.id === a.id)!;
    expect(theirs).not.toBe(mine);
    expect(theirs.story).toBe(mine.story);
    expect(mine.story!.history.at(-1)!.text).toBe('Came of age');
    expect(copy.favorites).toEqual([a.id, b.id]);
  });
});
