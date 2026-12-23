/**
 * The event log's own entries (src/sim/chronicle.ts and stats.ts): numbers that add up, true percentages, the first
 * one named first, one entry per event, and evolution told once per step when chance does not explain it.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { getScenario } from '../src/sim/presets';
import { CHRONICLE, fallText, logEvolution, updateChronicle } from '../src/sim/chronicle';
import { deserializeState, serializeSim } from '../src/sim/persistence';
import { attack } from '../src/sim/social';
import { emptyCauses } from '../src/sim/stats';
import { deathsText } from '../src/sim/words';
import { G, GENE_COUNT, NONE, type Agent, type DeathCause, type StatsSample } from '../src/sim/types';

/** Just enough of a Simulation for the chronicle, with a log to read. */
function fake() {
  const log: { category: string; message: string; tick: number }[] = [];
  const sim = {
    config: { dayLength: 600, maxAgents: 2000 },
    lineageById: new Map(),
    state: {
      tick: 0,
      agents: [],
      events: log,
      lineage: [] as unknown[],
      tribes: [] as unknown[],
      stats: { samples: [] as StatsSample[], sampleInterval: 30, totals: { births: 0, deaths: 0, peakPopulation: 0, peakTick: 0 } },
    },
    log(category: string, _severity: string, message: string) {
      log.push({ category, message, tick: this.state.tick });
    },
  };
  let population = 0;
  /** Take a sample at `tick` with these flows, as updateStats does. */
  const sampleAt = (tick: number, flows: { births?: number; added?: number; deaths?: Partial<Record<DeathCause, number>>; speed?: number } = {}) => {
    const deaths = Object.values(flows.deaths ?? {}).reduce((a, b) => a + b, 0);
    population += (flows.births ?? 0) + (flows.added ?? 0) - deaths;
    const st = sim.state.stats;
    st.totals.births += flows.births ?? 0;
    st.totals.deaths += deaths;
    st.totals.peakPopulation = Math.max(st.totals.peakPopulation, population);
    sim.state.tick = tick;
    const cur = {
      tick,
      population,
      births: flows.births ?? 0,
      added: st.samples.length ? (flows.added ?? 0) : 0,
      deaths,
      deathsByCause: { ...emptyCauses(), ...flows.deaths },
      maxGeneration: 0,
      geneMeans: new Array<number>(GENE_COUNT).fill(0.5).map((v, i) => (i === G.speed ? (flows.speed ?? 0.5) : v)),
      geneStd: new Array<number>(GENE_COUNT).fill(0.2),
    } as unknown as StatsSample;
    updateChronicle(sim as unknown as Simulation, cur);
    logEvolution(sim as unknown as Simulation, cur);
    st.samples.push(cur);
  };
  return { sim, log, sampleAt, said: (re: RegExp) => log.map((e) => e.message).filter((m) => re.test(m)), founders: (n: number) => ((population = n), sampleAt(0)) };
}

describe('how many died, and of what', () => {
  it('lists every cause with its number, so nothing has to be called most', () => {
    expect(deathsText({ hunger: 1 } as never)).toBe('0 died');
    expect(deathsText({ old_age: 13, starvation: 12, combat: 3 })).toBe('28 died (13 of old age, 12 of hunger, 3 in fights)');
    expect(deathsText({ starvation: 5 })).toBe('5 died of hunger');
    expect(deathsText({ smitten: 3 })).toBe('3 killed by you');
    expect(deathsText({ smitten: 2, removed: 1, disease: 1 })).toBe('4 died (2 killed by you, 1 of disease, 1 removed by you)');
  });
});

