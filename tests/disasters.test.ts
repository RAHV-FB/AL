import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { createAgent, updateVitals } from '../src/sim/lifecycle';
import { randomGenes } from '../src/sim/genetics';
import { foundTribe } from '../src/sim/social';
import { tileCapacity } from '../src/sim/ecology';
import { DISASTER_INFO, DISASTER_TUNING, activeDisasterAt, disasterForce, startDisaster, temperatureAt, updateDisasters } from '../src/sim/disasters';
import { getScenario } from '../src/sim/presets';
import { DISASTER_KINDS, TERRAIN, type Agent, type Disaster, type ScenarioDef, type SimConfig } from '../src/sim/types';

const SCENARIO: ScenarioDef = {
  id: 'disaster-test',
  name: 'Disaster test',
  tagline: '',
  description: '',
  lookFor: [],
  config: {},
  world: {},
  populations: [],
  scheduled: [],
};

/** Sim with a uniform grass world (independent of the procedural generator). */
function makeSim(cfg: Partial<SimConfig> = {}, seed = 1): Simulation {
  const sim = Simulation.create({ scenario: SCENARIO, seed, config: { disasterRate: 0, ...cfg } });
  const w = sim.state.world;
  w.terrain.fill(TERRAIN.Grass);
  w.food.fill(5);
  w.fertility.fill(1);
  w.baseFertility.fill(1);
  w.climateMod.fill(1);
  return sim;
}

function addAgent(sim: Simulation, x: number, y: number, immunity = 0.5): Agent {
  const a = createAgent(sim, { x, y, genes: randomGenes(sim.rng) });
  a.age = a.traits.maturityAge;
  a.traits.immunity = immunity;
  a.health = a.traits.maxHealth;
  a.food = a.traits.maxFood;
  sim.addAgent(a);
  return a;
}

/** Advance only the disaster system to tick t. */
function at(sim: Simulation, t: number): void {
  sim.state.tick = t;
  updateDisasters(sim);
}

const idx = (sim: Simulation, x: number, y: number) => sim.tileIndex(x, y);

