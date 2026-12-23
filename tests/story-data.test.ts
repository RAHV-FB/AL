import { describe, expect, it } from 'vitest';
import { getScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { DEATH_CAUSES, type SimConfig, type SimEvent } from '../src/sim/types';
import { buildStory, headlineNow, linkNote, storyText, type WorldStory } from '../src/ui/story-data';
import { chooseBeats, disasterBeats, epidemicBeats, EVENTS_MAX, worldBeats, type Beat } from '../src/ui/story-events';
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
    expect(you).toMatch(dead ? new RegExp(`you dropped a meteor in the [a-z -]+\\. It killed ${dead} creature`) : /It killed nobody|It hurt nobody/);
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

describe('disasters and plagues, from what the log says of them', () => {
  /** What is told of a world whose log holds these entries besides its own. */
  const told = (list: [number, SimEvent['category'], string][], over: Partial<Simulation['state']> = {}): string[] => {
    const sim = short('predators');
    const { events } = sim.state;
    const n = events.length;
    const old = Object.fromEntries(Object.keys(over).map((k) => [k, sim.state[k as keyof typeof over]]));
    Object.assign(sim.state, over);
    list.forEach(([tick, category, message], i) => events.push({ id: 9900 + i, tick, category, severity: 'major', message, x: 60 + (/west/.test(message) ? 0 : 1500), y: 500 }));
    const s = buildStory(sim);
    checkWords(s);
    const r = readWorld(sim);
    const out = [...epidemicBeats(r), ...disasterBeats(r)].sort((a, b) => a.tick - b.tick).map((b) => b.text);
    events.length = n;
    Object.assign(sim.state, old);
    return out;
  };

  it('joins a start with its end, and counts every death once', () => {
    expect(told([
      [100, 'disaster', 'Day 2: the rain fails in the west (40 tiles wide). Drought: plant regrowth is down 77%.'],
      [120, 'disaster', 'A severe cold snap begins in the east (20 tiles wide). Temperatures drop by 16°C.'],
      [200, 'disaster', 'The cold snap in the east is over. Temperatures rise again. The 7 creatures that starved in the area while it lasted are counted with the drought.'],
      [300, 'disaster', 'The drought in the west is over. Plant regrowth is back to normal. 12 creatures starved in the area while it lasted, besides 3 counted with the cold snap.'],
    ])).toEqual(['A drought came over the west. 12 creatures starved there before it ended on day 4, besides 3 counted with the cold snap.', 'A severe cold snap came over the east. It came on top of the drought and ended on day 3.']);
  });

  it('tells what the user started, and who got through it', () => {
    expect(told([
      [100, 'disaster', 'You started a mild drought in the west (20 tiles wide, for 2 days). Plant regrowth is down 40%.'],
      [300, 'disaster', 'Your drought in the west is over. Plant regrowth is back to normal. Everyone got through it, and 40 of the 120 creatures there moved away.'],
      [310, 'disaster', 'You dropped a meteor in the east (20 tiles wide): 0 killed, 3 injured.'],
    ])).toEqual(['You started a mild drought in the west. It ended on day 4, and nobody there starved.', 'You dropped a meteor in the east. It killed nobody, but it injured 3.']);
  });

  it('a plague is one story from its outbreak to the last of the sick', () => {
    expect(told([
      [100, 'disease', 'You started a plague in the west (20 tiles wide, for 1 day): 12 infected (virulence 0.50).'],
      [130, 'disease', 'Epidemic spreading: 40 infected.'],
      [200, 'disease', 'Your plague area in the west is no longer contagious, but 12 creatures are still ill and can pass it on.'],
      [290, 'disease', 'Your plague in the west is over. There were 84 cases: 64 recovered and 20 died. At the worst moment 40 were ill.'],
      [300, 'disease', 'Plague outbreak in the east (20 tiles wide): 5 infected (virulence 0.50).'],
      [350, 'disease', 'The epidemic that broke out in the east is over. There were 6 cases: all recovered. At the worst moment 5 were ill.'],
      [360, 'disease', 'A plague outbreak in the east (20 tiles wide) infects no one.'],
    ])).toEqual(['You started a plague in the west. 84 creatures fell ill, up to 40 at the same time, and 20 died of it before it was over on day 4.', 'A plague broke out in the east. 6 creatures fell ill, up to 5 at the same time, but nobody died of it.']);
    // two at once
    expect(told([
      [100, 'disease', 'You started a plague in the west (20 tiles wide, for 1 day): 12 infected (virulence 0.50).'],
      [120, 'disease', 'You started a plague in the east (20 tiles wide, for 1 day): 9 infected (virulence 0.50).'],
      [290, 'disease', 'The epidemic is over. There were 84 cases: 64 recovered and 20 died. At the worst moment 40 were ill.'],
    ])).toEqual(['You started two plagues in the west and the east. 84 creatures fell ill, up to 40 at the same time, and 20 died of them before they were over on day 4.']);
    // an entry of an older version, and one that is still going on
    expect(told([[290, 'disease', 'The epidemic is over. 9 died; at its peak 31 were infected.']])).toEqual(['A disease spread. At its worst 31 creatures were ill at once. 9 died before it was over on day 4.']);
    expect(told([[300, 'disease', 'Plague outbreak in the west (20 tiles wide): 5 infected (virulence 0.50).']], { epidemic: { fresh: false, active: false, pandemic: false, deaths: 1, peak: 7, cases: 9, recovered: 2, outbreak: { n: 1, user: false, x: 60, y: 500, radius: 80 } } })).toEqual(['A plague broke out in the west. It is not over yet: so far 9 creatures have fallen ill, and 1 has died of it.']);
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

  it('has a headline for a picture of this moment: the latest news, own deeds as "I", or how many live here', () => {
    const calm = Simulation.create({ scenario: getScenario('eden'), seed: 1 });
    expect(headlineNow(calm)).toMatch(new RegExp(`^${calm.population} creatures live `));
    const hit = Simulation.create({ scenario: getScenario('two-civs'), seed: 7, config: { disasterRate: 0 } });
    hit.run(60);
    const home = hit.state.tribes[0];
    hit.enqueue({ kind: 'disaster', disaster: 'meteor', x: home.homeX, y: home.homeY, radius: 140, intensity: 1, duration: 1 });
    hit.run(3);
    expect(headlineNow(hit)).toMatch(/^I dropped a meteor in the .+\. It killed \d+ creatures?/);
    hit.enqueue({ kind: 'remove', x: 800, y: 500, radius: 2000 });
    hit.run(40);
    expect(hit.population).toBe(0);
    expect(headlineNow(hit)).toMatch(/^I removed the last \d+ creatures/);
  });

  it('tells a goal the run was played for, as open, reached or missed', () => {
    const sim = Simulation.create({ scenario: getScenario('fittest'), seed: 42 });
    sim.state.goal = { id: 'winter', first: sim.state.nextAgentId };
    sim.run(30);
    expect(buildStory(sim).you).toEqual(['Your goal was to bring them through the first winter. It is not decided yet.', expect.stringMatching(/^You changed nothing\b/)]);
    expect(linkNote(buildStory(sim), null)).toBe('This address starts the same world again from its first day.');
    sim.state.goal.end = { won: true, tick: 30, why: 'Spring has come and 90 creatures are alive. It took 85.' };
    expect(buildStory(sim).you[0]).toBe('Your goal was to bring them through the first winter. You reached it on day 1. Spring has come and 90 creatures are alive. It took 85.');
  });
});
