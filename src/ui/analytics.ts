import { paintTribeSwatch, tribeColor as paletteColor } from '../render/colors';
import { MARKER_NAME, isColorMarker } from '../render/geneLayer';
/**
 * Overview panel (OWNER: UI panels). From top to bottom: a few plain sentences about what is happening now
 * (describeNow), key numbers with small trend lines, one population chart, the tribes list, and the detailed
 * charts folded under "More charts". Everything is read from the simulation (sim.state, sim.state.stats).
 * Cheap when nothing changed: charts are rebuilt only when a new sample arrives (or the range or gene changes).
 *
 * This module also holds the labels, colours and calendar helpers shared with the inspector and the event log.
 * It has no DOM access at import time, so its pure helpers (describeNow, tribeSummaries, dayOfTick, ...) run
 * in node tests.
 */
import './analytics.css';
import type { SimConfig } from '../sim/types';
import type { Simulation } from '../sim/simulation';
import {
  DEATH_CAUSES,
  GENE_COUNT,
  GENES,
  HIST_BINS,
  NONE,
  type ActionKind,
  type AgentId,
  type DeathCause,
  type Disaster,
  type DisasterKind,
  type GeneName,
  type Role,
  type SimEvent,
  type StatsSample,
  type TerrainType,
  type Tribe,
  type TribeId,
} from '../sim/types';
import { TERRAIN_INFO } from '../sim/constants';
import { ROLES, currentSummary, emptyCauses } from '../sim/stats';
import { DAY_START, estimateCarryingCapacity, tileCapacity } from '../sim/ecology';
import { SOCIAL_TUNING } from '../sim/social';
import { BarChart, COLORS, Heatmap, LineChart, Sparkline, StackedAreaChart, esc, formatNum, formatValue } from './charts';
import { GENE_WORDS, describeEvolution, type EvolutionRow, type EvolutionSummary } from './evolution';
import { lastDeaths } from '../sim/chronicle';
import { CAUSE_WORDS } from '../sim/words';
import { store } from './dom';
import { buildDownload, downloadBlob, exportFileName, runInWords } from './export';
import { createChoice, createFigures } from './figures';
import { createMarkList, renderMarkKey, type EventMark } from './marklist';
import { collectMarks, shortText } from './marks';
import { isMine, ordinal } from './mytribe';
import { chartsPicture, type LegendItem } from './picture';
import { eventLine, linkNames, writeLine, type NameOpener } from './namelinks';
import { samplesNow } from './samples';
import { whoDid } from './sender';
import { inUse, mineMark, tribesToShow, whenLeft } from './tribelist';

export interface AnalyticsPanel {
  /** Refresh from the simulation (called a few times a second by the app; cheap when nothing changed). */
  update(sim: Simulation, force?: boolean): void;
}

export interface AnalyticsPanelOptions {
  /** Move the camera to a world position. */
  onJump?(x: number, y: number): void;
  /** Open the page of a tribe, or the list of all tribes, also those that are gone (NONE). */
  onTribe?(id: TribeId): void;
  /** Open the record of a creature named in a sentence. */
  onAgent?(id: AgentId): void;
  /** Colour the creatures on the map by a gene (index into GENES), or stop (-1): the evolution headline's button. */
  onShowGene?(gene: number): void;
  /** The gene the creatures on the map are coloured by now, -1 for none. */
  geneShown?(): number;
  /** Short confirmation (e.g. after an export download). */
  onNotify?(message: string): void;
}

// ------------------------------------------------------------------ shared labels and colours

const NEUTRAL = '#6b675d';
const OTHER = COLORS.slate;

/** What an agent is doing, as a short phrase ("Looking for food"). */
export const ACTION_LABELS: Record<ActionKind, string> = {
  idle: 'Idling',
  wander: 'Wandering',
  explore: 'Exploring',
  forage: 'Looking for food',
  eat: 'Eating',
  rest: 'Resting',
  flee: 'Fleeing',
  attack: 'Fighting',
  share: 'Sharing food',
  mate: 'Courting',
  socialize: 'Socializing',
  gohome: 'Going home',
  deposit: 'Storing food at camp',
  withdraw: 'Taking food from camp',
};

/** The same actions as options the brain weighs (the inspector's "Why" list). */
export const OPTION_LABELS: Record<ActionKind, string> = {
  idle: 'Idle',
  wander: 'Wander',
  explore: 'Explore',
  forage: 'Look for food',
  eat: 'Eat',
  rest: 'Rest',
  flee: 'Flee',
  attack: 'Attack',
  share: 'Share food',
  mate: 'Court a mate',
  socialize: 'Socialize',
  gohome: 'Go home',
  deposit: 'Store food at camp',
  withdraw: 'Take food from camp',
};

/** The one name of each cause of death and of each gene, shared with the event log (src/sim/words.ts). */
const names = <K extends string>(words: Record<K, { name: string }>) => Object.fromEntries((Object.keys(words) as K[]).map((k) => [k, words[k].name])) as Record<K, string>;
export const CAUSE_LABELS: Record<DeathCause, string> = names(CAUSE_WORDS);
/** Births and deaths differ in lightness and by a dashed line, so they can be told apart without seeing red and green. */
const BIRTHS = '#b9d79f';
const DEATHS = '#d4604a';
const DEATHS_DASH = [5, 3];

/** Neighbors in the stack stay apart for color-blind readers, too (checked pair by pair). */
export const CAUSE_COLORS: Record<DeathCause, string> = {
  starvation: COLORS.ochre,
  old_age: COLORS.slate,
  combat: COLORS.rust,
  disease: '#bcd8a3',
  disaster: COLORS.water,
  removed: COLORS.sand,
  smitten: COLORS.clay,
};
export const ROLE_LABELS: Record<Role, string> = { none: 'Unassigned', forager: 'Forager', warrior: 'Warrior', caretaker: 'Caretaker', explorer: 'Explorer' };
export const ROLE_COLORS: Record<Role, string> = { none: NEUTRAL, forager: COLORS.sage, warrior: COLORS.rust, caretaker: COLORS.sand, explorer: COLORS.water };

export const GENE_LABELS: Record<GeneName, string> = names(GENE_WORDS);

/** Tribe colour used everywhere (map bodies, territory, charts, swatches). */
export function tribeColor(hue: number): string {
  return paletteColor(hue);
}

// ------------------------------------------------------------------ calendar

function dayLenOf(sim: Simulation): number {
  return Math.max(1, Math.round(sim.config.dayLength || 600));
}

/**
 * Calendar day (1-based) of a tick, numbered exactly like the top-bar clock: "Day 1" is the first
 * day, and the clock starts DAY_START into it (same formula as ecology's clock), so the event log,
 * inspector and stats never label a moment with a different day than the clock showed.
 */
export function dayOfTick(sim: Simulation, tick: number): number {
  const dl = dayLenOf(sim);
  return Math.floor((Math.max(0, tick) + Math.round(DAY_START * dl)) / dl) + 1;
}

/**
 * The same calendar as a continuous position for chart x axes ("Day 7.5" = half way through the
 * clock's Day 7): Math.floor(dayPosOfTick(t)) === dayOfTick(t), so a chart and the event log agree.
 */
export function dayPosOfTick(sim: Simulation, tick: number): number {
  const dl = dayLenOf(sim);
  return (Math.max(0, tick) + Math.round(DAY_START * dl)) / dl + 1;
}

/** "Day 3, 14:00": the calendar day and the clock time (to 10 minutes) of a tick. */
export function clockOfTick(sim: Simulation, tick: number): string {
  return clockOfDayPos(dayPosOfTick(sim, tick));
}

/** The season (0 spring to 3 winter) and the year (from 1) of a calendar day, counted as the simulation does. */
export function seasonOfDay(sim: Simulation, day: number): { season: number; year: number } {
  const quarter = Math.max(1, Math.round(sim.config.daysPerSeason || 3));
  return { season: Math.floor((day - 1) / quarter) % 4, year: Math.floor((day - 1) / (4 * quarter)) + 1 };
}

/** "14:00": the clock time (to 10 minutes, truncated) of a calendar position (dayPosOfTick). */
export function timeOfDayPos(pos: number): string {
  const day = Math.floor(pos + 1e-9);
  const mins = Math.max(0, Math.min(24 * 60 - 1, Math.floor((pos - day) * 24 * 60 + 1e-6)));
  const hh = Math.floor(mins / 60);
  const mm = Math.floor((mins % 60) / 10) * 10;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** "Day 3, 14:00" for a calendar position (dayPosOfTick), as the event log and the clock write it. */
export function clockOfDayPos(pos: number): string {
  return `Day ${fmtInt(Math.floor(pos + 1e-9))}, ${timeOfDayPos(pos)}`;
}

const HOUR = 1 / 24;
/** Chart steps along the calendar, in days: whole hours of the clock, then whole days. */
const DAY_STEPS = [HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];

/**
 * Tick positions for a chart x axis in calendar positions (dayPosOfTick): on the clock's hours when the range
 * is short, otherwise on whole days (midnight), so the labels read "Day 3" or "12:00", never "Day 1.32". The left
 * end stands for the first day, and the right end for the last day unless its midnight is on the axis, so every
 * chart says from when to when it runs; with room for three labels there are at least three. No label stands there
 * twice: where an hour would come on two days there are whole days only, or, with too few of them, the later hour.
 */
export function dayTicks(x0: number, x1: number, target: number): number[] {
  if (!(x1 > x0) || !Number.isFinite(x0) || !Number.isFinite(x1)) return Number.isFinite(x0) ? [x0] : [];
  const want = (x1 - x0) / Math.max(1, target);
  let k = DAY_STEPS.findIndex((st) => st >= want * 0.75);
  if (k < 0) k = DAY_STEPS.length - 1;
  const few = Math.min(3, target);
  let out = ticksEvery(DAY_STEPS[k], x0, x1, target);
  while (out.length < few && k > 0) out = ticksEvery(DAY_STEPS[--k], x0, x1, target);
  if (DAY_STEPS[k] >= 1) return out;
  const label = (v: number) => dayTickLabel(v, v === x0 || v === x1);
  const once = out.filter((v, i) => !out.slice(i + 1).some((w) => label(w) === label(v)));
  if (once.length === out.length) return out;
  const days = ticksEvery(1, x0, x1, target);
  return days.length >= few ? days : once;
}

function ticksEvery(step: number, x0: number, x1: number, target: number): number[] {
  const near = (0.65 * (x1 - x0)) / (target + 1); // labels closer than this would touch
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  const out = [x0];
  // whole-day steps start on Day 1 + k * step, so a step of 5 reads Day 1, 6, 11 ... like a calendar
  const base = step >= 1 ? 1 : 0;
  for (let k = Math.ceil((x0 - base) / step - 1e-9); out.length < 60; k++) {
    const v = Number((base + k * step).toFixed(9)); // no coarser, or 08:00 reads 07:50
    if (v > x1 + 1e-9) break;
    // an hour at the very end would be written there as its day, which already stands on the axis
    if (v - x0 >= near && (step >= 1 || x1 - v > 1e-9 || Number.isInteger(v))) out.push(v);
  }
  const lastDay = Math.floor(x1 + 1e-9);
  if (Math.floor(x0 + 1e-9) !== lastDay && !out.some((v) => same(v, lastDay))) {
    while (out.length > 1 && x1 - out[out.length - 1] < near) out.pop();
    out.push(x1);
  }
  return out;
}

/** Axis label for a calendar position from dayTicks: "Day 3" at midnight and at the ends of the axis, otherwise the time of day. */
export function dayTickLabel(pos: number, end = false): string {
  const day = Math.round(pos);
  if (Math.abs(pos - day) < 1e-6) return `Day ${fmtInt(day)}`;
  return end ? `Day ${fmtInt(Math.floor(pos))}` : timeOfDayPos(pos);
}

// ------------------------------------------------------------------ plain-language summaries (pure)

const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-US');
const plural = (n: number, noun: string, many = `${noun}s`): string => `${fmtInt(n)} ${Math.round(n) === 1 ? noun : many}`;

/** "A", "A and B", "A, B and C", "A, B and 3 others". */
function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}

