// OWNER: UI shell (time machine). Restore points kept in memory: one just before each thing the user does to
// the world (Undo) and one every half day (go back in time). A point is an exact copy of the simulation
// state, both random streams included, so the world that goes on from it is the one that would have been.
// Any moment between two points can be reached as well: from the nearest earlier point the world runs forward,
// with everything the user did at the same ticks (Route, Trip), and it is the same world again to the last bit.
// No DOM in here, so it is tested in Node.
import { PARAM_SPECS } from '../sim/config';
import { careAt, careDone, landDone } from '../sim/deeds';
import { DISASTER_INFO } from '../sim/disasters';
import { kindnesses } from '../sim/interventions';
import { cap } from '../sim/logtext';
import { simFromClone } from '../sim/persistence';
import type { Simulation } from '../sim/simulation';
import type { Intervention, InterventionRecord, SimState } from '../sim/types';
import { deedsOf } from './replay';
import { isSent } from './sender';

export interface RestorePoint {
  readonly id: number;
  /**
   * 'action': taken just before the user did `label`. 'day': the start of a day. 'moment': any other (noon, where a
   * loaded world goes on, on the way to a moment the user went to).
   * 'left': the end of a run, as it was when the user went to an earlier moment or to another run, so going back
   * is not a loss either.
   */
  readonly kind: 'action' | 'day' | 'moment' | 'left';
  /** What the user did just after an 'action' point ("Meteor", "Added food"), or last in a run that was left ('left'); empty for the others. */
  readonly label: string;
  readonly tick: number;
  readonly population: number;
  readonly state: SimState;
  /** What it takes in memory, counted in creatures (see HistoryLimits). */
  readonly size: number;
  /**
   * For an action done at an earlier moment of a run that was watched again: that run (-1: it is no longer kept).
   * 0: an ordinary action at the end of a run.
   */
  readonly watched: number;
}

/**
 * An independent copy of plain data: what structuredClone gives, in a third of its time (a spread takes over the
 * shape of an object as it is). It is made before every action, and a crowded world is a few megabytes.
 * What `v` holds under the name `share` is not copied but shared.
 */
function copyPlain<T>(v: T, share?: string): T {
  if (typeof v !== 'object' || v === null) return v;
  if (ArrayBuffer.isView(v)) return (v as unknown as Uint8Array).slice() as unknown as T;
  if (Array.isArray(v)) {
    const list: unknown[] = v.slice();
    for (let i = 0; i < list.length; i++) if (typeof list[i] === 'object') list[i] = copyPlain(list[i]);
    return list as T;
  }
  const o = { ...v } as Record<string, unknown>;
  for (const k in o) if (typeof o[k] === 'object' && k !== share) o[k] = copyPlain(o[k]);
  return o as T;
}

/** An exact, independent copy of a simulation's state (between ticks); simFromClone() makes it run again. */
export function copyState(sim: Simulation): SimState {
  const { state } = sim;
  // the live generators are the truth: state only holds their last snapshot (see Simulation.step)
  state.rngState = sim.rng.getState();
  state.disasterRngState = sim.disasterRng.getState();
  // What never changes again is shared by all points, instead of being held by each: the stories of the dead, the
  // records set aside, and every statistics sample but the newest (taking the next one still changes that).
  const { lineage, stats } = state;
  const { samples } = stats;
  const copy = copyPlain<SimState>({ ...state, lineage: [], stats: { ...stats, samples: samples.slice(-1) } }, 'remembered');
  copy.lineage = lineage.map((l) => copyPlain(l, 'story'));
  copy.stats.samples = [...samples.slice(0, -1), ...copy.stats.samples];
  return copy;
}

/**
 * What an intervention does, in a few plain words, for "Undo: …" and the go-back list. `tick`: when it was done;
 * without one it is about to be done now.
 */
