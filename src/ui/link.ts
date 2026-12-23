// OWNER: story page and sharing. A run as a link: the experiment, the seed, the settings chosen at the start and
// everything the user did to the world, so that whoever opens it gets the same world from day 1 with the same
// changes at the same moments:
//
//   #run=<experiment>&seed=<number>&log=<packed>
//
// It may also ask that time waits for whoever opens it (&paused=1) and stops on a day (&stop=10); see LinkWishes.
//
// It all sits after the #, the part of an address that a browser never sends to a server. <packed> is JSON
// (packLog), deflated by the browser and written in base64url; its first character says how it was packed.
// Reading a link is reading a stranger's input: size limits before anything is unfolded, then every setting and
// every change goes through the same check as in a save file (normalizeIntervention). A link is taken whole or not
// at all, because a run with one change missing is another run. No DOM in here, so it is tested in Node.
import { DEFAULT_CONFIG } from '../sim/config';
import { LIMITS, SAVE_VERSION } from '../sim/constants';
import { normalizeIntervention, type InterventionBounds } from '../sim/interventions';
import { bytesToBase64, base64ToBytes } from '../sim/persistence';
import { findScenario } from '../sim/presets';
import type { Simulation } from '../sim/simulation';
import { DISASTER_KINDS, type Intervention, type InterventionRecord, type ScenarioDef, type SimConfig } from '../sim/types';

/** The public address of the app, for links made on a page that was opened from a file. */
export const PUBLIC_URL = 'https://rahv-fb.github.io/AL/';
/** Longest link that is made: longer ones are cut by chat programs and mail. */
export const MAX_LINK = 8000;
/** Longest packed part that is read, and the most text it may unfold into. */
const MAX_PACKED = 64_000;
const MAX_TEXT = 2_000_000;
const MAX_TICK = 1e9;

// ------------------------------------------------------------------ the log in short form

type BrushKind = 'remove' | 'addFood' | 'removeFood' | 'fertilize' | 'paintTerrain';
const BRUSH_CODES: Record<BrushKind, string> = { remove: 'r', addFood: 'f', removeFood: 'e', fertilize: 's', paintTerrain: 't' };
const BRUSH_KINDS = new Map(Object.entries(BRUSH_CODES).map(([k, c]) => [c, k as BrushKind]));
type BrushIv = Extract<Intervention, { kind: BrushKind }>;
const isBrush = (iv: Intervention): iv is BrushIv => iv.kind in BRUSH_CODES;

/** The number a brush carries besides its circle: how much food or fertility, or which terrain. */
const extraOf = (iv: BrushIv): number => (iv.kind === 'addFood' || iv.kind === 'fertilize' ? iv.amount : iv.kind === 'paintTerrain' ? iv.terrain : 0);

/**
 * Put the point of an action on a grid of a tenth of a world unit (a tile is 8 units) before it is applied and
 * recorded: nothing anyone could see, and a link to the run gets a third of the length. Always downward, so a
 * point on the map stays on the map.
 */
export function onGrid(iv: Intervention): Intervention {
  if (!('x' in iv)) return iv;
  const g = (v: number): number => (Number.isFinite(v) ? Math.floor(v * 10) / 10 : v);
  return { ...iv, x: g(iv.x), y: g(iv.y) };
}

/**
 * The log as nested arrays of small numbers. The stamps of one brush stroke share one entry
 *   [code, stroke, radius, amount or terrain, [ticks since the last change, x, y, …]]
 * with positions as steps from the stamp before, in tenths; a position that is not a whole number of tenths stays
 * as it is (it is never a whole number, so the two cannot be mixed up). Nothing is rounded or left out.
 */