/** A round figure for "about N": 2 significant digits. */
function roundAbout(v: number): number {
  if (!(v > 0)) return 0;
  const mag = Math.pow(10, Math.max(0, Math.floor(Math.log10(v)) - 1));
  return Math.round(v / mag) * mag;
}

/** Standing plant food on the map and the most it can hold now (sum of tile capacities). */
export function landFood(sim: Simulation): { food: number; capacity: number } {
  const w = sim.state.world;
  let food = 0;
  let capacity = 0;
  for (let i = 0; i < w.food.length; i++) {
    const f = w.food[i];
    if (f > 0) food += f;
    capacity += tileCapacity(sim, i);
  }
  return { food, capacity };
}

/** Living agents per tribe (from the agents themselves, so the numbers match the population). */
function census(sim: Simulation): { pop: number; loners: number; infected: number; members: Map<TribeId, number> } {
  let pop = 0;
  let loners = 0;
  let infected = 0;
  const members = new Map<TribeId, number>();
  for (const a of sim.state.agents) {
    if (!a.alive) continue;
    pop++;
    if (a.infection > 0) infected++;
    if (a.tribeId === NONE) loners++;
    else members.set(a.tribeId, (members.get(a.tribeId) ?? 0) + 1);
  }
  return { pop, loners, infected, members };
}

const PAIR = 1048576; // social.ts pair keys: smaller id * 2^20 + larger id

/**
 * Pairs of living tribes at war and allied: as the event log announced them (state.diplomacy), or from the
 * tribe relations with the same thresholds when an older save has no diplomacy record.
 */
export function tribePairs(sim: Simulation, ids: ReadonlySet<TribeId>): { wars: [TribeId, TribeId][]; alliances: [TribeId, TribeId][] } {
  const wars: [TribeId, TribeId][] = [];
  const alliances: [TribeId, TribeId][] = [];
  const d = sim.state.diplomacy;
  if (d && Array.isArray(d.wars) && Array.isArray(d.alliances)) {
    const decode = (k: number, out: [TribeId, TribeId][]) => {
      const a = Math.floor(k / PAIR);
      const b = k - a * PAIR;
      if (ids.has(a) && ids.has(b) && a !== b) out.push([a, b]);
    };
    for (const k of d.wars) decode(k, wars);
    for (const k of d.alliances) decode(k, alliances);
    return { wars, alliances };
  }
  const list = [...ids].sort((a, b) => a - b);
  for (let i = 0; i < list.length; i++) {
    const ta = sim.getTribe(list[i]);
    if (!ta) continue;
    for (let j = i + 1; j < list.length; j++) {
      const tb = sim.getTribe(list[j]);
      if (!tb) continue;
      const m = meanRelation(ta, tb);
      if (m < SOCIAL_TUNING.warDeclare) wars.push([ta.id, tb.id]);
      else if (m > SOCIAL_TUNING.alliance) alliances.push([ta.id, tb.id]);
    }
  }
  return { wars, alliances };
}

function meanRelation(a: Tribe, b: Tribe): number {
  const v = ((a.relations[b.id] ?? 0) + (b.relations[a.id] ?? 0)) / 2;
  return Number.isFinite(v) ? v : 0;
}

/** How a tribe stands with the other living tribes: ids, the largest tribes first. `others`: how many there are. */
export interface TribeRelations {
  war: TribeId[];
  /** Hostile without a declared war: members of the two tribes treat each other as enemies. */
  hostile: TribeId[];
  allied: TribeId[];
  others: number;
}

/** Relations of every living tribe. */
export function tribeRelations(sim: Simulation): Map<TribeId, TribeRelations> {
  const { members } = census(sim);
  const living = sim.state.tribes.filter((t) => t.extinctTick === -1 && (members.get(t.id) ?? 0) > 0);
  const out = new Map(living.map((t): [TribeId, TribeRelations] => [t.id, { war: [], hostile: [], allied: [], others: living.length - 1 }]));
  const { wars, alliances } = tribePairs(sim, new Set(out.keys()));
  for (const [a, b] of wars) {
    out.get(a)!.war.push(b);
    out.get(b)!.war.push(a);
  }
  for (const [a, b] of alliances) {
    out.get(a)!.allied.push(b);
    out.get(b)!.allied.push(a);
  }
  const bySize = (a: TribeId, b: TribeId) => (members.get(b) ?? 0) - (members.get(a) ?? 0) || a - b;
  for (const t of living) {
    const r = out.get(t.id)!;
    for (const o of living) if (o.id !== t.id && !r.war.includes(o.id) && !r.allied.includes(o.id) && meanRelation(t, o) <= SOCIAL_TUNING.warHostile) r.hostile.push(o.id);
    for (const l of [r.war, r.hostile, r.allied]) l.sort(bySize);
  }
  return out;
}

const landTiles = new WeakMap<Simulation, { terrain: Uint8Array; version: number; n: number }>();

/** The land a tribe holds: tiles, and their share of all tiles that creatures can walk on. */
export function landShare(sim: Simulation, t: Tribe): { tiles: number; share: number; of: number } {
  const w = sim.state.world;
  let c = landTiles.get(sim);
  if (!c || c.terrain !== w.terrain || c.version !== (w.navVersion ?? 0)) {
    let n = 0;
    for (let i = 0; i < w.terrain.length; i++) if (TERRAIN_INFO[w.terrain[i] as TerrainType]?.passable) n++;
    landTiles.set(sim, (c = { terrain: w.terrain, version: w.navVersion ?? 0, n }));
  }
  const tiles = t.extinctTick === -1 && Number.isFinite(t.territory) ? Math.max(0, t.territory) : 0;
  return { tiles, share: c.n ? Math.min(1, tiles / c.n) : 0, of: c.n };
}

/** "8%", "under 1%", "none". */
export function shareText(share: number): string {
  return share <= 0 ? 'none' : share < 0.01 ? 'under 1%' : `${Math.round(share * 100)}%`;
}

export interface TribeSummary {
  id: TribeId;
  name: string;
  hue: number;
  /** Living members. */
  members: number;
  /** 1 for the largest; tribes of the same size share a place, as in "9th of 11" at the top (standing in mytribe.ts). */
  place: number;
  /** Food in the camp store. */
  stored: number;
  /** Camp position (world units). */
  x: number;
  y: number;
  /** Tiles held, and their share of all land (0 to 1). */
  tiles: number;
  share: number;
  /** Relations to the other living tribes in words, e.g. "At war with Crimson Raiders". */
  relations: string;
}

/** Living tribes, largest first, with their relations in words. */
export function tribeSummaries(sim: Simulation): TribeSummary[] {
  const { members } = census(sim);
  const nameOf = (id: TribeId) => sim.getTribe(id)?.name ?? `Tribe ${id}`;
  const out: TribeSummary[] = [];
  for (const [id, r] of tribeRelations(sim)) {
    const t = sim.getTribe(id)!;
    const parts: string[] = [];
    if (r.war.length) parts.push(`at war with ${listNames(r.war.map(nameOf))}`);
    if (r.hostile.length) parts.push(`on bad terms with ${listNames(r.hostile.map(nameOf))}`);
    if (r.allied.length) parts.push(`allied with ${listNames(r.allied.map(nameOf))}`);
    let relations = parts.join('; ');
    if (!relations) relations = r.others > 0 ? 'at peace' : 'the only tribe';
    relations = relations[0].toUpperCase() + relations.slice(1);
    const stored = Number.isFinite(t.stockpile) ? Math.max(0, t.stockpile) : 0;
    const { tiles, share } = landShare(sim, t);
    out.push({ id, name: t.name, hue: t.hue, members: members.get(id) ?? 0, place: 1, stored, x: t.homeX, y: t.homeY, tiles, share, relations });
  }
  out.sort((a, b) => b.members - a.members || a.id - b.id);
  out.forEach((t, i) => (t.place = i && out[i - 1].members === t.members ? out[i - 1].place : i + 1));
  return out;
}

const DISASTER_NOUN: Record<DisasterKind, string> = {
  drought: 'a drought',
  blight: 'a blight',
  bloom: 'a period of abundance',
  plague: 'a plague outbreak',
  meteor: 'a meteor strike',
  coldsnap: 'a cold snap',
};
const DISASTER_NOUNS: Record<DisasterKind, string> = {
  drought: 'droughts',
  blight: 'blights',
  bloom: 'periods of abundance',
  plague: 'plague outbreaks',
  meteor: 'meteor strikes',
  coldsnap: 'cold snaps',
};

function daysLeftText(d: Disaster, tick: number, dl: number): string {
  const left = Math.max(0, d.startTick + d.duration - tick) / dl;
  if (left >= 1.5) return `${Math.round(left)} days left`;
  if (left >= 0.75) return 'about a day left';
  return 'less than a day left';
}

const capFirst = (t: string): string => (t ? t[0].toUpperCase() + t.slice(1) : t);

/** What it takes to say a distance or a speed in words: tiles of the map and the hours of its day. */
export type Measures = Pick<SimConfig, 'tileSize' | 'dayLength'>;

/** A distance as readers see it everywhere, in tiles of the map: "9.8 tiles", "154 tiles". */
export function tilesText(units: number, config: Measures): string {
  const n = units / config.tileSize;
  const text = n < 9.95 ? n.toFixed(1).replace(/\.0$/, '') : fmtInt(Math.round(n));
  return `${text} ${text === '1' ? 'tile' : 'tiles'}`;
}

