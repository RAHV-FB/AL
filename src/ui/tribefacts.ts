// OWNER: tribe pages.
/**
 * What there is to say about a tribe, living or gone: who they are, how they are doing, what they die of, friends and
 * enemies, their family of tribes, notable members, food and land, and how they differ from everybody else. All of it
 * comes from the tribe's books (src/sim/tribeBooks.ts), its members, the family records and the statistics. It reads
 * the world, changes nothing and has no DOM access, so it runs in Node (tribepage.ts draws it).
 */
import type { Simulation } from '../sim/simulation';
import { AGENT_FOOD_PER_TICK } from '../sim/ecology';
import { ageDays } from '../sim/logtext';
import { deathsOf, tribeEnd } from '../sim/tribeBooks';
import { theTribe } from '../sim/social';
import { DEATH_CAUSES, GENES, GENE_COUNT, NONE, type Agent, type AgentId, type DeathCause, type LineageRecord, type Role, type StatsSample, type Tribe, type TribeId, type TribeTies } from '../sim/types';
import { CAUSE_WORDS, GENE_WORDS } from '../sim/words';
import { dayOfTick, dayPosOfTick, landShare, shareText, tribeRelations } from './analytics';
import { geneChanges } from './evolution';
import type { ChartMark } from './marks';
import { endCause } from './mytribe';
import { agentName, lineText, linkNames, listed, say, tribeName, type Line, type Piece } from './namelinks';
import { storyPerson } from './story';

/** Another tribe (NONE: creatures without a tribe) and what there was between the two. */
export interface TieRow {
  id: TribeId;
  name: Line;
  hue: number | null;
  text: string;
}

export interface TribeFacts {
  gone: boolean;
  /** Who they are, and for a tribe that is gone why it ended. */
  lead: Line[];
  /** How they are doing. */
  size: Line[];
  deaths: Line[];
  /** Deaths by cause, most frequent first. */
  causes: { cause: DeathCause; n: number }[];
  ties: TieRow[];
  /** What is to say about the tribes that are not in `ties`. */
  tiesNote: Line;
  /** The tribe it split from, then those that split from it. */
  family: TieRow[];
  /** Notable members: "Founder", the name, and what follows it (", 9 days old", " died of old age on day 8"). */
  people: { what: string; who: Piece; more: string }[];
  /** Food and land. Empty once they are gone. */
  food: Line[];
  differ: Line;
  /** The books and other figures, for a closer look. */
  numbers: [label: string, value: string][];
  /** Average genes (0 to 1) of the tribe and of the creatures it is compared with. */
  genes: { name: string; own: number; rest: number }[];
}

const fmt = (n: number): string => Math.round(n).toLocaleString('en-US');
const count = (n: number, one: string, many = `${one}s`): string => `${fmt(n)} ${n === 1 ? one : many}`;
const dayLength = (sim: Simulation): number => Math.max(1, Math.round(sim.config.dayLength || 600));
const cap = (line: Line): Line => line.map((p, i) => (i ? p : { ...p, text: p.text.charAt(0).toUpperCase() + p.text.slice(1) }));

const ROLE_WORDS: [Role, string][] = [
  ['forager', 'foragers'],
  ['warrior', 'warriors'],
  ['caretaker', 'caretakers'],
  ['explorer', 'explorers'],
  ['none', 'without a job'],
];

// ------------------------------------------------------------------ numbers

type Deaths = Partial<Record<DeathCause, number>>;

/** The records of its members: the living, and those who died as members (the oldest are forgotten in a long run). */
function recordsOf(sim: Simulation, id: TribeId): LineageRecord[] {
  return sim.state.lineage.filter((l) => l.tribeId === id);
}

function deathsIn(records: readonly LineageRecord[], after = -1): Deaths {
  const out: Deaths = {};
  for (const l of records) if (l.deathTick > after && l.deathCause) out[l.deathCause] = (out[l.deathCause] ?? 0) + 1;
  return out;
}

function sorted(d: Deaths): { cause: DeathCause; n: number }[] {
  return DEATH_CAUSES.map((cause) => ({ cause, n: d[cause] ?? 0 }))
    .filter((c) => c.n > 0)
    .sort((a, b) => b.n - a.n);
}

const sum = (list: { n: number }[]): number => list.reduce((s, c) => s + c.n, 0);

