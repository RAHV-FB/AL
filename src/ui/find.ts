// OWNER: people. Finding somebody: by name, tribe and state, in any order, alive or dead, and the records of this
// world. Quick enough to be asked anew every second in a world of 2,000. It only reads the world. No DOM in here, so
// it is tested in Node.
import { senescence } from '../sim/lifecycle';
import { recordOf } from '../sim/lifelog';
import { ageDays } from '../sim/logtext';
import type { Simulation } from '../sim/simulation';
import { theTribe } from '../sim/social';
import { NONE, type Agent, type AgentId, type LineageRecord, type TribeId } from '../sim/types';
import { dayOfTick } from './analytics';
import { fmtInt } from './dom';
import { favoritesOf } from './favorites';
import { HUNGRY, hungerOf } from './kindness';
import { NEEDS, hasNeed, isHurt } from './needs';
import { descendantsOf } from './story';

/** Which creatures: all alive, alive and in this state, the favorites (dead ones too), the dead, or everybody. */
export const WHO = ['alive', 'hungry', 'ill', 'hurt', 'old', 'favorites', 'dead', 'all'] as const;
export type Who = (typeof WHO)[number];
export const SORTS = ['age', 'young', 'children', 'descendants', 'kills', 'shared'] as const;
export type Sort = (typeof SORTS)[number];

export interface Query {
  /** Part of a name. */
  text: string;
  /** null: any tribe. NONE: those without one. */
  tribe: TribeId | null;
  who: Who;
  sort: Sort;
  /** Only the living descendants of this creature. */
  of: AgentId | null;
}
export const EVERYBODY: Readonly<Query> = { text: '', tribe: null, who: 'alive', sort: 'age', of: null };

export interface Found {
  id: AgentId;
  name: string;
  tribe: TribeId;
  hue: number;
  alive: boolean;
  /** What the list is sorted by: ticks for an age, else a number. null: not on record any more. */
  value: number | null;
  /** What it needs most, if anything ("starving", "ill", "badly hurt"). */
  need: string;
}

/** Below this share of its health a wounded creature has the health arc on the map, and is in the list of the hurt. */
const HURT = 0.75;

const isIn = (sim: Simulation, a: Agent, who: Who): boolean => {
  switch (who) {
    case 'hungry':
      return hungerOf(a) >= HUNGRY;
    case 'ill':
      return a.infection > 0;
    case 'hurt':
      return isHurt(sim, a, HURT);
    case 'old':
      return senescence(a) > 0;
    default:
      return true;
  }
};

/** Everybody on record, the oldest record first: the registry, and the families of favorites that were set aside from it. */
function records(sim: Simulation): readonly LineageRecord[] {
  const aside = sim.state.remembered;
  return aside?.length ? [...aside, ...sim.state.lineage].sort((p, q) => p.id - q.id) : sim.state.lineage;
}

/**
 * How many living descendants everybody on record has, by position in `list`. One set of bits per creature, one bit per
 * living one: a child's set goes into its parents' sets, the youngest first, so nobody is counted twice however their
 * families are entangled.
 */
export function livingDescendants(list: readonly LineageRecord[]): Uint32Array {
  const n = list.length;
  const at = new Map<AgentId, number>();
  let living = 0;
  for (let i = 0; i < n; i++) {
    at.set(list[i].id, i);
    if (list[i].deathTick === -1) living++;
  }
  const words = (living + 31) >> 5;
  const bits = new Uint32Array(n * words);
  const out = new Uint32Array(n);
  let bit = 0;
  for (let i = n - 1; i >= 0; i--) {
    const l = list[i];
    let count = 0;
    for (let w = 0, o = i * words; w < words; w++, o++) {
      let v = bits[o];
      if (!v) continue;
      v -= (v >>> 1) & 0x55555555;
      v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
      count += Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
    }
    out[i] = count;
    const own = l.deathTick === -1 ? bit++ : -1;
    for (const p of l.parents) {
      const j = p === NONE ? undefined : at.get(p);
      if (j === undefined) continue;
      for (let w = 0, from = i * words, to = j * words; w < words; w++) bits[to + w] |= bits[from + w];
      if (own >= 0) bits[j * words + (own >> 5)] |= 1 << (own & 31);
    }
  }
  return out;
}

/** The number a list is sorted by. The dead keep theirs as long as their story is kept. */
function valueOf(sort: Sort, l: LineageRecord, a: Agent | undefined, now: number, descendants: number): number | null {
  switch (sort) {
    case 'children':
      return l.offspring;
    case 'descendants':
      return descendants;
    case 'kills':
      return (a ?? l.story)?.stats.kills ?? null;
    case 'shared':
      return (a ?? l.story)?.stats.shared ?? null;
    default:
      return (l.deathTick === -1 ? now : l.deathTick) - l.birthTick;
  }
}

