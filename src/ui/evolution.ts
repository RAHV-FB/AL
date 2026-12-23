/**
 * "How they're changing": a plain-language headline about evolution for the Overview (OWNER: UI panels).
 *
 * It compares the average genes of the living creatures now (the latest stats sample) with the founding
 * population (the first sample), or with the time right after the last large addition of creatures, and names
 * only the changes that are clearly larger than chance. The rules and the words are shared with the event log
 * (src/sim/change.ts), so both say the same. It also says where a change came from, inside the tribes or from the
 * mix of tribes ("mostly because the Crimson Raiders shrank"), and how far the one gene moved that nothing favors:
 * color.
 *
 * Pure and deterministic: it reads only sim.state, has no DOM access and no clock, so it runs in node tests.
 */
import type { Simulation } from '../sim/simulation';
import { baselineIndex, calendarDay, changeContext, changeParts, geneChanges, geneShift, luckSince, mixReason, sinceText, type ChangePart, type GeneChange, type GeneShift } from '../sim/change';
import { listText } from '../sim/logtext';
import { G, type GeneName, type SimState, type StatsSample } from '../sim/types';
import { GENE_WORDS, type GeneWords } from '../sim/words';

export { EVOLVING_GENES, MIN_SHIFT, SE_FACTOR, SPREAD_SHARE, geneChanges, type GeneChange } from '../sim/change';
/** The plain words for each gene are shared with the event log (src/sim/words.ts). */
export { GENE_WORDS, type GeneWords };

/** At most this many traits are named in the headline sentence (the strongest first). */
export const HEADLINE_MAX = 3;

/** The numbers behind the headline for one trait: averages from 0 to 100. */
export interface EvolutionRow {
  gene: GeneName;
  from: number;
  to: number;
  /** The change in standard deviations of the trait. */
  sd: number;
  /** How far chance alone could have moved the average inside the tribes, on the same scale. */
  chance: number;
  /** Where most of the change came from, when there were several tribes to compare. */
  source: 'tribes' | 'mix' | null;
}

export interface EvolutionSummary {
  /** Calendar day the comparison starts from ("Since day 1"). */
  sinceDay: number;
  /** All clear changes, strongest first. */
  changes: GeneChange[];
  /**
   * The headline sentence as parts; a part with `gene` names a changed trait (the panel makes it a link to
   * the Genes chart). Joined, the parts give `text`.
   */
  parts: ChangePart[];
  /** The headline sentence. */
  text: string;
  /** How far the neutral color gene moved, for comparison ('' when no change is named). */
  yardstick: string;
  /** The numbers behind the headline: the named traits, then color. Empty when no change is named. */
  rows: EvolutionRow[];
  /** What "generation" means, with the newest generation alive ("... great-grandchildren of the first ones."). */
  generation: string;
}

/** What the highest generation alive means, in plain words. */
export function generationText(maxGeneration: number, population: number): string {
  const g = Math.max(0, Math.floor(maxGeneration));
  if (population <= 0) return 'Nobody is alive now.';
  if (g === 0) return 'Only the first creatures are alive so far. Their babies will be generation 1.';
  const kin =
    g === 1 ? 'children' : g === 2 ? 'grandchildren' : g <= 4 ? `${'great-'.repeat(g - 2)}grandchildren` : null;
  return kin
    ? `The newest creatures are generation ${g}: the ${kin} of the first ones.`
    : `The newest creatures are generation ${g}: ${g} steps down the family tree from the first ones.`;
}

const luckSaid = new WeakMap<SimState, { since: number; tick: number; luck: number }>();

/**
 * How far luck alone goes since sample `from` (change.ts), measured again only four times a day: it changes slowly,
 * the family tree of a long run is large, and the panel asks several times a second.
 */
function recentLuck(sim: Simulation, samples: readonly StatsSample[], from: number): number {
  const { state } = sim;
  const since = samples[from].tick;
  const said = luckSaid.get(state);
  if (said && said.since === since && state.tick >= said.tick && state.tick - said.tick < sim.config.dayLength / 4) return said.luck;
  const luck = luckSince(sim, samples, from);
  luckSaid.set(state, { since, tick: state.tick, luck });
  return luck;
}

/**
 * The headline: "Since day 1, creatures are 18% faster and 9% bigger, and see further." (the strongest
 * HEADLINE_MAX changes), or "No clear change yet ..." and a sentence about generations.
 */
