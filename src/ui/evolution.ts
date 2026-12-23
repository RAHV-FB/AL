/**
 * "How they're changing": a plain-language headline about evolution for the Overview (OWNER: UI panels).
 *
 * It compares the average genes of the living creatures now (the latest stats sample) with the founding
 * population (the first sample), or with the time right after the last large addition of creatures, and names
 * the changes that are larger than chance. The rule and the words are shared with the event log (src/sim/change.ts),
 * so both say the same; the table behind the sentence shows the same numbers for every gene, named or not. It also
 * says where a change came from, inside the tribes or from the mix of tribes ("mostly because the Crimson Raiders
 * shrank"), and how far the one gene moved that nothing favors: color.
 *
 * Pure and deterministic: it reads only sim.state, has no DOM access and no clock, so it runs in node tests.
 */
import type { Simulation } from '../sim/simulation';
import { ADDED_SHARE, EVOLVING_GENES, baselineIndex, calendarDay, changeContext, changeParts, geneChanges, geneShift, luckSince, mixReason, points, sinceText, type ChangePart, type GeneChange, type GeneShift, type Luck } from '../sim/change';
import { listText } from '../sim/logtext';
import { G, GENES, type GeneName, type SimState, type StatsSample } from '../sim/types';
import { GENE_WORDS, type GeneWords } from '../sim/words';

export { EVOLVING_GENES, SE_FACTOR, geneChanges, type GeneChange } from '../sim/change';
/** The plain words for each gene are shared with the event log (src/sim/words.ts). */
export { GENE_WORDS, type GeneWords };

/** At most this many traits are named in the headline sentence (the strongest first). */
export const HEADLINE_MAX = 3;