export function actionLabel(iv: Intervention, sim: Simulation, tick?: number): string {
  switch (iv.kind) {
    case 'spawn':
      return iv.count === 1 ? 'Added a creature' : 'Added creatures';
    case 'remove':
      return 'Removed creatures';
    case 'killAgent':
      return `Killed ${sim.getAgent(iv.id)?.name ?? 'a creature'}`;
    case 'boostAgent': {
      const a = sim.getAgent(iv.id);
      const name = a?.name ?? sim.lineageById.get(iv.id)?.name;
      if (!name) return 'Fed and healed a creature'; // as the tool is called
      return cap(careDone(tick !== undefined ? careAt(sim.state, iv.id, tick) : a ? [...kindnesses(a), a.infection > 0 ? 'cured' : ''].join(' ') : '', name));
    }
    case 'addFood':
      return 'Added food';
    case 'removeFood':
      return 'Removed food';
    case 'fertilize':
      return iv.amount < 0 ? 'Drained the soil' : 'Enriched the soil';
    case 'paintTerrain':
      return cap(landDone(iv.terrain));
    case 'disaster':
      return DISASTER_INFO[iv.disaster]?.label ?? 'Disaster';
    case 'setConfig': {
      const keys = Object.keys(iv.patch);
      const spec = keys.length === 1 ? PARAM_SPECS.find((p) => p.key === keys[0]) : undefined;
      return spec ? `Changed ${spec.label.toLowerCase()}` : keys.length === 1 ? 'Changed a world rule' : 'Changed the world rules';
    }
  }
}

/** Such a label inside a sentence: "Undone: added food". Only its first letter changes, never a name. */
export const inSentence = (label: string): string => label.charAt(0).toLowerCase() + label.slice(1);

/**
 * What Undo brought back, counted on the world it leads to: "all 14 are alive again", "Bein is alive again". Where
 * the action (`label`) had cost no lives, what was taken back: "added food".
 */
export function undoneWords(left: Simulation, back: Simulation, label: string): string {
  const dead = back.state.agents.filter((a) => {
    const r = a.alive && left.lineageById.get(a.id);
    return r && r.deathTick === back.tick && (r.deathCause === 'disaster' || r.deathCause === 'smitten' || r.deathCause === 'removed');
  });
  if (!dead.length) return inSentence(label);
  return dead.length === 1 ? `${dead[0].name} is alive again` : `all ${dead.length.toLocaleString('en-US')} are alive again`;
}

/** What the user did last in a run: by that two runs that were left are told apart. */
function lastDeed(pts: readonly RestorePoint[]): string {
  let last = '';
  for (const p of pts) if (p.kind === 'action') last = p.label;
  return last;
}

/** The same of a world that was opened again: from the record of what the user did. */
function lastOf(sim: Simulation): string {
  const last = deedsOf(sim.state.interventionLog).reverse().find((r) => !isSent(sim, r));
  return last ? actionLabel(last.intervention, sim, last.tick) : '';
}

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
  /** Points just before the user's latest actions that stay for Undo. In a crowded world the latest always stays, the others for two days, if yesterday stays near. */
  undo: number;
  /** Runs kept besides the one on screen. */
  runs: number;
  /**
   * Memory for all points together, counted in creatures: one with its memories and ties takes about 5 kB, the
   * land and the statistics of a point as much as a few hundred of them. A crowded world keeps fewer points.
   */
  creatures: number;
}

/** About 120 MB. */
export const HISTORY_LIMITS: HistoryLimits = { undo: 6, runs: 3, creatures: 24_000 };
/** Phones and tablets have less memory for a web page: about 45 MB. */
export const HISTORY_LIMITS_TOUCH: HistoryLimits = { undo: 3, runs: 2, creatures: 9_000 };

const sizeOf = (s: SimState): number => s.agents.length + 100 + Math.round(s.stats.samples.length / 4 + s.lineage.length / 40);

/** Counts midnights and noons: a point is made at each. */
const halfDay = ({ state: { env } }: Simulation): number => 2 * env.day + (env.timeOfDay < 0.5 ? 0 : 1);

/** One course of events: the points on it and, unless it is on screen at its end, its latest moment. */
interface Run {
  readonly id: number;
  /** Oldest first. Runs that branched off from each other share the points before the branch. */
  pts: RestorePoint[];
  /** Null while the run goes on, on screen. */
  end: RestorePoint | null;
  /** The tick it began or branched off at, and whether the user did anything in it since. */
  since: number;
  acted: boolean;
  /** The app's own name for it: where it is kept on this device. */
  slot?: string;
}

/** The way to a moment of the run on screen: from the nearest point before it, with what the user did meanwhile. */
export interface Route {
  readonly base: RestorePoint;
  readonly tick: number;
  /** What the user did between the two, to be done again at the same ticks. */
  readonly again: InterventionRecord[];
  /** What the user did from that moment on. It happens again too, until the user does something else. */
  readonly later: InterventionRecord[];
  /** Called a day and half a day before the end of the way: kept, so that from there the day before is near as well. */
  readonly keep?: (sim: Simulation) => void;
}

