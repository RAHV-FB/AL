// OWNER: UI shell ("without you"). The card at the top of the Overview that shows what the user's action changed:
// the world on screen next to its twin, which goes on in a background thread (twin.worker.ts) from the moment
// before the action as if the user had done nothing since. On demand only: it costs a second processor core.
import type { Simulation } from '../sim/simulation';
import type { StatsSample } from '../sim/types';
import { usingPointer } from './a11y';
import { clockOfDayPos, clockOfTick, dayPosOfTick, dayTickLabel } from './analytics';
import { COLORS, LineChart } from './charts';
import { compareRows, compareRuns, geneVerdict, verdict } from './compare';
import { fill, fmtInt, h, icon } from './dom';
import { inSentence, type RestorePoint } from './history';
import TwinWorker from './twin.worker?worker&inline';
import type { TwinReport, TwinRequest } from './twin.worker';

export interface TwinCard {
  readonly el: HTMLElement;
  /** The tick the running comparison parted at (-1: none is running). */
  readonly from: number;
  /** Offer to compare the user's latest action (null: nothing to offer). */
  offer(p: RestorePoint | null): void;
  /** Call now and then while the Overview shows: keeps the twin going and repaints the numbers. */
  update(sim: Simulation): void;
  stop(): void;
}

/** "your meteor", "what you did" */
function whatText(p: RestorePoint, more: boolean): string {
  if (more) return 'what you did';
  const l = p.label;
  const named = /^(Added|Removed|Killed|Healed|Changed|Painted|Drained|Enriched)/.test(l);
  return named ? 'that' : `your ${l.toLowerCase()}`;
}

export function createTwinCard(onError: (message: string) => void): TwinCard {
  const el = h('section', { class: 'an-block twin', style: 'display:none', 'aria-label': 'Compare with a world without your action' });
  let offered: RestorePoint | null = null;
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
    fill(
      el,
      h('h3', { class: 'an-h' }, 'Did it matter?'),
      h('p', { class: 'twin-note' }, `Your latest change: ${inSentence(p.label)}. A second copy of this world can go on without it, so you see what it changed.`),
      h('button', { type: 'button', class: 'btn twin-go', onclick: () => start(p) }, icon('compare', 15), 'Compare with a world without it'),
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
      onError(err instanceof Error ? err.message : String(err));
      return;
    }
    worker = w;
    point = p;
    twinTick = p.tick;
    asked = 0;
    w.onmessage = (e: MessageEvent<TwinReport>) => {
      twinTick = e.data.tick;
      samples.push(...e.data.samples);
      names = new Map(e.data.tribes);
      if (latest) paint(latest);
    };
    w.onerror = (e) => {
      onError(e.message || 'the background copy stopped');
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
    chart = new LineChart(chartBox, { height: 110, xFormat: dayTickLabel, xHoverFormat: clockOfDayPos, ariaLabel: 'Creatures in this world and in the world without your action' });
    if (latest) update(latest);
    // the button just pressed is gone: keep keyboard focus in the card
    if (!usingPointer()) el.querySelector<HTMLElement>('.twin-head .btn')?.focus({ preventScroll: true });
  };

  const paint = (sim: Simulation) => {
    if (!point) return;
    const from = point.tick;
    // did anything else after the action? then the twin is a world without all of it
    const later = sim.state.interventionLog.filter((r) => r.tick >= from);
    const more = new Set(later.map((r) => ('stroke' in r.intervention && r.intervention.stroke ? `s${r.intervention.stroke}` : `${r.intervention.kind}:${r.tick}`))).size > 1;
    const what = whatText(point, more);
    const c = compareRuns(sim.state.stats.samples, samples, from);
    const lag = sim.tick - twinTick;
    const key = `${c?.tick ?? -1}:${twinTick}:${more}`;
    if (key === painted) return;
    painted = key;
    title.textContent = what === 'that' ? 'Without your change' : `Without ${what}`;
    about.textContent = `The other world is the same up to ${clockOfTick(sim, from).replace(/^Day/, 'day')}, and nobody touches it after that. Chance plays a part too: the longer both run, the more small things differ.`;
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
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'What')), h('th', { scope: 'col', class: 'twin-a' }, 'This world'), h('th', { scope: 'col', class: 'twin-b' }, 'Without'))),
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
          { name: 'Without', color: COLORS.sand, values: c.popWithout, dash: [4, 3] },
          { name: 'This world', color: COLORS.sage, values: c.popWith, width: 2 },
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
    get from() {
      return worker && point ? point.tick : -1;
    },
    offer(p) {
      if (p?.id === offered?.id) return;
      offered = p;
      paintOffer();
    },
    update,
    stop,
  };
}
