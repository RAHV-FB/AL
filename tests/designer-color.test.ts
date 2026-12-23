/** Add creatures: the dot beside "Tribe" has the color the simulation will really give the group (designer.ts), and what its members say about the founding. */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { applyIntervention } from '../src/sim/interventions';
import { NONE, TERRAIN } from '../src/sim/types';
import { fittingTribe, freeName, groupColor } from '../src/ui/designer';
import { setMyTribe } from '../src/ui/mytribe';
import { creatureStory } from '../src/ui/story';
import { EMPTY } from './crowded-world';

const make = (config = {}): Simulation => {
  const sim = Simulation.create({ scenario: EMPTY, seed: 1, config: { worldWidth: 60, worldHeight: 60, disasterRate: 0, ...config } });
  sim.state.world.terrain.fill(TERRAIN.Grass);
  return sim;
};

describe('the color of a new group', () => {
  const place = (sim: Simulation, tribe: 'new' | 'none' | number, hue: number, x = 200): void =>
    applyIntervention(sim, { kind: 'spawn', x, y: 200, count: 2, radius: 20, template: { hue, spread: 0 }, tribe });

  it('is that of the tribe it founds, also when the wish is taken by a living tribe', () => {
    const sim = make();
    let known = 0;
    for (let i = 0; i < 14; i++) {
      const wish = (i * 0.13) % 1; // several wishes fall on colors that are in use by then
      const seen = groupColor(sim, 'new', wish);
      place(sim, 'new', wish, 60 + i * 30);
      const t = sim.state.tribes.at(-1)!;
      if (seen) {
        known++;
        expect(seen, `tribe ${i + 1}`).toEqual({ tribe: true, hue: t.hue });
      }
    }
    expect(known).toBe(12); // from then on the color depends on the place, and nothing is promised
    expect(groupColor(sim, 'new', 0.5)).toBeNull();
  });

  it('goes with the tribe that fits: the user\'s own, else the one inside the circle, else a new one', () => {
    const sim = make();
    place(sim, 'new', 0.6, 100);
    place(sim, 'new', 0.2, 300);
    const [a, b] = sim.state.tribes;
    expect(fittingTribe(sim, 300, 200, 40)).toBe(b.id);
    expect(fittingTribe(sim, 200, 60, 40)).toBe('new'); // nobody inside
    expect(groupColor(sim, 'fit', 0.5)).toBeNull(); // the place decides
    setMyTribe(sim, a.id);
    expect(fittingTribe(sim, 300, 200, 40)).toBe(a.id);
    expect(groupColor(sim, 'fit', 0.5)).toEqual({ tribe: true, hue: a.hue });
    a.extinctTick = sim.tick;
    expect(fittingTribe(sim, 300, 200, 40)).toBe(b.id);
  });

  it('is that of the tribe it joins, or its own without one', () => {
    const sim = make();
    place(sim, 'new', 0.6);
    const t = sim.state.tribes[0];
    expect(groupColor(sim, t.id, 0.1)).toEqual({ tribe: true, hue: t.hue });
    expect(groupColor(sim, 'none', 0.25)).toEqual({ tribe: false, hue: 90 });
    const off = make({ tribesEnabled: false });
    expect(groupColor(off, 'new', 0.25)).toEqual({ tribe: false, hue: 90 });
    place(off, 'new', 0.25);
    expect(off.state.agents.at(-1)!.tribeId).toBe(NONE);
  });
});

describe('the story of a group that founds a tribe', () => {
  it('has one founder, the one the tribe remembers; the others helped, and nobody claims to have been here before', () => {
    const sim = make();
    sim.state.tick = 3 * sim.config.dayLength;
    applyIntervention(sim, { kind: 'spawn', x: 200, y: 200, count: 4, radius: 20, tribe: 'new', tribeName: 'Testers' });
    const founder = sim.getAgent(sim.state.tribes[0].founderId)!;
    expect(sim.state.agents).toHaveLength(4);
    for (const a of sim.state.agents) {
      const [came, ...rest] = creatureStory(sim, a.id)!.entries.map((e) => `${e.day}: ${e.text}`);
      expect(came).toMatch(/^4: Came into this world, /);
      expect(rest).toEqual([a === founder ? '4: Founded the Testers.' : `4: Helped ${founder.name} found the Testers.`]);
    }
  });
});

it('a typed tribe name that is taken gets a number, so that two groups in a row are not two tribes of one name', () => {
  expect(freeName('Redfolk', ['Ash'])).toBe('Redfolk');
  expect(freeName('Redfolk', ['Ash', 'Redfolk'])).toBe('Redfolk 2');
  expect(freeName('Redfolk', ['Redfolk', 'Redfolk 2'])).toBe('Redfolk 3');
});