describe('disasters: climate effects', () => {
  it('drought cuts regrowth in the area, fades at the edge and is restored after expiry', () => {
    const sim = makeSim();
    const w = sim.state.world;
    const d = startDisaster(sim, 'drought', 800, 500, 200, 1, 600);
    const centre = idx(sim, 800, 500);
    const edge = idx(sim, 980, 500); // 0.9·radius → falloff band
    const outside = idx(sim, 100, 100);
    expect(w.climateMod[centre]).toBeCloseTo(0.1 * 0.15, 5);
    expect(w.climateMod[edge]).toBeGreaterThan(0.15);
    expect(w.climateMod[edge]).toBeLessThan(0.95);
    expect(w.climateMod[outside]).toBe(1);
    expect(sim.state.events.some((e) => e.category === 'disaster' && e.message.includes('drought') && e.x === 800)).toBe(true);

    at(sim, 300);
    expect(d.active).toBe(true);
    expect(w.climateMod[centre]).toBeCloseTo(0.1 * 0.15, 5);
    at(sim, 570); // gradual recovery near the end
    expect(w.climateMod[centre]).toBeGreaterThan(0.5);
    expect(w.climateMod[centre]).toBeLessThan(1);

    at(sim, 600);
    expect(d.active).toBe(false);
    for (let i = 0; i < w.climateMod.length; i++) if (w.climateMod[i] !== 1) throw new Error(`climateMod[${i}] = ${w.climateMod[i]}`);
    expect(sim.state.events.some((e) => /^The drought( in the [a-z-]+)? is over/.test(e.message))).toBe(true);

    at(sim, 650);
    expect(sim.state.disasters).toContain(d); // kept for render fade-out
    at(sim, 600 + DISASTER_TUNING.fadeTicks);
    expect(sim.state.disasters).not.toContain(d);
  });

  it('climateMod recomputation is idempotent (save/load safe)', () => {
    const sim = makeSim();
    startDisaster(sim, 'drought', 800, 500, 200, 0.8, 600);
    startDisaster(sim, 'bloom', 900, 500, 150, 0.6, 400);
    at(sim, 360);
    at(sim, 575); // drought fading, bloom expired
    const before = Float32Array.from(sim.state.world.climateMod);
    const reloaded = Simulation.fromState(sim.state); // fresh module caches
    updateDisasters(reloaded);
    expect(Array.from(reloaded.state.world.climateMod)).toEqual(Array.from(before));
  });

  it('blight wipes food and damages fertility', () => {
    const sim = makeSim();
    const w = sim.state.world;
    startDisaster(sim, 'blight', 800, 500, 150, 0.5, 600);
    const c = idx(sim, 800, 500);
    const out = idx(sim, 1200, 500);
    expect(w.food[c]).toBeLessThan(0.2);
    expect(w.fertility[c]).toBeCloseTo(0.7, 5);
    expect(w.baseFertility[c]).toBeLessThan(1);
    expect(w.baseFertility[c]).toBeGreaterThan(0.9);
    expect(w.climateMod[c]).toBeLessThan(1);
    expect(w.food[out]).toBe(5);
    expect(w.fertility[out]).toBe(1);
  });

  it('bloom fills food to capacity and boosts regrowth', () => {
    const sim = makeSim();
    const w = sim.state.world;
    w.food.fill(0);
    startDisaster(sim, 'bloom', 800, 500, 150, 0.5, 600);
    const c = idx(sim, 800, 500);
    const out = idx(sim, 1200, 500);
    const cap = tileCapacity(sim, c);
    if (cap > 0) expect(w.food[c]).toBeCloseTo(cap, 4);
    expect(w.climateMod[c]).toBeCloseTo(2, 5);
    expect(w.food[out]).toBe(0);
    expect(sim.state.events.some((e) => e.severity === 'good')).toBe(true);
  });

  it('cold snaps lower temperature (global everywhere, local only in their area) and slow regrowth by their strength', () => {
    const sim = makeSim();
    const w = sim.state.world;
    startDisaster(sim, 'coldsnap', 0, 0, 0, 1, 600);
    expect(sim.state.env.tempOffset).toBeCloseTo(-20, 5);
    startDisaster(sim, 'coldsnap', 800, 500, 200, 0.5, 600);
    // a local snap never lowers the global offset (it used to: −20 − 8 here) …
    expect(sim.state.env.tempOffset).toBeCloseTo(-20, 5);
    // … but chills its own area on top of the global snap: 0.5 × (12 + 8·200/400) = 8 °C
    const T0 = sim.state.env.temperature;
    expect(temperatureAt(sim, 800, 500)).toBeCloseTo(T0 - 8, 5);
    expect(temperatureAt(sim, 100, 100)).toBeCloseTo(T0, 5);
    at(sim, 300);
    expect(sim.state.env.tempOffset).toBeCloseTo(-20, 5);
    // the snap at 100% on the whole map alone, and with the local one at 50% on top (it used to be x0.5 for each, however mild)
    const everywhere = disasterForce('coldsnap', 1, 0).growth;
    const local = disasterForce('coldsnap', 0.5, 200).growth;
    expect(everywhere).toBeLessThan(0.3);
    expect(local).toBeGreaterThan(0.6);
    expect(w.climateMod[idx(sim, 100, 100)]).toBeCloseTo(everywhere, 5);
    expect(w.climateMod[idx(sim, 800, 500)]).toBeCloseTo(everywhere * local, 5);
    at(sim, 600);
    expect(sim.state.env.tempOffset).toBe(0);
    expect(temperatureAt(sim, 800, 500)).toBe(sim.state.env.temperature);
    expect(w.climateMod[idx(sim, 800, 500)]).toBe(1);
  });

  it('the log names the loss of growth in a drought that the tool promises and the land gets', () => {
    // (it said 63% for a drought at 70%, whose circle loses 90% and whose whole map loses 76%)
    for (const radius of [160, 0]) {
      const sim = makeSim();
      startDisaster(sim, 'drought', 800, 500, radius, 0.7, 600);
      const slower = Math.round(100 * (1 - disasterForce('drought', 0.7, radius).growth));
      expect(sim.state.events.at(-1)?.message).toContain(`Plant regrowth is down ${slower}%.`);
      expect(Math.round(100 * (1 - sim.state.world.climateMod[idx(sim, 800, 500)]))).toBe(slower);
    }
  });
});

