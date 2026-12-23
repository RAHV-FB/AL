/**
 * Simulation orchestrator (lead-owned). Pure logic — no DOM access.
 *
 * Tick order (deterministic):
 *   1. scheduled scenario events, replayed interventions, queued user interventions
 *   2. environment clock (day/night, seasons, temperature)       → ecology.updateEnvironment
 *   3. disasters (progress, effects, random spawning)            → disasters.updateDisasters
 *   4. plant regrowth / fertility                                → ecology.updateResources
 *   5. spatial index rebuild
 *   6. per agent (array order): think (when cooldown expires) → act → updateVitals
 *   7. disease transmission/progression                          → disease.updateDisease
 *   8. social systems (tribes, relations, territory, roles)      → social.updateSocial
 *   9. flush deaths (compaction) and births (append)
 *  10. statistics sampling                                       → stats.updateStats
 *  11. tick++
 */
import { DISASTER_RNG_SALT, Rng } from './rng';
import { SpatialHash } from './spatial';
import { DEFAULT_CONFIG } from './config';
import { LIMITS, MAX_ID, MAX_TICK, MAX_TRIBE_ID, SAVE_VERSION, TERRAIN_INFO } from './constants';
import { agentName, tribeName } from './names';
import { pickTribeHue } from './tribePalette';
import {
  ACTIONS,
  DEATH_CAUSES,
  DISASTER_KINDS,
  NONE,
  type Agent,
  type AgentId,
  type DeathCause,
  type EventCategory,
  type Intervention,
  type InterventionRecord,
  type LineageRecord,
  type Role,
  type ScenarioDef,
  type SimConfig,
  type SimEvent,
  type SimState,
  type TerrainType,
  type Tribe,
  type TribeId,
} from './types';
import { generateWorld } from './world';
import { initEnvironment, updateEnvironment, updateResources } from './ecology';
import { noteDisasterDeath, settleClimate, updateDisasters } from './disasters';
import { updateDisease } from './disease';
import { think, act } from './brain';
import { updateVitals } from './lifecycle';
import { keepStory, pruneStories, rememberFamilies } from './lifelog';
import { foundersText } from './beats';
import { declareRivalry, recountMembers, updateSocial } from './social';
import { createStatsState, updateStats } from './stats';
import { applyIntervention, normalizeIntervention } from './interventions';
import { resetNavBudget } from './pathfinding';
import { noteArrival, noteDeath, openBooks } from './tribeBooks';

export interface CreateOptions {
  scenario: ScenarioDef;
  /** Overrides the scenario/default seed. */
  seed?: number;
  /** Extra config overrides applied after the scenario's. */
  config?: Partial<SimConfig>;
  /** Interventions to replay at their recorded ticks (for "restart & replay"). */
  replay?: InterventionRecord[];
}

const EMPTY_ROLES = (): Record<Role, number> => ({ none: 0, forager: 0, warrior: 0, caretaker: 0, explorer: 0 });
const ROLE_ORDER: Role[] = ['none', 'forager', 'warrior', 'caretaker', 'explorer'];

export class Simulation {
  state: SimState;
  rng: Rng;
  /**
   * Separate stream for scheduling random disasters (when, which kind, how big, how strong, how long),
   * derived from the seed alone. Nothing else draws from it, so an intervention that changes how the
   * main stream is consumed leaves the random-disaster schedule of a seed untouched.
   */
  disasterRng: Rng;
  spatial: SpatialHash;
  /** Indexes over state (rebuilt on load; maintained incrementally). */
  readonly agentById = new Map<AgentId, Agent>();
  readonly tribeById = new Map<TribeId, Tribe>();
  readonly lineageById = new Map<AgentId, LineageRecord>();
  /** Reusable scratch array for spatial queries inside a single function (do not hold across calls). */
  readonly scratch: Agent[] = [];

