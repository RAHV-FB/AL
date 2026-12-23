/**
 * Chronicle: the event-log entries that keep a run readable from its first minute (OWNER: Analytics).
 *
 * Called by stats.updateStats with every new sample. It logs, rate-limited:
 *   - firsts: the first child born, the first grandchildren (generation 2), the first death from
 *     starvation, from a fight and from disease;
 *   - population milestones: sizes reached for the first time, doubled / quadrupled / … since the start
 *     (each once; one entry when both come together), and a fall to half of a high or less (not within
 *     CHRONICLE.dropGapDays of a crash entry, and plain halvings at least CHRONICLE.halveGapDays apart);
 *   - evolution: the average of a gene has moved another CHRONICLE.geneStep away from the start, by more
 *     than chance explains (change.ts, the same rules and words as the headline of the Overview);
 *   - one short summary per in-game day: births, creatures added, deaths by cause and the population
 *     change, which always add up; one after the first quarter of the first day, so a new run's log shows
 *     its early growth; and after two weeks one per CHRONICLE.summaryDays, unless much changes in a day.
 *
 * Simulation code: deterministic, reads only the state, never touches sim.rng. Its bookkeeping
 * (state.stats.chronicle) is saved with the statistics, so a loaded run logs exactly what an unsaved
 * one would; a save without it (older format) starts the chronicle with everything already announced.
 */
import type { Simulation } from './simulation';
import { baselineIndex, changeContext, changeParts, geneChanges, mixReason, sinceText, type GeneChange } from './change';
import { DEATH_CAUSES, GENE_COUNT, NONE, type Agent, type ChronicleState, type DeathCause, type LineageRecord, type StatsSample } from './types';
import { deathsText } from './words';

export const CHRONICLE = {
  /** Milestone entries per sample at most (the daily summary is extra); the rest wait for the next sample. */
  perSample: 2,
  /** A halving is only announced from a high of at least this many agents. */
  halveMinPop: 20,
  /** Least time between a halving entry and the entry about the fall before it (days). */
  halveGapDays: 2,
  /** ... and between any other two entries about a fall of the population (days). */
  dropGapDays: 1,
  /** Population sizes announced the first time they are reached. */
  sizes: [100, 250, 500, 750, 1000, 1500, 2000],
  /** The average of a gene is announced once per step of this size away from the start (genes run from 0 to 1). */
  geneStep: 0.08,
  /** Traits named in one evolution entry at most (the rest follow the next day). */
  genesPerEntry: 3,
  /** Every one of the first days gets its summary; later one covers this many days, unless much changes. */
  dailyDays: 14,
  summaryDays: 5,
  /** Much changes when the population moves by more than this share since the last summary. */
  bigChange: 0.1,
};

const F_BIRTH = 1;
const F_STARVE = 2;
const F_COMBAT = 4;
const F_DISEASE = 8;
const F_GEN2 = 16;
const F_EARLY = 32;
const F_ALL = F_BIRTH | F_STARVE | F_COMBAT | F_DISEASE | F_GEN2 | F_EARLY;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function dayLen(sim: Simulation): number {
  return Math.max(1, Math.floor(sim.config.dayLength) || 600);
}

/** A fresh chronicle: at the first sample everything is still to come; later (an older save) nothing is. */
function createChronicle(sim: Simulation, cur: StatsSample, fresh: boolean): ChronicleState {
  const st = sim.state.stats;
  // the population before this sample's own births, additions and deaths, which are counted as the first day's
  const before = Math.max(0, cur.population - cur.births - (cur.added ?? 0) + cur.deaths);
  const startPop = fresh ? before : st.samples.length === 0 ? cur.population : st.samples[0].population;
  let doubled = 0;
  if (!fresh && startPop >= 2) while (startPop * 2 ** (doubled + 1) <= st.totals.peakPopulation) doubled++;
  return {
    startPop,
    doubled,
    firsts: fresh ? 0 : F_ALL,
    day: Math.floor(sim.state.tick / dayLen(sim)),
    dayStartPop: before,
    dayBirths: 0,
    dayDeaths: 0,
    dayCauses: {},
    halfRef: cur.population,
    lastHalfTick: -1e9,
  };
}

