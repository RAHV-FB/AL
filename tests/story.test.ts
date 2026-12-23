/**
 * creatureStory(): one life as data, alive or dead. Its sentences are plain and true, days and ages are in days,
 * names lead to the right creature, and it copes with old saves and with creatures nobody kept a story of.
 */
import { describe, expect, it } from 'vitest';
import { addHistory, createAgent } from '../src/sim/lifecycle';
import { loadSim, serializeSim } from '../src/sim/persistence';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import type { Agent } from '../src/sim/types';
import { ageDays } from '../src/sim/logtext';
import { creatureStory, type CreatureStory } from '../src/ui/story';

const DAY = 600;
const make = (id: string, ticks: number, seed = 7): Simulation => {
  const sim = Simulation.create({ scenario: findScenario(id)!, seed });
  sim.run(ticks);
  return sim;
};
/** A child as genetics.reproduce registers it, without its conditions. */
function birth(sim: Simulation, a: Agent, b: Agent, name: string): Agent {
  const c = createAgent(sim, { x: a.x, y: a.y, genes: [...a.genes], parents: [a.id, b.id], generation: 1, tribeId: a.tribeId, age: 0, food: 50 });
  c.name = name;
  sim.addAgent(c);
  for (const [p, m] of [[a, b], [b, a]]) {
    p.offspring++;
    p.children.push(c.id);
    addHistory(sim, p, `Had a child, ${name}, with ${m.name}`);
  }
  addHistory(sim, c, `Born to ${a.name} and ${b.name} (generation 1)`);
  return c;
}
const lines = (s: CreatureStory): string[] => s.entries.map((e) => `${e.day}: ${e.text}${e.then ? ` ${e.then}` : ''}`);

describe('an age', () => {
  it('has one decimal below ten days and is always rounded down', () => {
    expect([10, 599, 600, 1199, 1200, 2940, 5999, 6000, 7199].map((t) => ageDays(t, DAY))).toEqual(['less than a day', 'less than a day', '1 day', '1.9 days', '2 days', '4.9 days', '9.9 days', '10 days', '11 days']);
  });
});

describe('names that repeat', () => {
  const sim = make('eden', 0);
  const [hurt, kin, foe] = sim.state.agents;
  for (const a of [kin, foe]) a.name = sim.lineageById.get(a.id)!.name = 'Twin';
  addHistory(sim, hurt, 'Attacked by Twin', foe.id);
  const opens = (s: Simulation) => {
    const e = creatureStory(s, hurt.id)!.entries.find((x) => x.text === 'Attacked by Twin.')!;
    return e.parts.flatMap((p) => p.who?.id ?? []);
  };

  it('open the creature the log means, also after the world was saved and opened', () => {
    expect(opens(sim)).toEqual([foe.id]);
    expect(opens(loadSim(serializeSim(sim)))).toEqual([foe.id]);
  });

  it('open nobody when an older save does not say which of them it was', () => {
    delete hurt.history.at(-1)!.who;
    expect(opens(sim)).toEqual([]);
    kin.name = sim.lineageById.get(kin.id)!.name = 'Wet'; // now there is only one it can be
    expect(opens(Simulation.fromState(sim.state))).toEqual([foe.id]);
  });
});

describe('what became of it after it was helped', () => {
  it('calls the first child that, and counts more of them', () => {
    const sim = make('eden', 0);
    const [a, b, c] = sim.state.agents;
    const then = (x: Agent) => creatureStory(sim, x.id)!.entries.find((e) => e.kind === 'kindness')!.then;
    for (const x of [a, b]) addHistory(sim, x, 'Healed and fed by you');
    sim.state.tick = 10;
    birth(sim, a, c, 'Um');
    sim.state.tick = DAY + 10;
    expect(then(a)).toBe('Has lived 1 more day since and had its first child.');
    expect(then(b)).toBe('Has lived 1 more day since.');
    birth(sim, a, c, 'Ku');
    expect(then(a)).toBe('Has lived 1 more day since and had 2 children.');
  });
});

