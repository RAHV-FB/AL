/**
 * What changed in the genes of a world, whether chance explains it, and where it came from (OWNER: Analytics).
 * The Overview's headline (src/ui/evolution.ts) and the event log (chronicle.ts) both use it, so they agree.
 *
 * - Since when: a comparison starts with the founders, or after the last time many creatures were added, because
 *   creatures the user puts in are not evolution (`baselineIndex`).
 * - More than chance: who has children and who dies is partly luck, so the average of every gene wanders even
 *   when nothing favors it (genetic drift). How far, is measured in the world itself: made-up genes that do
 *   nothing are passed down its recorded family tree (`driftSpread`).
 * - One rule for every gene and every place that names a change: it counts when the average has moved by more whole
 *   points out of 100 than chance could move it (`GeneShift.clear`). These are the very numbers the Overview's table
 *   shows, so every reader can check the sentence above it, in both directions.
 * - Where from: the average can move because the creatures inside the tribes changed, or because one tribe grew
 *   and another shrank (`tribeMix`). Both can be selection, but they are different stories: a tribe takes all its
 *   genes with it, useful or not, so a change that came mostly from there is always named with that reason.
 *
 * Pure and deterministic: reads the state only, and never touches the simulation's random numbers.
 */
import type { Simulation } from './simulation';
import { DAY_START } from './ecology';
import { TRAIT_RANGES } from './genetics';
import { sq } from './math';
import { theTribe } from './social';
import { GENES, NONE, type GeneName, type StatsSample, type Tribe, type TribeId } from './types';
import { GENE_WORDS } from './words';

/**
 * "By chance up to": this many times what luck alone typically does. Luck alone stays below that in about 99 of 100
 * cases, which is what the Overview tells its readers. (Measured with genes that do nothing in seven experiments on
 * days 4, 10 and 20: 99.5 of 100 or more, and still 99 of 100 when tribes differ in the gene a little.)
 */
export const SE_FACTOR = 3;
/** Made-up genes passed down the family tree to measure chance, 32 to a word: 256 of them give it to about 4%. */
const NULL_WORDS = 8;
/**
 * Without a complete family tree (it is trimmed in very long runs), drift is estimated from the numbers of births
 * and deaths. Families are not equal, so it is up to twice (in variance) what equal chances for all would give:
 * measured on whole runs of the presets.
 */
export const DRIFT_FACTOR = 2;
/** Creatures added since a sample make it unfit to compare with once they are more than this share of the living. */
export const ADDED_SHARE = 0.05;

/** Genes that can be favored by survival (hue is a neutral color marker). */
export const EVOLVING_GENES: readonly GeneName[] = GENES.filter((g) => g !== 'hue');

/** The physical traits: their change is given as a percentage of the trait. (Of behavior there is only more or less.) */
const PHYSICAL = ['speed', 'size', 'perception', 'metabolism', 'longevity', 'efficiency'] as const;
const traitRange = (gene: GeneName): readonly [number, number] | undefined => {
  const p = PHYSICAL.find((g) => g === gene);
  return p && TRAIT_RANGES[p];
};

/** What a comparison reads of a sample. */
export type GeneAverages = Pick<StatsSample, 'population' | 'geneMeans' | 'geneStd'>;

/** How the average of a gene moved between two moments (gene units, 0..1). */
export interface GeneShift {
  from: number;
  to: number;
  /** Signed change of the average. */
  delta: number;
  /** The same in whole points out of 100, between the two averages as a table shows them (rounded). */
  points: number;
  /** The same in pooled standard deviations (effect size, signed). */
  effect: number;
  /** How far the average could have moved by chance alone. */
  chance: number;
  /** The same in whole points, at least 1: "by chance up to 8". */
  upTo: number;
  /** The one rule: the average moved by more points than chance could move it. */
  clear: boolean;
  /** The part of the change that happened inside the tribes (all of it without tribes to tell apart). */
  inside: number;
  /** Where the change came from: inside the tribes, from their growing and shrinking, or a good part from each. Null without tribes to tell apart. */
  source: 'tribes' | 'mix' | 'both' | null;
}

