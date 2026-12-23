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

describe('marks and names close up', () => {
  /** A close look at two creatures and nobody else. `strokes`: widths of the marks drawn since it was last emptied, `texts`: what was written. */
  function closeUp(sim: Simulation, view: Partial<ViewOptions> = {}) {
    const { canvas, renderer, view: v } = setup(0, view);
    const [a, b] = (sim.state.agents = sim.state.agents.slice(0, 2));
    a.action = b.action = 'idle';
    const strokes: number[] = [];
    const texts: string[] = [];
    const ctx = canvas.context as unknown as { lineWidth: number; stroke: (path?: object) => void; fillText: (text: string) => void };
    ctx.stroke = (path) => void (path && strokes.push(ctx.lineWidth));
    ctx.fillText = (text) => void texts.push(text);
    let t = 5000;
    const look = (n = 1): void => {
      for (let i = 0; i < n; i++) {
        strokes.length = texts.length = 0;
        renderer.invalidate();
        renderer.render(sim, v, (t += 1000 / 60));
      }
    };
    return { renderer, view: v, a, b, strokes, texts, look };
  }

  it('a sleeper has its moon while the map is light, and not when the days fly by', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 42 });
    const { renderer, view, a, strokes, look } = closeUp(sim);
    a.action = 'rest';
    renderer.camera.setZoom(5, false);
    Object.assign(renderer.camera, { x: a.x, y: a.y });
    /** Only the marks of what a creature does have an outline of this width. */
    const moon = (): boolean => (look(40), strokes.includes(3.4));
    sim.state.env.daylight = 1;
    expect(moon()).toBe(true);
    sim.state.env.daylight = 0;
    expect(moon()).toBe(false); // the dark map says it
    view.steadyLight = true;
    expect(moon()).toBe(true); // night on a light map
    view.daysFlyBy = true;
    expect(moon()).toBe(false);
    sim.state.env.daylight = 1;
    expect(moon()).toBe(false);
  });

  it('in a crowd a name is written only where it covers nobody, unless it is a favorite', () => {
    const sim = Simulation.create({ scenario: getScenario('eden'), seed: 42 });
    const { renderer, a, b, texts, look } = closeUp(sim, { showCamps: false });
    Object.assign(a, { x: 500, y: 400, name: 'Above' });
    Object.assign(b, { x: 500, y: 405, name: 'Below' }); // stands where the other name would be
    renderer.camera.setZoom(5, false);
    Object.assign(renderer.camera, { x: 500, y: 400 });
    look(2);
    expect(texts).toEqual(['Below']);
    sim.state.favorites = [a.id];
    look(2);
    expect(texts).toContain('Above');
  });

  it('no name of a creature covers the hut of a camp', () => {
    const sim = Simulation.create({ scenario: getScenario('two-civs'), seed: 42 });
    const { renderer, view, a, b, texts, look } = closeUp(sim);
    const home = sim.state.tribes[0];
    Object.assign(a, { x: home.homeX, y: home.homeY - 5, name: 'Overhut' }); // its name would be written on the hut
    Object.assign(b, { x: home.homeX + 40, y: home.homeY - 30, name: 'Faraway' });
    renderer.camera.setZoom(5, false);
    Object.assign(renderer.camera, { x: home.homeX, y: home.homeY });
    look(2);
    expect(texts).toContain('Faraway');
    expect(texts).not.toContain('Overhut');
    view.showCamps = false; // no huts on the map
    look(2);
    expect(texts).toContain('Overhut');
  });
});

describe('a picture to keep', () => {
  it('has all of its ground in the one frame it gets, day or night, and leaves the ground and the trail of the map alone', () => {
    const { renderer, sim, view } = setup(60, { selectedId: 1 });
    const parts = renderer as unknown as { terrain: { busy: boolean; reset(): void }; trailLen: number; drawNight(...a: unknown[]): number };
    let nights = 0;
    const night = parts.drawNight.bind(renderer);
    parts.drawNight = (...a) => (nights++, night(...a));
    renderer.camera.setZoom(2, false);
    Object.assign(renderer.camera, { x: 800, y: 500 });
    renderer.render(sim, view, 1000);
    expect(parts.terrain.busy).toBe(true); // on screen it comes a little at a time
    for (let i = 0; i < 9; i++) (sim.step(), renderer.render(sim, view, 1020 + i * 20));
    const trail = parts.trailLen;
    expect(trail).toBeGreaterThan(0);
    let resets = 0;
    parts.terrain.reset = () => void resets++;
    nights = 0;
    renderer.camera.setZoom(5, false);
    renderer.render(sim, { ...view, picture: true }, 1300);
    expect({ busy: parts.terrain.busy, resets, nights, trail: parts.trailLen }).toEqual({ busy: false, resets: 0, nights: 0, trail });
  });
});

