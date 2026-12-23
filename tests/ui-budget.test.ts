import { describe, expect, it } from 'vitest';
import { STEP_MS, STEP_MS_MOST, STEP_MS_SLOW, StepBudget } from '../src/ui/budget';

const FRAME = 1000 / 60;

interface Cost {
  /** What the app does in a frame besides the simulation (ms). */
  rest: number;
  /** What the browser does after it, where the app cannot see it (ms). */
  hidden?: number;
  /** One tick (ms): only whole ones are run, at least one a frame. Without it the part is used to the end. */
  tick?: number;
}

/** A device at its limit: the simulation uses all it gets, and a frame is shown at the next refresh of the screen. `fixed`: with the fixed part only. */
function run(seconds: number, cost: (t: number) => Cost, fixed = false): { part: number; gap: number; ms: number[]; ticks: number[] } {
  const b = new StepBudget();
  let now = 0;
  let gap = FRAME;
  let last = 0;
  let took = 0;
  let sim = 0;
  const ms: number[] = [];
  const ticks: number[] = [];
  while (now < seconds * 1000) {
    const { rest, hidden = 0, tick = 0 } = cost(now);
    b.frame(now, Math.min(250, gap), last, took); // (the app counts no frame as longer than that)
    const may = fixed ? STEP_MS : b.ms;
    const n = tick ? Math.max(1, Math.floor(may / tick + 1e-9)) : 0;
    took = tick ? n * tick : may;
    gap = Math.ceil((took + rest + hidden) / FRAME - 1e-9) * FRAME;
    last = rest;
    now += gap;
    sim += took;
    ms.push(may);
    ticks.push(n);
  }
  return { part: sim / now, gap: now / ms.length, ms, ticks };
}

describe('the part of a frame the simulation gets', () => {
  it('stays as it is while the screen keeps up', () => {
    expect(new Set(run(20, () => ({ rest: 3 })).ms)).toEqual(new Set([STEP_MS]));
  });

  it('takes the time a slow screen would wait away, and frames come no later for it', () => {
    for (const rest of [6, 10, 14, 20, 24, 28]) {
      const was = run(20, () => ({ rest }), true);
      const now = run(20, () => ({ rest }));
      expect(now.gap, `drawing ${rest} ms`).toBeLessThan(was.gap * 1.03);
      expect(now.part, `drawing ${rest} ms`).toBeGreaterThan(was.part * 0.97);
      expect(Math.max(...now.ms)).toBeLessThanOrEqual(STEP_MS_SLOW);
    }
    expect(run(20, () => ({ rest: 6 })).part / run(20, () => ({ rest: 6 }), true).part).toBeGreaterThan(1.7);
  });

  it('leaves room for work of the browser that the app cannot see', () => {
    for (const cost of [{ rest: 6, hidden: 8 }, { rest: 10, hidden: 6 }, { rest: 3, hidden: 16 }]) {
      const was = run(60, () => cost, true);
      const now = run(60, () => cost);
      expect(now.gap).toBeLessThan(was.gap * 1.15);
      expect(now.part).toBeGreaterThan(was.part * 0.97);
    }
  });

  it('is as long as a picture that takes very long, up to a limit: several steps a picture, not one', () => {
    for (const cost of [{ rest: 200, tick: 30 }, { rest: 3, hidden: 197, tick: 30 }, { rest: 80, tick: 30 }, { rest: 45, tick: 12 }]) {
      const was = run(20, () => cost, true);
      const now = run(20, () => cost);
      const settled = now.ticks.slice(3);
      expect(new Set(was.ticks)).toEqual(new Set([1]));
      expect(Math.min(...settled), JSON.stringify(cost)).toBeGreaterThanOrEqual(cost.rest === 80 ? 2 : 3);
      expect(now.part, JSON.stringify(cost)).toBeGreaterThan(was.part * 1.5);
      expect(Math.max(...now.ms)).toBeLessThanOrEqual(STEP_MS_MOST);
    }
  });

  it('does not take one slow picture for a slow computer', () => {
    let n = 0;
    expect(new Set(run(20, () => ({ rest: ++n % 40 === 7 ? 180 : 3 })).ms)).toEqual(new Set([STEP_MS]));
  });

  it('is short while the user is at work, whose taps wait for the end of a frame, and grows again when they only watch', () => {
    for (const rest of [10, 200]) {
      const b = new StepBudget();
      let now = 0;
      const frames = (n: number): number[] =>
        Array.from({ length: n }, () => {
          const gap = Math.ceil((b.ms + rest) / FRAME) * FRAME;
          b.frame((now += gap), gap, rest, b.ms);
          return b.ms;
        });
      expect(frames(40).at(-1), `drawing ${rest} ms`).toBeGreaterThan(STEP_MS);
      b.touched(now);
      expect(new Set(frames(8))).toEqual(new Set([STEP_MS]));
      now += 2000;
      expect(frames(40).at(-1)).toBeGreaterThan(STEP_MS);
    }
  });

  it('gives it back soon after drawing has become quick again', () => {
    for (const rest of [12, 200]) {
      const { ms } = run(30, (t) => ({ rest: t < 10_000 ? rest : 2 }));
      expect(ms.at(-1), `after ${rest} ms`).toBe(STEP_MS);
    }
  });
});
