// OWNER: story page. "The story of this world" as data: what happened in a run, chosen and put into plain sentences
// for a page that can be read, printed, saved as a picture or sent (story.ts draws it). Pure: it reads the
// simulation state only (event log, statistics, family records, tribes, intervention log), so it runs in Node.
// Every sentence comes from something the state records. What is not recorded is left out, and what is known only
// in part (the log, the family records and the tribe list are capped) says so.
import { DEFAULT_CONFIG, PARAM_SPECS } from '../sim/config';
import { LIMITS } from '../sim/constants';
import { careAt, careDone, landDone } from '../sim/deeds';
import { findScenario } from '../sim/presets';
import type { Simulation } from '../sim/simulation';
import { ageDays } from '../sim/logtext';
import { theTribe } from '../sim/social';
import { NONE, type AgentId, type Intervention, type InterventionRecord, type LineageRecord, type SimConfig, type SimEvent, type Tribe } from '../sim/types';
import { clockOfTick, dayOfTick, tribeSummaries } from './analytics';
import { fmtInt, plural } from './dom';
import { describeEvolution } from './evolution';
import { worldRecords } from './find';
import { goalOf } from './goals';
import { changesMade, changesOf, plainLink, type RunLink } from './link';
import { myTribe, ordinal, standing } from './mytribe';
import { linkNames, type Line } from './namelinks';
import { samplesNow } from './samples';
import { bySender, isSent, ownDeeds } from './sender';
import { aliveOf, cap, count, dayLength, deathsBy, deepestFall, DIED_MANY, doer, firstSentence, flowsOf, hands, howDied, howMany, lastOnes, listOf, livingDescendants, members, numberIn, populationAt, readWorld, spanText, timesAsMany, tribeEnd, type Point, type Reading } from './story-base';
import { chooseBeats, disasterBeats, epidemicBeats, tollWeight, worldBeats, type Beat } from './story-events';

export interface StoryEvent {
  /** Number in the list and on the chart, from 1. */
  n: number;
  tick: number;
  day: number;
  text: string;
  /** Creatures alive then. */
  population: number;
}

export interface StoryTribe {
  id: number;
  name: string;
  hue: number;
  living: boolean;
  /** The user's own. */
  mine: boolean;
  text: string;
}

export interface StoryPerson {
  id: AgentId;
  name: string;
  /** What the creature is remembered for ("The oldest"). */
  title: string;
  text: string;
}

export interface WorldStory {
  experiment: string;
  seed: number;
  /** The moment the story is told, as day and clock ("Day 17, 14:00"). */
  day: number;
  clock: string;
  extinct: boolean;
  title: string;
  /** One or two sentences: the thing that mattered most. */
  headline: string;
  facts: { value: string; label: string }[];
  events: StoryEvent[];
  /** What the list of events cannot know, or null. */
  eventsNote: string | null;
  tribes: StoryTribe[];
  tribesNote: string | null;
  people: StoryPerson[];
  /** How the creatures changed, or null when it cannot be told. */
  changed: string | null;
  /** What the maker of the link did, when the world came as one (empty: it did not, or nothing yet). */
  sender: string[];
  /** What the user did (empty: nothing, while `sender` tells of something). */
  you: string[];
  /** The population over time, oldest first; the last point is now. */
  series: Point[];
  /** Settings of the start that differ from the experiment's own ("random disasters off"), or null. */
  startedWith: string | null;
  /** Address that starts the same world from its first day, without what was done in it. */
  link: string;
  /** Who did that, or is still to do it: "you", "the sender", both, or nobody (empty). */
  doers: string;
}

// ------------------------------------------------------------------ settings in words

const SWITCHES: Partial<Record<keyof SimConfig, string>> = { overgrazing: 'overgrazing', dayNight: 'day and night', seasons: 'the seasons', tribesEnabled: 'tribes', dayLength: 'the length of a day', daysPerSeason: 'the length of a season' };
export const settingName = (k: keyof SimConfig): string => PARAM_SPECS.find((p) => p.key === k)?.label.toLowerCase() ?? SWITCHES[k] ?? k;
export const settingValue = (v: unknown): string => (typeof v === 'number' ? String(Math.round(v * 100) / 100) : v ? 'on' : 'off');

/** The settings a run began with that are not the experiment's own. */
function startedWith(sim: Simulation): string | null {
  const own = { ...DEFAULT_CONFIG, ...findScenario(sim.state.scenarioId)?.config } as SimConfig;
  const list = (Object.keys(sim.state.startConfig ?? {}) as (keyof SimConfig)[]).filter((k) => k !== 'seed' && sim.state.startConfig![k] !== own[k]);
  if (!list.length) return null;
  return listOf(list.map((k) => (k === 'disasterRate' && !sim.state.startConfig![k] ? 'random disasters off' : `${settingName(k)} ${settingValue(sim.state.startConfig![k])}`)));
}

// ------------------------------------------------------------------ what you did

interface Act {
  tick: number;
  weight: number;
  text: string;
}
/** At most this many lines are told. */
const ACTS_MAX = 6;

/** The sum of the numbers that log entries give in the same words. */
const numbersIn = (list: readonly SimEvent[], re: RegExp): number => list.reduce((a, e) => a + (numberIn(re.exec(e.message)?.[1]) || 0), 0);

/**
 * How many were alive just before a blow: the last count, and since then those born, added and dead one by one. Of
 * several blows in one moment each finds those whom the ones before it left alive.
 */
function aliveJustBefore(r: Reading, blow: Beat, all: readonly Beat[]): number | null {
  const { sim, n } = r;
  const from = [...n.series].reverse().find((p) => p.tick < blow.tick);
  if (!from) return populationAt(n.series, blow.tick);
  const between = (t: number): boolean => t > from.tick && t < blow.tick;
  let k = from.population;
  for (const l of sim.state.lineage) {
    if (l.parents[0] !== NONE && between(l.birthTick)) k++;
    if (l.deathTick !== -1 && between(l.deathTick)) k--;
  }
  for (const e of sim.state.events) if (between(e.tick) && e.category === 'intervention') k += numberIn(/^(?:You )?(?:spawned|added) (\d[\d,]*) creatures?/i.exec(e.message)?.[1]) || 0;
  const earlier = all.filter((b) => b.tick === blow.tick && b.kind === 'meteor').sort((a, b) => (a.entry ?? 0) - (b.entry ?? 0));
  for (const b of earlier) {
    if (b === blow) break;
    k -= b.dead ?? 0;
  }
  return Math.max(k, blow.dead ?? 0);
}

/**
 * What was done by hand, in order of time, each with what came of it as far as the records tell: by the user, or
 * (`sender`) by the maker of the link that the world came as.
 */
