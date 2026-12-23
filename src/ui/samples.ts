/**
 * The recorded history up to this very moment (OWNER: Charts).
 *
 * The simulation records a sample every 30 ticks. The charts and the files should hold what the screen shows
 * between two samples as well, so they read the history with one more row for now. That row is worked out by the
 * recorder's own code and belongs to the reader: nothing is written into the world, and a look or an export never
 * changes a run.
 */
import type { Simulation } from '../sim/simulation';
import { takeSample } from '../sim/stats';
import { DEATH_CAUSES, type StatsSample } from '../sim/types';

export function samplesNow(sim: Simulation): StatsSample[] {
  const all = sim.state.stats.samples;
  const last = all[all.length - 1];
  const now = takeSample(sim);
  if (!last || now.tick > last.tick) return [...all, now];
  // the last row was taken at this very tick: what was done since then (an edit while paused) joins its counts
  const sum = (a: number | undefined, b: number | undefined): number | undefined => (a === undefined ? undefined : a + (b ?? 0));
  const deathsByCause = { ...now.deathsByCause };
  for (const c of DEATH_CAUSES) deathsByCause[c] += last.deathsByCause[c] ?? 0;
  const row: StatsSample = {
    ...now,
    births: last.births + now.births,
    deaths: last.deaths + now.deaths,
    added: sum(last.added, now.added),
    infections: sum(last.infections, now.infections),
    recoveries: sum(last.recoveries, now.recoveries),
    deathsByCause,
    fights: last.fights + now.fights,
    shares: last.shares + now.shares,
  };
  return [...all.slice(0, -1), row];
}
