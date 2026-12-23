/**
 * "Night: most creatures sleep until morning" (the map key) is true in every experiment. Slow: seven worlds run
 * through their first night. The rules behind it are tested in creature-sense.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { getScenario } from '../src/sim/presets';

describe('night in the experiments', () => {
  it.each(['eden', 'fittest', 'two-civs', 'evolab', 'collapse', 'plague-island', 'predators'])('%s: most creatures sleep from midnight until morning', (id) => {
    const sim = Simulation.create({ scenario: getScenario(id)!, seed: 5 });
    while (sim.state.env.timeOfDay > 0.02) sim.step(); // the first midnight
    const asleep = sim.state.agents.filter((a) => a.action === 'rest');
    expect(asleep.length / sim.state.agents.length).toBeGreaterThan(0.6);
    const ids = new Set(asleep.map((a) => a.id));
    while (sim.state.env.timeOfDay < 0.2) {
      sim.step();
      for (const a of sim.state.agents) if (a.action !== 'rest') ids.delete(a.id);
    }
    expect(ids.size / sim.state.agents.length).toBeGreaterThan(0.5);
  });
});
