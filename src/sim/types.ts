/**
 * SHARED CONTRACT — every module codes against these types.
 * Owned by the lead engineer. Do not rename or remove fields; if a module needs
 * extra per-agent/per-tribe data, add an OPTIONAL field in the clearly marked
 * "extension" blocks and mention it in your report.
 *
 * Everything inside `SimState` must be JSON-serialisable (typed arrays are
 * base64-encoded by persistence.ts). Derived indexes (maps, spatial hash) live
 * on the Simulation object, never in SimState.
 */

export type AgentId = number;
export type TribeId = number;
/** -1 means "none" for AgentId/TribeId references. */
export const NONE = -1;

// ---------------------------------------------------------------- terrain
export const TERRAIN = {
  DeepWater: 0,
  Water: 1,
  Sand: 2,
  Grass: 3,
  Forest: 4,
  Desert: 5,
  Rock: 6,
  Wall: 7,
} as const;
export type TerrainType = (typeof TERRAIN)[keyof typeof TERRAIN];
export const TERRAIN_COUNT = 8;

export interface TerrainInfo {
  name: string;
  passable: boolean;
  /** Movement speed multiplier (1 = normal, <1 slower). */
  moveCost: number;
  /** Max food a tile of this terrain can hold at fertility 1 (before config.foodCapacity). */
  maxFood: number;
  /** Intrinsic regrowth rate multiplier. */
  regen: number;
  /** Base RGB colour for rendering. */
  color: [number, number, number];
  description: string;
}

// ---------------------------------------------------------------- genetics
/** Genes are normalised floats in [0,1]. Index with GENE_INDEX / G. */
export const GENES = [
  'speed', // movement speed (costly)
  'size', // body size: strength + max health, costly metabolism
  'perception', // vision radius (mildly costly)
  'metabolism', // metabolic rate: high = faster healing/recovery but burns more food
  'aggression', // propensity to fight / steal
  'sociability', // desire for company, tribe affinity
  'altruism', // propensity to share food / help
  'fertility', // reproductive drive (more, cheaper offspring vs fewer, well-provisioned)
  'longevity', // max lifespan (costly upkeep)
  'immunity', // disease resistance (costly upkeep)
  'efficiency', // foraging efficiency: food gained per bite
  'hue', // neutral marker gene → visual colour (drifts, shows lineages)
] as const;
export type GeneName = (typeof GENES)[number];
export const GENE_COUNT = GENES.length;
export const G: Record<GeneName, number> = Object.fromEntries(GENES.map((g, i) => [g, i])) as Record<GeneName, number>;

/** Expressed phenotype in simulation units (computed from genes by genetics.expressTraits). */
export interface Traits {
  speed: number; // world units per tick at full stride (~0.5..2.2)
  size: number; // body scale (~0.6..1.6); render radius = 3 * size * growth
  perception: number; // vision radius in world units (~25..140)
  metabolism: number; // basal burn multiplier (~0.6..1.5)
  aggression: number; // 0..1
  sociability: number; // 0..1
  altruism: number; // 0..1
  fertility: number; // 0..1
  longevity: number; // max age in ticks
  immunity: number; // 0..1
  efficiency: number; // food per bite multiplier (~0.5..1.5)
  hue: number; // 0..360
  maxHealth: number;
  maxFood: number; // stomach capacity
  strength: number; // combat strength
  maturityAge: number; // ticks until adult
}

/** Partial gene template used to create populations with chosen genetics. Values are gene means in [0,1]. */
export type GenomeTemplate = Partial<Record<GeneName, number>> & {
  /** Std-dev of random variation around the template means (normalised units). Default 0.08. */
  spread?: number;
};

// ---------------------------------------------------------------- agents
export type ActionKind =
  | 'idle'
  | 'wander'
  | 'explore'
  | 'forage' // moving toward food
  | 'eat'
  | 'rest'
  | 'flee'
  | 'attack'
  | 'share'
  | 'mate'
  | 'socialize'
  | 'gohome'
  | 'deposit'
  | 'withdraw';

