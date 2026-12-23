// OWNER: Disasters & Disease agent.
/**
 * Natural disasters — droughts, blights (resource collapse), blooms (abundance),
 * plagues, meteor strikes and cold snaps — started by the user (interventions),
 * scenarios (scheduled events) or at random (config.disasterRate).
 *
 *  - Immediate effects (startDisaster): food / fertility / terrain changes, kills,
 *    infections, danger memories, event log.
 *  - Ongoing effects while active: world.climateMod (per-tile regrowth multiplier
 *    read by ecology, smooth falloff at the edge of the radius, gradual recovery
 *    over the last ~15% of the duration) and temperature: GLOBAL cold snaps set
 *    env.tempOffset (part of the world-wide env.temperature); LOCAL cold snaps only
 *    chill their own area — read them with temperatureAt(sim, x, y). Droughts, blights and
 *    cold snaps also wither the standing plants (witherPlants), a drought makes bodies burn
 *    more food (thirstAt) and abundance shortens the pause between births (plentyAt);
 *    plague areas keep infecting (plagueReservoirs).
 *
 * Determinism: randomness only via sim.rng, except the random-disaster schedule, which draws
 * from its own stream sim.disasterRng (see maybeRandomDisaster). climateMod is a pure function of
 * (active disasters, tick quantised to CLIMATE_INTERVAL) and tempOffset of
 * (active disasters, tick), so recomputing them at any moment (e.g. right after
 * loading a save) yields identical values; module state is only a cache key.
 */
import type { Simulation } from './simulation';
import { LIMITS, TERRAIN_INFO } from './constants';
import { tileCapacity } from './ecology';
import { infect } from './disease';
import { DISASTER_DETAIL_SALT, Rng } from './rng';
import { DISASTER_KINDS, TERRAIN, type Agent, type DeathCause, type Disaster, type DisasterKind, type TerrainType } from './types';

/** Human-readable explanations (shown in the UI). */
export const DISASTER_INFO: Record<DisasterKind, { label: string; icon: string; help: string }> = {
  drought: { label: 'Drought', icon: '', help: 'Plant regrowth in the area drops by up to 90% while it lasts.' },
  blight: { label: 'Blight', icon: '', help: 'Destroys the standing food in the area and damages the soil. Plant regrowth there drops by up to 60% while it lasts.' },
  bloom: { label: 'Abundance', icon: '', help: 'Fills the area with food, and plants regrow up to three times as fast while it lasts.' },
  plague: { label: 'Plague', icon: '', help: 'Infects creatures in the area with a contagious disease. At 100% intensity more than half the creatures there catch it, at 30% about a third, and a stronger strain is also deadlier.' },
  meteor: { label: 'Meteor', icon: '', help: 'Kills every creature in the middle of the circle and wounds those around it, leaving a crater. At 100% intensity nobody in the inner four fifths of the circle survives; at 30%, a little under half of it.' },
  coldsnap: { label: 'Cold snap', icon: '', help: 'The temperature drops (by up to 20°C at 100% intensity), so creatures burn more food to keep warm and plants grow half as fast.' },
};

/** Tunable disaster constants. */
export const DISASTER_TUNING = {
  /** Hard cap on stored disasters (active + fading). */
  maxDisasters: 64,
  /** Finished disasters are kept this many ticks for render fade-out. */
  fadeTicks: 100,
  /** climateMod is recomputed when the active set changes and on multiples of this tick count. */
  climateInterval: 30,
  /** Effects fade out over the last rampOutFrac of the duration (at most rampOutMax ticks). */
  rampOutFrac: 0.15,
  rampOutMax: 120,
  /** Full effect inside edgeInner·radius, smooth falloff to 0 at the radius. */
  edgeInner: 0.75,
  maxClimateMod: 5,
  minTempOffset: -35,
  /** Expected random disasters per in-game day at disasterRate = 1. */
  randomPerDay: 0.5,
  /** No random disaster starts while this many are active. */
  randomMaxActive: 6,
  randomWeights: [
    ['drought', 0.3],
    ['blight', 0.15],
    ['plague', 0.2],
    ['coldsnap', 0.15],
    ['meteor', 0.1],
    ['bloom', 0.1],
  ] as [DisasterKind, number][],
  randomRadius: [120, 350] as [number, number],
  randomMeteorRadius: [50, 130] as [number, number],
  randomIntensity: [0.4, 1] as [number, number],
  randomHunger: [0.4, 0.8] as [number, number],
  randomDays: [1, 3] as [number, number],
  /** Chance a random cold snap is global. */
  randomGlobalColdsnap: 0.3,
  /**
   * Meteor scale (intensity I, radius r = the circle you draw). Everyone inside the lethal core
   * r·(meteorCoreMin + meteorCoreGain·I) dies: the inner 35% of the circle at 10%, about 65% at 70%
   * and 80% at 100%. A blast wave then wounds agents out to meteorBlastFrac·r, losing up to
   * (meteorBlastMin + meteorBlastGain·I) of their maximum health at the edge of the core and less
   * further out, so at high intensity the weak and the already wounded just outside the core die too.
   */
  meteorCoreMin: 0.3,
  meteorCoreGain: 0.5,
  meteorBlastFrac: 1.5,
  meteorBlastMin: 0.2,
  meteorBlastGain: 0.8,
  meteorDuration: 60,
  /** A camp inside the lethal core loses this much of its stored food, plus as much again × intensity (less out to the blast edge). */
  meteorStoreLoss: 0.5,
  /** Blight: share of the soil's fertility lost × intensity, and the part of the natural fertility that never comes back. */
  blightSoil: 0.6,
  blightSoilForGood: 0.12,
  /** Plague area: chance of an immune-less creature inside to catch it at once: plagueCatchMin + plagueCatchGain·I. */
  plagueCatchMin: 0.3,
  plagueCatchGain: 0.5,
  /** Plague areas stay contagious: chance per check per susceptible agent inside (× intensity). */
  plagueReservoir: 0.025,
  reservoirInterval: 30,
  /** A plague on the whole map has this share of both chances above (and infects at least plagueGlobalMin creatures). */
  plagueGlobalShare: 0.25,
  plagueGlobalMin: 3,
  /**
   * Droughts, blights and cold snaps also bite into what is there (bite): not at all up to biteFrom intensity, fully
   * from biteFull on and rising smoothly in between, so that a mild one stays mild while one at the tool's 70% empties
   * its circle. Slower regrowth alone cannot be felt: the standing plants feed a crowd for many days. Nobody can walk
   * away from one that covers the whole map, so that one bites only biteGlobal as hard. A full bite means:
   */
  biteFrom: 0.4,
  biteFull: 0.8,
  biteGlobal: 0.5,
  /** ... this share of the regrowth that is left is lost as well, */
  biteGrowth: 0.85,
  /** ... this share of the standing plants withers, rots or freezes per day, */
  biteWither: 0.99,
  /** ... and in a drought thirst makes a body use this much more food (1 = twice as much). */
  biteThirst: 1,
  /** Abundance: the pause between births passes 1 + plentyBirths·I times as fast. */
  plentyBirths: 1.5,
};
const T = DISASTER_TUNING;

