// OWNER: UI shell ("Would it happen again?"). The same experiment repeated in other worlds (other seeds), each
// once untouched and, when the user changed something, once with the same changes. Numbers and wording only: no
// DOM and no worker, so it is tested in Node. What happens in nearly every world is an effect; the rest is luck.
import { PARAM_SPECS } from '../sim/config';
import { landDone } from '../sim/deeds';
import { listText } from '../sim/logtext';
import { GENES } from '../sim/types';
import type { DeathCause, GeneName, InterventionRecord, StatsSample } from '../sim/types';
import { CAUSE_WORDS } from '../sim/words';
import { GENE_LABELS } from './analytics';
import { fmtInt } from './dom';
import { toCsv } from './export';
import { type LabPoint, pointCollector } from './lab-run';

/** 'mine': with the user's changes. 'plain': the experiment left alone. */
export type LabGroup = 'mine' | 'plain';
export interface LabRun {
  group: LabGroup;
  seed: number;
  points: LabPoint[];
}

/** What the worlds are compared by. Chosen before the run, so that nobody picks the number that suits best. */
export interface LabOutcome {
  id: string;
  label: string;
  /** "creature alive", "creatures alive" */
  one: string;
  many: string;
  /** A count of the moment ("on day 9") or of everything since the start ("by day 9"). */
  when: 'on' | 'by';
  value(p: LabPoint): number;
}

/** Deaths of one cause, in the words the rest of the app uses for it: "deaths of hunger", "deaths in fights". */
function deathsBy(cause: DeathCause): LabOutcome {
  const how = CAUSE_WORDS[cause].many;
  return { id: cause, label: `Deaths ${how}`, one: `death ${how}`, many: `deaths ${how}`, when: 'by', value: (p) => p.byCause[cause] ?? 0 };
}

export const OUTCOMES: readonly LabOutcome[] = [
  { id: 'alive', label: 'Creatures alive', one: 'creature alive', many: 'creatures alive', when: 'on', value: (p) => p.population },
  { id: 'born', label: 'Births', one: 'birth', many: 'births', when: 'by', value: (p) => p.births },
  { id: 'died', label: 'Deaths', one: 'death', many: 'deaths', when: 'by', value: (p) => p.deaths },
  deathsBy('starvation'),
  deathsBy('combat'),
  deathsBy('disease'),
  { id: 'tribes', label: 'Tribes', one: 'tribe', many: 'tribes', when: 'on', value: (p) => p.tribes },
];

/** The seeds of `n` other worlds: the numbers after this world's own seed, so that anybody can repeat them. */
export function labSeeds(seed: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => (seed + i + 1) >>> 0);
}

/** The points of the world on screen, on the same clock as the repeated runs. */
export function pointsOf(samples: readonly StatsSample[]): LabPoint[] {
  const c = pointCollector();
  for (const s of samples) c.add(s);
  return c.points;
}

