// OWNER: Disasters & Disease agent.
/**
 * Infectious disease.
 *
 *  - Transmission (every DISEASE.transmitInterval ticks): each infected agent may
 *    infect susceptible neighbours within DISEASE.transmitRadius. Probability ∝
 *    strain virulence × config.diseaseVirulence × (1 − 0.8·immunity) × closeness,
 *    so dense, sociable groups spread disease fastest (emerges from proximity).
 *  - Pathogen evolution: each transmission mutates the strain's virulence by up to
 *    ±DISEASE.mutation (clamped 0.05..1). Virulent strains spread faster but kill
 *    (and exhaust) their hosts sooner.
 *  - Progression (every tick): continuous health drain + random acute crises
 *    (∝ virulence × (1 − 0.75·immunity) × lethality × vulnerability), energy loss,
 *    natural healing partly suppressed. Death (health ≤ 0) → killAgent(a, 'disease').
 *    Tuned (with lifecycle healing) so mortality ≈ 20–35% at virulence 0.6 / immunity 0.5 / default config.
 *  - Recovery grants acquired immunity for DISEASE.immuneMin..immuneMax ticks.
 *
 * Determinism: randomness only via sim.rng. Epidemic bookkeeping (state.epidemic) only drives
 * epidemic event logging, never the simulation trajectory, so save/load is exact.
 */
import type { Simulation } from './simulation';
import { logLife } from './lifelog';
import { placeName } from './logtext';
import { hypot } from './math';
import { inTouch } from './steering';
import type { Agent, Disaster, SimState } from './types';

/** Tunable disease constants. */
export const DISEASE = {
  /** Contact radius (world units) for transmission. */
  transmitRadius: 10,
  /** Transmission is evaluated every N ticks (progression runs every tick). */
  transmitInterval: 2,
  /** Base per-contact-check transmission probability (× virulence × config.diseaseVirulence × susceptibility). */
  beta: 0.08,
  /** Max strain-virulence drift per transmission (uniform ±). */
  mutation: 0.03,
  minVirulence: 0.05,
  maxVirulence: 1,
  /** Infection length (ticks) before immunity shortening. */
  durationMin: 500,
  durationMax: 900,
  /** Fraction by which immunity 1 shortens the infection. */
  immunityShortening: 0.35,
  /** Damage reduction from the immunity trait: × (1 − k·immunity). */
  immunityProtection: 0.75,
  /** Infection-chance reduction from the immunity trait: × (1 − k·immunity). */
  immunityResistance: 0.8,
  /** Continuous health loss per tick, as a fraction of maxHealth per unit severity. */
  drain: 0.0024,
  /** Per-tick chance (per unit severity) of an acute crisis. */
  crisisChance: 0.0095,
  /** Crisis damage range as a fraction of maxHealth. */
  crisisMin: 0.12,
  crisisMax: 0.32,
  /** Fraction of natural healing (since the last disease update) blocked while infected. */
  healSuppression: 0.8,
  /** Stamina lost per tick per unit virulence. */
  energyDrain: 0.0012,
  /** Acquired immunity after recovery (ticks). */
  immuneMin: 2500,
  immuneMax: 4000,
  /** Infected count above which an epidemic is declared (event log). */
  epidemicThreshold: 10,
};

// ---------------------------------------------------------------- helpers

/** Clamp to [0,1]; NaN → fallback. */
function unit(v: number, fallback: number): number {
  if (v >= 0) return v <= 1 ? v : 1;
  return Number.isNaN(v) ? fallback : 0;
}

function clampVirulence(v: number): number {
  if (!(v >= DISEASE.minVirulence)) return DISEASE.minVirulence; // also catches NaN
  return v > DISEASE.maxVirulence ? DISEASE.maxVirulence : v;
}

function immunityOf(a: Agent): number {
  return unit(a.traits.immunity, 0.5);
}

/** Global plague multiplier from config (NaN/negative → 0). */
function configVirulence(sim: Simulation): number {
  const v = sim.config.diseaseVirulence;
  return v > 0 ? Math.min(v, 5) : 0;
}

/** Lethality multiplier: 1 at the default config.diseaseVirulence (0.5). */
function lethality(cfgV: number): number {
  return 0.5 + cfgV;
}

/** Young, elderly and malnourished hosts suffer more. */
function vulnerability(a: Agent): number {
  const t = a.traits;
  let m = 1;
  if (a.age < t.maturityAge) m *= 1.25;
  else if (t.longevity > 0 && a.age > 0.85 * t.longevity) m *= 1.4;
  if (t.maxFood > 0 && a.food < 0.2 * t.maxFood) m *= 1.3;
  return m;
}

