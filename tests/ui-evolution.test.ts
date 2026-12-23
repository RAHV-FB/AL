/**
 * The Overview's "How they're changing" headline (src/ui/evolution.ts) and the gene colour scale of the
 * "Color by gene" map layer (src/render/geneLayer.ts): plain sentences, only clear changes, deterministic.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { SCENARIOS } from '../src/sim/presets';
import { G, GENE_COUNT, NONE, type StatsSample } from '../src/sim/types';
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

/** Just enough of a Simulation for describeEvolution: samples, living agents with a generation, tribes, a day length. */
function fakeSim(samples: StatsSample[], alive: number, maxGen: number, tribes: string[] = []): Simulation {
  const agents = Array.from({ length: alive }, (_, i) => ({ alive: true, generation: i === 0 ? maxGen : 0 }));
  const state = { tick: samples.length ? samples[samples.length - 1].tick : 0, stats: { samples }, agents, lineage: [], tribes: tribes.map((name, i) => ({ id: i + 1, name, parentTribeId: NONE })) };
  return { state, config: { dayLength: 600 } } as unknown as Simulation;
}

/** A sample of a world with tribes: members and gene means (0.5 where nothing is said) of tribe 1, 2, ... */
function tribeSample(tick: number, rows: [number, Partial<Record<keyof typeof G, number>>][], sd = 0.05): StatsSample {
  const n = rows.reduce((s, [k]) => s + k, 0);
  const s = sample(tick, n, {}, sd);
  const genes = rows.map(([, over]) => sample(tick, 1, over).geneMeans);
  for (let i = 0; i < GENE_COUNT; i++) {
    const mean = rows.reduce((m, [k], t) => m + (k / n) * genes[t][i], 0);
    const between = rows.reduce((v, [k], t) => v + (k / n) * (genes[t][i] - mean) ** 2, 0);
    s.geneMeans[i] = mean;
    s.geneStd[i] = Math.sqrt(sd * sd + between);
  }
  s.byTribe = rows.map(([k], t) => [t + 1, k, genes[t]]);
  return s;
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
    // the numbers are there all the same, and say that nothing is larger than chance
    expect(e.rows).toHaveLength(GENE_COUNT);
    expect(e.rows.some((r) => r.clear)).toBe(false);
    expect(e.notes[0]).toMatch(/One rule holds for every gene: .+ So far none is\.$/);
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

  it('says when only the mix of tribes changed: nobody became more peaceful, the raiders shrank', () => {
    const raiders = { aggression: 0.83, hue: 0.2 };
    const foragers = { aggression: 0.07, hue: 0.7 };
    const names = ['Crimson Raiders', 'Verdant Foragers'];
    const e = describeEvolution(fakeSim([tribeSample(0, [[150, raiders], [150, foragers]]), tribeSample(9000, [[50, raiders], [307, foragers]])], 357, 4, names));
    expect(e.text).toBe('Since day 1, creatures are more peaceful, mostly because the Crimson Raiders shrank from 50% to 14% of all creatures.');
    // everything in which the tribes differ moved with it, also what makes no difference
    expect(e.yardstick).toBe('For comparison: color, which makes no difference to survival, changed about as much, for the same reason.');
    expect(e.rows.filter((r) => r.clear).map((r) => r.gene)).toEqual(['aggression', 'hue']);
    expect(e.notes.some((n) => n.startsWith('A tribe that grows or shrinks takes all its genes with it, useful or not.'))).toBe(true);
    sentence(e.yardstick);
  });

  it('says when the tribes themselves changed, and tells the two apart in one sentence', () => {
    const names = ['Crimson Raiders', 'Verdant Foragers'];
    const inside = describeEvolution(fakeSim([tribeSample(0, [[150, {}], [150, {}]]), tribeSample(9000, [[160, { speed: 0.6 }], [150, { speed: 0.6 }]])], 310, 4, names));
    expect(inside.text).toBe('Since day 1, creatures are 13% faster. This happened mostly inside the tribes, not because some grew and others shrank.');
    expect(inside.yardstick).toBe('For comparison: color, which makes no difference to survival, changed far less.');
    const both = describeEvolution(
      fakeSim([tribeSample(0, [[150, { aggression: 0.83 }], [150, { aggression: 0.07 }]]), tribeSample(9000, [[50, { aggression: 0.83, speed: 0.6 }], [307, { aggression: 0.07, speed: 0.6 }]])], 357, 4, names),
    );
    expect(both.text).toBe(
      'Since day 1, creatures are 13% faster and more peaceful. They are more peaceful mostly because the Crimson Raiders shrank from 50% to 14% of all creatures. The change in speed happened mostly inside the tribes.',
    );
    sentence(both.text);
    // a good part from each: neither is called the reason
    const part = describeEvolution(fakeSim([tribeSample(0, [[150, { speed: 0.6 }], [150, { speed: 0.4 }]]), tribeSample(9000, [[220, { speed: 0.66 }], [100, { speed: 0.46 }]])], 320, 4, names));
    expect(part.text).toBe('Since day 1, creatures are 12% faster. Part of this happened inside the tribes, and part because some grew and others shrank.');
  });

  it('holds color next to what changed, without claiming more than the numbers show', () => {
    const yard = (hue: number) => describeEvolution(fakeSim([sample(30, 400), sample(3000, 400, { speed: 0.6, hue })], 400, 3)).yardstick;
    expect(yard(0.51)).toMatch(/changed far less\.$/);
    expect(yard(0.57)).toMatch(/changed less\.$/);
    expect(yard(0.38)).toMatch(/changed about as much, so part of this may be chance\.$/);
    // nothing to compare with while nothing has clearly changed
    expect(describeEvolution(fakeSim([sample(30, 400), sample(3000, 400, { hue: 0.7 })], 400, 3)).yardstick).toBe('');
  });

  it('gives the numbers behind the sentence for every gene: averages, the change, and what chance could do', () => {
    const e = describeEvolution(fakeSim([sample(30, 400), sample(3000, 400, { size: 0.4, speed: 0.51, immunity: 0.65 })], 400, 3));
    expect(e.rows.map((r) => r.gene)).toEqual(['immunity', 'size', 'speed', 'perception', 'metabolism', 'aggression', 'sociability', 'altruism', 'fertility', 'longevity', 'efficiency', 'hue']);
    expect(e.rows[1]).toMatchObject({ from: 50, to: 40, points: -10, upTo: 2, clear: true }); // 3 * 0.1 * sqrt(2 / 400) = 0.021
    expect(e.rows[1].sd).toBeCloseTo(-1);
    expect(e.rows[2]).toMatchObject({ from: 50, to: 51, points: 1, upTo: 2, clear: false });
    expect(e.notes[0]).toContain('The clear ones come first, and the sentence above names them.');
    // without a complete family tree luck is not measured, and nobody is told that it was
    expect(e.notes.join(' ')).toContain('The family tree of this world has gaps by now, so that was worked out from its births and deaths.');
    expect(e.notes.join(' ')).not.toMatch(/tribe that grows|comparison starts/);
  });

  it('starts after the last large addition of creatures and says so', () => {
    const added = { ...sample(1200, 300, { speed: 0.8, size: 0.45 }), added: 200 };
    const e = describeEvolution(fakeSim([sample(0, 100), sample(1170, 100), added, sample(3600, 300, { speed: 0.7, size: 0.45 })], 300, 3));
    expect(e.text).toBe('Since day 3, when 200 creatures were added, creatures are 9% slower.');
    expect(e.sinceDay).toBe(3);
    // what adding them did to the averages is told as such: a reader finds that jump in the charts and in the file
    expect(e.notes[1]).toBe('The comparison starts after 200 creatures were added on day 3. That alone changed the averages (speed from 50 to 80), and it is not evolution.');
    expect(describeEvolution(fakeSim([sample(0, 100), added], 300, 3)).text).toBe('No clear change yet since day 3, when 200 creatures were added. Give it a few days of births and deaths.');
  });

  it('too early or nobody alive', () => {
    expect(describeEvolution(fakeSim([], 10, 0)).text).toMatch(/^No clear change yet/);
    expect(describeEvolution(fakeSim([sample(30, 10)], 10, 0)).text).toMatch(/^No clear change yet/);
    // everyone has died: said as it is, with how far the family tree got
    const dead = describeEvolution(fakeSim([sample(30, 10), { ...sample(600, 4), maxGeneration: 3 }, sample(900, 0)], 0, 0));
    expect(dead.text).toBe('Everyone has died, so nothing is changing any more.');
    expect(dead.generation).toBe('Life here reached generation 3: 3 steps down the family tree from the first creatures.');
    expect(dead.yardstick).toBe('');
    expect(describeEvolution(fakeSim([sample(30, 10), sample(600, 1)], 1, 0)).text).toBe('Only one creature is alive: too few to tell how they are changing.');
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
