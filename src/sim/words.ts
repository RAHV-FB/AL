/**
 * The words users read for genes and for causes of death (OWNER: Analytics): one name for each thing, in the
 * event log (src/sim) and in the interface (src/ui) alike. Words only: no logic, and no imports but types, so
 * every module can use them. File formats (CSV column names, saves) keep the technical names.
 */
import type { DeathCause, GeneName } from './types';

/** Plain words for a gene: its name, the two ends of its scale, and how a change of it is said. */
export interface GeneWords {
  /** The one plain name used everywhere ("Speed", "Eyesight"). */
  name: string;
  /** What it does, and what it costs. */
  about: string;
  /** Short word for the low and the high end of the scale (map legend). */
  lo: string;
  hi: string;
  /** What follows "creatures" after a rise and after a fall; `%` is replaced by "18% " (or nothing). */
  up: string;
  down: string;
  /** Said with "are", so several can be merged ("are 18% faster and 9% bigger"). */
  copula: boolean;
}

export const GENE_WORDS: Record<GeneName, GeneWords> = {
  speed: { name: 'Speed', about: 'How fast it moves. Fast creatures reach food and escape danger first, but every stride costs energy.', lo: 'slow', hi: 'fast', up: '%faster', down: '%slower', copula: true },
  size: { name: 'Body size', about: 'How big it grows: more strength and health, and a hungrier body.', lo: 'small', hi: 'big', up: '%bigger', down: '%smaller', copula: true },
  perception: { name: 'Eyesight', about: 'How far away it sees food, mates and danger. Good eyes need a little more food.', lo: 'sees near', hi: 'sees far', up: 'see %further', down: 'see %less far', copula: false },
  metabolism: { name: 'Hunger rate', about: 'How fast its body works: it heals and recovers sooner, and gets hungry sooner.', lo: 'slow', hi: 'fast', up: 'burn food %faster', down: 'burn food %more slowly', copula: false },
  aggression: { name: 'Aggression', about: 'How readily it fights rivals and takes their food.', lo: 'peaceful', hi: 'aggressive', up: 'more aggressive', down: 'more peaceful', copula: true },
  sociability: { name: 'Friendliness', about: 'How much it wants company. It holds tribes together.', lo: 'loner', hi: 'sociable', up: 'seek more company', down: 'keep more to themselves', copula: false },
  altruism: { name: 'Generosity', about: 'How readily it shares food with others and helps them.', lo: 'selfish', hi: 'generous', up: 'share more food', down: 'share less food', copula: false },
  fertility: { name: 'Breeding drive', about: 'High: many children that each get little. Low: few children that each get more.', lo: 'few young', hi: 'many young', up: 'breed more often', down: 'breed less often', copula: false },
  // the gene sets how long a creature can live at most; how long it does live also depends on its world
  longevity: { name: 'Lifespan', about: 'How old it can get at most. A body that lasts needs more food.', lo: 'short', hi: 'long', up: 'have a %longer lifespan', down: 'have a %shorter lifespan', copula: false },
  immunity: { name: 'Immunity', about: 'How well it resists disease. That needs more food.', lo: 'weak', hi: 'strong', up: 'resist disease better', down: 'resist disease less well', copula: false },
  efficiency: { name: 'Food per bite', about: 'How much food it gets from each bite. The better stomach needs a little more food itself.', lo: 'little', hi: 'a lot', up: 'get %more food from each bite', down: 'get %less food from each bite', copula: false },
  hue: { name: 'Color marker', about: 'A color with no effect on survival, passed on to the children. To follow a family on the map, choose Color by gene, Color marker in the Layers menu. It drifts by chance over the generations.', lo: 'low', hi: 'high', up: 'changed color', down: 'changed color', copula: false },
};

/** Plain words for a cause of death. */
export interface CauseWords {
  /** Its name in lists, legends and charts ("Hunger"). */
  name: string;
  /** After a number of dead: "12 of hunger", "3 in fights". */
  many: string;
  /** What happened to one creature: "Vexo died of hunger". */
  one: string;
}

export const CAUSE_WORDS: Record<DeathCause, CauseWords> = {
  starvation: { name: 'Hunger', many: 'of hunger', one: 'died of hunger' },
  old_age: { name: 'Old age', many: 'of old age', one: 'died of old age' },
  combat: { name: 'Fights', many: 'in fights', one: 'was killed in a fight' },
  disease: { name: 'Disease', many: 'of disease', one: 'died of disease' },
  disaster: { name: 'Disasters', many: 'in disasters', one: 'was killed in a disaster' },
  removed: { name: 'Removed by you', many: 'removed by you', one: 'was removed by you' },
  smitten: { name: 'Killed by you', many: 'killed by you', one: 'was killed by you' },
};

/**
 * How many died, and of what: "28 died (13 of old age, 12 of hunger, 3 in fights)", "5 died of hunger",
 * "2 killed by you", "0 died". Every cause is counted, so nothing has to be called "most".
 */
export function deathsText(causes: Partial<Record<DeathCause, number>>): string {
  const list = (Object.keys(CAUSE_WORDS) as DeathCause[])
    .map((k) => [k, causes[k] ?? 0] as const)
    .filter((e) => e[1] > 0)
    .sort((a, b) => b[1] - a[1]);
  const total = list.reduce((sum, e) => sum + e[1], 0);
  if (list.length === 1) {
    const { many } = CAUSE_WORDS[list[0][0]];
    return `${total} ${many.endsWith('by you') ? '' : 'died '}${many}`;
  }
  return `${total} died${list.length ? ` (${list.map(([k, n]) => `${n} ${CAUSE_WORDS[k].many}`).join(', ')})` : ''}`;
}
