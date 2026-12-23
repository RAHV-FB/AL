/**
 * What the log says about peoples and creatures, each thing once and every sentence true: how a tribe grows, splits,
 * goes to war and comes to its end; records; the first meeting of two peoples; a people that shrinks; a famine; the
 * death of a founder. A loaded run tells the same, and an old save never calls old things new.
 */
import { describe, expect, it } from 'vitest';
import { BEATS, livingDescendants, tellChildren, tellDeath, tellKills, toldOf } from '../src/sim/beats';
import { randomGenes } from '../src/sim/genetics';
import { createAgent } from '../src/sim/lifecycle';
import { deserializeState, loadSim, serializeSim, validateSave } from '../src/sim/persistence';
import { Simulation } from '../src/sim/simulation';
import { SOCIAL_TUNING, attack, changeTribeRelation, foundTribe, joinTribe, leaveTribe, updateSocial } from '../src/sim/social';
import { chooseBeats, worldBeats } from '../src/ui/story-events';
import { NONE, TERRAIN, type Agent, type DeathCause, type ScenarioDef, type SimEvent, type Tribe } from '../src/sim/types';

const EMPTY: ScenarioDef = { id: 'story-test', name: 'Story test', tagline: '', description: '', lookFor: [], config: {}, world: {}, populations: [], scheduled: [] };
const DAY = 600;

function makeSim(seed = 1): Simulation {
  const sim = Simulation.create({ scenario: EMPTY, seed, config: { worldWidth: 100, worldHeight: 100, disasterRate: 0 } });
  sim.state.world.terrain.fill(TERRAIN.Grass);
  stepSocial(sim, 1); // the run has begun: nothing has been told yet
  return sim;
}

function spawn(sim: Simulation, x: number, y: number, parents?: [number, number]): Agent {
  const a = createAgent(sim, { x, y, genes: randomGenes(sim.rng), ...(parents ? { parents } : {}) });
  a.age = a.traits.maturityAge + 200;
  a.traits.sociability = 0.6; // nobody leaves for a life alone
  a.food = a.traits.maxFood * 0.8;
  sim.addAgent(a);
  return a;
}
const group = (sim: Simulation, n: number, x: number, y: number): Agent[] => Array.from({ length: n }, (_, i) => spawn(sim, x + (i % 8) * 4, y + Math.floor(i / 8) * 4));
function tribe(sim: Simulation, n: number, x: number, y: number, name: string): { t: Tribe; list: Agent[] } {
  const list = group(sim, n, x, y);
  return { t: foundTribe(sim, list[0], list.slice(1), name), list };
}

/** Advance only the social system. */
function stepSocial(sim: Simulation, ticks: number): void {
  for (let i = 0; i < ticks; i++) {
    sim.spatial.rebuild(sim.state.agents);
    updateSocial(sim);
    sim.flush();
    sim.state.tick++;
  }
}
/** The next recount of the tribes. */
const recount = (sim: Simulation): void => stepSocial(sim, SOCIAL_TUNING.tribePeriod);
/** Creatures die in the course of a tick, as they do in a run (before the social systems look). */
function die(sim: Simulation, list: Agent[], cause: DeathCause): void {
  const s = sim as unknown as { stepping: boolean };
  s.stepping = true;
  for (const a of list) sim.killAgent(a, cause);
  s.stepping = false;
  stepSocial(sim, 1);
}

const found = (sim: Simulation, re: RegExp): SimEvent[] => sim.state.events.filter((e) => re.test(e.message));
const log = (sim: Simulation, re: RegExp): string[] => found(sim, re).map((e) => e.message);