// ---------------------------------------------------------------- helpers

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function dayLength(sim: Simulation): number {
  const dl = sim.config.dayLength;
  return dl > 0 ? dl : 600;
}

function configVirulence(sim: Simulation): number {
  const v = sim.config.diseaseVirulence;
  return v > 0 ? Math.min(v, 5) : 0;
}

function immunityOf(a: Agent): number {
  const v = a.traits.immunity;
  return v >= 0 ? (v <= 1 ? v : 1) : Number.isNaN(v) ? 0.5 : 0;
}

/** Regrowth multiplier of a disaster at full strength (1 = no climate effect). */
function climateFactor(d: Force): number {
  switch (d.kind) {
    case 'drought':
      return (1 - 0.9 * d.intensity) * (1 - T.biteGrowth * bite(d));
    case 'blight':
      return (1 - 0.6 * d.intensity) * (1 - T.biteGrowth * bite(d));
    case 'bloom':
      return 1 + 2 * d.intensity;
    case 'coldsnap':
      return (1 - 0.5 * d.intensity) * (1 - T.biteGrowth * bite(d));
    default:
      return 1;
  }
}

/** The part of a disaster that sets how strong it is. */
type Force = Pick<Disaster, 'kind' | 'intensity' | 'radius'>;

/** How hard a drought, blight or cold snap bites into the standing plants, 0 (mild) .. 1: see DISASTER_TUNING.biteFrom. */
function bite(d: Force): number {
  if (d.kind !== 'drought' && d.kind !== 'blight' && d.kind !== 'coldsnap') return 0;
  const t = clamp((d.intensity - T.biteFrom) / (T.biteFull - T.biteFrom), 0, 1);
  return t * t * (3 - 2 * t) * (d.radius > 0 ? 1 : T.biteGlobal);
}

/** What a disaster does at full strength, in the simulation's own numbers, for the tool's text (radius 0 = the whole map). */
export function disasterForce(kind: DisasterKind, intensity: number, radius: number) {
  const d: Force = { kind, intensity, radius };
  const b = bite(d);
  return {
    /** Speed of plant growth, 1 = normal. */
    growth: climateFactor(d),
    /** Share of the standing plants lost at once, and per day after that. */
    lostAtOnce: kind === 'blight' ? 0.95 + 0.05 * intensity : 0,
    lostPerDay: T.biteWither * b,
    /** How much more food a body uses because of thirst. */
    thirst: kind === 'drought' ? T.biteThirst * b : 0,
    /** Temperature drop, °C. */
    colder: kind === 'coldsnap' ? coldMagnitude(d) * intensity : 0,
    /** Share of the soil's fertility lost, and the part of it that never comes back. */
    soil: kind === 'blight' ? T.blightSoil * intensity : 0,
    soilForGood: kind === 'blight' ? T.blightSoilForGood * intensity : 0,
    /** How many times as fast the pause between births passes. */
    births: kind === 'bloom' ? 1 + T.plentyBirths * intensity : 1,
    /** Share of the creatures there that fall ill at once. */
    caught: kind === 'plague' ? catchChance(d) : 0,
    /** Share of the circle's radius inside which nobody survives, and the share of a camp's food that burns there. */
    core: kind === 'meteor' ? clamp(T.meteorCoreMin + T.meteorCoreGain * intensity, 0, 1) : 0,
    store: kind === 'meteor' ? storeLoss(intensity) : 0,
  };
}

