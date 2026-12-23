// OWNER: phone layout. The back button of a phone (or the swipe that does the same) closes what lies over the map, one
// thing at a time, and leaves the page only from the map itself. While something is open, one entry of the browser's
// history stands for it, so that going back takes that entry and not the page. The address never changes.

/** How to close the topmost thing over the map; null: there is only the map. */
export type TopLayer = () => (() => void) | null;

/** Marks on the entries: the page itself, and our own on top of it. An entry without one is somebody else's (a link that was followed). */
const PAGE = 'map';
const OVER = 'over the map';

/** The parts of the browser it needs (tests bring their own). */
export interface Browser {
  history: Pick<History, 'state' | 'pushState' | 'replaceState' | 'back'>;
  location: { href: string };
  addEventListener(type: 'popstate', f: () => void): void;
}

export class BackButton {
  /** Our entry is the one on top. */
  private over: boolean;
  /** The address while it was. */
  private at: string;

  constructor(
    private readonly top: TopLayer,
    private readonly win: Browser = window,
  ) {
    this.over = win.history.state === OVER;
    this.at = win.location.href;
    win.addEventListener('popstate', () => this.moved());
  }

  /** Call every now and then: something may have opened. */
  sync(): void {
    const { history, location } = this.win;
    if (this.over) this.at = location.href;
    else if (this.top()) {
      try {
        history.replaceState(PAGE, '');
        history.pushState(OVER, '');
        this.over = true;
        this.at = location.href;
      } catch {
        // some frames do not let a page do this: there the button leaves the page, as it always did
      }
    }
  }

  private moved(): void {
    const { history, location } = this.win;
    const was = this.over;
    this.over = history.state === OVER;
    if (!was || history.state !== PAGE) return; // forward again, or a link
    // a link that was followed long ago may still stand in the entry below: its run is not asked for again
    if (location.href !== this.at) history.replaceState(PAGE, '', this.at);
    const close = this.top();
    if (close) {
      close();
      this.sync(); // one thing at a time
    } else history.back(); // it was closed by hand before: this press is meant for the page
  }
}
