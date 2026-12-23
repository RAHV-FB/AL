// OWNER: saving and replay. A link that repeats what its maker did also shows it: what the link holds in words for
// somebody who has never seen the app, and, once the world runs, which change comes next and where, so that the map
// is there when it happens, what to say about it, and what to look forward to until then. No DOM in here, so it is
// tested in Node (app.ts moves the map and draws the label, share.ts asks).
import type { Camera } from '../render/camera';
import { placeName } from '../sim/logtext';
import type { Simulation } from '../sim/simulation';
import type { Disaster, Intervention, InterventionRecord, SimConfig } from '../sim/types';
import { clockOfTick, dayOfTick } from './analytics';
import { fmtInt, plural } from './dom';
import { actionLabel, inSentence } from './history';
import { changesMade, type LinkWishes } from './link';
import { markSent } from './sender';
import { listOf } from './story-base';
import { settingName, settingValue } from './story-data';

/** At most this many changes are listed one by one. */
const LISTED = 6;

/** One change, to follow its time: "dropped a meteor in the west", "set plant regrowth to 0.6". `here`: the place in other words. */
function sayChange(iv: Intervention, tick: number, sim: Simulation, here?: string): string {
  if (iv.kind === 'spawn') return `added ${plural(iv.count, 'creature')}${iv.tribe === 'new' ? ` as a new tribe${iv.tribeName ? ` called ${iv.tribeName}` : ''}` : ''}`;
  if (iv.kind === 'disaster') {
    const where = iv.radius > 0 ? ` ${here ?? `in the ${placeName(sim, iv.x, iv.y)}`}` : ' on the whole map';
    return iv.disaster === 'meteor' ? `dropped a meteor${where}` : `started ${iv.disaster === 'bloom' ? 'an abundance' : `a ${iv.disaster === 'coldsnap' ? 'cold snap' : iv.disaster}`}${where}`;
  }
  if (iv.kind === 'setConfig') {
    const all = Object.entries(iv.patch) as [keyof SimConfig, unknown][];
    const said = all.slice(0, 3).map(([k, v]) => (typeof v === 'boolean' ? `switched ${settingName(k)} ${v ? 'on' : 'off'}` : `set ${settingName(k)} to ${settingValue(v)}`));
    return listOf(all.length > 3 ? [...said, `changed ${all.length - 3} more settings`] : said);
  }
  return inSentence(actionLabel(iv, sim, tick));
}

/** The changes in a link, one line each: "Day 1, 19:20: added 14 creatures". `sim`: the world it starts, for its clock and its map. */
export function changeLines(replay: readonly InterventionRecord[], sim: Simulation): string[] {
  const made = changesMade(replay);
  const lines = made.slice(0, made.length > LISTED + 1 ? LISTED : made.length).map((x) => `${clockOfTick(sim, x.tick)}: ${sayChange(x.intervention, x.tick, sim)}`);
  const more = made.length - lines.length;
  if (more > 0) lines.push(`and ${fmtInt(more)} more until ${clockOfTick(sim, made[made.length - 1].tick).replace(/^Day/, 'day').split(',')[0]}`);
  return lines;
}

/** What somebody finds who opens the link: "They dropped a meteor on it on day 1. Watch what happens." */
export function letterText(replay: readonly InterventionRecord[], sim: Simulation, wishes: LinkWishes): string {
  const made = changesMade(replay);
  const day = (r: InterventionRecord): string => `on day ${fmtInt(dayOfTick(sim, r.tick))}`;
  const did = (r: InterventionRecord): string => `${sayChange(r.intervention, r.tick, sim, 'on it')} ${day(r)}`;
  const [first, second] = made;
  const meteors = made.every((r) => r.intervention.kind === 'disaster' && r.intervention.disaster === 'meteor');
  const what =
    made.length === 1
      ? `They ${did(first)}.`
      : meteors
        ? `They dropped ${fmtInt(made.length)} meteors on it${day(first) === day(made[made.length - 1]) ? '' : ', the first'} ${day(first)}.`
        : made.length === 2
          ? `They ${did(first)} and ${did(second)}.`
          : `They did ${fmtInt(made.length)} things to it. First they ${did(first)}.`;
  const stop = wishes.stopDay ? ` Time stops on day ${fmtInt(wishes.stopDay)}.` : '';
  return `${what} ${wishes.paused ? 'Time waits until you press Play.' : 'Watch what happens.'}${stop}`;
}

/** One thing the maker of the link did: a click, or all the stamps of one brush stroke. */
export interface Scene {
  /** The ticks in which it begins and ends. */
  tick: number;
  end: number;
  iv: Intervention;
  /** The circle it happens in (absent: a rule, the whole map, or one creature, see placeOf). */
  at?: Place;
}

