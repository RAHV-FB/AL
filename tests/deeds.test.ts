/**
 * What the user did, in the same words everywhere: the log, the notice, the Undo button, the story. A meteor names
 * whom it hit and whose store burned, a tribe it ended is told with all it killed, a hungry creature was fed and
 * not healed, a wall is built, and groups added one after another are counted together.
 */
import { describe, expect, it } from 'vitest';
import { careDone, hitText, landDone, whomText } from '../src/sim/deeds';
import { randomGenes } from '../src/sim/genetics';
import { applyIntervention } from '../src/sim/interventions';
import { createAgent } from '../src/sim/lifecycle';
import { Simulation } from '../src/sim/simulation';
import { SOCIAL_TUNING, foundTribe, updateSocial } from '../src/sim/social';
import { NONE, TERRAIN, type Agent, type ScenarioDef, type Tribe } from '../src/sim/types';
import { actionLabel } from '../src/ui/history';
import { worldBeats } from '../src/ui/story-events';
import { buildStory } from '../src/ui/story-data';

const EMPTY: ScenarioDef = { id: 'deeds-test', name: 'Deeds', tagline: '', description: '', lookFor: [], config: {}, world: {}, populations: [], scheduled: [] };

function makeSim(): Simulation {
  const sim = Simulation.create({ scenario: EMPTY, seed: 3, config: { worldWidth: 100, worldHeight: 100, disasterRate: 0 } });
  sim.state.world.terrain.fill(TERRAIN.Grass);
  stepSocial(sim, 1);
  return sim;
}
function stepSocial(sim: Simulation, ticks: number): void {
  for (let i = 0; i < ticks; i++) {
    sim.spatial.rebuild(sim.state.agents);
    updateSocial(sim);
    sim.flush();
    sim.state.tick++;
  }
}
function tribe(sim: Simulation, n: number, x: number, y: number, name: string): { t: Tribe; list: Agent[] } {
  const list = Array.from({ length: n }, (_, i) => {
    const a = createAgent(sim, { x: x + (i % 9), y: y + Math.floor(i / 9), genes: randomGenes(sim.rng) });
    a.age = a.traits.maturityAge + 200;
    sim.addAgent(a);
    return a;
  });
  return { t: foundTribe(sim, list[0], list.slice(1), name), list };
}
const messages = (sim: Simulation, re: RegExp): string[] => sim.state.events.map((e) => e.message).filter((m) => re.test(m));

describe('the words of a deed', () => {
  it('a wall is built, other land is turned into something', () => {
    expect(landDone(TERRAIN.Wall)).toBe('built a wall');
    expect(landDone(TERRAIN.Wall, 1)).toBe('built a wall of 1 tile');
    expect(landDone(TERRAIN.Forest, 12)).toBe('turned 12 tiles into forest');
    expect(landDone(TERRAIN.Rock)).toBe('turned land into mountains');
    expect(landDone([TERRAIN.Sand, TERRAIN.Wall, TERRAIN.Water, TERRAIN.Wall])).toBe('built a wall and turned land into sand and shallow water');
  });

  it('help is called what it was, and nothing that was not done', () => {
    expect(['Healed, fed and given rest by you', 'Fed and cured by you', 'Fed and given rest by you', 'Given rest by you', ''].map((d) => careDone(d, 'Bro'))).toEqual(['fed and healed Bro', 'fed and cured Bro', 'fed Bro', 'gave Bro rest', 'helped Bro']);
  });

  it('those hit are named by tribe, the most first and at most three', () => {
    const names = ['Sherkin', 'Broumbumari', 'The Wolf Pack', 'Reeds', 'Fens'];
    const whom = (...by: [number, number][]): string => whomText((id) => (names[id] ? { name: names[id] } : undefined), new Map(by));
    expect(whom([1, 9], [0, 41])).toBe('41 Sherkin and 9 Broumbumari');
    expect(whom([0, 41], [1, 9], [2, 5], [3, 3], [4, 1])).toBe('41 Sherkin, 9 Broumbumari, 5 of the Wolf Pack and 4 others');
    expect(whom([0, 4], [1, 1], [NONE, 2])).toBe('4 Sherkin, 1 of the Broumbumari and 2 without a tribe');
    expect([whom([0, 7]), whom([2, 1]), whom([NONE, 7])]).toEqual(['all from the Sherkin', 'from the Wolf Pack', '']);
    expect([hitText(50, 3, 'all from the Sherkin'), hitText(0, 3, '')]).toEqual(['50 killed (all from the Sherkin), 3 injured', '0 killed, 3 injured']);
  });
});

