/**
 * Statistics sampling (OWNER: Analytics).
 *
 * Simulation code: deterministic, no DOM, no wall clock, never touches sim.rng.
 * Every `sampleInterval` ticks a StatsSample is built from the living agents and
 * the world arrays; flow counters (births, deaths, fights, shares) are moved into
 * the sample and reset. Peak population is tracked every tick. Notable changes
 * (population milestones, crashes, extinction, gene-mean drift, generation
 * records) are written to the event log.
 *
 * History is bounded by LIMITS.statSamples: when full, neighboring rows are merged (flows summed, snapshots
 * averaged, later tick kept), the shortest spans first, so old history coarsens evenly. The newest quarter
 * stays at full resolution, and the first row (the founders, which every "since the start" compares with) is
 * never merged.
 */
import type { Simulation } from './simulation';
import { LIMITS, TERRAIN_INFO } from './constants';
import { updateChronicle } from './chronicle';
import {
  DEATH_CAUSES,
  GENE_COUNT,
  GENES,
  HIST_BINS,
  NONE,
  TERRAIN_COUNT,
  type ActionKind,
  type DeathCause,
  type Role,
  type StatsSample,
  type StatsState,
  type TerrainType,
  type TribeId,
} from './types';

export const ROLES: Role[] = ['none', 'forager', 'warrior', 'caretaker', 'explorer'];

/** Population thresholds announced the first time the all-time peak crosses them. */
export const POP_MILESTONES = [100, 250, 500, 750, 1000, 1500, 2000];
/**
 * Max-generation records announced the first time the all-time maximum reaches them. Multiples of
 * 10 are not listed: genetics.reproduce already announces every 10th generation at the birth itself
 * (naming the first child), so listing them here logged the same milestone twice.
 */
export const GENERATION_MILESTONES = [5, 25, 75];

const CRASH_WINDOW = 10; // samples
const CRASH_DROP = 0.4; // fraction lost
const CRASH_MIN_POP = 20; // ignore tiny populations
const DRIFT_LOOKBACK = 20; // samples
const DRIFT_THRESHOLD = 0.15; // absolute change of a gene mean (0..1 units)
const DRIFT_MIN_POP = 8;
const SMALL_POP = 40; // below this, drift is attributed to chance rather than selection

/** Terrain types that can grow food (fertility is averaged over these only). */
const FOOD_TERRAIN = new Uint8Array(TERRAIN_COUNT);
for (let t = 0; t < TERRAIN_COUNT; t++) FOOD_TERRAIN[t] = (TERRAIN_INFO[t as TerrainType]?.maxFood ?? 0) > 0 ? 1 : 0;

export function emptyCauses(): Record<DeathCause, number> {
  return { starvation: 0, old_age: 0, combat: 0, disease: 0, disaster: 0, removed: 0, smitten: 0 };
}

export function emptyRoles(): Record<Role, number> {
  return { none: 0, forager: 0, warrior: 0, caretaker: 0, explorer: 0 };
}

export function createStatsState(): StatsState {
  return {
    sampleInterval: 30,
    samples: [],
    counters: { births: 0, deaths: 0, added: 0, infections: 0, recoveries: 0, deathsByCause: emptyCauses(), fights: 0, shares: 0 },
    totals: { births: 0, deaths: 0, peakPopulation: 0, peakTick: 0 },
  };
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const r4 = (v: number) => Math.round(v * 10000) / 10000;
const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0); // NaN → 0

/** Called once per tick (after births/deaths are flushed). */
export function updateStats(sim: Simulation): void {
  const s = sim.state;
  const st = s.stats;
  const pop = s.agents.length;

  // Peak population + milestones (checked every tick; cheap).
  const prevPeak = st.totals.peakPopulation;
  if (pop > prevPeak) {
    st.totals.peakPopulation = pop;
    st.totals.peakTick = s.tick;
    // prevPeak === 0 means this is the initial population, not growth.
    if (prevPeak > 0) {
      for (const m of POP_MILESTONES) {
        if (prevPeak < m && pop >= m) {
          sim.log('population', 'good', `Population reached ${m} for the first time.`);
        }
      }
    }
  }

  const interval = Math.max(1, Math.floor(st.sampleInterval) || 30);
  if (s.tick % interval !== 0) return;

  const sample = takeSample(sim);
  resetCounters(st);
  detectEvents(sim, st.samples, sample);
  updateChronicle(sim, sample);
  st.samples.push(sample);
  if (st.samples.length > LIMITS.statSamples) compactSamples(st.samples, LIMITS.statSamples);
}

