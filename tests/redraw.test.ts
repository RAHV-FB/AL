/** When the map is drawn anew: the real renderer on a canvas that only counts (tests/fake-canvas.ts). */
import { beforeEach, describe, expect, it } from 'vitest';
import { Renderer, type ViewOptions } from '../src/render/renderer';
import { getScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { TERRAIN } from '../src/sim/types';
import { FakeCanvas, fakeDom } from './fake-canvas';
import { NIGHT_WASH, PAL } from '../src/render/colors';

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

describe('steady light', () => {
  /** Opacity of the night over the map in the last frame (0: none drawn). */
  const night = (canvas: FakeCanvas): number => {
    const from = canvas.context.fills.lastIndexOf(PAL.bg);
    const wash = canvas.context.fills.slice(from).find((f) => f.startsWith(`rgba(${NIGHT_WASH.slice(0, 3).join()},`));
    return wash ? Number(wash.slice(0, -1).split(',')[3]) : 0;
  };

  it('follows day and night, unless asked for steady light: then only ever lighter, within half a second', () => {
    const { canvas, sim, view, frames } = setup(0);
    const at = (daylight: number): number => {
      sim.state.env.daylight = daylight;
      frames(1);
      return night(canvas);
    };
    expect(at(1)).toBe(0);
    expect(at(0)).toBeCloseTo(NIGHT_WASH[3], 2);
    // 64x: day and night swing about three times a second
    view.steadyLight = true;
    let last = NIGHT_WASH[3];
    for (let i = 0; i < 90; i++) {
      const now = at(0.5 + 0.5 * Math.cos((i / 20) * 2 * Math.PI + Math.PI));
      expect(now).toBeLessThanOrEqual(last);
      if (i >= 31) expect(now).toBe(0);
      last = now;
    }
    // back at 1x in the middle of a night: it darkens again step by step
    view.steadyLight = false;
    const steps = Array.from({ length: 40 }, () => at(0));
    expect(steps[5]).toBeGreaterThan(0);
    expect(steps[5]).toBeLessThan(0.2);
    expect(steps[39]).toBeCloseTo(NIGHT_WASH[3], 2);
  });

  it('is there from the first frame when asked for from the start', () => {
    const { canvas, sim, frames } = setup(0, { steadyLight: true });
    sim.state.env.daylight = 0;
    frames(1);
    expect(night(canvas)).toBe(0);
  });
});
