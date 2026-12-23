/**
 * The history behind every chart and "since the start" (src/sim/stats.ts): it keeps its beginning for good, loses
 * no birth, death or addition when it is thinned, knows added creatures from born ones, keeps the books of an
 * epidemic, and has no averages for a world where nobody is alive.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { getScenario } from '../src/sim/presets';
import { deserializeState, serializeSim } from '../src/sim/persistence';
import { compactSamples, currentSummary, deriveAdded, emptyCauses, emptyRoles, mergeSamples, recentRates, takeSample } from '../src/sim/stats';
import { infect } from '../src/sim/disease';
import { LIMITS } from '../src/sim/constants';
import { GENE_COUNT, HIST_BINS, NONE, type StatsSample } from '../src/sim/types';
import { rollingRate } from '../src/ui/analytics';

const row = (tick: number, over: Partial<StatsSample> = {}): StatsSample => ({
  tick,
  population: 100,
  births: 1,
  deaths: 1,
  added: 0,
  deathsByCause: { ...emptyCauses(), old_age: over.deaths ?? 1 },
  avgHealth: 0.5,
  avgEnergy: 0.5,
  avgHunger: 0.5,
  avgAge: 100,
  totalFood: 1000,
  avgFertility: 0.5,
  infected: 0,
  tribeCount: 1,
  meanGeneration: 1,
  maxGeneration: 1,
  geneMeans: new Array<number>(GENE_COUNT).fill(0.5),
  geneStd: new Array<number>(GENE_COUNT).fill(0.1),
  geneHist: new Array<number>(GENE_COUNT * HIST_BINS).fill(10),
  tribePops: [[1, 100]],
  roles: { ...emptyRoles(), forager: 100 },
  actions: { rest: 100 },
  fights: 0,
  shares: 0,
  ...over,
});

const total = (s: StatsSample[], k: 'births' | 'deaths' | 'added') => s.reduce((a, x) => a + (x[k] ?? 0), 0);

describe('thinning a long history', () => {
  /** 200 days, thinned as it grows, like a real run. */
  const long = () => {
    const samples: StatsSample[] = [];
    const first = row(0, { geneMeans: new Array<number>(GENE_COUNT).fill(0.2) });
    for (let i = 0; i <= 4000; i++) {
      samples.push(i === 0 ? first : row(i * 30, { births: 1 + (i % 3), deaths: i % 2, added: i === 700 ? 200 : 0 }));
      if (samples.length > LIMITS.statSamples) compactSamples(samples, LIMITS.statSamples);
    }
    return { samples, first };
  };

  it('never touches the first row and the newest rows, and loses no birth, death or addition', () => {
    const { samples, first } = long();
    expect(samples.length).toBeLessThanOrEqual(LIMITS.statSamples);
    expect(samples[0]).toBe(first);
    for (let i = samples.length - 299; i < samples.length; i++) expect(samples[i].tick - samples[i - 1].tick).toBe(30);
    expect(total(samples, 'births')).toBe(1 + Array.from({ length: 4000 }, (_, i) => 1 + ((i + 1) % 3)).reduce((a, b) => a + b, 0));
    expect(total(samples, 'deaths')).toBe(1 + 2000);
    expect(total(samples, 'added')).toBe(200);
  });

  it('thins evenly: after 200 days no row covers more than half a day', () => {
    const { samples } = long();
    let widest = 0;
    for (let i = 1; i < samples.length; i++) widest = Math.max(widest, samples[i].tick - samples[i - 1].tick);
    expect(widest).toBeLessThanOrEqual(300);
  });

  it('works with a tiny limit too', () => {
    for (const cap of [2, 3, 4, 5, 9]) {
      const samples = Array.from({ length: 40 }, (_, i) => row(i * 30));
      const first = samples[0];
      const last = samples[39];
      compactSamples(samples, cap);
      expect(samples.length).toBeLessThanOrEqual(cap);
      expect(samples[0]).toBe(first);
      expect(samples[samples.length - 1].tick).toBe(last.tick);
      expect(total(samples, 'births')).toBe(40);
    }
  });

  it('draws no spike at the start of a rate, however much the first row covers', () => {
    // a save from before the first row was protected: its first row holds 41 days of one birth per 30 ticks
    const old = [row(24600, { births: 821 }), ...Array.from({ length: 60 }, (_, i) => row(24630 + i * 30))];
    const rate = rollingRate(old, (s) => s.births, 300, 600);
    expect(rate[0]).toBeCloseTo(20, 0);
    expect(Math.max(...rate)).toBeLessThan(25);
  });
});