describe('daily entries', () => {
  it('add up when creatures arrive', () => {
    const w = fake();
    w.founders(150);
    w.sampleAt(300, { births: 100, added: 200, deaths: { old_age: 1 } });
    w.sampleAt(600, { births: 103, deaths: { starvation: 2 } });
    expect(w.said(/^The first day/)).toEqual(['The first day: 203 born, 200 added, 3 died (2 of hunger, 1 of old age). Population from 150 to 550 (+400).']);
  });

  it('say when the world is full, which is why few are born', () => {
    const w = fake();
    w.sim.config.maxAgents = 100;
    w.founders(90);
    w.sampleAt(600, { births: 12, deaths: { old_age: 2 } });
    w.sampleAt(1200, { births: 3, deaths: { old_age: 3 } });
    w.sampleAt(1800, { births: 1, deaths: { old_age: 4 } });
    expect(w.said(/^The /)).toEqual([
      'The first day: 12 born, 2 died of old age. Population from 90 to 100 (+10): that is the limit.',
      'The past day: 3 born, 3 died of old age. Population still 100: that is the limit.',
      'The past day: 1 born, 4 died of old age. Population from 100 to 97 (-3).',
    ]);
  });

  it('cover several days after two weeks, unless much changes, and still add up', () => {
    const w = fake();
    w.founders(100);
    for (let d = 1; d <= 14; d++) w.sampleAt(600 * d, { births: 2, deaths: { old_age: 2 } });
    expect(w.said(/^The (?:first|past) day/)).toHaveLength(14);
    w.log.length = 0;
    for (let d = 15; d <= 19; d++) for (const half of [300, 0]) w.sampleAt(600 * d - half, { births: 2, deaths: { old_age: 1 } });
    expect(w.said(/^The past/)).toEqual(['The past 5 days: 20 born, 10 died of old age. Population from 100 to 110 (+10).']);
    w.sampleAt(600 * 20, { births: 1 });
    w.sampleAt(600 * 21, { deaths: { disease: 30 } });
    expect(w.said(/^The past/)[1]).toBe('The past 2 days: 1 born, 30 died of disease. Population from 110 to 81 (-29).');
  });
});

describe('a steady rise after two weeks', () => {
  it('is not told anew every day', () => {
    const w = fake();
    w.founders(100);
    for (let d = 1; d <= 14; d++) w.sampleAt(600 * d, { births: 2, deaths: { old_age: 2 } });
    w.log.length = 0;
    for (let d = 15; d <= 20; d++) w.sampleAt(600 * d, { births: 15 });
    expect(w.said(/^The past/)).toEqual([
      'The past 2 days: 30 born, 0 died. Population from 100 to 130 (+30).',
      'The past 3 days: 45 born, 0 died. Population from 130 to 175 (+45).',
    ]);
  });
});

describe('milestones and falls', () => {
  it('a size reached and a doubling in one go are one entry, and added creatures are not called growth', () => {
    const w = fake();
    w.founders(240);
    w.sampleAt(300, { births: 260 });
    expect(w.said(/^Population/)).toEqual(['Population reached 500 for the first time: it has doubled since the start, from 240 to 500 creatures.']);
    const x = fake();
    x.founders(60);
    x.sampleAt(300, { births: 1, added: 80 });
    expect(x.said(/^Population/)).toEqual(['Population reached 100 for the first time: it has doubled since the start, from 60 to 141 creatures (80 of them added, not born here).']);
    x.sampleAt(600, { births: 4 });
    expect(x.said(/^Population/)).toHaveLength(1); // each once
    // a size next to that of the start is none
    const y = fake();
    y.founders(220);
    y.sampleAt(300, { births: 60 });
    expect(y.said(/^Population/)).toEqual([]);
  });

  it('a halving is called a halving, a larger fall by its percentage', () => {
    const w = fake();
    w.founders(593);
    w.sampleAt(1200, { deaths: { starvation: 299 } });
    expect(w.said(/^Population/)).toEqual(['Population has halved: from 593 to 294 creatures.']);
    w.sampleAt(1230, { deaths: { starvation: 200 } });
    expect(w.said(/^Population/)).toHaveLength(1); // not again within a day
    w.sampleAt(2400, { deaths: { starvation: 67 } });
    expect(w.said(/^Population/)[1]).toBe('Population has fallen by 91%: from 294 to 27 creatures.');
  });

  it('a crash and a halving within a day are one entry with the counts', () => {
    const sim = Simulation.create({ scenario: { ...getScenario('eden'), scheduled: [] }, seed: 8, config: { reproductionRate: 0, disasterRate: 0 } });
    sim.run(61);
    const cull = (n: number, cause: DeathCause) => sim.state.agents.filter((a) => a.alive).slice(0, n).forEach((a) => sim.killAgent(a, cause));
    const all = sim.population;
    cull(Math.ceil(all * 0.45), 'smitten');
    sim.run(30);
    cull(Math.ceil(all * 0.2), 'removed');
    sim.run(30 * 15);
    const falls = sim.state.events.map((e) => e.message).filter((m) => /^Population (crashed|has halved|has fallen)/.test(m));
    expect(falls).toHaveLength(1);
    expect(falls[0]).toMatch(new RegExp(`^Population crashed from ${all} to \\d+ \\(down 4[5-6]%\\): ${Math.ceil(all * 0.45)} killed by you\\.$`));
  });
});

