// OWNER: saving and replay. The log of a world says "You dropped a meteor" of everything that was done to it. In a
// world that came as a link its maker did that, not whoever watches: shown there, such a line says so. The world
// itself is not touched, so it stays the very same one. No DOM in here.
import type { Simulation } from '../sim/simulation';
import type { SimEvent } from '../sim/types';

const sent = new WeakMap<Simulation, ReadonlySet<number>>();

/** `ticks`: when the maker of the link did something in this world. */
export function markSent(sim: Simulation, ticks: ReadonlySet<number>): void {
  sent.set(sim, ticks);
}

/** `to` is the same run as `from`, read in another way. */
export function sameSender(from: Simulation, to: Simulation): void {
  const ticks = sent.get(from);
  if (ticks) sent.set(to, ticks);
}

/** Was it the maker of the link who did something in this world then? */
export const bySender = (sim: Simulation, tick: number): boolean => sent.get(sim)?.has(tick) ?? false;

/** The text of an event, for the one who reads it: "The sender dropped a meteor in the west". */
export function whoDid(sim: Simulation, ev: Pick<SimEvent, 'tick'>, text: string): string {
  return /^You (?!have\b)/.test(text) && sent.get(sim)?.has(ev.tick) ? `The sender ${text.slice(4)}` : text;
}

/** Did whoever watches this world do what was done at this tick (and not the maker of its link)? */
export const isOwn = (sim: Simulation, tick: number): boolean => !sent.get(sim)?.has(tick);

/** Did whoever watches this world do something in it (and not only the maker of its link)? */
export function ownDeeds(sim: Simulation): boolean {
  const { interventionLog, interventionLogDropped } = sim.state;
  return Boolean(interventionLogDropped) || interventionLog.some((r) => isOwn(sim, r.tick));
}