describe('signs of disasters on the map', () => {
  it('cover no camp, no tribe name, no favorite and not the selected creature, at any zoom', () => {
    const { renderer, sim, view } = setup(0);
    const homes = sim.state.tribes.slice(0, 3);
    const kinds = ['plague', 'blight', 'coldsnap'] as const;
    homes.forEach((t, i) => sim.enqueue({ kind: 'disaster', disaster: kinds[i], x: t.homeX, y: t.homeY, radius: 60 + 30 * i, intensity: 0.5, duration: 900 }));
    sim.enqueue({ kind: 'disaster', disaster: 'drought', x: 0, y: 0, radius: 0, intensity: 0.5, duration: 900 });
    sim.run(3);
    sim.state.favorites = sim.state.agents.filter((_, i) => i % 9 === 0).map((a) => a.id);
    view.selectedId = sim.state.agents[4].id;
    type Box = [number, number, number, number];
    const parts = renderer as unknown as { painter: { around(...a: unknown[]): void; reserve(...b: Box): boolean }; campLabels: { spots: { x0: number; y0: number; x1: number; y1: number }[] } };
    const { painter, campLabels } = parts;
    let signs: Box[] | null = null;
    let boxes: Box[] = [];
    const around = painter.around.bind(painter);
    const reserve = painter.reserve.bind(painter);
    painter.around = (...a) => {
      const place = a.pop() as () => void;
      around(...a, () => (void (signs = boxes = []), place(), (signs = null)));
    };
    painter.reserve = (...b) => reserve(...b) && (signs?.push(b), true);
    const cam = renderer.camera;
    let seen = 0;
    let t = 1000;
    for (const [w, h] of [[390, 500], [800, 600]])
      for (const zoom of [0.24, 0.6, 1.6, 4])
        for (const home of homes) {
          Object.assign(cam, { viewW: w, viewH: h });
          cam.setZoom(zoom, false);
          Object.assign(cam, { x: home.homeX, y: home.homeY });
          renderer.render(sim, view, (t += 5000));
          const at = (id: number): Box => {
            const a = sim.getAgent(id)!;
            const [x, y] = [(a.x - cam.x) * cam.zoom + w / 2, (a.y - cam.y) * cam.zoom + h / 2];
            return [x - 8, y - 8, x + 2, y + 2]; // its middle, and its star
          };
          const keep = [...campLabels.spots.map((s): Box => [s.x0, s.y0, s.x1, s.y1]), ...[view.selectedId, ...sim.state.favorites].map(at)];
          for (const s of boxes) {
            const hit = keep.find((b) => s[0] < b[2] && s[2] > b[0] && s[1] < b[3] && s[3] > b[1]);
            expect(hit, `${w} px, zoom ${zoom}: a sign at ${s.map(Math.round)}`).toBeUndefined();
            expect(s[0] >= 0 && s[1] >= 0 && s[2] <= w && s[3] <= h, `${w} px, zoom ${zoom}: a sign at ${s.map(Math.round)}`).toBe(true);
          }
          seen += boxes.length;
        }
    expect(seen).toBeGreaterThan(24); // one at least in every view
  });
});

