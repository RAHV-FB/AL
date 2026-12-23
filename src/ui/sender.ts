// OWNER: saving and replay. The log of a world says "You dropped a meteor" of everything that was done to it. In a
// world that came as a link its maker did that, not whoever watches: shown there, such a line says so. The world
// itself is not touched, so it stays the very same one. What the maker of the link did is kept beside it: in a save
// file, and with the worlds kept on this device. No DOM in here.
import type { Simulation } from '../sim/simulation';
import type { Intervention, InterventionRecord, SimEvent } from '../sim/types';

/** What the maker of the link did, and the same by tick: each thing by its kind and its place. */
interface Sent {
  records: readonly InterventionRecord[];
  keys: ReadonlyMap<number, ReadonlySet<string>>;
}
const sent = new WeakMap<Simulation, Sent>();

const keyOf = (iv: Intervention): string => `${iv.kind} ${'x' in iv ? `${iv.x} ${iv.y}` : 'id' in iv ? iv.id : Object.keys(iv.patch).sort().join()}`;

/** `records`: all that the link holds, also what is still to come, or never comes because this world went another way. */
export function markSent(sim: Simulation, records: readonly InterventionRecord[]): void {
  const keys = new Map<number, Set<string>>();
  for (const { tick, intervention } of records) keys.set(tick, (keys.get(tick) ?? new Set()).add(keyOf(intervention)));
  sent.set(sim, { records, keys });
}

/** All that the maker of the link did (undefined: this world came from no link, or without it). To be kept beside the world. */
export const sentOf = (sim: Simulation): readonly InterventionRecord[] | undefined => sent.get(sim)?.records;

/** `to` is the same run as `from`, read in another way or at another moment. */
export function sameSender(from: Simulation, to: Simulation): void {
  const all = sent.get(from);
  if (all) sent.set(to, all);
}

/** Was this the maker of the link? (Whoever watches may have done something at the same tick.) */
export const isSent = (sim: Simulation, r: InterventionRecord): boolean => sent.get(sim)?.keys.get(r.tick)?.has(keyOf(r.intervention)) ?? false;

/** What tells of something that was done: an entry of the log, or a part of the story. */
export type Told = Pick<SimEvent, 'tick' | 'x' | 'y' | 'agentId'>;

/** Was it the maker of the link who did what this tells of? Of several things done at that tick the nearest is meant (`kind`: only of this kind). */
export function bySender(sim: Simulation, ev: Told, kind?: Intervention['kind']): boolean {
  if (!sent.get(sim)?.keys.has(ev.tick)) return false;
  const far = ({ intervention: iv }: InterventionRecord): number => ('id' in iv ? (iv.id === ev.agentId ? 0 : Infinity) : 'x' in iv && ev.x !== undefined && ev.y !== undefined ? Math.hypot(iv.x - ev.x, iv.y - ev.y) : Infinity);
  const then = sim.state.interventionLog.filter((r) => r.tick === ev.tick && (!kind || r.intervention.kind === kind));
  return !then.length || isSent(sim, then.reduce((a, b) => (far(b) < far(a) ? b : a)));
}

/** Did the maker of the link start the disaster that "Your drought in the west is over" speaks of? The latest one at that place, or else anywhere. */
function sentDisaster(sim: Simulation, ev: Told, noun: string): boolean {
  const kind = noun === 'abundance' ? 'bloom' : noun.replace(' ', '');
  const all = sim.state.interventionLog.filter(({ tick, intervention: iv }) => iv.kind === 'disaster' && iv.disaster === kind && tick <= ev.tick);
  const here = all.filter(({ intervention: iv }) => 'x' in iv && iv.x === ev.x && iv.y === ev.y);
  const one = (here.length ? here : all).at(-1);
  return one !== undefined && isSent(sim, one);
}

/** The text of an event, for the one who reads it: "The sender dropped a meteor in the west". */
export function whoDid(sim: Simulation, ev: Told, text: string): string {
  if (!sent.has(sim)) return text;
  if (/^You (?!have\b)/.test(text)) return bySender(sim, ev) ? `The sender ${text.slice(4)}` : text;
  if (/ by you\b/.test(text)) return bySender(sim, ev) ? text.replace(/ by you\b/, ' by the sender') : text;
  if (/ when you brought food$/.test(text)) return bySender(sim, ev, 'addFood') ? text.replace('you', 'the sender') : text;
  return text.replace(/(^|[.!?] )Your (plague|meteor|drought|blight|abundance|cold snap)\b/, (was, before: string, noun: string) => (sentDisaster(sim, ev, noun) ? `${before}The sender's ${noun}` : was));
}

/** Did whoever watches this world do what was done at this tick (and not the maker of its link)? */
export const isOwn = (sim: Simulation, tick: number): boolean => !sent.get(sim)?.keys.has(tick);

/** Did whoever watches this world do something in it (and not only the maker of its link)? */
export function ownDeeds(sim: Simulation): boolean {
  const { interventionLog, interventionLogDropped } = sim.state;
  return Boolean(interventionLogDropped) || interventionLog.some((r) => !isSent(sim, r));
}
