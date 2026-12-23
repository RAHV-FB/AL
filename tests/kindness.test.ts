/**
 * The answers to acts of kindness (what the notice says after feeding and healing), what the creature remembers of
 * them, and who needs help: every number is counted on the world, and nothing is claimed that did not happen.
 */
import { describe, expect, it } from 'vitest';
import { findScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { infect } from '../src/sim/disease';
import { attack, theTribe } from '../src/sim/social';
import type { Agent, Intervention } from '../src/sim/types';
import { actionLabel } from '../src/ui/history';
import { hungerOf } from '../src/ui/kindness';
import { inNeed } from '../src/ui/needs';
import { Outcome } from '../src/ui/outcome';
import { creatureStory } from '../src/ui/story';

const world = (id = 'eden', ticks = 0): Simulation => {
  const sim = Simulation.create({ scenario: findScenario(id)!, seed: 7 });
  sim.run(ticks);
  return sim;
};
/** As App.enqueue does it. */
const act = (sim: Simulation, ...ivs: Intervention[]): Outcome => {
  const o = new Outcome(ivs[0], actionLabel(ivs[0], sim));
  for (const iv of ivs)
    o.measure(sim, iv, () => {
      sim.enqueue(iv);
      sim.applyPending();
    });
  return o;
};
/** " of the Simlyiarari", or '' for a creature without a tribe. */
const of = (sim: Simulation, a: Agent): string => {
  const t = sim.getTribe(a.tribeId);
  return t ? ` of ${theTribe(t)}` : '';
};
/** Everybody else far away, `who` side by side on open grass with these stomachs (0 to 1). */
function meadow(sim: Simulation, stomachs: number[]): Agent[] {
  const w = sim.state.world;
  const ts = w.tileSize;
  let at = { x: 0, y: 0 };
  outer: for (let ty = 8; ty < w.height - 8; ty++) {
    for (let tx = 8; tx < w.width - 8; tx++) {
      let ok = true;
      for (let y = -3; y <= 3 && ok; y++) for (let x = -3; x <= 3 && ok; x++) ok = w.terrain[(ty + y) * w.width + tx + x] === 3 && w.food[(ty + y) * w.width + tx + x] < 1e6;
      if (ok) {
        at = { x: (tx + 0.5) * ts, y: (ty + 0.5) * ts };
        break outer;
      }
    }
  }
  const { agents } = sim.state;
  agents.forEach((a, i) => {
    a.x = i < stomachs.length ? at.x : sim.worldW - 20;
    a.y = i < stomachs.length ? at.y : sim.worldH - 20;
    if (i < stomachs.length) a.food = stomachs[i] * a.traits.maxFood;
  });
  for (let y = -3; y <= 3; y++) for (let x = -3; x <= 3; x++) w.food[Math.floor(at.y / ts + y) * w.width + Math.floor(at.x / ts + x)] = 0;
  return agents.slice(0, stomachs.length);
}
const feed = (a: { x: number; y: number }, stroke = 1): Intervention => ({ kind: 'addFood', x: a.x, y: a.y, radius: 12, amount: 3, stroke });

describe('after feeding', () => {
  it('says whom the food reached and how hungry they were, each of them once per stroke', () => {
    const sim = world();
    const tribe = sim.state.tribes[0].name;
    const who = meadow(sim, [0.1, 0.1, 0.5, 0.9]);
    const o = act(sim, feed(who[0]), feed(who[0]));
    expect(o.text(sim)).toBe(`You brought food to 4 of the ${tribe}. 2 of them were starving.`);
    who[1].tribeId = -1;
    who[2].tribeId = -1;
    expect(act(sim, feed(who[0], 2)).text(sim)).toBe(`You brought food to 2 of the ${tribe} and 2 without a tribe. 2 of them were starving.`);
  });

  it('finds the right words for one, two and none', () => {
    const sim = world();
    const tribe = sim.state.tribes[0].name;
    let [a, b] = meadow(sim, [0.1]);
    expect(act(sim, feed(a)).text(sim)).toBe(`You brought food to ${a.name} of the ${tribe}. It was starving.`);
    [a, b] = meadow(sim, [0.5, 0.6]);
    expect(act(sim, feed(a)).text(sim)).toBe(`You brought food to 2 of the ${tribe}. Both of them were hungry.`);
    [a, b] = meadow(sim, [1, 1]);
    expect(act(sim, feed(a)).text(sim)).toBe(`You brought food to 2 of the ${tribe}. None of them was hungry.`);
    const at = { x: b.x, y: b.y };
    a.x = b.x = sim.worldW - 20;
    expect(act(sim, feed(at)).text(sim)).toMatch(/^Added food to \d+ tiles?\. Nobody is close to it yet\.$/);
  });

  it('claims nothing where no food stays', () => {
    const sim = world();
    const [a] = meadow(sim, [0.1]);
    sim.state.world.terrain.fill(0); // water everywhere
    const o = act(sim, feed(a));
    expect([o.changed, o.text(sim)]).toEqual([false, 'No food was added: this land is full already, or nothing grows here.']);
    expect(a.history.some((e) => /brought food/.test(e.text))).toBe(false);
  });

  it('a starving creature remembers it, once, and its story tells what became of it', () => {
    const sim = world();
    const [a, b] = meadow(sim, [0.1, 0.9]);
    act(sim, feed(a), feed(a), feed(a));
    const said = (x: Agent): number => x.history.filter((e) => e.text === 'Was starving when you brought food').length;
    expect([said(a), said(b)]).toEqual([1, 0]);
    sim.state.tick += 2 * sim.config.dayLength;
    a.age += 2 * sim.config.dayLength;
    const e = creatureStory(sim, a.id)!.entries.find((x) => x.byYou)!;
    expect(`${e.text} ${e.then}`).toBe('Was starving when you brought food. Has lived 2 more days since.');
  });
});

describe('after healing', () => {
  it('says what changed and how it was before', () => {
    const sim = world();
    const a = sim.state.agents[0];
    a.health = 0.48 * a.traits.maxHealth;
    a.food = 0.25 * a.traits.maxFood;
    a.energy = 1;
    const o = act(sim, { kind: 'boostAgent', id: a.id });
    expect(o.text(sim)).toBe(`${a.name} is healed and fed. Before: health 48%, hunger 75%.`);
    expect(a.history.at(-1)!.text).toBe('Healed and fed by you');
    expect(sim.state.events.at(-1)!.message).toBe(`${a.name}${of(sim, a)} was healed and fed by you.`);
  });

  it('an illness is cured with it, told once', () => {
    const sim = world();
    const [a, b] = sim.state.agents;
    for (const x of [a, b]) {
      x.food = x.traits.maxFood;
      x.energy = 1;
      infect(sim, x, 0.5);
    }
    a.health = 0.48 * a.traits.maxHealth;
    b.health = b.traits.maxHealth;
    expect(act(sim, { kind: 'boostAgent', id: a.id }).text(sim)).toBe(`${a.name} is healed and cured. Before: health 48%.`);
    expect(a.history.map((e) => e.text).slice(-2)).toEqual([expect.stringMatching(/^Fell ill/), 'Healed and cured by you']);
    expect(sim.state.events.at(-1)!.message).toBe(`${a.name}${of(sim, a)} was healed by you and is no longer ill.`);
    expect(act(sim, { kind: 'boostAgent', id: b.id }).text(sim)).toBe(`${b.name} is cured.`);
    expect(b.history.at(-1)!.text).toBe('Cured by you');
    expect(sim.state.events.at(-1)!.message).toBe(`${b.name}${of(sim, b)} was cured by you.`);
  });

  it('and nothing when it wanted for nothing', () => {
    const sim = world();
    const a = sim.state.agents[0];
    act(sim, { kind: 'boostAgent', id: a.id });
    const entries = a.history.length;
    const o = act(sim, { kind: 'boostAgent', id: a.id });
    expect([o.changed, o.text(sim)]).toEqual([false, `${a.name} was well, full and rested already.`]);
    expect(a.history).toHaveLength(entries);
  });
});

describe('who needs help', () => {
  it('lists the starving, the ill and the badly hurt, those worst off first, and nobody who is only old', () => {
    const sim = world();
    const [a, b, c, d, foe] = sim.state.agents;
    for (const x of sim.state.agents) {
      x.food = x.traits.maxFood;
      x.health = x.traits.maxHealth;
      x.infection = 0;
      x.age = x.traits.maturityAge;
      x.memory.danger = [];
    }
    a.food = 0.1 * a.traits.maxFood;
    b.food = 0;
    b.health = 0.2 * b.traits.maxHealth; // weak from hunger, not from a wound
    c.infection = 50;
    attack(sim, foe, d);
    d.health = 0.3 * d.traits.maxHealth;
    foe.age = 0.95 * foe.traits.longevity;
    foe.health = 0.05 * foe.traits.maxHealth;
    foe.relationships = [];
    expect(hungerOf(b)).toBe(1);
    expect(inNeed(sim, 'starving').map((x) => x.id)).toEqual([b.id, a.id]);
    expect(inNeed(sim, 'ill').map((x) => x.id)).toEqual([c.id]);
    expect(inNeed(sim, 'badly hurt').map((x) => x.id)).toEqual([d.id]);
  });
});
