// "Would it happen again?": the experiment repeated in other worlds. The numbers and sentences, and that a
// repeated run is the same run the app itself would make with that seed.
import { describe, expect, it } from 'vitest';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { GENES } from '../src/sim/types';
import type { GeneName, InterventionRecord } from '../src/sim/types';
import { GENE_WORLDS, type LabRun, OUTCOMES, addsCreatures, anyClear, bandOf, changesText, geneHere, geneReading, geneRows, geneText, labCsv, labSeeds, labVerdict, median, pointsOf, signChance, steered } from '../src/ui/lab-data';
import { LAB_EVERY, pointCollector } from '../src/ui/lab-run';

const alive = OUTCOMES.find((o) => o.id === 'alive')!;
const starved = OUTCOMES.find((o) => o.id === 'starvation')!;

/** A run with the given populations; `end` holds gene averages at its end (0.5 at the start and otherwise). */
const run = (group: LabRun['group'], seed: number, pops: number[], end: Partial<Record<GeneName, number>> = {}, begin: Partial<Record<GeneName, number>> = {}): LabRun => ({
  group,
  seed,
  points: pops.map((population, i) => ({
    tick: i * LAB_EVERY,
    population,
    births: i * 2,
    added: 0,
    deaths: i,
    byCause: { starvation: i },
    tribes: 3,
    infected: 0,
    genes: population ? GENES.map((g) => (i === pops.length - 1 ? (end[g] ?? begin[g] ?? 0.5) : (begin[g] ?? 0.5))) : [],
  })),
});
const seeds = (n: number) => [...Array(n).keys()];