  private pendingBirths: Agent[] = [];
  private stepping = false;
  /** True while step() applies interventions (phase 1, before any agent is processed). */
  intervening = false;
  private deadThisTick = 0;
  /** How many dead creatures still have their story (LineageRecord.story). */
  private stories = 0;
  /**
   * True while experiment setup or a scheduled scenario event runs: the events it logs as 'intervention'
   * are filed under 'scenario', so the user's own interventions ("You") stay apart.
   */
  scripted = false;
  /**
   * The running scheduled event's note: the disaster it starts or the group that arrives uses it as its entry (then
   * clears it). Empty while the founding groups are placed: they are told in the entry of the start.
   */
  scriptNote: string | null = null;
  /** Bumped whenever an existing event's text changes (a brush stroke's running total), so views redraw it. */
  eventEdits = 0;

  /** World size in world units. */
  readonly worldW: number;
  readonly worldH: number;

  private constructor(state: SimState, rng: Rng) {
    this.state = state;
    this.rng = rng;
    this.disasterRng = new Rng(state.config.seed, DISASTER_RNG_SALT);
    if (Array.isArray(state.disasterRngState) && state.disasterRngState.length === 4) this.disasterRng.setState(state.disasterRngState);
    state.disasterRngState = this.disasterRng.getState();
    this.worldW = state.world.width * state.world.tileSize;
    this.worldH = state.world.height * state.world.tileSize;
    this.spatial = new SpatialHash(this.worldW, this.worldH, 32);
    this.reindex();
  }

  // ------------------------------------------------------------ construction

  static create(opts: CreateOptions): Simulation {
    const scenario = opts.scenario;
    const config: SimConfig = { ...DEFAULT_CONFIG, ...scenario.config, ...(opts.config ?? {}) };
    if (opts.seed !== undefined) config.seed = opts.seed >>> 0;
    const rng = new Rng(config.seed);
    const worldRng = new Rng(config.seed, 1);
    const world = generateWorld(config, worldRng, scenario.world ?? {});
    const state: SimState = {
      version: SAVE_VERSION,
      scenarioId: scenario.id,
      config,
      tick: 0,
      rngState: rng.getState(),
      nextAgentId: 1,
      nextTribeId: 1,
      nextEventId: 1,
      nextDisasterId: 1,
      world,
      env: initEnvironment(config),
      agents: [],
      tribes: [],
      lineage: [],
      events: [],
      disasters: [],
      // whole, non-negative ticks: processScheduled() fires an event when its tick equals the clock.
      // A repeat must be a whole number of ticks too (as when loading a save), else it is dropped.
      scheduled: (scenario.scheduled ?? [])
        .filter((e) => e && Number.isFinite(e.tick))
        .map((e) => {
          const ev = { ...e, tick: Math.max(0, Math.round(e.tick)), intervention: structuredCloneSafe(e.intervention) };
          if (ev.repeat !== undefined && !(Number.isInteger(ev.repeat) && ev.repeat > 0)) delete ev.repeat;
          return ev;
        }),
      interventionLog: [],
      stats: createStatsState(),
    };
    if (opts.config && Object.keys(opts.config).length) state.startConfig = { ...opts.config };
    const sim = new Simulation(state, rng);
    sim.scripted = true;
    sim.scriptNote = ''; // the founding groups get no entries of their own (interventions.ts, spawn)
    for (const pop of scenario.populations ?? []) {
      applyIntervention(sim, { kind: 'spawn', ...pop });
    }
    sim.scriptNote = null;
    sim.scripted = false;
    sim.flush();
    if (opts.replay) {
      // step() applies the queue head-first, so it must be in tick order (stable: same-tick entries keep
      // their recorded order); entries without a usable tick would block the queue forever.
      const replay = opts.replay
        .filter((r) => r && typeof r.tick === 'number' && Number.isFinite(r.tick))
        .map((r) => ({ tick: r.tick, intervention: structuredCloneSafe(r.intervention) }))
        .sort((p, q) => p.tick - q.tick);
      if (replay.length) state.pendingReplay = replay;
    }
    sim.log('scenario', 'info', `Experiment "${scenario.name}" started (seed ${config.seed})${foundersText(sim)}.`, state.tribes.length ? { tribes: state.tribes.slice(0, 12).map((t) => t.id) } : undefined);
    // old rivalries between founding tribes (by name): a starting attitude whose enmity cools only slowly
    for (const rv of scenario.rivalries ?? []) {
      if (!rv || typeof rv.a !== 'string' || typeof rv.b !== 'string') continue;
      const ta = state.tribes.find((t) => t.name === rv.a && t.extinctTick === -1);
      const tb = state.tribes.find((t) => t.name === rv.b && t.extinctTick === -1);
      if (ta && tb && ta !== tb) declareRivalry(sim, ta, tb, rv.relation);
    }
    state.rngState = rng.getState(); // spawning the founders used the generator
    return sim;
  }

