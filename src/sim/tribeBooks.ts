// OWNER: tribe pages.
/**
 * The books of a tribe (Tribe.books): who was born, died, joined and left, who killed whom, what split off
 * and which wars it fought. Each entry is made where the thing happens, by one call from simulation.ts or
 * social.ts. Nothing in the simulation reads them and nothing here draws a random number, so they never
 * change what happens. They balance: start + births + joined - left - deaths = living members, at every tick.
 */
import { DAY_START } from './ecology';
import type { Simulation } from './simulation';
import { DEATH_CAUSES, NONE, type Agent, type DeathCause, type SimState, type Tribe, type TribeBooks, type TribeId, type TribeTies } from './types';

/** Caps that keep the books small. */
export const BOOK_LIMITS = {
  /** Other tribes per tribe; beyond it the one it had least to do with is dropped. */
  others: 24,
  /** Wars kept per other tribe, and tribes that split off (the oldest are dropped). */
  wars: 8,
  splits: 24,
  /** Latest losses kept. */
  last: 24,
  /** Entries of births and deaths over time; when they run out, two neighbours are added up into one. */
  flow: 48,
};

// ------------------------------------------------------------------ opening

/** Tick on which the calendar day of `tick` began (days change at midnight, see ecology.DAY_START). */
function dayStart(tick: number, dayLength: number): number {
  const day = Math.max(1, Math.round(dayLength || 600));
  const off = Math.round(DAY_START * day);
  return Math.floor((tick + off) / day) * day - off;
}

function newBooks(state: SimState, start: number, founder: string, parent: string): TribeBooks {
  const { tick, config } = state;
  return {
    since: tick,
    start,
    founder,
    parent,
    founders: 0,
    births: 0,
    joined: 0,
    left: 0,
    split: 0,
    deaths: {},
    others: [],
    splits: [],
    last: [],
    flow: { from: dayStart(tick, config.dayLength), span: Math.max(1, Math.round(config.dayLength || 600)), born: [], died: [] },
  };
}

/** A tribe has just been registered (createTribe). */
export function openBooks(sim: Simulation, t: Tribe, founder: Agent | null): void {
  t.books = newBooks(sim.state, 0, founder ? founder.name : '', sim.getTribe(t.parentTribeId)?.name ?? '');
}

/** Saves made before tribes had books: open them for every living tribe, starting from its members and wars now. */
export function openMissingBooks(state: SimState): void {
  const opened = new Map<TribeId, Tribe>();
  for (const t of state.tribes) {
    if (t.books || t.extinctTick !== -1) continue;
    let n = 0;
    for (const a of state.agents) if (a.alive && a.tribeId === t.id) n++;
    const founder = state.lineage.find((l) => l.id === t.founderId)?.name ?? '';
    const parent = state.tribes.find((o) => o.id === t.parentTribeId)?.name ?? '';
    t.books = newBooks(state, n, founder, parent);
    opened.set(t.id, t);
  }
  if (!opened.size) return;
  for (const key of state.diplomacy?.wars ?? []) {
    const lo = Math.floor(key / 1048576); // a pair of tribes as social.ts writes it
    const hi = key - lo * 1048576;
    for (const [id, other] of [[lo, hi], [hi, lo]]) {
      const b = opened.get(id)?.books;
      const o = state.tribes.find((t) => t.id === other);
      if (b && o) ties(b, o.id, o.name).wars.push([-1, -1]);
    }
  }
}

// ------------------------------------------------------------------ entries

function booksOf(sim: Simulation, id: TribeId): TribeBooks | undefined {
  return sim.getTribe(id)?.books;
}