describe('disasters: what is there suffers too', () => {
  /** Share of the standing plants left at the centre after a day of it (no regrowth: only the disaster system runs). */
  const leftAfterADay = (kind: 'drought' | 'blight' | 'coldsnap', intensity: number, radius: number): number => {
    const sim = makeSim();
    startDisaster(sim, kind, 800, 500, radius, intensity, 1200);
    const c = idx(sim, 800, 500);
    const start = sim.state.world.food[c];
    for (let t = 1; t <= 600; t++) at(sim, t);
    expect(radius > 0 ? sim.state.world.food[idx(sim, 100, 100)] : 5).toBe(5); // nothing withers outside
    return sim.state.world.food[c] / start;
  };

  it('a drought or a cold snap at the tool\'s 70% withers most standing plants within a day, a mild one none', () => {
    for (const kind of ['drought', 'coldsnap'] as const) {
      expect(leftAfterADay(kind, 0.3, 160)).toBe(1);
      expect(leftAfterADay(kind, 0.5, 160)).toBeGreaterThan(0.8);
      const usual = leftAfterADay(kind, 0.7, 160);
      expect(usual).toBeLessThan(0.25);
      expect(usual).toBeCloseTo(1 - disasterForce(kind, 0.7, 160).lostPerDay, 2);
      // nobody can walk away from one on the whole map: it bites half as hard
      expect(leftAfterADay(kind, 0.7, 0)).toBeGreaterThan(0.5);
    }
    // a blight takes nearly everything at once and most of what grows back
    expect(leftAfterADay('blight', 0.7, 160)).toBeLessThan(0.25);
  });

  it('thirst: a body uses about twice as much food in a severe drought, and no more in a mild one', () => {
    const used = (intensity: number): number => {
      const sim = makeSim();
      const a = addAgent(sim, 800, 500);
      if (intensity > 0) startDisaster(sim, 'drought', 800, 500, 160, intensity, 1200);
      const before = a.food;
      updateVitals(sim, a);
      return before - a.food;
    };
    expect(used(0.3)).toBeCloseTo(used(0), 9);
    expect(used(1) / used(0)).toBeCloseTo(2, 5);
  });

  it('abundance: the pause between births passes faster, inside the area only', () => {
    const sim = makeSim();
    const here = addAgent(sim, 800, 500);
    const there = addAgent(sim, 1400, 500);
    startDisaster(sim, 'bloom', 800, 500, 160, 0.8, 1200);
    here.reproCooldown = there.reproCooldown = 100;
    for (let i = 0; i < 10; i++) for (const a of [here, there]) updateVitals(sim, a);
    expect(there.reproCooldown).toBe(90);
    expect(here.reproCooldown).toBeCloseTo(100 - 10 * disasterForce('bloom', 0.8, 160).births, 5);
    here.reproCooldown = 1.5;
    updateVitals(sim, here);
    expect(here.reproCooldown).toBe(0); // never below 0
  });
});

