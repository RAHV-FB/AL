// OWNER: phone layout. When the last creature has died, the empty map says so and offers the three ways on, until
// somebody lives again. It steps aside while a tool is in hand, and for good when it is closed.
import type { Simulation } from '../sim/simulation';
import { dayOfTick } from './analytics';
import { fmtInt, h, icon } from './dom';
import './extinct.css';

export interface ExtinctActions {
  back(): void;
  add(): void;
  again(): void;
  /** Read it to a screen reader: the card comes up by itself, and who cannot see it would not know. */
  say(text: string): void;
}

/** The day (from 1) the last creature died, or -1 when nobody has lived here yet. */
export function lastDay(sim: Simulation): number {
  let tick = -1;
  for (const r of sim.lineageById.values()) if (r.deathTick !== undefined && r.deathTick > tick) tick = r.deathTick;
  return tick < 0 ? -1 : dayOfTick(sim, tick); // by the calendar: the first day is a short one
}

export class ExtinctCard {
  readonly el: HTMLElement;
  private readonly when = h('p', { class: 'ex-when' });
  private closed = false;
  /** The world the card speaks of (null: somebody lives in the one on screen). */
  private about: Simulation | null = null;
  /** Screen readers have heard that nobody is left: from the card, or from the pause or the notice that came before it. */
  told = false;

  constructor(private readonly act: ExtinctActions) {
    const btn = (name: string, label: string, onclick: () => void): HTMLElement => h('button', { type: 'button', class: 'btn', onclick }, icon(name, 16), h('span', null, label));
    this.el = h(
      'section',
      { class: 'extinct', 'aria-label': 'Everyone has died' },
      h('div', { class: 'ex-head' }, h('h2', null, 'Everyone has died.'), h('button', { type: 'button', class: 'btn icon ghost', 'aria-label': 'Close this message', onclick: () => this.close() }, icon('x', 16))),
      this.when,
      h('div', { class: 'ex-ways' }, btn('history', 'Go back in time', act.back), btn('spawn', 'Add creatures', act.add), btn('restart', 'Start again from day 1', act.again)),
    );
  }

  close(): void {
    this.closed = true;
    this.show(false);
  }

  private show(v: boolean): void {
    this.el.classList.toggle('show', v);
    this.el.parentElement?.classList.toggle('all-dead', v);
  }

  /** `free`: no tool is in hand and nothing else needs the map. */
  update(sim: Simulation, free: boolean): void {
    const over = sim.tick > 0 && !sim.state.agents.some((a) => a.alive);
    if (this.about !== (over ? sim : null)) {
      if (this.about) this.told = false;
      this.about = over ? sim : null;
      this.closed = false;
      const day = over ? lastDay(sim) : -1;
      this.when.textContent = `${day > 0 ? `The last creature died on day ${fmtInt(day)}. ` : ''}You can bring life back.`;
    }
    const up = over && free && !this.closed;
    if (up && !this.told) {
      this.told = true;
      this.act.say(`Everyone has died. ${this.when.textContent} Buttons: Go back in time, Add creatures, Start again from day 1.`);
    }
    this.show(up);
  }
}
