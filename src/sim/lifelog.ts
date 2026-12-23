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
 * Append to a creature's life log. A full log lets go of what is known elsewhere first, then of everyday blows,
 * and only then of its oldest entry, so the milestones of a life outlast its brawls.
 */
export function logLife(sim: Simulation, a: Agent, text: string): void {
  const log = a.history;
  log.push({ tick: sim.state.tick, text });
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
  const keep = new Set<AgentId>(state.favorites ?? []);
  if (!keep.size) return keep;
  const favorites = [...keep];
  const isFavorite = new Set(favorites);
  for (const l of state.lineage) {
    if (isFavorite.has(l.id)) for (const p of l.parents) if (p !== NONE) keep.add(p);
    if (isFavorite.has(l.parents[0]) || isFavorite.has(l.parents[1])) keep.add(l.id);
  }
  return keep;
}

/**
 * Keep at most LIMITS.stories stories of the dead, besides those of the favorites and their families. The latest
 * dead stay longest, and every child a creature had is worth one more day. Returns how many are kept in all.
 */
export function pruneStories(state: SimState, limit: number = LIMITS.stories): number {
  const spared = storyKeepers(state);
  const told: LineageRecord[] = [];
  let kept = 0;
  for (const l of state.lineage) {
    if (!l.story) continue;
    if (spared.has(l.id)) kept++;
    else told.push(l);
  }
  const day = state.config.dayLength > 0 ? state.config.dayLength : 600;
  const until = (l: LineageRecord): number => l.deathTick + l.offspring * day;
  if (told.length > limit) {
    told.sort((p, q) => until(q) - until(p) || q.id - p.id);
    for (const l of told.splice(limit)) l.story = undefined;
  }
  return kept + told.length;
}