/** Droughts, cold snaps and blights keep taking standing plants while they last (every climateInterval ticks). */
function witherPlants(sim: Simulation): void {
  const s = sim.state;
  const food = s.world.food;
  for (const d of s.disasters) {
    if (!d.active || (s.tick - d.startTick) % T.climateInterval !== 0) continue;
    const perDay = T.biteWither * bite(d);
    if (!(perDay > 0)) continue;
    const loss = (1 - Math.pow(1 - perDay, T.climateInterval / dayLength(sim))) * envelope(d, s.tick);
    forEachTile(sim, d.x, d.y, d.radius, (i, dist) => {
      food[i] *= 1 - loss * edgeWeight(dist, d.radius);
    });
  }
}

/** The strongest active disaster of a kind at (x, y): strength(d) × fade-out × falloff at the edge, 0 where there is none. */
function strongestAt(sim: Simulation, kind: DisasterKind, x: number, y: number, strength: (d: Disaster) => number): number {
  const list = sim.state.disasters;
  let most = 0;
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (!d.active || d.kind !== kind) continue;
    const dx = x - d.x;
    const dy = y - d.y;
    const wt = d.radius > 0 ? edgeWeight(Math.sqrt(dx * dx + dy * dy), d.radius) : 1;
    if (wt > 0) most = Math.max(most, strength(d) * envelope(d, sim.state.tick) * wt);
  }
  return most;
}

/** How much more food a body uses at (x, y) because of thirst (0 outside droughts, 1 = twice as much). */
export function thirstAt(sim: Simulation, x: number, y: number): number {
  return strongestAt(sim, 'drought', x, y, thirstOf);
}

/** How much faster the pause between births passes at (x, y) (0 outside abundance, 1 = twice as fast). */
export function plentyAt(sim: Simulation, x: number, y: number): number {
  return strongestAt(sim, 'bloom', x, y, plentyOf);
}

const thirstOf = (d: Disaster): number => T.biteThirst * bite(d);
const plentyOf = (d: Disaster): number => T.plentyBirths * d.intensity;

/** 0..1 strength of an active disaster's ongoing effects at tick t (gradual recovery at the end). */
function envelope(d: Disaster, t: number): number {
  const ramp = Math.max(1, Math.min(T.rampOutMax, d.duration * T.rampOutFrac));
  const remaining = d.startTick + d.duration - t;
  return remaining >= ramp ? 1 : remaining <= 0 ? 0 : remaining / ramp;
}

/** 1 inside edgeInner·r, smoothstep down to 0 at r. */
function edgeWeight(dist: number, r: number): number {
  if (r <= 0) return 1;
  if (dist >= r) return 0;
  const inner = r * T.edgeInner;
  if (dist <= inner) return 1;
  const t = (r - dist) / (r - inner);
  return t * t * (3 - 2 * t);
}

/** Visit every tile whose centre lies within r of (x,y) (all tiles when r <= 0). */
function forEachTile(sim: Simulation, x: number, y: number, r: number, fn: (idx: number, dist: number) => void): void {
  const w = sim.state.world;
  if (r <= 0) {
    const n = w.width * w.height;
    for (let i = 0; i < n; i++) fn(i, 0);
    return;
  }
  const ts = w.tileSize;
  const tx0 = Math.max(0, Math.floor((x - r) / ts));
  const tx1 = Math.min(w.width - 1, Math.floor((x + r) / ts));
  const ty0 = Math.max(0, Math.floor((y - r) / ts));
  const ty1 = Math.min(w.height - 1, Math.floor((y + r) / ts));
  const r2 = r * r;
  for (let ty = ty0; ty <= ty1; ty++) {
    const dy = (ty + 0.5) * ts - y;
    for (let tx = tx0; tx <= tx1; tx++) {
      const dx = (tx + 0.5) * ts - x;
      const d2 = dx * dx + dy * dy;
      if (d2 <= r2) fn(ty * w.width + tx, Math.sqrt(d2));
    }
  }
}

function pushHistory(sim: Simulation, a: Agent, text: string): void {
  a.history.push({ tick: sim.state.tick, text });
  if (a.history.length > LIMITS.history) a.history.splice(0, a.history.length - LIMITS.history);
}

function addDanger(a: Agent, x: number, y: number, value: number, tick: number): void {
  const mem = a.memory.danger;
  mem.push({ x, y, value, tick });
  if (mem.length > LIMITS.dangerMemory) mem.splice(0, mem.length - LIMITS.dangerMemory);
}

function inside(d: Disaster, x: number, y: number): boolean {
  if (d.radius <= 0) return true;
  const dx = x - d.x;
  const dy = y - d.y;
  return dx * dx + dy * dy <= d.radius * d.radius;
}

// ---------------------------------------------------------------- climate (regrowth + temperature)

/** Cache of the active-set signature last used to compute climateMod (perf only). */
const climateCache = new WeakMap<Simulation, string>();

function climateSignature(list: Disaster[]): string {
  let sig = '';
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (d.active && climateFactor(d) !== 1) sig += d.id + ',';
  }
  return sig;
}

/** Recompute world.climateMod from all active disasters. */
function refreshClimate(sim: Simulation): void {
  const s = sim.state;
  const w = s.world;
  const n = w.width * w.height;
  if (!(w.climateMod instanceof Float32Array) || w.climateMod.length !== n) w.climateMod = new Float32Array(n);
  const mod = w.climateMod;
  mod.fill(1);
  const qt = s.tick - (s.tick % T.climateInterval);
  let touched = false;
  for (const d of s.disasters) {
    if (!d.active) continue;
    const f = climateFactor(d);
    if (f === 1) continue;
    const e = envelope(d, Math.max(qt, d.startTick));
    if (e <= 0) continue;
    const delta = (f - 1) * e;
    touched = true;
    if (d.radius <= 0) {
      const k = 1 + delta;
      for (let i = 0; i < n; i++) mod[i] *= k;
    } else {
      const r = d.radius;
      forEachTile(sim, d.x, d.y, r, (i, dist) => {
        const wt = edgeWeight(dist, r);
        if (wt > 0) mod[i] *= 1 + delta * wt;
      });
    }
  }
  if (touched) {
    for (let i = 0; i < n; i++) {
      const m = mod[i];
      if (!(m >= 0)) mod[i] = m < 0 ? 0 : 1;
      else if (m > T.maxClimateMod) mod[i] = T.maxClimateMod;
    }
  }
  climateCache.set(sim, climateSignature(s.disasters));
}

