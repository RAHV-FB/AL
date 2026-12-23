// OWNER: timeline. When time stops by itself (Settings, Notices): the big moments of a world, told on the very tick
// they happen. Everything here only reads the world: a stop is a pause and changes nothing. No DOM, so it is tested
// in Node. News about the user's own tribe comes from mytribe.ts (stopsFor), and the death of a favorite from
// favnews.ts (died); this file watches the rest.
import type { Simulation } from '../sim/simulation';
import { SOCIAL_TUNING, theTribe } from '../sim/social';
import { CAUSE_WORDS } from '../sim/words';
import { NONE, type Agent, type AgentId, type Tribe, type TribeId } from '../sim/types';
import { favoritesOf } from './favorites';
import { hungerOf } from './kindness';
import { endCause, isMine, myTribe, type TribeNews } from './mytribe';
import { recordOf } from '../sim/lifelog';

/** Whose big moments stop time. */
export type StopScope = 'never' | 'mine' | 'all';
export const STOP_SCOPES: readonly StopScope[] = ['never', 'mine', 'all'];

export interface Moment {
  /** One plain sentence: what happened and why. */
  text: string;
  /** Where to look (world units), and at whom. */
  x?: number;
  y?: number;
  agentId?: AgentId;
}

/** Below this part of its full health a creature is close to death; above the other one it is out of danger again. */
const LOW = 0.3;
const SAFE = 0.6;
/** A tribe that once had this many members is a big one; with fewer than the second number it is about to die out. */
const BIG = 10;
const FEW = 5;
/** The part of a creature's longest life after which age wears it down (lifecycle.ts). */
const OLD = 0.8;

const NOTHING: readonly Moment[] = [];

const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);

/** Does time stop for this piece of news about the user's own tribe? What the user did to it themselves they know. */
export function stopsFor(sim: Simulation, n: TribeNews, scope: StopScope): boolean {
  if (scope === 'never') return false;
  if (n.kind === 'war') return !n.carried; // an enemy that falls apart is no new war
  // the last creature of all: time has stopped for that already (the tribes are counted a moment later)
  if (n.kind === 'gone' && !sim.population) return false;
  return (n.kind === 'few' || n.kind === 'gone') && !byHand(sim.getTribe(n.tribeId));
}

/** The last member a tribe lost was removed or killed by the user. */
function byHand(t: Tribe | undefined): boolean {
  const last = t?.books?.last.at(-1);
  return last === 'removed' || last === 'smitten';
}

/** Is it still as badly off as the label says? While time stands still it may have been healed, or killed. */
export const nearDeath = (a: Agent | undefined): boolean => a !== undefined && a.health / Math.max(1e-6, a.traits.maxHealth) < LOW;

/** "is starving", "is ill", "is old", "is badly hurt": what brings a creature down. */
function plight(a: Agent): string {
  if (hungerOf(a) > 0.95) return 'is starving';
  if (a.infection > 0) return 'is ill';
  if (a.age >= a.traits.longevity * OLD) return 'is very old';
  return 'is badly hurt';
}

/**
 * Watches the favorites, and with 'all' every tribe, epidemics and the last death. Call step() after every tick. A world just opened or gone back to starts with everything already known, so nothing old stops time.
 */
export class MomentWatch {
  private sim: Simulation | null = null;
  private scope: StopScope = 'never';
  private tick = 0;
  /** The favorites and how they were when last looked at; and when time stopped for one that was close to death. */
  private readonly known = new Map<AgentId, 'well' | 'low'>();
  private readonly warned = new Map<AgentId, number>();
  private readonly gone = new Set<TribeId>();
  private readonly few = new Set<TribeId>();
  private ill = false;
  private anyone = true;

  step(sim: Simulation, scope: StopScope): readonly Moment[] {
    if (sim !== this.sim || scope !== this.scope || sim.tick < this.tick) this.start(sim, scope);
    this.tick = sim.tick;
    if (scope === 'never') return NOTHING;
    const out: Moment[] = [];
    this.favorites(sim, out);
    if (scope === 'all') {
      this.tribes(sim, out);
      this.illness(sim, out);
    }
    // without a tribe or a creature of their own, somebody who let the world run on does not find it stopped
    if (this.anyone && !sim.population) {
      this.anyone = false;
      if (scope === 'all' || myTribe(sim) || favoritesOf(sim).length) out.push({ text: 'Nobody is left. The last creature has died.' });
    } else if (sim.population) this.anyone = true;
    return out;
  }

