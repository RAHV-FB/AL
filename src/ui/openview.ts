// OWNER: phone layout. Where the map opens when all of it would only be a strip across the screen (a phone held
// upright): close enough that the creatures are bodies instead of dots, on the place where most is going on.
// No DOM in here, so it is tested in Node.
import type { Simulation } from '../sim/simulation';
import { NONE, type Agent } from '../sim/types';
import { myTribe } from './mytribe';

/** The whole map must fill this share of the window's height, else it opens closer. */
const FILLS = 0.6;
/** CSS px per world unit: from CLOSE on a creature is clearly larger than the smallest dot; no nearer than "Take me there" goes. */
const CLOSE = 1;
const CLOSEST = 1.6;

export interface View {
  x: number;
  y: number;
  zoom: number;
}

/** The view to open a world with in a map of viewW x viewH CSS px, or null: show all of it. */
export function openingView(sim: Simulation, viewW: number, viewH: number): View | null {
  const { worldW, worldH } = sim;
  if (!(viewW > 0 && viewH > 0) || (viewW / worldW) * worldH >= viewH * FILLS) return null;
  const fill = Math.max(viewW / worldW, viewH / worldH); // never empty space beyond the edge of the world
  const g = busiest(sim);
  const half = Math.min(viewW, viewH) / 2;
  const zoom = Math.max(fill, Math.min(CLOSEST, Math.max(CLOSE, g.r > 0 ? (half * 0.85) / g.r : 0)));
  const inside = (v: number, view: number, world: number): number => Math.max(view / 2 / zoom, Math.min(world - view / 2 / zoom, v));
  return { x: inside(g.x, viewW, worldW), y: inside(g.y, viewH, worldH), zoom };
}

/** The user's own tribe, else the largest one, else the thickest crowd: its place, and how far out most of its creatures are. */
function busiest(sim: Simulation): { x: number; y: number; r: number } {
  const all = sim.state.agents.filter((a) => a.alive);
  const by = new Map<number, Agent[]>();
  for (const a of all) {
    if (a.tribeId === NONE) continue;
    const list = by.get(a.tribeId);
    if (list) list.push(a);
    else by.set(a.tribeId, [a]);
  }
  let of = by.get(myTribe(sim)?.id ?? NONE);
  if (!of) for (const list of by.values()) if (!of || list.length > of.length) of = list;
  const t = of && sim.getTribe(of[0].tribeId);
  if (of && t) return { x: t.homeX, y: t.homeY, r: reach(of, t.homeX, t.homeY) };
  if (!all.length) return { x: sim.worldW / 2, y: sim.worldH / 2, r: 0 };
  const near = crowd(all);
  const mean = (k: 'x' | 'y'): number => near.reduce((s, a) => s + a[k], 0) / near.length;
  const [x, y] = [mean('x'), mean('y')];
  return { x, y, r: reach(near, x, y) };
}

/** Seven in ten of them are no farther from (x,y) than this. */
function reach(list: readonly Agent[], x: number, y: number): number {
  const d = list.map((a) => Math.hypot(a.x - x, a.y - y)).sort((p, q) => p - q);
  return d[Math.floor((d.length - 1) * 0.7)];
}

/** The creatures in the block of 3 x 3 squares that holds the most of them. */
function crowd(all: readonly Agent[], size = 80): readonly Agent[] {
  const cell = (v: number): number => Math.floor(v / size);
  const count = new Map<string, number>();
  for (const a of all) {
    const k = `${cell(a.x)},${cell(a.y)}`;
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  let top = all[0];
  let most = 0;
  for (const a of all) {
    let n = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) n += count.get(`${cell(a.x) + dx},${cell(a.y) + dy}`) ?? 0;
    if (n > most) {
      most = n;
      top = a;
    }
  }
  return all.filter((a) => Math.abs(cell(a.x) - cell(top.x)) <= 1 && Math.abs(cell(a.y) - cell(top.y)) <= 1);
}