/** Magnitude (°C at intensity 1) of a cold snap: global 20°, local 12–20° growing with radius. */
function coldMagnitude(d: Force): number {
  return d.radius <= 0 ? 20 : 12 + 8 * Math.min(1, d.radius / 400);
}

/**
 * Combined temperature offset of all active GLOBAL (radius 0) cold snaps at tick t. This is
 * env.tempOffset, i.e. part of the world-wide env.temperature. Local cold snaps only chill their
 * own area (see temperatureAt) and never lower the global temperature.
 */
function coldOffset(sim: Simulation, t: number): number {
  let off = 0;
  for (const d of sim.state.disasters) {
    if (d.active && d.kind === 'coldsnap' && !(d.radius > 0)) off -= coldMagnitude(d) * d.intensity * envelope(d, t);
  }
  return off < T.minTempOffset ? T.minTempOffset : off === 0 ? 0 : off;
}

/**
 * Temperature offset (°C, ≤ 0) of the active LOCAL cold snaps at world position (x, y) at the
 * current tick: magnitude × intensity × end-of-disaster envelope × edge falloff (full strength
 * inside edgeInner·radius, smooth to 0 at the radius). 0 outside every local cold snap.
 */
export function localColdOffsetAt(sim: Simulation, x: number, y: number): number {
  const list = sim.state.disasters;
  if (!Array.isArray(list) || list.length === 0) return 0;
  const t = sim.state.tick;
  let off = 0;
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (!d.active || d.kind !== 'coldsnap' || !(d.radius > 0)) continue;
    const dx = x - d.x;
    const dy = y - d.y;
    const d2 = dx * dx + dy * dy;
    if (!(d2 < d.radius * d.radius)) continue;
    const wt = edgeWeight(Math.sqrt(d2), d.radius);
    if (wt > 0) off -= coldMagnitude(d) * d.intensity * envelope(d, t) * wt;
  }
  return off < 0 ? off : 0;
}

/**
 * Temperature (°C-ish) at a world position: the global env.temperature (season, daily swing and
 * global cold snaps) plus local cold snaps around (x, y). The combined cold-snap offset never
 * goes below DISASTER_TUNING.minTempOffset. Use this for anything physical at a place (cold
 * stress); env.temperature remains the world-wide value shown in the UI.
 */
export function temperatureAt(sim: Simulation, x: number, y: number): number {
  const env = sim.state.env;
  const base = Number.isFinite(env.temperature) ? env.temperature : 15;
  let local = localColdOffsetAt(sim, x, y);
  if (local < 0) {
    const global = Number.isFinite(env.tempOffset) && env.tempOffset < 0 ? env.tempOffset : 0;
    const floor = T.minTempOffset - global; // ≤ 0 while the global offset is above its own floor
    if (local < floor) local = floor < 0 ? floor : 0;
  }
  return base + local;
}

// ---------------------------------------------------------------- immediate effects

function blightArea(sim: Simulation, d: Disaster): void {
  const w = sim.state.world;
  const I = d.intensity;
  forEachTile(sim, d.x, d.y, d.radius, (i, dist) => {
    const wt = edgeWeight(dist, d.radius);
    if (wt <= 0) return;
    const f = w.food[i] * (1 - wt * (0.95 + 0.05 * I));
    w.food[i] = f > 0 ? f : 0;
    w.fertility[i] *= 1 - T.blightSoil * I * wt;
    w.baseFertility[i] *= 1 - T.blightSoilForGood * I * wt;
  });
}

function bloomArea(sim: Simulation, d: Disaster): void {
  const w = sim.state.world;
  forEachTile(sim, d.x, d.y, d.radius, (i, dist) => {
    const wt = edgeWeight(dist, d.radius);
    if (wt <= 0) return;
    const cap = tileCapacity(sim, i);
    if (!(cap > 0)) return;
    const target = cap * wt;
    if (!(w.food[i] >= target)) w.food[i] = target;
  });
}

/** Chance of a creature without immunity to catch the plague when it breaks out in its area (see plagueGlobalShare). */
function catchChance(d: Force): number {
  return (T.plagueCatchMin + T.plagueCatchGain * d.intensity) * (d.radius > 0 ? 1 : T.plagueGlobalShare);
}

