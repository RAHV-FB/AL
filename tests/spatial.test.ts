import { describe, expect, it } from 'vitest';
import { Rng } from '../src/sim/rng';
import { SpatialHash } from '../src/sim/spatial';
import type { Agent } from '../src/sim/types';

const W = 400;
const H = 250;
const CELL = 32;
type Dot = { id: number; x: number; y: number; alive: boolean };

/** What the index promises, the slow way: cell by cell, row by row, and in the order of the list inside a cell. */
class Slow {
  private cells: Dot[][] = [];
  private readonly cols = Math.ceil(W / CELL);
  private readonly rows = Math.ceil(H / CELL);
  constructor(list: Dot[]) {
    for (let i = 0; i < this.cols * this.rows; i++) this.cells.push([]);
    const at = (v: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor(v / CELL)));
    for (const d of list) if (d.alive) this.cells[at(d.y, this.rows) * this.cols + at(d.x, this.cols)].push(d);
  }
  query(x: number, y: number, r: number, exclude?: Dot): number[] {
    const ids: number[] = [];
    for (let cy = 0; cy < this.rows; cy++) {
      for (let cx = 0; cx < this.cols; cx++) {
        if (cx < Math.floor((x - r) / CELL) || cx > Math.floor((x + r) / CELL) || cy < Math.floor((y - r) / CELL) || cy > Math.floor((y + r) / CELL)) continue;
        for (const d of this.cells[cy * this.cols + cx]) if (d !== exclude && d.alive && (d.x - x) ** 2 + (d.y - y) ** 2 <= r * r) ids.push(d.id);
      }
    }
    return ids;
  }
}

describe('spatial index', () => {
  it('finds the same creatures in the same order as a plain list per cell', () => {
    const rng = new Rng(5);
    const dots: Dot[] = Array.from({ length: 300 }, (_, i) => ({
      id: i,
      // some outside the map: they belong to the cells at its edge
      x: rng.next() * (W + 40) - 20,
      y: rng.next() * (H + 40) - 20,
      alive: rng.next() > 0.1,
    }));
    const grid = new SpatialHash(W, H, CELL);
    const list = dots as unknown as Agent[];
    const out: Agent[] = [];
    let found = 0;
    for (let round = 0; round < 4; round++) {
      if (round % 2) grid.rebuildLater(list);
      else grid.rebuild(list);
      grid.query(0, 0, 1); // the late one is indexed at the first question
      const slow = new Slow(dots);
      for (let k = 0; k < 60; k++) {
        // creatures walk and die between two rebuilds; the index then answers from their places of now
        const d = dots[rng.int(dots.length)];
        d.x += rng.next() * 30 - 15;
        if (rng.next() < 0.1) d.alive = false;
        const r = k % 20 === 0 ? 1000 : rng.next() * 120;
        const x = rng.next() * (W + 200) - 100;
        const y = rng.next() * (H + 200) - 100;
        const without = k % 3 ? dots[rng.int(dots.length)] : undefined;
        const want = slow.query(x, y, r, without);
        expect(grid.query(x, y, r, [], without as unknown as Agent).map((a) => a.id)).toEqual(want);
        const n = grid.gather(x, y, r, out, without as unknown as Agent);
        expect(out.slice(0, n).map((a) => a.id)).toEqual(want);
        if (!without) expect(grid.count(x, y, r)).toBe(want.length);
        found += n;
      }
      dots.splice(rng.int(dots.length), 20); // the list gets shorter from time to time
    }
    expect(found).toBeGreaterThan(1000);
    expect(grid.query(NaN, 10, 50)).toEqual([]);
    grid.rebuild([]);
    expect(grid.count(W / 2, H / 2, 1000)).toBe(0);
  });

  it('answers for the nearest creature that fits', () => {
    const grid = new SpatialHash(W, H, CELL);
    const dots = [{ id: 1, x: 100, y: 100, alive: true }, { id: 2, x: 130, y: 100, alive: true }, { id: 3, x: 105, y: 100, alive: false }];
    grid.rebuild(dots as unknown as Agent[]);
    expect(grid.nearest(104, 100, 60, () => true)?.id).toBe(1);
    expect(grid.nearest(104, 100, 60, (a) => a.id !== 1)?.id).toBe(2);
    expect(grid.nearest(104, 100, 10, (a) => a.id !== 1)).toBeNull();
  });
});
