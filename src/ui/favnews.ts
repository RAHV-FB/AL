// OWNER: people. The news about favorites, in the sentences of their life stories, so that a notice and the Creature
// panel never say different things: what is told, what goes first, and what is too old to tell. It only reads the
// world. No DOM in here, so it is tested in Node.
import { recordOf } from '../sim/lifelog';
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
      if (!a && /^(smitten|removed)$/.test(recordOf(sim, id)?.deathCause ?? '')) {
        k.alive = false; // the user did it, and knows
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
  }

  /** The next piece to tell, without taking it (null: nothing waits). */
  peek(sim: Simulation, now: number): FavoriteNews | null {
    this.waiting = this.waiting.filter((w) => (w.n.kind === 'death' || now - w.at <= NEWS_WAIT) && this.stillTrue(sim, w.n));
    let best: FavoriteNews | null = null;
    for (const { n } of this.waiting) if (!best || WEIGHT[n.kind]! > WEIGHT[best.kind]!) best = n;
    return best && WEIGHT[best.kind]! < 7 && now - this.toldAt < CALM ? null : best;
  }

  take(n: FavoriteNews, now: number): void {
    this.waiting = this.waiting.filter((w) => w.n !== n);
    this.toldAt = now;
  }

  clear(): void {
    this.waiting = [];
  }

  private stillTrue(sim: Simulation, n: FavoriteNews): boolean {
    if (!isFavorite(sim, n.id)) return false;
    const a = sim.getAgent(n.id);
    if (n.kind === 'death') return !a;
    if (!a) return false;
    return n.kind === 'starving' ? hungerOf(a) >= STARVING - 0.1 : n.kind === 'illness' ? a.infection > 0 : true;
  }
}
