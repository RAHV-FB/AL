import { describe, expect, it } from 'vitest';
import { simFromClone } from '../src/sim/persistence';
import { getScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { DEATH_CAUSES, TERRAIN, type SimConfig, type SimEvent, type Tribe } from '../src/sim/types';
import { find, worldRecords } from '../src/ui/find';
import { markSent } from '../src/ui/sender';
import { buildStory, headlineNow, linkNote, storyLine, storyText, type WorldStory } from '../src/ui/story-data';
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
const sentences = (s: WorldStory): string[] => [s.headline, ...s.events.map((e) => e.text), ...(s.eventsNote ? [s.eventsNote] : []), ...s.tribes.map((t) => t.text), ...(s.tribesNote ? [s.tribesNote] : []), ...s.people.map((p) => p.text), ...(s.changed ? [s.changed] : []), ...s.sender, ...s.you, `The same world from its first day${linkNote(s, null)}.`];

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
    // six lines at most, and a word on what is left out
    expect(s.you.length).toBeLessThanOrEqual(7);
    if (s.you.length === 7) expect(s.you[6]).toBe('You did more than this. Only what mattered most is listed.');
    expect(s.startedWith).toMatch(/random disasters off/);
    expect(linkNote(s, null)).toBe(', without its settings and what you did');
    expect(linkNote(s, { url: 'x', changes: 3, short: null })).toBe(', with its settings and your 3 changes');
    expect(linkNote(s, { url: 'x', changes: 1, short: null })).toBe(', with its settings and your change');
    expect(buildStory(short('eden')).you).toEqual(['You changed nothing. All of this happened by itself.']);
  });

  it('a world that came as a link: the story says what the sender did, what the reader did, or both', () => {
    /** The same world, of which the first `n` changes came with a link. */
    const from = (n: number): Simulation => {
      const sim = simFromClone(touched().state);
      if (n) markSent(sim, sim.state.interventionLog.slice(0, n));
      return sim;
    };
    const log = touched().state.interventionLog;
    const mine = buildStory(from(0));
    expect(mine).toEqual(buildStory(touched()));
    expect(mine.sender).toEqual([]);
    expect(storyText(mine)).not.toMatch(/sender/i);
    expect(linkNote(mine, null)).toMatch(/without .*what you did$/);

    // only the sender did something: the same, and nothing of it is the reader's
    const theirs = buildStory(from(log.length));
    checkWords(theirs);
    expect(theirs.you).toEqual([]);
    expect(theirs.sender).toEqual(mine.you.map((t) => t.replace(/^You\b/, 'The sender').replace(/\byou\b/g, 'the sender')));
    expect(theirs.events.some((e) => /^The sender dropped a meteor in /.test(e.text))).toBe(true);
    expect(sentences(theirs).join(' ')).not.toMatch(/\byour?\b/i);
    expect(storyText(theirs)).toContain('What the sender did\n');
    expect(storyText(theirs)).toContain('This world came as a link. The sender is whoever made it. You have not changed anything in it.');
    expect(storyText(theirs)).not.toContain('What you did');
    expect(linkNote(theirs, null)).toMatch(/without .*what the sender did$/);
    expect(linkNote(theirs, { url: 'x', changes: 7, short: null })).toMatch(/with .*the sender's 7 changes$/);

    // both: each has a part, and what the statistics count together is told apart
    const spawn = log.findIndex((r) => r.intervention.kind === 'spawn');
    const both = buildStory(from(spawn - 1)); // (the last change of the setting is the reader's)
    checkWords(both);
    const [sent, own] = [both.sender.join(' '), both.you.join(' ')];
    expect(sent).toMatch(/the sender dropped a meteor/);
    expect(sent).toMatch(/the sender killed \S+, who was/);
    expect(sent).toMatch(/the sender changed plant regrowth from [\d.]+ to 0\.3\./);
    expect(own).toMatch(/you changed plant regrowth from 0\.3 to 0\.5\./);
    expect(own).toMatch(/You added 14 creatures/);
    expect(own).toMatch(/You removed \d+ creatures/);
    expect(sent).toMatch(/the sender fed \S+, who lived for another [\d.]+ days and was removed by you on day 5/);
    expect(sent.replace(/removed by you/, '')).not.toMatch(/\byou\b|added|removed/i);
    expect(own).not.toMatch(/sender|meteor/i);
    expect(storyText(both)).toMatch(/What the sender did\n[^]*The sender is whoever made it\.\n\nWhat you did\n/);
    expect(linkNote(both, { url: 'x', changes: 7, short: null })).toMatch(/with .*the 7 changes made in it$/);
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
    ])).toEqual(['A drought came over the west. 12 creatures starved there before it ended on day 4, besides 3 in the cold snap.', 'A severe cold snap came over the east. It came on top of the drought and ended on day 3.']);
  });

  it('an end whose beginning the log has forgotten is told in the past, and only when it cost lives', () => {
    expect(told([
      [100, 'disaster', 'The drought in the west is over. Plant regrowth is back to normal. 58 creatures starved in the area while it lasted.'],
      [200, 'disaster', 'Your cold snap in the east is over. Temperatures rise again. 1 creature starved there, and 2 of the 10 creatures there moved away.'],
      [300, 'disaster', 'The blight in the west is over. The soil can recover now. No one starved in the area while it lasted.'],
    ])).toEqual(['A drought in the west ended. 58 creatures had starved there while it lasted.', 'The cold snap you started in the east ended. 1 creature had starved there while it lasted.']);
  });

  it('tells what the user started, and who got through it', () => {
    expect(told([
      [100, 'disaster', 'You started a mild drought in the west (20 tiles wide, for 2 days). Plant regrowth is down 40%.'],
      [300, 'disaster', 'Your drought in the west is over. Plant regrowth is back to normal. Everyone got through it, and 40 of the 120 creatures there moved away.'],
      [310, 'disaster', 'You dropped a meteor in the east (20 tiles wide): 0 killed, 3 injured.'],
    ])).toEqual(['You started a mild drought in the west. It ended on day 4, and nobody there starved.', 'You dropped a meteor in the east. It killed nobody, but it injured 3.']);
  });

  it('abundance has its own name beside what it did', () => {
    expect(told([
      [100, 'disaster', 'You started an abundance in the west (20 tiles wide, for 1 day). The land fills with food and plants regrow faster.'],
      [200, 'disaster', 'Day 2: abundance in the eastern valleys (40 tiles wide). The land fills with food and plants regrow faster.'],
    ])).toEqual(['You started an abundance in the west: food grew in plenty.', 'Abundance came to the east: food grew in plenty.']);
  });

  it('a plague is one story from its outbreak to the last of the sick', () => {
    expect(told([
      [100, 'disease', 'You started a plague in the west (20 tiles wide, for 1 day): 12 infected (virulence 0.50).'],
      [130, 'disease', 'The plague spreads: 40 infected.'],
      [200, 'disease', 'Your plague area in the west is no longer contagious, but 12 creatures are still ill and can pass it on.'],
      [290, 'disease', 'Your plague in the west is over. There were 84 cases: 64 recovered and 20 died. At the worst moment 40 were ill.'],
      [300, 'disease', 'A plague breaks out in the east (20 tiles wide): 5 infected.'],
      [350, 'disease', 'The plague that broke out in the east is over. There were 6 cases: all recovered. At the worst moment 5 were ill.'],
      [360, 'disease', 'A plague in the east (20 tiles wide) infects no one.'],
    ])).toEqual(['You started a plague in the west. 84 creatures fell ill, up to 40 at the same time, and 20 died of it before it was over on day 4.', 'A plague broke out in the east. 6 creatures fell ill, up to 5 at the same time, but nobody died of it.']);
    // two at once
    expect(told([
      [100, 'disease', 'You started a plague in the west (20 tiles wide, for 1 day): 12 infected (virulence 0.50).'],
      [120, 'disease', 'You started a plague in the east (20 tiles wide, for 1 day): 9 infected (virulence 0.50).'],
      [290, 'disease', 'The epidemic is over. There were 84 cases: 64 recovered and 20 died. At the worst moment 40 were ill.'],
    ])).toEqual(['You started two plagues in the west and the east. 84 creatures fell ill, up to 40 at the same time, and 20 died of them before they were over on day 4.']);
    // the entries of an older version, and one that is still going on
    expect(told([
      [300, 'disease', 'Plague outbreak in the east (20 tiles wide): 5 infected (virulence 0.50).'],
      [320, 'disease', 'Epidemic spreading: 11 infected.'],
      [350, 'disease', 'The epidemic that broke out in the east is over. There were 16 cases: all recovered. At the worst moment 11 were ill.'],
      [360, 'disease', 'A plague outbreak in the west (20 tiles wide) infects no one.'],
    ])).toEqual(['A plague broke out in the east. 16 creatures fell ill, up to 11 at the same time, but nobody died of it.']);
    expect(told([[290, 'disease', 'The epidemic is over. 9 died; at its peak 31 were infected.']])).toEqual(['A plague spread. At its worst 31 creatures were ill at once. 9 died before it was over on day 4.']);
    expect(told([[300, 'disease', 'Plague outbreak in the west (20 tiles wide): 5 infected (virulence 0.50).']], { epidemic: { fresh: false, active: false, pandemic: false, deaths: 1, peak: 7, cases: 9, recovered: 2, outbreak: { n: 1, user: false, x: 60, y: 500, radius: 80 } } })).toEqual(['A plague broke out in the west. It is not over yet: so far 9 creatures have fallen ill, and 1 has died of it.']);
  });
});