export const ACTIONS: ActionKind[] = [
  'idle', 'wander', 'explore', 'forage', 'eat', 'rest', 'flee', 'attack',
  'share', 'mate', 'socialize', 'gohome', 'deposit', 'withdraw',
];

/** 'removed': the Remove agents tool; 'smitten': Smite (Shift+click with Bless or smite, or the inspector's button). */
export type DeathCause = 'starvation' | 'old_age' | 'combat' | 'disease' | 'disaster' | 'removed' | 'smitten';
export const DEATH_CAUSES: DeathCause[] = ['starvation', 'old_age', 'combat', 'disease', 'disaster', 'removed', 'smitten'];

export type Role = 'none' | 'forager' | 'warrior' | 'caretaker' | 'explorer';

export interface Relationship {
  id: AgentId;
  /** -1 (enemy) .. +1 (close friend). */
  affinity: number;
  /** 0 = not kin, 1 = parent/child, 2 = sibling. */
  kin: 0 | 1 | 2;
  lastTick: number;
  interactions: number;
}

export interface MemorySpot {
  x: number;
  y: number;
  value: number;
  tick: number;
}

export interface AgentMemory {
  /** Remembered rich food locations (max ~4). */
  food: MemorySpot[];
  /** Remembered dangerous locations (attacks, disasters) (max ~3). */
  danger: MemorySpot[];
}

export interface LifeEvent {
  tick: number;
  text: string;
  /** The other creature named in the text: names repeat (absent in older saves). */
  who?: AgentId;
}

export interface Agent {
  id: AgentId;
  name: string;
  alive: boolean;
  generation: number;
  /** [motherId, fatherId]; NONE when founder. */
  parents: [AgentId, AgentId];
  birthTick: number;
  age: number; // ticks

  // kinematics (world units)
  x: number;
  y: number;
  vx: number;
  vy: number;
  heading: number; // radians

  genes: number[]; // length GENE_COUNT, each in [0,1]
  traits: Traits;

  // vitals
  health: number; // 0..traits.maxHealth
  food: number; // stomach 0..traits.maxFood (hunger = 1 - food/maxFood)
  energy: number; // stamina 0..1 (fatigue; restored by resting)
  carried: number; // food carried for sharing / depositing (>= 0)

  // behaviour
  action: ActionKind;
  actionTicks: number; // ticks spent in current action
  targetX: number; // NaN when no positional target
  targetY: number;
  targetId: AgentId; // NONE when no agent target
  decisionCooldown: number; // ticks until next think()
  /** Utility scores of the last decision (for the inspector). */
  utilities: Partial<Record<ActionKind, number>>;
  /** Human-readable reason for the current action (for the inspector). */
  thought: string;

  // reproduction
  reproCooldown: number;
  offspring: number;
  children: AgentId[]; // capped list (most recent ~12)

  // social
  tribeId: TribeId;
  relationships: Relationship[]; // capped (~12)
  role: Role;
  skills: { forage: number; combat: number; social: number }; // 0..1, learned by doing

  // disease
  infection: number; // remaining infected ticks (0 = healthy)
  virulence: number; // virulence of current infection 0..1
  immuneTicks: number; // remaining acquired-immunity ticks

  memory: AgentMemory;
  history: LifeEvent[]; // capped (~20) personal life log

  // lifetime counters
  stats: { foodEaten: number; distance: number; kills: number; shared: number; received: number; fights: number };

  deathTick: number; // -1 while alive
  deathCause: DeathCause | null;
  lastAttackerId: AgentId;

  // ---- extension block (optional fields added by modules) ----
  /** Smoothed fear level 0..1 (brain). */
  fear?: number;
  /** Ticks since last meal (brain/lifecycle). */
  sinceMeal?: number;
  /** Planned route around obstacles (steering.ts / pathfinding.ts); absent while steering straight. */
  route?: AgentRoute;
  /**
   * A committed journey (brain.ts) that holds through detours (a bite to eat, a fight, a night's sleep) until it
   * ends or expires at tick `until`. Every trek object has all five keys, in this order.
   * - kind 'migrate' (tribe NONE): hungry on land grazed bare, the agent heads for greener land at (x,y) until it
   *   arrives, finds lush land or is fed.
   * - kind 'raid': the agent heads for the camp of tribe `tribe` (x,y follow the camp), crossing fords on its route
   *   and sleeping where it stops at night. Out to an enemy camp it plunders the stockpile; once loaded, hurt, the
   *   war over or the store empty it turns for home, and `tribe` becomes its own tribe (this is how the two legs
   *   are told apart). The way home ends near camp.
   * Saves made before `kind` existed hold migrations only (kind and tribe absent).
   */
  trek?: { x: number; y: number; until: number; kind?: 'migrate' | 'raid'; tribe?: TribeId };
  /** Health right after the last disease update (disease.ts; infection suppresses natural healing). */
  diseaseHp?: number;
}

