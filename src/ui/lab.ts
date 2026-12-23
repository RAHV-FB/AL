// OWNER: UI shell ("Would it happen again?"). A fold in the Overview that repeats the experiment in other worlds
// (other seeds) in background threads, untouched and with the user's changes, and says what was luck and what was
// not. On demand only: it uses the spare processor cores until it is done or stopped, and never touches the world
// on screen.
import type { Simulation } from '../sim/simulation';
import type { InterventionRecord, ScenarioDef } from '../sim/types';
import { usingPointer } from './a11y';
import { clockOfDayPos, dayOfTick, dayPosOfTick, dayTickLabel, dayTicks as dayAxis } from './analytics';
import { COLORS, LineChart } from './charts';
import { whatYouDid, whenYouDid } from './compare';
import { fill, fmtInt, fold, h, icon } from './dom';
import { downloadCsv } from './export';
import { GENE_WORLDS, type LabRun, OUTCOMES, addsCreatures, bandOf, changesText, geneHere, geneReading, geneRest, geneRows, geneText, labCsv, labSeeds, labVerdict, pairsOf, pointsOf, steered } from './lab-data';
import { LAB_EVERY, type LabJob } from './lab-run';
import { olderRules } from './replay';
import { samplesNow } from './samples';
import { NO_THREAD, threadError } from './twin';
import TwinWorker from './twin.worker?worker&inline';
import type { LabReport } from './twin.worker';

export interface LabCard {
  readonly el: HTMLElement;
  /** The world on screen, now and then while the Overview shows; `scenario` null: this version does not know its experiment. */
  update(sim: Simulation, scenario: ScenarioDef | null): void;
  /** Another world is on screen: stop and forget the results. */
  reset(): void;
}

/** Fewer than 6 worlds can never tell luck from an effect (5 of 5 the same way still happens by luck). */
const COUNTS = [6, 10, 20];
/** Days offered to run until, besides "now". */
const DAYS = [5, 10, 15, 20, 30, 40, 60];
/** The world has to be this old (ticks) before repeating it "until now" says anything: half a day. */
const MIN_TICKS = 300;
/** Results show from this many worlds on. */
const MIN_WORLDS = 3;
/** Said when an older version of the app began the world on screen: the others follow the rules of today from day 1. */
const OLDER_WORLD = 'An older version of the app began this world and its rules have changed since, so part of any difference from the other worlds can come from that.';

/** Threads used at once: one core stays free for the world on screen, and phones keep cool. */
function threads(): number {
  const cores = navigator.hardwareConcurrency || 4;
  return Math.max(1, Math.min(matchMedia('(pointer: coarse)').matches ? 3 : 8, cores - 1));
}