function resetCounters(st: StatsState): void {
  const c = st.counters;
  c.births = 0;
  c.deaths = 0;
  c.added = 0;
  c.infections = 0;
  c.recoveries = 0;
  c.fights = 0;
  c.shares = 0;
  for (const k of DEATH_CAUSES) c.deathsByCause[k] = 0;
}

/** Members and gene means of every tribe with living members, and of the creatures without one (NONE); by tribe id. */
export function genesByTribe(sim: Simulation): [TribeId, number, number[]][] {
  const groups = new Map<TribeId, [TribeId, number, number[]]>();
  for (const a of sim.state.agents) {
    if (!a.alive) continue;
    let g = groups.get(a.tribeId);
    if (!g) groups.set(a.tribeId, (g = [a.tribeId, 0, new Array<number>(GENE_COUNT).fill(0)]));
    g[1]++;
    for (let i = 0; i < GENE_COUNT; i++) g[2][i] += clamp01(a.genes[i]);
  }
  for (const g of groups.values()) for (let i = 0; i < GENE_COUNT; i++) g[2][i] = r4(g[2][i] / g[1]);
  return [...groups.values()].sort((x, y) => x[0] - y[0]);
}

/** Build a snapshot of the current state (pure read; consumes the flow counters' values but does not reset them). */
export function takeSample(sim: Simulation): StatsSample {
  const s = sim.state;
  const c = s.stats.counters;
  const geneSum = new Float64Array(GENE_COUNT);
  const geneSq = new Float64Array(GENE_COUNT);
  const hist: number[] = new Array<number>(GENE_COUNT * HIST_BINS).fill(0);
  const roles = emptyRoles();
  const actions: Partial<Record<ActionKind, number>> = {};
  const tribeCounts = new Map<TribeId, number>();
  let n = 0;
  let hSum = 0;
  let eSum = 0;
  let hungerSum = 0;
  let ageSum = 0;
  let infected = 0;
  let immune = 0;
  let genSum = 0;
  let genMax = 0;

  for (const a of s.agents) {
    if (!a.alive) continue;
    n++;
    const tr = a.traits;
    hSum += clamp01(a.health / (tr.maxHealth > 0 ? tr.maxHealth : 1));
    eSum += clamp01(a.energy);
    hungerSum += clamp01(1 - a.food / (tr.maxFood > 0 ? tr.maxFood : 1));
    ageSum += a.age > 0 ? a.age : 0;
    if (a.infection > 0) infected++;
    else if (a.immuneTicks > 0) immune++;
    genSum += a.generation;
    if (a.generation > genMax) genMax = a.generation;
    const g = a.genes;
    for (let i = 0; i < GENE_COUNT; i++) {
      const v = clamp01(g[i]);
      geneSum[i] += v;
      geneSq[i] += v * v;
      let b = Math.floor(v * HIST_BINS);
      if (b >= HIST_BINS) b = HIST_BINS - 1;
      hist[i * HIST_BINS + b]++;
    }
    roles[a.role] = (roles[a.role] ?? 0) + 1;
    actions[a.action] = (actions[a.action] ?? 0) + 1;
    if (a.tribeId !== NONE) tribeCounts.set(a.tribeId, (tribeCounts.get(a.tribeId) ?? 0) + 1);
  }

  // with nobody alive (n = 0) every average is NaN: a missing value, not a zero
  const geneMeans: number[] = new Array<number>(GENE_COUNT);
  const geneStd: number[] = new Array<number>(GENE_COUNT);
  for (let i = 0; i < GENE_COUNT; i++) {
    const m = n ? geneSum[i] / n : NaN;
    geneMeans[i] = r4(m);
    geneStd[i] = r4(n ? Math.sqrt(Math.max(0, geneSq[i] / n - m * m)) : NaN);
  }

  // World resources.
  const w = s.world;
  let totalFood = 0;
  let fert = 0;
  let land = 0;
  const food = w.food;
  const terrain = w.terrain;
  const fertility = w.fertility;
  for (let i = 0; i < food.length; i++) {
    const f = food[i];
    if (f > 0) totalFood += f;
    if (FOOD_TERRAIN[terrain[i]]) {
      fert += fertility[i];
      land++;
    }
  }

  const tribePops = [...tribeCounts.entries()].sort((x, y) => x[0] - y[0]);
  const deathsByCause = emptyCauses();
  for (const k of DEATH_CAUSES) deathsByCause[k] = c.deathsByCause[k] ?? 0;
  const canStart = s.stats.samples.length === 0 || (c.added ?? 0) > 0; // see StatsSample.byTribe

  return {
    tick: s.tick,
    population: n,
    births: c.births,
    deaths: c.deaths,
    added: c.added ?? 0,
    deathsByCause,
    avgHealth: r4(n ? hSum / n : NaN),
    avgEnergy: r4(n ? eSum / n : NaN),
    avgHunger: r4(n ? hungerSum / n : NaN),
    avgAge: r1(n ? ageSum / n : NaN),
    totalFood: r1(totalFood),
    avgFertility: r4(land ? fert / land : 0),
    infected,
    infections: c.infections ?? 0,
    recoveries: c.recoveries ?? 0,
    immune,
    tribeCount: tribePops.length,
    meanGeneration: r2(n ? genSum / n : NaN),
    maxGeneration: genMax,
    geneMeans,
    geneStd,
    geneHist: hist,
    tribePops,
    ...(canStart ? { byTribe: genesByTribe(sim) } : {}),
    roles,
    actions,
    fights: c.fights,
    shares: c.shares,
  };
}