function setReplay(sim: Simulation, list: readonly InterventionRecord[]): void {
  if (list.length) sim.state.pendingReplay = structuredClone(list) as InterventionRecord[];
  else delete sim.state.pendingReplay;
}

/** On the way to a moment: the world runs forward from a restore point, a slice at a time, so the page stays alive. */
export class Trip {
  readonly sim: Simulation;

  constructor(readonly route: Route) {
    this.sim = simFromClone(route.base.state);
    delete this.sim.state.pendingQueue; // what waited there was done one tick later, so it is in route.again
    setReplay(this.sim, route.again);
  }

  /** How much of the way is behind (0 to 1). */
  get part(): number {
    const { base, tick } = this.route;
    return tick > base.tick ? (this.sim.tick - base.tick) / (tick - base.tick) : 1;
  }

  /** Go on for about `ms`. True once the moment is reached. */
  run(ms: number): boolean {
    const { sim, route } = this;
    const half = Math.round(sim.config.dayLength / 2);
    const end = performance.now() + ms;
    while (sim.tick < route.tick && performance.now() < end) {
      sim.step();
      const left = route.tick - sim.tick;
      if (left === half || left === 2 * half) route.keep?.(sim);
    }
    return sim.tick >= route.tick;
  }
}

/** Does the way to "just before tick `tick`" lead over this point? One made after the first of several actions at that tick comes too late. */
const isBefore = (p: RestorePoint, tick: number): boolean => p.tick < tick || (p.tick === tick && (p.state.interventionLog.at(-1)?.tick ?? -1) < tick);

export class History {
  /** The run on screen: at its end, or (when `run.end` is set) at an earlier moment of it that is watched again. */
  private run: Run = { id: 1, pts: [], end: null, since: 0, acted: false };
  /** Runs left behind, the latest first. */
  private others: Run[] = [];
  private nextId = 2;
  /** The world on screen waits to do again what the user did later in this run (state.pendingReplay). */
  private repeats = false;
  private sim: Simulation | null = null;
  /** The tick at which the world on screen was opened again (null: it began here). What had been kept before that is gone. */
  opened: number | null = null;
  private lastKey: string | null = null;
  private lastKeyAt = -Infinity;
  private mark = -1; // the half day of the latest call of tick()

  constructor(private readonly limits: HistoryLimits = HISTORY_LIMITS) {}

  /** Every point of the run on screen up to the moment on screen, newest first, after the ends of runs that were left. */
  get points(): readonly RestorePoint[] {
    const ends = [this.run, ...this.others].flatMap((r) => (r.end ? [r.end] : []));
    return [...ends, ...this.past().reverse()];
  }

  /** The whole run on screen, oldest first, also what lies ahead of an earlier moment that is watched again. */
  get path(): readonly RestorePoint[] {
    return this.run.end ? [...this.run.pts, this.run.end] : this.run.pts;
  }

  /** The end of the run on screen while an earlier moment of it is watched again (null: the world is at the end). */
  get end(): RestorePoint | null {
    return this.run.end;
  }

  /** The latest run left behind that has the same slot as the one on screen (null: there is none): it has to be kept beside that one. */
  get beside(): RestorePoint | null {
    return this.others.find((r) => r.end && r.slot === this.run.slot)?.end ?? null;
  }

  /** The ends of other runs that can be returned to, the latest first. */
  get left(): readonly RestorePoint[] {
    return this.others.flatMap((r) => (r.end ? [r.end] : []));
  }

  get slot(): string | undefined {
    return this.run.slot;
  }
  set slot(name: string | undefined) {
    this.run.slot = name;
  }

  /** The point Undo goes back to: just before the user's latest action (null: nothing to undo). */
  get undoPoint(): RestorePoint | null {
    const past = this.past();
    for (let i = past.length - 1; i >= 0; i--) if (past[i].kind === 'action') return past[i];
    return null;
  }

  /**
   * The action that made the run on screen a branch of another one (null: it is none, or that is not kept). Its
   * state waits to do again what the user did later in the other run: continued, it is that run as it was.
   */
  get branchPoint(): RestorePoint | null {
    return this.past().reverse().find((p) => p.watched !== 0) ?? null;
  }

