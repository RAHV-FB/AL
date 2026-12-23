// OWNER: UI shell (time machine). Worlds kept in the browser's own storage (IndexedDB), so a reload or a closed
// tab loses nothing: the start screen offers to continue them. Each run has its own slot and the newest few are
// kept. This is a convenience on this device, not a backup: "Save this world" still makes a file.
import { simFromClone, type LoadOptions } from '../sim/persistence';
import type { Simulation } from '../sim/simulation';
import type { InterventionRecord, SimState } from '../sim/types';
import { inPieces, joined, type Piece } from './pieces';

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
      keepReady();
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

// Asked for as soon as the page opens: the answer takes a moment, and whoever leaves before it has come leaves nothing behind.
if (typeof indexedDB !== 'undefined') void db();

/** When the browser last looked how much room there is (performance.now()), and how long it remembers that (ms). */
let lookedAt = -Infinity;
const REMEMBERS_MS = 30_000;
const remembers = (): boolean => performance.now() - lookedAt <= REMEMBERS_MS;

/** A write has begun: if it is one for which the browser looks, that is over when the write is. */
function noteWrite(tx: IDBTransaction): void {
  if (remembers()) return;
  lookedAt = performance.now();
  tx.addEventListener('complete', () => (lookedAt = performance.now()));
}

/**
 * Before Chromium finishes a write it looks how much room there is, and when the page is gone before it knows, it throws
 * the write away: on a very busy computer that was the last copy of 9 worlds in 398. What it has seen counts for half a
 * minute, however much is written meanwhile. So a tiny write makes it look in advance (then: none in 398). To be called when the storage is
 * open, all the while a world runs, and when somebody comes back to one that stands still; mostly it does nothing.
 */
