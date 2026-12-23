/**
 * Story beats: entries of the event log that tell what became of somebody or of a people (OWNER: story).
 *
 * Each is told once per occasion: a record when it is beaten, a people that has lost half its members or is down to
 * a few, the first time a people meets another one, the death of a founder, a famine when it begins and when it is
 * over. The bookkeeping (state.told) is saved, so a loaded run tells exactly what an unsaved one would. Nothing in
 * here changes what happens: it reads the world, draws no random number and writes only the log and that bookkeeping.
 */
import type { Simulation } from './simulation';
import { DAY_START } from './ecology';
import { cap, count, daysText, listText, numberWord, placeName } from './logtext';
import { theTribe } from './social';
import { tribeEnd } from './tribeBooks';
import { CAUSE_WORDS } from './words';
import { NONE, type Agent, type AgentId, type DeathCause, type EventCategory, type ToldState, type Tribe, type TribeId } from './types';

export const BEATS = {
  /** Records are told from these numbers up (children, kills, age in whole days: the first to die of old age reach 10). */
  minKids: 6,
  minKills: 3,
  minAge: 12,
  /** The death of a founder is told when it leaves so many living descendants; when it was killed in a fight or its
   *  tribe split from no other, also when that tribe has so many members … */
  founderLine: 20,
  founderTribe: 20,
  /** … and that of any creature when it leaves so many, and clearly more than the last one that was told. */
  minLine: 30,
  /** A people's fall is told when it has lost half of at least this many members, and clearly more than the world … */
  fallFrom: 30,
  /** … and when so few of a people of at least `fewFrom` are left. */
  few: 5,
  fewFrom: 15,
  /** Two peoples meet when both have at least this many members. */
  meetFrom: 5,
  /** Hungry: less than this part of the stomach is full. */
  hungry: 0.25,
  /** A famine begins when this part of all creatures is hungry and this part starved in about half a day … */
  famineHungry: 0.2,
  famineStarved: 0.05,
  famineMin: 6,
  /** … and is over when few are hungry and hardly anybody has starved for half a day. */
  overHungry: 0.06,
  overStarved: 0.004,
  /** A tribe is of weight in its world when it holds this part of all creatures (a tribe that ends: of the most there
   *  ever were, at its peak). Only then is its size news, its founding or its end major news. */
  weight: 0.1,
  endWeight: 0.05,
};

// ------------------------------------------------------------------ bookkeeping

/**
 * What the log has told so far. A new run starts with nothing told; a run loaded from a save made before this was
 * kept starts with everything told that is there already, so it never calls an old thing new.
 */
export function toldOf(sim: Simulation): ToldState {
  const s = sim.state;
  if (s.told) return s.told;
  const st: ToldState = { kids: 0, kills: 0, blood: false, age: BEATS.minAge - 1, line: 0, met: [], high: {}, starved: 0 };
  s.told = st;
  if (s.tick > 0) {
    for (const a of s.agents) {
      st.kills = Math.max(st.kills, a.stats.kills);
      st.age = Math.max(st.age, Math.floor(a.age / dayLength(sim)));
    }
    for (const l of s.lineage) {
      st.kids = Math.max(st.kids, l.offspring);
      if (l.deathCause === 'combat') st.blood = true;
    }
    st.line = s.agents.length;
    st.met = [...new Set(s.tribes.map((t) => rootOf(sim, t)))];
  } else st.hunger = st.ill = false;
  return st;
}

const dayLength = (sim: Simulation): number => Math.max(1, sim.config.dayLength || 600);

/** The day a tick fell on, as the clock counts them (from Day 1, changing at midnight). */
const dayOf = (sim: Simulation, tick: number): number => Math.floor(tick / dayLength(sim) + DAY_START) + 1;

/** The first tribe of the family of tribes that t belongs to (its own id when it split from none). */
export function rootOf(sim: Simulation, t: Tribe): TribeId {
  let id = t.id;
  let parent = t.parentTribeId;
  for (let k = 0; parent !== NONE && k < 64; k++) {
    id = parent;
    parent = sim.getTribe(parent)?.parentTribeId ?? NONE; // a tribe long gone is dropped from the list
  }
  return id;
}

