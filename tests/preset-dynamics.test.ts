/**
 * Preset dynamics: each experiment does what its description promises (focus-group issue #14).
 *
 *  - Civilization Collapse really collapses: the tribe outgrows its land below the population cap,
 *    the day-8 drought brings mass starvation, and the survivors recover after day 14.
 *  - Garden of Eden levels off at its cap (as described), and old age kills from about day 5.
 *
 * Each run is one preset for a few in-game days (seed 42), so this file takes a while.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { findScenario } from '../src/sim/presets';
import type { DeathCause } from '../src/sim/types';

function runDays(id: string, days: number, seed = 42) {
  const sim = Simulation.create({ scenario: findScenario(id)!, seed });
  const deaths: Record<string, number[]> = {};
  let day = 0;
  const kill = sim.killAgent.bind(sim);
  sim.killAgent = (a, cause: DeathCause) => {
    if (a.alive) (deaths[cause] ??= new Array(days + 1).fill(0))[day]++;
    kill(a, cause);
  };
  const pop: number[] = [sim.state.agents.length];
  let peak = 0;
  for (day = 1; day <= days; day++) {
    for (let t = 0; t < sim.config.dayLength; t++) {
      sim.step();
      if (sim.state.agents.length > peak) peak = sim.state.agents.length;
    }
    pop.push(sim.state.agents.length);
  }
  const deathsBy = (cause: DeathCause, from: number, to: number) => (deaths[cause] ?? []).slice(from, to + 1).reduce((s, v) => s + v, 0);
  return { sim, pop, peak, deathsBy };
}

describe('preset dynamics', () => {
  it('collapse: overshoot below the cap, a starvation crash after the day-8 drought, then recovery', () => {
    const { sim, pop, peak, deathsBy } = runDays('collapse', 18);
    // eslint-disable-next-line no-console
    console.log(`collapse (seed 42) daily population: ${pop.join(' ')}`);
    const cap = sim.config.maxAgents;
    expect(peak, 'the land, not the population cap, stops the boom').toBeLessThan(cap * 0.9);
    const trough = Math.min(...pop.slice(9, 17));
    expect(trough, 'the famine kills most of the tribe').toBeLessThan(peak * 0.35);
    expect(trough, 'but some survive').toBeGreaterThan(20);
    expect(deathsBy('starvation', 9, 15), 'starvation is the cause').toBeGreaterThan(peak * 0.4);
    expect(pop[18], 'the survivors recover once the rain returns').toBeGreaterThan(trough * 1.3);
  }, 600_000);

  it('eden: grows to the population cap, with old age (not starvation) as the main cause of death', () => {
    const { sim, pop, deathsBy } = runDays('eden', 8);
    // eslint-disable-next-line no-console
    console.log(`eden (seed 42) daily population: ${pop.join(' ')}`);
    expect(Math.max(...pop)).toBe(sim.config.maxAgents);
    expect(deathsBy('old_age', 1, 8)).toBeGreaterThan(30);
    expect(deathsBy('starvation', 1, 8)).toBeLessThan(deathsBy('old_age', 1, 8) / 5);
  }, 600_000);
});
