/**
 * Documentation drift guards for the save / load section of README.md (owner: saving and replay).
 *
 * README states two facts about loading untrusted save files that depend on code in two different places: the loader
 * (src/sim/persistence.ts) can list every repair it makes, and the app (src/ui/app.ts, App.sayOpened) says in one
 * notice that the world was loaded and what was repaired. These tests fail when either side changes, so that the
 * README is updated with it. Files are read through a dynamic `node:fs` import because tsconfig uses "types": []
 * (no @types/node), like tests/spec-requirements.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { findScenario } from '../src/sim/presets';
import { deserializeState, serializeSim } from '../src/sim/persistence';
import { SAVE_VERSION } from '../src/sim/constants';
import { PARAM_SPECS } from '../src/sim/config';

interface FsLike {
  readFileSync(path: URL, encoding: 'utf8'): string;
}
const FS_MODULE = 'node:fs';
const fs = (await import(/* @vite-ignore */ FS_MODULE)) as FsLike;
const ROOT = new URL('../', import.meta.url);
const read = (rel: string): string => fs.readFileSync(new URL(rel, ROOT), 'utf8');

const MOST = PARAM_SPECS.find((p) => p.key === 'maxAgents')!.max;

describe('README: loading save files', () => {
  it('the loader repairs damaged values and lists each repair only when asked', () => {
    const sim = Simulation.create({ scenario: findScenario('eden')!, seed: 3 });
    sim.run(10);
    const file = JSON.parse(serializeSim(sim)) as { state: { agents: Record<string, unknown>[] } };
    file.state.agents[0].health = 'broken';
    file.state.agents[1].tribeId = 99999; // a tribe that was never allocated
    const text = JSON.stringify(file);
    const warnings: string[] = [];
    const state = deserializeState(text, { warnings });
    expect(Number.isFinite(state.agents[0].health)).toBe(true);
    expect(warnings.some((w) => w.startsWith('agent.health'))).toBe(true);
    expect(warnings.some((w) => w.startsWith('agent.tribeId'))).toBe(true);
    expect(() => deserializeState(text)).not.toThrow(); // without the option the repairs are silent
    expect(read('README.md')).toContain('`deserializeState(json, { warnings })`');
  });

  it('the app says in one notice that the world was loaded and what was repaired, as README says', () => {
    const app = read('src/ui/app.ts');
    const say = app.slice(app.indexOf('private sayOpened('), app.indexOf('private showLoaded('));
    expect(say).toMatch(/openedWords\(read\.warnings/);
    expect(say).toMatch(/console\.info\([^)]*read\.warnings/);
    expect(app.match(/this\.sayOpened\(/g), 'after a file and after a kept world').toHaveLength(2);
    expect(read('README.md')).toContain('The app says in one notice that the world was loaded and, in plain words, what was damaged and repaired, and puts the full list in the browser console');
  });

  it('README names the version the app writes', () => {
    expect(read('README.md')).toContain(`(\`SAVE_VERSION\`, now ${SAVE_VERSION})`);
    expect(read('README.md')).toContain(`more than any world can hold (${MOST.toLocaleString('en-US')})`);
  });
});