describe('disasters: agents', () => {
  it('a meteor on a camp burns half to all of its store, one next to it burns less', () => {
    const left = (intensity: number, distance: number): number => {
      const sim = makeSim();
      const a = addAgent(sim, 300, 300);
      const tribe = foundTribe(sim, a);
      tribe.homeX = 800;
      tribe.homeY = 500;
      tribe.stockpile = 1000;
      startDisaster(sim, 'meteor', 800 + distance, 500, 90, intensity, 1);
      return tribe.stockpile;
    };
    expect(left(1, 0)).toBeCloseTo(0, 5);
    expect(left(0.7, 0)).toBeCloseTo(150, 5);
    expect(left(0.7, 100)).toBeGreaterThan(400);
    expect(left(0.7, 100)).toBeLessThan(900);
    expect(left(0.7, 200)).toBe(1000);
  });

  it('meteor at 100% kills inside 0.8·radius, injures the blast zone out to 1.5·radius, craters terrain', () => {
    const sim = makeSim();
    const w = sim.state.world;
    const centre = addAgent(sim, 800, 500);
    const close = addAgent(sim, 875, 500); // 75 < 80 → killed
    const blast = addAgent(sim, 920, 500); // 120 → injured
    const weak = addAgent(sim, 500, 800);
    weak.x = 800;
    weak.y = 600; // 100 → injured, but too weak to survive
    weak.health = 5;
    const watcher = addAgent(sim, 980, 500); // 180 → within 2r: remembers danger
    const far = addAgent(sim, 1400, 500);
    const tv = w.terrainVersion;

    const d = startDisaster(sim, 'meteor', 800, 500, 100, 1, 9999);
    expect(d.duration).toBe(DISASTER_TUNING.meteorDuration);
    for (const a of [centre, close, weak]) {
      expect(a.alive).toBe(false);
      expect(a.deathCause).toBe('disaster');
    }
    expect(blast.alive).toBe(true);
    expect(blast.health).toBeLessThan(blast.traits.maxHealth);
    expect(blast.memory.danger.length).toBe(1);
    expect(watcher.health).toBe(watcher.traits.maxHealth);
    expect(watcher.memory.danger[0]).toMatchObject({ x: 800, y: 500 });
    expect(far.memory.danger.length).toBe(0);
    expect(far.health).toBe(far.traits.maxHealth);

    expect(w.terrain[idx(sim, 800, 500)]).toBe(TERRAIN.Rock);
    expect(w.terrain[idx(sim, 840, 500)]).toBe(TERRAIN.Sand);
    expect(w.food[idx(sim, 840, 500)]).toBe(0);
    expect(w.fertility[idx(sim, 800, 500)]).toBeLessThan(0.5);
    expect(w.terrain[idx(sim, 1000, 500)]).toBe(TERRAIN.Grass);
    expect(w.food[idx(sim, 1000, 500)]).toBe(5);
    expect(w.terrainVersion).toBeGreaterThan(tv);
    expect(sim.state.events.some((e) => e.severity === 'major' && e.message.includes('3 killed'))).toBe(true);
  });

  it('meteor intensity sets the lethal core and the blast damage', () => {
    // the same ring of agents hit by a mild and by a full-strength meteor of radius 60
    const ring = (sim: ReturnType<typeof makeSim>) => {
      const out: Agent[] = [];
      for (let i = 0; i < 36; i++) {
        const dist = 6 + (i % 12) * 7; // 6..83 units
        const ang = (i / 36) * Math.PI * 2;
        out.push(addAgent(sim, 800 + Math.cos(ang) * dist, 500 + Math.sin(ang) * dist));
      }
      return out;
    };
    const mildSim = makeSim();
    const mild = ring(mildSim);
    startDisaster(mildSim, 'meteor', 800, 500, 60, 0.2, 1);
    const fullSim = makeSim();
    const full = ring(fullSim);
    startDisaster(fullSim, 'meteor', 800, 500, 60, 1, 1);
    const dead = (l: Agent[]) => l.filter((a) => !a.alive).length;
    // mild: core 0.4·60 = 24 units; full: core 0.8·60 = 48 units
    expect(dead(mild)).toBeGreaterThan(0);
    expect(dead(full)).toBeGreaterThanOrEqual(2 * dead(mild));
    for (const a of full) if (Math.hypot(a.x - 800, a.y - 500) < 48) expect(a.alive).toBe(false);
    // survivors of the full-strength strike lost more health than survivors at the same spots of the mild one
    for (let i = 0; i < full.length; i++) {
      if (full[i].alive && mild[i].alive) expect(full[i].health).toBeLessThan(mild[i].health);
    }
    expect(full.some((a) => a.alive && a.health < a.traits.maxHealth)).toBe(true);
  });

  it('local plague infects agents in the area only', () => {
    const sim = makeSim({ diseaseVirulence: 0.5 });
    const inside: Agent[] = [];
    const outside: Agent[] = [];
    for (let i = 0; i < 30; i++) inside.push(addAgent(sim, 760 + (i % 6) * 15, 460 + Math.floor(i / 6) * 15));
    for (let i = 0; i < 10; i++) outside.push(addAgent(sim, 1300 + i * 10, 800));
    startDisaster(sim, 'plague', 800, 500, 100, 1, 600);
    const sick = inside.filter((a) => a.infection > 0);
    expect(sick.length).toBeGreaterThanOrEqual(8);
    for (const a of sick) expect(a.virulence).toBeCloseTo(0.5, 5);
    expect(outside.every((a) => a.infection === 0)).toBe(true);
    expect(sim.state.events.some((e) => e.category === 'disease' && e.message.startsWith('Plague outbreak'))).toBe(true);
  });

  it('a plague on the whole map: strength sets how many catch it at once (at least 3), duration how many more', () => {
    // creatures far apart, disaster system only: every later case comes from the plague itself, not from a neighbor
    const outbreak = (n: number, intensity: number, days: number): [first: number, all: number] => {
      const sim = makeSim();
      for (let i = 0; i < n; i++) addAgent(sim, 20 + (i % 20) * 70, 20 + Math.floor(i / 20) * 150);
      const ill = () => sim.state.agents.filter((a) => a.infection > 0).length;
      startDisaster(sim, 'plague', 0, 0, 0, intensity, days * 600);
      const first = ill();
      for (let t = 1; t <= 5 * 600; t++) at(sim, t);
      return [first, ill()];
    };
    const [mild] = outbreak(100, 0.3, 1);
    const [severe, afterOneDay] = outbreak(100, 1, 1);
    expect(mild).toBe(11); // a quarter of the 45% inside a circle
    expect(severe).toBe(20);
    expect(afterOneDay).toBeGreaterThan(severe);
    expect(outbreak(100, 1, 4)[1]).toBeGreaterThan(afterOneDay + 5);
    expect(outbreak(6, 0.3, 1)[0]).toBe(3);
  });

  it('activeDisasterAt prefers local disasters and ignores finished ones', () => {
    const sim = makeSim();
    const local = startDisaster(sim, 'drought', 800, 500, 100, 0.5, 300);
    const global = startDisaster(sim, 'coldsnap', 0, 0, 0, 1, 600);
    expect(activeDisasterAt(sim, 820, 500)).toBe(local);
    expect(activeDisasterAt(sim, 100, 100)).toBe(global);
    at(sim, 300);
    expect(activeDisasterAt(sim, 820, 500)).toBe(global);
    at(sim, 600);
    expect(activeDisasterAt(sim, 820, 500)).toBeNull();
  });
});