/** Members in the latest sample at least `ago` ticks old, and when that was, or null when the tribe was not there yet. */
function membersBefore(sim: Simulation, t: Tribe, ago: number): { n: number; tick: number } | null {
  const s = sim.state.stats.samples;
  let i = s.length - 1;
  while (i >= 0 && s[i].tick > sim.tick - ago) i--;
  if (i < 0 || s[i].tick < t.foundedTick) return null;
  const n = s[i].tribePops.find((p) => p[0] === t.id)?.[1];
  return n === undefined ? null : { n, tick: s[i].tick };
}

const membersOf = (sim: Simulation, id: TribeId): Agent[] => sim.state.agents.filter((a) => a.alive && a.tribeId === id);

/** Members over time: calendar positions (dayPosOfTick) and numbers, from the founding to now or to the end. */
export function sizeSeries(sim: Simulation, t: Tribe): { x: Float64Array; y: Float64Array } {
  const x: number[] = [];
  const y: number[] = [];
  const gone = t.extinctTick !== -1;
  const add = (tick: number, n: number) => {
    const p = dayPosOfTick(sim, tick);
    if (x.length && p <= x[x.length - 1]) return;
    x.push(p);
    y.push(n);
  };
  for (const s of sim.state.stats.samples) {
    if (s.tick < t.foundedTick || (gone && s.tick >= t.extinctTick)) continue;
    const n = s.tribePops.find((p) => p[0] === t.id)?.[1];
    if (n !== undefined) add(s.tick, n);
  }
  add(gone ? t.extinctTick : sim.tick, gone ? 0 : membersOf(sim, t.id).length);
  return { x: Float64Array.from(x), y: Float64Array.from(y) };
}

/**
 * Births and deaths per calendar day, at the middle of each day (or of a few days, in a long life), with an empty
 * entry at both ends so that the time axis is that of sizeSeries(). Null with fewer than two full days to show.
 */
export function flowSeries(sim: Simulation, t: Tribe): { x: Float64Array; born: Float64Array; died: Float64Array; days: number } | null {
  const f = t.books?.flow;
  if (!f) return null;
  const gone = t.extinctTick !== -1;
  const days = f.span / dayLength(sim);
  // the day that is still running would look like a drop
  const n = gone ? Math.floor((t.extinctTick - f.from) / f.span) + 1 : Math.floor((sim.tick - f.from) / f.span);
  if (n < 2) return null;
  const x = [dayPosOfTick(sim, Math.max(0, t.foundedTick))];
  const born = [NaN];
  const died = [NaN];
  // the books may begin before the first tick (the world starts in the morning of day 1), so count in days
  const first = dayPosOfTick(sim, Math.max(0, f.from + f.span)) - days;
  for (let i = 0; i < n; i++) {
    x.push(first + (i + 0.5) * days);
    born.push((f.born[i] ?? 0) / days);
    died.push((f.died[i] ?? 0) / days);
  }
  x.push(dayPosOfTick(sim, gone ? t.extinctTick : sim.tick));
  born.push(NaN);
  died.push(NaN);
  // a tribe founded in the evening has its first day's count at the founding, not before it
  x[1] = Math.max(x[1], x[0] + 1e-3);
  x[x.length - 1] = Math.max(x[x.length - 1], x[x.length - 2] + 1e-3);
  return { x: Float64Array.from(x), born: Float64Array.from(born), died: Float64Array.from(died), days };
}

/** What explains a bend in the line of members: tribes that split from them, and wars. In order of time. */
export function tribeMarks(sim: Simulation, t: Tribe): ChartMark[] {
  const b = t.books;
  if (!b) return [];
  const the = (id: TribeId, name: string): string => theTribe(sim.getTribe(id) ?? { name });
  const out: ChartMark[] = b.splits.map((s) => ({ tick: s.tick, kind: 'split', text: `${count(s.n, 'member')} left to start ${the(s.id, s.name)}` }));
  for (const o of b.others) for (const [from] of o.wars) if (from > t.foundedTick) out.push({ tick: from, kind: 'war', text: `War with ${the(o.id, o.name)}` });
  return out.sort((a, z) => a.tick - z.tick);
}

// ------------------------------------------------------------------ sentences

