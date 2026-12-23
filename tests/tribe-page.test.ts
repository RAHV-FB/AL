/**
 * The page of a tribe (src/ui/tribefacts.ts): plain sentences, numbers that add up with the tribe's books, a cause
 * for every tribe that is gone, and names that lead somewhere. Reading it changes nothing.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { createAgent } from '../src/sim/lifecycle';
import { foundTribe, joinTribe, leaveTribe, updateSocial } from '../src/sim/social';
import { deathsOf } from '../src/sim/tribeBooks';
import { DEATH_CAUSES, GENE_COUNT, G, NONE, TERRAIN, type Agent } from '../src/sim/types';
import { dayPosOfTick, landShare, shareText, tribeSummaries } from '../src/ui/analytics';
import { lineText, type Line } from '../src/ui/namelinks';
import { endText, flowSeries, sizeSeries, tribeFacts, tribeMarks, type TribeFacts } from '../src/ui/tribefacts';
import { CROWDED, EMPTY, kill, living, splitAndEnd } from './crowded-world';

const sum = (list: ArrayLike<number>): number => Array.from(list).reduce((p, v) => p + v, 0);

const sentences = (f: TribeFacts): string[] => [...f.lead, ...f.size, ...f.deaths, ...f.food, ...[f.differ, f.tiesNote].filter((l) => l.length)].map(lineText).concat(f.ties.map((r) => r.text), f.family.map((r) => r.text));

function checkSentence(s: string): void {
  expect(s, s).toMatch(/^[A-Z0-9]/);
  expect(s, s).toMatch(/\.$/);
  expect(s, s).not.toMatch(/[\u2012-\u2015!]|\s-\s| {2}|\.\.| ,| \.|undefined|NaN|Infinity|\[object|agent/i);
}

/** Every name in the sentences is one the page can open. */
function checkNames(sim: Simulation, line: Line): void {
  for (const p of line) {
    if (p.tribe !== undefined) expect(sim.getTribe(p.tribe)?.name.replace(/^the\s+/i, '')).toBe(p.text);
    if (p.agent !== undefined) expect(sim.lineageById.get(p.agent)?.name).toBe(p.text);
  }
}