describe('repeated worlds', () => {
  it('luck: the sign test knows how surprising it is when most worlds agree', () => {
    expect(signChance(10, 10)).toBeCloseTo(2 / 1024, 6);
    expect(signChance(5, 10)).toBe(1);
    expect(signChance(9, 10)).toBeCloseTo((2 * 11) / 1024, 6);
    expect(signChance(1, 10)).toBeCloseTo(signChance(9, 10), 12);
    expect(signChance(0, 0)).toBe(1);
    // the smallest choice on offer can come out clear, five worlds never could
    expect(signChance(5, 5)).toBeGreaterThan(0.05);
    expect(signChance(6, 6)).toBeLessThan(0.05);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(labSeeds(4294967295, 2)).toEqual([0, 1]);
  });

  it('leads with the size, says how sure it is, and only judges when every planned world is done', () => {
    const same = seeds(10).flatMap((s) => [run('plain', s, [100, 100]), run('mine', s, [100, s === 3 ? 105 : 40 + s])]);
    const v = labVerdict(same, alive, 50, 'day 9', true);
    expect(v.text).toBe('With your changes there were fewer creatures alive on day 9 in 9 of 10 other worlds, typically 54 fewer (from 60 fewer to 5 more). Luck alone would hardly do that.');
    expect(v.test).toBe('Sign test over 10 pairs of worlds: p = 0.021.');
    const early = labVerdict(same, alive, 50, 'day 9', false);
    expect(early.text).toMatch(/^So far: with your changes/);
    expect(early.text).not.toContain('Luck');
    expect(early.test).toBe('');
    // a run whose twin is still missing does not count
    expect(labVerdict([...same, run('mine', 99, [100, 500])], alive, 50, 'day 9', true).text).toContain('9 of 10');
  });

  it('judges a small loss as it judges a small gain', () => {
    const by = (step: number) => labVerdict(seeds(20).flatMap((s) => [run('plain', s, [100, 100]), run('mine', s, [100, 100 + (s < 10 ? step : 0)])]), alive, 50, 'day 9', true).text;
    expect(by(1)).toBe('No clear difference. With your changes there were fewer creatures alive on day 9 in 0 of 20 other worlds and more in 10, typically no difference (from no difference to 1 more). What you saw in this world may have been luck.');
    expect(by(-1)).toBe('No clear difference. With your changes there were fewer creatures alive on day 9 in 10 of 20 other worlds and more in 0, typically no difference (from 1 fewer to no difference). What you saw in this world may have been luck.');
  });

  it('says "no clear difference", never "no effect", and leaves ties out of the test', () => {
    const mixed = seeds(10).flatMap((s) => [run('plain', s, [100, 100]), run('mine', s, [100, s % 2 ? 90 : 110])]);
    expect(labVerdict(mixed, alive, 50, 'day 9', true).text).toMatch(/^No clear difference\. .* fewer creatures alive on day 9 in 5 of 10 other worlds and more in 5, typically no difference/);
    const ties = seeds(10).flatMap((s) => [run('plain', s, [100, 100]), run('mine', s, [100, s < 5 ? 100 : 80])]);
    expect(labVerdict(ties, alive, 50, 'day 9', true).test).toContain('over 5 pairs');
    expect(labVerdict(ties, alive, 50, 'day 9', true).text).toMatch(/^No clear difference/);
    const none = seeds(6).flatMap((s) => [run('plain', s, [100, 100]), run('mine', s, [100, 100])]);
    expect(labVerdict(none, starved, 50, 'day 9', true).text).toBe('Your changes made no difference to the number of deaths of hunger by day 9 in any of the 6 other worlds.');
  });

  it('worlds where everybody died are counted and named', () => {
    const r = seeds(6).flatMap((s) => [run('plain', s, [100, 100]), run('mine', s, [100, s < 2 ? 0 : 50])]);
    expect(labVerdict(r, alive, 0, 'day 9', true).text).toContain('Everyone had died in 2 of the worlds with your changes and in none of the untouched ones.');
    expect(geneRows(r).every((g) => g.mine === null || g.mine.of === 4)).toBe(true);
    const lines = labCsv(r, 'fittest', 'day 2: meteor', (t) => t / 600 + 1, 600).trim().split('\r\n');
    const dead = lines.filter((l) => l.includes('with changes')).map((l) => l.split(','))[1];
    expect(dead[lines[0].split(',').indexOf('population')]).toBe('0');
    expect(dead.at(-1)).toBe('');
  });

  it('places this world among the others when nothing was changed', () => {
    const others = [60, 80, 70, 0].map((p, i) => run('plain', i, [100, p]));
    expect(labVerdict(others, alive, 75, 'day 4', true).text).toBe('This world had 75 creatures alive on day 4. 4 other islands with the same rules had 0 to 80, typically 65. So this world is nothing unusual. In 1 of them everyone had died.');
    expect(labVerdict(others, alive, 200, 'day 4', true).text).toContain('200 creatures alive on day 4, more than in any of the others.');
    // the world on screen is not that old yet
    expect(labVerdict(others, alive, null, 'day 20', true).text).toBe('4 other islands with the same rules had 0 to 80, typically 65 creatures alive on day 20.');
    expect(bandOf(others, alive)).toEqual({ ticks: [0, 150], mid: [100, 65], lo: [100, 0], hi: [100, 80] });
  });

  it('tells selection from chance: corrected for looking at all genes at once, with the neutral gene as yardstick', () => {
    const drift = (s: number) => (s % 2 ? 0.54 : 0.46);
    const all = geneRows(seeds(10).map((s) => run('plain', s, [100, 90], { speed: 0.56 + s / 1000, hue: drift(s) })));
    // every gene has its row, the clear ones first and the neutral one last
    expect(all.map((r) => r.gene)).toEqual(['speed', 'size', 'perception', 'metabolism', 'aggression', 'sociability', 'altruism', 'fertility', 'longevity', 'immunity', 'efficiency', 'hue']);
    expect(all[0].plain).toMatchObject({ same: 10, of: 10, clear: true });
    expect(geneText(all[0], 'plain')).toBe('+6 in all 10');
    expect(geneText(all[11], 'plain')).toBe('\u22124 to +4');
    expect(anyClear(all)).toBe(true);
    const named = (g: Partial<Record<GeneName, number>>[]) => {
      const rows = geneRows(g.map((x, s) => run('plain', s, [100, 90], { hue: drift(s), ...x })));
      expect(rows).toHaveLength(GENES.length);
      return rows.filter((r) => anyClear([r])).map((r) => r.gene);
    };
    // 9 of 10 is clear for one number chosen before, but not for the best of eleven genes
    expect(named(seeds(10).map((s) => ({ speed: s ? 0.56 : 0.45 })))).toEqual([]);
    // steady but smaller than what chance does to the neutral gene: no finding
    expect(named(seeds(10).map(() => ({ speed: 0.52 })))).toEqual([]);
    // too few worlds to judge a single gene at all
    expect(GENE_WORLDS).toBe(9);
    expect(named(seeds(6).map(() => ({ speed: 0.7 })))).toEqual([]);
    // a gene that began at the end of its scale is marked: mutation alone pushes it inward
    expect(geneRows(seeds(10).map((s) => run('plain', s, [100, 90], { speed: 0.12, hue: drift(s) }, { speed: 0.05 })))[0]).toMatchObject({ gene: 'speed', edge: true });
    // but only where a move is claimed, and never the neutral gene: its row has no place for the mark
    expect(geneRows(seeds(10).map((s) => run('plain', s, [100, 90], { speed: 0.06, hue: 0.12 }, { speed: 0.05, hue: 0.05 }))).some((r) => r.edge)).toBe(false);
  });

  it('says when the changes themselves steered evolution, world by world', () => {
    const r = seeds(10).flatMap((s) => [run('plain', s, [100, 90], { aggression: 0.5 + s / 100 }), run('mine', s, [100, 60], { aggression: 0.38 + s / 100 })]);
    expect(steered(geneRows(r))).toMatch(/^With your changes the average .+ ended 12 lower \(of 100\) than without, in all 10 worlds\.$/);
    expect(steered(geneRows(seeds(10).flatMap((s) => [run('plain', s, [100, 90]), run('mine', s, [100, 60])])))).toBe('');
  });

  it('does not call it selection when a whole people gained or lost: then the neutral gene moves too', () => {
    const drift = (s: number) => (s % 2 ? 0.54 : 0.46);
    const chance = geneRows(seeds(10).map((s) => run('plain', s, [100, 90], { speed: 0.6, hue: drift(s) })));
    expect(geneReading(chance)).toBe(
      'What moves the same way in nearly every world is natural selection at work. Nothing selects for the color marker gene, so its range shows what chance alone can do. Where another trait shows a range, too few worlds agreed, or it moved no further than the color marker typically does.',
    );
    // creatures the user adds bring genes of their own: that is no selection
    const more = seeds(10).flatMap((s) => [run('plain', s, [100, 90], { hue: drift(s) }), run('mine', s, [100, 160], { speed: 0.7, hue: drift(s) })]);
    expect(addsCreatures(more)).toBe(false);
    for (const r of more) if (r.group === 'mine') r.points[1].added = 60;
    expect(addsCreatures(more)).toBe(true);
    const brought = /^What moves the same way in nearly every untouched world is natural selection at work\. .+ so its range there shows .+ With your changes, the creatures you added count as well: they came with genes of their own/;
    expect(geneReading(geneRows(more), true)).toMatch(brought);
    // their color too: then no group "gained ground" in those worlds
    const colored = geneRows(more.map((r) => (r.group === 'plain' ? r : { ...run('mine', r.seed, [100, 160], { speed: 0.7, hue: 0.62 }) })));
    expect(geneReading(colored, true)).toMatch(brought);
    expect(geneReading(colored, true)).toMatch(/their own, their color included\.$/);
    const group = geneRows(seeds(10).flatMap((s) => [run('plain', s, [100, 90], { hue: drift(s) }), run('mine', s, [100, 60], { aggression: 0.57, hue: 0.47 })]));
    expect(geneReading(group)).toMatch(/^Even the .+ gene moved the same way nearly everywhere with your changes.+ Where another trait shows a range, .+ typically does\.$/);
    expect(geneReading(group)).not.toContain('natural selection');
    // what is not clear shows its range, not a direction
    expect(geneText(group.find((r) => r.gene === 'aggression')!, 'plain')).toBe('0');
    expect(geneText(group.find((r) => r.gene === 'hue')!, 'mine')).toBe('\u22123');
  });

  it('a repeated run is the run the app makes with that seed and those changes, point by point, and its books balance', () => {
    const scenario = findScenario('fittest')!;
    const replay: InterventionRecord[] = [{ tick: 40, intervention: { kind: 'disaster', disaster: 'meteor', x: 400, y: 300, radius: 120, intensity: 1, duration: 0 } }];
    const make = () => Simulation.create({ scenario, seed: 77, config: { disasterRate: 0 }, replay });
    const a = make();
    const c = pointCollector();
    while (a.tick <= 750) {
      a.step();
      c.add(a.state.stats.samples[a.state.stats.samples.length - 1]);
    }
    const b = make();
    b.run(751);
    expect(c.points.map((p) => p.tick)).toEqual([0, 150, 300, 450, 600, 750]);
    expect(pointsOf(b.state.stats.samples)).toEqual(c.points);
    expect(c.points[5].population).toBe(b.state.stats.samples.at(-1)!.population);
    for (const p of c.points) expect(p.population).toBe(c.points[0].population - c.points[0].births - c.points[0].added + c.points[0].deaths + p.births + p.added - p.deaths);
    const what = changesText(replay, (t) => t / 600 + 1);
    expect(what).toBe('day 1: meteor');
    const lines = labCsv([{ group: 'mine', seed: 77, points: c.points }], 'fittest', what, (t) => t / 600 + 1, 600).trim().split('\r\n');
    expect(lines[0]).toMatch(/^experiment,seed,group,change,tick,day,population,births_total,added_total,deaths_total,/);
    // one row per day, and one for the last moment
    expect(lines.slice(1).map((l) => l.split(',')[4])).toEqual(['0', '600', '750']);
    expect(new Set(lines.map((l) => l.split(',').length)).size).toBe(1);
  });

  it('names the changes as the comparison does, and fills the column of this world once its day is reached', () => {
    const at = (seed: number, group: LabRun['group'], population: number, speed = 0.5): LabRun => ({ group, seed, points: [0, 150].map((tick) => ({ tick, population, births: 0, added: 0, deaths: 0, byCause: {}, tribes: 1, infected: 0, genes: [tick ? speed : 0.5, ...Array(10).fill(0.5)] })) as LabRun['points'] });
    const runs = [1, 2, 3, 4, 5, 6].flatMap((s) => [at(s, 'plain', 100), at(s, 'mine', 300 + s)]);
    expect(labVerdict(runs, OUTCOMES[0], null, 'day 5', true, 'the 152 creatures you added on day 4').text).toMatch(/^With the 152 creatures you added on day 4 there were more creatures alive on day 5 in all 6 other worlds/);
    const here = at(9, 'plain', 100, 0.62).points;
    expect(geneHere(here, 150, GENES[0])).toBe('+12');
    expect(geneHere(here, 300, GENES[0])).toBe('');
    const group = (tick: number): InterventionRecord => ({ tick, intervention: { kind: 'spawn', x: 1, y: 1, radius: 20, count: 76 } });
    expect(changesText([group(590), group(590)], (t) => t / 600 + 1)).toBe('day 1.9: added creatures (152)'); // late on day 1 is not day 2
  });

  it('names the changes: values of rules, one entry per brush stroke', () => {
    const at = (tick: number, intervention: InterventionRecord['intervention']): InterventionRecord => ({ tick, intervention });
    const log = [
      at(600, { kind: 'setConfig', patch: { foodRegen: 0.3 } }),
      at(900, { kind: 'addFood', x: 1, y: 1, radius: 20, amount: 1, stroke: 5 } as InterventionRecord['intervention']),
      at(901, { kind: 'addFood', x: 2, y: 1, radius: 20, amount: 1, stroke: 5 } as InterventionRecord['intervention']),
      at(1200, { kind: 'disaster', disaster: 'drought', x: 0, y: 0, radius: 0, intensity: 1, duration: 600 }),
    ];
    expect(changesText(log, (t) => t / 600 + 1)).toMatch(/^day 2: .+ 0\.3; day 2\.5: added food; day 3: drought \(whole map\)$/);
  });
});