/** The saved chronicle when it is sound, else a new one (corrupt or missing data never throws). */
function chronicleOf(sim: Simulation, cur: StatsSample): ChronicleState {
  const st = sim.state.stats;
  const c = st.chronicle;
  const ok =
    c &&
    typeof c === 'object' &&
    isNum(c.startPop) &&
    isNum(c.doubled) &&
    isNum(c.firsts) &&
    isNum(c.day) &&
    isNum(c.dayStartPop) &&
    isNum(c.dayBirths) &&
    isNum(c.dayDeaths) &&
    isNum(c.halfRef) &&
    isNum(c.lastHalfTick) &&
    c.dayCauses !== null &&
    typeof c.dayCauses === 'object';
  if (ok) return c;
  // a new run (first sample); a save without the chronicle or its history continues with nothing to repeat
  const fresh = st.samples.length === 0 && sim.state.tick < dayLen(sim);
  st.chronicle = createChronicle(sim, cur, fresh);
  return st.chronicle;
}

/** The earliest-born living child (founders have no parents), or undefined. */
function firstChild(sim: Simulation): Agent | undefined {
  let best: Agent | undefined;
  for (const a of sim.state.agents) {
    if (!a.alive || a.parents[0] === NONE) continue;
    if (!best || a.birthTick < best.birthTick || (a.birthTick === best.birthTick && a.id < best.id)) best = a;
  }
  return best;
}

/** Name of the creature that died of `cause` first (from the lineage records), or ''. */
function firstDeadOf(sim: Simulation, cause: DeathCause): string {
  let first: LineageRecord | undefined;
  for (const r of sim.state.lineage) if (r.deathCause === cause && (!first || r.deathTick < first.deathTick)) first = r;
  return first?.name ?? '';
}

/** Everybody who died in the very last tick that anybody died in (from the lineage records). */
export function lastDeaths(sim: Simulation): LineageRecord[] {
  let out: LineageRecord[] = [];
  let tick = 0;
  for (const r of sim.state.lineage) {
    if (r.deathTick < tick || r.deathTick < 0) continue;
    if (r.deathTick > tick) out = [];
    tick = r.deathTick;
    out.push(r);
  }
  return out;
}

/** True when the log already told of this death since the last sample ("First blood: ..."). */
function alreadyTold(sim: Simulation, name: string): boolean {
  const evs = sim.state.events;
  const samples = sim.state.stats.samples;
  const since = samples.length ? samples[samples.length - 1].tick : -1;
  for (let i = evs.length - 1; i >= 0 && evs[i].tick > since; i--) {
    if ((evs[i].category === 'conflict' || evs[i].message.startsWith('Extinction:')) && name !== '' && evs[i].message.includes(name)) return true;
  }
  return false;
}

/** A fall in percent; never "100%" while somebody is alive. */
export function fallText(from: number, to: number): string {
  const pct = (1 - to / from) * 100;
  return to > 0 && pct > 99 ? 'over 99%' : `${Math.round(pct)}%`;
}

/** True when a fall of the population was logged within the last day (another entry would repeat it). */
export function recentDrop(sim: Simulation): boolean {
  const c = sim.state.stats.chronicle;
  return !!c && isNum(c.lastHalfTick) && sim.state.tick - c.lastHalfTick < CHRONICLE.dropGapDays * dayLen(sim);
}

/** Remember that a fall to `pop` creatures was logged: the next one counts from here. */
export function noteDrop(sim: Simulation, pop: number): void {
  const c = sim.state.stats.chronicle;
  if (!c) return;
  c.halfRef = pop;
  c.lastHalfTick = sim.state.tick;
}

function grownText(k: number): string {
  return k === 1 ? 'doubled' : k === 2 ? 'quadrupled' : `grown ${2 ** k}-fold`;
}

