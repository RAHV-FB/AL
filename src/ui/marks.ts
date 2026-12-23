/**
 * What happened, for the time axis of the charts (OWNER: Charts): disasters, wars declared, tribes that were
 * founded, split or died out, outbreaks of illness, what an experiment had planned, and what the user did.
 *
 * Read from sim.state only: the event log (which keeps the newest entries), completed with the list of tribes
 * and the record of the user's actions for the time before the oldest entry kept. No DOM, no clock.
 */
import type { Simulation } from '../sim/simulation';
import { theTribe } from '../sim/social';
import { NONE, type Intervention, type SimEvent } from '../sim/types';
import { actionLabel } from './history';
import { isSent, whoDid } from './sender';

/** In order of weight: the first kind present in a group of marks leads it. */
export const MARK_KINDS = ['you', 'disaster', 'war', 'illness', 'plan', 'plenty', 'gone', 'split'] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

/** Plain words for the key under a chart. */
export const MARK_LABELS: Record<MarkKind, string> = {
  you: 'your action',
  disaster: 'disaster',
  war: 'war',
  illness: 'plague',
  plan: 'planned event',
  plenty: 'abundance',
  gone: 'tribe gone',
  split: 'new tribe',
};

/** One shape per kind (an SVG path in a 10 x 10 box), so no mark depends on its color. */
export const MARK_SHAPES: Record<MarkKind, string> = {
  you: 'M1 1H9V9H1Z',
  disaster: 'M5 0.6L9.7 9.2H0.3Z',
  war: 'M1 2.6L2.6 1L5 3.4L7.4 1L9 2.6L6.6 5L9 7.4L7.4 9L5 6.6L2.6 9L1 7.4L3.4 5Z',
  illness: 'M5 1A4 4 0 1 1 4.99 1Z',
  plan: 'M3 1.5H7L9.5 5L7 8.5H3L0.5 5Z',
  plenty: 'M0.8 9.2C0.2 3.4 3.4 0.6 9.4 0.6C9.8 6.4 6.6 9.8 0.8 9.2Z', // a leaf, as on the map (render/effects.ts)
  gone: 'M5 0.3L9.7 5L5 9.7L0.3 5ZM5 2.7L2.7 5L5 7.3L7.3 5Z',
  split: 'M5 0.3L9.7 5L5 9.7L0.3 5Z',
};

export interface ChartMark {
  tick: number;
  kind: MarkKind;
  /** The entry of the Events tab, or a short description when that entry is no longer kept. */
  text: string;
  /** Major news in the event log. */
  major?: boolean;
  /** Where it happened (world units), when it has a place. */
  x?: number;
  y?: number;
  /** An action of the maker of the link that this world came as. */
  sender?: boolean;
}

/** The word for a kind in the key of these marks: what came with a link was not done by whoever watches. */
export function markWord(kind: MarkKind, marks: readonly Pick<ChartMark, 'kind' | 'sender'>[]): string {
  const acts = kind === 'you' ? marks.filter((m) => m.kind === kind) : [];
  if (!acts.some((m) => m.sender)) return MARK_LABELS[kind];
  return acts.every((m) => m.sender) ? "the sender's action" : "your action or the sender's";
}

export interface ChartMarks {
  /** In order of time. */
  marks: ChartMark[];
  /**
   * The event log keeps the newest entries only. When older ones are gone, this is the tick of the oldest one
   * left: disasters, wars and outbreaks before it are missing here (tribes and the user's actions are not).
   */
  logFrom: number | null;
}

/** Entries that close a story ("The drought is over") rather than begin one. */
const ENDS = /\b(?:is|are) over\b|\bno longer\b|\bgoes on\b|\bended\b|\bany ?more\b/i;

/** Abundance: the simulation handles it like a disaster, but it is a gift. (The log says "Abundance: " after the note of an experiment, or names it before any other.) */
export const isPlenty = (e: SimEvent): boolean =>
  e.category === 'disaster' && (/(?:^|[.!?] )Abundance: /.test(e.message) || /^(?:(?!\b(?:drought|blight|plague|meteor|cold snap)\b).)*\babundance\b/is.test(e.message));

/** The kind of mark an entry of the event log gets; null: no mark. */
function kindOf(sim: Simulation, e: SimEvent): MarkKind | null {
  switch (e.category) {
    case 'disaster':
      return ENDS.test(e.message) ? null : isPlenty(e) ? 'plenty' : 'disaster';
    case 'disease':
      return e.severity === 'good' || e.severity === 'info' || ENDS.test(e.message) ? null : 'illness';
    case 'conflict':
      return e.severity === 'major' && /\bwar\b/i.test(e.message) && !ENDS.test(e.message) ? 'war' : null;
    case 'tribe': {
      const t = e.tribeId === undefined ? undefined : sim.getTribe(e.tribeId);
      if ((t && t.extinctTick === e.tick) || /\bdied out\b|\bbroken up\b/i.test(e.message)) return 'gone';
      if ((t && t.foundedTick === e.tick) || /\bsplit from\b/i.test(e.message)) return 'split'; // or founded by wanderers
      return null;
    }
    case 'environment':
      return e.severity === 'major' ? 'plan' : null; // the note of a scripted event; seasons are 'info'
    default:
      return null;
  }
}

