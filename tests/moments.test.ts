/**
 * Time stops at big moments (src/ui/moments.ts): what counts for whom, each thing once, on the tick it happens, and
 * a stop is only a pause: the world with the watcher is the world without it.
 */
import { describe, expect, it } from 'vitest';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import type { Agent } from '../src/sim/types';
import { setFavorite } from '../src/ui/favorites';
import { FavoriteDesk } from '../src/ui/favnews';
import { MomentWatch, stopsFor, type StopScope } from '../src/ui/moments';
import { setMyTribe, TribeWatch, type TribeNewsKind } from '../src/ui/mytribe';

const make = (id: string, seed: number, ticks = 0): Simulation => {
  const sim = Simulation.create({ scenario: findScenario(id)!, seed });
  sim.run(ticks);
  return sim;
};
/** Run until something stops time (null: nothing did within `max` ticks). */
const until = (sim: Simulation, w: MomentWatch, scope: StopScope, max: number) => {
  for (let i = 0; i < max; i++) {
    sim.step();
    const m = w.step(sim, scope);
    if (m.length) return m;
  }
  return null;
};
/** Somebody grown up, fed and in good health. */
const someone = (sim: Simulation): Agent => sim.state.agents.find((a) => a.alive && a.health > a.traits.maxHealth * 0.9 && a.food > a.traits.maxFood * 0.4 && a.age < a.traits.longevity / 2)!;

describe('favorites', () => {
  it('stops when a favorite is close to death and says why, and once more when it dies, however soon that is', () => {
    const sim = make('eden', 5, 60);
    const a = someone(sim);
    setFavorite(sim, a.id, true);
    const w = new MomentWatch();
    const desk = new FavoriteDesk();
    const ends: string[] = [];
    desk.onNews = (n) => n.kind === 'death' && ends.push(w.died(sim, n.id, 'mine')!.text) > 0;
    desk.tick(sim, true, 0);
    expect(until(sim, w, 'mine', 5)).toBeNull();
    Object.assign(a, { health: a.traits.maxHealth * 0.2, infection: 400, virulence: 0.1 });
    const low = until(sim, w, 'mine', 1)!;
    expect(low).toEqual([{ text: `${a.name}, your favorite, is ill and close to death.`, x: a.x, y: a.y, agentId: a.id }]);
    expect(until(sim, w, 'mine', 3)).toBeNull();
    sim.killAgent(a, 'disease');
    for (let i = 0; i < 3; i++) desk.tick(sim, true, 0);
    expect(ends).toEqual([`${a.name}, your favorite, died of disease.`]);
    expect(desk.peek(sim, 1e6)).toBeNull(); // the label has said it
    expect(until(sim, w, 'mine', 3)).toBeNull();
  });

  it('stops when a favorite dies without warning', () => {
    const sim = make('eden', 5, 60);
    const a = someone(sim);
    setFavorite(sim, a.id, true);
    const w = new MomentWatch();
    until(sim, w, 'mine', 1);
    sim.killAgent(a, 'combat');
    expect(w.died(sim, a.id, 'mine')).toEqual({ text: `${a.name}, your favorite, was killed in a fight.`, x: Math.round(a.x), y: Math.round(a.y), agentId: a.id });
    expect(w.died(sim, a.id, 'never')).toBeNull();
  });

  it('calls the meteor of the user theirs', () => {
    const sim = make('eden', 5, 60);
    const a = someone(sim);
    setFavorite(sim, a.id, true);
    sim.enqueue({ kind: 'disaster', disaster: 'meteor', x: a.x, y: a.y, radius: 40, intensity: 1, duration: 1 });
    sim.applyPending();
    expect(new MomentWatch().died(sim, a.id, 'mine')!.text).toBe(`${a.name}, your favorite, was killed by your meteor.`);
  });

  it('a favorite that recovers can be in danger again; what the user does to it is no news', () => {
    const sim = make('eden', 5, 60);
    const [a, b] = [someone(sim), sim.state.agents.filter((x) => x.alive).at(-1)!];
    setFavorite(sim, a.id, true);
    setFavorite(sim, b.id, true);
    const w = new MomentWatch();
    until(sim, w, 'mine', 2);
    for (let k = 0; k < 2; k++) {
      a.health = a.traits.maxHealth * 0.25;
      expect(until(sim, w, 'mine', 1)).toHaveLength(1);
      a.health = a.traits.maxHealth;
      expect(until(sim, w, 'mine', 1)).toBeNull();
    }
    sim.enqueue({ kind: 'killAgent', id: b.id });
    expect(until(sim, w, 'mine', 3)).toBeNull();
    expect(sim.getAgent(b.id)).toBeUndefined();
  });

  it('a creature marked when it is already in danger or dead does not stop time for that', () => {
    const sim = make('eden', 5, 60);
    const w = new MomentWatch();
    until(sim, w, 'mine', 1);
    const a = someone(sim);
    a.health = a.traits.maxHealth * 0.1;
    setFavorite(sim, a.id, true);
    expect(until(sim, w, 'mine', 1)).toBeNull();
  });
});

