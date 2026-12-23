// OWNER: timeline. The "Go back in time" panel: the run on screen as a line from its first moment to its last, with
// the number of creatures and what happened along it. Any moment on it can be chosen with the mouse, a finger or the
// keyboard; getting there is up to the app (TimeHost.jumpTo). Under the line: other runs that were left, taking
// actions back, and pausing on a day.
import './timeline.css';
import type { Simulation } from '../sim/simulation';
import type { SimEvent, SimState, StatsSample, Tribe } from '../sim/types';
import { restFocus } from './a11y';
import { clockOfTick, dayOfTick, dayPosOfTick, dayTickLabel, dayTicks, plainText } from './analytics';
import { fill, fmtInt, fold, h, icon, isCoarsePointer, plural } from './dom';
import { inSentence, type History, type RestorePoint, type Trip } from './history';
import { collectMarks, groupMarks, MARK_KINDS, MARK_SHAPES, markWeight, markWord, shortText, type ChartMark, type MarkKind } from './marks';
import { sameSender } from './sender';
import { scenarioName } from './story-data';

export interface TimeHost {
  readonly sim: Simulation;
  readonly history: History;
  /** On the way to a moment (null: not traveling). */
  readonly trip: Trip | null;
  /** Go to exactly this moment. `mark`: it was chosen to watch that event. */
  jumpTo(tick: number, mark: ChartMark | null): void;
  /** The event the user went back to watch, until it has happened. */
  readonly watching: ChartMark | null;
  /** Stay where the world is after all, or until the user goes on. */
  cancelTrip(): void;
  /** On to the moment a stopped trip was for. */
  goOnTrip(): void;
  /** Tell screen readers. */
  sayMoment(text: string): void;
  /** Go to a kept point at once (an action to take back, the end of a run). */
  goBackTo(id: number): void;
  /** Take back what the user did at this tick, for which no point is kept: the world first runs to just before it. */
  takeBack(tick: number, label: string): void;
  /** The world that this one replaced (Restart, another experiment), while there is a way back to it: `about` says which and when. */
  readonly leftRun: { readonly about: string } | null;
  backToLeft(): void;
  /** Time stops at the start of this day (0: on none). */
  readonly stopDay: number;
  setStopDay(day: number): void;
  close(): void;
}

export interface TimePanel {
  readonly el: HTMLElement;
  /** Show the world as it is now, with that moment chosen. */
  open(): void;
  /** Call now and then while it shows. */
  update(): void;
  /** A trip was stopped on the way: said here, with a button to go on, until another moment is chosen. */
  halt(text: string, on: boolean): void;
  /** Put the keyboard on "Pause on day". */
  toDay(): void;
  /** The control that takes keyboard focus. */
  readonly first: HTMLElement;
}

/** An event is gone to this long before it happens (ticks): about three hours, two to three seconds at 1x. */
export const LEAD_TICKS = 75;
/** Arrow keys and the small steps: an hour of the world's clock. */
const HOURS_PER_DAY = 24;

/**
 * "day 4, 14:10": the clock of a world that stands at `tick`. It is the clock of the log (clockOfTick), so what is
 * done now happens now: an action has the tick at which the world stands, never a later one.
 */
export function momentWords(sim: Simulation, tick: number): string {
  return clockOfTick(sim, tick).replace(/^Day/, 'day');
}

/** Who or what a sentence of the log starts with when it is no name: small inside another sentence. */
const NO_NAME = /^(?:You|The|An?|All|Nobody|No|Some|Plants|Creatures|Raiders|Blight|Plague|Abundance|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten)\b|^[A-Z][a-z]+ tribes\b/;
const small = (t: string): string => t.charAt(0).toLowerCase() + t.slice(1);

/** An event of the log as something still to come: "just before the Dil-kin split from the Meadowkin". */
export function justBefore(text: string, max = 140): string {
  const t = plainText(shortText(text, max)).replace(/ ha(?:ve|s) died out/, ' died out');
  const war = /^War: (.+? and .+?) are now at war/.exec(t);
  if (war) return `just before the war between ${war[1]}${t.slice(war[0].length)}`;
  if (NO_NAME.test(t)) return `just before ${small(t)}`;
  if (/^[A-Z][a-z]+ed\b/.test(t) && !/^[A-Z][a-z]+ed\b[^:]* (?:was|has|is|and)\b/.test(t)) return `just before you ${small(t)}`; // "Added 5 creatures, founding the Teisani"
  // a headline, as older worlds have them: "Meteor strike in the north: 5 killed, 3 injured"
  if (/^[A-Z][a-z]+(?: [a-z][a-z-]*){0,8}: /.test(t)) return `just before the ${small(t).replace(/^epidemic spreading/, 'epidemic spread')}`;
  return `just before ${t}`;
}

