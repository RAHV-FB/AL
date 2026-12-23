// OWNER: UI shell (time machine). Restore points kept in memory: one just before each thing the user does to
// the world (Undo) and one at each new day (go back in time). A point is an exact copy of the simulation
// state, both random streams included, so the world that goes on from it is the one that would have been.
// No DOM in here, so it is tested in Node.
import { PARAM_SPECS } from '../sim/config';
import { TERRAIN_INFO } from '../sim/constants';
import { DISASTER_INFO } from '../sim/disasters';
import { simFromClone } from '../sim/persistence';
import type { Simulation } from '../sim/simulation';
import type { Intervention, SimState } from '../sim/types';

export interface RestorePoint {
  readonly id: number;
  /**
   * 'action': taken just before the user did `label`. 'day': the start of a day.
   * 'left': the world as it was when the user went back in time, so going back is not a loss either.
   */
  readonly kind: 'action' | 'day' | 'left';
  /** What the user did just after an 'action' point ("Meteor", "Added food"); empty for the others. */
  readonly label: string;
  readonly tick: number;
  readonly population: number;
  readonly state: SimState;
}

/** An exact, independent copy of a simulation's state (between ticks); simFromClone() makes it run again. */
export function copyState(sim: Simulation): SimState {
  // the live generators are the truth: state only holds their last snapshot (see Simulation.step)
  sim.state.rngState = sim.rng.getState();
  sim.state.disasterRngState = sim.disasterRng.getState();
  // the stories of the dead and the records set aside never change again: all points share them, instead of
  // holding up to 1,500 stories each
  const { lineage, remembered } = sim.state;
  const stories = lineage.map((l) => l.story);
  for (const l of lineage) l.story = undefined;
  sim.state.remembered = undefined;
  try {
    const copy = structuredClone(sim.state);
    copy.lineage.forEach((l, i) => (l.story = stories[i]));
    copy.remembered = remembered;
    return copy;
  } finally {
    lineage.forEach((l, i) => (l.story = stories[i]));
    sim.state.remembered = remembered;
  }
}

/** What an intervention does, in a few plain words, for "Undo: …" and the go-back list. */
export function actionLabel(iv: Intervention, sim: Simulation): string {
  switch (iv.kind) {
    case 'spawn':
      return iv.count === 1 ? 'Added a creature' : 'Added creatures';
    case 'remove':
      return 'Removed creatures';
    case 'killAgent':
      return `Killed ${sim.getAgent(iv.id)?.name ?? 'a creature'}`;
    case 'boostAgent':
      return `Healed ${sim.getAgent(iv.id)?.name ?? 'a creature'}`;
    case 'addFood':
      return 'Added food';
    case 'removeFood':
      return 'Removed food';
    case 'fertilize':
      return iv.amount < 0 ? 'Drained the soil' : 'Enriched the soil';
    case 'paintTerrain': {
      const t = TERRAIN_INFO[iv.terrain];
      return t ? `Painted ${t.name.toLowerCase()}` : 'Painted the land';
    }
    case 'disaster':
      return DISASTER_INFO[iv.disaster]?.label ?? 'Disaster';
    case 'setConfig': {
      const keys = Object.keys(iv.patch);
      const spec = keys.length === 1 ? PARAM_SPECS.find((p) => p.key === keys[0]) : undefined;
      return spec ? `Changed ${spec.label.toLowerCase()}` : keys.length === 1 ? 'Changed a world rule' : 'Changed the world rules';
    }
  }
}

/** Such a label inside a sentence: "Undone: killed Bein". Only its first letter changes, never a name. */
export const inSentence = (label: string): string => label.charAt(0).toLowerCase() + label.slice(1);

/**
 * Interventions with the same key belong to one action and share one restore point: every stamp of a brush
 * stroke, and a slider while it is being dragged. Null: always an action of its own.
 */
function actionKey(iv: Intervention): string | null {
  if ('stroke' in iv && iv.stroke) return `${iv.kind}:${iv.stroke}`;
  if (iv.kind === 'setConfig') return `config:${Object.keys(iv.patch).sort().join()}`;
  return null;
}

/** Changes to the same setting this close together (ms) are one drag of its slider. */
const SAME_SETTING_MS = 4000;

