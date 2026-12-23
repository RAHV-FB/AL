// OWNER: story page. "What happened": the few events of a run that mattered most, in plain past-tense sentences.
//  - Events are weighed by what they did (how many lives, how big a change, whose doing), not by when they came.
//  - Known log entries are retold and joined with what became of them ("a drought ... 43 creatures starved before
//    it ended on day 13"). An entry of a shape this file does not know keeps its own words, weighed by its
//    severity and by the lives it names, so new kinds of log entries find their way in by themselves.
//  - Nothing is guessed: what the state does not record is left out.
import { placeName } from '../sim/logtext';
import { NONE, type DeathCause, type Disaster, type DisasterKind, type SimEvent, type StatsSample, type Tribe, type TribeId } from '../sim/types';
import type { Simulation } from '../sim/simulation';
import { theTribe } from '../sim/social';
import { dayOfTick } from './analytics';
import { fmtInt, plural } from './dom';
import { bySender, whoDid } from './sender';
import { cap, cleanLog, count, dayLength, deadIn, deathsBy, deepestFall, doer, firstSentence, flowsOf, HAD_DIED, howDied, howMany, lastOnes, listOf, members, numberIn, populationAt, readWorld, spanText, timesAsMany, tribeEnd, type Flows, type Reading } from './story-base';

/** One thing that happened, before the choice. */
export interface Beat {
  tick: number;
  /** Beats of one group compete: only so many of each are told (see GROUP_MAX). */
  group: string;
  weight: number;
  text: string;
  /** Shorter wording for when the peak of the population is told as well (it holds the same number). */
  afterPeak?: string;
  /** The same as news of this very moment, for the headline of a picture (headlineNow). */
  news?: string;
  /** The tribes whose end this tells. */
  gone?: TribeId[];
  /** The text without the end of a tribe, for when an event of its own tells of it. */
  bare?: { gone: TribeId; text: string };
  /** Disasters: the entry of the log it begins with, which says what came first of several in one moment. */
  entry?: number;
  /** Disasters and diseases: what it was, and how many it cost (null: not known). */
  kind?: DisasterKind;
  dead?: number | null;
  /** Somebody did it: the user, or (`sender`) the maker of the link this world came as. */
  you?: boolean;
  sender?: boolean;
}

/** Weight of losing `dead` of `pop` creatures: 3 for each percent. */
export const tollWeight = (dead: number | null, pop: number | null): number => (dead && dead > 0 ? Math.min(100, (300 * dead) / Math.max(dead, pop ?? dead, 1)) : 0);

/** The daily summaries of the log ("The past day: 12 born, 5 added, 3 died"). */
const DAILY = /^The (?:first hours|past (?:[\d.]+ )?days?):|\b[\d,]+ born, /i;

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

