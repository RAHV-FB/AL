/**
 * "How they're changing": a plain-language headline about evolution for the Overview (OWNER: UI panels).
 *
 * It compares the average genes of the living creatures now (the latest stats sample) with the founding
 * population (the first sample) and names only the changes that are clearly larger than chance:
 *   |change| >= max(MIN_SHIFT, SPREAD_SHARE × pooled spread, SE_FACTOR × standard error of the difference)
 * so a small population's sampling noise and a tiny drift both read as "No clear change yet". Physical traits
 * are reported as a percentage of the trait itself ("18% faster"); behavioural genes in words only ("more
 * peaceful"). The colour-marker gene (hue) is neutral and never mentioned.
 *
 * Pure and deterministic: it reads only sim.state, has no DOM access and no clock, so it runs in node tests.
 */
import type { Simulation } from '../sim/simulation';
import { TRAIT_RANGES } from '../sim/genetics';
import { DAY_START } from '../sim/ecology';
import { GENES, type GeneName, type StatsSample } from '../sim/types';

/** Smallest change of a gene mean (gene units, 0..1) ever reported. */
export const MIN_SHIFT = 0.02;
/** A change must be at least this share of the spread of the gene (pooled standard deviation). */
export const SPREAD_SHARE = 0.25;
/** ... and at least this many standard errors of the difference of the two means (sampling noise). */
export const SE_FACTOR = 3;
/** At most this many traits are named in the headline sentence (the strongest first). */
export const HEADLINE_MAX = 3;

/** Plain words for each gene: a name, the low and high end of its scale, and the sentence parts. */
export interface GeneWords {
  /** Plain name ("Speed", "Eyesight"). */
  name: string;
  /** Short word for the low and the high end of the scale (map legend). */
  lo: string;
  hi: string;
  /** Predicate after "creatures" for a rise and a fall; `%` is replaced by "18% " (or nothing). */
  up: string;
  down: string;
  /** "are ..." phrases are merged ("are 18% faster and 9% bigger"). */
  copula: boolean;
  /** Phenotype range (value at gene 0 and 1) when the change is reported as a percentage of the trait. */
  range?: readonly [number, number];
}

export const GENE_WORDS: Record<GeneName, GeneWords> = {
  speed: { name: 'Speed', lo: 'slow', hi: 'fast', up: '%faster', down: '%slower', copula: true, range: TRAIT_RANGES.speed },
  size: { name: 'Body size', lo: 'small', hi: 'big', up: '%bigger', down: '%smaller', copula: true, range: TRAIT_RANGES.size },
  perception: { name: 'Eyesight', lo: 'sees near', hi: 'sees far', up: 'see %further', down: 'see %less far', copula: false, range: TRAIT_RANGES.perception },
  metabolism: { name: 'Hunger rate', lo: 'slow', hi: 'fast', up: 'burn food %faster', down: 'burn food %more slowly', copula: false, range: TRAIT_RANGES.metabolism },
  aggression: { name: 'Aggression', lo: 'peaceful', hi: 'aggressive', up: 'more aggressive', down: 'more peaceful', copula: true },
  sociability: { name: 'Friendliness', lo: 'loner', hi: 'sociable', up: 'seek more company', down: 'keep more to themselves', copula: false },
  altruism: { name: 'Generosity', lo: 'selfish', hi: 'generous', up: 'share more food', down: 'share less food', copula: false },
  fertility: { name: 'Breeding drive', lo: 'few young', hi: 'many young', up: 'breed more often', down: 'breed less often', copula: false },
  longevity: { name: 'Lifespan', lo: 'short', hi: 'long', up: 'live %longer', down: 'live %shorter lives', copula: false, range: TRAIT_RANGES.longevity },
  immunity: { name: 'Immunity', lo: 'weak', hi: 'strong', up: 'resist disease better', down: 'resist disease less well', copula: false },
  efficiency: { name: 'Food per bite', lo: 'little', hi: 'a lot', up: 'get %more food from each bite', down: 'get %less food from each bite', copula: false, range: TRAIT_RANGES.efficiency },
  hue: { name: 'Color marker', lo: 'low', hi: 'high', up: 'changed color', down: 'changed color', copula: false },
};

/** Genes that can be shown on the map and in the headline (hue is a neutral colour marker). */
export const EVOLVING_GENES: readonly GeneName[] = GENES.filter((g) => g !== 'hue');

/** One clear change of a gene between the founders and now. */
export interface GeneChange {
  gene: GeneName;
  /** Index into GENES. */
  index: number;
  from: number;
  to: number;
  /** Signed change of the gene mean (gene units). */
  delta: number;
  /** Change in pooled standard deviations (effect size, signed). */
  effect: number;
  /** Signed percentage change of the trait (physical traits only), rounded; null otherwise. */
  pct: number | null;
  /** Predicate after "creatures", e.g. "are 18% faster" or "see further". */
  phrase: string;
}

export interface EvolutionSummary {
  /** Calendar day of the founding sample ("Since day 1"). */
  sinceDay: number;
  /** All clear changes, strongest first. */
  changes: GeneChange[];
  /**
   * The headline sentence as parts; a part with `gene` names a changed trait (the panel makes it a link to
   * the Genes chart). Joined, the parts give `text`.
   */
  parts: { text: string; gene?: GeneName }[];
  /** The headline sentence. */
  text: string;
  /** What "generation" means, with the newest generation alive ("... great-grandchildren of the first ones."). */
  generation: string;
}

