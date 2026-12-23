/**
 * What the app repeats with "Replay my interventions" (src/ui/replay.ts), and the one notice about a world that was
 * just opened (src/ui/loadnote.ts).
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { findScenario } from '../src/sim/presets';
import { SAVE_VERSION } from '../src/sim/constants';
import { deserializeState, loadSim, serializeSim, type LoadOptions } from '../src/sim/persistence';
import type { Intervention, InterventionRecord } from '../src/sim/types';
import { countActions, highestStroke, olderRules, replayKey, replayLog, touched } from '../src/ui/replay';
import { openedWords, repairWords } from '../src/ui/loadnote';
import { Painter } from '../src/ui/tools';

const eden = findScenario('eden')!;
const food = (x: number, stroke?: number): Intervention => ({ kind: 'addFood', x, y: 420, radius: 40, amount: 4, ...(stroke ? { stroke } : {}) });
const at = (sim: Simulation, tick: number, iv: Intervention): void => {
  while (sim.tick < tick) sim.step();
  sim.enqueue(iv);
  sim.step();
};
const upTo = (sim: Simulation, tick: number): Simulation => {
  while (sim.tick < tick) sim.step();
  return sim;
};

describe('replay', () => {
  it('in the middle of a replay, what has still to happen again and what was added since are both repeated', () => {
    const run = Simulation.create({ scenario: eden, seed: 5 });
    at(run, 5, food(400));
    at(run, 40, food(500));
    at(run, 80, { kind: 'setConfig', patch: { foodRegen: 0.4 } });

    const second = Simulation.create({ scenario: eden, seed: 5, replay: replayLog(run.state) });
    upTo(second, 20);
    expect(second.state.interventionLog).toHaveLength(1);
    expect(countActions(replayLog(second.state))).toBe(3); // the label does not drop to 1 while the replay goes on
    at(second, 25, food(300));
    second.enqueue(food(700)); // waits for the next tick, as while paused
    const log = replayLog(second.state);
    expect(log.map((r) => r.tick)).toEqual([5, 25, 26, 40, 80]);

    const third = Simulation.create({ scenario: eden, seed: 5, replay: log });
    expect(upTo(third, 120).hash()).toBe(upTo(second, 120).hash());
    expect(third.state.interventionLog.map((r) => r.tick)).toEqual([5, 25, 26, 40, 80]);
  });

  it('also after the replay went through a save file', () => {
    const run = Simulation.create({ scenario: eden, seed: 6 });
    at(run, 10, food(400));
    at(run, 50, food(500));
    const again = Simulation.create({ scenario: eden, seed: 6, replay: replayLog(run.state) });
    upTo(again, 20);
    const loaded = loadSim(serializeSim(again));
    expect(replayLog(loaded.state)).toEqual(replayLog(run.state));
    expect(replayKey(loaded.state)).toBe(replayKey(again.state));
  });

  it('counts a brush stroke and the drag of a slider as one thing the user did', () => {
    const set = (tick: number, patch: Record<string, number>): InterventionRecord => ({ tick, intervention: { kind: 'setConfig', patch } });
    const log: InterventionRecord[] = [
      ...[1, 2, 3].map((tick) => ({ tick, intervention: food(400 + tick, 77) })),
      ...[4, 5].map((tick) => ({ tick, intervention: food(400 + tick, 78) })),
      { tick: 6, intervention: food(9) }, // without a stroke: one tap
      { tick: 7, intervention: food(9) },
      ...[10, 14, 19, 25].map((tick) => set(tick, { foodRegen: tick / 100 })),
      set(26, { mutationRate: 0.1 }),
      set(900, { mutationRate: 0.2 }), // much later: another change
      { tick: 901, intervention: { kind: 'disaster', disaster: 'meteor', x: 1, y: 1, radius: 20, intensity: 1, duration: 1 } },
    ];
    expect(countActions(log)).toBe(2 + 2 + 1 + 2 + 1);
    expect(countActions([])).toBe(0);
  });

  it('knows whether a world was touched, and by which strokes', () => {
    const sim = Simulation.create({ scenario: eden, seed: 7 });
    expect(touched(sim.state)).toBe(false);
    expect(highestStroke(sim.state)).toBe(0);
    sim.enqueue(food(400, 1_900_000_000));
    expect(touched(sim.state)).toBe(true); // waiting while paused
    expect(highestStroke(sim.state)).toBe(1_900_000_000);
    sim.step();
    expect(touched(sim.state)).toBe(true);
    // a stroke painted after such a world was loaded must not continue the old one
    const strokes: number[] = [];
    const painter = new Painter((_x, _y, stroke) => strokes.push(stroke), 5);
    painter.startAfter(highestStroke(sim.state));
    painter.begin(1, 1, 0);
    painter.end();
    painter.startAfter(3);
    painter.begin(1, 1, 0);
    expect(strokes).toEqual([1_900_000_001, 1_900_000_002]);
    expect(touched(Simulation.create({ scenario: eden, seed: 7, replay: [{ tick: 9, intervention: food(1) }] }).state)).toBe(true);
  });
});

describe('the notice about a world that was opened', () => {
  const sim = Simulation.create({ scenario: eden, seed: 8 });
  sim.run(40);
  type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const open = (change: (file: Json) => void) => {
    const file = JSON.parse(serializeSim(sim)) as Json;
    change(file);
    const read: LoadOptions = { warnings: [] };
    const state = deserializeState(JSON.stringify(file), read);
    return { state, words: openedWords(read.warnings!, read.version) };
  };

  it('says nothing more when all is as it was', () => {
    const { state, words } = open(() => {});
    expect(words).toBe('');
    expect(state.startVersion).toBeUndefined();
    expect(olderRules(state)).toBe(false);
  });

  it('names the damaged parts in plain words', () => {
    const { words } = open(({ state: s }) => {
      s.agents[0].food = 'lots';
      s.agents[1].health = null;
      s.stats.samples[0].population = 'x';
      s.config.foodRegen = 99;
      s.stats.chronicle = { doubled: -1e9 };
      s.agents.push({ id: 'zzz' });
    });
    expect(words).toBe('Some of it was damaged and has been repaired: creatures, the settings and the charts. Removed 1 creature with an unusable number, genes or position.');
    expect(words).not.toMatch(/agent|stats|config|invalid value/);
  });

  it('stays short however much is wrong', () => {
    expect(repairWords(['A.', 'B.', 'C.', 'D.'])).toBe('Some of it was damaged and has been repaired. A. B. 2 more repairs were needed.');
    expect(repairWords(['x.y: repaired 3 invalid values'])).toBe('Some of it was damaged and has been repaired: other details.');
  });

  it('says when an older version made it, and a replay then tells that the rules have changed', () => {
    const { state, words } = open((f) => {
      f.version = SAVE_VERSION - 1;
    });
    expect(words).toMatch(/^It was made with an older version of the app/);
    expect(state.startVersion).toBe(SAVE_VERSION - 1);
    expect(olderRules(state)).toBe(true);
    // that stays known when the world is saved by this version and opened again
    const again = deserializeState(serializeSim(Simulation.fromState(state)));
    expect(again.version).toBe(SAVE_VERSION);
    expect(olderRules(again)).toBe(true);
  });
});
