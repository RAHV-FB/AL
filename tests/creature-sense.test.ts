/**
 * Creatures act sensibly in the situations people notice first: a newborn stays its parents' child, the starving take
 * the food next to them, the exhausted rest, nobody turns back and forth between fighting and fleeing, and at night
 * most sleep until morning. A wall keeps illness and blows out, a tribe's member count is right at once after an edit,
 * and nobody stops to think every tick once an action has taken long.
 */
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { getScenario } from '../src/sim/presets';
import { adjustRelationship, foundTribe } from '../src/sim/social';
import { reproduce } from '../src/sim/genetics';
import { LIMITS } from '../src/sim/constants';
import { act, think } from '../src/sim/brain';
import { infect, updateDisease } from '../src/sim/disease';
import { inTouch } from '../src/sim/steering';
import { serializeSim, deserializeState } from '../src/sim/persistence';
import { NONE, TERRAIN, type Agent } from '../src/sim/types';
import { brainTicks, decide, makeSim, paintTiles, setHunger, spawn } from './behavior-helpers';

const tileAt = (sim: Simulation, x: number, y: number): number => sim.tileIndex(x, y);

/** Start the night (fully dark, an hour past dusk, nine hours to go until dawn). */
function night(sim: Simulation): void {
  sim.state.env.daylight = 0;
  sim.state.env.timeOfDay = 0.86;
}

describe('family', () => {
  it('a newborn is its parents\' child in their list, however many friends they have', () => {
    const sim = makeSim(3);
    const mother = spawn(sim, 200, 200);
    const father = spawn(sim, 206, 200);
    sim.state.world.food.fill(8); // plenty around: nothing speaks against a child
    for (const p of [mother, father]) {
      p.food = p.traits.maxFood;
      p.energy = 1;
      p.reproCooldown = 0;
      for (let k = 0; k < LIMITS.relationships; k++) adjustRelationship(sim, p, spawn(sim, 180 + 4 * k, 230), 0.6);
      expect(p.relationships.length).toBe(LIMITS.relationships);
    }
    let born: Agent | null = null;
    // the birth happens inside a tick, like every birth in a run
    const step = sim as unknown as { stepping: boolean; flush(): void };
    step.stepping = true;
    born = reproduce(sim, mother, father);
    expect(born).not.toBeNull();
    expect(sim.getAgent(born!.id)).toBe(born);
    for (let k = 0; k < 4; k++) adjustRelationship(sim, mother, spawn(sim, 300 + 4 * k, 230), 0.2); // new acquaintances the same tick
    step.flush();
    step.stepping = false;
    for (const p of [mother, father]) {
      const link = p.relationships.find((r) => r.id === born!.id);
      expect(link, 'the parent knows its child').toBeDefined();
      expect(link!.kin).toBeGreaterThan(0);
    }
    expect(sim.state.agents).toContain(born);
  });
});

describe('hunger', () => {
  /** A bare plain with a small bite 20 units west and a rich patch 72 units east. */
  function twoPatches(seed: number, hunger: number) {
    const sim = makeSim(seed);
    sim.state.world.food.fill(0);
    const a = spawn(sim, 300, 200, { perception: 0.9 });
    const small = tileAt(sim, 280, 200);
    const rich = tileAt(sim, 372, 200);
    sim.state.world.food[small] = 2.5;
    sim.state.world.food[rich] = 14;
    setHunger(a, hunger);
    decide(sim, a);
    return { a, small, rich, target: tileAt(sim, a.targetX, a.targetY) };
  }

  it('the starving take the bite next to them, the merely hungry walk on to the rich patch', () => {
    for (let seed = 1; seed <= 4; seed++) {
      const fed = twoPatches(seed, 0.6);
      expect(fed.a.action).toBe('forage');
      expect(fed.target, 'hungry').toBe(fed.rich);
      const starving = twoPatches(seed, 0.95);
      expect(starving.a.action).toBe('forage');
      expect(starving.target, 'starving').toBe(starving.small);
    }
  });

  it('a starving creature gets up for food in sight, however tired it is', () => {
    for (let seed = 1; seed <= 4; seed++) {
      const sim = makeSim(seed);
      sim.state.world.food.fill(0);
      const a = spawn(sim, 300, 200);
      sim.state.world.food[tileAt(sim, 350, 200)] = 10;
      setHunger(a, 0.96);
      a.energy = 0.3;
      decide(sim, a);
      expect(a.action).toBe('forage');
      // and at night too, as far as it sees in the dark
      sim.state.world.food[tileAt(sim, 324, 200)] = 10;
      night(sim);
      decide(sim, a);
      expect(a.action).toBe('forage');
    }
  });
});