// ------------------------------------------------------------------ events

function detectEvents(sim: Simulation, prev: StatsSample[], cur: StatsSample): void {
  const n = prev.length;
  if (n === 0) return;
  const last = prev[n - 1];
  const dayLength = Math.max(1, sim.config.dayLength || 600);

  // Extinction.
  if (cur.population === 0) {
    if (last.population > 0) {
      sim.log('population', 'major', 'Extinction: the last creature has died. Add new creatures to start again.');
    }
    return;
  }

  // Population crash (edge-triggered, with a cooldown of one window).
  const popAt = (i: number) => (i === n ? cur.population : prev[i].population);
  const crashAt = (i: number): number => {
    // returns the window max when sample i is a crash, else 0
    if (i < 1) return 0;
    let mx = 0;
    for (let j = Math.max(0, i - CRASH_WINDOW); j < i; j++) if (popAt(j) > mx) mx = popAt(j);
    return mx >= CRASH_MIN_POP && popAt(i) < (1 - CRASH_DROP) * mx ? mx : 0;
  };
  const crashMax = crashAt(n);
  if (crashMax > 0) {
    let recent = false;
    for (let j = Math.max(1, n - CRASH_WINDOW); j < n && !recent; j++) if (crashAt(j) > 0) recent = true;
    if (!recent) {
      const causes = emptyCauses();
      for (let j = Math.max(0, n - CRASH_WINDOW); j <= n; j++) {
        const sm = j === n ? cur : prev[j];
        for (const k of DEATH_CAUSES) causes[k] += sm.deathsByCause[k] ?? 0;
      }
      let top: DeathCause | null = null;
      for (const k of DEATH_CAUSES) if (causes[k] > 0 && (top === null || causes[k] > causes[top])) top = k;
      const pct = Math.round((1 - cur.population / crashMax) * 100);
      const why = top ? ` Most deaths were from ${CAUSE_LABEL[top]}.` : '';
      sim.log('population', pct >= 70 ? 'major' : 'bad', `Population crashed from ${crashMax} to ${cur.population} (down ${pct}%).${why}`);
    }
  }

  // Generation records: compare against the ALL-TIME maximum (compaction keeps maxGeneration as a
  // max), so a record is not announced again when the top lineage dies out and is later re-reached.
  let bestGen = 0;
  for (let i = 0; i < n; i++) if (prev[i].maxGeneration > bestGen) bestGen = prev[i].maxGeneration;
  for (const m of GENERATION_MILESTONES) {
    if (bestGen < m && cur.maxGeneration >= m) {
      sim.log('record', 'good', `Generation ${m} reached.`);
    }
  }

  // Gene-mean drift.
  if (n < DRIFT_LOOKBACK) return;
  const driftAt = (i: number, g: number): number => {
    // signed drift of gene g at sample i vs DRIFT_LOOKBACK samples earlier (0 if not significant)
    const j = i - DRIFT_LOOKBACK;
    if (j < 0) return 0;
    const a = prev[j];
    const b = i === n ? cur : prev[i];
    if (a.population < DRIFT_MIN_POP || b.population < DRIFT_MIN_POP) return 0;
    const d = (b.geneMeans[g] ?? 0) - (a.geneMeans[g] ?? 0);
    return Math.abs(d) >= DRIFT_THRESHOLD ? d : 0;
  };
  for (let g = 0; g < GENE_COUNT; g++) {
    const d = driftAt(n, g);
    if (d === 0) continue;
    let recent = false;
    for (let i = n - 1; i > n - DRIFT_LOOKBACK && !recent; i--) if (driftAt(i, g) !== 0) recent = true;
    if (recent) continue;
    const old = prev[n - DRIFT_LOOKBACK];
    const from = old.geneMeans[g];
    const to = cur.geneMeans[g];
    const pct = Math.round((Math.abs(d) / Math.max(0.05, from)) * 100);
    const days = (cur.tick - old.tick) / dayLength;
    // the number as printed picks "day" or "days" (1.2 days prints as "1 day", never "1 days" or "1.0 days")
    const span = days < 0.95 ? days.toFixed(1) : String(Math.round(days));
    const gene = GENES[g];
    const why =
      gene === 'hue'
        ? ' This is neutral drift in lineage colours.'
        : cur.population < SMALL_POP
          ? ' The population is small, so this is likely genetic drift.'
          : '';
    sim.log(
      'evolution',
      'info',
      `Average ${gene} is ${d > 0 ? 'up' : 'down'} ${pct}% in ${span} day${span === '1' ? '' : 's'}, from ${from.toFixed(2)} to ${to.toFixed(2)}.${why}`,
    );
  }
}