export function median(v: readonly number[]): number {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * How likely it is that at least `k` of `n` coins (or at most n - k) show the same side by luck alone: the
 * two-sided sign test. Small means that luck is a poor explanation.
 */
export function signChance(k: number, n: number): number {
  if (n <= 0) return 1;
  const top = Math.max(k, n - k);
  let p = 0;
  let c = 1; // n over i
  for (let i = 0; i <= n; i++) {
    if (i >= top) p += c;
    c = (c * (n - i)) / (i + 1);
  }
  return Math.min(1, (2 * p) / 2 ** n);
}

/** At or below this chance a result counts as clear (6 of 6, 9 of 10 or 15 of 20 worlds). */
const CLEAR = 0.05;
/** All genes but the neutral one are looked at together, and one of many looks clear by luck more easily: their chances are multiplied. */
const GENE_TESTS = GENES.length - 1;

export interface LabBand {
  ticks: number[];
  mid: number[];
  lo: number[];
  hi: number[];
}

/** Lowest, typical (median) and highest value of a group over time, up to the last tick all its runs have. */
export function bandOf(runs: readonly LabRun[], outcome: LabOutcome): LabBand {
  const out: LabBand = { ticks: [], mid: [], lo: [], hi: [] };
  if (!runs.length) return out;
  const n = Math.min(...runs.map((r) => r.points.length));
  for (let i = 0; i < n; i++) {
    const v = runs.map((r) => outcome.value(r.points[i]));
    out.ticks.push(runs[0].points[i].tick);
    out.mid.push(median(v));
    out.lo.push(Math.min(...v));
    out.hi.push(Math.max(...v));
  }
  return out;
}

const last = (r: LabRun): LabPoint => r.points[r.points.length - 1];
const worlds = (n: number, all: number): string => (n === all ? `all ${fmtInt(all)}` : `${fmtInt(n)} of ${fmtInt(all)}`);
const range = (v: readonly number[]): string => (Math.min(...v) === Math.max(...v) ? fmtInt(v[0]) : `${fmtInt(Math.min(...v))} to ${fmtInt(Math.max(...v))}`);
const side = (d: number): string => (d === 0 ? 'no difference' : `${fmtInt(Math.abs(d))} ${d < 0 ? 'fewer' : 'more'}`);

/** Seeds that ran both with the changes and without, as pairs. */
export function pairsOf(runs: readonly LabRun[]): { seed: number; mine: LabRun; plain: LabRun }[] {
  const plain = new Map(runs.filter((r) => r.group === 'plain').map((r) => [r.seed, r]));
  return runs.filter((r) => r.group === 'mine' && plain.has(r.seed)).map((r) => ({ seed: r.seed, mine: r, plain: plain.get(r.seed)! }));
}

export interface LabVerdict {
  text: string;
  /** For the small print: which test, over how many pairs, with which result. */
  test: string;
}

/**
 * What the repeated worlds say. `here`: the same number for the world on screen at the same moment (null: it is not
 * that old yet). `complete`: every planned world is done; before that there is no judgment, or somebody could
 * stop at the moment that suits. `day`: a text such as "day 13". `what`: the changes, as whatYouDid names them.
 */
export function labVerdict(runs: readonly LabRun[], outcome: LabOutcome, here: number | null, day: string, complete: boolean, what = 'your changes'): LabVerdict {
  const at = `${outcome.when} ${day}`;
  const pairs = pairsOf(runs);
  if (pairs.length) {
    const d = pairs.map((p) => outcome.value(last(p.mine)) - outcome.value(last(p.plain)));
    const n = pairs.length;
    const fewer = d.filter((x) => x < 0).length;
    const more = d.filter((x) => x > 0).length;
    const mid = median(d);
    const typical = Math.sign(mid) * Math.ceil(Math.abs(mid) - 0.5); // half a creature more weighs as much as half a creature fewer
    const lo = Math.min(...d);
    const hi = Math.max(...d);
    const spread = lo === hi ? '' : lo > 0 || hi < 0 ? ` (between ${fmtInt(Math.min(Math.abs(lo), Math.abs(hi)))} and ${side(Math.abs(lo) > Math.abs(hi) ? lo : hi)})` : ` (from ${side(lo)} to ${side(hi)})`;
    // worlds without any difference say nothing about the direction: the sign test leaves them out
    const k = Math.max(fewer, more);
    const p = signChance(k, fewer + more);
    const clear = complete && typical !== 0 && p <= CLEAR;
    const test = complete ? `Sign test over ${fmtInt(fewer + more)} pairs of worlds: p = ${p < 0.001 ? '0.001 or less' : p.toFixed(p < 0.1 ? 3 : 2)}.` : '';
    let text: string;
    if (!fewer && !more) text = `${what[0].toUpperCase()}${what.slice(1)} made no difference to the number of ${outcome.many} ${at} in any of the ${fmtInt(n)} other worlds.`;
    else if (clear || (!complete && k >= n * 0.8)) {
      const word = fewer > more ? 'fewer' : 'more';
      text = `With ${what} there were ${word} ${outcome.many} ${at} in ${worlds(k, n)} other worlds, typically ${side(typical)}${spread}.${clear ? ' Luck alone would hardly do that.' : ''}`;
    } else {
      text = `With ${what} there were fewer ${outcome.many} ${at} in ${fmtInt(fewer)} of ${fmtInt(n)} other worlds and more in ${fmtInt(more)}, typically ${side(typical)}${spread}.`;
      if (complete) text = `No clear difference. ${text} What you saw in this world may have been luck.`;
    }
    if (outcome.id === 'alive') {
      const a = pairs.filter((x) => last(x.mine).population === 0).length;
      const b = pairs.filter((x) => last(x.plain).population === 0).length;
      if (a || b) text += ` Everyone had died in ${a ? fmtInt(a) : 'none'} of the worlds with your changes and in ${b ? fmtInt(b) : 'none'} of the untouched ones.`;
    }
    return { text: complete ? text : `So far: ${text[0].toLowerCase()}${text.slice(1)}`, test };
  }
  const v = runs.filter((r) => r.group === 'plain').map((r) => outcome.value(last(r)));
  if (!v.length) return { text: '', test: '' };
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  const others = `${fmtInt(v.length)} other islands with the same rules had ${range(v)}, typically ${fmtInt(Math.round(median(v)))}`;
  if (here === null) return { text: `${others[0].toUpperCase()}${others.slice(1)} ${outcome.many} ${at}.`, test: '' };
  const place = here < lo ? 'fewer than in any of the others' : here > hi ? 'more than in any of the others' : '';
  const gone = outcome.id === 'alive' ? v.filter((x) => x === 0).length : 0;
  return {
    text: `This world had ${fmtInt(here)} ${here === 1 ? outcome.one : outcome.many} ${at}${place ? `, ${place}` : ''}. ${others}.${place ? '' : ' So this world is nothing unusual.'}${gone ? ` In ${gone === v.length ? 'all' : fmtInt(gone)} of them everyone had died.` : ''}`,
    test: '',
  };
}

export interface GeneCell {
  /** Typical change of the average since the start, on the 0 to 100 scale, and the smallest and largest one. */
  change: number;
  lo: number;
  hi: number;
  /** In how many worlds it went that way, of how many with somebody left. */
  same: number;
  of: number;
  clear: boolean;
}
export interface GeneRow {
  gene: GeneName;
  label: string;
  plain: GeneCell | null;
  mine: GeneCell | null;
  /** With the changes against without, in the same world. */
  diff: GeneCell | null;
  /** Moved inward from near the end of its scale, where mutation alone pushes that way. */
  edge: boolean;
}

/** `drift`: how far the neutral gene typically moved; what is not larger than that is no finding. */
function geneCell(d: readonly number[], drift: number): GeneCell | null {
  if (d.length < 3) return null;
  const change = median(d);
  const same = d.filter((x) => (change >= 0 ? x > 0 : x < 0)).length;
  const moved = d.filter((x) => x !== 0).length;
  return { change, lo: Math.min(...d), hi: Math.max(...d), same, of: d.length, clear: Math.abs(change) >= Math.max(1, drift) && signChance(same, moved) * GENE_TESTS <= CLEAR };
}

const NEUTRAL: GeneName = 'hue';
/** Near the end of the 0 to 1 scale. */
const EDGE = 0.15;

/** The fewest worlds with survivors in which a single gene can be judged at all. */
export const GENE_WORLDS = (() => {
  let n = 1;
  while (signChance(n, n) * GENE_TESTS > CLEAR) n++;
  return n;
})();

/**
 * The genes whose average moved the same way in nearly every world (that is selection), strongest first, and the
 * neutral color gene last: nothing selects for it, so it shows what chance alone does.
 */
export function geneRows(runs: readonly LabRun[]): GeneRow[] {
  const plain = runs.filter((r) => r.group === 'plain');
  const mine = runs.filter((r) => r.group === 'mine');
  const pairs = pairsOf(runs);
  const moved = (r: LabRun, i: number): number => ((last(r)?.genes[i] ?? NaN) - (r.points[0]?.genes[i] ?? NaN)) * 100;
  const changes = (g: readonly LabRun[], i: number): number[] => g.map((r) => moved(r, i)).filter((x) => !Number.isNaN(x));
  const apart = (i: number): number[] => pairs.map((p) => moved(p.mine, i) - moved(p.plain, i)).filter((x) => !Number.isNaN(x));
  const nIdx = GENES.indexOf(NEUTRAL);
  const size = (v: readonly number[]): number => (v.length ? median(v.map(Math.abs)) : 0);
  const dPlain = size(changes(plain, nIdx));
  const dMine = size(changes(mine, nIdx));
  const dApart = size(apart(nIdx));
  const start = runs[0]?.points[0]?.genes ?? [];
  const all = GENES.map((gene, i): GeneRow => {
    const row: GeneRow = { gene, label: GENE_LABELS[gene], plain: geneCell(changes(plain, i), dPlain), mine: geneCell(changes(mine, i), dMine), diff: geneCell(apart(i), dApart), edge: false };
    const c = row.plain ?? row.mine;
    row.edge = Boolean(c) && ((start[i] < EDGE && c!.change > 0) || (start[i] > 1 - EDGE && c!.change < 0));
    return row;
  });
  const weight = (r: GeneRow) => Math.max(...[r.plain, r.mine, r.diff].map((c) => (c?.clear ? Math.abs(c.change) : 0)));
  const clear = all.filter((r) => r.gene !== NEUTRAL && weight(r) > 0).sort((a, b) => weight(b) - weight(a));
  const neutral = all.find((r) => r.gene === NEUTRAL && (r.plain || r.mine));
  return [...clear, ...(neutral ? [neutral] : [])];
}

const signed = (x: number): string => {
  const v = Math.round(x);
  return `${v > 0 ? '+' : v < 0 ? '\u2212' : ''}${Math.abs(v)}`;
};
/** "+6 in all 10" when it is clear, otherwise the whole range over the worlds, "−4 to +5". */
export function geneText(r: GeneRow, group: LabGroup): string {
  const c = r[group];
  if (!c) return '';
  if (c.clear && r.gene !== NEUTRAL) return `${signed(c.change)} in ${worlds(c.same, c.of)}`;
  return Math.round(c.lo) === Math.round(c.hi) ? signed(c.lo) : `${signed(c.lo)} to ${signed(c.hi)}`;
}

/**
 * How to read the table. When even the neutral gene moved the same way everywhere, a whole people gained or lost
 * ground and all its traits with it: then the other genes say nothing about selection on single traits. Nor do they
 * where the user's changes brought in creatures (`added`), which come with genes of their own.
 */
export function geneReading(rows: readonly GeneRow[], added = false): string {
  const n = rows.find((r) => r.gene === NEUTRAL);
  const plain = Boolean(n?.plain?.clear);
  const mine = Boolean(n?.mine?.clear);
  const name = `the ${GENE_LABELS[NEUTRAL].toLowerCase()} gene`;
  if (plain || mine) return `Even ${name} moved the same way nearly everywhere${plain ? '' : ' with your changes'}, although nothing selects for it. So a whole group gained or lost ground, and all its traits with it; single traits were not picked out.`;
  return `What moves the same way in nearly every ${added ? 'untouched ' : ''}world is natural selection at work. Nothing selects for ${name}, so its range shows what chance alone can do.${added ? ' With your changes, the creatures you added count as well: they came with genes of their own.' : ''}`;
}

/** True when the user's changes brought more creatures into the worlds than the experiment does by itself. */
export const addsCreatures = (runs: readonly LabRun[]): boolean => pairsOf(runs).some((p) => (last(p.mine)?.added ?? 0) > (last(p.plain)?.added ?? 0));

/** Which genes the table leaves out, why, and where their numbers are: "" when it shows them all. */
export function geneRest(rows: readonly GeneRow[]): string {
  const rest = GENES.filter((g) => !rows.some((r) => r.gene === g)).map((g) => GENE_LABELS[g].toLowerCase());
  if (!rest.length) return '';
  const [they, their] = rest.length === 1 ? ['it', 'Its'] : ['they', 'Their'];
  return `The table leaves out ${listText(rest)}: ${they} did not move the same way in nearly every world, or no further than the color marker does by chance. ${their} averages are under "Numbers (CSV)".`;
}

/** What the changes did to the average creature, when that is clear: "" otherwise. */
export function steered(rows: readonly GeneRow[]): string {
  const r = rows.filter((x) => x.gene !== NEUTRAL && x.diff?.clear).sort((a, b) => Math.abs(b.diff!.change) - Math.abs(a.diff!.change))[0];
  if (!r?.diff) return '';
  const n = Math.round(Math.abs(r.diff.change));
  return `With your changes the average ${r.label.toLowerCase()} ended ${fmtInt(n)} ${r.diff.change < 0 ? 'lower' : 'higher'} (of 100) than without, in ${worlds(r.diff.same, r.diff.of)} worlds.`;
}

/** What happened to the average gene of the world on screen from its start to the moment of the test ('' before that). */
export function geneHere(points: readonly LabPoint[], until: number, gene: GeneName): string {
  const i = GENES.indexOf(gene);
  const now = points.find((p) => p.tick === until);
  return now?.genes.length && points[0].genes.length ? signed((now.genes[i] - points[0].genes[i]) * 100) : '';
}

/**
 * The user's changes in one line: "day 2.4: meteor; day 3: Plant regrowth 0.3". One stroke of a brush is one change,
 * and the same thing done several times at one moment is told once.
 */
export function changesText(replay: readonly InterventionRecord[], dayOf: (tick: number) => number): string {
  const out: { tick: number; what: string; n: number }[] = [];
  let before = '';
  for (const r of replay) {
    const iv = r.intervention;
    const key = 'stroke' in iv && iv.stroke ? `${iv.kind}:${iv.stroke}` : '';
    if (key && key === before) continue;
    before = key;
    const what =
      iv.kind === 'setConfig'
        ? Object.entries(iv.patch)
            .map(([k, v]) => `${PARAM_SPECS.find((p) => p.key === k)?.label ?? k} ${String(v)}`)
            .join(', ')
        : iv.kind === 'disaster'
          ? `${iv.disaster}${iv.radius > 0 ? '' : ' (whole map)'}`
          : ({ spawn: 'added creatures (', remove: 'removed creatures', killAgent: 'killed a creature', boostAgent: 'fed and healed a creature', addFood: 'added food', removeFood: 'removed food', fertilize: 'changed the soil', paintTerrain: iv.kind === 'paintTerrain' ? landDone(iv.terrain) : '' })[iv.kind];
    const last = out[out.length - 1];
    const n = iv.kind === 'spawn' ? iv.count : 1;
    if (last && last.tick === r.tick && last.what === what) last.n += n;
    else out.push({ tick: r.tick, what, n });
  }
  // (rounded down: late on day 1 is not day 2)
  return out.map(({ tick, what, n }) => `day ${Math.floor(dayOf(tick) * 10 + 1e-6) / 10}: ${what.endsWith('(') ? `${what.slice(0, -2)} (${fmtInt(n)})` : n > 1 ? `${what} (${fmtInt(n)} times)` : what}`).join('; ');
}

/**
 * One row per world, group and day (and one for the last moment): ready for a pivot table, R or Python. A world
 * where everybody died keeps its rows: population 0, no gene averages.
 */
export function labCsv(runs: readonly LabRun[], experiment: string, changes: string, dayOf: (tick: number) => number, dayTicks: number): string {
  const causes = [...new Set(runs.flatMap((r) => Object.keys(last(r)?.byCause ?? {})))].sort() as DeathCause[];
  const header = ['experiment', 'seed', 'group', 'change', 'tick', 'day', 'population', 'births_total', 'added_total', 'deaths_total', ...causes.map((c) => `deaths_${c}_total`), 'tribes', 'infected', ...GENES.map((g) => `gene_${g}_mean_0to1`)];
  const rows: unknown[][] = [];
  for (const r of [...runs].sort((a, b) => a.seed - b.seed || (a.group < b.group ? 1 : -1)))
    for (const p of r.points)
      if (p.tick % dayTicks === 0 || p === last(r)) rows.push([experiment, r.seed, r.group === 'mine' ? 'with changes' : 'untouched', r.group === 'mine' ? changes : '', p.tick, dayOf(p.tick), p.population, p.births, p.added, p.deaths, ...causes.map((c) => p.byCause[c] ?? 0), p.tribes, p.infected, ...GENES.map((_, i) => p.genes[i] ?? '')]);
  return toCsv(header, rows);
}