function actsOf(r: Reading, sender: boolean): string[] {
  const { sim, n, family } = r;
  const log = sim.state.interventionLog.filter((x) => isSent(sim, x) === sender);
  /** Both did something: what the statistics count together is then taken from the entries of the log. */
  const both = log.length > 0 && log.length < sim.state.interventionLog.length;
  const you = doer(sender);
  const You = cap(you);
  const dl = dayLength(sim);
  const samples = sim.state.stats.samples;
  const acts: Act[] = [];
  const day = (t: number) => `day ${dayOfTick(sim, t)}`;
  type Rec<K extends Intervention['kind']> = { tick: number; intervention: Extract<Intervention, { kind: K }> };
  const of = <K extends Intervention['kind']>(kind: K): Rec<K>[] => log.filter((x): x is Rec<K> => x.intervention.kind === kind);
  const entries = r.events.filter((e) => e.category === 'intervention' && bySender(sim, e) === sender);
  /** "on day 3", or "between day 2 and day 5". */
  const when = (list: readonly { tick: number }[]): string => {
    const [a, b] = [day(list[0].tick), day(list[list.length - 1].tick)];
    return a === b ? `on ${a}` : `between ${a} and ${b}`;
  };
  /** The population just before something and a day later, once that day has passed. */
  const dayLater = (tick: number, blow?: Beat): string => {
    if (tick + dl > sim.state.tick) return '';
    const before = blow ? aliveJustBefore(r, blow, blows) : (populationAt(n.series, tick - 1) ?? populationAt(n.series, tick));
    const after = populationAt(n.series, tick + dl);
    return before === null || after === null ? '' : ` There were ${plural(before, 'creature')} just before, and ${fmtInt(after)} a day later.`;
  };
  /** Brush strokes and clicks count once each. */
  const often = (list: readonly InterventionRecord[]): string => {
    const k = changesMade(list).length;
    return k === 1 ? '' : k === 2 ? ' twice' : ` ${count(k)} times`;
  };

  // disasters: the same reading of the log as in "What happened", plus what came after
  const drops = of('disaster');
  const again = { ...r, used: new Set<SimEvent>() };
  const blows = [...epidemicBeats(again), ...disasterBeats(again)];
  const beats = blows.filter((b) => b.you && !!b.sender === sender).sort((a, b) => b.weight - a.weight || a.tick - b.tick);
  const shown = beats.slice(0, 3);
  for (const b of shown) {
    const before = populationAt(n.series, b.tick);
    const after = b.end === null ? null : populationAt(n.series, b.end);
    const then = b.kind === 'meteor' || b.end === null || b.end - b.tick < dl / 4 ? (b.dead || b.kind === 'bloom' ? dayLater(b.tick, b) : '') : before !== null && after !== null ? ` There were ${plural(before, 'creature')} when it began, and ${fmtInt(after)} when it was over.` : '';
    acts.push({ tick: b.tick, weight: 30 + b.weight, text: `On ${day(b.tick)} ${b.text.charAt(0).toLowerCase()}${b.text.slice(1)}${b.away ? ` ${b.away}` : ''}${then}` });
  }
  const more = drops.length - shown.reduce((a, b) => a + b.times, 0);
  if (more > 0) acts.push({ tick: drops[drops.length - 1].tick, weight: 9, text: beats.length ? `${You} started ${count(more)} more ${more === 1 ? 'disaster' : 'disasters'}.` : `${You} started ${count(more)} ${more === 1 ? 'disaster' : 'disasters'} ${when(drops)}.` });

  // creatures removed and killed: the statistics count them exactly, however long ago
  const list = of('remove');
  const removed = !both ? deathsBy(sim, 'removed') : list.length ? numbersIn(entries, /^(?:You )?removed (\d[\d,]*) creature/i) : 0;
  if (removed > 0) {
    const share = n.died > 0 ? Math.round((100 * removed) / n.died) : 0;
    acts.push({ tick: list[0]?.tick ?? 0, weight: 30 + tollWeight(removed, Math.max(n.peak, removed)), text: `${You} removed ${plural(removed, 'creature')}${list.length ? ` ${when(list)}` : ''}.${removed === n.died ? (n.now === 0 ? ' That was everybody who ever lived in this world.' : ' Nobody has died in any other way.') : share >= 5 ? ` That is ${share}% of all who ever died in this world.` : ''}` });
  }
  // the statistics count two things as killed by the user: those killed by hand, and those that painted land left nowhere to go
  const whole = !sim.state.interventionLogDropped;
  const hand = new Set(of('killAgent').map((x) => x.intervention.id));
  const smitten = deathsBy(sim, 'smitten');
  const lost = numbersIn(entries, /(\d[\d,]*) (?:creatures? )?(?:had nowhere to go|trapped and killed)/i);
  const killed = whole ? Math.min(smitten, [...hand].filter((id) => (family.byId.get(id)?.deathCause ?? 'smitten') === 'smitten').length) : Math.max(0, smitten - lost);
  const trapped = whole && !both ? smitten - killed : Math.min(smitten, lost);
  if (killed > 0) {
    const known = sim.state.lineage.filter((x) => x.deathCause === 'smitten' && (hand.has(x.id) || !whole)).sort((a, b) => a.deathTick - b.deathTick);
    if (killed <= 3 && known.length === killed) {
      for (const k of known) {
        const kids = family.children.get(k.id) ?? [];
        const alive = kids.filter((x) => x.deathTick === -1).length;
        acts.push({ tick: k.deathTick, weight: 28, text: `On ${day(k.deathTick)} ${you} killed ${k.name}, who was ${ageDays(k.deathTick - k.birthTick, dl)} old${kids.length ? ` and had ${kids.length === 1 ? 'one child' : `${count(kids.length)} children`}${aliveOf(kids.length, alive)}` : ''}.` });
      }
    } else acts.push({ tick: known[0]?.deathTick ?? 0, weight: 28 + Math.min(20, killed), text: `${You} killed ${plural(killed, 'creature')} by hand${known.length ? ` ${when(known.map((x) => ({ tick: x.deathTick })))}` : ''}.` });
  }

  // creatures healed: how long they lived on, and the children they had after it
  const firstHelp = new Map<AgentId, number>();
  for (const x of of('boostAgent')) if (!firstHelp.has(x.intervention.id)) firstHelp.set(x.intervention.id, x.tick);
  const healed = [...firstHelp].flatMap(([id, tick]) => {
    const rec = family.byId.get(id);
    if (!rec) return [];
    const kids = (family.children.get(id) ?? []).filter((k) => k.birthTick > tick);
    return [{ tick, rec, did: careDone(careAt(sim.state, id, tick), rec.name), kids: kids.length, span: (rec.deathTick === -1 ? sim.state.tick : rec.deathTick) - tick }];
  });
  healed.sort((a, b) => b.kids - a.kids || b.span - a.span || a.tick - b.tick);
  for (const { tick, rec, did, kids } of healed.slice(0, 3)) {
    const since = kids ? (kids === 1 ? 'one child' : `${count(kids)} children`) : '';
    const span = rec.deathTick - tick;
    const text =
      rec.deathTick === -1
        ? `On ${day(tick)} ${you} ${did}, who is still alive${since ? ` and has had ${since} since` : ''}.`
        : spanText(sim, span).startsWith('less')
          ? `On ${day(tick)} ${you} ${did}, who ${howDied(sim, rec)} less than an hour later.`
          : `On ${day(tick)} ${you} ${did}, who lived for another ${spanText(sim, span).replace(/^an? /, '')}${since ? `, had ${since} in that time` : ''} and ${howDied(sim, rec)} on ${day(rec.deathTick)}.`;
    acts.push({ tick, weight: 24 + Math.min(14, 4 * kids), text });
  }
  if (healed.length > 3) {
    const rest = healed.slice(3);
    const alive = rest.filter((x) => x.rec.deathTick === -1).length;
    acts.push({ tick: rest[0].tick, weight: 12, text: `${You} helped ${count(rest.length)} other ${rest.length === 1 ? 'creature' : 'creatures'}, ${alive ? `${count(alive)} of them still alive` : 'none of them alive now'}.` });
  }

  // creatures added
  const spawned = of('spawn');
  const added = entries.filter((e) => /^(?:Spawned|You added|Added)\b/i.test(e.message) && /creature/i.test(e.message));
  const sum = numbersIn(added, /(\d[\d,]*) creatures?/i);
  // the log keeps only its last entries: older ones are missing from the sum
  const older = spawned.length > 0 && (sim.state.events[0]?.tick ?? 0) > spawned[0].tick;
  if (spawned.length && (sum > 0 || older)) {
    const founded = [...new Set(added.filter((e) => /\bfounding the /i.test(e.message)).map((e) => (e.tribeId === undefined ? undefined : sim.getTribe(e.tribeId))))].filter((t): t is Tribe => t !== undefined && t.foundedTick > 0);
    const fate = (t: Tribe): string => (t.extinctTick === -1 ? `${theTribe(t)}, who have ${members(r.members(t.id))} today` : `${theTribe(t)}, who were gone by ${day(t.extinctTick)}`);
    acts.push({ tick: spawned[0].tick, weight: 24 + Math.min(30, (100 * sum) / Math.max(1, n.peak)), text: `${You} added ${sum === 0 ? 'creatures' : `${older ? 'at least ' : ''}${plural(sum, 'creature')}`} ${when(spawned)}.${founded.length && founded.length <= 3 ? ` They founded ${listOf(founded.map(fate))}.` : ''}` });
  }

  // food, soil and land
  const food = of('addFood');
  if (food.length) {
    const later = food[0].tick + dl <= sim.state.tick ? flowsOf(samples, food[0].tick, food[0].tick + dl) : null;
    const starved = later?.causes.find((c) => c[0] === 'starvation')?.[1] ?? 0;
    const twice = changesMade(food).length > 1;
    acts.push({ tick: food[0].tick, weight: 20 + Math.min(8, changesMade(food).length), text: `${You} put out food${often(food)} ${when(food)}.${later ? ` In the day after${twice ? ' the first time' : ''}, ${later.births ? plural(later.births, 'creature') : 'no creature'} ${later.births > 1 ? 'were' : 'was'} born and ${starved ? `${fmtInt(starved)} starved` : 'none starved'}.` : ''}` });
  }
  const noFood = of('removeFood');
  if (noFood.length) acts.push({ tick: noFood[0].tick, weight: 18, text: `${You} destroyed food${often(noFood)} ${when(noFood)}.${dayLater(noFood[0].tick)}` });
  const soil = of('fertilize');
  if (soil.length) {
    const signs = new Set(soil.map((x) => x.intervention.amount > 0));
    acts.push({ tick: soil[0].tick, weight: 14, text: `${You} ${signs.size > 1 ? 'changed' : signs.has(true) ? 'enriched' : 'drained'} the soil${often(soil)} ${when(soil)}.` });
  }
  const land = of('paintTerrain');
  if (land.length) {
    acts.push({ tick: land[0].tick, weight: 18 + tollWeight(trapped, n.peak), text: `${You} ${landDone(land.map((x) => x.intervention.terrain))} ${when(land)}${trapped ? `, and ${plural(trapped, 'creature')} died because of it` : ''}.` });
  }

  // settings: from the value they had before to the last one chosen
  const sc = findScenario(sim.state.scenarioId);
  const base = { ...DEFAULT_CONFIG, ...sc?.config, ...sim.state.startConfig } as SimConfig;
  const known = sc !== undefined && !sim.state.interventionLogDropped;
  const changes = new Map<keyof SimConfig, { from: unknown; to: unknown; tick: number }>();
  const own = new Set<InterventionRecord>(log);
  const now: Partial<Record<keyof SimConfig, unknown>> = { ...base };
  for (const x of sim.state.interventionLog) {
    if (x.intervention.kind !== 'setConfig') continue;
    for (const [k, to] of Object.entries(x.intervention.patch) as [keyof SimConfig, unknown][]) {
      const c = changes.get(k);
      if (own.has(x)) {
        if (c) c.to = to;
        else changes.set(k, { from: now[k], to, tick: x.tick });
      }
      now[k] = to;
    }
  }
  const settings = [...changes].filter(([, c]) => !known || c.from !== c.to).sort((a, b) => a[1].tick - b[1].tick);
  if (settings.length) {
    const say = ([k, c]: (typeof settings)[number]): string =>
      typeof c.to === 'boolean' || (k === 'disasterRate' && c.to === 0) ? `switched ${settingName(k)} ${c.to ? 'on' : 'off'}` : known ? `changed ${settingName(k)} from ${settingValue(c.from)} to ${settingValue(c.to)}` : `set ${settingName(k)} to ${settingValue(c.to)}`;
    const few = settings.slice(0, 3);
    const at = few[0][1].tick;
    const before = populationAt(n.series, at);
    const rest = settings.length - few.length;
    const span = few[few.length - 1][1].tick;
    acts.push({
      tick: at,
      weight: 26,
      text: `${cap(when([{ tick: at }, { tick: span }]))} ${you} ${listOf([...few.map(say), ...(rest ? [`changed ${count(rest)} more ${rest === 1 ? 'setting' : 'settings'}`] : [])])}.${before !== null && sim.state.tick - at > dl / 2 ? ` Since then the population has gone from ${fmtInt(before)} to ${fmtInt(n.now)}.` : ''}`,
    });
  }

  if (!acts.length) return [`What ${you} did left no lasting mark on this world.`];
  const all = acts.length <= ACTS_MAX;
  const told = acts
    .sort((a, b) => b.weight - a.weight || a.tick - b.tick)
    .slice(0, ACTS_MAX)
    .sort((a, b) => a.tick - b.tick || b.weight - a.weight)
    .map((a) => a.text);
  return all ? told : [...told, `${You} did more than this. Only what mattered most is listed.`];
}

