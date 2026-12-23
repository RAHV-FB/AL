// OWNER: UI shell ("without you"). Compares two copies of one world that parted at some tick: the one on screen,
// and its twin where the user did nothing from then on. Numbers and wording only: no DOM and no worker, so it is
// tested in Node. Both sides are read from the statistics samples (every 30 ticks) up to the same tick.
import { PARAM_SPECS } from '../sim/config';
import { listText } from '../sim/logtext';
import { GENES } from '../sim/types';
import type { DeathCause, DisasterKind, InterventionRecord, StatsSample, Tribe, TribeId } from '../sim/types';
import { GENE_LABELS } from './analytics';
import { fmtInt, plural } from './dom';
import { changesMade } from './link';

export interface Side {
  population: number;
  /** Since the two worlds parted. */
  births: number;
  deaths: number;
  /** Joined without being born there. */
  added: number;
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
  let added = 0;
  const byCause: Partial<Record<DeathCause, number>> = {};
  for (const s of samples) {
    if (s.tick > to) break;
    last = s;
    if (s.tick < from) continue; // (the sample of the tick they parted at was taken after it: it holds what the action did at once)
    births += s.births;
    deaths += s.deaths;
    added += s.added ?? 0;
    for (const k in s.deathsByCause) {
      const c = k as DeathCause;
      if (s.deathsByCause[c]) byCause[c] = (byCause[c] ?? 0) + s.deathsByCause[c];
    }
  }
  if (!last) return null;
  return { population: last.population, births, deaths, added, byCause, tribes: last.tribeCount, infected: last.infected, members: new Map(last.tribePops), genes: last.geneMeans };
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
  /** null: a tribe that does not exist in that world. */
  with: number | null;
  without: number | null;
}

/** What tells one tribe from another. */
export type TribeWho = Pick<Tribe, 'id' | 'name' | 'foundedTick' | 'founderId'>;

/** Tribe rows shown at most. */
const TRIBE_ROWS = 4;

/**
 * The rows of the comparison table; tribes only where the two worlds differ, biggest difference first. Both worlds
 * go on numbering their new tribes one after the other, so after the parting the same number can be two different
 * tribes: it is the same one only when the same creature founded it at the same moment.
 */
export function compareRows(c: Comparison, here: readonly TribeWho[], there: readonly TribeWho[]): CompareRow[] {
  const rows: CompareRow[] = [
    { label: 'Creatures', with: c.with.population, without: c.without.population },
    { label: 'Born since then', with: c.with.births, without: c.without.births },
    { label: 'Died since then', with: c.with.deaths, without: c.without.deaths },
    { label: 'Tribes', with: c.with.tribes, without: c.without.tribes },
  ];
  if (c.with.infected || c.without.infected) rows.push({ label: 'Infected', with: c.with.infected, without: c.without.infected });
  const ids = new Set([...c.with.members.keys(), ...c.without.members.keys()]);
  const tribes = [...ids]
    .flatMap((id): CompareRow[] => {
      const a = here.find((t) => t.id === id);
      const b = there.find((t) => t.id === id);
      const mine = c.with.members.get(id) ?? 0;
      const other = c.without.members.get(id) ?? 0;
      if (a && b && a.foundedTick === b.foundedTick && a.founderId === b.founderId) return [{ label: a.name, with: mine, without: other }];
      return [{ label: a?.name ?? 'Another tribe', with: mine, without: null }, { label: b?.name ?? 'Another tribe', with: null, without: other }];
    })
    .filter((r) => (r.with ?? 0) !== (r.without ?? 0))
    .sort((a, b) => Math.abs((b.with ?? 0) - (b.without ?? 0)) - Math.abs((a.with ?? 0) - (a.without ?? 0)));
  rows.push(...tribes.slice(0, TRIBE_ROWS));
  return rows;
}

const DISASTERS: Record<DisasterKind, [one: string, many: string]> = {
  drought: ['drought', 'droughts'],
  blight: ['blight', 'blights'],
  bloom: ['abundance', 'times of abundance'],
  plague: ['plague', 'plagues'],
  meteor: ['meteor', 'meteors'],
  coldsnap: ['cold snap', 'cold snaps'],
};

