// OWNER: Simulation Core agent.
/**
 * User / scenario interventions. Every intervention is first reduced to its canonical form
 * (normalizeIntervention: finite numbers, the handlers' defaults filled in, JSON-safe), then
 * applied by a handler that is deterministic (randomness only from sim.rng, agents walked in
 * array order) and logs a short 'intervention' event. Simulation records the canonical form, so a
 * replay — also one of a log that went through a save file — applies exactly the same thing.
 */
import type { Simulation } from './simulation';
import { DEFAULT_CONFIG, PARAM_SPECS } from './config';
import { LIMITS, TERRAIN_INFO } from './constants';
import { landDone } from './deeds';
import { startDisaster } from './disasters';
import { cure } from './disease';
import { expressTraits, randomGenes } from './genetics';
import { addHistory, createAgent } from './lifecycle';
import { cutText } from './logtext';
import { foundTribe, joinTribe, theTribe } from './social';
import { defaultFertility, findPassableNear } from './world';
import { sq } from './math';
import {
  DISASTER_KINDS,
  GENES,
  NONE,
  TERRAIN_COUNT,
  type Agent,
  type AgentId,
  type DisasterKind,
  type GenomeTemplate,
  type Intervention,
  type SimEvent,
  type SimConfig,
  type SpawnSpec,
  type TerrainType,
  type Tribe,
} from './types';

/** One-sentence explanations of every intervention (for tooltips / help panels). */
export const INTERVENTION_HELP: Record<Intervention['kind'], string> = {
  spawn: 'Add a group of adult creatures with the chosen genes. They can stay without a tribe, start a new one or join one that is there.',
  remove: 'Remove every creature inside the brush circle.',
  killAgent: 'Remove one chosen creature from the world.',
  addFood: "Add food to every tile under the brush, up to 1.5 times the tile's normal capacity.",
  removeFood: 'Remove all standing food from the tiles under the brush.',
  paintTerrain: 'Build walls and change the land. Creatures left on impassable tiles move to the nearest open ground, or die if there is none nearby.',
  fertilize: 'Make the soil under the brush richer, so it holds more food and regrows faster. Negative amounts make it poorer.',
  disaster: 'Start a drought, blight, plague, meteor, cold snap or abundance around a point. Radius 0 covers the whole world, except for a meteor, which always strikes one spot.',
  setConfig: 'Change settings such as the chance of mutation, plant regrowth or the readiness to fight while time runs.',
  boostAgent: 'Fully heal, feed and rest one creature. If it is ill, it gets over the disease at once.',
};

// ------------------------------------------------------------------ helpers

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const isPoint = (x: unknown, y: unknown): boolean => typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y);
const fmt = (v: number): string => String(Math.round(v * 100) / 100);
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
/** Food amounts for the event log: whole numbers from 10 up, one decimal below. */
const fmtFood = (v: number): string => (v >= 10 ? String(Math.round(v)) : fmt(Math.round(v * 10) / 10));

/** Largest float32 <= v, so values stored in Float32Arrays never exceed their clamp. */
function f32AtMost(v: number): number {
  const r = Math.fround(v);
  return r <= v ? r : Math.fround(v - Math.abs(v) * 1.2e-7);
}
/** Upper bound for (base) fertility raised by fertilize. */
const MAX_FERTILITY = f32AtMost(1.2);
/** Clamp a fertility value to [0, 1.2], snapping float32 residue near zero to 0. */
const clampFertility = (v: number): number => {
  const c = clamp(v, 0, MAX_FERTILITY);
  return c < 1e-6 ? 0 : c;
};

/** Food capacity of a tile (same formula as ecology.tileCapacity). */
function capacity(sim: Simulation, i: number): number {
  const w = sim.state.world;
  return TERRAIN_INFO[w.terrain[i] as TerrainType].maxFood * w.fertility[i] * sim.config.foodCapacity;
}

/** Brush radius in world units: finite, >= 0, at most the world's larger dimension. */
function brushRadius(sim: InterventionBounds, r: unknown): number {
  return clamp(num(r, 0), 0, Math.max(sim.worldW, sim.worldH));
}

// ------------------------------------------------------------------ canonical form

/** World size in world units — all normalizeIntervention needs (a Simulation qualifies). */
export interface InterventionBounds {
  readonly worldW: number;
  readonly worldH: number;
}

