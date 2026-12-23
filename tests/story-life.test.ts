import { describe, expect, it } from 'vitest';
import { loadSim, serializeSim } from '../src/sim/persistence';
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
    const two = { ...st, alive: true, childCount: 2, descendants: { living: 2, total: 2, ids: [], whole: true } };
    expect(lifeLead(two)).toContain('It has 2 children, both alive.');
    expect(lifeLead({ ...two, childCount: 1 })).toContain('It has 1 child. Both of its descendants are alive.');
    expect(lifeLead({ ...two, descendants: { living: 3, total: 3, ids: [], whole: true } })).toContain('It has 2 children. All 3 of its descendants are alive.');
    expect(lifeLead({ ...two, alive: false, how: 'was killed by your meteor', diedOnDay: 6 })).toContain(`${st.name} was killed by your meteor on day 6, `);
  });

  it('claims nothing about relatives whose records were let go, and names the parents its own log still names', () => {
    const old = Simulation.create({ scenario: getScenario('two-civs'), seed: 7, config: { disasterRate: 0, dayLength: 200 } });
    old.run(1500);
    const child = old.state.agents.find((a) => a.alive && a.history[0]?.text.startsWith('Born to') && a.parents.every((p) => old.state.lineage.some((l) => l.id === p)))!;
    const [mother, father] = child.parents.map((p) => old.state.lineage.find((l) => l.id === p)!);
    expect(creatureStory(old, child.id)!.entries[0].text).toBe(`Born to ${mother.name} and ${father.name}.`);
    old.state.lineage = old.state.lineage.filter((l) => l !== mother && l !== father);
    const world = loadSim(serializeSim(old));
    const st = creatureStory(world, child.id)!;
    expect(st.entries[0].text).toBe(`Born to ${mother.name} and ${father.name}.`);
    expect(st.entries[0].parts.every((p) => !p.who)).toBe(true); // nothing to open
    world.getAgent(child.id)!.history.shift();
    const later = creatureStory(world, child.id)!;
    expect(later.entries[0].text).toBe('Born to parents no longer on record.');
    expect(later.parents).toEqual([]);
    const some = { ...st, alive: false, childCount: 5, children: st.children.slice(0, 0), descendants: { living: 0, total: 3, ids: [], whole: false } };
    expect(lifeLead(some)).toContain('It had 5 children. None of its descendants still on record is alive.');
    expect(lifeLead({ ...some, descendants: { ...some.descendants, living: 2 } })).toContain('At least 2 of its descendants are alive.');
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