function pushHistory(sim: Simulation, a: Agent, text: string): void {
  logLife(sim, a, text);
}

// ---------------------------------------------------------------- epidemic tracking (logging only)

type EpidemicState = NonNullable<SimState['epidemic']>;

/**
 * The bookkeeping lives in SimState (saved), so a loaded run logs the same epidemic summary as the
 * original. Older saves without it start `fresh` and adopt an epidemic under way silently.
 */
function epidemicState(sim: Simulation): EpidemicState {
  let st = sim.state.epidemic;
  if (!st) {
    st = { fresh: true, active: false, pandemic: false, deaths: 0, peak: 0 };
    // someone is ill already when the counting begins: the totals of this epidemic are not known
    if (infectedCount(sim) === 0) st.cases = st.recovered = 0;
    sim.state.epidemic = st;
  }
  return st;
}

/** A plague has broken out (disasters.ts): its entry in the log said that n creatures were infected. */
export function noteOutbreak(sim: Simulation, d: Disaster, n: number): void {
  const st = epidemicState(sim);
  const user = d.origin === 'user';
  if (st.outbreak) {
    st.outbreak.n++;
    st.outbreak.user = st.outbreak.user && user;
  } else st.outbreak = { n: 1, user, x: d.x, y: d.y, radius: d.radius };
  st.told = Math.max(st.told ?? 0, n);
}

/** Where an entry about the sick leads: to the one closest to the middle of them all. */
function amongTheSick(sim: Simulation): { x: number; y: number } | undefined {
  const sick = sim.state.agents.filter((a) => a.alive && a.infection > 0);
  let x = 0;
  let y = 0;
  for (const a of sick) {
    x += a.x / sick.length;
    y += a.y / sick.length;
  }
  let best: Agent | null = null;
  for (const a of sick) if (!best || hypot(a.x - x, a.y - y) < hypot(best.x - x, best.y - y)) best = a;
  return best ? { x: best.x, y: best.y } : undefined;
}

/** "There were 84 cases: 64 recovered and 20 died. At the worst moment 35 were ill." */
function casesText(cases: number, recovered: number, deaths: number, peak: number): string {
  if (cases === 0) return 'No one caught it.';
  if (cases === 1) return `One creature caught it and ${recovered ? 'recovered' : deaths ? 'died of it' : 'died of something else'}.`;
  const other = Math.max(0, cases - recovered - deaths);
  let fate = `${recovered || 'none'} recovered and ${deaths || 'none'} died`;
  if (recovered === cases) fate = 'all recovered';
  else if (deaths === cases) fate = 'all died';
  else if (other) fate = `${recovered || 'none'} recovered, ${deaths || 'none'} died of it and ${other} of something else`;
  return `There were ${cases} cases: ${fate}.${peak > 1 && peak < cases ? ` At the worst moment ${peak} were ill.` : ''}`;
}

/** The single end entry of a plague or an epidemic: nobody is ill any more and no plague area is left. */
function logEpidemicEnd(sim: Simulation, st: EpidemicState): void {
  const o = st.outbreak;
  const name = st.active ? 'epidemic' : 'plague';
  let head = `The ${name} is over.`;
  if (o && o.n > 1) head = o.n === 2 ? 'Both plagues are over.' : `All ${o.n} plagues are over.`;
  else if (o) {
    const where = o.radius > 0 ? ` in the ${placeName(sim, o.x, o.y)}` : '';
    head = o.user ? `Your plague${where} is over.` : `The ${name}${where && ` that broke out${where}`} is over.`;
  }
  const toll = st.cases === undefined ? `${st.deaths || 'No one'} died; at its peak ${st.peak} were infected.` : casesText(st.cases, st.recovered ?? 0, st.deaths, st.peak);
  sim.log('disease', st.cases === 0 ? 'info' : 'good', `${head} ${toll}`, o && o.radius > 0 ? { x: o.x, y: o.y } : undefined);
}

