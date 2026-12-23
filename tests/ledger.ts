/**
 * Counts who came and who went by looking at the world from outside: who is there before and after every tick and
 * every edit. It never reads the counters, the statistics or the family record, so it can check them.
 */
import type { Simulation } from '../src/sim/simulation';
import { DEATH_CAUSES, NONE, type Agent, type DeathCause, type Intervention, type TribeId } from '../src/sim/types';

export interface Gone {
  /** The tick it happened in. */
  tick: number;
  cause: DeathCause;
  tribe: TribeId;
}

export class Ledger {
  readonly born: { tick: number }[] = [];
  readonly added: { tick: number }[] = [];
  readonly died: Gone[] = [];
  /** How many there were when the count began. */
  readonly start: number;
  private here = new Map<number, Agent>();

  constructor(readonly sim: Simulation) {
    for (const a of sim.state.agents) if (a.alive) this.here.set(a.id, a);
    this.start = this.here.size;
  }

  /** Go on to `tick`, looking after every single one. */
  to(tick: number): void {
    while (this.sim.tick < tick) {
      const now = this.sim.tick;
      this.sim.step();
      this.look(now);
    }
  }

  /** Do something while time stands still. */
  do(what: () => void): void {
    what();
    this.look(this.sim.tick);
  }

  /** The same as the app does it while it is paused. */
  act(iv: Intervention): void {
    this.do(() => {
      this.sim.enqueue(iv);
      this.sim.applyPending();
    });
  }

  private look(tick: number): void {
    const now = new Map<number, Agent>();
    for (const a of this.sim.state.agents) if (a.alive) now.set(a.id, a);
    for (const [id, a] of now) if (!this.here.has(id)) (a.parents[0] === NONE ? this.added : this.born).push({ tick });
    for (const [id, a] of this.here) if (!now.has(id)) this.died.push({ tick, cause: a.deathCause!, tribe: a.tribeId });
    this.here = now;
  }
}

/** How many of each cause, without the causes that took nobody. */
export function byCause(list: readonly Gone[]): Partial<Record<DeathCause, number>> {
  const out: Partial<Record<DeathCause, number>> = {};
  for (const c of DEATH_CAUSES) {
    const n = list.filter((d) => d.cause === c).length;
    if (n) out[c] = n;
  }
  return out;
}

export const population = (sim: Simulation): number => sim.state.agents.filter((a) => a.alive).length;
