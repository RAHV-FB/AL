/**
 * The numbers the interface gives for births and deaths, checked against a count from outside (tests/ledger.ts): the
 * rows behind the charts and the CSV, the totals, and what the page of a tribe says about its last day.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { NONE, type DeathCause } from '../src/sim/types';
import { CAUSE_WORDS } from '../src/sim/words';
import { describeNow } from '../src/ui/analytics';
import { lineText } from '../src/ui/namelinks';
import { samplesNow } from '../src/ui/samples';
import { tribeFacts } from '../src/ui/tribefacts';
import { CROWDED, kill, living } from './crowded-world';
import { byCause, Ledger, population } from './ledger';

const total = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0);

describe('a warlike world, watched from outside', () => {
  let sim: Simulation;
  let seen: Ledger;

  /** What the rows of the statistics say in all. */
  const rows = () => {
    const all = samplesNow(sim);
    const causes: Partial<Record<DeathCause, number>> = {};
    for (const s of all) for (const [c, n] of Object.entries(s.deathsByCause)) if (n) causes[c as DeathCause] = (causes[c as DeathCause] ?? 0) + n;
    return { births: total(all.map((s) => s.births)), added: total(all.map((s) => s.added ?? 0)), deaths: total(all.map((s) => s.deaths)), causes };
  };
  const counted = () => ({ births: seen.born.length, added: seen.added.length, deaths: seen.died.length, causes: byCause(seen.died) });

  beforeAll(() => {
    sim = Simulation.create({ scenario: CROWDED, seed: 4 });
    seen = new Ledger(sim);
    seen.to(31); // a row was taken in the tick before
  }, 120_000);

  it('what is done while time stands still is in the rows at once, right after a row was taken and between two', () => {
    const { x, y } = sim.state.agents[0];
    for (const tick of [31, 45, 60, 61]) {
      seen.to(tick);
      const before = seen.died.length;
      seen.act({ kind: 'remove', x, y, radius: 30 });
      seen.act({ kind: 'killAgent', id: sim.state.agents[0].id });
      seen.act({ kind: 'spawn', x, y, count: 5, radius: 30 });
      expect(seen.died.length, `tick ${tick}`).toBeGreaterThan(before);
      expect(rows(), `tick ${tick}`).toEqual(counted());
      expect(samplesNow(sim).at(-1)!.population).toBe(population(sim));
    }
  });

  it('every birth and every death of any cause is counted once, those in fights too', () => {
    const [raiders, growers] = sim.state.tribes;
    const fight = (n: number) => seen.do(() => living(sim, growers).slice(0, n).forEach((v, i) => kill(sim, living(sim, raiders)[i], v)));
    fight(1);
    seen.to(690);
    fight(4);
    seen.to(700);
    expect(byCause(seen.died).combat, 'nobody fell in a fight, so this proves nothing').toBeGreaterThan(3);
    expect(rows()).toEqual(counted());
    const { births, deaths } = sim.state.stats.totals;
    expect({ births, deaths }).toEqual({ births: seen.born.length, deaths: seen.died.length });
  });

  it('the Overview says who lives with a tribe and who alone, and what the last day brought', () => {
    const all = sim.state.agents.filter((a) => a.alive).map((a) => a.tribeId);
    const alone = all.filter((id) => id === NONE).length;
    const [who, change] = describeNow(sim);
    expect(alone).toBeGreaterThan(1);
    expect(who).toBe(`${all.length} creatures: ${all.length - alone} in ${new Set(all).size - 1} tribes and ${alone} on their own.`);
    const from = Math.floor((sim.tick - sim.config.dayLength) / 30) * 30; // the latest row that is a day old
    const n = (list: readonly { tick: number }[]): number => list.filter((e) => e.tick > from).length;
    const m = /\((\d+) births?, (?:(\d+) added, )?(\d+) deaths?\)/.exec(change)!;
    expect([m[1], m[2] ?? 0, m[3]].map(Number), change).toEqual([n(seen.born), n(seen.added), n(seen.died)]);
  });

  it('the page of a tribe says who died in the last day, and only that', () => {
    let told = 0;
    for (const t of sim.state.tribes.filter((x) => x.extinctTick === -1)) {
      const of = seen.died.filter((d) => d.tribe === t.id);
      const late = byCause(of.filter((d) => d.tick > sim.tick - sim.config.dayLength));
      const text = tribeFacts(sim, t.id)!.deaths.map(lineText).join(' ');
      const m = /In the last day ([^.]*)\./.exec(text);
      const n = total(Object.values(late));
      if (!n) {
        if (of.length) expect(text, t.name).toContain('Nobody died in the last day.');
        continue;
      }
      if (n === of.length) continue; // all of them, which the sentence before says already
      expect(total((m![1].match(/\d+/g) ?? []).map(Number)), `${t.name}: ${text}`).toBe(n);
      for (const [c, k] of Object.entries(late)) {
        const { one, many } = CAUSE_WORDS[c as DeathCause];
        expect(m![1], t.name).toContain(k === 1 ? `1 ${one}` : `${k} ${many.endsWith('by you') ? 'were' : 'died'} ${many}`);
      }
      told++;
    }
    expect(told, 'no tribe with deaths both in the last day and before').toBeGreaterThan(0);
  });
});