function trackEpidemic(sim: Simulation, st: EpidemicState, infected: number): void {
  const threshold = DISEASE.epidemicThreshold;
  if (st.fresh) {
    st.fresh = false;
    // Loaded mid-run with an epidemic under way: adopt it silently (no duplicate log).
    if (sim.state.tick > 0 && infected > threshold && !st.outbreak) {
      st.active = st.spread = true;
      st.peak = infected;
      return;
    }
  }
  if (infected > st.peak) st.peak = infected;
  if (infected > threshold) st.active = true;
  if (st.active && !st.pandemic) {
    const pop = sim.population; // (the list still holds those who died in this tick)
    if (infected > Math.max(50, 0.25 * pop)) {
      st.pandemic = st.spread = true;
      const pct = pop > 0 ? Math.round((100 * infected) / pop) : 100;
      sim.log('disease', 'major', `Pandemic: ${infected} infected, ${pct}% of the population.`, amongTheSick(sim));
    }
  }
  // said once, and only when it is news: not right after an outbreak whose entry gave about the same number
  if (st.active && !st.spread && infected >= 2 * (st.told ?? 0)) {
    st.spread = true;
    sim.log('disease', 'bad', `Epidemic spreading: ${infected} infected.`, amongTheSick(sim));
  }
  if (infected === 0 && (st.active || st.outbreak || st.peak > 0 || st.cases !== 0)) {
    // while a plague area is left the ground can still make somebody ill: its end is the end of the story
    if (st.outbreak && sim.state.disasters?.some((d) => d.active && d.kind === 'plague')) return;
    if (st.active || st.outbreak) logEpidemicEnd(sim, st);
    st.active = false;
    st.pandemic = false;
    st.deaths = 0;
    st.peak = 0;
    st.cases = 0;
    st.recovered = 0;
    delete st.told;
    delete st.spread;
    delete st.outbreak;
  }
}

// ---------------------------------------------------------------- public API

/**
 * Infect an agent with a strain of the given virulence (respecting acquired
 * immunity and current infection). Returns true if newly infected.
 * Duration ≈ 500–900 ticks, shortened by the immunity trait.
 */
export function infect(sim: Simulation, agent: Agent, virulence: number): boolean {
  if (!agent.alive || agent.infection > 0 || agent.immuneTicks > 0) return false;
  if (!(virulence > 0)) return false;
  const ep = epidemicState(sim); // before this case: the counting begins with it
  const v = clampVirulence(virulence);
  const imm = immunityOf(agent);
  const base = DISEASE.durationMin + sim.rng.next() * (DISEASE.durationMax - DISEASE.durationMin);
  agent.infection = Math.max(1, Math.round(base * (1 - DISEASE.immunityShortening * imm)));
  agent.virulence = v;
  agent.diseaseHp = undefined;
  pushHistory(sim, agent, `Fell ill (strain virulence ${v.toFixed(2)})`);
  // the books of the statistics (per sample) and of this epidemic
  const c = sim.state.stats.counters;
  c.infections = (c.infections ?? 0) + 1;
  if (ep.cases !== undefined) ep.cases++;
  return true;
}

/** Number of living infected agents. */
export function infectedCount(sim: Simulation): number {
  let n = 0;
  const agents = sim.state.agents;
  for (let i = 0; i < agents.length; i++) {
    const a = agents[i];
    if (a.alive && a.infection > 0) n++;
  }
  return n;
}

// Reusable scratch arrays (never held across calls).
const sickScratch: Agent[] = [];
const nearScratch: Agent[] = [];

/** One transmission round from `src`. Returns the number of new infections. */
function spread(sim: Simulation, src: Agent, cfgV: number): number {
  const R = DISEASE.transmitRadius;
  const near = sim.spatial.query(src.x, src.y, R, nearScratch, src);
  if (near.length === 0) return 0;
  const rng = sim.rng;
  const base = DISEASE.beta * src.virulence * cfgV;
  let n = 0;
  for (let i = 0; i < near.length; i++) {
    const t = near[i];
    if (!t.alive || t.infection > 0 || t.immuneTicks > 0) continue;
    const dx = t.x - src.x;
    const dy = t.y - src.y;
    const closeness = 1 - (0.5 * Math.sqrt(dx * dx + dy * dy)) / R;
    const p = base * (1 - DISEASE.immunityResistance * immunityOf(t)) * closeness;
    // (the wall is looked for last: it is there for very few of those who would catch it)
    if (rng.next() < p && inTouch(sim, src.x, src.y, t.x, t.y)) {
      const strain = src.virulence + (rng.next() * 2 - 1) * DISEASE.mutation;
      if (infect(sim, t, clampVirulence(strain))) n++;
    }
  }
  near.length = 0;
  return n;
}

