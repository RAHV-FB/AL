// OWNER: story page. What the story of a world is built from: numbers, family records and plain words. Reads the
// simulation state only (no DOM, no clock), so it runs in Node.
import { DEATH_CAUSES, NONE, type AgentId, type DeathCause, type LineageRecord, type SimEvent, type StatsSample, type Tribe } from '../sim/types';
import type { Simulation } from '../sim/simulation';
import { plainText } from './analytics';
import { fmtInt, plural } from './dom';
import { bySender } from './sender';

// ------------------------------------------------------------------ words

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
/** Small numbers as words: "four", "13". */
export const count = (n: number): string => WORDS[n] ?? fmtInt(n);
export const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** "A", "A and B", "A, B and C". */
export function listOf(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** How much more: "about twice as many", "about 11 times as many"; empty below 1.9 times. */
export function timesAsMany(times: number): string {
  return times < 1.9 ? '' : times < 2.5 ? 'about twice as many' : `about ${count(Math.round(times))} times as many`;
}

export const dayLength = (sim: Simulation): number => Math.max(1, Math.round(sim.config.dayLength || 600));

/** A stretch of time in plain words: "5 hours", "a day", "1.4 days", "11 days". */
export function spanText(sim: Simulation, ticks: number): string {
  const d = Math.max(0, ticks) / dayLength(sim);
  const hours = Math.round(d * 24);
  if (hours < 1) return 'less than an hour';
  if (d < 0.9) return hours === 1 ? 'an hour' : `${hours} hours`;
  const v = d < 9.95 ? Math.round(d * 10) / 10 : Math.round(d);
  return v === 1 ? 'a day' : `${v} days`;
}

/** American spelling for texts that come from the log. */
const american = (s: string): string =>
  s
    .replace(/\b([Cc])entre(s?)\b/g, '$1enter$2')
    .replace(/\b([Cc])olou?r(s?)\b/g, '$1olor$2')
    .replace(/\b([Hh])arbour(s?)\b/g, '$1arbor$2');

/** A log text without its measurements and labels, as one or more full sentences. */
export function cleanLog(message: string): string {
  const t = american(plainText(message))
    .replace(/^Day \d[\d,]*:\s*/, '')
    .replace(/\s*\((?:radius|virulence|seed|\d+ tiles? wide)\b[^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return '';
  return /[.!?]$/.test(t) ? cap(t) : `${cap(t)}.`;
}

export const firstSentence = (t: string): string => /^.*?[.!?](?=\s|$)/.exec(t)?.[0] ?? t;

/** A number as it stands in a text ("1,112"), or NaN. */
export const numberIn = (s: string | undefined): number => (s === undefined ? NaN : Number(s.replace(/,/g, '')));

/** How many a text says died ("19 creatures starved", "24 killed"): 0 for "no one starved", null when it does not say. */
export function deadIn(t: string): number | null {
  const m = /(\d[\d,]*) (?:of them |creatures? )?(?:were |was |have |had )?(?:killed|died|starved|dead)\b/i.exec(t);
  if (m) return numberIn(m[1]);
  return /\b(?:no one|nobody)\b[^.]*\b(?:killed|died|starved)\b/i.test(t) ? 0 : null;
}

/** What became of one creature: "Seix starved". */
export const DIED: Record<DeathCause, string> = {
  starvation: 'starved',
  old_age: 'died of old age',
  combat: 'was killed in a fight',
  disease: 'died of disease',
  disaster: 'was killed by a disaster',
  removed: 'was removed by you',
  smitten: 'was killed by you',
};
/** What had become of many: "most had been killed in fights". */
export const HAD_DIED: Record<DeathCause, string> = {
  starvation: 'starved',
  old_age: 'died of old age',
  combat: 'been killed in fights',
  disease: 'died of disease',
  disaster: 'been killed by disasters',
  removed: 'been removed by you',
  smitten: 'been killed by you',
};
/** The same in the past tense: "Most of them were killed in fights". */
export const DIED_MANY: Record<DeathCause, string> = {
  starvation: 'starved',
  old_age: 'died of old age',
  combat: 'were killed in fights',
  disease: 'died of disease',
  disaster: 'were killed by disasters',
  removed: 'were removed by you',
  smitten: 'were killed by you',
};

/** Who did something with their own hands: whoever watches this world, or the maker of the link it came as. */
export const doer = (sender = false): string => (sender ? 'the sender' : 'you');

const tookIt = (sim: Simulation, x: LineageRecord): boolean => bySender(sim, { tick: x.deathTick, agentId: x.id }, x.deathCause === 'removed' ? 'remove' : undefined);

/** What became of one creature, and by whose hand: "was removed by the sender". */
export const howDied = (sim: Simulation, x: LineageRecord): string => (x.deathCause ? DIED[x.deathCause].replace(/ by you$/, () => ` by ${doer(tookIt(sim, x))}`) : 'died');

/** Who took lives in these ways: "you", "the sender", "you and the sender". */
export function hands(sim: Simulation, ...causes: DeathCause[]): string {
  const who = new Set(sim.state.lineage.filter((x) => x.deathCause && causes.includes(x.deathCause)).map((x) => tookIt(sim, x)));
  return who.size > 1 ? `${doer()} and ${doer(true)}` : doer(who.has(true));
}
/** The same for many: `words` is HAD_DIED or DIED_MANY. */
export const howMany = (sim: Simulation, words: Record<DeathCause, string>, cause: DeathCause): string => words[cause].replace(/ by you$/, () => ` by ${hands(sim, cause)}`);

// ------------------------------------------------------------------ numbers

export interface Point {
  tick: number;
  population: number;
}

export interface Numbers {
  /** Creatures alive now. */
  now: number;
  /** Creatures at the start (null: not recorded). */
  start: number | null;
  peak: number;
  peakTick: number;
  born: number;
  died: number;
  /** The population over time, oldest first; the last point is now. */
  series: Point[];
}

function numbersOf(sim: Simulation): Numbers {
  const s = sim.state;
  const st = s.stats;
  let now = 0;
  for (const a of s.agents) if (a.alive) now++;
  const start = Number.isFinite(st.chronicle?.startPop) ? (st.chronicle?.startPop ?? null) : s.tick === 0 ? now : null;
  const series: Point[] = [];
  // the first sample is taken at the end of the first tick, when children may have been born: the start is what was there before
  if (start !== null) series.push({ tick: 0, population: start });
  for (const x of st.samples) if (x.tick < s.tick && (x.tick > 0 || start === null)) series.push({ tick: x.tick, population: x.population });
  series.push({ tick: s.tick, population: now });
  const older = st.totals.peakPopulation >= now && st.totals.peakPopulation > 0;
  const peak = older ? st.totals.peakPopulation : now;
  const peakTick = older ? st.totals.peakTick : s.tick;
  // the samples are 30 ticks apart and may have missed the true peak, which is counted every tick
  if (older && !series.some((p) => p.population >= peak)) {
    const i = series.findIndex((p) => p.tick >= peakTick);
    if (series[i]?.tick === peakTick) series[i] = { tick: peakTick, population: peak };
    else series.splice(i < 0 ? series.length : i, 0, { tick: peakTick, population: peak });
  }
  return {
    now,
    start: start ?? null,
    peak,
    peakTick,
    born: st.totals.births,
    died: st.totals.deaths,
    series,
  };
}

/** Creatures alive at the last count at or before `tick` (null: before the first count). */
export function populationAt(series: readonly Point[], tick: number): number | null {
  let v: number | null = null;
  for (const p of series) {
    if (p.tick > tick) break;
    v = p.population;
  }
  return v;
}

export interface Flows {
  births: number;
  deaths: number;
  /** Deaths by cause, the most frequent first. */
  causes: [DeathCause, number][];
}

/** Births and deaths after `from`, up to and including `to` (as exact as the samples: a twentieth of a day). */
export function flowsOf(samples: readonly StatsSample[], from: number, to: number): Flows {
  const by = new Map<DeathCause, number>();
  let births = 0;
  let deaths = 0;
  for (const x of samples) {
    if (x.tick <= from) continue;
    if (x.tick > to) break;
    births += x.births;
    deaths += x.deaths;
    for (const c of DEATH_CAUSES) {
      const n = x.deathsByCause?.[c] ?? 0;
      if (n > 0) by.set(c, (by.get(c) ?? 0) + n);
    }
  }
  return { births, deaths, causes: [...by].sort((a, b) => b[1] - a[1]) };
}

/** Everybody who ever died, by cause (exact: samples are merged when the list is full, never dropped). */
export function deathsBy(sim: Simulation, c: DeathCause): number {
  const st = sim.state.stats;
  let n = st.counters.deathsByCause[c] ?? 0;
  for (const x of st.samples) n += x.deathsByCause?.[c] ?? 0;
  return n;
}

/** The deepest fall of the population: from a high to the lowest point after it. */
export function deepestFall(series: readonly Point[]): { from: Point; to: Point } | null {
  let high = series[0];
  let best: { from: Point; to: Point } | null = null;
  for (const p of series) {
    if (p.population >= high.population) high = p;
    else if (!best || high.population - p.population > best.from.population - best.to.population) best = { from: high, to: p };
  }
  return best;
}

// ------------------------------------------------------------------ family records

export interface Family {
  byId: Map<AgentId, LineageRecord>;
  children: Map<AgentId, LineageRecord[]>;
  /** False once old records were dropped (the list is capped): "ever" can no longer be claimed. */
  complete: boolean;
  /** Death of the first creature that is still on record (records of earlier deaths may be gone). */
  firstDeath: number;
}

function familyOf(sim: Simulation): Family {
  const byId = new Map<AgentId, LineageRecord>();
  const children = new Map<AgentId, LineageRecord[]>();
  let firstDeath = Infinity;
  for (const r of sim.state.lineage) {
    byId.set(r.id, r);
    if (r.deathTick >= 0 && r.deathTick < firstDeath) firstDeath = r.deathTick;
    for (const p of new Set(r.parents)) {
      if (p === NONE) continue;
      const arr = children.get(p);
      if (arr) arr.push(r);
      else children.set(p, [r]);
    }
  }
  return { byId, children, complete: sim.state.lineage.length >= sim.state.nextAgentId - 1, firstDeath };
}

/** Living descendants of a creature (children, grandchildren and so on; itself not counted). */
export function livingDescendants(f: Pick<Family, 'children'>, id: AgentId): number {
  const seen = new Set<AgentId>([id]);
  const todo = [id];
  let n = 0;
  while (todo.length) {
    for (const r of f.children.get(todo.pop()!) ?? []) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      todo.push(r.id);
      if (r.deathTick === -1) n++;
    }
  }
  return n;
}

// ------------------------------------------------------------------ one reading of a world

/** Everything the parts of the story share. */
export interface Reading {
  sim: Simulation;
  n: Numbers;
  family: Family;
  events: readonly SimEvent[];
  /** Living members of a tribe, counted now (Tribe.members is refreshed only now and then). */
  members(tribeId: number): number;
  /** Log entries that are already told by some part of the story. */
  used: Set<SimEvent>;
}

export function readWorld(sim: Simulation): Reading {
  const byTribe = new Map<number, number>();
  for (const a of sim.state.agents) if (a.alive) byTribe.set(a.tribeId, (byTribe.get(a.tribeId) ?? 0) + 1);
  return { sim, n: numbersOf(sim), family: familyOf(sim), events: sim.state.events, members: (id) => byTribe.get(id) ?? 0, used: new Set() };
}

/** The last creatures of a world that died out (they died in the same tick). */
export function lastOnes(r: Reading): { tick: number; records: LineageRecord[] } {
  let tick = -1;
  for (const x of r.sim.state.lineage) if (x.deathTick > tick) tick = x.deathTick;
  return { tick, records: tick < 0 ? [] : r.sim.state.lineage.filter((x) => x.deathTick === tick) };
}

/** How a tribe came to its end: its last members died, or they left for another life. Null: no longer known. */
export function tribeEnd(r: Reading, t: Tribe): 'died out' | 'broke up' | null {
  const from = t.extinctTick - 90; // a tribe without members is noticed within 30 ticks
  if (r.sim.state.lineage.some((x) => x.tribeId === t.id && x.deathTick >= from && x.deathTick <= t.extinctTick)) return 'died out';
  return r.family.complete || r.family.firstDeath < from ? 'broke up' : null;
}

/** "3 members", "one member". */
export const members = (n: number): string => (n === 1 ? 'one member' : plural(n, 'member'));

/** Of `n` children: ", both alive today", ", three of them alive today", ", none of them alive today". */
export function aliveOf(n: number, alive: number): string {
  if (n < 1) return '';
  if (alive === n) return n === 1 ? ', alive today' : n === 2 ? ', both alive today' : ', all of them alive today';
  if (alive === 0) return n === 1 ? ', no longer alive' : ', none of them alive today';
  return `, ${count(alive)} of them alive today`;
}