// ------------------------------------------------------------------ who is worth remembering

function rememberedPeople(r: Reading): StoryPerson[] {
  const { sim, n, family } = r;
  const lin = sim.state.lineage;
  const out: StoryPerson[] = [];
  if (lin.length < 3) return out;
  const day = (t: number) => dayOfTick(sim, t);
  const ageOf = (x: LineageRecord) => (x.deathTick === -1 ? sim.state.tick : x.deathTick) - x.birthTick;
  const aged = (x: LineageRecord): string => `${ageDays(ageOf(x), dayLength(sim))} old`;
  // the same creatures as in "Records of this world", ties included (find.ts)
  const records = worldRecords(sim);
  const full = (x: LineageRecord): string => {
    const id = sim.getAgent(x.id)?.tribeId ?? x.tribeId;
    const t = id === NONE ? undefined : sim.getTribe(id);
    return t ? `${x.name} of ${theTribe(t)}` : x.name;
  };
  const add = (x: LineageRecord, title: string, text: string) => {
    const same = out.find((p) => p.id === x.id);
    if (!same) out.push({ id: x.id, name: full(x), title, text });
    else {
      same.title = `${same.title}, and ${title.charAt(0).toLowerCase()}${title.slice(1)}`;
      same.text += ` ${text}`;
    }
  };
  const ever = family.complete ? '' : ' on record';

  const last = n.now === 0 ? lastOnes(r).records : [];
  if (last.length === 1) {
    const { deathCause: cause, deathTick } = last[0];
    const age = `${aged(last[0])}.`;
    // how and when it died stands in the headline, unless the user took it
    add(last[0], 'The last one alive', cause && cause !== 'removed' && cause !== 'smitten' ? `Lived to be ${age}` : `${cap(howDied(sim, last[0]))} on day ${day(deathTick)}, ${age}`);
  }

  const old = family.byId.get(records.find((x) => x.kind === 'life')?.id ?? NONE) ?? lin[0];
  const grown = old.birthTick < 0 ? ' Was already grown when the world began.' : '';
  add(old, `The oldest${ever}`, (old.deathTick === -1 ? `${cap(aged(old))} and still alive.` : old === last[0] && last.length === 1 ? 'Nobody else grew that old.' : `Lived to be ${aged(old)} and ${howDied(sim, old)} on day ${day(old.deathTick)}.`) + grown);

  // many with as many children: it was nothing special
  const parents = records.find((x) => x.kind === 'children');
  const parent = parents && family.byId.get(parents.id);
  if (parents && parent && parents.others <= 5) {
    const most = parents.value;
    const kids = family.children.get(parent.id) ?? [];
    const alive = kids.filter((k) => k.deathTick === -1).length;
    const tied = parents.others;
    add(parent, `The most children${ever}`, `Had ${count(most)} children${n.now === 0 || kids.length !== most ? '' : aliveOf(most, alive)}.${tied ? ` ${cap(count(tied))} other${tied === 1 ? '' : 's'} had as many.` : ''}`);
  }

  // the first creature most of the living come from
  if (n.now >= 10) {
    let best: LineageRecord | null = null;
    let family0 = 0;
    for (const x of lin) {
      if (x.parents[0] !== NONE || x.parents[1] !== NONE || !x.offspring) continue;
      const k = livingDescendants(family, x.id);
      if (k > family0) {
        family0 = k;
        best = x;
      }
    }
    if (best && family0 >= Math.max(3, 0.05 * n.now)) add(best, 'The most descendants', `${family0 === n.now ? `All ${fmtInt(n.now)}` : `${fmtInt(family0)} of the ${fmtInt(n.now)}`} creatures alive today come from ${best.name}${best.birthTick <= 0 ? ', who was there at the start' : ''}.`);
  }

  // kills and gifts: exact for the living and for the dead whose stories are kept; older deaths only left milestones in the log
  type Best = { rec: LineageRecord; value: number; alive: boolean; atLeast?: boolean };
  let fierce: Best | null = null;
  let kind: Best | null = null;
  let all = true;
  for (const rec of lin) {
    const a = rec.deathTick === -1 ? sim.getAgent(rec.id) : undefined;
    const stats = a?.stats ?? rec.story?.stats;
    if (!stats) {
      all = false;
      continue;
    }
    if (stats.kills > (fierce?.value ?? 1)) fierce = { rec, value: stats.kills, alive: !!a };
    if (stats.shared > (kind?.value ?? 9.5)) kind = { rec, value: stats.shared, alive: !!a };
  }
  if (!all) {
    for (const e of r.events) {
      const k = numberIn(/has (?:now )?killed (\d+) others/i.exec(e.message)?.[1]);
      const rec = e.agentId === undefined ? undefined : family.byId.get(e.agentId);
      if (rec && rec.deathTick !== -1 && !rec.story && k > (fierce?.value ?? 1)) fierce = { rec, value: k, alive: false, atLeast: true };
    }
  }
  const known = all && family.complete ? '' : ' on record';
  if (fierce) add(fierce.rec, `The fiercest${known}`, `${fierce.alive ? 'Has killed' : `Killed${fierce.atLeast ? ' at least' : ''}`} ${count(fierce.value)} others in fights.`);
  if (kind) add(kind.rec, `The most generous${known}`, `${kind.alive ? 'Has given' : 'Gave'} ${fmtInt(kind.value)} food to others.`);
  return out;
}