/** A quiet world with grown creatures placed by hand. */
function field(): { sim: Simulation; born(n: number, genes?: Record<number, number>): Agent[]; go(ticks: number): void } {
  const sim = Simulation.create({ scenario: EMPTY, seed: 1, config: { worldWidth: 100, worldHeight: 100, disasterRate: 0 } });
  sim.state.world.terrain.fill(TERRAIN.Grass);
  return {
    sim,
    born: (n, genes = {}) =>
      Array.from({ length: n }, () => {
        const a = createAgent(sim, { x: 300, y: 300, genes: Array.from({ length: GENE_COUNT }, (_, i) => genes[i] ?? 0.5) });
        a.age = a.traits.maturityAge + 200;
        sim.addAgent(a);
        return a;
      }),
    go(ticks) {
      for (let i = 0; i < ticks; i++) {
        sim.state.tick++;
        updateSocial(sim);
      }
    },
  };
}
describe('a warlike world', () => {
  let sim: Simulation;
  beforeAll(() => {
    sim = Simulation.create({ scenario: CROWDED, seed: 4 });
    sim.run(900);
    const [raiders, growers, pack] = sim.state.tribes;
    splitAndEnd(sim, growers, pack, raiders);
    sim.run(450); // long enough for a second day in the books
  }, 120_000);

  it('says true, plain sentences about every tribe, living and gone', () => {
    const before = sim.hash();
    expect(sim.state.tribes.some((t) => t.extinctTick !== -1)).toBe(true);
    expect(sim.state.tribes.some((t) => t.parentTribeId !== NONE)).toBe(true);
    for (const t of sim.state.tribes) {
      const f = tribeFacts(sim, t.id)!;
      for (const s of sentences(f)) checkSentence(s);
      for (const l of [...f.lead, ...f.size, ...f.deaths, ...f.ties.map((r) => r.name), ...f.family.map((r) => r.name), f.people.map((p) => p.who)]) checkNames(sim, l);
      expect(f.gone).toBe(t.extinctTick !== -1);
      const text = f.lead.map(lineText).join(' ');
      const n = living(sim, t).length;
      if (f.gone) {
        expect(text).toMatch(/died out|broke up/);
        expect(f.lead.length, `why ${t.name} ended`).toBe(2);
        expect(f.food).toEqual([]);
      } else {
        expect(text).toContain(n > 1 ? `A tribe of ${n}` : 'The last of a tribe');
        expect(lineText(f.size[0])).toContain(`${n} member`);
        expect(f.food.length).toBeGreaterThan(0);
      }
      expect(f.people[0].what).toBe('Founder');
    }
    expect(tribeFacts(sim, 9999)).toBeNull();
    expect(sim.hash()).toBe(before);
  });

  it('says where members went when a new tribe took them along', () => {
    const child = sim.state.tribes.find((t) => t.parentTribeId !== NONE)!;
    const parent = sim.getTribe(child.parentTribeId)!;
    const line = tribeFacts(sim, parent.id)!.size[0];
    const off = parent.books!.splits.filter((s) => s.tick > sim.tick - 600); // within the last day
    expect(lineText(line)).toMatch(/^\d+ members?, (\d+ fewer than a day ago:|(\d+ more than|as many as) a day ago, although) \d+ left with (a|\d+) new tribes?, the /);
    expect(lineText(line)).toContain(` ${sum(off.map((s) => s.n))} left with ${off.length === 1 ? 'a new tribe' : `${off.length} new tribes`}, `);
    for (const s of off.slice(0, 3)) expect(line).toContainEqual({ text: s.name, tribe: s.id });
    const other = sim.state.tribes.find((t) => t.extinctTick === -1 && !t.books!.splits.length)!;
    expect(lineText(tribeFacts(sim, other.id)!.size[0])).not.toContain('left with');
  });

  it('compares with the right days: its sentences say what its charts show', () => {
    const num = (s: string): number => (s === 'nobody' ? 0 : Number(s.replace(/,/g, '')));
    const day = sim.config.dayLength;
    let changed = 0;
    let unlike = 0;
    for (const t of sim.state.tribes.filter((x) => x.extinctTick === -1)) {
      const size = tribeFacts(sim, t.id)!.size.map(lineText).join(' ');
      const now = living(sim, t).length;
      const m = /^[\d,]+ members?, (?:as many as|([\d,]+) (more|fewer) than) a day ago/.exec(size);
      if (m) {
        const { x, y } = sizeSeries(sim, t);
        let i = x.length - 1;
        while (x[i] > dayPosOfTick(sim, sim.tick - day) + 1e-9) i--;
        expect(now - (m[1] ? num(m[1]) * (m[2] === 'more' ? 1 : -1) : 0), `${t.name} a day ago`).toBe(y[i]);
        if (m[1]) changed++;
      } else expect(t.foundedTick, t.name).toBeGreaterThan(sim.tick - day - 30); // too young for it
      const flow = flowSeries(sim, t);
      const f = /Yesterday (nobody|[\d,]+) (?:was|were) born and (nobody|[\d,]+) died; today so far (nobody|[\d,]+) (?:was|were) born and (nobody|[\d,]+) died/.exec(size);
      if (!flow || !f) continue;
      const full = (a: Float64Array): number[] => [...a].filter((v) => !Number.isNaN(v)); // the days that are over
      expect([num(f[1]), num(f[2])], `${t.name} yesterday`).toEqual([full(flow.born).at(-1), full(flow.died).at(-1)]);
      expect([num(f[3]), num(f[4])], `${t.name} today`).toEqual([t.books!.births - sum(full(flow.born)), deathsOf(t.books!) - sum(full(flow.died))]);
      if (f[1] !== f[3] && f[2] !== f[4]) unlike++;
    }
    expect(changed).toBeGreaterThan(0); // else a wrong day would go unnoticed
    expect(unlike).toBeGreaterThan(0);
  });

  it('adds up with the books', () => {
    for (const t of sim.state.tribes) {
      const f = tribeFacts(sim, t.id)!;
      const n = Object.fromEntries(f.numbers.map(([k, v]) => [k.replace(/ \(.*/, ''), Number(v.replace(/,/g, ''))]));
      expect(n['Members at the founding'] + n.Born + n.Joined + n.Left + n.Died, t.name).toBe(n['Members now']);
      expect(n['Members now']).toBe(living(sim, t).length);
      expect(sum(f.causes.map((c) => c.n))).toBe(deathsOf(t.books!));
      for (const c of f.causes) expect(DEATH_CAUSES).toContain(c.cause);
    }
  });

  it('draws the members from the founding to now or to the end, and births and deaths by the day', () => {
    for (const t of sim.state.tribes) {
      const { x, y } = sizeSeries(sim, t);
      for (let i = 1; i < x.length; i++) expect(x[i]).toBeGreaterThan(x[i - 1]);
      expect(x[0]).toBeGreaterThanOrEqual(dayPosOfTick(sim, t.foundedTick) - 1e-9);
      expect(x[x.length - 1]).toBeCloseTo(dayPosOfTick(sim, t.extinctTick === -1 ? sim.tick : t.extinctTick), 6);
      expect(y[y.length - 1]).toBe(living(sim, t).length);
      const flow = flowSeries(sim, t);
      if (!flow) continue;
      for (let i = 1; i < flow.x.length; i++) expect(flow.x[i]).toBeGreaterThan(flow.x[i - 1]);
      const days = flow.x.length - 2;
      const b = t.books!;
      expect(sum(flow.born.slice(1, -1))).toBeCloseTo(sum(Array.from({ length: days }, (_, i) => b.flow.born[i] ?? 0)), 6);
      if (t.extinctTick !== -1) expect(sum(flow.died.slice(1, -1))).toBeCloseTo(deathsOf(b), 6);
    }
    const parent = sim.state.tribes.find((t) => t.books!.splits.length)!;
    expect(tribeMarks(sim, parent).filter((m) => m.kind === 'split').length).toBe(parent.books!.splits.length);
  });

  it('gives every row of the tribe list the land it holds', () => {
    const rows = tribeSummaries(sim);
    const { territory } = sim.state.world;
    for (const r of rows) {
      const { of } = landShare(sim, sim.getTribe(r.id)!);
      expect(r.share).toBeCloseTo(r.tiles / of, 9);
      let n = 0;
      for (let i = 0; i < territory.length; i++) if (territory[i] === r.id) n++;
      expect(r.tiles, r.name).toBe(n);
    }
    expect(sum(rows.map((r) => r.share))).toBeLessThanOrEqual(1);
    expect([0, 0.004, 0.0149, 0.35].map(shareText)).toEqual(['none', 'under 1%', '1%', '35%']);
  });
});

describe('a tribe made by hand', () => {
  it('tells where it came from, whom it fights and how it differs', () => {
    const { sim, born, go } = field();
    const [a, ...as] = born(12, { [G.aggression]: 0.9, [G.speed]: 0.8 });
    const [b, ...bs] = born(12, { [G.aggression]: 0.2, [G.speed]: 0.5 });
    const wolves = foundTribe(sim, a, as, 'The Wolf Pack')!;
    const river = foundTribe(sim, b, bs, 'River Folk')!;
    go(30);
    const f = tribeFacts(sim, wolves.id)!;
    expect(lineText(f.lead[0])).toBe(`A tribe of 12, founded by ${a.name} on day 1.`);
    expect(lineText(f.differ)).toMatch(/^Compared with everybody else, they are (more aggressive and \d+% faster|\d+% faster and more aggressive)\.$/);
    expect(lineText(f.deaths[0])).toBe('Nobody has died so far.');
    kill(sim, a, bs[0]);
    expect(tribeFacts(sim, wolves.id)!.ties.find((r) => r.id === river.id)!.text).toContain('Killed 1 of them.');
    const g = tribeFacts(sim, river.id)!;
    expect(g.ties.find((r) => r.id === wolves.id)!.text).toContain('Lost 1 to them.');
    expect(lineText(g.deaths[0])).toBe('One was killed in a fight. Nobody else has died so far.');
  });

  it('says why a tribe is gone: killed, or gone over to others', () => {
    const { sim, born, go } = field();
    const [a, ...as] = born(8, { [G.aggression]: 0.9 });
    const [b, ...bs] = born(5);
    const [c, ...cs] = born(4);
    const wolves = foundTribe(sim, a, as, 'Wolf Pack')!;
    const river = foundTribe(sim, b, bs, 'River Folk')!;
    const hill = foundTribe(sim, c, cs, 'Hill Folk')!;
    go(30);
    for (const v of [b, ...bs]) kill(sim, a, v);
    for (const v of [c, ...cs]) joinTribe(sim, v, wolves.id);
    go(60);
    const dead = tribeFacts(sim, river.id)!;
    expect(dead.gone).toBe(true);
    expect(lineText(dead.lead[0])).toBe(`Founded by ${b.name} on day 1, they died out on the same day.`);
    expect(lineText(dead.lead[1])).toMatch(/died in fights.* against the Wolf Pack\.$/);
    expect(dead.lead[1].some((p) => p.tribe === wolves.id)).toBe(true);
    const gone = tribeFacts(sim, hill.id)!;
    expect(lineText(gone.lead[0])).toMatch(/they broke up on the same day\.$/);
    expect(lineText(gone.lead[1])).toMatch(/joined the Wolf Pack\.$/);
    expect(endText(sim, hill)).toBe(lineText(gone.lead[1]));
  });

  it('keeps the founder of a tribe who left, and a tribe whose books began late', () => {
    const { sim, born, go } = field();
    const [a, ...as] = born(6);
    const t = foundTribe(sim, a, as, 'Hill Folk')!;
    go(30);
    leaveTribe(sim, a);
    t.books!.since = 5;
    t.books!.start = 6;
    t.books!.founders = 0;
    sim.state.tick = 10;
    const f = tribeFacts(sim, t.id)!;
    expect(f.people[0]).toMatchObject({ what: 'Founder', who: { text: a.name, agent: a.id } });
    expect(f.people[0].more).toContain('now without a tribe');
    expect(lineText(f.deaths[0])).toBe('Nobody has died since day 1.');
    expect(f.numbers[0][0]).toContain('when counting began');
  });
});