  /** A favorite has just died: does time stop? Not when it stopped a moment ago because of its danger; then a notice is enough. */
  died(sim: Simulation, id: AgentId, scope: StopScope): Moment | null {
    const r = recordOf(sim, id);
    if (scope === 'never' || !r?.deathCause || sim.tick - (this.warned.get(id) ?? -Infinity) < sim.config.dayLength) return null;
    return { text: `${r.name}, your favorite, ${CAUSE_WORDS[r.deathCause].one}.`, x: r.story?.x, y: r.story?.y, agentId: id };
  }

  private start(sim: Simulation, scope: StopScope): void {
    this.sim = sim;
    this.scope = scope;
    this.known.clear();
    this.warned.clear();
    this.gone.clear();
    this.few.clear();
    for (const t of sim.state.tribes) if (t.extinctTick !== -1) this.gone.add(t.id);
    this.ill = !!sim.state.epidemic?.active;
    this.anyone = sim.population > 0;
    if (scope === 'all') this.count(sim);
  }

  private favorites(sim: Simulation, out: Moment[]): void {
    for (const id of favoritesOf(sim)) {
      const a = sim.getAgent(id);
      if (!a) continue;
      const was = this.known.get(id);
      const part = a.health / Math.max(1e-6, a.traits.maxHealth);
      const now = part < LOW ? 'low' : part > SAFE || !was ? 'well' : was;
      if (now === was) continue;
      this.known.set(id, now);
      if (was !== 'well') continue; // recovered, or marked when it was in danger already
      this.warned.set(id, sim.tick);
      out.push({ text: `${a.name}, your favorite, ${plight(a)} and close to death.`, x: a.x, y: a.y, agentId: id });
    }
  }

  private tribes(sim: Simulation, out: Moment[]): void {
    for (const t of sim.state.tribes) {
      if (t.extinctTick === -1 || this.gone.has(t.id)) continue;
      this.gone.add(t.id);
      if (isMine(sim, t.id) || t.peakMembers < BIG || byHand(t) || !sim.population) continue; // its own news tells the first, "Nobody is left" the last
      const why = endCause(t);
      out.push({ text: `${cap(theTribe(t))} are gone${why ? `: ${why}` : ''}.`, x: t.homeX, y: t.homeY });
    }
    if (sim.tick % SOCIAL_TUNING.tribePeriod !== 1) return; // the tick after the tribes were counted
    for (const [t, n] of this.count(sim)) {
      if (!isMine(sim, t.id) && !byHand(t)) out.push({ text: `Only ${n} of ${theTribe(t)} ${n === 1 ? 'is' : 'are'} left.`, x: t.homeX, y: t.homeY });
    }
  }

  /** Big tribes that have just become few, with their members. */
  private count(sim: Simulation): [Tribe, number][] {
    const n = new Map<TribeId, number>();
    for (const a of sim.state.agents) if (a.alive && a.tribeId !== NONE) n.set(a.tribeId, (n.get(a.tribeId) ?? 0) + 1);
    const out: [Tribe, number][] = [];
    for (const t of sim.state.tribes) {
      const own = n.get(t.id) ?? 0;
      if (own >= BIG) this.few.delete(t.id);
      else if (own > 0 && own < FEW && t.peakMembers >= BIG && !this.few.has(t.id)) {
        this.few.add(t.id);
        out.push([t, own]);
      }
    }
    return out;
  }

  private illness(sim: Simulation, out: Moment[]): void {
    const e = sim.state.epidemic;
    const ill = !!e?.active;
    if (ill && !this.ill && !e.outbreak?.user) {
      let n = 0;
      for (const a of sim.state.agents) if (a.alive && a.infection > 0) n++;
      const at = [...sim.state.events].reverse().find((ev) => ev.category === 'disease' && ev.x !== undefined);
      out.push({ text: `An epidemic is spreading: ${n} creatures are ill.`, x: at?.x, y: at?.y });
    }
    this.ill = ill;
  }
}
