/**
 * What the app may call evolution (src/sim/change.ts): where a comparison starts, how far luck alone moves an
 * average, and whether a change happened inside the tribes or in the mix of tribes.
 */
import { describe, expect, it } from 'vitest';
import type { Simulation } from '../src/sim/simulation';
import { baselineIndex, driftSpread, geneChanges, geneShift, mixReason, sinceText, tribeMix } from '../src/sim/change';
import { G, GENE_COUNT, NONE, type LineageRecord, type StatsSample, type TribeId } from '../src/sim/types';

const sample = (tick: number, population: number, added = 0): StatsSample => ({ tick, population, added, births: 0, deaths: 0 }) as unknown as StatsSample;
const world = (over: Record<string, unknown>) => ({ config: { dayLength: 600 }, state: { tribes: [], lineage: [], ...over } }) as unknown as Simulation;

describe('since when', () => {
  it('compares with the founders, or with the moment after the last large addition, and says so', () => {
    const few = [sample(0, 100), sample(600, 120, 2), sample(1200, 130, 3)];
    expect(baselineIndex(few)).toBe(0);
    expect(sinceText(world({}), few, 0)).toBe('day 1');
    const many = [sample(0, 100), sample(1200, 320, 200), sample(1800, 330, 1)];
    expect(baselineIndex(many)).toBe(1);
    expect(sinceText(world({}), many, 1)).toBe('day 3, when 200 creatures were added');
    // small additions that add up count from where they pass the limit together
    const drip = [sample(0, 100), ...Array.from({ length: 10 }, (_, i) => sample(600 * (i + 1), 100, 1))];
    expect(baselineIndex(drip)).toBe(5);
    expect(sinceText(world({}), drip, 5)).toBe('day 6, when creatures were added');
    expect(baselineIndex([])).toBe(0);
  });
});

describe('how far luck alone goes', () => {
  /** `n` unrelated founders, then generations of as many children; `families` pairs have all of them. */
  const tree = (n: number, generations: number, families: number) => {
    const lin: Partial<LineageRecord>[] = [];
    let id = 0;
    let alive = Array.from({ length: n }, () => lin.push({ id: id++, parents: [NONE, NONE], birthTick: 0, deathTick: -1 }) - 1);
    for (let g = 1; g <= generations; g++) {
      const next: number[] = [];
      for (let i = 0; i < n; i++) {
        const f = (i % families) * 2;
        next.push(lin.push({ id: id++, parents: [lin[alive[f]].id!, lin[alive[f + 1]].id!], birthTick: g * 100, deathTick: -1 }) - 1);
      }
      for (const i of alive) lin[i].deathTick = g * 100;
      alive = next;
    }
    return world({ lineage: lin });
  };

  it('nobody born, nobody dead: averages cannot move', () => {
    expect(driftSpread(tree(50, 0, 25), 0)).toBe(0);
  });

  it('is larger the fewer families have the children, and with every generation', () => {
    const even = driftSpread(tree(100, 1, 50), 0)!;
    const few = driftSpread(tree(100, 1, 5), 0)!;
    const long = driftSpread(tree(100, 4, 50), 0)!;
    // two children from each of 50 pairs: the average moves by sqrt(2 * 1/4 / 100) = 0.07 standard deviations
    expect(even).toBeGreaterThan(0.055);
    expect(even).toBeLessThan(0.09);
    expect(few).toBeGreaterThan(3 * even);
    expect(long).toBeGreaterThan(1.5 * even);
    expect(driftSpread(tree(100, 1, 5), 0)).toBe(few); // the same world, the same answer
  });

  it('says so when the family tree has gaps', () => {
    const sim = tree(20, 2, 10);
    sim.state.lineage.splice(5, 1);
    expect(driftSpread(sim, 0)).toBeNull();
  });

  it('decides what is called a change, by the whole points a table shows', () => {
    const means = (speed: number) => new Array<number>(GENE_COUNT).fill(0.5).map((v, i) => (i === G.speed ? speed : v));
    const std = new Array<number>(GENE_COUNT).fill(0.2);
    const a = { population: 400, geneMeans: means(0.5), geneStd: std };
    const b = { population: 400, geneMeans: means(0.6), geneStd: std }; // half a standard deviation
    expect(geneChanges(a, b, { luck: 0.1 }).map((c) => c.gene)).toEqual(['speed']);
    expect(geneChanges(a, b, { luck: 0.2 })).toEqual([]); // luck alone does that easily
    expect(geneShift(a, b, G.speed, { luck: 0.2 })).toMatchObject({ points: 10, upTo: 12, clear: false });
    expect(geneShift(a, b, G.speed, { luck: 0.15 })).toMatchObject({ points: 10, upTo: 9, clear: true });
    // the change is the difference of the two averages shown, and one point is never a finding
    const at = (speed: number) => ({ population: 4000, geneMeans: means(speed), geneStd: std });
    expect(geneShift(at(0.454), at(0.496), G.speed, { luck: 0.07 })).toMatchObject({ points: 5, upTo: 4, clear: true });
    expect(geneShift(at(0.446), at(0.484), G.speed, { luck: 0.07 })).toMatchObject({ points: 3, upTo: 4, clear: false });
    expect(geneShift(at(0.5), at(0.51), G.speed, { luck: 0.001 })).toMatchObject({ points: 1, upTo: 1, clear: false });
    // two groups side by side (a tribe and the others) differ by the luck of the draw
    expect(geneShift(a, b, G.speed)!.chance).toBeCloseTo(3 * 0.2 * Math.sqrt(2 / 400));
  });
});

