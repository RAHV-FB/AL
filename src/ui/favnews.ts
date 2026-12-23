// OWNER: people. The news about favorites, in the sentences of their life stories, so that a notice and the Creature
// panel never say different things: what is told, what goes first, and what is too old to tell. It only reads the
// world. No DOM in here, so it is tested in Node.
import { recordOf } from '../sim/lifelog';
import { dayOfTick } from './analytics';
import type { Simulation } from '../sim/simulation';
import { NONE, type AgentId, type LifeEvent, type LineageRecord } from '../sim/types';
import { favoritesOf, isFavorite } from './favorites';
import { STARVING, hungerOf } from './kindness';
import { childrenOf, creatureStory, type StoryKind, type StoryPerson } from './story';

/** What is told of a favorite, and how important it is. The rest is for whoever reads its story. */
const WEIGHT: Partial<Record<StoryKind | 'starving', number>> = { death: 10, starving: 7, illness: 7, child: 6, fight: 5, loss: 5, kill: 4, rescue: 4, disaster: 4, tribe: 3, old: 3, recovery: 2, grown: 2 };
const GOOD = new Set<string>(['child', 'rescue', 'recovery', 'grown']);

export interface FavoriteNews {
  id: AgentId;
  name: string;
  kind: StoryKind | 'starving';
  /** One sentence without the name, as in its life story: "Had a child with Kal: Bru." */
  text: string;
  good: boolean;
  /** When it has died: whom its story goes on with, if anybody is left. */
  heir: StoryPerson | null;
  /** It has no star: how the user knows it ("whom you met on day 1"). */
  bond?: string;
}

/** The sentence of a life story as it goes on after the name: "had a child with Kal: Bru.", "was attacked by Toa." */
export function afterName(text: string): string {
  const verb = /^(Killed (by|in)|Attacked|Saved|Removed|Taken) /.test(text) ? 'was ' : /^Starving\b/.test(text) ? 'is ' : '';
  return verb + text.charAt(0).toLowerCase() + text.slice(1);
}

interface Known {
  alive: boolean;
  /** Its story is known up to this tick, and of this tick these sentences. */
  tick: number;
  said: Set<string>;
  /** The newest entry of its life log. */
  last: LifeEvent | undefined;
  parents: LineageRecord[];
  children: number;
  /** How many of its parents and children have died. */
  lost: number;
  starving: boolean;
}

const NOTHING: readonly FavoriteNews[] = Object.freeze([]);

/** The user picked this very creature and killed it: they know. Who was caught under a brush is news all the same. */
function picked(sim: Simulation, id: AgentId): boolean {
  const r = recordOf(sim, id);
  if (r?.deathCause !== 'smitten') return false;
  const log = sim.state.interventionLog;
  for (let i = log.length - 1; i >= 0 && log[i].tick >= r.deathTick - 1; i--) {
    const iv = log[i].intervention;
    if (iv.kind === 'killAgent' && iv.id === id) return true;
  }
  return false;
}

/**
 * Watches the favorites. Call step() after every tick: it is quick (it reads a story only when something was added to
 * it) and gives each piece of news once. A world just opened or gone back to, and a creature just marked, start with
 * everything already known.
 */
export class FavoriteWatch {
  private sim: Simulation | null = null;
  private tick = 0;
  private readonly known = new Map<AgentId, Known>();