  /**
   * The world just before everything the user did at the moment of the action `p` was taken before: the changes made
   * at one tick, so also all of one pause, are one change to whoever asks what they did. Where the point of the first
   * of them is no longer kept, an earlier one that does again what the user did until then.
   */
  momentOf(p: RestorePoint, sim: Simulation): RestorePoint {
    if (p.watched !== 0) return p; // the run as it was
    const done = (s: SimState): number => s.interventionLog.length + (s.interventionLogDropped ?? 0);
    const { interventionLog: log } = sim.state;
    const gone = sim.state.interventionLogDropped ?? 0;
    const first = log.findIndex((r) => r.tick >= p.tick) + gone; // so many entries are older than this moment
    if (first < gone) return p;
    const before = this.past().filter((q) => q.watched === 0 && q.tick <= p.tick && done(q.state) <= first);
    const same = before.find((q) => q.kind === 'action' && q.tick === p.tick);
    if (same) return same;
    const base = before.pop();
    if (!base || done(base.state) < gone) return p;
    return { ...p, state: { ...base.state, pendingReplay: [...log.slice(done(base.state) - gone, first - gone), ...(p.state.pendingReplay ?? [])] } };
  }

  /** The latest action of the run on screen for which `ok` holds: the point just before it (null: there is none). */
  lastAction(ok: (p: RestorePoint) => boolean): RestorePoint | null {
    return this.past().reverse().find((p) => p.kind === 'action' && ok(p)) ?? null;
  }

  point(id: number): RestorePoint | null {
    return this.points.find((p) => p.id === id) ?? null;
  }

  /** Another world is on screen: forget everything, and keep its first moment. */
  start(sim: Simulation): void {
    this.clear();
    this.sim = sim;
    this.run.since = sim.tick;
    this.run.acted = sim.state.interventionLog.length > 0; // before it was opened again
    this.mark = halfDay(sim);
    this.opened = sim.tick || null;
    this.add(this.make(sim.tick ? 'moment' : 'day', '', sim));
  }

  /** The first moment of the world that was opened again could be made anew: any moment since can be reached from it. */
  startsWith(first: Simulation): void {
    this.add(this.make('day', '', first));
  }

  /**
   * What the user did before the moment on screen and no kept point leads to any more, the latest first and at most
   * `most`: each can still be reached from an earlier point. All that was done at one tick is one entry.
   */
  olderDeeds(sim: Simulation, most: number): { tick: number; label: string }[] {
    const past = this.past();
    if (most <= 0 || !past.length) return [];
    const near = new Set(past.filter((p) => p.kind === 'action').map((p) => p.tick));
    const list: { tick: number; label: string; more: number }[] = [];
    for (const r of deedsOf(sim.state.interventionLog).reverse()) {
      const { tick, intervention } = r;
      if (!isBefore(past[0], tick) || (list.length === most && list[most - 1].tick !== tick)) break;
      if (near.has(tick) || isSent(sim, r)) continue;
      const label = actionLabel(intervention, sim, tick);
      const last = list[list.length - 1];
      if (last?.tick === tick) Object.assign(last, { label, more: last.more + 1 });
      else list.push({ tick, label, more: 0 });
    }
    return list.map(({ tick, label, more }) => ({ tick, label: more ? `${label} and ${more} more` : label }));
  }

  /**
   * The world has run again to just before something the user did (`label`): a point to take it back from, as if it had
   * been kept. What the maker of a link did after it in `sim`, the world on screen, still happens then.
   */
  beforeDeed({ sim: there, route }: Trip, label: string, sim: Simulation): RestorePoint {
    setReplay(there, route.later.filter((r) => isSent(sim, r)));
    const p = { ...this.make('action', label, there), watched: 0 }; // it was done in this run, whatever is watched now
    this.add(p);
    return p;
  }

  /**
   * The world on screen is open again as it was when it was closed, and so is what was kept beside it. `own`: that is
   * the end of its run, and an earlier moment of it was on screen (until the user does something, everything happens
   * as it did). Otherwise it is another run, which had been left for this one and can be returned to.
   */
  resume(world: Simulation | RestorePoint, own: boolean): void {
    const end = 'kind' in world ? world : this.make('left', lastOf(world), world);
    if (own) {
      this.run.end = end;
      this.repeats = true;
    } else this.others.push({ id: this.nextId++, pts: this.run.pts.filter((p) => !p.tick), end, since: 0, acted: true, slot: this.run.slot });
    this.trim();
  }

