/**
 * Helpers for tests of saving and replay: a small copy of an experiment that runs in a fraction of the time, a
 * handful of edits that touch every part of the state, and a comparison of two whole states.
 */
import { Simulation } from '../src/sim/simulation';
import { findScenario } from '../src/sim/presets';
import { DEFAULT_CONFIG } from '../src/sim/config';
import type { InterventionRecord, ScenarioDef } from '../src/sim/types';

/** The experiment `id` on a map `scale` times as wide and high, with about a third of the creatures. */
export function smallScenario(id: string, scale = 0.4): ScenarioDef {
  const sc = findScenario(id)!;
  const cfg = { ...DEFAULT_CONFIG, ...sc.config };
  const worldWidth = Math.round(cfg.worldWidth * scale);
  const worldHeight = Math.round(cfg.worldHeight * scale);
  const at = <T extends { x: number; y: number }>(p: T): T => ({ ...p, x: (p.x * worldWidth) / cfg.worldWidth, y: (p.y * worldHeight) / cfg.worldHeight });
  return {
    ...sc,
    config: { ...sc.config, worldWidth, worldHeight },
    populations: sc.populations.map((p) => ({ ...at(p), radius: Math.min(p.radius, 60), count: Math.max(6, Math.round(p.count * 0.35)) })),
    scheduled: (sc.scheduled ?? []).map((e) => ({ ...e, intervention: e.intervention.kind === 'disaster' ? { ...at(e.intervention), radius: e.intervention.radius * scale } : e.intervention })),
  };
}

export function smallWorld(id: string, seed: number, ticks: number, opts: { scale?: number; replay?: InterventionRecord[] } = {}): Simulation {
  const sim = Simulation.create({ scenario: smallScenario(id, opts.scale), seed, replay: opts.replay });
  sim.run(ticks);
  return sim;
}

/** Do a bit of everything: new creatures, food, soil and land, every disaster, a rule, one death and one blessing. */
export function busy(sim: Simulation): void {
  const cx = sim.worldW / 2;
  const cy = sim.worldH / 2;
  sim.enqueue({ kind: 'spawn', x: cx, y: cy, count: 12, radius: 40, tribe: 'new', tribeName: 'Testers', template: { speed: 0.9, hue: 0.3, spread: 0.02 } });
  for (let k = 0; k < 4; k++) sim.enqueue({ kind: 'addFood', x: cx + k * 12, y: cy, radius: 40, amount: 6, stroke: 77 });
  sim.enqueue({ kind: 'fertilize', x: cx - 40, y: cy, radius: 30, amount: 0.2, stroke: 78 });
  sim.enqueue({ kind: 'paintTerrain', x: cx, y: cy + 60, radius: 20, terrain: 7, stroke: 79 });
  sim.enqueue({ kind: 'disaster', disaster: 'meteor', x: cx + 80, y: cy, radius: 50, intensity: 0.5, duration: 60 });
  sim.enqueue({ kind: 'disaster', disaster: 'plague', x: cx, y: cy, radius: 200, intensity: 0.6, duration: 1500 });
  sim.enqueue({ kind: 'disaster', disaster: 'drought', x: cx, y: cy, radius: 250, intensity: 0.5, duration: 1500 });
  sim.enqueue({ kind: 'disaster', disaster: 'coldsnap', x: cx, y: cy, radius: 0, intensity: 0.3, duration: 1500 });
  sim.enqueue({ kind: 'setConfig', patch: { mutationRate: 0.2, disasterRate: 1 } });
  sim.enqueue({ kind: 'killAgent', id: sim.state.agents[0].id });
  sim.enqueue({ kind: 'boostAgent', id: sim.state.agents[1].id });
}

/**
 * Where two states differ, as readable lines (at most `limit`). Everything counts: typed arrays by type and value,
 * NaN equals NaN, 0 and -0 are told apart; a field that is undefined is the same as one that is not there.
 */
export function stateDiff(a: unknown, b: unknown, path = 'state', out: string[] = [], limit = 12): string[] {
  if (out.length >= limit || Object.is(a, b)) return out;
  const short = (v: unknown): string => String(typeof v === 'object' && v ? JSON.stringify(v) : v).slice(0, 80);
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Object.prototype.toString.call(a) !== Object.prototype.toString.call(b)) {
    out.push(`${path}: ${short(a)} is not ${short(b)}`);
    return out;
  }
  const p = a as Record<string, unknown>;
  const q = b as Record<string, unknown>;
  if (ArrayBuffer.isView(a) || Array.isArray(a)) {
    const [m, n] = [(a as unknown as unknown[]).length, (b as unknown as unknown[]).length];
    if (m !== n) out.push(`${path}: ${m} entries, not ${n}`);
    for (let i = 0; i < Math.min(m, n) && out.length < limit; i++) stateDiff(p[i], q[i], `${path}[${i}]`, out, limit);
    return out;
  }
  for (const k of new Set([...Object.keys(p), ...Object.keys(q)])) stateDiff(p[k], q[k], `${path}.${k}`, out, limit);
  return out;
}