/** True for tribes that were one people once. */
export function sameRoot(sim: Simulation, a: Tribe, b: Tribe): boolean {
  return rootOf(sim, a) === rootOf(sim, b);
}

const placeOf = (a: Agent): { x: number; y: number; agentId: AgentId; tribeId?: TribeId } => ({ x: a.x, y: a.y, agentId: a.id, ...(a.tribeId !== NONE ? { tribeId: a.tribeId } : {}) });

function named(sim: Simulation, a: Agent): string {
  const t = sim.getTribe(a.tribeId);
  return `${a.name}${t ? ` of ${theTribe(t)}` : ''}`;
}

// ------------------------------------------------------------------ the start

/** " with 220 creatures in two tribes: the Verdant Foragers (110) and the Crimson Raiders (110)": who begins a run. */
export function foundersText(sim: Simulation): string {
  const all = sim.population;
  if (!all) return '';
  const tribes = sim.state.tribes.filter((t) => t.members > 0);
  const loners = all - tribes.reduce((n, t) => n + t.members, 0);
  if (!tribes.length) return ` with ${count(all)}`;
  if (tribes.length === 1 && !loners) return ` with ${count(all)} in one tribe, ${theTribe(tribes[0])}`;
  const parts = tribes.map((t) => `${theTribe(t)} (${t.members})`);
  return ` with ${count(all)}${loners ? '' : ` in ${numberWord(tribes.length)} tribes`}: ${listText(loners ? [...parts, `${loners} without a tribe`] : parts)}`;
}

// ------------------------------------------------------------------ records

/**
 * The next number worth telling after a record of n: about a third more (3, 5, 7, 10, 14). Whoever gets there first is
 * the first to have so many, so "more than any other creature so far" is always true.
 */
function nextRecord(n: number, min: number): number {
  return Math.max(min, n + Math.max(2, Math.ceil(n / 3)));
}

/** A creature has had another child (genetics.ts). */
export function tellChildren(sim: Simulation, a: Agent): void {
  if (a.offspring < BEATS.minKids) return;
  const st = toldOf(sim);
  if (a.offspring < nextRecord(st.kids, BEATS.minKids)) return;
  st.kids = a.offspring;
  sim.log('record', 'good', `${named(sim, a)} has had ${a.offspring} children, more than any other creature so far.`, placeOf(a));
}

/** A creature has killed another one (social.ts). */
export function tellKills(sim: Simulation, a: Agent): void {
  const n = a.stats.kills;
  if (n < BEATS.minKills) return;
  const st = toldOf(sim);
  if (n < nextRecord(st.kills, BEATS.minKills)) return;
  st.kills = n;
  sim.log('conflict', n >= 10 ? 'major' : 'bad', `${named(sim, a)} has killed ${n} others, more than any other creature so far.`, placeOf(a));
}

// ------------------------------------------------------------------ deaths

/** Living descendants of a creature. A child is always registered after its parents, so one pass is enough. */
export function livingDescendants(sim: Simulation, id: AgentId): number {
  const line = new Set<AgentId>([id]);
  let n = 0;
  for (const l of sim.state.lineage) {
    if (l.id <= id || !(line.has(l.parents[0]) || line.has(l.parents[1]))) continue;
    line.add(l.id);
    if (l.deathTick === -1) n++;
  }
  return n;
}

/** The living tribe that a founded, if any. */
export function foundedBy(sim: Simulation, a: Agent): Tribe | undefined {
  return sim.state.tribes.find((t) => t.founderId === a.id && t.extinctTick === -1);
}

/** True when no other creature, alive or dead, has reached the age of a. */
function isOldest(sim: Simulation, a: Agent): boolean {
  for (const o of sim.state.agents) if (o !== a && o.age > a.age) return false;
  for (const l of sim.state.lineage) if (l.id !== a.id && l.deathTick !== -1 && l.deathTick - l.birthTick > a.age + 1) return false;
  return true;
}

