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
import { cap, count, daysText, placeName } from './logtext';
import { theTribe } from './social';
import { CAUSE_WORDS } from './words';
import { NONE, type Agent, type AgentId, type DeathCause, type ToldState, type Tribe, type TribeId } from './types';

export const BEATS = {
  /** Records are told from these numbers up (children, kills, age in whole days). */
  minKids: 6,
  minKills: 3,
  minAge: 10,
  /** The death of a founder is told when it leaves so many living descendants or its tribe has so many members … */
  founderLine: 10,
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
  }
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

// ------------------------------------------------------------------ records

/**
 * The next number worth telling after a record of n: about a quarter more. Whoever gets there first is the first to
 * have so many, so "more than any other creature so far" is always true.
 */
function nextRecord(n: number, min: number): number {
  return Math.max(min, n + Math.max(1, Math.ceil(n / 4)));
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

/** True when no other creature, alive or dead, has reached the age of a. */
function isOldest(sim: Simulation, a: Agent): boolean {
  for (const o of sim.state.agents) if (o !== a && o.age > a.age) return false;
  for (const l of sim.state.lineage) if (l.id !== a.id && l.deathTick !== -1 && l.deathTick - l.birthTick > a.age + 1) return false;
  return true;
}

/**
 * Called once for every creature that died in this tick (not for those the user removed: that has its own entry).
 * One entry at most tells what was special about it: the founder of a living tribe, the oldest of all, or one with a
 * large living family.
 */
export function tellDeath(sim: Simulation, a: Agent): void {
  const st = toldOf(sim);
  if (a.deathCause === 'starvation') {
    st.starved++;
    if (st.famine) st.famine.starved++;
  }
  if (!a.deathCause) return;
  const dl = dayLength(sim);
  const days = Math.floor(a.age / dl);
  const oldest = days > st.age && isOldest(sim, a);
  const t = sim.state.tribes.find((o) => o.founderId === a.id && o.extinctTick === -1);
  if (!oldest && !t && a.offspring < 3) return;
  const line = a.offspring > 0 ? livingDescendants(sim, a.id) : 0;
  const many = line >= BEATS.minLine && line >= 1.5 * st.line;
  if (!oldest && !many && !(t && (line >= BEATS.founderLine || t.members >= BEATS.founderTribe))) return;
  if (oldest) st.age = days;
  if (many) st.line = line;
  const who = t ? `${a.name}, founder of ${theTribe(t)},` : named(sim, a);
  const age = days > 0 ? ` at ${daysText(days * dl, dl)}` : '';
  const left = line >= BEATS.founderLine ? ` ${line} living descendants.` : t ? ` The tribe has ${count(t.members, 'member')}.` : '';
  sim.log(t ? 'tribe' : 'record', 'info', `${who} ${CAUSE_WORDS[a.deathCause].one}${age}${oldest ? ', older than any creature before' : ''}.${left}`, { ...placeOf(a), ...(t ? { tribeId: t.id } : {}) });
}

// ------------------------------------------------------------------ peoples

/** Two tribes live side by side at (x, y) (social.ts, territory). Told the first time either people meets another. */
export function tellMeeting(sim: Simulation, a: Tribe, b: Tribe, x: number, y: number): void {
  if (Math.min(a.members, b.members) < BEATS.meetFrom || haveMet(sim, a, b)) return;
  sim.log('tribe', 'info', `${cap(theTribe(a))} and ${theTribe(b)} meet for the first time, in the ${placeName(sim, x, y)}.`, { x, y, tribeId: a.id });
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

/** A tribe has come to an end (social.ts). */
export function markGone(sim: Simulation, t: Tribe): void {
  const st = toldOf(sim);
  delete st.high[t.id];
  if (st.famine) st.famine.tribes++;
}

// ------------------------------------------------------------------ famine

function tellFamine(sim: Simulation, st: ToldState): void {
  const pop = sim.population;
  let hungry = 0;
  for (const a of sim.state.agents) if (a.alive && a.food < BEATS.hungry * a.traits.maxFood) hungry++;
  const f = st.famine;
  if (!f && hungry >= BEATS.famineHungry * pop && st.starved >= Math.max(BEATS.famineMin, BEATS.famineStarved * pop)) {
    const since = sim.state.tick - dayLength(sim);
    let dead = 0;
    for (const l of sim.state.lineage) if (l.deathCause === 'starvation' && l.deathTick > since) dead++;
    st.famine = { from: sim.state.tick, starved: dead, tribes: 0 };
    sim.log('population', 'bad', `Famine: ${dead} creatures have starved in the past day, and ${hungry} of the ${pop} still alive have a stomach less than a quarter full.`);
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