export function packLog(log: readonly InterventionRecord[]): unknown[] {
  const out: unknown[] = [];
  const strokes = new Map<number, number>();
  let last = 0;
  let open: { key: string; stamps: number[]; x: number; y: number } | null = null;
  const step = (v: number, prev: number): [number, number] => {
    const t = Math.round(v * 10);
    return t / 10 === v ? [t - prev, t] : [v, t];
  };
  for (const { tick, intervention: iv } of log) {
    const dt = tick - last;
    last = tick;
    if (isBrush(iv)) {
      // strokes are numbered anew from 1: the numbers only group the entries of one drag
      let stroke = 0;
      if (iv.stroke !== undefined) {
        stroke = strokes.get(iv.stroke) ?? strokes.size + 1;
        strokes.set(iv.stroke, stroke);
      }
      const key = [iv.kind, stroke, iv.radius, extraOf(iv)].join();
      if (!open || open.key !== key) {
        open = { key, stamps: [], x: 0, y: 0 };
        out.push([BRUSH_CODES[iv.kind], stroke, iv.radius, extraOf(iv), open.stamps]);
      }
      const [dx, x] = step(iv.x, open.x);
      const [dy, y] = step(iv.y, open.y);
      open.stamps.push(dt, dx, dy);
      open.x = x;
      open.y = y;
      continue;
    }
    open = null;
    switch (iv.kind) {
      case 'disaster':
        out.push(['d', dt, DISASTER_KINDS.indexOf(iv.disaster), iv.x, iv.y, iv.radius, iv.intensity, iv.duration]);
        break;
      case 'killAgent':
        out.push(['k', dt, iv.id]);
        break;
      case 'boostAgent':
        out.push(['b', dt, iv.id]);
        break;
      case 'setConfig':
        out.push(['c', dt, iv.patch]);
        break;
      case 'spawn': {
        const { kind: _kind, ...spec } = iv;
        out.push(['n', dt, spec]);
        break;
      }
    }
  }
  return out;
}

/** A link that cannot be used. The message is a full sentence for the user. */
export class LinkError extends Error {}

const damaged = (): LinkError => new LinkError('The changes in this link are damaged or cut off.');

/** Undo packLog. Throws a LinkError for anything that is not exactly a list of possible changes. */
export function unpackLog(raw: unknown, bounds: InterventionBounds): InterventionRecord[] {
  if (!Array.isArray(raw)) throw damaged();
  const out: InterventionRecord[] = [];
  let tick = 0;
  const num = (v: unknown): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw damaged();
    return v;
  };
  const add = (dt: unknown, iv: unknown): void => {
    const d = num(dt);
    if (!Number.isInteger(d) || d < 0 || tick + d > MAX_TICK || out.length >= LIMITS.interventionLog) throw damaged();
    tick += d;
    const ok = normalizeIntervention(iv, bounds);
    if (!ok) throw damaged();
    out.push({ tick, intervention: ok });
  };
  for (const g of raw) {
    if (!Array.isArray(g) || typeof g[0] !== 'string') throw damaged();
    const code = g[0];
    const kind = BRUSH_KINDS.get(code);
    if (kind) {
      const [, stroke, radius, extra, stamps] = g as unknown[];
      if (!Array.isArray(stamps) || stamps.length % 3) throw damaged();
      let px = 0;
      let py = 0;
      const place = (v: number, prev: number): [number, number] => (Number.isInteger(v) ? [(prev + v) / 10, prev + v] : [v, Math.round(v * 10)]);
      for (let i = 0; i < stamps.length; i += 3) {
        const [x, nx] = place(num(stamps[i + 1]), px);
        const [y, ny] = place(num(stamps[i + 2]), py);
        px = nx;
        py = ny;
        const iv: Record<string, unknown> = { kind, x, y, radius: num(radius) };
        if (kind === 'addFood' || kind === 'fertilize') iv.amount = num(extra);
        if (kind === 'paintTerrain') iv.terrain = num(extra);
        if (num(stroke) > 0) iv.stroke = stroke;
        add(stamps[i], iv);
      }
    } else if (code === 'd') add(g[1], { kind: 'disaster', disaster: DISASTER_KINDS[num(g[2])], x: g[3], y: g[4], radius: g[5], intensity: g[6], duration: g[7] });
    else if (code === 'k') add(g[1], { kind: 'killAgent', id: g[2] });
    else if (code === 'b') add(g[1], { kind: 'boostAgent', id: g[2] });
    else if (code === 'c') add(g[1], { kind: 'setConfig', patch: g[2] });
    else if (code === 'n' && typeof g[2] === 'object' && g[2] !== null) add(g[1], { ...(g[2] as object), kind: 'spawn' });
    else throw new LinkError('This link was made by a newer version, and this one cannot repeat its changes.');
  }
  return out;
}

