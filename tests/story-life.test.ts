import { describe, expect, it } from 'vitest';
import { getScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { lifeFamily, lifeLead } from '../src/ui/life';
import { creatureStory } from '../src/ui/story';
import { spread } from '../src/ui/story-draw';

describe('the life of one creature on a page', () => {
  const sim = Simulation.create({ scenario: getScenario('two-civs'), seed: 7, config: { disasterRate: 0 } });
  sim.run(2400);

  it('says "both" of two, and whose meteor it was', () => {
    const st = creatureStory(sim, sim.state.agents[0].id)!;
    const two = { ...st, alive: true, childCount: 2, descendants: { living: 2, total: 2, ids: [] } };
    expect(lifeLead(two)).toContain('It has 2 children, both alive.');
    expect(lifeLead({ ...two, childCount: 1 })).toContain('It has 1 child. Both of its descendants are alive.');
    expect(lifeLead({ ...two, descendants: { living: 3, total: 3, ids: [] } })).toContain('It has 2 children. All 3 of its descendants are alive.');
    expect(lifeLead({ ...two, alive: false, how: 'was killed by your meteor', diedOnDay: 6 })).toContain(`${st.name} was killed by your meteor on day 6, `);
  });

  it('says who it is and what became of its family, for the living and the dead', () => {
    let parents = 0;
    let dead = 0;
    for (const rec of sim.state.lineage) {
      const st = creatureStory(sim, rec.id)!;
      const lead = lifeLead(st);
      expect(lead).toContain(st.name);
      expect(lead).not.toMatch(/undefined|NaN|\b1 children|\.\./);
      if (!st.alive) dead++;
      expect(lead).toMatch(st.alive ? / is .* old and (lives with the|belongs to no tribe)/ : / day \d+/);
      if (!st.childCount) expect(lead).toContain(st.alive ? 'It has no children.' : 'It had no children.');
      const rows = lifeFamily(sim, st);
      const row = (who: RegExp) => rows.find(([w]) => who.test(w))?.[1];
      expect(row(/^Child/) === undefined).toBe(st.children.length === 0);
      expect(row(/^Parent/) === undefined).toBe(st.parents.length === 0);
      if (st.children.length) {
        parents++;
        expect(row(/^Had children with/) ?? '').not.toContain(`${st.name} (`); // never with itself
        expect(row(/^Child/)).toContain(st.children[0].name);
      }
    }
    expect(parents).toBeGreaterThan(5);
    expect(dead).toBeGreaterThan(0);
  });

  it('keeps event numbers apart and inside the chart', () => {
    expect(spread([10, 11, 12, 90], 20, 0, 100)).toHaveLength(4);
    const xs = spread([10, 11, 12, 99], 20, 0, 100);
    for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(20 - 1e-6);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(-1e-6);
    expect(Math.max(...xs)).toBeLessThanOrEqual(100 + 1e-6);
  });
});
