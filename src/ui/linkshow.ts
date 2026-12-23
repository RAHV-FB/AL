// OWNER: saving and replay. A link that repeats what its maker did also shows it: what the link holds in words for
// somebody who has never seen the app, and, once the world runs, which change comes next and where, so that the map
// is there when it happens, and what to say about it. No DOM in here, so it is tested in Node (app.ts moves the map,
// share.ts asks).
import type { Camera } from '../render/camera';
import { placeName } from '../sim/logtext';
import type { Simulation } from '../sim/simulation';
import type { Intervention, InterventionRecord, SimConfig } from '../sim/types';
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
    if (!at || !open.at) continue;
    // the circle around the stroke so far and this stamp
    const { x, y, r: big } = open.at;
    const d = Math.hypot(at.x - x, at.y - y);
    if (d + at.r <= big) continue;
    const wide = Math.max(big, (d + big + at.r) / 2);
    const part = d > 0 ? (wide - big) / d : 0;
    open.at = { x: x + (at.x - x) * part, y: y + (at.y - y) * part, r: wide };
  }
  return out;
}

/** Where a scene is on the map just now (null: nowhere in particular). */
export function placeOf(s: Scene, sim: Simulation): Place | null {
  if (s.at) return s.at;
  if (s.iv.kind !== 'killAgent' && s.iv.kind !== 'boostAgent') return null;
  const a = sim.getAgent(s.iv.id);
  return a ? { x: a.x, y: a.y, r: 30 } : null;
}

/** What the maker of the link just did and, where the map cannot tell, what came of it. `here`: the place is in the picture. */
export function sceneText(s: Scene, sim: Simulation, here: boolean): string {
  const { iv, at } = s;
  const where = at ? (here ? 'here' : `in the ${placeName(sim, at.x, at.y)}`) : '';
  const said = `The sender ${sayChange(iv, s.tick, sim, where || undefined)}${at && iv.kind !== 'disaster' ? ` ${where}` : ''}`;
  if (iv.kind !== 'disaster') return `${said}.`;
  const d = sim.state.disasters.find((x) => x.startTick === s.tick && x.kind === iv.disaster && x.x === iv.x && x.y === iv.y);
  if (iv.disaster === 'meteor' && d) return d.killed ? `${said}: ${fmtInt(d.killed)} killed.` : `${said}. Nobody was killed.`;
  if (iv.disaster === 'plague' && d?.infected) return `${said}: ${fmtInt(d.infected)} infected.`;
  return `${said}.`;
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
  /** Take the map to a place where something is about to happen. */
  lookAt(p: Place, zoom: number): void;
  /** `place`: where it happened, when that is not in the picture. */
  tell(text: string, place: Place | null): void;
}

interface Place {
  x: number;
  y: number;
  r: number;
}

/** The map is there this long (seconds) before something happens, and never fewer ticks before it than at normal speed. */
const LEAD_S = 3;
export const LEAD_TICKS = 90;
/** What happens soon after a notice waits this long (ms), and is told together. */
const TELL_GAP = 2500;
/** The map settles for this long (ms) after the app has moved it. */
const SETTLE = 1500;

/** The zoom at which a circle and what is around it fill the picture. */
const closeUp = (p: Place, cam: Stage['cam']): number => Math.min(1.6, Math.min(cam.viewW, cam.viewH) / (3 * Math.max(1, p.r)));

function onScreen(p: Place, cam: Stage['cam'], margin: number): boolean {
  const q = cam.worldToScreen(p.x, p.y);
  return q.x >= cam.viewW * margin && q.x <= cam.viewW * (1 - margin) && q.y >= cam.viewH * margin && q.y <= cam.viewH * (1 - margin);
}

/** Follows the changes of a link while its world runs: the map goes there in good time, and a notice says what was done. */
export class LinkShow {
  readonly scenes: readonly Scene[];
  /** The next one that has still to happen, and the next one the map has still to be taken to. */
  private next = 0;
  private ahead = 0;
  /** What has happened and was not told yet. */
  private untold: Scene[] = [];
  private toldAt = -Infinity;
  /** Whoever watches has moved the map himself: from then on it is his. */
  private taken = false;
  private map: { x: number; y: number; zoom: number; w: number; h: number } | null = null;
  private settledAt = 0;

  private readonly ticks: ReadonlySet<number>;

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
  }

  /** The change that begins within `lead` ticks and was not named yet. */
  comingUp(sim: Simulation, lead: number): Scene | null {
    this.ahead = Math.max(this.ahead, this.next);
    const s = this.scenes[this.ahead];
    if (!s || s.tick - sim.tick > lead) return null;
    this.ahead++;
    return sim.state.pendingReplay?.some((r) => r.tick === s.tick) ? s : null; // (gone when the world went another way)
  }

  /** The changes that have happened since the last call. */
  happened(sim: Simulation): Scene[] {
    const from = this.next;
    while (this.next < this.scenes.length && this.scenes[this.next].end < sim.tick) this.next++;
    const log = sim.state.interventionLog;
    return this.scenes.slice(from, this.next).filter((s) => log.some((r) => r.tick === s.tick && r.intervention.kind === s.iv.kind));
  }

  /** Once per frame, after the map has moved. */
  frame(now: number, on: Stage): void {
    this.noteMap(now, on);
    const { sim, cam } = on;
    const soon = this.comingUp(sim, Math.max(LEAD_TICKS, LEAD_S * on.pace));
    const p = soon && !this.taken ? placeOf(soon, sim) : null;
    if (p) {
      const zoom = closeUp(p, cam);
      if (cam.targetZoom < zoom * 0.7 || !onScreen(p, cam, 0.25)) {
        on.lookAt(p, zoom);
        this.settledAt = now + SETTLE;
        this.keepMap(cam);
      }
    }
    this.untold.push(...this.happened(sim));
    if (!this.untold.length || now - this.toldAt < TELL_GAP) return;
    this.toldAt = now;
    // a disaster goes before a brush stroke
    const all = this.untold.splice(0).sort((a, b) => Number(b.iv.kind === 'disaster') - Number(a.iv.kind === 'disaster'));
    const where = placeOf(all[0], sim);
    const said = all.slice(0, 2).map((s) => {
      const at = placeOf(s, sim);
      return sceneText(s, sim, at !== null && onScreen(at, cam, 0));
    });
    if (all.length > 2) said.push(`And ${plural(all.length - 2, 'more change')}.`);
    on.tell(said.join(' '), where && !onScreen(where, cam, 0) ? where : null);
  }

  private keepMap(cam: Stage['cam']): void {
    this.map = { x: cam.x, y: cam.y, zoom: cam.targetZoom, w: cam.viewW, h: cam.viewH };
  }

  /** Notice when somebody moves or zooms the map himself. */
  private noteMap(now: number, on: Stage): void {
    const { cam } = on;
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
