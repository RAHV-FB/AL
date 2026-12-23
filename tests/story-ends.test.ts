/**
 * The log tells how things ended, and every sentence is true: a disaster is not "over" while another of its kind
 * goes on in the same place, each death is counted once, a plague's end is told when nobody is ill any more, and a
 * disaster the user started is answered with what came of it.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { applyIntervention } from '../src/sim/interventions';
import { infect } from '../src/sim/disease';
import { DISASTER_TUNING, startDisaster } from '../src/sim/disasters';
import { deserializeState, serializeSim } from '../src/sim/persistence';
import { findPassableNear } from '../src/sim/world';
import type { DisasterKind, ScenarioDef } from '../src/sim/types';

const SCENARIO: ScenarioDef = { id: 'ends', name: 'Ends', tagline: '', description: '', lookFor: [], config: { disasterRate: 0, reproductionRate: 0 }, world: {}, populations: [], scheduled: [] };

/** A quiet world with n creatures in the middle of the map (all inside 40 units of the point), and no births. */
function world(n = 20, seed = 3): { sim: Simulation; x: number; y: number } {
  const sim = Simulation.create({ scenario: SCENARIO, seed });
  const p = findPassableNear(sim, sim.worldW / 2, sim.worldH / 2, 4000, true)!;
  if (n) applyIntervention(sim, { kind: 'spawn', x: p.x, y: p.y, count: n, radius: 30 });
  sim.flush();
  sim.step();
  return { sim, x: p.x, y: p.y };
}

const log = (sim: Simulation, re: RegExp): string[] => sim.state.events.filter((e) => re.test(e.message)).map((e) => e.message);
const user = (disaster: DisasterKind, x: number, y: number, radius: number, duration: number, intensity = 0.7) => ({ kind: 'disaster' as const, disaster, x, y, radius, intensity, duration });

describe('the end of a disaster', () => {
  it('is not "back to normal" while another of the kind goes on there', () => {
    const { sim, x, y } = world(0);
    startDisaster(sim, 'drought', x, y, 100, 0.7, 100);
    startDisaster(sim, 'drought', x, y, 120, 0.7, 300);
    sim.run(110);
    expect(log(sim, /is over/)).toEqual(['The drought in the center is over, but another one there goes on. No one starved in the area while it lasted.']);
    sim.run(200);
    expect(log(sim, /is over/)[1]).toBe('The drought in the center is over. Plant regrowth is back to normal. No one starved in the area while it lasted.');
  });

  it('two that end together do not each say that the other goes on', () => {
    const { sim, x, y } = world(0);
    for (let k = 0; k < 2; k++) startDisaster(sim, 'coldsnap', x, y, 100, 0.7, 50);
    sim.run(60);
    expect(log(sim, /goes on/)).toEqual([]);
    expect(log(sim, /The cold snap in the center is over\. Temperatures rise again\./)).toHaveLength(2);
  });

  it('of the whole world names the places where one still goes on', () => {
    const { sim } = world(0);
    startDisaster(sim, 'drought', 0, 0, 0, 0.5, 50);
    startDisaster(sim, 'drought', sim.worldW * 0.1, sim.worldH * 0.9, 100, 0.7, 200);
    sim.run(60);
    expect(log(sim, /^The drought is over/)).toEqual(['The drought is over, but another one goes on in the south-west. No one starved while it lasted.']);
  });

  it('another kind of disaster there leaves out only what it makes false', () => {
    const { sim, x, y } = world(0);
    startDisaster(sim, 'coldsnap', x, y, 100, 0.7, 50);
    startDisaster(sim, 'drought', x, y, 100, 0.7, 60);
    startDisaster(sim, 'blight', x, y, 100, 0.7, 200);
    sim.run(70);
    expect(log(sim, /^The cold snap/)[0]).toContain('is over. Temperatures rise again.');
    expect(log(sim, /^The drought/)[0]).toBe('The drought in the center is over. No one starved in the area while it lasted.');
  });

  it('counts each death once, for the strongest disaster there (ties: the latest)', () => {
    const { sim, x, y } = world(6);
    const weak = startDisaster(sim, 'coldsnap', x, y, 0, 0.5, 60);
    const strong = startDisaster(sim, 'drought', x, y, 300, 0.9, 90);
    const later = startDisaster(sim, 'blight', x, y, 300, 0.9, 80);
    const here = sim.state.agents.filter((a) => a.alive);
    sim.killAgent(here[0], 'starvation');
    sim.killAgent(here[1], 'starvation');
    sim.killAgent(here[2], 'old_age');
    expect([weak.deaths ?? 0, strong.deaths ?? 0, later.deaths]).toEqual([0, 0, 2]);
    expect([weak.shared, strong.shared, later.shared]).toEqual([{ n: 2, kind: 'blight' }, { n: 2, kind: 'blight' }, undefined]);
    // the numbers survive a save (the rest of this world is left alone: nothing starves in 100 ticks)
    const loaded = Simulation.fromState(deserializeState(serializeSim(sim)));
    for (const s of [sim, loaded]) {
      s.run(100);
      expect(log(s, /is over/)).toEqual([
        'The cold snap is over. Temperatures rise again. The 2 creatures that starved while it lasted are counted with the blight.',
        'The blight in the center is over. The soil can recover now. 2 creatures starved in the area while it lasted.',
        'The drought in the center is over. Plant regrowth is back to normal. The 2 creatures that starved in the area while it lasted are counted with the blight.',
      ]);
    }
  });

  it('a disaster dropped because there are too many gets its end entry, and the user\'s go first', () => {
    const { sim, y } = world(0);
    const theirs = startDisaster(sim, 'drought', 100, y, 40, 0.7, 500);
    for (let k = 0; k < DISASTER_TUNING.maxDisasters + 5; k++) sim.enqueue(user('drought', 200 + k * 15, y, 40, 500));
    sim.run(2);
    expect(theirs.active).toBe(true);
    expect(log(sim, /^You started a drought/)).toHaveLength(DISASTER_TUNING.maxDisasters + 5);
    expect(log(sim, /^Your drought .* is over/)).toHaveLength(6);
  });
});

