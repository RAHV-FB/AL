/**
 * The news about favorites: every birth, fight, illness and death of a favorite is told once, in the sentence of its
 * life story; nothing is told of anybody else, nothing old after opening a world, and nothing that is no longer true.
 */
import { describe, expect, it } from 'vitest';
import { logLife } from '../src/sim/lifelog';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import type { AgentId } from '../src/sim/types';
import { setFavorite } from '../src/ui/favorites';
import { FavoriteDesk, FavoriteWatch, type FavoriteNews } from '../src/ui/favnews';
import { childrenOf, creatureStory } from '../src/ui/story';

const world = (id = 'eden'): Simulation => Simulation.create({ scenario: findScenario(id)!, seed: 7, config: { dayLength: 200, maxAgents: 200 } });
const texts = (news: readonly FavoriteNews[]): string[] => news.map((n) => `${n.name}: ${n.text}`);

describe('the watch', () => {
  it('tells every child and every death of a favorite once, in the words of its story', () => {
    const sim = world('fittest');
    sim.run(100);
    const ids: AgentId[] = sim.state.agents.slice(0, 12).map((a) => a.id);
    for (const id of ids) setFavorite(sim, id, true);
    const before = new Map(ids.map((id) => [id, childrenOf(sim, id).length]));
    const w = new FavoriteWatch();
    const news: FavoriteNews[] = [...w.step(sim)];
    expect(news).toEqual([]); // whatever was before is known
    const at = new Map<FavoriteNews, number>();
    const deaths = (): number => news.filter((n) => n.kind === 'death').length;
    for (let i = 0; i < 1500 || (i < 5000 && deaths() < 4); i++) {
      sim.step();
      for (const n of w.step(sim)) {
        news.push(n);
        at.set(n, sim.tick);
      }
    }
    expect(news.every((n) => ids.includes(n.id))).toBe(true);
    for (const id of ids) {
      const mine = news.filter((n) => n.id === id);
      const s = creatureStory(sim, id)!;
      // nothing twice: the same words come again only when it has happened again, some time later
      mine.forEach((n, i) => expect(mine.slice(0, i).some((m) => m.text === n.text && at.get(n)! - at.get(m)! < 50), `${s.name}: ${n.text}`).toBe(false));
      expect(mine.filter((n) => n.kind === 'child').map((n) => n.text), s.name).toEqual(s.entries.filter((e) => e.kind === 'child').slice(before.get(id)).map((e) => e.text));
      expect(mine.filter((n) => n.kind === 'death').map((n) => n.text), s.name).toEqual(s.alive ? [] : [s.entries.at(-1)!.text]);
      if (!s.alive) expect(mine.at(-1)!.kind).toBe('death');
    }
    expect(news.filter((n) => n.kind === 'child').length).toBeGreaterThan(3);
    expect(deaths()).toBeGreaterThan(3);
  });

  it('tells what an edit did while the clock stands still, and not again on the next tick', () => {
    const sim = world();
    const [a, b] = sim.state.agents;
    setFavorite(sim, a.id, true);
    const w = new FavoriteWatch();
    w.step(sim);
    logLife(sim, a, `Attacked by ${b.name}`);
    expect(texts(w.step(sim))).toEqual([`${a.name}: Attacked by ${b.name}.`]);
    expect(w.step(sim)).toEqual([]);
    sim.enqueue({ kind: 'boostAgent', id: a.id }); // the user knows what they did
    sim.applyPending();
    expect(w.step(sim)).toEqual([]);
    sim.enqueue({ kind: 'killAgent', id: a.id });
    sim.applyPending();
    expect(w.step(sim)).toEqual([]);
  });

  it('tells of a favorite that was lost under a brush: whoever swept there may not have seen it', () => {
    const sim = world();
    const a = sim.state.agents[0];
    setFavorite(sim, a.id, true);
    const w = new FavoriteWatch();
    w.step(sim);
    sim.enqueue({ kind: 'remove', x: a.x, y: a.y, radius: 5, stroke: 1 });
    sim.applyPending();
    const news = w.step(sim);
    expect(news.map((n) => n.kind)).toEqual(['death']);
    expect(news[0].text).toMatch(/^Removed by you\b/);
    expect(w.step(sim)).toEqual([]);
  });

  it('a star taken off and set again does not bring the news of the time between', () => {
    const sim = world();
    const [a, b, c] = sim.state.agents;
    setFavorite(sim, a.id, true);
    setFavorite(sim, c.id, true);
    const w = new FavoriteWatch();
    w.step(sim);
    setFavorite(sim, a.id, false);
    sim.step();
    w.step(sim);
    logLife(sim, a, `Attacked by ${b.name}`);
    sim.step();
    w.step(sim);
    setFavorite(sim, a.id, true);
    expect(texts(w.step(sim)).filter((t) => t.startsWith(`${a.name}: `))).toEqual([]);
  });

  it('hunger is told when it begins, and again only after the creature has eaten', () => {
    const sim = world();
    const a = sim.state.agents[0];
    setFavorite(sim, a.id, true);
    const w = new FavoriteWatch();
    const told = (food: number): string[] => {
      a.food = food * a.traits.maxFood;
      return w.step(sim).map((n) => n.kind);
    };
    a.health = 0.6 * a.traits.maxHealth;
    expect([told(1), told(0.1), told(0.3), told(0.1), told(0.9), told(0.1)]).toEqual([[], ['starving'], [], [], [], ['starving']]);
  });

  it('tells nothing old of a world just opened, or of a creature just marked', () => {
    const sim = world('fittest');
    sim.run(400);
    const w = new FavoriteWatch();
    w.step(sim);
    const mother = sim.state.agents.find((a) => a.offspring > 0)!;
    setFavorite(sim, mother.id, true);
    expect(w.step(sim)).toEqual([]);
  });
});