export function createLabCard(onError: (message: string) => void): LabCard {
  const section = fold('Would it happen again?', 'lab');
  const el = section.el;
  el.classList.add('lab');
  const body = section.body;

  // what to do
  const intro = h('p', { class: 'twin-note' });
  const count = h('select', { class: 'select' }, ...COUNTS.map((n) => h('option', { value: String(n), selected: n === 10 }, String(n))));
  let untilChosen = false; // by the user; otherwise it stays on "now" as the days pass
  const untilSel = h('select', { class: 'select', onchange: () => void (untilChosen = true) });
  const outcomeSel = h('select', { class: 'select', onchange: () => paint() }, ...OUTCOMES.map((o) => h('option', { value: o.id }, o.label)));
  const row = (label: string, control: HTMLElement) => h('label', { class: 'lab-row' }, h('span', null, label), control);
  const go = h('button', { type: 'button', class: 'btn lab-go', onclick: () => start() }, icon('compare', 15), 'Repeat it in other worlds');

  // results
  const state = h('p', { class: 'twin-note' });
  const bar = h('div', { class: 'lab-bar', 'aria-hidden': 'true' }, h('span'));
  const stopBtn = h('button', { type: 'button', class: 'btn sm', onclick: () => stopEarly() }, 'Stop here');
  const line = h('p', { class: 'twin-verdict' });
  const chartBox = h('div', { class: 'twin-chart' });
  const key = h('p', { class: 'twin-note' });
  const evo = h('p', { class: 'twin-verdict' });
  const table = h('table', { class: 'twin-table lab-table' });
  const note = h('p', { class: 'twin-note' });
  const after = h(
    'div',
    { class: 'lab-after' },
    h('button', { type: 'button', class: 'btn sm', tip: 'One row per world and day, for a spreadsheet, R or Python', onclick: () => exportCsv() }, icon('save', 13), 'Numbers (CSV)'),
    h('button', { type: 'button', class: 'btn sm', onclick: () => backToForm() }, icon('restart', 13), 'New test'),
  );
  const said = h('p', { class: 'sr-only', role: 'status' });

  let chart: LineChart | null = null;
  let workers: Worker[] = [];
  let latest: Simulation | null = null;
  let scenario: ScenarioDef | null = null;
  let formKey = '';
  let runs: LabRun[] = [];
  let jobs: LabJob[] = [];
  let progress = new Map<number, number>();
  let until = 0;
  let chosen = ''; // the outcome chosen before the run
  let changes = '';
  let what = ''; // the same, as the comparison with a world without it names it
  let later = false; // something was changed after the moment the worlds are compared at
  let stopped = false;
  let startedAt = 0;
  let lastState = 0;
  let paintedTo = -1; // how far the world on screen had come (its last point) when this was painted

  const outcome = () => OUTCOMES.find((o) => o.id === outcomeSel.value) ?? OUTCOMES[0];
  const running = () => workers.length > 0;
  const done = () => jobs.length > 0 && runs.length === jobs.length;
  const dayText = () => (latest ? `day ${fmtInt(dayOfTick(latest, until))}` : '');
  /** The last point the world on screen has reached. */
  const reached = (sim: Simulation) => Math.floor(Math.max(0, sim.tick - 1) / LAB_EVERY) * LAB_EVERY;
  /** Everything the user has changed in this world so far, or will while a repeated run goes on. */
  const allChanges = (sim: Simulation): InterventionRecord[] => [...sim.state.interventionLog, ...(sim.state.pendingReplay ?? [])];
  const nameOf = (sim: Simulation, log: readonly InterventionRecord[]) => `${whatYouDid(log, samplesNow(sim).reduce((n, s) => n + (s.added ?? 0), 0))}${whenYouDid(log, (t) => dayOfTick(sim, t))}`;

  const stopWorkers = () => {
    for (const w of workers) w.terminate();
    workers = [];
  };

  const reset = () => {
    stopWorkers();
    runs = [];
    jobs = [];
    progress = new Map();
    stopped = false;
    chart?.destroy();
    chart = null;
    chartBox.replaceChildren();
    formKey = '';
    untilChosen = false;
    paintForm();
  };

  const backToForm = () => {
    reset();
    if (!usingPointer()) go.focus({ preventScroll: true });
  };

  const paintForm = () => {
    if (jobs.length) return;
    const sim = latest;
    el.style.display = sim && scenario ? '' : 'none';
    if (!sim || !scenario) return;
    const today = dayOfTick(sim, sim.tick);
    const log = allChanges(sim);
    const old = sim.tick >= MIN_TICKS;
    const k = `${today}:${log.length + (sim.state.interventionLogDropped ?? 0)}:${old}`;
    // an open list would close under the user's finger
    if (k === formKey || document.activeElement === untilSel) return;
    formKey = k;
    const older = olderRules(sim.state) ? ` ${OLDER_WORLD}` : '';
    intro.textContent = log.length
      ? `One world can be luck. This runs the same experiment in other worlds, each once with ${nameOf(sim, log)} and once without, and shows what happens nearly every time.${older}`
      : `One world can be luck. This runs the same experiment in other worlds and shows what happens nearly every time.${older}`;
    const before = untilChosen ? untilSel.value : '';
    const dayTicks = sim.config.dayLength;
    const later = DAYS.filter((d) => d > today).map((d) => ({ value: String((d - 1) * dayTicks), label: `Day ${d}` }));
    const options = [...(old || !later.length ? [{ value: 'now', label: `Now (day ${fmtInt(today)})` }] : []), ...later];
    fill(untilSel, ...options.map((o) => h('option', { value: o.value, selected: o.value === before }, o.label)));
    if (body.firstElementChild !== intro) fill(body, intro, row('Other worlds', count), row('Run until', untilSel), row('Compare', outcomeSel), go);
  };

  const start = () => {
    const sim = latest;
    const sc = scenario;
    if (!sim || !sc) return;
    const upTo = untilSel.value;
    reset();
    // "now" is the last point the world on screen has reached, so that all worlds are compared at the same moment;
    // after a change made since then it is the next one, or the test would leave out what it is about
    const acted = sim.state.interventionLog[sim.state.interventionLog.length - 1]?.tick ?? 0;
    until = upTo === 'now' || !upTo ? Math.max(reached(sim), Math.ceil(acted / LAB_EVERY) * LAB_EVERY) : Number(upTo);
    chosen = outcomeSel.value;
    paintedTo = -1;
    const config = { ...sim.state.startConfig };
    const all = allChanges(sim);
    const replay = all.filter((r) => r.tick <= until);
    later = replay.length < all.length;
    changes = changesText(replay, (t) => dayPosOfTick(sim, t));
    what = replay.length ? nameOf(sim, replay) : '';
    const groups: LabRun['group'][] = replay.length ? ['plain', 'mine'] : ['plain'];
    let id = 0;
    jobs = labSeeds(sim.config.seed, Number(count.value) || 10).flatMap((seed) => groups.map((g): LabJob => ({ kind: 'lab', id: id++, scenario: sc, seed, config, replay: g === 'mine' ? replay : [], until })));
    const queue = [...jobs];
    startedAt = performance.now();
    lastState = 0;
    const next = (w: Worker) => {
      const job = queue.shift();
      if (job) w.postMessage(job);
      else {
        w.terminate();
        workers = workers.filter((x) => x !== w);
      }
    };
    const fail = (m: string) => {
      onError(m);
      reset();
    };
    try {
      for (let i = Math.min(threads(), jobs.length); i > 0; i--) {
        const w = new TwinWorker();
        workers.push(w);
        w.onmessage = (e: MessageEvent<LabReport>) => {
          const m = e.data;
          if (!workers.includes(w)) return; // a last word of one that was stopped
          if (m.error) return fail(m.error);
          progress.set(m.id, Math.min(1, m.tick / Math.max(1, until)));
          if (m.points) {
            const job = jobs.find((j) => j.id === m.id)!;
            runs.push({ group: job.replay.length ? 'mine' : 'plain', seed: job.seed, points: m.points });
            next(w);
            paint();
          } else paintState();
        };
        w.onerror = (e) => {
          if (workers.includes(w)) fail(threadError(e, progress.size > 0)); // (said once: the others are stopped)
        };
        next(w);
      }
    } catch (err) {
      console.info('No background thread:', err);
      return fail(NO_THREAD);
    }
    fill(body, h('div', { class: 'lab-run' }, state, stopBtn), bar, line, row('Compare', outcomeSel), chartBox, key, evo, table, note, after, said);
    chart = new LineChart(chartBox, { whole: true, height: 130, xFormat: dayTickLabel, xTicks: dayAxis, xHoverFormat: clockOfDayPos, ariaLabel: 'This world and the other worlds' });
    said.textContent = `Repeating the experiment in ${count.value} other worlds.`;
    paint();
    if (!usingPointer()) stopBtn.focus({ preventScroll: true });
  };

  const stopEarly = () => {
    stopWorkers();
    stopped = true;
    if (!runs.length) return backToForm();
    paint();
    if (!usingPointer()) after.querySelector<HTMLElement>('.btn')?.focus({ preventScroll: true });
  };

  const paintState = () => {
    const now = performance.now();
    if (running() && now - lastState < 400) return;
    lastState = now;
    let p = 0;
    for (const v of progress.values()) p += v;
    p = jobs.length ? p / jobs.length : 0;
    (bar.firstElementChild as HTMLElement).style.width = `${Math.round(p * 100)}%`;
    const busy = running();
    for (const e of [bar, stopBtn, state]) e.style.display = busy || (e === state && stopped) ? '' : 'none';
    const left = p > 0.03 ? ((now - startedAt) / p) * (1 - p) : NaN;
    const time = Number.isNaN(left) ? '' : left < 50_000 ? ', less than a minute left' : `, about ${fmtInt(Math.ceil(left / 60_000))} min left`;
    state.textContent = busy ? `${fmtInt(runs.length)} of ${fmtInt(jobs.length)} done${time}. You can go on playing; what you change now is not part of this.` : stopped ? `Stopped after ${fmtInt(runs.length)} of ${fmtInt(jobs.length)}, so take this as a hint only.` : '';
  };

  const paint = () => {
    const sim = latest;
    if (!sim || !jobs.length) return;
    paintState();
    const o = outcome();
    const plain = runs.filter((r) => r.group === 'plain');
    const mine = runs.filter((r) => r.group === 'mine');
    const paired = jobs.some((j) => j.replay.length > 0);
    const here = pointsOf(sim.state.stats.samples).filter((p) => p.tick <= until);
    const now = here.find((p) => p.tick === until);
    paintedTo = Math.min(until, reached(sim));
    const enough = (paired ? pairsOf(runs).length : plain.length) >= MIN_WORLDS;
    const v = enough ? labVerdict(runs, o, now ? o.value(now) : null, dayText(), done(), what || undefined) : { text: '', test: '' };
    line.textContent = v.text;
    line.style.display = v.text ? '' : 'none';

    // all lines on the clock of the repeated runs (the world on screen may have thinned out its old samples)
    const a = bandOf(plain, o);
    const b = bandOf(mine, o);
    const ticks = a.ticks.length ? a.ticks : b.ticks.length ? b.ticks : here.map((p) => p.tick);
    const byTick = new Map(here.map((p) => [p.tick, o.value(p)]));
    const end = here[here.length - 1]?.tick ?? 0;
    let v0 = here.length ? o.value(here[0]) : 0;
    const own = ticks.map((t) => (t > end ? NaN : (v0 = byTick.get(t) ?? v0)));
    chart?.setData(
      {
        x: ticks.map((t) => dayPosOfTick(sim, t)),
        series: [
          ...(a.ticks.length ? [{ name: paired ? 'Untouched, typical' : 'Other worlds, typical', color: COLORS.sand, values: a.mid, dash: [4, 3], band: { lo: a.lo, hi: a.hi } }] : []),
          ...(b.ticks.length ? [{ name: 'With your changes, typical', color: COLORS.water, values: b.mid, dash: [2, 2], band: { lo: b.lo, hi: b.hi } }] : []),
          { name: 'This world', color: COLORS.sage, values: own, width: 2 },
        ],
      },
      `${o.id}:${runs.length}:${paintedTo}`,
    );
    const mark = (color: string, style: string, text: string) => h('span', { class: 'lab-key' }, h('i', { style: `border-top: 2px ${style} ${color}`, 'aria-hidden': 'true' }), text);
    fill(
      key,
      mark(COLORS.sage, 'solid', 'This world'),
      a.ticks.length ? mark(COLORS.sand, 'dashed', paired ? 'Untouched' : 'Other worlds') : null,
      b.ticks.length ? mark(COLORS.water, 'dotted', 'With your changes') : null,
      runs.length ? h('span', { class: 'lab-line' }, 'Broken lines are the typical world, the shaded areas reach from the lowest to the highest.') : null,
    );

    const rows = enough ? geneRows(runs) : [];
    const alone = rows.length === 1; // only the neutral gene: nothing is clear
    const wait = sim.tick <= until ? 'not yet' : now ? 'nobody left' : 'not kept';
    evo.textContent = done() && !alone ? steered(rows) : '';
    evo.style.display = evo.textContent ? '' : 'none';
    fill(
      table,
      ...(rows.length > 1
        ? [
            h('caption', null, 'How the average creature changed since the start (scale 0 to 100)'),
            h('thead', null, h('tr', null, h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Trait')), h('th', { scope: 'col' }, paired ? 'Untouched' : 'Other worlds'), paired ? h('th', { scope: 'col' }, 'With your changes') : null, h('th', { scope: 'col' }, 'This world'))),
            h(
              'tbody',
              null,
              ...rows.map((r) =>
                h(
                  'tr',
                  { class: r.gene === 'hue' ? 'lab-chance' : '' },
                  h('th', { scope: 'row' }, `${r.label}${r.gene === 'hue' ? ' (neutral)' : r.edge ? ' *' : ''}`),
                  h('td', { class: r.plain?.clear ? '' : 'lab-weak' }, geneText(r, 'plain')),
                  paired ? h('td', { class: r.mine?.clear ? '' : 'lab-weak' }, geneText(r, 'mine')) : null,
                  h('td', { class: now?.genes.length ? '' : 'lab-weak' }, geneHere(here, until, r.gene) || wait),
                ),
              ),
            ),
          ]
        : []),
    );
    const survivors = Math.max(...[plain, mine].map((g) => g.filter((r) => r.points[r.points.length - 1]?.population).length));
    const genes = !done()
      ? ''
      : rows.length > 1
        ? `${geneReading(rows, addsCreatures(runs))} ${geneRest(rows)}${rows.some((r) => r.edge) ? ' * began near the end of its scale, where mutation alone pushes it inward.' : ''}`
        : survivors < GENE_WORLDS
          ? `Too few worlds with survivors to judge single traits: that takes at least ${GENE_WORLDS}.`
          : 'No trait changed the same way in nearly every world: so far that is chance, not selection.';
    const seeds = jobs.map((j) => j.seed);
    const same = changesText(allChanges(sim).filter((r) => r.tick <= until), (t) => dayPosOfTick(sim, t)) === changes;
    fill(
      note,
      ...[
        genes,
        v.test && outcomeSel.value !== chosen ? `${v.test} You picked this number when the results were there, so take it as a hint: one of many looks clear by luck.` : v.test,
        changes ? `Your changes: ${changes}.` : '',
        later ? `What you changed after ${clockOfDayPos(dayPosOfTick(sim, until))} is not part of this.` : '',
        same ? '' : 'You have changed something in this world since the test began, so it no longer has the same changes as the others.',
        `Seeds ${Math.min(...seeds)} to ${Math.max(...seeds)}, until ${dayText()}.`,
        changes && (sim.state.interventionLogDropped ?? 0) > 0 ? 'Your oldest changes are no longer on record and were left out.' : '',
        olderRules(sim.state) ? OLDER_WORLD : '',
      ]
        .filter(Boolean)
        .map((t) => h('span', { class: 'lab-line' }, t)),
    );
    after.style.display = running() ? 'none' : '';
    if (done() && said.textContent !== v.text) said.textContent = v.text;
  };

  const exportCsv = () => {
    const sim = latest;
    if (!sim || !scenario) return;
    downloadCsv(
      `artificial-life_${scenario.id}_repeated_seeds${jobs[0].seed}-${jobs[jobs.length - 1].seed}_day${dayOfTick(sim, until)}.csv`,
      labCsv(runs, scenario.id, changes, (t) => Math.round(dayPosOfTick(sim, t) * 1000) / 1000, sim.config.dayLength),
    );
  };

  return {
    el,
    update(sim, sc) {
      latest = sim;
      scenario = sc;
      if (!jobs.length) paintForm();
      // its line goes on until the day of the comparison, also long after the other worlds are done
      else if (paintedTo !== Math.min(until, reached(sim))) paint();
    },
    reset,
  };
}
