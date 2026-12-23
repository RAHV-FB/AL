// OWNER: story page. A name in the story of a world or on the page of a life closes that page and opens the creature or
// tribe beside the map. This is the way back: a row on top of the side panel (and the back button of a phone) that opens
// the page again where it was left, and shows in the panel what was there before. The world stands still until then, as
// it does behind the page itself, so that the page is still true. The way ends when the user goes on with the world, or
// turns to something else in it.
import type { Simulation } from '../sim/simulation';
import { h, icon } from './dom';

/** How many pages are kept to go back to: each holds its pictures. */
const MOST = 12;

/** A page that was left through one of its names. */
export interface PageLeft {
  /** As in "Back to the story". */
  name: string;
  /** Open it where it was left. `goOn`: the world runs again when it is closed. */
  open(goOn: boolean): void;
}

/** What it needs of the app. */
export interface WayHost {
  readonly sim: Simulation;
  setPaused(paused: boolean): void;
  /** What the side panel shows now, as a way to show it again. */
  sideNow(): () => void;
}

export class WayBack {
  private readonly to = h('span', { class: 'way-to' });
  private readonly note = h('span', { class: 'way-note' }, 'The world waits');
  readonly el = h('button', { type: 'button', class: 'way-back', onclick: () => this.go() }, icon('chevronLeft', 16), this.to, this.note);
  private readonly pages: (PageLeft & { side(): void })[] = [];
  /** The world was running before the first of these pages opened. */
  private waiting = false;
  /** The world the pages tell about, and how many changes the user had made to it. */
  private world: { sim: Simulation; tick: number; changes: number } | null = null;

  constructor(private readonly host: WayHost) {
    this.show();
  }

  get isOpen(): boolean {
    return this.pages.length > 0;
  }

  /** A name on this page was followed. `running`: the world ran until the page opened. */
  leave(page: PageLeft, running: boolean): void {
    const { sim } = this.host;
    this.world = { sim, tick: sim.tick, changes: sim.state.interventionLog.length };
    this.waiting ||= running;
    this.pages.push({ ...page, side: this.host.sideNow() });
    if (this.pages.length > MOST) this.pages.splice(1, 1); // the first one is where the user came from
    this.show();
  }

  /** Back to the page that was left last. */
  go(): void {
    const page = this.pages.pop();
    if (!page) return;
    // under the first page of all the world waits for that page to close, and no longer for this row
    const goOn = !this.pages.length && this.waiting;
    if (goOn) this.waiting = false;
    this.show();
    page.side();
    page.open(goOn);
  }

  /** There is no way back any more. True: the world ran before, and is still to go on. */
  forget(): boolean {
    const goOn = this.waiting;
    this.pages.length = 0;
    this.waiting = false;
    this.world = null;
    this.show();
    return goOn;
  }

  /** The user turns to something else in the world. */
  end(): void {
    if (this.isOpen && this.forget()) this.host.setPaused(false);
  }

  /** Call every now and then: the world may have gone on, or be another one. */
  sync(): void {
    const w = this.world;
    if (!w || !this.isOpen) return;
    const { sim } = this.host;
    if (sim !== w.sim || sim.tick !== w.tick) this.forget();
    else if (sim.state.interventionLog.length !== w.changes) this.end();
  }

  private show(): void {
    const last = this.pages[this.pages.length - 1];
    this.el.hidden = !last;
    this.to.textContent = last ? `Back to ${last.name}` : '';
    this.note.hidden = !this.waiting;
  }
}
