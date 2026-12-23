/**
 * The words about one creature: what it is doing is said once, the box over the map says it in two or three words, and
 * news about a favorite goes on after its name as one sentence.
 */
import { describe, expect, it } from 'vitest';
import { ACTION_TEXT, actionText } from '../src/render/agents';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import type { ActionKind, Agent } from '../src/sim/types';
import { afterName } from '../src/ui/favnews';
import { nowLines } from '../src/ui/inspector';

const sim = Simulation.create({ scenario: findScenario('eden')!, seed: 7 });
const [a, b] = sim.state.agents;
b.name = 'Kal';
const now = (action: ActionKind, thought: string, target: Agent | null = null): string[] => {
  Object.assign(a, { action, thought, targetId: target ? target.id : -1 });
  const { doing, why } = nowLines(sim, a);
  return why ? [doing, why] : [doing];
};

describe('what it is doing', () => {
  it('is said once when the thought only repeats it', () => {
    expect(now('mate', 'Courting Kal', b)).toEqual(['Courting Kal.']);
    expect(now('flee', 'Fleeing danger')).toEqual(['Fleeing from danger.']);
    expect(now('wander', 'Wandering')).toEqual(['Wandering.']);
    expect(now('wander', '')).toEqual(['Wandering.']);
  });

  it('is one longer sentence when the thought goes on where it ends', () => {
    expect(now('socialize', 'Spending time with Kal (sibling)', b)).toEqual(['Spending time with Kal (sibling).']);
    expect(now('wander', 'Wandering back toward camp')).toEqual(['Wandering back toward camp.']);
  });

  it('keeps every thought that says why', () => {
    expect(now('rest', 'Tired (energy 40%), resting')).toEqual(['Resting.', 'Tired (energy 40%)']);
    expect(now('attack', 'Fighting back against Kal', b)).toEqual(['Fighting Kal.', 'Fighting back against Kal']);
    expect(now('mate', 'Courting Kalim', b)).toEqual(['Courting Kal.', 'Courting Kalim']); // somebody else
    expect(now('forage', 'Hungry (41%), heading to a grass patch')).toEqual(['Looking for food.', 'Hungry (41%), heading to a grass patch']);
  });

  it('is two or three words in the box over the map and under its name', () => {
    for (const action of Object.keys(ACTION_TEXT) as ActionKind[]) expect(actionText({ ...a, action, trek: undefined }), action).toMatch(/^[A-Z][a-z]+( [a-z]+){0,2}$/);
    expect(actionText({ ...a, action: 'deposit' })).toBe('Storing food');
  });
});

describe('news about a favorite', () => {
  it('goes on after its name', () => {
    expect(['Had a child with Kal: Bru.', 'Attacked by Toa.', 'Killed by Toa, 4 days old.', 'Killed Toa.', 'Died of old age, 11 days old.', 'Starving. It has 30% of its health left.', 'Lost a parent: Kal died of hunger, 9 days old.'].map(afterName)).toEqual([
      'had a child with Kal: Bru.',
      'was attacked by Toa.',
      'was killed by Toa, 4 days old.',
      'killed Toa.',
      'died of old age, 11 days old.',
      'is starving. It has 30% of its health left.',
      'lost a parent: Kal died of hunger, 9 days old.',
    ]);
  });
});
