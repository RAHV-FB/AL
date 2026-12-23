// OWNER: goals. What is shown of the goal a run is played for (what it asks and how it is judged: goals.ts): a switch
// in the experiment's description, one line above the Overview's "Now", and one notice when it is decided. A run
// without a goal shows none of this.
import './goals.css';
import type { Simulation } from '../sim/simulation';
import { h, icon, toggle, type ToastOpts } from './dom';
import { goalIn, goalOf, judge, startGoal } from './goals';

export interface GoalHost {
  /** The world on screen. */
  sim(): Simulation;
  /** Time stops on this very tick; the pause label says why (a sentence). */
  stop(why: string): void;
  /** Time goes on. */
  goOn(): void;
  /** The same world again from its first day, for the same goal. */
  again(): void;
  /** The run is no longer played for a goal, or it is again: draw the panel and keep the world as it is now. */
  changed(): void;
  /** Show a notice; returns how to close it. */
  say(message: string, opts: ToastOpts): () => void;
}

/** "With a goal": the switch in an experiment's description, with the goal under it, on or off. */
export interface GoalSwitch {
  el: HTMLElement;
  /** Show this experiment's goal (nothing when it has none). */
  show(scenarioId: string): void;
  set(on: boolean): void;
  /** The goal to play for (undefined: none). */
  readonly chosen: string | undefined;
}

/** `resized`: turned on, it also says what counts, so it takes more or less room. */
export function goalSwitch(resized: () => void): GoalSwitch {
  let shown = '';
  const note = h('p', { class: 'st-note', id: 'st-goal-note' });
  const paint = () => {
    const g = goalIn(shown);
    el.hidden = !g;
    if (g) note.replaceChildren(h('b', null, `${g.title}.`), ` ${g.ask}${sw.input.checked ? ` ${g.rules} Every tool is allowed, and nothing in the world helps you.` : ''}`);
  };
  const sw = toggle({ label: 'With a goal', value: false, onChange: () => (paint(), resized()) });
  sw.input.setAttribute('aria-describedby', note.id);
  const el = h('div', { class: 'st-goal' }, sw.el, note);
  return {
    el,
    show(id) {
      shown = id;
      paint();
    },
    set(on) {
      sw.set(on);
      paint();
    },
    get chosen() {
      return sw.input.checked ? goalIn(shown)?.id : undefined;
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
  /** Closes the notice about the end. */
  private hush: () => void = () => {};

  constructor(private readonly host: GoalHost) {
    this.retry = h('button', { type: 'button', class: 'btn gl-again', onclick: () => host.again() }, 'Try again');
    this.leave = h('button', { type: 'button', class: 'mt-x', onclick: () => this.drop() }, icon('x', 14));
    this.line = h('div', { class: 'mt-line gl-line', role: 'group', 'aria-label': 'Goal', hidden: true }, this.text, this.retry, this.leave);
  }

  /** A run begins: play it for this goal (undefined: for none). */
  begin(sim: Simulation, id: string | undefined): void {
    startGoal(sim, id);
  }

  /** Draw the line. */
  refresh(sim: Simulation): void {
    const goal = goalOf(sim);
    const g = sim.state.goal;
    const end = g?.end;
    const text = !goal || !g ? '' : end ? end.why : goal.look(sim, g).text;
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

  /** After every tick: once the goal is decided, time stops and the notice says why. It goes when time goes on. */
  tick(sim: Simulation): void {
    this.hush();
    this.hush = () => {};
    const end = judge(sim);
    if (!end) return;
    this.refresh(sim); // together with the notice: the panels are drawn up to a quarter of a second later
    this.host.stop(end.won ? 'The goal is reached.' : 'The goal is missed.');
    this.hush = this.host.say(end.why, {
      kind: end.won ? 'good' : 'bad',
      title: end.won ? 'Goal reached.' : 'Goal missed.',
      timeout: 10 * 60_000, // time stands still: it stays until it is answered
      action: { label: 'Try again', run: () => this.host.again() },
      also: { label: 'Go on', run: () => this.host.goOn() },
    });
  }

  /** One click: the world goes on without the goal. */
  private drop(): void {
    const sim = this.host.sim();
    const g = sim.state.goal;
    if (!g) return;
    this.line.closest<HTMLElement>('.pane')?.focus(); // the line goes away with its button
    delete sim.state.goal;
    this.hush();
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