/** One thing the user did: a click, all stamps of one brush stroke, or one drag of a slider. */
interface Action {
  iv: Intervention;
  /** Every stamp, in order. */
  at: { tick: number; x?: number; y?: number }[];
}

function userActions(sim: Simulation): Action[] {
  const out: Action[] = [];
  const quarter = Math.max(1, sim.config.dayLength / 4);
  for (const { tick, intervention: iv } of sim.state.interventionLog) {
    const at = 'x' in iv ? { tick, x: iv.x, y: iv.y } : { tick };
    const last = out[out.length - 1];
    if (last && last.iv.kind === iv.kind) {
      const p = last.iv;
      const sameStroke = 'stroke' in iv && 'stroke' in p && !!iv.stroke && iv.stroke === p.stroke;
      const sameSetting =
        iv.kind === 'setConfig' && p.kind === 'setConfig' && tick - last.at[last.at.length - 1].tick <= quarter && Object.keys(iv.patch).sort().join() === Object.keys(p.patch).sort().join();
      if (sameStroke || sameSetting) {
        last.at.push(at);
        last.iv = iv; // a dragged slider: what counts is where it ended
        continue;
      }
    }
    out.push({ iv, at: [at] });
  }
  return out;
}

/** Everything to mark on the time axis, oldest first. */
export function collectMarks(sim: Simulation): ChartMarks {
  const s = sim.state;
  const events = s.events;
  const marks: ChartMark[] = [];
  const logFrom = events.length && events[0].id > 1 ? events[0].tick : null;

  // --- what the user did, in the words of the event log. An action that left no entry changed nothing.
  const byTick = new Map<number, SimEvent[]>();
  for (const e of events) {
    if (e.category !== 'intervention' && e.category !== 'disaster' && e.category !== 'disease') continue;
    const list = byTick.get(e.tick);
    if (list) list.push(e);
    else byTick.set(e.tick, [e]);
  }
  const told = new Set<SimEvent>();
  for (const a of userActions(sim)) {
    const fits = (e: SimEvent): boolean => {
      if (told.has(e)) return false;
      if (a.iv.kind === 'disaster') return e.category !== 'intervention';
      if (e.category !== 'intervention') return false;
      if (a.iv.kind === 'killAgent' || a.iv.kind === 'boostAgent') return e.agentId === a.iv.id;
      return (a.iv.kind === 'setConfig') === (e.x === undefined);
    };
    const by = isSent(sim, { tick: a.at[a.at.length - 1].tick, intervention: a.iv }) ? { sender: true } : null;
    let entry: SimEvent | undefined;
    for (const p of a.iv.kind === 'setConfig' ? [...a.at].reverse() : a.at) {
      let best = Infinity;
      for (const e of byTick.get(p.tick) ?? []) {
        if (!fits(e)) continue;
        const d = p.x === undefined || p.y === undefined || e.x === undefined || e.y === undefined ? 0 : Math.hypot(e.x - p.x, e.y - p.y);
        if (d < best) {
          best = d;
          entry = e;
        }
      }
      if (entry) break;
    }
    if (entry) {
      told.add(entry);
      const list = byTick.get(entry.tick)!; // out of the search: thousands of actions at one moment stay quick
      list.splice(list.indexOf(entry), 1);
      marks.push({ tick: entry.tick, kind: 'you', text: whoDid(sim, entry, entry.message), x: entry.x, y: entry.y, ...by });
      // the other entries of a dragged slider are steps on the way
      if (a.iv.kind === 'setConfig') for (const p of a.at) for (const e of byTick.get(p.tick) ?? []) if (fits(e)) told.add(e);
    } else if (logFrom !== null && a.at[0].tick <= logFrom) {
      marks.push({ tick: a.at[0].tick, kind: 'you', text: `${actionLabel(a.iv, sim, a.at[0].tick)}.`, x: a.at[0].x, y: a.at[0].y, ...by });
    }
  }

  // --- what happened in the world
  const day = Math.max(1, sim.config.dayLength);
  const seen = new Set<string>();
  let ill = -Infinity;
  for (const e of events) {
    if (told.has(e)) {
      if (e.category === 'disease') ill = e.tick;
      continue;
    }
    const kind = kindOf(sim, e);
    if (!kind) continue;
    if (kind === 'illness') {
      // an outbreak and the entry that says it is spreading are one story
      const again = e.severity !== 'major' && e.tick - ill < day / 4;
      ill = e.tick;
      if (again) continue;
    }
    if (e.tribeId !== undefined) seen.add(`${kind}:${e.tribeId}`);
    marks.push({ tick: e.tick, kind, text: e.message, major: e.severity === 'major', x: e.x, y: e.y });
  }

  // --- tribes whose entries are gone
  if (logFrom !== null) {
    const yours = new Set(marks.filter((m) => m.kind === 'you').map((m) => m.tick)); // creatures you added may found one
    for (const t of s.tribes) {
      const name = theTribe(t);
      const Name = name[0].toUpperCase() + name.slice(1);
      if (t.parentTribeId !== NONE && t.foundedTick <= logFrom && !seen.has(`split:${t.id}`)) {
        const p = sim.getTribe(t.parentTribeId);
        marks.push({ tick: t.foundedTick, kind: 'split', text: `${Name} split from ${p ? theTribe(p) : 'an older tribe'}.`, x: t.homeX, y: t.homeY });
      } else if (t.foundedTick > 0 && t.foundedTick <= logFrom && !seen.has(`split:${t.id}`) && !yours.has(t.foundedTick)) {
        marks.push({ tick: t.foundedTick, kind: 'split', text: `${Name} were founded.`, x: t.homeX, y: t.homeY });
      }
      if (t.extinctTick >= 0 && t.extinctTick <= logFrom && !seen.has(`gone:${t.id}`)) marks.push({ tick: t.extinctTick, kind: 'gone', text: `${Name} died out.`, x: t.homeX, y: t.homeY });
    }
  }
  marks.sort((a, b) => a.tick - b.tick);
  return { marks, logFrom };
}

