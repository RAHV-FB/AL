/**
 * "Did it matter?": the world on screen next to its twin without the user's action. Both are read at the same
 * tick from the statistics samples; without an action the two are the same world, and the wording fits the numbers.
 */
import { describe, expect, it } from 'vitest';
import { simFromClone } from '../src/sim/persistence';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import type { Intervention, InterventionRecord } from '../src/sim/types';
import { compareRows, compareRuns, geneVerdict, verdict, whatYouDid, whenYouDid, type Comparison } from '../src/ui/compare';
import { copyState, History } from '../src/ui/history';
import { samplesNow } from '../src/ui/samples';

const parted = (act: boolean, at = 100) => {
  const mine = Simulation.create({ scenario: findScenario('eden')!, seed: 12345 });
  mine.run(at);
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
    const rows = compareRows(c, mine.state.tribes, twin.state.tribes);
    expect(rows[0]).toEqual({ label: 'Creatures', with: c.with.population, without: c.without.population });
    expect(rows.map((r) => r.label)).toContain(mine.state.tribes[0].name);
  });

  it('counts what the action did at once, also when it came at the very tick of a sample', () => {
    const { mine, twin } = parted(true, 120);
    const c = compareRuns(mine.state.stats.samples, twin.state.stats.samples, 120)!;
    const hit = mine.state.lineage.filter((r) => r.deathCause === 'disaster' && r.deathTick <= c.tick);
    expect(hit.some((r) => r.deathTick === 120), 'nobody was hit at once, so this proves nothing').toBe(true);
    expect(c.with.byCause.disaster).toBe(hit.length);
    expect(c.without.byCause.disaster ?? 0).toBe(0);
  });

  it('is null until both worlds have a sample after the parting', () => {
    const { mine, twin } = parted(false);
    expect(compareRuns(mine.state.stats.samples, twin.state.stats.samples, 190)).toBeNull();
    expect(compareRuns(mine.state.stats.samples, [], 100)).toBeNull();
  });
});