  /** Rebuild a simulation from a validated SimState (see persistence.ts). */
  static fromState(state: SimState): Simulation {
    const rng = new Rng(state.config.seed);
    rng.setState(state.rngState);
    return new Simulation(state, rng);
  }

  get config(): SimConfig {
    return this.state.config;
  }

  get tick(): number {
    return this.state.tick;
  }

  /** Rebuild maps from state arrays. */
  reindex(): void {
    this.agentById.clear();
    for (const a of this.state.agents) this.agentById.set(a.id, a);
    this.tribeById.clear();
    for (const t of this.state.tribes) this.tribeById.set(t.id, t);
    this.lineageById.clear();
    this.stories = 0;
    for (const l of this.state.lineage) {
      this.lineageById.set(l.id, l);
      if (l.story) this.stories++;
    }
    this.spatial.rebuild(this.state.agents);
  }

  // ------------------------------------------------------------ main loop

  /** Queue a user intervention; applied (and recorded) at the start of the next tick. */
  enqueue(iv: Intervention): void {
    (this.state.pendingQueue ??= []).push(iv);
  }

  /** Number of "restart & replay" entries still waiting to be applied. */
  get pendingReplayCount(): number {
    return this.state.pendingReplay?.length ?? 0;
  }

  /** Advance one tick. */
  step(): void {
    const s = this.state;
    if (s.tick >= MAX_TICK) return; // the end of time: later ticks could not be saved (see constants.ts)
    this.stepping = true;
    this.deadThisTick = 0;
    resetNavBudget(this); // every tick starts with the full route-search budget (also after a load)

    // 1. scheduled + replayed + user interventions. Nothing iterates the agent array yet, so agents they
    //    spawn join the world at once: later interventions of this tick (remove, paint, …), the agent
    //    loop and the tribe recount all see them. Agents they kill leave the world right after this phase,
    //    as they do when the interventions were applied while paused (applyPending).
    this.applyDue();
    if (this.deadThisTick) this.flush();
    // the first row of the statistics is the world before anything has happened in it
    if (s.tick === 0) updateStats(this);

    // 2-4. environment
    updateEnvironment(this);
    updateDisasters(this);
    updateResources(this);

    // 5. spatial index
    this.spatial.rebuild(s.agents);

    // 6. agents
    const agents = s.agents;
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      if (!a.alive) continue;
      if (a.decisionCooldown <= 0) think(this, a);
      else a.decisionCooldown--;
      if (!a.alive) continue;
      act(this, a);
      if (!a.alive) continue;
      updateVitals(this, a);
    }

    // 7-8. disease & social
    updateDisease(this);
    updateSocial(this);

    // 9. births / deaths. The next tick indexes the agents anew before anyone looks (phase 5), so this
    //    re-index waits until somebody asks in between (and then finds what a loaded save would build)
    this.flush();
    this.spatial.rebuildLater(s.agents);

    // 10. stats
    updateStats(this);