describe('fights', () => {
  it('the exhausted rest instead of robbing; rested, the same creature robs', () => {
    for (let seed = 1; seed <= 4; seed++) {
      for (const [energy, robs] of [[0.8, true], [0.16, false]] as const) {
        const sim = makeSim(seed);
        sim.state.world.food.fill(0);
        const robber = spawn(sim, 200, 200, { aggression: 0.9, size: 0.6, speed: 0.8, hue: 0.05 });
        const victim = spawn(sim, 215, 200, { hue: 0.95, sociability: 0.9, altruism: 0.9, aggression: 0.1, size: 0.4 });
        setHunger(robber, 0.7);
        setHunger(victim, 0.3);
        victim.carried = 20;
        robber.energy = energy;
        decide(sim, robber);
        expect(robber.action === 'attack', `energy ${energy}`).toBe(robs);
      }
    }
  });

  it('two bands at war: whoever fights fights and whoever runs runs, without turning back and forth', () => {
    let turns = 0;
    let fought = 0;
    for (let seed = 1; seed <= 3; seed++) {
      const sim = makeSim(seed, 80, 50, { aggressionBias: 1.4 });
      const band = (x: number, size: number, name: string): Agent[] => {
        const m = Array.from({ length: 12 }, (_, i) => spawn(sim, x + (i % 4) * 7, 180 + Math.floor(i / 4) * 9, { aggression: 0.55 + 0.03 * i, size }));
        const t = foundTribe(sim, m[0], m.slice(1), name);
        t.homeX = x;
        t.homeY = 190;
        return m;
      };
      // the raiders are about half as strong again as the others: strong enough to scare, weak enough to take on
      const strong = band(250, 0.75, 'Raiders');
      const weak = band(320, 0.5, 'Keepers');
      const [ts, tw] = [sim.tribeById.get(strong[0].tribeId)!, sim.tribeById.get(weak[0].tribeId)!];
      ts.relations[tw.id] = tw.relations[ts.id] = -0.9;
      const all = [...strong, ...weak];
      const last = new Map<number, { act: string; tick: number }>();
      brainTicks(sim, all, 240, () => {
        for (const a of all) {
          if (!a.alive || (a.action !== 'attack' && a.action !== 'flee')) continue;
          if (a.action === 'attack') fought++;
          const l = last.get(a.id);
          if (l && l.act !== a.action && sim.state.tick - l.tick <= 30) turns++;
          last.set(a.id, { act: a.action, tick: sim.state.tick });
        }
        return false;
      });
    }
    expect(fought).toBeGreaterThan(500); // it is a battle...
    // ...in which a creature turns from one to the other about twice in 240 ticks (8 seconds) of close combat, not
    // seven times: thresholds that overlapped had it defend, be scared, run three steps and defend again
    expect(turns).toBeLessThan(220);
  });
});

describe('night', () => {
  it('at nightfall whoever is near camp walks home and sleeps until dawn; whoever is too far out sleeps where it is', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const sim = makeSim(seed, 120, 50);
      const near = spawn(sim, 210, 200, { sociability: 0.7 });
      const far = spawn(sim, 760, 200, { sociability: 0.7 });
      const t = foundTribe(sim, near, [far], 'Sleepers');
      t.homeX = 150;
      t.homeY = 200;
      for (const a of [near, far]) {
        setHunger(a, 0.1);
        a.energy = 0.8;
      }
      night(sim);
      decide(sim, near);
      expect(near.action).toBe('gohome');
      expect(near.thought).toMatch(/heading back to camp/);
      decide(sim, far);
      expect(far.action).toBe('rest');
      expect(far.thought).toMatch(/too far from camp/);
      brainTicks(sim, [near, far], 260);
      expect(near.action).toBe('rest');
      expect(Math.hypot(near.x - t.homeX, near.y - t.homeY)).toBeLessThan(35);
      expect(Math.hypot(far.x - 760, far.y - 200)).toBeLessThan(1);
      // rested, but it is still dark: they sleep on
      for (const a of [near, far]) a.energy = 1;
      brainTicks(sim, [near, far], 60, () => near.action !== 'rest' || far.action !== 'rest');
      expect([near.action, far.action]).toEqual(['rest', 'rest']);
    }
  });

  it.each(['eden', 'fittest', 'two-civs', 'evolab', 'collapse', 'plague-island', 'predators'])('%s: most creatures sleep from midnight until morning', (id) => {
    const sim = Simulation.create({ scenario: getScenario(id)!, seed: 5 });
    while (sim.state.env.timeOfDay > 0.02) sim.step(); // the first midnight
    const asleep = sim.state.agents.filter((a) => a.action === 'rest');
    expect(asleep.length / sim.state.agents.length).toBeGreaterThan(0.6);
    const ids = new Set(asleep.map((a) => a.id));
    while (sim.state.env.timeOfDay < 0.2) {
      sim.step();
      for (const a of sim.state.agents) if (a.action !== 'rest') ids.delete(a.id);
    }
    expect(ids.size / sim.state.agents.length).toBeGreaterThan(0.5);
  });
});