describe('rows with nobody alive', () => {
  it('have missing averages, not zeros, and do not dilute their neighbors when merged', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 4 });
    sim.run(31);
    for (const a of [...sim.state.agents]) sim.killAgent(a, 'disaster');
    sim.run(30);
    const s = sim.state.stats.samples[sim.state.stats.samples.length - 1];
    expect(s.population).toBe(0);
    for (const v of [s.avgHealth, s.avgEnergy, s.avgHunger, s.avgAge, s.meanGeneration, ...s.geneMeans, ...s.geneStd]) expect(v).toBeNaN();
    expect(s.infected).toBe(0);
    expect(s.totalFood).toBeGreaterThan(0);
    const m = mergeSamples(row(30, { population: 10, avgHealth: 0.8 }), { ...s, tick: 60 }, 30, 30);
    expect(m.population).toBe(5);
    expect(m.avgHealth).toBeCloseTo(0.8);
    expect(m.geneMeans[0]).toBeCloseTo(0.5);
    expect(mergeSamples({ ...s, tick: 60 }, { ...s, tick: 90 }).geneMeans[0]).toBeNaN();
  });

  it('survive a save, and the zeros of an older save become missing values without counting as repairs', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 4 });
    sim.run(1);
    for (const a of [...sim.state.agents]) sim.killAgent(a, 'disaster');
    sim.run(30);
    const warnings: string[] = [];
    const last = (st: typeof sim.state) => st.stats.samples[st.stats.samples.length - 1];
    expect(last(deserializeState(serializeSim(sim), { warnings })).geneMeans[3]).toBeNaN();
    Object.assign(last(sim.state), { avgHealth: 0, geneMeans: new Array(GENE_COUNT).fill(0) });
    const loaded = last(deserializeState(serializeSim(sim), { warnings }));
    expect(loaded.avgHealth).toBeNaN();
    expect(loaded.geneMeans[3]).toBeNaN();
    expect(warnings).toEqual([]);
  });
});

describe('creatures that were added, not born', () => {
  const run = () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 9 });
    sim.run(40);
    sim.enqueue({ kind: 'spawn', x: 800, y: 500, count: 25, radius: 60, tribe: 'none' });
    sim.run(400);
    return sim;
  };

  it('are counted apart from births, and every row adds up', () => {
    const sim = run();
    const s = sim.state.stats.samples;
    expect(total(s, 'added')).toBe(25); // the 150 founders are not "added"
    for (let i = 1; i < s.length; i++) expect(s[i].population).toBe(s[i - 1].population + s[i].births + s[i].added! - s[i].deaths);
    // the rows that a comparison can start from, and the newest, know the genes of each tribe and of the loners
    expect(s.filter((x) => x.byTribe).map((x) => x.tick)).toEqual([0, 60, s[s.length - 1].tick]);
    expect(s[2].byTribe!.find(([id]) => id === NONE)![1]).toBeGreaterThanOrEqual(25);
    expect(s[0].byTribe!.reduce((a, [, n]) => a + n, 0)).toBe(s[0].population);
  });

  it('are worked out for a save made before they were counted', () => {
    const sim = run();
    const s = sim.state.stats.samples;
    const want = s.map((x) => x.added);
    for (const x of s) delete x.added;
    const warnings: string[] = [];
    const loaded = deserializeState(serializeSim(sim), { warnings });
    expect(loaded.stats.samples.map((x) => x.added)).toEqual(want);
    expect(warnings).toEqual([]);
    // a merged row holds an average population: nothing can be worked out from it
    const merged = [row(0), row(60, { population: 130 }), row(90, { population: 150 })].map((x) => ({ ...x, added: undefined }));
    deriveAdded(merged, 30);
    expect(merged.map((x) => x.added)).toEqual([0, undefined, undefined]);
  });
});

describe('the books of an epidemic', () => {
  it('count who caught it, who recovered and who is immune, and start again when nobody is ill', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 6, config: { diseaseVirulence: 0 } });
    sim.run(31);
    const ill = sim.state.agents.slice(0, 3);
    for (const a of ill) expect(infect(sim, a, 0.1)).toBe(true);
    expect(infect(sim, ill[0], 0.1)).toBe(false); // already ill: not a new case
    for (const a of ill) a.infection = 20;
    sim.run(5);
    expect(sim.state.epidemic).toMatchObject({ cases: 3, recovered: 0 });
    sim.run(26);
    const s = sim.state.stats.samples;
    const sum = (k: 'infections' | 'recoveries') => s.reduce((a, x) => a + (x[k] ?? 0), 0);
    const dead = ill.filter((a) => !a.alive).length;
    expect(sum('infections')).toBe(3);
    expect(sum('recoveries')).toBe(3 - dead);
    expect(s[s.length - 1].immune).toBe(3 - dead);
    expect(sim.state.epidemic).toMatchObject({ cases: 0, recovered: 0 }); // nobody is ill any more
  });

  it('are saved, and unknown for an epidemic under way in an older save', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 6 });
    sim.run(31);
    for (const a of sim.state.agents.slice(0, 5)) infect(sim, a, 0.3);
    expect(deserializeState(serializeSim(sim)).epidemic!.cases).toBe(5);
    delete sim.state.epidemic!.cases;
    delete sim.state.epidemic!.recovered;
    const old = deserializeState(serializeSim(sim)).epidemic!;
    expect(old.cases).toBeUndefined();
    delete sim.state.epidemic;
    sim.run(1);
    expect(sim.state.epidemic!.cases).toBeUndefined();
  });
});

describe('the summary of the moment', () => {
  it('rates count the first row from the start of the run', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 4 });
    sim.run(1);
    sim.state.stats.samples = [row(24600, { births: 820, deaths: 410 })];
    sim.state.stats.counters.births = sim.state.stats.counters.deaths = 0;
    sim.state.tick = 24600;
    const r = recentRates(sim, 600);
    expect(r.births).toBeCloseTo(20);
    expect(r.deaths).toBeCloseTo(10);
  });

  it('gives a new record made while paused its own tick', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 4 });
    sim.run(200);
    const before = currentSummary(sim);
    sim.enqueue({ kind: 'spawn', x: 800, y: 500, count: 100, radius: 60, tribe: 'none' });
    sim.applyPending();
    const s = currentSummary(sim);
    expect(s.peakPopulation).toBe(before.population + 100);
    expect(s.peakTick).toBe(sim.tick);
    expect(takeSample(sim).population).toBe(s.population);
  });
});