describe('no sentence claims what did not happen', () => {
  /** Look at a world with these entries added to its log, and leave it as it was. */
  const withLog = <T>(sim: Simulation, list: (Partial<SimEvent> & Pick<SimEvent, 'tick' | 'category' | 'message'>)[], look: () => T): T => {
    const { events, interventionLog } = sim.state;
    const [e, i] = [events.length, interventionLog.length];
    list.forEach((x, k) => events.push({ id: 9900 + k, severity: 'info', ...x }));
    const out = look();
    [events.length, interventionLog.length] = [e, i];
    return out;
  };
  const texts = (sim: Simulation): string[] => worldBeats(sim).map((b) => b.text);
  /** A tribe that is not there otherwise, for as long as `look` takes. */
  const withTribe = <T>(sim: Simulation, over: Partial<Tribe>, look: () => T): T => {
    const t: Tribe = { ...sim.state.tribes[0], id: 99, extinctTick: -1, ...over };
    sim.state.tribes.push(t);
    sim.tribeById.set(t.id, t);
    const out = look();
    sim.state.tribes.pop();
    sim.tribeById.delete(t.id);
    return out;
  };

  it('added creatures founded a tribe only when the log says so', () => {
    const sim = short('predators');
    const you = (message: string): string =>
      withLog(sim, [{ tick: 300, category: 'intervention', message, tribeId: 99 }], () => {
        sim.state.interventionLog.push({ tick: 300, intervention: { kind: 'spawn', x: 1, y: 1, count: 5, radius: 9 } });
        return withTribe(sim, { name: 'Foundlings', foundedTick: 200 }, () => buildStory(sim).you.join(' '));
      });
    expect(you('Added 5 creatures to the Foundlings (3 found no room).')).toBe('You added 5 creatures on day 4.');
    expect(you('Added 5 creatures, founding the Foundlings.')).toMatch(/^You added 5 creatures on day 4\. They founded the Foundlings, who have /);
  });

  it('creatures that painted land left nowhere to go were not killed by hand', () => {
    const sim = start('two-civs', 7, { disasterRate: 0, maxAgents: 120 });
    sim.run(30);
    sim.enqueue({ kind: 'killAgent', id: sim.state.agents[3].id });
    sim.run(1);
    const name = sim.state.lineage.find((x) => x.deathCause === 'smitten')!.name;
    // walls everywhere but in two places; five creatures stand in the one that is painted over
    const w = sim.state.world;
    w.terrain.fill(TERRAIN.Wall);
    for (const [cx, cy] of [[25, 25], [100, 62]]) for (let y = cy - 3; y <= cy + 3; y++) for (let x = cx - 3; x <= cx + 3; x++) w.terrain[y * w.width + x] = TERRAIN.Grass;
    sim.state.agents.forEach((a, i) => Object.assign(a, i < 5 ? { x: 804, y: 500 } : { x: 204, y: 204 }));
    sim.enqueue({ kind: 'paintTerrain', x: 804, y: 500, radius: 60, terrain: TERRAIN.Wall });
    sim.run(1);
    const trapped = sim.state.lineage.filter((x) => x.deathCause === 'smitten').length - 1;
    expect(trapped).toBe(5);
    const you = buildStory(sim).you.join(' ');
    expect(you).toContain(`On day 1 you killed ${name}, who was `);
    expect(you).toMatch(new RegExp(`You (?:built a wall|turned land into [a-z ]+) on day 1, and ${trapped} creatures died because of it\\.`));
    expect(you).not.toMatch(/by hand/);
  });

  it('a summary of the day is no event, and an arrival is told once', () => {
    const sim = short('predators');
    const told = withLog(sim, [
      { tick: 300, category: 'population', message: 'The past day: 12 born, 5 added, 3 died (2 of hunger, 1 of old age). Population 200.' },
      { tick: 310, category: 'population', message: 'The past 2 days: 12 born, 9 removed by you. Population 203.' },
      { tick: 320, category: 'environment', severity: 'major', tribeId: 99, message: 'Day 4: a second pack of ten raiders appears in the south-west. They are the Second Pack.' },
    ], () => withTribe(sim, { name: 'The Second Pack', foundedTick: 320 }, () => texts(sim)));
    expect(told.filter((t) => / born, |removed by you/.test(t))).toEqual([]);
    expect(told.filter((t) => /Second Pack/.test(t))).toEqual(['A second pack of ten raiders appeared in the south-west: the Second Pack.']);
  });

  it('a first killing inside one tribe is not one between two tribes', () => {
    const say = (message: string): string => withLog(short('eden'), [{ tick: 300, category: 'conflict', message }], () => texts(short('eden')).find((t) => /Seix/.test(t))!);
    expect(say('First blood: Seix of the Fokclan killed Ulm of the Fokclan.')).toBe('Seix of the Fokclan killed Ulm of the same tribe. It was the first killing in this world.');
    expect(say('First blood: Seix of the Fokclan killed Ulm of the Rourari.')).toBe('Seix of the Fokclan killed Ulm of the Rourari. It was the first killing between the two tribes.');
  });

  it('a tribe that shrank is still among the tribes, before small ones that came later', () => {
    const sim = Simulation.create({ scenario: getScenario('two-civs'), seed: 1 });
    const [a, b] = sim.state.tribes;
    for (let id = 3; id <= 12; id++) {
      const t: Tribe = { ...b, id, name: `T${id}`, peakMembers: 5 };
      sim.state.tribes.push(t);
      sim.tribeById.set(id, t);
    }
    sim.state.nextTribeId = 13;
    sim.state.agents.forEach((x, i) => (x.tribeId = i < 2 ? a.id : 3 + (i % 10)));
    const s = buildStory(sim);
    expect(s.tribes).toHaveLength(8);
    expect(s.tribes.map((t) => t.id)).toContain(a.id);
    expect(s.tribesNote).toMatch(/^[A-Z][a-z]+ more tribes are not listed\./);
  });

  it('the headline of a picture counts only members among the tribes', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 1 });
    const n = sim.population;
    expect(headlineNow(sim)).toBe(`${n} creatures live in three tribes.`);
    sim.state.agents.forEach((a, i) => i % 2 && (a.tribeId = -1));
    expect(headlineNow(sim)).toBe(`${n} creatures live here, ${Math.ceil(n / 2)} of them in three tribes.`);
    for (const a of sim.state.agents) a.tribeId = -1;
    expect(headlineNow(sim)).toBe(`${n} creatures live here.`);
  });
});