interface FirstDeath {
  flag: 'hunger' | 'ill' | 'blood';
  category: EventCategory;
  head: string;
  how: string;
}
/** The first deaths of a world that are told: how, and where told keeps that they were. */
const FIRST_DEATHS: Partial<Record<DeathCause, FirstDeath>> = {
  starvation: { flag: 'hunger', category: 'population', head: 'First death from hunger', how: 'starved' },
  disease: { flag: 'ill', category: 'population', head: 'First death from disease', how: 'died of an infection' },
  combat: { flag: 'blood', category: 'conflict', head: 'First blood', how: 'died of wounds from a fight' }, // (a killing is told in social.ts)
};

/**
 * Set when a is the first creature of this world that starved, that died of a disease or of its wounds: that is told at
 * the very moment. Not of the last creature alive, whose end has an entry of its own.
 */
function firstDeath(sim: Simulation, st: ToldState, a: Agent): FirstDeath | undefined {
  const f = a.deathCause ? FIRST_DEATHS[a.deathCause] : undefined;
  if (!f || st[f.flag] !== false) return undefined;
  st[f.flag] = true;
  return sim.state.agents.some((o) => o.alive) ? f : undefined;
}

/**
 * Called once for every creature that died in this tick (not for those the user removed: that has its own entry).
 * One entry at most tells what was special about it: the first to die so, the founder of a living tribe, the oldest of
 * all, or one with a large living family.
 */
export function tellDeath(sim: Simulation, a: Agent): void {
  const st = toldOf(sim);
  if (a.deathCause === 'starvation') {
    st.starved++;
    if (st.famine) st.famine.starved++;
  }
  if (!a.deathCause) return;
  const first = firstDeath(sim, st, a);
  const dl = dayLength(sim);
  const days = Math.floor(a.age / dl);
  const oldest = days > st.age && isOldest(sim, a);
  const t = foundedBy(sim, a);
  if (!first && !oldest && !t && a.offspring < 3) return;
  const line = a.offspring > 0 ? livingDescendants(sim, a.id) : 0;
  const many = line >= BEATS.minLine && line >= 1.5 * st.line;
  const oneOfMany = st.famine !== undefined && a.deathCause === 'starvation'; // the famine has its own entries
  const founder = t !== undefined && !oneOfMany && (line >= BEATS.founderLine || (t.members >= BEATS.founderTribe && (t.parentTribeId === NONE || a.deathCause === 'combat')));
  if (!oldest && !many && !founder) {
    if (first) sim.log(first.category, first.flag === 'blood' ? 'bad' : 'info', `${first.head}: ${named(sim, a)} ${first.how} in the ${placeName(sim, a.x, a.y)}.`, placeOf(a));
    return;
  }
  if (oldest) st.age = days;
  if (many) st.line = line;
  if (toldKilled(sim, a.id)) return;
  const who = t ? `${a.name}, founder of ${theTribe(t)},` : named(sim, a);
  const age = days > 0 ? ` at ${a.deathCause === 'old_age' ? '' : 'the age of '}${daysText(days * dl, dl)}` : '';
  const killer = killerOf(sim, a);
  const how = killer ? `was killed by ${named(sim, killer)}` : CAUSE_WORDS[a.deathCause].one;
  let left = '';
  if (line >= BEATS.founderLine) left = ` ${line} living descendants.`;
  else if (t) left = ` The tribe has ${count(sim.state.agents.filter((o) => o.alive && o.tribeId === t.id).length, 'member')}.`; // (t.members still counts the dead of this moment)
  sim.log(t ? 'tribe' : 'record', 'info', `${first ? `${first.head}: ` : ''}${who} ${how}${age}${oldest ? ', older than any creature before' : ''}.${left}`, { ...placeOf(a), ...(t ? { tribeId: t.id } : {}), ...(killer ? { agents: [killer.id] } : {}) });
}

/** Who killed a in a fight in this tick (social.ts), if anybody did: some die later of their wounds. */
function killerOf(sim: Simulation, a: Agent): Agent | undefined {
  const last = a.history[a.history.length - 1];
  return a.deathCause === 'combat' && last?.tick === sim.state.tick && last.text.startsWith('Killed by ') ? sim.getAgent(a.lastAttackerId) : undefined;
}