  /** Forget everything. */
  clear(): void {
    this.run = { id: this.nextId++, pts: [], end: null, since: 0, acted: false };
    this.others = [];
    this.repeats = false;
    this.lastKey = null;
    this.mark = -1;
  }

  /** Call just before `iv` is queued on `sim`. True when a new point was made (false: part of the same action). */
  before(sim: Simulation, iv: Intervention, now: number): boolean {
    this.sim = sim;
    const key = actionKey(iv);
    const same = key !== null && key === this.lastKey && (iv.kind !== 'setConfig' || now - this.lastKeyAt < SAME_SETTING_MS);
    this.lastKey = key;
    this.lastKeyAt = now;
    if (same) return false;
    const p = this.make('action', actionLabel(iv, sim), sim);
    if (this.run.end) {
      // the first new thing at an earlier moment: from here on it is another run, and the old one stays complete
      this.others.unshift(this.run);
      this.run = { id: this.nextId++, pts: this.past(), end: null, since: sim.tick, acted: true };
    }
    // what the user did later in the old run belongs to that one
    if (this.repeats) delete sim.state.pendingReplay;
    this.repeats = false;
    this.run.acted = true;
    this.add(p);
    return true;
  }

  /**
   * The latest action turned out to change nothing: forget its point, there is nothing to undo. Where it was the first
   * new thing at an earlier moment, it has begun no other run either: gives the world that goes on as that run did.
   */
  dropAction(): Simulation | null {
    const p = this.undoPoint;
    if (!p) return null;
    const watched = p.watched > 0 ? this.others.find((r) => r.id === p.watched) : undefined;
    if (watched) {
      this.others = this.others.filter((r) => r !== watched);
      this.run = watched;
      this.repeats = true;
      return this.show(simFromClone(p.state));
    }
    this.run.pts = this.run.pts.filter((q) => q !== p);
    return null;
  }

  /** Call after every tick, or after a few: makes a point when midnight or noon has passed since the last call. */
  tick(sim: Simulation): void {
    this.sim = sim;
    const r = this.run;
    if (r.end && sim.tick > r.end.tick) {
      // watched again to its end, and on: this is the run itself once more
      r.pts.push({ ...r.end, kind: 'moment' });
      r.end = null;
      this.repeats = false;
    }
    const half = halfDay(sim);
    if (half === this.mark) return;
    const first = this.mark === -1;
    this.mark = half;
    // the first call only takes note of the time, unless the world is brand new: day 1 is a point too
    if (first && sim.tick > 1) return;
    // watched again: there may be one already
    if (r.end && r.pts.some((p) => Math.abs(p.tick - sim.tick) < sim.config.dayLength / 4)) return;
    this.add(this.make(half % 2 ? 'moment' : 'day', '', sim));
  }

  /**
   * Go to a kept point at once: to just before an action, which is then taken back (Undo), to the end of a run
   * that was left, or to another moment of the run on screen. Gives the world to continue with.
   */
  goTo(p: RestorePoint, leaving: Simulation): Simulation {
    const home = [this.run, ...this.others].find((r) => r.end === p);
    if (home) {
      if (home !== this.run) {
        this.leave(leaving);
        this.others = this.others.filter((r) => r !== home);
        this.run = home;
      }
      home.end = null;
      this.repeats = false;
      return this.show(simFromClone(p.state));
    }
    if (p.kind !== 'action') {
      const { log, waiting, after } = this.record(leaving);
      return this.arrive(new Trip({ base: p, tick: p.tick, again: [], later: [...log.slice(Math.max(0, after(p))), ...waiting] }), leaving);
    }
    const past = this.run.pts.slice(0, Math.max(0, this.run.pts.indexOf(p)));
    this.leave(leaving);
    const watched = this.others.find((r) => r.id === p.watched);
    if (watched) {
      // the action was the first new thing at an earlier moment of that run: back to watching it
      this.others = this.others.filter((r) => r !== watched);
      this.run = watched;
    } else this.run = { id: this.nextId++, pts: past, end: null, since: p.tick, acted: false };
    this.repeats = p.watched !== 0;
    return this.show(simFromClone(p.state));
  }