/** What follows a number of dead: "12 died of hunger", "1 was killed in a fight", "3 were removed by you". */
function died(cause: DeathCause, n: number): string {
  const { many, one } = CAUSE_WORDS[cause];
  return n === 1 ? one : byYou(cause) ? `were ${many}` : `died ${many}`;
}
const byYou = (cause: DeathCause): boolean => cause === 'removed' || cause === 'smitten';

/** The same for all of them: "9 died so far, all of them in fights", "All 9 were removed by you". */
const allDied = (cause: DeathCause, n: number, since = ''): string => (byYou(cause) ? `All ${fmt(n)} ${died(cause, n)}` : `${fmt(n)} died${since}, all of them ${CAUSE_WORDS[cause].many}`);

const some = (n: number, verb: string, verbs: string): string => (n ? `${fmt(n)} ${n === 1 ? verb : verbs}` : `nobody ${verb}`);

/** "about 5 hours", "about 3 days". */
function about(ticks: number, dl: number): string {
  const hours = (ticks / dl) * 24;
  if (hours < 1) return 'less than an hour';
  if (hours < 36) return `about ${count(Math.round(hours), 'hour')}`;
  return `about ${count(Math.round(hours / 24), 'day')}`;
}

function founded(sim: Simulation, t: Tribe): { by: Piece | null; from: Line | null; day: number } {
  const by = t.founderId !== NONE || t.books?.founder ? agentName(sim, t.founderId, t.books?.founder) : null;
  const from = t.parentTribeId !== NONE ? tribeName(sim, t.parentTribeId, t.books?.parent) : null;
  return { by, from, day: dayOfTick(sim, t.foundedTick) };
}

/** ", most of them warriors": what most of them do, when more than half have the same job. */
function trade(own: readonly Agent[]): string {
  for (const [role, many] of ROLE_WORDS) {
    if (role === 'none') continue;
    const n = own.reduce((k, a) => k + (a.role === role ? 1 : 0), 0);
    if (own.length > 2 && n * 2 > own.length) return `, ${n === own.length ? 'all' : 'most'} of them ${many}`;
  }
  return '';
}

function leadLines(sim: Simulation, t: Tribe, own: readonly Agent[]): Line[] {
  const { by, from, day } = founded(sim, t);
  const members = own.length;
  if (t.extinctTick !== -1) {
    const end = tribeEnd(t);
    // the event log's rule for the two words
    const verb = end && (end.last.how !== 'died' || end.left > end.died) ? 'broke up' : 'died out';
    const gone = dayOfTick(sim, t.extinctTick);
    const on = gone === day ? 'the same day' : `day ${gone}`;
    const first = from
      ? say`They split from ${from} on day ${day}${by ? say`, led by ${by},` : ''} and ${verb} on ${on}.`
      : by
        ? say`Founded by ${by} on day ${day}, they ${verb} on ${on}.`
        : say`Here since day ${day}, they ${verb} on ${on}.`;
    const why = endLine(sim, t);
    return why.length ? [first, why] : [first];
  }
  const job = trade(own);
  const head = members > 1 ? `A tribe of ${fmt(members)}${job}` : members === 1 ? 'The last of a tribe' : 'Nobody is left of a tribe';
  const first = from
    ? job
      ? say`${head}. They split from ${from} on day ${day}${by ? say`, led by ${by}` : ''}.`
      : say`${head} that split from ${from} on day ${day}${by ? say`, led by ${by}` : ''}.`
    : by
      ? say`${head}${members > 1 ? ',' : ''} founded by ${by} on day ${day}.`
      : say`${head}${members > 1 ? ', here' : ' that has been here'} since day ${day}.`;
  return [first, relationsLine(sim, t)];
}

function relationsLine(sim: Simulation, t: Tribe): Line {
  const r = tribeRelations(sim).get(t.id);
  if (!r) return [];
  if (!r.others) return say`They are the only tribe.`;
  const names = (ids: TribeId[]): Line => {
    const shown = ids.length > 3 ? ids.slice(0, 2) : ids;
    return listed([...shown.map((id) => tribeName(sim, id)), ...(ids.length > shown.length ? [`${ids.length - shown.length} other tribes`] : [])]);
  };
  const parts: Line[] = [];
  if (r.war.length) parts.push(say`at war with ${names(r.war)}`);
  if (r.hostile.length) parts.push(say`on bad terms with ${names(r.hostile)}`);
  if (r.allied.length) parts.push(say`allied with ${names(r.allied)}`);
  if (!parts.length) return say`They are at peace with everybody.`;
  // a comma before the last "and": the names before it may have one of their own
  return say`They are ${listed(parts, parts.length > 1 ? ', and ' : '')}.`;
}