describe('disasters: what an experiment announced is answered', () => {
  it('the end entry of a scripted drought says who starved and who moved away', () => {
    const sim = makeSim();
    const here = Array.from({ length: 5 }, (_, i) => addAgent(sim, 760 + i * 15, 500));
    sim.scriptNote = 'Day 10: a drought hits the eastern plains.';
    startDisaster(sim, 'drought', 800, 500, 200, 0.75, 600);
    expect(sim.scriptNote).toBeNull();
    here[0].x = here[1].x = 1200;
    sim.killAgent(here[2], 'starvation');
    at(sim, 600);
    expect(sim.state.events.at(-1)?.message).toBe('The drought in the center is over. Plant regrowth is back to normal. 1 creature starved there, and 2 of the 5 creatures there moved away.');
    // one the world started by itself reports as before
    startDisaster(sim, 'drought', 800, 500, 200, 0.75, 600);
    at(sim, 1200);
    expect(sim.state.events.at(-1)?.message).toBe('The drought in the center is over. Plant regrowth is back to normal. No one starved in the area while it lasted.');
  });
});

describe('disasters: random events & robustness', () => {
  it('no random disasters when disasterRate = 0', () => {
    const sim = makeSim({ disasterRate: 0 });
    for (let t = 0; t < 20000; t++) at(sim, t);
    expect(sim.state.disasters.length).toBe(0);
    expect(sim.state.nextDisasterId).toBe(1);
  });

  it('about one random disaster every 2 days at disasterRate = 1, with valid parameters', () => {
    const sim = makeSim({ disasterRate: 1, dayLength: 600 }, 4);
    for (let i = 0; i < 40; i++) addAgent(sim, 200 + i * 30, 500);
    const seen = new Map<number, Disaster>();
    const days = 100;
    for (let t = 0; t < days * 600; t++) {
      at(sim, t);
      for (const d of sim.state.disasters) seen.set(d.id, d);
    }
    expect(seen.size).toBeGreaterThan(30);
    expect(seen.size).toBeLessThan(75);
    const kinds = new Set<string>();
    for (const d of seen.values()) {
      kinds.add(d.kind);
      expect(DISASTER_KINDS).toContain(d.kind);
      expect(d.intensity).toBeGreaterThanOrEqual(0.4);
      expect(d.intensity).toBeLessThanOrEqual(1);
      if (d.kind === 'meteor') expect(d.radius).toBeLessThanOrEqual(130);
      else if (d.radius > 0) {
        expect(d.radius).toBeGreaterThanOrEqual(120);
        expect(d.radius).toBeLessThanOrEqual(350);
      } else expect(d.kind).toBe('coldsnap');
      if (d.kind !== 'meteor') {
        expect(d.duration).toBeGreaterThanOrEqual(600);
        expect(d.duration).toBeLessThanOrEqual(1800);
      }
    }
    expect(kinds.size).toBeGreaterThanOrEqual(4);
    expect(sim.state.disasters.length).toBeLessThanOrEqual(DISASTER_TUNING.maxDisasters);
    const f = sim.state.world.food;
    for (let i = 0; i < f.length; i++) if (!(f[i] >= 0)) throw new Error(`bad food ${f[i]}`);
  });

  it('keeps the disaster list bounded and clamps bad inputs', () => {
    const sim = makeSim();
    for (let i = 0; i < 150; i++) startDisaster(sim, 'drought', 10 * i, 300, 20, 0.5, 100000);
    expect(sim.state.disasters.length).toBeLessThanOrEqual(DISASTER_TUNING.maxDisasters);

    const d = startDisaster(sim, 'drought', NaN, Infinity, NaN, NaN, NaN);
    for (const v of [d.x, d.y, d.radius, d.intensity, d.duration]) expect(Number.isFinite(v)).toBe(true);
    expect(d.radius).toBe(0);
    const m = startDisaster(sim, 'meteor', 5000, -100, 0, 7, 10);
    expect(m.radius).toBeGreaterThan(0);
    expect(m.intensity).toBe(1);
    expect(m.x).toBeLessThanOrEqual(sim.worldW);
    expect(m.y).toBe(0);
    const cm = sim.state.world.climateMod;
    for (let i = 0; i < cm.length; i++) if (!Number.isFinite(cm[i]) || cm[i] < 0) throw new Error(`bad climateMod ${cm[i]}`);
    expect(Object.keys(DISASTER_INFO).sort()).toEqual([...DISASTER_KINDS].sort());
  });

  it('full simulation with disasters is deterministic and NaN-free', () => {
    const scenario: ScenarioDef = {
      ...SCENARIO,
      populations: [{ x: 800, y: 500, count: 120, radius: 120, tribe: 'none' }],
    };
    const make = () => {
      const sim = Simulation.create({ scenario, seed: 21, config: { disasterRate: 2, diseaseVirulence: 1 } });
      startDisaster(sim, 'plague', 800, 500, 120, 1, 900);
      startDisaster(sim, 'meteor', 700, 450, 60, 1, 1);
      startDisaster(sim, 'drought', 900, 500, 250, 0.7, 700);
      startDisaster(sim, 'bloom', 600, 600, 150, 0.6, 500);
      startDisaster(sim, 'blight', 1000, 400, 150, 0.9, 500);
      startDisaster(sim, 'coldsnap', 0, 0, 0, 0.8, 800);
      return sim;
    };
    const a = make();
    const b = make();
    a.run(1200);
    b.run(1200);
    expect(a.hash()).toBe(b.hash());
    expect(a.state.disasters.length).toBeLessThanOrEqual(DISASTER_TUNING.maxDisasters);
    for (const ag of a.state.agents) {
      expect(Number.isFinite(ag.health) && Number.isFinite(ag.energy) && Number.isFinite(ag.virulence)).toBe(true);
    }
    const f = a.state.world.food;
    for (let i = 0; i < f.length; i++) if (!(f[i] >= 0) || !Number.isFinite(f[i])) throw new Error(`bad food ${f[i]}`);
    expect(Number.isFinite(a.state.env.tempOffset)).toBe(true);
  });
});

