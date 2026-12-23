// OWNER: people (the renderer calls draw() once per frame, over the creatures and under all names). The signs of care on the map: a small
// gold star by every favorite, a short green glow around a creature that was healed, and food falling where the user
// drops it. Flat shapes in screen space, so they are as clear on the whole map as up close. With
// prefers-reduced-motion they appear and fade in place.
import type { Simulation } from '../sim/simulation';
import type { AgentId } from '../sim/types';
import { MIN_DOT_PX, agentRadius } from './agents';
import { PAL } from './colors';
import type { Motion } from './motion';

const TAU = Math.PI * 2;
const GLOW_MS = 1500;
const FALL_MS = 2400;
/** Stamps of a brush stroke that are still seen falling. */
const MAX_FALLS = 40;
const GLOW = '#bfe3a1';
const NO_DASH: number[] = [];

interface Fall {
  x: number;
  y: number;
  radius: number;
  t: number;
  turn: number;
}

/** A five-pointed star of outer radius `r` around (x, y). */
function star(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const d = i % 2 ? r * 0.46 : r;
    const px = x + Math.cos(a) * d;
    const py = y + Math.sin(a) * d;
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  }
  ctx.closePath();
}

export class Care {
  private readonly glows = new Map<AgentId, number>();
  private falls: Fall[] = [];
  private turn = 0;
  private sim: Simulation | null = null;

  /** This creature was healed just now. */
  heal(id: AgentId, now: number): void {
    this.glows.set(id, now);
  }

  /** Food fell inside this circle (world units) just now. */
  food(x: number, y: number, radius: number, now: number): void {
    this.turn += 1.7;
    this.falls.push({ x, y, radius, t: now, turn: this.turn });
    if (this.falls.length > MAX_FALLS) this.falls.shift();
  }

  /** Whether something here still falls, glows or fades (draw() forgets what is over). */
  moving(): boolean {
    return this.glows.size > 0 || this.falls.length > 0;
  }

  /**
   * `sx`, `sy`: world to screen (CSS px), `z`: px per world unit, `ringed`: who has the ring of the selected creature,
   * `now`: the frame's time (as performance.now()), `calm`: no movement.
   */
  draw(ctx: CanvasRenderingContext2D, sim: Simulation, motion: Motion, sx: (x: number) => number, sy: (y: number) => number, z: number, vw: number, vh: number, ringed: AgentId, now: number, calm: boolean): void {
    if (sim !== this.sim) {
      // another world (a new run, an undo): what was falling in the old one is gone
      this.sim = sim;
      this.glows.clear();
      this.falls = [];
    }
    const favorites = sim.state.favorites;
    if (!favorites && !this.glows.size && !this.falls.length) return;
    ctx.save();
    ctx.setLineDash(NO_DASH);
    ctx.lineJoin = 'round';
    this.drawFalls(ctx, sim, sx, sy, z, now, calm);

    for (const [id, t] of this.glows) {
      const a = sim.getAgent(id);
      const p = (now - t) / GLOW_MS;
      if (!a || !(p < 1)) {
        this.glows.delete(id);
        continue;
      }
      const x = sx(motion.x(a));
      const y = sy(motion.y(a));
      const r = Math.max(MIN_DOT_PX, agentRadius(a) * z) + 5 + (calm ? 6 : 12 * (1 - (1 - Math.max(0, p)) ** 3));
      ctx.globalAlpha = Math.min(1, 1.6 * (1 - p));
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fillStyle = 'rgba(191,227,161,0.4)';
      ctx.fill();
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = GLOW;
      ctx.lineWidth = 2.4;
      ctx.stroke();
    }

    ctx.globalAlpha = 1;
    for (const id of favorites ?? []) {
      const a = sim.getAgent(id);
      if (!a) continue;
      const r = Math.max(MIN_DOT_PX, agentRadius(a) * z) + (id === ringed ? 7 : 0);
      // up and to the left of the body: what it is doing is drawn on the other side
      const x = sx(motion.x(a)) - r * 0.72 - 4;
      const y = sy(motion.y(a)) - r * 0.72 - 4;
      if (x < -10 || y < -10 || x > vw + 10 || y > vh + 10) continue;
      star(ctx, x, y, 5);
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = PAL.ochre;
      ctx.fill();
    }
    ctx.restore();
  }

  private drawFalls(ctx: CanvasRenderingContext2D, sim: Simulation, sx: (x: number) => number, sy: (y: number) => number, z: number, now: number, calm: boolean): void {
    if (!this.falls.length) return;
    this.falls = this.falls.filter((f) => now - f.t < FALL_MS);
    const { width, height, tileSize, food } = sim.state.world;
    const size = Math.max(3, Math.min(7, 2.4 * z)); // as large as a grain a creature carries
    for (const f of this.falls) {
      const p = Math.max(0, (now - f.t) / FALL_MS);
      const down = calm ? 1 : Math.min(1, p * 6) ** 2; // it lands within 0.4 seconds and lies there for a while
      const lift = (1 - down) * Math.min(30, 10 + 5 * z);
      const n = Math.max(12, Math.min(56, Math.round((Math.PI * (f.radius * z) ** 2) / 260)));
      ctx.globalAlpha = p < 0.6 ? 1 : (1 - p) / 0.4;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        // spread evenly over the circle, turned a little from stamp to stamp
        const a = i * 2.39996 + f.turn;
        const d = f.radius * Math.sqrt((i + 0.5) / n);
        const wx = f.x + Math.cos(a) * d;
        const wy = f.y + Math.sin(a) * d;
        const tx = Math.floor(wx / tileSize);
        const ty = Math.floor(wy / tileSize);
        if (tx < 0 || ty < 0 || tx >= width || ty >= height || !(food[ty * width + tx] > 0)) continue; // none stays on water or rock
        ctx.rect(sx(wx) - size / 2, sy(wy) - lift - size / 2, size, size);
      }
      ctx.strokeStyle = PAL.ink;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = PAL.ochre;
      ctx.fill();
    }
  }
}