/** Everybody a query means, in its order. Searching for a name also finds the dead: they come after the living, unless it is exactly their name. */
export function find(sim: Simulation, q: Query): Found[] {
  const now = sim.state.tick;
  const text = q.text.trim().toLowerCase();
  const list = records(sim);
  const only = q.who === 'favorites' ? new Set(favoritesOf(sim)) : null;
  const family = q.of === null ? null : livingFamily(sim, q.of);
  const counts = q.sort === 'descendants' ? livingDescendants(list) : null;
  const found: { f: Found; match: number }[] = [];
  for (let i = 0; i < list.length; i++) {
    const l = list[i];
    const alive = l.deathTick === -1;
    if (alive ? q.who === 'dead' : !(q.who === 'dead' || q.who === 'all' || only || (text && q.who === 'alive'))) continue;
    if (only && !only.has(l.id)) continue;
    if (family && !family.has(l.id)) continue;
    let match = 0;
    if (text) {
      const name = l.name.toLowerCase();
      const pos = name.indexOf(text);
      if (pos < 0) continue;
      match = name === text ? 0 : pos === 0 ? 1 : 2;
    }
    const a = alive ? sim.getAgent(l.id) : undefined;
    if (alive && !a) continue; // it dies in this very tick
    const tribe = a ? a.tribeId : l.tribeId;
    if (q.tribe !== null && tribe !== q.tribe) continue;
    if (a && !isIn(sim, a, q.who)) continue;
    found.push({ f: { id: l.id, name: l.name, tribe, hue: l.hue, alive, value: valueOf(q.sort, l, a, now, counts ? counts[i] : 0), need: a ? (NEEDS.find((n) => hasNeed(sim, a, n)) ?? '') : '' }, match });
  }
  const mixed = q.who === 'all' && !text; // who has the most, alive or dead, is the question then
  const sign = q.sort === 'young' ? 1 : -1;
  found.sort((p, r) => Number(r.match === 0) - Number(p.match === 0) || (mixed ? 0 : Number(r.f.alive) - Number(p.f.alive)) || p.match - r.match || sign * ((p.f.value ?? -1) - (r.f.value ?? -1)) || Number(r.f.alive) - Number(p.f.alive) || p.f.id - r.f.id); // of equals a living one first, as in the records
  return found.map((x) => x.f);
}

/** A creature or a tribe the search in Events offers above the events. */
export interface Named {
  id: number;
  /** A tribe, not a creature. */
  tribe: boolean;
  name: string;
  hue: number;
  /** A creature without a tribe. */
  loner: boolean;
  alive: boolean;
  /** "11 days old, Broumbumari", "died 11 days old, Sherkin", "a tribe of 46". */
  text: string;
}
/** So many it offers. */
const OFFERED = 5;

/**
 * Whoever has this in their name, living and dead: the few that match best, an exact name before all others and tribes
 * before the rest, and how many there are in all. Nobody for a single letter.
 */
export function named(sim: Simulation, text: string): { list: Named[]; creatures: number; tribes: number } {
  const want = text.trim().toLowerCase().replace(/^the\s+/, '');
  if (want.length < 2) return { list: [], creatures: 0, tribes: 0 };
  const dl = Math.max(1, sim.config.dayLength);
  const all = find(sim, { ...EVERYBODY, text: want, who: 'all' });
  const creatures = all.slice(0, OFFERED).map((f): Named => {
    const age = ageDays(f.value ?? 0, dl);
    const t = sim.getTribe(f.tribe);
    return { id: f.id, tribe: false, name: f.name, hue: t?.hue ?? f.hue, loner: !t, alive: f.alive, text: `${f.alive ? `${age} old` : `died ${age} old`}, ${t?.name ?? 'no tribe'}` };
  });
  const tribes = sim.state.tribes
    .filter((t) => t.name.toLowerCase().includes(want))
    .sort((p, r) => Number(r.extinctTick === -1) - Number(p.extinctTick === -1) || r.members - p.members || p.id - r.id);
  const offered = tribes.slice(0, 3).map((t): Named => {
    const alive = t.extinctTick === -1;
    return { id: t.id, tribe: true, name: t.name, hue: t.hue, loner: false, alive, text: alive ? `a tribe of ${fmtInt(t.members)}` : `a tribe, died out on day ${fmtInt(dayOfTick(sim, t.extinctTick))}` };
  });
  const exact = creatures.filter((c) => c.name.toLowerCase() === want);
  return { list: [...exact, ...offered, ...creatures.slice(exact.length)].slice(0, OFFERED), creatures: all.length, tribes: tribes.length };
}

/** The living descendants of one creature. */
function livingFamily(sim: Simulation, id: AgentId): Set<AgentId> {
  return new Set(descendantsOf(sim, id).ids);
}

/** How many creatures are still on record, or null as long as nobody was forgotten: the registry holds the last 6,000. */
export function stillKnown(sim: Simulation): number | null {
  const n = sim.state.lineage.length + (sim.state.remembered?.length ?? 0);
  return n < sim.state.nextAgentId - 1 ? n : null;
}

export type RecordKind = 'life' | 'children' | 'descendants' | 'kills' | 'shared';
export interface WorldRecord extends Found {
  kind: RecordKind;
  value: number;
  /** How many others have done as much. */
  others: number;
}

