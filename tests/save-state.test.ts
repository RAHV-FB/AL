/**
 * Saving, loading and going on changes nothing: the WHOLE state is compared, not only its hash (which leaves out
 * the counts behind the event log, life stories, tribe books and more). Every way back into a world is tried: a save
 * file, a restore point in memory (undo, the comparison run) and the copy the browser keeps.
 */
import { describe, expect, it } from 'vitest';
import { SCENARIOS } from '../src/sim/presets';
import { deserializeState, loadSim, serializeSim, simFromClone } from '../src/sim/persistence';
import type { Simulation } from '../src/sim/simulation';
import { copyState } from '../src/ui/history';
import { setFavorite } from '../src/ui/favorites';
import { goalIn, startGoal } from '../src/ui/goals';
import { setMyTribe } from '../src/ui/mytribe';
import { replayLog } from '../src/ui/replay';
import { busy, smallScenario, smallWorld, stateDiff } from './small-world';

/** The state as of now: state.rngState is only refreshed at the end of a tick. */
const now = (sim: Simulation) => ({ ...sim.state, rngState: sim.rng.getState(), disasterRngState: sim.disasterRng.getState() });

describe('nothing is lost or changed by saving, loading and going on', () => {
  for (const sc of SCENARIOS) {
    it(`${sc.name}: a save file, a restore point and the browser's own copy`, () => {
      const a = smallWorld(sc.id, 5, 150);
      busy(a);
      a.run(150);
      setFavorite(a, a.state.agents[2].id, true);
      setFavorite(a, a.state.lineage[0].id, true);
      // what the user has chosen in this run: a goal (still open, or lost) and a tribe of their own
      const goal = goalIn(sc.id);
      startGoal(a, goal?.id);
      if (a.state.goal && a.state.goal.id.length % 2) a.state.goal.end = { won: false, tick: a.tick - 9, why: 'It ended "early", with 3 creatures.' };
      setMyTribe(a, a.state.tribes[a.state.tribes.length - 1].id);
      expect(Boolean(a.state.goal), 'a goal of this experiment').toBe(Boolean(goal));
      expect(a.state.myTribe).toBeDefined();
      expect(a.state.tribes.some((t) => t.books)).toBe(true);
      a.enqueue({ kind: 'addFood', x: 100, y: 100, radius: 30, amount: 5 }); // waits for the next tick
      a.state.pendingReplay = [{ tick: a.tick + 40, intervention: { kind: 'removeFood', x: 90, y: 90, radius: 30 } }];

      const text = serializeSim(a);
      const warnings: string[] = [];
      const ways: Record<string, Simulation> = {
        file: loadSim(text, { warnings }),
        'restore point': simFromClone(copyState(a), { warnings }),
        'kept in the browser': simFromClone(structuredClone(now(a)), { warnings }),
      };
      expect(warnings).toEqual([]);
      for (const [way, b] of Object.entries(ways)) expect(stateDiff(now(a), now(b)), way).toEqual([]);
      // not even the text of a second save differs
      expect(JSON.parse(serializeSim(ways.file)).state).toEqual(JSON.parse(text).state);

      a.run(150);
      for (const [way, b] of Object.entries(ways)) {
        b.run(150);
        expect(stateDiff(now(a), now(b)), `${way}, 150 ticks later`).toEqual([]);
        expect(b.hash()).toBe(a.hash());
      }
    });
  }

  it('a replay of a busy run ends in the same whole state', () => {
    const a = smallWorld('two-civs', 9, 100);
    busy(a);
    for (let k = 1; k <= 6; k++) {
      a.enqueue({ kind: 'setConfig', patch: { foodRegen: 1 + k / 10 } }); // a slider that is dragged
      a.run(5);
    }
    a.run(170);
    const b = smallWorld('two-civs', 9, a.tick, { replay: replayLog(a.state) });
    expect(stateDiff(now(a), now(b))).toEqual([]);
  });

  it('the comparison itself notices what a hash does not', () => {
    const a = smallWorld('eden', 1, 30);
    const b = deserializeState(serializeSim(a));
    b.stats.samples[0].geneMeans[3] += 1e-12;
    b.agents[1].history = [];
    b.world.food[7] = -0;
    expect(stateDiff(a.state, b).map((l) => l.split(':')[0])).toEqual(expect.arrayContaining(['state.stats.samples[0].geneMeans[3]']));
    expect(smallScenario('eden').config!.worldWidth).toBeLessThan(200);
  });
});

describe('a save in the middle of a brush stroke', () => {
  // the second half of the stroke lands in the same entry of the event log, with the same totals
  const stamps = {
    addFood: (k: number) => ({ kind: 'addFood', x: 180 + k * 10, y: 150, radius: 40, amount: 4, stroke: 9001 }) as const,
    removeFood: (k: number) => ({ kind: 'removeFood', x: 180 + k * 10, y: 150, radius: 40, stroke: 9001 }) as const,
    fertilize: (k: number) => ({ kind: 'fertilize', x: 180 + k * 10, y: 150, radius: 40, amount: 0.1, stroke: 9001 }) as const,
    paintTerrain: (k: number) => ({ kind: 'paintTerrain', x: 180 + k * 10, y: 150, radius: 30, terrain: 5, stroke: 9001 }) as const,
    remove: (k: number) => ({ kind: 'remove', x: 180 + k * 30, y: 150, radius: 60, stroke: 9001 }) as const,
    'the drag of a slider': (k: number) => ({ kind: 'setConfig', patch: { foodRegen: 1.1 + k / 10 } }) as const,
  };
  for (const [name, stamp] of Object.entries(stamps)) {
    it(name, () => {
      const a = smallWorld('eden', 3, 20);
      const paint = (sim: Simulation, from: number) => {
        for (let k = from; k < from + 4; k++) {
          sim.enqueue(stamp(k));
          sim.step();
        }
      };
      paint(a, 0);
      const ways = [loadSim(serializeSim(a)), simFromClone(copyState(a))];
      paint(a, 4);
      const said = a.state.events.filter((e) => e.category === 'intervention');
      expect(said).toHaveLength(1);
      for (const b of ways) {
        paint(b, 4);
        expect(stateDiff(now(a), now(b))).toEqual([]);
      }
    });
  }
});