/** The entry about tribe `id` (NONE = creatures without a tribe), opened when there is none yet. */
function ties(b: TribeBooks, id: TribeId, name: string): TribeTies {
  for (const o of b.others) if (o.id === id) return o;
  if (b.others.length >= BOOK_LIMITS.others) {
    let drop = 0;
    let least = Infinity;
    b.others.forEach((o, i) => {
      const open = o.wars.length > 0 && o.wars[o.wars.length - 1][1] === -1;
      const weight = (open ? 1e6 : 0) + 4 * (o.killed + o.killedBy) + 4 * o.wars.length + o.went + o.came;
      if (weight < least) {
        least = weight;
        drop = i;
      }
    });
    b.others.splice(drop, 1);
  }
  const o: TribeTies = { id, name, killed: 0, killedBy: 0, went: 0, came: 0, wars: [] };
  b.others.push(o);
  return o;
}

/** Two neighbouring entries become one. */
function halve(list: number[]): void {
  const n = list.length;
  for (let i = 0; i < n; i += 2) list[i >> 1] = list[i] + (i + 1 < n ? list[i + 1] : 0);
  list.length = (n + 1) >> 1;
}

function count(b: TribeBooks, what: 'born' | 'died', tick: number): void {
  const f = b.flow;
  let i = Math.floor((tick - f.from) / f.span);
  while (i >= BOOK_LIMITS.flow) {
    halve(f.born);
    halve(f.died);
    f.span *= 2;
    i = Math.floor((tick - f.from) / f.span);
  }
  const list = f[what];
  while (list.length <= i) list.push(0);
  list[i]++;
}

function lost(b: TribeBooks, how: DeathCause | TribeId): void {
  b.last.push(how);
  if (b.last.length > BOOK_LIMITS.last) b.last.shift();
}

/** A creature enters the world as a member (addAgent): born, or placed with a tribe already set. */
export function noteArrival(sim: Simulation, a: Agent): void {
  const b = booksOf(sim, a.tribeId);
  if (!b) return;
  if (a.parents[0] === NONE) b.joined++;
  else {
    b.births++;
    count(b, 'born', sim.state.tick);
  }
}

/** A member dies (killAgent). */
export function noteDeath(sim: Simulation, a: Agent, cause: DeathCause): void {
  const b = booksOf(sim, a.tribeId);
  if (!b) return;
  b.deaths[cause] = (b.deaths[cause] ?? 0) + 1;
  count(b, 'died', sim.state.tick);
  lost(b, cause);
}

/** `killer` killed `victim` in a fight (the death itself is counted by noteDeath). */
export function noteKill(sim: Simulation, killer: Agent, victim: Agent): void {
  const tk = sim.getTribe(killer.tribeId);
  const tv = sim.getTribe(victim.tribeId);
  if (tv?.books) ties(tv.books, tk ? tk.id : NONE, tk ? tk.name : '').killedBy++;
  if (tk?.books && tk !== tv) ties(tk.books, tv ? tv.id : NONE, tv ? tv.name : '').killed++;
}

/** A member leaves `t` alive, for the tribe `to` or (NONE) for a life alone. */
export function noteLeave(sim: Simulation, t: Tribe, to: TribeId): void {
  const b = t.books;
  if (!b || t.extinctTick !== -1) return;
  b.left++;
  const o = sim.getTribe(to);
  if (o && o.parentTribeId === t.id && o.foundedTick === sim.state.tick) {
    // it goes with a tribe that is splitting off right now
    b.split++;
    const s = b.splits[b.splits.length - 1];
    if (s && s.id === o.id) s.n++;
    else {
      b.splits.push({ id: o.id, name: o.name, tick: o.foundedTick, n: 1 });
      if (b.splits.length > BOOK_LIMITS.splits) b.splits.shift();
    }
    return;
  }
  if (o) ties(b, o.id, o.name).went++;
  lost(b, o ? o.id : NONE);
}

/** A creature joins `t`, from the tribe `from` or (NONE) from a life alone. */
export function noteJoin(sim: Simulation, t: Tribe, from: TribeId): void {
  const b = t.books;
  if (!b) return;
  b.joined++;
  if (t.foundedTick === sim.state.tick) b.founders++;
  else {
    const o = sim.getTribe(from);
    if (o) ties(b, o.id, o.name).came++;
  }
}