// ------------------------------------------------------------------ the tribes and what became of them

const TRIBES_MAX = 8;

function tribeFates(r: Reading): { tribes: StoryTribe[]; note: string | null } {
  const { sim, n, family } = r;
  const day = (t: number) => dayOfTick(sim, t);
  const origin = (t: Tribe): string => {
    if (t.foundedTick === 0) return 'Here from the start';
    if (t.parentTribeId !== NONE) {
      const parent = sim.getTribe(t.parentTribeId);
      return `Left ${parent ? theTribe(parent) : 'another tribe'} on day ${day(t.foundedTick)}`;
    }
    const founder = family.byId.get(t.founderId)?.name;
    return `Founded on day ${day(t.foundedTick)}${founder ? ` by ${founder}` : ''}`;
  };
  /** "At war with the Fokclan." from the pairs the simulation keeps (a pair is a * 2^20 + b). */
  const partners = (id: number, pairs: readonly number[] | undefined): string[] =>
    (pairs ?? []).flatMap((k) => {
      const [a, b] = [Math.floor(k / 1048576), k % 1048576];
      const o = a === id ? sim.getTribe(b) : b === id ? sim.getTribe(a) : undefined;
      return o && o.extinctTick === -1 ? [theTribe(o)] : [];
    });
  const few = (names: string[]): string => (names.length > 4 ? `${count(names.length)} other tribes` : listOf(names));
  const out: StoryTribe[] = [];
  const living = tribeSummaries(sim);
  for (const s of living) {
    const t = sim.getTribe(s.id);
    if (!t) continue;
    const foes = partners(t.id, sim.state.diplomacy?.wars);
    const friends = partners(t.id, sim.state.diplomacy?.alliances);
    const rel = `${foes.length ? ` At war with ${few(foes)}.` : ''}${friends.length ? ` Allied with ${few(friends)}.` : ''}`;
    const most = t.peakMembers >= 1.25 * s.members && t.peakMembers - s.members >= 3 ? `, ${fmtInt(t.peakMembers)} at the most` : '';
    out.push({ id: t.id, name: cap(theTribe(t)), hue: t.hue, living: true, mine: false, text: `${cap(members(s.members))} today${most}. ${origin(t)}.${rel}` });
  }
  for (const t of sim.state.tribes.filter((x) => x.extinctTick !== -1).sort((a, b) => b.peakMembers - a.peakMembers || a.extinctTick - b.extinctTick)) {
    const end = tribeEnd(r, t) ?? 'ended';
    const same = t.foundedTick > 0 && day(t.foundedTick) === day(t.extinctTick);
    out.push({ id: t.id, name: cap(theTribe(t)), hue: t.hue, living: false, mine: false, text: `${origin(t)}, ${end} ${same ? 'the same day' : `on day ${day(t.extinctTick)}`}. ${cap(members(t.peakMembers))} at the most.` });
  }
  // room for the largest there ever were: one that shrank to a handful matters more to the story than a small new one
  const size = (t: StoryTribe): number => sim.getTribe(t.id)?.peakMembers ?? 0;
  const largest = new Set([...out].sort((a, b) => size(b) - size(a)).slice(0, TRIBES_MAX));
  // and always for the user's own, whatever its size
  const own = out.find((t) => t.id === myTribe(sim)?.id);
  if (own) {
    const place = standing(sim);
    own.mine = true;
    own.text = `Your tribe${own.living && place && place.of > 1 ? `, ${place.rank === 1 ? 'the largest' : `${ordinal(place.rank)} in size`} of ${place.of}` : ''}. ${own.text}`;
    if (!largest.has(own)) {
      largest.delete([...largest].pop()!);
      largest.add(own);
    }
  }
  const tribes = out.filter((t) => largest.has(t));
  const notes: string[] = [];
  const more = Math.max(out.length, sim.state.nextTribeId - 1) - tribes.length;
  if (more > 0) notes.push(`${cap(count(more))} more ${more === 1 ? 'tribe is' : 'tribes are'} not listed.`);
  const alone = n.now - living.reduce((a, s) => a + s.members, 0);
  if (alone > 0 && out.length) notes.push(`${cap(count(alone))} ${alone === 1 ? 'creature belongs' : 'creatures belong'} to no tribe.`);
  if (!out.length && sim.state.tick > 0) notes.push(n.now > 0 ? 'No tribe has formed yet.' : 'No tribe ever formed.');
  return { tribes, note: notes.join(' ') || null };
}

