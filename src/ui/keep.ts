// OWNER: UI shell (time machine). Worlds kept in the browser's own storage (IndexedDB), so a reload or a closed
// tab loses nothing: the start screen offers to continue them. Each run has its own slot and the newest few are
// kept. This is a convenience on this device, not a backup: "Save this world" still makes a file.
import { loadSim, simFromClone, stateToText, type LoadOptions } from '../sim/persistence';
import type { Simulation } from '../sim/simulation';
import type { InterventionRecord, SimState } from '../sim/types';

/** What the start screen shows about a kept world (read without opening the world itself). */
export interface KeptMeta {
  /** The run's slot. */
  id: string;
  /** Date.now() when it was last kept. */
  at: number;
  scenarioId: string;
  /** The experiment's name when it was kept. */
  name: string;
  seed: number;
  tick: number;
  /** Day as the clock shows it (the first day is 1). */
  day: number;
  creatures: number;
  tribes: number;
  /** Camera position, to come back to the same view. */
  view?: { x: number; y: number; zoom: number };
  /** Of a world that came as a link: what the maker of that link did in it. */
  sent?: readonly InterventionRecord[];
  /**
   * A second world is kept beside the one on screen (the numbers above are of that one), because there was a way back
   * to it: the end of the same run, of which an earlier moment was on screen, or a run that was `left` for this one.
   */
  beside?: Beside;
}

export type WorldNumbers = Pick<KeptMeta, 'tick' | 'day' | 'creatures' | 'tribes'>;
export type Beside = WorldNumbers & { left: boolean };

/** Worlds kept at most (the current one included); the ones not opened for longest go first. */
export const KEPT_MAX = 8;

const DB_NAME = 'artificial-life';
const META = 'meta';
const WORLDS = 'worlds';
/** Where the world on screen is kept while there is a second one: that one then has the slot `id` itself, since it does not change any more. */
const momentOf = (id: string): string => `${id}@`;
/**
 * A page that is closing hands its world over as text, in pieces of so many characters. A value of more than 64 KB, as
 * every world is, Chrome only fetches from the page afterwards; when the page is gone by then, the copy is lost.
 */
const PIECE = 30_000;
/** All that a world in `key` may consist of: the world as the browser copies it, or its pieces. */
const partsOf = (key: string): (string | IDBKeyRange)[] => [key, IDBKeyRange.bound([key], [key, []])];

let dbPromise: Promise<IDBDatabase | null> | null = null;
/** The same once it is open: a page that is closing cannot wait for it. */
let opened: IDBDatabase | null = null;

/** The database, or null where the browser offers none (private windows, blocked storage). */
function db(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, 1);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(META)) d.createObjectStore(META, { keyPath: 'id' });
      if (!d.objectStoreNames.contains(WORLDS)) d.createObjectStore(WORLDS);
    };
    req.onsuccess = () => {
      const d = req.result;
      // another tab with a newer version of the app may need to change the database
      d.onversionchange = () => {
        d.close();
        dbPromise = opened = null;
      };
      d.onclose = () => (dbPromise = opened = null); // the browser closed it (its data were cleared)
      resolve((opened = d));
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

// Asked for as soon as the page opens: the answer takes a moment, and whoever leaves before it has come leaves nothing behind.
if (typeof indexedDB !== 'undefined') void db();

const done = (tx: IDBTransaction): Promise<boolean> =>
  new Promise((resolve) => {
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });

const result = <T>(req: IDBRequest<T>): Promise<T | undefined> =>
  new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(undefined);
  });

/** A new slot name for a run. */
export function newRunId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const lockName = (id: string): string => `artificial-life-run-${id}`;
/** Where this tab, and it alone, remembers the slot of its world over a reload. */
const OWN = 'al:own-run';
/** The slot of the world this tab runs, and how to let go of it. */
let current = '';
let letGo: (() => void) | null = null;

