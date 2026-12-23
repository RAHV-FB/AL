// OWNER: Persistence & Experiments engineer.
/**
 * Save / load of complete simulations.
 *
 * FILE FORMAT (JSON text):
 *   {
 *     "format": "artificial-life-save",
 *     "version": SAVE_VERSION,
 *     "savedAt": "2026-11-05T12:00:00.000Z",   // informational only (never read back)
 *     "scenarioId": "...", "tick": 1234, "population": 321,   // informational header
 *     "sent": [{ "tick": 380, "intervention": {...} }],   // only when the world came as a link: what the maker of the link did
 *     "state": SimState
 *   }
 * Who did something changes nothing in a world, so `sent` stands beside the state, and files without it load as before.
 * Inside `state`, values plain JSON cannot represent are tagged:
 *   - typed arrays (world layers) → { "$typed": "Float32Array", "b64": "<base64 of the raw little-endian bytes>" }
 *   - NaN, ±Infinity and -0       → { "$num": "NaN" | "Infinity" | "-Infinity" | "-0" }
 *     (e.g. Agent.targetX is NaN when there is no target; plain JSON would turn it into null).
 *
 * ROUND-TRIP GUARANTEE: for a save taken between ticks,
 *   Simulation.fromState(deserializeState(serializeSim(sim)))
 * is indistinguishable from `sim` — same hash() now and after any number of further ticks, including the
 * event log: the epidemic and diplomacy log bookkeeping lives in SimState (state.epidemic, state.diplomacy).
 * Floats are exact (typed arrays as raw bytes, JS numbers via shortest round-trip JSON).
 * The RNG states are captured from `sim.rng` and `sim.disasterRng` directly, so saving right after Simulation.create()
 * (before any step) is also exact.
 * Also saved: interventions enqueue()d but not yet applied (state.pendingQueue), the rest of a
 * "restart & replay" in progress (state.pendingReplay) and the brush stroke logged last (state.openStroke), so a
 * save taken mid-replay or mid-stroke continues it exactly.
 *
 * LOADING treats the file as untrusted input: size limit, friendly JSON errors, format/version check,
 * then every field is validated & sanitised (see sanitizeState). Fatal problems (not a save, wrong
 * version, missing/corrupt world or tick) throw an Error with a human-readable message; everything
 * else is repaired and reported through `options.warnings` / validateSave().warnings.
 * Sanitisation is the identity on any state a correct simulation can produce: references to agents
 * or tribes that merely died are kept (the live simulation keeps them too); only ids that were never
 * allocated (≥ nextAgentId / nextTribeId, non-integers, …) are dropped. Optional fields this file does not know
 * (a new field that has no check here yet) are kept when they hold plain data, so that they are never lost.
 *
 * VERSIONS: older saves are read, and the state then remembers which version started it (state.startVersion).
 * Saves of a newer version are refused with a message that says so.
 */
import { Simulation } from './simulation';
import { DISASTER_RNG_SALT, Rng } from './rng';
import { DEFAULT_CONFIG, PARAM_SPECS } from './config';
import { LIMITS, MAX_ID, MAX_TICK, MAX_TRIBE_ID, SAVE_VERSION, TERRAIN_INFO } from './constants';
import { findPassableInWorld } from './world';
import { expressTraits } from './genetics';
import { DAY_START, initEnvironment } from './ecology';
import { createStatsState, deriveAdded } from './stats';
import { normalizeIntervention } from './interventions';
import { rememberFamilies } from './lifelog';
import { NAV } from './pathfinding';
import { ROUTE } from './steering';
import { RAID_TREK_TICKS, TREK_TICKS } from './brain';
import { cutText } from './logtext';
import { openMissingBooks, readBooks } from './tribeBooks';
import {
  ACTIONS,
  DEATH_CAUSES,
  DISASTER_KINDS,
  GENE_COUNT,
  HIST_BINS,
  NONE,
  TERRAIN,
  TERRAIN_COUNT,
  type ActionKind,
  type DeathCause,
  type EnvState,
  type EventCategory,
  type ChronicleState,
  type Intervention,
  type InterventionRecord,
  type LineageRecord,
  type Role,
  type SimConfig,
  type SimState,
  type StatsState,
  type TerrainType,
  type WorldState,
} from './types';

export const SAVE_FORMAT = 'artificial-life-save';
/** Largest save text accepted by deserializeState (characters ≈ bytes for this ASCII format). */
export const MAX_SAVE_CHARS = 100 * 1024 * 1024;

// ---------------------------------------------------------------- bounds
const MIN_DIM = 4;
const MAX_DIM = 4096;
const MAX_TILES = 4_000_000;
const MAX_TILE_SIZE = 64;
/** Generous bound for counters / timers / cooldowns (only rejects absurd or non-finite values). */
const BIG = 1e12;
const MAX_COORD = 1e7;
const MAX_TILE_FOOD = 1e6;
/** Agent records read at most (a bound on work for hostile files). */
const MAX_AGENTS_HARD = 20_000;
/** Living creatures loaded at most, against hostile files: the most a world can be set to hold. */
const MAX_AGENTS_LOADED = PARAM_SPECS.find((p) => p.key === 'maxAgents')?.max ?? 2000;
const MAX_TRIBES_HARD = 2_000;
const MAX_DISASTERS = 1_000;
const MAX_SCHEDULED = 5_000;
/** Interventions waiting to be repeated or applied: more than the log holds, since a replay can be replayed. */
const MAX_PENDING = 100_000;
/** Creatures or tribes one event may name (SimEvent.agents, SimEvent.tribes). */
const MAX_EVENT_NAMES = 12;
/** Longest text of an event (characters): more than any the simulation writes, so that none is ever cut. */
const MAX_EVENT_TEXT = 2_000;
const MAX_REPAIR_MESSAGES = 60;
/**
 * Per-agent list caps. Twice the shared LIMITS: still bounds memory for hostile files, but never
 * truncates (and so never changes) a list that a module legitimately keeps at its own cap.
 */
const AGENT_CAPS = {
  relationships: LIMITS.relationships * 2,
  children: LIMITS.children * 2,
  history: LIMITS.history * 2,
  foodMemory: LIMITS.foodMemory * 2,
  dangerMemory: LIMITS.dangerMemory * 2,
};

const ROLES: Role[] = ['none', 'forager', 'warrior', 'caretaker', 'explorer'];
const EVENT_CATEGORIES: EventCategory[] = ['population', 'tribe', 'conflict', 'disaster', 'disease', 'evolution', 'environment', 'intervention', 'scenario', 'record'];
const SEVERITIES = ['info', 'good', 'bad', 'major'] as const;
const ACTION_SET = new Set<string>(ACTIONS);
const ROLE_SET = new Set<string>(ROLES);
const CAUSE_SET = new Set<string>(DEATH_CAUSES);
const DISASTER_SET = new Set<string>(DISASTER_KINDS);
const CATEGORY_SET = new Set<string>(EVENT_CATEGORIES);
const SEVERITY_SET = new Set<string>(SEVERITIES);

// ---------------------------------------------------------------- small helpers
type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v) && !ArrayBuffer.isView(v);
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const has = (o: Obj, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** A value from the file inside a message: short, whatever the file holds there. */
const shown = (v: unknown): string => (typeof v === 'number' ? String(v) : typeof v === 'string' ? `"${v.slice(0, 40)}"` : Array.isArray(v) ? 'a list' : v === null || v === undefined ? 'nothing' : typeof v === 'object' ? 'a record' : String(v));

/** Why a file could not be loaded (the app words its notice from this). */
export type LoadFailure = 'not-a-save' | 'newer-version' | 'too-large' | 'damaged';

/** A fatal load problem with its reason. Other errors thrown while loading count as 'damaged'. */
export class SaveLoadError extends Error {
  constructor(
    readonly reason: LoadFailure,
    message: string,
  ) {
    super(message);
  }
}

/** The reason a load failed: SaveLoadError's own, otherwise 'damaged'. */
export function loadFailure(e: unknown): LoadFailure {
  return e instanceof SaveLoadError ? e.reason : 'damaged';
}

/** Control characters, NUL or decoding replacement characters near the start: an image or other binary file. */
function looksBinary(text: string): boolean {
  const n = Math.min(text.length, 4096);
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c === 0 || c === 0xfffd || (c < 32 && c !== 9 && c !== 10 && c !== 13)) return true;
  }
  return false;
}

/** Where JSON.parse stopped, from its message (" (line 3, column 7)"), without echoing the file's text. */
function jsonErrorPlace(msg: string): string {
  const lc = /line (\d+) column (\d+)/i.exec(msg);
  if (lc) return ` (line ${lc[1]}, column ${lc[2]})`;
  const at = /position (\d+)/i.exec(msg);
  return at ? ` (at character ${Number(at[1]) + 1})` : '';
}

/** Collects non-fatal repairs; aggregated per field so a broken file yields a short, readable list. */
class Repairs {
  private readonly counts = new Map<string, number>();
  private readonly notes: string[] = [];

  /** `older`: an older version wrote the file, so what a newer one added is rightly missing. */
  constructor(readonly older = false) {}

  fix(field: string, n = 1): void {
    this.counts.set(field, (this.counts.get(field) ?? 0) + n);
  }

  note(msg: string): void {
    this.notes.push(msg);
  }

  list(): string[] {
    const out = [...this.notes];
    for (const [k, n] of this.counts) out.push(`${k}: repaired ${n} invalid value${n === 1 ? '' : 's'}`);
    if (out.length > MAX_REPAIR_MESSAGES) {
      const extra = out.length - MAX_REPAIR_MESSAGES;
      out.length = MAX_REPAIR_MESSAGES;
      out.push(`and ${extra} more`);
    }
    return out;
  }
}

/** Number in [min,max]; NaN / non-numbers → def, out of range → clamped. Identity on valid values (incl. -0). */
/** What a number above `max` becomes. A counter (they all end at BIG) goes on counting, so it is left room to grow before the next save. */
const cut = (max: number): number => (max === BIG ? BIG / 2 : max);

function num(r: Repairs, field: string, v: unknown, def: number, min = -BIG, max = BIG): number {
  if (typeof v !== 'number' || v !== v) {
    r.fix(field);
    return def;
  }
  if (v < min) {
    r.fix(field);
    return min;
  }
  if (v > max) {
    r.fix(field);
    return cut(max);
  }
  return v;
}

/** Integer in [min,max]; non-integers are rounded. */
function int(r: Repairs, field: string, v: unknown, def: number, min: number, max: number): number {
  if (!isFiniteNum(v)) {
    r.fix(field);
    return def;
  }
  const i = v > max ? cut(max) : clamp(Math.round(v), min, max);
  if (i !== v) r.fix(field);
  return i;
}

function str(r: Repairs, field: string, v: unknown, def: string, maxLen: number): string {
  if (typeof v !== 'string') {
    r.fix(field);
    return def;
  }
  if (v.length > maxLen) {
    r.fix(field);
    return cutText(v, maxLen);
  }
  return v;
}

function bool(r: Repairs, field: string, v: unknown, def: boolean): boolean {
  if (typeof v === 'boolean') return v;
  r.fix(field);
  return def;
}

// Fields without a check of their own. A part of the simulation that adds an optional field may forget to add its
// check here; losing the field on load would be worse than carrying it unchecked, so it is kept when it is plain
// data. Give it a real check anyway where a wrong value could do harm.
const PLAIN_DEPTH = 6;
const PLAIN_ITEMS = 100_000;
const PLAIN_TEXT = 2_000;

/** Finite numbers, short texts, booleans, null, number arrays, and lists and records of these. */
function isPlain(v: unknown, depth = 0): boolean {
  if (typeof v === 'number') return Number.isFinite(v) && Math.abs(v) <= 1e15;
  if (typeof v === 'string') return v.length <= PLAIN_TEXT;
  if (v === null || typeof v === 'boolean') return true;
  if (typeof v !== 'object' || depth >= PLAIN_DEPTH) return false;
  if (ArrayBuffer.isView(v)) return (v as TypedArray).length <= MAX_TILES && (v as TypedArray).every((x: number) => Number.isFinite(x));
  if (Array.isArray(v)) return v.length <= PLAIN_ITEMS && v.every((x) => isPlain(x, depth + 1));
  const keys = Object.keys(v);
  return keys.length <= PLAIN_ITEMS && keys.every((k) => isPlain((v as Obj)[k], depth + 1));
}

