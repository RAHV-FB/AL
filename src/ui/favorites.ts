// OWNER: people. The user's favorites: creatures marked to be found again. They live in the world's own state
// (SimState.favorites), so they are saved, kept and copied with it. No DOM in here, so it is tested in Node.
import { LIMITS } from '../sim/constants';
import { recordOf } from '../sim/lifelog';
import type { Simulation } from '../sim/simulation';
import type { AgentId } from '../sim/types';

/** The favorites in the order they were marked, the dead ones too until the user takes the mark away. */
export function favoritesOf(sim: Simulation): readonly AgentId[] {
  return sim.state.favorites ?? [];
}

export function isFavorite(sim: Simulation, id: AgentId): boolean {
  return favoritesOf(sim).includes(id);
}

/** Mark a creature or take the mark away. False when nothing changed: unknown creature, or the list is full. */
export function setFavorite(sim: Simulation, id: AgentId, on: boolean): boolean {
  const list = favoritesOf(sim);
  if (list.includes(id) === on) return false;
  if (on && (list.length >= LIMITS.favorites || !recordOf(sim, id))) return false;
  const next = on ? [...list, id] : list.filter((f) => f !== id);
  sim.state.favorites = next.length ? next : undefined;
  return true;
}

/** The same creature in both worlds? After going back in time, an id is given again to somebody else. */
function sameInBoth(p: Simulation, q: Simulation, id: AgentId): boolean {
  const a = recordOf(p, id);
  const b = recordOf(q, id);
  return !!a && !!b && a.birthTick === b.birthTick && a.name === b.name;
}

/**
 * Undo and going back in time change the world, not what the user cares about: whoever is a favorite in the world
 * being left stays one in the world gone to, when already born there. Returning to a world that was left
 * (`returning`) also keeps the marks it had: creatures born there may be nobody in the other one.
 */
export function carryFavorites(from: Simulation, to: Simulation, returning: boolean): void {
  const carried = favoritesOf(from).filter((id) => sameInBoth(from, to, id));
  const all = [...new Set(returning ? [...favoritesOf(to), ...carried] : carried)].slice(0, LIMITS.favorites);
  to.state.favorites = all.length ? all : undefined;
}