/** Infect agents in the area (whole map: a random share of all). Returns the number infected. */
function plagueOutbreak(sim: Simulation, d: Disaster): number {
  const v = d.intensity * configVirulence(sim);
  if (!(v > 0)) return 0;
  const rng = sim.rng;
  const agents = sim.state.agents;
  let n = 0;
  if (d.radius <= 0) {
    const cands: Agent[] = [];
    let alive = 0;
    for (const a of agents) {
      if (!a.alive) continue;
      alive++;
      if (a.infection <= 0 && !(a.immuneTicks > 0)) cands.push(a);
    }
    const k = Math.min(cands.length, Math.max(T.plagueGlobalMin, Math.round(alive * catchChance(d))));
    for (let i = 0; i < k; i++) {
      const j = i + rng.int(cands.length - i);
      const t = cands[j];
      cands[j] = cands[i];
      cands[i] = t;
      if (infect(sim, t, v)) n++;
    }
    return n;
  }
  const p0 = catchChance(d);
  let nearest: Agent | null = null;
  let nearestD2 = Infinity;
  const r2 = d.radius * d.radius;
  for (const a of agents) {
    if (!a.alive || a.infection > 0 || a.immuneTicks > 0) continue;
    const dx = a.x - d.x;
    const dy = a.y - d.y;
    const d2 = dx * dx + dy * dy;
    if (d2 > r2) continue;
    if (d2 < nearestD2) {
      nearestD2 = d2;
      nearest = a;
    }
    if (rng.next() < p0 * (1 - 0.5 * immunityOf(a)) && infect(sim, a, v)) n++;
  }
  // A plague dropped on a group always takes hold somewhere.
  if (n === 0 && nearest && infect(sim, nearest, v)) n++;
  return n;
}

/** Share of its stored food that a camp in the lethal core of a meteor loses. */
function storeLoss(intensity: number): number {
  return clamp(T.meteorStoreLoss * (1 + intensity), 0, 1);
}

/** Kills, injuries, danger memories, burned camp stores and crater. Returns [killed, injured, food burned]. */
function meteorImpact(sim: Simulation, d: Disaster): [number, number, number] {
  const s = sim.state;
  const w = s.world;
  const r = d.radius;
  const I = d.intensity;
  const killR = r * clamp(T.meteorCoreMin + T.meteorCoreGain * I, 0, 1);
  const blastR = Math.max(killR + 1e-6, r * T.meteorBlastFrac);
  const r2 = blastR * blastR;
  const k2 = killR * killR;
  const warn2 = Math.max(4 * r * r, r2);
  const blastFrac = T.meteorBlastMin + T.meteorBlastGain * I;
  const victims: Agent[] = [];
  let injured = 0;
  for (const a of s.agents) {
    if (!a.alive) continue;
    const dx = a.x - d.x;
    const dy = a.y - d.y;
    const d2 = dx * dx + dy * dy;
    if (d2 > warn2) continue;
    if (d2 <= k2) {
      victims.push(a);
      continue;
    }
    if (d2 <= r2) {
      const fall = clamp(1 - (Math.sqrt(d2) - killR) / Math.max(1e-6, blastR - killR), 0, 1);
      const maxH = a.traits.maxHealth > 0 ? a.traits.maxHealth : 100;
      a.health -= maxH * blastFrac * fall;
      if (!(a.health > 0)) {
        victims.push(a);
        continue;
      }
      injured++;
      pushHistory(sim, a, 'Survived a meteor strike');
    }
    addDanger(a, d.x, d.y, 1, s.tick);
  }
  // Kill after the scan: outside a tick killAgent compacts s.agents immediately.
  for (const v of victims) sim.killAgent(v, 'disaster');

  // A camp hit by it loses its store: half to all of it (by strength) inside the core, less out to the blast edge.
  let burned = 0;
  for (const t of s.tribes) {
    if (t.extinctTick !== -1 || !(t.stockpile > 0)) continue;
    const dist = Math.hypot(t.homeX - d.x, t.homeY - d.y);
    if (!(dist < blastR)) continue;
    const loss = t.stockpile * storeLoss(I) * (dist <= killR ? 1 : (blastR - dist) / (blastR - killR));
    t.stockpile -= loss;
    burned += loss;
  }

  // Crater: rock core, sand rim, scorched surroundings. Water is left as water.
  let changed = false;
  let navChanged = false; // a wall blasted into rock/sand becomes walkable
  const core = r * 0.3;
  const rim = r * 0.55;
  forEachTile(sim, d.x, d.y, r, (i, dist) => {
    const t = w.terrain[i];
    const wet = t === TERRAIN.DeepWater || t === TERRAIN.Water;
    if (dist <= rim) {
      w.food[i] = 0;
      if (dist <= core) {
        if (!wet && t !== TERRAIN.Rock) {
          if (!TERRAIN_INFO[t as TerrainType].passable) navChanged = true;
          w.terrain[i] = TERRAIN.Rock;
          changed = true;
        }
        w.fertility[i] *= 0.1;
      } else {
        if (!wet && t !== TERRAIN.Rock && t !== TERRAIN.Sand) {
          if (!TERRAIN_INFO[t as TerrainType].passable) navChanged = true;
          w.terrain[i] = TERRAIN.Sand;
          changed = true;
        }
        w.fertility[i] *= 0.3;
      }
    } else {
      const k = I * (1 - dist / r);
      const f = w.food[i] * (1 - 0.8 * k);
      w.food[i] = f > 0 ? f : 0;
      w.fertility[i] *= 1 - 0.5 * k;
    }
  });
  const ci = sim.tileIndex(sim.clampX(d.x), sim.clampY(d.y));
  if (ci >= 0) {
    const t = w.terrain[ci];
    if (t !== TERRAIN.DeepWater && t !== TERRAIN.Water && t !== TERRAIN.Rock) {
      if (!TERRAIN_INFO[t as TerrainType].passable) navChanged = true;
      w.terrain[ci] = TERRAIN.Rock;
      changed = true;
    }
    w.food[ci] = 0;
  }
  if (changed) w.terrainVersion++;
  if (navChanged) w.navVersion = (w.navVersion ?? 0) + 1;
  return [victims.length, injured, Math.round(burned)];
}

