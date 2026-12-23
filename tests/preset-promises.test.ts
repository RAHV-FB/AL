/**
 * Every experiment keeps the promises of its own description: one quick test per experiment, on two seeds each, with
 * loose bounds. A change of the rules that makes a promise false must fail here, so that the text is changed with it.
 *
 * Where the story takes many days, the test runs a copy of the experiment whose events come earlier: the same land,
 * creatures and rules, but fewer days and fewer creatures. The two long stories (Garden of Eden, Civilization Collapse)
 * are checked at full length in preset-dynamics.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { getScenario } from '../src/sim/presets';
import { GENES, NONE, type Agent, type AgentId, type DeathCause, type GeneName, type ScenarioDef, type Tribe } from '../src/sim/types';

const DAY = 600;
const SEEDS = [12345, 42];

/** Runs a scenario and keeps book of the deaths by cause, and of the population and the blows struck on every day. */
function watch(sc: ScenarioDef, seed: number) {
  const sim = Simulation.create({ scenario: sc, seed });
  const deaths: Partial<Record<DeathCause, number>> = {};
  const pop = [sim.state.agents.length];
  const fights: number[] = [];
  const kill = sim.killAgent.bind(sim);
  sim.killAgent = (a, cause) => {
    if (a.alive) deaths[cause] = (deaths[cause] ?? 0) + 1;
    kill(a, cause);
  };
  const run = (days: number, each?: () => void): void => {
    for (let d = 0; d < days; d++) {
      let blows = 0;
      let before = sim.state.stats.counters.fights;
      for (let t = 0; t < DAY; t++) {
        sim.step();
        const now = sim.state.stats.counters.fights; // starts again from 0 with every sample
        blows += now >= before ? now - before : now;
        before = now;
        each?.();
      }
      pop.push(sim.state.agents.length);
      fights.push(blows);
    }
  };
  return { sim, deaths, pop, fights, run };
}

const mean = (list: Agent[], gene: GeneName): number => list.reduce((s, a) => s + a.genes[GENES.indexOf(gene)], 0) / Math.max(1, list.length);
const inside = (d: { x: number; y: number; radius: number }, a: Agent): boolean => Math.hypot(a.x - d.x, a.y - d.y) <= d.radius;
const said = (sim: Simulation, re: RegExp): string[] => sim.state.events.map((e) => e.message).filter((m) => re.test(m));

/** The numbers behind a promise: printed with every run, and the message of every check that fails. */
function told(numbers: string): string {
  // eslint-disable-next-line no-console
  console.log(numbers);
  return numbers;
}

/** The founding tribe a creature's tribe goes back to ('' for loners). */
function people(sim: Simulation, a: Agent): string {
  return a.tribeId === NONE ? '' : origin(sim, sim.getTribe(a.tribeId));
}

/** The founding tribe that a tribe split off from, by itself or through others: its own name if it did not. */
function origin(sim: Simulation, t: Tribe | undefined): string {
  while (t && t.parentTribeId !== NONE) {
    const parent = sim.getTribe(t.parentTribeId);
    if (!parent) break;
    t = parent;
  }
  return t?.name ?? '';
}

/** The names of everyone inside the circle of the scenario's scheduled disaster `i`. */
function whoIsIn(sim: Simulation, sc: ScenarioDef, i: number): Set<AgentId> {
  const d = sc.scheduled[i].intervention as { x: number; y: number; radius: number };
  return new Set(sim.state.agents.filter((a) => inside(d, a)).map((a) => a.id));
}