// ------------------------------------------------------------------ title and headline

interface Lead {
  weight: number;
  title: string;
  headline: string;
}

const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

function chooseLead(r: Reading, beats: readonly Beat[]): Lead {
  const { sim, n, family } = r;
  const s = sim.state;
  const day = (t: number) => dayOfTick(sim, t);
  const today = day(s.tick);
  const start = n.start ?? n.series[0].population;
  const samples = s.stats.samples;
  const byYou = deathsBy(sim, 'removed') + deathsBy(sim, 'smitten');
  const who = byYou ? hands(sim, 'removed', 'smitten') : '';
  const nowAlive = `On day ${today}, ${n.now === 1 ? 'one creature is' : `${fmtInt(n.now)} creatures are`} alive.`;
  const leads: Lead[] = [];

  if (n.now === 0 && n.died > 0) {
    const last = lastOnes(r);
    const end = day(last.tick >= 0 ? last.tick : s.tick);
    const [x] = last.records;
    if (byYou > n.died / 2 && (x?.deathCause === 'removed' || x?.deathCause === 'smitten')) {
      return { weight: 1000, title: `The world ${who} emptied`, headline: byYou === n.died ? `All ${fmtInt(n.died)} creatures that ever lived here were taken by ${who}, the last of them on day ${end}.` : `Of the ${fmtInt(n.died)} creatures that ever lived here, ${who} took ${fmtInt(byYou)}, the last of them on day ${end}.` };
    }
    const gone = last.records.length === 1 && x.deathCause ? `${x.name}, the last creature of this world, ${howDied(sim, x)} on day ${end}.` : `The last creatures of this world died on day ${end}.`;
    return { weight: 1000, title: `The world that ended on day ${end}`, headline: `${gone} ${plural(start, 'creature')} had begun it, and ${n.born ? `${fmtInt(n.born)} more ${n.born === 1 ? 'was' : 'were'} born` : 'none was ever born'}.` };
  }

  const fall = deepestFall(n.series);
  const lost = fall ? fall.from.population - fall.to.population : 0;
  const fell = fall ? flowsOf(samples, fall.from.tick, fall.to.tick) : null;

  // one blow: a disaster or a plague that killed many
  for (const b of beats) {
    if (!b.kind || !b.dead || b.dead < 5) continue;
    const pop = populationAt(n.series, b.tick - 1) ?? populationAt(n.series, b.tick) ?? n.peak;
    const share = Math.min(1, b.dead / Math.max(1, pop, n.now));
    const great = share >= 0.25;
    const title =
      b.kind === 'meteor' ? (b.you ? `The day ${doer(b.sender)} dropped a meteor` : 'The day the meteor fell')
      : b.kind === 'plague' ? (b.you ? `The plague ${doer(b.sender)} started` : 'The plague')
      : b.kind === 'coldsnap' ? (great ? 'The great cold snap' : 'The cold snap')
      : b.kind === 'blight' ? 'The blight'
      : great ? 'The great drought' : 'The drought';
    const began = `On day ${day(b.tick)} ${lower(firstSentence(b.text))}`;
    // it broke the world: tell how far down it went
    const broke = fall && fell && b.kind !== 'meteor' && lost >= 0.35 * fall.from.population && fall.to.tick > b.tick && b.dead >= 0.5 * fell.deaths;
    const cost = broke
      ? `By day ${day(fall.to.tick)}, only ${fmtInt(fall.to.population)} of ${fmtInt(fall.from.population)} creatures were left.${n.now >= 1.5 * fall.to.population && n.now - fall.to.population >= 5 ? ` ${nowAlive}` : ''}`
      : b.kind === 'meteor'
        ? // the same number as under "What you did"; the last count (pop) decides only how much it weighs
          `It killed ${fmtInt(b.dead)} of ${fmtInt(aliveJustBefore(r, b, beats) ?? Math.max(pop, b.dead))} creatures.${today > day(b.tick) ? ` ${nowAlive}` : ''}`
        : `${plural(b.dead, 'creature')} ${b.kind === 'plague' ? `died of ${/\bplagues\b/.test(began) ? 'them' : 'it'}` : 'starved while it lasted'}. ${nowAlive}`;
    leads.push({ weight: 34 + 130 * share + (b.you ? 8 : 0), title, headline: `${began} ${cost}` });
  }
  if (byYou >= 10 && byYou >= 0.1 * n.peak) leads.push({ weight: 34 + (130 * byYou) / Math.max(n.peak, n.died), title: who === doer() ? 'A world under your thumb' : who === doer(true) ? "A world under the sender's thumb" : 'A world taken apart by hand', headline: `${cap(who)} took ${fmtInt(byYou)} of the ${fmtInt(n.died)} lives that ended here. ${nowAlive}` });

  // a long fall
  if (fall && fell && fall.from.population >= 20 && lost >= Math.max(10, 0.35 * fall.from.population)) {
    const share = lost / fall.from.population;
    const [top] = fell.causes;
    const cause = top && top[1] > fell.deaths / 2 ? top[0] : null;
    const old = s.lineage.filter((x) => x.deathCause === 'old_age' && x.deathTick > fall.from.tick && x.deathTick <= fall.to.tick);
    const founders = cause === 'old_age' && family.complete && old.filter((x) => x.generation === 0).length > old.length / 2;
    const title =
      founders ? 'When the first ones grew old'
      : cause === 'starvation' ? (share >= 0.7 ? 'The great hunger' : 'The hungry days')
      : cause === 'disease' ? 'The days of plague'
      : cause === 'combat' ? 'The days of fighting'
      : cause === 'old_age' ? 'A world growing old'
      : 'The great decline';
    const why = founders ? ' Most of those who died were old, and most of the old had been here from the start.' : cause ? ` Most of those who died ${howMany(sim, DIED_MANY, cause)}.` : '';
    const back = n.now >= 1.25 * fall.to.population && n.now - fall.to.population >= 5 ? ` By day ${today} there were ${fmtInt(n.now)}.` : '';
    leads.push({ weight: 30 + 62 * share, title, headline: `There were ${fmtInt(fall.from.population)} creatures on day ${day(fall.from.tick)}. On day ${day(fall.to.tick)}, only ${fmtInt(fall.to.population)} were left.${why}${back}` });
  }

  // several tribes gone within a day
  const gone = s.tribes.filter((t) => t.extinctTick > 0 && t.peakMembers >= 8).sort((a, b) => a.extinctTick - b.extinctTick);
  let worst: Tribe[] = [];
  for (const t of gone) {
    const same = gone.filter((x) => x.extinctTick >= t.extinctTick && x.extinctTick - t.extinctTick <= dayLength(sim));
    if (same.length > 1 && same.reduce((a, x) => a + x.peakMembers, 0) > worst.reduce((a, x) => a + x.peakMembers, 0)) worst = same;
  }
  if (worst.length) {
    const [a, z] = [worst[0].extinctTick, worst[worst.length - 1].extinctTick];
    const pop = populationAt(n.series, Math.max(0, a - dayLength(sim))) ?? n.peak;
    const share = Math.min(1, worst.reduce((k, t) => k + t.peakMembers, 0) / Math.max(1, pop));
    const blow = beats.filter((b) => b.kind && (b.dead ?? 0) > 0 && b.tick <= z && b.tick >= a - dayLength(sim) / 2).sort((p, q) => (q.dead ?? 0) - (p.dead ?? 0))[0];
    const names = worst.length <= 3 ? `${cap(listOf(worst.map(theTribe)))} were gone` : `${cap(count(worst.length))} tribes were gone`;
    if (share >= 0.2) leads.push({ weight: 44 + 60 * share + (blow?.you ? 14 : 0), title: `${cap(count(worst.length))} tribes gone in ${day(a) === day(z) ? 'one day' : 'a day and a night'}`, headline: `${blow ? `On day ${day(blow.tick)} ${lower(firstSentence(blow.text))} ` : ''}${names} by day ${day(z)}. ${nowAlive}` });
  }

  // growth
  const tribes = tribeSummaries(sim);
  const alone = n.now - tribes.reduce((a, t) => a + t.members, 0);
  const inTribes = tribes.length < 2 || 2 * alone >= n.now ? '' : `, ${alone ? 'most of them ' : ''}in ${count(tribes.length)} tribes`;
  if (start > 0 && n.now >= 1.4 * start && n.now >= 0.8 * n.peak) {
    const times = n.now / start;
    const full = n.now >= 0.75 * sim.config.maxAgents || s.tick - n.peakTick >= 2 * dayLength(sim);
    leads.push({ weight: 36 + Math.min(44, 20 * Math.log2(times)), title: times >= 1.9 && full ? 'A world that filled up' : 'A world on the rise', headline: `${plural(start, 'creature')} began this world. After ${spanText(sim, s.tick)} there are ${fmtInt(n.now)}${times >= 1.9 ? `, ${timesAsMany(times)}` : ''}${times >= 1.9 ? inTribes : ''}.` });
  }

  // one tribe above all others, or one of the first tribes brought low
  const biggest = tribes.length ? sim.getTribe(tribes[0].id) : undefined;
  if (biggest && s.nextTribeId > 3 && biggest.foundedTick > 0) {
    const share = tribes[0].members / Math.max(1, n.now);
    if (share >= 0.4 && tribes[0].members >= 10) leads.push({ weight: 34 + 60 * (share - 0.3), title: `The rise of ${theTribe(biggest)}`, headline: `${cap(theTribe(biggest))} have only been here since day ${day(biggest.foundedTick)}. On day ${today}, ${fmtInt(tribes[0].members)} of the ${fmtInt(n.now)} creatures alive belong to them.` });
  }
  for (const t of s.tribes) {
    const now = r.members(t.id);
    if (t.foundedTick !== 0 || t.peakMembers < 20 || now > 0.4 * t.peakMembers) continue;
    const ended = t.extinctTick !== -1;
    leads.push({
      weight: 30 + (60 * (t.peakMembers - now)) / Math.max(1, n.peak) + (ended ? 6 : 0),
      title: ended ? `The end of ${theTribe(t)}` : `The fall of ${theTribe(t)}`,
      headline: `${cap(theTribe(t))} were here from the start and once had ${members(t.peakMembers)}. ${ended ? `On day ${day(t.extinctTick)} there were none left.` : `On day ${today}, ${now === 1 ? 'one is' : `${fmtInt(now)} are`} left.`}`,
    });
  }

  // war
  const war = beats.filter((b) => b.group === 'war').sort((a, b) => b.weight - a.weight)[0];
  const fights = deathsBy(sim, 'combat');
  if (war && fights > 0) {
    // who fights whom stands among the events and with the tribes
    const pairs = (s.diplomacy?.wars ?? []).filter((k) => [Math.floor(k / 1048576), k % 1048576].every((id) => sim.getTribe(id)?.extinctTick === -1)).length;
    const now = pairs === 0 ? 'no tribes are' : pairs === 1 ? 'two tribes are' : `${count(pairs)} pairs of tribes are`;
    leads.push({ weight: 28 + Math.min(60, (160 * fights) / Math.max(1, n.died)), title: pairs ? 'A world at war' : 'A world that went to war', headline: `${plural(fights, 'creature')} ${fights === 1 ? 'has' : 'have'} been killed in fights since this world began. On day ${today}, ${now} at war.` });
  }

  // a young world
  if (s.tick < 1.3 * dayLength(sim)) {
    const born = n.born === 1 ? 'one was born' : n.born ? `${fmtInt(n.born)} were born` : 'none was born';
    const died = n.died === 1 ? 'one died' : n.died ? `${fmtInt(n.died)} died` : 'none died';
    leads.push({
      weight: 74,
      title: s.tick === 0 ? 'Before the first day' : s.tick < 0.6 * dayLength(sim) ? 'The first hours' : 'The first day',
      headline: s.tick === 0 ? `${plural(n.now, 'creature')} ${n.now === 1 ? 'is' : 'are'} here. Their story has not begun yet.` : `${plural(start, 'creature')} began this world. In the first ${spanText(sim, s.tick).replace(/^an? /, '')}, ${born} and ${died}.`,
    });
  }

  leads.push({ weight: 30, title: 'A quiet world', headline: `${nowAlive} ${plural(start, 'creature')} had begun this world. Since then ${fmtInt(n.born)} ${n.born === 1 ? 'was' : 'were'} born and ${fmtInt(n.died)} died.` });
  return leads.sort((a, b) => b.weight - a.weight)[0];
}

