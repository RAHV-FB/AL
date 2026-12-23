/** When the map is drawn anew: the real renderer on a canvas that only counts (tests/fake-canvas.ts). */
import { beforeEach, describe, expect, it } from 'vitest';
import { Renderer, type ViewOptions } from '../src/render/renderer';
import { getScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { TERRAIN } from '../src/sim/types';
import { FakeCanvas, fakeDom } from './fake-canvas';

const VIEW: ViewOptions = { overlay: 'none', showCamps: true, showTrails: true, showVision: false, showRelations: false, showLabels: true, selectedId: -1 } as unknown as ViewOptions;

function setup(ticks = 60, view: Partial<ViewOptions> = {}) {
  const canvas = new FakeCanvas(800, 600);
  const renderer = new Renderer(canvas as unknown as HTMLCanvasElement);
  const sim = Simulation.create({ scenario: getScenario('eden'), seed: 42 });
  sim.run(ticks);
  renderer.resize();
  renderer.camera.setWorld(sim.worldW, sim.worldH);
  renderer.camera.fit(sim.worldW, sim.worldH);
  const v = { ...VIEW, ...view };
  let t = 1000;
  /** `n` frames at 60 Hz. */
  const frames = (n: number): void => {
    for (let i = 0; i < n; i++) renderer.render(sim, v, (t += 1000 / 60));
  };
  return { canvas, renderer, sim, view: v, frames };
}

/** A grassy tile with plenty of food, away from the edge. */
function richTile(sim: Simulation): number {
  const w = sim.state.world;
  let best = -1;
  for (let i = 0; i < w.food.length; i++) if (w.terrain[i] === TERRAIN.Grass && (best < 0 || w.food[i] > w.food[best])) best = i;
  return best;
}

beforeEach(() => void fakeDom());

describe('edits made while paused', () => {
  it('show on the ground, the data layer and the minimap without a tick', () => {
    const { renderer, sim, frames } = setup(60, { overlay: 'food' });
    frames(40);
    const parts = renderer as unknown as { terrain: { groundImg: ImageData }; overlays: { tileImg: ImageData }; minimap: { ctx: { ops: number } } };
    const i = richTile(sim);
    const W = sim.state.world.width;
    const tile = sim.state.world.tileSize;
    const ground = () => [...parts.terrain.groundImg.data.slice(i * 4, i * 4 + 3)].join();
    const layer = () => [...parts.overlays.tileImg.data.slice(i * 4, i * 4 + 4)].join();
    const before = { ground: ground(), layer: layer(), mini: parts.minimap.ctx.ops, tick: sim.tick };
    frames(9);
    expect(parts.minimap.ctx.ops).toBe(before.mini); // nothing to redraw yet
    sim.enqueue({ kind: 'removeFood', x: ((i % W) + 0.5) * tile, y: (Math.floor(i / W) + 0.5) * tile, radius: 30 });
    sim.applyPending();
    renderer.invalidate();
    frames(1);
    expect(sim.tick).toBe(before.tick);
    expect(sim.state.world.food[i]).toBe(0);
    expect(ground()).not.toBe(before.ground);
    expect(layer()).not.toBe(before.layer);
    expect(parts.minimap.ctx.ops).toBeGreaterThan(before.mini);
  });
});