describe('walls', () => {
  /** A sick and a healthy creature 9 units apart, who stand still for `ticks` ticks. Returns whether the healthy one fell ill. */
  function catches(seed: number, wall: 'none' | 'straight' | 'diagonal', ticks: number): boolean {
    const sim = makeSim(seed, 40, 30, { diseaseVirulence: 2 });
    // tile 20 reaches from x = 160 to 168; the pair stands on either side of it, or across the corner of two tiles
    const at = wall === 'diagonal' ? [[159, 119], [161, 121]] : [[159.5, 116], [168.5, 116]];
    if (wall === 'straight') paintTiles(sim, 20, 0, 20, 29, TERRAIN.Wall);
    if (wall === 'diagonal') for (const [tx, ty] of [[20, 14], [19, 15]]) paintTiles(sim, tx, ty, tx, ty, TERRAIN.Wall);
    const [sick, well] = at.map(([x, y]) => spawn(sim, x, y, { immunity: 0 }));
    expect(inTouch(sim, sick.x, sick.y, well.x, well.y)).toBe(wall === 'none');
    for (let t = 0; t < ticks && !(well.infection > 0); t++) {
      if (!(sick.infection > 0)) {
        sick.immuneTicks = 0;
        infect(sim, sick, 1);
      }
      sick.health = sick.traits.maxHealth;
      sim.spatial.rebuild(sim.state.agents);
      updateDisease(sim);
      sim.state.tick++;
    }
    return well.infection > 0;
  }

  it('nobody catches an illness through a wall, straight or diagonal; without it the same neighbor does', () => {
    for (let seed = 1; seed <= 3; seed++) {
      expect(catches(seed, 'none', 1500)).toBe(true);
      expect(catches(seed, 'straight', 1500)).toBe(false);
      expect(catches(seed, 'diagonal', 1500)).toBe(false);
    }
  });

  it('big creatures do not strike each other across a wall', () => {
    const sim = makeSim(2, 40, 30, { aggressionBias: 2 });
    paintTiles(sim, 20, 0, 20, 29, TERRAIN.Wall);
    const a = spawn(sim, 159.5, 116, { size: 1, aggression: 1 });
    const b = spawn(sim, 168.5, 116, { size: 1, aggression: 1 });
    a.lastAttackerId = b.id;
    for (let t = 0; t < 60; t++) {
      a.action = 'attack';
      a.targetId = b.id;
      a.decisionCooldown = 5;
      act(sim, a);
      sim.state.tick++;
    }
    expect(b.health).toBe(b.traits.maxHealth);
  });
});

describe('edits while paused', () => {
  it('the member count of a tribe is right at once, a tribe without members dies out at once, and a replay agrees', () => {
    const run = (paused: boolean): Simulation => {
      const sim = Simulation.create({ scenario: getScenario('eden')!, seed: 4 });
      sim.run(100);
      const [first, second] = sim.state.tribes;
      // all of the first tribe but those far from camp, then everybody around the second camp
      for (const [t, radius] of [[first, 60], [second, 900]] as const) {
        sim.enqueue({ kind: 'remove', x: t.homeX, y: t.homeY, radius });
        if (paused) sim.applyPending();
        if (!paused) continue;
        for (const x of sim.state.tribes) {
          expect(x.members, x.name).toBe(sim.state.agents.filter((a) => a.tribeId === x.id).length);
          expect(Object.values(x.roles).reduce((p, q) => p + q, 0), `roles of ${x.name}`).toBe(x.members);
        }
      }
      if (paused) {
        expect(sim.state.tribes.every((t) => t.members > 0 || t.extinctTick === sim.tick)).toBe(true);
        expect(sim.state.events.some((e) => /have died out/.test(e.message))).toBe(true);
      }
      sim.run(60);
      return sim;
    };
    const paused = run(true);
    expect(paused.hash()).toBe(run(false).hash());
    // and a save made after it goes on the same way
    const loaded = Simulation.fromState(deserializeState(serializeSim(paused)));
    loaded.run(40);
    paused.run(40);
    expect(loaded.hash()).toBe(paused.hash());
  });
});

describe('long actions', () => {
  it('whoever has been at it for long thinks again once, not every tick from then on', () => {
    for (const action of ['explore', 'forage', 'gohome'] as const) {
      const sim = makeSim(6, 200, 50);
      sim.state.world.food.fill(0);
      const a = spawn(sim, 1200, 200, { sociability: 0.8 });
      const t = foundTribe(sim, a, [], 'Walkers');
      t.homeX = 60;
      t.homeY = 200;
      if (action === 'forage') sim.state.world.food[tileAt(sim, 1260, 200)] = 14;
      setHunger(a, action === 'gohome' ? 0.1 : 0.75);
      let thinks = 0;
      a.action = action;
      a.actionTicks = 5000;
      a.targetX = action === 'forage' ? 1260 : action === 'explore' ? 700 : t.homeX;
      a.targetY = 200;
      a.decisionCooldown = 40;
      for (let k = 0; k < 40; k++) {
        sim.spatial.rebuild(sim.state.agents);
        if (a.decisionCooldown <= 0) {
          think(sim, a);
          thinks++;
        } else a.decisionCooldown--;
        act(sim, a);
        sim.state.tick++;
      }
      expect(thinks, action).toBeLessThanOrEqual(8);
      expect(a.actionTicks, action).toBeLessThan(100);
    }
  });
});
