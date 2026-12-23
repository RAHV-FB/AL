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
import { clockOfDayPos, dayOfTick, dayPosOfTick, dayTickLabel, dayTicks, describeNow, lastDayFlows, overLastDay, rollingRate } from '../src/ui/analytics';
import { samplesNow } from '../src/ui/samples';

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
    const rate = rollingRate([sample(0, 5), sample(30, 32), sample(60, 0)], (s) => s.births, 300, 600);
    expect(rate[1]).toBeCloseTo(74, 5);
    expect(rate[2]).toBeCloseTo(74, 5);
    // a steady flow reads the same once the window is full
    const steady = Array.from({ length: 40 }, (_, i) => sample(i * 30, 1));
    const r = rollingRate(steady, (s) => s.births, 300, 600);
    expect(r[39]).toBeCloseTo(20, 5); // 1 birth per 30 ticks = 20 a day
    expect(rollingRate([], (s) => s.births, 300, 600).length).toBe(0);
  });

  it('labels the x axis with clock days and hours, and hovers like the event log', () => {
    // the ends of the axis are labeled, too (they were not: most charts showed a single label, "Day 51")
    expect(dayTicks(1.3, 1.9, 4)).toEqual([1.3, 1.5, 1.625, 1.75, 1.875]);
    expect(dayTicks(1.3, 1.9, 3)).toEqual([1.3, 1.5, 1.75]);
    expect(dayTicks(1.3, 12.2, 4)).toEqual([1.3, 6, 12.2]);
    expect(dayTicks(1.3, 40, 4)).toEqual([1.3, 11, 21, 31, 40]);
    expect(dayTicks(2, 2, 4)).toEqual([2]); // a single point
    expect(dayTickLabel(1.3, true)).toBe('Day 1');
    expect(dayTickLabel(63.31, true)).toBe('Day 63');
    expect(dayTickLabel(6)).toBe('Day 6');
    expect(dayTickLabel(1.5)).toBe('12:00');
    expect(dayTickLabel(1.75)).toBe('18:00');
    const sim = Simulation.create({ scenario: SCENARIOS[0], seed: 2 });
    expect(clockOfDayPos(dayPosOfTick(sim, 0))).toBe('Day 1, 07:10');
    expect(clockOfDayPos(dayPosOfTick(sim, 3 * 600))).toBe('Day 4, 07:10');
    expect(clockOfDayPos(10.9999)).toBe('Day 10, 23:50'); // truncated, never rounded into the next day
  });

  it('names the first and the last day and at least three moments, at every length of a run', () => {
    const x0 = 1 + 7.2 / 24;
    for (let days = 0.2; days < 400; days *= 1.013) {
      for (const from of [x0, x0 + days]) {
        const x1 = from + days;
        for (const target of [3, 5, 12]) {
          const t = dayTicks(from, x1, target);
          const labels = t.map((v) => dayTickLabel(v, v === from || v === x1));
          const what = `${from.toFixed(2)} to ${x1.toFixed(2)}: ${labels.join(', ')}`;
          expect(t.length, what).toBeGreaterThanOrEqual(3);
          expect(t.length, what).toBeLessThanOrEqual(2 * target + 2);
          expect(labels[0], what).toBe(`Day ${Math.floor(from)}`);
          expect(labels, what).toContain(`Day ${Math.floor(x1)}`);
          for (let i = 1; i < t.length; i++) expect(t[i], what).toBeGreaterThan(t[i - 1]);
        }
      }
    }
  });

  it('writes no label twice on one axis, and full hours as full hours', () => {
    const read = (from: number, x1: number, target: number) => dayTicks(from, x1, target).map((v) => dayTickLabel(v, v === from || v === x1));
    // it read "Day 1, Day 2, 12:00, Day 3, Day 3" at noon of day 3, and "12:00" on day 2 and on day 3 after it
    expect(read(1.3, 3.5, 5)).toEqual(['Day 1', 'Day 2', '12:00', 'Day 3']);
    expect(read(1.3, 3.6, 4)).toEqual(['Day 1', 'Day 2', 'Day 3']);
    expect(read(1.3, 2.8, 5)).toEqual(['Day 1', 'Day 2', '06:00', '12:00', '18:00']);
    expect(read(1.3, 1.5, 4)).toEqual(['Day 1', '08:00', '09:00', '10:00', '11:00']);
    for (const from of [1 + 7.2 / 24, 1.5, 5, 5.4, 12.75, 12.99]) {
      for (let tick = 5; tick < 5400; tick += 5) {
        for (const target of [2, 3, 5, 8, 12]) {
          const labels = read(from, from + tick / 600, target);
          const what = `${from.toFixed(2)} to ${(from + tick / 600).toFixed(3)}: ${labels.join(', ')}`;
          if (new Set(labels).size !== labels.length || labels.some((l) => /:[1-5]/.test(l))) expect.fail(what);
        }
      }
    }
  });
});

describe('the charts and files hold this very moment', () => {
  it('between two samples, after an edit while paused, and without touching the world', () => {
    const sim = Simulation.create({ scenario: scenario('two-civs'), seed: 7 });
    const twin = Simulation.create({ scenario: scenario('two-civs'), seed: 7 });
    const t = sim.state.tribes[0];
    for (const n of [0, 1, 29, 1, 13, 600, 4]) {
      sim.run(n);
      twin.run(n);
      if (n === 13) for (const s of [sim, twin]) s.enqueue({ kind: 'remove', x: t.homeX, y: t.homeY, radius: 40 }); // while paused
      const kept = JSON.stringify(sim.state.stats);
      const rows = samplesNow(sim);
      const last = rows[rows.length - 1];
      expect(JSON.stringify(sim.state.stats)).toBe(kept);
      expect([last.tick, last.population]).toEqual([sim.tick, living(sim)]);
      const sum = (get: (s: StatsSample) => number) => rows.reduce((a, s) => a + get(s), 0);
      expect(sum((s) => s.births)).toBe(sim.state.stats.totals.births);
      expect(sum((s) => s.deaths)).toBe(sim.state.stats.totals.deaths);
      // the books balance from row to row
      for (let i = 1; i < rows.length; i++) expect(rows[i].population).toBe(rows[i - 1].population + rows[i].births + (rows[i].added ?? 0) - rows[i].deaths);
      // the charts count the last day like Key numbers and the first sentence
      const f = lastDayFlows(sim);
      if (f) {
        expect(overLastDay(sim, rows, (s) => s.births)[rows.length - 1]).toBeCloseTo(f.births, 9);
        expect(overLastDay(sim, rows, (s) => s.deaths)[rows.length - 1]).toBeCloseTo(f.deaths, 9);
      }
    }
    // looking changed nothing: the world that was never looked at is the same
    expect(sim.hash()).toBe(twin.hash());
  });
});