describe('firsts and lasts', () => {
  const world = () => {
    const sim = Simulation.create({ scenario: { ...getScenario('eden'), scheduled: [] }, seed: 8, config: { reproductionRate: 0, disasterRate: 0 } });
    sim.run(61);
    return sim;
  };

  it.each([
    ['disease', 'First death from disease', 'died of an infection'],
    ['starvation', 'First death from hunger', 'starved'],
    ['combat', 'First blood', 'died of wounds from a fight'],
  ] as const)('the first death from %s is told at its moment, with its place, and only the first', (cause, head, how) => {
    const sim = world();
    const [, a, b, c] = sim.state.agents; // (the first one founded the tribe)
    const { name } = sim.getTribe(a.tribeId)!;
    /** At the end of its strength: it dies in the next tick. */
    const fell = (x: Agent) => Object.assign(x, { health: -5, ...(cause === 'disease' ? { infection: 5 } : cause === 'combat' ? { lastAttackerId: c.id } : {}) });
    fell(a);
    sim.run(5);
    expect(a.deathCause).toBe(cause);
    const said = sim.state.events.filter((e) => e.message.startsWith(head));
    expect(said).toHaveLength(1);
    expect(said[0].message).toMatch(new RegExp(`^${head}: ${a.name} of the ${name} ${how} in the [a-z-]+\\.$`));
    expect(said[0]).toMatchObject({ tick: a.deathTick, x: a.x, y: a.y, agentId: a.id, tribeId: a.tribeId });
    const again = Simulation.fromState(deserializeState(serializeSim(sim)));
    for (const s of [sim, again]) {
      fell(s.getAgent(b.id)!);
      s.run(30);
      expect(s.getAgent(b.id)).toBeUndefined();
      expect(s.state.events.filter((e) => /^First (death|blood)/.test(e.message))).toHaveLength(1);
    }
  });

  it('a killing is told once, as "First blood" with who did it', () => {
    const sim = world();
    const [a] = sim.state.agents;
    const b = sim.state.agents.find((o) => o.tribeId !== a.tribeId)!;
    attack(sim, a, Object.assign(b, { health: 0.01, x: a.x + 1, y: a.y }));
    sim.run(30);
    expect(b.alive).toBe(false);
    expect(sim.state.events.map((e) => e.message).filter((m) => m.includes(b.name))).toEqual([expect.stringMatching(`^First blood: ${a.name} of the .+ killed ${b.name}, founder of the .+\\.$`)]);
  });

  it('extinction names the last creature and what it died of, once', () => {
    const sim = world();
    const [last, ...rest] = [...sim.state.agents];
    for (const a of rest) sim.killAgent(a, 'removed');
    sim.run(2);
    sim.killAgent(last, 'starvation');
    sim.run(30);
    const said = sim.state.events.map((e) => e.message);
    expect(said).toContain(`Extinction: ${last.name}, the last creature, died of hunger. Add new creatures to start again.`);
    expect(said.some((m) => m.startsWith('First death from hunger'))).toBe(false); // the same death
  });

  it('a fall is never called 100% while somebody lives, and the numbers of a crash add up', () => {
    expect([fallText(200, 100), fallText(593, 27), fallText(869, 1), fallText(100, 1), fallText(5, 0)]).toEqual(['50%', '95%', 'over 99%', '99%', '100%']);
    const sim = Simulation.create({ scenario: { ...getScenario('eden'), scheduled: [] }, seed: 8, config: { disasterRate: 0 } });
    sim.run(61);
    const from = sim.population;
    sim.state.agents.filter((a) => a.alive).slice(0, Math.ceil(from * 0.7)).forEach((a) => sim.killAgent(a, 'smitten'));
    sim.run(30);
    const crash = sim.state.events.map((e) => e.message).find((m) => m.startsWith('Population crashed'))!;
    const [, a, b, killed, born] = /^Population crashed from (\d+) to (\d+) \(down \d+%\): (\d+) killed by you(?:; (\d+) (?:was|were) born)?\.$/.exec(crash)!.map(Number);
    expect(b).toBe(a - killed + (born || 0));
  });
});