/** Why a tribe that is gone ended (empty when its books do not say): the words of "My tribe", with the names as links. */
function endLine(sim: Simulation, t: Tribe): Line {
  const why = endCause(t);
  const end = tribeEnd(t);
  if (!why || !end) return [];
  const { killer, last } = end;
  const line = cap(linkNames(sim, `${why}.`, [], [killer?.id ?? NONE, last.to?.id ?? NONE]));
  // who killed many of them belongs here, even when the last ones died of something else
  if (!killer || killer.id === NONE || why.includes(killer.name) || killer.n * 4 < deathsOf(t.books!)) return line;
  return say`${line} ${cap(tribeName(sim, killer.id, killer.name))} killed ${fmt(killer.n)} of them in all.`;
}

/** Why it ended in plain text, for a list: "Of the last 6, 5 died in fights, 1 left." */
export const endText = (sim: Simulation, t: Tribe): string => lineText(endLine(sim, t));

function sizeLines(sim: Simulation, t: Tribe, own: readonly Agent[]): Line[] {
  const dl = dayLength(sim);
  const b = t.books;
  if (t.extinctTick !== -1) {
    const samples = sim.state.stats.samples;
    let at = -1;
    let most = 0;
    for (const s of samples) {
      const n = s.tribePops.find((p) => p[0] === t.id)?.[1] ?? 0;
      if (n > most) {
        most = n;
        at = s.tick;
      }
    }
    const largest = Math.max(t.peakMembers, most);
    const out = [say`They lasted ${about(t.extinctTick - t.foundedTick, dl)}. ${largest > 1 ? `At their largest they were ${fmt(largest)}${at >= 0 ? `, on day ${dayOfTick(sim, at)}` : ''}` : 'They never had more than one member'}.`];
    if (b) {
      const joined = b.joined - b.founders;
      out.push(say`${cap(say`${some(b.births, 'was', 'were')}`)} born to them${joined ? `, ${fmt(joined)} joined` : ''}${b.left ? `${joined ? ' and' : ','} ${fmt(b.left)} left` : ''}.`);
    }
    return out;
  }
  const n = own.length;
  const before = membersBefore(sim, t, dl);
  const then = before ? before.n : null;
  const most = Math.max(t.peakMembers, n);
  const change = then === null ? '' : n === then ? ', as many as a day ago' : `, ${fmt(Math.abs(n - then))} ${n > then ? 'more' : 'fewer'} than a day ago`;
  const peak = n < most ? ` At their largest they were ${fmt(most)}.` : then === null ? '' : ' They were never more.';
  // births and deaths cannot explain it when a new tribe took members along: say how many, and which tribe
  const off = before && b ? b.splits.filter((s) => s.tick > before.tick) : [];
  const which = off.length > 3 ? '' : say`, ${listed(off.map((s) => tribeName(sim, s.id, s.name)))}`;
  const went = off.length ? say`${n < before!.n ? ':' : ', although'} ${fmt(sum(off))} left with ${off.length === 1 ? 'a new tribe' : `${off.length} new tribes`}${which}` : '';
  const out = [say`${count(n, 'member')}${change}${went}.${peak}`];
  // births and deaths by calendar day, as the chart shows them
  if (b && b.flow.span === dl) {
    const i = Math.floor((sim.tick - b.flow.from) / b.flow.span);
    const born = (k: number) => b.flow.born[k] ?? 0;
    const lost = (k: number) => b.flow.died[k] ?? 0;
    const today = `today so far ${some(born(i), 'was born', 'were born')} and ${some(lost(i), 'died', 'died')}`;
    if (i > 0) out.push(say`Yesterday ${some(born(i - 1), 'was born', 'were born')} and ${some(lost(i - 1), 'died', 'died')}; ${today}.`);
    else out.push(cap(say`${today}.`));
  } else if (b) out.push(say`Since day ${dayOfTick(sim, b.since)}, ${some(b.births, 'was born', 'were born')} and ${some(deathsOf(b), 'died', 'died')}.`);
  let ill = 0;
  let starving = 0;
  for (const a of own) {
    if (a.infection > 0) ill++;
    if (a.food <= 0) starving++;
  }
  const bad = [...(starving ? [`${fmt(starving)} ${starving === 1 ? 'is' : 'are'} starving`] : []), ...(ill ? [`${fmt(ill)} ${ill === 1 ? 'is' : 'are'} ill`] : [])];
  if (bad.length) out.push(say`${bad.join(' and ')} now.`);
  return out;
}

