// OWNER: Social Systems agent.
/**
 * Social systems: relationships, attitudes, combat, food sharing, tribe stockpiles and the
 * periodic group dynamics (tribe formation / joining / leaving / fission / extinction, camp
 * drift, inter-tribe diplomacy, territory map, emergent roles).
 *
 * The brain decides WHEN to attack / share / deposit / withdraw / socialise; this module
 * implements the mechanics. `updateSocial` runs once per tick (after all agents acted) and
 * staggers its heavy work:
 *   - every tick ........ O(n) scan: forget agents that died this tick, population skill means
 *   - per agent / 60 t .. ((tick + id) % 60 === 0) relationship decay + pruning, skill decay,
 *                         role assignment, familiarity bonding, join / found / leave decisions
 *   - every 30 ticks .... tribe recount (members, roles, mean genes), extinction, stockpile
 *                         spoilage, camp drift, diplomacy drift + events, fission
 *   - every 120 ticks ... territory map (influence discs) + border friction between tribes
 *
 * Group dynamics (tuned for roughly 5–15 living tribes per 1000 agents, sizes ≈10–120): a band needs
 * founder + foundMinCompanions willing members; tribes split above fissionSize (or when a sizeable
 * share lives far from camp) into daughters that inherit the parent's diplomacy and part as friends;
 * members of dwindling bands drift into larger, liked neighbours.
 * Conflict: combat (attack), theft (steal — loot respects carryCapacity), raids on the stockpile of a
 * tribe at war (raidStockpile). Each incident shifts tribe relations with diminishing returns
 * (hostilitySink) and weighted by tribe size (actWeight), so wars track how often two peoples clash
 * and cool down via relDrift once contact stops. Old rivals (a scenario's `rivalries`, passed on to daughter
 * tribes; state.diplomacy.rivals) cool down much more slowly (rivalDrift) until they make peace. Members away
 * on a raid (brain.ts raid treks) neither pull the camp nor count toward fission.
 *
 * Determinism: randomness only via sim.rng, iteration in array order. The per-simulation cache
 * below only holds scratch buffers and log de-duplication sets — never anything that feeds back
 * into simulation state, so save/load replays identically (raid logs are de-duplicated from the
 * persisted event log itself).
 */
import type { Simulation } from './simulation';
import { LIMITS, MAX_TRIBE_ID, TERRAIN_INFO } from './constants';
import { addHistory, growthFactor, isAdult } from './lifecycle';
import { daysText, listText, numberWord } from './logtext';
import { foundedBy, haveMet, markSplit, ofWeight, rootOf, sameRoot, tellBeats, tellDeath, tellEnds, tellKills, tellMeeting, toldKilled, toldOf, type Ended } from './beats';
import { noteEnd, noteJoin, noteKill, noteLeave, notePeace, noteWar } from './tribeBooks';
import {
  G,
  GENE_COUNT,
  NONE,
  TERRAIN_COUNT,
  type Agent,
  type AgentId,
  type Relationship,
  type Role,
  type TerrainType,
  type Tribe,
  type TribeId,
} from './types';

// ------------------------------------------------------------------ tuning

/** Tunable constants (exported read-only so brain / UI / tests can align with them). */
export const SOCIAL_TUNING = {
  // scheduling (ticks)
  agentPeriod: 60,
  tribePeriod: 30,
  territoryPeriod: 120,
  // attitudes
  /** Personal affinity below which a treats b as an enemy (grudge). */
  grudge: -0.3,
  /** Personal affinity above which a treats b as a friend. */
  friend: 0.3,
  /** Tribe relation below which members of two tribes are hostile. */
  warHostile: -0.35,
  /** Tribe relation above which members of two tribes are friendly. */
  allyFriendly: 0.5,
  /** Diplomacy event thresholds (with hysteresis). */
  warDeclare: -0.5,
  peace: -0.1,
  alliance: 0.6,
  allianceEnd: 0.3,
  // combat
  /** Damage per exchange = baseDamage × combat power × random(0.6..1.4) × bias (brain strikes every ~15 ticks). */
  baseDamage: 16,
  /** Stamina a blow costs the one who strikes it. Running after somebody costs what running costs, no more. */
  blowEnergy: 0.06,
  /** Food in the body of a creature killed in a fight, per unit of its size (an average adult: about 1). The killer eats it. */
  bodyFood: 60,
  /** Defender's counter-blow as a fraction of a full hit. */
  retaliation: 0.5,
  /** Each nearby defending tribe-mate / kin adds this fraction of a full hit. */
  helperHit: 0.35,
  maxHelpers: 3,
  groupDefenseRadius: 25,
  /** Affinity change of the defender (and its kin) toward the attacker per incident. */
  attackGrudge: -0.4,
  helperGrudge: -0.25,
  /** Exchanges between the same pair closer than this (ticks) count as one incident. */
  incidentGap: 60,
  tribeIncident: -0.05,
  tribeKill: -0.1,
  // sharing
  giftAffinityReceiver: 0.15,
  giftAffinityGiver: 0.05,
  /** Max tribe-relation gain of a cross-tribe gift (scaled by size up to 20 food, diminishing toward +1). */
  giftRelation: 0.008,
  // relationships (per agent update, i.e. every agentPeriod ticks)
  nonKinDecay: 0.97,
  kinDecay: 0.99,
  /** Weak non-kin ties untouched for this long are forgotten. */
  forgetAfter: 1200,
  skillDecay: 0.992,
  neighbourRadius: 40,
  bondRadius: 30,
  bondDelta: 0.01,
  bondMax: 4,
  // tribes
  foundSociability: 0.45,
  /** Fallback founding companions need at least this much familiarity (otherwise affinity > 0.2 or kin). */
  foundFamiliarity: 0.05,
  /** A band needs at least this many willing companions besides the founder (no 3-person "tribes"). */
  foundMinCompanions: 4,
  foundProb: 0.1,
  joinProb: 0.4,
  /** Nearby-tribe attraction needed to join (neutral member 0.3, friend / kin 1, grudge -2). */
  joinScore: 0.6,
  /**
   * Members of tribes this small drift into a strongly liked, larger neighbouring tribe. Kept at a remnant
   * size with a real liking (≈ 2 friends, or 7 tolerated neighbours): at 12 / 1.2 a fresh band of 10 (the
   * predators preset's day-6 "Second Pack") dissolved into the prey tribes it was hunting, with no
   * measurable effect on how many tribes form.
   */
  assimilateBelow: 5,
  assimilateScore: 2,
  maxFounding: 14,
  /** Spontaneous founding stops at this many living tribes; fission may go up to maxLivingTribes. */
  maxFoundedTribes: 16,
  maxLivingTribes: 24,
  leaveSociability: 0.35,
  /** Deposit / withdraw range around the camp (world units). */
  campRadius: 24,
  /** Stockpile spoilage per tick (fraction). */
  stockSpoil: 0.0003,
  stockPerMember: 40,
  stockBase: 200,
  /** Only members within this distance pull the camp. */
  campPull: 300,
  campStep: 6,
  extinctGrace: 10,
  /** Tribes above this size split; smaller ones only when stretched (fissionStretch of them beyond fissionFar). */
  fissionSize: 120,
  fissionFar: 280,
  fissionStretch: 0.35,
  fissionMinAge: 900,
  fissionMinMembers: 40,
  /** Smallest faction that can leave to found a daughter tribe. */
  fissionMinFaction: 10,
  // raids (brain sends members of tribes at war to plunder the enemy camp)
  /** Fraction of the enemy stockpile one raider can grab per raid (also limited by carry capacity). */
  raidShare: 0.25,
  /** Tribe-relation change per successful raid (both directions). */
  raidIncident: -0.04,
  /** Inter-tribe relations decay toward 0 by this factor every tribePeriod. */
  relDrift: 0.985,
  /**
   * Relations between old rivals (a scenario's `rivalries`, inherited by daughter tribes) decay by this factor
   * instead: a half-life of about 11.5 days against relDrift's 1.5, so a war between rivals kept apart by a
   * river lasts long enough for raiding parties to cross (from -0.6 it takes about 9 days without contact to
   * fall out of war).
   */
  rivalDrift: 0.997,
  /** Starting relation of a daughter tribe and its parent (fission in good times): friendly for ≈1 day of relDrift. */
  sisterRelation: 0.75,
  // territory
  territoryRadius: 6, // tiles
  territoryMin: 0.35,
  campInfluence: 2,
  /** Relation loss per contested tile per territory pass (× scarcity, aggression). */
  borderFriction: 0.0006,
  /** Contested tiles counted per tribe pair (caps friction for long shared borders). */
  borderCap: 40,
  // roles
  roleMin: 0.08,
} as const;

const K = SOCIAL_TUNING;
/** Max distance from a tribe's camp for depositFood / withdrawFood (world units). */
export const CAMP_RADIUS = K.campRadius;

/** Food an agent can carry per unit of body size (gathering, loot, gifts that overflow the stomach). */
export const CARRY_PER_SIZE = 25;

/** How much food an agent can carry (besides its stomach). Every path that adds to `carried` respects it. */
export function carryCapacity(a: Agent): number {
  const c = CARRY_PER_SIZE * a.traits.size;
  return Number.isFinite(c) && c > 0 ? c : 0;
}

const ROLES: Role[] = ['none', 'forager', 'warrior', 'caretaker', 'explorer'];
const PASSABLE = new Uint8Array(TERRAIN_COUNT);
for (let i = 0; i < TERRAIN_COUNT; i++) PASSABLE[i] = TERRAIN_INFO[i as TerrainType].passable ? 1 : 0;

// ------------------------------------------------------------------ per-simulation cache