/** What the dead of a period died of: "Of the 256 who had died since day 4, most had starved." `now`: "who have died ..., most have starved". */
function causeText(sim: Simulation, f: Flows, since: string, now = false): string {
  const died = (c: DeathCause): string => howMany(sim, HAD_DIED, c);
  const [first, second] = f.causes;
  if (!first || f.deaths < 3) return '';
  const had = now ? 'have' : 'had';
  const who = `${fmtInt(f.deaths)} who ${had} died ${since}`;
  if (first[1] === f.deaths) return `All ${who} ${had} ${died(first[0])}.`;
  if (first[1] > f.deaths / 2) return `Of the ${who}, most ${had} ${died(first[0])}.`;
  return second ? `Of the ${who}, ${fmtInt(first[1])} ${had} ${died(first[0])} and ${fmtInt(second[1])} ${had} ${died(second[0])}.` : '';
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

  const now = n.now === n.peak || (n.now >= 0.97 * n.peak && sim.state.tick - n.peakTick < dl / 4);
  // in its first days a growing world has a new record every hour: none of them is an event
  const fresh = now && sim.state.tick < 3 * dl && n.peak < sim.config.maxAgents;
  if (!fresh && n.start !== null && n.peak >= 1.1 * n.start && n.peak - n.start >= 5 && n.peakTick > 0) {
    const times = n.peak / Math.max(1, n.start);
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
      text: `${left}, down from ${fmtInt(from)} on day ${day(fall.from.tick)}. ${causeText(sim, f, 'since then')}`.trim(),
      afterPeak: from === n.peak && f.deaths >= 3 ? `${left}. ${causeText(sim, f, `since day ${day(fall.from.tick)}`)}` : undefined,
      news: n.now > 0 && n.now <= 1.1 * to ? `Only ${plural(n.now, 'creature')} ${n.now === 1 ? 'is' : 'are'} left, down from ${fmtInt(from)} on day ${day(fall.from.tick)}. ${causeText(sim, flowsOf([...sim.state.stats.samples, { ...sim.state.stats.counters, tick: sim.state.tick } as StatsSample], fall.from.tick, sim.state.tick), 'since then', true)}`.trim() : undefined,
    });
    // the way back up
    let top = fall.to;
    for (const p of n.series) if (p.tick > fall.to.tick && p.population > top.population) top = p;
    if (to > 0 && top.population >= 1.4 * to && top.population - to >= 10 && top.tick !== n.peakTick) {
      const news = n.now >= 0.9 * top.population ? `The population has recovered to ${fmtInt(n.now)} creatures, from ${fmtInt(to)} on day ${day(fall.to.tick)}.` : undefined;
      out.push({ tick: top.tick, group: 'recovery', weight: 20 + Math.min(20, 10 * Math.log2(top.population / to)), text: `The population had recovered to ${fmtInt(top.population)} creatures.`, news });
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
  const who = last.records.length === 1 ? `${one.name}, the last creature, ${howDied(sim, one)}` : last.records.length > 1 ? (by.size === 1 && by.has('removed') ? `${cap(doer(bySender(sim, last, 'remove')))} removed the last ${count(last.records.length)} creatures` : `The last ${count(last.records.length)} creatures died`) : 'The last creature died';
  const [top] = flowsOf([...sim.state.stats.samples, { ...sim.state.stats.counters, tick: sim.state.tick } as StatsSample], -1, Infinity).causes;
  const why = top && n.died > last.records.length + 2 && top[1] > n.died / 2 ? ` Of all ${fmtInt(n.died)} who died in this world, most had ${howMany(sim, HAD_DIED, top[0])}.` : '';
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

const names = (ts: readonly Tribe[]): string => (ts.length <= 5 ? listOf(ts.map(theTribe)) : `${ts.slice(0, 3).map(theTribe).join(', ')} and ${count(ts.length - 3)} more`);

function tribeBeats(r: Reading): Beat[] {
  const { sim, n, events, used, family } = r;
  const out: Beat[] = [];
  const dl = dayLength(sim);
  const day = (t: number) => dayOfTick(sim, t);
  const near = (t: Tribe, tick: number) => events.filter((e) => e.tribeId === t.id && Math.abs(e.tick - tick) <= 1 && (e.category === 'tribe' || e.category === 'scenario' || e.category === 'environment' || e.category === 'intervention'));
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
    const until = day((soon[soon.length - 1] ?? t).foundedTick);
    if (soon.length) text += ` ${cap(count(soon.length))} more ${soon.length === 1 ? 'tribe' : 'tribes'} followed ${until === day(t.foundedTick) ? 'the same day' : soon.length === 1 ? `on day ${until}` : `by day ${until}`}.`;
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
      const group = near(t, t.foundedTick).map((e) => numberIn(/[(:] ?(\d[\d,]*) members/i.exec(e.message)?.[1])).find(Number.isFinite);
      text = `${group ? `A group of ${group}` : 'A group'} left ${parent ? theTribe(parent) : 'their tribe'} and became a tribe of its own, ${theTribe(t)}${founder(t) ? `, led by ${founder(t)}` : ''}.`;
    } else {
      const one = new Set(g.map((x) => x.parentTribeId)).size === 1;
      text = `${cap(count(g.length))} groups left ${one ? (parent ? theTribe(parent) : 'their tribe') : 'their tribes'}${within(g.map((x) => x.foundedTick))} and became tribes of their own: ${names(g)}.`;
    }
    out.push({ tick: t.foundedTick, group: 'founding', weight: 24 + 4 * Math.min(4, g.length) + 14 * share(g), text });
    for (const x of g) {
      tell(x, x.foundedTick);
      // a tribe and its daughter begin as allies: that is part of the split
      for (const e of events) if (e.category === 'tribe' && /^Alliance\b/i.test(e.message) && (e.tribeId === x.id || (e.tribes ? e.tribes.includes(x.id) : e.message.includes(theTribe(x)))) && e.tick >= x.foundedTick && e.tick - x.foundedTick < dl / 2) used.add(e);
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
    if (most >= 5 && at > 0) out.push({ tick: at, group: 'tribes', weight: 14 + Math.min(14, most), text: `There were ${count(most)} tribes, more than ever before${k < most ? ' or since' : ''}.`, news: k === most ? `There are ${count(most)} tribes, more than ever before.` : undefined });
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
    out.push({ tick: g[0].extinctTick, group: 'gone', weight: 20 + 6 * Math.min(5, g.length - 1) + 60 * share(g) + (g.some((x) => x.foundedTick === 0) ? 10 : 0), text, gone: g.map((x) => x.id) });
    for (const x of g) tell(x, x.extinctTick);
  }
  return out;
}

// ------------------------------------------------------------------ wars

const WAR = /^War: (.+) (?:are now at war|went to war|have gone to war)\b/i;
const PEACE = /^Peace: (.+?) (?:have ended|ended|made peace|have made peace)\b/i;
const pairKey = (a: number, b: number): number => Math.min(a, b) * 1048576 + Math.max(a, b);

/** A tribe in a log entry: known by its number, or by its name where there is none (older saves number only the first). */
interface Side {
  key: TribeId | string;
  name: string;
  t: Tribe | undefined;
}
/**
 * The two tribes of "War: the Reeds and the Fens are now at war" (`pair`: "the Reeds and the Fens"). The numbers count:
 * a name is what somebody typed, may hold " and " itself, and two tribes may bear the same one.
 */
function sidesOf(sim: Simulation, e: SimEvent, pair: string): [Side, Side] {
  const ids = [e.tribeId, e.tribes?.[0]];
  const [a, b] = ids.map((id) => (id === undefined ? undefined : sim.getTribe(id)));
  // names of tribes the world no longer lists, or that have no number here: what the text holds beside the other one
  const [first, ...rest] = pair.split(/ and (?=the )/i);
  const nameA = a ? theTribe(a) : b && pair.endsWith(` and ${theTribe(b)}`) ? pair.slice(0, -theTribe(b).length - 5) : first;
  const nameB = b ? theTribe(b) : pair.startsWith(`${nameA} and `) ? pair.slice(nameA.length + 5) : rest.join(' and ');
  const called = (name: string, not?: Tribe): Tribe | undefined => sim.state.tribes.find((t) => t !== not && theTribe(t).toLowerCase() === name.toLowerCase() && t.foundedTick <= e.tick && (t.extinctTick === -1 || t.extinctTick >= e.tick));
  const side = (id: TribeId | undefined, t: Tribe | undefined, name: string): Side => ({ key: id ?? t?.id ?? name.toLowerCase(), name, t });
  const ta = a ?? (ids[0] === undefined ? called(nameA, b) : undefined);
  return [side(ids[0], ta, nameA), side(ids[1], b ?? (ids[1] === undefined ? called(nameB, ta) : undefined), nameB)];
}

function warBeats(r: Reading): Beat[] {
  const { sim, n, events, used } = r;
  const day = (t: number) => dayOfTick(sim, t);
  interface War {
    a: Side;
    b: Side;
    tick: number;
    /** Tick of the peace, or -1. */
    peace: number;
  }
  const wars: War[] = [];
  const same = (w: War, [a, b]: [Side, Side]) => (w.a.key === a.key && w.b.key === b.key) || (w.a.key === b.key && w.b.key === a.key);
  for (const e of events) {
    if (e.category !== 'conflict') continue;
    const w = WAR.exec(e.message);
    const p = w ? null : PEACE.exec(e.message);
    if (w) {
      const [a, b] = sidesOf(sim, e, w[1]);
      const before = wars.find((x) => same(x, [a, b]) && (x.peace === -1 || e.tick - x.peace < dayLength(sim)));
      if (before) before.peace = -1; // it broke out again at once: one war
      else wars.push({ a, b, tick: e.tick, peace: -1 });
      used.add(e);
    } else if (p) {
      const sides = sidesOf(sim, e, p[1]);
      const open = wars.find((x) => same(x, sides) && x.peace === -1);
      if (open) {
        open.peace = e.tick;
        used.add(e);
      }
    }
  }
  const size = (w: War): number => Math.min(1, ((w.a.t?.peakMembers ?? 0) + (w.b.t?.peakMembers ?? 0)) / Math.max(1, n.peak));
  const now = new Set(sim.state.diplomacy?.wars ?? []);
  const end = n.now === 0 ? lastOnes(r).tick : Infinity; // a tribe that ended with its world is no news of its own
  const over = (t: Tribe | undefined): t is Tribe => t !== undefined && t.extinctTick !== -1 && t.extinctTick < end;
  /** What became of a war, as far as it is known, and which tribe's end it tells. */
  const ending = (w: War): { text: string; gone?: TribeId } => {
    const { a: { t: a }, b: { t: b } } = w;
    const lost = [a, b].filter(over).sort((x, y) => x.extinctTick - y.extinctTick)[0];
    if (w.peace !== -1) return { text: day(w.peace) === day(w.tick) ? ' They made peace the same day.' : ` They made peace on day ${day(w.peace)}.` };
    if (lost) return { text: day(lost.extinctTick) === day(w.tick) ? ` It ended the same day, when ${theTribe(lost)} were gone.` : ` It lasted until day ${day(lost.extinctTick)}, when ${theTribe(lost)} were gone.`, gone: lost.id };
    return { text: a && b && now.has(pairKey(a.id, b.id)) ? (w.tick === 0 ? ' They still are.' : ' They are still at war.') : '' };
  };
  const tell = (weight: number, w: War, text: string, last: { text: string; gone?: TribeId }) =>
    out.push({ tick: w.tick, group: 'war', weight, text: text + last.text, ...(last.gone === undefined ? {} : { bare: { gone: last.gone, text } }) });
  const out: Beat[] = [];
  const left = [...wars];
  while (left.length) {
    // one tribe at war with several others is one story
    const foes = new Map<Side['key'], number>();
    for (const w of left) for (const x of [w.a, w.b]) foes.set(x.key, (foes.get(x.key) ?? 0) + 1);
    const [hub, k] = [...foes].sort((x, y) => y[1] - x[1])[0];
    const mine = k > 1 ? left.filter((w) => w.a.key === hub || w.b.key === hub) : [left[0]];
    for (const w of mine) left.splice(left.indexOf(w), 1);
    const [w] = mine;
    if (mine.length > 1) {
      const { name, t: h } = w.a.key === hub ? w.a : w.b;
      const foe = (x: War): string => (x.a.key === hub ? x.b : x.a).name;
      const first = mine.filter((x) => day(x.tick) === day(w.tick));
      const later = mine.filter((x) => !first.includes(x));
      const more = !later.length ? '' : later.length <= 3 ? `, and later with ${listOf(later.map((x) => `${foe(x)} (day ${day(x.tick)})`))}` : `, and later with ${count(later.length)} other tribes`;
      const until = over(h) ? { text: ` By day ${day(h.extinctTick)} ${name} were gone.`, gone: h.id } : { text: '' };
      tell(34 + 24 * Math.max(...mine.map(size)) + 3 * Math.min(4, mine.length), w, `${cap(name)} ${w.tick === 0 ? `were at war with ${listOf(first.map(foe))} from the start` : `went to war with ${listOf(first.map(foe))}`}${more}.`, until);
    } else tell(30 + 34 * size(w), w, `${cap(w.a.name)} and ${w.b.name} ${w.tick === 0 ? 'were at war from the start' : 'went to war'}.`, ending(w));
  }
  return out;
}

// ------------------------------------------------------------------ disasters and disease

/** The names the log gives them. */
const KIND_NAMES: [RegExp, DisasterKind][] = [
  [/\bmeteor\b/i, 'meteor'],
  [/\b(?:plague|epidemic|pandemic)s?\b/i, 'plague'],
  [/\bdrought\b/i, 'drought'],
  [/\bblight\b/i, 'blight'],
  [/\bcold snap\b/i, 'coldsnap'],
  [/\babundance\b/i, 'bloom'],
];
/** Looser words, for the notes of an experiment and for older worlds. */
const KIND_HINTS: [RegExp, DisasterKind][] = [
  [/contagious|sickness/i, 'plague'],
  [/rain fails|dry season/i, 'drought'],
  [/frost/i, 'coldsnap'],
  [/bloom|harvest|rain returns/i, 'bloom'],
];
/** Which kind of disaster a log entry is about: the one it names first (an ending may go on to mention others). */
export function disasterKindOf(t: string): DisasterKind | null {
  const label = /(?:^|[.!?] )(\w+(?: \w+)?): /.exec(t)?.[1] ?? '';
  const named = KIND_NAMES.find(([re]) => re.test(label));
  if (named) return named[1];
  const found = KIND_NAMES.map(([re, kind]) => ({ kind, at: t.search(re) })).filter((x) => x.at >= 0);
  if (found.length) return found.reduce((p, q) => (q.at < p.at ? q : p)).kind;
  return KIND_HINTS.find(([re]) => re.test(t))?.[1] ?? null;
}
export const DISASTER_NOUN: Record<DisasterKind, string> = { drought: 'drought', blight: 'blight', bloom: 'abundance', plague: 'plague', meteor: 'meteor', coldsnap: 'cold snap' };

/** Where a point is, in plain words: "the north-west", "the center of the map". */
export function placeOf(sim: Simulation, x: number, y: number): string {
  const name = placeName(sim, x, y);
  return name === 'center' ? 'the center of the map' : `the ${name}`;
}

/** A disaster or a plague. `times`: how many disasters of the log it stands for. `end`: when it was over (null: not yet, or not known). */
export type DisasterBeat = Beat & Required<Pick<Beat, 'kind' | 'dead' | 'you'>> & { times: number; end: number | null; away?: string };

const OVER = /\b(?:is|are) over\b|no longer contagious|\bended\b/i;
/** The width that the start of every disaster gives, unless it is on the whole map ("30 tiles wide"; "radius 116 units" in older worlds). */
const AREA = /\((?:radius [\d.]+ units|\d+ tiles? wide)\b/i;

/** The disaster a log entry tells of the start of, while the world still lists it. */
const listed = (sim: Simulation, e: SimEvent): Disaster | undefined => sim.state.disasters.find((d) => d.startTick === e.tick && d.x === e.x && d.y === e.y);
const byUser = (sim: Simulation, e: SimEvent, kind: DisasterKind): boolean =>
  listed(sim, e)?.origin === 'user' || /^You\b/.test(e.message) || sim.state.interventionLog.some((i) => i.tick === e.tick && i.intervention.kind === 'disaster' && i.intervention.disaster === kind);

/** Who starved in a disaster's area while it lasted: its own toll (null: not known), and those who are counted with another disaster there. */
interface Starved {
  own: number | null;
  beside: number;
  others: string;
}
function starvedIn(d: Disaster | undefined, end: string | undefined): Starved {
  if (d && Number.isFinite(d.deaths)) {
    const k = d.shared?.kind;
    return { own: d.deaths ?? 0, beside: d.shared?.n ?? 0, others: k ? `the ${k === d.kind ? 'other ' : ''}${DISASTER_NOUN[k]}` : 'other disasters' };
  }
  if (!end) return { own: null, beside: 0, others: '' };
  const beside = /besides (\d[\d,]*) counted with (.+?)\./i.exec(end);
  const only = /The (?:one|(\d[\d,]*)) creatures? that starved\b.*? counted with (.+?)\./i.exec(end);
  if (only) return { own: 0, beside: only[1] ? numberIn(only[1]) : 1, others: only[2] };
  return { own: deadIn(end) ?? (/everyone got through it/i.test(end) ? 0 : null), beside: beside ? numberIn(beside[1]) : 0, others: beside?.[2] ?? '' };
}

/** Disasters other than plagues: the log's start entry joined with its end entry (both carry the same place). */
export function disasterBeats(r: Reading): DisasterBeat[] {
  const { sim, n, events, used } = r;
  const out: DisasterBeat[] = [];
  const list = events.filter((e) => (e.category === 'disaster' || e.category === 'disease') && e.x !== undefined && e.y !== undefined);
  for (const e of list) {
    if (used.has(e) || OVER.test(e.message)) continue;
    const d = listed(sim, e);
    const kind = d?.kind ?? disasterKindOf(e.message);
    if (!kind || kind === 'plague') continue;
    const { x, y } = e as { x: number; y: number };
    const end = list.find((o) => o.tick > e.tick && o.x === x && o.y === y && OVER.test(o.message) && disasterKindOf(o.message) === kind && !used.has(o));
    used.add(e);
    if (end) used.add(end);
    const active = d?.active === true && !end;
    const you = byUser(sim, e, kind);
    const sender = you && bySender(sim, e, 'disaster');
    const You = cap(doer(sender));
    const whole = d ? d.radius <= 0 : !AREA.test(e.message);
    const place = whole ? 'the whole world' : placeOf(sim, x, y);
    const there = whole ? '' : ' there';
    const strength = /\bsevere\b/i.test(e.message) ? 'severe ' : /\bmild\b/i.test(e.message) ? 'mild ' : '';
    const pop = populationAt(n.series, e.tick - 1) ?? populationAt(n.series, e.tick);
    const toll = starvedIn(d, end?.message);
    const dead = kind === 'bloom' ? null : kind === 'meteor' ? (d?.killed ?? (/\bnobody was hit\b/i.test(e.message) ? 0 : deadIn(e.message))) : (toll.own ?? (active ? 0 : null));
    const noun = DISASTER_NOUN[kind];
    let text: string;
    if (kind === 'meteor') {
      const hurt = d?.injured ?? numberIn(/(\d[\d,]*) injured/i.exec(e.message)?.[1]);
      const whom = /\bkilled \((.+)\), \d/i.exec(e.message)?.[1];
      const cost = dead === null ? '' : dead > 0 ? ` It killed ${plural(dead, 'creature')}${whom ? ` (${whom})` : ''}${hurt > 0 ? ` and injured ${fmtInt(hurt)}` : ''}.` : hurt > 0 ? ` It killed nobody, but it injured ${fmtInt(hurt)}.` : ' It hurt nobody.';
      text = `${you ? `${You} dropped a meteor in` : 'A meteor struck'} ${place}.${cost}`;
    } else {
      const until = end ? `it ended on day ${dayOfTick(sim, end.tick)}` : '';
      if (kind === 'bloom') text = you ? `${You} started an abundance in ${place}: food grew in plenty.` : `Abundance came to ${place}: food grew in plenty.`;
      else text = you ? `${You} started a ${strength}${noun} in ${place}.` : `A ${strength}${noun} came over ${place}.`;
      const beside = toll.beside ? `, besides ${fmtInt(toll.beside)} in ${toll.others}` : '';
      if (dead) text += until ? ` ${plural(dead, 'creature')} starved${there} before ${until}${beside}.` : active ? ` It is not over yet, and ${plural(dead, 'creature')} ${dead === 1 ? 'has' : 'have'} starved${there} so far.` : ` ${plural(dead, 'creature')} starved${there}${beside}.`;
      else if (toll.beside) text += ` It came on top of ${toll.others}${until ? ` and ${until.slice(3)}` : ''}.`;
      else if (until && kind !== 'bloom') text += dead === 0 ? ` ${cap(until)}, and nobody${there} starved.` : ` ${cap(until)}.`;
      else if (active) text += ' It is not over yet.';
    }
    const weight = dead || toll.beside ? (e.severity === 'major' ? 20 : 14) + tollWeight(dead, pop) + 0.6 * tollWeight(toll.beside, pop) : kind === 'bloom' ? 9 : you ? 12 : whole ? (active ? WORTH : 14) : active ? 12 : 8;
    const away = /(?:^|, and |\. )((?:all \d[\d,]*|\d[\d,]* of the \d[\d,]*) creatures there moved away)/i.exec(end?.message ?? '')?.[1];
    out.push({ tick: e.tick, group: 'disaster', weight, text, kind, dead, you, sender, times: 1, entry: e.id, end: end?.tick ?? null, ...(away ? { away: `${cap(away)}.` } : {}) });
  }
  // an end whose beginning the log no longer holds is told when it cost lives
  for (const e of list) {
    if (e.category !== 'disaster' || !OVER.test(e.message) || used.has(e)) continue;
    used.add(e);
    const kind = disasterKindOf(e.message);
    const dead = deadIn(e.message);
    if (!kind || !dead) continue;
    const you = /^Your\b/.test(e.message);
    const sender = you && whoDid(sim, e, e.message) !== e.message;
    const local = / in the [a-z-]+ (?:is|are) over\b/i.test(e.message);
    const text = `${you ? `The ${DISASTER_NOUN[kind]} ${doer(sender)} started` : `A ${DISASTER_NOUN[kind]}`}${local ? ` in ${placeOf(sim, e.x!, e.y!)}` : ''} ended. ${plural(dead, 'creature')} had starved${local ? ' there' : ''} while it lasted.`;
    out.push({ tick: e.tick, group: 'disaster', weight: 14 + tollWeight(dead, populationAt(n.series, e.tick)), text, kind, dead, you, sender, times: 1, end: e.tick });
  }
  return out;
}

/** What the end entry of a plague says: how many fell ill, how many of them died, and how many were ill at the worst moment. */
export function casesIn(t: string): { cases: number | null; dead: number; worst: number } | null {
  if (/\bno one caught it\b/i.test(t)) return { cases: 0, dead: 0, worst: 0 };
  if (/\bone creature caught it\b/i.test(t)) return { cases: 1, dead: /\bdied of it\b/i.test(t) ? 1 : 0, worst: 1 };
  const cases = numberIn(/\bThere were (\d[\d,]*) cases\b/i.exec(t)?.[1]);
  if (Number.isFinite(cases)) {
    const dead = /\ball died\b/i.test(t) ? cases : numberIn(/(\d[\d,]*) died\b/i.exec(t)?.[1]) || 0;
    return { cases, dead, worst: numberIn(/\bworst moment (\d[\d,]*)/i.exec(t)?.[1]) || cases };
  }
  const worst = numberIn(/\bpeak (\d[\d,]*)/i.exec(t)?.[1]);
  const dead = deadIn(t);
  return Number.isFinite(worst) && dead !== null ? { cases: null, dead, worst } : null;
}

/** Plagues, each from the first outbreak to the day nobody was ill any more. */
export function epidemicBeats(r: Reading): DisasterBeat[] {
  const { sim, n, events, used } = r;
  const out: DisasterBeat[] = [];
  const about = events.filter((e) => e.category === 'disease' && !used.has(e) && (e.agentId === undefined || e.agentId === NONE) && disasterKindOf(e.message) === 'plague');
  const spreads = (e: SimEvent) => /^(?:The plague spreads|Epidemic|Pandemic)\b/i.test(e.message); // the last two: older worlds
  const isEnd = (e: SimEvent) => /\b(?:is|are) over\b/i.test(e.message);
  const tell = (list: SimEvent[], end: SimEvent | null, toll: { cases: number | null; dead: number; worst: number }) => {
    for (const e of list) used.add(e);
    if (end) used.add(end);
    const starts = list.filter((e) => !spreads(e) && !OVER.test(e.message) && !/infects no one/i.test(e.message) && e.x !== undefined && e.y !== undefined);
    const mine = starts.filter((e) => byUser(sim, e, 'plague'));
    const theirs = mine.filter((e) => bySender(sim, e, 'disaster')).length;
    // all of them by one and the same
    const you = starts.length > 0 && mine.length === starts.length && (!theirs || theirs === mine.length);
    const sender = you && theirs > 0;
    const You = cap(doer(sender));
    const tick = starts[0]?.tick ?? list[0]?.tick ?? end!.tick;
    const place = (e: SimEvent): string => (AREA.test(e.message) ? placeOf(sim, e.x!, e.y!) : 'the whole world');
    const places = [...new Set(starts.map(place))];
    const from = /that broke out in the ([a-z-]+)/i.exec(end?.message ?? '')?.[1];
    const where = places.length && places.length <= 3 ? ` in ${listOf(places)}` : '';
    const head = starts.length > 1 ? (you ? `${You} started ${count(starts.length)} plagues${where}.` : `${cap(count(starts.length))} plagues broke out${where}.`) : starts.length ? (you ? `${You} started a plague${where}.` : `A plague broke out${where}.`) : from ? `A plague broke out in the ${from}${from === 'center' ? ' of the map' : ''}.` : 'A plague spread.';
    const { cases, dead, worst } = toll;
    const until = end ? `it was over on day ${dayOfTick(sim, end.tick)}` : '';
    const pop = populationAt(n.series, tick);
    let cost: string;
    if (cases === 0) cost = ' Nobody caught it.';
    else if (cases === null) {
      cost = ` At its worst ${plural(worst, 'creature')} ${worst === 1 ? 'was' : 'were'} ill at once${!end ? `, and it is not over yet: ${dead ? `${fmtInt(dead)} have died so far` : 'nobody has died so far'}.` : dead ? `. ${fmtInt(dead)} died before ${until}.` : ', but nobody died of it.'}`;
    } else if (!end) cost = ` It is not over yet: so far ${plural(cases, 'creature')} ${cases === 1 ? 'has' : 'have'} fallen ill, and ${dead ? `${fmtInt(dead)} ${dead === 1 ? 'has' : 'have'} died of it` : 'nobody has died of it'}.`;
    else if (cases === 1) cost = ` One creature fell ill${dead ? ' and died of it' : ', and it did not die of it'}.`;
    else cost = ` ${plural(cases, 'creature')} fell ill${worst > 1 && worst < cases ? `, up to ${fmtInt(worst)} at the same time` : ''}, ${dead === cases ? `and all of them died` : dead ? `and ${fmtInt(dead)} died of it before ${until}` : 'but nobody died of it'}.`;
    if (starts.length > 1) cost = cost.replace(/\b(of|before) it( was)?\b/g, (_, w: string, was?: string) => `${w} ${was ? 'they were' : 'them'}`).replace(/\bit is not over\b/, 'they are not over').replace(/\bIt is not over\b/, 'They are not over');
    out.push({ tick, group: 'disease', weight: (worst > 20 || dead ? 22 : you ? 12 : 8) + tollWeight(dead, pop) + Math.min(14, (40 * worst) / Math.max(1, pop ?? worst)), text: `${head}${cost}`, kind: 'plague', dead, you, sender, times: starts.length, end: end?.tick ?? null });
  };
  let open: SimEvent[] = [];
  for (const e of about) {
    if (!isEnd(e)) {
      open.push(e);
      continue;
    }
    const toll = casesIn(e.message);
    if (toll) tell(open, e, toll);
    open = [];
  }
  if (open.length) {
    // the last one goes on, or its outbreak infected nobody
    const st = sim.state.epidemic;
    const caught = open.filter((e) => !/infects no one/i.test(e.message));
    if (caught.length && st && (st.active || st.outbreak || st.peak > 0)) tell(open, null, { cases: st.cases ?? null, dead: st.deaths, worst: st.peak });
    else if (!caught.length) for (const e of open) used.add(e);
  }
  return out;
}

// ------------------------------------------------------------------ what the user did

/** Actions that belong among the events: they explain a step in the numbers (disasters are told above). */
function userBeats(r: Reading): Beat[] {
  const { sim, n, events, used } = r;
  const out: Beat[] = [];
  const end = n.now === 0 ? lastOnes(r).tick : Infinity;
  // groups added on one day are told together, with all their creatures
  let group: { tick: number; beat: Beat; came: number; times: number; tribes: string[] } | null = null;
  for (const e of events) {
    if (e.category !== 'intervention' || used.has(e) || e.tick === 0 || e.tick >= end) continue; // the end itself is told by lastBeat
    const pop = populationAt(n.series, e.tick - 1) ?? populationAt(n.series, e.tick) ?? n.peak;
    const sender = bySender(sim, e);
    const You = cap(doer(sender));
    const add = (weight: number, text: string) => out.push({ tick: e.tick, group: 'you', weight, text, you: true, sender });
    const num = (re: RegExp) => numberIn(re.exec(e.message)?.[1]);
    const gone = num(/^(?:You )?removed (\d[\d,]*) creature/i);
    const came = num(/^(?:You )?(?:spawned|added) (\d[\d,]*) creature/i);
    const trapped = num(/(\d[\d,]*) (?:creatures? )?(?:had nowhere to go|trapped and killed)/i);
    if (gone > 0) add(12 + tollWeight(gone, pop), `${You} removed ${plural(gone, 'creature')}.`);
    else if (came > 0) {
      const t = / founding the /i.test(e.message) && e.tribeId !== undefined ? sim.getTribe(e.tribeId) : undefined;
      if (!group || dayOfTick(sim, group.tick) !== dayOfTick(sim, e.tick) || group.beat.sender !== sender) {
        add(0, '');
        group = { tick: e.tick, beat: out[out.length - 1], came: 0, times: 0, tribes: [] };
      }
      group.came += came;
      group.times++;
      if (t && !group.tribes.includes(theTribe(t))) group.tribes.push(theTribe(t));
      const { beat, times, tribes } = group;
      beat.weight = Math.max(beat.weight, 12 + Math.min(60, (150 * group.came) / Math.max(1, pop)));
      beat.text = `${You} added ${plural(group.came, 'creature')}${times > 1 ? ` in ${count(times)} groups` : ''}${tribes.length && tribes.length <= 3 ? `, and they founded ${listOf(tribes)}` : ''}.`;
    } else if (trapped > 0) add(12 + tollWeight(trapped, pop), `${You} changed the land, and ${plural(trapped, 'creature')} died because of it.`);
    else if (/ was (?:smitten|killed by you)/i.test(e.message)) add(13, `${You} killed ${/^(.+) was (?:smitten|killed by you)/i.exec(e.message)![1]}.`);
  }
  return out;
}

// ------------------------------------------------------------------ everything else in the log

function ordinal(n: number): string {
  const t = n % 100;
  return `${n}${t >= 11 && t <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
}
/** "a 6th", "an 8th". */
const anOrdinal = (n: number): string => `${/^(?:8|11$|18$)/.test(String(n)) ? 'an' : 'a'} ${ordinal(n)}`;

/** Main verbs of scripted notes, for a list that is told in the past tense. */
const PAST: Record<string, string> = { appears: 'appeared', arrives: 'arrived', begins: 'began', breaks: 'broke', brings: 'brought', comes: 'came', crosses: 'crossed', fails: 'failed', hits: 'hit', returns: 'returned', slows: 'slowed', spreads: 'spread', strikes: 'struck' };
const inPast = (t: string): string => t.replace(new RegExp(`\\b(?:${Object.keys(PAST).join('|')})\\b`), (v) => PAST[v]).replace(/\. They are (the [^.]+)\.$/, ': $1.');

/** How known entries read in the story, and how much they weigh in a young world and later. */
const RETELL: [RegExp, (m: RegExpExecArray, e: SimEvent) => string, number, number?][] = [
  [/^First birth: (.+?) is born to (.+?) and (.+?), the first child\b/i, (m) => `The first child of this world was born: ${m[1]}, to ${m[2]} and ${m[3]}.`, 40, 15],
  [/^First birth\b/i, () => 'The first child of this world was born.', 40, 15],
  [/^First death from hunger: (.+?) starved/i, (m) => `${m[1]} starved, the first creature to die of hunger.`, 18, 9],
  [/^First death in a fight: (.+?) was killed/i, (m) => `${m[1]} was killed, the first to die in a fight.`, 18, 9],
  [/^First death from disease: (.+?) died/i, (m) => `${m[1]} was the first to die of disease.`, 16, 8],
  // names of creatures are one word, those of tribes may be anything: a pair of them is passed on as it stands
  [/^First killing between (the .+?): (\S+) killed (.+)\.$/i, (m) => `${m[2]} killed ${m[3]}. It was the first killing between ${m[1]}.`, 16, 11],
  [/^First blood: (\S+) of (the .+) killed (\S+?)(, founder)? of (the .+?)\.?$/i, (m, e) => {
    // (older saves have no numbers here, and there it was the first between two tribes)
    if (e.agents ? !e.tribes : m[2] === m[5]) return `${m[1]} of ${m[2]} killed ${m[3]}${m[4] ? ', the founder' : ''} of the same tribe. It was the first killing in this world.`;
    return `${m[1]} of ${m[2]} killed ${m[3]}${m[4] ?? ''} of ${m[5]}. It was the first killing ${e.agents ? 'in this world' : 'between the two tribes'}.`;
  }, 16, 11],
  [/^First blood: (\S+) killed (.+?)\.$/i, (m) => `${m[1]} killed ${m[2]}. It was the first killing in this world.`, 18, 9],
  [/^First blood: (.+?) died of wounds/i, (m) => `${m[1]} died of wounds, the first to die in a fight.`, 18, 9],
  [/^Generation 2\b/i, () => "The founders' first grandchildren were born.", 20, 8],
  [/^Generation (\d+) reached with the birth of (.+?), child of (.+?)\.?$/i, (m) => `${m[2]}, child of ${m[3]}, was the first of the ${ordinal(Number(m[1]))} generation.`, 15],
  [/^Generation (\d+) reached/i, (m) => `The first of the ${ordinal(Number(m[1]))} generation was born.`, 13],
  [/^(.+?) has (?:now )?killed (\d+) others/i, (m) => `${m[1]} had now killed ${count(Number(m[2]))} others.`, 22],
  [/^(.+?) has had (\d+) children/i, (m) => `${m[1]} had ${anOrdinal(Number(m[2]))} child.`, 13],
  // how many members or descendants it left was true on that day only
  [/^(?:First [a-z ]+: )?(.+?, founder of the .+?, (?:died|was killed)\b.*?)\.(?= \d+ living desc| The tribe has |$)(?: (\d+) living descendants)?/i, (m) => `${m[1]}.${m[2] ? ` It left ${m[2]} living descendants.` : ''}`, 10],
  [/^(.+? (?:died|was killed)\b.*?, older than any creature before)\.(?: (\d+) living descendants)?/i, (m) => `${m[1]}.${m[2] ? ` It left ${m[2]} living descendants.` : ''}`, 9],
  [/^(.+?) are down to (\d+) members, from (\d+) on day (\d+)/i, (m) => `${cap(m[1])} were down to ${m[2]} members, from ${m[3]} on day ${m[4]}.`, 26],
  [/^Only (\d+) of (.+?) (?:is|are) left, from (\d+) on day (\d+)/i, (m) => `Only ${m[1]} of ${m[2]} ${m[1] === '1' ? 'was' : 'were'} left, from ${m[3]} on day ${m[4]}.`, 20],
  [/^(.+?) and (.+?) meet for the first time/i, (m) => `${cap(m[1])} and ${m[2]} met for the first time.`, 10],
  [/^Famine: (\d+) creatures have starved in the past day, and (\d+) of the (\d+) still alive/i, (m) => `A famine began: ${m[1]} creatures had starved within a day, and ${m[2]} of the ${m[3]} still alive were very hungry.`, 40],
  [/^The famine is over after (.+?days?)\. (.+)$/i, (m) => `The famine was over after ${m[1]}. ${m[2]}`, 26],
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
  [/^First (?:death in a fight|blood)\b/i, 'combat'],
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
    if (used.has(e) || e.category !== 'conflict' || e.tribeId === undefined || !/^The .+ (?:plundered|raided|robbed) the (?:stockpile|camp|stores?)\b/i.test(e.message)) continue;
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
    // the turn of the seasons and the change of single genes ("How they changed" sums it up) are not events of a story
    if ((e.category === 'environment' && e.severity !== 'major') || /^(?:Average|Evolution since)\b/i.test(e.message)) continue;
    const known = RETELL.find(([re]) => re.test(e.message));
    if (known) {
      const [re, say, early, late] = known;
      const group = e.category === 'record' || e.category === 'evolution' ? 'record' : e.category === 'population' ? 'first' : e.category;
      const more = (e.severity === 'major' && e.category === 'conflict' ? 8 : 0) + ([...grave].some((g) => g.test(e.message)) ? 14 : 0);
      out.push({ tick: e.tick, group, weight: (young ? early : (late ?? early)) + more, text: say(re.exec(e.message)!, e) });
      continue;
    }
    const text = inPast(cleanLog(whoDid(sim, e, e.message)));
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
  // what one event tells the others leave out
  const peak = taken.has('peak');
  const gone = new Set(out.flatMap((b) => b.gone ?? []));
  const last = (b: Beat): number => (b.group === 'end' ? 1 : 0);
  return out.map((b) => (peak && b.afterPeak ? { ...b, text: b.afterPeak } : b.bare && gone.has(b.bare.gone) ? { ...b, text: b.bare.text } : b)).sort((x, y) => x.tick - y.tick || last(x) - last(y) || y.weight - x.weight);
}

/** Everything that happened in a world as far as its state records it, each with its weight, in no order. */
export function worldBeats(sim: Simulation, r: Reading = readWorld(sim)): Beat[] {
  const start = openingBeat(r);
  const population = populationBeats(r);
  const tribes = tribeBeats(r);
  const wars = warBeats(r);
  return [...start, ...population, ...tribes, ...wars, ...epidemicBeats(r), ...disasterBeats(r), ...userBeats(r), ...otherBeats(r)];
}
