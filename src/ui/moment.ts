// OWNER: story page. "Share this moment": the map as it is on screen, without the controls, with the latest news above
// it, as a picture to save or to send. Nothing here changes the world: the map is drawn once more, larger, and copied.
import type { Camera } from '../render/camera';
import { geneLayerIndex } from '../render/geneLayer';
import { layerScale } from '../render/overlays';
import type { Renderer, ViewOptions } from '../render/renderer';
import type { Simulation } from '../sim/simulation';
import { clockOfTick } from './analytics';
import { h, plural } from './dom';
import { exportFileName } from './export';
import { plainLink } from './link';
import { headlineNow, scenarioName } from './story-data';
import { PAPER, SERIF, tallPicture } from './story-draw';
import { bareAddress, openPaper, type Doc, type Host } from './story-page';

/** Width of the picture in pixels. Half of the view is world at least, so even on a tall phone it stays far below the 16.7 million pixels that an iPhone can show. */
const WIDTH = 1400;

/**
 * What the map shows now, `width` pixels wide: no pointer, brush, minimap or legend, and only the world where the view
 * goes beyond it. Drawn by the map's own renderer, since only that one knows the marks that are fading at this moment. The
 * picture is a view of its own and not a cutting of the one on screen: every name and note finds its place inside it.
 */
export function takeMap(sim: Simulation, canvas: HTMLCanvasElement, renderer: Renderer, view: ViewOptions, width: number): HTMLCanvasElement {
  const cam: Camera = renderer.camera;
  const { x, y, zoom, targetZoom, viewW, viewH } = cam;
  const left = Math.max(0, x - viewW / 2 / zoom);
  const right = Math.min(sim.worldW, x + viewW / 2 / zoom);
  const top = Math.max(0, y - viewH / 2 / zoom);
  const bottom = Math.min(sim.worldH, y + viewH / 2 / zoom);
  const was = { w: canvas.width, h: canvas.height };
  const now = performance.now();
  const { env } = sim.state;
  const { daylight } = env;
  const out = document.createElement('canvas');
  out.width = width;
  out.height = Math.round((width * (bottom - top)) / Math.max(1, right - left));
  try {
    canvas.width = out.width;
    canvas.height = out.height;
    Object.assign(cam, { x: (left + right) / 2, y: (top + bottom) / 2, targetZoom: zoom, viewW: (right - left) * zoom, viewH: (bottom - top) * zoom });
    renderer.render(sim, { ...view, picture: true, hoverId: -1, brush: null, showMinimap: false, showLegend: false, tiesLegend: false, insets: undefined, covers: undefined }, now);
    out.getContext('2d')!.drawImage(canvas, 0, 0);
  } finally {
    env.daylight = daylight;
    canvas.width = was.w;
    canvas.height = was.h;
    Object.assign(cam, { x, y, targetZoom, viewW, viewH });
    renderer.render(sim, view, now); // before the browser shows anything: on screen nothing happens
  }
  return out;
}

/** What the colors of the layer that is on mean, as a line under the picture: the words before and after its scale, if it has one. */
function colorKey(view: ViewOptions): { before: string; colors: readonly string[]; after: string } | null {
  const gene = geneLayerIndex(view.geneLayer);
  const s = layerScale(view.overlay, gene);
  if (s) return { before: `${s.title}: ${s.lo}`, colors: s.colors, after: s.hi };
  const words = view.overlay === 'territory' ? 'The colors show which tribe holds the land.' : view.overlay === 'gene' ? 'Every creature has the color it was born with.' : '';
  return words ? { before: words, colors: [], after: '' } : null;
}

/** Take the map now and show it as a sheet with its headline: to save, send, print or copy. */
export function openMoment(app: Host & { renderer: Renderer; view: ViewOptions }, canvas: HTMLCanvasElement): void {
  const { sim } = app;
  const map = takeMap(sim, canvas, app.renderer, app.view, WIDTH);
  const news = headlineNow(sim);
  const when = `${clockOfTick(sim, sim.tick)}. ${scenarioName(sim)}, ${sim.population === 0 ? 'nobody alive' : `${plural(sim.population, 'creature')} alive`}.`;
  const link = plainLink(sim, location.href);
  const address = bareAddress(link.replace(/#.*$/, ''));
  const key = colorKey(app.view);
  const scale = key?.colors.map((c, i) => `<rect x="${i * 16}" width="16" height="11" fill="${c}"/>`).join('');
  const caption = key && h('figcaption', null, key.before, scale ? h('span', { class: 'paper-scale', html: `<svg width="${key.colors.length * 16}" height="11" aria-hidden="true">${scale}</svg>` }) : null, key.after);
  map.className = 'paper-map';
  map.setAttribute('role', 'img');
  map.setAttribute('aria-label', `The part of the map that was on screen. ${when}`);
  const doc: Doc = {
    name: 'This moment',
    windowTitle: news,
    file: exportFileName(sim, 'moment', 'png'),
    body: h('article', { class: 'paper paper-moment' }, h('h2', { id: 'story-title' }, news), h('figure', { class: 'paper-figure' }, map, caption), h('p', { class: 'paper-top' }, h('span', null, when), h('span', null, address))),
    text: async () => `${news}\n${when}\n${link}`,
    picture: () =>
      tallPicture(WIDTH, 60, (p) => {
        p.y = 48;
        p.text([{ text: news, bold: true }], 62, { lead: 1.2, after: 36 });
        p.block(map.height, (ctx, y) => ctx.drawImage(map, 0, y), 26);
        if (key)
          p.block(
            36,
            (ctx, y) => {
              let x = p.margin;
              const say = (text: string): void => {
                ctx.font = `32px ${SERIF}`;
                ctx.fillStyle = PAPER.soft;
                ctx.fillText(text, x, y + 29);
                x += ctx.measureText(text).width + 14;
              };
              say(key.before);
              for (const c of key.colors) {
                ctx.fillStyle = c;
                ctx.fillRect(x, y + 8, 36, 24);
                x += 36;
              }
              x += 14;
              say(key.after);
            },
            12,
          );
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
