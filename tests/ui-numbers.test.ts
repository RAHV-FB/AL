/**
 * Numbers that must agree across panels, and one day numbering everywhere (focus-group issues #4 and #12):
 * scenario texts name the clock's day of their events, the Overview's "Now" and Key numbers count births and
 * deaths over the same window, the founding population is not a birth, a plague with nobody sick is not
 * "under way", and the chart helpers label days like the clock.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { SCENARIOS } from '../src/sim/presets';
import type { StatsSample } from '../src/sim/types';
import { clockOfDayPos, dayOfTick, dayPosOfTick, dayTickLabel, dayTicks, describeNow, lastDayFlows, rollingRate } from '../src/ui/analytics';

const scenario = (id: string) => {
  const s = SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`no scenario ${id}`);
  return s;
};
const living = (sim: Simulation) => sim.state.agents.filter((a) => a.alive).length;

describe('one day numbering (Day 1 is the first day, as on the clock)', () => {
  it('scheduled notes and scenario descriptions name the day the event is logged on', () => {
    for (const sc of SCENARIOS) {
      const sim = Simulation.create({ scenario: sc, seed: 1 });
      const days = new Set<number>();
      for (const e of sc.scheduled ?? []) {
        const day = dayOfTick(sim, e.tick);
        days.add(day);
        const m = /^Day (\d+)\b/.exec(e.note ?? '');
        if (m) expect(Number(m[1]), `${sc.id}: "${e.note}" fires on Day ${day}`).toBe(day);
      }
      // "a drought on day 4": every day the description names is the day of one of its events
      for (const m of sc.description.matchAll(/\bday (\d+)\b/gi)) expect(days.has(Number(m[1])), `${sc.id}: "${m[0]}" in the description`).toBe(true);
    }
  });

  it('the latest event in "Now" carries its day once', () => {
    const sim = Simulation.create({ scenario: scenario('fittest'), seed: 42 });
    sim.run(3 * 600 + 20); // just past the scripted dry season, logged on Day 4
    const lines = describeNow(sim);
    for (const l of lines) expect(l, l).not.toMatch(/^Day \d+: Day \d+/);
    const ev = lines.find((l) => /dry season/.test(l));
    if (ev) expect(ev).toMatch(/^Day 4: a dry season/);
  });
});

describe('births and deaths agree between "Now" and Key numbers', () => {
  it('early in a run: counted since the start, from the founding population', () => {
    const sim = Simulation.create({ scenario: scenario('fittest'), seed: 42 });
    const founders = living(sim);
    sim.run(200);
    const f = lastDayFlows(sim)!;
    expect(f.sinceStart).toBe(true);
    expect(f.fromPopulation).toBe(founders); // the founders are not births
    expect(f.births).toBe(sim.state.stats.totals.births);
    expect(f.deaths).toBe(sim.state.stats.totals.deaths);
    const trend = describeNow(sim).find((l) => l.startsWith('The population'))!;
    expect(trend).toContain(`since the start (${f.births} births`);
    const grown = /grown by (\d+)/.exec(trend);
    if (grown) expect(Number(grown[1])).toBe(living(sim) - founders);
  });

  it('after a day: the same last-day window in both places', () => {
    const sim = Simulation.create({ scenario: scenario('two-civs'), seed: 7 });
    sim.run(Math.round(sim.config.dayLength * 2.3));
    const f = lastDayFlows(sim)!;
    expect(f.sinceStart).toBe(false);
    const trend = describeNow(sim).find((l) => l.startsWith('The population'))!;
    if (f.births || f.deaths) expect(trend).toMatch(new RegExp(`\\(${f.births.toLocaleString('en-US')} births?, ${f.deaths.toLocaleString('en-US')} deaths?\\)`));
    const delta = living(sim) - f.fromPopulation;
    if (delta > 0 && /grew/.test(trend)) expect(trend).toContain(`grew by ${delta}`);
  });

  it('is null before the first sample', () => {
    const sim = Simulation.create({ scenario: scenario('eden'), seed: 1 });
    expect(lastDayFlows(sim)).toBeNull();
  });
});

describe('a plague with nobody sick', () => {
  it('is not an outbreak "under way"; a local plague area is said to stay contagious', () => {
    for (const radius of [0, 200]) {
      const sim = Simulation.create({ scenario: scenario('eden'), seed: 3 });
      sim.run(30);
      sim.enqueue({ kind: 'disaster', disaster: 'plague', x: 800, y: 500, radius, intensity: 0.6, duration: 900 });
      sim.run(2);
      for (const a of sim.state.agents) a.infection = 0;
      expect(sim.state.disasters.some((d) => d.kind === 'plague' && d.active)).toBe(true);
      const lines = describeNow(sim);
      expect(lines.join(' ')).not.toMatch(/plague outbreak[^.]*under way/i);
      if (radius > 0) expect(lines.join(' ')).toMatch(/plague area stays contagious .*nobody is sick now/);
    }
  });
});

describe('chart rates and day axis', () => {
  const sample = (tick: number, births: number): StatsSample => ({ tick, births, deaths: 0 }) as unknown as StatsSample;

  it('does not extrapolate the first births of a run into a spike', () => {
    // 5 births on tick 0 and 32 in the next 30 ticks: 37 in a half-day window is 74 a day, not 370
    const rate = rollingRate([sample(0, 5), sample(30, 32), sample(60, 0)], (s) => s.births, 300, 600, 30);
    expect(rate[1]).toBeCloseTo(74, 5);
    expect(rate[2]).toBeCloseTo(74, 5);
    // a steady flow reads the same once the window is full
    const steady = Array.from({ length: 40 }, (_, i) => sample(i * 30, 1));
    const r = rollingRate(steady, (s) => s.births, 300, 600, 30);
    expect(r[39]).toBeCloseTo(20, 5); // 1 birth per 30 ticks = 20 a day
    expect(rollingRate([], (s) => s.births, 300, 600, 30).length).toBe(0);
  });

  it('labels the x axis with clock days and hours, and hovers like the event log', () => {
    expect(dayTicks(1.3, 1.9, 4)).toEqual([1.5, 1.75]);
    expect(dayTicks(1.3, 12.2, 4)).toEqual([6, 11]);
    expect(dayTicks(1.3, 40, 4)).toEqual([11, 21, 31]);
    expect(dayTicks(2, 2, 4)).toEqual([2]); // a single point
    expect(dayTickLabel(6)).toBe('Day 6');
    expect(dayTickLabel(1.5)).toBe('12:00');
    expect(dayTickLabel(1.75)).toBe('18:00');
    const sim = Simulation.create({ scenario: SCENARIOS[0], seed: 2 });
    expect(clockOfDayPos(dayPosOfTick(sim, 0))).toBe('Day 1, 07:10');
    expect(clockOfDayPos(dayPosOfTick(sim, 3 * 600))).toBe('Day 4, 07:10');
    expect(clockOfDayPos(10.9999)).toBe('Day 10, 23:50'); // truncated, never rounded into the next day
  });
});