/** True when an entry of this very moment says already that the creature was killed: it is the last one named there. */
export function toldKilled(sim: Simulation, id: AgentId): boolean {
  const evs = sim.state.events;
  for (let i = evs.length - 1; i >= 0 && evs[i].tick === sim.state.tick; i--) {
    const { agents, message } = evs[i];
    if (agents && agents[agents.length - 1] === id && / killed (?!by )/.test(message)) return true;
  }
  return false;
}

// ------------------------------------------------------------------ peoples

/** True when n members are a good part of all creatures alive. */
export function ofWeight(sim: Simulation, n: number): boolean {
  return n >= BEATS.weight * sim.population;
}

/** Since when the people of a tribe has been there. */
const originOf = (sim: Simulation, t: Tribe): number => sim.getTribe(rootOf(sim, t))?.foundedTick ?? 0;

/**
 * Two tribes live side by side at (x, y) (social.ts, territory). Told the first time either people meets another; not
 * of a people less than a day old, which came to be next to the others and has never lived apart from them.
 */
export function tellMeeting(sim: Simulation, a: Tribe, b: Tribe, x: number, y: number): void {
  if (Math.min(a.members, b.members) < BEATS.meetFrom || haveMet(sim, a, b)) return;
  if (sim.state.tick - Math.max(originOf(sim, a), originOf(sim, b)) < dayLength(sim)) return;
  if (b.id < a.id) [a, b] = [b, a]; // the older people first
  sim.log('tribe', 'info', `${cap(theTribe(a))} and ${theTribe(b)} meet for the first time, in the ${placeName(sim, x, y)}.`, { x, y, tribeId: a.id, tribes: [b.id] });
}

/** True when both peoples had met others before, or are one people. From now on they have (a killing or a war is a meeting, too). */
export function haveMet(sim: Simulation, a: Tribe, b: Tribe): boolean {
  const st = toldOf(sim);
  const ra = rootOf(sim, a);
  const rb = rootOf(sim, b);
  if (ra === rb) return true;
  const known = st.met.includes(ra) && st.met.includes(rb);
  for (const r of [ra, rb]) if (!st.met.includes(r)) st.met.push(r);
  // the peoples that are gone need not be remembered
  if (st.met.length > 100) st.met = [...new Set(sim.state.tribes.filter((t) => t.extinctTick === -1).map((t) => rootOf(sim, t)))].filter((r) => st.met.includes(r));
  return known;
}

/** " 81 have died since, 61 of them in fights.": what became of the members a tribe has lost since a tick. */
function lossText(sim: Simulation, t: Tribe, since: number, lost: number): string {
  const by = new Map<DeathCause, number>();
  let dead = 0;
  for (const l of sim.state.lineage) {
    if (l.tribeId !== t.id || !l.deathCause || l.deathTick <= since) continue;
    dead++;
    by.set(l.deathCause, (by.get(l.deathCause) ?? 0) + 1);
  }
  if (2 * dead < lost) return ' Most of the others left it alive.';
  const [cause, n] = [...by].sort((p, q) => q[1] - p[1])[0];
  return ` ${dead} have died since, ${n === dead ? 'all' : n} of them ${CAUSE_WORDS[cause].many}.`;
}

/** A tribe has lost half its members, or is down to a few. */
function tellFall(sim: Simulation, st: ToldState, t: Tribe): void {
  const n = t.members;
  const pop = sim.population;
  const tick = sim.state.tick;
  const high = st.high[t.id];
  if (!high || n > high[0]) {
    st.high[t.id] = [n, pop, tick];
    return;
  }
  const few = n <= BEATS.few && n > 0 && t.peakMembers >= BEATS.fewFrom && high[0] > 2 * BEATS.few;
  const half = 2 * n <= high[0] && high[0] >= BEATS.fallFrom;
  if (!few && !half) return;
  st.high[t.id] = [n, pop, tick];
  // in a famine everybody loses: its last entry adds up the tribes it ended
  if (st.famine || (!few && n * high[1] > 0.67 * high[0] * pop)) return;
  const text = few ? `Only ${n} of ${theTribe(t)} ${n === 1 ? 'is' : 'are'} left` : `${cap(theTribe(t))} are down to ${n} members`;
  sim.log('tribe', 'bad', `${text}, from ${high[0]} on day ${dayOf(sim, high[2])}.${lossText(sim, t, high[2], high[0] - n)}`, { x: t.homeX, y: t.homeY, tribeId: t.id });
}