describe('tribes in the log', () => {
  it('a tribe that grows by joining gets its milestones, and several of a size share one entry', () => {
    const sim = makeSim();
    const a = tribe(sim, 20, 100, 100, 'Reeds');
    const b = tribe(sim, 20, 600, 600, 'Fens');
    sim.state.tick += DAY;
    recount(sim);
    expect(log(sim, /grown to/)).toEqual([]);
    for (const { t, x } of [{ t: a.t, x: 100 }, { t: b.t, x: 600 }]) for (const o of group(sim, 6, x, x)) joinTribe(sim, o, t.id);
    recount(sim);
    const [e] = found(sim, /grown to/);
    expect(e.message).toBe('Two tribes have grown to 25 members: the Reeds and the Fens.');
    expect([e.tribeId, e.tribes]).toEqual([a.t.id, [b.t.id]]);
    // 50 is told on its own; falling back and growing again is not told twice
    for (const o of group(sim, 24, 100, 140)) joinTribe(sim, o, a.t.id);
    recount(sim);
    expect(log(sim, /grown to/)).toEqual(['Two tribes have grown to 25 members: the Reeds and the Fens.', 'The Reeds have grown to 50 members.']);
    for (const o of b.list.slice(0, 10)) leaveTribe(sim, o);
    recount(sim);
    for (const o of b.list.slice(0, 10)) joinTribe(sim, o, b.t.id);
    recount(sim);
    expect(log(sim, /grown to/)).toHaveLength(2);
  });

  it('a tribe that starts out with 60 members has not grown to 50, and 25 are no news among three hundred', () => {
    const sim = makeSim();
    tribe(sim, 60, 100, 100, 'Reeds');
    const { t } = tribe(sim, 20, 600, 600, 'Fens');
    recount(sim);
    sim.state.tick += DAY;
    recount(sim);
    expect(log(sim, /grown to/)).toEqual([]);
    group(sim, 220, 300, 100);
    for (const o of group(sim, 10, 600, 640)) joinTribe(sim, o, t.id);
    recount(sim);
    expect([t.peakMembers, log(sim, /grown to/)]).toEqual([30, []]);
  });

  it('a size is news of the first tribe that reaches it, not of the others after it', () => {
    const sim = makeSim();
    const a = tribe(sim, 40, 100, 100, 'Reeds');
    const b = tribe(sim, 40, 600, 600, 'Fens');
    sim.state.tick += DAY;
    recount(sim);
    for (const { t, x, n } of [{ t: a.t, x: 100, n: 12 }, { t: b.t, x: 600, n: 0 }, { t: b.t, x: 600, n: 15 }]) {
      for (const o of group(sim, n, x, x + 40)) joinTribe(sim, o, t.id);
      recount(sim);
    }
    expect([b.t.peakMembers, log(sim, /grown to/)]).toEqual([55, ['The Reeds have grown to 50 members.']]);
  });

  it('one entry tells of the first killing in the world, and one of the first between two tribes', () => {
    const sim = makeSim();
    const a = tribe(sim, 30, 100, 100, 'Reeds');
    const b = tribe(sim, 30, 130, 100, 'Fens');
    const c = tribe(sim, 30, 600, 600, 'Moor');
    const kill = (x: Agent, y: Agent): void => {
      y.x = x.x + 3;
      y.y = x.y;
      y.health = 0.01;
      x.health = x.traits.maxHealth;
      sim.state.tick += SOCIAL_TUNING.incidentGap + 1;
      sim.spatial.rebuild(sim.state.agents);
      attack(sim, x, y);
      expect(y.alive).toBe(false);
    };
    kill(a.list[0], b.list[0]);
    kill(a.list[1], b.list[1]);
    kill(c.list[0], a.list[2]);
    // a tribe that has split off is still the same people
    const nt = foundTribe(sim, a.list[10], a.list.slice(11), 'Dunes');
    nt.parentTribeId = a.t.id;
    kill(c.list[1], a.list[12]);
    const first = found(sim, /First/);
    expect(first.map((e) => e.message)).toEqual([
      `First blood: ${a.list[0].name} of the Reeds killed ${b.list[0].name}, founder of the Fens.`,
      `First killing between the Moor and the Reeds: ${c.list[0].name} killed ${a.list[2].name}.`,
    ]);
    expect([first[0].agentId, first[0].agents, first[0].tribeId, first[0].tribes]).toEqual([a.list[0].id, [b.list[0].id], a.t.id, [b.t.id]]);
  });

  it('the killing or raid that starts a war is the reason in its entry, not an entry of its own', () => {
    const sim = makeSim();
    const a = tribe(sim, 6, 100, 100, 'Reeds');
    const b = tribe(sim, 6, 130, 100, 'Fens');
    const c = tribe(sim, 6, 160, 100, 'Moor');
    changeTribeRelation(sim, a.t, b.t, -0.47);
    changeTribeRelation(sim, c.t, b.t, -0.47);
    const strike = (k: Agent, v: Agent, health: number): void => {
      v.x = k.x + 3;
      v.y = k.y;
      v.health = health;
      sim.spatial.rebuild(sim.state.agents);
      attack(sim, k, v);
    };
    const [k, v] = [a.list[0], b.list[0]];
    strike(k, v, 0.01);
    const war = found(sim, /^War/);
    expect(war.map((e) => e.message)).toEqual([`War: the Reeds and the Fens are now at war, after ${k.name} of the Reeds killed ${v.name}, founder of the Fens.`]);
    expect([war[0].tribeId, war[0].tribes, war[0].agents]).toEqual([a.t.id, [b.t.id], [k.id, v.id]]);
    stepSocial(sim, 1);
    expect(log(sim, new RegExp(`First|${v.name}`))).toHaveLength(1); // the same killing is told nowhere else
    // an attack that nobody died of
    const [p, q] = [c.list[1], b.list[1]];
    strike(p, q, q.traits.maxHealth);
    expect(q.alive).toBe(true);
    expect(log(sim, /^War/)[1]).toBe(`War: the Moor and the Fens are now at war, after ${p.name} of the Moor attacked ${q.name}.`);
  });

  it('peace says how long the war was and what it cost', () => {
    const sim = makeSim();
    const a = tribe(sim, 6, 100, 100, 'Reeds');
    const b = tribe(sim, 6, 600, 600, 'Fens');
    changeTribeRelation(sim, a.t, b.t, -0.8);
    sim.state.tick += 1.5 * DAY;
    changeTribeRelation(sim, a.t, b.t, 0.8);
    expect(log(sim, /^(War|Peace)/)).toEqual(['War: the Reeds and the Fens are now at war.', 'Peace: the Reeds and the Fens have ended their war after 1.5 days. Nobody was killed.']);
  });

  it('a split is told once, with the friendship and the wars it starts out with', () => {
    const sim = makeSim(6);
    const near = group(sim, 30, 150, 150);
    const away = group(sim, 26, 640, 640);
    const t = foundTribe(sim, near[0], [...near.slice(1), ...away], 'Reeds');
    const foe = tribe(sim, 30, 150, 640, 'Fens');
    Object.assign(t, { homeX: 160, homeY: 160, foundedTick: -5000 });
    changeTribeRelation(sim, t, foe.t, -0.95);
    // peace is far off: the enmity is renewed all the time
    for (let k = 0; k < 40 && !sim.state.tribes.some((x) => x.parentTribeId === t.id); k++) {
      recount(sim);
      t.relations[foe.t.id] = foe.t.relations[t.id] = -0.95;
    }
    const nt = sim.state.tribes.find((x) => x.parentTribeId === t.id)!;
    const [e] = found(sim, /split from/);
    const founder = sim.getAgent(nt.founderId)!;
    expect(e.message).toBe(`The ${nt.name} split from the Reeds: ${nt.members} members follow ${founder.name} and part as friends. Both are at war with the Fens.`);
    expect([e.agentId, e.tribeId, e.tribes]).toEqual([founder.id, nt.id, [t.id, foe.t.id]]);
    stepSocial(sim, 4 * DAY); // the friendship fades, the wars cool: only the peace is news
    expect(log(sim, /[Aa]lliance|allies|^War/)).toEqual(['War: the Reeds and the Fens are now at war.']);
    expect(log(sim, /meet for the first time|down to/)).toEqual([]);
  });
});