describe('everybody', () => {
  it('without a tribe or favorites of their own nothing ever stops by default, not even at the end of everybody', () => {
    const sim = make('two-civs', 12345);
    const w = new MomentWatch();
    expect(until(sim, w, 'mine', 60)).toBeNull();
    for (const a of [...sim.state.agents]) if (a.id % 20) sim.killAgent(a, 'disaster');
    expect(until(sim, w, 'mine', 60)).toBeNull();
    for (const a of [...sim.state.agents]) sim.killAgent(a, 'disaster');
    expect(until(sim, w, 'mine', 40)).toBeNull();
    expect(sim.population).toBe(0);
    expect(sim.state.tribes.every((t) => t.extinctTick !== -1)).toBe(true);
  });

  it('for everybody: a big tribe with few left, its end with the cause, an epidemic, and nobody left', () => {
    const sim = make('two-civs', 12345, 90);
    const w = new MomentWatch();
    until(sim, w, 'all', 1);
    const t = sim.state.tribes[0];
    const kill = (keep: number) => {
      let n = 0;
      for (const a of [...sim.state.agents]) if (a.alive && a.tribeId === t.id && ++n > keep) sim.killAgent(a, 'combat');
    };
    kill(3);
    expect(until(sim, w, 'all', 40)![0]).toEqual({ text: `Only 3 of the ${t.name} are left.`, x: t.homeX, y: t.homeY });
    kill(0);
    const gone = until(sim, w, 'all', 200)!;
    expect(gone[0].text).toMatch(new RegExp(`^The ${t.name} are gone: .*in fights`));
    expect(t.extinctTick).toBe(sim.tick - 1);
    // an epidemic is said once, with how many are ill
    for (const a of sim.state.agents.slice(0, 60)) Object.assign(a, { infection: 400, virulence: 0.1 });
    const ill = until(sim, w, 'all', 40)!;
    expect(ill[0].text).toMatch(/^An epidemic is spreading: \d+ creatures are ill\.$/);
    expect(until(sim, w, 'all', 20)).toBeNull();
    for (const a of [...sim.state.agents]) if (a.alive) sim.killAgent(a, 'disaster');
    expect(until(sim, w, 'all', 3)!.map((m) => m.text)).toContain('Nobody is left. The last creature has died.');
  });

  it('a tribe the user removed by hand is no news, and neither is a world that was opened with it gone', () => {
    const sim = make('two-civs', 12345, 90);
    const w = new MomentWatch();
    until(sim, w, 'all', 1);
    const t = sim.state.tribes[0];
    for (const a of [...sim.state.agents]) if (a.alive && a.tribeId === t.id) sim.killAgent(a, 'removed');
    for (let i = 0; i < 200 && t.extinctTick === -1; i++) {
      sim.step();
      expect(w.step(sim, 'all').filter((m) => m.text.includes(t.name))).toEqual([]);
    }
    expect(t.extinctTick).not.toBe(-1);
    const again = new MomentWatch();
    expect(until(sim, again, 'all', 5)?.filter((m) => m.text.includes(t.name)) ?? []).toEqual([]);
  });
});

describe('the tribe of the user', () => {
  it('its new wars, near end and end stop time; its splits, its good news, smaller losses and a war that a split carries on do not', () => {
    const sim = make('two-civs', 12345, 30);
    const news = (kind: TribeNewsKind) => ({ kind, text: '', tick: 0, tribeId: sim.state.tribes[0].id, x: 0, y: 0, good: false });
    const stops = (scope: StopScope) => (['war', 'peace', 'split', 'loss', 'largest', 'few', 'gone', 'last'] as const).filter((k) => stopsFor(sim, news(k), scope));
    expect(stops('mine')).toEqual(['war', 'few', 'gone']);
    expect(stops('all')).toEqual(['war', 'few', 'gone']);
    expect(stopsFor(sim, { ...news('war'), carried: true }, 'all')).toBe(false);
    expect(stops('never')).toEqual([]);
  });

  it('the death of the last creature of all stops time once, not again when its tribe is counted', () => {
    for (const scope of ['mine', 'all'] as const) {
      const sim = make('two-civs', 12345, 34);
      setMyTribe(sim, sim.state.tribes[0].id);
      const w = new MomentWatch();
      const t = new TribeWatch();
      const told: string[] = [];
      for (let i = 0; i < 60; i++) {
        if (i === 3) for (const a of [...sim.state.agents]) sim.killAgent(a, 'disaster');
        sim.step();
        told.push(...t.step(sim).filter((n) => stopsFor(sim, n, scope)).map((n) => n.text), ...w.step(sim, scope).map((m) => m.text));
      }
      expect(sim.state.tribes.every((x) => x.extinctTick !== -1)).toBe(true);
      expect(told).toEqual(['Nobody is left. The last creature has died.']);
    }
  });
});

it('a world in which time stops is the same world, creature by creature', () => {
  const plain = make('two-civs', 12345);
  const watched = make('two-civs', 12345);
  for (const s of [plain, watched]) {
    setMyTribe(s, s.state.tribes[0].id);
    for (const a of s.state.agents.slice(0, 12)) setFavorite(s, a.id, true);
    const { x, y } = s.state.agents[3];
    s.enqueue({ kind: 'disaster', disaster: 'meteor', x, y, radius: 50, intensity: 1, duration: 200 });
    s.enqueue({ kind: 'disaster', disaster: 'plague', x, y, radius: 120, intensity: 1, duration: 200 });
  }
  const w = new MomentWatch();
  const t = new TribeWatch();
  let stops = 0;
  const desk = new FavoriteDesk();
  desk.onNews = (n) => n.kind === 'death' && !!w.died(watched, n.id, 'all') && ++stops > 0;
  for (let i = 0; i < 300; i++) {
    plain.step();
    watched.step();
    // all watchers, as the app runs them; a stop is a pause: the next tick simply comes later
    desk.tick(watched, true, 0);
    stops += t.step(watched).filter((n) => stopsFor(watched, n, 'all')).length + w.step(watched, 'all').length;
  }
  expect(stops).toBeGreaterThan(0);
  expect(watched.hash()).toBe(plain.hash());
});