/** A speed (units per tick) likewise: "4.4 tiles an hour". */
export const speedText = (perTick: number, config: Measures): string => `${tilesText((perTick * Math.max(1, config.dayLength)) / 24, config)} an hour`;

/**
 * Text written by the simulation (thoughts, life stories, event messages), shown without dashes: a spaced dash
 * between two clauses becomes a comma, a dash between numbers becomes "to".
 */
export function plainText(t: string): string {
  if (!t || !/[\u2012-\u2015]/.test(t)) return t;
  return t
    .replace(/(\d)\s*[\u2012-\u2015]\s*(\d)/g, '$1 to $2')
    .replace(/\s*[\u2012-\u2015]\s*/g, ', ')
    .replace(/,\s*,/g, ',');
}

/**
 * Births and deaths over the last day, counted the same way wherever they are shown (the Overview "Now"
 * sentence and the Key numbers): from the last stats sample at least a day old (exclusive) up to now,
 * including the flows not yet sampled. While the run is younger than a day, the window starts at the
 * beginning of the run (`sinceStart`), and `fromPopulation` is the founding population (before any births
 * of the first tick), so "grown by N since the start" and "N births" add up. `added` is what births and
 * deaths leave unexplained: creatures that joined without being born here. Null before the first sample.
 */
export function lastDayFlows(sim: Simulation): { births: number; deaths: number; added: number; fromTick: number; fromPopulation: number; sinceStart: boolean } | null {
  const s = sim.state;
  const samples = s.stats.samples;
  if (!samples.length) return null;
  const tick = s.tick;
  const dl = dayLenOf(sim);
  let ref = -1;
  for (let i = samples.length - 1; i >= 0; i--) {
    if (samples[i].tick <= tick - dl) {
      ref = i;
      break;
    }
  }
  let births = s.stats.counters.births;
  let deaths = s.stats.counters.deaths;
  for (let i = samples.length - 1; i > ref; i--) {
    births += samples[i].births;
    deaths += samples[i].deaths;
  }
  let pop = 0;
  for (const a of s.agents) if (a.alive) pop++;
  const flows = (fromTick: number, fromPopulation: number, sinceStart: boolean) => ({ births, deaths, added: Math.max(0, Math.round(pop - fromPopulation - births + deaths)), fromTick, fromPopulation, sinceStart });
  if (ref >= 0) return flows(samples[ref].tick, samples[ref].population, false);
  const first = samples[0];
  return flows(first.tick, Math.max(0, first.population - first.births - (first.added ?? 0) + first.deaths), true);
}

/** Who died last and of what, and how to go on: the sentences for a world in which nobody is alive. */
function endText(sim: Simulation): string[] {
  const end = lastDeaths(sim);
  if (!end.length) return ['Add creatures to bring it to life.'];
  const day = `on day ${dayOfTick(sim, end[0].deathTick)}`;
  const causes = emptyCauses();
  for (const l of end) if (l.deathCause) causes[l.deathCause]++;
  const [only, second] = DEATH_CAUSES.filter((c) => causes[c] > 0);
  const { many } = CAUSE_WORDS[only ?? 'old_age'];
  let who = `The last ${fmtInt(end.length)} creatures died ${day}`;
  if (end.length === 1) who = `The last one, ${end[0].name}, ${only ? CAUSE_WORDS[only].one : 'died'} ${day}`;
  else if (only && !second) who = `The last ${fmtInt(end.length)} ${many.endsWith('by you') ? 'were' : 'died'} ${many} ${day}`;
  return [`${who}.`, 'Add creatures to start again, or go back in time.'];
}

/** A sentence about now: with the tribes and creatures it names, or the event it retells, for links to their pages. */
export interface NowSentence {
  text: string;
  tribes?: TribeId[];
  agents?: AgentId[];
  event?: SimEvent;
}

/** The sentences of nowSentences(), as plain text. */
export function describeNow(sim: Simulation): string[] {
  return nowSentences(sim).map((l) => l.text);
}

/**
 * Three to six short plain sentences about what is happening now, from the simulation's real state only:
 * the population and its tribes, the change over the last day, food against what the land can hold and
 * feed, wars, disease, disasters under way and the latest major event. A sentence is left out when its
 * data is missing (no samples yet, a single tribe, nobody sick, ...).
 */
export function nowSentences(sim: Simulation): NowSentence[] {
  const s = sim.state;
  const tick = s.tick;
  const dl = dayLenOf(sim);
  const lines: ({ order: number; prio: number } & NowSentence)[] = [];
  const add = (order: number, prio: number, text: string, who: Omit<NowSentence, 'text'> = {}) => lines.push({ order, prio, text, ...who });
  const { pop, loners, infected, members } = census(sim);
  const tribes = members.size;

  // 1. who is alive
  if (pop === 0) ['No creatures are alive.', ...endText(sim)].forEach((t, i) => add(i / 10, i / 10, t, { agents: lastDeaths(sim).slice(0, 1).map((l) => l.id) }));
  else if (pop === 1) add(0, 0, `Only one creature is alive${loners === 0 ? ', the last of its tribe' : ''}.`);
  else if (tribes === 0) add(0, 0, `${plural(pop, 'creature')} are alive${s.config.tribesEnabled ? ', none of them in a tribe' : ''}.`);
  else if (loners === 0) add(0, 0, `${plural(pop, 'creature')} live in ${plural(tribes, 'tribe')}.`);
  else add(0, 0, `${plural(pop, 'creature')}: ${fmtInt(pop - loners)} in ${plural(tribes, 'tribe')} and ${fmtInt(loners)} on ${loners === 1 ? 'its' : 'their'} own.`);

  // 2. change over the last day (or since the first sample when the run is younger than a day)
  // (the same window and counts as the Key numbers' births and deaths; see lastDayFlows)
  const flows = lastDayFlows(sim);
  const since = !!flows && flows.sinceStart;
  const news = !!flows && flows.births + flows.deaths + flows.added > 0;
  if (flows && (!since || flows.fromTick <= tick - dl * 0.1) && (pop > 0 || news)) {
    const { births, deaths, added } = flows;
    const delta = pop - flows.fromPopulation;
    const steady = Math.abs(delta) <= Math.max(1, Math.round(flows.fromPopulation * 0.01));
    const when = since ? 'since the start' : 'over the last day';
    let text: string;
    if (steady) text = since ? `The population has held steady ${when}` : `The population held steady ${when}`;
    else if (delta > 0) text = since ? `The population has grown by ${fmtInt(delta)} ${when}` : `The population grew by ${fmtInt(delta)} ${when}`;
    else text = since ? `The population has fallen by ${fmtInt(-delta)} ${when}` : `The population fell by ${fmtInt(-delta)} ${when}`;
    if (news) text += ` (${plural(births, 'birth')}, ${added > 0 ? `${fmtInt(added)} added, ` : ''}${plural(deaths, 'death')})`;
    add(1, 1, `${text}.`);
  }

  // the hard population cap (a setting): births and spawns stop there, whatever the food, until somebody dies
  const maxAgents = s.config.maxAgents;
  if (maxAgents > 0 && pop >= maxAgents) add(0.5, 1.5, `The population has reached the limit of ${fmtInt(maxAgents)} set for this world: a baby can be born only when another creature has died.`);

  // 3. food against what the land can hold, and how many its regrowth could feed
  const { food, capacity: cap } = landFood(sim);
  if (cap > 0 && Number.isFinite(food)) {
    const pct = Math.round((100 * food) / cap);
    // what lies on the land beyond its capacity decays (ecology.ts, OVERFILL_DECAY)
    let text = pct > 100 ? 'There is more food on the map than the land can hold, and the surplus is rotting away' : `Food stands at ${pct}% of what the land can hold`;
    let feed = NaN;
    try {
      feed = estimateCarryingCapacity(sim);
    } catch {
      /* informational only */
    }
    if (Number.isFinite(feed)) {
      if (feed < 1) text += '. What grows back now could not feed a single creature';
      else text += `. What grows back could feed about ${fmtInt(roundAbout(feed))} creatures at most${pop > feed ? ', fewer than are alive now' : ''}`;
    }
    add(2, 5, `${text}.`);
  }

  // 4. wars and alliances (two or more living tribes)
  const living = s.tribes.filter((t) => t.extinctTick === -1 && (members.get(t.id) ?? 0) > 0);
  if (living.length >= 2) {
    const ids = new Set(living.map((t) => t.id));
    const { wars, alliances } = tribePairs(sim, ids);
    const size = (p: [TribeId, TribeId]) => (members.get(p[0]) ?? 0) + (members.get(p[1]) ?? 0);
    const name = (id: TribeId) => sim.getTribe(id)?.name ?? `Tribe ${id}`;
    const pair = (p: [TribeId, TribeId]) => `${name(p[0])} and ${name(p[1])}`;
    wars.sort((a, b) => size(b) - size(a));
    alliances.sort((a, b) => size(b) - size(a));
    if (wars.length === 1) add(3, 2, `${pair(wars[0])} are at war.`, { tribes: wars[0] });
    else if (wars.length === 2) add(3, 2, `${pair(wars[0])} are at war, and so are ${pair(wars[1])}.`, { tribes: [...wars[0], ...wars[1]] });
    else if (wars.length > 2) add(3, 2, `${wars.length} pairs of tribes are at war, among them ${pair(wars[0])}.`, { tribes: wars[0] });
    else if (alliances.length === 1) add(3, 7, `No tribes are at war; ${pair(alliances[0])} are allies.`, { tribes: alliances[0] });
    else if (alliances.length > 1) add(3, 7, `No tribes are at war; ${alliances.length} pairs are allies, among them ${pair(alliances[0])}.`, { tribes: alliances[0] });
    else add(3, 7, 'No tribes are at war.');
  }

  // 5. disease
  if (infected > 0) {
    const ep = s.epidemic;
    if (ep && ep.active) {
      // half a day ago, to tell a wave that still grows from one that is over its peak
      const before = s.stats.samples[s.stats.samples.length - 1 - Math.round(dl / 2 / s.stats.sampleInterval)]?.infected ?? 0;
      const fading = infected < ep.peak / 2 || (infected < ep.peak && infected < before * 0.9);
      let text = `${ep.pandemic ? 'A pandemic' : 'An epidemic'} is ${fading ? 'fading' : 'spreading'}: ${fmtInt(infected)} infected now${fading ? `, down from ${fmtInt(ep.peak)} at its peak` : ''}`;
      if (ep.cases !== undefined && ep.cases > infected) text += `; ${fmtInt(ep.cases)} have caught it so far and ${ep.deaths > 0 ? `${fmtInt(ep.deaths)} of them died` : 'nobody has died of it'}`;
      else if (ep.deaths > 0) text += `, ${fmtInt(ep.deaths)} dead so far`;
      add(4, 3, `${text}.`);
    } else add(4, 3, `${plural(infected, 'creature')} ${infected === 1 ? 'is' : 'are'} sick.`);
  }

  // 6. disasters (and abundance) under way; meteor strikes are instant, the event log reports them
  // A plague is an outbreak only while someone is sick: a map-wide plague infects once at its start, so with
  // nobody infected it is over; a local plague area stays contagious for its duration, which is said as such.
  const running = s.disasters.filter((d) => d.active && d.kind !== 'meteor' && d.startTick <= tick && d.startTick + d.duration > tick);
  const active = running.filter((d) => !(d.kind === 'plague' && infected === 0));
  const zone = running.find((d) => d.kind === 'plague' && infected === 0 && d.radius > 0);
  if (zone) add(5, 4, `A plague area stays contagious (${daysLeftText(zone, tick, dl)}), but nobody is sick now.`);
  if (active.length) {
    active.sort((a, b) => b.intensity - a.intensity || a.id - b.id);
    // several of one kind are counted, not repeated: "3 blights (the longest: 2 days left)"
    const kinds = new Map<string, Disaster[]>();
    for (const d of active) kinds.set(`${d.kind}${d.radius <= 0}`, [...(kinds.get(`${d.kind}${d.radius <= 0}`) ?? []), d]);
    const items = [...kinds.values()].map((ds) => {
      const [d] = ds;
      const longest = ds.reduce((a, b) => (b.startTick + b.duration > a.startTick + a.duration ? b : a));
      const same = ds.every((x) => daysLeftText(x, tick, dl) === daysLeftText(longest, tick, dl));
      const what = ds.length === 1 ? (DISASTER_NOUN[d.kind] ?? 'a disaster') : `${fmtInt(ds.length)} ${DISASTER_NOUNS[d.kind] ?? 'disasters'}`;
      return `${what}${d.radius <= 0 ? ' across the whole map' : ''} (${same ? '' : 'the longest: '}${daysLeftText(longest, tick, dl)})`;
    });
    add(5, 4, active.length === 1 ? `${capFirst(items[0].replace(' (', ' is under way ('))}.` : `${capFirst(listNames(items))} are under way.`);
  }

  // 7. the latest major event of the last two days, unless a sentence above already covers it (the war it
  // declared, the epidemic, the disaster under way)
  const evs = s.events;
  let latest: SimEvent | null = null;
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i];
    if (e.tick < tick - 2 * dl) break;
    if (e.severity === 'major' && e.category !== 'intervention') {
      latest = e;
      break;
    }
  }
  const said = (order: number) => lines.some((l) => l.order === order);
  if (latest) {
    const m = latest.message;
    if (pop === 0 && /^Extinction/.test(m)) latest = null; // the first sentences say it
    else if (latest.category === 'conflict' && /\bwar\b/i.test(m) && lines.some((l) => l.order === 3 && /at war/.test(l.text))) latest = null;
    else if (latest.category === 'disease' && said(4)) latest = null;
    else if (latest.category === 'disaster' && said(5) && !/meteor/i.test(m)) latest = null;
  }
  if (latest && latest.message) {
    // a scripted note already starts with its day ("Day 4: a dry season ..."): say the day once, from the clock
    const msg = whoDid(sim, latest, plainText(latest.message.trim()).replace(/^Day \d+\s*[:,.]\s*/i, ''));
    add(6, 6, `Day ${dayOfTick(sim, latest.tick)}: ${/[.!?]$/.test(msg) ? msg : `${msg}.`}`, { event: latest });
  }

  // at most six: drop the least important first, keep the reading order
  const keep = [...lines].sort((a, b) => a.prio - b.prio).slice(0, 6);
  return keep.sort((a, b) => a.order - b.order);
}