describe('the end of a tribe', () => {
  it('died out: of what, how large it was, and that its war is over', () => {
    const sim = makeSim();
    const a = tribe(sim, 12, 100, 100, 'Reeds');
    const b = tribe(sim, 6, 600, 600, 'Fens');
    changeTribeRelation(sim, a.t, b.t, -0.8);
    sim.state.tick += DAY;
    die(sim, a.list.slice(0, 3), 'old_age');
    die(sim, a.list.slice(3), 'starvation');
    recount(sim);
    const [e] = found(sim, /died out/);
    // the latest losses count (half of its largest size): the three who died of old age were lost before
    expect(e.message).toMatch(/^The Reeds have died out after 1(\.1)? days?\. All of their last 6 members died of hunger\. They were 12 at their peak\. Their war with the Fens is over\.$/);
    expect([e.severity, e.tribeId, e.tribes]).toEqual(['major', a.t.id, [b.t.id]]);
  });

  it('several that all died of the same thing at the same time share one entry', () => {
    const sim = makeSim();
    const a = tribe(sim, 5, 100, 100, 'Reeds');
    const b = tribe(sim, 12, 600, 600, 'Fens');
    const c = tribe(sim, 6, 100, 600, 'Moor');
    die(sim, [...a.list, ...b.list], 'starvation');
    die(sim, c.list, 'disease');
    recount(sim);
    const ends = found(sim, /died out/);
    expect(ends.map((e) => [e.message, e.severity, e.tribeId, e.tribes])).toEqual([
      ['Two tribes have died out, all of hunger: the Fens (12 members at their peak) and the Reeds (5).', 'major', b.t.id, [a.t.id]],
      [expect.stringMatching(/^The Moor have died out on their first day\. All of their last 3 members died of disease\. They were 6 at their peak\.$/), 'bad', c.t.id, undefined],
    ]);
  });

  it('of many that end together only the largest are named, and the entry is the same after a save', () => {
    const sim = makeSim();
    const all = Array.from({ length: 30 }, (_, i) => tribe(sim, 3 + (i % 2), 60 + (i % 6) * 110, 60 + Math.floor(i / 6) * 110, `Long Name of People Number ${i}`));
    die(sim, all.flatMap((o) => o.list), 'removed');
    recount(sim);
    const [e, ...rest] = found(sim, /died out/);
    expect(rest).toEqual([]);
    expect(e.message).toMatch(/^30 tribes have died out, all removed by you: the Long Name of People Number 1 \(4 members at their peak\), .* and 22 others\.$/);
    expect(e.tribes).toHaveLength(7);
    const warnings: string[] = [];
    const next = loadSim(serializeSim(sim), { warnings });
    expect(warnings).toEqual([]);
    expect(next.state.events).toEqual(sim.state.events);
  });

  it('names the people that killed most of them', () => {
    const sim = makeSim();
    const a = tribe(sim, 5, 100, 100, 'Reeds');
    const b = tribe(sim, 12, 130, 100, 'Fens');
    a.list.forEach((v, i) => {
      const k = b.list[i];
      Object.assign(v, { x: k.x + 3, y: k.y, health: 0.01 });
      k.health = k.traits.maxHealth;
      sim.spatial.rebuild(sim.state.agents);
      attack(sim, k, v);
    });
    recount(sim);
    expect(log(sim, /died out/)[0]).toMatch(/ All of their last 3 members died in fights\. The Fens killed 5 of them in all\. They were 5 at their peak\./);
  });

  it('broken up, not died out, when the last ones joined another tribe or went off alone', () => {
    const sim = makeSim();
    const a = tribe(sim, 4, 100, 100, 'Reeds');
    const b = tribe(sim, 12, 600, 600, 'Fens');
    const c = tribe(sim, 4, 100, 600, 'Moor');
    die(sim, a.list.slice(0, 1), 'starvation');
    for (const o of a.list.slice(1)) joinTribe(sim, o, b.t.id);
    die(sim, c.list.slice(0, 2), 'disease');
    leaveTribe(sim, c.list[2]);
    leaveTribe(sim, c.list[3]);
    for (const o of sim.state.agents) o.traits.sociability = 0.36; // the two stay alone
    recount(sim);
    const [e, f] = found(sim, /broken up/);
    expect(e.message).toMatch(/^The Reeds have broken up on their first day: the last 3 joined the Fens\. They were 4 at their peak\.$/);
    expect(e.tribes).toEqual([b.t.id]);
    expect(f.message).toMatch(/^The Moor have broken up on their first day: the last 2 went off to live alone\. They were 4 at their peak\.$/);
    expect(log(sim, /died out/)).toEqual([]);
  });
});

