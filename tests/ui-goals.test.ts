/**
 * Goals (src/ui/goals.ts): a goal is kept with the world and never touches how it goes on; each one can be reached and
 * missed, on the exact tick, and says why with numbers that are true; what the user adds does not count.
 */
import { describe, expect, it } from 'vitest';
import { applyIntervention } from '../src/sim/interventions';
import { deserializeState, serializeSim } from '../src/sim/persistence';
import { SCENARIOS, findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { foundTribe } from '../src/sim/social';
import type { Agent, DeathCause, ScenarioDef, Tribe } from '../src/sim/types';
import { copyState } from '../src/ui/history';
import { GOALS, OWN, PLAGUE, RAIDS, WINTER, carryGoal, goalIn, goalOf, judge, natives, startGoal } from '../src/ui/goals';
import { makeSim, spawn } from './behavior-helpers';

const DAY = 600;

/** A small green world that passes for the experiment a goal belongs to. Everybody in it has fertility 0, so the numbers are the test's own. */
function world(scenario: string): Simulation {
  const sim = makeSim(3, 120, 80);
  sim.state.scenarioId = scenario;
  return sim;
}
const group = (sim: Simulation, n: number, x: number, y: number): Agent[] =>
  Array.from({ length: n }, (_, i) => spawn(sim, x + (i % 12) * 6, y + Math.floor(i / 12) * 6, { fertility: 0, aggression: 0, longevity: 1 }, 800));
const people = (sim: Simulation, n: number, x: number, y: number, name: string): Tribe => {
  const list = group(sim, n, x, y);
  return foundTribe(sim, list[0], list.slice(1), name);
};
const of = (sim: Simulation, t: Tribe): Agent[] => sim.state.agents.filter((a) => a.alive && a.tribeId === t.id);
const kill = (sim: Simulation, list: Agent[], n: number, cause: DeathCause): void => list.slice(0, n).forEach((a) => sim.killAgent(a, cause));
/** Move the clock to just before a day begins (days change at midnight; the run begins at 07:12). */
const eve = (sim: Simulation, day: number): void => {
  sim.state.tick = (day - 1) * DAY - 180 - 1;
};
const plain = (text: string): void => {
  expect(text, text).toMatch(/[.]$/);
  expect(text, text).not.toMatch(/[\u2012-\u2015!]|undefined|NaN|\[object|The the | the The |\b1 members/);
};

describe('goals and the world', () => {
  it('one per experiment at most, each for an experiment that exists, in plain words', () => {
    expect(new Set(GOALS.map((g) => g.id)).size).toBe(GOALS.length);
    expect(new Set(GOALS.map((g) => g.scenario)).size).toBe(GOALS.length);
    for (const g of GOALS) {
      expect(SCENARIOS.some((s) => s.id === g.scenario), g.scenario).toBe(true);
      expect(g.id).toMatch(/^[a-z-]{1,24}$/); // what a save may hold
      plain(`${g.title}.`);
      plain(g.rules);
    }
    expect(goalIn('no such experiment')).toBeUndefined();
  });

  it('is kept with the world, copied and saved, and is no part of the hash', () => {
    const sim = world('fittest');
    group(sim, 5, 100, 100);
    const hash = sim.hash();
    startGoal(sim, 'raids'); // belongs to another experiment
    expect(sim.state.goal).toBeUndefined();
    startGoal(sim, 'winter');
    expect(goalOf(sim)?.id).toBe('winter');
    expect(sim.hash()).toBe(hash);
    sim.state.goal!.end = { won: false, tick: 0, why: 'Nobody is left.' };
    expect(copyState(sim).goal).toEqual(sim.state.goal);
    expect(deserializeState(serializeSim(sim)).goal).toEqual(sim.state.goal);
    startGoal(sim, undefined);
    expect('goal' in sim.state).toBe(false);
    expect('goal' in deserializeState(serializeSim(sim))).toBe(false);
  });

  it('does not change how the world goes on', () => {
    for (const scenario of ['two-civs', 'fittest']) {
      const free = Simulation.create({ scenario: findScenario(scenario)!, seed: 5 });
      const played = Simulation.create({ scenario: findScenario(scenario)!, seed: 5 });
      startGoal(played, goalIn(scenario)!.id);
      free.run(90);
      for (let i = 0; i < 90; i++) {
        played.step();
        judge(played);
      }
      expect(played.hash()).toBe(free.hash());
    }
  });

  it('a damaged one is dropped with a note, one from another version is let be', () => {
    const sim = world('fittest');
    group(sim, 5, 100, 100);
    const load = (goal: unknown): { warnings: string[]; state: ReturnType<typeof deserializeState> } => {
      const raw = JSON.parse(serializeSim(sim)) as Record<string, unknown>;
      (raw.state ? (raw.state as Record<string, unknown>) : raw).goal = goal;
      const warnings: string[] = [];
      return { warnings, state: deserializeState(JSON.stringify(raw), { warnings }) };
    };
    for (const bad of ['winter', 7, { id: 'winter' }, { id: 'Not An Id', first: 6 }, { id: 'winter', first: 99999 }]) {
      const { warnings, state } = load(bad);
      expect(state.goal, JSON.stringify(bad)).toBeUndefined();
      expect(warnings.length).toBeGreaterThan(0);
    }
    const half = load({ id: 'winter', first: 6, tribe: 99, end: { won: 'yes', tick: -1, why: 3 } });
    expect(half.state.goal).toEqual({ id: 'winter', first: 6 });
    const later = load({ id: 'moon', first: 6 });
    expect(later.warnings).toEqual([]);
    const s2 = Simulation.fromState(later.state);
    expect(goalOf(s2)).toBeUndefined(); // free play, as far as this version can tell
    expect(judge(s2)).toBeUndefined();
  });

  it('going back opens a decided goal again; one that was left stays left', () => {
    const sim = world('fittest');
    group(sim, 5, 100, 100);
    startGoal(sim, 'winter');
    const before = Simulation.fromState(copyState(sim));
    sim.state.goal!.end = { won: false, tick: 5, why: 'Nobody is left.' };
    carryGoal(sim, before, false);
    expect(before.state.goal).toEqual({ id: 'winter', first: 6 });
    const left = Simulation.fromState(copyState(sim)); // the world that was left, to be returned to
    startGoal(sim, undefined);
    carryGoal(sim, before, false);
    expect(before.state.goal).toBeUndefined();
    carryGoal(sim, left, true);
    expect(left.state.goal?.end?.won).toBe(false);
  });
});

describe('the winter goal', () => {
  it('counts who was there and their children, not who was added and theirs', () => {
    const sim = world('fittest');
    const [mum, dad] = group(sim, 10, 100, 100);
    startGoal(sim, 'winter');
    expect(natives(sim, sim.state.goal!)).toBe(10);
    applyIntervention(sim, { kind: 'spawn', x: 400, y: 300, count: 6, radius: 40, template: { spread: 0 }, tribe: 'none' });
    expect(sim.state.agents.length).toBe(16);
    expect(natives(sim, sim.state.goal!)).toBe(10);
    const added = sim.state.agents[12];
    const child = (parents: [number, number]): Agent => {
      const a = spawn(sim, 200, 200);
      a.parents = parents;
      sim.lineageById.get(a.id)!.parents = parents;
      return a;
    };
    child([mum.id, dad.id]);
    expect(natives(sim, sim.state.goal!)).toBe(11);
    const mixed = child([mum.id, added.id]);
    child([mixed.id, dad.id]);
    expect(natives(sim, sim.state.goal!)).toBe(11);
    // a loaded world counts the same
    expect(natives(Simulation.fromState(deserializeState(serializeSim(sim))), sim.state.goal!)).toBe(11);
  });

  it('is decided when spring begins, with the causes when it is missed', () => {
    for (const n of [WINTER.need, WINTER.need - 1]) {
      const sim = world('fittest');
      group(sim, n + 4, 100, 100);
      startGoal(sim, 'winter');
      kill(sim, sim.state.agents, 4, 'starvation');
      eve(sim, WINTER.day - 1);
      sim.step();
      expect(judge(sim)).toBeUndefined();
      expect(goalOf(sim)!.look(sim, sim.state.goal!).text).toBe(`${WINTER.need} creatures alive when spring comes on day ${WINTER.day}. Now there are ${n}, the last day.`);
      eve(sim, WINTER.day);
      expect(judge(sim)).toBeUndefined();
      sim.step();
      const end = judge(sim)!;
      plain(end.why);
      expect(end.won).toBe(n >= WINTER.need);
      expect(end.why).toBe(end.won ? `Spring has come and ${n} creatures are alive. It took ${WINTER.need}.` : `Spring has come, but only ${n} of the ${WINTER.need} it takes are alive. 0 were born since day 1; 4 died of hunger.`);
      expect(sim.state.goal!.end).toEqual(end);
      sim.step();
      expect(judge(sim)).toBeUndefined(); // said once
    }
  });

  it('is missed at once when nobody is left', () => {
    const sim = world('fittest');
    group(sim, 3, 100, 100);
    startGoal(sim, 'winter');
    kill(sim, sim.state.agents, 3, 'smitten');
    sim.step();
    expect(judge(sim)).toMatchObject({ won: false, why: 'Nobody is left. 0 were born since day 1; 3 were killed by you.' });
  });
});

describe('the goal about the two peoples', () => {
  const start = (a = RAIDS.each + 20, b = RAIDS.each): { sim: Simulation; meek: Tribe; fierce: Tribe } => {
    const sim = world('two-civs');
    const meek = people(sim, a, 100, 100, RAIDS.meek);
    const fierce = people(sim, b, 780, 480, RAIDS.fierce);
    startGoal(sim, 'raids');
    return { sim, meek, fierce };
  };

  it('counts the killed of the foragers and of the tribes that split off from them, and is missed on the tick it is one too many', () => {
    const { sim, meek, fierce } = start();
    const some = of(sim, meek).slice(0, 12);
    foundTribe(sim, some[0], some.slice(1), 'Hare Folk', undefined, meek.id);
    kill(sim, some, 2, 'combat');
    kill(sim, of(sim, meek), RAIDS.killed - 2, 'combat');
    kill(sim, of(sim, meek), 1, 'old_age');
    kill(sim, of(sim, fierce), 3, 'combat');
    sim.step();
    expect(judge(sim)).toBeUndefined();
    const { text } = goalOf(sim)!.look(sim, sim.state.goal!);
    plain(text);
    expect(text).toMatch(new RegExp(`^${RAIDS.killed} of at most ${RAIDS.killed} `));
    kill(sim, of(sim, meek), 1, 'combat');
    sim.step();
    const end = judge(sim)!;
    plain(end.why);
    expect(end).toMatchObject({ won: false, why: `${RAIDS.killed + 1} of the ${RAIDS.meek} have been killed in fights, on day 1. ${RAIDS.killed} was the most.` });
  });

  it('is reached in spring with both peoples alive, and missed when one has dwindled or is gone', () => {
    for (const [a, b] of [[RAIDS.each, RAIDS.each], [RAIDS.each + 9, RAIDS.each - 1]]) {
      const { sim } = start(a, b);
      eve(sim, RAIDS.day);
      sim.run(31); // members are counted every 30 ticks
      const end = judge(sim)!;
      plain(end.why);
      expect(end.won).toBe(b >= RAIDS.each);
      expect(end.why).toContain(`${a} ${RAIDS.meek} and ${b} ${RAIDS.fierce} are alive`);
    }
    const { sim, fierce } = start();
    kill(sim, of(sim, fierce), 99, 'removed');
    sim.run(31);
    expect(judge(sim)).toMatchObject({ won: false, why: `The ${RAIDS.fierce} are gone.` });
  });
});

describe('the plague goal', () => {
  it('is missed with one dead too many and reached when the day begins', () => {
    const sim = world('plague-island');
    group(sim, PLAGUE.dead + 9, 100, 100);
    startGoal(sim, 'plague');
    kill(sim, sim.state.agents, PLAGUE.dead, 'disease');
    sim.step();
    expect(judge(sim)).toBeUndefined();
    const again = Simulation.fromState(copyState(sim));
    kill(sim, sim.state.agents, 1, 'disease');
    sim.step();
    expect(judge(sim)).toMatchObject({ won: false, why: `${PLAGUE.dead + 1} have died of the plague, on day 1. ${PLAGUE.dead} was the most.` });
    eve(again, PLAGUE.day);
    again.step();
    expect(judge(again)).toMatchObject({ won: true });
    plain(again.state.goal!.end!.why);
  });
});

describe('the goal about a tribe of your own', () => {
  const LONERS = { fertility: 0, aggression: 0, longevity: 1, spread: 0 };
  const place = (sim: Simulation, count: number, tribeName: string, x = 400, y = 300): void =>
    applyIntervention(sim, { kind: 'spawn', x, y, count, radius: 40, template: LONERS, tribe: 'new', tribeName });

  it('waits for a small tribe the user places, and is played with the first one', () => {
    const sim = world('eden');
    people(sim, 10, 100, 100, 'Edenites');
    startGoal(sim, 'own-tribe');
    sim.step();
    expect(judge(sim)).toBeUndefined();
    expect(sim.state.goal!.tribe).toBeUndefined();
    place(sim, OWN.size + 1, 'Too Many', 100, 560);
    sim.step();
    judge(sim);
    expect(sim.state.goal!.tribe).toBeUndefined();
    place(sim, OWN.size, 'Wolf Pack');
    judge(sim); // also while time stands still
    const t = sim.state.tribes.find((x) => x.name === 'Wolf Pack')!;
    expect(sim.state.goal!.tribe).toBe(t.id);
    place(sim, 3, 'Another', 860, 80);
    sim.step();
    judge(sim);
    expect(sim.state.goal!.tribe).toBe(t.id);
    expect(goalOf(sim)!.look(sim, sim.state.goal!).text).toMatch(/^the Wolf Pack must last until day 21\. 20 members, 20 days to go\.$/);
    eve(sim, 1 + OWN.days);
    sim.step();
    const end = judge(sim)!;
    expect(end).toMatchObject({ won: true, why: `The Wolf Pack have lasted ${OWN.days} days. They have 20 members now.` });
  });

  it('does not count creatures added to it later', () => {
    const sim = world('eden');
    startGoal(sim, 'own-tribe');
    place(sim, 5, 'Wolf Pack');
    judge(sim);
    sim.step();
    const t = sim.state.tribes[0];
    const first = of(sim, t);
    applyIntervention(sim, { kind: 'spawn', x: 400, y: 300, count: 4, radius: 40, template: LONERS, tribe: t.id });
    expect(goalOf(sim)!.look(sim, sim.state.goal!).text).toContain(' 5 members,');
    kill(sim, first, 5, 'old_age');
    sim.run(31);
    expect(t.members).toBe(4);
    expect(judge(sim)).toMatchObject({ won: false, why: 'Of the creatures you placed first and their descendants, none is left among the Wolf Pack.' });
  });

  it('is missed when the tribe is gone, and says of what', () => {
    const sim = world('eden');
    startGoal(sim, 'own-tribe');
    place(sim, 5, 'Wolf Pack');
    judge(sim);
    sim.step();
    kill(sim, of(sim, sim.state.tribes[0]), 5, 'starvation');
    sim.run(31);
    const end = judge(sim)!;
    expect(end).toMatchObject({ won: false, why: 'The Wolf Pack are gone after 0.1 days: all 5 died of hunger.' });
  });
});