/** This tab now runs the world in slot `id`, and no longer the one before: see openElsewhere(). */
export function holdSlot(id: string): void {
  letGo?.();
  current = id;
  const over = new Promise<void>((resolve) => (letGo = resolve));
  try {
    navigator.locks?.request(lockName(id), () => over).catch(() => undefined);
  } catch {
    /* a browser without locks between tabs */
  }
}

/** Does another tab run the world in slot `id`? Then this one needs a slot of its own, or each would overwrite the other's. */
export async function openElsewhere(id: string): Promise<boolean> {
  try {
    const held = (await navigator.locks.query()).held ?? [];
    const me = held.find((l) => l.name === lockName(current))?.clientId;
    return held.some((l) => l.name === lockName(id) && l.clientId !== me);
  } catch {
    return false;
  }
}

/**
 * Keep `sim` in the slot `meta.id`, replacing what was there. The state is copied by the browser during this
 * call, so the simulation may run on at once. False when it could not be kept (no storage, or it is full).
 * `beside`: the world of `meta.beside`, where the slot does not hold it yet. Without `sim`, that second world is the one
 * that stays, and `meta` is about it. `closing`: this page is going away. That way takes three times as long.
 */
export async function keepWorld(sim: Simulation | null, meta: Omit<KeptMeta, 'at'>, beside?: SimState, closing = false): Promise<boolean> {
  try {
    sessionStorage.setItem(OWN, meta.id);
  } catch {
    /* no storage */
  }
  const d = opened ?? (await db());
  if (!d) return false;
  try {
    cleanUp?.abort();
  } catch {
    /* it is over */
  }
  cleanUp = null;
  try {
    const tx = d.transaction([META, WORLDS], 'readwrite');
    const ok = done(tx);
    const worlds = tx.objectStore(WORLDS);
    const clear = (key: string): void => partsOf(key).forEach((part) => worlds.delete(part));
    const put = (state: SimState, key: string, sent?: KeptMeta['sent']): void => {
      clear(key);
      if (!closing) return void worlds.put(state, key);
      const text = stateToText(state, '', false, sent);
      for (let i = 0; i < text.length; i += PIECE) worlds.put(text.slice(i, i + PIECE), [key, i]);
    };
    if (beside) put(beside, meta.id);
    if (sim) {
      sim.state.rngState = sim.rng.getState();
      sim.state.disasterRngState = sim.disasterRng.getState();
      put(sim.state, meta.beside ? momentOf(meta.id) : meta.id, meta.sent);
    }
    if (!meta.beside) clear(momentOf(meta.id));
    tx.objectStore(META).put({ ...meta, at: Date.now() } satisfies KeptMeta);
    // Finished here and now. The page may be closing or reloading: then it hears no more answers, and a transaction
    // that waits for one is thrown away, with the world in it.
    tx.commit?.();
    const kept = await ok;
    if (kept && !counted.has(meta.id)) dropOldest(d, meta.id);
    return kept;
  } catch (err) {
    console.info('This world could not be kept on this device:', err);
    return false;
  }
}

/** The slots this page has cleaned up after: only a new one can be one too many. */
const counted = new Set<string>();
/** A clean-up that is under way. It has to read first, and a copy does not wait for it: that of a closing page would be lost with it. */
let cleanUp: IDBTransaction | null = null;

/** The world in slot `id` is a new one: remove those beyond the limit, the ones not opened for longest first. */
function dropOldest(d: IDBDatabase, id: string): void {
  try {
    const tx = (cleanUp = d.transaction([META, WORLDS], 'readwrite'));
    tx.oncomplete = () => counted.add(id);
    const metas = tx.objectStore(META).getAll() as IDBRequest<KeptMeta[]>;
    metas.onsuccess = () => {
      for (const { id } of metas.result.sort((a, b) => b.at - a.at).slice(KEPT_MAX)) {
        tx.objectStore(META).delete(id);
        for (const part of [id, momentOf(id)].flatMap(partsOf)) tx.objectStore(WORLDS).delete(part);
      }
    };
  } catch {
    /* closed meanwhile: next time */
  }
}