describe('records', () => {
  it('children from 6 up and kills from 3 up, each number once and about a third apart', () => {
    const sim = makeSim();
    const { list } = tribe(sim, 3, 100, 100, 'Reeds');
    for (let n = 1; n <= 9; n++) {
      for (const a of list) {
        a.offspring = n;
        a.stats.kills = n;
        tellChildren(sim, a);
        tellKills(sim, a);
      }
    }
    expect(log(sim, /children/)).toEqual([6, 8].map((n) => `${list[0].name} of the Reeds has had ${n} children, more than any other creature so far.`));
    expect(log(sim, /has killed/)).toEqual([3, 5, 7].map((n) => `${list[0].name} of the Reeds has killed ${n} others, more than any other creature so far.`));
    expect(found(sim, /children/)[0].agentId).toBe(list[0].id);
  });

  it('the oldest creature is told at its death, and only when none has lived longer', () => {
    const sim = makeSim();
    const [a, b, c, d] = group(sim, 4, 100, 100);
    const age = (o: Agent, days: number): void => {
      sim.lineageById.get(o.id)!.birthTick = sim.tick - days * DAY;
      o.age = days * DAY;
    };
    sim.state.tick += 20 * DAY;
    age(a, 9.9);
    age(b, 12.1);
    age(c, 12.5);
    age(d, 11.9);
    die(sim, [a], 'old_age'); // no great age
    die(sim, [b], 'old_age'); // two living ones are older
    die(sim, [c], 'old_age');
    die(sim, [d], 'old_age'); // c was older
    expect(log(sim, /older than/)).toEqual([`${c.name} died of old age at 12 days, older than any creature before.`]);
  });

  it('the death of a founder with a large living family, by its cause', () => {
    const sim = makeSim();
    const { t, list } = tribe(sim, 5, 100, 100, 'Reeds');
    const [hin, mate] = list;
    const kids = Array.from({ length: 6 }, () => spawn(sim, 100, 100, [hin.id, mate.id]));
    for (const k of kids) for (let i = 0; i < 3; i++) spawn(sim, 100, 100, [k.id, mate.id]);
    hin.offspring = 6;
    hin.age = 7.4 * DAY;
    die(sim, [kids[3]], 'disease');
    expect(livingDescendants(sim, hin.id)).toBe(23);
    die(sim, [hin], 'old_age');
    const [e] = found(sim, /founder/);
    expect(e.message).toBe(`${hin.name}, founder of the Reeds, died of old age at 7 days. 23 living descendants.`);
    expect([e.agentId, e.tribeId]).toEqual([hin.id, t.id]);
    // an ordinary death is not news
    mate.offspring = 0;
    die(sim, [mate], 'old_age');
    expect(log(sim, new RegExp(mate.name))).toEqual([]);
  });
});