const MAX_SPAWN = 5000;
const MAX_FOOD_AMOUNT = 1e4;
const MAX_FERTILIZE = 1.2;
const MAX_TRIBE_NAME = 40;
const MAX_STROKE = 2 ** 31 - 1;
const DISASTER_DEFAULTS = { radius: 80, intensity: 0.7, duration: 600, maxDuration: 100000 };

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Gene means / spread that randomGenes can use (non-finite values mean "not given"). */
function normalizeTemplate(v: unknown): GenomeTemplate | undefined {
  if (!isObj(v)) return undefined;
  const t: GenomeTemplate = {};
  let n = 0;
  for (const g of GENES) {
    const m = v[g];
    if (typeof m === 'number' && Number.isFinite(m)) {
      t[g] = m;
      n++;
    }
  }
  if (typeof v.spread === 'number' && Number.isFinite(v.spread)) {
    t.spread = v.spread;
    n++;
  }
  return n > 0 ? t : undefined;
}

/** The settings a setConfig patch really changes: known, non-frozen keys with valid values, clamped / rounded. */
function normalizeConfigPatch(raw: Raw): Partial<SimConfig> {
  const out: Record<string, number | boolean> = {};
  for (const key of Object.keys(raw) as (keyof SimConfig)[]) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_CONFIG, key) || FROZEN_KEYS.has(key)) continue;
    const def = DEFAULT_CONFIG[key];
    const v = raw[key];
    if (typeof def === 'boolean') {
      if (typeof v === 'boolean') out[key] = v;
    } else if (typeof def === 'number' && typeof v === 'number' && Number.isFinite(v)) {
      const spec = PARAM_SPECS.find((s) => s.key === key);
      const range: [number, number] | undefined = spec ? [spec.min, spec.max] : EXTRA_RANGES[key];
      const val = range ? clamp(v, range[0], range[1]) : v;
      out[key] = INT_KEYS.has(key) ? Math.round(val) : val;
    }
  }
  return out as Partial<SimConfig>;
}

/**
 * Canonical form of an intervention: exactly what applyIntervention acts on, as plain JSON data
 * (every number finite; invalid values replaced by the handler's defaults; ranges clamped; unknown
 * fields dropped). Returns null when the intervention cannot have any effect (not an object, unknown
 * kind, no valid target point, nothing to spawn / add, invalid terrain or disaster kind, a settings
 * patch that changes nothing valid, an id that can never be allocated).
 * Idempotent: normalizeIntervention(normalizeIntervention(x)) equals normalizeIntervention(x).
 */
export function normalizeIntervention(iv: unknown, bounds: InterventionBounds): Intervention | null {
  if (!isObj(iv)) return null;
  const { x, y } = iv;
  const point = isPoint(x, y);
  const radius = brushRadius(bounds, iv.radius);
  // the brush stroke a stamp belongs to (only groups event-log entries; it changes nothing in the world)
  const stroke = isInt(iv.stroke) && iv.stroke >= 1 && iv.stroke <= MAX_STROKE ? { stroke: iv.stroke } : {};
  switch (iv.kind) {
    case 'spawn': {
      const count = clamp(Math.floor(num(iv.count, 0)), 0, MAX_SPAWN);
      if (count === 0 || !point) return null;
      const out: Extract<Intervention, { kind: 'spawn' }> = { kind: 'spawn', x: x as number, y: y as number, count, radius };
      const template = normalizeTemplate(iv.template);
      if (template) out.template = template;
      if (iv.tribe === 'new' || iv.tribe === 'none' || isInt(iv.tribe)) out.tribe = iv.tribe;
      if (typeof iv.tribeName === 'string') {
        const name = cutText(iv.tribeName.trim(), MAX_TRIBE_NAME).trim();
        if (name) out.tribeName = name;
      }
      return out;
    }
    case 'remove':
      return point ? { kind: 'remove', x: x as number, y: y as number, radius, ...stroke } : null;
    case 'removeFood':
      return point ? { kind: 'removeFood', x: x as number, y: y as number, radius, ...stroke } : null;
    case 'addFood': {
      const amount = clamp(num(iv.amount, 0), 0, MAX_FOOD_AMOUNT);
      return point && amount > 0 ? { kind: 'addFood', x: x as number, y: y as number, radius, amount, ...stroke } : null;
    }
    case 'fertilize': {
      const amount = clamp(num(iv.amount, 0), -MAX_FERTILIZE, MAX_FERTILIZE);
      return point && amount !== 0 ? { kind: 'fertilize', x: x as number, y: y as number, radius, amount, ...stroke } : null;
    }
    case 'paintTerrain': {
      const t = iv.terrain;
      return point && isInt(t) && t >= 0 && t < TERRAIN_COUNT ? { kind: 'paintTerrain', x: x as number, y: y as number, radius, terrain: t as TerrainType, ...stroke } : null;
    }
    case 'disaster': {
      const kind = iv.disaster;
      if (typeof kind !== 'string' || !DISASTER_KINDS.includes(kind as DisasterKind)) return null;
      // radius 0 means "worldwide": an invalid or negative radius must not escalate to that
      let r = num(iv.radius, DISASTER_DEFAULTS.radius);
      if (r < 0) r = DISASTER_DEFAULTS.radius;
      return {
        kind: 'disaster',
        disaster: kind as DisasterKind,
        x: num(x, bounds.worldW / 2),
        y: num(y, bounds.worldH / 2),
        radius: brushRadius(bounds, r),
        intensity: clamp(num(iv.intensity, DISASTER_DEFAULTS.intensity), 0.05, 1),
        duration: Math.round(clamp(num(iv.duration, DISASTER_DEFAULTS.duration), 1, DISASTER_DEFAULTS.maxDuration)),
      };
    }
    case 'setConfig': {
      if (!isObj(iv.patch)) return null;
      const patch = normalizeConfigPatch(iv.patch);
      return Object.keys(patch).length ? { kind: 'setConfig', patch } : null;
    }
    case 'killAgent':
    case 'boostAgent':
      return isInt(iv.id) && iv.id >= 1 ? { kind: iv.kind, id: iv.id } : null;
    default:
      return null; // unknown kinds (corrupt saves) are ignored
  }
}

