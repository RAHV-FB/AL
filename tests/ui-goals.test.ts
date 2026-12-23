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
import type { Agent, DeathCause, Tribe } from '../src/sim/types';
import { copyState } from '../src/ui/history';
import { GOALS, OWN, WINTER, carryGoal, goalIn, goalOf, judge, natives, startGoal } from '../src/ui/goals';
import { makeSim, spawn } from './behavior-helpers';

interface FsLike {
  readFileSync(path: URL, encoding: 'utf8'): string;
}
const FS_MODULE = 'node:fs'; // (tsconfig has no @types/node)
const README = ((await import(/* @vite-ignore */ FS_MODULE)) as FsLike).readFileSync(new URL('../README.md', import.meta.url), 'utf8');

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
/** Move the clock to the end of the last tick before a day begins (days change at midnight; the run begins at 07:12). */
const eve = (sim: Simulation, day: number): void => {
  sim.state.tick = (day - 1) * DAY - 180;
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
      plain(`Goal: ${g.brief}.`);
      expect(g.brief.length, g.brief).toBeLessThan(60); // one or two lines of the list
      plain(g.ask);
      plain(g.rules);
    }
    expect(goalIn('no such experiment')).toBeUndefined();
  });

  it('the README lists them with their experiments and numbers', () => {
    const lines = README.split('\n').filter((l) => GOALS.some((g) => l.includes(` | ${g.title} | `)));
    expect(lines.length).toBe(GOALS.length);
    const numbers = { 'own-tribe': [OWN.size, OWN.days, OWN.need], winter: [WINTER.need, WINTER.day] } as Record<string, number[]>;
    for (const g of GOALS) {
      const line = lines.find((l) => l.includes(g.title))!;
      expect(line).toContain(`| ${findScenario(g.scenario)!.name} |`);
      for (const n of numbers[g.id]) expect(line, g.id).toMatch(new RegExp(`\\b${n}\\b`));
    }
  });

  it('is kept with the world, copied and saved, and is no part of the hash', () => {
    const sim = world('fittest');
    group(sim, 5, 100, 100);
    const hash = sim.hash();
    startGoal(sim, 'own-tribe'); // belongs to another experiment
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

  it('is not judged a second time at a moment after it was decided, and keeps its tribe on the way there', () => {
    const sim = world('two-civs');
    group(sim, 5, 100, 100);
    startGoal(sim, 'own-tribe');
    // the way to another moment is played from an older copy, where the goal is still open and has no tribe
    const later = Simulation.fromState(copyState(sim));
    for (const w of [sim, later]) people(w, 6, 300, 300, 'Wolf Pack');
    const id = sim.state.tribes.at(-1)!.id;
    const end = { won: false, tick: 40, why: 'The Wolf Pack are gone.' };
    sim.state.goal = { id: 'own-tribe', first: 12, tribe: id, end };
    later.state.tick = 39;
    carryGoal(sim, later, false);
    expect(later.state.goal).toEqual({ id: 'own-tribe', first: 12, tribe: id });
    later.state.tick = 40;
    carryGoal(sim, later, false);
    expect(later.state.goal).toEqual({ id: 'own-tribe', first: 12, tribe: id, end });
    expect(judge(later)).toBeUndefined();
  });

  it('is decided at a later moment of a run that is watched again, as in the run that was kept', () => {
    const sim = world('two-civs');
    group(sim, 5, 100, 100);
    startGoal(sim, 'own-tribe');
    const before = Simulation.fromState(copyState(sim)); // gone back to: nobody was placed yet, the goal is open
    const after = Simulation.fromState(copyState(sim)); // and from there on to a moment after the end of the tribe
    for (const w of [sim, after]) people(w, 6, 300, 300, 'Wolf Pack');
    const end = { won: false, tick: 40, why: 'The Wolf Pack are gone.' };
    sim.state.goal = { id: 'own-tribe', first: 12, tribe: sim.state.tribes.at(-1)!.id, end };
    after.state.tick = 45;
    // the app asks the end of the kept run first, then the moment that is left
    carryGoal({ state: sim.state }, after, true);
    carryGoal(before, after, false);
    expect(after.state.goal).toEqual(sim.state.goal);
    startGoal(before, undefined); // left there: it stays left
    carryGoal({ state: sim.state }, after, true);
    carryGoal(before, after, false);
    expect(after.state.goal).toBeUndefined();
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
      expect(end.why).toBe(end.won ? `Spring has come and ${n} creatures are alive. It took ${WINTER.need}.` : `Spring has come, but only ${n} of the ${WINTER.need} it takes are alive: 4 died of hunger.`);
      expect(sim.state.goal!.end).toEqual(end);
      sim.step();
      expect(judge(sim)).toBeUndefined(); // said once
    }
  });

  it('says so when it was reached with other world rules', () => {
    const sim = world('fittest');
    group(sim, WINTER.need, 100, 100);
    startGoal(sim, 'winter');
    sim.enqueue({ kind: 'setConfig', patch: { foodRegen: 3 } });
    eve(sim, WINTER.day);
    sim.step();
    expect(judge(sim)).toMatchObject({ won: true, why: `Spring has come and ${WINTER.need} creatures are alive. It took ${WINTER.need}. You changed the world's rules on the way.` });
  });

  it('names the main causes when there are many', () => {
    const sim = world('fittest');
    group(sim, 24, 100, 100);
    startGoal(sim, 'winter');
    (['old_age', 'starvation', 'combat', 'disaster', 'disease'] as const).forEach((c, i) => kill(sim, sim.state.agents.filter((a) => a.alive), 6 - i, c));
    eve(sim, WINTER.day);
    sim.step();
    expect(judge(sim)!.why).toBe(`Spring has come, but only 4 of the ${WINTER.need} it takes are alive: 6 died of old age, 5 of hunger, 4 in fights.`);
  });

  it('says who was killed by the user and who died', () => {
    const sim = world('fittest');
    group(sim, 24, 100, 100);
    startGoal(sim, 'winter');
    (['old_age', 'smitten', 'disease', 'combat'] as const).forEach((c, i) => kill(sim, sim.state.agents.filter((a) => a.alive), 6 - i, c));
    eve(sim, WINTER.day);
    sim.step();
    expect(judge(sim)!.why).toBe(`Spring has come, but only 6 of the ${WINTER.need} it takes are alive: 6 died of old age, you killed 5 creatures yourself, 4 died of disease.`);
  });

  it('is missed at once when nobody is left', () => {
    const sim = world('fittest');
    group(sim, 3, 100, 100);
    startGoal(sim, 'winter');
    kill(sim, sim.state.agents, 3, 'smitten');
    sim.step();
    expect(judge(sim)).toMatchObject({ won: false, why: 'Nobody is left: you killed 3 creatures yourself.' });
  });
});