  /** The first and the last moment of the run on screen that can be gone to, and the moment on screen. */
  span(sim: Simulation): { from: number; to: number; now: number } {
    return { from: this.run.pts[0]?.tick ?? sim.tick, to: this.run.end?.tick ?? sim.tick, now: sim.tick };
  }

  /**
   * The way to the moment just before tick `tick` of the run on screen runs, and before whatever the user did at
   * that very tick. Where the record of the user's actions no longer reaches back far enough (it keeps the newest
   * LIMITS.interventionLog), only the kept points themselves can be gone to, so `tick` of the result may be
   * earlier. Null: nothing earlier is kept.
   */
  route(tick: number, sim: Simulation): Route | null {
    const { pts, end } = this.run;
    const { log, waiting, after } = this.record(sim);
    const to = Math.min(Math.max(Math.round(tick), pts[0]?.tick ?? sim.tick), end?.tick ?? sim.tick);
    const before = pts.filter((p) => isBefore(p, to));
    let base = before.filter((p) => after(p) >= 0).at(-1);
    // the world on screen is a moment of this run too, and perhaps nearer
    if (end && sim.tick <= to && sim.tick > (base?.tick ?? -1)) base = this.make('moment', '', sim);
    let at = to;
    if (!base) {
      base = before.at(-1);
      if (!base) return null;
      at = base.tick;
    }
    const i = Math.max(0, after(base));
    let j = i;
    while (j < log.length && log[j].tick < at) j++;
    const { run } = this;
    const keep = (s: Simulation): void => {
      if (run === this.run) this.add(this.make('moment', '', s), at);
    };
    return { base, tick: at, again: log.slice(i, j), later: [...log.slice(j), ...waiting], keep };
  }

  /** What the user did in the run on screen, up to its end, and what still waits there to be done again. */
  private record(sim: Simulation): { log: InterventionRecord[]; waiting: InterventionRecord[]; after: (p: RestorePoint) => number } {
    const s = this.run.end?.state ?? sim.state;
    const dropped = s.interventionLogDropped ?? 0;
    return {
      log: s.interventionLog,
      waiting: s.pendingReplay ?? [],
      // index in `log` of the first thing the user did after the point (below 0: it is no longer in there)
      after: (p) => (p.state.interventionLogDropped ?? 0) + p.state.interventionLog.length - dropped,
    };
  }

  /**
   * The trip has reached its moment: an earlier (or later) one of the run on screen, which is kept to its end.
   * The world goes on from there as it did, with everything the user did, until the user does something new.
   */
  arrive(trip: Trip, leaving: Simulation): Simulation {
    const { route, sim } = trip;
    leaving.applyPending(); // what the user did just now belongs to the run being left
    this.run.end ??= this.make('left', lastDeed(this.run.pts), leaving);
    setReplay(sim, route.later);
    this.repeats = true;
    this.show(sim);
    this.trim(); // a long way has left two points close to its end (Route.keep), so the moment itself needs none
    return sim;
  }

  // ------------------------------------------------------------------ keeping

  /** The points of the run on screen up to the moment on screen, oldest first. */
  private past(): RestorePoint[] {
    const { pts, end } = this.run;
    if (!end || !this.sim) return [...pts];
    const now = this.sim.tick;
    return pts.filter((p) => p.tick < now || (p.tick === now && p.kind !== 'action'));
  }

  private show(sim: Simulation): Simulation {
    this.sim = sim;
    this.lastKey = null;
    this.mark = halfDay(sim);
    return sim;
  }

  /** Another run comes on screen: this one is kept with its end, unless nothing of its own has happened in it. */
  private leave(sim: Simulation): void {
    const r = this.run;
    if (!r.end) {
      if (!r.acted && sim.tick - r.since < sim.config.dayLength / 2) return;
      sim.applyPending();
      r.end = this.make('left', lastDeed(r.pts), sim);
    }
    this.others.unshift(r);
  }

  private make(kind: RestorePoint['kind'], label: string, sim: Simulation): RestorePoint {
    const watched = kind === 'action' && this.repeats ? (this.run.end ? this.run.id : -1) : 0;
    return { id: this.nextId++, kind, label, tick: sim.tick, population: sim.population, state: copyState(sim), size: sizeOf(sim.state), watched };
  }