/**
 * Call fn for every tile whose centre lies within `radius` of (x, y); the tile
 * under (x, y) is always included. Returns the number of tiles visited.
 */
function forTilesInRadius(sim: Simulation, x: number, y: number, radius: number, fn: (i: number) => void): number {
  const w = sim.state.world;
  const ts = w.tileSize;
  const tx0 = Math.max(0, Math.floor((x - radius) / ts));
  const tx1 = Math.min(w.width - 1, Math.floor((x + radius) / ts));
  const ty0 = Math.max(0, Math.floor((y - radius) / ts));
  const ty1 = Math.min(w.height - 1, Math.floor((y + radius) / ts));
  const r2 = radius * radius;
  const centre = sim.tileIndex(x, y);
  let n = 0;
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const i = ty * w.width + tx;
      const dx = (tx + 0.5) * ts - x;
      const dy = (ty + 0.5) * ts - y;
      if (dx * dx + dy * dy <= r2 || i === centre) {
        fn(i);
        n++;
      }
    }
  }
  if (n === 0 && centre >= 0) {
    fn(centre);
    n = 1;
  }
  return n;
}

/** Living agents within radius of (x, y), in array order (safe to kill afterwards). */
function agentsInRadius(sim: Simulation, x: number, y: number, radius: number): Agent[] {
  const out: Agent[] = [];
  const r2 = radius * radius;
  for (const a of sim.state.agents) {
    if (!a.alive) continue;
    const dx = a.x - x;
    const dy = a.y - y;
    if (dx * dx + dy * dy <= r2) out.push(a);
  }
  return out;
}

// ------------------------------------------------------------------ main entry

/** Apply one intervention immediately (called by Simulation at tick start). Must be deterministic. */
export function applyIntervention(sim: Simulation, raw: Intervention): void {
  const iv = normalizeIntervention(raw, sim);
  if (!iv) return;
  switch (iv.kind) {
    case 'spawn':
      spawn(sim, iv);
      break;
    case 'remove':
      remove(sim, iv.x, iv.y, iv.radius, iv.stroke);
      break;
    case 'killAgent': {
      const a = sim.getAgent(iv.id);
      if (!a) break;
      sim.killAgent(a, 'smitten');
      sim.log('intervention', 'bad', `${fullName(sim, a)} was killed by you.`, { x: a.x, y: a.y, agentId: a.id, tribeId: a.tribeId });
      break;
    }
    case 'boostAgent': {
      const a = sim.getAgent(iv.id);
      if (!a) break;
      const did = kindnesses(a);
      a.health = num(a.traits.maxHealth, a.health);
      a.food = num(a.traits.maxFood, a.food);
      a.energy = 1;
      if (a.sinceMeal !== undefined) a.sinceMeal = 0;
      const cured = cure(sim, a);
      if (!did.length && !cured) break; // it wanted for nothing: nothing to tell
      a.thought = ''; // "Wounded (33% health), resting" is over; it thinks again when time goes on
      addHistory(sim, a, `${listed([...did, ...(cured ? ['cured'] : [])]).replace(/^./, (c) => c.toUpperCase())} by you`);
      const text = did.length ? `was ${listed(did)} by you${cured ? ' and is no longer ill' : ''}` : 'was cured by you';
      sim.log('intervention', 'good', `${fullName(sim, a)} ${text}.`, { x: a.x, y: a.y, agentId: a.id, tribeId: a.tribeId });
      break;
    }
    case 'addFood':
      addFood(sim, iv.x, iv.y, iv.radius, iv.amount, iv.stroke);
      break;
    case 'removeFood':
      removeFood(sim, iv.x, iv.y, iv.radius, iv.stroke);
      break;
    case 'fertilize':
      fertilize(sim, iv.x, iv.y, iv.radius, iv.amount, iv.stroke);
      break;
    case 'paintTerrain':
      paintTerrain(sim, iv.x, iv.y, iv.radius, iv.terrain, iv.stroke);
      break;
    case 'disaster':
      disaster(sim, iv.disaster, iv.x, iv.y, iv.radius, iv.intensity, iv.duration);
      break;
    case 'setConfig':
      setConfig(sim, iv.patch);
      break;
  }
}

