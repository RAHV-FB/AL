/**
 * The time machine as a user drives it: act, go back, watch, act differently, go back again. Every world it gives is
 * the world that was there, to the last bit of its save file, and every run that was left can be returned to.
 */
import { describe, expect, it } from 'vitest';
import { serializeSim } from '../src/sim/persistence';
import { findScenario } from '../src/sim/presets';
import { Rng } from '../src/sim/rng';
import { Simulation } from '../src/sim/simulation';
import type { DisasterKind, Intervention, TerrainType } from '../src/sim/types';
import { History, HISTORY_LIMITS, Trip, type HistoryLimits } from '../src/ui/history';

/** Everything a save holds, without what waits to be done again. */
function all(sim: Simulation): unknown {
  const { state } = JSON.parse(serializeSim(sim, { savedAt: '' })) as { state: Record<string, unknown> };
  delete state.pendingReplay;
  return state;
}

/** Where two such worlds first differ, with both values ('': nowhere). The order of keys does not count. */
function apart(a: unknown, b: unknown, path = ''): string {
  if (a === b) return '';
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return `${path}: ${JSON.stringify(a)} / ${JSON.stringify(b)}`;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const d = apart((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}/${k}`);
    if (d) return d;
  }
  return '';
}

interface Course {
  /** The hash before anything the user did at that tick. */
  at: Map<number, string>;
  end: { tick: number; hash: string; all: unknown };
}

function drive(scenario: string, seed: number, ticks: number, limits: HistoryLimits): { wrong: string[]; back: number; made: number } {
  const dice = new Rng(seed, 99);
  const h = new History(limits);
  let sim = Simulation.create({ scenario: findScenario(scenario)!, seed });
  h.start(sim);
  let stroke = 0;
  let clock = 0;
  const wrong: string[] = [];
  const anAction = (): Intervention => {
    const at = { x: 100 + dice.next() * (sim.worldW - 200), y: 100 + dice.next() * (sim.worldH - 200) };
    const id = sim.state.agents[Math.floor(dice.next() * sim.state.agents.length)]?.id ?? 1;
    const list: Intervention[] = [
      { kind: 'addFood', ...at, radius: 60, amount: 5, stroke: ++stroke },
      { kind: 'disaster', disaster: (['meteor', 'plague', 'drought'] as DisasterKind[])[Math.floor(dice.next() * 3)], ...at, radius: 120, intensity: 1, duration: 200 },
      { kind: 'spawn', ...at, count: 5, radius: 30, template: { spread: 0.1 }, tribe: 'none' },
      { kind: 'setConfig', patch: { foodRegen: 0.5 + dice.next() } },
      { kind: 'killAgent', id },
      { kind: 'boostAgent', id },
      { kind: 'paintTerrain', ...at, radius: 40, terrain: Math.floor(dice.next() * 4) as TerrainType, stroke: ++stroke },
      { kind: 'fertilize', ...at, radius: 50, amount: -0.3, stroke: ++stroke },
    ];
    return list[Math.floor(dice.next() * list.length)];
  };
  const act = (): void => {
    const iv = anAction();
    h.before(sim, iv, (clock += 10_000));
    sim.enqueue(iv);
    sim.applyPending();
  };
  const play = (n: number, chance: number, c: Course['at'] | null): void => {
    for (let i = 0; i < n; i++) {
      c?.set(sim.tick, sim.hash());
      const act1 = dice.next() < chance;
      if (!c && sim.tick === h.end?.tick) continue; // only watched, up to its end
      if (act1) for (let k = dice.next() < 0.5 ? 1 : 2; k > 0; k--) act();
      sim.step();
      h.tick(sim);
    }
  };
  const ended = (at: Course['at']): Course => ({ at, end: { tick: sim.tick, hash: sim.hash(), all: all(sim) } });

  const first = new Map<number, string>();
  play(ticks, 0.012, first);
  let cur = ended(first);
  const left: Course[] = [];
  for (let k = 0; k < 9; k++) {
    const { from, to } = h.span(sim);
    const t = from + Math.floor(dice.next() * (to - from));
    const route = h.route(t, sim);
    if (!route || route.tick !== t) {
      wrong.push(`${k}: no way to ${t}`);
      continue;
    }
    const trip = new Trip(route);
    while (!trip.run(1000));
    sim = h.arrive(trip, sim);
    if (sim.hash() !== cur.at.get(t)) wrong.push(`${k}: another world at ${t}`);
    play(30, 0, null);
    const then = sim.tick === cur.end.tick ? cur.end.hash : cur.at.get(sim.tick);
    if (then !== undefined && sim.hash() !== then) wrong.push(`${k}: it goes on differently after ${t}`);
    if (k % 3 === 2 && h.end) {
      sim = h.goTo(h.end, sim);
      const d = apart(cur.end.all, all(sim));
      if (d) wrong.push(`${k}: another world at the end (${sim.hash() === cur.end.hash ? 'same hash' : 'hash too'}): ${d}`);
    } else if (k % 3 === 1 && h.end) {
      left.push(cur);
      const at = new Map([...cur.at].filter(([u]) => u < sim.tick));
      at.set(sim.tick, sim.hash());
      act();
      sim.step();
      h.tick(sim);
      play(200, 0.012, at);
      cur = ended(at);
    }
  }
  let back = 0;
  for (const p of [...h.left]) {
    sim = h.goTo(p, sim);
    const d = [...left, cur].filter((c) => c.end.tick === p.tick).map((c) => apart(c.end.all, all(sim)));
    if (d.includes('')) back++;
    else wrong.push(`the run left at ${p.tick} came back different: ${d.join(' or ')}`);
  }
  return { wrong, back, made: left.length };
}

describe('going back and forth', () => {
  it('every moment and every run that was left is the world that was there', () => {
    expect(drive('eden', 5, 500, HISTORY_LIMITS)).toEqual({ wrong: [], back: 3, made: 3 });
  });
  it('also with little memory, where most points are gone', () => {
    const r = drive('eden', 9, 500, { undo: 2, runs: 3, creatures: 900 });
    expect(r.wrong).toEqual([]);
  });
});