interface Group {
  list: Agent[];
  genes: Float64Array;
  foodFrac: number;
  scarcity: number;
}

/** Set-like view over one of the saved state.diplomacy key lists. */
interface KeySet {
  has(k: number): boolean;
  add(k: number): void;
  delete(k: number): void;
}

type DiplomacyField = 'wars' | 'alliances' | 'feuds';

/**
 * The diplomacy log bookkeeping lives in SimState (saved), so a loaded run announces wars, alliances and
 * first blood exactly as the original would. Older saves without it rebuild wars/alliances from relations.
 */
function diplomacyOf(sim: Simulation): NonNullable<Simulation['state']['diplomacy']> {
  let d = sim.state.diplomacy;
  if (d) return d;
  d = { wars: [], alliances: [], feuds: [] };
  const tribes = sim.state.tribes;
  for (const t of tribes) {
    if (t.extinctTick !== -1) continue;
    for (const o of tribes) {
      if (o.id <= t.id || o.extinctTick !== -1) continue;
      const m = meanRelation(t, o);
      if (m < K.warDeclare) d.wars.push(pairKey(t.id, o.id));
      if (m > K.alliance) d.alliances.push(pairKey(t.id, o.id));
    }
  }
  sim.state.diplomacy = d;
  return d;
}

function keySet(sim: Simulation, field: DiplomacyField): KeySet {
  return {
    has: (k) => diplomacyOf(sim)[field].includes(k),
    add: (k) => {
      const arr = diplomacyOf(sim)[field];
      if (!arr.includes(k)) arr.push(k);
    },
    delete: (k) => {
      const arr = diplomacyOf(sim)[field];
      const i = arr.indexOf(k);
      if (i >= 0) arr.splice(i, 1);
    },
  };
}

interface SocialCache {
  /** Pairs of tribes currently at war / allied (log hysteresis only) — backed by state.diplomacy. */
  wars: KeySet;
  alliances: KeySet;
  /** Pairs of peoples (beats.ts, rootOf) of which the first killing was logged — backed by state.diplomacy. */
  feuds: KeySet;
  /** Members per living tribe — rebuilt by every tribe pass and only used within it. */
  groups: Map<TribeId, Group>;
  meanForage: number;
  meanCombat: number;
  meanSocial: number;
  meanMove: number;
  // territory scratch
  tiles: number;
  acc: Float32Array;
  best: Float32Array;
  second: Float32Array;
  bestT: Int32Array;
  secondT: Int32Array;
  mark: Int32Array;
  touched: Int32Array;
  markId: number;
  falloff: Float32Array;
}

const caches = new WeakMap<Simulation, SocialCache>();

function cacheOf(sim: Simulation): SocialCache {
  let c = caches.get(sim);
  if (c) return c;
  const R = K.territoryRadius;
  const D = 2 * R + 1;
  const falloff = new Float32Array(D * D);
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      const d = Math.sqrt(dx * dx + dy * dy);
      falloff[(dy + R) * D + dx + R] = d <= R ? 1 - d / (R + 1) : 0;
    }
  }
  c = {
    wars: keySet(sim, 'wars'),
    alliances: keySet(sim, 'alliances'),
    feuds: keySet(sim, 'feuds'),
    groups: new Map(),
    meanForage: 0,
    meanCombat: 0,
    meanSocial: 0,
    meanMove: 0,
    tiles: 0,
    acc: new Float32Array(0),
    best: new Float32Array(0),
    second: new Float32Array(0),
    bestT: new Int32Array(0),
    secondT: new Int32Array(0),
    mark: new Int32Array(0),
    touched: new Int32Array(0),
    markId: 0,
    falloff,
  };
  caches.set(sim, c);
  return c;
}

// Module-level scratch arrays (never held across calls; attack() and updateSocial() use separate ones).
const helperScratch: Agent[] = [];
const nbrScratch: Agent[] = [];
const eligibleScratch: Agent[] = [];
const tribeScoreIds: number[] = [];
const tribeScores: number[] = [];

// ------------------------------------------------------------------ small helpers

function clampAff(v: number): number {
  return v > 1 ? 1 : v < -1 ? -1 : v === v ? v : 0;
}

function clamp01(v: number): number {
  return v > 1 ? 1 : v > 0 ? v : 0;
}

function pairKey(a: number, b: number): number {
  return a < b ? a * 1048576 + b : b * 1048576 + a;
}

/**
 * The tribe's name inside a sentence: "the Varn-kin". Scenario names that already start with
 * "The" ("The Golden Realm") get a lower-case article too; cap() restores it at a sentence start.
 */
export function theTribe(t: Pick<Tribe, 'name'>): string {
  return /^the\s/i.test(t.name) ? `the ${t.name.slice(4)}` : `the ${t.name}`;
}

function the(t: Tribe): string {
  return theTribe(t);
}