/** "Kru of the Lieen", "Kru". */
function fullName(sim: Simulation, a: Agent): string {
  const t = sim.getTribe(a.tribeId);
  return `${a.name}${t ? ` of ${theTribe(t)}` : ''}`;
}

// ------------------------------------------------------------------ spawn

function spawn(sim: Simulation, iv: SpawnSpec): void {
  const count = clamp(Math.floor(num(iv.count, 0)), 0, MAX_SPAWN);
  if (count === 0 || !isPoint(iv.x, iv.y)) return;
  const ts = sim.state.world.tileSize;
  const radius = Math.max(brushRadius(sim, iv.radius), ts * 0.75); // never stack agents on one point
  const cx = sim.clampX(iv.x);
  const cy = sim.clampY(iv.y);
  const search = Math.max(radius, ts * 4) + ts * 40;
  const made: Agent[] = [];
  let capped = false;
  for (let k = 0; k < count; k++) {
    if (!sim.canSpawn()) {
      capped = true;
      break;
    }
    // uniform point in the disc (rejection sampling keeps it trig-free)
    let dx = 0;
    let dy = 0;
    do {
      dx = sim.rng.next() * 2 - 1;
      dy = sim.rng.next() * 2 - 1;
    } while (dx * dx + dy * dy > 1);
    const px = sim.clampX(cx + dx * radius);
    const py = sim.clampY(cy + dy * radius);
    const p = findPassableNear(sim, px, py, search, true) ?? findPassableNear(sim, px, py, search, false);
    if (!p) continue;
    const genes = randomGenes(sim.rng, iv.template);
    const traits = expressTraits(genes);
    // founders are adults of mixed ages: uniformly between their OWN maturity age (700–1100 ticks by body
    // size) and half their lifespan, so the founding cohort does not die of old age all at once
    const maturity = Math.max(0, Math.ceil(num(traits.maturityAge, 600)));
    const longevity = num(traits.longevity, Infinity);
    const oldest = Number.isFinite(longevity) ? Math.max(maturity, Math.floor(longevity * 0.5)) : maturity * 2;
    const age = Math.round(maturity + sim.rng.next() * (oldest - maturity)); // never juveniles
    const food = Math.max(0, num(traits.maxFood, 100)) * 0.85;
    const a = createAgent(sim, { x: p.x, y: p.y, genes, age, food });
    sim.addAgent(a);
    made.push(a);
  }

  if (made.length === 0) {
    sim.log('intervention', 'bad', capped ? 'No creatures were added: the population limit is reached.' : 'No creatures were added: there is no open ground nearby.', { x: cx, y: cy });
    return;
  }

  let tribe: Tribe | undefined;
  let founded = false;
  let revived = false;
  /** A new tribe was asked for but the tribe limit is reached: the group joined the nearest living tribe. */
  let full = false;
  /** Camp at the centre of the group rather than wherever the first founder landed. */
  const settle = (t: Tribe): void => {
    let mx = 0;
    let my = 0;
    for (const a of made) {
      mx += a.x;
      my += a.y;
    }
    const home = findPassableNear(sim, mx / made.length, my / made.length, search, true);
    if (home) {
      t.homeX = home.x;
      t.homeY = home.y;
    }
  };
  if (sim.config.tribesEnabled !== false) {
    if (iv.tribe === 'new' && !sim.canFoundTribe()) {
      full = true;
      let best = Infinity;
      for (const t of sim.state.tribes) {
        if (t.extinctTick !== -1) continue;
        const d = sq(t.homeX - cx) + sq(t.homeY - cy);
        if (d < best) {
          best = d;
          tribe = t;
        }
      }
      if (tribe) for (const a of made) joinTribe(sim, a, tribe.id);
    } else if (iv.tribe === 'new') {
      const hueGene = iv.template?.hue;
      const hue = typeof hueGene === 'number' && Number.isFinite(hueGene) ? (clamp(hueGene, 0, 1) * 360) % 360 : undefined;
      const name = iv.tribeName || undefined; // already trimmed / capped by normalizeIntervention
      tribe = foundTribe(sim, made[0], made.slice(1), name, hue);
      founded = true;
      settle(tribe);
    } else if (typeof iv.tribe === 'number') {
      const t = sim.getTribe(iv.tribe);
      if (t) {
        tribe = t;
        revived = t.extinctTick !== -1;
        for (const a of made) joinTribe(sim, a, t.id); // joinTribe revives a recently extinct tribe
        // its old camp was abandoned when it died out (and may since have been flooded or walled in):
        // the newcomers settle where they arrive
        if (revived) settle(t);
      }
    }
  }

  // a tribe did not "grow to" the size it got from the user
  if (tribe) tribe.peakMembers = Math.max(tribe.peakMembers, tribe.members);
  for (const a of made) {
    const rec = sim.lineageById.get(a.id);
    if (rec) rec.tribeId = a.tribeId;
    // a tribe has one founder; the rest of the group helped, as in a tribe that forms by itself (social.ts)
    const began = tribe && founded && (a === made[0] ? `Founded ${theTribe(tribe)}` : `Helped ${made[0].name} start ${theTribe(tribe)}`);
    addHistory(sim, a, began || (tribe ? `Arrived to join ${theTribe(tribe)}` : 'Arrived in the world'));
  }

  const note = sim.scriptNote;
  const at = { x: cx, y: cy, tribeId: tribe ? tribe.id : NONE };
  if (note !== null && made.length === count && !full) {
    // the script's own arrivals: the founding groups (no note) are told in the entry of the start, a later group in
    // the one entry of its note
    if (note) {
      const name = tribe ? theTribe(tribe) : '';
      const who = !tribe || note.toLowerCase().includes(name.toLowerCase()) ? '' : founded ? ` They are ${name}.` : ` They join ${name}.`;
      sim.scriptNote = null;
      sim.log('environment', 'major', note + who, at);
    }
    return;
  }
  let msg = `Added ${plural(made.length, 'creature')}`;
  if (tribe) {
    const name = theTribe(tribe);
    msg += founded ? `, founding ${name}` : revived ? `, reviving ${name.replace(/^the /i, 'the extinct ')}` : ` to ${name}`;
  }
  if (full) msg += ` (no new tribe: the limit of ${LIMITS.tribesKept} living tribes is reached${tribe ? ', so they joined the nearest one' : ''})`;
  if (made.length < count) msg += capped ? ' (population limit reached)' : ` (${count - made.length} found no room)`;
  sim.log('intervention', 'info', `${msg}.`, at);
}