describe('disasters: many at one moment', () => {
  const world = (): Simulation => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 3 });
    sim.run(20);
    return sim;
  };

  it('make the world that the same ones make one after the other', () => {
    const together = world();
    const single = world();
    for (let i = 0; i < 24; i++) {
      const iv = { kind: 'disaster', disaster: DISASTER_KINDS[i % DISASTER_KINDS.length], x: 300 + i * 9, y: 300, radius: i % 5 ? 90 : 0, intensity: 0.4 + (i % 7) / 10, duration: 200 } as const;
      together.enqueue(iv);
      single.enqueue(iv);
      single.applyPending(); // the climate is worked out after each
    }
    together.applyPending();
    expect(together.state.env.tempOffset).toBeLessThan(0);
    expect(together.state.env.tempOffset).toBe(single.state.env.tempOffset);
    expect(together.state.world.climateMod).toEqual(single.state.world.climateMod);
    together.run(40);
    single.run(40);
    expect(together.hash()).toBe(single.hash());
  });

  it('do not hold the page: 1,200 across the whole map took most of a minute when each worked out the climate', () => {
    const sim = world();
    for (let i = 0; i < 1200; i++) sim.enqueue({ kind: 'disaster', disaster: 'drought', x: 0, y: 0, radius: 0, intensity: 0.7, duration: 600 });
    sim.applyPending();
    expect(sim.state.disasters).toHaveLength(DISASTER_TUNING.maxDisasters);
    expect(sim.state.events.filter((e) => / is over/.test(e.message))).toHaveLength(0); // the same goes on: nothing is over
  }, 10_000);
});
