/** The island behind the start screen (src/ui/preview.ts): it lives, and the world that Start takes over does not change. */
import { describe, expect, it, vi } from 'vitest';
import { getScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { LivingPreview, REST_MS, SETTLE_MS } from '../src/ui/preview';

const FRAME = 1000 / 30 + 0.01; // one tick per frame
const world = (seed = 42): Simulation => Simulation.create({ scenario: getScenario('eden')!, seed });

/** A start screen with a clock of its own. */
function page(make = (shown: Simulation): Simulation => world(shown.config.seed)) {
  const made = vi.fn(make);
  const before = vi.fn();
  const living = new LivingPreview(made, before);
  let now = 5000;
  const run = (shown: Simulation, frames: number, still = false, rate = 0): void => {
    for (let i = 0; i < frames; i++) living.frame(shown, rate, (now += FRAME), still);
  };
  return { living, made, before, run, skip: (ms: number) => (now += ms), touch: () => living.touch(now) };
}
const SETTLED = Math.ceil(SETTLE_MS / FRAME) + 2;

describe('LivingPreview', () => {
  it('runs a twin of the chosen world, which itself stays at its first moment and has the history the twin showed', () => {
    const shown = world();
    const first = shown.hash();
    const p = page();
    p.run(shown, 5);
    expect(p.living.sim).toBeNull(); // the page settles first
    p.run(shown, SETTLED + 60);
    const twin = p.living.sim!;
    expect(twin).not.toBe(shown);
    expect(twin.tick).toBeGreaterThan(50);
    expect(p.before).toHaveBeenCalledTimes(twin.tick);
    expect(p.living.part).toBeGreaterThanOrEqual(0);
    expect(p.living.part).toBeLessThanOrEqual(1);
    expect(shown.tick).toBe(0);
    expect(shown.hash()).toBe(first);
    while (shown.tick < twin.tick) shown.step();
    expect(shown.hash()).toBe(twin.hash());
  });

  it('goes at normal speed by day and passes quickly through the night, when everybody sleeps', () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0); // no limit from a busy machine
    const p = page();
    const shown = world();
    p.run(shown, SETTLED);
    const twin = p.living.sim!;
    const from = twin.tick;
    p.run(shown, 100);
    expect(Math.abs(twin.tick - from - 100)).toBeLessThanOrEqual(1);
    let frames = 0;
    let night = 0;
    while (twin.tick < 600) {
      frames++;
      if (twin.state.env.daylight < 0.35) night++;
      p.run(shown, 1);
    }
    clock.mockRestore();
    expect(night).toBeGreaterThan(0);
    expect(night).toBeLessThan(45); // a second and a half instead of eight
    expect(frames).toBeGreaterThan(200);
  });

  it('starts over when another world, or another setting of the random disasters, is chosen', () => {
    const a = world();
    const b = world(7);
    const p = page();
    p.run(a, SETTLED + 10);
    expect(p.living.sim!.tick).toBeGreaterThan(0);
    p.run(b, 1);
    expect(p.living.sim).toBeNull();
    p.run(b, SETTLED);
    expect(p.living.sim!.config.seed).toBe(7);
    p.run(b, 1, false, 0.5);
    expect(p.living.sim).toBeNull();
    p.run(b, SETTLED, false, 0.5);
    expect(p.made).toHaveBeenCalledTimes(3);
    p.living.end();
    expect(p.living.sim).toBeNull();
  });

  it('stands still for a world that was changed before its first step: a twin would not have the change', () => {
    const shown = world();
    shown.enqueue({ kind: 'disaster', disaster: 'plague', x: 100, y: 100, radius: 100, intensity: 1, duration: 100 });
    const p = page();
    p.run(shown, SETTLED * 2);
    expect(p.made).not.toHaveBeenCalled();
    shown.applyPending();
    expect(shown.tick).toBe(0);
    p.run(shown, SETTLED * 2);
    expect(p.made).not.toHaveBeenCalled();
  });

  it('never moves with reduced motion', () => {
    const p = page();
    p.run(world(), SETTLED * 3, true);
    expect(p.made).not.toHaveBeenCalled();
    expect(p.living.sim).toBeNull();
  });

  it('rests after two minutes without anybody, and goes on without a leap when somebody is back', () => {
    const shown = world();
    const p = page();
    p.run(shown, SETTLED + 5);
    const t = p.living.sim!.tick;
    p.skip(REST_MS);
    p.run(shown, 20);
    expect(p.living.sim!.tick).toBe(t);
    p.touch();
    p.run(shown, 6);
    expect(p.living.sim!.tick).toBeGreaterThan(t);
    expect(p.living.sim!.tick).toBeLessThanOrEqual(t + 6);
  });

  it('leaves a slow device as much time for the page as it takes itself', () => {
    const shown = world();
    const p = page();
    p.run(shown, SETTLED + 5);
    p.skip(200); // the frame before took this long
    const t = p.living.sim!.tick;
    p.run(shown, 6); // 200 ms
    expect(p.living.sim!.tick).toBe(t);
    p.run(shown, 4);
    expect(p.living.sim!.tick).toBeGreaterThan(t);
  });

  it('shows the first moment when the twin fails, and does not try again and again', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const p = page(() => {
      throw new Error('no memory');
    });
    p.run(world(), SETTLED + 20);
    expect(p.living.sim).toBeNull();
    expect(p.made).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