export function scenesOf(replay: readonly InterventionRecord[]): Scene[] {
  const firsts = new Set(changesMade(replay));
  const out: Scene[] = [];
  for (const r of replay) {
    const iv = r.intervention;
    const at = 'x' in iv && !(iv.kind === 'disaster' && iv.radius <= 0) ? { x: iv.x, y: iv.y, r: iv.radius } : undefined;
    const open = out[out.length - 1];
    if (firsts.has(r) || !open) {
      out.push({ tick: r.tick, end: r.tick, iv, at });
      continue;
    }
    open.end = r.tick;
    if (at && open.at) open.at = around(open.at, at); // the stroke so far and this stamp
  }
  return out;
}

/** The smallest circle around two circles. */
function around(a: Place, b: Place): Place {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  if (d + b.r <= a.r) return a;
  if (d + a.r <= b.r) return b;
  const r = (d + a.r + b.r) / 2;
  const part = (r - a.r) / d;
  return { x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part, r };
}

/** Where a scene is on the map just now (null: nowhere in particular). */
export function placeOf(s: Scene, sim: Simulation): Place | null {
  if (s.at) return s.at;
  if (s.iv.kind !== 'killAgent' && s.iv.kind !== 'boostAgent') return null;
  const a = sim.getAgent(s.iv.id);
  return a ? { x: a.x, y: a.y, r: 30 } : null;
}

/** The disaster of a scene that has happened, as the world counts it. */
const disasterOf = ({ iv, tick }: Scene, sim: Simulation): Disaster | undefined =>
  iv.kind === 'disaster' ? sim.state.disasters.find((x) => x.startTick === tick && x.kind === iv.disaster && x.x === iv.x && x.y === iv.y) : undefined;

/** What the maker of the link just did and, where the map cannot tell, what came of it. `here`: the place is in the picture. */
export function sceneText(s: Scene, sim: Simulation, here: boolean, who = 'The sender'): string {
  const { iv, at } = s;
  const where = at ? (here ? 'here' : `in the ${placeName(sim, at.x, at.y)}`) : '';
  const said = `${who} ${sayChange(iv, s.tick, sim, where || undefined)}${at && iv.kind !== 'disaster' ? ` ${where}` : ''}`;
  if (iv.kind !== 'disaster') return `${said}.`;
  const d = disasterOf(s, sim);
  if (iv.disaster === 'meteor' && d) return d.killed ? `${said}: ${fmtInt(d.killed)} killed.` : `${said}. Nobody was killed.`;
  if (iv.disaster === 'plague' && d?.infected) return `${said}: ${fmtInt(d.infected)} infected.`;
  return `${said}.`;
}

/** The same for all that happened at about one moment. `here`: which of the places are in the picture. */
export function scenesText(all: readonly Scene[], sim: Simulation, here: (s: Scene) => boolean): string {
  if (all.length > 1 && all.every((s) => s.iv.kind === 'disaster' && s.iv.disaster === 'meteor')) {
    const killed = all.reduce((n, s) => n + (disasterOf(s, sim)?.killed ?? 0), 0);
    const said = `The sender dropped ${fmtInt(all.length)} meteors${all.every(here) ? ' here' : ''}`;
    return killed ? `${said}: ${fmtInt(killed)} killed.` : `${said}. Nobody was killed.`;
  }
  const said = all.slice(0, 2).map((s, i) => sceneText(s, sim, here(s), i ? 'They also' : 'The sender'));
  if (all.length > 2) said.push(`And ${plural(all.length - 2, 'more change')}.`);
  return said.join(' ');
}

/** What the label on the map says about the change that comes next: "Next change: day 11". `way`: the world runs there quickly. */
export function nextText(s: Scene, sim: Simulation, way = false): string {
  const day = dayOfTick(sim, s.tick);
  const today = day === dayOfTick(sim, sim.tick);
  if (way) return `On the way to ${today ? 'the next change' : `day ${fmtInt(day)}`}`;
  return `Next change: ${today ? 'later today' : `day ${fmtInt(day)}`}`;
}

