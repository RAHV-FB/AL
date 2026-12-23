// OWNER: UI shell ("Would it happen again?"). What a repeated run needs and what it brings back. Shared by the
// background thread and the page, so nothing in here may import the interface.
import type { DeathCause, InterventionRecord, ScenarioDef, SimConfig, StatsSample } from '../sim/types';

/** Ticks between two points of a repeated run (a quarter of a day). */
export const LAB_EVERY = 150;

/** One run to do in a background thread: everything a world needs to begin, and the tick it stops at. */
export interface LabJob {
  kind: 'lab';
  id: number;
  scenario: ScenarioDef;
  seed: number;
  config: Partial<SimConfig>;
  replay: InterventionRecord[];
  until: number;
}

export interface LabPoint {
  tick: number;
  population: number;
  /** Since the start of the run. */
  births: number;
  /** Joined without being born there: put there by the user or by the experiment. */
  added: number;
  deaths: number;
  byCause: Partial<Record<DeathCause, number>>;
  tribes: number;
  infected: number;
  /** Average of each gene, 0 to 1; empty when nobody is alive. */
  genes: number[];
}

/** Collects the points of a run from its statistics samples as they are taken. */
export function pointCollector(): { points: LabPoint[]; add(s: StatsSample): void } {
  const points: LabPoint[] = [];
  let births = 0;
  let added = 0;
  let deaths = 0;
  const byCause: Partial<Record<DeathCause, number>> = {};
  let seen = -1;
  return {
    points,
    add(s) {
      if (s.tick <= seen) return;
      seen = s.tick;
      births += s.births;
      added += (s as { added?: number }).added ?? 0;
      deaths += s.deaths;
      for (const k in s.deathsByCause) {
        const n = s.deathsByCause[k as DeathCause];
        if (n) byCause[k as DeathCause] = (byCause[k as DeathCause] ?? 0) + n;
      }
      if (s.tick % LAB_EVERY === 0) points.push({ tick: s.tick, population: s.population, births, added, deaths, byCause: { ...byCause }, tribes: s.tribeCount, infected: s.infected, genes: s.population > 0 ? s.geneMeans.slice() : [] });
    },
  };
}
