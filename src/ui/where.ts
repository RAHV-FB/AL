// OWNER: phone layout. Where the map has no room for a minimap, the button that shows all of it is a tiny map itself:
// the frame is the world, the bright part of it is what is on screen.
import type { Camera } from '../render/camera';

const NS = 'http://www.w3.org/2000/svg';
const W = 26;
const H = 17;
const EDGE = 1; // room for the line around the world

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The part of a w x h picture of the world that is on screen, at least 5 px each way so that it can be seen. */
export function partOnScreen(cam: Pick<Camera, 'x' | 'y' | 'zoom' | 'viewW' | 'viewH'>, worldW: number, worldH: number, w: number, h: number): Box {
  const side = (at: number, view: number, world: number, px: number): [number, number] => {
    const lo = Math.max(0, Math.min(1, (at - view / 2 / cam.zoom) / world));
    const hi = Math.max(0, Math.min(1, (at + view / 2 / cam.zoom) / world));
    const len = Math.min(px, Math.max(5, (hi - lo) * px));
    return [Math.max(0, Math.min(px - len, ((lo + hi) / 2) * px - len / 2)), len];
  };
  const [x, bw] = side(cam.x, cam.viewW, worldW, w);
  const [y, bh] = side(cam.y, cam.viewH, worldH, h);
  return { x, y, w: bw, h: bh };
}

export class WhereMap {
  readonly el = document.createElementNS(NS, 'svg');
  private readonly here = document.createElementNS(NS, 'rect');
  private drawn = '';

  constructor() {
    const set = (el: Element, attrs: Record<string, string | number>): void => {
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    };
    const world = document.createElementNS(NS, 'rect');
    set(this.el, { class: 'where', viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'aria-hidden': 'true' });
    set(world, { class: 'where-world', x: EDGE / 2, y: EDGE / 2, width: W - EDGE, height: H - EDGE, rx: 2 });
    this.here.setAttribute('class', 'where-here');
    this.el.append(world, this.here);
  }

  update(cam: Camera, worldW: number, worldH: number): void {
    const b = partOnScreen(cam, worldW, worldH, W - 2 * EDGE, H - 2 * EDGE);
    const key = [b.x + EDGE, b.y + EDGE, b.w, b.h].map((v) => v.toFixed(1)).join(' ');
    if (key === this.drawn) return;
    this.drawn = key;
    const [x, y, w, h] = key.split(' ');
    this.here.setAttribute('x', x);
    this.here.setAttribute('y', y);
    this.here.setAttribute('width', w);
    this.here.setAttribute('height', h);
  }
}