  step(sim: Simulation): readonly FavoriteNews[] {
    const now = sim.state.tick;
    if (sim !== this.sim || now < this.tick) this.known.clear();
    this.sim = sim;
    this.tick = now;
    const ids = favoritesOf(sim);
    if (!ids.length) {
      this.known.clear();
      return NOTHING;
    }
    let news = NOTHING;
    for (const id of ids) {
      const k = this.known.get(id);
      if (k && !k.alive) continue;
      const a = sim.getAgent(id);
      const hungry = a ? hungerOf(a) : 0;
      if (!k) {
        this.known.set(id, this.meet(sim, id, !!a, hungry >= STARVING));
        continue;
      }
      const kids = childrenOf(sim, id);
      const last = a?.history.at(-1);
      const lost = this.lost(k.parents, kids);
      const found: FavoriteNews[] = [];
      if (!a && picked(sim, id)) {
        k.alive = false;
        continue;
      }
      if (!a || last !== k.last || kids.length !== k.children || lost !== k.lost) {
        const story = creatureStory(sim, id);
        for (const e of story?.entries ?? []) {
          if (e.tick < k.tick || (e.tick === k.tick && k.said.has(e.text)) || !WEIGHT[e.kind]) continue;
          if (!a && e.kind !== 'death') continue; // its end is the news
          found.push({ id, name: story!.name, kind: e.kind, text: e.text, good: GOOD.has(e.kind), heir: a ? null : story!.heir });
        }
        k.alive = !!a;
        k.last = last;
        k.children = kids.length;
        k.lost = lost;
        k.tick = now;
        k.said = new Set(story?.entries.filter((e) => e.tick === now).map((e) => e.text));
      }
      if (a && !k.starving && hungry >= STARVING) {
        k.starving = true;
        const health = Math.round((100 * a.health) / Math.max(1, a.traits.maxHealth));
        found.push({ id, name: a.name, kind: 'starving', text: health > 99 ? 'Starving, but still in full health.' : `Starving. It has ${health}% of its health left.`, good: false, heir: null });
      } else if (k.starving && hungry < 0.5) k.starving = false; // once it has eaten well, hunger is news again
      if (found.length) news = [...news, ...found];
    }
    // one whose star was taken off starts anew when it gets it back: what happened in between is no news
    if (this.known.size > ids.length) for (const id of [...this.known.keys()]) if (!ids.includes(id)) this.known.delete(id);
    return news;
  }

  private meet(sim: Simulation, id: AgentId, alive: boolean, starving: boolean): Known {
    const tick = sim.state.tick;
    const parents = (recordOf(sim, id)?.parents ?? []).filter((p) => p !== NONE).map((p) => recordOf(sim, p)).filter((l) => l !== undefined);
    const kids = childrenOf(sim, id);
    const said = new Set(creatureStory(sim, id)?.entries.filter((e) => e.tick === tick).map((e) => e.text));
    return { alive, tick, said, last: sim.getAgent(id)?.history.at(-1), parents, children: kids.length, lost: this.lost(parents, kids), starving };
  }

  private lost(parents: readonly LineageRecord[], kids: readonly LineageRecord[]): number {
    let n = 0;
    for (const l of parents) if (l.deathTick !== -1) n++;
    for (const l of kids) if (l.deathTick !== -1) n++;
    return n;
  }
}

/** Of so many creatures healed by hand, the last ones, the death is told. */
const HELPED = 3;

interface Friend {
  id: AgentId;
  /** Its first tick: after going back in time another creature can have the same number. */
  born: number;
  bond: string;
  helped?: boolean;
}

/**
 * Creatures the user knows although they have no star: the first one they met in this world, and the last few they
 * healed. Call step() after every tick: it gives the death of each of them once.
 */
export class Friends {
  private sim: Simulation | null = null;
  private first: Friend | null = null;
  /** The newest action when the healed were last looked up. */
  private action: unknown = null;
  private all: Friend[] = [];
  private readonly alive = new Set<AgentId>();

  /** The user opens the page of a creature. The first living one of a world is the one they met. */
  meet(sim: Simulation, id: AgentId): void {
    const born = sim.getAgent(id) && recordOf(sim, id)?.birthTick;
    if (this.first || born === undefined) return;
    this.first = { id, born, bond: `whom you met on day ${dayOfTick(sim, sim.state.tick)}` };
    this.action = null;
    this.step(sim);
  }

  step(sim: Simulation): readonly FavoriteNews[] {
    if (sim !== this.sim) {
      this.alive.clear(); // another moment: whoever is dead there has long been
      this.sim = sim;
      this.action = null;
    }
    if (sim.state.interventionLog.at(-1) !== this.action) this.lookUp(sim);
    let news = NOTHING;
    for (const f of this.all) {
      if (sim.getAgent(f.id)) {
        if (!this.alive.has(f.id) && recordOf(sim, f.id)?.birthTick === f.born) this.alive.add(f.id);
        continue;
      }
      if (!this.alive.delete(f.id) || isFavorite(sim, f.id) || picked(sim, f.id)) continue;
      const story = creatureStory(sim, f.id);
      const end = story?.entries.find((e) => e.kind === 'death');
      if (end && (!f.helped || story!.entries.some((e) => e.byYou))) news = [...news, { id: f.id, name: story!.name, kind: 'death', text: end.text, good: false, heir: story!.heir, bond: f.bond }];
    }
    return news;
  }

