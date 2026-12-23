// Where the map opens: all of it on a wide window, a close view of the liveliest place on a phone held upright.
import { describe, expect, it } from 'vitest';
import { openingView, type View } from '../src/ui/openview';
import { setMyTribe } from '../src/ui/mytribe';
import { partOnScreen } from '../src/ui/where';
import { SCENARIOS } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { NONE } from '../src/sim/types';

const PHONES: [number, number][] = [[320, 470], [360, 542], [390, 566], [430, 642]];
const world = (id: string) => Simulation.create({ scenario: SCENARIOS.find((s) => s.id === id)!, seed: 12345 });
const size = (sim: Simulation, id: number) => sim.state.agents.filter((a) => a.alive && a.tribeId === id).length;
/** Share of the creatures `of` that are on screen in this view. */
const seen = (sim: Simulation, v: View, w: number, h: number, of: (tribe: number) => boolean = () => true) => {
  const all = sim.state.agents.filter((a) => a.alive && of(a.tribeId));
  return all.filter((a) => Math.abs(a.x - v.x) * v.zoom <= w / 2 && Math.abs(a.y - v.y) * v.zoom <= h / 2).length / all.length;
};

describe('the view a world opens with', () => {
  it('is all of it where that fills the window: computers, tablets and phones on their side', () => {
    const sim = world('eden');
    for (const [w, h] of [[1026, 720], [1440, 850], [704, 712], [844, 334], [667, 275], [590, 464]]) expect(openingView(sim, w, h), `${w}x${h}`).toBeNull();
  });

  it('fills the height of an upright phone and shows the largest camp up close', () => {
    for (const s of SCENARIOS) {
      const sim = Simulation.create({ scenario: s, seed: 12345 });
      for (const [w, h] of PHONES) {
        const v = openingView(sim, w, h)!;
        expect(v, `${s.id} ${w}x${h}`).not.toBeNull();
        expect(v.zoom).toBeGreaterThanOrEqual(1);
        expect(v.zoom).toBeLessThanOrEqual(Math.max(1.6, h / sim.worldH));
        // no empty space beyond the edge of the world
        expect(v.x - w / 2 / v.zoom).toBeGreaterThanOrEqual(-1e-6);
        expect(v.x + w / 2 / v.zoom).toBeLessThanOrEqual(sim.worldW + 1e-6);
        expect(v.y - h / 2 / v.zoom).toBeGreaterThanOrEqual(-1e-6);
        expect(v.y + h / 2 / v.zoom).toBeLessThanOrEqual(sim.worldH + 1e-6);
        const tribes = sim.state.tribes.filter((t) => size(sim, t.id) > 0).sort((p, q) => size(sim, q.id) - size(sim, p.id));
        if (tribes.length) expect(Math.max(...tribes.filter((t) => size(sim, t.id) === size(sim, tribes[0].id)).map((t) => seen(sim, v, w, h, (id) => id === t.id))), `${s.id} ${w}x${h}`).toBeGreaterThan(0.6);
        else expect(seen(sim, v, w, h), `${s.id} ${w}x${h}`).toBeGreaterThan(0.05);
      }
    }
  });

  it("goes to the user's own tribe, however small", () => {
    const sim = world('eden');
    const small = sim.state.tribes.filter((t) => size(sim, t.id) > 0).sort((p, q) => size(sim, p.id) - size(sim, q.id))[0];
    setMyTribe(sim, small.id);
    expect(seen(sim, openingView(sim, 390, 566)!, 390, 566, (id) => id === small.id)).toBeGreaterThan(0.6);
  });

  it('goes to the thickest crowd where there are no tribes, and does not mind an empty world', () => {
    const sim = world('eden');
    for (const a of sim.state.agents) a.tribeId = NONE;
    const v = openingView(sim, 390, 566)!;
    expect(seen(sim, v, 390, 566)).toBeGreaterThan(0.15);
    sim.state.agents.length = 0;
    const e = openingView(sim, 390, 566)!;
    expect([e.x, e.y]).toEqual([sim.worldW / 2, sim.worldH / 2]);
  });
});

describe('the tiny map on the button that shows the whole map', () => {
  const at = (x: number, y: number, zoom: number, viewW = 390, viewH = 566) => partOnScreen({ x, y, zoom, viewW, viewH }, 1600, 1000, 24, 15);

  it('is all bright while the whole map shows, and marks the part on screen', () => {
    expect(at(800, 500, 0.24)).toEqual({ x: 0, y: 0, w: 24, h: 15 });
    const b = at(400, 500, 1);
    expect(b.w).toBeCloseTo((390 / 1600) * 24, 5);
    expect(b.h).toBeCloseTo((566 / 1000) * 15, 5);
    expect(b.x + b.w / 2).toBeCloseTo(6, 5);
    expect(b.y + b.h / 2).toBeCloseTo(7.5, 5);
  });

  it('stays large enough to see and inside its frame, also at the edge of the world', () => {
    for (const [x, y] of [[0, 0], [1600, 1000], [1600, 0], [800, 990]]) {
      const b = at(x, y, 12);
      expect(Math.min(b.w, b.h)).toBeGreaterThanOrEqual(5);
      expect(Math.min(b.x, b.y)).toBeGreaterThanOrEqual(0);
      expect(b.x + b.w).toBeLessThanOrEqual(24);
      expect(b.y + b.h).toBeLessThanOrEqual(15);
    }
  });
});