const dayOf = (sim: Simulation, tick: number): number => {
  const dl = Math.max(1, Math.round(sim.config.dayLength || 600));
  return Math.floor((Math.max(0, tick) + Math.round(DAY_START * dl)) / dl) + 1;
};

/**
 * Clear changes of every evolving gene between two samples, strongest first (by effect size; ties by gene
 * order, so the result is deterministic).
 */
export function geneChanges(first: StatsSample, last: StatsSample): GeneChange[] {
  const n0 = first.population;
  const n1 = last.population;
  const out: GeneChange[] = [];
  if (!(n0 >= 2) || !(n1 >= 2)) return out;
  for (const gene of EVOLVING_GENES) {
    const i = GENES.indexOf(gene);
    const from = first.geneMeans[i];
    const to = last.geneMeans[i];
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    const s0 = Math.max(0, first.geneStd[i] ?? 0);
    const s1 = Math.max(0, last.geneStd[i] ?? 0);
    const delta = to - from;
    const pooled = Math.sqrt((s0 * s0 + s1 * s1) / 2);
    const se = Math.sqrt((s0 * s0) / n0 + (s1 * s1) / n1);
    const need = Math.max(MIN_SHIFT, SPREAD_SHARE * pooled, SE_FACTOR * se);
    if (!(Math.abs(delta) >= need)) continue;
    const w = GENE_WORDS[gene];
    let pct: number | null = null;
    if (w.range) {
      const t0 = w.range[0] + (w.range[1] - w.range[0]) * from;
      const t1 = w.range[0] + (w.range[1] - w.range[0]) * to;
      if (t0 > 0) pct = Math.round(((t1 - t0) / t0) * 100);
      if (pct === 0) pct = null;
    }
    const tmpl = delta > 0 ? w.up : w.down;
    const words = tmpl.replace('%', pct !== null ? `${Math.abs(pct)}% ` : '');
    out.push({ gene, index: i, from, to, delta, effect: pooled > 0 ? delta / pooled : delta / MIN_SHIFT, pct, phrase: w.copula ? `are ${words}` : words });
  }
  out.sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect) || a.index - b.index);
  return out;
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

/** Join sentence parts: "A", "A and B", "A, B and C" (", and" after a part that already has "and"). */
function joinParts(items: { text: string; gene?: GeneName }[][]): { text: string; gene?: GeneName }[] {
  const out: { text: string; gene?: GeneName }[] = [];
  items.forEach((it, k) => {
    if (k > 0) {
      const last = k === items.length - 1;
      const prevHasAnd = items[k - 1].filter((x) => x.gene).length > 1;
      out.push({ text: last ? (prevHasAnd || items.length > 2 ? ', and ' : ' and ') : ', ' });
    }
    out.push(...it);
  });
  return out;
}

/**
 * The headline: "Since day 1, creatures are 18% faster and 9% bigger, and see further." (the strongest
 * HEADLINE_MAX changes), or "No clear change yet ..." and a sentence about generations.
 */
export function describeEvolution(sim: Simulation): EvolutionSummary {
  const samples = sim.state.stats.samples;
  const first = samples[0];
  const last = samples[samples.length - 1];
  let alive = 0;
  let maxGen = 0;
  for (const a of sim.state.agents) {
    if (!a.alive) continue;
    alive++;
    if (a.generation > maxGen) maxGen = a.generation;
  }
  const generation = generationText(maxGen, alive);
  const sinceDay = first ? dayOf(sim, first.tick) : dayOf(sim, sim.state.tick);
  if (!first || !last || first === last) {
    const text = 'No clear change yet. Give it a few days of births and deaths.';
    return { sinceDay, changes: [], parts: [{ text }], text, generation };
  }
  if (alive === 0 || last.population < 2) {
    const text = 'Too few creatures are alive to tell how they are changing.';
    return { sinceDay, changes: [], parts: [{ text }], text, generation };
  }
  const changes = geneChanges(first, last);
  if (!changes.length) {
    const text = `No clear change since day ${sinceDay} yet: the creatures alive now are much like the first ones.`;
    return { sinceDay, changes, parts: [{ text }], text, generation };
  }
  const shown = changes.slice(0, HEADLINE_MAX);
  // "are" phrases first and merged: "are 18% faster and 9% bigger"
  const cop = shown.filter((c) => GENE_WORDS[c.gene].copula);
  const verbs = shown.filter((c) => !GENE_WORDS[c.gene].copula);
  const groups: { text: string; gene?: GeneName }[][] = [];
  if (cop.length) {
    const words = cop.map((c) => ({ text: c.phrase.replace(/^are /, ''), gene: c.gene }));
    const g: { text: string; gene?: GeneName }[] = [{ text: 'are ' }];
    words.forEach((w, k) => {
      if (k > 0) g.push({ text: k === words.length - 1 ? ' and ' : ', ' });
      g.push(w);
    });
    groups.push(g);
  }
  for (const c of verbs) groups.push([{ text: c.phrase, gene: c.gene }]);
  const parts = [{ text: `Since day ${sinceDay}, creatures ` }, ...joinParts(groups), { text: '.' }];
  const more = changes.length - shown.length;
  if (more > 0) parts.push({ text: ` ${more === 1 ? 'One other trait has' : `${more} other traits have`} changed less.` });
  const text = parts.map((p) => p.text).join('');
  return { sinceDay, changes, parts, text, generation };
}