// ------------------------------------------------------------------ DOM helpers

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

const legendCache = new WeakMap<HTMLElement, string>();
const legendItems = new WeakMap<HTMLElement, LegendItem[]>();

function renderLegend(el: HTMLElement, items: LegendItem[], empty?: string): void {
  legendItems.set(el, items);
  // a line is shown as a line, with its dashes; an area as a square
  const swatch = (it: LegendItem): string => (it.line ? `<i class="an-leg-l" style="border-top:2px ${it.dash ? 'dashed' : 'solid'} ${it.color}"></i>` : `<i style="background:${it.color}"></i>`);
  const html = items.length
    ? items.map((it) => `<span class="an-leg-item">${swatch(it)}${esc(it.name)}${it.value !== undefined ? ` <b>${esc(it.value)}</b>` : ''}</span>`).join('')
    : `<span class="an-leg-empty">${esc(empty ?? '')}</span>`;
  if (legendCache.get(el) === html) return;
  legendCache.set(el, html);
  el.innerHTML = html;
}

/**
 * Trailing-window rate per day of a flow counter (window in ticks). The window is never shorter than
 * `windowTicks`: early in a run it reaches back before the start, when nothing was counted, so the first
 * births are not extrapolated into a spike (37 births in the first 60 ticks used to read as 370 a day).
 * `slack`: a window that is longer by less than this (ticks) still counts as `windowTicks`, so between two
 * samples the count is not scaled down.
 */
export function rollingRate(samples: StatsSample[], get: (s: StatsSample) => number, windowTicks: number, dayLen: number, slack = 0): Float64Array {
  const n = samples.length;
  const out = new Float64Array(n);
  let first = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += get(samples[i]);
    while (first < i && samples[i].tick - samples[first].tick >= windowTicks) {
      sum -= get(samples[first]);
      first++;
    }
    // a row counts from the row before it, and the first from the start of the run (however much it covers)
    const startTick = first > 0 ? samples[first - 1].tick : 0;
    const span = samples[i].tick - startTick;
    out[i] = (sum / Math.max(1, windowTicks, span < windowTicks + slack ? 0 : span)) * dayLen;
  }
  return out;
}

/**
 * Births, deaths, ... over the last day at each sample: the one way they are counted in charts, files and Key
 * numbers (lastDayFlows). In the first day it is the count since the start; where old samples were merged into
 * rows longer than a day, it is the average per day.
 */
export function overLastDay(sim: Simulation, samples: StatsSample[], get: (s: StatsSample) => number): Float64Array {
  const dl = dayLenOf(sim);
  return rollingRate(samples, get, dl, dl, Math.max(1, sim.state.stats.sampleInterval));
}

const dayFmt = dayTickLabel;
// "Day 10, 23:50", truncated like the clock, never rounded up into the next day
const dayHover = clockOfDayPos;
const pctFmt = (v: number) => `${Math.round(v * 100)}%`;
/** In place of a chart of this moment. */
const NOBODY = 'Nobody is alive.';

const RANGES: { label: string; days: number }[] = [
  { label: 'All', days: Infinity },
  { label: '20 days', days: 20 },
  { label: '5 days', days: 5 },
  { label: '1 day', days: 1 },
];

/** The trend lines of the Key numbers cover this many samples (15 days). */
const TREND_SAMPLES = 300;

interface KeyRow {
  root: HTMLElement;
  value: HTMLElement;
  spark: Sparkline;
}

interface TribeRow {
  el: HTMLButtonElement;
  place: HTMLElement;
  sw: HTMLElement;
  name: HTMLElement;
  count: HTMLElement;
  mine: HTMLElement;
  rel: HTMLElement;
  box: HTMLElement;
}

/** A fold opens the way this person left it. Returns whether they have chosen: what the app opens is no choice. */
function rememberFold(d: HTMLDetailsElement, id: string): () => boolean {
  const key = `fold:${id}`;
  let was = store.get(key);
  if (was !== null) d.open = was === '1';
  d.querySelector('summary')?.addEventListener('click', () => store.set(key, (was = d.open ? '0' : '1'))); // it turns after the click
  return () => was !== null;
}

// ------------------------------------------------------------------ evolution headline

/** What "Highest generation" means, in plain words (the key number's tooltip). */
const GENERATION_TIP =
  'How far down the family tree the newest creatures alive are. The first creatures are generation 0, their babies generation 1, their grandchildren generation 2, and so on.';

/**
 * The "How they're changing" block: the evolution headline (each changed trait is a link that opens its Genes
 * chart), what the newest generation is, and a button that colours the creatures on the map by the trait that
 * changed most. The DOM is rebuilt only when the text changes.
 */
function createEvolutionView(body: HTMLElement, genBody: HTMLElement, onGene: (gene: number) => void, onShowGene?: (gene: number) => void, geneShown?: () => number): { update(sim: Simulation, samples: readonly StatsSample[]): void; changes: number } {
  // not a live region: its percentages change with every sample, and a screen reader would never be silent
  const head = h('p', 'an-evo-text');
  const yard = h('p', 'an-evo-gen');
  const numbers = h('details', 'an-evo-numbers');
  const numbersBody = h('div');
  numbers.append(h('summary', 'an-link', 'The numbers behind this'), numbersBody);
  const gen = h('p', 'an-evo-gen');
  const actions = h('div', 'an-evo-actions');
  body.append(head, yard, numbers, actions);
  genBody.append(gen); // it explains "Highest generation" there
  let key = '';
  const view = {
    /** Clear changes told now. */
    changes: 0,
    update(sim: Simulation, samples: readonly StatsSample[]): void {
      let e: ReturnType<typeof describeEvolution>;
      try {
        e = describeEvolution(sim, samples);
      } catch {
        return;
      }
      const top = e.changes[0];
      view.changes = e.changes.length;
      const shown = geneShown?.() ?? -1;
      const table = e.rows.map((r) => evolutionRow(r).join('|')).join('/');
      const k = `${e.text}|${e.yardstick}|${table}|${e.generation}|${top ? top.index : -1}|${shown}`;
      if (k === key) return;
      key = k;
      setText(yard, e.yardstick);
      yard.hidden = !e.yardstick;
      numbers.hidden = !e.rows.length;
      numbersBody.replaceChildren(...(e.rows.length ? evolutionTable(e) : []));
      gen.hidden = !e.generation;
      head.textContent = '';
      for (const p of e.parts) {
        if (!p.gene) {
          head.append(p.text);
          continue;
        }
        const gi = GENES.indexOf(p.gene);
        const b = h('button', 'an-link an-evo-link', p.text);
        b.type = 'button';
        b.dataset.tip = `${GENE_WORDS[p.gene].name}: open its chart under More charts, Genes.`;
        b.addEventListener('click', () => onGene(gi));
        head.append(b);
      }
      setText(gen, e.generation);
      const hadFocus = actions.firstChild !== null && actions.firstChild === document.activeElement;
      actions.textContent = '';
      const show = top ?? null;
      if (onShowGene && sim.population > 0 && (show || shown >= 0)) {
        // while the map is coloured by a trait, the same button takes the colours off again
        const gi = shown >= 0 ? shown : show!.index;
        const name = (isColorMarker(gi) ? MARKER_NAME : GENE_WORDS[GENES[gi]].name).toLowerCase();
        const b = h('button', 'an-chip', shown >= 0 ? `Stop coloring the map by ${name}` : `Color the map by ${name}`);
        b.type = 'button';
        b.dataset.tip =
          shown >= 0
            ? 'Give every creature the color of its tribe again.'
            : `Color every creature on the map by its ${name}, from low (dark blue) to high (yellow). Layers, Color by gene, picks another trait.`;
        b.addEventListener('click', () => {
          onShowGene(shown >= 0 ? -1 : gi);
          view.update(sim, samples);
        });
        actions.append(b);
        if (hadFocus) b.focus({ preventScroll: true });
      }
      const all = h('button', 'an-link', 'See all genes');
      all.type = 'button';
      all.dataset.tip = 'Open the Genes chart under More charts.';
      all.addEventListener('click', () => onGene(show ? show.index : 0));
      actions.append(all);
    },
  };
  return view;
}