/**
 * A walking route toward goal (gx,gy). pts: flat waypoints [x0,y0,x1,y1,…] (empty = the straight line was
 * verified clear, or no route exists when `fail`); i: index of the next waypoint; t: tick the route was
 * planned (with waypoints) or the tick of the next re-check / retry (empty pts); v: world.navVersion it was
 * planned on (when walkability changes, the remaining legs are re-checked and the route re-planned only if one
 * is blocked).
 */
export interface AgentRoute {
  gx: number;
  gy: number;
  pts: number[];
  i: number;
  t: number;
  v: number;
  fail?: boolean;
  /** Best distance so far to the current waypoint (or the goal on a straight line) and the tick it improved. */
  b?: number;
  bt?: number;
  /** Consecutive partial routes (search capped, e.g. in a maze); absent = a complete route. */
  p?: number;
  /** Waiting for search budget (pts empty): walk on while the way ahead is open, plan again at tick t. */
  wait?: boolean;
  /** Budget refusals in a row while waiting (after a few the agent may overdraw the tick's budget). */
  w?: number;
}

export interface LineageRecord {
  id: AgentId;
  name: string;
  parents: [AgentId, AgentId];
  generation: number;
  birthTick: number;
  deathTick: number; // -1 alive
  deathCause: DeathCause | null;
  hue: number;
  tribeId: TribeId;
  offspring: number;
  /** What is kept of it after its death (lifelog.ts); absent while it lives, and once its story was let go. */
  story?: KeptStory;
}

/**
 * What a dead creature leaves for its life story, beside its lineage record. Never read by the simulation and not
 * part of the hash. It does not change any more after the tick of the death, so copies of a world may share it.
 */
export interface KeptStory {
  role: Role;
  genes: number[]; // as Agent.genes, to 3 decimals
  history: LifeEvent[];
  stats: Agent['stats'];
  skills: Agent['skills'];
  /** Its closest friends and worst enemies at the end (at most 3 each), family left out. */
  friends: AgentId[];
  enemies: AgentId[];
  /** Where it died (world units). */
  x: number;
  y: number;
}

// ---------------------------------------------------------------- tribes
export interface Tribe {
  id: TribeId;
  name: string;
  hue: number; // tribe colour (0..360)
  foundedTick: number;
  founderId: AgentId;
  /** Camp / home location (world units). */
  homeX: number;
  homeY: number;
  /** Shared food store at camp (>= 0). */
  stockpile: number;
  members: number; // recomputed each social update
  peakMembers: number;
  totalJoined: number;
  extinctTick: number; // -1 while alive
  /** Inter-tribe attitude: -1 (war) .. +1 (allied). Keyed by other tribe id. */
  relations: Record<number, number>;
  territory: number; // tiles controlled (computed)
  /** Role counts (recomputed). */
  roles: Record<Role, number>;
  /** Mean genes of members (recomputed periodically). */
  meanGenes: number[];
  parentTribeId: TribeId; // NONE unless formed by fission

  // ---- extension block (optional fields added by modules) ----
  /** Who came and went, who killed whom, what split off, which wars (tribeBooks.ts). Absent only for a tribe that
   *  was already gone in a save made before tribes had books. */
  books?: TribeBooks;
}