/**
 * What the user did, as "Compare with a world without it" and "Would it happen again?" both name it: "the 152
 * creatures you added", "your meteor", "the food you added and your 2 droughts". `added`: how many of the creatures
 * did join, where that is known (a full world takes no more).
 */
export function whatYouDid(log: readonly InterventionRecord[], added = Infinity): string {
  const made = changesMade(log);
  const groups = new Map<string, { n: number; text: (n: number) => string }>();
  const put = (key: string, n: number, text: (n: number) => string) => {
    const g = groups.get(key);
    if (g) g.n += n;
    else groups.set(key, { n, text });
  };
  for (const { intervention: iv } of made) {
    if (iv.kind === 'spawn') put('spawn', iv.count, (n) => {
        const came = Math.min(n, added);
        return came === 1 ? 'the creature you added' : `the ${came > 0 ? `${fmtInt(came)} ` : ''}creatures you added`;
      });
    else if (iv.kind === 'killAgent') put('kill', 1, (n) => `your killing of ${n === 1 ? 'a creature' : `${fmtInt(n)} creatures`}`); // the act: "without the creature you killed" is the world where it is gone
    else if (iv.kind === 'boostAgent') put('heal', 1, (n) => `your healing of ${n === 1 ? 'a creature' : `${fmtInt(n)} creatures`}`);
    else if (iv.kind === 'remove') put('remove', 1, () => 'your removal of creatures');
    else if (iv.kind === 'addFood') put('food', 1, () => 'the food you added');
    else if (iv.kind === 'removeFood') put('nofood', 1, () => 'your removal of food');
    else if (iv.kind === 'fertilize') put('soil', 1, () => 'the soil you changed');
    else if (iv.kind === 'paintTerrain') put('land', 1, () => 'the land you painted');
    else if (iv.kind === 'disaster') put(iv.disaster, 1, (n) => `your ${n === 1 ? DISASTERS[iv.disaster][0] : `${fmtInt(n)} ${DISASTERS[iv.disaster][1]}`}`);
    else for (const k of Object.keys(iv.patch)) put(k, 1, () => `your change of "${PARAM_SPECS.find((p) => p.key === k)?.label ?? k}"`);
  }
  if (!groups.size || groups.size > 3) return made.length ? `the ${fmtInt(made.length)} changes you made` : 'what you did';
  return listText([...groups.values()].map((g) => g.text(g.n)));
}

/** " on day 4", or " since day 4" when it took longer. */
export function whenYouDid(log: readonly InterventionRecord[], dayOf: (tick: number) => number): string {
  if (!log.length) return '';
  const day = dayOf(log[0].tick);
  return ` ${dayOf(log[log.length - 1].tick) === day ? 'on' : 'since'} day ${fmtInt(day)}`;
}

/** One sentence that says what the user's action has changed so far, for `what` such as "your meteor". */
export function verdict(c: Comparison, what: string): string {
  const d = c.with.population - c.without.population;
  const run = !what; // the other world is the user's own run, before it was branched
  if (!c.with.population && !c.without.population) return run ? 'Nobody is left at this moment, neither here nor in your world as it was.' : `Nobody is left here, and nobody would be left without ${what} either.`;
  if (!c.with.population && c.without.population) return run ? `Nobody is left here. In your world as it was, ${plural(c.without.population, 'creature')} ${c.without.population === 1 ? 'is' : 'are'} alive at this moment.` : `Nobody is left here. Without ${what}, ${plural(c.without.population, 'creature')} would be alive.`;
  if (c.with.population && !c.without.population) return `${run ? 'In your world as it was, nobody is left at this moment' : `Without ${what}, nobody would be left`}. Here ${plural(c.with.population, 'creature')} ${c.with.population === 1 ? 'is' : 'are'} alive.`;
  // a handful of creatures either way is chance, not an effect
  const small = Math.max(3, Math.round(0.03 * Math.max(c.with.population, c.without.population)));
  const other = run ? 'in your world as it was' : `would without ${what}`;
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