describe('founders', () => {
  it('without a family are told when their tribe is large and it is the first of its people, or when they were killed', () => {
    const sim = makeSim();
    const a = tribe(sim, 25, 100, 100, 'Reeds');
    const b = tribe(sim, 25, 600, 600, 'Fens');
    const c = tribe(sim, 25, 100, 600, 'Moor');
    const d = tribe(sim, 25, 600, 100, 'Dunes');
    b.t.parentTribeId = c.t.parentTribeId = a.t.id;
    for (const { list } of [a, b, c, d]) list[0].age = 8 * DAY + 5;
    recount(sim);
    die(sim, [a.list[0], b.list[0]], 'old_age');
    die(sim, [c.list[0]], 'combat');
    toldOf(sim).famine = { from: sim.tick, starved: 50, tribes: 0 };
    die(sim, [d.list[0]], 'starvation');
    expect(log(sim, /founder/)).toEqual([
      `${a.list[0].name}, founder of the Reeds, died of old age at 8 days. The tribe has 24 members.`,
      `First blood: ${c.list[0].name}, founder of the Moor, was killed in a fight at the age of 8 days. The tribe has 24 members.`,
    ]);
    // the first to starve was no news of the famine, but it is the first
    expect(log(sim, /^First death/)).toEqual([expect.stringMatching(`^First death from hunger: ${d.list[0].name} of the Dunes starved in the `)]);
  });

  it('are named with the one who killed them, also when that was a helper of the attacked', () => {
    const sim = makeSim();
    const a = tribe(sim, 25, 100, 100, 'Reeds');
    const b = tribe(sim, 25, 130, 100, 'Moor');
    b.list[0].age = 8 * DAY + 5;
    const fight = (x: Agent, y: Agent): void => {
      y.x = x.x + 3;
      y.y = x.y;
      sim.state.tick += SOCIAL_TUNING.incidentGap + 1;
      sim.spatial.rebuild(sim.state.agents);
      const s = sim as unknown as { stepping: boolean };
      s.stepping = true; // in the course of a tick, as in a run
      attack(sim, x, y);
      s.stepping = false;
      stepSocial(sim, 1);
    };
    b.list[1].health = 0.01;
    fight(a.list[0], b.list[1]); // the first killing between the two, told as such
    a.list[0].traits.maxHealth = a.list[0].health = 1e4;
    b.list[0].health = 0.01;
    fight(b.list[0], a.list[0]); // the founder attacks and is struck down
    expect(b.list[0].alive).toBe(false);
    const [e] = found(sim, /was killed by/);
    expect(e.message).toBe(`${b.list[0].name}, founder of the Moor, was killed by ${a.list[0].name} of the Reeds at the age of 8 days. The tribe has 23 members.`);
    expect([e.agentId, e.agents, e.tribeId]).toEqual([b.list[0].id, [a.list[0].id], b.t.id]);
    expect(log(sim, new RegExp(b.list[0].name))).toHaveLength(1);
  });
});