/** Of a record that is checked in place: drop unknown fields that do not hold plain data. */
function checkExtras(r: Repairs, field: string, o: Obj, known: ReadonlySet<string>): void {
  for (const k in o) {
    if (known.has(k) || o[k] === undefined || isPlain(o[k])) continue;
    delete o[k];
    r.fix(`${field}.${k.slice(0, 40)}`);
  }
}

/**
 * Of a record that is rebuilt (`to`): carry over the fields of `from` that `to` does not have when they hold plain
 * data. `known` names the optional fields that have a check of their own and were left out because of it.
 */
function copyExtras(r: Repairs, field: string, from: Obj, to: Obj, known: ReadonlySet<string> = KNOWN.none): void {
  for (const k in from) {
    if (has(to, k) || known.has(k) || from[k] === undefined) continue;
    if (isPlain(from[k])) to[k] = from[k];
    else r.fix(`${field}.${k.slice(0, 40)}`);
  }
}

/**
 * The fields checked one by one below, for checkExtras and copyExtras. An optional field with a check of its own
 * belongs in here: copyExtras would carry over what that check refused.
 */
const KNOWN = {
  none: new Set<string>(),
  world: new Set(['width', 'height', 'tileSize', 'terrain', 'food', 'fertility', 'baseFertility', 'elevation', 'climateMod', 'territory', 'terrainVersion', 'navVersion']),
  tribe: new Set(['id', 'name', 'hue', 'foundedTick', 'founderId', 'homeX', 'homeY', 'stockpile', 'members', 'peakMembers', 'totalJoined', 'extinctTick', 'relations', 'territory', 'roles', 'meanGenes', 'parentTribeId', 'books']),
  lineage: new Set(['id', 'name', 'parents', 'generation', 'birthTick', 'deathTick', 'deathCause', 'hue', 'tribeId', 'offspring', 'story']),
  event: new Set(['id', 'tick', 'category', 'severity', 'message', 'x', 'y', 'agentId', 'tribeId', 'agents', 'tribes']),
  disaster: new Set(['id', 'kind', 'x', 'y', 'radius', 'startTick', 'duration', 'intensity', 'active', 'killed', 'injured', 'infected', 'deaths', 'origin', 'there', 'before', 'shared']),
  sample: new Set(['tick', 'population', 'births', 'deaths', 'avgHealth', 'avgEnergy', 'avgHunger', 'avgAge', 'totalFood', 'avgFertility', 'infected', 'tribeCount', 'meanGeneration', 'maxGeneration', 'fights', 'shares', 'deathsByCause', 'geneMeans', 'geneStd', 'geneHist', 'tribePops', 'roles', 'actions', 'added', 'infections', 'recoveries', 'immune', 'byTribe']),
  stats: new Set(['sampleInterval', 'samples', 'counters', 'totals', 'chronicle']),
  counters: new Set(['births', 'deaths', 'added', 'infections', 'recoveries', 'fights', 'shares', 'deathsByCause']),
  totals: new Set(['births', 'deaths', 'peakPopulation', 'peakTick']),
  chronicle: new Set(['startPop', 'doubled', 'firsts', 'day', 'dayStartPop', 'dayBirths', 'dayDeaths', 'dayCauses', 'halfRef', 'lastHalfTick', 'sizeSaid', 'geneSince', 'geneSteps']),
  record: new Set(['tick', 'intervention', 'note', 'repeat']),
  diplomacy: new Set(['wars', 'alliances', 'feuds', 'rivals']),
  epidemic: new Set(['fresh', 'active', 'pandemic', 'deaths', 'peak', 'cases', 'recovered', 'told', 'spread', 'outbreak']),
  told: new Set(['kids', 'kills', 'blood', 'hunger', 'ill', 'age', 'line', 'gen', 'met', 'high', 'starved', 'famine']),
  stroke: new Set(['stroke', 'kind', 'event', 'sums', 'tiles']),
};

// ---------------------------------------------------------------- base64 (browser + Node, no Buffer/btoa)
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_ENC = new Uint8Array(64);
const B64_DEC = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) {
  B64_ENC[i] = B64.charCodeAt(i);
  B64_DEC[B64.charCodeAt(i)] = i;
}
const PAD = 61; // '='

/** Standard base64 (RFC 4648, with padding) of raw bytes. */
export function bytesToBase64(bytes: Uint8Array): string {
  const n = bytes.length;
  const out = new Uint8Array(Math.ceil(n / 3) * 4);
  let o = 0;
  let i = 0;
  for (; i + 2 < n; i += 3) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out[o++] = B64_ENC[v >>> 18];
    out[o++] = B64_ENC[(v >>> 12) & 63];
    out[o++] = B64_ENC[(v >>> 6) & 63];
    out[o++] = B64_ENC[v & 63];
  }
  const rem = n - i;
  if (rem === 1) {
    const v = bytes[i] << 16;
    out[o++] = B64_ENC[v >>> 18];
    out[o++] = B64_ENC[(v >>> 12) & 63];
    out[o++] = PAD;
    out[o++] = PAD;
  } else if (rem === 2) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out[o++] = B64_ENC[v >>> 18];
    out[o++] = B64_ENC[(v >>> 12) & 63];
    out[o++] = B64_ENC[(v >>> 6) & 63];
    out[o++] = PAD;
  }
  // Output is pure ASCII, so decoding it as UTF-8 is exact (and fast, without call-stack limits).
  return new TextDecoder().decode(out);
}

const b64val = (code: number): number => (code < 128 ? B64_DEC[code] : -1);

/** Decode standard base64 (padding optional). Throws on any invalid character or length. */
export function base64ToBytes(b64: string): Uint8Array {
  let end = b64.length;
  if (end > 0 && b64.charCodeAt(end - 1) === PAD) end--;
  if (end > 0 && b64.charCodeAt(end - 1) === PAD) end--;
  if (end < b64.length && b64.length % 4 !== 0) throw new Error('invalid base64 padding');
  const rem = end % 4;
  if (rem === 1) throw new Error('invalid base64 length');
  const out = new Uint8Array((end >> 2) * 3 + (rem ? rem - 1 : 0));
  const full = end - rem;
  let o = 0;
  for (let i = 0; i < full; i += 4) {
    const a = b64val(b64.charCodeAt(i));
    const b = b64val(b64.charCodeAt(i + 1));
    const c = b64val(b64.charCodeAt(i + 2));
    const d = b64val(b64.charCodeAt(i + 3));
    if ((a | b | c | d) < 0) throw new Error(`invalid base64 character near offset ${i}`);
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    out[o++] = v >>> 16;
    out[o++] = (v >>> 8) & 255;
    out[o++] = v & 255;
  }
  if (rem) {
    const a = b64val(b64.charCodeAt(full));
    const b = b64val(b64.charCodeAt(full + 1));
    const c = rem === 3 ? b64val(b64.charCodeAt(full + 2)) : 0;
    if ((a | b | c) < 0) throw new Error(`invalid base64 character near offset ${full}`);
    const v = (a << 18) | (b << 12) | (c << 6);
    out[o++] = v >>> 16;
    if (rem === 3) out[o++] = (v >>> 8) & 255;
  }
  return out;
}

// ---------------------------------------------------------------- typed arrays
type TypedArray =
  | Int8Array
  | Uint8Array
  | Uint8ClampedArray
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array;
type TypedCtor = { new (buffer: ArrayBuffer, byteOffset: number, length: number): TypedArray; new (length: number): TypedArray; BYTES_PER_ELEMENT: number };

const TYPED_CTORS: Record<string, TypedCtor> = {
  Int8Array: Int8Array as unknown as TypedCtor,
  Uint8Array: Uint8Array as unknown as TypedCtor,
  Uint8ClampedArray: Uint8ClampedArray as unknown as TypedCtor,
  Int16Array: Int16Array as unknown as TypedCtor,
  Uint16Array: Uint16Array as unknown as TypedCtor,
  Int32Array: Int32Array as unknown as TypedCtor,
  Uint32Array: Uint32Array as unknown as TypedCtor,
  Float32Array: Float32Array as unknown as TypedCtor,
  Float64Array: Float64Array as unknown as TypedCtor,
};

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Realm-independent typed-array kind, e.g. "Float32Array". */
const typedTag = (v: ArrayBufferView): string => Object.prototype.toString.call(v).slice(8, -1);

/** Reverse the byte order of every element in place (only used on big-endian hosts). */
function swapBytes(bytes: Uint8Array, bpe: number): Uint8Array {
  for (let i = 0; i + bpe <= bytes.length; i += bpe) {
    for (let a = i, b = i + bpe - 1; a < b; a++, b--) {
      const t = bytes[a];
      bytes[a] = bytes[b];
      bytes[b] = t;
    }
  }
  return bytes;
}

function encodeTyped(v: ArrayBufferView): { $typed: string; b64: string } {
  const tag = typedTag(v);
  const Ctor = TYPED_CTORS[tag];
  if (!Ctor) throw new Error(`Cannot save: unsupported binary data type ${tag}.`);
  let bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  if (!LITTLE_ENDIAN && Ctor.BYTES_PER_ELEMENT > 1) bytes = swapBytes(bytes.slice(), Ctor.BYTES_PER_ELEMENT);
  return { $typed: tag, b64: bytesToBase64(bytes) };
}

function decodeTyped(kind: string, b64: string, key: string): TypedArray {
  const Ctor = has(TYPED_CTORS, kind) ? TYPED_CTORS[kind] : undefined;
  if (!Ctor) throw new Error(`field ${shown(key)} uses an unsupported binary data type ${shown(kind)}`);
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(b64);
  } catch (e) {
    throw new Error(`binary field ${shown(key)} is corrupted (${errMsg(e)})`);
  }
  const bpe = Ctor.BYTES_PER_ELEMENT;
  if (bytes.length % bpe !== 0) throw new Error(`binary field ${shown(key)} is corrupted (${bytes.length} bytes is not a whole number of ${kind} elements)`);
  if (!LITTLE_ENDIAN && bpe > 1) swapBytes(bytes, bpe);
  return new Ctor(bytes.buffer as ArrayBuffer, 0, bytes.length / bpe);
}

// ---------------------------------------------------------------- JSON hooks
function replacer(_key: string, value: unknown): unknown {
  if (typeof value === 'number') {
    if (value !== value) return { $num: 'NaN' };
    if (value === Infinity) return { $num: 'Infinity' };
    if (value === -Infinity) return { $num: '-Infinity' };
    if (value === 0 && 1 / value < 0) return { $num: '-0' };
    return value;
  }
  if (typeof value === 'object' && value !== null && ArrayBuffer.isView(value)) return encodeTyped(value);
  return value;
}

function reviver(key: string, value: unknown): unknown {
  if (key === '__proto__') return undefined; // never let a file smuggle a prototype key into our objects
  if (isObj(value)) {
    const tag = value.$num;
    if (typeof tag === 'string') {
      if (tag === 'NaN') return NaN;
      if (tag === 'Infinity') return Infinity;
      if (tag === '-Infinity') return -Infinity;
      if (tag === '-0') return -0;
      return value;
    }
    if (typeof value.$typed === 'string' && typeof value.b64 === 'string') return decodeTyped(value.$typed, value.b64, key);
  }
  return value;
}

// ---------------------------------------------------------------- public API

/** The text of a save file for `state`, with the version the state itself names. */
export function stateToText(state: SimState, savedAt: string, pretty = false, sent?: readonly InterventionRecord[]): string {
  const file = {
    format: SAVE_FORMAT,
    version: state.version,
    savedAt,
    scenarioId: state.scenarioId,
    tick: state.tick,
    population: state.agents?.length,
    ...(sent?.length ? { sent } : {}),
    state,
  };
  return JSON.stringify(file, replacer, pretty ? 1 : undefined);
}

/** Serialise a simulation to JSON text (typed arrays → base64). Take saves between ticks. `sent`: see the file format above. */
export function serializeSim(sim: Simulation, opts: { savedAt?: string; pretty?: boolean; sent?: readonly InterventionRecord[] } = {}): string {
  // state.rngState is only refreshed at the end of step(); take the live generator state so a save made
  // after RNG use outside a tick (e.g. right after Simulation.create spawned the founders) is exact.
  const state: SimState = { ...sim.state, version: SAVE_VERSION, rngState: sim.rng.getState(), disasterRngState: sim.disasterRng.getState() };
  return stateToText(state, opts.savedAt ?? new Date().toISOString(), opts.pretty, opts.sent);
}

