/** What two parts of a page, or a page and its picture, say about the same moment: it must be the same. */
import { beforeEach, describe, expect, it } from 'vitest';
import { Renderer, type ViewOptions } from '../src/render/renderer';
import { getScenario } from '../src/sim/presets';
import { Simulation } from '../src/sim/simulation';
import { takeMap } from '../src/ui/moment';
import { markSent } from '../src/ui/sender';
import { buildStory, headlineNow } from '../src/ui/story-data';
import { FakeCanvas, fakeDom } from './fake-canvas';

beforeEach(() => void fakeDom());

const start = (): Simulation => Simulation.create({ scenario: getScenario('two-civs'), seed: 7, config: { disasterRate: 0, dayLength: 120, maxAgents: 260 } });
const meteor = (sim: Simulation, k = 0, radius = 110): void => {
  const t = sim.state.tribes[k];
  sim.enqueue({ kind: 'disaster', disaster: 'meteor', x: t.homeX, y: t.homeY, radius, intensity: 1, duration: 1 });
};

describe('one moment, told twice', () => {
  it('the headline and "What you did" count the same creatures before a meteor', () => {
    const sim = start();
    sim.run(182); // between two counts of the population
    const counted = sim.population;
    const { homeX: x, homeY: y } = sim.state.tribes[1];
    sim.enqueue({ kind: 'remove', x, y, radius: 90 });
    sim.run(2);
    const alive = sim.population;
    expect(alive).toBeLessThan(counted - 5);
    meteor(sim);
    sim.run(125);
    const s = buildStory(sim);
    expect(s.you.join(' ')).toContain(`There were ${alive} creatures just before`);
    expect(s.headline).toMatch(new RegExp(`It killed \\d+ of ${alive} creatures\\.`));
  });

  it('of two meteors in one moment the second finds those whom the first left alive, in the headline too', () => {
    const sim = start();
    sim.run(200);
    meteor(sim, 0);
    meteor(sim, 1);
    sim.run(125);
    const s = buildStory(sim);
    const [, killed, of] = /It killed (\d+) of (\d+) creatures\./.exec(s.headline)!;
    expect(s.you.find((l) => l.includes(`It killed ${killed} creatures`))).toContain(`There were ${of} creatures just before`);
  });

  it('in a world that came as a link the picture does not say "I" of what its sender did', () => {
    const sim = start();
    sim.run(60);
    meteor(sim);
    sim.run(3);
    expect(headlineNow(sim)).toMatch(/^I dropped a meteor: \d+ killed\.$/);
    markSent(sim, sim.state.interventionLog);
    expect(headlineNow(sim)).toMatch(/^The sender dropped a meteor in the \S+\. It killed \d+ creatures/);
    sim.run(20);
    meteor(sim, 1);
    sim.run(3);
    expect(headlineNow(sim)).toMatch(/^I dropped a meteor: \d+ killed\.$/);
  });

  it('a tribe whose name has brackets keeps them in the toll of a meteor', () => {
    const sim = start();
    sim.run(30);
    sim.state.tribes[0].name = 'Wolves (old)';
    meteor(sim);
    sim.run(3);
    expect(buildStory(sim).events.map((e) => e.text).join(' ')).toMatch(/ \(all from the Wolves \(old\)\) and injured \d+\./);
  });

  it('the picture of a moment shows the disasters the map shows, by daylight, and leaves the world as it was', () => {
    const canvas = new FakeCanvas(800, 600);
    const renderer = new Renderer(canvas as unknown as HTMLCanvasElement);
    const view = { overlay: 'none', showCamps: true, showTrails: false, showVision: false, showRelations: false, showLabels: true, showMinimap: true, selectedId: -1 } as unknown as ViewOptions;
    const sim = start();
    sim.run(30);
    sim.enqueue({ kind: 'disaster', disaster: 'drought', x: 500, y: 500, radius: 170, intensity: 1, duration: 600 });
    sim.run(3);
    sim.state.env.daylight = 0.1;
    renderer.resize();
    renderer.camera.setWorld(sim.worldW, sim.worldH);
    renderer.camera.fit(sim.worldW, sim.worldH);
    const { fx } = renderer as unknown as { fx: { tracked: Map<number, { firstSeen: number }> } };
    const seen = () => [...fx.tracked.values()].map((t) => t.firstSeen);
    renderer.render(sim, view, 1);
    expect(seen()).toEqual([1]);
    const hash = sim.hash();
    const drawn: [boolean, number][] = []; // as a picture (which has no night), and the daylight of the world
    const draw = renderer.render.bind(renderer);
    renderer.render = (s, v, t) => {
      drawn.push([Boolean(v.picture), s.state.env.daylight]);
      draw(s, v, t);
      expect(seen()).toEqual([1]); // it does not fade in anew
    };
    takeMap(sim, canvas as unknown as HTMLCanvasElement, renderer, view, 400);
    expect(drawn).toEqual([[true, 0.1], [false, 0.1]]);
    expect(sim.hash()).toBe(hash);
  });
});