/** End an infection as the body itself does: healed of it, immune for a while, and counted as recovered. */
export function recover(sim: Simulation, a: Agent): void {
  endInfection(sim, a, DISEASE.immuneMin + sim.rng.next() * (DISEASE.immuneMax - DISEASE.immuneMin));
}

function endInfection(sim: Simulation, a: Agent, immuneTicks: number, byItself = true): void {
  a.infection = 0;
  a.virulence = 0;
  a.diseaseHp = undefined;
  a.immuneTicks = Math.round(immuneTicks);
  if (byItself) pushHistory(sim, a, 'Recovered from illness (immune for a while)');
  const c = sim.state.stats.counters;
  c.recoveries = (c.recoveries ?? 0) + 1;
  const ep = epidemicState(sim);
  if (ep.recovered !== undefined) ep.recovered++;
}

/**
 * The user heals a sick creature (interventions.ts): the disease is over, with the immunity a recovery gives on
 * average. No random draw, so that everybody else's luck stays what it was. Returns false when it was not ill.
 */
export function cure(sim: Simulation, a: Agent): boolean {
  if (!(a.infection > 0)) return false;
  endInfection(sim, a, (DISEASE.immuneMin + DISEASE.immuneMax) / 2, false); // the life log says it with the healing
  return true;
}

/** Transmission, progression, recovery, immunity, disease deaths. */
export function updateDisease(sim: Simulation): void {
  const s = sim.state;
  const agents = s.agents;
  const st = epidemicState(sim);

  // Phase 0: acquired-immunity countdown + snapshot of currently infected agents
  // (agents infected during this call start progressing/transmitting next tick).
  const sick = sickScratch;
  sick.length = 0;
  for (let i = 0; i < agents.length; i++) {
    const a = agents[i];
    if (!a.alive) continue;
    const it = a.immuneTicks;
    if (it > 0) a.immuneTicks = it > 1 ? it - 1 : 0;
    else if (it !== 0) a.immuneTicks = 0; // sanitise negatives / NaN
    if (a.infection > 0) sick.push(a);
  }
  if (sick.length === 0) {
    trackEpidemic(sim, st, 0);
    return;
  }

  const cfgV = configVirulence(sim);

  // Phase 1: transmission.
  let newCases = 0;
  if (cfgV > 0 && s.tick % DISEASE.transmitInterval === 0) {
    for (let i = 0; i < sick.length; i++) {
      const a = sick[i];
      if (!(a.virulence > 0)) a.virulence = DISEASE.minVirulence;
      newCases += spread(sim, a, cfgV);
    }
  }

  // Phase 2: progression. (killAgent may flush s.agents outside a tick; we iterate the snapshot.)
  const L = lethality(cfgV);
  const rng = sim.rng;
  let deaths = 0;
  let recovered = 0;
  for (let i = 0; i < sick.length; i++) {
    const a = sick[i];
    if (!a.alive) continue;
    const v = clampVirulence(a.virulence);
    a.virulence = v;
    const imm = immunityOf(a);
    const maxH = a.traits.maxHealth > 0 ? a.traits.maxHealth : 100;

    // The immune response consumes the body's resources: most natural healing since
    // our last update is cancelled (large jumps, e.g. user "boost", are left alone).
    const prev = a.diseaseHp;
    if (prev !== undefined && a.health > prev) {
      const healed = a.health - prev;
      if (healed < 0.05 * maxH) a.health -= healed * DISEASE.healSuppression;
    }

    const sev = v * (1 - DISEASE.immunityProtection * imm) * L * vulnerability(a);
    let dmg = maxH * DISEASE.drain * sev;
    if (rng.next() < DISEASE.crisisChance * sev) {
      dmg += maxH * (DISEASE.crisisMin + rng.next() * (DISEASE.crisisMax - DISEASE.crisisMin));
    }
    a.health -= dmg;
    if (a.energy > 0) {
      const e = a.energy - DISEASE.energyDrain * v * (1 - 0.5 * imm);
      a.energy = e > 0 ? e : 0;
    } else if (a.energy !== 0) a.energy = 0;

    if (!(a.health > 0)) {
      deaths++;
      st.deaths++;
      a.diseaseHp = undefined;
      sim.killAgent(a, 'disease');
      continue;
    }
    a.diseaseHp = a.health;
    a.infection -= 1;
    if (a.infection <= 0) {
      recover(sim, a);
      recovered++;
    }
  }
  const infectedNow = sick.length - deaths - recovered + newCases;
  sick.length = 0;
  trackEpidemic(sim, st, infectedNow);
}
