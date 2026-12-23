// OWNER: story page. "What happened": the few events of a run that mattered most, in plain past-tense sentences.
//  - Events are weighed by what they did (how many lives, how big a change, whose doing), not by when they came.
//  - Known log entries are retold and joined with what became of them ("a drought ... 43 creatures starved before
//    it ended on day 13"). An entry of a shape this file does not know keeps its own words, weighed by its
//    severity and by the lives it names, so new kinds of log entries find their way in by themselves.
//  - Nothing is guessed: what the state does not record is left out.
import { NONE, type AgentId, type DeathCause, type DisasterKind, type SimEvent, type StatsSample, type Tribe } from '../sim/types';
import type { Simulation } from '../sim/simulation';
import { theTribe } from '../sim/social';
import { dayOfTick } from './analytics';
import { fmtInt, plural } from './dom';
import { cap, cleanLog, count, dayLength, deadIn, deathsBy, deepestFall, DIED, firstSentence, flowsOf, HAD_DIED, lastOnes, listOf, members, numberIn, populationAt, readWorld, spanText, timesAsMany, tribeEnd, type Flows, type Reading } from './story-base';

/** One thing that happened, before the choice. */
export interface Beat {
  tick: number;
  /** Beats of one group compete: only so many of each are told (see GROUP_MAX). */
  group: string;
  weight: number;
  text: string;
  /** Shorter wording for when the peak of the population is told as well (it holds the same number). */
  afterPeak?: string;
  /** Disasters and diseases: what it was, how many it cost (null: not known), and whether the user started it. */
  kind?: DisasterKind;
  dead?: number | null;
  you?: boolean;
}

/** Weight of losing `dead` of `pop` creatures: 3 for each percent. */
export const tollWeight = (dead: number | null, pop: number | null): number => (dead && dead > 0 ? Math.min(100, (300 * dead) / Math.max(dead, pop ?? dead, 1)) : 0);

/** The daily summaries of the log ("The past day: 12 born, 3 died"). */
const DAILY = /\b[\d,]+ born, [\d,]+ died\b/i;

// ------------------------------------------------------------------ the start

function openingBeat(r: Reading): Beat[] {
  const { sim, n } = r;
  for (const e of r.events) if (e.tick === 0 && (e.category === 'scenario' || e.category === 'tribe')) r.used.add(e);
  if (n.start === null || n.start <= 0) return [];
  // tribes are numbered as they come: the first ones are all still known when their numbers run from 1 without a gap
  const first = sim.state.tribes.filter((t) => t.foundedTick === 0).sort((a, b) => a.id - b.id);
  const known = first.length ? first[first.length - 1].id === first.length : sim.state.nextTribeId === 1 || sim.state.tribes.some((t) => t.id === 1);
  let text = `${plural(n.start, 'creature')} began this world.`;
  if (known && !first.length) text += sim.config.tribesEnabled ? ' None of them belonged to a tribe yet.' : '';
  else if (known && first.length === 1) text += ` One tribe was there from the start, ${theTribe(first[0])}.`;
  else if (known) text += ` ${cap(count(first.length))} tribes were there from the start${first.length <= 6 ? `: ${listOf(first.map(theTribe))}` : ''}.`;
  return [{ tick: 0, group: 'start', weight: 90, text }];
}

// ------------------------------------------------------------------ rise and fall

/** What the dead of a period died of: "Of the 256 who had died since day 4, most had starved." */
function causeText(f: Flows, since: string): string {
  const [first, second] = f.causes;
  if (!first || f.deaths < 3) return '';
  const who = `${fmtInt(f.deaths)} who had died ${since}`;
  if (first[1] === f.deaths) return `All ${who} had ${HAD_DIED[first[0]]}.`;
  if (first[1] > f.deaths / 2) return `Of the ${who}, most had ${HAD_DIED[first[0]]}.`;
  return second ? `Of the ${who}, ${fmtInt(first[1])} had ${HAD_DIED[first[0]]} and ${fmtInt(second[1])} had ${HAD_DIED[second[0]]}.` : '';
}