  /** `goal`: the tick the user is on the way to. */
  private add(p: RestorePoint, goal?: number): void {
    const pts = this.run.pts;
    const done = (q: RestorePoint): number => q.state.interventionLog.length + (q.state.interventionLogDropped ?? 0);
    let i = pts.length;
    while (i > 0 && (pts[i - 1].tick > p.tick || (pts[i - 1].tick === p.tick && done(pts[i - 1]) > done(p)))) i--;
    pts.splice(i, 0, p);
    this.trim(p, goal);
  }

  /** Stay within the limits: drop what is missed least, a point or a whole run. `fresh`: just made, never dropped. */
  private trim(fresh?: RestorePoint, goal?: number): void {
    this.others.length = Math.min(this.others.length, this.limits.runs);
    for (;;) {
      const runs = [this.run, ...this.others];
      const all = new Set(runs.flatMap((r) => (r.end ? [...r.pts, r.end] : r.pts)));
      let total = 0;
      for (const p of all) total += p.size;
      if (total <= this.limits.creatures) return;
      const now = this.sim?.tick ?? 0;
      const day = this.sim?.config.dayLength ?? 600;
      const undo = this.run.pts.filter((p) => p.kind === 'action').slice(-this.limits.undo).filter((p, i, all) => i === all.length - 1 || now - p.tick <= 2 * day);
      const stay = new Set([fresh, this.run.pts[0], ...undo]);
      const here = this.near(goal ?? now);
      const end = this.near(this.run.end?.tick ?? now);
      const spare = (...keep: RestorePoint[]) => this.leastMissed(runs, new Set([...stay, ...keep]));
      let p = spare(...here, ...end);
      if (!p && [...here, ...end].some((q) => !stay.has(q))) {
        // rather one action less to undo (its moment can still be gone to) than a long way to yesterday, and that
        // matters more where the user is than at the end of the run
        p = undo.slice(0, -1).find((q) => q !== fresh && !here.includes(q) && !end.includes(q)) ?? spare(...here, ...end.slice(0, 1)) ?? spare(...here.slice(0, 1), ...end.slice(0, 1));
      }
      if (!p && this.others.length) {
        this.others.pop();
        continue;
      }
      // only what should stay is left: the oldest goes, the newest never
      p ??= this.run.pts.find((q) => q !== fresh) ?? null;
      if (!p) return;
      for (const r of runs) r.pts = r.pts.filter((q) => q !== p);
    }
  }

  /**
   * The way back that is taken most often is a short one, up to a day. These points keep it short, seen from tick
   * `now`: from the newest one that is a day old, as few as there can be without a gap of more than half a day.
   */
  private near(now: number): RestorePoint[] {
    const past = this.run.pts.filter((p) => p.tick <= now);
    const day = this.sim?.config.dayLength ?? 600;
    const near: RestorePoint[] = [];
    let i = past.length - 1;
    while (i > 0 && past[i].tick > now - day) i--;
    while (i >= 0 && i < past.length) {
      near.push(past[i]);
      if (now - past[i].tick <= day / 2) break;
      let next = i + 1;
      while (next + 1 < past.length && past[next + 1].tick - past[i].tick <= day / 2) next++;
      i = next;
    }
    return near;
  }

  /**
   * The point whose loss makes the ways longest least. A moment between it and the next point would be reached
   * from the point before it: that is (gap before) x (gap after) more ticks in all. Moments long ago are wanted
   * less often, those of runs that were left less still, so the gaps grow with age but stay in proportion.
   */
  private leastMissed(runs: Run[], stay: ReadonlySet<RestorePoint | undefined>): RestorePoint | null {
    const day = this.sim?.config.dayLength ?? 600;
    const loss = new Map<RestorePoint, number>();
    runs.forEach((r, k) => {
      const now = r.end?.tick ?? this.sim?.tick ?? 0;
      r.pts.forEach((p, i) => {
        if (stay.has(p)) return;
        const before = i ? p.tick - r.pts[i - 1].tick : 4 * day;
        const after = (r.pts[i + 1]?.tick ?? now) - p.tick;
        const l = (((before + 1) * (after + 1)) / (Math.max(0, now - p.tick) + day) ** 1.5) * (k ? 0.25 : 1);
        loss.set(p, Math.max(l, loss.get(p) ?? 0));
      });
    });
    let least: RestorePoint | null = null;
    for (const [p, l] of loss) if (!least || l < loss.get(least)!) least = p;
    return least;
  }
}