/** One clear change of a gene since the start of the comparison. */
export interface GeneChange extends GeneShift {
  gene: GeneName;
  /** Index into GENES. */
  index: number;
  /** Signed percentage change of the trait (physical traits only), rounded; null otherwise. */
  pct: number | null;
  /** Predicate after "creatures", e.g. "are 18% faster" or "see further". */
  phrase: string;
}

/**
 * Index of the sample that "since then" compares with: the first one, or the one in which the last large
 * addition of creatures arrived.
 */
export function baselineIndex(samples: readonly StatsSample[]): number {
  let added = 0;
  for (let i = samples.length - 1; i > 0; i--) {
    const n = samples[i].added ?? 0;
    if (!(n > 0)) continue;
    added += n;
    if (added > ADDED_SHARE * samples[i].population) return i;
  }
  return 0;
}

/**
 * Variance of a gene mean that random drift has added since sample `from`, in units of the variance of the gene
 * itself: every birth and every death moves the average by about one creature's difference in n.
 */
export function driftVariance(samples: readonly StatsSample[], from = 0): number {
  let v = 0;
  for (let i = from + 1; i < samples.length; i++) {
    const s = samples[i];
    if (s.population > 0) v += (s.births + s.deaths) / (s.population * s.population);
  }
  return DRIFT_FACTOR * v;
}

/**
 * How far luck alone typically moves the average of a gene since tick `since`, in standard deviations of the gene:
 * every creature alive then gets made-up genes that do nothing (each present or not, one bit), their descendants
 * inherit them as they do real ones (each from one of the two parents), and the averages of the living are compared.
 * Null when the family tree has gaps. Its random numbers are its own, so the same world always gives the same answer.
 */
export function driftSpread(sim: Simulation, since: number): number | null {
  const lin = sim.state.lineage;
  const W = NULL_WORDS;
  const genes = new Int32Array(lin.length * W);
  const row = new Map<number, number>();
  const then = new Float64Array(W * 32);
  const now = new Float64Array(W * 32);
  let n0 = 0;
  let n1 = 0;
  let seed = 0x5eed;
  const bits = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return t ^ (t >>> 14);
  };
  const count = (sums: Float64Array, at: number): void => {
    for (let k = 0; k < sums.length; k++) sums[k] += (genes[at + (k >> 5)] >>> (k & 31)) & 1;
  };
  // records are kept in the order of birth, so parents come before their children
  for (let i = 0; i < lin.length; i++) {
    const l = lin[i];
    const at = i * W;
    row.set(l.id, at);
    if (l.birthTick > since && l.parents[0] !== NONE) {
      const a = row.get(l.parents[0]);
      const b = row.get(l.parents[1]);
      if (a === undefined || b === undefined) return null;
      for (let w = 0; w < W; w++) {
        const from = bits();
        genes[at + w] = (genes[a + w] & from) | (genes[b + w] & ~from);
      }
    } else for (let w = 0; w < W; w++) genes[at + w] = bits();
    if (l.birthTick <= since && (l.deathTick < 0 || l.deathTick > since)) {
      n0++;
      count(then, at);
    }
    if (l.deathTick < 0) {
      n1++;
      count(now, at);
    }
  }
  if (n0 < 2 || n1 < 2) return null;
  let moved = 0;
  let spread = 0;
  for (let k = 0; k < then.length; k++) {
    const m0 = then[k] / n0;
    const m1 = now[k] / n1;
    moved += sq(m1 - m0);
    spread += (m0 * (1 - m0) + m1 * (1 - m1)) / 2;
  }
  return spread > 0 ? Math.sqrt(moved / spread) : null;
}

/** How far luck alone typically goes, in standard deviations of a gene. */
export interface Luck {
  luck: number;
  /** Measured in the family tree; false: estimated, because that has gaps. */
  measured: boolean;
}

