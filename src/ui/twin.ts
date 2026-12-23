// OWNER: UI shell ("without you"). The card at the top of the Overview that shows what the user's action changed:
// the world on screen next to its twin, which goes on in a background thread (twin.worker.ts) from the moment
// before the action as if the user had done nothing since. On demand only: it costs a second processor core.
import { DISASTER_INFO } from '../sim/disasters';
import type { Simulation } from '../sim/simulation';
import type { InterventionRecord, SimState, StatsSample } from '../sim/types';
import { usingPointer } from './a11y';
import { clockOfDayPos, clockOfTick, dayOfTick, dayPosOfTick, dayTickLabel, dayTicks } from './analytics';
import { COLORS, LineChart } from './charts';
import { compareRows, compareRuns, geneVerdict, verdict, whatYouDid, whenYouDid, type TribeWho } from './compare';
import { fill, fmtInt, h, icon, plural } from './dom';
import type { RestorePoint } from './history';
import { changesMade } from './link';
import { samplesNow } from './samples';
import TwinWorker from './twin.worker?worker&inline';
import type { TwinReport, TwinRequest } from './twin.worker';

export interface TwinCard {
  readonly el: HTMLElement;
  /** Where the running comparison parted from the run on screen (null: none is running). */
  readonly point: RestorePoint | null;
  /**
   * Offer to compare what the user did last (History.momentOf; null: nothing to offer), and, when the world on screen
   * is a branch of a run (History.branchPoint), that run as it was: its state does again what the user did later in it.
   */
  offer(p: RestorePoint | null, branch: RestorePoint | null, sim: Simulation): void;
  /** Call now and then while the Overview shows: keeps the twin going and repaints the numbers. */
  update(sim: Simulation): void;
  stop(): void;
}

const doneBy = (s: SimState): number => s.interventionLog.length + (s.interventionLogDropped ?? 0);

/**
 * What the world on screen has and the other one has not: everything done since they parted, but for what the other
 * world does again as well (the rest of a link's or a repeated run's changes). `kept`: how many things done before are
 * in both.
 */
function leftOut(sim: Simulation, p: RestorePoint): { log: InterventionRecord[]; kept: number } {
  const { interventionLog, interventionLogDropped: gone = 0 } = sim.state;
  const again = new Set(p.state.pendingReplay?.map((r) => JSON.stringify(r)));
  const from = Math.max(0, doneBy(p.state) - gone);
  const log = interventionLog.slice(from).filter((r) => !again.has(JSON.stringify(r)));
  return { log, kept: changesMade(interventionLog.slice(0, interventionLog.length - log.length)).length };
}

/** Said when the browser gives no reason (strict settings, or a page opened from the disk in some browsers). */
export const NO_THREAD = 'This browser does not let the page work in the background. It may allow it when the page is opened from a web address, or in another browser.';
/** Said when a thread that has already worked ends without a reason. */
const BROKE_OFF = 'It broke off without giving a reason. The device may be short of memory.';
/** What to say when a background thread fails; `worked`: it had already sent something. */
export const threadError = (e: { message?: string }, worked: boolean): string => e.message || (worked ? BROKE_OFF : NO_THREAD);