describe('inside the tribes, or the mix of tribes', () => {
  const genes = (aggression: number) => new Array<number>(GENE_COUNT).fill(0.5).map((v, i) => (i === G.aggression ? aggression : v));
  const row = (id: TribeId, n: number, aggression: number): [TribeId, number, number[]] => [id, n, genes(aggression)];
  const tribes = [
    { id: 1, name: 'Crimson Raiders', parentTribeId: NONE },
    { id: 2, name: 'Verdant Foragers', parentTribeId: NONE },
    { id: 7, name: 'Bron-folk', parentTribeId: 2 },
    { id: 9, name: 'Theklyal-ura', parentTribeId: 7 },
  ];
  const sim = world({ tribes });

  it('a tribe that shrinks moves the average although nobody changed, and is named', () => {
    // the raiders stay as aggressive as they were and go from half of everybody to 14%
    const m = tribeMix(tribes, [row(1, 150, 0.83), row(2, 150, 0.07)], [row(1, 50, 0.83), row(2, 107, 0.07), row(9, 200, 0.07)], G.aggression)!;
    expect(m.groups).toBe(2); // tribes that split off count with the tribe they came from
    expect(m.inside).toBeCloseTo(0);
    expect(m.mix).toBeCloseTo(0.07 + (50 / 357) * 0.76 - 0.45);
    expect(mixReason(sim, m)).toBe('the Crimson Raiders shrank from 50% to 14% of all creatures');
  });

  it('a tribe whose split-off tribes count with it is named together with them', () => {
    // 50 foragers, and 150 of a tribe that left them: without those the sentence would not fit the list of tribes
    const then = [row(1, 100, 0.4), row(2, 50, 0.9), row(NONE, 100, 0.4)];
    const m = tribeMix(tribes, then, [row(1, 50, 0.4), row(2, 50, 0.9), row(9, 150, 0.9), row(NONE, 50, 0.4)], G.aggression)!;
    expect(mixReason(sim, m)).toBe('the Verdant Foragers and the tribes that split from them grew from 20% to 67% of all creatures');
    const alone = tribeMix(tribes, then, [row(1, 50, 0.4), row(2, 200, 0.9), row(NONE, 50, 0.4)], G.aggression)!;
    expect(mixReason(sim, alone)).toBe('the Verdant Foragers grew from 20% to 67% of all creatures');
  });

  it('a change inside the tribes has no such reason, and both parts always add up', () => {
    const m = tribeMix(tribes, [row(1, 100, 0.8), row(2, 100, 0.2)], [row(1, 90, 0.6), row(2, 130, 0.05)], G.aggression)!;
    expect(m.inside + m.mix).toBeCloseTo((90 * 0.6 + 130 * 0.05) / 220 - 0.5);
    expect(m.mix / (m.inside + m.mix)).toBeLessThan(0.5);
    expect(mixReason(sim, m)).toBeNull();
    expect(mixReason(sim, null)).toBeNull();
  });

  it('several reasons become one sentence with the tribes behind it', () => {
    const shrank = tribeMix(tribes, [row(1, 150, 0.8), row(2, 150, 0.1)], [row(1, 50, 0.8), row(2, 150, 0.1)], G.aggression);
    // of four tribes that differ, none explains more than half
    const many = tribeMix([], [row(1, 100, 0.9), row(2, 100, 0.8), row(3, 100, 0.2), row(4, 100, 0.1)], [row(1, 50, 0.9), row(2, 50, 0.8), row(3, 150, 0.2), row(4, 150, 0.1)], G.aggression);
    expect(mixReason(sim, many)).toBe('some tribes grew while others shrank');
    expect(mixReason(sim, shrank, many)).toBe('some tribes grew while others shrank (the Crimson Raiders from 50% to 25% of all creatures)');
    expect(mixReason(sim, shrank, shrank, null)).toBe('the Crimson Raiders shrank from 50% to 25% of all creatures');
  });

  it('loners are a group of their own, and tribes they found later count with them', () => {
    const m = tribeMix([{ id: 5, parentTribeId: NONE }], [row(NONE, 60, 0.4), row(1, 60, 0.4)], [row(5, 100, 0.4), row(1, 20, 0.4)], G.aggression)!;
    expect(m.groups).toBe(2);
    const all = tribeMix([{ id: 5, parentTribeId: NONE }], [row(NONE, 60, 0.4)], [row(5, 100, 0.7)], G.aggression)!;
    expect(all.groups).toBe(1); // nothing to tell apart: everything happened inside
    expect(all.inside).toBeCloseTo(0.3);
    expect(mixReason(sim, all)).toBeNull();
  });

  it('one rule wherever a change came from: larger than chance, and then named with its reason', () => {
    const at = (rows: [TribeId, number, number[]][]) => {
      const n = rows.reduce((s, r) => s + r[1], 0);
      const mean = rows.reduce((s, r) => s + (r[1] / n) * r[2][G.aggression], 0);
      const between = rows.reduce((s, r) => s + (r[1] / n) * (r[2][G.aggression] - mean) ** 2, 0);
      return { population: n, geneMeans: genes(mean), geneStd: new Array<number>(GENE_COUNT).fill(Math.sqrt(between + 0.05 ** 2)) };
    };
    const then = [row(1, 150, 0.83), row(2, 150, 0.07)];
    const look = (now: [TribeId, number, number[]][]) => geneChanges(at(then), at(now), { luck: 0.1, mix: (i) => tribeMix(tribes, then, now, i) });
    // the raiders shrink from a half to 14% of everybody: far more than luck with single creatures explains
    expect(look([row(1, 50, 0.83), row(2, 307, 0.07)])).toMatchObject([{ gene: 'aggression', points: -27, upTo: 10, source: 'mix' }]);
    // from a half to 40%: the same reason, but no more than chance
    expect(look([row(1, 120, 0.83), row(2, 180, 0.07)])).toEqual([]);
    // both tribes changed as well: a good part of it from each, or mostly inside
    expect(look([row(1, 120, 0.7), row(2, 180, 0)])[0].source).toBe('both');
    expect(look([row(1, 145, 0.6), row(2, 155, 0)])[0].source).toBe('tribes');
  });
});