export interface HistoryLimits {
  /** Points kept before the user's actions. */
  actions: number;
  /** Points kept at the start of days. */
  days: number;
  /**
   * Creatures over all points together: a crowded world keeps fewer points. A creature with its memories and
   * ties takes about 4.5 kB, so this bounds the memory used. The newest point is always kept.
   */
  creatures: number;
}

export const HISTORY_LIMITS: HistoryLimits = { actions: 12, days: 10, creatures: 16_000 };
/** Phones and tablets have less memory for a web page. */
export const HISTORY_LIMITS_TOUCH: HistoryLimits = { actions: 6, days: 5, creatures: 7_000 };

export class History {
  /** Oldest first. */
  private pts: RestorePoint[] = [];
  private nextId = 1;
  private lastKey: string | null = null;
  private lastKeyAt = -Infinity;
  private dayMark = -1;

  constructor(private readonly limits: HistoryLimits = HISTORY_LIMITS) {}

  /** Every point, newest first. */
  get points(): readonly RestorePoint[] {
    return [...this.pts].reverse();
  }

  /** The point Undo goes back to: just before the user's latest action (null: nothing to undo). */
  get undoPoint(): RestorePoint | null {
    for (let i = this.pts.length - 1; i >= 0; i--) if (this.pts[i].kind === 'action') return this.pts[i];
    return null;
  }

  point(id: number): RestorePoint | null {
    return this.pts.find((p) => p.id === id) ?? null;
  }

  /** Forget everything (another world was started or loaded). */
  clear(): void {
    this.pts = [];
    this.lastKey = null;
    this.dayMark = -1;
  }

  /** Call just before `iv` is queued on `sim`. True when a new point was made (false: part of the same action). */
  before(sim: Simulation, iv: Intervention, now: number): boolean {
    const key = actionKey(iv);
    const same = key !== null && key === this.lastKey && (iv.kind !== 'setConfig' || now - this.lastKeyAt < SAME_SETTING_MS);
    this.lastKey = key;
    this.lastKeyAt = now;
    if (same) return false;
    this.add('action', actionLabel(iv, sim), sim);
    return true;
  }

  /** The latest action turned out to change nothing: forget its point, there is nothing to undo. */
  dropAction(): void {
    const p = this.undoPoint;
    if (p) this.pts.splice(this.pts.indexOf(p), 1);
  }

  /** Call after ticks ran: makes a point when a new day has begun since the last call. */
  tick(sim: Simulation): void {
    const day = Math.floor(sim.state.env.day);
    if (day === this.dayMark) return;
    const first = this.dayMark === -1;
    this.dayMark = day;
    // the first call only takes note of the day, unless the world is brand new: day 1 is a point too
    if (first && sim.tick > 1) return;
    this.add('day', '', sim);
  }

  /**
   * Go back to `p`: gives the world to continue with and forgets the points after it, whose future is gone.
   * The world being left is kept as one 'left' point, so the user can return to it.
   * An 'action' point is used up (its action no longer happened).
   */
  goTo(p: RestorePoint, leaving: Simulation): Simulation {
    const i = this.pts.indexOf(p);
    const kept = this.pts.slice(0, i < 0 ? 0 : p.kind === 'day' ? i + 1 : i).filter((q) => q.kind !== 'left');
    this.pts = kept;
    this.lastKey = null;
    if (p.kind !== 'left') this.add('left', '', leaving);
    this.dayMark = Math.floor(p.state.env.day);
    return simFromClone(p.state); // the point itself stays as it is and may be used again
  }

  private add(kind: RestorePoint['kind'], label: string, sim: Simulation): void {
    this.pts.push({ id: this.nextId++, kind, label, tick: sim.tick, population: sim.population, state: copyState(sim) });
    this.trim();
  }

  private trim(): void {
    const dropOldest = (kind: RestorePoint['kind'], keep: number) => {
      let n = this.pts.filter((p) => p.kind === kind).length;
      while (n-- > keep) this.pts.splice(this.pts.findIndex((p) => p.kind === kind), 1);
    };
    dropOldest('action', this.limits.actions);
    dropOldest('day', this.limits.days);
    dropOldest('left', 1);
    let total = 0;
    for (const p of this.pts) total += p.population;
    while (total > this.limits.creatures && this.pts.length > 1) total -= this.pts.shift()!.population;
  }
}
