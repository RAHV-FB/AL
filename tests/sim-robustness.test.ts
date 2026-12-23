/**
 * Low-severity robustness fixes: scheduled-event repeats, the living-tribe cap, Int32 territory
 * owners (tribe ids past 32,767) and random disasters never centred on a dead agent.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { applyIntervention } from '../src/sim/interventions';
import { updateDisasters } from '../src/sim/disasters';
import { findPassableNear } from '../src/sim/world';
import { LIMITS } from '../src/sim/constants';
import { deserializeState, serializeSim } from '../src/sim/persistence';
import { getScenario } from '../src/sim/presets';
import type { ScenarioDef } from '../src/sim/types';

const BLANK: ScenarioDef = {
  id: 'robust-test',
  name: 'Robustness test',
  tagline: '',
  description: '',
  lookFor: [],
  config: { disasterRate: 0 },
  world: {},
  populations: [],
  scheduled: [],
};

function land(sim: Simulation, fx = 0.5, fy = 0.5): { x: number; y: number } {
  const p = findPassableNear(sim, sim.worldW * fx, sim.worldH * fy, 4000, true);
  if (!p) throw new Error('no land');
  return p;
}

describe('scheduled event repeat', () => {
  const note = (repeat: number | undefined) => ({ tick: 5, repeat, intervention: { kind: 'addFood' as const, x: 100, y: 100, radius: 20, amount: 1 } });

  it('keeps whole positive repeats and drops the rest, as loading a save does', () => {
    const scenario: ScenarioDef = { ...BLANK, scheduled: [note(10), note(2.5), note(-10), note(0), note(Number.NaN), note(undefined)] };
    const sim = Simulation.create({ scenario });
    expect(sim.state.scheduled.map((e) => e.repeat)).toEqual([10, undefined, undefined, undefined, undefined, undefined]);
    // a fresh run and the same run loaded from a save schedule the same thing
    const loaded = deserializeState(serializeSim(sim));
    expect(loaded.scheduled).toEqual(sim.state.scheduled);
  });

  it('a whole repeat keeps firing; a fractional one no longer leaves a never-firing event behind', () => {
    const scenario: ScenarioDef = { ...BLANK, scheduled: [note(7), { ...note(2.5), tick: 6 }] };
    const sim = Simulation.create({ scenario });
    sim.run(30);
    expect(sim.state.scheduled.map((e) => e.tick)).toEqual([33]);
  });
});

describe('living tribe cap', () => {
  it(`a 'new' tribe spawn past ${LIMITS.tribesKept} living tribes joins the nearest one and says so`, () => {
    const sim = Simulation.create({ scenario: BLANK, config: { maxAgents: 2000 } });
    for (let k = 0; k < LIMITS.tribesKept + 3; k++) {
      const p = land(sim, 0.1 + 0.8 * ((k % 9) / 8), 0.15 + 0.7 * (Math.floor(k / 9) / 8));
      applyIntervention(sim, { kind: 'spawn', x: p.x, y: p.y, count: 2, radius: 20, tribe: 'new' });
      expect(sim.state.tribes.length).toBeLessThanOrEqual(LIMITS.tribesKept);
    }
    const living = sim.state.tribes.filter((t) => t.extinctTick === -1);
    expect(living.length).toBe(LIMITS.tribesKept);
    expect(sim.canFoundTribe()).toBe(false);
    const msg = sim.state.events[sim.state.events.length - 1].message;
    expect(msg).toMatch(/no new tribe/);
    expect(msg).toContain(String(LIMITS.tribesKept));
    // nobody was left without a tribe
    expect(sim.state.agents.every((a) => a.tribeId !== -1)).toBe(true);
  });

  it('a new tribe takes the place of the one that has been gone longest, not of the oldest', () => {
    const sim = Simulation.create({ scenario: BLANK });
    const p = land(sim);
    const tribes = Array.from({ length: LIMITS.tribesKept }, () => sim.createTribe(null, p.x, p.y));
    tribes[0].extinctTick = 900; // the first people of the world have just died out
    tribes[7].extinctTick = 300;
    tribes[9].extinctTick = 600;
    const next = sim.createTribe(null, p.x, p.y);
    expect(sim.state.tribes.length).toBe(LIMITS.tribesKept);
    expect(sim.getTribe(tribes[7].id)).toBeUndefined();
    for (const t of [tribes[0], tribes[9], next]) expect(sim.getTribe(t.id)).toBe(t);
  });
});

describe('territory owners', () => {
  it('are Int32, so tribes with ids past 32,767 still hold land', () => {
    const sim = Simulation.create({ scenario: BLANK });
    expect(sim.state.world.territory).toBeInstanceOf(Int32Array);
    sim.state.nextTribeId = 40_000;
    const p = land(sim);
    applyIntervention(sim, { kind: 'spawn', x: p.x, y: p.y, count: 12, radius: 30, tribe: 'new' });
    const t = sim.state.tribes.find((tr) => tr.extinctTick === -1)!;
    expect(t.id).toBeGreaterThan(32_767);
    sim.run(200);
    const owned = sim.state.world.territory.filter((o) => o === t.id).length;
    expect(owned).toBeGreaterThan(0);
  });

  it('older saves with Int16 territory still load, widened to Int32 with the same owners and hash', () => {
    const sim = Simulation.create({ scenario: getScenario('eden')! });
    sim.run(200);
    const file = JSON.parse(serializeSim(sim));
    const wide = sim.state.world.territory;
    const narrow = Int16Array.from(wide);
    const bytes = new Uint8Array(narrow.buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    file.state.world.territory = { $typed: 'Int16Array', b64: btoa(bin) };
    const warnings: string[] = [];
    const state = deserializeState(JSON.stringify(file), { warnings });
    expect(warnings).toEqual([]);
    expect(state.world.territory).toBeInstanceOf(Int32Array);
    expect(Array.from(state.world.territory)).toEqual(Array.from(wide));
    expect(Simulation.fromState(state).hash()).toBe(sim.hash());
  });
});

describe('random disasters', () => {
  it('never centre on an agent that already died this tick', () => {
    const sim = Simulation.create({ scenario: BLANK, config: { disasterRate: 1e9 } });
    const p = land(sim, 0.2, 0.2);
    applyIntervention(sim, { kind: 'spawn', x: p.x, y: p.y, count: 30, radius: 10, tribe: 'none' });
    // killed this tick, not flushed yet: still listed, but dead
    for (const a of sim.state.agents) a.alive = false;
    let near = 0;
    for (let k = 0; k < 60; k++) {
      sim.state.disasters = [];
      updateDisasters(sim);
      for (const d of sim.state.disasters) if (Math.hypot(d.x - p.x, d.y - p.y) < Math.max(20, d.radius) * 0.4 + 12) near++;
    }
    // a uniform land pick can still land nearby by chance; aiming at the dead put about half of them there
    expect(near).toBeLessThanOrEqual(3);
  });
});