function cap(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function meanRelation(a: Tribe, b: Tribe): number {
  return ((a.relations[b.id] ?? 0) + (b.relations[a.id] ?? 0)) / 2;
}

/**
 * Diminishing returns of hostility: each new incident between two tribes already at odds deepens the
 * enmity less (× √(1 + relation), at least `floor`). With relDrift pulling back toward 0, a war settles at
 * a depth set by how often the two sides actually clash (≈ -0.9 when they fight every few dozen ticks,
 * ≈ -0.6 at one clash per ~100 ticks) and cools down once contact stops, instead of staying pinned at -1.
 */
function hostilitySink(a: Tribe, b: Tribe, floor: number): number {
  const m = meanRelation(a, b);
  return m < 0 ? Math.max(floor, Math.sqrt(Math.max(0, 1 + m))) : 1;
}

/**
 * Weight of one member's act (a brawl, a raid) on relations between whole tribes: full for small bands,
 * √(base / members of the smaller tribe) for large ones (≥ min), so two big neighbouring peoples are not
 * driven into war by a handful of hungry individuals within an hour, while sustained fighting still is.
 */
function actWeight(a: Tribe, b: Tribe, base: number, min: number): number {
  const n = Math.max(1, Math.min(a.members, b.members));
  return Math.max(min, Math.min(1, Math.sqrt(base / n)));
}

function liveTribe(sim: Simulation, id: TribeId): Tribe | undefined {
  if (id === NONE) return undefined;
  const t = sim.getTribe(id);
  return t && t.extinctTick === -1 ? t : undefined;
}

/** True while the agent is on a raid (a trek of kind 'raid', brain.ts). */
function onRaid(a: Agent): boolean {
  const tk = a.trek;
  return tk !== undefined && tk.kind === 'raid';
}

function dist2(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

function learn(a: Agent, kind: 'forage' | 'combat' | 'social', rate: number): void {
  const v = clamp01(a.skills[kind]);
  a.skills[kind] = v + rate * (1 - v);
}

function coopMul(sim: Simulation): number {
  const c = sim.state.config.cooperationBias;
  return Number.isFinite(c) ? Math.max(0, Math.min(3, c)) : 1;
}

function aggMul(sim: Simulation): number {
  const c = sim.state.config.aggressionBias;
  return Number.isFinite(c) ? Math.max(0, Math.min(3, c)) : 1;
}

function removeRelationship(a: Agent, id: AgentId): void {
  const rs = a.relationships;
  for (let i = 0; i < rs.length; i++) {
    if (rs[i].id === id) {
      rs.splice(i, 1);
      return;
    }
  }
}

/** Index of the relationship to evict: dead partners first, then weakest non-kin |affinity| (oldest on ties). */
function weakestIndex(sim: Simulation, rs: Relationship[], allowKin: boolean): number {
  let idx = -1;
  let best = Infinity;
  for (let pass = 0; pass < 2 && idx < 0; pass++) {
    if (pass === 1 && !allowKin) break;
    for (let i = 0; i < rs.length; i++) {
      const r = rs[i];
      if (!sim.getAgent(r.id)) return i;
      if (pass === 0 ? r.kin !== 0 : r.kin === 0) continue;
      const score = Math.abs(r.affinity) + r.lastTick * 1e-9;
      if (score < best) {
        best = score;
        idx = i;
      }
    }
  }
  return idx;
}

// ------------------------------------------------------------------ relationships

export function getRelationship(a: Agent, otherId: AgentId): Relationship | undefined {
  const rs = a.relationships;
  for (let i = 0; i < rs.length; i++) if (rs[i].id === otherId) return rs[i];
  return undefined;
}

/** Change a's feelings toward b by delta (creates the entry; evicts weakest when full). */
export function adjustRelationship(sim: Simulation, a: Agent, b: Agent, delta: number, kin: 0 | 1 | 2 = 0): void {
  if (a === b || a.id === b.id) return;
  const d = Number.isFinite(delta) ? delta : 0;
  const tick = sim.state.tick;
  let r = getRelationship(a, b.id);
  if (!r) {
    const rs = a.relationships;
    while (rs.length >= LIMITS.relationships) {
      const idx = weakestIndex(sim, rs, kin > 0);
      if (idx < 0) return; // full of kin and the newcomer is not kin: keep family
      rs.splice(idx, 1);
    }
    r = { id: b.id, affinity: 0, kin, lastTick: tick, interactions: 0 };
    rs.push(r);
  } else if (kin > 0 && (r.kin === 0 || kin < r.kin)) {
    r.kin = kin; // the kin flag is only ever strengthened, never cleared
  }
  r.affinity = clampAff(r.affinity + d);
  r.lastTick = tick;
  r.interactions++;
}

/** True when a would treat b as an enemy (tribal war, grudges, low affinity). r: a's entry about b, if the caller has it (null: none). */
export function isHostile(sim: Simulation, a: Agent, b: Agent, r: Relationship | null | undefined = getRelationship(a, b.id)): boolean {
  if (a === b) return false;
  if (r) {
    if (r.affinity < K.grudge) return true;
    if (r.kin > 0 || r.affinity > K.friend) return false;
  }
  if (a.tribeId !== NONE && b.tribeId !== NONE && a.tribeId !== b.tribeId) {
    const ta = sim.getTribe(a.tribeId);
    if (ta && (ta.relations[b.tribeId] ?? 0) < K.warHostile) return true;
  }
  return false;
}

/** True when a considers b friend/kin/tribe-mate. r: a's entry about b, if the caller has it (null: none). */
export function isFriendly(sim: Simulation, a: Agent, b: Agent, r: Relationship | null | undefined = getRelationship(a, b.id)): boolean {
  if (a === b) return true;
  if (r && r.affinity < K.grudge) return false; // a personal grudge overrides everything
  if (a.tribeId !== NONE && a.tribeId === b.tribeId) return true;
  if (r && (r.kin > 0 || r.affinity > K.friend)) return true;
  if (a.tribeId !== NONE && b.tribeId !== NONE) {
    const ta = sim.getTribe(a.tribeId);
    if (ta && (ta.relations[b.tribeId] ?? 0) > K.allyFriendly) return true;
  }
  return false;
}

/** Inter-tribe attitude (-1 war .. +1 allied); 1 for the same tribe, 0 when either is unaffiliated. */
export function tribeRelation(sim: Simulation, a: TribeId, b: TribeId): number {
  if (a === NONE || b === NONE) return 0;
  if (a === b) return 1;
  const t = sim.getTribe(a);
  return t ? (t.relations[b] ?? 0) : 0;
}

/** What changed the relations: the end of the sentence if it starts a war ("after Kru killed Hin"), and who it names. */
interface Reason {
  text: string;
  agents?: AgentId[];
}

/** Symmetrically shift the relations of two living tribes and log war / peace / alliance transitions. */
export function changeTribeRelation(sim: Simulation, ta: Tribe, tb: Tribe, delta: number, why?: Reason): void {
  if (ta === tb || ta.id === tb.id || !Number.isFinite(delta) || delta === 0) return;
  if (ta.extinctTick !== -1 || tb.extinctTick !== -1) return;
  diplomacyOf(sim); // first: built from the changed relations, it would take a war that starts now for an old one
  ta.relations[tb.id] = clampAff((ta.relations[tb.id] ?? 0) + delta);
  tb.relations[ta.id] = clampAff((tb.relations[ta.id] ?? 0) + delta);
  checkDiplomacy(sim, ta, tb, why);
}

/** True when the two tribes are old rivals (state.diplomacy.rivals). */
export function areRivals(sim: Simulation, a: TribeId, b: TribeId): boolean {
  const rv = sim.state.diplomacy?.rivals;
  return rv !== undefined && rv.length > 0 && rv.includes(pairKey(a, b));
}

function dropRival(sim: Simulation, key: number): void {
  const rv = sim.state.diplomacy?.rivals;
  if (!rv) return;
  const i = rv.indexOf(key);
  if (i >= 0) rv.splice(i, 1);
}

/**
 * Declare an old rivalry (scenario setup): both tribes start at `relation` toward each other, and their enmity
 * cools at rivalDrift instead of relDrift until it ends in peace. A relation below warDeclare is announced as a
 * war right away.
 */
export function declareRivalry(sim: Simulation, ta: Tribe, tb: Tribe, relation: number): void {
  if (ta === tb || ta.id === tb.id || ta.extinctTick !== -1 || tb.extinctTick !== -1 || !Number.isFinite(relation)) return;
  // the log bookkeeping must exist before the relations change, or it would be rebuilt from them and the war
  // would never be announced
  const d = diplomacyOf(sim);
  const rv = (d.rivals ??= []);
  const key = pairKey(ta.id, tb.id);
  if (!rv.includes(key)) rv.push(key);
  const v = clampAff(relation);
  ta.relations[tb.id] = v;
  tb.relations[ta.id] = v;
  checkDiplomacy(sim, ta, tb);
}

function checkDiplomacy(sim: Simulation, ta: Tribe, tb: Tribe, why?: Reason): void {
  const c = cacheOf(sim);
  const m = meanRelation(ta, tb);
  const key = pairKey(ta.id, tb.id);
  const where = { x: (ta.homeX + tb.homeX) / 2, y: (ta.homeY + tb.homeY) / 2, tribeId: ta.id, tribes: [tb.id] };
  if (!c.wars.has(key)) {
    if (m < K.warDeclare) {
      noteWar(sim, ta, tb);
      c.wars.add(key);
      haveMet(sim, ta, tb); // no "meet for the first time" after a war
      const kin = sameRoot(sim, ta, tb) ? ' They were one people once.' : '';
      sim.log('conflict', 'major', `War: ${the(ta)} and ${the(tb)} are now at war${why ? `, ${why.text}` : ''}.${kin}`, why?.agents ? { ...where, agents: why.agents } : where);
    }
  } else if (m > K.peace) {
    const toll = warText(sim, ta, tb);
    notePeace(sim, ta, tb);
    c.wars.delete(key);
    sim.log('conflict', 'good', `Peace: ${the(ta)} and ${the(tb)} have ended their war${toll}`, where);
  }
  // an old rivalry is settled once relations are back near neutral
  if (m > K.peace) dropRival(sim, key);
  if (!c.alliances.has(key)) {
    if (m > K.alliance) {
      c.alliances.add(key);
      sim.log('tribe', 'good', `Alliance: ${the(ta)} and ${the(tb)} have become allies.`, where);
    }
  } else if (m < K.allianceEnd) {
    c.alliances.delete(key);
    // that tribes which parted as friends go their own ways after some days is no news
    if (!sameRoot(sim, ta, tb)) sim.log('tribe', 'info', `The alliance between ${the(ta)} and ${the(tb)} has lapsed.`, where);
  }
}

/** The end of a peace entry, from the books: how long the war was, and how many each side has lost to the other so far. */
function warText(sim: Simulation, ta: Tribe, tb: Tribe): string {
  const o = ta.books?.others.find((x) => x.id === tb.id);
  const since = o?.wars[o.wars.length - 1]?.[0] ?? -1;
  if (!o || since < 0) return '.';
  const toll = o.killed + o.killedBy ? `${o.killedBy} of ${the(ta)} and ${o.killed} of ${the(tb)} have been killed by the other side so far` : 'Nobody was killed';
  return ` after ${daysText(sim.state.tick - since, sim.state.config.dayLength)}. ${toll}.`;
}

// ------------------------------------------------------------------ combat

/** Effective fighting power: strength × growth × (0.6 + skill) × health factor × stamina factor. */
export function combatPower(a: Agent): number {
  const t = a.traits;
  const hp = t.maxHealth > 0 ? clamp01(a.health / t.maxHealth) : 0;
  const p = t.strength * growthFactor(a) * (0.6 + clamp01(a.skills.combat)) * (0.5 + 0.5 * hp) * (0.75 + 0.25 * clamp01(a.energy));
  return Number.isFinite(p) && p > 0 ? p : 0.05;
}

function rememberDanger(a: Agent, x: number, y: number, value: number, tick: number): void {
  const mem = a.memory.danger;
  for (const m of mem) {
    if (dist2(m.x, m.y, x, y) < 24 * 24) {
      m.x = x;
      m.y = y;
      m.value = Math.max(m.value, value);
      m.tick = tick;
      return;
    }
  }
  while (mem.length >= LIMITS.dangerMemory) {
    let oldest = 0;
    for (let i = 1; i < mem.length; i++) if (mem[i].tick < mem[oldest].tick) oldest = i;
    mem.splice(oldest, 1);
  }
  mem.push({ x, y, value, tick });
}

/** Attacker takes a share of the defender's carried food (all of it on a kill, up to its carry capacity)
 *  and, when the defender is badly hurt or dead, stomach food (most of it on a kill). Theft only moves food;
 *  a kill is also a meal: the body itself is food. */
function steal(attacker: Agent, defender: Agent): void {
  const dead = !(defender.health > 0);
  const hp = dead ? 0 : clamp01(defender.health / defender.traits.maxHealth);
  // loot goes into the attacker's carry load, which is limited like any other load (carryCapacity)
  let carryRoom = Math.max(0, carryCapacity(attacker) - attacker.carried);
  if (defender.carried > 0 && carryRoom > 0) {
    const frac = dead ? 1 : (0.2 + 0.5 * (1 - hp)) * (0.6 + 0.4 * clamp01(attacker.traits.aggression));
    const take = Math.min(defender.carried * frac, carryRoom);
    defender.carried = Math.max(0, defender.carried - take);
    attacker.carried += take;
    carryRoom -= take;
  }
  const body = dead ? K.bodyFood * defender.traits.size * growthFactor(defender) : 0;
  if ((dead || hp < 0.3) && defender.food + body > 0) {
    const stomachRoom = Math.max(0, attacker.traits.maxFood - attacker.food);
    // a kill is eaten: the body and most of what was in its stomach, as much as the killer can eat and carry
    const loot = Math.min(defender.food * (dead ? 0.75 : 0.12), stomachRoom + carryRoom);
    const take = Math.min(loot + body, stomachRoom + carryRoom);
    if (take > 0) {
      defender.food = Math.max(0, defender.food - loot);
      const toStomach = Math.min(take, stomachRoom);
      attacker.food += toStomach;
      attacker.carried += take - toStomach;
      attacker.stats.foodEaten += toStomach;
    }
  }
}

/** "Hin", "Hin, founder of the Reeds": who was killed. The death of a founder is part of the same news. */
function fallenName(sim: Simulation, a: Agent): string {
  const t = foundedBy(sim, a);
  return `${a.name}${t ? `, founder of ${the(t)}` : ''}`;
}

function handleKill(sim: Simulation, killer: Agent, victim: Agent): void {
  if (!victim.alive) return;
  victim.health = 0;
  sim.killAgent(victim, 'combat');
  victim.lastAttackerId = killer.id; // (a bystander may have struck the last blow; the entry about the death names it)
  noteKill(sim, killer, victim);
  killer.stats.kills++;
  addHistory(sim, killer, `Killed ${victim.name}`);
  addHistory(sim, victim, `Killed by ${killer.name}`);
  const tk = liveTribe(sim, killer.tribeId);
  const tv = liveTribe(sim, victim.tribeId);
  // one entry for the first killing in this world, and for the first between any two peoples (not once more for every
  // tribe that splits off one of them): as the reason for the war when it starts one
  const told = toldOf(sim);
  const where = { x: victim.x, y: victim.y, agentId: killer.id, agents: [victim.id], ...(tk ? { tribeId: tk.id } : {}), ...(tv && tv !== tk ? { tribes: [tv.id] } : {}) };
  const first = !told.blood;
  told.blood = true;
  const of = (t: Tribe | undefined): string => (t ? ` of ${the(t)}` : '');
  const founded = foundedBy(sim, victim);
  const fallen = fallenName(sim, victim);
  if (tk && tv && tk !== tv) {
    const c = cacheOf(sim);
    const key = pairKey(rootOf(sim, tk), rootOf(sim, tv));
    const news = first || !(c.feuds.has(key) || c.feuds.has(pairKey(tk.id, tv.id))); // (older saves keep tribes, not peoples)
    haveMet(sim, tk, tv);
    c.feuds.add(key);
    changeTribeRelation(sim, tk, tv, K.tribeKill * hostilitySink(tk, tv, 0.3) * actWeight(tk, tv, 16, 0.35), { text: `after ${killer.name}${of(tk)} killed ${fallen}`, agents: [killer.id, victim.id] });
    if (news && !toldKilled(sim, victim.id)) {
      sim.log('conflict', 'bad', first ? `First blood: ${killer.name}${of(tk)} killed ${founded ? fallen : victim.name + of(tv)}.` : `First killing between ${the(tk)} and ${the(tv)}: ${killer.name} killed ${fallen}.`, where);
    }
  } else if (first) sim.log('conflict', 'bad', `First blood: ${killer.name}${of(tk)} killed ${founded ? fallen : victim.name + of(tv)}.`, where);
  tellKills(sim, killer);
  // the victim's family will remember
  for (const r of victim.relationships) {
    if (r.kin === 0) continue;
    const kinAgent = sim.getAgent(r.id);
    if (kinAgent && kinAgent !== killer) adjustRelationship(sim, kinAgent, killer, -0.3);
  }
}

/** One combat exchange: attacker hits defender. Handles damage, theft, deaths (cause 'combat'), grudges, counters. */
export function attack(sim: Simulation, attacker: Agent, defender: Agent): void {
  if (attacker === defender || !attacker.alive || !defender.alive) return;
  const s = sim.state;
  const tick = s.tick;
  const rng = sim.rng;
  const agg = aggMul(sim);
  const biasMul = (1 + 0.3 * agg) / 1.3;

  // Several exchanges in quick succession between the same pair form one "incident".
  const prev = getRelationship(defender, attacker.id);
  const newIncident = defender.lastAttackerId !== attacker.id || !prev || tick - prev.lastTick > K.incidentGap;

  // 1. the blow
  const dmg = K.baseDamage * combatPower(attacker) * rng.range(0.6, 1.4) * biasMul * (0.85 + 0.3 * clamp01(attacker.traits.aggression));
  defender.health = Math.max(0, defender.health - dmg);
  attacker.energy = Math.max(0, attacker.energy - K.blowEnergy);
  attacker.stats.fights++;
  defender.stats.fights++;
  s.stats.counters.fights++;
  defender.lastAttackerId = attacker.id;
  learn(attacker, 'combat', 0.02);
  learn(defender, 'combat', 0.012);
  rememberDanger(defender, defender.x, defender.y, clamp01(0.3 + (2 * dmg) / Math.max(1, defender.traits.maxHealth)), tick);

  // 2. grudges & diplomacy
  adjustRelationship(sim, defender, attacker, newIncident ? K.attackGrudge : -0.1);
  adjustRelationship(sim, attacker, defender, -0.05);
  if (newIncident) {
    addHistory(sim, defender, `Attacked by ${attacker.name}`);
    for (const r of defender.relationships) {
      if (r.kin === 0) continue;
      const kinAgent = sim.getAgent(r.id);
      if (kinAgent && kinAgent !== attacker) adjustRelationship(sim, kinAgent, attacker, K.attackGrudge);
    }
    const ta = liveTribe(sim, attacker.tribeId);
    const td = liveTribe(sim, defender.tribeId);
    if (ta && td && ta !== td) changeTribeRelation(sim, ta, td, K.tribeIncident * hostilitySink(ta, td, 0.15) * actWeight(ta, td, 8, 0.25), {
        text: `after ${attacker.name} of ${the(ta)} ${defender.health > 0 ? `attacked ${defender.name}` : `killed ${fallenName(sim, defender)}`}`,
        agents: [attacker.id, defender.id],
      });
  }

  // 3. retaliation by the defender, then group defence by nearby tribe-mates / kin
  let killer: Agent | null = null;
  if (defender.health > 0) {
    const hit = K.retaliation * K.baseDamage * combatPower(defender) * rng.range(0.6, 1.4);
    attacker.health = Math.max(0, attacker.health - hit);
    if (attacker.health <= 0) killer = defender;
  }
  if (!killer) {
    const nb = sim.spatial.query(defender.x, defender.y, K.groupDefenseRadius, helperScratch, defender);
    let helpers = 0;
    for (let i = 0; i < nb.length && helpers < K.maxHelpers; i++) {
      const h = nb[i];
      if (h === attacker || !h.alive || !isAdult(h) || h.health < 0.3 * h.traits.maxHealth) continue;
      const sameTribe = h.tribeId !== NONE && h.tribeId === defender.tribeId && h.tribeId !== attacker.tribeId;
      const toDef = getRelationship(h, defender.id);
      const kinOfDef = toDef !== undefined && toDef.kin > 0 && toDef.affinity >= K.grudge;
      if (!sameTribe && !kinOfDef) continue;
      const toAtt = getRelationship(h, attacker.id);
      if (toAtt && toAtt.kin > 0) continue; // will not strike its own family
      helpers++;
      const hit = K.helperHit * K.baseDamage * combatPower(h) * rng.range(0.6, 1.4);
      attacker.health = Math.max(0, attacker.health - hit);
      h.stats.fights++;
      learn(h, 'combat', 0.008);
      adjustRelationship(sim, h, attacker, newIncident ? K.helperGrudge : -0.05);
      if (attacker.health <= 0) {
        killer = h;
        break;
      }
    }
  }

  // 4. theft, then deaths
  if (attacker.health > 0) steal(attacker, defender);
  if (!(defender.health > 0)) handleKill(sim, attacker, defender);
  if (!(attacker.health > 0) && attacker.alive) handleKill(sim, killer ?? defender, attacker);
}

// ------------------------------------------------------------------ sharing & stockpiles

/** Give food from giver to receiver (from carried first, then stomach). Returns amount transferred. */
export function shareFood(sim: Simulation, giver: Agent, receiver: Agent, amount: number): number {
  if (giver === receiver || !giver.alive || !receiver.alive || !(amount > 0)) return 0;
  // never give more than the receiver can hold (stomach room + free carry capacity)
  const canTake = Math.max(0, receiver.traits.maxFood - receiver.food) + Math.max(0, carryCapacity(receiver) - Math.max(0, receiver.carried));
  if (amount > canTake) amount = canTake;
  if (!(amount > 0)) return 0;
  const fromCarried = giver.carried > 0 ? Math.min(giver.carried, amount) : 0;
  const spare = Math.max(0, giver.food - 0.5 * giver.traits.maxFood);
  const fromStomach = Math.min(amount - fromCarried, spare);
  const total = fromCarried + fromStomach;
  if (!(total > 0)) return 0;
  giver.carried = Math.max(0, giver.carried - fromCarried);
  giver.food = Math.max(0, giver.food - fromStomach);
  const room = Math.max(0, receiver.traits.maxFood - receiver.food);
  const toStomach = Math.min(total, room);
  const wasStarving = receiver.food < 0.15 * receiver.traits.maxFood;
  receiver.food += toStomach;
  receiver.carried = Math.max(0, receiver.carried) + (total - toStomach);

  giver.stats.shared += total;
  receiver.stats.received += total;
  sim.state.stats.counters.shares++;
  adjustRelationship(sim, receiver, giver, K.giftAffinityReceiver);
  adjustRelationship(sim, giver, receiver, K.giftAffinityGiver);
  learn(giver, 'social', 0.02);
  learn(receiver, 'social', 0.005);
  if (wasStarving && toStomach > 0.1 * receiver.traits.maxFood) addHistory(sim, receiver, `Saved from starvation by ${giver.name}`);

  const tg = liveTribe(sim, giver.tribeId);
  const tr = liveTribe(sim, receiver.tribeId);
  if (tg && tr && tg !== tr) {
    const rel = meanRelation(tg, tr);
    const gain = K.giftRelation * (0.3 + 0.7 * Math.min(1, total / 20)) * Math.max(0.2, coopMul(sim)) * (rel > 0 ? 1 - rel : 1);
    changeTribeRelation(sim, tg, tr, gain);
  }
  return total;
}

/** Maximum stockpile a tribe can keep (excess spoils). */
export function stockpileCapacity(t: Tribe): number {
  return K.stockBase + K.stockPerMember * Math.max(0, t.members);
}

function nearCamp(a: Agent, t: Tribe): boolean {
  return dist2(a.x, a.y, t.homeX, t.homeY) <= K.campRadius * K.campRadius;
}

/** Deposit carried food into the agent's tribe stockpile (must be near camp). Returns amount deposited. */
export function depositFood(sim: Simulation, a: Agent): number {
  const t = liveTribe(sim, a.tribeId);
  if (!t || !a.alive || !(a.carried > 0) || !nearCamp(a, t)) return 0;
  const room = Math.max(0, stockpileCapacity(t) - Math.max(0, t.stockpile));
  const amt = Math.min(a.carried, room);
  if (!(amt > 0)) return 0;
  a.carried = Math.max(0, a.carried - amt);
  t.stockpile = Math.max(0, t.stockpile) + amt;
  learn(a, 'social', 0.003);
  return amt;
}

/** Withdraw up to `amount` from tribe stockpile into stomach (must be near camp). Returns amount taken. */
export function withdrawFood(sim: Simulation, a: Agent, amount: number): number {
  const t = liveTribe(sim, a.tribeId);
  if (!t || !a.alive || !(amount > 0) || !(t.stockpile > 0) || !nearCamp(a, t)) return 0;
  const room = Math.max(0, a.traits.maxFood - a.food);
  const amt = Math.min(amount, t.stockpile, room);
  if (!(amt > 0)) return 0;
  t.stockpile = Math.max(0, t.stockpile - amt);
  a.food += amt;
  a.stats.foodEaten += amt;
  return amt;
}

/**
 * True when an event for `tribeId` containing `marker` was logged within the last `window` ticks.
 * Derived from the persisted event log (not from a cache), so replays and loaded saves log identically.
 */
function loggedRecently(sim: Simulation, tribeId: TribeId, marker: string, window: number): boolean {
  const ev = sim.state.events;
  const since = sim.state.tick - window;
  for (let i = ev.length - 1, seen = 0; i >= 0 && seen < 100; i--, seen++) {
    const e = ev[i];
    if (e.tick < since) break;
    if (e.tribeId === tribeId && e.message.includes(marker)) return true;
  }
  return false;
}

/**
 * Raid: a member of a tribe at war with `target` (own relation below warHostile) who stands at the
 * enemy camp grabs part of its stockpile into its carry load (limited by carryCapacity). Each raid is an
 * incident that worsens relations further. Pure transfer — returns the amount taken.
 */
export function raidStockpile(sim: Simulation, raider: Agent, target: Tribe): number {
  const own = liveTribe(sim, raider.tribeId);
  if (!own || own === target || target.extinctTick !== -1 || !raider.alive || !isAdult(raider)) return 0;
  if (!((own.relations[target.id] ?? 0) < K.warHostile)) return 0;
  if (!(target.stockpile > 0) || !nearCamp(raider, target)) return 0;
  const room = carryCapacity(raider) - Math.max(0, raider.carried);
  const amt = Math.min(room, target.stockpile, Math.max(5, target.stockpile * K.raidShare));
  if (!(amt > 0.5)) return 0;
  target.stockpile = Math.max(0, target.stockpile - amt);
  raider.carried = Math.max(0, raider.carried) + amt;
  learn(raider, 'combat', 0.01);
  addHistory(sim, raider, `Raided the camp of ${the(target)}`);
  const marker = `plundered the stockpile of ${the(target)}`;
  const news = !loggedRecently(sim, own.id, marker, sim.state.config.dayLength);
  const wars = cacheOf(sim).wars;
  const key = pairKey(own.id, target.id);
  const peace = !wars.has(key);
  changeTribeRelation(sim, own, target, K.raidIncident * hostilitySink(own, target, 0.15) * actWeight(own, target, 8, 0.25), { text: `after ${the(own)} ${marker}` });
  // told once a day, and not on its own when it is what started the war (then that entry says so)
  if (news && !(peace && wars.has(key))) {
    sim.log('conflict', 'bad', `${cap(the(own))} ${marker}.`, { x: target.homeX, y: target.homeY, agentId: raider.id, tribeId: own.id, tribes: [target.id] });
  }
  return amt;
}

// ------------------------------------------------------------------ membership

export function joinTribe(sim: Simulation, a: Agent, tribeId: TribeId): void {
  if (tribeId === NONE) {
    leaveTribe(sim, a);
    return;
  }
  if (a.tribeId === tribeId) return;
  const t = sim.getTribe(tribeId);
  if (!t) {
    leaveTribe(sim, a);
    return;
  }
  const from = a.tribeId;
  if (from !== NONE) leaveTribe(sim, a, tribeId);
  if (t.extinctTick !== -1) t.extinctTick = -1; // explicitly re-populated (e.g. spawn into an old tribe)
  noteJoin(sim, t, from);
  a.tribeId = tribeId;
  t.members++;
  t.totalJoined++;
  const rec = sim.lineageById.get(a.id);
  if (rec) rec.tribeId = tribeId;
}

/** Leave the tribe: for the tribe `to` (joinTribe), or for a life alone. */
export function leaveTribe(sim: Simulation, a: Agent, to: TribeId = NONE): void {
  if (a.tribeId === NONE) return;
  const t = sim.getTribe(a.tribeId);
  if (t) noteLeave(sim, t, to);
  if (t && t.members > 0) t.members--;
  a.tribeId = NONE;
  const rec = sim.lineageById.get(a.id);
  if (rec) rec.tribeId = NONE;
}

/** Found a new tribe with `founder` (and optional initial members). Camp = group centroid when passable. */
export function foundTribe(
  sim: Simulation,
  founder: Agent,
  members: Agent[] = [],
  name?: string,
  hue?: number,
  parentTribeId: TribeId = NONE,
): Tribe {
  let cx = founder.x;
  let cy = founder.y;
  for (const m of members) {
    cx += m.x;
    cy += m.y;
  }
  cx /= members.length + 1;
  cy /= members.length + 1;
  const home = Number.isFinite(cx) && Number.isFinite(cy) && sim.passableAt(cx, cy);
  const t = sim.createTribe(founder, home ? cx : founder.x, home ? cy : founder.y, name, hue, parentTribeId);
  joinTribe(sim, founder, t.id);
  for (const m of members) joinTribe(sim, m, t.id);
  t.peakMembers = t.members; // it did not "grow to" the size it starts with
  return t;
}

// ------------------------------------------------------------------ periodic update

/** Periodic social systems: relationship decay/pruning, tribe formation/fission/extinction, inter-tribe relations, territory map, roles. */
export function updateSocial(sim: Simulation): void {
  const s = sim.state;
  const tick = s.tick;
  const c = cacheOf(sim);
  const agents = s.agents;

  // Every tick: forget agents that died this tick (they are flushed right after this system)
  // and gather population skill means (used for comparative role assignment).
  let n = 0;
  let sf = 0;
  let sc = 0;
  let ss = 0;
  let sm = 0;
  for (let i = 0; i < agents.length; i++) {
    const a = agents[i];
    if (!a.alive) {
      forgetDead(sim, a);
      tellDeath(sim, a);
      continue;
    }
    if (a.tribeId !== NONE && !liveTribe(sim, a.tribeId)) a.tribeId = NONE; // never point at a dead tribe
    if (a.age >= a.traits.maturityAge) {
      n++;
      sf += clamp01(a.skills.forage);
      sc += clamp01(a.skills.combat);
      ss += clamp01(a.skills.social);
      sm += moveRate(a);
    }
  }
  c.meanForage = n ? sf / n : 0;
  c.meanCombat = n ? sc / n : 0;
  c.meanSocial = n ? ss / n : 0;
  c.meanMove = n ? sm / n : 0;

  const P = K.agentPeriod;
  for (let i = 0; i < agents.length; i++) {
    const a = agents[i];
    if (!a.alive || (tick + a.id) % P !== 0) continue;
    agentUpdate(sim, a, c);
  }

  if (tick % K.tribePeriod === 0) tribePass(sim, c);
  if (tick % K.territoryPeriod === 0) territoryPass(sim, c);
}

function forgetDead(sim: Simulation, dead: Agent): void {
  const rs = dead.relationships;
  for (let i = 0; i < rs.length; i++) {
    const p = sim.getAgent(rs[i].id);
    if (p) removeRelationship(p, dead.id);
  }
}

function moveRate(a: Agent): number {
  const r = a.stats.distance / Math.max(1, a.age) / Math.max(0.1, a.traits.speed);
  return Number.isFinite(r) ? r : 0;
}

function agentUpdate(sim: Simulation, a: Agent, c: SocialCache): void {
  maintainRelationships(sim, a);
  const sk = a.skills;
  sk.forage = clamp01(sk.forage) * K.skillDecay;
  sk.combat = clamp01(sk.combat) * K.skillDecay;
  sk.social = clamp01(sk.social) * K.skillDecay;
  assignRole(a, c);

  const nb = sim.spatial.query(a.x, a.y, K.neighbourRadius, nbrScratch, a);
  bond(sim, a, nb);
  if (!sim.state.config.tribesEnabled) return;
  if (a.tribeId === NONE) considerJoinOrFound(sim, a, nb);
  else considerLeaving(sim, a, nb);
}

function maintainRelationships(sim: Simulation, a: Agent): void {
  const rs = a.relationships;
  const tick = sim.state.tick;
  let w = 0;
  for (let i = 0; i < rs.length; i++) {
    const r = rs[i];
    if (!sim.getAgent(r.id)) continue; // partner died
    const aff = clampAff(r.affinity) * (r.kin ? K.kinDecay : K.nonKinDecay);
    r.affinity = aff;
    if (r.kin === 0 && Math.abs(aff) < 0.02 && tick - r.lastTick > K.forgetAfter) continue;
    rs[w++] = r;
  }
  rs.length = w;
  while (rs.length > LIMITS.relationships) rs.splice(Math.max(0, weakestIndex(sim, rs, true)), 1);
}

/** Familiarity: agents that spend time near each other slowly warm to one another. */
function bond(sim: Simulation, a: Agent, nb: Agent[]): void {
  if (nb.length === 0) return;
  const delta = K.bondDelta * (0.5 + clamp01(a.traits.sociability)) * (0.5 + 0.5 * coopMul(sim));
  const r2 = K.bondRadius * K.bondRadius;
  const start = sim.rng.int(nb.length);
  let made = 0;
  for (let k = 0; k < nb.length && made < K.bondMax; k++) {
    const o = nb[(start + k) % nb.length];
    if (!o.alive || dist2(a.x, a.y, o.x, o.y) > r2 || isHostile(sim, a, o)) continue;
    adjustRelationship(sim, a, o, delta);
    made++;
  }
}

function assignRole(a: Agent, c: SocialCache): void {
  if (!isAdult(a)) {
    a.role = 'none';
    return;
  }
  const g = a.genes;
  const sk = a.skills;
  const gene = (i: number) => clamp01(g[i]);
  // comparative advantage: skill relative to the population mean + innate bias from genes
  const scores: Record<Role, number> = {
    none: K.roleMin,
    forager: 1.5 * (clamp01(sk.forage) - c.meanForage) + 0.4 * (gene(G.efficiency) - 0.5),
    warrior: 1.5 * (clamp01(sk.combat) - c.meanCombat) + 0.5 * (gene(G.aggression) - 0.5) + 0.2 * (gene(G.size) - 0.5),
    caretaker: 1.5 * (clamp01(sk.social) - c.meanSocial) + 0.5 * (gene(G.altruism) - 0.5) + 0.25 * Math.min(1, a.stats.shared / 100),
    explorer: 0.35 * (gene(G.perception) - 0.5) + 0.35 * (gene(G.speed) - 0.5) + 1.0 * (moveRate(a) - c.meanMove),
  };
  if (a.role !== 'none') scores[a.role] += 0.04; // hysteresis
  let best: Role = 'none';
  for (const r of ROLES) if (scores[r] > scores[best]) best = r;
  a.role = best;
}

function countLivingTribes(sim: Simulation): number {
  if (sim.state.nextTribeId > MAX_TRIBE_ID) return Infinity; // no id is left for another tribe
  let n = 0;
  for (const t of sim.state.tribes) if (t.extinctTick === -1) n++;
  return n;
}

/**
 * Score the living tribes represented among `nb` by a's feelings toward their members
 * (friend / kin +1, neutral +0.3, grudge -2) into tribeScoreIds / tribeScores. Returns the index
 * of the best tribe scoring at least `min` (ignoring `exclude`), or -1.
 */
function bestNearbyTribe(sim: Simulation, a: Agent, nb: Agent[], exclude: TribeId, min: number): number {
  tribeScoreIds.length = 0;
  tribeScores.length = 0;
  for (const o of nb) {
    if (o.tribeId === NONE || o.tribeId === exclude || !liveTribe(sim, o.tribeId)) continue;
    const r = getRelationship(a, o.id);
    let v = 0.3;
    if (r) {
      if (r.affinity < K.grudge) v = -2;
      else if (r.kin > 0 || r.affinity > 0.2) v = 1;
    }
    let idx = tribeScoreIds.indexOf(o.tribeId);
    if (idx < 0) {
      idx = tribeScoreIds.length;
      tribeScoreIds.push(o.tribeId);
      tribeScores.push(0);
    }
    tribeScores[idx] += v;
  }
  let bestIdx = -1;
  for (let i = 0; i < tribeScores.length; i++) {
    if (tribeScores[i] >= min && (bestIdx < 0 || tribeScores[i] > tribeScores[bestIdx])) bestIdx = i;
  }
  return bestIdx;
}

function considerJoinOrFound(sim: Simulation, a: Agent, nb: Agent[]): void {
  const mat = a.traits.maturityAge;
  if (a.age < 0.5 * mat) return;
  const soc = clamp01(a.traits.sociability);
  const coop = 0.4 + 0.6 * coopMul(sim);

  // ---- join a tribe whose members nearby a likes (or that is well represented and not resented)
  const bestIdx = bestNearbyTribe(sim, a, nb, NONE, K.joinScore);
  if (bestIdx >= 0) {
    if (sim.rng.chance(Math.min(1, K.joinProb * soc * coop))) {
      const t = sim.getTribe(tribeScoreIds[bestIdx])!;
      joinTribe(sim, a, t.id);
      addHistory(sim, a, `Joined ${the(t)}`);
    }
    return; // a tribe is close by: do not found a rival one right next to it
  }

  // ---- found a new tribe with like-minded unaffiliated neighbours
  if (soc <= K.foundSociability || a.age < mat) return;
  const eligible = eligibleScratch;
  eligible.length = 0;
  for (const o of nb) {
    if (o.tribeId !== NONE || !o.alive || o.age < 0.5 * o.traits.maturityAge) continue;
    const r = getRelationship(a, o.id);
    if (r && r.affinity < K.grudge) continue;
    const friendly = r !== undefined && (r.kin > 0 || r.affinity > 0.2);
    const familiar = r !== undefined && r.affinity >= K.foundFamiliarity && clamp01(o.traits.sociability) > K.foundSociability;
    if (!friendly && !familiar) continue;
    eligible.push(o);
    if (eligible.length >= K.maxFounding) break;
  }
  if (eligible.length < K.foundMinCompanions) return;
  if (countLivingTribes(sim) >= K.maxFoundedTribes) return;
  if (!sim.rng.chance(Math.min(1, K.foundProb * soc * coop))) return;

  const first = sim.state.nextTribeId === 1;
  const t = foundTribe(sim, a, eligible.slice());
  addHistory(sim, a, `Founded ${the(t)} with ${eligible.length} others`);
  for (const o of eligible) addHistory(sim, o, `Helped ${a.name} found ${the(t)}`);
  sim.log(
    'tribe',
    first ? 'major' : 'good',
    first
      ? `The first tribe has formed: ${a.name} gathered ${eligible.length} others into ${the(t)}.`
      : `${a.name} founded ${the(t)} with ${eligible.length} others.`,
    { x: t.homeX, y: t.homeY, agentId: a.id, tribeId: t.id },
  );
}

function considerLeaving(sim: Simulation, a: Agent, nb: Agent[]): void {
  const t = liveTribe(sim, a.tribeId);
  if (!t) {
    a.tribeId = NONE; // tribe vanished (extinct / dropped): become unaffiliated
    return;
  }
  const soc = clamp01(a.traits.sociability);
  // assimilation: members of a dwindling band drift into a larger, well-liked neighbouring tribe
  if (t.members < K.assimilateBelow && nb.length) {
    const idx = bestNearbyTribe(sim, a, nb, t.id, K.assimilateScore);
    const other = idx >= 0 ? sim.getTribe(tribeScoreIds[idx]) : undefined;
    if (other && other.members > t.members && tribeRelation(sim, t.id, other.id) > K.warHostile && sim.rng.chance(0.25 * soc)) {
      joinTribe(sim, a, other.id);
      addHistory(sim, a, `Left ${the(t)} (a dwindling band) to join ${the(other)}`);
      return;
    }
  }
  const hungry = a.food < 0.3 * a.traits.maxFood;
  const famine = hungry && t.stockpile < Math.max(1, t.members) * 2;
  let p = 0;
  if (soc < K.leaveSociability) p += 0.004 * (1 - soc / K.leaveSociability);
  if (famine) p += 0.03 * (1 - soc) * (1 - soc);
  if (p <= 0 || !sim.rng.chance(p)) return;
  leaveTribe(sim, a);
  addHistory(sim, a, famine ? `Left ${the(t)} during a famine` : `Left ${the(t)} to live alone`);
}

// ------------------------------------------------------------------ tribe pass

function tribePass(sim: Simulation, c: SocialCache): void {
  const s = sim.state;
  const tribes = s.tribes;

  // --- recount
  for (const t of tribes) {
    if (t.extinctTick !== -1) continue;
    let g = c.groups.get(t.id);
    if (!g) {
      g = { list: [], genes: new Float64Array(GENE_COUNT), foodFrac: 0, scarcity: 0 };
      c.groups.set(t.id, g);
    } else {
      g.list.length = 0;
      g.genes.fill(0);
      g.foodFrac = 0;
      g.scarcity = 0;
    }
    for (const r of ROLES) t.roles[r] = 0;
  }
  for (const a of s.agents) {
    if (!a.alive || a.tribeId === NONE) continue;
    const t = liveTribe(sim, a.tribeId);
    const g = t ? c.groups.get(t.id) : undefined;
    if (!t || !g) {
      a.tribeId = NONE; // orphaned (tribe extinct or dropped from the registry)
      continue;
    }
    g.list.push(a);
    for (let i = 0; i < GENE_COUNT; i++) g.genes[i] += a.genes[i] ?? 0;
    g.foodFrac += a.traits.maxFood > 0 ? clamp01(a.food / a.traits.maxFood) : 0;
    t.roles[a.role] = (t.roles[a.role] ?? 0) + 1;
  }

  const spoil = Math.pow(1 - K.stockSpoil, K.tribePeriod);
  const grown = new Map<number, Tribe[]>();
  const most = tribes.reduce((n, t) => Math.max(n, t.peakMembers), 0); // the largest tribe there has been so far
  const gone: Ended[] = [];
  for (const t of tribes) {
    if (t.extinctTick !== -1) continue;
    const g = c.groups.get(t.id)!;
    const n = g.list.length;
    t.members = n;
    if (n > t.peakMembers) {
      const m = [200, 100, 50, 25].find((size) => most < size && n >= size);
      // news is the first tribe of so many; a tribe placed on the map with 45 members has achieved nothing when it
      // has 50 an hour later, and fifty are no news among a thousand
      if (m && s.tick - t.foundedTick >= 0.5 * s.config.dayLength && ofWeight(sim, m)) grown.set(m, [...(grown.get(m) ?? []), t]);
      t.peakMembers = n;
    }
    if (n === 0) {
      if (s.tick - t.foundedTick >= K.extinctGrace && !hasPendingMember(sim, t.id)) gone.push({ t, enemies: markExtinct(sim, t, c) });
      continue;
    }
    if (t.meanGenes.length !== GENE_COUNT) t.meanGenes = new Array(GENE_COUNT).fill(0);
    for (let i = 0; i < GENE_COUNT; i++) t.meanGenes[i] = g.genes[i] / n;
    g.foodFrac /= n;
    g.scarcity = clamp01((0.45 - g.foodFrac) / 0.35) * (t.stockpile < n * 5 ? 1 : 0.5);

    // stockpile: slow spoilage, hard cap, never negative / NaN
    let st = Number.isFinite(t.stockpile) ? t.stockpile * spoil : 0;
    st = Math.min(st, stockpileCapacity(t));
    t.stockpile = st > 1e-6 ? st : 0;

    moveCamp(sim, t, g.list);
  }

  tellEnds(sim, gone);
  tellBeats(sim);
  for (const [m, list] of grown) {
    const t = list[0];
    const who = list.length === 1 ? cap(the(t)) : `${cap(numberWord(list.length))} tribes`;
    const names = list.length === 1 ? '' : `: ${listText(list.map(the))}`;
    sim.log('tribe', m >= 100 ? 'major' : 'good', `${who} have grown to ${m} members${names}.`, { x: t.homeX, y: t.homeY, tribeId: t.id, ...(list.length > 1 ? { tribes: list.slice(1, 13).map((o) => o.id) } : {}) });
  }

  // --- diplomacy: drift toward neutral (old rivals only slowly), drop dead tribes, log transitions
  for (const t of tribes) {
    if (t.extinctTick !== -1) continue;
    for (const key in t.relations) {
      const oid = Number(key);
      const o = sim.getTribe(oid);
      if (!o || o.extinctTick !== -1 || oid === t.id) {
        delete t.relations[oid];
        continue;
      }
      const v = t.relations[oid] * (areRivals(sim, t.id, oid) ? K.rivalDrift : K.relDrift);
      t.relations[oid] = Number.isFinite(v) ? clampAff(v) : 0;
    }
  }
  for (const t of tribes) {
    if (t.extinctTick !== -1) continue;
    for (const key in t.relations) {
      const o = sim.getTribe(Number(key));
      if (o && o.id > t.id) checkDiplomacy(sim, t, o);
    }
  }

  if (s.config.tribesEnabled) considerFission(sim, c);
}

/**
 * True when an agent registered this tick (newborn / spawned, not yet flushed into state.agents)
 * belongs to the tribe. Agents are appended in id order, so pending ones have ids above the last
 * agent in the array; their lineage records (appended at registration) carry the tribe id.
 */
function hasPendingMember(sim: Simulation, tribeId: TribeId): boolean {
  const agents = sim.state.agents;
  const lineage = sim.state.lineage;
  const maxId = agents.length ? agents[agents.length - 1].id : 0;
  for (let i = lineage.length - 1; i >= 0; i--) {
    const r = lineage[i];
    if (r.id <= maxId) break;
    if (r.deathTick === -1 && r.tribeId === tribeId) return true;
  }
  return false;
}

/**
 * Count the members of every tribe and their roles anew, and let a tribe that has none left die out: after edits, so
 * that what the panels say about a tribe is true at once and not only after the next tribe pass (while paused: never).
 */
export function recountMembers(sim: Simulation): void {
  const had = new Map<Tribe, number>();
  for (const t of sim.state.tribes) {
    if (t.extinctTick !== -1) continue;
    had.set(t, t.members);
    t.members = 0;
    for (const r of ROLES) t.roles[r] = 0;
  }
  for (const a of sim.state.agents) {
    const t = a.alive && a.tribeId !== NONE ? liveTribe(sim, a.tribeId) : undefined;
    if (!t) continue;
    t.members++;
    t.roles[a.role] = (t.roles[a.role] ?? 0) + 1;
  }
  const gone: Ended[] = [];
  for (const [t, n] of had) if (t.members === 0 && n > 0) gone.push({ t, enemies: markExtinct(sim, t, cacheOf(sim)) });
  tellEnds(sim, gone);
}

/** Returns the tribes it was at war with. */
function markExtinct(sim: Simulation, t: Tribe, c: SocialCache): Tribe[] {
  const s = sim.state;
  noteEnd(sim, t);
  t.extinctTick = s.tick;
  t.members = 0;
  t.stockpile = 0; // the camp's store is abandoned
  t.territory = 0;
  for (const r of ROLES) t.roles[r] = 0;
  const enemies = s.tribes.filter((o) => o !== t && o.extinctTick === -1 && c.wars.has(pairKey(t.id, o.id)));
  for (const o of s.tribes) {
    if (o === t) continue;
    if (o.relations[t.id] !== undefined) delete o.relations[t.id];
    const key = pairKey(t.id, o.id);
    c.wars.delete(key);
    c.alliances.delete(key);
    dropRival(sim, key);
  }
  t.relations = {};
  c.groups.delete(t.id);
  const terr = s.world.territory;
  for (let i = 0; i < terr.length; i++) if (terr[i] === t.id) terr[i] = -1;
  return enemies;
}

/** Drift the camp toward the members' centroid (members at home), weighted toward members standing on food. */
function moveCamp(sim: Simulation, t: Tribe, list: Agent[]): void {
  const food = sim.state.world.food;
  const pull2 = K.campPull * K.campPull;
  let sx = 0;
  let sy = 0;
  let sw = 0;
  for (let pass = 0; pass < 2 && sw === 0; pass++) {
    for (const m of list) {
      // members away on a raid do not drag the camp after them (it followed the raiding parties to the river)
      if (onRaid(m) || (pass === 0 && dist2(m.x, m.y, t.homeX, t.homeY) > pull2)) continue;
      const ti = sim.tileIndex(m.x, m.y);
      const f = ti >= 0 ? food[ti] : 0;
      const w = 0.5 + Math.min(2, (Number.isFinite(f) ? f : 0) / 5);
      sx += m.x * w;
      sy += m.y * w;
      sw += w;
    }
  }
  if (sw === 0) return;
  const tx = sx / sw;
  const ty = sy / sw;
  if (!sim.passableAt(t.homeX, t.homeY)) {
    // camp flooded / walled in: relocate outright
    const ok = sim.passableAt(tx, ty);
    t.homeX = ok ? tx : list[0].x;
    t.homeY = ok ? ty : list[0].y;
    return;
  }
  const dx = tx - t.homeX;
  const dy = ty - t.homeY;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (!(d > 1)) return;
  const step = Math.min(K.campStep, d * 0.1);
  for (const f of [1, 0.5]) {
    const nx = sim.clampX(t.homeX + (dx / d) * step * f);
    const ny = sim.clampY(t.homeY + (dy / d) * step * f);
    if (sim.passableAt(nx, ny)) {
      t.homeX = nx;
      t.homeY = ny;
      return;
    }
  }
}

/** Oversized or over-stretched tribes split: the cluster around the farthest member founds a daughter tribe. */
function considerFission(sim: Simulation, c: SocialCache): void {
  const s = sim.state;
  if (countLivingTribes(sim) >= K.maxLivingTribes) return;
  const far2 = K.fissionFar * K.fissionFar;
  const tribes = s.tribes;
  const count = tribes.length; // tribes founded below are not revisited
  for (let ti = 0; ti < count; ti++) {
    const t = tribes[ti];
    if (t.extinctTick !== -1) continue;
    const g = c.groups.get(t.id);
    if (!g) continue;
    const list = g.list;
    const n = list.length;
    if (n < K.fissionMinMembers || s.tick - t.foundedTick < K.fissionMinAge) continue;
    // members away on a raid are coming back: they neither make the tribe too big or stretched nor leave with a
    // faction (a raiding party marching on an enemy camp used to be split off as a new tribe halfway there)
    let far = 0;
    let home = 0;
    let pole: Agent | null = null;
    let poleD = -1;
    for (const m of list) {
      if (onRaid(m)) continue;
      home++;
      const d = dist2(m.x, m.y, t.homeX, t.homeY);
      if (d > far2) far++;
      if (d > poleD) {
        poleD = d;
        pole = m;
      }
    }
    if (home < K.fissionMinMembers) continue;
    const big = home > K.fissionSize;
    const stretched = far >= Math.max(K.fissionMinFaction, K.fissionStretch * home);
    if (!pole || (!big && !stretched)) continue;
    if (!sim.rng.chance(big ? 0.3 : 0.2)) continue;

    const px = pole.x;
    const py = pole.y;
    const byPole = (home < n ? list.filter((m) => !onRaid(m)) : list.slice()).sort(
      (p, q) => dist2(p.x, p.y, px, py) - dist2(q.x, q.y, px, py) || p.id - q.id,
    );
    let k = 0;
    for (const m of byPole) if (dist2(m.x, m.y, px, py) < dist2(m.x, m.y, t.homeX, t.homeY)) k++;
    k = Math.max(Math.ceil(0.25 * home), Math.min(Math.floor(0.6 * home), k));
    if (k < K.fissionMinFaction) continue;
    const faction = byPole.slice(0, k);
    let founder: Agent | null = null;
    for (const m of faction) {
      if (isAdult(m) && (!founder || m.traits.sociability > founder.traits.sociability)) founder = m;
    }
    if (!founder) continue;
    split(sim, t, founder, faction, g.scarcity);
    return; // at most one fission per pass
  }
}

function split(sim: Simulation, parent: Tribe, founder: Agent, faction: Agent[], scarcity: number): void {
  const rng = sim.rng;
  const n = parent.members;
  const hue = (parent.hue + (rng.chance(0.5) ? 1 : -1) * rng.range(25, 50) + 360) % 360;
  const others = faction.filter((m) => m !== founder);
  const nt = foundTribe(sim, founder, others, undefined, hue, parent.id);
  // the recount already ran this pass: move the faction's roles with it so roles keep adding up to members
  for (const m of faction) {
    if (parent.roles[m.role] > 0) parent.roles[m.role]--;
    nt.roles[m.role] = (nt.roles[m.role] ?? 0) + 1;
  }
  // daughter takes a proportional share of the store; sister tribes part as friends (above allyFriendly,
  // so the two halves do not start out as rival neighbours) unless the split was driven by hunger
  const share = n > 0 ? Math.max(0, parent.stockpile) * (faction.length / n) * 0.5 : 0;
  parent.stockpile = Math.max(0, parent.stockpile - share);
  nt.stockpile = share;
  const rel = scarcity > 0.5 ? 0 : K.sisterRelation;
  // the daughter inherits the parent's stance toward everyone else (its sisters included), a little faded
  for (const key in parent.relations) {
    const oid = Number(key);
    const o = sim.getTribe(oid);
    if (!o || o === nt || o.extinctTick !== -1) continue;
    const v = clampAff(parent.relations[oid] * 0.8);
    nt.relations[oid] = v;
    o.relations[nt.id] = clampAff((o.relations[parent.id] ?? parent.relations[oid]) * 0.8);
  }
  nt.relations[parent.id] = rel;
  parent.relations[nt.id] = rel;
  // ... and its old rivalries
  const rv = sim.state.diplomacy?.rivals;
  if (rv && rv.length) {
    for (const key of rv.slice()) {
      const lo = Math.floor(key / 1048576);
      const hi = key - lo * 1048576;
      const other = lo === parent.id ? hi : hi === parent.id ? lo : NONE;
      const o = other === NONE ? undefined : liveTribe(sim, other);
      if (o && o !== nt) {
        const k = pairKey(nt.id, o.id);
        if (!rv.includes(k)) rv.push(k);
      }
    }
  }
  addHistory(sim, founder, `Led ${others.length} followers away from ${the(parent)} to found ${the(nt)}`);
  for (const m of others) addHistory(sim, m, `Followed ${founder.name} to found ${the(nt)}`);
  markSplit(sim, parent);
  // the friendship and the wars it starts out with are part of this entry: later ones about them would repeat it
  const c = cacheOf(sim);
  const enemies: Tribe[] = [];
  for (const key in nt.relations) {
    const o = liveTribe(sim, Number(key));
    if (!o) continue;
    const mean = meanRelation(nt, o);
    if (mean > K.alliance) c.alliances.add(pairKey(nt.id, o.id));
    else if (mean < K.warDeclare) {
      c.wars.add(pairKey(nt.id, o.id));
      noteWar(sim, nt, o);
      enemies.push(o);
    }
  }
  const how = scarcity > 0.5 ? ' in a time of hunger' : '';
  const mood = scarcity > 0.5 ? '' : ' and part as friends';
  const war = enemies.length ? ` Both are at war with ${listText(enemies.map(the))}.` : '';
  sim.log('tribe', ofWeight(sim, faction.length) ? 'major' : 'info', `${cap(the(nt))} split from ${the(parent)}${how}: ${faction.length} members follow ${founder.name}${mood}.${war}`, {
    x: nt.homeX,
    y: nt.homeY,
    agentId: founder.id,
    tribeId: nt.id,
    tribes: [parent, ...enemies].slice(0, 12).map((o) => o.id),
  });
}

// ------------------------------------------------------------------ territory

function ensureTerritoryBuffers(c: SocialCache, n: number): void {
  if (c.tiles === n) return;
  c.tiles = n;
  c.acc = new Float32Array(n);
  c.best = new Float32Array(n);
  c.second = new Float32Array(n);
  c.bestT = new Int32Array(n);
  c.secondT = new Int32Array(n);
  c.mark = new Int32Array(n);
  c.touched = new Int32Array(n);
  c.markId = 0;
}

/**
 * Territory: every member stamps an influence disc (radius territoryRadius tiles, linear falloff)
 * into a per-tribe accumulator (only touched tiles are visited); the camp stamps a stronger disc.
 * Each passable tile goes to the tribe with the highest influence above territoryMin. Tiles where the
 * runner-up has ≥ 50% of the winner's influence are "contested" and erode relations between the pair.
 */
function territoryPass(sim: Simulation, c: SocialCache): void {
  const s = sim.state;
  const w = s.world;
  const W = w.width;
  const H = w.height;
  const N = W * H;
  if (!(w.territory instanceof Int32Array) || w.territory.length !== N) w.territory = new Int32Array(N).fill(-1);
  const terr = w.territory;
  if (!s.config.tribesEnabled) {
    terr.fill(-1);
    for (const t of s.tribes) t.territory = 0;
    return;
  }
  ensureTerritoryBuffers(c, N);
  const { acc, best, second, bestT, secondT, mark, touched, falloff } = c;
  best.fill(0);
  second.fill(0);
  bestT.fill(-1);
  secondT.fill(-1);
  const R = K.territoryRadius;
  const D = 2 * R + 1;
  const ts = w.tileSize;

  for (const t of s.tribes) {
    if (t.extinctTick !== -1) continue;
    const g = c.groups.get(t.id);
    if (!g || g.list.length === 0) continue;
    const markId = ++c.markId;
    let nt = 0;
    const stamp = (x: number, y: number, weight: number) => {
      const tx0 = Math.floor(x / ts);
      const ty0 = Math.floor(y / ts);
      if (!Number.isFinite(tx0) || !Number.isFinite(ty0)) return;
      for (let dy = -R; dy <= R; dy++) {
        const ty = ty0 + dy;
        if (ty < 0 || ty >= H) continue;
        const row = ty * W;
        const frow = (dy + R) * D + R;
        for (let dx = -R; dx <= R; dx++) {
          const tx = tx0 + dx;
          if (tx < 0 || tx >= W) continue;
          const f = falloff[frow + dx];
          if (f <= 0) continue;
          const i = row + tx;
          if (mark[i] !== markId) {
            mark[i] = markId;
            acc[i] = 0;
            touched[nt++] = i;
          }
          acc[i] += f * weight;
        }
      }
    };
    // members away on a raid claim no land on the enemy's side (as for the camp pull and splits)
    for (const m of g.list) if (!onRaid(m)) stamp(m.x, m.y, 1);
    stamp(t.homeX, t.homeY, K.campInfluence);
    for (let k = 0; k < nt; k++) {
      const i = touched[k];
      const v = acc[i];
      if (v > best[i]) {
        second[i] = best[i];
        secondT[i] = bestT[i];
        best[i] = v;
        bestT[i] = t.id;
      } else if (v > second[i]) {
        second[i] = v;
        secondT[i] = t.id;
      }
    }
  }

  const counts = new Map<TribeId, number>();
  const contested = new Map<number, { a: TribeId; b: TribeId; n: number; at: number }>();
  const terrain = w.terrain;
  for (let i = 0; i < N; i++) {
    const b = best[i];
    const owner = b >= K.territoryMin && PASSABLE[terrain[i]] === 1 ? bestT[i] : -1;
    terr[i] = owner;
    if (owner === -1) continue;
    counts.set(owner, (counts.get(owner) ?? 0) + 1);
    const rival = secondT[i];
    if (rival !== -1 && second[i] >= 0.5 * b) {
      const key = pairKey(owner, rival);
      const e = contested.get(key);
      if (e) e.n++;
      else contested.set(key, { a: owner, b: rival, n: 1, at: i });
    }
  }
  for (const t of s.tribes) t.territory = t.extinctTick === -1 ? (counts.get(t.id) ?? 0) : 0;

  // Border friction: contested land erodes relations, much faster when either side is hungry.
  const agg = 0.5 + 0.5 * aggMul(sim);
  for (const e of contested.values()) {
    const ta = liveTribe(sim, e.a);
    const tb = liveTribe(sim, e.b);
    if (!ta || !tb) continue;
    tellMeeting(sim, ta, tb, ((e.at % W) + 0.5) * ts, (Math.floor(e.at / W) + 0.5) * ts);
    const sa = c.groups.get(ta.id)?.scarcity ?? 0;
    const sb = c.groups.get(tb.id)?.scarcity ?? 0;
    // aggressive peoples (mean aggression gene) bristle more at shared borders
    const ferocity = (0.5 + (ta.meanGenes[G.aggression] ?? 0.5) + (tb.meanGenes[G.aggression] ?? 0.5)) / 1.5;
    changeTribeRelation(sim, ta, tb, -K.borderFriction * Math.min(e.n, K.borderCap) * (0.4 + sa + sb) * agg * ferocity, { text: 'over the land between them' });
  }
}
