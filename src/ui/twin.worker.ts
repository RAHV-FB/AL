// OWNER: UI shell ("without you"). A second copy of the world, run in a background thread: it starts from the
// restore point the app sends and follows the world on screen, never running ahead of it. It sends back the
// statistics samples it took, which is all the comparison needs.
import { simFromClone } from '../sim/persistence';
import type { Simulation } from '../sim/simulation';
import type { SimState, StatsSample } from '../sim/types';

export type TwinRequest = { kind: 'start'; state: SimState } | { kind: 'until'; tick: number };
export interface TwinReport {
  tick: number;
  /** Samples taken since the last report (the first one also carries those of the copied state). */
  samples: StatsSample[];
  tribes: [number, string][];
}

/** Work this long (ms) before looking for messages again. */
const SLICE_MS = 40;
/** At most this often (ms) a report is sent while catching up. */
const REPORT_MS = 250;

const ctx = self as unknown as { onmessage: ((e: MessageEvent<TwinRequest>) => void) | null; postMessage(m: TwinReport): void };
let sim: Simulation | null = null;
let until = 0;
let sentTick = -1;
let lastReport = 0;
let busy = false;

function report(): void {
  if (!sim) return;
  const st = sim.state;
  const samples = st.stats.samples.filter((s) => s.tick > sentTick);
  if (!samples.length && sentTick !== -1) return;
  if (samples.length) sentTick = samples[samples.length - 1].tick;
  lastReport = performance.now();
  ctx.postMessage({ tick: sim.tick, samples, tribes: st.tribes.map((t) => [t.id, t.name]) });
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

ctx.onmessage = (e) => {
  const m = e.data;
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
