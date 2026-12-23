/**
 * Where creatures are drawn between two ticks.
 *
 * The simulation moves them in steps, 30 a second at 1x, while the screen shows 60 frames a second or more.
 * Drawn just where the simulation has them they hop, and a creature the camera follows shakes. So `capture`
 * remembers everyone's place just before a tick, and `pose` puts each one on the way from there to its place
 * now, as far along as the time until the next tick has run. Everything that draws a creature or finds one on
 * the map reads these places: `xs`, `ys` and `hs` (heading) by index into sim.state.agents, or `x(a)`, `y(a)`.
 *
 * Someone who was not there before the tick (born, added), or who was moved rather than walked (a jump), is
 * drawn where it is now. So is everybody when the ticks were not captured: a loaded world, an undo, a step
 * made elsewhere. Render side only: the simulation never sees these numbers.
 */
import type { Simulation } from '../sim/simulation';
import type { Agent } from '../sim/types';

const TAU = Math.PI * 2;
/** A move of more tiles than this in one tick is a jump, not a walk. */
const JUMP_TILES = 3;

export class Motion {
  /** Drawn place (world units) and heading of the creature at the same index of sim.state.agents. */
  xs = new Float64Array(0);
  ys = new Float64Array(0);
  hs = new Float64Array(0);
  /** The moment the places belong to, in ticks: it changes when anyone may have moved. */
  moment = -1;
  private ids = new Float64Array(0);
  private n = 0;
  private sim: Simulation | null = null;
  private tick = -1;

  // everyone just before the latest tick
  private pid = new Float64Array(0);
  private px = new Float64Array(0);
  private py = new Float64Array(0);
  private ph = new Float64Array(0);
  private pn = 0;
  private psim: Simulation | null = null;
  private ptick = -1;

  /** Remember where everyone is. Call just before sim.step(). */
  capture(sim: Simulation): void {
    const agents = sim.state.agents;
    const n = agents.length;
    if (this.pid.length < n) {
      const m = Math.max(256, n * 2);
      this.pid = new Float64Array(m);
      this.px = new Float64Array(m);
      this.py = new Float64Array(m);
      this.ph = new Float64Array(m);
    }
    const { pid, px, py, ph } = this;
    for (let i = 0; i < n; i++) {
      const a = agents[i];
      pid[i] = a.id;
      px[i] = a.x;
      py[i] = a.y;
      ph[i] = a.heading;
    }
    this.pn = n;
    this.psim = sim;
    this.ptick = sim.tick;
  }

  /**
   * Place everyone for this frame: `part` of the way (0 to 1) from where they were before the latest tick to
   * where they are now. Call after the frame's ticks, before anything is drawn or picked.
   */
  pose(sim: Simulation, part: number): void {
    const agents = sim.state.agents;
    const n = agents.length;
    if (this.xs.length < n) {
      const m = Math.max(256, n * 2);
      this.xs = new Float64Array(m);
      this.ys = new Float64Array(m);
      this.hs = new Float64Array(m);
      this.ids = new Float64Array(m);
    }
    const { xs, ys, hs, ids, pid, px, py, ph, pn } = this;
    // the share of the move still to come: none unless the latest tick is the one that was captured
    const rest = sim === this.psim && sim.tick === this.ptick + 1 ? 1 - Math.max(0, Math.min(1, part)) : 0;
    const jump = JUMP_TILES * sim.state.world.tileSize;
    let j = 0;
    let last = -1;
    for (let i = 0; i < n; i++) {
      const a = agents[i];
      const id = a.id;
      // both lists are in order of id: newborns join at the end and the dead leave without reordering (only a
      // save edited by hand can be out of order: then nobody glides)
      if (id <= last && rest > 0) return this.pose(sim, 1);
      last = id;
      let x = a.x;
      let y = a.y;
      let h = Number.isFinite(a.heading) ? a.heading : 0;
      if (rest > 0) {
        while (j < pn && pid[j] < id) j++;
        if (j < pn && pid[j] === id) {
          const dx = x - px[j];
          const dy = y - py[j];
          if (dx * dx + dy * dy <= jump * jump) {
            x -= dx * rest;
            y -= dy * rest;
            // turn the short way round
            const turn = h - ph[j];
            if (turn !== 0 && Number.isFinite(turn)) h -= (turn - TAU * Math.round(turn / TAU)) * rest;
          }
        }
      }
      ids[i] = id;
      xs[i] = x;
      ys[i] = y;
      hs[i] = h;
    }
    this.n = n;
    this.sim = sim;
    this.tick = sim.tick;
    this.moment = sim.tick - rest;
  }

  /** Places for `sim` as it is now: those of the latest pose, or where everyone is if the world moved on without one. */
  sync(sim: Simulation): this {
    if (sim !== this.sim || sim.tick !== this.tick || sim.state.agents.length !== this.n) this.pose(sim, 1);
    return this;
  }

  /** Where creature `a` is drawn. */
  x(a: Agent): number {
    const i = this.indexOf(a.id);
    return i < 0 ? a.x : this.xs[i];
  }

  y(a: Agent): number {
    const i = this.indexOf(a.id);
    return i < 0 ? a.y : this.ys[i];
  }

  /** Index of a creature in the latest pose (-1: not there). */
  private indexOf(id: number): number {
    const ids = this.ids;
    let lo = 0;
    let hi = this.n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const v = ids[mid];
      if (v === id) return mid;
      if (v < id) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }
}