// ------------------------------------------------------------------ text to and from the address

const toUrl = (b: Uint8Array): string => bytesToBase64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromUrl = (t: string): Uint8Array => base64ToBytes(t.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (t.length % 4)) % 4));

/** Send bytes through a (de)compression stream, giving up once more than `max` bytes came out. */
async function pipe(bytes: Uint8Array, through: CompressionStream | DecompressionStream, max: number): Promise<Uint8Array> {
  const w = through.writable.getWriter();
  // a damaged stream fails on both ends: the reader below reports it, so the writer's copy is let go
  void w.write(bytes as BufferSource).catch(() => undefined);
  void w.close().catch(() => undefined);
  const reader = (through.readable as ReadableStream<Uint8Array>).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      void reader.cancel().catch(() => undefined);
      throw damaged();
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function pack(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  try {
    return `z${toUrl(await pipe(bytes, new CompressionStream('deflate-raw'), Infinity))}`;
  } catch {
    return `t${toUrl(bytes)}`; // a browser without this kind of compression: a longer link
  }
}

async function unpack(packed: string): Promise<unknown> {
  if (packed.length > MAX_PACKED) throw damaged();
  if (packed[0] === 'z' && typeof DecompressionStream === 'undefined') throw new LinkError('This browser is too old to read the changes in this link.');
  try {
    const bytes = fromUrl(packed.slice(1));
    if (packed[0] === 't') return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (packed[0] === 'z') return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await pipe(bytes, new DecompressionStream('deflate-raw'), MAX_TEXT)));
  } catch {
    throw damaged();
  }
  throw damaged();
}

// ------------------------------------------------------------------ a run and its link

export interface RunRecipe {
  /** Settings chosen for this run on the start screen (none: the experiment's own). */
  config: Partial<SimConfig>;
  /** The user's changes, in order of time. */
  replay: InterventionRecord[];
}

const boundsOf = (sc: ScenarioDef): InterventionBounds => {
  const c = { ...DEFAULT_CONFIG, ...sc.config };
  return { worldW: c.worldWidth * c.tileSize, worldH: c.worldHeight * c.tileSize };
};

/** Read the packed part of a link for an experiment. Throws a LinkError that says why it cannot be used. */
export async function readRecipe(packed: string, sc: ScenarioDef): Promise<RunRecipe> {
  const raw = await unpack(packed);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw damaged();
  const { v, c, l } = raw as { v?: unknown; c?: unknown; l?: unknown };
  if (typeof v === 'number' && v > 1) throw new LinkError('This link was made by a newer version, and this one cannot repeat its changes.');
  if (v !== 1) throw damaged();
  const bounds = boundsOf(sc);
  let config: Partial<SimConfig> = {};
  if (c !== undefined) {
    const ok = normalizeIntervention({ kind: 'setConfig', patch: c }, bounds);
    if (ok?.kind !== 'setConfig' || Object.keys(ok.patch).length !== Object.keys(c as object).length) throw damaged();
    config = ok.patch;
  }
  return { config, replay: l === undefined ? [] : unpackLog(l, bounds) };
}

/** Everything the user did in a run, including what a replay under way has yet to repeat. */
export function changesOf(sim: Simulation): InterventionRecord[] {
  return [...sim.state.interventionLog, ...(sim.state.pendingReplay ?? [])];
}

/**
 * The things that were done, each by its first entry: a brush stroke is one thing, and so is a slider that was
 * dragged (the same settings changed again within a tenth of a day, with nothing in between).
 */
export function changesMade(log: readonly InterventionRecord[]): InterventionRecord[] {
  const out: InterventionRecord[] = [];
  let last = '';
  let lastTick = -Infinity;
  for (const r of log) {
    const iv = r.intervention;
    const key = 'stroke' in iv && iv.stroke ? `${iv.kind}:${iv.stroke}` : iv.kind === 'setConfig' ? `config:${Object.keys(iv.patch).sort().join()}` : '';
    if (!key || key !== last || (iv.kind === 'setConfig' && r.tick - lastTick > DEFAULT_CONFIG.dayLength / 10)) out.push(r);
    last = key;
    lastTick = r.tick;
  }
  return out;
}

