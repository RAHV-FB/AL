import { describe, expect, it } from 'vitest';
import { getScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { DEATH_CAUSES, type SimConfig, type SimEvent } from '../src/sim/types';
import { buildStory, linkNote, storyText, type WorldStory } from '../src/ui/story-data';
import { chooseBeats, EVENTS_MAX, worldBeats, type Beat } from '../src/ui/story-events';
import { deepestFall, listOf, readWorld } from '../src/ui/story-base';

const worlds = new Map<string, Simulation>();
/** Build a world once and share it between the tests that only read it. */
function world(name: string, make: () => Simulation): Simulation {
  let w = worlds.get(name);
  if (!w) worlds.set(name, (w = make()));
  return w;
}
const start = (id: string, seed: number, config: Partial<SimConfig> = {}): Simulation => Simulation.create({ scenario: getScenario(id), seed, config });

/** Four days of an experiment with short days (100 ticks) and few creatures. */
const short = (id: string): Simulation =>
  world(id, () => {
    const sim = start(id, 12345, { dayLength: 100, maxAgents: 220 });
    sim.run(400);
    return sim;
  });
/** One day of an experiment as it is. */
const oneDay = (): Simulation =>
  world('one day', () => {
    const sim = start('fittest', 12345);
    sim.run(600);
    return sim;
  });
/** Nothing grows: everybody dies within a few days. */
const diedOut = (): Simulation =>
  world('died out', () => {
    const sim = start('two-civs', 3, { disasterRate: 0, foodRegen: 0, foodCapacity: 0.2, difficulty: 3, maxAgents: 120, dayLength: 200 });
    while (sim.population > 0 && sim.tick < 4000) sim.run(30);
    return sim;
  });
const sixtyDays = (): Simulation =>
  world('sixty days', () => {
    const sim = start('fittest', 5, { dayLength: 40, maxAgents: 90, disasterRate: 0.6 });
    sim.run(2388);
    return sim;
  });
/** A world the user did something of everything to. */
const touched = (): Simulation =>
  world('touched', () => {
    const sim = start('two-civs', 7, { disasterRate: 0, dayLength: 120, maxAgents: 260 });
    sim.run(150);
    const s = sim.state;
    sim.enqueue({ kind: 'boostAgent', id: s.agents[20].id });
    sim.enqueue({ kind: 'killAgent', id: s.agents[5].id });
    sim.run(50);
    const at = s.agents[Math.floor(s.agents.length / 2)];
    sim.enqueue({ kind: 'disaster', disaster: 'meteor', x: at.x, y: at.y, radius: 200, intensity: 1, duration: 1 });
    sim.run(40);
    for (let i = 0; i < 5; i++) sim.enqueue({ kind: 'addFood', x: 300 + i * 20, y: 400, radius: 40, amount: 4, stroke: 5 });
    sim.enqueue({ kind: 'setConfig', patch: { foodRegen: 0.3 } });
    sim.run(20);
    sim.enqueue({ kind: 'setConfig', patch: { foodRegen: 0.5 } });
    sim.enqueue({ kind: 'spawn', x: 800, y: 500, count: 14, radius: 40, tribe: 'new', tribeName: 'Boatmurdered' });
    sim.run(200);
    const home = s.tribes[0];
    sim.enqueue({ kind: 'remove', x: home.homeX, y: home.homeY, radius: 220 });
    sim.run(140);
    return sim;
  });

/** Every sentence a story shows. */
const sentences = (s: WorldStory): string[] => [s.headline, ...s.events.map((e) => e.text), ...(s.eventsNote ? [s.eventsNote] : []), ...s.tribes.map((t) => t.text), ...(s.tribesNote ? [s.tribesNote] : []), ...s.people.map((p) => p.text), ...(s.changed ? [s.changed] : []), ...s.you, linkNote(s, null)];

/** The rules every text in the app keeps. */
function checkWords(s: WorldStory): void {
  for (const t of sentences(s)) {
    expect(t, t).toMatch(/^[A-Z0-9]/);
    expect(t, t).toMatch(/[.]$/);
    expect(t, t).not.toMatch(/[\u2012-\u2015!]|undefined|NaN|Infinity|null|\[object|\s\s|\.\.|,\.|\bagents?\b|\bcentre\b|colour|radius|virulence|\(seed/i);
    expect(t, t).not.toMatch(/\b1 (?:creatures|members|days|tribes|children)\b/i);
  }
  for (const t of [s.title, ...s.tribes.map((x) => x.name), ...s.people.flatMap((p) => [p.name, p.title])]) expect(t, t).toMatch(/^[A-Z][^.!]*$/);
}

const numbersIn = (t: string): number[] => [...t.matchAll(/\d[\d,]*/g)].map((m) => Number(m[0].replace(/,/g, '')));

describe('the story of a world', () => {
  const all: [string, () => Simulation][] = [...['eden', 'collapse', 'plague-island', 'predators'].map((id): [string, () => Simulation] => [id, () => short(id)]), ['one day', oneDay], ['died out', diedOut], ['sixty days', sixtyDays], ['touched', touched]];

  it.each(all)('%s: plain sentences, in order of time, with the right numbers', (_name, make) => {
    const sim = make();
    const s = buildStory(sim);
    checkWords(s);
    const st = sim.state.stats.totals;
    expect(s.facts.map((f) => numbersIn(f.value)[0])).toEqual([sim.population, Math.max(st.peakPopulation, sim.population), st.births, st.deaths]);
    expect(s.events.length).toBeGreaterThanOrEqual(2);
    expect(s.events.length).toBeLessThanOrEqual(EVENTS_MAX);
    s.events.forEach((e, i) => {
      expect(e.n).toBe(i + 1);
      if (i) expect(e.tick).toBeGreaterThanOrEqual(s.events[i - 1].tick);
      expect(e.tick).toBeLessThanOrEqual(sim.tick);
      expect(e.day).toBeGreaterThanOrEqual(1);
    });
    expect(new Set(s.events.map((e) => e.text)).size).toBe(s.events.length);
    // tribes: living ones by size with their members of today, and only then the ones that are gone
    for (const t of s.tribes) {
      const real = sim.getTribe(t.id)!;
      expect(t.living).toBe(real.extinctTick === -1);
      const members = sim.state.agents.filter((a) => a.alive && a.tribeId === t.id).length;
      if (t.living && members > 1) expect(numbersIn(t.text)[0]).toBe(members);
    }
    // the chart ends today and starts at the beginning
    expect(s.series[0].tick).toBe(0);
    expect(s.series[s.series.length - 1]).toEqual({ tick: sim.tick, population: sim.population });
    expect(Math.max(...s.series.map((p) => p.population))).toBe(st.peakPopulation);
    expect(storyText(s)).toContain(s.link);
  });

  it('remembers the right creatures', () => {
    for (const sim of [short('eden'), sixtyDays(), diedOut()]) {
      const s = buildStory(sim);
      const lin = sim.state.lineage;
      const age = (x: (typeof lin)[number]) => (x.deathTick === -1 ? sim.tick : x.deathTick) - x.birthTick;
      const oldest = s.people.find((p) => /oldest/i.test(p.title))!;
      expect(age(sim.lineageById.get(oldest.id)!)).toBe(Math.max(...lin.map(age)));
      const parent = s.people.find((p) => /most children/i.test(p.title));
      if (parent) expect(sim.lineageById.get(parent.id)!.offspring).toBe(Math.max(...lin.map((x) => x.offspring)));
      const fierce = s.people.find((p) => /fiercest alive/i.test(p.title));
      if (fierce) expect(sim.getAgent(fierce.id)!.stats.kills).toBe(Math.max(...sim.state.agents.map((a) => a.stats.kills)));
      for (const p of s.people) expect(sim.lineageById.get(p.id)!.name).toBe(p.name.split(' of the ')[0]);
    }
  });

  it('a world that died out: who was the last, when, and what they died of', () => {
    const sim = diedOut();
    expect(sim.population).toBe(0);
    const s = buildStory(sim);
    expect(s.extinct).toBe(true);
    expect(s.title).toMatch(/^The world that ended on day \d+$/);
    const end = s.events[s.events.length - 1];
    expect(end.text).toMatch(/Nobody was left\./);
    const lastDeath = Math.max(...sim.state.lineage.map((x) => x.deathTick));
    expect(end.tick).toBe(lastDeath);
    const last = sim.state.lineage.filter((x) => x.deathTick === lastDeath);
    if (last.length === 1) expect(s.headline).toContain(last[0].name);
    const by = Object.fromEntries(DEATH_CAUSES.map((c) => [c, sim.state.lineage.filter((x) => x.deathCause === c).length]));
    if (by.starvation > sim.state.stats.totals.deaths / 2) expect(end.text).toMatch(/most had starved\.$/);
    expect(s.changed).toBeNull(); // nobody is left who could have changed
    expect(s.tribes.every((t) => !t.living)).toBe(true);
  });

  it('a one-day world tells of its first day and claims no more', () => {
    const s = buildStory(oneDay());
    expect(s.title).toBe('The first day');
    expect(s.events.some((e) => /^The first child of this world was born/.test(e.text))).toBe(true);
    const fresh = buildStory(start('eden', 1));
    checkWords(fresh);
    expect(fresh.title).toBe('Before the first day');
    expect(fresh.changed).toBeNull();
  });

  it('what you did, and what came of it', () => {
    const sim = touched();
    const s = buildStory(sim);
    const you = s.you.join(' ');
    const removed = sim.state.lineage.filter((x) => x.deathCause === 'removed').length;
    expect(removed).toBeGreaterThan(0);
    expect(you).toContain(`You removed ${removed} creature`);
    const killed = sim.state.lineage.find((x) => x.deathCause === 'smitten')!;
    expect(you).toMatch(new RegExp(`you killed ${killed.name}, who was `));
    const meteor = sim.state.events.find((e) => /^You dropped a meteor/.test(e.message))!;
    const dead = Number(/(\d+) killed/.exec(meteor.message)![1]);
    expect(you).toMatch(dead ? new RegExp(`you dropped a meteor on the [a-z -]+\\. It killed ${dead} creature`) : /It killed nobody|It hurt nobody/);
    expect(you).toMatch(/They founded the Boatmurdered, who (?:have (?:\d+ members|one member) today|were gone by day \d+)\./);
    // a setting that was dragged is one change, from its value at the start to the last one
    if (/plant regrowth/.test(you)) expect(you).toMatch(/changed plant regrowth from 1 to 0\.5\./);
    expect(s.you.length).toBeLessThanOrEqual(6);
    expect(s.startedWith).toMatch(/random disasters off/);
    expect(linkNote(s, null)).toMatch(/without its settings from the start .*and what you did\.$/);
    expect(linkNote(s, { url: 'x', changes: 3, short: null })).toMatch(/brings its settings from the start and your 3 changes, each at the same moment\.$/);
    expect(buildStory(short('eden')).you).toEqual(['You changed nothing. All of this happened by itself.']);
  });

  it('events are chosen by weight: a disaster that killed many is told however many small things happened', () => {
    const sim = short('predators');
    const events = sim.state.events;
    const at = { x: 1400, y: 100 };
    const add = (e: Partial<SimEvent>) => events.push({ id: 9000 + events.length, tick: 300, category: 'tribe', severity: 'major', message: '', ...e } as SimEvent);
    const n = events.length;
    for (let i = 0; i < 60; i++) add({ message: `The Tribe${i} have grown to 100 members.` });
    add({ category: 'disaster', message: 'Meteor strike in the north-east (radius 90 units): 90 killed, 3 injured.', ...at });
    add({ category: 'record', severity: 'good', message: 'Something nobody has written a rule for: 12 creatures crossed the river.' });
    const s = buildStory(sim);
    events.length = n;
    expect(s.events.map((e) => e.text)).toContain('A meteor struck the north-east. It killed 90 creatures and injured 3.');
    expect(s.title).toBe('The day the meteor fell');
    expect(s.events.filter((e) => /have grown|had grown/.test(e.text)).length).toBeLessThanOrEqual(1);
  });

  it('copes with log entries it has never seen and with empty worlds', () => {
    const sim = short('eden');
    const events = sim.state.events;
    const n = events.length;
    const odd = ['', '   ', '((', 'Day 3: the rain fails in the harbour (radius 30 units)', 'Famine is near', 'A <b>bold</b> claim: 5 creatures starved', 'War: the X and the Y are now at war.', 'Peace: the P and the Q have ended their war.', 'The epidemic is over. No one died; at its peak 3 were infected.', 'Extinction: the last creature has died.'];
    odd.forEach((message, i) => events.push({ id: 9500 + i, tick: 400 + i, category: (['tribe', 'environment', 'disease', 'conflict', 'population'] as const)[i % 5], severity: 'major', message }));
    checkWords(buildStory(sim));
    events.length = n;
    const none = start('eden', 1);
    none.state.agents.length = 0;
    none.reindex();
    none.state.lineage.length = 0;
    none.state.tribes.length = 0;
    none.state.events.length = 0;
    checkWords(buildStory(none));
  });

  it('says so when the log no longer reaches back to the start', () => {
    const sim = short('collapse');
    const events = sim.state.events;
    const kept = events.splice(0, 4);
    const s = buildStory(sim);
    events.unshift(...kept);
    expect(s.eventsNote).toMatch(/^The world remembers its latest 400 events, back to day \d+\./);
    expect(buildStory(sim).eventsNote).toBeNull();
  });
});

describe('choosing and wording', () => {
  const beat = (tick: number, weight: number, group = `g${tick}`): Beat => ({ tick, weight, group, text: `T${tick}.` });

  it('keeps the weightiest, fills up to six, and never tells trifles', () => {
    const many = Array.from({ length: 30 }, (_, i) => beat(i, i * 3));
    expect(chooseBeats(many).map((b) => b.tick)).toEqual([20, 21, 22, 23, 24, 25, 26, 27, 28, 29]);
    expect(chooseBeats([beat(5, 90), beat(1, 9), beat(2, 10), beat(3, 7)]).map((b) => b.tick)).toEqual([1, 2, 5]);
    expect(chooseBeats([1, 2, 3, 4].map((t) => beat(t, 50, 'war'))).length).toBe(2);
  });

  it('the peak is not told twice', () => {
    const a: Beat = { ...beat(1, 50, 'peak'), text: 'Peak.' };
    const b: Beat = { ...beat(2, 60, 'fall'), text: 'Long.', afterPeak: 'Short.' };
    expect(chooseBeats([a, b]).map((x) => x.text)).toEqual(['Peak.', 'Short.']);
    expect(chooseBeats([b]).map((x) => x.text)).toEqual(['Long.']);
  });

  it('small helpers', () => {
    expect(listOf(['a', 'b', 'c'])).toBe('a, b and c');
    expect(deepestFall([10, 50, 20, 60, 45].map((population, tick) => ({ tick, population })))).toEqual({ from: { tick: 1, population: 50 }, to: { tick: 2, population: 20 } });
    expect(deepestFall([{ tick: 0, population: 5 }])).toBeNull();
    const r = readWorld(short('eden'));
    expect(worldBeats(short('eden'), r).length).toBeGreaterThan(2);
  });
});