/** The numbers behind the headline for one gene, as the table shows them: averages in whole points from 0 to 100. */
export interface EvolutionRow {
  gene: GeneName;
  from: number;
  to: number;
  /** The change in points (between the two averages shown), and in standard deviations of the gene. */
  points: number;
  sd: number;
  /** Chance alone moves the average by up to this many points. */
  upTo: number;
  /** More than chance (`GeneShift.clear`): the sentence names it, or counts it among the others. */
  clear: boolean;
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
  /** The numbers behind the headline for every gene: the clear changes first, color last. Empty when there is nothing to compare. */
  rows: EvolutionRow[];
  /** What a reader needs to know to check the sentence against the rows. */
  notes: string[];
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

const luckSaid = new WeakMap<SimState, Luck & { since: number; tick: number }>();

/**
 * How far luck alone goes since sample `from` (change.ts), measured again only four times a day: it changes slowly,
 * the family tree of a long run is large, and the panel asks several times a second.
 */
function recentLuck(sim: Simulation, samples: readonly StatsSample[], from: number): Luck {
  const { state } = sim;
  const since = samples[from].tick;
  const said = luckSaid.get(state);
  if (said && said.since === since && state.tick >= said.tick && state.tick - said.tick < sim.config.dayLength / 4) return said;
  const luck = { ...luckSince(sim, samples, from), since, tick: state.tick };
  luckSaid.set(state, luck);
  return luck;
}

/** Why the comparison does not start on day 1, with what the added creatures did to the averages by themselves. */
function startNote(sim: Simulation, samples: readonly StatsSample[], from: number): string {
  if (from === 0) return '';
  const after = samples[from];
  const before = samples[from - 1];
  const n = after.added ?? 0;
  const many = n > ADDED_SHARE * after.population;
  let jump = '';
  let most = 1;
  // the row before is the moment before, unless old history was merged
  if (many && before.population > 0 && after.tick - before.tick <= 2 * (sim.state.stats.sampleInterval || 30))
    for (const gene of EVOLVING_GENES) {
      const a = points(before.geneMeans[G[gene]]);
      const b = points(after.geneMeans[G[gene]]);
      if (Math.abs(b - a) <= most) continue;
      most = Math.abs(b - a);
      jump = ` (${GENE_WORDS[gene].name.toLowerCase()} from ${a} to ${b})`;
    }
  return `The comparison starts after ${many ? `${n} creature${n === 1 ? ' was' : 's were'}` : 'creatures were'} added on day ${calendarDay(sim, after.tick)}. That alone ${jump ? `changed the averages${jump}` : 'changes the averages'}, and it is not evolution.`;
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
  const plain = (text: string, generation = generationText(maxGen, alive)): EvolutionSummary => ({ sinceDay, changes: [], parts: [{ text }], text, yardstick: '', rows: [], notes: [], generation });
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
  const shown = changes.slice(0, HEADLINE_MAX);

  // every gene, by the one rule: the clear changes first, as strong as they are, then the rest, and color at the end
  const shifts = new Map(GENES.map((gene, i) => [gene, geneShift(first, last, i, context)]));
  const order = [...changes.map((c) => c.gene), ...GENES.filter((gene) => gene !== 'hue' && !changes.some((c) => c.gene === gene)), 'hue' as const];
  const rows = order.flatMap((gene): EvolutionRow[] => {
    const s = shifts.get(gene);
    return s ? [{ gene, from: points(s.from), to: points(s.to), points: s.points, sd: s.effect, upTo: s.upTo, clear: s.clear }] : [];
  });
  const first3 = changes.length > shown.length ? `the strongest ${shown.length}` : 'them';
  const notes = [
    `Averages of the living, from 0 to 100. One rule holds for every gene: a change is clear when it is larger than chance could make it. ${!changes.length ? 'So far none is.' : changes.length === 1 ? 'The clear one comes first, and the sentence above names it.' : `The clear ones come first, and the sentence above names ${first3}.`}`,
    startNote(sim, samples, from),
    `By chance: who has children and who dies is partly luck, so an average moves even when nothing favors it, in about 99 of 100 cases by no more than this. ${context.measured ? 'That was measured here, by passing made-up genes that do nothing down the real family tree.' : 'The family tree of this world has gaps by now, so that was worked out from its births and deaths.'}`,
    [...shifts.values()].some((s) => s?.source) ? 'A tribe that grows or shrinks takes all its genes with it, useful or not. When that was the main reason for a change, the sentence above says so.' : '',
    'SD: standard deviations, which measure a change by how much the creatures differ from each other.',
  ].filter(Boolean);
  if (!changes.length) return { ...plain(`No clear change yet since ${since}: what has changed so far could be chance.`), rows, notes };

  const mixed = shown.filter((c) => c.source === 'mix');
  const inside = shown.filter((c) => c.source !== 'mix');
  const partly = inside.some((c) => c.source === 'both');
  const words = (list: GeneChange[]) => changeParts(list).map((p) => p.text).join('');
  const why = mixed.length ? `mostly because ${mixReason(sim, ...mixed.map((c) => context.mix(c.index)))}.` : '';
  const parts: ChangePart[] = [{ text: `Since ${since}, creatures ` }, ...changeParts(shown), { text: why && !inside.length ? `, ${why}` : '.' }];
  const more = changes.length - shown.length;
  if (more > 0) parts.push({ text: ` ${more === 1 ? 'One other trait has' : `${more} other traits have`} changed less.` });
  // inside the tribes, or because some of them grew and others shrank: the sentence says which
  if (why && inside.length) {
    const names = listText(inside.map((c) => GENE_WORDS[c.gene].name.toLowerCase()));
    parts.push({ text: ` They ${words(mixed)} ${why} The change${inside.length === 1 ? '' : 's'} in ${names} happened ${partly ? 'partly' : 'mostly'} inside the tribes.` });
  } else if (partly) parts.push({ text: ' Part of this happened inside the tribes, and part because some grew and others shrank.' });
  else if (inside[0]?.source === 'tribes') parts.push({ text: ' This happened mostly inside the tribes, not because some grew and others shrank.' });

  // the yardstick: color, which nothing favors. When the mix of tribes changed, color shows that this moves everything
  const hue = shifts.get('hue');
  let yardstick = '';
  if (hue) {
    const least = Math.min(...shown.map((c) => Math.abs(c.effect)));
    const moved = Math.abs(hue.effect);
    const why = hue.source !== 'mix' ? 'so part of this may be chance' : inside.length ? 'because some tribes grew and others shrank' : 'for the same reason';
    yardstick = `For comparison: color, which makes no difference to survival, ${moved <= least / 2 ? 'changed far less' : moved < least * 0.9 ? 'changed less' : `changed about as much, ${why}`}.`;
  }
  return { sinceDay, changes, parts, text: parts.map((p) => p.text).join(''), yardstick, rows, notes, generation: generationText(maxGen, alive) };
}