/** The same changes at the same ticks? Stroke numbers may differ: they only say which stamps belong together. */
function sameChanges(a: readonly InterventionRecord[], b: readonly InterventionRecord[]): boolean {
  const plain = (r: InterventionRecord): string => JSON.stringify([r.tick, Object.entries(r.intervention).filter(([k]) => k !== 'stroke').sort(([p], [q]) => (p < q ? -1 : 1))]);
  return a.length === b.length && a.every((r, i) => plain(r) === plain(b[i])) && changesMade(a).length === changesMade(b).length;
}

export interface RunLink {
  url: string;
  /** How many of the user's changes the link repeats. */
  changes: number;
  /** Why the link is only the plain one (experiment and seed), or null when it holds the whole run. */
  short: 'too-long' | 'incomplete' | null;
}

/**
 * A link promises the same world, and that holds only under the rules it was made with: their version (SAVE_VERSION)
 * stands in it. A link without the number is from the release before links had one.
 */
export const linkRules = (text: string | null): number => (text !== null && /^\d{1,6}$/.test(text) ? Number(text) : 1);
/** Do the rules of this version differ from those a link was made under? */
export const otherRules = (rules: number): boolean => rules !== SAVE_VERSION;
/** Said about such a link before its world goes on. */
export const OTHER_RULES = 'This link was made with another version of the app, and the rules have changed since, so this world will go another way.';

/** What a link asks for besides its world. A link without these parts, as all of them once were, asks for nothing. */
export interface LinkWishes {
  /** Time waits until whoever opens it starts it. */
  paused: boolean;
  /** Time stops at the start of this day (0: on none). */
  stopDay: number;
}
export const NO_WISHES: Readonly<LinkWishes> = { paused: false, stopDay: 0 };

/** The day in a box or an address (0: none, or not a day that is still to come when a world begins). */
export const stopDayOf = (text: string | null): number => (text !== null && /^\d{1,5}$/.test(text.trim()) && Number(text) >= 2 ? Number(text) : 0);

export function readWishes(hash: URLSearchParams): LinkWishes {
  return { paused: hash.get('paused') === '1', stopDay: stopDayOf(hash.get('stop')) };
}

/** Address of the same world from its first day, without the user's changes. `page`: the address of this page. */
export function plainLink(sim: Simulation, page: string = PUBLIC_URL, wishes: LinkWishes = NO_WISHES): string {
  const base = /^https?:/i.test(page) ? page.replace(/[?#].*$/, '') : PUBLIC_URL;
  return `${base}#run=${encodeURIComponent(sim.state.scenarioId)}&seed=${sim.config.seed}&rules=${sim.state.startVersion ?? SAVE_VERSION}${wishes.paused ? '&paused=1' : ''}${wishes.stopDay ? `&stop=${wishes.stopDay}` : ''}`;
}

/** The link to a run, or null when this version does not know its experiment (its first day cannot be rebuilt). */
export async function runLink(sim: Simulation, page: string = PUBLIC_URL, wishes: LinkWishes = NO_WISHES): Promise<RunLink | null> {
  const sc = findScenario(sim.state.scenarioId);
  if (!sc) return null;
  const plain = plainLink(sim, page, wishes);
  const log = changesOf(sim);
  const config = sim.state.startConfig ?? {};
  const own = Object.keys(config).length > 0;
  if (sim.state.interventionLogDropped) return { url: plain, changes: 0, short: 'incomplete' };
  if (!log.length && !own) return { url: plain, changes: 0, short: null };
  const packed = await pack(JSON.stringify({ v: 1, ...(own ? { c: config } : {}), ...(log.length ? { l: packLog(log) } : {}) }));
  const url = `${plain}&log=${packed}`;
  if (url.length > MAX_LINK) return { url: plain, changes: 0, short: 'too-long' };
  // read it back the way the other side will: a link is only handed out when it gives exactly this run
  const back = await readRecipe(packed, sc).catch(() => null);
  if (!back || !sameChanges(back.replay, log) || JSON.stringify(back.config) !== JSON.stringify(config)) return { url: plain, changes: 0, short: 'incomplete' };
  return { url, changes: changesMade(log).length, short: null };
}