    s.tick++;
    s.rngState = this.rng.getState();
    s.disasterRngState = this.disasterRng.getState();
    this.stepping = false;
  }

  /**
   * Phase 1 of a tick: scheduled scenario events and replayed entries due now, then the user's queue.
   * Safe to run more than once in a tick (applyPending, then step): what was applied is gone from the
   * queues and fired scheduled events are not fired again.
   */
  private applyDue(): void {
    const s = this.state;
    this.intervening = true;
    try {
      if (s.scheduled.length) this.processScheduled();
      const rq = s.pendingReplay;
      if (rq) {
        while (rq.length && rq[0].tick <= s.tick) {
          const r = rq.shift()!;
          this.applyRecorded(r.intervention);
        }
        if (!rq.length) delete s.pendingReplay;
      }
      const q = s.pendingQueue;
      if (q) {
        delete s.pendingQueue;
        for (const iv of q) this.applyRecorded(iv);
      }
    } finally {
      this.intervening = false;
      settleClimate(this);
    }
  }

  /**
   * Apply queued interventions now, without advancing time: while paused, edits show at once and the
   * tick stays put. This is exactly phase 1 of the coming step() (same order, same tick, recorded the
   * same way, and the agents it kills leave the world at once), so a run edited while paused replays
   * identically, and a save taken meanwhile continues identically too.
   */
  applyPending(): void {
    if (this.stepping) return;
    if (!this.state.pendingQueue?.length) return;
    this.stepping = true;
    try {
      this.applyDue();
    } finally {
      this.stepping = false;
    }
    if (this.deadThisTick) this.flush();
  }

  /** Run n ticks (headless). */
  run(n: number): void {
    for (let i = 0; i < n; i++) this.step();
  }

  private processScheduled(): void {
    const s = this.state;
    for (const ev of s.scheduled) {
      if (ev.tick === s.tick) {
        this.scripted = true;
        this.scriptNote = ev.note || null;
        this.applyOne(structuredCloneSafe(ev.intervention));
        this.scripted = false;
        // a scheduled disaster takes the note as its start entry (and clears it): one entry, not three
        if (this.scriptNote) this.log('environment', 'major', this.scriptNote);
        this.scriptNote = null;
        if (ev.repeat && ev.repeat > 0) ev.tick += ev.repeat;
      }
    }
    // every event due now has fired (a repeating one moved on), so keep only later ones: a second
    // pass in the same tick (applyPending, then step) must not fire them again
    s.scheduled = s.scheduled.filter((e) => e.tick > s.tick);
  }

  /**
   * Record and apply a user / replayed intervention. The canonical form (finite numbers, handler
   * defaults filled in, JSON-safe) is both what gets recorded and what gets applied, so a replay —
   * also of a log that went through a save file — re-applies exactly what the original run applied.
   * Interventions that cannot have any effect (unknown kind, no target point, …) are not recorded.
   */
  private applyRecorded(iv: Intervention): void {
    const s = this.state;
    const n = normalizeIntervention(iv, this);
    if (!n) return;
    s.interventionLog.push({ tick: s.tick, intervention: n });
    if (s.interventionLog.length > LIMITS.interventionLog) {
      s.interventionLog.shift();
      s.interventionLogDropped = (s.interventionLogDropped ?? 0) + 1;
      if (s.interventionLogDropped === 1) {
        this.log('intervention', 'bad', `You have changed this world more than ${LIMITS.interventionLog} times. The oldest of these changes are no longer kept, so a replay of this run is no longer exact.`);
      }
    }
    this.applyOne(n);
  }

  /** Apply one intervention. When it adds or removes creatures, the member counts of the tribes follow at once. */
  private applyOne(iv: Intervention): void {
    const n = this.state.agents.length;
    const dead = this.deadThisTick;
    applyIntervention(this, iv);
    if (this.state.agents.length !== n || this.deadThisTick !== dead) recountMembers(this);
  }

  /** Remove dead agents and append newborns. Safe to call outside step(). */
  flush(): void {
    const s = this.state;
    const agents = s.agents;
    let w = 0;
    for (let r = 0; r < agents.length; r++) {
      const a = agents[r];
      if (a.alive) agents[w++] = a;
      else this.agentById.delete(a.id);
    }
    agents.length = w;
    // every agent killed so far has just left the array, so `population` must stop subtracting them
    // (otherwise it under-counts until the next step() and canSpawn() lets spawns exceed maxAgents)
    this.deadThisTick = 0;
    if (this.pendingBirths.length) {
      for (const b of this.pendingBirths) {
        if (b.alive) agents.push(b);
        else this.agentById.delete(b.id); // died in the tick it was born
      }
      this.pendingBirths.length = 0;
    }
    if (s.lineage.length > LIMITS.lineage) this.pruneLineage();
  }

  // ------------------------------------------------------------ agents

  /** Allocate a fresh agent id. */
  newAgentId(): AgentId {
    return this.state.nextAgentId++;
  }

  newName(): string {
    return agentName(this.rng);
  }

  /** Living agents + agents born this tick (not yet flushed). */
  get population(): number {
    return this.state.agents.length + this.pendingBirths.length - this.deadThisTick;
  }

  /** True if another agent may be added without exceeding config.maxAgents. */
  canSpawn(): boolean {
    return this.population < this.config.maxAgents && this.state.nextAgentId <= MAX_ID;
  }

  /**
   * Register a newly created agent (from lifecycle.createAgent). Born during a tick's agent / social
   * phases it joins the world at the end of the tick; outside a tick, or spawned by an intervention at
   * the start of one, it is added immediately.
   * Also creates its lineage record and bumps birth counters when it has parents.
   */
  addAgent(agent: Agent): void {
    const rec: LineageRecord = {
      id: agent.id,
      name: agent.name,
      parents: [agent.parents[0], agent.parents[1]],
      generation: agent.generation,
      birthTick: agent.birthTick,
      deathTick: -1,
      deathCause: null,
      hue: agent.traits.hue,
      tribeId: agent.tribeId,
      offspring: 0,
      story: undefined, // declared so every record keeps one shape
    };
    this.state.lineage.push(rec);
    this.lineageById.set(rec.id, rec);
    noteArrival(this, agent);
    if (agent.parents[0] !== NONE) {
      this.state.stats.counters.births++;
      this.state.stats.totals.births++;
      for (const pid of agent.parents) {
        const pr = this.lineageById.get(pid);
        if (pr) pr.offspring++;
      }
    } else if (this.state.stats.samples.length > 0) {
      // not born here: added by the user or by the experiment's script (the founders come before the first sample)
      const c = this.state.stats.counters;
      c.added = (c.added ?? 0) + 1;
    }
    // known by id at once, also before it joins the array: its parents bond with it in this same tick, and a
    // child that getAgent() could not find looked dead, so its link was the first to go from a full list
    this.agentById.set(agent.id, agent);
    if (this.stepping && !this.intervening) this.pendingBirths.push(agent);
    else this.state.agents.push(agent);
  }

  /** Kill an agent (idempotent). It is removed from the world at the end of the tick. */
  killAgent(agent: Agent, cause: DeathCause): void {
    if (!agent.alive) return;
    agent.alive = false;
    agent.deathTick = this.state.tick;
    agent.deathCause = cause;
    agent.health = 0;
    this.deadThisTick++;
    const c = this.state.stats.counters;
    c.deaths++;
    c.deathsByCause[cause] = (c.deathsByCause[cause] ?? 0) + 1;
    this.state.stats.totals.deaths++;
    noteDisasterDeath(this, agent, cause);
    noteDeath(this, agent, cause);
    const rec = this.lineageById.get(agent.id);
    if (rec) {
      rec.deathTick = this.state.tick;
      rec.deathCause = cause;
      rec.tribeId = agent.tribeId;
      rec.story = keepStory(agent);
      if (++this.stories > LIMITS.stories * 1.1) this.stories = pruneStories(this.state);
    }
    if (!this.stepping) this.flush();
  }

  /** Lookup a living agent (undefined if dead/unknown — always handle that). */
  getAgent(id: AgentId): Agent | undefined {
    if (id === NONE) return undefined;
    const a = this.agentById.get(id);
    return a && a.alive ? a : undefined;
  }

  private pruneLineage(): void {
    const s = this.state;
    const excess = s.lineage.length - Math.floor(LIMITS.lineage * 0.9);
    const gone: LineageRecord[] = [];
    const keep: LineageRecord[] = [];
    for (const rec of s.lineage) {
      if (gone.length < excess && rec.deathTick !== -1) {
        this.lineageById.delete(rec.id);
        gone.push(rec);
      } else keep.push(rec);
    }
    rememberFamilies(s, gone);
    s.lineage = keep;
  }

  // ------------------------------------------------------------ tribes

  /** Create & register a tribe. */
  createTribe(founder: Agent | null, x: number, y: number, name?: string, hue?: number, parentTribeId: TribeId = NONE): Tribe {
    const s = this.state;
    const tribeLabel = name ?? tribeName(this.rng);
    // the RNG roll stays (same stream as before); the colour slot is then chosen apart from the living
    // tribes (a split-off tribe always gets the most distinct one, never its parent's), or shared with a small
    // tribe far away when all are taken
    const wanted = hue ?? Math.floor(this.rng.next() * 360);
    const t: Tribe = {
      id: s.nextTribeId++,
      name: tribeLabel,
      hue: pickTribeHue(s.tribes, wanted, parentTribeId !== NONE, x, y),
      foundedTick: s.tick,
      founderId: founder ? founder.id : NONE,
      homeX: x,
      homeY: y,
      stockpile: 0,
      members: 0,
      peakMembers: 0,
      totalJoined: 0,
      extinctTick: -1,
      relations: {},
      territory: 0,
      roles: EMPTY_ROLES(),
      meanGenes: [],
      parentTribeId,
    };
    s.tribes.push(t);
    this.tribeById.set(t.id, t);
    openBooks(this, t, founder);
    // cap stored tribes: drop the one that has been gone longest
    if (s.tribes.length > LIMITS.tribesKept) {
      let idx = -1;
      for (let i = 0; i < s.tribes.length; i++) {
        const end = s.tribes[i].extinctTick;
        if (end !== -1 && (idx < 0 || end < s.tribes[idx].extinctTick)) idx = i;
      }
      if (idx >= 0) {
        this.tribeById.delete(s.tribes[idx].id);
        s.tribes.splice(idx, 1);
      }
    }
    return t;
  }

  /**
   * Whether a new tribe may be founded: at most LIMITS.tribesKept living tribes, so the stored list
   * (living plus recent extinct, trimmed in createTribe) never grows past that cap.
   */
  canFoundTribe(): boolean {
    if (this.state.nextTribeId > MAX_TRIBE_ID) return false;
    let living = 0;
    for (const t of this.state.tribes) if (t.extinctTick === -1) living++;
    return living < LIMITS.tribesKept;
  }

  getTribe(id: TribeId): Tribe | undefined {
    if (id === NONE) return undefined;
    return this.tribeById.get(id);
  }

  // ------------------------------------------------------------ events

  log(
    category: EventCategory,
    severity: SimEvent['severity'],
    message: string,
    extra?: Pick<SimEvent, 'x' | 'y' | 'agentId' | 'tribeId' | 'agents' | 'tribes'>,
  ): void {
    const s = this.state;
    if (category === 'intervention' && this.scripted) category = 'scenario';
    s.events.push({ id: s.nextEventId++, tick: s.tick, category, severity, message, ...(extra ?? {}) });
    if (s.events.length > LIMITS.events) s.events.splice(0, s.events.length - LIMITS.events);
  }

  // ------------------------------------------------------------ tile helpers

  /** Tile index for world coords, or -1 when outside the map. */
  tileIndex(x: number, y: number): number {
    const w = this.state.world;
    const tx = Math.floor(x / w.tileSize);
    const ty = Math.floor(y / w.tileSize);
    if (tx < 0 || ty < 0 || tx >= w.width || ty >= w.height) return -1;
    return ty * w.width + tx;
  }

  terrainAt(x: number, y: number): TerrainType | -1 {
    const i = this.tileIndex(x, y);
    return i < 0 ? -1 : (this.state.world.terrain[i] as TerrainType);
  }

  passableAt(x: number, y: number): boolean {
    const i = this.tileIndex(x, y);
    return i >= 0 && TERRAIN_INFO[this.state.world.terrain[i] as TerrainType].passable;
  }

  /** Movement multiplier at a position (0 if impassable). */
  moveCostAt(x: number, y: number): number {
    const i = this.tileIndex(x, y);
    return i < 0 ? 0 : TERRAIN_INFO[this.state.world.terrain[i] as TerrainType].moveCost;
  }

  /** Clamp a coordinate pair inside the world bounds. */
  clampX(x: number): number {
    return x < 0.5 ? 0.5 : x > this.worldW - 0.5 ? this.worldW - 0.5 : x;
  }

  clampY(y: number): number {
    return y < 0.5 ? 0.5 : y > this.worldH - 0.5 ? this.worldH - 0.5 : y;
  }

  // ------------------------------------------------------------ diagnostics

  /**
   * Deterministic fingerprint of the simulation state (for tests). Covers everything that feeds
   * back into the trajectory or that a replay / save → load must reproduce: counters and RNG,
   * config, clock, every agent field that persists between ticks (vitals, kinematics, behaviour
   * timers, targets, disease, relationships, memories, children), tribes incl. diplomacy, the
   * lineage registry, disasters, schedules, the event log, statistics and every world layer.
   * Only derived / presentational agent fields (traits, utilities, thought, history) are skipped.
   * `{ events: false }` leaves out the event log (and nextEventId) to compare trajectories alone.
   */
  hash(opts: { events?: boolean } = {}): string {
    const withEvents = opts.events !== false;
    let h1 = 0x811c9dc5 | 0;
    let h2 = 0x01000193 | 0;
    const mix = (v: number) => {
      // quantise floats to 1e-6 to get a stable integer stream
      const q = Number.isFinite(v) ? Math.round(v * 1e6) | 0 : 0x7fffffff;
      h1 = Math.imul(h1 ^ q, 0x01000193);
      h2 = Math.imul(h2 ^ (q >>> 7) ^ h1, 0x5bd1e995);
    };
    const mixStr = (str: string) => {
      mix(str.length);
      for (let i = 0; i < str.length; i++) mix(str.charCodeAt(i));
    };
    const opt = (v: number | undefined) => (v === undefined ? -7 : v);
    const s = this.state;
    mix(s.tick);
    // the live generator: state.rngState is only a snapshot refreshed by step() (and saved by serializeSim)
    for (const v of this.rng.getState()) mix(v);
    for (const v of this.disasterRng.getState()) mix(v);
    mix(s.nextAgentId);
    mix(s.nextTribeId);
    if (withEvents) mix(s.nextEventId);
    mix(s.nextDisasterId);
    mixStr(s.scenarioId);
    const cfg = s.config as unknown as Record<string, number | boolean>;
    for (const k of Object.keys(DEFAULT_CONFIG)) {
      const v = cfg[k];
      mix(typeof v === 'boolean' ? (v ? 1 : 0) : v);
    }
    const e = s.env;
    mix(e.timeOfDay); mix(e.daylight); mix(e.day); mix(e.season); mix(e.seasonProgress); mix(e.year); mix(e.temperature); mix(e.tempOffset); mix(e.seasonGrowth);

    mix(s.agents.length);
    for (const a of s.agents) {
      mix(a.id); mix(a.x); mix(a.y); mix(a.health); mix(a.food); mix(a.energy); mix(a.carried); mix(a.tribeId); mix(a.age);
      for (const g of a.genes) mix(g);
      mix(a.alive ? 1 : 0); mix(a.generation); mix(a.parents[0]); mix(a.parents[1]); mix(a.birthTick);
      mix(a.vx); mix(a.vy); mix(a.heading);
      mix(ACTIONS.indexOf(a.action)); mix(a.actionTicks); mix(a.targetX); mix(a.targetY); mix(a.targetId); mix(a.decisionCooldown);
      mix(a.reproCooldown); mix(a.offspring); mix(ROLE_ORDER.indexOf(a.role));
      mix(a.skills.forage); mix(a.skills.combat); mix(a.skills.social);
      mix(a.infection); mix(a.virulence); mix(a.immuneTicks); mix(a.lastAttackerId);
      mix(opt(a.fear)); mix(opt(a.sinceMeal)); mix(opt(a.diseaseHp));
      const rt = a.route;
      mix(rt ? 1 : 0);
      if (rt) {
        mix(rt.gx); mix(rt.gy); mix(rt.i); mix(rt.t); mix(rt.v); mix(rt.fail ? 1 : 0); mix(rt.pts.length);
        mix(opt(rt.b)); mix(opt(rt.bt)); mix(opt(rt.p)); mix(rt.wait ? 1 : 0); mix(opt(rt.w));
        for (const p of rt.pts) mix(p);
      }
      const tk = a.trek;
      mix(tk ? 1 : 0);
      if (tk) { mix(tk.x); mix(tk.y); mix(tk.until); mix(tk.kind === 'raid' ? 1 : 0); mix(opt(tk.tribe)); }
      const st = a.stats;
      mix(st.foodEaten); mix(st.distance); mix(st.kills); mix(st.shared); mix(st.received); mix(st.fights);
      mix(a.children.length);
      for (const c of a.children) mix(c);
      mix(a.relationships.length);
      for (const r of a.relationships) { mix(r.id); mix(r.affinity); mix(r.kin); mix(r.lastTick); mix(r.interactions); }
      mix(a.memory.food.length);
      for (const m of a.memory.food) { mix(m.x); mix(m.y); mix(m.value); mix(m.tick); }
      mix(a.memory.danger.length);
      for (const m of a.memory.danger) { mix(m.x); mix(m.y); mix(m.value); mix(m.tick); }
    }
    mix(s.tribes.length);
    for (const t of s.tribes) {
      mix(t.id); mix(t.stockpile); mix(t.members); mix(t.homeX); mix(t.homeY);
      mix(t.extinctTick); mix(t.foundedTick); mix(t.founderId); mix(t.peakMembers); mix(t.totalJoined); mix(t.territory); mix(t.hue); mix(t.parentTribeId);
      for (const k of Object.keys(t.relations)) { mix(Number(k)); mix(t.relations[Number(k)]); }
      for (const r of ROLE_ORDER) mix(t.roles[r] ?? 0);
      for (const g of t.meanGenes) mix(g);
      mixStr(t.name);
    }
    // old rivalries shape the run (slow cooling); the other diplomacy lists only feed the event log
    const rivals = s.diplomacy?.rivals;
    mix(rivals ? rivals.length : -1);
    if (rivals) for (const k of rivals) { mix(Math.floor(k / 1048576)); mix(k % 1048576); }
    mix(s.lineage.length);
    for (const l of s.lineage) { mix(l.id); mix(l.deathTick); mix(DEATH_CAUSES.indexOf(l.deathCause as DeathCause)); mix(l.offspring); mix(l.tribeId); }
    mix(s.disasters.length);
    for (const d of s.disasters) {
      mix(d.id); mix(DISASTER_KINDS.indexOf(d.kind)); mix(d.x); mix(d.y); mix(d.radius); mix(d.startTick); mix(d.duration); mix(d.intensity); mix(d.active ? 1 : 0);
    }
    mix(s.scheduled.length);
    for (const ev of s.scheduled) { mix(ev.tick); mix(opt(ev.repeat)); mixStr(ev.intervention.kind); }
    mix(s.interventionLog.length);
    mix(opt(s.interventionLogDropped));
    for (const r of s.interventionLog) { mix(r.tick); mixStr(r.intervention.kind); }
    if (withEvents) {
      mix(s.events.length);
      for (const ev of s.events) { mix(ev.id); mix(ev.tick); mixStr(ev.message); }
    }
    const stats = s.stats;
    mix(stats.samples.length);
    mix(stats.totals.births); mix(stats.totals.deaths); mix(stats.totals.peakPopulation); mix(stats.totals.peakTick);
    mix(stats.counters.births); mix(stats.counters.deaths); mix(stats.counters.fights); mix(stats.counters.shares);
    for (const c of DEATH_CAUSES) mix(stats.counters.deathsByCause[c] ?? 0);
    const last = stats.samples[stats.samples.length - 1];
    if (last) { mix(last.tick); mix(last.population); mix(last.births); mix(last.deaths); }

    const w = s.world;
    mix(w.terrainVersion);
    mix(w.navVersion ?? 0);
    const f = w.food;
    let sum = 0;
    for (let i = 0; i < f.length; i++) sum += f[i] * ((i % 97) + 1);
    mix(sum);
    let fert = 0;
    let base = 0;
    let climate = 0;
    for (let i = 0; i < w.fertility.length; i++) {
      const k = (i % 89) + 1;
      fert += w.fertility[i];
      base += w.baseFertility[i] * k;
      climate += w.climateMod[i] * k;
    }
    mix(fert);
    mix(base);
    mix(climate);
    let terr = 0;
    let owner = 0;
    for (let i = 0; i < w.terrain.length; i++) {
      terr = (terr * 31 + w.terrain[i]) | 0;
      owner = (owner * 31 + w.territory[i]) | 0;
    }
    mix(terr);
    mix(owner);
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }
}

/** Deep-clone plain JSON data (interventions). */
export function structuredCloneSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
