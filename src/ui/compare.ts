// OWNER: UI shell ("without you"). Compares two copies of one world that parted at some tick: the one on screen,
// and its twin where the user did nothing from then on. Numbers and wording only: no DOM and no worker, so it is
// tested in Node. Both sides are read from the statistics samples (every 30 ticks) up to the same tick.
import { GENES } from '../sim/types';
import type { DeathCause, StatsSample, TribeId } from '../sim/types';
import { GENE_LABELS } from './analytics';
import { fmtInt, plural } from './dom';

export interface Side {
  population: number;
  /** Since the two worlds parted. */
  births: number;
  deaths: number;
  byCause: Partial<Record<DeathCause, number>>;
  tribes: number;
  infected: number;
  /** Living members by tribe. */
  members: Map<TribeId, number>;
  genes: number[];
}

export interface Comparison {
  /** The tick both sides are compared at (the newest one both have reached). */
  tick: number;
  with: Side;
  without: Side;
  /** Population over time on both sides, from the parting on (same ticks). */
  ticks: number[];
  popWith: number[];
  popWithout: number[];
}

function side(samples: readonly StatsSample[], from: number, to: number): Side | null {
  let last: StatsSample | null = null;
  let births = 0;
  let deaths = 0;
  const byCause: Partial<Record<DeathCause, number>> = {};
  for (const s of samples) {
    if (s.tick > to) break;
    last = s;
    if (s.tick <= from) continue;
    births += s.births;
    deaths += s.deaths;
    for (const k in s.deathsByCause) {
      const c = k as DeathCause;
      if (s.deathsByCause[c]) byCause[c] = (byCause[c] ?? 0) + s.deathsByCause[c];
    }
  }
  if (!last) return null;
  return { population: last.population, births, deaths, byCause, tribes: last.tribeCount, infected: last.infected, members: new Map(last.tribePops), genes: last.geneMeans };
}

/**
 * Compare the world on screen with its twin, `from` being the tick they parted at. Null until both have a
 * sample after it. Births and deaths of the sample interval in which they parted count on both sides alike.
 */
export function compareRuns(mine: readonly StatsSample[], twin: readonly StatsSample[], from: number): Comparison | null {
  const a = mine[mine.length - 1];
  const b = twin[twin.length - 1];
  if (!a || !b) return null;
  // the newest tick that both sides sampled (long runs thin out old samples, never the newest ones)
  const seen = new Set<number>();
  for (const s of twin) if (s.tick > from) seen.add(s.tick);
  let tick = -1;
  for (let i = mine.length - 1; i >= 0 && mine[i].tick > from; i--)
    if (seen.has(mine[i].tick)) {
      tick = mine[i].tick;
      break;
    }
  if (tick < 0) return null;
  const w = side(mine, from, tick);
  const wo = side(twin, from, tick);
  if (!w || !wo) return null;
  const ticks: number[] = [];
  const popWith: number[] = [];
  const popWithout: number[] = [];
  const byTick = new Map(twin.map((s) => [s.tick, s.population]));
  for (const s of mine) {
    const other = byTick.get(s.tick);
    // start one sample before the parting, where both are still the same world
    if (other === undefined || s.tick > tick || s.tick <= from - 60) continue;
    ticks.push(s.tick);
    popWith.push(s.population);
    popWithout.push(other);
  }
  return { tick, with: w, without: wo, ticks, popWith, popWithout };
}

export interface CompareRow {
  label: string;
  with: number;
  without: number;
}

/** Tribe rows shown at most. */
const TRIBE_ROWS = 4;

/** The rows of the comparison table; tribes only where the two worlds differ, biggest difference first. */
export function compareRows(c: Comparison, tribeName: (id: TribeId) => string): CompareRow[] {
  const rows: CompareRow[] = [
    { label: 'Creatures', with: c.with.population, without: c.without.population },
    { label: 'Born since then', with: c.with.births, without: c.without.births },
    { label: 'Died since then', with: c.with.deaths, without: c.without.deaths },
    { label: 'Tribes', with: c.with.tribes, without: c.without.tribes },
  ];
  if (c.with.infected || c.without.infected) rows.push({ label: 'Infected', with: c.with.infected, without: c.without.infected });
  const ids = new Set([...c.with.members.keys(), ...c.without.members.keys()]);
  const tribes = [...ids]
    .map((id) => ({ label: tribeName(id), with: c.with.members.get(id) ?? 0, without: c.without.members.get(id) ?? 0 }))
    .filter((r) => r.with !== r.without)
    .sort((a, b) => Math.abs(b.with - b.without) - Math.abs(a.with - a.without));
  rows.push(...tribes.slice(0, TRIBE_ROWS));
  return rows;
}

/** One sentence that says what the user's action has changed so far, for `what` such as "your meteor". */
export function verdict(c: Comparison, what: string): string {
  const d = c.with.population - c.without.population;
  const run = !what; // the other world is the user's own run, before it was branched
  if (!c.with.population && c.without.population) return run ? `Nobody is left here. In your run as it was, ${plural(c.without.population, 'creature')} ${c.without.population === 1 ? 'is' : 'are'} alive at this moment.` : `Nobody is left here. Without ${what}, ${plural(c.without.population, 'creature')} would be alive.`;
  if (c.with.population && !c.without.population) return `${run ? 'In your run as it was, nobody is left at this moment' : `Without ${what}, nobody would be left`}. Here ${plural(c.with.population, 'creature')} ${c.with.population === 1 ? 'is' : 'are'} alive.`;
  // a handful of creatures either way is chance, not an effect
  const small = Math.max(3, Math.round(0.03 * Math.max(c.with.population, c.without.population)));
  const other = run ? 'in your run as it was' : `would without ${what}`;
  if (Math.abs(d) <= small) return `About as many creatures live here as ${other}.`;
  return `${fmtInt(Math.abs(d))} ${d < 0 ? 'fewer' : 'more'} creatures live here than ${other}.`;
}

/** Genes whose average differs by at least this much (of the 0 to 100 scale) are worth a word. */
const GENE_GAP = 4;
/** With fewer creatures than this on either side an average tells about single creatures, not about a population. */
const GENE_MIN_POP = 10;

/** "Average genes differ: speed 41 instead of 48", or '' while they are about the same or hardly anybody is left. */
export function geneVerdict(c: Comparison): string {
  if (c.with.population < GENE_MIN_POP || c.without.population < GENE_MIN_POP) return '';
  // hue is only the color a creature is born with
  const gaps = GENES.map((g, i) => ({ gene: g, label: GENE_LABELS[g], a: Math.round((c.with.genes[i] ?? 0) * 100), b: Math.round((c.without.genes[i] ?? 0) * 100) }))
    .filter((g) => g.gene !== 'hue' && Math.abs(g.a - g.b) >= GENE_GAP)
    .sort((x, y) => Math.abs(y.a - y.b) - Math.abs(x.a - x.b))
    .slice(0, 2);
  if (!gaps.length) return '';
  const parts = gaps.map((g) => `${g.label.toLowerCase()} ${g.a} instead of ${g.b}`);
  return `Average genes differ: ${parts.join(', ')} (from 0 to 100).`;
}
