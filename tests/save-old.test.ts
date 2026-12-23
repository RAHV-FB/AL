/**
 * Saves written by released versions keep loading. The files in tests/fixtures are real: each was written by the
 * code of that release, never edited since. When SAVE_VERSION goes up, add a save of the version before.
 *
 * save-v1-two-civs.json: commit f2d4ea1 (2026-12-01), a tiny Two Civilizations (36 x 23 tiles, seed 4) at tick 160,
 * with a war and an old rivalry, an epidemic, two disasters, eight interventions and one more waiting.
 */
import { describe, expect, it } from 'vitest';
import { SAVE_VERSION } from '../src/sim/constants';
import { loadSim, serializeSim, type LoadOptions } from '../src/sim/persistence';
import { openedWords } from '../src/ui/loadnote';
import { olderRules, replayLog } from '../src/ui/replay';
import { stateDiff } from './small-world';

const FS_MODULE = 'node:fs';
const fs = (await import(/* @vite-ignore */ FS_MODULE)) as { readFileSync(path: URL, encoding: 'utf8'): string };
const read = (name: string): string => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** What `from` holds and `to` does not, or holds otherwise: new fields of `to` are fine. */
function lost(from: unknown, to: unknown, path: string, out: string[] = []): string[] {
  if (Array.isArray(from) && Array.isArray(to) && from.length === to.length) from.forEach((v, i) => lost(v, to[i], `${path}[${i}]`, out));
  else if (from && to && typeof from === 'object' && typeof to === 'object' && !Array.isArray(from)) for (const k of Object.keys(from)) lost((from as Json)[k], (to as Json)[k], `${path}.${k}`, out);
  else if (!Object.is(from, to)) out.push(`${path}: ${JSON.stringify(from)?.slice(0, 60)} became ${JSON.stringify(to)?.slice(0, 60)}`);
  return out;
}

describe('a save of version 1', () => {
  const text = read('save-v1-two-civs.json');
  const file = JSON.parse(text) as Json;

  it('loads without a complaint and with all it holds', () => {
    const opened: LoadOptions = { warnings: [] };
    const sim = loadSim(text, opened);
    expect(opened.warnings).toEqual([]);
    expect(opened.version).toBe(1);
    const now = (JSON.parse(serializeSim(sim)) as Json).state;
    const { version, world, ...old } = file.state as Json;
    expect(version).toBe(1);
    expect(now.version).toBe(SAVE_VERSION);
    // territory was 16 bits wide then: the same numbers, held in 32 bits now
    const { territory, ...land } = world as Json;
    expect(territory.$typed).toBe('Int16Array');
    expect(sim.state.world.territory).toBeInstanceOf(Int32Array);
    expect(sim.state.world.territory.some((t) => t > 0)).toBe(true);
    expect(lost(land, now.world, 'world')).toEqual([]);
    expect(lost(old, now, 'state')).toEqual([]);
  });

  it('goes on, and is the same again after another save', () => {
    const a = loadSim(text);
    expect(a.state.epidemic?.active && a.state.diplomacy?.wars.length && a.state.pendingQueue?.length).toBeTruthy();
    a.run(300);
    expect(a.tick).toBe(file.tick + 300);
    expect(a.population).toBeGreaterThan(0);
    const warnings: string[] = [];
    const b = loadSim(serializeSim(a), { warnings });
    expect(warnings).toEqual([]);
    expect(stateDiff(a.state, b.state)).toEqual([]);
    a.run(100);
    b.run(100);
    expect(stateDiff(a.state, b.state)).toEqual([]);
  });

  it('says that newer rules apply, also when it is replayed later', () => {
    const opened: LoadOptions = { warnings: [] };
    const sim = loadSim(text, opened);
    expect(openedWords(opened.warnings!, opened.version)).toMatch(/older version of the app/);
    expect(sim.state.startVersion).toBe(1);
    expect(replayLog(sim.state)).toHaveLength(9); // the one that waited too
    const later = loadSim(serializeSim(sim));
    expect(olderRules(later.state)).toBe(true);
  });
});