/** Which labels of an axis to write so that none touches another: those that count most (lowest `rank`) come first. */
export function spacedOut(labels: readonly { left: number; right: number; rank: number }[], gap: number): boolean[] {
  const on = labels.map(() => false);
  const order = labels.map((_, i) => i).sort((a, b) => labels[a].rank - labels[b].rank || a - b);
  for (const i of order) on[i] = !labels.some((l, k) => on[k] && l.left < labels[i].right + gap && labels[i].left < l.right + gap);
  return on;
}

/**
 * What is possible at an earlier moment of the run that ends at `end`. `mark`: the event that is about to happen.
 * `button`: a button that says "Back to my world" follows right after the words.
 */
export function againText(sim: Simulation, end: RestorePoint, mark: ChartMark | null = null, button = false): string {
  const at = momentWords(sim, sim.tick);
  const last = momentWords(sim, end.tick);
  const [day, clock] = at.split(', ');
  const back = last.startsWith(`${day},`) ? last : last.split(',')[0];
  return `You are on ${day} again, ${mark ? justBefore(mark.text, 120) : clock}. What you do now starts a new branch${button ? '' : `; Back to my world returns to ${back}`}.`;
}

/**
 * The run on screen with its whole record. The event log keeps the newest entries only, but every restore point
 * holds the log of its own time, so together they reach much further back. While an earlier moment is watched
 * again, this is the run to its end.
 */
export function wholeRun(sim: Simulation, history: History): Simulation {
  const last = history.end?.state ?? sim.state;
  let { events, tribes } = last;
  if (events.length && events[0].id > 1) {
    const ev = new Map<number, SimEvent>();
    const tr = new Map<number, Tribe>();
    for (const s of [...history.path.map((p) => p.state), last]) {
      for (const e of s.events) ev.set(e.id, e);
      for (const t of s.tribes) tr.set(t.id, t);
    }
    events = [...ev.values()].sort((a, b) => a.id - b.id);
    tribes = [...tr.values()].sort((a, b) => a.id - b.id);
  }
  if (last === sim.state && events === last.events) return sim;
  const byId = new Map(tribes.map((t) => [t.id, t]));
  const whole = { state: { ...last, events, tribes }, config: last.config, tick: last.tick, getTribe: (id: number) => byId.get(id), getAgent: () => undefined } as unknown as Simulation; // only read
  sameSender(sim, whole);
  return whole;
}

/** For a world that was opened again: why the way back takes longer now, or ends there (empty for one that began here). */
export function openedNote(sim: Simulation, history: History): string {
  const at = history.opened;
  if (at === null) return '';
  const all = history.span(sim).from < at;
  return `Earlier moments are kept only while a world is on screen. You opened this one on ${momentWords(sim, at)}${all ? ': any moment before that is worked out again from day 1, which can take a while.' : ', and that is as far back as you can go.'}`;
}

const write = (el: HTMLElement, text: string): void => {
  if (el.textContent !== text) el.textContent = text;
};

/** Whether the user did something in the run after the moment on screen. */
function repeats(sim: Simulation, end: RestorePoint): boolean {
  const done = (s: SimState) => s.interventionLog.length + (s.interventionLogDropped ?? 0);
  return done(end.state) > done(sim.state);
}

const markIcon = (kind: MarkKind): SVGSVGElement => {
  const box = document.createElement('span');
  box.innerHTML = `<svg class="tl-shape tl-${kind}" viewBox="0 0 10 10" aria-hidden="true"><path fill-rule="evenodd" d="${MARK_SHAPES[kind]}"/></svg>`;
  return box.firstElementChild as SVGSVGElement;
};

const SVG = 'http://www.w3.org/2000/svg';
const svgEl = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};