describe('a disaster the user started is answered', () => {
  it('everyone got through it; or who starved and who moved away', () => {
    const { sim, x, y } = world(10);
    sim.enqueue(user('drought', x, y, 150, 40));
    sim.run(41);
    expect(log(sim, /^Your drought/)).toEqual(['Your drought in the center is over. Plant regrowth is back to normal. Everyone got through it.']);
    sim.enqueue(user('coldsnap', x, y, 150, 40));
    sim.step();
    const d = sim.state.disasters.at(-1)!;
    expect(d.there).toHaveLength(10);
    const [a, b, c] = sim.state.agents;
    sim.killAgent(a, 'starvation');
    sim.killAgent(sim.state.agents.at(-1)!, 'old_age');
    while (d.active) {
      b.x = c.x = Math.max(8, x - 400); // gone from the circle
      sim.step();
    }
    expect(log(sim, /^Your cold snap/)).toEqual(['Your cold snap in the center is over. Temperatures rise again. 1 creature starved there, and 2 of the 10 creatures there moved away.']);
  });

  it('nobody was there', () => {
    const { sim, x, y } = world(0);
    sim.enqueue(user('blight', x, y, 60, 30));
    sim.run(40);
    expect(log(sim, /^Your blight/)).toEqual(['Your blight in the center is over. The soil can recover now. No creature was there when it began, and no one starved.']);
  });

  it('abundance: how many are there now; the whole map: what became of the population', () => {
    const { sim, x, y } = world(10);
    sim.enqueue(user('bloom', x, y, 200, 30));
    sim.enqueue(user('drought', x, y, 0, 30));
    sim.run(40);
    expect(log(sim, /^Your abundance/)[0]).toMatch(/^Your abundance in the center is over\. \d+ creatures are there now; when it began there were 10\.$/);
    expect(log(sim, /^Your drought/)[0]).toMatch(/^Your drought is over\. Plant regrowth is back to normal\. No one starved while it lasted\. The population is 10, as when it began\.$/);
  });
});