function war(b: TribeBooks | undefined, o: Tribe, tick: number, begins: boolean): void {
  if (!b) return;
  const w = ties(b, o.id, o.name).wars;
  const open = w.length > 0 && w[w.length - 1][1] === -1;
  if (begins) {
    if (!open) w.push([tick, -1]);
  } else if (open) w[w.length - 1][1] = tick;
  else w.push([-1, tick]);
  if (w.length > BOOK_LIMITS.wars) w.shift();
}

export function noteWar(sim: Simulation, ta: Tribe, tb: Tribe): void {
  war(ta.books, tb, sim.state.tick, true);
  war(tb.books, ta, sim.state.tick, true);
}

export function notePeace(sim: Simulation, ta: Tribe, tb: Tribe): void {
  war(ta.books, tb, sim.state.tick, false);
  war(tb.books, ta, sim.state.tick, false);
}

/** The last member is gone (markExtinct): its wars end, in its own books and in those of the others. */
export function noteEnd(sim: Simulation, t: Tribe): void {
  const close = (b: TribeBooks | undefined, id?: TribeId) => {
    for (const o of b?.others ?? []) {
      const w = o.wars[o.wars.length - 1];
      if (w && w[1] === -1 && (id === undefined || o.id === id)) w[1] = sim.state.tick;
    }
  };
  close(t.books);
  for (const o of sim.state.tribes) if (o !== t) close(o.books, t.id);
}

// ------------------------------------------------------------------ reading

/** Everyone who died as a member since the books were opened. */
export function deathsOf(b: TribeBooks): number {
  let n = 0;
  for (const c of DEATH_CAUSES) n += b.deaths[c] ?? 0;
  return n;
}

/** Living members according to the books. */
export function membersOf(b: TribeBooks): number {
  return b.start + b.births + b.joined - b.left - deathsOf(b);
}

/** How a tribe lost its last members. */
export interface TribeEnd {
  /** Of its latest losses (as many as half of its largest size, 3 to 24): how many died and how many left alive. */
  died: number;
  left: number;
  /** What most of those dead died of, and how many of them (null and 0 when nobody died). */
  cause: DeathCause | null;
  causeN: number;
  /** The tribe that killed most of its members (n) out of all who ever fell in fights (of); absent when no tribe did. */
  killer?: { id: TribeId; name: string; n: number; of: number };
  /**
   * The very last of them, in a row: n members who died, who all joined the same tribe (`to`), or who went off
   * alone. n is 0 when the books hold no losses.
   */
  last: { n: number; how: 'died' | 'joined' | 'alone'; to?: { id: TribeId; name: string } };
}

/** How the tribe lost its last members (undefined without books). Meant for a tribe that is gone. */
export function tribeEnd(t: Tribe): TribeEnd | undefined {
  const b = t.books;
  if (!b) return undefined;
  const latest = b.last.slice(-Math.max(3, Math.ceil(t.peakMembers / 2)));
  const by = new Map<DeathCause, number>();
  let left = 0;
  for (const l of latest) {
    if (typeof l === 'number') left++;
    else by.set(l, (by.get(l) ?? 0) + 1);
  }
  let cause: DeathCause | null = null;
  let causeN = 0;
  for (const [c, n] of by) {
    if (n > causeN) {
      cause = c;
      causeN = n;
    }
  }
  let k: TribeTies | undefined;
  for (const o of b.others) if (o.id !== NONE && o.id !== t.id && o.killedBy > (k?.killedBy ?? 0)) k = o;
  const end: TribeEnd = { died: latest.length - left, left, cause, causeN, last: { n: 0, how: 'died' } };
  if (k) end.killer = { id: k.id, name: k.name, n: k.killedBy, of: b.deaths.combat ?? 0 };
  const same = (l: DeathCause | TribeId): DeathCause | TribeId => (typeof l === 'number' ? l : 'old_age'); // every death counts alike here
  const final = b.last[b.last.length - 1];
  if (final !== undefined) {
    let n = 0;
    while (n < b.last.length && same(b.last[b.last.length - 1 - n]) === same(final)) n++;
    end.last.n = n;
    if (typeof final === 'number') {
      end.last.how = final === NONE ? 'alone' : 'joined';
      if (final !== NONE) end.last.to = { id: final, name: b.others.find((o) => o.id === final)?.name ?? '' };
    }
  }
  return end;
}

