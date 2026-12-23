// OWNER: UI shell. How much of each frame the simulation may use when the chosen speed asks for more than there is.
// While the screen keeps up with 60 frames a second: a fixed part. Where drawing takes too long for that (a phone, a
// crowd seen up close), a frame waits for a later refresh of the screen anyway, and the simulation gets the time that
// would be waited away: more speed, and no frame comes later than before. Where a picture takes very long (a busy
// computer), the simulation gets as much time as the picture, or a speed "as fast as possible" would only draw.
// No DOM in here, so it is tested in Node.

/** Time between two frames at 60 a second (ms). */
const FRAME = 1000 / 60;
/** The part of a frame (ms) while the screen keeps up, and the most that the wait for a later refresh is used for. */
export const STEP_MS = 12;
export const STEP_MS_SLOW = 28;
/** The most of all (ms), however slow the picture is: a tap or a key waits for the end of the frame. */
export const STEP_MS_MOST = 100;
/** Kept free for what the browser does after the app (ms), at first and at most. */
const SPARE = 3;
const SPARE_MOST = 24;
/** So many frames are looked at together. */
const LOOK = 10;
/** After this long (ms) with the larger part, a look whether the screen keeps up again. */
const AGAIN_MS = 5000;
/** So long (ms) after a tap, a key or a move of the mouse there is only the fixed part: whoever is at work waits for each picture. */
const AT_WORK_MS = 2000;

export class StepBudget {
  /** What the simulation may use of the frame that has just begun (ms). */
  ms = STEP_MS;
  /** What the last picture took (ms). */
  private picture = 0;
  /** How many refreshes of the screen a frame takes with the fixed part. */
  private refreshes = 1;
  private spare = SPARE;
  private until = 0;
  private gaps = 0;
  private rests = 0;
  private n = 0;

  private atWork = -Infinity;
  /** The user has just done something. */
  touched(now: number): void {
    this.atWork = now;
  }

  /** A frame begins, `gap` ms after the one before, which took `stepped` ms for the simulation and `rest` ms for all else. */
  frame(now: number, gap: number, rest: number, stepped: number): void {
    if (now - this.atWork < AT_WORK_MS) {
      this.ms = STEP_MS;
      this.gaps = this.rests = this.n = this.picture = 0;
      return;
    }
    // the picture took what the app did for it, or longer: all the time that went by, but for one wait for the screen
    const picture = Math.max(rest, gap - stepped - FRAME);
    const slow = Math.min(picture, this.picture); // (a single slow one is an accident)
    this.picture = picture;
    if (slow > STEP_MS_SLOW) {
      this.ms = Math.min(STEP_MS_MOST, slow);
      this.gaps = this.rests = this.n = 0;
      return;
    }
    if (this.ms > STEP_MS_SLOW) this.ms = STEP_MS;
    this.gaps += Math.min(gap, 100);
    this.rests += rest;
    if (++this.n < LOOK) return;
    const took = this.gaps / LOOK / FRAME;
    const drawing = this.rests / LOOK;
    this.gaps = this.rests = this.n = 0;
    if (this.ms === STEP_MS) {
      this.refreshes = Math.floor(took + 0.4);
      if (this.refreshes < 2) return;
      this.until = now + AGAIN_MS;
      this.spare = Math.max(SPARE, this.spare - 1);
    } else if (now >= this.until) {
      this.ms = STEP_MS;
      return;
    } else if (took > this.refreshes + 0.4) this.spare = Math.min(SPARE_MOST, this.spare + 3); // later than before: the browser needs more itself
    this.ms = Math.max(STEP_MS, Math.min(STEP_MS_SLOW, this.refreshes * FRAME - drawing - this.spare));
  }
}
