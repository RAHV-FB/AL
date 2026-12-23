// OWNER: UI shell (motion). The island behind the start screen lives: a twin of the chosen world runs there at normal
// speed. Only the map is given the twin. The chosen world itself stays at its first moment, so Start begins exactly
// there, and nothing the twin does is kept, counted or announced. No DOM in here: the App says what time it is,
// whether somebody is there and whether the map has to stand still.
import type { Simulation } from '../sim/simulation';
import { touched } from './replay';

/** Ticks per second at 1×. */
const TPS = 30;
/** The page has settled once a choice has stood for this long: only then the twin is made. */
export const SETTLE_MS = 700;
/** The twin rests after this long without a key, a tap, a turn of the wheel or a move of the pointer. */
export const REST_MS = 120_000;
/** The most time per frame, and the most ticks to catch up: a slow device shows a slower island, not a slower page. */
const BUDGET_MS = 8;
const MAX_BEHIND = 4;
/** A frame that took longer than this shows a device at its limit: then the page gets as long a break as the island took. */
const SLOW_MS = 60;
const BREAK_MS = 500;
/** In the dark everybody sleeps (the same border as in src/sim/brain.ts), for nearly half of the day: it passes this much faster. */
const DARK = 0.35;
const NIGHT_SPEED = 8;

export class LivingPreview {
  /** The twin on the map; null while the chosen world itself is drawn. */
  sim: Simulation | null = null;
  /** How far the picture is into the twin's latest tick, 0 to 1. */
  part = 0;
  private of: Simulation | null = null;
  private rate = 0;
  private since = 0;
  private seen = 0;
  private at = -1;
  private due = 0;
  private last = 0;
  private moved = false;
  private free = 0;
  private failed = false;

  /** `make` builds the world shown once more; `before` is told before each of its ticks (the map glides from there). */
  constructor(
    private readonly make: (shown: Simulation) => Simulation,
    private readonly before: (sim: Simulation) => void,
  ) {}

  /** Somebody is there. */
  touch(now: number): void {
    this.seen = now;
  }

  /** The start screen closed, or shows another world: nothing of the twin stays. */
  end(): void {
    this.sim = this.of = null;
    this.part = this.due = this.free = 0;
    this.at = -1;
    this.failed = this.moved = false;
  }

  /** One frame of the start screen, which shows `shown` with random disasters at `rate`. `still`: nothing may move. */
  frame(shown: Simulation, rate: number, now: number, still: boolean): void {
    if (shown !== this.of || rate !== this.rate) {
      this.end();
      this.of = shown;
      this.rate = rate;
      this.since = now;
    }
    // (a world its user has changed before its first step stands still, too: a twin of it would not have those changes)
    if (still || this.failed || shown.tick !== 0 || touched(shown.state) || now - Math.max(this.seen, this.since) > REST_MS) {
      this.at = -1;
      this.moved = false;
      return;
    }
    const took = now - this.last;
    this.last = now;
    if (this.moved && took > SLOW_MS) this.free = now + Math.min(took, BREAK_MS);
    this.moved = false;
    if (now < this.free) return;
    try {
      if (!this.sim) {
        // the first picture of the twin is the one that is already there: it moves from the next frame on
        if (now - this.since >= SETTLE_MS) this.sim = this.make(shown);
        return;
      }
      const speed = this.sim.state.env.daylight < DARK ? NIGHT_SPEED : 1;
      if (this.at >= 0) this.due = Math.min(MAX_BEHIND * speed, this.due + ((now - this.at) / 1000) * TPS * speed);
      this.at = now;
      this.moved = true;
      const t0 = performance.now();
      while (this.due >= 1) {
        this.before(this.sim);
        this.sim.step();
        this.due--;
        if (performance.now() - t0 > BUDGET_MS) break;
      }
      this.part = Math.min(1, this.due);
    } catch (err) {
      // it is only a look ahead: without it the page shows the first moment, as it does with reduced motion
      console.warn('The island behind the start screen stands still.', err);
      this.sim = null;
      this.failed = true;
    }
  }
}