function article(d: Disaster, noun: string): string {
  const adj = d.intensity >= 0.8 ? 'severe ' : d.intensity < 0.5 ? 'mild ' : '';
  return `A ${adj}${noun}`;
}

/** Who started a disaster: the user (an intervention), or the world (random, or a scenario script). */
export type DisasterOrigin = 'user' | 'world';

/** Rough compass name of a map position: "north-west", "east", "centre", … */
function placeName(sim: Simulation, x: number, y: number): string {
  const fx = sim.worldW > 0 ? x / sim.worldW : 0.5;
  const fy = sim.worldH > 0 ? y / sim.worldH : 0.5;
  const ns = fy < 1 / 3 ? 'north' : fy > 2 / 3 ? 'south' : '';
  const ew = fx < 1 / 3 ? 'west' : fx > 2 / 3 ? 'east' : '';
  return ns && ew ? `${ns}-${ew}` : ns || ew || 'centre';
}

/** Where a disaster is, for the event log: " across the whole world" or " in the north-west (radius 80 units)". */
function areaText(sim: Simulation, d: Disaster): string {
  return d.radius <= 0 ? ' across the whole world' : ` in the ${placeName(sim, d.x, d.y)} (radius ${Math.round(d.radius)} units)`;
}

/**
 * The single start entry of a disaster: what happened, where (area), and its immediate effect. A scheduled
 * scenario event's note replaces the generic opening (sim.scriptNote is consumed, so the scenario does not
 * log it again); a disaster the user started says so.
 */
function startText(sim: Simulation, d: Disaster, origin: DisasterOrigin, noun: string, effect: string): string {
  const where = areaText(sim, d);
  const note = sim.scriptNote;
  if (note) {
    sim.scriptNote = null;
    const n = note.trim();
    const size = d.radius > 0 ? ` (radius ${Math.round(d.radius)} units)` : '';
    const head = /[.!?]$/.test(n) ? `${n.slice(0, -1)}${size}${n.slice(-1)}` : `${n}${size}.`;
    return `${head} ${effect}`;
  }
  if (origin === 'user') return `You started ${article(d, noun).replace(/^A /, 'a ')}${where}. ${effect}`;
  return `${article(d, noun)} begins${where}. ${effect}`;
}

function applyImmediate(sim: Simulation, d: Disaster, origin: DisasterOrigin): void {
  const at = { x: d.x, y: d.y };
  const big = d.radius <= 0 || d.radius >= 250 || d.intensity >= 0.85;
  const scripted = sim.scriptNote !== null;
  const sev = big || scripted ? 'major' : 'bad';
  switch (d.kind) {
    case 'drought':
      sim.log('disaster', sev, startText(sim, d, origin, 'drought', `Plant regrowth is down ${Math.round(90 * d.intensity)}%.`), at);
      break;
    case 'blight':
      blightArea(sim, d);
      sim.log('disaster', sev, startText(sim, d, origin, 'blight', 'It destroys standing food and damages the soil.'), at);
      break;
    case 'bloom': {
      bloomArea(sim, d);
      const effect = 'The land fills with food and plants regrow faster.';
      const where = areaText(sim, d);
      const msg = scripted ? startText(sim, d, origin, 'abundance', effect) : origin === 'user' ? `You started an abundance${where}. ${effect}` : `Abundance begins${where}. ${effect}`;
      sim.log('disaster', scripted ? 'major' : 'good', msg, at);
      break;
    }
    case 'plague': {
      const n = plagueOutbreak(sim, d);
      d.infected = n;
      const v = Math.min(1, d.intensity * configVirulence(sim));
      const effect = n > 0 ? `${n} infected (virulence ${v.toFixed(2)}).` : 'It infects no one.';
      const where = areaText(sim, d);
      const msg = scripted
        ? startText(sim, d, origin, 'plague', effect)
        : origin === 'user'
          ? `You started a plague${where}: ${n > 0 ? effect : 'it infects no one.'}`
          : n > 0
            ? `Plague outbreak${where}: ${effect}`
            : `A plague outbreak${where} infects no one.`;
      sim.log('disease', scripted ? 'major' : n > 0 ? (n >= 20 || d.radius <= 0 ? 'major' : 'bad') : 'info', msg, at);
      break;
    }
    case 'meteor': {
      const [killed, injured, burned] = meteorImpact(sim, d);
      d.deaths = killed;
      d.killed = killed;
      d.injured = injured;
      const effect = `${killed} killed, ${injured} injured.${burned > 0 ? ` ${burned} food stored at a camp burned.` : ''}`;
      const where = areaText(sim, d);
      const msg = scripted ? startText(sim, d, origin, 'meteor strike', effect) : origin === 'user' ? `You dropped a meteor${where}: ${effect}` : `Meteor strike${where}: ${effect}`;
      sim.log('disaster', 'major', msg, at);
      break;
    }
    case 'coldsnap':
      sim.log('disaster', sev, startText(sim, d, origin, 'cold snap', `Temperatures drop by ${Math.round(coldMagnitude(d) * d.intensity)}°C.`), at);
      break;
  }
}