// ------------------------------------------------------------------ agents

/** What healing changes for a creature as it is now: healed, fed, given rest, or nothing when it wants for nothing. */
export function kindnesses(a: Agent): string[] {
  const did: string[] = [];
  if (a.health < 0.99 * a.traits.maxHealth) did.push('healed');
  if (a.food < 0.95 * a.traits.maxFood) did.push('fed');
  if (a.energy < 0.95) did.push('given rest');
  return did;
}

/** "healed", "healed and fed", "healed, fed and given rest". */
const listed = (words: readonly string[]): string => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : (words[0] ?? ''));

/** The starving creatures within a circle of new food remember it, once for each time the user came. */
function rememberFood(sim: Simulation, x: number, y: number, radius: number): void {
  if (sim.scripted) return; // the experiment's own doing
  const text = 'Was starving when you brought food';
  const lately = sim.state.tick - sim.config.dayLength / 4;
  for (const a of agentsInRadius(sim, x, y, radius)) {
    if (a.food > 0.2 * a.traits.maxFood || a.history.some((e) => e.tick > lately && e.text === text)) continue;
    addHistory(sim, a, text);
  }
}

function remove(sim: Simulation, x: number, y: number, r: number, stroke?: number): void {
  if (!isPoint(x, y)) return;
  const victims = agentsInRadius(sim, x, y, brushRadius(sim, r));
  for (const a of victims) sim.killAgent(a, 'removed');
  logBrush(sim, 'remove', stroke, { x, y }, [victims.length], null, ([n]) => (n > 0 ? ['bad', `Removed ${plural(n, 'creature')}.`] : null));
}

