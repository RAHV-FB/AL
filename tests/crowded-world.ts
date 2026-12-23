/** Worlds for the tests of the tribes' books and pages. */
import type { ScenarioDef } from '../src/sim/types';

export const EMPTY: ScenarioDef = { id: 'books-test', name: 'Books test', tagline: '', description: '', lookFor: [], config: {}, world: {}, populations: [], scheduled: [] };

/** A small, hungry and warlike world, so that a short run has births, fights, splits and tribes that end. */
export const CROWDED: ScenarioDef = {
  ...EMPTY,
  config: { worldWidth: 90, worldHeight: 60, foodRegen: 0.8, disasterRate: 0, aggressionBias: 2, maxAgents: 260 },
  world: { waterLevel: 0.1, desertLevel: 0.05, mountainLevel: 0 },
  populations: [
    { x: 200, y: 250, count: 60, radius: 90, template: { aggression: 0.8, sociability: 0.7, fertility: 0.9, size: 0.8 }, tribe: 'new', tribeName: 'Raiders' },
    { x: 480, y: 250, count: 60, radius: 90, template: { aggression: 0.3, sociability: 0.8, fertility: 0.9 }, tribe: 'new', tribeName: 'Growers' },
    { x: 340, y: 120, count: 8, radius: 30, template: { aggression: 0.9, size: 0.9 }, tribe: 'new', tribeName: 'Pack' },
    { x: 340, y: 380, count: 40, radius: 60, template: { sociability: 0.6 }, tribe: 'none' },
  ],
};
