import { describe, expect, it } from 'vitest';
import { formatNum, niceTicks } from '../src/ui/charts';

describe('the numbers on an axis', () => {
  it('has no half creatures where it counts something', () => {
    expect(niceTicks(0, 0, 4, true, true).ticks).toEqual([0, 1]);
    expect(niceTicks(0, 3, 5, true, true).ticks).toEqual([0, 1, 2, 3]);
    for (let max = 1; max < 400; max++) for (const target of [2, 3, 4, 5]) {
      const { ticks } = niceTicks(0, max, target, true, true);
      expect(ticks.every(Number.isInteger), `${max}: ${ticks.join()}`).toBe(true);
      expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(max);
      expect(ticks.length, `${max}: ${ticks.join()}`).toBeLessThanOrEqual(target + 4);
    }
  });

  it('names every line by its own value', () => {
    expect(niceTicks(0, 1400, 5, true, true).ticks.map(formatNum)).toEqual(['0', '250', '500', '750', '1.0k', '1.25k', '1.5k']);
    for (let max = 1; max < 20_000; max += max < 3000 ? 1 : 100) for (const target of [2, 3, 4, 5])
      for (const v of niceTicks(0, max, target, true, true).ticks) expect(formatNum(v).endsWith('k') ? 1000 * parseFloat(formatNum(v)) : Number(formatNum(v)), `${v} of ${max}`).toBeCloseTo(v, 6);
  });

  it('keeps its finer steps for shares and averages', () => {
    expect(niceTicks(0, 1, 4).ticks).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });
});
