/** Map picking: a fixed reach in screen pixels at every zoom, and zoom anchors that land on creatures. */
import { describe, expect, it } from 'vitest';
import { AgentPainter, MIN_DOT_PX } from '../src/render/agents';
import { Camera } from '../src/render/camera';
import { Motion } from '../src/render/motion';
import { PICK_PX, pickAgentAt, pickAgents, screenGapPx, zoomAnchor } from '../src/render/pick';
import type { Simulation } from '../src/sim/simulation';
import type { Agent } from '../src/sim/types';

const agent = (id: number, x: number, y: number, alive = true): Agent => ({ id, x, y, alive, age: 1000, traits: { size: 1, maturityAge: 600 } }) as unknown as Agent;

function cam(zoom: number): Camera {
  const c = new Camera();
  c.viewW = 800;
  c.viewH = 600;
  c.x = 500;
  c.y = 500;
  c.zoom = zoom;
  return c;
}

describe('pickAgents', () => {
  it('reaches PICK_PX beyond the drawn dot at any zoom, and no further', () => {
    for (const z of [0.2, 0.63, 1, 3, 12, 24]) {
      const c = cam(z);
      const a = agent(1, 500, 500);
      const s = c.worldToScreen(a.x, a.y);
      const r = Math.max(MIN_DOT_PX, 3 * z); // drawn radius of an adult of size 1
      expect(pickAgentAt(c, [a], s.x + r + PICK_PX - 0.5, s.y), `zoom ${z} inside reach`).toBe(a);
      expect(pickAgentAt(c, [a], s.x + r + PICK_PX + 0.5, s.y), `zoom ${z} outside reach`).toBeNull();
      expect(screenGapPx(c, a, s.x, s.y)).toBe(0);
    }
  });

  it('prefers the dot under the pointer, skips the dead, and lists neighbours nearest first', () => {
    const c = cam(1);
    const a = agent(1, 500, 500);
    const b = agent(2, 506, 500);
    const dead = agent(3, 500, 500, false);
    const s = c.worldToScreen(500, 500);
    expect(pickAgents(c, [b, dead, a], s.x, s.y).map((x) => x.id)).toEqual([1, 2]);
    expect(pickAgentAt(c, [dead], s.x, s.y)).toBeNull();
  });

  it('in a crowd takes the creature drawn on top, not the one whose middle is nearest', () => {
    const c = cam(4);
    const crowd = [agent(1, 500, 500), agent(2, 503, 500), agent(3, 509, 500)];
    const drawnAt = (id: number): number => [3, 1, 2].indexOf(id);
    const s = c.worldToScreen(500.5, 500); // on 1 and 2
    expect(pickAgents(c, crowd, s.x, s.y).map((a) => a.id)).toEqual([1, 2]);
    expect(pickAgents(c, crowd, s.x, s.y, undefined, undefined, undefined, drawnAt).map((a) => a.id)).toEqual([2, 1]);
    // beside the dots the nearest one still wins, wherever it is in that order
    const beside = c.worldToScreen(506.4, 503.2);
    expect(pickAgents(c, crowd, beside.x, beside.y, undefined, undefined, undefined, drawnAt)[0].id).toBe(3);
  });

  it('knows the drawing order: the last body painted at a place is on top', () => {
    const painted: number[] = [];
    const ctx = new Proxy({}, { get: (o: Record<string, unknown>, k: string) => (k === 'arc' ? (x: number) => painted.push(x) : (o[k] ?? (() => undefined))), set: (o: Record<string, unknown>, k: string, v) => ((o[k] = v), true) }) as unknown as CanvasRenderingContext2D;
    const crowd = [agent(1, 500, 500), agent(2, 503, 500), agent(3, 506, 500), agent(4, 9000, 500)].map((a, i) => ({ ...a, tribeId: [7, 5, 7, 5][i], genes: [], heading: 0, action: 'wander' }) as unknown as Agent);
    const tribe = (id: number, hue: number) => ({ id, hue, extinctTick: -1 });
    const sim = { state: { agents: crowd, tick: 1, tribes: [tribe(5, 0), tribe(7, 120)], world: { tileSize: 8 } } } as unknown as Simulation;
    const p = new AgentPainter(new Motion());
    p.collect(sim, 1, 0, 0, 1000, 1000, 10, 'tribe');
    p.draw(ctx, sim, 1, false);
    const order = [1, 2, 3].sort((a, b) => p.drawnAt(a) - p.drawnAt(b));
    expect(order).toEqual([2, 1, 3]); // tribe by tribe
    expect(painted[painted.length - 1]).toBe(506);
    expect(p.drawnAt(4)).toBe(-1); // far away: not drawn
  });
});

describe('the size of dots', () => {
  const size = (zoom: number, population: number, density = false) => {
    const p = new AgentPainter(new Motion());
    p.sizeDots(zoom, population, density);
    return { r: p.minDot, line: p.dotLine, area: Math.PI * (p.minDot + p.dotLine) ** 2 };
  };
  it('is the full one on a computer, and for a few creatures anywhere', () => {
    for (const [z, n] of [[0.4, 1000], [1.5, 1000], [0.24, 60]]) expect(size(z, n)).toMatchObject({ r: MIN_DOT_PX, line: 1.1 });
  });
  it('shrinks with the outline where a crowd shares the small map of a phone, so that it does not become one blob', () => {
    const phone = size(0.24, 1000);
    // a creature in a dense camp has about 18 square px to itself there
    expect(phone.area).toBeLessThan(10);
    expect(phone.r).toBeGreaterThan(3 * phone.line); // its color counts, not the outline
    expect(size(0.24, 400).area).toBeGreaterThan(phone.area);
    expect(size(0.3, 1000).area).toBeGreaterThan(phone.area);
    // the density layer never gets bigger dots than the plain map
    expect(size(0.24, 1000, true).area).toBeLessThan(phone.area);
  });
});

describe('zoomAnchor', () => {
  const rect = { x0: 0, y0: 0, x1: 800, y1: 600 };
  it('uses the selected creature when it is on screen', () => {
    const c = cam(1);
    const f = agent(9, 300, 300);
    const p = zoomAnchor(c, [f, agent(1, 500, 500)], f, rect)!;
    expect(p.sx).toBeCloseTo(c.worldToScreen(300, 300).x);
  });
  it('keeps the centre when creatures are near it, else picks the densest group', () => {
    const c = cam(1);
    expect(zoomAnchor(c, [agent(1, 505, 505)], undefined, rect)).toEqual({ sx: 400, sy: 300 });
    const group = [agent(1, 250, 300), agent(2, 255, 302), agent(3, 260, 298), agent(4, 700, 700)];
    const p = zoomAnchor(c, group, undefined, rect)!;
    const g = c.worldToScreen(255, 300);
    expect(Math.hypot(p.sx - g.x, p.sy - g.y)).toBeLessThan(10);
  });
  it('returns null when no creature is on screen', () => {
    expect(zoomAnchor(cam(4), [agent(1, 0, 0)], undefined, rect)).toBeNull();
  });
});