/** What a tribe had to do with one other tribe or, with id NONE, with creatures that belong to no tribe. */
export interface TribeTies {
  id: TribeId;
  /** Kept here because a tribe long gone is dropped from the list of tribes. */
  name: string;
  /** Members of theirs killed by ours, and of ours killed by theirs. */
  killed: number;
  killedBy: number;
  /** Members who left us for them, and them for us. */
  went: number;
  came: number;
  /** Wars, oldest first, as [began, ended] ticks: ended is -1 while a war goes on, began is -1 when the war is
   *  older than the books. */
  wars: [number, number][];
}

/**
 * The books of a tribe. They balance at every tick: start + births + joined - left - deaths = living members.
 * Nothing in the simulation reads them, so they never change what happens.
 */
export interface TribeBooks {
  /** Tick the books were opened: the founding, or the loading of a save made before tribes had books. */
  since: number;
  /** Members at that moment (0 at a founding: the founders count as joined). */
  start: number;
  /** Names of the founder and of the tribe it split from ('' = none or not known), kept as in TribeTies. */
  founder: string;
  parent: string;
  /** Members who joined on the tick of the founding. */
  founders: number;
  births: number;
  /** Came from elsewhere, the founders included. */
  joined: number;
  /** Left alive, those included who went with a new tribe. */
  left: number;
  /** Of those who left: gone with a tribe that split off. */
  split: number;
  deaths: Partial<Record<DeathCause, number>>;
  /** Capped; at most one entry per tribe. */
  others: TribeTies[];
  /** Tribes that split off, oldest first, with the number of members who went (capped). */
  splits: { id: TribeId; name: string; tick: number; n: number }[];
  /** The latest losses, oldest first: a cause of death, or the tribe a member left for (NONE = went off alone). Capped. */
  last: (DeathCause | TribeId)[];
  /** Births and deaths over time: entry i of both lists counts the ticks from `from + i * span` to the next entry. */
  flow: { from: number; span: number; born: number[]; died: number[] };
}

// ---------------------------------------------------------------- world
export interface WorldState {
  width: number; // tiles
  height: number; // tiles
  tileSize: number; // world units per tile
  terrain: Uint8Array; // TerrainType per tile
  food: Float32Array; // current food per tile (>= 0)
  fertility: Float32Array; // current soil fertility 0..1 (degrades when overgrazed)
  baseFertility: Float32Array; // natural fertility 0..1 (recovery target)
  elevation: Float32Array; // 0..1 (rendering/shading + generation)
  /** Per-tile multiplier on regrowth from active disasters (1 = normal). Written by disasters.ts. */
  climateMod: Float32Array;
  /** Owning tribe per tile (-1 none). Written by social.ts (periodically). */
  territory: Int32Array;
  /** Incremented whenever terrain changes (renderer re-caches). */
  terrainVersion: number;
  /**
   * Incremented only when the passability of some tile changes (land ↔ water/wall). Planned routes are
   * checked against it: repainting grass as sand does not disturb anyone's route. (Optional: 0 when absent.)
   */
  navVersion?: number;
}

export interface EnvState {
  timeOfDay: number; // 0..1 (0 = midnight, 0.5 = noon)
  daylight: number; // 0..1
  day: number; // days elapsed
  season: 0 | 1 | 2 | 3; // spring, summer, autumn, winter
  seasonProgress: number; // 0..1 within season
  year: number;
  /** Global temperature in °C-ish (seasonal + offsets). */
  temperature: number;
  /** Additive temperature offset from cold snaps etc. */
  tempOffset: number;
  /** Global food-regrowth multiplier from season (computed). */
  seasonGrowth: number;
}

export type DisasterKind = 'drought' | 'blight' | 'bloom' | 'plague' | 'meteor' | 'coldsnap';
export const DISASTER_KINDS: DisasterKind[] = ['drought', 'blight', 'bloom', 'plague', 'meteor', 'coldsnap'];

