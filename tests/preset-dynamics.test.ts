/**
 * Preset dynamics: the two experiments whose story takes two weeks do what their descriptions promise. (Every other
 * experiment has a quick test in preset-promises.test.ts.)
 *
 *  - Civilization Collapse really collapses: the tribe outgrows its land below the population cap, the drought of
 *    day 9 brings mass starvation, and the survivors recover after the rain returns on day 15.
 *  - Garden of Eden levels off at its cap, old age kills from about day 5, and the dry season of day 9 stops the births,
 *    thins the crowd and is followed by a baby boom.
 *
 * Each run is one experiment at full length, so this file takes a while.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { findScenario } from '../src/sim/presets';
import type { DeathCause } from '../src/sim/types';

function runDays(id: string, days: number, seed: number) {
  const sim = Simulation.create({ scenario: findScenario(id)!, seed });
  const deaths: Record<string, number[]> = {};
  const births = new Array<number>(days + 1).fill(0);
  let day = 0;
  const kill = sim.killAgent.bind(sim);
  sim.killAgent = (a, cause: DeathCause) => {
    if (a.alive) (deaths[cause] ??= new Array(days + 1).fill(0))[day]++;
    kill(a, cause);
  };
  const add = sim.addAgent.bind(sim);
  sim.addAgent = (a) => {
    births[day]++;
    add(a);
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
  // eslint-disable-next-line no-console
  console.log(`${id} (seed ${seed}) population at the end of each day: ${pop.join(' ')}; born: ${births.join(' ')}; starved: ${(deaths.starvation ?? []).join(' ')}`);
  return { sim, pop, peak, births, deathsBy };
}

describe('preset dynamics', () => {
  for (const seed of [42, 12345])
    it(`collapse: overshoot below the cap, a starvation crash after the drought of day 9, then recovery (seed ${seed})`, () => {
      const { sim, pop, peak, deathsBy } = runDays('collapse', 18, seed);
      const cap = sim.config.maxAgents;
      expect(peak, 'the land, not the population cap, stops the boom').toBeLessThan(cap * 0.95);
      const trough = Math.min(...pop.slice(9, 18));
      expect(trough, 'the famine kills most of the tribe').toBeLessThan(peak * 0.4);
      expect(trough, 'but some survive').toBeGreaterThan(20);
      expect(deathsBy('starvation', 9, 16), 'starvation is the cause').toBeGreaterThan(peak * 0.4);
      expect(pop[18], 'the survivors recover once the rain returns').toBeGreaterThan(trough * 1.15);
    }, 600_000);

  it('eden: grows to the population cap in peace; the dry season stops the births, and the rain brings them back', () => {
    const { sim, pop, births, deathsBy } = runDays('eden', 15, 12345);
    const cap = sim.config.maxAgents;
    expect(Math.max(...pop.slice(0, 7))).toBe(cap);
    expect(deathsBy('old_age', 1, 8)).toBeGreaterThan(30);
    expect(deathsBy('starvation', 1, 8)).toBeLessThan(deathsBy('old_age', 1, 8) / 5);
    // days 9 to 13 are dry (index = the day of the run)
    const before = (births[7] + births[8]) / 2;
    expect(Math.min(...births.slice(10, 14)), 'hardly anyone is born').toBeLessThan(before * 0.4);
    expect(Math.min(...pop.slice(9, 15)), 'the crowd shrinks').toBeLessThan(cap * 0.95);
    expect(Math.max(births[14], births[15]), 'a baby boom follows the rain').toBeGreaterThan(before);
  }, 600_000);
});