// ------------------------------------------------------------------ food & soil

function addFood(sim: Simulation, x: number, y: number, r: number, amount: number, stroke?: number): void {
  const amt = clamp(num(amount, 0), 0, 1e4);
  if (!isPoint(x, y) || amt <= 0) return;
  const food = sim.state.world.food;
  let total = 0;
  const tiles: number[] = [];
  forTilesInRadius(sim, x, y, brushRadius(sim, r), (i) => {
    const cur = food[i] >= 0 ? food[i] : 0;
    const limit = f32AtMost(Math.max(0, capacity(sim, i) * 1.5));
    const next = Math.max(cur, Math.min(cur + amt, limit));
    food[i] = next;
    total += next - cur;
    if (next > cur) tiles.push(i);
  });
  if (total >= 0.05) rememberFood(sim, x, y, brushRadius(sim, r));
  logBrush(sim, 'addFood', stroke, { x, y }, [total], tiles, ([t], n) => (t >= 0.05 ? ['good', `Added ${fmtFood(t)} food over ${plural(n, 'tile')}.`] : null));
}

function removeFood(sim: Simulation, x: number, y: number, r: number, stroke?: number): void {
  if (!isPoint(x, y)) return;
  const food = sim.state.world.food;
  let total = 0;
  const tiles: number[] = [];
  forTilesInRadius(sim, x, y, brushRadius(sim, r), (i) => {
    if (food[i] > 0) {
      total += food[i];
      tiles.push(i);
    }
    food[i] = 0;
  });
  // bare ground: nothing destroyed, nothing logged
  logBrush(sim, 'removeFood', stroke, { x, y }, [total], tiles, ([t], n) => (t >= 0.05 ? ['bad', `Destroyed ${fmtFood(t)} food over ${plural(n, 'tile')}.`] : null));
}

function fertilize(sim: Simulation, x: number, y: number, r: number, amount: number, stroke?: number): void {
  const amt = clamp(num(amount, 0), -1.2, 1.2);
  if (!isPoint(x, y) || amt === 0) return;
  const w = sim.state.world;
  const tiles: number[] = [];
  let gain = 0;
  forTilesInRadius(sim, x, y, brushRadius(sim, r), (i) => {
    if (TERRAIN_INFO[w.terrain[i] as TerrainType].maxFood <= 0) return; // barren by nature
    const was = w.fertility[i];
    w.fertility[i] = clampFertility(num(was, 0) + amt);
    w.baseFertility[i] = clampFertility(num(w.baseFertility[i], 0) + amt);
    if (amt < 0) {
      const cap = Math.max(0, capacity(sim, i));
      if (!(w.food[i] <= cap)) w.food[i] = cap;
    }
    if (w.fertility[i] === was) return; // as rich or as poor as it can be
    gain += w.fertility[i] - num(was, 0);
    tiles.push(i);
  });
  // what the soil really gained, in the unit of the map's hover card (percent)
  logBrush(sim, 'fertilize', stroke, { x, y }, [gain], tiles, ([sum], n) =>
    n > 0 ? [sum > 0 ? 'good' : 'bad', `${sum > 0 ? 'Fertilized' : 'Depleted'} ${plural(n, 'tile')} (fertility ${sum > 0 ? '+' : '-'}${Math.max(1, Math.round(Math.abs((100 * sum) / n)))}% on average).`] : null,
  );
}

// ------------------------------------------------------------------ terrain

