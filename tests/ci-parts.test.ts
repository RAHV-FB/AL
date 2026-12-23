/** CI runs the test files in parts at the same time (tests/parts.ts): none is left out, none runs twice, none is much longer. */
import { describe, expect, it } from 'vitest';
import { SLOW, partOf, secondsOf, slowestFirst } from './parts';

const FS_MODULE = 'node:fs';
const fs = (await import(/* @vite-ignore */ FS_MODULE)) as { readFileSync(path: URL, encoding: 'utf8'): string; readdirSync(path: URL, opts: { recursive: true }): string[] };
const files = fs.readdirSync(new URL('./', import.meta.url), { recursive: true }).filter((f) => f.endsWith('.test.ts') && !f.endsWith('.report.test.ts'));
const same = (f: string): string => f;

describe('the parts of the test suite in CI', () => {
  const ci = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const parts = /^\s+part: \[([\d, ]+)\]$/m.exec(ci)![1].split(',').map(Number);

  it('the workflow runs parts 1 to n of n', () => {
    expect(parts).toEqual(parts.map((_, i) => i + 1));
    expect(parts.length).toBeGreaterThan(1);
    expect(ci).toContain('--shard=${{ matrix.part }}/${{ strategy.job-total }}');
  });

  it('every test file is in exactly one of them', () => {
    expect(files.length).toBeGreaterThan(50);
    for (const count of [1, parts.length, 7]) {
      const all = Array.from({ length: count }, (_, i) => partOf(files, i + 1, count, same)).flat();
      expect(all.sort()).toEqual([...files].sort());
    }
    // the order in which the files are found makes no difference: every part is worked out on a machine of its own
    expect(partOf([...files].reverse(), 2, parts.length, same)).toEqual(partOf(files, 2, parts.length, same));
  });

  it('they take about as long, slowest file first', () => {
    const seconds = parts.map((k) => partOf(files, k, parts.length, same).reduce((s, f) => s + secondsOf(f), 0));
    expect(Math.max(...seconds) / Math.min(...seconds)).toBeLessThan(1.15);
    expect(slowestFirst(['tests/pick.test.ts', 'tests\\longrun.test.ts'], same)[0]).toBe('tests\\longrun.test.ts');
    expect(Object.keys(SLOW).filter((f) => !files.includes(f)), 'files that are gone or renamed').toEqual([]);
  });
});