function populationBeats(r: Reading): Beat[] {
  const { sim, n, events, used } = r;
  const out: Beat[] = [];
  const dl = dayLength(sim);
  const day = (t: number) => dayOfTick(sim, t);
  const fall = deepestFall(n.series);
  const from = fall?.from.population ?? 0;
  const to = fall?.to.population ?? 0;
  const big = fall !== null && from >= 20 && from - to >= Math.max(8, 0.35 * from);

  if (n.start !== null && n.peak >= 1.1 * n.start && n.peak - n.start >= 5 && n.peakTick > 0) {
    const times = n.peak / Math.max(1, n.start);
    const now = n.now === n.peak || (n.now >= 0.97 * n.peak && sim.state.tick - n.peakTick < dl / 4);
    const than = timesAsMany(times);
    out.push({
      tick: n.peakTick,
      group: 'peak',
      weight: 22 + Math.min(36, 14 * Math.log2(Math.max(1, times))),
      text:
        n.peak >= sim.config.maxAgents
          ? `The world was full: ${fmtInt(n.peak)} creatures, as many as its settings allow.`
          : `More creatures were alive than ever before${now ? '' : ' or since'}: ${fmtInt(n.peak)}${than ? `, ${than} as at the start` : ''}.`,
    });
  }

  if (n.now === 0 && n.died > 0) {
    const end = lastBeat(r);
    out.push(end);
    const half = n.series.find((p) => p.tick > n.peakTick && p.population <= n.peak / 2);
    if (half && n.peak >= 10 && end.tick - half.tick > dl / 4) out.push({ tick: half.tick, group: 'fall', weight: 40, text: `More than half of all creatures were gone: ${fmtInt(half.population)} were left.` });
  } else if (fall && big) {
    const f = flowsOf(sim.state.stats.samples, fall.from.tick, fall.to.tick);
    const left = to === 0 ? 'Nobody was left' : `Only ${plural(to, 'creature')} ${to === 1 ? 'was' : 'were'} left`;
    out.push({
      tick: fall.to.tick,
      group: 'fall',
      weight: 24 + (70 * (from - to) * Math.min(1, from / Math.max(1, n.peak))) / from,
      text: `${left}, down from ${fmtInt(from)} on day ${day(fall.from.tick)}. ${causeText(f, 'since then')}`.trim(),
      afterPeak: from === n.peak && f.deaths >= 3 ? `${left}. ${causeText(f, `since day ${day(fall.from.tick)}`)}` : undefined,
    });
    // the way back up
    let top = fall.to;
    for (const p of n.series) if (p.tick > fall.to.tick && p.population > top.population) top = p;
    if (to > 0 && top.population >= 1.4 * to && top.population - to >= 10 && top.tick !== n.peakTick) {
      out.push({ tick: top.tick, group: 'recovery', weight: 20 + Math.min(20, 10 * Math.log2(top.population / to)), text: `The population had recovered to ${fmtInt(top.population)} creatures.` });
    }
  }

  // the log's own entries about the same rise and fall
  for (const e of events) {
    if (e.category !== 'population' || used.has(e)) continue;
    const crash = /^Population crashed\b/i.test(e.message);
    if (DAILY.test(e.message) || (!crash && /^Population\b/i.test(e.message)) || (/^Extinction\b/i.test(e.message) && (n.now === 0 || to === 0))) used.add(e);
    else if (crash && (n.now === 0 || (fall && big && e.tick >= fall.from.tick && e.tick <= fall.to.tick + dl))) used.add(e);
  }
  return out;
}

/** The end of a world that died out. */
function lastBeat(r: Reading): Beat {
  const { sim, n } = r;
  const last = lastOnes(r);
  const [one] = last.records;
  const by = new Set(last.records.map((x) => x.deathCause));
  const who = last.records.length === 1 ? `${one.name}, the last creature, ${one.deathCause ? DIED[one.deathCause] : 'died'}` : last.records.length > 1 ? (by.size === 1 && by.has('removed') ? `You removed the last ${count(last.records.length)} creatures` : `The last ${count(last.records.length)} creatures died`) : 'The last creature died';
  const [top] = flowsOf([...sim.state.stats.samples, { ...sim.state.stats.counters, tick: sim.state.tick } as StatsSample], -1, Infinity).causes;
  const why = top && n.died > last.records.length + 2 && top[1] > n.died / 2 ? ` Of all ${fmtInt(n.died)} who died in this world, most had ${HAD_DIED[top[0]]}.` : '';
  return { tick: last.tick >= 0 ? last.tick : sim.state.tick, group: 'end', weight: 200, text: `${who}. Nobody was left.${why}` };
}

// ------------------------------------------------------------------ tribes

/** Items in order of time, in groups that each span at most `span` ticks. */
function inSpans<T>(items: readonly T[], tickOf: (x: T) => number, span: number): T[][] {
  const out: T[][] = [];
  for (const x of items) {
    const g = out[out.length - 1];
    if (g && tickOf(x) - tickOf(g[0]) <= span) g.push(x);
    else out.push([x]);
  }
  return out;
}

const names = (ts: readonly Tribe[]): string => (ts.length <= 5 ? listOf(ts.map(theTribe)) : `${listOf(ts.slice(0, 3).map(theTribe)).replace(' and ', ', ')} and ${count(ts.length - 3)} more`);