export function keepReady(): void {
  if (!opened || remembers()) return;
  try {
    const tx = opened.transaction(META, 'readwrite');
    noteWrite(tx);
    const metas = tx.objectStore(META);
    metas.put({ id: '?' });
    metas.delete('?');
    tx.commit?.(); // (else it ends only when the page has heard the answers, and the copy of a page that closes would wait for it)
  } catch {
    /* closed meanwhile */
  }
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

/** Under the key of a world stands in how many pieces it is kept (pieces.ts); they stand beside it. (Worlds kept before that are there whole.) */
const pieceKeys = (key: string): IDBKeyRange => IDBKeyRange.bound(`${key}#`, `${key}#\uffff`);

function putWorld(worlds: IDBObjectStore, key: string, state: SimState): void {
  removeWorld(worlds, key);
  const list = inPieces(state);
  list.forEach((p, i) => worlds.put(p, `${key}#${String(i).padStart(6, '0')}`));
  worlds.put({ pieces: list.length }, key);
}

function removeWorld(worlds: IDBObjectStore, key: string): void {
  worlds.delete(key);
  worlds.delete(pieceKeys(key));
}

/** (Asks for everything at once: a transaction ends when nothing more is asked of it.) */
async function getWorld(worlds: IDBObjectStore, key: string): Promise<SimState | undefined> {
  const [entry, list] = await Promise.all([result(worlds.get(key)), result(worlds.getAll(pieceKeys(key)))]);
  const n = (entry as { pieces?: number } | undefined)?.pieces;
  if (n === undefined) return entry as SimState | undefined;
  return list?.length === n ? (joined(list as Piece[]) as SimState) : undefined;
}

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

/** The slots whose worlds are open, in this tab and in others (none in a browser without locks between tabs). */
async function openSlots(): Promise<LockInfo[]> {
  try {
    return (await navigator.locks.query()).held ?? [];
  } catch {
    return [];
  }
}

/** Does another tab run the world in slot `id`? Then this one needs a slot of its own, or each would overwrite the other's. */
export async function openElsewhere(id: string): Promise<boolean> {
  const mine = lockName(current); // (as it is now: whoever asks may take the slot before the answer comes)
  const open = await openSlots();
  const me = open.find((l) => l.name === mine)?.clientId;
  return open.some((l) => l.name === lockName(id) && l.clientId !== me);
}

/**
 * Keep `sim` in the slot `meta.id`, replacing what was there. The state is copied by the browser during this
 * call, so the simulation may run on at once. False when it could not be kept (no storage, or it is full).
 * `beside`: the world of `meta.beside`, where the slot does not hold it yet. Without `sim`, that second world is the one
 * that stays, and `meta` is about it.
 */
export async function keepWorld(sim: Simulation | null, meta: Omit<KeptMeta, 'at'>, beside?: SimState): Promise<boolean> {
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
  let tx: IDBTransaction | undefined;
  try {
    tx = d.transaction([META, WORLDS], 'readwrite');
    noteWrite(tx);
    const ok = done(tx);
    const worlds = tx.objectStore(WORLDS);
    if (beside) putWorld(worlds, meta.id, beside);
    if (sim) {
      sim.state.rngState = sim.rng.getState();
      sim.state.disasterRngState = sim.disasterRng.getState();
      putWorld(worlds, meta.beside ? momentOf(meta.id) : meta.id, sim.state);
    }
    if (!meta.beside) removeWorld(worlds, momentOf(meta.id));
    tx.objectStore(META).put({ ...meta, at: Date.now() } satisfies KeptMeta);
    // Finished here and now, and in small pieces. The page may be closing or reloading: then it hears no more answers, a
    // transaction that waits for one is thrown away with the world in it, and so is what the browser has yet to fetch.
    tx.commit?.();
    const kept = await ok;
    if (kept && !counted.has(meta.id)) void dropOldest(d, meta.id);
    return kept;
  } catch (err) {
    console.info('This world could not be kept on this device:', err);
    try {
      tx?.abort(); // it has begun with taking the older copy away: that one stays
    } catch {
      /* it is over */
    }
    return false;
  }
}

/** The slots this page has cleaned up after: only a new one can be one too many. */
const counted = new Set<string>();
/** A clean-up that is under way. It has to read first, and a copy does not wait for it: that of a closing page would be lost with it. */
let cleanUp: IDBTransaction | null = null;

/** The world in slot `id` is a new one: remove those beyond the limit, the ones not opened for longest first. (Not one that is open in another tab: it may stand still there, and is not kept again.) */
async function dropOldest(d: IDBDatabase, id: string): Promise<void> {
  const open = new Set((await openSlots()).map((l) => l.name));
  try {
    const tx = (cleanUp = d.transaction([META, WORLDS], 'readwrite'));
    tx.oncomplete = () => counted.add(id);
    const metas = tx.objectStore(META).getAll() as IDBRequest<KeptMeta[]>;
    metas.onsuccess = () => {
      for (const { id } of metas.result.sort((a, b) => b.at - a.at).slice(KEPT_MAX)) {
        if (open.has(lockName(id))) continue;
        tx.objectStore(META).delete(id);
        for (const k of [id, momentOf(id)]) removeWorld(tx.objectStore(WORLDS), k);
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
  const read = d?.transaction(WORLDS).objectStore(WORLDS);
  const [state, moment] = await Promise.all([id, momentOf(id)].map((k) => (read ? getWorld(read, k) : undefined)));
  // (the one beside may have been removed in another tab, while this one went on)
  const one = state && moment ? undefined : (moment ?? state);
  if (one) return { sim: simFromClone(one, options) };
  if (!state || !moment) throw new Error('This world is no longer on this device.');
  let beside: Simulation | undefined;
  try {
    beside = simFromClone(state);
    return { sim: simFromClone(moment, options), beside };
  } catch (err) {
    console.info('One of the two worlds kept in this slot cannot be read:', err);
    return { sim: beside ?? simFromClone(moment, options) };
  }
}

/** Remove a kept world from this device. Resolves to what puts it back exactly as it was (null: nothing was removed). */
export async function forgetKept(id: string): Promise<(() => Promise<void>) | null> {
  const d = await db();
  if (!d) return null;
  try {
    const tx = d.transaction([META, WORLDS], 'readwrite');
    const gone = done(tx);
    const meta = result(tx.objectStore(META).get(id));
    const worlds = tx.objectStore(WORLDS);
    const [world, moment] = [id, momentOf(id)].map((k) => getWorld(worlds, k));
    tx.objectStore(META).delete(id);
    for (const k of [id, momentOf(id)]) removeWorld(worlds, k);
    tx.commit?.();
    const [m, w, at] = await Promise.all([meta, world, moment]);
    if (!(await gone) || !m || !(w || at)) return null;
    return async () => {
      const back = (await db())?.transaction([META, WORLDS], 'readwrite');
      if (!back) return;
      back.objectStore(META).put(m);
      if (w) putWorld(back.objectStore(WORLDS), id, w);
      if (at) putWorld(back.objectStore(WORLDS), momentOf(id), at);
      await done(back);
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