describe('the desk', () => {
  it('tells the most important first, one kind once, and drops what is no longer true', () => {
    const sim = world();
    const [a, b, c] = sim.state.agents;
    setFavorite(sim, a.id, true);
    setFavorite(sim, b.id, true);
    const d = new FavoriteDesk();
    d.tick(sim, true, 0);
    logLife(sim, a, `Killed ${c.name}`);
    logLife(sim, b, 'Fell ill');
    b.infection = 100;
    d.tick(sim, true, 0);
    expect(texts([d.peek(sim, 10)!])).toEqual([`${b.name}: Fell ill.`]);
    b.infection = 0; // well again before it could be told
    const n = d.peek(sim, 20)!;
    expect(texts([n])).toEqual([`${a.name}: Killed ${c.name}.`]);
    d.take(n, 20);
    expect(d.holds(sim, n)).toBe(true);
    expect(d.peek(sim, 30)).toBeNull();
    // everyday news keep their distance, a death does not wait for that
    logLife(sim, a, 'Came of age');
    d.tick(sim, true, 40);
    expect(d.peek(sim, 50)).toBeNull();
    b.health = 0;
    sim.step();
    d.tick(sim, true, 60);
    expect(d.peek(sim, 60_000)!.kind).toBe('death');
    setFavorite(sim, b.id, false);
    expect(d.peek(sim, 60_000)).toBeNull();
    // what has been told of one that dies is no longer true of it: its notice goes
    sim.killAgent(a, 'combat');
    expect(d.holds(sim, n)).toBe(false);
  });

  it('leaves the telling to whoever stops the clock for it, and to nobody when notices are off', () => {
    const sim = world();
    const a = sim.state.agents[0];
    setFavorite(sim, a.id, true);
    const d = new FavoriteDesk();
    const heard: string[] = [];
    d.onNews = (n) => heard.push(n.kind) > 0;
    d.tick(sim, true, 0);
    logLife(sim, a, 'Fell ill');
    a.infection = 100;
    d.tick(sim, true, 0);
    expect([heard, d.peek(sim, 1)]).toEqual([['illness'], null]);
    d.onNews = null;
    logLife(sim, a, 'Came of age');
    d.tick(sim, false, 0);
    expect(d.peek(sim, 1)).toBeNull();
  });
});

describe('a creature without a star', () => {
  const met = (sim: Simulation, d: FavoriteDesk): void => {
    d.meet(sim, sim.state.agents[0].id);
    d.tick(sim, true, 0);
  };

  it('its death is told once if it was the first one met or was helped, and nobody is asked to stop the clock', () => {
    const sim = world();
    const [a, b, c, e] = sim.state.agents;
    const d = new FavoriteDesk();
    let asked = 0;
    d.onNews = () => ++asked > 0;
    met(sim, d);
    d.meet(sim, b.id); // the second one met
    c.health *= 0.5;
    e.food = e.traits.maxFood;
    e.health = e.traits.maxHealth;
    for (const x of [c, e]) sim.enqueue({ kind: 'boostAgent', id: x.id }); // e wants for nothing
    sim.applyPending();
    d.tick(sim, true, 0);
    expect(d.peek(sim, 1)).toBeNull();
    for (const x of [a, b, c, e]) x.health = 0;
    sim.step();
    d.tick(sim, true, 10);
    const first = d.peek(sim, 20)!;
    expect([first.name, first.bond, first.kind, first.text]).toEqual([a.name, 'whom you met on day 1', 'death', creatureStory(sim, a.id)!.entries.at(-1)!.text]);
    d.take(first, 20);
    expect(d.peek(sim, 30)).toBeNull(); // one at a time
    const second = d.peek(sim, 60_000)!;
    expect([second.name, second.bond]).toEqual([c.name, 'whom you helped on day 1']);
    d.take(second, 60_000);
    sim.step();
    d.tick(sim, true, 60_010);
    expect([d.peek(sim, 200_000), asked]).toEqual([null, 0]);
  });

  it('nothing is told when the user killed it, when its star tells it, or in another world', () => {
    const sim = world();
    const d = new FavoriteDesk();
    met(sim, d);
    sim.enqueue({ kind: 'killAgent', id: sim.state.agents[0].id });
    sim.applyPending();
    d.tick(sim, true, 0);
    expect(d.peek(sim, 60_000)).toBeNull();
    const starred = world();
    const f = new FavoriteDesk();
    met(starred, f);
    const a = starred.state.agents[0];
    setFavorite(starred, a.id, true);
    f.tick(starred, true, 0);
    a.health = 0;
    starred.step();
    f.tick(starred, true, 0);
    const n = f.peek(starred, 1)!;
    expect([n.name, n.bond]).toEqual([a.name, undefined]);
    f.take(n, 1);
    expect(f.peek(starred, 60_000)).toBeNull();
    f.clear();
    const other = world();
    f.tick(other, true, 0);
    other.state.agents[0].health = 0;
    other.step();
    f.tick(other, true, 0);
    expect(f.peek(other, 60_000)).toBeNull();
  });
});