/** One row of the numbers behind the headline: trait, then, now, change, and what chance alone could do. */
function evolutionRow(r: EvolutionRow): string[] {
  const d = Math.round(r.to) - Math.round(r.from);
  return [GENE_WORDS[r.gene].name, String(Math.round(r.from)), String(Math.round(r.to)), `${d > 0 ? '+' : ''}${d} (${Math.abs(r.sd).toFixed(1)} SD)`, r.source === 'mix' && Math.abs(r.to - r.from) > r.chance ? 'mix of tribes' : `up to ${Math.round(r.chance)}`];
}

function evolutionTable(e: EvolutionSummary): HTMLElement[] {
  const table = h('table', 'an-evo-table');
  const headRow = h('tr');
  for (const t of ['Trait', `Day ${e.sinceDay}`, 'Now', 'Change', 'By chance']) {
    const th = h('th', '', t);
    th.scope = 'col';
    headRow.append(th);
  }
  const headPart = h('thead');
  headPart.append(headRow);
  const rows = h('tbody');
  for (const r of e.rows) {
    const tr = h('tr');
    evolutionRow(r).forEach((t, i) => {
      const cell = i === 0 ? h('th', '', t) : h('td', '', t);
      if (cell instanceof HTMLTableCellElement && i === 0) cell.scope = 'row';
      tr.append(cell);
    });
    rows.append(tr);
  }
  table.append(headPart, rows);
  const note = h(
    'p',
    'an-evo-gen',
    'Averages of the living, from 0 to 100. By chance: who has children and who dies is partly luck, so an average moves even when nothing favors it, in about 99 of 100 cases by no more than this. That was measured here, by passing made-up genes that do nothing down the real family tree. Only larger changes are named above. SD: standard deviations, which measure a change by how much the creatures differ from each other.',
  );
  return [table, note];
}

// ------------------------------------------------------------------ panel