export interface Disaster {
  id: number;
  kind: DisasterKind;
  x: number; // world units (centre)
  y: number;
  /** Radius in world units; 0 = global. */
  radius: number;
  startTick: number;
  duration: number; // ticks
  intensity: number; // 0..1
  active: boolean;
  /** Meteor: agents killed and injured by the impact (for the map; not part of the hash). */
  killed?: number;
  injured?: number;
  /** Plague: agents infected by the outbreak. */
  infected?: number;
  /** Deaths inside the area (the whole map when global) while it was active, from the cause it brings:
   * starvation for drought, blight and cold snap, disease for plague, the impact for a meteor. A death inside
   * several such disasters counts once, for the strongest of them. */
  deaths?: number;
  /** Deaths of that cause in its area which a stronger disaster was credited with, and that one's kind (null: several kinds). */
  shared?: { n: number; kind: DisasterKind | null };
  /** Started by the user (absent: by the world itself or by the experiment). */
  origin?: 'user';
  /** For the end entry of a disaster the user started or the experiment announced: who was inside when it began (a circle)… */
  there?: AgentId[];
  /** …or how many were alive then (the whole map). */
  before?: number;
}

// ---------------------------------------------------------------- config
export interface SimConfig {
  seed: number;
  worldWidth: number; // tiles
  worldHeight: number; // tiles
  tileSize: number; // world units per tile
  maxAgents: number; // hard population cap (performance)
  mutationRate: number; // per-gene mutation probability 0..1
  mutationSize: number; // std-dev of gaussian mutation (normalised gene units)
  reproductionRate: number; // multiplier on reproductive drive / cooldown speed
  foodRegen: number; // multiplier on plant regrowth
  foodCapacity: number; // multiplier on max food per tile
  difficulty: number; // multiplier on metabolic costs & harshness
  disasterRate: number; // random disaster frequency multiplier (0 = none)
  diseaseVirulence: number; // plague transmission/lethality multiplier
  aggressionBias: number; // global multiplier on willingness to fight
  cooperationBias: number; // global multiplier on willingness to share/cooperate
  overgrazing: boolean; // fertility degrades when tiles are stripped bare
  dayNight: boolean;
  seasons: boolean;
  dayLength: number; // ticks per day
  daysPerSeason: number;
  /** Max genetic distance (0..1) between mates — lower means faster speciation. */
  mateCompatibility: number;
  tribesEnabled: boolean;
}

// ---------------------------------------------------------------- interventions
export interface SpawnSpec {
  x: number;
  y: number;
  count: number;
  radius: number;
  template?: GenomeTemplate;
  /** 'new' founds a new tribe, 'none' = unaffiliated, number = join tribe id. */
  tribe?: 'new' | 'none' | number;
  tribeName?: string;
}

/** Brush kinds may carry `stroke`: the id of the drag that made them. The stamps of one stroke share one event-log entry. */
export type Intervention =
  | ({ kind: 'spawn' } & SpawnSpec)
  | { kind: 'remove'; x: number; y: number; radius: number; stroke?: number }
  | { kind: 'killAgent'; id: AgentId }
  | { kind: 'addFood'; x: number; y: number; radius: number; amount: number; stroke?: number }
  | { kind: 'removeFood'; x: number; y: number; radius: number; stroke?: number }
  | { kind: 'paintTerrain'; x: number; y: number; radius: number; terrain: TerrainType; stroke?: number }
  | { kind: 'fertilize'; x: number; y: number; radius: number; amount: number; stroke?: number }
  | { kind: 'disaster'; disaster: DisasterKind; x: number; y: number; radius: number; intensity: number; duration: number }
  | { kind: 'setConfig'; patch: Partial<SimConfig> }
  | { kind: 'boostAgent'; id: AgentId }; // heal + feed a single agent

export interface InterventionRecord {
  tick: number;
  intervention: Intervention;
}

export interface ScheduledEvent {
  tick: number;
  intervention: Intervention;
  note?: string;
  /** If set, repeat every N ticks. */
  repeat?: number;
}

// ---------------------------------------------------------------- events
export type EventCategory =
  | 'population'
  | 'tribe'
  | 'conflict'
  | 'disaster'
  | 'disease'
  | 'evolution'
  | 'environment'
  | 'intervention' // the user's own interventions ("You" in the Events tab)
  | 'scenario' // experiment setup and scripted scenario actions
  | 'record';