// ------------------------------------------------------------------ one moment

export const scenarioName = (sim: Simulation): string => findScenario(sim.state.scenarioId)?.name ?? (sim.state.scenarioId || 'Unknown');

/** "You" becomes "I", as the user sends it. Not inside a tribe's name, which the user may have typed. */
function firstPerson(sim: Simulation, text: string): string {
  const names = sim.state.tribes.map((t) => t.name).filter((x) => /\byour?\b/i.test(x)).sort((a, b) => b.length - a.length);
  const mine = (part: string): string => part.replace(/\b(by|to|for|with|from|of|at) you\b/g, '$1 me').replace(/\b[Yy]ou\b/g, 'I').replace(/\byour\b/g, 'my').replace(/\bYour\b/g, 'My');
  if (!names.length) return mine(text);
  const parts = text.split(new RegExp(`(${names.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'i'));
  return parts.map((part, i) => (i % 2 ? part : mine(part))).join('');
}

/**
 * The latest news in one or two sentences, for a picture of this moment: what happened within a day (something heavier
 * within three), or else how many live here. The user sends it, so their own deeds are told as "I".
 */
export function headlineNow(sim: Simulation): string {
  const r = readWorld(sim);
  const day = dayLength(sim);
  /** Of numbers that were true once only what is still true now is news, and a first birth is so for half a day. */
  const past = (b: Beat): boolean => b.group === 'start' || b.group === 'peak' || (!b.news && (b.group === 'fall' || b.group === 'recovery' || b.group === 'tribes'));
  const beats = worldBeats(sim, r);
  // a meteor of the user's own is the news, also when the log has said since what became of those it hit
  const blows = beats.filter((b) => b.you && !b.sender && b.kind === 'meteor' && (b.dead ?? 0) > 0 && b.tick >= sim.state.tick - day / 2);
  const last = blows[blows.length - 1];
  const over = r.n.now === 0;
  // unless the others died of something else, or the user did something greater since
  if (last && (!over || lastOnes(r).tick - last.tick <= 1) && !beats.some((b) => b.you && b.tick > last.tick && b.weight > last.weight)) return `I dropped ${blows.length === 1 ? 'a meteor' : `${count(blows.length)} meteors`}: ${fmtInt(blows.reduce((a, b) => a + (b.dead ?? 0), 0))} killed.${over ? ' Nobody is left.' : ''}`;
  const news = beats
    .filter((b) => !past(b) && b.tick >= sim.state.tick - (/^The first child\b/.test(b.text) ? 0.5 : b.weight >= 40 ? 3 : 1) * day && (b.you || b.weight >= 24))
    .sort((a, b) => b.tick - a.tick || b.weight - a.weight)[0];
  if (news) return firstPerson(sim, news.news ?? news.text);
  if (r.n.now === 0) return 'Nobody is alive here.';
  const sizes = sim.state.tribes.map((t) => (t.extinctTick === -1 ? r.members(t.id) : 0)).filter((k) => k > 0);
  const members = sizes.reduce((a, k) => a + k, 0);
  const tribes = `in ${count(sizes.length)} ${sizes.length === 1 ? 'tribe' : 'tribes'}`;
  return `${plural(r.n.now, 'creature')} ${r.n.now === 1 ? 'lives' : 'live'} ${!members ? 'here' : members === r.n.now ? tribes : `here, ${fmtInt(members)} of them ${tribes}`}.`;
}

/** What the user played for in this run, and how it went. */
function goalLines(sim: Simulation): string[] {
  const goal = goalOf(sim);
  const end = sim.state.goal?.end;
  if (!goal) return [];
  return [`Your goal was to ${lower(goal.title)}. ${end ? `You ${end.won ? 'reached' : 'missed'} it on day ${dayOfTick(sim, end.tick)}. ${end.why}` : 'It is not decided yet.'}`];
}

// ------------------------------------------------------------------ names that open their pages

/**
 * A sentence of the story with its names as links. Tribes are found as "the Wolf Pack"; creatures are the ones it is
 * `about`, those named by the log at `tick`, who founded a tribe or died then, and those the user healed or killed.
 */
export function storyLine(sim: Simulation, text: string, about: readonly AgentId[] = [], tick = -1): Line {
  const s = sim.state;
  const then = tick < 0 ? [] : s.events.filter((e) => e.tick === tick);
  const some = (ids: readonly (number | undefined)[]): number[] => ids.filter((id): id is number => id !== undefined && id !== NONE);
  const creatures = some([
    ...about,
    ...then.flatMap((e) => [e.agentId, ...(e.agents ?? []), ...((e.agentId === undefined ? undefined : sim.lineageById.get(e.agentId))?.parents ?? [])]),
    ...(tick < 0 ? [] : [...s.tribes.filter((t) => t.foundedTick === tick).map((t) => t.founderId), ...s.lineage.filter((l) => l.deathTick === tick).map((l) => l.id)]),
    ...(about.length || tick >= 0 ? [] : s.interventionLog.map((x) => ('id' in x.intervention ? x.intervention.id : undefined))),
  ]);
  // a tribe that shares its name with another is known by the log entry only
  const bare = (t: Tribe): string => theTribe(t).slice(4);
  const shared = (id: number): boolean => s.tribes.filter((t) => bare(t) === bare(sim.getTribe(id)!)).length > 1;
  const tribes = some(then.flatMap((e) => [e.tribeId, ...(e.tribes ?? [])])).filter((id) => sim.getTribe(id) && shared(id));
  return linkNames(sim, text, creatures, tribes, s.tick);
}

// ------------------------------------------------------------------ the whole story

/** The story of a world as it is now. `page`: the address of the running page, for the link. */
export function buildStory(sim: Simulation, page?: string): WorldStory {
  const r = readWorld(sim);
  const { n } = r;
  const s = sim.state;
  const beats = worldBeats(sim, r);
  const lead = chooseLead(r, beats);
  const fates = tribeFates(r);
  const first = s.events[0];
  const goals = goalLines(sim);
  const own = ownDeeds(sim);
  const theirs = s.interventionLog.some((x) => isSent(sim, x));
  const all = changesOf(sim);
  const sent = all.filter((x) => isSent(sim, x)).length;
  return {
    experiment: scenarioName(sim),
    seed: sim.config.seed,
    day: dayOfTick(sim, s.tick),
    clock: clockOfTick(sim, s.tick),
    extinct: n.now === 0 && n.died > 0,
    title: lead.title,
    headline: lead.headline,
    facts: [
      { value: fmtInt(n.now), label: 'alive now' },
      { value: fmtInt(n.peak), label: `at the most, on day ${dayOfTick(sim, n.peakTick)}` },
      { value: fmtInt(n.born), label: 'born' },
      { value: fmtInt(n.died), label: 'died' },
    ],
    events: chooseBeats(beats).map((b, i) => ({ n: i + 1, tick: b.tick, day: dayOfTick(sim, b.tick), text: b.text, population: populationAt(n.series, b.tick) ?? n.series[0].population })),
    eventsNote: first && first.id > 1 ? `The world remembers its latest ${fmtInt(LIMITS.events)} events, back to day ${dayOfTick(sim, first.tick)}. Of the time before that, only the tribes and the numbers are known.` : null,
    tribes: fates.tribes,
    tribesNote: fates.note,
    people: rememberedPeople(r),
    // with too few alive or too little time there is no trend to speak of, and the sentence would only say so
    changed: n.now >= 10 && s.tick >= dayLength(sim) ? describeEvolution(sim, samplesNow(sim)).text : null, // as the Overview says it at this moment
    sender: theirs ? actsOf(r, true) : [],
    you: own ? [...goals, ...actsOf(r, false)] : !theirs ? [...goals, 'You changed nothing. All of this happened by itself.'] : goals.length ? [...goals, 'You changed nothing yourself.'] : [],
    series: n.series,
    startedWith: startedWith(sim),
    link: plainLink(sim, page),
    doers: !all.length ? '' : !sent ? doer() : sent === all.length ? doer(true) : `${doer()} and ${doer(true)}`,
  };
}

/** Below what the sender did: who that is, and whether the user did anything at all. */
export const senderNote = (s: WorldStory): string => `This world came as a link. The sender is whoever made it.${s.you.length ? '' : ' You have not changed anything in it.'}`;

/** What the address at the foot of the page brings, after "the same world from its first day". `link`: the full link, once it is ready. */
export function linkNote(s: WorldStory, link: RunLink | null): string {
  const own = s.startedWith !== null;
  if (link && !link.short) {
    const n = link.changes === 1 ? 'change' : `${fmtInt(link.changes)} changes`;
    const whose = s.doers === doer() ? `your ${n}` : s.doers === doer(true) ? `the sender's ${n}` : `the ${n} made in it`;
    const what = [...(own ? ['its settings'] : []), ...(link.changes ? [whose] : [])];
    return what.length ? `, with ${listOf(what)}` : '';
  }
  const without = [...(own ? ['its settings'] : []), ...(s.doers ? [`what ${s.doers} did`] : [])];
  return without.length ? `, without ${listOf(without)}${link?.short === 'too-long' ? ' (too much for a link: send the saved world)' : ''}` : '';
}
/** Who made it and what it is, at the foot. */
export const madeWith = (experiment: string, seed: number, own: string | null = null): string => `Made with Artificial Life. ${experiment}, seed ${seed}${own ? `, started with ${own}` : ''}.`;

/** The story as plain text, for a message or a letter. */
export function storyText(s: WorldStory, link: RunLink | null = null): string {
  const out: string[] = [s.title, '', s.headline, '', s.facts.map((f) => `${f.value} ${f.label}`).join(' · '), ''];
  out.push('What happened', ...s.events.map((e) => `Day ${e.day}: ${e.text}`), ...(s.eventsNote ? [s.eventsNote] : []), '');
  if (s.tribes.length || s.tribesNote) out.push('The tribes and what became of them', ...s.tribes.map((t) => `${t.name}: ${t.text}`), ...(s.tribesNote ? [s.tribesNote] : []), '');
  if (s.people.length) out.push('Worth remembering', ...s.people.map((p) => `${p.title}: ${p.name}. ${p.text}`), '');
  if (s.changed) out.push('How they changed', s.changed, '');
  if (s.sender.length) out.push('What the sender did', ...s.sender, senderNote(s), '');
  if (s.you.length) out.push('What you did', ...s.you, '');
  out.push(`${madeWith(s.experiment, s.seed, s.startedWith)} Told on ${s.clock.replace(/^Day/, 'day')}.`);
  out.push(link && !link.short ? link.url : s.link);
  return out.join('\n');
}
