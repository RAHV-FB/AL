// OWNER: saving and replay. What "Replay my interventions" repeats, how many actions that is for the user, and why
// a replay may not give the same run again. No DOM in here, so it is tested in Node.
import type { InterventionRecord, SimState } from '../sim/types';

/**
 * Everything the user did in this run, in the order it takes effect: what was applied, the rest of a replay that
 * is still going on (those actions have not happened again yet), and what waits for the next moment of the world.
 */
export function replayLog(s: SimState): InterventionRecord[] {
  const waiting = (s.pendingQueue ?? []).map((intervention) => ({ tick: s.tick, intervention }));
  return [...s.interventionLog, ...(s.pendingReplay ?? []), ...waiting].map((r) => ({ tick: r.tick, intervention: r.intervention })).sort((a, b) => a.tick - b.tick);
}

/** Changes of the same setting this close together (ticks) are one drag of its slider. */
const SAME_DRAG_TICKS = 150;

/** How many things the user did: all stamps of one brush stroke are one, and so is one drag of a slider. */
export function countActions(log: readonly InterventionRecord[]): number {
  const strokes = new Set<string>();
  let n = 0;
  let setting = '';
  let settingTick = -Infinity;
  for (const { tick, intervention: iv } of log) {
    const changed = iv.kind === 'setConfig' ? Object.keys(iv.patch).sort().join() : '';
    if (changed && changed === setting && tick - settingTick <= SAME_DRAG_TICKS) {
      settingTick = tick;
      continue;
    }
    setting = changed;
    settingTick = tick;
    if ('stroke' in iv && iv.stroke) {
      const key = `${iv.kind}:${iv.stroke}`;
      if (strokes.has(key)) continue;
      strokes.add(key);
    }
    n++;
  }
  return n;
}

/** Changes whenever countActions(replayLog(s)) may have changed; cheap enough to ask several times a second. */
export function replayKey(s: SimState): string {
  return `${s.interventionLog.length}/${s.pendingReplay?.length ?? 0}/${s.pendingQueue?.length ?? 0}/${s.interventionLogDropped ?? 0}`;
}

/** The highest brush stroke id in a world: a new stroke needs a higher one, or it would count as part of an old one. */
export function highestStroke(s: SimState): number {
  let top = s.openStroke?.stroke ?? 0;
  for (const { intervention: iv } of replayLog(s)) if ('stroke' in iv && iv.stroke) top = Math.max(top, iv.stroke);
  return top;
}

/** Changes with everything the user does or marks in a world: all of it can also happen while the clock stands still. */
export function userKey(s: SimState): string {
  return `${replayKey(s)}/${s.favorites?.join() ?? ''}/${s.myTribe ?? ''}/${s.goal?.id ?? ''}`;
}

/** A world to come back to: the user did something in it, or it is about to be done again. */
export function touched(s: SimState): boolean {
  return Boolean(s.interventionLog.length || s.interventionLogDropped || s.pendingReplay?.length || s.pendingQueue?.length || s.favorites?.length || s.myTribe !== undefined || s.goal);
}

/** Said when a run is started again that an older version began: even with the same seed it takes another course. */
export const OLDER_RULES = 'An older version of the app began this run and its rules have changed since, so it will not go exactly the same way.';

/** Did an older version begin this run? Then the same seed and the same actions no longer give the same run. */
export function olderRules(s: SimState): boolean {
  return s.startVersion !== undefined;
}