function paintTerrain(sim: Simulation, x: number, y: number, r: number, terrain: TerrainType, stroke?: number): void {
  if (!isPoint(x, y) || typeof terrain !== 'number' || !Number.isInteger(terrain) || terrain < 0 || terrain >= TERRAIN_COUNT) return;
  const w = sim.state.world;
  const info = TERRAIN_INFO[terrain];
  const radius = brushRadius(sim, r);
  let changed = 0;
  let navChanged = false;
  forTilesInRadius(sim, x, y, radius, (i) => {
    if (w.terrain[i] === terrain) return;
    if (TERRAIN_INFO[w.terrain[i] as TerrainType].passable !== info.passable) navChanged = true;
    w.terrain[i] = terrain;
    const base = info.maxFood > 0 ? defaultFertility(terrain) : 0;
    w.baseFertility[i] = base;
    w.fertility[i] = base;
    const cap = Math.max(0, capacity(sim, i));
    if (info.maxFood <= 0) w.food[i] = 0;
    else if (!(w.food[i] <= cap)) w.food[i] = cap;
    changed++;
  });
  if (changed === 0) return;
  w.terrainVersion++;
  if (navChanged) w.navVersion = (w.navVersion ?? 0) + 1;

  // agents (and camps) left on impassable ground move to the nearest open tile
  const ts = w.tileSize;
  const search = radius + ts * 24;
  const moved: AgentId[] = [];
  const doomed: Agent[] = [];
  for (const a of sim.state.agents) {
    if (!a.alive || sim.passableAt(a.x, a.y)) continue;
    const p = findPassableNear(sim, a.x, a.y, search);
    if (p) {
      a.x = p.x;
      a.y = p.y;
      a.vx = 0;
      a.vy = 0;
      a.decisionCooldown = 0;
      moved.push(a.id);
    } else doomed.push(a);
  }
  for (const a of doomed) sim.killAgent(a, 'smitten'); // the user's doing, not a disaster's
  for (const t of sim.state.tribes) {
    if (t.extinctTick !== -1 || sim.passableAt(t.homeX, t.homeY)) continue;
    const p = findPassableNear(sim, t.homeX, t.homeY, search);
    if (p) {
      t.homeX = p.x;
      t.homeY = p.y;
    }
  }

  // a creature pushed aside again by the next stamp of a drag is still one creature
  logBrush(sim, 'paintTerrain', stroke, { x, y }, [changed, doomed.length], moved, ([tiles, dead], mv) => {
    let msg = `You ${landDone(terrain, tiles)}.`;
    if (mv) msg += ` ${plural(mv, 'creature')} had to move.`;
    if (dead) msg += ` ${plural(dead, 'creature')} had nowhere to go and died.`;
    return [dead ? 'bad' : 'info', msg];
  });
}

// ------------------------------------------------------------------ event log: one entry per brush stroke

/** state.openStroke.tiles as a set, to count every one of them once (a cache: rebuilt from the state after a load). */
const strokeTiles = new WeakMap<object, Set<number>>();

/** The log entry with this id, or undefined when it has left the log (ids rise, and the one wanted is near the end). */
function eventById(evs: SimEvent[], id: number): SimEvent | undefined {
  for (let i = evs.length - 1; i >= 0 && evs[i].id >= id; i--) if (evs[i].id === id) return evs[i];
  return undefined;
}

/**
 * Log one brush stamp. `sums` are this stamp's numbers and `tiles` the tiles it changed; `render` turns
 * totals into an entry, or null when they show no effect, so a stamp without effect logs nothing. The
 * stamps of one drag (same `stroke` id and kind, applied one after another) share one entry, updated in
 * place with the stroke's totals (tiles counted once), so a drag adds one entry and not one per stamp.
 * Deterministic: stroke ids are part of the recorded interventions, so a replay groups them the same way.
 * The totals are part of the state (state.openStroke), so a stroke also goes on in the same entry after a load.
 */
function logBrush(
  sim: Simulation,
  kind: Intervention['kind'],
  stroke: number | undefined,
  at: { x: number; y: number },
  sums: number[],
  tiles: number[] | null,
  render: (sums: number[], tiles: number) => [SimEvent['severity'], string] | null,
): void {
  const evs = sim.state.events;
  const open = sim.state.openStroke;
  const ev = open && stroke !== undefined && open.stroke === stroke && open.kind === kind ? eventById(evs, open.event) : undefined;
  if (open && ev) {
    for (let k = 0; k < sums.length; k++) open.sums[k] = (open.sums[k] ?? 0) + sums[k];
    if (tiles?.length) {
      let seen = strokeTiles.get(open);
      if (!seen) strokeTiles.set(open, (seen = new Set(open.tiles)));
      for (const i of tiles) {
        if (seen.has(i)) continue;
        seen.add(i);
        open.tiles.push(i);
      }
    }
    const out = render(open.sums, open.tiles.length);
    if (out && (out[0] !== ev.severity || out[1] !== ev.message)) {
      ev.severity = out[0];
      ev.message = out[1];
      sim.eventEdits++;
    }
    return;
  }
  const out = render(sums, tiles?.length ?? 0);
  if (!out) return; // no effect, no entry (the stroke's first effective stamp opens it)
  sim.log('intervention', out[0], out[1], at);
  if (stroke === undefined) delete sim.state.openStroke;
  else sim.state.openStroke = { stroke, kind, event: evs[evs.length - 1].id, sums: [...sums], tiles: [...(tiles ?? [])] };
}