/** Luck since sample `from`: measured in the family tree, or estimated when that has gaps. */
export function luckSince(sim: Simulation, samples: readonly StatsSample[], from: number): Luck {
  const luck = driftSpread(sim, samples[from].tick);
  if (luck !== null) return { luck, measured: true };
  return { luck: Math.max(Math.sqrt(driftVariance(samples, from)), luckOfTheDraw(samples[from], samples[samples.length - 1])), measured: false };
}

/** How far apart the averages of two groups of creatures typically are when they were drawn from the same lot. */
const luckOfTheDraw = (a: Pick<StatsSample, 'population'>, b: Pick<StatsSample, 'population'>): number => Math.sqrt(1 / a.population + 1 / b.population);

/** What a comparison takes into account beside the averages: luck (`luckSince`) and the tribes (`tribeMix`). */
export interface ChangeContext {
  /** How far luck alone typically moves an average, in standard deviations of the gene. Left out: two groups are compared, not two moments. */
  luck?: number;
  /** Where the change of gene i came from; null when there is nothing to tell apart. */
  mix?(i: number): TribeMix | null;
}

/** An average in whole points out of 100, as every table and chart shows it. */
export const points = (mean: number): number => Math.round(100 * mean);

/** How one gene (index into GENES) moved between two moments, and how far chance alone could have moved it. */
export function geneShift(first: GeneAverages, last: GeneAverages, i: number, { luck = luckOfTheDraw(first, last), mix }: ChangeContext = {}): GeneShift | null {
  const from = first.geneMeans[i];
  const to = last.geneMeans[i];
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  const pooled = Math.sqrt((sq(first.geneStd[i] || 0) + sq(last.geneStd[i] || 0)) / 2);
  const m = mix?.(i) ?? null;
  const split = m && m.groups > 1 ? m : null;
  const delta = to - from;
  const chance = SE_FACTOR * luck * pooled;
  const upTo = Math.max(1, points(chance));
  const moved = points(to) - points(from);
  return {
    from,
    to,
    delta,
    points: moved,
    effect: delta / Math.max(pooled, 0.01),
    chance,
    upTo,
    clear: Math.abs(moved) > upTo,
    inside: split ? split.inside : delta,
    source: split ? sourceOf(split) : null,
  };
}

/** Clear changes of every evolving gene between two moments, strongest first (by effect size; ties by gene order, so the result is deterministic). */
export function geneChanges(first: GeneAverages, last: GeneAverages, context: ChangeContext = {}): GeneChange[] {
  const out: GeneChange[] = [];
  if (!(first.population >= 2) || !(last.population >= 2)) return out;
  for (const gene of EVOLVING_GENES) {
    const index = GENES.indexOf(gene);
    const s = geneShift(first, last, index, context);
    if (!s?.clear) continue;
    const w = GENE_WORDS[gene];
    let pct: number | null = null;
    const range = traitRange(gene);
    if (range) {
      const t0 = range[0] + (range[1] - range[0]) * s.from;
      const t1 = range[0] + (range[1] - range[0]) * s.to;
      if (t0 > 0) pct = Math.round(((t1 - t0) / t0) * 100);
      if (pct === 0) pct = null;
    }
    const words = (s.delta > 0 ? w.up : w.down).replace('%', pct !== null ? `${Math.abs(pct)}% ` : '');
    out.push({ gene, index, ...s, pct, phrase: w.copula ? `are ${words}` : words });
  }
  out.sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect) || a.index - b.index);
  return out;
}

/** Everything a comparison of now (`last`) with sample `from` takes into account. */
export function changeContext(sim: Simulation, samples: readonly StatsSample[], from: number, last: StatsSample, luck = luckSince(sim, samples, from)): Luck & { mix(i: number): TribeMix | null } {
  const { byTribe } = samples[from];
  return { ...luck, mix: (i) => (byTribe && last.byTribe ? tribeMix(sim.state.tribes, byTribe, last.byTribe, i) : null) };
}

// ------------------------------------------------------------------ inside the tribes, or the mix of tribes

type TribeGenes = NonNullable<StatsSample['byTribe']>;