describe('evolution in the log', () => {
  /** One day per value: the average speed gene on that day. */
  const run = (speeds: number[], births = 0) => {
    const w = fake();
    w.founders(400);
    speeds.forEach((speed, i) => w.sampleAt(600 * (i + 1), { speed, births, deaths: { old_age: births } }));
    return w.log.filter((e) => e.category === 'evolution').map((e) => e.message);
  };

  it('is told once per step, in the words of the headline', () => {
    expect(CHRONICLE.geneStep).toBe(0.08);
    expect(run([0.52, 0.57, 0.59, 0.6, 0.59, 0.64, 0.67, 0.67])).toEqual(['Evolution since day 1: creatures are 11% faster.', 'Evolution since day 1: creatures are 21% faster.']);
    // another step counts from what was told last: 14 points one day and 17 the next are the same news
    expect(run([0.64, 0.67, 0.71, 0.72])).toEqual(['Evolution since day 1: creatures are 18% faster.', expect.stringMatching(/^Evolution since day 1: creatures are 2\d% faster\.$/)]);
    // back to the start is no news; the other way is
    expect(run([0.6, 0.5, 0.41])).toEqual(['Evolution since day 1: creatures are 13% faster.', 'Evolution since day 1: creatures are 11% slower.']);
  });

  it('is not told while luck explains it', () => {
    // the same change with everybody replaced several times over: without a family tree the numbers of births count
    expect(run([0.52, 0.57, 0.59, 0.6], 4000)).toEqual([]);
  });

  it('starts anew after a large addition, and says so', () => {
    const w = fake();
    w.founders(200);
    w.sampleAt(600, { speed: 0.6 });
    w.sampleAt(1200, { speed: 0.9, added: 300 });
    w.sampleAt(1800, { speed: 0.9 });
    w.sampleAt(2400, { speed: 0.81 });
    expect(w.said(/^Evolution/)).toEqual(['Evolution since day 1: creatures are 13% faster.', 'Evolution since day 3, when 300 creatures were added: creatures are 8% slower.']);
  });
});

describe('the parents of the first child', () => {
  it('are still named', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 42 });
    sim.run(31);
    const first = sim.state.events.find((e) => e.message.startsWith('First birth: '))!;
    expect(first.message).toMatch(/^First birth: \S+ is born to \S+ and \S+, the first child in this world\.$/);
    expect(first.agentId).not.toBe(NONE);
  });

  it('it is the first one born, also when it died before it was told', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 42, config: { reproductionRate: 0 } });
    sim.run(5); // births are told with the next sample: hold the first one back until the one at the start is taken
    sim.state.config.reproductionRate = 1;
    const born = () => sim.state.lineage.filter((l) => l.parents[0] !== NONE);
    for (let i = 0; i < 20 && !born().length; i++) sim.step();
    const [child] = born();
    const first = () => sim.state.events.find((e) => e.message.startsWith('First birth: '));
    expect(first()).toBeUndefined();
    const at = { x: Math.round(sim.getAgent(child.id)!.x), y: Math.round(sim.getAgent(child.id)!.y) }; // as its record keeps it
    sim.killAgent(sim.getAgent(child.id)!, 'starvation');
    sim.run(31 - sim.tick);
    expect(first()!.message).toContain(`First birth: ${child.name} is born to `);
    expect(first()).toMatchObject({ agentId: child.id, ...at });
  });
});
