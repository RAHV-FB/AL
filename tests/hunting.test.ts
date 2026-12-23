/**
 * Hunting, the same rules for everybody: nobody runs after a meal that gets away, and a kill is a meal for the one who
 * struck the blow.
 */
import { describe, expect, it } from 'vitest';
import { SOCIAL_TUNING, attack } from '../src/sim/social';
import { decide, makeSim, setHunger, spawn } from './behavior-helpers';

/** A hungry, fierce robber and a stranger with a load `gap` away, in a world with no food on the ground. */
function scene(gap: number, robberSpeed: number, victimSpeed: number) {
  const sim = makeSim(3);
  sim.state.world.food.fill(0);
  const robber = spawn(sim, 200, 200, { aggression: 0.95, size: 0.7, perception: 0.8, speed: robberSpeed, hue: 0.05 });
  const victim = spawn(sim, 200 + gap, 200, { aggression: 0.1, size: 0.4, speed: victimSpeed, hue: 0.95, sociability: 0.9, altruism: 0.9, fertility: 0.8 });
  setHunger(robber, 0.7);
  setHunger(victim, 0.3);
  victim.carried = 20;
  victim.action = 'wander';
  return { sim, robber, victim };
}

describe('hunting', () => {
  it('runs after a slower creature in sight, but not after one that would get away', () => {
    const slow = scene(45, 0.9, 0.2);
    decide(slow.sim, slow.robber);
    expect(slow.robber.action).toBe('attack');
    expect(slow.robber.targetId).toBe(slow.victim.id);
    const fast = scene(45, 0.4, 0.9);
    decide(fast.sim, fast.robber);
    expect(fast.robber.action).not.toBe('attack');
  });

  it('the exhausted leave a runner alone that they would chase when rested, and still take one within reach', () => {
    const tired = scene(45, 0.7, 0.45);
    tired.robber.energy = 0.32;
    decide(tired.sim, tired.robber);
    expect(tired.robber.action).not.toBe('attack');
    const close = scene(7, 0.7, 0.45);
    close.robber.energy = 0.32;
    decide(close.sim, close.robber);
    expect(close.robber.action).toBe('attack');
  });

  it('a kill feeds the one who struck the blow, until it is full: nothing of the body is carried away', () => {
    const { sim, robber, victim } = scene(7, 0.7, 0.45);
    victim.carried = 0;
    victim.health = 0.5;
    robber.food = 10;
    sim.spatial.rebuild(sim.state.agents);
    const meal = SOCIAL_TUNING.bodyFood * victim.traits.size + 0.75 * victim.food;
    attack(sim, robber, victim);
    expect(victim.alive).toBe(false);
    expect(robber.food).toBeCloseTo(Math.min(10 + meal, robber.traits.maxFood), 5);
    expect(robber.carried).toBe(0);

    const full = scene(7, 0.7, 0.45);
    full.victim.health = 0.5;
    full.robber.food = full.robber.traits.maxFood;
    full.sim.spatial.rebuild(full.sim.state.agents);
    attack(full.sim, full.robber, full.victim);
    expect(full.victim.alive).toBe(false);
    expect(full.robber.food).toBe(full.robber.traits.maxFood);
  });
});