/** Where the change of one gene came from. */
export interface TribeMix {
  /** Groups compared: tribes of the start (each with the tribes that split from it later), and loners. */
  groups: number;
  /** Change that came from inside the groups, and from the groups growing and shrinking (gene units; they add up). */
  inside: number;
  mix: number;
  /** How far the groups themselves are apart (variance of their averages, over both moments). */
  apart: number;
  /** The group whose growing or shrinking moved the average most in the direction of the change (NONE: loners). */
  tribe: TribeId;
  /** Tribes that split from it (founded by loners: from NONE) are counted in that group now. */
  split: boolean;
  /** What that group alone contributed (gene units), and its share of all creatures then and now. */
  part: number;
  shareFrom: number;
  shareTo: number;
}

/** True when growing and shrinking tribes explain more than half of the change. */
const mostlyMix = (m: TribeMix): boolean => m.groups > 1 && m.mix / (m.inside + m.mix) > 0.5;
/** A quarter or more is a good part of it. */
const sourceOf = (m: TribeMix): 'tribes' | 'mix' | 'both' => (mostlyMix(m) ? 'mix' : m.mix / (m.inside + m.mix) >= 0.25 ? 'both' : 'tribes');

/**
 * Split the change of gene `i` between two moments into what happened inside the tribes and what came from the
 * mix of tribes (shares times differences, evenly averaged over both moments, so nothing is left over). A tribe
 * that split off later counts with the tribe it came from; tribes founded by loners count with the loners.
 */
export function tribeMix(tribes: readonly Pick<Tribe, 'id' | 'parentTribeId'>[], then: TribeGenes, now: TribeGenes, i: number): TribeMix | null {
  const groups = new Map<TribeId, { n0: number; g0: number; n1: number; g1: number }>();
  let n0 = 0;
  let n1 = 0;
  for (const [id, n, g] of then) {
    if (!(n > 0)) continue;
    groups.set(id, { n0: n, g0: g[i] * n, n1: 0, g1: 0 });
    n0 += n;
  }
  const known = new Set(groups.keys());
  const split = new Set<TribeId>();
  const parent = new Map(tribes.map((t) => [t.id, t.parentTribeId]));
  for (const [id, n, g] of now) {
    if (!(n > 0)) continue;
    let root: TribeId = id;
    for (let hops = 0; !known.has(root) && root !== NONE && hops < 1000; hops++) root = parent.get(root) ?? NONE;
    if (root !== id) split.add(root);
    let e = groups.get(root);
    if (!e) groups.set(root, (e = { n0: 0, g0: 0, n1: 0, g1: 0 }));
    e.n1 += n;
    e.g1 += g[i] * n;
    n1 += n;
  }
  if (!(n0 > 0) || !(n1 > 0)) return null;
  let from = 0;
  let to = 0;
  for (const e of groups.values()) {
    from += e.g0 / n0;
    to += e.g1 / n1;
  }
  const out: TribeMix = { groups: groups.size, inside: 0, mix: 0, apart: 0, tribe: NONE, split: false, part: 0, shareFrom: 0, shareTo: 0 };
  const middle = (from + to) / 2;
  const sign = Math.sign(to - from);
  let best = 0;
  for (const [id, e] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    const p0 = e.n0 / n0;
    const p1 = e.n1 / n1;
    // a group that is new or gone has no difference of its own: all it did was to change the mix
    const m0 = e.n0 > 0 ? e.g0 / e.n0 : e.g1 / e.n1;
    const m1 = e.n1 > 0 ? e.g1 / e.n1 : m0;
    out.inside += ((p0 + p1) / 2) * (m1 - m0);
    out.apart += (p0 * sq(m0 - from) + p1 * sq(m1 - to)) / 2;
    const part = (p1 - p0) * ((m0 + m1) / 2 - middle);
    out.mix += part;
    if (part * sign > best) {
      best = part * sign;
      Object.assign(out, { tribe: id, split: split.has(id), part, shareFrom: p0, shareTo: p1 });
    }
  }
  return out;
}

// ------------------------------------------------------------------ in words

/** A piece of a sentence; one with `gene` names a changed trait (the Overview makes it a link to its chart). */
export interface ChangePart {
  text: string;
  gene?: GeneName;
}