export interface SimEvent {
  id: number;
  tick: number;
  category: EventCategory;
  severity: 'info' | 'good' | 'bad' | 'major';
  message: string;
  x?: number;
  y?: number;
  agentId?: AgentId;
  tribeId?: TribeId;
  /** Further creatures and tribes named in the message, in the order they are named: the log links names by id. */
  agents?: AgentId[];
  tribes?: TribeId[];
}

// ---------------------------------------------------------------- stats
export interface StatsSample {
  tick: number;
  population: number;
  births: number; // since previous sample
  deaths: number; // since previous sample
  /**
   * Creatures that joined without being born here, since the previous sample: added by the user or by the
   * experiment's script. The founders (there before the first sample) are not counted, so
   * population = previous population + births + added - deaths. Absent in samples from older saves.
   */
  added?: number;
  deathsByCause: Record<DeathCause, number>; // since previous sample
  // Averages over the living creatures. Nobody alive has no average: NaN (missing), never 0.
  avgHealth: number; // 0..1 (fraction of max)
  avgEnergy: number; // 0..1
  avgHunger: number; // 0..1
  avgAge: number; // ticks
  totalFood: number;
  avgFertility: number;
  infected: number;
  /** Epidemic books (absent in samples from older saves): new infections and recoveries since the previous sample ... */
  infections?: number;
  recoveries?: number;
  /** ... and creatures now immune because they had the disease. */
  immune?: number;
  tribeCount: number;
  meanGeneration: number; // NaN when nobody is alive
  maxGeneration: number;
  /** Mean of each gene (normalised 0..1), length GENE_COUNT; NaN when nobody is alive. */
  geneMeans: number[];
  /** Std-dev of each gene, length GENE_COUNT; NaN when nobody is alive. */
  geneStd: number[];
  /** HIST_BINS-bin histogram per gene (counts), length GENE_COUNT * HIST_BINS. */
  geneHist: number[];
  /** [tribeId, members] pairs for living tribes. */
  tribePops: [TribeId, number][];
  /**
   * Members and gene means of every tribe, and of the creatures without one (NONE): it tells a change inside the
   * tribes from a change in the mix of tribes. Kept only in the newest sample and in those a "since then" can start
   * from: the first one and those in which creatures were added.
   */
  byTribe?: [TribeId, number, number[]][];
  roles: Record<Role, number>;
  actions: Partial<Record<ActionKind, number>>;
  fights: number; // since previous sample
  shares: number; // since previous sample
}
export const HIST_BINS = 10;

export interface StatsCounters {
  births: number;
  deaths: number;
  added?: number; // see StatsSample.added
  infections?: number;
  recoveries?: number;
  deathsByCause: Record<DeathCause, number>;
  fights: number;
  shares: number;
}

/** Bookkeeping of the event-log chronicle (chronicle.ts): firsts, population milestones, daily summaries. */
export interface ChronicleState {
  /** Population at the first sample: the reference for "doubled since the start". */
  startPop: number;
  /** Doublings announced so far (the next is at startPop * 2^(doubled+1)). */
  doubled: number;
  /** Bit flags of the "first …" entries already logged. */
  firsts: number;
  /** Index of the day being summarized (floor(tick / dayLength)), its starting population and its flows. */
  day: number;
  dayStartPop: number;
  dayBirths: number;
  dayDeaths: number;
  dayCauses: Partial<Record<DeathCause, number>>;
  /** Highest population since the last entry about a fall of it (halved, crashed), and that entry's tick. */
  halfRef: number;
  lastHalfTick: number;
  /** Largest population size announced so far ("reached 250 for the first time"). */
  sizeSaid?: number;
  /** Evolution: per gene the change told last (signed, in points out of 100), and the tick of the sample it is counted from. */
  geneSteps?: number[];
  geneSince?: number;
}

export interface StatsState {
  sampleInterval: number; // ticks between samples
  samples: StatsSample[]; // capped ring (oldest dropped / downsampled)
  counters: StatsCounters; // accumulating since last sample
  totals: { births: number; deaths: number; peakPopulation: number; peakTick: number };
  /** Event-log chronicle bookkeeping (created at the first sample; saved with the statistics). */
  chronicle?: ChronicleState;
}