describe('peoples', () => {
  it('meet for the first time once, where their lands touch', () => {
    const sim = makeSim();
    const a = tribe(sim, 10, 100, 100, 'Reeds');
    const b = tribe(sim, 10, 150, 100, 'Fens');
    const c = tribe(sim, 10, 600, 600, 'Moor');
    for (const { t } of [a, b, c]) t.foundedTick -= 2 * DAY;
    stepSocial(sim, 3 * SOCIAL_TUNING.territoryPeriod);
    const met = found(sim, /meet for the first time/);
    expect(met.map((e) => e.message)).toEqual(['The Reeds and the Fens meet for the first time, in the north-west.']);
    expect([met[0].tribeId, met[0].tribes]).toEqual([a.t.id, [b.t.id]]);
    expect(Math.hypot(met[0].x! - 130, met[0].y! - 110)).toBeLessThan(80);
    // the Moor have met nobody yet; the Reeds have, but a new people is news to them
    for (const o of c.list) Object.assign(o, { x: o.x - 450, y: o.y - 500 });
    Object.assign(c.t, { homeX: 200, homeY: 100 });
    stepSocial(sim, 3 * SOCIAL_TUNING.territoryPeriod);
    expect(log(sim, /meet for the first time/)).toHaveLength(2);
    // a tribe that came to be next to others did not meet them
    const d = tribe(sim, 10, 250, 100, 'Dunes');
    stepSocial(sim, 3 * SOCIAL_TUNING.territoryPeriod);
    expect([d.t.territory > 0, log(sim, /meet for the first time/).length]).toEqual([true, 2]);
  });

  it('a people that has lost half its members, and one with only a few left', () => {
    const sim = makeSim();
    const a = tribe(sim, 40, 100, 100, 'Reeds');
    group(sim, 60, 600, 600);
    recount(sim);
    sim.state.tick += DAY;
    die(sim, a.list.slice(0, 15), 'combat');
    die(sim, a.list.slice(15, 21), 'old_age');
    recount(sim);
    const day = 1;
    expect(log(sim, /down to|left/)).toEqual([`The Reeds are down to 19 members, from 40 on day ${day}. 21 have died since, 15 of them in fights.`]);
    die(sim, a.list.slice(21, 36), 'disease');
    recount(sim);
    expect(log(sim, /Only/)).toEqual([`Only 4 of the Reeds are left, from 19 on day 2. 15 have died since, all of them of disease.`]);
    // once is enough
    die(sim, a.list.slice(36, 38), 'disease');
    recount(sim);
    expect(log(sim, /down to|Only/)).toHaveLength(2);
  });

  it('shrinking with everybody else is not a fall of its own', () => {
    const sim = makeSim();
    const a = tribe(sim, 40, 100, 100, 'Reeds');
    const others = group(sim, 60, 600, 600);
    recount(sim);
    die(sim, [...a.list.slice(0, 22), ...others.slice(0, 32)], 'old_age');
    recount(sim);
    expect(log(sim, /down to/)).toEqual([]);
  });

  it('a famine is told when it begins and when it is over, with what it cost', () => {
    const sim = makeSim();
    const list = group(sim, 100, 100, 100);
    const a = tribe(sim, 4, 600, 600, 'Reeds');
    for (const o of [...list, ...a.list]) o.food = 0.1 * o.traits.maxFood;
    die(sim, list.slice(0, 3), 'starvation');
    recount(sim);
    expect(log(sim, /[Ff]amine/)).toEqual([]); // hungry, but hardly anybody died
    die(sim, list.slice(3, 9), 'starvation');
    recount(sim);
    expect(log(sim, /[Ff]amine/)).toEqual(['Famine: 9 creatures have starved in the past day, and 95 of the 95 still alive have a stomach less than a quarter full.']);
    die(sim, [...list.slice(9, 20), ...a.list], 'starvation');
    recount(sim);
    for (const o of sim.state.agents) o.food = o.traits.maxFood;
    stepSocial(sim, 1.5 * DAY);
    const [, end] = log(sim, /[Ff]amine/);
    expect(end).toMatch(/^The famine is over after [\d.]+ days?\. 24 creatures starved, and 1 tribe came to an end\.$/);
    expect(log(sim, /[Ff]amine/)).toHaveLength(2);
  });

  it('no famine begins when the last ones have starved: nobody is left to be hungry', () => {
    const sim = makeSim();
    const list = group(sim, 9, 100, 100);
    for (const o of list) o.food = 0;
    die(sim, list, 'starvation');
    recount(sim);
    expect(sim.state.agents.filter((a) => a.alive)).toEqual([]);
    expect(log(sim, /[Ff]amine/)).toEqual([]);
  });
});

