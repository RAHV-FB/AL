// The personal life logs, and what is kept of a creature when it has died. The simulation writes here and never
// reads: what is logged, kept or let go cannot change how a world goes on, and none of it is part of the hash.
import type { Simulation } from './simulation';
import { LIMITS } from './constants';
import { NONE, type Agent, type AgentId, type KeptStory, type LineageRecord, type SimState } from './types';

/** Births are in the lineage registry as well, so they can go from a full log without being lost. */
const REGISTERED = /^(Born to|Had a child) ?/;
/** Everyday blows; a raider can collect a dozen in one morning. */
const EVERYDAY = /^(Attacked by|Raided) /;

/**
 * Append to a creature's life log. `who`: the other creature named in the text, because names repeat. A full log lets
 * go of what is known elsewhere first, then of everyday blows, and only then of its oldest entry, so the milestones of
 * a life outlast its brawls.
 */
export function logLife(sim: Simulation, a: Agent, text: string, who?: AgentId): void {
  const log = a.history;
  log.push(who === undefined ? { tick: sim.state.tick, text } : { tick: sim.state.tick, text, who });
  while (log.length > LIMITS.history) {
    const older = log.slice(0, -1);
    let i = older.findIndex((e) => REGISTERED.test(e.text));
    if (i < 0) i = older.findIndex((e) => EVERYDAY.test(e.text));
    log.splice(Math.max(0, i), 1);
  }
}

const round = (v: number, f = 1): number => (Number.isFinite(v) ? Math.round(v * f) / f : 0);

/**
 * What stays of a creature that has just died. It takes over the life log itself, so an entry written to the
 * creature later in the same tick ("Killed by …") still reaches the story.
 */
export function keepStory(a: Agent): KeptStory {
  const others = a.relationships.filter((r) => r.kin === 0);
  const pick = (sign: 1 | -1): AgentId[] =>
    others
      .filter((r) => r.affinity * sign >= 0.3) // the simulation's own thresholds: SOCIAL_TUNING.friend and .grudge
      .sort((p, q) => (q.affinity - p.affinity) * sign || p.id - q.id)
      .slice(0, 3)
      .map((r) => r.id);
  const s = a.stats;
  return {
    role: a.role,
    genes: a.genes.map((g) => round(g, 1000)),
    history: a.history,
    stats: { foodEaten: round(s.foodEaten), distance: round(s.distance), kills: s.kills, shared: round(s.shared), received: round(s.received), fights: s.fights },
    skills: { forage: round(a.skills.forage, 100), combat: round(a.skills.combat, 100), social: round(a.skills.social, 100) },
    friends: pick(1),
    enemies: pick(-1),
    x: round(a.x),
    y: round(a.y),
  };
}

/** The favorites, their parents and their children: their stories and records are never let go. */
export function storyKeepers(state: SimState): Set<AgentId> {
  const favorites = new Set<AgentId>(state.favorites ?? []);
  const keep = new Set(favorites);
  if (!keep.size) return keep;
  for (const list of [state.remembered ?? [], state.lineage]) {
    for (const l of list) {
      if (favorites.has(l.id)) for (const p of l.parents) if (p !== NONE) keep.add(p);
      if (favorites.has(l.parents[0]) || favorites.has(l.parents[1])) keep.add(l.id);
    }
  }
  return keep;
}

/**
 * The full registry lets go of `gone` (still in `state.lineage` when this is called): records of the favorites and their families are set aside in
 * `state.remembered`, for the user only. The registry itself, which the event log reads and hash() covers, stays
 * the same with and without favorites. Whoever was set aside and belongs to no favorite any more goes for good.
 */
export function rememberFamilies(state: SimState, gone: readonly LineageRecord[]): void {
  const spared = storyKeepers(state);
  const kept = spared.size ? [...(state.remembered ?? []), ...gone].filter((l) => spared.has(l.id)) : [];
  state.remembered = kept.length ? kept : undefined;
}

/** What is on record about a creature, in the registry or set aside from it. */
export function recordOf(sim: Simulation, id: AgentId): LineageRecord | undefined {
  return sim.lineageById.get(id) ?? sim.state.remembered?.find((l) => l.id === id);
}

/**
 * Keep at most LIMITS.stories stories of the dead, besides those of the favorites and their families. The latest
 * dead stay longest, and every child a creature had is worth one more day. Returns how many of these are kept.
 */
export function pruneStories(state: SimState, limit: number = LIMITS.stories): number {
  const spared = storyKeepers(state);
  const told = state.lineage.filter((l) => l.story && !spared.has(l.id));
  const day = state.config.dayLength > 0 ? state.config.dayLength : 600;
  const until = (l: LineageRecord): number => l.deathTick + l.offspring * day;
  if (told.length > limit) {
    told.sort((p, q) => until(q) - until(p) || q.id - p.id);
    for (const l of told.splice(limit)) l.story = undefined;
  }
  return told.length;
}