/** A goal the user plays for in this run (what it asks for: ui/goals.ts). */
export interface GoalState {
  id: string;
  /** Creatures with an id from this one on came later than those that count (born, or added by the user). */
  first: AgentId;
  /** The tribe it is about, when that is one the user places. */
  tribe?: TribeId;
  /** How it ended (absent = it is still open): won or lost, when, and the reason in words. */
  end?: { won: boolean; tick: number; why: string };
}

// ---------------------------------------------------------------- root state
export interface SimState {
  version: number; // save format version
  scenarioId: string;
  config: SimConfig;
  tick: number;
  rngState: number[];
  /** State of the random-disaster stream (Simulation.disasterRng); absent in saves made before it existed. */
  disasterRngState?: number[];
  nextAgentId: number;
  nextTribeId: number;
  nextEventId: number;
  nextDisasterId: number;
  world: WorldState;
  env: EnvState;
  agents: Agent[];
  tribes: Tribe[]; // living + recently extinct (capped)
  lineage: LineageRecord[]; // capped registry of ancestors (for family trees)
  events: SimEvent[]; // capped
  disasters: Disaster[];
  scheduled: ScheduledEvent[];
  interventionLog: InterventionRecord[];
  stats: StatsState;
  /**
   * Settings chosen for this run that differ from the experiment's own (such as random disasters switched off):
   * restart, replay and "reset to experiment defaults" need them again after a load. Absent = none.
   */
  startConfig?: Partial<SimConfig>;
  /**
   * Version (constants.SAVE_VERSION) of the app that started this run, when that was an older one: its first days
   * followed other rules, so restart and replay cannot give the same run again. Absent = this version.
   */
  startVersion?: number;
  /**
   * Oldest interventionLog entries dropped because the log reached LIMITS.interventionLog (absent = none).
   * Once non-zero, "restart & replay" can no longer reproduce the run exactly.
   */
  interventionLogDropped?: number;
  /**
   * "Restart & replay" entries not yet reached (absent = none). Kept in the state so a save taken during a
   * replay continues it exactly. Control data, not simulation state: excluded from hash().
   */
  pendingReplay?: InterventionRecord[];
  /** User interventions enqueued but not yet applied (absent = none); applied at the start of the next tick. */
  pendingQueue?: Intervention[];
  /**
   * The brush stroke logged last (interventions.ts): its id and kind, the id of its event-log entry, its running
   * totals and the tiles it changed (painting terrain: the ids of the creatures it moved), so that each counts once.
   * Saved so a stroke that goes on after a load still has one entry. Log bookkeeping: excluded from hash().
   */
  openStroke?: { stroke: number; kind: Intervention['kind']; event: number; sums: number[]; tiles: number[] };
  /**
   * Diplomacy log bookkeeping (social.ts): tribe pairs (pair keys) currently logged as at war / allied, and
   * pairs whose "first blood" was already announced. Saved so a loaded run logs exactly what the original
   * would have; rebuilt from tribe relations when absent (older saves).
   */
  diplomacy?: {
    wars: number[];
    alliances: number[];
    feuds: number[];
    /**
     * Tribe pairs (pair keys) with an old rivalry (a scenario's `rivalries`, inherited by daughter tribes): their
     * enmity cools much more slowly than other relations, and the rivalry ends with peace. Unlike the other lists
     * this one shapes the run (social.ts), so it is part of hash(). Absent = none.
     */
    rivals?: number[];
  };
  /**
   * The tribe the user called their own (absent = none). Kept with the world and in saves; the simulation never
   * reads it and it is not part of the hash.
   */
  myTribe?: TribeId;
  /** The goal the user chose for this run (absent = free play). Kept and ignored by the simulation like `myTribe`. */
  goal?: GoalState;
  /**
   * Creatures the user marked as favorites, in the order they were marked (absent = none), at most
   * LIMITS.favorites. Kept with the world and in saves; the simulation keeps the stories of them and their families.
   */
  favorites?: AgentId[];
  /**
   * Records of dead favorites, their parents and their children that the full lineage registry has let go of, the
   * oldest first (absent = none). For the user only: no part of the simulation reads them, so a world goes on, and
   * hash() stays, the same with and without favorites.
   */
  remembered?: LineageRecord[];
  /**
   * Epidemic log bookkeeping (disease.ts): saved so a loaded run reports the same deaths and peak. `cases` and
   * `recovered` count who caught it and who got over it since the last time nobody was ill; absent while an
   * epidemic that began in an older version (which did not count them) is still going on. `told` is how many the
   * last outbreak entry said were infected, `spread` whether "Epidemic spreading" was logged since, and `outbreak`
   * the plagues that broke out (how many, whether all by the user, where the first one was; radius 0: everywhere).
   */
  epidemic?: {
    fresh: boolean;
    active: boolean;
    pandemic: boolean;
    deaths: number;
    peak: number;
    cases?: number;
    recovered?: number;
    told?: number;
    spread?: boolean;
    outbreak?: { n: number; user: boolean; x: number; y: number; radius: number };
  };
  /** What the event log has told so far (beats.ts); absent in older saves. */
  told?: ToldState;
}

