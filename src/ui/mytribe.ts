// OWNER: my tribe. One tribe can be the user's own: which one it is, its place among the others, and the news about
// it with the cause. It is kept in the world's state (SimState.myTribe), so it is saved and copied with it; the
// simulation never reads it. No DOM in here, so it is tested in Node (what is shown: mytribeview.ts).
import type { Simulation } from '../sim/simulation';
import { SOCIAL_TUNING, theTribe } from '../sim/social';
import { tribeEnd } from '../sim/tribeBooks';
import { CAUSE_WORDS } from '../sim/words';
import { DEATH_CAUSES, NONE, type Agent, type DeathCause, type Tribe, type TribeId } from '../sim/types';
import { dayOfTick } from './analytics';

/** The user's own tribe, living or gone (undefined: none, or so long gone that the world dropped its record). */
export function myTribe(sim: Simulation): Tribe | undefined {
  const id = sim.state.myTribe;
  return id === undefined ? undefined : sim.getTribe(id);
}

export function isMine(sim: Simulation, id: TribeId | undefined): boolean {
  return id !== undefined && id !== NONE && sim.state.myTribe === id;
}

/** Make a tribe the user's own (undefined: none). False when nothing changed or there is no such tribe. */
export function setMyTribe(sim: Simulation, id: TribeId | undefined): boolean {
  if (sim.state.myTribe === id || (id !== undefined && !sim.getTribe(id))) return false;
  if (id === undefined) delete sim.state.myTribe;
  else sim.state.myTribe = id;
  return true;
}

/**
 * Undo and going back in time change the world, not which tribe is the user's: the choice goes along when that tribe
 * exists in the world gone to. Where it does not (it was founded or split off later), the world keeps the choice it
 * had, and so does a world that was left and is returned to (`returning`) by somebody who has none now.
 */
export function carryMyTribe(from: Simulation, to: Simulation, returning: boolean): void {
  const t = myTribe(from);
  if (!t) {
    if (!returning) setMyTribe(to, undefined);
    return;
  }
  const same = to.getTribe(t.id);
  if (same && same.foundedTick === t.foundedTick && same.name === t.name) setMyTribe(to, t.id);
}

// ------------------------------------------------------------------ its place among the others

export type Trend = 'growing' | 'steady' | 'shrinking' | '';

export interface Standing {
  tribe: Tribe;
  /** Living members, counted as in the tribe list. 0 once it is gone. */
  members: number;
  /** Place among the living tribes by members (1 = the largest) and how many of them there are. */
  rank: number;
  of: number;
  /** Over the last day; '' when it is too early to say. */
  trend: Trend;
}

/** Living members of every tribe, counted from the creatures. */
function headcount(sim: Simulation): Map<TribeId, number> {
  const n = new Map<TribeId, number>();
  for (const a of sim.state.agents) if (a.alive && a.tribeId !== NONE) n.set(a.tribeId, (n.get(a.tribeId) ?? 0) + 1);
  return n;
}

const dayLength = (sim: Simulation): number => (sim.config.dayLength > 0 ? sim.config.dayLength : 600);

/** Members of a tribe in the first sample taken from `tick` on that has it, and when that was. */
function membersSince(sim: Simulation, id: TribeId, tick: number): { n: number; at: number } | null {
  const s = sim.state.stats.samples;
  let i = s.length;
  while (i > 0 && s[i - 1].tick >= tick) i--;
  for (; i < s.length; i++) for (const p of s[i].tribePops) if (p[0] === id) return { n: p[1], at: s[i].tick };
  return null;
}

/** Growing or shrinking over the last day. A split is no decline: what was before the last one does not count. */
export function trendOf(sim: Simulation, id: TribeId, members: number): Trend {
  const day = dayLength(sim);
  let from = sim.tick - day;
  for (const t of sim.state.tribes) if (t.parentTribeId === id && t.foundedTick >= from) from = t.foundedTick + 1;
  const then = membersSince(sim, id, from);
  if (!then || sim.tick - then.at < day / 4) return '';
  const d = members - then.n;
  return Math.abs(d) < Math.max(2, then.n * 0.08) ? 'steady' : d > 0 ? 'growing' : 'shrinking';
}