const CAUSE_LABEL: Record<DeathCause, string> = {
  starvation: 'starvation',
  old_age: 'old age',
  combat: 'combat',
  disease: 'disease',
  disaster: 'disasters',
  removed: 'removal by the experimenter',
  smitten: 'smiting by the experimenter',
};

// ------------------------------------------------------------------ compaction

/** Share of the newest rows that compaction leaves alone (300 of 1,200: the trend lines and the last days). */
const KEEP_NEWEST = 0.25;

/**
 * Keep `samples.length <= cap` by merging neighbors (in place): the pairs that together span the least time
 * first. The first row and the newest quarter are never merged, and no birth, death or addition is lost.
 */
export function compactSamples(samples: StatsSample[], cap: number): void {
  const limit = Math.max(2, Math.floor(cap));
  while (samples.length > limit) {
    const end = samples.length - Math.floor(limit * KEEP_NEWEST);
    const span = (i: number) => samples[i + 1].tick - samples[i - 1].tick; // of the pair (i, i + 1)
    let shortest = Infinity;
    for (let i = 1; i + 1 < end; i++) if (span(i) < shortest) shortest = span(i);
    let w = 1;
    for (let i = 1; i < samples.length; w++) {
      if (i + 1 < end && !(span(i) > shortest)) {
        samples[w] = mergeSamples(samples[i], samples[i + 1], samples[i].tick - samples[i - 1].tick, samples[i + 1].tick - samples[i].tick);
        i += 2;
      } else samples[w] = samples[i++];
    }
    samples.length = w;
  }
}

