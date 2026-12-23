// OWNER: goals. What is shown of the goal a world is played for (what it asks and how it is judged: goals.ts): a button
// in the experiment's description, one line at the top of the map that also says how it ended, and one above the
// Overview's "Now". A world without a goal shows none of this.
import './goals.css';
import type { Simulation } from '../sim/simulation';
import { h, icon, type ToastOpts } from './dom';
import { goalIn, goalOf, judge, startGoal } from './goals';
import type { GoalState } from '../sim/types';

export interface GoalHost {
  /** The world on screen. */
  sim(): Simulation;
  /** Time stops on this very tick. The line on the map says why: `said` is that, for a screen reader. */
  stop(said: string): void;
  /** Time goes on. */
  goOn(): void;
  /** The same world again from its first day, for the same goal. */
  again(): void;
  /** The run is no longer played for a goal, or it is again: draw the panel and keep the world as it is now. */
  changed(): void;
  /** Open the Overview, where the goal stands in full. */
  open(): void;
  /** Show a notice. */
  say(message: string, opts: ToastOpts): void;
}

/** What an experiment's description says about its goal, with the button that starts the experiment for it. */
export interface GoalOffer {
  el: HTMLElement;
  /** The button: under the text, or in a small window beside Start, where it is always in view. */
  go: HTMLElement;
  /** Show this experiment's goal (nothing when it has none). */
  show(scenarioId: string): void;
  /** The goal to play for: after a press on the button here, until the next start (undefined: none). */
  readonly chosen: string | undefined;
}

export function goalOffer(start: () => void): GoalOffer {
  let shown = '';
  let pressed = false;
  const note = h('p', { class: 'st-note', id: 'st-goal-note' });
  const press = () => {
    pressed = true;
    try {
      start();
    } finally {
      pressed = false;
    }
  };
  const go = h('button', { type: 'button', class: 'btn st-goal-go', 'aria-describedby': note.id, onclick: press }, icon('play', 15), 'Start with the goal');
  const el = h('div', { class: 'st-goal', role: 'group', 'aria-label': 'Goal' }, note);
  return {
    el,
    go,
    show(id) {
      shown = id;
      const g = goalIn(id);
      el.hidden = go.hidden = !g;
      if (g) note.replaceChildren(h('b', null, `Goal, if you want one: ${g.title.charAt(0).toLowerCase()}${g.title.slice(1)}.`), ` ${g.ask} ${g.rules} Every tool is allowed, and nothing in the world helps you.`);
    },
    get chosen() {
      return pressed ? goalIn(shown)?.id : undefined;
    },
  };
}

export class Goals {
  /** Goes above the Overview's "Now". */
  readonly line: HTMLElement;
  private readonly text = h('span', { class: 'mt-text' });
  private readonly retry: HTMLButtonElement;
  private readonly leave: HTMLButtonElement;
  private drawn = '';
  /**
   * At the top of the map: how the goal stands, and on the tick it is decided how it ended, with the two ways on, until
   * time goes on, whatever is done to the world meanwhile. Not a notice, which the next one would push away.
   */
  readonly map = h('div', { class: 'gl-map', role: 'group', 'aria-label': 'Goal on the map', hidden: true });
  private readonly short = h('button', { type: 'button', class: 'gl-short', 'data-tip': 'Show the goal in the Overview', onclick: () => this.host.open() });
  private mapDrawn = '';

  constructor(private readonly host: GoalHost) {
    this.retry = h('button', { type: 'button', class: 'btn gl-again', onclick: () => host.again() }, 'Try again');
    this.leave = h('button', { type: 'button', class: 'mt-x', onclick: () => this.drop() }, icon('x', 14));
    this.line = h('div', { class: 'mt-line gl-line', role: 'group', 'aria-label': 'Goal', hidden: true }, this.text, this.retry, this.leave);
  }

  /** A run begins: play it for this goal (undefined: for none). */
  begin(sim: Simulation, id: string | undefined): void {
    startGoal(sim, id);
  }

  /** What this world is played for, in whole sentences, for a screen reader when it begins ('': for nothing). */
  ask(sim: Simulation): string {
    const goal = goalOf(sim);
    return goal ? `Goal: ${goal.ask} ${goal.rules}` : '';
  }

  /** Draw both lines. */
  refresh(sim: Simulation): void {
    const goal = goalOf(sim);
    const g = sim.state.goal;
    const end = g?.end;
    const look = goal && g && !end ? goal.look(sim, g) : undefined;
    this.refreshMap(look?.short ?? '', goal && end?.tick === sim.tick ? end : undefined);
    const text = goal && end ? end.why : look?.text ?? '';
    const key = `${text}|${end ? end.won : ''}`;
    if (key === this.drawn) return;
    this.drawn = key;
    this.line.hidden = !text;
    if (!text) return;
    this.line.classList.toggle('done', !!end);
    this.text.replaceChildren(h('span', { class: 'mt-label' }, end ? (end.won ? 'Goal reached: ' : 'Goal missed: ') : 'Goal: '), text);
    this.retry.hidden = !end;
    const name = end ? 'Close: go on without a goal' : 'Leave the goal: the world goes on without it';
    this.leave.setAttribute('aria-label', name);
    this.leave.dataset.tip = name;
  }

  private refreshMap(short: string, end: GoalState['end']): void {
    const key = end ? `${end.won}|${end.why}` : short;
    if (key === this.mapDrawn) return;
    this.mapDrawn = key;
    this.map.hidden = !key;
    this.map.classList.toggle('end', !!end);
    if (!end) {
      this.short.replaceChildren(h('span', { class: 'mt-label' }, 'Goal: '), short);
      if (this.short.parentNode !== this.map) this.map.replaceChildren(this.short);
      return;
    }
    this.map.replaceChildren(
      h('p', null, h('b', null, end.won ? 'Goal reached. ' : 'Goal missed. '), end.why),
      h('div', { class: 'gl-ways' }, h('button', { type: 'button', class: 'btn', onclick: () => this.host.again() }, 'Try again'), h('button', { type: 'button', class: 'btn', onclick: () => this.host.goOn() }, end.won ? 'Go on' : 'Go on without it')),
    );
  }

  /** After every tick: once the goal is decided, time stops and the map says why, until time goes on. */
  tick(sim: Simulation): void {
    const end = judge(sim);
    if (end || this.ended) this.refresh(sim); // at once: the panels are drawn up to a quarter of a second later
    if (end) this.host.stop(`${end.won ? 'Goal reached.' : 'Goal missed.'} ${end.why} Buttons: Try again, ${end.won ? 'Go on' : 'Go on without it'}.`);
  }

  /** The end of the goal stands on the map and waits for an answer. */
  get ended(): boolean {
    return this.map.classList.contains('end') && !this.map.hidden;
  }

  /** One click: the world goes on without the goal. */
  private drop(): void {
    const sim = this.host.sim();
    const g = sim.state.goal;
    if (!g) return;
    this.line.closest<HTMLElement>('.pane')?.focus(); // the line goes away with its button
    delete sim.state.goal;
    this.refresh(sim);
    this.host.changed();
    if (g.end) return;
    this.host.say('You left the goal. The world goes on.', {
      timeout: 6000,
      action: {
        label: 'Take it back',
        run: () => {
          if (this.host.sim() !== sim || sim.state.goal) return;
          sim.state.goal = g;
          this.host.changed();
        },
      },
    });
  }
}