/** What counts most comes first: yours, then by kind (MARK_KINDS), major news before the rest. */
export function markWeight(m: { kind: MarkKind; major?: boolean }): number {
  return MARK_KINDS.indexOf(m.kind) * 2 + (m.major ? 0 : 1);
}

/** The mark that counts most (the earliest of equals). */
export function leadMark<T extends { kind: MarkKind; major?: boolean }>(marks: readonly T[]): T {
  return marks.reduce((a, b) => (markWeight(b) < markWeight(a) ? b : a));
}

/**
 * An entry cut to its news, for a readout: the first sentence, without the day it repeats and without figures
 * in brackets. "Day 4: a dry season begins (radius 230 units). Regrowth is down 81%." gives "A dry season begins".
 */
export function shortText(text: string, max = 90): string {
  let t = text
    .replace(/^Day \d+\s*[:,.]\s*/i, '')
    .replace(/\s*\([^)]*\)/g, '')
    .trim();
  const end = t.search(/[.!?](?:\s|$)/);
  if (end > 0) t = t.slice(0, end);
  if (t.length > max) {
    const news = t.indexOf(': '); // "The A split from the B: 31 members follow C" is whole without its numbers, "War" is not
    t = news > 20 && news <= max ? t.slice(0, news) : `${t.slice(0, max).replace(/\s+\S*$/, '')}…`;
  }
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

export interface MarkGroup {
  /** The mark that is drawn, exactly at its own time. */
  lead: number;
  /** All marks it stands for, itself included, in order of time (indices into the list). */
  all: number[];
}

/**
 * Marks that would overlap share one shape: the weightiest is drawn at its place, and the others within `gap`
 * of it belong to it. With more than `max` shapes the gap grows, so a long run stays as quiet as a short one.
 * `xs` ascending; `weight(i)`: smaller counts more.
 */
export function groupMarks(xs: ArrayLike<number>, weight: (i: number) => number, gap: number, max = Infinity): MarkGroup[] {
  const order = Array.from(xs, (_, i) => i).sort((a, b) => weight(a) - weight(b) || a - b);
  let leads: number[] = [];
  for (let g = gap; ; g *= 1.25) {
    leads = [];
    for (const i of order) if (leads.every((l) => Math.abs(xs[l] - xs[i]) >= g)) leads.push(i);
    if (leads.length <= Math.max(1, max)) break;
  }
  leads.sort((a, b) => a - b);
  const out: MarkGroup[] = leads.map((lead) => ({ lead, all: [] }));
  let k = 0;
  for (let i = 0; i < xs.length; i++) {
    while (k + 1 < out.length && Math.abs(xs[out[k + 1].lead] - xs[i]) < Math.abs(xs[out[k].lead] - xs[i])) k++;
    out[k].all.push(i);
  }
  return out;
}