/** Who lived longest, had the most children and so on, of everybody alive or dead. Of equals a living one stands for all. */
export function worldRecords(sim: Simulation): WorldRecord[] {
  const list = records(sim);
  const counts = livingDescendants(list);
  const now = sim.state.tick;
  const best = new Map<RecordKind, { l: LineageRecord; value: number; others: number }>();
  const offer = (kind: RecordKind, l: LineageRecord, value: number | null): void => {
    const b = best.get(kind);
    if (!value || value < (b?.value ?? (kind === 'life' || kind === 'shared' ? 0 : 2))) return; // one child is no record
    if (value !== b?.value) best.set(kind, { l, value, others: 0 });
    else {
      b.others++;
      if (b.l.deathTick !== -1 && l.deathTick === -1) b.l = l;
    }
  };
  list.forEach((l, i) => {
    const a = l.deathTick === -1 ? sim.getAgent(l.id) : undefined;
    offer('life', l, valueOf('age', l, a, now, 0));
    offer('children', l, l.offspring);
    offer('descendants', l, counts[i]);
    offer('kills', l, valueOf('kills', l, a, now, 0));
    offer('shared', l, valueOf('shared', l, a, now, 0));
  });
  return (['life', 'children', 'descendants', 'kills', 'shared'] as const).flatMap((kind) => {
    const b = best.get(kind);
    if (!b) return [];
    const { l, value, others } = b;
    const alive = l.deathTick === -1;
    return [{ kind, id: l.id, name: l.name, tribe: sim.getAgent(l.id)?.tribeId ?? l.tribeId, hue: l.hue, alive, value, others, need: '' }];
  });
}

// ------------------------------------------------------------------ in words

export const WHO_LABELS: Record<Who, string> = {
  alive: 'Everyone alive',
  hungry: 'Hungry',
  ill: 'Ill',
  hurt: 'Hurt',
  old: 'Old',
  favorites: 'Favorites',
  dead: 'Dead',
  all: 'Alive or dead',
};
export const SORT_LABELS: Record<Sort, string> = {
  age: 'Oldest first',
  young: 'Youngest first',
  children: 'Most children',
  descendants: 'Most living descendants',
  kills: 'Most kills',
  shared: 'Most food shared',
};
export const RECORD_LABELS: Record<RecordKind, string> = {
  life: 'Longest life',
  children: 'Most children',
  descendants: 'Most living descendants',
  kills: 'Most kills',
  shared: 'Most food shared',
};

const some = (n: number, one: string, many: string): string => `${fmtInt(n)} ${n === 1 ? one : many}`;

/** The value of a row: "11 days", "lived 11 days", "7 children". */
export function valueText(sim: Simulation, sort: Sort, f: Pick<Found, 'alive' | 'value'>): string {
  const v = f.value;
  if (v === null) return 'not known';
  switch (sort) {
    case 'children':
      return some(v, 'child', 'children');
    case 'descendants':
      return some(v, 'descendant', 'descendants');
    case 'kills':
      return some(v, 'kill', 'kills');
    case 'shared':
      return `${fmtInt(v)} food`;
    default:
      return `${f.alive ? '' : 'lived '}${ageDays(v, Math.max(1, sim.config.dayLength))}`;
  }
}

/** "Brex (dead), 12 days", "Tigyr and 3 others, 5 each". */
export function recordText(sim: Simulation, r: WorldRecord): string {
  const who = `${r.name}${r.alive ? '' : ' (dead)'}${r.others ? ` and ${some(r.others, 'other', 'others')}` : ''}`;
  return `${who}, ${r.kind === 'life' ? ageDays(r.value, Math.max(1, sim.config.dayLength)) : fmtInt(r.value)}${r.others ? ' each' : ''}`;
}

/** What a query found, in a sentence: "12 hungry creatures of the Edenites". */
export function countText(sim: Simulation, q: Query, found: readonly Found[]): string {
  const n = found.length;
  const t = q.tribe === null || q.tribe === NONE ? undefined : sim.getTribe(q.tribe);
  const where = q.tribe === NONE ? ' without a tribe' : t ? ` of ${theTribe(t)}` : '';
  const named = q.text.trim() ? ` with "${q.text.trim()}" in the name` : '';
  const of = q.of === null ? '' : ` of ${recordOf(sim, q.of)?.name ?? `creature ${q.of}`}`;
  const adjective = q.who === 'alive' || q.who === 'all' || q.who === 'favorites' ? '' : `${q.who} `;
  const kind = (k: number): string => (q.who === 'favorites' ? (k === 1 ? 'favorite' : 'favorites') : `${adjective}${of ? 'living descendant' : 'creature'}${k === 1 ? '' : 's'}`);
  const rest = `${of}${of && where ? where.replace(' of ', ' in ') : where}${named}${!named && (q.who === 'dead' || q.who === 'all') ? ' on record' : ''}`;
  if (!n) return `No ${kind(2)}${rest}.`;
  const dead = found.filter((f) => !f.alive).length;
  const both = dead && dead < n ? ` (${fmtInt(dead)} dead)` : dead && q.who !== 'dead' ? (n === 1 ? ' (dead)' : ' (all dead)') : '';
  return `${fmtInt(n)} ${kind(n)}${rest}${both}.`;
}
