/**
 * How the test files are split into parts that CI runs at the same time (`npm test -- --shard=1/4` ...): so that each
 * part takes about as long, with the slowest files first. A file that is not named here still runs, as a quick one.
 * Used by vitest.config.ts and checked by tests/ci-parts.test.ts.
 */

/**
 * Seconds a file took in CI on 2026-12-17 (four cores, several files at a time); for the files added since, an estimate
 * from how long they took next to those. Update them when they are far off.
 */
export const SLOW: Readonly<Record<string, number>> = {
  'longrun.test.ts': 84,
  'preset-dynamics.test.ts': 80,
  'invariants.test.ts': 76,
  'preset-promises.test.ts': 60,
  'longrun-2.test.ts': 53,
  'determinism.test.ts': 45,
  'raid-two-civs.test.ts': 43,
  'route-planning.test.ts': 32,
  'smoke.test.ts': 28,
  'disaster-stream.test.ts': 27,
  'lead-epidemic-save.test.ts': 25,
  'lead-diplomacy-save.test.ts': 23,
  'core-audit.test.ts': 23,
  'inputs-load.test.ts': 19,
  'persistence.test.ts': 17,
  'timeline.test.ts': 17,
  'core-verify.test.ts': 16,
  'behavior-invariants.test.ts': 15,
  'spec-requirements.test.ts': 13,
  'behavior-conflict.test.ts': 12,
  'ui-numbers.test.ts': 11,
  'brain.test.ts': 11,
  'presets.test.ts': 10,
  'eco-seasons.test.ts': 10,
  'find.test.ts': 10,
  'agent-shape.test.ts': 9,
  'save-state.test.ts': 9,
  'lifelog.test.ts': 9,
  'story-data.test.ts': 9,
  'story-tribes.test.ts': 8,
  'eco-verify.test.ts': 8,
  'core-presets-world.test.ts': 8,
  'save-hostile.test.ts': 7,
  'stats.test.ts': 7,
  'creature-nights.test.ts': 6,
  'events-signal.test.ts': 6,
  'tribe-books.test.ts': 6,
};
const QUICK = 4;

const nameOf = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
export const secondsOf = (path: string): number => SLOW[nameOf(path)] ?? QUICK;

/** Slowest first; files that count the same keep their order. */
export function slowestFirst<T>(files: readonly T[], pathOf: (f: T) => string): T[] {
  return [...files].sort((a, b) => secondsOf(pathOf(b)) - secondsOf(pathOf(a)));
}

/** Part `index` (1 to `count`) of the files: each goes, slowest first, to the part with the least to do so far. */
export function partOf<T>(files: readonly T[], index: number, count: number, pathOf: (f: T) => string): T[] {
  const byName = [...files].sort((a, b) => (nameOf(pathOf(a)) < nameOf(pathOf(b)) ? -1 : 1)); // the same parts on every machine
  const parts = Array.from({ length: count }, () => ({ seconds: 0, files: [] as T[] }));
  for (const f of slowestFirst(byName, pathOf)) {
    const least = parts.reduce((p, q) => (q.seconds < p.seconds ? q : p));
    least.files.push(f);
    least.seconds += secondsOf(pathOf(f));
  }
  return parts[index - 1].files;
}
