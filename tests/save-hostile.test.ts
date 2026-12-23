/**
 * Damaged and hostile saves that load must also RUN: some values do no harm until hours of the world later (a number
 * in the event log's bookkeeping once froze the app at the next sample). So every case runs for some hundred ticks,
 * in bounded time, and then goes through another save without a loss.
 */
import { describe, expect, it } from 'vitest';
import { MAX_ID, MAX_TICK, MAX_TRIBE_ID } from '../src/sim/constants';
import { loadSim, serializeSim } from '../src/sim/persistence';
import { busy, smallWorld, stateDiff } from './small-world';
import { cpuMs } from './timing';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const base = smallWorld('two-civs', 5, 200);
busy(base);
base.run(60);
const text = serializeSim(base);
const TICKS = 300;

/** Change a copy of the save, load it, let it run, save and load it again. */
function survive(change: (s: Json) => void, ticks = TICKS) {
  const file = JSON.parse(text) as { state: Json };
  change(file.state);
  const warnings: string[] = [];
  const sim = loadSim(JSON.stringify(file), { warnings });
  const t0 = cpuMs();
  for (let i = 0; i < ticks; i++) {
    sim.step();
    if (cpuMs() - t0 > 30_000) throw new Error(`${i} ticks took more than 30 s of computing`);
  }
  const ids = sim.state.events.map((e) => e.id);
  expect(new Set(ids).size, 'every entry of the event log has its own number').toBe(ids.length);
  expect([...ids].sort((a, b) => a - b), 'in order').toEqual(ids);
  for (const a of sim.state.agents) expect(Number.isFinite(a.x + a.y + a.health + a.food + a.energy)).toBe(true);
  for (const e of sim.state.stats.samples) expect(e.population).toBeGreaterThanOrEqual(0);
  const again: string[] = [];
  const next = loadSim(serializeSim(sim), { warnings: again });
  expect(again, 'what this app writes needs no repair').toEqual([]);
  expect(stateDiff(sim.state, next.state)).toEqual([]);
  return { sim, warnings };
}

describe('hostile values load, run and save again', () => {
  const damage: Record<string, [(s: Json) => void, RegExp]> = {
    'chronicle: a doubling far below 0': [(s) => (s.stats.chronicle.doubled = -1e9), /stats\.chronicle/],
    'chronicle: a doubling beyond all numbers': [(s) => (s.stats.chronicle.doubled = -1e308), /stats\.chronicle/],
    'chronicle: a doubling that is too high': [(s) => (s.stats.chronicle.doubled = 1e308), /stats\.chronicle/],
    'chronicle: a clock in the future': [(s) => (s.stats.chronicle.lastHalfTick = 1e11), /stats\.chronicle/],
    'chronicle: causes of death nobody knows': [(s) => (s.stats.chronicle.dayCauses = { starvation: 1e308, '<img src=x>': 5 }), /stats\.chronicle/],
    'chronicle: not a record at all': [(s) => (s.stats.chronicle = 'x'), /stats\.chronicle/],
    'chronicle: genes told that are no numbers': [(s) => Object.assign(s.stats.chronicle, { geneSteps: ['x', null, {}], geneSince: 1e300, sizeSaid: 'many' }), /stats\.chronicle/],
    'what the log has told: nothing of it is what it should be': [(s) => (s.told = { kids: 'x', kills: -5, blood: 7, age: 1e300, line: {}, met: 'y', high: { 1: ['a'], x: 3 }, starved: -1, famine: 3 }), /told/],
    'event numbers of 2^53': [(s) => (s.events[s.events.length - 1].id = 2 ** 53), /events \(numbers\)/],
    'event numbers of 1e300': [(s) => (s.events[s.events.length - 1].id = 1e300), /events \(numbers\)/],
    'disaster numbers of 2^53': [(s) => (s.disasters[0].id = 2 ** 53), /disasters \(numbers\)/],
    'disaster tolls that are text or below 0': [(s) => Object.assign(s.disasters[0], { killed: '<b>9</b>', injured: { a: 1 }, infected: -5, deaths: '99' }), /disasters\.killed/],
    'samples in the wrong order': [(s) => s.stats.samples.reverse(), /stats\.samples/],
    'samples from the future': [(s) => s.stats.samples.push({ ...s.stats.samples[0], tick: 1e9 }), /stats\.samples/],
    'samples with fewer than no creatures': [(s) => s.stats.samples.forEach((e: Json) => (e.population = -5)), /stats\.samples/],
    // (survive() also checks that the save after the run needs no repair again: what was cut must have room to grow)
    'counters beyond all numbers': [
      (s) => {
        Object.assign(s.stats.totals, { births: 1e300, deaths: 2 ** 53 });
        s.told.famine = { from: 0, starved: 1e300, tribes: 2 ** 60 };
        s.interventionLogDropped = 1e300;
        for (const a of s.agents) Object.assign(a.stats, { foodEaten: 1e300, distance: 1e15 });
      },
      /stats\.totals/,
    ],
    'an open brush stroke on tiles that do not exist': [(s) => (s.openStroke = { stroke: 77, kind: 'addFood', event: 1, sums: [1], tiles: [-1, 1e9] }), /openStroke/],
    'an unknown field that holds no plain data': [(s) => (s.note = { deep: [[[[[[['x']]]]]]] }), /state\.note/],
  };
  for (const [name, [change, noted]] of Object.entries(damage)) {
    it(name, () => {
      const { warnings } = survive(change);
      expect(warnings.some((w) => noted.test(w)), warnings.join(' | ')).toBe(true);
    });
  }

  it('new entries still reach the event log after its numbers were damaged', () => {
    const { sim } = survive((s) => (s.events[s.events.length - 1].id = 2 ** 53));
    const last = sim.state.events[sim.state.events.length - 1].id;
    sim.enqueue({ kind: 'disaster', disaster: 'meteor', x: 200, y: 150, radius: 40, intensity: 0.5, duration: 60 });
    sim.step();
    const said = sim.state.events.filter((e) => e.id > last).map((e) => e.message);
    expect(said.some((m) => /meteor/i.test(m)), said.join(' | ')).toBe(true);
    expect(sim.state.nextEventId).toBeLessThan(10_000);
  });
});

