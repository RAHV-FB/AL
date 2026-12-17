/**
 * Chronicle: the event-log entries that keep a run readable from its first minute (OWNER: Analytics).
 *
 * Called by stats.updateStats with every new sample. It logs, rate-limited:
 *   - firsts: the first child born, the first grandchildren (generation 2), the first death from
 *     starvation, from a fight and from disease;
 *   - population milestones: doubled / quadrupled / … since the start (each once), and halved from a
 *     high (at most once per CHRONICLE.halveGapDays, and not right after a crash entry);
 *   - one short summary per in-game day: births, deaths (main cause) and the population change, plus
 *     one after the first quarter of the first day, so a new run's log shows its early growth.
 *
 * Simulation code: deterministic, reads only the state, never touches sim.rng. Its bookkeeping
 * (state.stats.chronicle) is saved with the statistics, so a loaded run logs exactly what an unsaved
 * one would; a save without it (older format) starts the chronicle with everything already announced.
 */
import type { Simulation } from './simulation';
import { DEATH_CAUSES, NONE, type Agent, type ChronicleState, type DeathCause, type StatsSample } from './types';

export const CHRONICLE = {
  /** Milestone entries per sample at most (the daily summary is extra); the rest wait for the next sample. */
  perSample: 2,
  /** A halving is only announced from a high of at least this many agents. */
  halveMinPop: 20,
  /** Least time between two halving entries (days). */
  halveGapDays: 2,
};

const F_BIRTH = 1;
const F_STARVE = 2;
const F_COMBAT = 4;
const F_DISEASE = 8;
const F_GEN2 = 16;
const F_EARLY = 32;
const F_ALL = F_BIRTH | F_STARVE | F_COMBAT | F_DISEASE | F_GEN2 | F_EARLY;

/** Plain names of death causes for the daily summary. */
const CAUSE_TEXT: Record<string, string> = {
  starvation: 'hunger',
  old_age: 'old age',
  combat: 'fights',
  disease: 'disease',
  disaster: 'disasters',
  removed: 'removal by you',
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function dayLen(sim: Simulation): number {
  return Math.max(1, Math.floor(sim.config.dayLength) || 600);
}

/** A fresh chronicle: at the first sample everything is still to come; later (an older save) nothing is. */
function createChronicle(sim: Simulation, cur: StatsSample, fresh: boolean): ChronicleState {
  const st = sim.state.stats;
  // a new run starts from its founders: the first sample's own births and deaths are counted as the first day's
  const founders = Math.max(0, cur.population - cur.births + cur.deaths);
  const startPop = fresh ? founders : st.samples.length === 0 ? cur.population : st.samples[0].population;
  let doubled = 0;
  if (!fresh && startPop >= 2) while (startPop * 2 ** (doubled + 1) <= st.totals.peakPopulation) doubled++;
  return {
    startPop,
    doubled,
    firsts: fresh ? 0 : F_ALL,
    day: Math.floor(sim.state.tick / dayLen(sim)),
    dayStartPop: fresh ? founders : cur.population,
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

/** Name of the most recent agent that died of `cause` (from the lineage records), or ''. */
function lastDeadOf(sim: Simulation, cause: DeathCause): string {
  const lin = sim.state.lineage;
  let best = -1;
  let name = '';
  for (let i = lin.length - 1; i >= 0; i--) {
    const r = lin[i];
    if (r.deathCause === cause && r.deathTick > best) {
      best = r.deathTick;
      name = r.name;
    }
  }
  return name;
}

/** True when a population crash was logged within the last `ticks` ticks (a halving would repeat it). */
function recentCrash(sim: Simulation, ticks: number): boolean {
  const evs = sim.state.events;
  const since = sim.state.tick - ticks;
  for (let i = evs.length - 1; i >= 0 && evs[i].tick >= since; i--) {
    if (evs[i].category === 'population' && evs[i].message.startsWith('Population crashed')) return true;
  }
  return false;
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
    budget--;
    sim.log('population', 'info', text(lastDeadOf(sim, cause)));
  }

  // doubling since the start (each step once; a new all-time high by definition)
  if (c.startPop >= 2 && budget > 0 && pop >= c.startPop * 2 ** (c.doubled + 1)) {
    let k = c.doubled + 1;
    while (pop >= c.startPop * 2 ** (k + 1)) k++;
    c.doubled = k;
    budget--;
    sim.log('population', 'good', `Population has ${grownText(k)} since the start: from ${c.startPop} to ${pop} creatures.`);
  }

  // halving from a high (slow declines; fast ones are reported as crashes by stats)
  if (pop > c.halfRef) c.halfRef = pop;
  if (pop > 0 && c.halfRef >= CHRONICLE.halveMinPop && pop * 2 <= c.halfRef && tick - c.lastHalfTick >= CHRONICLE.halveGapDays * dl) {
    if (budget > 0 && !recentCrash(sim, dl)) {
      budget--;
      sim.log('population', 'bad', `Population has halved: down from ${c.halfRef} to ${pop} creatures.`);
    }
    c.halfRef = pop;
    c.lastHalfTick = tick;
  }

  // one summary per day (and an early one in the first day)
  const summary = (head: string): string => {
    let top = '';
    let topN = 0;
    for (const k of DEATH_CAUSES) {
      const n = isNum(c.dayCauses[k]) ? c.dayCauses[k] : 0;
      if (n > topN) {
        top = k;
        topN = n;
      }
    }
    const why = top && c.dayDeaths > 0 ? `, mostly from ${CAUSE_TEXT[top] ?? top}` : '';
    const diff = pop - c.dayStartPop;
    const change = diff === 0 ? `steady at ${pop}` : `from ${c.dayStartPop} to ${pop} (${diff > 0 ? '+' : ''}${diff})`;
    return `${head}: ${c.dayBirths} born, ${c.dayDeaths} died${why}. Population ${change}.`;
  };
  const day = Math.floor(tick / dl);
  if (!(c.firsts & F_EARLY) && day === 0 && tick >= dl / 4) {
    c.firsts |= F_EARLY;
    if (c.dayBirths > 0 || c.dayDeaths > 0) sim.log('population', 'info', summary('The first hours'));
  }
  if (day > c.day) {
    c.firsts |= F_EARLY;
    if (c.dayBirths > 0 || c.dayDeaths > 0) sim.log('population', 'info', summary('The past day'));
    c.day = day;
    c.dayStartPop = pop;
    c.dayBirths = 0;
    c.dayDeaths = 0;
    c.dayCauses = {};
  }
}
