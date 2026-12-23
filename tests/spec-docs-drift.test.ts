/**
 * Documentation drift guards for README.md: its save / load section (owner: saving and replay), and its shape.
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

describe('README: one document', () => {
  const lines = read('README.md').split('\n');

  it('says nothing twice (branches that both change a paragraph can leave both versions of it behind)', () => {
    const seen = new Map<string, number>();
    const twice: string[] = [];
    lines.forEach((line, i) => {
      const l = line.trim();
      if (l.length < 60) return;
      const start = l.slice(0, 40);
      if (seen.has(start)) twice.push(`lines ${seen.get(start)} and ${i + 1}: ${start}...`);
      else seen.set(start, i + 1);
    });
    expect(twice, 'merge the two versions into one').toEqual([]);
  });

  it('every link inside it leads to a heading', () => {
    // as GitHub makes them: small letters, no punctuation, a hyphen for each space
    const anchors = lines.filter((l) => /^#{1,6} /.test(l)).map((l) => l.replace(/^#+ /, '').toLowerCase().replace(/[^\w\s-]/g, '').replace(/ /g, '-'));
    expect(new Set(anchors).size, 'two headings with the same name').toBe(anchors.length);
    const links = [...lines.join('\n').matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThan(10);
    expect(links.filter((l) => !anchors.includes(l))).toEqual([]);
  });
});
