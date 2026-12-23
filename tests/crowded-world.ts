/** Worlds for the tests of the tribes' books and pages. */
import type { Simulation } from '../src/sim/simulation';
import { attack, foundTribe, updateSocial } from '../src/sim/social';
import type { Agent, ScenarioDef, Tribe } from '../src/sim/types';

export const EMPTY: ScenarioDef = { id: 'books-test', name: 'Books test', tagline: '', description: '', lookFor: [], config: {}, world: {}, populations: [], scheduled: [] };

/** A small, hungry and warlike world, so that a short run has births, fights and creatures that change sides. */
export const CROWDED: ScenarioDef = {
  ...EMPTY,
  config: { worldWidth: 70, worldHeight: 46, foodRegen: 0.8, disasterRate: 0, aggressionBias: 2, maxAgents: 150 },
  world: { waterLevel: 0.1, desertLevel: 0.05, mountainLevel: 0 },
  populations: [
    { x: 160, y: 190, count: 38, radius: 70, template: { aggression: 0.8, sociability: 0.7, fertility: 0.9, size: 0.8 }, tribe: 'new', tribeName: 'Raiders' },
    { x: 370, y: 190, count: 36, radius: 70, template: { aggression: 0.3, sociability: 0.8, fertility: 0.9 }, tribe: 'new', tribeName: 'Growers' },
    { x: 265, y: 90, count: 6, radius: 25, template: { aggression: 0.9, size: 0.9 }, tribe: 'new', tribeName: 'Pack' },
    { x: 265, y: 300, count: 24, radius: 50, template: { sociability: 0.6 }, tribe: 'none' },
  ],
};

export const living = (sim: Simulation, t: Tribe): Agent[] => sim.state.agents.filter((a) => a.alive && a.tribeId === t.id);

export function kill(sim: Simulation, killer: Agent, victim: Agent): void {
  for (let i = 0; i < 400 && victim.alive; i++) {
    killer.health = killer.traits.maxHealth;
    killer.energy = 1;
    victim.health = 1;
    attack(sim, killer, victim);
  }
}

/** What a short run seldom shows: half of a tribe founds its own, and a tribe dies out at the hands of another. */
export function splitAndEnd(sim: Simulation, parent: Tribe, doomed: Tribe, by: Tribe): Tribe {
  const half = living(sim, parent).slice(0, Math.floor(living(sim, parent).length / 2));
  const child = foundTribe(sim, half[0], half.slice(1), undefined, undefined, parent.id);
  for (const v of living(sim, doomed)) kill(sim, living(sim, by)[0], v);
  for (let i = 0; i < 40; i++) {
    sim.state.tick++;
    updateSocial(sim);
  }
  return child;
}
