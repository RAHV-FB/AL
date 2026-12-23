/** Map picking: a fixed reach in screen pixels at every zoom, and zoom anchors that land on creatures. */
import { describe, expect, it } from 'vitest';
import { MIN_DOT_PX } from '../src/render/agents';
import { Camera } from '../src/render/camera';
import { PICK_PX, pickAgentAt, pickAgents, screenGapPx, zoomAnchor } from '../src/render/pick';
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