export function createTwinCard(onError: (message: string) => void): TwinCard {
  const el = h('section', { class: 'an-block twin', style: 'display:none', 'aria-label': 'Compare with a world without your action' });
  let offered: RestorePoint | null = null;
  let offeredWhat = '';
  let branch: RestorePoint | null = null;
  let point: RestorePoint | null = null;
  let worker: Worker | null = null;
  let samples: StatsSample[] = [];
  let now: StatsSample | undefined; // the other world at twinTick
  let tribes: TribeWho[] = [];
  let twinTick = 0;
  let offerKey = '';
  let asked = 0;
  let painted = '';
  let latest: Simulation | null = null;

  const chartBox = h('div', { class: 'twin-chart' });
  let chart: LineChart | null = null;
  const line = h('p', { class: 'twin-verdict' });
  const table = h('table', { class: 'twin-table' });
  const genes = h('p', { class: 'twin-note' });
  // read out when it changes; the running clock of the copy is for the eyes only, or it would never stop talking
  const stateText = h('span', { role: 'status' });
  const stateClock = h('span', { 'aria-hidden': 'true' });
  const state = h('p', { class: 'twin-note twin-state' }, stateText, stateClock);
  const title = h('h3', { class: 'an-h' });
  const about = h('p', { class: 'twin-note' });

  const show = (on: boolean) => {
    el.style.display = on ? '' : 'none';
  };

  const paintOffer = () => {
    if (worker) return;
    show(Boolean(offered));
    if (!offered) return;
    const p = offered;
    const b = branch;
    const go = (q: RestorePoint, text: string) => h('button', { type: 'button', class: 'btn twin-go', onclick: () => start(q) }, icon('compare', 15), text);
    fill(
      el,
      h('h3', { class: 'an-h' }, 'Did it matter?'),
      b ? h('p', { class: 'twin-note' }, 'You are in a new branch of your world. The world as it was can go on beside it, so you see where they part.') : null,
      b ? go(b, 'Compare with my world as it was') : null,
      p !== b ? h('p', { class: 'twin-note' }, `A second copy of this world can go on without ${offeredWhat}, so you see the difference.`) : null,
      p !== b ? go(p, 'Compare with a world without it') : null,
    );
  };

  const stop = () => {
    worker?.terminate();
    worker = null;
    point = null;
    samples = [];
    now = undefined;
    tribes = [];
    painted = '';
    chart?.destroy();
    chart = null;
    chartBox.replaceChildren();
    paintOffer();
  };

  const start = (p: RestorePoint) => {
    stop();
    let w: Worker;
    try {
      w = new TwinWorker();
    } catch (err) {
      console.info('No background thread:', err);
      onError(NO_THREAD);
      return;
    }
    worker = w;
    point = p;
    twinTick = p.tick;
    asked = 0;
    let worked = false;
    w.onmessage = (e: MessageEvent<TwinReport>) => {
      if (w !== worker) return; // a last word of one that was stopped
      worked = true;
      twinTick = e.data.tick;
      samples.push(...e.data.samples);
      now = e.data.now;
      tribes = e.data.tribes;
      if (latest) paint(latest);
    };
    w.onerror = (e) => {
      if (w !== worker) return;
      onError(threadError(e, worked));
      stop();
    };
    w.postMessage({ kind: 'start', state: p.state } satisfies TwinRequest);
    show(true);
    fill(
      el,
      h('div', { class: 'twin-head' }, title, h('button', { type: 'button', class: 'btn icon ghost', 'aria-label': 'Stop comparing', tip: 'Stop comparing', onclick: () => {
        stop();
        if (!usingPointer()) el.querySelector<HTMLElement>('.twin-go')?.focus({ preventScroll: true });
      } }, icon('x', 14))),
      line,
      state,
      chartBox,
      table,
      genes,
      about,
    );
    chart = new LineChart(chartBox, { whole: true, height: 110, xFormat: dayTickLabel, xTicks: dayTicks, xHoverFormat: clockOfDayPos, ariaLabel: p.watched ? 'Creatures in this branch and in your world as it was' : 'Creatures in this world and in the world without your action' });
    if (latest) update(latest);
    // the button just pressed is gone: keep keyboard focus in the card
    if (!usingPointer()) el.querySelector<HTMLElement>('.twin-head .btn')?.focus({ preventScroll: true });
  };

  const paint = (sim: Simulation) => {
    if (!point) return;
    const from = point.tick;
    const run = point.watched !== 0; // the other world is the user's own run
    const [here, there] = run ? ['This branch', 'Your world'] : ['This world', 'Without'];
    // both worlds at this very moment, not at the last sample: time may stand still while somebody is removed
    const at0 = now?.tick ?? Infinity;
    const c = compareRuns(samplesNow(sim), now ? [...samples.filter((s) => s.tick < at0), now] : samples, from);
    const lag = sim.tick - twinTick;
    const key = `${c?.tick ?? -1}:${twinTick}:${doneBy(sim.state)}:${c ? [c.with.population, c.with.births, c.with.deaths, c.without.population] : ''}`;
    if (key === painted) return;
    painted = key;
    // everything the user did since is left out, not only the first of it
    const { log, kept } = leftOut(sim, point);
    const thing = run ? '' : whatYouDid(log, c ? c.with.added - c.without.added : Infinity);
    const what = run ? '' : `${thing}${whenYouDid(log, (t) => dayOfTick(sim, t))}`;
    title.textContent = run ? 'Your world as it was' : `Without ${thing}`;
    const at = clockOfTick(sim, Math.max(0, from - 1)).replace(/^Day/, 'day');
    about.textContent = `${run ? `Both are the same up to ${at}. In your world, what you did after that happens as it did` : `The other world is the same up to ${at}, and nobody touches it after that`}.${!run && kept ? ` ${kept === 1 ? 'The one change' : `The ${plural(kept, 'change')}`} made before that ${kept === 1 ? 'is' : 'are'} in both worlds.` : ''} Chance plays a part too: the longer both run, the more small things differ.`;
    const behind = c !== null && lag > 90;
    const text = !c ? 'The other world is being set up. Let time run to see the difference.' : behind ? 'The other world is catching up.' : '';
    if (stateText.textContent !== text) stateText.textContent = text;
    stateClock.textContent = behind ? ` It is at ${clockOfTick(sim, twinTick).replace(/^Day/, 'day')}.` : '';
    state.style.display = text ? '' : 'none';
    if (!c) {
      line.textContent = '';
      table.replaceChildren();
      genes.textContent = '';
      return;
    }
    line.textContent = verdict(c, what);
    genes.textContent = geneVerdict(c);
    genes.style.display = genes.textContent ? '' : 'none';
    const cell = (n: number | null) => h('td', { class: n === null ? 'twin-none' : '' }, n === null ? 'not there' : fmtInt(n));
    fill(
      table,
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'What')), h('th', { scope: 'col', class: 'twin-a' }, here), h('th', { scope: 'col', class: 'twin-b' }, there))),
      h(
        'tbody',
        null,
        ...compareRows(c, sim.state.tribes, tribes).map((r) => h('tr', null, h('th', { scope: 'row' }, r.label), cell(r.with), cell(r.without))),
      ),
    );
    chart?.setData(
      {
        x: c.ticks.map((t) => dayPosOfTick(sim, t)),
        series: [
          { name: there, color: COLORS.sand, values: c.popWithout, dash: [4, 3] },
          { name: here, color: COLORS.sage, values: c.popWith, width: 2 },
        ],
      },
      `${c.tick}:${c.with.population}`,
    );
  };

  const update = (sim: Simulation) => {
    latest = sim;
    if (!worker) return;
    if (sim.tick > asked) {
      asked = sim.tick;
      worker.postMessage({ kind: 'until', tick: sim.tick } satisfies TwinRequest);
    }
    paint(sim);
  };

  return {
    el,
    get point() {
      return worker ? point : null;
    },
    offer(p, b, sim) {
      const key = `${p?.id}:${b?.id}:${doneBy(sim.state)}`;
      if (key === offerKey) return;
      offerKey = key;
      offered = p;
      branch = b;
      const log = p ? leftOut(sim, p).log : [];
      offeredWhat = `${whatYouDid(log)}${whenYouDid(log, (t) => dayOfTick(sim, t))}`;
      paintOffer();
    },
    update,
    stop,
  };
}
