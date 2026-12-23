// OWNER: UI shell ("without you"). The card at the top of the Overview that shows what the user's action changed:
// the world on screen next to its twin, which goes on in a background thread (twin.worker.ts) from the moment
// before the action as if the user had done nothing since. On demand only: it costs a second processor core.
import { DISASTER_INFO } from '../sim/disasters';
import type { Simulation } from '../sim/simulation';
import type { SimState, StatsSample } from '../sim/types';
import { usingPointer } from './a11y';
import { clockOfDayPos, clockOfTick, dayPosOfTick, dayTickLabel, dayTicks } from './analytics';
import { COLORS, LineChart } from './charts';
import { compareRows, compareRuns, geneVerdict, verdict } from './compare';
import { fill, fmtInt, h, icon } from './dom';
import { inSentence, type RestorePoint } from './history';
import { countActions } from './replay';
import TwinWorker from './twin.worker?worker&inline';
import type { TwinReport, TwinRequest } from './twin.worker';

export interface TwinCard {
  readonly el: HTMLElement;
  /** Where the running comparison parted from the run on screen (null: none is running). */
  readonly point: RestorePoint | null;
  /**
   * Offer to compare the user's latest action (null: nothing to offer), and, when the world on screen is a branch
   * of a run (History.branchPoint), that run as it was: its state does again what the user did later in it.
   */
  offer(p: RestorePoint | null, branch: RestorePoint | null): void;
  /** Call now and then while the Overview shows: keeps the twin going and repaints the numbers. */
  update(sim: Simulation): void;
  stop(): void;
}

/** "your meteor", "what you did" */
function whatText(p: RestorePoint, more: boolean): string {
  if (more) return 'what you did';
  const l = p.label;
  const named = !Object.values(DISASTER_INFO).some((d) => d.label === l);
  return named ? 'that' : `your ${l.toLowerCase()}`;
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
  let branch: RestorePoint | null = null;
  let point: RestorePoint | null = null;
  let worker: Worker | null = null;
  let samples: StatsSample[] = [];
  let names = new Map<number, string>();
  let twinTick = 0;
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
      b ? h('p', { class: 'twin-note' }, 'You are in a new branch of your run. The run as it was can go on beside it, so you see where they part.') : null,
      b ? go(b, 'Compare with my run as it was') : null,
      p !== b ? h('p', { class: 'twin-note' }, `Your latest change: ${inSentence(p.label)}. A second copy of this world can go on without it, so you see what it changed.`) : null,
      p !== b ? go(p, 'Compare with a world without it') : null,
    );
  };

  const stop = () => {
    worker?.terminate();
    worker = null;
    point = null;
    samples = [];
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
      names = new Map(e.data.tribes);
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
    chart = new LineChart(chartBox, { height: 110, xFormat: dayTickLabel, xTicks: dayTicks, xHoverFormat: clockOfDayPos, ariaLabel: p.watched ? 'Creatures in this branch and in your run as it was' : 'Creatures in this world and in the world without your action' });
    if (latest) update(latest);
    // the button just pressed is gone: keep keyboard focus in the card
    if (!usingPointer()) el.querySelector<HTMLElement>('.twin-head .btn')?.focus({ preventScroll: true });
  };

  const paint = (sim: Simulation) => {
    if (!point) return;
    const from = point.tick;
    // did anything else after the action? then the twin is a world without all of it
    // (counted from the point on, not by the clock: what was done just before it at the same tick is in both worlds)
    const done = (s: SimState) => s.interventionLog.length + (s.interventionLogDropped ?? 0);
    const log = sim.state.interventionLog;
    const more = countActions(log.slice(Math.max(0, log.length - (done(sim.state) - done(point.state))))) > 1;
    const run = point.watched !== 0; // the other world is the user's own run
    const what = run ? '' : whatText(point, more);
    const [here, there] = run ? ['This branch', 'Your run'] : ['This world', 'Without'];
    const c = compareRuns(sim.state.stats.samples, samples, from);
    const lag = sim.tick - twinTick;
    const key = `${c?.tick ?? -1}:${twinTick}:${more}`;
    if (key === painted) return;
    painted = key;
    title.textContent = run ? 'Your run as it was' : what === 'that' ? 'Without your change' : `Without ${what}`;
    const at = clockOfTick(sim, Math.max(0, from - 1)).replace(/^Day/, 'day');
    about.textContent = `${run ? `Both are the same up to ${at}. In your run, what you did after that happens as it did` : `The other world is the same up to ${at}, and nobody touches it after that`}. Chance plays a part too: the longer both run, the more small things differ.`;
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
    const tribe = (id: number) => sim.state.tribes.find((t) => t.id === id)?.name ?? names.get(id) ?? 'Another tribe';
    fill(
      table,
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'What')), h('th', { scope: 'col', class: 'twin-a' }, here), h('th', { scope: 'col', class: 'twin-b' }, there))),
      h(
        'tbody',
        null,
        ...compareRows(c, tribe).map((r) => h('tr', null, h('th', { scope: 'row' }, r.label), h('td', null, fmtInt(r.with)), h('td', null, fmtInt(r.without)))),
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
      `${c.tick}`,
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
    offer(p, b) {
      if (p?.id === offered?.id && b?.id === branch?.id) return;
      offered = p;
      branch = b;
      paintOffer();
    },
    update,
    stop,
  };
}