describe('a world that stands still', () => {
  /** A paused world whose picture is complete. */
  const still = (view: Partial<ViewOptions> = {}) => {
    const s = setup(60, view);
    s.frames(200);
    /** Frames drawn during the next `n`. */
    const drawn = (n: number): number => {
      const d = s.renderer.stats.drawn;
      s.frames(n);
      return s.renderer.stats.drawn - d;
    };
    return { ...s, drawn };
  };

  it('is drawn once a second only', () => {
    for (const overlay of ['none', 'food', 'territory', 'density', 'gene'] as const) {
      const { canvas, drawn } = still({ overlay });
      const ops = canvas.context.ops;
      const n = drawn(600);
      expect(n, overlay).toBeGreaterThanOrEqual(9);
      expect(n, overlay).toBeLessThanOrEqual(11);
      expect(canvas.context.ops).toBeGreaterThan(ops);
      expect(drawn(20), overlay).toBeLessThanOrEqual(1);
    }
  });

  it('is drawn at the next frame after anything a frame shows has changed', () => {
    const { canvas, renderer, sim, view, drawn } = still();
    const id = sim.state.agents[5].id;
    const changes: Record<string, () => void> = {
      hover: () => (view.hoverId = id),
      selection: () => (view.selectedId = id),
      'a layer': () => (view.overlay = 'food'),
      'an option': () => (view.showVision = true),
      'the brush appears': () => (view.brush = { x: 500, y: 500, radius: 40, color: '#fff' }),
      'the brush moves': () => (view.brush!.x = 510),
      'room taken by panels': () => (view.insets = { top: 0, right: 300, bottom: 0, left: 0 }),
      'more room taken': () => (view.insets!.right = 320),
      'controls over the map': () => (view.covers = [0, 0, 120, 60]),
      'other controls': () => (view.covers = [0, 0, 120, 90]),
      'the camera moves': () => renderer.camera.panBy(3, 0),
      'the canvas changes size': () => (canvas.width = 790),
      'a favorite': () => (sim.state.favorites = [id]),
      'a tick': () => sim.step(),
      'an edit without a tick': () => renderer.invalidate(),
    };
    for (const [what, change] of Object.entries(changes)) {
      drawn(200);
      change();
      expect(drawn(1), what).toBe(1);
    }
    // a zoom glides on for a while
    drawn(200);
    renderer.camera.setZoom(renderer.camera.zoom * 2);
    expect(drawn(12)).toBe(12);
  });

  it('is drawn while a disaster mark fades in or out, and while creatures finish their step', () => {
    const { renderer, sim, drawn, view, frames } = still();
    renderer.motion.capture(sim);
    sim.step();
    for (let i = 0; i <= 10; i++) {
      renderer.motion.pose(sim, i / 10);
      expect(drawn(1)).toBe(1);
    }
    drawn(200);
    sim.enqueue({ kind: 'disaster', disaster: 'meteor', x: 700, y: 500, radius: 60, intensity: 1, duration: 1 });
    sim.applyPending();
    renderer.invalidate();
    expect(drawn(300)).toBe(300); // the crater glows and cools for about 7 s
    drawn(300);
    expect(drawn(120)).toBeLessThanOrEqual(3);
    // steady light comes in gradually
    view.steadyLight = true;
    expect(drawn(30)).toBe(30);
    frames(200);
  });

  it('is drawn while a death fades, and while a place is pointed out', () => {
    const { renderer, sim, drawn } = still();
    sim.enqueue({ kind: 'killAgent', id: sim.state.agents[3].id });
    sim.applyPending();
    renderer.invalidate();
    expect(drawn(1)).toBe(1);
    expect(renderer.marks.count('death')).toBe(1);
    expect(drawn(80)).toBe(80); // 1.3 s
    drawn(80);
    expect(renderer.marks.count('death')).toBe(0);
    expect(drawn(60)).toBeLessThanOrEqual(2);
    renderer.marks.ping(700, 500);
    expect(drawn(130)).toBe(130); // 2.2 s
    drawn(80);
    expect(drawn(60)).toBeLessThanOrEqual(2);
  });

  it('is drawn while food falls and while a healed creature glows', () => {
    const { renderer, sim, frames, drawn } = still();
    // times on the clock of the frames, which setup() starts at 1,000 ms
    const now = (renderer as unknown as { lastTime: number }).lastTime;
    renderer.care.food(sim.worldW / 2, sim.worldH / 2, 60, now);
    expect(drawn(140)).toBe(140); // 2.3 seconds
    frames(80);
    expect(drawn(50)).toBeLessThanOrEqual(1);
    renderer.care.heal(sim.state.agents[3].id, (renderer as unknown as { lastTime: number }).lastTime);
    expect(drawn(88)).toBe(88); // 1.5 seconds
    frames(80);
    expect(drawn(50)).toBeLessThanOrEqual(1);
  });

  it('is drawn at once when the page comes back after a while', () => {
    const { renderer, sim, view, drawn } = still();
    drawn(1);
    const d = renderer.stats.drawn;
    renderer.render(sim, view, 1e7);
    expect(renderer.stats.drawn).toBe(d + 1);
  });
});