describe('the goal about a tribe of your own', () => {
  const LONERS = { fertility: 0, aggression: 0, longevity: 1, spread: 0 };
  const place = (sim: Simulation, count: number, tribeName: string, x = 400, y = 300): void =>
    applyIntervention(sim, { kind: 'spawn', x, y, count, radius: 40, template: LONERS, tribe: 'new', tribeName });

  it('waits for a small tribe the user places, and is played with the first one', () => {
    const sim = world('two-civs');
    people(sim, 10, 100, 100, 'Verdant Foragers');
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
    expect(goalOf(sim)!.look(sim, sim.state.goal!).text).toBe('the Wolf Pack must have at least 40 members on day 21. 20 members now, 20 days to go.');
    eve(sim, 1 + OWN.days);
    sim.step();
    expect(judge(sim)).toMatchObject({ won: false, why: 'The Wolf Pack have lasted 20 days, but have only 20 of the 40 members it takes.' });
    sim.state.goal = { id: 'own-tribe', first: sim.state.nextAgentId, tribe: t.id }; // the same with as many as it takes
    applyIntervention(sim, { kind: 'spawn', x: 400, y: 300, count: OWN.need - OWN.size, radius: 40, template: LONERS, tribe: t.id });
    sim.state.goal.first = sim.state.nextAgentId;
    sim.step();
    expect(judge(sim)).toMatchObject({ won: true, why: 'The Wolf Pack have lasted 20 days and have 40 members. It took 40.' });
  });

  it('does not count creatures added to it later', () => {
    const sim = world('two-civs');
    startGoal(sim, 'own-tribe');
    place(sim, 5, 'Wolf Pack');
    judge(sim);
    sim.step();
    const t = sim.state.tribes[0];
    const first = of(sim, t);
    applyIntervention(sim, { kind: 'spawn', x: 400, y: 300, count: 4, radius: 40, template: LONERS, tribe: t.id });
    expect(goalOf(sim)!.look(sim, sim.state.goal!).text).toContain(' 5 members now,');
    kill(sim, first, 5, 'old_age');
    sim.run(31);
    expect(t.members).toBe(4);
    expect(judge(sim)).toMatchObject({ won: false, why: 'Of the creatures you placed first and their descendants, none is left among the Wolf Pack.' });
  });

  it('is missed when the tribe is gone, and says of what', () => {
    const sim = world('two-civs');
    startGoal(sim, 'own-tribe');
    place(sim, 5, 'Wolf Pack');
    judge(sim);
    sim.step();
    kill(sim, of(sim, sim.state.tribes[0]), 5, 'starvation');
    sim.run(31);
    const end = judge(sim)!;
    expect(end).toMatchObject({ won: false, why: 'The Wolf Pack are gone after 0.1 days: all 5 died of hunger.' });
  });

  it('judged on every tick, as the app does: missed once, with the reason, on the tick the tribe is found gone', () => {
    for (const others of [true, false]) {
      const sim = world('two-civs');
      if (others) people(sim, 10, 100, 100, 'Verdant Foragers');
      startGoal(sim, 'own-tribe');
      place(sim, 5, 'Wolf Pack');
      judge(sim);
      sim.run(34);
      const t = sim.state.tribes.at(-1)!;
      kill(sim, of(sim, t), 5, 'starvation');
      const ends = [];
      for (let i = 0; i < 40; i++) {
        sim.step();
        const end = judge(sim);
        if (end) ends.push({ why: end.why, found: t.extinctTick === sim.tick - 1 });
      }
      // when nobody at all is left, time stops at once: the goal does not stop it a second time a moment later
      expect(ends).toEqual([{ why: 'The Wolf Pack are gone after 0.1 days: all 5 died of hunger.', found: others }]);
    }
  });
});