/** Death causes a disaster is held to account for in its end entry (the meteor counts its own kills). */
function deathCauseOf(kind: DisasterKind): DeathCause | null {
  return kind === 'plague' ? 'disease' : kind === 'drought' || kind === 'blight' || kind === 'coldsnap' ? 'starvation' : null;
}

/**
 * Called by Simulation.killAgent: count the death against every active disaster of the matching kind whose
 * area holds the agent (starvation for droughts, blights and cold snaps; disease for plagues).
 */
export function noteDisasterDeath(sim: Simulation, a: Agent, cause: DeathCause): void {
  const list = sim.state.disasters;
  if (!Array.isArray(list) || list.length === 0) return;
  for (const d of list) {
    if (!d.active || deathCauseOf(d.kind) !== cause || !inside(d, a.x, a.y)) continue;
    d.deaths = deathsOf(d) + 1;
  }
}

/** A disaster's death count (0 when missing or invalid, e.g. from an older save). */
function deathsOf(d: Disaster): number {
  const n = d.deaths;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** The single end entry: the disaster is over, and what it cost. */
function logEnd(sim: Simulation, d: Disaster): void {
  const at = { x: d.x, y: d.y };
  const n = deathsOf(d);
  const where = d.radius <= 0 ? '' : ` in the ${placeName(sim, d.x, d.y)}`;
  const span = d.radius <= 0 ? 'while it lasted' : 'in the area while it lasted';
  const starved = n > 0 ? ` ${n === 1 ? '1 creature' : `${n} creatures`} starved ${span}.` : ` No one starved ${span}.`;
  const sev = n >= 10 ? 'bad' : 'good';
  switch (d.kind) {
    case 'drought':
      sim.log('disaster', sev, `The drought${where} is over. Plant regrowth is back to normal.${starved}`, at);
      break;
    case 'blight':
      sim.log('disaster', sev, `The blight${where} is over. The soil starts to recover.${starved}`, at);
      break;
    case 'bloom':
      sim.log('disaster', 'info', `The abundance${where} is over.`, at);
      break;
    case 'coldsnap':
      sim.log('disaster', sev, `The cold snap${where} is over. Temperatures rise again.${starved}`, at);
      break;
    case 'plague':
      if (d.radius > 0) {
        const died = n > 0 ? ` ${n === 1 ? '1 creature' : `${n} creatures`} died of disease in the area while it lasted.` : ' No one died of disease in the area.';
        sim.log('disease', n >= 10 ? 'bad' : 'info', `The plague area${where} is no longer contagious.${died}`, at);
      }
      break;
    default:
      break;
  }
}

/** Keep the disaster list bounded: drop the oldest finished ones first, then the oldest active. */
function enforceCap(list: Disaster[]): void {
  while (list.length > T.maxDisasters) {
    let idx = list.findIndex((d) => !d.active);
    if (idx < 0) idx = 0;
    list.splice(idx, 1);
  }
}

// ---------------------------------------------------------------- public API

/**
 * Start a disaster (from interventions, scenarios or random events). radius <= 0 = global.
 * Inputs are clamped: intensity 0.05..1, duration 1 tick..60 days; meteors are always
 * local (default radius 100, max 400) and last 60 ticks (impact effects are immediate).
 */
export function startDisaster(
  sim: Simulation,
  kind: DisasterKind,
  x: number,
  y: number,
  radius: number,
  intensity: number,
  duration: number,
  origin: DisasterOrigin = 'world',
): Disaster {
  const s = sim.state;
  if (!Array.isArray(s.disasters)) s.disasters = [];
  if (!DISASTER_KINDS.includes(kind)) kind = 'drought';
  if (!(s.nextDisasterId >= 1)) s.nextDisasterId = 1 + s.disasters.reduce((m, d) => Math.max(m, d.id), 0);
  const ts = s.world.tileSize;
  const cx = Number.isFinite(x) ? clamp(x, 0, sim.worldW) : sim.worldW / 2;
  const cy = Number.isFinite(y) ? clamp(y, 0, sim.worldH) : sim.worldH / 2;
  let r = Number.isFinite(radius) && radius > 0 ? clamp(radius, ts, Math.hypot(sim.worldW, sim.worldH)) : 0;
  if (kind === 'meteor') r = r > 0 ? clamp(r, 2 * ts, 400) : 100;
  const I = Number.isFinite(intensity) ? clamp(intensity, 0.05, 1) : 0.6;
  const dayLen = dayLength(sim);
  let dur = Number.isFinite(duration) ? Math.round(clamp(duration, 1, 60 * dayLen)) : 2 * dayLen;
  if (kind === 'meteor') dur = T.meteorDuration;

  const d: Disaster = { id: s.nextDisasterId++, kind, x: cx, y: cy, radius: r, startTick: s.tick, duration: dur, intensity: I, active: true };
  s.disasters.push(d);
  enforceCap(s.disasters);
  applyImmediate(sim, d, origin);
  refreshClimate(sim);
  s.env.tempOffset = coldOffset(sim, s.tick);
  return d;
}

/** Progress active disasters, maintain world.climateMod / env.tempOffset, spawn random disasters. */
export function updateDisasters(sim: Simulation): void {
  const s = sim.state;
  if (!Array.isArray(s.disasters)) s.disasters = [];
  const list = s.disasters;
  const tick = s.tick;

  // 1. expire finished disasters; drop them after the render fade-out window
  let w = 0;
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (d.active && tick >= d.startTick + d.duration) {
      d.active = false;
      logEnd(sim, d);
    }
    if (d.active || tick - (d.startTick + d.duration) < T.fadeTicks) list[w++] = d;
  }
  list.length = w;

  // 2. random disasters
  maybeRandomDisaster(sim);

  // 3. ongoing effects: plague areas stay contagious, plants wither
  plagueReservoirs(sim);
  witherPlants(sim);

  // 4. regrowth modifiers (only when the active set changes, or periodically for fade-outs)
  const sig = climateSignature(list);
  const cached = climateCache.get(sim);
  if (cached === undefined || cached !== sig || (sig !== '' && tick % T.climateInterval === 0)) refreshClimate(sim);

  // 5. temperature
  s.env.tempOffset = coldOffset(sim, tick);
}