/** The calendar day of a tick, as the clock in the top bar counts it (the run starts in the morning of Day 1). */
export function calendarDay(sim: Simulation, tick: number): number {
  const dl = Math.max(1, Math.round(sim.config.dayLength || 600));
  return Math.floor((Math.max(0, tick) + Math.round(DAY_START * dl)) / dl) + 1;
}

/** "day 1", or "day 3, when 200 creatures were added": where the comparison with sample `from` starts. */
export function sinceText(sim: Simulation, samples: readonly StatsSample[], from: number): string {
  const s = samples[from];
  const day = `day ${calendarDay(sim, s.tick)}`;
  if (from === 0) return day;
  const n = s.added ?? 0;
  return `${day}, when ${n > ADDED_SHARE * s.population ? `${n} creature${n === 1 ? ' was' : 's were'}` : 'creatures were'} added`;
}

/** Join sentence parts: "A", "A and B", "A, B and C" (", and" after a part that already has "and"). */
function joinParts(items: ChangePart[][]): ChangePart[] {
  const out: ChangePart[] = [];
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
 * What follows "creatures": "are 18% faster and 9% bigger, and see further". With `numbers`, changes that have
 * no percentage say how far they went: "are more peaceful (from 48 to 40 out of 100)".
 */
export function changeParts(changes: readonly GeneChange[], numbers = false): ChangePart[] {
  const text = (c: GeneChange) => {
    const words = c.phrase.replace(/^are /, '');
    return numbers && c.pct === null ? `${words} (from ${Math.round(c.from * 100)} to ${Math.round(c.to * 100)} out of 100)` : words;
  };
  // "are" phrases first and merged
  const cop = changes.filter((c) => GENE_WORDS[c.gene].copula);
  const groups: ChangePart[][] = [];
  if (cop.length) {
    const g: ChangePart[] = [{ text: 'are ' }];
    cop.forEach((c, k) => {
      if (k > 0) g.push({ text: k === cop.length - 1 ? ' and ' : ', ' });
      g.push({ text: text(c), gene: c.gene });
    });
    groups.push(g);
  }
  for (const c of changes) if (!GENE_WORDS[c.gene].copula) groups.push([{ text: text(c), gene: c.gene }]);
  return joinParts(groups);
}

/**
 * The reason to name when more than half of a change came from the mix of tribes: "the Crimson Raiders shrank
 * from 50% to 14% of all creatures", when one of them explains more than half, else "some tribes grew while others
 * shrank". One reason for several changes names every such tribe behind the second form. Tribes that split from the
 * named one count with it, and the sentence says so. Null when the changes happened inside the tribes, or when the
 * samples do not say.
 */
export function mixReason(sim: Simulation, ...mixes: (TribeMix | null)[]): string | null {
  const mixed = mixes.filter((m): m is TribeMix => m !== null && mostlyMix(m));
  if (!mixed.length) return null;
  const named = new Map<string, TribeMix>();
  let unnamed = 0;
  for (const m of mixed) {
    const tribe = sim.state.tribes.find((t) => t.id === m.tribe);
    if (m.part / (m.inside + m.mix) > 0.5 && (tribe || m.tribe === NONE)) {
      const who = tribe ? theTribe(tribe) : 'creatures without a tribe';
      named.set(m.split ? `${who} and the tribes ${tribe ? 'that split from them' : 'they founded'}` : who, m);
    } else unnamed++;
  }
  const shares = (m: TribeMix) => `from ${Math.round(m.shareFrom * 100)}% to ${Math.round(m.shareTo * 100)}%`;
  const list = [...named];
  if (list.length === 1 && !unnamed) return `${list[0][0]} ${list[0][1].shareTo < list[0][1].shareFrom ? 'shrank' : 'grew'} ${shares(list[0][1])} of all creatures`;
  return `some tribes grew while others shrank${list.length ? ` (${list.map(([who, m]) => `${who} ${shares(m)}`).join(', ')} of all creatures)` : ''}`;
}