describe('the story page retells these entries', () => {
  it('in the past tense, with the size of a split and the lives the user cost', () => {
    const sim = makeSim();
    const { t, list } = tribe(sim, 40, 100, 100, 'Reeds');
    const nt = foundTribe(sim, list[30], list.slice(31), 'Fens');
    sim.state.tick += DAY;
    Object.assign(nt, { parentTribeId: t.id, foundedTick: sim.tick });
    const at = { x: 100, y: 100, tribeId: t.id };
    sim.log('tribe', 'major', `The Fens split from the Reeds: 10 members follow ${list[30].name} and part as friends.`, { ...at, tribeId: nt.id });
    sim.log('tribe', 'bad', 'The Reeds are down to 14 members, from 30 on day 1. 16 have died since, all of them in fights.', at);
    sim.log('tribe', 'bad', 'Only 1 of the Reeds is left, from 14 on day 2. 13 have died since, all of them of hunger.', at);
    sim.log('tribe', 'info', 'The Reeds and the Moor meet for the first time, in the north.', at);
    sim.log('conflict', 'bad', 'First killing between the Reeds and the Moor: Kru killed Hin, founder of the Moor.', at);
    sim.log('conflict', 'bad', 'Kru of the Reeds has killed 5 others, more than any other creature so far.', { ...at, agentId: list[1].id });
    sim.log('population', 'bad', 'Famine: 61 creatures have starved in the past day, and 221 of the 1050 still alive have a stomach less than a quarter full.');
    sim.log('population', 'good', 'The famine is over after 3.2 days. 812 creatures starved, and 9 tribes came to an end.');
    sim.log('intervention', 'bad', 'You built a wall of 12 tiles. 3 creatures had to move. 5 creatures had nowhere to go and died.', { x: 100, y: 100 });
    const texts = worldBeats(sim).map((b) => b.text);
    for (const line of [
      `A group of 10 left the Reeds and became a tribe of its own, the Fens, led by ${list[30].name}.`,
      'The Reeds were down to 14 members, from 30 on day 1.',
      'Only 1 of the Reeds was left, from 14 on day 2.',
      'The Reeds and the Moor met for the first time.',
      'Kru killed Hin, founder of the Moor. It was the first killing between the Reeds and the Moor.',
      'Kru of the Reeds had now killed five others.',
      'A famine began: 61 creatures had starved within a day, and 221 of the 1050 still alive were very hungry.',
      'The famine was over after 3.2 days. 812 creatures starved, and 9 tribes came to an end.',
      'You changed the land, and 5 creatures died because of it.',
    ]) expect(texts).toContain(line);
  });

  it('wars, killings and endings go by the tribes, whatever is typed as their names', () => {
    const sim = makeSim();
    const a = tribe(sim, 30, 100, 100, 'Salt and the Pepper');
    const b = tribe(sim, 30, 130, 100, 'Dr. No, Esq.');
    const c = tribe(sim, 30, 600, 600, 'Dr. No, Esq.'); // one name for two tribes
    const d = tribe(sim, 30, 600, 100, 'Raided the Your Majesty');
    sim.state.tick = 3 * DAY;
    changeTribeRelation(sim, a.t, b.t, -1);
    const wars = (): string[] => worldBeats(sim).filter((x) => x.group === 'war').map((x) => x.text);
    expect(wars()).toEqual(['The Salt and the Pepper and the Dr. No, Esq. went to war. They are still at war.']);
    sim.state.tick += DAY;
    changeTribeRelation(sim, c.t, a.t, -1);
    expect(wars()).toEqual(['The Salt and the Pepper went to war with the Dr. No, Esq., and later with the Dr. No, Esq. (day 5).']);
    sim.state.tick += DAY;
    changeTribeRelation(sim, d.t, c.t, -1);
    sim.state.tick += DAY;
    for (let i = 0; i < 6; i++) changeTribeRelation(sim, c.t, d.t, 0.5);
    expect(wars()).toContain('The Raided the Your Majesty and the Dr. No, Esq. went to war. They made peace on day 7.');

    // without the second number, as in an older save, the name says who it was
    for (const e of sim.state.events) delete e.tribes;
    expect(wars()[0]).toBe('The Salt and the Pepper went to war with the Dr. No, Esq., and later with the Dr. No, Esq. (day 5).');

    const at = { x: 100, y: 100, tribeId: a.t.id, agentId: a.list[1].id, agents: [b.list[0].id], tribes: [b.t.id] };
    sim.log('conflict', 'bad', 'First blood: Kru of the Salt and the Pepper killed Hin, founder of the Dr. No, Esq..', at);
    sim.log('conflict', 'bad', 'First killing between the Dr. No, Esq. and the Salt and the Pepper: Dun killed Vex.', { ...at, tribeId: b.t.id, tribes: [a.t.id] });
    sim.log('tribe', 'info', 'Hin, founder of the Dr. No, Esq., was killed by Kru of the Salt and the Pepper at the age of 5 days. The tribe has 12 members.', { ...at, tribeId: b.t.id });
    sim.log('tribe', 'info', 'The Raided the Your Majesty and the Dr. No, Esq. meet for the first time, in the north.', { ...at, tribeId: d.t.id, tribes: [c.t.id] });
    const texts = worldBeats(sim).map((x) => x.text);
    for (const line of [
      'Kru of the Salt and the Pepper killed Hin, founder of the Dr. No, Esq.. It was the first killing in this world.',
      'Dun killed Vex. It was the first killing between the Dr. No, Esq. and the Salt and the Pepper.',
      'Hin, founder of the Dr. No, Esq., was killed by Kru of the Salt and the Pepper at the age of 5 days.',
      'The Raided the Your Majesty and the Dr. No, Esq. met for the first time.',
    ]) expect(texts).toContain(line);
    expect(texts.filter((x) => /rob/.test(x))).toEqual([]);
  });

  it('the end of a tribe is told once: with its war, or as an event of its own', () => {
    const sim = makeSim();
    const a = tribe(sim, 30, 100, 100, 'Reeds');
    const b = tribe(sim, 12, 600, 600, 'Fens');
    sim.state.tick = 3 * DAY;
    changeTribeRelation(sim, a.t, b.t, -1);
    sim.state.tick += DAY;
    die(sim, b.list, 'combat');
    recount(sim);
    const beats = worldBeats(sim);
    const war = beats.find((x) => x.group === 'war')!;
    const gone = beats.find((x) => x.group === 'gone')!;
    expect(war.text).toBe('The Reeds and the Fens went to war. It lasted until day 5, when the Fens were gone.');
    expect(gone.text).toMatch(/^The Fens died out\. They had /);
    expect(chooseBeats([war]).map((x) => x.text)).toEqual([war.text]);
    expect(chooseBeats([war, gone]).map((x) => x.text)).toEqual(['The Reeds and the Fens went to war.', gone.text]);
  });
});