describe('a file that cannot be loaded is refused in a short sentence, whatever it holds', () => {
  const long = 'x'.repeat(50_000);
  const damage: Record<string, (s: Json) => void> = {
    'a map width that is a long text': (s) => (s.world.width = long),
    'a map width that is a record with a toString of its own': (s) => (s.world.width = { toString: 1 }),
    'a tile size that is a long list': (s) => (s.world.tileSize = new Array(20_000).fill(7)),
    'a map layer of a kind nobody knows': (s) => (s.world.food = { $typed: long, b64: 'AAAA' }),
    'a layer nobody knows, with a long name': (s) => (s[long] = { $typed: 'Nope', b64: '' }),
  };
  for (const [name, change] of Object.entries(damage)) {
    it(name, () => {
      const file = JSON.parse(text) as { state: Json };
      change(file.state);
      let said = '';
      try {
        loadSim(JSON.stringify(file));
      } catch (err) {
        said = (err as Error).message;
      }
      expect(said).toMatch(/^Cannot load: /);
      expect(said.length).toBeLessThan(200);
    });
  }
});

describe('numbers at their limits', () => {
  it('creatures: the last number is given once, then nobody can be born or added', () => {
    const { sim, warnings } = survive((s) => (s.nextAgentId = MAX_ID - 1));
    expect(warnings).toEqual([]);
    sim.enqueue({ kind: 'spawn', x: 200, y: 150, count: 30, radius: 60, tribe: 'none' });
    sim.run(2);
    expect(Math.max(...sim.state.agents.map((a) => a.id), ...sim.state.lineage.map((l) => l.id))).toBe(MAX_ID);
    expect(sim.state.nextAgentId).toBe(MAX_ID + 1);
    expect(stateDiff(sim.state, loadSim(serializeSim(sim)).state)).toEqual([]);
  });

  it('tribes: the last number is given once, then no tribe is founded', () => {
    const { sim, warnings } = survive((s) => (s.nextTribeId = MAX_TRIBE_ID));
    expect(warnings).toEqual([]);
    const settlers = (n: number) => ({ kind: 'spawn', x: 200, y: 150, count: 4, radius: 30, tribe: 'new', tribeName: `Late ${n}` }) as const;
    sim.enqueue(settlers(1));
    sim.enqueue(settlers(2));
    sim.run(2);
    expect(sim.state.tribes.filter((t) => t.id >= MAX_TRIBE_ID).map((t) => t.id)).toEqual([MAX_TRIBE_ID]);
    expect(stateDiff(sim.state, loadSim(serializeSim(sim)).state)).toEqual([]);
  });

  it('the clock stops at its last tick, and that world can still be saved and loaded', () => {
    const { sim } = survive((s) => (s.tick = MAX_TICK - 50));
    expect(sim.tick).toBe(MAX_TICK);
    expect(loadSim(serializeSim(sim)).tick).toBe(MAX_TICK);
  });
});