const isMeta = (m: unknown): m is KeptMeta => {
  const k = m as KeptMeta;
  return !!k && typeof k.id === 'string' && Number.isFinite(k.at) && typeof k.name === 'string' && Number.isFinite(k.day) && Number.isFinite(k.creatures);
};

/** Is the world in slot `id` the one this tab kept last (before it was reloaded, say)? */
function ownRun(id: string): boolean {
  try {
    return sessionStorage.getItem(OWN) === id;
  } catch {
    return false;
  }
}

/**
 * The kept worlds, newest first (empty when there are none or the browser has no storage). Before them all the one that
 * was on screen in this tab: another tab may have kept its own since, and a reload is to bring back what was here.
 */
export async function keptWorlds(): Promise<KeptMeta[]> {
  const d = await db();
  if (!d) return [];
  try {
    const all = await result(d.transaction(META).objectStore(META).getAll() as IDBRequest<unknown[]>);
    return (all ?? []).filter(isMeta).sort((a, b) => Number(ownRun(b.id)) - Number(ownRun(a.id)) || b.at - a.at);
  } catch {
    return [];
  }
}

/**
 * Open a kept world as it was on screen, with the one that was kept `beside` it. It goes through the same checks as a
 * save file, since an older or newer version of the app may have kept it (`options` tells what was repaired). Throws a
 * readable error when it is gone or cannot be used.
 */
export async function openKept(id: string, options: LoadOptions = {}): Promise<{ sim: Simulation; beside?: Simulation }> {
  const d = await db();
  const worlds = d?.transaction(WORLDS).objectStore(WORLDS);
  const read = async (key: string): Promise<SimState | string | undefined> => {
    const [whole, pieces] = await Promise.all(partsOf(key).map((part) => worlds && result(worlds.getAll(part))));
    return pieces?.length ? pieces.join('') : whole?.[0];
  };
  const open = (kept: SimState | string, options?: LoadOptions): Simulation => (typeof kept === 'string' ? loadSim(kept, options) : simFromClone(kept, options));
  const [state, moment] = await Promise.all([read(id), read(momentOf(id))]);
  if (!state) throw new Error('This world is no longer on this device.');
  if (!moment) return { sim: open(state, options) };
  let beside: Simulation | undefined;
  try {
    beside = open(state);
    return { sim: open(moment, options), beside };
  } catch (err) {
    console.info('One of the two worlds kept in this slot cannot be read:', err);
    return { sim: beside ?? open(moment, options) };
  }
}

/** Remove a kept world from this device. Resolves to what puts it back exactly as it was (null: nothing was removed). */
export async function forgetKept(id: string): Promise<(() => Promise<void>) | null> {
  const d = await db();
  if (!d) return null;
  try {
    const tx = d.transaction([META, WORLDS], 'readwrite');
    const gone = done(tx);
    const worlds = tx.objectStore(WORLDS);
    const parts = [id, momentOf(id)].flatMap(partsOf);
    const meta = result(tx.objectStore(META).get(id));
    const held = parts.map((part) => Promise.all([result(worlds.getAllKeys(part)), result(worlds.getAll(part))]));
    tx.objectStore(META).delete(id);
    for (const part of parts) worlds.delete(part);
    tx.commit?.();
    const [m, all] = await Promise.all([meta, Promise.all(held)]);
    if (!(await gone) || !m || !all.some(([keys]) => keys?.length)) return null;
    return async () => {
      const back = (await db())?.transaction([META, WORLDS], 'readwrite');
      back?.objectStore(META).put(m);
      for (const [keys, values] of all) keys?.forEach((key, i) => back?.objectStore(WORLDS).put(values?.[i], key));
      if (back) await done(back);
    };
  } catch {
    return null;
  }
}

/** "just now", "5 minutes ago", "yesterday", "3 days ago". */
export function agoText(at: number, now = Date.now()): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return min === 1 ? 'a minute ago' : `${min} minutes ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return hours === 1 ? 'an hour ago' : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}