/**
 * Creatures that joined without being born, for samples of a save made before they were counted: what births and
 * deaths leave unexplained between two unmerged rows. A merged row holds an average, so there it stays unknown.
 */
export function deriveAdded(samples: StatsSample[], interval: number): void {
  const snapshot = (i: number) => samples[i].tick - (i > 0 ? samples[i - 1].tick : 0) <= interval;
  samples.forEach((s, i) => {
    if (s.added !== undefined) return;
    if (i === 0) s.added = 0;
    else if (snapshot(i) && snapshot(i - 1)) s.added = Math.max(0, s.population - samples[i - 1].population - s.births + s.deaths);
  });
}

/**
 * Merge two consecutive samples: flows summed, snapshots averaged (weighted by time span), later tick kept.
 * Averages over the creatures are weighted by how many there were too, so a row with nobody alive has no say.
 */
export function mergeSamples(a: StatsSample, b: StatsSample, wa = 1, wb = 1): StatsSample {
  const tw = wa + wb;
  const fa = tw > 0 && wa >= 0 && wb >= 0 ? wa / tw : 0.5;
  const fb = 1 - fa;
  const avg = (x: number, y: number) => (x ?? 0) * fa + (y ?? 0) * fb;
  const pa = fa * a.population;
  const pb = fb * b.population;
  const perHead = (x: number, y: number) => (pa + pb > 0 ? ((pa > 0 ? x * pa : 0) + (pb > 0 ? y * pb : 0)) / (pa + pb) : NaN);
  // counts that older saves do not have stay unknown when neither row has them
  const sum = (x?: number, y?: number) => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0));
  const deathsByCause = emptyCauses();
  for (const k of DEATH_CAUSES) deathsByCause[k] = (a.deathsByCause[k] ?? 0) + (b.deathsByCause[k] ?? 0);
  const roles = emptyRoles();
  for (const k of ROLES) roles[k] = r2(avg(a.roles[k] ?? 0, b.roles[k] ?? 0));
  const actions: Partial<Record<ActionKind, number>> = {};
  for (const k of Object.keys(a.actions) as ActionKind[]) actions[k] = 0;
  for (const k of Object.keys(b.actions) as ActionKind[]) actions[k] = 0;
  for (const k of Object.keys(actions) as ActionKind[]) actions[k] = r2(avg(a.actions[k] ?? 0, b.actions[k] ?? 0));
  const tp = new Map<TribeId, [number, number]>();
  for (const [id, m] of a.tribePops) tp.set(id, [m, 0]);
  for (const [id, m] of b.tribePops) {
    const e = tp.get(id);
    if (e) e[1] = m;
    else tp.set(id, [0, m]);
  }
  const tribePops: [TribeId, number][] = [...tp.entries()]
    .map(([id, [x, y]]) => [id, r2(avg(x, y))] as [TribeId, number])
    .filter((e) => e[1] > 0)
    .sort((x, y) => x[0] - y[0]);
  const mapArr = (x: number[], y: number[], round: (v: number) => number, mean = avg) => {
    const len = Math.max(x.length, y.length);
    const out = new Array<number>(len);
    for (let i = 0; i < len; i++) out[i] = round(mean(x[i] ?? 0, y[i] ?? 0));
    return out;
  };
  const byTribe = b.byTribe ?? a.byTribe;
  const added = sum(a.added, b.added);
  const infections = sum(a.infections, b.infections);
  const recoveries = sum(a.recoveries, b.recoveries);
  return {
    tick: b.tick,
    population: r2(avg(a.population, b.population)),
    births: a.births + b.births,
    deaths: a.deaths + b.deaths,
    ...(added === undefined ? {} : { added }),
    deathsByCause,
    avgHealth: r4(perHead(a.avgHealth, b.avgHealth)),
    avgEnergy: r4(perHead(a.avgEnergy, b.avgEnergy)),
    avgHunger: r4(perHead(a.avgHunger, b.avgHunger)),
    avgAge: r1(perHead(a.avgAge, b.avgAge)),
    totalFood: r1(avg(a.totalFood, b.totalFood)),
    avgFertility: r4(avg(a.avgFertility, b.avgFertility)),
    infected: r2(avg(a.infected, b.infected)),
    ...(infections === undefined ? {} : { infections }),
    ...(recoveries === undefined ? {} : { recoveries }),
    ...(a.immune === undefined && b.immune === undefined ? {} : { immune: r2(avg(a.immune ?? 0, b.immune ?? 0)) }),
    tribeCount: r2(avg(a.tribeCount, b.tribeCount)),
    meanGeneration: r2(perHead(a.meanGeneration, b.meanGeneration)),
    maxGeneration: Math.max(a.maxGeneration, b.maxGeneration),
    geneMeans: mapArr(a.geneMeans, b.geneMeans, r4, perHead),
    geneStd: mapArr(a.geneStd, b.geneStd, r4, perHead),
    geneHist: mapArr(a.geneHist, b.geneHist, r2),
    tribePops,
    ...(byTribe ? { byTribe } : {}),
    roles,
    actions,
    fights: a.fights + b.fights,
    shares: a.shares + b.shares,
  };
}

