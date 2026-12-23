// OWNER: people. The answers to acts of kindness: whom the food reached and how hungry they were, and what healing
// changed. Counted on the world itself, just before and just after the act. No DOM in here, so it is tested in Node.
import type { Simulation } from '../sim/simulation';
import { theTribe } from '../sim/social';
import type { Agent, AgentId, TribeId } from '../sim/types';
import { fmtInt, plural } from './dom';

/** From this hunger on (0 full, 1 empty) a creature's own thoughts say "Starving", and "Hungry" from the other. */
export const STARVING = 0.8;
export const HUNGRY = 0.35;

export const hungerOf = (a: Agent): number => (a.traits.maxFood > 0 ? Math.max(0, Math.min(1, 1 - a.food / a.traits.maxFood)) : 0);

/** Everyone the food of one stroke has reached, as hungry as they were when it fell. */
export type Fed = Map<AgentId, { name: string; tribe: TribeId; hunger: number }>;

/** Food fell on these tiles just now: note who stands on one of them, or right next to it. */
export function noteFed(sim: Simulation, tiles: ReadonlySet<number>, fed: Fed): void {
  if (!tiles.size) return;
  const { width, height, tileSize } = sim.state.world;
  for (const a of sim.state.agents) {
    if (!a.alive || fed.has(a.id)) continue;
    const tx = Math.floor(a.x / tileSize);
    const ty = Math.floor(a.y / tileSize);
    let near = false;
    for (let y = Math.max(0, ty - 1); y <= Math.min(height - 1, ty + 1) && !near; y++) {
      for (let x = Math.max(0, tx - 1); x <= Math.min(width - 1, tx + 1) && !near; x++) near = tiles.has(y * width + x);
    }
    if (near) fed.set(a.id, { name: a.name, tribe: a.tribeId, hunger: hungerOf(a) });
  }
}

/** "You brought food to 23 of the Simlyiarari. 10 of them were starving." */
export function fedText(sim: Simulation, fed: Fed, tiles: number): string {
  const all = [...fed.values()];
  const n = all.length;
  if (!n) return `Added food to ${plural(tiles, 'tile')}. Nobody is close to it yet.`;
  const tribeName = (id: TribeId): string | null => {
    const t = sim.getTribe(id);
    return t ? theTribe(t) : null;
  };
  const starving = all.filter((c) => c.hunger >= STARVING).length;
  const hungry = all.filter((c) => c.hunger >= HUNGRY).length;
  if (n === 1) {
    const of = tribeName(all[0].tribe);
    return `You brought food to ${all[0].name}${of ? ` of ${of}` : ''}. It was ${starving ? 'starving' : hungry ? 'hungry' : 'not hungry'}.`;
  }
  const byTribe = new Map<string | null, number>();
  for (const c of all) byTribe.set(tribeName(c.tribe), (byTribe.get(tribeName(c.tribe)) ?? 0) + 1);
  const groups = [...byTribe].sort((p, q) => q[1] - p[1]);
  const tribes = groups.filter(([name]) => name).length;
  const who =
    groups.length > 2 || !tribes
      ? `${fmtInt(n)} creatures${tribes ? ` of ${tribes} tribes` : ' without a tribe'}`
      : groups.map(([name, k]) => `${fmtInt(k)} ${name ? `of ${name}` : 'without a tribe'}`).join(' and ');
  const some = (k: number, what: string): string => `${k === n ? (n === 2 ? 'Both' : 'All') : fmtInt(k)} of them ${k === 1 ? 'was' : 'were'} ${what}.`;
  return `You brought food to ${who}. ${starving ? some(starving, 'starving') : hungry ? some(hungry, 'hungry') : 'None of them was hungry.'}`;
}

/** What healing can change about a creature. */
export interface Vitals {
  name: string;
  health: number;
  hunger: number;
  energy: number;
  ill: boolean;
}

export function vitals(sim: Simulation, id: AgentId): Vitals | null {
  const a = sim.getAgent(id);
  return a ? { name: a.name, health: a.health / Math.max(1, a.traits.maxHealth), hunger: hungerOf(a), energy: a.energy, ill: a.infection > 0 } : null;
}

const pct = (v: number): string => `${Math.round(v * 100)}%`;

/** "Seix is healed and fed. Before: health 48%, hunger 75%.", or null when it wanted for nothing. */
export function healedText(before: Vitals, after: Vitals): string | null {
  const did: string[] = [];
  const was: string[] = [];
  if (after.health > before.health && before.health < 0.99) {
    did.push('healed');
    was.push(`health ${pct(before.health)}`);
  }
  if (after.hunger < before.hunger && before.hunger > 0.05) {
    did.push('fed');
    was.push(`hunger ${pct(before.hunger)}`);
  }
  if (after.energy > before.energy && before.energy < 0.95) {
    did.push('rested');
    was.push(`energy ${pct(before.energy)}`);
  }
  if (before.ill && !after.ill) did.push('cured');
  if (!did.length) return null;
  const list = did.length > 1 ? `${did.slice(0, -1).join(', ')} and ${did[did.length - 1]}` : did[0];
  return `${before.name} is ${list}.${was.length ? ` Before: ${was.join(', ')}.` : ''}${after.ill ? ' It is still ill.' : ''}`;
}