export function describeEvolution(sim: Simulation, samples: readonly StatsSample[] = sim.state.stats.samples): EvolutionSummary {
  const last = samples[samples.length - 1];
  let alive = 0;
  let maxGen = 0;
  for (const a of sim.state.agents) {
    if (!a.alive) continue;
    alive++;
    if (a.generation > maxGen) maxGen = a.generation;
  }
  const from = baselineIndex(samples);
  const first = samples[from];
  const sinceDay = calendarDay(sim, first ? first.tick : sim.state.tick);
  const plain = (text: string, generation = generationText(maxGen, alive)): EvolutionSummary => ({ sinceDay, changes: [], parts: [{ text }], text, yardstick: '', rows: [], generation });
  if (alive === 0 && last) {
    const top = samples.reduce((g, s) => Math.max(g, s.maxGeneration), 0);
    return plain('Everyone has died, so nothing is changing any more.', top > 0 ? `Life here reached generation ${top}: ${top} step${top === 1 ? '' : 's'} down the family tree from the first creatures.` : '');
  }
  if (alive === 1) return plain('Only one creature is alive: too few to tell how they are changing.');
  if (!first || first === last || last.population < 2) {
    return plain(from > 0 ? `No clear change yet since ${sinceText(sim, samples, from)}. Give it a few days of births and deaths.` : 'No clear change yet. Give it a few days of births and deaths.');
  }
  const context = changeContext(sim, samples, from, last, recentLuck(sim, samples, from));
  const since = sinceText(sim, samples, from);
  const changes = geneChanges(first, last, context);
  if (!changes.length) return plain(`No clear change yet since ${since}: what has changed so far could be chance.`);

  const shown = changes.slice(0, HEADLINE_MAX);
  const mixed = shown.filter((c) => c.source === 'mix');
  const inside = shown.filter((c) => c.source !== 'mix');
  const words = (list: GeneChange[]) => changeParts(list).map((p) => p.text).join('');
  const why = mixed.length ? `mostly because ${mixReason(sim, ...mixed.map((c) => context.mix(c.index)))}.` : '';
  const parts: ChangePart[] = [{ text: `Since ${since}, creatures ` }, ...changeParts(shown), { text: why && !inside.length ? `, ${why}` : '.' }];
  const more = changes.length - shown.length;
  if (more > 0) parts.push({ text: ` ${more === 1 ? 'One other trait has' : `${more} other traits have`} changed less.` });
  // inside the tribes, or because some of them grew and others shrank: the sentence says which
  if (why && inside.length) {
    const names = listText(inside.map((c) => GENE_WORDS[c.gene].name.toLowerCase()));
    parts.push({ text: ` They ${words(mixed)} ${why} The change${inside.length === 1 ? '' : 's'} in ${names} happened mostly inside the tribes.` });
  } else if (inside[0]?.source === 'tribes') parts.push({ text: ' This happened mostly inside the tribes, not because some grew and others shrank.' });

  // the yardstick: color, which nothing favors. What moved inside the tribes is compared inside the tribes, where
  // selection and chance can be told apart; when only the mix of tribes changed, color shows that it moves everything
  const hue = geneShift(first, last, G.hue, context);
  const moved = (e: GeneShift) => Math.abs(inside.length && e.delta !== 0 ? (e.effect * e.inside) / e.delta : e.effect);
  let yardstick = '';
  if (hue) {
    const least = Math.min(...(inside.length ? inside : mixed).map(moved));
    const same = inside.length ? 'changed about as much, so part of this may be chance' : 'changed about as much, for the same reason';
    const where = inside.length && hue.source === 'mix' ? 'inside the tribes, ' : '';
    yardstick = `For comparison: ${where}color, which makes no difference to survival, ${moved(hue) <= least / 2 ? 'changed far less' : moved(hue) < least * 0.9 ? 'changed less' : same}.`;
  }
  const row = (gene: GeneName, e: GeneShift): EvolutionRow => ({ gene, from: e.from * 100, to: e.to * 100, sd: e.effect, chance: e.chance * 100, source: e.source });
  const rows = shown.map((c) => row(c.gene, c));
  if (hue) rows.push(row('hue', hue));
  return { sinceDay, changes, parts, text: parts.map((p) => p.text).join(''), yardstick, rows, generation: generationText(maxGen, alive) };
}