// ------------------------------------------------------------------ summaries

export interface StatsSummary {
  tick: number;
  day: number;
  population: number;
  peakPopulation: number;
  peakTick: number;
  totalBirths: number;
  totalDeaths: number;
  /** Births / deaths per day over (up to) the last day. */
  birthsPerDay: number;
  deathsPerDay: number;
  infected: number;
  tribes: number;
  /** 0..1 fraction of max health. */
  avgHealth: number;
  meanGeneration: number;
  maxGeneration: number;
  /** Latest sampled total food (world). */
  totalFood: number;
}

/** Live headline numbers (one pass over agents + the last day of samples). Read-only. */
export function currentSummary(sim: Simulation): StatsSummary {
  const s = sim.state;
  const st = s.stats;
  const dayLength = Math.max(1, s.config.dayLength || 600);
  let n = 0;
  let infected = 0;
  let hSum = 0;
  let genSum = 0;
  let genMax = 0;
  const tribes = new Set<TribeId>();
  for (const a of s.agents) {
    if (!a.alive) continue;
    n++;
    if (a.infection > 0) infected++;
    hSum += clamp01(a.health / (a.traits.maxHealth > 0 ? a.traits.maxHealth : 1));
    genSum += a.generation;
    if (a.generation > genMax) genMax = a.generation;
    if (a.tribeId !== NONE) tribes.add(a.tribeId);
  }
  const rates = recentRates(sim, dayLength);
  const samples = st.samples;
  return {
    tick: s.tick,
    day: s.tick / dayLength,
    population: n,
    peakPopulation: Math.max(st.totals.peakPopulation, n),
    // creatures added while paused can make a new high before the next tick records it
    peakTick: n > st.totals.peakPopulation ? s.tick : st.totals.peakTick,
    totalBirths: st.totals.births,
    totalDeaths: st.totals.deaths,
    birthsPerDay: rates.births,
    deathsPerDay: rates.deaths,
    infected,
    tribes: tribes.size,
    avgHealth: n ? hSum / n : 0,
    meanGeneration: n ? genSum / n : 0,
    maxGeneration: genMax,
    totalFood: samples.length ? samples[samples.length - 1].totalFood : 0,
  };
}

/** Births/deaths per day over the trailing `window` ticks (samples + live counters). */
export function recentRates(sim: Simulation, window: number): { births: number; deaths: number } {
  const s = sim.state;
  const st = s.stats;
  const now = s.tick;
  const dayLength = Math.max(1, s.config.dayLength || 600);
  const samples = st.samples;
  let births = st.counters.births;
  let deaths = st.counters.deaths;
  let from = samples.length ? samples[samples.length - 1].tick : 0;
  const cutoff = now - window;
  for (let i = samples.length - 1; i >= 0; i--) {
    const sm = samples[i];
    if (sm.tick <= cutoff) break;
    births += sm.births;
    deaths += sm.deaths;
    from = i > 0 ? samples[i - 1].tick : 0; // the first row counts from the start of the run
  }
  const span = Math.max(1, now - from);
  return { births: (births / span) * dayLength, deaths: (deaths / span) * dayLength };
}