function deathLines(sim: Simulation, t: Tribe, causes: { cause: DeathCause; n: number }[], records: readonly LineageRecord[]): Line[] {
  const b = t.books;
  const gone = t.extinctTick !== -1;
  const since = b && b.since > t.foundedTick ? ` since day ${dayOfTick(sim, b.since)}` : gone ? '' : ' so far';
  if (!causes.length) return [say`Nobody has died${since}.`];
  const total = sum(causes);
  const { cause, n } = causes[0];
  const out: Line[] = [];
  if (total === 1) out.push(say`One ${died(cause, 1)}. Nobody else has died${since}.`);
  else if (n === total) out.push(say`${allDied(cause, n, since)}.`);
  else if (n * 2 > total) out.push(say`Most ${died(cause, 2)}: ${fmt(n)} of ${fmt(total)}.`);
  else out.push(say`More ${died(cause, 2)} than for any other reason: ${fmt(n)} of ${fmt(total)}.`);
  if (gone) return out;
  const late = sorted(deathsIn(records, sim.tick - dayLength(sim)));
  const k = sum(late);
  if (!k) out.push(say`Nobody died in the last day.`);
  else if (k < total) out.push(say`In the last day ${late.map((c) => `${fmt(c.n)} ${died(c.cause, c.n)}`).join(', ')}.`);
  return out;
}

/** What there was between the two tribes, in short sentences ('' when there is nothing to tell). */
function tieText(sim: Simulation, o: TribeTies | undefined, now: 'war' | 'hostile' | 'allied' | ''): string {
  const out: string[] = [];
  const day = (tick: number) => dayOfTick(sim, tick);
  const wars = o?.wars ?? [];
  if (now === 'war') {
    const w = wars[wars.length - 1];
    out.push(w && w[1] === -1 && w[0] >= 0 ? `At war ${wars.length > 1 ? 'again ' : ''}since day ${day(w[0])}.` : 'At war.');
  } else if (wars.length) {
    const [a, z] = wars[wars.length - 1];
    const when = a < 0 ? `until day ${day(z)}` : day(a) === day(z) ? `on day ${day(a)}` : `from day ${day(a)} to day ${day(z)}`;
    out.push(wars.length === 1 ? `At war ${when}.` : `At war ${wars.length} times, the last time ${when}.`);
  }
  if (now === 'hostile') out.push('On bad terms.');
  if (now === 'allied') out.push('Allied.');
  if (o) {
    if (o.killed && o.killedBy) out.push(`Killed ${fmt(o.killed)} of them and lost ${fmt(o.killedBy)} to them.`);
    else if (o.killed) out.push(`Killed ${fmt(o.killed)} of them.`);
    else if (o.killedBy) out.push(`Lost ${fmt(o.killedBy)} to them.`);
    if (o.came && o.went) out.push(`${fmt(o.came)} came over from them, ${fmt(o.went)} went over to them.`);
    else if (o.came) out.push(`${fmt(o.came)} came over from them.`);
    else if (o.went) out.push(`${fmt(o.went)} went over to them.`);
  }
  return out.join(' ');
}

function goneText(sim: Simulation, t: Tribe | undefined): string {
  return !t ? 'Gone long ago.' : t.extinctTick !== -1 ? `Gone since day ${dayOfTick(sim, t.extinctTick)}.` : '';
}

