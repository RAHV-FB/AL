/**
 * The Overview's "How they're changing" headline (src/ui/evolution.ts) and the gene colour scale of the
 * "Color by gene" map layer (src/render/geneLayer.ts): plain sentences, only clear changes, deterministic.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { SCENARIOS } from '../src/sim/presets';
import { G, GENE_COUNT, type StatsSample } from '../src/sim/types';
import { describeEvolution, generationText, geneChanges } from '../src/ui/evolution';
import { GENE_STEPS, geneLayerIndex, geneScale, geneStep, isColorMarker } from '../src/render/geneLayer';

/** A stats sample with every gene at mean 0.5 and spread 0.1, with `over` gene means replaced. */
function sample(tick: number, population: number, over: Partial<Record<keyof typeof G, number>> = {}, sd = 0.1): StatsSample {
  const means = new Array<number>(GENE_COUNT).fill(0.5);
  for (const [k, v] of Object.entries(over)) means[G[k as keyof typeof G]] = v as number;
  return {
    tick,
    population,
    births: 0,
    deaths: 0,
    deathsByCause: { starvation: 0, old_age: 0, combat: 0, disease: 0, disaster: 0, removed: 0, smitten: 0 },
    avgHealth: 1,
    avgEnergy: 1,
    avgHunger: 0,
    avgAge: 0,
    totalFood: 0,
    avgFertility: 1,
    infected: 0,
    tribeCount: 0,
    meanGeneration: 0,
    maxGeneration: 0,
    geneMeans: means,
    geneStd: new Array<number>(GENE_COUNT).fill(sd),
    geneHist: [],
    tribePops: [],
    roles: { none: 0, forager: 0, warrior: 0, caretaker: 0, explorer: 0 },
    actions: {},
    fights: 0,
    shares: 0,
  };
}

/** Just enough of a Simulation for describeEvolution: samples, living agents with a generation, a day length. */
function fakeSim(samples: StatsSample[], alive: number, maxGen: number): Simulation {
  const agents = Array.from({ length: alive }, (_, i) => ({ alive: true, generation: i === 0 ? maxGen : 0 }));
  return { state: { tick: samples.length ? samples[samples.length - 1].tick : 0, stats: { samples }, agents }, config: { dayLength: 600 } } as unknown as Simulation;
}

const sentence = (t: string) => {
  expect(t, t).toMatch(/^[A-Z]/);
  expect(t, t).toMatch(/[.!?]$/);
  expect(t, t).not.toMatch(/undefined|NaN|Infinity|[\u2012-\u2015]/);
};