describe('a life told', () => {
  // Seix and Ly are here from the start, 3 days old; Ba and Ge are their children
  const sim = make('eden', 0);
  const [seix, ly, foe1, foe2, foe3, foe4, foe5] = sim.state.agents;
  [['Seix', seix], ['Ly', ly], ['Toa', foe1], ['Gym', foe2], ['Ver', foe3], ['Lon', foe4], ['Neim', foe5]].forEach(([n, a]) => {
    (a as Agent).name = n as string;
    sim.lineageById.get((a as Agent).id)!.name = n as string;
  });
  for (const a of [seix, ly]) {
    a.age = 3 * DAY;
    a.birthTick = sim.lineageById.get(a.id)!.birthTick = -3 * DAY;
    a.history = [{ tick: 0, text: 'Founded the Edenites' }];
  }
  const at = (tick: number) => {
    seix.age += tick - sim.state.tick;
    ly.age += tick - sim.state.tick;
    sim.state.tick = tick;
  };
  at(DAY);
  const ba = birth(sim, seix, ly, 'Ba');
  at(2 * DAY);
  for (const f of [foe1, foe2, foe1, foe3]) addHistory(sim, seix, `Attacked by ${f.name}`);
  at(2 * DAY + 10);
  addHistory(sim, seix, 'Healed and fed by the experimenter'); // as an old save has it
  at(3 * DAY);
  addHistory(sim, seix, 'Fell ill (strain virulence 0.45)');
  at(3 * DAY + 60);
  addHistory(sim, seix, 'Recovered from illness (immune for a while)');
  for (const f of [foe1, foe2, foe3, foe4, foe5]) addHistory(sim, seix, `Attacked by ${f.name}`);
  at(4 * DAY);
  const ge = birth(sim, ly, seix, 'Ge');

  it('while it lives', () => {
    const s = creatureStory(sim, seix.id)!;
    expect(s).toMatchObject({ name: 'Seix', alive: true, founder: true, complete: true, death: '', died: null, childCount: 2, age: '7 days old' });
    expect(lines(s)).toEqual([
      '1: Here when this world began, 3 days old.',
      '1: Founded the Edenites.',
      '2: Had a child with Ly: Ba.',
      '3: Attacked by Toa, Gym and Ver.',
      '3: Healed and fed by you. Has lived 1 more day since and had 1 more child.',
      '4: Fell ill.',
      '4: Recovered from the illness.',
      '4: Attacked by Toa, Gym, Ver and 2 others.',
      '5: Had a child with Ly: Ge.',
    ]);
    expect(s.entries.filter((e) => e.byYou).map((e) => e.kind)).toEqual(['kindness']);
    // every name can be clicked and means the right creature
    const names = s.entries.flatMap((e) => e.parts.filter((p) => p.who).map((p) => [p.text, p.who!.id]));
    expect(names).toEqual(expect.arrayContaining([['Ba', ba.id], ['Ly', ly.id], ['Toa', foe1.id], ['Ge', ge.id]]));
    for (const e of s.entries) expect(e.parts.map((p) => p.text).join('')).toBe(e.text);
    expect(s.genes).toBe(seix.genes);
  });

  it('after its death, with the family it lost and what outlived it', () => {
    at(5 * DAY);
    const grandchild = birth(sim, ba, foe5, 'Um');
    at(6 * DAY);
    sim.killAgent(ba, 'starvation');
    at(8 * DAY);
    addHistory(sim, seix, 'Died of old age at age 6600'); // as an old version wrote it
    sim.killAgent(seix, 'old_age');
    const s = creatureStory(sim, seix.id)!;
    expect(s).toMatchObject({ alive: false, died: 8 * DAY, diedOnDay: 9, age: '11 days old', death: 'Died of old age on day 9, 11 days old.', complete: true });
    expect(s.descendants).toEqual({ living: 2, total: 3, ids: [expect.any(Number), grandchild.id], whole: true });
    expect(lines(s).slice(-6)).toEqual([
      '4: Recovered from the illness.',
      '4: Attacked by Toa, Gym, Ver and 2 others.',
      '5: Had a child with Ly: Ge.',
      '6: Became a grandparent: Ba had Um.',
      '7: Lost a child: Ba died of hunger, 5 days old.',
      '9: Died of old age, 11 days old.',
    ]);
    expect(s.entries.find((e) => e.kind === 'kindness')!.then).toBe('Lived 5 more days and had 1 more child, who outlived it.');
    expect(s.children.map((c) => [c.name, c.alive, c.fate])).toEqual([
      ['Ba', false, 'died of hunger on day 7, 5 days old'],
      ['Ge', true, '4 days old'],
    ]);
    expect(s.traits!.maxHealth).toBeGreaterThan(0);
    // the child it lost knew both its parents, and says who came after it
    const child = creatureStory(sim, ba.id)!;
    expect(lines(child)[0]).toBe('2: Born to Seix and Ly.');
    expect(child.children.map((c) => c.id)).toEqual([grandchild.id]);
    expect(child.siblings.map((c) => c.id)).toEqual([ge.id]);
    expect(lines(creatureStory(sim, ge.id)!)).toContain('9: Lost a parent: Seix died of old age, 11 days old.');
  });

  it('when nobody kept its log: birth, children and death are still told, and that the rest is missing', () => {
    sim.lineageById.get(seix.id)!.story = undefined;
    const s = creatureStory(sim, seix.id)!;
    expect(s.complete).toBe(false);
    expect(s.genes).toBeNull();
    expect(lines(s)).toEqual([
      '1: Came into this world already grown up.',
      '2: Had a child with Ly: Ba.',
      '5: Had a child with Ly: Ge.',
      '6: Became a grandparent: Ba had Um.',
      '7: Lost a child: Ba died of hunger, 5 days old.',
      '9: Died of old age, 11 days old.',
    ]);
    expect(creatureStory(sim, 999_999)).toBeNull();
  });
});