function tieRows(sim: Simulation, t: Tribe): { rows: TieRow[]; note: Line } {
  const r = tribeRelations(sim).get(t.id);
  const books = t.books?.others ?? [];
  const list: (TieRow & { weight: number })[] = [];
  const ids = new Set<TribeId>([...books.map((o) => o.id), ...(r ? [...r.war, ...r.hostile, ...r.allied] : [])]);
  ids.delete(t.id);
  let met = 0;
  for (const id of ids) {
    const o = books.find((e) => e.id === id);
    const now = !r ? '' : r.war.includes(id) ? 'war' : r.hostile.includes(id) ? 'hostile' : r.allied.includes(id) ? 'allied' : '';
    const other = sim.getTribe(id);
    const text = [tieText(sim, o, now), id === NONE ? '' : goneText(sim, other)].filter(Boolean).join(' ');
    if (!tieText(sim, o, now)) continue;
    if (other && other.extinctTick === -1) met++;
    const weight = (now === 'war' ? 1e6 : now === 'hostile' ? 1e5 : now === 'allied' ? 5e4 : 0) + (o ? 4 * (o.killed + o.killedBy) + 4 * o.wars.length + o.went + o.came : 0);
    list.push({ id, name: id === NONE ? [{ text: 'Creatures without a tribe' }] : tribeName(sim, id, o?.name).slice(1), hue: other ? other.hue : null, text, weight });
  }
  list.sort((a, b) => b.weight - a.weight || a.id - b.id);
  const notes: (string | Line)[] = [];
  const own = books.find((o) => o.id === t.id)?.killedBy ?? 0;
  if (own) notes.push(own === 1 ? 'One died in a fight among themselves.' : `${fmt(own)} died in fights among themselves.`);
  if (r) {
    const rest = r.others - met;
    if (!r.others) notes.push('There is no other tribe now.');
    else if (!met) notes.push('At peace with everybody so far.');
    else if (rest === 1) {
      const quiet = sim.state.tribes.find((x) => x.extinctTick === -1 && x.id !== t.id && !list.some((l) => l.id === x.id));
      if (quiet) notes.push(say`At peace with ${tribeName(sim, quiet.id)}.`);
    } else if (rest > 0) notes.push(`At peace with the other ${rest} tribes.`);
  } else if (!list.length) notes.push('They never fought and had no allies.');
  return { rows: list.map(({ weight: _w, ...row }) => row), note: notes.flatMap((n, i) => say`${i ? ' ' : ''}${n}`) };
}

function familyRows(sim: Simulation, t: Tribe): TieRow[] {
  const out: TieRow[] = [];
  const status = (id: TribeId): string => {
    const o = sim.getTribe(id);
    return o && o.extinctTick === -1 ? `${count(membersOf(sim, id).length, 'member')} now.` : goneText(sim, o);
  };
  const add = (id: TribeId, name: string, text: string) => {
    out.push({ id, name: tribeName(sim, id, name).slice(1), hue: sim.getTribe(id)?.hue ?? null, text: `${text} ${status(id)}` });
  };
  const b = t.books;
  if (t.parentTribeId !== NONE) add(t.parentTribeId, b?.parent ?? '', `Where they come from: ${b?.founders ? count(b.founders, 'member') : 'some'} left to start this tribe on day ${dayOfTick(sim, t.foundedTick)}.`);
  if (b) for (const s of b.splits) add(s.id, s.name, `Founded by ${count(s.n, 'member')} of this tribe on day ${dayOfTick(sim, s.tick)}.`);
  else for (const o of sim.state.tribes) if (o.parentTribeId === t.id) add(o.id, o.name, `Founded by members of this tribe on day ${dayOfTick(sim, o.foundedTick)}.`);
  return out;
}