describe('evolution headline', () => {
  it('no change: says so plainly', () => {
    const sim = fakeSim([sample(30, 100), sample(3000, 120, { speed: 0.505, size: 0.49 })], 120, 2);
    const e = describeEvolution(sim);
    expect(e.changes).toEqual([]);
    expect(e.text).toMatch(/^No clear change/);
    expect(e.parts.some((p) => p.gene)).toBe(false);
    sentence(e.text);
    expect(e.generation).toBe('The newest creatures are generation 2: the grandchildren of the first ones.');
  });

  it('a clear increase: names the trait in plain words with the trait change in percent', () => {
    // speed gene 0.5 -> 0.6: trait 0.5 + 1.7g goes 1.35 -> 1.52, i.e. 13% faster
    const sim = fakeSim([sample(30, 100), sample(3000, 150, { speed: 0.6 })], 150, 4);
    const e = describeEvolution(sim);
    expect(e.changes.map((c) => c.gene)).toEqual(['speed']);
    expect(e.changes[0].pct).toBe(13);
    expect(e.text).toBe('Since day 1, creatures are 13% faster.');
    expect(e.parts.find((p) => p.gene === 'speed')?.text).toBe('13% faster');
    expect(e.generation).toContain('great-great-grandchildren');
  });

  it('mixed changes: strongest first, "are" phrases merged, behaviour in words, at most three named', () => {
    const sim = fakeSim(
      [sample(30, 200), sample(6000, 200, { speed: 0.6, size: 0.44, aggression: 0.35, perception: 0.62, fertility: 0.57, sociability: 0.505 })],
      200,
      3,
    );
    const e = describeEvolution(sim);
    // effect sizes: aggression 1.5, perception 1.2, speed 1.0, size 0.6, fertility 0.7; sociability is noise
    expect(e.changes.map((c) => c.gene)).toEqual(['aggression', 'perception', 'speed', 'fertility', 'size']);
    expect(e.text).toBe('Since day 1, creatures are more peaceful and 13% faster, and see 17% further. 2 other traits have changed less.');
    sentence(e.text);
    expect(e.parts.filter((p) => p.gene).map((p) => p.gene)).toEqual(['aggression', 'speed', 'perception']);
    expect(e.changes.find((c) => c.gene === 'size')!.phrase).toBe('are 5% smaller');
  });

  it('a shift inside the sampling noise of a small population is not a change', () => {
    // 0.08 is 0.8 spreads, but with 6 creatures 3 standard errors are about 0.17
    expect(geneChanges(sample(30, 6), sample(3000, 6, { speed: 0.58 }))).toEqual([]);
    expect(geneChanges(sample(30, 600), sample(3000, 600, { speed: 0.58 })).map((c) => c.gene)).toEqual(['speed']);
  });

  it('never mentions the neutral color marker gene', () => {
    expect(geneChanges(sample(30, 500), sample(3000, 500, { hue: 0.9 }))).toEqual([]);
  });

  it('too early or nobody alive', () => {
    expect(describeEvolution(fakeSim([], 10, 0)).text).toMatch(/^No clear change yet/);
    expect(describeEvolution(fakeSim([sample(30, 10)], 10, 0)).text).toMatch(/^No clear change yet/);
    expect(describeEvolution(fakeSim([sample(30, 10), sample(600, 0)], 0, 0)).text).toMatch(/^Too few creatures/);
    expect(generationText(0, 10)).toMatch(/^Only the first creatures/);
    expect(generationText(7, 10)).toBe('The newest creatures are generation 7: 7 steps down the family tree from the first ones.');
  });

  it('is deterministic on a real run', () => {
    const sc = SCENARIOS.find((s) => s.id === 'fittest')!;
    const run = () => {
      const sim = Simulation.create({ scenario: sc, seed: 11 });
      sim.run(sim.config.dayLength);
      return describeEvolution(sim);
    };
    const a = run();
    const b = run();
    expect(a).toEqual(b);
    sentence(a.text);
    sentence(a.generation);
  }, 240_000);
});

describe('gene color scale', () => {
  it('spans the founders ± 2 spreads, inside 0..1, and maps values to steps', () => {
    const sim = { state: { stats: { samples: [sample(30, 100, { speed: 0.5 }, 0.1)] } } } as unknown as Simulation;
    const [lo, hi] = geneScale(sim, G.speed);
    expect(lo).toBeCloseTo(0.3);
    expect(hi).toBeCloseTo(0.7);
    expect(geneStep(0.0, lo, hi)).toBe(0);
    expect(geneStep(0.5, lo, hi)).toBe(Math.floor(GENE_STEPS / 2));
    expect(geneStep(1, lo, hi)).toBe(GENE_STEPS - 1);
    // a founder mean near the edge keeps the full width
    const edge = { state: { stats: { samples: [sample(30, 100, { size: 0.05 }, 0.1)] } } } as unknown as Simulation;
    expect(geneScale(edge, G.size)).toEqual([0, expect.closeTo(0.4)]);
    // no samples yet: the whole gene range
    expect(geneScale({ state: { stats: { samples: [] } } } as unknown as Simulation, 0)).toEqual([0, 1]);
  });

  it('shows every gene, the color marker as well; invalid indexes fall back to speed', () => {
    expect(geneLayerIndex(G.hue)).toBe(G.hue);
    expect(isColorMarker(G.hue) && !isColorMarker(G.speed)).toBe(true);
    expect(geneLayerIndex(GENE_COUNT)).toBe(G.speed);
    expect(geneLayerIndex(-1)).toBe(G.speed);
    expect(geneLayerIndex(undefined)).toBe(G.speed);
    expect(geneLayerIndex(G.size)).toBe(G.size);
  });
});
