// OWNER: UI shell ("without you" and "Would it happen again?"). Worlds that run in a background thread. Either a
// second copy of the world on screen: it starts from the restore point the app sends and follows that world, never
// running ahead of it. Or other worlds of the same experiment, one after another, as fast as they go. It sends
// back statistics only. One file for both, because the whole simulation core is inside it.
import { simFromClone } from '../sim/persistence';
import { Simulation } from '../sim/simulation';
import type { SimState, StatsSample } from '../sim/types';
import type { TribeWho } from './compare';
import { type LabJob, type LabPoint, pointCollector } from './lab-run';
import { samplesNow } from './samples';

export type TwinRequest = { kind: 'start'; state: SimState } | { kind: 'until'; tick: number };
/** `points` comes with the last report of a run. */
export interface LabReport {
  id: number;
  tick: number;
  points?: LabPoint[];
  error?: string;
}
export interface TwinReport {
  tick: number;
  /** Samples taken since the last report (the first one also carries those of the copied state). */
  samples: StatsSample[];
  /** The other world at this very tick, between two samples; it comes when that world has caught up. */
  now?: StatsSample;
  tribes: TribeWho[];
}

/**
 * Work this long (ms) before looking for messages again. Browsers let every setTimeout wait 4 ms at least, so short
 * slices waste time; stopping does not wait for one, as the app ends the whole thread.
 */
const SLICE_MS = 250;
/** At most this often (ms) a report is sent while catching up. */
const REPORT_MS = 250;

const ctx = self as unknown as { onmessage: ((e: MessageEvent<TwinRequest | LabJob>) => void) | null; postMessage(m: TwinReport | LabReport): void };
let sim: Simulation | null = null;
let until = 0;
let sentTick = -1;
let lastReport = 0;
let busy = false;

function report(): void {
  if (!sim) return;
  const st = sim.state;
  const samples = st.stats.samples.filter((s) => s.tick > sentTick);
  const there = sim.tick >= until;
  if (!samples.length && sentTick !== -1 && !there) return;
  if (samples.length) sentTick = samples[samples.length - 1].tick;
  lastReport = performance.now();
  ctx.postMessage({ tick: sim.tick, samples, ...(there ? { now: samplesNow(sim).pop() } : {}), tribes: st.tribes.map(({ id, name, foundedTick, founderId }) => ({ id, name, foundedTick, founderId })) });
}

function work(): void {
  if (!sim) {
    busy = false;
    return;
  }
  const end = performance.now() + SLICE_MS;
  while (sim.tick < until && performance.now() < end) sim.step();
  if (performance.now() - lastReport >= REPORT_MS || sim.tick >= until) report();
  if (sim.tick < until) setTimeout(work, 0);
  else busy = false;
}

/** Run one other world from its start to `until`. The app ends the thread to stop it early. */
function runJob(job: LabJob): void {
  try {
    const s = Simulation.create({ scenario: job.scenario, seed: job.seed, config: job.config, replay: job.replay });
    const samples = s.state.stats.samples;
    const c = pointCollector();
    let next = performance.now() + REPORT_MS;
    // one tick more than asked: the sample of a tick is taken while that tick is processed
    while (s.tick <= job.until) {
      s.step();
      if (samples.length) c.add(samples[samples.length - 1]);
      if (s.tick % 20 === 0 && performance.now() >= next) {
        next = performance.now() + REPORT_MS;
        ctx.postMessage({ id: job.id, tick: s.tick });
      }
    }
    ctx.postMessage({ id: job.id, tick: job.until, points: c.points });
  } catch (err) {
    ctx.postMessage({ id: job.id, tick: job.until, error: err instanceof Error ? err.message : String(err) });
  }
}

ctx.onmessage = (e) => {
  const m = e.data;
  if (m.kind === 'lab') {
    runJob(m);
    return;
  }
  if (m.kind === 'start') {
    sim = simFromClone(m.state);
    until = sim.tick;
    sentTick = -1;
    report();
  } else until = Math.max(until, m.tick);
  if (!busy && sim && sim.tick < until) {
    busy = true;
    setTimeout(work, 0);
  }
};