describe('a meteor', () => {
  it('names whom it killed, whose store burned, and tells the end of a tribe with all it killed', () => {
    const sim = makeSim();
    const a = tribe(sim, 60, 300, 300, 'Reeds');
    const b = tribe(sim, 9, 306, 300, 'Fens');
    tribe(sim, 5, 700, 700, 'Moor');
    stepSocial(sim, SOCIAL_TUNING.tribePeriod);
    for (const { t } of [a, b]) Object.assign(t, { homeX: 300, homeY: 300, stockpile: t === a.t ? 200 : 0 });
    a.t.peakMembers = 64;
    b.t.peakMembers = 7; // two were born since they were last counted
    sim.state.tick += sim.config.dayLength;
    applyIntervention(sim, { kind: 'disaster', disaster: 'meteor', x: 304, y: 304, radius: 80, intensity: 1, duration: 60 });
    const [said] = messages(sim, /meteor/);
    expect(said).toMatch(/^You dropped a meteor in the .+ \(20 tiles wide\): 69 killed \(60 Reeds and 9 Fens\), 0 injured\. \d+ food stored by the Reeds burned\.$/);
    expect(sim.state.events.at(-1)!.tribes).toEqual([a.t.id, b.t.id]);
    stepSocial(sim, SOCIAL_TUNING.tribePeriod + 1);
    expect(messages(sim, /died out/)).toEqual([
      expect.stringMatching(/^The Reeds have died out after 1\.1 days\. Your meteor killed 60 of them at once\. They were 64 at their peak\.$/),
      expect.stringMatching(/^The Fens have died out after 1\.1 days\. Your meteor killed 9 of them at once\.$/),
    ]);
    expect(worldBeats(sim).map((x) => x.text).join(' ')).toContain('It killed 69 creatures (60 Reeds and 9 Fens).');
  });
});

describe('help', () => {
  it('a creature that was only hungry was fed: on the button, and later in the story', () => {
    const sim = makeSim();
    const { list } = tribe(sim, 5, 300, 300, 'Reeds');
    const [bro, ill] = list;
    for (const a of list) Object.assign(a, { health: a.traits.maxHealth, energy: 1, food: a.traits.maxFood });
    bro.food = 0.4 * bro.traits.maxFood;
    ill.health = 0.3 * ill.traits.maxHealth;
    const iv = { kind: 'boostAgent', id: bro.id } as const;
    expect(actionLabel(iv, sim)).toBe(`Fed ${bro.name}`);
    expect(actionLabel({ ...iv, id: ill.id }, sim)).toBe(`Healed ${ill.name}`);
    const at = sim.tick;
    for (const id of [bro.id, ill.id]) sim.enqueue({ kind: 'boostAgent', id });
    sim.applyPending();
    sim.state.tick += 5;
    sim.killAgent(ill, 'disaster');
    sim.state.tick += 35;
    // it is full now: what was done then stands in its life log
    expect([actionLabel(iv, sim, at), actionLabel(iv, sim, at + 1)]).toEqual([`Fed ${bro.name}`, `Helped ${bro.name}`]);
    const you = buildStory(sim).you.join(' ');
    expect(you).toContain(`you fed ${bro.name}`);
    expect(you).toContain(`you healed ${ill.name}, who was killed by a disaster less than an hour later.`);
  });
});

describe('creatures added', () => {
  it('in several clicks are one line of the story, with all of them', () => {
    const sim = makeSim();
    tribe(sim, 20, 300, 300, 'Reeds');
    sim.state.tick += 40;
    for (let i = 0; i < 6; i++) sim.enqueue({ kind: 'spawn', x: 500, y: 500, count: 57, radius: 80, tribe: 'none' });
    sim.applyPending();
    sim.state.tick += 40;
    const told = worldBeats(sim).map((x) => x.text).filter((t) => t.startsWith('You added'));
    expect(told).toEqual(['You added 342 creatures in six groups.']);
  });
});