/** A part of the tribe has split off (social.ts): that it is smaller now is no fall. */
export function markSplit(sim: Simulation, t: Tribe): void {
  toldOf(sim).high[t.id] = [t.members, sim.population, sim.state.tick];
}

/** "died of hunger", "were killed by you": what several creatures died of. */
const diedOf = (cause: DeathCause): string => `${cause === 'smitten' || cause === 'removed' ? 'were' : 'died'} ${CAUSE_WORDS[cause].many}`;

/** Tribes named in one entry about many that end together, the largest first; the others are counted. */
const MAX_NAMED = 8;

/** A tribe that has just come to an end, and the tribes it was at war with. */
export interface Ended {
  t: Tribe;
  enemies: Tribe[];
}

/**
 * Tribes that have come to an end at the same time (social.ts). Each has an entry of its own; several of which there
 * is nothing to say but that all their last members died of the same thing share one.
 */
export function tellEnds(sim: Simulation, gone: Ended[]): void {
  if (!gone.length) return;
  const st = toldOf(sim);
  const most = sim.state.stats.totals.peakPopulation;
  const all = gone.map((g) => ({ t: g.t, ...endText(sim, g) }));
  for (const e of all) {
    delete st.high[e.t.id];
    if (st.famine) st.famine.tribes++;
    let { text, tribes } = e;
    let t = e.t;
    const same = e.cause ? all.filter((o) => o.cause === e.cause) : [];
    if (e.cause && same.length > 1) {
      if (same[0] !== e) continue; // told with the first of them
      const list = same.map((o) => o.t).sort((p, q) => q.peakMembers - p.peakMembers);
      const largest = list.slice(0, list.length > MAX_NAMED + 1 ? MAX_NAMED : list.length);
      t = list[0];
      tribes = largest.slice(1).map((o) => o.id);
      const names = largest.map((o, i) => `${theTribe(o)} (${o.peakMembers}${i ? '' : ' members at their peak'})`);
      if (largest.length < list.length) names.push(`${list.length - largest.length} others`);
      text = `${cap(numberWord(list.length))} tribes have died out, all ${CAUSE_WORDS[e.cause].many}: ${listText(names)}.`;
    }
    const major = t.peakMembers >= Math.max(10, BEATS.endWeight * most);
    sim.log('tribe', major ? 'major' : 'bad', text, { x: t.homeX, y: t.homeY, tribeId: t.id, ...(tribes.length ? { tribes } : {}) });
  }
}

/** " Your meteor killed 75 of them at once.": when one blow took (at least `last` of) a tribe, not only the last ones its books remember. */
function blowOf(sim: Simulation, t: Tribe, last: number): { n: number; text: string } | null {
  let tick = -1;
  let n = 0;
  for (const l of sim.state.lineage) {
    if (l.tribeId !== t.id || l.deathCause !== 'disaster' || l.deathTick < tick) continue;
    if (l.deathTick > tick) n = 0;
    tick = l.deathTick;
    n++;
  }
  if (n < Math.max(2, last)) return null;
  const d = sim.state.disasters.find((o) => o.kind === 'meteor' && o.startTick === tick);
  return { n, text: ` ${d ? (d.origin === 'user' ? 'Your meteor' : 'A meteor') : 'A disaster'} killed ${n} of them at once.` };
}

/**
 * How the last members of a tribe were lost, who killed them, how large it had been, and that its wars are over.
 * "Died out" only when its members died; otherwise it broke up. `cause` is set when they all died of one thing and
 * nothing else is to be said of it.
 */
