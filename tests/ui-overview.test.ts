/**
 * Overview tab, headless: describeNow() and tribeSummaries() read only real simulation state, write plain
 * sentences (no dashes, sentence case, full stops) and say what the state says.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { SCENARIOS } from '../src/sim/presets';
import { clockOfTick, dayOfTick, describeNow, tribePairs, tribeSummaries } from '../src/ui/analytics';

const scenario = (id: string) => {
  const s = SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`no scenario ${id}`);
  return s;
};

const living = (sim: Simulation) => sim.state.agents.filter((a) => a.alive).length;

function checkSentences(lines: string[]): void {
  expect(lines.length).toBeGreaterThanOrEqual(1);
  expect(lines.length).toBeLessThanOrEqual(6);
  for (const l of lines) {
    expect(l, l).not.toMatch(/[\u2012-\u2015]/); // no figure, en or em dashes
    expect(l, l).toMatch(/^[A-Z0-9]/);
    expect(l, l).toMatch(/[.!?]$/);
    expect(l, l).not.toMatch(/undefined|NaN|Infinity|\[object/);
  }
}

describe('describeNow', () => {
  it('Garden of Eden after a day and a half: population, its change, food and peace', () => {
    const sim = Simulation.create({ scenario: scenario('eden'), seed: 5 });
    sim.run(Math.round(sim.config.dayLength * 1.5));
    const lines = describeNow(sim);
    checkSentences(lines);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    const pop = living(sim);
    expect(lines[0]).toContain(pop.toLocaleString('en-US'));
    expect(lines[0]).toMatch(/creatures?/); // the UI says creatures, not agents (README, Wording)
    // the change over the last day matches the samples
    const trend = lines.find((l) => l.startsWith('The population'));
    expect(trend, lines.join(' | ')).toBeTruthy();
    expect(trend).toContain('over the last day');
    const samples = sim.state.stats.samples;
    let ref = samples[0];
    for (let i = samples.length - 1; i >= 0; i--) {
      if (samples[i].tick <= sim.tick - sim.config.dayLength) {
        ref = samples[i];
        break;
      }
    }
    const delta = pop - ref.population;
    if (/grew by/.test(trend!)) expect(trend).toContain(`grew by ${delta.toLocaleString('en-US')}`);
    if (/fell by/.test(trend!)) expect(trend).toContain(`fell by ${(-delta).toLocaleString('en-US')}`);
    expect(lines.some((l) => /^Food stands at \d+% of what the land can hold/.test(l))).toBe(true);
  });

  it('Two Civilizations: the old rivals are named as being at war, and the tribes list says so', () => {
    const sim = Simulation.create({ scenario: scenario('two-civs'), seed: 42 });
    sim.run(200);
    const lines = describeNow(sim);
    checkSentences(lines);
    const ids = new Set(sim.state.tribes.filter((t) => t.extinctTick === -1).map((t) => t.id));
    const { wars } = tribePairs(sim, ids);
    const war = lines.find((l) => /at war/.test(l));
    if (wars.length) {
      expect(war, lines.join(' | ')).toBeTruthy();
      const [a, b] = wars[0];
      expect(war).toContain(sim.getTribe(a)!.name);
      expect(war).toContain(sim.getTribe(b)!.name);
      const rows = tribeSummaries(sim);
      const ra = rows.find((r) => r.id === a)!;
      expect(ra.relations).toContain(`At war with ${sim.getTribe(b)!.name}`);
    } else {
      expect(war ?? '').toMatch(/^No tribes are at war|^$/);
    }
    const rows = tribeSummaries(sim);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    let total = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (i > 0) expect(r.members).toBeLessThanOrEqual(rows[i - 1].members);
      expect(Number.isFinite(r.x) && Number.isFinite(r.y)).toBe(true);
      expect(r.relations).toMatch(/^[A-Z]/);
      expect(r.relations).not.toMatch(/[\u2012-\u2015]/);
      total += r.members;
    }
    expect(total).toBeLessThanOrEqual(living(sim));
  });

  it('reports an epidemic and a map-wide drought with the days left', () => {
    const sim = Simulation.create({ scenario: scenario('eden'), seed: 9 });
    sim.run(60);
    sim.enqueue({ kind: 'disaster', disaster: 'plague', x: 520, y: 420, radius: 200, intensity: 1, duration: 1200 });
    sim.enqueue({ kind: 'disaster', disaster: 'drought', x: 800, y: 500, radius: 0, intensity: 0.7, duration: 1800 });
    sim.run(40);
    const lines = describeNow(sim);
    checkSentences(lines);
    const infected = sim.state.agents.filter((a) => a.alive && a.infection > 0).length;
    expect(infected).toBeGreaterThan(0);
    const sick = lines.find((l) => /infected|sick/.test(l));
    expect(sick, lines.join(' | ')).toBeTruthy();
    expect(sick).toContain(infected.toLocaleString('en-US'));
    const drought = lines.find((l) => /drought/.test(l));
    expect(drought, lines.join(' | ')).toBeTruthy();
    expect(drought).toContain('across the whole map');
    expect(drought).toMatch(/drought across the whole map \((\d+ days left|about a day left|less than a day left)\)/);
  });

  it('says when the population is held at the cap', () => {
    const sim = Simulation.create({ scenario: scenario('eden'), seed: 4, config: { maxAgents: 100 } });
    sim.run(30);
    expect(living(sim)).toBe(100);
    const lines = describeNow(sim);
    checkSentences(lines);
    expect(lines.some((l) => l.includes('reached the limit of 100 set for this world'))).toBe(true);
  });

  it('an empty world says so, who was last, and how to go on', () => {
    const sim = Simulation.create({ scenario: scenario('eden'), seed: 3 });
    const founders = living(sim);
    sim.enqueue({ kind: 'remove', x: 800, y: 500, radius: 5000 });
    sim.run(2);
    expect(living(sim)).toBe(0);
    let lines = describeNow(sim);
    checkSentences(lines);
    expect(lines.slice(0, 3)).toEqual(['No creatures are alive.', `The last ${founders} were removed by you on day 1.`, 'Add creatures to start again, or go back in time.']);

    const one = Simulation.create({ scenario: scenario('eden'), seed: 3 });
    one.run(40);
    const [last, ...rest] = [...one.state.agents];
    for (const a of rest) one.killAgent(a, 'removed');
    one.run(2);
    expect(describeNow(one)[0]).toMatch(/^Only one creature is alive(, the last of its tribe)?\.$/);
    one.killAgent(last, 'starvation');
    one.run(40);
    lines = describeNow(one);
    checkSentences(lines);
    expect(lines[1]).toBe(`The last one, ${last.name}, died of hunger on day 1.`);
    expect(lines.some((l) => /Extinction/.test(l))).toBe(false); // said already
    // a day later nothing has happened: no line about births and deaths
    one.run(one.config.dayLength * 1.2);
    expect(describeNow(one).some((l) => l.startsWith('The population'))).toBe(false);
  });

  it('creatures that were added are not called births', () => {
    const sim = Simulation.create({ scenario: scenario('eden'), seed: 9 });
    const founders = living(sim);
    sim.run(100);
    sim.enqueue({ kind: 'spawn', x: sim.state.agents[0].x, y: sim.state.agents[0].y, count: 200, radius: 200, tribe: 'none' });
    sim.run(110);
    const { births } = sim.state.stats.totals;
    const trend = describeNow(sim).find((l) => l.startsWith('The population'));
    expect(trend).toBe(`The population has grown by ${living(sim) - founders} since the start (${births} births, 200 added, 0 deaths).`);
    expect(living(sim) - founders).toBe(births + 200);
  });

  it('counts several disasters of one kind instead of repeating it', () => {
    const sim = Simulation.create({ scenario: scenario('eden'), seed: 9 });
    sim.run(40);
    for (const [x, duration] of [[500, 620], [1000, 640]]) sim.enqueue({ kind: 'disaster', disaster: 'bloom', x, y: 500, radius: 150, intensity: 1, duration });
    sim.run(2);
    expect(describeNow(sim)).toContain('2 periods of abundance (about a day left) are under way.');
    sim.enqueue({ kind: 'disaster', disaster: 'bloom', x: 800, y: 500, radius: 150, intensity: 1, duration: 3000 });
    sim.run(2);
    expect(describeNow(sim)).toContain('3 periods of abundance (the longest: 5 days left) are under way.');
  });

  it('food above what the land can hold is said to rot away, not to stand at 104%', () => {
    const sim = Simulation.create({ scenario: scenario('eden'), seed: 9 });
    sim.run(40);
    const { food } = sim.state.world;
    for (let i = 0; i < food.length; i++) food[i] *= 2;
    const lines = describeNow(sim);
    checkSentences(lines);
    expect(lines.find((l) => /food/i.test(l))).toMatch(/^There is more food on the map than the land can hold, and the surplus is rotting away\. What grows back/);
    expect(lines.join(' ')).not.toMatch(/\d{3}%/);
  });

  it('an epidemic past its peak is fading, and its cases are counted', () => {
    const sim = Simulation.create({ scenario: scenario('eden'), seed: 9 });
    sim.run(40);
    sim.state.agents.slice(0, 12).forEach((a) => (a.infection = 0.5));
    const epidemic = (over: object) => {
      sim.state.epidemic = { active: true, fresh: false, pandemic: false, peak: 88, deaths: 20, ...over };
      return describeNow(sim).find((l) => /epidemic/.test(l));
    };
    expect(epidemic({})).toBe('An epidemic is fading: 12 infected now, down from 88 at its peak, 20 dead so far.'); // a save from before cases were counted
    expect(epidemic({ cases: 140, recovered: 108 })).toBe('An epidemic is fading: 12 infected now, down from 88 at its peak; 140 have caught it so far and 20 of them died.');
    expect(epidemic({ peak: 12, deaths: 0, cases: 12 })).toBe('An epidemic is spreading: 12 infected now.');
  });

  it('works on a fresh world before any samples exist', () => {
    for (const sc of SCENARIOS) {
      const sim = Simulation.create({ scenario: sc, seed: 1 });
      const lines = describeNow(sim);
      checkSentences(lines);
      expect(lines.some((l) => l.startsWith('The population')), sc.id).toBe(false);
    }
  });
});

describe('clockOfTick', () => {
  it('uses the same day as dayOfTick and a 24 hour time', () => {
    const sim = Simulation.create({ scenario: SCENARIOS[0], seed: 2 });
    for (const t of [0, 1, 150, 599, 600, 1234, 9999]) {
      const s = clockOfTick(sim, t);
      expect(s).toMatch(/^Day \d+, \d\d:\d0$/);
      expect(s.startsWith(`Day ${dayOfTick(sim, t)},`)).toBe(true);
    }
  });
});
