/**
 * Bad input is never replaced silently, and a paused world stays paused:
 * - one seed parser for the start screen, Settings and links (no wrapping, no ignored junk);
 * - loading refuses damaged lists of creatures, says when a save is from a newer version, never echoes
 *   binary bytes, removes nobody because the population cap was lowered, and cuts a file with more
 *   creatures than any world can hold deterministically, with a notice;
 * - interventions applied while paused take effect without advancing the tick, and replay exactly;
 * - Smite is recorded as its own death cause.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { findScenario } from '../src/sim/presets';
import { SAVE_VERSION } from '../src/sim/constants';
import { deserializeState, loadFailure, loadSim, serializeSim, tooLarge } from '../src/sim/persistence';
import { parseSeed, SEED_RULE } from '../src/ui/start';
import type { Intervention } from '../src/sim/types';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const make = (id: string, seed: number, ticks: number): Simulation => {
  const sim = Simulation.create({ scenario: findScenario(id)!, seed });
  sim.run(ticks);
  return sim;
};
const tamper = (sim: Simulation, mutate: (f: Json) => void): string => {
  const f = JSON.parse(serializeSim(sim)) as Json;
  mutate(f);
  return JSON.stringify(f);
};
const failure = (fn: () => unknown): { reason: string; message: string } => {
  try {
    fn();
  } catch (e) {
    return { reason: loadFailure(e), message: e instanceof Error ? e.message : String(e) };
  }
  throw new Error('expected the load to fail');
};

describe('seeds: one parser everywhere', () => {
  it('refuses what Settings used to wrap or ignore', () => {
    for (const s of ['9999999999', '12abc', '1e9', '-5', '4294967296', 'NaN']) expect(parseSeed(s), s).toBeUndefined();
    expect(parseSeed('4294967295')).toBe(4294967295);
    expect(parseSeed(' 42 ')).toBe(42);
    expect(SEED_RULE).toMatch(/0 to 4294967295/);
  });
});

describe('loading: clear refusals', () => {
  const sim = make('two-civs', 5, 20);

  it('a save from a newer version says so', () => {
    const f = failure(() => deserializeState(tamper(sim, (x) => (x.version = SAVE_VERSION + 1))));
    expect(f.reason).toBe('newer-version');
    expect(f.message).toMatch(/made by a newer version/);
    expect(f.message).not.toMatch(/not an Artificial Life save/);
  });

  it('binary and non-JSON files get a clean message without their bytes', () => {
    const png = '\u0089PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR garbage';
    const f = failure(() => deserializeState(png));
    expect(f.reason).toBe('not-a-save');
    expect(f.message).not.toMatch(/PNG|IHDR|\u0000/);
    const t = failure(() => deserializeState('hello world, these are my notes'));
    expect(t.reason).toBe('not-a-save');
    expect(t.message).toMatch(/not valid JSON/);
    expect(t.message).not.toMatch(/hello|notes/);
    const cut = failure(() => deserializeState(serializeSim(sim).slice(0, 4000)));
    expect(cut.reason).toBe('damaged');
    expect(cut.message).toMatch(/truncated/);
  });

  it('a too-large file is refused by size alone', () => {
    const e = tooLarge(300 * 1024 * 1024);
    expect(loadFailure(e)).toBe('too-large');
    expect(e.message).toMatch(/too large \(300\.0 MB; the limit is 100\.0 MB\)/);
  });

  it('an unreadable or missing agent list is refused, not loaded as an empty world', () => {
    for (const bad of ['lol', { 0: 1 }, undefined]) {
      const f = failure(() => deserializeState(tamper(sim, (x) => (x.state.agents = bad))));
      expect(f.reason).toBe('damaged');
      expect(f.message).toMatch(/^Cannot load: .*list of creatures .*empty world/);
    }
    const all = failure(() => deserializeState(tamper(sim, (x) => (x.state.agents = x.state.agents.map(() => ({ id: 'x' }))))));
    expect(all.message).toMatch(/None of its \d+ creatures/);
    // an extinct world (an empty list) still loads
    expect(deserializeState(tamper(sim, (x) => (x.state.agents = []))).agents).toEqual([]);
  });
});

describe('loading: how many creatures', () => {
  it('a population above a lowered cap survives save, load and going on', () => {
    // lowering the cap in Settings only stops births: the creatures alive stay, so a save must keep them too
    const a = make('eden', 3, 30);
    const n = a.state.agents.length;
    expect(n).toBeGreaterThan(60);
    a.enqueue({ kind: 'setConfig', patch: { maxAgents: 50 } });
    a.run(1);
    expect(a.state.config.maxAgents).toBe(50);
    expect(a.population).toBeGreaterThan(60);
    const warnings: string[] = [];
    const b = loadSim(serializeSim(a), { warnings });
    expect(warnings).toEqual([]);
    expect(b.state.agents.map((g) => g.id)).toEqual(a.state.agents.map((g) => g.id));
    expect(b.hash()).toBe(a.hash());
    a.run(60);
    b.run(60);
    expect(b.hash()).toBe(a.hash());
  });

  it('a file with more creatures than any world can hold loads the first 2,000, with a notice', () => {
    const sim = make('eden', 4, 5);
    const json = tamper(sim, (x) => {
      const src = x.state.agents as Json[];
      const out: Json[] = [];
      let id = x.state.nextAgentId as number;
      for (let i = 0; out.length < 3000; i++) out.push({ ...src[i % src.length], id: id++ });
      x.state.agents = out;
      x.state.nextAgentId = id;
    });
    const warnings: string[] = [];
    const loaded = loadSim(json, { warnings });
    expect(loaded.state.agents.length).toBe(2000);
    expect(loaded.state.agents.map((g) => g.id)).toEqual((JSON.parse(json) as Json).state.agents.slice(0, 2000).map((g: Json) => g.id));
    expect(warnings.some((w) => /3000 living creatures, more than the 2000 a world can hold/.test(w))).toBe(true);
  });
});

describe('paused edits do not advance time', () => {
  // Survival of the Fittest has scheduled events: pause exactly on one, the hardest case for ordering
  const SC = 'fittest';
  const SEED = 9;
  const firstScheduled = (): number => {
    const s = Simulation.create({ scenario: findScenario(SC)!, seed: SEED });
    return Math.min(...s.state.scheduled.map((e) => e.tick));
  };
  const edits = (sim: Simulation): Intervention[] => {
    const a = sim.state.agents[0];
    return [
      { kind: 'addFood', x: a.x, y: a.y, radius: 40, amount: 3 } as Intervention,
      { kind: 'remove', x: a.x + 30, y: a.y, radius: 25 },
      { kind: 'spawn', x: a.x, y: a.y, count: 3, radius: 20 } as Intervention,
      { kind: 'killAgent', id: sim.state.agents[sim.state.agents.length - 1].id },
    ];
  };

  it('applyPending applies edits at the current tick and the run replays identically', () => {
    const T = firstScheduled();
    // paused: edits applied at once, the tick stays put
    const paused = make(SC, SEED, T);
    const ivs = edits(paused);
    for (const iv of ivs) paused.enqueue(iv);
    const victim = paused.getAgent((ivs[3] as { id: number }).id)!;
    const before = paused.population;
    paused.applyPending();
    paused.applyPending(); // a second call in the same tick changes nothing
    expect(paused.tick).toBe(T);
    expect(victim.alive).toBe(false);
    expect(paused.population).not.toBe(before);
    expect(paused.state.pendingQueue).toBeUndefined();
    expect(paused.state.interventionLog.every((r) => r.tick === T)).toBe(true);
    // running: the same edits applied by the next step
    const running = make(SC, SEED, T);
    for (const iv of edits(running)) running.enqueue(iv);
    // replay of the paused run's log
    const replay = Simulation.create({ scenario: findScenario(SC)!, seed: SEED, replay: paused.state.interventionLog });
    replay.run(T);
    expect(paused.state.agents.every((g) => g.alive)).toBe(true); // the dead left at once
    // a save taken while paused, after the edits, loads with nothing to repair
    const warnings: string[] = [];
    const reloaded = loadSim(serializeSim(paused), { warnings });
    expect(warnings).toEqual([]);
    for (const s of [paused, running, replay, reloaded]) s.run(60);
    expect(running.hash()).toBe(paused.hash());
    expect(replay.hash()).toBe(paused.hash());
    expect(reloaded.hash()).toBe(paused.hash());
  });

  it('a scheduled event fires once even when edits were applied on its tick', () => {
    const T = firstScheduled();
    const sim = make(SC, SEED, T);
    const notes = sim.state.scheduled.filter((e) => e.tick === T && e.note).map((e) => e.note!);
    expect(notes.length).toBeGreaterThan(0);
    // a scripted disaster's note opens its start entry ("<note> …"), other notes are logged as they are
    const count = (msg: string) => sim.state.events.filter((e) => e.message === msg || e.message.startsWith(msg + ' ')).length;
    const n0 = notes.map(count);
    sim.enqueue({ kind: 'addFood', x: 100, y: 100, radius: 20, amount: 1 } as Intervention);
    sim.applyPending();
    sim.step();
    sim.step();
    expect(notes.map(count)).toEqual(n0.map((n) => n + 1));
    expect(sim.state.scheduled.every((e) => e.tick > T)).toBe(true);
  });
});

describe('smite has its own death cause', () => {
  it('killAgent is recorded as smitten, not removed', () => {
    const sim = make('two-civs', 2, 5);
    const victim = sim.state.agents[3];
    sim.enqueue({ kind: 'killAgent', id: victim.id });
    sim.step();
    expect(victim.deathCause).toBe('smitten');
    expect(sim.lineageById.get(victim.id)?.deathCause).toBe('smitten');
    expect(sim.state.stats.totals.deaths).toBeGreaterThan(0);
    expect(sim.state.events.some((e) => e.message.startsWith(victim.name) && e.message.endsWith(' was killed by you.'))).toBe(true);
    const removed = sim.state.agents[0];
    sim.enqueue({ kind: 'remove', x: removed.x, y: removed.y, radius: 1 });
    sim.step();
    expect(removed.deathCause).toBe('removed');
    // the cause survives a save
    const loaded = loadSim(serializeSim(sim));
    expect(loaded.lineageById.get(victim.id)?.deathCause).toBe('smitten');
  });
});
