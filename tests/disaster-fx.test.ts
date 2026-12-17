import { describe, expect, it } from 'vitest';
import { DisasterFx, disasterText } from '../src/render/effects';
import type { Simulation } from '../src/sim/simulation';
import type { Disaster } from '../src/sim/types';

describe('disaster marks', () => {
  const fakeSim = (disasters: Disaster[], tick: number) => ({ state: { tick, disasters } }) as unknown as Simulation;
  const drought = (over: boolean): Disaster => ({ id: 3, kind: 'drought', x: 100, y: 100, radius: 80, startTick: 0, duration: 300, intensity: 0.8, active: !over });

  it('fades a finished disaster out once and never draws it again while the simulation keeps it', () => {
    const fx = new DisasterFx();
    const list = [drought(false)];
    const sim = fakeSim(list, 100);
    fx.sync(sim, 0);
    expect(fx.trackedCount).toBe(1);
    list[0] = drought(true);
    (sim.state as { tick: number }).tick = 301;
    fx.sync(sim, 1000); // ended: fades
    expect(fx.trackedCount).toBe(1);
    // paused: the same list for a long time
    for (let t = 1250; t < 30000; t += 250) {
      fx.sync(sim, t);
      if (t > 1000 + 6000) expect(fx.trackedCount).toBe(0);
    }
  });

  it('does not show a disaster that was already over when first seen (a loaded save)', () => {
    const fx = new DisasterFx();
    fx.sync(fakeSim([drought(true)], 350), 0);
    expect(fx.trackedCount).toBe(0);
  });

  it('labels a disaster with its toll', () => {
    const d = drought(false);
    expect(disasterText(d, false)).toBe('Drought');
    d.deaths = 12;
    expect(disasterText(d, false)).toBe('Drought: 12 starved');
    expect(disasterText(d, true)).toBe('Drought over: 12 starved');
    expect(disasterText({ ...d, kind: 'meteor', killed: 45, deaths: 45 }, true)).toBe('Meteor strike: 45 killed');
    expect(disasterText({ ...d, radius: 0, kind: 'coldsnap', deaths: 0 }, true, true)).toBe('Cold snap is over');
  });
});

describe('disaster tolls in the simulation', () => {
  const SCENARIO = { id: 'toll-test', name: 'Toll test', tagline: '', description: '', lookFor: [], config: {}, world: {}, populations: [], scheduled: [] };

  it('records meteor casualties and counts deaths of the right cause inside an area', async () => {
    const { Simulation } = await import('../src/sim/simulation');
    const { createAgent } = await import('../src/sim/lifecycle');
    const { randomGenes } = await import('../src/sim/genetics');
    const { startDisaster } = await import('../src/sim/disasters');
    const sim = Simulation.create({ scenario: SCENARIO as never, seed: 3, config: { disasterRate: 0 } });
    const add = (x: number, y: number) => {
      const a = createAgent(sim, { x, y, genes: randomGenes(sim.rng) });
      sim.addAgent(a);
      return a;
    };
    for (let i = 0; i < 6; i++) add(800 + i, 500);
    const m = startDisaster(sim, 'meteor', 800, 500, 100, 1, 1);
    expect(m.killed).toBe(6);
    expect(m.deaths).toBe(6);
    expect(m.injured).toBe(0);
    const d = startDisaster(sim, 'drought', 300, 300, 100, 1, 500);
    const inside = add(310, 300);
    const outside = add(700, 700);
    sim.killAgent(inside, 'starvation');
    sim.killAgent(outside, 'starvation');
    sim.killAgent(add(305, 300), 'old_age'); // not a drought death
    expect(d.deaths).toBe(1);
  });
});