// ------------------------------------------------------------------ disasters

function disaster(sim: Simulation, kind: DisasterKind, x: number, y: number, r: number, intensity: number, duration: number): void {
  if (!DISASTER_KINDS.includes(kind)) return;
  const dx = sim.clampX(num(x, sim.worldW / 2));
  const dy = sim.clampY(num(y, sim.worldH / 2));
  const radius = brushRadius(sim, num(r, 80));
  const inten = clamp(num(intensity, 0.7), 0.05, 1);
  const dur = Math.round(clamp(num(duration, 600), 1, 100000));
  // startDisaster logs the one start entry (area, effect, and "You started …" for the user's own), so no
  // separate "triggered" entry here; a scenario's scheduled disaster is the world's doing
  startDisaster(sim, kind, dx, dy, radius, inten, dur, sim.scripted ? 'world' : 'user');
}

// ------------------------------------------------------------------ config

/** Keys that define the world itself and can never change at runtime. */
const FROZEN_KEYS = new Set<keyof SimConfig>(['seed', 'worldWidth', 'worldHeight', 'tileSize']);
/** Integer-valued keys. */
const INT_KEYS = new Set<keyof SimConfig>(['maxAgents', 'dayLength', 'daysPerSeason']);
/** Ranges for numeric keys without a PARAM_SPEC. */
const EXTRA_RANGES: Partial<Record<keyof SimConfig, [number, number]>> = {
  dayLength: [60, 100000],
  daysPerSeason: [1, 1000],
};
const LABELS: Partial<Record<keyof SimConfig, string>> = {
  overgrazing: 'Overgrazing',
  dayNight: 'Day/night cycle',
  seasons: 'Seasons',
  dayLength: 'Day length',
  daysPerSeason: 'Days per season',
  tribesEnabled: 'Tribes',
};

/** "Plant regrowth from 0.55 to 0.3", "Seasons off". */
function settingChange(key: keyof SimConfig, from: number | boolean, to: number | boolean): string {
  const label = PARAM_SPECS.find((s) => s.key === key)?.label ?? LABELS[key] ?? key;
  if (typeof to === 'boolean') return `${label} ${to ? 'on' : 'off'}`;
  return from === to ? `${label} is ${fmt(to)} again` : `${label} from ${fmt(Number(from))} to ${fmt(to)}`;
}

/**
 * One entry for one change, with the old and the new value: what a slider passes on its way while it is dragged goes
 * into the entry of its first step, for up to a quarter of a day. state.openStroke remembers that entry, the setting
 * and its value before, so this also holds across a save.
 */
function setConfig(sim: Simulation, raw: Partial<SimConfig>): void {
  if (!isObj(raw)) return;
  const patch = normalizeConfigPatch(raw) as Record<string, number | boolean>;
  const cfg = sim.state.config as unknown as Record<string, number | boolean>;
  const changes: string[] = [];
  const keys = Object.keys(patch) as (keyof SimConfig)[];
  const slid = keys.length === 1 ? PARAM_SPECS.findIndex((s) => s.key === keys[0]) : -1;
  const open = slid >= 0 && sim.state.openStroke?.kind === 'setConfig' && sim.state.openStroke.sums[0] === slid ? sim.state.openStroke : undefined;
  const ev = open && eventById(sim.state.events, open.event);
  if (open && ev && sim.tick - ev.tick <= sim.config.dayLength / 4) {
    const [key] = keys;
    if (cfg[key] === patch[key]) return;
    cfg[key] = patch[key];
    ev.message = `Settings changed: ${settingChange(key, open.sums[1], patch[key])}.`;
    sim.eventEdits++;
    return;
  }
  const before = slid >= 0 ? Number(cfg[keys[0]]) : 0;
  for (const key of keys) {
    const v = patch[key];
    if (cfg[key] !== v) changes.push(settingChange(key, cfg[key], v));
    cfg[key] = v;
  }
  if (changes.length === 0) return;
  const shown = changes.slice(0, 3).join(', ') + (changes.length > 3 ? ` and ${changes.length - 3} more` : '');
  sim.log('intervention', 'info', `Settings changed: ${shown}.`);
  if (slid >= 0) sim.state.openStroke = { stroke: 1, kind: 'setConfig', event: sim.state.events[sim.state.events.length - 1].id, sums: [slid, before], tiles: [] };
}