describe('what was told is remembered', () => {
  it('a loaded run tells the same as the one that went on', () => {
    const crowded: ScenarioDef = {
      ...EMPTY,
      config: { worldWidth: 90, worldHeight: 60, foodRegen: 0.8, disasterRate: 0, aggressionBias: 2, maxAgents: 260 },
      world: { waterLevel: 0.1, desertLevel: 0.05, mountainLevel: 0 },
      populations: [
        { x: 200, y: 250, count: 60, radius: 90, template: { aggression: 0.8, sociability: 0.7, fertility: 0.9, size: 0.8 }, tribe: 'new', tribeName: 'Raiders' },
        { x: 480, y: 250, count: 60, radius: 90, template: { aggression: 0.3, sociability: 0.8, fertility: 0.9 }, tribe: 'new', tribeName: 'Growers' },
        { x: 340, y: 380, count: 40, radius: 60, template: { sociability: 0.6 }, tribe: 'none' },
      ],
    };
    const sim = Simulation.create({ scenario: crowded, seed: 4 });
    sim.run(900);
    const text = serializeSim(sim);
    const loaded = Simulation.fromState(deserializeState(text));
    expect(loaded.state.told).toEqual(sim.state.told);
    expect(validateSave(text).warnings).toEqual([]);
    for (const s of [sim, loaded]) s.run(900);
    expect(loaded.state.events.map((e) => e.message)).toEqual(sim.state.events.map((e) => e.message));
    expect(loaded.state.told).toEqual(sim.state.told);
  });

  it('an older save starts with everything told that is there already', () => {
    const sim = makeSim();
    const a = tribe(sim, 10, 100, 100, 'Reeds');
    tribe(sim, 10, 150, 100, 'Fens');
    a.list[0].stats.kills = 4;
    sim.lineageById.get(a.list[1].id)!.offspring = a.list[1].offspring = 9;
    const old = spawn(sim, 300, 300);
    old.age = 12.3 * DAY;
    die(sim, [spawn(sim, 310, 300)], 'combat');
    const raw = JSON.parse(serializeSim(sim)) as { state: { told?: unknown } };
    expect(raw.state.told).toBeDefined();
    delete raw.state.told;
    const loaded = loadSim(JSON.stringify(raw));
    expect(loaded.state.told).toBeUndefined();
    expect(toldOf(loaded)).toMatchObject({ kids: 9, kills: 4, blood: true, age: 12 });
    stepSocial(loaded, 3 * SOCIAL_TUNING.territoryPeriod);
    expect(log(loaded, /meet for the first time/)).toEqual([]);
  });

  it('damaged bookkeeping is repaired, not trusted', () => {
    const sim = makeSim();
    const a = tribe(sim, 10, 100, 100, 'Reeds');
    recount(sim);
    const raw = JSON.parse(serializeSim(sim)) as { state: { told: Record<string, unknown> } };
    Object.assign(raw.state.told, { kids: -4, kills: 'many', hunger: 'no', met: [a.t.id, 99, null], high: { [a.t.id]: [10, 10, 0], 77: [1, 1, 1], x: 3 }, famine: 'yes', starved: Number.NaN });
    expect(validateSave(JSON.stringify(raw)).warnings.join(' ')).toContain('told');
    const loaded = loadSim(JSON.stringify(raw));
    expect(loaded.state.told).toEqual({ kids: 0, kills: 0, blood: false, hunger: true, ill: false, age: BEATS.minAge - 1, line: 0, met: [a.t.id], high: { [a.t.id]: [10, 10, 0] }, starved: 0 });
    loaded.run(3);
  });

  it('nobody removed by the user is counted as a story of its own', () => {
    const sim = makeSim();
    const a = spawn(sim, 100, 100);
    a.tribeId = NONE;
    a.deathCause = null;
    tellDeath(sim, a);
    expect(sim.state.events.filter((e) => e.agentId === a.id)).toEqual([]);
  });
});