/** Log the chronicle entries due at this sample (cur is the sample just taken, not yet stored). */
export function updateChronicle(sim: Simulation, cur: StatsSample): void {
  const c = chronicleOf(sim, cur);
  const tick = sim.state.tick;
  const dl = dayLen(sim);
  const pop = cur.population;
  const totals = sim.state.stats.totals;
  let budget = CHRONICLE.perSample;

  // today's flows
  c.dayBirths += cur.births;
  c.dayDeaths += cur.deaths;
  for (const k of DEATH_CAUSES) {
    const n = cur.deathsByCause[k] ?? 0;
    if (n > 0) c.dayCauses[k] = (isNum(c.dayCauses[k]) ? c.dayCauses[k] : 0) + n;
  }

  // firsts
  if (!(c.firsts & F_BIRTH) && cur.births > 0 && budget > 0) {
    c.firsts |= F_BIRTH;
    budget--;
    const child = firstChild(sim);
    if (child) {
      const pa = sim.lineageById.get(child.parents[0])?.name;
      const pb = sim.lineageById.get(child.parents[1])?.name;
      const of = pa && pb ? ` to ${pa} and ${pb}` : '';
      sim.log('population', 'good', `First birth: ${child.name} is born${of}, the first child in this world.`, {
        x: child.x,
        y: child.y,
        agentId: child.id,
        ...(child.tribeId !== NONE ? { tribeId: child.tribeId } : {}),
      });
    } else sim.log('population', 'good', 'First birth: the first child is born in this world.');
  }
  if (!(c.firsts & F_GEN2) && cur.maxGeneration >= 2 && budget > 0) {
    c.firsts |= F_GEN2;
    budget--;
    sim.log('evolution', 'good', "Generation 2: the founders' first grandchildren are born. Their genes have now been mixed twice.");
  }
  const firstDeaths: [number, DeathCause, (name: string) => string][] = [
    [F_STARVE, 'starvation', (n) => `First death from hunger: ${n || 'a creature'} starved. Food is short somewhere.`],
    [F_COMBAT, 'combat', (n) => `First death in a fight: ${n || 'a creature'} was killed.`],
    [F_DISEASE, 'disease', (n) => `First death from disease: ${n || 'a creature'} died of an infection.`],
  ];
  for (const [flag, cause, text] of firstDeaths) {
    if (c.firsts & flag || budget <= 0 || !((cur.deathsByCause[cause] ?? 0) > 0)) continue;
    c.firsts |= flag;
    const name = firstDeadOf(sim, cause);
    if (alreadyTold(sim, name)) continue;
    budget--;
    sim.log('population', 'info', text(name));
  }

  // a size reached for the first time, doubling since the start: each once, and one entry when both come together
  const sizeOf = (n: number) => CHRONICLE.sizes.reduce((best, m) => (n >= m ? m : best), 0);
  if (!isNum(c.sizeSaid)) c.sizeSaid = sizeOf(sim.state.stats.samples.length === 0 ? c.startPop : totals.peakPopulation);
  const size = sizeOf(totals.peakPopulation);
  const doubled = c.startPop >= 2 && pop >= c.startPop * 2 ** (c.doubled + 1);
  if (budget > 0 && (size > c.sizeSaid || doubled)) {
    budget--;
    if (doubled) while (pop >= c.startPop * 2 ** (c.doubled + 1)) c.doubled++;
    const added = Math.round(pop - c.startPop - totals.births + totals.deaths);
    const how = added > 0 ? ` (${added} of them added, not born here)` : '';
    const grown = `has ${grownText(c.doubled)} since the start`;
    if (size > c.sizeSaid) sim.log('population', 'good', `Population reached ${size} for the first time${doubled ? `: it ${grown}, from ${c.startPop} to ${pop} creatures` : ''}${doubled ? how : ''}.`);
    else sim.log('population', 'good', `Population ${grown}: from ${c.startPop} to ${pop} creatures${how}.`);
    c.sizeSaid = Math.max(c.sizeSaid, size);
  }

  // a fall to half of a high or less (slow declines; fast ones are reported as crashes by stats)
  if (pop > c.halfRef || pop === 0) c.halfRef = pop;
  if (budget > 0 && c.halfRef >= CHRONICLE.halveMinPop && pop * 2 <= c.halfRef && !recentDrop(sim)) {
    const half = pop / c.halfRef >= 0.45;
    if (!half || tick - c.lastHalfTick >= CHRONICLE.halveGapDays * dl) {
      budget--;
      const fell = half ? 'has halved' : `has fallen by ${fallText(c.halfRef, pop)}`;
      sim.log('population', 'bad', `Population ${fell}: from ${c.halfRef} to ${pop} creatures.`);
      noteDrop(sim, pop);
    }
  }

  // one summary per day (and an early one in the first day)
  const summary = (head: string): void => {
    const diff = pop - c.dayStartPop;
    const added = Math.max(0, diff - c.dayBirths + c.dayDeaths);
    if (!c.dayBirths && !c.dayDeaths && !added) return;
    const change = diff === 0 ? `steady at ${pop}` : `from ${c.dayStartPop} to ${pop} (${diff > 0 ? '+' : ''}${diff})`;
    sim.log('population', 'info', `${head}: ${c.dayBirths} born, ${added ? `${added} added, ` : ''}${deathsText(c.dayCauses)}. Population ${change}.`);
  };
  const day = Math.floor(tick / dl);
  if (!(c.firsts & F_EARLY) && day === 0 && tick >= dl / 4) {
    c.firsts |= F_EARLY;
    summary('The first hours');
  }
  if (day > c.day && startsDay(sim, tick)) {
    c.firsts |= F_EARLY;
    const days = day - c.day;
    const much = Math.abs(pop - c.dayStartPop) > CHRONICLE.bigChange * c.dayStartPop;
    if (day <= CHRONICLE.dailyDays || days >= CHRONICLE.summaryDays || much) {
      summary(days === 1 ? 'The past day' : `The past ${days} days`);
      c.day = day;
      c.dayStartPop = pop;
      c.dayBirths = 0;
      c.dayDeaths = 0;
      c.dayCauses = {};
    }
  }
}