describe('the end of a plague', () => {
  it('while someone is ill the end of the plague area says so, and the toll comes when nobody is', () => {
    const { sim, x, y } = world(40);
    startDisaster(sim, 'plague', x, y, 200, 0.9, 60);
    const first = sim.state.agents.filter((a) => a.infection > 0).length;
    expect(first).toBeGreaterThan(10);
    sim.run(61);
    const area = log(sim, /plague area/);
    expect(area).toHaveLength(1);
    const ill = Number(/^The plague area in the center is no longer contagious, but (\d+) creatures are still ill and can pass it on\.$/.exec(area[0])![1]);
    expect(ill).toBeGreaterThan(0);
    expect(log(sim, /is over/)).toEqual([]);
    for (let k = 0; k < 3000 && !log(sim, /is over/).length; k++) sim.step();
    const end = log(sim, /is over/);
    expect(end).toHaveLength(1);
    const m = /^The epidemic that broke out in the center is over\. There were (\d+) cases: (.*?)\./.exec(end[0])!;
    const dead = sim.state.lineage.filter((l) => l.deathCause === 'disease').length;
    expect(Number(m[1])).toBeGreaterThanOrEqual(first);
    if (dead > 0 && dead < Number(m[1])) expect(m[2]).toContain(`${dead} died`);
    // the outbreak entry gave the number of sick: "Epidemic spreading" with the same number would say it twice
    expect(log(sim, /^Epidemic spreading/).every((t) => Number(/\d+/.exec(t)![0]) >= 2 * first)).toBe(true);
  });

  it('a small plague of the user\'s gets its answer too, and one that nobody caught', () => {
    const { sim, x, y } = world(1);
    sim.enqueue(user('plague', x, y, 100, 10, 0.05));
    sim.step();
    expect(sim.state.agents[0].infection).toBeGreaterThan(0);
    for (let k = 0; k < 1500 && !log(sim, /is over/).length; k++) sim.step();
    expect(log(sim, /is over/)[0]).toMatch(/^Your plague in the center is over\. One creature caught it and (recovered|died of it)\.$/);
    sim.enqueue({ kind: 'remove', x, y, radius: 5000 });
    sim.enqueue(user('plague', x, y, 100, 10));
    sim.run(20);
    expect(log(sim, /is over/)[1]).toBe('Your plague in the center is over. No one caught it.');
  });

  it('is counted the same after a save, and an older save keeps the old summary', () => {
    const { sim, x, y } = world(30);
    sim.config.reproductionRate = 0.2; // the least there is: a save repairs the 0 of this file, and the runs would differ
    startDisaster(sim, 'plague', x, y, 200, 0.9, 60);
    sim.run(100);
    const loaded = Simulation.fromState(deserializeState(serializeSim(sim)));
    const old = deserializeState(serializeSim(sim));
    const e = old.epidemic!;
    old.epidemic = { fresh: e.fresh, active: e.active, pandemic: e.pandemic, deaths: e.deaths, peak: e.peak };
    const older = Simulation.fromState(deserializeState(serializeSim(Simulation.fromState(old))));
    // loading keeps settings within what the sliders allow, and this world's "no births" is outside it
    for (const s of [loaded, older]) s.config.reproductionRate = sim.config.reproductionRate;
    expect(loaded.hash()).toBe(sim.hash());
    for (const s of [sim, loaded, older]) s.run(1500);
    const text = (s: Simulation) => s.state.events.filter((ev) => ev.category === 'disease').map((ev) => ev.message);
    expect(text(loaded)).toEqual(text(sim));
    expect(text(older).at(-1)).toMatch(/^The epidemic is over\. (No one|\d+) died; at its peak \d+ were infected\.$/);
    expect(text(older).filter((t) => t.startsWith('Epidemic spreading'))).toEqual([]);
  });

  it('an infection without an outbreak (a creature carried it in) is summed up as well', () => {
    const { sim } = world(12);
    for (const a of sim.state.agents) infect(sim, a, 0.05);
    for (let k = 0; k < 1500 && !log(sim, /is over/).length; k++) sim.step();
    expect(log(sim, /is over/)[0]).toMatch(/^The epidemic is over\. There were 12 cases: /);
  });
});

describe('the new bookkeeping in a save', () => {
  it('damaged values are dropped, the disaster itself is kept', () => {
    const { sim, x, y } = world(5);
    startDisaster(sim, 'drought', x, y, 100, 0.7, 500, 'user');
    const text = serializeSim(sim)
      .replace(/"there":\[[^\]]*\]/, '"there":[1,"x"]')
      .replace('"origin":"user"', '"origin":"nobody"');
    const st = deserializeState(text);
    expect(st.disasters).toHaveLength(1);
    expect(st.disasters[0].there).toBeUndefined();
    expect(st.disasters[0].origin).toBeUndefined();
  });
});