  clear(): void {
    this.first = null;
    this.sim = null;
  }

  private lookUp(sim: Simulation): void {
    const log = sim.state.interventionLog;
    this.action = log.at(-1);
    this.all = this.first ? [this.first] : [];
    for (let i = log.length - 1, n = 0; i >= 0 && n < HELPED; i--) {
      const { tick, intervention: iv } = log[i];
      if (iv.kind !== 'boostAgent' || this.all.some((f) => f.id === iv.id)) continue;
      n++;
      this.all.push({ id: iv.id, born: recordOf(sim, iv.id)?.birthTick ?? NONE, bond: `whom you helped on day ${dayOfTick(sim, tick)}`, helped: true });
    }
  }
}

/** How long a piece of news may wait to be told (ms). A death waits as long as it takes. */
const NEWS_WAIT = 25_000;
/** Everyday news of favorites keep this distance (ms), so that many favorites or a quick clock do not fill the screen. */
const CALM = 25_000;

/** What waits to be told: the most important first, and only what is still true by then. */
export class FavoriteDesk {
  /**
   * Called on the very tick something happened to a favorite. Return true when it is told right there, for example
   * because time stops for it: then no notice says it again.
   */
  onNews: ((n: FavoriteNews) => boolean) | null = null;
  private readonly watch = new FavoriteWatch();
  private readonly friends = new Friends();
  private waiting: { n: FavoriteNews; at: number }[] = [];
  private toldAt = -Infinity;

  /** After every tick, and after an edit was applied while paused. `notices`: may anything be told? */
  tick(sim: Simulation, notices: boolean, now: number): void {
    for (const n of this.watch.step(sim)) {
      if (this.onNews?.(n) || !notices) continue;
      // the end makes everything before it old, and of one kind only the newest is told
      this.waiting = this.waiting.filter((w) => w.n.id !== n.id || (n.kind !== 'death' && w.n.kind !== n.kind));
      this.waiting.push({ n, at: now });
    }
    for (const n of this.friends.step(sim)) if (notices) this.waiting.push({ n, at: now });
  }

  /** The user opens the page of a creature: the first one in a world is remembered. */
  meet(sim: Simulation, id: AgentId): void {
    this.friends.meet(sim, id);
  }

  /** The next piece to tell, without taking it (null: nothing waits). */
  peek(sim: Simulation, now: number): FavoriteNews | null {
    this.waiting = this.waiting.filter((w) => (w.n.kind === 'death' || now - w.at <= NEWS_WAIT) && this.holds(sim, w.n));
    let best: FavoriteNews | null = null;
    for (const { n } of this.waiting) if (!best || this.weight(n) > this.weight(best)) best = n;
    return best && this.weight(best) < 7 && now - this.toldAt < CALM ? null : best;
  }

  take(n: FavoriteNews, now: number): void {
    this.waiting = this.waiting.filter((w) => w.n !== n);
    this.toldAt = now;
  }

  /** What was still to be told of this creature has been said in another way. */
  said(id: AgentId): void {
    this.waiting = this.waiting.filter((w) => w.n.id !== id);
  }

  /** Another world is on screen, or (`sameRun`) another moment of this one. */
  clear(sameRun = false): void {
    this.waiting = [];
    if (!sameRun) this.friends.clear();
  }

  /** The end of a creature without a star is told like everyday news, at a distance from the last. */
  private weight(n: FavoriteNews): number {
    return n.bond ? 6 : WEIGHT[n.kind]!;
  }

  /** Is it still true, and still news? */
  holds(sim: Simulation, n: FavoriteNews): boolean {
    if (!n.bond && !isFavorite(sim, n.id)) return false;
    const a = sim.getAgent(n.id);
    if (n.kind === 'death') return !a;
    if (!a) return false;
    return n.kind === 'starving' ? hungerOf(a) >= STARVING - 0.1 : n.kind === 'illness' ? a.infection > 0 : true;
  }
}