export function createTimePanel(host: TimeHost): TimePanel {
  const el = h('div', { class: 'menu back-menu', role: 'group', 'aria-label': 'Go back in time' });

  // ---------------------------------------------------------------- the line
  const past = svgEl('path', { class: 'tl-past' });
  const ahead = svgEl('path', { class: 'tl-ahead' });
  const land = svgEl('svg', { class: 'tl-land', viewBox: '0 0 1000 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  land.append(ahead, past);
  const kept = h('div', { class: 'tl-kept', 'aria-hidden': 'true' });
  const here = h('div', { class: 'tl-here', 'aria-hidden': 'true' });
  const range = h('input', { type: 'range', class: 'tl-range', step: 1, 'aria-label': 'Moment of this world' });
  const shapes = h('div', { class: 'tl-marks' });
  const axis = h('div', { class: 'tl-axis', 'aria-hidden': 'true' });
  const line = h('div', { class: 'tl-line' }, shapes, h('div', { class: 'tl-box' }, h('div', { class: 'tl-in' }, land, kept, here), range), axis);

  const when = h('strong', { class: 'tl-when' });
  const count = h('span', { class: 'tl-count' });
  const what = h('p', { class: 'tl-what' });
  const step = (name: string, tip: string, cls: string, sign: Parameters<typeof icon>[0], run: () => void) => h('button', { type: 'button', class: `btn tl-step ${cls}`, tip, onclick: run }, icon(sign, 17), h('span', null, name));
  const evBack = step('Event before', 'To just before the previous event', 'tl-ev-back', 'eventBack', () => stepEvent(-1));
  const hourBack = step('Hour before', 'An hour earlier', 'tl-hour-back', 'chevronLeft', () => stepTo(chosen - hour()));
  const hourOn = step('Hour after', 'An hour later', 'tl-hour-on', 'chevron', () => stepTo(chosen + hour()));
  const evOn = step('Event after', 'To just before the next event', 'tl-ev-on', 'eventOn', () => stepEvent(1));
  const go = h('button', { type: 'button', class: 'btn primary tl-go', onclick: () => jump() });
  const steps = h('div', { class: 'tl-steps' }, evBack, hourBack, hourOn, evOn, go);

  const bar = h('div', { class: 'tl-prog', role: 'progressbar', 'aria-label': 'On the way', 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('span'));
  const tripText = h('span');
  const cancel = h('button', { type: 'button', class: 'btn', onclick: () => host.cancelTrip() }, 'Cancel');
  const trip = h('div', { class: 'tl-trip' }, h('div', { class: 'tl-trip-row' }, tripText, cancel), bar);
  const halted = h('div', { class: 'tl-halt' });
  const goOn = h('button', { type: 'button', class: 'btn' }, 'Go on');
  goOn.addEventListener('click', () => {
    host.goOnTrip();
    restFocus(host.trip ? cancel : range);
    halted.textContent = '';
  });

  const key = h('p', { class: 'tl-key', 'aria-hidden': 'true' });
  const empty = h('p', { class: 'back-note' });
  const opened = h('p', { class: 'tl-opened' });
  const again = h('div', { class: 'tl-again' });
  const read = h('div', { class: 'tl-read' }, halted, h('div', { class: 'tl-read-row' }, when, count), what);

  // ---------------------------------------------------------------- pause on a day
  const dayInput = h('input', { type: 'number', class: 'text tl-day', id: 'tl-day', inputmode: 'numeric', min: 1, step: 1 });
  const dayNote = h('p', { class: 'tl-stop-note', role: 'status' });
  const stopForm = h('form', { class: 'tl-stop', novalidate: '' }, h('label', { for: 'tl-day' }, 'Pause on day'), dayInput, h('button', { type: 'submit', class: 'btn' }, 'Set'));
  const stopSet = h('div', { class: 'tl-stop' }, h('span'), h('button', { type: 'button', class: 'btn', onclick: () => { host.setStopDay(0); dayNote.textContent = ''; paintStop(); if (el.contains(document.activeElement) || document.activeElement === document.body) dayInput.focus({ preventScroll: true }); } }, 'Cancel'));
  stopForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const day = Number(dayInput.value);
    const today = dayOfTick(host.sim, host.sim.tick);
    if (!Number.isInteger(day) || day < 1 || day > 1e6) dayNote.textContent = `Give the number of a day, ${fmtInt(today + 1)} or later.`;
    else if (day <= today) dayNote.textContent = `Day ${fmtInt(day)} has already begun. Choose day ${fmtInt(today + 1)} or later.`;
    else {
      dayNote.textContent = '';
      host.setStopDay(day);
      paintStop();
      restFocus(stopSet.querySelector('button')!); // Space now starts time, and does not cancel what was just set
    }
  });

  const runs = h('div', { class: 'tl-list' });
  const undo = fold('Take back what you did');
  fill(
    el,
    h('div', { class: 'menu-title tl-head' }, h('span', null, 'Go back in time'), h('button', { type: 'button', class: 'btn icon ghost', 'aria-label': 'Close', onclick: () => host.close() }, icon('x', 15))),
    again,
    empty,
    line,
    h('div', { class: 'tl-foot' }, read, steps, trip),
    key,
    opened,
    runs,
    h('div', { class: 'tl-more' }, h('div', { class: 'tl-stops' }, stopForm, stopSet, dayNote), undo.el),
  );

  // ---------------------------------------------------------------- state
  let chosen = 0;
  /** The user has chosen a moment (else the choice stays on the moment on screen). */
  let touched = false;
  let picked: ChartMark | null = null;
  let dragging = false;
  let whole: Simulation = host.sim;
  let marks: ChartMark[] = [];
  /** Those the event buttons go to. */
  let stops: ChartMark[] = [];
  let samples: readonly StatsSample[] = [];
  let scale = { from: 0, to: 0, now: 0 };
  let drawn = '';
  let listed = '';
  let buttons: { b: HTMLButtonElement; tick: number }[] = [];
  let points: { b: HTMLElement; tick: number }[] = [];

  const hour = () => Math.max(1, Math.round(host.sim.config.dayLength / HOURS_PER_DAY));
  const place = (tick: number) => (scale.to > scale.from ? Math.min(1, Math.max(0, (tick - scale.from) / (scale.to - scale.from))) : 0);
  const pct = (tick: number) => `${(place(tick) * 100).toFixed(3)}%`;
  const same = (m: ChartMark | null) => (m && marks.find((x) => x.tick === m.tick && x.text === m.text)) ?? null;
  /** The moment to watch an event from. */
  const lead = (m: ChartMark) => Math.max(scale.from, m.tick - LEAD_TICKS);

  /** Creatures at a moment, from the statistics. */
  const creaturesAt = (tick: number): number | null => {
    if (tick >= host.sim.tick && tick <= scale.now) return host.sim.population;
    let lo = 0;
    let hi = samples.length - 1;
    if (hi < 0) return null;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].tick < tick) lo = mid + 1;
      else hi = mid;
    }
    return samples[lo].population;
  };

  /** What happened at the chosen moment, or as near to it as the line can show. */
  const there = (): ChartMark | null => {
    if (picked) return picked;
    const near = Math.max(hour(), ((scale.to - scale.from) * 7) / Math.max(100, range.clientWidth));
    let best: ChartMark | null = null;
    for (const m of marks) {
      if (Math.abs(m.tick - chosen) > near) continue;
      if (!best || markWeight(m) < markWeight(best)) best = m;
    }
    return best;
  };

  const paintChoice = () => {
    const at = momentWords(host.sim, chosen);
    const now = chosen === scale.now;
    const text = at[0].toUpperCase() + at.slice(1);
    when.textContent = now && !host.history.end ? `Now: ${at}` : text;
    const n = creaturesAt(chosen);
    count.textContent = n === null ? '' : plural(n, 'creature');
    const m = there();
    const told = m ? `${plainText(shortText(m.text, 140))}.` : '';
    const close = picked ? justBefore(picked.text) : '';
    if (m) fill(what, markIcon(m.kind), h('span', null, close ? `${close[0].toUpperCase()}${close.slice(1)}.` : `${clockOfTick(host.sim, m.tick)}: ${told}`));
    else fill(what, h('span', { class: 'tl-quiet' }, now ? 'Drag the line, or pick an event on it, to go to that moment.' : 'Nothing special happened just then.'));
    range.setAttribute('aria-valuetext', [`${now ? `Now, ${at}` : text}${close ? `, ${close}` : ''}`, count.textContent, close ? '' : told].filter(Boolean).join('. '));
    go.textContent = now ? 'You are here' : `Go to ${at}`;
    go.toggleAttribute('disabled', now);
    evBack.toggleAttribute('disabled', !nextEvent(-1));
    evOn.toggleAttribute('disabled', !nextEvent(1));
    hourBack.toggleAttribute('disabled', chosen <= scale.from);
    hourOn.toggleAttribute('disabled', chosen >= scale.to);
  };

  const move = (tick: number, mark: ChartMark | null = null) => {
    halted.textContent = '';
    chosen = Math.min(scale.to, Math.max(scale.from, Math.round(tick)));
    touched = chosen !== scale.now;
    picked = mark;
    range.value = String(chosen);
    // a button that has just been switched off would throw the keyboard back to the start of the page
    const held = document.activeElement;
    paintChoice();
    if (held instanceof HTMLButtonElement && held.disabled) range.focus({ preventScroll: true });
  };

  /** Has it happened at the chosen moment? At an earlier one the world stands just before what happens then, but what the user did right now is done. */
  const isDone = (m: ChartMark) => m.tick < chosen || (m.tick === chosen && chosen === scale.now && !host.history.end);
  const nextEvent = (dir: 1 | -1): ChartMark | null => {
    const i = picked ? stops.indexOf(picked) : -1;
    if (i >= 0) return stops[i + dir] ?? null;
    if (dir > 0) return stops.find((m) => !isDone(m) && lead(m) !== chosen) ?? null;
    for (let k = stops.length - 1; k >= 0; k--) if (isDone(stops[k])) return stops[k];
    return null;
  };
  /** A step with a button: the keyboard stays on it, so the moment it leads to is said (the line says its own). */
  const stepTo = (tick: number, mark: ChartMark | null = null) => {
    move(tick, mark);
    if (document.activeElement !== range) host.sayMoment(range.getAttribute('aria-valuetext') ?? '');
  };
  const stepEvent = (dir: 1 | -1) => {
    const m = nextEvent(dir);
    if (m) stepTo(lead(m), m);
  };

  const jump = (tick = chosen, mark = picked) => {
    halted.textContent = '';
    if (tick !== scale.now) host.jumpTo(tick, mark);
  };

  range.addEventListener('input', () => {
    halted.textContent = '';
    chosen = Number(range.value);
    touched = chosen !== scale.now;
    picked = null;
    paintChoice();
  });
  range.addEventListener('pointerdown', () => (dragging = true));
  for (const ev of ['pointerup', 'pointercancel', 'change', 'blur']) range.addEventListener(ev, () => (dragging = false));
  range.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const day = host.sim.config.dayLength;
    const by = { ArrowLeft: -hour(), ArrowDown: -hour(), ArrowRight: hour(), ArrowUp: hour(), PageDown: -day, PageUp: day }[e.key];
    if (by !== undefined) move(chosen + (e.shiftKey ? Math.sign(by) : by));
    else if (e.key === 'Enter') jump();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  // ---------------------------------------------------------------- painting
  /** The number of creatures as the outline of a land: `past` up to the moment on screen, `ahead` after it. */
  const paintLand = () => {
    let max = 1;
    for (const s of samples) if (s.population > max) max = s.population;
    const every = Math.max(1, Math.floor(samples.length / 400));
    const pts: [number, number][] = [];
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.tick < scale.from || s.tick > scale.to || (i % every && i !== samples.length - 1)) continue;
      pts.push([place(s.tick) * 1000, 100 - (s.population / max) * 94]);
    }
    if (!pts.length) pts.push([0, 6]);
    pts.unshift([0, pts[0][1]]);
    pts.push([1000, pts[pts.length - 1][1]]);
    const cut = place(scale.now) * 1000;
    let at = pts.findIndex((p) => p[0] >= cut);
    if (at < 0) at = pts.length - 1;
    const y = pts[at][1];
    const area = (list: [number, number][]) => `M${list[0][0].toFixed(1)} 100${list.map((p) => `L${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('')}L${list[list.length - 1][0].toFixed(1)} 100Z`;
    past.setAttribute('d', area([...pts.slice(0, at), [cut, y]]));
    ahead.setAttribute('d', cut < 999.5 ? area([[cut, y], ...pts.slice(at)]) : '');
  };

  const paintMarks = () => {
    const w = Math.max(60, shapes.clientWidth);
    const xs = marks.map((m) => place(m.tick) * w);
    const gap = isCoarsePointer() ? 34 : 17;
    buttons = groupMarks(xs, (i) => markWeight(marks[i]), gap, Math.floor(w / gap)).map((g) => {
      const m = marks[g.lead];
      const more = g.all.length - 1;
      const name = `${clockOfTick(host.sim, m.tick)}. ${plainText(shortText(m.text, 110))}.${more ? ` And ${plural(more, 'other event')} close by.` : ''}`;
      // what the shape at this place stands for besides: the weightiest of the other kinds, small above it
      const under = MARK_KINDS.find((k) => k !== m.kind && g.all.some((i) => marks[i].kind === k));
      const b = h('button', { type: 'button', class: `tl-mark${under ? ' two' : ''}`, tabindex: '-1', 'aria-label': `${name} Go to just before it.`, tip: name, onclick: () => jump(lead(m), m) }, under && markIcon(under), markIcon(m.kind));
      return { b, tick: m.tick };
    });
    fill(shapes, ...buttons.map((x) => x.b));
    const kinds = MARK_KINDS.filter((k) => marks.some((m) => m.kind === k));
    fill(key, ...kinds.map((k) => h('span', null, markIcon(k), markWord(k, marks))), h('span', null, h('i', { class: 'tl-dot' }), 'a moment that opens at once'));
  };

  const paintAxis = () => {
    const [a, b] = [dayPosOfTick(host.sim, scale.from), dayPosOfTick(host.sim, scale.to)];
    const room = Math.max(2, Math.floor(axis.clientWidth / 74));
    fill(
      axis,
      ...dayTicks(a, b, room).map((d) => {
        const x = b > a ? ((d - a) / (b - a)) * 100 : 0;
        return h('span', { style: `left:${x.toFixed(3)}%`, class: x < 4 ? 'at-start' : x > 96 ? 'at-end' : '' }, dayTickLabel(d, d === a || d === b));
      }),
    );
    // (the first and the last stand beside their places, and letters can be large: measured, not guessed)
    const all = [...axis.children] as HTMLElement[];
    const boxes = all.map((s, i) => {
      const { left, right } = s.getBoundingClientRect();
      return { left, right, rank: (/^Day/.test(s.textContent ?? '') ? 0 : 2) + (i && i < all.length - 1 ? 1 : 0) };
    });
    if (boxes.some((r) => r.right > r.left)) spacedOut(boxes, 10).forEach((on, i) => on || all[i].remove());
  };

  const reposition = () => {
    here.style.left = pct(scale.now);
    for (const x of buttons) x.b.style.left = pct(x.tick);
    for (const x of points) x.b.style.left = pct(x.tick);
  };

  const row = (go: () => void, main: string, sub: string, cls: string) =>
    h('button', { type: 'button', class: `menu-item ${cls}`, onclick: go }, h('span', null, main), h('span', { class: 'menu-sub' }, sub));

  const paintLists = () => {
    const { history, sim } = host;
    const left = history.left;
    const acts = history.points.filter((p) => p.kind === 'action').slice(0, 6);
    const older = history.olderDeeds(sim, 6 - acts.length);
    const before = host.leftRun;
    const id = `${[...left, ...acts].map((p) => p.id).join()}|${older.map((d) => d.tick).join()}|${history.end?.id ?? 0}|${history.end ? momentWords(sim, sim.tick) : ''}|${before?.about}`;
    if (id === listed) return;
    listed = id;
    fill(
      runs,
      left.length ? h('div', { class: 'menu-title' }, left.length > 1 || before ? 'Worlds you left' : 'The world you left') : null,
      ...left.map((p) => row(() => host.goBackTo(p.id), `Back to ${scenarioName(sim)}, ${momentWords(sim, p.tick)}`, `${plural(p.population, 'creature')}${p.label && `, last action: ${inSentence(p.label)}`}`, 'back-left')),
      // (another world, before this one began)
      before && h('div', { class: 'tl-before' }, h('span', { id: 'tl-before' }, `${before.about} `), h('button', { type: 'button', class: 'btn', 'aria-describedby': 'tl-before', onclick: () => host.backToLeft() }, 'Back to it')),
    );
    undo.el.style.display = acts.length || older.length ? '' : 'none';
    fill(
      undo.body,
      ...[...acts.map((p) => ({ ...p, go: () => host.goBackTo(p.id) })), ...older.map((d) => ({ ...d, go: () => host.takeBack(d.tick, d.label) }))]
        .sort((a, b) => b.tick - a.tick)
        .map((d) => row(d.go, `Before: ${d.label}`, momentWords(sim, d.tick), 'back-action')),
      h('p', { class: 'back-note' }, 'The world returns to just before it. It does not happen again, nor does what you did after it.'),
    );
    const end = history.end;
    again.style.display = end ? '' : 'none';
    if (end) fill(again, h('div', null, h('p', null, againText(sim, end)), h('p', { class: 'back-note' }, `Until you do something, everything happens as it did${repeats(sim, end) ? ', also what you did later' : ''}.`)), h('button', { type: 'button', class: 'btn', onclick: () => host.goBackTo(end.id) }, icon('undo', 15), 'Back to my world'));
  };

  const paintStop = () => {
    const day = host.stopDay;
    stopForm.style.display = day ? 'none' : '';
    stopSet.style.display = day ? '' : 'none';
    if (day) stopSet.firstElementChild!.textContent = `Time stops at the start of day ${fmtInt(day)}.`;
  };

  const paintTrip = () => {
    const t = host.trip;
    if (el.classList.contains('traveling') !== Boolean(t)) {
      // the buttons make way for the progress and come back: keyboard focus goes along
      const from = t ? steps : trip;
      const held = from.contains(document.activeElement);
      el.classList.toggle('traveling', Boolean(t));
      if (held) restFocus(t ? cancel : range);
    }
    if (!t) return;
    const n = Math.round(t.part * 100);
    tripText.textContent = `On the way to ${momentWords(host.sim, t.route.tick)}: ${n}%`;
    bar.setAttribute('aria-valuenow', String(n));
    (bar.firstElementChild as HTMLElement).style.width = `${n}%`;
  };

  const update = () => {
    paintTrip();
    if (host.trip) return;
    paintLists();
    paintStop();
    if (dragging) return; // the line holds still under the finger
    const { sim, history } = host;
    const now = history.span(sim);
    const some = now.to > now.from;
    el.classList.toggle('no-line', !some);
    const note = openedNote(sim, history);
    write(empty, note || 'This world has only just begun. Let time run, then come back here to go to any moment of it.');
    write(opened, some ? note : '');
    if (!some) return;
    // new events, points or days: draw the line anew, but not while a mark is about to be pressed
    const last = history.end?.state ?? sim.state;
    const wide = line.clientWidth;
    const grown = scale.to > scale.from ? (now.to - now.from) / (scale.to - scale.from) : 2;
    const sig = `${last.nextEventId}:${last.interventionLog.length}:${history.path.length}:${history.path[0]?.id}:${history.path.at(-1)?.id}:${wide}`;
    scale = now;
    range.min = String(now.from);
    range.max = String(now.to);
    if (!touched) chosen = now.now;
    range.value = String(chosen);
    if ((sig !== drawn || grown > 1.01) && !shapes.matches(':hover')) {
      drawn = sig;
      whole = wholeRun(sim, history);
      marks = collectMarks(whole).marks.filter((m) => m.tick >= now.from && m.tick <= now.to);
      // what came of the user's own action within the hour is no stop of its own: the action is
      stops = marks.filter((m) => m.kind === 'you' || !marks.some((o) => o.kind === 'you' && o.tick <= m.tick && m.tick - o.tick < hour()));
      picked = same(picked);
      paintMarks();
      paintAxis();
      points = history.path.filter((p) => p.kind !== 'left').map((p) => ({ b: h('i'), tick: p.tick }));
      fill(kept, ...points.map((x) => x.b));
    }
    if (!touched) picked = same(host.watching); // the event the user came to see, until it has happened
    samples = last.stats.samples;
    paintLand();
    reposition();
    paintChoice();
  };

  return {
    el,
    get first() {
      return el.classList.contains('no-line') ? dayInput : range;
    },
    halt(text, on) {
      fill(halted, h('span', null, text), on ? goOn : null);
    },
    toDay() {
      const at = host.stopDay ? stopSet.querySelector('button')! : dayInput;
      at.focus();
      at.scrollIntoView({ block: 'nearest' });
      if (at === dayInput) dayInput.select();
    },
    open() {
      halted.textContent = '';
      touched = false;
      picked = null;
      dragging = false;
      drawn = '';
      listed = '';
      dayNote.textContent = '';
      dayInput.value = String(dayOfTick(host.sim, host.sim.tick) + 1);
      update();
    },
    update,
  };
}