describe('every experiment does what its description says', () => {
  it('Survival of the Fittest: a boom, then a crash; faster and more fertile survivors; fights; tribes of loners', () => {
    for (const seed of SEEDS) {
      const w = watch(getScenario('fittest'), seed);
      const start = [...w.sim.state.agents];
      const speed = mean(start, 'speed');
      const fertility = mean(start, 'fertility');
      w.run(5);
      const tribes = w.sim.state.tribes.length;
      w.run(5);
      // the text gives evolution two weeks: it shows after ten days
      const faster = mean(w.sim.state.agents, 'speed') - speed;
      const moreFertile = mean(w.sim.state.agents, 'fertility') - fertility;
      const label = told(`fittest, seed ${seed}: ${w.pop.join(' ')}, deaths ${JSON.stringify(w.deaths)}, blows a day ${w.fights.join(' ')}, tribes ${tribes}, speed +${faster.toFixed(3)}, fertility +${moreFertile.toFixed(3)}`);
      const peak = Math.max(...w.pop);
      expect(peak, label).toBeGreaterThan(w.pop[0] * 1.1);
      expect(w.pop[10], label).toBeLessThan(peak * 0.6);
      expect(w.pop[10], label).toBeGreaterThan(25);
      expect(w.deaths.old_age, label).toBeGreaterThan((w.deaths.starvation ?? 0) * 0.7);
      expect(faster, label).toBeGreaterThan(0.04);
      expect(moreFertile, label).toBeGreaterThan(0.03);
      expect(Math.min(...w.fights.slice(0, 7)), label).toBeGreaterThan(5); // on every day of the first week
      expect(tribes, label).toBeGreaterThan(0);
    }
  }, 600_000);

  it('Two Civilizations: raiders plunder the foragers within days and carry the loot home, and the drought empties the raiders\u2019 land', () => {
    let home = 0; // raiders back at their own camp with what they took, in both worlds
    for (const seed of SEEDS) {
      const sc = getScenario('two-civs');
      sc.scheduled[1].tick = 6 * DAY; // the drought of day 10, a few days early, but after the first raiders are home
      const w = watch(sc, seed);
      const load = new Map<AgentId, number>(); // what a raider carried when last seen on the way out
      const back = new Set<AgentId>(); // who came near its own camp again, on the way home, with at least 5 more
      const follow = (): void => {
        for (const a of w.sim.state.agents) {
          if (a.trek?.kind !== 'raid') continue;
          if (a.trek.tribe !== a.tribeId) load.set(a.id, a.carried);
          else {
            const camp = w.sim.getTribe(a.tribeId);
            if (camp && a.carried >= (load.get(a.id) ?? Infinity) + 5 && Math.hypot(a.x - camp.homeX, a.y - camp.homeY) < 80) back.add(a.id);
          }
        }
      };
      w.run(6, follow);
      const there = whoIsIn(w.sim, sc, 1);
      w.run(3);
      const still = w.sim.state.agents.filter((a) => there.has(a.id) && inside(sc.scheduled[1].intervention as { x: number; y: number; radius: number }, a)).length;
      const label = told(`two-civs, seed ${seed}: ${w.pop.join(' ')}, deaths ${JSON.stringify(w.deaths)}, in the drought ${there.size} then ${still}, came home with loot ${back.size}`);
      // the foragers, or a tribe that split off from them
      const foragers = w.sim.state.tribes.filter((t) => origin(w.sim, t) === 'Verdant Foragers').map((t) => t.name);
      const robbed = said(w.sim, /^The Crimson Raiders plundered the store of /).filter((m) => foragers.some((n) => m.includes(n)));
      expect(robbed.length, label).toBeGreaterThan(0);
      expect(w.deaths.combat ?? 0, label).toBeGreaterThan(0);
      expect(there.size, label).toBeGreaterThan(40);
      expect(still, label).toBeLessThan(there.size * 0.5);
      home += back.size;
    }
    expect(home, 'raiders who came home with loot in both worlds').toBeGreaterThan(0);
  }, 600_000);

  it('Evolution Laboratory: four unlike peoples hardly mix, and a drought and a cold snap stop the births in their corners', () => {
    let before = 0; // births inside the circle of the cold snap on the day before it, and on its second day, in both worlds
    let during = 0;
    for (const seed of SEEDS) {
      const sc = getScenario('evolab');
      sc.scheduled[1].tick = sc.scheduled[0].tick; // the cold snap of day 5 comes with the drought of day 3, in another corner
      const w = watch(sc, seed);
      const dry = sc.scheduled[0].intervention as { x: number; y: number; radius: number };
      const cold = sc.scheduled[1].intervention as { x: number; y: number; radius: number };
      const kind = new Map<AgentId, number>(w.sim.state.agents.map((a) => [a.id, a.tribeId]));
      let born = 0;
      let mixed = 0;
      const corner = [0, 0, 0, 0]; // births inside the circle of the drought (days 3 and 4) on each day
      const frost = [0, 0, 0, 0]; // the same for the cold snap
      const add = w.sim.addAgent.bind(w.sim);
      w.sim.addAgent = (a) => {
        add(a);
        const [m, f] = a.parents.map((p) => kind.get(p));
        born++;
        if (m !== f || m === undefined) mixed++;
        kind.set(a.id, m === f && m !== undefined ? m : -1);
        if (inside(dry, a)) corner[Math.floor((w.sim.tick - 1) / DAY)]++;
        if (inside(cold, a)) frost[Math.floor((w.sim.tick - 1) / DAY)]++;
      };
      w.run(2);
      const there = whoIsIn(w.sim, sc, 0);
      const crowd = there.size;
      w.run(2);
      const alive = w.sim.state.agents.filter((a) => there.has(a.id));
      const left = alive.filter((a) => !inside(dry, a)).length;
      const now = w.sim.state.agents.filter((a) => inside(dry, a)).length;
      const size = w.sim.state.agents.map((a) => a.genes[GENES.indexOf('size')]);
      const small = size.filter((v) => v < 0.35).length / size.length;
      const big = size.filter((v) => v > 0.7).length / size.length;
      const label = told(`evolab, seed ${seed}: ${w.pop.join(' ')}, born ${born}, of two peoples ${mixed}, in the drought ${crowd} then ${now}, of them alive ${alive.length}, left ${left}, born there each day ${corner.join(' ')}, in the cold snap ${frost.join(' ')}, small ${small.toFixed(2)}, big ${big.toFixed(2)}`);
      expect(born, label).toBeGreaterThan(100);
      expect(mixed / born, label).toBeLessThan(0.1);
      expect(corner[3], label).toBeLessThan(corner[1] * 0.4);
      expect(left, label).toBeGreaterThan(5);
      expect(small, label).toBeGreaterThan(0.1);
      expect(big, label).toBeGreaterThan(0.1);
      before += frost[1];
      during += frost[3];
    }
    expect(during, `born in the cold snap ${during}, on the day before it ${before}`).toBeLessThan(before * 0.6);
  }, 600_000);

  it('Plague Island: every tribe is reached, some of the ill die and most recover, and immunity rises', () => {
    for (const seed of SEEDS) {
      const sc = getScenario('plague-island');
      expect(sc.scheduled).toHaveLength(5);
      sc.scheduled.forEach((e, i) => (e.tick = DAY + (i * DAY) / 2)); // an island every half day instead of every three days
      const w = watch(sc, seed);
      const immunity = mean(w.sim.state.agents, 'immunity');
      const ill = new Map<AgentId, string>();
      w.run(5, () => {
        if (w.sim.tick % 10 === 0) for (const a of w.sim.state.agents) if (a.infection > 0 && !ill.has(a.id)) ill.set(a.id, people(w.sim, a));
      });
      const reached = sc.populations.filter((p) => p.tribe === 'new').map((p) => [...ill.values()].filter((v) => v === p.tribeName).length);
      const died = (w.deaths.disease ?? 0) / ill.size;
      const now = mean(w.sim.state.agents, 'immunity');
      const label = told(`plague-island, seed ${seed}: ${w.pop.join(' ')}, ill per tribe ${reached.join(' ')}, died ${died.toFixed(2)}, immunity ${immunity.toFixed(2)} to ${now.toFixed(2)}`);
      expect(Math.min(...reached), label).toBeGreaterThan(15);
      expect(died, label).toBeGreaterThan(0.15); // about one in four
      expect(died, label).toBeLessThan(0.35);
      expect(now - immunity, label).toBeGreaterThan(0.04);
    }
  }, 600_000);

  it('Wolves Among Sheep: the pack doubles in five days, then the hunt begins, and the foragers grow in number', () => {
    let hunted = 0;
    for (const seed of SEEDS) {
      const sc = getScenario('predators');
      const w = watch(sc, seed);
      const gene = (a: Agent, g: GeneName): number => a.genes[GENES.indexOf(g)];
      const wolf = new Set<AgentId>(w.sim.state.agents.filter((a) => gene(a, 'aggression') > 0.6 && gene(a, 'size') > 0.6).map((a) => a.id));
      const packs = [wolf.size];
      const eaten: number[] = [];
      let born = 0;
      let kills = 0;
      const add = w.sim.addAgent.bind(w.sim);
      w.sim.addAgent = (a) => {
        add(a);
        if (a.parents.every((p) => wolf.has(p))) {
          wolf.add(a.id);
          born++;
        }
      };
      const kill = w.sim.killAgent.bind(w.sim);
      w.sim.killAgent = (a, cause) => {
        if (a.alive && cause === 'combat' && !wolf.has(a.id) && wolf.has(a.lastAttackerId)) kills++;
        kill(a, cause);
      };
      const speed = mean(w.sim.state.agents.filter((a) => !wolf.has(a.id)), 'speed');
      for (let d = 0; d < 5; d++) {
        kills = 0;
        w.run(1);
        eaten.push(kills);
        packs.push(w.sim.state.agents.filter((a) => wolf.has(a.id)).length);
      }
      const flock = w.sim.state.agents.filter((a) => !wolf.has(a.id));
      const label = told(`predators, seed ${seed}: all ${w.pop.join(' ')}, raiders ${packs.join(' ')}, their young ${born}, foragers killed each day ${eaten.join(' ')}, deaths ${JSON.stringify(w.deaths)}, forager speed ${speed.toFixed(3)} to ${mean(flock, 'speed').toFixed(3)}`);
      expect(packs[5], label).toBeGreaterThan(20);
      expect(born, label).toBeGreaterThan(10);
      expect(eaten[0] + eaten[1], label).toBeLessThan(5);
      expect(flock.length, label).toBeGreaterThan(300);
      hunted += eaten.reduce((x, y) => x + y, 0);
    }
    expect(hunted, 'foragers killed by raiders in both worlds').toBeGreaterThan(5);
  }, 600_000);
});
