// OWNER: UI shell (time machine). Worlds kept in the browser's own storage (IndexedDB), so a reload or a closed
// tab loses nothing: the start screen offers to continue them. Each run has its own slot and the newest few are
// kept. This is a convenience on this device, not a backup: "Save this world" still makes a file.
import { simFromClone, type LoadOptions } from '../sim/persistence';
import type { Simulation } from '../sim/simulation';
import type { SimState } from '../sim/types';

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
}

/** Worlds kept at most (the current one included); the ones not opened for longest go first. */
export const KEPT_MAX = 8;

const DB_NAME = 'artificial-life';
const META = 'meta';
const WORLDS = 'worlds';

let dbPromise: Promise<IDBDatabase | null> | null = null;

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
        dbPromise = null;
      };
      resolve(d);
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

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
 */
export async function keepWorld(sim: Simulation, meta: Omit<KeptMeta, 'at'>): Promise<boolean> {
  const d = await db();
  if (!d) return false;
  try {
    const tx = d.transaction([META, WORLDS], 'readwrite');
    const ok = done(tx);
    sim.state.rngState = sim.rng.getState();
    sim.state.disasterRngState = sim.disasterRng.getState();
    tx.objectStore(WORLDS).put(sim.state, meta.id);
    tx.objectStore(META).put({ ...meta, at: Date.now() } satisfies KeptMeta);
    // drop the oldest beyond the limit, in the same transaction
    const metas = tx.objectStore(META).getAll() as IDBRequest<KeptMeta[]>;
    metas.onsuccess = () => {
      const old = metas.result.sort((a, b) => b.at - a.at).slice(KEPT_MAX);
      for (const m of old) {
        tx.objectStore(META).delete(m.id);
        tx.objectStore(WORLDS).delete(m.id);
      }
    };
    return await ok;
  } catch (err) {
    console.info('This world could not be kept on this device:', err);
    return false;
  }
}

const isMeta = (m: unknown): m is KeptMeta => {
  const k = m as KeptMeta;
  return !!k && typeof k.id === 'string' && Number.isFinite(k.at) && typeof k.name === 'string' && Number.isFinite(k.day) && Number.isFinite(k.creatures);
};

/** The kept worlds, newest first (empty when there are none or the browser has no storage). */
export async function keptWorlds(): Promise<KeptMeta[]> {
  const d = await db();
  if (!d) return [];
  try {
    const all = await result(d.transaction(META).objectStore(META).getAll() as IDBRequest<unknown[]>);
    return (all ?? []).filter(isMeta).sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

/**
 * Open a kept world. It goes through the same checks as a save file, since an older or newer version of the app
 * may have kept it (`options` tells what was repaired). Throws a readable error when it is gone or cannot be used.
 */
export async function openKept(id: string, options: LoadOptions = {}): Promise<Simulation> {
  const d = await db();
  const state = d ? ((await result(d.transaction(WORLDS).objectStore(WORLDS).get(id))) as SimState | undefined) : undefined;
  if (!state) throw new Error('This world is no longer on this device.');
  return simFromClone(state, options);
}

/** Remove a kept world from this device. Resolves to what puts it back exactly as it was (null: nothing was removed). */
export async function forgetKept(id: string): Promise<(() => Promise<void>) | null> {
  const d = await db();
  if (!d) return null;
  try {
    const tx = d.transaction([META, WORLDS], 'readwrite');
    const gone = done(tx);
    const meta = result(tx.objectStore(META).get(id));
    const world = result(tx.objectStore(WORLDS).get(id));
    tx.objectStore(META).delete(id);
    tx.objectStore(WORLDS).delete(id);
    const [m, w] = await Promise.all([meta, world]);
    if (!(await gone) || !m || !w) return null;
    return async () => {
      const back = (await db())?.transaction([META, WORLDS], 'readwrite');
      back?.objectStore(META).put(m);
      back?.objectStore(WORLDS).put(w, id);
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