/** Where the user's tribe stands now (null: they have none). */
export function standing(sim: Simulation): Standing | null {
  const tribe = myTribe(sim);
  if (!tribe) return null;
  const n = headcount(sim);
  const members = n.get(tribe.id) ?? 0;
  let rank = 1;
  let of = 0;
  for (const m of n.values()) {
    of++;
    if (m > members) rank++;
  }
  return { tribe, members, rank, of, trend: members ? trendOf(sim, tribe.id, members) : '' };
}

/** 1st, 2nd, 3rd, 4th, 11th, 21st. */
export function ordinal(n: number): string {
  const t = n % 100;
  return `${n}${t > 10 && t < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
}

const members = (n: number): string => `${n} ${n === 1 ? 'member' : 'members'}`;

/** "31 members, 2nd of 6 tribes, growing", or how it ended: "gone since day 7: 61 of 62 died in fights". */
export function standingText(sim: Simulation, s: Standing): string {
  if (!s.members && s.tribe.extinctTick !== -1) {
    const why = endCause(s.tribe);
    return `gone since day ${dayOfTick(sim, s.tribe.extinctTick)}${why ? `: ${why}` : ''}`;
  }
  return [members(s.members), s.of > 1 ? `${ordinal(s.rank)} of ${s.of} tribes` : 'the only tribe', s.trend].filter(Boolean).join(', ');
}

/** The same in the shortest form, for the top bar: "31, 2nd of 6". The tip there has the whole sentence. */
export function standingShort(s: Standing): string {
  if (!s.members && s.tribe.extinctTick !== -1) return 'gone';
  return s.of > 1 ? `${s.members}, ${ordinal(s.rank)} of ${s.of}` : String(s.members);
}

// ------------------------------------------------------------------ causes

/** CAUSE_WORDS[c].many for a number of dead: several die "in fights", one "in a fight". */
const ofWhat = (c: DeathCause, n: number): string => (n === 1 ? CAUSE_WORDS[c].many.replace(/^in (.+)s$/, 'in a $1') : CAUSE_WORDS[c].many);

/** What follows a number of dead: "12 died of hunger", "1 was removed by you"; for all of them "all died of hunger", "were all removed by you". */
const died = (c: DeathCause, n: number, all = false): string =>
  c === 'removed' || c === 'smitten' ? `${n === 1 ? 'was' : 'were'}${all ? ' all' : ''} ${ofWhat(c, n)}` : `${all ? 'all ' : ''}died ${ofWhat(c, n)}`;

/** Members a tribe lost, from its books (tribeBooks.ts): the dead by cause, most first, and those who left alive (not with a split). */
interface Losses {
  dead: number;
  by: [DeathCause, number][];
  left: number;
}

function losses(deaths: Partial<Record<DeathCause, number>>, left: number): Losses {
  const by = DEATH_CAUSES.map((c): [DeathCause, number] => [c, deaths[c] ?? 0]).filter((e) => e[1] > 0);
  by.sort((a, b) => b[1] - a[1]);
  return { dead: by.reduce((s, e) => s + e[1], 0), by, left };
}

/** The latest losses that tell how it went down (as many as tribeEnd() looks at). */
function latestLosses(t: Tribe): Losses {
  const end = tribeEnd(t);
  const deaths: Partial<Record<DeathCause, number>> = {};
  if (end) for (const l of t.books!.last.slice(-(end.died + end.left))) if (typeof l !== 'number') deaths[l] = (deaths[l] ?? 0) + 1;
  return losses(deaths, end?.left ?? 0);
}

/** "12 died of hunger, 3 in fights, 2 left": the three most frequent causes, the rest of the dead, and those who left. */
function lossText(l: Losses): string {
  const dead = l.by.slice(0, 3).map(([c, n], i) => `${n} ${i ? ofWhat(c, n) : died(c, n)}`);
  const rest = l.by.slice(3);
  if (rest.length === 1) dead.push(`${rest[0][1]} ${ofWhat(...rest[0])}`);
  else if (rest.length) dead.push(`${rest.reduce((s, e) => s + e[1], 0)} of other causes`);
  if (l.left > l.dead) return [`${l.left} left for other tribes or to live alone`, ...dead].join(', ');
  return [...dead, ...(l.left > 0 ? [`${l.left} left`] : [])].join(', ');
}

/** The same for its latest losses: "the last 24 they lost all died of hunger", "of the last 24 they lost, 20 died of hunger, 4 left". */
function latestText(l: Losses, lost = ''): string {
  const n = l.dead + l.left;
  if (!n) return '';
  if (l.by.length === 1 && !l.left) return `the last ${n === 1 ? 'one' : n}${lost} ${died(l.by[0][0], n, n > 1)}`;
  return `of the last ${n}${lost}, ${lossText(l)}`;
}

/**
 * ", most of them against the Crimson Raiders": the tribe that killed most of the `n` who fell in fights, when it killed
 * a good part of them. `all`: the sentence says already that all died so ("all 9 died in fights against the ...").
 */
function foeText(foe: { name: string; n: number } | undefined, n: number, all = false): string {
  if (!foe || foe.n * 4 < n) return '';
  if (n === 1 || (all && foe.n >= n)) return ` against ${theTribe(foe)}`;
  return `, ${foe.n >= n ? 'all of them ' : foe.n * 2 > n ? 'most of them ' : `${foe.n} of them `}against ${theTribe(foe)}`;
}

/**
 * How a tribe that is gone ended, as the second half of a sentence: "61 of 62 died in fights, most of them against the
 * Crimson Raiders". The numbers are those of its whole life when they tell the same story as its last losses, else
 * those of the losses: a people that lived for thirty days did not end because most of them had died of old age.
 * '' when nothing is known (it was gone before tribes had books).
 */
export function endCause(t: Tribe): string {
  const end = tribeEnd(t);
  if (!end || !end.last.n) return '';
  const { last } = end;
  const few = last.n === 1 ? 'their last member' : `their last ${last.n} members`;
  const away = last.how === 'died' ? '' : last.how === 'alone' || !last.to?.name ? `${few} left to live alone` : `${few} joined ${theTribe(last.to)}`;
  if (away && end.left > end.died) return away;
  const life = losses(t.books!.deaths, t.books!.left - t.books!.split);
  const [cause, n] = life.by[0];
  // of two equally frequent causes among the last, the one that took most of its people through all its life counts
  const latest = latestLosses(t);
  if (away) latest.left -= last.n;
  const same = latest.by.some((e) => e[0] === cause && e[1] === latest.by[0][1]);
  let text = away ? lossText(latest) : latestText(latest);
  if (same && n * 2 > life.dead && latest.left <= 0) {
    if (n === life.dead) text = `${life.left ? n : n === 1 ? 'their only member' : `all ${n}`} ${died(cause, n)}`;
    else text = life.left ? `of their ${life.dead} dead, ${n} ${died(cause, n)}` : `${n} of ${life.dead} ${died(cause, n)}`;
    if (cause === 'combat') text += foeText(end.killer, n, n === life.dead && !life.left);
  }
  return away ? `${text}, and ${away}` : text;
}

// ------------------------------------------------------------------ news

export type TribeNewsKind = 'war' | 'peace' | 'split' | 'loss' | 'largest' | 'few' | 'gone' | 'last';

/** Something big that happened to the user's tribe. */
export interface TribeNews {
  kind: TribeNewsKind;
  /** One or two plain sentences: what happened and why. */
  text: string;
  tick: number;
  /** The user's own tribe. */
  tribeId: TribeId;
  /** The other tribe of a war, a peace or a split. */
  other?: TribeId;
  /** A war that a tribe which has just split off from an enemy carries on: nothing new has begun. */
  carried?: true;
  /** A split: how many left. */
  went?: number;
  /** Where to look (world units). */
  x: number;
  y: number;
  good: boolean;
}

/** How much a piece of news matters when several wait to be told. */
const WEIGHT: Record<TribeNewsKind, number> = { gone: 8, few: 7, split: 6, war: 5, last: 4, loss: 3, largest: 2, peace: 1 };

const NOTHING: TribeNews[] = [];
/** Fewer members than this and a tribe is about to die out. */
const FEW = 5;
/** Days between two pieces of news about what happens to a big tribe again and again. */
const OFTEN = 3;
/** Smallest tribe whose loss of a third is news (below it a third is one or two creatures). */
const LOSS_MIN = 9;

const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
/** "less than a day", "1 day", "2.5 days", "12 days". */
function daysText(d: number): string {
  if (d < 0.95) return 'less than a day';
  const r = d < 10 ? Math.round(d * 2) / 2 : Math.round(d);
  return `${r} ${r === 1 ? 'day' : 'days'}`;
}
const pairKey = (a: number, b: number): number => (a < b ? a * 1048576 + b : b * 1048576 + a);

/** The tribes at war with `id`, as the event log announced it. */
function foesOf(sim: Simulation, id: TribeId): Set<TribeId> {
  const out = new Set<TribeId>();
  for (const k of sim.state.diplomacy?.wars ?? []) {
    const a = Math.floor(k / 1048576);
    const b = k - a * 1048576;
    if (a === id) out.add(b);
    else if (b === id) out.add(a);
  }
  return out;
}

/**
 * Watches the user's tribe. Call step() after every tick: it is quick (two comparisons, except when something was
 * logged or the tribes were counted) and gives what is news, each thing once. A world just opened, gone back to or
 * chosen anew starts with everything already known, so nothing old is told again.
 */
export class TribeWatch {
  private sim: Simulation | null = null;
  private id: TribeId | undefined;
  private tick = 0;
  private event = 0;
  private counted = 0;
  private nextTribe = 0;
  private gone = false;
  private few = false;
  private top = false;
  private others = 0;
  /** Enemies, and since when (-1: before the watch began). */
  private foes = new Map<TribeId, number>();
  /** When a war or a peace with a tribe was last told: neighbors who quarrel on and off are told once a day. */
  private told = new Map<TribeId, number>();
  private toldLast = -Infinity;
  private toldTop = -Infinity;
  private toldSplit = -Infinity;
  /** Members over the last day, since the last split. */
  private hist: Count[] = [];

  step(sim: Simulation): TribeNews[] {
    const s = sim.state;
    if (sim !== this.sim || s.myTribe !== this.id || s.tick < this.tick) {
      this.start(sim);
      return NOTHING;
    }
    this.tick = s.tick;
    if (this.id === undefined) return NOTHING;
    const newest = s.events.length ? s.events[s.events.length - 1].id : 0;
    let count = s.tick - this.counted >= SOCIAL_TUNING.tribePeriod;
    if (newest === this.event && s.nextTribeId === this.nextTribe && !count) return NOTHING;
    // a tribe that has just died out can make this one the last or the largest: count at once
    for (let i = s.events.length - 1; i >= 0 && s.events[i].id > this.event; i--) if (s.events[i].category === 'tribe') count = true;
    this.event = newest;
    const t = sim.getTribe(this.id);
    if (!t) return NOTHING;
    const news: TribeNews[] = [];
    if (t.extinctTick !== -1) {
      if (!this.gone) {
        this.gone = true;
        const why = endCause(t);
        news.push(this.item('gone', t, `${cap(theTribe(t))} are gone${why ? `: ${why}` : ''}.`, false));
      }
      return news;
    }
    if (this.gone) {
      // settled again by the user: from here on it is watched like a tribe just chosen
      this.start(sim);
      return NOTHING;
    }
    this.checkSplit(sim, t, news);
    this.checkWars(sim, t, news);
    if (count) this.checkNumbers(sim, t, news);
    return news;
  }

  /** Take everything as known. */
  private start(sim: Simulation): void {
    const s = sim.state;
    this.sim = sim;
    this.id = s.myTribe;
    this.tick = this.counted = s.tick;
    this.event = s.events.length ? s.events[s.events.length - 1].id : 0;
    this.nextTribe = s.nextTribeId;
    this.told.clear();
    this.toldLast = this.toldTop = this.toldSplit = -Infinity;
    this.foes = new Map([...(this.id === undefined ? [] : foesOf(sim, this.id))].map((f) => [f, -1]));
    const t = myTribe(sim);
    const n = headcount(sim);
    const own = t ? (n.get(t.id) ?? 0) : 0;
    this.gone = !!t && t.extinctTick !== -1;
    this.few = own < FEW;
    this.others = Math.max(0, n.size - (own ? 1 : 0));
    this.top = own > 0 && [...n].every(([id, m]) => id === t!.id || m <= own);
    this.hist = t ? [countOf(t, s.tick, own)] : [];
  }

  private item(kind: TribeNewsKind, t: Tribe, text: string, good: boolean, other?: TribeId): TribeNews {
    return { kind, text, good, tick: this.tick, tribeId: t.id, other, x: t.homeX, y: t.homeY };
  }

  /** Part of the tribe left as a new one. Those who keep the name, the color and the mark stay the user's, however few they are. */
  private checkSplit(sim: Simulation, t: Tribe, news: TribeNews[]): void {
    const next = sim.state.nextTribeId;
    if (next === this.nextTribe) return;
    for (const d of sim.state.tribes) {
      if (d.id < this.nextTribe || d.parentTribeId !== t.id || d.extinctTick !== -1) continue;
      const n = headcount(sim);
      const went = n.get(d.id) ?? 0;
      const stayed = n.get(t.id) ?? 0;
      const leader = sim.lineageById.get(d.founderId)?.name;
      // the two reasons a tribe splits (social.ts, considerFission); members away on a raid do not count toward its size
      let home = 0;
      for (const a of sim.state.agents) if (a.alive && (a.tribeId === d.id || a.tribeId === t.id) && a.trek?.kind !== 'raid') home++;
      const why = home > SOCIAL_TUNING.fissionSize ? `${home}${home < went + stayed ? ' at home' : ''} were too many for one camp` : 'too many of them lived far from the camp';
      // a tribe that does well sends off a part of itself again and again: told every few days, or when most of them left
      if (went > stayed || this.tick - this.toldSplit >= OFTEN * dayLength(sim)) {
        this.toldSplit = this.tick;
        const text = `${cap(theTribe(t))} have split: ${why}. ${members(went)} left${leader ? ` with ${leader}` : ''} as ${theTribe(d)}. The ${stayed} who stayed are still your tribe.`;
        news.push({ ...this.item('split', t, text, false, d.id), went });
      }
      this.hist = [countOf(t, this.tick, stayed)];
    }
    this.nextTribe = next;
  }

  private checkWars(sim: Simulation, t: Tribe, news: TribeNews[]): void {
    const now = foesOf(sim, t.id);
    const recent = (id: TribeId) => this.tick - (this.told.get(id) ?? -Infinity) < dayLength(sim);
    for (const id of now) {
      if (this.foes.has(id)) continue;
      this.foes.set(id, this.tick);
      const o = sim.getTribe(id);
      if (!o || recent(id)) continue;
      this.told.set(id, this.tick);
      const from = o.foundedTick >= this.tick - 1 ? sim.getTribe(o.parentTribeId) : undefined;
      if (from) news.push({ ...this.item('war', t, `${cap(theTribe(o))} split from ${theTribe(from)} and carry on their war with you.`, false, id), carried: true });
      else news.push(this.item('war', t, `${cap(theTribe(t))} are at war with ${theTribe(o)}${warCause(sim, t, o)}.`, false, id));
    }
    for (const [id, since] of this.foes) {
      if (now.has(id)) continue;
      this.foes.delete(id);
      const o = sim.getTribe(id);
      // a war that ended because the other side is gone is no peace; one that was not told needs no end either
      if (!o || o.extinctTick !== -1 || (since !== -1 && this.told.get(id) !== since)) continue;
      this.told.set(id, this.tick);
      const began = t.books?.others.find((x) => x.id === id)?.wars.at(-1)?.[0] ?? since;
      const long = began === -1 ? '' : ` The war lasted ${daysText((this.tick - began) / dayLength(sim))}.`;
      news.push(this.item('peace', t, `${cap(theTribe(t))} and ${theTribe(o)} have made peace: the attacks between them have stopped.${long}`, true, id));
    }
  }

  private checkNumbers(sim: Simulation, t: Tribe, news: TribeNews[]): void {
    const s = sim.state;
    this.counted = s.tick;
    const n = headcount(sim);
    const own = n.get(t.id) ?? 0;
    if (!own) return; // the next count finds it gone
    const day = dayLength(sim);
    const the = theTribe(t);

    // about to die out
    if (own >= 2 * FEW) this.few = false;
    else if (own < FEW && !this.few) {
      this.few = true;
      const why = latestText(latestLosses(t), ' they lost');
      news.push(this.item('few', t, `Only ${own} of ${the} ${own === 1 ? 'is' : 'are'} left.${why ? ` ${cap(why)}.` : ''}`, false));
    }

    // a third of its members lost within a day
    this.hist.push(countOf(t, s.tick, own));
    while (this.hist.length > 1 && this.hist[0].tick < s.tick - day) this.hist.shift();
    let from = this.hist[0];
    for (const h of this.hist) if (h.n >= from.n) from = h;
    if (from.n >= LOSS_MIN && own * 3 <= from.n * 2) {
      if (!this.few) news.push(this.item('loss', t, `${cap(the)} fell from ${from.n} to ${own} members within a day${fallCause(t, from, own)}.`, false));
      this.hist = [countOf(t, s.tick, own)];
    }

    // the largest, by a clear lead (so that two equal tribes do not take turns)
    let rival: Tribe | undefined;
    let most = 0;
    let others = 0;
    for (const [id, m] of n) {
      if (id === t.id) continue;
      others++;
      if (m > most) {
        most = m;
        rival = sim.getTribe(id);
      }
    }
    const lead = Math.max(2, Math.ceil(own * 0.05));
    const wasTop = this.top;
    if (own - most <= -lead) this.top = false;
    else if (!this.top && rival && own - most >= lead) this.top = true;
    if (this.top && !wasTop && rival && s.tick - this.toldTop >= OFTEN * day) {
      this.toldTop = s.tick;
      news.push(this.item('largest', t, `${cap(the)} are now the largest tribe, with ${members(own)}. ${leadCause(sim, t.id, own, rival, most)}`, true));
    }

    // the only one left
    if (!others && this.others && s.tick - this.toldLast >= 2 * day) {
      const end = s.tribes.filter((o) => o.extinctTick !== -1 && o.id !== t.id).sort((a, b) => b.extinctTick - a.extinctTick)[0];
      if (end && end.peakMembers >= FEW) {
        this.toldLast = s.tick;
        const why = endCause(end);
        news.push(this.item('last', t, `${cap(the)} are the last tribe left. ${cap(theTribe(end))} are gone${why ? `: ${why}` : ''}.`, true, end.id));
      }
    }
    this.others = others;
  }
}

/** A tribe at one moment: its members and what its books had counted until then. */
interface Count {
  tick: number;
  n: number;
  deaths: Partial<Record<DeathCause, number>>;
  left: number;
  births: number;
  killedBy: [TribeId, number][];
}

function countOf(t: Tribe, tick: number, n: number): Count {
  const b = t.books;
  return {
    tick,
    n,
    deaths: { ...b?.deaths },
    left: b ? b.left - b.split : 0,
    births: b?.births ?? 0,
    killedBy: (b?.others ?? []).filter((o) => o.killedBy > 0 && o.id !== t.id).map((o) => [o.id, o.killedBy]),
  };
}

/** What took its members since `from`, with those born or come meanwhile, so that the numbers add up. */
function fallCause(t: Tribe, from: Count, own: number): string {
  if (!t.books) return '';
  const now = countOf(t, 0, own);
  const deaths: Partial<Record<DeathCause, number>> = {};
  for (const c of DEATH_CAUSES) deaths[c] = Math.max(0, (now.deaths[c] ?? 0) - (from.deaths[c] ?? 0));
  const l = losses(deaths, Math.max(0, now.left - from.left));
  if (!l.dead && !l.left) return '';
  let foe: { name: string; n: number } | undefined;
  if (l.by[0]?.[0] === 'combat') {
    for (const [id, n] of now.killedBy) {
      const k = n - (from.killedBy.find((o) => o[0] === id)?.[1] ?? 0);
      if (id !== NONE && k > (foe?.n ?? 0)) foe = { name: t.books.others.find((o) => o.id === id)!.name, n: k };
    }
  }
  const more = own - from.n + l.dead + l.left;
  const born = now.births - from.births;
  return `: ${lossText(l)}${foe && l.by.length === 1 && !l.left ? foeText(foe, l.dead) : ''}${more > 0 ? `, and ${more} ${more > born ? (born > 0 ? 'joined or were born' : 'joined') : more === 1 ? 'was born' : 'were born'}` : ''}`;
}

/** Why a tribe is ahead of the next largest now: that one split or shrank, or this one grew more, within the last day. */
function leadCause(sim: Simulation, id: TribeId, own: number, rival: Tribe, most: number): string {
  const from = sim.tick - dayLength(sim);
  const before = (t: TribeId): number | undefined => {
    const m = membersSince(sim, t, from);
    return m && m.at < from + SOCIAL_TUNING.tribePeriod * 2 ? m.n : undefined; // a run or a tribe younger than a day has no day ago
  };
  const they = cap(theTribe(rival));
  if (sim.state.tribes.some((t) => t.parentTribeId === rival.id && t.foundedTick >= from)) return `${they} have split and have ${most} left.`;
  const own0 = before(id);
  const rival0 = before(rival.id);
  if (rival0 !== undefined && rival0 > most && rival0 - most > own - (own0 ?? own)) return `${they} fell from ${rival0} to ${most} within a day.`;
  return `${own0 !== undefined && own > own0 ? `A day ago they had ${own0}. ` : ''}${they} have ${most}.`;
}

/** What set a war off, as the log entry about it says ("after Kru killed Hin", "over the land between them"). '' when it gives no reason: none is made up. */
function warCause(sim: Simulation, t: Tribe, o: Tribe): string {
  const { events } = sim.state;
  for (let i = events.length - 1; i >= 0 && events[i].tick >= sim.tick - 1; i--) {
    const e = events[i];
    if (e.category !== 'conflict' || !(e.tribeId === t.id ? e.tribes?.includes(o.id) : e.tribeId === o.id && e.tribes?.includes(t.id))) continue;
    const why = / are now at war, (.+?)\.(?: They were one people once\.)?$/.exec(e.message);
    if (why) return `, ${why[1]}`;
  }
  return '';
}

/**
 * What the user did, said with what it cost their own tribe: "Meteor: 50 killed (41 Sherkin and 9 of your Broumbumari), 117
 * injured.", or where the sentence does not name them "Removed 12 creatures. 9 of your Broumbumari were among them."
 */
export function withOwnLoss(text: string, t: Tribe | undefined, lost: number): string {
  if (!t || lost <= 0) return text;
  const name = t.name.replace(/^the\s/i, '');
  // the number with what stands before it: "9 Sherkin" is also the end of the "19 Sherkin" of another tribe of that name
  const here = [`(${lost} of the ${name}`, ` ${lost} of the ${name}`, `(${lost} ${name}`, ` ${lost} ${name}`, `from the ${name}`].find((s) => text.includes(s));
  if (here) return text.replace(here, () => (here.startsWith('from the') ? `from your ${name}` : `${here[0]}${lost} of your ${name}`));
  return `${text} ${lost} of your ${name} ${/ killed\b| died\b/.test(text) ? 'died' : lost === 1 ? 'was among them' : 'were among them'}.`;
}

/** Living members of the user's own tribe (0 without one). */
export const ownCount = (sim: Simulation): number => headcount(sim).get(sim.state.myTribe ?? NONE) ?? 0;

// ------------------------------------------------------------------ telling it, one piece at a time

/** How long a piece of news may wait to be told (ms). The end of the tribe waits as long as it takes. */
const NEWS_WAIT = 30_000;

/** News waiting to be told: the most important first, and only what is still true by then. */
export class NewsQueue {
  private waiting: { n: TribeNews; at: number }[] = [];

  push(n: TribeNews, now: number): void {
    // the end makes everything before it old; the same news again (or its opposite) replaces what still waits
    this.waiting = this.waiting.filter((w) => n.kind !== 'gone' && !(w.n.kind === n.kind && w.n.other === n.other) && !(n.kind === 'few' && w.n.kind === 'loss'));
    this.waiting.push({ n, at: now });
  }

  clear(): void {
    this.waiting = [];
  }

  /** The next piece to tell, without taking it (null: nothing waits). */
  peek(sim: Simulation, now: number): TribeNews | null {
    this.waiting = this.waiting.filter((w) => (w.n.kind === 'gone' || now - w.at <= NEWS_WAIT) && stillTrue(sim, w.n));
    let best: TribeNews | null = null;
    for (const { n } of this.waiting) if (!best || WEIGHT[n.kind] > WEIGHT[best.kind]) best = n;
    return best;
  }

  /** Does news of this kind that names the tribe `other` wait? */
  about(kind: TribeNewsKind, other: TribeId | undefined): boolean {
    return other !== undefined && this.waiting.some((w) => w.n.kind === kind && w.n.other === other);
  }

  take(n: TribeNews): void {
    this.waiting = this.waiting.filter((w) => w.n !== n);
  }

  /** Is a piece of news that has been told still true? */
  holds(sim: Simulation, n: TribeNews): boolean {
    return stillTrue(sim, n);
  }
}

function stillTrue(sim: Simulation, n: TribeNews): boolean {
  if (!isMine(sim, n.tribeId)) return false;
  const t = sim.getTribe(n.tribeId);
  if (!t) return false;
  if (n.kind === 'gone') return t.extinctTick !== -1;
  if (t.extinctTick !== -1) return false;
  const war = () => n.other !== undefined && (sim.state.diplomacy?.wars ?? []).includes(pairKey(n.tribeId, n.other));
  switch (n.kind) {
    case 'war':
      return war();
    case 'peace':
      return !war();
    case 'few':
      return (headcount(sim).get(t.id) ?? 0) < FEW;
    case 'largest': {
      const s = standing(sim);
      return !!s && s.rank === 1 && s.of > 1;
    }
    case 'last':
      return headcount(sim).size === 1;
    default:
      return true;
  }
}
