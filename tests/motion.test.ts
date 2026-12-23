/** Drawn places between two ticks (src/render/motion.ts): creatures glide, and nothing about the simulation changes. */
import { describe, expect, it } from 'vitest';
import { Camera } from '../src/render/camera';
import { Motion } from '../src/render/motion';
import { pickAgentAt, screenGapPx, zoomAnchor } from '../src/render/pick';
import { getScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import type { Agent } from '../src/sim/types';

const agent = (id: number, x: number, y: number, heading = 0): Agent => ({ id, x, y, heading, alive: true, age: 1000, traits: { size: 1, maturityAge: 600 } }) as unknown as Agent;

/** The few parts of a simulation that Motion reads. */
function stub(agents: Agent[], tick = 10): Simulation {
  const s = { state: { agents, world: { tileSize: 8 } }, tick };
  return s as unknown as Simulation;
}
const advance = (sim: Simulation, move: () => void): void => {
  move();
  (sim as unknown as { tick: number }).tick++;
};
const place = (m: Motion, a: Agent): [number, number] => [m.x(a), m.y(a)];

describe('Motion', () => {
  it('draws a creature between its last two places, as far along as the tick', () => {
    const a = agent(1, 100, 50);
    const sim = stub([a]);
    const m = new Motion();
    m.capture(sim);
    advance(sim, () => ((a.x = 104), (a.y = 48)));
    m.pose(sim, 0);
    expect(place(m, a)).toEqual([100, 50]);
    m.pose(sim, 0.25);
    expect(place(m, a)).toEqual([101, 49.5]);
    m.pose(sim, 1);
    expect(place(m, a)).toEqual([104, 48]);
    // a part outside 0 to 1 (a late frame) never overshoots
    m.pose(sim, 1.7);
    expect(place(m, a)).toEqual([104, 48]);
  });

  it('turns the short way round', () => {
    const a = agent(1, 0, 0, Math.PI - 0.1);
    const sim = stub([a]);
    const m = new Motion();
    m.capture(sim);
    advance(sim, () => (a.heading = -Math.PI + 0.1));
    m.pose(sim, 0.5);
    expect(Math.cos(m.hs[0])).toBeCloseTo(-1, 9);
    // a heading that is not a number still gives one that can be drawn
    a.heading = NaN;
    m.pose(sim, 0.5);
    expect(Number.isFinite(m.hs[0])).toBe(true);
    m.pose(sim, 1);
    expect(m.hs[0]).toBe(0);
  });

  it('keeps everyone matched when creatures die and are born, and draws the newborn where it is', () => {
    const [a, b, c] = [agent(1, 10, 0), agent(2, 20, 0), agent(5, 30, 0)];
    const list = [a, b, c];
    const sim = stub(list);
    const m = new Motion();
    m.capture(sim);
    const d = agent(9, 40, 0);
    advance(sim, () => {
      a.x = 12;
      c.x = 32;
      list.splice(1, 1); // b died
      list.push(d);
    });
    m.pose(sim, 0.5);
    expect([m.x(a), m.x(c), m.x(d)]).toEqual([11, 31, 40]);
    expect([...m.xs.slice(0, 3)]).toEqual([11, 31, 40]);
    // one that is no longer in the list is where it was last
    expect(m.x(b)).toBe(20);
  });

  it('does not slide a creature that was moved more than 3 tiles', () => {
    const a = agent(1, 0, 0);
    const b = agent(2, 0, 0);
    const sim = stub([a, b]);
    const m = new Motion();
    m.capture(sim);
    advance(sim, () => ((a.x = 25), (b.x = 23)));
    m.pose(sim, 0.5);
    expect([m.x(a), m.x(b)]).toEqual([25, 11.5]);
  });

  it('draws everyone where they are when the last tick was not captured, or belongs to another world', () => {
    const a = agent(1, 100, 0);
    const sim = stub([a]);
    const m = new Motion();
    m.pose(sim, 0.5);
    expect(m.x(a)).toBe(100);
    m.capture(sim);
    advance(sim, () => (a.x = 104));
    advance(sim, () => (a.x = 108)); // a tick run elsewhere
    m.pose(sim, 0.5);
    expect(m.x(a)).toBe(108);
    // an undo or a loaded world: another simulation object, at the tick that would have come next
    m.capture(sim);
    const back = agent(1, 60, 0);
    const other = stub([back], sim.tick + 1);
    m.pose(other, 0.5);
    expect(m.x(back)).toBe(60);
    // and a tick without a pose never shows places of the tick before
    m.capture(other);
    advance(other, () => (back.x = 64));
    expect(m.sync(other).x(back)).toBe(64);
  });

  it('is what clicks, hover and the zoom buttons go by', () => {
    const a = agent(1, 500, 500);
    const sim = stub([a]);
    const m = new Motion();
    m.capture(sim);
    advance(sim, () => (a.x = 520));
    m.pose(sim, 0);
    const c = new Camera();
    c.viewW = 800;
    c.viewH = 600;
    c.x = 500;
    c.y = 500;
    c.zoom = 10;
    const list = sim.state.agents;
    expect(pickAgentAt(c, list, 400, 300, undefined, m)).toBe(a);
    expect(pickAgentAt(c, list, 600, 300, undefined, m)).toBeNull();
    expect(screenGapPx(c, a, 400, 300, m)).toBe(0);
    expect(zoomAnchor(c, list, a, { x0: 0, y0: 0, x1: 800, y1: 600 }, m)).toEqual({ sx: 400, sy: 300 });
  });

  it('follows a real world tick by tick without changing it', () => {
    const make = (): Simulation => Simulation.create({ scenario: getScenario('eden'), seed: 42 });
    const plain = make();
    const sim = make();
    const m = new Motion();
    let glided = 0;
    let wrong = 0;
    for (let t = 0; t < 120; t++) {
      const before = new Map(sim.state.agents.map((a) => [a.id, a.x]));
      m.capture(sim);
      sim.step();
      plain.step();
      m.pose(sim, 0.5);
      sim.state.agents.forEach((a, i) => {
        const p = before.get(a.id);
        const x = p === undefined || Math.abs(a.x - p) > 24 ? a.x : (a.x + p) / 2;
        if (p !== undefined && p !== a.x) glided++;
        if (Math.abs(m.xs[i] - x) > 1e-9 || m.x(a) !== m.xs[i]) wrong++;
      });
    }
    expect(wrong).toBe(0);
    expect(glided).toBeGreaterThan(1000);
    expect(sim.hash()).toBe(plain.hash());
  });
});