function plagueReservoirs(sim: Simulation): void {
  const s = sim.state;
  const cfgV = configVirulence(sim);
  if (cfgV <= 0) return;
  for (const d of s.disasters) {
    if (!d.active || d.kind !== 'plague') continue;
    const age = s.tick - d.startTick;
    if (age <= 0 || age % T.reservoirInterval !== 0) continue;
    const p = T.plagueReservoir * d.intensity * (d.radius > 0 ? 1 : T.plagueGlobalShare);
    const v = d.intensity * cfgV;
    const r2 = d.radius * d.radius;
    for (const a of s.agents) {
      if (!a.alive || a.infection > 0 || a.immuneTicks > 0) continue;
      const dx = a.x - d.x;
      const dy = a.y - d.y;
      if (r2 > 0 && dx * dx + dy * dy > r2) continue;
      if (sim.rng.next() < p * (1 - 0.8 * immunityOf(a))) infect(sim, a, v);
    }
  }
}

function pickKind(u: number): DisasterKind {
  let total = 0;
  for (const [, wgt] of T.randomWeights) total += wgt;
  let acc = 0;
  for (const [kind, wgt] of T.randomWeights) {
    acc += wgt / total;
    if (u < acc) return kind;
  }
  return T.randomWeights[T.randomWeights.length - 1][0];
}

/** Half the time near a random agent (disasters hit where life is), otherwise a random land tile. */
function pickLocation(sim: Simulation, radius: number, rng: Rng): { x: number; y: number } {
  const agents = sim.state.agents;
  if (agents.length > 0 && rng.next() < 0.5) {
    const a = agents[rng.int(agents.length)];
    const ang = rng.next() * Math.PI * 2;
    const off = rng.next() * Math.max(20, radius) * 0.4;
    // an agent killed earlier this tick stays listed until the end-of-tick flush: never centre on it
    if (a.alive) return { x: sim.clampX(a.x + Math.cos(ang) * off), y: sim.clampY(a.y + Math.sin(ang) * off) };
  }
  let x = sim.worldW / 2;
  let y = sim.worldH / 2;
  for (let k = 0; k < 12; k++) {
    x = rng.next() * sim.worldW;
    y = rng.next() * sim.worldH;
    const t = sim.terrainAt(x, y);
    if (t !== -1 && t !== TERRAIN.DeepWater && t !== TERRAIN.Water && t !== TERRAIN.Wall) break;
  }
  return { x, y };
}

/**
 * Random disasters draw only from sim.disasterRng, and always the same amount per tick: one draw to
 * decide whether one starts, and when one does, one more that seeds a private generator for all of its
 * details. So the schedule of a seed (when, which kind, how big, how strong, how long) does not depend
 * on anything the agents or the user do; only the place of one that strikes near an agent follows
 * where the agents are.
 */
function maybeRandomDisaster(sim: Simulation): void {
  const rate = sim.config.disasterRate;
  if (!(rate > 0)) return;
  const dayLen = dayLength(sim);
  const stream = sim.disasterRng;
  if (stream.next() >= Math.min(1, (rate * T.randomPerDay) / dayLen)) return;
  const rng = new Rng(stream.nextU32(), DISASTER_DETAIL_SALT);
  let active = 0;
  for (const d of sim.state.disasters) if (d.active) active++;
  if (active >= T.randomMaxActive) return;
  const kind = pickKind(rng.next());
  const [r0, r1] = kind === 'meteor' ? T.randomMeteorRadius : T.randomRadius;
  let radius = rng.range(r0, r1);
  if (kind === 'coldsnap' && rng.next() < T.randomGlobalColdsnap) radius = 0;
  const [i0, i1] = kind === 'drought' || kind === 'blight' || kind === 'coldsnap' ? T.randomHunger : T.randomIntensity;
  const intensity = rng.range(i0, i1);
  const duration = Math.round(rng.range(T.randomDays[0], T.randomDays[1]) * dayLen);
  const pos = pickLocation(sim, radius, rng);
  startDisaster(sim, kind, pos.x, pos.y, radius, intensity, duration);
}

/**
 * The most relevant active disaster covering (x,y), or null. Local disasters take
 * precedence over global ones, then higher intensity. (For the UI and agent brains.)
 */
export function activeDisasterAt(sim: Simulation, x: number, y: number): Disaster | null {
  let best: Disaster | null = null;
  let bestScore = -Infinity;
  for (const d of sim.state.disasters) {
    if (!d.active || !inside(d, x, y)) continue;
    const score = d.intensity + (d.radius > 0 ? 2 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

/** Fraction 0..1 of the disaster's lifetime elapsed (≥ 1 once finished) — handy for rendering. */
export function disasterProgress(sim: Simulation, d: Disaster): number {
  return d.duration > 0 ? Math.max(0, (sim.state.tick - d.startTick) / d.duration) : 1;
}