function notable(sim: Simulation, t: Tribe, own: readonly Agent[], records: readonly LineageRecord[]): TribeFacts['people'] {
  const dl = dayLength(sim);
  const out: TribeFacts['people'] = [];
  if (t.founderId !== NONE && sim.lineageById.has(t.founderId)) {
    const p = storyPerson(sim, t.founderId);
    const now = p.alive ? sim.getAgent(t.founderId)?.tribeId : undefined;
    const left = now !== undefined && now !== t.id ? (now === NONE ? ', now without a tribe' : `, now with the ${(sim.getTribe(now)?.name ?? '').replace(/^the\s+/i, '')}`) : '';
    out.push({ what: 'Founder', who: agentName(sim, t.founderId), more: `${p.alive ? ',' : ''} ${p.fate}${left}` });
  }
  const best = <T>(list: readonly T[], value: (x: T) => number): T | undefined => {
    let top: T | undefined;
    for (const x of list) if (top === undefined || value(x) > value(top)) top = x;
    return top;
  };
  const dead = (id: AgentId): string => (sim.getAgent(id) ? '' : ', dead');
  const age = (l: LineageRecord): number => (l.deathTick === -1 ? sim.tick : l.deathTick) - l.birthTick;
  if (own.length) {
    const a = best(own, (x) => x.age)!;
    out.push({ what: 'Oldest', who: agentName(sim, a.id, a.name), more: `, ${ageDays(a.age, dl)} old` });
  } else {
    const l = best(records, age);
    if (l) out.push({ what: 'Longest life', who: agentName(sim, l.id), more: `, ${ageDays(age(l), dl)}` });
  }
  const parent = best(records, (l) => l.offspring);
  if (parent && parent.offspring > 1) out.push({ what: 'Most children', who: agentName(sim, parent.id), more: `, ${count(parent.offspring, 'child', 'children')}${own.length ? dead(parent.id) : ''}` });
  const kills = (l: LineageRecord): number => sim.getAgent(l.id)?.stats.kills ?? l.story?.stats.kills ?? 0;
  const fighter = best(records, kills);
  if (fighter && kills(fighter) > 1) out.push({ what: 'Most kills', who: agentName(sim, fighter.id), more: `, ${fmt(kills(fighter))} killed${own.length ? dead(fighter.id) : ''}` });
  return out;
}

function foodLines(sim: Simulation, t: Tribe, members: number): Line[] {
  const out: Line[] = [];
  const stock = Math.max(0, t.stockpile || 0);
  if (stock < 1) out.push(say`The store at their camp is empty.`);
  else out.push(say`${fmt(stock)} food in the store at their camp${members ? `, enough to feed all of them for ${about(stock / (members * AGENT_FOOD_PER_TICK), dayLength(sim))}` : ''}.`);
  const { tiles, share } = landShare(sim, t);
  if (tiles) out.push(say`They hold ${shareText(share)} of the land, ${count(tiles, 'tile')}.`);
  return out;
}

// ------------------------------------------------------------------ how they differ

type Averages = Pick<StatsSample, 'population' | 'geneMeans' | 'geneStd'>;
/** A smaller difference between two averages (genes run from 0 to 1) is not worth a word. */
const NOTICEABLE = 0.05;

function averages(list: readonly (readonly number[])[]): Averages {
  const n = list.length;
  const geneMeans = new Array<number>(GENE_COUNT).fill(n ? 0 : NaN);
  const geneStd = geneMeans.slice();
  for (const g of list) for (let i = 0; i < GENE_COUNT; i++) geneMeans[i] += (g[i] ?? 0) / n;
  for (const g of list) for (let i = 0; i < GENE_COUNT; i++) geneStd[i] += ((g[i] ?? 0) - geneMeans[i]) ** 2 / n;
  return { population: n, geneMeans, geneStd: geneStd.map(Math.sqrt) };
}

/** Members and those they are compared with: everybody else now, or everybody of its time for a tribe that is gone. */
function compared(sim: Simulation, t: Tribe, own: readonly Agent[], records: readonly LineageRecord[]): { own: Averages; rest: Averages } {
  if (t.extinctTick === -1) return { own: averages(own.map((a) => a.genes)), rest: averages(sim.state.agents.filter((a) => a.alive && a.tribeId !== t.id).map((a) => a.genes)) };
  const at = sim.state.stats.samples.filter((s) => s.tick >= t.foundedTick && s.tick <= t.extinctTick && s.population > 0);
  const mean = (get: (s: StatsSample) => number[]): number[] => GENES.map((_, i) => at.reduce((v, s) => v + get(s)[i], 0) / at.length);
  return {
    own: averages(records.flatMap((l) => (l.story ? [l.story.genes] : []))),
    rest: { population: at.length ? Math.round(at.reduce((v, s) => v + s.population, 0) / at.length) : 0, geneMeans: mean((s) => s.geneMeans), geneStd: mean((s) => s.geneStd) },
  };
}