// ------------------------------------------------------------------ loading

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const CAUSES: ReadonlySet<unknown> = new Set(DEATH_CAUSES);
const MAX = 1e12;

/**
 * Check books read from a save, field by field. Returns undefined when they cannot be used at all (the loader then
 * opens new ones for a living tribe), and calls `fix` whenever something had to be corrected or dropped. Books
 * written by a running simulation come back exactly as they are.
 */
export function readBooks(raw: unknown, tick: number, nextTribeId: number, fix: () => void): TribeBooks | undefined {
  const whole = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
  if (!isObj(raw) || !whole(raw.since, 0, tick) || !isObj(raw.flow)) {
    fix();
    return undefined;
  }
  const num = (v: unknown): number => {
    if (whole(v, 0, MAX)) return v;
    fix();
    return 0;
  };
  const text = (v: unknown): string => {
    if (typeof v === 'string' && v.length <= 60) return v;
    fix();
    return typeof v === 'string' ? v.slice(0, 60) : '';
  };
  const tribe = (v: unknown): v is TribeId => whole(v, 1, nextTribeId - 1);
  const time = (v: unknown): v is number => whole(v, -1, tick);
  const list = <T>(v: unknown, cap: number, read: (e: unknown) => T | undefined): T[] => {
    if (!Array.isArray(v)) {
      fix();
      return [];
    }
    const out: T[] = [];
    for (const e of v.length > cap ? v.slice(-cap) : v) {
      const r = read(e);
      if (r === undefined) fix();
      else out.push(r);
    }
    if (v.length > cap) fix();
    return out;
  };
  const deaths: TribeBooks['deaths'] = {};
  if (isObj(raw.deaths)) {
    for (const [k, v] of Object.entries(raw.deaths)) {
      if (CAUSES.has(k)) deaths[k as DeathCause] = num(v);
      else fix();
    }
  } else fix();
  const seen = new Set<number>();
  const f = raw.flow;
  const counts = (v: unknown): number[] => list(v, BOOK_LIMITS.flow, num);
  if (!whole(f.from, -MAX, tick) || !whole(f.span, 1, MAX)) {
    fix();
    return undefined;
  }
  return {
    since: raw.since,
    start: num(raw.start),
    founder: text(raw.founder),
    parent: text(raw.parent),
    founders: num(raw.founders),
    births: num(raw.births),
    joined: num(raw.joined),
    left: num(raw.left),
    split: num(raw.split),
    deaths,
    others: list(raw.others, BOOK_LIMITS.others, (e) => {
      if (!isObj(e) || !(e.id === NONE || tribe(e.id)) || seen.has(e.id)) return undefined;
      seen.add(e.id);
      const wars = list(e.wars, BOOK_LIMITS.wars, (w): [number, number] | undefined => (Array.isArray(w) && w.length === 2 && time(w[0]) && time(w[1]) ? [w[0], w[1]] : undefined));
      return { id: e.id, name: text(e.name), killed: num(e.killed), killedBy: num(e.killedBy), went: num(e.went), came: num(e.came), wars };
    }),
    splits: list(raw.splits, BOOK_LIMITS.splits, (e) => (isObj(e) && tribe(e.id) && time(e.tick) ? { id: e.id, name: text(e.name), tick: e.tick, n: num(e.n) } : undefined)),
    last: list(raw.last, BOOK_LIMITS.last, (e) => (e === NONE || tribe(e) || CAUSES.has(e) ? (e as DeathCause | TribeId) : undefined)),
    flow: { from: f.from, span: f.span, born: counts(f.born), died: counts(f.died) },
  };
}