function endText(sim: Simulation, { t, enemies }: Ended): { text: string; tribes: TribeId[]; cause: DeathCause | null } {
  const end = tribeEnd(t);
  const tribes: TribeId[] = [];
  const name = (o: { id: TribeId; name: string }): string => {
    if (!tribes.includes(o.id) && tribes.length < 12) tribes.push(o.id);
    return theTribe(o);
  };
  const lived = sim.state.tick - t.foundedTick;
  const after = lived < dayLength(sim) ? 'on their first day' : `after ${daysText(lived, dayLength(sim))}`;
  let struck = 0; // how many one blow took
  let text = `have come to an end ${after}.`; // the books hold no losses (an older save)
  let same: DeathCause | null = null;
  if (end && end.last.n > 0) {
    const { died, left, cause, causeN, killer, last } = end;
    const total = died + left;
    const byOne = cause === 'combat' && killer !== undefined && killer.n > 1;
    // what they died of: said of the latest losses, because in earlier days most of any tribe dies of old age
    let why = '';
    const blow = cause === 'disaster' ? blowOf(sim, t, causeN) : null;
    if (blow) {
      why = blow.text;
      struck = blow.n;
    } else if (cause && total === 1) why = ` The last member ${CAUSE_WORDS[cause].one}.`;
    else if (cause && causeN === total) why = ` ${total === 2 ? 'Both of their last' : `All of their last ${total}`} members ${diedOf(cause)}.`;
    else if (cause && causeN > 1) why = ` ${causeN} of their last ${total} members ${diedOf(cause)}.`;
    if (byOne) why += ` ${cap(name(killer))} killed ${killer.n} of them in all.`;
    const who = last.n === 1 ? 'the last member' : `the last ${last.n}`;
    if (last.how === 'joined' && last.to) text = `have broken up ${after}: ${who} joined ${name(last.to)}.${why}`;
    else if (last.how === 'alone') text = `have broken up ${after}: ${who} went off to live alone.${why}`;
    else if (left > died) text = `have broken up ${after}: ${left} of their last ${total} members left them.`;
    else {
      text = `have died out ${after}.${why}`;
      if (causeN === total && total > 1 && !byOne && !blow && !enemies.length) same = cause;
    }
  }
  // (the peak is counted now and then: a blow can take more than were ever counted, and then its number says it)
  if (t.peakMembers > Math.max(1, struck)) text += ` They were ${t.peakMembers} at their peak.`;
  if (enemies.length) {
    const names = enemies.slice(0, 3).map(name);
    if (enemies.length > 3) names.push(`${enemies.length - 3} others`);
    text += ` Their ${enemies.length === 1 ? 'war' : 'wars'} with ${listText(names)} ${enemies.length === 1 ? 'is' : 'are'} over.`;
  }
  return { text: `${cap(theTribe(t))} ${text}`, tribes, cause: same };
}

// ------------------------------------------------------------------ famine

function tellFamine(sim: Simulation, st: ToldState): void {
  const pop = sim.population;
  let hungry = 0;
  for (const a of sim.state.agents) if (a.alive && a.food < BEATS.hungry * a.traits.maxFood) hungry++;
  const f = st.famine;
  if (!f && pop > 0 && hungry >= BEATS.famineHungry * pop && st.starved >= Math.max(BEATS.famineMin, BEATS.famineStarved * pop)) {
    const since = sim.state.tick - dayLength(sim);
    let dead = 0;
    for (const l of sim.state.lineage) if (l.deathCause === 'starvation' && l.deathTick > since) dead++;
    st.famine = { from: sim.state.tick, starved: dead, tribes: 0 };
    sim.log('population', 'bad', `Famine: ${dead} creatures have starved in the past day, and ${hungry} of the ${pop} still alive ${hungry === 1 ? 'has' : 'have'} a stomach less than a quarter full.`);
  } else if (f && (pop === 0 || (hungry < BEATS.overHungry * pop && st.starved < Math.max(1, BEATS.overStarved * pop)))) {
    delete st.famine;
    if (pop > 0) {
      const gone = f.tribes ? `, and ${count(f.tribes, 'tribe')} came to an end` : '';
      sim.log('population', 'good', `The famine is over after ${daysText(sim.state.tick - f.from, dayLength(sim))}. ${count(f.starved)} starved${gone}.`);
    }
  }
  st.starved *= 0.9; // so it counts about the last half day (this runs 20 times a day)
}

/** Every tribe pass (social.ts), after the recount of members. */
export function tellBeats(sim: Simulation): void {
  const st = toldOf(sim);
  tellFamine(sim, st);
  for (const t of sim.state.tribes) if (t.extinctTick === -1) tellFall(sim, st, t);
}