/** What the event log has told so far (beats.ts), so that every record and every occasion is told once. */
export interface ToldState {
  /** Most children and most kills of one creature that were told, and whether any killing was. */
  kids: number;
  kills: number;
  blood: boolean;
  /** False until the first creature has starved, and until the first one has died of a disease (absent: unknown). */
  hunger?: boolean;
  ill?: boolean;
  /** Greatest age told, in whole days. */
  age: number;
  /** Most living descendants of a creature whose death was told. */
  line: number;
  /** Highest generation told (10, 20, ...); absent before the first one, and in older saves. */
  gen?: number;
  /** Peoples (the first tribe of each family of tribes) that have met another people. */
  met: TribeId[];
  /** For each living tribe: its largest size since its last fall was told, how many creatures lived then, and when. */
  high: Record<TribeId, [members: number, population: number, tick: number]>;
  /** Creatures that starved lately: every death counts 1 and fades within about half a day. */
  starved: number;
  /** A famine under way: when it was told, how many have starved and how many tribes have come to an end in it. */
  famine?: { from: number; starved: number; tribes: number };
}

// ---------------------------------------------------------------- scenarios
/** Procedural world-generation knobs (world.ts). All optional; sensible defaults. */
export interface WorldGenOptions {
  /** Fraction-ish threshold for water (0..1). Default 0.3. */
  waterLevel?: number;
  /** Threshold controlling forest coverage (0..1). Default 0.5. */
  forestLevel?: number;
  /** Desert coverage (0..1). Default 0.15. */
  desertLevel?: number;
  /** Mountain coverage (0..1). Default 0.12. */
  mountainLevel?: number;
  /** Noise feature scale in tiles. Default 40. */
  noiseScale?: number;
  /** Global fertility multiplier (0..2). Default 1. */
  fertility?: number;
  /** 'none' | 'river' (vertical river with fords) | 'mountains' (vertical range with passes). */
  divide?: 'none' | 'river' | 'mountains';
  /**
   * An archipelago: one island around each of these points (world units), with deep water along every border between two
   * of them. The first is the hub: one narrow, shallow crossing leads from it to each of the others, and there is no
   * other way from island to island. At least two points; replaces `divide`.
   */
  islands?: { x: number; y: number }[];
  /** Fill the map edge with deep water (island). Default true. */
  island?: boolean;
  /** Initial food fill as fraction of capacity (0..1). Default 0.7. */
  initialFood?: number;
}

/** Declarative, serialisable experiment definition (presets.ts). */
export interface ScenarioDef {
  id: string;
  name: string;
  tagline: string;
  description: string;
  /** What the user should watch for. */
  lookFor: string[];
  config: Partial<SimConfig>;
  world: WorldGenOptions;
  populations: SpawnSpec[];
  scheduled: ScheduledEvent[];
  /**
   * Old rivalries between founding tribes, by tribe name (Simulation.create applies them once the populations
   * have spawned): `relation` (-1..1) is the starting attitude of the two tribes toward each other, and the
   * enmity cools slowly (social.ts: SOCIAL_TUNING.rivalDrift). Optional.
   */
  rivalries?: { a: string; b: string; relation: number }[];
}