describe('names, records and the user\'s own part', () => {
  const link = (line: ReturnType<typeof storyLine>) => line.filter((p) => p.agent !== undefined || p.tribe !== undefined);

  it('every name opens the creature or tribe that is meant', () => {
    for (const sim of [short('eden'), touched(), sixtyDays()]) {
      const s = buildStory(sim);
      for (const p of s.people) {
        const [who] = link(storyLine(sim, p.name, [p.id]));
        expect([who.agent, who.text]).toEqual([p.id, sim.lineageById.get(p.id)!.name]);
      }
      // the first child and its parents, by the ids of the log and not by a name that others may have, too
      const first = s.events.find((e) => /^The first child/.test(e.text));
      if (first && / to .+ and /.test(first.text)) {
        const ev = sim.state.events.find((e) => e.tick === first.tick && /^First birth/.test(e.message))!;
        expect(link(storyLine(sim, first.text, [], first.tick)).map((p) => p.agent)).toEqual([ev.agentId, ...sim.lineageById.get(ev.agentId!)!.parents]);
      }
      for (const t of s.tribes) for (const p of link(storyLine(sim, t.text))) if (p.tribe !== undefined) expect(sim.getTribe(p.tribe)!.name.replace(/^the /i, '')).toBe(p.text);
    }
    const sim = touched();
    const healed = sim.state.interventionLog.find((x) => x.intervention.kind === 'boostAgent')!.intervention as { id: number };
    const line = buildStory(sim).you.find((t) => t.includes(` ${sim.lineageById.get(healed.id)!.name}`))!;
    expect(link(storyLine(sim, line)).map((p) => p.agent)).toContain(healed.id);
  });

  it('names the same creatures as the records of this world and the list of creatures', () => {
    for (const sim of [short('eden'), short('plague-island'), sixtyDays()]) {
      const records = worldRecords(sim);
      for (const [title, kind, sort] of [[/oldest/i, 'life', 'age'], [/most children/i, 'children', 'children']] as const) {
        const told = buildStory(sim).people.find((p) => title.test(p.title));
        const record = records.find((x) => x.kind === kind)!;
        if (!told) continue;
        expect(told.id).toBe(record.id);
        expect(find(sim, { text: '', tribe: null, who: 'all', sort, of: null })[0].id).toBe(record.id);
        if (kind === 'children' && record.others) expect(told.text).toMatch(/ others? had as many\./);
      }
    }
  });

  it("the user's own tribe is always listed, and marked", () => {
    const sim = short('plague-island');
    const own = [...sim.state.tribes].sort((a, b) => a.peakMembers - b.peakMembers)[0];
    sim.state.myTribe = own.id;
    const { tribes } = buildStory(sim);
    delete sim.state.myTribe;
    expect(tribes.filter((t) => t.mine).map((t) => t.id)).toEqual([own.id]);
    expect(tribes.find((t) => t.mine)!.text).toMatch(own.extinctTick === -1 ? /^Your tribe, (?:the largest|\d+\w\w in size) of \d+\. / : /^Your tribe\. /);
    expect(tribes.length).toBeLessThanOrEqual(8);
    expect(buildStory(sim).tribes.some((t) => t.mine)).toBe(false);
  });

  it('two meteors in one moment: the second finds those whom the first left alive, and the picture says who did it', () => {
    /** A meteor on each of the two camps at once. */
    const hit = (radius: number): { sim: Simulation; alive: number } => {
      const sim = start('two-civs', 7, { disasterRate: 0, dayLength: 120, maxAgents: 260 });
      sim.run(200);
      const alive = sim.population;
      for (const t of sim.state.tribes.slice(0, 2)) sim.enqueue({ kind: 'disaster', disaster: 'meteor', x: t.homeX, y: t.homeY, radius, intensity: 1, duration: 1 });
      sim.run(20);
      return { sim, alive };
    };
    const { sim, alive } = hit(110);
    const dead = (sim.state.disasters.filter((d) => d.kind === 'meteor').map((d) => d.killed ?? 0));
    expect(dead.every((n) => n > 5)).toBe(true);
    expect(sim.population).toBeGreaterThan(5);
    expect(headlineNow(sim)).toBe(`I dropped two meteors: ${dead[0] + dead[1]} killed.`);
    sim.run(130);
    const before = buildStory(sim).you.flatMap((t) => /There were (\d+) creatures just before/.exec(t)?.[1] ?? []).map(Number);
    expect(before).toHaveLength(2);
    expect(Math.abs(before[0] - alive)).toBeLessThan(6);
    expect(before[0] - before[1]).toBe(dead[0]);
    const end = hit(260);
    expect(end.sim.population).toBe(0);
    expect(headlineNow(end.sim)).toBe(`I dropped two meteors: ${end.alive} killed. Nobody is left.`);
  });

  it('the title follows the biggest thing: tribes gone in a day, and a world is full only when it is', () => {
    const sim = start('two-civs', 7, { disasterRate: 0, dayLength: 120, maxAgents: 260 });
    sim.run(200);
    for (const t of sim.state.tribes.slice(0, 2)) sim.enqueue({ kind: 'disaster', disaster: 'meteor', x: t.homeX, y: t.homeY, radius: 4000, intensity: 1, duration: 1 });
    sim.enqueue({ kind: 'spawn', x: 800, y: 500, count: 60, radius: 200, tribe: 'new', tribeName: 'Newcomers' });
    sim.run(60);
    const gone = sim.state.tribes.filter((t) => t.extinctTick !== -1).length;
    if (gone >= 2) expect(buildStory(sim).title).toMatch(/tribes gone in one day$/);
    const young = start('eden', 12345, { dayLength: 100 });
    young.run(130);
    const s = buildStory(young);
    expect(s.title).not.toBe('A world that filled up');
    expect(s.events.some((e) => /than ever before/.test(e.text))).toBe(false);
  });

  it('"you" becomes "I" on a picture, but not inside a tribe\'s name', () => {
    const sim = start('two-civs', 7, { disasterRate: 0, maxAgents: 260 });
    sim.run(3);
    sim.enqueue({ kind: 'spawn', x: 800, y: 500, count: 14, radius: 40, tribe: 'new', tribeName: 'You and Me' });
    sim.run(3);
    expect(headlineNow(sim)).toMatch(/^I added 14 creatures, and they founded the You and Me\.$/);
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
    expect(headlineNow(hit)).toMatch(/^I dropped a meteor: \d+ killed\.$/);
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
    expect(linkNote(buildStory(sim), null)).toBe('');
    sim.state.goal.end = { won: true, tick: 30, why: 'Spring has come and 90 creatures are alive. It took 85.' };
    expect(buildStory(sim).you[0]).toBe('Your goal was to bring them through the first winter. You reached it on day 1. Spring has come and 90 creatures are alive. It took 85.');
  });
});