describe('the first frame of another world (start, load, undo)', () => {
  it('has its own season on the ground and its own creatures on the minimap', () => {
    const { renderer, view, frames } = setup(60);
    const parts = renderer as unknown as { terrain: { groundImg: ImageData; palVer: number; overview: { pal: number; row: number } }; minimap: { ctx: { ops: number } } };
    frames(5); // the minimap was drawn in the first of these: its next turn would be in five frames
    const other = Simulation.create({ scenario: getScenario('eden'), seed: 43 });
    Object.assign(other.state.env, { season: 3, seasonProgress: 0.3 });
    const mini = parts.minimap.ctx.ops;
    renderer.render(other, view, 1200);
    expect(parts.minimap.ctx.ops).toBeGreaterThan(mini);
    expect(parts.terrain.overview).toMatchObject({ pal: parts.terrain.palVer, row: -1 });
    const first = parts.terrain.groundImg.data.slice();
    for (let i = 1; i <= 60; i++) renderer.render(other, view, 1200 + i * 17);
    expect(parts.terrain.groundImg.data).toEqual(first);
  });
});

describe('the ground while the view stands still', () => {
  it('is copied from the frame before, and painted again as soon as the ground, the view or the world is another', () => {
    const { canvas, renderer, sim, view, frames } = setup(60);
    const layer = (renderer as unknown as { terrain: { overview: { canvas: object }; still: { canvas: object } } }).terrain;
    /** From now on, note what is drawn onto a canvas. The result returns the pictures since it was last asked. */
    const watch = (context: object): (() => object[]) => {
      let drawn: object[] = [];
      (context as { drawImage: unknown }).drawImage = (picture: object) => void drawn.push(picture);
      return () => drawn.splice(0);
    };
    frames(2);
    const map = watch(canvas.context);
    const kept = watch(layer.still);

    frames(3);
    expect(map().filter((c) => c === layer.still.canvas)).toHaveLength(3);
    expect(kept()).toEqual([]);

    const i = richTile(sim);
    const { width, tileSize } = sim.state.world;
    sim.enqueue({ kind: 'removeFood', x: ((i % width) + 0.5) * tileSize, y: (Math.floor(i / width) + 0.5) * tileSize, radius: 30 });
    sim.applyPending();
    renderer.invalidate();
    frames(1);
    expect(kept()).toEqual([layer.overview.canvas]);

    renderer.camera.x += 5;
    map();
    frames(1);
    expect(map()).toContain(layer.overview.canvas);
    expect(map()).not.toContain(layer.still.canvas);

    frames(3);
    const old = layer.overview.canvas;
    kept();
    renderer.render(Simulation.create({ scenario: getScenario('eden'), seed: 43 }), view, 3000);
    expect(layer.overview.canvas).not.toBe(old);
    expect(kept()).toEqual([layer.overview.canvas]);
  });
});

describe('a new season', () => {
  it('changes the colors of the whole screen at once, and only when they differ', () => {
    const { renderer, sim, frames } = setup(0);
    interface Chunk { used: number; pal: number }
    const ground = (renderer as unknown as { terrain: { chunks: Map<number, Chunk>; frame: number; palVer: number } }).terrain;
    /** The palettes on screen in the last frame. */
    const shown = (): number[] => [...new Set([...ground.chunks.values()].filter((c) => c.used === ground.frame && c.pal >= 0).map((c) => c.pal))];
    const env = sim.state.env;
    renderer.camera.setZoom(3, false);
    env.season = 1;
    env.seasonProgress = 0.3;
    frames(150);
    const summer = ground.palVer;
    expect(ground.chunks.size).toBeGreaterThan(4);
    expect(shown()).toEqual([summer]);
    // summer ends: autumn colors, painted over several frames
    env.seasonProgress = 0.99;
    renderer.invalidate();
    let waiting = 0;
    for (let i = 0; i < 150; i++) {
      frames(1);
      expect(shown()).toHaveLength(1);
      if (ground.palVer !== summer && shown()[0] === summer) waiting++;
    }
    expect(waiting).toBeGreaterThan(3);
    expect(ground.palVer).toBe(summer + 1);
    expect(shown()).toEqual([summer + 1]);
    // autumn begins, in the colors already there
    env.season = 2;
    env.seasonProgress = 0;
    renderer.invalidate();
    frames(20);
    expect(ground.palVer).toBe(summer + 1);
  });
});