export function createAnalyticsPanel(container: HTMLElement, opts: AnalyticsPanelOptions = {}): AnalyticsPanel {
  container.textContent = '';
  container.classList.add('an-root');

  const block = (title: string, cls = ''): { root: HTMLElement; head: HTMLElement; body: HTMLElement } => {
    const root = h('section', `an-block${cls ? ` ${cls}` : ''}`);
    const head = h('h3', 'an-h', title);
    const body = h('div', 'an-block-body');
    root.append(head, body);
    container.append(root);
    return { root, head, body };
  };

  /**
   * A part that folds to one line with its name, closed at first. `say`: a word beside the name while it is
   * folded, and whether it has something to tell: it then opens by itself, unless this person has chosen. It
   * closes by itself only when another world comes on screen, or it would open and close with every sample.
   */
  const foldable = (title: string, id: string, cls: string): { root: HTMLDetailsElement; body: HTMLElement; say(text: string, tell: boolean, fresh: boolean): void } => {
    const root = h('details', `an-fold ${cls}`);
    const sum = h('summary', 'an-fold-title', title);
    const note = h('span');
    const beside = h('span', 'an-fold-note');
    beside.append(h('span', 'sr-only', ', '), note); // a pause for the ear, a gap for the eye
    const body = h('div', 'an-fold-body');
    sum.append(beside);
    root.append(sum, body);
    const chosen = rememberFold(root, id);
    return {
      root,
      body,
      say(text, tell, fresh) {
        setText(note, text);
        if (!chosen() && (tell || (fresh && !root.matches(':focus-within')))) root.open = tell;
      },
    };
  };

  // --- now
  const nowB = block('Now', 'an-now');
  const nowText = h('div', 'an-now-text');
  nowB.body.append(nowText);
  const names: NameOpener = { onTribe: (id) => opts.onTribe?.(id), onAgent: (id) => opts.onAgent?.(id) };

  // --- how they're changing (evolution headline; each changed trait opens its Genes chart)
  const evoB = foldable("How they're changing", 'evolution', 'an-evo');

  // --- key numbers
  const keyB = foldable('Key numbers', 'key-numbers', 'an-key-fold');
  const keys = h('div', 'an-keys');
  keyB.body.append(keys);
  const evo = createEvolutionView(evoB.body, keyB.body, (g) => openGene(g), opts.onShowGene, opts.geneShown);
  const keyRow = (label: string, title: string, color: string = COLORS.sand): KeyRow => {
    const root = h('div', 'an-key');
    root.dataset.tip = title;
    const value = h('span', 'an-key-value', '');
    root.append(h('span', 'an-key-label', label), value);
    keys.append(root);
    const spark = new Sparkline(root, { color, height: 16, zero: true });
    return { root, value, spark };
  };
  const kPop = keyRow('Population', 'Creatures alive now, and the recent trend.');
  const kBirths = keyRow('Births, last day', 'Births over the last day.');
  const kDeaths = keyRow('Deaths, last day', 'Deaths over the last day.');
  const kTribes = keyRow('Tribes', 'Tribes with at least one living member.');
  const kGen = keyRow('Highest generation', GENERATION_TIP);
  const kInf = keyRow('Infected', 'Creatures carrying a disease now.');
  const kFood = keyRow('Food', 'Plant food on the map, as a share of what the land can hold.');

  // --- population chart
  const popB = block('Population');
  // one time range for all charts: chosen here, above "More charts" or in the enlarged view
  let rangeIdx = 0;
  const range = createChoice(RANGES.map((r) => r.label), 'Time range of the charts', (i) => {
    rangeIdx = i;
    refresh(true);
    for (const [c] of axes) c.describe(true);
  });
  const popHead = h('div', 'an-h-row');
  popB.head.before(popHead);
  popHead.append(popB.head, range.control());
  const popChart = new LineChart(popB.body, { whole: true, height: 120, xFormat: dayFmt, xHoverFormat: dayHover, ariaLabel: 'Population over time' });
  // what happened (marks.ts), on the time axis of this and every other time chart, and its key
  const markKey = h('p', 'an-mkey');
  popB.body.append(markKey);
  const markList = createMarkList(container, {
    when: (t) => (sim ? clockOfTick(sim, t) : ''),
    onShow: (x, y) => {
      figures.close();
      opts.onJump?.(x, y);
    },
  });
  const figures = createFigures({
    range: range.control(),
    below: markKey,
    onClose: () => markList.hide(),
    async save(c) {
      if (!sim) return false;
      const name = exportFileName(sim, c.title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), 'png');
      const run = runInWords(sim);
      const picture = await chartsPicture(c.title, `${run.title}. ${run.about}`, [c]);
      if (!picture) return false;
      downloadBlob(name, picture);
      opts.onNotify?.(`The picture goes to your Downloads folder as ${name}.`);
      return true;
    },
  });
  figures.add(popChart, { title: () => 'Population' });
  // --- tribes
  const triB = block('Tribes', 'an-tribes-block');
  const triCount = h('span', 'an-h-n', '');
  triB.head.append(triCount);
  const triList = h('div', 'an-tribes');
  const triEmpty = h('p', 'an-empty', 'No tribes yet.');
  const triMore = h('button', 'an-link', '');
  triMore.type = 'button';
  triMore.hidden = true;
  // the agents in no tribe, so the members listed add up to the population shown above
  const triLoners = h('p', 'an-empty an-tribe-loners', '');
  triLoners.hidden = true;
  const triGone = h('button', 'an-link', '');
  triGone.type = 'button';
  triGone.hidden = true;
  triGone.addEventListener('click', () => opts.onTribe?.(NONE));
  triB.body.append(triList, triEmpty, triMore, triLoners, triGone);
  const TRIBES_SHOWN = 8;
  let showAllTribes = false;
  triMore.addEventListener('click', () => {
    showAllTribes = !showAllTribes;
    if (sim) updateTribes(sim);
  });
  const triRows = new Map<TribeId, TribeRow>();
  const makeTribeRow = (id: TribeId): TribeRow => {
    const el = h('button', 'an-tribe');
    el.type = 'button';
    const place = h('span', 'an-place');
    const sw = h('i', 'an-sw');
    const name = h('span', 'an-tribe-name');
    const count = h('span', 'an-tribe-n');
    const mine = mineMark();
    const rel = h('span');
    const top = h('span', 'an-tribe-top');
    top.append(place, sw, name, count);
    const below = h('span', 'an-tribe-rel');
    below.append(mine, rel);
    el.append(top, below);
    const box = h('div', 'an-tribe-row');
    box.append(el);
    el.addEventListener('click', () => opts.onTribe?.(id));
    return { el, place, sw, name, count, mine, rel, box };
  };
  /** The tribes in the list now, in its order. */
  let triShown: TribeId[] = [];
  whenLeft(triList, () => sim && updateTribes(sim));

  // --- more charts (folded)
  const more = h('details', 'an-more');
  const moreSum = h('summary', 'an-more-title', 'More charts');
  more.append(moreSum);
  rememberFold(more, 'more-charts');
  // the order on screen: how things stand first, what explains it folded below, the files last (export.ts)
  const files = buildDownload({ getSim: () => sim, charts: () => figures.shown(), notify: (m) => opts.onNotify?.(m) });
  container.append(nowB.root, popB.root, triB.root, evoB.root, keyB.root, more, files);
  const bar = h('div', 'an-toolbar');
  bar.append(h('span', 'an-toolbar-label', 'Time range'), range.control());
  more.append(bar);

  const sections: HTMLDetailsElement[] = [];
  const section = (title: string, explain: string, open = false): HTMLElement => {
    const d = h('details', 'an-sec');
    d.open = open;
    d.append(h('summary', 'an-sec-title', title), h('p', 'an-explain', explain));
    const body = h('div', 'an-sec-body');
    d.append(body);
    more.append(d);
    rememberFold(d, `chart-${title.toLowerCase().replace(/[^a-z]+/g, '-')}`);
    sections.push(d);
    return body;
  };
  const sub = (parent: HTMLElement, title: string): HTMLElement => {
    const w = h('div', 'an-sub');
    w.append(h('div', 'an-sub-title', title));
    parent.append(w);
    return w;
  };

  // tribes
  const secTribes = section('Tribe sizes', 'Members per tribe, stacked, in the tribe colors of the map. Tribes beyond the 8 largest are grouped as other tribes.', true);
  const tribeChart = new StackedAreaChart(secTribes, { whole: true, height: 140, xFormat: dayFmt, xHoverFormat: dayHover, ariaLabel: 'Tribe sizes' });
  const tribeLegend = h('div', 'an-legend');
  secTribes.append(tribeLegend);

  // births and deaths
  const secBD = section('Births and deaths', 'Births and deaths over the last day, counted anew at every moment. While births are above deaths, the population grows.', true);
  const bdLegend = h('div', 'an-legend');
  secBD.append(bdLegend);
  const bdChart = new LineChart(secBD, { whole: true, height: 110, xFormat: dayFmt, xHoverFormat: dayHover, ariaLabel: 'Births and deaths over the last day' });
  renderLegend(bdLegend, [
    { name: 'Births, last day', color: BIRTHS, line: true },
    { name: 'Deaths, last day', color: DEATHS, line: true, dash: DEATHS_DASH },
  ]);

  // vitals
  const secVit = section('Health, energy and hunger', 'Averages over the living creatures, from 0 to 100%. Hunger rises before creatures die of it.');
  const vitLegend = h('div', 'an-legend');
  secVit.append(vitLegend);
  renderLegend(vitLegend, [
    { name: 'Health', color: COLORS.moss, line: true },
    { name: 'Energy', color: COLORS.water, line: true },
    { name: 'Hunger', color: COLORS.ochre, line: true },
  ]);
  const vitChart = new LineChart(secVit, { height: 120, yMin: 0, yMax: 1, yFormat: pctFmt, xFormat: dayFmt, xHoverFormat: dayHover, ariaLabel: 'Average health, energy and hunger' });

  // resources
  const secRes = section('Food and soil', 'Plant food on the whole map, and the average fertility of the soil on land. Overgrazing lowers fertility, and it recovers slowly.');
  const foodChart = new LineChart(sub(secRes, 'Food on the map'), { height: 100, xFormat: dayFmt, xHoverFormat: dayHover, ariaLabel: 'Total food' });
  const fertChart = new LineChart(sub(secRes, 'Average fertility'), { height: 100, yMin: 0, yMax: 1, yFormat: pctFmt, xFormat: dayFmt, xHoverFormat: dayHover, ariaLabel: 'Average fertility' });

  // deaths
  const secDeaths = section('Causes of death', 'Deaths over the last day by cause, stacked. The numbers in the legend are the totals since the start.');
  const deathChart = new StackedAreaChart(secDeaths, {
    height: 130,
    xFormat: dayFmt,
    xHoverFormat: dayHover,
    emptyText: 'No deaths in this time range',
    whole: true,
    ariaLabel: 'Deaths by cause',
  });
  const deathLegend = h('div', 'an-legend');
  secDeaths.append(deathLegend);

  // genetics
  const secGen = section(
    'Genes',
    'Pick a trait. The line is the average creature, and the shaded band around it shows how much creatures differ from each other. If the line moves, the trait is changing over the generations. If the band gets wider, the creatures are becoming more varied.',
  );
  secGen.append(
    h(
      'p',
      'an-explain an-tech',
      'For experts: gene values run from 0 to 1. The band is the mean plus and minus one standard deviation; "Who has which value" is a heat map of the gene distribution at each sample; "Who has which value now" is its latest histogram.',
    ),
  );
  const geneChips = h('div', 'an-chips');
  secGen.append(geneChips);
  let gene = 0;
  const chipEls: HTMLButtonElement[] = [];
  GENES.forEach((g, i) => {
    const b = h('button', 'an-chip', GENE_LABELS[g]);
    b.type = 'button';
    b.dataset.tip = GENE_WORDS[g].about;
    b.setAttribute('aria-pressed', String(i === gene));
    b.addEventListener('click', () => selectGene(i));
    chipEls.push(b);
    geneChips.append(b);
  });
  const geneDesc = h('p', 'an-gene-desc');
  secGen.append(geneDesc);
  const geneLine = new LineChart(sub(secGen, 'Average and spread'), { height: 100, yMin: 0, yMax: 1, xFormat: dayFmt, xHoverFormat: dayHover, ariaLabel: 'Gene average over time' });
  const geneHeat = new Heatmap(sub(secGen, 'Who has which value, over time (brightest: the most common value at that moment)'), {
    height: 110,
    xFormat: dayFmt,
    xHoverFormat: dayHover,
    yTicks: 2,
    ariaLabel: 'Gene values over time',
  });
  const geneHist = new BarChart(sub(secGen, 'Who has which value now (number of creatures, by gene value 0 to 1)'), {
    height: 90,
    orientation: 'vertical',
    labelEvery: 2,
    showShare: true,
    color: COLORS.sage,
    emptyText: NOBODY,
    tipHeader: (_d, i) => `Gene value ${(i / HIST_BINS).toFixed(1)} to ${((i + 1) / HIST_BINS).toFixed(1)}`,
    ariaLabel: 'Gene values now',
  });
  secGen.append(h('div', 'an-sub-title', 'All genes, average over time. Click one to pick it.'));
  const multiGrid = h('div', 'an-multi');
  secGen.append(multiGrid);
  const multis = GENES.map((g, i) => {
    const cell = h('button', 'an-multi-cell');
    cell.type = 'button';
    cell.dataset.tip = GENE_WORDS[g].about;
    const head = h('div', 'an-multi-head');
    const name = h('span', 'an-multi-name', GENE_LABELS[g]);
    const val = h('span', 'an-multi-val', '');
    head.append(name, val);
    cell.append(head);
    const spark = new Sparkline(cell, { color: COLORS.sand, height: 20, minRange: 0.1 });
    cell.addEventListener('click', () => selectGene(i));
    multiGrid.append(cell);
    return { cell, val, spark };
  });

  // behaviour
  const secBeh = section('Behavior', 'What the creatures are doing right now, and how many hold each role over time.');
  const actChart = new BarChart(sub(secBeh, 'Doing now'), { height: 190, orientation: 'horizontal', color: COLORS.sage, showShare: true, emptyText: NOBODY, ariaLabel: 'What creatures are doing now' });
  const roleWrap = sub(secBeh, 'Roles over time');
  const roleChart = new StackedAreaChart(roleWrap, { whole: true, height: 130, xFormat: dayFmt, xHoverFormat: dayHover, ariaLabel: 'Roles over time' });
  const roleLegend = h('div', 'an-legend');
  roleWrap.append(roleLegend);

  // axis units, and x ticks on the clock's days and hours ("Day 3", "12:00", never "Day 1.32")
  const axes: [LineChart | StackedAreaChart | Heatmap, string][] = [
    [popChart, 'creatures'],
    [bdChart, 'in the last day'],
    [vitChart, 'average, % of full'],
    [foodChart, 'food'],
    [fertChart, 'average soil fertility'],
    [tribeChart, 'members'],
    [deathChart, 'deaths in the last day'],
    [geneLine, 'gene value (0 to 1)'],
    [geneHeat, 'gene value (0 to 1)'],
    [roleChart, 'creatures'],
  ];
  for (const [c, yLabel] of axes) c.setOptions({ yLabel, xTicks: dayTicks, lane: true, onMark: (m) => markList.show(c.el, m as EventMark[]) });
  geneHist.setOptions({ yLabel: 'creatures' });

  // every chart can be enlarged
  const inSection = (body: HTMLElement): { title: () => string; note?: string } => ({
    title: () => body.parentElement!.querySelector('summary')!.textContent!,
    note: body.parentElement!.querySelector('.an-explain')?.textContent ?? undefined,
  });
  const part = (body: HTMLElement, name: () => string) => ({ title: () => `${inSection(body).title()}: ${name()}` });
  const geneName = () => GENE_LABELS[GENES[gene]].toLowerCase();
  const withLegend = (legend: HTMLElement) => ({ legend, items: () => legendItems.get(legend) ?? [] });
  figures.add(tribeChart, { ...inSection(secTribes), ...withLegend(tribeLegend) });
  figures.add(bdChart, { ...inSection(secBD), ...withLegend(bdLegend) });
  figures.add(vitChart, { ...inSection(secVit), ...withLegend(vitLegend) });
  figures.add(foodChart, part(secRes, () => 'food on the map'));
  figures.add(fertChart, part(secRes, () => 'average fertility'));
  figures.add(deathChart, { ...inSection(secDeaths), ...withLegend(deathLegend) });
  figures.add(geneLine, { ...part(secGen, () => `${geneName()}, average and spread`), note: 'The line is the average creature. The band around it shows how much creatures differ from each other.' });
  figures.add(geneHeat, { ...part(secGen, () => `${geneName()}, who has which value over time`), note: 'Brightest: the most common value at that moment. The line is the average.', paper: 'Darkest: the most common value at that moment. The line is the average.' });
  figures.add(geneHist, { ...part(secGen, () => `${geneName()}, who has which value now`), note: 'Number of creatures by gene value, from 0 to 1.', now: true });
  figures.add(actChart, { ...part(secBeh, () => 'doing now'), row: true, now: true });
  figures.add(roleChart, { ...part(secBeh, () => 'roles over time'), ...withLegend(roleLegend) });

  // ------------------------------------------------------------------ state
  let sim: Simulation | null = null;
  /** Counts the simulations shown, so a chart never keeps the lines of the world before (part of every redraw key). */
  let world = 0;
  let lastTick = -1;
  let lastEdits = '';
  /** The charts show the world as it stands now, not as it was at the last sample (see update). */
  let settled = false;
  let lastKey = '';
  /** The history up to now, as the charts show it. */
  let rows: StatsSample[] = [];
  let view: { samples: StatsSample[]; x: Float64Array; key: string } | null = null;

  function selectGene(i: number): void {
    gene = i;
    chipEls.forEach((b, j) => b.setAttribute('aria-pressed', String(j === i)));
    multis.forEach((m, j) => m.cell.classList.toggle('an-on', j === i));
    if (sim && view) renderGenetics(view.samples, view.x, view.key);
  }
  multis[0].cell.classList.add('an-on');

  /** Open "More charts" and the Genes chart on gene i, and bring it into view (the headline's trait links). */
  function openGene(i: number): void {
    more.open = true;
    const d = secGen.parentElement as HTMLDetailsElement | null;
    if (d) d.open = true;
    selectGene(i);
    if (sim) update(sim, true);
    const target = d ?? secGen;
    if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start', behavior: 'smooth' });
    chipEls[i]?.focus({ preventScroll: true });
  }

  function refresh(force: boolean): void {
    if (sim) update(sim, force);
  }

  let landShare = '';
  let landTitle = '';

  /** The sentences are patched in place, so a name in one of them keeps its button while it is pressed. */
  function updateNow(s: Simulation): void {
    let lines: NowSentence[] = [];
    try {
      lines = nowSentences(s);
    } catch {
      lines = [];
    }
    lines.forEach((l, i) => {
      const p = (nowText.children[i] as HTMLElement | undefined) ?? nowText.appendChild(h('p'));
      writeLine(p, l.event ? eventLine(s, l.event, l.text) : linkNames(s, l.text, l.agents ?? [], l.tribes ?? []), names);
    });
    while (nowText.childElementCount > lines.length) nowText.lastElementChild!.remove();
  }

  function updateKeys(s: Simulation): void {
    const sum = currentSummary(s);
    setText(kPop.value, fmtInt(sum.population));
    kPop.root.dataset.tip = `Creatures alive now, and the recent trend. The highest so far was ${fmtInt(sum.peakPopulation)}, on day ${dayOfTick(s, sum.peakTick)}.`;
    // counts over the last day, the same window and numbers as the "Now" sentence (lastDayFlows); in the first
    // day that window is the whole run, so the counts are the totals so far
    const flows = lastDayFlows(s);
    const young = !flows || flows.sinceStart;
    const nb = flows ? flows.births : sum.totalBirths;
    const nd = flows ? flows.deaths : sum.totalDeaths;
    setText(kBirths.value, young ? `${fmtInt(nb)} so far` : fmtInt(nb));
    kBirths.root.dataset.tip = young
      ? 'Births since the start (the world is less than a day old). The trend line shows the births over the last day at each moment.'
      : `Births over the last day, ${fmtInt(sum.totalBirths)} since the start. The trend line shows this count at each moment.`;
    setText(kDeaths.value, young ? `${fmtInt(nd)} so far` : fmtInt(nd));
    kDeaths.root.dataset.tip = young
      ? 'Deaths since the start (the world is less than a day old). The trend line shows the deaths over the last day at each moment.'
      : `Deaths over the last day, ${fmtInt(sum.totalDeaths)} since the start. The trend line shows this count at each moment.`;
    setText(kTribes.value, fmtInt(sum.tribes));
    // with nobody alive: how far the family tree got
    const topGen = sum.population ? sum.maxGeneration : s.state.stats.samples.reduce((g, x) => Math.max(g, x.maxGeneration), 0);
    setText(kGen.value, fmtInt(topGen));
    kGen.root.dataset.tip = sum.population ? `${GENERATION_TIP} The average creature alive is generation ${sum.meanGeneration.toFixed(1)}.` : `${GENERATION_TIP} Nobody is alive now: this is as far as it got.`;
    setText(kInf.value, sum.population && sum.infected ? `${fmtInt(sum.infected)} (${shareText(sum.infected / sum.population)})` : fmtInt(sum.infected));
    // a row that has nothing to tell is left out: nobody is ill, and nobody was in the days its trend line covers
    kInf.root.hidden = !sum.infected && !s.state.stats.samples.slice(-TREND_SAMPLES).some((v) => v.infected > 0);
    kInf.root.classList.toggle('an-alert', sum.infected > 0 && sum.infected >= sum.population * 0.1);
    setText(kFood.value, landShare);
    kFood.root.dataset.tip = landTitle;
  }

  /** The parts that scan every tile (the sentences and the food share), about 2 ms on a full map. */
  function updateSlow(s: Simulation): void {
    const { food, capacity } = landFood(s);
    const pct = Math.round((100 * food) / capacity);
    landShare = capacity > 0 ? (pct > 100 ? 'over 100%' : `${pct}%`) : fmtInt(food);
    landTitle = `Plant food on the map (${formatNum(Math.round(food))}), as a share of what the land can hold.`;
    updateNow(s);
  }

  /** The names under "Population by tribe". Its numbers are counted now, not at the last sample, so they agree with the list above. */
  let tribeRows: { id: number; name: string; color: string }[] = [];
  const OTHER_TRIBES = -2;
  function updateTribeLegend({ members, loners }: ReturnType<typeof census>): void {
    const named = new Set(tribeRows.map((r) => r.id));
    let others = 0;
    for (const [id, m] of members) if (!named.has(id)) others += m;
    const count = (id: number): number => (id === NONE ? loners : id === OTHER_TRIBES ? others : members.get(id) ?? 0);
    renderLegend(
      tribeLegend,
      tribeRows.map(({ id, name, color }) => ({ name: name + (id >= 0 && !count(id) ? ' (died out)' : ''), color, value: fmtInt(count(id)) })),
      !sim?.config.tribesEnabled ? 'Tribes are turned off in this world.' : sim.state.tribes.length ? 'Nobody was in a tribe in this time range.' : 'No tribes have formed yet.',
    );
  }

  function updateTribes(s: Simulation): void {
    const list = tribeSummaries(s);
    setText(triCount, list.length ? String(list.length) : '');
    triEmpty.hidden = list.length > 0;
    triEmpty.textContent = !s.config.tribesEnabled ? 'Tribes are turned off in this world.' : s.state.tribes.length ? 'No tribes are left.' : 'No tribes yet.';
    const now = census(s);
    const { loners } = now;
    updateTribeLegend(now);
    triLoners.hidden = !list.length || loners === 0;
    setText(triLoners, loners ? `Plus ${plural(loners, 'creature')} on ${loners === 1 ? 'its' : 'their'} own, in no tribe.` : '');
    const living = new Map(list.map((t) => [t.id, t]));
    const held = inUse(triList) ? triShown.filter((id) => s.getTribe(id)) : undefined;
    triShown = tribesToShow([...living.keys()], showAllTribes ? Infinity : TRIBES_SHOWN, s.state.myTribe, held);
    triMore.hidden = list.length <= (showAllTribes ? TRIBES_SHOWN : triShown.length);
    setText(triMore, showAllTribes ? 'Show fewer' : `Show all ${list.length} tribes`);
    triShown.forEach((id, i) => {
      let row = triRows.get(id);
      if (!row) triRows.set(id, (row = makeTribeRow(id)));
      const { name, hue } = s.getTribe(id)!;
      const t = living.get(id); // none: they died out while somebody was in the list
      paintTribeSwatch(row.sw, hue);
      setText(row.place, t && list.length > 1 ? String(t.place) : '');
      setText(row.name, name);
      setText(row.count, t ? `${plural(t.members, 'member')}, ${fmtInt(t.stored)} food` : 'died out');
      row.mine.hidden = !isMine(s, id);
      setText(row.rel, t ? `${t.tiles ? `Holds ${shareText(t.share)} of the land` : 'Holds no land yet'}. ${t.relations}` : 'See what became of them');
      row.el.dataset.tip = `${name}: ${t ? `${list.length > 1 ? `${ordinal(t.place)} of ${list.length}, ` : ''}${plural(t.members, 'member')}, ${fmtInt(t.stored)} food stored at the camp, ${plural(t.tiles, 'tile')} of land` : 'died out'}.${opts.onTribe ? ' Click to read about them.' : ''}`;
      if (triList.children[i] !== row.box) triList.insertBefore(row.box, triList.children[i] ?? null);
    });
    for (const [id, row] of triRows) {
      if (!triShown.includes(id)) {
        row.box.remove();
        triRows.delete(id);
      }
    }
    let gone = 0;
    for (const t of s.state.tribes) if (t.extinctTick !== -1) gone++;
    triGone.hidden = !gone || !opts.onTribe;
    setText(triGone, `${gone === 1 ? 'One tribe is' : `${gone} tribes are`} gone. See what became of ${gone === 1 ? 'it' : 'them'}`);
  }

  function renderGenetics(samples: StatsSample[], x: Float64Array, key: string): void {
    const n = samples.length;
    const g = gene;
    const gname = GENES[g];
    setText(geneDesc, `${GENE_LABELS[gname]}: ${GENE_WORDS[gname].about}`);
    const gkey = `${key}|${g}`;
    geneLine.setOptions({ ariaLabel: `${GENE_LABELS[gname]}: average and spread` });
    geneHeat.setOptions({ ariaLabel: `${GENE_LABELS[gname]}: who has which value over time` });
    geneHist.setOptions({ ariaLabel: `${GENE_LABELS[gname]}: who has which value now` });
    const mean = new Float64Array(n);
    const lo = new Float64Array(n);
    const hi = new Float64Array(n);
    const heat = new Float32Array(n * HIST_BINS);
    for (let i = 0; i < n; i++) {
      const sm = samples[i];
      const m = sm.geneMeans[g] ?? 0;
      const sd = sm.geneStd[g] ?? 0;
      mean[i] = m;
      lo[i] = Math.max(0, m - sd);
      hi[i] = Math.min(1, m + sd);
      let tot = 0;
      for (let b = 0; b < HIST_BINS; b++) tot += sm.geneHist[g * HIST_BINS + b] ?? 0;
      for (let b = 0; b < HIST_BINS; b++) heat[i * HIST_BINS + b] = tot > 0 ? (sm.geneHist[g * HIST_BINS + b] ?? 0) / tot : 0;
    }
    geneLine.setData({ x, series: [{ name: `Average ${GENE_LABELS[gname].toLowerCase()}`, color: COLORS.sage, values: mean, band: { lo, hi } }] }, gkey);
    geneHeat.setData(
      {
        x,
        rows: HIST_BINS,
        values: heat,
        overlay: mean,
        overlayLabel: 'Average',
        rowLabel: (r) => `Value ${(r / HIST_BINS).toFixed(1)} to ${((r + 1) / HIST_BINS).toFixed(1)}`,
        valueLabel: (v) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}% of creatures`,
      },
      gkey,
    );
    const last = samples[n - 1];
    const bars = [];
    for (let b = 0; b < HIST_BINS && last?.population > 0; b++) bars.push({ label: (b / HIST_BINS).toFixed(1), value: Math.round(last.geneHist[g * HIST_BINS + b] ?? 0) });
    geneHist.setData({ bars }, gkey);
  }

  function update(s: Simulation, force = false): void {
    const fresh = s !== sim;
    if (fresh) {
      sim = s;
      world++;
      markList.hide();
      force = true;
    }
    const tick = s.state.tick;
    // an edit while paused changes the world without a tick: refresh then too
    let alive = 0;
    for (const a of s.state.agents) if (a.alive) alive++;
    const edits = `${alive}|${s.state.nextEventId}|${s.eventEdits}`;
    // time stands still (paused): one more pass brings the charts to this very moment, then there is nothing to do
    const still = tick === lastTick && edits === lastEdits;
    if (!force && still && settled) return;
    settled = still;
    lastTick = tick;
    lastEdits = edits;
    // "Now", Key numbers and the tribe list are read in one pass, at the same tick (and the app writes the
    // top bar's population in the same frame), so every population figure on screen agrees
    updateSlow(s);
    updateKeys(s);
    updateTribes(s);
    const st = s.state.stats;
    const taken = st.samples.length;
    const key = `${world}|${taken}|${taken ? st.samples[taken - 1].tick : -1}|${still ? tick : ''}|${rangeIdx}|${s.config.maxAgents}|${edits}`;
    const due = force || key !== lastKey;
    if (due) rows = samplesNow(s);
    evo.update(s, rows); // what it calls "Now" is what the charts below end with
    const told = evo.changes;
    evoB.say(told ? `${told} clear ${told === 1 ? 'change' : 'changes'}` : s.population ? 'no clear change yet' : 'nobody is alive', told > 0, fresh);
    if (!due) return;
    lastKey = key;
    const all = rows;
    const n0 = all.length;
    const lastSample = all[n0 - 1];

    const { marks, logFrom } = collectMarks(s);
    const onAxis: EventMark[] = marks.map((m) => {
      const text = plainText(m.text);
      return { pos: dayPosOfTick(s, m.tick), kind: m.kind, major: m.major, text: shortText(text), event: { ...m, text } };
    });
    for (const [c] of axes) c.setMarks(onAxis);

    const dayLen = Math.max(1, s.config.dayLength || 600);
    const interval = Math.max(1, st.sampleInterval);
    const merged = taken > 1 && st.samples.some((v, i) => i > 0 && v.tick - st.samples[i - 1].tick > interval);
    range.tip(`The time shown in all charts. There is a sample every ${interval} ticks (${Math.round((interval / dayLen) * 1440)} minutes on the clock)${merged ? '; older ones are averaged in groups, so the distant past has fewer points' : ''}.`);
    // counts over the last day from the full history, then cut to the selected range
    const birthsAll = overLastDay(s, all, (x) => x.births);
    const deathsAll = overLastDay(s, all, (x) => x.deaths);
    const causeAll = DEATH_CAUSES.map((c) => overLastDay(s, all, (x) => x.deathsByCause[c] ?? 0));
    const xAll = new Float64Array(n0);
    for (let i = 0; i < n0; i++) xAll[i] = dayPosOfTick(s, all[i].tick); // the clock's day numbering

    // key number trend lines
    const sp0 = Math.max(0, n0 - TREND_SAMPLES);
    const col = (get: (x: StatsSample) => number) => {
      const out = new Float64Array(n0 - sp0);
      for (let i = sp0; i < n0; i++) out[i - sp0] = get(all[i]);
      return out;
    };
    kPop.spark.set(col((v) => v.population), key);
    kBirths.spark.set(birthsAll.subarray(sp0), key);
    kDeaths.spark.set(deathsAll.subarray(sp0), key);
    kTribes.spark.set(col((v) => v.tribeCount), key);
    kGen.spark.set(col((v) => (v.population > 0 ? v.maxGeneration : NaN)), key); // the line ends with the last creature
    kInf.spark.set(col((v) => v.infected), key);
    kFood.spark.set(col((v) => v.totalFood), key);

    // the selected range
    const { days } = RANGES[rangeIdx];
    let start = 0;
    if (Number.isFinite(days)) {
      const from = lastSample.tick - days * dayLen;
      while (start < n0 - 1 && all[start].tick < from) start++;
    }
    const samples = start > 0 ? all.slice(start) : all;
    const n = samples.length;
    const x = start > 0 ? xAll.slice(start) : xAll;
    const gone = logFrom !== null && logFrom > samples[0].tick;
    renderMarkKey(markKey, onAxis.filter((m) => m.pos >= x[0]), gone ? `Disasters, wars and illness are marked from day ${dayOfTick(s, logFrom)} on. Older entries are no longer kept.` : '');
    view = { samples, x, key };
    const series = (get: (x: StatsSample) => number) => {
      const out = new Float64Array(n);
      for (let i = 0; i < n; i++) out[i] = get(samples[i]);
      return out;
    };

    // population, with the cap once the population comes near it
    const pop = series((v) => v.population);
    const capLine = pop.some((v) => v >= s.config.maxAgents * 0.6) ? [{ y: s.config.maxAgents, label: `Limit ${fmtInt(s.config.maxAgents)}` }] : [];
    popChart.setOptions({ refLines: capLine });
    popChart.setData({ x, series: [{ name: 'Population', color: COLORS.sage, values: pop, fill: true }] }, key);

    bdChart.setData(
      {
        x,
        series: [
          { name: 'Births, last day', color: BIRTHS, values: birthsAll.subarray(start), width: 2 },
          { name: 'Deaths, last day', color: DEATHS, values: deathsAll.subarray(start), width: 2, dash: DEATHS_DASH },
        ],
      },
      key,
    );

    vitChart.setData(
      {
        x,
        series: [
          { name: 'Health', color: COLORS.moss, values: series((v) => v.avgHealth) },
          { name: 'Energy', color: COLORS.water, values: series((v) => v.avgEnergy) },
          { name: 'Hunger', color: COLORS.ochre, values: series((v) => v.avgHunger) },
        ],
      },
      key,
    );

    foodChart.setData({ x, series: [{ name: 'Food on the map', color: COLORS.ochre, values: series((v) => v.totalFood), fill: true }] }, key);
    fertChart.setData({ x, series: [{ name: 'Average fertility', color: COLORS.moss, values: series((v) => v.avgFertility) }] }, key);

    // tribes: top 8 by peak in range, the rest folded into "Other tribes"
    const peak = new Map<number, number>();
    for (const sm of samples) for (const [id, m] of sm.tribePops) if (m > (peak.get(id) ?? 0)) peak.set(id, m);
    const top = [...peak.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, 8)
      .map((e) => e[0])
      .sort((a, b) => a - b);
    const slot = new Map<number, number>(top.map((id, k) => [id, k]));
    const tVals = top.map(() => new Float64Array(n));
    const other = new Float64Array(n);
    const none = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const sm = samples[i];
      let inTribes = 0;
      for (const [id, m] of sm.tribePops) {
        inTribes += m;
        const k = slot.get(id);
        if (k === undefined) other[i] += m;
        else tVals[k][i] = m;
      }
      none[i] = Math.max(0, sm.population - inTribes);
    }
    const lastTP = new Map<number, number>(samples.length ? samples[n - 1].tribePops : []);
    const tSeries = [{ name: 'No tribe', color: NEUTRAL, values: none }];
    tribeRows = [];
    top.forEach((id, k) => {
      const t = s.getTribe(id);
      const alive = lastTP.has(id);
      const name = (t ? t.name : `Tribe ${id}`) + (alive ? '' : ' (died out)');
      const color = tribeColor(t ? t.hue : (id * 137.508) % 360);
      tSeries.push({ name, color, values: tVals[k] });
      tribeRows.push({ id, name: t ? t.name : `Tribe ${id}`, color });
    });
    let anyOther = false;
    for (let i = 0; i < n; i++) if (other[i] > 0) anyOther = true;
    if (anyOther) {
      tSeries.push({ name: 'Other tribes', color: OTHER, values: other });
      tribeRows.push({ id: OTHER_TRIBES, name: 'Other tribes', color: OTHER });
    }
    if (tribeRows.length) tribeRows.push({ id: NONE, name: 'No tribe', color: NEUTRAL });
    tribeChart.setData({ x, series: tSeries, totalLabel: 'Population' }, key);
    updateTribeLegend(census(s));

    // deaths by cause (per day, 1-day window)
    const totals: Record<DeathCause, number> = { starvation: 0, old_age: 0, combat: 0, disease: 0, disaster: 0, removed: 0, smitten: 0 };
    for (const sm of all) for (const c of DEATH_CAUSES) totals[c] += sm.deathsByCause[c] ?? 0; // the last row holds the newest ones
    let anyDeath = false;
    for (const arr of causeAll) for (let i = start; i < n0 && !anyDeath; i++) if (arr[i] > 0) anyDeath = true;
    deathChart.setData(
      {
        x: anyDeath ? x : new Float64Array(0),
        series: DEATH_CAUSES.map((c, k) => ({ name: CAUSE_LABELS[c], color: CAUSE_COLORS[c], values: causeAll[k].subarray(start) })),
        totalLabel: 'All deaths, last day',
      },
      key,
    );
    renderLegend(
      deathLegend,
      DEATH_CAUSES.map((c) => ({ name: CAUSE_LABELS[c], color: CAUSE_COLORS[c], value: formatValue(totals[c]) })),
    );

    // genetics
    renderGenetics(samples, x, key);
    for (let g = 0; g < GENE_COUNT; g++) {
      const m = multis[g];
      const vals = col((v) => v.geneMeans[g] ?? 0);
      m.spark.set(vals, key);
      const cur = vals.length ? vals[vals.length - 1] : NaN;
      const first = all.length ? (all[0].geneMeans[g] ?? NaN) : NaN;
      const d = cur - first;
      setText(m.val, Number.isFinite(cur) ? cur.toFixed(2) : '');
      const change = !Number.isFinite(d) ? '' : Math.abs(d) < 0.02 ? ', about the same as at the start' : `, ${d > 0 ? 'up' : 'down'} ${Math.abs(d).toFixed(2)} since the start`;
      const alive = Number.isFinite(cur);
      m.cell.dataset.tip = `${GENE_WORDS[GENES[g]].about} ${alive ? `Average now ${cur.toFixed(2)}${change}` : 'Nobody is alive now'}.`;
      m.cell.setAttribute('aria-label', `${GENE_LABELS[GENES[g]]}: ${alive ? `average ${cur.toFixed(2)}${change}` : 'nobody is alive now'}`);
    }

    // behaviour
    const lastS = samples[n - 1];
    if (lastS) {
      const acts = (Object.entries(lastS.actions) as [ActionKind, number][]).filter((e) => e[1] > 0).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
      const hgt = `${Math.max(60, acts.length * 18 + 4)}px`;
      if (actChart.el.style.height !== hgt) actChart.el.style.height = hgt; // the resize observer repaints
      actChart.setData({ bars: acts.map(([k, v]) => ({ label: ACTION_LABELS[k] ?? k, value: Math.round(v) })) }, key);
    }
    roleChart.setData(
      { x, series: ROLES.map((r) => ({ name: ROLE_LABELS[r], color: ROLE_COLORS[r], values: series((v) => v.roles[r] ?? 0) })), totalLabel: 'Population' },
      key,
    );
    renderLegend(
      roleLegend,
      ROLES.map((r) => ({ name: ROLE_LABELS[r], color: ROLE_COLORS[r], value: lastS ? formatValue(Math.round(lastS.roles[r] ?? 0)) : '0' })),
    );
    if (fresh) for (const [c] of axes) c.describe(true); // also the chart that has the focus: it told of the world before
  }

  return { update };
}