export interface LoadOptions {
  /** Receives human-readable descriptions of every non-fatal repair made while loading. */
  warnings?: string[];
  /** Override the size limit (characters). Default MAX_SAVE_CHARS (100 MB). */
  maxChars?: number;
  /** Set by the loader: the format version of the file. */
  version?: number;
  /** Set by the loader: what the maker of the link this world came from did in it (undefined: it came from no link). */
  sent?: readonly InterventionRecord[];
}

/** What the maker of a link did, out of a file: whatever cannot be a record of it is left out. */
function readSent(raw: unknown, { world }: SimState): InterventionRecord[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const bounds = { worldW: world.width * world.tileSize, worldH: world.height * world.tileSize };
  const out = raw.slice(0, LIMITS.interventionLog).flatMap((e): InterventionRecord[] => {
    const intervention = isObj(e) && isInt(e.tick) && e.tick >= 0 ? normalizeIntervention(e.intervention, bounds) : null;
    return intervention ? [{ tick: (e as Obj).tick as number, intervention }] : [];
  });
  return out.length ? out : undefined;
}

/** Parse + validate a save file. Throws Error with a human-readable message on invalid input. */
export function deserializeState(json: string, options: LoadOptions = {}): SimState {
  if (typeof json !== 'string') throw new SaveLoadError('not-a-save', 'Cannot load: save data must be JSON text.');
  const limit = options.maxChars ?? MAX_SAVE_CHARS;
  if (json.length > limit) throw tooLarge(json.length, limit);
  const text = json.charCodeAt(0) === 0xfeff ? json.slice(1) : json; // tolerate a UTF-8 BOM
  if (/^\s*$/.test(text)) throw new SaveLoadError('not-a-save', 'Cannot load: the file is empty.');
  // never echo the file's bytes back (a renamed picture would fill the message with garbage)
  if (looksBinary(text)) throw new SaveLoadError('not-a-save', 'Cannot load: this is not a save file. It looks like binary data, such as a picture or an archive.');

  let root: unknown;
  try {
    root = JSON.parse(text, reviver);
  } catch (e) {
    if (e instanceof SyntaxError) {
      const where = jsonErrorPlace(e.message);
      if (/^\s*\{/.test(text)) throw new SaveLoadError('damaged', `Cannot load: the file is not valid JSON${where}. It may be truncated or damaged.`);
      throw new SaveLoadError('not-a-save', `Cannot load: the file is not valid JSON${where}, so it is not a save file.`);
    }
    throw new Error(`Cannot load: ${errMsg(e)}.`);
  }
  if (!isObj(root) || root.format !== SAVE_FORMAT) {
    throw new SaveLoadError('not-a-save', `Cannot load: this is not an Artificial Life save file (expected "format": "${SAVE_FORMAT}").`);
  }
  const version = root.version;
  if (!isInt(version) || version < 1) throw new Error('Cannot load: the save file has no valid format version.');
  if (version > SAVE_VERSION) {
    throw new SaveLoadError(
      'newer-version',
      'Cannot load: this save was made by a newer version of Artificial Life than this one. Open it with the version that made it, or get the newest version first.',
    );
  }
  if (!isObj(root.state)) throw new Error('Cannot load: the save file contains no simulation state.');

  options.version = version;
  const r = new Repairs(version < SAVE_VERSION);
  const state = sanitizeState(root.state, r);
  keepUnchecked(root.state, state, r);
  // a run that an older version started followed that version's rules from its first day: replay and restart say so
  if (version < SAVE_VERSION) state.startVersion ??= version;
  if (options.warnings) options.warnings.push(...r.list());
  options.sent = readSent(root.sent, state);
  return state;
}

export interface SaveValidation {
  ok: boolean;
  /** Fatal problems (the save cannot be loaded). */
  errors: string[];
  /** Non-fatal problems that loading repairs automatically. */
  warnings: string[];
}

/** The error for a file over the size limit (also used by the app before it reads a file). */
export function tooLarge(size: number, limit = MAX_SAVE_CHARS): SaveLoadError {
  const mb = (n: number) => (n / (1024 * 1024)).toFixed(1);
  return new SaveLoadError('too-large', `Cannot load: the file is too large (${mb(size)} MB; the limit is ${mb(limit)} MB).`);
}

/** Check a save without loading it into a simulation. */
export function validateSave(json: string): SaveValidation {
  const warnings: string[] = [];
  try {
    deserializeState(json, { warnings });
    return { ok: true, errors: [], warnings };
  } catch (e) {
    return { ok: false, errors: [errMsg(e)], warnings };
  }
}

/** Convenience: parse, validate and rebuild a runnable Simulation. */
export function loadSim(json: string, options: LoadOptions = {}): Simulation {
  return Simulation.fromState(deserializeState(json, options));
}

/**
 * A simulation that goes on from a structured clone of a state (an in-memory copy, IndexedDB, postMessage).
 * Cloned agents have other V8 hidden classes than live ones, which makes every tick markedly slower
 * (tests/agent-shape.test.ts), so the state is rebuilt through the save format. That also checks a state that
 * another version of the app stored, by the version it names. `state` itself is only read and can be used again;
 * its random streams must be up to date (history.copyState and keep.keepWorld see to that). `options.sent`: what was
 * kept with it, which is checked in the same way.
 */
export function simFromClone(state: SimState, options: LoadOptions = {}): Simulation {
  return loadSim(stateToText(state, '', false, options.sent), options);
}

/** Suggested download name, e.g. "artificial-life_two-civs_seed42_day4_t2100.json" (the clock's day: Day 1 is the first). */
export function saveFileName(sim: Simulation): string {
  const s = sim.state;
  const scen = String(s.scenarioId || 'custom')
    .replace(/[^a-z0-9-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'custom';
  const dl = Math.max(1, s.config.dayLength);
  const day = Math.floor((Math.max(0, s.tick) + Math.round(DAY_START * dl)) / dl) + 1;
  return `artificial-life_${scen}_seed${s.config.seed >>> 0}_day${day}_t${s.tick}.json`;
}

// ---------------------------------------------------------------- sanitising

interface Refs {
  tick: number;
  W: number; // world size in world units
  H: number;
  world: WorldState;
  nextAgentId: number;
  nextTribeId: number;
  /** Tribes present in state.tribes (agents may only belong to these). */
  tribeIds: Set<number>;
}

/** An agent id that was allocated at some point (living or dead). */
const allocatedAgent = (refs: Refs, v: unknown): v is number => isInt(v) && v >= 1 && v < refs.nextAgentId;
const allocatedTribe = (refs: Refs, v: unknown): v is number => isInt(v) && v >= 1 && v < refs.nextTribeId;

function agentRef(r: Repairs, field: string, refs: Refs, v: unknown): number {
  if (v === NONE || allocatedAgent(refs, v)) return v as number;
  r.fix(field);
  return NONE;
}

function tribeRef(r: Repairs, field: string, refs: Refs, v: unknown): number {
  if (v === NONE || allocatedTribe(refs, v)) return v as number;
  r.fix(field);
  return NONE;
}

function parentPair(r: Repairs, field: string, refs: Refs, v: unknown): [number, number] {
  if (!Array.isArray(v) || v.length !== 2) {
    r.fix(field);
    return [NONE, NONE];
  }
  return [agentRef(r, field, refs, v[0]), agentRef(r, field, refs, v[1])];
}

/** Position inside [0, size); anything else is clamped to the simulation's own margin. */
function coordInside(r: Repairs, field: string, v: unknown, size: number): number {
  if (!isFiniteNum(v)) {
    r.fix(field);
    return size / 2;
  }
  if (v >= 0 && v < size) return v;
  r.fix(field);
  return clamp(v, 0.5, size - 0.5);
}

function fixedNumArray(r: Repairs, field: string, v: unknown, len: number, def: number, min: number, max: number): number[] {
  const src = Array.isArray(v) ? v : ArrayBuffer.isView(v) ? Array.from(v as TypedArray) : null;
  if (!src) {
    r.fix(field);
    return new Array<number>(len).fill(def);
  }
  if (src.length !== len) r.fix(field);
  const out = new Array<number>(len);
  for (let i = 0; i < len; i++) out[i] = i < src.length ? num(r, field, src[i], def, min, max) : def;
  return out;
}

function causeRecord(r: Repairs, field: string, v: unknown): Record<DeathCause, number> {
  const src = isObj(v) ? v : (r.fix(field), {} as Obj);
  const out = {} as Record<DeathCause, number>;
  for (const c of DEATH_CAUSES) out[c] = has(src, c) ? num(r, field, src[c], 0, 0, BIG) : 0;
  return out;
}

function roleRecord(r: Repairs, field: string, v: unknown): Record<Role, number> {
  const src = isObj(v) ? v : (r.fix(field), {} as Obj);
  const out = {} as Record<Role, number>;
  for (const k of ROLES) out[k] = has(src, k) ? num(r, field, src[k], 0, 0, BIG) : 0;
  return out;
}

/** Keep only ActionKind keys with numeric (non-NaN) values (in place, preserving order). */
function actionRecord(r: Repairs, field: string, v: unknown): Partial<Record<ActionKind, number>> {
  if (!isObj(v)) {
    if (v !== undefined) r.fix(field);
    return {};
  }
  for (const k of Object.keys(v)) {
    const x = v[k];
    if (!ACTION_SET.has(k) || typeof x !== 'number' || x !== x) {
      delete v[k];
      r.fix(field);
    }
  }
  return v as Partial<Record<ActionKind, number>>;
}

/** Take a list, dropping entries that fail `keep`, capped to `cap` (keeping the first or last entries). */
function list<T>(r: Repairs, field: string, v: unknown, cap: number, keepLast: boolean, keep: (e: unknown) => T | null): T[] {
  if (!Array.isArray(v)) {
    if (v !== undefined) r.fix(field);
    return [];
  }
  let src: unknown[] = v;
  if (src.length > cap) {
    r.fix(field, src.length - cap);
    src = keepLast ? src.slice(src.length - cap) : src.slice(0, cap);
  }
  const out: T[] = [];
  for (const e of src) {
    const k = keep(e);
    if (k === null) r.fix(field);
    else out.push(k);
  }
  return out;
}

// ---------------------------------------------------------------- config

const SPEC_BY_KEY = new Map<string, { min: number; max: number }>(PARAM_SPECS.map((p) => [p.key, p]));
const EXTRA_BOUNDS: Record<string, [number, number]> = {
  worldWidth: [MIN_DIM, MAX_DIM],
  worldHeight: [MIN_DIM, MAX_DIM],
  tileSize: [1, MAX_TILE_SIZE],
  dayLength: [10, 1_000_000],
  daysPerSeason: [1, 100_000],
};
const INT_CONFIG_KEYS = new Set<string>(['worldWidth', 'worldHeight', 'maxAgents', 'dayLength', 'daysPerSeason']);

/** Validate one config value against DEFAULT_CONFIG's type and PARAM_SPECS / sane bounds. undefined = unusable. */
function configValue(r: Repairs, key: keyof SimConfig, v: unknown): number | boolean | undefined {
  const field = `config.${key}`;
  const def = DEFAULT_CONFIG[key];
  if (typeof def === 'boolean') {
    if (typeof v === 'boolean') return v;
    r.fix(field);
    return undefined;
  }
  if (!isFiniteNum(v)) {
    r.fix(field);
    return undefined;
  }
  if (key === 'seed') {
    const s = v >>> 0;
    if (s !== v) r.fix(field);
    return s;
  }
  // A setting outside its slider's range is brought into it, so such a run goes on differently after loading (births switched
  // off with reproductionRate 0 come back at 0.2). Nobody can set one in the app: only tests that build such worlds see it.
  const spec = SPEC_BY_KEY.get(key);
  const [lo, hi] = spec ? [spec.min, spec.max] : (EXTRA_BOUNDS[key] ?? [-BIG, BIG]);
  const x = clamp(INT_CONFIG_KEYS.has(key) ? Math.round(v) : v, lo, hi);
  if (x !== v) r.fix(field);
  return x;
}

function sanitizeConfig(raw: unknown, r: Repairs): SimConfig {
  const cfg: SimConfig = { ...DEFAULT_CONFIG };
  if (!isObj(raw)) {
    r.note('The settings were missing, so the defaults were used.');
    return cfg;
  }
  const out = cfg as unknown as Obj;
  for (const key of Object.keys(DEFAULT_CONFIG) as (keyof SimConfig)[]) {
    if (!has(raw, key)) {
      if (!r.older) r.fix(`config.${key} (missing)`);
      continue;
    }
    const v = configValue(r, key, raw[key]);
    if (v !== undefined) out[key] = v;
  }
  for (const key of Object.keys(raw)) if (!has(DEFAULT_CONFIG as unknown as Obj, key)) r.note(`This version has no setting "${key.slice(0, 40)}", so it was left out.`);
  return cfg;
}

// ---------------------------------------------------------------- world

function worldLayer(raw: Obj, key: string, kind: string, n: number, w: number, h: number): TypedArray {
  const v = raw[key];
  const Ctor = TYPED_CTORS[kind];
  if (Array.isArray(v)) {
    // tolerate plain number arrays (hand-edited saves / external tools); values are range-checked later
    if (v.length !== n) throw new Error(`Cannot load: the world "${key}" layer has ${v.length} tiles but the ${w}×${h} map needs ${n}, so the save is corrupted.`);
    const arr = new Ctor(n);
    for (let i = 0; i < n; i++) arr[i] = typeof v[i] === 'number' ? (v[i] as number) : NaN;
    return arr;
  }
  if (v === undefined || v === null) throw new Error(`Cannot load: the world map is missing its "${key}" layer.`);
  if (!ArrayBuffer.isView(v)) throw new Error(`Cannot load: the world "${key}" layer is unreadable.`);
  const tag = typedTag(v);
  if (tag !== kind) throw new Error(`Cannot load: the world "${key}" layer has the wrong data type (${tag}; expected ${kind}).`);
  const len = (v as TypedArray).length;
  if (len !== n) throw new Error(`Cannot load: the world "${key}" layer has ${len} tiles but the ${w}×${h} map needs ${n}, so the save is corrupted.`);
  return v as TypedArray;
}

/** Clamp a float layer to [min,max] in place (NaN → nanTo). -0 and in-range values are untouched. */
function clampLayer(r: Repairs, field: string, a: Float32Array, min: number, max: number, nanTo: number): void {
  let bad = 0;
  for (let i = 0; i < a.length; i++) {
    const v = a[i];
    if (v >= min && v <= max) continue;
    a[i] = v !== v ? nanTo : v < min ? min : max;
    bad++;
  }
  if (bad) r.fix(field, bad);
}

function sanitizeWorld(raw: unknown, r: Repairs): WorldState {
  if (!isObj(raw)) throw new Error('Cannot load: the save contains no world map.');
  const { width, height, tileSize } = raw;
  if (!isInt(width) || !isInt(height) || width < MIN_DIM || height < MIN_DIM || width > MAX_DIM || height > MAX_DIM || width * height > MAX_TILES) {
    throw new Error(`Cannot load: invalid world size ${shown(width)}×${shown(height)} tiles.`);
  }
  if (!isFiniteNum(tileSize) || tileSize < 1 || tileSize > MAX_TILE_SIZE) throw new Error(`Cannot load: invalid world tile size ${shown(tileSize)}.`);
  const n = width * height;
  const terrain = worldLayer(raw, 'terrain', 'Uint8Array', n, width, height) as Uint8Array;
  const food = worldLayer(raw, 'food', 'Float32Array', n, width, height) as Float32Array;
  const fertility = worldLayer(raw, 'fertility', 'Float32Array', n, width, height) as Float32Array;
  const baseFertility = worldLayer(raw, 'baseFertility', 'Float32Array', n, width, height) as Float32Array;
  const elevation = worldLayer(raw, 'elevation', 'Float32Array', n, width, height) as Float32Array;
  const climateMod = worldLayer(raw, 'climateMod', 'Float32Array', n, width, height) as Float32Array;
  // tribe ids are not bounded by 32,767: territory is Int32 (saves from before that stored Int16, widened here)
  const oldTerritory = ArrayBuffer.isView(raw.territory) && typedTag(raw.territory as ArrayBufferView) === 'Int16Array';
  const territory = oldTerritory
    ? Int32Array.from(worldLayer(raw, 'territory', 'Int16Array', n, width, height) as Int16Array)
    : (worldLayer(raw, 'territory', 'Int32Array', n, width, height) as Int32Array);

  let bad = 0;
  for (let i = 0; i < n; i++) {
    if (terrain[i] >= TERRAIN_COUNT) {
      terrain[i] = TERRAIN.Grass as TerrainType;
      bad++;
    }
  }
  if (bad) r.fix('world.terrain', bad);
  clampLayer(r, 'world.food', food, 0, MAX_TILE_FOOD, 0);
  // Fertility is documented as 0..1; allow up to 2 so a fertility-multiplied world (WorldGenOptions.fertility ≤ 2) is never altered.
  clampLayer(r, 'world.fertility', fertility, 0, 2, 1);
  clampLayer(r, 'world.baseFertility', baseFertility, 0, 2, 1);
  clampLayer(r, 'world.elevation', elevation, 0, 1, 0.5);
  clampLayer(r, 'world.climateMod', climateMod, 0, 100, 1);

  raw.terrain = terrain;
  raw.food = food;
  raw.fertility = fertility;
  raw.baseFertility = baseFertility;
  raw.elevation = elevation;
  raw.climateMod = climateMod;
  raw.territory = territory; // values checked once tribe ids are known
  raw.terrainVersion = int(r, 'world.terrainVersion', raw.terrainVersion ?? 0, 0, 0, BIG);
  raw.navVersion = int(r, 'world.navVersion', raw.navVersion ?? 0, 0, 0, BIG);
  checkExtras(r, 'world', raw, KNOWN.world);
  return raw as unknown as WorldState;
}

// ---------------------------------------------------------------- environment

function sanitizeEnv(raw: unknown, config: SimConfig, r: Repairs): EnvState {
  const def = initEnvironment(config);
  if (!isObj(raw)) {
    r.note('The clock and season were missing and have been reset to the start of spring.');
    return def;
  }
  raw.timeOfDay = num(r, 'env.timeOfDay', raw.timeOfDay, def.timeOfDay, 0, 1);
  raw.daylight = num(r, 'env.daylight', raw.daylight, def.daylight, 0, 1);
  raw.day = num(r, 'env.day', raw.day, def.day, 0, BIG);
  raw.season = isInt(raw.season) && raw.season >= 0 && raw.season <= 3 ? raw.season : (r.fix('env.season'), def.season);
  raw.seasonProgress = num(r, 'env.seasonProgress', raw.seasonProgress, def.seasonProgress, 0, 1);
  raw.year = num(r, 'env.year', raw.year, def.year, 0, BIG);
  raw.temperature = num(r, 'env.temperature', raw.temperature, def.temperature, -500, 500);
  raw.tempOffset = num(r, 'env.tempOffset', raw.tempOffset, def.tempOffset, -500, 500);
  raw.seasonGrowth = num(r, 'env.seasonGrowth', raw.seasonGrowth, def.seasonGrowth, 0, 1000);
  checkExtras(r, 'env', raw, new Set(Object.keys(def)));
  return raw as unknown as EnvState;
}

// ---------------------------------------------------------------- agents

/**
 * Pass 1: keep agents with a usable identity (unique id, alive, genes, finite position). More than any world can
 * hold are cut (keeping the first ones in the file, so the result is deterministic), but not those above the
 * world's own cap: lowering that cap removes nobody in a running world, so saving and loading must not either.
 * A file whose agent list cannot be read at all is refused rather than loaded as an empty world.
 */
function collectAgents(raw: unknown, r: Repairs, ownCap: number): Obj[] {
  const cap = Math.max(ownCap, MAX_AGENTS_LOADED);
  if (!Array.isArray(raw)) {
    throw new SaveLoadError(
      'damaged',
      `Cannot load: the save is damaged. Its list of creatures is ${raw === undefined ? 'missing' : 'unreadable'}, so it would load as an empty world.`,
    );
  }
  let src: unknown[] = raw;
  if (src.length > MAX_AGENTS_HARD) {
    r.note(`The save lists ${src.length} creatures; only the first ${MAX_AGENTS_HARD} were read.`);
    src = src.slice(0, MAX_AGENTS_HARD);
  }
  const seen = new Set<number>();
  const out: Obj[] = [];
  let invalid = 0;
  let dupes = 0;
  let dead = 0;
  for (const a of src) {
    if (!isObj(a) || !isInt(a.id) || a.id < 1 || a.id > MAX_ID) invalid++;
    else if (seen.has(a.id)) dupes++;
    else if (a.alive === false) dead++;
    else if (!(Array.isArray(a.genes) || ArrayBuffer.isView(a.genes)) || !isFiniteNum(a.x) || !isFiniteNum(a.y)) invalid++;
    else {
      seen.add(a.id);
      out.push(a);
    }
  }
  if (invalid && !out.length) {
    throw new SaveLoadError('damaged', `Cannot load: the save is damaged. None of its ${src.length} creatures could be read, so it would load as an empty world.`);
  }
  if (invalid) r.note(`Removed ${invalid} creature${invalid === 1 ? '' : 's'} with an unusable number, genes or position.`);
  if (dupes) r.note(`Removed ${dupes} creature${dupes === 1 ? '' : 's'} listed twice.`);
  if (dead) r.note(`Removed ${dead} dead creature${dead === 1 ? '' : 's'} from the list of the living.`);
  if (out.length > cap) {
    r.note(`The save has ${out.length} living creatures, more than the ${cap} a world can hold. Only the first ${cap} were loaded.`);
    out.length = cap;
  }
  return out;
}

function sanitizeGenes(r: Repairs, v: unknown): number[] {
  return fixedNumArray(r, 'agent.genes', v, GENE_COUNT, 0.5, 0, 1);
}

function memorySpot(r: Repairs, field: string, e: unknown): Obj | null {
  if (!isObj(e) || !isFiniteNum(e.x) || !isFiniteNum(e.y)) return null;
  e.value = num(r, field, e.value, 0);
  e.tick = num(r, field, e.tick, 0);
  return e;
}

/**
 * Rebuild a sanitised agent as ONE object literal in lifecycle.createAgent's key order (nested records too).
 * Adding 47 fields one by one would drop the object into V8's slow dictionary mode, and a different key
 * order would give loaded agents another hidden class than live ones — either makes every tick markedly
 * slower. So a new field of createAgent belongs in this literal, at the same place (tests/agent-shape.test.ts);
 * one that is missing here is carried over at the end.
 */
function canonicalAgent(a: Obj, r: Repairs): Obj {
  const sk = a.skills as Obj;
  const st = a.stats as Obj;
  const mem = a.memory as Obj;
  const out: Obj = {
    id: a.id,
    name: a.name,
    alive: a.alive,
    generation: a.generation,
    parents: a.parents,
    birthTick: a.birthTick,
    age: a.age,
    x: a.x,
    y: a.y,
    vx: a.vx,
    vy: a.vy,
    heading: a.heading,
    genes: a.genes,
    traits: a.traits,
    health: a.health,
    food: a.food,
    energy: a.energy,
    carried: a.carried,
    action: a.action,
    actionTicks: a.actionTicks,
    targetX: a.targetX,
    targetY: a.targetY,
    targetId: a.targetId,
    decisionCooldown: a.decisionCooldown,
    utilities: a.utilities,
    thought: a.thought,
    reproCooldown: a.reproCooldown,
    offspring: a.offspring,
    children: a.children,
    tribeId: a.tribeId,
    relationships: a.relationships,
    role: a.role,
    skills: { forage: sk.forage, combat: sk.combat, social: sk.social },
    infection: a.infection,
    virulence: a.virulence,
    immuneTicks: a.immuneTicks,
    memory: { food: mem.food, danger: mem.danger },
    history: a.history,
    stats: { foodEaten: st.foodEaten, distance: st.distance, kills: st.kills, shared: st.shared, received: st.received, fights: st.fights },
    deathTick: a.deathTick,
    deathCause: a.deathCause,
    lastAttackerId: a.lastAttackerId,
    fear: a.fear,
    sinceMeal: a.sinceMeal,
    route: a.route,
    trek: a.trek,
    diseaseHp: a.diseaseHp,
  };
  copyExtras(r, 'agent', a, out);
  copyExtras(r, 'agent.skills', sk, out.skills as Obj);
  copyExtras(r, 'agent.memory', mem, out.memory as Obj);
  copyExtras(r, 'agent.stats', st, out.stats as Obj);
  return out;
}

/** Pass 2: sanitise every known field of a living agent in place. */
function sanitizeAgent(a: Obj, refs: Refs, r: Repairs): void {
  a.name = str(r, 'agent.name', a.name, 'Nameless', 40);
  if (a.alive !== true) {
    r.fix('agent.alive');
    a.alive = true;
  }
  a.generation = int(r, 'agent.generation', a.generation, 0, 0, 1e9);
  a.parents = parentPair(r, 'agent.parents', refs, a.parents);
  a.age = num(r, 'agent.age', a.age, 0, 0, BIG);
  a.birthTick = num(r, 'agent.birthTick', a.birthTick, refs.tick - (a.age as number));
  a.x = coordInside(r, 'agent.x', a.x, refs.W);
  a.y = coordInside(r, 'agent.y', a.y, refs.H);
  // a running simulation never leaves a living agent on deep water / walls between ticks (terrain painting
  // moves or kills it); put one that a damaged file strands there back on the nearest open ground
  const w = refs.world;
  const ti = Math.floor((a.y as number) / w.tileSize) * w.width + Math.floor((a.x as number) / w.tileSize);
  if (!TERRAIN_INFO[w.terrain[ti] as TerrainType]?.passable) {
    const p = findPassableInWorld(w, a.x as number, a.y as number, Math.max(refs.W, refs.H));
    if (p) {
      r.fix('agent.position (impassable terrain)');
      a.x = p.x;
      a.y = p.y;
    }
  }
  a.vx = num(r, 'agent.vx', a.vx, 0, -1e4, 1e4);
  a.vy = num(r, 'agent.vy', a.vy, 0, -1e4, 1e4);
  a.heading = num(r, 'agent.heading', a.heading, 0);

  const genes = sanitizeGenes(r, a.genes);
  a.genes = genes;
  const traits = expressTraits(genes); // phenotype is a pure function of genes — never trust stored traits
  a.traits = traits;

  a.health = num(r, 'agent.health', a.health, traits.maxHealth, 0, traits.maxHealth);
  a.food = num(r, 'agent.food', a.food, traits.maxFood * 0.5, 0, traits.maxFood);
  a.energy = num(r, 'agent.energy', a.energy, 1, 0, 1);
  a.carried = num(r, 'agent.carried', a.carried, 0, 0, 1e6);

  if (typeof a.action !== 'string' || !ACTION_SET.has(a.action)) {
    r.fix('agent.action');
    a.action = 'idle';
  }
  a.actionTicks = num(r, 'agent.actionTicks', a.actionTicks, 0, 0, BIG);
  // NaN = "no positional target" (old saves may hold null)
  for (const k of ['targetX', 'targetY'] as const) {
    const t = a[k];
    if (!isFiniteNum(t)) {
      if (!(t === null || (typeof t === 'number' && t !== t))) r.fix(`agent.${k}`);
      a[k] = NaN;
    } else if (Math.abs(t) > MAX_COORD) {
      r.fix(`agent.${k}`);
      a[k] = NaN;
    }
  }
  a.targetId = agentRef(r, 'agent.targetId', refs, a.targetId);
  a.decisionCooldown = num(r, 'agent.decisionCooldown', a.decisionCooldown, 0);
  a.utilities = actionRecord(r, 'agent.utilities', a.utilities);
  a.thought = str(r, 'agent.thought', a.thought ?? '', '', 300);

  a.reproCooldown = num(r, 'agent.reproCooldown', a.reproCooldown, 0);
  a.offspring = num(r, 'agent.offspring', a.offspring, 0, 0, BIG);
  a.children = list(r, 'agent.children', a.children, AGENT_CAPS.children, true, (e) => (allocatedAgent(refs, e) ? e : null));

  if (a.tribeId !== NONE && !(isInt(a.tribeId) && refs.tribeIds.has(a.tribeId))) {
    r.fix('agent.tribeId (unknown tribe)');
    a.tribeId = NONE;
  }
  const selfId = a.id as number;
  const relSeen = new Set<number>();
  a.relationships = list(r, 'agent.relationships', a.relationships, AGENT_CAPS.relationships, false, (e) => {
    if (!isObj(e) || !allocatedAgent(refs, e.id) || e.id === selfId || relSeen.has(e.id)) return null;
    relSeen.add(e.id);
    e.affinity = num(r, 'relationship.affinity', e.affinity, 0, -1, 1);
    if (e.kin !== 0 && e.kin !== 1 && e.kin !== 2) {
      r.fix('relationship.kin');
      e.kin = 0;
    }
    e.lastTick = num(r, 'relationship.lastTick', e.lastTick, refs.tick);
    e.interactions = num(r, 'relationship.interactions', e.interactions, 0, 0, BIG);
    return e;
  });
  if (typeof a.role !== 'string' || !ROLE_SET.has(a.role)) {
    r.fix('agent.role');
    a.role = 'none';
  }
  const skills = isObj(a.skills) ? a.skills : (r.fix('agent.skills'), {} as Obj);
  for (const k of ['forage', 'combat', 'social']) skills[k] = num(r, 'agent.skills', skills[k], 0, 0, 1);
  a.skills = skills;

  a.infection = num(r, 'agent.infection', a.infection, 0, 0, BIG);
  a.virulence = num(r, 'agent.virulence', a.virulence, 0, 0, 1);
  a.immuneTicks = num(r, 'agent.immuneTicks', a.immuneTicks, 0, 0, BIG);

  const mem = isObj(a.memory) ? a.memory : (r.fix('agent.memory'), {} as Obj);
  mem.food = list(r, 'agent.memory', mem.food ?? [], AGENT_CAPS.foodMemory, false, (e) => memorySpot(r, 'agent.memory', e));
  mem.danger = list(r, 'agent.memory', mem.danger ?? [], AGENT_CAPS.dangerMemory, false, (e) => memorySpot(r, 'agent.memory', e));
  a.memory = mem;
  a.history = lifeLog(r, 'agent.history', refs, a.history ?? []);
  const st = isObj(a.stats) ? a.stats : (r.fix('agent.stats'), {} as Obj);
  for (const k of ['foodEaten', 'distance', 'kills', 'shared', 'received', 'fights']) st[k] = num(r, 'agent.stats', st[k] ?? 0, 0, 0, BIG);
  a.stats = st;

  if (a.deathTick !== -1 || a.deathCause !== null) {
    r.fix('agent.deathTick');
    a.deathTick = -1;
    a.deathCause = null;
  }
  a.lastAttackerId = agentRef(r, 'agent.lastAttackerId', refs, a.lastAttackerId ?? NONE);
  // documented optional extension fields
  if (a.fear !== undefined) a.fear = num(r, 'agent.fear', a.fear, 0, 0, 1);
  if (a.sinceMeal !== undefined) a.sinceMeal = num(r, 'agent.sinceMeal', a.sinceMeal, 0, 0, BIG);
  // disease.ts: health right after the last disease update (a number only while infected; absent = no healing to suppress)
  if (a.diseaseHp !== undefined) {
    if (!isFiniteNum(a.diseaseHp) || (a.infection as number) <= 0) {
      r.fix('agent.diseaseHp');
      a.diseaseHp = undefined;
    } else a.diseaseHp = num(r, 'agent.diseaseHp', a.diseaseHp, 0, 0, traits.maxHealth);
  }
  // steering.ts: planned route (kept exactly when valid, so a loaded run follows the same waypoints)
  if (a.route !== undefined) {
    const rt = a.route;
    const okCoord = (v: unknown, max: number) => isFiniteNum(v) && v >= 0 && v <= max;
    const valid =
      isObj(rt) &&
      isFiniteNum(rt.gx) &&
      isFiniteNum(rt.gy) &&
      Array.isArray(rt.pts) &&
      rt.pts.length % 2 === 0 &&
      rt.pts.length <= 2 * NAV.maxWaypoints &&
      rt.pts.every((v: unknown, k: number) => okCoord(v, k % 2 === 0 ? refs.W : refs.H)) &&
      isInt(rt.i) &&
      rt.i >= 0 &&
      rt.i % 2 === 0 &&
      (rt.pts.length === 0 ? rt.i === 0 : rt.i <= rt.pts.length - 2) &&
      isInt(rt.t) &&
      rt.t >= 0 &&
      rt.t <= refs.tick + 2 * ROUTE.failRetry + ROUTE.directRecheck &&
      isInt(rt.v) &&
      (rt.fail === undefined || typeof rt.fail === 'boolean') &&
      (rt.b === undefined || (isFiniteNum(rt.b) && rt.b >= 0)) &&
      (rt.bt === undefined || (isInt(rt.bt) && rt.bt >= 0 && rt.bt <= refs.tick)) &&
      (rt.p === undefined || (isInt(rt.p) && rt.p >= 1 && rt.p <= ROUTE.maxPartial)) &&
      (rt.wait === undefined || typeof rt.wait === 'boolean') &&
      (rt.w === undefined || (isInt(rt.w) && rt.w >= 1 && rt.w <= 1_000_000)) &&
      Object.keys(rt).every((k) => ['gx', 'gy', 'pts', 'i', 't', 'v', 'fail', 'b', 'bt', 'p', 'wait', 'w'].includes(k));
    if (!valid) {
      r.fix('agent.route');
      a.route = undefined; // steering simply plans again
    }
  }
  // brain.ts: a committed trek, a migration or a raid. Saves made before raids were treks hold migrations without
  // kind / tribe. Rebuilt with all five keys in createAgent's order, so every trek object has one shape.
  if (a.trek !== undefined) {
    const tk = a.trek;
    const kind = isObj(tk) ? (tk.kind === undefined ? 'migrate' : tk.kind) : undefined;
    const raid = kind === 'raid';
    const ok =
      isObj(tk) &&
      (kind === 'migrate' || raid) &&
      isFiniteNum(tk.x) && tk.x >= 0 && tk.x <= refs.W &&
      isFiniteNum(tk.y) && tk.y >= 0 && tk.y <= refs.H &&
      isInt(tk.until) &&
      tk.until >= 0 &&
      tk.until <= refs.tick + (raid ? RAID_TREK_TICKS : TREK_TICKS) &&
      // a raid names the enemy tribe (an allocated id: one that has since died out is dropped by the brain);
      // a migration names none
      (raid ? isInt(tk.tribe) && tk.tribe >= 1 && tk.tribe < refs.nextTribeId : tk.tribe === undefined || tk.tribe === NONE) &&
      Object.keys(tk).every((k) => k === 'x' || k === 'y' || k === 'until' || k === 'kind' || k === 'tribe');
    if (!ok) {
      r.fix('agent.trek');
      a.trek = undefined;
    } else a.trek = { x: tk.x, y: tk.y, until: tk.until, kind, tribe: raid ? tk.tribe : NONE };
  }
}

// ---------------------------------------------------------------- tribes & lineage

function collectById(raw: unknown, what: string, cap: number, r: Repairs): Obj[] {
  const maxId = what === 'tribe' ? MAX_TRIBE_ID : MAX_ID;
  if (!Array.isArray(raw)) {
    if (raw !== undefined) r.note(`The ${what} list was unreadable and has been reset.`);
    return [];
  }
  const seen = new Set<number>();
  const out: Obj[] = [];
  let bad = 0;
  for (const e of raw) {
    if (!isObj(e) || !isInt(e.id) || e.id < 1 || e.id > maxId || seen.has(e.id)) bad++;
    else {
      seen.add(e.id);
      out.push(e);
    }
  }
  if (bad) r.note(`Removed ${bad} invalid or duplicate ${what} record${bad === 1 ? '' : 's'}.`);
  if (out.length > cap) {
    r.note(`Too many ${what} records (${out.length}); kept ${cap}.`);
    out.splice(0, out.length - cap);
  }
  return out;
}

function sanitizeTribe(t: Obj, refs: Refs, r: Repairs): void {
  checkExtras(r, 'tribe', t, KNOWN.tribe);
  t.name = str(r, 'tribe.name', t.name, `Tribe ${t.id as number}`, 60);
  t.hue = num(r, 'tribe.hue', t.hue, 0, 0, 360);
  t.foundedTick = num(r, 'tribe.foundedTick', t.foundedTick, 0);
  t.founderId = agentRef(r, 'tribe.founderId', refs, t.founderId);
  t.homeX = coordInside(r, 'tribe.home', t.homeX, refs.W);
  t.homeY = coordInside(r, 'tribe.home', t.homeY, refs.H);
  t.stockpile = num(r, 'tribe.stockpile', t.stockpile, 0, 0, 1e9);
  for (const k of ['members', 'peakMembers', 'totalJoined', 'territory']) t[k] = num(r, `tribe.${k}`, t[k], 0, 0, BIG);
  t.extinctTick = num(r, 'tribe.extinctTick', t.extinctTick, -1, -1, BIG);
  const rel = isObj(t.relations) ? t.relations : (r.fix('tribe.relations'), {} as Obj);
  for (const k of Object.keys(rel)) {
    const id = Number(k);
    if (!allocatedTribe(refs, id) || id === t.id || String(id) !== k) {
      delete rel[k];
      r.fix('tribe.relations');
    } else rel[k] = num(r, 'tribe.relations', rel[k], 0, -1, 1);
  }
  t.relations = rel;
  t.roles = roleRecord(r, 'tribe.roles', t.roles);
  t.meanGenes = Array.isArray(t.meanGenes) && t.meanGenes.length === 0 ? [] : fixedNumArray(r, 'tribe.meanGenes', t.meanGenes, GENE_COUNT, 0.5, 0, 1);
  t.parentTribeId = tribeRef(r, 'tribe.parentTribeId', refs, t.parentTribeId ?? NONE);
  if (t.books !== undefined) {
    t.books = readBooks(t.books, refs.tick, refs.nextTribeId, () => r.fix('tribe.books'));
    if (t.books === undefined) delete t.books;
  }
}

/** Cap lineage like Simulation.pruneLineage: drop the oldest *dead* records first. What was dropped goes to `gone`. */
function capLineage(lineage: Obj[], gone: Obj[], r: Repairs): Obj[] {
  if (lineage.length <= LIMITS.lineage) return lineage;
  let excess = lineage.length - LIMITS.lineage;
  r.note(`Lineage registry trimmed to ${LIMITS.lineage} records.`);
  const keep: Obj[] = [];
  for (const rec of lineage) {
    if (excess > 0 && rec.deathTick !== -1) {
      excess--;
      gone.push(rec);
    } else keep.push(rec);
  }
  return excess > 0 ? keep.slice(excess) : keep;
}

/** A personal life log (of a living creature, or in the kept story of a dead one). */
function lifeLog(r: Repairs, field: string, refs: Refs, v: unknown): Obj[] {
  return list(r, field, v, AGENT_CAPS.history, true, (e) => {
    if (!isObj(e) || typeof e.text !== 'string') return null;
    e.tick = num(r, field, e.tick, 0);
    if (e.who !== undefined && !(isInt(e.who) && e.who >= 1 && e.who < refs.nextAgentId)) {
      r.fix(field);
      delete e.who;
    }
    if (e.text.length > 300) e.text = e.text.slice(0, 300);
    return e;
  });
}

/** The kept story of a dead creature (lifelog.keepStory); undefined when there is none or it is unusable. */
function keptStory(v: unknown, dead: boolean, refs: Refs, r: Repairs): Obj | undefined {
  if (v === undefined) return undefined;
  if (!isObj(v) || !dead) {
    r.fix('lineage.story');
    return undefined;
  }
  const f = 'lineage.story';
  const ids = (x: unknown) => list(r, f, x ?? [], 3, false, (id) => (isInt(id) && id >= 1 && id < refs.nextAgentId ? id : null));
  const stats = isObj(v.stats) ? v.stats : (r.fix(f), {} as Obj);
  const skills = isObj(v.skills) ? v.skills : (r.fix(f), {} as Obj);
  return {
    role: typeof v.role === 'string' && ROLE_SET.has(v.role) ? v.role : (r.fix(f), 'none'),
    genes: fixedNumArray(r, f, v.genes, GENE_COUNT, 0.5, 0, 1),
    history: lifeLog(r, f, refs, v.history ?? []),
    stats: Object.fromEntries(['foodEaten', 'distance', 'kills', 'shared', 'received', 'fights'].map((k) => [k, num(r, f, stats[k] ?? 0, 0, 0, BIG)])),
    skills: Object.fromEntries(['forage', 'combat', 'social'].map((k) => [k, num(r, f, skills[k] ?? 0, 0, 0, 1)])),
    friends: ids(v.friends),
    enemies: ids(v.enemies),
    x: num(r, f, v.x, 0, 0, refs.W),
    y: num(r, f, v.y, 0, 0, refs.H),
  };
}

function sanitizeLineage(l: Obj, refs: Refs, r: Repairs): void {
  checkExtras(r, 'lineage', l, KNOWN.lineage);
  l.name = str(r, 'lineage.name', l.name, 'Nameless', 40);
  l.parents = parentPair(r, 'lineage.parents', refs, l.parents);
  l.generation = int(r, 'lineage.generation', l.generation, 0, 0, 1e9);
  l.birthTick = num(r, 'lineage.birthTick', l.birthTick, 0);
  l.deathTick = num(r, 'lineage.deathTick', l.deathTick, -1, -1, BIG);
  if (l.deathCause !== null && !(typeof l.deathCause === 'string' && CAUSE_SET.has(l.deathCause))) {
    r.fix('lineage.deathCause');
    l.deathCause = null;
  }
  l.hue = num(r, 'lineage.hue', l.hue, 0, 0, 360);
  l.tribeId = tribeRef(r, 'lineage.tribeId', refs, l.tribeId ?? NONE);
  l.offspring = num(r, 'lineage.offspring', l.offspring, 0, 0, BIG);
  l.story = keptStory(l.story, l.deathTick !== -1, refs, r);
}

// ---------------------------------------------------------------- interventions

/** Same plain data (key order ignored)? `canon` is a canonical intervention: shallow objects, no NaN. */
function sameData(canon: unknown, v: unknown, depth = 0): boolean {
  if (canon === v) return true;
  if (depth > 2 || !isObj(canon) || !isObj(v)) return false;
  const keys = Object.keys(canon);
  if (keys.length !== Object.keys(v).length) return false;
  for (const k of keys) if (!has(v, k) || !sameData(canon[k], v[k], depth + 1)) return false;
  return true;
}

/**
 * Validate one intervention (scheduled events, intervention log) by reducing it to the canonical form
 * the simulation itself records and applies (interventions.normalizeIntervention), so a canonical entry —
 * everything a running simulation logs — passes unchanged and replays exactly. Entries that could have no
 * effect are dropped (null); anything else that had to be changed counts as a repair.
 */
function sanitizeIntervention(v: unknown, refs: Refs, r: Repairs): Intervention | null {
  const n = normalizeIntervention(v, { worldW: refs.W, worldH: refs.H });
  if (n && !sameData(n, v)) r.fix(`intervention.${n.kind}`);
  return n;
}

// ---------------------------------------------------------------- stats

const SAMPLE_NUM_KEYS = [
  'tick', 'population', 'births', 'deaths', 'avgHealth', 'avgEnergy', 'avgHunger', 'avgAge', 'totalFood',
  'avgFertility', 'infected', 'tribeCount', 'meanGeneration', 'maxGeneration', 'fights', 'shares',
] as const;
/** Averages over the living creatures: missing (NaN) in a sample with nobody alive; older saves stored 0. */
const SAMPLE_AVERAGES = new Set<string>(['avgHealth', 'avgEnergy', 'avgHunger', 'avgAge', 'meanGeneration']);
/** Counts that older saves do not have (absent stays absent). */
const SAMPLE_NEW_COUNTS = ['added', 'infections', 'recoveries', 'immune'] as const;

/** One sample of the charts. None of its values is ever below 0. */
function sanitizeSample(e: unknown, r: Repairs): Obj | null {
  if (!isObj(e)) return null;
  const missing = (v: unknown) => e.population === 0 && (v === 0 || v === undefined || Number.isNaN(v));
  for (const k of SAMPLE_NUM_KEYS) e[k] = SAMPLE_AVERAGES.has(k) && missing(e[k]) ? NaN : num(r, 'stats.samples', e[k] ?? 0, 0, 0, 1e15);
  for (const k of SAMPLE_NEW_COUNTS) if (e[k] !== undefined) e[k] = num(r, 'stats.samples', e[k], 0, 0, BIG);
  e.deathsByCause = causeRecord(r, 'stats.samples', e.deathsByCause);
  const perGene = (v: unknown) =>
    Array.isArray(v) && v.length === GENE_COUNT && v.every(missing) ? new Array<number>(GENE_COUNT).fill(NaN) : fixedNumArray(r, 'stats.samples', v, GENE_COUNT, 0, 0, 1e15);
  e.geneMeans = perGene(e.geneMeans);
  e.geneStd = perGene(e.geneStd);
  e.geneHist = fixedNumArray(r, 'stats.samples', e.geneHist, GENE_COUNT * HIST_BINS, 0, 0, 1e15);
  e.tribePops = list(r, 'stats.samples', e.tribePops ?? [], 10_000, false, (p) =>
    Array.isArray(p) && p.length === 2 && isInt(p[0]) && isFiniteNum(p[1]) && p[1] >= 0 ? p : null,
  );
  if (e.byTribe !== undefined)
    e.byTribe = list(r, 'stats.samples', e.byTribe, 10_000, false, (g) =>
      Array.isArray(g) && g.length === 3 && isInt(g[0]) && isFiniteNum(g[1]) && g[1] >= 0 && Array.isArray(g[2]) && g[2].length === GENE_COUNT && g[2].every(isFiniteNum) ? g : null,
    );
  e.roles = roleRecord(r, 'stats.samples', e.roles ?? {});
  e.actions = actionRecord(r, 'stats.samples', e.actions ?? {});
  return e;
}

/** Samples are taken one after another, none in the future: a chart's time axis must be able to rely on that. */
function samplesInOrder(v: unknown, tick: number, r: Repairs): unknown {
  if (!Array.isArray(v)) return v;
  let last = -1;
  return v.filter((e) => {
    if (!isObj(e) || !isFiniteNum(e.tick) || e.tick <= last || e.tick > tick) {
      r.fix('stats.samples');
      return false;
    }
    last = e.tick;
    checkExtras(r, 'stats.samples', e, KNOWN.sample);
    return true;
  });
}

/**
 * The event log's own bookkeeping (chronicle.ts), whole or not at all: one wrong number makes the rest worthless,
 * and `doubled` far below 0 would keep its search for the next doubling busy for ever. Without it the chronicle
 * starts anew at the next sample.
 */
function sanitizeChronicle(c: unknown, tick: number, r: Repairs): ChronicleState | undefined {
  if (c === undefined) return undefined;
  const within = (v: unknown, lo: number, hi: number): v is number => isFiniteNum(v) && v >= lo && v <= hi;
  const ok =
    isObj(c) &&
    isInt(c.doubled) && within(c.doubled, 0, 60) &&
    isInt(c.firsts) && within(c.firsts, 0, 2 ** 31 - 1) &&
    isInt(c.day) && within(c.day, 0, BIG) &&
    ['startPop', 'dayStartPop', 'dayBirths', 'dayDeaths', 'halfRef'].every((k) => within(c[k], 0, BIG)) &&
    within(c.lastHalfTick, -BIG, tick) &&
    isObj(c.dayCauses);
  if (!ok) {
    r.fix('stats.chronicle');
    return undefined;
  }
  const causes = c.dayCauses as Obj;
  for (const k of Object.keys(causes)) {
    if (CAUSE_SET.has(k) && within(causes[k], 0, BIG)) continue;
    delete causes[k];
    r.fix('stats.chronicle');
  }
  // sizes and genes told so far: chronicle.ts works them out again when they are missing
  const told: [string, boolean][] = [
    ['sizeSaid', within(c.sizeSaid, 0, BIG)],
    ['geneSince', within(c.geneSince, 0, tick)],
    ['geneSteps', Array.isArray(c.geneSteps) && c.geneSteps.length === GENE_COUNT && c.geneSteps.every((v) => isInt(v) && within(v, -1000, 1000))],
  ];
  for (const [k, sound] of told) if (c[k] !== undefined && !sound) (r.fix('stats.chronicle'), delete c[k]);
  checkExtras(r, 'stats.chronicle', c, KNOWN.chronicle);
  return c as unknown as ChronicleState;
}

function sanitizeStats(raw: unknown, tick: number, r: Repairs): StatsState {
  const def = createStatsState();
  if (!isObj(raw)) {
    r.note('The statistics history was missing, so the charts start again from now.');
    return def;
  }
  // fill any missing top-level field (including module extensions) from the defaults
  for (const [k, v] of Object.entries(def)) if (!has(raw, k)) raw[k] = v;
  raw.samples = samplesInOrder(raw.samples, tick, r);
  raw.sampleInterval = int(r, 'stats.sampleInterval', raw.sampleInterval, def.sampleInterval, 1, 1_000_000);
  raw.samples = list(r, 'stats.samples', raw.samples, LIMITS.statSamples, true, (e) => sanitizeSample(e, r));
  deriveAdded(raw.samples as StatsState['samples'], raw.sampleInterval as number);
  const c = isObj(raw.counters) ? raw.counters : (r.fix('stats.counters'), { ...def.counters } as unknown as Obj);
  for (const k of ['births', 'deaths', 'added', 'infections', 'recoveries', 'fights', 'shares']) c[k] = num(r, 'stats.counters', c[k] ?? 0, 0, 0, BIG);
  c.deathsByCause = causeRecord(r, 'stats.counters', c.deathsByCause);
  raw.counters = c;
  const t = isObj(raw.totals) ? raw.totals : (r.fix('stats.totals'), { ...def.totals } as unknown as Obj);
  for (const k of ['births', 'deaths', 'peakPopulation', 'peakTick']) t[k] = num(r, 'stats.totals', t[k] ?? 0, 0, 0, BIG);
  raw.totals = t;
  const chronicle = sanitizeChronicle(raw.chronicle, tick, r);
  if (chronicle) raw.chronicle = chronicle;
  else delete raw.chronicle;
  checkExtras(r, 'stats.counters', c, KNOWN.counters);
  checkExtras(r, 'stats.totals', t, KNOWN.totals);
  checkExtras(r, 'stats', raw, KNOWN.stats);
  return raw as unknown as StatsState;
}

// ---------------------------------------------------------------- root

/** Fields of the state that are checked in sanitizeState; others are carried over (keepUnchecked). */
const STATE_KEYS = new Set([
  'openStroke', 'startVersion',
  'version', 'scenarioId', 'config', 'tick', 'rngState', 'disasterRngState', 'nextAgentId', 'nextTribeId', 'nextEventId', 'nextDisasterId',
  'world', 'env', 'agents', 'tribes', 'lineage', 'events', 'disasters', 'scheduled', 'interventionLog', 'stats',
  'interventionLogDropped', 'pendingReplay', 'pendingQueue', 'diplomacy', 'epidemic', 'told', 'startConfig', 'favorites', 'remembered', 'myTribe', 'goal',
]);

/** Optional fields that have no check yet, on the state and on the records it rebuilds. */
function keepUnchecked(raw: Obj, state: SimState, r: Repairs): void {
  copyExtras(r, 'state', raw, state as unknown as Obj, STATE_KEYS);
  if (state.diplomacy && isObj(raw.diplomacy)) copyExtras(r, 'diplomacy', raw.diplomacy, state.diplomacy as unknown as Obj, KNOWN.diplomacy);
  if (state.epidemic && isObj(raw.epidemic)) copyExtras(r, 'epidemic', raw.epidemic, state.epidemic as unknown as Obj, KNOWN.epidemic);
  if (state.told && isObj(raw.told)) copyExtras(r, 'told', raw.told, state.told as unknown as Obj, KNOWN.told);
}

/** Next free id: the saved counter when it is sane, but always above every id in use. */
function nextId(r: Repairs, field: string, v: unknown, maxUsed: number, maxId = MAX_ID): number {
  const min = maxUsed + 1;
  if (isInt(v) && v >= min && v <= maxId + 1) return v;
  r.fix(field);
  return Math.max(min, 1);
}

/** Entries of the intervention log, or of the replay still to come. */
function sanitizeRecords(raw: unknown, field: string, cap: number, refs: Refs, r: Repairs): InterventionRecord[] {
  return list(r, field, raw, cap, true, (e) => {
    if (!isObj(e) || !isFiniteNum(e.tick) || e.tick < 0) return null;
    const intervention = sanitizeIntervention(e.intervention, refs, r);
    if (!intervention) return null;
    const out: Obj = { tick: Math.floor(e.tick), intervention };
    copyExtras(r, field, e, out, KNOWN.record);
    return out as unknown as InterventionRecord;
  });
}

/** The brush stroke logged last (interventions.logBrush): whole or not at all, since a stroke without it only opens a new entry. */
function sanitizeOpenStroke(o: unknown, tileCount: number, r: Repairs): SimState['openStroke'] {
  const ids = isObj(o) && o.kind === 'paintTerrain' ? MAX_ID + 1 : tileCount; // creatures that were moved, not tiles
  if (
    isObj(o) &&
    isInt(o.stroke) && o.stroke >= 1 && o.stroke < 2 ** 31 &&
    typeof o.kind === 'string' && o.kind.length <= 40 &&
    isInt(o.event) && o.event >= 0 &&
    Array.isArray(o.sums) && o.sums.length <= 16 && o.sums.every((v) => isFiniteNum(v) && Math.abs(v) <= BIG) &&
    Array.isArray(o.tiles) && o.tiles.every((i) => isInt(i) && i >= 0 && i < ids) && new Set(o.tiles).size === o.tiles.length
  ) {
    checkExtras(r, 'openStroke', o, KNOWN.stroke);
    return o as unknown as SimState['openStroke'];
  }
  r.fix('openStroke');
  return undefined;
}

function sanitizeState(raw: Obj, r: Repairs): SimState {
  // --- tick
  const tickRaw = raw.tick;
  if (!isFiniteNum(tickRaw) || tickRaw < 0 || tickRaw > MAX_TICK) throw new Error('Cannot load: the save is corrupted (missing or invalid simulation tick).');
  const tick = Math.floor(tickRaw);
  if (tick !== tickRaw) r.fix('tick');

  // --- world, config, environment
  const world = sanitizeWorld(raw.world, r);
  const config = sanitizeConfig(raw.config, r);
  if (config.worldWidth !== world.width || config.worldHeight !== world.height || config.tileSize !== world.tileSize) {
    if (isObj(raw.config)) r.note('The size in the settings did not match the map and was corrected.');
    config.worldWidth = world.width;
    config.worldHeight = world.height;
    config.tileSize = world.tileSize;
  }
  const env = sanitizeEnv(raw.env, config, r);

  // --- RNG
  let rngState: number[];
  const rs = raw.rngState;
  if (Array.isArray(rs) && rs.length === 4 && rs.every((v) => isInt(v) && v >= -(2 ** 31) && v < 2 ** 32)) {
    rngState = rs.map((v: number) => v >>> 0);
  } else {
    rngState = new Rng((config.seed ^ tick) >>> 0, 7).getState();
    r.note('The state of chance was damaged and starts anew, so this world will not go on exactly as it would have.');
  }
  // random-disaster stream (Simulation.disasterRng). Saves from before it existed have none: derive one
  // from the seed and tick, so loading such a save is still deterministic.
  let disasterRngState: number[];
  const ds = raw.disasterRngState;
  if (Array.isArray(ds) && ds.length === 4 && ds.every((v) => isInt(v) && v >= -(2 ** 31) && v < 2 ** 32)) {
    disasterRngState = ds.map((v: number) => v >>> 0);
  } else {
    disasterRngState = new Rng((config.seed ^ tick) >>> 0, DISASTER_RNG_SALT).getState();
    if (ds !== undefined) r.note('The state of the random disasters was damaged and starts anew, so other disasters may come than would have.');
  }

  // --- pass 1: identities, then id counters (references are validated against them)
  const agents = collectAgents(raw.agents, r, config.maxAgents);
  const setAside = raw.remembered === undefined ? [] : collectById(raw.remembered, 'remembered', LIMITS.lineage, r);
  const lineage = capLineage(collectById(raw.lineage, 'lineage', Number.MAX_SAFE_INTEGER, r), setAside, r);
  const tribes = collectById(raw.tribes, 'tribe', MAX_TRIBES_HARD, r);
  let maxAgentId = 0;
  for (const a of agents) maxAgentId = Math.max(maxAgentId, a.id as number);
  for (const l of lineage) maxAgentId = Math.max(maxAgentId, l.id as number);
  let maxTribeId = 0;
  for (const t of tribes) maxTribeId = Math.max(maxTribeId, t.id as number);
  const refs: Refs = {
    tick,
    W: world.width * world.tileSize,
    H: world.height * world.tileSize,
    world,
    nextAgentId: nextId(r, 'nextAgentId', raw.nextAgentId, maxAgentId),
    nextTribeId: nextId(r, 'nextTribeId', raw.nextTribeId, maxTribeId, MAX_TRIBE_ID),
    tribeIds: new Set(tribes.map((t) => t.id as number)),
  };

  // --- pass 2: fields & references
  for (const a of agents) sanitizeAgent(a, refs, r);
  // rebuild every agent with the canonical field order (the live createAgent shape; JSON drops undefined
  // fields), so a loaded simulation keeps one hidden class per agent and runs as fast as a fresh one
  for (let k = 0; k < agents.length; k++) agents[k] = canonicalAgent(agents[k], r);
  for (const t of tribes) sanitizeTribe(t, refs, r);
  for (const l of lineage) sanitizeLineage(l, refs, r);
  let badTerr = 0;
  const terr = world.territory;
  for (let i = 0; i < terr.length; i++) {
    const t = terr[i];
    if (t !== NONE && !(t >= 1 && t < refs.nextTribeId)) {
      terr[i] = NONE;
      badTerr++;
    }
  }
  if (badTerr) r.fix('world.territory', badTerr);

  // --- logs & schedules
  let maxEventId = 0;
  let lastEventId = -1;
  const events = list(r, 'events', raw.events, LIMITS.events, true, (e) => {
    if (!isObj(e) || !isInt(e.id) || e.id < 0 || typeof e.message !== 'string') return null;
    // ids are handed out in increasing order: duplicates / out-of-order entries are corrupt (and would
    // confuse "new event" detection in the event log)
    if (e.id <= lastEventId) return null;
    lastEventId = e.id;
    maxEventId = Math.max(maxEventId, e.id);
    e.tick = num(r, 'events', e.tick, 0, 0, MAX_TICK);
    if (typeof e.category !== 'string' || !CATEGORY_SET.has(e.category)) (r.fix('events'), (e.category = 'environment'));
    if (typeof e.severity !== 'string' || !SEVERITY_SET.has(e.severity)) (r.fix('events'), (e.severity = 'info'));
    if (e.message.length > MAX_EVENT_TEXT) (r.fix('events'), (e.message = e.message.slice(0, MAX_EVENT_TEXT)));
    for (const k of ['x', 'y']) if (e[k] !== undefined && !isFiniteNum(e[k])) (r.fix('events'), delete e[k]);
    for (const k of ['agentId', 'tribeId']) if (e[k] !== undefined && !isInt(e[k])) (r.fix('events'), delete e[k]);
    for (const k of ['agents', 'tribes']) {
      const ids = e[k];
      if (ids !== undefined && !(Array.isArray(ids) && ids.length <= MAX_EVENT_NAMES && ids.every(isInt))) (r.fix('events'), delete e[k]);
    }
    checkExtras(r, 'events', e, KNOWN.event);
    return e;
  });
  const openStroke = raw.openStroke === undefined ? undefined : sanitizeOpenStroke(raw.openStroke, world.width * world.height, r);
  // Numbers so high that the next one could not be told from them would hide every later entry. An event's number
  // means nothing but its order, so count from 1 again.
  if (maxEventId > MAX_ID) {
    r.fix('events (numbers)');
    if (openStroke) openStroke.event = events.findIndex((e) => e.id === openStroke.event) + 1;
    events.forEach((e, i) => (e.id = i + 1));
    maxEventId = events.length;
  }
  let maxDisasterId = 0;
  const disasters = list(r, 'disasters', raw.disasters, MAX_DISASTERS, true, (d) => {
    if (!isObj(d) || !isInt(d.id) || d.id < 1 || typeof d.kind !== 'string' || !DISASTER_SET.has(d.kind) || !isFiniteNum(d.x) || !isFiniteNum(d.y)) return null;
    maxDisasterId = Math.max(maxDisasterId, d.id);
    checkExtras(r, 'disasters', d, KNOWN.disaster);
    for (const k of ['killed', 'injured', 'infected', 'deaths']) if (d[k] !== undefined) d[k] = int(r, `disasters.${k}`, d[k], 0, 0, BIG);
    d.radius = num(r, 'disasters', d.radius, 0, 0, MAX_COORD);
    d.startTick = num(r, 'disasters', d.startTick, tick, -BIG, tick); // a disaster never starts in the future
    d.duration = num(r, 'disasters', d.duration, 0, 0, BIG);
    d.intensity = num(r, 'disasters', d.intensity, 0.5, 0, 1);
    d.active = bool(r, 'disasters', d.active, true);
    // optional, for the end entry in the log: who started it, who was there, deaths counted with a stronger disaster
    const drop = (k: string): void => {
      r.fix(`disasters.${k}`);
      delete d[k];
    };
    if (d.origin !== undefined && d.origin !== 'user') drop('origin');
    if (d.there !== undefined && !(Array.isArray(d.there) && d.there.length <= 100_000 && d.there.every(isInt))) drop('there');
    if (d.before !== undefined && !(isInt(d.before) && d.before >= 0)) drop('before');
    if (d.shared !== undefined) {
      const sh = d.shared;
      if (isObj(sh) && isInt(sh.n) && sh.n > 0 && (sh.kind === null || (typeof sh.kind === 'string' && DISASTER_SET.has(sh.kind)))) d.shared = { n: sh.n, kind: sh.kind };
      else drop('shared');
    }
    return d;
  });
  if (maxDisasterId > MAX_ID) {
    r.fix('disasters (numbers)'); // as for events
    disasters.forEach((d, i) => (d.id = i + 1));
    maxDisasterId = disasters.length;
  }
  const scheduled = list(r, 'scheduled', raw.scheduled, MAX_SCHEDULED, false, (e) => {
    if (!isObj(e) || !isInt(e.tick) || e.tick < 0) return null;
    const iv = sanitizeIntervention(e.intervention, refs, r);
    if (!iv) return null;
    const out: Obj = { tick: e.tick, intervention: iv };
    if (typeof e.note === 'string') out.note = e.note.slice(0, 300);
    if (e.repeat !== undefined) {
      if (isInt(e.repeat) && e.repeat > 0) out.repeat = e.repeat;
      else r.fix('scheduled.repeat');
    }
    copyExtras(r, 'scheduled', e, out, KNOWN.record);
    return out;
  });
  const interventionLog = sanitizeRecords(raw.interventionLog, 'interventionLog', LIMITS.interventionLog, refs, r);

  const state: SimState = {
    version: SAVE_VERSION,
    scenarioId: str(r, 'scenarioId', raw.scenarioId, 'custom', 64),
    config,
    tick,
    rngState,
    disasterRngState,
    nextAgentId: refs.nextAgentId,
    nextTribeId: refs.nextTribeId,
    nextEventId: nextId(r, 'nextEventId', raw.nextEventId, maxEventId),
    nextDisasterId: nextId(r, 'nextDisasterId', raw.nextDisasterId, maxDisasterId),
    world,
    env,
    agents: agents as unknown as SimState['agents'],
    tribes: tribes as unknown as SimState['tribes'],
    lineage: lineage as unknown as SimState['lineage'],
    events: events as unknown as SimState['events'],
    disasters: disasters as unknown as SimState['disasters'],
    scheduled: scheduled as unknown as SimState['scheduled'],
    interventionLog,
    stats: sanitizeStats(raw.stats, tick, r),
  };
  if (openStroke) state.openStroke = openStroke;
  // optional: the version that started this run, when it was an older one than this
  if (raw.startVersion !== undefined) {
    if (isInt(raw.startVersion) && raw.startVersion >= 1 && raw.startVersion < SAVE_VERSION) state.startVersion = raw.startVersion;
    else r.fix('startVersion');
  }
  // optional: the settings this run was started with, checked like the settings in force
  if (isObj(raw.startConfig)) {
    const own = Object.keys(raw.startConfig).filter((k) => k in config);
    const checked = sanitizeConfig({ ...config, ...raw.startConfig }, r) as unknown as Obj;
    if (own.length) state.startConfig = Object.fromEntries(own.map((k) => [k, checked[k]]));
  } else if (raw.startConfig !== undefined) r.fix('startConfig');
  // optional: how many log entries were dropped at the cap (replays are inexact once it is non-zero)
  const dropped = raw.interventionLogDropped;
  if (dropped !== undefined) state.interventionLogDropped = int(r, 'interventionLogDropped', dropped, 0, 0, BIG);
  const trimmed = (Array.isArray(raw.interventionLog) ? raw.interventionLog.length : 0) - LIMITS.interventionLog;
  if (trimmed > 0) state.interventionLogDropped = (state.interventionLogDropped ?? 0) + trimmed;
  // optional: a "restart & replay" in progress and interventions enqueued but not yet applied
  if (raw.pendingReplay !== undefined) {
    const pr = sanitizeRecords(raw.pendingReplay, 'pendingReplay', MAX_PENDING, refs, r);
    pr.sort((p, q) => p.tick - q.tick);
    if (pr.length) state.pendingReplay = pr;
  }
  // optional: diplomacy log bookkeeping (pair keys); absent → social.ts rebuilds it from relations
  if (raw.diplomacy !== undefined) {
    if (isObj(raw.diplomacy)) {
      const keys = (field: string, v: unknown): number[] =>
        list(r, `diplomacy.${field}`, v, 20000, true, (k) => (isInt(k) && k >= 0 ? k : null)) as number[];
      state.diplomacy = { wars: keys('wars', raw.diplomacy.wars), alliances: keys('alliances', raw.diplomacy.alliances), feuds: keys('feuds', raw.diplomacy.feuds) };
      // old rivalries (absent = none): pair keys of two different, allocated tribe ids, each pair once
      if (raw.diplomacy.rivals !== undefined) {
        const seen = new Set<number>();
        state.diplomacy.rivals = list(r, 'diplomacy.rivals', raw.diplomacy.rivals, 20000, true, (k) => {
          if (!isInt(k) || k < 0 || seen.has(k)) return null;
          const lo = Math.floor(k / 1048576);
          const hi = k - lo * 1048576;
          if (!(lo >= 1 && lo < hi && hi < refs.nextTribeId)) return null;
          seen.add(k);
          return k;
        }) as number[];
      }
    } else r.fix('diplomacy');
  }
  // optional: epidemic log bookkeeping; absent → disease.ts starts fresh and adopts a running epidemic
  if (raw.epidemic !== undefined) {
    const e = raw.epidemic;
    if (isObj(e)) {
      const flag = (k: string): boolean => {
        if (typeof e[k] === 'boolean') return e[k] as boolean;
        r.fix(`epidemic.${k}`);
        return false;
      };
      state.epidemic = {
        fresh: flag('fresh'),
        active: flag('active'),
        pandemic: flag('pandemic'),
        deaths: int(r, 'epidemic.deaths', e.deaths, 0, 0, BIG),
        peak: int(r, 'epidemic.peak', e.peak, 0, 0, BIG),
        ...(e.cases === undefined ? {} : { cases: int(r, 'epidemic.cases', e.cases, 0, 0, BIG) }),
        ...(e.recovered === undefined ? {} : { recovered: int(r, 'epidemic.recovered', e.recovered, 0, 0, BIG) }),
        ...(e.told === undefined ? {} : { told: int(r, 'epidemic.told', e.told, 0, 0, BIG) }),
      };
      // a save made before `told` existed had already logged that the epidemic spreads
      if (e.spread !== undefined ? flag('spread') : e.told === undefined && state.epidemic.active) state.epidemic.spread = true;
      const o = e.outbreak;
      if (isObj(o) && isInt(o.n) && o.n > 0 && typeof o.user === 'boolean' && isFiniteNum(o.x) && isFiniteNum(o.y) && isFiniteNum(o.radius)) {
        state.epidemic.outbreak = { n: o.n, user: o.user, x: o.x, y: o.y, radius: o.radius };
      } else if (o !== undefined) r.fix('epidemic.outbreak');
    } else r.fix('epidemic');
  }
  // optional: what the event log has told so far; absent → beats.ts takes everything that is there already as told
  if (raw.told !== undefined) {
    const t = raw.told;
    if (isObj(t)) {
      const whole = (o: Obj, k: string, fallback = 0): number => int(r, `told.${k}`, o[k], fallback, 0, BIG);
      const high: NonNullable<SimState['told']>['high'] = {};
      for (const [k, v] of Object.entries(isObj(t.high) ? t.high : (r.fix('told.high'), {}))) {
        if (refs.tribeIds.has(Number(k)) && Array.isArray(v) && v.length === 3 && v.every((n) => isInt(n) && n >= 0) && v[2] <= tick) high[Number(k)] = [v[0], v[1], v[2]];
        else r.fix('told.high');
      }
      state.told = {
        kids: whole(t, 'kids'),
        kills: whole(t, 'kills'),
        blood: bool(r, 'told.blood', t.blood, true),
        ...(t.hunger === undefined ? {} : { hunger: bool(r, 'told.hunger', t.hunger, true) }),
        ...(t.ill === undefined ? {} : { ill: bool(r, 'told.ill', t.ill, true) }),
        age: whole(t, 'age'),
        line: whole(t, 'line'),
        ...(t.gen === undefined ? {} : { gen: whole(t, 'gen') }),
        met: list(r, 'told.met', t.met, MAX_TRIBES_HARD, true, (id) => (isInt(id) && id >= 1 && id < refs.nextTribeId ? id : null)) as unknown as number[],
        high,
        starved: num(r, 'told.starved', t.starved, 0, 0, BIG),
      };
      const f = t.famine;
      if (isObj(f)) state.told.famine = { from: int(r, 'told.famine', f.from, tick, 0, tick), starved: whole(f, 'starved'), tribes: whole(f, 'tribes') };
      else if (f !== undefined) r.fix('told.famine');
    } else r.fix('told');
  }
  // optional: the tribe the user called their own, living or gone, as long as the world has its record (the oldest
  // of the gone ones are dropped, so an id without a tribe is no damage)
  if (raw.myTribe !== undefined) {
    if (!isInt(raw.myTribe)) r.fix('myTribe');
    else if (refs.tribeIds.has(raw.myTribe)) state.myTribe = raw.myTribe;
  }
  // optional: the goal the user chose for this run, and how it ended
  if (raw.goal !== undefined) {
    const g = raw.goal;
    const e = isObj(g) ? g.end : undefined;
    if (isObj(g) && typeof g.id === 'string' && /^[a-z-]{1,24}$/.test(g.id) && isInt(g.first) && g.first >= 1 && g.first <= state.nextAgentId) {
      state.goal = { id: g.id, first: g.first };
      if (isInt(g.tribe) && refs.tribeIds.has(g.tribe)) state.goal.tribe = g.tribe;
      if (isObj(e) && typeof e.won === 'boolean' && isInt(e.tick) && e.tick >= 0 && e.tick <= tick && typeof e.why === 'string') state.goal.end = { won: e.won, tick: e.tick, why: e.why.slice(0, 400) };
      else if (e !== undefined) r.fix('goal.end');
    } else r.fix('goal');
  }
  if (raw.pendingQueue !== undefined) {
    const pq = list(r, 'pendingQueue', raw.pendingQueue, MAX_PENDING, true, (e) => sanitizeIntervention(e, refs, r)) as unknown as Intervention[];
    if (pq.length) state.pendingQueue = pq;
  }
  // optional: the user's favorites, each once and still on record, and the records set aside for them (lifelog.ts)
  if (raw.favorites !== undefined) {
    const known = new Set(lineage.map((l) => l.id));
    const aside: Obj[] = [];
    for (const l of setAside) {
      if (known.has(l.id) || (l.id as number) >= refs.nextAgentId || l.deathTick === -1) continue;
      sanitizeLineage(l, refs, r);
      known.add(l.id);
      aside.push(l);
    }
    const favorites = list(r, 'favorites', raw.favorites, LIMITS.favorites, false, (id) => (known.delete(id) ? (id as number) : null));
    if (favorites.length) {
      state.favorites = favorites;
      state.remembered = aside as unknown as LineageRecord[];
      rememberFamilies(state, []); // only theirs
    }
  }
  openMissingBooks(state); // saves made before tribes had books
  return state;
}