/** True for the first sample of a day (`tick` is the sample being taken, not yet stored). */
function startsDay(sim: Simulation, tick: number): boolean {
  const samples = sim.state.stats.samples;
  const dl = dayLen(sim);
  return samples.length > 0 && Math.floor(samples[samples.length - 1].tick / dl) < Math.floor(tick / dl);
}

/**
 * Once a day: say which traits have moved another step away from the start of the comparison, when chance does not
 * explain it. `cur` is the sample just taken, not yet stored.
 */
export function logEvolution(sim: Simulation, cur: StatsSample): void {
  const c = sim.state.stats.chronicle;
  if (!c || !startsDay(sim, cur.tick)) return;
  const samples = [...sim.state.stats.samples, cur];
  const from = baselineIndex(samples);
  const first = samples[from];
  // steps count from this start; after another large addition of creatures they begin anew
  const before = from > 0 ? samples[from - 1].tick : -1;
  if (!isNum(c.geneSince) || c.geneSince <= before || c.geneSince > first.tick || !Array.isArray(c.geneSteps) || c.geneSteps.length !== GENE_COUNT) {
    c.geneSince = first.tick;
    c.geneSteps = new Array<number>(GENE_COUNT).fill(0);
  }
  const news: GeneChange[] = [];
  const context = changeContext(sim, samples, from, cur);
  for (const g of geneChanges(first, cur, context)) {
    const step = Math.sign(g.delta) * Math.floor(Math.abs(g.delta) / CHRONICLE.geneStep + 1e-9);
    const said = c.geneSteps[g.index];
    if (step === 0 || (step * said > 0 && Math.abs(step) <= Math.abs(said)) || news.length >= CHRONICLE.genesPerEntry) continue;
    c.geneSteps[g.index] = step;
    news.push(g);
  }
  // one entry for what happened inside the tribes, and one per reason for what only a changed mix of tribes explains
  const entries = new Map<string, GeneChange[]>();
  for (const g of news) {
    const why = mixReason(sim, context.mix(g.index)) ?? '';
    entries.set(why, [...(entries.get(why) ?? []), g]);
  }
  for (const [why, list] of entries) {
    const what = changeParts(list, true).map((p) => p.text).join('');
    const where = list[0].source === 'tribes' ? ', mostly inside the tribes' : '';
    sim.log('evolution', 'info', `Evolution since ${sinceText(sim, samples, from)}${where}: creatures ${what}${why && `, mostly because ${why}`}.`);
  }
}