/** What the show needs of the app, and what it may do there. */
export interface Stage {
  readonly sim: Simulation;
  readonly cam: Pick<Camera, 'x' | 'y' | 'targetZoom' | 'viewW' | 'viewH' | 'worldToScreen'>;
  /** Ticks per second at the speed that is set. */
  readonly pace: number;
  /** The app itself is taking the map somewhere just now. */
  readonly moving: boolean;
  /** The map is in use: it follows a creature, or a finger, a key or a tool is on it. */
  readonly inUse: boolean;
  /** A notice stands on the map. */
  readonly telling: boolean;
  /** Take the map to a place (`p`) where something is about to happen; `first`: where exactly it begins. */
  lookAt(p: Place, zoom: number, first: Place): void;
  /** `place`: where it happened, when that is not in the picture. */
  tell(text: string, place: Place | null): void;
  /** Nothing more of the sender is to come. */
  end(text: string): void;
}

interface Place {
  x: number;
  y: number;
  r: number;
}

/** The map is there this long (seconds) before something happens, and never fewer ticks before it than at normal speed. */
const LEAD_S = 3;
export const LEAD_TICKS = 90;
/** Ticks by which the map is there before something happens. `pace`: ticks per second. */
export const leadOf = (pace: number): number => Math.max(LEAD_TICKS, LEAD_S * pace);
/** A change farther away than this (seconds) has a label on the map, which names its day and offers to go there. */
const WAIT_S = 15;
/** What happens soon after a notice waits this long (ms), and is told together. */
const TELL_GAP = 2500;
/** After a notice about one change, this long (ms) passes before the label speaks of the next, and before the end is told. */
const CALM = 3000;
/** The map settles for this long (ms) after the app has moved it. */
const SETTLE = 1500;
/** After so long (ms) without a frame something else was on screen. */
const AWAY = 2000;

/** The zoom at which a place fills the picture, with what is around it (`largest`: the largest circle in it). */
const closeUp = (p: Place, largest: number, cam: Stage['cam']): number => Math.min(1.6, Math.min(cam.viewW, cam.viewH) / Math.max(1, 3 * largest, 2.2 * p.r));

function onScreen(p: Place, cam: Stage['cam'], margin: number): boolean {
  const q = cam.worldToScreen(p.x, p.y);
  return q.x >= cam.viewW * margin && q.x <= cam.viewW * (1 - margin) && q.y >= cam.viewH * margin && q.y <= cam.viewH * (1 - margin);
}

/** The world on screen still waits for this change (it does not when it went another way since). */
const waits = (s: Scene, sim: Simulation): boolean => sim.state.pendingReplay?.some((r) => r.tick === s.tick) === true;

/**
 * Follows the changes of a link while its world runs: the map goes there in good time, a notice says what was done, and
 * while the next one is far away a label says when it comes.
 */
export class LinkShow {
  readonly scenes: readonly Scene[];
  /** The next one that has still to happen, and the next one the map has still to be taken to. */
  private next = 0;
  private ahead = 0;
  /** What has happened and was not told yet. */
  private untold: Scene[] = [];
  private toldAt = -Infinity;
  /** The last one of all was told; and then that it was the last (once, also when time goes back). */
  private lastTold = false;
  private ended = false;
  /** The change the label names. */
  private named: Scene | null = null;
  /** Whoever watches has moved the map himself: from then on it is his. */
  private taken = false;
  private map: { x: number; y: number; zoom: number; w: number; h: number } | null = null;
  private settledAt = 0;
  private framedAt = -Infinity;

  /** When the maker of the link did something. */
  readonly ticks: ReadonlySet<number>;

  constructor(replay: readonly InterventionRecord[]) {
    this.scenes = scenesOf(replay);
    this.ticks = new Set(replay.map((r) => r.tick));
  }

  /** The world as it begins, or another moment of it, is on screen. */
  goTo(sim: Simulation): void {
    markSent(sim, this.ticks);
    const i = this.scenes.findIndex((s) => s.end >= sim.tick);
    this.next = this.ahead = i < 0 ? this.scenes.length : i;
    this.untold = [];
    this.lastTold = false;
    this.named = null;
  }

  /** The change that comes next (null: none does). */
  upcoming(sim: Simulation): Scene | null {
    const s = this.scenes[this.next];
    return s && s.tick >= sim.tick && waits(s, sim) ? s : null;
  }

  /** Somebody asked to see the next change: the map may go there, although he has moved it himself. */
  takeMap(): void {
    this.taken = false;
    this.map = null;
    this.ahead = this.next;
  }