function differLine(t: Tribe, c: { own: Averages; rest: Averages }): Line {
  const gone = t.extinctTick !== -1;
  if (c.own.population < 2) return gone ? [] : say`Too few of them are left to compare.`;
  if (c.rest.population < 2) return gone ? [] : say`There is nobody to compare them with.`;
  const changes = geneChanges(c.rest as StatsSample, c.own as StatsSample)
    .filter((x) => Math.abs(x.delta) >= NOTICEABLE)
    .slice(0, 4);
  if (!changes.length) return gone ? say`They were much like everybody else in their time.` : say`They are much like everybody else.`;
  const are = changes.filter((x) => GENE_WORDS[x.gene].copula).map((x) => x.phrase.replace(/^are /, ''));
  const verbs = changes.filter((x) => !GENE_WORDS[x.gene].copula).map((x) => (gone ? past(x.phrase) : x.phrase));
  const parts = [...(are.length ? [say`${gone ? 'were' : 'are'} ${listed(are)}`] : []), ...verbs.map((v) => say`${v}`)];
  return say`Compared with everybody else${gone ? ' in their time' : ''}, they ${listed(parts, parts.length > 1 && are.length > 1 ? ', and ' : ' and ')}.`;
}

/** The phrases of GENE_WORDS in the past tense: "see 12% further" becomes "saw 12% further". */
function past(phrase: string): string {
  const verbs: Record<string, string> = { see: 'saw', burn: 'burned', seek: 'sought', keep: 'kept', share: 'shared', breed: 'bred', can: 'could', resist: 'resisted', get: 'got' };
  return phrase.replace(/^\w+/, (v) => verbs[v] ?? v);
}

// ------------------------------------------------------------------ figures

function numberRows(sim: Simulation, t: Tribe, own: readonly Agent[]): TribeFacts['numbers'] {
  const dl = dayLength(sim);
  const out: TribeFacts['numbers'] = [];
  const b = t.books;
  if (b) {
    if (b.since > t.foundedTick) out.push([`Members on day ${dayOfTick(sim, b.since)}, when counting began`, fmt(b.start)]);
    else out.push(['Members at the founding', fmt(b.founders)]);
    out.push(['Born', `+${fmt(b.births)}`], ['Joined', `+${fmt(b.joined - b.founders)}`]);
    out.push([b.split ? `Left (${fmt(b.split)} with a new tribe)` : 'Left', `-${fmt(b.left)}`], ['Died', `-${fmt(deathsOf(b))}`]);
  }
  out.push(['Members now', fmt(own.length)], ['Largest size', fmt(Math.max(t.peakMembers, own.length))]);
  if (own.length) {
    let ill = 0;
    let age = 0;
    const roles: Partial<Record<Role, number>> = {};
    for (const a of own) {
      if (a.infection > 0) ill++;
      age += a.age / own.length;
      roles[a.role] = (roles[a.role] ?? 0) + 1;
    }
    out.push(['Ill now', fmt(ill)], ['Average age', ageDays(age, dl)]);
    for (const [r, many] of ROLE_WORDS) if (roles[r]) out.push([many.charAt(0).toUpperCase() + many.slice(1), fmt(roles[r]!)]);
  }
  return out;
}

// ------------------------------------------------------------------ all of it

/** Everything on the page of a tribe, or null when the world has no record of it (any more). */
export function tribeFacts(sim: Simulation, id: TribeId): TribeFacts | null {
  const t = sim.getTribe(id);
  if (!t) return null;
  const own = membersOf(sim, id);
  const records = recordsOf(sim, id);
  const causes = sorted(t.books ? t.books.deaths : deathsIn(records));
  const ties = tieRows(sim, t);
  const c = compared(sim, t, own, records);
  const gone = t.extinctTick !== -1;
  return {
    gone,
    lead: leadLines(sim, t, own),
    size: sizeLines(sim, t, own),
    deaths: deathLines(sim, t, causes, records),
    causes,
    ties: ties.rows,
    tiesNote: ties.note,
    family: familyRows(sim, t),
    people: notable(sim, t, own, records),
    food: gone ? [] : foodLines(sim, t, own.length),
    differ: differLine(t, c),
    numbers: numberRows(sim, t, own),
    genes: c.own.population && c.rest.population ? GENES.map((g, i) => ({ name: GENE_WORDS[g].name, own: c.own.geneMeans[i], rest: c.rest.geneMeans[i] })).filter((_, i) => GENES[i] !== 'hue') : [],
  };
}
