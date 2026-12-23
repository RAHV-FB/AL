/**
 * "Did it matter?": the world on screen next to its twin without the user's action. Both are read at the same
 * tick from the statistics samples; without an action the two are the same world, and the wording fits the numbers.
 */
import { describe, expect, it } from 'vitest';
import { simFromClone } from '../src/sim/persistence';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { compareRows, compareRuns, geneVerdict, verdict, type Comparison } from '../src/ui/compare';
import { copyState } from '../src/ui/history';

const parted = (act: boolean) => {
  const mine = Simulation.create({ scenario: findScenario('eden')!, seed: 12345 });
  mine.run(100);
  const twin = simFromClone(copyState(mine));
  if (act) {
    const t = mine.state.tribes[0];
    mine.enqueue({ kind: 'disaster', disaster: 'meteor', x: t.homeX, y: t.homeY, radius: 120, intensity: 1, duration: 60 });
  }
  mine.run(110);
  twin.run(80); // the twin is still catching up
  return { mine, twin };
};

describe('compareRuns', () => {
  it('finds no difference at all when the user did nothing', () => {
    const { mine, twin } = parted(false);
    const c = compareRuns(mine.state.stats.samples, twin.state.stats.samples, 100)!;
    expect(c.tick).toBe(150); // the newest sample both have: the world is at 210, the twin at 180 (its sample is taken in the next tick)
    expect(c.with).toEqual(c.without);
    expect(c.popWith).toEqual(c.popWithout);
    expect(verdict(c, 'your meteor')).toBe('About as many creatures live here as would without your meteor.');
    expect(geneVerdict(c)).toBe('');
  });

  it('counts births and deaths since the worlds parted and names the tribe that was hit', () => {
    const { mine, twin } = parted(true);
    const c = compareRuns(mine.state.stats.samples, twin.state.stats.samples, 100)!;
    expect(c.with.population).toBeLessThan(c.without.population);
    expect(c.with.deaths).toBeGreaterThan(c.without.deaths);
    expect(c.with.byCause.disaster).toBeGreaterThan(0);
    expect(c.without.byCause.disaster ?? 0).toBe(0);
    // the chart starts where both were still one world
    expect(c.ticks[0]).toBeLessThanOrEqual(100);
    expect(c.popWith[0]).toBe(c.popWithout[0]);
    expect(verdict(c, 'your meteor')).toMatch(/^\d+ fewer creatures live here than would without your meteor\.$/);
    const rows = compareRows(c, (id) => mine.state.tribes.find((t) => t.id === id)!.name);
    expect(rows[0]).toEqual({ label: 'Creatures', with: c.with.population, without: c.without.population });
    expect(rows.map((r) => r.label)).toContain(mine.state.tribes[0].name);
  });

  it('is null until both worlds have a sample after the parting', () => {
    const { mine, twin } = parted(false);
    expect(compareRuns(mine.state.stats.samples, twin.state.stats.samples, 190)).toBeNull();
    expect(compareRuns(mine.state.stats.samples, [], 100)).toBeNull();
  });
});

describe('wording', () => {
  const side = (population: number, speed = 0.5) => ({ population, births: 0, deaths: 0, byCause: {}, tribes: 1, infected: 0, members: new Map(), genes: [speed, ...Array(10).fill(0.5), population / 100] }); // the last one is hue: never worth a word
  const c = (a: number, b: number, sa = 0.5, sb = 0.5): Comparison => ({ tick: 1, with: side(a, sa), without: side(b, sb), ticks: [], popWith: [], popWithout: [] });
  it('says more, fewer, about the same, and nobody left on either side', () => {
    expect(verdict(c(1240, 1000), 'what you did')).toBe('240 more creatures live here than would without what you did.');
    expect(verdict(c(101, 100), 'that')).toBe('About as many creatures live here as would without that.');
    expect(verdict(c(0, 50), 'your plague')).toBe('Nobody is left here. Without your plague, 50 creatures would be alive.');
    expect(verdict(c(1, 0), 'that')).toBe('Without that, nobody would be left. Here 1 creature is alive.');
  });
  it('mentions genes only once they clearly differ', () => {
    expect(geneVerdict(c(10, 10, 0.5, 0.52))).toBe('');
    expect(geneVerdict(c(10, 10, 0.41, 0.48))).toBe('Average genes differ: speed 41 instead of 48 (from 0 to 100).');
    // an average of a handful, or of nobody, says nothing
    expect(geneVerdict(c(9, 300, 0.41, 0.48))).toBe('');
    expect(geneVerdict(c(300, 0, 0.41, 0.48))).toBe('');
  });
});