  /**
   * The changes that begin within `lead` ticks and were not named yet, as far as one picture has to show them all: the
   * map could not get from one to the next in time. (A disaster has a picture of its own sooner than anything else.)
   */
  comingUp(sim: Simulation, lead: number): Scene[] {
    this.ahead = Math.max(this.ahead, this.next);
    const from = this.ahead;
    const first = this.scenes[from];
    // soon after the one before, half of the time between them belongs to that one
    const half = first && from > 0 ? (first.tick - this.scenes[from - 1].end) / 2 : Infinity;
    if (!first || first.tick - sim.tick > Math.min(lead, half)) return [];
    this.ahead++;
    for (let s = this.scenes[this.ahead]; s && s.tick - this.scenes[this.ahead - 1].end < (s.iv.kind === 'disaster' ? lead / 2 : lead); s = this.scenes[this.ahead]) this.ahead++;
    return this.scenes.slice(from, this.ahead).filter((s) => waits(s, sim));
  }

  /** The changes that have happened since the last call. */
  happened(sim: Simulation): Scene[] {
    const from = this.next;
    while (this.next < this.scenes.length && this.scenes[this.next].end < sim.tick) this.next++;
    const log = sim.state.interventionLog;
    return this.scenes.slice(from, this.next).filter((s) => log.some((r) => r.tick === s.tick && r.intervention.kind === s.iv.kind));
  }

  /** Once per frame, after the map has moved. Returns the change that the label on the map names (null: no label). */
  frame(now: number, on: Stage): Scene | null {
    this.noteMap(now, on);
    const { sim } = on;
    this.look(now, on, this.comingUp(sim, leadOf(on.pace)));
    this.untold.push(...this.happened(sim));
    if (this.untold.length && now - this.toldAt >= TELL_GAP) this.tell(now, on);
    else if (this.lastTold && !this.ended && !on.telling && now - this.toldAt >= CALM) {
      this.ended = true;
      if (sim.population) on.end(`That was ${this.scenes.length > 1 ? 'the last thing' : 'all'} the sender did. The world is yours now.`);
    }
    return (this.named = this.label(now, on));
  }

  /** Take the map to what is about to happen, unless it is well in the picture. */
  private look(now: number, on: Stage, soon: readonly Scene[]): void {
    const { sim, cam } = on;
    const places = this.taken ? [] : soon.flatMap((s) => placeOf(s, sim) ?? []);
    if (!places.length) return;
    const all = places.reduce(around);
    const zoom = closeUp(all, Math.max(...places.map((p) => p.r)), cam);
    const margin = places.length > 1 ? 0.1 : 0.25;
    if (cam.targetZoom >= zoom * 0.7 && places.every((p) => onScreen(p, cam, margin))) return;
    on.lookAt(all, zoom, places[0]);
    this.settledAt = now + SETTLE;
    this.keepMap(cam);
  }

  private tell(now: number, on: Stage): void {
    const { sim, cam } = on;
    this.toldAt = now;
    // a disaster goes before a brush stroke
    const all = this.untold.splice(0).sort((a, b) => Number(b.iv.kind === 'disaster') - Number(a.iv.kind === 'disaster'));
    this.lastTold = all.includes(this.scenes[this.scenes.length - 1]);
    const seen = (p: Place | null): boolean => p !== null && onScreen(p, cam, 0);
    const where = placeOf(all[0], sim);
    on.tell(scenesText(all, sim, (s) => seen(placeOf(s, sim))), seen(where) ? null : where);
  }

  /** The next change, while there is time until it. Once named, it keeps its label until the map goes there. */
  private label(now: number, on: Stage): Scene | null {
    const s = this.upcoming(on.sim);
    if (!s || this.untold.length || now - this.toldAt < CALM) return null;
    const left = s.tick - on.sim.tick;
    if (left <= leadOf(on.pace) || (s !== this.named && left <= WAIT_S * on.pace)) return null;
    this.ahead = this.next; // (the map was there already when time ran faster until now: it goes there once more)
    return s;
  }

  private keepMap(cam: Stage['cam']): void {
    this.map = { x: cam.x, y: cam.y, zoom: cam.targetZoom, w: cam.viewW, h: cam.viewH };
  }

  /** Notice when somebody moves or zooms the map himself. */
  private noteMap(now: number, on: Stage): void {
    const { cam } = on;
    if (now - this.framedAt > AWAY) this.map = null; // the start page was open meanwhile, and has moved it
    this.framedAt = now;
    const was = this.map;
    const resized = was !== null && (was.w !== cam.viewW || was.h !== cam.viewH);
    if (on.moving || resized) this.settledAt = now + SETTLE;
    if (on.inUse) this.taken = true;
    else if (was && !on.moving && !resized) {
      if (Math.abs(cam.targetZoom - was.zoom) > was.zoom * 1e-3) this.taken = true;
      else if (now > this.settledAt && Math.hypot(cam.x - was.x, cam.y - was.y) * cam.targetZoom > 2) this.taken = true;
    }
    this.keepMap(cam);
  }
}
