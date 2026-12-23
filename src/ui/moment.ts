// OWNER: story page. "Share this moment": the map as it is on screen, without the controls, with the latest news above
// it, as a picture to save or to send. Nothing here changes the world: the map is drawn once more, larger, and copied.
import type { Camera } from '../render/camera';
import type { Renderer, ViewOptions } from '../render/renderer';
import type { Simulation } from '../sim/simulation';
import { clockOfTick } from './analytics';
import { h, plural } from './dom';
import { exportFileName } from './export';
import { plainLink } from './link';
import { headlineNow, scenarioName } from './story-data';
import { PAPER, tallPicture } from './story-draw';
import { bareAddress, openPaper, type Doc, type Host } from './story-page';

/** Width of the picture in pixels. */
const WIDTH = 1400;
/** iPhones show nothing on a canvas of more than 16.7 million pixels. */
const PIXELS_MAX = 16e6;

/**
 * What the map shows now, `width` pixels wide: no pointer, brush or minimap, and cut to the world where the view goes
 * beyond it. Drawn by the map's own renderer, since only that one knows the marks that are fading at this moment.
 */
export function takeMap(sim: Simulation, canvas: HTMLCanvasElement, renderer: Renderer, view: ViewOptions, width: number): HTMLCanvasElement {
  const cam: Camera = renderer.camera;
  const left = Math.max(0, cam.viewW / 2 - cam.x * cam.zoom);
  const right = Math.min(cam.viewW, cam.viewW / 2 + (sim.worldW - cam.x) * cam.zoom);
  const top = Math.max(0, cam.viewH / 2 - cam.y * cam.zoom);
  const bottom = Math.min(cam.viewH, cam.viewH / 2 + (sim.worldH - cam.y) * cam.zoom);
  const scale = width / Math.max(1, right - left);
  // far zoomed out the world is a small part of the view, and all of the view is drawn
  const k = Math.min(scale, Math.sqrt(PIXELS_MAX / Math.max(1, cam.viewW * cam.viewH)));
  const was = { w: canvas.width, h: canvas.height };
  const now = performance.now();
  const { env } = sim.state;
  const { daylight } = env;
  const out = document.createElement('canvas');
  out.width = width;
  out.height = Math.round((bottom - top) * scale);
  try {
    canvas.width = Math.round(cam.viewW * k);
    canvas.height = Math.round(cam.viewH * k);
    // with the sun up (a night is nearly black on a picture) for this one drawing. Not a copy of the world: for the
    // renderer that is another one, and it forgets the droughts, meteors and marks it is showing
    env.daylight = 1;
    renderer.render(sim, { ...view, hoverId: -1, brush: null, showMinimap: false, tiesLegend: false, insets: undefined, covers: undefined }, now);
    out.getContext('2d')!.drawImage(canvas, Math.round(left * k), Math.round(top * k), Math.round((right - left) * k), Math.round((bottom - top) * k), 0, 0, out.width, out.height);
  } finally {
    env.daylight = daylight;
    canvas.width = was.w;
    canvas.height = was.h;
    renderer.render(sim, view, now); // before the browser shows anything: on screen nothing happens
  }
  return out;
}

/** Take the map now and show it as a sheet with its headline: to save, send, print or copy. */
export function openMoment(app: Host & { renderer: Renderer; view: ViewOptions }, canvas: HTMLCanvasElement): void {
  const { sim } = app;
  const map = takeMap(sim, canvas, app.renderer, app.view, WIDTH);
  const news = headlineNow(sim);
  const when = `${clockOfTick(sim, sim.tick)}. ${scenarioName(sim)}, ${sim.population === 0 ? 'nobody alive' : `${plural(sim.population, 'creature')} alive`}.`;
  const link = plainLink(sim, location.href);
  const address = bareAddress(link.replace(/#.*$/, ''));
  map.className = 'paper-map';
  map.setAttribute('role', 'img');
  map.setAttribute('aria-label', `The part of the map that was on screen. ${when}`);
  const doc: Doc = {
    name: 'This moment',
    windowTitle: news,
    file: exportFileName(sim, 'moment', 'png'),
    body: h('article', { class: 'paper paper-moment' }, h('h2', { id: 'story-title' }, news), h('figure', { class: 'paper-figure' }, map), h('p', { class: 'paper-top' }, h('span', null, when), h('span', null, address))),
    text: async () => `${news}\n${when}\n${link}`,
    picture: () =>
      tallPicture(WIDTH, 60, (p) => {
        p.y = 48;
        p.text([{ text: news, bold: true }], 62, { lead: 1.2, after: 36 });
        p.block(map.height, (ctx, y) => ctx.drawImage(map, 0, y), 26);
        const y = p.y;
        p.text(when, 32, { color: PAPER.soft, width: 920 });
        const low = p.y;
        p.y = y;
        p.text(address, 32, { color: PAPER.soft, align: 'right' });
        p.y = Math.max(low, p.y) + 30;
      }),
    next: null,
    layout: () => undefined,
  };
  openPaper(app, sim, doc);
}
