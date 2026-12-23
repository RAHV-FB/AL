import type { Agent } from './types';

/**
 * Uniform-grid spatial hash over living agents. Rebuilt once per tick by the
 * Simulation (O(n)). Queries reuse caller-supplied arrays to avoid GC churn.
 * Iteration order is deterministic (cell order, then insertion order).
 */
export class SpatialHash {
  readonly cellSize: number;
  readonly cols: number;
  readonly rows: number;
  /**
   * The living agents, cell after cell, row by row: cell c is items[start[c]] up to (not including)
   * items[start[c + 1]], and so a run of neighbouring cells of one row is one stretch of the list.
   */
  private readonly items: Agent[] = [];
  private readonly start: Int32Array;
  /** Cell of each agent of the list being indexed (-1: dead); only used by rebuild. */
  private cellOf = new Int32Array(256);
  /** A list that still has to be indexed (see rebuildLater). */
  private waiting: readonly Agent[] | null = null;

  constructor(worldW: number, worldH: number, cellSize = 32) {
    this.cellSize = cellSize;
    this.cols = Math.max(1, Math.ceil(worldW / cellSize));
    this.rows = Math.max(1, Math.ceil(worldH / cellSize));
    this.start = new Int32Array(this.cols * this.rows + 1);
  }

  private cellIndex(x: number, y: number): number {
    let cx = Math.floor(x / this.cellSize);
    let cy = Math.floor(y / this.cellSize);
    if (cx < 0) cx = 0; else if (cx >= this.cols) cx = this.cols - 1;
    if (cy < 0) cy = 0; else if (cy >= this.rows) cy = this.rows - 1;
    return cy * this.cols + cx;
  }

  /** Index the living agents of a list (a counting sort by cell, so the cost does not grow with the empty cells). */
  rebuild(agents: readonly Agent[]): void {
    this.waiting = null;
    const n = agents.length;
    const { items, start } = this;
    if (this.cellOf.length < n) this.cellOf = new Int32Array(n * 2);
    const cellOf = this.cellOf;
    while (items.length < n) items.push(agents[0]); // only makes room
    start.fill(0);
    for (let i = 0; i < n; i++) {
      const a = agents[i];
      const c = a.alive ? this.cellIndex(a.x, a.y) : -1;
      cellOf[i] = c;
      if (c >= 0) start[c]++;
    }
    // from the number in each cell to where the cell ends ...
    for (let c = 1; c < start.length; c++) start[c] += start[c - 1];
    // ... and filled from its end, last agent first, every cell keeps the order of the list and `start` ends up right
    for (let i = n - 1; i >= 0; i--) {
      const c = cellOf[i];
      if (c >= 0) items[--start[c]] = agents[i];
    }
  }

  /** The list changed, but nobody may ask before the next rebuild: index it only when somebody does. */
  rebuildLater(agents: readonly Agent[]): void {
    this.waiting = agents;
  }

  /**
   * Living agents within `radius` of (x,y), excluding `exclude` if given.
   * Results are written into `out` (cleared first) and returned.
   */
  query(x: number, y: number, radius: number, out: Agent[] = [], exclude?: Agent): Agent[] {
    out.length = this.gather(x, y, radius, out, exclude);
    return out;
  }

  /** The same without clearing `out`: how many were written to its start. What comes after them is left from before. */
  gather(x: number, y: number, radius: number, out: Agent[], exclude?: Agent): number {
    if (this.waiting) this.rebuild(this.waiting);
    const { items, start, cols } = this;
    const r2 = radius * radius;
    const cs = this.cellSize;
    const x0 = Math.max(0, Math.floor((x - radius) / cs));
    const x1 = Math.min(cols - 1, Math.floor((x + radius) / cs));
    const y0 = Math.max(0, Math.floor((y - radius) / cs));
    const y1 = Math.min(this.rows - 1, Math.floor((y + radius) / cs));
    let n = 0;
    if (!(x0 <= x1)) return 0;
    for (let cy = y0; cy <= y1; cy++) {
      const end = start[cy * cols + x1 + 1];
      for (let i = start[cy * cols + x0]; i < end; i++) {
        const a = items[i];
        const dx = a.x - x;
        const dy = a.y - y;
        if (dx * dx + dy * dy <= r2 && a.alive && a !== exclude) out[n++] = a;
      }
    }
    return n;
  }

  /** Nearest living agent satisfying `pred` within radius (or null). */
  nearest(x: number, y: number, radius: number, pred: (a: Agent) => boolean, exclude?: Agent): Agent | null {
    let best: Agent | null = null;
    let bestD = radius * radius;
    for (const a of this.query(x, y, radius, [], exclude)) {
      const dx = a.x - x;
      const dy = a.y - y;
      const d = dx * dx + dy * dy;
      if (d <= bestD && pred(a)) {
        bestD = d;
        best = a;
      }
    }
    return best;
  }

  /** Count of living agents within radius (cheap density probe). */
  count(x: number, y: number, radius: number): number {
    return this.query(x, y, radius).length;
  }
}
