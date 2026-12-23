/**
 * The goals (src/ui/goals.ts) played in their real experiments: missed by somebody who leaves the world alone or
 * chooses badly, reached with the tools and some care. A world changes with every rule of the simulation: when one of
 * these fails, a goal has become too hard or too easy, and its numbers want another look.
 * Slow (about a minute of processor time): not part of the quick tests.
 */
import { describe, expect, it } from 'vitest';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import type { GenomeTemplate, GoalState } from '../src/sim/types';
import { WINTER, goalIn, judge, natives, startGoal } from '../src/ui/goals';

const DAY = 600;
/** Another seed than the experiment's own, to measure with: GOAL_SEED=42 npx vitest run tests/ui-goals-play.test.ts */
const SEED = process.env.GOAL_SEED ? Number(process.env.GOAL_SEED) : undefined;

/** Play an experiment for its goal; `help` acts before each tick, as a player with the tools would. */
function play(scenario: string, help: (sim: Simulation) => void): { sim: Simulation; end: NonNullable<GoalState['end']>; day: number } {
  const sim = Simulation.create({ scenario: findScenario(scenario)!, seed: SEED });
  startGoal(sim, goalIn(scenario)!.id);
  let end = judge(sim);
  while (!end) {
    help(sim);
    sim.step();
    end = judge(sim);
  }
  return { sim, end, day: Math.floor((end.tick + 180) / DAY) + 1 };
}

/**
 * Add food as it comes out of the box (a circle of 40, 6 on every tile), `n` times a day, one dab on each of up to
 * `places` spots where most hungry creatures stand close together (of a tribe, or of everybody).
 */
function feed(sim: Simulation, n: number, places: number, tribe?: number): void {
  if (sim.tick % Math.floor(DAY / n) !== 0) return;
  let list = sim.state.agents.filter((a) => a.alive && (tribe === undefined || a.tribeId === tribe)).map((a) => ({ x: a.x, y: a.y, hunger: Math.max(0, 0.8 - a.food / a.traits.maxFood) }));
  const near = (a: { x: number; y: number }, b: { x: number; y: number }): boolean => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 < 1600;
  for (let k = 0; k < places; k++) {
    let best = { x: 0, y: 0, n: 0.3 };
    for (const a of list) {
      const hungry = list.reduce((sum, o) => (near(o, a) ? sum + o.hunger : sum), 0);
      if (hungry > best.n) best = { x: a.x, y: a.y, n: hungry };
    }
    if (best.n <= 0.3) return;
    sim.enqueue({ kind: 'addFood', x: best.x, y: best.y, radius: 40, amount: 6 });
    list = list.filter((o) => !near(o, best));
  }
}

const GENTLE: GenomeTemplate = { speed: 0.45, size: 0.42, perception: 0.6, metabolism: 0.4, aggression: 0.04, sociability: 0.85, altruism: 0.88, fertility: 0.55, longevity: 0.55, immunity: 0.5, efficiency: 0.85, spread: 0.06 };
const place = (sim: Simulation, x: number, y: number): void => {
  if (sim.tick === 30) sim.enqueue({ kind: 'spawn', x, y, count: 20, radius: 40, template: GENTLE, tribe: 'new', tribeName: 'Wolf Pack' });
};

describe('the winter goal in Survival of the Fittest', () => {
  it('is missed when nobody helps', { timeout: 900_000 }, () => {
    const { sim, end, day } = play('fittest', () => {});
    console.log(`winter, nobody helps: ${natives(sim, sim.state.goal!)} alive on day ${day}. ${end.why}`);
    expect(end.won).toBe(false);
    expect(day).toBe(WINTER.day);
  });

  it('is reached with food for the hungry in four places, six times a day', { timeout: 900_000 }, () => {
    const { sim, end } = play('fittest', (s) => feed(s, 6, 4));
    console.log(`winter, fed: ${natives(sim, sim.state.goal!)} alive. ${end.why}`);
    expect(end.won).toBe(true);
  });
});

describe('the goal of an own tribe in Two Civilizations', () => {
  it('is missed by a gentle tribe at the raiders\' door', { timeout: 900_000 }, () => {
    const { end, day } = play('two-civs', (s) => place(s, 1090, 430));
    console.log(`own tribe beside the raiders: day ${day}. ${end.why}`);
    expect(end.won).toBe(false);
  });

  it('is reached by the same tribe in the far south-east with some food', { timeout: 900_000 }, () => {
    const { end, day } = play('two-civs', (s) => {
      place(s, 1300, 850);
      if (s.state.goal?.tribe !== undefined) feed(s, 4, 1, s.state.goal.tribe);
    });
    console.log(`own tribe in the south-east: day ${day}. ${end.why}`);
    expect(end.won).toBe(true);
  });
});