describe('what the user did', () => {
  it('killed, removed and hit by the meteor are told as such', () => {
    const sim = make('eden', 5);
    const [a, b] = sim.state.agents;
    sim.enqueue({ kind: 'killAgent', id: a.id });
    sim.run(1);
    expect(creatureStory(sim, a.id)!.death).toMatch(/^Killed by you on day 1, /);
    sim.enqueue({ kind: 'remove', x: b.x, y: b.y, radius: 6 });
    sim.run(1);
    expect(creatureStory(sim, b.id)!.death).toMatch(/^Removed by you on day 1, /);
    const c = sim.state.agents[0];
    const { x, y } = c;
    sim.enqueue({ kind: 'disaster', disaster: 'meteor', x, y, radius: 60, intensity: 1, duration: 60 });
    sim.run(1);
    expect(creatureStory(sim, c.id)!.death).toMatch(/^Killed by your meteor on day 1, /);
    const hurt = sim.state.agents.find((s) => s.history.some((e) => /meteor/.test(e.text)))!;
    expect(creatureStory(sim, hurt.id)!.entries.some((e) => e.text === 'Survived your meteor.')).toBe(true);
  });
});

describe('every life of a real run', () => {
  const sim = make('fittest', 2600, 42);

  it('starts with the birth, ends with the death, runs in order and reads as plain sentences', () => {
    let dead = 0;
    for (const l of sim.state.lineage) {
      const s = creatureStory(sim, l.id)!;
      expect(s.entries[0].kind).toBe('birth');
      expect(s.entries.map((e) => e.tick)).toEqual(s.entries.map((e) => e.tick).sort((p, q) => p - q));
      if (!s.alive) {
        dead++;
        expect(s.complete).toBe(true);
        expect(s.entries.at(-1)!.kind).toBe('death');
      }
      for (const e of s.entries) {
        expect(e.text).toMatch(/^[A-Z].*[^.]\.$/);
        expect(e.text).not.toMatch(/experimenter|virulence|generation|undefined|NaN|at age|Creature \d/);
        expect(e.kind, e.text).not.toBe('other');
      }
    }
    expect(dead).toBeGreaterThan(5);
  });

  it('and every name written in the log is found', () => {
    for (const a of sim.state.agents) {
      for (const e of creatureStory(sim, a.id)!.entries) {
        if (/^(Attacked by|Killed|Saved from|Helped|Followed|Had a child)/.test(e.text)) expect(e.parts.some((p) => p.who), e.text).toBe(true);
      }
    }
  });
});