function tribeBeats(r: Reading): Beat[] {
  const { sim, n, events, used, family } = r;
  const out: Beat[] = [];
  const dl = dayLength(sim);
  const day = (t: number) => dayOfTick(sim, t);
  const near = (t: Tribe, tick: number) => events.filter((e) => e.tribeId === t.id && Math.abs(e.tick - tick) <= 1 && (e.category === 'tribe' || e.category === 'scenario' || e.category === 'intervention'));
  const share = (ts: readonly Tribe[]) => Math.min(1, Math.max(...ts.map((t) => t.peakMembers)) / Math.max(1, n.peak));
  const founder = (t: Tribe): string => family.byId.get(t.founderId)?.name ?? '';
  const tell = (t: Tribe, tick: number) => near(t, tick).forEach((e) => e.category === 'tribe' && used.add(e));
  /** " within two days", when a group of changes did not all come on one day. */
  const within = (ticks: number[]): string => {
    const days = day(ticks[ticks.length - 1]) - day(ticks[0]) + 1;
    return days > 1 ? ` within ${count(days)} days` : '';
  };

  // tribes that came together by themselves (not brought in by the experiment or by the user)
  const formed = sim.state.tribes
    .filter((t) => t.foundedTick > 0 && t.parentTribeId === NONE && !near(t, t.foundedTick).some((e) => e.category !== 'tribe'))
    .sort((a, b) => a.foundedTick - b.foundedTick || a.id - b.id);
  if (formed.length && formed[0].id === 1) {
    const t = formed[0];
    const others = near(t, t.foundedTick).map((e) => numberIn(/(\d+) others/.exec(e.message)?.[1])).find(Number.isFinite);
    const soon = formed.filter((x) => x !== t && x.foundedTick - t.foundedTick <= 3 * dl);
    let text = founder(t) ? `${founder(t)} ${others ? `gathered ${count(others)} others and founded` : 'founded'} the first tribe, ${theTribe(t)}.` : `The first tribe formed, ${theTribe(t)}.`;
    if (soon.length) text += ` ${cap(count(soon.length))} more ${soon.length === 1 ? 'tribe' : 'tribes'} followed by day ${day(soon[soon.length - 1].foundedTick)}.`;
    out.push({ tick: t.foundedTick, group: 'founding', weight: 38, text });
    for (const x of [t, ...soon]) {
      formed.splice(formed.indexOf(x), 1);
      tell(x, x.foundedTick);
    }
  }
  for (const g of inSpans(formed, (t) => t.foundedTick, 1.5 * dl)) {
    const text = g.length > 1 ? `${cap(count(g.length))} new tribes formed${within(g.map((t) => t.foundedTick))}: ${names(g)}.` : founder(g[0]) ? `${founder(g[0])} founded a new tribe, ${theTribe(g[0])}.` : `A new tribe formed, ${theTribe(g[0])}.`;
    out.push({ tick: g[0].foundedTick, group: 'founding', weight: 12 + 3 * Math.min(5, g.length) + 24 * share(g), text });
    for (const x of g) tell(x, x.foundedTick);
  }

  // tribes that split off from another one
  const splits = sim.state.tribes.filter((t) => t.parentTribeId !== NONE).sort((a, b) => a.foundedTick - b.foundedTick || a.id - b.id);
  for (const g of inSpans(splits, (t) => t.foundedTick, 1.5 * dl)) {
    const [t] = g;
    const parent = sim.getTribe(t.parentTribeId);
    let text: string;
    if (g.length === 1) {
      const group = near(t, t.foundedTick).map((e) => numberIn(/\((\d[\d,]*) members/i.exec(e.message)?.[1])).find(Number.isFinite);
      text = `${group ? `A group of ${group}` : 'A group'} left ${parent ? theTribe(parent) : 'their tribe'} and became a tribe of its own, ${theTribe(t)}${founder(t) ? `, led by ${founder(t)}` : ''}.`;
    } else {
      const one = new Set(g.map((x) => x.parentTribeId)).size === 1;
      text = `${cap(count(g.length))} groups left ${one ? (parent ? theTribe(parent) : 'their tribe') : 'their tribes'}${within(g.map((x) => x.foundedTick))} and became tribes of their own: ${names(g)}.`;
    }
    out.push({ tick: t.foundedTick, group: 'founding', weight: 24 + 4 * Math.min(4, g.length) + 14 * share(g), text });
    for (const x of g) {
      tell(x, x.foundedTick);
      // a tribe and its daughter begin as allies: that is part of the split
      for (const e of events) if (e.category === 'tribe' && /^Alliance\b/i.test(e.message) && e.message.includes(x.name) && e.tick >= x.foundedTick && e.tick - x.foundedTick < dl / 2) used.add(e);
    }
  }

  // when there were most tribes (only when every tribe is still on the list)
  if (sim.state.tribes.length === sim.state.nextTribeId - 1) {
    const turns = sim.state.tribes.flatMap((t) => [{ tick: t.foundedTick, by: 1 }, ...(t.extinctTick === -1 ? [] : [{ tick: t.extinctTick, by: -1 }])]).sort((a, b) => a.tick - b.tick || b.by - a.by);
    let k = 0;
    let most = 0;
    let at = 0;
    for (const x of turns) {
      k += x.by;
      if (k > most) {
        most = k;
        at = x.tick;
      }
    }
    if (most >= 5 && at > 0) out.push({ tick: at, group: 'tribes', weight: 14 + Math.min(14, most), text: `There were ${count(most)} tribes, more than ever before${k < most ? ' or since' : ''}.` });
  }

  // tribes that are gone
  const end = n.now === 0 ? lastOnes(r).tick : Infinity;
  for (const t of sim.state.tribes) if (t.extinctTick >= end) tell(t, t.extinctTick); // they ended with their world
  const gone = sim.state.tribes.filter((t) => t.extinctTick !== -1 && t.extinctTick < end).sort((a, b) => a.extinctTick - b.extinctTick || a.id - b.id);
  for (const g of inSpans(gone, (t) => t.extinctTick, 1.5 * dl)) {
    const bySize = [...g].sort((a, b) => b.peakMembers - a.peakMembers);
    const [t] = bySize;
    const ends = new Set(g.map((x) => tribeEnd(r, x)));
    const how = ends.size === 1 ? [...ends][0] : null;
    let text: string;
    if (g.length > 1) text = `${cap(count(g.length))} tribes ${how ?? 'came to an end'}${within(g.map((x) => x.extinctTick))}: ${names(bySize)}.`;
    else {
      const size = t.peakMembers > 1 ? `${members(t.peakMembers)} at their largest` : '';
      text = `${cap(theTribe(t))} ${how === 'broke up' ? 'broke up when the last members left' : (how ?? 'came to an end')}. `;
      text += t.foundedTick === 0 ? `They had been there from the start${size ? ` and had ${size}` : ''}.` : `They had lasted ${spanText(sim, t.extinctTick - t.foundedTick)}${size ? ` and had ${size}` : ''}.`;
    }
    out.push({ tick: g[0].extinctTick, group: 'gone', weight: 20 + 6 * Math.min(5, g.length - 1) + 60 * share(g) + (g.some((x) => x.foundedTick === 0) ? 10 : 0), text });
    for (const x of g) tell(x, x.extinctTick);
  }
  return out;
}

// ------------------------------------------------------------------ wars

const WAR = /^War: (.+?) and (.+?) (?:are now at war|went to war|have gone to war)\b/i;
const PEACE = /^Peace: (.+?) and (.+?) (?:have ended|ended|made peace|have made peace)\b/i;
const pairKey = (a: number, b: number): number => Math.min(a, b) * 1048576 + Math.max(a, b);

function warBeats(r: Reading): Beat[] {
  const { sim, n, events, used } = r;
  const day = (t: number) => dayOfTick(sim, t);
  interface War {
    a: string;
    b: string;
    tick: number;
    /** Tick of the peace, or -1. */
    peace: number;
  }
  const wars: War[] = [];
  const same = (w: War, a: string, b: string) => (w.a === a && w.b === b) || (w.a === b && w.b === a);
  for (const e of events) {
    if (e.category !== 'conflict') continue;
    const w = WAR.exec(e.message);
    const p = w ? null : PEACE.exec(e.message);
    if (w) {
      const before = wars.find((x) => same(x, w[1], w[2]) && (x.peace === -1 || e.tick - x.peace < dayLength(sim)));
      if (before) before.peace = -1; // it broke out again at once: one war
      else wars.push({ a: w[1], b: w[2], tick: e.tick, peace: -1 });
      used.add(e);
    } else if (p) {
      const open = wars.find((x) => same(x, p[1], p[2]) && x.peace === -1);
      if (open) {
        open.peace = e.tick;
        used.add(e);
      }
    }
  }
  const tribe = (label: string): Tribe | undefined => sim.state.tribes.find((t) => theTribe(t).toLowerCase() === label.toLowerCase());
  const size = (w: War): number => Math.min(1, ((tribe(w.a)?.peakMembers ?? 0) + (tribe(w.b)?.peakMembers ?? 0)) / Math.max(1, n.peak));
  const now = new Set(sim.state.diplomacy?.wars ?? []);
  /** What became of a war, as far as it is known. */
  const ending = (w: War): string => {
    const a = tribe(w.a);
    const b = tribe(w.b);
    const lost = [a, b].filter((t): t is Tribe => t !== undefined && t.extinctTick !== -1).sort((x, y) => x.extinctTick - y.extinctTick)[0];
    if (w.peace !== -1) return day(w.peace) === day(w.tick) ? ' They made peace the same day.' : ` They made peace on day ${day(w.peace)}.`;
    if (lost) return ` It lasted until day ${day(lost.extinctTick)}, when ${theTribe(lost)} were gone.`;
    return a && b && now.has(pairKey(a.id, b.id)) ? (w.tick === 0 ? ' They still are.' : ' They are still at war.') : '';
  };
  const out: Beat[] = [];
  const left = [...wars];
  while (left.length) {
    // one tribe at war with several others is one story
    const foes = new Map<string, number>();
    for (const w of left) for (const x of [w.a, w.b]) foes.set(x, (foes.get(x) ?? 0) + 1);
    const [hub, k] = [...foes].sort((x, y) => y[1] - x[1])[0];
    const mine = k > 1 ? left.filter((w) => w.a === hub || w.b === hub) : [left[0]];
    for (const w of mine) left.splice(left.indexOf(w), 1);
    const [w] = mine;
    if (mine.length > 1) {
      const h = tribe(hub);
      const foe = (x: War) => (x.a === hub ? x.b : x.a);
      const first = mine.filter((x) => day(x.tick) === day(w.tick));
      const later = mine.filter((x) => !first.includes(x));
      const more = !later.length ? '' : later.length <= 3 ? `, and later with ${listOf(later.map((x) => `${foe(x)} (day ${day(x.tick)})`))}` : `, and later with ${count(later.length)} other tribes`;
      const until = h && h.extinctTick !== -1 ? ` By day ${day(h.extinctTick)} ${theTribe(h)} were gone.` : '';
      out.push({ tick: w.tick, group: 'war', weight: 34 + 24 * Math.max(...mine.map(size)) + 3 * Math.min(4, mine.length), text: `${cap(hub)} ${w.tick === 0 ? `were at war with ${listOf(first.map(foe))} from the start` : `went to war with ${listOf(first.map(foe))}`}${more}.${until}` });
    } else out.push({ tick: w.tick, group: 'war', weight: 30 + 34 * size(w), text: `${cap(w.a)} and ${w.b} ${w.tick === 0 ? 'were at war from the start' : 'went to war'}.${ending(w)}` });
  }
  return out;
}

// ------------------------------------------------------------------ disasters and disease

const KIND_WORDS: [RegExp, DisasterKind][] = [
  [/meteor/i, 'meteor'],
  [/plague|contagious/i, 'plague'],
  [/drought|rain fails|dry season/i, 'drought'],
  [/blight/i, 'blight'],
  [/cold snap|frost/i, 'coldsnap'],
  [/abundance|bloom|harvest|rain returns/i, 'bloom'],
];
export const disasterKindOf = (t: string): DisasterKind | null => KIND_WORDS.find(([re]) => re.test(t))?.[1] ?? null;
export const DISASTER_NOUN: Record<DisasterKind, string> = { drought: 'drought', blight: 'blight', bloom: 'time of plenty', plague: 'plague', meteor: 'meteor', coldsnap: 'cold snap' };

/** Where a point is, in plain words: "the north-west", "the center of the island". */
export function placeOf(sim: Simulation, x: number, y: number): string {
  const fx = x / Math.max(1, sim.worldW);
  const fy = y / Math.max(1, sim.worldH);
  const ns = fy < 1 / 3 ? 'north' : fy > 2 / 3 ? 'south' : '';
  const ew = fx < 1 / 3 ? 'west' : fx > 2 / 3 ? 'east' : '';
  return ns && ew ? `the ${ns}-${ew}` : ns || ew ? `the ${ns || ew}` : 'the center of the island';
}

export type DisasterBeat = Beat & Required<Pick<Beat, 'kind' | 'dead' | 'you'>>;

const OVER = /\b(?:is|are) over\b|no longer contagious|\bended\b/i;

/** Disasters: the log's start entry joined with its end entry (both carry the same place). */
export function disasterBeats(r: Reading): DisasterBeat[] {
  const { sim, n, events, used } = r;
  const out: DisasterBeat[] = [];
  const list = events.filter((e) => (e.category === 'disaster' || e.category === 'disease') && e.x !== undefined && e.y !== undefined);
  for (const e of list) {
    if (used.has(e) || OVER.test(e.message)) continue;
    const kind = disasterKindOf(e.message);
    if (!kind) continue;
    const { x, y } = e as { x: number; y: number };
    const end = list.find((o) => o.tick > e.tick && o.x === x && o.y === y && OVER.test(o.message) && disasterKindOf(o.message) === kind && !used.has(o));
    used.add(e);
    if (end) used.add(end);
    const active = sim.state.disasters.find((d) => d.active && d.x === x && d.y === y && d.kind === kind);
    const you = /^You\b/.test(e.message) || sim.state.interventionLog.some((i) => i.tick === e.tick && i.intervention.kind === 'disaster' && i.intervention.disaster === kind);
    const whole = /whole|everywhere|across the island/i.test(e.message);
    const place = whole ? 'the whole island' : placeOf(sim, x, y);
    const there = whole ? '' : ' there';
    const strength = /\bsevere\b/i.test(e.message) ? 'severe ' : /\bmild\b/i.test(e.message) ? 'mild ' : '';
    const pop = populationAt(n.series, e.tick - 1) ?? populationAt(n.series, e.tick);
    let dead = kind === 'meteor' ? deadIn(e.message) : end ? deadIn(end.message) : active ? (active.deaths ?? 0) : null;
    if (kind === 'bloom') dead = null;
    const noun = DISASTER_NOUN[kind];
    let text: string;
    if (kind === 'meteor') {
      const hurt = numberIn(/(\d[\d,]*) injured/i.exec(e.message)?.[1]);
      const cost = dead === null ? '' : dead > 0 ? ` It killed ${plural(dead, 'creature')}${hurt > 0 ? ` and injured ${fmtInt(hurt)}` : ''}.` : hurt > 0 ? ` It killed nobody, but it injured ${fmtInt(hurt)}.` : ' It hurt nobody.';
      text = `${you ? 'You dropped a meteor on' : 'A meteor struck'} ${place}.${cost}`;
    } else {
      const lost = kind === 'plague' ? 'died of disease' : 'starved';
      const until = end ? `it ended on day ${dayOfTick(sim, end.tick)}` : '';
      if (kind === 'bloom') text = you ? `You made food grow in plenty in ${place}.` : `Food grew in plenty in ${place}.`;
      else if (kind === 'plague') text = `${you ? 'You started a plague' : 'A plague broke out'} in ${place}.`;
      else text = you ? `You started a ${strength}${noun} in ${place}.` : `A ${strength}${noun} came over ${place}.`;
      if (dead) text += until ? ` ${plural(dead, 'creature')} ${lost}${there} before ${until}.` : ` It is not over yet, and ${plural(dead, 'creature')} ${dead === 1 ? 'has' : 'have'} ${lost}${there} so far.`;
      else if (until && kind !== 'bloom') text += dead === 0 ? ` ${cap(until)}, and nobody${there} ${lost}.` : ` ${cap(until)}.`;
      else if (active) text += ' It is not over yet.';
    }
    const weight = dead ? (e.severity === 'major' ? 20 : 14) + tollWeight(dead, pop) : kind === 'bloom' ? 9 : you ? 12 : whole ? 14 : 8;
    out.push({ tick: e.tick, group: 'disaster', weight, text, kind, dead, you });
  }
  // an end whose beginning the log no longer holds
  for (const e of list) if (OVER.test(e.message) && !used.has(e) && !deadIn(e.message)) used.add(e);
  return out;
}

/** Epidemics: how it began, how many were ill at once, how many died. Takes the outbreak it grew from out of `disasters`. */
function epidemicBeats(r: Reading, disasters: DisasterBeat[]): Beat[] {
  const { sim, n, events, used } = r;
  const out: Beat[] = [];
  const spreading = events.filter((e) => e.category === 'disease' && /^(Epidemic|Pandemic)\b/i.test(e.message) && /\d infected/i.test(e.message));
  const over = events.filter((e) => e.category === 'disease' && /^The (epidemic|pandemic) is over\b/i.test(e.message));
  const tell = (tick: number, dead: number, ill: number, end: number | null) => {
    for (const e of spreading) if (e.tick >= tick && e.tick <= (end ?? Infinity)) used.add(e);
    const from = [...disasters].reverse().find((b) => b.kind === 'plague' && b.tick <= tick && tick - b.tick < 1.5 * dayLength(sim));
    if (from) disasters.splice(disasters.indexOf(from), 1);
    const at = from?.tick ?? tick;
    const pop = populationAt(n.series, at);
    const close = end === null ? `, and it is not over yet: ${dead ? `${fmtInt(dead)} have died so far` : 'nobody has died so far'}.` : dead ? `. ${fmtInt(dead)} died before it was over on day ${dayOfTick(sim, end)}.` : ', but nobody died of it.';
    out.push({
      tick: at,
      group: 'disease',
      weight: 22 + tollWeight(dead, pop) + Math.min(14, (40 * ill) / Math.max(1, pop ?? ill)),
      text: `${from ? firstSentence(from.text) : 'A disease spread.'} At its worst ${plural(ill, 'creature')} ${ill === 1 ? 'was' : 'were'} ill at once${close}`,
      kind: 'plague',
      dead,
      you: from?.you ?? false,
    });
  };
  let after = -1;
  for (const e of over) {
    const ill = numberIn(/peak (\d[\d,]*)/i.exec(e.message)?.[1]);
    const dead = deadIn(e.message);
    if (!Number.isFinite(ill) || dead === null) continue;
    const start = spreading.find((s) => s.tick > after && s.tick <= e.tick);
    after = e.tick;
    used.add(e);
    tell(start?.tick ?? e.tick, dead, ill, e.tick);
  }
  const open = spreading.find((s) => s.tick > after);
  const st = sim.state.epidemic;
  if (st?.active && open) tell(open.tick, st.deaths, st.peak, null);
  return out;
}

// ------------------------------------------------------------------ what the user did

/** Actions that belong among the events: they explain a step in the numbers (disasters are told above). */
function userBeats(r: Reading): Beat[] {
  const { n, events, used } = r;
  const out: Beat[] = [];
  const end = n.now === 0 ? lastOnes(r).tick : Infinity;
  for (const e of events) {
    if (e.category !== 'intervention' || used.has(e) || e.tick === 0 || e.tick >= end) continue; // the end itself is told by lastBeat
    const pop = populationAt(n.series, e.tick - 1) ?? populationAt(n.series, e.tick) ?? n.peak;
    const add = (weight: number, text: string) => out.push({ tick: e.tick, group: 'you', weight, text, you: true });
    const num = (re: RegExp) => numberIn(re.exec(e.message)?.[1]);
    const gone = num(/^(?:You )?removed (\d[\d,]*) creature/i);
    const came = num(/^(?:You )?(?:spawned|added) (\d[\d,]*) creature/i);
    const trapped = num(/(\d[\d,]*) (?:creatures? )?trapped and killed/i);
    if (gone > 0) add(12 + tollWeight(gone, pop), `You removed ${plural(gone, 'creature')}.`);
    else if (came > 0) {
      const tribe = / founding (the .+?)(?: \(|\.?$)/i.exec(e.message)?.[1];
      add(12 + Math.min(60, (150 * came) / Math.max(1, pop)), `You added ${plural(came, 'creature')}${tribe ? `, and they founded ${tribe}` : ''}.`);
    } else if (trapped > 0) add(12 + tollWeight(trapped, pop), `You changed the land, and ${plural(trapped, 'creature')} died because of it.`);
    else if (/^(.+?) was (?:smitten|killed by you)/i.test(e.message)) add(13, `You killed ${/^(.+?) was /i.exec(e.message)![1]}.`);
  }
  return out;
}

// ------------------------------------------------------------------ everything else in the log

function ordinal(n: number): string {
  const t = n % 100;
  return `${n}${t >= 11 && t <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
}

/** Main verbs of scripted notes, for a list that is told in the past tense. */
const PAST: Record<string, string> = { appears: 'appeared', arrives: 'arrived', begins: 'began', breaks: 'broke', brings: 'brought', comes: 'came', crosses: 'crossed', fails: 'failed', hits: 'hit', returns: 'returned', slows: 'slowed', spreads: 'spread', strikes: 'struck' };
const inPast = (t: string): string => t.replace(new RegExp(`\\b(?:${Object.keys(PAST).join('|')})\\b`), (v) => PAST[v]);

/** How known entries read in the story, and how much they weigh in a young world and later. */
const RETELL: [RegExp, (m: RegExpExecArray) => string, number, number?][] = [
  [/^First birth: (.+?) is born to (.+?) and (.+?), the first child\b/i, (m) => `The first child of this world was born: ${m[1]}, to ${m[2]} and ${m[3]}.`, 40, 15],
  [/^First birth\b/i, () => 'The first child of this world was born.', 40, 15],
  [/^First death from hunger: (.+?) starved/i, (m) => `${m[1]} starved, the first creature to die of hunger.`, 18, 9],
  [/^First death in a fight: (.+?) was killed/i, (m) => `${m[1]} was killed, the first to die in a fight.`, 18, 9],
  [/^First death from disease: (.+?) died/i, (m) => `${m[1]} was the first to die of disease.`, 16, 8],
  [/^First blood: (.+?) of (the .+?) killed (.+?) of (the .+?)\.?$/i, (m) => `${m[1]} of ${m[2]} killed ${m[3]} of ${m[4]}, the first killing between the two tribes.`, 16, 11],
  [/^Generation 2\b/i, () => "The founders' first grandchildren were born.", 20, 8],
  [/^Generation (\d+) reached with the birth of (.+?), child of (.+?)\.?$/i, (m) => `${m[2]}, child of ${m[3]}, was the first of the ${ordinal(Number(m[1]))} generation.`, 15],
  [/^Generation (\d+) reached/i, (m) => `The first of the ${ordinal(Number(m[1]))} generation was born.`, 13],
  [/^(.+?) has now killed (\d+) others/i, (m) => `${m[1]} had now killed ${count(Number(m[2]))} others.`, 22],
  [/^(.+?) has had (\d+) children/i, (m) => `${m[1]} had a ${ordinal(Number(m[2]))} child.`, 13],
  [/^(.+?) have grown to ([\d,]+) members/i, (m) => `${cap(m[1])} had grown to ${m[2]} members.`, 9],
  [/^Alliance: (.+?) and (.+?) have become allies/i, (m) => `${cap(m[1])} and ${m[2]} became allies.`, 12],
  [/^The alliance between (.+?) and (.+?) has lapsed/i, (m) => `${cap(m[1])} and ${m[2]} were allies no longer.`, 5],
  [/^Peace: (.+?) and (.+?) have ended their war/i, (m) => `${cap(m[1])} and ${m[2]} made peace.`, 18],
  [/^Population crashed from ([\d,]+) to ([\d,]+)/i, (m) => `The population crashed from ${m[1]} creatures to ${m[2]} within hours.`, 26],
  [/^Extinction\b/i, () => 'The last creature died. For a while nobody lived in this world.', 90],
];

/** Firsts that began what most creatures died of in the end. */
const FIRST_OF: [RegExp, DeathCause][] = [
  [/^First death from hunger\b/i, 'starvation'],
  [/^First death in a fight\b/i, 'combat'],
  [/^First death from disease\b/i, 'disease'],
];

function otherBeats(r: Reading): Beat[] {
  const { sim, n, events, used } = r;
  const out: Beat[] = [];
  const young = sim.state.tick < 2.2 * dayLength(sim);
  /** Causes that took more than a quarter of all who died. */
  const grave = new Set(FIRST_OF.filter(([, c]) => n.died >= 10 && deathsBy(sim, c) > n.died / 4).map(([re]) => re));

  // raids: the log has one entry a day for each pair of tribes, so they are counted by day
  const raids = new Map<number, SimEvent[]>();
  for (const e of events) {
    if (used.has(e) || e.tribeId === undefined || !/\b(?:plundered|raided|robbed)\b/i.test(e.message)) continue;
    used.add(e);
    const list = raids.get(e.tribeId);
    if (list) list.push(e);
    else raids.set(e.tribeId, [e]);
  }
  for (const [id, list] of raids) {
    const t = sim.getTribe(id);
    if (!t) continue;
    const days = new Set(list.map((e) => dayOfTick(sim, e.tick))).size;
    out.push({ tick: list[0].tick, group: 'raid', weight: 11 + Math.min(12, 2 * days), text: days > 1 ? `${cap(theTribe(t))} began to rob the camps of other tribes. They did so on at least ${count(days)} days.` : `${cap(theTribe(t))} robbed the camp of another tribe.` });
  }

  for (const e of events) {
    if (used.has(e) || e.category === 'intervention' || e.category === 'scenario' || DAILY.test(e.message)) continue;
    // the turn of the seasons and the drift of single genes are not events of a story
    if ((e.category === 'environment' && e.severity !== 'major') || /^Average\b/i.test(e.message)) continue;
    const known = RETELL.find(([re]) => re.test(e.message));
    if (known) {
      const [re, say, early, late] = known;
      const group = e.category === 'record' || e.category === 'evolution' ? 'record' : e.category === 'population' ? 'first' : e.category;
      const more = (e.severity === 'major' && e.category === 'conflict' ? 8 : 0) + ([...grave].some((g) => g.test(e.message)) ? 14 : 0);
      out.push({ tick: e.tick, group, weight: (young ? early : (late ?? early)) + more, text: say(re.exec(e.message)!) });
      continue;
    }
    const text = inPast(cleanLog(e.message));
    if (!/^[A-Z0-9].*[a-z]/.test(text)) continue; // no sentence
    const base = e.severity === 'major' ? 26 : e.severity === 'bad' ? 15 : e.severity === 'good' ? 13 : 8;
    // entries that begin alike are of one kind and compete with each other
    out.push({ tick: e.tick, group: `log:${e.category}:${text.split(' ').slice(0, 2).join(' ')}`, weight: base + tollWeight(deadIn(text), populationAt(n.series, e.tick)), text });
  }
  return out;
}

// ------------------------------------------------------------------ the choice

/** At most this many events of a group are told (others: 2). */
const GROUP_MAX: Record<string, number> = { disaster: 3, record: 1, raid: 1, tribe: 1 };
export const EVENTS_MIN = 6;
export const EVENTS_MAX = 10;
/** From this weight on an event is worth telling even when enough others are chosen. */
const WORTH = 24;
/** Below this weight nothing is told, however short the list. */
const LEAST = 8;

/** The events to tell: the weightiest first until the list is full, then in order of time. */
export function chooseBeats(beats: readonly Beat[], min = EVENTS_MIN, max = EVENTS_MAX): Beat[] {
  const taken = new Map<string, number>();
  const out: Beat[] = [];
  for (const b of [...beats].sort((x, y) => y.weight - x.weight || x.tick - y.tick)) {
    if (out.length >= max || b.weight < (out.length < min ? LEAST : WORTH)) break;
    const k = taken.get(b.group) ?? 0;
    if (k >= (GROUP_MAX[b.group] ?? 2) || out.some((o) => o.text === b.text)) continue;
    taken.set(b.group, k + 1);
    out.push(b);
  }
  const peak = taken.has('peak');
  const last = (b: Beat): number => (b.group === 'end' ? 1 : 0);
  return out.map((b) => (peak && b.afterPeak ? { ...b, text: b.afterPeak } : b)).sort((x, y) => x.tick - y.tick || last(x) - last(y) || y.weight - x.weight);
}

/** Everything that happened in a world as far as its state records it, each with its weight, in no order. */
export function worldBeats(sim: Simulation, r: Reading = readWorld(sim)): Beat[] {
  const start = openingBeat(r);
  const population = populationBeats(r);
  const tribes = tribeBeats(r);
  const wars = warBeats(r);
  const disasters = disasterBeats(r);
  const epidemics = epidemicBeats(r, disasters);
  return [...start, ...population, ...tribes, ...wars, ...epidemics, ...disasters, ...userBeats(r), ...otherBeats(r)];
}

/** Used by the life pages: the name a creature had, or a neutral word. */
export const nameOf = (r: Reading, id: AgentId): string => r.family.byId.get(id)?.name ?? 'a creature';
