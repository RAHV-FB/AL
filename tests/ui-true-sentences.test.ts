/**
 * Sentences with a number, checked against the world they speak of: what happened is counted from outside
 * (tests/ledger.ts), and how long something lasts is measured by letting it happen.
 */
import { describe, expect, it } from 'vitest';
import type { Simulation } from '../src/sim/simulation';
import { SOCIAL_TUNING, attack, foundTribe } from '../src/sim/social';
import { G, type Agent, type Tribe } from '../src/sim/types';
import { describeNow } from '../src/ui/analytics';
import { TribeWatch, setMyTribe, type TribeNews } from '../src/ui/mytribe';
import { makeSim, spawn } from './behavior-helpers';
import { byCause, Ledger } from './ledger';

const ROUND = SOCIAL_TUNING.tribePeriod;

/** Peaceful creatures without children, `n` of them around a place. */
const group = (sim: Simulation, n: number, x: number, y: number): Agent[] =>
  Array.from({ length: n }, (_, i) => spawn(sim, x + (i % 6) * 6, y + Math.floor(i / 6) * 6, { fertility: 0, aggression: 0, longevity: 1 }, 800));

function twoTribes(): { sim: Simulation; wolf: Tribe; hare: Tribe; go(ticks: number): TribeNews[]; seen: Ledger } {
  const sim = makeSim(3, 120, 80);
  const [a, b] = [group(sim, 30, 120, 120), group(sim, 12, 780, 480)];
  const wolf = foundTribe(sim, a[0], a.slice(1), 'Wolf Pack');
  const hare = foundTribe(sim, b[0], b.slice(1), 'Hare Folk');
  setMyTribe(sim, wolf.id);
  const seen = new Ledger(sim);
  const watch = new TribeWatch();
  const go = (ticks: number): TribeNews[] => {
    const news: TribeNews[] = [];
    for (let i = 0; i < ticks; i++) {
      seen.to(sim.tick + 1);
      news.push(...watch.step(sim));
    }
    return news;
  };
  go(ROUND + 1);
  return { sim, wolf, hare, go, seen };
}

describe('sentences with a number', () => {
  it('my tribe: the losses of a day are those of that day', () => {
    const { sim, wolf, go, seen } = twoTribes();
    const own = () => sim.state.agents.filter((a) => a.alive && a.tribeId === wolf.id);
    const lose = (n: number, cause: 'starvation' | 'disease') => seen.do(() => own().slice(0, n).forEach((a) => sim.killAgent(a, cause)));
    lose(4, 'starvation');
    go(sim.config.dayLength + 2 * ROUND);
    const before = own().length;
    lose(12, 'disease');
    const told = go(2 * ROUND).filter((n) => n.kind === 'loss').map((n) => n.text);
    const day = byCause(seen.died.filter((d) => d.tribe === wolf.id && d.tick > sim.tick - sim.config.dayLength));
    expect(day).toEqual({ disease: 12 });
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(`fell from ${before} to ${before - 12} members within a day: `);
    expect(told[0].split(': ')[1].match(/\d+/g)).toEqual(['12']);
    expect(told[0]).not.toContain('hunger');
  });

  it('my tribe: a war lasted as long as it was one', () => {
    const { sim, wolf, hare, go } = twoTribes();
    const first = (t: Tribe) => sim.state.agents.find((a) => a.alive && a.tribeId === t.id)!;
    const mood = (v: number) => void (wolf.relations[hare.id] = hare.relations[wolf.id] = v);
    const wars = () => sim.state.diplomacy?.wars.length ?? 0;
    sim.state.diplomacy ??= { wars: [], alliances: [], feuds: [] };
    mood(-0.49);
    const [w, h] = [first(wolf), first(hare)];
    const home = { x: h.x, y: h.y };
    Object.assign(h, { x: w.x + 3, y: w.y });
    for (let i = 0; i < 6 && !wars(); i++) attack(sim, w, h);
    Object.assign(h, home);
    expect(wars()).toBe(1);
    const began = sim.tick;
    while (sim.tick < began + 900) {
      mood(-0.9);
      go(1);
    }
    expect(wars()).toBe(1);
    mood(0);
    const news: TribeNews[] = [];
    while (wars()) news.push(...go(1));
    const days = (sim.tick - began) / sim.config.dayLength;
    news.push(...go(ROUND));
    const text = news.find((n) => n.kind === 'peace')!.text;
    expect(Math.abs(Number(/lasted ([\d.]+) days/.exec(text)![1]) - days), text).toBeLessThan(0.07);
  });

  it('the Overview: a drought ends when it says', () => {
    const sim = makeSim(3, 60, 40);
    group(sim, 8, 200, 150);
    sim.enqueue({ kind: 'disaster', disaster: 'drought', x: 0, y: 0, radius: 0, intensity: 0.5, duration: 2200 });
    sim.run(1);
    const told: [number, number][] = [];
    while (sim.state.disasters.some((d) => d.active)) {
      const m = /drought .*\((\d+) days left\)/i.exec(describeNow(sim).join(' '));
      if (m && sim.tick % 150 === 1) told.push([sim.tick, Number(m[1])]);
      sim.step();
    }
    expect(told.length).toBeGreaterThan(5);
    for (const [tick, days] of told) expect(Math.abs((sim.tick - tick) / sim.config.dayLength - days), `${days} days left at tick ${tick} of ${sim.tick}`).toBeLessThan(0.52);
  });

  it('the event log: a trait went from its average then to its average now', () => {
    const sim = makeSim(3, 120, 80);
    for (let i = 0; i < 60; i++) spawn(sim, 200 + (i % 10) * 40, 150 + Math.floor(i / 10) * 40, { fertility: 0, longevity: 1, aggression: i % 2 ? 0.9 : 0.2 }, 800);
    const mean = (): number => {
      const v = sim.state.agents.filter((a) => a.alive).map((a) => a.genes[G.aggression]);
      return Math.round((100 * v.reduce((a, b) => a + b, 0)) / v.length);
    };
    const then = mean();
    sim.run(40);
    for (const a of [...sim.state.agents]) if (a.genes[G.aggression] > 0.5) sim.killAgent(a, 'removed');
    const line = () => sim.state.events.map((e) => e.message).find((t) => t.startsWith('Evolution since') && t.includes('peaceful'));
    while (!line() && sim.tick < 1300) sim.step();
    expect(then - mean()).toBeGreaterThan(20);
    expect(line()).toContain(`(from ${then} to ${mean()} out of 100)`);
  });
});