describe('what is left out', () => {
  /** A click while time stands still, as the app does it: the point for Undo first, then the change. */
  const click = (h: History, sim: Simulation, iv: Intervention) => {
    h.before(sim, iv, 0);
    sim.enqueue(iv);
    sim.applyPending();
  };
  const group = (x: number, count = 20): Intervention => ({ kind: 'spawn', x, y: 400, radius: 60, count, archetype: 'scout', newTribe: true }) as Intervention;

  it('two clicks at one moment are one change: the other world has neither, and an earlier one is in both', () => {
    const sim = Simulation.create({ scenario: findScenario('eden')!, seed: 12345 });
    const h = new History();
    h.start(sim);
    sim.run(60);
    click(h, sim, { kind: 'addFood', x: 300, y: 300, radius: 60, amount: 5 });
    sim.run(60);
    const before = copyState(sim);
    click(h, sim, group(400));
    click(h, sim, group(700));
    expect(h.undoPoint!.state.interventionLog).toHaveLength(2); // Undo takes back one click only
    const p = h.momentOf(h.undoPoint!, sim);
    expect(p.tick).toBe(120);
    expect(p.state.interventionLog).toHaveLength(1);
    expect(simFromClone(structuredClone(p.state)).hash()).toBe(simFromClone(before).hash());
  });

  it('it is still one change when there were more clicks than Undo keeps: an earlier world does again what came before', () => {
    const sim = Simulation.create({ scenario: findScenario('eden')!, seed: 12345 });
    const h = new History();
    h.start(sim);
    sim.run(60);
    click(h, sim, { kind: 'disaster', disaster: 'meteor', x: 500, y: 400, radius: 80, intensity: 1, duration: 60 });
    sim.run(60);
    const before = simFromClone(copyState(sim));
    for (let i = 0; i < 9; i++) click(h, sim, group(300 + 60 * i, 3));
    const p = h.momentOf(h.undoPoint!, sim);
    const other = simFromClone(structuredClone(p.state));
    other.run(150 - other.tick);
    before.run(30);
    expect(p.tick).toBe(120);
    expect(other.state.agents.length).toBe(before.state.agents.length);
    expect(other.state.interventionLog).toEqual(before.state.interventionLog); // the meteor, and none of the nine groups
    expect(other.hash()).toBe(before.hash());
  });

  it('a tribe founded after the worlds parted is another one there, even with the same number and name', () => {
    const { mine, twin } = parted(false);
    const c = compareRuns(samplesNow(mine), samplesNow(twin), 100)!;
    const [t] = mine.state.tribes;
    const added = { id: 99, name: 'Pymfolk', foundedTick: 100, founderId: 1 };
    c.with.members.set(99, 76);
    c.without.members.set(99, 44);
    const rows = compareRows(c, [...mine.state.tribes, added], [...twin.state.tribes, { ...added, foundedTick: 170, founderId: 7 }]);
    expect(rows.filter((r) => r.label === 'Pymfolk')).toEqual([
      { label: 'Pymfolk', with: 76, without: null },
      { label: 'Pymfolk', with: null, without: 44 },
    ]);
    // one that was there before is the same in both
    c.with.members.set(t.id, 3);
    c.without.members.set(t.id, 30);
    expect(compareRows(c, mine.state.tribes, twin.state.tribes)).toContainEqual({ label: t.name, with: 3, without: 30 });
  });

  it('names it, and says when', () => {
    const at = (tick: number, intervention: Intervention): InterventionRecord => ({ tick, intervention });
    const day = (t: number) => Math.floor(t / 600) + 1;
    const two = [at(1900, group(400, 76)), at(1900, group(700, 76))];
    expect(`${whatYouDid(two)}${whenYouDid(two, day)}`).toBe('the 152 creatures you added on day 4');
    expect(whatYouDid(two, 100)).toBe('the 100 creatures you added'); // a full world took no more
    const mixed = [at(700, { kind: 'disaster', disaster: 'meteor', x: 1, y: 1, radius: 50, intensity: 1, duration: 0 }), ...two];
    expect(`${whatYouDid(mixed)}${whenYouDid(mixed, day)}`).toBe('your meteor and the 152 creatures you added since day 2');
    expect(whatYouDid([])).toBe('what you did');
    // what was taken away is named as the act: "without the creatures you removed" would be the world on screen
    const kill: Intervention = { kind: 'killAgent', id: 1 };
    expect(whatYouDid([at(1, kill)])).toBe('your killing of a creature');
    expect(whatYouDid([at(1, kill), at(2, { ...kill, id: 2 }), at(3, { kind: 'remove', x: 1, y: 1, radius: 50 })])).toBe('your killing of 2 creatures and your removal of creatures');
    expect(whatYouDid([at(1, { kind: 'removeFood', x: 1, y: 1, radius: 50 }), at(1, { kind: 'boostAgent', id: 1 })])).toBe('your removal of food and your healing of a creature');
  });
});

describe('wording', () => {
  const side = (population: number, speed = 0.5) => ({ population, births: 0, deaths: 0, added: 0, byCause: {}, tribes: 1, infected: 0, members: new Map(), genes: [speed, ...Array(10).fill(0.5), population / 100] }); // the last one is hue: never worth a word
  const c = (a: number, b: number, sa = 0.5, sb = 0.5): Comparison => ({ tick: 1, with: side(a, sa), without: side(b, sb), ticks: [], popWith: [], popWithout: [] });
  it('says more, fewer, about the same, and nobody left on either side', () => {
    expect(verdict(c(1240, 1000), 'what you did')).toBe('240 more creatures live here than would without what you did.');
    expect(verdict(c(101, 100), 'that')).toBe('About as many creatures live here as would without that.');
    expect(verdict(c(0, 50), 'your plague')).toBe('Nobody is left here. Without your plague, 50 creatures would be alive.');
    expect(verdict(c(1, 0), 'that')).toBe('Without that, nobody would be left. Here 1 creature is alive.');
    expect(verdict(c(0, 0), 'your plague')).toBe('Nobody is left here, and nobody would be left without your plague either.');
    expect(verdict(c(0, 0), '')).toBe('Nobody is left at this moment, neither here nor in your world as it was.');
  });
  it('mentions genes only once they clearly differ', () => {
    expect(geneVerdict(c(10, 10, 0.5, 0.52))).toBe('');
    expect(geneVerdict(c(10, 10, 0.41, 0.48))).toBe('Average genes differ: speed 41 instead of 48 (from 0 to 100).');
    // an average of a handful, or of nobody, says nothing
    expect(geneVerdict(c(9, 300, 0.41, 0.48))).toBe('');
    expect(geneVerdict(c(300, 0, 0.41, 0.48))).toBe('');
  });
});
