/**
 * What was done to the world, in words (OWNER: story). The one place for the event log, the notice after an action,
 * the Undo button, "Your latest change", the marks on the timeline, the story of a world and its files, so that all
 * of them say the same. A deed is said in the past tense without its subject: "built a wall" reads on as "You built
 * a wall", "Undone: built a wall" and "Built a wall".
 */
import { listText } from './logtext';
import { NONE, TERRAIN, type AgentId, type SimState, type TerrainType, type Tribe, type TribeId } from './types';

/** What land is once it was changed: "turned 12 tiles into mountains". A wall is built. */
const GROUND: Record<TerrainType, string> = {
  [TERRAIN.DeepWater]: 'deep water',
  [TERRAIN.Water]: 'shallow water',
  [TERRAIN.Sand]: 'sand',
  [TERRAIN.Grass]: 'grassland',
  [TERRAIN.Forest]: 'forest',
  [TERRAIN.Desert]: 'desert',
  [TERRAIN.Rock]: 'mountains',
  [TERRAIN.Wall]: 'wall',
};
export const groundName = (t: TerrainType): string => GROUND[t] ?? 'other land';

/** "built a wall of 12 tiles", "turned 12 tiles into forest", "turned land into forest"; of several kinds "built a wall and turned land into forest and sand". */
export function landDone(kinds: TerrainType | readonly TerrainType[], tiles = 0, num: (n: number) => string = String): string {
  const all = typeof kinds === 'number' ? [kinds] : [...new Set(kinds)];
  const ground = all.filter((t) => t !== TERRAIN.Wall).map(groundName);
  const many = tiles > 0 ? `${num(tiles)} ${tiles === 1 ? 'tile' : 'tiles'}` : '';
  return listText([...(ground.length < all.length ? [`built a wall${many && ` of ${many}`}`] : []), ...(ground.length ? [`turned ${many || 'land'} into ${listText(ground)}`] : [])]);
}

/** "fed and healed Bro", "fed Bro", "cured Bro", "gave Bro rest": what was done for a creature and nothing that was not, from what its life log says ("Healed and fed by you"). "helped Bro" when that is not known any more. */
export function careDone(did: string, name: string): string {
  const done = ['fed', 'healed', 'cured'].filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(did));
  return done.length ? `${listText(done)} ${name}` : /\brest\b/i.test(did) ? `gave ${name} rest` : `helped ${name}`;
}

/** What the user did for a creature at a tick, as its life log has it ("Fed by you"); empty when that is no longer kept. */
export function careAt(s: SimState, id: AgentId, tick: number): string {
  const log = s.agents.find((a) => a.id === id)?.history ?? s.lineage.find((l) => l.id === id)?.story?.history;
  return log?.find((e) => e.tick === tick && / by you$/.test(e.text))?.text ?? '';
}

/** "Sherkin", "Wolf Pack": the name of a tribe without its article. */
const bare = (t: Pick<Tribe, 'name'>): string => t.name.replace(/^the\s/i, '');
const some = (n: number, t: Pick<Tribe, 'name'>): string => `${n} ${n === 1 || /\b(?:pack|herd|tribe|people)$/i.test(t.name) ? 'of the ' : ''}${bare(t)}`;

/**
 * Whom a disaster hit, the largest group first and at most three: "41 Sherkin, 9 Broumbumari and 4 others", "all from
 * the Sherkin". `by`: how many of each tribe (NONE: of none). Empty when nobody belonged to a tribe.
 */
export function whomText(tribe: (id: TribeId) => Pick<Tribe, 'name'> | undefined, by: ReadonlyMap<TribeId, number>): string {
  let others = 0;
  const known: [Pick<Tribe, 'name'>, number, TribeId][] = [];
  for (const [id, n] of by) {
    const t = id === NONE ? undefined : tribe(id);
    if (t) known.push([t, n, id]);
    else others += n;
  }
  if (!known.length) return '';
  known.sort((a, b) => b[1] - a[1] || a[2] - b[2]);
  if (known.length === 1 && !others) return `${known[0][1] > 1 ? 'all ' : ''}from the ${bare(known[0][0])}`;
  const more = known.slice(3).reduce((n, k) => n + k[1], 0);
  const parts = known.slice(0, 3).map(([t, n]) => some(n, t));
  if (more + others) parts.push(more ? `${more + others} ${more + others === 1 ? 'other' : 'others'}` : `${others} without a tribe`);
  return listText(parts);
}

/** "50 killed (41 Sherkin and 9 Broumbumari), 117 injured": what a meteor did. */
export function hitText(killed: number, injured: number, whom: string, num: (n: number) => string = String): string {
  return `${num(killed)} killed${killed && whom ? ` (${whom})` : ''}, ${num(injured)} injured`;
}
