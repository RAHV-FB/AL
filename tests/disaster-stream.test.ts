// Random disasters have their own random stream (Simulation.disasterRng, derived from the seed), so a
// controlled experiment can change one thing: an intervention must not reshuffle the random-disaster
// schedule of a seed. The stream is saved, and saves from before it existed still load deterministically.
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { getScenario } from '../src/sim/presets';
import { deserializeState, serializeSim } from '../src/sim/persistence';
import { DISASTER_RNG_SALT, Rng } from '../src/sim/rng';
import type { Intervention } from '../src/sim/types';

interface Started {
  tick: number;
  kind: string;
  radius: number;
  intensity: number;
  duration: number;
}

/** Run to `until`, applying `iv` at `ivTick`; returns the disasters that started on their own. */
function runRecording(seed: number, until: number, iv?: { tick: number; intervention: Intervention }): { random: Started[]; sim: Simulation } {
  const sc = getScenario('fittest');
  const sim = Simulation.create({ scenario: sc, seed });
  const known = new Set<number>((sc.scheduled ?? []).map((e) => Math.round(e.tick)));
  if (iv) known.add(iv.tick);
  const seen = new Set<number>(sim.state.disasters.map((d) => d.id));
  const random: Started[] = [];
  while (sim.tick < until) {
    if (iv && sim.tick === iv.tick) sim.enqueue(iv.intervention);
    sim.step();
    for (const d of sim.state.disasters) {
      if (seen.has(d.id)) continue;
      seen.add(d.id);
      if (known.has(d.startTick)) continue; // scripted, or the intervention itself
      random.push({ tick: d.startTick, kind: d.kind, radius: d.radius, intensity: d.intensity, duration: d.duration });
    }
  }
  return { random, sim };
}

describe('random-disaster stream', () => {
  it('an intervention does not change the random-disaster schedule of a seed (fittest, seed 42, drought on day 3)', () => {
    const DAY = 600;
    const until = 8 * DAY;
    const control = runRecording(42, until);
    const drought = runRecording(42, until, {
      tick: Math.round(2.5 * DAY),
      intervention: { kind: 'disaster', disaster: 'drought', x: 800, y: 500, radius: 0, intensity: 0.7, duration: 2 * DAY },
    });
    // the intervention really changed the run ...
    expect(drought.sim.hash()).not.toBe(control.sim.hash());
    const aliveC = control.sim.state.agents.filter((a) => a.alive).length;
    const aliveD = drought.sim.state.agents.filter((a) => a.alive).length;
    expect(aliveD).not.toBe(aliveC);
    // ... and random disasters happened in it, also after the intervention ...
    expect(control.random.length).toBeGreaterThan(0);
    expect(control.random.some((d) => d.tick > 2.5 * DAY)).toBe(true);
    // ... yet their timing, kind, size, strength and length are identical
    expect(drought.random).toEqual(control.random);
  });

  it('is derived from the seed alone and saved with the world', () => {
    const sim = Simulation.create({ scenario: getScenario('fittest'), seed: 42, config: { disasterRate: 3 } });
    const fresh = new Rng(42, DISASTER_RNG_SALT).getState();
    expect(sim.disasterRng.getState()).toEqual(fresh);
    sim.run(300);
    const st = deserializeState(serializeSim(sim));
    expect(st.disasterRngState).toEqual(sim.disasterRng.getState());
    expect(st.disasterRngState).not.toEqual(fresh); // the stream advanced
  });

  it('save and load round-trip stays exact with frequent random disasters', () => {
    const sim = Simulation.create({ scenario: getScenario('fittest'), seed: 9, config: { disasterRate: 3 } });
    sim.run(450);
    const copy = Simulation.fromState(deserializeState(serializeSim(sim)));
    expect(copy.hash()).toBe(sim.hash());
    sim.run(900);
    copy.run(900);
    expect(copy.hash()).toBe(sim.hash());
    expect(sim.state.stats.samples.length).toBeGreaterThan(0);
  });

  it('a save made before the stream existed loads without warnings and runs deterministically', () => {
    const sim = Simulation.create({ scenario: getScenario('fittest'), seed: 3, config: { disasterRate: 3 } });
    sim.run(200);
    const file = JSON.parse(serializeSim(sim));
    delete file.state.disasterRngState;
    const old = JSON.stringify(file);
    const warnings: string[] = [];
    const a = Simulation.fromState(deserializeState(old, { warnings }));
    const b = Simulation.fromState(deserializeState(old));
    expect(warnings).toEqual([]);
    expect(a.disasterRng.getState()).toEqual(new Rng((3 ^ 200) >>> 0, DISASTER_RNG_SALT).getState());
    a.run(600);
    b.run(600);
    expect(a.hash()).toBe(b.hash());
  });

  it('a corrupt stream state is repaired with a warning', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 1 });
    const file = JSON.parse(serializeSim(sim));
    file.state.disasterRngState = [1, 2];
    const warnings: string[] = [];
    const st = deserializeState(JSON.stringify(file), { warnings });
    expect(st.disasterRngState).toHaveLength(4);
    expect(warnings.some((w) => /random disasters was damaged/.test(w))).toBe(true);
  });
});
